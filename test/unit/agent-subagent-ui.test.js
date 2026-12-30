// v2.4 C renderer: subagent cards (9 states), parent status line, history
// restore, collapse-all, bounded message.agent.subagents, settings fields.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const srcRoot = path.join(__dirname, '../../src');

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
    get firstChild() { return this.children[0] || null; }
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
    set textContent(value) { this._text = String(value == null ? '' : value); this.children.length = 0; }
    set innerHTML(value) { this._text = String(value == null ? '' : value); this.children.length = 0; }
    get innerHTML() { return this._text; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    insertBefore(child, ref) { child.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); return child; }
    replaceWith(next) { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children[i] = next; next.parentNode = this.parentNode; }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
    get isConnected() { return !!this.parentNode; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
        const classes = String(selector || '').split(',').map(part => {
            const trimmed = part.trim();
            const dot = trimmed.lastIndexOf('.');
            return dot >= 0 ? trimmed.slice(dot + 1) : trimmed;
        });
        const found = [];
        const visit = node => {
            for (const child of node.children || []) {
                const list = String(child.className || '').split(/\s+/);
                if (classes.some(name => list.includes(name))) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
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

function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) walk(child, out);
    return out;
}
function byClass(root, className) {
    return walk(root).find(node => String(node.className || '').split(/\s+/).includes(className));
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
        body: new FakeElement('body'),
        execCommand: () => false
    };
    const context = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: {}, chats: [], agentWorkspaces: [] },
        window: {}, navigator: {},
        renderMarkdownSafe: text => text,
        Agent: {}, showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8'), context, { filename: 'agentUi.js' });
    return { c: context, AgentUi: vm.runInContext('AgentUi', context) };
}

// Renderer-side agent.js state machine in a VM (no DOM dependency).
function setupRendererAgent() {
    const context = vm.createContext({
        state: { settings: {}, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false, agentWorkspaces: [] },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: {} },
        console, TextEncoder, Uint8Array,
        setTimeout: () => 1, clearTimeout: () => {},
        showNotification: () => {},
        scrollRequestToBottom: () => {},
        updateActiveRequestStatus: () => {}
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agent.js'), 'utf8'), context, { filename: 'agent.js' });
    return { c: context, Agent: vm.runInContext('Agent', context) };
}

const baseSub = overrides => ({
    subagentId: 'sa-1', name: 'reviewer', depth: 1, task: '审查 src/js/agent.js 的错误处理',
    permissionMode: 'standard', permissionTightened: false, parentPermissionMode: 'standard',
    maxSteps: 12, workspace: { name: '默认工作区' }, runId: 'child-run-1',
    status: 'running', step: 3, lastToolTitle: 'read_file', durationMs: 4200,
    usage: { total_tokens: 1234 }, outputPreview: '完成', output: '完成', truncated: false, diagnostic: '',
    ...overrides
});

describe('v2.4 C subagent card DOM', () => {
    test('createSubagentCard builds the spec DOM (classes, data attributes, textContent only)', () => {
        const { AgentUi } = setupAgentUi();
        const card = AgentUi.createSubagentCard(baseSub());
        const el = card.element;
        expect(el.tagName).toBe('DETAILS');
        expect(el.className).toBe('agent-subagent-card');
        expect(el.open).toBe(false);
        expect(el.dataset.subagentId).toBe('sa-1');
        expect(el.dataset.subagentName).toBe('reviewer');
        expect(el.dataset.depth).toBe('1');
        expect(el.dataset.childRunId).toBe('child-run-1');
        expect(el.dataset.status).toBe('running');
        expect(el.dataset.history).toBe('false');
        expect(el.dataset.permissionMode).toBe('standard');
        expect(el.dataset.permissionTightened).toBe('false');
        // summary children
        expect(card.summary.className).toBe('agent-subagent-head');
        expect(card.kind.textContent).toBe('子 Agent');
        expect(card.nameEl.textContent).toBe('reviewer');
        expect(card.depthEl.textContent).toBe('第 1 层');
        expect(card.taskEl.textContent).toBe('审查 src/js/agent.js 的错误处理');
        expect(card.statusEl.dataset.status).toBe('running');
        expect(card.statusText.textContent).toBe('运行中');
        expect(card.statusIcon.className).toContain('ph-spinner');
        expect(card.statusIcon.className).toContain('agent-spin');
        expect(card.durationEl.textContent).toBe('4.2s');
        expect(card.tokensEl.textContent).toBe('1,234 tokens');
        // body
        expect(card.progress.hidden).toBe(false);
        expect(card.stepEl.textContent).toBe('第 3/12 步');
        expect(card.lastToolEl.textContent).toBe('最近工具：read_file');
        expect(card.taskFullText.textContent).toBe('审查 src/js/agent.js 的错误处理');
        expect(card.permBadge.textContent).toBe('标准');
        expect(card.permBadge.dataset.permissionMode).toBe('standard');
        expect(card.permBadge.hidden).toBe(false);
        expect(card.tightenedBadge.hidden).toBe(true);
        expect(card.workspaceEl.textContent).toBe('工作区：默认工作区');
        expect(card.openBtn.tagName).toBe('BUTTON');
        expect(card.openBtn.type).toBe('button');
        expect(card.openBtn.disabled).toBe(false);
        expect(card.openBtn.getAttribute('aria-label')).toBe('查看子 Agent「reviewer」的完整记录');
        expect(card.recordHost.hidden).toBe(true);
        expect(card.summary.getAttribute('aria-label')).toContain('子 Agent reviewer：运行中');
        expect(card.summary.getAttribute('aria-label')).toContain('第 3/12 步');
        // no untrusted innerHTML
        expect(el.innerHTML).toBe('');
        expect(card.taskEl.textContent).toBe('审查 src/js/agent.js 的错误处理');
    });

    test('all 9 statuses map to the right label/icon and data-status; failed is an error alias; unknown -> error + raw', () => {
        const { AgentUi } = setupAgentUi();
        const expected = {
            pending: ['等待启动', 'ph-clock'],
            running: ['运行中', 'ph-spinner'],
            awaiting_approval: ['等待审批', 'ph-hand'],
            completed: ['已完成', 'ph-check-circle'],
            error: ['执行出错', 'ph-x-circle'],
            cancelled: ['已停止', 'ph-stop-circle'],
            interrupted: ['已中断', 'ph-warning'],
            max_steps: ['已达步数上限', 'ph-warning'],
            budget_exceeded: ['超出预算', 'ph-warning']
        };
        for (const [status, [label, icon]] of Object.entries(expected)) {
            const card = AgentUi.createSubagentCard(baseSub({ status }));
            expect(card.element.dataset.status).toBe(status);
            expect(card.statusText.textContent).toBe(label);
            expect(card.statusIcon.className).toContain(icon);
        }
        const failed = AgentUi.createSubagentCard(baseSub({ status: 'failed' }));
        expect(failed.element.dataset.status).toBe('error');
        expect(failed.element.dataset.rawStatus).toBe('failed');
        const unknown = AgentUi.createSubagentCard(baseSub({ status: 'bogus' }));
        expect(unknown.element.dataset.status).toBe('error');
        expect(unknown.element.dataset.rawStatus).toBe('bogus');
        const stopOnly = AgentUi.createSubagentCard(baseSub({ status: undefined, stopReason: 'max_steps' }));
        expect(stopOnly.element.dataset.status).toBe('max_steps');
        expect(stopOnly.element.dataset.stopReason).toBe('max_steps');
    });

    test('permission badges: readonly/standard, tightened + full-auto parent note; full-auto raw is shown as standard (fail-closed)', () => {
        const { AgentUi } = setupAgentUi();
        const ro = AgentUi.createSubagentCard(baseSub({ permissionMode: 'readonly' }));
        expect(ro.permBadge.textContent).toBe('只读');
        expect(ro.permBadge.dataset.permissionMode).toBe('readonly');
        const tightened = AgentUi.createSubagentCard(baseSub({
            status: 'completed', permissionMode: 'standard', permissionTightened: true, parentPermissionMode: 'full-auto'
        }));
        expect(tightened.tightenedBadge.hidden).toBe(false);
        expect(tightened.tightenNote.hidden).toBe(false);
        expect(tightened.tightenNote.textContent).toContain('父任务为全自动，子 Agent 已收紧为标准');
        expect(tightened.summary.getAttribute('aria-label')).toContain('已完成');
        const dirty = AgentUi.createSubagentCard(baseSub({ permissionMode: 'full-auto', permissionTightened: true }));
        expect(dirty.permBadge.textContent).toBe('标准');
        expect(dirty.permBadge.dataset.permissionMode).toBe('standard');
        expect(dirty.element.dataset.rawPermission).toBe('full-auto');
        const missing = AgentUi.createSubagentCard(baseSub({ permissionMode: '' }));
        expect(missing.permBadge.hidden).toBe(true);
    });

    test('live update: keeps open state, updates status/step/tool/tokens; history hides progress and spin', () => {
        const { AgentUi } = setupAgentUi();
        const card = AgentUi.createSubagentCard(baseSub({ status: 'pending', step: 0, lastToolTitle: '' }));
        expect(card.progress.hidden).toBe(true);
        card.element.open = true;
        AgentUi.updateSubagentCard(card, baseSub({ status: 'awaiting_approval', step: 4, lastToolTitle: 'write_file', usage: { total_tokens: 2000 } }));
        expect(card.element.open).toBe(true);
        expect(card.element.dataset.status).toBe('awaiting_approval');
        expect(card.statusText.textContent).toBe('等待审批');
        expect(card.stepEl.textContent).toBe('第 4/12 步');
        expect(card.lastToolEl.textContent).toBe('最近工具：write_file');
        expect(card.tokensEl.textContent).toBe('2,000 tokens');
        expect(card.summary.getAttribute('aria-label')).toContain('等待审批');

        // history card: no spinner, no progress row
        const history = AgentUi.createSubagentCard(baseSub({ status: 'running' }), { history: true });
        expect(history.element.dataset.history).toBe('true');
        expect(history.statusIcon.className).not.toContain('agent-spin');
        expect(history.progress.hidden).toBe(true);
        expect(history.statusText.textContent).toBe('运行中');
    });

    test('terminal result/diagnostic: output preview with truncation note; diagnostic with stop label; open record disabled without runId', () => {
        const { AgentUi } = setupAgentUi();
        const longOutput = 'x'.repeat(2500);
        const done = AgentUi.createSubagentCard(baseSub({
            status: 'completed', output: longOutput, outputPreview: longOutput.slice(0, 200), outputChars: 9000, truncated: true
        }));
        expect(done.resultWrap.hidden).toBe(false);
        expect(done.outputEl.textContent.length).toBe(2000);
        expect(done.outputNote.hidden).toBe(false);
        expect(done.outputNote.textContent).toContain('共 9,000 字符');
        expect(done.diagnosticEl.hidden).toBe(true);

        const failed = AgentUi.createSubagentCard(baseSub({
            status: 'error', stopReason: 'error', diagnostic: '子 Agent 执行失败：模型错误', output: ''
        }));
        expect(failed.resultWrap.hidden).toBe(true);
        expect(failed.diagnosticEl.hidden).toBe(false);
        expect(failed.diagnosticEl.textContent).toBe('停止原因：执行出错（子 Agent 执行失败：模型错误）');

        const maxSteps = AgentUi.createSubagentCard(baseSub({ status: 'max_steps', stopReason: 'max_steps', diagnostic: '子 Agent 已达步数上限（12 步）' }));
        expect(maxSteps.diagnosticEl.textContent).toContain('已达步数上限');

        const noRun = AgentUi.createSubagentCard(baseSub({ status: 'completed', runId: '' }));
        expect(noRun.openBtn.disabled).toBe(true);
        expect(noRun.openBtn.title).toBe('子运行记录不可用');

        // empty task and missing name are rendered safely
        const empty = AgentUi.createSubagentCard({ subagentId: 'sa-9', status: 'pending' });
        expect(empty.taskEl.textContent).toBe('（未提供任务说明）');
        expect(empty.nameEl.textContent).toBe('（未命名）');
        expect(empty.depthEl.textContent).toBe('第 1 层');
    });

    test('syncSubagentCards appends cards in start order into processBody and removes all when empty', () => {
        const { AgentUi } = setupAgentUi();
        const processBody = new FakeElement('div');
        const ui = { processBody, subagentNodes: new Map(), subagentSignatures: new Map() };
        const agent = { subagents: [
            baseSub({ subagentId: 'sa-1', name: 'one', status: 'completed' }),
            baseSub({ subagentId: 'sa-2', name: 'two', status: 'running' })
        ] };
        AgentUi.syncSubagentCards(ui, agent);
        expect(processBody.children).toHaveLength(2);
        expect(processBody.children.map(c => c.dataset.subagentName)).toEqual(['one', 'two']);
        expect(processBody.children.map(c => c.className)).toEqual(['agent-subagent-card', 'agent-subagent-card']);
        // update in place (same node, no duplicate)
        const first = ui.subagentNodes.get('sa-1');
        agent.subagents[0] = baseSub({ subagentId: 'sa-1', name: 'one', status: 'error', diagnostic: 'boom' });
        AgentUi.syncSubagentCards(ui, agent);
        expect(processBody.children).toHaveLength(2);
        expect(ui.subagentNodes.get('sa-1')).toBe(first);
        expect(first.element.dataset.status).toBe('error');
        expect(first.diagnosticEl.textContent).toContain('boom');
        // no subagents -> no cards
        agent.subagents = [];
        AgentUi.syncSubagentCards(ui, agent);
        expect(processBody.children).toHaveLength(0);
        expect(ui.subagentNodes.size).toBe(0);
    });

    test('subagent card has no nested todo/tool cards; todo panel stays first in process body', () => {
        const { AgentUi } = setupAgentUi();
        const card = AgentUi.createSubagentCard(baseSub());
        expect(walk(card.element).some(n => String(n.className).includes('agent-todo-panel'))).toBe(false);
        expect(walk(card.element).some(n => String(n.className).includes('agent-tool-card'))).toBe(false);
        // process body order: todo panel first, then subagent card
        const body = new FakeElement('div');
        const ui = { processBody: body, todoPanel: null, todoSignature: '', subagentNodes: new Map(), subagentSignatures: new Map() };
        AgentUi.syncSubagentCards(ui, { subagents: [baseSub()] });
        AgentUi.syncTodoPanel(ui, { todos: { items: [{ id: 't1', text: 'a', status: 'pending' }] } });
        expect(body.children[0].className).toBe('agent-todo-panel');
        expect(body.children[1].className).toBe('agent-subagent-card');
    });
});

describe('v2.4 C history restore and collapse-all', () => {
    function historyWrapper() {
        const wrapper = new FakeElement('div');
        const scroll = new FakeElement('div');
        scroll.className = 'message-scroll';
        wrapper.appendChild(scroll);
        return { wrapper, scroll };
    }

    test('appendHistoryTimeline renders subagent cards even without steps/todos, with history=true and order todo → cards → steps', () => {
        const { AgentUi } = setupAgentUi();
        AgentUi._runUiState = new Map();
        const { wrapper, scroll } = historyWrapper();
        AgentUi.appendHistoryTimeline(wrapper, {
            runId: 'run-h1', status: 'completed', backend: 'builtin',
            todos: { items: [{ id: 't1', text: 'a', status: 'completed' }] },
            subagents: [
                { subagentId: 'sa-1', name: 'reviewer', depth: 1, status: 'completed', task: '审查', durationMs: 4200,
                    usage: { total_tokens: 1234 }, outputPreview: '结果', truncated: false, runId: 'child-1' }
            ],
            steps: [{ step: 1, toolCalls: [{ callId: 'c1', tool: 'subagent', status: 'ok', target: { name: 'reviewer' } }] }]
        });
        const body = byClass(scroll, 'agent-process-body');
        expect(body).toBeTruthy();
        const classes = body.children.map(c => c.className);
        expect(classes[0]).toBe('agent-todo-panel');
        expect(classes[1]).toBe('agent-subagent-card');
        expect(classes[2]).toBe('agent-step');
        const card = body.children[1];
        expect(card.dataset.history).toBe('true');
        expect(card.dataset.subagentId).toBe('sa-1');
        expect(card.dataset.status).toBe('completed');
        expect(card.dataset.childRunId).toBe('child-1');
        expect(card.open).toBe(false);
        expect(walk(card).some(n => String(n.className).includes('agent-spin'))).toBe(false);
        expect(walk(card).some(n => String(n.className).includes('agent-subagent-progress') && !n.hidden)).toBe(false);
        // stats include the subagent suffix only when present
        const stats = byClass(scroll, 'agent-process-stats');
        expect(stats.textContent).toContain('1 个子 Agent');
    });

    test('history without subagents has no subagent card and no suffix; missing/non-array subagents tolerated', () => {
        const { AgentUi } = setupAgentUi();
        AgentUi._runUiState = new Map();
        const { wrapper, scroll } = historyWrapper();
        AgentUi.appendHistoryTimeline(wrapper, {
            runId: 'run-h2', status: 'completed',
            steps: [{ step: 1, toolCalls: [{ callId: 'c1', tool: 'read_file', status: 'ok', target: { path: 'a' } }] }]
        });
        expect(walk(scroll).some(n => String(n.className).includes('agent-subagent-card'))).toBe(false);
        expect(byClass(scroll, 'agent-process-stats').textContent).not.toContain('子 Agent');
        const second = historyWrapper();
        AgentUi._runUiState = new Map();
        AgentUi.appendHistoryTimeline(second.wrapper, { runId: 'run-h3', status: 'completed', subagents: 'bad' });
        expect(walk(second.scroll).some(n => String(n.className).includes('agent-subagent-card'))).toBe(false);
        // no process block at all when no steps, no todos, no subagents
        expect(byClass(second.scroll, 'agent-process')).toBeUndefined();
    });

    test('"收起全部" collapses subagent cards together with the process and steps', () => {
        const { AgentUi } = setupAgentUi();
        const { AgentUi: ui } = { AgentUi };
        const details = new FakeElement('details');
        details.className = 'agent-process';
        const subagent = new FakeElement('details');
        subagent.className = 'agent-subagent-card';
        subagent.open = true;
        const inner = new FakeElement('details');
        inner.className = 'agent-run-record';
        inner.open = true;
        const todo = new FakeElement('details');
        todo.className = 'agent-todo-panel';
        todo.open = true;
        // trigger the collapse-all click handler captured by createProcessShell
        const shell = AgentUi.createProcessShell();
        const scope = {
            querySelectorAll: () => [shell.details, subagent, inner, todo]
        };
        shell.details.closest = () => scope;
        shell.collapseAllBtn.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
        expect(shell.details.open).toBe(false);
        expect(subagent.open).toBe(false);
        expect(todo.open).toBe(false);
        expect(inner.open).toBe(false);
        expect(subagent.dataset.userToggled).toBe('true');
        // the selector used by collapse-all includes subagent cards
        const source = fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8');
        expect(source).toContain('details.agent-process, details.agent-tool-card, details.agent-todo-panel, details.agent-subagent-card');
        // v2.4.x cleanup (L-01): the collapse-all title mentions subagent cards too.
        expect(shell.collapseAllBtn.title).toBe('收起本消息内的全部步骤、工具卡片和子 Agent 卡片');
        expect(ui).toBe(AgentUi);
    });

    test('openSubagentRecord loads the child run record on demand inside the card host', async () => {
        const { AgentUi } = setupAgentUi();
        const calls = [];
        AgentUi._runUiState = new Map();
        const { wrapper, scroll } = historyWrapper();
        AgentUi.appendHistoryTimeline(wrapper, {
            runId: 'run-h4', status: 'completed',
            subagents: [{ subagentId: 'sa-1', name: 'reviewer', depth: 1, status: 'completed', runId: 'child-run-9', task: 't' }]
        });
        const cardEl = byClass(scroll, 'agent-subagent-card');
        const host = byClass(cardEl, 'agent-subagent-record-host');
        const openBtn = byClass(cardEl, 'agent-subagent-open-record');
        // click handler is attached directly to the button
        openBtn.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
        await new Promise(resolve => setTimeout(resolve, 5));
        expect(host.hidden).toBe(false);
        expect(host.children).toHaveLength(1);
        expect(host.children[0].className).toBe('agent-run-record');
        expect(host.children[0].dataset.runId).toBe('child-run-9');
        expect(host.children[0].dataset.scope).toBe('subagent');
        expect(host.children[0].open).toBe(true);
        expect(calls).toHaveLength(0);
    });
});

describe('v2.4 C renderer agent state: subagent events, status line, summary', () => {
    function setup() {
        const { c, Agent } = setupRendererAgent();
        const request = { requestId: 'req-1', chatId: 'c1', agentState: Agent.createRequestState({ chatId: 'c1', requestId: 'req-1' }) };
        c.state.activeRequests = { 'req-1': request };
        return { c, Agent, request };
    }
    const emit = (Agent, data) => Agent.handleEvent({ chatId: 'c1', requestId: 'req-1', ...data });

    test('three subagent events upsert agent.subagents in arrival order; update/end fill status/step/usage/output', () => {
        const { Agent, request } = setup();
        const agent = request.agentState;
        expect(agent.subagents).toEqual([]);
        emit(Agent, { type: 'agent-subagent-start', subagentId: 'sa-1', runId: 'child-1', name: 'reviewer', depth: 1,
            task: '审查', permissionMode: 'standard', permissionTightened: false, parentPermissionMode: 'standard',
            maxSteps: 12, workspace: { name: 'ws' } });
        expect(agent.subagents).toHaveLength(1);
        expect(agent.subagents[0]).toMatchObject({ subagentId: 'sa-1', name: 'reviewer', status: 'pending', maxSteps: 12, runId: 'child-1' });
        // duplicate start updates nothing (no duplicate entry)
        emit(Agent, { type: 'agent-subagent-start', subagentId: 'sa-1', name: 'reviewer' });
        expect(agent.subagents).toHaveLength(1);
        emit(Agent, { type: 'agent-subagent-update', subagentId: 'sa-1', status: 'running', step: 3, maxSteps: 12,
            phase: '正在执行工具', lastToolTitle: 'read_file', usage: { total_tokens: 100 }, durationMs: 1200 });
        expect(agent.subagents[0]).toMatchObject({ status: 'running', step: 3, lastToolTitle: 'read_file', durationMs: 1200 });
        expect(agent.subagents[0].usage.total_tokens).toBe(100);
        emit(Agent, { type: 'agent-subagent-update', subagentId: 'sa-1', status: 'awaiting_approval', step: 4 });
        expect(agent.subagents[0].status).toBe('awaiting_approval');
        emit(Agent, { type: 'agent-subagent-end', subagentId: 'sa-1', runId: 'child-1', stopReason: 'completed', status: 'completed',
            durationMs: 4200, usage: { total_tokens: 1234 }, outputPreview: '结果预览', output: '完整结果', outputChars: 4, truncated: false });
        expect(agent.subagents[0]).toMatchObject({ status: 'completed', stopReason: 'completed', durationMs: 4200, outputPreview: '结果预览', output: '完整结果' });
        expect(agent.subagents[0].usage.total_tokens).toBe(1234);
        // second subagent appended after the first
        emit(Agent, { type: 'agent-subagent-start', subagentId: 'sa-2', name: 'second', depth: 1 });
        expect(agent.subagents.map(s => s.subagentId)).toEqual(['sa-1', 'sa-2']);
        // malformed events: missing id ignored; unknown id update ignored
        emit(Agent, { type: 'agent-subagent-start', name: 'no-id' });
        emit(Agent, { type: 'agent-subagent-update', subagentId: 'nope', status: 'running' });
        expect(agent.subagents).toHaveLength(2);
    });

    test('agent-subagent-end without a start still shows a bounded card; agent-limit scope subagent sets limitKind', () => {
        const { Agent, request } = setup();
        const agent = request.agentState;
        emit(Agent, { type: 'agent-subagent-end', subagentId: 'sa-9', name: 'orphan', stopReason: 'error', status: 'error', diagnostic: 'x'.repeat(900) });
        expect(agent.subagents).toHaveLength(1);
        expect(agent.subagents[0]).toMatchObject({ subagentId: 'sa-9', name: 'orphan', status: 'error', stopReason: 'error' });
        expect(agent.subagents[0].diagnostic.length).toBe(500);
        emit(Agent, { type: 'agent-subagent-start', subagentId: 'sa-1', name: 'a', depth: 1 });
        emit(Agent, { type: 'agent-limit', kind: 'budget_exceeded', scope: 'subagent', subagentId: 'sa-1' });
        expect(agent.subagents.find(s => s.subagentId === 'sa-1').limitKind).toBe('budget_exceeded');
        // the parent's own limit is untouched
        expect(agent.limit).toMatchObject({ kind: 'budget_exceeded' });
        // v2.4.x cleanup (O2): max_steps scoped to a subagent also sets the card limitKind.
        emit(Agent, { type: 'agent-limit', kind: 'max_steps', scope: 'subagent', subagentId: 'sa-1', limit: 12 });
        expect(agent.subagents.find(s => s.subagentId === 'sa-1').limitKind).toBe('max_steps');
        expect(agent.limit).toMatchObject({ kind: 'max_steps', scope: 'subagent', subagentId: 'sa-1' });
    });

    test('statusText: awaiting_approval child -> 等待审批（子 Agent「name」）; running children -> 正在等待子 Agent（r/max 运行中）', () => {
        const { Agent, request } = setup();
        const agent = request.agentState;
        emit(Agent, { type: 'agent-run-start', runId: 'run-1', maxSteps: 20, subagents: { maxConcurrent: 2, maxDepth: 1 } });
        expect(agent.subagentMaxConcurrent).toBe(2);
        emit(Agent, { type: 'agent-step-start', step: 2, maxSteps: 20 });
        emit(Agent, { type: 'agent-tool-call', step: 2, callId: 'c1', tool: 'subagent', status: 'running', target: { name: 'reviewer' } });
        emit(Agent, { type: 'agent-subagent-start', subagentId: 'sa-1', name: 'reviewer', depth: 1 });
        emit(Agent, { type: 'agent-subagent-update', subagentId: 'sa-1', status: 'running', step: 2 });
        expect(Agent.statusText(request)).toContain('正在等待子 Agent（1/2 运行中）');
        emit(Agent, { type: 'agent-subagent-update', subagentId: 'sa-1', status: 'awaiting_approval', step: 3 });
        expect(Agent.statusText(request)).toContain('等待审批（子 Agent「reviewer」）');
        // without maxConcurrent the denominator is omitted
        delete agent.subagentMaxConcurrent;
        emit(Agent, { type: 'agent-subagent-update', subagentId: 'sa-1', status: 'running', step: 3 });
        expect(Agent.statusText(request)).toContain('正在等待子 Agent（1 运行中）');
    });

    test('buildSummary includes message.agent.subagents (≤4KB) with compact fields; absent when no subagents', () => {
        const { Agent, request } = setup();
        const agent = request.agentState;
        emit(Agent, { type: 'agent-run-start', runId: 'run-1', maxSteps: 20 });
        emit(Agent, { type: 'agent-subagent-start', subagentId: 'sa-1', runId: 'child-1', name: 'reviewer', depth: 1,
            task: '审查错误处理', permissionMode: 'standard', permissionTightened: true, parentPermissionMode: 'full-auto', maxSteps: 12 });
        emit(Agent, { type: 'agent-subagent-end', subagentId: 'sa-1', stopReason: 'completed', status: 'completed',
            durationMs: 4213, usage: { total_tokens: 8123 }, outputPreview: '前 200 字', output: '完整输出', truncated: false });
        const summary = Agent.buildSummary(request, { agentRunId: 'run-1', agentStatus: 'completed' });
        expect(summary.subagents).toHaveLength(1);
        expect(summary.subagents[0]).toMatchObject({
            subagentId: 'sa-1', name: 'reviewer', depth: 1, status: 'completed', task: '审查错误处理',
            durationMs: 4213, usage: { total_tokens: 8123 }, outputPreview: '前 200 字', truncated: false,
            runId: 'child-1', permissionMode: 'standard', permissionTightened: true, parentPermissionMode: 'full-auto'
        });
        expect(Buffer.byteLength(JSON.stringify(summary.subagents), 'utf8')).toBeLessThanOrEqual(4096);
        // no subagents -> no field at all
        const plain = setup();
        plain.request.agentState.runId = 'run-2';
        expect(plain.Agent.buildSummary(plain.request, { agentRunId: 'run-2' })).not.toHaveProperty('subagents');
    });

    test('boundSubagentSummary enforces the 4KB cap by trimming outputPreview / task / entries; null for empty', () => {
        const { Agent } = setupRendererAgent();
        expect(Agent.boundSubagentSummary(null)).toBeNull();
        expect(Agent.boundSubagentSummary([])).toBeNull();
        const many = Array.from({ length: 30 }, (_, i) => ({
            subagentId: 'sa-' + i, name: 'name-' + i, depth: 1, status: 'completed',
            task: 't'.repeat(500), durationMs: 1000, usage: { total_tokens: 100 },
            outputPreview: 'p'.repeat(200), truncated: false, diagnostic: 'd'.repeat(500)
        }));
        const bounded = Agent.boundSubagentSummary(many);
        expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThanOrEqual(4096);
        expect(bounded.length).toBeGreaterThanOrEqual(1);
        expect(bounded.length).toBeLessThan(many.length);
    });

    test('V24-8: orphan child approval uses the cached subagent workspace (from agent-subagent-start) and falls back to the parent run-start context', () => {
        const { c, Agent } = setupRendererAgent();
        const synced = [];
        c.AgentUi = { syncApprovals: (request, agent) => synced.push({ request, agent }) };
        // Parent run-start context (fallback) — child events carry the root requestId,
        // child approvals carry the derived child requestId (`req-parent#sa1`).
        Agent.handleOrphanApprovalEvent({
            type: 'agent-run-start', requestId: 'req-parent', chatId: 'c1',
            workspace: { id: 'ws-parent', name: '父工作区', path: 'C:\\parent' }
        });
        Agent.handleOrphanApprovalEvent({
            type: 'agent-subagent-start', requestId: 'req-parent', chatId: 'c1', subagentId: 'sa-1',
            workspace: { id: 'ws-child', name: '子工作区', path: 'C:\\parent' }
        });
        Agent.handleOrphanApprovalEvent({
            type: 'agent-approval-request', requestId: 'req-parent#sa1', chatId: 'c1',
            approvalId: 'ap-child', callId: 'call-1', tool: 'write_file', risk: 'write',
            subagent: { subagentId: 'sa-1', name: 'writer', depth: 1 }
        });
        expect(synced).toHaveLength(1);
        expect(synced[0].request).toEqual({ requestId: 'req-parent#sa1', chatId: 'c1' });
        expect(synced[0].agent.workspace).toMatchObject({ name: '子工作区' });
        expect(synced[0].agent.subagentWorkspaces.get('req-parent|sa-1')).toMatchObject({ name: '子工作区' });
        // A child approval without a cached workspace falls back to the parent
        // run-start workspace instead of the currently selected chat.
        Agent.handleOrphanApprovalEvent({
            type: 'agent-approval-request', requestId: 'req-parent#sa2', chatId: 'c1',
            approvalId: 'ap-child-2', callId: 'call-2', tool: 'run_command', risk: 'command',
            subagent: { subagentId: 'sa-2', name: 'runner', depth: 1 }
        });
        expect(synced).toHaveLength(2);
        expect(synced[1].agent.workspace).toMatchObject({ name: '父工作区' });
        // A resolved approval removes the pending entry from the next sync.
        Agent.handleOrphanApprovalEvent({ type: 'agent-approval-resolved', requestId: 'req-parent#sa1', approvalId: 'ap-child' });
        expect(synced).toHaveLength(3);
        expect(Object.keys(synced[2].agent.approvals)).toEqual([]);
    });

    test('V25-5: same subagentId sa-1 in two chats keeps separate workspace snapshots', () => {
        const { c, Agent } = setupRendererAgent();
        const synced = [];
        c.AgentUi = { syncApprovals: (request, agent) => synced.push({ request, agent }) };
        Agent.handleOrphanApprovalEvent({
            type: 'agent-run-start', requestId: 'req-A', chatId: 'cA',
            workspace: { id: 'ws-A', name: '父A', path: 'C:\\A' }
        });
        Agent.handleOrphanApprovalEvent({
            type: 'agent-subagent-start', requestId: 'req-A', chatId: 'cA', subagentId: 'sa-1',
            workspace: { id: 'ws-A-child', name: '子A', path: 'C:\\A' }
        });
        Agent.handleOrphanApprovalEvent({
            type: 'agent-run-start', requestId: 'req-B', chatId: 'cB',
            workspace: { id: 'ws-B', name: '父B', path: 'C:\\B' }
        });
        Agent.handleOrphanApprovalEvent({
            type: 'agent-subagent-start', requestId: 'req-B', chatId: 'cB', subagentId: 'sa-1',
            workspace: { id: 'ws-B-child', name: '子B', path: 'C:\\B' }
        });
        Agent.handleOrphanApprovalEvent({
            type: 'agent-approval-request', requestId: 'req-A#sa1', chatId: 'cA',
            approvalId: 'ap-A', callId: 'call-A', tool: 'write_file', risk: 'write',
            subagent: { subagentId: 'sa-1', name: 'writer', depth: 1 }
        });
        Agent.handleOrphanApprovalEvent({
            type: 'agent-approval-request', requestId: 'req-B#sa1', chatId: 'cB',
            approvalId: 'ap-B', callId: 'call-B', tool: 'write_file', risk: 'write',
            subagent: { subagentId: 'sa-1', name: 'writer', depth: 1 }
        });
        expect(synced).toHaveLength(2);
        expect(synced[0].request).toEqual({ requestId: 'req-A#sa1', chatId: 'cA' });
        expect(synced[1].request).toEqual({ requestId: 'req-B#sa1', chatId: 'cB' });
        expect(synced[0].agent.workspace).toMatchObject({ name: '子A' });
        expect(synced[1].agent.workspace).toMatchObject({ name: '子B' });
        expect(synced[0].agent.subagentWorkspaces.get('req-A|sa-1')).toMatchObject({ name: '子A' });
        expect(synced[1].agent.subagentWorkspaces.get('req-B|sa-1')).toMatchObject({ name: '子B' });
        expect(synced[0].agent.subagentWorkspaces.has('sa-1')).toBe(false);
    });
});

describe('v2.4 C settings UI: subagent fields render/save/disable', () => {
    function loadSettingsWithDom(initialAgent) {
        const elements = new Map();
        const make = (tag, id) => {
            const el = new FakeElement(tag);
            el.id = id;
            elements.set(id, el);
            return el;
        };
        const toggle = make('input', 'agent-subagents-enabled');
        const concurrent = make('input', 'agent-subagents-max-concurrent');
        const depth = make('input', 'agent-subagents-max-depth');
        const maxSteps = make('input', 'agent-subagents-max-steps');
        const toolBudget = make('input', 'agent-subagents-tool-budget');
        const maxSubagents = make('input', 'agent-subagents-max-subagents');
        const settingsModal = make('div', 'settings-modal');
        const document = {
            createElement: tag => new FakeElement(tag),
            createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
            getElementById: id => {
                if (!elements.has(id)) {
                    const el = new FakeElement('div');
                    el.id = id;
                    elements.set(id, el);
                }
                return elements.get(id);
            },
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            readyState: 'complete',
            body: new FakeElement('body')
        };
        const notifications = [];
        const saved = [];
        const context = vm.createContext({
            document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
            state: { settings: { providers: [], agent: { maxSteps: 20, llmRetryMax: 2, subagents: initialAgent } }, chats: [] },
            window: { api: { saveSettings: async payload => { saved.push(payload); return { ok: true }; } } },
            navigator: {}, localStorage: { getItem: () => null, setItem: () => {} },
            showNotification: (message, type) => notifications.push({ message, type }),
            settingsModal,
            updateBadge: () => {},
            closeAllModals: () => {},
            escapeHtml: value => String(value),
            generateId: () => 'gen-id',
            document,
            renderProvidersSidebar: () => {},
            renderProviderDetail: () => {},
            initMCPSettings: () => {},
            initExternalEngineSettings: () => {},
            renderSearchableModelSelect: () => {},
            rememberProviderModelMetadata: () => {}
        });
        vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'settings.js'), 'utf8'), context, { filename: 'settings.js' });
        return { c: context, elements, notifications, saved, document };
    }

    test('openSettings backfills the 6 subagent fields and disables number inputs when off', () => {
        const { c, elements } = loadSettingsWithDom({ enabled: false, maxConcurrent: 3, maxDepth: 2, subagentMaxSteps: 15, subagentToolCallBudget: 80, maxSubagentsPerRun: 6 });
        c.openSettings();
        expect(elements.get('agent-subagents-enabled').checked).toBe(false);
        expect(elements.get('agent-subagents-max-concurrent').value).toBe('3');
        expect(elements.get('agent-subagents-max-depth').value).toBe('2');
        expect(elements.get('agent-subagents-max-steps').value).toBe('15');
        expect(elements.get('agent-subagents-tool-budget').value).toBe('80');
        expect(elements.get('agent-subagents-max-subagents').value).toBe('6');
        expect(elements.get('agent-subagents-max-concurrent').disabled).toBe(true);
        expect(elements.get('agent-subagents-max-steps').disabled).toBe(true);
        expect(elements.get('agent-subagents-max-subagents').disabled).toBe(true);
    });

    test('missing subagent settings fall back to defaults; toggling enables the inputs', () => {
        const { c, elements } = loadSettingsWithDom(undefined);
        c.openSettings();
        expect(elements.get('agent-subagents-enabled').checked).toBe(false);
        expect(elements.get('agent-subagents-max-concurrent').value).toBe('8');
        expect(elements.get('agent-subagents-max-depth').value).toBe('1');
        expect(elements.get('agent-subagents-max-steps').value).toBe('12');
        expect(elements.get('agent-subagents-tool-budget').value).toBe('60');
        expect(elements.get('agent-subagents-max-subagents').value).toBe('8');
        const toggle = elements.get('agent-subagents-enabled');
        toggle.checked = true;
        toggle.listeners.change[0]();
        expect(elements.get('agent-subagents-max-concurrent').disabled).toBe(false);
        expect(elements.get('agent-subagents-tool-budget').disabled).toBe(false);
        expect(elements.get('agent-subagents-max-subagents').disabled).toBe(false);
    });

    test('handleSettingsSave writes agent.subagents (whitelisted 6 fields); invalid values show a notification and do not save', async () => {
        const { c, elements, notifications, saved } = loadSettingsWithDom({ enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 });
        c.openSettings();
        elements.get('agent-subagents-enabled').checked = true;
        elements.get('agent-subagents-max-concurrent').value = '4';
        elements.get('agent-subagents-max-depth').value = '2';
        elements.get('agent-subagents-max-steps').value = '20';
        elements.get('agent-subagents-tool-budget').value = '100';
        elements.get('agent-subagents-max-subagents').value = '6';
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(1);
        expect(saved[0].agent.subagents).toEqual({ enabled: true, maxConcurrent: 4, maxDepth: 2, subagentMaxSteps: 20, subagentToolCallBudget: 100, maxSubagentsPerRun: 6 });
        expect(c.state.settings.agent.subagents).toEqual({ enabled: true, maxConcurrent: 4, maxDepth: 2, subagentMaxSteps: 20, subagentToolCallBudget: 100, maxSubagentsPerRun: 6 });

        // invalid concurrency
        c.openSettings();
        elements.get('agent-subagents-max-concurrent').value = '33';
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(1);
        expect(notifications.at(-1)).toEqual({ message: '子 Agent 并发上限必须是 1 到 32 的整数。', type: 'error' });
        // invalid depth
        c.openSettings();
        elements.get('agent-subagents-max-depth').value = '3';
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(1);
        expect(notifications.at(-1).message).toBe('子 Agent 深度上限必须是 1 到 2 的整数。');
        // invalid steps
        c.openSettings();
        elements.get('agent-subagents-max-steps').value = '0';
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(1);
        expect(notifications.at(-1).message).toBe('子 Agent 步数上限必须是 1 到 50 的整数。');
        // invalid tool budget
        c.openSettings();
        elements.get('agent-subagents-tool-budget').value = '201';
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(1);
        expect(notifications.at(-1).message).toBe('子 Agent 工具调用上限必须是 1 到 200 的整数。');
        // invalid max subagents per run
        c.openSettings();
        elements.get('agent-subagents-max-subagents').value = '33';
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(1);
        expect(notifications.at(-1).message).toBe('子 Agent 单次任务累计上限必须是 1 到 32 的整数。');
    });
});

describe('v2.4 C run record viewer: subagent summaries', () => {
    test('buildRunRecordData consumes subagent-start/end records; buildRunRecordView shows overview + subagent section', () => {
        const { AgentUi } = setupAgentUi();
        const records = [
            { type: 'run-header', runId: 'run-parent', modelName: 'm1', maxSteps: 20 },
            { type: 'step-start', step: 1 },
            { type: 'subagent-start', subagentId: 'sa-1', runId: 'child-1', name: 'reviewer', depth: 1, task: '审查', permissionMode: 'standard', permissionTightened: false, parentPermissionMode: 'standard' },
            { type: 'subagent-start', subagentId: 'sa-2', runId: 'child-2', name: 'worker', depth: 1, task: '写代码', permissionMode: 'readonly', permissionTightened: true, parentPermissionMode: 'full-auto' },
            { type: 'subagent-end', subagentId: 'sa-1', runId: 'child-1', name: 'reviewer', stopReason: 'completed', status: 'completed', durationMs: 4213, usage: { total_tokens: 8123 }, outputChars: 10, truncated: false },
            { type: 'subagent-end', subagentId: 'sa-2', runId: 'child-2', name: 'worker', stopReason: 'max_steps', status: 'max_steps', durationMs: 1000, usage: { total_tokens: 10 }, diagnostic: '已达步数上限' },
            { type: 'run-end', status: 'completed' }
        ];
        const data = AgentUi.buildRunRecordData(records);
        expect(data.subagents).toHaveLength(2);
        expect(data.subagents[0]).toMatchObject({
            subagentId: 'sa-1', name: 'reviewer', depth: 1, task: '审查', permissionMode: 'standard',
            childRunId: 'child-1', status: 'completed', stopReason: 'completed', durationMs: 4213
        });
        expect(data.subagents[0].usage.total_tokens).toBe(8123);
        expect(data.subagents[1]).toMatchObject({ subagentId: 'sa-2', name: 'worker', status: 'max_steps', stopReason: 'max_steps', diagnostic: '已达步数上限' });

        const view = AgentUi.buildRunRecordView({ runId: 'run-parent', header: { runId: 'run-parent' }, records });
        const overviewItem = walk(view.content).find(n => n.dataset && n.dataset.field === 'subagents');
        expect(overviewItem).toBeTruthy();
        expect(overviewItem.textContent).toBe('子 Agent：2 个（1 完成 / 1 停止）');
        const subSection = walk(view.content).find(n => String(n.className).includes('agent-run-record-subagents'));
        expect(subSection).toBeTruthy();
        expect(subSection.children[0].textContent).toBe('子 Agent');
        const rows = walk(view.content).filter(n => String(n.className).split(/\s+/).includes('agent-run-record-subagent'));
        expect(rows).toHaveLength(2);
        expect(rows[0].dataset.subagentId).toBe('sa-1');
        expect(rows[0].dataset.status).toBe('completed');
        expect(walk(rows[0]).some(n => n.textContent === 'reviewer（第 1 层）')).toBe(true);
        expect(walk(rows[0]).some(n => n.textContent === '4.2s')).toBe(true);
        expect(walk(rows[0]).some(n => n.textContent === '8,123 tokens')).toBe(true);
        const openBtn = walk(rows[0]).find(n => String(n.className).includes('agent-run-record-subagent-open'));
        expect(openBtn).toBeTruthy();
        expect(openBtn.disabled).toBe(false);
        expect(openBtn.getAttribute('aria-label')).toBe('查看子 Agent「reviewer」的完整记录');
        // a subagent row without a child run id has the button disabled
        const dataNoRun = AgentUi.buildRunRecordData([
            { type: 'subagent-start', subagentId: 'sa-9', name: 'orphan', depth: 1 },
            { type: 'subagent-end', subagentId: 'sa-9', name: 'orphan', stopReason: 'error', status: 'error' },
            { type: 'run-end', status: 'completed' }
        ]);
        const viewNoRun = AgentUi.buildRunRecordView({ runId: 'run-x', header: {}, records: [
            { type: 'subagent-start', subagentId: 'sa-9', name: 'orphan', depth: 1 },
            { type: 'subagent-end', subagentId: 'sa-9', name: 'orphan', stopReason: 'error', status: 'error' },
            { type: 'run-end', status: 'completed' }
        ] });
        const noRunBtn = walk(viewNoRun.content).find(n => String(n.className).includes('agent-run-record-subagent-open'));
        expect(noRunBtn.disabled).toBe(true);
        expect(dataNoRun.subagents).toHaveLength(1);
    });

    test('child run record view shows subagent identity, parent run and root run in the overview', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.buildRunRecordView({
            runId: 'child-1',
            header: { runId: 'child-1', name: 'reviewer', depth: 1, parentRunId: 'run-parent', rootRunId: 'run-root' },
            records: [{ type: 'step-start', step: 1 }, { type: 'run-end', status: 'completed' }]
        });
        const fields = {};
        for (const node of walk(view.content)) {
            if (node.dataset && node.dataset.field) fields[node.dataset.field] = node;
        }
        expect(fields.subagentIdentity.textContent).toBe('子 Agent：reviewer（第 1 层）');
        expect(fields.parentRun.textContent).toBe('父 run：run-parent');
        expect(fields.rootRun.textContent).toBe('根 run：run-root');
        expect(fields.subagents).toBeUndefined();
        // parent === root -> no separate root row
        const view2 = AgentUi.buildRunRecordView({
            runId: 'child-2',
            header: { runId: 'child-2', name: 'w', depth: 2, parentRunId: 'run-root', rootRunId: 'run-root' },
            records: [{ type: 'run-end', status: 'completed' }]
        });
        const fields2 = {};
        for (const node of walk(view2.content)) {
            if (node.dataset && node.dataset.field) fields2[node.dataset.field] = node;
        }
        expect(fields2.subagentIdentity.textContent).toBe('子 Agent：w（第 2 层）');
        expect(fields2.rootRun).toBeUndefined();
    });

    test('parent record view has no subagent section when the run had no delegation', () => {
        const { AgentUi } = setupAgentUi();
        const view = AgentUi.buildRunRecordView({
            runId: 'run-plain', header: { runId: 'run-plain' },
            records: [{ type: 'step-start', step: 1 }, { type: 'run-end', status: 'completed' }]
        });
        expect(walk(view.content).some(n => String(n.className).includes('agent-run-record-subagents'))).toBe(false);
        expect(walk(view.content).some(n => n.dataset && n.dataset.field === 'subagents')).toBe(false);
    });
});

describe('v2.4 C renderAgentStatus: parent status line', () => {
    test('shows 等待审批（子 Agent「name」） then 正在等待子 Agent（r/max 运行中） before generic phases', () => {
        const { AgentUi } = setupAgentUi();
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
            agentState: {
                backend: 'builtin', maxSteps: 20, currentStep: 2,
                toolCalls: { c1: { callId: 'c1', tool: 'subagent', status: 'running' } },
                toolOrder: ['c1'], approvals: {},
                subagents: [
                    { subagentId: 'sa-1', name: 'reviewer', status: 'running' },
                    { subagentId: 'sa-2', name: 'worker', status: 'pending' }
                ],
                subagentMaxConcurrent: 2
            }
        };
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        expect(phaseEl.textContent).toBe('步骤 2/20 · 正在等待子 Agent（2/2 运行中）');
        request.agentState.subagents[0].status = 'awaiting_approval';
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        expect(phaseEl.textContent).toBe('步骤 2/20 · 等待审批（子 Agent「reviewer」）');
        // a parent tool awaiting approval keeps priority over the subagent line
        request.agentState.toolCalls.c1.status = 'awaiting_approval';
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        expect(phaseEl.textContent).toContain('等待确认');
        // no subagents -> existing phase logic unchanged
        request.agentState.toolCalls.c1.status = 'ok';
        request.agentState.subagents = [];
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        expect(phaseEl.textContent).toBe('步骤 2/20 · 正在等待模型响应');
    });
});

describe('v2.4 D: subagent-scoped limit does not stop the parent notice', () => {
    test('syncNotices ignores agent-limit{scope:subagent} (child card shows it) and still shows the parent limit', () => {
        const { AgentUi } = setupAgentUi();
        const ui = {
            notices: new FakeElement('div'),
            noticeCount: 0,
            limitShown: false
        };
        const request = { requestId: 'req-d', agentState: {} };
        const childLimit = {
            limit: { kind: 'budget_exceeded', scope: 'subagent', subagentId: 'sa-1' },
            notices: []
        };
        AgentUi.syncNotices(ui, request, childLimit);
        expect(ui.notices.children).toHaveLength(0);
        expect(ui.limitShown).toBe(false);
        // The parent's own limit still renders once.
        const parentLimit = {
            limit: { kind: 'budget_exceeded' },
            notices: []
        };
        AgentUi.syncNotices(ui, request, parentLimit);
        expect(ui.limitShown).toBe(true);
        expect(ui.notices.children).toHaveLength(1);
        expect(ui.notices.children[0].dataset.code).toBe('limit_budget_exceeded');
        // Second call does not duplicate.
        AgentUi.syncNotices(ui, request, parentLimit);
        expect(ui.notices.children).toHaveLength(1);
    });
});
