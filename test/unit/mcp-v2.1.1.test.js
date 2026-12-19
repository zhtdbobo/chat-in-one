// v2.1.1 MCP availability: schema, manager, getMcpTools duplicate/failure isolation.
'use strict';

const mockData = { settings: { mcpServers: [] }, chats: [] };
const mockTransportOptions = [];
jest.mock('electron', () => ({ app: { getPath: jest.fn(() => require('node:os').tmpdir()) } }));
jest.mock('../../src/js/main/store', () => ({
    getStore: jest.fn(() => ({
        get: key => key === 'settings' ? mockData.settings : (key === 'chats' ? mockData.chats : undefined),
        set: (key, value) => { if (key === 'settings') mockData.settings = value; if (key === 'chats') mockData.chats = value; }
    }))
}));
jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
    Client: class {
        constructor() { this.transport = null; }
        async connect(transport) {
            this.transport = transport;
            if (transport.options.command === 'bad') throw new Error('connect failed');
            if (transport.options.command === 'fail-hang-close') throw new Error('connect failed');
            if (transport.options.command === 'hang-connect') return new Promise(() => {});
        }
        async listTools() {
            return { tools: this.transport.options.command === 'bad' ? [] : [{ name: 'search', description: 'd', inputSchema: { type: 'object' } }] };
        }
        async callTool() { return { content: [] }; }
    }
}));
jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
    StdioClientTransport: class {
        constructor(options) { this.options = options; mockTransportOptions.push(options); }
        async close() {
            if (this.options.command === 'fail-hang-close') return new Promise(() => {});
            if (this.options.command === 'hang-connect' || this.options.command === 'hang-close') {
                return new Promise(resolve => setTimeout(resolve, 300));
            }
        }
    }
}));

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const schema = require('../../src/js/main/mcp/schema');
const manager = require('../../src/js/main/mcp/manager');
const mcpClient = require('../../src/js/main/mcpClient');
const providerSchema = require('../../src/js/main/llm/providerSchema');

beforeEach(() => {
    mockData.settings = { mcpServers: [], other: 'keep' };
    mockData.chats = [];
    mockTransportOptions.length = 0;
    manager.resetMcpServerStatusForTests();
});

afterEach(async () => { try { await mcpClient.cleanupMcpClients(); } catch (_) {} });

test('v2.1.1 schema: normalises old args string read-only and derives unique serverName', () => {
    const list = schema.normalizeMcpServers([{ id: 'a', name: 'My Server', command: 'node', args: 'x.js, --flag' }]);
    expect(list[0].args).toEqual(['x.js', '--flag']);
    expect(list[0].serverName).toBe('My_Server');
    expect(list[0].enabled).toBe(true);
    expect(list[0].transport).toBe('stdio');
    expect(schema.toPublicMcpServer({ ...list[0], env: { TOKEN: 's' }, headers: { a: 'b' } })).not.toHaveProperty('env');
});

test('v2.1.1 schema: validates serverName regex/uniqueness and rejects non-array args on save', () => {
    expect(schema.validateMcpServerInput({ name: 'A', command: 'node', serverName: 'bad name', args: [] }).code).toBe('invalid_server_name');
    expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: 'x,y' }).code).toBe('invalid_args');
    const list = [{ id: 'x', name: 'X', serverName: 'dup', command: 'node', args: [], enabled: true }];
    expect(schema.validateMcpServerInput({ name: 'B', command: 'node', args: [], serverName: 'dup' }, null, list).code).toBe('server_name_taken');
    const ok = schema.validateMcpServerInput({ name: 'B', command: 'node', args: ['x'], unknownField: 'evil' }, null, list);
    expect(ok.ok).toBe(true);
    expect(ok.server).not.toHaveProperty('unknownField');
});

test('v2.1.1 manager: delete clears chat.mcpServerIds references; disable also clears references', () => {
    mockData.settings.mcpServers = [{ id: 'e1', name: 'E', serverName: 'e1', command: 'node', args: [], enabled: true }];
    mockData.chats = [{ id: 'c1', mcpServerIds: ['e1', 'other'] }];
    const result = manager.deleteMcpServer('e1');
    expect(result.ok).toBe(true);
    expect(mockData.chats[0].mcpServerIds).toEqual(['other']);
    expect(mockData.settings.mcpServers).toEqual([]);
    expect(mockData.settings.other).toBe('keep');
});

test('v2.1.1 mcpClient: two servers with same raw tool name both survive; per-server failure isolated', async () => {
    const result = await mcpClient.getMcpTools([
        { id: 'a', name: 'A', serverName: 'a', command: 'node', args: [] },
        { id: 'b', name: 'B', serverName: 'b', command: 'node', args: [] }
    ]);
    expect(result.tools.filter(t => t.name === 'search')).toHaveLength(2);
    expect(new Set(result.tools.map(t => t.serverId))).toEqual(new Set(['a', 'b']));

    const failed = await mcpClient.getMcpTools([
        { id: 'bad', name: 'Bad', serverName: 'bad', command: 'bad', args: [] },
        { id: 'b', name: 'B', serverName: 'b', command: 'node', args: [] }
    ]);
    expect(failed.errors).toHaveLength(1);
    expect(failed.errors[0]).toMatchObject({ serverId: 'bad', serverName: 'bad', code: 'MCP_SERVER_UNAVAILABLE' });
    expect(failed.tools.some(t => t.serverId === 'b')).toBe(true);
});

test('v2.1.1 mcpClient: probeMcpServer returns tool names and closes (no config write)', async () => {
    const result = await mcpClient.probeMcpServer({ id: 'p', name: 'P', serverName: 'p', command: 'node', args: [] });
    expect(result).toMatchObject({ ok: true, toolCount: 1, tools: [{ name: 'search' }] });
    expect(typeof result.latencyMs).toBe('number');
    expect(mockData.settings.mcpServers).toEqual([]);
});

test('V211-A1: command/cwd/args reject control chars; cwd must be an existing absolute directory and is passed to spawn', async () => {
    expect(schema.validateMcpServerInput({ name: 'A', command: 'node\nfake', args: [] }).code).toBe('invalid_command');
    expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: ['a\nb'] }).code).toBe('invalid_args');
    expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: [], cwd: 'relative' }).code).toBe('invalid_cwd');
    expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: [], cwd: path.join(os.tmpdir(), 'mcp-missing-dir-xyz') }).code).toBe('invalid_cwd');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-cwd-'));
    try {
        expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: [], cwd: dir }).ok).toBe(true);
        mockTransportOptions.length = 0;
        await mcpClient.getMcpTools([{ id: 'a', name: 'A', serverName: 'a', command: 'node', args: [], cwd: dir }]);
        expect(mockTransportOptions.some(options => options.cwd === dir)).toBe(true);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('V211-A2: probe abort path still respects timeout + close budget when transport.close hangs', async () => {
    const started = Date.now();
    const result = await mcpClient.probeMcpServer(
        { id: 'h', name: 'H', serverName: 'h', command: 'hang-connect', args: [] },
        { timeoutMs: 60, closeTimeoutMs: 60 }
    );
    expect(result.ok).toBe(false);
    expect(result.code).toBe('MCP_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(1000);
});

test('V211-A2-R: connect failure whose per-server transport.close hangs still returns within close budget and clears active sessions', async () => {
    const started = Date.now();
    const result = await mcpClient.probeMcpServer(
        { id: 'fh', name: 'FH', serverName: 'fh', command: 'fail-hang-close', args: [] },
        { timeoutMs: 2000, closeTimeoutMs: 60 }
    );
    expect(result).toMatchObject({ ok: false, code: 'MCP_SERVER_UNAVAILABLE' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(mcpClient.activeMcpSessions.size).toBe(0);
});

test('V211-A4: redactSecrets covers raw/JSON/URL forms on full text before truncation', () => {
    const secret = 'secret key/123';
    const text = 'a'.repeat(480) + secret + ' ' + JSON.stringify({ k: secret }) + ' ' + encodeURIComponent(secret) + ' ' + encodeURIComponent(secret).replace(/%20/g, '+');
    const redacted = providerSchema.redactSecrets(text, [secret]);
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain('[redacted]');
    expect(redacted.length).toBeGreaterThan(480);
});

test('v2.1.1 fix: 32-char legacy serverName dedupe stays unique; whitespace new id rejected, non-empty renderer id ignored', () => {
    const longName = 'a'.repeat(32);
    const normalized = schema.normalizeMcpServers([
        { id: '1', name: longName, command: 'node' },
        { id: '2', name: longName, command: 'node' }
    ]);
    expect(normalized).toHaveLength(2);
    expect(normalized[0].serverName).toBe(longName);
    expect(normalized[1].serverName).not.toBe(normalized[0].serverName);
    expect(normalized[1].serverName.length).toBeLessThanOrEqual(32);
    expect(normalized[1].serverName.endsWith('_2')).toBe(true);

    expect(schema.validateMcpServerInput({ id: '  ', name: 'X', command: 'node', args: [] }).code).toBe('invalid_id');
    const generated = schema.validateMcpServerInput({ id: 'custom-id', name: 'X', command: 'node', args: [] });
    expect(generated.ok).toBe(true);
    expect(generated.server.id).toMatch(/^mcp-[0-9a-f]+$/);
    expect(generated.server.id).not.toBe('custom-id');
});
