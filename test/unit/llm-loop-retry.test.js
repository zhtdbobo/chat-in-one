// v2.3 M1: Agent loop integration for model metadata, LlmError diagnostics and
// bounded step-level retry. Uses the same mock setup as agent-loop.test.js.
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
const { resetDefaultRunStore, getDefaultRunStore } = require('../../src/js/main/agent/session');
const { closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const { LlmError } = require('../../src/js/main/llm/errors');
const llmRetry = require('../../src/js/main/llm/retry');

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

const dataEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const terminalOf = events => events.find(item => item.channel === 'stream-end' || item.channel === 'stream-error');
const runRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
const statusError = (status, body, headers = {}) => {
    const error = new Error('API Error: ' + status + ' - ' + body);
    error.status = status;
    error.body = body;
    error.headers = headers;
    return error;
};

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-llm-loop-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    jest.clearAllMocks();
    script = [];
    providers = [{ id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1', allModels: JSON.stringify([{ id: 'agent-model', contextWindow: 8192 }]) }];
    getStore.mockReturnValue({
        get: key => key === 'agentWorkspaces' ? [workspace()] : (key === 'settings' ? { providers } : undefined),
        set: jest.fn()
    });
    getAgentSettings.mockReturnValue({
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, mcpToolPolicy: 'ask', llmRetryMax: 2
    });
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'stored-secret-key' });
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

describe('v2.3 M1: model metadata is main-process authoritative', () => {
    test('missing main metadata emits model_metadata_missing once and still uses the renderer hint as fallback', async () => {
        providers = [{ id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1', allModels: '[]' }];
        script = [{ content: 'MISSING-META-DONE' }];
        const events = await send(makePayload({ contextWindowTokens: 4096, modelCapabilities: { tools: true } }));
        const notices = dataEvents(events).filter(e => e.type === 'agent-notice' && e.code === 'model_metadata_missing');
        expect(notices).toHaveLength(1);
        const terminal = terminalOf(events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.finalText).toBe('MISSING-META-DONE');
        const records = runRecords(terminal.data.agentRunId);
        expect(records.filter(r => r.type === 'notice' && r.code === 'model_metadata_missing')).toHaveLength(1);
    });

    test('main metadata present → no model_metadata_missing notice', async () => {
        script = [{ content: 'META-DONE' }];
        const events = await send(makePayload());
        expect(dataEvents(events).some(e => e.type === 'agent-notice' && e.code === 'model_metadata_missing')).toBe(false);
        expect(terminalOf(events).data.agentStatus).toBe('completed');
    });

    test('main tools:false overrides a renderer tools:true hint (main wins)', async () => {
        providers = [{ id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1', allModels: JSON.stringify([{ id: 'agent-model', contextWindow: 8192, capabilities: { tools: false } }]) }];
        script = [{ content: 'MAIN-TOOLS-FALSE' }];
        const events = await send(makePayload({ modelCapabilities: { tools: true } }));
        expect(dataEvents(events).some(e => e.type === 'agent-notice' && e.code === 'model_tools_maybe_unsupported')).toBe(true);
        expect(terminalOf(events).data.agentStatus).toBe('completed');
    });

    test('metadata tools:false does NOT emit maybe_unsupported warning when model actually calls tools', async () => {
        providers = [{ id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1', allModels: JSON.stringify([{ id: 'agent-model', contextWindow: 8192, capabilities: { tools: false } }]) }];
        fs.writeFileSync(path.join(workspaceDir, 'README.md'), 'hello-world-ok', 'utf8');
        script = [{ toolCalls: [{ id: 'read_1', name: 'read_file', args: '{"path":"README.md"}' }] }, { content: 'TOOLS-WORK-FINE' }];
        const events = await send(makePayload({ modelCapabilities: { tools: false } }));
        expect(dataEvents(events).some(e => e.type === 'agent-notice' && e.code === 'model_tools_maybe_unsupported')).toBe(false);
        expect(terminalOf(events).data.finalText).toBe('TOOLS-WORK-FINE');
    });
});

describe('v2.3 M1: retry transient model errors before visible output', () => {
    test('RATE_LIMIT then success: one retry record, provider_retry notice, completed', async () => {
        script = [{ content: 'RETRY-OK' }];
        let calls = 0;
        fetchRoundWithFallback.mockImplementation(async () => {
            calls++;
            if (calls === 1) throw new LlmError('rate limited', 'RATE_LIMIT', { status: 429, providerRetryAfterMs: 10 });
            return { body: 'unused' };
        });
        const events = await send(makePayload());
        expect(calls).toBe(2);
        const terminal = terminalOf(events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('RETRY-OK');
        const agent = dataEvents(events);
        expect(agent.filter(e => e.type === 'agent-notice' && e.code === 'provider_retry')).toHaveLength(1);
        const records = runRecords(terminal.data.agentRunId);
        const retryRecords = records.filter(r => r.type === 'retry');
        expect(retryRecords).toHaveLength(1);
        expect(retryRecords[0]).toMatchObject({ step: 1, attempt: 1, code: 'RATE_LIMIT', providerRetryAfterMs: 10 });
    });

    test('SERVER fails past the retry limit: attempts = 1 + retryMax, stream-error with diagnostics', async () => {
        let calls = 0;
        fetchRoundWithFallback.mockImplementation(async () => {
            calls++;
            throw new LlmError('upstream 500', 'SERVER', { status: 500, requestId: 'prov-req-1' });
        });
        const events = await send(makePayload());
        expect(calls).toBe(3); // 1 initial + 2 retries
        const terminal = terminalOf(events);
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data).toMatchObject({ code: 'SERVER', status: 500, attempts: 3, retryable: true, providerRequestId: 'prov-req-1' });
        expect(terminal.data.requestId).toBe('req-1'); // chat requestId must not be clobbered
        const records = runRecords(terminal.data.agentRunId);
        expect(records.filter(r => r.type === 'retry')).toHaveLength(2);
        expect(records.find(r => r.type === 'run-end').diagnostics).toMatchObject({ code: 'SERVER', status: 500, attempts: 3, retryable: true });
    });

    test('llmRetryMax:0 disables retries', async () => {
        getAgentSettings.mockReturnValue({ ...getAgentSettings(), llmRetryMax: 0 });
        let calls = 0;
        fetchRoundWithFallback.mockImplementation(async () => { calls++; throw new LlmError('x', 'SERVER', { status: 500 }); });
        const events = await send(makePayload());
        expect(calls).toBe(1);
        expect(terminalOf(events).channel).toBe('stream-error');
    });

    test('non-retryable error (AUTH) is not retried and carries diagnostics', async () => {
        let calls = 0;
        fetchRoundWithFallback.mockImplementation(async () => { calls++; throw new LlmError('bad key', 'AUTH', { status: 401 }); });
        const events = await send(makePayload());
        expect(calls).toBe(1);
        const terminal = terminalOf(events);
        expect(terminal.data).toMatchObject({ code: 'AUTH', status: 401, attempts: 1, retryable: false });
        expect(dataEvents(events).some(e => e.type === 'agent-notice' && e.code === 'provider_retry')).toBe(false);
    });

    test('error after visible text is never retried', async () => {
        let calls = 0;
        fetchRoundWithFallback.mockImplementation(async () => ({ body: 'unused' }));
        consumeResponse.mockImplementation(async (response, reply) => {
            calls++;
            reply('stream-chunk', { content: 'PARTIAL' });
            throw new LlmError('dropped', 'STREAM_CLOSED', {});
        });
        const events = await send(makePayload());
        expect(calls).toBe(1);
        expect(terminalOf(events).channel).toBe('stream-error');
        expect(events.filter(e => e.channel === 'stream-chunk').map(e => e.data.content).join('')).toContain('PARTIAL');
    });

    test('empty completion is EMPTY_RESPONSE: retried then succeeds; all-empty ends in stream-error', async () => {
        script = [{ content: '' }, { content: 'AFTER-EMPTY' }];
        const events = await send(makePayload());
        const terminal = terminalOf(events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.finalText).toBe('AFTER-EMPTY');
        expect(dataEvents(events).some(e => e.type === 'agent-notice' && e.code === 'provider_retry')).toBe(true);

        // All attempts empty → stream-error with EMPTY_RESPONSE (never silent success)
        script = [];
        consumeResponse.mockImplementation(async () => ({ content: '', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' }));
        const events2 = await send(makePayload({ requestId: 'req-empty' }));
        const terminal2 = terminalOf(events2);
        expect(terminal2.channel).toBe('stream-error');
        expect(terminal2.data).toMatchObject({ code: 'EMPTY_RESPONSE', retryable: true, attempts: 3 });
    });

    test('retry + degradation ladder share the per-step attempt budget (<= 5)', async () => {
        let calls = 0;
        fetchRoundWithFallback.mockImplementation(async () => {
            calls++;
            if (calls === 1) throw new LlmError('temporary', 'SERVER', { status: 503 });
            throw statusError(400, 'tools are not supported by this model');
        });
        const events = await send(makePayload());
        expect(calls).toBeLessThanOrEqual(llmRetry.MAX_STEP_ATTEMPTS);
        const records = runRecords(terminalOf(events).data.agentRunId);
        expect(records.filter(r => r.type === 'retry').length).toBeGreaterThanOrEqual(1);
    });
});
