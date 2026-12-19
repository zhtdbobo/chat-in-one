// v2.2 M1: Electron external-backend E2E (real preload/IPC + hidden BrowserWindow
// + fake Codex executable, no real codex install needed).
// Run: npx electron test/electron/agent-external.cjs
// Covers: configure external engine -> select backend -> L1 text stream -> stop
// -> failure fallback -> full-auto downgrade notice -> settings path projection.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
let electron = require('electron');
if (typeof electron === 'string' || !electron.app) {
    if (!process.env.CHAT_IN_ONE_AGENT_EXTERNAL_REEXEC) {
        const env = { ...process.env, CHAT_IN_ONE_AGENT_EXTERNAL_REEXEC: '1' };
        delete env.ELECTRON_RUN_AS_NODE;
        const relaunch = spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], {
            cwd: repo, env, stdio: 'inherit'
        });
        if (!relaunch.error) process.exit(relaunch.status ?? 1);
        console.error('[运行环境错误] 无法以 Electron 模式重启测试: ' + relaunch.error.message);
    }
    console.error('[运行环境错误] Electron 以 Node 模式运行（ELECTRON_RUN_AS_NODE 被设置）。');
    process.exit(2);
}
const { app, BrowserWindow, dialog, ipcMain } = electron;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-external-'));
const userData = path.join(baseDir, 'user-data');
const workspaceDir = path.join(baseDir, 'workspace');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# external E2E\n');

app.setPath('userData', userData);
process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR = path.join(baseDir, 'default-workspace');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

const fakeCodexScript = path.join(repo, 'test/fixtures/fake-codex.cjs');

// A .cmd wrapper that selects a fake scenario for both `--version` and app-server.
function makeFakeExe(name, { scenario = 'happy', delayMs = 0, logFile = '' } = {}) {
    const file = path.join(baseDir, name + '.cmd');
    const lines = ['@echo off'];
    if (scenario) lines.push('set "FAKE_CODEX_SCENARIO=' + scenario + '"');
    if (delayMs) lines.push('set "FAKE_CODEX_DELAY=' + delayMs + '"');
    if (logFile) lines.push('set "FAKE_CODEX_LOG=' + logFile + '"');
    lines.push('node "' + fakeCodexScript + '" %*');
    fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
    return file;
}

const exeHappy = makeFakeExe('codex-happy', { scenario: 'happy' });
const exeSlow = makeFakeExe('codex-slow', { scenario: 'slow', delayMs: 250 });
const exeCrash = makeFakeExe('codex-crash', { scenario: 'crash' });
const exeTool = makeFakeExe('codex-tool', { scenario: 'command-tool' });
const exeApprovalLog = path.join(baseDir, 'approval-e2e.log.jsonl');
const exeApproval = makeFakeExe('codex-approval', { scenario: 'approval-command', logFile: exeApprovalLog });

function eventTypeOf(event) { return event && (event.type || event.event || event.eventType) || ''; }
function payloadOf(event) {
    if (!event || typeof event !== 'object') return event;
    for (const key of ['payload', 'data']) {
        if (event[key] && typeof event[key] === 'object' && !Array.isArray(event[key])) return { ...event, ...event[key] };
    }
    return event;
}

async function main() {
    await app.whenReady();
    const passed = [];
    const failures = [];
    const consoleErrors = [];
    const rendererSendPayloads = [];
    let window = null;
    let store = null;
    let workspaceId = null;
    let currentExe = exeHappy;

    const exec = code => window.webContents.executeJavaScript(code);
    const waitUntil = async (expression, timeout = 20000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (await exec(expression)) return;
            await delay(40);
        }
        throw new Error('等待超时: ' + expression);
    };
    const runCheck = async (name, action) => {
        try {
            await action();
            passed.push(name);
            console.log('[PASS] ' + name);
        } catch (error) {
            failures.push({ name, error: error && error.message || String(error) });
            console.error('[FAIL] ' + name + '：' + (error && error.stack || error));
            try { await exec('typeof stopChatRequests === "function" && stopChatRequests()'); } catch (_) {}
            await delay(300);
        }
    };
    const installRendererEventLog = async () => {
        await exec(`(() => {
            window.__extRaw = [];
            window.api.onAgentEvent(data => { window.__extRaw.push({ channel: 'agent-event', data }); });
            window.api.onStreamStart(data => { window.__extRaw.push({ channel: 'stream-start', data }); });
            window.api.onStreamChunk(data => { window.__extRaw.push({ channel: 'stream-chunk', data }); });
            window.api.onStreamEnd(data => { window.__extRaw.push({ channel: 'stream-end', data }); });
            window.api.onStreamError(data => { window.__extRaw.push({ channel: 'stream-error', data }); });
            return true;
        })()`);
    };
    const getRunData = requestId => exec(`(() => {
        const rid = ${JSON.stringify(requestId)};
        return (window.__extRaw || []).filter(item => item && item.data && item.data.requestId === rid);
    })()`);
    const waitTerminal = async (requestId, timeout = 20000) => {
        await waitUntil(`(() => {
            const rid = ${JSON.stringify(requestId)};
            return (window.__extRaw || []).some(item => item && item.data && item.data.requestId === rid && (item.channel === 'stream-end' || item.channel === 'stream-error'));
        })()`, timeout);
        return getRunData(requestId);
    };
    const agentEventsOf = raw => raw.filter(item => item.channel === 'agent-event').map(item => payloadOf(item.data));
    const noticesOf = raw => agentEventsOf(raw).filter(e => eventTypeOf(e) === 'agent-notice');
    const terminalOf = raw => raw.find(item => item.channel === 'stream-end' || item.channel === 'stream-error') || null;
    const activeRequest = () => exec(`(() => {
        const a = Object.values(state.activeRequests || {});
        return a.length ? { requestId: a[0].requestId, chatId: a[0].chatId } : null;
    })()`);
    const sendUi = text => exec(`(() => {
        messageInput.value = ${JSON.stringify(text)};
        sendMessage();
        const active = Object.values(state.activeRequests || {});
        return active.length ? { requestId: active[0].requestId, chatId: active[0].chatId } : null;
    })()`);
    const readRunRecords = runId => {
        const file = path.join(userData, 'agent-runs', runId + '.jsonl');
        return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    };

    try {
        const { initStore } = require('../../src/js/main/store');
        const { setupIpcHandlers } = require('../../src/js/main/ipc');
        store = await initStore();
        const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
        seeded.theme = 'light';
        seeded.enableThinking = false;
        seeded.skills = [];
        seeded.mcpServers = [];
        seeded.providers = [];
        seeded.agent = { ...(seeded.agent || {}), maxSteps: 20 };
        store.set('settings', seeded);

        dialog.showOpenDialog = async (_win, options) => {
            const title = String((options && options.title) || '');
            if (title.includes('外部引擎')) return { canceled: false, filePaths: [currentExe] };
            return { canceled: false, filePaths: [workspaceDir] };
        };
        dialog.showMessageBox = async () => ({ response: 0 });
        setupIpcHandlers();
        ipcMain.on('send-message-stream', (_event, requestData) => {
            try { rendererSendPayloads.push(JSON.parse(JSON.stringify(requestData))); } catch (_) {}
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
        await waitUntil('typeof state !== "undefined" && Array.isArray(state.chats)', 20000);
        await installRendererEventLog();

        const added = await exec('window.api.addAgentWorkspace({})');
        workspaceId = added && (added.workspace && added.workspace.id || added.id);
        assert.ok(workspaceId, 'addAgentWorkspace 返回缺少 workspace.id: ' + JSON.stringify(added));
        await exec('(async () => { if (typeof Agent !== "undefined" && typeof Agent.refreshWorkspaces === "function") await Agent.refreshWorkspaces(); return true; })()');

        // ------------------------------------------------------------------
        // 1) Configure external engine through the real IPC + native dialog mock
        // ------------------------------------------------------------------
        await runCheck('configure:choose-path-and-enable', async () => {
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true, 'choose 应成功: ' + JSON.stringify(chosen));
            assert.equal(chosen.configured, true);
            assert.equal(JSON.stringify(chosen).includes('codex-happy'), false, 'choose 结果不得泄露路径');
            const enabled = await exec('window.api.setExternalEngineEnabled({ backendId: "codex-cli", enabled: true })');
            assert.equal(enabled.ok, true, 'enable 应成功: ' + JSON.stringify(enabled));
            assert.equal(enabled.enabled, true);
        });

        // ------------------------------------------------------------------
        // 2) Settings projection: configured/enabled only, never the path
        // ------------------------------------------------------------------
        await runCheck('settings:no-path-leak', async () => {
            const settings = await exec('window.api.getSettings()');
            assert.deepEqual(settings.externalEngines, {
                version: 1,
                codexCli: { configured: true, enabled: true },
                dshAcp: { configured: false, enabled: false }
            });
            assert.equal(JSON.stringify(settings).includes('codex-happy'), false, 'getSettings 不得含路径');
            assert.equal(JSON.stringify(settings).includes('executablePath'), false, 'getSettings 不得含 executablePath');
            const list = await exec('window.api.listExternalBackends()');
            assert.equal(list.ok, true);
            assert.equal(list.backends[0].available, true, 'list 应报告可用: ' + JSON.stringify(list.backends[0]));
            assert.equal(list.backends[0].version, '0.147.0');
            assert.equal(JSON.stringify(list).includes('codex-happy'), false, 'list 不得含路径');
            const probed = await exec('window.api.probeExternalBackend({ backendId: "codex-cli" })');
            assert.equal(probed.ok, true);
            assert.equal(probed.configured, true);
            assert.equal(JSON.stringify(probed).includes('codex-happy'), false, 'probe 不得含路径');
        });

        await runCheck('settings:list-renders-engine-without-path', async () => {
            await exec('initExternalEngineSettings()');
            const facts = await exec(`(() => {
                const item = document.querySelector('.external-engine-item');
                return { text: item ? item.textContent : '', html: item ? item.innerHTML : '' };
            })()`);
            assert.ok(facts.text.includes('Codex CLI'), '设置页应渲染引擎名: ' + facts.text);
            assert.ok(facts.text.includes('可用'), '设置页应显示可用状态: ' + facts.text);
            assert.equal(facts.html.includes('codex-happy'), false, '设置页不得显示可执行路径');
        });

        // ------------------------------------------------------------------
        // 3) Select backend + L1 text stream through the real UI send path
        // ------------------------------------------------------------------
        let firstChatId = null;
        let firstRequestId = null;
        await runCheck('ui:select-backend-and-l1-stream', async () => {
            rendererSendPayloads.length = 0;
            const facts = await exec(`(() => {
                state.chats = [];
                createNewChat(${JSON.stringify(workspaceId)});
                const chat = state.chats[0];
                const switched = typeof selectChatBackend === 'function' ? selectChatBackend('codex-cli') : false;
                const badge = document.getElementById('agent-backend-badge');
                const mcp = document.getElementById('agent-mcp-control');
                const modelSelect = document.getElementById('model-searchable-select');
                const modelLabel = document.getElementById('external-model-label');
                return {
                    chatId: chat.id, backend: chat.backend, switched,
                    badgeText: badge ? badge.textContent : '', badgeHidden: badge ? badge.hidden : null,
                    mcpHidden: mcp ? mcp.hidden : null,
                    modelSelectPresent: !!modelSelect,
                    modelLabel: modelLabel ? modelLabel.textContent : null
                };
            })()`);
            assert.equal(facts.backend, 'codex-cli', '对话应切到 codex-cli: ' + JSON.stringify(facts));
            assert.ok(/Codex/.test(facts.badgeText), '徽标应显示 Codex: ' + facts.badgeText);
            assert.equal(facts.badgeHidden, false, '徽标应可见');
            assert.equal(facts.mcpHidden, true, '外部模式下 MCP 选择器应隐藏');
            assert.equal(facts.modelSelectPresent, false, '外部模式下模型下拉应隐藏');
            assert.ok(facts.modelLabel && facts.modelLabel.includes('Codex'), '应显示只读模型标签: ' + facts.modelLabel);
            firstChatId = facts.chatId;

            const started = await sendUi('hello external');
            assert.ok(started && started.requestId, 'UI 发送未创建活动请求');
            firstRequestId = started.requestId;
            const raw = await waitTerminal(firstRequestId, 25000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', '应正常结束: ' + JSON.stringify(terminal && terminal.data));
            assert.equal(terminal.data.agentStatus, 'completed');
            assert.equal(terminal.data.backend, 'codex-cli');
            assert.equal(terminal.data.finalText, 'Hello from fake Codex');
            const text = raw.filter(item => item.channel === 'stream-chunk').map(item => item.data.content || '').join('');
            assert.equal(text, 'Hello from fake Codex', '流式文本不符');
            const events = agentEventsOf(raw);
            assert.ok(events.some(e => eventTypeOf(e) === 'agent-run-start' && e.backend === 'codex-cli' && e.maxSteps === null), '应有外部 run-start');
            assert.ok(events.some(e => eventTypeOf(e) === 'agent-step-start'), 'L2 应发 agent-step-start');
            assert.ok(events.some(e => eventTypeOf(e) === 'agent-step-end'), 'L2 应发 agent-step-end');
            assert.equal(events.some(e => eventTypeOf(e) === 'agent-tool-call' || eventTypeOf(e) === 'agent-approval-request'), false, 'happy 场景无工具/审批事件');
            assert.equal(noticesOf(raw).some(n => n.code === 'external_l1_notice'), false, 'L2 不发 L1 notice');
            assert.ok(noticesOf(raw).some(n => n.code === 'external_backend_ready'), '应发 ready notice');

            await waitUntil(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(facts.chatId)});
                if (!chat || state.isStreaming) return false;
                const last = (chat.messages || [])[chat.messages.length - 1];
                return last && last.role === 'assistant' && last.content && last.content.content === 'Hello from fake Codex';
            })()`, 15000);
            const saved = await exec(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(facts.chatId)});
                const last = (chat.messages || [])[chat.messages.length - 1];
                return { status: last.status, backend: last.agent && last.agent.backend, runId: last.agent && last.agent.runId, content: last.content.content };
            })()`);
            assert.equal(saved.content, 'Hello from fake Codex');
            assert.equal(saved.backend, 'codex-cli');
            assert.ok(saved.runId, '消息应带 agent.runId');
            const payload = rendererSendPayloads.find(p => p && p.requestId === firstRequestId);
            assert.ok(payload, '未捕获渲染层请求');
            assert.equal(payload.backend, 'codex-cli');
            assert.equal(payload.permissionMode, 'readonly', '外部请求应固定只读');
            assert.equal(Object.prototype.hasOwnProperty.call(payload, 'mcpServerIds'), false, '外部请求不得带 mcpServerIds');
            assert.equal(Object.prototype.hasOwnProperty.call(payload, 'executablePath'), false, '渲染层不得传路径');
            assert.equal(payload.messages.length, 1, '外部请求只发当前用户消息');
            assert.equal(payload.messages[0].role, 'user');
        });

        await runCheck('run-record:external-header', async () => {
            const runId = await exec(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(firstChatId)});
                const last = (chat.messages || [])[chat.messages.length - 1];
                return last && last.agent && last.agent.runId;
            })()`);
            assert.ok(runId, '缺少 runId');
            // finishRun is written right after the terminal event is emitted;
            // poll briefly so the run-end record is on disk before reading.
            let records = readRunRecords(runId);
            for (let i = 0; i < 50 && !records.some(r => r.type === 'run-end'); i++) {
                await delay(50);
                records = readRunRecords(runId);
            }
            assert.equal(records[0].type, 'run-header');
            assert.equal(records[0].backend, 'codex-cli');
            assert.equal(records[0].permissionMode, 'readonly');
            assert.ok(records[0].external && records[0].external.threadId, 'run-header 应含 external.threadId');
            assert.equal(records[0].external.level, 'l2');
            const runEnd = records.find(r => r.type === 'run-end');
            assert.ok(runEnd, 'run-end 记录应已落盘');
            assert.equal(runEnd.status, 'completed');
        });

        // ------------------------------------------------------------------
        // 3b) v2.2 M2 L2: commandExecution item → tool card + tool result
        // ------------------------------------------------------------------
        await runCheck('l2:tool-card-command', async () => {
            currentExe = exeTool;
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true);
            const started = await exec(`(() => {
                state.chats = [];
                createNewChat(${JSON.stringify(workspaceId)});
                const chat = state.chats[0];
                selectChatBackend('codex-cli');
                messageInput.value = 'run a command';
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { chatId: chat.id, requestId: active[0] && active[0].requestId };
            })()`);
            assert.ok(started.requestId, 'L2 工具场景未创建请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'L2 工具场景应完成');
            const events = agentEventsOf(raw);
            const call = events.find(e => eventTypeOf(e) === 'agent-tool-call');
            assert.ok(call, 'L2 应发 agent-tool-call');
            assert.equal(call.tool, 'codex:command');
            assert.equal(call.source, 'external');
            assert.equal(call.title, '执行命令');
            const result = events.find(e => eventTypeOf(e) === 'agent-tool-result');
            assert.ok(result, 'L2 应发 agent-tool-result');
            assert.equal(result.status, 'ok');
            assert.equal(result.exitCode, 0);
            assert.equal(result.outputPreview, 'hola\n');
            await waitUntil(`document.querySelectorAll('.agent-tool-card').length > 0`, 10000);
            const dom = await exec(`(() => {
                const card = document.querySelector('.agent-tool-card');
                return { text: card ? card.textContent : '', source: card ? card.dataset.source : '', tool: card ? card.dataset.tool : '' };
            })()`);
            assert.equal(dom.source, 'external');
            assert.equal(dom.tool, 'codex:command');
            assert.ok(dom.text.includes('执行命令'), '工具卡应显示标题: ' + dom.text);
            assert.ok(dom.text.includes('退出码 0'), '工具卡应显示退出码: ' + dom.text);
        });

        // ------------------------------------------------------------------
        // 3c) v2.2 M2 L2: approval modal allow / deny → Codex receives accept/decline
        // ------------------------------------------------------------------
        await runCheck('l2:approval-command-modal-allow', async () => {
            currentExe = exeApproval;
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true);
            const registry = require('../../src/js/main/agent/external/backendRegistry');
            const originalMap = registry.mapPermissionMode;
            registry.mapPermissionMode = (backendId, mode) => (mode === 'standard'
                ? { mode: 'standard', downgraded: false, unsupportedFullAuto: false }
                : originalMap(backendId, mode));
            try {
                const started = await exec(`(() => {
                    state.chats = [];
                    createNewChat(${JSON.stringify(workspaceId)});
                    const chat = state.chats[0];
                    selectChatBackend('codex-cli');
                    const requestId = 'req-e2e-approval-allow';
                    const request = { requestId, chatId: chat.id, backend: 'codex-cli', workspaceId: ${JSON.stringify(workspaceId)},
                        permissionMode: 'standard', messages: [{ role: 'user', content: { content: 'approve please' } }] };
                    beginChatRequests([request]);
                    window.api.sendMessageStream(request);
                    return { requestId, chatId: chat.id };
                })()`);
                await waitUntil(`(() => (window.__extRaw || []).some(item => item && item.channel === 'agent-event' && item.data && item.data.requestId === ${JSON.stringify(started.requestId)} && (item.data.type || item.data.event || item.data.eventType) === 'agent-approval-request'))()`, 15000);
                await waitUntil(`(() => { const m = document.getElementById('agent-approval-modal'); return !!(m && !m.hidden && m.querySelector('.agent-approval-item')); })()`, 10000);
                const modalText = await exec(`document.getElementById('agent-approval-modal').textContent`);
                assert.ok(modalText.includes('echo approved'), '审批卡应显示命令: ' + modalText.slice(0, 300));
                await exec(`(() => { const b = document.querySelector('.agent-approval-item .agent-approval-allow, .agent-approval-item [data-decision="allow_once"]'); if (b) b.click(); return !!b; })()`);
                const raw = await waitTerminal(started.requestId, 20000);
                const terminal = terminalOf(raw);
                assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '审批允许后应完成');
                const log = fs.readFileSync(exeApprovalLog, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
                const resp = log.filter(e => e.kind === 'approval-response').pop();
                assert.ok(resp && resp.decision === 'accept', 'Codex 应收到 decision=accept: ' + JSON.stringify(resp));
                assert.ok(agentEventsOf(raw).some(e => eventTypeOf(e) === 'agent-tool-result' && e.status === 'ok'), '允许后工具结果应为 ok');
            } finally {
                registry.mapPermissionMode = originalMap;
            }
        });

        await runCheck('l2:approval-command-modal-deny', async () => {
            currentExe = exeApproval;
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true);
            const registry = require('../../src/js/main/agent/external/backendRegistry');
            const originalMap = registry.mapPermissionMode;
            registry.mapPermissionMode = (backendId, mode) => (mode === 'standard'
                ? { mode: 'standard', downgraded: false, unsupportedFullAuto: false }
                : originalMap(backendId, mode));
            try {
                const started = await exec(`(() => {
                    state.chats = [];
                    createNewChat(${JSON.stringify(workspaceId)});
                    const chat = state.chats[0];
                    selectChatBackend('codex-cli');
                    const requestId = 'req-e2e-approval-deny';
                    const request = { requestId, chatId: chat.id, backend: 'codex-cli', workspaceId: ${JSON.stringify(workspaceId)},
                        permissionMode: 'standard', messages: [{ role: 'user', content: { content: 'deny please' } }] };
                    beginChatRequests([request]);
                    window.api.sendMessageStream(request);
                    return { requestId, chatId: chat.id };
                })()`);
                await waitUntil(`(() => (window.__extRaw || []).some(item => item && item.channel === 'agent-event' && item.data && item.data.requestId === ${JSON.stringify(started.requestId)} && (item.data.type || item.data.event || item.data.eventType) === 'agent-approval-request'))()`, 15000);
                await waitUntil(`(() => { const m = document.getElementById('agent-approval-modal'); return !!(m && !m.hidden && m.querySelector('.agent-approval-item')); })()`, 10000);
                await exec(`(() => { const b = document.querySelector('.agent-approval-item .agent-approval-deny, .agent-approval-item [data-decision="deny"]'); if (b) b.click(); return !!b; })()`);
                const raw = await waitTerminal(started.requestId, 20000);
                const terminal = terminalOf(raw);
                assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '审批拒绝后应完成');
                const log = fs.readFileSync(exeApprovalLog, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
                const resp = log.filter(e => e.kind === 'approval-response').pop();
                assert.ok(resp && resp.decision === 'decline', 'Codex 应收到 decision=decline: ' + JSON.stringify(resp));
            } finally {
                registry.mapPermissionMode = originalMap;
            }
        });

        // v2.2 M3: approval card polish — reason / commandActions / "每次都会
        // 单独询问" note / feedback textarea, and deny feedback reaching Codex
        // as a plain decline (no new decision type).
        await runCheck('m3:approval-card-polish-and-feedback', async () => {
            currentExe = exeApproval;
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true);
            const registry = require('../../src/js/main/agent/external/backendRegistry');
            const originalMap = registry.mapPermissionMode;
            registry.mapPermissionMode = (backendId, mode) => (mode === 'standard'
                ? { mode: 'standard', downgraded: false, unsupportedFullAuto: false }
                : originalMap(backendId, mode));
            try {
                const started = await exec(`(() => {
                    state.chats = [];
                    createNewChat(${JSON.stringify(workspaceId)});
                    const chat = state.chats[0];
                    selectChatBackend('codex-cli');
                    const requestId = 'req-e2e-approval-polish';
                    const request = { requestId, chatId: chat.id, backend: 'codex-cli', workspaceId: ${JSON.stringify(workspaceId)},
                        permissionMode: 'standard', messages: [{ role: 'user', content: { content: 'polish please' } }] };
                    beginChatRequests([request]);
                    window.api.sendMessageStream(request);
                    return { requestId, chatId: chat.id };
                })()`);
                await waitUntil(`(() => (window.__extRaw || []).some(item => item && item.channel === 'agent-event' && item.data && item.data.requestId === ${JSON.stringify(started.requestId)} && (item.data.type || item.data.event || item.data.eventType) === 'agent-approval-request'))()`, 15000);
                await waitUntil(`(() => { const m = document.getElementById('agent-approval-modal'); return !!(m && !m.hidden && m.querySelector('.agent-approval-item')); })()`, 10000);
                const facts = await exec(`(() => {
                    const modal = document.getElementById('agent-approval-modal');
                    const item = modal.querySelector('.agent-approval-item');
                    const feedback = item.querySelector('[data-field="feedback"]');
                    const text = item.textContent || '';
                    if (feedback) feedback.value = '换一个命令';
                    const deny = item.querySelector('.agent-approval-deny');
                    if (deny) deny.click();
                    return {
                        hasReason: !!item.querySelector('[data-field="reason"]'),
                        hasActions: !!item.querySelector('[data-field="commandActions"]'),
                        hasExternalNote: !!item.querySelector('[data-field="externalNote"]'),
                        hasFeedback: !!feedback,
                        text
                    };
                })()`);
                assert.equal(facts.hasReason, true, '审批卡应有 reason 字段');
                assert.equal(facts.hasActions, true, '审批卡应有 commandActions 字段');
                assert.equal(facts.hasExternalNote, true, '外部审批应有 externalNote');
                assert.equal(facts.hasFeedback, true, '审批卡应有拒绝说明输入框');
                assert.ok(facts.text.includes('为什么需要这一步'), '应显示“为什么需要这一步”');
                assert.ok(facts.text.includes('动作摘要'), '应显示动作摘要');
                assert.ok(facts.text.includes('每次都会单独询问'), '应显示“每次都会单独询问”提示');
                const raw = await waitTerminal(started.requestId, 20000);
                const terminal = terminalOf(raw);
                assert.ok(terminal && terminal.channel === 'stream-end', '带说明拒绝后应完成');
                const log = fs.readFileSync(exeApprovalLog, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
                const resp = log.filter(e => e.kind === 'approval-response').pop();
                assert.ok(resp && resp.decision === 'decline', 'Codex 仍只收到 decision=decline: ' + JSON.stringify(resp));
            } finally {
                registry.mapPermissionMode = originalMap;
            }
        });

        // ------------------------------------------------------------------
        // 4) Stop a slow external run: turn/interrupt + cancelled terminal
        // ------------------------------------------------------------------
        await runCheck('stop:interrupt-and-cancelled', async () => {
            currentExe = exeSlow;
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true);
            const started = await exec(`(() => {
                state.chats = [];
                createNewChat(${JSON.stringify(workspaceId)});
                const chat = state.chats[0];
                selectChatBackend('codex-cli');
                messageInput.value = 'slow task';
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { chatId: chat.id, requestId: active[0] && active[0].requestId };
            })()`);
            assert.ok(started.requestId, '慢任务未创建请求');
            await waitUntil(`(() => {
                const rid = ${JSON.stringify(started.requestId)};
                return (window.__extRaw || []).some(item => item && item.channel === 'stream-chunk' && item.data && item.data.requestId === rid);
            })()`, 15000);
            await exec('stopChatRequests()');
            const raw = await waitTerminal(started.requestId, 15000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', '停止应结束为 stream-end: ' + JSON.stringify(terminal && terminal.data));
            assert.equal(terminal.data.cancelled, true);
            assert.equal(terminal.data.agentStatus, 'cancelled');
            let records = readRunRecords(terminal.data.agentRunId);
            for (let i = 0; i < 50 && !records.some(r => r.type === 'run-end'); i++) {
                await delay(50);
                records = readRunRecords(terminal.data.agentRunId);
            }
            const runEnd = records.find(r => r.type === 'run-end');
            assert.ok(runEnd, 'run-end 记录应已落盘');
            assert.equal(runEnd.status, 'cancelled');
        });

        // ------------------------------------------------------------------
        // 5) Failure fallback: crash -> stream-error + retry banner
        // ------------------------------------------------------------------
        await runCheck('fallback:crash-and-retry-builtin', async () => {
            currentExe = exeCrash;
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true);
            const started = await exec(`(() => {
                state.chats = [];
                createNewChat(${JSON.stringify(workspaceId)});
                const chat = state.chats[0];
                selectChatBackend('codex-cli');
                messageInput.value = 'crash please';
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { chatId: chat.id, requestId: active[0] && active[0].requestId };
            })()`);
            assert.ok(started.requestId, '崩溃场景未创建请求');
            const raw = await waitTerminal(started.requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-error', '崩溃应结束为 stream-error');
            assert.ok(['external_process_exited', 'external_turn_failed', 'external_error', 'external_timeout'].includes(terminal.data.code), '错误码不符: ' + terminal.data.code);
            await waitUntil(`(() => {
                const banner = document.getElementById('agent-external-fallback');
                return banner && banner.hidden === false;
            })()`, 10000);
            const facts = await exec(`(() => {
                const banner = document.getElementById('agent-external-fallback');
                const retry = document.getElementById('agent-external-fallback-retry');
                if (retry) retry.click();
                const chat = state.chats.find(c => c.id === ${JSON.stringify(started.chatId)});
                return {
                    bannerHidden: banner.hidden,
                    backend: chat.backend,
                    messageCount: chat.messages.length,
                    input: messageInput.value
                };
            })()`);
            assert.equal(facts.backend, 'builtin', '回退后应切回内置 Agent');
            assert.equal(facts.messageCount, 0, '回退应移除失败的用户+助手消息');
            assert.equal(facts.input, 'crash please', '回退应把原消息回填输入框');
            assert.equal(facts.bannerHidden, true, '回退后失败条应隐藏');
        });

        // ------------------------------------------------------------------
        // 6) full-auto downgrade notice (main-process authoritative clamp)
        // ------------------------------------------------------------------
        await runCheck('full-auto:downgrade-notice', async () => {
            currentExe = exeHappy;
            const chosen = await exec('window.api.chooseExternalEnginePath({ backendId: "codex-cli" })');
            assert.equal(chosen.ok, true);
            const requestId = 'req-external-full-auto';
            await exec(`window.api.sendMessageStream(${JSON.stringify({
                requestId, chatId: 'chat-external-full-auto', backend: 'codex-cli', workspaceId,
                permissionMode: 'full-auto', messages: [{ role: 'user', content: 'hi full auto' }]
            })})`);
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', '降档 run 应正常结束: ' + JSON.stringify(terminal && terminal.data));
            assert.ok(noticesOf(raw).some(n => n.code === 'external_full_auto_unsupported'), '应发 external_full_auto_unsupported notice');
            const start = agentEventsOf(raw).find(e => eventTypeOf(e) === 'agent-run-start');
            assert.ok(start, '应有 agent-run-start');
            assert.equal(start.permissionMode, 'readonly', 'full-auto 应被收成只读');
        });

        // ------------------------------------------------------------------
        // 7) No leaks
        // ------------------------------------------------------------------
        await runCheck('no-leaks', async () => {
            await delay(250);
            assert.deepEqual(consoleErrors, [], 'renderer console errors: ' + consoleErrors.join(' | '));
            const residual = (global.activeStreamControllers || []).length;
            assert.equal(residual, 0, '运行结束后仍残留 activeStreamControllers: ' + residual);
        });

        console.log(JSON.stringify({ phase: 'agent-external', passed: passed.length, checks: passed, failures }));
        const exitCode = failures.length ? 1 : 0;
        try { window?.destroy(); } catch (_) {}
        if (exitCode === 0) {
            try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        } else {
            console.error('临时目录保留以便排查: ' + baseDir);
        }
        app.exit(exitCode);
    } catch (error) {
        console.error('[FAIL] agent-external setup:', error && error.stack || error);
        try { window?.destroy(); } catch (_) {}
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
