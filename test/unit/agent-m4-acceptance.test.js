// Agent M4 独立验收（兼容性降级 + 格式转换 + 长任务轻量压力）：
// 1) 带 tools 的请求 400（错误体含 tools）→ 自动去 tools 重试成功 → degraded → agentModelSupport 记忆；
// 2) thinking 冲突先去 thinking（仍保留 tools）；tool_choice 冲突只去 tool_choice；
// 3) 非工具类 400 不触发降级（直接 stream-error）；
// 4) 降级重试的 transcript 必须扁平化（无 role:'tool' / 无 tool_calls）；
// 5) messageFormatConverter OpenAI 兼容透传 tool 消息与 tool_calls，图片格式不变；
//    prepareMessagesForModel 保留 tool 角色；原生协议明确不支持标记；
// 6) 50 步 + 大工具输出 + 10 万字符最终文本的轻量压力。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

jest.setTimeout(120000);

jest.mock('electron', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-m4-accept-'));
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
const converter = require('../../src/js/messageFormatConverter');
const providerCompat = require('../../src/js/main/agent/providerCompat');

const repoRoot = path.resolve(__dirname, '../..');
let handleMap;
let onMap;
let userData;

function trustedEvent() {
    return { senderFrame: { url: pathToFileURL(path.resolve(repoRoot, 'index.html')).href, parent: null } };
}
function makeTempDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function cleanupDir(dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (error) { /* ignore */ } }
function withTimeout(promise, ms, message) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
    });
}

function configureModel({ endpoint, modelName = 'm1', providerId = 'p1', compat = null }) {
    const store = getStore();
    const settings = JSON.parse(JSON.stringify(store.get('settings')));
    settings.providers = [{
        id: providerId, name: providerId, endpoint, apiKey: 'stored-secret-key',
        models: modelName, visibleModels: modelName,
        allModels: JSON.stringify([{ id: modelName, context_length: 8192, ...(compat ? { compat } : {}) }])
    }];
    settings.agent = { ...(settings.agent || {}), maxSteps: 20 };
    store.set('settings', settings);
    return { providerId, modelName, endpoint };
}

function startAgentRequest(overrides = {}, timeout = 30000) {
    const listener = onMap.get('send-message-stream');
    if (typeof listener !== 'function') throw new Error('[未实现] send-message-stream 监听器不存在');
    const requestId = overrides.requestId || ('req-' + Math.random().toString(36).slice(2, 10));
    const payload = {
        requestId, chatId: 'chat-m4-accept', providerId: 'p1', modelName: 'm1',
        systemPrompt: 'm4 acceptance', messages: [{ role: 'user', content: 'm4 task' }],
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
    return withTimeout(terminalPromise, timeout, '等待 stream-end/stream-error 超时').then(terminal => ({ events, terminal }));
}

function readRunRecords(runId) {
    const file = path.join(userData, 'agent-runs', runId + '.jsonl');
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}
function readRunText(runId) {
    const file = path.join(userData, 'agent-runs', runId + '.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}
function noticeText(events) {
    return events
        .filter(item => item.channel === 'agent-event' && item.data && (item.data.type === 'agent-notice' || item.data.event === 'agent-notice' || item.data.eventType === 'agent-notice'))
        .map(item => JSON.stringify(item.data))
        .join(' ');
}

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
    const store = getStore();
    store.set('agentModelSupport', {});
});

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (error) { reject(error); } });
        req.on('error', reject);
    });
}
function jsonOk(res, text) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm1'
    }));
}
function json400(res, message) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
}

describe('Agent M4 独立验收', () => {
    test('M4 降级：带 tools 的 400（错误体含 tools）→ 自动去 tools 重试成功 → degraded + agentModelSupport 记忆 + 二次直接降级', async () => {
        const bodies = [];
        const server = http.createServer(async (req, res) => {
            const body = await readBody(req);
            bodies.push(body);
            if (Array.isArray(body.tools) && body.tools.length > 0) return json400(res, 'Tools are not supported by this model');
            return jsonOk(res, 'DEGRADED-ANSWER');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'degrade-model' });
            const first = await startAgentRequest({
                requestId: 'req-m4-degrade-1', chatId: 'chat-m4-degrade', modelName: 'degrade-model', endpoint,
                messages: [{ role: 'user', content: '[[m4-degrade]] 降级任务' }], agent: { maxSteps: 5 }
            }, 30000);
            expect(first.terminal.channel).toBe('stream-end');
            expect(first.terminal.data.agentStatus).toBe('degraded');
            expect(first.terminal.data.finalText).toBe('DEGRADED-ANSWER');
            expect(bodies.length).toBeGreaterThanOrEqual(2);
            expect(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0).toBe(true);
            const last = bodies[bodies.length - 1];
            expect(last).not.toHaveProperty('tools');
            expect(last).not.toHaveProperty('tool_choice');
            for (const body of bodies) {
                expect(body).not.toHaveProperty('stream');
                expect(body).not.toHaveProperty('stream_options');
            }
            const support = JSON.stringify(getStore().get('agentModelSupport') || {});
            expect(support.toLowerCase()).toContain('unsupported');
            expect(Object.keys(getStore().get('agentModelSupport') || {}).some(key => key.includes('degrade-model'))).toBe(true);
            expect(noticeText(first.events)).toMatch(/降级|不支持|未能调用工具|普通回答/);
            const runId = first.terminal.data.agentRunId;
            const records = readRunRecords(runId);
            expect(records.length).toBeGreaterThan(0);
            expect(records.filter(record => record.type === 'run-end').pop().status).toBe('degraded');

            // 记忆生效：第二次同 provider|model 请求应直接不带 tools（不再试 400）
            bodies.length = 0;
            const second = await startAgentRequest({
                requestId: 'req-m4-degrade-2', chatId: 'chat-m4-degrade-2', modelName: 'degrade-model', endpoint,
                messages: [{ role: 'user', content: '[[m4-degrade]] 第二次' }], agent: { maxSteps: 5 }
            }, 30000);
            expect(second.terminal.channel).toBe('stream-end');
            expect(second.terminal.data.agentStatus).toBe('degraded');
            expect(bodies.length).toBeGreaterThanOrEqual(1);
            expect(bodies[0]).not.toHaveProperty('tools');
            expect(bodies[0]).not.toHaveProperty('tool_choice');

            // 记忆可见 / 可重置 / 端点变化失效
            const listed = providerCompat.listModelSupport(getStore());
            expect(listed.some(entry => entry.modelName === 'degrade-model' && entry.tools === 'unsupported')).toBe(true);
            expect(providerCompat.isModelToolsUnsupported(getStore(), { providerId: 'p1', modelName: 'degrade-model', endpoint })).toBe(true);
            expect(providerCompat.isModelToolsUnsupported(getStore(), { providerId: 'p1', modelName: 'degrade-model', endpoint: 'https://other.example.invalid/v1' })).toBe(false);
            // 设置/会话可见 + 可重置（M4 IPC）
            const getSupport = handleMap.get('get-agent-model-support');
            const resetSupport = handleMap.get('reset-agent-model-support');
            expect(typeof getSupport).toBe('function');
            expect(typeof resetSupport).toBe('function');
            const visible = getSupport(trustedEvent());
            expect(visible.ok).toBe(true);
            expect(visible.entries.some(entry => entry.modelName === 'degrade-model' && entry.tools === 'unsupported')).toBe(true);
            const resetResult = resetSupport(trustedEvent(), { providerId: 'p1', modelName: 'degrade-model' });
            expect(resetResult.ok).toBe(true);
            expect(resetResult.removed).toBeGreaterThanOrEqual(1);
            expect(providerCompat.isModelToolsUnsupported(getStore(), { providerId: 'p1', modelName: 'degrade-model', endpoint })).toBe(false);
            const cleared = providerCompat.clearModelToolsSupport(getStore(), { providerId: 'p1', modelName: 'degrade-model' });
            expect(cleared).toBe(0);
            expect(providerCompat.isModelToolsUnsupported(getStore(), { providerId: 'p1', modelName: 'degrade-model', endpoint })).toBe(false);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });

    test('M4 降级：thinking 冲突先去 thinking（tools 保留）重试成功，run 不降级', async () => {
        const bodies = [];
        const server = http.createServer(async (req, res) => {
            const body = await readBody(req);
            bodies.push(body);
            if (body.thinking && Array.isArray(body.tools) && body.tools.length) return json400(res, 'thinking is not supported when tools are enabled');
            if (Array.isArray(body.tools) && body.tools.length) return jsonOk(res, 'THINKING-REMOVED-OK');
            return json400(res, 'tools are not supported');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'kimi-k2.6', compat: { thinkingFormat: 'deepseek' } });
            const result = await startAgentRequest({
                requestId: 'req-m4-thinking', chatId: 'chat-m4-thinking', modelName: 'kimi-k2.6', endpoint,
                enableThinking: true, messages: [{ role: 'user', content: '[[m4-thinking]] 思考冲突' }], agent: { maxSteps: 5 }
            }, 30000);
            expect(result.terminal.channel).toBe('stream-end');
            expect(result.terminal.data.agentStatus).toBe('completed');
            expect(result.terminal.data.finalText).toBe('THINKING-REMOVED-OK');
            expect(bodies.length).toBe(2);
            expect(bodies[0].thinking).toBeTruthy();
            expect(bodies[1].thinking).toBeUndefined();
            expect(Array.isArray(bodies[1].tools) && bodies[1].tools.length > 0).toBe(true);
            expect(noticeText(result.events)).toMatch(/thinking|思考/i);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });

    test('M4 降级：tool_choice 冲突只去 tool_choice、保留 tools 重试成功', async () => {
        const bodies = [];
        const server = http.createServer(async (req, res) => {
            const body = await readBody(req);
            bodies.push(body);
            if (body.tool_choice) return json400(res, "Invalid value for 'tool_choice': tool_choice is not supported for this model");
            if (Array.isArray(body.tools) && body.tools.length) return jsonOk(res, 'TOOLCHOICE-REMOVED-OK');
            return json400(res, 'tools are not supported');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'tc-model' });
            const result = await startAgentRequest({
                requestId: 'req-m4-toolchoice', chatId: 'chat-m4-toolchoice', modelName: 'tc-model', endpoint,
                messages: [{ role: 'user', content: '[[m4-toolchoice]] tool_choice 冲突' }], agent: { maxSteps: 5 }
            }, 30000);
            expect(result.terminal.channel).toBe('stream-end');
            expect(result.terminal.data.agentStatus).toBe('completed');
            expect(result.terminal.data.finalText).toBe('TOOLCHOICE-REMOVED-OK');
            expect(bodies.length).toBe(2);
            expect(bodies[1].tool_choice).toBeUndefined();
            expect(Array.isArray(bodies[1].tools) && bodies[1].tools.length > 0).toBe(true);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });

    test('M4 非工具类 400 不触发降级：直接 stream-error，仅 1 次请求，不写 agentModelSupport', async () => {
        const bodies = [];
        const server = http.createServer(async (req, res) => {
            bodies.push(await readBody(req));
            return json400(res, 'context length exceeded: maximum context length is 8192 tokens');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'plain400-model' });
            const result = await startAgentRequest({
                requestId: 'req-m4-plain400', chatId: 'chat-m4-plain400', modelName: 'plain400-model', endpoint,
                messages: [{ role: 'user', content: '[[m4-plain400]] 普通 400' }], agent: { maxSteps: 5 }
            }, 30000);
            expect(result.terminal.channel).toBe('stream-error');
            expect(String(result.terminal.data.error || '')).toMatch(/context length/i);
            expect(bodies.length).toBe(1);
            expect(Object.keys(getStore().get('agentModelSupport') || {}).some(key => key.includes('plain400-model'))).toBe(false);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });

    test('M4 降级：HTTP 200 的 SSE in-band 错误帧（含 tools）也按工具错误降级重试', async () => {
        const bodies = [];
        let attempt = 0;
        const server = http.createServer(async (req, res) => {
            const body = await readBody(req);
            bodies.push(body);
            if (attempt++ === 0) {
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
                res.write('data: ' + JSON.stringify({ error: { message: 'tools are not supported by this gateway', code: 'tools_not_supported' } }) + '\n\n');
                res.end();
                return;
            }
            return jsonOk(res, 'INBAND-DEGRADED-OK');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'inband-model' });
            const result = await startAgentRequest({
                requestId: 'req-m4-inband', chatId: 'chat-m4-inband', modelName: 'inband-model', endpoint,
                messages: [{ role: 'user', content: '[[m4-inband]] 带内错误' }], agent: { maxSteps: 5 }
            }, 30000);
            expect(result.terminal.channel).toBe('stream-end');
            expect(result.terminal.data.agentStatus).toBe('degraded');
            expect(result.terminal.data.finalText).toBe('INBAND-DEGRADED-OK');
            expect(bodies.length).toBe(2);
            expect(bodies[1]).not.toHaveProperty('tools');
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
        }
    });

    test('M4 降级重试 transcript 必须扁平化：无 role:tool、无 assistant tool_calls', async () => {
        const workspace = makeTempDir('agent-m4-flat-ws-');
        fs.writeFileSync(path.join(workspace, 'note.txt'), 'FLAT-TOOL-OUTPUT-MARKER');
        const realWorkspace = fs.realpathSync(workspace);
        getStore().set('agentWorkspaces', [{ id: 'ws-m4-flat', name: 'ws-m4-flat', path: realWorkspace, addedAt: 1 }]);
        const bodies = [];
        let requestNo = 0;
        const server = http.createServer(async (req, res) => {
            const body = await readBody(req);
            bodies.push(body);
            const n = requestNo++;
            if (n === 0) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'flat_call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] }, finish_reason: 'tool_calls' }],
                    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm1'
                }));
                return;
            }
            if (n === 1) return json400(res, 'tools are not supported for this endpoint');
            return jsonOk(res, 'FLATTENED-OK');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        try {
            configureModel({ endpoint, modelName: 'flat-model' });
            const result = await startAgentRequest({
                requestId: 'req-m4-flat', chatId: 'chat-m4-flat', modelName: 'flat-model', endpoint,
                workspaceId: 'ws-m4-flat', messages: [{ role: 'user', content: '[[m4-flat]] 扁平化' }], agent: { maxSteps: 5 }
            }, 30000);
            expect(result.terminal.channel).toBe('stream-end');
            expect(result.terminal.data.agentStatus).toBe('degraded');
            expect(result.terminal.data.finalText).toBe('FLATTENED-OK');
            expect(bodies.length).toBe(3);
            const flatBody = bodies[2];
            expect(flatBody).not.toHaveProperty('tools');
            expect(flatBody).not.toHaveProperty('tool_choice');
            const flatMessages = flatBody.messages || [];
            expect(flatMessages.some(message => message.role === 'tool')).toBe(false);
            expect(flatMessages.some(message => Array.isArray(message.tool_calls))).toBe(false);
            expect(flatMessages.some(message => message.tool_call_id)).toBe(false);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });

    test('M4 格式转换：OpenAI 兼容 provider 透传 role:tool/tool_call_id/assistant tool_calls，图片格式不变', () => {
        const messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }] },
            { role: 'assistant', content: null, tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] },
            { role: 'tool', tool_call_id: 'tc1', content: '{"ok":true,"text":"hi"}' }
        ];
        const out = converter.convertMessageForProvider('openai', messages, 'https://api.openai.com/v1');
        expect(out).toHaveLength(4);
        expect(out[2].tool_calls).toEqual(messages[2].tool_calls);
        expect(out[2].content).toBeNull();
        expect(out[3].role).toBe('tool');
        expect(out[3].tool_call_id).toBe('tc1');
        expect(out[3].content).toBe('{"ok":true,"text":"hi"}');
        expect(out[1].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD', detail: 'auto' } });
        expect(out[1].content[0]).toEqual({ type: 'text', text: 'look' });

        // 直接调 OpenAI 转换函数同样透传
        const out2 = converter.convertToOpenAIFormat(messages);
        expect(out2[2].tool_calls).toEqual(messages[2].tool_calls);
        expect(out2[3].tool_call_id).toBe('tc1');
        expect(out2[1].content[1].image_url.url).toBe('data:image/png;base64,QUJD');
    });

    test('M4 格式转换：prepareMessagesForModel 保留 role:tool 与 tool_call_id / assistant tool_calls', () => {
        const context = vm.createContext({
            state: { settings: { providers: [] }, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false },
            document: { getElementById: () => null, querySelector: () => null },
            window: {}, console, TextDecoder, Uint8Array, atob: data => Buffer.from(data, 'base64').toString('binary'),
            setTimeout, clearTimeout, setInterval, clearInterval,
            detectModelCapabilities: () => ({ vision: true }),
            showNotification: () => {}
        });
        for (const file of ['modelParameters.js', 'longText.js', 'messageFormatConverter.js', 'requests.js']) {
            vm.runInContext(fs.readFileSync(path.join(repoRoot, 'src/js', file), 'utf8'), context, { filename: file });
        }
        const provider = { id: 'p1', endpoint: 'https://api.openai.com/v1', apiKey: '__MASKED__', allModels: JSON.stringify([{ id: 'same-model', capabilities: { vision: true } }]) };
        const messages = [
            { role: 'user', content: { content: 'question' } },
            { role: 'assistant', content: { content: 'answer' }, tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] },
            { role: 'tool', tool_call_id: 'tc1', content: '{"ok":true,"text":"hi"}' }
        ];
        const out = context.prepareMessagesForModel(messages, provider, 'same-model');
        expect(out.length).toBe(3);
        const assistant = out.find(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
        expect(assistant).toBeTruthy();
        expect(assistant.tool_calls).toEqual(messages[1].tool_calls);
        const tool = out.find(message => message.role === 'tool');
        expect(tool).toBeTruthy();
        expect(tool.tool_call_id).toBe('tc1');
        expect(tool.content).toBe('{"ok":true,"text":"hi"}');
    });

    test('M4 格式转换：原生协议 provider 有明确的不支持标记（抛 TOOLS_UNSUPPORTED_PROVIDER）', () => {
        expect(typeof converter.providerSupportsToolMessages).toBe('function');
        expect(typeof converter.messagesHaveToolProtocol).toBe('function');
        expect(converter.providerSupportsToolMessages('openai', 'https://api.openai.com/v1')).toBe(true);
        expect(converter.providerSupportsToolMessages('anthropic', 'https://api.anthropic.com/v1/messages')).toBe(false);
        expect(converter.providerSupportsToolMessages('gemini', 'https://generativelanguage.googleapis.com/v1beta')).toBe(false);
        const toolMessages = [
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 't1', content: 'x' }
        ];
        expect(converter.messagesHaveToolProtocol(toolMessages)).toBe(true);
        expect(converter.messagesHaveToolProtocol([{ role: 'user', content: 'plain' }])).toBe(false);
        let thrown = null;
        try { converter.convertMessageForProvider('anthropic', toolMessages, 'https://api.anthropic.com/v1/messages'); }
        catch (error) { thrown = error; }
        expect(thrown).toBeTruthy();
        expect(thrown.code).toBe('TOOLS_UNSUPPORTED_PROVIDER');
        expect(String(thrown.message)).toMatch(/不支持/);
        // 无工具协议的普通消息仍按原转换逻辑工作（不误伤）
        expect(() => converter.convertMessageForProvider('anthropic', [{ role: 'user', content: 'plain' }], 'https://api.anthropic.com/v1/messages')).not.toThrow();
    });

    test('M4 长任务压力（轻量）：50 步循环 + 大工具输出 + 10 万字符最终文本，摘要 ≤64KB、run 文件有界', async () => {
        const workspace = makeTempDir('agent-m4-stress-ws-');
        fs.writeFileSync(path.join(workspace, 'tiny.txt'), 'TINY');
        fs.writeFileSync(path.join(workspace, 'big.txt'), Array.from({ length: 2200 }, (_, i) => 'B' + i + '-' + 'x'.repeat(420)).join('\n'));
        const realWorkspace = fs.realpathSync(workspace);
        getStore().set('agentWorkspaces', [{ id: 'ws-m4-stress', name: 'ws-m4-stress', path: realWorkspace, addedAt: 1 }]);

        const bodies = [];
        let step = 0;
        const server = http.createServer(async (req, res) => {
            const body = await readBody(req);
            bodies.push(body);
            const n = step++;
            if (n < 49) {
                const big = n === 4 || n === 14 || n === 24;
                const call = { id: 'stress_' + n, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: big ? 'big.txt' : 'tiny.txt' }) } };
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    choices: [{ message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }],
                    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm1'
                }));
                return;
            }
            const finalText = 'S'.repeat(100000) + 'STRESS-END';
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                choices: [{ message: { role: 'assistant', content: finalText }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm1'
            }));
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        const started = Date.now();
        try {
            configureModel({ endpoint, modelName: 'stress-model' });
            const result = await startAgentRequest({
                requestId: 'req-m4-stress', chatId: 'chat-m4-stress', modelName: 'stress-model', endpoint,
                workspaceId: 'ws-m4-stress', contextWindowTokens: 8192,
                messages: [{ role: 'user', content: '[[m4-stress]] 长任务' }], agent: { maxSteps: 50 }
            }, 110000);
            const elapsed = Date.now() - started;
            expect(result.terminal.channel).toBe('stream-end');
            expect(result.terminal.data.agentStatus).toBe('completed');
            expect(typeof result.terminal.data.finalText).toBe('string');
            expect(result.terminal.data.finalText.length).toBe(100010);
            expect(result.terminal.data.finalText.endsWith('STRESS-END')).toBe(true);
            expect(bodies.length).toBe(50);
            const steps = result.terminal.data.steps || [];
            expect(steps.length).toBe(50);
            expect(Buffer.byteLength(JSON.stringify(steps), 'utf8')).toBeLessThanOrEqual(64 * 1024);
            const runText = readRunText(result.terminal.data.agentRunId);
            expect(runText.length).toBeGreaterThan(100000);
            expect(runText.length).toBeLessThan(30 * 1024 * 1024);
            expect(elapsed).toBeLessThan(100000);
            expect(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0).toBe(true);
        } finally {
            await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });
});
