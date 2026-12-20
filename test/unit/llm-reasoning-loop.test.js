// v2.3 M3: Agent loop integration for reasoningEffort (pre-network validation)
// and model-level compat switches (echo reasoning, maxTokensField, systemRole).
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
    DEFAULT_AGENT_SETTINGS: { maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000, toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, mcpToolPolicy: 'ask' }
}));

const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore } = require('../../src/js/main/agent/session');
const { closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');

let baseDir, workspaceDir, runsDir;
let script;
let providers;
const workspace = () => ({ id: 'ws-1', name: 'ws', path: workspaceDir });

function makePayload(extra = {}) {
    return {
        requestId: 'req-1', chatId: 'chat-1', providerId: 'prov-1', modelName: 'agent-model',
        endpoint: 'https://renderer-should-be-ignored.invalid/v1',
        systemPrompt: '你是测试助手', messages: [{ role: 'user', content: 'hi' }],
        enableThinking: false, mode: 'agent', workspaceId: 'ws-1',
        agent: { maxSteps: 4 }, modelCapabilities: { tools: true }, agentRunRefs: [],
        ...extra
    };
}

async function send(payload) {
    const events = [];
    const event = { reply: (channel, data) => { events.push({ channel, data }); } };
    await handleAgentRequest(event, payload);
    return events;
}

const terminalOf = events => events.find(item => item.channel === 'stream-end' || item.channel === 'stream-error');

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-llm-reasoning-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    jest.clearAllMocks();
    script = [];
    providers = [{
        id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1',
        allModels: JSON.stringify([{
            id: 'agent-model',
            reasoningEfforts: { off: '', low: 'low', high: 'high' },
            compat: { thinkingFormat: 'deepseek', requiresReasoningContentOnAssistantMessages: true }
        }])
    }];
    getStore.mockReturnValue({
        get: key => key === 'agentWorkspaces' ? [workspace()] : (key === 'settings' ? { providers } : undefined),
        set: jest.fn()
    });
    getAgentSettings.mockReturnValue({
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, mcpToolPolicy: 'ask', llmRetryMax: 0
    });
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'sk-stored-secret-key' });
    fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
    consumeResponse.mockImplementation(async (response, reply) => {
        const step = script.shift();
        if (!step) throw new Error('unexpected model request');
        if (step.content) reply('stream-chunk', { content: step.content, firstTokenLatency: 3 });
        return {
            content: step.content || '', reasoning: step.reasoning || '',
            toolCalls: step.toolCalls || [], usage: step.usage || null,
            model: 'agent-model', firstTokenLatency: step.content ? 3 : null,
            finishReason: step.finishReason || ((step.toolCalls || []).length ? 'tool_calls' : 'stop')
        };
    });
});

afterEach(() => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    resetDefaultRunStore();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

describe('v2.3 M3 loop: reasoningEffort', () => {
    test('declared level is sent as reasoning_effort + deepseek thinking switch', async () => {
        script = [{ content: 'OK' }];
        const events = await send(makePayload({ reasoningEffort: 'high', enableThinking: true }));
        const body = fetchRoundWithFallback.mock.calls[0][2];
        expect(body.reasoning_effort).toBe('high');
        expect(body.thinking).toEqual({ type: 'enabled' });
        expect(terminalOf(events).channel).toBe('stream-end');
    });

    test('off sends the deepseek disabled switch', async () => {
        script = [{ content: 'OK' }];
        await send(makePayload({ reasoningEffort: 'off', enableThinking: true }));
        const body = fetchRoundWithFallback.mock.calls[0][2];
        expect(body.thinking).toEqual({ type: 'disabled' });
        expect(body).not.toHaveProperty('reasoning_effort');
    });

    test('undeclared level is rejected before any network I/O with UNSUPPORTED_REASONING_EFFORT', async () => {
        script = [{ content: 'SHOULD-NOT-RUN' }];
        const events = await send(makePayload({ reasoningEffort: 'turbo' }));
        expect(fetchRoundWithFallback).not.toHaveBeenCalled();
        const terminal = terminalOf(events);
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data.code).toBe('UNSUPPORTED_REASONING_EFFORT');
        expect(terminal.data.error).toContain('turbo');
        expect(terminal.data.diagnostics).toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT', attempts: 0, retryable: false });
        // no provider request id exists: the chat requestId is carried at the
        // payload top level and diagnostics.requestId stays empty
        expect(terminal.data.diagnostics.requestId).toBe('');
        // no run file was created for the rejected request
        expect(fs.existsSync(runsDir) ? fs.readdirSync(runsDir) : []).toEqual([]);
    });

    test('without reasoningEffort the model defaultEffort applies; legacy enableThinking:false maps to off', async () => {
        providers[0].allModels = JSON.stringify([{
            id: 'agent-model',
            reasoningEfforts: { off: '', low: 'low', high: 'high' },
            defaultEffort: 'low',
            compat: { thinkingFormat: 'deepseek' }
        }]);
        script = [{ content: 'OK' }];
        await send(makePayload({ enableThinking: true }));
        expect(fetchRoundWithFallback.mock.calls[0][2]).toMatchObject({ reasoning_effort: 'low', thinking: { type: 'enabled' } });
        fetchRoundWithFallback.mockClear();
        script = [{ content: 'OK' }];
        await send(makePayload({ enableThinking: false }));
        expect(fetchRoundWithFallback.mock.calls[0][2].thinking).toEqual({ type: 'disabled' });
    });

    test('degradation drops every reasoning field (thinking rung) after a conflict', async () => {
        script = [{ content: 'AFTER' }];
        let calls = 0;
        fetchRoundWithFallback.mockImplementation(async () => {
            calls++;
            if (calls === 1) {
                const error = new Error('API Error: 400 - thinking conflicts with tools');
                error.status = 400; error.body = 'thinking conflicts with tools';
                throw error;
            }
            return { body: 'unused' };
        });
        const events = await send(makePayload({ reasoningEffort: 'high', enableThinking: true }));
        expect(calls).toBe(2);
        const bodies = fetchRoundWithFallback.mock.calls.map(call => call[2]);
        expect(bodies[0]).toMatchObject({ reasoning_effort: 'high', thinking: { type: 'enabled' } });
        expect(bodies[1]).not.toHaveProperty('thinking');
        expect(bodies[1]).not.toHaveProperty('reasoning_effort');
        expect(terminalOf(events).data.agentStatus).toBe('completed');
    });
});

describe('v2.3 M3 loop: model-level compat', () => {
    test('requiresReasoningContentOnAssistantMessages echoes reasoning_content on the tool-continuation assistant message', async () => {
        script = [
            { reasoning: 'WHY-READ', toolCalls: [{ id: 'c1', name: 'read_file', args: '{"path":"README.md"}' }] },
            { content: 'DONE' }
        ];
        fs.writeFileSync(path.join(workspaceDir, 'README.md'), 'hello\n');
        await send(makePayload());
        expect(fetchRoundWithFallback).toHaveBeenCalledTimes(2);
        const secondBody = fetchRoundWithFallback.mock.calls[1][2];
        const assistantCall = secondBody.messages.find(message => message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length);
        expect(assistantCall.reasoning_content).toBe('WHY-READ');
    });

    test('without the compat flag reasoning_content is not echoed', async () => {
        providers[0].allModels = JSON.stringify([{ id: 'agent-model' }]);
        script = [
            { reasoning: 'WHY-READ', toolCalls: [{ id: 'c1', name: 'read_file', args: '{"path":"README.md"}' }] },
            { content: 'DONE' }
        ];
        fs.writeFileSync(path.join(workspaceDir, 'README.md'), 'hello\n');
        await send(makePayload());
        const secondBody = fetchRoundWithFallback.mock.calls[1][2];
        const assistantCall = secondBody.messages.find(message => message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length);
        expect(assistantCall).not.toHaveProperty('reasoning_content');
    });

    test('compat.systemRole developer renames the system message in the request body', async () => {
        providers[0].allModels = JSON.stringify([{ id: 'agent-model', compat: { systemRole: 'developer' } }]);
        script = [{ content: 'OK' }];
        await send(makePayload());
        const body = fetchRoundWithFallback.mock.calls[0][2];
        expect(body.messages[0].role).toBe('developer');
        expect(body.messages.some(message => message.role === 'system')).toBe(false);
    });
});
