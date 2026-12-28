// v2.3 security review fixes V23-1 (sandbox helper override gate + integrity)
// and V23-2 (read-only wording). V23-3/V23-4 live in llm-errors.test.js and
// mcp-credentials.test.js respectively.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mockElectronState = {
    isPackaged: false,
    userData: path.join(os.tmpdir(), 'chat-in-one-v23-userdata')
};

jest.mock('electron', () => {
    const nodePath = require('node:path');
    return {
        app: {
            get isPackaged() { return mockElectronState.isPackaged; },
            getPath: jest.fn(name => name === 'userData' ? mockElectronState.userData : nodePath.join(mockElectronState.userData, String(name)))
        }
    };
});

const winAcl = require('../../src/js/main/agent/sandbox/winAcl');
const sandbox = require('../../src/js/main/agent/sandbox');
const shell = require('../../src/js/main/agent/tools/shell');

const savedEnv = {};
function rememberEnv(name) {
    if (!(name in savedEnv)) savedEnv[name] = process.env[name];
}
function restoreEnv(name) {
    if (savedEnv[name] === undefined) delete process.env[name]; else process.env[name] = savedEnv[name];
}

afterEach(() => {
    mockElectronState.isPackaged = false;
    for (const name of Object.keys(savedEnv)) restoreEnv(name);
    winAcl.resetHelperCacheForTests();
});

describe('V23-1: packaged-build env override gate for the sandbox helper', () => {
    test('CHAT_IN_ONE_SANDBOX_HELPER_DIR is ignored when app.isPackaged is true (fixed userData dir)', () => {
        rememberEnv('CHAT_IN_ONE_SANDBOX_HELPER_DIR');
        rememberEnv('CHAT_IN_ONE_SANDBOX_HELPER');
        process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR = path.join(os.tmpdir(), 'attacker-sandbox-helper');
        process.env.CHAT_IN_ONE_SANDBOX_HELPER = path.join(os.tmpdir(), 'attacker-helper.exe');
        try {
            mockElectronState.isPackaged = true;
            expect(winAcl.envOverrideAllowed()).toBe(false);
            expect(winAcl.resolveOverride()).toBeNull();
            const dir = winAcl.helperDir();
            expect(dir).not.toBe(process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR);
            expect(dir).toBe(path.join(mockElectronState.userData, 'sandbox-helper'));
            expect(winAcl.helperExePath()).toBe(path.join(dir, winAcl.HELPER_NAME));

            // Development/unpackaged: the env override is still honoured.
            mockElectronState.isPackaged = false;
            expect(winAcl.helperDir()).toBe(process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR);
            expect(winAcl.resolveOverride()).toBe(process.env.CHAT_IN_ONE_SANDBOX_HELPER);
        } finally {
            mockElectronState.isPackaged = false;
        }
    });

    const canCompile = process.platform === 'win32' && !!winAcl.findCsc();
    const itCompile = canCompile ? test : test.skip;

    itCompile('helper integrity uses size+sha256 manifest (not mtime); a tampered exe is rejected and recompiled', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cio-v23-helper-'));
        rememberEnv('CHAT_IN_ONE_SANDBOX_HELPER_DIR');
        process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR = dir;
        winAcl.resetHelperCacheForTests();
        try {
            const exe = await winAcl.ensureHelper();
            expect(exe.startsWith(dir)).toBe(true);
            expect(fs.existsSync(winAcl.helperManifestPath())).toBe(true);
            const manifest = JSON.parse(fs.readFileSync(winAcl.helperManifestPath(), 'utf8'));
            expect(manifest.size).toBe(fs.statSync(exe).size);
            expect(manifest.sha256).toBe(winAcl.fileSha256(exe));
            expect(winAcl.verifyHelperIntegrity(exe)).toEqual({ ok: true });
            // Temporary .cs copy used for csc compilation must be cleaned up.
            expect(fs.readdirSync(dir).filter(name => name.endsWith('.tmp.cs'))).toEqual([]);

            // size tamper -> size_mismatch
            fs.appendFileSync(exe, 'X');
            expect(winAcl.verifyHelperIntegrity(exe)).toMatchObject({ ok: false, reason: 'size_mismatch' });
            winAcl.resetHelperCacheForTests();
            await winAcl.ensureHelper();
            expect(winAcl.verifyHelperIntegrity(exe)).toEqual({ ok: true });

            // same-size byte tamper -> sha256_mismatch (mtime/size would have passed)
            const buf = fs.readFileSync(exe);
            buf[buf.length - 1] = buf[buf.length - 1] ^ 0xff;
            fs.writeFileSync(exe, buf);
            expect(winAcl.verifyHelperIntegrity(exe)).toMatchObject({ ok: false, reason: 'sha256_mismatch' });
            winAcl.resetHelperCacheForTests();
            const again = await winAcl.ensureHelper();
            expect(again).toBe(exe);
            expect(winAcl.verifyHelperIntegrity(again)).toEqual({ ok: true });
        } finally {
            winAcl.resetHelperCacheForTests();
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
        }
    });
});

describe('packaged sandbox helper compilation (app.asar CS2001 regression)', () => {
    test('package.json unpacks the C# helper source so external tools never hit app.asar-only paths', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
        expect(pkg.build.asar).toBe(true);
        const unpack = [].concat(pkg.build.asarUnpack || []);
        expect(unpack.some(pattern => /sandbox[\\/]helper/.test(pattern) || pattern.includes('*.cs'))).toBe(true);
    });

    test('decodeProcessOutput decodes GBK csc diagnostics and split UTF-8 without mojibake', () => {
        // GBK bytes of 错误 (csc.exe localized output on Chinese Windows)
        expect(winAcl.decodeProcessOutput(Buffer.from([0xb4, 0xed, 0xce, 0xf3]))).toBe('错误');
        const utf8 = Buffer.from('未能找到源文件：错误', 'utf8');
        expect(winAcl.decodeProcessOutput(utf8)).toBe('未能找到源文件：错误');
        expect(winAcl.decodeProcessOutput(Buffer.alloc(0))).toBe('');
    });
});

describe('V23-2: read-only wording is honest (no “所有写入”)', () => {
    test('read-only command impact says 工作区写入被拒绝 + enforcement=partial; not 所有写入', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cio-v23-ro-'));
        try {
            const policy = sandbox.resolveSandboxPolicy({ mode: 'read-only', workspaceRoot: dir });
            const ctx = { workspace: { id: 'w', name: 'w', path: dir }, settings: {}, signal: new AbortController().signal, sandboxPolicy: policy };
            const prepared = await shell.prepareCommand({ command: 'echo hi' }, ctx);
            expect(prepared.ok).toBe(true);
            expect(prepared.impact).toContain('工作区写入被拒绝');
            expect(prepared.impact).toContain('enforcement=partial');
            expect(prepared.impact).not.toContain('所有写入');
        } finally {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* best effort */ }
        }
    });

    test('agentUi read-only sandbox label no longer says 所有写入都会被拒绝', () => {
        const uiSource = fs.readFileSync(path.join(__dirname, '../../src/js/agentUi.js'), 'utf8');
        expect(uiSource).toContain('只读沙箱（工作区写入被拒绝）');
        expect(uiSource).not.toContain('所有写入都会被拒绝');
        const shellSource = fs.readFileSync(path.join(__dirname, '../../src/js/main/agent/tools/shell.js'), 'utf8');
        expect(shellSource).not.toContain('所有写入都会被沙箱拒绝');
    });
});
