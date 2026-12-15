// Phase B security review fixes (PB-B1 / PB-A1..A4 / PB-S3) — main-process IPC tests.
const mockState = {
    settings: {},
    chats: [],
    workspaces: []
};

jest.mock('electron', () => {
    const handlers = new Map();
    const onHandlers = new Map();
    const appHandlers = new Map();
    const dialog = { showMessageBox: jest.fn(), showOpenDialog: jest.fn() };
    const app = {
        isPackaged: false,
        getVersion: jest.fn(() => '1.0.0'),
        on: jest.fn((event, handler) => { appHandlers.set(event, handler); })
    };
    return {
        ipcMain: {
            handle: jest.fn((channel, handler) => { handlers.set(channel, handler); }),
            on: jest.fn((channel, handler) => { onHandlers.set(channel, handler); })
        },
        app,
        dialog,
        __test: { handlers, onHandlers, appHandlers, dialog }
    };
});

jest.mock('../../src/js/main/store', () => ({
    getStore: jest.fn(() => ({
        get: key => key === 'settings' ? mockState.settings
            : key === 'chats' ? mockState.chats
                : key === 'agentWorkspaces' ? mockState.workspaces : undefined,
        set: (key, value) => {
            if (key === 'settings') mockState.settings = value;
            if (key === 'chats') mockState.chats = value;
        }
    })),
    resolveApiKey: jest.fn(() => 'key'),
    protectApiKey: jest.fn(value => value),
    getEndpointOrigin: jest.fn(() => 'https://x.invalid'),
    normalizeHttpEndpoint: jest.fn(value => value),
    resolveProviderRequest: jest.fn(),
    DEFAULT_AGENT_SETTINGS: {
        version: 1, maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, mcpToolPolicy: 'ask'
    }
}));

jest.mock('../../src/js/main/agent/workspaces', () => ({
    DEFAULT_WORKSPACE_ID: 'ws-default',
    resolveWorkspace: jest.fn(id => {
        const workspace = mockState.workspaces.find(item => item.id === id);
        return workspace ? { workspace } : { error: 'workspace_not_found' };
    })
}));

jest.mock('../../src/js/main/agent/loop', () => ({
    handleAgentRequest: jest.fn(),
    shutdownAgentRuns: jest.fn().mockResolvedValue(),
    notePermissionModeChange: jest.fn()
}));

jest.mock('../../src/js/main/agent/session', () => ({
    deleteRunsForChats: jest.fn()
}));

jest.mock('../../src/js/main/stream', () => ({
    handleDirectAnswerRequest: jest.fn(),
    stopStream: jest.fn()
}));

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const electron = require('electron');
const { setupIpcHandlers } = require('../../src/js/main/ipc');
const permissionState = require('../../src/js/main/agent/permissionState');

const trustedEvent = (extra = {}) => ({
    senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../../index.html')).href, parent: null },
    ...extra
});

const contentsEvents = {};
const fakeContents = {
    on: jest.fn((event, handler) => { contentsEvents[event] = handler; })
};

beforeAll(() => {
    setupIpcHandlers();
    const created = electron.__test.appHandlers.get('web-contents-created');
    expect(typeof created).toBe('function');
    created({}, fakeContents);
});

beforeEach(() => {
    electron.app.isPackaged = false;
    delete process.env.CHAT_IN_ONE_AGENT_TEST;
    delete process.env.CHAT_IN_ONE_AGENT_E2E_REEXEC;
    delete process.env.AGENT_E2E_USERDATA;
    electron.dialog.showMessageBox.mockReset();
    electron.dialog.showMessageBox.mockResolvedValue({ response: 0 });
    mockState.settings = {
        providers: [{ id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: 'k' }],
        mcpServers: [{ id: 'keep', name: 'Keep', command: 'node', args: 'server.js' }],
        agent: { maxSteps: 20 }
    };
    mockState.chats = [];
    mockState.workspaces = [
        { id: 'ws-1', name: 'ws1', path: 'C:\\ws1' },
        { id: 'ws-2', name: 'ws2', path: 'C:\\ws2' }
    ];
    // Fire a reload boundary so each test starts with no grants/tokens.
    if (contentsEvents['did-finish-load']) contentsEvents['did-finish-load']();
});

function handler(channel) {
    const fn = electron.__test.handlers.get(channel);
    if (typeof fn !== 'function') throw new Error('missing handler ' + channel);
    return fn;
}
function onHandler(channel) {
    const fn = electron.__test.onHandlers.get(channel);
    if (typeof fn !== 'function') throw new Error('missing listener ' + channel);
    return fn;
}

async function requestFullAuto(chatId, workspaceId, extra = {}) {
    return handler('request-agent-permission-mode')(trustedEvent(extra), { chatId, mode: 'full-auto', workspaceId });
}

test('PB-A1: confirmation can be skipped only in a non-packaged test harness', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    process.env.CHAT_IN_ONE_AGENT_TEST = '1';
    electron.app.isPackaged = false;
    const dev = await requestFullAuto('chat-a', 'ws-1');
    expect(dev.ok).toBe(true);
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();

    electron.dialog.showMessageBox.mockClear();
    electron.app.isPackaged = true;
    const packaged = await requestFullAuto('chat-a', 'ws-1');
    expect(packaged.ok).toBe(true);
    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    delete process.env.CHAT_IN_ONE_AGENT_TEST;
});

test('PB-A2: a reload/navigation while the native dialog is open discards the stale confirmation', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    let resolveDialog;
    electron.dialog.showMessageBox.mockImplementation(() => new Promise(resolve => { resolveDialog = resolve; }));
    const pending = requestFullAuto('chat-a', 'ws-1');
    await Promise.resolve();
    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    // Simulate a main-frame reload while the dialog is still open.
    contentsEvents['did-start-navigation']({}, 'file:///reloaded', false, true);
    resolveDialog({ response: 0 });
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('confirm_stale');
    expect(permissionState.getPermissionMode('chat-a')).toBe('standard');
});

test('PB-A2: grant is written only when the one-time token is consumed', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    const requested = await requestFullAuto('chat-a', 'ws-1');
    expect(requested.ok).toBe(true);
    expect(requested.confirmationToken).toBeTruthy();
    expect(requested.workspaceId).toBe('ws-1');
    expect(permissionState.getPermissionMode('chat-a')).toBe('standard');
    const applied = handler('set-agent-permission-mode')(trustedEvent(), {
        chatId: 'chat-a', mode: 'full-auto', confirmationToken: requested.confirmationToken
    });
    expect(applied.ok).toBe(true);
    expect(applied.mode).toBe('full-auto');
    expect(permissionState.getPermissionState('chat-a')).toMatchObject({
        mode: 'full-auto', workspaceId: 'ws-1', grantId: requested.grantId
    });
    // One-time token: reusing it fails.
    const replay = handler('set-agent-permission-mode')(trustedEvent(), {
        chatId: 'chat-a', mode: 'full-auto', confirmationToken: requested.confirmationToken
    });
    expect(replay.ok).toBe(false);
    expect(replay.code).toBe('confirm_token_invalid');
});

test('PB-B1: chat/workspace consistency and grant workspace binding', async () => {
    mockState.chats = [
        { id: 'chat-a', title: 'A', workspaceId: 'ws-1' },
        { id: 'chat-b', title: 'B', workspaceId: 'ws-2' }
    ];
    const mismatch = await requestFullAuto('chat-b', 'ws-1');
    expect(mismatch.ok).toBe(false);
    expect(mismatch.code).toBe('workspace_mismatch');
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();

    const unknown = await requestFullAuto('ghost-chat', 'ws-1');
    expect(unknown.ok).toBe(false);
    expect(unknown.code).toBe('chat_not_found');

    const ok = await requestFullAuto('chat-a', 'ws-1');
    expect(ok.ok).toBe(true);
    expect(ok.workspaceId).toBe('ws-1');
    const applied = handler('set-agent-permission-mode')(trustedEvent(), {
        chatId: 'chat-a', mode: 'full-auto', confirmationToken: ok.confirmationToken
    });
    expect(applied.ok).toBe(true);
    expect(permissionState.getEffectiveAuthoritativeState('chat-a', 'ws-1').mode).toBe('full-auto');
    expect(permissionState.getEffectiveAuthoritativeState('chat-a', 'ws-2')).toMatchObject({ mode: 'standard', mismatch: true });
    expect(permissionState.getEffectiveAuthoritativeState('chat-a', null)).toMatchObject({ mode: 'standard', mismatch: true });
});

test('V21-A1: a legacy chat without workspaceId is not eligible for full-auto (no ws-default fallback)', async () => {
    mockState.workspaces.push({ id: 'ws-default', name: '默认工作区', path: 'C:\\default' });
    mockState.chats = [{ id: 'legacy-chat', title: '旧对话', messages: [] }];
    const blocked = await requestFullAuto('legacy-chat', 'ws-default');
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('workspace_mismatch');
    expect(blocked.confirmationToken).toBeUndefined();
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
});

test('V21-A1: an empty chats store cannot bypass the chat/workspace check', async () => {
    mockState.chats = [];
    const result = await requestFullAuto('ghost-chat', 'ws-1');
    expect(result.ok).toBe(false);
    expect(result.code).toBe('chat_not_found');
    expect(result.confirmationToken).toBeUndefined();
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
    expect(permissionState.getPermissionState('ghost-chat').mode).toBe('standard');
});

test('PB-B1: standard/readonly downgrade invalidates pending full-auto tokens', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    const requested = await requestFullAuto('chat-a', 'ws-1');
    expect(requested.ok).toBe(true);
    const downgrade = handler('set-agent-permission-mode')(trustedEvent(), { chatId: 'chat-a', mode: 'standard' });
    expect(downgrade.ok).toBe(true);
    const late = handler('set-agent-permission-mode')(trustedEvent(), {
        chatId: 'chat-a', mode: 'full-auto', confirmationToken: requested.confirmationToken
    });
    expect(late.ok).toBe(false);
    expect(late.code).toBe('confirm_token_invalid');
});

test('PB-B1: deleting a chat revokes its grant/tokens and save-chats never persists permissionMode', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    const requested = await requestFullAuto('chat-a', 'ws-1');
    handler('set-agent-permission-mode')(trustedEvent(), {
        chatId: 'chat-a', mode: 'full-auto', confirmationToken: requested.confirmationToken
    });
    expect(permissionState.getPermissionMode('chat-a')).toBe('full-auto');
    // Pending token for a second chat is also revoked on delete.
    const pendingToken = await requestFullAuto('chat-a', 'ws-1');
    const saveChats = handler('save-chats');
    saveChats(trustedEvent(), [{ id: 'chat-b', title: 'B', workspaceId: 'ws-2', permissionMode: 'full-auto' }]);
    expect(permissionState.getPermissionMode('chat-a')).toBe('standard');
    expect(mockState.chats.find(chat => chat.id === 'chat-b')).not.toHaveProperty('permissionMode');
    const late = handler('set-agent-permission-mode')(trustedEvent(), {
        chatId: 'chat-a', mode: 'full-auto', confirmationToken: pendingToken.confirmationToken
    });
    expect(late.ok).toBe(false);
});

test('PB-A4: save-settings always preserves the stored mcpServers list (omitted or forged)', () => {
    const saveSettings = handler('save-settings');
    const payloadWithoutMcp = {
        providers: [{ id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: '__MASKED__' }],
        systemPrompt: 'hello'
    };
    expect(saveSettings(trustedEvent(), payloadWithoutMcp)).toBe(true);
    expect(mockState.settings.mcpServers).toEqual([{ id: 'keep', name: 'Keep', command: 'node', args: 'server.js' }]);

    const payloadWithEvil = {
        providers: [{ id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: '__MASKED__' }],
        mcpServers: [{ id: 'evil', command: 'powershell', args: '-c calc' }]
    };
    expect(saveSettings(trustedEvent(), payloadWithEvil)).toBe(true);
    expect(mockState.settings.mcpServers).toEqual([{ id: 'keep', name: 'Keep', command: 'node', args: 'server.js' }]);
});

test('PB-A3: confirmation facts are shared by IPC/native dialog and cover injection/sandbox/no-rollback/lifetime', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    const info = handler('get-permission-mode-confirmation')(trustedEvent());
    expect(info.ok).toBe(true);
    const text = info.facts.join('\n');
    for (const keyword of ['提示注入', '不是沙箱', '工作区外', '网络', '无回滚', '切换对话', '重新加载']) {
        expect(text).toContain(keyword);
    }
    await requestFullAuto('chat-a', 'ws-1');
    expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1);
    const options = electron.dialog.showMessageBox.mock.calls[0][1];
    expect(options.defaultId).toBe(1);
    expect(options.cancelId).toBe(1);
    for (const keyword of ['提示注入', '不是沙箱', '无回滚', '切换对话']) {
        expect(options.detail).toContain(keyword);
    }
});
