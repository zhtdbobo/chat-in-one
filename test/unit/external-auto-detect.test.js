'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('electron', () => ({
    app: { isPackaged: false, getPath: () => require('node:os').tmpdir() },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: jest.fn(), on: jest.fn() }
}));

const { detectLocalExecutable, detectLocalBackend } = require('../../src/js/main/agent/external/probe');

describe('external engine local auto-detection', () => {
    let dir;
    let prevPATHEXT;
    beforeEach(() => {
        prevPATHEXT = process.env.PATHEXT;
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cio-ext-detect-'));
        process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
    });
    afterEach(() => {
        if (prevPATHEXT === undefined) delete process.env.PATHEXT; else process.env.PATHEXT = prevPATHEXT;
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    });

    test('detectLocalExecutable finds codex.cmd on PATH and falls back to install candidates', () => {
        const cmd = path.join(dir, 'codex.cmd');
        fs.writeFileSync(cmd, '@echo off\r\nexit /b 0\r\n', 'utf8');
        const r = detectLocalExecutable('codex-cli', { env: { PATH: dir, PATHEXT: '.CMD;.EXE' }, searchPath: true });
        expect(r).toEqual({ path: cmd, source: 'path' });

        const installDir = path.join(dir, 'install');
        fs.mkdirSync(installDir);
        const dshCmd = path.join(installDir, 'dsh.cmd');
        fs.writeFileSync(dshCmd, '@echo off\r\n', 'utf8');
        const r2 = detectLocalExecutable('dsh-acp', { env: { PATH: path.join(dir, 'empty') }, candidates: [dshCmd] });
        expect(r2).toEqual({ path: dshCmd, source: 'install' });
    });

    test('detectLocalBackend saves compatible version path to store but returns no path fields to renderer', async () => {
        const bin = path.join(dir, 'secret-bin-folder', 'codex.cmd');
        fs.mkdirSync(path.dirname(bin), { recursive: true });
        fs.writeFileSync(bin, '@echo off\r\n', 'utf8');
        const savedCalls = [];
        const res = await detectLocalBackend('codex-cli', {
            env: { PATH: path.dirname(bin), PATHEXT: '.CMD;.EXE' },
            readVersion: async () => ({ ok: true, version: '0.147.0' }),
            savePath: (id, p, store) => { savedCalls.push({ id, p, store }); return { ok: true, configured: true, enabled: false }; },
            store: { tag: 'fake-store' }
        });
        expect(savedCalls).toHaveLength(1);
        expect(savedCalls[0].p).toBe(bin);
        expect(res.found).toBe(true);
        expect(res.available).toBe(true);
        expect(res.version).toBe('0.147.0');
        expect(res.enabled).toBe(false);
        expect(JSON.stringify(res)).not.toContain(dir);
        expect(res.path).toBeUndefined();
        expect(res.executablePath).toBeUndefined();
    });

    test('unsupported or unparseable version is NOT saved; missing binary reports found:false', async () => {
        const bin = path.join(dir, 'dsh.cmd');
        fs.writeFileSync(bin, '@echo off\r\n', 'utf8');
        const savedCalls = [];
        const res = await detectLocalBackend('dsh-acp', {
            env: { PATH: dir, PATHEXT: '.CMD;.EXE' },
            readVersion: async () => ({ ok: true, version: '0.1.0' }),
            savePath: (id, p) => { savedCalls.push(p); return { ok: true }; }
        });
        expect(res.found).toBe(true);
        expect(res.available).toBe(false);
        expect(res.reason).toBe('version_too_old');
        expect(savedCalls).toHaveLength(0);

        const miss = await detectLocalBackend('codex-cli', { env: { PATH: path.join(dir, 'nope'), PATHEXT: '.EXE' }, candidates: [] });
        expect(miss.found).toBe(false);
    });
});
