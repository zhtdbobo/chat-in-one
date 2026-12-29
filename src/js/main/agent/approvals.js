// Approval broker. One pending approval belongs to a requestId + approvalId.
// Decisions are resolved exactly once; stopping a run rejects every pending
// approval with an AbortError and emits a "cancelled" resolution.
const crypto = require('node:crypto');

// v1: user decisions are only allow_once / deny. "cancelled" is a system
// outcome produced by run cancellation, never accepted from IPC.
const VALID_DECISIONS = new Set(['allow_once', 'deny']);
const ALL_DECISIONS = new Set(['allow_once', 'deny', 'cancelled']);

// M3-S1: feedback is free text from the user and ends up in a UI error line,
// the approval-resolved event and the model's tool error. Strip control chars,
// line/paragraph separators and bidi control characters (they can reorder the
// displayed text) so every downstream surface sees one clean line.
function sanitizeFeedback(value) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function abortError() {
    const error = new Error('已停止生成');
    error.name = 'AbortError';
    return error;
}

class ApprovalBroker {
    constructor(options = {}) {
        this.pending = new Map();
        this.makeId = options.makeId || (() => crypto.randomUUID());
    }

    // Opens an approval request and returns { approvalId, promise }. The caller
    // emits agent-approval-request after this returns. `emit` is used for the
    // resolution event (user decision or run cancellation).
    open({ requestId, runId, step, callId, tool, source, risk, title, target, args, diff, note, emit, subagent }) {
        const approvalId = this.makeId();
        let resolvePromise, rejectPromise;
        const promise = new Promise((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject; });
        // Prevent unhandled rejection if the caller abandons the promise.
        promise.catch(() => {});
        const entry = { approvalId, requestId, runId, step, callId, tool, source, risk, title, target, args, diff, note, emit,
            // v2.4 B: child-run approval attribution (bounded metadata only).
            subagent: subagent && typeof subagent === 'object' && subagent.subagentId
                ? { subagentId: String(subagent.subagentId).slice(0, 80), name: String(subagent.name || '').slice(0, 80), depth: Number(subagent.depth) || 0 }
                : null,
            feedback: '', remember: false, resolve: resolvePromise, reject: rejectPromise, createdAt: Date.now() };
        this.pending.set(approvalId, entry);
        return {
            approvalId, promise,
            getFeedback: () => entry.feedback || '',
            getRemember: () => entry.remember === true
        };
    }

    has(requestId, approvalId) {
        const entry = this.pending.get(approvalId);
        return !!entry && entry.requestId === requestId;
    }

    listPending(requestId) {
        return Array.from(this.pending.values()).filter(entry => entry.requestId === requestId)
            .map(entry => ({ approvalId: entry.approvalId, callId: entry.callId, tool: entry.tool, risk: entry.risk }));
    }

    // Returns { ok:true } or { ok:false, error }. Missing, expired or repeated
    // decisions fail idempotently and never affect a run.
    resolve(payload) {
        if (!payload || typeof payload !== 'object') return { ok: false, code: 'invalid_request', error: '请求格式无效' };
        const { requestId, approvalId, decision } = payload;
        if (typeof requestId !== 'string' || typeof approvalId !== 'string') return { ok: false, code: 'invalid_request', error: '缺少请求标识' };
        if (!VALID_DECISIONS.has(decision)) return { ok: false, code: 'invalid_decision', error: '不支持的审批决定' };
        let feedback = '';
        if (decision === 'deny' && payload.feedback != null) {
            if (typeof payload.feedback !== 'string') return { ok: false, code: 'invalid_feedback', error: '拒绝说明必须是文字' };
            feedback = sanitizeFeedback(payload.feedback);
            if (feedback.length > 500) return { ok: false, code: 'invalid_feedback', error: '拒绝说明不能超过 500 字' };
        }
        if (payload.remember !== undefined && typeof payload.remember !== 'boolean') {
            return { ok: false, code: 'invalid_request', error: 'remember 参数必须是布尔值' };
        }
        const entry = this.pending.get(approvalId);
        if (!entry || entry.requestId !== requestId) return { ok: false, code: 'stale', error: '审批请求不存在或已失效' };
        this.pending.delete(approvalId);
        if (feedback) entry.feedback = feedback;
        entry.remember = decision === 'allow_once' && payload.remember === true;
        this._finish(entry, decision, 'user', feedback);
        return { ok: true };
    }

    cancelRun(requestId) {
        // M2-S3: an empty / non-string requestId must never cancel every
        // pending approval in the process (cross-chat global DoS).
        if (typeof requestId !== 'string' || !requestId) return 0;
        let cancelled = 0;
        for (const entry of Array.from(this.pending.values())) {
            if (entry.requestId !== requestId) continue;
            this.pending.delete(entry.approvalId);
            this._finish(entry, 'cancelled', 'run');
            cancelled++;
        }
        return cancelled;
    }

    closeAll() {
        let cancelled = 0;
        for (const entry of Array.from(this.pending.values())) {
            this.pending.delete(entry.approvalId);
            this._finish(entry, 'cancelled', 'run');
            cancelled++;
        }
        return cancelled;
    }

    _finish(entry, decision, by, feedback = '') {
        try {
            const previewSource = sanitizeFeedback(feedback);
            entry.emit?.('agent-approval-resolved', {
                runId: entry.runId, step: entry.step, approvalId: entry.approvalId,
                callId: entry.callId, decision, by,
                ...(entry.subagent ? { subagent: entry.subagent } : {}),
                ...(previewSource ? { feedbackPreview: previewSource.length > 200 ? previewSource.slice(0, 200) + '…' : previewSource } : {})
            });
        } catch (error) {
            console.error('Failed to emit approval resolution:', error?.message || error);
        }
        if (decision === 'cancelled') entry.reject(abortError());
        else entry.resolve(decision);
    }
}

const defaultBroker = new ApprovalBroker();

function getApprovalBroker() {
    return defaultBroker;
}

function resolveApproval(payload) {
    return defaultBroker.resolve(payload);
}

function cancelRunApprovals(requestId) {
    return defaultBroker.cancelRun(requestId);
}

function closeAllApprovals() {
    return defaultBroker.closeAll();
}

module.exports = {
    ApprovalBroker,
    VALID_DECISIONS,
    ALL_DECISIONS,
    sanitizeFeedback,
    getApprovalBroker,
    resolveApproval,
    cancelRunApprovals,
    closeAllApprovals
};
