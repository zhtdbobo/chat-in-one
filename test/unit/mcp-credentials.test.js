// v2.3 M2: MCP credentials — safeStorage encryption, write-only store,
// `${credential:NAME}` expansion, missing-credential status and redaction.
'use strict';

const mockData = { mcpCredentials: {} };
const encryptionAvailable = { value: true };

jest.mock('electron', () => ({
    app: { getPath: jest.fn(() => require('node:os').tmpdir()) },
    safeStorage: {
        isEncryptionAvailable: jest.fn(() => encryptionAvailable.value),
        encryptString: jest.fn(value => Buffer.from('enc:' + String(value), 'utf8')),
        decryptString: jest.fn(buffer => buffer.toString('utf8').replace(/^enc:/, ''))
    }
}));
jest.mock('../../src/js/main/store', () => ({
    getStore: jest.fn(() => ({
        get: key => key === 'mcpCredentials' ? mockData.mcpCredentials : undefined,
        set: (key, value) => { if (key === 'mcpCredentials') mockData.mcpCredentials = value; }
    })),
    protectApiKey: jest.fn(value => {
        if (!encryptionAvailable.value) return String(value);
        return 'safe:v1:' + Buffer.from('enc:' + String(value), 'utf8').toString('base64');
    }),
    unprotectApiKey: jest.fn(value => {
        const text = String(value || '');
        if (!text.startsWith('safe:v1:')) return text;
        if (!encryptionAvailable.value) return '';
        try {
            const decoded = Buffer.from(text.slice('safe:v1:'.length), 'base64').toString('utf8');
            return decoded.startsWith('enc:') ? decoded.slice(4) : '';
        } catch (_) { return ''; }
    })
}));

const credentials = require('../../src/js/main/mcp/credentials');
const TOKEN_VALUE = 'ghp' + '_123456';
const URL_TOKEN_VALUE = 'tok' + '/with space';

beforeEach(() => {
    mockData.mcpCredentials = {};
    encryptionAvailable.value = true;
});

test('saveCredential encrypts with safeStorage prefix; resolveCredential decrypts in main only', () => {
    const saved = credentials.saveCredential('GITHUB_TOKEN', 'ghp_super_secret_value');
    expect(saved).toEqual({ ok: true, names: ['GITHUB_TOKEN'] });
    expect(mockData.mcpCredentials.GITHUB_TOKEN).toMatch(/^safe:v1:/);
    expect(mockData.mcpCredentials.GITHUB_TOKEN).not.toContain('ghp_super_secret_value');
    expect(credentials.hasCredential('GITHUB_TOKEN')).toBe(true);
    expect(credentials.resolveCredential('GITHUB_TOKEN')).toBe('ghp_super_secret_value');
    expect(credentials.listCredentialNames()).toEqual(['GITHUB_TOKEN']);
    expect(credentials.configuredNameSet().has('GITHUB_TOKEN')).toBe(true);
});

test('saveCredentials validates names and values; clearCredential removes and reports', () => {
    expect(credentials.saveCredentials(null).ok).toBe(false);
    expect(credentials.saveCredentials({ 'bad-name': 'x' }).code).toBe('invalid_credential_name');
    expect(credentials.saveCredentials({ OK: '' }).code).toBe('invalid_credential');
    expect(credentials.saveCredentials({ OK: 'a\nb' }).code).toBe('invalid_credential');
    expect(credentials.saveCredentials({ OK: 'x'.repeat(9000) }).code).toBe('invalid_credential');
    expect(credentials.saveCredentials({ A: 'one', B: 'two' }).ok).toBe(true);
    expect(credentials.listCredentialNames().sort()).toEqual(['A', 'B']);
    expect(credentials.clearCredential('A')).toEqual({ ok: true, removed: true });
    expect(credentials.clearCredential('A')).toEqual({ ok: true, removed: false });
    expect(credentials.clearCredential('bad-name').code).toBe('invalid_credential_name');
    expect(credentials.hasCredential('B')).toBe(true);
});

test('expandServerTemplates resolves env/headers/args/url and reports missing refs', () => {
    credentials.saveCredentials({ GITHUB_TOKEN: TOKEN_VALUE, MCP_TOKEN: URL_TOKEN_VALUE });
    const server = {
        id: 's1', name: 'S', serverName: 's', transport: 'streamable-http',
        url: 'https://example.com/mcp?token=${credential:MCP_TOKEN}',
        headers: { Authorization: 'Bearer ${credential:MCP_TOKEN}' },
        args: ['--token', '${credential:GITHUB_TOKEN}'],
        env: { GITHUB_TOKEN: '${credential:GITHUB_TOKEN}' }
    };
    const expanded = credentials.expandServerTemplates(server);
    expect(expanded.ok).toBe(true);
    expect(expanded.server.url).toBe('https://example.com/mcp?token=' + URL_TOKEN_VALUE);
    expect(expanded.server.headers.Authorization).toBe('Bearer ' + URL_TOKEN_VALUE);
    expect(expanded.server.args[1]).toBe(TOKEN_VALUE);
    expect(expanded.server.env.GITHUB_TOKEN).toBe(TOKEN_VALUE);
    expect(expanded.secrets.slice().sort()).toEqual([TOKEN_VALUE, URL_TOKEN_VALUE].sort());
    // original config keeps templates
    expect(server.headers.Authorization).toBe('Bearer ${credential:MCP_TOKEN}');

    const missing = credentials.expandServerTemplates({
        id: 's2', name: 'S2', serverName: 's2', command: 'node', args: [],
        env: { MISSING_ONE: '${credential:MISSING_ONE}', MISSING_TWO: 'x-${credential:MISSING_TWO}' }
    });
    expect(missing).toMatchObject({ ok: false, code: 'MCP_CREDENTIALS_UNAVAILABLE', missing: ['MISSING_ONE', 'MISSING_TWO'] });
    expect(missing.error).toContain('MISSING_ONE');
    // resolve override (draft probe credentials) takes precedence
    const override = credentials.expandServerTemplates({
        id: 's3', name: 'S3', serverName: 's3', command: 'node', args: ['${credential:DRAFT_TOKEN}']
    }, { resolve: name => name === 'DRAFT_TOKEN' ? 'draft-secret' : '' });
    expect(override.ok).toBe(true);
    expect(override.server.args).toEqual(['draft-secret']);
});

test('collectCredentialRefs / missingRefs cover env, headers, args, command, cwd and url', () => {
    const server = {
        command: 'node', cwd: '/w/${credential:CWD_REF}', url: 'https://x/${credential:URL_REF}',
        args: ['${credential:ARG_REF}'],
        env: { ENV_REF: '${credential:ENV_REF}' },
        headers: { Authorization: 'Bearer ${credential:HEADER_REF}' }
    };
    const names = credentials.collectCredentialRefs(server);
    expect(names.sort()).toEqual(['ARG_REF', 'CWD_REF', 'ENV_REF', 'HEADER_REF', 'URL_REF']);
    expect(credentials.missingRefs(server).sort()).toEqual(['ARG_REF', 'CWD_REF', 'ENV_REF', 'HEADER_REF', 'URL_REF']);
    credentials.saveCredential('ENV_REF', 'value');
    expect(credentials.missingRefs(server)).not.toContain('ENV_REF');
});

test('unavailable safeStorage fails closed on decrypt (returns empty, never plaintext fallback)', () => {
    credentials.saveCredential('TOKEN', 'secret-value');
    encryptionAvailable.value = false;
    expect(credentials.resolveCredential('TOKEN')).toBe('');
    const expanded = credentials.expandServerTemplates({
        id: 's', name: 'S', serverName: 's', command: 'node', args: [], env: { TOKEN: '${credential:TOKEN}' }
    });
    expect(expanded.ok).toBe(false);
    expect(expanded.code).toBe('MCP_CREDENTIALS_UNAVAILABLE');
});

test('V23-4: saveCredentials fails closed when safeStorage is unavailable (no plaintext write)', () => {
    encryptionAvailable.value = false;
    const result = credentials.saveCredentials({ GITHUB_TOKEN: 'ghp_plain_would_leak' });
    expect(result).toMatchObject({ ok: false, code: 'MCP_CREDENTIALS_UNAVAILABLE' });
    expect(mockData.mcpCredentials).toEqual({});
    expect(credentials.hasCredential('GITHUB_TOKEN')).toBe(false);
    expect(credentials.isSafeStorageAvailable()).toBe(false);
    // clearing still works, and once available again the save succeeds
    encryptionAvailable.value = true;
    expect(credentials.saveCredentials({ GITHUB_TOKEN: 'ghp_plain_would_leak' }).ok).toBe(true);
});

test('credential reference regex only accepts valid names', () => {
    expect(credentials.extractCredentialRefs('a ${credential:GOOD_NAME} b ${credential:bad-name} ${credential:OTHER}'))
        .toEqual(['GOOD_NAME', 'OTHER']);
    expect(credentials.hasCredentialRef('Bearer ${credential:MCP_TOKEN}')).toBe(true);
    expect(credentials.hasCredentialRef('Bearer plain')).toBe(false);
    expect(credentials.credentialRef('X')).toBe('${credential:X}');
});
