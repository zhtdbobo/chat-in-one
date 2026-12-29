// v2.6.3: session tool approval memory + conservative read-only shell auto-approval.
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
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false,
        mcpToolPolicy: 'ask', llmRetryMax: 0
    }
}));

const { isReadonlySafeCommand } = require('../../src/js/main/agent/tools/shell');
const approvalMemory = require('../../src/js/main/agent/approvalMemory');
const permissionState = require('../../src/js/main/agent/permissionState');
const { ApprovalBroker, getApprovalBroker } = require('../../src/js/main/agent/approvals');
const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore, getDefaultRunStore } = require('../../src/js/main/agent/session');

describe('isReadonlySafeCommand allowlist', () => {
    test('allows pure read-only info commands', () => {
        for (const cmd of [
            'Get-Date', 'Get-Date -Format "yyyy-MM-dd HH:mm"', 'date /t', 'dir', 'ls -la',
            'Get-Content README.md', 'type package.json', 'cat notes.txt', 'pwd', 'whoami',
            'hostname', 'ipconfig /all', 'git status', 'git log -5', 'git -C . diff HEAD~1'
        ]) {
            expect(isReadonlySafeCommand(cmd)).toBe(true);
        }
    });

    test('rejects chaining, pipes, redirection, substitution and write-capable variants', () => {
        for (const cmd of [
            'Get-Date; Remove-Item a.txt', 'Get-Date | Out-File a.txt', 'type a.txt > b.txt',
            'dir && del b.txt', 'Get-Date $(whoami)', 'date', 'ipconfig /flushdns',
            'git diff --output=evil.txt', 'git commit -m x', 'git push', 'echo hi',
            '', '   ', 'powershell -Command Get-Date'
        ]) {
            expect(isReadonlySafeCommand(cmd)).toBe(false);
        }
    });
});

describe('session approval memory & broker remember flag', () => {
    beforeEach(() => {
        permissionState.clearAllPermissionStates();
        approvalMemory.clearAllToolGrants();
    });

    test('per-chat isolation and cleanup on clearPermissionState', () => {
        approvalMemory.grantToolForSession('chat-a', 'write_file');
        expect(approvalMemory.hasToolGrant('chat-a', 'write_file')).toBe(true);
        expect(approvalMemory.hasToolGrant('chat-b', 'write_file')).toBe(false);
        permissionState.clearPermissionState('chat-a');
        expect(approvalMemory.hasToolGrant('chat-a', 'write_file')).toBe(false);
    });

    test('broker keeps allow_once decision vocabulary and supports remember flag via getRemember', async () => {
        const broker = new ApprovalBroker({ makeId: () => 'ap-mem-1' });
        const opened = broker.open({ requestId: 'r1', tool: 'write_file', emit: () => {} });
        expect(opened.getRemember()).toBe(false);
        expect(broker.resolve({ requestId: 'r1', approvalId: 'ap-mem-1', decision: 'allow_session' })).toMatchObject({ ok: false, code: 'invalid_decision' });
        expect(broker.resolve({ requestId: 'r1', approvalId: 'ap-mem-1', decision: 'allow_once', remember: 'yes' })).toMatchObject({ ok: false, code: 'invalid_request' });
        expect(broker.resolve({ requestId: 'r1', approvalId: 'ap-mem-1', decision: 'allow_once', remember: true })).toEqual({ ok: true });
        await expect(opened.promise).resolves.toBe('allow_once');
        expect(opened.getRemember()).toBe(true);
    });
});

describe('loop integration: read-only commands and remember:true skip repeat popups', () => {
    let baseDir, workspaceDir, runsDir, script, chatCounter;
    const permissionStateMod = require('../../src/js/main/agent/permissionState');

    beforeEach(() => {
        permissionStateMod.clearAllPermissionStates();
        approvalMemory.clearAllToolGrants();
        baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cio-approval-mem-'));
        workspaceDir = path.join(baseDir, 'ws');
        runsDir = path.join(baseDir, 'runs');
        fs.mkdirSync(workspaceDir, { recursive: true });
        process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
        resetDefaultRunStore();
        global.activeStreamControllers = [];
        jest.clearAllMocks();
        script = [];
        chatCounter = 0;
        const providers = [{ id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1', allModels: JSON.stringify([{ id: 'm1', contextWindow: 8192 }]), apiKey: 'k' }];
        getStore.mockReturnValue({
            get: key => key === 'agentWorkspaces' ? [{ id: 'ws-1', name: 'WS', path: workspaceDir }] : (key === 'settings' ? { providers, agent: {} } : undefined)
        });
        getAgentSettings.mockReturnValue(require('../../src/js/main/store').DEFAULT_AGENT_SETTINGS);
        resolveStoredProvider.mockReturnValue(providers[0]);
        fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
        consumeResponse.mockImplementation(async () => {
            const step = script.shift();
            if (!step) throw new Error('unexpected model request');
            return {
                content: step.content || '', reasoning: '',
                toolCalls: step.toolCalls || [], usage: null,
                model: 'm1', firstTokenLatency: 1,
                finishReason: (step.toolCalls || []).length ? 'tool_calls' : 'stop'
            };
        });
    });

    afterEach(() => {
        getApprovalBroker().closeAll();
        permissionStateMod.clearAllPermissionStates();
        resetDefaultRunStore();
        delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
    });

    async function runWithAutoApprovals(scriptSteps, onApproval) {
        script.push(...scriptSteps);
        const events = [];
        const chatId = 'chat-mem-' + (++chatCounter);
        const requestId = 'req-mem-' + chatCounter + '-' + Date.now();
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    queueMicrotask(() => {
                        if (onApproval) onApproval(data);
                    });
                }
            }
        };
        await handleAgentRequest(event, {
            chatId, requestId, providerId: 'prov-1', modelName: 'm1',
            messages: [{ role: 'user', content: 'run test' }],
            workspaceId: 'ws-1', permissionMode: 'standard'
        });
        return { events, runId: events.find(e => e.channel === 'stream-end')?.data?.agentRunId };
    }

    test('write_file asks once, remember:true suppresses second write_file prompt in same chat', async () => {
        const chatId = 'chat-fixed-remember';
        const scriptSteps = [
            { toolCalls: [{ id: 'w1', name: 'write_file', args: JSON.stringify({ path: 'one.txt', content: '1' }) }] },
            { toolCalls: [{ id: 'w2', name: 'write_file', args: JSON.stringify({ path: 'two.txt', content: '2' }) }] },
            { content: 'DONE-BOTH' }
        ];
        script.push(...scriptSteps);
        const events = [];
        const requestId = 'req-fixed-remember';
        let approvalCount = 0;
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    approvalCount += 1;
                    queueMicrotask(() => {
                        getApprovalBroker().resolve({
                            requestId, approvalId: data.approvalId, decision: 'allow_once', remember: true
                        });
                    });
                }
            }
        };
        await handleAgentRequest(event, {
            chatId, requestId, providerId: 'prov-1', modelName: 'm1',
            messages: [{ role: 'user', content: 'write two files' }],
            workspaceId: 'ws-1', permissionMode: 'standard'
        });
        const end = events.find(e => e.channel === 'stream-end');
        expect(end).toBeTruthy();
        expect(end.data.agentStatus).toBe('completed');
        expect(approvalCount).toBe(1);
        expect(fs.readFileSync(path.join(workspaceDir, 'one.txt'), 'utf8')).toBe('1');
        expect(fs.readFileSync(path.join(workspaceDir, 'two.txt'), 'utf8')).toBe('2');
        const runId = end.data.agentRunId;
        const records = fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
        expect(records.some(r => r.type === 'approval-decision' && r.by === 'session_grant')).toBe(true);
    });

    test('pure read-only shell command Get-Date runs in standard without approval popup', async () => {
        const { events } = await runWithAutoApprovals([
            { toolCalls: [{ id: 'ro1', name: 'run_command', args: JSON.stringify({ command: 'Get-Date' }) }] },
            { content: 'DATE-OK' }
        ], () => { throw new Error('read-only command should not request approval'); });
        const end = events.find(e => e.channel === 'stream-end');
        expect(end).toBeTruthy();
        expect(end.data.agentStatus).toBe('completed');
        expect(end.data.finalText).toBe('DATE-OK');
        const records = fs.readFileSync(path.join(runsDir, end.data.agentRunId + '.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
        expect(records.some(r => r.type === 'approval-request')).toBe(false);
        expect(records.some(r => r.type === 'approval-decision' && r.decision === 'auto_readonly')).toBe(true);
    }, 30000);
});
