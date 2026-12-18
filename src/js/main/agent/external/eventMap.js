// v2.2 M2: external event map — turns codex app-server notifications into the
// existing chat-in-one agent events / run records (L2 structured timeline).
//
// Scope: item/started + item/completed (commandExecution / fileChange /
// mcpToolCall / webSearch / dynamicToolCall / ...), agentMessage delta and
// completion, reasoning deltas, token usage, plan notice, turn lifecycle.
// Approval server requests are handled by approvalBridge.js (shares itemCache).
'use strict';

const path = require('node:path');

const STEP = 1;
const PREVIEW_LIMIT = 4000;
const ARGS_PREVIEW_LIMIT = 2000;
const DIFF_MAX_LINES = 200;
const DIFF_MAX_CHARS = 16 * 1024;
const MAX_ITEM_TEXT = 300;
const MAX_COMMAND = 4000;
const MAX_PATH = 1000;
const KNOWN_TOOL_ITEM_TYPES = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'dynamicToolCall']);

function clip(value, max) {
    const text = String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, ' ');
    return text.length > max ? text.slice(0, max) + '…' : text;
}

function normalizeKind(kind) {
    // PatchChangeKind is a tagged object {type:'add'|'delete'|'update', move_path?}.
    if (kind && typeof kind === 'object') return String(kind.type || 'update').toLowerCase();
    return String(kind || 'update').toLowerCase();
}

function operationForKind(kind) {
    const type = normalizeKind(kind);
    if (type === 'add') return 'create';
    if (type === 'delete') return 'delete';
    return 'edit';
}

function relativeToWorkspace(workspacePath, targetPath) {
    if (!targetPath) return '';
    try {
        const rel = path.relative(workspacePath || '', targetPath);
        if (!rel) return '.';
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    } catch (_) { /* ignore */ }
    return '';
}

// Build the same shape AgentUi.normalizeDiff accepts: { additions, deletions, lines, truncated }.
// Real Codex 0.147.0 fileChange.changes[].diff is often a RAW patch text with
// no unified-diff +/- prefixes (e.g. a new file's plain content:
// "hello-from-patch\nsecond-line\n"). Those lines are all additions (or all
// deletions for kind:'delete'), and we add the +/- prefix so the renderer
// shows them as added/removed instead of context. Standard unified diffs keep
// their prefix-based parsing. Stats and `lines` are counted over the same
// bounded set so a truncated preview never reports more lines than it shows.
function looksLikeUnifiedDiff(source) {
    const text = String(source || '');
    if (/(?:^|\n)(?:diff --git |@@ )/.test(text)) return true;
    if (/(?:^|\n)--- [^\n]*\n\+\+\+ /.test(text)) return true;
    const nonEmpty = text.split(/\r?\n/).filter(line => line !== '');
    if (!nonEmpty.length) return false;
    const prefixed = nonEmpty.every(line => /^[+\- ]/.test(line));
    return prefixed && nonEmpty.some(line => line.startsWith('+'));
}

function parseUnifiedDiff(text, options = {}) {
    const source = String(text == null ? '' : text);
    const kind = normalizeKind(typeof options === 'string' ? options : (options && options.kind));
    const rawLines = source.split(/\r?\n/);
    const candidates = [];
    if (looksLikeUnifiedDiff(source)) {
        for (const line of rawLines) {
            if (line === '' || line.startsWith('diff --git') || line.startsWith('--- ') || line.startsWith('+++ ')
                || line.startsWith('@@') || line.startsWith('index ')) continue;
            const prefix = line.charAt(0);
            candidates.push({ line, add: prefix === '+', del: prefix === '-' });
        }
    } else {
        // Raw patch text: plain content lines. Drop the single trailing empty
        // element produced by a trailing newline, keep interior blank lines.
        const content = rawLines.slice();
        if (content.length && content[content.length - 1] === '') content.pop();
        const deleted = kind === 'delete';
        for (const line of content) {
            candidates.push({ line: (deleted ? '-' : '+') + line, add: !deleted, del: deleted });
        }
    }
    const lines = [];
    let additions = 0;
    let deletions = 0;
    let truncated = false;
    let chars = 0;
    for (const candidate of candidates) {
        if (lines.length >= DIFF_MAX_LINES || chars + candidate.line.length > DIFF_MAX_CHARS) {
            truncated = true;
            break;
        }
        lines.push(candidate.line);
        chars += candidate.line.length + 1;
        if (candidate.add) additions += 1;
        else if (candidate.del) deletions += 1;
    }
    return { additions, deletions, lines, truncated };
}

function buildDiffSummary(changes) {
    const list = Array.isArray(changes) ? changes : [];
    if (!list.length) return null;
    const summary = { additions: 0, deletions: 0, lines: [], truncated: false };
    let chars = 0;
    for (let i = 0; i < list.length; i += 1) {
        const change = list[i] || {};
        const part = parseUnifiedDiff(change.diff || '', { kind: change.kind });
        summary.additions += part.additions;
        summary.deletions += part.deletions;
        if (part.truncated) summary.truncated = true;
        for (const line of part.lines) {
            if (summary.lines.length >= DIFF_MAX_LINES || chars + line.length > DIFF_MAX_CHARS) {
                summary.truncated = true;
                break;
            }
            summary.lines.push(line);
            chars += line.length + 1;
        }
        if (summary.lines.length >= DIFF_MAX_LINES || chars >= DIFF_MAX_CHARS) {
            if (i < list.length - 1) summary.truncated = true;
            break;
        }
    }
    if (!summary.lines.length && !summary.additions && !summary.deletions) return null;
    return summary;
}

function fileChangeTarget(changes) {
    const list = Array.isArray(changes) ? changes : [];
    const first = list[0] || {};
    const abs = String(first.path || '').slice(0, MAX_PATH);
    const relative = relativeToWorkspace(this && this.workspacePath || '', abs) || '';
    const target = {
        path: abs,
        absolutePath: abs,
        relativePath: relative,
        operation: operationForKind(first.kind),
        fileCount: list.length,
        workspaceName: '',
        ...(relative ? {} : { outsideWorkspace: true })
    };
    if (list.length > 1) {
        target.additionalPaths = list.slice(1).map(item => String((item && item.path) || '').slice(0, MAX_PATH));
    }
    return target;
}

function createEventMap(options = {}) {
    const emitter = options.emitter || { emit() {}, emitText() {} };
    const appendRecord = typeof options.appendRecord === 'function' ? options.appendRecord : () => {};
    const getRunId = typeof options.getRunId === 'function' ? options.getRunId : () => null;
    const emitNotice = typeof options.emitNotice === 'function'
        ? options.emitNotice
        : (code, message, level = 'warn') => {
            try { emitter.emit('agent-notice', { level, code, message }); } catch (_) { /* ignore */ }
            appendRecord({ type: 'notice', level, code, message });
        };
    const workspace = options.workspace && typeof options.workspace === 'object' ? options.workspace : {};
    const onTurnCompleted = typeof options.onTurnCompleted === 'function' ? options.onTurnCompleted : () => {};
    const workspacePath = workspace.path || '';

    const state = {
        turnId: null,
        turnCompleted: false,
        turnStatus: null,
        turnError: null,
        assistantText: '',
        usageTotal: null,
        usageAbsolute: null,
        toolCallCount: 0,
        turnStartedAt: 0,
        stepStarted: false,
        stepEndEmitted: false,
        assistantRecorded: false
    };
    const itemCache = new Map(); // itemId -> { id, item, kind, callId, tool, title, status, approvalState, output }
    const deltaByItem = new Map();
    const seenUnknownTypes = new Set();

    const runId = () => getRunId();
    const rec = record => { try { appendRecord(record); } catch (_) { /* ignore */ } };
    const emit = (type, payload = {}) => { try { emitter.emit(type, { runId: runId(), step: STEP, ...payload }); } catch (_) { /* ignore */ } };
    const emitText = (channel, payload = {}) => { try { emitter.emitText(channel, { step: STEP, ...payload }); } catch (_) { /* ignore */ } };

    function recordNotice(code, message, level = 'warn') {
        emitNotice(code, clip(message, 600), level);
    }

    function commandArgs(item) {
        const args = { command: String((item && item.command) || '').slice(0, MAX_COMMAND), cwd: String((item && item.cwd) || workspacePath || '').slice(0, MAX_PATH) };
        if (Array.isArray(item && item.commandActions) && item.commandActions.length) args.commandActions = item.commandActions.slice(0, 50);
        return args;
    }

    function commandTarget(item) {
        const cwd = String((item && item.cwd) || workspacePath || '').slice(0, MAX_PATH);
        const rel = relativeToWorkspace(workspacePath, cwd);
        return {
            command: String((item && item.command) || '').slice(0, MAX_COMMAND),
            cwd,
            cwdRelative: rel || '',
            workspaceName: workspace.name || '',
            operation: 'command',
            ...(rel ? {} : { outsideWorkspace: true })
        };
    }

    function commandCallPayload(item) {
        const args = commandArgs(item);
        return {
            callId: String(item.id || ''),
            tool: 'codex:command',
            source: 'external',
            title: '执行命令',
            purpose: '',
            args,
            argsPreview: clip(JSON.stringify(args), ARGS_PREVIEW_LIMIT),
            permission: 'ask',
            permissionMode: options.getPermissionMode ? options.getPermissionMode() : undefined,
            status: 'pending',
            risk: 'command',
            operation: 'command',
            target: commandTarget(item)
        };
    }

    function fileChangePayload(item) {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const first = changes[0] || {};
        const target = fileChangeTarget.call({ workspacePath }, changes);
        target.workspaceName = workspace.name || '';
        const args = {
            path: target.relativePath,
            operation: target.operation,
            fileCount: changes.length
        };
        return {
            callId: String(item.id || ''),
            tool: 'codex:fileChange',
            source: 'external',
            title: '修改文件',
            purpose: '',
            args,
            argsPreview: clip(JSON.stringify(args), ARGS_PREVIEW_LIMIT),
            permission: 'ask',
            permissionMode: options.getPermissionMode ? options.getPermissionMode() : undefined,
            status: 'pending',
            risk: 'write',
            operation: target.operation,
            target
        };
    }

    function mcpToolPayload(item) {
        const server = String(item.server || '');
        const name = String(item.tool || '');
        const tool = 'codex:mcp:' + (server || 'unknown') + '.' + (name || 'unknown');
        const args = item.arguments && typeof item.arguments === 'object' ? item.arguments : {};
        return {
            callId: String(item.id || ''), tool, source: 'external', title: 'MCP 工具',
            purpose: '', args, argsPreview: clip(JSON.stringify(args), ARGS_PREVIEW_LIMIT),
            permission: 'ask', permissionMode: options.getPermissionMode ? options.getPermissionMode() : undefined,
            status: 'pending', risk: 'mcp', operation: 'mcp',
            target: { server, tool: name, operation: 'mcp', workspaceName: workspace.name || '' }
        };
    }

    function webSearchPayload(item) {
        const query = item.query && typeof item.query === 'string' ? item.query
            : (item.action && typeof item.action.query === 'string' ? item.action.query : '');
        return {
            callId: String(item.id || ''), tool: 'codex:web_search', source: 'external', title: '网络搜索',
            purpose: '', args: { query: clip(query, 300) }, argsPreview: clip(query, ARGS_PREVIEW_LIMIT),
            permission: 'auto', status: 'pending', risk: 'network', operation: 'fetch',
            target: { query: clip(query, 300), operation: 'fetch', workspaceName: workspace.name || '' }
        };
    }

    function genericPayload(item) {
        const type = String(item.type || 'unknown');
        return {
            callId: String(item.id || ''), tool: 'codex:' + type, source: 'external', title: type,
            purpose: '', args: {}, argsPreview: '',
            permission: 'ask', status: 'pending', risk: 'unknown', operation: '',
            target: {}
        };
    }

    function dynamicToolPayload(item) {
        return { ...genericPayload(item), tool: 'codex:dynamicToolCall', title: '动态工具' };
    }

    function callPayloadForItem(item) {
        switch (item.type) {
            case 'commandExecution': return commandCallPayload(item);
            case 'fileChange': return fileChangePayload(item);
            case 'mcpToolCall': return mcpToolPayload(item);
            case 'webSearch': return webSearchPayload(item);
            case 'dynamicToolCall': return dynamicToolPayload(item);
            default: return genericPayload(item);
        }
    }

    function noteUnknownItemType(type) {
        const key = String(type || 'unknown');
        if (seenUnknownTypes.has(key)) return;
        seenUnknownTypes.add(key);
        recordNotice('external_unknown_item', '外部引擎返回了未识别的事件类型：' + key, 'info');
    }

    function registerItem(item) {
        if (!item || typeof item !== 'object' || !item.id) return null;
        if (item.type === 'userMessage' || item.type === 'reasoning' || item.type === 'agentMessage') return null;
        const id = String(item.id);
        let entry = itemCache.get(id);
        if (!entry) {
            // M2-S5/D1: only known tool item types may create a tool call.
            if (!KNOWN_TOOL_ITEM_TYPES.has(item.type)) {
                noteUnknownItemType(item.type);
                return null;
            }
            entry = { id, callId: id, item, kind: String(item.type || ''), status: 'pending', approvalState: null, output: '' };
            itemCache.set(id, entry);
            state.toolCallCount += 1;
            const payload = callPayloadForItem(item);
            if (payload) {
                entry.payload = payload;
                emit('agent-tool-call', payload);
                rec({ type: 'tool-call', ...stripPayloadForRecord(payload) });
            }
        } else {
            entry.item = Object.assign({}, entry.item, item);
        }
        if (item.type === 'fileChange' && Array.isArray(item.changes)) {
            entry.changes = item.changes;
        }
        return entry;
    }

    function stripPayloadForRecord(payload) {
        const out = { ...payload };
        delete out.risk;
        delete out.permissionMode;
        return out;
    }

    function resultStatus(item) {
        const raw = String((item && item.status) || '').toLowerCase();
        if (raw === 'completed') return 'ok';
        if (raw === 'failed') return 'error';
        if (raw === 'declined') return 'denied';
        if (raw === 'inprogress') return 'running';
        return 'error';
    }

    function resultForItem(item) {
        const entry = itemCache.get(String(item.id));
        const status = resultStatus(item);
        const durationMs = Number(item.durationMs) > 0 ? Number(item.durationMs) : (entry && entry.startedAt ? Date.now() - entry.startedAt : 0);
        const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput
            : (typeof item.aggregated_output === 'string' ? item.aggregated_output : (entry && entry.output) || '');
        const payload = {
            callId: String(item.id || ''), tool: (entry && entry.payload ? entry.payload.tool : callPayloadForItem(item).tool),
            source: 'external', status, durationMs,
            outputChars: output.length,
            outputPreview: output.length > PREVIEW_LIMIT ? output.slice(0, PREVIEW_LIMIT) + '…' : output,
            truncated: output.length > PREVIEW_LIMIT
        };
        if (typeof item.exitCode === 'number') payload.exitCode = item.exitCode;
        if (status === 'error') payload.error = { code: 'external_tool_error', message: '外部引擎工具执行失败' + (typeof item.exitCode === 'number' ? '（退出码 ' + item.exitCode + '）' : '') };
        if (status === 'denied') payload.error = { code: 'permission_denied', message: '用户拒绝了该操作' };
        if (item.type === 'fileChange') {
            const diff = buildDiffSummary(Array.isArray(item.changes) ? item.changes : []);
            if (diff) payload.diff = diff;
        }
        return { payload, output };
    }

    function recordToolResult(item, payload, output) {
        const content = JSON.stringify({
            exitCode: payload.exitCode != null ? payload.exitCode : null,
            output: output.length > 2 * 1024 * 1024 ? output.slice(0, 2 * 1024 * 1024) : output,
            truncated: output.length > 2 * 1024 * 1024
        });
        rec({
            type: 'tool-result', step: STEP, callId: payload.callId, tool: payload.tool, source: 'external',
            status: payload.status, decision: payload.status === 'denied' ? 'deny' : 'auto',
            durationMs: payload.durationMs, content, outputChars: payload.outputChars,
            truncated: payload.truncated, ...(payload.error ? { error: payload.error } : {})
        });
    }

    function handleNotification(method, params) {
        try {
            switch (method) {
                case 'turn/started': {
                    if (params && params.turn && params.turn.id) state.turnId = String(params.turn.id).slice(0, 200);
                    if (!state.turnStartedAt) state.turnStartedAt = Date.now();
                    if (!state.stepStarted) {
                        state.stepStarted = true;
                        emit('agent-step-start', { runId: runId(), step: STEP, maxSteps: null, external: true });
                        rec({ type: 'step-start', step: STEP });
                    }
                    return true;
                }
                case 'item/agentMessage/delta': {
                    const delta = params && typeof params.delta === 'string' ? params.delta : '';
                    const itemId = String((params && params.itemId) || '');
                    if (delta) {
                        state.assistantText += delta;
                        deltaByItem.set(itemId, (deltaByItem.get(itemId) || '') + delta);
                        emitText('stream-chunk', { content: delta, step: STEP });
                    }
                    return true;
                }
                case 'item/reasoning/summaryTextDelta':
                case 'item/reasoning/textDelta': {
                    const delta = params && typeof params.delta === 'string' ? params.delta : '';
                    if (delta) emitText('stream-chunk', { reasoning_content: delta, step: STEP });
                    return true;
                }
                case 'item/started': {
                    if (!params || !params.item) return true;
                    const item = params.item;
                    if (item.type === 'agentMessage') return true;
                    const entry = registerItem(item);
                    if (entry) entry.startedAt = Date.now();
                    return true;
                }
                case 'item/completed': {
                    if (!params || !params.item) return true;
                    const item = params.item;
                    if (item.type === 'agentMessage') {
                        const id = String(item.id || '');
                        const text = typeof item.text === 'string' ? item.text : '';
                        const accumulated = deltaByItem.get(id) || '';
                        if (text && text !== accumulated) {
                            if (text.startsWith(accumulated)) {
                                const suffix = text.slice(accumulated.length);
                                if (suffix) { state.assistantText += suffix; emitText('stream-chunk', { content: suffix, step: STEP }); }
                            } else if (!state.assistantText) {
                                state.assistantText = text;
                            }
                        }
                        deltaByItem.set(id, text || accumulated);
                        if (text) state.assistantText = text;
                        rec({ type: 'assistant', step: STEP, content: text || accumulated, toolCalls: [] });
                        state.assistantRecorded = true;
                        return true;
                    }
                    if (item.type === 'userMessage' || item.type === 'reasoning') return true;
                    // M2-S5: only an item of a known tool type (already
                    // registered, or registered now) may produce a tool result.
                    let entry = itemCache.get(String(item.id || '')) || null;
                    if (!entry) {
                        if (!KNOWN_TOOL_ITEM_TYPES.has(item.type)) {
                            noteUnknownItemType(item.type);
                            return true;
                        }
                        entry = registerItem(item);
                    }
                    if (!entry) return true;
                    // Real Codex sends two item/completed(status='declined')
                    // notifications for a rejected command (with and without
                    // exitCode/aggregatedOutput). Only the first terminal
                    // result for a callId is emitted/recorded.
                    if (entry.terminalResultEmitted) return true;
                    const result = resultForItem(item);
                    const payload = result.payload;
                    payload.permissionMode = options.getPermissionMode ? options.getPermissionMode() : undefined;
                    emit('agent-tool-result', payload);
                    recordToolResult(item, payload, result.output);
                    if (entry) { entry.status = payload.status; }
                    entry.terminalResultEmitted = true;
                    return true;
                }
                case 'item/fileChange/patchUpdated': {
                    const id = String((params && params.itemId) || '');
                    if (!id) return true;
                    const entry = itemCache.get(id);
                    if (entry) entry.changes = params.changes || entry.changes || [];
                    else itemCache.set(id, { id, callId: id, kind: 'fileChange', item: { id, type: 'fileChange', changes: params.changes || [] }, changes: params.changes || [], status: 'pending', approvalState: null, output: '' });
                    return true;
                }
                case 'thread/tokenUsage/updated': {
                    const tokenUsage = params && params.tokenUsage ? params.tokenUsage : {};
                    const total = tokenUsage.total || null;
                    const last = tokenUsage.last || null;
                    if (total) {
                        state.usageAbsolute = {
                            inputTokens: Number(total.inputTokens || 0),
                            outputTokens: Number(total.outputTokens || 0),
                            totalTokens: Number(total.totalTokens || 0)
                        };
                        const base = options.usageBaseline && typeof options.usageBaseline === 'object' ? options.usageBaseline : null;
                        if (base) {
                            const baseIn = Number(base.inputTokens ?? base.prompt_tokens ?? 0);
                            const baseOut = Number(base.outputTokens ?? base.completion_tokens ?? 0);
                            const baseTotal = Number(base.totalTokens ?? base.total_tokens ?? 0);
                            state.usageTotal = {
                                prompt_tokens: Math.max(0, Number(total.inputTokens || 0) - (Number.isFinite(baseIn) ? baseIn : 0)),
                                completion_tokens: Math.max(0, Number(total.outputTokens || 0) - (Number.isFinite(baseOut) ? baseOut : 0)),
                                total_tokens: Math.max(0, Number(total.totalTokens || 0) - (Number.isFinite(baseTotal) ? baseTotal : 0))
                            };
                        } else {
                            state.usageTotal = {
                                prompt_tokens: Number(total.inputTokens || 0),
                                completion_tokens: Number(total.outputTokens || 0),
                                total_tokens: Number(total.totalTokens || 0)
                            };
                        }
                    } else if (last) {
                        state.usageTotal = {
                            prompt_tokens: Number(last.inputTokens || 0),
                            completion_tokens: Number(last.outputTokens || 0),
                            total_tokens: Number(last.totalTokens || 0)
                        };
                    }
                    return true;
                }
                case 'turn/plan/updated': {
                    const plan = Array.isArray(params && params.plan) ? params.plan : [];
                    const summary = plan.slice(0, 10).map((p, i) => (i + 1) + '. ' + String((p && p.step) || (p && p.text) || '') + ' [' + String((p && p.status) || '') + ']').join('；');
                    recordNotice('external_plan', '外部引擎计划：' + (summary || '（无）'), 'info');
                    return true;
                }
                case 'item/plan/delta':
                    return true;
                case 'turn/completed': {
                    if (params && params.turn && params.turn.id) state.turnId = String(params.turn.id).slice(0, 200);
                    state.turnCompleted = true;
                    state.turnStatus = params && params.turn && params.turn.status ? params.turn.status : 'completed';
                    state.turnError = (params && params.turn && params.turn.error) || null;
                    try { onTurnCompleted(); } catch (_) { /* ignore */ }
                    return true;
                }
                default:
                    return false;
            }
        } catch (_) {
            return false;
        }
    }

    function setTurnId(id) { if (id && !state.turnId) state.turnId = String(id).slice(0, 200); }

    function emitStepEnd(finishReason) {
        if (state.stepEndEmitted) return;
        state.stepEndEmitted = true;
        const payload = {
            runId: runId(), step: STEP, finishReason: finishReason || null,
            usage: state.usageTotal || null,
            toolCallCount: state.toolCallCount,
            durationMs: state.turnStartedAt ? Math.max(0, Date.now() - state.turnStartedAt) : 0
        };
        emit('agent-step-end', payload);
        rec({ type: 'step-end', step: STEP, finishReason: payload.finishReason, usage: payload.usage, toolCallCount: payload.toolCallCount, durationMs: payload.durationMs });
    }

    function ensureAssistantRecord(text) {
        if (state.assistantRecorded) return;
        state.assistantRecorded = true;
        rec({ type: 'assistant', step: STEP, content: text || state.assistantText || '', toolCalls: [] });
    }

    function handleApprovalDecision(callId, decision) {
        const id = String(callId || '');
        const entry = itemCache.get(id);
        if (entry) entry.approvalState = decision === 'allow_once' ? 'allowed' : (decision === 'deny' ? 'denied' : 'cancelled');
        if (decision === 'allow_once') {
            if (entry && !entry.startedEmitted) {
                entry.startedEmitted = true;
                const payload = entry.payload || null;
                emit('agent-tool-start', { runId: runId(), step: STEP, callId: id, tool: (payload && payload.tool) || (entry && entry.kind === 'fileChange' ? 'codex:fileChange' : 'codex:command') });
                rec({ type: 'tool-start', step: STEP, callId: id, tool: (payload && payload.tool) || (entry && entry.kind === 'fileChange' ? 'codex:fileChange' : 'codex:command') });
            }
        }
    }

    function getItem(itemId) { return itemCache.get(String(itemId || '')) || null; }

    function noteItem(item) { return registerItem(item); }

    return {
        state,
        handleNotification,
        setTurnId,
        emitStepEnd,
        ensureAssistantRecord,
        handleApprovalDecision,
        getItemCache: () => itemCache,
        getItem,
        noteItem,
        getUsageTotal: () => state.usageTotal,
        getUsageAbsolute: () => state.usageAbsolute,
        getToolCallCount: () => state.toolCallCount
    };
}

module.exports = { createEventMap, parseUnifiedDiff, buildDiffSummary, relativeToWorkspace };
