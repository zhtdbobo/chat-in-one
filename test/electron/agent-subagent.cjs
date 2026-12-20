// v2.4 C: Electron subagent E2E (real preload/IPC + hidden BrowserWindow +
// loopback model server). Run: npm run test:subagent.
// Minimal acceptance set (arch §10.2):
//   enable switch -> parent delegates -> approval -> child card -> child
//   completes -> parent final answer + message.agent.subagents -> reload
//   restores the history card; full-auto parent -> child card "标准（已收紧）";
//   child write approval carries the subagent source line; no delegation ->
//   no empty card.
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
    if (!process.env.CHAT_IN_ONE_SUBAGENT_E2E_REEXEC) {
        const env = { ...process.env, CHAT_IN_ONE_SUBAGENT_E2E_REEXEC: '1' };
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

const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-subagent-'));
const userData = path.join(baseDir, 'user-data');
const workspaceDir = path.join(baseDir, 'workspace');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# subagent E2E\n');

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

async function main() {
    await app.whenReady();
    const passed = [];
    const failures = [];
    const consoleErrors = [];
    let window = null;
    let store = null;
    let workspaceId = null;
    let server = null;
    let endpoint = '';
    let requestCount = 0;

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
            window.__subRaw = [];
            window.api.onAgentEvent(data => { window.__subRaw.push({ channel: 'agent-event', data }); });
            window.api.onStreamStart(data => { window.__subRaw.push({ channel: 'stream-start', data }); });
            window.api.onStreamChunk(data => { window.__subRaw.push({ channel: 'stream-chunk', data }); });
            window.api.onStreamEnd(data => { window.__subRaw.push({ channel: 'stream-end', data }); });
            window.api.onStreamError(data => { window.__subRaw.push({ channel: 'stream-error', data }); });
            return true;
        })()`);
    };
    const getRunData = requestId => exec(`(() => {
        const rid = ${JSON.stringify(requestId)};
        return (window.__subRaw || []).filter(item => item && item.data && item.data.requestId === rid);
    })()`);
    const waitTerminal = async (requestId, timeout = 25000) => {
        await waitUntil(`(() => {
            const rid = ${JSON.stringify(requestId)};
            return (window.__subRaw || []).some(item => item && item.data && item.data.requestId === rid && (item.channel === 'stream-end' || item.channel === 'stream-error'));
        })()`, timeout);
        return getRunData(requestId);
    };
    const agentEventsOf = raw => raw.filter(item => item.channel === 'agent-event').map(item => payloadOf(item.data));
    const terminalOf = raw => raw.find(item => item.channel === 'stream-end' || item.channel === 'stream-error') || null;
    const readRunRecords = runId => {
        const file = path.join(userData, 'agent-runs', runId + '.jsonl');
        return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    };

    // Loopback model server: parent scenarios are identified by the scenario
    // tag in the conversation; child runs are identified by the task marker
    // (the child sees only systemContent + task).
    const jsonReply = (res, message, usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            choices: [{ message, finish_reason: (message.tool_calls && message.tool_calls.length) ? 'tool_calls' : 'stop' }],
            usage, model: 'agent-model'
        }));
    };
    const textOf = content => {
        if (typeof content === 'string') return content;
        if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
        if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
        return '';
    };
    const handleModel = (res, body) => {
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const allUserText = messages.filter(message => message && message.role === 'user').map(message => textOf(message.content)).join('\n');
        const toolMessages = messages.filter(message => message && message.role === 'tool');
        const hasToolResult = toolMessages.length > 0;
        requestCount++;
        const toolCalls = calls => jsonReply(res, {
            role: 'assistant', content: null,
            tool_calls: calls.map(call => ({
                id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args || {}) }
            }))
        });
        // --- child runs (task marker only) ---
        if (allUserText.includes('SUBAGENT-CHILD-OK')) {
            jsonReply(res, { role: 'assistant', content: 'CHILD-ANSWER-OK' });
            return;
        }
        if (allUserText.includes('SUBAGENT-CHILD-FA')) {
            jsonReply(res, { role: 'assistant', content: 'CHILD-FA-ANSWER' });
            return;
        }
        if (allUserText.includes('SUBAGENT-CHILD-WRITE')) {
            if (!hasToolResult) {
                toolCalls([{ id: 'child_write_1', name: 'write_file', args: { path: 'subagent-child.txt', content: 'CHILD-WRITE' } }]);
                return;
            }
            jsonReply(res, { role: 'assistant', content: 'CHILD-WRITE-DONE' });
            return;
        }
        // --- parent scenarios ---
        if (allUserText.includes('[[subagent-e2e:plain]]')) {
            jsonReply(res, { role: 'assistant', content: 'PARENT-PLAIN-DONE' });
            return;
        }
        if (allUserText.includes('[[subagent-e2e:delegate]]')) {
            if (!hasToolResult) {
                toolCalls([{ id: 'parent_sa_1', name: 'subagent', args: { task: 'SUBAGENT-CHILD-OK 完成任务', name: 'reviewer' } }]);
                return;
            }
            jsonReply(res, { role: 'assistant', content: 'PARENT-FINAL-AFTER-CHILD' });
            return;
        }
        if (allUserText.includes('[[subagent-e2e:fullauto]]')) {
            if (!hasToolResult) {
                toolCalls([{ id: 'parent_sa_fa', name: 'subagent', args: { task: 'SUBAGENT-CHILD-FA 任务', name: 'worker', mode: 'full-auto' } }]);
                return;
            }
            jsonReply(res, { role: 'assistant', content: 'PARENT-FA-DONE' });
            return;
        }
        if (allUserText.includes('[[subagent-e2e:childwrite]]')) {
            if (!hasToolResult) {
                toolCalls([{ id: 'parent_sa_w', name: 'subagent', args: { task: 'SUBAGENT-CHILD-WRITE 写文件', name: 'writer' } }]);
                return;
            }
            jsonReply(res, { role: 'assistant', content: 'PARENT-WRITE-DONE' });
            return;
        }
        jsonReply(res, { role: 'assistant', content: 'UNKNOWN-SCENARIO' });
    };

    const requestListener = async (req, res) => {
        try {
            if (req.method !== 'POST') { res.writeHead(404); res.end('not found'); return; }
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            handleModel(res, body);
        } catch (error) {
            if (!res.headersSent) res.writeHead(500);
            try { res.end(String(error && error.stack || error)); } catch (_) {}
        }
    };

    const approveNext = async (timeout = 15000) => {
        await waitUntil(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            if (!modal || modal.hidden) return false;
            return !!modal.querySelector('.agent-approval-item');
        })()`, timeout);
        const info = await exec(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            const item = modal.querySelector('.agent-approval-item');
            const text = el => el ? String(el.textContent || '') : '';
            return {
                tool: item.querySelector('.agent-approval-tool') ? text(item.querySelector('.agent-approval-tool')) : '',
                summary: text(item.querySelector('[data-field="summary"]')),
                source: item.querySelector('[data-field="subagentSource"]')
                    ? text(item.querySelector('[data-field="subagentSource"]')) : '',
                sourceName: item.querySelector('[data-field="subagentSource"]')
                    ? item.querySelector('[data-field="subagentSource"]').dataset.subagentName : '',
                taskSummary: text(item.querySelector('[data-field="taskSummary"]')),
                requestedPermission: text(item.querySelector('[data-field="requestedPermission"]')),
                estimatedBudget: text(item.querySelector('[data-field="estimatedBudget"]')),
                subagentName: text(item.querySelector('[data-field="subagentName"]')),
                text: text(item)
            };
        })()`);
        await exec(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            const item = modal.querySelector('.agent-approval-item');
            const button = item && item.querySelector('.agent-approval-allow, [data-decision="allow_once"]');
            if (!button) throw new Error('missing allow button');
            button.click();
            return true;
        })()`);
        await waitUntil(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            if (!modal || modal.hidden) return true;
            return modal.querySelectorAll('.agent-approval-item').length === 0;
        })()`, 10000).catch(() => {});
        return info;
    };

    const startUiRun = async (text, extra = {}) => exec(`(() => {
        state.chats = [];
        createNewChat(${JSON.stringify(workspaceId)});
        const chat = state.chats[0];
        chat.model = 'agent-subagent|agent-model';
        chat.workspaceId = ${JSON.stringify(workspaceId)};
        ${extra.chatPermissionMode ? `chat.permissionMode = ${JSON.stringify(extra.chatPermissionMode)};` : ''}
        ${extra.beforeSend || ''}
        messageInput.value = ${JSON.stringify(text)};
        sendMessage();
        const active = Object.values(state.activeRequests || {});
        return { chatId: chat.id, requestId: active.length ? active[0].requestId : null };
    })()`);

    const waitUiSaved = async (chatId, expectedText, timeout = 25000) => {
        await waitUntil(`(() => {
            if (!state || !state.chats || state.isStreaming) return false;
            const chat = state.chats.find(item => item.id === ${JSON.stringify(chatId)});
            if (!chat) return false;
            return (chat.messages || []).some(message => message.role === 'assistant' && message.content && message.content.content === ${JSON.stringify(expectedText)});
        })()`, timeout);
        await delay(200);
    };

    try {
        server = http.createServer(requestListener);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        endpoint = `http://127.0.0.1:${server.address().port}/v1`;

        const { initStore } = require('../../src/js/main/store');
        const { setupIpcHandlers } = require('../../src/js/main/ipc');
        const permissionState = require('../../src/js/main/agent/permissionState');
        store = await initStore();
        const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
        seeded.theme = 'light';
        seeded.enableThinking = false;
        seeded.skills = [];
        seeded.mcpServers = [];
        seeded.providers = [{
            id: 'agent-subagent', name: 'Subagent E2E', endpoint,
            apiKey: 'agent-e2e-secret-key', models: 'agent-model', visibleModels: 'agent-model',
            allModels: JSON.stringify([{ id: 'agent-model', context_length: 8192 }])
        }];
        seeded.agent = {
            ...(seeded.agent || {}), maxSteps: 20,
            subagents: { enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 }
        };
        store.set('settings', seeded);
        store.set('chats', []);

        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspaceDir] });
        dialog.showMessageBox = async () => ({ response: 0 });
        setupIpcHandlers();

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
        // 1) Delegate -> approval -> child card -> child completes -> parent
        //    final answer -> message.agent.subagents persisted -> reload restores
        // ------------------------------------------------------------------
        let delegateChatId = null;
        await runCheck('delegate:card-complete-and-history-restore', async () => {
            const started = await startUiRun('[[subagent-e2e:delegate]] 委派任务');
            assert.ok(started.requestId, 'UI 发送未创建活动请求');
            delegateChatId = started.chatId;
            const launch = await approveNext(20000);
            assert.equal(launch.tool, '启动子 Agent', '启动审批卡工具名不符: ' + JSON.stringify(launch));
            assert.equal(launch.subagentName, 'reviewer', '启动审批卡应显示子 Agent 名称');
            assert.ok(launch.taskSummary.includes('SUBAGENT-CHILD-OK'), '启动审批卡应显示任务摘要');
            assert.equal(launch.requestedPermission, '标准', '启动审批卡应显示请求档位');
            assert.ok(launch.estimatedBudget.includes('步数 ≤12'), '启动审批卡应显示预计预算: ' + launch.estimatedBudget);
            // While the child is running the live card appears (data-history=false,
            // no stats suffix issues); the saved message later renders the history card.
            await waitUntil(`document.querySelectorAll('.agent-subagent-card').length > 0`, 15000);
            const liveDom = await exec(`(() => {
                const card = document.querySelector('.agent-subagent-card');
                const body = card.closest('.agent-process-body');
                return {
                    history: card.dataset.history,
                    status: card.dataset.status,
                    name: card.dataset.subagentName,
                    depth: card.dataset.depth,
                    permission: card.dataset.permissionMode,
                    tightened: card.dataset.permissionTightened,
                    inProcessBody: !!body,
                    text: card.textContent
                };
            })()`);
            assert.equal(liveDom.history, 'false', '运行中的子卡片应为实时卡片');
            assert.equal(liveDom.name, 'reviewer');
            assert.equal(liveDom.depth, '1');
            assert.equal(liveDom.permission, 'standard');
            assert.equal(liveDom.tightened, 'false');
            assert.equal(liveDom.inProcessBody, true);
            assert.ok(['pending', 'running', 'awaiting_approval', 'completed'].includes(liveDom.status), '实时卡片状态不符: ' + liveDom.status);
            const raw = await waitTerminal(started.requestId, 25000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', '父 run 应正常结束: ' + JSON.stringify(terminal && terminal.data));
            assert.equal(terminal.data.agentStatus, 'completed');
            assert.equal(terminal.data.finalText, 'PARENT-FINAL-AFTER-CHILD');
            const events = agentEventsOf(raw);
            const startEvent = events.find(event => eventTypeOf(event) === 'agent-subagent-start');
            assert.ok(startEvent, '应有 agent-subagent-start');
            assert.equal(startEvent.name, 'reviewer');
            assert.equal(startEvent.depth, 1);
            assert.equal(startEvent.permissionMode, 'standard');
            assert.equal(startEvent.permissionTightened, false);
            assert.equal(startEvent.maxSteps, 12);
            assert.ok(startEvent.workspace && startEvent.workspace.name, '启动事件应带父工作区');
            const updates = events.filter(event => eventTypeOf(event) === 'agent-subagent-update');
            assert.ok(updates.length >= 1, '应有 agent-subagent-update 进度事件');
            const endEvent = events.find(event => eventTypeOf(event) === 'agent-subagent-end');
            assert.ok(endEvent, '应有 agent-subagent-end');
            assert.equal(endEvent.stopReason, 'completed');
            assert.ok(endEvent.outputPreview.includes('CHILD-ANSWER-OK'), '结束事件应带结果预览: ' + endEvent.outputPreview);
            assert.ok(updates.every(update => update.subagentId === 'sa-1'), '进度事件应带 subagentId');
            // run-start carries the concurrency denominator (subagents enabled).
            const runStart = events.find(event => eventTypeOf(event) === 'agent-run-start');
            assert.deepEqual(runStart.subagents, { maxConcurrent: 2, maxDepth: 1 });

            await waitUiSaved(started.chatId, 'PARENT-FINAL-AFTER-CHILD');
            // Child card appears in the parent process block with the expected data.
            const dom = await exec(`(() => {
                const card = document.querySelector('.agent-subagent-card');
                if (!card) return null;
                const body = card.closest('.agent-process-body');
                return {
                    status: card.dataset.status,
                    name: card.dataset.subagentName,
                    depth: card.dataset.depth,
                    childRunId: card.dataset.childRunId,
                    history: card.dataset.history,
                    permission: card.dataset.permissionMode,
                    tightened: card.dataset.permissionTightened,
                    inProcessBody: !!body,
                    todoBefore: body && body.children.length > 1 ? body.children[0].className : '',
                    text: card.textContent,
                    badge: card.querySelector('.agent-subagent-status-text') ? card.querySelector('.agent-subagent-status-text').textContent : '',
                    stats: document.querySelector('.agent-process-stats') ? document.querySelector('.agent-process-stats').textContent : '',
                    statsText: body && card.parentNode ? card.parentNode.textContent : ''
                };
            })()`);
            assert.ok(dom, '缺少子 Agent 卡片');
            assert.equal(dom.status, 'completed');
            assert.equal(dom.name, 'reviewer');
            assert.equal(dom.depth, '1');
            assert.equal(dom.childRunId, startEvent.runId);
            assert.equal(dom.permission, 'standard');
            assert.equal(dom.tightened, 'false');
            assert.equal(dom.inProcessBody, true);
            assert.equal(dom.badge, '已完成');
            assert.ok(dom.text.includes('子 Agent'), '卡片应显示「子 Agent」');
            assert.ok(dom.text.includes('CHILD-ANSWER-OK') || dom.text.includes('结果摘要'), '卡片应包含结果摘要: ' + dom.text.slice(0, 200));
            assert.ok(dom.stats.includes('1 个子 Agent'), '过程块 stats 应含子 Agent 数量: ' + dom.stats);
            // The child's own JSONL has its header identity.
            const childRecords = readRunRecords(startEvent.runId);
            assert.equal(childRecords[0].type, 'run-header');
            assert.equal(childRecords[0].depth, 1);
            assert.equal(childRecords[0].name, 'reviewer');
            assert.equal(childRecords[0].parentRunId, terminal.data.agentRunId);
            // The saved message carries message.agent.subagents.
            const saved = await exec(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(started.chatId)});
                const last = (chat.messages || []).filter(m => m.role === 'assistant').pop();
                return { subagents: last && last.agent && last.agent.subagents || null };
            })()`);
            assert.ok(Array.isArray(saved.subagents) && saved.subagents.length === 1, 'message.agent.subagents 应落盘: ' + JSON.stringify(saved));
            assert.equal(saved.subagents[0].name, 'reviewer');
            assert.equal(saved.subagents[0].status, 'completed');
            assert.ok(saved.subagents[0].outputPreview.includes('CHILD-ANSWER-OK'));
            assert.ok(Buffer.byteLength(JSON.stringify(saved.subagents), 'utf8') <= 4096, 'subagents 摘要应 ≤4KB');

            // Reload the renderer: the history card is restored (data-history=true, no spinner).
            await window.loadFile(path.join(repo, 'index.html'));
            await waitUntil('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length > 0', 25000);
            await installRendererEventLog();
            await exec(`(() => { const chat = state.chats.find(c => c.id === ${JSON.stringify(started.chatId)}); if (chat) { switchChat(chat.id); } return true; })()`);
            await waitUntil(`document.querySelectorAll('.agent-subagent-card').length > 0`, 15000);
            const history = await exec(`(() => {
                const card = document.querySelector('.agent-subagent-card');
                return {
                    history: card.dataset.history,
                    status: card.dataset.status,
                    name: card.dataset.subagentName,
                    open: card.open,
                    spin: !!card.querySelector('.agent-spin'),
                    progressHidden: card.querySelector('.agent-subagent-progress') ? card.querySelector('.agent-subagent-progress').hidden : true,
                    text: card.textContent
                };
            })()`);
            assert.equal(history.history, 'true');
            assert.equal(history.status, 'completed');
            assert.equal(history.name, 'reviewer');
            assert.equal(history.open, false);
            assert.equal(history.spin, false, '历史卡片不应有实时动画');
            assert.equal(history.progressHidden, true, '历史卡片不显示实时进度行');
            assert.ok(history.text.includes('子 Agent'), '历史卡片应显示「子 Agent」');
        });

        // ------------------------------------------------------------------
        // 2) Child write approval carries the subagent source line + prefix
        // ------------------------------------------------------------------
        await runCheck('child-approval:source-line-and-prefix', async () => {
            const started = await startUiRun('[[subagent-e2e:childwrite]] 子写文件');
            assert.ok(started.requestId, '未创建请求');
            const launch = await approveNext(20000);
            assert.equal(launch.tool, '启动子 Agent');
            const childApproval = await approveNext(20000);
            assert.ok(['写入文件', '编辑文件'].includes(childApproval.tool), '子审批卡工具名应为写文件: ' + JSON.stringify(childApproval));
            assert.ok(childApproval.source.includes('子 Agent「writer」（第 1 层）'), '子审批卡应显示来源行: ' + childApproval.source);
            assert.equal(childApproval.sourceName, 'writer');
            assert.ok(childApproval.summary.startsWith('子 Agent「writer」（第 1 层）请求执行：'), '审批摘要应带子 Agent 前缀: ' + childApproval.summary);
            const raw = await waitTerminal(started.requestId, 25000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '子写文件 run 应完成');
            assert.equal(terminal.data.finalText, 'PARENT-WRITE-DONE');
            await waitUiSaved(started.chatId, 'PARENT-WRITE-DONE');
            assert.equal(fs.readFileSync(path.join(workspaceDir, 'subagent-child.txt'), 'utf8'), 'CHILD-WRITE', '子 Agent 写入应落在同一工作区');
            const dom = await exec(`(() => {
                const card = document.querySelector('.agent-subagent-card');
                return card ? { status: card.dataset.status, text: card.textContent } : null;
            })()`);
            assert.ok(dom && dom.status === 'completed', '子写文件后卡片应为 completed: ' + JSON.stringify(dom));
        });

        // ------------------------------------------------------------------
        // 3) full-auto parent -> child card "标准（已收紧）" + tighten note
        // ------------------------------------------------------------------
        await runCheck('full-auto:tightened-card', async () => {
            // The authoritative grant must exist BEFORE the run starts so the
            // parent effective grade is full-auto; the renderer field alone can
            // never widen it (PA-B1). Create the chat first, grant, then send.
            const prepared = await exec(`(() => {
                state.chats = [];
                createNewChat(${JSON.stringify(workspaceId)});
                const chat = state.chats[0];
                chat.model = 'agent-subagent|agent-model';
                chat.workspaceId = ${JSON.stringify(workspaceId)};
                chat.permissionMode = 'full-auto';
                return { chatId: chat.id };
            })()`);
            permissionState.grantFullAuto(prepared.chatId, { workspaceId });
            const started = await exec(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(prepared.chatId)});
                messageInput.value = ${JSON.stringify('[[subagent-e2e:fullauto]] 全自动委派')};
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { chatId: chat.id, requestId: active.length ? active[0].requestId : null };
            })()`);
            assert.ok(started.requestId, '未创建请求');
            const launch = await approveNext(20000);
            assert.equal(launch.tool, '启动子 Agent');
            assert.ok(launch.requestedPermission.includes('全自动（已收紧为标准）'), '启动审批卡应显示收紧: ' + launch.requestedPermission);
            const raw = await waitTerminal(started.requestId, 25000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'full-auto run 应完成');
            assert.equal(terminal.data.permissionMode, 'full-auto');
            assert.equal(terminal.data.finalText, 'PARENT-FA-DONE');
            const events = agentEventsOf(raw);
            const startEvent = events.find(event => eventTypeOf(event) === 'agent-subagent-start');
            assert.ok(startEvent, '应有子启动事件');
            assert.equal(startEvent.permissionMode, 'standard');
            assert.equal(startEvent.permissionTightened, true);
            assert.equal(startEvent.parentPermissionMode, 'full-auto');
            await waitUiSaved(started.chatId, 'PARENT-FA-DONE');
            const dom = await exec(`(() => {
                const card = document.querySelector('.agent-subagent-card');
                if (!card) return null;
                return {
                    permission: card.dataset.permissionMode,
                    tightened: card.dataset.permissionTightened,
                    badge: card.querySelector('.agent-subagent-permission') ? card.querySelector('.agent-subagent-permission').textContent : '',
                    tightenedBadge: card.querySelector('.agent-subagent-tightened') ? card.querySelector('.agent-subagent-tightened').textContent : '',
                    tightenNote: card.querySelector('.agent-subagent-tighten-note') ? card.querySelector('.agent-subagent-tighten-note').textContent : '',
                    tightenNoteHidden: card.querySelector('.agent-subagent-tighten-note') ? card.querySelector('.agent-subagent-tighten-note').hidden : null
                };
            })()`);
            assert.ok(dom, '缺少子卡片');
            assert.equal(dom.permission, 'standard', '子卡片权限应为 standard');
            assert.equal(dom.tightened, 'true', '子卡片应标记已收紧');
            assert.equal(dom.badge, '标准');
            assert.equal(dom.tightenedBadge, '已收紧');
            assert.equal(dom.tightenNoteHidden, false, '父全自动时应显示收紧说明');
            assert.ok(dom.tightenNote.includes('父任务为全自动'), '收紧说明文案不符: ' + dom.tightenNote);
            permissionState.clearPermissionState(started.chatId);
        });

        // ------------------------------------------------------------------
        // 4) No delegation -> no empty card, no suffix
        // ------------------------------------------------------------------
        await runCheck('no-delegation:no-empty-card', async () => {
            const started = await startUiRun('[[subagent-e2e:plain]] 普通任务');
            assert.ok(started.requestId, '未创建请求');
            const raw = await waitTerminal(started.requestId, 25000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '普通 run 应完成');
            assert.equal(terminal.data.finalText, 'PARENT-PLAIN-DONE');
            await waitUiSaved(started.chatId, 'PARENT-PLAIN-DONE');
            const dom = await exec(`(() => ({
                cards: document.querySelectorAll('.agent-subagent-card').length,
                stats: document.querySelector('.agent-process-stats') ? document.querySelector('.agent-process-stats').textContent : ''
            }))()`);
            assert.equal(dom.cards, 0, '无子 Agent 时不应渲染子卡片');
            assert.equal(dom.stats.includes('子 Agent'), false, '无子 Agent 时 stats 不应带子 Agent 后缀: ' + dom.stats);
            // saved message has no subagents field
            const saved = await exec(`(() => {
                const chat = state.chats.find(c => c.id === ${JSON.stringify(started.chatId)});
                const last = (chat.messages || []).filter(m => m.role === 'assistant').pop();
                return last && last.agent ? Object.prototype.hasOwnProperty.call(last.agent, 'subagents') : null;
            })()`);
            assert.equal(saved, false, '无子 Agent 时 message.agent 不应有 subagents 字段');
        });

        // ------------------------------------------------------------------
        // 5) Settings page fields (5 fields + disabled when off)
        // ------------------------------------------------------------------
        await runCheck('settings:subagent-fields', async () => {
            const facts = await exec(`(() => {
                openSettings();
                const toggle = document.getElementById('agent-subagents-enabled');
                const concurrent = document.getElementById('agent-subagents-max-concurrent');
                const depth = document.getElementById('agent-subagents-max-depth');
                const maxSteps = document.getElementById('agent-subagents-max-steps');
                const budget = document.getElementById('agent-subagents-tool-budget');
                const disabledWhenOn = [concurrent, depth, maxSteps, budget].map(el => el && el.disabled);
                if (toggle) { toggle.checked = false; toggle.dispatchEvent(new Event('change')); }
                const disabledWhenOff = [concurrent, depth, maxSteps, budget].map(el => el && el.disabled);
                if (toggle) { toggle.checked = true; toggle.dispatchEvent(new Event('change')); }
                return {
                    exists: !!(toggle && concurrent && depth && maxSteps && budget),
                    values: [concurrent, depth, maxSteps, budget].map(el => el && el.value),
                    disabledWhenOn,
                    disabledWhenOff,
                    hint: document.getElementById('agent-subagents-hint') ? document.getElementById('agent-subagents-hint').textContent : '',
                    tokenNote: document.getElementById('agent-subagents-token-note') ? document.getElementById('agent-subagents-token-note').textContent : '',
                    toggleDescribedBy: toggle ? toggle.getAttribute('aria-describedby') : ''
                };
            })()`);
            assert.equal(facts.exists, true, '设置页缺少子 Agent 字段');
            assert.deepEqual(facts.values, ['2', '1', '12', '60']);
            assert.deepEqual(facts.disabledWhenOn, [false, false, false, false], '开启时数字输入应可用');
            assert.deepEqual(facts.disabledWhenOff, [true, true, true, true], '关闭时数字输入应禁用');
            assert.ok(facts.hint.includes('默认关闭'), 'hint 应说明默认关闭');
            assert.ok(facts.tokenNote.includes('父剩余'), '应有 token 预算说明');
            assert.equal(facts.toggleDescribedBy, 'agent-subagents-hint');
            // Save through the real IPC: subagents section persists.
            const saved = await exec(`(async () => {
                const payload = { ...state.settings, agent: { ...(state.settings.agent || {}), subagents: { enabled: true, maxConcurrent: 3, maxDepth: 2, subagentMaxSteps: 20, subagentToolCallBudget: 90 } } };
                return window.api.saveSettings(payload);
            })()`);
            assert.ok(saved === true || (saved && saved.ok === true), 'saveSettings 应成功: ' + JSON.stringify(saved));
            const stored = store.get('settings');
            assert.deepEqual(stored.agent.subagents, { enabled: true, maxConcurrent: 3, maxDepth: 2, subagentMaxSteps: 20, subagentToolCallBudget: 90 });
            // Restore defaults for cleanliness.
            const reset = await exec(`(async () => {
                const payload = { ...state.settings, agent: { ...(state.settings.agent || {}), subagents: { enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60 } } };
                return window.api.saveSettings(payload);
            })()`);
            assert.ok(reset === true || (reset && reset.ok === true));
        });

        // ------------------------------------------------------------------
        // 6) No leaks
        // ------------------------------------------------------------------
        await runCheck('no-leaks', async () => {
            await delay(250);
            assert.deepEqual(consoleErrors, [], 'renderer console errors: ' + consoleErrors.join(' | '));
            const residual = (global.activeStreamControllers || []).length;
            assert.equal(residual, 0, '运行结束后仍残留 activeStreamControllers: ' + residual);
        });

        console.log(JSON.stringify({ phase: 'agent-subagent', passed: passed.length, checks: passed, failures, requestCount }));
        const exitCode = failures.length ? 1 : 0;
        try { window?.destroy(); } catch (_) {}
        try { server?.closeAllConnections?.(); server?.close(); } catch (_) {}
        if (exitCode === 0) {
            try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        } else {
            console.error('临时目录保留以便排查: ' + baseDir);
        }
        app.exit(exitCode);
    } catch (error) {
        console.error('[FAIL] agent-subagent setup:', error && error.stack || error);
        try { window?.destroy(); } catch (_) {}
        try { server?.closeAllConnections?.(); server?.close(); } catch (_) {}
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
