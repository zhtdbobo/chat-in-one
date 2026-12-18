// v2.2 M1 安全评审 R10/R11/L3 渲染层修复回归（VM 加载真实 agent.js / externalEngines.js）。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(repoRoot, 'src');

function setupAgent() {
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
    context.renderSearchableModelSelect = jest.fn(); context.renderCompanionsList = jest.fn();
    return { c: context, Agent: vm.runInContext('Agent', context) };
}

describe('v2.2 M1 渲染层收尾（R10 / R11 / L3）', () => {
    test('R10: external interrupted runs never enter the recovery map or getRecoveryInfo', () => {
        const { c, Agent } = setupAgent();
        c.state.chats = [{ id: 'chat-ext', backend: 'codex-cli', messages: [] }];
        c.state.agentRunList = [
            { runId: 'run-ext', chatId: 'chat-ext', status: 'interrupted', backend: 'codex-cli', startedAt: 1 },
            { runId: 'run-builtin', chatId: 'chat-ext', status: 'interrupted', startedAt: 2 }
        ];
        Agent.refreshRecoveryMap();
        const map = c.state.agentInterruptedRuns.get('chat-ext') || [];
        expect(map.map(r => r.runId)).toEqual(['run-builtin']);
        expect(Agent.getRecoveryInfo('chat-ext').runId).toBe('run-builtin');
    });

    test('R10: continueRun on an external chat returns external_continue_unsupported', async () => {
        const { c, Agent } = setupAgent();
        c.state.chats = [{ id: 'chat-ext', backend: 'codex-cli', messages: [], model: 'p1|m' }];
        c.state.currentChatId = 'chat-ext';
        c.state.agentRuns = { 'run-ext': { runId: 'run-ext', chatId: 'chat-ext', status: 'interrupted', backend: 'codex-cli' } };
        const result = await Agent.continueRun('run-ext');
        expect(result).toMatchObject({ ok: false, code: 'external_continue_unsupported' });
        expect(c.window.api.sendMessageStream).not.toHaveBeenCalled();
    });

    test('L3: messageFromRun keeps header backend/external for restored external runs', () => {
        const { Agent } = setupAgent();
        const message = Agent.messageFromRun({
            ok: true, runId: 'run-l3',
            header: { backend: 'codex-cli', external: { threadId: 'thr_abc123456', model: 'gpt-x', level: 'l1' } },
            summary: { finalText: 'hi' }
        });
        expect(message.agent.backend).toBe('codex-cli');
        expect(message.agent.external).toMatchObject({ threadId: 'thr_abc123456', model: 'gpt-x', level: 'l1' });
    });

    test('L3: the assistant message renderer emits a message-engine-meta line', () => {
        const chatJs = fs.readFileSync(path.join(srcRoot, 'js/chat.js'), 'utf8');
        expect(chatJs).toContain('message-engine-meta');
        expect(chatJs).toContain('由 Codex 执行');
    });

    test('R11: switching to an external engine downgrades the grade to readonly and notifies the reason', () => {
        const notifications = [];
        const context = vm.createContext({
            state: { chats: [], currentChatId: null, agentWorkspaces: [] },
            document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
            window: {}, showNotification: (msg, type) => notifications.push({ msg, type }),
            showConfirmDialog: () => {}, isChatBusy: () => false, saveChats: () => {}, renderChatList: () => {},
            renderMessages: () => {}, Agent: { syncHeader: () => {} }, AgentUi: { syncPermissionUi: () => {} },
            messageInput: { value: '' }, console, setTimeout, clearTimeout
        });
        vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js/externalEngines.js'), 'utf8'), context, { filename: 'externalEngines.js' });
        context.state.chats = [{ id: 'c1', backend: 'builtin', workspaceId: 'ws-a', permissionMode: 'full-auto', messages: [] }];
        context.state.currentChatId = 'c1';
        expect(context.selectChatBackend('codex-cli')).toBe(true);
        expect(context.state.chats[0].permissionMode).toBe('readonly');
        expect(notifications.some(n => /只读/.test(n.msg))).toBe(true);
    });
});
