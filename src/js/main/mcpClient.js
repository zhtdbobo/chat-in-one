// MCP stdio client lifecycle, extracted from stream.js. Normal chat keeps the
// existing "connect per request, close in finally" behaviour.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { throwIfAborted, withAbort } = require('./modelTransport');
const mcpSchema = require('./mcp/schema');

const activeMcpSessions = new Set();
const DEFAULT_MCP_CLOSE_TIMEOUT_MS = 5000;

async function closeMcpSession(session) {
    if (!session) return;
    if (session.closePromise) return session.closePromise;
    session.closed = true;
    session.signal?.removeEventListener('abort', session.onAbort);
    session.closePromise = (async () => {
        await Promise.all(session.clients.map(async entry => {
            try { await entry.transport?.close(); }
            catch (error) { console.error('Error closing MCP transport:', error); }
        }));
        activeMcpSessions.delete(session);
    })();
    return session.closePromise;
}

async function cleanupMcpClients() {
    await Promise.all(Array.from(activeMcpSessions, closeMcpSession));
}

async function getMcpTools(servers, signal, options = {}) {
    const allTools = [];
    const session = { clients: [], toolNameToServerMap: new Map(), closed: false, signal };
    const errors = [];
    const warnings = [];
    const closeBudgetMs = Number(options.closeTimeoutMs) > 0 ? Number(options.closeTimeoutMs) : DEFAULT_MCP_CLOSE_TIMEOUT_MS;
    session.onAbort = () => { void closeMcpSession(session); };
    activeMcpSessions.add(session);
    signal?.addEventListener('abort', session.onAbort, { once: true });
    try {
        throwIfAborted(signal);
        for (const server of servers) {
            throwIfAborted(signal);
            if (!server.command) continue;
            let entry;
            try {
                const transportOptions = {
                    command: server.command,
                    args: mcpSchema.normalizeArgs(server.args)
                };
                if (typeof server.cwd === 'string' && server.cwd) transportOptions.cwd = server.cwd;
                const transport = new StdioClientTransport(transportOptions);
                const client = new Client({ name: 'chat-in-one-client', version: '1.0.0' }, { capabilities: {} });
                entry = { id: server.id, client, transport };
                // Register before connect so stopping an in-flight connection can close it.
                session.clients.push(entry);
                await withAbort(() => client.connect(transport), signal);
                const result = await withAbort(() => client.listTools(undefined, { signal }), signal);
                throwIfAborted(signal);
                // v2.1.1: never dedupe by raw tool name across servers — the
                // mcp__<serverName>__<rawName> namespace keeps both. Duplicate
                // names only inside one server are skipped with a warning.
                const seenToolNames = new Set();
                for (const tool of result.tools) {
                    if (seenToolNames.has(tool.name)) {
                        warnings.push({ serverId: server.id, serverName: server.serverName || server.name || server.id, code: 'mcp_duplicate_tool_name', tool: tool.name });
                        console.warn('Skipping duplicate MCP tool name:', tool.name, 'on server', server.id);
                        continue;
                    }
                    seenToolNames.add(tool.name);
                    session.toolNameToServerMap.set(server.id + '\0' + tool.name, server.id);
                    allTools.push({ ...tool, serverId: server.id });
                }
            } catch (error) {
                if (signal?.aborted || error.name === 'AbortError') throw error;
                console.error('Failed to connect to MCP server ' + server.name + ':', error);
                errors.push({
                    serverId: server.id,
                    serverName: server.serverName || server.name || server.id,
                    code: 'mcp_server_unavailable',
                    error: String(error?.message || error).slice(0, 500)
                });
                if (entry) {
                    session.clients = session.clients.filter(c => c !== entry);
                    // V211-A2-R: a failed server's transport.close() may hang;
                    // bound it with the same close budget so probe/run never
                    // blocks past its timeout/close budget.
                    await closeEntryWithTimeout(entry, closeBudgetMs);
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

// v2.1.1: one-shot probe (connect → listTools → close). Never registers tools
// and never writes configuration. Default timeout 12s, close budget 5s.
async function probeMcpServer(server, options = {}) {
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 12000;
    const closeTimeoutMs = Number(options.closeTimeoutMs) > 0 ? Number(options.closeTimeoutMs) : 5000;
    if (!server || typeof server !== 'object' || !server.command) {
        return { ok: false, code: 'invalid_mcp_server', error: '缺少 MCP 服务器命令' };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
        const result = await getMcpTools([server], controller.signal, { closeTimeoutMs });
        if (result.errors && result.errors.length) {
            await closeWithTimeout(result.session, closeTimeoutMs);
            const failure = result.errors[0];
            return { ok: false, code: failure.code || 'mcp_server_unavailable', error: failure.error || 'MCP 服务器不可用', latencyMs: Date.now() - start };
        }
        const tools = (result.tools || []).map(tool => ({ name: String(tool.name || '') }));
        await closeWithTimeout(result.session, closeTimeoutMs);
        return { ok: true, toolCount: tools.length, tools, latencyMs: Date.now() - start };
    } catch (error) {
        const aborted = controller.signal.aborted || error?.name === 'AbortError';
        return {
            ok: false,
            code: aborted ? 'mcp_timeout' : 'mcp_server_unavailable',
            error: aborted ? 'MCP 服务器响应超时（' + timeoutMs + 'ms）' : String(error?.message || error).slice(0, 500),
            latencyMs: Date.now() - start
        };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { getMcpTools, closeMcpSession, cleanupMcpClients, activeMcpSessions, probeMcpServer };
