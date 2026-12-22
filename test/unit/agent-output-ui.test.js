// v2.5 B renderer: spill/pruned/repeat badges, read_spill card, run-record stats.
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
        this.attributes = {};
        this.style = {};
        this.listeners = {};
        this._text = '';
        this.className = '';
        this.hidden = false;
        this.disabled = false;
        this.title = '';
        this.type = '';
        this.parentNode = null;
    }
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
    set textContent(v) { this._text = String(v == null ? '' : v); this.children = []; }
    set innerHTML(v) { this._text = String(v == null ? '' : v); this.children = []; }
    get innerHTML() { return this._text; }
    get childNodes() { return this.children; }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    append(...n) { for (const c of n) this.appendChild(c); }
    setAttribute(name, v) { this.attributes[name] = String(v); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    get classList() { const el = this; return { add() {}, remove() {}, toggle() {}, contains: () => false }; }
}

function setupAgentUi() {
    const document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
        getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
        addEventListener: () => {}, readyState: 'complete', body: new FakeElement('body'), execCommand: () => false
    };
    const context = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: {}, chats: [], agentWorkspaces: [] },
        window: { api: { getAgentToolResult: async () => ({ ok: true }) } },
        navigator: {}, renderMarkdownSafe: t => t, Agent: {}, showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8'), context, { filename: 'agentUi.js' });
    return { AgentUi: vm.runInContext('AgentUi', context) };
}
const walk = (n, out = []) => { if (!n || typeof n !== 'object') return out; out.push(n); for (const c of n.children || []) walk(c, out); return out; };

describe('v2.5 B renderer: tool output management cards', () => {
    test('spilled result shows badge, spillId info, data attributes and full-result button', () => {
        const { AgentUi } = setupAgentUi();
        const call = { callId: 'c1', step: 1, tool: 'read_file', source: 'builtin', permission: 'auto', status: 'ok',
            outputChars: 30000, outputPreview: 'preview', truncated: true, spilled: true, spillId: 'sp-1', spillChars: 30000 };
        const card = AgentUi.createToolCard(call);
        AgentUi.updateToolCard(card, call, { runId: 'run-1' });
        expect(card.element.dataset.spillId).toBe('sp-1');
        expect(card.element.dataset.pruned).toBe('false');
        expect(card.badgesEl.hidden).toBe(false);
        expect(card.spillBadge.hidden).toBe(false);
        expect(card.spillInfo.hidden).toBe(false);
        expect(card.spillIdCode.textContent).toBe('sp-1');
        expect(card.spillInfo.textContent).toContain('共 30,000 字符');
        expect(card.spillInfo.textContent).toContain('read_spill 分段读取');
        expect(card.fullBtn.hidden).toBe(false);
        expect(card.downloadBtn.hidden).toBe(false);
    });

    test('pruned and repeat fields show notes and badges', () => {
        const { AgentUi } = setupAgentUi();
        const call = { callId: 'c2', step: 1, tool: 'read_file', source: 'builtin', permission: 'auto', status: 'ok',
            outputChars: 12000, outputPreview: 'preview', truncated: false,
            pruned: { originalChars: 12345, headChars: 4096, tailChars: 1024 }, repeatCount: 3,
            repeatMessage: '重复调用提醒消息' };
        const card = AgentUi.createToolCard(call);
        AgentUi.updateToolCard(card, call, { runId: 'run-1' });
        expect(card.element.dataset.pruned).toBe('true');
        expect(card.prunedBadge.hidden).toBe(false);
        expect(card.prunedNote.hidden).toBe(false);
        expect(card.prunedNote.textContent).toContain('已裁剪：保留头 4,096 + 尾 1,024 字符（原 12,345 字符）');
        expect(card.repeatBadge.hidden).toBe(false);
        expect(card.repeatBadge.textContent).toBe('重复调用 ×3');
        expect(card.repeatNote.textContent).toBe('重复调用提醒消息');
        expect(card.element.dataset.repeatCount).toBe('3');
    });

    test('read_spill tool card title/target is formatted and untrusted spillId is textContent only', () => {
        const { AgentUi } = setupAgentUi();
        const call = { callId: 'c3', step: 1, tool: 'read_spill', source: 'builtin', permission: 'auto', status: 'ok',
            args: { id: 'sp-1', offset: 0, limit: 4000 }, target: { id: 'sp-1' } };
        expect(AgentUi.formatTarget(call)).toBe('sp-1 · 第 0–4000 字符');
        const card = AgentUi.createToolCard(call);
        AgentUi.updateToolCard(card, call, { runId: 'run-1' });
        expect(card.titleEl.textContent).toBe('读取落盘结果');
        expect(card.element.dataset.tool).toBe('read_spill');
        expect(card.spillBadge.hidden).toBe(true);
        expect(card.element.innerHTML).toBe('');
    });

    test('run record data consumes spill/pruned records and renders output stats + spill fields', () => {
        const { AgentUi } = setupAgentUi();
        const records = [
            { type: 'run-header', runId: 'run-1' },
            { type: 'step-start', step: 1 },
            { type: 'tool-call', step: 1, callId: 'c1', tool: 'read_file', args: { path: 'big.txt' }, target: {} },
            { type: 'tool-result', step: 1, callId: 'c1', tool: 'read_file', status: 'ok', content: '{"ok":true}', outputChars: 30000, spilled: true, spillId: 'sp-1' },
            { type: 'spill', step: 1, callId: 'c1', spillId: 'sp-1', chars: 30000 },
            { type: 'pruned', step: 2, count: 1, freedChars: 10000 },
            { type: 'run-end', status: 'completed' }
        ];
        const data = AgentUi.buildRunRecordData(records);
        expect(data.spillRecords).toHaveLength(1);
        expect(data.prunedRecords).toHaveLength(1);
        const view = AgentUi.buildRunRecordView({ runId: 'run-1', header: { runId: 'run-1' }, records, status: 'completed' });
        const stats = walk(view.content).find(n => n.dataset && n.dataset.field === 'outputStats');
        expect(stats).toBeTruthy();
        expect(stats.textContent).toContain('已落盘 1 条');
        expect(stats.textContent).toContain('已裁剪 1 处');
        const card = walk(view.content).find(n => n.dataset && n.dataset.tool === 'read_file');
        expect(card.dataset.spillId).toBe('sp-1');
    });
});
