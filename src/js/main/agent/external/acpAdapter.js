// v2.3 M5: ACP adapter — maps Agent Client Protocol `session/update`
// notifications and `session/request_permission` server requests onto the
// existing agent-* / stream-* event contract and run JSONL records.
//
// ACP v1 facts (DSH 0.3.0-rc.2, arch §6.2):
// - no token deltas: `agent_message_chunk` / `agent_thought_chunk` carry
//   committed message blocks -> stream-chunk (tokenDelta:false);
// - `tool_call` / `tool_call_update` -> tool cards (tool `acp:tool`, no
//   structured diff/exitCode);
// - `session/request_permission` carries only `toolCallId` + options
//   (allow_once / reject_once): the title/args are completed from the earlier
//   tool_call update; only one-shot decisions are ever returned;
// - `usage_update` -> usage (used/size);
// - no plan/todo/terminal/fs capabilities are exposed by ACP.
'use strict';

const { getApprovalBroker } = require('../approvals');

const MAX_TEXT = 4000;
const MAX_TITLE = 200;
const MAX_PATH = 1000;
const MAX_ARGS = 4000;
const PREVIEW_LIMIT = 4000;
const MAX_ID = 200;

function cleanText(value, max) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, ' ')
        .trim()
        .slice(0, max);
}

function clip(value, max) {
    const text = cleanText(value, max + 1);
    return text.length > max ? text.slice(0, max) + '…' : text;
}

function riskForKind(kind, title, rawInput) {
    const k = String(kind || '').toLowerCase();
    if (k === 'execute') return 'command';
    if (k === 'edit' || k === 'delete' || k === 'move') return 'write';
    if (k === 'fetch') return 'network';
    if (k === 'read' || k === 'search') return 'read';
    // DSH sends kind:'other'; classify by title/rawInput as a best-effort
    // display hint only (never used for permission decisions).
    const hay = (String(title || '') + ' ' + JSON.stringify(rawInput || {})).toLowerCase();
    if (/write|edit|patch|delete|move|create|写入|修改|删除|新建|编辑/.test(hay)) return 'write';
    if (/command|shell|bash|pwsh|powershell|exec|执行|命令|终端/.test(hay)) return 'command';
    if (/fetch|http|url|web|网络|抓取/.test(hay)) return 'network';
    return 'unknown';
}

function operationForKind(kind, risk) {
    if (risk === 'command') return 'command';
    if (risk === 'write') return 'edit';
    if (risk === 'network') return 'fetch';
    return '';
}

function textFromContent(content) {
    if (!content) return '';
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content.map(part => {
            if (!part || typeof part !== 'object') return '';
            if (typeof part.text === 'string') return part.text;
            if (part.type === 'content' && part.content) return textFromContent(part.content);
            return '';
        }).join('');
    }
    if (typeof content === 'object') {
        if (typeof content.text === 'string') return content.text;
        if (content.content) return textFromContent(content.content);
    }
    return '';
}

function createAcpAdapter(options = {}) {
    const broker = options.broker || getApprovalBroker();
    const emitter = options.emitter || { emit() {}, emitText() {} };
    const appendRecord = typeof options.appendRecord === 'function' ? options.appendRecord : () => {};
    const emitNotice = typeof options.emitNotice === 'function' ? options.emitNotice : (code, message, level = 'warn') => {
        try { emitter.emit('agent-notice', { level, code, message }); } catch (_) { /* ignore */ }
    };
    const getRunId = typeof options.getRunId === 'function' ? options.getRunId : () => null;
    const getPermissionMode = typeof options.getPermissionMode === 'function' ? options.getPermissionMode : () => 'readonly';
    const isRunActive = typeof options.isRunActive === 'function' ? options.isRunActive : () => !!getRunId();
    const workspace = options.workspace && typeof options.workspace === 'object' ? options.workspace : {};
    const workspacePath = workspace.path || '';
    const requestId = options.requestId || '';
    const onPromptSettled = typeof options.onPromptSettled === 'function' ? options.onPromptSettled : () => {};

    const state = {
        promptSettled: false,
        stopReason: null,
        assistantText: '',
        reasoningText: '',
        usageTotal: null,
        usageAbsolute: null,
        toolCallCount: 0,
        stepStarted: false,
        stepEndEmitted: false,
        assistantRecorded: false,
        turnError: null,
        cancelled: false
    };
    const itemCache = new Map(); // toolCallId -> { id, toolCallId, kind, title, rawInput, status, output, approvalState, startedAt }
    const seenUnknown = new Set();
    let sequence = 0;

    const runId = () => getRunId();
    const rec = record => { try { appendRecord(record); } catch (_) { /* ignore */ } };
    const emit = (type, payload = {}) => { try { emitter.emit(type, { runId: runId(), step: 1, ...payload }); } catch (_) { /* ignore */ } };
    const emitText = (channel, payload = {}) => { try { emitter.emitText(channel, { step: 1, ...payload }); } catch (_) { /* ignore */ } };
    const notice = (code, message, level = 'warn') => { try { emitNotice(code, clip(message, 600), level); } catch (_) { /* ignore */ } };

    function ensureStepStart() {
        if (state.stepStarted) return;
        state.stepStarted = true;
        emit('agent-step-start', { step: 1, maxSteps: null, external: true });
        rec({ type: 'step-start', step: 1 });
    }

    // Exposed so run.js can start the single ACP step without embedding the
    // event literal itself (run.js keeps its protocol-agnostic shape).
    function startStep() { ensureStepStart(); }

    function relativeToWorkspace(targetPath) {
        if (!targetPath) return '';
        try {
            const rel = require('node:path').relative(workspacePath || '', targetPath);
            if (!rel) return '.';
            if (!rel.startsWith('..') && !require('node:path').isAbsolute(rel)) return rel;
        } catch (_) { /* ignore */ }
        return '';
    }

    function toolPayload(entry) {
        const risk = riskForKind(entry.kind, entry.title, entry.rawInput);
        const rawInput = entry.rawInput && typeof entry.rawInput === 'object' ? entry.rawInput : {};
        const target = {};
        if (typeof rawInput.path === 'string') {
            target.path = clip(rawInput.path, MAX_PATH);
            target.absolutePath = clip(rawInput.path, MAX_PATH);
            target.relativePath = relativeToWorkspace(rawInput.path);
            if (!target.relativePath) target.outsideWorkspace = true;
            target.workspaceName = workspace.name || '';
        } else if (typeof rawInput.command === 'string') {
            target.command = clip(rawInput.command, MAX_TEXT);
            target.cwd = clip(rawInput.cwd || workspacePath, MAX_PATH);
            target.cwdRelative = relativeToWorkspace(target.cwd);
            target.workspaceName = workspace.name || '';
        } else if (typeof rawInput.url === 'string') {
            target.url = clip(rawInput.url, MAX_PATH);
            target.workspaceName = workspace.name || '';
        }
        if (risk === 'command') target.operation = 'command';
        else if (risk === 'write') target.operation = 'edit';
        else if (risk === 'network') target.operation = 'fetch';
        return {
            callId: entry.toolCallId,
            tool: 'acp:tool',
            source: 'external',
            title: clip(entry.title || '工具调用', MAX_TITLE),
            purpose: '',
            args: rawInput,
            argsPreview: clip(JSON.stringify(rawInput), 2000),
            permission: 'ask',
            permissionMode: getPermissionMode(),
            status: 'pending',
            risk,
            operation: operationForKind(entry.kind, risk),
            target
        };
    }

    function ensureToolEntry(toolCallId, update) {
        let entry = itemCache.get(toolCallId);
        if (!entry) {
            entry = {
                id: toolCallId,
                toolCallId,
                kind: update && update.kind ? String(update.kind) : 'other',
                // G5: bound untrusted title at ingest so records/UI never
                // carry an unbounded ACP string (update.title is re-clipped too).
                title: update && typeof update.title === 'string' ? clip(update.title, MAX_TITLE) : '',
                rawInput: update && update.rawInput !== undefined ? update.rawInput : {},
                status: 'pending',
                output: '',
                approvalState: null,
                startedAt: Date.now()
            };
            itemCache.set(toolCallId, entry);
            state.toolCallCount += 1;
            emit('agent-tool-call', toolPayload(entry));
            rec({ type: 'tool-call', step: 1, callId: entry.toolCallId, tool: 'acp:tool', source: 'external', title: entry.title, args: entry.rawInput, status: 'pending' });
        } else if (update) {
            if (typeof update.title === 'string' && update.title) entry.title = clip(update.title, MAX_TITLE);
            if (update.kind) entry.kind = String(update.kind);
            if (update.rawInput !== undefined && update.rawInput !== null) entry.rawInput = update.rawInput;
        }
        return entry;
    }

    function handleUpdate(method, params) {
        if (method !== 'session/update') return false;
        const update = params && params.update && typeof params.update === 'object' ? params.update : null;
        if (!update) return true;
        ensureStepStart();
        const type = String(update.sessionUpdate || '');
        switch (type) {
            case 'agent_message_chunk': {
                const text = textFromContent(update.content);
                if (text) {
                    state.assistantText += text;
                    emitText('stream-chunk', { content: text });
                }
                return true;
            }
            case 'agent_thought_chunk': {
                const text = textFromContent(update.content);
                if (text) {
                    state.reasoningText += text;
                    emitText('stream-chunk', { reasoning_content: text });
                }
                return true;
            }
            case 'tool_call': {
                const id = cleanText(update.toolCallId, MAX_ID);
                if (!id) return true;
                ensureToolEntry(id, update);
                return true;
            }
            case 'tool_call_update': {
                const id = cleanText(update.toolCallId, MAX_ID);
                if (!id) return true;
                const entry = ensureToolEntry(id, update);
                if (typeof update.title === 'string' && update.title) entry.title = clip(update.title, MAX_TITLE);
                if (update.rawInput !== undefined && update.rawInput !== null) entry.rawInput = update.rawInput;
                const rawStatus = String(update.status || '').toLowerCase();
                if (rawStatus === 'completed' || rawStatus === 'failed') {
                    const output = textFromContent(update.content);
                    entry.output = output;
                    entry.status = rawStatus === 'completed' ? 'ok' : 'error';
                    const payload = {
                        callId: entry.toolCallId,
                        tool: 'acp:tool',
                        source: 'external',
                        status: entry.status,
                        durationMs: Math.max(0, Date.now() - entry.startedAt),
                        outputChars: output.length,
                        outputPreview: output.length > PREVIEW_LIMIT ? output.slice(0, PREVIEW_LIMIT) + '…' : output,
                        truncated: output.length > PREVIEW_LIMIT,
                        ...(entry.status === 'error' ? { error: { code: 'external_tool_error', message: '外部引擎工具执行失败' } } : {})
                    };
                    emit('agent-tool-result', payload);
                    rec({ type: 'tool-result', step: 1, callId: entry.toolCallId, tool: 'acp:tool', source: 'external', status: payload.status, durationMs: payload.durationMs, outputChars: payload.outputChars, truncated: payload.truncated, ...(payload.error ? { error: payload.error } : {}) });
                }
                return true;
            }
            case 'usage_update': {
                const used = Number(update.used);
                const size = Number(update.size);
                if (Number.isFinite(used)) {
                    state.usageTotal = { total_tokens: used, context_size: Number.isFinite(size) ? size : null };
                    state.usageAbsolute = { total_tokens: used, context_size: Number.isFinite(size) ? size : null };
                }
                return true;
            }
            case 'config_option_update': {
                // Model / reasoning option list changed: informational only.
                return true;
            }
            case 'plan':
            case 'plan_update':
            case 'available_commands_update':
            case 'current_mode_update':
            case 'session_info_update':
                return true;
            default: {
                const key = type || 'unknown';
                if (!seenUnknown.has(key)) {
                    seenUnknown.add(key);
                    notice('external_unknown_update', '外部引擎返回了未识别的 ACP 更新：' + clip(key, 80), 'info');
                }
                return true;
            }
        }
    }

    function makeApprovalCallId(toolCallId) {
        if (typeof toolCallId === 'string' && toolCallId) return toolCallId;
        sequence += 1;
        return 'acp_' + requestId + '_' + sequence;
    }

    // Builds the approval card view from the earlier tool_call update (title +
    // rawInput) — ACP's request_permission only carries the toolCallId.
    function buildPermissionView(params) {
        const toolCall = params && params.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {};
        const toolCallId = cleanText(toolCall.toolCallId, MAX_ID);
        const entry = toolCallId ? itemCache.get(toolCallId) || null : null;
        const title = entry && entry.title ? entry.title : '工具调用';
        const rawInput = entry && entry.rawInput !== undefined ? entry.rawInput : {};
        const risk = riskForKind(entry && entry.kind, title, rawInput);
        const args = rawInput && typeof rawInput === 'object' ? rawInput : { input: clip(rawInput, MAX_ARGS) };
        const target = {};
        if (typeof args.path === 'string') {
            target.path = clip(args.path, MAX_PATH);
            target.absolutePath = clip(args.path, MAX_PATH);
            target.relativePath = relativeToWorkspace(args.path);
            if (!target.relativePath) target.outsideWorkspace = true;
            target.workspaceName = workspace.name || '';
        } else if (typeof args.command === 'string') {
            target.command = clip(args.command, MAX_TEXT);
            target.cwd = clip(args.cwd || workspacePath, MAX_PATH);
            target.cwdRelative = relativeToWorkspace(target.cwd);
            target.workspaceName = workspace.name || '';
        } else if (typeof args.url === 'string') {
            target.url = clip(args.url, MAX_PATH);
            target.workspaceName = workspace.name || '';
        }
        if (risk === 'command') target.operation = 'command';
        else if (risk === 'write') target.operation = 'edit';
        else if (risk === 'network') target.operation = 'fetch';
        return {
            toolCallId,
            callId: makeApprovalCallId(toolCallId),
            tool: 'acp:tool',
            risk,
            title: clip(title, MAX_TITLE),
            target,
            args,
            purpose: clip(title, 200),
            impact: '外部引擎（DSH）请求执行该工具调用；仅本次有效，不提供会话级授权。'
        };
    }

    // session/request_permission server request. Returns the ACP response:
    // { outcome: { outcome: 'selected', optionId } } or { outcome: { outcome: 'cancelled' } }.
    async function handlePermissionRequest(params) {
        const view = buildPermissionView(params);
        const options = Array.isArray(params && params.options) ? params.options : [];
        const optionFor = kind => {
            const found = options.find(opt => opt && opt.kind === kind);
            return found && typeof found.optionId === 'string' ? found.optionId : null;
        };
        const allowOptionId = optionFor('allow_once');
        // G6: only one-shot reject_once may be returned; never fall back to
        // reject_always (a session-wide policy answer). Without reject_once
        // the request is answered as cancelled.
        const rejectOptionId = optionFor('reject_once');
        const cancelled = { outcome: { outcome: 'cancelled' } };
        // Fail-closed: no allow_once option offered -> refuse without prompting.
        if (!allowOptionId) {
            notice('external_approval_unsupported', '外部引擎的审批请求未提供「允许一次」选项，已自动拒绝。', 'warn');
            return rejectOptionId ? { outcome: { outcome: 'selected', optionId: rejectOptionId } } : cancelled;
        }
        if (!isRunActive()) {
            notice('external_approval_inactive', '外部引擎审批请求到达时该任务已结束，已自动拒绝。', 'warn');
            return rejectOptionId ? { outcome: { outcome: 'selected', optionId: rejectOptionId } } : cancelled;
        }
        if (getPermissionMode() === 'readonly') {
            notice('external_approval_readonly_denied', '只读权限档下外部引擎请求了审批操作，已自动拒绝。', 'warn');
            return rejectOptionId ? { outcome: { outcome: 'selected', optionId: rejectOptionId } } : cancelled;
        }
        let opened;
        try {
            opened = broker.open({
                requestId, runId: getRunId(), step: 1,
                callId: view.callId, tool: view.tool, source: 'external', risk: view.risk,
                title: view.title, target: view.target, args: view.args, diff: null,
                note: view.purpose, emit: emitter.emit
            });
        } catch (error) {
            notice('external_approval_failed', '无法创建审批请求，已自动拒绝：' + (error?.message || error), 'warn');
            return rejectOptionId ? { outcome: { outcome: 'selected', optionId: rejectOptionId } } : cancelled;
        }
        const requestEvent = {
            runId: getRunId(), step: 1, approvalId: opened.approvalId, callId: view.callId,
            tool: view.tool, source: 'external', risk: view.risk, title: view.title,
            purpose: view.purpose, operation: view.target && view.target.operation || '',
            target: view.target, args: view.args, impact: view.impact,
            reason: '', external: { itemId: view.toolCallId, threadId: '', turnId: '' }
        };
        try { emitter.emit('agent-approval-request', requestEvent); } catch (_) { /* ignore */ }
        rec({ type: 'approval-request', ...requestEvent });
        try {
            const decision = await opened.promise;
            const recorded = decision === 'allow_once' ? 'allow_once' : (decision === 'deny' ? 'deny' : 'cancelled');
            rec({ type: 'approval-decision', step: 1, approvalId: opened.approvalId, callId: view.callId, decision: recorded, by: decision === 'cancelled' ? 'run' : 'user' });
            if (recorded === 'allow_once') return { outcome: { outcome: 'selected', optionId: allowOptionId } };
            if (recorded === 'deny') return rejectOptionId ? { outcome: { outcome: 'selected', optionId: rejectOptionId } } : { outcome: { outcome: 'cancelled' } };
            return cancelled;
        } catch (_) {
            rec({ type: 'approval-decision', step: 1, approvalId: opened.approvalId, callId: view.callId, decision: 'cancelled', by: 'run' });
            return cancelled;
        }
    }

    // session/prompt response: { stopReason: 'end_turn' | 'max_tokens' | 'cancelled' | ... }.
    function handlePromptResult(result) {
        state.promptSettled = true;
        const stopReason = result && typeof result.stopReason === 'string' ? result.stopReason : 'end_turn';
        state.stopReason = stopReason;
        if (stopReason === 'cancelled') state.cancelled = true;
        if (stopReason === 'max_tokens') state.turnError = '输出达到模型上限';
        try { onPromptSettled(result); } catch (_) { /* ignore */ }
        return stopReason;
    }

    function emitStepEnd(finishReason) {
        if (state.stepEndEmitted) return;
        state.stepEndEmitted = true;
        emit('agent-step-end', { step: 1, finishReason, toolCallCount: state.toolCallCount, ...(state.usageTotal ? { usage: state.usageTotal } : {}) });
        rec({ type: 'step-end', step: 1, finishReason, toolCallCount: state.toolCallCount, durationMs: 0, ...(state.usageTotal ? { usage: state.usageTotal } : {}) });
    }

    function ensureAssistantRecord() {
        if (state.assistantRecorded) return;
        state.assistantRecorded = true;
        if (state.assistantText) rec({ type: 'assistant', step: 1, content: state.assistantText, toolCalls: [] });
    }

    return {
        state,
        itemCache,
        handleUpdate,
        handlePermissionRequest,
        handlePromptResult,
        emitStepEnd,
        ensureAssistantRecord,
        startStep,
        getItemCache: () => itemCache,
        getItem: id => itemCache.get(String(id || '')) || null
    };
}

module.exports = { createAcpAdapter, textFromContent, riskForKind, cleanText };
