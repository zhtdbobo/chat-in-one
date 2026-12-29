// v2.2 M1 / v2.3 M5: external agent request handler.
// Runs one child process per request: `codex app-server` (codex-cli) or an ACP
// agent such as `dsh --profile acp` (dsh-acp). Every event travels through the
// same agent emitter/envelope as the builtin loop, so the renderer needs no
// new channel.
'use strict';

const path = require('node:path');
const { getStore } = require('../../store');
const { createAgentEmitter } = require('../events');
const { getDefaultRunStore } = require('../session');
const permissionState = require('../permissionState');
const workspaces = require('../workspaces');
const loopRuntime = require('../loop');
const registry = require('./backendRegistry');
const probe = require('./probe');
const { createCodexAppServer } = require('./codexAppServer');
const { createAcpClient } = require('./acpClient');
const { createEventMap } = require('./eventMap');
const { createApprovalBridge } = require('./approvalBridge');
const { createAcpAdapter } = require('./acpAdapter');
const { buildMinimalEnvironment } = require('./processHost');

const MAX_EXTERNAL_RUNS = Number(process.env.CHAT_IN_ONE_EXTERNAL_MAX_RUNS) > 0
    ? Math.min(5, Math.max(1, Math.floor(Number(process.env.CHAT_IN_ONE_EXTERNAL_MAX_RUNS))))
    : 3;
const EXIT_GRACE_MS = 3000;
const IDLE_TIMEOUT_MS = (() => {
    const configured = Number(process.env.CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS);
    return configured > 0 && Number.isFinite(configured) ? configured : 180000;
})();
const MAX_NOTICE_TEXT = 600;
const MAX_CONSECUTIVE_BAD_LINES = 20; // R6
const MAX_MODEL_LENGTH = 100; // S4
const MAX_THREAD_ID_LENGTH = 200; // S4

const activeExternalRuns = new Map(); // controller -> { controller }

function getActiveExternalRunCount() {
    return activeExternalRuns.size;
}

function readExternalEngineSettings() {
    try {
        const settings = getStore()?.get('settings');
        const external = settings && typeof settings.externalEngines === 'object' && settings.externalEngines ? settings.externalEngines : {};
        const codexCli = external.codexCli && typeof external.codexCli === 'object' ? external.codexCli : {};
        const dshAcp = external.dshAcp && typeof external.dshAcp === 'object' ? external.dshAcp : {};
        return { version: Number(external.version) || 1, codexCli, dshAcp };
    } catch (_) {
        return { version: 1, codexCli: {}, dshAcp: {} };
    }
}

// v2.3 M5: engine entry for a backend id (settings key codexCli / dshAcp).
function engineEntryFor(engineSettings, backendId) {
    const key = backendId === registry.DSH_ACP ? 'dshAcp' : 'codexCli';
    const entry = engineSettings && engineSettings[key] && typeof engineSettings[key] === 'object' ? engineSettings[key] : {};
    return { key, executablePath: typeof entry.executablePath === 'string' ? entry.executablePath : '', enabled: entry.enabled === true };
}

// R2/L8: main-process view of the stored chat's backend (authoritative).
// Returns { found, backend } — `backend` is an external backend id or 'builtin'.
function readStoredChatBackend(chatId) {
    if (typeof chatId !== 'string' || !chatId) return { found: false, backend: 'builtin' };
    try {
        const chats = getStore()?.get('chats');
        if (!Array.isArray(chats)) return { found: false, backend: 'builtin' };
        const chat = chats.find(item => item && item.id === chatId);
        if (!chat) return { found: false, backend: 'builtin' };
        return { found: true, backend: registry.isExternalBackend(chat.backend) ? chat.backend : 'builtin' };
    } catch (_) {
        return { found: false, backend: 'builtin' };
    }
}

function truncateNotice(text) {
    // S5: strip C0 controls and line/paragraph separators (U+2028/U+2029).
    const value = String(text == null ? '' : text).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim();
    return value.length > MAX_NOTICE_TEXT ? value.slice(0, MAX_NOTICE_TEXT) + '…' : value;
}

// R13: never leak the configured executable path (or the user's home dir)
// into renderer-visible notices / stream-error text / run records.
function sanitizeErrorText(text, executablePath = '', workspacePath = '') {
    let out = String(text == null ? '' : text);
    if (executablePath) {
        const variants = new Set([executablePath, executablePath.replace(/\\/g, '/'), executablePath.replace(/\//g, '\\')]);
        for (const variant of variants) {
            if (variant && variant.length > 3) out = out.split(variant).join('<external-engine>');
        }
        try {
            const dir = path.dirname(executablePath);
            const normalizedDir = dir.replace(/[\\/]+$/, '');
            const workspace = String(workspacePath || '').replace(/[\\/]+$/, '');
            const dirIsWorkspaceOrAncestor = !!workspace && !!normalizedDir && (
                workspace.toLowerCase() === normalizedDir.toLowerCase()
                || workspace.toLowerCase().startsWith(normalizedDir.toLowerCase() + path.sep)
            );
            if (normalizedDir && normalizedDir.length > 3 && !dirIsWorkspaceOrAncestor) {
                out = out.split(normalizedDir).join('<external-engine>');
                out = out.split(normalizedDir.replace(/\\/g, '/')).join('<external-engine>');
            }
        } catch (_) { /* ignore */ }
    }
    out = out.replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gi, '%USERPROFILE%');
    out = out.replace(/[A-Za-z]:\/Users\/[^/\s"']+/gi, '%USERPROFILE%');
    return out;
}

function sanitizeModelInput(value) {
    if (typeof value !== 'string' || !value) return '';
    return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, '').trim().slice(0, MAX_MODEL_LENGTH);
}

// Previous thread/session for this chat, only when created in the same
// workspace and on the same backend (authoritative source: the run header).
function findPreviousUsageBaseline(chatId, workspaceId, runStore, backendId = registry.CODEX_CLI) {
    if (!chatId) return null;
    try {
        for (const entry of runStore.listRuns({ chatId })) {
            const info = runStore.getRunInfo(entry.runId);
            if (!info || !info.header) continue;
            if (info.header.backend !== backendId) continue;
            const external = info.header.external;
            if (!external || !external.threadId) continue;
            const runWorkspaceId = info.header.workspace && info.header.workspace.id;
            if (workspaceId && runWorkspaceId !== workspaceId) continue;
            // D3: prefer the thread-absolute total; "usageTotal" is only this
            // run's delta and cannot serve as the next baseline after resumes.
            const usage = info.end && (info.end.usageAbsolute || info.end.usageTotal);
            return usage && typeof usage === 'object' ? usage : null;
        }
    } catch (_) { /* ignore */ }
    return null;
}

function findPreviousThread(chatId, workspaceId, runStore, backendId = registry.CODEX_CLI) {
    if (!chatId) return null;
    try {
        for (const entry of runStore.listRuns({ chatId })) {
            const info = runStore.getRunInfo(entry.runId);
            if (!info || !info.header) continue;
            if (info.header.backend !== backendId) continue;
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
    let workspaceAcquired = false;
    let workspaceRunToken = null;
    let terminalStatus = null;
    let terminalError = null;
    let endEmitted = false;
    let assistantText = '';
    let externalMeta = null;
    let idleTimer = null;
    let cancelled = false;
    // Hoisted so early failures and the catch block can still record a run
    // (L5) and sanitize errors (R13).
    let backend = null;
    let resolved = null;
    let permissionMode = null;
    let probeResult = null;
    let executablePath = '';
    let threadId = null;
    let startedWith = null;
    let fatalError = null; // R6/R7: protocol/process fatal failure (not a user cancel)
    let badLineCount = 0;
    let turnStarted = false;
    let eventMap = null;
    let approvalBridge = null;
    let acpAdapter = null;
    const seenUnknownNotifications = new Set();

    const sanitize = text => sanitizeErrorText(text, executablePath, resolved?.workspace?.path || '');
    const backendName = () => (backend && backend.name) || '外部引擎';

    const emitNotice = (code, message, level = 'warn', extra = {}) => {
        const notice = { level, code, message: sanitize(truncateNotice(message)), ...extra };
        emitter.emit('agent-notice', notice);
        if (run) { try { runStore.appendRecord(run.runId, { type: 'notice', ...notice }); } catch (_) { /* ignore */ } }
    };

    const emitTerminalError = (code, message) => {
        if (endEmitted) return;
        endEmitted = true;
        terminalStatus = 'error';
        terminalError = sanitize(truncateNotice(message));
        emitter.emit('stream-error', {
            error: terminalError,
            code,
            backend: backendId,
            ...(externalMeta ? { external: externalMeta } : {}),
            ...(run ? { agentRunId: run.runId, agentStatus: 'error' } : {})
        });
    };

    const emitTerminalEnd = extra => {
        if (endEmitted) return;
        endEmitted = true;
        emitter.emit('stream-end', {
            backend: backendId,
            ...(externalMeta ? { external: { ...externalMeta, usageAccounting: 'thread-delta' } } : {}),
            ...(run ? { agentRunId: run.runId, agentStatus: terminalStatus || 'completed' } : {}),
            ...extra
        });
    };

    // R6: a protocol/process failure ends the run with an explicit error (not
    // a silent notice + idle timeout). Abort unblocks any pending RPC/wait.
    const failFatal = (code, message) => {
        if (!fatalError) fatalError = { code, message: sanitize(message) };
        try { controller.abort(); } catch (_) { /* ignore */ }
    };

    // R7: check for cancellation at every async boundary before spawning or
    // sending another request to the engine.
    const throwIfAborted = () => {
        if (controller.signal.aborted) {
            throw Object.assign(new Error('external_cancelled'), { code: 'external_cancelled' });
        }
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

    // L5: early failures (initialize / thread/start) still get a run record so
    // the failure is visible in run history and attached to the error message.
    const ensureEarlyRun = () => {
        if (run || !backend || !resolved || !resolved.workspace || !permissionMode || !probeResult) return;
        try {
            run = runStore.createRun({
                chatId, requestId, providerId: providerId || '', modelName: modelName || '',
                workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
                startedAt: Date.now(), maxSteps: 1, mode: 'agent', permissionMode,
                backend: backendId,
                external: {
                    backend: backendId, protocol: backend.protocol,
                    threadId: threadId ? String(threadId).slice(0, MAX_THREAD_ID_LENGTH) : '',
                    model: sanitizeModelInput(data.model),
                    backendVersion: probeResult?.version || '',
                    level: backend.level, startedWith: startedWith || (backend.protocol === 'acp' ? 'session/new' : 'thread/start')
                }
            });
            controller.runId = run.runId;
        } catch (_) { run = null; }
    };

    try {
        // --- validation (no process is spawned until all of this passes) ---
        backend = registry.getBackend(backendId);
        if (!backend) {
            emitTerminalError('external_backend_invalid', '未知的外部引擎：' + String(backendId || ''));
            return;
        }
        // R2: the stored chat's backend is authoritative for an existing chat.
        // A builtin chat can never trigger an external process via a forged
        // request (and ipc.js routes external chats back to the external handler).
        const storedChat = readStoredChatBackend(chatId);
        if (storedChat.found && storedChat.backend !== backendId) {
            emitTerminalError('external_backend_mismatch', '该对话当前不是外部引擎对话，已拒绝启动外部引擎。');
            return;
        }
        const engineSettings = readExternalEngineSettings();
        const engine = engineEntryFor(engineSettings, backendId);
        const configured = !!engine.executablePath;
        const enabled = engine.enabled === true;
        executablePath = configured ? engine.executablePath : '';
        const workspaceId = typeof data.workspaceId === 'string' ? data.workspaceId : '';
        const selection = registry.validateSelection({ backendId, enabled, configured, workspaceId });
        if (!selection.ok) {
            emitTerminalError(selection.code, selection.error);
            return;
        }
        resolved = workspaces.resolveWorkspace(workspaceId);
        if (!resolved || !resolved.workspace) {
            emitTerminalError('external_workspace_required', '外部引擎需要可用的工作区目录：' + (resolved?.error || '工作区不可用'));
            return;
        }
        // R1: reserve the concurrency slot and the chat controller before the
        // first await (probe/spawn), so N concurrent requests cannot all pass
        // the limit check during the probe/initialize window.
        if (getActiveExternalRunCount() >= MAX_EXTERNAL_RUNS) {
            emitTerminalError('external_too_many_runs', '同时运行的外部引擎任务过多（上限 ' + MAX_EXTERNAL_RUNS + '），请稍后重试。');
            return;
        }
        if (!loopRuntime.acquireChatController(chatId, controller)) {
            emitTerminalError('external_chat_busy', '同一对话已有运行中的 Agent 任务，请等待其结束或停止后再试。');
            return;
        }
        controllerAcquired = true;
        activeExternalRuns.set(controller, { controller });
        // B1 + R1: register the shutdown hook together with the reservation so
        // a quit/stop during probe/initialize still aborts this controller
        // (server may be null until the app-server is spawned).
        releaseShutdown = loopRuntime.registerExternalRunShutdown(() => {
            cancelled = true;
            try { controller.abort(); } catch (_) { /* ignore */ }
            if (!server) return;
            // The quit budget is ~1.5s: kill the tree directly instead of
            // waiting for turn/interrupt + a graceful exit.
            try { server.client.close('app-quit'); } catch (_) { /* ignore */ }
            return Promise.resolve(server.killTree()).catch(() => {});
        });
        // R9: mark the workspace busy so removeWorkspace is refused mid-run.
        workspaceRunToken = 'external:' + String(requestId || chatId || controller.chatId || 'run');
        try { workspaces.acquireWorkspace(workspaceId, workspaceRunToken); workspaceAcquired = true; } catch (_) { workspaceAcquired = false; }

        // --- permission mapping: external never gets full-auto, and the
        // renderer can never widen the main-process authoritative grade (R3) ---
        const authoritative = permissionState.getEffectiveAuthoritativeState(chatId, workspaceId);
        const requestedRaw = typeof data.permissionMode === 'string' && permissionState.MODES.includes(data.permissionMode)
            ? data.permissionMode : authoritative.mode;
        const stricterMode = permissionState.stricterPermissionMode(authoritative.mode, requestedRaw);
        const mapped = registry.mapPermissionMode(backendId, stricterMode);
        permissionMode = mapped.mode;
        if (requestedRaw === 'full-auto' || mapped.unsupportedFullAuto) {
            emitNotice('external_full_auto_unsupported', '外部引擎不支持全自动权限，本次已按' + (permissionMode === 'readonly' ? '只读' : '标准') + '权限运行。', 'warn');
        } else if (mapped.unsupportedMode) {
            emitNotice('external_mode_downgraded', '外部引擎当前仅开放只读权限，本次已按只读权限运行。', 'warn');
        }
        if (stricterMode !== requestedRaw && requestedRaw !== 'full-auto') {
            emitNotice('external_permission_clamped', '权限档已按主进程更严格的设置运行（' + (stricterMode === 'readonly' ? '只读' : stricterMode === 'standard' ? '标准' : '全自动') + '）。', 'warn');
        }

        // S1: reject an empty user message before probing/spawning anything.
        const userText = extractUserText(data.messages);
        if (!userText) throw Object.assign(new Error('外部引擎请求缺少用户消息'), { code: 'external_invalid_request' });

        throwIfAborted();
        // --- probe (cached 60s; no spawn of the app-server yet) ---
        probeResult = await probe.probeExternalBackend(backendId, {
            settings: { ...engineSettings, [engine.key]: { ...engine, enabled } }
        });
        throwIfAborted();
        if (!probeResult.available) {
            emitTerminalError('external_unavailable', '外部引擎不可用：' + (probeResult.reason || 'unknown'));
            return;
        }
        if (probeResult.versionUnverified) {
            emitNotice('external_backend_version_unverified', '外部引擎版本 ' + probeResult.version + ' 与已验证基线不同，行为可能不一致。', 'info');
        }

        // --- run + process lifecycle ---
        const previousThreadId = findPreviousThread(chatId, workspaceId, runStore, backendId);
        startedWith = previousThreadId
            ? (backend.protocol === 'acp' ? 'session/resume' : 'thread/resume')
            : (backend.protocol === 'acp' ? 'session/new' : 'thread/start');
        controller.runId = null;
        threadId = previousThreadId || null;
        let wakeWait = null;

        if (backend.protocol === 'acp') {
            // ================= v2.3 M5: ACP (DSH) path =================
            acpAdapter = createAcpAdapter({
                emitter,
                requestId,
                workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
                getRunId: () => (run ? run.runId : null),
                getPermissionMode: () => permissionMode,
                isRunActive: () => !endEmitted && !controller.signal.aborted && !!run,
                appendRecord: record => { if (run) { try { runStore.appendRecord(run.runId, record); } catch (_) { /* ignore */ } } },
                emitNotice: (code, message, level) => emitNotice(code, message, level || 'warn')
            });
            throwIfAborted();
            server = createAcpClient({
                executablePath,
                args: backend.args,
                cwd: resolved.workspace.path,
                env: buildMinimalEnvironment(),
                backendId,
                onMessage: () => { badLineCount = 0; },
                onBadLine: () => {
                    badLineCount += 1;
                    if (badLineCount === 1) {
                        emitNotice('external_protocol_bad_line', '外部引擎输出了无法解析的数据行，已忽略并继续。', 'warn');
                    }
                    if (badLineCount >= MAX_CONSECUTIVE_BAD_LINES) {
                        failFatal('external_protocol_error', '外部引擎连续输出无法解析的数据，已终止本次任务。');
                    }
                },
                onNotification: (method, params) => {
                    resetIdleTimer();
                    if (method === 'session/update') { acpAdapter.handleUpdate(method, params); return; }
                    const methodKey = String(method || 'unknown').slice(0, 120);
                    if (!seenUnknownNotifications.has(methodKey)) {
                        seenUnknownNotifications.add(methodKey);
                        emitNotice('external_unknown_event', '外部引擎返回了未识别的通知：' + methodKey, 'info');
                    }
                },
                onServerRequest: (method, params) => {
                    if (method === 'session/request_permission') return acpAdapter.handlePermissionRequest(params);
                    return { error: { code: -32601, message: 'chat-in-one external does not support ' + String(method || '').slice(0, 120) } };
                },
                onProtocolError: error => failFatal('external_protocol_error', '外部引擎协议错误：' + (error?.message || error)),
                onProcessError: error => {
                    if (error && error.code === 'external_protocol_line_too_long') {
                        failFatal('external_protocol_error', '外部引擎输出超过单行上限，已终止本次任务。');
                    } else {
                        failFatal('external_process_error', '外部引擎进程错误：' + (error?.message || error));
                    }
                }
            });
            controller.signal.addEventListener('abort', () => {
                if (!turnStarted) {
                    try { server.client.close('cancelled'); } catch (_) { /* ignore */ }
                }
            }, { once: true });

            emitter.emit('stream-start');
            resetIdleTimer();

            throwIfAborted();
            await server.initialize({ name: 'chat-in-one', version: '2.3.0' });
            throwIfAborted();
            // DSH's ACP authenticate resolves immediately; ignore failures so a
            // server that does not implement it still works.
            await server.authenticate();
            throwIfAborted();

            const sessionParams = { cwd: resolved.workspace.path, mcpServers: [] };
            let sessionResult = null;
            if (previousThreadId) {
                try {
                    sessionResult = await server.resumeSession({ sessionId: previousThreadId, ...sessionParams });
                } catch (_) {
                    throwIfAborted();
                    emitNotice('external_thread_resume_failed', '未能恢复上次的外部引擎会话，已开始新会话。', 'warn');
                    sessionResult = null;
                }
            }
            if (!sessionResult) {
                if (previousThreadId) startedWith = 'session/new';
                throwIfAborted();
                sessionResult = await server.newSession(sessionParams);
            }
            throwIfAborted();
            threadId = sessionResult && sessionResult.sessionId ? String(sessionResult.sessionId).slice(0, MAX_THREAD_ID_LENGTH) : threadId;
            if (!threadId) throw Object.assign(new Error('external_thread_missing'), { code: 'external_protocol_error' });

            externalMeta = {
                threadId, level: backend.level, protocol: backend.protocol,
                model: null, version: probeResult.version || null, tokenDelta: false
            };
            run = runStore.createRun({
                chatId, requestId, providerId: providerId || '', modelName: modelName || '',
                workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
                startedAt: Date.now(), maxSteps: 1, mode: 'agent', permissionMode,
                backend: backendId,
                external: {
                    backend: backendId, protocol: backend.protocol,
                    threadId, model: '', backendVersion: probeResult.version || '',
                    level: backend.level, startedWith
                }
            });
            controller.runId = run.runId;
            emitNotice('external_backend_ready', '外部引擎已就绪：' + backendName() + ' ' + (probeResult.version || ''), 'info', { threadId, startedWith });
            if (backend.capabilities && backend.capabilities.tokenDelta === false) {
                emitNotice('external_no_token_delta', '外部引擎以已提交消息块输出，非逐字流式。', 'info');
            }
            emitter.emit('agent-run-start', {
                runId: run.runId,
                workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
                maxSteps: null,
                permissionMode,
                backend: backendId,
                external: {
                    level: backend.level, protocol: backend.protocol, threadId, model: null,
                    version: probeResult.version || null, tokenDelta: false
                }
            });
            // Start the single ACP step (the adapter emits agent-step-start /
            // step-start; updates may be sparse so the step exists for the prompt).
            // Use DSH's configured model (or its logged-in account model) rather
            // than blindly accepting the ACP bundle's hardcoded official default.
            const acpModelSelect = require('./acpModelSelect');
            let sessionConfigOptions = (sessionResult && Array.isArray(sessionResult.configOptions)) ? sessionResult.configOptions : null;
            let triedValues = [];
            let appliedModel = null;
            const applyModelOption = async option => {
                if (!option || triedValues.includes(option.value)) return false;
                triedValues.push(option.value);
                try {
                    const res = await server.client.request('session/set_config_option', {
                        sessionId: threadId, configId: option.configId || 'model', value: option.value
                    }, 10000);
                    if (res && Array.isArray(res.configOptions)) sessionConfigOptions = res.configOptions;
                    appliedModel = option.name;
                    return true;
                } catch (_) { return false; }
            };
            try {
                let dshDefault = null;
                const os = require('node:os');
                const pathMod = require('node:path');
                for (const prof of ['desktop', 'acp']) {
                    try {
                        const p = pathMod.join(os.homedir(), '.dsh', 'profiles', prof, 'cordis.patch.yml');
                        if (require('node:fs').existsSync(p)) {
                            dshDefault = acpModelSelect.parseDefaultModelFromPatchText(require('node:fs').readFileSync(p, 'utf8'));
                            if (dshDefault) break;
                        }
                    } catch (_) {}
                }
                const initial = acpModelSelect.chooseInitialAcpModel(sessionConfigOptions, dshDefault);
                if (initial && await applyModelOption(initial)) {
                    emitNotice('dsh_model_selected', 'DSH 使用模型：' + initial.name, 'info');
                }
            } catch (_) { /* keep default route if model config unsupported */ }

            acpAdapter.startStep();

            throwIfAborted();
            turnStarted = true;
            let promptResult = null;
            let promptError = null;
            let promptPromise = Promise.resolve();
            const runPromptOnce = async () => {
                promptResult = null;
                promptError = null;
                promptPromise = server.prompt({ sessionId: threadId, prompt: [{ type: 'text', text: userText }] })
                    .then(result => { promptResult = result; acpAdapter.handlePromptResult(result); if (wakeWait) wakeWait(); })
                    .catch(error => { promptError = error; if (wakeWait) wakeWait(); });
                await new Promise(resolve => {
                    if (promptResult || promptError || controller.signal.aborted) { resolve(); return; }
                    let settled = false;
                    const finish = () => { if (settled) return; settled = true; wakeWait = null; resolve(); };
                    wakeWait = finish;
                    controller.signal.addEventListener('abort', finish, { once: true });
                    server.host.exited.then(finish).catch(finish);
                });
                clearIdleTimer();
                emitter.flush();
                promptPromise.catch(() => {});
            };
            await runPromptOnce();
            // If default official API route lacked an API key (and no partial text
            // was emitted yet), retry once with another available DSH model option.
            if (promptError && !controller.signal.aborted && acpModelSelect.isMissingApiKeyError(promptError)
                && !(acpAdapter.state && acpAdapter.state.assistantText)) {
                const candidates = acpModelSelect.buildModelRetryCandidates(sessionConfigOptions, [...triedValues, modelPlanCurrent(sessionConfigOptions)]);
                for (const cand of candidates) {
                    if (controller.signal.aborted || !(await applyModelOption(cand))) continue;
                    emitNotice('dsh_model_fallback', '当前模型缺少 API Key，已切换为 DSH 可用模型「' + cand.name + '」重试', 'info');
                    await runPromptOnce();
                    if (!promptError) break;
                }
            }
            function modelPlanCurrent(opts) {
                const m = acpModelSelect.flattenAcpModelOptions(opts);
                return m ? m.currentValue : '';
            }
            // Prevent unhandled rejection when the prompt settles after cancel.
            promptPromise.catch(() => {});

            assistantText = acpAdapter.state.assistantText;
            if (fatalError) {
                if (typeof requestId === 'string' && requestId) { try { require('../approvals').cancelRunApprovals(requestId); } catch (_) { /* ignore */ } }
                acpAdapter.emitStepEnd('error');
                acpAdapter.ensureAssistantRecord();
                emitTerminalError(fatalError.code, fatalError.message);
            } else if (cancelled || controller.signal.aborted) {
                terminalStatus = 'cancelled';
                if (typeof requestId === 'string' && requestId) { try { require('../approvals').cancelRunApprovals(requestId); } catch (_) { /* ignore */ } }
                try { await server.cancel(threadId); } catch (_) { /* ignore */ }
                acpAdapter.emitStepEnd('interrupted');
                acpAdapter.ensureAssistantRecord();
                emitTerminalEnd({ cancelled: true });
            } else if (promptError) {
                acpAdapter.emitStepEnd('error');
                acpAdapter.ensureAssistantRecord();
                const rpcDetail = promptError.rpcMessage ? String(promptError.rpcMessage).slice(0, 600) : (promptError.message || '外部引擎执行失败');
                const withRpcCode = promptError.rpcCode !== undefined && promptError.rpcCode !== null
                    ? rpcDetail + '（RPC ' + String(promptError.rpcCode) + '）' : rpcDetail;
                emitTerminalError(promptError.code || 'external_turn_failed', withRpcCode);
            } else if (!promptResult) {
                // Process exited (or the transport closed) before the prompt
                // resolved: the turn never produced a stop reason.
                acpAdapter.emitStepEnd('error');
                acpAdapter.ensureAssistantRecord();
                if (server.exitInfo) {
                    emitTerminalError('external_process_exited', '外部引擎进程提前退出（code=' + server.exitInfo.code + '）。');
                } else {
                    emitTerminalError('external_timeout', '外部引擎未返回终态。');
                }
            } else {
                const stopReason = acpAdapter.state.stopReason || 'end_turn';
                if (stopReason === 'cancelled') {
                    terminalStatus = 'cancelled';
                    acpAdapter.emitStepEnd('interrupted');
                    acpAdapter.ensureAssistantRecord();
                    emitTerminalEnd({ cancelled: true });
                } else {
                    terminalStatus = 'completed';
                    if (stopReason === 'max_tokens') {
                        emitNotice('external_turn_truncated', '外部引擎达到输出上限，回答可能不完整。', 'warn');
                    }
                    acpAdapter.emitStepEnd(stopReason === 'max_tokens' ? 'length' : 'stop');
                    acpAdapter.ensureAssistantRecord();
                    emitTerminalEnd({
                        finalText: assistantText,
                        ...(acpAdapter.state.usageTotal ? { usageTotal: acpAdapter.state.usageTotal } : {})
                    });
                }
            }
            return;
        }

        // ================= Codex CLI (codex app-server) path =================
        const policy = registry.codexPolicyFor(permissionMode);
        eventMap = createEventMap({
            emitter,
            getRunId: () => (run ? run.runId : null),
            appendRecord: record => { if (run) { try { runStore.appendRecord(run.runId, record); } catch (_) { /* ignore */ } } },
            workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
            emitNotice: (code, message, level) => emitNotice(code, message, level || 'warn'),
            onTurnCompleted: () => { if (wakeWait) wakeWait(); },
            // AC-15: usage is the delta against the previous same-thread run.
            usageBaseline: previousThreadId ? findPreviousUsageBaseline(chatId, workspaceId, runStore, backendId) : null
        });
        approvalBridge = createApprovalBridge({
            emitter,
            requestId,
            workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
            itemCache: eventMap.getItemCache(),
            getRunId: () => (run ? run.runId : null),
            getPermissionMode: () => permissionMode,
            // M2-S4: no card after the run emitted its terminal event.
            isRunActive: () => !endEmitted && !controller.signal.aborted && !!run,
            appendRecord: record => { if (run) { try { runStore.appendRecord(run.runId, record); } catch (_) { /* ignore */ } } },
            emitNotice: (code, message, level) => emitNotice(code, message, level || 'warn'),
            onDecision: (callId, decision) => eventMap.handleApprovalDecision(callId, decision)
        });

        throwIfAborted();
        server = createCodexAppServer({
            executablePath,
            cwd: resolved.workspace.path,
            onMessage: () => { badLineCount = 0; },
            onBadLine: () => {
                // R6: tolerate isolated garbage lines, but a stream of them is
                // a protocol failure — fail the run instead of hanging.
                badLineCount += 1;
                if (badLineCount === 1) {
                    emitNotice('external_protocol_bad_line', '外部引擎输出了无法解析的数据行，已忽略并继续。', 'warn');
                }
                if (badLineCount >= MAX_CONSECUTIVE_BAD_LINES) {
                    failFatal('external_protocol_error', '外部引擎连续输出无法解析的数据，已终止本次任务。');
                }
            },
            onNotification: (method, params) => {
                resetIdleTimer();
                if (eventMap.handleNotification(method, params)) return;
                if (method === 'thread/started' && params && params.thread && params.thread.id) {
                    threadId = String(params.thread.id).slice(0, MAX_THREAD_ID_LENGTH);
                    return;
                }
                if (method === 'error' || method === 'warning' || method === 'configWarning') {
                    const message = method === 'configWarning'
                        ? (params && (params.summary || params.message)) || method
                        : ((params && (params.message || (params.error && params.error.message))) || method);
                    emitNotice(method === 'configWarning' ? 'external_config_warning' : 'external_engine_notice', message, 'warn');
                    return;
                }
                // D2: unknown notifications are still reported (once per method).
                const methodKey = String(method || 'unknown').slice(0, 120);
                if (!seenUnknownNotifications.has(methodKey)) {
                    seenUnknownNotifications.add(methodKey);
                    emitNotice('external_unknown_event', '外部引擎返回了未识别的通知：' + methodKey, 'info');
                }
            },
            onServerRequest: (method, params) => approvalBridge.handleServerRequest(method, params),
            onProtocolError: error => failFatal('external_protocol_error', '外部引擎协议错误：' + (error?.message || error)),
            onProcessError: error => {
                if (error && error.code === 'external_protocol_line_too_long') {
                    failFatal('external_protocol_error', '外部引擎输出超过单行上限，已终止本次任务。');
                } else {
                    failFatal('external_process_error', '外部引擎进程错误：' + (error?.message || error));
                }
            }
        });
        // R7: if the user cancels while initialize/thread is pending, unblock
        // the pending RPC immediately so no turn is ever started.
        controller.signal.addEventListener('abort', () => {
            if (!turnStarted) {
                try { server.client.close('cancelled'); } catch (_) { /* ignore */ }
            }
        }, { once: true });

        emitter.emit('stream-start');
        resetIdleTimer();

        throwIfAborted();
        await server.initialize({ name: 'chat-in-one', version: '2.2.0' });
        throwIfAborted();

        const threadParams = { cwd: resolved.workspace.path, approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox };
        const modelInput = sanitizeModelInput(data.model);
        if (modelInput) threadParams.model = modelInput;

        let threadResult = null;
        if (previousThreadId) {
            try {
                threadResult = await server.resumeThread({ threadId: previousThreadId, ...threadParams });
            } catch (_) {
                throwIfAborted();
                emitNotice('external_thread_resume_failed', '未能恢复上次的外部引擎会话，已开始新会话。', 'warn');
                threadResult = null;
            }
        }
        if (!threadResult) {
            if (previousThreadId) startedWith = 'thread/start';
            throwIfAborted();
            threadResult = await server.startThread(threadParams);
        }
        throwIfAborted();
        if (threadResult && threadResult.thread && threadResult.thread.id) threadId = String(threadResult.thread.id).slice(0, MAX_THREAD_ID_LENGTH);
        if (!threadId) throw Object.assign(new Error('external_thread_missing'), { code: 'external_protocol_error' });

        const threadModel = sanitizeModelInput((threadResult && (threadResult.model || (threadResult.thread && threadResult.thread.model))) || data.model || null) || null;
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
            backend: backendId,
            external: {
                backend: backendId, protocol: backend.protocol,
                threadId, model: threadModel || '', backendVersion: probeResult.version || '',
                level: backend.level, startedWith
            }
        });
        controller.runId = run.runId;
        emitNotice('external_backend_ready', '外部引擎已就绪：' + backendName() + ' ' + (probeResult.version || ''), 'info', { threadId, startedWith });
        emitter.emit('agent-run-start', {
            runId: run.runId,
            workspace: { id: resolved.workspace.id, name: resolved.workspace.name, path: resolved.workspace.path },
            maxSteps: null,
            permissionMode,
            backend: backendId,
            external: { level: backend.level, protocol: backend.protocol, threadId, model: threadModel, version: probeResult.version || null }
        });

        throwIfAborted();
        const turnResult = await server.startTurn({
            threadId,
            input: [{ type: 'text', text: userText }],
            cwd: resolved.workspace.path,
            approvalPolicy: policy.approvalPolicy,
            sandboxPolicy: policy.sandboxPolicy
        });
        turnStarted = true;
        if (turnResult && turnResult.turn && turnResult.turn.id) eventMap.setTurnId(turnResult.turn.id);

        // Wait for the turn terminal notification, process exit, or cancel.
        await new Promise(resolve => {
            if (eventMap.state.turnCompleted || controller.signal.aborted) { resolve(); return; }
            let settled = false;
            const finish = () => { if (settled) return; settled = true; wakeWait = null; resolve(); };
            wakeWait = finish;
            controller.signal.addEventListener('abort', finish, { once: true });
            server.host.exited.then(finish).catch(finish);
        });
        clearIdleTimer();
        emitter.flush();

        const em = eventMap.state;
        assistantText = em.assistantText;
        if (em.turnId) externalMeta = { ...(externalMeta || {}), turnId: em.turnId };

        if (fatalError) {
            if (typeof requestId === 'string' && requestId) { try { require('../approvals').cancelRunApprovals(requestId); } catch (_) { /* ignore */ } }
            eventMap.emitStepEnd('error');
            eventMap.ensureAssistantRecord(assistantText);
            emitTerminalError(fatalError.code, fatalError.message);
        } else if (cancelled || controller.signal.aborted) {
            terminalStatus = 'cancelled';
            if (typeof requestId === 'string' && requestId) { try { require('../approvals').cancelRunApprovals(requestId); } catch (_) { /* ignore */ } }
            // Real codex requires threadId + turnId for turn/interrupt; without a
            // turn id there is nothing to interrupt (closing the process is enough).
            if (em.turnId) await server.interruptTurn({ threadId, turnId: em.turnId });
            eventMap.emitStepEnd('interrupted');
            eventMap.ensureAssistantRecord(assistantText);
            emitTerminalEnd({ cancelled: true });
        } else if (em.turnCompleted && em.turnStatus === 'completed') {
            terminalStatus = 'completed';
            eventMap.emitStepEnd('stop');
            eventMap.ensureAssistantRecord(assistantText);
            emitTerminalEnd({ finalText: assistantText, ...(em.usageTotal ? { usageTotal: em.usageTotal } : {}) });
        } else if (em.turnCompleted && em.turnStatus === 'interrupted') {
            terminalStatus = 'cancelled';
            eventMap.emitStepEnd('interrupted');
            eventMap.ensureAssistantRecord(assistantText);
            emitTerminalEnd({ cancelled: true });
        } else if (em.turnCompleted && em.turnStatus === 'failed') {
            eventMap.emitStepEnd('error');
            eventMap.ensureAssistantRecord(assistantText);
            emitTerminalError('external_turn_failed', (em.turnError && (em.turnError.message || em.turnError.codexErrorInfo)) || '外部引擎执行失败');
        } else if (server.exitInfo) {
            eventMap.emitStepEnd('error');
            emitTerminalError('external_process_exited', '外部引擎进程提前退出（code=' + server.exitInfo.code + '）。');
        } else {
            eventMap.emitStepEnd('error');
            emitTerminalError('external_timeout', '外部引擎未返回终态。');
        }
    } catch (error) {
        clearIdleTimer();
        emitter.flush();
        if (eventMap) assistantText = eventMap.state.assistantText;
        else if (acpAdapter) assistantText = acpAdapter.state.assistantText;
        if (typeof requestId === 'string' && requestId) { try { require('../approvals').cancelRunApprovals(requestId); } catch (_) { /* ignore */ } }
        if (fatalError) {
            ensureEarlyRun();
            emitTerminalError(fatalError.code, fatalError.message);
        } else if (cancelled || controller.signal.aborted) {
            terminalStatus = 'cancelled';
            emitTerminalEnd({ cancelled: true });
        } else {
            ensureEarlyRun();
            emitTerminalError(error?.code || 'external_error', error?.message || String(error));
        }
    } finally {
        clearIdleTimer();
        // M2-S2/S3: every terminal path (completed / interrupted / failed /
        // exit / timeout / catch) cancels any approval still pending for this
        // run. Guard the argument: empty requestId must never cancel globally.
        if (typeof requestId === 'string' && requestId) {
            try { require('../approvals').cancelRunApprovals(requestId); } catch (_) { /* ignore */ }
        }
        if (eventMap) assistantText = eventMap.state.assistantText;
        else if (acpAdapter) assistantText = acpAdapter.state.assistantText;
        if (server) {
            try { await server.close(EXIT_GRACE_MS); } catch (_) {
                try { await server.killTree(); } catch (__) { /* ignore */ }
            }
        }
        releaseShutdown();
        activeExternalRuns.delete(controller);
        if (workspaceAcquired) {
            try { workspaces.releaseWorkspace(resolved.workspace.id, workspaceRunToken); } catch (_) { /* ignore */ }
        }
        global.activeStreamControllers = (global.activeStreamControllers || []).filter(item => item !== controller);
        if (run) {
            if (!endEmitted) emitTerminalEnd({});
            const usageTotal = eventMap ? eventMap.state.usageTotal : (acpAdapter ? acpAdapter.state.usageTotal : null);
            const usageAbsolute = eventMap ? eventMap.state.usageAbsolute : (acpAdapter ? acpAdapter.state.usageAbsolute : null);
            try {
                runStore.finishRun(run.runId, {
                    status: terminalStatus || 'error',
                    ...(terminalError ? { error: terminalError } : {}),
                    ...(assistantText ? { finalText: assistantText } : {}),
                    ...(usageTotal ? { usageTotal } : {}),
                    ...(usageAbsolute ? { usageAbsolute } : {})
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
    engineEntryFor,
    readStoredChatBackend,
    sanitizeErrorText,
    findPreviousUsageBaseline,
    findPreviousThread,
    MAX_EXTERNAL_RUNS,
    MAX_CONSECUTIVE_BAD_LINES,
    IDLE_TIMEOUT_MS
};
