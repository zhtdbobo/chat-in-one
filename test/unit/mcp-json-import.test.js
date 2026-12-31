// MCP traditional JSON import (zcode / Claude style) — parser + trusted IPC +
// encrypted credential conversion + native confirmation + zero secret leakage.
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
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-mcp-json-'));
    const handlers = new Map();
    const dialog = { showMessageBox: jest.fn(), showOpenDialog: jest.fn(), showSaveDialog: jest.fn() };
    return {
        __userData: userData,
        __handlers: handlers,
        dialog,
        app: {
            getPath: jest.fn(name => name === 'userData' ? userData : path.join(userData, name)),
            getAppPath: jest.fn(() => path.join(userData, 'app')),
            getVersion: jest.fn(() => 'mcp-json-test'),
            on: jest.fn(), once: jest.fn(), whenReady: jest.fn().mockResolvedValue(),
            quit: jest.fn(), isPackaged: false, commandLine: { appendSwitch: jest.fn() }
        },
        safeStorage: {
            isEncryptionAvailable: jest.fn(() => true),
            encryptString: jest.fn(value => Buffer.from('enc:' + String(value), 'utf8')),
            decryptString: jest.fn(buffer => buffer.toString('utf8').replace(/^enc:/, ''))
        },
        ipcMain: { handle: jest.fn((ch, fn) => handlers.set(ch, fn)), on: jest.fn() },
        BrowserWindow: jest.fn(),
        nativeTheme: { shouldUseDarkColors: false, on: jest.fn() },
        shell: { openExternal: jest.fn(), openPath: jest.fn() }
    };
});
jest.mock('electron-store', () => ({
    __esModule: true,
    default: class StoreUnavailable { constructor() { throw new Error('force SimpleStore'); } }
}));
jest.mock('../../src/js/main/window', () => ({
    updateTitlebarTheme: jest.fn(), setIsQuitting: jest.fn(), getIsQuitting: jest.fn(() => false),
    getMainWindow: jest.fn(() => null), createWindow: jest.fn(), createTray: jest.fn()
}));
jest.mock('../../src/js/main/updater', () => ({
    checkForUpdates: jest.fn(), installUpdate: jest.fn(), initAutoUpdater: jest.fn()
}));

const electron = require('electron');
const { initStore } = require('../../src/js/main/store');
const { setupIpcHandlers } = require('../../src/js/main/ipc');
const manager = require('../../src/js/main/mcp/manager');
const credentials = require('../../src/js/main/mcp/credentials');
const jsonImport = require('../../src/js/main/mcp/jsonImport');

const repoRoot = path.resolve(__dirname, '../..');
const trustedEvent = () => ({
    senderFrame: { url: pathToFileURL(path.join(repoRoot, 'index.html')).href, parent: null },
    sender: { getOwnerBrowserWindow: () => null }
});
const untrustedEvent = () => ({
    senderFrame: { url: 'https://evil.example/', parent: null },
    sender: { getOwnerBrowserWindow: () => null }
});
const handler = ch => electron.__handlers.get(ch);

const TOKEN = 'tok_unit_secret_' + 'A1B2C3';
const SEARCH_URL = 'https://search.604020.xyz/mcp';

let store;
beforeAll(async () => { store = await initStore(); setupIpcHandlers(); });
beforeEach(() => {
    store.set('settings', { theme: 'light', systemPrompt: 'test', providers: [], skills: [], mcpServers: [], agent: {} });
    store.set('chats', []);
    store.set('mcpCredentials', {});
    manager.resetMcpServerStatusForTests();
    electron.dialog.showMessageBox.mockReset();
});

describe('mcp/jsonImport pure parser & converter', () => {
    test('parses bare map { "my-mcp-server": { type:"http", url, headers } } exactly as zcode', () => {
        const text = JSON.stringify({ 'my-mcp-server': { type: 'http', url: SEARCH_URL, headers: { Authorization: 'Bearer ' + TOKEN } } });
        const parsed = jsonImport.parseMcpServersJson(text);
        expect(parsed.ok).toBe(true);
        expect(parsed.items).toHaveLength(1);
        const prep = jsonImport.prepareImportItems(parsed.items, [], {
            hasCredential: name => name === 'EXISTING', resolveCredential: () => ''
        });
        const item = prep[0];
        expect(item.ok).toBe(true);
        expect(item.name).toBe('my-mcp-server');
        expect(item.draft.transport).toBe('streamable-http');
        expect(item.draft.url).toBe(SEARCH_URL);
        expect(item.plaintextCount).toBe(1);
        const headerVal = item.draft.headers.Authorization;
        expect(headerVal).toMatch(/^Bearer \$\{credential:[A-Za-z_][A-Za-z0-9_]{0,63}\}$/);
        expect(JSON.stringify(item.draft)).not.toContain(TOKEN);
        expect(Object.values(item.credentialValues)).toEqual([TOKEN]);
    });

    test('supports mcpServers wrapper, JSON comments and trailing commas without breaking https:// URLs', () => {
        const text = [
            '{',
            '  // my servers list, trailing comma allowed',
            '  "mcpServers": {',
            '    "web-search": {',
            '      "type": "http",',
            '      "url": "https://example.com/mcp?next=https://a.b/", /* block comment */',
            '      "headers": { "X-Api-Key": "plain-key-value", },',
            '    },',
            '  }',
            '}'
        ].join('\n');
        const parsed = jsonImport.parseMcpServersJson(text);
        expect(parsed.ok).toBe(true);
        const prep = jsonImport.prepareImportItems(parsed.items, [], { hasCredential: () => false, resolveCredential: () => '' });
        expect(prep[0].draft.url).toBe('https://example.com/mcp?next=https://a.b/');
        expect(prep[0].draft.headers['X-Api-Key']).toMatch(/^\$\{credential:[A-Za-z0-9_]+\}$/);
        expect(Object.values(prep[0].credentialValues)).toEqual(['plain-key-value']);
    });

    test('stdio command/args/env supported; existing credential refs kept; sse rejected clearly', () => {
        const text = JSON.stringify({
            local_fs: { type: 'stdio', command: 'npx', args: ['-y', '@example/mcp-fs', 'D:\\data'], env: { API_TOKEN: 'env-secret-1', ALREADY: '${credential:EXISTING_REF}' } },
            legacy_sse: { type: 'sse', url: 'https://example.com/sse' }
        });
        const parsed = jsonImport.parseMcpServersJson(text);
        const prep = jsonImport.prepareImportItems(parsed.items, [], { hasCredential: () => false, resolveCredential: () => '' });
        expect(prep[0].ok).toBe(true);
        expect(prep[0].draft.command).toBe('npx');
        expect(prep[0].draft.args).toEqual(['-y', '@example/mcp-fs', 'D:\\data']);
        expect(prep[0].draft.env.ALREADY).toBe('${credential:EXISTING_REF}');
        expect(Object.values(prep[0].credentialValues)).toEqual(['env-secret-1']);
        expect(prep[1].ok).toBe(false);
        expect(prep[1].code).toBe('unsupported_transport');
    });
});

describe('MCP JSON import IPC (real handlers, encrypted safeStorage)', () => {
    test('handleTrusted only for preview and import', async () => {
        expect(() => handler('preview-mcp-servers-json')(untrustedEvent(), { json: '{}' })).toThrow(/Blocked IPC/);
        expect(() => handler('import-mcp-servers-json')(untrustedEvent(), { json: '{}' })).toThrow(/Blocked IPC/);
    });

    test('user bare JSON imports http server with plaintext Bearer stored as encrypted credential, never in config or response', async () => {
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const json = JSON.stringify({ 'my-mcp-server': { type: 'http', url: SEARCH_URL, headers: { Authorization: 'Bearer ' + TOKEN } } });
        const res = await handler('import-mcp-servers-json')(trustedEvent(), { json });
        expect(res.ok).toBe(true);
        expect(res.imported).toHaveLength(1);
        expect(res.failed).toHaveLength(0);

        const savedServers = store.get('settings').mcpServers;
        expect(savedServers).toHaveLength(1);
        expect(savedServers[0].transport).toBe('streamable-http');
        expect(savedServers[0].url).toBe(SEARCH_URL);
        expect(savedServers[0].headers.Authorization).toMatch(/^Bearer \$\{credential:/);
        expect(savedServers[0].headers.Authorization).not.toContain(TOKEN);
        expect(JSON.stringify(res)).not.toContain(TOKEN);
        expect(JSON.stringify(store.get('settings'))).not.toContain(TOKEN);

        const credName = res.imported[0].credentialNames[0];
        const storedCreds = store.get('mcpCredentials');
        expect(storedCreds[credName]).toMatch(/^safe:v1:/);
        expect(JSON.stringify(storedCreds)).not.toContain(TOKEN);
        expect(credentials.resolveCredential(credName)).toBe(TOKEN);
        // Confirmation dialog detail shows refs, not secret values
        const detail = String(electron.dialog.showMessageBox.mock.calls[0][1].detail || '');
        expect(detail).toContain('${credential:');
        expect(detail).not.toContain(TOKEN);

        // preview IPC also leaks no secret values
        const preview = handler('preview-mcp-servers-json')(trustedEvent(), { json });
        expect(preview.ok).toBe(true);
        expect(JSON.stringify(preview)).not.toContain(TOKEN);
    });

    test('re-import identical JSON dedupes serverName with _2 and reuses the identical stored credential name', async () => {
        electron.dialog.showMessageBox.mockResolvedValue({ response: 0 });
        const json = JSON.stringify({ 'my-mcp-server': { type: 'http', url: SEARCH_URL, headers: { Authorization: 'Bearer ' + TOKEN } } });
        const r1 = await handler('import-mcp-servers-json')(trustedEvent(), { json });
        const r2 = await handler('import-mcp-servers-json')(trustedEvent(), { json });
        expect(r1.imported).toHaveLength(1);
        expect(r2.imported).toHaveLength(1);
        expect(r2.imported[0].serverName).not.toBe(r1.imported[0].serverName);
        expect(r2.imported[0].credentialNames).toEqual(r1.imported[0].credentialNames);
        expect(Object.keys(store.get('mcpCredentials'))).toHaveLength(1);
        expect(store.get('settings').mcpServers).toHaveLength(2);
    });

    test('user cancelling native confirmation saves NEITHER server config NOR credential secret', async () => {
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const json = JSON.stringify({ 'my-mcp-server': { type: 'http', url: SEARCH_URL, headers: { Authorization: 'Bearer ' + TOKEN } } });
        const res = await handler('import-mcp-servers-json')(trustedEvent(), { json });
        expect(res.imported).toHaveLength(0);
        expect(res.failed).toHaveLength(1);
        expect(res.failed[0].code).toBe('confirm_cancelled');
        expect(store.get('settings').mcpServers).toHaveLength(0);
        expect(store.get('mcpCredentials')).toEqual({});
    });

    test('mixed batch continues past invalid entries and reports per-server failures redacted', async () => {
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const json = JSON.stringify({
            good_http: { type: 'http', url: SEARCH_URL, headers: { 'X-Key': TOKEN } },
            bad_sse: { type: 'sse', url: 'https://example.com/sse' },
            bad_scheme: { type: 'http', url: 'ftp://example.com/mcp' }
        });
        const res = await handler('import-mcp-servers-json')(trustedEvent(), { json });
        expect(res.ok).toBe(false);
        expect(res.imported).toHaveLength(1);
        expect(res.failed).toHaveLength(2);
        expect(store.get('settings').mcpServers).toHaveLength(1);
        expect(JSON.stringify(res)).not.toContain(TOKEN);
        const hVal = store.get('settings').mcpServers[0].headers['X-Key'];
        expect(hVal).toMatch(/^\$\{credential:/);
    });
});
