// v2.5 A renderer: skills settings tab + skill tool card + skill-loaded record view.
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
        this.checked = false;
        this.title = '';
        this.type = '';
        this.value = '';
        this.id = '';
        this.parentNode = null;
    }
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
    set textContent(value) { this._text = String(value == null ? '' : value); this.children = []; }
    set innerHTML(value) { this._text = String(value == null ? '' : value); this.children = []; }
    get innerHTML() { return this._text; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
        const cls = String(selector || '').split(',').map(part => {
            const t = part.trim();
            const dot = t.lastIndexOf('.');
            return dot >= 0 ? t.slice(dot + 1) : t;
        });
        const found = [];
        const visit = node => {
            for (const child of node.children || []) {
                const list = String(child.className || '').split(/\s+/);
                if (cls.some(name => list.includes(name))) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
    get classList() {
        const el = this;
        return {
            add(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.add(n)); el.className = [...set].join(' '); },
            remove(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.delete(n)); el.className = [...set].join(' '); },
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

function makeDocument() {
    const map = new Map();
    const created = [];
    const get = id => {
        if (!map.has(id)) { const el = new FakeElement('div'); el.id = id; map.set(id, el); created.push(el); }
        return map.get(id);
    };
    const document = {
        getElementById: get,
        createElement: tag => { const el = new FakeElement(tag); created.push(el); return el; },
        createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
        querySelector: () => null,
        querySelectorAll: selector => {
            if (selector === '.skill-item-enabled') return walk(listRoot()).filter(el => el.className.split(/\s+/).includes('skill-item-enabled'));
            if (selector === '.skill-item[data-skill-name]') return walk(listRoot()).filter(el => el.dataset && el.dataset.skillName);
            return [];
        },
        addEventListener: () => {},
        readyState: 'complete',
        body: new FakeElement('body')
    };
    const listRoot = () => get('skills-list');
    return { document, map, get, created };
}

function loadSkillsSettingsDom(initialAgent = { enabled: true, disabled: [] }) {
    const { document, get } = makeDocument();
    const api = {
        listAgentSkills: jest.fn(async () => ({ ok: true, skills: [], roots: [], errors: [] })),
        refreshAgentSkills: jest.fn(async () => ({ ok: true, skills: [], roots: [], errors: [] }))
    };
    const context = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: { agent: { skills: initialAgent } }, chats: [], currentChatId: '' },
        window: { api },
        getAllCompanions: () => ([
            { id: 'f-1', name: '翻译助手', desc: '翻译', isBuiltIn: true },
            { id: 'f-2', name: '我的搭子', desc: '自定义', isBuiltIn: false }
        ]),
        openCompanionsManager: jest.fn()
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'skillsSettings.js'), 'utf8'), context, { filename: 'skillsSettings.js' });
    return { c: context, api, get, document };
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
    return { AgentUi: vm.runInContext('AgentUi', context) };
}

describe('v2.5 A skills settings UI: list / toggles / refresh / legacy', () => {
    test('loadSkillsSettings renders skill items with source/model badges, description, counts and roots', async () => {
        const { c, api, get } = loadSkillsSettingsDom();
        api.listAgentSkills.mockResolvedValue({
            ok: true,
            skills: [{ name: 'review', description: 'Review code changes', source: 'workspace', enabled: true, modelInvocable: true, bodyChars: 123, resources: ['a.sh'] }],
            roots: [{ source: 'workspace', label: '工作区 .chat-in-one/skills', path: 'C:\\ws\\.chat-in-one\\skills' }],
            errors: []
        });
        await c.loadSkillsSettings();
        const list = get('skills-list');
        expect(list.children).toHaveLength(1);
        const item = list.children[0];
        expect(item.dataset.skillName).toBe('review');
        expect(item.dataset.source).toBe('workspace');
        expect(item.dataset.enabled).toBe('true');
        expect(item.dataset.modelInvocable).toBe('true');
        expect(byClass(item, 'skill-item-name').textContent).toBe('review');
        expect(byClass(item, 'skill-source-badge').textContent).toBe('工作区');
        expect(byClass(item, 'skill-model-badge').textContent).toBe('模型可调用');
        expect(byClass(item, 'skill-item-desc').textContent).toBe('Review code changes');
        expect(byClass(item, 'skill-item-meta').textContent).toContain('正文 123 字符');
        expect(get('skills-list-status').textContent).toBe('已加载 1 个技能（启用 1 个）');
        expect(get('skills-empty').hidden).toBe(true);
        expect(get('skills-roots').textContent).toContain('发现位置：');
        expect(api.listAgentSkills).toHaveBeenCalledWith({ workspaceId: '' });
    });

    test('global switch off disables all skill toggles and shows the off note; disabled skill shows badge', async () => {
        const { c, api, get } = loadSkillsSettingsDom({ enabled: false, disabled: ['review'] });
        api.listAgentSkills.mockResolvedValue({
            ok: true,
            skills: [{ name: 'review', description: 'd', source: 'user', enabled: false, modelInvocable: false }],
            roots: [], errors: []
        });
        await c.loadSkillsSettings();
        expect(get('tab-skills').dataset.skillsEnabled).toBe('false');
        expect(get('skills-global-off-note').hidden).toBe(false);
        expect(get('skills-enabled').checked).toBe(false);
        const item = get('skills-list').children[0];
        expect(item.dataset.enabled).toBe('false');
        expect(item.dataset.modelInvocable).toBe('false');
        expect(byClass(item, 'skill-model-badge').textContent).toBe('模型不可调用');
        expect(byClass(item, 'skill-disabled-badge').hidden).toBe(false);
        expect(byClass(item, 'skill-item-enabled').disabled).toBe(true);
    });

    test('refresh calls refreshAgentSkills, reports counts + invalid definitions, and legacy companions stay separate', async () => {
        const { c, api, get } = loadSkillsSettingsDom();
        api.refreshAgentSkills.mockResolvedValue({
            ok: true,
            skills: [{ name: 'a', description: 'x', source: 'builtin', enabled: true, modelInvocable: true }],
            roots: [], errors: [{ code: 'missing_description', message: '缺少 description', name: 'bad' }]
        });
        await c.loadSkillsSettings({ refresh: true });
        expect(api.refreshAgentSkills).toHaveBeenCalledTimes(1);
        expect(get('skills-list-status').textContent).toContain('已刷新：共 1 个技能（启用 1 个）');
        expect(get('skills-list-status').textContent).toContain('忽略 1 个无效定义');
        expect(get('skills-invalid').hidden).toBe(false);
        expect(get('skills-invalid').textContent).toContain('已忽略 1 个无效技能定义');

        c.renderSkillsLegacy();
        expect(get('skills-legacy-count').textContent).toBe('内置 1 个 · 自定义 1 个');
        expect(get('skills-legacy-list').children).toHaveLength(2);
    });

    test('empty list shows skills-empty and a 0 count', async () => {
        const { c, api, get } = loadSkillsSettingsDom();
        api.listAgentSkills.mockResolvedValue({ ok: true, skills: [], roots: [], errors: [] });
        await c.loadSkillsSettings();
        expect(get('skills-empty').hidden).toBe(false);
        expect(get('skills-list-status').textContent).toBe('已加载 0 个技能');
    });
});

describe('v2.5 A skill tool card + skill-loaded record view', () => {
    test('skill tool card exposes data-skill-name, skill meta and the untrusted boundary line', () => {
        const { AgentUi } = setupAgentUi();
        const call = {
            callId: 'c1', step: 1, tool: 'skill', source: 'builtin', permission: 'auto', status: 'ok',
            args: { name: 'review' }, target: { name: 'review' }, outputChars: 42,
            outputPreview: '<skill_content name="review">\nBODY\n</skill_content>', truncated: false
        };
        expect(AgentUi.formatTarget(call)).toBe('review');
        const card = AgentUi.createToolCard(call);
        AgentUi.updateToolCard(card, call, { runId: null });
        expect(card.element.dataset.skillName).toBe('review');
        expect(card.skillMetaEl.hidden).toBe(false);
        expect(card.skillMetaEl.textContent).toContain('技能：review');
        expect(card.skillMetaEl.textContent).toContain('正文 42 字符');
        expect(card.skillBoundaryEl.hidden).toBe(false);
        expect(card.skillBoundaryEl.textContent).toContain('不可信文本');
        expect(card.titleEl.textContent).toBe('加载技能');
    });

    test('buildRunRecordData consumes skill-loaded records and the view renders the skills section', () => {
        const { AgentUi } = setupAgentUi();
        const records = [
            { type: 'run-header', runId: 'run-1' },
            { type: 'skill-loaded', step: 1, callId: 'c1', name: 'review', chars: 123, truncated: false },
            { type: 'skill-loaded', step: 2, callId: 'c2', name: 'review', chars: 123, truncated: false },
            { type: 'run-end', status: 'completed' }
        ];
        const data = AgentUi.buildRunRecordData(records);
        expect(data.skillsLoaded).toHaveLength(1);
        expect(data.skillsLoaded[0]).toMatchObject({ name: 'review', chars: 123, count: 2, truncated: false });
        const view = AgentUi.buildRunRecordView({ runId: 'run-1', header: { runId: 'run-1' }, records, status: 'completed' });
        const overview = walk(view.content).find(node => node.dataset && node.dataset.field === 'skills');
        expect(overview).toBeTruthy();
        expect(overview.textContent).toContain('已加载技能：review');
        const section = walk(view.content).find(node => String(node.className).includes('agent-run-record-skills'));
        expect(section).toBeTruthy();
        expect(section.textContent).toContain('加载 2 次');
    });
});

describe('v2.5 A settings save: skills.enabled + per-skill disabled list', () => {
    function loadSettingsWithDom(initialSkills) {
        const elements = new Map();
        const make = (tag, id) => {
            const el = new FakeElement(tag);
            el.id = id;
            elements.set(id, el);
            return el;
        };
        const document = {
            createElement: tag => new FakeElement(tag),
            createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
            getElementById: id => {
                if (!elements.has(id)) { const el = new FakeElement('div'); el.id = id; elements.set(id, el); }
                return elements.get(id);
            },
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {},
            readyState: 'complete',
            body: new FakeElement('body')
        };
        const saved = [];
        const context = vm.createContext({
            document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
            state: { settings: { providers: [], agent: { maxSteps: 20, llmRetryMax: 2, skills: initialSkills } }, chats: [] },
            window: { api: { saveSettings: async payload => { saved.push(payload); return { ok: true }; } } },
            navigator: {}, localStorage: { getItem: () => null, setItem: () => {} },
            showNotification: () => {},
            settingsModal: make('div', 'settings-modal'),
            updateBadge: () => {}, closeAllModals: () => {},
            escapeHtml: value => String(value), generateId: () => 'gen-id',
            renderProvidersSidebar: () => {}, renderProviderDetail: () => {},
            initMCPSettings: () => {}, initExternalEngineSettings: () => {},
            renderSearchableModelSelect: () => {}, rememberProviderModelMetadata: () => {}
        });
        vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'settings.js'), 'utf8'), context, { filename: 'settings.js' });
        return { c: context, document, elements, saved };
    }

    test('handleSettingsSave writes agent.skills from the global checkbox and item toggles', async () => {
        const { c, document, elements, saved } = loadSettingsWithDom({ enabled: true, disabled: [] });
        c.openSettings();
        const toggle = document.getElementById('skills-enabled');
        toggle.checked = true;
        const item = new FakeElement('div');
        item.dataset.skillName = 'review';
        const cb = new FakeElement('input');
        cb.className = 'skill-item-enabled';
        cb.checked = false;
        item.appendChild(cb);
        document.querySelectorAll = selector => (String(selector).includes('skill-item') ? [item] : []);
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(1);
        expect(saved[0].agent.skills).toEqual({ enabled: true, disabled: ['review'] });

        c.openSettings();
        document.getElementById('skills-enabled').checked = false;
        await c.handleSettingsSave({ preventDefault() {} });
        expect(saved).toHaveLength(2);
        expect(saved[1].agent.skills.enabled).toBe(false);
    });
});
