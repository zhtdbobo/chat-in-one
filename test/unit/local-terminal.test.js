'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stripAnsi, parseCdCommand, runLocalCommandCore, stopLocalCommand } = require('../../src/js/main/localTerminal');

describe('local terminal core runner', () => {
    test('stripAnsi removes escape codes and normalizes newlines', () => {
        expect(stripAnsi('\x1b[32mhello\x1b[0m\r\nworld\r')).toBe('hello\nworld\n');
    });

    test('parseCdCommand handles cd, /d flag and quoted paths', () => {
        expect(parseCdCommand('cd')).toEqual({ isCd: true, target: '.' });
        expect(parseCdCommand('cd /d "D:\\my dir"')).toEqual({ isCd: true, target: 'D:\\my dir' });
        expect(parseCdCommand('dir /b')).toEqual({ isCd: false });
    });

    test('executes simple command in base cwd and tracks cd per session', async () => {
        const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'term-a-'));
        const dirB = path.join(dirA, 'sub');
        fs.mkdirSync(dirB);
        const key = 'test-session-' + Date.now();

        const cdRes = await runLocalCommandCore({ command: 'cd sub', baseCwd: dirA, sessionKey: key });
        expect(cdRes.ok).toBe(true);
        expect(path.resolve(cdRes.cwd)).toBe(path.resolve(dirB));

        const badCd = await runLocalCommandCore({ command: 'cd no-such-sub-dir-xyz', baseCwd: dirA, sessionKey: key });
        expect(badCd.code).toBe(1);
        expect(path.resolve(badCd.cwd)).toBe(path.resolve(dirB));

        const nodeCmd = process.platform === 'win32'
            ? 'node -e "console.log(process.cwd())"'
            : 'node -e "console.log(process.cwd())"';
        const run = await runLocalCommandCore({ command: nodeCmd, baseCwd: dirA, sessionKey: key });
        expect(run.ok).toBe(true);
        expect(run.code).toBe(0);
        expect(path.resolve(run.output.trim())).toBe(path.resolve(dirB));

        const fail = await runLocalCommandCore({ command: 'exit 7', baseCwd: dirA, sessionKey: key });
        expect(fail.code).toBe(7);
    }, 20000);

    test('busy session rejects concurrent run and stop returns without crash', async () => {
        const key = 'busy-session-' + Date.now();
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'term-busy-'));
        const p1 = runLocalCommandCore({
            command: process.platform === 'win32' ? 'ping -n 5 127.0.0.1 > nul' : 'sleep 3',
            baseCwd: base, sessionKey: key, timeoutMs: 10000
        });
        await new Promise(r => setTimeout(r, 300));
        const second = await runLocalCommandCore({ command: 'echo x', baseCwd: base, sessionKey: key });
        expect(second.ok).toBe(false);
        expect(second.code).toBe('terminal_busy');
        const stopped = stopLocalCommand(key);
        expect(stopped.stopped).toBe(true);
        const first = await p1;
        expect(first.stopped).toBe(true);
    }, 15000);
});
