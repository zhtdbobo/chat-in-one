// v2.5 独立验收测试（IPC / 设置 / 数据兼容），测试工程师，2026-12-22，HEAD 4144db4
//
// 使用真实主进程 store + 真实 IPC handler（setupIpcHandlers），覆盖：
//   - AC-5 / AC-18：get-settings / save-settings 对 skills 与 maxSubagentsPerRun 的投影/白名单/归一化；
//   - AC-5：list-agent-skills / refresh-agent-skills / set-agent-skill-enabled（workspaceId 由主进程解析、无正文泄露、停用持久化）；
//   - AC-23：默认设置、旧搭子 settings.skills 不被改动、导出 schemaVersion 仍 2。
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
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v25-ipc-accept-'));
    return {
        __userData: userData,
        app: {
            getPath: jest.fn(name => name === 'userData' ? userData : path.join(userData, name)),
            getVersion: jest.fn(() => 'accept-test'),
            on: jest.fn(), once: jest.fn(),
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
    updateTitlebarTheme: jest.fn(), setIsQuitting: jest.fn(), getIsQuitting: jest.fn(() => false),
    getMainWindow: jest.fn(() => null), createWindow: jest.fn(), createTray: jest.fn()
}));
jest.mock('../../src/js/main/updater', () => ({
    checkForUpdates: jest.fn(), installUpdate: jest.fn(), initAutoUpdater: jest.fn()
}));

const electron = require('electron');
const storeModule = require('../../src/js/main/store');
const { initStore, getStore, normalizeSubagentSettings, normalizeSkillsSettings, normalizeAgentSettings, DEFAULT_AGENT_SETTINGS } = storeModule;

const repoRoot = path.resolve(__dirname, '../..');
let handleMap;
let userData;
let wsDir;

function trustedEvent() {
    return { senderFrame: { url: pathToFileURL(path.resolve(repoRoot, 'index.html')).href, parent: null } };
}

function writeSkill(base, rel, frontmatter, body = 'Skill body.') {
    const file = path.join(base, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = Object.entries(frontmatter).map(([key, value]) => {
        if (typeof value === 'boolean') return key + ': ' + (value ? 'true' : 'false');
        return key + ': ' + JSON.stringify(String(value));
    });
    fs.writeFileSync(file, '---\n' + lines.join('\n') + '\n---\n' + body, 'utf8');
    return file;
}

function currentSettingsCopy() {
    return JSON.parse(JSON.stringify(getStore().get('settings')));
}

function savePatch(mutator) {
    const payload = currentSettingsCopy();
    mutator(payload);
    return handleMap.get('save-settings')(trustedEvent(), payload);
}

beforeAll(async () => {
    userData = electron.__userData;
    await initStore();
    const store = getStore();
    const settings = JSON.parse(JSON.stringify(store.get('settings')));
    settings.theme = 'light';
    settings.providers = [{
        id: 'p1', name: 'P1', endpoint: 'https://api.example.invalid/v1',
        apiKey: 'ipc-accept-key', models: 'm1', visibleModels: 'm1'
    }];
    settings.mcpServers = [];
    settings.enableThinking = false;
    settings.agent = {
        ...(settings.agent || {}), maxSteps: 12, allowPrivateNetworkFetch: false,
        commandTimeoutMs: 60000, toolResultMaxChars: 24000, maxToolCallsPerStep: 16, maxToolCallsPerRun: 200
    };
    store.set('settings', settings);
    store.set('chats', []);
    wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v25-ipc-ws-'));
    fs.mkdirSync(wsDir, { recursive: true });
    store.set('agentWorkspaces', [{ id: 'ws-ipc', name: 'ws-ipc', path: wsDir }]);

    const ipcModule = require('../../src/js/main/ipc');
    ipcModule.setupIpcHandlers();
    handleMap = new Map();
    for (const call of electron.ipcMain.handle.mock.calls) handleMap.set(call[0], call[1]);
});

afterAll(() => {
    try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (_) {}
});

describe('v2.5 独立验收 IPC：设置投影与白名单', () => {
    test('AC-5/AC-18 get-settings 投影 skills 与 subagents 6 字段；save-settings 归一化 skills.disabled 与 maxSubagentsPerRun clamp', () => {
        const getSettings = handleMap.get('get-settings');
        const exposed = getSettings(trustedEvent());
        expect(exposed.agent.skills).toEqual({ enabled: true, disabled: [] });
        expect(exposed.agent.subagents).toEqual({
            enabled: false, maxConcurrent: 8, maxDepth: 1, subagentMaxSteps: 12,
            subagentToolCallBudget: 60, maxSubagentsPerRun: 8
        });

        const saved = savePatch(payload => {
            payload.agent.skills = { enabled: false, disabled: ['review', 'Bad Name', 'review', 'ok-skill', 42] };
            payload.agent.subagents = { ...payload.agent.subagents, maxSubagentsPerRun: 99 };
        });
        expect(saved === true || (saved && saved.ok === true)).toBe(true);
        let stored = getStore().get('settings');
        expect(stored.agent.skills).toEqual({ enabled: false, disabled: ['review', 'ok-skill'] });
        expect(stored.agent.subagents.maxSubagentsPerRun).toBe(32);

        savePatch(payload => { payload.agent.subagents = { ...payload.agent.subagents, maxSubagentsPerRun: 0 }; });
        expect(getStore().get('settings').agent.subagents.maxSubagentsPerRun).toBe(1);
        savePatch(payload => { payload.agent.subagents = { ...payload.agent.subagents, maxSubagentsPerRun: 2.7 }; });
        expect(getStore().get('settings').agent.subagents.maxSubagentsPerRun).toBe(3);

        const again = getSettings(trustedEvent());
        expect(again.agent.skills).toEqual({ enabled: false, disabled: ['review', 'ok-skill'] });
        expect(again.agent.subagents.maxSubagentsPerRun).toBe(3);

        // Unknown agent fields from the renderer are still dropped; the old companions list is untouched.
        savePatch(payload => { payload.agent.allowPrivateNetworkFetch = true; payload.agent.maxSubagentsPerRun = 8; });
        stored = getStore().get('settings');
        expect(stored.agent.allowPrivateNetworkFetch).toBe(false);
        expect(Array.isArray(stored.skills)).toBe(true);
        expect(stored.skills.some(item => item.id === 'all-in-one')).toBe(true);
    });

    test('AC-18/AC-23 默认值与归一化：缺字段默认 8（DSH 对齐）/ skills 默认开启 / 旧搭子列表原样保留 / 导出 schemaVersion 仍 2', () => {
        expect(DEFAULT_AGENT_SETTINGS.subagents.maxSubagentsPerRun).toBe(8);
        expect(DEFAULT_AGENT_SETTINGS.subagents.maxConcurrent).toBe(8);
        expect(DEFAULT_AGENT_SETTINGS.skills).toEqual({ enabled: true, disabled: [] });
        expect(normalizeSubagentSettings({}).maxSubagentsPerRun).toBe(8);
        expect(normalizeSubagentSettings({ maxSubagentsPerRun: 99 }).maxSubagentsPerRun).toBe(32);
        expect(normalizeSubagentSettings({ maxSubagentsPerRun: 0 }).maxSubagentsPerRun).toBe(1);
        expect(normalizeSubagentSettings({ maxSubagentsPerRun: 6 }).maxSubagentsPerRun).toBe(6);
        expect(normalizeSkillsSettings(undefined)).toEqual({ enabled: true, disabled: [] });
        expect(normalizeSkillsSettings({ enabled: false, disabled: ['a', 'a', 'Bad Name', 'ok-1', 42, 'x'.repeat(49)] }))
            .toEqual({ enabled: false, disabled: ['a', 'ok-1'] });
        const many = normalizeSkillsSettings({ disabled: Array.from({ length: 300 }, (_, i) => 's-' + i) });
        expect(many.disabled).toHaveLength(200);
        expect(normalizeAgentSettings({ maxSteps: 5 }).skills).toEqual({ enabled: true, disabled: [] });

        const stored = getStore().get('settings');
        expect(Array.isArray(stored.skills)).toBe(true);
        expect(stored.skills.length).toBeGreaterThan(0);
        expect(stored.skills.some(item => item.id === 'all-in-one' && item.prompt)).toBe(true);

        const exportSource = fs.readFileSync(path.join(repoRoot, 'src', 'js', 'export.js'), 'utf8');
        expect(exportSource).toContain('schemaVersion: 2');
        expect(exportSource).not.toContain('spill');
        // Old companion renderer registry (src/js/skills.js) is unchanged by v2.5.
        const legacySource = fs.readFileSync(path.join(repoRoot, 'src', 'js', 'skills.js'), 'utf8');
        expect(legacySource).toContain('getAllCompanions');
    });
});

describe('v2.5 独立验收 IPC：技能列表 / 刷新 / 停用', () => {
    test('AC-5 list-agent-skills 只接受 workspaceId（主进程解析），返回来源/启用/可调用且不泄露正文；非法工作区返回 invalid_workspace', () => {
        writeSkill(wsDir, '.chat-in-one/skills/review/SKILL.md', { name: 'review', description: 'Review code' }, 'TOP-SECRET-BODY');
        writeSkill(wsDir, '.chat-in-one/skills/private/SKILL.md', { name: 'private', description: 'private skill', 'disable-model-invocation': true }, 'PRIVATE-BODY');
        // Ensure skills enabled and nothing disabled before listing.
        savePatch(payload => { payload.agent.skills = { enabled: true, disabled: [] }; });
        const listSkills = handleMap.get('list-agent-skills');
        const out = listSkills(trustedEvent(), { workspaceId: 'ws-ipc' });
        expect(out.ok).toBe(true);
        expect(out.enabled).toBe(true);
        const review = out.skills.find(item => item.name === 'review');
        expect(review).toMatchObject({
            name: 'review', description: 'Review code', source: 'workspace', enabled: true, modelInvocable: true
        });
        const priv = out.skills.find(item => item.name === 'private');
        expect(priv).toMatchObject({ enabled: true, modelInvocable: false });
        expect(JSON.stringify(out)).not.toContain('TOP-SECRET-BODY');
        expect(JSON.stringify(out)).not.toContain('PRIVATE-BODY');
        expect(Array.isArray(out.roots)).toBe(true);
        expect(out.roots.length).toBeGreaterThanOrEqual(2);
        expect(out.roots.every(root => typeof root.path === 'string' && root.path.length > 0)).toBe(true);

        const bad = listSkills(trustedEvent(), { workspaceId: 'no-such-workspace' });
        expect(bad).toMatchObject({ ok: false, code: 'invalid_workspace' });
    });

    test('AC-5 set-agent-skill-enabled 持久化 disabled 并影响 list；refresh-agent-skills 清缓存后发现新技能；非法名被拒', () => {
        const setEnabled = handleMap.get('set-agent-skill-enabled');
        const refresh = handleMap.get('refresh-agent-skills');

        expect(setEnabled(trustedEvent(), { name: 'review', enabled: false })).toEqual({ ok: true, enabled: false });
        expect(getStore().get('settings').agent.skills.disabled).toContain('review');

        let out = refresh(trustedEvent(), { workspaceId: 'ws-ipc' });
        expect(out.ok).toBe(true);
        expect(out.skills.find(item => item.name === 'review')).toMatchObject({ enabled: false, modelInvocable: false });

        // A new skill written to disk appears after the explicit refresh.
        writeSkill(wsDir, '.chat-in-one/skills/fresh/SKILL.md', { name: 'fresh', description: 'fresh skill' }, 'FRESH-BODY');
        out = refresh(trustedEvent(), { workspaceId: 'ws-ipc' });
        expect(out.skills.some(item => item.name === 'fresh')).toBe(true);

        expect(setEnabled(trustedEvent(), { name: 'review', enabled: true })).toEqual({ ok: true, enabled: true });
        expect(getStore().get('settings').agent.skills.disabled).not.toContain('review');

        expect(setEnabled(trustedEvent(), { name: 'Bad Name', enabled: true })).toMatchObject({ ok: false, code: 'invalid_arguments' });
        expect(setEnabled(trustedEvent(), { name: '', enabled: true })).toMatchObject({ ok: false, code: 'invalid_arguments' });

        out = refresh(trustedEvent(), { workspaceId: 'ws-ipc' });
        expect(out.skills.find(item => item.name === 'review')).toMatchObject({ enabled: true, modelInvocable: true });
    });
});
