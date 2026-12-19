// v2.3 M4: Windows sandbox helper resolution / compilation.
// The helper source (windows-acl-run.cs) lives in the repository; it is
// compiled on first use with the system .NET Framework csc.exe into a temp
// directory (never inside the app asar). Any failure is fail-closed: callers
// get an error with code SANDBOX_UNAVAILABLE and must not spawn the command.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const HELPER_NAME = 'windows-acl-run.exe';
const COMPILE_TIMEOUT_MS = 60000;

let helperPromise = null;

function sandboxUnavailable(message) {
    const error = new Error(message || 'Windows 沙箱 helper 不可用');
    error.code = 'SANDBOX_UNAVAILABLE';
    return error;
}

// Packaged builds ignore env overrides (same boundary as the Codex probe):
// an attacker-controlled env var must not replace the sandbox helper.
function envOverrideAllowed() {
    try {
        const { app } = require('electron');
        if (app && app.isPackaged === true) return false;
    } catch (_) { /* not running under Electron (unit tests) */ }
    return true;
}

function helperSourcePath() {
    return path.join(__dirname, 'helper', 'windows-acl-run.cs');
}

function helperDir() {
    const dir = process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR
        || path.join(os.tmpdir(), 'chat-in-one-sandbox-helper');
    return dir;
}

function helperExePath() {
    return path.join(helperDir(), HELPER_NAME);
}

function resolveOverride() {
    if (!envOverrideAllowed()) return null;
    const override = process.env.CHAT_IN_ONE_SANDBOX_HELPER;
    if (!override) return null;
    return override;
}

function findCsc() {
    const roots = [
        process.env.SystemRoot || process.env.windir || 'C:\\Windows'
    ];
    const rels = [
        ['Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'],
        ['Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe']
    ];
    for (const root of roots) {
        for (const rel of rels) {
            const candidate = path.join(root, ...rel);
            try { if (fs.existsSync(candidate)) return candidate; } catch (_) { /* next */ }
        }
    }
    return '';
}

function runProcess(exe, args, timeoutMs) {
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (error) {
            reject(error);
            return;
        }
        let stdout = '';
        let stderr = '';
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { child.kill('SIGKILL'); } catch (_) {}
            reject(new Error('命令执行超时（' + timeoutMs + 'ms）'));
        }, Math.max(1000, Number(timeoutMs) || COMPILE_TIMEOUT_MS));
        child.stdout?.on('data', chunk => { if (stdout.length < 65536) stdout += String(chunk); });
        child.stderr?.on('data', chunk => { if (stderr.length < 65536) stderr += String(chunk); });
        child.on('error', error => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        });
        child.on('close', code => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code: typeof code === 'number' ? code : 1, stdout, stderr });
        });
    });
}

async function compileHelper() {
    const source = helperSourcePath();
    if (!fs.existsSync(source)) throw sandboxUnavailable('缺少沙箱 helper 源码：' + source);
    const csc = findCsc();
    if (!csc) throw sandboxUnavailable('找不到 .NET Framework csc.exe，无法编译 Windows 沙箱 helper');
    const dir = helperDir();
    try { fs.mkdirSync(dir, { recursive: true }); } catch (error) {
        throw sandboxUnavailable('无法创建沙箱 helper 目录：' + (error?.message || error));
    }
    const target = helperExePath();
    const temp = path.join(dir, HELPER_NAME + '.' + process.pid + '.' + Date.now() + '.tmp.exe');
    let result;
    try {
        result = await runProcess(csc, ['/nologo', '/optimize+', '/target:exe', '/out:' + temp, source], COMPILE_TIMEOUT_MS);
    } catch (error) {
        throw sandboxUnavailable('编译 Windows 沙箱 helper 失败：' + (error?.message || error));
    }
    if (result.code !== 0 || !fs.existsSync(temp)) {
        try { fs.rmSync(temp, { force: true }); } catch (_) {}
        const detail = (result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(0, 3).join(' ').slice(0, 400);
        throw sandboxUnavailable('编译 Windows 沙箱 helper 失败：' + (detail || ('csc 退出码 ' + result.code)));
    }
    try {
        fs.renameSync(temp, target);
    } catch (error) {
        // Another process may have produced the helper concurrently.
        try { fs.rmSync(temp, { force: true }); } catch (_) {}
        if (!fs.existsSync(target)) throw sandboxUnavailable('无法写入沙箱 helper：' + (error?.message || error));
    }
    return target;
}

function isFresh(exe, source) {
    try {
        const exeStat = fs.statSync(exe);
        const srcStat = fs.statSync(source);
        return exeStat.isFile() && exeStat.size > 0 && exeStat.mtimeMs >= srcStat.mtimeMs;
    } catch (_) {
        return false;
    }
}

// Cheap synchronous availability probe for the run-level projection (no
// compile, no await): source exists and either a fresh exe or csc is present.
function probeHelperAvailable() {
    if (process.platform !== 'win32') return false;
    try {
        const override = resolveOverride();
        if (override) return fs.existsSync(override);
        const source = helperSourcePath();
        if (!fs.existsSync(source)) return false;
        if (isFresh(helperExePath(), source)) return true;
        return !!findCsc();
    } catch (_) {
        return false;
    }
}

// Resolve (and if needed compile) the helper executable. Cached per process.
function ensureHelper() {
    if (process.env.CIO_SBX_DEBUG) console.error('[sbx-dbg] ensureHelper enter cached=', !!helperPromise);
    if (helperPromise) return helperPromise;
    if (process.env.CIO_SBX_DEBUG) console.error('[sbx-dbg] ensureHelper creating');
    helperPromise = (async () => {
        if (process.platform !== 'win32') throw sandboxUnavailable('当前平台没有可用的 Windows 沙箱后端');
        const override = resolveOverride();
        if (override) {
            if (!fs.existsSync(override)) throw sandboxUnavailable('CHAT_IN_ONE_SANDBOX_HELPER 指向的文件不存在');
            return override;
        }
        const source = helperSourcePath();
        const target = helperExePath();
        if (isFresh(target, source)) return target;
        return compileHelper();
    })();
    // A failed attempt must not poison later retries (e.g. transient csc lock).
    helperPromise.catch(() => { helperPromise = null; });
    return helperPromise;
}

function resetHelperCacheForTests() {
    helperPromise = null;
}

// Run the helper in a one-shot administrative mode (--check / --cleanup).
async function runHelper(exePath, args, timeoutMs) {
    return runProcess(exePath, args, timeoutMs || 15000);
}

module.exports = {
    HELPER_NAME,
    COMPILE_TIMEOUT_MS,
    helperSourcePath,
    helperDir,
    helperExePath,
    findCsc,
    envOverrideAllowed,
    ensureHelper,
    probeHelperAvailable,
    runHelper,
    resetHelperCacheForTests
};
