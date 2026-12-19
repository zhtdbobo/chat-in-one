// v2.2 M3: todo_write tool, todo events/summary, approval polish (reason /
// commandActions / deny feedback), and renderer todo state.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { prepareTodoWrite, createTodoWriteTool, MAX_ITEMS, MAX_TEXT_CHARS } = require('../../src/js/main/agent/tools/plan');
const { createToolRegistry } = require('../../src/js/main/agent/tools/registry');
const permissions = require('../../src/js/main/agent/permissions');
const { createCommandActions } = require('../../src/js/main/agent/tools/shell');
const { ApprovalBroker, VALID_DECISIONS } = require('../../src/js/main/agent/approvals');
const { createAgentEmitter } = require('../../src/js/main/agent/events');

const srcRoot = path.join(__dirname, '../../src');

// ---------------------------------------------------------------- tool schema
describe('M3 todo_write: schema and validation', () => {
    test('schema: 1–12 items, ≤200 chars, 3 statuses, explanation ≤500, permission auto / not mutating', () => {
        const tool = createTodoWriteTool();
        expect(tool.name).toBe('todo_write');
        expect(tool.permission).toBe('auto');
        expect(tool.mutating).toBe(false);
        expect(tool.parameters.properties.items.minItems).toBe(1);
        expect(tool.parameters.properties.items.maxItems).toBe(12);
        expect(tool.parameters.properties.items.items.properties.status.enum).toEqual(['pending', 'in_progress', 'completed']);
        expect(tool.parameters.properties.items.items.properties.text.maxLength).toBe(200);
        expect(tool.parameters.properties.explanation.maxLength).toBe(500);
        expect(tool.parameters.required).toEqual(['items']);
    });

    test('valid list normalizes ids t1..tN and keeps the snapshot', () => {
        const prepared = prepareTodoWrite({ items: [
            { text: ' 读 README ', status: 'completed' },
            { text: '改代码', status: 'in_progress' }
        ], explanation: ' 先读后改 ' });
        expect(prepared.ok).toBe(true);
        expect(prepared.args.items).toEqual([
            { id: 't1', text: '读 README', status: 'completed' },
            { id: 't2', text: '改代码', status: 'in_progress' }
        ]);
        expect(prepared.args.explanation).toBe('先读后改');
    });

    test('13 items / empty items / >200 chars / >500 explanation / bad status are rejected', () => {
        const thirteen = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ text: 'x' + i, status: 'pending' }));
        expect(prepareTodoWrite({ items: thirteen })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [] })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: 'x'.repeat(MAX_TEXT_CHARS + 1), status: 'pending' }] })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: 'a', status: 'pending' }], explanation: 'e'.repeat(501) })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: 'a', status: 'done' }] })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({ items: [{ text: '   ', status: 'pending' }] })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareTodoWrite({})).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    });

    test('two in_progress items are rejected; duplicate ids are rejected', () => {
        const two = prepareTodoWrite({ items: [
            { text: 'a', status: 'in_progress' }, { text: 'b', status: 'in_progress' }
        ] });
        expect(two).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(two.error.message).toContain('in_progress');
        const dup = prepareTodoWrite({ items: [
            { id: 'x', text: 'a', status: 'pending' }, { id: 'x', text: 'b', status: 'pending' }
        ] });
        expect(dup).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    });

    test('todo_write is registered as a builtin and allowed in readonly (display-only)', () => {
        const registry = createToolRegistry();
        expect(registry.lookup('todo_write')).toBeTruthy();
        expect(permissions.permissionForTool(registry.lookup('todo_write'))).toBe('auto');
        expect(permissions.isReadonlyAllowedTool('todo_write')).toBe(true);
        expect(permissions.evaluatePermissionMode('readonly', { requiresApproval: false }, registry.lookup('todo_write'))).toBeNull();
        expect(permissions.isMutatingTool(registry.lookup('todo_write'))).toBe(false);
    });
});

// ------------------------------------------------------------- approval polish
describe('M3 approvals: deny feedback ≤500 and no new decision type', () => {
    test('VALID_DECISIONS stays allow_once/deny; feedback is stored and previewed', async () => {
        expect([...VALID_DECISIONS].sort()).toEqual(['allow_once', 'deny']);
        const events = [];
        const broker = new ApprovalBroker({ makeId: () => 'a1' });
        const opened = broker.open({
            requestId: 'req-1', callId: 'c1', tool: 'write_file',
            emit: (channel, data) => events.push({ channel, data })
        });
        const result = broker.resolve({ requestId: 'req-1', approvalId: 'a1', decision: 'deny', feedback: '  路径不对  ' });
        expect(result).toEqual({ ok: true });
        expect(opened.getFeedback()).toBe('路径不对');
        expect(await opened.promise).toBe('deny');
        const resolved = events.find(e => e.channel === 'agent-approval-resolved').data;
        expect(resolved.decision).toBe('deny');
        expect(resolved.feedbackPreview).toBe('路径不对');
    });

    test('feedback >500 chars or non-string → invalid_feedback, approval stays pending', () => {
        const broker = new ApprovalBroker({ makeId: () => 'a2' });
        const opened = broker.open({ requestId: 'req-1', callId: 'c1' });
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'a2', decision: 'deny', feedback: 'x'.repeat(501) }))
            .toMatchObject({ ok: false, code: 'invalid_feedback' });
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'a2', decision: 'deny', feedback: 123 }))
            .toMatchObject({ ok: false, code: 'invalid_feedback' });
        expect(broker.pending.has('a2')).toBe(true);
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'a2', decision: 'allow_once' })).toEqual({ ok: true });
        expect(opened.getFeedback()).toBe('');
    });

    test('feedbackPreview is bounded for long feedback', async () => {
        const events = [];
        const broker = new ApprovalBroker({ makeId: () => 'a3' });
        const opened = broker.open({ requestId: 'req-1', callId: 'c1', emit: (channel, data) => events.push({ channel, data }) });
        broker.resolve({ requestId: 'req-1', approvalId: 'a3', decision: 'deny', feedback: 'f'.repeat(500) });
        await opened.promise;
        const resolved = events.find(e => e.channel === 'agent-approval-resolved').data;
        expect(resolved.feedbackPreview.length).toBeLessThanOrEqual(201);
    });
});

describe('M3 commandActions classifier (display only)', () => {
    test('recognises test / build / read / search / list / network / write', () => {
        expect(createCommandActions('npm test')).toEqual([{ type: 'test', label: '运行测试' }]);
        expect(createCommandActions('npm run build')).toEqual([{ type: 'build', label: '执行构建' }]);
        expect(createCommandActions('cat README.md')).toEqual([{ type: 'read', label: '读取文件' }]);
        expect(createCommandActions('grep -r TODO src')).toEqual([{ type: 'search', label: '搜索' }]);
        expect(createCommandActions('ls -la')).toEqual([{ type: 'list', label: '列出目录' }]);
        expect(createCommandActions('curl https://example.com')).toEqual([{ type: 'network', label: '网络请求' }]);
        expect(createCommandActions('echo hi > out.txt')).toEqual([{ type: 'write', label: '写入文件' }]);
    });

    // D5: fd duplication (2>&1) must not suppress the file-redirect write action.
    test('2>&1 does not suppress the write action; fd duplication alone is not a write', () => {
        expect(createCommandActions('echo hi > out.txt 2>&1')).toEqual([{ type: 'write', label: '写入文件' }]);
        expect(createCommandActions('npm test > log.txt 2>&1').map(a => a.type)).toEqual(['write', 'test']);
        expect(createCommandActions('npm run build > build.log 2>&1').map(a => a.type)).toEqual(['write', 'build']);
        expect(createCommandActions('echo hi 2>&1')).toEqual([]);
        expect(createCommandActions('npm test 2>&1').map(a => a.type)).toEqual(['test']);
        expect(createCommandActions('cmd >> out.txt 1>&2').map(a => a.type)).toEqual(['write']);
    });

    test('unrecognised command returns [] (no fake summary); compound commands list each action', () => {
        expect(createCommandActions('my-weird-tool --flag')).toEqual([]);
        expect(createCommandActions('')).toEqual([]);
        const actions = createCommandActions('cd src && npm test && curl https://x.invalid');
        expect(actions.map(a => a.type)).toEqual(['test', 'network']);
    });
});

// ------------------------------------------------------- events / model purpose
describe('M3 loop helpers: purpose stripping and schema purpose field', () => {
    const loop = require('../../src/js/main/agent/loop');

    test('the request schema exposes a purpose field that is stripped before validation', () => {
        const schemas = loop.__test.addPurposeFieldToToolSchemas([
            { type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } }
        ], new Set(['read_file']));
        expect(schemas[0].function.parameters.properties.purpose).toMatchObject({ type: 'string' });
        // Tools outside the eligible (approval-capable) set keep their schema.
        const unchanged = loop.__test.addPurposeFieldToToolSchemas([
            { type: 'function', function: { name: 'grep', parameters: { type: 'object', properties: {} } } }
        ], new Set(['read_file']));
        expect(unchanged[0].function.parameters.properties).not.toHaveProperty('purpose');
        const args = { path: 'a.txt', purpose: '  看看配置  ' };
        expect(loop.__test.takeToolPurpose(args)).toBe('看看配置');
        expect(args).toEqual({ path: 'a.txt' });
    });

    test('non-string purpose is dropped and long purpose is clipped to 120 chars', () => {
        expect(loop.__test.takeToolPurpose({ purpose: 123 })).toBe('');
        expect(loop.__test.takeToolPurpose({ purpose: 'p'.repeat(500) })).toHaveLength(120);
    });

    test('AGENT_GUIDANCE mentions the todo guidance sentence', () => {
        const context = require('../../src/js/main/agent/context');
        expect(context.AGENT_GUIDANCE).toContain('todo');
        expect(context.AGENT_GUIDANCE).toContain('不是审批或控制流');
    });
});

// -------------------------------------------------------------- renderer state
function setupRenderer() {
    const settings = { providers: [{ id: 'p1', endpoint: 'https://test.invalid/v1', apiKey: '__MASKED__', models: 'm', visibleModels: 'm' }], mcpServers: [] };
    const context = vm.createContext({
        state: { settings, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false,
            agentWorkspaces: [], collapsedWorkspaces: new Set() },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: { sendMessageStream: jest.fn(), saveChats: jest.fn().mockResolvedValue(true) } },
        messageInput: { value: '', style: {}, focus: () => {} },
        sendBtn: { style: {} }, stopBtn: { style: {} }, messagesList: { appendChild: () => {}, innerHTML: '', querySelectorAll: () => [] },
        messageContainer: { appendChild: () => {}, classList: { toggle: () => {}, add: () => {}, remove: () => {} } },
        welcomeScreen: { style: {} }, currentChatTitle: {}, alert: () => {}, requestAnimationFrame: () => {},
        console, TextDecoder, Uint8Array, atob: data => Buffer.from(data, 'base64').toString('binary'),
        setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {},
        getAllCompanions: () => [], generateId: (() => { let id = 0; return () => 'r' + ++id; })(),
        detectModelCapabilities: () => ({ vision: false }), showNotification: jest.fn()
    });
    for (const file of ['modelParameters.js', 'longText.js', 'messageFormatConverter.js', 'agent.js', 'requests.js', 'chat.js', 'export.js']) {
        vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', file), 'utf8'), context, { filename: file });
    }
    context.renderMessageItem = jest.fn(() => ({ querySelector: () => ({ innerHTML: '' }), closest: () => null, replaceWith: jest.fn() }));
    context.renderMarkdownSafe = text => text;
    context.scrollToBottom = jest.fn(); context.renderMessages = jest.fn(); context.renderChatList = jest.fn();
    context.updateActiveRequestStatus = () => {};
    context.scrollRequestToBottom = () => {};
    return { c: context, Agent: vm.runInContext('Agent', context) };
}

describe('M3 renderer: agent-todo state and summary', () => {
    test('agent-todo sets agent.todos and buildSummary keeps the last snapshot under 2KB', () => {
        const { c, Agent } = setupRenderer();
        const request = { requestId: 'req-1', chatId: 'c1', agentState: Agent.createRequestState({ chatId: 'c1', requestId: 'req-1' }) };
        c.state.activeRequests = { 'req-1': request };
        Agent.handleEvent({ type: 'agent-todo', chatId: 'c1', requestId: 'req-1', step: 2,
            items: [{ id: 't1', text: '读 README', status: 'completed' }, { id: 't2', text: '改代码', status: 'in_progress' }], explanation: '先读' });
        expect(request.agentState.todos.explanation).toBe('先读');
        expect(request.agentState.todos.items).toHaveLength(2);
        expect(request.agentState.todos.items[0]).toMatchObject({ id: 't1', text: '读 README', status: 'completed' });
        const summary = Agent.buildSummary(request, { agentRunId: 'run-1' });
        expect(summary.todos.items.map(item => item.status)).toEqual(['completed', 'in_progress']);
        expect(summary.todos.explanation).toBe('先读');
        // A later snapshot replaces the earlier one.
        Agent.handleEvent({ type: 'agent-todo', chatId: 'c1', requestId: 'req-1', step: 3,
            items: [{ id: 't1', text: '读 README', status: 'completed' }, { id: 't2', text: '改代码', status: 'completed' }] });
        expect(Agent.buildSummary(request, { agentRunId: 'run-1' }).todos.items.every(i => i.status === 'completed')).toBe(true);
        expect(Agent.buildSummary(request, { agentRunId: 'run-1' }).todos.explanation).toBeUndefined();
    });

    test('agent-todo tolerates malformed items and empty lists (clears todos)', () => {
        const { c, Agent } = setupRenderer();
        const request = { requestId: 'req-2', chatId: 'c1', agentState: Agent.createRequestState({ chatId: 'c1', requestId: 'req-2' }) };
        c.state.activeRequests = { 'req-2': request };
        Agent.handleEvent({ type: 'agent-todo', chatId: 'c1', requestId: 'req-2', items: [{ text: 'ok', status: 'bogus' }, { status: 'pending' }, null] });
        expect(request.agentState.todos.items).toEqual([{ id: '', text: 'ok', status: 'pending' }]);
        Agent.handleEvent({ type: 'agent-todo', chatId: 'c1', requestId: 'req-2', items: [] });
        expect(request.agentState.todos).toBeNull();
    });

    test('agent-approval-request carries reason/commandActions onto the call; resolved carries feedbackPreview', () => {
        const { c, Agent } = setupRenderer();
        const request = { requestId: 'req-3', chatId: 'c1', agentState: Agent.createRequestState({ chatId: 'c1', requestId: 'req-3' }) };
        c.state.activeRequests = { 'req-3': request };
        Agent.handleEvent({ type: 'agent-tool-call', chatId: 'c1', requestId: 'req-3', callId: 'call-1', tool: 'run_command', args: {}, target: {}, status: 'pending' });
        Agent.handleEvent({ type: 'agent-approval-request', chatId: 'c1', requestId: 'req-3', approvalId: 'ap-1', callId: 'call-1', tool: 'run_command',
            risk: 'command', reason: '运行测试', commandActions: [{ type: 'test', label: '运行测试' }] });
        const call = request.agentState.toolCalls['call-1'];
        expect(call.reason).toBe('运行测试');
        expect(call.commandActions).toEqual([{ type: 'test', label: '运行测试' }]);
        Agent.handleEvent({ type: 'agent-approval-resolved', chatId: 'c1', requestId: 'req-3', approvalId: 'ap-1', callId: 'call-1', decision: 'deny', feedbackPreview: '路径不对' });
        expect(call.feedbackPreview).toBe('路径不对');
        expect(call.status).toBe('denied');
    });

    test('boundSummary keeps message.agent.todos under 2KB', () => {
        const { Agent } = setupRenderer();
        const long = Agent.boundTodoSummary({ items: Array.from({ length: 12 }, (_, i) => ({ id: 't' + i, text: 'x'.repeat(200), status: 'pending' })), explanation: 'e'.repeat(500) });
        expect(Buffer.byteLength(JSON.stringify(long), 'utf8')).toBeLessThanOrEqual(2048);
        expect(Agent.boundTodoSummary(null)).toBeNull();
    });
});

// --------------------------------------------------------------- agentUi (DOM)
// Minimal fake element so the real agentUi.js can be loaded in a VM and the
// todo panel / approval item DOM can be inspected without jsdom.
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
    }
    get textContent() { return this._textContent; }
    set textContent(value) { this._textContent = String(value == null ? '' : value); this.children.length = 0; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...nodes) { for (const node of nodes) this.appendChild(node); }
    insertBefore(child, ref) { child.parentNode = this; const index = this.children.indexOf(ref); if (index < 0) this.children.push(child); else this.children.splice(index, 0, child); return child; }
    replaceWith(next) { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children[i] = next; next.parentNode = this.parentNode; }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
    get firstChild() { return this.children[0] || null; }
    get isConnected() { return !!this.parentNode; }
    addEventListener() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains() { return false; }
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
        window: {},
        navigator: {},
        renderMarkdownSafe: text => text,
        Agent: {}, showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    for (const file of ['agentUi.js']) {
        vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', file), 'utf8'), context, { filename: file });
    }
    return { c: context, AgentUi: vm.runInContext('AgentUi', context) };
}

describe('M3 agentUi: todo panel', () => {
    test('createTodoPanel renders pending/in_progress/completed with strikethrough for completed', () => {
        const { AgentUi } = setupAgentUi();
        const panel = AgentUi.createTodoPanel({ items: [
            { id: 't1', text: '读 README', status: 'completed' },
            { id: 't2', text: '改代码', status: 'in_progress' },
            { id: 't3', text: '跑测试', status: 'pending' }
        ], explanation: '先读后改' });
        expect(panel.tagName).toBe('DETAILS');
        expect(panel.dataset.field).toBe('todoPanel');
        expect(panel.open).toBe(true);
        const list = panel.children.find(c => c.className.includes('agent-todo-list'));
        expect(list.children.map(li => li.dataset.status)).toEqual(['completed', 'in_progress', 'pending']);
        const completedText = list.children[0].children[1];
        expect(completedText.tagName).toBe('S');
        expect(completedText.style.textDecoration).toBe('line-through');
        const explanation = panel.children.find(c => c.dataset.field === 'todoExplanation');
        expect(explanation.textContent).toBe('先读后改');
    });

    test('more than 8 items defaults to collapsed with "共 N 项，展开"; no items → null', () => {
        const { AgentUi } = setupAgentUi();
        const items = Array.from({ length: 9 }, (_, i) => ({ id: 't' + i, text: 'item ' + i, status: 'pending' }));
        const panel = AgentUi.createTodoPanel({ items });
        expect(panel.open).toBe(false);
        expect(panel.dataset.count).toBe('9');
        const head = panel.children[0];
        expect(head.children[1].textContent).toContain('共 9 项，展开');
        expect(AgentUi.createTodoPanel({ items: [] })).toBeNull();
        expect(AgentUi.createTodoPanel(null)).toBeNull();
    });

    test('updateToolCard skips todo_write (no ordinary tool card)', () => {
        const { AgentUi } = setupAgentUi();
        expect(AgentUi.updateToolCard({}, { tool: 'todo_write' })).toBeUndefined();
    });
});

describe('M3 agentUi: approval card fields', () => {
    test('reason, commandActions, feedback textarea and "每次都会单独询问" note are rendered', () => {
        const { AgentUi } = setupAgentUi();
        const entry = AgentUi.createApprovalItem(
            { requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } },
            { approvalId: 'ap-1', callId: 'c1', tool: 'run_command', source: 'builtin', risk: 'command',
              target: { command: 'npm test', cwd: 'C:\\ws', cwdRelative: '.', operation: 'command' },
              reason: '运行测试确认修复', commandActions: [{ type: 'test', label: '运行测试' }] },
            2
        );
        const el = entry.element;
        const reason = el.children.find(c => c.dataset && c.dataset.field === 'reason');
        expect(reason.textContent).toBe('为什么需要这一步：运行测试确认修复');
        const commandDd = el.children.find(c => c.className && c.className.includes('agent-approval-fields'))
            .children.find(row => row.children[0] && row.children[0].textContent === '完整命令');
        expect(commandDd).toBeTruthy();
        const actions = el.children.find(c => c.className && c.className.includes('agent-approval-fields'))
            .children.find(c => c.dataset && c.dataset.field === 'commandActions');
        expect(actions.children[1].textContent).toBe('运行测试');
        const consent = el.children.find(c => c.className && c.className.includes('agent-approval-consent-note'));
        expect(consent.textContent).toContain('每次都会单独询问');
        expect(consent.textContent).toContain('不会记住为会话或永久授权');
        expect(entry.feedbackInput).toBeTruthy();
        expect(entry.feedbackInput.maxLength).toBe(500);
        expect(entry.feedbackInput.dataset.field).toBe('feedback');
    });

    test('inferred purpose is shown with the inference marker when the model gave no reason', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.collectApprovalView({ requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } },
            { approvalId: 'ap-2', tool: 'run_command', risk: 'command', target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' } });
        expect(view.reason).toContain('根据工具与目标推断');
    });

    test('outside-workspace cwd and file path are explicitly labelled (never "工作区内")', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.collectApprovalView({ requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } },
            { approvalId: 'ap-3', tool: 'codex:command', source: 'external', risk: 'command',
              target: { command: 'x', cwd: 'C:\\Windows\\System32', cwdRelative: '', outsideWorkspace: true } });
        expect(view.cwdOutside).toBe(true);
        expect(view.cwdRelative).toBe('');
        const entry = AgentUi.createApprovalItem({ requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } },
            { approvalId: 'ap-4', tool: 'codex:command', source: 'external', risk: 'command',
              target: { command: 'x', cwd: 'C:\\Windows\\System32', cwdRelative: '', outsideWorkspace: true }, external: { itemId: 'i1' } }, 1);
        const fields = entry.element.children.find(c => c.className && c.className.includes('agent-approval-fields'));
        const cwdRow = fields.children.find(row => row.children[0] && row.children[0].textContent === '工作目录');
        expect(cwdRow.children[1].textContent).toContain('工作区外');
        expect(cwdRow.children[1].textContent).not.toContain('工作区内');
        const fileView = AgentUi.collectApprovalView({ requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } },
            { approvalId: 'ap-5', tool: 'codex:fileChange', source: 'external', risk: 'write',
              target: { absolutePath: 'C:\\Windows\\evil.txt', relativePath: '', outsideWorkspace: true, operation: 'edit' } });
        expect(fileView.pathOutsideWorkspace).toBe(true);
        // M3-S2: the impact sentence must also say 工作区外, never 工作区内.
        expect(fileView.impact).toContain('工作区外');
        expect(fileView.impact).not.toContain('工作区内');
        expect(fileView.impact).toContain('C:\\Windows\\evil.txt');
        // Inside path keeps the original "工作区内" wording.
        const insideView = AgentUi.collectApprovalView({ requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } },
            { approvalId: 'ap-6', tool: 'write_file', risk: 'write',
              target: { absolutePath: 'C:\\ws\\a.txt', relativePath: 'a.txt', operation: 'create' },
              args: { path: 'a.txt', content: 'hello' } });
        expect(insideView.impact).toContain('工作区内');
        expect(insideView.impact).not.toContain('工作区外');
    });

    test('external approval shows the engine badge and the sandbox-difference note; builtin does not', () => {
        const { AgentUi } = setupAgentUi();
        const external = AgentUi.createApprovalItem({ requestId: 'r' }, {}, {
            approvalId: 'ap-e', tool: 'codex:command', source: 'external', risk: 'command',
            target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' }, external: { itemId: 'i1' }
        }, 1).element;
        expect(external.children.some(c => c.dataset && c.dataset.field === 'engineBadge' && c.textContent === 'Codex')).toBe(true);
        const note = external.children.find(c => c.dataset && c.dataset.field === 'externalNote');
        expect(note.textContent).toContain('沙箱策略与自带 Agent 不同');
        const builtin = AgentUi.createApprovalItem({ requestId: 'r' }, {}, {
            approvalId: 'ap-b', tool: 'run_command', risk: 'command',
            target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' }
        }, 1).element;
        expect(builtin.children.some(c => c.dataset && c.dataset.field === 'externalNote')).toBe(false);
    });

    test('submitApproval sends feedback only for deny and shows the retry-not-rejected copy on failure', async () => {
        const { c, AgentUi } = setupAgentUi();
        const calls = [];
        c.window = { api: { respondAgentApproval: async payload => { calls.push(payload); return { ok: false, code: 'error', error: '网络错误' }; } } };
        AgentUi._approvalItems = new Map();
        const entry = AgentUi.createApprovalItem({ requestId: 'req-1' }, {}, {
            approvalId: 'ap-x', tool: 'run_command', risk: 'command', target: { command: 'ls', cwd: 'C:\\ws', cwdRelative: '.' }
        }, 1);
        entry.approvalId = 'ap-x'; entry.requestId = 'req-1';
        entry.feedbackInput.value = '不要这样做';
        AgentUi._approvalItems.set('ap-x', entry);
        await AgentUi.submitApproval('ap-x', 'deny', entry.denyBtn);
        expect(calls[0]).toMatchObject({ requestId: 'req-1', approvalId: 'ap-x', decision: 'deny', feedback: '不要这样做' });
        expect(entry.errorEl.textContent).toContain('提交失败不代表已拒绝');
        expect(entry.errorEl.textContent).toContain('可重试或停止运行');
        expect(entry.denyBtn.disabled).toBe(false);
        await AgentUi.submitApproval('ap-x', 'allow_once', entry.allowBtn);
        expect(calls[1]).not.toHaveProperty('feedback');
    });

    // v2.2 sandbox minimal hardening: command approval card shows timeout_ms
    // and the heuristic risk line; no risk line when the command is normal.
    test('command approval card renders timeout and the heuristic risk tags', () => {
        const { AgentUi } = setupAgentUi();
        const entry = AgentUi.createApprovalItem({ requestId: 'r' }, { workspace: { path: 'C:\\ws' } }, {
            approvalId: 'ap-s', tool: 'run_command', risk: 'command',
            target: { command: 'rm -rf dist', cwd: 'C:\\ws', cwdRelative: '.', operation: 'command' },
            args: { command: 'rm -rf dist', cwd: '.', timeout_ms: 60000, riskTags: ['recursive_delete'], riskLevel: 'attention' },
            impact: '将在工作区内执行上述命令。命令可能修改工作区文件，或在本机产生其他影响；命令以当前用户权限运行，可访问工作区外的文件与网络。风险提示（启发式，未拦截）：recursive_delete'
        }, 1);
        const el = entry.element;
        const fields = el.children.find(c => c.className && c.className.includes('agent-approval-fields'));
        const timeoutRow = fields.children.find(row => row.children[0] && row.children[0].textContent === '超时');
        expect(timeoutRow.children[1].textContent).toBe('60000 ms');
        const risk = el.children.find(c => c.dataset && c.dataset.field === 'riskTags');
        expect(risk.textContent).toContain('风险提示（启发式，未拦截）：recursive_delete');
        expect(risk.dataset.level).toBe('attention');
        const impact = el.children.find(c => c.className && c.className.includes('agent-approval-impact'));
        const impactText = [impact.textContent, ...impact.children.map(c => c.textContent || ''),
            ...impact.children.flatMap(c => (c.children || []).map(g => g.textContent || ''))].join(' ');
        expect(impactText).toContain('将在沙箱中执行上述命令');

        const safe = AgentUi.createApprovalItem({ requestId: 'r' }, { workspace: { path: 'C:\\ws' } }, {
            approvalId: 'ap-safe', tool: 'run_command', risk: 'command',
            target: { command: 'echo hi', cwd: 'C:\\ws', cwdRelative: '.', operation: 'command' },
            args: { command: 'echo hi', cwd: '.', timeout_ms: 60000, riskTags: [], riskLevel: 'normal' },
            impact: '将在工作区内执行上述命令。命令可能修改工作区文件，或在本机产生其他影响；命令以当前用户权限运行，可访问工作区外的文件与网络。'
        }, 2).element;
        expect(safe.children.some(c => c.dataset && c.dataset.field === 'riskTags')).toBe(false);
    });
});
