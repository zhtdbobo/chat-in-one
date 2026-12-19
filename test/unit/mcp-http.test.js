// v2.3 M2: Streamable HTTP transport + stdio env whitelist + per-server
// isolation + timeouts + credential expansion + redirect safety.
'use strict';

const http = require('node:http');
const { createMcpHttpServer } = require('../fixtures/mcp-http-server.cjs');
const mcpTransport = require('../../src/js/main/mcp/transport');
const mcpClient = require('../../src/js/main/mcpClient');
const mcpBridge = require('../../src/js/main/agent/tools/mcpBridge');

jest.setTimeout(30000);

const REF = name => '${credential:' + name + '}';
const TOKEN = 'ghp' + '_http_token';

function httpServer(handler) {
    return new Promise(resolve => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

describe('v2.3 M2 MCP transport factory', () => {
    test('URL validation only allows http/https without embedded credentials', () => {
        expect(mcpTransport.validateMcpUrl('https://mcp.example.com/mcp').ok).toBe(true);
        expect(mcpTransport.validateMcpUrl('http://127.0.0.1:8080/mcp').ok).toBe(true);
        expect(mcpTransport.validateMcpUrl('ftp://example.com/mcp').code).toBe('invalid_url');
        expect(mcpTransport.validateMcpUrl('file:///c:/secret').code).toBe('invalid_url');
        expect(mcpTransport.validateMcpUrl('https://user:pw@example.com/mcp').code).toBe('invalid_url');
        expect(mcpTransport.validateMcpUrl('https://example.com/mcp with space').code).toBe('invalid_url');
        expect(mcpTransport.validateMcpUrl('').code).toBe('invalid_url');
        const built = mcpTransport.createMcpTransport({ transport: 'streamable-http', url: 'ftp://x/mcp' });
        expect(built.ok).toBe(false);
        expect(built.code).toBe('MCP_SERVER_UNAVAILABLE');
    });

    test('stdio env = SDK safe whitelist + resolved explicit env, never process.env', () => {
        const sentinel = 'CIO_MCP_SENTINEL_' + Date.now();
        process.env[sentinel] = 'host-secret';
        try {
            const built = mcpTransport.createMcpTransport({
                transport: 'stdio', command: 'node', args: ['srv.js'],
                env: { EXPLICIT_TOKEN: REF('EXPLICIT_TOKEN'), GITHUB_TOKEN: REF('GITHUB_TOKEN') }
            }, { resolve: name => name === 'EXPLICIT_TOKEN' ? TOKEN : 'ghp_other' });
            expect(built.ok).toBe(true);
            expect(built.secrets.slice().sort()).toEqual(['ghp_other', TOKEN].sort());
            const env = built.transport._serverParams.env;
            expect(env.EXPLICIT_TOKEN).toBe(TOKEN);
            expect(env.GITHUB_TOKEN).toBe('ghp_other');
            expect(env[sentinel]).toBeUndefined();
            // default safe environment keys (e.g. PATH / SystemRoot) are present
            expect(Object.keys(env).length).toBeGreaterThan(0);
        } finally {
            delete process.env[sentinel];
        }
    });

    test('missing credential references fail before creating a transport', () => {
        const built = mcpTransport.createMcpTransport({
            transport: 'stdio', command: 'node', args: [],
            env: { TOKEN: REF('NOT_CONFIGURED') }
        }, { resolve: () => '' });
        expect(built.ok).toBe(false);
        expect(built.code).toBe('MCP_CREDENTIALS_UNAVAILABLE');
        expect(built.missing).toEqual(['NOT_CONFIGURED']);
    });

    test('guarded fetch follows same-origin redirects, refuses cross-origin, converts 303 to GET', async () => {
        const calls = [];
        const fakeFetch = async (url, init) => {
            calls.push({ url, method: init.method || 'GET', headers: init.headers, body: init.body, redirect: init.redirect });
            if (calls.length === 1) {
                return { status: 307, headers: { get: key => key.toLowerCase() === 'location' ? '/mcp2' : null } };
            }
            return { status: 200, headers: { get: () => null } };
        };
        const guarded = mcpTransport.createGuardedFetch(fakeFetch);
        const response = await guarded('https://example.com/mcp', { method: 'POST', headers: { Authorization: 'Bearer x' }, body: '{}' });
        expect(response.status).toBe(200);
        expect(calls).toHaveLength(2);
        expect(calls[0].redirect).toBe('manual');
        expect(calls[1].url).toBe('https://example.com/mcp2');
        expect(calls[1].method).toBe('POST');
        expect(calls[1].headers.Authorization).toBe('Bearer x');

        const crossCalls = [];
        const crossFetch = async (url, init) => {
            crossCalls.push(url);
            return { status: 302, headers: { get: key => key.toLowerCase() === 'location' ? 'https://evil.example/mcp' : null } };
        };
        const guardedCross = mcpTransport.createGuardedFetch(crossFetch);
        await expect(guardedCross('https://example.com/mcp', { method: 'POST', headers: { Authorization: 'Bearer x' } }))
            .rejects.toMatchObject({ code: 'MCP_SERVER_UNAVAILABLE' });
        expect(crossCalls).toEqual(['https://example.com/mcp']);

        const getCalls = [];
        const getFetch = async (url, init) => {
            getCalls.push({ method: init.method, body: init.body });
            if (getCalls.length === 1) return { status: 303, headers: { get: key => key.toLowerCase() === 'location' ? '/done' : null } };
            return { status: 200, headers: { get: () => null } };
        };
        await mcpTransport.createGuardedFetch(getFetch)('https://example.com/mcp', { method: 'POST', body: '{}' });
        expect(getCalls[1]).toEqual({ method: 'GET', body: undefined });
    });
});

describe('v2.3 M2 Streamable HTTP real loopback', () => {
    let server;
    beforeEach(async () => { server = await createMcpHttpServer(); });
    afterEach(async () => { try { await server.close(); } catch (_) {} await mcpClient.cleanupMcpClients(); });

    test('connect/listTools/callTool over Streamable HTTP with credential reference header', async () => {
        const servers = [{
            id: 'h1', name: 'HTTP MCP', serverName: 'http_ns', transport: 'streamable-http',
            url: server.url, headers: { Authorization: 'Bearer ' + REF('MCP_TOKEN') }, timeoutMs: 5000
        }];
        const result = await mcpClient.getMcpTools(servers, undefined, {
            credentialResolver: name => name === 'MCP_TOKEN' ? TOKEN : ''
        });
        expect(result.errors).toEqual([]);
        expect(result.tools.map(t => t.name).sort()).toEqual(['authEcho', 'boom', 'echo', 'slow']);
        expect(server.requests[0].headers.authorization).toBe('Bearer ' + TOKEN);
        expect(JSON.stringify(result.errors)).not.toContain(TOKEN);

        const bridge = await mcpBridge.createMcpBridge(servers, {
            credentialResolver: name => name === 'MCP_TOKEN' ? TOKEN : ''
        });
        try {
            expect(bridge.errors).toEqual([]);
            const names = bridge.definitions.map(d => d.name);
            expect(names).toContain('mcp__http_ns__echo');
            const echo = bridge.definitions.find(d => d.name === 'mcp__http_ns__echo');
            const echoOut = await echo.execute({ text: 'hi' }, {});
            expect(echoOut).toMatchObject({ ok: true, text: 'HTTP-ECHO:hi' });

            const boom = bridge.definitions.find(d => d.name === 'mcp__http_ns__boom');
            const boomOut = await boom.execute({}, {});
            expect(boomOut.ok).toBe(false);
            expect(boomOut.error.code).toBe('MCP_TOOL_ERROR');

            const authEcho = bridge.definitions.find(d => d.name === 'mcp__http_ns__authEcho');
            const authOut = await authEcho.execute({}, {});
            expect(authOut.ok).toBe(true);
            // resolved credential values are redacted from tool results
            expect(authOut.text).not.toContain(TOKEN);
            expect(authOut.text).toContain('[redacted]');
        } finally {
            await bridge.close();
        }
    });

    test('missing credential 鈫?MCP_CREDENTIALS_UNAVAILABLE without contacting the server', async () => {
        const result = await mcpClient.getMcpTools([{
            id: 'h2', name: 'HTTP MCP', serverName: 'http_ns2', transport: 'streamable-http',
            url: server.url, headers: { Authorization: 'Bearer ' + REF('NOT_SET') }
        }], undefined, { credentialResolver: () => '' });
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatchObject({ code: 'MCP_CREDENTIALS_UNAVAILABLE', missing: ['NOT_SET'] });
        expect(server.requests).toHaveLength(0);
        const probe = await mcpClient.probeMcpServer({
            id: 'h2', name: 'HTTP MCP', serverName: 'http_ns2', transport: 'streamable-http',
            url: server.url, headers: { Authorization: 'Bearer ' + REF('NOT_SET') }
        }, { credentialResolver: () => '' });
        expect(probe).toMatchObject({ ok: false, code: 'MCP_CREDENTIALS_UNAVAILABLE', missing: ['NOT_SET'] });
    });

    test('probeMcpServer works for remote URL and returns tool names only', async () => {
        const probe = await mcpClient.probeMcpServer({
            id: 'h3', name: 'HTTP MCP', serverName: 'http_ns3', transport: 'streamable-http', url: server.url
        }, { timeoutMs: 5000, closeTimeoutMs: 1000 });
        expect(probe.ok).toBe(true);
        expect(probe.toolCount).toBe(4);
        expect(probe.tools.map(t => t.name).sort()).toEqual(['authEcho', 'boom', 'echo', 'slow']);
        expect(Object.keys(probe.tools[0])).toEqual(['name']);
    });

    test('tool call timeout yields MCP_TIMEOUT status timeout; run continues', async () => {
        const servers = [{
            id: 'h4', name: 'HTTP MCP', serverName: 'http_ns4', transport: 'streamable-http',
            url: server.url, timeoutMs: 80
        }];
        const bridge = await mcpBridge.createMcpBridge(servers);
        try {
            const slow = bridge.definitions.find(d => d.name === 'mcp__http_ns4__slow');
            const out = await slow.execute({ ms: 800 }, {});
            expect(out).toMatchObject({ ok: false, status: 'timeout' });
            expect(out.error.code).toBe('MCP_TIMEOUT');
        } finally {
            await bridge.close();
        }
    });

    test('single-server failure is isolated: failing HTTP server does not disable the other', async () => {
        const result = await mcpClient.getMcpTools([
            { id: 'bad', name: 'Bad', serverName: 'bad_ns', transport: 'streamable-http', url: 'http://127.0.0.1:1/mcp', startupTimeoutMs: 500, closeTimeoutMs: 200 },
            { id: 'good', name: 'Good', serverName: 'good_ns', transport: 'streamable-http', url: server.url, startupTimeoutMs: 5000, timeoutMs: 5000 }
        ]);
        expect(result.errors).toHaveLength(1);
        expect(result.errors[0]).toMatchObject({ serverId: 'bad', serverName: 'bad_ns', code: 'MCP_SERVER_UNAVAILABLE' });
        expect(result.tools.some(t => t.serverId === 'good' && t.name === 'echo')).toBe(true);
        expect(typeof result.errors[0].error).toBe('string');
        expect(result.errors[0].error.length).toBeLessThanOrEqual(501);
    });

    test('HTTP 401 is classified as MCP_CREDENTIALS_UNAVAILABLE', async () => {
        const authServer = await createMcpHttpServer({ requireAuth: 'Bearer right' });
        try {
            const result = await mcpClient.getMcpTools([{
                id: 'auth', name: 'Auth', serverName: 'auth_ns', transport: 'streamable-http',
                url: authServer.url, headers: { Authorization: 'Bearer ' + REF('TOKEN') }
            }], undefined, { credentialResolver: () => 'wrong', startupTimeoutMs: 3000, listTimeoutMs: 3000 });
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0].code).toBe('MCP_CREDENTIALS_UNAVAILABLE');
        } finally {
            await authServer.close();
        }
    });
});

describe('v2.3 M2 cross-origin redirect safety (real HTTP)', () => {
    test('cross-origin redirect is refused and Authorization never reaches the other origin', async () => {
        const targetHits = [];
        const target = await httpServer((req, res) => {
            targetHits.push(req.headers.authorization || '');
            res.statusCode = 200;
            res.setHeader('content-type', 'application/json');
            res.end('{}');
        });
        const targetUrl = `http://127.0.0.1:${target.address().port}/mcp`;
        const redirector = await httpServer((req, res) => {
            res.statusCode = 302;
            res.setHeader('location', targetUrl);
            res.end();
        });
        try {
            const result = await mcpClient.getMcpTools([{
                id: 'redir', name: 'Redir', serverName: 'redir_ns', transport: 'streamable-http',
                url: `http://127.0.0.1:${redirector.address().port}/mcp`,
                headers: { Authorization: 'Bearer ' + REF('TOKEN') }
            }], undefined, { credentialResolver: () => TOKEN, startupTimeoutMs: 3000, listTimeoutMs: 3000 });
            expect(result.errors).toHaveLength(1);
            expect(result.errors[0].code).toBe('MCP_SERVER_UNAVAILABLE');
            expect(result.errors[0].error).toContain('跨源重定向');
            expect(targetHits).toHaveLength(0);
        } finally {
            await new Promise(resolve => { redirector.closeAllConnections?.(); redirector.close(resolve); });
            await new Promise(resolve => { target.closeAllConnections?.(); target.close(resolve); });
        }
    });

    test('probe timeout on a hanging HTTP endpoint returns MCP_TIMEOUT within budget', async () => {
        const hanging = await httpServer(() => { /* never respond */ });
        try {
            const started = Date.now();
            const probe = await mcpClient.probeMcpServer({
                id: 'hang', name: 'Hang', serverName: 'hang_ns', transport: 'streamable-http',
                url: `http://127.0.0.1:${hanging.address().port}/mcp`
            }, { timeoutMs: 200, closeTimeoutMs: 100 });
            expect(probe).toMatchObject({ ok: false, code: 'MCP_TIMEOUT' });
            expect(Date.now() - started).toBeLessThan(3000);
        } finally {
            await new Promise(resolve => { hanging.closeAllConnections?.(); hanging.close(resolve); });
        }
    });
});

