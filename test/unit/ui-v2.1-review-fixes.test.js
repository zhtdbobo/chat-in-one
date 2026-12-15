// v2.1 UI 走查遗留项（U-04 ~ U-09）回归：源码契约 + Agent.addWorkspace 行为。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(repoRoot, 'src');

function setupRenderer() {
    const storage = {};
    const settings = { providers: [{ id: 'p1', endpoint: 'https://test.invalid/v1', apiKey: '__MASKED__', models: 'm', visibleModels: 'm' }], mcpServers: [] };
    const context = vm.createContext({
        state: { settings, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false,
            agentWorkspaces: [], collapsedWorkspaces: new Set() },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: { sendMessageStream: jest.fn(), saveChats: jest.fn().mockResolvedValue(true), addAgentWorkspace: jest.fn() } },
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
    return { c: context, storage };
}

const eventsSrc = () => fs.readFileSync(path.join(srcRoot, 'js/events.js'), 'utf8');
const chatSrc = () => fs.readFileSync(path.join(srcRoot, 'js/chat.js'), 'utf8');

test('U-04: 组头标题行（非按钮区）走同一个 toggle 折叠分支', () => {
    const src = eventsSrc();
    expect(src).toContain("target.closest('.workspace-group-header')");
    expect(src).toContain("button, input, textarea, select, a, .workspace-group-actions");
    expect(src).toContain('header.querySelector(\'.workspace-group-toggle\')');
});

test('U-05: 组菜单支持 ArrowUp/ArrowDown/Home/End 键盘导航', () => {
    const src = eventsSrc();
    for (const key of ["'ArrowDown'", "'ArrowUp'", "'Home'", "'End'"]) expect(src).toContain(key);
    expect(src).toContain('button[role="menuitem"]:not([disabled])');
    expect(src).toContain('items[nextIndex].focus()');
});

test('U-06: synthetic 兜底默认组也显示目录不可用警告', () => {
    const src = chatSrc();
    expect(src).toContain('const unavailable = workspace.unavailable === true || workspace.available === false;');
    expect(src).not.toContain('const unavailable = !workspace.synthetic &&');
});

test('U-07: 打开 repair 弹窗时填充 #agent-workspace-repair-path', () => {
    const src = eventsSrc();
    expect(src).toContain('pathEl.textContent = (workspace && workspace.path) || \'\'');
    expect(src).not.toContain("if (pathEl) pathEl.textContent = '';");
});

test('U-08: 三个确认弹窗可由 Esc 关闭', () => {
    const src = eventsSrc();
    expect(src).toContain(".agent-confirm-overlay:not([hidden])");
    expect(src).toContain('Agent.closeRemoveWorkspaceConfirm()');
    expect(src).toContain('Agent.resolveWorkspaceSwitch(false)');
    expect(src).toContain('confirmOverlay.hidden = true');
    expect(src).toContain("event.key === 'Tab'");
});

test('U-09: #agent-add-workspace-btn → Agent.addWorkspace() 添加并切换当前对话（不新建对话）', async () => {
    const { c } = setupRenderer();
    c.state.agentWorkspaces = [{ id: 'ws-default', name: '默认工作区', path: 'C:\\default', addedAt: 1 }];
    c.state.chats = [{ id: 'c1', title: 't', workspaceId: 'ws-default', messages: [{ role: 'user', content: 'hi' }] }];
    c.state.currentChatId = 'c1';
    const newWs = { id: 'ws-new', name: '新工作区', path: 'C:\\new', addedAt: 2 };
    c.window.api.addAgentWorkspace = jest.fn().mockResolvedValue({
        ok: true, workspace: newWs, workspaces: [c.state.agentWorkspaces[0], newWs]
    });
    const Agent = vm.runInContext('Agent', c);
    const result = await Agent.addWorkspace();
    expect(result.ok).toBe(true);
    expect(c.state.chats).toHaveLength(1);
    expect(c.state.chats[0].workspaceId).toBe('ws-new');
    expect(c.state.chats[0].messages).toHaveLength(1);
});
