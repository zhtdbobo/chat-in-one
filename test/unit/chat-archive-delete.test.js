// Chat archive / restore / safe delete logic (unit-level in VM sandbox).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
    const chats = [
        { id: 'c1', title: '对话一', workspaceId: 'ws-a', messages: [{ role: 'user', content: 'hi1' }] },
        { id: 'c2', title: '对话二', workspaceId: 'ws-a', messages: [{ role: 'user', content: 'hi2' }] },
        { id: 'c3', title: '对话三', workspaceId: 'ws-b', messages: [{ role: 'user', content: 'hi3' }] }
    ];
    const savedPayloads = [];
    const stopStreamCalls = [];
    const switched = [];
    const notifications = [];
    const ctx = vm.createContext({
        state: {
            chats, currentChatId: 'c2', activeRequests: {}, activeSkillId: null,
            settings: { providers: [{ id: 'p1', models: 'm1' }], agent: {} },
            agentWorkspaces: [{ id: 'ws-a', name: 'A' }, { id: 'ws-b', name: 'B' }],
            isStreaming: false, isCompressing: false, isExportMode: false, collapsedWorkspaces: new Set()
        },
        window: { api: { stopStream: ids => { stopStreamCalls.push(ids); return Promise.resolve(); }, saveChats: c => { savedPayloads.push(JSON.parse(JSON.stringify(c))); return Promise.resolve(true); } } },
        document: {
            getElementById: () => null,
            querySelectorAll: () => [],
            createElement: () => ({ className: '', dataset: {}, style: {}, innerHTML: '', appendChild() {}, remove() {}, addEventListener() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], focus() {}, classList: { add() {}, remove() {}, contains: () => false } }),
            body: { appendChild() {} }
        },
        console, localStorage: { getItem: () => null, setItem() {} },
        setTimeout: () => 1, clearTimeout() {}, clearInterval() {},
        saveChats: () => ctx.window.api.saveChats(chatsRef()),
        renderChatList: () => {},
        renderMessages: () => {}, renderCompanionsList: () => {}, renderSearchableModelSelect: () => {},
        switchChat: id => { switched.push(id); ctx.state.currentChatId = id; },
        createNewChat: wsId => { const id = 'new-' + Math.random().toString(36).slice(2, 6); chatsRef().unshift({ id, title: '新对话', workspaceId: wsId || 'ws-a', messages: [] }); ctx.state.currentChatId = id; return id; },
        persistCollapsedWorkspaces: () => {},
        isChatBusy: () => ctx.state.isStreaming || ctx.state.isCompressing,
        isCurrentChatBusy: () => false,
        hasActiveRequestsForChat: id => Object.values(ctx.state.activeRequests).some(r => r && r.chatId === id),
        generateId: () => 'gen-' + Math.random().toString(36).slice(2, 7),
        normalizeChatShape: c => c,
        showNotification: (msg, type) => notifications.push({ msg, type }),
        updateRequestControls: () => {},
        closeAllModals: () => {},
        clearLocalPathChips: () => {},
        Agent: { closeApprovalsForRequests: () => {}, getWorkspaceDefaultPermissionMode: () => null, expandChatGroup: () => {} },
        messageInput: null, messageContainer: null, messagesList: null, currentChatTitle: {}, welcomeScreen: { style: {} },
        alert: () => {}
    });
    const chatsRef = () => ctx.state.chats;
    for (const f of ['export.js', 'chat.js']) {
        vm.runInContext(fs.readFileSync(path.join(__dirname, '../../src/js', f), 'utf8'), ctx, { filename: f });
    }
    // Override renderChatList/switchChat inside VM bindings (function declarations shadow ctx props).
    vm.runInContext('renderChatList = function() {}; renderMessages = function() {}; switchChat = function(id) { state.currentChatId = id; __switched.push(id); }; __switched = [];', ctx);
    return { ctx, chats, savedPayloads, stopStreamCalls, switched: ctx.__switched, notifications };
}

test('archive moves chat out of active list, persists archivedAt, restores cleanly', () => {
    const { ctx, savedPayloads } = setup();
    expect(ctx.isChatArchived(ctx.state.chats[0])).toBe(false);
    const r1 = ctx.toggleChatArchive('c1');
    expect(r1).toEqual({ ok: true, archived: true });
    const c1 = ctx.state.chats.find(c => c.id === 'c1');
    expect(ctx.isChatArchived(c1)).toBe(true);
    expect(savedPayloads.at(-1).find(c => c.id === 'c1').archivedAt).toBeGreaterThan(0);

    // Archiving the currently open chat switches away from it to a non-archived chat
    ctx.state.currentChatId = 'c3';
    ctx.toggleChatArchive('c3');
    expect(ctx.state.currentChatId).not.toBe('c3');
    expect(ctx.isChatArchived(ctx.state.chats.find(c => c.id === 'c3'))).toBe(true);

    const r2 = ctx.toggleChatArchive('c1', false);
    expect(r2).toEqual({ ok: true, archived: false });
    expect(ctx.isChatArchived(c1)).toBe(false);
    expect(c1.archivedAt).toBeUndefined();
});

test('executeDeleteChat works while ANOTHER chat is streaming, stops target active requests, and picks non-archived neighbor', () => {
    const { ctx, stopStreamCalls } = setup();
    // Background request running on c3 makes global isChatBusy() true; deleting c1 must still work!
    ctx.state.isStreaming = true;
    ctx.state.activeRequests['req-c3'] = { requestId: 'req-c3', chatId: 'c3' };
    ctx.state.activeRequests['req-c2'] = { requestId: 'req-c2', chatId: 'c2', _stopFallbackTimer: null };
    ctx.state.currentChatId = 'c1';
    const res = ctx.executeDeleteChat('c1');
    expect(res.ok).toBe(true);
    expect(ctx.state.chats.find(c => c.id === 'c1')).toBeUndefined();
    expect(ctx.state.currentChatId).toBe('c2'); // neighbor still alive

    // Deleting a chat that itself has an active request stops its stream and cleans activeRequests
    ctx.executeDeleteChat('c2');
    expect(stopStreamCalls).toContainEqual(['req-c2']);
    expect(ctx.state.activeRequests['req-c2']).toBeUndefined();
    expect(ctx.state.activeRequests['req-c3']).toBeDefined(); // untouched other chat request

    // Never auto-picks an archived chat as current after deleting current chat
    ctx.toggleChatArchive('c3', true);
    ctx.state.chats.push({ id: 'c4', title: 'c4', workspaceId: 'ws-b', messages: [] });
    ctx.toggleChatArchive('c4', true);
    ctx.state.currentChatId = 'c3';
    ctx.executeDeleteChat('c3');
    // Only new active chat should be created instead of landing on archived c4
    expect(ctx.isChatArchived(ctx.state.chats.find(c => c.id === ctx.state.currentChatId) || {})).toBe(false);
});

test('import sanitize clears archivedAt and export keeps permissionMode stripped', () => {
    const { ctx } = setup();
    const imported = { id: 'i1', title: 'imported', workspaceId: 'ws-a', messages: [], archivedAt: Date.now(), permissionMode: 'full-auto' };
    ctx.sanitizeImportedChat(imported);
    expect(imported.archivedAt).toBeUndefined();
    expect(imported.permissionMode).toBeUndefined();
});
