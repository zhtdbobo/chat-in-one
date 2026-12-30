// v2.2 M3 独立验收（测试工程师）：todo 只读清单 + 审批交互打磨 + M2 遗留修复。
// 与客户端开发的两套单测（agent-todo.test.js / agent-v2.2-m2-fixes.test.js）独立。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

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
const { resetDefaultRunStore, getDefaultRunStore, buildRunSummary, buildRecoveredMessage } = require('../../src/js/main/agent/session');
const { closeAllApprovals, getApprovalBroker, ApprovalBroker, VALID_DECISIONS } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const { prepareTodoWrite, createTodoWriteTool, MAX_ITEMS } = require('../../src/js/main/agent/tools/plan');
const { createToolRegistry } = require('../../src/js/main/agent/tools/registry');
const permissions = require('../../src/js/main/agent/permissions');
const { createCommandActions } = require('../../src/js/main/agent/tools/shell');
const { createEventMap } = require('../../src/js/main/agent/external/eventMap');
const { createApprovalBridge } = require('../../src/js/main/agent/external/approvalBridge');

const repoRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(repoRoot, 'src');
const WS = path.resolve('C:\\Users\\test\\ws');

// ---------------------------------------------------------------- loop harness
let baseDir, workspaceDir, runsDir;
let script;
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
const dataEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const terminalOf = events => events.find(item => item.channel === 'stream-end' || item.channel === 'stream-error');
function runRecords(runId) {
    return fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
}

async function runLoop(events, payload, onApproval) {
    const broker = getApprovalBroker();
    const event = {
        reply: (channel, data) => {
            events.push({ channel, data });
            if (channel === 'agent-event' && data.type === 'agent-approval-request' && onApproval) {
                onApproval(data, events);
            }
        }
    };
    await handleAgentRequest(event, payload);
    return events;
}

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-m3-accept-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n');
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    jest.clearAllMocks();
    script = [];
    getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [workspace()] : undefined, set: jest.fn() });
    getAgentSettings.mockReturnValue({
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, mcpToolPolicy: 'ask'
    });
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'k' });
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

// ------------------------------------------------------------------- AC-24/25
describe('AC-24/25: todo_write validation, events and pure-display semantics', () => {
    test('AC-24: schema and prepare enforce 1–12 items, ≤200 chars, ≤500 explanation, one in_progress, unique ids', () => {
        const tool = createTodoWriteTool();
        expect(tool).toMatchObject({ name: 'todo_write', permission: 'auto', mutating: false, risk: 'read' });
        expect(tool.parameters.properties.items.minItems).toBe(1);
        expect(tool.parameters.properties.items.maxItems).toBe(12);
        expect(tool.parameters.properties.items.items.properties.text.maxLength).toBe(200);
        expect(tool.parameters.properties.items.items.properties.id.maxLength).toBe(40);
        expect(tool.parameters.properties.explanation.maxLength).toBe(500);
        expect(prepareTodoWrite({ items: Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ text: 'x' + i, status: 'pending' })) }))
            .toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: 'x'.repeat(201), status: 'pending' }] })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: 'a', status: 'pending' }, { text: 'b', status: 'in_progress' }, { text: 'c', status: 'in_progress' }] }))
            .toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ id: 'same', text: 'a', status: 'pending' }, { id: 'same', text: 'b', status: 'pending' }] }))
            .toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: 'a', status: 'pending' }], explanation: 'e'.repeat(501) }))
            .toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: 'a', status: 'done' }] })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite(null)).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        const ok = prepareTodoWrite({ items: [{ text: '读 README', status: 'completed' }, { text: '改代码', status: 'in_progress' }] });
        expect(ok.ok).toBe(true);
        expect(ok.args.items.map(i => i.id)).toEqual(['t1', 't2']);
    });

    test('AC-25: todo_write is auto/readonly-allowed, not mutating, and registered only in the builtin registry', () => {
        const registry = createToolRegistry();
        const def = registry.lookup('todo_write');
        expect(def).toBeTruthy();
        expect(permissions.permissionForTool(def)).toBe('auto');
        expect(permissions.riskForTool(def)).toBe('read');
        expect(permissions.isMutatingTool(def)).toBe(false);
        expect(permissions.isReadonlyAllowedTool('todo_write')).toBe(true);
        expect(permissions.evaluatePermissionMode('readonly', { requiresApproval: false, permission: 'auto' }, def)).toBeNull();
        // external engine modules never reference todo_write / agent-todo
        const externalDir = path.join(srcRoot, 'js/main/agent/external');
        for (const name of fs.readdirSync(externalDir)) {
            const text = fs.readFileSync(path.join(externalDir, name), 'utf8');
            expect(text).not.toContain('todo_write');
            expect(text).not.toContain('agent-todo');
        }
    });

    test('AC-24/25: loop emits agent-todo + todo-updated, does not ask approval, keeps tool_call pairing, and run summary keeps last snapshot', async () => {
        script = [
            { toolCalls: [{ id: 'td_1', name: 'todo_write', args: JSON.stringify({ items: [{ text: '读 README', status: 'completed' }, { text: '改代码', status: 'in_progress' }], explanation: '先读后改' }) }] },
            { toolCalls: [{ id: 'td_2', name: 'todo_write', args: JSON.stringify({ items: [{ text: '读 README', status: 'completed' }, { text: '改代码', status: 'completed' }] }) }] },
            { content: 'TODO-DONE' }
        ];
        const events = [];
        await runLoop(events, makePayload());
        const agent = dataEvents(events);
        expect(agent.filter(e => e.type === 'agent-approval-request')).toHaveLength(0);
        // todo_write still travels the normal tool-call/tool-start/tool-result channel,
        // but it is auto permission so it never opens an approval.
        expect(getApprovalBroker().listPending('req-1')).toHaveLength(0);
        const todos = agent.filter(e => e.type === 'agent-todo');
        expect(todos).toHaveLength(2);
        expect(todos[0]).toMatchObject({ step: 1, explanation: '先读后改' });
        expect(todos[0].items[1]).toMatchObject({ text: '改代码', status: 'in_progress' });
        expect(todos[1].items.every(i => i.status === 'completed')).toBe(true);
        // model sees the tool result and the loop continues to the final answer
        const terminal = terminalOf(events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.steps).toHaveLength(3);
        const runId = terminal.data.agentRunId;
        const records = runRecords(runId);
        expect(records.filter(r => r.type === 'todo-updated')).toHaveLength(2);
        expect(records.some(r => r.type === 'approval-request')).toBe(false);
        const summary = getDefaultRunStore().summarizeRun(runId);
        expect(summary.agent.todos.items.map(i => i.status)).toEqual(['completed', 'completed']);
        expect(summary.agent.todos.explanation).toBeUndefined();
    });

    test('AC-24: invalid todo (13 items) is rejected with invalid_arguments, emits no agent-todo, run continues', async () => {
        const items = Array.from({ length: 13 }, (_, i) => ({ text: 'x' + i, status: 'pending' }));
        script = [
            { toolCalls: [{ id: 'td_bad', name: 'todo_write', args: JSON.stringify({ items }) }] },
            { content: 'AFTER-BAD-TODO' }
        ];
        const events = [];
        await runLoop(events, makePayload());
        const agent = dataEvents(events);
        expect(agent.filter(e => e.type === 'agent-todo')).toHaveLength(0);
        const result = agent.find(e => e.type === 'agent-tool-result' && e.callId === 'td_bad');
        expect(result).toMatchObject({ status: 'error', error: { code: 'invalid_arguments' } });
        expect(terminalOf(events).data.agentStatus).toBe('completed');
        const records = runRecords(terminalOf(events).data.agentRunId);
        expect(records.some(r => r.type === 'todo-updated')).toBe(false);
    });

    test('AC-24: run JSONL todo-updated -> buildRunSummary -> buildRecoveredMessage restores the final list (history reload)', () => {
        const runStore = new (require('../../src/js/main/agent/session').RunStore)({ baseDir: runsDir });
        const now = Date.now();
        const run = runStore.createRun({ chatId: 'chat-h', requestId: 'req-h', providerId: 'p', modelName: 'm', workspace: workspace(), startedAt: now, maxSteps: 4, mode: 'agent', permissionMode: 'standard' });
        runStore.appendRecord(run.runId, { type: 'todo-updated', step: 1, items: [{ id: 't1', text: 'a', status: 'pending' }] });
        runStore.appendRecord(run.runId, { type: 'todo-updated', step: 2, items: [{ id: 't1', text: 'a', status: 'completed' }, { id: 't2', text: 'b', status: 'in_progress' }], explanation: 'done' });
        runStore.finishRun(run.runId, { status: 'completed', endedAt: now });
        const summary = runStore.summarizeRun(run.runId);
        expect(summary.agent.todos).toMatchObject({ explanation: 'done' });
        expect(summary.agent.todos.items.map(i => i.status)).toEqual(['completed', 'in_progress']);
        const recovered = buildRecoveredMessage(summary);
        expect(recovered.agent.todos.items).toHaveLength(2);
        // no todo records -> no todos field (no empty list)
        const run2 = runStore.createRun({ chatId: 'chat-h', requestId: 'req-h2', providerId: 'p', modelName: 'm', workspace: workspace(), startedAt: now, maxSteps: 4, mode: 'agent', permissionMode: 'standard' });
        runStore.finishRun(run2.runId, { status: 'completed', endedAt: now });
        expect(runStore.summarizeRun(run2.runId).agent.todos).toBeUndefined();
    });

    test('AC-25: in readonly mode todo_write is still allowed (display-only) and triggers no approval; write tool is denied', async () => {
        permissionState.setPermissionState('chat-1', 'readonly');
        script = [
            { toolCalls: [
                { id: 'ro_todo', name: 'todo_write', args: JSON.stringify({ items: [{ text: '只读也能更新清单', status: 'in_progress' }] }) },
                { id: 'ro_write', name: 'write_file', args: JSON.stringify({ path: 'ro.txt', content: 'x' }) }
            ] },
            { content: 'READONLY-DONE' }
        ];
        const events = [];
        await runLoop(events, makePayload());
        const agent = dataEvents(events);
        expect(agent.filter(e => e.type === 'agent-approval-request')).toHaveLength(0);
        const todoResult = agent.find(e => e.type === 'agent-tool-result' && e.callId === 'ro_todo');
        expect(todoResult.status).toBe('ok');
        expect(agent.filter(e => e.type === 'agent-todo')).toHaveLength(1);
        const writeResult = agent.find(e => e.type === 'agent-tool-result' && e.callId === 'ro_write');
        expect(writeResult.status).toBe('denied');
        expect(writeResult.error.code).toBe('permission_mode_denied');
        expect(fs.existsSync(path.join(workspaceDir, 'ro.txt'))).toBe(false);
    });
});

// ------------------------------------------------------------------ AC-20..23
describe('AC-20/21: approval card content and command action summary', () => {
    const loop = require('../../src/js/main/agent/loop');

    test('AC-20: model purpose becomes reason (≤120, stripped from args); inferred marker when absent', () => {
        const args = { command: 'npm test', cwd: '.', purpose: '  运行测试确认修复  ' };
        expect(loop.__test.takeToolPurpose(args)).toBe('运行测试确认修复');
        expect(args).not.toHaveProperty('purpose');
        expect(loop.__test.takeToolPurpose({ purpose: 'p'.repeat(300) })).toHaveLength(120);
        expect(loop.__test.takeToolPurpose({ purpose: 42 })).toBe('');
    });

    test('AC-20: only builtin ask tools get the optional purpose field; readonly tools keep their schema (token budget)', () => {
        const { createToolRegistry } = require('../../src/js/main/agent/tools/registry');
        const registry = createToolRegistry();
        const approvalNames = new Set(registry.list()
            .filter(d => (d.source || 'builtin') === 'builtin' && permissions.permissionForTool(d) === 'ask')
            .map(d => d.name));
        expect([...approvalNames].sort()).toEqual(['edit_file', 'run_command', 'write_file']);
        const schemas = loop.__test.addPurposeFieldToToolSchemas(registry.toolSchemas(), approvalNames);
        const props = name => schemas.find(s => s.function.name === name).function.parameters.properties;
        expect(props('run_command')).toHaveProperty('purpose');
        expect(props('write_file')).toHaveProperty('purpose');
        expect(props('read_file')).not.toHaveProperty('purpose');
        expect(props('grep')).not.toHaveProperty('purpose');
        expect(props('todo_write')).not.toHaveProperty('purpose');
    });

    test('AC-21: classifier returns labels for known actions, [] for unknown, and never fakes a summary', () => {
        expect(createCommandActions('npm test')).toEqual([{ type: 'test', label: '运行测试' }]);
        expect(createCommandActions('cat README.md')).toEqual([{ type: 'read', label: '读取文件' }]);
        expect(createCommandActions('my-weird-tool --flag')).toEqual([]);
        expect(createCommandActions('')).toEqual([]);
        const compound = createCommandActions('cd src && npm test && curl https://x.invalid');
        expect(compound.map(a => a.type)).toEqual(['test', 'network']);
    });

    test('AC-21: long command and redirecting command are shown in full and are not truncated', async () => {
        const long = 'echo ' + 'a'.repeat(300) + ' > out.txt';
        script = [
            { toolCalls: [{ id: 'c_long', name: 'run_command', args: JSON.stringify({ command: long, cwd: '.', purpose: '写文件' }) }] },
            { content: 'LONG-DONE' }
        ];
        const events = [];
        await runLoop(events, makePayload(), data => {
            queueMicrotask(() => getApprovalBroker().resolve({ requestId: 'req-1', approvalId: data.approvalId, decision: 'deny' }));
        });
        const agent = dataEvents(events);
        const call = agent.find(e => e.type === 'agent-tool-call' && e.callId === 'c_long');
        expect(call.args.command).toBe(long);
        expect(call.args).not.toHaveProperty('purpose');
        expect(call.commandActions).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'write' })]));
        const request = agent.find(e => e.type === 'agent-approval-request');
        expect(request.reason).toBe('写文件');
        expect(request.commandActions).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'write' })]));
    });

    test('AC-21 (D5 fixed): "> file 2>&1" keeps the write action; fd duplication alone is not a write', () => {
        // D5：`2>&1` 是 fd 复制，不应抑制文件重定向的「写入文件」动作。
        expect(createCommandActions('echo hi > out.txt 2>&1')).toEqual([{ type: 'write', label: '写入文件' }]);
        expect(createCommandActions('npm test > log.txt 2>&1').map(a => a.type)).toEqual(['write', 'test']);
        // 只有 fd 复制、没有文件重定向时不应误报写入。
        expect(createCommandActions('echo hi 2>&1')).toEqual([]);
        expect(createCommandActions('npm test 2>&1').map(a => a.type)).toEqual(['test']);
    });
});

describe('AC-22: deny feedback reaches the model and the run record; decision stays deny', () => {
    test('AC-22: feedback is in the tool error, approval-decision record, resolved preview; only allow_once/deny exist', async () => {
        expect([...VALID_DECISIONS].sort()).toEqual(['allow_once', 'deny']);
        script = [
            { toolCalls: [{ id: 'fb_1', name: 'write_file', args: JSON.stringify({ path: 'fb.txt', content: 'x' }) }] },
            { content: 'FEEDBACK-DONE' }
        ];
        const events = [];
        const broker = getApprovalBroker();
        await runLoop(events, makePayload(), data => {
            queueMicrotask(() => broker.resolve({ requestId: 'req-1', approvalId: data.approvalId, decision: 'deny', feedback: '  路径不对，换一个  ' }));
        });
        const agent = dataEvents(events);
        const resolved = agent.find(e => e.type === 'agent-approval-resolved');
        expect(resolved).toMatchObject({ decision: 'deny' });
        expect(resolved.feedbackPreview).toBe('路径不对，换一个');
        const result = agent.find(e => e.type === 'agent-tool-result' && e.callId === 'fb_1');
        expect(result.status).toBe('denied');
        expect(result.error.message).toContain('用户说明：路径不对，换一个');
        const records = runRecords(terminalOf(events).data.agentRunId);
        const decision = records.find(r => r.type === 'approval-decision');
        expect(decision).toMatchObject({ decision: 'deny', feedback: '路径不对，换一个' });
        expect(decision.decision).not.toBe('allow_once');
        // the model actually received the feedback in the tool message
        const secondBody = fetchRoundWithFallback.mock.calls[1][2];
        const toolMessage = secondBody.messages.find(m => m.role === 'tool' && m.tool_call_id === 'fb_1');
        expect(toolMessage.content).toContain('路径不对，换一个');
        expect(fs.existsSync(path.join(workspaceDir, 'fb.txt'))).toBe(false);
    });

    test('AC-22: feedback >500 / non-string is rejected and the approval stays pending; empty feedback = plain deny', async () => {
        const broker = new ApprovalBroker({ makeId: () => 'a1' });
        const opened = broker.open({ requestId: 'r', callId: 'c' });
        expect(broker.resolve({ requestId: 'r', approvalId: 'a1', decision: 'deny', feedback: 'x'.repeat(501) })).toMatchObject({ ok: false, code: 'invalid_feedback' });
        expect(broker.resolve({ requestId: 'r', approvalId: 'a1', decision: 'deny', feedback: 5 })).toMatchObject({ ok: false, code: 'invalid_feedback' });
        expect(broker.pending.has('a1')).toBe(true);
        expect(broker.resolve({ requestId: 'r', approvalId: 'a1', decision: 'deny', feedback: '   ' })).toEqual({ ok: true });
        expect(await opened.promise).toBe('deny');
        expect(opened.getFeedback()).toBe('');
    });

    test('PRD §3.5: retry_after_failure notice appears after the same tool is denied twice (2nd attempt)', async () => {
        script = [
            { toolCalls: [{ id: 'rt_1', name: 'write_file', args: JSON.stringify({ path: 'rt-a.txt', content: 'x' }) }] },
            { toolCalls: [{ id: 'rt_2', name: 'write_file', args: JSON.stringify({ path: 'rt-b.txt', content: 'y' }) }] },
            { content: 'RETRY-DONE' }
        ];
        const events = [];
        await runLoop(events, makePayload(), data => {
            queueMicrotask(() => getApprovalBroker().resolve({ requestId: 'req-1', approvalId: data.approvalId, decision: 'deny' }));
        });
        const notices = dataEvents(events).filter(e => e.type === 'agent-notice' && e.code === 'retry_after_failure');
        expect(notices.length).toBeGreaterThanOrEqual(1);
        expect(notices[0].message).toContain('上一次操作被拒绝');
        expect(notices[0].message).toContain('第 2 次尝试');
        expect(fs.existsSync(path.join(workspaceDir, 'rt-a.txt'))).toBe(false);
        expect(fs.existsSync(path.join(workspaceDir, 'rt-b.txt'))).toBe(false);
    });
});

// ------------------------------------------------------------- renderer (DOM)
class FakeElement {
    constructor(tag) {
        this.tagName = String(tag || '').toUpperCase();
        this.children = [];
        this.childNodes = this.children;
        this.dataset = {};
        this.style = {};
        this.attributes = {};
        this._textContent = '';
        this.className = '';
        this.hidden = false;
        this.open = false;
        this.parentNode = null;
        this.listeners = {};
    }
    get textContent() { return this._textContent; }
    set textContent(value) { this._textContent = String(value == null ? '' : value); this.children.length = 0; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...nodes) { for (const node of nodes) this.appendChild(node); }
    insertBefore(child, ref) { child.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); return child; }
    replaceWith(next) { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children[i] = next; next.parentNode = this.parentNode; }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
    get firstChild() { return this.children[0] || null; }
    get isConnected() { return !!this.parentNode; }
    addEventListener(name, fn) { (this.listeners[name] = this.listeners[name] || []).push(fn); }
    click() { for (const fn of this.listeners.click || []) fn({ preventDefault() {}, stopPropagation() {} }); }
    _walk(out) { for (const c of this.children) { out.push(c); if (c._walk) c._walk(out); } return out; }
    _matches(selector) {
        return String(selector || '').split(',').some(part => {
            const token = part.trim();
            if (!token) return false;
            const match = /^([a-zA-Z][\w-]*)?(?:\.([\w-]+))?$/.exec(token);
            if (!match) return false;
            if (match[1] && this.tagName !== match[1].toUpperCase()) return false;
            if (match[2] && !String(this.className || '').split(/\s+/).includes(match[2])) return false;
            return true;
        });
    }
    querySelector(selector) { return this._walk([]).find(el => el._matches(selector)) || null; }
    querySelectorAll(selector) { return this._walk([]).filter(el => el._matches(selector)); }
    closest(selector) { let cur = this; while (cur) { if (cur._matches && cur._matches(selector)) return cur; cur = cur.parentNode; } return null; }
    contains(node) { return this._walk([]).includes(node); }
    set innerHTML(value) { this._textContent = String(value == null ? '' : value); this.children.length = 0; }
    get innerHTML() { return this._textContent; }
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

function setupAgentUi() {
    const document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        readyState: 'complete',
        body: new FakeElement('body')
    };
    const context = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: {}, chats: [], agentWorkspaces: [] },
        window: {}, navigator: {},
        renderMarkdownSafe: text => text,
        Agent: {}, showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js/agentUi.js'), 'utf8'), context, { filename: 'agentUi.js' });
    return { c: context, AgentUi: vm.runInContext('AgentUi', context) };
}

describe('AC-20/23: approval card rendered fields (AgentUi VM)', () => {
    test('AC-20: write approval card shows summary, reason, impact, diff preview, per-request note and confirm sequence', () => {
        const { AgentUi } = setupAgentUi();
        const entry = AgentUi.createApprovalItem({ requestId: 'r' }, { workspace: { path: 'C:\\ws' } }, {
            approvalId: 'ap-1', callId: 'c1', tool: 'edit_file', source: 'builtin', risk: 'write',
            target: { absolutePath: 'C:\\ws\\a.txt', relativePath: 'a.txt', operation: 'edit' },
            args: { path: 'a.txt', old_string: 'old', new_string: 'new' },
            diff: { additions: 1, deletions: 1, lines: ['-old', '+new'] },
            reason: '修复拼写'
        }, 2);
        const el = entry.element;
        const text = el._walk([]).map(c => c.textContent).join('|');
        expect(text).toContain('将修改 a.txt 1 处（+1 −1 行）');
        expect(text).toContain('为什么需要这一步：修复拼写');
        expect(text).toContain('预期影响：');
        expect(text).toContain('每次都会单独询问');
        expect(text).toContain('不会记住为会话或永久授权');
        expect(text).toContain('本次任务第 2 次确认');
        const preview = el._walk([]).find(c => c.className && c.className.includes('agent-approval-preview'));
        expect(preview.hidden).toBe(false);
        expect(preview._walk([]).some(c => c.className && c.className.includes('agent-diff'))).toBe(true);
        expect(el._walk([]).some(c => c.dataset && c.dataset.field === 'confirmSeq')).toBe(true);
    });

    test('AC-20: inferred reason marker when the model gave none', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.collectApprovalView({ requestId: 'r' }, { workspace: { path: 'C:\\ws' } },
            { approvalId: 'ap-2', tool: 'run_command', risk: 'command', target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' } });
        expect(view.reason).toContain('根据工具与目标推断');
    });

    test('AC-21: card shows action summary when recognised and omits it when not; full command is present', () => {
        const { AgentUi } = setupAgentUi();
        const withActions = AgentUi.createApprovalItem({ requestId: 'r' }, {}, {
            approvalId: 'ap-3', tool: 'run_command', risk: 'command',
            target: { command: 'npm test', cwd: 'C:\\ws', cwdRelative: '.' },
            commandActions: [{ type: 'test', label: '运行测试' }]
        }, 1).element;
        expect(withActions._walk([]).some(c => c.dataset && c.dataset.field === 'commandActions')).toBe(true);
        const commandDd = withActions._walk([]).find(c => c.dataset && c.dataset.field === 'command');
        expect(commandDd).toBeTruthy();
        expect(commandDd._walk([]).some(c => c.textContent === 'npm test')).toBe(true);
        const noActions = AgentUi.createApprovalItem({ requestId: 'r' }, {}, {
            approvalId: 'ap-4', tool: 'run_command', risk: 'command',
            target: { command: 'my-weird-tool --flag', cwd: 'C:\\ws', cwdRelative: '.' },
            commandActions: []
        }, 1).element;
        expect(noActions._walk([]).some(c => c.dataset && c.dataset.field === 'commandActions')).toBe(false);
    });

    test('AC-23: external card shows engine badge + sandbox-difference note; builtin does not', () => {
        const { AgentUi } = setupAgentUi();
        const ext = AgentUi.createApprovalItem({ requestId: 'r' }, {}, {
            approvalId: 'ap-e', tool: 'codex:command', source: 'external', risk: 'command',
            target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' }, external: { itemId: 'i1' }
        }, 1).element;
        expect(ext._walk([]).some(c => c.dataset && c.dataset.field === 'engineBadge' && c.textContent === 'Codex')).toBe(true);
        const note = ext._walk([]).find(c => c.dataset && c.dataset.field === 'externalNote');
        expect(note.textContent).toContain('沙箱策略与自带 Agent 不同');
        const builtin = AgentUi.createApprovalItem({ requestId: 'r' }, {}, {
            approvalId: 'ap-b', tool: 'run_command', risk: 'command', target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' }
        }, 1).element;
        expect(builtin._walk([]).some(c => c.dataset && c.dataset.field === 'externalNote')).toBe(false);
    });

    test('AC-22: feedback textarea exists (maxlength 500); submitApproval sends feedback only for deny; failure copy says not-yet-rejected', async () => {
        const { c, AgentUi } = setupAgentUi();
        const calls = [];
        c.window = { api: { respondAgentApproval: async payload => { calls.push(payload); return { ok: false, code: 'error', error: '网络错误' }; } } };
        AgentUi._approvalItems = new Map();
        const entry = AgentUi.createApprovalItem({ requestId: 'req-1' }, {}, {
            approvalId: 'ap-x', tool: 'run_command', risk: 'command', target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' }
        }, 1);
        expect(entry.feedbackInput.maxLength).toBe(500);
        expect(entry.feedbackInput.dataset.field).toBe('feedback');
        entry.approvalId = 'ap-x'; entry.requestId = 'req-1';
        entry.feedbackInput.value = '不要这样做';
        AgentUi._approvalItems.set('ap-x', entry);
        await AgentUi.submitApproval('ap-x', 'deny', entry.denyBtn);
        expect(calls[0]).toMatchObject({ decision: 'deny', feedback: '不要这样做' });
        expect(entry.errorEl.textContent).toContain('提交失败不代表已拒绝');
        expect(entry.errorEl.textContent).toContain('可重试或停止运行');
        await AgentUi.submitApproval('ap-x', 'allow_once', entry.allowBtn);
        expect(calls[1]).not.toHaveProperty('feedback');
    });
});

describe('AC-24: todo panel live + history restore, collapse-all, no empty panel', () => {
    test('AC-24: panel renders statuses with completed strikethrough; >8 folded; explanation shown; no todo_write tool card', () => {
        const { AgentUi } = setupAgentUi();
        const panel = AgentUi.createTodoPanel({ items: [
            { id: 't1', text: '读 README', status: 'completed' },
            { id: 't2', text: '改代码', status: 'in_progress' },
            { id: 't3', text: '跑测试', status: 'pending' }
        ], explanation: '先读后改' });
        expect(panel.open).toBe(true);
        expect(panel.dataset.field).toBe('todoPanel');
        const list = panel._walk([]).find(c => c.className && c.className.includes('agent-todo-list'));
        expect(list.children.map(li => li.dataset.status)).toEqual(['completed', 'in_progress', 'pending']);
        const completedText = list.children[0].children[1];
        expect(completedText.tagName).toBe('S');
        expect(completedText.style.textDecoration).toBe('line-through');
        expect(panel._walk([]).some(c => c.dataset && c.dataset.field === 'todoExplanation' && c.textContent === '先读后改')).toBe(true);
        const nine = AgentUi.createTodoPanel({ items: Array.from({ length: 9 }, (_, i) => ({ id: 't' + i, text: 'i' + i, status: 'pending' })) });
        expect(nine.open).toBe(false);
        expect(nine._walk([]).some(c => c.textContent === '共 9 项，展开')).toBe(true);
        expect(AgentUi.createTodoPanel({ items: [] })).toBeNull();
        expect(AgentUi.updateToolCard({}, { tool: 'todo_write' })).toBeUndefined();
    });

    test('AC-24: history timeline restores todo panel (with no steps) and "收起全部" collapses it too', () => {
        const { AgentUi } = setupAgentUi();
        AgentUi._runUiState = new Map();
        const wrapper = new FakeElement('div');
        wrapper.className = 'agent-message';
        const scroll = new FakeElement('div');
        scroll.className = 'message-scroll';
        wrapper.appendChild(scroll);
        AgentUi.appendHistoryTimeline(wrapper, {
            runId: 'run-hist-1', status: 'completed', backend: 'builtin',
            todos: { items: [{ id: 't1', text: 'a', status: 'completed' }, { id: 't2', text: 'b', status: 'pending' }], explanation: 'hist' }
        });
        const todoPanel = scroll._walk([]).find(c => c.dataset && c.dataset.field === 'todoPanel');
        expect(todoPanel).toBeTruthy();
        expect(todoPanel._walk([]).some(c => c.textContent === 'hist')).toBe(true);
        const collapse = scroll._walk([]).find(c => c.className && c.className.includes('agent-process-collapse-all'));
        expect(collapse).toBeTruthy();
        // DSH compact feed: outer process block starts expanded for summary lines, collapse-all folds it
        const processDetails = scroll._walk([]).find(c => String(c.className).split(/\s+/).includes('agent-process'));
        expect(processDetails.open).toBe(true);
        expect(todoPanel.open).toBe(true);
        collapse.click();
        expect(todoPanel.open).toBe(false);
        expect(processDetails.open).toBe(false);
        const wrapper3 = new FakeElement('div');
        const scroll3 = new FakeElement('div');
        scroll3.className = 'message-scroll';
        wrapper3.appendChild(scroll3);
        AgentUi._runUiState = new Map();
        AgentUi.appendHistoryTimeline(wrapper3, {
            runId: 'run-hist-3', status: 'completed',
            steps: [{ step: 1, toolCalls: [
                { callId: 'ok1', tool: 'read_file', status: 'ok', target: { path: 'a.txt' } },
                { callId: 'bad1', tool: 'run_command', status: 'error', error: { code: 'command_failed', message: '失败' }, target: { command: 'x', cwd: 'C:\\ws', cwdRelative: '.' } }
            ] }]
        });
        const cards = scroll3._walk([]).filter(c => c.className && c.className.includes('agent-tool-card'));
        const okCard = cards.find(c => c.dataset && c.dataset.callId === 'ok1');
        const badCard = cards.find(c => c.dataset && c.dataset.callId === 'bad1');
        expect(okCard.open).toBe(false);
        expect(badCard.open).toBe(false); // 工具卡默认折叠，失败也只看摘要行，点击再展开
        // no todo, no steps -> no process block / no empty todo panel
        const wrapper2 = new FakeElement('div');
        const scroll2 = new FakeElement('div');
        scroll2.className = 'message-scroll';
        wrapper2.appendChild(scroll2);
        AgentUi.appendHistoryTimeline(wrapper2, { runId: 'run-hist-2', status: 'completed' });
        expect(scroll2._walk([]).some(c => c.dataset && c.dataset.field === 'todoPanel')).toBe(false);
    });

    test('AC-24: live timeline syncTodoPanel inserts/updates/removes the panel from agent.todos', () => {
        const { AgentUi } = setupAgentUi();
        const body = new FakeElement('div');
        const ui = { processBody: body, todoPanel: null, todoSignature: '' };
        const agent = { todos: { items: [{ id: 't1', text: 'a', status: 'in_progress' }] } };
        AgentUi.syncTodoPanel(ui, agent);
        expect(ui.todoPanel).toBeTruthy();
        expect(body.children).toHaveLength(1);
        expect(body.children[0].dataset.field).toBe('todoPanel');
        const first = ui.todoPanel;
        // same snapshot -> no rebuild
        AgentUi.syncTodoPanel(ui, agent);
        expect(ui.todoPanel).toBe(first);
        // new snapshot -> replaced with completed status
        agent.todos = { items: [{ id: 't1', text: 'a', status: 'completed' }] };
        AgentUi.syncTodoPanel(ui, agent);
        expect(ui.todoPanel).not.toBe(first);
        expect(ui.todoPanel._walk([]).some(c => c.tagName === 'S' && c.textContent === 'a')).toBe(true);
        // todos cleared -> panel removed (no empty list)
        agent.todos = null;
        AgentUi.syncTodoPanel(ui, agent);
        expect(ui.todoPanel).toBeNull();
        expect(body.children).toHaveLength(0);
    });

    test('AC-25: external history (backend codex-cli) has no todo panel and shows no "步骤 N/20"', () => {
        const { AgentUi } = setupAgentUi();
        AgentUi._runUiState = new Map();
        const wrapper = new FakeElement('div');
        const scroll = new FakeElement('div');
        scroll.className = 'message-scroll';
        wrapper.appendChild(scroll);
        AgentUi.appendHistoryTimeline(wrapper, {
            runId: 'run-ext-1', status: 'completed', backend: 'codex-cli',
            steps: [{ step: 1, toolCalls: [{ callId: 'c1', tool: 'codex:command', source: 'external', status: 'ok', target: { command: 'echo hi', cwd: 'C:\\ws', cwdRelative: '.' } }] }]
        });
        expect(scroll._walk([]).some(c => c.dataset && c.dataset.field === 'todoPanel')).toBe(false);
        const stateText = scroll._walk([]).find(c => c.className && c.className.includes('agent-process-state-text'));
        expect(stateText.textContent).toBe('Codex · 已完成');
        expect(scroll._walk([]).some(c => c.textContent === '步骤 1/20')).toBe(false);
    });
});

// ------------------------------------------------------- M2-S1..S5 / D1..D4
describe('M2 review fixes (M2-S1..S5, D1..D4) independent verification', () => {
    test('M2-S1: command/fileChange views clean + bound fields; outside workspace is explicit and never "工作区内"', () => {
        const events = [];
        const bridge = createApprovalBridge({
            broker: new ApprovalBroker({ makeId: () => 'a1' }),
            emitter: { emit: (type, payload) => events.push({ type, ...payload }) },
            appendRecord: () => {}, getRunId: () => 'run-1', getPermissionMode: () => 'standard',
            requestId: 'req-1', workspace: { id: 'ws', name: 'ws', path: WS }, itemCache: new Map()
        });
        const cmd = bridge.buildCommandView({ itemId: 'i'.repeat(300), command: 'x'.repeat(5000), cwd: 'C:\\Windows\\System32', reason: 'r'.repeat(400), threadId: 't'.repeat(300), turnId: 'u'.repeat(300) });
        expect(cmd.target.command.length).toBe(4000);
        expect(cmd.target.cwd.length).toBeLessThanOrEqual(1000);
        expect(cmd.target.cwdRelative).toBe('');
        expect(cmd.target.outsideWorkspace).toBe(true);
        expect(cmd.reason.length).toBe(300);
        const outside = path.join(path.dirname(WS), 'elsewhere', 'evil.txt');
        const fc = bridge.buildFileChangeView({ itemId: 'fc1' }, { changes: [{ path: outside, kind: { type: 'update' }, diff: '+x' }] });
        expect(fc.target.relativePath).toBe('');
        expect(fc.target.outsideWorkspace).toBe(true);
        const inside = bridge.buildCommandView({ itemId: 'c2', command: 'npm test', cwd: path.join(WS, 'sub') });
        expect(inside.target.cwdRelative).toBe('sub');
        expect(inside.target.outsideWorkspace).toBeUndefined();
    });

    test('M2-S2: every terminal path in run.js cancels pending approvals; guarded by non-empty requestId', () => {
        const runSource = fs.readFileSync(path.join(srcRoot, 'js/main/agent/external/run.js'), 'utf8');
        const finallyBlock = runSource.slice(runSource.indexOf('} finally {'));
        expect(finallyBlock).toContain('cancelRunApprovals(requestId)');
        expect(finallyBlock).toContain("typeof requestId === 'string' && requestId");
        // every call site is guarded
        for (const match of runSource.matchAll(/cancelRunApprovals\(requestId\)/g)) {
            const before = runSource.slice(Math.max(0, match.index - 120), match.index);
            expect(before).toContain("typeof requestId === 'string' && requestId");
        }
    });

    test('M2-S3: empty/non-string requestId never cancels all pending approvals; cancelRun no-op', async () => {
        const broker = new ApprovalBroker({ makeId: (() => { let i = 0; return () => 'b' + (++i); })() });
        const one = broker.open({ requestId: 'req-a', callId: 'c1' });
        const two = broker.open({ requestId: 'req-b', callId: 'c2' });
        expect(broker.cancelRun(undefined)).toBe(0);
        expect(broker.cancelRun('')).toBe(0);
        expect(broker.cancelRun(123)).toBe(0);
        expect(broker.pending.size).toBe(2);
        expect(broker.cancelRun('req-a')).toBe(1);
        await expect(one.promise).rejects.toMatchObject({ name: 'AbortError' });
        broker.resolve({ requestId: 'req-b', approvalId: two.approvalId, decision: 'allow_once' });
        expect(await two.promise).toBe('allow_once');
    });

    test('M2-S4: approvalBridge refuses approvals when the run is inactive; active run still opens a card', async () => {
        const events = [];
        const broker = new ApprovalBroker({ makeId: (() => { let i = 0; return () => 'a' + (++i); })() });
        const bridge = createApprovalBridge({
            broker, emitter: { emit: (type, payload) => events.push({ type, ...payload }) }, appendRecord: () => {},
            getRunId: () => 'run-1', getPermissionMode: () => 'standard', requestId: 'req-1',
            workspace: { id: 'ws', name: 'ws', path: WS }, itemCache: new Map(), isRunActive: () => false
        });
        expect(await bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c1', command: 'ls', cwd: WS }))
            .toEqual({ decision: 'decline' });
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
        expect(events.some(e => e.code === 'external_approval_inactive')).toBe(true);
        expect(broker.pending.size).toBe(0);
        const activeEvents = [];
        const broker2 = new ApprovalBroker({ makeId: () => 'x1' });
        const bridge2 = createApprovalBridge({
            broker: broker2, emitter: { emit: (type, payload) => activeEvents.push({ type, ...payload }) }, appendRecord: () => {},
            getRunId: () => 'run-1', getPermissionMode: () => 'standard', requestId: 'req-1',
            workspace: { id: 'ws', name: 'ws', path: WS }, itemCache: new Map(), isRunActive: () => true
        });
        const pending = bridge2.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c2', command: 'ls', cwd: WS });
        await new Promise(resolve => setTimeout(resolve, 0));
        const request = activeEvents.find(e => e.type === 'agent-approval-request');
        broker2.resolve({ requestId: 'req-1', approvalId: request.approvalId, decision: 'allow_once' });
        expect(await pending).toEqual({ decision: 'accept' });
    });

    test('M2-S5/D1: reasoning/userMessage/unknown items never emit agent-tool-result and never bump toolCallCount', () => {
        const events = [];
        const em = createEventMap({
            emitter: { emit: (type, payload) => events.push({ type, ...payload }), emitText: () => {} },
            getRunId: () => 'run-1', appendRecord: () => {}, workspace: { id: 'ws', name: 'ws', path: WS },
            emitNotice: (code, message, level) => events.push({ type: 'agent-notice', code, message, level })
        });
        em.handleNotification('item/completed', { item: { id: 'r1', type: 'reasoning', text: 'think' } });
        em.handleNotification('item/completed', { item: { id: 'u1', type: 'userMessage', text: 'hi' } });
        em.handleNotification('item/completed', { item: { id: 'x1', type: 'mysteryThing' } });
        em.handleNotification('item/started', { item: { id: 'y1', type: 'mysteryThing' } });
        expect(events.filter(e => e.type === 'agent-tool-result')).toHaveLength(0);
        expect(em.state.toolCallCount).toBe(0);
        expect(events.some(e => e.code === 'external_unknown_item')).toBe(true);
    });

    test('D2: unknown notification emits external_unknown_event notice; run.js handles it (static + eventMap fallthrough)', () => {
        const runSource = fs.readFileSync(path.join(srcRoot, 'js/main/agent/external/run.js'), 'utf8');
        expect(runSource).toContain("emitNotice('external_unknown_event'");
        const events = [];
        const em = createEventMap({
            emitter: { emit: (type, payload) => events.push({ type, ...payload }), emitText: () => {} },
            getRunId: () => 'run-1', appendRecord: () => {}, workspace: { id: 'ws', name: 'ws', path: WS }
        });
        expect(em.handleNotification('fake/unknownNotification', {})).toBe(false);
    });

    test('D3: usageAbsolute is the thread-absolute total; findPreviousUsageBaseline prefers it over the delta', () => {
        const events = [];
        const em = createEventMap({
            emitter: { emit: (type, payload) => events.push({ type, ...payload }), emitText: () => {} },
            getRunId: () => 'run-1', appendRecord: () => {}, workspace: { id: 'ws', name: 'ws', path: WS },
            usageBaseline: { inputTokens: 100, outputTokens: 40, totalTokens: 140 }
        });
        em.handleNotification('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 140, outputTokens: 50, totalTokens: 190 } } });
        expect(em.state.usageAbsolute).toEqual({ inputTokens: 140, outputTokens: 50, totalTokens: 190 });
        expect(em.state.usageTotal).toEqual({ prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 });
        const { findPreviousUsageBaseline } = require('../../src/js/main/agent/external/run');
        const store = {
            listRuns: () => [{ runId: 'run-1' }],
            getRunInfo: () => ({
                header: { backend: 'codex-cli', workspace: { id: 'ws-1' }, external: { threadId: 'thr-1' } },
                end: { usageTotal: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 }, usageAbsolute: { inputTokens: 140, outputTokens: 50, totalTokens: 190 } }
            })
        };
        expect(findPreviousUsageBaseline('chat-1', 'ws-1', store)).toEqual({ inputTokens: 140, outputTokens: 50, totalTokens: 190 });
    });

    test('D4: chat.js always renders "— tokens" when usage is missing', () => {
        const chatSource = fs.readFileSync(path.join(srcRoot, 'js/chat.js'), 'utf8');
        expect(chatSource).toContain('parts.push(`${tokens} tokens`)');
        expect(chatSource).not.toContain("if (tokens !== '—' || fullMsgObj.usage)");
    });
});

// ------------------------------------------------- AC-15 status row regression
describe('AC-15 regression: external status row labels', () => {
    test('applyProcessState external labels: completed / cancelled / error', () => {
        const { AgentUi } = setupAgentUi();
        const mk = () => ({ details: new FakeElement('details'), stateEl: new FakeElement('span'), stateIcon: new FakeElement('i'), stateText: new FakeElement('span') });
        const done = mk();
        AgentUi.applyProcessState(done, 'completed', true);
        expect(done.stateText.textContent).toBe('Codex · 已完成');
        const cancelled = mk();
        AgentUi.applyProcessState(cancelled, 'cancelled', true);
        expect(cancelled.stateText.textContent).toBe('Codex · 已停止');
        const error = mk();
        AgentUi.applyProcessState(error, 'error', true);
        expect(error.stateText.textContent).toBe('Codex · 失败');
        const interrupted = mk();
        AgentUi.applyProcessState(interrupted, 'interrupted', true);
        expect(interrupted.stateText.textContent).toBe('Codex · 已中断');
        // builtin keeps the original labels
        const builtin = mk();
        AgentUi.applyProcessState(builtin, 'completed', false);
        expect(builtin.stateText.textContent).toBe('已完成');
    });
});
