// v2.1.1 凭据与配置契约（S1）+ MCP 可用性 独立验收（测试工程师）。
// 与客户端开发的单测不同：这里用真实 Store(SimpleStore) + 真实 ipc.js 注册 + 真实回环 HTTP /
// 真实 stdio MCP 子进程，从产品验收口径验证：
//   S1：save-settings provider 白名单/校验/端点规范化、__MASKED__ 恢复与换 host 拒绝、
//       provider id 不可变、apiKeyEnv 禁用（V211-B2）、get-settings 脱敏与 hasKey、
//       导出无明文 apiKey、错误脱敏（含截断边界/JSON 转义/表单编码）；
//   MCP：schema/manager 边界（cwd 校验/控制字符）、CRUD/启用/删除/探活 IPC 全部原生确认
//       （V211-B1 草稿与已存/禁用 id 均需确认，取消不 spawn）、草稿不落盘、
//       per-server 失败隔离、跨服务器同名工具保留并可调用、cwd 透传、displayArgs 限长、
//       mcpToolPolicy 清理。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

jest.setTimeout(30000);

jest.mock('electron', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v211-accept-'));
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
            getPath: jest.fn((name) => name === 'userData' ? userData : path.join(userData, name)),
            getVersion: jest.fn(() => 'v211-accept'),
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
        constructor() { throw new Error('electron-store disabled in acceptance test; forcing SimpleStore'); }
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
const {
    initStore,
    getStore,
    resolveApiKey,
    resolveStoredProvider,
    resolveProviderRequestFromSettings,
    normalizeAgentSettings,
    DEFAULT_AGENT_SETTINGS
} = require('../../src/js/main/store');
const { setupIpcHandlers } = require('../../src/js/main/ipc');
const providerSchema = require('../../src/js/main/llm/providerSchema');
const mcpSchema = require('../../src/js/main/mcp/schema');
const mcpManager = require('../../src/js/main/mcp/manager');
const mcpClient = require('../../src/js/main/mcpClient');
const mcpBridge = require('../../src/js/main/agent/tools/mcpBridge');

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
let tmpRoot;
let tmpCwd;
let fakeMcpScript;
let fakeMcpSource;

const baseSettings = () => ({
    theme: 'light',
    systemPrompt: 'acceptance system prompt',
    providers: [
        { id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: '', models: 'm1', visibleModels: 'm1' }
    ],
    skills: [],
    mcpServers: [],
    agent: { version: 1, maxSteps: 20 }
});

function seedSettings(settings) {
    store.set('settings', JSON.parse(JSON.stringify(settings)));
}
function seedChats(chats) {
    store.set('chats', JSON.parse(JSON.stringify(chats)));
}
function storedSettings() {
    return JSON.parse(JSON.stringify(store.get('settings')));
}
function storedServer(id) {
    return storedSettings().mcpServers.find(s => s.id === id);
}

const FAKE_MCP_SERVER_SOURCE = `'use strict';
// Fake MCP stdio server for v2.1.1 acceptance tests. argv[2] = mode, argv[3] = label.
const mode = process.argv[2] || 'std';
const label = process.argv[3] || 'X';
const PROTOCOL_VERSION = '2025-03-26';
const send = (message) => { try { process.stdout.write(JSON.stringify(message) + '\\n'); } catch (error) {} };
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
const toolsOf = () => {
    const base = [
        { name: 'search', description: 'search tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
        { name: 'echo', description: 'echo tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
        { name: 'where', description: 'returns process.cwd()', inputSchema: { type: 'object', properties: {} } }
    ];
    if (mode === 'dup') return [...base, { name: 'search', description: 'duplicate search', inputSchema: { type: 'object' } }];
    return base;
};
if (mode === 'hang') {
    // Never answer JSON-RPC; exits on its own so a failed close cannot orphan it.
    setTimeout(() => process.exit(0), 2500);
    process.stdin.resume();
} else {
    process.stdin.setEncoding('utf8');
    let buffer = '';
    const handle = (message) => {
        const method = message && message.method;
        const isRequest = message && Object.prototype.hasOwnProperty.call(message, 'id');
        if (!isRequest) return;
        if (method === 'initialize') {
            reply(message.id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp-' + label, version: '1.0.0' } });
            return;
        }
        if (method === 'ping') { reply(message.id, {}); return; }
        if (method === 'tools/list') { reply(message.id, { tools: toolsOf() }); return; }
        if (method === 'tools/call') {
            const params = message.params || {};
            const name = String(params.name || '');
            const args = params.arguments || {};
            const text = name === 'where'
                ? 'CWD:' + process.cwd()
                : 'FAKE:' + label + ':' + name + ':' + String(args.text === undefined ? '' : args.text);
            reply(message.id, { content: [{ type: 'text', text }], isError: false });
            return;
        }
        fail(message.id, -32601, 'Method not found: ' + String(method));
    };
    process.stdin.on('data', (chunk) => {
        buffer += chunk;
        let index;
        while ((index = buffer.indexOf('\\n')) >= 0) {
            const line = buffer.slice(0, index).replace(/\\r$/, '');
            buffer = buffer.slice(index + 1);
            if (!line.trim()) continue;
            let message;
            try { message = JSON.parse(line); } catch (error) { continue; }
            handle(message);
        }
    });
    process.stdin.on('end', () => process.exit(0));
}
`;

beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v211-files-'));
    tmpCwd = path.join(tmpRoot, 'mcp-cwd');
    fs.mkdirSync(tmpCwd, { recursive: true });
    fakeMcpScript = path.join(tmpRoot, 'fake-mcp-v211.cjs');
    fakeMcpSource = FAKE_MCP_SERVER_SOURCE;
    fs.writeFileSync(fakeMcpScript, fakeMcpSource);
    store = await initStore();
    setupIpcHandlers();
});

beforeEach(() => {
    electron.dialog.showMessageBox.mockReset();
    electron.dialog.showMessageBox.mockResolvedValue({ response: 0 });
    electron.dialog.showSaveDialog.mockReset();
    mcpManager.resetMcpServerStatusForTests();
    seedSettings(baseSettings());
    seedChats([]);
});

afterAll(async () => {
    try { await mcpClient.cleanupMcpClients(); } catch (_) { /* ignore */ }
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    try { fs.rmSync(electron.__userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

describe('v2.1.1 S1：provider 配置契约（真实 store + 真实 ipc）', () => {
    test('save-settings：白名单丢弃未知字段、规范化端点/数组，密钥加密存储且 get-settings 只回掩码+hasKey', () => {
        const saveSettings = handler('save-settings');
        const secret = 'key-alpha-0001';
        const ok = saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{
                id: 'p1', name: '  Provider One  ', endpoint: 'https://api.example.com/v1/#frag',
                apiKey: secret, protocol: 'openai-completions',
                allModels: '[]', visibleModels: ['m1', 'm2'], models: 'm1,m2',
                compat: { maxTokensField: 'max_tokens' }, defaults: { temperature: 0.2 },
                injected: 'evil', hasKey: true
            }]
        });
        expect(ok).toBe(true);
        const saved = storedSettings().providers[0];
        expect(saved.name).toBe('Provider One');
        expect(saved.endpoint).toBe('https://api.example.com/v1');
        expect(saved.visibleModels).toBe('m1, m2');
        expect(saved.protocol).toBe('openai-completions');
        expect(saved.compat).toEqual({ maxTokensField: 'max_tokens' });
        expect(saved.defaults).toEqual({ temperature: 0.2 });
        expect(saved).not.toHaveProperty('injected');
        expect(saved).not.toHaveProperty('hasKey');
        expect(saved).not.toHaveProperty('apiKeyEnv');
        expect(saved.apiKey).not.toBe(secret);
        expect(saved.apiKey.startsWith('safe:v1:')).toBe(true);
        expect(resolveApiKey('p1')).toBe(secret);

        const visible = handler('get-settings')(trustedEvent());
        expect(visible.providers[0].apiKey).toBe('__MASKED__');
        expect(visible.providers[0].hasKey).toBe(true);
        expect(JSON.stringify(visible)).not.toContain(secret);

        // 渲染层把 get-settings 结果（含 __MASKED__ 与 hasKey）原样保存回去：密钥不丢、hasKey 不落盘。
        const roundtrip = JSON.parse(JSON.stringify(visible));
        roundtrip.providers[0].anotherInjected = 'x';
        expect(saveSettings(trustedEvent(), roundtrip)).toBe(true);
        const after = storedSettings().providers[0];
        expect(after.apiKey).toBe(saved.apiKey);
        expect(resolveApiKey('p1')).toBe(secret);
        expect(after).not.toHaveProperty('hasKey');
        expect(after).not.toHaveProperty('anotherInjected');
    });

    test('save-settings：非法 provider 字段被拒绝且不改动已存设置（protocol/name/apiKeyEnv/重复 id/endpoint/类型）', () => {
        const saveSettings = handler('save-settings');
        const seed = baseSettings();
        seed.providers[0].apiKey = 'safe:v1:' + Buffer.from('enc:key-original-0002').toString('base64');
        seedSettings(seed);
        const before = JSON.stringify(storedSettings());
        const attempt = (provider, extra = {}) => saveSettings(trustedEvent(), { ...baseSettings(), ...extra, providers: [provider] });

        expect(attempt({ id: 'p1', name: 'P1', protocol: 'anthropic-messages' })).toMatchObject({ ok: false, code: 'invalid_protocol' });
        expect(attempt({ id: 'p1', name: 'a\nb' })).toMatchObject({ ok: false, code: 'invalid_provider_name' });
        expect(attempt({ id: 'p1', name: 'x'.repeat(81) })).toMatchObject({ ok: false, code: 'invalid_provider_name' });
        expect(attempt({ id: 'p1', name: '   ' })).toMatchObject({ ok: false, code: 'invalid_provider_name' });
        // V211-B2：渲染层不可写 apiKeyEnv（任何非空值都拒绝，不再是格式校验）
        expect(attempt({ id: 'p1', name: 'P1', apiKeyEnv: 'OPENAI_API_KEY' })).toMatchObject({ ok: false, code: 'api_key_env_forbidden' });
        expect(attempt({ id: 'p1', name: 'P1', apiKeyEnv: '1BAD' })).toMatchObject({ ok: false, code: 'api_key_env_forbidden' });
        expect(attempt({ id: 'p1', name: 'P1', apiKey: 123 })).toMatchObject({ ok: false, code: 'invalid_api_key' });
        expect(attempt({ id: 'p1', name: 'P1', compat: [] })).toMatchObject({ ok: false, code: 'invalid_provider' });
        expect(attempt({ id: 'p1', name: 'P1', allModels: 5 })).toMatchObject({ ok: false, code: 'invalid_provider' });
        expect(attempt({ id: 'p1', name: 'P1', endpoint: 'ftp://bad.example/v1' })).toMatchObject({ ok: false });
        expect(attempt({ id: 'p1', name: 'P1', endpoint: 'ftp://bad.example/v1' }).error).toContain('Invalid API endpoint');
        expect(attempt({ id: '  ', name: 'P1' })).toMatchObject({ ok: false, code: 'invalid_provider_id' });
        expect(saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{ id: 'dup', name: 'A' }, { id: 'dup', name: 'B' }]
        })).toMatchObject({ ok: false, code: 'duplicate_provider_id' });
        expect(saveSettings(trustedEvent(), { ...baseSettings(), providers: 'not-an-array' })).toMatchObject({ ok: false, error: 'Invalid settings payload' });
        expect(JSON.stringify(storedSettings())).toBe(before);

        // 边界值：name 80 字、空 protocol 被移除、空 apiKeyEnv 被丢弃（空串不是凭据引用）。
        const boundary = saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{ id: 'p1', name: 'x'.repeat(80), protocol: '', apiKeyEnv: '', endpoint: 'https://api.example.com/v1' }]
        });
        expect(boundary).toBe(true);
        const saved = storedSettings().providers[0];
        expect(saved.name).toHaveLength(80);
        expect(saved).not.toHaveProperty('protocol');
        expect(saved).not.toHaveProperty('apiKeyEnv');
    });

    test('save-settings：__MASKED__ 同源恢复、换 host 必须重输（清空 key 也不能绕过）；新 key 重新加密', () => {
        const saveSettings = handler('save-settings');
        const seed = baseSettings();
        seed.providers[0].apiKey = 'safe:v1:' + Buffer.from('enc:key-host-secret-0003').toString('base64');
        seedSettings(seed);
        const masked = (endpoint, extra = {}) => saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{ id: 'p1', name: 'P1', endpoint, apiKey: '__MASKED__', ...extra }]
        });

        expect(masked('https://evil.example.com/v1')).toMatchObject({ ok: false, error: 'Changing a provider host requires re-entering its API key' });
        expect(storedSettings().providers[0].endpoint).toBe('https://api.example.com/v1');

        // V211-B2：省略 apiKey（清空旧 key）并换 host 同样拒绝
        const clearedHost = saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{ id: 'p1', name: 'P1', endpoint: 'https://evil.example.com/v1' }]
        });
        expect(clearedHost).toMatchObject({ ok: false, error: 'Changing a provider host requires re-entering its API key' });
        expect(resolveApiKey('p1')).toBe('key-host-secret-0003');

        expect(masked('https://api.example.com/v2')).toBe(true);
        expect(storedSettings().providers[0].endpoint).toBe('https://api.example.com/v2');
        expect(resolveApiKey('p1')).toBe('key-host-secret-0003');

        expect(masked('https://new.example.com/v1', { apiKey: 'key-new-0004' })).toBe(true);
        expect(storedSettings().providers[0].endpoint).toBe('https://new.example.com/v1');
        expect(storedSettings().providers[0].apiKey.startsWith('safe:v1:')).toBe(true);
        expect(resolveApiKey('p1')).toBe('key-new-0004');

        // 同 host 清空 key 允许（显式删除凭据）
        const sameHostCleared = saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{ id: 'p1', name: 'P1', endpoint: 'https://new.example.com/v1' }]
        });
        expect(sameHostCleared).toBe(true);
        expect(storedSettings().providers[0].apiKey || '').toBe('');
        expect(resolveApiKey('p1')).toBe('');
    });

    test('V211-A3：已有 provider id 不可改（改名/删旧建新同单拒绝），先删后增允许', () => {
        const saveSettings = handler('save-settings');
        seedSettings({
            ...baseSettings(),
            providers: [
                { id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: 'key-immutable-0005' },
                { id: 'p2', name: 'P2', endpoint: 'https://p2.example.com/v1', apiKey: 'key-immutable-0006' }
            ]
        });
        const before = JSON.stringify(storedSettings());

        const renamed = saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{ id: 'p1-renamed', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: '__MASKED__' }]
        });
        expect(renamed).toMatchObject({ ok: false, code: 'provider_id_immutable' });
        expect(JSON.stringify(storedSettings())).toBe(before);

        // 只增不改：允许
        const added = saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [
                { id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: '__MASKED__' },
                { id: 'p2', name: 'P2', endpoint: 'https://p2.example.com/v1', apiKey: '__MASKED__' },
                { id: 'p3', name: 'P3', endpoint: 'https://p3.example.com/v1', apiKey: 'key-immutable-0007' }
            ]
        });
        expect(added).toBe(true);
        expect(storedSettings().providers.map(p => p.id)).toEqual(['p1', 'p2', 'p3']);

        // 先删除 p3，再新增 p4：允许
        expect(saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [
                { id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: '__MASKED__' },
                { id: 'p2', name: 'P2', endpoint: 'https://p2.example.com/v1', apiKey: '__MASKED__' }
            ]
        })).toBe(true);
        expect(saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [
                { id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: '__MASKED__' },
                { id: 'p2', name: 'P2', endpoint: 'https://p2.example.com/v1', apiKey: '__MASKED__' },
                { id: 'p4', name: 'P4', endpoint: 'https://p4.example.com/v1', apiKey: 'key-immutable-0008' }
            ]
        })).toBe(true);
        expect(storedSettings().providers.map(p => p.id)).toEqual(['p1', 'p2', 'p4']);
    });

    test('V211-B2：apiKeyEnv 仅主进程禁用——遗留存储值不参与解析、get-settings 白名单剥离、只回 hasKey', () => {
        process.env.CHAT_IN_ONE_ACCEPT_ENV = 'env-key-0009';
        try {
            seedSettings({
                ...baseSettings(),
                providers: [
                    { id: 'pEnv', name: 'Env', endpoint: 'https://env.example.com/v1', apiKeyEnv: 'CHAT_IN_ONE_ACCEPT_ENV' },
                    { id: 'pSaved', name: 'Saved', endpoint: 'https://saved.example.com/v1', apiKey: 'saved-key-0010', apiKeyEnv: 'CHAT_IN_ONE_ACCEPT_ENV', injected: 'evil' },
                    { id: 'pMissing', name: 'Missing', endpoint: 'https://m.example.com/v1', apiKeyEnv: 'CHAT_IN_ONE_ACCEPT_UNSET_ENV' }
                ]
            });
            // 遗留存储的 apiKeyEnv 不再作为环境变量后备
            expect(resolveStoredProvider('pEnv')).toEqual({ error: 'Missing apiKey' });
            expect(resolveStoredProvider('pSaved')).toEqual({ endpoint: 'https://saved.example.com/v1', apiKey: 'saved-key-0010' });
            expect(resolveStoredProvider('pMissing')).toEqual({ error: 'Missing apiKey' });
            expect(resolveProviderRequestFromSettings(storedSettings(), { providerId: 'pEnv', endpoint: 'https://env.example.com/v1', apiKey: '__MASKED__' }))
                .toEqual({ error: 'Missing apiKey' });
            expect(resolveProviderRequestFromSettings(storedSettings(), { providerId: 'pEnv', endpoint: 'https://other.example.com/v1', apiKey: '__MASKED__' }))
                .toEqual({ error: 'API endpoint does not match the saved provider' });
            expect(resolveProviderRequestFromSettings(storedSettings(), { providerId: 'pEnv', endpoint: 'https://any.example.com/v1', apiKey: 'draft-key-0011' }))
                .toEqual({ endpoint: 'https://any.example.com/v1', apiKey: 'draft-key-0011' });

            const visible = handler('get-settings')(trustedEvent());
            const byId = Object.fromEntries(visible.providers.map(p => [p.id, p]));
            expect(byId.pEnv).not.toHaveProperty('apiKeyEnv');
            expect(byId.pEnv.hasKey).toBe(false);
            expect(byId.pSaved).not.toHaveProperty('apiKeyEnv');
            expect(byId.pSaved).not.toHaveProperty('injected');
            expect(byId.pSaved.hasKey).toBe(true);
            expect(byId.pSaved.apiKey).toBe('__MASKED__');
            expect(byId.pMissing.hasKey).toBe(false);
            expect(JSON.stringify(visible)).not.toContain('env-key-0009');
            expect(JSON.stringify(visible)).not.toContain('saved-key-0010');

            // save-settings 拒绝渲染层写入 apiKeyEnv；空串不视为引用，被白名单丢弃
            expect(handler('save-settings')(trustedEvent(), {
                ...baseSettings(),
                providers: [{ id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKeyEnv: 'CHAT_IN_ONE_ACCEPT_ENV' }]
            })).toMatchObject({ ok: false, code: 'api_key_env_forbidden' });
            seedSettings(baseSettings());
            expect(handler('save-settings')(trustedEvent(), {
                ...baseSettings(),
                providers: [{ id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: 'key-after-env-0012', apiKeyEnv: '' }]
            })).toBe(true);
            expect(storedSettings().providers[0]).not.toHaveProperty('apiKeyEnv');
        } finally {
            delete process.env.CHAT_IN_ONE_ACCEPT_ENV;
        }
    });

    test('导出默认不含明文 apiKey（按白名单输出）；redactSecrets 覆盖明文/URL 编码/表单编码/JSON 转义', async () => {
        const saveSettings = handler('save-settings');
        saveSettings(trustedEvent(), {
            ...baseSettings(),
            providers: [{ id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: 'key-export-0013' }]
        });
        const exportFile = path.join(tmpRoot, 'providers-export.json');
        electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: exportFile });
        const result = await handler('export-providers-to-file')(trustedEvent(), [
            { id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', apiKey: '__MASKED__', protocol: 'openai-completions', hasKey: true, injected: 'evil' },
            { id: 'p2', name: 'P2', endpoint: 'https://x.invalid/v1', apiKey: 'key-draft-0014', apiKeyEnv: 'OPENAI_API_KEY', extra: 'drop' }
        ]);
        expect(result).toMatchObject({ ok: true, filePath: exportFile });
        const text = fs.readFileSync(exportFile, 'utf8');
        expect(text).not.toContain('__MASKED__');
        expect(text).not.toContain('key-export-0013');
        expect(text).not.toContain('key-draft-0014');
        expect(text).not.toContain('hasKey');
        expect(text).not.toContain('apiKeyEnv');
        expect(text).not.toContain('injected');
        const parsed = JSON.parse(text);
        expect(parsed).toHaveLength(2);
        expect(parsed[0]).not.toHaveProperty('apiKey');
        expect(parsed[1]).not.toHaveProperty('apiKey');
        expect(parsed[0].protocol).toBe('openai-completions');
        expect(parsed[1].endpoint).toBe('https://x.invalid/v1');

        electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true });
        expect(await handler('export-providers-to-file')(trustedEvent(), [{ id: 'p1', name: 'P1' }])).toEqual({ ok: false, canceled: true });
        expect(await handler('export-providers-to-file')(trustedEvent(), [])).toMatchObject({ ok: false, error: 'No providers to export' });

        expect(providerSchema.redactSecrets('boom key-plain-0015 and key-plain-0015', ['key-plain-0015'])).toBe('boom [redacted] and [redacted]');
        const slashSecret = 'key/slash+plus 0016';
        expect(providerSchema.redactSecrets('url ' + encodeURIComponent(slashSecret), [slashSecret])).toBe('url [redacted]');
        expect(providerSchema.redactSecrets('form ' + new URLSearchParams({ k: slashSecret }).toString().slice(2), [slashSecret])).toBe('form [redacted]');
        const quoted = 'key-"q"\\b-0017';
        expect(providerSchema.redactSecrets('json ' + JSON.stringify({ v: quoted }), [quoted])).toBe('json {"v":"[redacted]"}');
        expect(providerSchema.redactSecrets('short abc stays', ['abc'])).toBe('short abc stays');
        expect(providerSchema.redactSecrets(null, ['x'])).toBe('');
    });

    test('错误脱敏：test-provider-connection / summarize-chat / fetch-provider-models 不回显 key（含截断边界与编码变体）', async () => {
        let server = null;
        const seenAuth = [];
        const liveKey = 'key-redact-"live" 0018';
        try {
            server = http.createServer((req, res) => {
                const auth = String(req.headers.authorization || '');
                const token = auth.replace(/^Bearer\s+/i, '');
                seenAuth.push(token);
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    // 长 key 场景把回显推到 500 字符截断边界，验证先脱敏后截断（V211-A4）。
                    pad: 'x'.repeat(token === liveKey ? 480 : 10),
                    plain: token,
                    encoded: encodeURIComponent(token),
                    form: new URLSearchParams({ k: token }).toString().slice(2),
                    escaped: token
                }));
            });
            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
            seedSettings({
                ...baseSettings(),
                providers: [{ id: 'pErr', name: 'Err', endpoint, apiKey: 'safe:v1:' + Buffer.from('enc:' + liveKey).toString('base64') }]
            });

            const tested = await handler('test-provider-connection')(trustedEvent(), { providerId: 'pErr', endpoint, apiKey: '__MASKED__', modelName: 'm1' });
            expect(tested).toMatchObject({ ok: false, status: 401 });
            // 先脱敏后截断：500 字符边界可能截断到 "[redacted]" 中间，但密钥任何变体都不得出现。
            expect(tested.error).not.toContain('key-redact');
            expect(tested.error).not.toContain(encodeURIComponent(liveKey));
            expect(tested.error).not.toContain(new URLSearchParams({ k: liveKey }).toString().slice(2));
            expect(tested.error.length).toBeLessThanOrEqual(500);

            const summarized = await handler('summarize-chat')(trustedEvent(), { providerId: 'pErr', endpoint, apiKey: '__MASKED__', modelName: 'm1', messages: [{ role: 'user', content: 'hi' }] });
            expect(summarized).toMatchObject({ ok: false, status: 401 });
            expect(summarized.error).toContain('[redacted]');
            expect(summarized.error).not.toContain('key-redact');
            expect(summarized.error.length).toBeLessThanOrEqual(800);

            const draftKey = 'key-draft-err-0019';
            const draftTested = await handler('test-provider-connection')(trustedEvent(), { endpoint, apiKey: draftKey, modelName: 'm1' });
            expect(draftTested).toMatchObject({ ok: false, status: 401 });
            expect(draftTested.error).not.toContain(draftKey);
            expect(draftTested.error).toContain('[redacted]');
            // 草稿 key 不落盘
            expect(storedSettings().providers[0].apiKey).not.toContain(draftKey);
            expect(resolveApiKey('pErr')).toBe(liveKey);

            const models = await handler('fetch-provider-models')(trustedEvent(), { providerId: 'pErr', endpoint, apiKey: '__MASKED__' });
            expect(models).toMatchObject({ ok: false });
            expect(String(models.error)).not.toContain(liveKey);
            expect(seenAuth.every(token => token === liveKey || token === draftKey)).toBe(true);
        } finally {
            if (server) await new Promise(resolve => server.close(resolve));
        }
    });
});

describe('v2.1.1 MCP：schema / manager / IPC CRUD 与探活', () => {
    test('schema：旧 args 逗号字符串只读归一、serverName 派生/去重、白名单公开视图与保存校验边界（含 cwd/控制字符）', () => {
        const normalized = mcpSchema.normalizeMcpServers([
            { id: 'a', name: 'My Server', command: 'node', args: 'x.js, --flag', env: { TOKEN: 'secret' }, headers: { Authorization: 'Bearer s' } },
            { id: 'b', name: 'My Server', command: 'node', args: ['y.js'] }
        ]);
        expect(normalized[0].args).toEqual(['x.js', '--flag']);
        expect(normalized[0].serverName).toBe('My_Server');
        expect(normalized[0].enabled).toBe(true);
        expect(normalized[0].transport).toBe('stdio');
        expect(normalized[1].serverName).toBe('My_Server_2');
        const pub = mcpSchema.toPublicMcpServer(normalized[0]);
        expect(pub).not.toHaveProperty('env');
        expect(pub).not.toHaveProperty('headers');
        expect(pub.args).toEqual(['x.js', '--flag']);
        expect(mcpSchema.publicMcpServerList([{ id: 'a', name: 'A', command: 'node', args: 'x,y', env: { K: 'v' } }])[0]).not.toHaveProperty('env');

        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], serverName: 'bad name' }).code).toBe('invalid_server_name');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: 'x,y' }).code).toBe('invalid_args');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: '   ', args: [] }).code).toBe('invalid_command');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node\nrm -rf', args: [] }).code).toBe('invalid_command');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: ['a\nb'] }).code).toBe('invalid_args');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], cwd: 'C:\\x\u0001y' }).code).toBe('invalid_cwd');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], cwd: 'relative\\dir' }).code).toBe('invalid_cwd');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], cwd: path.join(tmpRoot, 'missing-dir') }).code).toBe('invalid_cwd');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], cwd: tmpCwd }).ok).toBe(true);
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], transport: 'sse' }).code).toBe('invalid_transport');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], transport: 'streamable-http' }).code).toBe('invalid_url');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: Array.from({ length: 101 }, (_, i) => 'a' + i) }).code).toBe('invalid_args');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: ['x'.repeat(1001)] }).code).toBe('invalid_args');
        expect(mcpSchema.validateMcpServerInput({ name: 'x'.repeat(81), command: 'node', args: [] }).code).toBe('invalid_name');
        expect(mcpSchema.validateMcpServerInput({ name: 'a\u0001b', command: 'node', args: [] }).code).toBe('invalid_name');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], serverName: 'a'.repeat(33) }).code).toBe('invalid_server_name');
        expect(mcpSchema.validateMcpServerInput({ name: 'A', command: 'node', args: [], serverName: 'a'.repeat(32) }).ok).toBe(true);

        const list = [{ id: 'x', name: 'X', serverName: 'dup', transport: 'stdio', command: 'node', args: [], cwd: '', enabled: true }];
        expect(mcpSchema.validateMcpServerInput({ name: 'B', command: 'node', args: [], serverName: 'DUP' }, null, list).code).toBe('server_name_taken');
        const ok = mcpSchema.validateMcpServerInput({ name: 'B', command: 'node', args: ['x'], unknownField: 'evil' }, null, list);
        expect(ok.ok).toBe(true);
        expect(ok.server).not.toHaveProperty('unknownField');
        const edit = mcpSchema.validateMcpServerInput({ id: 'x', command: 'node2', unknownField: 'evil' }, list[0], list);
        expect(edit.ok).toBe(true);
        expect(edit.server).toMatchObject({ id: 'x', name: 'X', serverName: 'dup', command: 'node2', args: [], enabled: true });
        expect(edit.server).not.toHaveProperty('unknownField');
    });

    test('manager：保存/编辑/删除/禁用写回真实 store，删除与禁用清理 chat.mcpServerIds', () => {
        seedSettings({
            ...baseSettings(),
            mcpServers: [{ id: 'e1', name: 'E', serverName: 'e1', command: 'node', args: [], enabled: true }]
        });
        seedChats([
            { id: 'c1', mcpServerIds: ['e1', 'other'] },
            { id: 'c2', mcpServerIds: ['other'] },
            { id: 'c3' }
        ]);
        const saved = mcpManager.saveMcpServer({ name: 'New One', command: 'node', args: ['s.js'] });
        expect(saved.ok).toBe(true);
        expect(saved.server.id).toMatch(/^mcp-[0-9a-f]+$/);
        expect(saved.server.serverName).toBe('New_One');
        expect(storedSettings().mcpServers).toHaveLength(2);
        expect(storedSettings().mcpServers.find(s => s.id === saved.server.id).args).toEqual(['s.js']);

        const edited = mcpManager.saveMcpServer({ id: saved.server.id, command: 'node2', args: ['t.js'] });
        expect(edited.ok).toBe(true);
        expect(edited.server.id).toBe(saved.server.id);
        expect(edited.server.serverName).toBe('New_One');
        expect(edited.server.command).toBe('node2');
        expect(mcpManager.saveMcpServer({ id: 'missing', name: 'X', command: 'node', args: [] }).code).toBe('not_found');

        // 禁用清引用
        const disabled = mcpManager.setMcpServerEnabled('e1', false);
        expect(disabled.ok).toBe(true);
        expect(storedSettings().mcpServers.find(s => s.id === 'e1').enabled).toBe(false);
        expect(store.get('chats').find(c => c.id === 'c1').mcpServerIds).toEqual(['other']);
        expect(store.get('chats').find(c => c.id === 'c2').mcpServerIds).toEqual(['other']);

        // 启用（无确认参数）返回 requiresConfirm 且不写入
        const needsConfirm = mcpManager.setMcpServerEnabled('e1', true);
        expect(needsConfirm).toMatchObject({ ok: true, requiresConfirm: true });
        expect(storedSettings().mcpServers.find(s => s.id === 'e1').enabled).toBe(false);
        const enabled = mcpManager.setMcpServerEnabled('e1', true, { confirmed: true });
        expect(enabled.ok).toBe(true);
        expect(storedSettings().mcpServers.find(s => s.id === 'e1').enabled).toBe(true);

        // 删除清引用并保留 settings 其他键
        store.set('chats', [{ id: 'c1', mcpServerIds: ['e1', 'other'] }]);
        const deleted = mcpManager.deleteMcpServer('e1');
        expect(deleted.ok).toBe(true);
        expect(storedSettings().mcpServers.some(s => s.id === 'e1')).toBe(false);
        expect(storedSettings().theme).toBe('light');
        expect(store.get('chats')[0].mcpServerIds).toEqual(['other']);
        expect(mcpManager.deleteMcpServer('e1').code).toBe('not_found');
    });

    test('list-mcp-servers / save-mcp-server：字段白名单、原生确认默认取消、取消不落盘、确认后保存且未知字段丢弃', async () => {
        seedSettings({
            ...baseSettings(),
            mcpServers: [{
                id: 'keep', name: 'Keep', command: 'node', args: 'server.js', cwd: tmpCwd,
                env: { TOKEN: 'secret-token' }, headers: { Authorization: 'Bearer secret-header' }, injected: 'x'
            }]
        });
        const listed = handler('list-mcp-servers')(trustedEvent());
        expect(Array.isArray(listed)).toBe(true);
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({ id: 'keep', name: 'Keep', serverName: 'Keep', command: 'node', args: ['server.js'], cwd: tmpCwd, enabled: true, status: 'unverified' });
        expect(listed[0]).not.toHaveProperty('env');
        expect(listed[0]).not.toHaveProperty('headers');
        expect(JSON.stringify(listed)).not.toContain('secret-token');
        expect(JSON.stringify(listed)).not.toContain('secret-header');

        const saveMcp = handler('save-mcp-server');
        const payload = { name: 'New MCP', command: 'node', args: ['s.js', '--flag'], cwd: tmpCwd, enabled: true, unknownField: 'evil' };
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const cancelled = await saveMcp(trustedEvent(), payload);
        expect(cancelled).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        expect(storedSettings().mcpServers).toHaveLength(1);
        expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1);
        const opts = electron.dialog.showMessageBox.mock.calls[0][1];
        expect(opts.buttons).toEqual(['确认', '取消']);
        expect(opts.defaultId).toBe(1);
        expect(opts.cancelId).toBe(1);
        expect(opts.detail).toContain('"node"');
        expect(opts.detail).toContain('"s.js"');
        expect(opts.detail).toContain('"--flag"');
        expect(opts.detail).toContain(tmpCwd);
        expect(opts.detail).toContain('本地命令将以你的用户权限运行，不经沙箱');
        expect(opts.message).toContain('New MCP');

        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const saved = await saveMcp(trustedEvent(), payload);
        expect(saved.ok).toBe(true);
        expect(saved.server).toMatchObject({ name: 'New MCP', serverName: 'New_MCP', command: 'node', args: ['s.js', '--flag'], cwd: tmpCwd, enabled: true });
        const storedNew = storedServer(saved.server.id);
        expect(storedNew).not.toHaveProperty('unknownField');
        expect(storedNew.env).toEqual({});
        expect(storedNew.headers).toEqual({});
        expect(storedNew).not.toHaveProperty('injected');
        expect(mcpManager.listMcpServers().find(s => s.id === saved.server.id).status).toBe('unverified');

        // 编辑同样需要确认；取消不改变已存配置
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const editCancelled = await saveMcp(trustedEvent(), { id: saved.server.id, command: 'node-changed' });
        expect(editCancelled).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        expect(storedServer(saved.server.id).command).toBe('node');
        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const edited = await saveMcp(trustedEvent(), { id: saved.server.id, command: 'node-changed' });
        expect(edited.ok).toBe(true);
        expect(edited.server).toMatchObject({ id: saved.server.id, command: 'node-changed', serverName: 'New_MCP', args: ['s.js', '--flag'] });
        expect(await saveMcp(trustedEvent(), { id: 'missing-id', name: 'X', command: 'node' })).toMatchObject({ ok: false, code: 'not_found' });

        // 校验失败不弹原生确认框
        const dialogCallsBefore = electron.dialog.showMessageBox.mock.calls.length;
        expect(await saveMcp(trustedEvent(), { name: 'Bad', command: '', args: [] })).toMatchObject({ ok: false, code: 'invalid_command' });
        expect(await saveMcp(trustedEvent(), { name: 'Bad', command: 'node', args: 'x,y' })).toMatchObject({ ok: false, code: 'invalid_args' });
        expect(await saveMcp(trustedEvent(), { name: 'Bad', command: 'node', args: [], serverName: 'bad name' })).toMatchObject({ ok: false, code: 'invalid_server_name' });
        expect(await saveMcp(trustedEvent(), { name: 'Dup', command: 'node', args: [], serverName: 'new_mcp' })).toMatchObject({ ok: false, code: 'server_name_taken' });
        expect(await saveMcp(trustedEvent(), { name: 'BadCwd', command: 'node', args: [], cwd: 'relative' })).toMatchObject({ ok: false, code: 'invalid_cwd' });
        expect(electron.dialog.showMessageBox.mock.calls.length).toBe(dialogCallsBefore);
    });

    test('set-mcp-server-enabled / delete-mcp-server：启用需确认、禁用直接生效并清引用、删除清引用', async () => {
        seedSettings({
            ...baseSettings(),
            mcpServers: [
                { id: 'e1', name: 'E1', serverName: 'e1', command: 'node', args: ['a.js'], enabled: false },
                { id: 'e2', name: 'E2', serverName: 'e2', command: 'node', args: ['b.js'], enabled: true }
            ]
        });
        seedChats([{ id: 'c1', mcpServerIds: ['e1', 'e2'] }]);
        const setEnabled = handler('set-mcp-server-enabled');

        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
        const denied = await setEnabled(trustedEvent(), { id: 'e1', enabled: true });
        expect(denied).toMatchObject({ ok: false, code: 'confirm_cancelled' });
        expect(storedServer('e1').enabled).toBe(false);
        expect(electron.dialog.showMessageBox.mock.calls[0][1].detail).toContain('a.js');
        expect(electron.dialog.showMessageBox.mock.calls[0][1].detail).toContain('不经沙箱');

        electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 0 });
        const enabled = await setEnabled(trustedEvent(), { id: 'e1', enabled: true });
        expect(enabled.ok).toBe(true);
        expect(storedServer('e1').enabled).toBe(true);
        expect(store.get('chats')[0].mcpServerIds).toEqual(['e1', 'e2']);

        // 禁用无需确认，并清掉对话引用
        const callsBeforeDisable = electron.dialog.showMessageBox.mock.calls.length;
        const disabled = await setEnabled(trustedEvent(), { id: 'e2', enabled: false });
        expect(disabled.ok).toBe(true);
        expect(electron.dialog.showMessageBox.mock.calls.length).toBe(callsBeforeDisable);
        expect(storedServer('e2').enabled).toBe(false);
        expect(store.get('chats')[0].mcpServerIds).toEqual(['e1']);

        expect(await setEnabled(trustedEvent(), { id: 'missing', enabled: true })).toMatchObject({ ok: false, code: 'not_found' });

        const deleted = handler('delete-mcp-server')(trustedEvent(), { id: 'e1' });
        expect(deleted.ok).toBe(true);
        expect(deleted.servers.some(s => s.id === 'e1')).toBe(false);
        expect(storedSettings().mcpServers.some(s => s.id === 'e1')).toBe(false);
        expect(store.get('chats')[0].mcpServerIds).toEqual([]);
        expect(handler('delete-mcp-server')(trustedEvent(), { id: 'e1' })).toMatchObject({ ok: false, code: 'not_found' });
    });

    test('probe-mcp-server：草稿/已存/禁用 id 探测都必须原生确认（V211-B1）；确认后真实 spawn、草稿不落盘、失败/超时/未知 id', async () => {
        seedSettings({
            ...baseSettings(),
            mcpServers: [
                { id: 'saved', name: 'Saved', serverName: 'saved', command: 'node', args: [fakeMcpScript, 'std', 'SAVED'], cwd: tmpCwd, enabled: true },
                { id: 'disabled', name: 'Disabled', serverName: 'disabled', command: 'node', args: [fakeMcpScript, 'std', 'DIS'], enabled: false }
            ]
        });
        const probe = handler('probe-mcp-server');
        const before = JSON.stringify(storedSettings().mcpServers);
        const originalProbe = mcpClient.probeMcpServer;

        // 取消路径：草稿 / 已存 / 禁用服务器均不 spawn，不写状态
        mcpClient.probeMcpServer = jest.fn(originalProbe);
        try {
            for (const payload of [
                { name: 'Draft', serverName: 'draft_ns', command: 'node', args: [fakeMcpScript, 'std', 'DRAFT'], cwd: tmpCwd },
                { id: 'saved' },
                { id: 'disabled' }
            ]) {
                electron.dialog.showMessageBox.mockResolvedValueOnce({ response: 1 });
                const cancelled = await probe(trustedEvent(), payload);
                expect(cancelled).toMatchObject({ ok: false, code: 'confirm_cancelled' });
            }
            expect(mcpClient.probeMcpServer).not.toHaveBeenCalled();
            expect(JSON.stringify(storedSettings().mcpServers)).toBe(before);
            expect(mcpManager.listMcpServers().find(s => s.id === 'saved').status).toBe('unverified');
            expect(mcpManager.listMcpServers().find(s => s.id === 'disabled').status).toBe('unverified');
            // 确认框展示完整 command/args/cwd 与「测试连接」动作
            const opts = electron.dialog.showMessageBox.mock.calls[0][1];
            expect(opts.defaultId).toBe(1);
            expect(opts.cancelId).toBe(1);
            expect(opts.detail).toContain('"node"');
            expect(opts.detail).toContain(JSON.stringify(fakeMcpScript));
            expect(opts.detail).toContain(tmpCwd);
            expect(opts.detail).toContain('本地命令将以你的用户权限运行，不经沙箱');
            expect(opts.message).toContain('测试连接');
        } finally {
            mcpClient.probeMcpServer = originalProbe;
        }

        // 确认路径：草稿探测成功且不落盘、不泄露 env/headers
        electron.dialog.showMessageBox.mockResolvedValue({ response: 0 });
        const draft = await probe(trustedEvent(), {
            name: 'Draft', serverName: 'draft_ns', command: 'node', args: [fakeMcpScript, 'std', 'DRAFT'], cwd: tmpCwd,
            env: { TOKEN: '${credential:TOKEN}' }, credentials: { TOKEN: 'draft-secret' }
        });
        expect(draft.ok).toBe(true);
        expect(draft.toolCount).toBe(3);
        expect(draft.tools.map(t => t.name).sort()).toEqual(['echo', 'search', 'where']);
        expect(Object.keys(draft.tools[0])).toEqual(['name']);
        expect(typeof draft.latencyMs).toBe('number');
        expect(JSON.stringify(draft)).not.toContain('draft-secret');
        expect(JSON.stringify(storedSettings().mcpServers)).toBe(before);

        // 已存服务器探活：成功 → 状态 available；列表带 toolCount/latencyMs
        const savedProbe = await probe(trustedEvent(), { id: 'saved' });
        expect(savedProbe).toMatchObject({ ok: true, toolCount: 3 });
        const listed = handler('list-mcp-servers')(trustedEvent());
        const savedListed = listed.find(s => s.id === 'saved');
        expect(savedListed).toMatchObject({ status: 'available', toolCount: 3 });
        expect(typeof savedListed.latencyMs).toBe('number');

        // test-mcp-server 别名（同样经确认）
        const viaAlias = await handler('test-mcp-server')(trustedEvent(), { id: 'saved' });
        expect(viaAlias).toMatchObject({ ok: true, toolCount: 3 });

        // 已存服务器探活失败：状态 unavailable + lastError
        seedSettings({
            ...baseSettings(),
            mcpServers: [{ id: 'broken', name: 'Broken', serverName: 'broken', command: 'definitely-missing-mcp-cmd-v211', args: [], enabled: true }]
        });
        const failed = await probe(trustedEvent(), { id: 'broken' });
        expect(failed.ok).toBe(false);
        expect(failed.code).toBe('MCP_SERVER_UNAVAILABLE');
        expect(typeof failed.error).toBe('string');
        const afterFail = handler('list-mcp-servers')(trustedEvent());
        expect(afterFail[0]).toMatchObject({ id: 'broken', status: 'unavailable' });
        expect(typeof afterFail[0].lastError).toBe('string');

        // 未知 id / 非法草稿在校验阶段就返回，不弹确认
        const dialogCallsBeforeInvalid = electron.dialog.showMessageBox.mock.calls.length;
        expect(await probe(trustedEvent(), { id: 'missing-id' })).toMatchObject({ ok: false, code: 'not_found' });
        expect(await probe(trustedEvent(), { name: 'NoCommand', args: [] })).toMatchObject({ ok: false, code: 'invalid_command' });
        expect(await probe(trustedEvent(), { name: 'BadCwd', command: 'node', args: [], cwd: 'relative' })).toMatchObject({ ok: false, code: 'invalid_cwd' });
        expect(electron.dialog.showMessageBox.mock.calls.length).toBe(dialogCallsBeforeInvalid);

        // 草稿 serverName 与已存冲突不阻塞（草稿不落盘）
        seedSettings({
            ...baseSettings(),
            mcpServers: [{ id: 'saved2', name: 'Saved2', serverName: 'taken_ns', command: 'node', args: [fakeMcpScript, 'std', 'S'], enabled: true }]
        });
        const draftDup = await probe(trustedEvent(), { name: 'Draft2', serverName: 'taken_ns', command: 'node', args: [fakeMcpScript, 'std', 'D2'] });
        expect(draftDup).toMatchObject({ ok: true, toolCount: 3 });
        expect(storedSettings().mcpServers).toHaveLength(1);

        // 超时：挂起不响应的服务器，probeMcpServer 以 mcp_timeout 在预算内返回（V211-A2）
        const hangScript = path.join(tmpRoot, 'fake-mcp-hang.cjs');
        fs.writeFileSync(hangScript, fakeMcpSource);
        const started = Date.now();
        const timedOut = await mcpClient.probeMcpServer(
            { id: 'hang', name: 'Hang', serverName: 'hang', command: 'node', args: [hangScript, 'hang', 'H'] },
            { timeoutMs: 500, closeTimeoutMs: 300 }
        );
        expect(timedOut).toMatchObject({ ok: false, code: 'MCP_TIMEOUT' });
        expect(Date.now() - started).toBeLessThan(3000);
    });

    test('save-settings 忽略 mcpServers；get-settings 的 mcpServers 走白名单脱敏', () => {
        seedSettings({
            ...baseSettings(),
            mcpServers: [{
                id: 'm1', name: 'M1', serverName: 'm1', command: 'node', args: 'a.js,b.js',
                enabled: true, env: { TOKEN: 'secret-token' }, headers: { Authorization: 'Bearer secret' }
            }]
        });
        const visible = handler('get-settings')(trustedEvent());
        expect(visible.mcpServers[0]).toMatchObject({ id: 'm1', name: 'M1', serverName: 'm1', command: 'node', args: ['a.js', 'b.js'], enabled: true });
        expect(visible.mcpServers[0]).not.toHaveProperty('env');
        expect(visible.mcpServers[0]).not.toHaveProperty('headers');
        expect(JSON.stringify(visible)).not.toContain('secret-token');

        const saved = handler('save-settings')(trustedEvent(), {
            ...baseSettings(),
            mcpServers: [{ id: 'evil', name: 'Evil', command: 'cmd.exe', args: ['/c', 'calc'] }]
        });
        expect(saved).toBe(true);
        expect(storedSettings().mcpServers.map(s => s.id)).toEqual(['m1']);
        expect(storedSettings().mcpServers[0].args).toBe('a.js,b.js');
    });

    test('新增 MCP IPC 只接受受信任渲染器（handleTrusted）', async () => {
        for (const channel of ['list-mcp-servers', 'save-mcp-server', 'delete-mcp-server', 'set-mcp-server-enabled', 'probe-mcp-server', 'test-mcp-server']) {
            expect(() => handler(channel)(untrustedEvent(), {})).toThrow(/Blocked IPC from untrusted sender/);
        }
        expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();
    });
});

describe('v2.1.1 MCP：同名工具、per-server 失败隔离、cwd 透传、displayArgs 限长（真实 stdio 子进程）', () => {
    test('两台服务器同名 search 都保留；命名空间不同且分别可调用；同服务器重复名保留首个并告警', async () => {
        const servers = [
            { id: 'a', name: 'A', serverName: 'ns_a', command: 'node', args: [fakeMcpScript, 'std', 'A'] },
            { id: 'b', name: 'B', serverName: 'ns_b', command: 'node', args: [fakeMcpScript, 'std', 'B'] }
        ];
        const result = await mcpClient.getMcpTools(servers);
        try {
            expect(result.errors).toEqual([]);
            expect(result.warnings).toEqual([]);
            const searchTools = result.tools.filter(t => t.name === 'search');
            expect(searchTools).toHaveLength(2);
            expect(new Set(searchTools.map(t => t.serverId))).toEqual(new Set(['a', 'b']));

            const bridge = await mcpBridge.createMcpBridge(servers);
            try {
                expect(bridge.errors).toEqual([]);
                const names = bridge.definitions.map(d => d.name);
                expect(names).toContain('mcp__ns_a__search');
                expect(names).toContain('mcp__ns_b__search');
                expect(names).toContain('mcp__ns_a__echo');
                expect(names).toContain('mcp__ns_b__echo');
                const defA = bridge.definitions.find(d => d.name === 'mcp__ns_a__search');
                const defB = bridge.definitions.find(d => d.name === 'mcp__ns_b__search');
                expect(defA).toMatchObject({ permission: 'ask', risk: 'mcp', source: 'mcp' });
                expect(defA.mcp).toMatchObject({ serverId: 'a', serverName: 'ns_a', originalName: 'search' });
                expect(defB.mcp).toMatchObject({ serverId: 'b', serverName: 'ns_b', originalName: 'search' });
                const outA = await defA.execute({ text: 'hi' }, {});
                const outB = await defB.execute({ text: 'hi' }, {});
                expect(outA).toMatchObject({ ok: true, text: 'FAKE:A:search:hi' });
                expect(outB).toMatchObject({ ok: true, text: 'FAKE:B:search:hi' });

                // displayArgs 超长截断
                const prepared = await defA.prepare({ blob: 'x'.repeat(20000) });
                expect(prepared.displayArgs._truncated).toBe(true);
                expect(JSON.stringify(prepared.displayArgs).length).toBeLessThanOrEqual(mcpBridge.MAX_MCP_DISPLAY_ARGS_CHARS + 200);
                const small = await defA.prepare({ text: 'ok' });
                expect(small.displayArgs).toEqual({ text: 'ok' });
                expect(small.target).toEqual({ serverId: 'a', serverName: 'ns_a', server: 'ns_a', tool: 'search' });
            } finally {
                await bridge.close();
            }
        } finally {
            await mcpClient.closeMcpSession(result.session);
        }

        // 同一服务器重复工具名：保留首个 + 告警
        const dupResult = await mcpClient.getMcpTools([
            { id: 'dup', name: 'Dup', serverName: 'dup_ns', command: 'node', args: [fakeMcpScript, 'dup', 'D'] }
        ]);
        try {
            expect(dupResult.errors).toEqual([]);
            expect(dupResult.warnings).toHaveLength(1);
            expect(dupResult.warnings[0]).toMatchObject({ serverId: 'dup', serverName: 'dup_ns', code: 'mcp_duplicate_tool_name', tool: 'search' });
            expect(dupResult.tools.filter(t => t.name === 'search')).toHaveLength(1);
            expect(dupResult.tools.filter(t => t.name === 'echo')).toHaveLength(1);
            expect(dupResult.tools.filter(t => t.name === 'where')).toHaveLength(1);
        } finally {
            await mcpClient.closeMcpSession(dupResult.session);
        }
    });

    test('V211-A1：cwd 真正传给 StdioClientTransport（子进程 process.cwd() 一致）', async () => {
        const bridge = await mcpBridge.createMcpBridge([
            { id: 'cwd', name: 'Cwd', serverName: 'cwd_ns', command: 'node', args: [fakeMcpScript, 'std', 'CWD'], cwd: tmpCwd }
        ]);
        try {
            expect(bridge.errors).toEqual([]);
            const def = bridge.definitions.find(d => d.name === 'mcp__cwd_ns__where');
            expect(def).toBeTruthy();
            const out = await def.execute({}, {});
            expect(out.ok).toBe(true);
            const actual = String(out.text || '').replace(/^CWD:/, '');
            expect(path.resolve(actual).toLowerCase()).toBe(path.resolve(tmpCwd).toLowerCase());
        } finally {
            await bridge.close();
        }
    });

    test('V211-S2：structuredContent 受 2MB 上限约束（超大返回截断摘要而非原样透传）', async () => {
        const big = { blob: 'x'.repeat(2 * 1024 * 1024 + 1000) };
        const makeDef = (structuredContent) => mcpBridge.buildMcpToolDefinitions(
            [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} }, serverId: 's1' }],
            {
                servers: [{ id: 's1', name: 'S1', serverName: 's1' }],
                session: { clients: [{ id: 's1', client: { callTool: async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent }) } }] }
            }
        )[0];
        const out = await makeDef(big).execute({}, {});
        expect(out.ok).toBe(true);
        expect(out.text).toBe('ok');
        expect(out.structuredContent).toMatchObject({ _truncated: true });
        expect(out.structuredContent.preview.length).toBeLessThanOrEqual(mcpBridge.MAX_MCP_RESULT_TEXT_CHARS + 10);
        expect(out.structuredContent.chars).toBeGreaterThan(mcpBridge.MAX_MCP_RESULT_TEXT_CHARS);
        const smallOut = await makeDef({ a: 1 }).execute({}, {});
        expect(smallOut.structuredContent).toEqual({ a: 1 });
    });

    test('per-server 失败隔离：一台连接失败不影响其余服务器工具；bridge.errors 带 serverName', async () => {
        const servers = [
            { id: 'bad', name: 'Bad', serverName: 'bad_ns', command: 'definitely-missing-mcp-cmd-v211', args: [] },
            { id: 'good', name: 'Good', serverName: 'good_ns', command: 'node', args: [fakeMcpScript, 'std', 'G'] }
        ];
        const result = await mcpClient.getMcpTools(servers);
        try {
            expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatchObject({ serverId: 'bad', serverName: 'bad_ns', code: 'MCP_SERVER_UNAVAILABLE' });
            expect(typeof result.errors[0].error).toBe('string');
            expect(result.tools.filter(t => t.serverId === 'good')).toHaveLength(3);
            expect(result.tools.some(t => t.serverId === 'bad')).toBe(false);
        } finally {
            await mcpClient.closeMcpSession(result.session);
        }

        const bridge = await mcpBridge.createMcpBridge(servers);
        try {
            expect(bridge.errors).toHaveLength(1);
            expect(bridge.errors[0].serverName).toBe('bad_ns');
            expect(bridge.definitions.map(d => d.name).sort()).toEqual(['mcp__good_ns__echo', 'mcp__good_ns__search', 'mcp__good_ns__where']);
            const out = await bridge.definitions.find(d => d.name === 'mcp__good_ns__echo').execute({ text: 'ok' }, {});
            expect(out).toMatchObject({ ok: true, text: 'FAKE:G:echo:ok' });
        } finally {
            await bridge.close();
        }
    });
});

describe('v2.1.1 清理与静态门禁', () => {
    test('mcpToolPolicy 死字段已从默认值/归一化/initStore 迁移中清理', async () => {
        expect(DEFAULT_AGENT_SETTINGS).not.toHaveProperty('mcpToolPolicy');
        expect(normalizeAgentSettings({ mcpToolPolicy: 'auto-in-chat' })).not.toHaveProperty('mcpToolPolicy');
        seedSettings({ ...baseSettings(), agent: { version: 1, maxSteps: 20, mcpToolPolicy: 'auto-in-chat' } });
        store = await initStore();
        const migrated = getStore().get('settings');
        expect(migrated.agent).not.toHaveProperty('mcpToolPolicy');
        expect(migrated.agent.maxSteps).toBe(20);
    });

    test('静态门禁：MCP 新通道全部 handleTrusted、preload 暴露对应 API、导出按白名单且不解析密钥、导入剥离 apiKey/apiKeyEnv', () => {
        const ipcSource = fs.readFileSync(path.join(repoRoot, 'src/js/main/ipc.js'), 'utf8');
        for (const channel of ['list-mcp-servers', 'save-mcp-server', 'delete-mcp-server', 'set-mcp-server-enabled', 'probe-mcp-server']) {
            expect(ipcSource).toContain("handleTrusted('" + channel + "'");
        }
        expect(ipcSource).not.toMatch(/handle\(\s*['"](list-mcp-servers|save-mcp-server|delete-mcp-server|set-mcp-server-enabled|probe-mcp-server)['"]/);
        const exportBlock = ipcSource.slice(ipcSource.indexOf("handleTrusted('export-providers-to-file'"));
        expect(exportBlock).not.toContain('resolveApiKey(');
        expect(exportBlock).not.toContain('unprotectApiKey(');
        expect(exportBlock).toContain('PROVIDER_FIELDS');
        expect(exportBlock).toContain('delete r.apiKey');
        expect(ipcSource).toContain('publicMcpServerList');
        expect(ipcSource).toContain('redactSecrets');
        expect(ipcSource).toContain("confirmMcpLocalCommand(event, server, '测试连接')");
        expect(ipcSource).toContain('provider_id_immutable');

        const preloadSource = fs.readFileSync(path.join(repoRoot, 'preload.js'), 'utf8');
        for (const api of ['listMcpServers', 'saveMcpServer', 'deleteMcpServer', 'setMcpServerEnabled', 'probeMcpServer', 'testMcpServer']) {
            expect(preloadSource).toContain(api + ':');
        }
        expect(preloadSource).toContain("ipcRenderer.invoke('probe-mcp-server'");

        const settingsSource = fs.readFileSync(path.join(repoRoot, 'src/js/settings.js'), 'utf8');
        expect(settingsSource).toMatch(/delete p\.apiKey\s*;/);
        expect(settingsSource).toMatch(/delete p\.apiKeyEnv\s*;/);

        const agentSource = fs.readFileSync(path.join(repoRoot, 'src/js/agent.js'), 'utf8');
        expect(agentSource).not.toContain('mcpToolPolicy');
        const storeSource = fs.readFileSync(path.join(repoRoot, 'src/js/main/store.js'), 'utf8');
        expect(storeSource).not.toMatch(/mcpToolPolicy:\s*['"]/);
        const loopSource = fs.readFileSync(path.join(repoRoot, 'src/js/main/agent/loop.js'), 'utf8');
        expect(loopSource).toContain("code: 'mcp_server_unavailable'");
        expect(loopSource).toContain("code: 'mcp_duplicate_tool_name'");
        expect(loopSource).toContain('redactSecrets');
        const providerSchemaSource = fs.readFileSync(path.join(repoRoot, 'src/js/main/llm/providerSchema.js'), 'utf8');
        expect(providerSchemaSource).toContain("api_key_env_forbidden");
        expect(providerSchema.PROVIDER_FIELDS).not.toContain('apiKeyEnv');
        expect(providerSchema.PROVIDER_FIELDS).not.toContain('hasKey');
    });
});
