// v2.2 M1: Codex app-server protocol adapter (stdio JSONL JSON-RPC).
// Only the methods M1 needs: initialize / thread/start / thread/resume /
// turn/start / turn/interrupt. Structured item mapping and approvals are M2.
'use strict';

const { createProcessHost } = require('./processHost');
const { createJsonRpcClient } = require('./jsonRpcClient');
const registry = require('./backendRegistry');

const INITIALIZE_TIMEOUT_MS = 15000;
const THREAD_TIMEOUT_MS = 20000;
const TURN_TIMEOUT_MS = 20000;
const INTERRUPT_TIMEOUT_MS = 5000;

// Starts one `codex app-server` process and wires protocol framing.
// options: { executablePath, cwd, env, onNotification, onServerRequest, onProtocolError, onStderr }
function createCodexAppServer(options = {}) {
    const host = createProcessHost({
        executablePath: options.executablePath,
        args: registry.CODEX_APP_SERVER_ARGS,
        cwd: options.cwd,
        env: options.env,
        onLine: message => {
            if (typeof options.onMessage === 'function') {
                try { options.onMessage(message); } catch (_) { /* ignore */ }
            }
            client.handleMessage(message);
        },
        onStderr: options.onStderr,
        onError: options.onProcessError,
        onBadLine: options.onBadLine
    });
    const client = createJsonRpcClient(host, {
        onNotification: (method, params) => { if (typeof options.onNotification === 'function') options.onNotification(method, params); },
        onServerRequest: (method, params, id) => (typeof options.onServerRequest === 'function' ? options.onServerRequest(method, params, id) : null),
        onProtocolError: options.onProtocolError,
        requestTimeoutMs: options.requestTimeoutMs
    });

    async function initialize(clientInfo) {
        const result = await client.request('initialize', {
            clientInfo: clientInfo && typeof clientInfo === 'object' ? clientInfo : { name: 'chat-in-one', version: '2.2.0' },
            capabilities: {}
        }, options.initializeTimeoutMs || INITIALIZE_TIMEOUT_MS);
        return result || {};
    }

    async function startThread(params) {
        const result = await client.request('thread/start', params && typeof params === 'object' ? params : {}, options.threadTimeoutMs || THREAD_TIMEOUT_MS);
        return result || {};
    }

    async function resumeThread(params) {
        const result = await client.request('thread/resume', params && typeof params === 'object' ? params : {}, options.threadTimeoutMs || THREAD_TIMEOUT_MS);
        return result || {};
    }

    async function startTurn(params) {
        const result = await client.request('turn/start', params && typeof params === 'object' ? params : {}, options.turnTimeoutMs || TURN_TIMEOUT_MS);
        return result || {};
    }

    async function interruptTurn(params) {
        try {
            const result = await client.request('turn/interrupt', params && typeof params === 'object' ? params : {}, options.interruptTimeoutMs || INTERRUPT_TIMEOUT_MS);
            return result || {};
        } catch (error) {
            // Interrupt failures are not fatal: the caller kills the process tree.
            return { ok: false, error: String(error && error.code || error) };
        }
    }

    async function close(graceMs) {
        client.close('codex-close');
        return host.close(graceMs);
    }

    return {
        host,
        client,
        initialize,
        startThread,
        resumeThread,
        startTurn,
        interruptTurn,
        close,
        killTree: () => host.killTree(),
        get pid() { return host.pid; },
        get exitInfo() { return host.exitInfo; },
        get stderrTail() { return host.stderrTail; }
    };
}

module.exports = {
    INITIALIZE_TIMEOUT_MS,
    THREAD_TIMEOUT_MS,
    TURN_TIMEOUT_MS,
    INTERRUPT_TIMEOUT_MS,
    createCodexAppServer
};
