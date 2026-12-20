// MCP client lifecycle. Normal chat keeps the run-level "connect per run,
// close in finally" behaviour (cross-run reuse is tracked as P1 remaining).
// v2.3 M2: stdio + Streamable HTTP transports via mcp/transport.js,
// credential template expansion (waiting-credentials), per-server isolation
// with structured MCP_* error codes, per-server timeouts and close budgets.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { throwIfAborted, withAbort } = require('./modelTransport');
const mcpSchema = require('./mcp/schema');
const mcpTransport = require('./mcp/transport');
const { MCP_ERROR_CODES, classifyMcpError, sanitizeMcpMessage } = require('./mcp/errors');
const mcpPool = require('./mcp/pool');

const activeMcpSessions = new Set();
const DEFAULT_MCP_CLOSE_TIMEOUT_MS = 5000;
const DEFAULT_MCP_STARTUP_TIMEOUT_MS = 30000;
const DEFAULT_MCP_LIST_TIMEOUT_MS = 60000;

function positiveNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
}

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
            value => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

async function closeMcpSession(session) {
    if (!session) return;
    if (session.closePromise) return session.closePromise;
    session.closed = true;
    session.signal?.removeEventListener('abort', session.onAbort);
    session.closePromise = (async () => {
        await Promise.all(session.clients.map(async entry => {
            try { await entry.transport?.close(); }
            catch (error) { console.error('Error closing MCP transport:', sanitizeMcpMessage(error?.message || error)); }
        }));
        activeMcpSessions.delete(session);
    })();
    return session.closePromise;
}

async function cleanupMcpClients() {
    await Promise.all(Array.from(activeMcpSessions, closeMcpSession));
    // v2.3 P1: also close every pooled cross-run connection.
    try { await mcpPool.closeAll(); } catch (_) { /* best-effort */ }
}

// Run-level one-shot session (connect -> listTools -> caller closes). Used by
// probe and as the fallback path; run traffic goes through getMcpTools (pool).
async function getMcpToolsOneShot(servers, signal, options = {}) {
    const allTools = [];
    const session = { clients: [], toolNameToServerMap: new Map(), closed: false, signal };
    const errors = [];
    const warnings = [];
    const closeBudgetMs = positiveNumber(options.closeTimeoutMs) || DEFAULT_MCP_CLOSE_TIMEOUT_MS;
    session.onAbort = () => { void closeMcpSession(session); };
    activeMcpSessions.add(session);
    signal?.addEventListener('abort', session.onAbort, { once: true });
    try {
        throwIfAborted(signal);
        for (const server of servers) {
            throwIfAborted(signal);
            if (!server || typeof server !== 'object') continue;
            const isHttp = server.transport === 'streamable-http';
            if (!isHttp && !server.command) continue;
            const serverId = String(server.id || '');
            const serverName = String(server.serverName || server.name || serverId || 'mcp');
            if (isHttp && !server.url) {
                errors.push({
                    serverId, serverName,
                    code: MCP_ERROR_CODES.SERVER_UNAVAILABLE,
                    error: '缺少 MCP 服务器 URL'
                });
                continue;
            }
            const prepared = mcpTransport.createMcpTransport(server, {
                fetch: options.fetch,
                resolve: options.credentialResolver
            });
            if (!prepared.ok) {
                errors.push({
                    serverId, serverName,
                    code: prepared.code || MCP_ERROR_CODES.SERVER_UNAVAILABLE,
                    error: sanitizeMcpMessage(prepared.error || 'MCP 服务器配置无效', []),
                    ...(Array.isArray(prepared.missing) ? { missing: prepared.missing } : {})
                });
                continue;
            }
            let entry;
            let connected = false;
            try {
                const client = new Client({ name: 'chat-in-one-client', version: '1.0.0' }, { capabilities: {} });
                const entryCloseTimeoutMs = positiveNumber(server.closeTimeoutMs) || closeBudgetMs;
                entry = {
                    id: serverId,
                    serverName,
                    client,
                    transport: prepared.transport,
                    secrets: prepared.secrets || [],
                    closeTimeoutMs: entryCloseTimeoutMs
                };
                // Register before connect so stopping an in-flight connection can close it.
                session.clients.push(entry);
                const startupTimeoutMs = positiveNumber(options.startupTimeoutMs)
                    || positiveNumber(server.startupTimeoutMs) || DEFAULT_MCP_STARTUP_TIMEOUT_MS;
                const listTimeoutMs = positiveNumber(options.listTimeoutMs)
                    || positiveNumber(server.timeoutMs) || DEFAULT_MCP_LIST_TIMEOUT_MS;
                await withTimeout(
                    withAbort(() => client.connect(prepared.transport), signal),
                    startupTimeoutMs,
                    'MCP 服务器启动超时（' + startupTimeoutMs + 'ms）'
                );
                connected = true;
                const result = await withTimeout(
                    withAbort(() => client.listTools(undefined, { signal }), signal),
                    listTimeoutMs,
                    'MCP 工具列表超时（' + listTimeoutMs + 'ms）'
                );
                throwIfAborted(signal);
                // v2.1.1: never dedupe by raw tool name across servers — the
                // mcp__<serverName>__<rawName> namespace keeps both. Duplicate
                // names only inside one server are skipped with a warning.
                const seenToolNames = new Set();
                const tools = Array.isArray(result?.tools) ? result.tools : [];
                for (const tool of tools) {
                    if (!tool || typeof tool.name !== 'string' || !tool.name) continue;
                    if (seenToolNames.has(tool.name)) {
                        warnings.push({ serverId: server.id, serverName, code: 'mcp_duplicate_tool_name', tool: tool.name });
                        console.warn('Skipping duplicate MCP tool name:', tool.name, 'on server', server.id);
                        continue;
                    }
                    seenToolNames.add(tool.name);
                    session.toolNameToServerMap.set(server.id + '\0' + tool.name, server.id);
                    allTools.push({ ...tool, serverId: server.id });
                }
            } catch (error) {
                if (signal?.aborted || error?.name === 'AbortError') throw error;
                const classified = classifyMcpError(error, {
                    fallbackCode: MCP_ERROR_CODES.SERVER_UNAVAILABLE,
                    stage: connected ? 'session' : 'connect'
                });
                const message = sanitizeMcpMessage(classified.message || 'MCP 服务器不可用', prepared.secrets || []);
                console.error('Failed to connect to MCP server ' + server.name + ':', message);
                errors.push({
                    serverId: server.id,
                    serverName,
                    code: classified.code,
                    error: message
                });
                if (entry) {
                    session.clients = session.clients.filter(c => c !== entry);
                    // V211-A2-R: a failed server's transport.close() may hang;
                    // bound it with the same close budget so probe/run never
                    // blocks past its timeout/close budget.
                    await closeEntryWithTimeout(entry, entry.closeTimeoutMs || closeBudgetMs);
                }
            }
        }
        if (!session.clients.length) {
            // No live clients left (all servers failed or skipped): nothing to
            // close later; avoid leaving an empty session in the active set.
            try { activeMcpSessions.delete(session); } catch (_) {}
        }
        return { tools: allTools, session, errors, warnings };
    } catch (error) {
        // V211-A2: abort/throw path must also respect the close budget so a
        // hung transport.close() cannot keep a probe alive forever.
        await closeWithTimeout(session, closeBudgetMs);
        throw error;
    }
}

// v2.3 P1 (arch §4.4): run traffic acquires pooled cross-run connections.
// Returns the same shape as getMcpToolsOneShot; `session.close` releases the
// tools-changed subscription only (connections stay alive for the next run).
async function getMcpTools(servers, signal, options = {}) {
    const list = Array.isArray(servers) ? servers : [];
    const serverIds = list.map(server => String(server && server.id || '')).filter(Boolean);
    let unsubscribe = null;
    if (typeof options.onToolsChanged === 'function' && serverIds.length) {
        unsubscribe = mcpPool.subscribe(serverIds, options.onToolsChanged);
    }
    try {
        const result = await mcpPool.acquire(list, signal, {
            fetch: options.fetch,
            credentialResolver: options.credentialResolver,
            closeTimeoutMs: options.closeTimeoutMs,
            startupTimeoutMs: options.startupTimeoutMs,
            listTimeoutMs: options.listTimeoutMs
        });
        if (result.session) {
            result.session.pooled = true;
            result.session.release = async () => {
                if (unsubscribe) { try { unsubscribe(); } catch (_) { /* ignore */ } unsubscribe = null; }
            };
        }
        return result;
    } catch (error) {
        if (unsubscribe) { try { unsubscribe(); } catch (_) { /* ignore */ } }
        throw error;
    }
}

async function closeWithTimeout(session, timeoutMs) {
    if (!session) return;
    let timer = null;
    let timedOut = false;
    try {
        await Promise.race([
            closeMcpSession(session),
            new Promise(resolve => {
                timer = setTimeout(() => { timedOut = true; resolve(); }, Math.max(1, timeoutMs));
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
        if (timedOut) {
            // Do not keep a session whose close hung in the active set; the
            // probe caller must be able to return within its budget.
            try { session.closed = true; } catch (_) {}
            try { activeMcpSessions.delete(session); } catch (_) {}
        }
    }
}

async function closeEntryWithTimeout(entry, timeoutMs) {
    if (!entry || !entry.transport || typeof entry.transport.close !== 'function') return false;
    let timer = null;
    let timedOut = false;
    try {
        const closing = Promise.resolve().then(() => entry.transport.close()).catch(() => {});
        await Promise.race([
            closing,
            new Promise(resolve => {
                timer = setTimeout(() => { timedOut = true; resolve(); }, Math.max(1, timeoutMs));
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
    return !timedOut;
}

// One-shot probe (connect → listTools → close). Never registers tools and
// never writes configuration. Supports both stdio and Streamable HTTP.
async function probeMcpServer(server, options = {}) {
    const timeoutMs = positiveNumber(options.timeoutMs)
        || positiveNumber(server?.startupTimeoutMs) || 12000;
    const closeTimeoutMs = positiveNumber(options.closeTimeoutMs)
        || positiveNumber(server?.closeTimeoutMs) || DEFAULT_MCP_CLOSE_TIMEOUT_MS;
    const isHttp = server && server.transport === 'streamable-http';
    if (!server || typeof server !== 'object' || (!server.command && !(isHttp && server.url))) {
        return { ok: false, code: 'invalid_mcp_server', error: '缺少 MCP 服务器命令或 URL' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
        const result = await getMcpToolsOneShot([server], controller.signal, {
            closeTimeoutMs,
            startupTimeoutMs: timeoutMs,
            listTimeoutMs: timeoutMs,
            fetch: options.fetch,
            credentialResolver: options.credentialResolver
        });
        if (result.errors && result.errors.length) {
            await closeWithTimeout(result.session, closeTimeoutMs);
            const failure = result.errors[0];
            return {
                ok: false,
                code: failure.code || MCP_ERROR_CODES.SERVER_UNAVAILABLE,
                error: failure.error || 'MCP 服务器不可用',
                ...(Array.isArray(failure.missing) ? { missing: failure.missing } : {}),
                latencyMs: Date.now() - start
            };
        }
        const tools = (result.tools || []).map(tool => ({ name: String(tool.name || '') }));
        await closeWithTimeout(result.session, closeTimeoutMs);
        return { ok: true, toolCount: tools.length, tools, latencyMs: Date.now() - start };
    } catch (error) {
        const aborted = controller.signal.aborted || error?.name === 'AbortError' || error?.name === 'McpTimeoutError';
        if (aborted) {
            return {
                ok: false,
                code: MCP_ERROR_CODES.TIMEOUT,
                error: 'MCP 服务器响应超时（' + timeoutMs + 'ms）',
                latencyMs: Date.now() - start
            };
        }
        const classified = classifyMcpError(error, { fallbackCode: MCP_ERROR_CODES.SERVER_UNAVAILABLE });
        return {
            ok: false,
            code: classified.code,
            error: sanitizeMcpMessage(classified.message || 'MCP 服务器不可用', []),
            latencyMs: Date.now() - start
        };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = {
    getMcpTools,
    getMcpToolsOneShot,
    closeMcpSession,
    cleanupMcpClients,
    activeMcpSessions,
    probeMcpServer,
    pool: mcpPool,
    DEFAULT_MCP_CLOSE_TIMEOUT_MS,
    DEFAULT_MCP_STARTUP_TIMEOUT_MS
};
