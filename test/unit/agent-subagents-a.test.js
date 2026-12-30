// v2.4 phase A: subagent data/runtime skeleton.
// Covers: run-header subagent fields + legacy fallback, RECORD_TYPES,
// listRuns includeSubagents filtering, reconcile skip, cascade delete,
// store settings defaults, manager tree/controller/drain, bounded result,
// and reentrant runAgentLoop (child run finishes while parent continues).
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

jest.mock('../../src/js/main/store', () => {
    const actual = jest.requireActual('../../src/js/main/store');
    return {
        ...actual,
        resolveStoredProvider: jest.fn(),
        getAgentSettings: jest.fn(),
        getStore: jest.fn()
    };
});

const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider, DEFAULT_AGENT_SETTINGS, normalizeAgentSettings, normalizeSubagentSettings } = require('../../src/js/main/store');
const { handleAgentRequest, runAgentLoop, isChatControllerActive, getActiveAgentRunCount } = require('../../src/js/main/agent/loop');
const { RunStore, resetDefaultRunStore, getDefaultRunStore } = require('../../src/js/main/agent/session');
const { createAgentEmitter } = require('../../src/js/main/agent/events');
const { createToolRegistry } = require('../../src/js/main/agent/tools/registry');
const { closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const manager = require('../../src/js/main/agent/subagents/manager');
const result = require('../../src/js/main/agent/subagents/result');

let baseDir, workspaceDir, runsDir, store;
const workspace = () => ({ id: 'ws-1', name: 'ws', path: workspaceDir });

const header = {
    chatId: 'chat-1', requestId: 'req-1', providerId: 'prov-1', modelName: 'm',
    workspace: { id: 'ws-1', name: 'ws', path: 'C:\\ws' }, startedAt: 1000, maxSteps: 5, mode: 'agent'
};
const readLines = (runId) => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-subagent-a-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n');
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    jest.clearAllMocks();
    store = new RunStore({ baseDir: runsDir });
    getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [workspace()] : undefined, set: jest.fn() });
    getAgentSettings.mockReturnValue({
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 }
    });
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

describe('store: settings.agent.subagents defaults and clamping (AC-4)', () => {
    test('defaults are disabled and the section is frozen', () => {
        expect(DEFAULT_AGENT_SETTINGS.subagents).toEqual({
            enabled: false, maxConcurrent: 8, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60,
            maxSubagentsPerRun: 8
        });
        expect(Object.isFrozen(DEFAULT_AGENT_SETTINGS.subagents)).toBe(true);
    });

    test('legacy settings without subagents read the defaults; values are clamped', () => {
        const legacy = normalizeAgentSettings({ maxSteps: 7 });
        expect(legacy.subagents).toEqual(DEFAULT_AGENT_SETTINGS.subagents);
        expect(legacy.subagents.enabled).toBe(false);
        expect(normalizeSubagentSettings({
            enabled: true, maxConcurrent: 99, maxDepth: 0, subagentMaxSteps: 500, subagentToolCallBudget: -3,
            maxSubagentsPerRun: 99
        })).toEqual({ enabled: true, maxConcurrent: 32, maxDepth: 1, subagentMaxSteps: 50, subagentToolCallBudget: 1, maxSubagentsPerRun: 32 });
        expect(normalizeSubagentSettings({ enabled: 'yes' }).enabled).toBe(false);
        expect(normalizeSubagentSettings(null)).toEqual(DEFAULT_AGENT_SETTINGS.subagents);
    });
});

describe('session: run-header subagent fields and legacy fallback (AC-2)', () => {
    test('child run header carries parentRunId/rootRunId/depth/name/outputSchema/task', () => {
        const parent = store.createRun(header);
        const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
        const child = store.createRun({
            ...header, requestId: 'req-1#sa1', parentRunId: parent.runId, rootRunId: parent.runId,
            depth: 1, name: 'reviewer', task: '审查错误处理', outputSchema: schema
        });
        const lines = readLines(child.runId);
        expect(lines[0]).toMatchObject({
            type: 'run-header', parentRunId: parent.runId, rootRunId: parent.runId, depth: 1,
            name: 'reviewer', task: '审查错误处理', outputSchema: schema, requestId: 'req-1#sa1'
        });
        // Separate JSONL file and independent index entry.
        expect(fs.existsSync(path.join(runsDir, child.runId + '.jsonl'))).toBe(true);
        expect(child.runId).not.toBe(parent.runId);
        const index = JSON.parse(fs.readFileSync(path.join(runsDir, 'index.json'), 'utf8'));
        expect(index.runs[child.runId]).toMatchObject({ parentRunId: parent.runId, rootRunId: parent.runId, depth: 1, name: 'reviewer' });
    });

    test('root run writes depth 0 and rootRunId=runId with no parent', () => {
        const root = store.createRun(header);
        expect(root.header).toMatchObject({ depth: 0, rootRunId: root.runId, parentRunId: null });
        expect(root.header).not.toHaveProperty('name');
        expect(root.header).not.toHaveProperty('task');
        expect(root.header).not.toHaveProperty('outputSchema');
    });

    test('legacy header without subagent fields reads as a root run without rewriting the file', () => {
        const runId = 'run-legacy-0001';
        fs.mkdirSync(runsDir, { recursive: true });
        const legacyHeader = { type: 'run-header', v: 1, runId, chatId: 'chat-1', requestId: 'req-1', providerId: 'p', modelName: 'm', startedAt: 1000, maxSteps: 5, mode: 'agent', permissionMode: 'standard' };
        fs.writeFileSync(path.join(runsDir, runId + '.jsonl'), JSON.stringify(legacyHeader) + '\n', 'utf8');
        const info = store.getRunInfo(runId);
        expect(info.header).toMatchObject({ depth: 0, parentRunId: null, rootRunId: runId });
        expect(store.listRuns().map(run => run.runId)).toContain(runId);
        const onDisk = readLines(runId)[0];
        expect(onDisk).not.toHaveProperty('parentRunId');
        expect(onDisk).not.toHaveProperty('depth');
    });

    test('RECORD_TYPES accepts subagent-start/subagent-end and rejects unknown types', () => {
        const parent = store.createRun(header);
        expect(store.appendRecord(parent.runId, { type: 'subagent-start', subagentId: 'sa-1', name: 'reviewer', depth: 1 })).toBe(true);
        expect(store.appendRecord(parent.runId, { type: 'subagent-end', subagentId: 'sa-1', stopReason: 'completed' })).toBe(true);
        expect(store.appendRecord(parent.runId, { type: 'subagent-unknown' })).toBe(false);
        expect(readLines(parent.runId).map(record => record.type)).toEqual(['run-header', 'subagent-start', 'subagent-end']);
    });
});

describe('session: listRuns filtering and cascade delete (AC-3)', () => {
    let parent, child, grandchild;
    beforeEach(() => {
        parent = store.createRun({ ...header, startedAt: 1000 });
        child = store.createRun({
            ...header, startedAt: 2000, parentRunId: parent.runId, rootRunId: parent.runId, depth: 1, name: 'reviewer'
        });
        grandchild = store.createRun({
            ...header, startedAt: 3000, parentRunId: child.runId, rootRunId: parent.runId, depth: 2, name: 'sub-reviewer'
        });
        store.finishRun(parent.runId, { status: 'completed' });
        store.finishRun(child.runId, { status: 'completed' });
        store.finishRun(grandchild.runId, { status: 'completed' });
    });

    test('default listRuns hides subagent runs; includeSubagents shows all', () => {
        expect(store.listRuns().map(run => run.runId)).toEqual([parent.runId]);
        expect(store.listRuns({ includeSubagents: true }).map(run => run.runId)).toEqual([grandchild.runId, child.runId, parent.runId]);
        expect(store.listRuns({ includeSubagents: false }).map(run => run.runId)).toEqual([parent.runId]);
    });

    test('listRuns filters by parentRunId/rootRunId/depth', () => {
        expect(store.listRuns({ parentRunId: parent.runId, includeSubagents: true }).map(run => run.runId)).toEqual([child.runId]);
        expect(store.listRuns({ rootRunId: parent.runId, includeSubagents: true }).map(run => run.runId))
            .toEqual([grandchild.runId, child.runId, parent.runId]);
        expect(store.listRuns({ depth: 1, includeSubagents: true }).map(run => run.runId)).toEqual([child.runId]);
        expect(store.listRuns({ depth: 0 }).map(run => run.runId)).toEqual([parent.runId]);
        expect(store.listRuns({ parentRunId: parent.runId, includeSubagents: true })[0])
            .toMatchObject({ parentRunId: parent.runId, rootRunId: parent.runId, depth: 1, name: 'reviewer' });
        expect(store.listChildRuns(parent.runId).map(run => run.runId)).toEqual([child.runId]);
        expect(store.listChildRuns(child.runId).map(run => run.runId)).toEqual([grandchild.runId]);
    });

    test('deleteRunsForChats removes child runs together with the parent', () => {
        const removed = store.deleteRunsForChats(['chat-1']);
        expect(removed).toBe(3);
        expect(store.listRuns({ includeSubagents: true })).toEqual([]);
        expect(fs.existsSync(path.join(runsDir, child.runId + '.jsonl'))).toBe(false);
    });

    test('reconcileChats never creates a chat message for a subagent run', () => {
        const chats = [{ id: 'chat-1', title: 'c', messages: [] }];
        const reconciled = store.reconcileChats(chats);
        expect(reconciled.changed).toBe(true);
        expect(chats[0].messages).toHaveLength(1);
        expect(chats[0].messages[0].agent.runId).toBe(parent.runId);
    });
});

describe('subagents manager skeleton', () => {
    test('registerSubagent derives requestId, independent controller and tracks the tree', () => {
        const parentController = new AbortController();
        const node = manager.registerSubagent({
            rootRunId: 'run-parent', parentRunId: 'run-parent', parentRequestId: 'req-1',
            parentController, chatId: 'chat-1', name: 'reviewer', depth: 1
        });
        expect(node.subagentId).toBe('sa-1');
        expect(node.requestId).toBe('req-1#sa1');
        expect(node.controller).not.toBe(parentController);
        expect(node.controller.mode).toBe('subagent');
        expect(node.controller.chatId).toBe('chat-1');
        // The child never occupies the per-chat controller slot.
        expect(isChatControllerActive('chat-1')).toBe(false);
        expect(manager.attachChildRun(node.key, 'run-child-1')).toBe(true);
        expect(node.controller.runId).toBe('run-child-1');
        expect(manager.listSubagents('run-parent').map(item => item.subagentId)).toEqual(['sa-1']);
        expect(manager.childrenOf('run-parent').map(item => item.subagentId)).toEqual(['sa-1']);
        expect(manager.getActiveSubagentCount()).toBe(1);
    });

    test('aborting the parent controller aborts the child controller', () => {
        const parentController = new AbortController();
        const node = manager.registerSubagent({
            rootRunId: 'run-parent', parentRunId: 'run-parent', parentRequestId: 'req-1',
            parentController, chatId: 'chat-1', name: 'reviewer', depth: 1
        });
        expect(node.controller.signal.aborted).toBe(false);
        parentController.abort();
        expect(node.controller.signal.aborted).toBe(true);
        manager.finishSubagent(node.key, 'cancelled');
        expect(manager.getActiveSubagentCount()).toBe(0);
    });

    test('finishSubagent is idempotent and resolves done once', async () => {
        const node = manager.registerSubagent({ rootRunId: 'run-parent', parentRequestId: 'req-1', name: 'a' });
        let resolved = 0;
        node.done.then(() => { resolved++; });
        expect(manager.finishSubagent(node.key, 'completed')).toBe(true);
        expect(manager.finishSubagent(node.key, 'error')).toBe(false);
        await node.done;
        await Promise.resolve();
        expect(resolved).toBe(1);
        expect(manager.getSubagent(node.key).status).toBe('completed');
    });

    test('drainDescendants aborts deepest children first and force-cancels stragglers', async () => {
        const order = [];
        const parentController = new AbortController();
        const shallow = manager.registerSubagent({ rootRunId: 'run-parent', parentRequestId: 'req-1', parentController, name: 'shallow', depth: 1 });
        const deep = manager.registerSubagent({ rootRunId: 'run-parent', parentRequestId: 'req-1', parentController, name: 'deep', depth: 2 });
        shallow.controller.signal.addEventListener('abort', () => order.push('shallow'));
        deep.controller.signal.addEventListener('abort', () => order.push('deep'));
        const drained = await manager.drainDescendants('run-parent', 30);
        expect(drained).toBe(2);
        expect(order).toEqual(['deep', 'shallow']);
        expect(manager.getSubagent(shallow.key).status).toBe('cancelled');
        expect(manager.getSubagent(deep.key).status).toBe('cancelled');
        expect(manager.getActiveSubagentCount()).toBe(0);
        // Nothing left: a second drain is a no-op.
        expect(await manager.drainDescendants('run-parent', 30)).toBe(0);
    });
});

describe('subagents result boundedness (AC-10 groundwork)', () => {
    test('output is bounded to 8000 chars and flagged truncated', () => {
        const long = 'x'.repeat(9000);
        const built = result.buildSubagentResult({ output: long, stopReason: 'completed', name: 'reviewer' });
        expect(built.ok).toBe(true);
        expect(built.output).toHaveLength(8000);
        expect(built.truncated).toBe(true);
        expect(built.stopReason).toBe('completed');
        expect(result.buildSubagentResult({ output: 'short' }).truncated).toBeUndefined();
    });

    test('diagnostic is bounded to 4096 bytes, redacted and control-stripped', () => {
        const secret = 'sk-super-secret-value';
        const built = result.buildSubagentResult({
            ok: false, stopReason: 'error', diagnostic: 'failed with ' + secret + ' \u0007 ' + 'y'.repeat(9000), secrets: [secret]
        });
        expect(Buffer.byteLength(built.diagnostic, 'utf8')).toBeLessThanOrEqual(4096);
        expect(built.diagnostic).not.toContain(secret);
        expect(built.diagnostic).not.toContain('\u0007');
    });

    test('outputSchema mismatch returns ok:false with output_schema_mismatch and no structured', () => {
        const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
        const mismatch = result.buildSubagentResult({ output: 'raw text', outputSchema: schema, structured: { ok: 'yes' } });
        expect(mismatch.ok).toBe(false);
        expect(mismatch.stopReason).toBe('error');
        expect(mismatch.diagnostic).toBe('output_schema_mismatch');
        expect(mismatch).not.toHaveProperty('structured');
        const missing = result.buildSubagentResult({ output: 'raw text', outputSchema: schema });
        expect(missing.ok).toBe(false);
        expect(missing.diagnostic).toBe('output_schema_mismatch');
        const valid = result.buildSubagentResult({ output: 'done', outputSchema: schema, structured: { ok: true } });
        expect(valid.ok).toBe(true);
        expect(valid.structured).toEqual({ ok: true });
    });
});

describe('reentrant runAgentLoop: child run finishes while the parent continues (AC-1)', () => {
    test('parent and child share one driver with independent emitters/seq/JSONL', async () => {
        let releaseParent;
        const parentGate = new Promise(resolve => { releaseParent = resolve; });
        let callIndex = 0;
        let phase = 'parent';
        consumeResponse.mockImplementation(async (response, reply) => {
            if (phase === 'child') {
                reply('stream-chunk', { content: 'CHILD-DONE', firstTokenLatency: 2 });
                return { content: 'CHILD-DONE', toolCalls: [], usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, model: 'm', finishReason: 'stop' };
            }
            callIndex++;
            if (callIndex === 1) {
                // Parent first step waits until the child has finished.
                await parentGate;
                return { content: '', toolCalls: [{ id: 'call_1', name: 'read_file', args: '{"path":"README.md"}' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm', finishReason: 'tool_calls' };
            }
            if (callIndex === 2) {
                return { content: 'PARENT-FINAL', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm', finishReason: 'stop' };
            }
            throw new Error('unexpected extra model request');
        });

        const parentEvents = [];
        let parentRunId = null;
        const parentEvent = {
            reply: (channel, data) => {
                parentEvents.push({ channel, data });
                if (channel === 'agent-event' && data.type === 'agent-run-start') parentRunId = data.runId;
            }
        };
        const parentPromise = handleAgentRequest(parentEvent, {
            requestId: 'req-parent', chatId: 'chat-1', providerId: 'prov-1', modelName: 'agent-model',
            systemPrompt: 'sys', messages: [{ role: 'user', content: 'parent task' }],
            enableThinking: false, mode: 'agent', workspaceId: 'ws-1', agent: { maxSteps: 4 },
            modelCapabilities: { tools: true }, agentRunRefs: []
        });
        // Wait for the parent to reach its first model call and create its run.
        while (callIndex < 1 || !parentRunId) await new Promise(resolve => setTimeout(resolve, 5));

        // Child run: its own run file, emitter, controller and history.
        const childRun = store.createRun({
            chatId: 'chat-1', requestId: 'req-parent#sa1', providerId: 'prov-1', modelName: 'agent-model',
            workspace: workspace(), startedAt: Date.now(), maxSteps: 3, mode: 'agent', permissionMode: 'standard',
            parentRunId, rootRunId: parentRunId, depth: 1, name: 'reviewer', task: 'child task'
        });
        const childController = manager.createChildController(null);
        childController.requestId = 'req-parent#sa1';
        const childEvents = [];
        const childEmitter = createAgentEmitter(
            (channel, data) => childEvents.push({ channel, data }),
            { chatId: 'chat-1', requestId: 'req-parent#sa1', providerId: 'prov-1', modelName: 'agent-model', subagentId: 'sa-1', depth: 1 }
        );
        const settings = getAgentSettings();
        const childRegistry = createToolRegistry({ extraTools: [] });
        const childCtx = {
            run: childRun, chatId: 'chat-1', requestId: 'req-parent#sa1', providerId: 'prov-1', modelName: 'agent-model',
            emitter: childEmitter, controller: childController, broker: require('../../src/js/main/agent/approvals').getApprovalBroker(),
            runStore: store, registry: childRegistry, workspace: workspace(),
            toolCtx: { workspace: workspace(), signal: childController.signal, settings, sandboxPolicy: null, sandboxProjection: { sandboxMode: 'none', enforcement: 'none' } },
            history: [{ role: 'user', content: 'child task' }], systemContent: 'child system',
            maxSteps: 3, maxToolCallsPerStep: 16, permissionMode: 'standard', getEffectivePermissionMode: () => 'standard',
            settings, retryMax: 0, noTools: false,
            runSandbox: { sandboxMode: 'none', enforcement: 'none', backend: 'none', unenforced: ['network', 'read', 'write'] },
            enableThinking: false, temperature: undefined, top_p: undefined, max_tokens: undefined, maxTokenParameter: undefined,
            resolvedModelInfo: { reasoningEfforts: {}, compat: {} }, modelEchoReasoning: false, reasoningEffort: '',
            validContextWindow: 8192, explicitMaxTokens: null, maxResultChars: 24000,
            toolSchemas: [], toolSchemaTokens: 0, currentRunStartIndex: 0, modelSupportStore: null,
            endpoint: 'https://stored.invalid/v1', resolvedApiKey: 'stored-secret-key', resolvedApiKeyForRedaction: 'stored-secret-key',
            startedAt: Date.now(), depth: 1, subagentId: 'sa-1', parentRunId, state: {}
        };
        phase = 'child';
        const childLoopResult = await runAgentLoop(childCtx);
        phase = 'parent';
        store.finishRun(childRun.runId, { status: childLoopResult.terminalStatus, finalText: childLoopResult.finalText, usageTotal: childLoopResult.usageTotal });
        manager.finishSubagent('sa-1', 'completed');

        // Child: own JSONL, own terminal result, own seq starting at 1.
        expect(childLoopResult.terminalStatus).toBe('completed');
        expect(childLoopResult.finalText).toBe('CHILD-DONE');
        const childRecords = readLines(childRun.runId);
        expect(childRecords[0]).toMatchObject({ type: 'run-header', parentRunId, rootRunId: parentRunId, depth: 1, name: 'reviewer' });
        expect(childRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'completed', finalText: 'CHILD-DONE' });
        expect(childEvents.filter(item => item.channel === 'stream-chunk').map(item => item.data.content).join('')).toBe('CHILD-DONE');
        expect(Math.min(...childEvents.map(item => item.data.seq))).toBe(1);
        // The child's text never leaks into the parent's stream.
        expect(parentEvents.some(item => item.channel === 'stream-chunk' && String(item.data.content || '').includes('CHILD-DONE'))).toBe(false);
        // Child run did not occupy the parent's chat controller slot.
        expect(isChatControllerActive('chat-1')).toBe(true);
        expect(getActiveAgentRunCount()).toBe(1);

        // Release the parent: it continues to its final answer.
        releaseParent();
        await parentPromise;
        const parentEnd = parentEvents.find(item => item.channel === 'stream-end');
        expect(parentEnd.data.finalText).toBe('PARENT-FINAL');
        expect(parentEvents.find(item => item.channel === 'stream-end').data.agentStatus).toBe('completed');
        const parentRecords = readLines(parentRunId);
        expect(parentRecords[0]).toMatchObject({ depth: 0, rootRunId: parentRunId, parentRunId: null });
        expect(parentRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'completed' });
        expect(parentRecords.some(record => record.type === 'step-start' && record.step === 2)).toBe(true);
        expect(getActiveAgentRunCount()).toBe(0);
    });
});
