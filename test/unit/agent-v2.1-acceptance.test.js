// v2.1 工作区化侧边栏 独立验收（测试工程师）：
// 1) 静态门禁：直答通道 / 第一屏 / 全局新对话入口已退场、工作区侧边栏入口存在；
// 2) 渲染层侧边栏数据层：getSidebarWorkspaces 排序、sidebarGroupOf 分类、createNewChat 绑定/空白复用；
// 3) 折叠状态 localStorage 持久化与容错、展开助手；
// 4) 主进程 workspaces 默认工作区 ensure / rename / remove 关键约束（独立于客户端开发 agent-workspaces.test.js 的口径）。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const mockApp = { isPackaged: false, getPath: jest.fn() };
const mockData = { agentWorkspaces: [], chats: [], settings: {} };
jest.mock('electron', () => ({ app: mockApp }));
jest.mock('../../src/js/main/store', () => ({
    getStore: jest.fn(() => ({
        get: key => mockData[key],
        set: (key, value) => { mockData[key] = value; }
    }))
}));

const repoRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(repoRoot, 'src');

function collectSourceFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectSourceFiles(full, out);
        else if (/\.(js|html|css)$/i.test(entry.name)) out.push(full);
    }
    return out;
}

function setupRenderer() {
    const storage = {};
    const settings = { providers: [{ id: 'p1', endpoint: 'https://test.invalid/v1', apiKey: '__MASKED__', models: 'm', visibleModels: 'm' }], mcpServers: [] };
    const context = vm.createContext({
        state: { settings, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false,
            agentWorkspaces: [], collapsedWorkspaces: new Set() },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: { sendMessageStream: jest.fn(), saveChats: jest.fn().mockResolvedValue(true) } },
        localStorage: {
            getItem: key => Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null,
            setItem: (key, value) => { storage[key] = String(value); },
            removeItem: key => { delete storage[key]; }
        },
        messageInput: { value: '', style: {}, focus: () => {} },
        sendBtn: { style: {} }, stopBtn: { style: {} },
        messagesList: { appendChild: () => {}, innerHTML: '', querySelectorAll: () => [] },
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
    context.renderSearchableModelSelect = jest.fn(); context.renderCompanionsList = jest.fn();
    context.scrollToBottom = jest.fn(); context.renderMessages = jest.fn();
    return { c: context, storage };
}

describe('v2.1 工作区化侧边栏 独立验收', () => {
    test('静态门禁（v2.1）：无 direct 请求路径 / 无直答下拉 / 无全局新对话与第一屏；工作区侧边栏入口存在', () => {
        const files = collectSourceFiles(srcRoot).concat([path.join(repoRoot, 'index.html')]).filter(f => !f.endsWith('.css'));
        const forbidden = [
            { name: 'direct:true 字面量', re: /direct\s*:\s*true/i },
            { name: 'direct === true 分流', re: /direct\s*===?\s*true/i },
            { name: 'handleDirectAnswerRequest', re: /handleDirectAnswerRequest/ },
            { name: 'send-option-direct', re: /send-option-direct/ },
            { name: 'agent-direct-badge / startDirectSend', re: /agent-direct-badge|startDirectSend/ }
        ];
        const hits = [];
        for (const file of files) {
            const text = fs.readFileSync(file, 'utf8');
            for (const rule of forbidden) if (rule.re.test(text)) hits.push(path.relative(repoRoot, file) + ' → ' + rule.name);
        }
        expect(hits).toEqual([]);
        // 已知残留：agent.css 仍有已删元素的死样式选择器（无 DOM、无功能，已登记为低优先清理项）

        const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
        for (const id of ['send-options-btn', 'send-option-direct', 'send-options-menu', 'new-chat-btn', 'agent-workspace-firstrun']) {
            expect(indexHtml).not.toContain('id="' + id + '"');
        }
        for (const id of ['add-workspace-btn', 'agent-input-use-default-btn', 'agent-input-skip-btn']) {
            expect(indexHtml).toContain('id="' + id + '"');
        }
        const chatJs = fs.readFileSync(path.join(srcRoot, 'js/chat.js'), 'utf8');
        expect(chatJs).not.toContain("id = 'add-workspace-row'");
        expect(chatJs).toContain('workspace-group');
        expect(indexHtml).toContain('workspace-chat-list');
        const streamJs = fs.readFileSync(path.join(srcRoot, 'js/main/stream.js'), 'utf8');
        expect(streamJs).not.toContain('handleDirectAnswerRequest');
        expect(streamJs).toContain('buildModelRequestConfig');
    });

    test('getSidebarWorkspaces：默认工作区第一；其它按最近对话活动排序，无对话按 addedAt 降序；sidebarGroupOf 四类归组', () => {
        const { c } = setupRenderer();
        const Agent = vm.runInContext('Agent', c);
        c.state.agentWorkspaces = [
            { id: 'ws-default', name: '默认工作区', path: 'C:\\d', addedAt: 1 },
            { id: 'ws-a', name: 'A', path: 'C:\\a', addedAt: 1 },
            { id: 'ws-b', name: 'B', path: 'C:\\b', addedAt: 2 },
            { id: 'ws-c', name: 'C', path: 'C:\\c', addedAt: 3 }
        ];
        // state.chats 最新在前：ws-b 有最新对话（index 0），ws-a 次之；ws-c 无对话
        c.state.chats = [
            { id: 'cb', workspaceId: 'ws-b', messages: [] },
            { id: 'ca', workspaceId: 'ws-a', messages: [] }
        ];
        expect(Agent.getSidebarWorkspaces().map(w => w.id)).toEqual(['ws-default', 'ws-b', 'ws-a', 'ws-c']);
        expect(Agent.sidebarGroupOf({ id: 'x', workspaceId: 'ws-b', messages: [] })).toEqual({ kind: 'workspace', workspaceId: 'ws-b' });
        expect(Agent.sidebarGroupOf({ id: 'y', messages: [] })).toEqual({ kind: 'unassigned', workspaceId: '' });
        expect(Agent.sidebarGroupOf({ id: 'z', workspaceId: 'ws-gone', messages: [] })).toEqual({ kind: 'unassigned', workspaceId: '' });
        expect(Agent.sidebarGroupOf({ id: 'w', legacyComparison: true, messages: [] })).toEqual({ kind: 'legacy-comparison', workspaceId: '' });
        // 缺默认工作区记录时合成默认组并置顶
        c.state.agentWorkspaces = [{ id: 'ws-a', name: 'A', path: 'C:\\a', addedAt: 1 }];
        c.state.chats = [];
        expect(Agent.getSidebarWorkspaces()[0]).toMatchObject({ id: 'ws-default', synthetic: true });
    });

    test('createNewChat：绑定目标工作区 / 同组空白对话复用 / 未知工作区回退默认 / 不写 workspaceSkipped', () => {
        const { c } = setupRenderer();
        c.state.agentWorkspaces = [
            { id: 'ws-default', name: '默认工作区', path: 'C:\\d', addedAt: 1 },
            { id: 'ws-a', name: 'A', path: 'C:\\a', addedAt: 1 },
            { id: 'ws-b', name: 'B', path: 'C:\\b', addedAt: 2 }
        ];
        c.state.chats = []; c.state.currentChatId = null;
        const a1 = c.createNewChat('ws-a');
        expect(c.state.chats.find(x => x.id === a1).workspaceId).toBe('ws-a');
        expect(c.state.chats.find(x => x.id === a1)).not.toHaveProperty('workspaceSkipped');
        const a2 = c.createNewChat('ws-a');
        expect(a2).toBe(a1); // 复用同组空白对话
        expect(c.state.chats).toHaveLength(1);
        const b1 = c.createNewChat('ws-b');
        expect(b1).not.toBe(a1);
        expect(c.state.chats.find(x => x.id === b1).workspaceId).toBe('ws-b');
        expect(c.state.chats).toHaveLength(2);
        const d1 = c.createNewChat('ws-not-registered');
        expect(c.state.chats.find(x => x.id === d1).workspaceId).toBe('ws-default');
    });

    test('折叠状态：localStorage 键 agent-ui.collapsed-workspaces 读写、坏 JSON 容错、展开助手会清除记录', () => {
        const { c, storage } = setupRenderer();
        storage['agent-ui.collapsed-workspaces'] = JSON.stringify(['ws-a', 'unassigned']);
        const loaded = c.loadCollapsedWorkspaces();
        expect([...loaded].sort()).toEqual(['unassigned', 'ws-a']);
        expect(c.state.collapsedWorkspaces.has('ws-a')).toBe(true);

        c.state.collapsedWorkspaces = new Set(['ws-b']);
        c.persistCollapsedWorkspaces();
        expect(JSON.parse(storage['agent-ui.collapsed-workspaces'])).toEqual(['ws-b']);

        storage['agent-ui.collapsed-workspaces'] = '{bad json';
        expect([...c.loadCollapsedWorkspaces()].length).toBe(0); // 容错为空 Set

        c.state.collapsedWorkspaces = new Set(['ws-a']);
        c.state.agentWorkspaces = [{ id: 'ws-a', name: 'A', path: 'C:\\a', addedAt: 1 }];
        const Agent = vm.runInContext('Agent', c);
        Agent.expandWorkspaceGroup('ws-a');
        expect(c.state.collapsedWorkspaces.has('ws-a')).toBe(false);
        expect(JSON.parse(storage['agent-ui.collapsed-workspaces'])).toEqual([]);
    });
});

describe('v2.1 主进程 defaults/rename/remove（独立）', () => {
    const workspaces = require('../../src/js/main/agent/workspaces');
    let root, documents, userData;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v21-accept-'));
        documents = path.join(root, 'documents');
        userData = path.join(root, 'userData');
        fs.mkdirSync(documents, { recursive: true });
        fs.mkdirSync(userData, { recursive: true });
        mockApp.isPackaged = false;
        mockApp.getPath.mockImplementation(key => key === 'documents' ? documents : (key === 'userData' ? userData : ''));
        mockData.agentWorkspaces = [];
        mockData.chats = [];
        delete process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR;
    });
    afterEach(() => {
        delete process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR;
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('ensureDefaultWorkspace：documents/chat-in-one/workspace、ws-default 幂等、列表置顶、默认不可移除', () => {
        const first = workspaces.ensureDefaultWorkspace();
        expect(first.ok).toBe(true);
        expect(first.created).toBe(true);
        expect(first.workspace.id).toBe('ws-default');
        expect(first.workspace.name).toBe('默认工作区');
        expect(first.workspace.path).toBe(fs.realpathSync.native(path.join(documents, 'chat-in-one', 'workspace')));
        expect(fs.statSync(first.workspace.path).isDirectory()).toBe(true);
        const second = workspaces.ensureDefaultWorkspace();
        expect(second.created).toBe(false);
        expect(mockData.agentWorkspaces.filter(w => w.id === 'ws-default')).toHaveLength(1);
        // 加一个普通工作区后 list 仍把默认放第一
        const extra = path.join(root, 'extra');
        fs.mkdirSync(extra, { recursive: true });
        workspaces.addWorkspace(extra);
        expect(workspaces.listWorkspaces()[0].id).toBe('ws-default');
        expect(workspaces.removeWorkspace('ws-default')).toMatchObject({ ok: false, code: 'default_workspace' });
    });

    test('renameWorkspace：1–40 字、空/控制字符拒绝、路径不变；removeWorkspace：清 workspaceId/workspaceSkipped/permissionMode、不删磁盘、in_use 拒绝', () => {
        workspaces.ensureDefaultWorkspace();
        const dir = path.join(root, 'proj');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
        const added = workspaces.addWorkspace(dir);
        const wsId = added.workspace.id;

        expect(workspaces.renameWorkspace(wsId, ' 新名字 ').workspace.name).toBe('新名字');
        expect(workspaces.renameWorkspace(wsId, '').code).toBe('invalid_name');
        expect(workspaces.renameWorkspace(wsId, 'x'.repeat(41)).code).toBe('invalid_name');
        expect(workspaces.renameWorkspace(wsId, 'a\u0001b').code).toBe('invalid_name');
        expect(workspaces.listWorkspaces().find(w => w.id === wsId).path).toBe(fs.realpathSync.native(dir));

        mockData.chats = [
            { id: 'c1', workspaceId: wsId, workspaceSkipped: true, permissionMode: 'full-auto', messages: [] },
            { id: 'c2', workspaceId: 'ws-default', messages: [] }
        ];
        workspaces.acquireWorkspace(wsId, 'run-live');
        const blocked = workspaces.removeWorkspace(wsId);
        expect(blocked).toMatchObject({ ok: false, code: 'in_use' });
        workspaces.releaseWorkspace(wsId, 'run-live');

        const removed = workspaces.removeWorkspace(wsId);
        expect(removed.ok).toBe(true);
        expect(removed.movedChatIds).toEqual(['c1']);
        const c1 = mockData.chats.find(c => c.id === 'c1');
        expect(c1).not.toHaveProperty('workspaceId');
        expect(c1).not.toHaveProperty('workspaceSkipped');
        expect(c1).not.toHaveProperty('permissionMode');
        expect(mockData.chats.find(c => c.id === 'c2').workspaceId).toBe('ws-default');
        expect(fs.existsSync(path.join(dir, 'keep.txt'))).toBe(true); // 不删磁盘
        expect(workspaces.listWorkspaces().some(w => w.id === wsId)).toBe(false);
    });
});
