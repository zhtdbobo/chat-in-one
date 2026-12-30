// v2.2 M1: external agent backend process host.
// Spawns one child process per external run, frames stdout as JSONL, bounds
// line size, keeps a stderr ring buffer, enforces timeouts and kills the whole
// process tree. No shell interpolation of user input; the executable path and
// fixed protocol args are the only things passed in.
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const MAX_LINE_BYTES = 8 * 1024 * 1024;
const STDERR_RING_BYTES = 32 * 1024;
const TASKKILL_TIMEOUT_MS = 1500;
const DEFAULT_EXIT_GRACE_MS = 3000;

// Environment allow-list: never forward arbitrary app/test secrets (API keys,
// CHAT_IN_ONE_*). CODEX_HOME is forwarded only when the parent already has it.
const ENV_ALLOW = [
    'PATHEXT', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG',
    'APPDATA', 'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'CODEX_HOME'
];

function buildMinimalEnvironment(source = process.env) {
    const pick = (...names) => {
        for (const name of names) if (source[name] != null) return source[name];
        return undefined;
    };
    const env = {};
    const pathValue = pick('PATH', 'Path');
    if (pathValue != null) env.PATH = pathValue;
    const systemRoot = pick('SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR');
    if (systemRoot != null) { env.SystemRoot = systemRoot; env.windir = systemRoot; }
    const systemDrive = pick('SystemDrive', 'SYSTEMDRIVE');
    if (systemDrive != null) env.SystemDrive = systemDrive;
    for (const key of ENV_ALLOW) {
        if (source[key] != null) env[key] = source[key];
    }
    if (process.platform === 'win32' && systemRoot != null) {
        env.ComSpec = path.win32.join(systemRoot, 'System32', 'cmd.exe');
        // Keep the caller's PATH verbatim (tests pass a fake PATH); only prefix
        // the Windows system dirs when they are missing.
        const parts = String(env.PATH || '').split(';').filter(Boolean);
        const lower = parts.map(part => part.toLowerCase());
        const prefixes = [path.win32.join(systemRoot, 'System32'), systemRoot]
            .filter(dir => !lower.includes(dir.toLowerCase()));
        env.PATH = [...prefixes, ...parts].join(';');
    }
    env.NoDefaultCurrentDirectoryInExePath = '1';
    return env;
}

// Windows .cmd/.bat cannot be spawned directly; wrap them in cmd.exe with
// verbatim quoting (path + args are main-process owned, never user input).
// The whole command line is wrapped in one extra pair of quotes: cmd /s /c
// strips the outermost pair, so without it a quoted path breaks argument
// splitting.
function buildSpawnSpec(executablePath, args = []) {
    const exe = String(executablePath || '');
    const isCmd = /\.(cmd|bat)$/i.test(exe);
    if (process.platform === 'win32' && isCmd) {
        const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
        const comspec = path.win32.join(root, 'System32', 'cmd.exe');
        const quote = value => '"' + String(value).replace(/"/g, '""') + '"';
        const inner = quote(exe) + (args.length ? ' ' + args.map(quote).join(' ') : '');
        return {
            command: comspec,
            args: ['/d', '/s', '/c', '"' + inner + '"'],
            windowsVerbatimArguments: true
        };
    }
    return { command: exe, args: args.slice(), windowsVerbatimArguments: false };
}

function stripAnsi(text) {
    // S5: CSI sequences plus OSC/other escape families and C0 controls except \n.
    return String(text || '')
        .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
        .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

// R8: kill the whole process tree of a spawned child (Windows taskkill /T /F,
// POSIX process-group kill). Shared by processHost.killTree and runCapture's
// timeout path so `--version` probes through cmd.exe never leak grandchildren.
async function killProcessTree(child) {
    const pid = child && child.pid;
    if (!pid) return;
    if (process.platform === 'win32') {
        const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
        const taskkill = path.win32.join(root, 'System32', 'taskkill.exe');
        await new Promise(resolve => {
            let settled = false;
            let timer = null;
            const finish = () => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                resolve();
            };
            let killer;
            try {
                killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            } catch (_) { finish(); return; }
            killer.on('error', finish);
            killer.on('close', finish);
            timer = setTimeout(finish, TASKKILL_TIMEOUT_MS);
        });
        try { child.kill('SIGKILL'); } catch (_) { /* ignore */ }
    } else {
        try { process.kill(-pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (__) { /* ignore */ } }
    }
}

function createProcessHost(options = {}) {
    const executablePath = String(options.executablePath || '');
    if (!executablePath) throw new Error('external_executable_required');
    const spec = buildSpawnSpec(executablePath, Array.isArray(options.args) ? options.args : []);
    const maxLineBytes = Number(options.maxLineBytes) > 0 ? Number(options.maxLineBytes) : MAX_LINE_BYTES;
    const env = options.env && typeof options.env === 'object' ? options.env : buildMinimalEnvironment();
    const child = spawn(spec.command, spec.args, {
        cwd: options.cwd && typeof options.cwd === 'string' ? options.cwd : undefined,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: spec.windowsVerbatimArguments
    });

    let buffer = '';
    let stderrTail = '';
    let killed = false;
    let exitInfo = null;
    let resolveExit;
    const exited = new Promise(resolve => { resolveExit = resolve; });
    const state = { child, pid: child.pid, executablePath, args: spec.args.slice(), envKeys: Object.keys(env).sort() };

    const fail = error => {
        if (typeof options.onError === 'function') {
            try { options.onError(error); } catch (_) { /* ignore */ }
        }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > maxLineBytes && buffer.indexOf('\n') === -1) {
            fail(Object.assign(new Error('external_protocol_line_too_long'), { code: 'external_protocol_line_too_long' }));
            buffer = '';
            killTree();
            return;
        }
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
            const rawLine = buffer.slice(0, index).replace(/\r$/, '');
            buffer = buffer.slice(index + 1);
            if (!rawLine.trim()) continue;
            // R6: an oversized line terminates the run (same as the no-newline
            // path); S3: measure UTF-8 bytes, not UTF-16 code units.
            if (rawLine.length > maxLineBytes || Buffer.byteLength(rawLine, 'utf8') > maxLineBytes) {
                fail(Object.assign(new Error('external_protocol_line_too_long'), { code: 'external_protocol_line_too_long' }));
                killTree();
                return;
            }
            let message;
            try { message = JSON.parse(rawLine); }
            catch (_) {
                if (typeof options.onBadLine === 'function') { try { options.onBadLine(rawLine); } catch (__) { /* ignore */ } }
                continue;
            }
            if (typeof options.onLine === 'function') {
                try { options.onLine(message); } catch (error) { fail(error); }
            }
        }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
        stderrTail = (stderrTail + chunk).slice(-STDERR_RING_BYTES);
        if (typeof options.onStderr === 'function') {
            try { options.onStderr(stripAnsi(chunk)); } catch (_) { /* ignore */ }
        }
    });

    child.on('error', error => {
        fail(error);
        if (!exitInfo) { exitInfo = { code: null, signal: null, error: String(error && error.message || error) }; resolveExit(exitInfo); }
    });
    child.on('exit', (code, signal) => {
        exitInfo = { code, signal: signal || null, killed };
        resolveExit(exitInfo);
    });

    async function killTree() {
        killed = true;
        if (!child.pid) return;
        await killProcessTree(child);
    }

    // Writes one JSONL frame; waits for drain when the pipe is full.
    function writeLine(message) {
        return new Promise((resolve, reject) => {
            if (killed || !child.stdin || child.stdin.destroyed) {
                reject(Object.assign(new Error('external_process_closed'), { code: 'external_process_closed' }));
                return;
            }
            let payload;
            try { payload = JSON.stringify(message) + '\n'; }
            catch (error) { reject(error); return; }
            try {
                const flushed = child.stdin.write(payload, 'utf8', error => { if (error) reject(error); else resolve(); });
                if (flushed === false && typeof child.stdin.once === 'function') {
                    // Backpressure: the write callback still fires after drain.
                }
            } catch (error) { reject(error); }
        });
    }

    async function close(graceMs = DEFAULT_EXIT_GRACE_MS) {
        try { child.stdin.end(); } catch (_) { /* ignore */ }
        let graceTimer = null;
        const timedOut = await Promise.race([
            exited.then(() => false),
            new Promise(resolve => { graceTimer = setTimeout(() => resolve(true), Math.max(0, graceMs)); })
        ]);
        if (graceTimer) clearTimeout(graceTimer);
        if (timedOut) await killTree();
        return exitInfo || { code: null, signal: null, killed };
    }

    return {
        child,
        pid: child.pid,
        envKeys: state.envKeys,
        spawnArgs: state.args,
        writeLine,
        killTree,
        close,
        exited,
        get exitInfo() { return exitInfo; },
        get stderrTail() { return stderrTail; },
        get killed() { return killed; }
    };
}

// Short-lived capture helper for `--version` probes.
function runCapture(executablePath, args = [], options = {}) {
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 5000;
    const spec = buildSpawnSpec(executablePath, args);
    const env = options.env && typeof options.env === 'object' ? options.env : buildMinimalEnvironment();
    return new Promise(resolve => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        let timedOut = false;
        let child;
        const finish = result => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        let timer = null;
        try {
            child = spawn(spec.command, spec.args, {
                cwd: options.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
                windowsVerbatimArguments: spec.windowsVerbatimArguments
            });
        } catch (error) {
            finish({ ok: false, code: 'spawn_failed', error: String(error && error.message || error), stdout: '', stderr: '' });
            return;
        }
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', chunk => { if (stdout.length < 65536) stdout += chunk; });
        child.stderr.on('data', chunk => { if (stderr.length < 65536) stderr += chunk; });
        child.on('error', error => { if (!timedOut) finish({ ok: false, code: 'spawn_failed', error: String(error && error.message || error), stdout, stderr }); });
        child.on('exit', (code, signal) => { if (!timedOut) finish({ ok: code === 0, code: code === 0 ? 'ok' : 'exit', exitCode: code, signal: signal || null, stdout, stderr }); });
        timer = setTimeout(() => {
            // R8: kill the whole tree (a .cmd child is cmd.exe with node/codex
            // underneath), then settle once tree kill completes (bounded by
            // TASKKILL_TIMEOUT_MS inside killProcessTree). Awaiting killProcessTree
            // guarantees the process tree is gone when timeout is reported.
            timedOut = true;
            Promise.resolve()
                .then(() => killProcessTree(child))
                .catch(() => {})
                .then(() => finish({ ok: false, code: 'timeout', error: 'timeout after ' + timeoutMs + 'ms', stdout, stderr }));
        }, timeoutMs);
    });
}

module.exports = {
    MAX_LINE_BYTES,
    STDERR_RING_BYTES,
    DEFAULT_EXIT_GRACE_MS,
    buildMinimalEnvironment,
    buildSpawnSpec,
    stripAnsi,
    killProcessTree,
    createProcessHost,
    runCapture
};
