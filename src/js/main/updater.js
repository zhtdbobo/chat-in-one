const { app } = require('electron');

let autoUpdater = null;
let updateSource = 'proxy';
let checkingWithFallback = false;
let suppressUpdaterEvents = false;
let inFlightPublicCheck = null;

// Both feeds use `generic` (latest.yml only, no GitHub API / atom feed round-trips).
// Proxy mirror is primary so users without a proxy get fast checks by default.
const UPDATE_FEEDS = {
    proxy: {
        provider: 'generic',
        url: 'https://gh-proxy.com/https://github.com/zhtdbobo/chat-in-one/releases/latest/download'
    },
    github: {
        provider: 'generic',
        url: 'https://github.com/zhtdbobo/chat-in-one/releases/latest/download'
    }
};

const DEFAULT_PREFLIGHT_TIMEOUT_MS = 5000;
const DEFAULT_METADATA_TIMEOUT_MS = 10000;

function setUpdateFeed(updater, source) {
    const feed = UPDATE_FEEDS[source];
    if (!updater || !feed) throw new Error(`Unknown update source: ${source}`);
    updater.setFeedURL({ ...feed });
    updateSource = source;
}

function sendUpdateStatus(payload) {
    const { BrowserWindow } = require('electron');
    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) win.webContents.send('update-status', payload);
}

function runInstallUpdate({ quitAndInstall }) {
    if (typeof quitAndInstall !== 'function') {
        return 'unavailable';
    }
    quitAndInstall(false, true);
    return 'auto-updater';
}

function initAutoUpdater() {
    if (!app.isPackaged) return;

    try {
        const { autoUpdater: updater } = require('electron-updater');
        autoUpdater = updater;
        autoUpdater.autoDownload = true;
        autoUpdater.autoInstallOnAppQuit = true;
        setUpdateFeed(autoUpdater, 'proxy');

        autoUpdater.on('checking-for-update', () => {
            if (suppressUpdaterEvents) return;
            const message = updateSource === 'proxy'
                ? '正在通过 gh-proxy.com 镜像检查更新…'
                : '正在通过 GitHub 官方下载通道检查更新…';
            sendUpdateStatus({ type: 'checking', message });
        });
        autoUpdater.on('update-available', (info) => {
            if (suppressUpdaterEvents) return;
            sendUpdateStatus({ type: 'available', version: info.version, releaseNotes: info.releaseNotes });
        });
        autoUpdater.on('update-not-available', () => {
            if (suppressUpdaterEvents) return;
            sendUpdateStatus({ type: 'not-available' });
        });
        autoUpdater.on('update-downloaded', (info) => {
            if (suppressUpdaterEvents) return;
            sendUpdateStatus({ type: 'downloaded', version: info.version });
        });
        autoUpdater.on('download-progress', (progress) => {
            if (suppressUpdaterEvents) return;
            sendUpdateStatus({ type: 'progress', percent: progress.percent });
        });
        autoUpdater.on('error', (error) => {
            if (suppressUpdaterEvents || checkingWithFallback) {
                console.warn(`${updateSource} update source failed:`, error?.message || String(error));
                return;
            }
            sendUpdateStatus({ type: 'error', message: error?.message || String(error) });
        });
    } catch (error) {
        console.warn('electron-updater not available:', error.message);
    }
}

// Clears the singleton's dedupe promise. electron-updater's setFeedURL() does NOT
// clear `checkForUpdatesPromise`, so an abandoned/timed-out check would otherwise
// be returned to every subsequent source's checkForUpdates() call.
function clearStuckCheckPromise(updater) {
    if (!updater) return;
    try { updater.checkForUpdatesPromise = null; } catch (_) { /* ignore */ }
}

async function fetchLatestVersionFromFeed(source, fetchImpl, timeoutMs = DEFAULT_PREFLIGHT_TIMEOUT_MS) {
    const feed = UPDATE_FEEDS[source];
    if (!feed || typeof fetchImpl !== 'function') throw new Error('更新源配置无效');
    const url = `${feed.url}/latest.yml?noCache=${Date.now()}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetchImpl(url, {
            signal: controller.signal,
            redirect: 'follow',
            headers: { Accept: 'text/yaml, text/plain, */*' }
        });
        if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'error'}`);
        const text = await res.text();
        if (!text || text.length > 65536) throw new Error('latest.yml 内容异常');
        const yaml = require('js-yaml');
        const data = yaml.load(text);
        const version = data && data.version != null ? String(data.version).trim() : '';
        if (!version) throw new Error('latest.yml 缺少 version 字段');
        return version;
    } finally {
        clearTimeout(timer);
    }
}

function isNewerVersion(latest, current) {
    const semver = require('semver');
    const clean = v => {
        const s = String(v || '').trim().replace(/^v/i, '');
        return semver.valid(s) || s;
    };
    const a = clean(latest);
    const b = clean(current);
    if (semver.valid(a) && semver.valid(b)) return semver.gt(a, b);
    return a !== b && a !== '';
}

async function runMetadataCheck(updater, source, timeoutMs, emitStatus) {
    setUpdateFeed(updater, source);
    clearStuckCheckPromise(updater);
    let timer;
    try {
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('检查更新超时')), timeoutMs);
        });
        // Never block the check on downloadPromise: downloads continue in background
        // and report via download-progress / update-downloaded events.
        const result = await Promise.race([updater.checkForUpdates(), timeoutPromise]);
        if (result?.downloadPromise && typeof result.downloadPromise.catch === 'function') {
            result.downloadPromise.catch(() => { /* download errors surface via 'error' event */ });
        }
        return result;
    } catch (error) {
        // Prevent a timed-out singleton promise from poisoning the next attempt
        // and suppress its late status events.
        suppressUpdaterEvents = true;
        clearStuckCheckPromise(updater);
        throw error;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// options:
//   preflightFetch (fn) -> enable fast direct latest.yml preflight (real AbortSignal cancel)
//   currentVersion (str) -> override app.getVersion() in tests
//   preflightTimeoutMs (num, default 5000 per source)
//   timeoutMs (num, default 10000 metadata fallback timeout; legacy path default 8000)
//   sendStatus (fn) -> defaults to sendUpdateStatus
async function runUpdateCheckWithFallback(updater, optionsOrSources = {}, maybeOptions = {}) {
    const options = Array.isArray(optionsOrSources) ? { ...maybeOptions, sources: optionsOrSources } : (optionsOrSources || {});
    const sources = options.sources || ['proxy', 'github'];
    const emitStatus = typeof options.sendStatus === 'function' ? options.sendStatus : sendUpdateStatus;
    const usePreflight = typeof options.preflightFetch === 'function';
    let lastError = null;

    suppressUpdaterEvents = false;
    for (const source of sources) {
        try {
            if (usePreflight) {
                const label = source === 'proxy'
                    ? '正在通过 gh-proxy.com 镜像检查更新…'
                    : '正在通过 GitHub 官方下载通道检查更新…';
                emitStatus({ type: 'checking', message: label });
                const currentVersion = options.currentVersion
                    || (app && typeof app.getVersion === 'function' ? app.getVersion() : '0.0.0');
                const latestVersion = await fetchLatestVersionFromFeed(
                    source, options.preflightFetch, options.preflightTimeoutMs || DEFAULT_PREFLIGHT_TIMEOUT_MS
                );
                if (!isNewerVersion(latestVersion, currentVersion)) {
                    // Already up-to-date: answer immediately without touching the
                    // slow/buggy electron-updater HTTP path at all.
                    emitStatus({ type: 'not-available' });
                    return { ok: true, source, version: latestVersion, upToDate: true, message: '检查更新已完成' };
                }
                emitStatus({ type: 'available', version: latestVersion });
                await runMetadataCheck(updater, source, options.timeoutMs || DEFAULT_METADATA_TIMEOUT_MS, emitStatus);
                return { ok: true, source, version: latestVersion, upToDate: false, message: '检查更新已完成' };
            }

            await runMetadataCheck(updater, source, options.timeoutMs || 8000, emitStatus);
            return { ok: true, source, message: '检查更新已完成' };
        } catch (error) {
            lastError = error;
            console.warn(`${source} update check failed:`, error?.message || String(error));
        }
    }

    suppressUpdaterEvents = false;
    const reason = lastError?.name === 'AbortError' || /超时|timeout|aborted/i.test(lastError?.message || '')
        ? '连接更新服务器超时，请检查网络后重试'
        : (lastError?.message || '更新源暂时不可用，请稍后再试');
    return { ok: false, reason };
}

async function checkForUpdates() {
    if (!autoUpdater) return { ok: false, reason: 'unavailable' };
    if (inFlightPublicCheck) return inFlightPublicCheck;

    inFlightPublicCheck = (async () => {
        checkingWithFallback = true;
        try {
            const result = await runUpdateCheckWithFallback(autoUpdater, {
                preflightFetch: (url, init) => globalThis.fetch(url, init),
                preflightTimeoutMs: DEFAULT_PREFLIGHT_TIMEOUT_MS,
                timeoutMs: DEFAULT_METADATA_TIMEOUT_MS
            });
            if (!result.ok) sendUpdateStatus({ type: 'error', message: result.reason });
            return result;
        } finally {
            checkingWithFallback = false;
            inFlightPublicCheck = null;
        }
    })();
    return inFlightPublicCheck;
}

function installUpdate() {
    return runInstallUpdate({
        quitAndInstall: autoUpdater
            ? (isSilent, isForceRunAfter) => autoUpdater.quitAndInstall(isSilent, isForceRunAfter)
            : null
    });
}

module.exports = {
    initAutoUpdater,
    checkForUpdates,
    installUpdate,
    sendUpdateStatus,
    runInstallUpdate,
    runUpdateCheckWithFallback,
    fetchLatestVersionFromFeed,
    isNewerVersion,
    setUpdateFeed,
    UPDATE_FEEDS
};
