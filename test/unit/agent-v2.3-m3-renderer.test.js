// v2.3 M3 renderer: AC-4 error card (Chinese summary + code + requestId +
// copy diagnostics) and the reasoning-effort selector metadata wiring.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const srcRoot = path.join(__dirname, '../../src');
const repoRoot = path.resolve(__dirname, '../..');

class FakeElement {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.dataset = {};
        this.attributes = {};
        this.style = {};
        this.listeners = {};
        this.className = '';
        this._text = '';
        this.hidden = false;
        this.disabled = false;
    }
    set textContent(value) { this._text = String(value == null ? '' : value); this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
    set innerHTML(value) { this._html = String(value); }
    get innerHTML() { return this._html || ''; }
    appendChild(child) { this.children.push(child); return child; }
    append(...nodes) { for (const n of nodes) this.children.push(n); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    remove() {}
    focus() {}
    closest() { return null; }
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
        localStorage: { getItem: () => null, setItem: () => {} },
        escapeHtml: value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch]))
    });
    for (const file of ['agentUi.js']) {
        vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', file), 'utf8'), context, { filename: file });
    }
    return { c: context, AgentUi: vm.runInContext('AgentUi', context) };
}

describe('v2.3 M3 AC-4: AgentUi error card', () => {
    const secret = ['sk', 'diag', 'secret', '77'].join('-');
    const diagnostics = {
        code: 'RATE_LIMIT', status: 429, requestId: 'req-card-1',
        providerId: 'p1', modelName: 'm1', endpointHost: 'api.example.com',
        attempts: 3, retryable: true, providerMessage: 'too many requests'
    };

    test('buildDiagnosticsText keeps only whitelisted, redacted fields', () => {
        const { AgentUi } = setupAgentUi();
        const text = AgentUi.buildDiagnosticsText({ ...diagnostics, apiKey: secret, authorization: 'Bearer ' + secret }, 'raw error ' + secret);
        const parsed = JSON.parse(text);
        expect(parsed).toMatchObject({
            code: 'RATE_LIMIT', status: 429, requestId: 'req-card-1', providerId: 'p1',
            modelName: 'm1', endpointHost: 'api.example.com', attempts: 3, retryable: true
        });
        expect(parsed).not.toHaveProperty('apiKey');
        expect(parsed).not.toHaveProperty('authorization');
        expect(parsed).not.toHaveProperty('providerMessage');
        expect(text).not.toContain(secret);
    });

    test('renderErrorCardHtml shows the Chinese summary, code, requestId and copy button', () => {
        const { AgentUi } = setupAgentUi();
        const html = AgentUi.renderErrorCardHtml('API Error: 429 - too many requests', {
            code: 'RATE_LIMIT', requestId: 'req-card-1', diagnostics
        });
        expect(html).toContain('agent-error-card');
        expect(html).toContain('请求过于频繁');
        expect(html).toContain('错误码：RATE_LIMIT');
        expect(html).toContain('请求 ID：req-card-1');
        expect(html).toContain('复制诊断信息');
        expect(html).toContain('data-diagnostics=');
        expect(html).toContain('data-request-id="req-card-1"');
    });

    test('renderErrorCardHtml escapes hostile error text and falls back to the raw message for unknown codes', () => {
        const { AgentUi } = setupAgentUi();
        const html = AgentUi.renderErrorCardHtml('<img src=x onerror=alert(1)>', { code: 'SOME_NEW_CODE', requestId: '<b>id</b>' });
        expect(html).not.toContain('<img');
        expect(html).toContain('&lt;img');
        expect(html).not.toContain('<b>id</b>');
        expect(html).toContain('&lt;b&gt;id&lt;/b&gt;');
        expect(html).toContain('请求失败：');
    });

    test('createErrorCard returns a DOM card whose copy button copies the diagnostics text', () => {
        const { AgentUi } = setupAgentUi();
        const card = AgentUi.createErrorCard('API Error: 429', { code: 'RATE_LIMIT', requestId: 'req-card-1', diagnostics });
        expect(card.className).toContain('agent-error-card');
        expect(card.dataset.code).toBe('RATE_LIMIT');
        expect(card.dataset.requestId).toBe('req-card-1');
        const button = card.children.find(child => child.className === 'agent-error-copy');
        expect(button).toBeTruthy();
        expect(button.textContent).toBe('复制诊断信息');
    });

    test('error copy uses the unified LLM error codes table and has Chinese copy for every code', () => {
        const { AgentUi } = setupAgentUi();
        const errors = require('../../src/js/main/llm/errors');
        for (const code of errors.ERROR_CODES) {
            const html = AgentUi.renderErrorCardHtml('x', { code });
            expect(html).not.toContain('请求失败：x');
        }
    });
});

describe('v2.3 M3 AC-4: renderer wiring', () => {
    test('requests.js stores errorCode + diagnostics on the assistant message', () => {
        const src = fs.readFileSync(path.join(srcRoot, 'js/requests.js'), 'utf8');
        expect(src).toContain('data.code ? { errorCode: data.code }');
        expect(src).toContain('data.diagnostics');
    });

    test('chat.js renders the error card through AgentUi and keeps a plain fallback', () => {
        const src = fs.readFileSync(path.join(srcRoot, 'js/chat.js'), 'utf8');
        expect(src).toContain('AgentUi.renderErrorCardHtml');
        expect(src).toContain('message-error');
        expect(src).toContain('fullMsgObj.errorCode');
    });

    test('events.js delegates the error-card copy button', () => {
        const src = fs.readFileSync(path.join(srcRoot, 'js/events.js'), 'utf8');
        expect(src).toContain('.agent-error-copy');
        expect(src).toContain('dataset?.diagnostics');
    });
});

describe('v2.3 M3: reasoning effort selector (renderer metadata wiring)', () => {
    test('index.html has the reasoning-effort setting; kimi hardcode is gone from renderer', () => {
        const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
        expect(html).toContain('id="reasoning-effort-setting"');
        expect(html).toContain('id="conversation-reasoning-effort"');
        const events = fs.readFileSync(path.join(srcRoot, 'js/events.js'), 'utf8');
        expect(events).not.toContain('kimi-k2.6');
        expect(events).toContain('getConversationReasoningInfo');
        expect(events).toContain('conversation-reasoning-effort');
        expect(events).toContain('chat.reasoningEffort');
    });

    test('chat.js/agent.js send the per-chat reasoningEffort and modelParameters restores it per model', () => {
        const chat = fs.readFileSync(path.join(srcRoot, 'js/chat.js'), 'utf8');
        expect(chat).toContain('getConversationReasoningEffort(chat)');
        expect(chat).toContain('reasoningEffort');
        const agent = fs.readFileSync(path.join(srcRoot, 'js/agent.js'), 'utf8');
        expect(agent).toContain('reasoningEffort');
        const params = fs.readFileSync(path.join(srcRoot, 'js/modelParameters.js'), 'utf8');
        expect(params).not.toContain('kimi-k2.6');
        expect(params).toContain('getConversationReasoningEffort');
    });

    test('modelParameters: reasoningEffort is stored/restored per model like numeric overrides', () => {
        const mp = require('../../src/js/modelParameters');
        const chat = { model: 'p1|a', reasoningEffort: 'high', temperature: 0.2 };
        mp.changeConversationModel(chat, 'p1|b');
        expect(chat.reasoningEffort).toBeUndefined();
        expect(chat.temperature).toBeUndefined();
        chat.reasoningEffort = 'low';
        mp.changeConversationModel(chat, 'p1|a');
        expect(chat.reasoningEffort).toBe('high');
        expect(chat.temperature).toBe(0.2);
        mp.changeConversationModel(chat, 'p1|b');
        expect(chat.reasoningEffort).toBe('low');
    });
});
