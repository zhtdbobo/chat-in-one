// about.js - About dialog & update

let updateStatusUnsubscribe = null;
let aboutTabBound = false;
const aboutUpdateState = { phase: 'idle', version: null, percent: 0, message: '' };

async function refreshAboutVersion() {
    const versionEl = document.getElementById('about-version');
    if (!versionEl) return;
    if (window.api && typeof window.api.getAppVersion === 'function') {
        try {
            const v = await window.api.getAppVersion();
            versionEl.textContent = '版本 ' + (v || '--');
            return;
        } catch (_) { /* fall through */ }
    }
    versionEl.textContent = '版本 --';
}

async function refreshAboutUpdateState() {
    if (!window.api || typeof window.api.getUpdateState !== 'function') return;
    try {
        const snap = await window.api.getUpdateState();
        if (snap && typeof snap === 'object') renderAboutUpdate(snap);
    } catch (_) { /* keep current rendered state */ }
}

async function openAbout() {
    if (typeof closeAllModals === 'function') closeAllModals();
    if (typeof openSettings === 'function') openSettings();
    const aboutTab = document.querySelector('.settings-tab[data-tab="tab-about"]');
    if (aboutTab) aboutTab.click();
    await refreshAboutVersion();
    await refreshAboutUpdateState();
}

function closeAbout() {
    // About now lives inside the Settings modal; keep global update listener alive.
}

function ensureUpdateStatusSubscription() {
    if (updateStatusUnsubscribe) return;
    if (window.api && typeof window.api.onUpdateStatus === 'function') {
        updateStatusUnsubscribe = window.api.onUpdateStatus(handleUpdateStatus);
    }
}

function setUpdateStatus(text, isError) {
    const el = document.getElementById('update-status');
    if (!el) return;
    el.textContent = text;
    el.classList.remove('checking', 'new-version', 'error');
    if (text) el.classList.add(isError ? 'error' : 'new-version');
}

// Single renderer for About's update area from { phase/type, version, percent, message }.
function renderAboutUpdate(snap = {}) {
    const rawPhase = String(snap.phase || snap.type || 'idle');
    const phase = rawPhase === 'available' || rawPhase === 'progress' || rawPhase === 'downloaded'
        || rawPhase === 'checking' || rawPhase === 'not-available' || rawPhase === 'error' ? rawPhase : 'idle';
    const version = snap.version || aboutUpdateState.version || '';
    const percent = Number.isFinite(Number(snap.percent)) ? Math.max(0, Math.min(100, Number(snap.percent))) : (aboutUpdateState.percent || 0);
    const message = snap.message != null ? String(snap.message) : (aboutUpdateState.message || '');
    Object.assign(aboutUpdateState, { phase, version, percent, message });

    const installBtn = document.getElementById('install-update-btn');
    const downloadBtn = document.getElementById('about-download-btn');
    const progressWrap = document.getElementById('about-update-progress-wrap');
    const progressBar = document.getElementById('about-update-progress-bar');

    const showInstall = phase === 'downloaded';
    const showDownload = phase === 'available' || phase === 'progress' || (phase === 'error' && !!version);
    const showProgressBar = phase === 'progress' || phase === 'downloaded';

    if (installBtn) installBtn.style.display = showInstall ? 'inline-flex' : 'none';
    if (downloadBtn) {
        downloadBtn.style.display = showDownload ? 'inline-flex' : 'none';
        downloadBtn.disabled = phase === 'progress';
        downloadBtn.innerHTML = phase === 'progress'
            ? '<i class="ph ph-arrow-down"></i> 下载中 ' + Math.round(percent) + '%'
            : (phase === 'error' ? '<i class="ph ph-arrow-down"></i> 重试下载更新' : '<i class="ph ph-arrow-down"></i> 下载更新');
    }
    if (progressWrap) progressWrap.style.display = showProgressBar ? 'block' : 'none';
    if (progressBar) progressBar.style.width = Math.round(Math.max(0, Math.min(100, percent))) + '%';

    switch (phase) {
        case 'available':
            setUpdateStatus('发现新版本 ' + (version || '') + '，尚未下载 —— 点击「下载更新」开始下载。', false);
            break;
        case 'progress':
            setUpdateStatus('正在下载更新 ' + (version ? 'v' + String(version).replace(/^v/i, '') + ' ' : '') + Math.round(percent) + '%…', false);
            break;
        case 'downloaded':
            setUpdateStatus('新版本 ' + (version || '') + ' 已下载完成，点击下方按钮重启安装。', false);
            break;
        case 'checking':
            setUpdateStatus(message || '正在检查更新…', false);
            const stChecking = document.getElementById('update-status');
            if (stChecking) { stChecking.classList.remove('new-version', 'error'); stChecking.classList.add('checking'); }
            break;
        case 'not-available':
            setUpdateStatus('当前已是最新版本', false);
            break;
        case 'error':
            setUpdateStatus((version ? '更新失败：' : '检查更新失败：') + (message || '未知错误'), true);
            break;
        default:
            break;
    }
}

function handleUpdateStatus(data) {
    if (!data || !data.type) return;
    if (data.type === 'release-notes') return;
    renderAboutUpdate({ ...data, phase: data.type });
}

async function checkForUpdates() {
    if (!window.api || !window.api.checkForUpdates) {
        setUpdateStatus('当前环境不支持自动更新（仅正式版可用）', false);
        return;
    }
    renderAboutUpdate({ phase: 'checking', message: '正在检查更新…', percent: 0 });
    try {
        const result = await window.api.checkForUpdates();
        if (result && result.ok === false && result.reason === 'unavailable') {
            setUpdateStatus('当前环境不支持自动更新（仅正式版可用）', false);
        }
        // Live status events from main update the UI; refresh cache in case an event fired while busy.
        setTimeout(() => { void refreshAboutUpdateState(); }, 300);
    } catch (e) {
        setUpdateStatus('检查失败：' + (e && e.message ? e.message : '未知错误'), true);
    }
}

async function startAboutDownload() {
    if (!window.api || typeof window.api.downloadUpdate !== 'function') {
        setUpdateStatus('当前环境不支持自动下载更新', true);
        return;
    }
    const prevVersion = aboutUpdateState.version;
    renderAboutUpdate({ phase: 'progress', version: prevVersion, percent: aboutUpdateState.percent || 0 });
    try {
        const res = await window.api.downloadUpdate();
        if (res && res.ok === false) {
            renderAboutUpdate({ phase: prevVersion ? 'available' : 'idle', version: prevVersion });
            setUpdateStatus('启动下载失败：' + (res.reason || '未知原因'), true);
            return;
        }
        setTimeout(() => { void refreshAboutUpdateState(); }, 400);
    } catch (e) {
        renderAboutUpdate({ phase: prevVersion ? 'available' : 'idle', version: prevVersion });
        setUpdateStatus('启动下载失败：' + (e && e.message ? e.message : '未知错误'), true);
    }
}

function bindOnce(el, fn) {
    if (!el || typeof el.addEventListener !== 'function') return;
    if (!el.dataset) el.dataset = {};
    if (el.dataset.aboutBound) return;
    el.dataset.aboutBound = '1';
    el.addEventListener('click', fn);
}

function initAboutEvents() {
    // Subscribe once globally so opening Settings -> 关于 directly (without openAbout)
    // still receives live check/download status events.
    ensureUpdateStatusSubscription();
    refreshAboutVersion();
    void refreshAboutUpdateState();
    bindOnce(document.getElementById('check-update-btn'), checkForUpdates);
    bindOnce(document.getElementById('install-update-btn'), () => {
        if (window.api && window.api.installUpdate) window.api.installUpdate();
    });
    bindOnce(document.getElementById('about-download-btn'), startAboutDownload);
    if (!aboutTabBound && document.querySelector) {
        aboutTabBound = true;
        const tabBtn = document.querySelector('.settings-tab[data-tab="tab-about"]');
        if (tabBtn) tabBtn.addEventListener('click', () => { void refreshAboutUpdateState(); });
    }
}

// Bind when DOM ready (state.js already has aboutModal refs; about.js loads after state.js)
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAboutEvents);
} else {
    initAboutEvents();
}
