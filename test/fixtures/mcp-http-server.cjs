// v2.3 M2: loopback Streamable HTTP MCP server fixture (SDK server module).
// Stateful sessions: one Server + transport per initialized session so the
// same fixture can serve multiple sequential client connections.
'use strict';

const http = require('node:http');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

async function createMcpHttpServer(options = {}) {
    const requests = [];
    const toolCalls = [];
    const transports = new Map();
    const requireAuth = typeof options.requireAuth === 'string' ? options.requireAuth : '';
    const delayMs = Number(options.delayMs) > 0 ? Number(options.delayMs) : 0;
    let sessionSeq = 0;

    function createServer() {
        const server = new Server({ name: 'fake-mcp-http', version: '1.0.0' }, { capabilities: { tools: {} } });
        server.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: [
                {
                    name: 'echo',
                    description: 'Echo text back',
                    inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
                },
                {
                    name: 'boom',
                    description: 'Return an MCP isError result',
                    inputSchema: { type: 'object', properties: {} }
                },
                {
                    name: 'slow',
                    description: 'Sleep then return',
                    inputSchema: { type: 'object', properties: { ms: { type: 'number' } } }
                },
                {
                    name: 'authEcho',
                    description: 'Echo the Authorization header value',
                    inputSchema: { type: 'object', properties: {} }
                }
            ]
        }));
        server.setRequestHandler(CallToolRequestSchema, async request => {
            const name = request.params && request.params.name;
            const args = (request.params && request.params.arguments) || {};
            toolCalls.push({ name, args });
            if (name === 'echo') {
                return { content: [{ type: 'text', text: 'HTTP-ECHO:' + String(args.text === undefined ? '' : args.text) }] };
            }
            if (name === 'boom') {
                return { isError: true, content: [{ type: 'text', text: 'HTTP-BOOM:' + (options.boomText || 'error') }] };
            }
            if (name === 'slow') {
                const waitMs = Number(args.ms) > 0 ? Number(args.ms) : (delayMs || 500);
                await new Promise(resolve => setTimeout(resolve, waitMs));
                return { content: [{ type: 'text', text: 'HTTP-SLOW-DONE' }] };
            }
            if (name === 'authEcho') {
                const auth = (requests[requests.length - 1] && requests[requests.length - 1].headers.authorization) || '';
                return { content: [{ type: 'text', text: 'AUTH:' + auth }] };
            }
            return { isError: true, content: [{ type: 'text', text: 'UNKNOWN-TOOL:' + String(name) }] };
        });
        return server;
    }

    const httpServer = http.createServer(async (req, res) => {
        const headerSnapshot = {};
        for (const [key, value] of Object.entries(req.headers || {})) headerSnapshot[key] = String(value);
        requests.push({ method: req.method, url: req.url, headers: headerSnapshot });
        if (requireAuth && headerSnapshot.authorization !== requireAuth) {
            res.statusCode = 401;
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ error: 'unauthorized' }));
            return;
        }
        let parsedBody;
        if (req.method === 'POST') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const text = Buffer.concat(chunks).toString('utf8');
            if (text) {
                try { parsedBody = JSON.parse(text); } catch (_) { parsedBody = undefined; }
            }
        }
        try {
            const sessionId = headerSnapshot['mcp-session-id'];
            let transport = sessionId ? transports.get(sessionId) : null;
            if (!transport) {
                if (req.method === 'POST' && parsedBody && parsedBody.method === 'initialize') {
                    sessionSeq += 1;
                    const newTransport = new StreamableHTTPServerTransport({
                        sessionIdGenerator: () => 'fake-mcp-session-' + sessionSeq
                    });
                    const server = createServer();
                    await server.connect(newTransport);
                    newTransport.onclose = () => {
                        if (newTransport.sessionId) transports.delete(newTransport.sessionId);
                        try { void server.close(); } catch (_) {}
                    };
                    await newTransport.handleRequest(req, res, parsedBody);
                    if (newTransport.sessionId) transports.set(newTransport.sessionId, newTransport);
                    return;
                }
                res.statusCode = 400;
                res.setHeader('content-type', 'application/json');
                res.end(JSON.stringify({ error: 'missing mcp-session-id' }));
                return;
            }
            await transport.handleRequest(req, res, parsedBody);
            if (req.method === 'DELETE' && sessionId) transports.delete(sessionId);
        } catch (error) {
            if (!res.headersSent) res.statusCode = 500;
            try { res.end(JSON.stringify({ error: String(error && error.message || error) })); } catch (_) {}
        }
    });
    await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const port = httpServer.address().port;

    return {
        url: `http://127.0.0.1:${port}/mcp`,
        port,
        requests,
        toolCalls,
        async close() {
            await new Promise(resolve => {
                try { httpServer.closeAllConnections?.(); } catch (_) {}
                httpServer.close(resolve);
            });
            for (const transport of transports.values()) {
                try { await transport.close(); } catch (_) {}
            }
            transports.clear();
        }
    };
}

module.exports = { createMcpHttpServer };
