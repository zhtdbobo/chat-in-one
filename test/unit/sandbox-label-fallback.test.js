'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sandbox = require('../../src/js/main/agent/sandbox');
const winAcl = require('../../src/js/main/agent/sandbox/winAcl');
const shellMod = require('../../src/js/main/agent/tools/shell');
const storeMod = require('../../src/js/main/store');
const context = require('../../src/js/main/agent/context');

function makeTempWorkspace() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'lp-label-test-'));
}

describe('workspace ACL label failure handling (non-fatal)', () => {
    let tmpDirs = [];

    beforeEach(() => {
        tmpDirs = [];
    });

    afterEach(() => {
        jest.restoreAllMocks();
        for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
    });

    test('prepareWorkspaceAccess parses --prepare-only status JSON, tolerates label false and caches', async () => {
        const ws = makeTempWorkspace(); tmpDirs.push(ws);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        jest.spyOn(winAcl, 'ensureHelper').mockResolvedValue('C:\\fake\\windows-acl-run.exe');
        const calls = [];
        jest.spyOn(winAcl, 'runHelper').mockImplementation(async (exe, args) => {
            calls.push(args);
            const idx = args.indexOf('--status-file-base64');
            const statusPath = Buffer.from(args[idx + 1], 'base64').toString('utf8');
            fs.writeFileSync(statusPath, JSON.stringify({ daclOk: true, labelApplied: false }));
            return { code: 0, stdout: 'prepare=1\n', stderr: '' };
        });

        const r1 = await sandbox.prepareWorkspaceAccess(policy);
        expect(r1).toMatchObject({ ok: true, daclOk: true, labelApplied: false });
        const r2 = await sandbox.prepareWorkspaceAccess(policy);
        expect(r2.cached).toBe(true);
        expect(calls.length).toBe(1); // cached second call does not spawn helper again
        expect(calls[0]).toContain('--prepare-only');
    });

    test('daclOk=false never silently bypasses sandbox (legacy setting ignored) and returns escalationHint', async () => {
        const ws = makeTempWorkspace(); tmpDirs.push(ws);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        jest.spyOn(sandbox, 'prepareWorkspaceAccess').mockResolvedValue({ ok: true, daclOk: false, labelApplied: false });
        const confineSpy = jest.spyOn(sandbox, 'confine');
        jest.spyOn(storeMod, 'getStore').mockReturnValue({ get: k => k === 'sandboxLabelFallbackFullAuto' ? true : undefined });

        const res = await shellMod.executeCommand({ command: 'echo hi' }, { workspace: { id: 'w1', path: ws }, permissionMode: 'full-auto', sandboxPolicy: policy }, { timeoutMs: 5000 });
        expect(res.ok).toBe(false);
        expect(res.error.code).toBe('sandbox_acl_denied');
        expect(sandbox.isSandboxFatalErrorCode(res.error.code)).toBe(false);
        expect(confineSpy).not.toHaveBeenCalled();
        expect(res.escalationHint).toContain('sandbox_permissions');
        expect(res.escalationHint).toContain('danger-full-access');
        expect(res.error.message).not.toContain('开启「完全权限沙箱回退」');
    });

    test('labelApplied=false or legacy setting ON never runs direct fallback; all go through sandbox.confine', async () => {
        const ws = makeTempWorkspace(); tmpDirs.push(ws);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        jest.spyOn(sandbox, 'prepareWorkspaceAccess').mockResolvedValue({ ok: true, daclOk: true, labelApplied: false });
        // Stub confine to return harmless direct argv wrapper marker
        const confineSpy = jest.spyOn(sandbox, 'confine').mockResolvedValue({
            argv: ['cmd.exe', '/d', '/s', '/c', 'exit 0'],
            enforcement: 'partial', backend: 'windows-acl', denialSignatures: [], unenforced: []
        });

        jest.spyOn(storeMod, 'getStore').mockReturnValue({ get: k => k === 'sandboxLabelFallbackFullAuto' ? true : undefined });
        for (const mode of ['full-auto', 'standard', 'readonly']) {
            await shellMod.executeCommand({ command: 'echo a' }, { workspace: { id: 'w2', path: ws }, permissionMode: mode, sandboxPolicy: policy }, { timeoutMs: 5000 });
            expect(confineSpy).toHaveBeenCalledTimes(1);
            confineSpy.mockClear();
        }
    });

    test('per-command sandbox_permissions: danger-full-access requires justification and explicit approval token to run unconfined', async () => {
        const ws = makeTempWorkspace(); tmpDirs.push(ws);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        const ctx = { workspace: { id: 'w3', path: ws }, permissionMode: 'full-auto', sandboxPolicy: policy };
        const def = shellMod.createCommandTool();

        // Schema exposes escalation fields
        expect(def.parameters.properties.sandbox_permissions.enum).toEqual(['danger-full-access']);
        expect(def.parameters.properties.justification).toBeTruthy();

        // Invalid values rejected in prepare
        expect((await def.prepare({ command: 'echo x', sandbox_permissions: 'bogus' }, ctx)).ok).toBe(false);
        expect((await def.prepare({ command: 'echo x', sandbox_permissions: 'danger-full-access' }, ctx)).error.code).toBe('invalid_arguments');

        const prep = await def.prepare({ command: 'echo esc-ok', sandbox_permissions: 'danger-full-access', justification: '需要验证目录 ACL 受限时的提权链路' }, ctx);
        expect(prep.ok).toBe(true);
        expect(prep.sandboxEscalation).toBe('danger-full-access');
        expect(prep.impact).toContain('单次无沙箱提权');

        const confineSpy = jest.spyOn(sandbox, 'confine');
        // Without main-loop approval flag -> fails closed and never runs unconfined
        const unapproved = await def.execute(prep.args, ctx, prep, { userApprovedSandboxEscalation: false });
        expect(unapproved.ok).toBe(false);
        expect(unapproved.error.code).toBe('permission_denied');
        expect(confineSpy).not.toHaveBeenCalled();

        // With explicit user-approved token -> runs unconfined command (confine not called)
        const approved = await def.execute(prep.args, ctx, prep, { userApprovedSandboxEscalation: true });
        expect(approved.ok).toBe(true);
        expect(approved.stdout).toContain('esc-ok');
        expect(approved.sandbox.mode).toBe('danger-full-access');
        expect(approved.sandboxEscalation).toBe('approved_once');
        expect(confineSpy).not.toHaveBeenCalled();
    });

    test('subagent dynamic limits guidance tells model actual caps and batching rule; disabled keeps no guidance', () => {
        const withLimits = context.buildSystemContent({ systemPrompt: 'Base', subagentGuidance: { maxConcurrent: 2, maxSubagents: 4 } });
        expect(withLimits).toContain('并发≤2、累计≤4');
        expect(withLimits).toContain('subagent');
        expect(withLimits).toContain('超并发上限分批执行');
        expect(withLimits).toContain(context.SUBAGENT_GUIDANCE);

        const legacyTrue = context.buildSystemContent({ systemPrompt: 'Base', subagentGuidance: true });
        expect(legacyTrue.endsWith(context.SUBAGENT_GUIDANCE)).toBe(true);

        const off = context.buildSystemContent({ systemPrompt: 'Base', subagentGuidance: false });
        expect(off).not.toContain('subagent');
    });
});
