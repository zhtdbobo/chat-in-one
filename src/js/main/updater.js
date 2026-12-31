const { app } = require('electron');

let autoUpdater = null;
let updateSource = 'proxy';
let checkingWithFallback = false;
let suppressUpdaterEvents = false;
let inFlightPublicCheck = null;
let startupCheckTimer = null;
let lastDownloadProgressAt = 0;
let downloadWatchdogTimer = null;
const DOWNLOAD_STALL_TIMEOUT_MS = 90000;

function startDownloadWatchdog() {
    lastDownloadProgressAt = Date.now();
    if (downloadWatchdogTimer) clearInterval(downloadWatchdogTimer);
    downloadWatchdogTimer = setInterval(() => {
        if (!downloadStarted || currentUpdateState.phase !== 'progress') {
            if (downloadWatchdogTimer) clearInterval(downloadWatchdogTimer);
            downloadWatchdogTimer = null;
            return;
        }
        if (Date.now() - lastDownloadProgressAt > DOWNLOAD_STALL_TIMEOUT_MS) {
            downloadStarted = false;
            clearInterval(downloadWatchdogTimer);
            downloadWatchdogTimer = null;
            sendUpdateStatus({
                type: 'error',
                message: '下载长时间无进度（超过 90 秒无数据），请点击「重试下载更新」重试或切换网络/代理后重试。'
            });
        }
    }, 15000);
    if (downloadWatchdogTimer && typeof downloadWatchdogTimer.unref === 'function') downloadWatchdogTimer.unref();
}

const currentUpdateState = {
    phase: 'idle', // idle | checking | available | progress | downloaded | not-available | error
    version: null,
    percent: 0,
    releaseNotes: '',
    message: '',
    checkedAt: 0
};
const releaseNotesCache = new Map();
const releaseNotesInFlight = new Map();
let lastNotesFailAt = 0;
let downloadStarted = false;

// Both feeds use `generic` (latest.yml only, no GitHub API / atom feed round-trips).
// Proxy mirror is primary so users without a proxy get fast checks by default.
const UPDATE_FEEDS = {
    proxy: {
        provider: 'generic',
        url: 'https://gh-proxy.com/https://github.com/zhtdbobo/LightPilot/releases/latest/download'
    },
    github: {
        provider: 'generic',
        url: 'https://github.com/zhtdbobo/LightPilot/releases/latest/download'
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

function safeAppVersion() {
    try { return typeof app.getVersion === 'function' ? app.getVersion() : ''; } catch (_) { return ''; }
}

function normalizeReleaseNotes(notes) {
    if (!notes) return '';
    if (Array.isArray(notes)) {
        return notes.map(item => typeof item === 'string' ? item : (item && item.note ? String(item.note) : '')).filter(Boolean).join('\n\n').trim();
    }
    if (typeof notes !== 'string') return '';
    let text = notes.trim();
    if (!text) return '';
    // electron-updater may supply HTML release notes; convert basic blocks to readable text.
    if (/<[a-z][\s\S]*>/i.test(text)) {
        text = text
            .replace(/<li[^>]*>/gi, '\n- ')
            .replace(/<\/(p|div|h[1-6]|ul|ol)>/gi, '\n')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, '')
            .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
            .replace(/\n{3,}/g, '\n\n')
            .trim();
    }
    return text;
}

function releaseTagFor(version) {
    const v = String(version || '').trim().replace(/^v/i, '');
    return 'v' + v;
}

// Fetch release body (Markdown) from GitHub Release API (gh-proxy mirror first,
// official GitHub fallback) and broadcast as { type:'release-notes' }.
async function fetchReleaseNotes(version, fetchImpl, timeoutMs = 6000) {
    const cleanVer = String(version || '').trim().replace(/^v/i, '');
    if (!cleanVer || typeof fetchImpl !== 'function') return '';
    if (releaseNotesCache.has(cleanVer)) return releaseNotesCache.get(cleanVer);
    const tag = releaseTagFor(cleanVer);
    const urls = [
        `https://gh-proxy.com/https://api.github.com/repos/zhtdbobo/LightPilot/releases/tags/${tag}`,
        `https://api.github.com/repos/zhtdbobo/LightPilot/releases/tags/${tag}`
    ];
    for (const url of urls) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetchImpl(url, {
                signal: controller.signal, redirect: 'follow',
                headers: { 'User-Agent': 'LightPilot-Updater', Accept: 'application/vnd.github+json' }
            });
            if (!res || !res.ok) continue;
            const data = await res.json();
            const body = data && typeof data.body === 'string' ? data.body.trim() : '';
            // Only cache non-empty bodies: caching '' made one transient bad
            // response permanently suppress notes for the whole app lifetime.
            if (body) {
                releaseNotesCache.set(cleanVer, body);
                return body;
            }
        } catch (_) { /* try next url */ } finally {
            clearTimeout(timer);
        }
    }
    return '';
}

function ensureReleaseNotes(version) {
    const cleanVer = String(version || '').trim().replace(/^v/i, '');
    if (!cleanVer) return;
    if (releaseNotesCache.has(cleanVer)) {
        const cached = releaseNotesCache.get(cleanVer);
        if (cached && !currentUpdateState.releaseNotes) {
            currentUpdateState.releaseNotes = cached;
            sendUpdateStatus({ type: 'release-notes', version: cleanVer, releaseNotes: cached });
        }
        return;
    }
    if (releaseNotesInFlight.has(cleanVer) || typeof globalThis.fetch !== 'function') return;
    if (lastNotesFailAt && Date.now() - lastNotesFailAt < 3000) return;
    const promise = fetchReleaseNotes(cleanVer, (url, init) => globalThis.fetch(url, init))
        .then(notes => {
            if (notes && currentUpdateState.version === cleanVer) {
                currentUpdateState.releaseNotes = notes;
                lastNotesFailAt = 0;
                sendUpdateStatus({ type: 'release-notes', version: cleanVer, releaseNotes: notes });
            } else if (!notes) {
                lastNotesFailAt = Date.now();
            }
            return notes;
        })
        .catch(() => '')
        .finally(() => { releaseNotesInFlight.delete(cleanVer); });
    releaseNotesInFlight.set(cleanVer, promise);
}

function recordStatusInCache(payload) {
    if (!payload || typeof payload.type !== 'string') return;
    switch (payload.type) {
        case 'checking':
            currentUpdateState.phase = currentUpdateState.phase === 'downloaded' ? 'downloaded' : 'checking';
            currentUpdateState.message = payload.message || '正在检查更新…';
            break;
        case 'available': {
            const notes = normalizeReleaseNotes(payload.releaseNotes);
            const cleanVer = String(payload.version || '').replace(/^v/i, '');
            if (currentUpdateState.phase !== 'progress' && currentUpdateState.phase !== 'downloaded') {
                currentUpdateState.phase = 'available';
                currentUpdateState.percent = 0;
            }
            if (currentUpdateState.phase !== 'downloaded') currentUpdateState.version = cleanVer;
            if (notes) currentUpdateState.releaseNotes = notes;
            else if (releaseNotesCache.get(cleanVer)) currentUpdateState.releaseNotes = releaseNotesCache.get(cleanVer);
            currentUpdateState.message = '';
            if (!notes) ensureReleaseNotes(cleanVer);
            break;
        }
        case 'progress':
            currentUpdateState.phase = currentUpdateState.phase === 'downloaded' ? 'downloaded' : 'progress';
            if (Number.isFinite(Number(payload.percent))) currentUpdateState.percent = Math.max(0, Math.min(100, Number(payload.percent)));
            break;
        case 'downloaded':
            currentUpdateState.phase = 'downloaded';
            downloadStarted = false;
            if (payload.version) currentUpdateState.version = String(payload.version).replace(/^v/i, '');
            currentUpdateState.percent = 100;
            ensureReleaseNotes(currentUpdateState.version);
            break;
        case 'not-available':
            currentUpdateState.phase = 'not-available';
            downloadStarted = false;
            currentUpdateState.percent = 0;
            currentUpdateState.message = '';
            break;
        case 'error':
            if (currentUpdateState.phase !== 'downloaded') currentUpdateState.phase = 'error';
            downloadStarted = false;
            currentUpdateState.message = payload.message || '检查更新失败';
            break;
        case 'release-notes': {
            const cleanVer = String(payload.version || '').replace(/^v/i, '');
            if (currentUpdateState.version === cleanVer && payload.releaseNotes) {
                currentUpdateState.releaseNotes = payload.releaseNotes;
            }
            break;
        }
        default:
            break;
    }
    currentUpdateState.checkedAt = Date.now();
}

function sendUpdateStatus(payload) {
    recordStatusInCache(payload);
    const { BrowserWindow } = require('electron');
    let windows = [];
    try { windows = BrowserWindow.getAllWindows() || []; } catch (_) { windows = []; }
    // Broadcast to app windows (skip isolated permission/MCP modal BrowserWindows so
    // an open modal never swallows update-status events meant for main UI).
    const targets = windows.filter(w => w && !w.isDestroyed() && !(w.webContents && w.webContents.__permissionConfirmDialog));
    for (const win of targets) {
        try { win.webContents.send('update-status', payload); } catch (_) {}
    }
}

function getUpdateState() {
    // Kick off (or retry after cooldown) notes fetch when an update exists but
    // notes are still missing, so reopening the modal also retries.
    if (!currentUpdateState.releaseNotes
        && (currentUpdateState.phase === 'available' || currentUpdateState.phase === 'progress')
        && currentUpdateState.version) {
        ensureReleaseNotes(currentUpdateState.version);
    }
    return { ...currentUpdateState, currentVersion: safeAppVersion() };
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
        // User must explicitly confirm download in the update modal; never auto-download.
        autoUpdater.autoDownload = false;
        // Install only via the explicit "重启并安装更新" button, never on normal quit.
        autoUpdater.autoInstallOnAppQuit = false;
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
            sendUpdateStatus({ type: 'available', version: info.version, releaseNotes: normalizeReleaseNotes(info.releaseNotes) });
        });
        autoUpdater.on('update-not-available', () => {
            if (suppressUpdaterEvents) return;
            sendUpdateStatus({ type: 'not-available' });
        });
        autoUpdater.on('update-downloaded', (info) => {
            if (suppressUpdaterEvents) return;
            sendUpdateStatus({ type: 'downloaded', version: info.version || currentUpdateState.version });
        });
        autoUpdater.on('download-progress', (progress) => {
            if (suppressUpdaterEvents) return;
            lastDownloadProgressAt = Date.now();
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

    // Startup automatic silent check (a few seconds after launch so main window
    // and renderer listeners are ready; never auto-pops any dialog on success).
    if (!startupCheckTimer) {
        startupCheckTimer = setTimeout(() => {
            startupCheckTimer = null;
            try { Promise.resolve(checkForUpdates()).catch(() => {}); } catch (_) {}
        }, 3000);
        if (startupCheckTimer && typeof startupCheckTimer.unref === 'function') startupCheckTimer.unref();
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
        // Each source attempt must receive its own updater events; a prior source's
        // timeout must never silence events for the fallback source or later download.
        suppressUpdaterEvents = false;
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
                suppressUpdaterEvents = false;
                return { ok: true, source, version: latestVersion, upToDate: false, message: '检查更新已完成' };
            }

            await runMetadataCheck(updater, source, options.timeoutMs || 8000, emitStatus);
            suppressUpdaterEvents = false;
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

// Explicit user-confirmed download only (called from the update modal button).
function downloadUpdate() {
    if (!autoUpdater || typeof autoUpdater.downloadUpdate !== 'function') return { ok: false, reason: 'unavailable' };
    if (currentUpdateState.phase === 'downloaded') return { ok: true, alreadyDownloaded: true };
    if (downloadStarted || currentUpdateState.phase === 'progress') return { ok: true, alreadyDownloading: true };
    downloadStarted = true;
    // Ensure download progress/downloaded/error events are never suppressed by an
    // earlier abandoned metadata check timeout.
    suppressUpdaterEvents = false;
    checkingWithFallback = false;
    startDownloadWatchdog();
    if (currentUpdateState.phase !== 'progress') {
        sendUpdateStatus({ type: 'progress', percent: Number(currentUpdateState.percent) || 0 });
    }
    try {
        Promise.resolve(autoUpdater.downloadUpdate()).catch(err => {
            downloadStarted = false;
            sendUpdateStatus({ type: 'error', message: '下载更新失败：' + (err && err.message ? err.message : String(err)) });
        });
        return { ok: true };
    } catch (error) {
        downloadStarted = false;
        return { ok: false, reason: error && error.message ? error.message : String(error) };
    }
}

module.exports = {
    initAutoUpdater,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    getUpdateState,
    normalizeReleaseNotes,
    fetchReleaseNotes,
    sendUpdateStatus,
    runInstallUpdate,
    runUpdateCheckWithFallback,
    fetchLatestVersionFromFeed,
    isNewerVersion,
    setUpdateFeed,
    UPDATE_FEEDS,
    __test: {
        setAutoUpdater(u) {
            autoUpdater = u;
            downloadStarted = false;
            suppressUpdaterEvents = false;
            checkingWithFallback = false;
            currentUpdateState.phase = 'idle';
            currentUpdateState.percent = 0;
            currentUpdateState.version = null;
        },
        isEventsSuppressed() { return suppressUpdaterEvents; },
        getDownloadStarted() { return downloadStarted; }
    }
};
