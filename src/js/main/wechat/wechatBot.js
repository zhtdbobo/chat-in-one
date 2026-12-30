'use strict';

// WeChat official iLink Bot runtime for LightPilot.
// - QR login via WeChat official bot channel; bot_token encrypted with safeStorage
//   (DPAPI on Windows) and never written to disk in plaintext.
// - Strict owner-only access: only ilink_user_id that confirmed the QR can control;
//   every message deduplicated and polled with persistent get_updates_buf cursor.
// - WeChat messages run through LightPilot's real Agent loop and persist into the
//   target chat's messages so both desktop and WeChat share the same conversation.
// - Approvals from WeChat-initiated runs push a prompt to WeChat; owner replies
//   y / n (optionally with reason or 4-char code) to allow_once / deny.
// - Pairing management is desktop-local only (handleTrusted IPC).

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createIlinkClient, chunkText } = require('./ilinkClient');

const MAX_REPLY_FOR_WECHAT = 16000;
const APPROVAL_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_WECHAT_WORKSPACE_PATH = 'D:\\Program\\Compiler\\GitFile\\LightPilot-app';

function maskId(id) {
    const s = String(id || '');
    if (!s) return '';
    if (s.length <= 6) return s.slice(0, 2) + '***';
    return s.slice(0, 4) + '…' + s.slice(-4);
}

function cleanOneLine(value, maxLen = 300) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function firstModelOfProvider(p) {
    if (!p) return '';
    const raw = p.visibleModels || p.models;
    const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
    for (const item of list) {
        const m = String(item || '').trim();
        if (m) return m;
    }
    return '';
}

function buildModelOptions(settings) {
    const options = [];
    const providers = Array.isArray(settings.providers) ? settings.providers : [];
    for (const p of providers) {
        if (!p || !p.id) continue;
        const raw = p.visibleModels || p.models;
        const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
        for (const item of list) {
            const modelId = String(item || '').trim();
            if (!modelId) continue;
            options.push({ value: `${p.id}|${modelId}`, label: `${modelId}（${p.name || p.id}）`, providerId: p.id, modelName: modelId });
            if (options.length >= 80) return options;
        }
    }
    return options;
}

function defaultModelString(settings) {
    if (typeof settings.lastUsedModel === 'string' && settings.lastUsedModel.includes('|')) return settings.lastUsedModel;
    const providers = Array.isArray(settings.providers) ? settings.providers : [];
    for (const p of providers) {
        const m = firstModelOfProvider(p);
        if (p && p.id && m) return `${p.id}|${m}`;
    }
    return '';
}

function extractMessageText(content) {
    if (typeof content === 'string') return content;
    if (content && typeof content === 'object' && !Array.isArray(content) && typeof content.content === 'string') return content.content;
    if (Array.isArray(content)) {
        return content.map(part => (part && typeof part.text === 'string') ? part.text : (typeof part === 'string' ? part : '')).join('');
    }
    return content == null ? '' : String(content);
}

function extractTextFromItems(msg) {
    const items = Array.isArray(msg && msg.item_list) ? msg.item_list : [];
    const texts = [];
    let hasMediaOnly = false;
    for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 1 && item.text_item && item.text_item.text !== undefined) texts.push(String(item.text_item.text));
        else if (item.type === 3 && item.voice_item && item.voice_item.text !== undefined) texts.push(String(item.voice_item.text));
        else hasMediaOnly = true;
    }
    return { text: texts.join('\n').trim(), hasMediaOnly };
}

function formatApprovalSummary(payload = {}) {
    const toolName = payload.toolName || payload.tool || payload.name || payload.toolDisplayName || '工具操作';
    const args = payload.args && typeof payload.args === 'object' ? payload.args : (payload.arguments && typeof payload.arguments === 'object' ? payload.arguments : {});
    const candidate = args.command ?? payload.command ?? args.path ?? payload.path ?? args.file_path ?? args.targetPath ?? payload.reason;
    const summary = cleanOneLine(candidate !== undefined ? candidate : JSON.stringify(args || {}), 420);
    const risk = Array.isArray(payload.riskTags) && payload.riskTags.length ? '风险标签：' + payload.riskTags.slice(0, 4).join('、') : '';
    const purpose = payload.purpose ? '目的：' + cleanOneLine(payload.purpose, 120) : '';
    const lines = [`工具：${cleanOneLine(toolName, 60)}`];
    if (summary) lines.push(`内容：${summary}`);
    if (purpose) lines.push(purpose);
    if (risk) lines.push(risk);
    return lines.join('\n');
}

class WechatBotManager {
    constructor(options = {}) {
        this.userDataDir = options.userDataDir || (options.app ? options.app.getPath('userData') : os.tmpdir());
        this.stateDir = path.join(this.userDataDir, 'wechat-bot');
        this.statePath = path.join(this.stateDir, 'state.json');
        this.defaultWechatWorkspacePath = options.defaultWechatWorkspacePath || DEFAULT_WECHAT_WORKSPACE_PATH;
        this.safeStorage = options.safeStorageLike !== undefined ? options.safeStorageLike : this._defaultSafeStorage();
        this.now = options.nowFn || (() => Date.now());
        this.sleepFn = options.sleepFn || ((ms, signal) => this._defaultSleep(ms, signal));
        this.qrcodeFactory = options.qrcodeFactory || null;

        this.deps = {
            getStore: options.getStoreFn || (() => require('../store').getStore()),
            runAgent: options.runAgentFn || ((event, req) => require('../agent/loop').handleAgentRequest(event, req)),
            stopStream: options.stopStreamFn || ((event, ids) => require('../stream').stopStream(event, ids)),
            resolveApproval: options.resolveApprovalFn || (payload => require('../agent/approvals').resolveApproval(payload)),
            cancelRunApprovals: options.cancelRunApprovalsFn || (id => require('../agent/approvals').cancelRunApprovals(id)),
            reconcileRuns: options.reconcileRunsFn || (() => { try { return require('../agent/session').reconcileAgentRuns(); } catch (_) { return null; } }),
            permissionMode: options.getPermissionModeFn || (chatId => { try { return require('../agent/permissionState').getPermissionMode(chatId); } catch (_) { return 'standard'; } }),
            resolveModelInfo: options.resolveModelInfoFn || ((pid, mid) => require('../llm/capabilities').resolveModelInfo(pid, mid)),
            workspaces: options.workspacesModule || null,
            localTerminal: options.localTerminalModule || null,
            workspaceFiles: options.workspaceFilesModule || null,
            notifyDesktop: options.notifyDesktopFn || (() => {})
        };

        this.client = options.ilinkClient || createIlinkClient({ fetchFn: options.fetchFn || null });

        this.data = {
            version: 1, enabled: false, baseUrl: this.client.baseUrlDefault || 'https://ilinkai.weixin.qq.com',
            botId: '', ownerUserId: '', tokenEnc: '', tokenStorage: '',
            cursor: '', contextTokens: {}, contextTokenTimes: {}, targetChatId: '',
            workspacePath: this.defaultWechatWorkspacePath
        };
        this.token = '';
        this.state = 'off'; // off | starting | connecting | online | expired
        this.statusText = '未开启微信连接';
        this.lastError = '';
        this.lastPollAt = 0;
        this.lastMessageAt = 0;
        this.polling = false;
        this.pollAbortController = null;
        this.loginSession = null;
        this.loginAbortController = null;
        this.activeRun = null;
        this.pendingApprovals = new Map(); // approvalId -> { approvalId, requestId, code, summary }
        this.seenIds = new Set();
        this.seenOrder = [];
        this.lastListedChatIds = [];
        this.statusSeq = 0;

        this._loadState();
    }

    _defaultSafeStorage() {
        try {
            const { safeStorage } = require('electron');
            if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) return safeStorage;
        } catch (_) {}
        return null;
    }

    _defaultSleep(ms, signal) {
        if (!ms || ms <= 0) return Promise.resolve();
        return new Promise(resolve => {
            const t = setTimeout(done, ms);
            const onAbort = () => done();
            function done() { clearTimeout(t); if (signal) signal.removeEventListener('abort', onAbort); resolve(); }
            if (signal) {
                if (signal.aborted) { clearTimeout(t); return resolve(); }
                signal.addEventListener('abort', onAbort, { once: true });
            }
        });
    }

    _loadState() {
        try {
            if (!fs.existsSync(this.statePath)) return;
            const raw = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
            if (!raw || typeof raw !== 'object') return;
            for (const key of ['enabled', 'baseUrl', 'botId', 'ownerUserId', 'tokenEnc', 'tokenStorage', 'cursor', 'targetChatId', 'workspacePath']) {
                if (raw[key] !== undefined) this.data[key] = raw[key];
            }
            this.data.contextTokens = raw.contextTokens && typeof raw.contextTokens === 'object' ? raw.contextTokens : {};
            this.data.contextTokenTimes = raw.contextTokenTimes && typeof raw.contextTokenTimes === 'object' ? raw.contextTokenTimes : {};
            if (this.data.tokenEnc && this.safeStorage) {
                try {
                    this.token = this.safeStorage.decryptString(Buffer.from(this.data.tokenEnc, 'base64'));
                    if (this.token && this.data.enabled) {
                        this.state = 'connecting';
                        this.statusText = '已读取绑定信息，准备连接微信…';
                    }
                } catch (_) {
                    this.token = '';
                    this.data.tokenEnc = '';
                    this.data.tokenStorage = '';
                    this.data.enabled = false;
                    this.statusText = '本机令牌无法解密（可能更换过系统用户），请重新扫码绑定';
                }
            } else if (this.data.tokenEnc) {
                // Token was never stored plaintext; without safeStorage cannot restore
                this.data.tokenEnc = '';
                this.data.enabled = false;
            }
        } catch (e) {
            this.lastError = '读取微信连接配置失败: ' + cleanOneLine(e.message, 120);
        }
    }

    _persistState() {
        try {
            fs.mkdirSync(this.stateDir, { recursive: true });
            // Hard guarantee: raw bot_token never written to disk.
            const diskObj = {
                ...this.data,
                tokenEnc: (this.data.tokenStorage === 'safeStorage' && this.safeStorage) ? this.data.tokenEnc : ''
            };
            const tmp = this.statePath + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(diskObj, null, 2), { mode: 0o600, encoding: 'utf8' });
            fs.renameSync(tmp, this.statePath);
        } catch (e) {
            this.lastError = '保存微信连接状态失败: ' + cleanOneLine(e.message, 120);
        }
    }

    _notify() {
        try { this.deps.notifyDesktop('wechat-bot-status', this.getStatus()); } catch (_) {}
    }

    _setState(state, text) {
        this.state = state;
        this.statusText = text || this.statusText;
        this._notify();
    }

    getStatus() {
        let targetTitle = '';
        let targetModel = '';
        try {
            const store = this.deps.getStore();
            const chats = store ? (store.get('chats') || []) : [];
            const c = Array.isArray(chats) ? chats.find(x => x && x.id === this.data.targetChatId) : null;
            if (c) { targetTitle = c.title || ''; targetModel = c.model || ''; }
        } catch (_) {}

        const ls = this.loginSession;
        const showQr = ls && (ls.state === 'waiting' || ls.state === 'scanned');
        return {
            ok: true,
            seq: ++this.statusSeq,
            enabled: this.data.enabled === true,
            state: this.state,
            statusText: this.statusText,
            hasToken: !!this.token,
            tokenStorage: this.data.tokenStorage || '',
            botId: this.data.botId,
            ownerMasked: maskId(this.data.ownerUserId),
            targetChatId: this.data.targetChatId,
            workspacePath: this.data.workspacePath || this.defaultWechatWorkspacePath,
            targetTitle,
            targetModel,
            activeRun: this.activeRun ? { requestId: this.activeRun.requestId, chatId: this.activeRun.chatId, startedAt: this.activeRun.startedAt } : null,
            pendingApprovals: this.pendingApprovals.size,
            lastError: this.lastError,
            lastPollAt: this.lastPollAt,
            lastMessageAt: this.lastMessageAt,
            login: ls ? {
                state: ls.state,
                expiresAt: ls.expiresAt,
                qrText: showQr ? ls.qrContent : '',
                qrMatrix: showQr ? ls.qrMatrix : null
            } : null
        };
    }

    _makeQrMatrix(text) {
        const factory = this.qrcodeFactory || require('../../vendor/qrcode');
        const q = factory(0, 'M');
        q.addData(String(text));
        q.make();
        const n = q.getModuleCount();
        const rows = [];
        for (let r = 0; r < n; r++) {
            const row = [];
            for (let c = 0; c < n; c++) row.push(q.isDark(r, c) ? 1 : 0);
            rows.push(row);
        }
        return rows;
    }

    async startLogin() {
        this.cancelLogin();
        try {
            const started = await this.client.loginStart();
            const session = {
                loginId: 'wxlogin_' + crypto.randomBytes(8).toString('hex'),
                qrcode: started.qrcode,
                qrContent: started.qrContent,
                qrMatrix: this._makeQrMatrix(started.qrContent),
                expiresAt: this.now() + 5 * 60 * 1000,
                state: 'waiting',
                cancelled: false
            };
            this.loginSession = session;
            this.loginAbortController = new AbortController();
            const signal = this.loginAbortController.signal;
            void this._runLoginLoop(session, signal);
            return { ok: true, loginId: session.loginId, expiresAt: session.expiresAt };
        } catch (e) {
            return { ok: false, error: cleanOneLine(e && e.message || e, 200) };
        }
    }

    cancelLogin() {
        if (this.loginSession) this.loginSession.cancelled = true;
        if (this.loginAbortController) {
            try { this.loginAbortController.abort(); } catch (_) {}
            this.loginAbortController = null;
        }
        if (this.loginSession && this.loginSession.state !== 'done') this.loginSession = null;
    }

    async _runLoginLoop(session, signal) {
        let fastFailures = 0;
        while (!session.cancelled && !signal.aborted && this.now() < session.expiresAt) {
            if (this.loginSession !== session) return;
            const startedAt = Date.now();
            try {
                const res = await this.client.loginWait(session.qrcode, 35000, signal);
                if (session.cancelled || signal.aborted || this.loginSession !== session) return;
                if (res.status === 'waiting') {
                    if (Date.now() - startedAt < 500) await this.sleepFn(1200, signal);
                    continue;
                }
                if (res.status === 'scanned') {
                    session.state = 'scanned';
                    this._notify();
                    continue;
                }
                if (res.status === 'expired' || res.status === 'cancelled') {
                    session.state = 'expired';
                    this._notify();
                    return;
                }
                if (res.status === 'done') {
                    if (!res.ownerUserId) throw new Error('扫码响应缺少绑定用户标识 ilink_user_id');
                    session.state = 'done';
                    this._applyConnection(res);
                    this._notify();
                    this._startPolling();
                    // Clear QR after a moment so settings modal can show success then QR disappears.
                    setTimeout(() => {
                        if (this.loginSession === session) this.loginSession = null;
                    }, 1500).unref?.();
                    return;
                }
            } catch (e) {
                if (session.cancelled || signal.aborted || this.loginSession !== session) return;
                fastFailures++;
                if (e && e.code === 'untrusted_baseurl') {
                    session.state = 'expired';
                    this.lastError = e.message;
                    this._notify();
                    return;
                }
                const delay = Math.min(10000, 1500 * Math.min(fastFailures, 4));
                await this.sleepFn(delay, signal);
            }
        }
        if (!session.cancelled && this.loginSession === session && session.state !== 'done') {
            session.state = 'expired';
            this._notify();
        }
    }

    _applyConnection(res) {
        this.token = String(res.token);
        this.data.baseUrl = res.baseUrl || this.data.baseUrl;
        this.data.botId = String(res.botId || '');
        this.data.ownerUserId = String(res.ownerUserId || '');
        this.data.cursor = '';
        this.data.contextTokens = {};
        this.data.contextTokenTimes = {};
        this.data.enabled = true;
        this.state = 'starting';
        this.statusText = '正在连接微信服务器…';
        this.lastError = '';
        if (this.safeStorage) {
            try {
                this.data.tokenEnc = this.safeStorage.encryptString(this.token).toString('base64');
                this.data.tokenStorage = 'safeStorage';
            } catch (_) {
                this.data.tokenEnc = '';
                this.data.tokenStorage = 'memory-only';
            }
        } else {
            // Never persist plaintext token. Session works until app restart.
            this.data.tokenEnc = '';
            this.data.tokenStorage = 'memory-only';
        }
        this._persistState();
    }

    async setEnabled(enabled) {
        if (enabled) {
            if (!this.token) return { ok: false, code: 'not_paired', error: '尚未绑定微信，请先扫码登录' };
            this.data.enabled = true;
            this._persistState();
            this._startPolling();
            return { ok: true };
        }
        this.data.enabled = false;
        this._persistState();
        this._stopPolling();
        this._abortActiveRun();
        this._setState('off', '微信连接已暂停（绑定信息已保留）');
        return { ok: true };
    }

    disconnect() {
        this.cancelLogin();
        this.data.enabled = false;
        this._stopPolling();
        this._abortActiveRun();
        this.token = '';
        this.data.tokenEnc = '';
        this.data.tokenStorage = '';
        this.data.botId = '';
        this.data.ownerUserId = '';
        this.data.cursor = '';
        this.data.contextTokens = {};
        this.data.contextTokenTimes = {};
        this.pendingApprovals.clear();
        this._persistState();
        this._setState('off', '已断开并清除微信绑定（需重新扫码才能再用）');
        return { ok: true };
    }

    _abortActiveRun() {
        if (this.activeRun) {
            try { this.deps.stopStream({}, [this.activeRun.requestId]); } catch (_) {}
            try { this.deps.cancelRunApprovals(this.activeRun.requestId); } catch (_) {}
        }
    }

    shutdownSync() {
        this.cancelLogin();
        this._stopPolling();
        this._abortActiveRun();
    }

    _startPolling() {
        const oldActive = this.polling && this.pollAbortController && !this.pollAbortController.signal.aborted;
        if (oldActive || !this.token) return;
        if (this.pollAbortController) { try { this.pollAbortController.abort(); } catch (_) {} }
        this.pollRunToken = (this.pollRunToken || 0) + 1;
        const gen = this.pollRunToken;
        this.polling = true;
        this.pollAbortController = new AbortController();
        const signal = this.pollAbortController.signal;
        void this._pollLoop(signal, gen).catch(err => {
            if (gen === this.pollRunToken) this.polling = false;
            if (!signal.aborted) this._setState('error', '微信连接异常退出：' + cleanOneLine(err && err.message, 120));
        });
    }

    _stopPolling() {
        this.pollRunToken = (this.pollRunToken || 0) + 1;
        if (this.pollAbortController) {
            try { this.pollAbortController.abort(); } catch (_) {}
            this.pollAbortController = null;
        }
    }

    async _pollLoop(signal, gen) {
        try {
            await this.client.notifyStart(this.data.baseUrl, this.token, { signal });
        } catch (e) {
            if (signal.aborted) { this.polling = false; return; }
            if (e && (e.code === 'session_expired' || e.code === 'token_refused' || e.permanent)) {
                this.data.enabled = false;
                this._persistState();
                this._setState('expired', e.message || '微信登录已过期，请重新扫码');
                this.polling = false;
                return;
            }
            // Non-fatal notifyStart failure: still try getupdates
        }

        if (signal.aborted) { this.polling = false; return; }
        this._setState('online', '微信已连接，正在接收你的消息');
        let failCount = 0;

        while (!signal.aborted && this.data.enabled && this.token && gen === this.pollRunToken) {
            try {
                const res = await this.client.getUpdates(this.data.baseUrl, this.token, this.data.cursor, { signal });
                if (signal.aborted || !this.data.enabled) break;
                this.lastPollAt = this.now();
                failCount = 0;
                if (this.state !== 'online') this._setState('online', '微信已连接，正在接收你的消息');
                this.data.cursor = res.cursor || this.data.cursor || '';

                for (const msg of res.msgs || []) {
                    if (signal.aborted || !this.data.enabled) break;
                    // Dispatch WITHOUT awaiting full Agent completion: a run may wait for
                    // approval from the next getupdates batch, and /stop or y/n must arrive.
                    void Promise.resolve(this._handleIncomingMessage(msg, signal)).catch(err => {
                        void this._replyToOwner('处理这条消息时出错：' + cleanOneLine(err && err.message, 120)).catch(() => {});
                    });
                }
                this._persistCursorAndTokens();
            } catch (e) {
                if (signal.aborted || e.abortedByCaller) break;
                if (e && (e.code === 'session_expired' || e.code === 'token_refused' || e.permanent)) {
                    this.data.enabled = false;
                    this._persistState();
                    this._setState('expired', e.message || '微信会话已过期，请重新扫码');
                    this.polling = false;
                    return;
                }
                failCount++;
                if (e && e.code !== 'timeout') {
                    this.lastError = cleanOneLine(e.message, 120);
                    this._setState('connecting', '微信连接波动，正在自动重连…');
                }
                const delay = e && e.code === 'timeout' ? 250 : Math.min(30000, 1500 * Math.pow(2, Math.min(failCount - 1, 4)));
                await this.sleepFn(delay, signal);
            }
        }
        if (gen === this.pollRunToken) this.polling = false;
        if (gen === this.pollRunToken && !this.data.enabled && this.state !== 'expired' && this.state !== 'off') {
            this._setState('off', '微信连接已暂停');
        }
    }

    _persistCursorAndTokens() {
        // Prune token maps to <= 50 most recent
        const entries = Object.entries(this.data.contextTokenTimes || {}).sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 50);
        const keep = new Set(entries.map(e => e[0]));
        for (const k of Object.keys(this.data.contextTokens)) if (!keep.has(k)) delete this.data.contextTokens[k];
        this._persistState();
    }

    _noteSeenMessage(msg, userId) {
        const explicit = [msg.client_id, msg.message_id, msg.msg_id, msg.msgid, msg.seq].find(v => (typeof v === 'string' && v) || typeof v === 'number');
        const id = explicit !== undefined
            ? String(explicit)
            : crypto.createHash('sha256').update(JSON.stringify([userId, msg.create_time || msg.timestamp || '', msg.context_token || '', extractTextFromItems(msg).text])).digest('hex').slice(0, 32);
        if (this.seenIds.has(id)) return false;
        this.seenIds.add(id);
        this.seenOrder.push(id);
        while (this.seenOrder.length > 500) this.seenIds.delete(this.seenOrder.shift());
        return true;
    }

    async _handleIncomingMessage(msg, signal) {
        if (!msg || typeof msg !== 'object') return;
        const userId = String(msg.from_user_id || '');
        if (!userId || userId === this.data.botId) return;
        // message_type 1 = user message, 2 = bot reply (skip any echo of our own messages)
        if (msg.message_type !== undefined && Number(msg.message_type) !== 1) return;
        if (!this._noteSeenMessage(msg, userId)) return;

        // Record context_token for owner so replies always attach freshest context
        if (this.data.ownerUserId && userId === this.data.ownerUserId && typeof msg.context_token === 'string' && msg.context_token) {
            const rawTime = Number(msg.create_time ?? msg.timestamp);
            const t = Number.isFinite(rawTime) && rawTime > 0 ? rawTime : this.now();
            const prevT = Number(this.data.contextTokenTimes[userId] || 0);
            if (t >= prevT) {
                this.data.contextTokens[userId] = msg.context_token;
                this.data.contextTokenTimes[userId] = t;
            }
        }

        // Strict owner whitelist — only the account that scanned QR may control the PC
        if (!this.data.ownerUserId || userId !== this.data.ownerUserId) return;

        const { text, hasMediaOnly } = extractTextFromItems(msg);
        if (!text) {
            if (hasMediaOnly) {
                await this._replyToOwner('已收到非文字消息。微信遥控目前主要处理文字和语音转文字：直接发文字任务即可，或发 /help 查看指令列表。');
            }
            return;
        }
        this.lastMessageAt = this.now();
        const contextToken = (typeof msg.context_token === 'string' && msg.context_token) || this.data.contextTokens[userId] || '';
        await this.handleOwnerText(text, contextToken, signal);
    }

    async _replyToOwner(text, contextTokenOverride) {
        if (!this.token || !this.data.ownerUserId) return { ok: false };
        const ctx = contextTokenOverride || this.data.contextTokens[this.data.ownerUserId] || '';
        const trimmed = String(text || '').length > MAX_REPLY_FOR_WECHAT
            ? String(text).slice(0, MAX_REPLY_FOR_WECHAT) + '\n…（内容较长已截取，完整结果可在电脑端查看）'
            : String(text || '');
        return this.client.sendText(this.data.baseUrl, this.token, this.data.ownerUserId, ctx, trimmed || '（完成）', {
            sleepFn: (ms, sig) => this.sleepFn(ms, sig),
            signal: null // replies must not be cancelled by poll loop signal; send independently
        });
    }

    // ---------------- Approvals from WeChat-initiated runs ----------------

    _recordWechatApproval(payload, requestId) {
        const approvalId = String(payload.approvalId || '');
        if (!approvalId) return;
        let code = '';
        do {
            code = Array.from({ length: 4 }, () => APPROVAL_CODE_ALPHABET[crypto.randomInt(0, APPROVAL_CODE_ALPHABET.length)]).join('');
        } while (Array.from(this.pendingApprovals.values()).some(item => item.code === code));
        const item = { approvalId, requestId, code, summary: formatApprovalSummary(payload), createdAt: Date.now() };
        this.pendingApprovals.set(approvalId, item);

        const others = this.pendingApprovals.size > 1 ? `\n当前还有 ${this.pendingApprovals.size} 个待批项，直接回 y 处理最早的一个。` : '';
        const msg = `⚠️ Agent 请求你的批准\n${item.summary}\n\n回复 y 允许这一次；回复 n 拒绝（也可写「n 原因」告诉模型怎么改）。审批码：${code}${others}`;
        void this._replyToOwner(msg).catch(() => {});
        this._notify();
    }

    _clearResolvedApproval(approvalId) {
        if (approvalId && this.pendingApprovals.delete(String(approvalId))) this._notify();
    }

    async _tryHandleApprovalReply(text) {
        if (!this.pendingApprovals.size) return false;
        let isYes = null;
        let rest = '';
        if (/^允许$/.test(text)) { isYes = true; }
        else if (/^拒绝$/.test(text)) { isYes = false; }
        else {
            const m = text.match(/^([yn])(?:\s+(.+))?$/i);
            if (m) { isYes = m[1].toLowerCase() === 'y'; rest = (m[2] || '').trim(); }
        }
        if (isYes === null) return false;

        let target = null;
        if (rest && /^[A-Za-z0-9]{4}$/.test(rest)) {
            const codeUp = rest.toUpperCase();
            target = Array.from(this.pendingApprovals.values()).find(x => x.code === codeUp) || null;
            rest = '';
        }
        if (!target) target = Array.from(this.pendingApprovals.values()).sort((a, b) => a.createdAt - b.createdAt)[0];
        if (!target) return false;

        const payload = {
            requestId: target.requestId,
            approvalId: target.approvalId,
            decision: isYes ? 'allow_once' : 'deny'
        };
        if (!isYes && rest) payload.feedback = cleanOneLine(rest, 500);

        const res = this.deps.resolveApproval(payload);
        if (res && res.ok) {
            this.pendingApprovals.delete(target.approvalId);
            await this._replyToOwner(isYes ? `✅ 已允许执行（审批码 ${target.code}）。Agent 继续运行中…` : `🚫 已拒绝（审批码 ${target.code}）${rest ? '：' + cleanOneLine(rest, 120) : ''}。`);
        } else {
            this.pendingApprovals.delete(target.approvalId);
            await this._replyToOwner(`这条审批已经失效或已被处理（${(res && (res.error || res.code)) || 'stale'}）。`);
        }
        this._notify();
        return true;
    }

    // ---------------- Commands & prompts ----------------

    async handleOwnerText(rawText, contextToken, signal) {
        const text = String(rawText || '').trim();
        if (!text) return;

        if (!text.startsWith('/')) {
            if (await this._tryHandleApprovalReply(text)) return;
        } else {
            const lower = text.toLowerCase();
            if (/^\/(y|yes|a)(?:\s|$)/.test(lower)) {
                if (await this._tryHandleApprovalReply('y' + text.slice(2))) return;
            }
            if (/^\/(n|no|d)(?:\s|$)/.test(lower)) {
                if (await this._tryHandleApprovalReply('n' + text.slice(2))) return;
            }
        }

        if (!text.startsWith('/')) {
            if (text === '帮助') { await this._replyToOwner(this._helpText(), contextToken); return; }
            await this._runWechatPrompt(text, contextToken);
            return;
        }

        const sp = text.indexOf(' ');
        const cmd = (sp < 0 ? text : text.slice(0, sp)).toLowerCase();
        const arg = sp < 0 ? '' : text.slice(sp + 1).trim();

        try {
            switch (cmd) {
                case '/help':
                case '/start':
                    await this._replyToOwner(this._helpText(), contextToken);
                    return;
                case '/status':
                    await this._replyToOwner(this._statusText(), contextToken);
                    return;
                case '/new':
                    await this._cmdNewChat(arg, contextToken);
                    return;
                case '/list':
                    await this._cmdListChats(contextToken);
                    return;
                case '/use':
                    await this._cmdUseChat(arg, contextToken);
                    return;
                case '/model':
                    await this._cmdModel(arg, contextToken);
                    return;
                case '/effort':
                    await this._cmdEffort(arg, contextToken);
                    return;
                case '/think':
                    await this._cmdThink(arg, contextToken);
                    return;
                case '/subagent':
                    await this._cmdSubagent(arg, contextToken);
                    return;
                case '/stop':
                    if (this.activeRun) {
                        this._abortActiveRun();
                        await this._replyToOwner('⏹ 已发送停止指令，正在终止当前 Agent 任务…', contextToken);
                    } else {
                        await this._replyToOwner('当前没有正在运行的微信任务。', contextToken);
                    }
                    return;
                case '/term':
                    await this._cmdTerminal(arg, contextToken);
                    return;
                case '/termstop':
                    await this._replyToOwner('终端停止结果：' + JSON.stringify(this._getLocalTerminal().stopLocalCommand('wechat-owner')), contextToken);
                    return;
                case '/ls':
                    await this._cmdLs(arg, contextToken);
                    return;
                case '/cat':
                    await this._cmdCat(arg, contextToken);
                    return;
                default:
                    await this._replyToOwner(`未知指令「${cleanOneLine(cmd, 40)}」，发 /help 查看支持的指令。`, contextToken);
                    return;
            }
        } catch (e) {
            await this._replyToOwner('指令执行失败：' + cleanOneLine(e && e.message || e, 160), contextToken);
        }
    }

    _helpText() {
        return [
            '🤖 LightPilot 微信遥控已就绪',
            '直接发文字即可让电脑里的 Agent 执行任务，完成后回复你结果；也可以直接发语音（按微信转文字）。',
            '',
            '【常用指令】',
            '/status — 当前连接、会话、模型与运行状态',
            '/new [标题] — 新建微信会话',
            '/list — 查看最近对话列表',
            '/use 序号或关键词 — 切换当前操作的会话',
            '/model — 查看或切换模型（/model 序号）',
            '/effort 档位 — 设置思考强度（/think on 或 /think off 开关思考）',
            '/subagent on 或 off — 开关子智能体（创建仍需批准）',
            '/stop — 停止正在执行的任务',
            '',
            '【电脑操作与文件】',
            '/term 命令 — 在工作区执行命令并回显结果',
            '/ls 子目录 — 查看工作区文件列表',
            '/cat 文件路径 — 读取文本文件内容',
            '',
            '【审批】',
            '任务遇到需要授权的步骤时，微信会推送详情：回复 y 允许、n 拒绝（n 后面可直接写原因）。',
            '安全说明：只响应你本人（扫码账号）的消息；申请「完全权限」仍需在电脑弹窗确认。'
        ].join('\n');
    }

    _statusText() {
        const chat = this._getTargetChat({ allowCreate: false });
        const lines = [
            `微信连接：${this.statusText}`,
            `绑定账号：${maskId(this.data.ownerUserId) || '未绑定'}`,
            `专用工作区：${this._wechatWorkspaceRoot()}`,
            `当前会话：${chat ? (chat.title || '未命名') : '（首次发任务时自动创建「微信遥控」会话）'}`,
            `当前模型：${chat && chat.model ? chat.model : '（默认模型）'}`,
            `权限档位：${chat ? this.deps.permissionMode(chat.id) : 'standard'}`,
            `正在运行：${this.activeRun ? '是（已运行 ' + Math.round((Date.now() - this.activeRun.startedAt) / 1000) + ' 秒，回复 /stop 停止）' : '否'}`,
            `待处理审批：${this.pendingApprovals.size}`
        ];
        if (this.data.tokenStorage === 'memory-only') lines.push('提示：系统加密不可用，凭证仅保留在内存，重启软件后需重扫。');
        return lines.join('\n');
    }

    _getWorkspacesModule() { return this.deps.workspaces || require('../agent/workspaces'); }
    _getLocalTerminalSafe() { return this.deps.localTerminal || require('../localTerminal'); }
    _getWorkspaceFiles() { return this.deps.workspaceFiles || require('../workspaceFiles'); }

    // Fixed dedicated workspace root for ALL WeChat-initiated tasks and /term, /ls, /cat.
    _wechatWorkspaceRoot() {
        const raw = String(this.data.workspacePath || this.defaultWechatWorkspacePath || '').trim();
        return path.resolve(raw || this.defaultWechatWorkspacePath);
    }

    _wechatWorkspaceId() {
        const abs = this._wechatWorkspaceRoot();
        const wsMod = this._getWorkspacesModule();
        const desiredName = path.basename(abs) || '微信专用工作区';
        try { fs.mkdirSync(abs, { recursive: true }); } catch (_) {}
        if (typeof wsMod.addWorkspace === 'function') {
            try {
                const added = wsMod.addWorkspace(abs, { name: desiredName });
                if (added && added.ok && added.workspace && added.workspace.id) return added.workspace.id;
            } catch (_) {}
        }
        // Fallback for minimal test mocks without addWorkspace
        const list = typeof wsMod.listWorkspaces === 'function' ? (wsMod.listWorkspaces() || []) : [];
        const existing = list.find(w => w && w.path && path.resolve(w.path).toLowerCase() === abs.toLowerCase());
        if (existing) return existing.id;
        try {
            const store = this.deps.getStore();
            const cur = store && Array.isArray(store.get('agentWorkspaces')) ? store.get('agentWorkspaces') : [];
            const id = 'ws-wechat-' + crypto.createHash('sha256').update(abs.toLowerCase()).digest('hex').slice(0, 10);
            if (store && !cur.some(w => w && w.id === id)) {
                store.set('agentWorkspaces', [...cur, { id, name: desiredName, path: abs, addedAt: Date.now() }]);
            }
            return id;
        } catch (_) { return 'ws-default'; }
    }

    setWorkspacePath(inputPath) {
        const raw = String(inputPath == null ? '' : inputPath).trim().replace(/^"|"$/g, '');
        if (!raw) return { ok: false, error: '请填写微信专用工作区路径' };
        if (/[\u0000-\u001f\u007f]/.test(raw) || raw.length > 1024) return { ok: false, error: '路径包含非法字符或过长' };
        if (!path.isAbsolute(raw)) return { ok: false, error: '请填写绝对路径（例如 D:\\Program\\Compiler\\GitFile\\LightPilot-app）' };
        const abs = path.resolve(raw);
        try {
            fs.mkdirSync(abs, { recursive: true });
            if (!fs.statSync(abs).isDirectory()) return { ok: false, error: '目标路径不是文件夹' };
        } catch (e) {
            return { ok: false, error: '无法创建或访问该目录：' + cleanOneLine(e.message, 140) };
        }
        this.data.workspacePath = abs;
        const workspaceId = this._wechatWorkspaceId();
        this._persistState();
        // Keep WeChat-owned conversations grouped under this workspace in desktop sidebar.
        try {
            this._mutateStoreChats(list => list.map(c => {
                if (c && (String(c.id).startsWith('wxchat-') || c.title === '微信遥控') && c.workspaceId !== workspaceId) {
                    return { ...c, workspaceId };
                }
                return c;
            }));
        } catch (_) {}
        this._notify();
        return { ok: true, workspacePath: abs, workspaceId };
    }

    _resolveWorkspaceRoot() {
        return this._wechatWorkspaceRoot();
    }

    _mutateStoreChats(mutator) {
        const store = this.deps.getStore();
        if (!store) throw new Error('本地存储尚未就绪');
        const chats = Array.isArray(store.get('chats')) ? store.get('chats').slice() : [];
        const next = mutator(chats.slice());
        const out = Array.isArray(next) ? next : next.chats;
        const clean = out.map(c => {
            if (c && typeof c === 'object' && Object.prototype.hasOwnProperty.call(c, 'permissionMode')) {
                const copy = { ...c }; delete copy.permissionMode; return copy;
            }
            return c;
        });
        store.set('chats', clean);
        try { this.deps.notifyDesktop('wechat-chats-updated', { chatIds: clean.map(c => c && c.id).filter(Boolean).slice(0, 50) }); } catch (_) {}
        return clean;
    }

    _getTargetChat({ allowCreate = true } = {}) {
        const store = this.deps.getStore();
        const chats = store && Array.isArray(store.get('chats')) ? store.get('chats') : [];
        let target = chats.find(c => c && c.id === this.data.targetChatId && !c.legacyComparison);
        if (!target) target = chats.find(c => c && c.title === '微信遥控' && !c.legacyComparison);
        if (target && this.data.targetChatId !== target.id) {
            this.data.targetChatId = target.id;
            this._persistState();
        }
        if (target || !allowCreate) return target || null;

        const settings = (store && store.get('settings')) || {};
        const now = Date.now();
        const model = defaultModelString(settings);
        const chat = {
            id: 'wxchat-' + crypto.randomBytes(8).toString('hex'),
            title: '微信遥控',
            model,
            messages: [],
            createdAt: now,
            updatedAt: now,
            workspaceId: this._wechatWorkspaceId()
        };
        this._mutateStoreChats(list => [chat, ...list]);
        this.data.targetChatId = chat.id;
        this._persistState();
        return chat;
    }

    async _cmdNewChat(arg, contextToken) {
        const store = this.deps.getStore();
        const settings = (store && store.get('settings')) || {};
        const current = this._getTargetChat({ allowCreate: false });
        const now = Date.now();
        const chat = {
            id: 'wxchat-' + crypto.randomBytes(8).toString('hex'),
            title: (cleanOneLine(arg, 40) || '微信对话 ' + new Date(now).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })),
            model: (current && current.model) || defaultModelString(settings),
            messages: [],
            createdAt: now,
            updatedAt: now,
            workspaceId: this._wechatWorkspaceId()
        };
        this._mutateStoreChats(list => [chat, ...list]);
        this.data.targetChatId = chat.id;
        this._persistState();
        await this._replyToOwner(`✅ 已新建并切换到会话「${chat.title}」\n模型：${chat.model || '默认'}`, contextToken);
    }

    async _cmdListChats(contextToken) {
        const store = this.deps.getStore();
        const chats = (store && Array.isArray(store.get('chats')) ? store.get('chats') : []).filter(c => c && !c.legacyComparison);
        const sorted = chats.slice().sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)).slice(0, 12);
        this.lastListedChatIds = sorted.map(c => c.id);
        if (!sorted.length) { await this._replyToOwner('还没有对话。发 /new 新建一个，或直接发任务自动创建。', contextToken); return; }
        const lines = sorted.map((c, i) => `${i + 1}. ${c.id === this.data.targetChatId ? '👉 ' : ''}${cleanOneLine(c.title || '未命名', 28)}（${cleanOneLine(c.model || '默认模型', 30)}）`);
        await this._replyToOwner(`最近的对话（回复 /use 序号 切换）：\n${lines.join('\n')}`, contextToken);
    }

    async _cmdUseChat(arg, contextToken) {
        if (!arg) { await this._replyToOwner('用法：/use 序号（先发 /list 看序号）或 /use 关键词', contextToken); return; }
        const store = this.deps.getStore();
        const all = (store && Array.isArray(store.get('chats')) ? store.get('chats') : []).filter(c => c && !c.legacyComparison);
        let target = null;
        if (/^\d+$/.test(arg) && this.lastListedChatIds.length) {
            const idx = parseInt(arg, 10) - 1;
            const id = this.lastListedChatIds[idx];
            if (id) target = all.find(c => c.id === id) || null;
        }
        if (!target) target = all.find(c => cleanOneLine(c.title || '').includes(arg)) || null;
        if (!target) { await this._replyToOwner('没找到匹配「' + cleanOneLine(arg, 30) + '」的对话，发 /list 查看列表。', contextToken); return; }
        this.data.targetChatId = target.id;
        this._persistState();
        await this._replyToOwner(`✅ 已切换到「${target.title || '未命名'}」\n模型：${target.model || '默认'}`, contextToken);
    }

    async _cmdModel(arg, contextToken) {
        const store = this.deps.getStore();
        const settings = (store && store.get('settings')) || {};
        const options = buildModelOptions(settings);
        const chat = this._getTargetChat({ allowCreate: false });
        if (!arg) {
            const lines = options.slice(0, 20).map((o, i) => `${i + 1}. ${o.value === (chat && chat.model) ? '👉 ' : ''}${o.label}`);
            await this._replyToOwner(`当前模型：${chat ? chat.model || '未设置' : '未设置'}\n\n可切换的模型（发 /model 序号）：\n${lines.join('\n') || '尚未配置模型服务商，请在电脑端设置中添加。'}`, contextToken);
            return;
        }
        let found = null;
        if (/^\d+$/.test(arg)) found = options[parseInt(arg, 10) - 1] || null;
        if (!found) {
            const q = arg.toLowerCase();
            found = options.find(o => o.modelName.toLowerCase() === q) || options.find(o => o.value.toLowerCase().includes(q) || o.label.toLowerCase().includes(q)) || null;
        }
        if (!found) { await this._replyToOwner('没找到模型「' + cleanOneLine(arg, 40) + '」。发 /model 查看编号列表。', contextToken); return; }
        const target = chat || this._getTargetChat({ allowCreate: true });
        this._mutateStoreChats(list => list.map(c => c && c.id === target.id ? { ...c, model: found.value, providerId: found.providerId, updatedAt: Date.now() } : c));
        await this._replyToOwner(`✅ 当前会话模型已切换为：${found.label}`, contextToken);
    }

    async _cmdThink(arg, contextToken) {
        const chat = this._getTargetChat({ allowCreate: false });
        if (!chat) { await this._replyToOwner('当前还没有会话，先发一句话创建会话。', contextToken); return; }
        const a = arg.trim().toLowerCase();
        let next;
        if (!arg) next = !(chat.enableThinking !== undefined ? chat.enableThinking : true);
        else if (['on', '1', 'true', '开'].includes(a)) next = true;
        else if (['off', '0', 'false', '关'].includes(a)) next = false;
        else { await this._replyToOwner('用法：/think on 开启思考，/think off 关闭思考', contextToken); return; }
        this._mutateStoreChats(list => list.map(c => c && c.id === chat.id ? { ...c, enableThinking: next, updatedAt: Date.now() } : c));
        await this._replyToOwner(`✅ 已${next ? '开启' : '关闭'}当前会话的深度思考开关`, contextToken);
    }

    async _cmdEffort(arg, contextToken) {
        const chat = this._getTargetChat({ allowCreate: false });
        if (!chat || !chat.model || !chat.model.includes('|')) { await this._replyToOwner('请先设置当前会话的模型，再配置思考强度。', contextToken); return; }
        const idx = chat.model.indexOf('|');
        const pid = chat.model.slice(0, idx), mid = chat.model.slice(idx + 1);
        let info;
        try { info = this.deps.resolveModelInfo(pid, mid); } catch (_) { info = {}; }
        const efforts = (info && info.reasoningEfforts && typeof info.reasoningEfforts === 'object') ? info.reasoningEfforts : {};
        const keys = Object.keys(efforts);
        if (!keys.length) {
            await this._replyToOwner('当前模型未声明多级推理档位，不能强发推理等级（会报不支持错误）。你可以用 /think on 或 /think off 开关深度思考。', contextToken);
            return;
        }
        if (!arg) {
            await this._replyToOwner(`当前思考强度：${chat.reasoningEffort || info.defaultEffort || '模型默认'}\n可选档位：${keys.join('、')}\n用法：/effort ${keys[keys.length - 1]}`, contextToken);
            return;
        }
        const val = arg.trim();
        if (!Object.prototype.hasOwnProperty.call(efforts, val)) {
            await this._replyToOwner(`档位「${val}」不在该模型声明范围内，未修改。可选：${keys.join('、')}`, contextToken);
            return;
        }
        this._mutateStoreChats(list => list.map(c => c && c.id === chat.id ? { ...c, reasoningEffort: val, updatedAt: Date.now() } : c));
        await this._replyToOwner(`✅ 已设置当前会话思考强度为「${val}」（已记住该模型偏好）`, contextToken);
    }

    async _cmdSubagent(arg, contextToken) {
        const target = this._getTargetChat({ allowCreate: true });
        if (!target) { await this._replyToOwner('暂时无法确定目标会话，请先新建会话再设置子智能体。', contextToken); return; }
        const cur = target.subagentsEnabled === true;
        let next = !cur;
        if (arg) {
            const a = arg.trim().toLowerCase();
            if (['on', '1', 'true', '开', '开启'].includes(a)) next = true;
            else if (['off', '0', 'false', '关', '关闭'].includes(a)) next = false;
            else { await this._replyToOwner('用法：/subagent on 开启当前会话子智能体，/subagent off 关闭当前会话子智能体（仅对当前会话生效）', contextToken); return; }
        }
        this._mutateStoreChats(list => list.map(c => (c && c.id === target.id ? { ...c, subagentsEnabled: next, updatedAt: Date.now() } : c)));
        try { this.deps.notifyDesktop('wechat-chats-updated', {}); } catch (_) {}
        await this._replyToOwner(`✅ 当前会话「${cleanOneLine(target.title || '微信遥控', 24)}」的子智能体已${next ? '开启' : '关闭'}（仅对这个会话生效，其他会话不受影响，默认关闭）。\n注意：模型主动申请委派时仍需你批准，不会因为开了开关就自动创建。`, contextToken);
    }

    async _cmdTerminal(arg, contextToken) {
        if (!arg) { await this._replyToOwner('用法：/term dir （在工作区执行终端命令并回显输出）', contextToken); return; }
        const chat = this._getTargetChat({ allowCreate: false });
        const root = this._resolveWorkspaceRoot(chat && chat.workspaceId);
        const res = await this._getLocalTerminalSafe().runLocalCommandCore({
            command: arg, baseCwd: root, sessionKey: 'wechat-owner', timeoutMs: 60000
        });
        let output = String(res.output || '').trim();
        if (output.length > 3600) output = output.slice(0, 1200) + '\n…（中间过长已省略）…\n' + output.slice(-2200);
        const head = `💻 命令：${cleanOneLine(arg, 80)}\n目录：${cleanOneLine(res.cwd || root, 120)}\n退出码：${res.code} · 耗时 ${(res.durationMs || 0) / 1000 | 0}s`;
        await this._replyToOwner(`${head}\n${output || '（无文字输出）'}${res.timedOut ? '\n⚠️ 命令超时被终止' : ''}`, contextToken);
    }

    async _cmdLs(arg, contextToken) {
        const chat = this._getTargetChat({ allowCreate: false });
        const root = this._resolveWorkspaceRoot(chat && chat.workspaceId);
        const res = await this._getWorkspaceFiles().listWorkspaceDir(root, arg || '.');
        if (!res.ok) { await this._replyToOwner('查看目录失败：' + (res.error || res.code), contextToken); return; }
        const lines = (res.items || []).slice(0, 60).map(it => it.isDir ? `📁 ${it.name}/` : `📄 ${it.name}`);
        await this._replyToOwner(`工作区目录：${res.relPath || '.'}（共 ${(res.items || []).length} 项）\n${lines.join('\n') || '（空目录）'}`, contextToken);
    }

    async _cmdCat(arg, contextToken) {
        if (!arg) { await this._replyToOwner('用法：/cat src/app.js （查看工作区内文本文件内容）', contextToken); return; }
        const chat = this._getTargetChat({ allowCreate: false });
        const root = this._resolveWorkspaceRoot(chat && chat.workspaceId);
        const res = await this._getWorkspaceFiles().readWorkspaceFile(root, arg);
        if (!res.ok) { await this._replyToOwner('读取失败：' + (res.error || res.code), contextToken); return; }
        if (res.binary) { await this._replyToOwner('这是二进制文件，不能用文字预览。', contextToken); return; }
        const body = String(res.content || '');
        await this._replyToOwner(`📄 ${arg}（${res.size || body.length} 字节）\n${body.slice(0, 3600)}${body.length > 3600 ? '\n…（过长已截取前 3600 字）' : ''}`, contextToken);
    }

    // ---------------- Run real Agent loop for WeChat prompts ----------------

    async _runWechatPrompt(promptText, contextToken) {
        if (this.activeRun) {
            await this._replyToOwner(`⏳ 上一条微信任务还在执行中（已运行 ${Math.round((Date.now() - this.activeRun.startedAt) / 1000)} 秒）。回复 /stop 可停止，或等它完成后再发。`, contextToken);
            return;
        }
        const chat = this._getTargetChat({ allowCreate: true });
        if (!chat) { await this._replyToOwner('无法创建会话，请检查电脑端存储是否就绪。', contextToken); return; }
        if (chat.backend && chat.backend !== 'builtin') {
            await this._replyToOwner('当前会话绑定了外部引擎。微信遥控仅运行内置 Agent，请用 /use 选择内置会话或 /new 新建会话。', contextToken);
            return;
        }

        const store = this.deps.getStore();
        const settings = (store && store.get('settings')) || {};
        if (!chat.model || !String(chat.model).includes('|')) {
            const fallback = defaultModelString(settings);
            if (fallback) this._mutateStoreChats(list => list.map(c => c && c.id === chat.id ? { ...c, model: fallback } : c));
        }

        const userMsg = { role: 'user', content: promptText, timestamp: Date.now() };
        let freshChat = chat;
        const nextChats = this._mutateStoreChats(list => list.map(c => {
            if (!c || c.id !== chat.id) return c;
            const msgs = Array.isArray(c.messages) ? c.messages : [];
            freshChat = { ...c, messages: [...msgs, userMsg], updatedAt: Date.now() };
            return freshChat;
        }));
        void nextChats;

        const modelStr = String(freshChat.model || '');
        const sep = modelStr.indexOf('|');
        const providerId = sep >= 0 ? modelStr.slice(0, sep) : (freshChat.providerId || '');
        const modelName = sep >= 0 ? modelStr.slice(sep + 1) : modelStr;
        if (!providerId || !modelName) {
            await this._replyToOwner('尚未配置可用模型。请先在电脑「设置 → 模型服务商」里配置模型和 API Key。', contextToken);
            return;
        }

        const requestId = 'wx-' + crypto.randomBytes(12).toString('hex');
        const wechatWorkspaceId = this._wechatWorkspaceId();
        const permissionMode = this.deps.permissionMode(chat.id) || 'standard';
        const mcpServerIds = Array.isArray(settings.mcpServers)
            ? settings.mcpServers.filter(s => s && s.enabled).map(s => s.id).filter(Boolean).slice(0, 32) : [];
        const messages = freshChat.messages || [];
        const agentRunRefs = [];
        messages.forEach((m, index) => {
            const rid = m && m.agent && typeof m.agent.runId === 'string' ? m.agent.runId : '';
            if (m && m.role === 'assistant' && rid && agentRunRefs.length < 64) agentRunRefs.push({ index, runId: rid });
        });

        const requestData = {
            chatId: chat.id,
            requestId,
            providerId,
            modelName,
            systemPrompt: typeof freshChat.systemPrompt === 'string' ? freshChat.systemPrompt : String(settings.systemPrompt || ''),
            messages,
            agentRunRefs,
            workspaceId: wechatWorkspaceId || freshChat.workspaceId,
            permissionMode,
            subagentsEnabled: freshChat.subagentsEnabled === true,
            enableThinking: freshChat.enableThinking !== undefined ? freshChat.enableThinking : settings.enableThinking !== false,
            ...(typeof freshChat.reasoningEffort === 'string' && freshChat.reasoningEffort ? { reasoningEffort: freshChat.reasoningEffort } : {}),
            ...(mcpServerIds.length ? { mcpServerIds } : {}),
            ...(freshChat.agentConfig && Number.isInteger(freshChat.agentConfig.maxSteps) && freshChat.agentConfig.maxSteps >= 0 ? { agent: { maxSteps: freshChat.agentConfig.maxSteps } } : {})
        };

        const run = { requestId, chatId: chat.id, startedAt: Date.now(), accumulated: '', maxStep: 0, runId: '' };
        this.activeRun = run;
        this._notify();

        let ackSent = false;
        const ackTimer = setTimeout(() => {
            ackSent = true;
            if (this.activeRun === run && this.pendingApprovals.size === 0) {
                void this._replyToOwner(`收到，Agent 正在电脑上执行（当前第 ${Math.max(1, run.maxStep)} 步）…\n完成后会把结果发给你；回复 /stop 可随时停止。`, contextToken).catch(() => {});
            }
        }, 6000);
        ackTimer.unref?.();

        let finishDone;
        const donePromise = new Promise(resolve => { finishDone = resolve; });
        let settled = false;
        const settle = value => { if (!settled) { settled = true; finishDone(value); } };

        const syntheticEvent = {
            __wechatBot: true,
            sender: {
                isDestroyed: () => false,
                send: (channel, payload) => syntheticEvent.reply(channel, payload)
            },
            reply: (channel, payload = {}) => {
                try {
                    if (channel === 'stream-chunk' && typeof payload.content === 'string') {
                        run.accumulated += payload.content;
                    } else if (channel === 'agent-event') {
                        if (payload.step && Number(payload.step) > run.maxStep) run.maxStep = Number(payload.step);
                        if (payload.requestId === requestId && payload.runId && !run.runId) run.runId = payload.runId;
                        if (payload.type === 'agent-approval-request') this._recordWechatApproval(payload, requestId);
                        else if (payload.type === 'agent-approval-resolved') this._clearResolvedApproval(payload.approvalId);
                    } else if (channel === 'stream-end') {
                        settle({ ok: payload.status !== 'error' && payload.status !== 'cancelled', status: payload.status || 'complete', warning: payload.warning, content: run.accumulated });
                    } else if (channel === 'stream-error') {
                        settle({ ok: false, status: 'error', error: cleanOneLine(payload.error, 600) || '模型请求失败', code: payload.code, content: run.accumulated });
                    }
                } catch (_) {}
            }
        };

        Promise.resolve()
            .then(() => this.deps.runAgent(syntheticEvent, requestData))
            .then(() => { setTimeout(() => settle({ ok: true, status: 'complete', content: run.accumulated }), 1200).unref?.(); })
            .catch(err => {
                const msg = String(err && err.message || err);
                const friendly = msg.includes('同一对话已有运行中的') ? '这个会话在电脑端正在运行中，请稍等电脑端任务结束后再试。' : msg;
                settle({ ok: false, status: 'error', error: friendly, content: run.accumulated });
            });

        let outcome;
        try {
            outcome = await donePromise;
        } finally {
            clearTimeout(ackTimer);
            if (this.activeRun === run) this.activeRun = null;
            for (const [aid, item] of Array.from(this.pendingApprovals.entries())) {
                if (item.requestId === requestId) this.pendingApprovals.delete(aid);
            }
            this._notify();
        }

        // Persist canonical assistant message into chat history (dedup via reconcileRuns).
        let persistedAnswer = outcome.content || '';
        try {
            try { await this.deps.reconcileRuns(); } catch (_) {}
            let latestStore = this.deps.getStore();
            let latestChats = latestStore ? (latestStore.get('chats') || []) : [];
            let targetAfter = latestChats.find(c => c && c.id === chat.id);
            const msgs = targetAfter && Array.isArray(targetAfter.messages) ? targetAfter.messages : [];
            let userIdx = -1;
            for (let i = msgs.length - 1; i >= 0; i--) {
                if (msgs[i] && msgs[i].role === 'user' && Number(msgs[i].timestamp) === Number(userMsg.timestamp)) { userIdx = i; break; }
            }
            const tailMsgs = userIdx >= 0 ? msgs.slice(userIdx + 1) : msgs.slice(-2);
            const assistantAfter = tailMsgs.filter(m => m && m.role === 'assistant' && extractMessageText(m.content));
            if (assistantAfter.length) {
                persistedAnswer = extractMessageText(assistantAfter[assistantAfter.length - 1].content);
            } else {
                const bodyText = outcome.ok
                    ? (persistedAnswer || '（任务已完成，未产生文字回复，可回复 /status 或在电脑查看详情）')
                    : `处理未完成：${outcome.error || '未知错误'}${persistedAnswer ? '\n\n部分输出：\n' + persistedAnswer : ''}`;
                const assistantMsg = {
                    role: 'assistant',
                    content: { content: bodyText, reasoning_content: '' },
                    mode: 'agent',
                    status: outcome.ok ? (outcome.status || 'complete') : 'error',
                    time: new Date().toISOString(),
                    timestamp: Date.now(),
                    ...(run.runId ? { agent: { runId: run.runId } } : {})
                };
                this._mutateStoreChats(list => list.map(c => {
                    if (!c || c.id !== chat.id) return c;
                    const curMsgs = Array.isArray(c.messages) ? c.messages : [];
                    // Dedup by runId if already present
                    if (run.runId && curMsgs.some(m => m && m.agent && m.agent.runId === run.runId)) return c;
                    return { ...c, messages: [...curMsgs, assistantMsg], updatedAt: Date.now() };
                }));
                persistedAnswer = bodyText;
            }
        } catch (_) {}

        try { this.deps.notifyDesktop('wechat-chats-updated', { chatIds: [chat.id] }); } catch (_) {}

        let wechatReply;
        if (outcome.ok) {
            wechatReply = persistedAnswer + (outcome.warning ? `\n\n⚠️ ${outcome.warning}` : '');
            if (outcome.status === 'cancelled') wechatReply = '⏹ 任务已停止。\n\n' + (persistedAnswer || '');
        } else {
            wechatReply = `❌ ${outcome.error || '执行失败'}${persistedAnswer ? '\n\n已生成的部分内容：\n' + persistedAnswer : ''}`;
        }
        await this._replyToOwner(wechatReply, contextToken);
    }
}

function registerWechatBotIpc(handleTrusted, manager, options = {}) {
    handleTrusted('wechat-bot-get-state', () => manager.getStatus());
    handleTrusted('wechat-bot-start-login', async () => manager.startLogin());
    handleTrusted('wechat-bot-cancel-login', () => { manager.cancelLogin(); return { ok: true }; });
    handleTrusted('wechat-bot-set-enabled', async (_event, payload = {}) => manager.setEnabled(payload && payload.enabled === true));
    handleTrusted('wechat-bot-disconnect', () => manager.disconnect());
    handleTrusted('wechat-bot-set-workspace', (_event, payload = {}) => manager.setWorkspacePath(payload && payload.workspacePath));
    handleTrusted('wechat-bot-pick-workspace', async (event) => {
        try {
            const electron = require('electron');
            const dialog = options.dialogLike || electron.dialog;
            const win = event.sender && typeof event.sender.getOwnerBrowserWindow === 'function' ? event.sender.getOwnerBrowserWindow() : null;
            const res = await dialog.showOpenDialog(win, {
                title: '选择微信专用工作区目录',
                properties: ['openDirectory', 'createDirectory']
            });
            if (!res || res.canceled || !Array.isArray(res.filePaths) || !res.filePaths.length) return { ok: false, canceled: true };
            return manager.setWorkspacePath(res.filePaths[0]);
        } catch (e) {
            return { ok: false, error: String(e && e.message || e) };
        }
    });
}

module.exports = { WechatBotManager, registerWechatBotIpc, maskId, buildModelOptions, formatApprovalSummary, cleanOneLine, DEFAULT_WECHAT_WORKSPACE_PATH };
