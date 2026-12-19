// v2.2 M2: external approval bridge.
// Handles codex app-server server-initiated requests for command / file-change
// approval, routes them through the existing ApprovalBroker + the existing
// agent-approval-request / agent-approval-resolved events, then writes the
// Codex response `{ decision: 'accept' | 'decline' | 'cancel' }` back.
// Only one-shot decisions exist: this module must never send session-wide or
// policy-amendment decisions.
'use strict';

const path = require('node:path');
const { getApprovalBroker } = require('../approvals');
const { buildDiffSummary } = require('./eventMap');

const COMMAND_APPROVAL_METHOD = 'item/commandExecution/requestApproval';
const FILE_CHANGE_APPROVAL_METHOD = 'item/fileChange/requestApproval';
const UNSUPPORTED_METHODS = new Set([
    'item/permissions/requestApproval',
    'item/tool/requestUserInput',
    'mcpServer/elicitation/request',
    'item/tool/call'
]);
const DEFAULT_INCOMPLETE_WAIT_MS = 2000;
const DEFAULT_POLL_MS = 20;
const MAX_REASON = 300;
const MAX_COMMAND_ACTIONS = 20;
const MAX_COMMAND = 4000; // M2-S1: bounded before it enters the approval card
const MAX_PATH = 1000;
const MAX_ID = 200;

function cleanText(value, max) {
    return String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, max);
}

function normalizeCommandActions(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, MAX_COMMAND_ACTIONS).filter(item => item && typeof item === 'object').map(item => {
        const out = {};
        if (typeof item.type === 'string') out.type = item.type.slice(0, 60);
        if (typeof item.command === 'string') out.command = cleanText(item.command, 300);
        if (typeof item.name === 'string') out.name = cleanText(item.name, 120);
        if (typeof item.path === 'string') out.path = cleanText(item.path, 300);
        if (typeof item.label === 'string') out.label = cleanText(item.label, 300);
        return out;
    });
}

function relativeToWorkspace(workspacePath, target) {
    if (!target) return '';
    try {
        const rel = path.relative(workspacePath || '', target);
        if (!rel) return '.';
        if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    } catch (_) { /* ignore */ }
    return '';
}

// M2-S1: never present a path outside the workspace as if it were inside.
function workspaceRelative(workspacePath, target) {
    const rel = relativeToWorkspace(workspacePath, target);
    if (!rel) return { relative: '', outside: true };
    return { relative: rel, outside: false };
}

function operationForKind(kind) {
    const type = kind && typeof kind === 'object' ? String(kind.type || 'update') : String(kind || 'update');
    if (type === 'add') return 'create';
    if (type === 'delete') return 'delete';
    return 'edit';
}

function createApprovalBridge(options = {}) {
    const broker = options.broker || getApprovalBroker();
    const emitter = options.emitter || { emit() {} };
    const appendRecord = typeof options.appendRecord === 'function' ? options.appendRecord : () => {};
    const emitNotice = typeof options.emitNotice === 'function' ? options.emitNotice : (code, message, level = 'warn') => {
        try { emitter.emit('agent-notice', { level, code, message }); } catch (_) { /* ignore */ }
    };
    const getRunId = typeof options.getRunId === 'function' ? options.getRunId : () => null;
    const getPermissionMode = typeof options.getPermissionMode === 'function' ? options.getPermissionMode : () => 'standard';
    // M2-S4: an approval that arrives after the run has ended (or before its
    // run record exists) must never open a card or wait for a decision.
    const isRunActive = typeof options.isRunActive === 'function' ? options.isRunActive : () => !!getRunId();
    const onDecision = typeof options.onDecision === 'function' ? options.onDecision : () => {};
    const itemCache = options.itemCache || new Map();
    const workspace = options.workspace && typeof options.workspace === 'object' ? options.workspace : {};
    const workspacePath = workspace.path || '';
    const requestId = options.requestId || '';
    const incompleteWaitMs = Number.isFinite(Number(options.incompleteWaitMs)) ? Math.max(0, Number(options.incompleteWaitMs)) : DEFAULT_INCOMPLETE_WAIT_MS;
    const pollMs = 20;

    let sequence = 0;
    let pendingCount = 0;

    const rec = record => { try { appendRecord(record); } catch (_) { /* ignore */ } };
    const emitNoticeSafe = (code, message, level = 'warn') => {
        try { emitNotice(code, message, level); } catch (_) { /* ignore */ }
    };

    function invalid(reason) {
        emitNoticeSafe('external_approval_incomplete', '外部引擎审批请求信息不完整，已自动拒绝：' + (reason || 'invalid params'), 'warn');
        return { decision: 'decline' };
    }

    function makeCallId(itemId) {
        if (typeof itemId === 'string' && itemId) return itemId;
        sequence += 1;
        return 'codex_' + requestId + '_' + sequence;
    }

    function openApproval(view) {
        pendingCount += 1;
        const opened = broker.open({
            requestId, runId: getRunId(), step: 1,
            callId: view.callId, tool: view.tool, source: 'external', risk: view.risk,
            title: view.title, target: view.target, args: view.args, diff: view.diff,
            note: view.purpose, emit: emitter.emit
        });
        const requestEvent = {
            runId: getRunId(), step: 1, approvalId: opened.approvalId, callId: view.callId,
            tool: view.tool, source: 'external', risk: view.risk, title: view.title,
            purpose: view.purpose, operation: view.operation, target: view.target,
            args: view.args, impact: view.impact,
            ...(view.diff ? { diff: view.diff } : {}),
            reason: view.reason || '',
            ...(Array.isArray(view.commandActions) && view.commandActions.length ? { commandActions: view.commandActions } : {}),
            external: { itemId: view.itemId || '', threadId: view.threadId || '', turnId: view.turnId || '' }
        };
        try { emitter.emit('agent-approval-request', requestEvent); } catch (_) { /* ignore */ }
        rec({ type: 'approval-request', ...requestEvent });

        return opened.promise.then(decision => {
            pendingCount = Math.max(0, pendingCount - 1);
            // G1: explicit allow-list; unknown values fail closed to cancelled.
            const recorded = decision === 'allow_once' ? 'allow_once' : (decision === 'deny' ? 'deny' : 'cancelled');
            const feedback = recorded === 'deny' && typeof opened.getFeedback === 'function' ? String(opened.getFeedback() || '') : '';
            rec({
                type: 'approval-decision', step: 1, approvalId: opened.approvalId,
                callId: view.callId, decision: recorded, by: decision === 'cancelled' ? 'run' : 'user',
                ...(feedback ? { feedback } : {})
            });
            try { onDecision(view.callId, recorded); } catch (_) { /* ignore */ }
            if (recorded === 'allow_once') return { decision: 'accept' };
            if (recorded === 'deny') return { decision: 'decline' };
            return { decision: 'cancel' };
        }).catch(() => {
            // broker.cancelRun -> AbortError (run cancelled while pending)
            pendingCount = Math.max(0, pendingCount - 1);
            rec({ type: 'approval-decision', step: 1, approvalId: opened.approvalId, callId: view.callId, decision: 'cancelled', by: 'run' });
            try { onDecision(view.callId, 'cancelled'); } catch (_) { /* ignore */ }
            return { decision: 'cancel' };
        });
    }

    function buildCommandView(params) {
        const itemId = cleanText(params.itemId, MAX_ID);
        const command = cleanText(params.command, MAX_COMMAND);
        const cwd = cleanText(params.cwd, MAX_PATH) || workspacePath;
        const commandActions = normalizeCommandActions(params.commandActions);
        const reason = cleanText(params.reason, MAX_REASON);
        const callId = makeCallId(itemId);
        const location = workspaceRelative(workspacePath, cwd);
        const target = {
            command, cwd,
            cwdRelative: location.relative,
            workspaceName: workspace.name || '',
            operation: 'command',
            ...(location.outside ? { outsideWorkspace: true } : {})
        };
        const args = { command, cwd, ...(commandActions.length ? { commandActions } : {}) };
        return {
            itemId, callId, tool: 'codex:command', risk: 'command', title: '执行命令',
            operation: 'command', target, args, argsPreview: JSON.stringify(args).slice(0, 2000),
            reason, commandActions,
            purpose: reason || ('执行命令：' + cleanText(command, 200)),
            impact: '将执行上述命令；命令以当前用户权限运行，可能访问工作区外文件与网络；外部引擎沙箱策略见当前权限档。',
            threadId: cleanText(params.threadId, MAX_ID),
            turnId: cleanText(params.turnId, MAX_ID)
        };
    }

    function buildFileChangeView(params, entry) {
        const itemId = cleanText(params.itemId, MAX_ID);
        const changes = (entry && (entry.changes || (entry.item && entry.item.changes))) || [];
        if (!Array.isArray(changes) || !changes.length) return null;
        const first = changes[0] || {};
        const kind = first.kind || 'update';
        const operation = operationForKind(kind);
        const absolutePath = cleanText(first.path, MAX_PATH);
        const location = workspaceRelative(workspacePath, absolutePath);
        const relativePath = location.relative;
        const target = {
            path: absolutePath, absolutePath, relativePath,
            operation, fileCount: changes.length,
            workspaceName: workspace.name || '',
            ...(location.outside ? { outsideWorkspace: true } : {})
        };
        if (changes.length > 1) target.additionalPaths = changes.slice(1).map(c => cleanText(c && c.path, MAX_PATH));
        const diff = buildDiffSummary(changes);
        const reason = cleanText(params.reason, MAX_REASON);
        // M3-S2: never call an outside-workspace path a workspace file in the
        // impact sentence (the fields already say "工作区外路径").
        const impactPath = location.outside
            ? '将修改工作区外的文件「' + absolutePath + '」'
            : '将修改工作区文件「' + (target.relativePath || absolutePath) + '」';
        return {
            itemId, callId: makeCallId(itemId), tool: 'codex:fileChange', risk: 'write', title: '修改文件',
            operation, target,
            args: { path: target.relativePath, operation, fileCount: changes.length },
            argsPreview: JSON.stringify({ path: target.relativePath, operation }).slice(0, 2000),
            diff: diff || undefined,
            reason,
            commandActions: [],
            purpose: reason || ('修改文件：' + (target.relativePath || absolutePath)),
            impact: impactPath + (diff ? '（新增 ' + diff.additions + ' 行，删除 ' + diff.deletions + ' 行）' : '') + '；请仔细确认。',
            threadId: cleanText(params.threadId, MAX_ID),
            turnId: cleanText(params.turnId, MAX_ID)
        };
    }

    function waitForItem(itemId, waitMs) {
        return new Promise(resolve => {
            const deadline = Date.now() + waitMs;
            const tick = () => {
                const entry = itemCache.get(String(itemId || '')) || null;
                if (entry) return resolve(entry);
                if (Date.now() >= deadline) return resolve(null);
                setTimeout(tick, pollMs);
            };
            tick();
        });
    }

    async function handleCommandApproval(params) {
        const view = buildCommandView(params);
        if (!view.target.command.trim()) return invalid('command missing');
        return openApproval(view);
    }

    async function handleFileChangeApproval(params) {
        const itemId = typeof params.itemId === 'string' ? params.itemId : '';
        if (!itemId) return invalid('itemId missing');
        let entry = itemCache.get(itemId) || null;
        if (!entry) entry = await waitForItem(itemId, incompleteWaitMs);
        if (!entry) {
            emitNoticeSafe('external_approval_incomplete', '未能读取文件变更详情（2 秒内未到达），已自动拒绝该文件变更审批。', 'warn');
            return { decision: 'decline' };
        }
        const view = buildFileChangeView(params, entry);
        if (!view) {
            emitNoticeSafe('external_approval_incomplete', '文件变更详情为空，已自动拒绝该文件变更审批。', 'warn');
            return { decision: 'decline' };
        }
        return openApproval(view);
    }

    async function handleServerRequest(method, params) {
        const args = params && typeof params === 'object' ? params : {};
        // M2-S4: only a live run may open an approval. Anything arriving after
        // the run emitted its terminal event (or before a run record exists)
        // is auto-declined and never reaches the broker.
        if ((method === COMMAND_APPROVAL_METHOD || method === FILE_CHANGE_APPROVAL_METHOD) && !isRunActive()) {
            emitNoticeSafe('external_approval_inactive', '外部引擎审批请求到达时该任务已结束，已自动拒绝。', 'warn');
            return { decision: 'decline' };
        }
        // §3.6: in readonly grade, any unexpected approval request is auto-declined.
        if (getPermissionMode() === 'readonly' && (method === COMMAND_APPROVAL_METHOD || method === FILE_CHANGE_APPROVAL_METHOD)) {
            emitNoticeSafe('external_approval_readonly_denied', '只读权限档下外部引擎请求了审批操作，已自动拒绝。', 'warn');
            return { decision: 'decline' };
        }
        if (method === COMMAND_APPROVAL_METHOD) return handleCommandApproval(args);
        if (method === FILE_CHANGE_APPROVAL_METHOD) return handleFileChangeApproval(args);
        if (UNSUPPORTED_METHODS.has(method) || typeof method === 'string') {
            emitNoticeSafe('external_approval_unsupported', '外部引擎请求了当前版本不支持的交互类型（' + cleanText(method, 120) + '），已自动拒绝。', 'warn');
            return { error: { code: -32601, message: 'chat-in-one external does not support ' + cleanText(method, 120) } };
        }
        return { error: { code: -32601, message: 'unsupported server request' } };
    }

    return {
        handleServerRequest,
        getPendingCount: () => pendingCount,
        buildCommandView,
        buildFileChangeView
    };
}

module.exports = {
    createApprovalBridge,
    COMMAND_APPROVAL_METHOD,
    FILE_CHANGE_APPROVAL_METHOD,
    UNSUPPORTED_METHODS
};
