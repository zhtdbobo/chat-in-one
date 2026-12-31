// WeChat official iLink Bot settings panel UI.
// Talks to main process via window.api.wechatBot* (handleTrusted desktop-only IPC).

(function initWechatSettings() {
    let lastState = null;
    let lastRenderedSeq = 0;
    let refreshTimer = null;
    let disconnectConfirmTimer = null;
    let seenOnlineFromPairing = false;

    function injectStyle() {
        if (document.getElementById('wechat-settings-style')) return;
        const style = document.createElement('style');
        style.id = 'wechat-settings-style';
        style.textContent = `
            .wxb-card { border: 1px solid var(--border-subtle); border-radius: 12px; padding: 14px 16px; background: var(--bg-surface-elevated); margin-bottom: 14px; }
            .wxb-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
            .wxb-badge { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: rgba(100,116,139,.13); color: var(--text-secondary); }
            .wxb-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
            .wxb-badge.st-online { background: rgba(16,185,129,.14); color: #10b981; }
            .wxb-badge.st-busy { background: rgba(245,158,11,.15); color: #d97706; }
            .wxb-badge.st-err { background: rgba(239,68,68,.13); color: #ef4444; }
            .wxb-meta { font-size: 12px; color: var(--text-secondary); line-height: 1.75; margin-top: 10px; }
            .wxb-meta code { background: rgba(100,116,139,.12); padding: 1px 5px; border-radius: 4px; font-size: 11.5px; }
            .wxb-btns { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
            .wxb-qr-box { display: none; align-items: center; gap: 18px; flex-wrap: wrap; padding: 14px; border: 1px dashed var(--border-subtle); border-radius: 12px; background: var(--bg-surface); margin-bottom: 14px; }
            .wxb-qr-box.show { display: flex; }
            .wxb-qr-canvas { width: 208px; height: 208px; background: #fff; border-radius: 10px; padding: 6px; box-sizing: content-box; box-shadow: 0 2px 10px rgba(0,0,0,.06); }
            .wxb-cmds { font-size: 12px; color: var(--text-secondary); line-height: 1.85; }
            .wxb-cmds li { margin-bottom: 2px; }
            .wxb-danger { color: #dc2626 !important; border-color: rgba(239,68,68,.3) !important; }
        `;
        document.head.appendChild(style);
    }

    function drawQr(matrix) {
        drawQrTo('wechat-qr-canvas', matrix);
    }

    function drawQrTo(canvasId, matrix) {
        const canvas = document.getElementById(canvasId);
        if (!canvas || !Array.isArray(matrix) || !matrix.length) return;
        const n = matrix.length;
        const quiet = 4;
        const scale = Math.max(4, Math.floor(208 / (n + quiet * 2)));
        const total = (n + quiet * 2) * scale;
        canvas.width = total;
        canvas.height = total;
        canvas.style.opacity = '1';
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, total, total);
        ctx.fillStyle = '#111827';
        for (let r = 0; r < n; r++) {
            for (let c = 0; c < n; c++) {
                if (matrix[r][c]) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
            }
        }
    }

    function stateLabelOf(acc) {
        if (!acc.enabled) return '已暂停';
        if (acc.state === 'online') return '在线';
        if (acc.state === 'expired') return '登录过期';
        return '连接中';
    }

    function renderAccounts(list) {
        const box = document.getElementById('wechat-accounts-list');
        if (!box) return;
        box.textContent = '';
        if (!Array.isArray(list) || !list.length) {
            const empty = document.createElement('div');
            empty.textContent = '尚未绑定微信。';
            box.appendChild(empty);
            return;
        }
        list.forEach(acc => {
            const row = document.createElement('div');
            row.className = 'wxb-row';
            row.style.cssText = 'padding:8px 0;border-top:1px solid var(--border-subtle);';

            const info = document.createElement('div');
            const title = document.createElement('div');
            title.style.fontWeight = '600';
            title.textContent = `${acc.label} · ${acc.ownerMasked || '未绑定'}（${stateLabelOf(acc)}${acc.hasActiveRun ? ' · 运行中' : ''}）`;
            const sub = document.createElement('div');
            sub.style.cssText = 'font-size:12px;color:var(--text-secondary);';
            sub.textContent = `会话：${acc.targetTitle || '首次发任务时自动创建'}${acc.botIdShort ? ' · Bot ' + acc.botIdShort : ''}`;
            info.appendChild(title);
            info.appendChild(sub);
            row.appendChild(info);

            const btns = document.createElement('div');
            btns.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
            if (acc.hasToken) {
                const toggle = document.createElement('button');
                toggle.type = 'button';
                toggle.className = 'btn btn-subtle btn-sm';
                toggle.textContent = acc.enabled ? '暂停' : '开启';
                toggle.dataset.wxAccAction = acc.enabled ? 'disable' : 'enable';
                toggle.dataset.wxAccId = acc.accountId;
                btns.appendChild(toggle);
            }
            if (!acc.isPrimary) {
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'btn btn-ghost btn-sm wxb-danger';
                remove.textContent = '移除';
                remove.dataset.wxAccAction = 'remove';
                remove.dataset.wxAccId = acc.accountId;
                btns.appendChild(remove);
            }
            row.appendChild(btns);
            box.appendChild(row);
        });
    }

    function renderAddQr(addLogin) {
        const panel = document.getElementById('wechat-add-qr-panel');
        const hint = document.getElementById('wechat-add-qr-hint');
        const canvas = document.getElementById('wechat-add-qr-canvas');
        if (!panel || !hint) return;
        if (!addLogin) { panel.classList.remove('show'); return; }
        panel.classList.add('show');
        if (addLogin.qrMatrix) {
            drawQrTo('wechat-add-qr-canvas', addLogin.qrMatrix);
            if (canvas) canvas.style.opacity = addLogin.state === 'expired' ? '0.28' : '1';
        }
        if (addLogin.error) hint.textContent = '⚠️ ' + addLogin.error;
        else if (addLogin.state === 'scanned') hint.textContent = '✅ 已扫码！请在新微信手机上点「确认」完成添加…';
        else if (addLogin.state === 'expired') hint.textContent = '二维码已过期，请重新点击「扫码添加白名单微信」。';
        else hint.textContent = '请用要添加的新微信号「扫一扫」并在手机上确认（5 分钟内有效）。添加成功不会影响主账号。';
    }

    function isModalOpen() {
        const modal = document.getElementById('settings-modal');
        return modal && modal.style.display !== 'none';
    }

    function isTabActive() {
        const pane = document.getElementById('tab-wechat');
        return pane && pane.classList.contains('active');
    }

    function renderState(s) {
        if (!s) return;
        if (typeof s.seq === 'number') {
            if (s.seq < lastRenderedSeq) return; // ignore out-of-order older snapshots
            lastRenderedSeq = s.seq;
        }
        lastState = s;
        const badge = document.getElementById('wechat-status-badge');
        const statusText = document.getElementById('wechat-status-text');
        const ownerEl = document.getElementById('wechat-owner-text');
        const targetEl = document.getElementById('wechat-target-text');
        const tokenEl = document.getElementById('wechat-token-text');
        const enableBtn = document.getElementById('wechat-enable-btn');
        if (!badge) return;

        const st = s.state || 'off';
        let cls = 'wxb-badge';
        if (st === 'online') cls += ' st-online';
        else if (st === 'starting' || st === 'connecting') cls += ' st-busy';
        else if (st === 'expired' || st === 'error') cls += ' st-err';
        badge.className = cls;
        badge.innerHTML = '<span class="wxb-dot"></span><span></span>';
        badge.querySelectorAll('span')[1].textContent = s.enabled ? (st === 'online' ? '已连接' : st === 'expired' ? '登录已过期' : '连接中') : '未开启';
        statusText.textContent = s.statusText || '—';
        if (s.lastError) statusText.textContent += '（' + s.lastError + '）';
        ownerEl.textContent = s.ownerMasked ? s.ownerMasked + (s.botId ? '（机器人 ' + s.botId.slice(0, 10) + '…）' : '') : '未绑定';
        targetEl.textContent = s.targetTitle ? `${s.targetTitle}（${s.targetModel || '默认模型'}）` : '首次收到任务时自动创建「微信遥控」会话';
        tokenEl.textContent = s.tokenStorage === 'safeStorage'
            ? 'Windows 系统加密（DPAPI）安全保存，不落明文'
            : (s.hasToken ? '仅保留在当前进程内存（重启需重扫）' : '无');
        renderAccounts(s.accounts);
        renderAddQr(s.addLogin);

        const wsInput = document.getElementById('wechat-workspace-input');
        const wsHint = document.getElementById('wechat-workspace-hint');
        if (wsInput && document.activeElement !== wsInput && s.workspacePath) wsInput.value = s.workspacePath;
        if (wsHint && s.workspacePath) wsHint.textContent = `当前生效目录：${s.workspacePath}（目录不存在时会自动创建）`;

        enableBtn.textContent = s.enabled ? '暂停微信接收' : '开启微信接收';
        enableBtn.disabled = !s.hasToken;

        const qrBox = document.getElementById('wechat-qr-panel');
        const qrHint = document.getElementById('wechat-qr-hint');
        const canvas = document.getElementById('wechat-qr-canvas');
        const login = s.login;
        if (login && (login.qrMatrix || login.state === 'expired')) {
            qrBox.classList.add('show');
            if (login.qrMatrix) drawQr(login.qrMatrix);
            if (canvas && login.qrMatrix) canvas.style.opacity = login.state === 'expired' ? '0.28' : '1';
            if (login.state === 'scanned') qrHint.textContent = '✅ 已扫码！请在手机微信里点击「确认」完成绑定…';
            else if (login.state === 'expired') qrHint.textContent = '二维码已过期，点击「重新扫码绑定」生成新二维码。';
            else qrHint.textContent = '请用手机微信「扫一扫」扫描左侧二维码，并在手机上确认（5 分钟内有效）。';
        } else {
            qrBox.classList.remove('show');
        }

        // Toast once when QR login transitions into connected
        const loginBtn = document.getElementById('wechat-login-btn');
        if (loginBtn) loginBtn.innerHTML = '<i class="ph ph-wechat-logo"></i> ' + (s.hasToken ? '重新扫码绑定微信' : '生成微信登录二维码');
        if (st === 'online' && s.login && s.login.state === 'done') seenOnlineFromPairing = true;
        if (s.enabled && st === 'online' && seenOnlineFromPairing) {
            seenOnlineFromPairing = false;
            if (typeof showNotification === 'function') showNotification('微信绑定成功，Bot 已上线！在手机微信里发消息即可遥控。', 'success', 4500);
        }
    }

    async function refreshStatus(silent = true) {
        if (!window.api || typeof window.api.wechatBotGetState !== 'function') return;
        try {
            const s = await window.api.wechatBotGetState();
            renderState(s);
        } catch (e) {
            if (!silent) {
                const el = document.getElementById('wechat-status-text');
                if (el) el.textContent = '查询状态失败：' + (e.message || e);
            }
        }
    }

    function bindEvents() {
        injectStyle();
        const loginBtn = document.getElementById('wechat-login-btn');
        if (!loginBtn || loginBtn.dataset.bound) return;
        loginBtn.dataset.bound = '1';

        loginBtn.addEventListener('click', async () => {
            loginBtn.disabled = true;
            try {
                const res = await window.api.wechatBotStartLogin();
                if (!res || !res.ok) {
                    if (typeof showNotification === 'function') showNotification('获取二维码失败：' + ((res && res.error) || '未知错误'), 'error');
                }
                await refreshStatus(false);
            } catch (e) {
                if (typeof showNotification === 'function') showNotification('获取二维码失败：' + (e.message || e), 'error');
            } finally {
                loginBtn.disabled = false;
            }
        });

        document.getElementById('wechat-cancel-qr-btn')?.addEventListener('click', async () => {
            await window.api.wechatBotCancelLogin();
            await refreshStatus(false);
        });

        document.getElementById('wechat-add-account-btn')?.addEventListener('click', async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            try {
                const r = await window.api.wechatBotStartAddAccountLogin();
                if (r && !r.ok && typeof showNotification === 'function') showNotification(r.error || '生成添加二维码失败', 'error');
                await refreshStatus(false);
            } finally {
                btn.disabled = false;
            }
        });

        document.getElementById('wechat-cancel-add-qr-btn')?.addEventListener('click', async () => {
            await window.api.wechatBotCancelAddAccountLogin();
            await refreshStatus(false);
        });

        document.getElementById('wechat-accounts-list')?.addEventListener('click', async (ev) => {
            const btn = ev.target && ev.target.closest ? ev.target.closest('button[data-wx-acc-action]') : null;
            if (!btn) return;
            const action = btn.dataset.wxAccAction;
            const accountId = btn.dataset.wxAccId;
            if (action === 'remove') {
                if (btn.dataset.confirmRemove !== '1') {
                    btn.dataset.confirmRemove = '1';
                    btn.textContent = '确认移除？再点一次';
                    setTimeout(() => { if (btn.isConnected) { btn.dataset.confirmRemove = ''; btn.textContent = '移除'; } }, 4000);
                    return;
                }
                await window.api.wechatBotRemoveAccount(accountId);
            } else if (action === 'enable' || action === 'disable') {
                await window.api.wechatBotSetAccountEnabled(accountId, action === 'enable');
            }
            await refreshStatus(false);
        });

        document.getElementById('wechat-workspace-save-btn')?.addEventListener('click', async () => {
            const input = document.getElementById('wechat-workspace-input');
            const res = await window.api.wechatBotSetWorkspace(input ? input.value : '');
            if (res && res.ok) {
                if (typeof showNotification === 'function') showNotification('已保存微信专用工作区：' + res.workspacePath, 'success');
                await refreshStatus(false);
            } else if (typeof showNotification === 'function') {
                showNotification('工作区目录保存失败：' + ((res && res.error) || '无效路径'), 'error');
            }
        });

        document.getElementById('wechat-workspace-browse-btn')?.addEventListener('click', async () => {
            const res = await window.api.wechatBotPickWorkspace();
            if (res && res.ok) {
                if (typeof showNotification === 'function') showNotification('已保存微信专用工作区：' + res.workspacePath, 'success');
                await refreshStatus(false);
            } else if (res && !res.canceled && typeof showNotification === 'function') {
                showNotification('选择目录失败：' + (res.error || '未知错误'), 'error');
            }
        });

        document.getElementById('wechat-enable-btn')?.addEventListener('click', async () => {
            const next = !(lastState && lastState.enabled);
            const res = await window.api.wechatBotSetEnabled(next);
            if (res && !res.ok && typeof showNotification === 'function') showNotification(res.error || '切换失败', 'warn');
            await refreshStatus(false);
        });

        const discBtn = document.getElementById('wechat-disconnect-btn');
        discBtn?.addEventListener('click', async () => {
            if (discBtn.dataset.confirming !== '1') {
                discBtn.dataset.confirming = '1';
                discBtn.textContent = '确认断开并清除绑定？（再点一次确认）';
                discBtn.classList.add('wxb-danger');
                if (disconnectConfirmTimer) clearTimeout(disconnectConfirmTimer);
                disconnectConfirmTimer = setTimeout(() => {
                    discBtn.dataset.confirming = '0';
                    discBtn.textContent = '断开并清除绑定';
                    discBtn.classList.remove('wxb-danger');
                }, 4500);
                return;
            }
            clearTimeout(disconnectConfirmTimer);
            discBtn.dataset.confirming = '0';
            discBtn.textContent = '断开并清除绑定';
            discBtn.classList.remove('wxb-danger');
            await window.api.wechatBotDisconnect();
            if (typeof showNotification === 'function') showNotification('已断开微信绑定', 'info');
            await refreshStatus(false);
        });

        document.querySelector('.settings-tab[data-tab="tab-wechat"]')?.addEventListener('click', () => {
            refreshStatus(false);
            startPollingTimer();
        });

        const modal = document.getElementById('settings-modal');
        if (modal && typeof MutationObserver !== 'undefined') {
            new MutationObserver(() => {
                if (isModalOpen() && isTabActive()) { refreshStatus(); startPollingTimer(); }
            }).observe(modal, { attributes: true, attributeFilter: ['style', 'class'] });
        }

        if (window.api && typeof window.api.onWechatBotStatus === 'function') {
            window.api.onWechatBotStatus(s => { if (isModalOpen() && isTabActive()) renderState(s); });
        }

        refreshTimer = setInterval(() => {
            if (isModalOpen() && isTabActive()) refreshStatus();
        }, 2500);
        void refreshTimer;

        // Always fetch initial status quietly so settings badge is accurate when tab first opened.
        refreshStatus();
    }

    function startPollingTimer() { void refreshTimer; }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindEvents);
    else bindEvents();

    window.WechatSettings = { refresh: refreshStatus, render: renderState };
})();
