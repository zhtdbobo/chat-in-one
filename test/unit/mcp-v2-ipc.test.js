// v2.3 M2: MCP IPC — schema v2 fields + native confirmation (URL/refs),
// write-only credentials IPC, waiting-credentials status, credential cleanup.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

jest.setTimeout(30000);

jest.mock('electron', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-mcp-v2-'));
    const handlers = new Map();
    const onHandlers = new Map();
    const dialog = {
        showMessageBox: jest.fn(),
        showOpenDialog: jest.fn(),
        showSaveDialog: jest.fn()
    };
    return {
        __userData: userData,
        __handlers: handlers,
        __onHandlers: onHandlers,
        dialog,
        app: {
            getPath: jest.fn(name => name === 'userData' ? userData : path.join(userData, name)),
            getVersion: jest.fn(() => 'mcp-v2-test'),
            on: jest.fn(),
            once: jest.fn(),
            whenReady: jest.fn().mockResolvedValue(),
            quit: jest.fn(),
            isPackaged: false,
            commandLine: { appendSwitch: jest.fn() }
        },
        safeStorage: {
            isEncryptionAvailable: jest.fn(() => true),
            encryptString: jest.fn(value => Buffer.from('enc:' + String(value), 'utf8')),
            decryptString: jest.fn(buffer => buffer.toString('utf8').replace(/^enc:/, ''))
        },
        ipcMain: {
            handle: jest.fn((channel, handler) => { handlers.set(channel, handler); }),
            on: jest.fn((channel, handler) => { onHandlers.set(channel, handler); })
        },
        BrowserWindow: jest.fn(),
        nativeTheme: { shouldUseDarkColors: false, on: jest.fn() },
        shell: { openExternal: jest.fn(), openPath: jest.fn() }
    };
});
jest.mock('electron-store', () => ({
    __esModule: true,
    default: class StoreUnavailable {
        constructor() { throw new Error('electron-store disabled in test; forcing SimpleStore'); }
    }
}));
jest.mock('../../src/js/main/window', () => ({
    updateTitlebarTheme: jest.fn(),
    setIsQuitting: jest.fn(),
    getIsQuitting: jest.fn(() => false),
    getMainWindow: jest.fn(() => null),
    createWindow: jest.fn(),
    createTray: jest.fn()
}));
jest.mock('../../src/js/main/updater', () => ({
    checkForUpdates: jest.fn(),
    installUpdate: jest.fn(),
    initAutoUpdater: jest.fn()
}));

const electron = require('electron');
const { initStore, getStore } = require('../../src/js/main/store');
const { setupIpcHandlers } = require('../../src/js/main/ipc');
const manager = require('../../src/js/main/mcp/manager');
const credentials = require('../../src/js/main/mcp/credentials');
const mcpClient = require('../../src/js/main/mcpClient');

const repoRoot = path.resolve(__dirname, '../..');
const trustedEvent = () => ({
    senderFrame: { url: pathToFileURL(path.join(repoRoot, 'index.html')).href, parent: null },
    sender: { getOwnerBrowserWindow: () => null }
});
const untrustedEvent = () => ({
    senderFrame: { url: 'https://evil.example/page', parent: null },
    sender: { getOwnerBrowserWindow: () => null }
});

function handler(channel) {
    const fn = electron.__handlers.get(channel);
    if (typeof fn !== 'function') throw new Error('missing IPC handler ' + channel);
    return fn;
}

let store;
const REF = name => '${credential:' + name + '}';
const TOKEN_VALUE = 'ghp' + '_ipc_secret_token';

const baseSettings = () => ({
    theme: 'light',
    systemPrompt: 'mcp v2 test',
    providers: [],
    skills: [],
    mcpServers: [],
    agent: { version: 1, maxSteps: 20, llmRetryMax: 2 }
});

beforeAll(async () => {
    store = await initStore();
    setupIpcHandlers();
});

beforeEach(() => {
    store.set('settings', JSON.parse(JSON.stringify(baseSettings())));
    store.set('chats', []);
    store.set('mcpCredentials', {});
    manager.resetMcpServerStatusForTests();
    electron.dialog.showMessageBox.mockReset();
});

describe('v2.3 M2 MCP credentials IPC', () => {
    test('save/list/clear are write-only: list returns names only, values stay encrypted in main process', async () => {
        const save = handler('save-mcp-credentials');
        const saved = save(trustedEvent(), { credentials: { GITHUB_TOKEN: TOKEN_VALUE, MCP_TOKEN: 'mcp-token-value' } });
        expect(saved.ok).toBe(true);
        expect(saved.names.sort()).toEqual(['GITHUB_TOKEN', 'MCP_TOKEN']);
        expect(JSON.stringify(saved)).not.toContain(TOKEN_VALUE);
        expect(JSON.stringify(saved)).not.toContain('mcp-token-value');
        const stored = store.get('mcpCredentials');
        expect(stored.GITHUB_TOKEN).toMatch(/^safe:v1:/);
        expect(stored.GITHUB_TOKEN).not.toContain(TOKEN_VALUE);

        const listed = handler('list-mcp-credentials')(trustedEvent());
        expect(listed).toEqual({
            ok: true,
            credentials: [
                { name: 'GITHUB_TOKEN', hasValue: true },
                { name: 'MCP_TOKEN', hasValue: true }
            ]
        });
        expect(JSON.stringify(listed)).not.toContain(TOKEN_VALUE);
        expect(credentials.resolveCredential('GITHUB_TOKEN')).toBe(TOKEN_VALUE);

        const cleared = handler('clear-mcp-credential')(trustedEvent(), { name: 'MCP_TOKEN' });
        expect(cleared).toMatchObject({ ok: true, removed: true });
        expect(store.get('mcpCredentials').MCP_TOKEN).toBeUndefined();
        expect(handler('clear-mcp-credential')(trustedEvent(), { name: 'bad-name' }).ok).toBe(false);
        expect(handler('clear-mcp-credential')(trustedEvent(), { name: '' }).ok).toBe(false);
    });

    test('credential IPC channels are handleTrusted only', () => {
        for (const channel of ['list-mcp-credentials', 'save-mcp-credentials', 'clear-mcp-credential']) {
            expect(() => handler(channel)(untrustedEvent(), {})).toThrow(/Blocked IPC from untrusted sender/);
        }
        const ipcSource = fs.readFileSync(path.join(repoRoot, 'src/js/main/ipc.js'), 'utf8');
        for (const channel of ['list-mcp-credentials', 'save-mcp-credentials', 'clear-mcp-credential']) {
            expect(ipcSource).toContain("handleTrusted('" + channel + "'");
        }
        const preloadSource = fs.readFileSync(path.join(repoRoot, 'preload.js'), 'utf8');
        for (const api of ['listMcpCredentials', 'saveMcpCredentials', 'clearMcpCredential']) {
            expect(preloadSource).toContain(api + ':');
        }
    });
});

describe('v2.3 M2 save-mcp-server v2 (Streamable HTTP + credentials)', () => {
    test('native confirmation shows URL + header/credential reference names, never secret values; saves encrypted credentials', async () => {
        const saveMcp = handler('save-mcp-server');
        const payload = {
            name: 'Remote MCP', serverName: 'remote_ns', transport: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            headers: { Authorization: 'Bearer ' + REF('MCP_TOKEN') },
            credentials: { MCP_TOKEN: TOKEN_VALUE },
            enabled: true
        };
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const cancelled = await saveMcp(trustedEvent(), payload);
        expect(cancelled).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        expect(store.get('settings').mcpServers).toHaveLength(0);
        expect(store.get('mcpCredentials')).toEqual({});
        const opts = electron.dialog.showMessageBox.mock.calls[0][1];
        expect(opts.buttons).toEqual(['确认', '取消']);
        expect(opts.defaultId).toBe(1);
        expect(opts.cancelId).toBe(1);
        expect(opts.detail).toContain('https://mcp.example.com/mcp');
        expect(opts.detail).toContain('MCP_TOKEN');
        expect(opts.detail).toContain('Authorization');
        expect(opts.detail).not.toContain(TOKEN_VALUE);

        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const saved = await saveMcp(trustedEvent(), payload);
        expect(saved.ok).toBe(true);
        expect(saved.server).toMatchObject({
            name: 'Remote MCP', serverName: 'remote_ns', transport: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            headerRefs: { Authorization: 'Bearer ' + REF('MCP_TOKEN') },
            credentialRefs: [{ name: 'MCP_TOKEN', hasValue: true }],
            toolLoading: 'eager'
        });
        expect(saved.server).not.toHaveProperty('headers');
        expect(JSON.stringify(saved)).not.toContain(TOKEN_VALUE);

        const storedServer = store.get('settings').mcpServers[0];
        expect(storedServer.transport).toBe('streamable-http');
        expect(storedServer.headers).toEqual({ Authorization: 'Bearer ' + REF('MCP_TOKEN') });
        expect(JSON.stringify(storedServer)).not.toContain(TOKEN_VALUE);
        expect(store.get('mcpCredentials').MCP_TOKEN).toMatch(/^safe:v1:/);

        const visible = handler('get-settings')(trustedEvent());
        expect(JSON.stringify(visible)).not.toContain(TOKEN_VALUE);
        expect(visible.mcpServers[0].headerRefs).toEqual({ Authorization: 'Bearer ' + REF('MCP_TOKEN') });
        expect(visible).not.toHaveProperty('mcpCredentials');

        const listed = handler('list-mcp-servers')(trustedEvent());
        expect(listed[0]).toMatchObject({
            id: saved.server.id, transport: 'streamable-http', url: 'https://mcp.example.com/mcp', status: 'unverified',
            credentialRefs: [{ name: 'MCP_TOKEN', hasValue: true }]
        });
        expect(JSON.stringify(listed)).not.toContain(TOKEN_VALUE);
    });

    test('plaintext env/headers are rejected before any native confirmation', async () => {
        const saveMcp = handler('save-mcp-server');
        const before = electron.dialog.showMessageBox.mock.calls.length;
        expect(await saveMcp(trustedEvent(), {
            name: 'Bad', serverName: 'bad_ns', transport: 'streamable-http',
            url: 'https://example.com/mcp', headers: { Authorization: 'Bearer plaintext-token' }
        })).toMatchObject({ ok: false, code: 'invalid_headers' });
        expect(await saveMcp(trustedEvent(), {
            name: 'Bad2', command: 'node', args: [], env: { GITHUB_TOKEN: 'ghp_plaintext' }
        })).toMatchObject({ ok: false, code: 'invalid_env' });
        expect(await saveMcp(trustedEvent(), {
            name: 'Bad3', transport: 'streamable-http', url: 'ftp://example.com/mcp'
        })).toMatchObject({ ok: false, code: 'invalid_url' });
        expect(electron.dialog.showMessageBox.mock.calls.length).toBe(before);
        expect(store.get('settings').mcpServers).toHaveLength(0);
    });

    test('enable confirmation for a remote server shows the URL', async () => {
        store.set('settings', {
            ...baseSettings(),
            mcpServers: [{
                id: 'r1', name: 'Remote', serverName: 'remote', transport: 'streamable-http',
                url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ' + REF('MCP_TOKEN') },
                enabled: false
            }]
        });
        store.set('mcpCredentials', { MCP_TOKEN: 'safe:v1:AAAA' });
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const denied = await handler('set-mcp-server-enabled')(trustedEvent(), { id: 'r1', enabled: true });
        expect(denied).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        const opts = electron.dialog.showMessageBox.mock.calls[0][1];
        expect(opts.detail).toContain('https://mcp.example.com/mcp');
        expect(opts.detail).toContain('Authorization');
        expect(opts.detail).not.toContain(TOKEN_VALUE);

        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const enabled = await handler('set-mcp-server-enabled')(trustedEvent(), { id: 'r1', enabled: true });
        expect(enabled.ok).toBe(true);
        expect(store.get('settings').mcpServers[0].enabled).toBe(true);
    });
});

describe('v2.3 M2 waiting-credentials + probe + cleanup', () => {
    test('missing credential → waiting-credentials status; probe returns MCP_CREDENTIALS_UNAVAILABLE; saving credential clears the state', async () => {
        store.set('settings', {
            ...baseSettings(),
            mcpServers: [{
                id: 'w1', name: 'Waiting', serverName: 'waiting_ns', transport: 'stdio',
                command: 'node', args: [], env: { GITHUB_TOKEN: REF('GITHUB_TOKEN') }, enabled: true
            }]
        });
        let listed = handler('list-mcp-servers')(trustedEvent());
        expect(listed[0]).toMatchObject({
            id: 'w1', status: 'waiting-credentials', missingCredentials: ['GITHUB_TOKEN'],
            envRefs: { GITHUB_TOKEN: REF('GITHUB_TOKEN') },
            credentialRefs: [{ name: 'GITHUB_TOKEN', hasValue: false }]
        });

        const originalProbe = mcpClient.probeMcpServer;
        const probeSpy = jest.fn(originalProbe);
        mcpClient.probeMcpServer = probeSpy;
        try {
            electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
            const probed = await handler('probe-mcp-server')(trustedEvent(), { id: 'w1' });
            expect(probed).toMatchObject({ ok: false, code: 'MCP_CREDENTIALS_UNAVAILABLE', missing: ['GITHUB_TOKEN'] });
            expect(probeSpy).toHaveBeenCalledTimes(1);
        } finally {
            mcpClient.probeMcpServer = originalProbe;
        }
        listed = handler('list-mcp-servers')(trustedEvent());
        expect(listed[0]).toMatchObject({ status: 'waiting-credentials', errorCode: 'MCP_CREDENTIALS_UNAVAILABLE' });

        const savedCredential = handler('save-mcp-credentials')(trustedEvent(), { credentials: { GITHUB_TOKEN: TOKEN_VALUE } });
        expect(savedCredential.ok).toBe(true);
        listed = handler('list-mcp-servers')(trustedEvent());
        expect(listed[0].status).toBe('unverified');
        expect(listed[0].missingCredentials).toBeUndefined();
        expect(listed[0].credentialRefs).toEqual([{ name: 'GITHUB_TOKEN', hasValue: true }]);
        expect(JSON.stringify(listed)).not.toContain(TOKEN_VALUE);
    });

    test('draft probe can use memory-only draft credentials (never stored)', async () => {
        const originalProbe = mcpClient.probeMcpServer;
        const spy = jest.fn().mockResolvedValue({ ok: true, toolCount: 1, tools: [{ name: 'echo' }], latencyMs: 2 });
        mcpClient.probeMcpServer = spy;
        try {
            electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
            const result = await handler('probe-mcp-server')(trustedEvent(), {
                name: 'Draft', serverName: 'draft_ns', transport: 'stdio', command: 'node', args: [],
                env: { GITHUB_TOKEN: REF('GITHUB_TOKEN') },
                credentials: { GITHUB_TOKEN: TOKEN_VALUE }
            });
            expect(result.ok).toBe(true);
            expect(spy).toHaveBeenCalledTimes(1);
            const [serverArg, optionsArg] = spy.mock.calls[0];
            expect(serverArg.env).toEqual({ GITHUB_TOKEN: REF('GITHUB_TOKEN') });
            expect(typeof optionsArg.credentialResolver).toBe('function');
            expect(optionsArg.credentialResolver('GITHUB_TOKEN')).toBe(TOKEN_VALUE);
            expect(JSON.stringify(optionsArg)).not.toContain(TOKEN_VALUE);
            // draft credentials are memory-only
            expect(store.get('mcpCredentials')).toEqual({});
            expect(store.get('settings').mcpServers).toHaveLength(0);
            const opts = electron.dialog.showMessageBox.mock.calls[0][1];
            expect(opts.detail).not.toContain(TOKEN_VALUE);
        } finally {
            mcpClient.probeMcpServer = originalProbe;
        }
    });

    test('deleting a server clears credentials no other server references; shared credentials stay', () => {
        store.set('settings', {
            ...baseSettings(),
            mcpServers: [
                { id: 'a', name: 'A', serverName: 'a', command: 'node', args: [], env: { SHARED: REF('SHARED'), ONLY_A: REF('ONLY_A') }, enabled: true },
                { id: 'b', name: 'B', serverName: 'b', command: 'node', args: [], env: { SHARED: REF('SHARED') }, enabled: true }
            ]
        });
        handler('save-mcp-credentials')(trustedEvent(), { credentials: { SHARED: 'shared-value', ONLY_A: 'only-a-value' } });
        expect(store.get('mcpCredentials')).toHaveProperty('SHARED');
        expect(store.get('mcpCredentials')).toHaveProperty('ONLY_A');
        const deleted = handler('delete-mcp-server')(trustedEvent(), { id: 'a' });
        expect(deleted.ok).toBe(true);
        expect(store.get('mcpCredentials')).toHaveProperty('SHARED');
        expect(store.get('mcpCredentials')).not.toHaveProperty('ONLY_A');
    });
});
