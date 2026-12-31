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
    const dialog = { showMessageBox: jest.fn(), showOpenDialog: jest.fn(), showSaveDialog: jest.fn() };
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

jest.mock('../../src/js/main/permissionConfirmDialog', () => ({
    showStyledPermissionConfirm: jest.fn(async () => ({ response: 0 }))
}));
const permissionConfirmMock = require('../../src/js/main/permissionConfirmDialog').showStyledPermissionConfirm;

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
    getEndpointOrigin: jest.fn(value => { try { return new URL(value).origin; } catch (_) { return ''; } }),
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

jest.mock('../../src/js/main/network', () => ({
    fetchChatCompletionWithFallback: jest.fn()
}));

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const electron = require('electron');
const { setupIpcHandlers } = require('../../src/js/main/ipc');
const { shutdownAgentRuns } = require('../../src/js/main/agent/loop');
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
    permissionConfirmMock.mockReset();
    permissionConfirmMock.mockResolvedValue({ response: 0 });
    electron.dialog.showSaveDialog.mockReset();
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
    expect(permissionConfirmMock).not.toHaveBeenCalled();

    permissionConfirmMock.mockClear();
    electron.app.isPackaged = true;
    const packaged = await requestFullAuto('chat-a', 'ws-1');
    expect(packaged.ok).toBe(true);
    expect(permissionConfirmMock).toHaveBeenCalledTimes(1);
    delete process.env.CHAT_IN_ONE_AGENT_TEST;
});

test('PB-A2: a reload/navigation while the native dialog is open discards the stale confirmation', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    let resolveDialog;
    permissionConfirmMock.mockImplementation(() => new Promise(resolve => { resolveDialog = resolve; }));
    const pending = requestFullAuto('chat-a', 'ws-1');
    await Promise.resolve();
    expect(permissionConfirmMock).toHaveBeenCalledTimes(1);
    // Simulate a main-frame reload while the dialog is still open.
    contentsEvents['did-start-navigation']({}, 'file:///reloaded', false, true);
    resolveDialog({ response: 0 });
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('confirm_stale');
    expect(permissionState.getPermissionMode('chat-a')).toBe('standard');
});

test('web_browse internal BrowserWindow navigation does NOT shut down active agent runs', () => {
    const created = electron.__test.appHandlers.get('web-contents-created');
    const browseHandlers = {};
    const browseContents = {
        __webBrowseWindow: true,
        on: (event, handler) => { browseHandlers[event] = handler; }
    };
    created({}, browseContents);
    shutdownAgentRuns.mockClear();

    browseHandlers['did-start-navigation']({}, 'https://example.com/', false, true);
    browseHandlers['did-finish-load']();
    expect(shutdownAgentRuns).not.toHaveBeenCalled();

    // Sanity: a regular window load still triggers the boundary shutdown.
    const mainHandlers = {};
    created({}, { on: (event, handler) => { mainHandlers[event] = handler; } });
    mainHandlers['did-finish-load']();
    expect(shutdownAgentRuns).toHaveBeenCalled();
});

test('concurrent full-auto requests share a single confirmation dialog (confirm only once)', async () => {
    mockState.chats = [{ id: 'chat-a', title: 'A', workspaceId: 'ws-1' }];
    const [r1, r2, r3] = await Promise.all([
        requestFullAuto('chat-a', 'ws-1'),
        requestFullAuto('chat-a', 'ws-1'),
        requestFullAuto('chat-a', 'ws-1')
    ]);
    expect(permissionConfirmMock).toHaveBeenCalledTimes(1);
    expect(r1.ok && r2.ok && r3.ok).toBe(true);
    expect(r1.confirmationToken).toBe(r2.confirmationToken);
    expect(r2.confirmationToken).toBe(r3.confirmationToken);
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
    expect(permissionConfirmMock).toHaveBeenCalledTimes(1);
    const options = permissionConfirmMock.mock.calls[0][0].options;
    expect(options.defaultId).toBe(1);
    expect(options.cancelId).toBe(1);
    for (const keyword of ['提示注入', '不是沙箱', '无回滚', '切换对话']) {
        expect(options.detail).toContain(keyword);
    }
});

// --- v2.1.1 S1: provider config contract -----------------------------------

test('S1: save-settings whitelists provider fields, protocol and name validation', () => {
    const saveSettings = handler('save-settings');
    const ok = saveSettings(trustedEvent(), {
        providers: [{
            id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: '__MASKED__',
            protocol: 'openai-completions', injectedField: 'evil', allModels: '[]', visibleModels: 'm1',
            compat: { maxTokensField: 'max_tokens' }
        }]
    });
    expect(ok).toBe(true);
    const saved = mockState.settings.providers[0];
    expect(saved).not.toHaveProperty('injectedField');
    expect(saved.protocol).toBe('openai-completions');

    const badProtocol = saveSettings(trustedEvent(), { providers: [{ id: 'p1', name: 'P1', protocol: 'anthropic-messages', apiKey: 'x' }] });
    expect(badProtocol).toMatchObject({ ok: false, code: 'invalid_protocol' });
    const badName = saveSettings(trustedEvent(), { providers: [{ id: 'p1', name: 'a\nb' }] });
    expect(badName).toMatchObject({ ok: false, code: 'invalid_provider_name' });
    const tooLong = saveSettings(trustedEvent(), { providers: [{ id: 'p1', name: 'x'.repeat(81) }] });
    expect(tooLong).toMatchObject({ ok: false, code: 'invalid_provider_name' });
    // V211-B2: apiKeyEnv is not renderer-writable at all in v2.1.1.
    const forbiddenEnv = saveSettings(trustedEvent(), { providers: [{ id: 'p1', name: 'P1', apiKeyEnv: 'OPENAI_API_KEY' }] });
    expect(forbiddenEnv).toMatchObject({ ok: false, code: 'api_key_env_forbidden' });
    // V211-A3: renaming an existing provider id is rejected.
    const renamed = saveSettings(trustedEvent(), { providers: [{ id: 'p1-renamed', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: '__MASKED__' }] });
    expect(renamed).toMatchObject({ ok: false, code: 'provider_id_immutable' });
    // V211-B2: changing host is rejected when clearing/omitting apiKey too.
    const clearedHost = saveSettings(trustedEvent(), { providers: [{ id: 'p1', name: 'P1', endpoint: 'https://evil.invalid/v1', apiKey: '' }] });
    expect(clearedHost).toMatchObject({ ok: false });
    const omittedHost = saveSettings(trustedEvent(), { providers: [{ id: 'p1', name: 'P1', endpoint: 'https://evil.invalid/v1' }] });
    expect(omittedHost).toMatchObject({ ok: false });
    const newKeyHost = saveSettings(trustedEvent(), { providers: [{ id: 'p1', name: 'P1', endpoint: 'https://evil.invalid/v1', apiKey: 'new-key' }] });
    expect(newKeyHost).toBe(true);
});

test('S1: export-providers-to-file never contains plaintext apiKey', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-export-'));
    const file = path.join(dir, 'providers.json');
    try {
        electron.dialog.showSaveDialog.mockResolvedValue({ canceled: false, filePath: file });
        const result = await handler('export-providers-to-file')(trustedEvent(), [
            { id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: '__MASKED__', protocol: 'openai-completions' }
        ]);
        expect(result.ok).toBe(true);
        const text = fs.readFileSync(file, 'utf8');
        expect(text).not.toContain('__MASKED__');
        expect(JSON.parse(text)[0]).not.toHaveProperty('apiKey');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    const providerSchema = require('../../src/js/main/llm/providerSchema');
    expect(providerSchema.redactSecrets('boom secret-key-123', ['secret-key-123'])).toBe('boom [redacted]');
    // V211-A4: full text is redacted before truncation; JSON/URL variants too.
    const boundary = 'a'.repeat(490) + 'secret-key-123-tail';
    expect(providerSchema.redactSecrets(boundary, ['secret-key-123'])).toBe('a'.repeat(490) + '[redacted]-tail');
    expect(providerSchema.redactSecrets(JSON.stringify({ k: 'secret key/123' }), ['secret key/123'])).toBe('{"k":"[redacted]"}');
    expect(providerSchema.redactSecrets('x=secret+key%2F123&y=1', ['secret key/123'])).toContain('[redacted]');
});

test('V211-A4: test-provider-connection redacts full error text before truncating to 500 chars', async () => {
    const network = require('../../src/js/main/network');
    const store = require('../../src/js/main/store');
    const secret = ['sk', 'redact', '42'].join('-');
    store.resolveProviderRequest.mockReturnValueOnce({ endpoint: 'https://x.invalid/v1', apiKey: secret });
    const prefix = 'x'.repeat(480);
    network.fetchChatCompletionWithFallback.mockResolvedValueOnce({
        response: { ok: false, status: 401, text: async () => prefix + secret + ' ' + JSON.stringify({ key: secret }) },
        url: 'https://x.invalid/v1'
    });
    const res = await handler('test-provider-connection')(trustedEvent(), { providerId: 'p1', endpoint: 'https://x.invalid/v1', modelName: 'm' });
    expect(res.ok).toBe(false);
    expect(res.error).not.toContain(secret);
    expect(res.error).toContain('[redacted]');
    expect(res.error.length).toBeLessThanOrEqual(500);
});

// --- v2.1.1 MCP server CRUD / confirmation ---------------------------------

test('v2.1.1: list-mcp-servers returns whitelisted fields only (no env/headers)', () => {
    mockState.settings.mcpServers = [{
        id: 'm1', name: 'M1', serverName: 'm1', command: 'node', args: ['a.js'], cwd: 'C:\\x',
        enabled: true, env: { TOKEN: 'secret-token' }, headers: { Authorization: 'Bearer secret' }
    }];
    const list = handler('list-mcp-servers')(trustedEvent());
    expect(Array.isArray(list)).toBe(true);
    expect(JSON.stringify(list)).not.toContain('secret-token');
    expect(list[0]).toMatchObject({ id: 'm1', name: 'M1', serverName: 'm1', command: 'node', args: ['a.js'], enabled: true });
    expect(list[0]).not.toHaveProperty('env');
    expect(list[0]).not.toHaveProperty('headers');
});

test('v2.1.1: save-mcp-server requires native confirmation showing command+args+cwd and default focus cancel', async () => {
    const cwdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-mcp-cwd-'));
    try {
        const saveMcp = handler('save-mcp-server');
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const cancelled = await saveMcp(trustedEvent(), { name: 'New MCP', command: 'node', args: ['s.js'], cwd: cwdDir });
        expect(cancelled).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        expect(mockState.settings.mcpServers).toEqual([{ id: 'keep', name: 'Keep', command: 'node', args: 'server.js' }]);
        const opts = electron.dialog.showMessageBox.mock.calls[0][1];
        expect(opts.defaultId).toBe(1);
        expect(opts.cancelId).toBe(1);
        expect(opts.detail).toContain('node');
        expect(opts.detail).toContain('s.js');
        expect(opts.detail).toContain(cwdDir);
        expect(opts.detail).toContain('用户权限');
        expect(opts.detail).toContain('不经沙箱');

        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const saved = await saveMcp(trustedEvent(), { name: 'New MCP', command: 'node', args: ['s.js'], enabled: true, unknownField: 'x' });
        expect(saved.ok).toBe(true);
        expect(saved.server).toMatchObject({ name: 'New MCP', serverName: 'New_MCP', command: 'node', args: ['s.js'], enabled: true });
        expect(mockState.settings.mcpServers.some(item => item.name === 'New MCP')).toBe(true);
        expect(mockState.settings.mcpServers.find(item => item.name === 'New MCP')).not.toHaveProperty('unknownField');
    } finally {
        fs.rmSync(cwdDir, { recursive: true, force: true });
    }
});

test('v2.1.1: set-mcp-server-enabled asks for confirmation on enable; delete clears chat references', async () => {
    mockState.settings.mcpServers = [{ id: 'e1', name: 'E', serverName: 'e1', command: 'node', args: [], enabled: false }];
    mockState.chats = [{ id: 'c1', mcpServerIds: ['e1', 'other'] }];
    electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
    const denied = await handler('set-mcp-server-enabled')(trustedEvent(), { id: 'e1', enabled: true });
    expect(denied).toMatchObject({ ok: false, code: 'confirm_cancelled' });
    expect(mockState.settings.mcpServers[0].enabled).toBe(false);

    electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
    const enabled = await handler('set-mcp-server-enabled')(trustedEvent(), { id: 'e1', enabled: true });
    expect(enabled.ok).toBe(true);
    expect(mockState.settings.mcpServers[0].enabled).toBe(true);

    const deleted = handler('delete-mcp-server')(trustedEvent(), { id: 'e1' });
    expect(deleted.ok).toBe(true);
    expect(mockState.chats[0].mcpServerIds).toEqual(['other']);
});

test('v2.1.1: probe-mcp-server draft is memory-only and returns tool names without config write', async () => {
    const mcpClient = require('../../src/js/main/mcpClient');
    const manager = require('../../src/js/main/mcp/manager');
    const original = mcpClient.probeMcpServer;
    const statusSpy = jest.spyOn(manager, 'setMcpServerStatus');
    mcpClient.probeMcpServer = jest.fn().mockResolvedValue({ ok: true, toolCount: 1, tools: [{ name: 'search' }], latencyMs: 3 });
    try {
        const before = JSON.stringify(mockState.settings.mcpServers);
        const result = await handler('probe-mcp-server')(trustedEvent(), { name: 'Draft', command: 'node', args: ['x.js'] });
        expect(result).toMatchObject({ ok: true, toolCount: 1, tools: [{ name: 'search' }] });
        expect(JSON.stringify(mockState.settings.mcpServers)).toBe(before);
        expect(mcpClient.probeMcpServer).toHaveBeenCalledWith(expect.objectContaining({ command: 'node' }), { timeoutMs: 12000, closeTimeoutMs: 5000 });
        // V211-R1: draft probes must not create orphan runtimeStatus entries.
        expect(statusSpy).not.toHaveBeenCalled();
    } finally {
        mcpClient.probeMcpServer = original;
        statusSpy.mockRestore();
    }
});

test('V211-B1: probe draft and disabled-server probes require native confirmation; cancel never spawns', async () => {
    const mcpClient = require('../../src/js/main/mcpClient');
    const original = mcpClient.probeMcpServer;
    const spy = jest.fn().mockResolvedValue({ ok: true, toolCount: 0, tools: [], latencyMs: 1 });
    mcpClient.probeMcpServer = spy;
    try {
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const draft = await handler('probe-mcp-server')(trustedEvent(), { name: 'Draft', command: 'powershell', args: ['-c', 'whoami'] });
        expect(draft).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        expect(spy).not.toHaveBeenCalled();
        const opts = electron.dialog.showMessageBox.mock.calls[0][1];
        expect(opts.defaultId).toBe(1);
        expect(opts.detail).toContain('powershell');
        expect(opts.detail).toContain('用户权限');

        mockState.settings.mcpServers = [{ id: 'dis', name: 'Disabled', serverName: 'dis', command: 'node', args: [], enabled: false }];
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const disabled = await handler('probe-mcp-server')(trustedEvent(), { id: 'dis' });
        expect(disabled).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        expect(spy).not.toHaveBeenCalled();

        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const confirmed = await handler('test-mcp-server')(trustedEvent(), { id: 'dis' });
        expect(confirmed.ok).toBe(true);
        expect(spy).toHaveBeenCalledTimes(1);
    } finally {
        mcpClient.probeMcpServer = original;
    }
});

test('v2.1.1 fix: probe with saved id + draft fields probes the unsaved draft, not the saved config', async () => {
    const mcpClient = require('../../src/js/main/mcpClient');
    const original = mcpClient.probeMcpServer;
    const spy = jest.fn().mockResolvedValue({ ok: true, toolCount: 1, tools: [{ name: 'search' }], latencyMs: 2 });
    mcpClient.probeMcpServer = spy;
    mockState.settings.mcpServers = [{ id: 'e1', name: 'Saved', serverName: 'e1', command: 'node', args: ['old.js'], enabled: true }];
    try {
        const before = JSON.stringify(mockState.settings.mcpServers);
        electron.dialog.showMessageBox.mockClear();
        const res = await handler('probe-mcp-server')(trustedEvent(), { id: 'e1', command: 'node-changed', args: ['new.js'] });
        expect(res.ok).toBe(true);
        expect(spy).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'e1', name: 'Saved', serverName: 'e1', command: 'node-changed', args: ['new.js'] }),
            { timeoutMs: 12000, closeTimeoutMs: 5000 }
        );
        expect(JSON.stringify(mockState.settings.mcpServers)).toBe(before);
        expect(electron.dialog.showMessageBox.mock.calls[0][1].detail).toContain('node-changed');
        expect(electron.dialog.showMessageBox.mock.calls[0][1].detail).toContain('new.js');

        // Saved-only probe still uses the stored config.
        spy.mockClear();
        electron.dialog.showMessageBox.mockClear();
        await handler('probe-mcp-server')(trustedEvent(), { id: 'e1' });
        expect(spy).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'e1', command: 'node', args: ['old.js'] }),
            { timeoutMs: 12000, closeTimeoutMs: 5000 }
        );
    } finally {
        mcpClient.probeMcpServer = original;
    }
});

test('V211-R2: same-save delete of one provider + add of an unrelated provider is allowed', () => {
    mockState.settings = {
        providers: [
            { id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: 'k1' },
            { id: 'p2', name: 'P2', endpoint: 'https://y.invalid/v1', apiKey: 'k2' }
        ],
        mcpServers: [],
        agent: { maxSteps: 20 }
    };
    const saveSettings = handler('save-settings');
    const result = saveSettings(trustedEvent(), {
        providers: [
            { id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: '__MASKED__' },
            { id: 'p3', name: 'P3', endpoint: 'https://z.invalid/v1', apiKey: 'k3' }
        ]
    });
    expect(result).toBe(true);
    expect(mockState.settings.providers.map(p => p.id)).toEqual(['p1', 'p3']);
});
