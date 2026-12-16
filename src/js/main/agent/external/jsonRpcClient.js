// v2.2 M1: JSONL JSON-RPC client over a process host.
// Correlates responses by id, dispatches notifications, hands server-initiated
// requests to a handler, and fails closed for unknown/unhandled methods.
// Codex app-server frames carry no `jsonrpc` field, so we never require it.
'use strict';

const DEFAULT_REQUEST_TIMEOUT_MS = 20000;

function createJsonRpcClient(host, options = {}) {
    const pending = new Map();
    let nextId = 1;
    let closed = false;
    let closeError = null;
    const defaultTimeoutMs = Number(options.requestTimeoutMs) > 0 ? Number(options.requestTimeoutMs) : DEFAULT_REQUEST_TIMEOUT_MS;
    const onNotification = typeof options.onNotification === 'function' ? options.onNotification : () => {};
    const onServerRequest = typeof options.onServerRequest === 'function' ? options.onServerRequest : null;
    const onProtocolError = typeof options.onProtocolError === 'function' ? options.onProtocolError : () => {};

    const rejectAll = error => {
        for (const [, entry] of pending) {
            clearTimeout(entry.timer);
            entry.reject(error);
        }
        pending.clear();
    };

    function handleMessage(message) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            onProtocolError(Object.assign(new Error('external_protocol_invalid_message'), { code: 'external_protocol_invalid_message' }));
            return;
        }
        const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
        const method = typeof message.method === 'string' ? message.method : '';
        // Response: id present, no method.
        if (hasId && !method) {
            const entry = pending.get(message.id);
            if (!entry) return; // late/unknown response: ignore
            pending.delete(message.id);
            clearTimeout(entry.timer);
            if (message.error) {
                const error = Object.assign(new Error('external_rpc_error'), {
                    code: 'external_rpc_error',
                    rpcCode: message.error.code,
                    rpcMessage: String(message.error.message || '').slice(0, 500)
                });
                entry.reject(error);
            } else {
                entry.resolve(message.result);
            }
            return;
        }
        // Server-initiated request: id + method.
        if (hasId && method) {
            Promise.resolve()
                .then(() => (onServerRequest ? onServerRequest(method, message.params, message.id) : null))
                .then(result => {
                    if (result === undefined || result === null) {
                        // Fail closed: unknown/unhandled server request must not hang the engine.
                        return replyError(message.id, -32601, 'unsupported server request: ' + method);
                    }
                    if (result && result.error) return replyError(message.id, result.error.code || -32601, result.error.message || 'unsupported');
                    return replyResult(message.id, Object.prototype.hasOwnProperty.call(result, 'result') ? result.result : result);
                })
                .catch(() => replyError(message.id, -32603, 'server request handler failed'));
            return;
        }
        // Notification: method without id.
        if (method) {
            try { onNotification(method, message.params); }
            catch (error) { onProtocolError(error); }
            return;
        }
        onProtocolError(Object.assign(new Error('external_protocol_invalid_message'), { code: 'external_protocol_invalid_message' }));
    }

    function replyResult(id, result) {
        if (closed) return Promise.resolve();
        return host.writeLine({ id, result: result === undefined ? {} : result }).catch(() => {});
    }

    function replyError(id, code, message) {
        if (closed) return Promise.resolve();
        return host.writeLine({ id, error: { code, message } }).catch(() => {});
    }

    function request(method, params, timeoutMs) {
        if (closed) return Promise.reject(closeError || Object.assign(new Error('external_rpc_closed'), { code: 'external_rpc_closed' }));
        const id = nextId++;
        const waitMs = Number(timeoutMs) > 0 ? Number(timeoutMs) : defaultTimeoutMs;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(Object.assign(new Error('external_rpc_timeout'), { code: 'external_rpc_timeout', method }));
            }, waitMs);
            pending.set(id, { resolve, reject, timer, method });
            const frame = params === undefined ? { id, method } : { id, method, params };
            host.writeLine(frame).catch(error => {
                const entry = pending.get(id);
                if (!entry) return;
                pending.delete(id);
                clearTimeout(entry.timer);
                reject(error);
            });
        });
    }

    function notify(method, params) {
        if (closed) return Promise.resolve();
        const frame = params === undefined ? { method } : { method, params };
        return host.writeLine(frame).catch(() => {});
    }

    function close(reason) {
        if (closed) return;
        closed = true;
        closeError = Object.assign(new Error('external_rpc_closed'), { code: 'external_rpc_closed', reason: reason || null });
        rejectAll(closeError);
    }

    return {
        handleMessage,
        request,
        notify,
        replyResult,
        replyError,
        close,
        get pendingCount() { return pending.size; },
        get closed() { return closed; }
    };
}

module.exports = { createJsonRpcClient, DEFAULT_REQUEST_TIMEOUT_MS };
