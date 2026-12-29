// v2.6.6: main loop default unlimited steps (0 = no fixed step cap, DSH/Codex-aligned),
// while explicit finite caps still work.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('electron', () => ({
    app: { getPath: jest.fn(() => require('node:os').tmpdir()) },
    safeStorage: { isEncryptionAvailable: jest.fn(() => false) }
}));

jest.mock('../../src/js/main/modelTransport', () => {
    const actual = jest.requireActual('../../src/js/main/modelTransport');
    return { ...actual, fetchRoundWithFallback: jest.fn(), consumeResponse: jest.fn() };
});

jest.mock('../../src/js/main/store', () => ({
    resolveStoredProvider: jest.fn(),
    getAgentSettings: jest.fn(),
    getStore: jest.fn(),
    DEFAULT_AGENT_SETTINGS: {
        maxSteps: 0, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false,
        llmRetryMax: 0
    }
}));

const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');

describe('main loop step budget (DSH/Codex aligned)', () => {
    let baseDir, workspaceDir, runsDir, script, configuredMaxSteps;

    beforeEach(() => {
        permissionState.clearAllPermissionStates();
        baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cio-unlim-steps-'));
        workspaceDir = path.join(baseDir, 'ws');
        runsDir = path.join(baseDir, 'runs');
        fs.mkdirSync(workspaceDir, { recursive: true });
        fs.writeFileSync(path.join(workspaceDir, 'note.txt'), 'hello\n', 'utf8');
        process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
        resetDefaultRunStore();
        global.activeStreamControllers = [];
        jest.clearAllMocks();
        script = [];
        configuredMaxSteps = 0;
        const providers = [{ id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1', allModels: JSON.stringify([{ id: 'm1', contextWindow: 64000 }]), apiKey: 'k' }];
        getStore.mockReturnValue({
            get: key => key === 'agentWorkspaces' ? [{ id: 'ws-1', name: 'WS', path: workspaceDir }] : (key === 'settings' ? { providers, agent: { maxSteps: configuredMaxSteps } } : undefined)
        });
        getAgentSettings.mockImplementation(() => ({
            maxSteps: configuredMaxSteps, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
            toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0
        }));
        resolveStoredProvider.mockReturnValue(providers[0]);
        fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
        consumeResponse.mockImplementation(async () => {
            const step = script.shift();
            if (!step) throw new Error('unexpected extra model request beyond script');
            return {
                content: step.content || '', reasoning: '',
                toolCalls: step.toolCalls || [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
                model: 'm1', firstTokenLatency: 1,
                finishReason: (step.toolCalls || []).length ? 'tool_calls' : 'stop'
            };
        });
    });

    afterEach(() => {
        getApprovalBroker().closeAll();
        permissionState.clearAllPermissionStates();
        resetDefaultRunStore();
        delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
    });

    async function run() {
        const events = [];
        await handleAgentRequest({ reply: (channel, data) => events.push({ channel, data }) }, {
            chatId: 'c-unlim', requestId: 'req-unlim-' + Date.now(), providerId: 'prov-1', modelName: 'm1',
            messages: [{ role: 'user', content: 'keep working until done' }],
            workspaceId: 'ws-1', permissionMode: 'standard'
        });
        const end = events.find(e => e.channel === 'stream-end');
        const records = fs.readFileSync(path.join(runsDir, end.data.agentRunId + '.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
        return { events, end, records };
    }

    test('default maxSteps=0 runs past 20 steps without max_steps interruption', async () => {
        configuredMaxSteps = 0;
        // 25 tool-using rounds (well beyond legacy 20) then final answer on round 26.
        for (let i = 1; i <= 25; i++) {
            script.push({ toolCalls: [{ id: 'call_read_' + i, name: 'read_file', args: JSON.stringify({ path: 'note.txt' }) }] });
        }
        script.push({ content: 'FINISHED-AFTER-26-MODEL-CALLS' });
        const { events, end, records } = await run();
        expect(end.data.agentStatus).toBe('completed');
        expect(end.data.finalText).toBe('FINISHED-AFTER-26-MODEL-CALLS');
        expect(script).toHaveLength(0); // all 26 scripted model rounds consumed
        expect(records.filter(r => r.type === 'assistant')).toHaveLength(26);
        expect(records.filter(r => r.type === 'notice' && r.code === 'max_steps')).toHaveLength(0);
        expect(events.some(e => e.data && e.data.code === 'max_steps')).toBe(false);
        expect(records[0].maxSteps).toBe(0);
        expect(end.data.steps.length).toBe(26);
    });

    test('explicit finite maxSteps=3 still enforces cap at 3 steps', async () => {
        configuredMaxSteps = 3;
        for (let i = 1; i <= 3; i++) {
            script.push({ toolCalls: [{ id: 'cap_read_' + i, name: 'read_file', args: JSON.stringify({ path: 'note.txt' }) }] });
        }
        const { end, records } = await run();
        expect(end.data.agentStatus).toBe('max_steps');
        expect(records.filter(r => r.type === 'assistant').length).toBe(3);
        expect(records.some(r => r.type === 'notice' && r.code === 'max_steps')).toBe(true);
        expect(records[0].maxSteps).toBe(3);
    });
});
