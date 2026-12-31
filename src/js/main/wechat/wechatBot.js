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
const { extractMediaRef } = require('./ilinkClient');
const { processWechatMediaItems, buildModelMessagesFromChat } = require('./mediaInput');
const textBudget = require('../../textBudget');
const contextBudgetBuilder = require('../agent/contextBudget');

const MAX_REPLY_FOR_WECHAT = 16000;
const APPROVAL_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_WECHAT_WORKSPACE_PATH = 'D:\\Program\\Compiler\\GitFile\\LightPilot-app';
const MAX_OUTBOUND_FILE_BYTES = 20 * 1024 * 1024;
const MAX_AUTO_SEND_FILES = 4; // keep total outbound msgs well inside WeChat's per-window budget

const SNAPSHOT_SKIP_DIRS = new Set([
    '.git', '.svn', '.hg', 'node_modules', '.venv', 'venv', '__pycache__',
    '.idea', '.vscode', '.cache', 'dist', 'build', 'wechat-inbox'
]);

function isSensitiveRelPath(rel) {
    const norm = String(rel || '').replace(/\\/g, '/').toLowerCase();
    const segs = norm.split('/').filter(Boolean);
    if (segs.some(s => s === '.git' || s === '.svn' || s === '.hg')) return true;
    const base = segs[segs.length - 1] || '';
    if (base.startsWith('.env') && base !== '.env.example') return true;
    if (['.npmrc', '.git-credentials', '.gitconfig', 'id_rsa', 'id_ed25519', 'id_ecdsa'].includes(base)) return true;
    if (/\.(pem|key|pfx|p12|keystore|jks)$/.test(base)) return true;
    return false;
}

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

function fmtTokens(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '0';
}

function normalizeBudgetRecord(rec) {
    const src = rec && typeof rec === 'object' ? rec : {};
    return {
        step: Math.max(1, Math.floor(Number(src.step) || 1)),
        estimatedInput: Math.max(0, Math.floor(Number(src.estimatedInput) || 0)),
        outputReserve: Math.max(0, Math.floor(Number(src.outputReserve) || 0)),
        toolSchemaTokens: Math.max(0, Math.floor(Number(src.toolSchemaTokens) || 0)),
        contextWindowTokens: Math.max(0, Math.floor(Number(src.contextWindowTokens) || 0)),
        limitTokens: src.limitTokens != null && Number.isFinite(Number(src.limitTokens)) ? Number(src.limitTokens) : null,
        remaining: src.remaining != null && Number.isFinite(Number(src.remaining)) ? Number(src.remaining) : null,
        percent: src.percent != null && Number.isFinite(Number(src.percent)) ? Math.round(Number(src.percent)) : null,
        unknownWindow: !!src.unknownWindow || !(Number(src.contextWindowTokens) > 0),
        prunedCount: Math.max(0, Math.floor(Number(src.prunedCount) || 0)),
        spilledCount: Math.max(0, Math.floor(Number(src.spilledCount) || 0)),
        oldResultsTrimmed: Math.max(0, Math.floor(Number(src.oldResultsTrimmed) || 0))
    };
}

const SUBAGENT_STATUS_META = {
    pending: ['⏳', '等待中'],
    running: ['🟢', '运行中'],
    awaiting_approval: ['🟡', '待审批'],
    completed: ['✅', '已完成'],
    failed: ['❌', '失败'],
    error: ['❌', '错误'],
    cancelled: ['⏹', '已取消'],
    interrupted: ['⏹', '已中断'],
    budget_exceeded: ['⚠️', '预算超限'],
    max_steps: ['⚠️', '达最大步数'],
    needs_user: ['🟡', '待人工处理'],
    degraded: ['⚠️', '降级完成'],
    stopped: ['⏹', '已停止']
};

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
    if (args.sandbox_permissions === 'danger-full-access' || payload.sandbox_permissions === 'danger-full-access') {
        const why = cleanOneLine(args.justification || payload.justification || payload.reason || '', 160);
        lines.push(`⚠️ 单次无沙箱提权（danger-full-access）：批准后本条命令不经沙箱隔离直接运行${why ? '。理由：' + why : ''}`);
    }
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
        this.accountId = typeof options.accountId === 'string' && options.accountId ? options.accountId : 'primary';
        this.dedicatedChatOnly = options.dedicatedChatOnly === true;
        this.slotLabel = String(options.slotLabel || '');
        this.onConnectedFn = typeof options.onConnectedFn === 'function' ? options.onConnectedFn : null;

        this.deps = {
            getStore: options.getStoreFn || (() => require('../store').getStore()),
            runAgent: options.runAgentFn || ((event, req) => require('../agent/loop').handleAgentRequest(event, req)),
            stopStream: options.stopStreamFn || ((event, ids) => require('../stream').stopStream(event, ids)),
            resolveApproval: options.resolveApprovalFn || (payload => require('../agent/approvals').resolveApproval(payload)),
            cancelRunApprovals: options.cancelRunApprovalsFn || (id => require('../agent/approvals').cancelRunApprovals(id)),
            reconcileRuns: options.reconcileRunsFn || (() => { try { return require('../agent/session').reconcileAgentRuns(); } catch (_) { return null; } }),
            permissionMode: options.getPermissionModeFn || (chatId => { try { return require('../agent/permissionState').getPermissionMode(chatId); } catch (_) { return 'standard'; } }),
            resolveModelInfo: options.resolveModelInfoFn || ((pid, mid) => require('../llm/capabilities').resolveModelInfo(pid, mid)),
            getRunStore: options.getRunStoreFn || (() => { try { return require('../agent/session').getDefaultRunStore(); } catch (_) { return null; } }),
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
        this.chatContextBudgets = new Map(); // chatId -> latest context-budget projection
        this.chatSubagents = new Map(); // chatId -> Map(`${rootRunId}|${subagentId}` -> summary)
        this.lastProducedByChat = new Map(); // chatId -> [workspace-relative paths from latest run]

        this._loadState();
        try { this._registerWechatWorkspaceDefaultPermission(this._wechatWorkspaceId()); } catch (_) {}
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
                error: ls.error || '',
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
                    // Optional multi-account gate: registry checks for duplicate token/user
                    // before this slot starts polling (never run two cursors on one token).
                    if (this.onConnectedFn) {
                        let verdict = null;
                        try { verdict = this.onConnectedFn({ token: this.token, botId: this.data.botId, ownerUserId: this.data.ownerUserId }); } catch (gateErr) {
                            session.error = cleanOneLine(gateErr && gateErr.message || gateErr, 120);
                        }
                        if (!verdict || verdict.accepted === false) {
                            this.data.enabled = false;
                            this._persistState();
                            this.token = '';
                            if (!session.error) session.error = '该微信账号或机器人凭证已经在白名单中，无需重复添加。';
                            this._notify();
                            return;
                        }
                    }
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

        const contextToken = (typeof msg.context_token === 'string' && msg.context_token) || this.data.contextTokens[userId] || '';
        const { text, hasMediaOnly } = extractTextFromItems(msg);
        const items = Array.isArray(msg.item_list) ? msg.item_list : [];
        const mediaRefs = [];
        for (const item of items) {
            if (!item || typeof item !== 'object') continue;
            const t = Number(item.type);
            if (t === 1) continue;
            if (t === 3 && item.voice_item && item.voice_item.text) continue; // transcript already in text
            if (t === 2 || t === 3 || t === 4 || t === 5) {
                const ref = extractMediaRef(item);
                if (ref) mediaRefs.push(ref);
            }
        }
        if (!text && !mediaRefs.length) {
            if (hasMediaOnly || items.length) {
                await this._replyToOwner('已收到非文字消息，但该消息类型无法读取（如纯表情/卡片/位置）。支持发图片、文件、视频、语音，或发文字任务，发 /help 查看指令。', contextToken);
            }
            return;
        }
        this.lastMessageAt = this.now();
        await this.handleOwnerText(text, contextToken, signal, { mediaRefs });
    }

    async _replyToOwner(text, contextTokenOverride) {
        if (!this.token || !this.data.ownerUserId) return { ok: false };
        const ctx = contextTokenOverride || this.data.contextTokens[this.data.ownerUserId] || '';
        const trimmed = String(text || '').length > MAX_REPLY_FOR_WECHAT
            ? String(text).slice(0, MAX_REPLY_FOR_WECHAT) + '\n…（内容较长已截取，完整结果可在电脑端查看）'
            : String(text || '');
        const body = trimmed || '（完成）';
        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                return await this.client.sendText(this.data.baseUrl, this.token, this.data.ownerUserId, ctx, body, {
                    sleepFn: (ms, sig) => this.sleepFn(ms, sig),
                    signal: null // replies must not be cancelled by poll loop signal; send independently
                });
            } catch (e) {
                lastErr = e;
                if (attempt === 0) await this.sleepFn(600, null);
            }
        }
        this.lastError = '微信回复发送失败（已重试 1 次）: ' + cleanOneLine(lastErr && lastErr.message || lastErr, 160);
        this._notify();
        return { ok: false, error: this.lastError };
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

    async handleOwnerText(rawText, contextToken, signal, extra = {}) {
        const text = String(rawText || '').trim();
        const mediaRefs = Array.isArray(extra.mediaRefs) ? extra.mediaRefs : [];
        if (!text && mediaRefs.length) {
            await this._runWechatPrompt('', contextToken, { ...extra, mediaRefs });
            return;
        }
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
            await this._runWechatPrompt(text, contextToken, extra);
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
                case '/context':
                case '/ctx':
                    await this._cmdContext(contextToken);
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
                    if (!arg || /^(status|list|状态|列表)$/i.test(arg)) await this._cmdSubagentStatus(contextToken);
                    else await this._cmdSubagent(arg, contextToken);
                    return;
                case '/agents':
                case '/subagents':
                    await this._cmdSubagentStatus(contextToken);
                    return;
                case '/stop':
                {
                    const chat = this._getTargetChat({ allowCreate: false });
                    const loopMod = this._getLoopModule();
                    const activeChatId = this.activeRun ? this.activeRun.chatId
                        : (chat && this._isChatRunActive(chat.id) ? chat.id : null);
                    if (activeChatId) {
                        try { loopMod.clearChatSteer(activeChatId); } catch (_) {}
                    }
                    if (this.activeRun) {
                        this._abortActiveRun();
                    } else if (activeChatId) {
                        try { loopMod.stopChatAgentRun(activeChatId); } catch (_) {}
                    }
                    if (activeChatId) {
                        await this._replyToOwner('⏹ 已发送停止指令，正在终止当前 Agent 任务…', contextToken);
                    } else {
                        await this._replyToOwner('当前没有正在运行的任务。', contextToken);
                    }
                    return;
                }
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
                case '/send':
                case '/file':
                    await this._cmdSend(arg, contextToken);
                    return;
                default: {
                    // Bare "/" or partial command prefix (e.g. /mo): immediately reply with menu / matching commands
                    const helpReply = require('./slashHelp').resolveSlashHelp(text);
                    if (helpReply) {
                        await this._replyToOwner(helpReply, contextToken);
                        return;
                    }
                    await this._replyToOwner(`未知指令「${cleanOneLine(cmd, 40)}」，发 / 查看指令菜单，或发 /help 查看详细说明。`, contextToken);
                    return;
                }
            }
        } catch (e) {
            await this._replyToOwner('指令执行失败：' + cleanOneLine(e && e.message || e, 160), contextToken);
        }
    }

    _helpText() {
        return [
            '🤖 LightPilot 微信遥控已就绪',
            '直接发文字、图片、文件、视频或语音（按微信转文字）即可让电脑里的 Agent 执行任务，完成后回复你结果。',
            '任务执行中直接发文字即可「插话」补充要求，会在当前步骤后插入任务；没收进本轮的插话也会在本轮结束后自动接着处理。',
            '',
            '【常用指令】',
            '/status — 当前连接、会话、模型与运行状态',
            '/context（或 /ctx）— 查看当前会话上下文占用',
            '/subagent — 查看子智能体开关与运行/历史情况',
            '/agents（或 /subagents）— 同 /subagent 查看列表',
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
            '/send 文件路径 — 把工作区文件/图片作为附件发回微信（/send 查看最近产物编号）',
            '提示：Agent 每次任务新增或修改的文件（最多 4 个/次）会自动作为图片/文件卡片发回微信。',
            '快捷查指令：只发一个「/」打开简洁指令菜单；发「/」加字母前缀（如 /mo）只看匹配指令。',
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
            `权限档位：${chat ? this._ensureWechatDefaultPermission(chat) : 'full-auto'}`,
            `正在运行：${this.activeRun ? '是（已运行 ' + Math.round((Date.now() - this.activeRun.startedAt) / 1000) + ' 秒，回复 /stop 停止）' : '否'}`,
            `待处理审批：${this.pendingApprovals.size}`
        ];
        if (chat) {
            const ctx = this._getContextBudgetForChat(chat);
            lines.push(this._contextSummaryLine(ctx));
            const subs = this._listSubagentsForChat(chat.id);
            const running = subs.filter(s => ['running', 'awaiting_approval', 'pending'].includes(s.status)).length;
            lines.push(`子智能体：${chat.subagentsEnabled === true ? '已开启' : '已关闭'}（最近 ${subs.length} 个，进行中 ${running} 个；发 /subagent 查看详情）`);
        }
        if (this.data.tokenStorage === 'memory-only') lines.push('提示：系统加密不可用，凭证仅保留在内存，重启软件后需重扫。');
        return lines.join('\n');
    }

    _getWorkspacesModule() { return this.deps.workspaces || require('../agent/workspaces'); }
    _getLocalTerminalSafe() { return this.deps.localTerminal || require('../localTerminal'); }
    _getWorkspaceFiles() { return this.deps.workspaceFiles || require('../workspaceFiles'); }
    _getPermissionStateModule() {
        return this.deps.permissionStateModule || (this.deps.permissionStateModule = require('../agent/permissionState'));
    }

    // Register the WeChat dedicated workspace's defaultPermissionMode on the
    // workspace record so desktop UI and main permissionState share one source.
    _registerWechatWorkspaceDefaultPermission(wsId) {
        if (!wsId) return;
        try {
            const wsMod = this._getWorkspacesModule();
            const ps = this._getPermissionStateModule();
            if (typeof ps.setWorkspaceDefaultMode === 'function') {
                if (this._lastWechatDefaultWsId && this._lastWechatDefaultWsId !== wsId) ps.setWorkspaceDefaultMode(this._lastWechatDefaultWsId, null);
                ps.setWorkspaceDefaultMode(wsId, 'full-auto');
            }
            if (typeof wsMod.setWorkspaceDefaultPermissionMode === 'function') {
                if (this._lastWechatDefaultWsId && this._lastWechatDefaultWsId !== wsId) {
                    try { wsMod.setWorkspaceDefaultPermissionMode(this._lastWechatDefaultWsId, null); } catch (_) {}
                }
                wsMod.setWorkspaceDefaultPermissionMode(wsId, 'full-auto');
            }
            this._lastWechatDefaultWsId = wsId;
        } catch (_) {}
    }

    _ensureWechatDefaultPermission(chat) {
        if (!chat || !chat.id) return this._wechatPermissionModeFor(chat);
        this._registerWechatWorkspaceDefaultPermission(this._wechatWorkspaceId());
        return this._wechatPermissionModeFor(chat);
    }

    _wechatPermissionModeFor(chat) {
        if (!chat || !chat.id) return 'standard';
        try {
            const ps = this._getPermissionStateModule();
            return ps.getEffectiveAuthoritativeState(chat.id, this._wechatWorkspaceId()).mode;
        } catch (_) {
            return this.deps.permissionMode(chat.id) || 'standard';
        }
    }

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
        this._registerWechatWorkspaceDefaultPermission(workspaceId);
        this._persistState();
        // Keep WeChat-owned conversations grouped under this workspace in desktop sidebar.
        try {
            this._mutateStoreChats(list => list.map(c => {
                const ownedByThis = this.dedicatedChatOnly
                    ? (c && (c.wechatAccountId === this.accountId || c.id === this.data.targetChatId))
                    : (c && (String(c.id).startsWith('wxchat-') || c.title === '微信遥控') && !c.wechatAccountId);
                if (ownedByThis && c.workspaceId !== workspaceId) {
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
        if (!target) {
            target = this.dedicatedChatOnly
                ? chats.find(c => c && c.wechatAccountId === this.accountId && !c.legacyComparison)
                : chats.find(c => c && c.title === '微信遥控' && !c.legacyComparison && !c.wechatAccountId);
        }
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
            title: this.dedicatedChatOnly ? ('微信遥控·' + (this.slotLabel || maskId(this.data.ownerUserId))) : '微信遥控',
            model,
            messages: [],
            createdAt: now,
            updatedAt: now,
            workspaceId: this._wechatWorkspaceId(),
            ...(this.dedicatedChatOnly ? { wechatAccountId: this.accountId } : {})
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
            workspaceId: this._wechatWorkspaceId(),
            ...(this.dedicatedChatOnly ? { wechatAccountId: this.accountId } : {})
        };
        this._mutateStoreChats(list => [chat, ...list]);
        this.data.targetChatId = chat.id;
        this._persistState();
        await this._replyToOwner(`✅ 已新建并切换到会话「${chat.title}」\n模型：${chat.model || '默认'}`, contextToken);
    }

    async _cmdListChats(contextToken) {
        const store = this.deps.getStore();
        let chats = (store && Array.isArray(store.get('chats')) ? store.get('chats') : []).filter(c => c && !c.legacyComparison);
        if (this.dedicatedChatOnly) chats = chats.filter(c => c.wechatAccountId === this.accountId || c.id === this.data.targetChatId);
        const sorted = chats.slice().sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0)).slice(0, 12);
        this.lastListedChatIds = sorted.map(c => c.id);
        if (!sorted.length) { await this._replyToOwner('还没有对话。发 /new 新建一个，或直接发任务自动创建。', contextToken); return; }
        const lines = sorted.map((c, i) => `${i + 1}. ${c.id === this.data.targetChatId ? '👉 ' : ''}${cleanOneLine(c.title || '未命名', 28)}（${cleanOneLine(c.model || '默认模型', 30)}）`);
        await this._replyToOwner(`最近的对话（回复 /use 序号 切换）：\n${lines.join('\n')}`, contextToken);
    }

    async _cmdUseChat(arg, contextToken) {
        if (!arg) { await this._replyToOwner('用法：/use 序号（先发 /list 看序号）或 /use 关键词', contextToken); return; }
        const store = this.deps.getStore();
        let all = (store && Array.isArray(store.get('chats')) ? store.get('chats') : []).filter(c => c && !c.legacyComparison);
        if (this.dedicatedChatOnly) all = all.filter(c => c.wechatAccountId === this.accountId || c.id === this.data.targetChatId);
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

    _isVisionModel(providerId, modelName) {
        try {
            const info = this.deps.resolveModelInfo(providerId, modelName) || {};
            if (Array.isArray(info.inputModalities) && info.inputModalities.some(m => String(m).toLowerCase() === 'image')) return true;
            if (info.capabilities && info.capabilities.vision === true) return true;
        } catch (_) {}
        return false;
    }

    _contextWindowForModel(providerId, modelName) {
        try {
            const info = this.deps.resolveModelInfo(providerId, modelName) || {};
            const w = Number(info.contextWindow || info.contextWindowTokens);
            if (Number.isFinite(w) && w > 0) return Math.floor(w);
        } catch (_) {}
        return 0;
    }

    _computeEstimatedContextBudget(chat) {
        const store = this.deps.getStore();
        const settings = (store && store.get('settings')) || {};
        const modelStr = String(chat && chat.model || '');
        const sep = modelStr.indexOf('|');
        const pid = sep >= 0 ? modelStr.slice(0, sep) : String(chat && chat.providerId || '');
        const mid = sep >= 0 ? modelStr.slice(sep + 1) : modelStr;
        const win = this._contextWindowForModel(pid, mid) || Math.max(0, Math.floor(Number(chat && chat.contextWindowTokens) || 0));
        const sys = chat && typeof chat.systemPrompt === 'string' ? chat.systemPrompt : String(settings.systemPrompt || '');
        const rawMsgs = chat && Array.isArray(chat.messages) ? chat.messages : [];
        const normalized = [];
        for (const m of rawMsgs) {
            if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
            const text = extractMessageText(m.content);
            if (!text) continue;
            normalized.push({ role: m.role, content: text });
        }
        const estimatedInput = Math.floor(textBudget.estimateTokensFromText(sys) + textBudget.estimateTokensFromMessages(normalized) + 64);
        return {
            ...contextBudgetBuilder.buildContextBudget({
                step: 1, fitted: { estimatedTokens: estimatedInput }, outputReserve: 4096,
                toolSchemaTokens: 0, contextWindowTokens: win, prunedCount: 0, spilledCount: 0
            }),
            estimatedOnly: true
        };
    }

    _getContextBudgetForChat(chatOrId) {
        const chatId = typeof chatOrId === 'string' ? chatOrId : (chatOrId && chatOrId.id);
        if (this.activeRun && this.activeRun.chatId === chatId && this.activeRun.contextBudget) return this.activeRun.contextBudget;
        const mem = chatId ? this.chatContextBudgets.get(chatId) : null;
        if (mem) return mem;
        try {
            const rs = this.deps.getRunStore && this.deps.getRunStore();
            if (rs && typeof rs.listRuns === 'function' && typeof rs.getRun === 'function' && chatId) {
                const runs = (rs.listRuns({ chatId }) || []).filter(r => r && (!r.depth || r.depth === 0)).slice(0, 3);
                for (const r of runs) {
                    const detail = rs.getRun(r.runId, { previewChars: 0 });
                    if (!detail || !detail.ok || !Array.isArray(detail.records)) continue;
                    const rec = [...detail.records].reverse().find(x => x && x.type === 'context-budget');
                    if (rec) {
                        const b = normalizeBudgetRecord(rec);
                        this.chatContextBudgets.set(chatId, b);
                        return b;
                    }
                }
            }
        } catch (_) {}
        const chat = (chatOrId && typeof chatOrId === 'object') ? chatOrId : this._getTargetChat({ allowCreate: false });
        return chat ? this._computeEstimatedContextBudget(chat) : null;
    }

    _contextSummaryLine(ctx) {
        if (!ctx) return '上下文占用：暂无数据（尚未运行 Agent 步骤）';
        const used = (Number(ctx.estimatedInput) || 0) + (Number(ctx.outputReserve) || 0) + (Number(ctx.toolSchemaTokens) || 0);
        if (ctx.unknownWindow || !ctx.contextWindowTokens || ctx.percent == null) {
            return `上下文占用：约 ${fmtTokens(used)} tokens（未声明上下文窗口，百分比未知）`;
        }
        return `上下文占用：约 ${ctx.percent}%（~${fmtTokens(used)} / ${fmtTokens(ctx.contextWindowTokens)} tokens，剩余 ~${fmtTokens(ctx.remaining)}）`;
    }

    _contextDetailText(chat, ctx) {
        const lines = [
            `📊 当前会话上下文占用（${cleanOneLine(chat && chat.title || '微信遥控', 30)}）`,
            `模型：${chat && chat.model || '未设置'}`,
            this._contextSummaryLine(ctx)
        ];
        if (ctx) {
            lines.push(`组成明细：输入估算 ${fmtTokens(ctx.estimatedInput)} · 输出预留 ${fmtTokens(ctx.outputReserve)} · 工具定义 ${fmtTokens(ctx.toolSchemaTokens)}`);
            if (ctx.estimatedOnly) {
                lines.push('说明：当前按会话历史文字估算，运行一轮后显示 Agent 实时统计。');
            } else {
                lines.push(`最近统计：第 ${ctx.step || 1} 步 · 旧结果裁剪 ${ctx.prunedCount || 0} 处 · 溢出落盘 ${ctx.spilledCount || 0} 处`);
            }
            if (ctx.percent != null && ctx.percent >= 85) lines.push('提示：上下文压力较高，建议发 /new 开启新会话或在电脑端压缩上下文。');
        }
        return lines.join('\n');
    }

    async _cmdContext(contextToken) {
        const chat = this._getTargetChat({ allowCreate: false });
        if (!chat) {
            await this._replyToOwner('当前还没有会话，先发一条任务后会自动创建，再用 /context 查看上下文占用。', contextToken);
            return;
        }
        const ctx = this._getContextBudgetForChat(chat);
        await this._replyToOwner(this._contextDetailText(chat, ctx), contextToken);
    }

    _recordSubagentEvent(chatId, payload, run) {
        if (!chatId || !payload || typeof payload !== 'object' || !payload.subagentId) return;
        const rootKey = String(payload.rootRunId || payload.parentRunId || payload.runId || 'root');
        const key = `${rootKey}|${String(payload.subagentId).slice(0, 80)}`;
        let map = this.chatSubagents.get(chatId);
        if (!map) { map = new Map(); this.chatSubagents.set(chatId, map); }
        const prev = map.get(key) || {};
        const type = String(payload.type || '');
        const next = {
            ...prev,
            key,
            subagentId: String(payload.subagentId).slice(0, 80),
            name: cleanOneLine(payload.name !== undefined ? payload.name : prev.name, 80),
            depth: Number.isInteger(Number(payload.depth)) ? Number(payload.depth) : (prev.depth || 1),
            parentRunId: payload.parentRunId || prev.parentRunId || '',
            rootRunId: payload.rootRunId || prev.rootRunId || '',
            updatedAt: Date.now(),
            startedAt: prev.startedAt || Date.now()
        };
        if (type === 'agent-subagent-start') {
            next.status = 'running';
            next.runId = payload.runId || prev.runId || '';
            next.task = cleanOneLine(payload.task || prev.task || '', 300);
            next.maxSteps = Number(payload.maxSteps) || prev.maxSteps || 0;
            next.permissionMode = payload.permissionMode || prev.permissionMode || '';
        } else if (type === 'agent-subagent-update') {
            next.status = payload.status || prev.status || 'running';
            if (payload.step != null) next.step = Number(payload.step) || 0;
            if (payload.maxSteps != null) next.maxSteps = Number(payload.maxSteps) || 0;
            if (payload.phase) next.phase = cleanOneLine(payload.phase, 80);
            if (payload.lastToolTitle) next.lastToolTitle = cleanOneLine(payload.lastToolTitle, 80);
            if (payload.usage) next.usage = payload.usage;
            if (payload.durationMs != null) next.durationMs = Number(payload.durationMs) || 0;
            next.runId = next.runId || prev.runId || '';
        } else if (type === 'agent-subagent-end') {
            const rawStatus = String(payload.status || payload.stopReason || 'completed');
            next.status = rawStatus === 'done' ? 'completed' : rawStatus;
            next.stopReason = payload.stopReason || prev.stopReason || '';
            next.endedAt = Date.now();
            next.durationMs = Number(payload.durationMs) || (next.endedAt - next.startedAt);
            if (payload.usage) next.usage = payload.usage;
            if (payload.outputPreview) next.outputPreview = cleanOneLine(payload.outputPreview, 200);
            if (payload.diagnostic) next.diagnostic = cleanOneLine(payload.diagnostic, 200);
            next.runId = next.runId || prev.runId || payload.runId || '';
        } else {
            next.status = payload.status || prev.status || 'running';
        }
        map.set(key, next);
        // Bound memory per chat: drop oldest finished entries first, keep running ones.
        if (map.size > 24) {
            const finishedSorted = Array.from(map.entries())
                .filter(([, v]) => !['running', 'awaiting_approval', 'pending'].includes(v.status))
                .sort((a, b) => (a[1].startedAt || 0) - (b[1].startedAt || 0));
            for (const [k] of finishedSorted) {
                if (map.size <= 24) break;
                map.delete(k);
            }
        }
        if (run && run.subagentKeys) run.subagentKeys.add(key);
    }

    _listSubagentsForChat(chatId) {
        if (!chatId) return [];
        const out = [];
        const map = this.chatSubagents.get(chatId);
        if (map) for (const v of map.values()) out.push({ ...v });
        try {
            const rs = this.deps.getRunStore && this.deps.getRunStore();
            if (rs && typeof rs.listRuns === 'function') {
                const knownRunIds = new Set(out.map(s => s.runId).filter(Boolean));
                const childRuns = (rs.listRuns({ chatId, includeSubagents: true }) || []).filter(r => r && Number(r.depth) > 0);
                for (const r of childRuns) {
                    if (knownRunIds.has(r.runId)) continue;
                    out.push({
                        key: `disk|${r.runId}`, subagentId: '', runId: r.runId, name: r.name || '子智能体',
                        status: r.status || 'completed', depth: r.depth || 1, startedAt: r.startedAt || 0,
                        updatedAt: r.updatedAt || r.startedAt || 0, step: r.stepCount || 0, fromRunStore: true
                    });
                }
            }
        } catch (_) {}
        out.sort((a, b) => Number(b.startedAt || b.updatedAt || 0) - Number(a.startedAt || a.updatedAt || 0));
        return out.slice(0, 20);
    }

    _subagentStatusText(chat) {
        const subs = chat ? this._listSubagentsForChat(chat.id) : [];
        const enabled = chat && chat.subagentsEnabled === true;
        const activeCount = subs.filter(s => ['running', 'awaiting_approval', 'pending'].includes(s.status)).length;
        const lines = [
            `🤖 子智能体情况${chat ? `（会话：${cleanOneLine(chat.title || '未命名', 24)}）` : ''}`,
            `会话开关：${enabled ? '已开启' : '已关闭'}（/subagent on 开启 · /subagent off 关闭）`,
            `记录统计：最近 ${subs.length} 个，进行中 ${activeCount} 个（每次创建仍需你回复 y 批准）`
        ];
        if (!subs.length) {
            lines.push('暂无子智能体记录。任务需要拆分并行时，Agent 会申请创建子智能体。');
        } else {
            lines.push('');
            for (const s of subs.slice(0, 12)) {
                const [icon, label] = SUBAGENT_STATUS_META[s.status] || ['▫️', String(s.status || '未知')];
                const title = cleanOneLine(s.name || s.subagentId || '子智能体', 30);
                const idTag = s.subagentId ? `（${s.subagentId}）` : '';
                let detail = '';
                if (['running', 'awaiting_approval', 'pending'].includes(s.status)) {
                    detail = `第 ${s.step || 1}${s.maxSteps ? '/' + s.maxSteps : ''} 步` + (s.phase ? ` · ${cleanOneLine(s.phase, 30)}` : '');
                    if (s.lastToolTitle) detail += ` · 工具 ${cleanOneLine(s.lastToolTitle, 24)}`;
                } else {
                    const secs = Number(s.durationMs) > 0 ? ` · ${(Number(s.durationMs) / 1000).toFixed(1)}s` : '';
                    const tok = s.usage && Number(s.usage.total_tokens) > 0 ? ` · ${fmtTokens(s.usage.total_tokens)} tok` : '';
                    detail = `${secs}${tok}`.replace(/^ · /, '');
                }
                lines.push(`${icon} ${title}${idTag} — ${label}${detail ? ' · ' + detail : ''}`);
                if (s.task) lines.push(`   任务：${cleanOneLine(s.task, 56)}`);
                if (s.outputPreview) lines.push(`   结果：${cleanOneLine(s.outputPreview, 80)}`);
                else if (s.diagnostic) lines.push(`   诊断：${cleanOneLine(s.diagnostic, 80)}`);
            }
            if (subs.length > 12) lines.push(`…其余 ${subs.length - 12} 个记录略`);
        }
        return lines.join('\n');
    }

    async _cmdSubagentStatus(contextToken) {
        const chat = this._getTargetChat({ allowCreate: false });
        await this._replyToOwner(this._subagentStatusText(chat), contextToken);
    }

    _subagentRunFooter(chatId, run) {
        if (!run || !run.subagentKeys || !run.subagentKeys.size) return '';
        const map = this.chatSubagents.get(chatId);
        const items = map ? Array.from(run.subagentKeys).map(k => map.get(k)).filter(Boolean) : [];
        if (!items.length) return `🤖 本轮子智能体：${run.subagentKeys.size} 个（回复 /subagent 查看详情）`;
        const done = items.filter(s => s.status === 'completed').length;
        const active = items.filter(s => ['running', 'awaiting_approval', 'pending'].includes(s.status)).length;
        const other = items.length - done - active;
        return `🤖 本轮子智能体 ${items.length} 个：完成 ${done} · 进行中 ${active} · 其他 ${other}（回复 /subagent 查看详情）`;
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

    // ---------------- Outbound files & produced artifacts to WeChat ----------------

    _snapshotWorkspaceFiles(rootDir) {
        const out = new Map();
        const root = path.resolve(rootDir || this._wechatWorkspaceRoot());
        const startedAt = Date.now();
        let visited = 0;
        const stack = [{ abs: root, rel: '', depth: 0 }];
        while (stack.length && visited < 4000 && Date.now() - startedAt < 600) {
            const cur = stack.pop();
            let entries = [];
            try { entries = fs.readdirSync(cur.abs, { withFileTypes: true }); } catch (_) { continue; }
            for (const ent of entries) {
                if (++visited > 4000 || Date.now() - startedAt >= 600) break;
                const name = String(ent.name || '');
                if (!name || ent.isSymbolicLink()) continue;
                const abs = path.join(cur.abs, name);
                const rel = cur.rel ? cur.rel + '/' + name : name;
                if (ent.isDirectory()) {
                    if (cur.depth < 4 && !SNAPSHOT_SKIP_DIRS.has(name.toLowerCase())) {
                        stack.push({ abs, rel, depth: cur.depth + 1 });
                    }
                    continue;
                }
                if (!ent.isFile() || isSensitiveRelPath(rel)) continue;
                if (/\.(tmp|swp|swo|part|crdownload)$/i.test(name) || name.endsWith('~')) continue;
                try {
                    const st = fs.statSync(abs);
                    if (st.isFile()) out.set(rel, `${st.size}:${st.mtimeMs}`);
                } catch (_) {}
            }
        }
        return out;
    }

    _diffProducedFiles(beforeMap, afterMap) {
        const changed = [];
        for (const [rel, sig] of afterMap.entries()) {
            if (beforeMap.get(rel) !== sig) changed.push(rel);
        }
        changed.sort((a, b) => a.localeCompare(b, 'zh-CN'));
        return changed;
    }

    _resolveWorkspaceFileForSend(input) {
        const raw = String(input || '').trim().replace(/^"|"$/g, '');
        if (!raw) return { ok: false, error: '请提供文件路径' };
        if (/[\u0000-\u001f]/.test(raw)) return { ok: false, error: '路径包含非法字符' };
        const rootAbs = path.resolve(this._wechatWorkspaceRoot());
        const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootAbs, raw);
        const rel = path.relative(rootAbs, candidate);
        const insideLexical = rel && !rel.startsWith('..') && !path.isAbsolute(rel);
        if (!insideLexical || !candidate.toLowerCase().startsWith(rootAbs.toLowerCase() + path.sep)) {
            return { ok: false, error: '只能发送微信专用工作区内的文件（路径越界已拒绝）' };
        }
        const relNorm = rel.split(path.sep).join('/');
        if (isSensitiveRelPath(relNorm)) {
            return { ok: false, error: '出于安全考虑不发送凭据/密钥类文件（如 .env、私钥、.npmrc）' };
        }
        let realRoot, realFile;
        try { realRoot = fs.realpathSync.native(rootAbs); } catch (_) { realRoot = rootAbs; }
        try { realFile = fs.realpathSync.native(candidate); } catch (_) {
            return { ok: false, error: `找不到文件：${cleanOneLine(relNorm, 80)}` };
        }
        const realRel = path.relative(realRoot, realFile);
        if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
            return { ok: false, error: '该文件通过链接指向工作区之外，已拒绝发送' };
        }
        let stat;
        try { stat = fs.statSync(realFile); } catch (_) { return { ok: false, error: '无法读取文件状态' }; }
        if (!stat.isFile()) return { ok: false, error: '目标不是普通文件（文件夹请先发 /ls 查看）' };
        if (!stat.size) return { ok: false, error: '文件是空的（0 字节），微信不展示空附件' };
        if (stat.size > MAX_OUTBOUND_FILE_BYTES) return { ok: false, error: '文件超过 20MB 上限，微信通道不支持自动上传这么大的附件' };
        return { ok: true, absPath: realFile, relPath: relNorm, fileName: path.basename(realFile), size: stat.size };
    }

    async _sendResolvedFileToWechat(fileInfo, contextToken) {
        if (typeof this.client.sendFile !== 'function') throw new Error('当前客户端不支持文件上传发送');
        const buf = fs.readFileSync(fileInfo.absPath);
        return this.client.sendFile(
            this.data.baseUrl, this.token, this.data.ownerUserId,
            contextToken || this.data.contextTokens[this.data.ownerUserId] || '',
            buf, fileInfo.fileName,
            { signal: null, sleepFn: this.sleepFn }
        );
    }

    _getLastProducedPaths() {
        return this.lastProducedByChat.get(this.data.targetChatId || '') || [];
    }

    async _cmdSend(arg, contextToken) {
        const a = String(arg || '').trim();
        const lastPaths = this._getLastProducedPaths();
        if (!a || /^last$/i.test(a)) {
            if (!lastPaths.length) {
                await this._replyToOwner('用法：/send 文件路径（相对微信专用工作区，如 output/report.pdf 或 chart.png）\n作用：把工作区里的图片/文件作为微信原生图片或附件卡片发给你。Agent 每次任务新增/修改的文件也会自动回传。', contextToken);
                return;
            }
            if (/^last$/i.test(a)) {
                const batch = lastPaths.slice(0, 5);
                let sent = 0;
                const fails = [];
                for (const rel of batch) {
                    const info = this._resolveWorkspaceFileForSend(rel);
                    if (!info.ok) { fails.push(`${rel}（${info.error}）`); continue; }
                    try { await this._sendResolvedFileToWechat(info, contextToken); sent++; }
                    catch (e) { fails.push(`${info.fileName}（${cleanOneLine(e && e.message, 60)}）`); }
                    await this.sleepFn(400, null);
                }
                if (fails.length || sent === 0) {
                    await this._replyToOwner(`已重发最近产物：成功 ${sent} 个${fails.length ? '，失败：' + fails.slice(0, 3).join('；') : ''}`, contextToken);
                }
                return;
            }
            // Bare /send shows numbered recent artifacts for easy mobile reply.
            const lines = lastPaths.slice(0, 20).map((rel, i) => `${i + 1}. ${rel}`);
            await this._replyToOwner(`最近任务变更/产出的文件：\n${lines.join('\n')}\n\n回复 /send 序号（如 /send 1）直接发送，或 /send 具体路径。`, contextToken);
            return;
        }
        if (/^\d+$/.test(a) && lastPaths.length) {
            const idx = parseInt(a, 10) - 1;
            const picked = lastPaths[idx];
            if (!picked) { await this._replyToOwner(`序号 ${a} 超出范围（共 ${Math.min(20, lastPaths.length)} 项），发 /send 查看列表。`, contextToken); return; }
            const info = this._resolveWorkspaceFileForSend(picked);
            if (!info.ok) { await this._replyToOwner('发送失败：' + info.error, contextToken); return; }
            try { await this._sendResolvedFileToWechat(info, contextToken); }
            catch (e) { await this._replyToOwner('发送文件失败：' + cleanOneLine(e && e.message, 140), contextToken); }
            return;
        }
        const info = this._resolveWorkspaceFileForSend(a);
        if (!info.ok) { await this._replyToOwner('发送失败：' + info.error, contextToken); return; }
        try {
            await this._sendResolvedFileToWechat(info, contextToken);
        } catch (e) {
            await this._replyToOwner('发送文件失败：' + cleanOneLine(e && e.message, 140), contextToken).catch(() => {});
        }
    }

    _rememberProducedFiles(chatId, relPaths) {
        if (!chatId) return;
        this.lastProducedByChat.set(chatId, (relPaths || []).slice(0, 50));
        if (this.lastProducedByChat.size > 50) {
            const firstKey = this.lastProducedByChat.keys().next().value;
            this.lastProducedByChat.delete(firstKey);
        }
    }

    async _autoSendProducedFiles(chatId, relPaths, contextToken, outcomeOk) {
        if (!Array.isArray(relPaths) || !relPaths.length) return { skipped: true };
        if (!outcomeOk) {
            return { skipped: true, notAutoSent: true };
        }
        const toSend = relPaths.slice(0, MAX_AUTO_SEND_FILES);
        const omittedCount = relPaths.length - toSend.length;
        let sentCount = 0;
        const failures = [];
        for (const rel of toSend) {
            const info = this._resolveWorkspaceFileForSend(rel);
            if (!info.ok) { failures.push(`${cleanOneLine(rel, 40)}：${info.error}`); continue; }
            try {
                await this._sendResolvedFileToWechat(info, contextToken);
                sentCount++;
            } catch (e) {
                failures.push(`${info.fileName}（${cleanOneLine(e && e.message, 60)}）`);
            }
            await this.sleepFn(450, null); // pace uploads to avoid WeChat rate limiting
        }
        if (failures.length || omittedCount > 0) {
            const parts = [`📎 产物附件回传：成功发到微信 ${sentCount} 个`];
            if (failures.length) parts.push(`，失败 ${failures.length} 个（${failures.slice(0, 3).join('；')}）`);
            if (omittedCount > 0) parts.push(`\n另有 ${omittedCount} 个变更文件未自动回传，回复 /send 查看编号后单独发送。`);
            await this._replyToOwner(parts.join(''), contextToken).catch(() => {});
        }
        return { sentCount, failures: failures.length, omittedCount };
    }

    // ---------------- Run real Agent loop for WeChat prompts ----------------

    _getLoopModule() {
        return this.deps.loopModule || require('../agent/loop');
    }

    _isChatRunActive(chatId) {
        try { return this._getLoopModule().isChatControllerActive(chatId); } catch (_) { return false; }
    }

    async _runWechatPrompt(promptText, contextToken, extra = {}) {
        const chat = this._getTargetChat({ allowCreate: true });
        if (!chat) { await this._replyToOwner('无法创建会话，请检查电脑端存储是否就绪。', contextToken); return; }
        const ownBusy = !!(this.activeRun && this.activeRun.chatId === chat.id);
        const otherChatBusy = !!this.activeRun && !ownBusy;
        const chatBusy = ownBusy || otherChatBusy || this._isChatRunActive(chat.id);
        if (chatBusy) {
            const steerText = String(promptText || '').trim();
            const mediaCount = Array.isArray(extra.mediaRefs) ? extra.mediaRefs.length : 0;
            const loopMod = this._getLoopModule();
            if (!steerText) {
                await this._replyToOwner('⏳ 当前会话有正在执行的任务。插话请直接发文字；回复 /stop 可停止当前任务。', contextToken);
                return;
            }
            if (otherChatBusy) {
                await this._replyToOwner('⏳ 另一个微信会话还有正在运行的任务，请等它完成或先回复 /stop 停止。', contextToken);
                return;
            }
            const enq = loopMod.enqueueChatSteer(chat.id, steerText);
            if (!enq || !enq.ok) {
                await this._replyToOwner(`⚠️ 插话队列已满或入队失败（${(enq && enq.code) || 'error'}，上限 8 条 / 1.2 万字），请稍后再发或回复 /stop。`, contextToken);
                return;
            }
            const desktopRunNote = !ownBusy ? '（检测到当前是电脑端发起的任务，插话同样会注入）' : '';
            const ackHead = enq.interruptingModel
                ? `⚡ 本轮第 ${enq.cumulative} 条插话已实时插入（已打断正在输出的旧内容，正在带着你的新指令继续）`
                : `📨 插话已收到：本轮第 ${enq.cumulative} 条${desktopRunNote}，当前工具步骤完成后立即插入，无需等整个任务答完`;
            await this._replyToOwner(
                `${ackHead}。回复 /stop 可停止任务。`
                + (mediaCount ? '\n提示：任务执行中的插话本次只接收文字，附带图片/文件未加入插话（可等本轮结束后再发）。' : ''),
                contextToken
            );
            return;
        }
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

        const refreshed = this._getTargetChat({ allowCreate: false }) || chat;
        const modelStr = String(refreshed.model || chat.model || '');
        const sep = modelStr.indexOf('|');
        const providerId = sep >= 0 ? modelStr.slice(0, sep) : (refreshed.providerId || chat.providerId || '');
        const modelName = sep >= 0 ? modelStr.slice(sep + 1) : modelStr;
        if (!providerId || !modelName) {
            await this._replyToOwner('尚未配置可用模型。请先在电脑「设置 → 模型服务商」里配置模型和 API Key。', contextToken);
            return;
        }

        const mediaRefs = Array.isArray(extra.mediaRefs) ? extra.mediaRefs : [];
        let mediaResult = null;
        if (mediaRefs.length) {
            mediaResult = await processWechatMediaItems(mediaRefs, {
                workspaceRoot: this._wechatWorkspaceRoot(),
                downloadMedia: ref => {
                    if (typeof this.client.downloadMedia !== 'function') throw new Error('当前客户端不支持媒体下载');
                    return this.client.downloadMedia(ref, { signal: extra.signal || null });
                }
            });
            if (!mediaResult.chatAttachments.length && !mediaResult.promptExtraBlocks.length && mediaResult.errors.length && !promptText) {
                await this._replyToOwner('媒体接收失败：\n' + mediaResult.errors.slice(0, 3).join('\n') + '\n\n请重新发送图片/文件，或改用文字描述任务。', contextToken);
                return;
            }
        }

        const vision = this._isVisionModel(providerId, modelName);
        const allImageParts = mediaResult ? mediaResult.imageParts : [];
        const imageParts = vision ? allImageParts : [];
        const displayPrompt = String(promptText || '').trim() || (allImageParts.length ? '请查看我发来的图片' : '请查看我发来的附件');
        const extraBlocks = mediaResult ? mediaResult.promptExtraBlocks.slice() : [];
        const mediaNotices = mediaResult ? mediaResult.notices.slice() : [];
        if (allImageParts.length && !vision) {
            const notice = `当前模型（${modelName}）未声明图片视觉能力，图片已保存到工作区路径，未直接作为图像送入模型（可用 /model 切换视觉模型）。`;
            mediaNotices.push(notice);
            extraBlocks.push(`[说明：${notice}]`);
        }
        if (mediaResult && mediaResult.errors.length) {
            for (const errText of mediaResult.errors.slice(0, 4)) mediaNotices.push('⚠️ ' + errText);
        }
        const modelPromptText = [displayPrompt, ...extraBlocks].filter(Boolean).join('\n\n');
        const currentModelContent = imageParts.length
            ? [{ type: 'text', text: modelPromptText }, ...imageParts]
            : modelPromptText;
        // Only images go into `content.attachments` (desktop renders thumbnails and
        // re-converts them); non-image files are noted inline so desktop never
        // re-sends an empty base64 file_data placeholder on follow-up turns.
        const imageAttachments = mediaResult ? mediaResult.chatAttachments.filter(a => String(a.type || '').startsWith('image/')) : [];
        const nonImageAttachments = mediaResult ? mediaResult.chatAttachments.filter(a => !String(a.type || '').startsWith('image/')) : [];
        const displayWithFileNote = nonImageAttachments.length
            ? displayPrompt + '\n' + nonImageAttachments.map(a => `[附件: ${a.name}]`).join(' ')
            : displayPrompt;
        const userMsgContent = imageAttachments.length
            ? { content: displayWithFileNote, attachments: imageAttachments }
            : displayWithFileNote;
        const userMsg = { role: 'user', content: userMsgContent, timestamp: Date.now() };
        let freshChat = refreshed;
        this._mutateStoreChats(list => list.map(c => {
            if (!c || c.id !== chat.id) return c;
            const msgs = Array.isArray(c.messages) ? c.messages : [];
            freshChat = { ...c, messages: [...msgs, userMsg], updatedAt: Date.now() };
            return freshChat;
        }));

        const requestId = 'wx-' + crypto.randomBytes(12).toString('hex');
        const wechatWorkspaceId = this._wechatWorkspaceId();
        this._ensureWechatDefaultPermission(chat);
        const permissionMode = this._wechatPermissionModeFor(chat) || 'standard';
        const mcpServerIds = Array.isArray(settings.mcpServers)
            ? settings.mcpServers.filter(s => s && s.enabled).map(s => s.id).filter(Boolean).slice(0, 32) : [];
        const messages = freshChat.messages || [];
        const modelMessages = buildModelMessagesFromChat(messages, {
            currentIndex: messages.length - 1,
            currentModelContent,
            vision
        });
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
            messages: modelMessages,
            agentRunRefs,
            workspaceId: wechatWorkspaceId || freshChat.workspaceId,
            permissionMode,
            subagentsEnabled: freshChat.subagentsEnabled === true,
            enableThinking: freshChat.enableThinking !== undefined ? freshChat.enableThinking : settings.enableThinking !== false,
            ...(typeof freshChat.reasoningEffort === 'string' && freshChat.reasoningEffort ? { reasoningEffort: freshChat.reasoningEffort } : {}),
            ...(mcpServerIds.length ? { mcpServerIds } : {}),
            ...(freshChat.agentConfig && Number.isInteger(freshChat.agentConfig.maxSteps) && freshChat.agentConfig.maxSteps >= 0 ? { agent: { maxSteps: freshChat.agentConfig.maxSteps } } : {}),
            // Main-process-only steer bridge (functions never cross renderer IPC).
            consumeSteerMessages: () => this._getLoopModule().consumeChatSteer(chat.id),
            steerLabel: '【用户插话补充】'
        };

        const run = {
            requestId, chatId: chat.id, startedAt: Date.now(), accumulated: '', maxStep: 0, runId: '',
            contextBudget: null, subagentKeys: new Set(), mediaNotices,
            sentProgressNotices: new Set(), progressNoticeCount: 0
        };
        this.activeRun = run;
        this._notify();

        let ackSent = false;
        const ackTimer = setTimeout(() => {
            ackSent = true;
            // Only ping when nothing has streamed yet; never show misleading "第 1 步" acks.
            if (this.activeRun === run && this.pendingApprovals.size === 0 && !run.accumulated) {
                void this._replyToOwner('⏳ 任务仍在处理中（模型思考或工具调用耗时较长）…完成后会把结果发给你；执行中直接发文字可实时插话，回复 /stop 可停止。', contextToken).catch(() => {});
            }
        }, 10000);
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
                        const type = String(payload.type || '');
                        const isSubagentEvent = type.startsWith('agent-subagent-') || !!payload.subagentId;
                        if (payload.step && !isSubagentEvent && Number(payload.step) > run.maxStep) run.maxStep = Number(payload.step);
                        if (payload.requestId === requestId && payload.runId && !run.runId && !isSubagentEvent) run.runId = payload.runId;
                        if (payload.type === 'agent-approval-request') this._recordWechatApproval(payload, requestId);
                        else if (payload.type === 'agent-approval-resolved') this._clearResolvedApproval(payload.approvalId);
                        else if (type === 'agent-context-budget' && !payload.subagentId) {
                            run.contextBudget = normalizeBudgetRecord(payload);
                            this.chatContextBudgets.set(chat.id, run.contextBudget);
                        } else if (type.startsWith('agent-subagent-')) {
                            this._recordSubagentEvent(chat.id, payload, run);
                        } else if (type === 'agent-notice' && !isSubagentEvent) {
                            const code = String(payload.code || '');
                            const shouldPush = code === 'needs_user' || code === 'retry_after_failure'
                                || (payload.level === 'warn' && code !== 'model_tools_maybe_unsupported');
                            const key = cleanOneLine(payload.message, 200) || code;
                            if (shouldPush && key && !run.sentProgressNotices.has(key) && run.progressNoticeCount < 6) {
                                run.sentProgressNotices.add(key);
                                run.progressNoticeCount++;
                                const icon = payload.level === 'warn' || code === 'needs_user' ? '⚠️' : 'ℹ️';
                                void this._replyToOwner(`${icon} 任务过程提示：${cleanOneLine(payload.message || code, 300)}`, contextToken).catch(() => {});
                            }
                        }
                    } else if (channel === 'stream-end') {
                        if (!run.runId && payload.agentRunId) run.runId = String(payload.agentRunId);
                        // Agent loop stream-end carries `agentStatus` (+ `cancelled:true`),
                        // not `status`; older callers/tests may pass `status`.
                        let st = String(payload.agentStatus || payload.status || (payload.cancelled === true ? 'cancelled' : 'completed')).toLowerCase();
                        if (st === 'complete') st = 'completed';
                        if (payload.cancelled === true || st === 'cancelled') {
                            settle({ ok: false, status: 'cancelled', error: '任务被取消中止', warning: payload.warning, content: run.accumulated || payload.finalText || '' });
                        } else if (st === 'error') {
                            settle({ ok: false, status: 'error', error: cleanOneLine(payload.error || payload.message, 600) || '模型请求失败', warning: payload.warning, content: run.accumulated || payload.finalText || '' });
                        } else if (st === 'needs_user') {
                            settle({ ok: false, status: 'needs_user', error: payload.warning || '任务已暂停并等待你的处理', warning: payload.warning, content: payload.finalText || run.accumulated || '' });
                        } else if (st === 'budget_exceeded') {
                            settle({ ok: false, status: 'budget_exceeded', error: payload.warning || '超出运行预算上限，任务已停止', warning: payload.warning, content: payload.finalText || run.accumulated || '' });
                        } else if (st === 'max_steps') {
                            settle({ ok: true, status: 'max_steps', warning: payload.warning || '已达到最大执行步数上限，任务提前结束', content: payload.finalText || run.accumulated || '' });
                        } else {
                            settle({ ok: true, status: st || 'completed', warning: payload.warning, content: run.accumulated || payload.finalText || '' });
                        }
                    } else if (channel === 'stream-error') {
                        settle({ ok: false, status: 'error', error: cleanOneLine(payload.error, 600) || '模型请求失败', code: payload.code, content: run.accumulated });
                    }
                } catch (_) {}
            }
        };

        const runWorkspaceRoot = this._wechatWorkspaceRoot();
        const preRunSnapshot = this._snapshotWorkspaceFiles(runWorkspaceRoot);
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
        const streamedAnswer = outcome.content || '';
        let persistedAnswer = streamedAnswer;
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
                    : (outcome.status === 'cancelled'
                        ? `任务已中止（被取消），未完成。${persistedAnswer ? '\n\n中止前的部分输出：\n' + persistedAnswer : ''}`
                        : (outcome.status === 'needs_user' && persistedAnswer)
                            ? persistedAnswer
                            : `处理未完成：${outcome.error || '未知错误'}${persistedAnswer ? '\n\n部分输出：\n' + persistedAnswer : ''}`);
                const assistantMsg = {
                    role: 'assistant',
                    content: { content: bodyText, reasoning_content: '' },
                    mode: 'agent',
                    status: outcome.status === 'cancelled' ? 'cancelled' : (outcome.ok ? 'complete' : 'error'),
                    time: new Date().toISOString(),
                    timestamp: Date.now(),
                    ...(run.runId ? { agent: { runId: run.runId } } : {})
                };
                this._mutateStoreChats(list => list.map(c => {
                    if (!c || c.id !== chat.id) return c;
                    const curMsgs = Array.isArray(c.messages) ? c.messages : [];
                    // Fill an empty placeholder previously created by reconcileRuns.
                    if (run.runId) {
                        const idx = curMsgs.findIndex(m => m && m.role === 'assistant' && m.agent && m.agent.runId === run.runId);
                        if (idx >= 0) {
                            const next = curMsgs.slice();
                            next[idx] = { ...next[idx], ...assistantMsg, agent: { ...(next[idx].agent || {}), ...(assistantMsg.agent || {}) } };
                            return { ...c, messages: next, updatedAt: Date.now() };
                        }
                    }
                    return { ...c, messages: [...curMsgs, assistantMsg], updatedAt: Date.now() };
                }));
                persistedAnswer = bodyText;
            }
        } catch (_) {}

        try { this.deps.notifyDesktop('wechat-chats-updated', { chatIds: [chat.id] }); } catch (_) {}

        let changedRelPaths = [];
        if (outcome.ok) {
            try {
                const afterSnapshot = this._snapshotWorkspaceFiles(runWorkspaceRoot);
                changedRelPaths = this._diffProducedFiles(preRunSnapshot, afterSnapshot);
            } catch (_) {}
        }
        this._rememberProducedFiles(chat.id, changedRelPaths);

        let wechatReply;
        if (outcome.status === 'cancelled') {
            wechatReply = '⏹ 任务已中止（被取消），没有执行完成。' + (streamedAnswer
                ? `\n\n中止前的部分输出：\n${streamedAnswer}`
                : '\n（中止前没有生成最终回复，可重新发送任务或换一个执行方式。）');
        } else if (outcome.status === 'needs_user') {
            const extraDetail = persistedAnswer && persistedAnswer !== outcome.error ? persistedAnswer : '';
            wechatReply = `⚠️ ${outcome.error || '任务已暂停，等待你的处理'}${extraDetail ? '\n\n' + extraDetail : ''}`;
        } else if (!outcome.ok) {
            wechatReply = `❌ ${outcome.error || '执行失败'}${streamedAnswer ? '\n\n已生成的部分内容：\n' + streamedAnswer : ''}`;
        } else {
            wechatReply = persistedAnswer + (outcome.warning ? `\n\n⚠️ ${outcome.warning}` : '');
        }
        const contextLine = this._contextSummaryLine(run.contextBudget || this._getContextBudgetForChat(chat.id));
        const footerLines = [contextLine, this._subagentRunFooter(chat.id, run), ...(run.mediaNotices || []).slice(0, 4)].filter(Boolean);
        if (changedRelPaths.length) {
            footerLines.push(`📎 本次新增/修改 ${changedRelPaths.length} 个文件${changedRelPaths.length > MAX_AUTO_SEND_FILES ? `（自动发回前 ${MAX_AUTO_SEND_FILES} 个，其余发 /send 获取）` : '，下面直接以附件发回微信'}`);
        }
        const footer = footerLines.join('\n');
        if (footer) {
            const maxBody = Math.max(1000, MAX_REPLY_FOR_WECHAT - footer.length - 40);
            if (wechatReply.length > maxBody) wechatReply = wechatReply.slice(0, maxBody) + '\n…（回复过长已截取）';
            wechatReply += '\n\n' + footer;
        }
        await this._replyToOwner(wechatReply, contextToken);
        if (changedRelPaths.length) {
            try { await this._autoSendProducedFiles(chat.id, changedRelPaths, contextToken, outcome.ok); } catch (_) {}
        }
        // Any steer that arrived too late to be consumed by the finished loop is
        // never dropped: continue it automatically in a follow-up turn.
        const leftover = this._getLoopModule().peekChatSteer(chat.id);
        if (leftover.length) {
            if (outcome.ok && extra._steerFollowUpDepth !== true) {
                this._getLoopModule().consumeChatSteer(chat.id); // drain before follow-up
                // stream-end fires BEFORE loop.js finally releases activeChatControllers;
                // wait until the chat lock is actually released to avoid a run collision.
                for (let i = 0; i < 60 && this._isChatRunActive(chat.id); i++) {
                    await this.sleepFn(150, null);
                }
                const followText = leftover.join('\n\n').slice(0, 12000);
                await this._replyToOwner(`📨 刚才的插话在上一轮收尾前来不及插入，现在自动接着处理（共 ${leftover.length} 条）…`, contextToken).catch(() => {});
                await this._runWechatPrompt(followText, contextToken, { _steerFollowUpDepth: true });
            } else {
                this._getLoopModule().consumeChatSteer(chat.id); // drain stale items
                await this._replyToOwner(`提示：有 ${leftover.length} 条插话因当前任务结束/中止未执行，可重新发送。`, contextToken).catch(() => {});
            }
        }
    }
}

function registerWechatBotIpc(handleTrusted, manager, options = {}) {
    const registry = options.registry || null;
    handleTrusted('wechat-bot-get-state', () => (registry ? registry.getCombinedStatus() : manager.getStatus()));
    handleTrusted('wechat-bot-start-login', async () => manager.startLogin());
    handleTrusted('wechat-bot-cancel-login', () => { manager.cancelLogin(); return { ok: true }; });
    handleTrusted('wechat-bot-set-enabled', async (_event, payload = {}) => manager.setEnabled(payload && payload.enabled === true));
    handleTrusted('wechat-bot-disconnect', () => manager.disconnect());
    handleTrusted('wechat-bot-set-workspace', async (_event, payload = {}) => {
        return registry ? registry.setWorkspaceForAll(payload && payload.workspacePath) : manager.setWorkspacePath(payload && payload.workspacePath);
    });
    if (registry) {
        handleTrusted('wechat-bot-start-add-account-login', async () => registry.startAddAccountLogin());
        handleTrusted('wechat-bot-cancel-add-account-login', () => registry.cancelAddAccountLogin());
        handleTrusted('wechat-bot-set-account-enabled', async (_event, payload = {}) => registry.setAccountEnabled(payload && payload.accountId, payload && payload.enabled === true));
        handleTrusted('wechat-bot-remove-account', (_event, payload = {}) => registry.removeAccount(payload && payload.accountId));
    }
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
