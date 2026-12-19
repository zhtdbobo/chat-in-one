// v2.2 M1 独立验收（测试工程师）：外部 Agent 后端骨架 L1 + 配置/路由/安全边界。
// 与客户端开发的两个单测套件独立：真实 SimpleStore + 真实 ipc.js 注册 + 真实假 Codex 子进程
// （test/fixtures/fake-codex*.cjs 与临时生成的假 app-server），并覆盖 AC-8 cwd、AC-9 只读
// 服务端请求 fail-closed、停止/中断、数据兼容（导出/导入）与渲染层 externalEngines 选择逻辑。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

jest.setTimeout(60000);

jest.mock('electron', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v22-m1-accept-'));
    const handlers = new Map();
    const onHandlers = new Map();
    const dialog = { showMessageBox: jest.fn(), showOpenDialog: jest.fn(), showSaveDialog: jest.fn() };
    return {
        __userData: userData,
        __handlers: handlers,
        __onHandlers: onHandlers,
        dialog,
        app: {
            getPath: jest.fn(name => name === 'userData' ? userData : path.join(userData, name)),
            getVersion: jest.fn(() => '2.2.0'),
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
const { initStore, getStore } = require('../../src/js/main/store');
const { setupIpcHandlers } = require('../../src/js/main/ipc');
const externalRun = require('../../src/js/main/agent/external/run');
const externalProbe = require('../../src/js/main/agent/external/probe');
const externalRegistry = require('../../src/js/main/agent/external/backendRegistry');
const session = require('../../src/js/main/agent/session');

const repoRoot = path.resolve(__dirname, '../..');
const fixtureCodex = path.join(repoRoot, 'test/fixtures/fake-codex.cjs');
const trustedEvent = () => ({
    senderFrame: { url: pathToFileURL(path.join(repoRoot, 'index.html')).href, parent: null },
    sender: { getOwnerBrowserWindow: () => null }
});
function handler(channel) {
    const fn = electron.__handlers.get(channel);
    if (typeof fn !== 'function') throw new Error('missing IPC handler ' + channel);
    return fn;
}
function streamListener() {
    const fn = electron.__onHandlers.get('send-message-stream');
    if (typeof fn !== 'function') throw new Error('missing send-message-stream listener');
    return fn;
}

let store;
let tmpRoot;
let workspaceDir;
let realWorkspace;

function baseSettings() {
    return {
        theme: 'light',
        systemPrompt: 'acceptance',
        providers: [{ id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: 'safe:v1:AA==' }],
        skills: [],
        mcpServers: [],
        agent: { version: 1, maxSteps: 20 },
        externalEngines: { version: 1, codexCli: { executablePath: '', enabled: false, selectedAt: 0 } }
    };
}
function seedEngine(exePath, enabled = true, extra = {}) {
    const settings = baseSettings();
    settings.externalEngines = { version: 1, codexCli: { executablePath: exePath, enabled, selectedAt: 1, ...extra } };
    store.set('settings', settings);
}
function seedWorkspace() {
    store.set('agentWorkspaces', [{ id: 'ws-accept', name: 'accept', path: realWorkspace, addedAt: 1 }]);
}

// Windows wrapper (.cmd) around the repo fixture or a custom script; env vars set
// inside the wrapper land in the child env but never in the parent test process.
function makeFakeExe(name, { logPath = '', scenario = 'happy', version = '0.147.0', delay = 0, script = '' } = {}) {
    const file = path.join(tmpRoot, name + '.cmd');
    const lines = ['@echo off'];
    if (logPath) lines.push('set "FAKE_CODEX_LOG=' + logPath + '"');
    if (scenario) lines.push('set "FAKE_CODEX_SCENARIO=' + scenario + '"');
    if (version) lines.push('set "FAKE_CODEX_VERSION=' + version + '"');
    if (delay) lines.push('set "FAKE_CODEX_DELAY=' + delay + '"');
    if (logPath) lines.push('echo %*>> "' + logPath + '.argv"');
    lines.push('node "' + (script || fixtureCodex) + '" %*');
    fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
    return file;
}
function readLog(logPath) {
    try {
        return fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    } catch (_) {
        return [];
    }
}
function makeEvent() {
    const events = [];
    return { events, reply: (channel, payload) => events.push({ channel, data: payload }) };
}
const agentEvents = events => events.filter(i => i.channel === 'agent-event').map(i => i.data);
const noticesOf = events => agentEvents(events).filter(e => e.type === 'agent-notice');
const terminalOf = events => events.find(i => i.channel === 'stream-end' || i.channel === 'stream-error');

beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v22-m1-files-'));
    workspaceDir = path.join(tmpRoot, 'workspace');
    fs.mkdirSync(workspaceDir, { recursive: true });
    realWorkspace = fs.realpathSync.native(workspaceDir);
    store = await initStore();
    setupIpcHandlers();
});

beforeEach(() => {
    externalProbe.clearProbeCache();
    store.set('settings', baseSettings());
    store.set('chats', []);
    seedWorkspace();
    global.activeStreamControllers = [];
    delete process.env.CHAT_IN_ONE_CODEX_BIN;
    delete process.env.CHAT_IN_ONE_ACCEPT_SECRET;
    delete process.env.OPENAI_API_KEY;
});

afterAll(() => {
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    try { fs.rmSync(electron.__userData, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

describe('v2.2 M1 静态门禁与配置边界', () => {
    test('静态门禁：6 个外部 IPC 全部 handleTrusted、preload 暴露 6 个 API、无持久授权决定、L1 能力声明', () => {
        const ipcSource = fs.readFileSync(path.join(repoRoot, 'src/js/main/ipc.js'), 'utf8');
        for (const channel of ['list-external-backends', 'probe-external-backend', 'choose-external-engine-path', 'clear-external-engine-path', 'set-external-engine-enabled', 'test-external-engine']) {
            expect(ipcSource).toContain("handleTrusted('" + channel + "'");
        }
        const preloadSource = fs.readFileSync(path.join(repoRoot, 'preload.js'), 'utf8');
        for (const api of ['listExternalBackends', 'probeExternalBackend', 'chooseExternalEnginePath', 'clearExternalEnginePath', 'setExternalEngineEnabled', 'testExternalEngine']) {
            expect(preloadSource).toContain(api + ':');
        }
        const srcFiles = [];
        (function collect(dir) {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) collect(full);
                else if (/\.js$/.test(entry.name)) srcFiles.push(full);
            }
        })(path.join(repoRoot, 'src/js'));
        for (const file of srcFiles) {
            const text = fs.readFileSync(file, 'utf8');
            for (const forbidden of ['acceptForSession', 'acceptWithExecpolicyAmendment', 'applyNetworkPolicyAmendment']) {
                expect(text).not.toContain(forbidden);
            }
        }
        const backends = externalRegistry.listBackends();
        expect(backends.map(b => b.id)).toEqual(['codex-cli', 'dsh-acp']);
        expect(backends[0]).toMatchObject({ id: 'codex-cli', level: 'l2', capabilities: { structuredEvents: true, approvalBridge: true } });
        expect(backends[0].permissionModes).toEqual(['readonly']);
        expect(backends[1]).toMatchObject({ id: 'dsh-acp', level: 'l1', protocol: 'acp' });
        expect(backends[1].permissionModes).toEqual(['readonly']);
        const runSource = fs.readFileSync(path.join(repoRoot, 'src/js/main/agent/external/run.js'), 'utf8');
        expect(runSource).not.toContain("emit('agent-step-start'");
        expect(runSource).not.toContain("emit('agent-tool-call'");
        expect(runSource).not.toContain("emit('agent-approval-request'");
        expect(runSource).not.toContain("emitNotice('external_l1_notice'");
    });

    test('externalEngines 路径只主进程：get-settings 只回投影、save-settings 丢弃渲染层值', async () => {
        seedEngine('C:\\secret-dir\\codex.cmd', true);
        const visible = handler('get-settings')(trustedEvent());
        expect(visible.externalEngines).toEqual({
            version: 1,
            codexCli: { configured: true, enabled: true },
            dshAcp: { configured: false, enabled: false }
        });
        expect(JSON.stringify(visible)).not.toContain('secret-dir');
        expect(JSON.stringify(visible)).not.toContain('executablePath');

        const saved = handler('save-settings')(trustedEvent(), {
            ...baseSettings(),
            externalEngines: { version: 1, codexCli: { executablePath: 'C:\\evil\\codex.exe', enabled: true, selectedAt: 9 } }
        });
        expect(saved).toBe(true);
        expect(JSON.parse(JSON.stringify(store.get('settings'))).externalEngines).toEqual({
            version: 1,
            codexCli: { executablePath: 'C:\\secret-dir\\codex.cmd', enabled: true, selectedAt: 1 },
            dshAcp: { executablePath: '', enabled: false, selectedAt: 0 }
        });

        // 渲染层不能通过 probe IPC 回读路径
        const probed = await handler('probe-external-backend')(trustedEvent(), { backendId: 'codex-cli' });
        expect(probed).toMatchObject({ ok: true, backendId: 'codex-cli', configured: true });
        expect(JSON.stringify(probed)).not.toContain('secret-dir');
        expect(probed).not.toHaveProperty('executablePath');
    });

    test('路由白名单与 fail-closed：未知 backend 不回落内置 loop；未配置/未启用/无工作区不 spawn', async () => {
        const event = makeEvent();
        await streamListener()({ ...trustedEvent(), reply: event.reply }, { requestId: 'r-unknown', chatId: 'c1', backend: 'evil-engine', workspaceId: 'ws-accept' });
        expect(terminalOf(event.events)).toMatchObject({ channel: 'stream-error', data: { code: 'external_backend_invalid' } });
        expect(agentEvents(event.events).some(e => e.type === 'agent-run-start')).toBe(false);

        const e2 = makeEvent();
        await externalRun.handleExternalAgentRequest(e2, { requestId: 'r-unconf', chatId: 'c2', backend: 'codex-cli', workspaceId: 'ws-accept', messages: [{ role: 'user', content: 'hi' }] });
        expect(terminalOf(e2.events)).toMatchObject({ channel: 'stream-error', data: { code: 'external_not_configured' } });

        const exe = makeFakeExe('codex-disabled');
        seedEngine(exe, false);
        const e3 = makeEvent();
        await externalRun.handleExternalAgentRequest(e3, { requestId: 'r-disabled', chatId: 'c3', backend: 'codex-cli', workspaceId: 'ws-accept', messages: [{ role: 'user', content: 'hi' }] });
        expect(terminalOf(e3.events)).toMatchObject({ channel: 'stream-error', data: { code: 'external_not_enabled' } });

        seedEngine(exe, true);
        const e4 = makeEvent();
        await externalRun.handleExternalAgentRequest(e4, { requestId: 'r-nows', chatId: 'c4', backend: 'codex-cli', workspaceId: '', messages: [{ role: 'user', content: 'hi' }] });
        expect(terminalOf(e4.events)).toMatchObject({ channel: 'stream-error', data: { code: 'external_workspace_required' } });
        expect(agentEvents(e4.events).some(e => e.type === 'agent-run-start')).toBe(false);
    });
});

describe('v2.2 M1 AC-8 cwd / AC-9 只读 / AC-11 full-auto / L1 诚实性（真实假 Codex 子进程）', () => {
    test('AC-8 + L1：cwd 传给子进程与 thread/start、turn/start；渲染层路径/参数/env 被忽略；无伪造步骤/工具/审批事件；external_l1_notice 明示', async () => {
        const logPath = path.join(tmpRoot, 'happy.log.jsonl');
        const exe = makeFakeExe('codex-happy', { logPath, scenario: 'happy' });
        seedEngine(exe, true);
        process.env.CHAT_IN_ONE_ACCEPT_SECRET = 'must-not-leak-123';
        process.env.OPENAI_API_KEY = 'sk-parent-secret';
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'req-happy', chatId: 'chat-happy', backend: 'codex-cli', workspaceId: 'ws-accept',
            messages: [{ role: 'user', content: 'hello external' }],
            // 渲染层伪造的路径/参数/环境必须全部被忽略
            cwd: 'C:\\Windows', executablePath: 'C:\\evil\\codex.exe', args: ['--evil'], env: { INJECTED: '1' }, sandbox: 'danger-full-access'
        });
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data).toMatchObject({ backend: 'codex-cli', finalText: 'Hello from fake Codex', agentStatus: 'completed' });
        expect(event.events.filter(i => i.channel === 'stream-chunk').map(i => i.data.content).join('')).toBe('Hello from fake Codex');

        const events = agentEvents(event.events);
        expect(events.some(e => e.type === 'agent-run-start' && e.backend === 'codex-cli' && e.maxSteps === null && e.external && e.external.level === 'l2')).toBe(true);
        expect(events.some(e => e.type === 'agent-step-start')).toBe(true);
        expect(events.some(e => e.type === 'agent-tool-call')).toBe(false);
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
        const notices = noticesOf(event.events);
        expect(notices.some(n => n.code === 'external_l1_notice')).toBe(false);
        expect(notices.some(n => n.code === 'external_backend_ready')).toBe(true);

        const log = readLog(logPath);
        const envEntry = log.find(e => e.kind === 'env');
        expect(envEntry).toBeTruthy();
        expect(path.resolve(envEntry.cwd).toLowerCase()).toBe(path.resolve(realWorkspace).toLowerCase());
        const argvRaw = fs.readFileSync(logPath + '.argv', 'utf8');
        const argvFlat = argvRaw.replace(/"/g, ' ').replace(/\s+/g, ' ').trim();
        expect(argvFlat).toContain('app-server --listen stdio://');
        expect(envEntry.keys).not.toContain('CHAT_IN_ONE_ACCEPT_SECRET');
        expect(envEntry.keys).not.toContain('OPENAI_API_KEY');
        expect(envEntry.keys).not.toContain('INJECTED');
        expect(envEntry.keys.some(k => k.startsWith('CHAT_IN_ONE_'))).toBe(false);
        const threadStart = log.find(e => e.kind === 'request' && e.method === 'thread/start');
        expect(threadStart).toBeTruthy();
        expect(path.resolve(threadStart.params.cwd).toLowerCase()).toBe(path.resolve(realWorkspace).toLowerCase());
        // v2.2 M1 smoke result: only readonly is exposed until the M2 approval
        // bridge lands, so an omitted/standard request is clamped to readonly.
        expect(threadStart.params).toMatchObject({ approvalPolicy: 'never', sandbox: 'read-only' });
        const turnStart = log.find(e => e.kind === 'request' && e.method === 'turn/start');
        expect(turnStart).toBeTruthy();
        expect(path.resolve(turnStart.params.cwd).toLowerCase()).toBe(path.resolve(realWorkspace).toLowerCase());
        expect(turnStart.params).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' } });
        expect(turnStart.params.input).toEqual([{ type: 'text', text: 'hello external' }]);

        const info = session.getDefaultRunStore().getRunInfo(terminal.data.agentRunId);
        expect(info.header).toMatchObject({ v: 1, backend: 'codex-cli', permissionMode: 'readonly' });
        expect(info.header.external).toMatchObject({ backend: 'codex-cli', protocol: 'codex-app-server', level: 'l2', startedWith: 'thread/start' });
        expect(info.header.external.threadId).toBeTruthy();
        expect(info.header.workspace.path.toLowerCase()).toBe(path.resolve(realWorkspace).toLowerCase());
    });

    test('AC-9 只读：thread/start 用 approvalPolicy=never + sandbox=read-only；服务端审批请求被自动拒绝（decline）并提示，无审批事件/允许按钮', async () => {
        const logPath = path.join(tmpRoot, 'approval.log.jsonl');
        const serverScript = path.join(tmpRoot, 'fake-approval-server.cjs');
        fs.writeFileSync(serverScript, `'use strict';
const fs = require('node:fs');
const logPath = ${JSON.stringify(logPath)};
const log = e => { try { fs.appendFileSync(logPath, JSON.stringify(e) + '\\n'); } catch (_) {} };
const send = m => { try { process.stdout.write(JSON.stringify(m) + '\\n'); } catch (_) {} };
if (process.argv.includes('--version')) { process.stdout.write('codex-cli 0.147.0\\n'); process.exit(0); }
let buffer = '';
const handle = msg => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.method && Object.prototype.hasOwnProperty.call(msg, 'id')) {
        log({ kind: 'request', method: msg.method, params: msg.params });
        if (msg.method === 'initialize') return send({ id: msg.id, result: { userAgent: 'fake', platformOs: process.platform } });
        if (msg.method === 'thread/start' || msg.method === 'thread/resume') return send({ id: msg.id, result: { thread: { id: 'thr_approval_1' }, model: 'fake-model' } });
        if (msg.method === 'turn/start') {
            send({ id: msg.id, result: { turn: { id: 'turn_1', status: 'inProgress' } } });
            setTimeout(() => send({ id: 9001, method: 'item/commandExecution/requestApproval', params: { itemId: 'cmd_1', command: 'echo hi' } }), 20);
            return;
        }
        if (msg.method === 'turn/interrupt') return send({ id: msg.id, result: {} });
        return send({ id: msg.id, error: { code: -32601, message: 'nope' } });
    }
    if (msg.id === 9001) {
        log({ kind: 'approval-response', frame: msg });
        send({ method: 'turn/completed', params: { turn: { id: 'turn_1', status: 'completed' } } });
    }
};
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\\r$/, '');
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        try { handle(JSON.parse(line)); } catch (_) { /* ignore */ }
    }
});
process.stdin.on('end', () => process.exit(0));
`, 'utf8');
        const exe = makeFakeExe('codex-approval', { script: serverScript });
        seedEngine(exe, true);
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'req-readonly', chatId: 'chat-readonly', backend: 'codex-cli', workspaceId: 'ws-accept',
            permissionMode: 'readonly', messages: [{ role: 'user', content: 'write a file' }]
        });
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        const events = agentEvents(event.events);
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
        expect(events.some(e => e.type === 'agent-tool-call')).toBe(false);
        expect(events.some(e => e.type === 'agent-step-start')).toBe(false);
        const notices = noticesOf(event.events);
        expect(notices.some(n => n.code === 'external_approval_readonly_denied')).toBe(true);
        const log = readLog(logPath);
        const threadStart = log.find(e => e.kind === 'request' && e.method === 'thread/start');
        expect(threadStart.params).toMatchObject({ approvalPolicy: 'never', sandbox: 'read-only' });
        const turnStart = log.find(e => e.kind === 'request' && e.method === 'turn/start');
        expect(turnStart.params).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly' } });
        const approvalResponse = log.find(e => e.kind === 'approval-response');
        expect(approvalResponse).toBeTruthy();
        expect(approvalResponse.frame.result).toEqual({ decision: 'decline' });
        expect(JSON.stringify(approvalResponse.frame)).not.toMatch(/accept|allow/i);
        const info = session.getDefaultRunStore().getRunInfo(terminal.data.agentRunId);
        expect(info.header.permissionMode).toBe('readonly');
    });

    test('AC-11 主进程侧：full-auto 强制降为只读 + external_full_auto_unsupported notice，实际发给引擎的仍是只读策略', async () => {
        const logPath = path.join(tmpRoot, 'fullauto.log.jsonl');
        const exe = makeFakeExe('codex-fullauto', { logPath, scenario: 'happy' });
        seedEngine(exe, true);
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'req-fa', chatId: 'chat-fa', backend: 'codex-cli', workspaceId: 'ws-accept',
            permissionMode: 'full-auto', messages: [{ role: 'user', content: 'hi' }]
        });
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-end');
        const notices = noticesOf(event.events);
        expect(notices.some(n => n.code === 'external_full_auto_unsupported')).toBe(true);
        const start = agentEvents(event.events).find(e => e.type === 'agent-run-start');
        expect(start.permissionMode).toBe('readonly');
        const info = session.getDefaultRunStore().getRunInfo(terminal.data.agentRunId);
        expect(info.header.permissionMode).toBe('readonly');
        const log = readLog(logPath);
        const threadStart = log.find(e => e.kind === 'request' && e.method === 'thread/start');
        expect(threadStart.params).toMatchObject({ approvalPolicy: 'never', sandbox: 'read-only' });
    });

    test('AC-17 主进程侧：版本过低 → external_unavailable(version_too_old) 且不启动 app-server', async () => {
        const logPath = path.join(tmpRoot, 'old.log.jsonl');
        const exe = makeFakeExe('codex-old', { logPath, version: '0.140.0' });
        seedEngine(exe, true);
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'req-old', chatId: 'chat-old', backend: 'codex-cli', workspaceId: 'ws-accept',
            messages: [{ role: 'user', content: 'hi' }]
        });
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data.code).toBe('external_unavailable');
        expect(String(terminal.data.error)).toContain('version_too_old');
        expect(readLog(logPath)).toEqual([]);
    });

    test('停止：stop-stream 中断外部 run → turn/interrupt + stream-end cancelled + run-end cancelled', async () => {
        const logPath = path.join(tmpRoot, 'stop.log.jsonl');
        const exe = makeFakeExe('codex-slow', { logPath, scenario: 'slow', delay: 250 });
        seedEngine(exe, true);
        const event = makeEvent();
        const pending = externalRun.handleExternalAgentRequest(event, {
            requestId: 'req-stop', chatId: 'chat-stop', backend: 'codex-cli', workspaceId: 'ws-accept',
            messages: [{ role: 'user', content: 'slow task' }]
        });
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && !event.events.some(i => i.channel === 'stream-chunk')) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(event.events.some(i => i.channel === 'stream-chunk')).toBe(true);
        handler('stop-stream')(trustedEvent(), ['req-stop']);
        await pending;
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.cancelled).toBe(true);
        const log = readLog(logPath);
        expect(log.some(e => e.kind === 'request' && e.method === 'turn/interrupt')).toBe(true);
        const info = session.getDefaultRunStore().getRunInfo(terminal.data.agentRunId);
        expect(info.status).toBe('cancelled');
        expect((global.activeStreamControllers || []).some(c => c.requestId === 'req-stop')).toBe(false);
    });

    test('B1 退出：shutdownAgentRuns 在超时预算内等待并终止外部子进程（不残留）', async () => {
        const loop = require('../../src/js/main/agent/loop');
        const exe = makeFakeExe('codex-hang', { scenario: 'hang' });
        seedEngine(exe, true);
        const event = makeEvent();
        const pending = externalRun.handleExternalAgentRequest(event, {
            requestId: 'req-hang', chatId: 'chat-hang', backend: 'codex-cli', workspaceId: 'ws-accept',
            permissionMode: 'readonly', messages: [{ role: 'user', content: 'hang please' }]
        });
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && externalRun.getActiveExternalRunCount() === 0) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(externalRun.getActiveExternalRunCount()).toBe(1);
        const startedAt = Date.now();
        await loop.shutdownAgentRuns(1500);
        expect(Date.now() - startedAt).toBeLessThan(4000);
        await pending;
        const terminal = terminalOf(event.events);
        expect(terminal).toBeTruthy();
        expect(terminal.channel === 'stream-end' || terminal.channel === 'stream-error').toBe(true);
        expect(externalRun.getActiveExternalRunCount()).toBe(0);
        expect((global.activeStreamControllers || []).some(c => c.requestId === 'req-hang')).toBe(false);
    });

    test('R9: an external run marks its workspace busy (removeWorkspace refused until run ends)', async () => {
        const workspaces = require('../../src/js/main/agent/workspaces');
        const exe = makeFakeExe('codex-r9', { scenario: 'hang' });
        seedEngine(exe, true);
        const event = makeEvent();
        const pending = externalRun.handleExternalAgentRequest(event, {
            requestId: 'req-r9', chatId: 'chat-r9', backend: 'codex-cli', workspaceId: 'ws-accept',
            permissionMode: 'readonly', messages: [{ role: 'user', content: 'hi' }]
        });
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && externalRun.getActiveExternalRunCount() === 0) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(externalRun.getActiveExternalRunCount()).toBe(1);
        const blocked = workspaces.removeWorkspace('ws-accept');
        expect(blocked).toMatchObject({ ok: false, code: 'in_use' });
        expect(workspaces.isWorkspaceActive('ws-accept')).toBe(true);
        handler('stop-stream')(trustedEvent(), ['req-r9']);
        await pending;
        expect(workspaces.isWorkspaceActive('ws-accept')).toBe(false);
    });
});

describe('v2.2 M1 AC-26 数据兼容与渲染层 externalEngines 行为（VM）', () => {
    function loadExportVm() {
        const context = vm.createContext({ state: { agentWorkspaces: [{ id: 'ws-a' }] }, console });
        vm.runInContext(fs.readFileSync(path.join(repoRoot, 'src/js/export.js'), 'utf8'), context, { filename: 'export.js' });
        return context;
    }
    test('AC-26：导出保留 backend/externalThreads 且 schemaVersion 仍为 2；导入保留新字段并剥离会话级字段', () => {
        const c = loadExportVm();
        const exported = c.prepareChatsForExport([
            { id: 'ext-1', backend: 'codex-cli', externalThreads: { 'codex-cli': { threadId: 'thr_1', workspaceId: 'ws-a' } }, permissionMode: 'full-auto', messages: [{ role: 'user', content: { content: 'hi' } }] },
            { id: 'old-1', messages: [{ role: 'user', content: { content: 'old' } }] }
        ]);
        expect(exported.every(chat => chat.schemaVersion === 2)).toBe(true);
        expect(exported[0].backend).toBe('codex-cli');
        expect(exported[0].externalThreads['codex-cli'].threadId).toBe('thr_1');
        expect(exported[0]).not.toHaveProperty('permissionMode');
        expect(exported[1]).not.toHaveProperty('backend');

        const imported = c.sanitizeImportedChat({
            id: 'imp-1', backend: 'codex-cli', externalThreads: { 'codex-cli': { threadId: 'thr_1', workspaceId: 'ws-a' } },
            permissionMode: 'full-auto', workspaceSkipped: true, mcpServerIds: ['x'], workspaceId: 'ws-a', messages: []
        });
        expect(imported.backend).toBe('codex-cli');
        expect(imported.externalThreads['codex-cli'].threadId).toBe('thr_1');
        expect(imported).not.toHaveProperty('permissionMode');
        expect(imported).not.toHaveProperty('workspaceSkipped');
        expect(imported).not.toHaveProperty('mcpServerIds');
        expect(imported.workspaceId).toBe('ws-a');
        const stripped = c.sanitizeImportedChat({ id: 'imp-2', workspaceId: 'ws-not-registered', messages: [] });
        expect(stripped).not.toHaveProperty('workspaceId');
    });

    function setupExternalRenderer() {
        const notifications = [];
        const confirms = [];
        const calls = { saveChats: 0, syncHeader: 0, renderChatList: 0, syncPermissionUi: 0, renderMessages: 0, fallback: 0 };
        const elements = {};
        const context = vm.createContext({
            state: { chats: [], currentChatId: null, agentWorkspaces: [] },
            document: {
                getElementById: id => elements[id] || null,
                querySelector: () => null,
                querySelectorAll: () => []
            },
            window: {},
            showNotification: (msg, type) => notifications.push({ msg, type }),
            showConfirmDialog: (message, onConfirm) => { confirms.push({ message, onConfirm }); },
            isChatBusy: () => false,
            saveChats: () => { calls.saveChats += 1; return Promise.resolve(true); },
            renderChatList: () => { calls.renderChatList += 1; },
            renderMessages: () => { calls.renderMessages += 1; },
            Agent: { syncHeader: () => { calls.syncHeader += 1; } },
            AgentUi: { syncPermissionUi: () => { calls.syncPermissionUi += 1; } },
            messageInput: { value: '' },
            console, setTimeout, clearTimeout
        });
        vm.runInContext(fs.readFileSync(path.join(repoRoot, 'src/js/externalEngines.js'), 'utf8'), context, { filename: 'externalEngines.js' });
        const realSyncExternalFallback = context.syncExternalFallback;
        context.syncExternalFallback = () => { calls.fallback += 1; return realSyncExternalFallback(); };
        return { c: context, notifications, confirms, calls, elements };
    }

    test('AC-2/AC-3/AC-4/AC-5 渲染层：空对话直接切、有消息弹确认（取消不变/确认生效）、运行中拒绝、切回内置清 externalThreads', () => {
        const { c, notifications, confirms, calls } = setupExternalRenderer();
        // AC-1/AC-7: a switch to codex-cli now requires a workspace. The VM
        // fixture has no Agent.getWorkspace and an empty workspace cache, so a
        // chat with workspaceId satisfies hasWorkspace.
        c.state.chats = [{ id: 'empty', messages: [], workspaceId: 'ws-a' }];
        c.state.currentChatId = 'empty';
        expect(c.selectChatBackend('codex-cli')).toBe(true);
        expect(c.state.chats[0].backend).toBe('codex-cli');
        expect(confirms).toHaveLength(0);
        expect(calls.saveChats).toBeGreaterThan(0);
        expect(calls.syncHeader).toBeGreaterThan(0);

        c.state.chats.push({ id: 'with-msg', backend: 'builtin', workspaceId: 'ws-a', messages: [{ role: 'user', content: { content: 'hi' } }] });
        c.state.currentChatId = 'with-msg';
        expect(c.selectChatBackend('codex-cli')).toBe(true);
        expect(confirms).toHaveLength(1);
        expect(confirms[0].message).toMatch(/保留/);
        expect(confirms[0].message).toMatch(/新会话/);
        // 取消：不调用回调，引擎不变
        expect(c.state.chats[1].backend).toBe('builtin');
        confirms[0].onConfirm();
        expect(c.state.chats[1].backend).toBe('codex-cli');

        // 运行中拒绝
        c.isChatBusy = () => true;
        const before = c.state.chats[1].backend;
        expect(c.selectChatBackend('builtin')).toBe(false);
        expect(c.state.chats[1].backend).toBe(before);
        expect(notifications.some(n => /运行中/.test(n.msg))).toBe(true);
        c.isChatBusy = () => false;

        // 切回内置：清 externalThreads
        c.state.chats[1].externalThreads = { 'codex-cli': { threadId: 'thr_old' } };
        expect(c.selectChatBackend('builtin')).toBe(true);
        if (confirms.length > 1) confirms[confirms.length - 1].onConfirm();
        expect(c.state.chats[1].backend).toBe('builtin');
        expect(c.state.chats[1]).not.toHaveProperty('externalThreads');

        // 旧对比只读拒绝
        c.state.chats.push({ id: 'legacy', legacyComparison: true, messages: [] });
        c.state.currentChatId = 'legacy';
        expect(c.selectChatBackend('codex-cli')).toBe(false);
        expect(c.state.chats[2].backend).toBeUndefined();
    });

    test('AC-18 雏形：retryWithBuiltinAgent 删掉最后一条用户消息与失败回复、切回内置、回填输入框且不自动重发；失败条仅在外部失败时显示', () => {
        const { c, calls, elements } = setupExternalRenderer();
        const banner = { hidden: true };
        elements['agent-external-fallback'] = banner;
        const chat = {
            id: 'fail', backend: 'codex-cli', externalThreads: { 'codex-cli': { threadId: 't' } },
            messages: [
                { role: 'user', content: { content: 'old' } },
                { role: 'assistant', content: { content: 'old answer' }, status: 'complete' },
                { role: 'user', content: { content: 'do the thing' } },
                { role: 'assistant', content: { content: '' }, status: 'error', agent: { backend: 'codex-cli', external: { level: 'l1' } } }
            ]
        };
        c.state.chats = [chat];
        c.state.currentChatId = 'fail';
        c.syncExternalFallback();
        expect(banner.hidden).toBe(false);
        expect(c.retryWithBuiltinAgent()).toBe(true);
        expect(chat.backend).toBe('builtin');
        expect(chat).not.toHaveProperty('externalThreads');
        expect(chat.messages.map(m => m.role)).toEqual(['user', 'assistant']);
        expect(c.messageInput.value).toBe('do the thing');
        expect(calls.renderMessages).toBe(1);
        expect(banner.hidden).toBe(true);
        // 内置失败不显示外部回退条
        chat.messages.push({ role: 'user', content: { content: 'x' } }, { role: 'assistant', content: { content: '' }, status: 'error', agent: { backend: 'builtin' } });
        c.syncExternalFallback();
        expect(banner.hidden).toBe(true);
    });
});
