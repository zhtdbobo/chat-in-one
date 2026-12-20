// v2.3 P1: cross-run MCP connection pool — reuse, reconnect/backoff, idle reap,
// config-change/delete/disable close, exit close, tools/list_changed refresh.
'use strict';

const mockState = { settings: { mcpServers: [] }, chats: [] };
const createdClients = [];
const transportOptions = [];

jest.mock('electron', () => ({ app: { getPath: jest.fn(() => require('node:os').tmpdir()) } }));
jest.mock('../../src/js/main/store', () => ({
    getStore: jest.fn(() => ({
        get: key => key === 'settings' ? mockState.settings : (key === 'chats' ? mockState.chats : undefined),
        set: (key, value) => { if (key === 'settings') mockState.settings = value; if (key === 'chats') mockState.chats = value; }
    }))
}));
jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
    getDefaultEnvironment: () => ({ PATH: process.env.PATH || '' }),
    StdioClientTransport: class {
        constructor(options) { this.options = options; transportOptions.push(options); }
        async close() { this.closed = true; }
    }
}));
jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
    Client: class {
        constructor(info, options) {
            this.info = info;
            this.options = options || {};
            this.notificationHandlers = new Map();
            this.transport = null;
            this.connectCount = 0;
            this.failConnect = false;
            this.listToolsCalls = 0;
            this.tools = [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } }];
            this.callToolResult = { content: [{ type: 'text', text: 'OK' }] };
            createdClients.push(this);
        }
        async connect(transport) {
            this.connectCount += 1;
            if (this.failConnect) throw new Error('connect failed');
            this.transport = transport;
        }
        async close() { this.closedByClient = true; }
        setNotificationHandler(schema, handler) { this.notificationHandlers.set(schema, handler); }
        async listTools() {
            this.listToolsCalls += 1;
            return { tools: this.tools };
        }
        async callTool(params, resultSchema, options) { return this.callToolResult; }
        // Test helpers
        simulateClose() {
            this.transport = null;
            if (this.options.onclose) this.options.onclose();
        }
        emitToolsChanged() {
            for (const handler of this.notificationHandlers.values()) handler({ method: 'notifications/tools/list_changed' });
        }
    }
}));

const mcpPool = require('../../src/js/main/mcp/pool');
const mcpClient = require('../../src/js/main/mcpClient');
const manager = require('../../src/js/main/mcp/manager');

const SERVER = { id: 'alpha', name: 'Alpha', serverName: 'alpha', command: 'node', args: ['srv.js'], enabled: true };

function lastEntry(id = 'alpha') { return mcpPool._entries.get(id); }

async function waitFor(predicate, timeout = 4000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (await predicate()) return true;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    return false;
}

beforeEach(async () => {
    mockState.settings = { mcpServers: [SERVER] };
    mockState.chats = [];
    createdClients.length = 0;
    transportOptions.length = 0;
    delete process.env.CHAT_IN_ONE_MCP_IDLE_TTL_MS;
    delete process.env.CHAT_IN_ONE_MCP_RECONNECT_BASE_MS;
    delete process.env.CHAT_IN_ONE_MCP_RECONNECT_MAX_MS;
    delete process.env.CHAT_IN_ONE_MCP_STABLE_RESET_MS;
    await mcpPool.closeAll();
    mcpPool._entries.clear();
});

afterEach(async () => { try { await mcpPool.closeAll(); } catch (_) {} });

describe('cross-run reuse', () => {
    test('second run reuses the same connection (connect once, listTools once)', async () => {
        const first = await mcpClient.getMcpTools([SERVER]);
        expect(first.errors).toEqual([]);
        expect(first.tools.map(t => t.name)).toEqual(['echo']);
        expect(createdClients).toHaveLength(1);
        expect(createdClients[0].connectCount).toBe(1);
        expect(createdClients[0].listToolsCalls).toBe(1);

        const second = await mcpClient.getMcpTools([SERVER]);
        expect(second.errors).toEqual([]);
        expect(second.tools.map(t => t.name)).toEqual(['echo']);
        expect(createdClients).toHaveLength(1);
        expect(createdClients[0].connectCount).toBe(1);
        expect(createdClients[0].listToolsCalls).toBe(1);
        expect(mcpPool._entries.size).toBe(1);
        expect(first.session.pooled).toBe(true);
    });

    test('pooled session resolves the live client per call (survives reconnect)', async () => {
        const first = await mcpClient.getMcpTools([SERVER]);
        const defs = require('../../src/js/main/agent/tools/mcpBridge').buildMcpToolDefinitions(first.tools, {
            servers: [SERVER], session: first.session
        });
        const result = await defs[0].execute({}, { signal: undefined });
        expect(result.ok).toBe(true);
        expect(result.text).toBe('OK');
    });

    test('config change (args) replaces the connection; unchanged config reuses', async () => {
        await mcpClient.getMcpTools([SERVER]);
        await mcpClient.getMcpTools([{ ...SERVER }]);
        expect(createdClients).toHaveLength(1);
        const changed = await mcpClient.getMcpTools([{ ...SERVER, args: ['other.js'] }]);
        expect(changed.errors).toEqual([]);
        expect(createdClients).toHaveLength(2);
        expect(createdClients[0].closedByClient).toBe(true);
    });

    test('different server ids never share a connection', async () => {
        const result = await mcpClient.getMcpTools([
            SERVER,
            { id: 'beta', name: 'Beta', serverName: 'beta', command: 'node', args: ['b.js'], enabled: true }
        ]);
        expect(result.tools.map(t => t.serverId)).toEqual(['alpha', 'beta']);
        expect(createdClients).toHaveLength(2);
    });

    test('close() of a pooled bridge only releases the subscription (connection stays)', async () => {
        const bridge = await require('../../src/js/main/agent/tools/mcpBridge').createMcpBridge([SERVER]);
        await bridge.close();
        expect(createdClients[0].closedByClient).toBeUndefined();
        expect(mcpPool._entries.size).toBe(1);
    });
});

describe('reconnect with bounded backoff', () => {
    test('a closed connection reconnects and restores the tool list', async () => {
        process.env.CHAT_IN_ONE_MCP_RECONNECT_BASE_MS = '20';
        process.env.CHAT_IN_ONE_MCP_RECONNECT_MAX_MS = '50';
        await mcpClient.getMcpTools([SERVER]);
        const firstClient = createdClients[0];
        firstClient.simulateClose();
        expect(lastEntry().state).toBe('reconnecting');
        expect(await waitFor(() => lastEntry().state === 'connected' && createdClients.length === 2)).toBe(true);
        const second = await mcpClient.getMcpTools([SERVER]);
        expect(second.tools.map(t => t.name)).toEqual(['echo']);
        expect(createdClients).toHaveLength(2);
    });

    test('connect failure during reconnect is retried and exhausts the budget (tools unregistered)', async () => {
        process.env.CHAT_IN_ONE_MCP_RECONNECT_BASE_MS = '10';
        process.env.CHAT_IN_ONE_MCP_RECONNECT_MAX_MS = '20';
        await mcpClient.getMcpTools([SERVER]);
        const poolEntry = lastEntry();
        const origTools = poolEntry.tools.slice();
        expect(origTools.length).toBe(1);
        // Every client created from now on fails to connect.
        const proto = Object.getPrototypeOf(createdClients[0]);
        const origConnect = proto.connect;
        proto.connect = async function () { this.failConnect = true; return origConnect.call(this); };
        try {
            createdClients[0].simulateClose();
            expect(await waitFor(() => lastEntry().state === 'exhausted', 6000)).toBe(true);
            expect(lastEntry().tools).toEqual([]);
            expect(lastEntry().reconnectAttempt).toBeGreaterThanOrEqual(11);
            const result = await mcpClient.getMcpTools([SERVER]);
            expect(result.errors.some(e => /重连次数已用尽/.test(e.error))).toBe(true);
        } finally {
            proto.connect = origConnect;
        }
    });
});

describe('idle reap and lifecycle close', () => {
    test('idle TTL closes the connection after inactivity', async () => {
        process.env.CHAT_IN_ONE_MCP_IDLE_TTL_MS = '40';
        await mcpClient.getMcpTools([SERVER]);
        expect(mcpPool._entries.size).toBe(1);
        expect(await waitFor(() => mcpPool._entries.size === 0, 2000)).toBe(true);
        expect(createdClients[0].closedByClient).toBe(true);
    });

    test('deleteMcpServer closes the pooled connection', async () => {
        await mcpClient.getMcpTools([SERVER]);
        expect(mcpPool._entries.size).toBe(1);
        manager.deleteMcpServer('alpha');
        expect(await waitFor(() => mcpPool._entries.size === 0, 1000)).toBe(true);
    });

    test('disable closes the pooled connection; enabling reconnects lazily', async () => {
        await mcpClient.getMcpTools([SERVER]);
        manager.setMcpServerEnabled('alpha', false, { confirmed: true });
        expect(await waitFor(() => mcpPool._entries.size === 0, 1000)).toBe(true);
        manager.setMcpServerEnabled('alpha', true, { confirmed: true });
        await mcpClient.getMcpTools([SERVER]);
        expect(createdClients).toHaveLength(2);
        expect(mcpPool._entries.size).toBe(1);
    });

    test('saveMcpServer closes the pooled connection for the edited server', async () => {
        await mcpClient.getMcpTools([SERVER]);
        manager.saveMcpServer({ ...SERVER, name: 'Alpha2' });
        expect(await waitFor(() => mcpPool._entries.size === 0, 1000)).toBe(true);
    });

    test('cleanupMcpClients (app exit) closes every pooled connection', async () => {
        await mcpClient.getMcpTools([SERVER, { id: 'beta', name: 'Beta', serverName: 'beta', command: 'node', args: ['b.js'], enabled: true }]);
        expect(mcpPool._entries.size).toBe(2);
        await mcpClient.cleanupMcpClients();
        expect(mcpPool._entries.size).toBe(0);
        expect(createdClients.every(c => c.closedByClient)).toBe(true);
    });
});

describe('tools/list_changed refresh', () => {
    test('notification re-lists tools, replaces the generation atomically and notifies subscribers', async () => {
        process.env.CHAT_IN_ONE_MCP_IDLE_TTL_MS = '0';
        const changes = [];
        const first = await mcpClient.getMcpTools([SERVER], undefined, { onToolsChanged: change => changes.push(change) });
        expect(first.tools.map(t => t.name)).toEqual(['echo']);
        const client = createdClients[0];
        client.tools = [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: {} } },
            { name: 'extra', description: 'Extra', inputSchema: { type: 'object', properties: {} } }];
        client.emitToolsChanged();
        expect(await waitFor(() => changes.length === 1, 2000)).toBe(true);
        expect(changes[0].serverId).toBe('alpha');
        expect(changes[0].reason).toBe('list_changed');
        expect(lastEntry().tools.map(t => t.name)).toEqual(['echo', 'extra']);
        expect(lastEntry().generation).toBe(2);
        const second = await mcpClient.getMcpTools([SERVER]);
        expect(second.tools.map(t => t.name)).toEqual(['echo', 'extra']);
    });

    test('refresh failure keeps the old generation (no tool loss)', async () => {
        process.env.CHAT_IN_ONE_MCP_IDLE_TTL_MS = '0';
        const changes = [];
        await mcpClient.getMcpTools([SERVER], undefined, { onToolsChanged: change => changes.push(change) });
        const client = createdClients[0];
        const before = lastEntry().tools.slice();
        client.tools = null; // listTools returns no tools -> normalize keeps [] but no crash
        const originalListTools = client.listTools.bind(client);
        client.listTools = async () => { throw new Error('list failed'); };
        client.emitToolsChanged();
        await new Promise(resolve => setTimeout(resolve, 150));
        expect(lastEntry().tools).toEqual(before);
        expect(changes).toHaveLength(0);
        expect(lastEntry().generation).toBe(1);
        client.listTools = originalListTools;
    });

    test('bridge close releases the subscription; later changes do not reach it', async () => {
        process.env.CHAT_IN_ONE_MCP_IDLE_TTL_MS = '0';
        const changes = [];
        const bridge = await require('../../src/js/main/agent/tools/mcpBridge').createMcpBridge([SERVER], {
            onToolsChanged: change => changes.push(change)
        });
        await bridge.close();
        createdClients[0].tools = [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }];
        createdClients[0].emitToolsChanged();
        await new Promise(resolve => setTimeout(resolve, 150));
        expect(changes).toHaveLength(0);
    });
});
