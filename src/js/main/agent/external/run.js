// v2.2 M1: external agent request handler.
// Runs one `codex app-server` child process per request and streams the reply
// text (L1 profile). No step cards, no tool cards, no approval bridging — those
// are M2. Every event travels through the same agent emitter/envelope as the
// builtin loop, so the renderer needs no new channel.
'use strict';

const { getStore } = require('../../store');
const { createAgentEmitter } = require('../events');
const { getDefaultRunStore } = require('../session');
const permissionState = require('../permissionState');
const workspaces = require('../workspaces');
const loopRuntime = require('../loop');
const registry = require('./backendRegistry');
const probe = require('./probe');
const { createCodexAppServer } = require('./codexAppServer');

const MAX_EXTERNAL_RUNS = Number(process.env.CHAT_IN_ONE_EXTERNAL_MAX_RUNS) > 0
    ? Math.min(5, Math.max(1, Math.floor(Number(process.env.CHAT_IN_ONE_EXTERNAL_MAX_RUNS))))
    : 3;
const EXIT_GRACE_MS = 3000;
const IDLE_TIMEOUT_MS = (() => {
    const configured = Number(process.env.CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS);
    return configured > 0 && Number.isFinite(configured) ? configured : 180000;
})();
const MAX_NOTICE_TEXT = 600;

const activeExternalRuns = new Map(); // controller -> { controller, close }

function getActiveExternalRunCount() {
    return activeExternalRuns.size;
}

function readExternalEngineSettings() {
    try {
        const settings = getStore()?.get('settings');
        const external = settings && typeof settings.externalEngines === 'object' && settings.externalEngines ? settings.externalEngines : {};
        const codexCli = external.codexCli && typeof external.codexCli === 'object' ? external.codexCli : {};
        return { version: Number(external.version) || 1, codexCli };
    } catch (_) {
        return { version: 1, codexCli: {} };
    }
}

function truncateNotice(text) {
    const value = String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return value.length > MAX_NOTICE_TEXT ? value.slice(0, MAX_NOTICE_TEXT) + '…' : value;
}

// Previous codex thread for this chat, only when created in the same workspace
// (the authoritative source is the run header, not the chat-level cache).
function findPreviousThread(chatId, workspaceId, runStore) {
    if (!chatId) return null;
    try {
        for (const entry of runStore.listRuns({ chatId })) {
            const info = runStore.getRunInfo(entry.runId);
            if (!info || !info.header) continue;
            if (info.header.backend !== registry.CODEX_CLI) continue;
            const external = info.header.external;
            if (!external || !external.threadId) continue;
            const runWorkspaceId = info.header.workspace && info.header.workspace.id;
            if (workspaceId && runWorkspaceId !== workspaceId) continue;
            return external.threadId;
        }
    } catch (_) { /* ignore */ }
    return null;
}

function extractUserText(messages) {
    if (!Array.isArray(messages)) return '';
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!message || message.role !== 'user') continue;
        const content = message.content;
        if (typeof content === 'string') return content;
        if (content && typeof content === 'object' && typeof content.content === 'string') return content.content;
    }
    return '';
}

async function handleExternalAgentRequest(event, requestData = {}) {
    const data = requestData && typeof requestData === 'object' ? requestData : {};
    const { chatId, requestId, providerId, modelName } = data;
    const backendId = data.backend;
    const reply = (channel, payload = {}) => event.reply(channel, { chatId, requestId, providerId, modelName, ...payload });
    const emitter = createAgentEmitter(reply, { chatId, requestId, providerId, modelName });
    const controller = new AbortController();
    controller.requestId = requestId;
    controller.mode = 'external-agent';
    controller.chatId = typeof chatId === 'string' ? chatId : null;
    global.activeStreamControllers ||= [];
    global.activeStreamControllers.push(controller);

    const runStore = getDefaultRunStore();
    let run = null;
    let server = null;
    let releaseShutdown = () => {};
    let controllerAcquired = false;
    let terminalStatus = null;
    let terminalError = null;
    let endEmitted = false;
    let assistantText = '';
    let externalMeta = null;
    let idleTimer = null;
    let cancelled = false;

    const emitNotice = (code, message, level = 'warn', extra = {}) => {
        const notice = { level, code, message: truncateNotice(message), ...extra };
        emitter.emit('agent-notice', notice);
        if (run) { try { runStore.appendRecord(run.runId, { type: 'notice', ...notice }); } catch (_) { /* ignore */ } }
    };

    const emitTerminalError = (code, message) => {
        if (endEmitted) return;
        endEmitted = true;
        terminalStatus = 'error';
        terminalError = truncateNotice(message);
        emitter.emit('stream-error', {
            error: terminalError,
            code,
            backend: registry.CODEX_CLI,
            ...(externalMeta ? { external: externalMeta } : {}),
            ...(run ? { agentRunId: run.runId, agentStatus: 'error' } : {})
        });
    };

    const emitTerminalEnd = extra => {
        if (endEmitted) return;
        endEmitted = true;
        emitter.emit('stream-end', {
            backend: registry.CODEX_CLI,
            ...(externalMeta ? { external: externalMeta } : {}),
            ...(run ? { agentRunId: run.runId, agentStatus: terminalStatus || 'completed' } : {}),
            ...extra
        });
    };

    const clearIdleTimer = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
    const resetIdleTimer = () => {
        clearIdleTimer();
        if (IDLE_TIMEOUT_MS <= 0) return;
        idleTimer = setTimeout(() => {
            emitNotice('external_timeout', '外部引擎长时间没有响应，已中断本次任务。', 'warn');
            cancelled = true;
            try { controller.abort(); } catch (_) { /* ignore */ }
        }, IDLE_TIMEOUT_MS);
        if (typeof idleTimer.unref === 'function') idleTimer.unref();
    };

    try {
        // --- validation (no process is spawned until all of this passes) ---
        const backend = registry.getBackend(backendId);
        if (!backend) {
            emitTerminalError('external_backend_invalid', '未知的外部引擎：' + String(backendId || ''));
            return;
        }
        const engineSettings = readExternalEngineSettings();
        const codex = engineSettings.codexCli || {};
        const configured = typeof codex.executablePath === 'string' && !!codex.executablePath;
        const enabled = codex.enabled === true;
        const workspaceId = typeof data.workspaceId === 'string' ? data.workspaceId : '';
        const selection = registry.validateSelection({ backendId, enabled, configured, workspaceId });
        if (!selection.ok) {
            emitTerminalError(selection.code, selection.error);
            return;
        }
        const resolved = workspaces.resolveWorkspace(workspaceId);
        if (!resolved || !resolved.workspace) {
            emitTerminalError('external_workspace_required', '外部引擎需要可用的工作区目录：' + (resolved?.error || '工作区不可用'));
            return;
        }
        if (getActiveExternalRunCount() >= MAX_EXTERNAL_RUNS) {
            emitTerminalError('external_too_many_runs', '同时运行的外部引擎任务过多（上限 ' + MAX_EXTERNAL_RUNS + '），请稍后重试。');
            return;
        }
        if (!loopRuntime.acquireChatController(chatId, controller)) {
            emitTerminalError('external_chat_busy', '同一对话已有运行中的 Agent 任务，请等待其结束或停止后再试。');
            return;
        }
        controllerAcquired = true;

        // --- permission mapping: external never gets full-auto ---
        const requestedMode = data.permissionMode ?? permissionState.getPermissionState(chatId).mode;
        const mapped = registry.mapPermissionMode(backendId, requestedMode);
        const permissionMode = mapped.mode;
        if (mapped.unsupportedFullAuto) {
            emitNotice('external_full_auto_unsupported', '外部引擎不支持全自动权限，本次已按' + (permissionMode === 'readonly' ? '只读' : '标准') + '权限运行。', 'warn');
        } else if (mapped.unsupportedMode) {
            emitNotice('external_mode_downgraded', '外部引擎当前仅开放只读权限，本次已按只读权限运行。', 'warn');
        }

        // --- probe (cached 60s; no spawn of the app-server yet) ---
        const probeResult = await probe.probeExternalBackend(backendId, {
            settings: { ...engineSettings, codexCli: { ...codex, enabled } }
        });
        if (!probeResult.available) {
            emitTerminalError('external_unavailable', '外部引擎不可用：' + (probeResult.reason || 'unknown'));
            return;
        }
        if (probeResult.versionUnverified) {
            emitNotice('external_backend_version_unverified', '外部引擎版本 ' + probeResult.version + ' 与已验证基线不同，行为可能不一致。', 'info');
        }

        // --- run + process lifecycle ---
        const previousThreadId = findPreviousThread(chatId, workspaceId, runStore);
        let startedWith = previousThreadId ? 'thread/resume' : 'thread/start';
        controller.runId = null;

        const policy = registry.codexPolicyFor(permissionMode);
        let threadId = previousThreadId || null;
        let turnId = null;
        let turnCompleted = false;
        let turnStatus = null;
        let turnError = null;
        let wakeWait = null;

        server = createCodexAppServer({
            executablePath: codex.executablePath,
            cwd: resolved.workspace.path,
            onNotification: (method, params) => {
                resetIdleTimer();
                if (method === 'item/agentMessage/delta') {
                    const delta = params && typeof params.delta === 'string' ? params.delta : '';
                    if (delta) {
                        assistantText += delta;
                        emitter.emitText('stream-chunk', { content: delta, step: 1 });
                    }
                    return;
                }
                if (method === 'turn/started' && params && params.turn && params.turn.id) {
                    turnId = String(params.turn.id);
                    return;
                }
                if (method === 'turn/completed') {
                    if (params && params.turn && params.turn.id) turnId = String(params.turn.id);
                    turnCompleted = true;
                    turnStatus = params && params.turn && params.turn.status ? params.turn.status : 'completed';
                    if (params && params.turn && params.turn.error) turnError = params.turn.error;
                    if (wakeWait) wakeWait();
                    return;
                }
                if (method === 'thread/started' && params && params.thread && params.thread.id) {
                    threadId = String(params.thread.id);
                    return;
                }
                if (method === 'error' || method === 'warning' || method === 'configWarning') {
                    const message = (params && (params.message || (params.error && params.error.message))) || method;
                    emitNotice(method === 'configWarning' ? 'external_config_warning' : 'external_engine_notice', message, 'warn');
                }
            },
            onServerRequest: (method) => {
                // L1 has no approval UI: refuse everything the engine asks for.
                emitNotice('external_approval_unsupported', '外部引擎请求了需要审批的操作，当前版本不支持透传，已自动拒绝（' + truncateNotice(method) + '）。', 'warn');
                return { error: { code: -32601, message: 'chat-in-one external L1 does not support ' + method } };
            },
            onProtocolError: error => emitNotice('external_protocol_error', '外部引擎协议错误：' + (error?.message || error), 'warn'),
            onProcessError: error => emitNotice('external_process_error', '外部引擎进程错误：' + (error?.message || error), 'warn')
        });
        activeExternalRuns.set(controller, { controller, close: () => server.close(EXIT_GRACE_MS) });
        releaseShutdown = loopRuntime.registerExternalRunShutdown(() => {
            cancelled = true;
            try { controller.abort(); } catch (_) { /* ignore */ }
            // B1: the shutdown hook must finish the teardown itself (bounded),
            // so before-quit never leaves the child process tree running. The
            // quit budget is ~1.5s, so kill the tree directly instead of
            // waiting for turn/interrupt + a graceful exit.
            try { server.client.close('app-quit'); } catch (_) { /* ignore */ }
            return Promise.resolve(server.killTree()).catch(() => {});
        });

        emitter.emit('stream-start');
        resetIdleTimer();

        await server.initialize({ name: 'chat-in-one', version: '2.2.0' });

        const threadParams = { cwd: resolved.workspace.path, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox };
        if (typeof data.model === 'string' && data.model) threadParams.model = data.model;

        let threadResult = null;
        if (previousThreadId) {
            try {
                threadResult = await server.resumeThread({ threadId: previousThreadId, ...threadParams });
            } catch (_) {
                emitNotice('external_thread_resume_failed', '未能恢复上次的外部引擎会话，已开始新会话。', 'warn');
                threadResult = null;
            }
        }
        if (!threadResult) {
            if (previousThreadId) startedWith = 'thread/start';
            threadResult = await server.startThread(threadParams);
        }
        if (threadResult && threadResult.thread && threadResult.thread.id) threadId = String(threadResult.thread.id);
        if (!threadId) throw Object.assign(new Error('external_thread_missing'), { code: 'external_protocol_error' });

        const threadModel = (threadResult && (threadResult.model || (threadResult.thread && threadResult.thread.model))) || data.model || null;
        externalMeta = {
            threadId, level: backend.level, protocol: backend.protocol,
            model: threadModel, version: probeResult.version || null
        };
        // The run is created only once the thread id is known so the header can
        // carry the authoritative `external.threadId` used for resumption.
        run = runStore.createRun({
            chatId, requestId, providerId: providerId || '', modelName: modelName || '',
            workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
            startedAt: Date.now(), maxSteps: 1, mode: 'agent', permissionMode,
            backend: registry.CODEX_CLI,
            external: {
                backend: registry.CODEX_CLI, protocol: backend.protocol,
                threadId, model: threadModel || '', backendVersion: probeResult.version || '',
                level: backend.level, startedWith
            }
        });
        controller.runId = run.runId;
        runStore.appendRecord(run.runId, { type: 'step-start', step: 1 });
        emitNotice('external_backend_ready', '外部引擎已就绪：' + backend.name + ' ' + (probeResult.version || ''), 'info', { threadId, startedWith });
        emitNotice('external_l1_notice', '外部引擎自行管理工具与权限，本客户端不展示其步骤与审批。', 'warn');
        emitter.emit('agent-run-start', {
            runId: run.runId,
            workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
            maxSteps: null,
            permissionMode,
            backend: registry.CODEX_CLI,
            external: { level: backend.level, protocol: backend.protocol, threadId, model: threadModel, version: probeResult.version || null }
        });

        const userText = extractUserText(data.messages);
        if (!userText) throw Object.assign(new Error('外部引擎请求缺少用户消息'), { code: 'external_invalid_request' });
        const turnResult = await server.startTurn({
            threadId,
            input: [{ type: 'text', text: userText }],
            cwd: resolved.workspace.path,
            approvalPolicy: policy.approvalPolicy,
            sandboxPolicy: policy.sandboxPolicy
        });
        if (turnResult && turnResult.turn && turnResult.turn.id) turnId = String(turnResult.turn.id);

        // Wait for the turn terminal notification, process exit, or cancel.
        await new Promise(resolve => {
            if (turnCompleted || controller.signal.aborted) { resolve(); return; }
            let settled = false;
            const finish = () => { if (settled) return; settled = true; wakeWait = null; resolve(); };
            wakeWait = finish;
            controller.signal.addEventListener('abort', finish, { once: true });
            server.host.exited.then(finish).catch(finish);
        });
        clearIdleTimer();
        emitter.flush();

        if (cancelled || controller.signal.aborted) {
            terminalStatus = 'cancelled';
            // Real codex requires threadId + turnId for turn/interrupt; without a
            // turn id there is nothing to interrupt (closing the process is enough).
            if (turnId) await server.interruptTurn({ threadId, turnId });
            recordAssistant(runStore, run.runId, assistantText);
            try { runStore.appendRecord(run.runId, { type: 'step-end', step: 1, finishReason: 'interrupted', toolCallCount: 0 }); } catch (_) { /* ignore */ }
            emitTerminalEnd({ cancelled: true });
        } else if (turnCompleted && turnStatus === 'completed') {
            terminalStatus = 'completed';
            recordAssistant(runStore, run.runId, assistantText);
            try { runStore.appendRecord(run.runId, { type: 'step-end', step: 1, finishReason: 'stop', toolCallCount: 0 }); } catch (_) { /* ignore */ }
            emitTerminalEnd({ finalText: assistantText });
        } else if (turnCompleted && turnStatus === 'interrupted') {
            terminalStatus = 'cancelled';
            emitTerminalEnd({ cancelled: true });
        } else if (turnCompleted && turnStatus === 'failed') {
            emitTerminalError('external_turn_failed', (turnError && (turnError.message || turnError.codexErrorInfo)) || '外部引擎执行失败');
        } else if (server.exitInfo) {
            emitTerminalError('external_process_exited', '外部引擎进程提前退出（code=' + server.exitInfo.code + '）。');
        } else {
            emitTerminalError('external_timeout', '外部引擎未返回终态。');
        }
    } catch (error) {
        clearIdleTimer();
        emitter.flush();
        if (cancelled || controller.signal.aborted) {
            terminalStatus = 'cancelled';
            emitTerminalEnd({ cancelled: true });
        } else {
            emitTerminalError(error?.code || 'external_error', error?.message || String(error));
        }
    } finally {
        clearIdleTimer();
        if (server) {
            try { await server.close(EXIT_GRACE_MS); } catch (_) {
                try { await server.killTree(); } catch (__) { /* ignore */ }
            }
        }
        releaseShutdown();
        activeExternalRuns.delete(controller);
        global.activeStreamControllers = (global.activeStreamControllers || []).filter(item => item !== controller);
        if (run) {
            if (!endEmitted) emitTerminalEnd({});
            try {
                runStore.finishRun(run.runId, {
                    status: terminalStatus || 'error',
                    ...(terminalError ? { error: terminalError } : {}),
                    ...(assistantText ? { finalText: assistantText } : {})
                });
            } catch (error) { console.error('Failed to finish external run:', error?.message || error); }
        }
        if (controllerAcquired) loopRuntime.releaseChatController(chatId, controller);
    }
}

function recordAssistant(runStore, runId, text) {
    if (!text) return;
    try { runStore.appendRecord(runId, { type: 'assistant', step: 1, content: text, toolCalls: [] }); }
    catch (_) { /* ignore */ }
}

module.exports = {
    handleExternalAgentRequest,
    getActiveExternalRunCount,
    readExternalEngineSettings,
    MAX_EXTERNAL_RUNS,
    IDLE_TIMEOUT_MS
};
