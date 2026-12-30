// v2.4 D: restart reconciliation, continuation guard and compatibility/rollback.
// Covers AC-20 (cancel cascade), AC-22 (parent/child both running -> both
// interrupted; subagent run not continuable) and AC-23 (disabled switch back to
// v2.3.0 behaviour; legacy data readable; schemaVersion stays 2).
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
const { RunStore, resetDefaultRunStore, getDefaultRunStore, buildRunSummary } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const manager = require('../../src/js/main/agent/subagents/manager');
const { createDelegationRuntime } = require('../../src/js/main/agent/subagents/runtime');

jest.setTimeout(30000);

let baseDir, workspaceDir, runsDir, store;
const workspace = () => ({ id: 'ws-1', name: 'ws', path: workspaceDir });
const header = {
    chatId: 'chat-rec', requestId: 'req-rec', providerId: 'prov-1', modelName: 'm',
    workspace: { id: 'ws-1', name: 'ws', path: 'C:\\ws' }, startedAt: 1000, maxSteps: 5, mode: 'agent'
};
const readRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);

function settingsWith(subagents) {
    return {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        subagents: {
            enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60,
            ...(subagents || {})
        }
    };
}

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    closeAllApprovals();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-subagent-rec-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n');
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    jest.clearAllMocks();
    store = new RunStore({ baseDir: runsDir });
    getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [workspace()] : undefined, set: jest.fn() });
    getAgentSettings.mockReturnValue(settingsWith());
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'stored-secret-key' });
    fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
});

afterEach(() => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    resetDefaultRunStore();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

describe('restart reconciliation: parent + child both running (AC-22)', () => {
    test('markInterruptedRuns marks both interrupted; child run-end carries reason parent_interrupted', () => {
        const parent = store.createRun({ ...header, requestId: 'req-rec-1' });
        const child = store.createRun({
            ...header, requestId: 'req-rec-1#sa1', parentRunId: parent.runId, rootRunId: parent.runId,
            depth: 1, name: 'reviewer', task: 'child task'
        });
        store.appendRecord(parent.runId, { type: 'step-start', step: 1 });
        store.appendRecord(child.runId, { type: 'step-start', step: 1 });
        store.appendRecord(child.runId, { type: 'approval-request', step: 1, approvalId: 'ap-c1', callId: 'cw1', tool: 'write_file' });
        store.appendRecord(parent.runId, {
            type: 'subagent-start', subagentId: 'sa-1', runId: child.runId, name: 'reviewer', depth: 1, task: 'child task'
        });

        // Fresh process: nothing is owned by the current process.
        const restarted = new RunStore({ baseDir: runsDir });
        expect(restarted.markInterruptedRuns()).toBe(2);

        const parentEnd = readRecords(parent.runId).filter(r => r.type === 'run-end').pop();
        const childEnd = readRecords(child.runId).filter(r => r.type === 'run-end').pop();
        expect(parentEnd).toMatchObject({ status: 'interrupted' });
        expect(childEnd).toMatchObject({ status: 'interrupted', reason: 'parent_interrupted' });
        // Pending child approval invalidated (never auto-allow).
        const decision = readRecords(child.runId).find(r => r.type === 'approval-decision');
        expect(decision).toMatchObject({ approvalId: 'ap-c1', decision: 'cancelled', by: 'run' });
        // Index reflects both.
        const index = JSON.parse(fs.readFileSync(path.join(runsDir, 'index.json'), 'utf8'));
        expect(index.runs[parent.runId].status).toBe('interrupted');
        expect(index.runs[child.runId].status).toBe('interrupted');
    });

    test('a child whose parent already ended is still marked interrupted (plain, not parent_interrupted); a running run with no parent is plain interrupted', () => {
        const parent = store.createRun({ ...header, requestId: 'req-rec-2' });
        const child = store.createRun({
            ...header, requestId: 'req-rec-2#sa1', parentRunId: parent.runId, rootRunId: parent.runId, depth: 1, name: 'reviewer'
        });
        const orphan = store.createRun({ ...header, requestId: 'req-rec-3' });
        store.finishRun(parent.runId, { status: 'completed' });
        const restarted = new RunStore({ baseDir: runsDir });
        expect(restarted.markInterruptedRuns()).toBe(2);
        const childEnd = readRecords(child.runId).filter(r => r.type === 'run-end').pop();
        expect(childEnd).toMatchObject({ status: 'interrupted' });
        expect(childEnd.reason).toBeUndefined();
        const orphanEnd = readRecords(orphan.runId).filter(r => r.type === 'run-end').pop();
        expect(orphanEnd).toMatchObject({ status: 'interrupted' });
        expect(orphanEnd.reason).toBeUndefined();
    });

    test('reconcileChats never creates a child message; parent message restores child cards from run records', () => {
        const parent = store.createRun({ ...header, requestId: 'req-rec-4' });
        const child = store.createRun({
            ...header, requestId: 'req-rec-4#sa1', parentRunId: parent.runId, rootRunId: parent.runId,
            depth: 1, name: 'reviewer', task: 'review the code'
        });
        store.appendRecord(parent.runId, {
            type: 'subagent-start', subagentId: 'sa-1', runId: child.runId, name: 'reviewer', depth: 1,
            task: 'review the code', permissionMode: 'standard'
        });
        store.appendRecord(parent.runId, {
            type: 'subagent-end', subagentId: 'sa-1', runId: child.runId, name: 'reviewer', depth: 1,
            stopReason: 'completed', status: 'completed', durationMs: 321,
            usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 }
        });
        const restarted = new RunStore({ baseDir: runsDir });
        restarted.markInterruptedRuns();
        const chats = [{ id: 'chat-rec', title: 'c', messages: [] }];
        const reconciled = restarted.reconcileChats(chats);
        expect(reconciled.changed).toBe(true);
        const agentMessages = chats[0].messages.filter(m => m.role === 'assistant' && m.agent);
        expect(agentMessages).toHaveLength(1);
        expect(agentMessages[0].agent.runId).toBe(parent.runId);
        const subagents = agentMessages[0].agent.subagents;
        expect(Array.isArray(subagents)).toBe(true);
        expect(subagents).toHaveLength(1);
        expect(subagents[0]).toMatchObject({
            subagentId: 'sa-1', name: 'reviewer', depth: 1, status: 'completed',
            stopReason: 'completed', durationMs: 321, usage: { total_tokens: 12 }, runId: child.runId
        });
    });

    test('buildRunSummary of an interrupted parent reports a still-running child as interrupted', () => {
        const parent = store.createRun({ ...header, requestId: 'req-rec-5' });
        const child = store.createRun({
            ...header, requestId: 'req-rec-5#sa1', parentRunId: parent.runId, rootRunId: parent.runId, depth: 1, name: 'slow'
        });
        store.appendRecord(parent.runId, { type: 'subagent-start', subagentId: 'sa-1', runId: child.runId, name: 'slow', depth: 1, task: 't' });
        store.finishRun(parent.runId, { status: 'interrupted' });
        store.finishRun(child.runId, { status: 'interrupted' });
        const summary = store.summarizeRun(parent.runId);
        expect(summary.status).toBe('interrupted');
        expect(summary.agent.subagents[0]).toMatchObject({ subagentId: 'sa-1', status: 'interrupted' });
        // The child's own summary is readable too.
        expect(store.summarizeRun(child.runId).status).toBe('interrupted');
    });
});

describe('continueFromRunId guard: a subagent run is not continuable (AC-22)', () => {
    test('continueFromRunId pointing at a child run fails with subagent_not_continuable and creates no run', async () => {
        const parent = store.createRun({ ...header, chatId: 'chat-rec', requestId: 'req-rec-c' });
        const child = store.createRun({
            ...header, chatId: 'chat-rec', requestId: 'req-rec-c#sa1', parentRunId: parent.runId,
            rootRunId: parent.runId, depth: 1, name: 'reviewer'
        });
        store.finishRun(parent.runId, { status: 'interrupted' });
        store.finishRun(child.runId, { status: 'interrupted' });
        const filesBefore = fs.readdirSync(runsDir).filter(name => name.endsWith('.jsonl')).length;
        const events = [];
        const event = { reply: (channel, data) => events.push({ channel, data }) };
        await handleAgentRequest(event, {
            requestId: 'req-rec-cont', chatId: 'chat-rec', providerId: 'prov-1', modelName: 'agent-model',
            systemPrompt: 'sys', messages: [{ role: 'user', content: 'continue' }],
            enableThinking: false, mode: 'agent', workspaceId: 'ws-1', agent: { maxSteps: 4 },
            modelCapabilities: { tools: true }, agentRunRefs: [],
            continueFromRunId: child.runId
        });
        const terminal = events.find(item => item.channel === 'stream-error' || item.channel === 'stream-end');
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data.error).toContain('subagent_not_continuable');
        expect(terminal.data.code).toBe('subagent_not_continuable');
        // No new run file, no stream-end.
        expect(fs.readdirSync(runsDir).filter(name => name.endsWith('.jsonl')).length).toBe(filesBefore);
        expect(events.some(item => item.channel === 'stream-end')).toBe(false);
        // The parent run (interrupted) is still continuable in principle: the
        // guard is specifically about child runs.
        expect(buildRunSummary(store._parseRunFile(child.runId), child.runId).status).toBe('interrupted');
    });
});

describe('cancel cascade (AC-20): parent stop cancels children first', () => {
    test('drainDescendants aborts children and cancels their pending approvals; active controllers reach 0', async () => {
        const parentController = new AbortController();
        const node = manager.registerSubagent({
            rootRunId: 'run-cancel', parentRunId: 'run-cancel', parentRequestId: 'req-cancel',
            parentController, chatId: 'chat-rec', name: 'worker', depth: 1
        });
        // Mirror runtime.js: a child abort cancels its own pending approvals.
        const onChildAbort = () => { try { getApprovalBroker().cancelRun(node.requestId); } catch (_) {} };
        node.controller.signal.addEventListener('abort', onChildAbort, { once: true });
        const broker = getApprovalBroker();
        const opened = broker.open({
            requestId: node.requestId, runId: 'run-child', step: 1, callId: 'c1', tool: 'write_file',
            source: 'builtin', risk: 'write', title: '写入文件', target: { path: 'a.txt' },
            args: { path: 'a.txt' }, emit: () => {}
        });
        expect(broker.has(node.requestId, opened.approvalId)).toBe(true);
        const drained = await manager.drainDescendants('run-cancel', 100);
        expect(drained).toBe(1);
        expect(node.controller.signal.aborted).toBe(true);
        // The broker rejects the pending promise with AbortError; the loop maps
        // that to a 'cancelled' decision (never executes the tool).
        const outcome = await opened.promise.then(value => value, error => error && error.name);
        expect(outcome).toBe('AbortError');
        expect(broker.has(node.requestId, opened.approvalId)).toBe(false);
        expect(manager.getActiveSubagentCount()).toBe(0);
    });
});

describe('gates: concurrency / depth / per-root cap (AC-17/18/19)', () => {
    function hostFor(overrides = {}) {
        const run = store.createRun({ ...header, requestId: 'req-gate' });
        const events = [];
        const reply = (channel, data) => events.push({ channel, ...data });
        return {
            run,
            events,
            host: {
                run, chatId: 'chat-rec', requestId: 'req-gate', providerId: 'prov-1', modelName: 'm',
                depth: 0, subagentId: null, emitter: { emit: (channel, data) => events.push({ type: channel, ...data }) },
                controller: new AbortController(), runStore: store,
                broker: { cancelRun: jest.fn(), open: jest.fn() },
                workspace: workspace(), getPermissionMode: () => 'standard',
                settings: settingsWith({ enabled: true }),
                subagents: { enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 },
                maxToolCallsPerStep: 16, retryMax: 0, maxSteps: 6,
                shared: { reply, systemPrompt: 'sys', agentsMd: null, resolvedModelInfo: { reasoningEfforts: {}, compat: {} }, modelSupportStore: null },
                buildToolSchemas: registry => registry.toolSchemas(),
                runChildLoop: jest.fn(async () => ({ terminalStatus: 'completed', finalText: 'ok', usageTotal: { total_tokens: 1 } })),
                ...overrides
            }
        };
    }

    test('third concurrent spawn -> concurrency_limit (not queued); duplicate name -> duplicate_subagent_name; per-root cap -> subagent_limit', () => {
        const { host, run } = hostFor();
        const runtime = createDelegationRuntime({ ...host, subagents: { ...host.subagents, maxSubagentsPerRun: 4 } });
        const a = manager.registerSubagent({ rootRunId: run.runId, parentRunId: run.runId, parentRequestId: 'req-gate', parentController: host.controller, name: 'a', depth: 1 });
        const b = manager.registerSubagent({ rootRunId: run.runId, parentRunId: run.runId, parentRequestId: 'req-gate', parentController: host.controller, name: 'b', depth: 1 });
        expect(runtime.checkSpawn({ name: 'c' })).toMatchObject({ ok: false, code: 'concurrency_limit' });
        expect(runtime.checkSpawn({ name: 'a' })).toMatchObject({ ok: false, code: 'duplicate_subagent_name' });
        // Finish both, then fill the per-root cap (4).
        manager.finishSubagent(a.key, 'completed');
        manager.finishSubagent(b.key, 'completed');
        for (const name of ['d', 'e']) {
            const n = manager.registerSubagent({ rootRunId: run.runId, parentRunId: run.runId, parentRequestId: 'req-gate', parentController: host.controller, name, depth: 1 });
            manager.finishSubagent(n.key, 'completed');
        }
        expect(runtime.checkSpawn({ name: 'f' })).toMatchObject({ ok: false, code: 'subagent_limit' });
    });

    test('depth === maxDepth -> depth_limit; maxDepth 2 allows one nested level', () => {
        const { host, run } = hostFor();
        const depth1 = createDelegationRuntime({ ...host, depth: 1 });
        expect(depth1.checkSpawn({ name: 'x' })).toMatchObject({ ok: false, code: 'depth_limit' });
        const twoLevel = createDelegationRuntime({
            ...host, depth: 1,
            settings: settingsWith({ enabled: true, maxDepth: 2 }),
            subagents: { enabled: true, maxConcurrent: 2, maxDepth: 2, subagentMaxSteps: 12, subagentToolCallBudget: 60 }
        });
        expect(twoLevel.checkSpawn({ name: 'grandchild' })).toMatchObject({ ok: true });
    });

    test('budget exhaustion is reported before the approval card (checkSpawn budget_exhausted)', () => {
        const { host } = hostFor();
        const runtime = createDelegationRuntime(host);
        // Exhaust the shared pool's steps completely.
        const pool = runtime.budgetPool;
        expect(pool).toBeTruthy();
        pool.record('steps', pool.limits.steps);
        expect(runtime.checkSpawn({ name: 'late' })).toMatchObject({ ok: false, code: 'budget_exhausted' });
        expect(runtime.checkSpawn({ name: 'late' }).message).toContain('预算不足');
    });
});

describe('AC-23 compatibility and rollback', () => {
    test('subagents disabled: no delegation tools, no budget pool, no subagent records; legacy run readable', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ enabled: false }));
        consumeResponse.mockImplementation(async () => ({
            content: 'PLAIN-DONE', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            model: 'agent-model', finishReason: 'stop'
        }));
        const events = [];
        const event = { reply: (channel, data) => events.push({ channel, data }) };
        await handleAgentRequest(event, {
            requestId: 'req-off', chatId: 'chat-rec', providerId: 'prov-1', modelName: 'agent-model',
            systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }],
            enableThinking: false, mode: 'agent', workspaceId: 'ws-1', agent: { maxSteps: 4 },
            modelCapabilities: { tools: true }, agentRunRefs: []
        });
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PLAIN-DONE');
        const agent = events.filter(item => item.channel === 'agent-event').map(item => item.data);
        expect(agent.some(data => data.type === 'agent-subagent-start' || data.type === 'agent-subagent-end')).toBe(false);
        const runStart = agent.find(data => data.type === 'agent-run-start');
        expect(runStart).not.toHaveProperty('subagents');
        // Run header has the legacy-compatible root fields and no child records.
        const runId = terminal.data.agentRunId;
        const records = readRecords(runId);
        expect(records[0]).toMatchObject({ depth: 0, parentRunId: null });
        expect(records.some(r => r.type === 'subagent-start' || r.type === 'subagent-end')).toBe(false);

        // A legacy v2.3.0 run (no subagent fields at all) is still readable.
        const legacyId = 'run-legacyv2300001';
        const legacyDir = path.join(baseDir, 'legacy-runs');
        fs.mkdirSync(legacyDir, { recursive: true });
        fs.writeFileSync(path.join(legacyDir, legacyId + '.jsonl'), [
            JSON.stringify({
                type: 'run-header', v: 1, runId: legacyId, chatId: 'chat-legacy', requestId: 'req-legacy',
                providerId: 'p', modelName: 'm', workspace: null, startedAt: 1000, maxSteps: 5, mode: 'agent',
                permissionMode: 'standard', sandboxMode: 'none', enforcement: 'none'
            }),
            JSON.stringify({ type: 'step-start', step: 1 }),
            JSON.stringify({ type: 'assistant', step: 1, content: 'OLD-OK', toolCalls: [] }),
            JSON.stringify({ type: 'run-end', status: 'completed', finalText: 'OLD-OK', endedAt: 2000 })
        ].join('\n') + '\n', 'utf8');
        const oldStore = new RunStore({ baseDir: legacyDir });
        const oldRun = oldStore.getRun(legacyId);
        expect(oldRun.ok).toBe(true);
        expect(oldRun.header).toMatchObject({ depth: 0, parentRunId: null, rootRunId: legacyId });
        expect(oldRun.summary.agent).not.toHaveProperty('subagents');
        expect(oldRun.summary.agent.steps[0].toolCalls).toEqual([]);
        // Default run list hides nothing unexpected and lists the legacy run.
        expect(oldStore.listRuns({ chatId: 'chat-legacy' }).map(r => r.runId)).toEqual([legacyId]);
    });

    test('unknown future fields in a run header/records are ignored on read (rollback safety)', () => {
        const id = 'run-futurefield0001';
        const futureDir = path.join(baseDir, 'future-runs');
        fs.mkdirSync(futureDir, { recursive: true });
        fs.writeFileSync(path.join(futureDir, id + '.jsonl'), [
            JSON.stringify({
                type: 'run-header', v: 1, runId: id, chatId: 'chat-future', requestId: 'req-f', providerId: 'p',
                modelName: 'm', workspace: null, startedAt: 1000, maxSteps: 5, mode: 'agent', permissionMode: 'standard',
                someFutureField: { nested: true }, subagentsV5: [1, 2, 3]
            }),
            JSON.stringify({ type: 'subagent-start', subagentId: 'sa-1', name: 'x', futureFlag: true }),
            JSON.stringify({ type: 'subagent-end', subagentId: 'sa-1', status: 'completed', futureUsage: { a: 1 } }),
            JSON.stringify({ type: 'run-end', status: 'completed', endedAt: 2000 })
        ].join('\n') + '\n', 'utf8');
        const s = new RunStore({ baseDir: futureDir });
        const got = s.getRun(id);
        expect(got.ok).toBe(true);
        expect(got.header.someFutureField).toEqual({ nested: true });
        const summary = s.summarizeRun(id);
        expect(summary.status).toBe('completed');
        expect(summary.agent.subagents[0]).toMatchObject({ subagentId: 'sa-1', name: 'x', status: 'completed' });
        // Deleting/reconciling never throws.
        expect(s.listRuns({ chatId: 'chat-future' }).map(r => r.runId)).toEqual([id]);
    });

    test('settings normalisation is 6 fields (maxConcurrent & maxSubagentsPerRun clamped 1–32)', () => {
        const actual = jest.requireActual('../../src/js/main/store');
        const normalized = actual.normalizeSubagentSettings({
            enabled: true, maxConcurrent: 99, maxDepth: 99, subagentMaxSteps: 99, subagentToolCallBudget: 999,
            maxSubagentsPerRun: 99
        });
        expect(normalized).toEqual({
            enabled: true, maxConcurrent: 32, maxDepth: 2, subagentMaxSteps: 50, subagentToolCallBudget: 200,
            maxSubagentsPerRun: 32
        });
    });
});
