'use strict';
// Local terminal runner for the right-panel 命令行 sheet.
// User-initiated only: invoked through handleTrusted from the main window input,
// runs in the resolved workspace cwd (tracked per session for cd commands),
// kills process trees on stop/timeout and strips ANSI escape sequences.
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MAX_OUTPUT_CHARS = 400000;
const DEFAULT_TIMEOUT_MS = 60000;
const activeRuns = new Map(); // sessionKey -> { child, killedByUser, timedOut }
const sessionCwds = new Map(); // sessionKey -> cwd

function stripAnsi(value) {
    return String(value == null ? '' : value)
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
        .replace(/\x1b\[[0-?]*[ -\/]*[@-~]/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
}

function parseCdCommand(command) {
    const raw = String(command || '').trim();
    const match = /^cd(?:\s+\/d)?(?:\s+(.*))?$/i.exec(raw);
    if (!match) return { isCd: false };
    let target = String(match[1] || '').trim();
    if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) {
        target = target.slice(1, -1);
    }
    return { isCd: true, target: target || '.' };
}

function killTree(child) {
    if (!child || child.killed || !child.pid) return;
    if (process.platform === 'win32') {
        try {
            execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
        } catch (_) {}
    } else {
        try { child.kill('SIGKILL'); } catch (_) {}
    }
}

function stopLocalCommand(sessionKey) {
    const key = String(sessionKey || 'default');
    const entry = activeRuns.get(key);
    if (!entry) return { ok: true, stopped: false };
    entry.killedByUser = true;
    killTree(entry.child);
    return { ok: true, stopped: true };
}

function resetSessionCwd(sessionKey) {
    const key = String(sessionKey || 'default');
    sessionCwds.delete(key);
    return { ok: true };
}

function runLocalCommandCore(options = {}) {
    const command = String(options.command == null ? '' : options.command).trim();
    const baseCwd = typeof options.baseCwd === 'string' && options.baseCwd ? options.baseCwd : process.cwd();
    const key = String(options.sessionKey || 'default');
    if (!command) return Promise.resolve({ ok: false, code: 0, error: '命令不能为空' });
    if (command.includes('\0') || command.length > 8000) {
        return Promise.resolve({ ok: false, code: 1, error: '命令包含非法字符或长度超限' });
    }
    if (activeRuns.has(key)) {
        return Promise.resolve({ ok: false, code: 'terminal_busy', error: '上一条命令仍在执行' });
    }
    let cwd = sessionCwds.get(key) || baseCwd;
    try {
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) cwd = baseCwd;
    } catch (_) { cwd = baseCwd; }

    const cd = parseCdCommand(command);
    if (cd.isCd) {
        const target = path.resolve(cwd, cd.target);
        try {
            if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
                return Promise.resolve({ ok: true, code: 1, cwd, cdFailed: true, output: '系统找不到指定的路径：' + target + '\n' });
            }
        } catch (err) {
            return Promise.resolve({ ok: true, code: 1, cwd, cdFailed: true, output: String(err && err.message || err) + '\n' });
        }
        sessionCwds.set(key, target);
        return Promise.resolve({ ok: true, code: 0, cwd: target, cdOnly: true, output: '' });
    }
    sessionCwds.set(key, cwd);
    const timeoutMs = Math.min(120000, Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS));

    return new Promise(resolve => {
        const startedAt = Date.now();
        let parts = [];
        let chars = 0;
        let truncated = false;
        const entry = { child: null, killedByUser: false, timedOut: false };
        const append = text => {
            if (!text) return;
            parts.push(text);
            chars += text.length;
            while (chars > MAX_OUTPUT_CHARS && parts.length > 1) {
                const removed = parts.shift();
                chars -= removed.length;
                truncated = true;
            }
        };

        let child;
        try {
            child = spawn(command, {
                cwd,
                shell: true,
                windowsHide: true,
                env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
            });
        } catch (err) {
            resolve({ ok: false, code: -1, error: String(err && err.message || err), output: '', cwd });
            return;
        }
        entry.child = child;
        activeRuns.set(key, entry);
        if (child.stdout) child.stdout.setEncoding('utf8');
        if (child.stderr) child.stderr.setEncoding('utf8');
        if (child.stdout) child.stdout.on('data', chunk => append(stripAnsi(chunk)));
        if (child.stderr) child.stderr.on('data', chunk => append(stripAnsi(chunk)));

        const timer = setTimeout(() => {
            entry.timedOut = true;
            killTree(child);
        }, timeoutMs);

        let settled = false;
        let exitDrainTimer = null;
        const finish = (code, spawnError) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (exitDrainTimer) clearTimeout(exitDrainTimer);
            if (activeRuns.get(key) === entry) activeRuns.delete(key);
            let out = parts.join('');
            if (truncated) out = '[输出过长，已省略较早内容]\n' + out;
            if (entry.timedOut) out += (out && !out.endsWith('\n') ? '\n' : '') + '[命令超时已终止]\n';
            else if (entry.killedByUser) out += (out && !out.endsWith('\n') ? '\n' : '') + '[已手动停止]\n';
            if (spawnError) out += String(spawnError.message || spawnError);
            resolve({
                ok: !spawnError,
                code: typeof code === 'number' ? code : -1,
                cwd,
                output: out,
                durationMs: Date.now() - startedAt,
                timedOut: entry.timedOut,
                stopped: entry.killedByUser,
                ...(spawnError ? { error: String(spawnError.message || spawnError) } : {})
            });
        };
        child.on('error', err => finish(-1, err));
        child.on('exit', (code, signal) => {
            // Process exited: do not wait indefinitely on stdio pipe handles that
            // may be held open by grandchildren; flush briefly then settle.
            if (exitDrainTimer || settled) return;
            exitDrainTimer = setTimeout(() => finish(code, null), 150);
        });
        child.on('close', code => finish(code, null));
    });
}

function registerLocalTerminalIpc(handleTrusted, resolveWorkspacePath) {
    const sessionKeyFor = payload => {
        const wsId = typeof payload?.workspaceId === 'string' && payload.workspaceId ? payload.workspaceId : 'ws-default';
        const sub = typeof payload?.sessionId === 'string' ? payload.sessionId.slice(0, 40) : 'main';
        return wsId + ':' + sub;
    };
    handleTrusted('local-terminal-run', (event, payload = {}) => {
        const cwd = resolveWorkspacePath(payload.workspaceId);
        if (!cwd) return { ok: false, code: 'workspace_unavailable', error: '请先选择可用工作区' };
        return runLocalCommandCore({
            command: payload.command,
            baseCwd: cwd,
            sessionKey: sessionKeyFor(payload),
            timeoutMs: payload.timeoutMs
        });
    });
    handleTrusted('local-terminal-stop', (event, payload = {}) => stopLocalCommand(sessionKeyFor(payload)));
    handleTrusted('local-terminal-reset-cwd', (event, payload = {}) => resetSessionCwd(sessionKeyFor(payload)));
}

module.exports = {
    stripAnsi, parseCdCommand, runLocalCommandCore, stopLocalCommand, resetSessionCwd, registerLocalTerminalIpc
};
