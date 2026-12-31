// Update-available button in sidebar header + styled update content modal.
// Subscribes to main 'update-status' broadcasts AND pulls cached state on load
// so startup auto-check results that fired before load are never missed.
(function (root) {
    'use strict';

    const uState = {
        phase: 'idle',
        version: null,
        percent: 0,
        releaseNotes: '',
        message: '',
        currentVersion: ''
    };
    let subscribed = false;

    function hasUpdateToShow() {
        return uState.phase === 'available' || uState.phase === 'progress' || uState.phase === 'downloaded';
    }

    function formatVer(v) {
        const s = String(v || '').trim();
        if (!s) return '';
        return /^v/i.test(s) ? s : 'v' + s;
    }

    function applySnapshot(s) {
        if (!s || typeof s !== 'object') return;
        if (s.phase) uState.phase = s.phase;
        if (s.version !== undefined) uState.version = s.version;
        if (Number.isFinite(Number(s.percent))) uState.percent = Number(s.percent);
        if (s.releaseNotes != null) uState.releaseNotes = String(s.releaseNotes || '');
        if (s.message != null) uState.message = String(s.message || '');
        if (s.currentVersion) uState.currentVersion = String(s.currentVersion);
        syncUpdateUi();
    }

    function handleStatusEvent(data) {
        if (!data || !data.type) return;
        if (data.type === 'release-notes') {
            if (data.releaseNotes != null) uState.releaseNotes = String(data.releaseNotes);
            syncUpdateUi();
            return;
        }
        applySnapshot({ ...data, phase: data.type });
    }

    function syncButton() {
        const btn = document.getElementById('update-available-btn');
        if (!btn) return;
        btn.hidden = !hasUpdateToShow();
        if (!hasUpdateToShow()) return;
        const icon = btn.querySelector('.update-btn-icon') || btn.querySelector('i');
        const label = document.getElementById('update-available-btn-label');
        btn.classList.remove('ready');
        if (uState.phase === 'downloaded') {
            btn.classList.add('ready');
            if (icon) icon.className = 'ph ph-check-circle update-btn-icon';
            if (label) label.textContent = '新版本 ' + formatVer(uState.version) + ' 已就绪';
            btn.title = '新版本已下载完成，点击查看更新内容并重启安装';
        } else if (uState.phase === 'progress') {
            if (icon) icon.className = 'ph ph-arrow-circle-up update-btn-icon';
            const pct = Math.round(uState.percent || 0);
            if (label) label.textContent = '更新下载中 ' + (pct > 0 ? pct + '%' : '…');
            btn.title = '正在后台下载 ' + formatVer(uState.version) + '，点击查看更新内容';
        } else {
            if (icon) icon.className = 'ph ph-arrow-circle-up update-btn-icon';
            if (label) label.textContent = '发现新版本 ' + formatVer(uState.version);
            btn.title = '检测到新版本 ' + formatVer(uState.version) + '，点击查看更新内容';
        }
    }

    function closeUpdateModal() {
        const m = document.getElementById('update-content-modal');
        if (m) m.remove();
    }

    function renderNotesBody(bodyEl) {
        if (!bodyEl) return;
        if (uState.releaseNotes) {
            if (typeof renderMarkdownSafe === 'function') {
                bodyEl.innerHTML = renderMarkdownSafe(uState.releaseNotes);
            } else {
                bodyEl.textContent = uState.releaseNotes;
            }
        } else {
            bodyEl.textContent = '正在加载更新说明…（如长时间未显示，可点击下方链接在 GitHub 页面查看完整更新内容）';
        }
    }

    function syncModal() {
        const modal = document.getElementById('update-content-modal');
        if (!modal) return;
        const titleEl = modal.querySelector('.update-modal-heading');
        const curEl = modal.querySelector('.update-modal-current');
        const notesEl = modal.querySelector('.update-notes-body');
        const progWrap = modal.querySelector('.update-progress-wrap');
        const progBar = modal.querySelector('.update-progress-bar');
        const progText = modal.querySelector('.update-progress-label');
        const primary = modal.querySelector('.update-primary-btn');
        const link = modal.querySelector('.update-github-link');

        if (titleEl) titleEl.textContent = (uState.phase === 'downloaded' ? '新版本已就绪 ' : '发现新版本 ') + formatVer(uState.version);
        if (curEl) {
            const curVer = uState.currentVersion ? formatVer(uState.currentVersion) : '--';
            const sub = uState.phase === 'downloaded' ? '更新包已下载完成'
                : (uState.phase === 'progress' ? '正在下载更新包'
                    : (uState.phase === 'error' ? (uState.message || '操作失败，请重试') : '尚未下载（点击确认后才开始下载）'));
            curEl.textContent = '当前版本 ' + curVer + '  ·  ' + sub;
        }
        if (notesEl && notesEl.dataset.notesRendered !== uState.releaseNotes) {
            notesEl.dataset.notesRendered = uState.releaseNotes || '__loading__';
            renderNotesBody(notesEl);
        }
        if (link && uState.version) {
            link.setAttribute('href', 'https://github.com/zhtdbobo/LightPilot/releases/tag/v' + String(uState.version).replace(/^v/i, ''));
        }
        if (progWrap) progWrap.hidden = !(uState.phase === 'progress' || uState.phase === 'downloaded');
        if (progBar) progBar.style.width = Math.max(0, Math.min(100, uState.percent || 0)) + '%';
        if (progText) {
            progText.textContent = uState.phase === 'downloaded'
                ? '✓ 更新包已下载完成，点击右下角「重启并安装更新」进行安装'
                : ('下载进度：' + Math.round(uState.percent || 0) + '%（点「稍后」可在后台继续下载）');
        }
        if (primary) {
            if (uState.phase === 'downloaded') {
                primary.disabled = false;
                primary.textContent = '重启并安装更新';
                primary.dataset.action = 'install';
            } else if (uState.phase === 'progress') {
                primary.disabled = true;
                primary.textContent = '下载中 ' + Math.round(uState.percent || 0) + '%';
                primary.dataset.action = 'wait';
            } else if (uState.phase === 'error') {
                primary.disabled = false;
                primary.textContent = uState.version ? '重试下载更新' : '重新检查更新';
                primary.dataset.action = uState.version ? 'download' : 'check';
            } else {
                primary.disabled = false;
                primary.textContent = '确认下载更新';
                primary.dataset.action = 'download';
            }
        }
    }

    function syncUpdateUi() {
        syncButton();
        syncModal();
    }

    function openUpdateModal() {
        closeUpdateModal();
        const backdrop = document.createElement('div');
        backdrop.id = 'update-content-modal';
        backdrop.className = 'chat-delete-backdrop update-modal-backdrop';
        backdrop.style.zIndex = '10070';
        backdrop.innerHTML = `
            <div class="chat-delete-card update-modal-card" role="dialog" aria-modal="true" aria-labelledby="update-modal-title" style="max-width:540px;">
                <div class="update-modal-top">
                    <span class="update-modal-badge-icon"><i class="ph ph-arrow-circle-up"></i></span>
                    <div style="flex:1;min-width:0;">
                        <h3 class="chat-delete-title update-modal-heading" id="update-modal-title" style="margin:0;"></h3>
                        <p class="chat-delete-sub update-modal-current" style="margin:3px 0 0;"></p>
                    </div>
                    <button type="button" class="close-btn update-modal-close" title="关闭 (Esc)" aria-label="关闭" style="border:none;background:transparent;font-size:20px;cursor:pointer;color:var(--text-muted);width:28px;height:28px;border-radius:6px;">×</button>
                </div>
                <div class="update-notes-title">更新内容</div>
                <div class="update-notes-body markdown-body"></div>
                <div class="update-progress-wrap" hidden>
                    <div class="update-progress-track"><div class="update-progress-bar"></div></div>
                    <div class="update-progress-label"></div>
                </div>
                <div class="chat-delete-actions" style="align-items:center;margin-top:16px;">
                    <a class="update-github-link" href="https://github.com/zhtdbobo/LightPilot/releases" target="_blank" rel="noopener" style="margin-right:auto;font-size:12px;color:var(--agent-info,#3b82f6);text-decoration:none;">在 GitHub 查看详情 ↗</a>
                    <button type="button" class="btn btn-ghost update-later-btn">稍后</button>
                    <button type="button" class="update-primary-btn" style="border:none;border-radius:8px;padding:8px 16px;font-size:13px;font-weight:500;cursor:pointer;background:#3b82f6;color:#fff;">立即更新</button>
                </div>
            </div>
        `;
        const close = () => closeUpdateModal();
        backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });
        backdrop.querySelector('.update-modal-close').addEventListener('click', close);
        backdrop.querySelector('.update-later-btn').addEventListener('click', close);
        backdrop.querySelector('.update-primary-btn').addEventListener('click', () => {
            const btn = backdrop.querySelector('.update-primary-btn');
            const action = btn.dataset.action;
            if (action === 'install' && window.api && typeof window.api.installUpdate === 'function') {
                btn.disabled = true;
                btn.textContent = '正在重启…';
                try { window.api.installUpdate(); } catch (_) { btn.disabled = false; }
            } else if (action === 'download') {
                if (!window.api || typeof window.api.downloadUpdate !== 'function') return;
                btn.disabled = true;
                btn.textContent = '正在启动下载…';
                Promise.resolve(window.api.downloadUpdate()).then(res => {
                    if (res && res.ok === false) {
                        btn.disabled = false;
                        btn.textContent = '重试下载更新';
                        btn.dataset.action = 'download';
                    }
                }).catch(() => { btn.disabled = false; btn.textContent = '重试下载更新'; btn.dataset.action = 'download'; });
            } else if (action === 'check' && window.api && typeof window.api.checkForUpdates === 'function') {
                btn.disabled = true;
                btn.textContent = '正在检查更新…';
                window.api.checkForUpdates().then(res => {
                    if (res && res.ok === false) {
                        btn.disabled = false;
                        btn.textContent = '重试检查更新';
                    }
                }).catch(() => { btn.disabled = false; btn.textContent = '重试检查更新'; });
            }
        });
        const onKey = e => {
            if (e.key === 'Escape') { e.preventDefault(); close(); document.removeEventListener('keydown', onKey, true); }
        };
        document.addEventListener('keydown', onKey, true);
        // Clean key listener when modal removed via buttons
        const origClose = close;
        backdrop.querySelectorAll('.update-modal-close, .update-later-btn').forEach(b => {
            b.addEventListener('click', () => document.removeEventListener('keydown', onKey, true));
        });
        void origClose;
        (document.body || document.documentElement).appendChild(backdrop);
        syncModal();
        // Refresh from main cache on open (also retries fetching release notes if missing)
        if (typeof window !== 'undefined' && window.api && typeof window.api.getUpdateState === 'function') {
            Promise.resolve(window.api.getUpdateState()).then(s => { if (s) applySnapshot(s); }).catch(() => {});
        }
        const later = backdrop.querySelector('.update-later-btn');
        if (later) later.focus();
        return backdrop;
    }

    async function initUpdateBanner() {
        if (subscribed) return;
        subscribed = true;
        if (typeof window !== 'undefined' && window.api) {
            if (typeof window.api.onUpdateStatus === 'function') {
                try { window.api.onUpdateStatus(handleStatusEvent); } catch (_) {}
            }
            if (typeof window.api.getUpdateState === 'function') {
                try {
                    const snapshot = await window.api.getUpdateState();
                    if (snapshot) applySnapshot(snapshot);
                } catch (_) {}
            }
        }
        const btn = document.getElementById('update-available-btn');
        if (btn && !btn.dataset.updateBound) {
            btn.dataset.updateBound = '1';
            btn.addEventListener('click', () => openUpdateModal());
        }
        syncUpdateUi();
    }

    root.initUpdateBanner = initUpdateBanner;
    root.openUpdateModal = openUpdateModal;
    root.__updateBannerState = uState;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { initUpdateBanner, openUpdateModal };
    }
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void initUpdateBanner(); });
        else setTimeout(() => { void initUpdateBanner(); }, 0);
    }
})(typeof window !== 'undefined' ? window : globalThis);
