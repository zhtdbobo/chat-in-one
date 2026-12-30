// Agent v2 Phase A 独立验收（直答 / 三档权限 / 工作区第一屏 / MCP 进 Agent 循环）。
// 只从主进程真实 loop（真实 store + 回环 HTTP 夹具）与公开契约验证，不重复开发单测。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

jest.setTimeout(60000);

jest.mock('electron', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-v2-accept-'));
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
        dialog: { showOpenDialog: jest.fn(), showMessageBox: jest.fn(async () => ({ response: 0 })) },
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
jest.mock('../../src/js/main/permissionConfirmDialog', () => ({
    showStyledPermissionConfirm: jest.fn(async () => ({ response: 0 }))
}));
const permissionConfirmMock = require('../../src/js/main/permissionConfirmDialog').showStyledPermissionConfirm;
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
// A4: mock MCP client so we can count sessions/connect/callTool without spawning processes.
jest.mock('../../src/js/main/mcpClient', () => ({
    getMcpTools: jest.fn(),
    closeMcpSession: jest.fn().mockResolvedValue(),
    cleanupMcpClients: jest.fn().mockResolvedValue(),
    activeMcpSessions: new Set()
}));

const electron = require('electron');
const { initStore, getStore } = require('../../src/js/main/store');
const permissions = require('../../src/js/main/agent/permissions');
const mcpClient = require('../../src/js/main/mcpClient');
const mcpBridge = require('../../src/js/main/agent/tools/mcpBridge');

const repoRoot = path.resolve(__dirname, '../..');
let handleMap;
let onMap;
let userData;

function trustedEvent() {
    return { senderFrame: { url: pathToFileURL(path.resolve(repoRoot, 'index.html')).href, parent: null } };
}
function makeTempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function cleanupDir(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (error) { /* ignore */ } }
function pathKey(value) { const r = path.resolve(value); return process.platform === 'win32' ? r.toLowerCase() : r; }
function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (error) { reject(error); } });
        req.on('error', reject);
    });
}
function jsonOk(res, text, modelName = 'm1') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: modelName
    }));
}
function jsonToolCall(res, calls) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: null, tool_calls: calls.map(([id, name, args]) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args || {}) } })) }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm1'
    }));
}

function configureModel({ endpoint, modelName = 'm1', providerId = 'p1', apiKey = 'stored-secret-key' }) {
    const store = getStore();
    const settings = JSON.parse(JSON.stringify(store.get('settings')));
    settings.providers = [{
        id: providerId, name: providerId, endpoint, apiKey,
        models: modelName, visibleModels: modelName,
        allModels: JSON.stringify([{ id: modelName, context_length: 8192 }])
    }];
    settings.agent = { ...(settings.agent || {}), maxSteps: 20, toolResultMaxChars: 24000 };
    store.set('settings', settings);
    return { providerId, modelName, endpoint };
}
function setMcpServers(servers) {
    const settings = JSON.parse(JSON.stringify(getStore().get('settings')));
    settings.mcpServers = servers || [];
    getStore().set('settings', settings);
}
function clearAgentModelSupport() { getStore().set('agentModelSupport', {}); }

function openAgentSession(overrides = {}) {
    const listener = onMap.get('send-message-stream');
    if (typeof listener !== 'function') throw new Error('[未实现] send-message-stream 监听器不存在');
    const requestId = overrides.requestId || ('req-v2-' + Math.random().toString(36).slice(2, 10));
    const payload = {
        requestId, chatId: 'chat-v2-accept', providerId: 'p1', modelName: 'm1',
        systemPrompt: 'v2 acceptance', messages: [{ role: 'user', content: 'v2 task' }],
        enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId: null,
        agent: { maxSteps: 8 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: [],
        ...overrides
    };
    const events = [];
    let settle;
    let settled = false;
    const terminalPromise = new Promise(resolve => { settle = resolve; });
    const event = trustedEvent();
    event.reply = (channel, data) => {
        events.push({ channel, data });
        if (!settled && (channel === 'stream-end' || channel === 'stream-error') && data && data.requestId === requestId) {
            settled = true;
            settle({ channel, data });
        }
    };
    listener(event, payload);
    return { requestId, payload, events, terminalPromise };
}
async function waitFor(predicate, timeout = 5000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (predicate()) return true;
        await new Promise(resolve => setTimeout(resolve, 15));
    }
    return false;
}
// PA-B1: full-auto only through the main-process grant channel (native
// confirmation + one-time token applied by set-agent-permission-mode).
async function grantFullAuto(chatId, workspaceId, confirmResponse = 0) {
    // V21-A1: request-agent-permission-mode requires a stored chat whose
    // workspaceId equals the requested workspace.
    const store = getStore();
    const chats = Array.isArray(store.get('chats')) ? store.get('chats') : [];
    if (!chats.some(chat => chat && chat.id === chatId)) {
        store.set('chats', [...chats, { id: chatId, title: chatId, workspaceId, messages: [] }]);
    }
    permissionConfirmMock.mockReset();
    permissionConfirmMock.mockResolvedValue({ response: confirmResponse });
    const requested = await handleMap.get('request-agent-permission-mode')(trustedEvent(), { chatId, mode: 'full-auto', workspaceId });
    expect(requested && requested.ok).toBe(true);
    expect(requested.confirmationToken).toBeTruthy();
    expect(permissionConfirmMock).toHaveBeenCalled();
    const applied = await handleMap.get('set-agent-permission-mode')(trustedEvent(), { chatId, mode: 'full-auto', confirmationToken: requested.confirmationToken });
    expect(applied && applied.ok).toBe(true);
    expect(applied.mode).toBe('full-auto');
    return { requested, applied };
}
// Re-applying with a used/missing token must fail (one-time confirmation).
async function expectSetRejected(chatId, mode, token) {
    const rejected = await handleMap.get('set-agent-permission-mode')(trustedEvent(), { chatId, mode, confirmationToken: token });
    expect(rejected.ok).toBe(false);
    expect(typeof rejected.code).toBe('string');
    return rejected;
}
function agentEventsOf(events) {
    return events.filter(item => item.channel === 'agent-event').map(item => item.data);
}
function typeOf(event) { return event && (event.type || event.event || event.eventType) || ''; }
function readRunRecords(runId) {
    const file = path.join(userData, 'agent-runs', runId + '.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}
function listRunFiles() {
    const dir = path.join(userData, 'agent-runs');
    try { return fs.readdirSync(dir).filter(name => name.endsWith('.jsonl')).sort(); } catch (_) { return []; }
}
function contentText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
    if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
    return JSON.stringify(content);
}
function parseToolContent(content) { try { return JSON.parse(content); } catch (_) { return content; } }

beforeAll(async () => {
    userData = electron.__userData;
    await initStore();
    const store = getStore();
    const settings = JSON.parse(JSON.stringify(store.get('settings')));
    settings.theme = 'light';
    settings.skills = [];
    settings.mcpServers = [];
    settings.enableThinking = false;
    settings.providers = [{
        id: 'p1', name: 'P1', endpoint: 'https://api.example.invalid/v1',
        apiKey: 'stored-secret-key', models: 'm1', visibleModels: 'm1'
    }];
    settings.agent = {
        ...(settings.agent || {}), maxSteps: 20, toolResultMaxChars: 24000,
        allowPrivateNetworkFetch: false, commandTimeoutMs: 60000,
        maxToolCallsPerStep: 16, maxToolCallsPerRun: 200
    };
    store.set('settings', settings);
    store.set('chats', []);
    store.set('agentWorkspaces', []);
    store.set('agentModelSupport', {});
    const ipcModule = require('../../src/js/main/ipc');
    ipcModule.setupIpcHandlers();
    handleMap = new Map();
    for (const call of electron.ipcMain.handle.mock.calls) handleMap.set(call[0], call[1]);
    onMap = new Map();
    for (const call of electron.ipcMain.on.mock.calls) onMap.set(call[0], call[1]);
});

afterAll(() => { cleanupDir(userData); });

beforeEach(() => {
    clearAgentModelSupport();
    mcpClient.getMcpTools.mockReset();
    mcpClient.closeMcpSession.mockClear();
    mcpClient.cleanupMcpClients.mockClear();
    const settings = JSON.parse(JSON.stringify(getStore().get('settings')));
    settings.mcpServers = [];
    getStore().set('settings', settings);
});

// ---------------------------------------------------------------------------
// A1 按次直答
// ---------------------------------------------------------------------------
describe('A1 直答退场（v2.1：所有发送一律走 Agent 循环）', () => {
    test('direct:true 被忽略：仍按 Agent 执行（带 tools/agent 事件/run 文件），凭据只走 resolveStoredProvider', async () => {
        const captured = [];
        const server = http.createServer(async (req, res) => {
            const body = await readBody(req);
            captured.push({ body, authorization: req.headers.authorization });
            return jsonOk(res, 'DIRECT-ANSWER-OK');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const beforeFiles = listRunFiles();
            const session = openAgentSession({
                requestId: 'req-v2-direct', chatId: 'chat-v2-direct', direct: true,
                endpoint: 'https://attacker.invalid/v1', apiKey: 'attacker-key',
                systemPrompt: 'SYSTEM-DIRECT-ONLY', messages: [{ role: 'user', content: '直答一下' }]
            });
            const terminal = await session.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.error).toBeUndefined();
            expect(terminal.data.direct).toBeUndefined();
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.agentRunId).toBeTruthy();
            expect(terminal.data.finalText).toBe('DIRECT-ANSWER-OK');
            expect(captured.length).toBe(1);
            const body = captured[0].body;
            expect(Array.isArray(body.tools) && body.tools.length > 0).toBe(true);
            expect(body.tool_choice).toBe('auto');
            expect(body).not.toHaveProperty('stream');
            expect(body).not.toHaveProperty('stream_options');
            expect(body).not.toHaveProperty('max_tokens');
            expect(body).not.toHaveProperty('max_completion_tokens');
            expect(body).not.toHaveProperty('max_output_tokens');
            expect(captured[0].authorization).toBe('Bearer ' + getStore().get('settings').providers[0].apiKey);
            const system = body.messages.find(message => message.role === 'system');
            expect(contentText(system.content)).toContain('SYSTEM-DIRECT-ONLY');
            expect(contentText(system.content)).toMatch(/你正在以 Agent 模式工作|不可信数据/);
            expect(session.events.some(item => item.channel === 'agent-event')).toBe(true);
            expect(agentEventsOf(session.events).filter(item => typeOf(item) === 'agent-approval-request').length).toBe(0);
            expect(listRunFiles().length).toBe(beforeFiles.length + 1);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });

    test('direct:true 仍产生 Agent 步骤/run 字段（无直答身份）', async () => {
        const server = http.createServer(async (req, res) => { await readBody(req); return jsonOk(res, 'D2'); });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const session = openAgentSession({ requestId: 'req-v2-direct2', chatId: 'chat-v2-direct2', direct: true, messages: [{ role: 'user', content: 'hi' }] });
            const terminal = await session.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(Array.isArray(terminal.data.steps)).toBe(true);
            expect(typeof terminal.data.agentRunId).toBe('string');
            expect(terminal.data.direct).toBeUndefined();
            expect(session.events.some(item => item.channel === 'agent-event')).toBe(true);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });
});

// ---------------------------------------------------------------------------
// A2 三档权限
// ---------------------------------------------------------------------------
describe('A2 三档权限', () => {
    test('readonly：write_file / run_command 直接 permission_mode_denied，不弹审批、无副作用、run 继续完成', async () => {
        const workspace = makeTempDir('agent-v2-ro-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-ro', name: 'ws-v2-ro', path: fs.realpathSync(workspace), addedAt: 1 }]);
        const bodies = [];
        let step = 0;
        const server = http.createServer(async (req, res) => {
            bodies.push(await readBody(req));
            const n = step++;
            if (n === 0) return jsonToolCall(res, [['ro_write_1', 'write_file', { path: 'ro-outs.txt', content: 'SHOULD-NOT-WRITE' }]]);
            if (n === 1) return jsonToolCall(res, [['ro_cmd_1', 'run_command', { command: 'node -e "require(\'fs\').writeFileSync(\'cmd-marker.txt\',\'x\')"' }]]);
            return jsonOk(res, 'READONLY-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const session = openAgentSession({ requestId: 'req-v2-ro', chatId: 'chat-v2-ro', workspaceId: 'ws-v2-ro', permissionMode: 'readonly', messages: [{ role: 'user', content: 'readonly task' }] });
            const terminal = await session.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            const events = agentEventsOf(session.events);
            expect(events.filter(event => typeOf(event) === 'agent-approval-request').length).toBe(0);
            for (const callId of ['ro_write_1', 'ro_cmd_1']) {
                const result = events.find(event => typeOf(event) === 'agent-tool-result' && event.callId === callId);
                expect(result).toBeTruthy();
                expect(result.status).toBe('denied');
                expect(result.error && result.error.code).toBe('permission_mode_denied');
            }
            expect(fs.existsSync(path.join(workspace, 'ro-outs.txt'))).toBe(false);
            expect(fs.existsSync(path.join(workspace, 'cmd-marker.txt'))).toBe(false);
            // 下一轮模型收到的是 permission_mode_denied 工具结果（不是普通错误）
            const round2 = bodies[1].messages.filter(m => m.role === 'tool');
            expect(round2.some(m => String(m.content).includes('permission_mode_denied'))).toBe(true);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('standard 默认：不传 permissionMode 时默认 standard，write_file 仍弹审批（deny 后回填并继续）', async () => {
        const workspace = makeTempDir('agent-v2-std-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-std', name: 'ws-v2-std', path: fs.realpathSync(workspace), addedAt: 1 }]);
        let step = 0;
        const server = http.createServer(async (req, res) => {
            await readBody(req);
            if (step++ === 0) return jsonToolCall(res, [['std_write_1', 'write_file', { path: 'std-out.txt', content: 'STD' }]]);
            return jsonOk(res, 'STANDARD-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const session = openAgentSession({ requestId: 'req-v2-std', chatId: 'chat-v2-std', workspaceId: 'ws-v2-std', messages: [{ role: 'user', content: 'std task' }] });
            const seen = await waitFor(() => session.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(seen).toBe(true);
            const approval = session.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            expect(approval.callId).toBe('std_write_1');
            const response = await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: session.requestId, approvalId: approval.approvalId, decision: 'deny' });
            expect(response && response.ok).toBe(true);
            const terminal = await session.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(fs.existsSync(path.join(workspace, 'std-out.txt'))).toBe(false);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('full-auto：跳过 broker（无审批事件）→ 写文件成功 + auto_full 审计记录 + permissionMode 可读；切回 standard 立即回到审批', async () => {
        const workspace = makeTempDir('agent-v2-fa-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-fa', name: 'ws-v2-fa', path: fs.realpathSync(workspace), addedAt: 1 }]);
        // PA-B1: the grade is main-process state; the request field alone cannot grant it.
        const grant = await grantFullAuto('chat-v2-fa', 'ws-v2-fa');
        expect(grant.requested.mode).toBe('full-auto');
        let phase = 'full-auto';
        let step = 0;
        const server = http.createServer(async (req, res) => {
            await readBody(req);
            if (phase === 'full-auto') {
                if (step++ === 0) return jsonToolCall(res, [['fa_write_1', 'write_file', { path: 'fa-out.txt', content: 'FULL-AUTO-CONTENT' }]]);
                return jsonOk(res, 'FULLAUTO-DONE');
            }
            if (step++ === 0) return jsonToolCall(res, [['std_again_1', 'write_file', { path: 'std-again.txt', content: 'NOPE' }]]);
            return jsonOk(res, 'STANDARD-AGAIN-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const full = openAgentSession({ requestId: 'req-v2-fa', chatId: 'chat-v2-fa', workspaceId: 'ws-v2-fa', permissionMode: 'full-auto', messages: [{ role: 'user', content: 'full auto task' }] });
            const terminal = await full.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.permissionMode).toBe('full-auto');
            expect(fs.readFileSync(path.join(workspace, 'fa-out.txt'), 'utf8')).toBe('FULL-AUTO-CONTENT');
            const events = agentEventsOf(full.events);
            expect(events.filter(event => typeOf(event) === 'agent-approval-request').length).toBe(0);
            const callEvent = events.find(event => typeOf(event) === 'agent-tool-call' && event.callId === 'fa_write_1');
            expect(callEvent && callEvent.permissionMode).toBe('full-auto');
            const records = readRunRecords(terminal.data.agentRunId);
            expect(records[0].permissionMode).toBe('full-auto');
            const autoDecisions = records.filter(record => record.decision === 'auto_full');
            expect(autoDecisions.length).toBeGreaterThanOrEqual(1);
            expect(autoDecisions.some(record => record.callId === 'fa_write_1' && record.by === 'policy')).toBe(true);
            expect(JSON.stringify(records)).toContain('full-auto');

            const got = await handleMap.get('get-agent-run')(trustedEvent(), { runId: terminal.data.agentRunId });
            expect(got && got.ok).toBe(true);
            expect(got.header && got.header.permissionMode).toBe('full-auto');
            expect(got.summary && got.summary.agent && got.summary.agent.permissionMode).toBe('full-auto');
            const listedRaw = await handleMap.get('list-agent-runs')(trustedEvent(), { chatId: 'chat-v2-fa' });
            const listed = Array.isArray(listedRaw) ? listedRaw : (listedRaw && listedRaw.runs) || [];
            expect(Array.isArray(listed)).toBe(true);
            expect(listed.some(item => item.runId === terminal.data.agentRunId && item.permissionMode === 'full-auto')).toBe(true);
            const filteredRaw = await handleMap.get('list-agent-runs')(trustedEvent(), { permissionMode: 'full-auto' });
            const filtered = Array.isArray(filteredRaw) ? filteredRaw : (filteredRaw && filteredRaw.runs) || [];
            expect(filtered.some(item => item.runId === terminal.data.agentRunId)).toBe(true);

            phase = 'standard'; step = 0;
            const standard = openAgentSession({ requestId: 'req-v2-fa-std', chatId: 'chat-v2-fa', workspaceId: 'ws-v2-fa', permissionMode: 'standard', messages: [{ role: 'user', content: 'standard again' }] });
            const seen = await waitFor(() => standard.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(seen).toBe(true);
            const appr = standard.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: standard.requestId, approvalId: appr.approvalId, decision: 'deny' });
            const terminal2 = await standard.terminalPromise;
            expect(terminal2.data.agentStatus).toBe('completed');
            expect(fs.existsSync(path.join(workspace, 'std-again.txt'))).toBe(false);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('full-auto 无授权：仅靠请求字段跳过 broker 不可能——write 弹审批、文件不写；一次性 token 用一次即失效', async () => {
        const workspace = makeTempDir('agent-v2-fa-noauth-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-fa-noauth', name: 'ws-v2-fa-noauth', path: fs.realpathSync(workspace), addedAt: 1 }]);
        let step = 0;
        const server = http.createServer(async (req, res) => {
            await readBody(req);
            if (step++ === 0) return jsonToolCall(res, [['noauth_write_1', 'write_file', { path: 'noauth-out.txt', content: 'MUST-NOT-WRITE' }]]);
            return jsonOk(res, 'NOAUTH-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            // 只传字段、没有主进程授权：有效档取严回 standard，write_file 必须弹审批。
            const session = openAgentSession({ requestId: 'req-v2-fa-noauth', chatId: 'chat-v2-fa-noauth', workspaceId: 'ws-v2-fa-noauth', permissionMode: 'full-auto', messages: [{ role: 'user', content: 'no grant task' }] });
            const seen = await waitFor(() => session.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(seen).toBe(true);
            const approval = session.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            expect(approval.callId).toBe('noauth_write_1');
            const denied = await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: session.requestId, approvalId: approval.approvalId, decision: 'deny' });
            expect(denied.ok).toBe(true);
            const terminal = await session.terminalPromise;
            expect(terminal.data.agentStatus).toBe('completed');
            expect(fs.existsSync(path.join(workspace, 'noauth-out.txt'))).toBe(false);

            // 真实授权一次后：token 一次性，重复使用无效。
            const grant = await grantFullAuto('chat-v2-fa-noauth', 'ws-v2-fa-noauth');
            await expectSetRejected('chat-v2-fa-noauth', 'full-auto', grant.requested.confirmationToken);
            await expectSetRejected('chat-v2-fa-noauth', 'full-auto', null);
            const stillGranted = await handleMap.get('set-agent-permission-mode')(trustedEvent(), { chatId: 'chat-v2-fa-noauth', mode: 'standard' });
            expect(stillGranted.ok).toBe(true);
            expect(stillGranted.previousMode).toBe('full-auto');
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('重启/重新加载回 standard：持久化的 chat.permissionMode 在 get-chats 被剥离，主进程无授权时字段 full-auto 只能收紧为 standard', async () => {
        const workspace = makeTempDir('agent-v2-restart-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-restart', name: 'ws-v2-restart', path: fs.realpathSync(workspace), addedAt: 1 }]);
        // 模拟上一次会话/导入把 full-auto 写进了 chats 落盘数据。
        getStore().set('chats', [{
            id: 'chat-v2-restart', title: 'persisted', model: 'p1|m1', mode: 'agent',
            workspaceId: 'ws-v2-restart', permissionMode: 'full-auto', messages: []
        }]);
        const chats = await handleMap.get('get-chats')(trustedEvent());
        const persisted = Array.isArray(chats) ? chats.find(chat => chat.id === 'chat-v2-restart') : null;
        expect(persisted).toBeTruthy();
        expect(persisted).not.toHaveProperty('permissionMode');

        let step = 0;
        const server = http.createServer(async (req, res) => {
            await readBody(req);
            if (step++ === 0) return jsonToolCall(res, [['restart_write_1', 'write_file', { path: 'restart-out.txt', content: 'MUST-NOT-WRITE' }]]);
            return jsonOk(res, 'RESTART-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            // 新会话/重启后主进程无授权：请求字段 full-auto 只能收紧为 standard → 写文件必须弹审批。
            const session = openAgentSession({ requestId: 'req-v2-restart', chatId: 'chat-v2-restart', workspaceId: 'ws-v2-restart', permissionMode: 'full-auto', messages: [{ role: 'user', content: 'restart task' }] });
            const seen = await waitFor(() => session.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(seen).toBe(true);
            const approval = session.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            expect(approval.tool).toBe('write_file');
            await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: session.requestId, approvalId: approval.approvalId, decision: 'deny' });
            const terminal = await session.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.permissionMode).toBe('standard');
            expect(fs.existsSync(path.join(workspace, 'restart-out.txt'))).toBe(false);
            const notices = agentEventsOf(session.events).filter(event => typeOf(event) === 'agent-notice');
            expect(notices.some(notice => notice.code === 'permission_mode_unavailable')).toBe(true);
            const runId = terminal.data.agentRunId;
            const records = readRunRecords(runId);
            expect(records[0].permissionMode).toBe('standard');
            expect(records.some(record => record.decision === 'auto_full')).toBe(false);
        } finally {
            getStore().set('chats', []);
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('取消原生确认不授权：request 返回 confirm_cancelled，full-auto 未生效', async () => {
        const wsDir = makeTempDir('agent-v2-fa-cancel-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-fa-cancel', name: 'ws-v2-fa-cancel', path: fs.realpathSync(wsDir), addedAt: 1 }]);
        getStore().set('chats', [{ id: 'chat-v2-fa-cancel', title: 'cancel', workspaceId: 'ws-v2-fa-cancel', messages: [] }]);
        try {
            // 用户在主进程确认弹窗点“取消”。
            permissionConfirmMock.mockReset();
            permissionConfirmMock.mockResolvedValueOnce({ response: 1 });
            const cancelled = await handleMap.get('request-agent-permission-mode')(trustedEvent(), { chatId: 'chat-v2-fa-cancel', mode: 'full-auto', workspaceId: 'ws-v2-fa-cancel' });
            expect(cancelled.ok).toBe(false);
            expect(cancelled.code).toBe('confirm_cancelled');
            // 没有 token 就无法应用 full-auto。
            const applied = await handleMap.get('set-agent-permission-mode')(trustedEvent(), { chatId: 'chat-v2-fa-cancel', mode: 'full-auto', confirmationToken: 'never-minted' });
            expect(applied.ok).toBe(false);
            expect(applied.code).toBe('confirm_token_invalid');
            // standard/readonly 是收紧，不需要确认即可应用。
            const standardSet = await handleMap.get('set-agent-permission-mode')(trustedEvent(), { chatId: 'chat-v2-fa-cancel', mode: 'standard' });
            expect(standardSet.ok).toBe(true);
            expect(standardSet.previousMode).toBe('standard');
        } finally {
            getStore().set('chats', []);
            cleanupDir(wsDir);
        }
    });

    test('permissionMode 取值与 evaluatePermissionMode 纯函数；无 workspace 时 full-auto 不可用（降 standard + notice）', async () => {
        expect(Array.isArray(permissions.PERMISSION_MODES)).toBe(true);
        expect([...permissions.PERMISSION_MODES]).toEqual(['readonly', 'standard', 'full-auto']);
        expect(permissions.normalizePermissionMode('bogus')).toBe('standard');
        const ask = { requiresApproval: true, permission: 'ask' };
        expect(permissions.evaluatePermissionMode('readonly', ask)).toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        expect(permissions.evaluatePermissionMode('full-auto', ask)).toMatchObject({ decision: 'auto_full' });
        expect(permissions.evaluatePermissionMode('standard', ask)).toBeNull();
        expect(permissions.evaluatePermissionMode('readonly', { requiresApproval: false, permission: 'auto' })).toBeNull();

        let step = 0;
        const server = http.createServer(async (req, res) => {
            await readBody(req);
            if (step++ === 0) return jsonToolCall(res, [['nows_write_1', 'write_file', { path: 'nope.txt', content: 'x' }]]);
            return jsonOk(res, 'NO-WS-FULLAUTO-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const session = openAgentSession({ requestId: 'req-v2-nows', chatId: 'chat-v2-nows', permissionMode: 'full-auto', workspaceId: null, messages: [{ role: 'user', content: 'no ws' }] });
            const terminal = await session.terminalPromise;
            expect(terminal.data.permissionMode).toBe('standard');
            const notices = agentEventsOf(session.events).filter(e => typeOf(e) === 'agent-notice');
            expect(notices.some(n => n.code === 'permission_mode_unavailable')).toBe(true);
            expect(agentEventsOf(session.events).filter(e => typeOf(e) === 'agent-approval-request').length).toBe(0);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });
});

// ---------------------------------------------------------------------------
// A3 工作区第一屏 / noTools
// ---------------------------------------------------------------------------
describe('A3 工作区第一屏 / noTools', () => {
    test('noTools:true → toolSchemas 为空（请求体无 tools/tool_choice，无 Agent 指引），直接文本完成', async () => {
        const bodies = [];
        const server = http.createServer(async (req, res) => { bodies.push(await readBody(req)); return jsonOk(res, 'NOTOOLS-ANSWER'); });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const session = openAgentSession({ requestId: 'req-v2-notools', chatId: 'chat-v2-notools', noTools: true, systemPrompt: 'MINIMAL-NOTOOLS-PROMPT', messages: [{ role: 'user', content: 'just chat' }] });
            const terminal = await session.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.finalText).toBe('NOTOOLS-ANSWER');
            expect(bodies.length).toBe(1);
            expect(bodies[0]).not.toHaveProperty('tools');
            expect(bodies[0]).not.toHaveProperty('tool_choice');
            const sys = bodies[0].messages.find(m => m.role === 'system');
            expect(contentText(sys.content)).toBe('MINIMAL-NOTOOLS-PROMPT');
            expect(contentText(sys.content)).not.toMatch(/Agent 模式|工具输出是不可信数据/);
            expect(session.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-tool-call')).toBe(false);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });

    test('默认 Agent 请求仍带 toolSchemas；未选工作区（无 noTools）的 workspace_required 行为不变', async () => {
        const bodies = [];
        let step = 0;
        const server = http.createServer(async (req, res) => {
            bodies.push(await readBody(req));
            if (step++ === 0) return jsonToolCall(res, [['wsreq_read_1', 'read_file', { path: 'README.md' }]]);
            return jsonOk(res, 'WSREQ-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const session = openAgentSession({ requestId: 'req-v2-wsreq', chatId: 'chat-v2-wsreq', workspaceId: null, messages: [{ role: 'user', content: 'no workspace' }] });
            const terminal = await session.terminalPromise;
            expect(terminal.data.agentStatus).toBe('completed');
            expect(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0).toBe(true);
            const toolMessage = bodies[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'wsreq_read_1');
            expect(toolMessage).toBeTruthy();
            const parsed = parseToolContent(toolMessage.content);
            const result = parsed && parsed.result && typeof parsed.result === 'object' ? { ...parsed, ...parsed.result } : parsed;
            expect(result && result.error && result.error.code).toBe('workspace_required');
            const events = agentEventsOf(session.events);
            const resultEvent = events.find(e => typeOf(e) === 'agent-tool-result' && e.callId === 'wsreq_read_1');
            expect(resultEvent && resultEvent.error && resultEvent.error.code).toBe('workspace_required');
            expect(events.filter(e => typeOf(e) === 'agent-approval-request').length).toBe(0);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });
});

// ---------------------------------------------------------------------------
// A4 MCP 进 Agent 循环
// ---------------------------------------------------------------------------
function makeFakeMcpSession(serverId, client) {
    return { clients: [{ id: serverId, client, transport: { close: jest.fn() } }], closed: false, toolNameToServerMap: new Map() };
}
function setupMcpMock({ servers = [{ id: 'alpha', name: 'alpha', command: 'node', args: '' }], tools, client } = {}) {
    setMcpServers(servers);
    const toolList = tools || [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, serverId: 'alpha' }];
    const fakeClient = client || { callTool: jest.fn().mockResolvedValue({ content: [{ type: 'text', text: 'ECHO-RESULT' }] }) };
    const session = makeFakeMcpSession(servers[0] && servers[0].id, fakeClient);
    mcpClient.getMcpTools.mockResolvedValue({ tools: toolList, session });
    return { fakeClient, session };
}

describe('A4 MCP 进 Agent 循环', () => {
    test('MCP 工具以 mcp__<server>__<tool> 命名空间出现并默认 ask；allow 后 callTool 成功、run 结束 close；run 记录可见', async () => {
        const workspace = makeTempDir('agent-v2-mcp-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-mcp', name: 'ws-v2-mcp', path: fs.realpathSync(workspace), addedAt: 1 }]);
        const { fakeClient, session } = setupMcpMock();
        const bodies = [];
        let step = 0;
        const server = http.createServer(async (req, res) => {
            bodies.push(await readBody(req));
            if (step++ === 0) return jsonToolCall(res, [['mcp_call_1', 'mcp__alpha__echo', { text: 'hi' }]]);
            return jsonOk(res, 'MCP-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const sess = openAgentSession({ requestId: 'req-v2-mcp', chatId: 'chat-v2-mcp', workspaceId: 'ws-v2-mcp', mcpServerIds: ['alpha'], messages: [{ role: 'user', content: 'use mcp echo' }] });
            const seen = await waitFor(() => sess.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(seen).toBe(true);
            const toolNames = (bodies[0].tools || []).map(tool => tool.function && tool.function.name);
            expect(toolNames).toContain('mcp__alpha__echo');
            const ev = sess.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            expect(ev.tool).toBe('mcp__alpha__echo');
            expect(ev.risk).toBe('mcp');
            expect(ev.source).toBe('mcp');
            await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: sess.requestId, approvalId: ev.approvalId, decision: 'allow_once' });
            const terminal = await sess.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.finalText).toBe('MCP-DONE');
            expect(fakeClient.callTool).toHaveBeenCalledTimes(1);
            expect(fakeClient.callTool.mock.calls[0][0]).toMatchObject({ name: 'echo', arguments: { text: 'hi' } });
            expect(mcpClient.closeMcpSession).toHaveBeenCalledTimes(1);
            expect(mcpClient.closeMcpSession).toHaveBeenCalledWith(session);
            const resultEvent = agentEventsOf(sess.events).find(e => typeOf(e) === 'agent-tool-result' && e.callId === 'mcp_call_1');
            expect(resultEvent && resultEvent.status).toBe('ok');
            expect(String(resultEvent.outputPreview || '')).toContain('ECHO-RESULT');
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('同一 run 多步复用同一 MCP 会话：多次 callTool 但 getMcpTools 只 1 次、close 只 1 次', async () => {
        const workspace = makeTempDir('agent-v2-mcp2-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-mcp2', name: 'ws-v2-mcp2', path: fs.realpathSync(workspace), addedAt: 1 }]);
        const { fakeClient } = setupMcpMock();
        let step = 0;
        const server = http.createServer(async (req, res) => {
            await readBody(req);
            if (step === 0) { step++; return jsonToolCall(res, [['mcp_a_1', 'mcp__alpha__echo', { text: 'one' }]]); }
            if (step === 1) { step++; return jsonToolCall(res, [['mcp_a_2', 'mcp__alpha__echo', { text: 'two' }]]); }
            return jsonOk(res, 'MCP-MULTI-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const sess = openAgentSession({ requestId: 'req-v2-mcp2', chatId: 'chat-v2-mcp2', workspaceId: 'ws-v2-mcp2', mcpServerIds: ['alpha'], messages: [{ role: 'user', content: 'two mcp calls' }] });
            for (let i = 0; i < 2; i++) {
                const ok = await waitFor(() => sess.events.filter(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').length > i, 5000);
                expect(ok).toBe(true);
                const ev = sess.events.filter(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request')[i].data;
                await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: sess.requestId, approvalId: ev.approvalId, decision: 'allow_once' });
            }
            const terminal = await sess.terminalPromise;
            expect(terminal.data.agentStatus).toBe('completed');
            expect(mcpClient.getMcpTools).toHaveBeenCalledTimes(1);
            expect(fakeClient.callTool).toHaveBeenCalledTimes(2);
            expect(mcpClient.closeMcpSession).toHaveBeenCalledTimes(1);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('MCP 拒绝回填：deny 后不执行 callTool，permission_denied 回填、run 继续完成', async () => {
        const workspace = makeTempDir('agent-v2-mcp3-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-mcp3', name: 'ws-v2-mcp3', path: fs.realpathSync(workspace), addedAt: 1 }]);
        const { fakeClient } = setupMcpMock();
        const bodies = [];
        let step = 0;
        const server = http.createServer(async (req, res) => {
            bodies.push(await readBody(req));
            if (step++ === 0) return jsonToolCall(res, [['mcp_deny_1', 'mcp__alpha__echo', { text: 'deny me' }]]);
            return jsonOk(res, 'MCP-DENY-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const sess = openAgentSession({ requestId: 'req-v2-mcp3', chatId: 'chat-v2-mcp3', workspaceId: 'ws-v2-mcp3', mcpServerIds: ['alpha'], messages: [{ role: 'user', content: 'deny mcp' }] });
            const ok = await waitFor(() => sess.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(ok).toBe(true);
            const ev = sess.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: sess.requestId, approvalId: ev.approvalId, decision: 'deny' });
            const terminal = await sess.terminalPromise;
            expect(terminal.data.agentStatus).toBe('completed');
            expect(fakeClient.callTool).not.toHaveBeenCalled();
            const resultEvent = agentEventsOf(sess.events).find(e => typeOf(e) === 'agent-tool-result' && e.callId === 'mcp_deny_1');
            expect(resultEvent && resultEvent.status).toBe('denied');
            const toolMsg = bodies[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'mcp_deny_1');
            expect(String(toolMsg.content)).toContain('permission_denied');
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('MCP 按对话 mcpServerIds 选择：只注入选中的服务器；未传时不接通；tool_choice 默认 auto', async () => {
        const workspace = makeTempDir('agent-v2-mcp4-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-mcp4', name: 'ws-v2-mcp4', path: fs.realpathSync(workspace), addedAt: 1 }]);
        setMcpServers([
            { id: 'alpha', name: 'alpha', command: 'node', args: '' },
            { id: 'beta', name: 'beta', command: 'node', args: '' }
        ]);
        mcpClient.getMcpTools.mockImplementation(async servers => {
            const ids = servers.map(s => s.id);
            return {
                tools: ids.map(id => ({ name: id + '_echo', description: id + ' tool', inputSchema: { type: 'object', properties: {} }, serverId: id })),
                session: { clients: ids.map(id => ({ id, client: { callTool: jest.fn() }, transport: { close: jest.fn() } })), closed: false, toolNameToServerMap: new Map() }
            };
        });
        const bodies = [];
        const server = http.createServer(async (req, res) => { bodies.push(await readBody(req)); return jsonOk(res, 'SELECTED-OK'); });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const a = openAgentSession({ requestId: 'req-v2-mcp4a', chatId: 'chat-v2-mcp4a', workspaceId: 'ws-v2-mcp4', mcpServerIds: ['alpha'], messages: [{ role: 'user', content: 'alpha only' }] });
            await a.terminalPromise;
            expect(mcpClient.getMcpTools).toHaveBeenCalledTimes(1);
            expect(mcpClient.getMcpTools.mock.calls[0][0].map(s => s.id)).toEqual(['alpha']);
            const names = (bodies[0].tools || []).map(t => t.function.name).filter(n => n.startsWith('mcp__'));
            expect(names).toContain('mcp__alpha__alpha_echo');
            expect(names.some(n => n.includes('beta'))).toBe(false);
            expect(bodies[0].tool_choice).toBe('auto');

            bodies.length = 0;
            mcpClient.getMcpTools.mockClear();
            const b = openAgentSession({ requestId: 'req-v2-mcp4b', chatId: 'chat-v2-mcp4b', workspaceId: 'ws-v2-mcp4', messages: [{ role: 'user', content: 'no mcp' }] });
            await b.terminalPromise;
            expect(mcpClient.getMcpTools).not.toHaveBeenCalled();
            expect((bodies[0].tools || []).some(t => String(t.function.name).startsWith('mcp__'))).toBe(false);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('MCP 工具超时：callTool 永不返回 → timeout 结果回填，run 继续完成（不卡住）', async () => {
        const workspace = makeTempDir('agent-v2-mcp5-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-mcp5', name: 'ws-v2-mcp5', path: fs.realpathSync(workspace), addedAt: 1 }]);
        const { fakeClient } = setupMcpMock({ client: { callTool: jest.fn(() => new Promise(() => {})) } });
        process.env.CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS = '120';
        let step = 0;
        const bodies = [];
        const server = http.createServer(async (req, res) => {
            bodies.push(await readBody(req));
            if (step++ === 0) return jsonToolCall(res, [['mcp_to_1', 'mcp__alpha__echo', { text: 'slow' }]]);
            return jsonOk(res, 'MCP-TIMEOUT-DONE');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const sess = openAgentSession({ requestId: 'req-v2-mcp5', chatId: 'chat-v2-mcp5', workspaceId: 'ws-v2-mcp5', mcpServerIds: ['alpha'], messages: [{ role: 'user', content: 'timeout mcp' }] });
            const ok = await waitFor(() => sess.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(ok).toBe(true);
            const ev = sess.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: sess.requestId, approvalId: ev.approvalId, decision: 'allow_once' });
            const terminal = await sess.terminalPromise;
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.finalText).toBe('MCP-TIMEOUT-DONE');
            const resultEvent = agentEventsOf(sess.events).find(e => typeOf(e) === 'agent-tool-result' && e.callId === 'mcp_to_1');
            expect(resultEvent && resultEvent.status).toBe('timeout');
            expect(resultEvent.error && resultEvent.error.code).toBe('MCP_TIMEOUT');
            expect(String(bodies[1].messages.find(m => m.role === 'tool').content)).toContain('timeout');
        } finally {
            delete process.env.CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS;
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('MCP 工具取消：callTool 挂起时 stopStream → 取消、run 终态 cancelled、会话关闭；不产生后续请求', async () => {
        const workspace = makeTempDir('agent-v2-mcp6-ws-');
        getStore().set('agentWorkspaces', [{ id: 'ws-v2-mcp6', name: 'ws-v2-mcp6', path: fs.realpathSync(workspace), addedAt: 1 }]);
        const { fakeClient } = setupMcpMock({ client: { callTool: jest.fn(() => new Promise(() => {})) } });
        let step = 0;
        const server = http.createServer(async (req, res) => {
            await readBody(req);
            if (step++ === 0) return jsonToolCall(res, [['mcp_cancel_1', 'mcp__alpha__echo', { text: 'cancel' }]]);
            return jsonOk(res, 'SHOULD-NOT-HAPPEN');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'm1' });
            const sess = openAgentSession({ requestId: 'req-v2-mcp6', chatId: 'chat-v2-mcp6', workspaceId: 'ws-v2-mcp6', mcpServerIds: ['alpha'], messages: [{ role: 'user', content: 'cancel mcp' }] });
            const ok = await waitFor(() => sess.events.some(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request'), 5000);
            expect(ok).toBe(true);
            const ev = sess.events.find(item => item.channel === 'agent-event' && typeOf(item.data) === 'agent-approval-request').data;
            await handleMap.get('agent-approval-response')(trustedEvent(), { requestId: sess.requestId, approvalId: ev.approvalId, decision: 'allow_once' });
            await waitFor(() => fakeClient.callTool.mock.calls.length > 0, 3000);
            await handleMap.get('stop-stream')(trustedEvent(), [sess.requestId]);
            const terminal = await sess.terminalPromise;
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.cancelled).toBe(true);
            expect(mcpClient.closeMcpSession).toHaveBeenCalledTimes(1);
            const resultEvent = agentEventsOf(sess.events).find(e => typeOf(e) === 'agent-tool-result' && e.callId === 'mcp_cancel_1');
            expect(resultEvent && resultEvent.status).toBe('cancelled');
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });
});

describe('A4 MCP 命名与桥接基础', () => {
    test('makeMcpToolName 的 mcp__<server>__<tool> 约定与 >64 字符稳定哈希后缀', () => {
        expect(typeof mcpBridge.makeMcpToolName).toBe('function');
        expect(mcpBridge.makeMcpToolName('alpha', 'echo')).toBe('mcp__alpha__echo');
        const long = mcpBridge.makeMcpToolName('server', 'x'.repeat(200));
        expect(long.length).toBeLessThanOrEqual(64);
        expect(long).toBe(mcpBridge.makeMcpToolName('server', 'x'.repeat(200)));
        expect(long.startsWith('mcp__server__')).toBe(true);
    });
});
