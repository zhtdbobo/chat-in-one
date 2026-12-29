// Agent M2 独立验收（产品/安全口径）：不重复客户端开发的模块级单测，
// 只从主进程 IPC/存储契约验证已裁决的产品边界：
// 1) save-settings 只能改 Agent maxSteps，不得由渲染层改写主进程安全/上限配置，也不得改动主进程独占 key；
// 2) 审批 IPC 只接受受信主框架、只接受 allow_once/deny，缺少活跃挂起项/非法决定/重复或过期响应一律失败。
'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

jest.setTimeout(20000);

jest.mock('electron', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-m2-accept-'));
    return {
        __userData: userData,
        app: {
            getPath: jest.fn((name) => name === 'userData' ? userData : path.join(userData, name)),
            getVersion: jest.fn(() => 'accept-test'),
            on: jest.fn(),
            once: jest.fn(),
            whenReady: jest.fn().mockResolvedValue(),
            quit: jest.fn(),
            isPackaged: false,
            commandLine: { appendSwitch: jest.fn() }
        },
        dialog: { showOpenDialog: jest.fn() },
        safeStorage: {
            isEncryptionAvailable: jest.fn(() => false),
            encryptString: jest.fn(value => Buffer.from(String(value))),
            decryptString: jest.fn(buffer => String(buffer))
        },
        ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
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
const { initStore, getStore } = require('../../src/js/main/store');

const repoRoot = path.resolve(__dirname, '../..');
let handleMap;
let userData;
const agentSecurityFields = {
    allowPrivateNetworkFetch: false,
    commandTimeoutMs: 60000,
    toolResultMaxChars: 24000,
    maxToolCallsPerStep: 16
};

function trustedEvent() {
    return {
        senderFrame: {
            url: pathToFileURL(path.resolve(repoRoot, 'index.html')).href,
            parent: null
        }
    };
}

beforeAll(async () => {
    userData = electron.__userData;
    await initStore();
    const store = getStore();
    const settings = JSON.parse(JSON.stringify(store.get('settings')));
    settings.theme = 'light';
    settings.providers = [{
        id: 'p1', name: 'P1', endpoint: 'https://api.example.invalid/v1',
        apiKey: 'stored-secret-key', models: 'm1', visibleModels: 'm1'
    }];
    settings.skills = [];
    settings.mcpServers = [];
    settings.enableThinking = false;
    settings.agent = { ...(settings.agent || {}), maxSteps: 9, ...agentSecurityFields };
    store.set('settings', settings);
    store.set('chats', []);
    store.set('agentWorkspaces', [{ id: 'ws-1', name: 'ws', path: path.join(userData, 'ws'), addedAt: 1 }]);
    store.set('agentModelSupport', { 'p1|m1': { tools: 'unsupported', updatedAt: 1 } });
    let ipcModule;
    try {
        ipcModule = require('../../src/js/main/ipc');
    } catch (error) {
        throw new Error('[未实现] 加载主进程 IPC/Agent 模块失败: ' + error.message);
    }
    ipcModule.setupIpcHandlers();
    handleMap = new Map();
    for (const call of electron.ipcMain.handle.mock.calls) handleMap.set(call[0], call[1]);
});

afterAll(() => {
    try { require('node:fs').rmSync(userData, { recursive: true, force: true }); } catch (error) { /* ignore */ }
});

describe('Agent M2 独立验收（产品/安全口径）', () => {
    test('save-settings 只能修改 Agent maxSteps（0–500，0=不限），安全/上限字段与主进程独占 key 不可由渲染层改写', () => {
        const saveSettings = handleMap.get('save-settings');
        if (typeof saveSettings !== 'function') throw new Error('[未实现] save-settings IPC 处理器不存在');
        const store = getStore();
        const base = JSON.parse(JSON.stringify(store.get('settings')));
        const workspacesBefore = JSON.stringify(store.get('agentWorkspaces'));
        const supportBefore = JSON.stringify(store.get('agentModelSupport'));

        const hostile = JSON.parse(JSON.stringify(base));
        hostile.providers = [{ ...base.providers[0], apiKey: '__MASKED__' }];
        hostile.agent = {
            maxSteps: 999,
            allowPrivateNetworkFetch: true,
            commandTimeoutMs: 1,
            toolResultMaxChars: 1,
            maxToolCallsPerStep: 99,
            mcpToolPolicy: 'auto-in-chat',
            injectedField: 'renderer-controlled'
        };
        expect(saveSettings(trustedEvent(), hostile)).toBe(true);
        let saved = store.get('settings');
        expect(saved.agent.maxSteps).toBe(500);
        expect(saved.agent.allowPrivateNetworkFetch).toBe(false);
        expect(saved.agent.commandTimeoutMs).toBe(60000);
        expect(saved.agent.toolResultMaxChars).toBe(24000);
        expect(saved.agent.maxToolCallsPerStep).toBe(16);
        expect(saved.agent.mcpToolPolicy).not.toBe('auto-in-chat');
        expect([undefined, 'ask']).toContain(saved.agent.mcpToolPolicy);
        expect(saved.agent).not.toHaveProperty('injectedField');
        expect(saved.providers[0].apiKey).toBe('stored-secret-key');
        expect(JSON.stringify(store.get('agentWorkspaces'))).toBe(workspacesBefore);
        expect(JSON.stringify(store.get('agentModelSupport'))).toBe(supportBefore);

        const lower = JSON.parse(JSON.stringify(saved));
        lower.providers = [{ ...lower.providers[0], apiKey: '__MASKED__' }];
        lower.agent = { maxSteps: 0, allowPrivateNetworkFetch: true };
        expect(saveSettings(trustedEvent(), lower)).toBe(true);
        expect(store.get('settings').agent.maxSteps).toBe(0);
        expect(store.get('settings').agent.allowPrivateNetworkFetch).toBe(false);

        const nonNumeric = JSON.parse(JSON.stringify(store.get('settings')));
        nonNumeric.providers = [{ ...nonNumeric.providers[0], apiKey: '__MASKED__' }];
        nonNumeric.agent = { maxSteps: 'many' };
        expect(saveSettings(trustedEvent(), nonNumeric)).toBe(true);
        expect(store.get('settings').agent.maxSteps).toBe(0);
        expect(store.get('settings').agent.commandTimeoutMs).toBe(60000);
        expect(store.get('settings').agent.allowPrivateNetworkFetch).toBe(false);
    });

    test('审批响应 IPC 仅接受受信主框架与 allow_once/deny；无挂起项、非法决定、缺失标识与过期请求一律幂等失败', () => {
        const handler = handleMap.get('agent-approval-response');
        if (typeof handler !== 'function') throw new Error('[未实现] agent-approval-response IPC 处理器不存在');
        const untrusted = { senderFrame: { url: pathToFileURL(path.join(repoRoot, 'evil.html')).href, parent: null } };
        expect(() => handler(untrusted, { requestId: 'r1', approvalId: 'a1', decision: 'allow_once' })).toThrow(/Blocked IPC/);

        const noPending = handler(trustedEvent(), { requestId: 'r1', approvalId: 'a1', decision: 'allow_once' });
        expect(noPending && noPending.ok).toBe(false);
        expect(noPending && noPending.error).toBeTruthy();

        for (const decision of ['allow_session', 'cancelled', 'always', 'ALLOW_ONCE']) {
            const result = handler(trustedEvent(), { requestId: 'r1', approvalId: 'a1', decision });
            expect(result && result.ok).toBe(false);
            expect(String(result && result.error)).toMatch(/不支持|不存在|失效|无效/);
        }
        const missingIds = handler(trustedEvent(), { decision: 'allow_once' });
        expect(missingIds && missingIds.ok).toBe(false);
        const nullPayload = handler(trustedEvent(), null);
        expect(nullPayload && nullPayload.ok).toBe(false);
        const wrongType = handler(trustedEvent(), { requestId: 123, approvalId: 456, decision: 'deny' });
        expect(wrongType && wrongType.ok).toBe(false);
        const untrustedWrong = { senderFrame: { url: pathToFileURL(path.resolve(repoRoot, 'index.html')).href, parent: { parent: null } } };
        expect(() => handler(untrustedWrong, { requestId: 'r1', approvalId: 'a1', decision: 'deny' })).toThrow(/Blocked IPC/);
    });
});
