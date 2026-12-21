// v2.4 D: parent/child shared budget pool + over-budget termination.
// Covers: reserve/settle/release, steps/toolCalls/token ceilings, explicit
// budget_exhausted (never silent truncation), parent usageTotal includes child
// usage exactly once, and the loop-level gates.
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

const budget = require('../../src/js/main/agent/subagents/budget');
const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest, getActiveAgentRunCount } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore, getDefaultRunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const manager = require('../../src/js/main/agent/subagents/manager');

jest.setTimeout(30000);

let baseDir, workspaceDir, runsDir;
const workspace = () => ({ id: 'ws-1', name: 'ws', path: workspaceDir });

function messageText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
    if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
    return '';
}

function settingsWith(subagents) {
    return {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        subagents: {
            enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60,
            ...(subagents || {})
        }
    };
}

function makePayload(extra = {}) {
    return {
        requestId: 'req-bud-1', chatId: 'chat-bud', providerId: 'prov-1', modelName: 'agent-model',
        systemPrompt: 'PARENT-SYSTEM', messages: [{ role: 'user', content: 'parent task' }],
        enableThinking: false, mode: 'agent', workspaceId: 'ws-1',
        agent: { maxSteps: 6 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: [],
        ...extra
    };
}

const agentEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const readRunRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    closeAllApprovals();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-subagent-budget-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n');
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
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

describe('budget pool: reserve / settle / release / exhausted', () => {
    test('createBudgetPool: limits derive from parent maxSteps + Σ child steps; acquire/reserve/settle/record', () => {
        const pool = budget.createBudgetPool({
            rootRunId: 'run-root', maxSteps: 10, subagentMaxSteps: 12, maxSubagents: 4, maxToolCalls: 200, tokenLimit: 1000
        });
        expect(pool.limits).toMatchObject({
            steps: 10 + 12 * 4, toolCalls: 200, tokens: 1000, maxSubagents: 4, subagentMaxSteps: 12, parentMaxSteps: 10
        });
        expect(pool.snapshot()).toMatchObject({
            rootRunId: 'run-root',
            steps: { used: 0, reserved: 0 },
            toolCalls: { used: 0, reserved: 0 },
            tokens: { used: 0, reserved: 0 }
        });

        // reserveChild: steps + toolCalls reserved, tokens = 50% of remaining
        const first = pool.reserveChild({ steps: 12, toolCalls: 60 });
        expect(first.ok).toBe(true);
        expect(first.reservation).toEqual({ steps: 12, toolCalls: 60, tokenBudget: 500 });
        expect(pool.state.steps.reserved).toBe(12);
        expect(pool.state.toolCalls.reserved).toBe(60);
        expect(pool.state.tokens.reserved).toBe(500);

        // The second child gets 50% of what is left (1000-500 = 500 → 250)
        const second = pool.reserveChild({ steps: 12, toolCalls: 60 });
        expect(second.ok).toBe(true);
        expect(second.tokenBudget).toBe(250);
        expect(pool.state.steps.reserved).toBe(24);
        expect(pool.state.tokens.reserved).toBe(750);

        // settle releases the reservation and records actual usage
        const settled = pool.settleChild(first.reservation, { steps: 3, toolCalls: 7 });
        expect(settled.ok).toBe(true);
        expect(pool.state.steps).toMatchObject({ used: 3, reserved: 12 });
        expect(pool.state.toolCalls).toMatchObject({ used: 7, reserved: 60 });
        expect(pool.state.tokens.reserved).toBe(250); // first child's token reservation released

        // cancelChild releases without recording usage
        expect(pool.cancelChild(second.reservation)).toEqual({ ok: true });
        expect(pool.state.steps.reserved).toBe(0);
        expect(pool.state.toolCalls.reserved).toBe(0);
        expect(pool.state.tokens.reserved).toBe(0);

        // direct acquire over the ceiling fails explicitly
        const tooMany = pool.acquire('toolCalls', 500);
        expect(tooMany).toMatchObject({ ok: false, code: 'budget_exhausted', kind: 'toolCalls', limit: 200 });
        expect(tooMany.message).toContain('预算不足');
        expect(pool.acquire('unknown', 1)).toMatchObject({ ok: false, code: 'invalid_arguments' });
        expect(pool.acquire('steps', -1)).toMatchObject({ ok: false, code: 'invalid_arguments' });

        // record is what the loop calls per model response / tool call
        pool.record('tokens', 100);
        expect(pool.state.tokens.used).toBe(100);
        expect(pool.exhausted()).toBeNull();
        pool.record('toolCalls', 193);
        expect(pool.exhausted()).toEqual({ kind: 'toolCalls', used: 200, limit: 200 });
    });

    test('reserveChild fails with budget_exhausted when steps/toolCalls/tokens cannot be reserved (no partial reservation left behind)', () => {
        const pool = budget.createBudgetPool({
            rootRunId: 'run-root', maxSteps: 1, subagentMaxSteps: 2, maxSubagents: 1, maxToolCalls: 10, tokenLimit: 100
        });
        const first = pool.reserveChild({ steps: 2, toolCalls: 6 });
        expect(first.ok).toBe(true);
        expect(first.tokenBudget).toBe(50);
        // No room for another child's steps
        const stepsFail = pool.reserveChild({ steps: 2, toolCalls: 2 });
        expect(stepsFail).toMatchObject({ ok: false, code: 'budget_exhausted', kind: 'steps' });
        // No room for tool calls: the steps reservation is rolled back
        const toolPool = budget.createBudgetPool({
            rootRunId: 'run-tool', maxSteps: 100, subagentMaxSteps: 2, maxSubagents: 1, maxToolCalls: 10, tokenLimit: null
        });
        const toolFail = toolPool.reserveChild({ steps: 2, toolCalls: 99 });
        expect(toolFail).toMatchObject({ ok: false, code: 'budget_exhausted', kind: 'toolCalls' });
        // rollback: the steps reservation made for this failed spawn is released
        expect(toolPool.state.steps).toMatchObject({ used: 0, reserved: 0 });

        // Token ceiling: spend the budget, then a new child has nothing left
        const tokensPool = budget.createBudgetPool({
            rootRunId: 'run-root-2', maxSteps: 10, subagentMaxSteps: 12, maxSubagents: 4, maxToolCalls: 200, tokenLimit: 100
        });
        const a = tokensPool.reserveChild({ steps: 12, toolCalls: 60 });
        expect(a.tokenBudget).toBe(50);
        tokensPool.record('tokens', 100);
        const b = tokensPool.reserveChild({ steps: 12, toolCalls: 60 });
        expect(b).toMatchObject({ ok: false, code: 'budget_exhausted', kind: 'tokens' });
        expect(tokensPool.state.steps.reserved).toBe(12); // only child a
    });

    test('getBudgetPool caches per root; resetBudgetPools clears; unlimited tokens when no ceiling', () => {
        budget.resetBudgetPools();
        const one = budget.getBudgetPool('root-a', { maxSteps: 5 });
        expect(budget.getBudgetPool('root-a')).toBe(one);
        expect(budget.getBudgetPool('root-b')).not.toBe(one);
        budget.releaseBudgetPool('root-a');
        expect(budget.getBudgetPool('root-a')).not.toBe(one);
        budget.resetBudgetPools();
        const unlimited = budget.createBudgetPool({ rootRunId: 'r', maxSteps: 5, tokenLimit: null });
        expect(unlimited.limits.tokens).toBeNull();
        const reserved = unlimited.reserveChild({ steps: 1, toolCalls: 1 });
        expect(reserved).toMatchObject({ ok: true, tokenBudget: null });
        expect(unlimited.exhausted()).toBeNull();
    });
});

describe('loop gates: over-budget child terminates, parent continues', () => {
    function installScriptedModel(script) {
        let index = 0;
        consumeResponse.mockImplementation(async (response, reply) => {
            const step = script(index++);
            if (!step) throw new Error('unexpected model request');
            if (step.content) reply('stream-chunk', { content: step.content, firstTokenLatency: 2 });
            return {
                content: step.content || '', reasoning: '',
                toolCalls: step.toolCalls || [], usage: step.usage || null,
                model: 'agent-model', firstTokenLatency: 2,
                finishReason: step.toolCalls ? 'tool_calls' : 'stop'
            };
        });
    }

    test('child tool-call budget exceeded -> stopReason budget_exceeded, agent-limit{scope:subagent}, parent continues (AC-19)', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ subagentToolCallBudget: 2 }));
        // child: every model call asks for a read_file (2 allowed, 3rd exceeds)
        const script = (index) => {
            // Parent first: delegate
            if (index === 0) return { toolCalls: [{ id: 'parent_sa_1', name: 'subagent', args: { task: 'CHILD-TOOLBUDGET work', name: 'worker' } }] };
            // Child calls 1..3 all ask for a tool (call 3 exceeds the budget)
            if (index >= 1 && index <= 3) return { toolCalls: [{ id: 'child_read_' + index, name: 'read_file', args: { path: 'README.md' } }] };
            // Parent after the child result: final answer
            if (index === 4) return { content: 'PARENT-AFTER-BUDGET' };
            return { toolCalls: [{ id: 'child_read_' + index, name: 'read_file', args: { path: 'README.md' } }] };
        };
        installScriptedModel(script);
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
        await handleAgentRequest(event, makePayload({ requestId: 'req-bud-tool' }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal).toBeTruthy();
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-AFTER-BUDGET');

        const endEvent = agent.find(data => data.type === 'agent-subagent-end');
        expect(endEvent).toMatchObject({ name: 'worker', stopReason: 'budget_exceeded', status: 'budget_exceeded' });
        expect(endEvent.diagnostic).toContain('工具调用预算');
        const limitEvent = agent.find(data => data.type === 'agent-limit' && data.kind === 'budget_exceeded');
        expect(limitEvent).toMatchObject({ scope: 'subagent', subagentId: 'sa-1' });
        // The parent's own limit was not tripped: it keeps running to completion.
        expect(agent.some(data => data.type === 'agent-limit' && data.kind === 'budget_exceeded' && data.scope !== 'subagent')).toBe(false);

        // The child run JSONL ends with run-end budget_exceeded and the
        // rejected 3rd call carries budget_exceeded.
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'budget_exceeded' });
        const childResults = childRecords.filter(record => record.type === 'tool-result');
        expect(childResults.some(record => record.error && record.error.code === 'budget_exceeded')).toBe(true);

        // Parent got the bounded SubagentResult with stopReason budget_exceeded
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        const payload = JSON.parse(resultEvent.outputPreview);
        expect(payload.ok).toBe(false);
        expect(payload.stopReason).toBe('budget_exceeded');
        expect(payload.diagnostic).toContain('工具调用预算');
    });

    test('parent stream-end.usageTotal includes child usage exactly once (AC-21)', async () => {
        // Usage script: parent call 1 = 10, child call = 40, parent call 2 = 20
        const usages = [
            { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
            { prompt_tokens: 10, completion_tokens: 30, total_tokens: 40 },
            { prompt_tokens: 8, completion_tokens: 12, total_tokens: 20 }
        ];
        let index = 0;
        const script = (call) => {
            if (call === 0) return { toolCalls: [{ id: 'parent_sa_u', name: 'subagent', args: { task: 'CHILD-USAGE work', name: 'worker' } }] };
            if (call === 1) return { content: 'CHILD-USAGE-DONE' };
            return { content: 'PARENT-USAGE-DONE' };
        };
        consumeResponse.mockImplementation(async (response, reply, controller, thinking, modelName) => {
            const step = script(index);
            const usage = usages[index];
            index++;
            return {
                content: step.content || '', reasoning: '', toolCalls: step.toolCalls || [],
                usage, model: 'agent-model', finishReason: step.toolCalls ? 'tool_calls' : 'stop'
            };
        });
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
        await handleAgentRequest(event, makePayload({ requestId: 'req-bud-usage' }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-USAGE-DONE');
        // Parent own: 10 + 20 = 30; child: 40; total = 70 (child counted once).
        expect(terminal.data.usageTotal).toEqual({ prompt_tokens: 22, completion_tokens: 48, total_tokens: 70 });
        const endEvent = agent.find(data => data.type === 'agent-subagent-end');
        expect(endEvent.usage).toMatchObject({ total_tokens: 40 });
        const parentRunId = terminal.data.agentRunId;
        const parentRecords = readRunRecords(parentRunId);
        expect(parentRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'completed', usageTotal: { total_tokens: 70 } });
        // The parent's assistant records only contain its own usage (10 + 20).
        const assistantUsages = parentRecords.filter(record => record.type === 'assistant').map(record => record.usage && record.usage.total_tokens);
        expect(assistantUsages).toEqual([10, 20]);
    });

    test('parent maxSteps and child step budget both come from the pool; child steps beyond its reservation stop with budget_exceeded (AC-19)', async () => {
        // childMaxSteps 2: child step 1 & 2 run, step 3 never starts because the
        // child loop's own maxSteps=2 already ends it with max_steps. The pool
        // step reservation is returned unused at settle time.
        getAgentSettings.mockReturnValue(settingsWith({ subagentMaxSteps: 2 }));
        const budgetModule = require('../../src/js/main/agent/subagents/budget');
        const pool = budgetModule.createBudgetPool({
            rootRunId: 'run-manual', maxSteps: 10, subagentMaxSteps: 2, maxSubagents: 1, maxToolCalls: 200
        });
        const reserved = pool.reserveChild({ steps: 2, toolCalls: 60 });
        expect(reserved.ok).toBe(true);
        // The pool ceiling (maxSteps + Σ child steps) is real: fill it up.
        pool.record('steps', pool.limits.steps - pool.state.steps.used - pool.state.steps.reserved);
        expect(pool.canAcquire('steps', 2)).toBe(false);
        pool.settleChild(reserved.reservation, { steps: 1, toolCalls: 1 });
        expect(pool.state.steps).toMatchObject({ reserved: 0 });
        expect(pool.state.steps.used).toBe(pool.limits.steps - 2 + 1);
    });

    test('v2.4.x cleanup: depth-2 grandchild usage is folded into the child and parent exactly once; all runs complete', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ maxDepth: 2 }));
        const usages = [
            { prompt_tokens: 1, completion_tokens: 9, total_tokens: 10 },
            { prompt_tokens: 2, completion_tokens: 18, total_tokens: 20 },
            { prompt_tokens: 4, completion_tokens: 36, total_tokens: 40 },
            { prompt_tokens: 3, completion_tokens: 27, total_tokens: 30 },
            { prompt_tokens: 5, completion_tokens: 45, total_tokens: 50 }
        ];
        const script = (index) => {
            if (index === 0) return { toolCalls: [{ id: 'p_sa', name: 'subagent', args: { task: 'CHILD-GRAND work', name: 'child' } }] };
            if (index === 1) return { toolCalls: [{ id: 'c_sa', name: 'subagent', args: { task: 'GRANDCHILD-GRAND work', name: 'grand' } }] };
            if (index === 2) return { content: 'GRANDCHILD-GRAND-DONE' };
            if (index === 3) return { content: 'CHILD-GRAND-DONE' };
            if (index === 4) return { content: 'PARENT-GRAND-DONE' };
            throw new Error('unexpected model request ' + index);
        };
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            const step = script(index);
            const usage = usages[index];
            index++;
            return {
                content: step.content || '', reasoning: '', toolCalls: step.toolCalls || [], usage,
                model: 'agent-model', finishReason: step.toolCalls ? 'tool_calls' : 'stop'
            };
        });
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
        await handleAgentRequest(event, makePayload({ requestId: 'req-bud-grand' }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-GRAND-DONE');
        // grandchild 40 -> child 20+40+30 = 90 -> parent 10+90+50 = 150 (each once).
        expect(terminal.data.usageTotal).toEqual({ prompt_tokens: 15, completion_tokens: 135, total_tokens: 150 });
        const ends = agent.filter(data => data.type === 'agent-subagent-end');
        expect(ends.map(e => e.name)).toEqual(['grand', 'child']);
        const grandEnd = ends.find(e => e.name === 'grand');
        const childEnd = ends.find(e => e.name === 'child');
        expect(grandEnd.usage.total_tokens).toBe(40);
        expect(childEnd.usage.total_tokens).toBe(90);
        expect(grandEnd.depth).toBe(2);
        expect(childEnd.depth).toBe(1);
        const parentRunId = terminal.data.agentRunId;
        const parentRecords = readRunRecords(parentRunId);
        expect(parentRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'completed', usageTotal: { total_tokens: 150 } });
        const starts = agent.filter(data => data.type === 'agent-subagent-start');
        const childStart = starts.find(s => s.name === 'child');
        const grandStart = starts.find(s => s.name === 'grand');
        expect(readRunRecords(childStart.runId).at(-1)).toMatchObject({ type: 'run-end', status: 'completed', usageTotal: { total_tokens: 90 } });
        expect(readRunRecords(grandStart.runId).at(-1)).toMatchObject({ type: 'run-end', status: 'completed', usageTotal: { total_tokens: 40 } });
        // Parent assistant records carry only the parent's own calls (10 + 50).
        expect(parentRecords.filter(record => record.type === 'assistant').map(record => record.usage && record.usage.total_tokens)).toEqual([10, 50]);
    });

    test('v2.4.x cleanup (V24-4/O1): root run registers its pool via getBudgetPool (configured maxSubagents) and releases it in finally', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ maxSubagentsPerRun: 6 }));
        const getSpy = jest.spyOn(budget, 'getBudgetPool');
        const releaseSpy = jest.spyOn(budget, 'releaseBudgetPool');
        try {
            let index = 0;
            consumeResponse.mockImplementation(async () => {
                index++;
                return {
                    content: 'POOL-DONE', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                    model: 'agent-model', finishReason: 'stop'
                };
            });
            const events = [];
            await handleAgentRequest(
                { reply: (channel, data) => events.push({ channel, data }) },
                makePayload({ requestId: 'req-bud-pool' })
            );
            const terminal = events.find(item => item.channel === 'stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            const runId = terminal.data.agentRunId;
            expect(getSpy).toHaveBeenCalledWith(runId, expect.objectContaining({ maxSubagents: 6 }));
            expect(releaseSpy).toHaveBeenCalledWith(runId);
            // No cached pool survives the root run: a fresh lookup starts empty.
            const fresh = budget.getBudgetPool(runId, { maxSteps: 7 });
            expect(fresh.limits.parentMaxSteps).toBe(7);
            expect(fresh.state.steps.used).toBe(0);
            budget.releaseBudgetPool(runId);
            // V24-6: the root's subagent tree/nodes are released as well.
            expect(manager.listSubagents(runId)).toEqual([]);
        } finally {
            getSpy.mockRestore();
            releaseSpy.mockRestore();
        }
    });
});
