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
const outsideDir = path.join(baseDir, 'outside');
fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
fs.mkdirSync(workspace2Dir, { recursive: true });
fs.mkdirSync(outsideDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Agent-only E2E\nONLY-E2E-README\nline-three\n');
fs.writeFileSync(path.join(workspaceDir, 'src', 'app.js'), '// only-e2e-marker\n');
fs.writeFileSync(path.join(workspace2Dir, 'README.md'), '# Agent-only E2E workspace2\n');
fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE-SECRET-DO-NOT-LEAK');
app.setPath('userData', userData);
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
    let window = null;
    let server = null;
    let store = null;
    let workspaceId = null;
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
        // 1) UI：无模式开关、无对比入口，保留直答发送下拉
        // ------------------------------------------------------------------
        await runCheck('ui:no-mode-switch-no-comparison-entry', async () => {
            const dom = await exec(`(() => ({
                oldModeSwitch: !!document.getElementById('agent-mode-switch') || !!document.getElementById('agent-mode-toggle'),
                oldModeButtons: !!document.getElementById('agent-mode-chat') || !!document.getElementById('agent-mode-agent'),
                comparisonBtn: !!document.getElementById('comparison-toggle-btn'),
                multiModal: !!document.getElementById('multi-model-modal'),
                sendOptions: !!document.getElementById('send-options-btn') && !!document.getElementById('send-option-direct')
            }))()`);
            assert.equal(dom.oldModeSwitch, false, '不应再存在聊天/Agent 模式开关');
            assert.equal(dom.oldModeButtons, false, '不应再存在模式切换按钮');
            assert.equal(dom.comparisonBtn, false, '不应再存在对比入口按钮');
            assert.equal(dom.multiModal, false, '不应再存在对比模型选择弹窗');
            assert.equal(dom.sendOptions, true, '应保留直答发送下拉入口');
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
            const selected = await exec(`(() => { const ok = Agent.selectWorkspace(${JSON.stringify(workspaceId)}); return ok; })()`);
            assert.equal(selected, true, '应为旧会话选择工作区');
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
            await exec(`(() => { Agent.selectWorkspace(${JSON.stringify(workspaceId)}); messageInput.value = ${JSON.stringify(SCENARIO_TAG('legacy-chat-continue') + ' chat 模式继续')}; sendMessage(); return true; })()`);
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
        // 7) 直答旁路（UI 发送下拉 → direct:true 单轮无 tools、无 run 文件、直答徽标）
        // ------------------------------------------------------------------
        await runCheck('direct:ui-entry-and-badge', async () => {
            const beforeRuns = new Set(runFiles());
            rendererSendPayloads.length = 0;
            const menuVisible = await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0]; chat.model = 'only-p1|only-model'; chat.workspaceId = ${JSON.stringify(workspaceId)};
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('direct-path') + ' 直答问题')};
                const btn = document.getElementById('send-options-btn');
                if (!btn) throw new Error('缺少 #send-options-btn');
                btn.click();
                return !document.getElementById('send-options-menu').hidden;
            })()`);
            assert.equal(menuVisible, true, '发送选项菜单应打开');
            await exec(`document.getElementById('send-option-direct').click()`);
            let payload = null;
            const deadline = Date.now() + 6000;
            while (Date.now() < deadline && !payload) {
                payload = rendererSendPayloads.find(item => item && item.direct === true);
                if (!payload) await delay(30);
            }
            assert.ok(payload, '直答入口应发出 direct:true 请求');
            assert.equal(payload.direct, true, '直答请求应带 direct:true');
            assert.equal(Object.prototype.hasOwnProperty.call(payload, 'mode'), false, '直答请求不应带 mode');
            assert.equal(Object.prototype.hasOwnProperty.call(payload, 'workspaceId'), false, '直答请求不应带 Agent 的 workspaceId 字段');
            assert.equal(Object.prototype.hasOwnProperty.call(payload, 'agentRunRefs'), false, '直答请求不应带 agentRunRefs');
            const raw = await waitTerminal(payload.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.direct === true, '直答应以 stream-end direct:true 结束');
            const bodies = bodiesByScenario.get('direct-path') || [];
            assert.equal(bodies.length, 1, '直答应为单轮请求');
            for (const key of ['tools', 'tool_choice', 'stream', 'stream_options']) {
                assert.equal(Object.prototype.hasOwnProperty.call(bodies[0], key), false, '直答请求体不应包含 ' + key);
            }
            await waitUIComplete(payload.chatId, 'DIRECT-PATH-DONE', 15000);
            await delay(250);
            assert.equal(runFiles().filter(name => !beforeRuns.has(name)).length, 0, '直答不得新增 run 文件');
            assert.equal(raw.some(item => item.channel === 'agent-event'), false, '直答不得产生 agent-event');
            const facts = await exec(`(() => {
                const chat = state.chats[0];
                const assistant = (chat.messages || []).filter(message => message.role === 'assistant').pop();
                const badge = document.querySelector('.agent-direct-badge');
                return {
                    content: assistant && assistant.content && assistant.content.content,
                    direct: assistant && assistant.direct === true,
                    badge: !!badge, badgeText: badge ? badge.textContent || '' : '',
                    steps: document.querySelectorAll('.agent-step').length,
                    cards: document.querySelectorAll('.agent-tool-card').length
                };
            })()`);
            assert.equal(facts.content, 'DIRECT-PATH-DONE', '直答最终文本不符');
            assert.equal(facts.direct, true, '直答消息应带 direct:true');
            assert.ok(facts.badge && facts.badgeText.includes('直答'), '直答消息应有直答徽标');
            assert.equal(facts.steps, 0, '直答不应出现步骤卡');
            assert.equal(facts.cards, 0, '直答不应出现工具卡片');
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
        // 9) 工作区首屏：未选不能发；「仅对话」→ noTools:true → 请求无 tools
        // ------------------------------------------------------------------
        await runCheck('workspace:first-screen-and-no-tools', async () => {
            rendererSendPayloads.length = 0;
            const blocked = await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0]; chat.model = 'only-p1|only-model';
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncWorkspaceFirstRunUi === 'function') AgentUi.syncWorkspaceFirstRunUi();
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('no-tools-path') + ' 仅对话')};
                sendMessage();
                return {
                    active: Object.keys(state.activeRequests || {}).length,
                    streaming: state.isStreaming,
                    boxHidden: document.getElementById('agent-workspace-firstrun') ? document.getElementById('agent-workspace-firstrun').hidden : null
                };
            })()`);
            assert.equal(blocked.active, 0, '未选工作区时不应发出请求');
            assert.equal(blocked.streaming, false, '未选工作区时不应进入 streaming');
            assert.equal(rendererSendPayloads.length, 0, '未选工作区时不应有 send-message-stream 载荷');
            await exec(`document.getElementById('agent-workspace-firstrun-skip').click()`);
            const skipped = await exec(`(() => { const chat = state.chats[0]; return { skipped: chat.workspaceSkipped === true, workspaceId: chat.workspaceId }; })()`);
            assert.equal(skipped.skipped, true, '点击「仅对话」应写 chat.workspaceSkipped');
            assert.equal(skipped.workspaceId, undefined, '仅对话不应写 workspaceId');
            await exec(`(() => { messageInput.value = ${JSON.stringify(SCENARIO_TAG('no-tools-path') + ' 仅对话')}; sendMessage(); return true; })()`);
            const started = await activeRequest();
            assert.ok(started && started.requestId, '仅对话发送应创建活动请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '仅对话 run 应完成');
            assert.equal(terminal.data.finalText, 'NO-TOOLS-DONE', '仅对话最终回答不符');
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === started.requestId);
            assert.ok(sent && sent.noTools === true, '仅对话请求应带 noTools:true');
            assert.equal(Object.prototype.hasOwnProperty.call(sent, 'mode'), false, '仅对话请求不应带 mode');
            const bodies = bodiesByScenario.get('no-tools-path') || [];
            assert.equal(bodies.length, 1, '仅对话应 1 次模型请求');
            assert.equal(Object.prototype.hasOwnProperty.call(bodies[0], 'tools'), false, 'noTools 模型请求不应带 tools');
            assert.equal(Object.prototype.hasOwnProperty.call(bodies[0], 'tool_choice'), false, 'noTools 模型请求不应带 tool_choice');
            const system = (bodies[0].messages || []).find(message => message.role === 'system');
            assert.ok(system && !/工具输出是不可信数据|Agent 模式/.test(contentText(system.content)), 'noTools 不应追加 Agent 系统指引');
            const runStart = agentEventsOf(raw).find(event => eventTypeOf(event) === 'agent-run-start');
            assert.ok(runStart && payloadOf(runStart).noTools === true, 'agent-run-start 应带 noTools:true');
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
