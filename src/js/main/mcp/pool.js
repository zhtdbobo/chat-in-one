// v2.3 P1 (arch §4.4): cross-run MCP connection pool.
// - one connection per serverId, reused across runs (lazy connect on first acquire);
// - idle reap (default 5 minutes without acquire/call, CHAT_IN_ONE_MCP_IDLE_TTL_MS);
// - config change / delete / disable / credential change -> closeServer(id);
// - reconnect with exponential backoff (500ms -> 30s, max 10 attempts, reset after a
//   stable period); during reconnect the last tool list is kept and calls fail;
//   when the budget is exhausted the tools are unregistered until a manual restart;
// - tools/list_changed notification -> re-listTools, atomic replace, failure keeps
//   the old generation; listeners are notified when the tool set changes.
'use strict';

const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { ToolListChangedNotificationSchema } = require('@modelcontextprotocol/sdk/types.js');
const mcpTransport = require('./transport');
const { MCP_ERROR_CODES, classifyMcpError, sanitizeMcpMessage } = require('./errors');
const { throwIfAborted, withAbort } = require('../modelTransport');

const DEFAULT_IDLE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 30 * 1000;
const RECONNECT_MAX_ATTEMPTS = 10;
const STABLE_RESET_MS = 30 * 1000;
const DEFAULT_STARTUP_TIMEOUT_MS = 30000;
const DEFAULT_LIST_TIMEOUT_MS = 60000;
const DEFAULT_CLOSE_TIMEOUT_MS = 5000;
const REFRESH_DEBOUNCE_MS = 50;

const entries = new Map(); // serverId -> entry
const listeners = new Set(); // { ids: Set<string>, fn }

function positiveNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

function envNumber(name, fallback) {
    const number = Number(process.env[name]);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function idleTtlMs() { return envNumber('CHAT_IN_ONE_MCP_IDLE_TTL_MS', DEFAULT_IDLE_TTL_MS); }
function reconnectBaseMs() { return envNumber('CHAT_IN_ONE_MCP_RECONNECT_BASE_MS', DEFAULT_RECONNECT_BASE_MS); }
function reconnectMaxMs() { return envNumber('CHAT_IN_ONE_MCP_RECONNECT_MAX_MS', DEFAULT_RECONNECT_MAX_MS); }
function stableResetMs() { return envNumber('CHAT_IN_ONE_MCP_STABLE_RESET_MS', STABLE_RESET_MS); }

function makeTimeoutError(message) {
    const error = new Error(message || 'MCP 请求超时');
    error.name = 'McpTimeoutError';
    error.code = MCP_ERROR_CODES.TIMEOUT;
    return error;
}

function withTimeout(promise, timeoutMs, message) {
    const ms = positiveNumber(timeoutMs);
    if (!ms) return Promise.resolve(promise);
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(makeTimeoutError(message));
        }, ms);
        Promise.resolve(promise).then(
            value => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); },
            error => { if (settled) return; settled = true; clearTimeout(timer); reject(error); }
        );
    });
}

function sortedObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = String(value[key]);
    return out;
}

// Everything that changes what a connection actually is. Credential values are
// intentionally NOT part of the key (they resolve at connect time; changing a
// credential closes the server explicitly via manager).
function serverKey(server) {
    return JSON.stringify({
        transport: server.transport === 'streamable-http' ? 'streamable-http' : 'stdio',
        command: String(server.command || ''),
        args: Array.isArray(server.args) ? server.args.map(String) : [],
        cwd: String(server.cwd || ''),
        env: sortedObject(server.env),
        url: String(server.url || ''),
        headers: sortedObject(server.headers),
        timeoutMs: positiveNumber(server.timeoutMs),
        startupTimeoutMs: positiveNumber(server.startupTimeoutMs),
        closeTimeoutMs: positiveNumber(server.closeTimeoutMs)
    });
}

function normalizeTools(result, entry) {
    const warnings = [];
    const seen = new Set();
    const tools = [];
    const list = Array.isArray(result && result.tools) ? result.tools : [];
    for (const tool of list) {
        if (!tool || typeof tool.name !== 'string' || !tool.name) continue;
        if (seen.has(tool.name)) {
            warnings.push({ serverId: entry.serverId, serverName: entry.serverName, code: 'mcp_duplicate_tool_name', tool: tool.name });
            continue;
        }
        seen.add(tool.name);
        tools.push(tool);
    }
    return { tools, warnings };
}

function toolsSignature(tools) {
    try {
        return JSON.stringify((tools || []).map(tool => ({
            name: tool.name, description: tool.description || '', inputSchema: tool.inputSchema || null
        })));
    } catch (_) {
        return String((tools || []).map(tool => tool.name).join('\0'));
    }
}

function emitToolsChanged(entry, reason) {
    for (const listener of Array.from(listeners)) {
        if (listener.ids && !listener.ids.has(entry.serverId)) continue;
        try {
            listener.fn({
                serverId: entry.serverId, serverName: entry.serverName,
                tools: entry.tools.slice(), generation: entry.generation, reason: reason || 'list_changed'
            });
        } catch (_) { /* listener failures never break the pool */ }
    }
}

function setTools(entry, tools, reason) {
    const next = Array.isArray(tools) ? tools : [];
    const changed = toolsSignature(next) !== toolsSignature(entry.tools);
    entry.tools = next;
    if (changed) {
        entry.generation += 1;
        // The initial connect/reconnect result is returned directly to the
        // acquiring run; subscribers (live runs) only care about a change that
        // happens while they hold the pooled connection.
        if (reason === 'list_changed' || reason === 'exhausted') emitToolsChanged(entry, reason);
    }
    return changed;
}

function clearEntryTimers(entry) {
    if (entry.idleTimer) { clearTimeout(entry.idleTimer); entry.idleTimer = null; }
    if (entry.reconnectTimer) { clearTimeout(entry.reconnectTimer); entry.reconnectTimer = null; }
    if (entry.stableTimer) { clearTimeout(entry.stableTimer); entry.stableTimer = null; }
    if (entry.refreshTimer) { clearTimeout(entry.refreshTimer); entry.refreshTimer = null; }
}

function touch(entry) {
    entry.lastUsedAt = Date.now();
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    const ttl = idleTtlMs();
    if (ttl <= 0) return;
    entry.idleTimer = setTimeout(() => {
        entry.idleTimer = null;
        if (entry.closed) return;
        void closeServer(entry.serverId);
    }, ttl);
    if (typeof entry.idleTimer.unref === 'function') entry.idleTimer.unref();
}

function scheduleStableReset(entry) {
    if (entry.stableTimer) clearTimeout(entry.stableTimer);
    const ms = stableResetMs();
    if (ms <= 0) { entry.reconnectAttempt = 0; return; }
    entry.stableTimer = setTimeout(() => {
        entry.stableTimer = null;
        if (!entry.closed && entry.state === 'connected') entry.reconnectAttempt = 0;
    }, ms);
    if (typeof entry.stableTimer.unref === 'function') entry.stableTimer.unref();
}

function createEntry(server) {
    const serverId = String(server.id || '');
    const serverName = String(server.serverName || server.name || serverId || 'mcp');
    return {
        serverId, serverName, server, key: serverKey(server),
        client: null, transport: null, secrets: [], closeTimeoutMs: positiveNumber(server.closeTimeoutMs) || DEFAULT_CLOSE_TIMEOUT_MS,
        state: 'idle', tools: [], warnings: [], generation: 0,
        reconnectAttempt: 0, connectPromise: null, error: null,
        idleTimer: null, reconnectTimer: null, stableTimer: null, refreshTimer: null,
        lastUsedAt: 0, closed: false, options: {}
    };
}

async function closeTransportBounded(transport, timeoutMs) {
    if (!transport || typeof transport.close !== 'function') return true;
    let timer = null;
    let timedOut = false;
    try {
        await Promise.race([
            Promise.resolve().then(() => transport.close()).catch(() => {}),
            new Promise(resolve => { timer = setTimeout(() => { timedOut = true; resolve(); }, Math.max(1, positiveNumber(timeoutMs) || DEFAULT_CLOSE_TIMEOUT_MS)); })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
    return !timedOut;
}

async function closeClientSafe(client, transport, timeoutMs) {
    await closeTransportBounded(transport, timeoutMs);
    if (client && typeof client.close === 'function') {
        try { await withTimeout(Promise.resolve().then(() => client.close()), positiveNumber(timeoutMs) || DEFAULT_CLOSE_TIMEOUT_MS, 'MCP 关闭超时'); }
        catch (_) { /* ignore */ }
    }
}

function scheduleReconnect(entry) {
    if (entry.closed || entry.reconnectTimer) return;
    const attempt = entry.reconnectAttempt + 1;
    if (attempt > RECONNECT_MAX_ATTEMPTS) {
        // Budget exhausted: unregister tools until manual restart.
        entry.state = 'exhausted';
        entry.reconnectAttempt = attempt;
        entry.client = null;
        entry.transport = null;
        if (entry.tools.length) {
            entry.tools = [];
            entry.generation += 1;
            emitToolsChanged(entry, 'exhausted');
        }
        return;
    }
    entry.reconnectAttempt = attempt;
    entry.state = 'reconnecting';
    const delay = Math.min(reconnectBaseMs() * Math.pow(2, attempt - 1), reconnectMaxMs());
    entry.reconnectTimer = setTimeout(() => {
        entry.reconnectTimer = null;
        if (entry.closed) return;
        void connectEntry(entry, entry.options || {});
    }, delay);
    if (typeof entry.reconnectTimer.unref === 'function') entry.reconnectTimer.unref();
}

function handleClientClose(entry, client) {
    if (entry.closed || entry.client !== client) return;
    entry.client = null;
    entry.transport = null;
    if (entry.stableTimer) { clearTimeout(entry.stableTimer); entry.stableTimer = null; }
    entry.state = 'reconnecting';
    scheduleReconnect(entry);
}

async function connectEntry(entry, options = {}) {
    if (entry.closed) return { ok: false, code: MCP_ERROR_CODES.CONNECTION_CLOSED, error: 'MCP 连接已关闭' };
    if (entry.state === 'connected' && entry.client) return { ok: true, entry };
    if (entry.connectPromise) return entry.connectPromise;
    entry.connectPromise = (async () => {
        const server = entry.server;
        const prepared = mcpTransport.createMcpTransport(server, {
            fetch: options.fetch,
            resolve: options.credentialResolver
        });
        if (!prepared.ok) {
            entry.state = 'exhausted';
            entry.error = {
                code: prepared.code || MCP_ERROR_CODES.SERVER_UNAVAILABLE,
                error: sanitizeMcpMessage(prepared.error || 'MCP 服务器配置无效', []),
                ...(Array.isArray(prepared.missing) ? { missing: prepared.missing } : {})
            };
            entry.connectPromise = null;
            return { ok: false, ...entry.error, entry };
        }
        const client = new Client({ name: 'chat-in-one-client', version: '1.0.0' }, {
            capabilities: {},
            onclose: () => handleClientClose(entry, client),
            onerror: () => { /* connection errors surface through call/list failures */ }
        });
        try {
            // tools/list_changed -> re-listTools (atomic replace, old generation
            // kept on failure). The SDK only wires its own handler when the server
            // advertises capabilities.tools.listChanged, so register our own
            // notification handler unconditionally as well.
            if (typeof client.setNotificationHandler === 'function') {
                client.setNotificationHandler(ToolListChangedNotificationSchema, () => { scheduleRefresh(entry); });
            }
            const startupTimeoutMs = positiveNumber(options.startupTimeoutMs)
                || positiveNumber(server.startupTimeoutMs) || DEFAULT_STARTUP_TIMEOUT_MS;
            const listTimeoutMs = positiveNumber(options.listTimeoutMs)
                || positiveNumber(server.timeoutMs) || DEFAULT_LIST_TIMEOUT_MS;
            await withTimeout(
                withAbort(() => client.connect(prepared.transport), options.signal),
                startupTimeoutMs,
                'MCP 服务器启动超时（' + startupTimeoutMs + 'ms）'
            );
            const result = await withTimeout(
                withAbort(() => client.listTools(undefined, { signal: options.signal }), options.signal),
                listTimeoutMs,
                'MCP 工具列表超时（' + listTimeoutMs + 'ms）'
            );
            throwIfAborted(options.signal);
            if (entry.closed) {
                await closeClientSafe(client, prepared.transport, entry.closeTimeoutMs);
                entry.connectPromise = null;
                return { ok: false, code: MCP_ERROR_CODES.CONNECTION_CLOSED, error: 'MCP 连接已关闭', entry };
            }
            const normalized = normalizeTools(result, entry);
            entry.client = client;
            entry.transport = prepared.transport;
            entry.secrets = Array.isArray(prepared.secrets) ? prepared.secrets : [];
            entry.state = 'connected';
            entry.error = null;
            entry.warnings = normalized.warnings;
            entry.connectPromise = null;
            scheduleStableReset(entry);
            setTools(entry, normalized.tools, 'connect');
            touch(entry);
            return { ok: true, entry };
        } catch (error) {
            await closeClientSafe(client, prepared.transport, entry.closeTimeoutMs);
            const aborted = !!(options.signal && options.signal.aborted) || error?.name === 'AbortError';
            const classified = classifyMcpError(error, {
                fallbackCode: MCP_ERROR_CODES.SERVER_UNAVAILABLE,
                stage: 'connect'
            });
            const message = sanitizeMcpMessage(classified.message || 'MCP 服务器不可用', prepared.secrets || []);
            entry.error = { code: classified.code, error: message };
            entry.connectPromise = null;
            entry.client = null;
            entry.transport = null;
            if (!aborted) scheduleReconnect(entry);
            return { ok: false, ...entry.error, entry, aborted };
        }
    })();
    return entry.connectPromise;
}

function scheduleRefresh(entry) {
    if (entry.closed || entry.state !== 'connected') return;
    if (entry.refreshTimer) return;
    entry.refreshTimer = setTimeout(() => {
        entry.refreshTimer = null;
        void refreshTools(entry);
    }, REFRESH_DEBOUNCE_MS);
    if (typeof entry.refreshTimer.unref === 'function') entry.refreshTimer.unref();
}

// Re-list tools; on failure keep the old generation (atomic replace).
async function refreshTools(entry, options = {}) {
    if (entry.closed || entry.state !== 'connected' || !entry.client || typeof entry.client.listTools !== 'function') {
        return { ok: false, changed: false };
    }
    const client = entry.client;
    const listTimeoutMs = positiveNumber(options.listTimeoutMs)
        || positiveNumber(entry.server.timeoutMs) || DEFAULT_LIST_TIMEOUT_MS;
    try {
        const result = await withTimeout(
            withAbort(() => client.listTools(undefined, { signal: options.signal }), options.signal),
            listTimeoutMs,
            'MCP 工具列表超时（' + listTimeoutMs + 'ms）'
        );
        if (entry.closed || entry.client !== client) return { ok: false, changed: false };
        const normalized = normalizeTools(result, entry);
        entry.warnings = normalized.warnings;
        const changed = setTools(entry, normalized.tools, 'list_changed');
        return { ok: true, changed };
    } catch (_) {
        return { ok: false, changed: false };
    }
}

async function closeServer(serverId) {
    const id = String(serverId == null ? '' : serverId);
    const entry = entries.get(id);
    if (!entry) return { ok: true, closed: false };
    entries.delete(id);
    entry.closed = true;
    clearEntryTimers(entry);
    const client = entry.client;
    const transport = entry.transport;
    entry.client = null;
    entry.transport = null;
    entry.state = 'closed';
    await closeClientSafe(client, transport, entry.closeTimeoutMs);
    return { ok: true, closed: true };
}

async function closeAll() {
    const ids = Array.from(entries.keys());
    await Promise.all(ids.map(id => closeServer(id)));
    return { ok: true, closed: ids.length };
}

function subscribe(serverIds, listener) {
    if (typeof listener !== 'function') return () => {};
    const ids = new Set((Array.isArray(serverIds) ? serverIds : [serverIds]).map(id => String(id)));
    const record = { ids, fn: listener };
    listeners.add(record);
    return () => { listeners.delete(record); };
}

// Acquires (or reuses) one pooled connection per server and returns the same
// shape as getMcpTools: { tools, session, errors, warnings }.
async function acquire(servers, signal, options = {}) {
    const allTools = [];
    const errors = [];
    const warnings = [];
    const clients = [];
    for (const server of Array.isArray(servers) ? servers : []) {
        throwIfAborted(signal);
        if (!server || typeof server !== 'object') continue;
        const serverId = String(server.id || '');
        if (!serverId) continue;
        const serverName = String(server.serverName || server.name || serverId || 'mcp');
        const isHttp = server.transport === 'streamable-http';
        if (!isHttp && !server.command) continue;
        if (isHttp && !server.url) {
            errors.push({ serverId, serverName, code: MCP_ERROR_CODES.SERVER_UNAVAILABLE, error: '缺少 MCP 服务器 URL' });
            continue;
        }
        let entry = entries.get(serverId);
        const key = serverKey(server);
        if (entry && entry.key !== key) {
            await closeServer(serverId);
            entry = null;
        }
        if (!entry) {
            entry = createEntry(server);
            entries.set(serverId, entry);
        } else {
            entry.server = server;
            entry.serverName = serverName;
        }
        entry.options = {
            fetch: options.fetch,
            credentialResolver: options.credentialResolver,
            startupTimeoutMs: options.startupTimeoutMs,
            listTimeoutMs: options.listTimeoutMs
        };
        try {
            if (entry.state !== 'connected') {
                if (entry.state === 'exhausted') {
                    errors.push({ serverId, serverName, code: MCP_ERROR_CODES.SERVER_UNAVAILABLE, error: 'MCP 服务器重连次数已用尽，请重启应用或重新启用' });
                    continue;
                }
                if (entry.reconnectTimer) { clearTimeout(entry.reconnectTimer); entry.reconnectTimer = null; }
                const result = await connectEntry(entry, entry.options);
                throwIfAborted(signal);
                if (!result.ok) {
                    if (entry.state === 'reconnecting' && entry.tools.length) {
                        // Keep the last tool list while reconnecting; calls fail.
                    } else {
                        errors.push({
                            serverId, serverName,
                            code: result.code || MCP_ERROR_CODES.SERVER_UNAVAILABLE,
                            error: result.error || 'MCP 服务器不可用',
                            ...(Array.isArray(result.missing) ? { missing: result.missing } : {})
                        });
                        continue;
                    }
                }
            }
            touch(entry);
            if (entry.client) {
                clients.push({
                    id: serverId, serverName, client: entry.client,
                    secrets: entry.secrets || [], closeTimeoutMs: entry.closeTimeoutMs
                });
            }
            for (const tool of entry.tools || []) allTools.push({ ...tool, serverId });
            for (const warning of entry.warnings || []) warnings.push({ ...warning, serverId, serverName });
        } catch (error) {
            if (signal?.aborted || error?.name === 'AbortError') throw error;
            const classified = classifyMcpError(error, { fallbackCode: MCP_ERROR_CODES.SERVER_UNAVAILABLE });
            errors.push({ serverId, serverName, code: classified.code, error: sanitizeMcpMessage(classified.message || 'MCP 服务器不可用', []) });
        }
    }
    const session = {
        pooled: true,
        clients,
        getClient: id => {
            const entry = entries.get(String(id == null ? '' : id));
            if (!entry || entry.state !== 'connected') return null;
            // A tool call keeps the pooled connection from being reaped mid-run.
            touch(entry);
            return entry.client;
        },
        getSecrets: id => {
            const entry = entries.get(String(id == null ? '' : id));
            return entry ? (entry.secrets || []) : [];
        },
        close: async () => {}
    };
    return { tools: allTools, session, errors, warnings };
}

function getClient(serverId) {
    const entry = entries.get(String(serverId == null ? '' : serverId));
    if (!entry || entry.state !== 'connected') return null;
    touch(entry);
    return entry.client;
}

function getStatus(serverId) {
    const entry = entries.get(String(serverId == null ? '' : serverId));
    if (!entry) return null;
    return {
        serverId: entry.serverId, serverName: entry.serverName, state: entry.state,
        toolCount: entry.tools.length, generation: entry.generation,
        reconnectAttempt: entry.reconnectAttempt, lastUsedAt: entry.lastUsedAt,
        error: entry.error
    };
}

function listServerIds() { return Array.from(entries.keys()); }

async function resetForTests() {
    await closeAll();
    listeners.clear();
}

module.exports = {
    DEFAULT_IDLE_TTL_MS,
    RECONNECT_MAX_ATTEMPTS,
    acquire,
    getClient,
    getStatus,
    listServerIds,
    subscribe,
    refreshTools,
    closeServer,
    closeAll,
    resetForTests,
    // exported for tests
    serverKey,
    _entries: entries
};
