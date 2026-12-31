// Permission classification and the one-shot approval broker.
const { permissionForTool, riskForTool, isMutatingTool, normalizeApprovalTarget, checkPermission, assertWritableTarget, PERMISSION_MODES, normalizePermissionMode, evaluatePermissionMode, isReadonlyAllowedTool } = require('../../src/js/main/agent/permissions');
const { ApprovalBroker, VALID_DECISIONS } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');

const definition = name => ({ name, permission: { read_file: 'auto', list_dir: 'auto', grep: 'auto', fetch_url: 'auto', write_file: 'ask', edit_file: 'ask', run_command: 'ask' }[name] });

test('builtin read-only tools are auto, mutating tools are ask, unknown tools default to ask', () => {
    for (const name of ['read_file', 'list_dir', 'grep', 'fetch_url']) {
        expect(permissionForTool(definition(name))).toBe('auto');
        expect(isMutatingTool(definition(name))).toBe(false);
    }
    for (const name of ['write_file', 'edit_file', 'run_command']) {
        expect(permissionForTool(definition(name))).toBe('ask');
        expect(isMutatingTool(definition(name))).toBe(true);
    }
    expect(permissionForTool({ name: 'unknown_tool' })).toBe('ask');
    expect(riskForTool({ name: 'fetch_url' })).toBe('network');
    expect(riskForTool({ name: 'run_command' })).toBe('command');
});

test('approval target normalisation keeps paths, commands and URLs', () => {
    const workspace = { name: 'demo' };
    expect(normalizeApprovalTarget({ name: 'write_file' }, {
        args: { path: 'src/a.js' }, relative: 'src/a.js', absolute: 'C:\\work\\src\\a.js', target: { relative: 'src/a.js' }
    }, workspace)).toMatchObject({
        path: 'C:\\work\\src\\a.js', relativePath: 'src/a.js', operation: 'write', workspaceName: 'demo'
    });
    expect(normalizeApprovalTarget({ name: 'run_command' }, {
        args: { command: 'npm test', cwd: 'sub' }, target: { command: 'npm test', cwd: 'sub' }
    }, workspace)).toEqual({ command: 'npm test', cwd: 'sub', cwdRelative: 'sub', operation: 'command', workspaceName: 'demo' });
    expect(normalizeApprovalTarget({ name: 'fetch_url' }, { args: { url: 'https://example.com' }, target: { url: 'https://example.com' } }, workspace))
        .toEqual({ url: 'https://example.com', operation: 'fetch' });
});

test('checkPermission has only auto and one-shot ask decisions (no session grants)', () => {
    const auto = checkPermission({ definition: definition('read_file'), prepared: { args: { path: 'a' }, target: { path: 'a' } } });
    expect(auto).toMatchObject({ permission: 'auto', decision: 'auto', requiresApproval: false });
    const ask = checkPermission({ definition: definition('write_file'), prepared: { args: { path: 'a' }, target: { path: 'a' } } });
    expect(ask).toMatchObject({ permission: 'ask', decision: 'ask', requiresApproval: true });
    expect(ask).not.toHaveProperty('targetKey');
});

test('protected paths are rejected for writes', () => {
    const root = 'C:\\work';
    expect(assertWritableTarget(root, { absolute: pathJoin('C:\\work', '.git', 'config'), relative: '.git/config' }).ok).toBe(false);
    expect(assertWritableTarget(root, { absolute: pathJoin('C:\\work', 'src', 'a.js'), relative: 'src/a.js' }).ok).toBe(true);
});
function pathJoin(...parts) { return require('node:path').win32.join(...parts); }

describe('ApprovalBroker', () => {
    test('allow_once and deny resolve once; allow_session and cancelled are rejected from users', async () => {
        expect(Array.from(VALID_DECISIONS).sort()).toEqual(['allow_once', 'deny']);
        const broker = new ApprovalBroker({ makeId: () => 'ap-1' });
        const resolvedEvents = [];
        const opened = broker.open({
            requestId: 'req-1', runId: 'run-1', step: 1, callId: 'c1', tool: 'write_file', risk: 'write',
            title: '写入文件', target: { path: 'a' }, args: {}, emit: (channel, data) => resolvedEvents.push({ channel, data })
        });
        expect(opened.approvalId).toBe('ap-1');
        expect(broker.resolve({ requestId: 'other', approvalId: 'ap-1', decision: 'allow_once' })).toMatchObject({ ok: false });
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'ap-1', decision: 'allow_session' })).toMatchObject({ ok: false });
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'ap-1', decision: 'cancelled' })).toMatchObject({ ok: false });
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'ap-1', decision: 'allow_once' })).toEqual({ ok: true });
        expect(await opened.promise).toBe('allow_once');
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'ap-1', decision: 'deny' })).toMatchObject({ ok: false });
        expect(resolvedEvents).toHaveLength(1);
        expect(resolvedEvents[0]).toMatchObject({
            channel: 'agent-approval-resolved',
            data: { approvalId: 'ap-1', callId: 'c1', decision: 'allow_once', by: 'user' }
        });
    });

    test('deny resolves as deny and is idempotent on repeat', async () => {
        const broker = new ApprovalBroker({ makeId: () => 'ap-2' });
        const opened = broker.open({ requestId: 'req-2', callId: 'c2', tool: 'write_file', risk: 'write', target: {}, args: {} });
        expect(broker.resolve({ requestId: 'req-2', approvalId: 'ap-2', decision: 'deny' })).toEqual({ ok: true });
        expect(await opened.promise).toBe('deny');
        expect(broker.resolve({ requestId: 'req-2', approvalId: 'ap-2', decision: 'allow_once' })).toMatchObject({ ok: false });
    });

    test('cancelRun rejects pending approvals with AbortError and emits cancelled', async () => {
        const broker = new ApprovalBroker();
        const events = [];
        const one = broker.open({ requestId: 'req-3', callId: 'c1', tool: 'write_file', emit: (channel, data) => events.push({ channel, data }) });
        const two = broker.open({ requestId: 'req-4', callId: 'c2', tool: 'run_command', emit: (channel, data) => events.push({ channel, data }) });
        expect(broker.listPending('req-3')).toHaveLength(1);
        expect(broker.cancelRun('req-3')).toBe(1);
        await expect(one.promise).rejects.toMatchObject({ name: 'AbortError' });
        expect(events[0].data).toMatchObject({ decision: 'cancelled', by: 'run' });
        expect(broker.cancelRun('req-3')).toBe(0);
        expect(broker.listPending('req-4')).toHaveLength(1);
        expect(broker.resolve({ requestId: 'req-4', approvalId: two.approvalId, decision: 'deny' })).toEqual({ ok: true });
        expect(await two.promise).toBe('deny');
    });
});

describe('permission modes (v2 Phase A2)', () => {
    test('exposes readonly / standard / full-auto and normalises unknown values to standard', () => {
        expect([...PERMISSION_MODES]).toEqual(['readonly', 'standard', 'full-auto']);
        expect(normalizePermissionMode('readonly')).toBe('readonly');
        expect(normalizePermissionMode('full-auto')).toBe('full-auto');
        expect(normalizePermissionMode('bogus')).toBe('standard');
        expect(normalizePermissionMode(undefined)).toBe('standard');
    });
    test('evaluatePermissionMode: readonly rejects ask tools, full-auto auto_full, standard falls through', () => {
        const ask = { requiresApproval: true, permission: 'ask' };
        expect(evaluatePermissionMode('readonly', ask)).toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        expect(evaluatePermissionMode('readonly', ask).message).toContain('只读');
        expect(evaluatePermissionMode('full-auto', ask)).toEqual({ decision: 'auto_full' });
        expect(evaluatePermissionMode('standard', ask)).toBeNull();
        expect(evaluatePermissionMode('readonly', { requiresApproval: false, permission: 'auto' })).toBeNull();
        expect(evaluatePermissionMode('full-auto', { requiresApproval: false, permission: 'auto' })).toBeNull();
    });
});

// PA-A4/PA-B2: the grade must be applied against the tool definition, not only
// the "needs approval" flag: readonly is an exact allow-list and full-auto only
// covers the three builtin mutating tools plus MCP tools.
describe('PA-A4/PA-B2: definition-aware permission modes', () => {
    const ask = { requiresApproval: true, permission: 'ask' };
    test('full-auto auto-approves the three builtin mutating tools and MCP tools, not subagents/unknown', () => {
        for (const name of ['write_file', 'edit_file', 'run_command']) {
            expect(evaluatePermissionMode('full-auto', ask, { name, permission: 'ask', source: 'builtin' })).toEqual({ decision: 'auto_full' });
        }
        // MCP 工具在完全权限下自动放行；未知/未来工具与子智能体委派仍需询问。
        expect(evaluatePermissionMode('full-auto', ask, { name: 'mcp__srv__write', permission: 'ask', source: 'mcp' })).toEqual({ decision: 'auto_full' });
        expect(evaluatePermissionMode('full-auto', ask, { name: 'subagent', permission: 'ask', source: 'subagent' })).toBeNull();
        expect(evaluatePermissionMode('full-auto', ask, { name: 'future_tool', permission: 'ask', source: 'unknown' })).toBeNull();
        expect(evaluatePermissionMode('full-auto', ask, { name: 'future_tool', permission: 'ask' })).toBeNull();
    });
    test('readonly is an exact allow-list, checked before prepare', () => {
        for (const name of ['write_file', 'edit_file', 'run_command', 'mcp__srv__tool', 'mcp__srv__read_file', 'future_tool']) {
            expect(evaluatePermissionMode('readonly', ask, { name, permission: 'ask', source: 'mcp' }))
                .toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        }
        for (const name of ['read_file', 'list_dir', 'grep', 'fetch_url']) {
            expect(evaluatePermissionMode('readonly', { requiresApproval: false, permission: 'auto' }, { name, permission: 'auto', source: 'builtin' })).toBeNull();
        }
        expect(isReadonlyAllowedTool('read_file')).toBe(true);
        expect(isReadonlyAllowedTool('fetch_url')).toBe(true);
        expect(isReadonlyAllowedTool({ name: 'grep' })).toBe(true);
        expect(isReadonlyAllowedTool({ name: 'write_file' })).toBe(false);
        expect(isReadonlyAllowedTool('mcp__srv__read_file')).toBe(false);
        expect(isReadonlyAllowedTool(undefined)).toBe(false);
    });
});

// PA-B1: the grade is authoritative main-process state; the loop takes the
// stricter of it and whatever a run requests.
describe('PA-B1: authoritative permission state', () => {
    beforeEach(() => permissionState.clearAllPermissionStates());
    test('a missing entry means standard; a grant carries grantId/confirmedAt', () => {
        expect(permissionState.getPermissionMode('chat-a')).toBe('standard');
        expect(permissionState.getPermissionState('chat-a')).toMatchObject({ mode: 'standard', source: 'default', grantId: null });
        const grant = permissionState.grantFullAuto('chat-a');
        expect(grant.mode).toBe('full-auto');
        expect(permissionState.getPermissionState('chat-a')).toMatchObject({ mode: 'full-auto', source: 'session' });
        expect(typeof grant.grantId).toBe('string');
        expect(Number.isFinite(grant.confirmedAt)).toBe(true);
        expect(permissionState.hasFullAutoGrant('chat-a')).toBe(true);
        expect(permissionState.hasFullAutoGrant('chat-a', grant.grantId)).toBe(true);
        expect(permissionState.hasFullAutoGrant('chat-a', 'not-this-grant')).toBe(false);
        expect(permissionState.hasFullAutoGrant('chat-b')).toBe(false);
    });
    test('stricterPermissionMode never widens; leaving full-auto drops the grant', () => {
        expect(permissionState.stricterPermissionMode('standard', 'full-auto')).toBe('standard');
        expect(permissionState.stricterPermissionMode('full-auto', 'standard')).toBe('standard');
        expect(permissionState.stricterPermissionMode('readonly', 'standard')).toBe('readonly');
        expect(permissionState.stricterPermissionMode('standard', 'readonly')).toBe('readonly');
        expect(permissionState.stricterPermissionMode('full-auto', 'full-auto')).toBe('full-auto');
        permissionState.grantFullAuto('chat-a');
        const back = permissionState.setPermissionState('chat-a', 'standard');
        expect(back.mode).toBe('standard');
        expect(back.grantId).toBe(null);
        expect(back.confirmedAt).toBe(null);
        expect(permissionState.hasFullAutoGrant('chat-a')).toBe(false);
        permissionState.setPermissionState('chat-a', 'readonly');
        expect(permissionState.getPermissionMode('chat-a')).toBe('readonly');
        permissionState.clearPermissionState('chat-a');
        expect(permissionState.getPermissionMode('chat-a')).toBe('standard');
    });
});
