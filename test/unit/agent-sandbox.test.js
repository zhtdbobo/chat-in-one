// v2.3 M4: sandbox executor tests — S0 pure contract, S1 real Windows backend
// (when the helper is available), S2 permission presets and S3 error model.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sandbox = require('../../src/js/main/agent/sandbox');
const winAcl = require('../../src/js/main/agent/sandbox/winAcl');
const permissions = require('../../src/js/main/agent/permissions');
const permissionState = require('../../src/js/main/agent/permissionState');
const shell = require('../../src/js/main/agent/tools/shell');

jest.setTimeout(60000);

const createdDirs = [];
const grantedRoots = [];
function makeTempDir(prefix = 'cio-sbx-test-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    createdDirs.push(dir);
    return dir;
}

afterAll(async () => {
    for (const root of grantedRoots) {
        try { await sandbox.cleanupWorkspaceSandbox(root); } catch (_) { /* best effort */ }
    }
    for (const dir of createdDirs) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
    }
});

describe('S0 sandbox policy contract', () => {
    test('SANDBOX_MODES and the Windows backend unenforced declaration are fixed', () => {
        expect([...sandbox.SANDBOX_MODES]).toEqual(['read-only', 'workspace-write', 'danger-full-access']);
        expect([...sandbox.WINDOWS_UNENFORCED]).toEqual(['network', 'read']);
        expect(sandbox.SANDBOX_ERROR_CODES.UNAVAILABLE).toBe('SANDBOX_UNAVAILABLE');
        expect(sandbox.SANDBOX_ERROR_CODES.SANDBOX_DENIED).toBe('sandbox_denied');
        expect(sandbox.SANDBOX_ERROR_CODES.RUNNER_ERROR).toBe('runner_error');
    });

    test('resolveSandboxPolicy validates the mode and canonicalises workspaceRoot', () => {
        const dir = makeTempDir();
        const sub = path.join(dir, 'sub');
        fs.mkdirSync(sub);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: path.join(dir, 'sub', '..', 'sub') });
        expect(policy.mode).toBe('workspace-write');
        expect(policy.workspaceRoot).toBe(fs.realpathSync.native(sub));
        expect(policy.network).toBe('inherit');
        expect(policy.workspaceSid).toMatch(/^S-1-4-\d+-\d+$/);
        expect(policy.tempSid).toMatch(/^S-1-4-\d+-\d+-1$/);
        expect(path.isAbsolute(policy.tempRoot)).toBe(true);
        expect(sandbox.isInsideOrEqual(policy.workspaceRoot, policy.tempRoot)).toBe(false);
    });

    test('resolveSandboxPolicy rejects invalid modes / roots / temp roots (SANDBOX_INVALID_*)', () => {
        const dir = makeTempDir();
        const file = path.join(dir, 'a.txt');
        fs.writeFileSync(file, 'x');
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'bogus', workspaceRoot: dir }))
            .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_POLICY' }));
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'workspace-write' }))
            .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }));
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: 'relative\\path' }))
            .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }));
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'read-only', workspaceRoot: path.join(dir, 'missing') }))
            .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }));
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: file }))
            .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }));
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: dir, tempRoot: path.join(dir, 'tmp') }))
            .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_TEMP_ROOT' }));
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: dir, network: 'block' }))
            .toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_POLICY' }));
    });

    test('extraWritableRoots are canonicalised, deduped and excluded from temp overlap', () => {
        const dir = makeTempDir();
        const extra = path.join(dir, 'extra');
        fs.mkdirSync(extra);
        const policy = sandbox.resolveSandboxPolicy({
            mode: 'workspace-write', workspaceRoot: dir, extraWritableRoots: [extra, extra, dir]
        });
        expect(policy.extraWritableRoots).toEqual([fs.realpathSync.native(extra)]);
        expect(() => sandbox.resolveSandboxPolicy({
            mode: 'workspace-write', workspaceRoot: dir, extraWritableRoots: [path.join(dir, 'missing-extra')]
        })).toThrow(expect.objectContaining({ code: 'SANDBOX_INVALID_ROOT' }));
    });

    test('danger-full-access requires explicit confirmation and carries no capability SID', () => {
        const policy = sandbox.resolveSandboxPolicy({ mode: 'danger-full-access', workspaceRoot: 'Z:\\nonexistent-but-ignored' });
        expect(policy.mode).toBe('danger-full-access');
        expect(policy.requiresExplicitConfirmation).toBe(true);
        expect(policy.workspaceSid).toBeNull();
        expect(policy.tempSid).toBeNull();
        expect(policy.tempRoot).toBeNull();
    });

    test('deriveWorkspaceSid is deterministic per canonical path; deriveTempSid is domain-separated', () => {
        const a = makeTempDir();
        const b = makeTempDir();
        const sidA1 = sandbox.deriveWorkspaceSid(a);
        const sidA2 = sandbox.deriveWorkspaceSid(a);
        expect(sidA1).toBe(sidA2);
        expect(sandbox.deriveWorkspaceSid(b)).not.toBe(sidA1);
        expect(sandbox.deriveTempSid(a)).not.toBe(sidA1);
        expect(sandbox.deriveTempSid(a)).toBe(sandbox.deriveTempSid(a));
        expect(sandbox.deriveTempSid(a).endsWith('-1')).toBe(true);
    });

    test('buildWindowsCommandLine keeps the approved command verbatim with verbatimArguments', () => {
        const command = 'echo hello & echo "quoted"';
        expect(sandbox.buildWindowsCommandLine(['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', command], { verbatimArguments: true }))
            .toBe('C:\\Windows\\System32\\cmd.exe /d /s /c ' + command);
        expect(sandbox.quoteWindowsArgument('a b')).toBe('"a b"');
        expect(sandbox.quoteWindowsArgument('')).toBe('""');
    });

    test('confine(danger-full-access) returns the original argv with enforcement none', async () => {
        const argv = ['cmd.exe', '/c', 'echo hi'];
        const policy = sandbox.resolveSandboxPolicy({ mode: 'danger-full-access' });
        const result = await sandbox.confine(argv, policy);
        expect(result.argv).toEqual(argv);
        expect(result.enforcement).toBe('none');
        expect(result.backend).toBe('none');
        expect(result.unenforced).toEqual(expect.arrayContaining(['network', 'read']));
        expect(result.denialSignatures).toEqual([]);
    });

    test('confine fails closed with SANDBOX_UNAVAILABLE when the helper is missing (no spawn)', async () => {
        const dir = makeTempDir();
        const prev = process.env.CHAT_IN_ONE_SANDBOX_HELPER;
        process.env.CHAT_IN_ONE_SANDBOX_HELPER = path.join(dir, 'missing-helper.exe');
        winAcl.resetHelperCacheForTests();
        try {
            const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: dir });
            await expect(sandbox.confine(['cmd.exe', '/c', 'echo hi'], policy)).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' });
            const projection = sandbox.projectRunSandbox(policy);
            expect(projection.enforcement).toBe('none');
            expect(projection.error).toBe('SANDBOX_UNAVAILABLE');
        } finally {
            if (prev === undefined) delete process.env.CHAT_IN_ONE_SANDBOX_HELPER; else process.env.CHAT_IN_ONE_SANDBOX_HELPER = prev;
            winAcl.resetHelperCacheForTests();
        }
    });

    test('confine fails closed on a non-Windows platform (SANDBOX_UNAVAILABLE)', async () => {
        const dir = makeTempDir();
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: dir });
        const original = Object.getOwnPropertyDescriptor(process, 'platform');
        Object.defineProperty(process, 'platform', { value: 'linux' });
        try {
            await expect(sandbox.confine(['/bin/sh', '-c', 'true'], policy)).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' });
        } finally {
            Object.defineProperty(process, 'platform', original);
        }
    });

    test('confine result declares denial signatures and runner failure rules', async () => {
        if (process.platform !== 'win32') return;
        const dir = makeTempDir();
        try {
            const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: dir });
            const result = await sandbox.confine(['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', 'echo hi'], policy, { cwd: dir, verbatimArguments: true });
            expect(result.enforcement).toBe('partial');
            expect(result.backend).toBe('windows-acl');
            expect(result.unenforced).toEqual(['network', 'read']);
            expect(Array.isArray(result.denialSignatures)).toBe(true);
            expect(result.denialSignatures.some(sig => sig.code === 'EACCES' || sig.code === 'EPERM' || sig.code === 'EROFS')).toBe(true);
            expect(result.runnerFailureRules.some(rule => rule.code === 'runner_error' && rule.pattern === 'windows-acl-run:')).toBe(true);
            expect(Array.isArray(result.argv)).toBe(true);
            expect(result.argv.length).toBeGreaterThan(1);
        } finally {
            /* grant cleanup done in afterAll */
            grantedRoots.push(dir);
        }
    });
});

describe('S3 sandbox outcome classification', () => {
    test('runner_error: exit 127 + windows-acl-run signature', () => {
        const out = sandbox.classifySandboxOutcome({ exitCode: 127, stdout: '', stderr: 'windows-acl-run: CreateRestrictedToken failed (Win32 998)\n' }, null);
        expect(out).toMatchObject({ kind: 'runner_error', code: 'runner_error' });
        expect(out.message).toContain('runner_error');
        expect(sandbox.classifySandboxOutcome({ exitCode: 127, stdout: '', stderr: 'some other failure' }, null)).toBeNull();
    });

    test('sandbox_denied: EACCES/EPERM/EROFS and localized GBK access-denied messages', () => {
        expect(sandbox.classifySandboxOutcome({ exitCode: 1, stdout: '', stderr: 'Access is denied.' }, null))
            .toMatchObject({ kind: 'sandbox_denied', code: 'sandbox_denied', denialCode: 'EACCES' });
        expect(sandbox.classifySandboxOutcome({ exitCode: 1, stdout: 'EPERM', stderr: '' }, null))
            .toMatchObject({ kind: 'sandbox_denied', denialCode: 'EPERM' });
        expect(sandbox.classifySandboxOutcome({ exitCode: 1, stdout: '', stderr: 'EROFS: read-only file system' }, null))
            .toMatchObject({ kind: 'sandbox_denied', denialCode: 'EROFS' });
        // GBK bytes of 拒绝访问 as a latin1 view (the raw stderr bytes of cmd.exe).
        const gbk = Buffer.from([0xbe, 0xdc, 0xbe, 0xf8, 0xb7, 0xc3, 0xce, 0xca]).toString('latin1');
        expect(sandbox.classifySandboxOutcome({ exitCode: 1, latin1Stderr: gbk }, null))
            .toMatchObject({ kind: 'sandbox_denied', denialCode: 'EACCES' });
        // cmd del prints the denied message to stderr with exit code 0.
        expect(sandbox.classifySandboxOutcome({ exitCode: 0, stderr: 'Access is denied.' }, null))
            .toMatchObject({ kind: 'sandbox_denied' });
        // stdout is only scanned when the exit code is non-zero.
        expect(sandbox.classifySandboxOutcome({ exitCode: 0, stdout: 'Access is denied.', stderr: '' }, null)).toBeNull();
        expect(sandbox.classifySandboxOutcome({ exitCode: 0, stdout: 'ok', stderr: '' }, null)).toBeNull();
    });

    test('spawn failure is a runner_error; custom denialSignatures from confineResult are honoured', () => {
        expect(sandbox.classifySandboxOutcome({ spawnError: new Error('spawn ENOENT') }, null))
            .toMatchObject({ kind: 'runner_error', code: 'runner_error' });
        const custom = sandbox.classifySandboxOutcome({ exitCode: 1, stderr: 'DENIED_BY_POLICY' },
            { denialSignatures: [{ code: 'EACCES', pattern: 'denied_by_policy' }] });
        expect(custom).toMatchObject({ kind: 'sandbox_denied', denialCode: 'EACCES' });
    });

    test('fatal sandbox error codes are distinguished from sandbox_denied', () => {
        expect(sandbox.isSandboxFatalErrorCode('runner_error')).toBe(true);
        expect(sandbox.isSandboxFatalErrorCode('SANDBOX_UNAVAILABLE')).toBe(true);
        expect(sandbox.isSandboxFatalErrorCode('SANDBOX_PREPARATION_FAILED')).toBe(true);
        expect(sandbox.isSandboxFatalErrorCode('sandbox_denied')).toBe(false);
        expect(sandbox.isSandboxFatalErrorCode('timeout')).toBe(false);
    });
});

describe('S2 permission presets (sandboxMode × approvalPolicy)', () => {
    test('SANDBOX_PRESETS maps the existing three grades; danger-full-access is separate', () => {
        expect(permissions.SANDBOX_PRESETS.readonly).toMatchObject({ sandboxMode: 'read-only', approvalPolicy: 'never' });
        expect(permissions.SANDBOX_PRESETS.standard).toMatchObject({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request' });
        expect(permissions.SANDBOX_PRESETS['full-auto']).toMatchObject({ sandboxMode: 'workspace-write', approvalPolicy: 'never' });
        expect(permissions.SANDBOX_PRESETS['danger-full-access']).toMatchObject({
            sandboxMode: 'danger-full-access', approvalPolicy: 'never', requiresExplicitConfirmation: true
        });
        expect(permissions.resolvePermissionPreset('readonly').sandboxMode).toBe('read-only');
        expect(permissions.resolvePermissionPreset('standard').approvalPolicy).toBe('on-request');
        expect(permissions.resolvePermissionPreset('full-auto').sandboxMode).toBe('workspace-write');
        // danger-full-access is never implied by full-auto: only the explicit grant selects it.
        expect(permissions.resolvePermissionPreset('full-auto').sandboxMode).not.toBe('danger-full-access');
        expect(permissions.resolvePermissionPreset('full-auto', { dangerFullAccess: true }).sandboxMode).toBe('danger-full-access');
    });

    test('permissionState danger-full-access grant is explicit, workspace-scoped and cleared by mode changes', () => {
        permissionState.clearAllPermissionStates();
        const chatId = 'sandbox-preset-chat';
        permissionState.grantFullAuto(chatId, { workspaceId: 'ws-1' });
        expect(permissionState.getPermissionState(chatId).dangerFullAccess).toBe(false);
        expect(permissionState.getEffectiveAuthoritativeState(chatId, 'ws-1').dangerFullAccess).toBe(false);

        permissionState.grantDangerFullAccess(chatId, { workspaceId: 'ws-1' });
        expect(permissionState.getPermissionState(chatId).dangerFullAccess).toBe(true);
        expect(permissionState.getEffectiveAuthoritativeState(chatId, 'ws-1').dangerFullAccess).toBe(true);
        expect(permissionState.getEffectiveAuthoritativeState(chatId, 'ws-2').dangerFullAccess).toBe(false);
        expect(permissionState.getEffectiveAuthoritativeState(chatId, 'ws-2').mode).toBe('standard');

        permissionState.setPermissionState(chatId, 'standard');
        expect(permissionState.getPermissionState(chatId).dangerFullAccess).toBe(false);
        permissionState.clearAllPermissionStates();
    });

    test('readonly still rejects run_command and full-auto still auto-approves the three builtin tools', () => {
        const commandDef = { name: 'run_command', source: 'builtin', permission: 'ask' };
        expect(permissions.evaluatePermissionMode('readonly', { requiresApproval: true }, commandDef))
            .toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        expect(permissions.evaluatePermissionMode('full-auto', { requiresApproval: true }, commandDef))
            .toMatchObject({ decision: 'auto_full' });
    });
});

describe('S1 real Windows backend (workspace-write / read-only)', () => {
    const isWin = process.platform === 'win32';
    const itWin = isWin ? test : test.skip;

    itWin('workspace-write: write inside succeeds; write outside is sandbox_denied; read outside is allowed', async () => {
        const root = makeTempDir('cio-sbx-real-');
        const ws = path.join(root, 'workspace');
        const outside = path.join(root, 'outside');
        fs.mkdirSync(ws);
        fs.mkdirSync(outside);
        fs.writeFileSync(path.join(outside, 'outside.txt'), 'outside-data\n', 'utf8');
        grantedRoots.push(ws);

        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        const ctx = { workspace: { id: 'ws', name: 'ws', path: ws }, settings: {}, signal: new AbortController().signal, sandboxPolicy: policy };

        const insidePrepared = await shell.prepareCommand({ command: 'echo inside-ok> inside.txt' }, ctx);
        const inside = await shell.executeCommand(insidePrepared.args, ctx, insidePrepared);
        expect(inside.ok).toBe(true);
        expect(inside.exitCode).toBe(0);
        expect(inside.sandbox).toMatchObject({ mode: 'workspace-write', enforcement: 'partial', backend: 'windows-acl', unenforced: ['network', 'read'] });
        expect(fs.existsSync(path.join(ws, 'inside.txt'))).toBe(true);

        const outsideFile = path.join(outside, 'denied.txt');
        const outsidePrepared = await shell.prepareCommand({ command: 'echo bad> "' + outsideFile + '"' }, ctx);
        const outsideResult = await shell.executeCommand(outsidePrepared.args, ctx, outsidePrepared);
        expect(outsideResult.ok).toBe(false);
        expect(outsideResult.sandboxDenied).toBe(true);
        expect(outsideResult.error).toMatchObject({ code: 'sandbox_denied', denialCode: 'EACCES' });
        expect(fs.existsSync(outsideFile)).toBe(false);

        const readPrepared = await shell.prepareCommand({ command: 'type "' + path.join(outside, 'outside.txt') + '"' }, ctx);
        const readResult = await shell.executeCommand(readPrepared.args, ctx, readPrepared);
        expect(readResult.ok).toBe(true);
        expect(readResult.stdout).toContain('outside-data');
    });

    itWin('read-only: writes are denied, reads are allowed and enforcement is still partial', async () => {
        const root = makeTempDir('cio-sbx-ro-');
        const ws = path.join(root, 'workspace');
        fs.mkdirSync(ws);
        fs.writeFileSync(path.join(ws, 'read.txt'), 'read-me\n', 'utf8');
        grantedRoots.push(ws);

        const policy = sandbox.resolveSandboxPolicy({ mode: 'read-only', workspaceRoot: ws });
        const ctx = { workspace: { id: 'ws', name: 'ws', path: ws }, settings: {}, signal: new AbortController().signal, sandboxPolicy: policy };

        const writePrepared = await shell.prepareCommand({ command: 'echo no> blocked.txt' }, ctx);
        const writeResult = await shell.executeCommand(writePrepared.args, ctx, writePrepared);
        expect(writeResult.ok).toBe(false);
        expect(writeResult.error.code).toBe('sandbox_denied');
        expect(fs.existsSync(path.join(ws, 'blocked.txt'))).toBe(false);

        const readPrepared = await shell.prepareCommand({ command: 'type read.txt' }, ctx);
        const readResult = await shell.executeCommand(readPrepared.args, ctx, readPrepared);
        expect(readResult.ok).toBe(true);
        expect(readResult.stdout).toContain('read-me');

        const confined = await sandbox.confine(['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', 'echo hi'], policy, { cwd: ws, verbatimArguments: true });
        expect(confined.enforcement).toBe('partial');
        expect(confined.unenforced).toEqual(['network', 'read']);
    });

    itWin('exit code and stdout/stderr are preserved through the helper; check/cleanup health works', async () => {
        const root = makeTempDir('cio-sbx-exit-');
        const ws = path.join(root, 'workspace');
        fs.mkdirSync(ws);
        grantedRoots.push(ws);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        const ctx = { workspace: { id: 'ws', name: 'ws', path: ws }, settings: {}, signal: new AbortController().signal, sandboxPolicy: policy };

        const prepared = await shell.prepareCommand({ command: 'node -e "console.log(\'OUT-OK\'); console.error(\'ERR-OK\'); process.exit(3)"' }, ctx);
        const result = await shell.executeCommand(prepared.args, ctx, prepared);
        expect(result.exitCode).toBe(3);
        expect(result.stdout).toContain('OUT-OK');
        expect(result.stderr).toContain('ERR-OK');
        expect(result.error.code).toBe('command_failed');

        const health = await sandbox.checkWorkspaceSandbox(ws);
        expect(health.ok).toBe(true);
        expect(health.hasGrant).toBe(true);
        expect(health.hasLowLabel).toBe(true);
    });
});
