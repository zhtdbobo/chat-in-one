// v2 Phase B 独立验收（真实 preload/IPC + 隐藏 BrowserWindow + loopback HTTP 夹具 + 临时 userData/工作区）。
// 运行：npx electron test/electron/agent-only.cjs（脚本会自动处理 ELECTRON_RUN_AS_NODE 并重启自身）。
// 覆盖（docs/test-change-log-v2.md §6 验收点）：
//   A 纯 Agent 默认路径（请求无 mode、旧 mode:'chat' 字段被忽略、run/步骤/工具卡片）
//   B 直答旁路（UI 发送下拉 direct:true、单轮无 tools、无 run 文件、直答徽标）
//   C 三档权限（readonly 写操作直接 permission_mode_denied、不弹审批；其余档位由 test:agent/单测覆盖）
//   D 工作区首屏（未选不能发；「仅对话」noTools:true、模型请求无 tools、无 Agent 指引）
//   F 旧数据兼容（v1.2.5 普通会话 / v1.3.0 chat 会话 / v1.3.0 agent 会话 / 旧对比只读不可发送 / 旧导出导入 / 缺 run 文件降级）
// 不加载 main.js：按测试需要调用 initStore/setupIpcHandlers 并加载真实 index.html + preload；所有 HTTP 走 127.0.0.1 回环夹具。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
let electron = require('electron');
if (typeof electron === 'string' || !electron.app) {
    if (!process.env.CHAT_IN_ONE_AGENT_ONLY_REEXEC) {
        const env = { ...process.env, CHAT_IN_ONE_AGENT_ONLY_REEXEC: '1' };
        delete env.ELECTRON_RUN_AS_NODE;
        const relaunch = spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], {
            cwd: repo, env, stdio: 'inherit'
        });
        if (!relaunch.error) process.exit(relaunch.status ?? 1);
        console.error('[运行环境错误] 无法以 Electron 模式重启测试: ' + relaunch.error.message);
    }
    console.error('[运行环境错误] Electron 以 Node 模式运行（ELECTRON_RUN_AS_NODE 被设置）。');
    console.error('请先清除 ELECTRON_RUN_AS_NODE 后重试，例如：Remove-Item Env:ELECTRON_RUN_AS_NODE; npx electron test/electron/agent-only.cjs');
    process.exit(2);
}
const { app, BrowserWindow, dialog, ipcMain } = electron;

const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const SCENARIO_TAG = (scenario) => `[[agent-only:${scenario}]]`;

// 必须在 app ready 之前配置 userData 与 GPU 开关。
const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-only-'));
const userData = path.join(baseDir, 'user-data');
const workspaceDir = path.join(baseDir, 'workspace');
const workspace2Dir = path.join(baseDir, 'workspace2');
const workspace3Dir = path.join(baseDir, 'workspace3');
const outsideDir = path.join(baseDir, 'outside');
fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
fs.mkdirSync(workspace2Dir, { recursive: true });
fs.mkdirSync(workspace3Dir, { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Agent-only E2E\nONLY-E2E-README\nline-three\n');
fs.writeFileSync(path.join(workspaceDir, 'src', 'app.js'), '// only-e2e-marker\n');
fs.writeFileSync(path.join(workspace2Dir, 'README.md'), '# Agent-only E2E workspace2\n');
fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE-SECRET-DO-NOT-LEAK');

// v2.1.1：假 MCP stdio 服务器（真实 spawn，走 MCP SDK 的 StdioClientTransport）。
const fakeMcpV211Script = path.join(baseDir, 'fake-mcp-v211.cjs');
const FAKE_MCP_V211_SOURCE = `'use strict';
const label = process.argv[2] || 'X';
const PROTOCOL_VERSION = '2025-03-26';
const TOOLS = [
    { name: 'search', description: 'search tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
    { name: 'echo', description: 'echo tool', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }
];
const send = (message) => { try { process.stdout.write(JSON.stringify(message) + '\\n'); } catch (error) {} };
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
function handle(message) {
    const method = message && message.method;
    const isRequest = message && Object.prototype.hasOwnProperty.call(message, 'id');
    if (!isRequest) return;
    if (method === 'initialize') {
        reply(message.id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp-' + label, version: '1.0.0' } });
        return;
    }
    if (method === 'ping') { reply(message.id, {}); return; }
    if (method === 'tools/list') { reply(message.id, { tools: TOOLS }); return; }
    if (method === 'tools/call') {
        const params = message.params || {};
        const name = String(params.name || '');
        const args = params.arguments || {};
        reply(message.id, { content: [{ type: 'text', text: 'FAKE:' + label + ':' + name + ':' + String(args.text === undefined ? '' : args.text) }], isError: false });
        return;
    }
    fail(message.id, -32601, 'Method not found: ' + String(method));
}
process.stdin.setEncoding('utf8');
let buffer = '';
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
`;
fs.writeFileSync(fakeMcpV211Script, FAKE_MCP_V211_SOURCE);

app.setPath('userData', userData);
process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR = path.join(baseDir, 'default-workspace');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

function eventTypeOf(event) { return event && (event.type || event.event || event.eventType) || ''; }
function payloadOf(event) {
    if (!event || typeof event !== 'object') return event;
    for (const key of ['payload', 'data']) {
        if (event[key] && typeof event[key] === 'object' && !Array.isArray(event[key])) return { ...event, ...event[key] };
    }
    return event;
}
function contentText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
    if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
    return JSON.stringify(content);
}
function toolMessagesOf(body) { return ((body && body.messages) || []).filter(message => message && message.role === 'tool'); }

async function main() {
    await app.whenReady();

    const passed = [];
    const failures = [];
    const consoleErrors = [];
    const rendererSendPayloads = [];
    const counts = new Map();
    const bodiesByScenario = new Map();
    const seenAuthTokens = [];
    let window = null;
    let server = null;
    let store = null;
    let workspaceId = null;
    let v21WorkspaceA = null;
    let v21WorkspaceB = null;
    let v21Workspace3 = null;
    let endpoint = '';
    let defaultRunId = null;
    let defaultChatId = null;

    const jsonHead = (res) => res.writeHead(200, { 'Content-Type': 'application/json' });
    const toolCallJson = (calls, { content = null } = {}) => ({
        choices: [{
            message: {
                role: 'assistant', content,
                tool_calls: calls.map(([id, name, args]) => ({
                    id, type: 'function',
                    function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }
                }))
            },
            finish_reason: 'tool_calls'
        }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
        model: 'only-model'
    });
    const finalJson = (text) => ({
        choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
        model: 'only-model'
    });

    const scenarioOf = (body) => {
        const list = (body && body.messages) || [];
        for (let i = list.length - 1; i >= 0; i--) {
            const text = contentText(list[i] && list[i].content);
            const match = text.match(/\[\[agent-only:([a-z0-9-]+)\]\]/i);
            if (match) return match[1];
        }
        return 'unknown';
    };

    const handleModel = async (res, scenario, step) => {
        if (scenario === 'default-path') {
            jsonHead(res);
            if (step === 0) return res.end(JSON.stringify(toolCallJson([['only_read_1', 'read_file', { path: 'README.md' }]], { content: '先读取 README。' })));
            return res.end(JSON.stringify(finalJson('DEFAULT-PATH-DONE')));
        }
        if (scenario === 'legacy-mode-raw') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('LEGACY-MODE-DONE')));
        }
        if (scenario === 'direct-path') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('DIRECT-PATH-DONE')));
        }
        if (scenario === 'no-tools-path') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('NO-TOOLS-DONE')));
        }
        if (scenario === 'readonly-write') {
            jsonHead(res);
            if (step === 0) return res.end(JSON.stringify(toolCallJson([['ro_write_1', 'write_file', { path: 'ro-blocked.txt', content: 'NOPE' }]])));
            return res.end(JSON.stringify(finalJson('READONLY-DONE')));
        }
        if (scenario === 'legacy-plain-continue') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('PLAIN-CONTINUE-DONE')));
        }
        if (scenario === 'legacy-chat-continue') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('CHAT-CONTINUE-DONE')));
        }
        if (scenario === 'legacy-agent-second') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('SECOND-TURN-DONE')));
        }
        if (scenario === 'imported-agent-continue') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('IMPORTED-AGENT-DONE')));
        }
        if (scenario === 'fullauto-mismatch') {
            jsonHead(res);
            if (step === 0) return res.end(JSON.stringify(toolCallJson([['mismatch_write_1', 'write_file', { path: 'mismatch.txt', content: 'MISMATCH' }]])));
            return res.end(JSON.stringify(finalJson('MISMATCH-DONE')));
        }
        if (scenario === 'continuation-ws-changed') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('CONTINUATION-WS-DONE')));
        }
        if (scenario === 'direct-flag-ignored') {
            jsonHead(res);
            return res.end(JSON.stringify(finalJson('DIRECT-FLAG-IGNORED-DONE')));
        }
        if (scenario === 'mcp-v211-ask') {
            jsonHead(res);
            // V211-S1：超长参数（>4000）验证审批/事件/run 记录的 args 截断，同时真实调用仍带完整参数。
            if (step === 0) return res.end(JSON.stringify(toolCallJson([['v211_mcp_1', 'mcp__e2e_a__search', { text: 'x'.repeat(5000) }]])));
            return res.end(JSON.stringify(finalJson('MCP-V211-DONE')));
        }
        jsonHead(res);
        return res.end(JSON.stringify(finalJson('UNKNOWN-SCENARIO-' + scenario)));
    };

    const requestListener = async (req, res) => {
        try {
            if (req.method === 'GET' || req.method === 'HEAD') {
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('not found');
                return;
            }
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const scenario = scenarioOf(body);
            const step = counts.get(scenario) || 0;
            counts.set(scenario, step + 1);
            if (!bodiesByScenario.has(scenario)) bodiesByScenario.set(scenario, []);
            bodiesByScenario.get(scenario).push(body);
            if (scenario === 'provider-error-echo') {
                // v2.1.1 V211-A4：回显请求头里的 key，验证 Agent 主链路错误文本脱敏。
                const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
                seenAuthTokens.push(token);
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'invalid api key ' + token }));
                return;
            }
            await handleModel(res, scenario, step, body);
        } catch (error) {
            if (!res.headersSent) res.writeHead(500);
            try { res.end(String(error && error.stack || error)); } catch (_) { /* ignore */ }
        }
    };

    const waitUntil = async (expression, timeout = 20000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (await window.webContents.executeJavaScript(expression)) return;
            await delay(40);
        }
        throw new Error('等待超时: ' + expression);
    };
    const exec = (code) => window.webContents.executeJavaScript(code);
    const sendPayload = (payload) => exec(`window.api.sendMessageStream(${JSON.stringify(payload)})`);
    const getRunData = (requestId) => exec(`(() => {
        const rid = ${JSON.stringify(requestId)};
        return (window.__onlyRaw || []).filter(item => item && item.data && item.data.requestId === rid);
    })()`);
    const waitTerminal = async (requestId, timeout = 20000) => {
        await waitUntil(`(() => {
            const rid = ${JSON.stringify(requestId)};
            return (window.__onlyRaw || []).some(item => item && item.data && item.data.requestId === rid && (item.channel === 'stream-end' || item.channel === 'stream-error'));
        })()`, timeout);
        return getRunData(requestId);
    };
    const agentEventsOf = (raw) => raw.filter(item => item.channel === 'agent-event').map(item => payloadOf(item.data));
    const terminalOf = (raw) => raw.find(item => item.channel === 'stream-end' || item.channel === 'stream-error') || null;
    const activeRequest = () => exec(`(() => { const a = Object.values(state.activeRequests || {}); return a.length ? { requestId: a[0].requestId, chatId: a[0].chatId } : null; })()`);
    const waitUIComplete = async (chatId, expectedText, timeout = 20000) => {
        await waitUntil(`(() => {
            if (!state || !state.chats || state.isStreaming) return false;
            const chat = state.chats.find(item => item.id === ${JSON.stringify(chatId)});
            if (!chat) return false;
            return (chat.messages || []).some(message => message.role === 'assistant' && message.content && message.content.content === ${JSON.stringify(expectedText)});
        })()`, timeout);
        await delay(150);
        return true;
    };
    const installRendererEventLog = async () => {
        await exec(`(() => {
            window.__onlyRaw = [];
            window.api.onAgentEvent(data => { window.__onlyRaw.push({ channel: 'agent-event', data }); });
            window.api.onStreamStart(data => { window.__onlyRaw.push({ channel: 'stream-start', data }); });
            window.api.onStreamChunk(data => { window.__onlyRaw.push({ channel: 'stream-chunk', data }); });
            window.api.onStreamEnd(data => { window.__onlyRaw.push({ channel: 'stream-end', data }); });
            window.api.onStreamError(data => { window.__onlyRaw.push({ channel: 'stream-error', data }); });
            return true;
        })()`);
    };
    const waitApprovalEvent = async (requestId, timeout = 15000) => {
        await waitUntil(`(() => {
            const rid = ${JSON.stringify(requestId)};
            return (window.__onlyRaw || []).some(item => item && item.channel === 'agent-event' && item.data && item.data.requestId === rid
                && ((item.data.type || item.data.event || item.data.eventType) === 'agent-approval-request'));
        })()`, timeout);
        const raw = await getRunData(requestId);
        return agentEventsOf(raw).find(event => eventTypeOf(event) === 'agent-approval-request');
    };
    const waitApprovalModalVisible = async (timeout = 5000) => {
        await waitUntil(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            if (!modal) return false;
            const style = getComputedStyle(modal);
            if (modal.hidden || style.display === 'none' || style.visibility === 'hidden') return false;
            return !!modal.querySelector('.agent-approval-item');
        })()`, timeout);
        return true;
    };
    const clickApprovalDeny = () => exec(`(() => {
        const modal = document.getElementById('agent-approval-modal');
        const item = modal && modal.querySelector('.agent-approval-item');
        if (!item) throw new Error('缺少审批项');
        const button = item.querySelector('.agent-approval-deny, [data-decision="deny"]');
        if (!button) throw new Error('缺少拒绝按钮');
        button.click();
        return true;
    })()`);
    const clickApprovalAllow = () => exec(`(() => {
        const modal = document.getElementById('agent-approval-modal');
        const item = modal && modal.querySelector('.agent-approval-item');
        if (!item) throw new Error('缺少审批项');
        const button = item.querySelector('.agent-approval-allow, [data-decision="allow_once"]');
        if (!button) throw new Error('缺少允许按钮');
        if (button.disabled) throw new Error('允许按钮已被禁用');
        button.click();
        return true;
    })()`);
    const reloadRenderer = async () => {
        await window.loadFile(path.join(repo, 'index.html'));
        await waitUntil('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length > 0', 25000);
        await installRendererEventLog();
    };
    const cleanupActiveUI = async () => {
        try {
            await exec(`(() => {
                const ids = Object.keys(state.activeRequests || {});
                if (typeof stopChatRequests === 'function' && (state.isStreaming || ids.length)) { try { stopChatRequests(); } catch (_) {} }
                if (ids.length && window.api && typeof window.api.stopStream === 'function') { try { window.api.stopStream(ids); } catch (_) {} }
                return ids;
            })()`);
        } catch (_) { /* ignore */ }
        await delay(250);
    };
    const runCheck = async (name, action) => {
        try {
            await action();
            passed.push(name);
        } catch (error) {
            failures.push({ name, error: error && error.message || String(error) });
            console.error('[FAIL] ' + name + '：' + (error && error.stack || error));
            await cleanupActiveUI();
        }
    };
    const runFiles = () => {
        const dir = path.join(userData, 'agent-runs');
        try { return fs.readdirSync(dir).filter(name => name.endsWith('.jsonl')); } catch (_) { return []; }
    };
    const readRunRecords = (runId) => {
        const file = path.join(userData, 'agent-runs', runId + '.jsonl');
        return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    };

    try {
        server = http.createServer(requestListener);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        endpoint = `http://127.0.0.1:${server.address().port}/v1`;

        const { initStore } = require('../../src/js/main/store');
        const { setupIpcHandlers } = require('../../src/js/main/ipc');
        store = await initStore();
        const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
        seeded.theme = 'light';
        seeded.enableThinking = false;
        seeded.skills = [];
        seeded.mcpServers = [];
        seeded.providers = [
            { id: 'only-p1', name: 'Only P1', endpoint, apiKey: 'only-p1-stored-key', models: 'only-model', visibleModels: 'only-model', allModels: JSON.stringify([{ id: 'only-model', context_length: 8192 }]) },
            { id: 'only-p2', name: 'Only P2', endpoint, apiKey: 'only-p2-stored-key', models: 'only-model', visibleModels: 'only-model', allModels: JSON.stringify([{ id: 'only-model', context_length: 8192 }]) }
        ];
        seeded.agent = {
            ...(seeded.agent || {}), maxSteps: 20, allowPrivateNetworkFetch: false,
            toolResultMaxChars: 24000, maxToolCallsPerStep: 16, maxToolCallsPerRun: 200
        };
        store.set('settings', seeded);

        const legacyPlain = {
            id: 'legacy-plain-v125', title: 'v1.2.5 普通会话', model: 'only-p1|only-model',
            messages: [{ role: 'user', content: { content: '旧问题' } }, { role: 'assistant', content: { content: '旧回答' } }]
        };
        const legacyChatMode = {
            id: 'legacy-chat-v130', title: 'v1.3.0 chat 会话', model: 'only-p1|only-model', mode: 'chat',
            messages: [{ role: 'user', content: { content: 'chat 模式旧问题' } }, { role: 'assistant', content: { content: 'chat 模式旧回答' } }]
        };
        const legacyComparison = {
            id: 'legacy-comparison', title: '旧对比会话', model: 'only-p1|only-model',
            isComparisonMode: true, comparisonModels: ['only-p1|only-model', 'only-p2|only-model'],
            messages: [
                { role: 'user', content: { content: '对比问题' } },
                { role: 'assistant', comparisonModelId: 'only-p1|only-model', comparisonModelName: 'only-model', content: { content: '列A回答' }, status: 'complete' },
                { role: 'assistant', comparisonModelId: 'only-p2|only-model', comparisonModelName: 'only-model', content: { content: '列B部分' }, status: 'error', error: '旧对比错误' }
            ]
        };
        store.set('chats', [legacyPlain, legacyChatMode, legacyComparison]);

        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspaceDir] });
        // 模拟用户在原生确认框点「确认开启」（不验证原生弹窗外观；打包版原生确认由 PB-A1 单测覆盖）。
        dialog.showMessageBox = async () => ({ response: 0 });
        setupIpcHandlers();
        ipcMain.on('send-message-stream', (event, requestData) => {
            try { rendererSendPayloads.push(JSON.parse(JSON.stringify(requestData))); } catch (_) { /* ignore */ }
        });

        window = new BrowserWindow({
            show: false, width: 1200, height: 850,
            webPreferences: {
                preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false,
                sandbox: true, backgroundThrottling: false, offscreen: true
            }
        });
        window.webContents.on('console-message', (event, ...args) => {
            const message = event.message ?? args[1];
            if (/Uncaught|ReferenceError|TypeError|SyntaxError|Unhandled/i.test(message || '')) {
                consoleErrors.push(String(message));
                console.error('Renderer:', message);
            }
        });
        await window.loadFile(path.join(repo, 'index.html'));
        await waitUntil('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length > 0', 20000);
        await installRendererEventLog();

        const added = await exec(`window.api.addAgentWorkspace({})`);
        const workspaceResult = added && (added.workspace || (Array.isArray(added.workspaces) && added.workspaces.find(item => item && item.path && path.resolve(item.path).toLowerCase() === path.resolve(workspaceDir).toLowerCase())) || added);
        assert.ok(workspaceResult && typeof workspaceResult.id === 'string' && workspaceResult.id, 'addAgentWorkspace 返回缺少 workspace.id: ' + JSON.stringify(added));
        workspaceId = workspaceResult.id;
        await exec(`(async () => { if (typeof Agent !== 'undefined' && typeof Agent.refreshWorkspaces === 'function') await Agent.refreshWorkspaces(); return true; })()`);

        // ------------------------------------------------------------------
        // 1) UI：无模式开关、无对比入口、无直答下拉、无全局新对话按钮
        // ------------------------------------------------------------------
        await runCheck('ui:no-mode-switch-no-comparison-entry', async () => {
            const dom = await exec(`(() => ({
                oldModeSwitch: !!document.getElementById('agent-mode-switch') || !!document.getElementById('agent-mode-toggle'),
                oldModeButtons: !!document.getElementById('agent-mode-chat') || !!document.getElementById('agent-mode-agent'),
                comparisonBtn: !!document.getElementById('comparison-toggle-btn'),
                multiModal: !!document.getElementById('multi-model-modal'),
                sendOptions: !!document.getElementById('send-options-btn') || !!document.getElementById('send-option-direct'),
                newChatBtn: !!document.getElementById('new-chat-btn'),
                firstRun: !!document.getElementById('agent-workspace-firstrun')
            }))()`);
            assert.equal(dom.oldModeSwitch, false, '不应再存在聊天/Agent 模式开关');
            assert.equal(dom.oldModeButtons, false, '不应再存在模式切换按钮');
            assert.equal(dom.comparisonBtn, false, '不应再存在对比入口按钮');
            assert.equal(dom.multiModal, false, '不应再存在对比模型选择弹窗');
            assert.equal(dom.sendOptions, false, 'v2.1 直答入口应退场');
            assert.equal(dom.newChatBtn, false, 'v2.1 无全局新对话按钮');
            assert.equal(dom.firstRun, false, 'v2.1 无工作区第一屏');
        });

        // ------------------------------------------------------------------
        // 2) 旧对比会话：normalize 为只读、保留旧字段、无发送入口
        // ------------------------------------------------------------------
        await runCheck('legacy:comparison-readonly-no-send', async () => {
            rendererSendPayloads.length = 0;
            const facts = await exec(`(() => {
                const chat = state.chats.find(c => c.id === 'legacy-comparison');
                if (!chat) return { error: '缺少旧对比会话' };
                switchChat(chat.id);
                const cols = document.querySelectorAll('.comparison-grid-container .comparison-column').length;
                const colA = document.getElementById(comparisonColumnId('only-p1|only-model'));
                const colB = document.getElementById(comparisonColumnId('only-p2|only-model'));
                const inputArea = document.getElementById('input-area');
                const before = chat.messages.length;
                messageInput.value = 'blocked';
                sendMessage();
                return {
                    legacy: chat.legacyComparison === true,
                    isComparisonMode: chat.isComparisonMode,
                    comparisonModels: (chat.comparisonModels || []).length,
                    cols,
                    colA: colA ? colA.textContent : '',
                    colB: colB ? colB.textContent : '',
                    inputHidden: inputArea ? inputArea.style.display === 'none' : null,
                    before, after: chat.messages.length,
                    active: Object.keys(state.activeRequests || {}).length
                };
            })()`);
            assert.ok(facts && !facts.error, JSON.stringify(facts));
            assert.equal(facts.legacy, true, '旧对比会话应标 legacyComparison');
            assert.equal(facts.isComparisonMode, true, '旧字段 isComparisonMode 应保留');
            assert.equal(facts.comparisonModels, 2, '旧字段 comparisonModels 应保留');
            assert.equal(facts.cols, 2, '旧对比应只读渲染 2 列');
            assert.ok(facts.colA.includes('列A回答'), '列 A 应保留自身历史: ' + facts.colA.slice(0, 120));
            assert.ok(facts.colB.includes('列B部分'), '列 B 应保留自身历史: ' + facts.colB.slice(0, 120));
            assert.equal(facts.inputHidden, true, '旧对比会话应隐藏输入区');
            assert.equal(facts.after, facts.before, '旧对比会话不可发送新消息');
            assert.equal(facts.active, 0, '旧对比会话发送不应产生请求');
            assert.equal(rendererSendPayloads.length, 0, '旧对比会话发送不应有 IPC 载荷');
        });

        // ------------------------------------------------------------------
        // 3) v1.2.5 普通会话：可读，选工作区后继续发送走 Agent 默认路径
        // ------------------------------------------------------------------
        await runCheck('legacy:plain-v125-continue', async () => {
            const initial = await exec(`(() => {
                const chat = state.chats.find(c => c.id === 'legacy-plain-v125');
                if (!chat) return { error: '缺少 v1.2.5 旧会话' };
                switchChat(chat.id);
                const rendered = messagesList ? messagesList.textContent : '';
                const before = chat.messages.length;
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('legacy-plain-continue') + ' 继续旧会话')};
                sendMessage();
                return {
                    renderedHasOld: rendered.includes('旧回答'),
                    blocked: Object.keys(state.activeRequests || {}).length === 0,
                    hasModeKey: Object.prototype.hasOwnProperty.call(chat, 'mode'),
                    before
                };
            })()`);
            assert.ok(initial && !initial.error, JSON.stringify(initial));
            assert.equal(initial.renderedHasOld, true, 'v1.2.5 旧会话应正常渲染旧消息');
            assert.equal(initial.hasModeKey, false, 'v1.2.5 旧会话不应被写 mode');
            assert.equal(initial.blocked, true, '旧会话未选工作区时应先提示选择工作区');
            const selected = await exec(`(() => { const btn = document.getElementById('agent-input-use-default-btn'); if (!btn || btn.hidden) throw new Error('缺少使用默认工作区按钮'); btn.click(); const chat = state.chats.find(c => c.id === 'legacy-plain-v125'); return chat.workspaceId === 'ws-default'; })()`);
            assert.equal(selected, true, '应为旧会话选择默认工作区');
            await exec(`(() => { messageInput.value = ${JSON.stringify(SCENARIO_TAG('legacy-plain-continue') + ' 继续旧会话')}; sendMessage(); return true; })()`);
            const started = await activeRequest();
            assert.ok(started && started.requestId, 'v1.2.5 旧会话续发未创建请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'v1.2.5 旧会话续发应走 Agent 默认路径并完成');
            assert.equal(terminal.data.finalText, 'PLAIN-CONTINUE-DONE', 'v1.2.5 旧会话续发最终回答不符');
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === started.requestId);
            assert.ok(sent, '未捕获续发请求');
            assert.equal(Object.prototype.hasOwnProperty.call(sent, 'mode'), false, '续发请求不应带 mode 字段');
            const bodies = bodiesByScenario.get('legacy-plain-continue') || [];
            assert.equal(bodies.length, 1);
            assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0, '续发应走 Agent 请求并带 tools');
            const facts = await exec(`(() => {
                const chat = state.chats.find(c => c.id === 'legacy-plain-v125');
                return { count: chat.messages.length, hasMode: Object.prototype.hasOwnProperty.call(chat, 'mode'), workspaceId: chat.workspaceId };
            })()`);
            assert.equal(facts.count, initial.before + 2, '旧会话应新增用户+助手消息');
            assert.equal(facts.hasMode, false, '旧会话不应被写 mode');
        });

        // ------------------------------------------------------------------
        // 4) v1.3.0 chat.mode:'chat' 会话：忽略 mode 字段，可直接继续
        // ------------------------------------------------------------------
        await runCheck('legacy:chat-mode-v130-continue', async () => {
            const initial = await exec(`(() => {
                const chat = state.chats.find(c => c.id === 'legacy-chat-v130');
                if (!chat) return { error: '缺少 v1.3.0 chat 会话' };
                switchChat(chat.id);
                return { mode: chat.mode };
            })()`);
            assert.ok(initial && !initial.error, JSON.stringify(initial));
            assert.equal(initial.mode, 'chat', '旧 chat.mode 字段应保留原值');
            await exec(`(() => { const btn = document.getElementById('agent-input-use-default-btn'); if (btn && !btn.hidden) btn.click(); messageInput.value = ${JSON.stringify(SCENARIO_TAG('legacy-chat-continue') + ' chat 模式继续')}; sendMessage(); return true; })()`);
            const started = await activeRequest();
            assert.ok(started && started.requestId, 'v1.3.0 chat 会话续发未创建请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'v1.3.0 chat 会话续发应走 Agent 默认路径');
            assert.equal(terminal.data.finalText, 'CHAT-CONTINUE-DONE', 'v1.3.0 chat 会话续发最终回答不符');
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === started.requestId);
            assert.ok(sent, '未捕获续发请求');
            assert.equal(Object.prototype.hasOwnProperty.call(sent, 'mode'), false, '续发请求不应带 mode 字段');
            const bodies = bodiesByScenario.get('legacy-chat-continue') || [];
            assert.equal(bodies.length, 1);
            assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0, 'v1.3.0 chat 会话续发应带 Agent tools');
            const facts = await exec(`(() => { const chat = state.chats.find(c => c.id === 'legacy-chat-v130'); return { mode: chat.mode }; })()`);
            assert.equal(facts.mode, 'chat', '旧 chat.mode 字段不应被删除或改写');
        });

        // ------------------------------------------------------------------
        // 5) 纯 Agent 默认路径：新对话无 mode、UI 发送、工具循环、run/步骤/卡片
        // ------------------------------------------------------------------
        await runCheck('default:ui-send-no-mode', async () => {
            rendererSendPayloads.length = 0;
            const started = await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0];
                chat.model = 'only-p1|only-model';
                chat.workspaceId = ${JSON.stringify(workspaceId)};
                chat.systemPrompt = 'agent-only default path';
                state.settings.enableSearch = false;
                if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('default-path') + ' 读取 README')};
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { requestId: active.length ? active[0].requestId : null, chatId: chat.id };
            })()`);
            assert.ok(started && started.requestId, 'UI 发送未创建活动请求: ' + JSON.stringify(started));
            defaultChatId = started.chatId;
            const raw = await waitTerminal(started.requestId, 25000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '默认路径 run 应完成');
            assert.equal(terminal.data.finalText, 'DEFAULT-PATH-DONE', '默认路径最终回答不符');
            defaultRunId = terminal.data.agentRunId;
            assert.ok(defaultRunId, '默认路径应生成 runId');
            await waitUIComplete(started.chatId, 'DEFAULT-PATH-DONE', 15000);
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === started.requestId);
            assert.ok(sent, '未捕获渲染层请求');
            assert.equal(Object.prototype.hasOwnProperty.call(sent, 'mode'), false, 'v2 默认 Agent 请求不应携带 mode 字段');
            assert.equal(sent.workspaceId, workspaceId, '请求 workspaceId 不符');
            assert.equal(sent.permissionMode, 'standard', '默认 permissionMode 应为 standard');
            assert.ok(sent.modelCapabilities && sent.modelCapabilities.tools !== false, '请求应带 modelCapabilities');
            assert.ok(Array.isArray(sent.agentRunRefs), '请求应带 agentRunRefs');
            const bodies = bodiesByScenario.get('default-path') || [];
            assert.equal(bodies.length, 2, '默认路径应 2 次模型请求，实际 ' + bodies.length);
            const toolNames = (bodies[0].tools || []).map(tool => tool && tool.function ? tool.function.name : tool && tool.name);
            assert.ok(toolNames.includes('read_file'), '模型请求应带工具定义: ' + JSON.stringify(toolNames));
            const toolMsg = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'only_read_1');
            assert.ok(toolMsg && contentText(toolMsg.content).includes('ONLY-E2E-README'), '工具结果应按 tool_call_id 回填 README 内容');
        });

        await runCheck('default:run-steps-and-no-mode-chat', async () => {
            assert.ok(defaultRunId && defaultChatId, '前置：缺少默认路径 run');
            const runFile = path.join(userData, 'agent-runs', defaultRunId + '.jsonl');
            assert.ok(fs.existsSync(runFile), '默认路径应写入 run JSONL');
            const records = readRunRecords(defaultRunId);
            assert.equal(records[0].type, 'run-header');
            assert.equal(records[0].permissionMode, 'standard');
            assert.ok(Object.prototype.hasOwnProperty.call(records[0], 'permissionModeGrantId'), 'run header 应含 permissionModeGrantId 字段（PA-A2）');
            assert.ok(Object.prototype.hasOwnProperty.call(records[0], 'permissionModeConfirmedAt'), 'run header 应含 permissionModeConfirmedAt 字段（PA-A2）');
            assert.equal(records.filter(record => record.type === 'tool-call' && record.callId === 'only_read_1').length, 1, 'JSONL 应有工具调用记录');
            assert.equal(records.filter(record => record.type === 'tool-result' && record.callId === 'only_read_1' && record.status === 'ok').length, 1, 'JSONL 应有工具成功结果');
            assert.equal(records.filter(record => record.type === 'run-end').pop().status, 'completed', 'JSONL run-end 应为 completed');
            const facts = await exec(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(defaultChatId)});
                const assistant = (chat.messages || []).filter(message => message.role === 'assistant').pop();
                return {
                    hasModeKey: Object.prototype.hasOwnProperty.call(chat, 'mode'),
                    assistant: assistant ? {
                        direct: assistant.direct, mode: assistant.mode, status: assistant.status,
                        content: assistant.content && assistant.content.content,
                        runId: assistant.agent && assistant.agent.runId,
                        steps: assistant.agent && Array.isArray(assistant.agent.steps) ? assistant.agent.steps.length : 0
                    } : null,
                    steps: document.querySelectorAll('.agent-step').length,
                    cards: document.querySelectorAll('.agent-tool-card').length
                };
            })()`);
            assert.equal(facts.hasModeKey, false, 'v2 新对话不应写 chat.mode');
            assert.ok(facts.assistant && facts.assistant.runId === defaultRunId, 'assistant 消息应带 agent.runId 摘要');
            assert.equal(facts.assistant.content, 'DEFAULT-PATH-DONE', '聊天消息最终文本不符');
            assert.equal(facts.assistant.direct, undefined, '默认路径不是直答');
            assert.ok(facts.assistant.steps >= 1, 'agent 摘要应包含步骤');
            assert.ok(facts.steps >= 1 && facts.cards >= 1, 'UI 应显示步骤与工具卡片');
        });

        // ------------------------------------------------------------------
        // 6) v1.3.0 Agent 会话（chat.mode:'agent' + agent 摘要 + run 文件）：重载后历史重建、续发带 transcript
        // ------------------------------------------------------------------
        await runCheck('legacy:agent-v130-history-continue', async () => {
            assert.ok(defaultRunId && defaultChatId, '前置：缺少默认路径 run');
            const chats = JSON.parse(JSON.stringify(store.get('chats') || []));
            const target = chats.find(chat => chat.id === defaultChatId);
            assert.ok(target, 'store 中缺少默认路径对话');
            target.mode = 'agent';
            for (const message of target.messages || []) {
                if (message && message.role === 'assistant' && message.agent) message.mode = 'agent';
            }
            store.set('chats', chats);
            await reloadRenderer();
            const prep = await exec(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(defaultChatId)});
                if (!chat) return { error: 'reload 后缺少旧 Agent 会话' };
                switchChat(chat.id);
                return {
                    mode: chat.mode,
                    workspaceId: chat.workspaceId,
                    cards: document.querySelectorAll('.agent-tool-card').length,
                    steps: document.querySelectorAll('.agent-step').length,
                    runId: (chat.messages || []).filter(message => message.role === 'assistant').pop()?.agent?.runId
                };
            })()`);
            assert.ok(prep && !prep.error, JSON.stringify(prep));
            assert.equal(prep.mode, 'agent', '旧字段 chat.mode 应保留');
            assert.equal(prep.runId, defaultRunId, '重载后 agent.runId 应保留');
            assert.ok(prep.cards >= 1 && prep.steps >= 1, '重载后应能从 agent 摘要重建步骤/工具卡片');
            await exec(`(() => { messageInput.value = ${JSON.stringify(SCENARIO_TAG('legacy-agent-second') + ' 第二轮')}; sendMessage(); return true; })()`);
            const started = await activeRequest();
            assert.ok(started && started.requestId, '旧 Agent 会话续发未创建请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '旧 Agent 会话续发应完成');
            assert.equal(terminal.data.finalText, 'SECOND-TURN-DONE', '旧 Agent 会话续发最终回答不符');
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === started.requestId);
            assert.ok(sent, '未捕获续发请求');
            assert.equal(Object.prototype.hasOwnProperty.call(sent, 'mode'), false, 'v2 续发请求不应带 mode 字段');
            assert.ok(Array.isArray(sent.agentRunRefs) && sent.agentRunRefs.some(ref => ref && ref.runId === defaultRunId), '续发请求应带上一 run 的 agentRunRefs');
            const bodies = bodiesByScenario.get('legacy-agent-second') || [];
            assert.equal(bodies.length, 1, '旧 Agent 会话续发应 1 次模型请求');
            const msgs = bodies[0].messages || [];
            const assistantToolMsg = msgs.find(message => message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.some(call => call.id === 'only_read_1'));
            assert.ok(assistantToolMsg, '第二轮请求应包含上一 run 的 assistant tool_calls');
            const toolResultMsg = msgs.find(message => message.role === 'tool' && message.tool_call_id === 'only_read_1');
            assert.ok(toolResultMsg, '第二轮请求应包含上一 run 的 role:tool 结果');
            assert.ok(contentText(toolResultMsg.content).includes('ONLY-E2E-README'), '重建的工具结果应包含 README 内容');
        });

        // ------------------------------------------------------------------
        // 7) v2.1：直答入口退场（无发送下拉/无 direct 分流）
        // ------------------------------------------------------------------
        await runCheck('direct:entry-removed', async () => {
            const dom = await exec(`(() => ({
                sendOptions: !!document.getElementById('send-options-btn'),
                sendOptionDirect: !!document.getElementById('send-option-direct'),
                sendOptionsMenu: !!document.getElementById('send-options-menu')
            }))()`);
            assert.equal(dom.sendOptions, false, 'v2.1 应移除发送下拉 #send-options-btn');
            assert.equal(dom.sendOptionDirect, false, 'v2.1 应移除直答菜单项 #send-option-direct');
            assert.equal(dom.sendOptionsMenu, false, 'v2.1 应移除发送选项菜单');
        });
        // ------------------------------------------------------------------
        // 8) 旧 mode 字段（mode:'chat'）经真实 IPC 发送仍走 Agent 默认路径
        // ------------------------------------------------------------------
        await runCheck('default:legacy-mode-field-ignored', async () => {
            const before = runFiles().length;
            const requestId = 'req-only-legacy-mode';
            await sendPayload({
                requestId, chatId: 'chat-only-legacy-mode', providerId: 'only-p1', modelName: 'only-model',
                systemPrompt: 'legacy mode raw',
                messages: [{ role: 'user', content: SCENARIO_TAG('legacy-mode-raw') + ' 旧 mode 字段' }],
                enableThinking: false, mcpServerIds: [], mode: 'chat', workspaceId, agent: { maxSteps: 4 },
                modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            });
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', '旧 mode 字段请求应完成');
            assert.equal(terminal.data.agentStatus, 'completed', 'mode:chat 字段应被忽略并走 Agent 默认路径');
            assert.equal(terminal.data.finalText, 'LEGACY-MODE-DONE', '旧 mode 字段请求最终回答不符');
            assert.ok(terminal.data.agentRunId, '应写入 run');
            const bodies = bodiesByScenario.get('legacy-mode-raw') || [];
            assert.equal(bodies.length, 1);
            assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0, '旧 mode 字段请求应仍带 Agent tools');
            assert.equal(bodies[0].tool_choice, 'auto', '旧 mode 字段请求 tool_choice 应为 auto');
            assert.ok(agentEventsOf(raw).some(event => eventTypeOf(event) === 'agent-run-start'), '应产生 agent-run-start 事件');
            await delay(150);
            assert.equal(runFiles().length, before + 1, '应新增 1 个 run 文件');
        });

        // ------------------------------------------------------------------
        // 9) v2.1：新对话绑定默认工作区，无第一屏；旧未选择工作区提示；旧 workspaceSkipped 继续仅对话
        // ------------------------------------------------------------------
        await runCheck('workspace:default-workspace-and-legacy-hints', async () => {
            rendererSendPayloads.length = 0;
            const fresh = await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0]; chat.model = 'only-p1|only-model';
                const group = document.querySelector('.workspace-group[data-workspace-id="ws-default"]');
                return { workspaceId: chat.workspaceId, firstRun: !!document.getElementById('agent-workspace-firstrun'), group: !!group };
            })()`);
            assert.equal(fresh.workspaceId, 'ws-default', 'v2.1 新对话应绑定默认工作区');
            assert.equal(fresh.firstRun, false, 'v2.1 无工作区第一屏');
            assert.equal(fresh.group, true, '默认工作区分组应存在');
            const old = await exec(`(() => {
                state.chats = [{ id: 'v21-legacy-unassigned', title: '旧无工作区', model: 'only-p1|only-model',
                    messages: [{ role: 'user', content: { content: '旧消息' } }] }];
                state.currentChatId = 'v21-legacy-unassigned';
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncInputHint === 'function') AgentUi.syncInputHint();
                const hint = document.getElementById('agent-input-hint');
                return { hidden: hint.hidden, state: hint.dataset.state, useDefault: !document.getElementById('agent-input-use-default-btn').hidden };
            })()`);
            assert.equal(old.hidden, false, '旧未选择工作区对话应显示提示条');
            assert.equal(old.state, 'unassigned', '旧提示条 state 应为 unassigned');
            assert.equal(old.useDefault, true, '旧提示条应有使用默认工作区');
            await exec(`document.getElementById('agent-input-use-default-btn').click()`);
            const bound = await exec(`(() => { const c = state.chats.find(x => x.id === 'v21-legacy-unassigned'); return { ws: c.workspaceId, hidden: document.getElementById('agent-input-hint').hidden }; })()`);
            assert.equal(bound.ws, 'ws-default', '使用默认工作区应绑定 ws-default');
            assert.equal(bound.hidden, true, '绑定后提示条隐藏');
            const skipped = await exec(`(() => {
                state.chats = [{ id: 'v21-legacy-skipped', title: '旧仅对话', model: 'only-p1|only-model', workspaceSkipped: true, messages: [] }];
                state.currentChatId = 'v21-legacy-skipped';
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncInputHint === 'function') AgentUi.syncInputHint();
                const hint = document.getElementById('agent-input-hint');
                return { state: hint.dataset.state, skip: !document.getElementById('agent-input-skip-btn').hidden };
            })()`);
            assert.equal(skipped.state, 'skipped', '旧 workspaceSkipped 提示条状态应为 skipped');
            assert.equal(skipped.skip, true, '旧 workspaceSkipped 应显示继续仅对话');
            await exec(`(() => { messageInput.value = ${JSON.stringify(SCENARIO_TAG('no-tools-path') + ' 仅对话')}; sendMessage(); return true; })()`);
            const started = await activeRequest();
            assert.ok(started && started.requestId, '旧 workspaceSkipped 应可继续仅对话发送');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '旧仅对话 run 应完成');
            assert.equal(terminal.data.finalText, 'NO-TOOLS-DONE', '旧仅对话最终回答不符');
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === started.requestId);
            assert.ok(sent && sent.noTools === true, '旧仅对话请求应带 noTools:true');
            const bodies = bodiesByScenario.get('no-tools-path') || [];
            assert.equal(bodies.length, 1, '旧仅对话应 1 次模型请求');
            assert.equal(Object.prototype.hasOwnProperty.call(bodies[0], 'tools'), false, 'noTools 模型请求不应带 tools');
        });
        // ------------------------------------------------------------------
        // 10) 三档权限：readonly 写操作直接拒绝（不弹审批、不落盘）
        // ------------------------------------------------------------------
        await runCheck('permission:readonly-write-denied', async () => {
            const permissionState = require('../../src/js/main/agent/permissionState');
            const targetAbs = path.join(workspaceDir, 'ro-blocked.txt');
            try { fs.rmSync(targetAbs, { force: true }); } catch (_) { /* ignore */ }
            const prep = await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0];
                chat.model = 'only-p1|only-model';
                chat.workspaceId = ${JSON.stringify(workspaceId)};
                chat.systemPrompt = 'readonly acceptance';
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionUi === 'function') AgentUi.syncPermissionUi();
                const select = document.getElementById('agent-permission-mode');
                if (!select) return { error: '缺少 #agent-permission-mode' };
                select.value = 'readonly';
                select.dispatchEvent(new Event('change', { bubbles: true }));
                return { chatId: chat.id };
            })()`);
            assert.ok(prep && !prep.error, '准备 readonly 失败: ' + JSON.stringify(prep));
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline && permissionState.getPermissionMode(prep.chatId) !== 'readonly') await delay(50);
            assert.equal(permissionState.getPermissionMode(prep.chatId), 'readonly', 'UI 切 readonly 后主进程应生效');
            await exec(`(() => { messageInput.value = ${JSON.stringify(SCENARIO_TAG('readonly-write') + ' 只读写入')}; sendMessage(); return true; })()`);
            const started = await activeRequest();
            assert.ok(started && started.requestId, 'readonly 发送未创建活动请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'readonly run 应完成');
            assert.equal(terminal.data.finalText, 'READONLY-DONE', 'readonly 最终回答不符');
            const events = agentEventsOf(raw);
            assert.equal(events.filter(event => eventTypeOf(event) === 'agent-approval-request').length, 0, 'readonly 写操作不得弹审批');
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'ro_write_1');
            assert.ok(resultEvent && payloadOf(resultEvent).status === 'denied', 'readonly 写入结果状态应为 denied');
            assert.equal(payloadOf(resultEvent).error && payloadOf(resultEvent).error.code, 'permission_mode_denied', 'readonly 写入错误码应为 permission_mode_denied');
            assert.equal(fs.existsSync(targetAbs), false, 'readonly 写入不得落盘');
            const bodies = bodiesByScenario.get('readonly-write') || [];
            assert.equal(bodies.length, 2, 'readonly 拒绝后模型应继续到最终回答');
            const toolMsg = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'ro_write_1');
            assert.ok(toolMsg && contentText(toolMsg.content).includes('permission_mode_denied'), '应回填 permission_mode_denied');
            const runId = terminal.data.agentRunId;
            const records = readRunRecords(runId);
            assert.equal(records.filter(record => record.type === 'approval-request').length, 0, 'readonly 不得写 approval-request 记录');
            permissionState.clearPermissionState(prep.chatId);
        });

        // ------------------------------------------------------------------
        // 10b) Phase B 安全评审 PB-B1：full-auto 授权绑定 (chatId, workspaceId)；跨工作区降级；切换对话清除
        // ------------------------------------------------------------------
        await runCheck('permission:full-auto-workspace-scoped-and-switch-clears', async () => {
            const permissionState = require('../../src/js/main/agent/permissionState');
            const origDialog = dialog.showOpenDialog;
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace2Dir] });
            let workspace2Id = null;
            try {
                const added2 = await exec('window.api.addAgentWorkspace({})');
                const ws2 = added2 && (added2.workspace || (Array.isArray(added2.workspaces) && added2.workspaces.find(item => item && item.path && path.resolve(item.path).toLowerCase() === path.resolve(workspace2Dir).toLowerCase())) || added2);
                workspace2Id = ws2 && ws2.id;
            } finally {
                dialog.showOpenDialog = origDialog;
            }
            assert.ok(workspace2Id && workspace2Id !== workspaceId, '第二个工作区注册失败: ' + JSON.stringify(workspace2Id));
            await exec('(async () => { if (typeof Agent !== "undefined" && typeof Agent.refreshWorkspaces === "function") await Agent.refreshWorkspaces(); return true; })()');
            const prep = await exec(`(async () => {
                state.chats = []; createNewChat();
                const chat = state.chats[0];
                chat.model = 'only-p1|only-model';
                chat.workspaceId = ${JSON.stringify(workspaceId)};
                chat.systemPrompt = 'full-auto scope acceptance';
                await saveChats();
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionUi === 'function') AgentUi.syncPermissionUi();
                const select = document.getElementById('agent-permission-mode');
                if (!select) return { error: '缺少 #agent-permission-mode' };
                select.value = 'full-auto';
                select.dispatchEvent(new Event('change', { bubbles: true }));
                const modal = document.getElementById('agent-full-auto-modal');
                if (!modal || modal.hidden) return { error: 'full-auto 确认弹窗未出现' };
                document.getElementById('agent-full-auto-confirm').click();
                return { chatId: chat.id };
            })()`);
            assert.ok(prep && !prep.error, '准备 full-auto 授权失败: ' + JSON.stringify(prep));
            const grantDeadline = Date.now() + 5000;
            while (Date.now() < grantDeadline && permissionState.getPermissionMode(prep.chatId) !== 'full-auto') await delay(50);
            assert.equal(permissionState.getPermissionMode(prep.chatId), 'full-auto', 'UI 确认后主进程应授予 full-auto');
            assert.equal(permissionState.getPermissionState(prep.chatId).workspaceId, workspaceId, 'full-auto 授权应绑定确认时的工作区');

            // 同一 chatId 换成 workspace2 请求 full-auto → 必须收紧为 standard 并弹写文件审批
            const targetAbs = path.join(workspace2Dir, 'mismatch.txt');
            try { fs.rmSync(targetAbs, { force: true }); } catch (_) { /* ignore */ }
            const requestId = 'req-only-fullauto-mismatch';
            await sendPayload({
                requestId, chatId: prep.chatId, providerId: 'only-p1', modelName: 'only-model',
                systemPrompt: 'full-auto workspace mismatch',
                messages: [{ role: 'user', content: SCENARIO_TAG('fullauto-mismatch') + ' 跨工作区复用全自动' }],
                enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId: workspace2Id,
                permissionMode: 'full-auto', agent: { maxSteps: 6 },
                modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            });
            const approval = await waitApprovalEvent(requestId, 15000);
            assert.ok(approval && payloadOf(approval).tool === 'write_file', '跨工作区复用 full-auto 必须降级并弹写文件审批');
            await waitApprovalModalVisible();
            await clickApprovalDeny();
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '跨工作区请求应完成');
            assert.equal(terminal.data.finalText, 'MISMATCH-DONE', '跨工作区请求最终回答不符');
            assert.equal(fs.existsSync(targetAbs), false, '跨工作区复用 full-auto 不得写文件');
            const notices = agentEventsOf(raw).filter(event => eventTypeOf(event) === 'agent-notice');
            assert.ok(notices.some(notice => payloadOf(notice).code === 'permission_mode_unavailable'), '应发出 permission_mode_unavailable 提示');
            const records = readRunRecords(terminal.data.agentRunId);
            assert.equal(records[0].permissionMode, 'standard', '跨工作区 run header 权限档应为 standard');
            assert.equal(records.some(record => record.decision === 'auto_full'), false, '跨工作区不得出现 auto_full');

            // 切换对话 → 旧对话的 full-auto grant 应被清除（主进程 + 渲染层）
            await exec(`(() => {
                state.chats.push({ id: 'switch-other-chat', title: '其它对话', model: 'only-p1|only-model', messages: [] });
                state.currentChatId = ${JSON.stringify(prep.chatId)};
                switchChat('switch-other-chat');
                return true;
            })()`);
            const clearDeadline = Date.now() + 3000;
            while (Date.now() < clearDeadline && permissionState.getPermissionMode(prep.chatId) !== 'standard') await delay(50);
            assert.equal(permissionState.getPermissionMode(prep.chatId), 'standard', '切换对话后旧对话的主进程 full-auto 授权应清除');
            const afterSwitch = await exec(`(() => { const chat = state.chats.find(c => c.id === ${JSON.stringify(prep.chatId)}); return { perm: chat ? chat.permissionMode : null }; })()`);
            assert.equal(afterSwitch.perm, 'standard', '切换对话后旧对话本地权限档应回到 standard');
            permissionState.clearPermissionState(prep.chatId);
        });

        // ------------------------------------------------------------------
        // 11) 旧导出 / 导入往返（无 schemaVersion 旧 JSON、旧对比只读、agent 摘要无 run 文件）
        // ------------------------------------------------------------------
        await runCheck('legacy:export-import-roundtrip', async () => {
            // 前面的新对话场景会重置 state.chats；导出前把旧会话（含旧对比）放回当前状态以验证导出兼容。
            await exec(`(() => {
                if (!state.chats.some(chat => chat.id === 'legacy-comparison')) {
                    state.chats.push({
                        id: 'legacy-comparison', title: '旧对比会话', model: 'only-p1|only-model',
                        isComparisonMode: true, comparisonModels: ['only-p1|only-model', 'only-p2|only-model'],
                        messages: [
                            { role: 'user', content: { content: '对比问题' } },
                            { role: 'assistant', comparisonModelId: 'only-p1|only-model', comparisonModelName: 'only-model', content: { content: '列A回答' }, status: 'complete' },
                            { role: 'assistant', comparisonModelId: 'only-p2|only-model', comparisonModelName: 'only-model', content: { content: '列B部分' }, status: 'error', error: '旧对比错误' }
                        ]
                    });
                }
                if (!state.chats.some(chat => chat.id === 'legacy-plain-v125')) {
                    state.chats.push({
                        id: 'legacy-plain-v125', title: 'v1.2.5 普通会话', model: 'only-p1|only-model',
                        messages: [{ role: 'user', content: { content: '旧问题' } }, { role: 'assistant', content: { content: '旧回答' } }]
                    });
                }
                return state.chats.length;
            })()`);
            const exported = await exec(`(() => {
                const list = prepareChatsForExport(state.chats);
                const cmp = list.find(chat => chat.id === 'legacy-comparison');
                const plain = list.find(chat => chat.id === 'legacy-plain-v125');
                return {
                    count: list.length,
                    allSchema2: list.every(chat => chat.schemaVersion === 2),
                    noneHasPermissionMode: list.every(chat => !Object.prototype.hasOwnProperty.call(chat, 'permissionMode')),
                    cmp: cmp ? {
                        legacyComparison: cmp.legacyComparison, isComparisonMode: cmp.isComparisonMode,
                        comparisonModels: cmp.comparisonModels,
                        hasComparisonModelId: (cmp.messages || []).some(message => message.comparisonModelId),
                        permissionMode: cmp.permissionMode
                    } : null,
                    plain: plain ? { hasMode: Object.prototype.hasOwnProperty.call(plain, 'mode'), content: (plain.messages || []).map(message => message.content && message.content.content) } : null
                };
            })()`);
            assert.ok(exported.count >= 3, '导出应包含当前对话');
            assert.equal(exported.allSchema2, true, 'v2 导出应带 schemaVersion:2');
            assert.equal(exported.noneHasPermissionMode, true, 'PB-A5/S3：会话级 permissionMode 不应随导出');
            assert.ok(exported.cmp && exported.cmp.legacyComparison === true && exported.cmp.isComparisonMode === true && exported.cmp.comparisonModels.length === 2, '导出应保留旧对比字段');
            assert.equal(exported.cmp.hasComparisonModelId, true, '导出应保留 comparisonModelId 消息');
            assert.equal(exported.cmp.permissionMode, undefined, '未授权 full-auto 的对话不应被伪造 permissionMode');
            assert.ok(exported.plain && exported.plain.hasMode === false && exported.plain.content.includes('旧回答'), 'v1.2.5 旧会话导出应保留内容且不写 mode');

            const imported = await exec(`(async () => {
                if (typeof Agent !== 'undefined' && typeof Agent.refreshWorkspaces === 'function') await Agent.refreshWorkspaces();
                const oldExport = [
                    { id: 'imported-v125', title: '导入的 v1.2.5 会话', model: 'only-p1|only-model', messages: [{ role: 'user', content: { content: '导入旧问题' } }, { role: 'assistant', content: { content: '导入旧回答' } }] },
                    { id: 'imported-cmp', title: '导入的旧对比', model: 'only-p1|only-model', isComparisonMode: true, comparisonModels: ['only-p1|only-model', 'only-p2|only-model'], messages: [{ role: 'user', content: { content: 'q' } }, { role: 'assistant', comparisonModelId: 'only-p1|only-model', content: { content: 'A' } }, { role: 'assistant', comparisonModelId: 'only-p2|only-model', content: { content: 'B' } }] },
                    { id: 'imported-agent', title: '导入的无 run 文件 Agent 会话', model: 'only-p1|only-model', workspaceId: ${JSON.stringify(workspaceId)}, messages: [{ role: 'user', content: { content: '旧 agent 问题' } }, { role: 'assistant', content: { content: '旧 Agent 回答' }, agent: { runId: 'run-missing-imported', status: 'completed', steps: [] } }] },
                    { id: 'imported-hostile', title: '导入的恶意字段会话', model: 'only-p1|only-model', workspaceId: 'ws-not-registered', permissionMode: 'full-auto', workspaceSkipped: true, mcpServerIds: ['everything'], messages: [{ role: 'user', content: { content: 'hostile' } }] }
                ];
                const alerts = [];
                const origAlert = window.alert;
                const OrigFileReader = window.FileReader;
                window.alert = (text) => alerts.push(String(text));
                window.FileReader = class { readAsText() { this.onload({ target: { result: JSON.stringify(oldExport) } }); } };
                const before = state.chats.length;
                try { importChats({ target: { files: [{}], value: '' } }); }
                finally { window.FileReader = OrigFileReader; window.alert = origAlert; }
                await new Promise(resolve => setTimeout(resolve, 150));
                const cmp = state.chats.find(chat => chat.id === 'imported-cmp');
                const agent = state.chats.find(chat => chat.id === 'imported-agent');
                const v125 = state.chats.find(chat => chat.id === 'imported-v125');
                const hostile = state.chats.find(chat => chat.id === 'imported-hostile');
                return {
                    before, after: state.chats.length,
                    found: ['imported-v125', 'imported-cmp', 'imported-agent', 'imported-hostile'].filter(id => state.chats.some(chat => chat.id === id)).length,
                    alerts,
                    cmpLegacy: cmp ? cmp.legacyComparison === true : null,
                    cmpFieldsKept: cmp ? (cmp.isComparisonMode === true && Array.isArray(cmp.comparisonModels) && cmp.comparisonModels.length === 2) : null,
                    agentSummaryKept: agent ? !!(agent.messages || []).find(message => message.agent && message.agent.runId === 'run-missing-imported') : null,
                    agentWorkspaceKept: agent ? agent.workspaceId === ${JSON.stringify(workspaceId)} : null,
                    v125NoMode: v125 ? !Object.prototype.hasOwnProperty.call(v125, 'mode') : null,
                    hostileStripped: hostile ? (!Object.prototype.hasOwnProperty.call(hostile, 'permissionMode')
                        && !Object.prototype.hasOwnProperty.call(hostile, 'workspaceSkipped')
                        && !Object.prototype.hasOwnProperty.call(hostile, 'mcpServerIds')
                        && !Object.prototype.hasOwnProperty.call(hostile, 'workspaceId')) : null
                };
            })()`);
            assert.equal(imported.found, 4, '旧导出 4 条应全部导入: ' + JSON.stringify(imported));
            assert.equal(imported.after, imported.before + 4, '导入后对话数应 +4');
            assert.ok(imported.alerts.some(text => text.includes('导入成功')), '导入成功提示应出现');
            assert.equal(imported.cmpLegacy, true, '导入的旧对比应标 legacyComparison');
            assert.equal(imported.cmpFieldsKept, true, '导入后旧对比字段应保留');
            assert.equal(imported.agentSummaryKept, true, '导入的 agent 摘要应保留');
            assert.equal(imported.agentWorkspaceKept, true, '导入的已注册 workspaceId 应保留');
            assert.equal(imported.v125NoMode, true, '导入的 v1.2.5 会话不应被写 mode');
            assert.equal(imported.hostileStripped, true, 'PB-A5：导入应剥离 permissionMode/workspaceSkipped/mcpServerIds 与未注册 workspaceId');
            const persistedDeadline = Date.now() + 3000;
            let persisted = false;
            while (Date.now() < persistedDeadline && !persisted) {
                const ids = (store.get('chats') || []).map(chat => chat.id);
                persisted = ['imported-v125', 'imported-cmp', 'imported-agent', 'imported-hostile'].every(id => ids.includes(id));
                if (!persisted) await delay(60);
            }
            assert.equal(persisted, true, '导入后应持久化到 store');
        });

        // ------------------------------------------------------------------
        // 12) 导入的 Agent 会话缺 run 文件：降级为最终文本并提示 run_ref_missing，仍可继续
        // ------------------------------------------------------------------
        await runCheck('legacy:imported-agent-run-ref-missing', async () => {
            await exec(`(() => {
                const chat = state.chats.find(c => c.id === 'imported-agent');
                if (!chat) throw new Error('缺少 imported-agent 会话');
                switchChat(chat.id);
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('imported-agent-continue') + ' 无 run 文件续聊')};
                sendMessage();
                return true;
            })()`);
            const started = await activeRequest();
            assert.ok(started && started.requestId, '导入的 Agent 会话续发未创建请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '缺 run 文件续发应完成');
            assert.equal(terminal.data.finalText, 'IMPORTED-AGENT-DONE', '缺 run 文件续发最终回答不符');
            const notices = agentEventsOf(raw).filter(event => eventTypeOf(event) === 'agent-notice');
            assert.ok(notices.some(notice => payloadOf(notice).code === 'run_ref_missing'), '应发出 run_ref_missing 降级提示');
            const bodies = bodiesByScenario.get('imported-agent-continue') || [];
            assert.equal(bodies.length, 1);
            const msgs = bodies[0].messages || [];
            const oldAssistant = msgs.find(message => message.role === 'assistant' && contentText(message.content).includes('旧 Agent 回答'));
            assert.ok(oldAssistant, '缺 run 文件时应退化保留旧最终文本作为历史');
        });

        // ------------------------------------------------------------------
        // 12b) v2.1 独立验收：默认工作区 bootstrap / 侧边栏分组 / 折叠 / 组内新对话 / 添加工作区 / 重命名移除 / Ctrl+N / 续跑防护 / direct 退场
        // ------------------------------------------------------------------
        await runCheck('v21:default-workspace-bootstrap', async () => {
            const workspaces = require('../../src/js/main/agent/workspaces');
            const list = workspaces.listWorkspaces();
            assert.equal(list[0] && list[0].id, 'ws-default', 'listWorkspaces 第一位应为 ws-default');
            const def = list.find(item => item.id === 'ws-default');
            assert.ok(def, '应存在 ws-default 工作区');
            assert.ok(fs.existsSync(def.path) && fs.statSync(def.path).isDirectory(), '默认工作区目录应已创建: ' + def.path);
            assert.equal(path.resolve(def.path).toLowerCase(), path.resolve(process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR).toLowerCase(), '默认目录应为 CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR');
            const again = workspaces.ensureDefaultWorkspace();
            assert.equal(again.ok, true);
            assert.equal(again.created, false, '再次 ensure 不应重复创建');
            assert.equal(list.filter(item => item.id === 'ws-default').length, 1, 'ws-default 不应重复注册');
            const rm = await exec(`window.api.removeAgentWorkspace({ id: 'ws-default' })`);
            assert.equal(Boolean(rm && rm.ok), false, '默认工作区不可移除');
            assert.equal(rm && rm.code, 'default_workspace', '默认工作区移除错误码应为 default_workspace: ' + JSON.stringify(rm));
            const viaIpc = await exec('window.api.listAgentWorkspaces()');
            const arr = Array.isArray(viaIpc) ? viaIpc : (viaIpc && viaIpc.workspaces) || [];
            assert.equal(arr[0] && arr[0].id, 'ws-default', 'listAgentWorkspaces IPC 应默认工作区置顶');
        });

        await runCheck('v21:sidebar-grouping-and-order', async () => {
            await exec('(async () => { if (typeof Agent !== "undefined" && typeof Agent.refreshWorkspaces === "function") await Agent.refreshWorkspaces(); return true; })()');
            const all = store.get('agentWorkspaces') || [];
            const byPath = (dir) => (all.find(item => item.path && path.resolve(item.path).toLowerCase() === path.resolve(dir).toLowerCase()) || {}).id || null;
            v21WorkspaceA = byPath(workspaceDir);
            v21WorkspaceB = byPath(workspace2Dir);
            assert.ok(v21WorkspaceA && v21WorkspaceB, '前置：缺少 workspaceA/B: ' + JSON.stringify({ v21WorkspaceA, v21WorkspaceB }));
            const facts = await exec(`(() => {
                state.chats = [
                    { id: 'v21-g-b', title: 'B 对话', model: 'only-p1|only-model', workspaceId: ${JSON.stringify(v21WorkspaceB)}, messages: [{ role: 'user', content: { content: 'hi' } }] },
                    { id: 'v21-g-a', title: 'A 对话', model: 'only-p1|only-model', workspaceId: ${JSON.stringify(v21WorkspaceA)}, messages: [{ role: 'user', content: { content: 'hi' } }] },
                    { id: 'v21-g-default', title: '默认对话', model: 'only-p1|only-model', workspaceId: 'ws-default', messages: [{ role: 'user', content: { content: 'hi' } }] },
                    { id: 'v21-g-un', title: '无组', model: 'only-p1|only-model', messages: [{ role: 'user', content: { content: 'hi' } }] },
                    { id: 'v21-g-legacy', title: '旧对比', model: 'only-p1|only-model', legacyComparison: true, messages: [{ role: 'user', content: { content: 'hi' } }] }
                ];
                state.currentChatId = 'v21-g-default';
                state.collapsedWorkspaces = new Set();
                renderChatList();
                const secs = [...document.querySelectorAll('#chat-list > .workspace-group')];
                const def = secs[0];
                const defMenu = def ? [...def.querySelectorAll('.workspace-group-menu [data-action]')].map(btn => btn.dataset.action) : [];
                const wsGroups = secs.filter(sec => sec.dataset.kind === 'workspace');
                const unassigned = secs.find(sec => sec.dataset.kind === 'unassigned');
                const legacy = secs.find(sec => sec.dataset.kind === 'legacy-comparison');
                const kids = [...document.getElementById('chat-list').children];
                return {
                    order: secs.map(sec => sec.dataset.kind + ':' + (sec.dataset.workspaceId || '')),
                    wsOrder: wsGroups.map(sec => sec.dataset.workspaceId),
                    defIsDefault: def && def.dataset.default === 'true',
                    defBadge: def ? ((def.querySelector('.workspace-group-badge') || {}).textContent || '') : '',
                    defHasParts: def ? !!(def.querySelector('.workspace-group-toggle') && def.querySelector('.workspace-group-name') && def.querySelector('.workspace-group-count') && def.querySelector('.workspace-group-new') && def.querySelector('.workspace-group-more')) : false,
                    defRemove: defMenu.includes('remove-workspace'),
                    defNote: def ? def.textContent.includes('默认工作区不可移除') : false,
                    everyWsHasNew: wsGroups.every(sec => !!sec.querySelector('.workspace-group-new') && !!sec.querySelector('.workspace-group-more')),
                    unassignedHas: !!unassigned && unassigned.textContent.includes('无组'),
                    legacyText: !!legacy && legacy.textContent.includes('旧对比'),
                    legacyBadge: !!legacy && !!legacy.querySelector('.workspace-group-badge[data-kind="readonly"]'),
                    legacyNew: !!legacy && !!legacy.querySelector('.workspace-group-new'),
                    hasNewChatBtn: !!document.getElementById('new-chat-btn'),
                    hasAddBtn: !!document.getElementById('add-workspace-btn') && !!document.getElementById('add-workspace-row'),
                    addRowLast: kids.length > 0 && kids[kids.length - 1].id === 'add-workspace-row'
                };
            })()`);
            assert.equal(facts.order[0], 'workspace:ws-default', '默认工作区分组应排第一: ' + JSON.stringify(facts.order));
            assert.equal(facts.wsOrder[1], v21WorkspaceB, '非默认工作区应按最近活动排序（B 最近）: ' + JSON.stringify(facts.wsOrder));
            assert.equal(facts.wsOrder[2], v21WorkspaceA, 'A 应排 B 之后');
            assert.equal(facts.defIsDefault, true, '默认组应带 data-default');
            assert.ok(facts.defBadge.includes('默认'), '默认组应有「默认」徽标');
            assert.equal(facts.defHasParts, true, '组头应有 toggle/name/count/new/more');
            assert.equal(facts.defRemove, false, '默认组菜单不应有移除项');
            assert.equal(facts.defNote, true, '默认组菜单应有「默认工作区不可移除」说明');
            assert.equal(facts.everyWsHasNew, true, '每个工作区分组应有 + 与 ⋯');
            assert.equal(facts.unassignedHas, true, '未选择工作区分组应包含无组对话');
            assert.equal(facts.legacyText, true, '旧对比记录分组应包含旧对比对话');
            assert.equal(facts.legacyBadge, true, '旧对比组应有只读徽标');
            assert.equal(facts.legacyNew, false, '旧对比组不应有 + 新对话');
            assert.equal(facts.hasNewChatBtn, false, '不应再有全局 #new-chat-btn');
            assert.equal(facts.hasAddBtn, true, '应有添加工作区按钮/行');
            assert.equal(facts.addRowLast, true, '添加工作区行应在列表最后');
            const iu = facts.order.indexOf('unassigned:');
            const il = facts.order.indexOf('legacy-comparison:');
            assert.ok(iu > 0 && il > iu, '未选择工作区/旧对比应在工作区分组之后且旧对比置底: ' + JSON.stringify(facts.order));
            await exec('saveChats().then(() => true)');
        });

        await runCheck('v21:sidebar-collapse-persist', async () => {
            const before = await exec(`(() => {
                switchChat('v21-g-default');
                const sec = document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}]');
                sec.querySelector('.workspace-group-toggle').click();
                return { aria: sec.querySelector('.workspace-group-toggle').getAttribute('aria-expanded'), hidden: sec.querySelector('.workspace-group-chats').hidden,
                    stored: JSON.parse(localStorage.getItem('agent-ui.collapsed-workspaces') || '[]') };
            })()`);
            assert.equal(before.aria, 'false', '折叠后 aria-expanded 应为 false');
            assert.equal(before.hidden, true, '折叠后 body 应 hidden');
            assert.ok(before.stored.includes(v21WorkspaceA), '折叠状态应写入 localStorage');
            await reloadRenderer();
            await exec(`switchChat('v21-g-default')`);
            const afterReload = await exec(`(() => { const sec = document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}]'); return { aria: sec && sec.querySelector('.workspace-group-toggle').getAttribute('aria-expanded'), hidden: sec && sec.querySelector('.workspace-group-chats').hidden, has: state.collapsedWorkspaces && state.collapsedWorkspaces.has(${JSON.stringify(v21WorkspaceA)}) }; })()`);
            assert.equal(afterReload.aria, 'false', 'reload 后折叠状态应保留（aria）');
            assert.equal(afterReload.hidden, true, 'reload 后折叠状态应保留（hidden）');
            assert.equal(afterReload.has, true, 'reload 后 state.collapsedWorkspaces 应含该组');
            await exec(`switchChat('v21-g-a')`);
            const expanded = await exec(`(() => { const sec = document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}]'); return { aria: sec.querySelector('.workspace-group-toggle').getAttribute('aria-expanded'), hidden: sec.querySelector('.workspace-group-chats').hidden, has: state.collapsedWorkspaces.has(${JSON.stringify(v21WorkspaceA)}) }; })()`);
            assert.equal(expanded.aria, 'true', '切换到该组对话应自动展开');
            assert.equal(expanded.hidden, false);
            assert.equal(expanded.has, false);
            // 导出模式临时全展开、退出恢复
            await exec(`switchChat('v21-g-default')`);
            await exec(`document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}] .workspace-group-toggle').click()`);
            const exp = await exec(`(() => { enterExportMode(); const collapsedAny = [...document.querySelectorAll('.workspace-group-chats')].some(el => el.hidden); const sec = document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}]'); const aria = sec.querySelector('.workspace-group-toggle').getAttribute('aria-expanded'); exitExportMode(); return { collapsedAny, aria, restored: state.collapsedWorkspaces.has(${JSON.stringify(v21WorkspaceA)}) }; })()`);
            assert.equal(exp.collapsedAny, false, '导出模式应临时展开全部分组');
            assert.equal(exp.aria, 'true', '导出模式组 aria 应 expanded');
            assert.equal(exp.restored, true, '退出导出模式应恢复折叠');
        });

        await runCheck('v21:group-new-chat-and-reuse', async () => {
            await exec(`switchChat('v21-g-default')`);
            const facts = await exec(`(() => {
                const before = state.chats.length;
                document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}] .workspace-group-new').click();
                const first = state.chats.find(c => c.id === state.currentChatId);
                const after1 = state.chats.length;
                document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}] .workspace-group-new').click();
                const second = state.chats.find(c => c.id === state.currentChatId);
                return { before, after1, after2: state.chats.length, firstId: first && first.id, firstWs: first && first.workspaceId,
                    same: !!(first && second && first.id === second.id), collapsed: state.collapsedWorkspaces && state.collapsedWorkspaces.has(${JSON.stringify(v21WorkspaceA)}),
                    activeInGroup: !!document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21WorkspaceA)}] .chat-item.active') };
            })()`);
            assert.equal(facts.after1, facts.before + 1, '组「+」应新建 1 个对话');
            assert.equal(facts.firstWs, v21WorkspaceA, '组内新对话 workspaceId 应为该组 id');
            assert.equal(facts.after2, facts.after1, '再次点 + 应复用空白对话，不新增');
            assert.equal(facts.same, true, '再次点 + 应切换到同一空白对话');
            assert.equal(facts.collapsed, false, '新建后该组应展开');
            assert.equal(facts.activeInGroup, true, '新对话应为该组 active 项');
        });

        await runCheck('v21:add-workspace-creates-chat', async () => {
            const before = await exec('({ chats: state.chats.length, workspaces: state.agentWorkspaces.length })');
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspace3Dir] });
            try {
                await exec(`document.getElementById('add-workspace-btn').click()`);
                await waitUntil(`state.agentWorkspaces.length === ${before.workspaces + 1} && state.chats.length === ${before.chats + 1}`, 10000);
                const facts = await exec(`(() => { const cur = state.chats.find(c => c.id === state.currentChatId); const ws = state.agentWorkspaces[state.agentWorkspaces.length - 1]; return { chatWs: cur && cur.workspaceId, wsId: ws && ws.id, domGroup: !!(cur && document.querySelector('.workspace-group[data-workspace-id="' + cur.workspaceId + '"]')) }; })()`);
                assert.ok(facts.wsId && facts.wsId !== 'ws-default', '应新增工作区: ' + JSON.stringify(facts));
                assert.equal(facts.chatWs, facts.wsId, '添加工作区后应新建并打开绑定该工作区的对话');
                assert.equal(facts.domGroup, true, '新工作区分组应出现');
                v21Workspace3 = facts.wsId;
                // 取消对话框：无变化
                const snap = await exec('({ chats: state.chats.length, workspaces: state.agentWorkspaces.length })');
                dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
                const res = await exec('Agent.createChatInNewWorkspace()');
                assert.equal(res && res.canceled, true, '取消应返回 canceled');
                const after = await exec('({ chats: state.chats.length, workspaces: state.agentWorkspaces.length })');
                assert.deepEqual(after, snap, '取消对话框无任何变化');
            } finally {
                dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspaceDir] });
            }
        });

        await runCheck('v21:rename-and-remove-workspace', async () => {
            assert.ok(v21Workspace3, '前置：缺少 v21Workspace3');
            const renamed = await exec(`Agent.renameWorkspace(${JSON.stringify(v21Workspace3)}, '改名工作区')`);
            assert.equal(renamed && renamed.ok, true, '重命名应成功: ' + JSON.stringify(renamed));
            const domName = await exec(`(() => { const s = document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21Workspace3)}] .workspace-group-name'); return s ? s.textContent : null; })()`);
            assert.equal(domName, '改名工作区', '重命名后组名应更新');
            const invalid = await exec(`Agent.renameWorkspace(${JSON.stringify(v21Workspace3)}, '   ')`);
            assert.equal(invalid && invalid.ok, false, '空名应拒绝');
            assert.equal(invalid && invalid.code, 'invalid_name', '空名校验错误码应为 invalid_name');
            const chatId = await exec('state.currentChatId');
            const permissionState = require('../../src/js/main/agent/permissionState');
            permissionState.grantFullAuto(chatId, { workspaceId: v21Workspace3 });
            const removed = await exec(`(async () => { Agent.openRemoveWorkspaceConfirm(${JSON.stringify(v21Workspace3)}); return await Agent.confirmRemoveWorkspace(); })()`);
            assert.equal(removed && removed.ok, true, '移除工作区应成功: ' + JSON.stringify(removed));
            assert.ok(Array.isArray(removed.movedChatIds) && removed.movedChatIds.includes(chatId), 'movedChatIds 应包含被迁移对话');
            const facts = await exec(`(() => { const c = state.chats.find(x => x.id === ${JSON.stringify(chatId)}); return { groupGone: !document.querySelector('.workspace-group[data-workspace-id=${JSON.stringify(v21Workspace3)}]'), wsGone: !state.agentWorkspaces.some(w => w.id === ${JSON.stringify(v21Workspace3)}), chatWs: c ? (c.workspaceId === undefined ? null : c.workspaceId) : 'missing', unassigned: !!(c && document.querySelector('.workspace-group[data-kind="unassigned"] .chat-item[data-chat-id="' + c.id + '"]')) }; })()`);
            assert.equal(facts.groupGone, true, '移除后分组应消失');
            assert.equal(facts.wsGone, true, '移除后 state.agentWorkspaces 不应含该 id');
            assert.equal(facts.chatWs, null, '被移除工作区的对话应清除 workspaceId（归未选择工作区）');
            assert.equal(facts.unassigned, true, '对话应出现在未选择工作区分组');
            assert.equal(fs.existsSync(workspace3Dir), true, '移除不删磁盘目录');
            assert.equal(permissionState.getPermissionMode(chatId), 'standard', '移除工作区后权限档应重置 standard');
        });

        await runCheck('v21:ctrl-n', async () => {
            const facts = await exec(`(() => {
                state.chats = [
                    { id: 'cn-a', title: 'A', model: 'only-p1|only-model', workspaceId: ${JSON.stringify(v21WorkspaceA)}, messages: [{ role: 'user', content: { content: 'x' } }] },
                    { id: 'cn-legacy', title: '旧对比', model: 'only-p1|only-model', legacyComparison: true, messages: [] },
                    { id: 'cn-un', title: '无组', model: 'only-p1|only-model', messages: [{ role: 'user', content: { content: 'x' } }] }
                ];
                state.currentChatId = 'cn-a'; renderChatList();
                const before = state.chats.length;
                const ev = new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true });
                document.dispatchEvent(ev);
                const cur = state.chats.find(c => c.id === state.currentChatId);
                const r1 = { defaultPrevented: ev.defaultPrevented, count: state.chats.length, ws: cur && cur.workspaceId };
                switchChat('cn-legacy');
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }));
                const cur2 = state.chats.find(c => c.id === state.currentChatId);
                const r2 = { ws: cur2 && cur2.workspaceId };
                switchChat('cn-un');
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }));
                const cur3 = state.chats.find(c => c.id === state.currentChatId);
                const r3 = { ws: cur3 && cur3.workspaceId };
                state.isStreaming = true;
                const countBeforeBusy = state.chats.length;
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true, cancelable: true }));
                const r4 = { count: state.chats.length, before: countBeforeBusy };
                state.isStreaming = false;
                return { before, r1, r2, r3, r4 };
            })()`);
            assert.equal(facts.r1.defaultPrevented, true, 'Ctrl+N 应 preventDefault');
            assert.equal(facts.r1.count, facts.before + 1, 'Ctrl+N 应在当前对话工作区新建对话');
            assert.equal(facts.r1.ws, v21WorkspaceA, 'Ctrl+N 新对话应绑定当前工作区');
            assert.equal(facts.r2.ws, 'ws-default', '旧对比只读时 Ctrl+N 应落在默认工作区');
            assert.equal(facts.r3.ws, 'ws-default', '未选择工作区对话时 Ctrl+N 应落在默认工作区');
            assert.equal(facts.r4.count, facts.r4.before, '运行中 Ctrl+N 不应响应');
        });

        await runCheck('v21:direct-flag-ignored', async () => {
            const before = runFiles().length;
            const requestId = 'req-v21-direct-flag';
            await sendPayload({
                requestId, chatId: 'chat-v21-direct-flag', providerId: 'only-p1', modelName: 'only-model',
                systemPrompt: 'direct flag ignored', messages: [{ role: 'user', content: SCENARIO_TAG('direct-flag-ignored') + ' 直答标志已退场' }],
                enableThinking: false, mcpServerIds: [], direct: true, mode: 'agent', workspaceId,
                agent: { maxSteps: 4 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            });
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'direct:true 应仍走 Agent 并完成');
            assert.equal(terminal.data.finalText, 'DIRECT-FLAG-IGNORED-DONE', 'direct:true 最终回答不符');
            assert.ok(terminal.data.agentRunId, 'direct:true 应仍写 run');
            assert.equal(terminal.data.direct, undefined, 'direct:true 不应再有直答身份');
            const bodies = bodiesByScenario.get('direct-flag-ignored') || [];
            assert.equal(bodies.length, 1, 'direct:true 应 1 次 Agent 请求');
            assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0, 'direct:true 仍按 Agent 带 tools');
            await delay(120);
            assert.equal(runFiles().length, before + 1, 'direct:true 应新增 1 个 run 文件');
        });

        await runCheck('v21:continuation-workspace-changed', async () => {
            const runsDir = path.join(userData, 'agent-runs');
            const oldRunId = 'run-v21-cw01';
            const contChatId = 'v21-cont-chat';
            const header = {
                type: 'run-header', v: 1, runId: oldRunId, chatId: contChatId, requestId: 'req-v21-cw-old',
                providerId: 'only-p1', modelName: 'only-model',
                workspace: { id: workspaceId, name: 'workspace', path: workspaceDir },
                startedAt: Date.now() - 60000, maxSteps: 20, mode: 'agent'
            };
            const records = [
                { type: 'step-start', step: 1 },
                { type: 'assistant', step: 1, content: '先读 README', toolCalls: [{ id: 'cw_read_1', name: 'read_file', args: '{"path":"README.md"}' }], finishReason: 'tool_calls' },
                { type: 'tool-call', step: 1, callId: 'cw_read_1', tool: 'read_file', source: 'builtin', title: '读取文件', purpose: '读取文件：README.md', permission: 'auto', status: 'pending', args: { path: 'README.md' } },
                { type: 'tool-start', step: 1, callId: 'cw_read_1', tool: 'read_file' },
                { type: 'step-end', step: 1, finishReason: 'tool_calls', toolCallCount: 1, durationMs: 5 },
                { type: 'run-end', status: 'interrupted', endedAt: Date.now() - 59000 }
            ];
            fs.writeFileSync(path.join(runsDir, oldRunId + '.jsonl'), [header, ...records].map(item => JSON.stringify(item)).join('\n') + '\n');
            let index; try { index = JSON.parse(fs.readFileSync(path.join(runsDir, 'index.json'), 'utf8')); } catch (_) { index = { version: 1, runs: {} }; }
            index.runs = index.runs || {};
            index.runs[oldRunId] = { chatId: contChatId, status: 'interrupted', startedAt: header.startedAt, updatedAt: header.startedAt, stepCount: 1, toolCallCount: 1, modelName: 'only-model' };
            fs.writeFileSync(path.join(runsDir, 'index.json'), JSON.stringify(index, null, 2));
            const requestId = 'req-v21-cw-continue';
            await sendPayload({
                requestId, chatId: contChatId, providerId: 'only-p1', modelName: 'only-model', systemPrompt: 'cont ws changed',
                messages: [{ role: 'user', content: SCENARIO_TAG('continuation-ws-changed') + ' 继续执行' }],
                enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId: v21WorkspaceB,
                continueFromRunId: oldRunId, agent: { maxSteps: 6 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            });
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '跨工作区续跑应完成');
            assert.equal(terminal.data.finalText, 'CONTINUATION-WS-DONE', '跨工作区续跑最终回答不符');
            const events = agentEventsOf(raw);
            const notices = events.filter(event => eventTypeOf(event) === 'agent-notice');
            assert.ok(notices.some(notice => payloadOf(notice).code === 'continuation_workspace_changed'), '应发出 continuation_workspace_changed 提示');
            assert.equal(notices.some(notice => payloadOf(notice).code === 'continuation_readonly_rerun'), false, '跨工作区不应重跑只读工具');
            assert.equal(events.some(event => eventTypeOf(event) === 'agent-tool-start' && payloadOf(event).callId === 'cw_read_1'), false, '不得重跑旧只读工具 cw_read_1');
            const bodies = bodiesByScenario.get('continuation-ws-changed') || [];
            assert.equal(bodies.length, 1, '跨工作区续跑应 1 次模型请求');
            const toolMsg = (bodies[0].messages || []).find(message => message.role === 'tool' && message.tool_call_id === 'cw_read_1');
            assert.ok(toolMsg, '续跑 transcript 应回填未完成调用');
            assert.ok(/interrupted_result_unknown|not_executed|未执行|结果未知/.test(contentText(toolMsg.content)), '未完成调用应以未执行/结果未知回填: ' + contentText(toolMsg.content).slice(0, 200));
            const contRecords = readRunRecords(terminal.data.agentRunId);
            assert.equal(contRecords[0].continuationOf, oldRunId, '新 run header 应带 continuationOf');
        });

        // ------------------------------------------------------------------
        // 12c) v2.1.1 独立验收：MCP CRUD/原生确认/探活/按对话选择器（真实 preload+IPC+隐藏窗口）
        // ------------------------------------------------------------------
        await runCheck('v211:mcp-crud-confirm-probe-selector', async () => {
            const originalShowMessageBox = dialog.showMessageBox;
            const confirmCalls = [];
            let confirmResponse = 1;
            dialog.showMessageBox = async (...args) => { confirmCalls.push(args); return { response: confirmResponse }; };
            try {
                const scriptArgs = JSON.stringify([fakeMcpV211Script, 'A']);
                // 1) 保存取消：原生确认默认取消、不落盘、不展示伪造行
                const cancelled = await exec(`window.api.saveMcpServer({ name: 'E2E MCP', serverName: 'e2e_a', command: 'node', args: ${scriptArgs}, cwd: ${JSON.stringify(workspaceDir)}, enabled: true, unknownField: 'evil' })`);
                assert.equal(cancelled && cancelled.ok, false, '取消确认应返回 ok:false: ' + JSON.stringify(cancelled));
                assert.equal(cancelled.code, 'confirm_cancelled');
                assert.equal((store.get('settings').mcpServers || []).length, 0, '取消不应保存 MCP 服务器');
                assert.equal(confirmCalls.length, 1, '保存应弹 1 次原生确认');
                const opts = confirmCalls[0][1];
                assert.deepEqual(opts.buttons, ['确认', '取消']);
                assert.equal(opts.defaultId, 1, '默认焦点应为取消');
                assert.equal(opts.cancelId, 1);
                assert.ok(opts.detail.includes(JSON.stringify('node')), '确认框应展示完整 command');
                assert.ok(opts.detail.includes(JSON.stringify(fakeMcpV211Script)), '确认框应展示完整 args');
                assert.ok(opts.detail.includes(workspaceDir), '确认框应展示 cwd');
                assert.ok(opts.detail.includes('本地命令将以你的用户权限运行，不经沙箱'));

                // 2) 保存确认：落盘白名单字段、未知字段丢弃
                confirmResponse = 0;
                const saved = await exec(`window.api.saveMcpServer({ name: 'E2E MCP', serverName: 'e2e_a', command: 'node', args: ${scriptArgs}, cwd: ${JSON.stringify(workspaceDir)}, enabled: true, unknownField: 'evil' })`);
                assert.ok(saved && saved.ok === true, '确认后保存应成功: ' + JSON.stringify(saved));
                const serverId = saved.server.id;
                assert.ok(serverId && serverId.startsWith('mcp-'), '保存应生成 mcp- 前缀 id: ' + serverId);
                assert.equal(saved.server.serverName, 'e2e_a');
                assert.deepEqual(saved.server.args, [fakeMcpV211Script, 'A']);
                assert.equal(saved.server.cwd, workspaceDir);
                assert.equal(saved.server.unknownField, undefined);
                assert.equal(saved.server.env, undefined);
                const storedList = store.get('settings').mcpServers || [];
                assert.equal(storedList.length, 1);
                assert.equal(storedList[0].unknownField, undefined);
                assert.deepEqual(storedList[0].env, {});
                assert.deepEqual(storedList[0].headers, {});

                // 3) 探活（V211-B1）：草稿与已存 id 均需确认；取消不得 spawn/不落盘
                confirmCalls.length = 0;
                confirmResponse = 1;
                const draftCancel = await exec(`window.api.probeMcpServer({ name: 'Draft', serverName: 'draft_ns', command: 'node', args: ${JSON.stringify([fakeMcpV211Script, 'D'])} })`);
                assert.equal(draftCancel && draftCancel.code, 'confirm_cancelled', '草稿探活取消应返回 confirm_cancelled: ' + JSON.stringify(draftCancel));
                assert.equal(confirmCalls.length, 1, '草稿探活应弹原生确认');
                assert.ok(confirmCalls[0][1].message.includes('测试连接'));
                assert.ok(confirmCalls[0][1].detail.includes(JSON.stringify('node')));
                const savedCancel = await exec(`window.api.probeMcpServer({ id: ${JSON.stringify(serverId)} })`);
                assert.equal(savedCancel && savedCancel.code, 'confirm_cancelled', '已存 id 探活取消应返回 confirm_cancelled');
                assert.equal((store.get('settings').mcpServers || []).length, 1, '草稿探活不得落盘');
                const listedAfterCancel = await exec('window.api.listMcpServers()');
                assert.equal(listedAfterCancel[0].status, 'unverified', '取消探活不应改变服务器状态');

                // 4) 探活确认：草稿真实 spawn 且不落盘；已存 id 更新状态
                confirmResponse = 0;
                const draftProbe = await exec(`window.api.probeMcpServer({ name: 'Draft', serverName: 'draft_ns', command: 'node', args: ${JSON.stringify([fakeMcpV211Script, 'D'])} })`);
                assert.ok(draftProbe && draftProbe.ok === true, '草稿探活应成功: ' + JSON.stringify(draftProbe));
                assert.equal(draftProbe.toolCount, 2);
                assert.deepEqual(draftProbe.tools.map(t => t.name).sort(), ['echo', 'search']);
                assert.equal((store.get('settings').mcpServers || []).length, 1, '草稿探活不得写入配置');
                const savedProbe = await exec(`window.api.probeMcpServer({ id: ${JSON.stringify(serverId)} })`);
                assert.ok(savedProbe && savedProbe.ok === true, '已存服务器探活应成功: ' + JSON.stringify(savedProbe));
                const listed = await exec('window.api.listMcpServers()');
                assert.equal(listed.length, 1);
                assert.equal(listed[0].status, 'available');
                assert.equal(listed[0].toolCount, 2);

                // 5) 设置页 MCP 列表渲染 + 已保存服务器「测试连接」结果保留（UI 走查 M-02 回归）
                await exec('(async () => { await initMCPSettings(); return true; })()');
                const uiFacts = await exec(`(() => {
                    const items = [...document.querySelectorAll('#mcp-servers-container .mcp-server-item')];
                    const item = items[0];
                    return {
                        count: items.length,
                        name: item && item.querySelector('.mcp-server-name') ? item.querySelector('.mcp-server-name').textContent : '',
                        serverName: item && item.querySelector('.mcp-server-serverName') ? item.querySelector('.mcp-server-serverName').textContent : '',
                        status: item && item.querySelector('.mcp-server-status') ? item.querySelector('.mcp-server-status').textContent : '',
                        command: item && item.querySelector('.mcp-server-command') ? item.querySelector('.mcp-server-command').textContent : ''
                    };
                })()`);
                assert.equal(uiFacts.count, 1, '设置页应显示 1 个 MCP 服务器');
                assert.equal(uiFacts.name, 'E2E MCP');
                assert.equal(uiFacts.serverName, 'e2e_a');
                assert.ok(uiFacts.status.includes('可用'), '状态应显示可用: ' + uiFacts.status);
                assert.ok(uiFacts.command.includes('node') && uiFacts.command.includes(fakeMcpV211Script), '命令摘要应含 command+args: ' + uiFacts.command);
                const a11yFacts = await exec(`(() => {
                    const fields = ['mcp-server-form-name', 'mcp-server-form-serverName', 'mcp-server-form-command', 'mcp-server-form-args', 'mcp-server-form-cwd'];
                    const result = document.getElementById('mcp-server-form-result');
                    return {
                        labels: fields.every(id => !!document.querySelector('label[for="' + id + '"]')),
                        liveRole: result && result.getAttribute('role'),
                        liveAria: result && result.getAttribute('aria-live')
                    };
                })()`);
                assert.equal(a11yFacts.labels, true, 'MCP 表单 label 应通过 for 关联输入框（UI 走查 M-06）');
                assert.equal(a11yFacts.liveRole, 'status', '表单结果区应为 status 实时区域（M-06）');
                assert.equal(a11yFacts.liveAria, 'polite', '表单结果区应 aria-live=polite（M-06）');
                await exec(`(() => { const item = document.querySelector('#mcp-servers-container .mcp-server-item'); item.querySelector('.mcp-server-test').click(); return true; })()`);
                await waitUntil(`(() => { const el = document.querySelector('#mcp-servers-container .mcp-server-item .mcp-server-result'); return !!(el && el.textContent && el.textContent.includes('连接成功')); })()`, 10000);

                // 6) 按对话选择器：仅已启用、默认不全选、勾选写 chat.mcpServerIds + 持久化、未知 id 过滤、旧对比隐藏
                const chatId = 'v211-mcp-selector-chat';
                const chatSetup = await exec(`(async () => {
                    state.chats.push({ id: ${JSON.stringify(chatId)}, title: 'MCP 选择器', model: 'only-p1|only-model', workspaceId: ${JSON.stringify(workspaceId)}, messages: [] });
                    switchChat(${JSON.stringify(chatId)});
                    await refreshMcpSelectorServers();
                    syncMcpSelector();
                    const control = document.getElementById('agent-mcp-control');
                    const inputs = [...document.querySelectorAll('#agent-mcp-list .agent-mcp-option-input')];
                    const count = document.getElementById('agent-mcp-count');
                    return { hidden: control.hidden, options: inputs.map(i => i.dataset.serverId), checked: inputs.map(i => i.checked), countHidden: count.hidden, countText: count.textContent };
                })()`);
                assert.equal(chatSetup.hidden, false, '普通对话应显示 MCP 选择器');
                assert.deepEqual(chatSetup.options, [serverId], '选择器应只列出已启用服务器');
                assert.deepEqual(chatSetup.checked, [false], '新对话不应默认全选');
                assert.equal(chatSetup.countHidden, true, '未选择时计数应隐藏');
                const escFacts = await exec(`(() => {
                    document.getElementById('agent-mcp-btn').click();
                    const menu = document.getElementById('agent-mcp-menu');
                    const opened = !menu.hidden;
                    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                    return { opened, closed: menu.hidden, expanded: document.getElementById('agent-mcp-btn').getAttribute('aria-expanded') };
                })()`);
                assert.equal(escFacts.opened, true, '点击 MCP 按钮应打开菜单');
                assert.equal(escFacts.closed, true, 'Esc 应关闭按对话 MCP 菜单（UI 走查 M-05）');
                assert.equal(escFacts.expanded, 'false', 'Esc 关闭后 aria-expanded 应为 false');
                const selectFacts = await exec(`(async () => {
                    const input = document.querySelector('#agent-mcp-list .agent-mcp-option-input');
                    input.click();
                    const chat = state.chats.find(c => c.id === ${JSON.stringify(chatId)});
                    await new Promise(resolve => setTimeout(resolve, 150));
                    const count = document.getElementById('agent-mcp-count');
                    return { ids: chat.mcpServerIds, countHidden: count.hidden, countText: count.textContent, aria: document.getElementById('agent-mcp-btn').getAttribute('aria-label') };
                })()`);
                assert.deepEqual(selectFacts.ids, [serverId], '勾选应写入 chat.mcpServerIds');
                assert.equal(selectFacts.countHidden, false);
                assert.equal(selectFacts.countText, '1');
                assert.ok(selectFacts.aria.includes('已选 1'), '按钮 aria-label 应含已选数量: ' + selectFacts.aria);
                const persistedDeadline = Date.now() + 3000;
                let persisted = false;
                while (Date.now() < persistedDeadline && !persisted) {
                    const chat = (store.get('chats') || []).find(c => c.id === chatId);
                    persisted = !!(chat && Array.isArray(chat.mcpServerIds) && chat.mcpServerIds.includes(serverId));
                    if (!persisted) await delay(60);
                }
                assert.equal(persisted, true, '选择应持久化到 store chats');
                const filtered = await exec(`(() => {
                    const chat = state.chats.find(c => c.id === ${JSON.stringify(chatId)});
                    chat.mcpServerIds = [${JSON.stringify(serverId)}, 'ghost-mcp'];
                    syncMcpSelector();
                    return chat.mcpServerIds;
                })()`);
                assert.deepEqual(filtered, [serverId], '未知/失效 id 应被过滤');
                const legacyFacts = await exec(`(() => {
                    state.chats.push({ id: 'v211-legacy-cmp-chat', title: '旧对比', model: 'only-p1|only-model', legacyComparison: true, messages: [] });
                    switchChat('v211-legacy-cmp-chat');
                    const hidden = document.getElementById('agent-mcp-control').hidden;
                    switchChat(${JSON.stringify(chatId)});
                    return { hidden };
                })()`);
                assert.equal(legacyFacts.hidden, true, '旧对比只读会话应隐藏 MCP 选择器');

                // 7) 禁用清引用 + 选择器空态；启用取消/确认；删除清引用
                const disabled = await exec(`window.api.setMcpServerEnabled({ id: ${JSON.stringify(serverId)}, enabled: false })`);
                assert.ok(disabled && disabled.ok === true, '禁用应成功');
                const afterDisable = await exec(`(async () => {
                    await refreshMcpSelectorServers();
                    syncMcpSelector();
                    const chat = state.chats.find(c => c.id === ${JSON.stringify(chatId)});
                    return { ids: chat.mcpServerIds || [], options: document.querySelectorAll('#agent-mcp-list .agent-mcp-option-input').length, emptyHidden: document.getElementById('agent-mcp-empty').hidden };
                })()`);
                assert.deepEqual(afterDisable.ids, [], '禁用后选择器应清掉该服务器选择');
                assert.equal(afterDisable.options, 0);
                assert.equal(afterDisable.emptyHidden, false, '无可用服务器时应显示空态提示');
                confirmResponse = 1;
                const enableDenied = await exec(`window.api.setMcpServerEnabled({ id: ${JSON.stringify(serverId)}, enabled: true })`);
                assert.equal(enableDenied && enableDenied.code, 'confirm_cancelled', '启用取消应返回 confirm_cancelled');
                confirmResponse = 0;
                const enableOk = await exec(`window.api.setMcpServerEnabled({ id: ${JSON.stringify(serverId)}, enabled: true })`);
                assert.ok(enableOk && enableOk.ok === true, '启用确认后应成功');
                await exec(`(() => {
                    const chat = state.chats.find(c => c.id === ${JSON.stringify(chatId)});
                    chat.mcpServerIds = [${JSON.stringify(serverId)}];
                    syncMcpSelector();
                    return true;
                })()`);
                const deleted = await exec(`window.api.deleteMcpServer({ id: ${JSON.stringify(serverId)} })`);
                assert.ok(deleted && deleted.ok === true, '删除应成功');
                assert.equal((store.get('settings').mcpServers || []).length, 0);
                const chatAfterDelete = (store.get('chats') || []).find(c => c.id === chatId);
                assert.deepEqual((chatAfterDelete && chatAfterDelete.mcpServerIds) || [], [], '删除后应清理对话引用');
                await exec(`(async () => {
                    state.chats = state.chats.filter(c => c.id !== ${JSON.stringify(chatId)} && c.id !== 'v211-legacy-cmp-chat');
                    switchChat(state.chats[0].id);
                    await refreshMcpSelectorServers();
                    syncMcpSelector();
                    await saveChats();
                    return true;
                })()`);
            } finally {
                dialog.showMessageBox = originalShowMessageBox;
            }
        });

        // ------------------------------------------------------------------
        // 12d) v2.1.1 独立验收：MCP 进入真实 Agent 循环（同名工具/失败隔离/审批恒 ask）
        // ------------------------------------------------------------------
        await runCheck('v211:mcp-loop-same-name-isolation-approval', async () => {
            const previousServers = JSON.parse(JSON.stringify(store.get('settings').mcpServers || []));
            const previousProviders = JSON.parse(JSON.stringify(store.get('settings').providers || []));
            const settings = JSON.parse(JSON.stringify(store.get('settings')));
            settings.mcpServers = [
                { id: 'v211-srv-a', name: 'E2E A', serverName: 'e2e_a', command: 'node', args: [fakeMcpV211Script, 'A'], enabled: true },
                { id: 'v211-srv-b', name: 'E2E B', serverName: 'e2e_b', command: 'node', args: [fakeMcpV211Script, 'B'], enabled: true },
                { id: 'v211-srv-bad', name: 'E2E Bad', serverName: 'e2e_bad', command: 'definitely-missing-mcp-cmd-v211', args: [], enabled: true }
            ];
            // v2.3 M1: main-process model metadata is authoritative; this scenario
            // sends a 5000-char MCP tool call and expects it to stay in history,
            // so the seeded model metadata must carry the same 32k window that
            // the request hints below.
            for (const provider of (settings.providers || [])) {
                if (provider && provider.id === 'only-p1') {
                    provider.allModels = JSON.stringify([{ id: 'only-model', context_length: 32768 }]);
                }
            }
            store.set('settings', settings);
            const chatId = 'v211-mcp-run-chat';
            const requestId = 'req-v211-mcp-run';
            try {
                await exec(`(() => {
                    state.chats.push({ id: ${JSON.stringify(chatId)}, title: 'MCP 运行', model: 'only-p1|only-model', workspaceId: ${JSON.stringify(workspaceId)}, mcpServerIds: ['v211-srv-a', 'v211-srv-b', 'v211-srv-bad'], messages: [] });
                    switchChat(${JSON.stringify(chatId)});
                    return true;
                })()`);
                await sendPayload({
                    requestId, chatId, providerId: 'only-p1', modelName: 'only-model',
                    systemPrompt: 'v211 mcp loop',
                    messages: [{ role: 'user', content: SCENARIO_TAG('mcp-v211-ask') + ' 调用同名 MCP 工具' }],
                    enableThinking: false, mcpServerIds: ['v211-srv-a', 'v211-srv-b', 'v211-srv-bad'], mode: 'agent', workspaceId,
                    agent: { maxSteps: 6 }, modelCapabilities: { tools: true }, contextWindowTokens: 32768, agentRunRefs: []
                });
                const approval = await waitApprovalEvent(requestId, 20000);
                const approvalPayload = payloadOf(approval);
                assert.equal(approvalPayload.tool, 'mcp__e2e_a__search', '审批工具应为 e2e_a 的 search');
                assert.equal(approvalPayload.source, 'mcp');
                assert.equal(approvalPayload.risk, 'mcp');
                assert.equal(approvalPayload.target && approvalPayload.target.serverName, 'e2e_a');
                assert.equal(approvalPayload.args && approvalPayload.args._truncated, true, '审批 displayArgs 应限长截断（V211-S1）');
                await waitApprovalModalVisible();
                await clickApprovalAllow();
                const raw = await waitTerminal(requestId, 25000);
                const terminal = terminalOf(raw);
                assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'MCP 工具允许一次后应完成: ' + JSON.stringify(terminal && terminal.data));
                assert.equal(terminal.data.finalText, 'MCP-V211-DONE', 'MCP 循环最终回答不符');
                const bodies = bodiesByScenario.get('mcp-v211-ask') || [];
                assert.equal(bodies.length, 2, '应经历工具调用与最终回答两轮模型请求');
                const toolNames = (bodies[0].tools || []).map(t => t.function && t.function.name);
                assert.ok(toolNames.includes('mcp__e2e_a__search'), '应暴露 e2e_a 的 search: ' + JSON.stringify(toolNames));
                assert.ok(toolNames.includes('mcp__e2e_b__search'), '两台服务器同名 search 应都保留: ' + JSON.stringify(toolNames));
                assert.ok(toolNames.every(name => !String(name).startsWith('mcp__e2e_bad__')), '连接失败的服务器不应注册工具');
                const toolMessages = toolMessagesOf(bodies[1]);
                assert.ok(toolMessages.some(message => contentText(message.content).includes('FAKE:A:search:' + 'x'.repeat(100))), '工具结果应来自 e2e_a 真实 MCP 服务器: ' + JSON.stringify(toolMessages.map(m => contentText(m.content).slice(0, 120))));
                assert.ok(toolMessages.some(message => contentText(message.content).includes('x'.repeat(5000))), '真实工具调用应带完整参数（仅展示层截断）');
                const notices = agentEventsOf(raw).filter(event => eventTypeOf(event) === 'agent-notice').map(payloadOf);
                assert.ok(notices.some(notice => notice.code === 'mcp_server_unavailable' && notice.serverName === 'e2e_bad'), '应发出按服务器的 mcp_server_unavailable 提示: ' + JSON.stringify(notices));
                const records = readRunRecords(terminal.data.agentRunId);
                assert.ok(records.some(record => record.type === 'notice' && record.code === 'mcp_server_unavailable' && record.serverName === 'e2e_bad'), 'run 记录应含 per-server notice');
                assert.ok(records.some(record => record.type === 'tool-call' && record.tool === 'mcp__e2e_a__search' && record.permission === 'ask'), 'MCP 工具调用记录权限恒为 ask');
                const mcpCallRecord = records.find(record => record.type === 'tool-call' && record.tool === 'mcp__e2e_a__search');
                assert.equal(mcpCallRecord && mcpCallRecord.args && mcpCallRecord.args._truncated, true, 'run tool-call 记录的 MCP args 应限长截断（V211-S1）');
                assert.ok(JSON.stringify(mcpCallRecord.args).length <= 4600, 'run tool-call 记录 args 序列化长度应受限');
                assert.ok(records.some(record => record.type === 'approval-decision' && record.decision === 'allow_once'), '审批记录应为 allow_once');
            } finally {
                try {
                    const current = JSON.parse(JSON.stringify(store.get('settings')));
                    current.mcpServers = previousServers;
                    current.providers = previousProviders;
                    store.set('settings', current);
                } catch (_) { /* ignore */ }
                try {
                    await exec(`(async () => {
                        state.chats = state.chats.filter(c => c.id !== ${JSON.stringify(chatId)});
                        if (state.chats.length) switchChat(state.chats[0].id);
                        await saveChats();
                        return true;
                    })()`);
                } catch (_) { /* ignore */ }
            }
        });

        // ------------------------------------------------------------------
        // 12e) v2.1.1 独立验收：provider 契约（get/save/export）+ Agent 主链路错误脱敏
        // ------------------------------------------------------------------
        await runCheck('v211:provider-contract-export-and-error-redaction', async () => {
            const originalShowSaveDialog = dialog.showSaveDialog;
            const exportFile = path.join(baseDir, 'v211-providers-export.json');
            try {
                const visible = await exec('window.api.getSettings()');
                const visibleP1 = visible.providers.find(p => p.id === 'only-p1');
                assert.ok(visibleP1, '应存在 only-p1');
                assert.equal(visibleP1.apiKey, '__MASKED__', 'get-settings 应只回掩码');
                assert.equal(visibleP1.hasKey, true, 'get-settings 应返回 hasKey');
                assert.ok(!JSON.stringify(visible).includes('safe:v1:'), 'get-settings 不应返回密文');

                // save-settings 白名单：未知字段丢弃、protocol 保留、密钥不丢
                const injected = await exec(`(async () => {
                    const current = await window.api.getSettings();
                    const providers = current.providers.map(p => ({ ...p, protocol: 'openai-completions', injected: 'evil', hasKey: true }));
                    return window.api.saveSettings({ ...current, providers });
                })()`);
                assert.ok(injected === true || (injected && injected.ok === true), 'save-settings 应成功: ' + JSON.stringify(injected));
                const storedP1 = (store.get('settings').providers || []).find(p => p.id === 'only-p1');
                assert.equal(storedP1.protocol, 'openai-completions');
                assert.equal(storedP1.injected, undefined, '未知字段不应落盘');
                assert.equal(storedP1.hasKey, undefined, 'hasKey 不应落盘');
                assert.ok(storedP1.apiKey && storedP1.apiKey !== '__MASKED__' && storedP1.apiKey !== '', '保存后应保留密钥且不落盘 __MASKED__');

                // V211-B2：apiKeyEnv 拒绝；V211-A3：provider id 不可改
                const envForbidden = await exec(`(async () => {
                    const current = await window.api.getSettings();
                    const providers = current.providers.map(p => ({ ...p, apiKeyEnv: 'PATH' }));
                    return window.api.saveSettings({ ...current, providers });
                })()`);
                assert.equal(envForbidden && envForbidden.ok, false, 'apiKeyEnv 应被拒绝');
                assert.equal(envForbidden.code, 'api_key_env_forbidden');
                const renameRejected = await exec(`(async () => {
                    const current = await window.api.getSettings();
                    const providers = current.providers.map((p, index) => index === 0 ? { ...p, id: 'renamed-provider' } : p);
                    return window.api.saveSettings({ ...current, providers });
                })()`);
                assert.equal(renameRejected && renameRejected.ok, false, '改 provider id 应被拒绝');
                assert.equal(renameRejected.code, 'provider_id_immutable');

                // 导出默认不含明文 apiKey / __MASKED__ / hasKey
                dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportFile });
                const exported = await exec(`(async () => {
                    const current = await window.api.getSettings();
                    return window.api.exportProvidersToFile(current.providers);
                })()`);
                assert.ok(exported && exported.ok === true, '导出应成功: ' + JSON.stringify(exported));
                const text = fs.readFileSync(exportFile, 'utf8');
                assert.ok(!text.includes('"apiKey"'), '导出文件不应含 apiKey 字段: ' + text.slice(0, 200));
                assert.ok(!text.includes('__MASKED__'), '导出文件不应含 __MASKED__');
                assert.ok(!text.includes('hasKey'), '导出文件不应含 hasKey');
                const parsedExport = JSON.parse(text);
                assert.ok(Array.isArray(parsedExport) && parsedExport.length >= 2, '导出应包含服务商数组');
                assert.ok(parsedExport.every(p => !Object.prototype.hasOwnProperty.call(p, 'apiKey')));

                // V211-A4：Agent 主链路 provider 401 回显 key → stream-error 与 run JSONL 脱敏
                const seenBefore = seenAuthTokens.length;
                const requestId = 'req-v211-provider-error';
                await sendPayload({
                    requestId, chatId: 'v211-provider-error-chat', providerId: 'only-p1', modelName: 'only-model',
                    systemPrompt: 'provider error redaction',
                    messages: [{ role: 'user', content: SCENARIO_TAG('provider-error-echo') + ' 错误脱敏' }],
                    enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId,
                    agent: { maxSteps: 2 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
                });
                const raw = await waitTerminal(requestId, 20000);
                const terminal = terminalOf(raw);
                assert.ok(terminal && terminal.channel === 'stream-error', 'provider 401 应结束为 stream-error: ' + JSON.stringify(terminal && terminal.channel));
                const errorText = String((terminal.data && terminal.data.error) || '');
                const tokens = seenAuthTokens.slice(seenBefore).filter(Boolean);
                assert.ok(tokens.length >= 1, '回环夹具应收到 Authorization token');
                assert.ok(errorText.includes('[redacted]'), 'stream-error 应含 [redacted]: ' + errorText.slice(0, 200));
                assert.ok(!errorText.includes(tokens[0]), 'stream-error 不得包含明文 key');
                if (terminal.data && terminal.data.agentRunId) {
                    const records = readRunRecords(terminal.data.agentRunId);
                    assert.ok(!JSON.stringify(records).includes(tokens[0]), 'run JSONL 不得包含明文 key');
                }
                await exec('(async () => { state.settings = await window.api.getSettings(); return true; })()');
            } finally {
                dialog.showSaveDialog = originalShowSaveDialog;
            }
        });

        // ------------------------------------------------------------------
        // 13) 无泄漏：渲染器无脚本错误、主进程无残留流控制器
        // ------------------------------------------------------------------
        await runCheck('no-leaks', async () => {
            await delay(250);
            assert.deepEqual(consoleErrors, [], 'renderer console errors: ' + consoleErrors.join(' | '));
            const residual = (global.activeStreamControllers || []).length;
            assert.equal(residual, 0, '运行结束后仍残留 activeStreamControllers: ' + residual);
        });

        console.log(JSON.stringify({ phase: 'agent-only', passed: passed.length, checks: passed, failures }));
        const exitCode = failures.length ? 1 : 0;
        try { window?.destroy(); } catch (_) { /* ignore */ }
        try { server?.closeAllConnections?.(); server?.close(); } catch (_) { /* ignore */ }
        if (exitCode === 0) {
            try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
        } else {
            console.error('临时目录保留以便排查: ' + baseDir);
        }
        app.exit(exitCode);
    } catch (error) {
        console.error('[FAIL] agent-only setup:', error && error.stack || error);
        try { window?.destroy(); } catch (_) { /* ignore */ }
        try { server?.closeAllConnections?.(); server?.close(); } catch (_) { /* ignore */ }
        console.error('临时目录保留以便排查: ' + baseDir);
        app.exit(1);
    }
}

if (app) {
    app.whenReady().then(main).catch(error => {
        console.error(error && error.stack || error);
        app.exit(1);
    });
}
