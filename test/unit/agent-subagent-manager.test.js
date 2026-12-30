// v2.4 B: subagent manager/tools semantics (duplicate name, depth/injection
// conditions, send_message/interrupt_agent, drain order) on top of the A-phase
// skeleton tests (agent-subagents-a.test.js).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const manager = require('../../src/js/main/agent/subagents/manager');
const { createSubagentTools, prepareListAgents, executeListAgents, prepareSendMessage, executeSendMessage, prepareInterruptAgent, executeInterruptAgent } = require('../../src/js/main/agent/subagents/tools');
const { createDelegationRuntime } = require('../../src/js/main/agent/subagents/runtime');
const { RunStore } = require('../../src/js/main/agent/session');

function baseHost(overrides = {}) {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-subagent-b-'));
    const runStore = new RunStore({ baseDir });
    const run = runStore.createRun({
        chatId: 'chat-1', requestId: 'req-1', providerId: 'p1', modelName: 'm1',
        workspace: { id: 'ws-1', name: 'ws', path: path.join(baseDir, 'ws') },
        startedAt: Date.now(), maxSteps: 20, mode: 'agent', permissionMode: 'standard'
    });
    const events = [];
    const emitter = { emit: (channel, data) => events.push({ type: channel, ...data }) };
    const reply = (channel, data) => events.push({ channel, ...data });
    return {
        baseDir, runStore, run, events, reply,
        host: {
            run, chatId: 'chat-1', requestId: 'req-1', providerId: 'p1', modelName: 'm1',
            depth: 0, subagentId: null, emitter, controller: new AbortController(),
            runStore, broker: { cancelRun: jest.fn(), open: jest.fn() },
            workspace: { id: 'ws-1', name: 'ws', path: path.join(baseDir, 'ws') },
            getPermissionMode: () => 'standard',
            settings: { subagents: { enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 } },
            subagents: { enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 },
            maxToolCallsPerStep: 16, retryMax: 0,
            shared: { reply, systemPrompt: 'sys', agentsMd: null, resolvedModelInfo: { reasoningEfforts: {}, compat: {} }, modelSupportStore: null },
            buildToolSchemas: registry => registry.toolSchemas(),
            runChildLoop: jest.fn(async (childCtx) => ({ terminalStatus: 'completed', finalText: 'child-ok', usageTotal: { total_tokens: 5 } })),
            ...overrides
        }
    };
}

beforeEach(() => { manager.resetSubagentManager(); });
afterEach(() => { manager.resetSubagentManager(); });

describe('v2.4 B manager: duplicate name, gates, tree helpers', () => {
    test('duplicate_subagent_name is rejected within the same root; the same name is allowed in another root', () => {
        const parentController = new AbortController();
        const a = manager.registerSubagent({ rootRunId: 'run-1', parentRunId: 'run-1', parentRequestId: 'req-1', parentController, name: 'reviewer', depth: 1 });
        expect(a).toBeTruthy();
        expect(manager.findSubagentByName('run-1', 'reviewer')).toBe(a);
        expect(manager.findSubagentByName('run-2', 'reviewer')).toBeNull();
        expect(manager.findSubagentByNameAnywhere('reviewer')).toBe(a);
        const b = manager.registerSubagent({ rootRunId: 'run-2', parentRunId: 'run-2', parentRequestId: 'req-2', name: 'reviewer', depth: 1 });
        expect(b.subagentId).toBe('sa-1'); // per-root counter
        expect(b.requestId).toBe('req-2#sa1');
    });

    test('runtime checkSpawn enforces duplicate name, depth, concurrency and per-root cap', async () => {
        const { host } = baseHost();
        const runtime = createDelegationRuntime(host);
        expect(runtime.checkSpawn({ name: 'a' })).toMatchObject({ ok: true });
        manager.registerSubagent({ rootRunId: host.run.runId, parentRunId: host.run.runId, parentRequestId: 'req-1', parentController: host.controller, name: 'a', depth: 1 });
        expect(runtime.checkSpawn({ name: 'a' })).toMatchObject({ ok: false, code: 'duplicate_subagent_name' });
        manager.registerSubagent({ rootRunId: host.run.runId, parentRunId: host.run.runId, parentRequestId: 'req-1', parentController: host.controller, name: 'b', depth: 1 });
        expect(runtime.checkSpawn({ name: 'c' })).toMatchObject({ ok: false, code: 'concurrency_limit' });

        // depth limit: at maxDepth no spawn is possible
        const deep = createDelegationRuntime({ ...host, depth: 1 });
        expect(deep.checkSpawn({ name: 'z' })).toMatchObject({ ok: false, code: 'depth_limit' });

        // per-root cap (explicit 4); default omitted cap is 8
        manager.resetSubagentManager();
        const cap4Runtime = createDelegationRuntime({ ...host, subagents: { ...host.subagents, maxSubagentsPerRun: 4 } });
        for (const name of ['s1', 's2', 's3', 's4']) {
            const node = manager.registerSubagent({ rootRunId: host.run.runId, parentRunId: host.run.runId, parentRequestId: 'req-1', parentController: host.controller, name, depth: 1 });
            manager.finishSubagent(node.key, 'completed');
        }
        expect(cap4Runtime.checkSpawn({ name: 's5' })).toMatchObject({ ok: false, code: 'subagent_limit' });
        expect(runtime.checkSpawn({ name: 's5' })).toMatchObject({ ok: true });
    });

    test('disabled feature never spawns', async () => {
        const { host } = baseHost();
        const runtime = createDelegationRuntime({
            ...host,
            settings: { subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 } },
            subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 }
        });
        expect(runtime.checkSpawn({ name: 'a' })).toMatchObject({ ok: false, code: 'subagents_disabled' });
    });
});

describe('v2.4 B send_message / interrupt_agent semantics', () => {
    test('send_message: running child gets a steer message; finished child queues; unknown / cross-tree errors', async () => {
        const { host } = baseHost();
        const runtime = createDelegationRuntime(host);
        const rootRunId = host.run.runId;
        const node = manager.registerSubagent({ rootRunId, parentRunId: rootRunId, parentRequestId: 'req-1', parentController: host.controller, name: 'reviewer', depth: 1 });
        const ctx = { delegation: runtime };
        const prepared = prepareSendMessage({ to: 'reviewer', message: 'please check tests' }, ctx);
        expect(prepared.ok).toBe(true);
        const sent = await executeSendMessage(prepared.args, ctx);
        expect(sent).toEqual({ ok: true, to: 'reviewer', delivery: 'steer' });
        expect(manager.consumeSteerMessages(node.key)).toEqual(['please check tests']);
        expect(manager.consumeSteerMessages(node.key)).toEqual([]);

        manager.finishSubagent(node.key, 'completed');
        const queued = await executeSendMessage({ to: 'reviewer', message: 'follow-up' }, ctx);
        expect(queued).toEqual({ ok: true, to: 'reviewer', delivery: 'queued' });
        expect(node.queuedMessages).toEqual(['follow-up']);

        expect(await executeSendMessage({ to: 'nobody', message: 'x' }, ctx)).toMatchObject({ ok: false, error: { code: 'unknown_subagent' } });
        // A child in another tree -> not_same_tree
        manager.registerSubagent({ rootRunId: 'other-root', parentRunId: 'other-root', parentRequestId: 'req-2', name: 'foreign', depth: 1 });
        expect(await executeSendMessage({ to: 'foreign', message: 'x' }, ctx)).toMatchObject({ ok: false, error: { code: 'not_same_tree' } });

        // validation
        expect(prepareSendMessage({ to: '', message: 'x' }, ctx)).toMatchObject({ ok: false });
        expect(prepareSendMessage({ to: 'reviewer', message: '' }, ctx)).toMatchObject({ ok: false });
        expect(prepareSendMessage({ to: 'reviewer', message: 'm'.repeat(2001) }, ctx)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareSendMessage({ to: 'reviewer', message: 'ok' }, { delegation: runtime })).toMatchObject({ ok: true });
    });

    test('interrupt_agent aborts the child, cancels its approvals and is idempotent (already_stopped)', async () => {
        const { host } = baseHost();
        const runtime = createDelegationRuntime(host);
        const rootRunId = host.run.runId;
        const node = manager.registerSubagent({ rootRunId, parentRunId: rootRunId, parentRequestId: 'req-1', parentController: host.controller, name: 'worker', depth: 1 });
        const ctx = { delegation: runtime };
        expect(prepareInterruptAgent({ name: 'worker' })).toMatchObject({ ok: true });
        const stopped = await executeInterruptAgent({ name: 'worker' }, ctx);
        expect(stopped).toEqual({ ok: true, name: 'worker', interrupted: true });
        expect(node.controller.signal.aborted).toBe(true);
        expect(host.broker.cancelRun).toHaveBeenCalledWith(node.requestId);
        // repeat -> already_stopped
        manager.finishSubagent(node.key, 'cancelled');
        expect(await executeInterruptAgent({ name: 'worker' }, ctx)).toMatchObject({ ok: false, error: { code: 'already_stopped' } });
        expect(await executeInterruptAgent({ name: 'ghost' }, ctx)).toMatchObject({ ok: false, error: { code: 'unknown_subagent' } });
        expect(prepareInterruptAgent({ name: '' })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    });

    test('list_agents returns bounded entries for the same tree only', async () => {
        const { host } = baseHost();
        const runtime = createDelegationRuntime(host);
        const rootRunId = host.run.runId;
        const node = manager.registerSubagent({
            rootRunId, parentRunId: rootRunId, parentRequestId: 'req-1', parentController: host.controller,
            name: 'reviewer', depth: 1, task: 't'.repeat(600)
        });
        manager.setSubagentResult(node.key, { usage: { total_tokens: 42 }, stopReason: 'completed', durationMs: 12 });
        manager.registerSubagent({ rootRunId: 'other-root', parentRunId: 'other-root', parentRequestId: 'req-2', name: 'foreign', depth: 1 });
        expect(prepareListAgents({})).toMatchObject({ ok: true, operation: 'list_agents' });
        const listed = await executeListAgents({}, { delegation: runtime });
        expect(listed.ok).toBe(true);
        expect(listed.agents).toHaveLength(1);
        expect(listed.agents[0]).toMatchObject({ subagentId: 'sa-1', name: 'reviewer', depth: 1, status: 'running', tokenUsage: 42 });
        expect(listed.agents[0].task.length).toBeLessThanOrEqual(400);
    });
});

describe('v2.4 B delegation injection conditions (AC-5)', () => {
    test('createSubagentTools are injected only when enabled and below maxDepth (loop-level wiring)', () => {
        const loopSource = fs.readFileSync(path.join(__dirname, '../../src/js/main/agent/loop.js'), 'utf8');
        // Injection is gated by enabled + noTools + builtin backend, and the
        // child runtime gates delegation tools again by childDepth < maxDepth.
        expect(loopSource).toContain('delegationAllowed');
        expect(loopSource).toContain('subagentSettings.enabled === true');
        expect(loopSource).toContain('subagentsTools.createSubagentTools()');
        const runtimeSource = fs.readFileSync(path.join(__dirname, '../../src/js/main/agent/subagents/runtime.js'), 'utf8');
        expect(runtimeSource).toContain('childDepth < maxDepth');
        expect(runtimeSource).toContain('childCanDelegate ? createSubagentTools() : []');
        // registry itself is not modified: extraTools mechanism only
        const registrySource = fs.readFileSync(path.join(__dirname, '../../src/js/main/agent/tools/registry.js'), 'utf8');
        expect(registrySource).not.toContain('subagent');
    });

    test('context guidance is appended only when subagentGuidance is true', () => {
        const context = require('../../src/js/main/agent/context');
        const without = context.buildSystemContent({ systemPrompt: 'sys' });
        expect(without).not.toContain('subagent');
        expect(without).toContain(context.AGENT_GUIDANCE);
        const withGuidance = context.buildSystemContent({ systemPrompt: 'sys', subagentGuidance: true });
        expect(withGuidance).toContain(context.SUBAGENT_GUIDANCE);
        expect(withGuidance).toContain('full-auto 不会继承');
        // default guidance length unchanged for existing context_trimmed assertions
        expect(context.AGENT_GUIDANCE.split('\n')).toHaveLength(10);
    });
});

describe('v2.4.x cleanup: manager hardening (V24-5/V24-6/V24-7/O1)', () => {
    test('V24-5: resolveNode no longer scans other trees by bare subagentId; internal key or rootRunId required', () => {
        const parentA = new AbortController();
        const a = manager.registerSubagent({
            rootRunId: 'root-a', parentRunId: 'root-a', parentRequestId: 'req-a',
            parentController: parentA, name: 'worker', depth: 1
        });
        const b = manager.registerSubagent({
            rootRunId: 'root-b', parentRunId: 'root-b', parentRequestId: 'req-b',
            parentController: new AbortController(), name: 'worker', depth: 1
        });
        expect(a.subagentId).toBe('sa-1');
        expect(b.subagentId).toBe('sa-1');
        expect(a.key).toBe('root-a|sa-1');
        expect(manager.getSubagent('sa-1')).toBeNull();
        expect(manager.getSubagent('sa-1', 'root-a')).toBe(a);
        expect(manager.getSubagent('sa-1', 'root-b')).toBe(b);
        // A bare id can never finish a node in an arbitrary tree.
        expect(manager.finishSubagent('sa-1', 'completed')).toBe(false);
        expect(a.status).toBe('running');
        expect(b.status).toBe('running');
        expect(manager.finishSubagent(a.key, 'completed')).toBe(true);
        expect(a.status).toBe('completed');
        expect(b.status).toBe('running');
        expect(manager.getSubagent('sa-1', 'root-a').status).toBe('completed');
        expect(manager.getSubagent('sa-1', 'root-b').status).toBe('running');
    });

    test('V24-6: steerQueue rejects beyond 16 messages or 32KB (explicit steer_queue_full, never silent drop)', async () => {
        const { host } = baseHost();
        const runtime = createDelegationRuntime(host);
        const rootRunId = host.run.runId;
        const node = manager.registerSubagent({
            rootRunId, parentRunId: rootRunId, parentRequestId: 'req-1',
            parentController: host.controller, name: 'worker', depth: 1
        });
        for (let i = 0; i < manager.MAX_STEER_QUEUE_LENGTH; i++) {
            expect(manager.deliverSubagentMessage(node, 'm' + i)).toEqual({ ok: true, delivery: 'steer' });
        }
        const full = manager.deliverSubagentMessage(node, 'one-more');
        expect(full).toMatchObject({ ok: false, code: 'steer_queue_full' });
        expect(full.message).toContain('16');
        expect(node.steerQueue).toHaveLength(16);
        expect(manager.consumeSteerMessages(node.key)).toHaveLength(16);
        // Byte ceiling: 5 × 2000 CJK chars = 30,000 UTF-8 bytes; the 6th
        // (36,000 bytes) is rejected before the 16-message limit is reached.
        const cjk = '汉'.repeat(2000);
        for (let i = 0; i < 5; i++) {
            expect(manager.deliverSubagentMessage(node, cjk)).toMatchObject({ ok: true, delivery: 'steer' });
        }
        expect(manager.deliverSubagentMessage(node, cjk)).toMatchObject({ ok: false, code: 'steer_queue_full' });
        expect(node.steerQueue).toHaveLength(5);
        const sent = await runtime.sendMessage('worker', cjk);
        expect(sent).toMatchObject({ ok: false, error: { code: 'steer_queue_full' } });
        expect(sent.error.message).toContain('32KB');
        // After consumption the queue accepts messages again.
        expect(manager.consumeSteerMessages(node.key)).toHaveLength(5);
        expect(manager.deliverSubagentMessage(node, 'after-drain')).toEqual({ ok: true, delivery: 'steer' });
    });

    test('V24-6: releaseRoot drops only that root tree/nodes/controllers and cancels stragglers', () => {
        const a = manager.registerSubagent({
            rootRunId: 'root-a', parentRunId: 'root-a', parentRequestId: 'req-a',
            parentController: new AbortController(), name: 'a1', depth: 1
        });
        const b = manager.registerSubagent({
            rootRunId: 'root-b', parentRunId: 'root-b', parentRequestId: 'req-b',
            parentController: new AbortController(), name: 'b1', depth: 1
        });
        expect(manager.getActiveSubagentCount()).toBe(2);
        expect(manager.releaseRoot('root-a')).toBe(true);
        expect(manager.listSubagents('root-a')).toEqual([]);
        expect(a.status).toBe('cancelled');
        expect(a.controller.signal.aborted).toBe(true);
        expect(manager.getSubagent(a.key)).toBeNull();
        expect(manager.getActiveSubagentCount()).toBe(1);
        expect(manager.listSubagents('root-b')).toEqual([b]);
        expect(manager.releaseRoot('root-a')).toBe(false);
        expect(manager.releaseRoot('root-b')).toBe(true);
        expect(manager.getActiveSubagentCount()).toBe(0);
        expect(manager.listSubagents('root-b')).toEqual([]);
    });

    test('V24-7: unexpected error mid-spawn marks node error, releases the reservation and finishes the child run', async () => {
        const { host } = baseHost();
        let calls = 0;
        const goodBuild = host.buildToolSchemas;
        host.buildToolSchemas = registry => {
            calls++;
            if (calls === 1) throw new Error('boom during tool schema build');
            return goodBuild(registry);
        };
        const runtime = createDelegationRuntime(host);
        const pool = runtime.budgetPool;
        expect(pool).toBeTruthy();
        const failed = await runtime.spawn({ name: 'broken', task: 'will fail' });
        expect(failed).toMatchObject({ ok: false, error: { code: 'subagent_run_failed' } });
        expect(failed.error.message).toContain('boom during tool schema build');
        const nodes = manager.listSubagents(host.run.runId);
        expect(nodes).toHaveLength(1);
        expect(nodes[0].status).toBe('error');
        expect(nodes[0].finished).toBe(true);
        expect(manager.getActiveSubagentCount()).toBe(0);
        expect(pool.state.steps).toMatchObject({ used: 0, reserved: 0 });
        expect(pool.state.toolCalls).toMatchObject({ used: 0, reserved: 0 });
        expect(pool.state.tokens).toMatchObject({ used: 0, reserved: 0 });
        const childRunId = nodes[0].runId;
        expect(childRunId).toBeTruthy();
        const childRun = host.runStore.getRun(childRunId);
        expect(childRun.ok).toBe(true);
        expect(childRun.records.at(-1)).toMatchObject({ type: 'run-end', status: 'error' });
        // The failed spawn does not block a later healthy spawn.
        const healthy = await runtime.spawn({ name: 'healthy', task: 'ok' });
        expect(healthy.ok).toBe(true);
        expect(manager.getActiveSubagentCount()).toBe(0);
    });

    test('O1: maxSubagentsPerRun is configurable (1–32) and enforced by checkSpawn', () => {
        const { host } = baseHost({
            subagents: {
                enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60,
                maxSubagentsPerRun: 8
            }
        });
        const runtime = createDelegationRuntime(host);
        const rootRunId = host.run.runId;
        for (let i = 0; i < 8; i++) {
            const node = manager.registerSubagent({
                rootRunId, parentRunId: rootRunId, parentRequestId: 'req-1',
                parentController: host.controller, name: 'w' + i, depth: 1
            });
            manager.finishSubagent(node.key, 'completed');
        }
        expect(runtime.checkSpawn({ name: 'w8' })).toMatchObject({ ok: false, code: 'subagent_limit' });

        // Values above the documented range clamp to 32.
        manager.resetSubagentManager();
        const clamped = createDelegationRuntime({ ...host, subagents: { ...host.subagents, maxSubagentsPerRun: 99 } });
        for (let i = 0; i < 32; i++) {
            const node = manager.registerSubagent({
                rootRunId, parentRunId: rootRunId, parentRequestId: 'req-1',
                parentController: host.controller, name: 'c' + i, depth: 1
            });
            manager.finishSubagent(node.key, 'completed');
        }
        expect(clamped.checkSpawn({ name: 'c32' })).toMatchObject({ ok: false, code: 'subagent_limit' });

        // A smaller configured cap is honoured (2).
        manager.resetSubagentManager();
        const two = createDelegationRuntime({ ...host, subagents: { ...host.subagents, maxSubagentsPerRun: 2 } });
        for (let i = 0; i < 2; i++) {
            const node = manager.registerSubagent({
                rootRunId, parentRunId: rootRunId, parentRequestId: 'req-1',
                parentController: host.controller, name: 't' + i, depth: 1
            });
            manager.finishSubagent(node.key, 'completed');
        }
        const blocked = two.checkSpawn({ name: 't3' });
        expect(blocked).toMatchObject({ ok: false, code: 'subagent_limit' });
        expect(blocked.message).toContain('2');

        // DSH-aligned default maxConcurrent = 8: 8 concurrent children allowed, 9th rejected.
        manager.resetSubagentManager();
        const dshDefault = createDelegationRuntime({
            ...host,
            subagents: { enabled: true, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 }
        });
        for (let i = 0; i < 8; i++) {
            manager.registerSubagent({
                rootRunId: host.run.runId, parentRunId: host.run.runId, parentRequestId: 'req-dsh',
                parentController: host.controller, name: 'p' + i, depth: 1
            });
        }
        expect(dshDefault.checkSpawn({ name: 'p8' })).toMatchObject({ ok: false, code: 'concurrency_limit' });
    });
});
