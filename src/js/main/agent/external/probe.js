// v2.2 M1: external backend probe — executable discovery, `--version` parsing
// and a 60s in-memory cache. Read-only: probing never enables a backend and
// never writes settings.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runCapture } = require('./processHost');
const registry = require('./backendRegistry');

const CACHE_TTL_MS = 60 * 1000;
const PROBE_TIMEOUT_MS = 5000;
const VERSION_RE = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/;
const EXECUTABLE_EXTENSIONS = ['.exe', '.cmd', '.bat'];

let cache = new Map();

function clearProbeCache() { cache = new Map(); }

function cacheKey(backendId, executablePath) {
    return backendId + '\0' + String(executablePath || '');
}

function parseVersion(output) {
    const match = VERSION_RE.exec(String(output || ''));
    return match ? match[1] : null;
}

function isFileExecutable(candidate) {
    if (typeof candidate !== 'string' || !candidate) return false;
    try {
        const stat = fs.statSync(candidate);
        return stat.isFile();
    } catch (_) {
        return false;
    }
}

// PATH lookup honouring PATHEXT (Windows) — returns an absolute path or null.
function findOnPath(names, sourceEnv = process.env) {
    const rawPath = sourceEnv.PATH || sourceEnv.Path || '';
    const dirs = String(rawPath).split(path.delimiter).filter(Boolean);
    const exts = process.platform === 'win32'
        ? String(sourceEnv.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
        : [''];
    for (const dir of dirs) {
        if (!path.isAbsolute(dir)) continue;
        for (const name of names) {
            for (const ext of exts) {
                const extList = process.platform === 'win32' && ext !== ext.toLowerCase() ? [ext.toLowerCase(), ext] : [ext];
                for (const e of extList) {
                    const candidate = path.join(dir, name + e);
                    if (path.isAbsolute(candidate) && isFileExecutable(candidate)) return candidate;
                }
            }
        }
    }
    return null;
}

function commonInstallCandidates(backendId = registry.CODEX_CLI) {
    if (process.platform !== 'win32') return [];
    const out = [];
    if (backendId === registry.DSH_ACP) {
        // DSH desktop installs the CLI launcher under its resources runtime.
        for (const base of [process.env.LOCALAPPDATA, process.env.APPDATA]) {
            if (!base) continue;
            out.push(path.win32.join(base, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
            out.push(path.win32.join(base, 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
        }
        return out;
    }
    for (const base of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
        if (!base) continue;
        out.push(path.win32.join(base, 'npm', 'codex.cmd'));
        out.push(path.win32.join(base, 'npm', 'codex.exe'));
    }
    if (process.env.LOCALAPPDATA) {
        out.push(path.win32.join(process.env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'codex.exe'));
        out.push(path.win32.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'codex.exe'));
    }
    if (process.env.USERPROFILE) out.push(path.win32.join(process.env.USERPROFILE, '.local', 'bin', 'codex.exe'));
    if (process.env.npm_config_prefix) out.push(path.win32.join(process.env.npm_config_prefix, 'codex.cmd'));
    return out;
}

// v2.3 M5: settings key and executable name per backend.
function settingsKeyFor(backendId) {
    return backendId === registry.DSH_ACP ? 'dshAcp' : 'codexCli';
}

function engineNameFor(backendId) {
    return backendId === registry.DSH_ACP ? 'dsh' : 'codex';
}

function envOverrideFor(backendId) {
    return backendId === registry.DSH_ACP ? process.env.CHAT_IN_ONE_DSH_BIN : process.env.CHAT_IN_ONE_CODEX_BIN;
}

// R4/L7: CHAT_IN_ONE_CODEX_BIN is a dev/test override only. Packaged builds
// ignore it unless the explicit test/smoke switch is set (arch §2.2).
function envOverrideAllowed() {
    try {
        const electron = require('electron');
        const app = electron && electron.app;
        if (app && app.isPackaged === true) return process.env.CHAT_IN_ONE_CODEX_TEST_SMOKE === '1';
    } catch (_) { /* not running inside Electron (unit tests, CLI) */ }
    return true;
}

function resolveAllowEnv(options = {}) {
    if (options.allowEnv !== undefined) return options.allowEnv !== false;
    return envOverrideAllowed();
}

// R5: probing must not spawn a binary the user never configured. Only the
// explicit configured path is probed unless the caller opts into discovery
// (`requireConfigured: false`).
function isConfiguredEngine(settings, backendId = registry.CODEX_CLI) {
    const key = settingsKeyFor(backendId);
    const entry = settings && settings[key] && typeof settings[key] === 'object' ? settings[key] : {};
    return typeof entry.executablePath === 'string' && !!entry.executablePath;
}

// Discovery order: configured path → CHAT_IN_ONE_<ENGINE>_BIN (non-packaged only)
// → PATH → common install locations. Returns { path, source } or { path: null }.
function discoverExecutable(backendId, options = {}) {
    const settings = options.settings && typeof options.settings === 'object' ? options.settings : {};
    const settingsKey = settingsKeyFor(backendId);
    const entry = settings[settingsKey] && typeof settings[settingsKey] === 'object' ? settings[settingsKey] : {};
    const envOverride = options.envOverride !== undefined ? options.envOverride : envOverrideFor(backendId);
    const allowEnv = resolveAllowEnv(options);
    if (typeof entry.executablePath === 'string' && entry.executablePath) {
        if (isFileExecutable(entry.executablePath)) return { path: entry.executablePath, source: 'configured' };
        // An explicitly configured but unusable path is reported as configured
        // (reason not_found) instead of silently falling back to another binary.
        return { path: null, source: 'configured', configuredPathInvalid: true };
    }
    if (allowEnv && typeof envOverride === 'string' && envOverride && isFileExecutable(envOverride)) {
        return { path: envOverride, source: 'env' };
    }
    if (options.searchPath !== false) {
        const fromPath = findOnPath([engineNameFor(backendId)], options.env || process.env);
        if (fromPath) return { path: fromPath, source: 'path' };
        for (const candidate of commonInstallCandidates(backendId)) {
            if (isFileExecutable(candidate)) return { path: candidate, source: 'install' };
        }
    }
    return { path: null, source: null };
}

async function readVersion(executablePath, options = {}) {
    // Optional extra environment (tests/dev only): merged over the minimal
    // allow-list so a fake binary can select its behaviour without inheriting
    // any app secret.
    let env = options.env;
    if (options.extraEnv && typeof options.extraEnv === 'object') {
        const base = env && typeof env === 'object' ? env : require('./processHost').buildMinimalEnvironment();
        env = { ...base, ...options.extraEnv };
    }
    const result = await runCapture(executablePath, ['--version'], {
        timeoutMs: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : PROBE_TIMEOUT_MS,
        env
    });
    if (!result.ok) {
        return { ok: false, code: result.code === 'timeout' ? 'probe_timeout' : 'probe_failed', error: result.error || result.stderr || 'probe failed' };
    }
    const version = parseVersion(result.stdout) || parseVersion(result.stderr);
    if (!version) return { ok: false, code: 'probe_failed', error: '无法从 --version 输出解析版本号' };
    return { ok: true, version, raw: String(result.stdout || '').trim().slice(0, 200) };
}

// Full probe for one backend. `options.settings` is the main-process
// settings.externalEngines segment (never sent to the renderer).
async function probeExternalBackend(backendId, options = {}) {
    const backend = registry.getBackend(backendId);
    if (!backend) return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
    const settings = options.settings && typeof options.settings === 'object' ? options.settings : {};
    const settingsKey = settingsKeyFor(backendId);
    const entry = settings[settingsKey] && typeof settings[settingsKey] === 'object' ? settings[settingsKey] : {};
    const configured = typeof entry.executablePath === 'string' && !!entry.executablePath;
    const enabled = entry.enabled === true;
    const base = {
        backendId: backend.id, id: backend.id, name: backend.name,
        configured, enabled, protocol: backend.protocol, minVersion: backend.minVersion,
        level: backend.level, capabilities: { ...backend.capabilities }
    };
    const noCache = options.noCache === true;
    // R5: never spawn an unconfigured binary from probe/list/test. Callers that
    // intentionally run discovery (dev CLI) must pass `requireConfigured:false`.
    if (options.requireConfigured !== false && !configured) {
        return { ...base, available: false, version: null, reason: 'not_configured' };
    }
    const discovered = discoverExecutable(backendId, {
        settings,
        envOverride: options.envOverride,
        allowEnv: resolveAllowEnv(options),
        searchPath: options.searchPath,
        env: options.env
    });
    if (!discovered.path) {
        return { ...base, available: false, version: null, reason: discovered.configuredPathInvalid || configured ? 'not_found' : 'not_configured' };
    }
    const key = cacheKey(backendId, discovered.path);
    const now = Date.now();
    if (!noCache) {
        const hit = cache.get(key);
        if (hit && now - hit.at < CACHE_TTL_MS) {
            return { ...base, ...hit.value, configured, enabled, cached: true };
        }
    }
    const versionInfo = await readVersion(discovered.path, { timeoutMs: options.timeoutMs, env: options.env, extraEnv: options.extraEnv });
    let value;
    if (!versionInfo.ok) {
        value = { available: false, version: null, reason: versionInfo.code, detail: String(versionInfo.error || '').slice(0, 300) };
    } else if (!registry.isVersionSupportedFor(backendId, versionInfo.version)) {
        value = { available: false, version: versionInfo.version, reason: 'version_too_old' };
    } else {
        value = {
            available: true, version: versionInfo.version, reason: null,
            versionUnverified: registry.isVersionUnverifiedFor(backendId, versionInfo.version)
        };
    }
    cache.set(key, { at: now, value });
    return { ...base, ...value, configured, enabled, cached: false };
}

// Fresh local scan for user-initiated auto-detection (button click in settings).
// Scans PATH then common install dirs — does not use env overrides and does not
// require a pre-existing configured path. Returns { path, source } or { path: null }.
function detectLocalExecutable(backendId, options = {}) {
    const searchPath = options.searchPath !== false;
    if (searchPath) {
        const fromPath = findOnPath([engineNameFor(backendId)], options.env || process.env);
        if (fromPath) return { path: fromPath, source: 'path' };
        const candidates = options.candidates || commonInstallCandidates(backendId);
        for (const candidate of candidates) {
            if (isFileExecutable(candidate)) return { path: candidate, source: 'install' };
        }
    }
    return { path: null, source: null };
}

// Explicit user-triggered auto-detect + read-only `--version` check + save path
// into main-process settings. Never enables the backend implicitly and NEVER
// returns the executable path to callers/renderer (path-free projection).
async function detectLocalBackend(backendId, options = {}) {
    const backend = registry.getBackend(backendId);
    if (!backend) return { ok: false, backendId, found: false, error: '未知的外部引擎' };
    const found = detectLocalExecutable(backendId, options);
    if (!found.path) return { ok: true, backendId, id: backendId, name: backend.name, found: false, source: null };
    const candidate = found.path;
    const allowedExt = ['.exe', '.cmd', '.bat'];
    const extOk = process.platform !== 'win32' || allowedExt.includes(path.extname(candidate).toLowerCase());
    if (!path.isAbsolute(candidate) || !extOk || !isFileExecutable(candidate)) {
        return { ok: true, backendId, id: backendId, name: backend.name, found: false, source: found.source };
    }
    const readVersionFn = options.readVersion || readVersion;
    const versionInfo = await readVersionFn(candidate, { timeoutMs: options.timeoutMs || PROBE_TIMEOUT_MS, env: options.env });
    const supported = versionInfo.ok && registry.isVersionSupportedFor(backendId, versionInfo.version);
    const versionSupportedReason = !versionInfo.ok
        ? versionInfo.code
        : (supported ? null : 'version_too_old');
    let savedEnabled = false;
    if (supported) {
        clearProbeCache();
        const savePath = options.savePath || ((id, p, storeOverride) => require('../../store').setExternalEnginePath(id, p, storeOverride));
        const saved = savePath(backendId, candidate, options.store);
        savedEnabled = saved && saved.enabled === true;
    }
    // IMPORTANT: return only whitelisted non-path fields (no executablePath).
    return {
        ok: true, backendId, id: backendId, name: backend.name,
        found: true, source: found.source, configured: supported,
        available: supported, version: supported ? versionInfo.version : (versionInfo.version || null),
        minVersion: backend.minVersion, enabled: savedEnabled, reason: versionSupportedReason
    };
}

module.exports = {
    CACHE_TTL_MS,
    PROBE_TIMEOUT_MS,
    clearProbeCache,
    parseVersion,
    findOnPath,
    discoverExecutable,
    detectLocalExecutable,
    detectLocalBackend,
    commonInstallCandidates,
    envOverrideAllowed,
    resolveAllowEnv,
    isConfiguredEngine,
    readVersion,
    probeExternalBackend
};
