// v2.5 B: real handleAgentRequest loop access for tool output management
// (spill + read_spill, old-result pruning, repeat-call reminder).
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
    DEFAULT_AGENT_SETTINGS: { maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000, toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false }
}));

const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const manager = require('../../src/js/main/agent/subagents/manager');

jest.setTimeout(30000);
let baseDir, workspaceDir, runsDir;

function settingsWith(extra = {}) {
    return {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        skills: { enabled: false, disabled: [] },
        subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 },
        ...extra
    };
}

function makePayload(extra = {}) {
    return {
        requestId: 'req-output-1', chatId: 'chat-output', providerId: 'prov-1', modelName: 'agent-model',
        systemPrompt: 'SYS', messages: [{ role: 'user', content: 'do output management' }],
        enableThinking: false, mode: 'agent', workspaceId: 'ws-output',
        agent: { maxSteps: 8 }, modelCapabilities: { tools: true }, contextWindowTokens: 100000, agentRunRefs: [],
        ...extra
    };
}
const agentEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const readRunRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
const lastRequestBody = i => JSON.stringify(fetchRoundWithFallback.mock.calls[i][2]);
function eventSend() {
    const events = [];
    const broker = getApprovalBroker();
    const event = { reply: (channel, data) => { events.push({ channel, data }); if (channel === 'agent-event' && data && data.type === 'agent-approval-request') queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' })); } };
    return { event, events };
}
function modelStep(overrides = {}) {
    return { content: '', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'agent-model', finishReason: 'stop', ...overrides };
}

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    closeAllApprovals();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-output-loop-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n');
    fs.writeFileSync(path.join(workspaceDir, 'medium.txt'), 'm'.repeat(12000));
    fs.writeFileSync(path.join(workspaceDir, 'big.txt'), 'b'.repeat(30000));
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [{ id: 'ws-output', name: 'ws', path: workspaceDir }] : undefined, set: jest.fn() });
    getAgentSettings.mockReturnValue(settingsWith());
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'stored-secret-key' });
    fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
    fetchRoundWithFallback.mockClear();
    consumeResponse.mockClear();
});
afterEach(() => {
    closeAllApprovals(); permissionState.clearAllPermissionStates(); manager.resetSubagentManager(); resetDefaultRunStore();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

describe('v2.5 B loop: spill -> model sees spillId -> read_spill retrieves content', () => {
    test('large read_file result is spilled; model view is valid JSON with spillId; read_spill returns a slice', async () => {
        let index = 0;
        const toolSnapshots = [];
        consumeResponse.mockImplementation(async () => {
            const latest = fetchRoundWithFallback.mock.calls[fetchRoundWithFallback.mock.calls.length - 1];
            toolSnapshots.push(((latest && latest[2] && latest[2].tools) || []).map(t => t.function.name));
            if (index === 0) { index++; return modelStep({ toolCalls: [{ id: 'call_big', name: 'read_file', args: JSON.stringify({ path: 'big.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index++; return modelStep({ toolCalls: [{ id: 'call_spill', name: 'read_spill', args: JSON.stringify({ id: 'sp-1', offset: 0, limit: 100 }) }], finishReason: 'tool_calls' }); }
            index++; return modelStep({ content: 'SPILL-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload());
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('SPILL-DONE');

        const firstResult = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'read_file');
        expect(firstResult.spilled).toBe(true);
        expect(firstResult.spillId).toBe('sp-1');
        expect(firstResult.spillChars).toBeGreaterThan(24000);
        // read_spill's schema is withheld before the first spill and appears afterwards.
        expect(toolSnapshots[0]).not.toContain('read_spill');
        expect(toolSnapshots[1]).toContain('read_spill');

        // Step 2's request sees the JSON spill view, not the original 30k body.
        const toolMsg = fetchRoundWithFallback.mock.calls[1][2].messages.find(m => m.role === 'tool');
        const view = JSON.parse(toolMsg.content);
        expect(view).toMatchObject({ ok: true, _spilled: true, _modelTruncated: true, spillId: 'sp-1' });
        expect(view.hint).toContain('read_spill');
        expect(view.hint).toContain('sp-1');
        expect(view.totalChars).toBe(firstResult.outputChars);
        expect(view.preview.startsWith('b')).toBe(false); // JSON prefix
        expect(view.preview).toContain('"content"');

        const readResult = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'read_spill');
        expect(readResult.status).toBe('ok');
        const readPayload = JSON.parse(readResult.outputPreview);
        expect(readPayload).toMatchObject({ ok: true, id: 'sp-1', offset: 0, limit: 100, eof: false });
        expect(readPayload.content.length).toBe(100);

        const runId = terminal.data.agentRunId;
        const records = readRunRecords(runId);
        expect(records.some(r => r.type === 'spill' && r.spillId === 'sp-1' && r.callId === 'call_big')).toBe(true);
        const tr = records.find(r => r.type === 'tool-result' && r.callId === 'call_big');
        expect(tr).toMatchObject({ spillId: 'sp-1', spilled: true });
        expect(typeof tr.modelChars).toBe('number');
        expect(fs.existsSync(path.join(runsDir, 'spill', runId, 'sp-1.txt'))).toBe(true);
    });
});

describe('v2.5 B loop: old result pruning', () => {
    test('an old 12k tool result is pruned before the next step; latest step is not', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index++; return modelStep({ toolCalls: [{ id: 'call_m1', name: 'read_file', args: JSON.stringify({ path: 'medium.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index++; return modelStep({ toolCalls: [{ id: 'call_m2', name: 'read_file', args: JSON.stringify({ path: 'README.md' }) }], finishReason: 'tool_calls' }); }
            index++; return modelStep({ content: 'PRUNE-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-output-prune' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PRUNE-DONE');

        const step3Body = fetchRoundWithFallback.mock.calls[2][2];
        const toolMsgs = step3Body.messages.filter(m => m.role === 'tool');
        expect(toolMsgs.some(m => typeof m.content === 'string' && m.content.includes('已裁剪：旧工具结果原文'))).toBe(true);
        // At step2 the old result had not been pruned yet (still the latest step).
        expect(JSON.stringify(fetchRoundWithFallback.mock.calls[1][2])).not.toContain('已裁剪：旧工具结果原文');

        const records = readRunRecords(terminal.data.agentRunId);
        expect(records.some(r => r.type === 'pruned' && r.count === 1 && r.freedChars > 0)).toBe(true);
    });
});

describe('v2.5 B loop: duplicate call reminder', () => {
    test('same tool+args thrice appends reminder to model content and emits repeat_tool_call notice without blocking', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index < 3) { index++; return modelStep({ toolCalls: [{ id: 'call_r' + index, name: 'read_file', args: JSON.stringify({ path: 'README.md' }) }], finishReason: 'tool_calls' }); }
            index++; return modelStep({ content: 'REPEAT-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-output-repeat' }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('REPEAT-DONE');
        const notice = agent.find(data => data.type === 'agent-notice' && data.code === 'repeat_tool_call');
        expect(notice).toMatchObject({ level: 'info', count: 3, tool: 'read_file' });
        expect(notice.message).toContain('第 3 次');
        const lastRequest = JSON.stringify(fetchRoundWithFallback.mock.calls[3][2]);
        expect(lastRequest).toContain('重复调用提醒');
        // reminder is appended to model content only, not to stored tool-result content
        const records = readRunRecords(terminal.data.agentRunId);
        const storedResult = records.find(r => r.type === 'tool-result' && r.callId === 'call_r1');
        expect(String(storedResult.content)).not.toContain('重复调用提醒');
    });
});

describe('v2.5 fix (V25-2/D2): child run spill injects read_spill once', () => {
    test('after a child spill, the next child request has exactly one read_spill and unique tool names', async () => {
        getAgentSettings.mockReturnValue(settingsWith({
            subagents: { enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 6, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 }
        }));
        const toolSnapshots = [];
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            const latest = fetchRoundWithFallback.mock.calls[fetchRoundWithFallback.mock.calls.length - 1];
            toolSnapshots.push((((latest && latest[2] && latest[2].tools) || [])).map(t => t.function.name));
            if (index === 0) { index++; return modelStep({ toolCalls: [{ id: 'p_sa', name: 'subagent', args: JSON.stringify({ task: 'child read big', name: 'reader' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index++; return modelStep({ toolCalls: [{ id: 'c_read', name: 'read_file', args: JSON.stringify({ path: 'big.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 2) { index++; return modelStep({ content: 'CHILD-DONE' }); }
            index++;
            return modelStep({ content: 'PARENT-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-output-child-spill' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-DONE');
        // [0]=parent step1, [1]=child step1, [2]=child step2 (after spill), [3]=parent step2
        expect(toolSnapshots[1]).not.toContain('read_spill');
        const childAfterSpill = toolSnapshots[2];
        expect(childAfterSpill.filter(name => name === 'read_spill')).toHaveLength(1);
        expect(new Set(childAfterSpill).size).toBe(childAfterSpill.length);
    });
});
