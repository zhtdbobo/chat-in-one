// v2.3 M5: Agent Client Protocol (ACP) client over stdio JSON-RPC.
// ACP is JSON-RPC 2.0 with newline-delimited frames on stdio. It reuses the
// process host (spawn/env/timeouts/killTree) and the JSONL framing of
// jsonRpcClient, but only the ACP v1 surface this client needs:
// initialize, authenticate, session/new, session/resume, session/prompt,
// session/cancel, session/close, and the client-side permission response.
'use strict';

const { createProcessHost } = require('./processHost');
const { createJsonRpcClient } = require('./jsonRpcClient');
const registry = require('./backendRegistry');

const INITIALIZE_TIMEOUT_MS = 20000;
const SESSION_TIMEOUT_MS = 30000;
// session/prompt resolves when the turn ends. A long task is governed by the
// run idle timer; this is only a last-resort safety net (30 minutes).
const PROMPT_TIMEOUT_MS = 30 * 60 * 1000;
const CLOSE_TIMEOUT_MS = 8000;

// ACP requires `jsonrpc: '2.0'` on every frame. jsonRpcClient sends
// `{ id, method, params }` without the field (Codex style), so this client
// adds it by wrapping the process host's writeLine.
function withJsonRpcField(host) {
    return {
        ...host,
        writeLine: message => {
            if (!message || typeof message !== 'object' || message.jsonrpc) return host.writeLine(message);
            return host.writeLine({ jsonrpc: '2.0', ...message });
        }
    };
}

// Starts one `dsh --profile acp` (or generic ACP agent) process and wires the
// JSONL JSON-RPC transport. `options.env` must already be the minimal
// environment (with ELECTRON_RUN_AS_NODE for the DSH launcher).
// options: { executablePath, args?, cwd, env, onNotification, onServerRequest,
//            onProtocolError, onProcessError, onBadLine, onMessage }
function createAcpClient(options = {}) {
    const host = createProcessHost({
        executablePath: options.executablePath,
        args: Array.isArray(options.args) ? options.args : registry.acpArgsFor(options.backendId),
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
    const rpcHost = withJsonRpcField(host);
    const client = createJsonRpcClient(rpcHost, {
        onNotification: (method, params) => { if (typeof options.onNotification === 'function') options.onNotification(method, params); },
        onServerRequest: (method, params, id) => (typeof options.onServerRequest === 'function' ? options.onServerRequest(method, params, id) : null),
        onProtocolError: options.onProtocolError,
        requestTimeoutMs: options.requestTimeoutMs
    });

    let protocolVersion = null;
    let agentCapabilities = {};
    let authMethods = [];
    let sessionId = null;

    // If the agent process exits while requests are pending, reject them
    // instead of waiting for the safety-net timeout.
    host.exited.then(() => { try { client.close('acp-exit'); } catch (_) { /* ignore */ } }).catch(() => {});

    async function initialize(clientInfo) {
        const result = await client.request('initialize', {
            protocolVersion: 1,
            clientCapabilities: {
                fs: { readTextFile: false, writeTextFile: false },
                terminal: false
            },
            clientInfo: (clientInfo && typeof clientInfo === 'object') ? clientInfo : { name: 'chat-in-one', version: '2.3.0' }
        }, options.initializeTimeoutMs || INITIALIZE_TIMEOUT_MS);
        protocolVersion = result && Number.isFinite(Number(result.protocolVersion)) ? Number(result.protocolVersion) : 1;
        agentCapabilities = (result && result.agentCapabilities && typeof result.agentCapabilities === 'object') ? result.agentCapabilities : {};
        authMethods = Array.isArray(result && result.authMethods) ? result.authMethods : [];
        return result || {};
    }

    async function authenticate(methodId) {
        // ACP requires a string methodId when an auth method is advertised. DSH
        // advertises none (authMethods: []): skip authenticate entirely instead
        // of sending invalid params. Callers treat {ok:false} as non-fatal.
        const resolvedMethod = methodId || (authMethods[0] && (authMethods[0].id || authMethods[0].methodId)) || null;
        if (!resolvedMethod) return { ok: true, skipped: true };
        try {
            await client.request('authenticate', { methodId: String(resolvedMethod) }, options.sessionTimeoutMs || SESSION_TIMEOUT_MS);
            return { ok: true };
        } catch (error) {
            return { ok: false, error: error?.message || String(error) };
        }
    }

    async function newSession(params = {}) {
        const result = await client.request('session/new', {
            cwd: params.cwd,
            mcpServers: Array.isArray(params.mcpServers) ? params.mcpServers : []
        }, options.sessionTimeoutMs || SESSION_TIMEOUT_MS);
        sessionId = result && result.sessionId ? String(result.sessionId) : sessionId;
        return result || {};
    }

    async function resumeSession(params = {}) {
        const result = await client.request('session/resume', {
            sessionId: String(params.sessionId || ''),
            cwd: params.cwd,
            mcpServers: Array.isArray(params.mcpServers) ? params.mcpServers : []
        }, options.sessionTimeoutMs || SESSION_TIMEOUT_MS);
        sessionId = result && result.sessionId ? String(result.sessionId) : String(params.sessionId || sessionId || '');
        return result || {};
    }

    // session/prompt resolves when the turn finishes. Long tasks are governed
    // by the run idle timer; PROMPT_TIMEOUT_MS is only a safety net.
    async function prompt(params = {}) {
        const sid = String(params.sessionId || sessionId || '');
        const result = await client.request('session/prompt', {
            sessionId: sid,
            prompt: Array.isArray(params.prompt) ? params.prompt : []
        }, PROMPT_TIMEOUT_MS);
        return result || {};
    }

    function cancel(sessionIdOverride) {
        const sid = String(sessionIdOverride || sessionId || '');
        if (!sid) return Promise.resolve();
        return client.notify('session/cancel', { sessionId: sid }).catch(() => {});
    }

    async function closeSession(graceMs) {
        const sid = sessionId;
        let result = null;
        if (sid) {
            try {
                result = await client.request('session/close', { sessionId: sid }, Math.max(1000, Math.min(CLOSE_TIMEOUT_MS, Number(graceMs) || CLOSE_TIMEOUT_MS)));
            } catch (_) { /* closing is best effort; process teardown below */ }
        }
        sessionId = null;
        return result || {};
    }

    async function close(graceMs) {
        try { await closeSession(graceMs); } catch (_) { /* ignore */ }
        client.close('acp-close');
        return host.close(graceMs);
    }

    return {
        host,
        client,
        initialize,
        authenticate,
        newSession,
        resumeSession,
        prompt,
        cancel,
        closeSession,
        close,
        killTree: () => host.killTree(),
        get pid() { return host.pid; },
        get exitInfo() { return host.exitInfo; },
        get stderrTail() { return host.stderrTail; },
        get protocolVersion() { return protocolVersion; },
        get agentCapabilities() { return agentCapabilities; },
        get sessionId() { return sessionId; },
        set sessionId(value) { sessionId = value ? String(value) : null; }
    };
}

module.exports = {
    INITIALIZE_TIMEOUT_MS,
    SESSION_TIMEOUT_MS,
    PROMPT_TIMEOUT_MS,
    CLOSE_TIMEOUT_MS,
    createAcpClient,
    withJsonRpcField
};
