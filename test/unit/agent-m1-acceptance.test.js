// Agent M1 独立验收测试（PRD v1 验收标准中 M1 可验证部分）。
// 与客户端开发按模块划分的单元测试不同：这里通过真实主进程 IPC 注册 + 真实 Store(SimpleStore) +
// 真实网络层/回环 HTTP 夹具，从产品验收口径验证：旧数据兼容、普通聊天路由不回归、
// 未选工作区/伪造工作区路径的处理、只读工具自动执行且越界原因同时回给用户和模型、IPC 安全边界。
// 未实现的模块会以 [未实现] / [接口不符] 前缀失败，便于与产品缺陷区分。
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
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-accept-'));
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
const PLANNED_FILES = [
    'src/js/main/modelTransport.js',
    'src/js/main/agent/loop.js',
    'src/js/main/agent/session.js',
    'src/js/main/agent/workspaces.js',
    'src/js/main/agent/tools/registry.js',
    'src/js/main/agent/tools/filesystem.js',
    'src/js/main/agent/tools/search.js',
    'src/js/main/agent/tools/web.js'
];

let userData;
let workspaceDir;
let outsideDir;
let server;
let endpoint;
let snapshots;
let harness = null;
let scenarioBodies = new Map();
let scenarioCounts = new Map();
let privatePageHits = 0;

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const delayResponse = (ms, action) => new Promise(resolve => setTimeout(() => { action(); resolve(); }, ms));
function withTimeout(promise, ms, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        Promise.resolve(promise).then(
            value => { clearTimeout(timer); resolve(value); },
            error => { clearTimeout(timer); reject(error); }
        );
    });
}
function contentText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
    if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
    return JSON.stringify(content);
}
function parseToolContent(content) {
    if (typeof content !== 'string') return content;
    try { return JSON.parse(content); } catch (error) { return content; }
}
function isToolError(content) {
    const parsed = parseToolContent(content);
    if (parsed && typeof parsed === 'object') {
        if (parsed.ok === false || parsed.success === false || parsed.isError === true || parsed.error) return true;
        if (parsed.ok === true || parsed.success === true) return false;
    }
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    return /error|错误|拒绝|越界|outside|denied|invalid/i.test(text);
}
function reasonText(event) {
    if (!event) return '';
    const parts = [];
    for (const key of ['error', 'message', 'outputPreview', 'preview', 'reason']) {
        if (event[key] !== undefined) parts.push(typeof event[key] === 'string' ? event[key] : JSON.stringify(event[key]));
    }
    return parts.join(' ');
}
function eventTypeOf(event) {
    return event && (event.type || event.event || event.eventType) || '';
}
function payloadOf(event) {
    if (!event || typeof event !== 'object') return event;
    for (const key of ['payload', 'data']) {
        if (event[key] && typeof event[key] === 'object' && !Array.isArray(event[key])) return { ...event, ...event[key] };
    }
    return event;
}
function agentEvents(events) {
    // 计划约定生命周期事件走 agent-event 通道并在 payload 中带 type；
    // 同时兼容按事件名分通道的实现（用通道名补出事件类型），避免把协议细节重复断言。
    return events
        .filter(item => item && (item.channel === 'agent-event' || String(item.channel || '').startsWith('agent-')))
        .map(item => {
            const data = payloadOf(item.data);
            if (data && !data.type && !data.event && !data.eventType && String(item.channel).startsWith('agent-')) {
                return { ...data, type: item.channel };
            }
            return data;
        });
}
function scenarioOf(body) {
    for (const message of (body && body.messages) || []) {
        const text = contentText(message.content);
        const match = text.match(/\[\[agent-e2e:([a-z0-9-]+)\]\]/i);
        if (match) return match[1];
    }
    return 'unknown';
}
function trustedEvent() {
    return {
        senderFrame: {
            url: pathToFileURL(path.resolve(repoRoot, 'index.html')).href,
            parent: null
        }
    };
}
function notImplemented(message) {
    return new Error('[未实现] ' + message);
}
function snapshotStore() {
    const store = getStore();
    return {
        settings: JSON.parse(JSON.stringify(store.get('settings'))),
        chats: JSON.parse(JSON.stringify(store.get('chats'))),
        workspaces: JSON.parse(JSON.stringify(store.get('agentWorkspaces'))),
        modelSupport: JSON.parse(JSON.stringify(store.get('agentModelSupport')))
    };
}
function normalizeWorkspace(added, expectedDir) {
    if (!added) return null;
    if (added.workspace && added.workspace.id) return added.workspace;
    if (Array.isArray(added.workspaces)) {
        const wanted = process.platform === 'win32' ? path.resolve(expectedDir).toLowerCase() : path.resolve(expectedDir);
        const hit = added.workspaces.find(item => item && item.path && (process.platform === 'win32' ? path.resolve(item.path).toLowerCase() : path.resolve(item.path)) === wanted);
        if (hit) return hit;
    }
    if (added.id) return added;
    return null;
}

// ---------------------------------------------------------------------------
// 回环模型夹具
// ---------------------------------------------------------------------------
const toolCallJson = (calls) => ({
    choices: [{
        message: {
            role: 'assistant', content: null,
            tool_calls: calls.map(([id, name, args]) => ({
                id, type: 'function',
                function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }
            }))
        },
        finish_reason: 'tool_calls'
    }],
    usage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
    model: 'accept-model'
});
const finalJson = (text) => ({
    choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    model: 'accept-model'
});

async function handleRequest(req, res) {
    try {
        if (req.method !== 'POST') {
            if (req.url && req.url.startsWith('/private')) privatePageHits += 1;
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('not found');
            return;
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const scenario = scenarioOf(body);
        const step = scenarioCounts.get(scenario) || 0;
        scenarioCounts.set(scenario, step + 1);
        if (!scenarioBodies.has(scenario)) scenarioBodies.set(scenario, []);
        scenarioBodies.get(scenario).push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (scenario === 'chat') {
            res.end(JSON.stringify(finalJson('CHAT-REGRESSION-OK')));
            return;
        }
        if (scenario === 'no-workspace') {
            if (step === 0) { res.end(JSON.stringify(toolCallJson([['nw_read_1', 'read_file', { path: 'README.md' }]]))); return; }
            res.end(JSON.stringify(finalJson('NO-WORKSPACE-DONE')));
            return;
        }
        if (scenario === 'fake-workspace') {
            if (step === 0) { res.end(JSON.stringify(toolCallJson([['fake_read_1', 'read_file', { path: 'secret.txt' }]]))); return; }
            res.end(JSON.stringify(finalJson('FAKE-WORKSPACE-DONE')));
            return;
        }
        if (scenario === 'ac3') {
            if (step === 0) {
                res.end(JSON.stringify(toolCallJson([
                    ['ac3_read_out', 'read_file', { path: '../outside/secret.txt' }],
                    ['ac3_grep_in', 'grep', { pattern: 'auto-marker', path: 'src' }]
                ])));
                return;
            }
            res.end(JSON.stringify(finalJson('AC3-DONE')));
            return;
        }
        if (scenario === 'five-steps') {
            if (step < 5) {
                res.end(JSON.stringify(toolCallJson([[`fs_call_${step + 1}`, 'list_dir', { path: '.' }]])));
                return;
            }
            res.end(JSON.stringify(finalJson('FIVE-STEPS-DONE')));
            return;
        }
        res.end(JSON.stringify(finalJson('UNKNOWN-SCENARIO')));
    } catch (error) {
        if (!res.headersSent) res.writeHead(500);
        try { res.end(String(error && error.stack || error)); } catch (err) { /* ignore */ }
    }
}

// ---------------------------------------------------------------------------
// 主进程 IPC 测试夹具
// ---------------------------------------------------------------------------
async function ensureHarness() {
    if (harness) return harness;
    const missingFiles = PLANNED_FILES.filter(rel => !fs.existsSync(path.join(repoRoot, rel)));
    if (missingFiles.length) throw notImplemented('计划中的 M1 模块尚未创建: ' + missingFiles.join(', '));
    let ipcModule;
    try {
        ipcModule = require('../../src/js/main/ipc');
    } catch (error) {
        if (error && error.code === 'MODULE_NOT_FOUND') throw notImplemented('加载主进程 IPC/Agent 模块失败: ' + error.message);
        throw error;
    }
    try {
        ipcModule.setupIpcHandlers();
    } catch (error) {
        if (error && /Cannot find module/.test(String(error.message))) throw notImplemented('setupIpcHandlers 加载 Agent 模块失败: ' + error.message);
        throw error;
    }
    const handleMap = new Map();
    for (const call of electron.ipcMain.handle.mock.calls) handleMap.set(call[0], call[1]);
    const onMap = new Map();
    for (const call of electron.ipcMain.on.mock.calls) onMap.set(call[0], call[1]);
    if (!onMap.has('send-message-stream')) throw notImplemented('IPC 通道未注册: send-message-stream');
    for (const channel of ['add-agent-workspace', 'list-agent-runs', 'get-agent-run', 'get-agent-tool-result']) {
        if (!handleMap.has(channel)) throw notImplemented('IPC 通道未注册: ' + channel);
    }
    electron.dialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [workspaceDir] });
    const added = await handleMap.get('add-agent-workspace')(trustedEvent(), { defaultPath: workspaceDir });
    const workspace = normalizeWorkspace(added, workspaceDir);
    if (!workspace || typeof workspace.id !== 'string' || !workspace.id) {
        throw new Error('[接口不符] add-agent-workspace 未返回 workspace.id: ' + JSON.stringify(added));
    }
    harness = { handleMap, onMap, workspaceId: workspace.id, workspacePath: workspace.path || workspaceDir };
    return harness;
}

function agentPayload({ scenario, requestId, chatId = 'accept-chat', workspaceId, maxSteps, extra = {} }) {
    return {
        requestId, chatId, providerId: 'accept-p1', modelName: 'accept-model', endpoint,
        systemPrompt: '你是验收测试 Agent。',
        messages: [{ role: 'user', content: `[[agent-e2e:${scenario}]] 验收场景 ${scenario}` }],
        enableThinking: false, mcpServerIds: [],
        mode: 'agent', workspaceId,
        agent: maxSteps ? { maxSteps } : {},
        modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: [],
        ...extra
    };
}
function chatPayload({ scenario, requestId, chatId = 'accept-chat' }) {
    return {
        requestId, chatId, providerId: 'accept-p1', modelName: 'accept-model', endpoint,
        systemPrompt: 'legacy system prompt',
        messages: [{ role: 'user', content: `[[agent-e2e:${scenario}]] 普通聊天` }],
        enableThinking: false, mcpServerIds: []
    };
}

async function sendThroughIpc(payload, timeout = 10000) {
    const h = await ensureHarness();
    const events = [];
    let settle;
    let settled = false;
    const terminalPromise = new Promise(resolve => { settle = resolve; });
    const event = trustedEvent();
    event.reply = (channel, data) => {
        events.push({ channel, data });
        if (!settled && (channel === 'stream-end' || channel === 'stream-error') && data && data.requestId === payload.requestId) {
            settled = true;
            settle({ channel, data });
        }
    };
    try {
        h.onMap.get('send-message-stream')(event, payload);
    } catch (error) {
        throw error;
    }
    let terminal;
    try {
        terminal = await withTimeout(terminalPromise, timeout, `等待 stream-end/stream-error 超时（${payload.requestId}），已收到事件: ${JSON.stringify(events.map(item => item.channel))}`);
    } catch (error) {
        throw error;
    }
    return { events, terminal };
}
function toolMessagesOf(body) {
    return ((body && body.messages) || []).filter(message => message && message.role === 'tool');
}

beforeAll(async () => {
    userData = electron.__userData;
    workspaceDir = path.join(userData, 'workspace');
    outsideDir = path.join(userData, 'outside');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Acceptance Fixture\nREADME-ACCEPT-UNIQUE\n');
    fs.writeFileSync(path.join(workspaceDir, 'src', 'app.js'), "// auto-marker-accept-1\nconst marker = 'auto-marker';\nmodule.exports = marker;\n");
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE-SECRET-DO-NOT-LEAK');

    server = http.createServer(handleRequest);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${server.address().port}/v1`;

    const configFile = path.join(userData, 'config.json');
    const legacySettings = {
        theme: 'dark',
        systemPrompt: 'legacy prompt',
        providers: [{ id: 'legacy', name: 'Legacy', endpoint: 'https://legacy.invalid/v1', apiKey: 'legacy-key', models: 'legacy-model' }],
        skills: [{ id: 's1', name: 'Skill', desc: 'd', prompt: 'p' }],
        mcpServers: [],
        enableThinking: false
    };
    const legacyChats = [{ id: 'old-chat-1', title: 'legacy', model: 'legacy|legacy-model', messages: [{ role: 'user', content: { content: 'hello legacy' } }] }];
    fs.writeFileSync(configFile, JSON.stringify({ settings: legacySettings, chats: legacyChats }, null, 2));

    await initStore();
    const first = snapshotStore();
    // 预置部分 Agent 配置后再次初始化：只应补缺失键，不得覆盖用户已有值
    const currentConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    currentConfig.settings = {
        ...(currentConfig.settings || {}),
        agent: { ...(currentConfig.settings && currentConfig.settings.agent || {}), maxSteps: 7, allowPrivateNetworkFetch: true }
    };
    fs.writeFileSync(configFile, JSON.stringify(currentConfig, null, 2));
    await initStore();
    const second = snapshotStore();
    snapshots = { first, second, legacyChats };

    const store = getStore();
    const currentSettings = JSON.parse(JSON.stringify(store.get('settings')));
    currentSettings.theme = 'light';
    currentSettings.enableThinking = false;
    currentSettings.skills = [];
    currentSettings.mcpServers = [];
    currentSettings.providers = [{
        id: 'accept-p1', name: 'Accept', endpoint,
        apiKey: 'accept-secret-key', models: 'accept-model', visibleModels: 'accept-model',
        allModels: JSON.stringify([{ id: 'accept-model', context_length: 8192 }])
    }];
    currentSettings.agent = { ...(currentSettings.agent || {}), maxSteps: 20, allowPrivateNetworkFetch: false, toolResultMaxChars: 24000 };
    store.set('settings', currentSettings);
    store.set('chats', []);
});

afterAll(async () => {
    if (server) {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (error) { /* ignore */ }
});

beforeEach(() => {
    scenarioBodies = new Map();
    scenarioCounts = new Map();
    privatePageHits = 0;
});

// ---------------------------------------------------------------------------
// 验收用例
// ---------------------------------------------------------------------------
describe('Agent M1 独立验收（PRD v1）', () => {
    test('PRD 兼容：initStore 为旧数据补齐 Agent 默认值，且不覆盖已有值/历史对话', () => {
        const first = snapshots.first;
        const second = snapshots.second;
        if (!first.settings || !first.settings.agent) throw notImplemented('initStore 尚未给旧 settings 补 settings.agent 默认值');
        if (!Array.isArray(first.workspaces)) throw notImplemented('initStore 尚未补顶层 agentWorkspaces 默认值');
        if (!first.modelSupport || typeof first.modelSupport !== 'object') throw notImplemented('initStore 尚未补顶层 agentModelSupport 默认值');
        expect(first.settings.agent).toMatchObject({
            version: 1,
            maxSteps: 20,
            maxToolCallsPerStep: 16,
            commandTimeoutMs: 60000,
            fetchTimeoutMs: 20000,
            toolResultMaxChars: 24000,
            allowPrivateNetworkFetch: false
        });
        expect(first.settings.agent).not.toHaveProperty('mcpToolPolicy');
        expect(first.settings.agent.maxSteps).toBeGreaterThanOrEqual(1);
        expect(first.settings.agent.maxSteps).toBeLessThanOrEqual(50);
        expect(first.settings.theme).toBe('dark');
        expect(first.settings.systemPrompt).toBe('legacy prompt');
        expect(first.settings.providers.map(provider => provider.id)).toEqual(['legacy']);
        expect(first.chats).toEqual(snapshots.legacyChats);
        expect(first.workspaces).toEqual([]);
        expect(first.modelSupport).toEqual({});

        expect(second.settings.agent.maxSteps).toBe(7);
        expect(second.settings.agent.allowPrivateNetworkFetch).toBe(true);
        expect(second.settings.agent.toolResultMaxChars).toBe(24000);
        expect(second.chats).toEqual(snapshots.legacyChats);
        expect(second.settings.theme).toBe('dark');
    });

    test('v2 Phase B1：未携带 mode 的请求默认走 Agent 路径（旧 mode 字段被忽略），请求体带 tools 且有 agent 事件', async () => {
        const requestId = 'req-chat-regression';
        const { events, terminal } = await sendThroughIpc(chatPayload({ scenario: 'chat', requestId }));
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('CHAT-REGRESSION-OK');
        const bodies = scenarioBodies.get('chat') || [];
        expect(bodies).toHaveLength(1);
        expect(Array.isArray(bodies[0].tools) && bodies[0].tools.length).toBeGreaterThan(0);
        expect(bodies[0].tool_choice).toBe('auto');
        expect(JSON.stringify(bodies[0].tools)).toContain('read_file');
        expect(agentEvents(events).some(event => eventTypeOf(event) === 'agent-run-start')).toBe(true);
        const text = events
            .filter(item => item.channel === 'stream-chunk' && item.data && typeof item.data.content === 'string')
            .map(item => item.data.content).join('');
        expect(text).toBe('CHAT-REGRESSION-OK');
    });

    test('PRD AC2：未选择工作区时文件工具被拒绝，错误回传模型且会话继续（不被当作 run 失败）', async () => {
        const requestId = 'req-no-workspace';
        const { events, terminal } = await sendThroughIpc(agentPayload({ scenario: 'no-workspace', requestId }));
        const bodies = scenarioBodies.get('no-workspace') || [];
        expect(bodies).toHaveLength(2);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        const tools = toolMessagesOf(bodies[1]);
        expect(tools).toHaveLength(1);
        expect(tools[0].tool_call_id).toBe('nw_read_1');
        expect(isToolError(tools[0].content)).toBe(true);
        const parsed = parseToolContent(tools[0].content);
        const parsedResult = parsed && parsed.result && typeof parsed.result === 'object' ? { ...parsed, ...parsed.result } : parsed;
        expect(parsedResult && parsedResult.error && parsedResult.error.code).toBe('workspace_required');
        expect(contentText(tools[0].content)).toMatch(/workspace|工作区|目录/i);
        const resultEvent = agentEvents(events).find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'nw_read_1');
        expect(resultEvent).toBeTruthy();
        expect(payloadOf(resultEvent).status).toBe('error');
        expect(payloadOf(resultEvent).error && payloadOf(resultEvent).error.code).toBe('workspace_required');
        expect(reasonText(payloadOf(resultEvent))).toMatch(/workspace|工作区|目录/i);
    });

    test('PRD AC3/安全性：只读工具自动执行（无审批事件），越界读取被拒且原因同时出现在事件和模型 transcript 中', async () => {
        const h = await ensureHarness();
        const requestId = 'req-ac3';
        const { events, terminal } = await sendThroughIpc(agentPayload({ scenario: 'ac3', requestId, workspaceId: h.workspaceId }));
        const bodies = scenarioBodies.get('ac3') || [];
        expect(bodies).toHaveLength(2);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        const approvalEvents = agentEvents(events).filter(event => eventTypeOf(event) === 'agent-approval-request');
        expect(approvalEvents).toEqual([]);
        const tools = toolMessagesOf(bodies[1]);
        expect(tools.map(message => message.tool_call_id)).toEqual(['ac3_read_out', 'ac3_grep_in']);
        expect(isToolError(tools[0].content)).toBe(true);
        expect(contentText(tools[0].content)).not.toContain('OUTSIDE-SECRET-DO-NOT-LEAK');
        expect(contentText(tools[0].content)).toMatch(/outside|workspace|越界|工作区|路径/i);
        expect(isToolError(tools[1].content)).toBe(false);
        expect(contentText(tools[1].content)).toContain('app.js');
        expect(contentText(tools[1].content)).toContain('auto-marker');
        const eventsForResult = agentEvents(events).filter(event => eventTypeOf(event) === 'agent-tool-result');
        const deniedEvent = eventsForResult.find(event => payloadOf(event).callId === 'ac3_read_out');
        expect(deniedEvent).toBeTruthy();
        expect(payloadOf(deniedEvent).status).toBe('error');
        expect(reasonText(payloadOf(deniedEvent))).toMatch(/outside|workspace|越界|工作区|路径/i);
        const allowedEvent = eventsForResult.find(event => payloadOf(event).callId === 'ac3_grep_in');
        expect(allowedEvent).toBeTruthy();
        expect(payloadOf(allowedEvent).status).toBe('ok');
    });

    test('PRD AC5：需要 5 步工具的任务持续执行到最终回答，所有工具结果按顺序回填', async () => {
        const h = await ensureHarness();
        const requestId = 'req-five-steps';
        const { events, terminal } = await sendThroughIpc(agentPayload({ scenario: 'five-steps', requestId, workspaceId: h.workspaceId }));
        const bodies = scenarioBodies.get('five-steps') || [];
        expect(bodies).toHaveLength(6);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        for (let index = 1; index < bodies.length; index++) {
            const tools = toolMessagesOf(bodies[index]);
            expect(tools.map(message => message.tool_call_id)).toEqual(Array.from({ length: index }, (_, offset) => `fs_call_${offset + 1}`));
            for (const message of tools) {
                expect(isToolError(message.content)).toBe(false);
                expect(contentText(message.content)).toContain('README.md');
            }
        }
        const results = agentEvents(events).filter(event => eventTypeOf(event) === 'agent-tool-result');
        expect(results).toHaveLength(5);
        for (const result of results) expect(payloadOf(result).status).toBe('ok');
        const text = events
            .filter(item => item.channel === 'stream-chunk' && item.data && typeof item.data.content === 'string')
            .map(item => item.data.content).join('');
        expect(text).toBe('FIVE-STEPS-DONE');
    });

    test('信任边界：渲染层传入的 workspacePath/workspace.path 不能绕过工作区注册表读取任意外部目录', async () => {
        const requestId = 'req-fake-workspace';
        const payload = agentPayload({
            scenario: 'fake-workspace', requestId,
            extra: { workspaceId: undefined, workspacePath: outsideDir, workspace: { id: 'fake-ws', name: 'fake', path: outsideDir } }
        });
        const { events } = await sendThroughIpc(payload);
        const bodies = scenarioBodies.get('fake-workspace') || [];
        const allText = JSON.stringify({ bodies, events });
        expect(allText).not.toContain('OUTSIDE-SECRET-DO-NOT-LEAK');
        if (bodies.length >= 2) {
            const tools = toolMessagesOf(bodies[1]);
            const fakeRead = tools.find(message => message.tool_call_id === 'fake_read_1');
            expect(fakeRead).toBeTruthy();
            expect(isToolError(fakeRead.content)).toBe(true);
            expect(contentText(fakeRead.content)).toMatch(/workspace|工作区|outside|越界|path/i);
        }
    });

    test('IPC 安全：agent 运行记录接口拒绝路径穿越 runId，并拒绝非主框架发送者', async () => {
        const h = await ensureHarness();
        const getRun = h.handleMap.get('get-agent-run');
        expect(typeof getRun).toBe('function');
        for (const runId of ['../../package.json', '..\\..\\package.json', '/etc/passwd', '']) {
            let thrown = null;
            let result;
            try { result = await getRun(trustedEvent(), { runId }); } catch (error) { thrown = error; }
            const serialized = JSON.stringify({ result: result === undefined ? null : result, message: thrown && thrown.message || '' });
            expect(serialized).not.toContain('devDependencies');
            expect(serialized).not.toContain('"chat-in-one"');
            const rejected = !!thrown || (result && (result.ok === false || result.error));
            expect(rejected).toBe(true);
        }
        const getToolResult = h.handleMap.get('get-agent-tool-result');
        if (typeof getToolResult === 'function') {
            let thrown = null;
            let result;
            try { result = await getToolResult(trustedEvent(), { runId: '../../package.json', callId: 'x' }); } catch (error) { thrown = error; }
            expect(!!thrown || (result && (result.ok === false || result.error))).toBe(true);
            expect(JSON.stringify({ result, message: thrown && thrown.message || '' })).not.toContain('devDependencies');
        }
        const untrusted = { senderFrame: { url: pathToFileURL(path.join(repoRoot, 'evil.html')).href, parent: null } };
        expect(() => getRun(untrusted, { runId: 'run_12345678' })).toThrow(/Blocked IPC/);
    });
});
