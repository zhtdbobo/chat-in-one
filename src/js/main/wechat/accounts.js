'use strict';

// Multi-account registry on top of WechatBotManager.
// - Primary account keeps the existing wechat-bot/state.json and all existing behavior.
// - Each additional whitelisted WeChat account runs in its own WechatBotManager
//   instance (own safeStorage-encrypted bot_token, own getupdates cursor, own chat
//   history and context), sharing only the configured WeChat workspace.
// - Accounts are added by scanning a QR code on desktop ("添加账号扫码"), never by
//   overwriting the primary binding.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WechatBotManager, maskId } = require('./wechatBot');

function cleanLabel(s, maxLen = 40) {
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

class WechatAccountRegistry {
    constructor(options = {}) {
        this.primary = options.primary || null;
        this.appUserDataDir = options.appUserDataDir || (this.primary && this.primary.userDataDir) || '';
        this.accountsDir = path.join(this.appUserDataDir, 'wechat-accounts');
        this.registryPath = path.join(this.accountsDir, 'registry.json');
        this.factory = options.managerFactory || ((opts) => new WechatBotManager(opts));
        this.notifyDesktopFn = options.notifyDesktopFn || (this.primary ? (channel, payload) => {
            try { this.primary.deps.notifyDesktop(channel, payload); } catch (_) {}
        } : () => {});

        this.slots = new Map(); // accountId -> WechatBotManager (persisted/accepted slots only)
        this.addingSlot = null; // transient manager handling add-account QR login
        this.addingAccountId = '';
    }

    slotUserDataDir(accountId) {
        return path.join(this.accountsDir, String(accountId));
    }

    readRegistryIds() {
        try {
            const raw = JSON.parse(fs.readFileSync(this.registryPath, 'utf8'));
            if (raw && Array.isArray(raw.accountIds)) {
                return raw.accountIds.filter(id => typeof id === 'string' && /^acc-[0-9a-f]{12}$/.test(id)).slice(0, 16);
            }
        } catch (_) {}
        return [];
    }

    writeRegistryIds(ids) {
        try {
            fs.mkdirSync(this.accountsDir, { recursive: true });
            const uniq = Array.from(new Set(ids)).filter(id => this.slots.has(id)).slice(0, 16);
            const tmp = this.registryPath + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify({ version: 1, accountIds: uniq }, null, 2), 'utf8');
            fs.renameSync(tmp, this.registryPath);
        } catch (_) {}
    }

    _createSlotManager(accountId, label) {
        const self = this;
        const mgr = this.factory({
            userDataDir: this.slotUserDataDir(accountId),
            accountId,
            dedicatedChatOnly: true,
            slotLabel: label || ('微信' + String((self.slots.size + 2)).padStart(2, '0')),
            defaultWechatWorkspacePath: (this.primary && this.primary.data.workspacePath) || undefined,
            notifyDesktopFn: (channel, payload) => { try { self.notifyDesktopFn(channel, payload); } catch (_) {} },
            onConnectedFn: info => self._onSlotConnected(accountId, info, mgr)
        });
        // Forward slot status changes to desktop as combined status (also for refresh timers).
        const origNotify = mgr._notify.bind(mgr);
        mgr._notify = () => { try { origNotify(); } catch (_) {} self.broadcastStatus(); };
        return mgr;
    }

    _existingTokens(excludeMgr = null) {
        const set = new Set();
        if (this.primary && this.primary.token && this.primary !== excludeMgr) set.add(this.primary.token);
        for (const m of this.slots.values()) if (m.token && m !== excludeMgr) set.add(m.token);
        return set;
    }

    _existingOwners(excludeMgr = null) {
        const set = new Set();
        if (this.primary && this.primary.data.ownerUserId && this.primary !== excludeMgr) set.add(this.primary.data.ownerUserId);
        for (const m of this.slots.values()) if (m.data.ownerUserId && m !== excludeMgr) set.add(m.data.ownerUserId);
        return set;
    }

    _onSlotConnected(accountId, info, mgr) {
        // Reject duplicate bot tokens (two pollers on one token would fight over cursor)
        // and reject binding the same WeChat user twice.
        if (this._existingTokens(mgr).has(info.token) || this._existingOwners(mgr).has(info.ownerUserId)) {
            return { accepted: false };
        }
        // Adopt shared workspace path and persist slot state (token encrypted by safeStorage).
        if (this.primary && this.primary.data.workspacePath) mgr.data.workspacePath = this.primary.data.workspacePath;
        mgr.slotLabel = mgr.slotLabel || ('微信' + String(this.slots.size + 2).padStart(2, '0'));
        this.slots.set(accountId, mgr);
        const ids = Array.from(this.slots.keys());
        this.writeRegistryIds(ids);
        this.addingSlot = null;
        this.addingAccountId = '';
        setImmediate(() => this.broadcastStatus());
        return { accepted: true };
    }

    // Restore secondary accounts saved on previous runs (called once at startup).
    restore() {
        const ids = this.readRegistryIds();
        for (const id of ids) {
            if (this.slots.has(id)) continue;
            try {
                const label = '微信' + String(this.slots.size + 2).padStart(2, '0');
                const mgr = this._createSlotManager(id, label);
                mgr.slotLabel = label;
                this.slots.set(id, mgr);
                if (mgr.data.enabled && mgr.token && !mgr.polling) {
                    try { mgr.setEnabled(true); } catch (_) {}
                }
            } catch (_) {}
        }
        this.broadcastStatus();
        return this.listAccounts();
    }

    async startAddAccountLogin() {
        if (!this.primary || !this.primary.token || !this.primary.data.ownerUserId) {
            return { ok: false, error: '请先绑定主微信账号后，再扫码添加白名单账号。' };
        }
        this.cancelAddAccountLogin();
        const accountId = 'acc-' + crypto.randomBytes(6).toString('hex');
        const label = '微信' + String(this.slots.size + 2).padStart(2, '0');
        const mgr = this._createSlotManager(accountId, label);
        this.addingSlot = mgr;
        this.addingAccountId = accountId;
        try {
            const r = await mgr.startLogin();
            if (!r || !r.ok) {
                this._cleanupTransientSlot(mgr, accountId);
                return { ok: false, error: (r && r.error) || '获取二维码失败' };
            }
            this.broadcastStatus();
            return { ok: true, accountId };
        } catch (e) {
            this._cleanupTransientSlot(mgr, accountId);
            return { ok: false, error: cleanLabel(e && e.message || e, 120) };
        }
    }

    _cleanupTransientSlot(mgr, accountId) {
        try { mgr.cancelLogin(); } catch (_) {}
        try { mgr.disconnect(); } catch (_) {}
        try { mgr._stopPolling(); } catch (_) {}
        if (!this.slots.has(accountId)) {
            try { fs.rmSync(this.slotUserDataDir(accountId), { recursive: true, force: true }); } catch (_) {}
        }
    }

    cancelAddAccountLogin() {
        if (this.addingSlot) {
            const mgr = this.addingSlot;
            const id = this.addingAccountId;
            this.addingSlot = null;
            this.addingAccountId = '';
            this._cleanupTransientSlot(mgr, id);
        }
        this.broadcastStatus();
        return { ok: true };
    }

    async setAccountEnabled(accountId, enabled) {
        if (!accountId || accountId === this.primary.accountId || accountId === 'primary') {
            return this.primary.setEnabled(enabled === true);
        }
        const mgr = this.slots.get(accountId);
        if (!mgr) return { ok: false, error: '未找到该白名单账号' };
        const r = await mgr.setEnabled(enabled === true);
        this.broadcastStatus();
        return r;
    }

    removeAccount(accountId) {
        if (!accountId || !this.slots.has(accountId)) return { ok: false, error: '未找到该白名单账号（主账号请在上方断开）' };
        const mgr = this.slots.get(accountId);
        try { mgr.disconnect(); } catch (_) {}
        try { mgr.shutdownSync(); } catch (_) {}
        this.slots.delete(accountId);
        this.writeRegistryIds(Array.from(this.slots.keys()));
        try { fs.rmSync(this.slotUserDataDir(accountId), { recursive: true, force: true }); } catch (_) {}
        this.broadcastStatus();
        return { ok: true };
    }

    async setWorkspaceForAll(inputPath) {
        const res = this.primary.setWorkspacePath(inputPath);
        if (!res || !res.ok) return res;
        for (const mgr of this.slots.values()) {
            try { mgr.setWorkspacePath(inputPath); } catch (_) {}
        }
        this.broadcastStatus();
        return res;
    }

    shutdownAll() {
        for (const mgr of this.slots.values()) {
            try { mgr.shutdownSync(); } catch (_) {}
        }
        if (this.addingSlot) { try { this.addingSlot.shutdownSync(); } catch (_) {} }
    }

    _accountSummary(accountId, label, mgr, isPrimary) {
        const st = mgr.getStatus();
        const owner = st.ownerMasked || '';
        return {
            accountId,
            isPrimary: !!isPrimary,
            label: isPrimary ? '主账号' : (label || mgr.slotLabel || '白名单账号'),
            enabled: st.enabled === true,
            state: st.state,
            statusText: st.statusText || '',
            hasToken: !!st.hasToken,
            ownerMasked: owner,
            botIdShort: st.botId ? String(st.botId).slice(0, 10) + '…' : '',
            targetTitle: st.targetTitle || '',
            targetModel: st.targetModel || '',
            hasActiveRun: !!(st.activeRun),
            pendingApprovals: st.pendingApprovals || 0,
            lastError: st.lastError || '',
            ownerTag: cleanLabel(owner, 24)
        };
    }

    listAccounts() {
        const out = [];
        if (this.primary) out.push(this._accountSummary(this.primary.accountId || 'primary', '主账号', this.primary, true));
        let idx = 2;
        for (const [id, mgr] of this.slots.entries()) {
            out.push(this._accountSummary(id, mgr.slotLabel || ('白名单账号 ' + idx), mgr, false));
            idx++;
        }
        return out;
    }

    getAddLoginProjection() {
        if (!this.addingSlot) return null;
        const ls = this.addingSlot.loginSession;
        const showQr = ls && (ls.state === 'waiting' || ls.state === 'scanned');
        return {
            state: ls ? ls.state : 'starting',
            expiresAt: ls ? ls.expiresAt : 0,
            qrMatrix: showQr ? ls.qrMatrix : null,
            error: ls && ls.error ? cleanLabel(ls.error, 140) : ''
        };
    }

    getCombinedStatus() {
        const base = this.primary.getStatus();
        return {
            ...base,
            accounts: this.listAccounts(),
            addLogin: this.getAddLoginProjection()
        };
    }

    broadcastStatus() {
        try { this.notifyDesktopFn('wechat-bot-status', this.getCombinedStatus()); } catch (_) {}
    }
}

module.exports = { WechatAccountRegistry, cleanLabel };
