// v2.5 C: context-pressure visualization — buildContextBudget, fitBudget
// observation-only stats (AC-17), loop events/records/warnings, renderer status
// line and run-record context section (builtin + external).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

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
const context = require('../../src/js/main/agent/context');
const contextBudget = require('../../src/js/main/agent/contextBudget');
const { buildFitBudgetScenarios, resolveOptions } = require('../fixtures/agent-fitbudget-scenarios');
const fitBudgetSnapshot = require('../fixtures/agent-fitbudget-v2.4.0.json');

const srcRoot = path.join(__dirname, '../../src');
jest.setTimeout(30000);

// ---------------------------------------------------------------------------
// buildContextBudget unit tests
// ---------------------------------------------------------------------------
describe('v2.5 C buildContextBudget', () => {
    test('computes estimatedInput/outputReserve/percent/remaining/limitTokens from fitted + window', () => {
        const fitted = {
            estimatedTokens: 82000, limitTokens: 108000,
            actions: [{ kind: 'stub_current', count: 2 }, { kind: 'fold_current', count: 0 }, { kind: 'fold_old', count: 1 }],
            oldResultsTrimmed: 3
        };
        const budget = contextBudget.buildContextBudget({
            step: 4, fitted, outputReserve: 2048, toolSchemaTokens: 500,
            contextWindowTokens: 128000, prunedCount: 2, spilledCount: 1
        });
        expect(budget).toMatchObject({
            step: 4,
            estimatedInput: 82000,
            outputReserve: 2048,
            toolSchemaTokens: 500,
            contextWindowTokens: 128000,
            limitTokens: 108000,
            remaining: 128000 - 82000 - 2048 - 500,
            percent: Math.round((82000 + 2048 + 500) / 128000 * 100),
            unknownWindow: false,
            prunedCount: 2,
            spilledCount: 1,
            oldResultsTrimmed: 3
        });
        // zero-count actions are filtered; prune_old is appended after fitted actions.
        expect(budget.actions).toEqual([
            { kind: 'stub_current', count: 2 },
            { kind: 'fold_old', count: 1 },
            { kind: 'prune_old', count: 2 }
        ]);
    });

    test('rounds percent, clamps at 100, and floors remaining at 0', () => {
        const near = contextBudget.buildContextBudget({
            step: 1, fitted: { estimatedTokens: 1000, limitTokens: 1000 },
            outputReserve: 100, toolSchemaTokens: 0, contextWindowTokens: 2000, prunedCount: 0, spilledCount: 0
        });
        expect(near.percent).toBe(55);
        expect(near.remaining).toBe(900);

        const over = contextBudget.buildContextBudget({
            step: 1, fitted: { estimatedTokens: 5000, limitTokens: 0 },
            outputReserve: 4096, toolSchemaTokens: 0, contextWindowTokens: 1000, prunedCount: 0, spilledCount: 0
        });
        expect(over.percent).toBe(100);
        expect(over.remaining).toBe(0);

        const rounding = contextBudget.buildContextBudget({
            step: 1, fitted: { estimatedTokens: 124, limitTokens: 1 },
            outputReserve: 0, toolSchemaTokens: 0, contextWindowTokens: 1000, prunedCount: 0, spilledCount: 0
        });
        expect(rounding.percent).toBe(12);
    });

    test('unknown window: percent/remaining/limitTokens are null and no prune_old action is added for 0 count', () => {
        const budget = contextBudget.buildContextBudget({
            step: 2, fitted: { estimatedTokens: 500, limitTokens: null, actions: [{ kind: 'drop_old', count: 1 }] },
            outputReserve: 4096, toolSchemaTokens: 100, contextWindowTokens: 0, prunedCount: 0, spilledCount: 0
        });
        expect(budget.unknownWindow).toBe(true);
        expect(budget.percent).toBeNull();
        expect(budget.remaining).toBeNull();
        expect(budget.limitTokens).toBeNull();
        expect(budget.contextWindowTokens).toBe(0);
        expect(budget.actions).toEqual([{ kind: 'drop_old', count: 1 }]);
    });

    test('handles missing/invalid inputs defensively', () => {
        const budget = contextBudget.buildContextBudget();
        expect(budget).toMatchObject({
            step: 1, estimatedInput: 0, outputReserve: 0, toolSchemaTokens: 0,
            contextWindowTokens: 0, limitTokens: null, remaining: null, percent: null,
            actions: [], prunedCount: 0, spilledCount: 0, unknownWindow: true
        });
        const weird = contextBudget.buildContextBudget({
            step: -3, fitted: { estimatedTokens: -1, actions: 'nope' },
            outputReserve: NaN, toolSchemaTokens: -5, contextWindowTokens: 'abc',
            prunedCount: -2, spilledCount: -1
        });
        expect(weird).toMatchObject({ step: 1, estimatedInput: 0, percent: null, unknownWindow: true });
        expect(weird.actions).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// AC-17: fitBudget messages stay identical to v2.4.0; only stats are added
// ---------------------------------------------------------------------------
describe('v2.5 C AC-17 fitBudget observation-only stats', () => {
    test('messages/trimmed/estimatedTokens/notices match the v2.4.0 snapshot for the same inputs', () => {
        expect(fitBudgetSnapshot.length).toBeGreaterThan(20);
        for (const scenario of buildFitBudgetScenarios()) {
            const expected = fitBudgetSnapshot.find(item => item.name === scenario.name);
            expect(expected).toBeTruthy();
            const options = resolveOptions(scenario);
            expect(options).toEqual(expected.options);
            const result = context.fitBudget(scenario.messages, options);
            const messagesJson = JSON.stringify(result.messages);
            const sha = crypto.createHash('sha256').update(messagesJson).digest('hex');
            expect({ name: scenario.name, sha }).toEqual({ name: scenario.name, sha: expected.messagesSha256 });
            expect(result.messages).toHaveLength(expected.messagesLength);
            expect(result.messages.map(message => message.role)).toEqual(expected.roles);
            expect(result.trimmed).toBe(expected.trimmed);
            expect(result.skipped).toBe(expected.skipped);
            expect(result.estimatedTokens).toBe(expected.estimatedTokens);
            expect(result.limitTokens).toBe(expected.limitTokens);
            expect(result.notices).toEqual(expected.notices);
            // New observation fields only.
            expect(Array.isArray(result.actions)).toBe(true);
            expect(typeof result.oldResultsTrimmed).toBe('number');
            expect(result.oldResultsTrimmed).toBeGreaterThanOrEqual(0);
        }
    });

    test('reports each trimming action kind with counts and oldResultsTrimmed', () => {
        const scenarios = new Map(buildFitBudgetScenarios().map(item => [item.name, item]));
        const actionsOf = name => {
            const scenario = scenarios.get(name);
            return context.fitBudget(scenario.messages, resolveOptions(scenario)).actions;
        };
        const kinds = list => list.map(item => item.kind);
        expect(actionsOf('no_trim')).toEqual([]);
        expect(actionsOf('unknown_window')).toEqual([]);
        expect(kinds(actionsOf('grid_300'))).toEqual(['stub_current']);
        expect(actionsOf('grid_300')).toEqual([{ kind: 'stub_current', count: 1 }]);
        expect(kinds(actionsOf('grid_1800'))).toEqual(['stub_current']);
        expect(actionsOf('grid_1800')).toEqual([{ kind: 'stub_current', count: 2 }]);
        expect(kinds(actionsOf('grid_3200'))).toEqual(['stub_current', 'fold_current', 'stub_old']);
        expect(kinds(actionsOf('grid_5000'))).toEqual([
            'stub_current', 'fold_current', 'stub_old', 'fold_old', 'drop_old', 'shrink_latest'
        ]);
        expect(kinds(actionsOf('grid_6500'))).toEqual([
            'stub_current', 'fold_current', 'stub_old', 'fold_old', 'drop_old', 'shrink_latest', 'fold_latest'
        ]);
        expect(kinds(actionsOf('current_only_2500'))).toEqual(['stub_current', 'fold_current', 'shrink_latest', 'fold_latest']);
        // Folded old steps count their tool results once even if they were stubbed first.
        const grid3200 = scenarios.get('grid_3200');
        const result = context.fitBudget(grid3200.messages, resolveOptions(grid3200));
        expect(result.oldResultsTrimmed).toBe(3);
        const currentOnly = scenarios.get('current_only_1600');
        expect(context.fitBudget(currentOnly.messages, resolveOptions(currentOnly)).oldResultsTrimmed).toBe(1);
        expect(context.fitBudget(scenarios.get('no_trim').messages, resolveOptions(scenarios.get('no_trim'))).oldResultsTrimmed).toBe(0);
    });

    test('fitBudget does not mutate the input message objects or array', () => {
        const scenario = buildFitBudgetScenarios().find(item => item.name === 'grid_5000');
        const before = JSON.stringify(scenario.messages);
        const options = resolveOptions(scenario);
        context.fitBudget(scenario.messages, options);
        expect(JSON.stringify(scenario.messages)).toBe(before);
    });
});

// ---------------------------------------------------------------------------
// Loop integration tests (real handleAgentRequest + loopback model mocks)
// ---------------------------------------------------------------------------
describe('v2.5 C loop: agent-context-budget event, record and warnings', () => {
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
            requestId: 'req-ctx-1', chatId: 'chat-ctx', providerId: 'prov-1', modelName: 'agent-model',
            systemPrompt: 'SYS', messages: [{ role: 'user', content: 'do context budget' }],
            enableThinking: false, mode: 'agent', workspaceId: 'ws-ctx',
            agent: { maxSteps: 8 }, modelCapabilities: { tools: true }, contextWindowTokens: 100000, agentRunRefs: [],
            ...extra
        };
    }
    const agentEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
    const readRunRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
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
        baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-context-loop-'));
        workspaceDir = path.join(baseDir, 'workspace');
        runsDir = path.join(baseDir, 'agent-runs');
        fs.mkdirSync(workspaceDir, { recursive: true });
        fs.writeFileSync(path.join(workspaceDir, 'small.txt'), 's'.repeat(100));
        fs.writeFileSync(path.join(workspaceDir, 'mid.txt'), 'm'.repeat(3000));
        fs.writeFileSync(path.join(workspaceDir, 'medium.txt'), 'm'.repeat(12000));
        fs.writeFileSync(path.join(workspaceDir, 'big.txt'), 'b'.repeat(30000));
        process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
        resetDefaultRunStore();
        global.activeStreamControllers = [];
        getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [{ id: 'ws-ctx', name: 'ws', path: workspaceDir }] : undefined, set: jest.fn() });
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

    test('emits once on step 1, again only when percent changes by >= 2, and writes bounded context-budget records', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index++; return modelStep({ toolCalls: [{ id: 'call_mid', name: 'read_file', args: JSON.stringify({ path: 'mid.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index++; return modelStep({ toolCalls: [{ id: 'call_small', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index++; return modelStep({ content: 'CTX-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ctx-rate', contextWindowTokens: 20000 }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('CTX-DONE');
        const budgetEvents = agent.filter(data => data.type === 'agent-context-budget');
        expect(budgetEvents.length).toBeGreaterThanOrEqual(2);
        expect(budgetEvents[0].step).toBe(1);
        // Step 1 has no old results; step 2 grows by the 3,000-char tool result.
        expect(budgetEvents[0]).toMatchObject({
            step: 1, contextWindowTokens: 20000, unknownWindow: false,
            prunedCount: 0, spilledCount: 0, oldResultsTrimmed: 0
        });
        expect(Number.isInteger(budgetEvents[0].percent)).toBe(true);
        expect(budgetEvents[0].percent).toBeGreaterThanOrEqual(0);
        expect(budgetEvents[0].percent).toBeLessThanOrEqual(100);
        expect(budgetEvents[0].remaining).toBe(Math.max(0, 20000 - budgetEvents[0].estimatedInput - budgetEvents[0].outputReserve - budgetEvents[0].toolSchemaTokens));
        expect(budgetEvents[0].limitTokens).toBe(20000 * 0.9 - 4096 - budgetEvents[0].toolSchemaTokens);
        expect(budgetEvents[0].outputReserve).toBe(4096);
        expect(budgetEvents[0].toolSchemaTokens).toBeGreaterThan(0);
        expect(Array.isArray(budgetEvents[0].actions)).toBe(true);
        expect(budgetEvents[1].step).toBe(2);
        expect(Math.abs(budgetEvents[1].percent - budgetEvents[0].percent)).toBeGreaterThanOrEqual(2);
        // Step 3 only adds a tiny result: no significant change -> no new event.
        expect(budgetEvents.map(item => item.step)).toEqual([1, 2]);

        const runId = terminal.data.agentRunId;
        const records = readRunRecords(runId);
        const budgetRecords = records.filter(record => record.type === 'context-budget');
        expect(budgetRecords.map(record => record.step)).toEqual([1, 2]);
        expect(budgetRecords[0]).toMatchObject({ step: 1, contextWindowTokens: 20000, unknownWindow: false });
        expect(budgetRecords[0]).not.toHaveProperty('content');
        expect(budgetRecords[0]).not.toHaveProperty('messages');
        expect(JSON.stringify(budgetRecords[0]).length).toBeLessThan(2000);
    });

    test('85%/98% warnings fire once per run each, with percent, and are recorded as notices', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index++; return modelStep({ toolCalls: [{ id: 'call_small_1', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index++; return modelStep({ toolCalls: [{ id: 'call_small_2', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index++; return modelStep({ content: 'CTX-WARN-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ctx-warn', contextWindowTokens: 1024 }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('CTX-WARN-DONE');
        const high = agent.filter(data => data.type === 'agent-notice' && data.code === 'context_pressure_high');
        const critical = agent.filter(data => data.type === 'agent-notice' && data.code === 'context_pressure_critical');
        expect(high).toHaveLength(1);
        expect(critical).toHaveLength(1);
        expect(high[0].level).toBe('warn');
        expect(critical[0].level).toBe('warn');
        expect(high[0].percent).toBeGreaterThanOrEqual(85);
        expect(critical[0].percent).toBeGreaterThanOrEqual(98);
        expect(high[0].message).toContain('85%');
        expect(critical[0].message).toContain('98%');
        const records = readRunRecords(terminal.data.agentRunId);
        expect(records.filter(record => record.type === 'notice' && record.code === 'context_pressure_high')).toHaveLength(1);
        expect(records.filter(record => record.type === 'notice' && record.code === 'context_pressure_critical')).toHaveLength(1);
        const budgetRecords = records.filter(record => record.type === 'context-budget');
        expect(budgetRecords[0].percent).toBe(100);
        expect(budgetRecords.some(record => record.actions.length > 0)).toBe(true);
    });

    test('unknown context window: emits unknownWindow payload with null percent/remaining/limit and no pressure warning', async () => {
        consumeResponse.mockResolvedValue(modelStep({ content: 'CTX-UNKNOWN-DONE' }));
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ctx-unknown', contextWindowTokens: undefined }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('CTX-UNKNOWN-DONE');
        const budgetEvents = agent.filter(data => data.type === 'agent-context-budget');
        expect(budgetEvents).toHaveLength(1);
        expect(budgetEvents[0]).toMatchObject({
            step: 1, unknownWindow: true, percent: null, remaining: null, limitTokens: null,
            contextWindowTokens: 0, actions: []
        });
        expect(agent.some(data => data.type === 'agent-notice' && String(data.code || '').startsWith('context_pressure_'))).toBe(false);
        const records = readRunRecords(terminal.data.agentRunId);
        expect(records.some(record => record.type === 'context-budget' && record.unknownWindow === true && record.percent === null)).toBe(true);
    });

    test('old results pruned by the output policy show up in the context-budget payload (prunedCount + prune_old action)', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index++; return modelStep({ toolCalls: [{ id: 'call_medium', name: 'read_file', args: JSON.stringify({ path: 'medium.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index++; return modelStep({ toolCalls: [{ id: 'call_small', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index++; return modelStep({ content: 'CTX-PRUNE-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ctx-prune', contextWindowTokens: 100000 }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('CTX-PRUNE-DONE');
        const budgetEvents = agent.filter(data => data.type === 'agent-context-budget');
        const pruneEvent = budgetEvents.find(data => data.prunedCount === 1);
        expect(pruneEvent).toBeTruthy();
        expect(pruneEvent.step).toBe(3);
        expect(pruneEvent.actions).toEqual(expect.arrayContaining([{ kind: 'prune_old', count: 1 }]));
        const records = readRunRecords(terminal.data.agentRunId);
        expect(records.some(record => record.type === 'pruned' && record.step === 3 && record.count === 1)).toBe(true);
        const record = records.filter(item => item.type === 'context-budget' && item.prunedCount === 1).at(-1);
        expect(record).toBeTruthy();
        expect(record.actions).toEqual(expect.arrayContaining([{ kind: 'prune_old', count: 1 }]));
    });

    test('a spilled result increments spilledCount on later context-budget payloads', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index++; return modelStep({ toolCalls: [{ id: 'call_big', name: 'read_file', args: JSON.stringify({ path: 'big.txt' }) }], finishReason: 'tool_calls' }); }
            index++; return modelStep({ content: 'CTX-SPILL-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ctx-spill', contextWindowTokens: 40000 }));
        const agent = agentEvents(events);
        const budgetEvents = agent.filter(data => data.type === 'agent-context-budget');
        const spillEvent = budgetEvents.find(data => data.spilledCount === 1);
        expect(spillEvent).toBeTruthy();
        expect(spillEvent.step).toBeGreaterThanOrEqual(2);
    });
});

// ---------------------------------------------------------------------------
// Renderer tests: Agent.statusText / handleEvent + AgentUi.renderAgentStatus
// ---------------------------------------------------------------------------
class FakeElement {
    constructor(tag) {
        this.tagName = String(tag || '').toUpperCase();
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.attributes = {};
        this.listeners = {};
        this._text = '';
        this.className = '';
        this.hidden = false;
        this.open = false;
        this.disabled = false;
        this.title = '';
        this.parentNode = null;
    }
    get childNodes() { return this.children; }
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
    set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
    set innerHTML(v) { this._text = String(v == null ? '' : v); this.children = []; }
    get innerHTML() { return this._text; }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    append(...n) { for (const c of n) this.appendChild(c); }
    insertBefore(child, ref) { child.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); return child; }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains() { return false; }
    focus() {}
    get classList() {
        const el = this;
        return {
            add(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.add(n)); el.className = [...set].join(' '); },
            remove(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.delete(n)); el.className = [...set].join(' '); },
            toggle(name, force) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); const on = force === undefined ? !set.has(name) : !!force; if (on) set.add(name); else set.delete(name); el.className = [...set].join(' '); },
            contains(name) { return el.className.split(/\s+/).includes(name); }
        };
    }
}

const walk = (node, out = []) => { if (!node || typeof node !== 'object') return out; out.push(node); for (const child of node.children || []) walk(child, out); return out; };

function setupAgentUi() {
    const document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
        getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
        addEventListener: () => {}, readyState: 'complete', body: new FakeElement('body'), execCommand: () => false
    };
    const contextObj = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: {}, chats: [], agentWorkspaces: [] },
        window: { api: {} }, navigator: {}, renderMarkdownSafe: t => t, Agent: {},
        showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8'), contextObj, { filename: 'agentUi.js' });
    return { AgentUi: vm.runInContext('AgentUi', contextObj) };
}

function setupRendererAgent() {
    const contextObj = vm.createContext({
        state: { settings: {}, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false, agentWorkspaces: [] },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: {} }, console, TextEncoder, Uint8Array,
        setTimeout: () => 1, clearTimeout: () => {},
        showNotification: () => {}, scrollRequestToBottom: () => {}, updateActiveRequestStatus: () => {}
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agent.js'), 'utf8'), contextObj, { filename: 'agent.js' });
    return { Agent: vm.runInContext('Agent', contextObj), state: vm.runInContext('state', contextObj) };
}

describe('v2.5 C renderer: Agent.statusText + handleEvent', () => {
    test('statusText appends 上下文 ~N% · 已裁剪 M 处旧结果 and handles unknown window / no event / external', () => {
        const { Agent } = setupRendererAgent();
        const budget = {
            step: 2, estimatedInput: 82000, outputReserve: 2048, contextWindowTokens: 128000,
            percent: 65.4, remaining: 43952, actions: [], prunedCount: 1, spilledCount: 0,
            oldResultsTrimmed: 1, unknownWindow: false
        };
        const base = { maxSteps: 20, currentStep: 2, toolOrder: [], toolCalls: {}, subagents: [], contextBudget: budget };
        expect(Agent.statusText({ agentState: base })).toBe('步骤 2/20 · 上下文 ~65% · 已裁剪 2 处旧结果');
        // No pruned/trimmed -> only the percentage.
        expect(Agent.statusText({ agentState: { ...base, contextBudget: { ...budget, prunedCount: 0, oldResultsTrimmed: 0 } } }))
            .toBe('步骤 2/20 · 上下文 ~65%');
        // Unknown window -> no percentage, still shows the pruned count.
        expect(Agent.statusText({ agentState: { ...base, contextBudget: { ...budget, unknownWindow: true, contextWindowTokens: 0, percent: null, remaining: null } } }))
            .toBe('步骤 2/20 · 上下文 未知窗口 · 已裁剪 2 处旧结果');
        // No event -> unchanged v2.4.0 text.
        expect(Agent.statusText({ agentState: { ...base, contextBudget: null } })).toBe('步骤 2/20');
        // External backend -> never appends the builtin context segment.
        expect(Agent.statusText({ phase: '正在执行', agentState: { backend: 'codex-cli', contextBudget: budget } }))
            .toBe('Codex · 正在执行');
    });

    test('handleEvent stores bounded contextBudget, clamps percent and normalizes 0–1 fractions', () => {
        const { Agent, state } = setupRendererAgent();
        const request = { requestId: 'r1', chatId: 'c1', phase: '正在请求模型', startedAt: Date.now(), lastActivityAt: Date.now(), agentState: null };
        state.activeRequests.r1 = request;
        Agent.handleEvent({ type: 'agent-run-start', requestId: 'r1', chatId: 'c1', runId: 'run-1', maxSteps: 20 });
        expect(Agent.statusText(request)).toBe('步骤 1/20');
        Agent.handleEvent({
            type: 'agent-context-budget', requestId: 'r1', chatId: 'c1', step: 3,
            estimatedInput: 1000, outputReserve: 200, toolSchemaTokens: 50, contextWindowTokens: 2000,
            limitTokens: 1000, remaining: 750, percent: 62.5,
            actions: [{ kind: 'stub_current', count: 2 }, { kind: 'prune_old', count: 1 }],
            prunedCount: 1, spilledCount: 0, oldResultsTrimmed: 2, unknownWindow: false
        });
        const stored = request.agentState.contextBudget;
        expect(stored).toMatchObject({
            step: 3, estimatedInput: 1000, outputReserve: 200, toolSchemaTokens: 50,
            contextWindowTokens: 2000, percent: 62.5, remaining: 750, prunedCount: 1, oldResultsTrimmed: 2,
            unknownWindow: false
        });
        expect(stored.actions).toEqual([{ kind: 'stub_current', count: 2 }, { kind: 'prune_old', count: 1 }]);
        expect(Agent.statusText(request)).toBe('步骤 1/20 · 上下文 ~63% · 已裁剪 3 处旧结果');
        // Fractional percent compatibility.
        Agent.handleEvent({
            type: 'agent-context-budget', requestId: 'r1', chatId: 'c1', step: 4,
            contextWindowTokens: 1000, percent: 0.86, remaining: 100, unknownWindow: false
        });
        expect(request.agentState.contextBudget.percent).toBeCloseTo(86);
        expect(Agent.statusText(request)).toBe('步骤 1/20 · 上下文 ~86%');
    });
});

describe('v2.5 C renderer: AgentUi.renderAgentStatus context segment', () => {
    function makeStatusRequest(agentState) {
        const phaseEl = new FakeElement('span');
        phaseEl.className = 'request-status-phase';
        const metricsEl = new FakeElement('span');
        metricsEl.className = 'request-status-metrics';
        const statusNode = new FakeElement('div');
        statusNode.className = 'request-status';
        statusNode.querySelector = selector => {
            if (String(selector).includes('request-status-phase')) return phaseEl;
            if (String(selector).includes('request-status-metrics')) return metricsEl;
            return null;
        };
        const request = {
            requestId: 'req-1', chatId: 'c1', startedAt: Date.now(), lastActivityAt: Date.now(),
            phase: '正在请求模型', firstTokenLatency: null, content: { length: 0 }, reasoning: { length: 0 },
            contentDiv: { querySelector: selector => (String(selector).includes('request-status') ? statusNode : null) },
            agentState
        };
        return { request, phaseEl, statusNode };
    }

    test('renders .request-status-context with data-level and keeps phaseEl.textContent complete', () => {
        const { AgentUi } = setupAgentUi();
        const { request, phaseEl, statusNode } = makeStatusRequest({
            backend: 'builtin', maxSteps: 20, currentStep: 2, toolOrder: [], toolCalls: {}, approvals: {}, subagents: [],
            contextBudget: {
                step: 2, estimatedInput: 82000, outputReserve: 2048, contextWindowTokens: 128000,
                percent: 86, remaining: 43952, actions: [], prunedCount: 2, spilledCount: 0,
                oldResultsTrimmed: 1, unknownWindow: false
            }
        });
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        expect(phaseEl.textContent).toBe('步骤 2/20 · 正在等待模型响应 · 上下文 ~86% · 已裁剪 3 处旧结果');
        const contextEl = phaseEl.children.find(child => String(child.className).includes('request-status-context'));
        expect(contextEl).toBeTruthy();
        expect(contextEl.textContent).toBe('上下文 ~86% · 已裁剪 3 处旧结果');
        expect(contextEl.dataset.level).toBe('warn');
        expect(statusNode.title).toContain('接近上限（85%）');
        expect(statusNode.title).toContain('82,000');
        expect(statusNode.title).toContain('128,000');

        // 98%+ -> bad
        request.agentState.contextBudget.percent = 99;
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        const badEl = phaseEl.children.find(child => String(child.className).includes('request-status-context'));
        expect(badEl.dataset.level).toBe('bad');
        expect(phaseEl.textContent).toContain('上下文 ~99%');

        // Unknown window -> 上下文 未知窗口, normal level, no "~N%".
        request.agentState.contextBudget = {
            step: 2, estimatedInput: 82000, outputReserve: 2048, contextWindowTokens: 0,
            percent: null, remaining: null, actions: [], prunedCount: 0, spilledCount: 0,
            oldResultsTrimmed: 0, unknownWindow: true
        };
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        expect(phaseEl.textContent).toBe('步骤 2/20 · 正在等待模型响应 · 上下文 未知窗口');
        const unknownEl = phaseEl.children.find(child => String(child.className).includes('request-status-context'));
        expect(unknownEl.dataset.level).toBe('normal');
        expect(phaseEl.textContent).not.toContain('~');
    });

    test('no contextBudget -> unchanged status line; external -> no context segment', () => {
        const { AgentUi } = setupAgentUi();
        const plain = makeStatusRequest({ backend: 'builtin', maxSteps: 20, currentStep: 2, toolOrder: [], toolCalls: {}, approvals: {}, subagents: [] });
        expect(AgentUi.renderAgentStatus(plain.request)).toBe(true);
        expect(plain.phaseEl.textContent).toBe('步骤 2/20 · 正在等待模型响应');
        expect(plain.phaseEl.children.length).toBe(0);

        const external = makeStatusRequest({
            backend: 'codex-cli', toolOrder: [], toolCalls: {}, approvals: {}, subagents: [],
            contextBudget: { contextWindowTokens: 1000, percent: 90, remaining: 10, unknownWindow: false, prunedCount: 0, oldResultsTrimmed: 0 }
        });
        expect(AgentUi.renderAgentStatus(external.request)).toBe(true);
        expect(external.phaseEl.textContent).toBe('Codex · 正在等待模型响应');
        expect(external.phaseEl.textContent).not.toContain('上下文');
    });
});

describe('v2.5 C renderer: run-record context section', () => {
    const contextRecord = (overrides = {}) => ({
        type: 'context-budget', step: 1, estimatedInput: 82000, outputReserve: 2048,
        toolSchemaTokens: 500, contextWindowTokens: 128000, limitTokens: 110000,
        remaining: 43452, percent: 65, actions: [{ kind: 'stub_current', count: 1 }],
        prunedCount: 1, spilledCount: 1, oldResultsTrimmed: 1, unknownWindow: false,
        ...overrides
    });
    const fieldMap = view => {
        const map = {};
        for (const node of walk(view.content)) {
            if (node.dataset && node.dataset.field) map[node.dataset.field] = node;
        }
        return map;
    };
    const sectionOf = view => walk(view.content).find(node => String(node.className || '').split(/\s+/).includes('agent-run-record-context'));

    test('builtin run with context-budget shows window/estimate/percent/usage/spill/prune metrics, warning and actions', () => {
        const { AgentUi } = setupAgentUi();
        const records = [
            { type: 'step-start', step: 1 },
            contextRecord({ step: 1 }),
            contextRecord({
                step: 2, estimatedInput: 86000, outputReserve: 2048, toolSchemaTokens: 500,
                remaining: 39452, percent: 86,
                actions: [{ kind: 'fold_current', count: 1 }, { kind: 'prune_old', count: 2 }],
                prunedCount: 2, spilledCount: 2, oldResultsTrimmed: 0
            }),
            { type: 'spill', step: 1, callId: 'c1', spillId: 'sp-1', chars: 30000 },
            { type: 'spill', step: 2, callId: 'c2', spillId: 'sp-2', chars: 4000 },
            { type: 'pruned', step: 2, count: 2, freedChars: 15000 },
            { type: 'run-end', status: 'completed', usageTotal: { prompt_tokens: 80000, completion_tokens: 1200, total_tokens: 81200 } }
        ];
        const data = AgentUi.buildRunRecordData(records);
        expect(data.contextBudgets).toHaveLength(2);
        expect(data.spillStats).toEqual({ count: 2, chars: 34000 });
        expect(data.prunedStats).toEqual({ count: 2, freedChars: 15000 });

        const view = AgentUi.buildRunRecordView({ runId: 'run-1', header: { runId: 'run-1' }, records, status: 'completed' });
        const section = sectionOf(view);
        expect(section).toBeTruthy();
        expect(section.dataset.mode).toBe('builtin');
        expect(section.dataset.level).toBe('warn');
        expect(section.getAttribute('aria-label')).toBe('上下文');
        const fields = fieldMap(view);
        expect(fields.contextWindow.textContent).toBe('上下文窗口128,000 tokens');
        expect(fields.estimatedInput.textContent).toBe('估算输入86,000 tokens');
        expect(fields.outputReserve.textContent).toBe('输出预留2,048 tokens');
        expect(fields.percent.textContent).toBe('当前占用~86%');
        expect(fields.remaining.textContent).toBe('剩余~39,452 tokens');
        expect(fields.actualUsage.textContent).toBe('实际 usage输入 80,000 · 输出 1,200 · 合计 81,200 tokens');
        expect(fields.spillStats.textContent).toBe('已落盘 2 处 · 34,000 字符');
        expect(fields.prunedStats.textContent).toBe('已裁剪 2 处 · 释放 15,000 字符');
        const badge = walk(section).find(node => String(node.className || '').includes('agent-context-level-badge'));
        expect(badge.hidden).toBe(false);
        expect(badge.textContent).toBe('接近上限');
        const warning = walk(section).find(node => String(node.className || '').includes('agent-context-warning'));
        expect(warning.hidden).toBe(false);
        expect(warning.textContent).toContain('上下文占用约 86%，接近上限（85%）');
        const actions = walk(section).filter(node => String(node.className || '').split(/\s+/).includes('agent-context-action'));
        // step 1 stub_current, step 2 fold_current, prune_old (cumulative count changed 1 -> 2)
        expect(actions).toHaveLength(3);
        expect(actions.map(node => node.dataset.kind)).toEqual(['prune', 'prune', 'prune']);
        expect(actions.map(node => node.textContent)).toEqual([
            '第 1 步 · 压缩较早步骤的工具结果：1 处',
            '第 2 步 · 折叠较早的工具步骤：1 处',
            '第 2 步 · 裁剪旧工具结果：2 处'
        ]);
        const note = walk(section).find(node => String(node.className || '').includes('agent-run-record-context-note'));
        expect(note.hidden).toBe(true);
        // Untrusted/bounded values are plain text nodes (no markup elements created).
        expect(walk(section).some(node => node.tagName === 'SCRIPT')).toBe(false);
    });

    test('bad level (>=98%) shows 接近/超过上限 badge and critical warning', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.buildRunRecordView({
            runId: 'run-bad', header: { runId: 'run-bad' },
            records: [contextRecord({ step: 1, percent: 99, remaining: 100 }), { type: 'run-end', status: 'completed' }],
            status: 'completed'
        });
        const section = sectionOf(view);
        expect(section.dataset.level).toBe('bad');
        const badge = walk(section).find(node => String(node.className || '').includes('agent-context-level-badge'));
        expect(badge.textContent).toBe('接近/超过上限');
        const warning = walk(section).find(node => String(node.className || '').includes('agent-context-warning'));
        expect(warning.hidden).toBe(false);
        expect(warning.textContent).toContain('上下文占用约 99%，接近上限（98%）');
    });

    test('unknown window shows the note and dashes instead of a percentage; no warning', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.buildRunRecordView({
            runId: 'run-unknown', header: { runId: 'run-unknown' },
            records: [
                contextRecord({ contextWindowTokens: 0, percent: null, remaining: null, limitTokens: null, unknownWindow: true, actions: [] }),
                { type: 'run-end', status: 'completed' }
            ],
            status: 'completed'
        });
        const section = sectionOf(view);
        expect(section.dataset.level).toBe('normal');
        const fields = fieldMap(view);
        expect(fields.contextWindow.textContent).toBe('上下文窗口未知窗口');
        expect(fields.percent.textContent).toBe('当前占用—');
        expect(fields.remaining.textContent).toBe('剩余—');
        const note = walk(section).find(node => String(node.className || '').includes('agent-run-record-context-note'));
        expect(note.hidden).toBe(false);
        expect(note.textContent).toContain('未知窗口');
        const badge = walk(section).find(node => String(node.className || '').includes('agent-context-level-badge'));
        expect(badge.hidden).toBe(true);
        const warning = walk(section).find(node => String(node.className || '').includes('agent-context-warning'));
        expect(warning.hidden).toBe(true);
        const empty = walk(section).find(node => String(node.className || '').includes('agent-context-action-empty'));
        expect(empty.hidden).toBe(false);
    });

    test('old run without context-budget or spill/pruned records renders no context section', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.buildRunRecordView({
            runId: 'run-old', header: { runId: 'run-old' },
            records: [{ type: 'step-start', step: 1 }, { type: 'run-end', status: 'completed' }],
            status: 'completed'
        });
        expect(sectionOf(view)).toBeUndefined();
    });

    test('spill/pruned stats without context-budget still render the section with dashes', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.buildRunRecordView({
            runId: 'run-b-only', header: { runId: 'run-b-only' },
            records: [
                { type: 'spill', step: 1, callId: 'c1', spillId: 'sp-1', chars: 30000 },
                { type: 'pruned', step: 2, count: 1, freedChars: 9000 },
                { type: 'run-end', status: 'completed' }
            ],
            status: 'completed'
        });
        const section = sectionOf(view);
        expect(section).toBeTruthy();
        expect(section.dataset.mode).toBe('builtin');
        const fields = fieldMap(view);
        expect(fields.contextWindow.textContent).toBe('上下文窗口—');
        expect(fields.percent.textContent).toBe('当前占用—');
        expect(fields.spillStats.textContent).toContain('已落盘 1 处 · 30,000 字符');
        expect(fields.prunedStats.textContent).toContain('已裁剪 1 处 · 释放 9,000 字符');
    });

    test('external runs show thread-delta usage and never render the builtin percentage', () => {
        const { AgentUi } = setupAgentUi();
        const codexView = AgentUi.buildRunRecordView({
            runId: 'run-ext', header: { runId: 'run-ext', backend: 'codex-cli', external: { threadId: 'thr-1' } },
            records: [{ type: 'run-end', status: 'completed', usageTotal: { total_tokens: 4321 } }],
            status: 'completed'
        });
        const section = sectionOf(codexView);
        expect(section).toBeTruthy();
        expect(section.dataset.mode).toBe('external');
        expect(section.dataset.level).toBe('normal');
        const title = walk(section).find(node => String(node.className || '').includes('agent-run-record-context-title'));
        expect(title.textContent).toBe('Codex 用量（thread 差分）');
        const fields = fieldMap(codexView);
        expect(fields.actualUsage.textContent).toContain('用量：4,321 tokens');
        expect(fields.percent).toBeUndefined();
        expect(fields.contextWindow).toBeUndefined();
        const note = walk(section).find(node => String(node.className || '').includes('agent-run-record-context-note'));
        expect(note.textContent).toContain('口径不同');
        expect(walk(section).some(node => String(node.className || '').includes('agent-context-action'))).toBe(false);
        expect(walk(section).some(node => String(node.className || '').includes('agent-context-level-badge'))).toBe(false);

        const acpView = AgentUi.buildRunRecordView({
            runId: 'run-acp', header: { runId: 'run-acp', backend: 'dsh-acp' },
            records: [{ type: 'run-end', status: 'completed' }],
            status: 'completed'
        });
        const acpTitle = walk(sectionOf(acpView)).find(node => String(node.className || '').includes('agent-run-record-context-title'));
        expect(acpTitle.textContent).toBe('DSH (ACP) 用量（thread 差分）');
    });

    test('context-budget records are bounded to the last 50 and actions to 50 rows', () => {
        const { AgentUi } = setupAgentUi();
        const many = [];
        for (let i = 1; i <= 55; i += 1) {
            many.push(contextRecord({
                step: i, percent: 50,
                actions: [{ kind: 'stub_current', count: 1 }, { kind: 'fold_current', count: 1 }]
            }));
        }
        many.push({ type: 'run-end', status: 'completed' });
        const data = AgentUi.buildRunRecordData(many);
        expect(data.contextBudgets).toHaveLength(50);
        expect(data.contextBudgets[0].step).toBe(6);
        expect(data.contextBudgets[49].step).toBe(55);
        const view = AgentUi.buildRunRecordView({ runId: 'run-many', header: { runId: 'run-many' }, records: many, status: 'completed' });
        const rows = walk(view.content).filter(node => String(node.className || '').split(/\s+/).includes('agent-context-action'));
        expect(rows).toHaveLength(50);
        const note = walk(view.content).find(node => String(node.className || '').includes('agent-run-record-note'));
        expect(note.textContent).toContain('仅显示前 50 条');
    });
});
