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
    click() { for (const fn of this.listeners.click || []) fn({ preventDefault() {}, stopPropagation() {} }); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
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
    return vm.runInContext('AgentUi', context);
}

const pure = require('../../src/js/dshWidgets');
const rsPure = require('../../src/js/rightSidebar');

describe('DSH compact step activity labels', () => {
    test('matches DSH one-line Chinese summaries and dedupes repeated tools', () => {
        const ui = setupAgentUi();
        expect(ui.describeStepActivity([{ tool: 'run_command' }]).label).toBe('执行了命令');
        expect(ui.describeStepActivity([{ tool: 'edit_file' }]).label).toBe('修改了文件');
        expect(ui.describeStepActivity([{ tool: 'run_command' }, { tool: 'run_command' }]).label).toBe('执行了命令');
        expect(ui.describeStepActivity([
            { tool: 'run_command' }, { tool: 'mcp__fs__read' }
        ]).label).toBe('执行了命令并已调用工具');
        expect(ui.describeStepActivity([
            { tool: 'edit_file' }, { tool: 'run_command' }
        ]).label).toBe('修改了文件并执行了命令');
        expect(ui.describeStepActivity([
            { tool: 'run_command' }, { tool: 'read_file', target: { path: 'shot.png' } }
        ]).label).toBe('执行了命令并已读取图片');
        const three = ui.describeStepActivity([
            { tool: 'run_command' }, { tool: 'read_file', target: 'a.png' }, { tool: 'todo_write' }
        ], { running: true });
        expect(three.label).toBe('执行了命令，已读取图片，更新了计划，正在思考下一步');
        expect(three.icon).toBe('ph-terminal');
    });

    test('history feed is flat, open by default, sits above final answer, all step rows and tool cards folded by default', () => {
        const ui = setupAgentUi();
        ui._runUiState = new Map();
        const wrapper = new FakeElement('div');
        const scroll = new FakeElement('div');
        scroll.className = 'message-scroll';
        wrapper.appendChild(scroll);
        const answer = new FakeElement('div');
        answer.className = 'markdown-body agent-answer';
        scroll.appendChild(answer);

        ui.appendHistoryTimeline(wrapper, {
            runId: 'r-dsh-1', status: 'completed',
            steps: [
                { step: 1, content: '先查看环境。', toolCalls: [
                    { callId: 'c1', tool: 'edit_file', status: 'ok' }, { callId: 'c2', tool: 'run_command', status: 'ok' }
                ] },
                { step: 2, toolCalls: [
                    { callId: 'c3', tool: 'run_command', status: 'error', error: { code: 'command_failed', message: 'bad' } }
                ] }
            ]
        });

        expect(scroll.children[0]).toBeTruthy();
        const processEl = scroll.children.find(n => String(n.className).split(/\s+/).includes('agent-process'));
        expect(processEl).toBeTruthy();
        expect(scroll.children.indexOf(processEl)).toBeLessThan(scroll.children.indexOf(answer));
        expect(processEl.open).toBe(true);
        const steps = walk(processEl).filter(n => n.className === 'agent-step');
        expect(steps).toHaveLength(2);
        const act1 = steps[0].querySelector('.agent-step-activity');
        const act2 = steps[1].querySelector('.agent-step-activity');
        expect(act1.open).toBe(false);
        expect(act2.open).toBe(false);
        for (const card of walk(steps[1]).filter(n => String(n.className || '').split(/\s+/).includes('agent-tool-card'))) {
            expect(card.open).toBe(false);
        }
        expect(steps[0].querySelector('.agent-step-title').textContent).toBe('修改了文件并执行了命令');
        expect(steps[0].querySelector('.agent-step-text').textContent).toContain('先查看环境');
    });
});

describe('dshWidgets pure helpers', () => {
    test('normalizeTodos accepts text and content fields; summarizeTodos builds counts label', () => {
        const s = pure.summarizeTodos({ items: [
            { text: 'a', status: 'completed' },
            { content: 'b', status: 'in_progress' },
            { text: 'c', status: 'pending' }
        ] });
        expect(s.total).toBe(3);
        expect(s.text).toBe('1 已完成 · 1 进行中 · 1 待处理');
        expect(s.items.map(i => i.text)).toEqual(['a', 'b', 'c']);
    });

    test('relative time and run status presentation', () => {
        const now = Date.now();
        expect(pure.formatRelativeTime(now - 5 * 1000, now)).toBe('刚刚');
        expect(pure.formatRelativeTime(now - 2 * 60 * 1000, now)).toBe('2分钟前');
        expect(pure.formatRelativeTime(now - 3 * 3600 * 1000, now)).toBe('3小时前');
        expect(pure.runStatusPresentation('running')).toMatchObject({ kind: 'running' });
        expect(pure.runStatusPresentation('completed')).toMatchObject({ kind: 'ok', label: '已完成' });
        expect(pure.runStatusPresentation('error')).toMatchObject({ kind: 'error', label: '失败' });
        expect(pure.runStatusPresentation('cancelled')).toMatchObject({ kind: 'cancelled' });
    });

    test('active question index tracks threshold and bottom', () => {
        const tops = [120, 320, 560];
        expect(pure.computeActiveQuestionIndex(tops, 100)).toBe(0);
        expect(pure.computeActiveQuestionIndex(tops, 350)).toBe(1);
        expect(pure.computeActiveQuestionIndexNearEnd(tops, 200, true)).toBe(2);
        expect(pure.computeActiveQuestionIndex([], 100)).toBe(-1);
    });

    test('new-chat task baseline hides old finished runs and keeps running or fresh tasks', () => {
        const now = Date.now();
        const list = [
            { runId: 'old-done', status: 'completed', startedAt: now - 600000 },
            { runId: 'old-running', status: 'running', startedAt: now - 600000 },
            { runId: 'fresh-done', status: 'completed', startedAt: now - 5000 }
        ];
        expect(pure.filterRelevantTasks(list, now - 10000).map(t => t.runId)).toEqual(['old-running', 'fresh-done']);
        expect(pure.filterRelevantTasks(list, now + 1).map(t => t.runId)).toEqual(['old-running']);
    });

    test('sheet preferences sanitize ids and resolve valid active sheet', () => {
        expect(rsPure.sanitizeOpenSheets(['git', 'unknown', 'git'])).toEqual(['git']);
        expect(rsPure.sanitizeOpenSheets([])).toEqual([]);
        expect(rsPure.sanitizeOpenSheets(['workspace'])).toEqual([]);
        expect(rsPure.resolveActiveSheet('git', ['workspace', 'git'])).toBe('git');
        expect(rsPure.resolveActiveSheet('todo', ['git', 'files'])).toBe('git');
        expect(rsPure.resolveActiveSheet('todo', [])).toBe(null);
    });
});
