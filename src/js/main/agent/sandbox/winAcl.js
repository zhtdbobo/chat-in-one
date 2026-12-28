// v2.3 M4: Windows sandbox helper resolution / compilation.
// The helper source (windows-acl-run.cs) lives in the repository; it is
// compiled on first use with the system .NET Framework csc.exe into a temp
// directory (never inside the app asar). Any failure is fail-closed: callers
// get an error with code SANDBOX_UNAVAILABLE and must not spawn the command.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { TextDecoder } = require('node:util');

const HELPER_NAME = 'windows-acl-run.exe';
const HELPER_MANIFEST_NAME = 'windows-acl-run.manifest.json';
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

function defaultHelperDir() {
    try {
        const { app } = require('electron');
        if (app && typeof app.getPath === 'function') {
            const userData = app.getPath('userData');
            if (userData) return path.join(userData, 'sandbox-helper');
        }
    } catch (_) { /* not running under Electron (unit tests) */ }
    return path.join(os.tmpdir(), 'chat-in-one-sandbox-helper');
}

function helperDir() {
    // V23-1: the directory override follows the same packaged-build boundary
    // as CHAT_IN_ONE_SANDBOX_HELPER. Packaged builds always use the fixed
    // directory under userData; an env var cannot redirect the helper.
    if (envOverrideAllowed() && process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR) {
        return process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR;
    }
    return defaultHelperDir();
}

function helperExePath() {
    return path.join(helperDir(), HELPER_NAME);
}

function helperManifestPath() {
    return path.join(helperDir(), HELPER_MANIFEST_NAME);
}

function resolveOverride() {
    if (!envOverrideAllowed()) return null;
    const override = process.env.CHAT_IN_ONE_SANDBOX_HELPER;
    if (!override) return null;
    return override;
}

function fileSha256(file) {
    try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
    catch (_) { return ''; }
}

function readHelperManifest() {
    try {
        const parsed = JSON.parse(fs.readFileSync(helperManifestPath(), 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        return parsed;
    } catch (_) {
        return null;
    }
}

// V23-1: verify the compiled helper against its manifest — size + sha256 of
// the exe and the sha256 of the current source. mtime alone is not a trust
// boundary; a tampered/replaced exe is rejected (and recompiled).
function verifyHelperIntegrity(exePath, sourcePath) {
    const exe = exePath || helperExePath();
    const source = sourcePath || helperSourcePath();
    let stat;
    try { stat = fs.statSync(exe); } catch (_) { return { ok: false, reason: 'missing' }; }
    if (!stat.isFile() || stat.size <= 0) return { ok: false, reason: 'not_a_file' };
    const manifest = readHelperManifest();
    if (!manifest || typeof manifest.sha256 !== 'string' || typeof manifest.sourceSha256 !== 'string') {
        return { ok: false, reason: 'manifest_missing' };
    }
    if (Number(manifest.size) !== stat.size) return { ok: false, reason: 'size_mismatch' };
    if (manifest.sha256 !== fileSha256(exe)) return { ok: false, reason: 'sha256_mismatch' };
    if (manifest.sourceSha256 !== fileSha256(source)) return { ok: false, reason: 'source_changed' };
    return { ok: true };
}

function writeHelperManifest(exePath, sourcePath) {
    const stat = fs.statSync(exePath);
    const manifest = {
        version: 1,
        size: stat.size,
        sha256: fileSha256(exePath),
        sourceSha256: fileSha256(sourcePath)
    };
    const target = helperManifestPath();
    const temp = target + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(manifest), 'utf8');
    fs.renameSync(temp, target);
    return manifest;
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

// csc.exe on localized Windows emits diagnostics in the ANSI codepage (e.g.
// GBK on Chinese systems) unless /utf8output is honored. Collect raw Buffers
// (avoiding multibyte splits across chunks) and decode UTF-8 -> GBK -> utf8.
function decodeProcessOutput(buffer) {
    if (!buffer || !buffer.length) return '';
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch (_) { /* not UTF-8 */ }
    try { return new TextDecoder('gbk').decode(buffer); } catch (_) { /* ICU fallback */ }
    return buffer.toString('utf8');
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
        const stdoutChunks = [];
        const stderrChunks = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            try { child.kill('SIGKILL'); } catch (_) {}
            reject(new Error('命令执行超时（' + timeoutMs + 'ms）'));
        }, Math.max(1000, Number(timeoutMs) || COMPILE_TIMEOUT_MS));
        child.stdout?.on('data', chunk => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (stdoutBytes < 65536) { stdoutChunks.push(buf); stdoutBytes += buf.length; }
        });
        child.stderr?.on('data', chunk => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (stderrBytes < 65536) { stderrChunks.push(buf); stderrBytes += buf.length; }
        });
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
            resolve({
                code: typeof code === 'number' ? code : 1,
                stdout: decodeProcessOutput(Buffer.concat(stdoutChunks)),
                stderr: decodeProcessOutput(Buffer.concat(stderrChunks))
            });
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
    // Packaged builds keep sources inside app.asar. Electron's fs can read
    // inside asar, but external csc.exe cannot — never pass an app.asar path
    // to csc (it fails with CS2001). Materialize the source to a real file.
    const tempSource = path.join(dir, HELPER_NAME + '.' + process.pid + '.' + Date.now() + '.tmp.cs');
    let result;
    try {
        fs.writeFileSync(tempSource, fs.readFileSync(source));
        result = await runProcess(csc, ['/nologo', '/utf8output', '/optimize+', '/target:exe', '/out:' + temp, tempSource], COMPILE_TIMEOUT_MS);
    } catch (error) {
        try { fs.rmSync(temp, { force: true }); } catch (_) {}
        throw sandboxUnavailable('编译 Windows 沙箱 helper 失败：' + (error?.message || error));
    } finally {
        try { fs.rmSync(tempSource, { force: true }); } catch (_) {}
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
    try {
        writeHelperManifest(target, source);
    } catch (error) {
        throw sandboxUnavailable('无法写入沙箱 helper 完整性清单：' + (error?.message || error));
    }
    return target;
}

function isFresh(exe, source) {
    return verifyHelperIntegrity(exe, source).ok;
}

// G1: separate "prepared" (a verified helper exists right now) from
// "compilable" (source + csc present, but a compile can still fail). Only
// "prepared" may be used as a claim of current enforcement.
function helperAvailability() {
    if (process.platform !== 'win32') return { prepared: false, compilable: false, overridden: false };
    try {
        const override = resolveOverride();
        if (override) {
            // An explicit override is authoritative: no silent fallback to csc.
            return { prepared: fs.existsSync(override), compilable: false, overridden: true };
        }
        const source = helperSourcePath();
        if (!fs.existsSync(source)) return { prepared: false, compilable: false, overridden: false };
        const prepared = verifyHelperIntegrity(helperExePath(), source).ok;
        return { prepared, compilable: !!findCsc(), overridden: false };
    } catch (_) {
        return { prepared: false, compilable: false, overridden: false };
    }
}

function preparedHelperAvailable() {
    return helperAvailability().prepared;
}

function canCompileHelper() {
    return helperAvailability().compilable;
}

// Back-compat name: true when a verified helper exists OR one could be
// compiled (projection only; never a claim of current enforcement).
function probeHelperAvailable() {
    const availability = helperAvailability();
    return availability.prepared || availability.compilable;
}

// Resolve (and if needed compile) the helper executable. Cached per process.
function ensureHelper() {
    if (helperPromise) return helperPromise;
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
    helperManifestPath,
    fileSha256,
    verifyHelperIntegrity,
    findCsc,
    decodeProcessOutput,
    envOverrideAllowed,
    resolveOverride,
    ensureHelper,
    helperAvailability,
    preparedHelperAvailable,
    canCompileHelper,
    probeHelperAvailable,
    runHelper,
    resetHelperCacheForTests
};
