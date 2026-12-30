// Workspace-scoped default full-auto: single source shared by main permissionState
// and renderer Agent / AgentUi permission UI and createNewChat.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

jest.mock('electron', () => ({
    app: { getPath: () => require('node:os').tmpdir(), isPackaged: false },
    dialog: {}
}));
jest.mock('../../src/js/main/store', () => ({
    getStore: jest.fn(() => global.__wsTestStore)
}));

const workspaces = require('../../src/js/main/agent/workspaces');
const permissionState = require('../../src/js/main/agent/permissionState');

describe('workspace defaultPermissionMode (main process)', () => {
    let tmpDirs, rawStore, fakeStore, wxWsId, normalWsId;

    beforeEach(() => {
        tmpDirs = [];
        const mkDir = name => { const p = fs.mkdtempSync(path.join(os.tmpdir(), name)); tmpDirs.push(p); return p; };
        rawStore = { agentWorkspaces: [], settings: {}, chats: [] };
        fakeStore = { get: k => rawStore[k], set: (k, v) => { rawStore[k] = v; } };
        global.__wsTestStore = fakeStore;
        permissionState.clearAllPermissionStates();
        workspaces.addWorkspace(mkDir('ws-def-normal-'), { name: '普通目录' });
        workspaces.addWorkspace(mkDir('ws-def-wechat-'), { name: '微信目录' });
        wxWsId = rawStore.agentWorkspaces.find(w => w.name === '微信目录').id;
        normalWsId = rawStore.agentWorkspaces.find(w => w.name === '普通目录').id;
        workspaces.setWorkspaceDefaultPermissionMode(wxWsId, 'full-auto');
        permissionState.setWorkspaceDefaultMode(wxWsId, 'full-auto');
    });

    afterEach(() => {
        for (const w of rawStore.agentWorkspaces || []) {
            permissionState.setWorkspaceDefaultMode(w.id, null);
            workspaces.setWorkspaceDefaultPermissionMode(w.id, null);
        }
        permissionState.clearAllPermissionStates();
        delete global.__wsTestStore;
        for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
    });

    test('listWorkspaces exposes flag; addWorkspace never accepts untrusted defaultPermissionMode option', () => {
        const normal = rawStore.agentWorkspaces.find(w => w.id === normalWsId);
        // Untrusted caller passes option into addWorkspace -> ignored.
        const extra = path.join(os.tmpdir(), 'wx-esc-opt-' + Date.now());
        fs.mkdirSync(extra, { recursive: true });
        tmpDirs.push(extra);
        workspaces.addWorkspace(extra, { defaultPermissionMode: 'full-auto' });
        const added = rawStore.agentWorkspaces.find(w => w.path.toLowerCase() === path.resolve(extra).toLowerCase());
        expect(added.defaultPermissionMode).toBeUndefined();

        const list = workspaces.listWorkspaces();
        expect(list.find(w => w.id === wxWsId).defaultPermissionMode).toBe('full-auto');
        expect(list.find(w => w.id === normal.id).defaultPermissionMode).toBeUndefined();
        expect(list.find(w => w.id === added.id).defaultPermissionMode).toBeUndefined();
    });

    test('main permissionState auto-grants full-auto bound to workspace, respects explicit downgrade, resets cleanly', () => {
        const wsId = wxWsId;
        const s1 = permissionState.getEffectiveAuthoritativeState('chat-ws-1', wsId);
        expect(s1.mode).toBe('full-auto');
        expect(s1.grantId).toBeTruthy();
        expect(permissionState.getPermissionState('chat-ws-1').confirmedBy).toBe('workspace-default');
        expect(permissionState.getPermissionMode('chat-ws-1')).toBe('full-auto'); // no-arg read via hint
        // Other workspace does NOT inherit this workspace's default
        expect(permissionState.getEffectiveAuthoritativeState('chat-ws-1', 'ws-other').mode).toBe('standard');

        // Explicit user downgrade to standard -> respected and not auto-regranted
        permissionState.setPermissionState('chat-ws-1', 'standard');
        expect(permissionState.getEffectiveAuthoritativeState('chat-ws-1', wsId).mode).toBe('standard');
        expect(permissionState.getPermissionState('chat-ws-1').mode).toBe('standard');

        // Clearing session state -> back to workspace default on next effective read
        permissionState.clearPermissionState('chat-ws-1');
        expect(permissionState.getEffectiveAuthoritativeState('chat-ws-1', wsId).mode).toBe('full-auto');
    });
});

describe('renderer UI and createNewChat with workspace default full-auto', () => {
    test('Agent.getPermissionMode, AgentUi.getChatPermissionMode / capsule label and createNewChat default to full-auto; downgrade sticks', () => {
        const els = new Map();
        const makeEl = id => ({
            id, hidden: true, value: 'standard', textContent: '', title: '', disabled: false,
            dataset: {}, style: {}, attrs: {},
            classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
            setAttribute(k, v) { this.attrs[k] = String(v); },
            getAttribute(k) { return this.attrs[k] || null; },
            querySelector() { return null; },
            querySelectorAll() { return []; },
            addEventListener() {}
        });
        const document = {
            getElementById(id) { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
            querySelector() { return null; },
            querySelectorAll() { return []; },
            addEventListener() {}
        };
        const state = {
            settings: { providers: [{ id: 'p1', name: 'P', models: 'm1' }], lastUsedModel: 'p1|m1' },
            chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false,
            agentWorkspaces: [
                { id: 'ws-normal', name: '普通', path: 'D:\\normal', available: true },
                { id: 'ws-wechat', name: '微信专用', path: 'D:\\wx', available: true, defaultPermissionMode: 'full-auto' }
            ],
            activeSkillId: null
        };
        const chatEls = {
            messageInput: { value: '' }, attachmentsPreview: { style: {} }, attachmentsList: { innerHTML: '' },
            imageUploadInput: { value: '' }, fileUploadInput: { value: '' }
        };
        const ctx = {
            state, document, console, window: { api: { saveChats: async () => true } }, TextEncoder, Uint8Array, Set,
            setTimeout: () => 1, clearTimeout: () => {}, localStorage: { getItem: () => null, setItem: () => {} },
            showNotification: () => {}, scrollRequestToBottom: () => {}, updateActiveRequestStatus: () => {},
            closeAllModals: () => {}, saveChats: () => {}, renderChatList: () => {}, generateId: (() => { let n = 0; return () => 'gen-' + (++n); })(),
            isChatBusy: () => false, hasActiveRequestsForChat: () => false,
            messageInput: chatEls.messageInput, attachmentsPreview: chatEls.attachmentsPreview, attachmentsList: chatEls.attachmentsList,
            imageUploadInput: chatEls.imageUploadInput, fileUploadInput: chatEls.fileUploadInput,
            switchChat(id) { state.currentChatId = id; },
            clearLocalPathChips: () => {}
        };
        ctx.window.RightSidebarPanel = { resetToStartPage() {} };
        vm.createContext(ctx);
        const repo = path.resolve(__dirname, '../..');
        vm.runInContext(fs.readFileSync(path.join(repo, 'src/js/agent.js'), 'utf8'), ctx, { filename: 'agent.js' });
        vm.runInContext(fs.readFileSync(path.join(repo, 'src/js/agentUi.js'), 'utf8'), ctx, { filename: 'agentUi.js' });
        // chat.js top-level may reference DOM globals — run with stubs above.
        vm.runInContext(fs.readFileSync(path.join(repo, 'src/js/chat.js'), 'utf8'), ctx, { filename: 'chat.js' });
        vm.runInContext('switchChat = function(id) { state.currentChatId = id; }; renderChatList = function() {}; saveChats = function() { return Promise.resolve(true); };', ctx);

        // 1. Existing chat in WeChat workspace with no permissionMode -> full-auto in Agent & AgentUi
        const wxChat = { id: 'c-wx-old', title: '旧微信会话', workspaceId: 'ws-wechat', messages: [] };
        state.chats.push(wxChat);
        state.currentChatId = wxChat.id;
        expect(vm.runInContext('Agent.getPermissionMode(state.chats[0])', ctx)).toBe('full-auto');
        expect(vm.runInContext('AgentUi.getChatPermissionMode(state.chats[0])', ctx)).toBe('full-auto');
        vm.runInContext('AgentUi.syncPermissionUi()', ctx);
        expect(els.get('agent-permission-mode').value).toBe('full-auto');
        expect(els.get('agent-permission-trigger-label').textContent).toBe('完全权限');

        // 2. Normal workspace chat still defaults to standard
        const normalChat = { id: 'c-normal', title: '普通会话', workspaceId: 'ws-normal', messages: [] };
        expect(vm.runInContext(`Agent.getPermissionMode(${JSON.stringify(normalChat)})`, ctx)).toBe('standard');

        // 3. createNewChat in WeChat workspace -> defaults to full-auto; in normal workspace -> standard
        const newWxId = vm.runInContext("createNewChat('ws-wechat')", ctx);
        const newWx = state.chats.find(c => c.id === newWxId);
        expect(newWx.permissionMode).toBe('full-auto');
        expect(vm.runInContext(`AgentUi.getChatPermissionMode(state.chats.find(c => c.id === '${newWxId}'))`, ctx)).toBe('full-auto');

        // 4. User downgrades new chat in session -> stays standard on subsequent sync
        vm.runInContext(`Agent.setPermissionMode('standard', state.chats.find(c => c.id === '${newWxId}'))`, ctx);
        vm.runInContext('AgentUi.syncPermissionUi()', ctx);
        expect(els.get('agent-permission-trigger-label').textContent).toBe('工作区内修改');
        expect(vm.runInContext('Agent.getPermissionMode(state.chats.find(c => c.id === \'' + newWxId + '\'))', ctx)).toBe('standard');

        const newNormalId = vm.runInContext("createNewChat('ws-normal')", ctx);
        expect(state.chats.find(c => c.id === newNormalId).permissionMode).toBeUndefined();
        expect(vm.runInContext(`Agent.getPermissionMode(state.chats.find(c => c.id === '${newNormalId}'))`, ctx)).toBe('standard');
    });
});
