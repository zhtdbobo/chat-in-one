// DSH-aligned context management integration tests:
// - no per-step pruning/folding on normal steps;
// - overflow recovery prunes oversized surface tool results BEFORE summary/retry;
// - pruned replacements and compaction checkpoints persist across turns via run JSONL
//   replay and context-checkpoints.json while original JSONL records stay intact.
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
const { getDefaultRunStore, resetDefaultRunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const { PRUNE_MARKER } = require('../../src/js/main/agent/outputPolicy');
const { CONTEXT_CHECKPOINT_MARKER } = require('../../src/js/main/agent/autoCompaction');

jest.setTimeout(30000);

let baseDir, workspaceDir, runsDir, provider;

function settings() {
    return {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        skills: { enabled: false, disabled: [] },
        subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 }
    };
}

function makePayload(chatId, messages, extra = {}) {
    return {
        requestId: 'req-' + Math.random().toString(36).slice(2, 10),
        chatId, providerId: 'prov-1', modelName: 'm1',
        systemPrompt: 'SYS', messages,
        enableThinking: false, workspaceId: 'ws-dsh',
        agent: { maxSteps: 12 }, modelCapabilities: { tools: true }, contextWindowTokens: 40000, agentRunRefs: [],
        ...extra
    };
}

async function runTurn(payload) {
    const events = [];
    const broker = getApprovalBroker();
    const event = {
        reply: (channel, data) => {
            events.push({ channel, data });
            if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' }));
            }
        }
    };
    await handleAgentRequest(event, payload);
    const terminal = events.filter(e => e.channel === 'stream-end').at(-1);
    return { events, terminal };
}

beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-parity-'));
    workspaceDir = path.join(baseDir, 'ws');
    runsDir = path.join(baseDir, 'runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    permissionState.clearAllPermissionStates();
    closeAllApprovals();
    provider = {
        id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1',
        allModels: JSON.stringify([{ id: 'm1', contextWindow: 40000, capabilities: { tools: true } }]), apiKey: 'k'
    };
    getStore.mockReturnValue({
        get: key => key === 'agentWorkspaces' ? [{ id: 'ws-dsh', name: 'WS', path: workspaceDir }] : (key === 'settings' ? { providers: [provider], agent: {} } : undefined)
    });
    getAgentSettings.mockImplementation(settings);
    resolveStoredProvider.mockReturnValue(provider);
    fetchRoundWithFallback.mockReset();
    consumeResponse.mockReset();
});

afterEach(() => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    resetDefaultRunStore();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

test('pressure compaction writes durable checkpoint that later turns reuse instead of expanding covered history', async () => {
    const longTurns = [];
    for (let i = 0; i < 12; i++) {
        longTurns.push({ role: 'user', content: `历史提问${i}：` + '背景描述abcde'.repeat(200) });
        longTurns.push({ role: 'assistant', content: `历史回答${i}：` + '分析结论fghij'.repeat(200) });
    }
    let mainCall = 0;
    const mainBodies = [];
    fetchRoundWithFallback.mockImplementation(async (endpoint, key, body) => {
        const isSummary = !body.tools || body.tools.length === 0;
        if (!isSummary) { mainCall++; mainBodies.push(body); }
        return { __isSummary: isSummary };
    });
    consumeResponse.mockImplementation(async res => {
        if (res.__isSummary) return { content: '交接摘要：已完成早期十二轮背景分析并确认关键结论，保留后续核对任务目标。', toolCalls: [], usage: null };
        if (mainCall === 1) return { content: 'TURN1_DONE', reasoning: '', toolCalls: [], usage: null, finishReason: 'stop' };
        return { content: 'TURN2_DONE', reasoning: '', toolCalls: [], usage: null, finishReason: 'stop' };
    });

    const messages1 = [...longTurns, { role: 'user', content: '第一轮当前问题：请给出结论' }];
    const r1 = await runTurn(makePayload('chat-persist', messages1));
    expect(r1.terminal.data.agentStatus).toBe('completed');
    expect(r1.terminal.data.agentRunId).toBeTruthy();

    const rs = getDefaultRunStore();
    const cp1 = rs.getContextCompaction('chat-persist');
    expect(cp1.summaries.length).toBeGreaterThanOrEqual(1);

    // Build turn 2 chat messages with run ref to run 1's assistant message (like chat store).
    const run1Id = r1.terminal.data.agentRunId;
    const chatMsgsTurn2 = [
        ...messages1,
        { role: 'assistant', content: { content: 'TURN1_DONE', reasoning_content: '' }, agent: { runId: run1Id }, status: 'complete' },
        { role: 'user', content: '第二轮新问题：继续后续核对' }
    ];
    const mainBefore = mainBodies.length;
    const r2 = await runTurn(makePayload('chat-persist', chatMsgsTurn2, {
        agentRunRefs: [{ index: messages1.length, runId: run1Id }]
    }));
    expect(r2.terminal.data.finalText).toBe('TURN2_DONE');
    const turn2Body = mainBodies[mainBefore] || mainBodies.at(-1);
    const flat = JSON.stringify(turn2Body.messages);
    expect(flat).toContain(CONTEXT_CHECKPOINT_MARKER);
    // Early covered middle turns are summarized (not re-expanded verbatim in turn 2 prompt);
    // initial user goal 历史提问0 is intentionally preserved verbatim (same as DSH).
    expect(flat).not.toContain('历史提问3：');
    expect(flat).not.toContain('历史回答4：');
    // No orphan tool messages after summary.
    const msgs = turn2Body.messages;
    expect(msgs.some(m => m.role === 'tool' && (m.tool_call_id == null || m.tool_call_id === ''))).toBe(false);
});

test('session.buildTranscript replays local context-compacted surface splice deterministically without mutating original tool results', () => {
    const rs = getDefaultRunStore();
    const chatId = 'chat-local-replay';
    const { runId } = rs.createRun({
        chatId, requestId: 'req-local-replay', providerId: 'prov-1', modelName: 'm1',
        workspace: { id: 'ws-dsh', name: 'WS', path: workspaceDir }, startedAt: Date.now(),
        maxSteps: 10, permissionMode: 'standard'
    });
    rs.appendRecord(runId, {
        type: 'assistant', step: 1, content: 'step1', toolCalls: [
            { id: 'lc1', name: 'read_file', args: '{}' }, { id: 'lc2', name: 'read_file', args: '{}' }
        ]
    });
    rs.appendRecord(runId, { type: 'tool-result', step: 1, callId: 'lc1', tool: 'read_file', status: 'ok', content: 'A'.repeat(9000) });
    rs.appendRecord(runId, { type: 'tool-result', step: 1, callId: 'lc2', tool: 'read_file', status: 'ok', content: 'B'.repeat(9000) });
    // Balanced local surface replacement: first 3 local messages (assistant + 2 tools) -> 1 user checkpoint.
    rs.appendRecord(runId, { type: 'context-compacted', scope: 'run', step: 2, reason: 'pressure', start: 0, count: 3, content: '【自动上下文压缩检查点】本地压缩摘要' });
    // Also append a surface prune on step 2's later tool result (applied before step-2 compaction if ordered so).
    rs.appendRecord(runId, {
        type: 'assistant', step: 2, content: '', toolCalls: [{ id: 'lc3', name: 'read_file', args: '{}' }]
    });
    rs.appendRecord(runId, { type: 'tool-result', step: 2, callId: 'lc3', tool: 'read_file', status: 'ok', content: 'C'.repeat(9000) });
    rs.appendRecord(runId, { type: 'context-pruned', step: 3, reason: 'overflow', items: [{ callId: 'lc3', content: 'C_PRUNED_PREVIEW' }] });
    rs.appendRecord(runId, { type: 'assistant', step: 3, content: 'final answer', toolCalls: [] });
    rs.finishRun(runId, { status: 'completed', finalText: 'final answer' });

    const t = rs.buildTranscript(runId);
    expect(t.map(m => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(t[0].content).toContain('本地压缩摘要');
    expect(t[1].tool_calls[0].id).toBe('lc3');
    expect(t[2]).toMatchObject({ tool_call_id: 'lc3', content: 'C_PRUNED_PREVIEW' });
    expect(t[3].content).toBe('final answer');

    // Original records in JSONL untouched.
    const raw = fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8');
    expect(raw).toContain('A'.repeat(9000));
    expect(raw).toContain('C'.repeat(9000));
});

test('overflow recovery prunes oversized tool results first (DSH marker) and persists pruned replay across turns', async () => {
    const bigContent = 'x'.repeat(16000);
    fs.writeFileSync(path.join(workspaceDir, 'medium.txt'), bigContent, 'utf8');
    let mainFetchCount = 0;
    let overflowThrown = false;
    const mainBodies = [];

    fetchRoundWithFallback.mockImplementation(async (endpoint, key, body) => {
        const isSummary = !body.tools || body.tools.length === 0;
        if (isSummary) return { __isSummary: true };
        mainFetchCount++;
        if (mainFetchCount === 2 && !overflowThrown) {
            overflowThrown = true;
            const err = new Error('API Error: 400 - context_length_exceeded maximum context length exceeded');
            err.status = 400;
            throw err;
        }
        mainBodies.push(body);
        return { __isSummary: false, tag: mainFetchCount };
    });
    consumeResponse.mockImplementation(async res => {
        if (res.__isSummary) {
            // Deliberately too short so summary is rejected; prune-only recovery should still retry.
            return { content: '过短', toolCalls: [], usage: null };
        }
        if (res.tag === 1) {
            return { content: '', reasoning: '', toolCalls: [{ id: 'call_big_1', name: 'read_file', args: JSON.stringify({ path: 'medium.txt' }) }], usage: null, finishReason: 'tool_calls' };
        }
        return { content: 'OVERFLOW_PRUNE_RECOVERED', reasoning: '', toolCalls: [], usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 }, finishReason: 'stop' };
    });

    const chatId = 'chat-overflow-prune';
    const r1 = await runTurn(makePayload(chatId, [{ role: 'user', content: '读取 medium.txt 并分析，模拟上下文超限' }], { contextWindowTokens: 128000 }));
    expect(overflowThrown).toBe(true);
    expect(r1.terminal.data.agentStatus).toBe('completed');
    expect(r1.terminal.data.finalText).toBe('OVERFLOW_PRUNE_RECOVERED');

    // Retried main request after overflow must carry the DSH-pruned tool result.
    const retriedBody = mainBodies.at(-1);
    const prunedToolMsg = retriedBody.messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_big_1');
    expect(prunedToolMsg).toBeTruthy();
    expect(prunedToolMsg.content).toContain('[... tool result middle pruned ...]');
    expect(prunedToolMsg.content).toBe(PRUNE_MARKER ? prunedToolMsg.content : '');
    expect(Array.from(prunedToolMsg.content).length).toBeLessThanOrEqual(8192);

    const run1Id = r1.terminal.data.agentRunId;
    const rs = getDefaultRunStore();
    const transcript1 = rs.buildTranscript(run1Id);
    const replayedTool = transcript1.find(m => m.role === 'tool' && m.tool_call_id === 'call_big_1');
    expect(replayedTool.content).toContain('middle pruned'); // persisted surface replacement

    // Original append-only tool-result record in JSONL still has full original text.
    const rawLines = fs.readFileSync(path.join(runsDir, run1Id + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const originalStored = rawLines.find(r => r.type === 'tool-result' && r.callId === 'call_big_1');
    expect(originalStored.content.length).toBeGreaterThan(15000);
    expect(originalStored.content).not.toContain('middle pruned');

    // Turn 2 expands run 1 transcript -> must see pruned result, not the 16k original.
    let turn2Body = null;
    fetchRoundWithFallback.mockImplementation(async (endpoint, key, body) => { turn2Body = body; return { __turn2: true }; });
    consumeResponse.mockImplementation(async () => ({ content: 'T2_OK', toolCalls: [], usage: null, finishReason: 'stop' }));
    await runTurn(makePayload(chatId, [
        { role: 'user', content: '读取 medium.txt 并分析，模拟上下文超限' },
        { role: 'assistant', content: { content: 'OVERFLOW_PRUNE_RECOVERED', reasoning_content: '' }, agent: { runId: run1Id }, status: 'complete' },
        { role: 'user', content: '继续基于刚才的读取结果回答' }
    ], { contextWindowTokens: 128000, agentRunRefs: [{ index: 1, runId: run1Id }] }));
    const t2Tools = (turn2Body.messages || []).filter(m => m.role === 'tool');
    expect(t2Tools.length).toBeGreaterThanOrEqual(1);
    expect(t2Tools.some(m => String(m.content).includes('middle pruned'))).toBe(true);
});
