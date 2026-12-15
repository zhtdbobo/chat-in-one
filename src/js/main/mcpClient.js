// MCP stdio client lifecycle, extracted from stream.js. Normal chat keeps the
// existing "connect per request, close in finally" behaviour.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { throwIfAborted, withAbort } = require('./modelTransport');

const activeMcpSessions = new Set();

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

async function getMcpTools(servers, signal) {
    const allTools = [];
    const session = { clients: [], toolNameToServerMap: new Map(), closed: false, signal };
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
                const transport = new StdioClientTransport({
                    command: server.command,
                    args: (server.args || '').split(',').map(a => a.trim()).filter(Boolean)
                });
                const client = new Client({ name: 'chat-in-one-client', version: '1.0.0' }, { capabilities: {} });
                entry = { id: server.id, client, transport };
                // Register before connect so stopping an in-flight connection can close it.
                session.clients.push(entry);
                await withAbort(() => client.connect(transport), signal);
                const result = await withAbort(() => client.listTools(undefined, { signal }), signal);
                throwIfAborted(signal);
                for (const tool of result.tools) {
                    if (session.toolNameToServerMap.has(tool.name)) {
                        console.warn('Skipping duplicate MCP tool name:', tool.name);
                        continue;
                    }
                    session.toolNameToServerMap.set(tool.name, server.id);
                    allTools.push({ ...tool, serverId: server.id });
                }
            } catch (error) {
                if (signal?.aborted || error.name === 'AbortError') throw error;
                console.error('Failed to connect to MCP server ' + server.name + ':', error);
                if (entry) {
                    session.clients = session.clients.filter(c => c !== entry);
                    await entry.transport.close().catch(() => {});
                }
            }
        }
        return { tools: allTools, session };
    } catch (error) {
        await closeMcpSession(session);
        throw error;
    }
}

module.exports = { getMcpTools, closeMcpSession, cleanupMcpClients, activeMcpSessions };
