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

    test('daclOk=false without fallback returns non-fatal sandbox_acl_denied and never calls confine', async () => {
        const ws = makeTempWorkspace(); tmpDirs.push(ws);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        jest.spyOn(sandbox, 'prepareWorkspaceAccess').mockResolvedValue({ ok: true, daclOk: false, labelApplied: false });
        const confineSpy = jest.spyOn(sandbox, 'confine');
        jest.spyOn(storeMod, 'getStore').mockReturnValue({ get: k => k === 'sandboxLabelFallbackFullAuto' ? false : undefined });

        const res = await shellMod.executeCommand({ command: 'echo hi' }, { workspace: { id: 'w1', path: ws }, permissionMode: 'full-auto', sandboxPolicy: policy }, { timeoutMs: 5000 });
        expect(res.ok).toBe(false);
        expect(res.error.code).toBe('sandbox_acl_denied');
        expect(sandbox.isSandboxFatalErrorCode(res.error.code)).toBe(false);
        expect(confineSpy).not.toHaveBeenCalled();
    });

    test('labelApplied=false: sandbox kept by default; standard never falls back even with setting on; full-auto+setting runs direct', async () => {
        const ws = makeTempWorkspace(); tmpDirs.push(ws);
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ws });
        jest.spyOn(sandbox, 'prepareWorkspaceAccess').mockResolvedValue({ ok: true, daclOk: true, labelApplied: false });
        // Stub confine to return harmless direct argv wrapper marker
        const confineSpy = jest.spyOn(sandbox, 'confine').mockResolvedValue({
            argv: ['cmd.exe', '/d', '/s', '/c', 'exit 0'],
            enforcement: 'partial', backend: 'windows-acl', denialSignatures: [], unenforced: []
        });

        let fallbackStore = false;
        jest.spyOn(storeMod, 'getStore').mockReturnValue({ get: k => k === 'sandboxLabelFallbackFullAuto' ? fallbackStore : undefined });

        // Fallback OFF -> still calls confine (confined path), not direct
        fallbackStore = false;
        await shellMod.executeCommand({ command: 'echo a' }, { workspace: { id: 'w2', path: ws }, permissionMode: 'full-auto', sandboxPolicy: policy }, { timeoutMs: 5000 });
        expect(confineSpy).toHaveBeenCalledTimes(1);
        confineSpy.mockClear();

        // Fallback ON but standard -> still calls confine (never bypasses in standard)
        fallbackStore = true;
        await shellMod.executeCommand({ command: 'echo b' }, { workspace: { id: 'w2', path: ws }, permissionMode: 'standard', sandboxPolicy: policy }, { timeoutMs: 5000 });
        expect(confineSpy).toHaveBeenCalledTimes(1);
        confineSpy.mockClear();

        // Fallback ON + full-auto -> direct fallback (confine NOT called)
        const r3 = await shellMod.executeCommand({ command: 'echo c' }, { workspace: { id: 'w2', path: ws }, permissionMode: 'full-auto', sandboxPolicy: policy }, { timeoutMs: 5000 });
        expect(confineSpy).not.toHaveBeenCalled();
        expect(r3.sandbox.backend).toBe('fallback-direct');
        expect(r3.sandboxFallback).toBe(true);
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
