// v2.3 M2: MCP schema v2 鈥?fields, transport/URL validation, credential
// reference enforcement, legacy args compatibility, serverName stability and
// the public view (reference names + hasValue, never plaintext).
'use strict';

const schema = require('../../src/js/main/mcp/schema');

const REF = name => '${credential:' + name + '}';
const SAMPLE_PASSWORD = 'pw' + '123';

describe('v2.3 M2 MCP schema v2: read-side normalisation', () => {
    test('legacy {args:"-y, pkg"} is split read-only; defaults fill transport/timeouts/toolLoading', () => {
        const list = schema.normalizeMcpServers([
            { id: 'a', name: 'My Server', command: 'node', args: '-y, pkg' },
            { id: 'b', name: 'My Server', command: 'node', args: ['x.js'] }
        ]);
        expect(list[0].args).toEqual(['-y', 'pkg']);
        expect(list[0].serverName).toBe('My_Server');
        expect(list[1].serverName).toBe('My_Server_2');
        expect(list[0]).toMatchObject({
            transport: 'stdio',
            enabled: true,
            url: '',
            env: {},
            headers: {},
            timeoutMs: 60000,
            startupTimeoutMs: 30000,
            closeTimeoutMs: 5000,
            toolLoading: 'eager'
        });
        expect(list[0].transport).toBe('stdio');
    });

    test('v2 fields are normalised on read; out-of-range timeouts clamp; unknown transport falls back to stdio', () => {
        const list = schema.normalizeMcpServers([{
            id: 'r1', name: 'Remote', serverName: 'remote', transport: 'streamable-http',
            url: ' https://mcp.example.com/mcp ', headers: { Authorization: 'Bearer ' + REF('TOKEN') },
            timeoutMs: 999999, startupTimeoutMs: 10, closeTimeoutMs: 'bad'
        }, {
            id: 'r2', name: 'Future', serverName: 'future', transport: 'websocket', command: 'node', args: []
        }]);
        expect(list[0]).toMatchObject({
            transport: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            headers: { Authorization: 'Bearer ' + REF('TOKEN') },
            timeoutMs: 300000,
            startupTimeoutMs: 50,
            closeTimeoutMs: 5000
        });
        expect(list[1].transport).toBe('stdio');
    });

    test('legacy plaintext env/headers are dropped on read (never copied to public view or child env)', () => {
        const list = schema.normalizeMcpServers([{
            id: 'old', name: 'Old', serverName: 'old', command: 'node', args: [],
            env: { TOKEN: 'legacy-plain' }, headers: { Authorization: 'Bearer secret-header' }
        }]);
        expect(list[0].env).toEqual({});
        expect(list[0].headers).toEqual({});
        const pub = schema.toPublicMcpServer(list[0]);
        expect(pub).not.toHaveProperty('env');
        expect(pub).not.toHaveProperty('headers');
        expect(pub).not.toHaveProperty('envRefs');
        expect(pub).not.toHaveProperty('headerRefs');
        expect(JSON.stringify(pub)).not.toContain('secret-token');
        expect(JSON.stringify(pub)).not.toContain('secret-header');
    });
});

describe('v2.3 M2 MCP schema v2: save validation', () => {
    test('streamable-http requires a valid http/https URL without embedded credentials', () => {
        const base = { name: 'Remote', transport: 'streamable-http', serverName: 'remote_ns' };
        expect(schema.validateMcpServerInput({ ...base }).code).toBe('invalid_url');
        expect(schema.validateMcpServerInput({ ...base, url: 'ftp://example.com/mcp' }).code).toBe('invalid_url');
        expect(schema.validateMcpServerInput({ ...base, url: 'file:///c:/x' }).code).toBe('invalid_url');
        expect(schema.validateMcpServerInput({ ...base, url: 'https://user:' + SAMPLE_PASSWORD + '@example.com/mcp' }).code).toBe('invalid_url');
        expect(schema.validateMcpServerInput({ ...base, url: 'javascript:alert(1)' }).code).toBe('invalid_url');
        expect(schema.validateMcpServerInput({ ...base, url: 'https://example.com/mcp\nX' }).code).toBe('invalid_url');
        const ok = schema.validateMcpServerInput({ ...base, url: 'https://mcp.example.com/mcp' });
        expect(ok.ok).toBe(true);
        expect(ok.server).toMatchObject({
            transport: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            command: '',
            args: [],
            cwd: '',
            env: {},
            timeoutMs: 60000,
            startupTimeoutMs: 30000,
            closeTimeoutMs: 5000,
            toolLoading: 'eager',
            enabled: true
        });
    });

    test('stdio still requires command; unknown transport / non-eager toolLoading are rejected', () => {
        expect(schema.validateMcpServerInput({ name: 'A', transport: 'stdio', command: '  ', args: [] }).code).toBe('invalid_command');
        expect(schema.validateMcpServerInput({ name: 'A', transport: 'sse', command: 'node', args: [] }).code).toBe('invalid_transport');
        expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: [], toolLoading: 'on-demand' }).code).toBe('invalid_tool_loading');
        expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: [], timeoutMs: 0 }).code).toBe('invalid_timeout');
        expect(schema.validateMcpServerInput({ name: 'A', command: 'node', args: [], startupTimeoutMs: 'abc' }).code).toBe('invalid_timeout');
        const clamped = schema.validateMcpServerInput({ name: 'A', command: 'node', args: [], timeoutMs: 999999, closeTimeoutMs: 999999 });
        expect(clamped.ok).toBe(true);
        expect(clamped.server.timeoutMs).toBe(300000);
        expect(clamped.server.closeTimeoutMs).toBe(60000);
    });

    test('env/headers only accept ${credential:NAME} references (plaintext is rejected)', () => {
        const stdio = { name: 'A', command: 'node', args: [] };
        const ok = schema.validateMcpServerInput({ ...stdio, env: { GITHUB_TOKEN: REF('GITHUB_TOKEN') } });
        expect(ok.ok).toBe(true);
        expect(ok.server.env).toEqual({ GITHUB_TOKEN: REF('GITHUB_TOKEN') });
        expect(schema.validateMcpServerInput({ ...stdio, env: { GITHUB_TOKEN: 'ghp_plaintext' } }).code).toBe('invalid_env');
        expect(schema.validateMcpServerInput({ ...stdio, env: { 'BAD-KEY': REF('X') } }).code).toBe('invalid_env');
        expect(schema.validateMcpServerInput({ ...stdio, env: { A: REF('X') + '\nB' } }).code).toBe('invalid_env');
        expect(schema.validateMcpServerInput({ ...stdio, env: [] }).code).toBe('invalid_env');

        const http = { name: 'H', transport: 'streamable-http', url: 'https://example.com/mcp' };
        const okHttp = schema.validateMcpServerInput({ ...http, headers: { Authorization: 'Bearer ' + REF('MCP_TOKEN') } });
        expect(okHttp.ok).toBe(true);
        expect(okHttp.server.headers).toEqual({ Authorization: 'Bearer ' + REF('MCP_TOKEN') });
        expect(schema.validateMcpServerInput({ ...http, headers: { Authorization: 'Bearer plain-token' } }).code).toBe('invalid_headers');
        expect(schema.validateMcpServerInput({ ...http, headers: { 'Bad Header': REF('X') } }).code).toBe('invalid_headers');
    });

    test('switching transport clears the other transport secret map', () => {
        const existing = {
            id: 'e1', name: 'E', serverName: 'e', transport: 'stdio', command: 'node', args: [],
            cwd: '', url: '', env: { GITHUB_TOKEN: REF('GITHUB_TOKEN') }, headers: {},
            timeoutMs: 60000, startupTimeoutMs: 30000, closeTimeoutMs: 5000, toolLoading: 'eager', enabled: true
        };
        const switched = schema.validateMcpServerInput({
            id: 'e1', transport: 'streamable-http', url: 'https://example.com/mcp',
            headers: { Authorization: 'Bearer ' + REF('TOKEN') }
        }, existing, [existing]);
        expect(switched.ok).toBe(true);
        expect(switched.server).toMatchObject({
            transport: 'streamable-http',
            url: 'https://example.com/mcp',
            command: '', args: [], cwd: '', env: {},
            headers: { Authorization: 'Bearer ' + REF('TOKEN') }
        });
    });

    test('serverName is stable on edit (AC-14): display-name edits never change the namespace', () => {
        const existing = {
            id: 'x', name: 'Old Name', serverName: 'stable_ns', transport: 'stdio', command: 'node', args: [],
            cwd: '', url: '', env: {}, headers: {}, enabled: true
        };
        const edited = schema.validateMcpServerInput({ id: 'x', name: 'New Name', serverName: 'changed_ns', command: 'node2' }, existing, [existing]);
        expect(edited.ok).toBe(true);
        expect(edited.server.name).toBe('New Name');
        expect(edited.server.serverName).toBe('stable_ns');
        expect(edited.server.command).toBe('node2');
        const list = [{ id: 'y', name: 'Y', serverName: 'taken', command: 'node', args: [], enabled: true }];
        expect(schema.validateMcpServerInput({ name: 'Z', command: 'node', args: [], serverName: 'taken' }, null, list).code).toBe('server_name_taken');
    });
});

describe('v2.3 M2 MCP schema v2: public view', () => {
    test('exposes reference templates and hasValue, never secret values', () => {
        const server = {
            id: 'r1', name: 'Remote', serverName: 'remote', transport: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            headers: { Authorization: 'Bearer ' + REF('MCP_TOKEN'), 'X-Extra': REF('EXTRA') },
            timeoutMs: 45000, startupTimeoutMs: 15000, closeTimeoutMs: 3000, enabled: true
        };
        const pub = schema.toPublicMcpServer(server, { hasCredential: name => name === 'MCP_TOKEN' });
        expect(pub).toMatchObject({
            transport: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            timeoutMs: 45000,
            startupTimeoutMs: 15000,
            closeTimeoutMs: 3000,
            toolLoading: 'eager',
            headerRefs: { Authorization: 'Bearer ' + REF('MCP_TOKEN'), 'X-Extra': REF('EXTRA') },
            credentialRefs: [
                { name: 'MCP_TOKEN', hasValue: true },
                { name: 'EXTRA', hasValue: false }
            ]
        });
        expect(pub).not.toHaveProperty('env');
        expect(pub).not.toHaveProperty('headers');
        expect(JSON.stringify(pub)).not.toContain('Bearer secret');
    });

    test('publicMcpServerList includes env/header references for saved stdio servers', () => {
        const list = schema.publicMcpServerList([{
            id: 's1', name: 'S', serverName: 's', command: 'node', args: ['x.js'],
            env: { GITHUB_TOKEN: REF('GITHUB_TOKEN') }
        }], { hasCredential: () => false });
        expect(list[0].envRefs).toEqual({ GITHUB_TOKEN: REF('GITHUB_TOKEN') });
        expect(list[0].credentialRefs).toEqual([{ name: 'GITHUB_TOKEN', hasValue: false }]);
        expect(list[0]).not.toHaveProperty('env');
    });
});
