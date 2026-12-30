'use strict';

// WeChat official iLink Bot protocol client (ilinkai.weixin.qq.com).
// Protocol aligned with the official iLink Bot API (as implemented in MIT dsh-im):
//   - QR login: POST ilink/bot/get_bot_qrcode?bot_type=3, GET get_qrcode_status
//   - Open session: POST msg/notifystart (required before getupdates)
//   - Poll: POST getupdates with get_updates_buf cursor
//   - Send text: POST sendmessage with context_token (~1800 char chunks)
// Pure Node fetch, zero external dependencies, strict Tencent HTTPS origin allowlist.

const crypto = require('node:crypto');

const DEFAULT_BASE = 'https://ilinkai.weixin.qq.com';
const BOT_TYPE = '3';
const ILINK_APP_ID = 'bot';
const ILINK_CLIENT_VERSION = (2 << 16) | (4 << 8) | 6; // 2.4.6
const TEXT_LIMIT = 1800;
const MAX_RESPONSE_CHARS = 4 * 1024 * 1024;

class ILinkError extends Error {
    constructor(message, extra = {}) {
        super(message);
        this.name = 'ILinkError';
        Object.assign(this, extra);
    }
}

function isOfficialWeixinHost(hostname) {
    return /(^|\.)(wechat|weixin)\.qq\.com$/i.test(String(hostname || '')) || /(^|\.)wechat\.com$/i.test(String(hostname || ''));
}

// Server-provided baseurl (from QR login) must stay on official Tencent iLink HTTPS hosts.
function trustedIlinkBase(raw, extraAllowedOrigins = []) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('?') || trimmed.includes('#')) return null;
    let u;
    try { u = new URL(trimmed); } catch (_) { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
    if (!(u.port === '' || u.port === '443')) return null;
    if (isOfficialWeixinHost(u.hostname)) return u.origin;
    const allowed = (extraAllowedOrigins || []).some(entry => {
        try { return new URL(entry).origin === u.origin; } catch (_) { return false; }
    });
    return allowed ? u.origin : null;
}

function withTimeoutSignal(timeoutMs, callerSignal) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    if (!callerSignal) return timeoutSignal;
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeoutSignal, callerSignal]);
    // Fallback for older runtimes
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    callerSignal.addEventListener('abort', onAbort, { once: true });
    timeoutSignal.addEventListener('abort', onAbort, { once: true });
    return ac.signal;
}

function randomUinHeader() {
    return Buffer.from(String(crypto.randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
}

function baseClientHeaders(withToken) {
    const h = {
        'iLink-App-Id': ILINK_APP_ID,
        'iLink-App-ClientVersion': String(ILINK_CLIENT_VERSION),
        'X-WECHAT-UIN': randomUinHeader(),
        'content-type': 'application/json'
    };
    if (withToken) {
        h.authorization = `Bearer ${withToken}`;
        h.AuthorizationType = 'ilink_bot_token';
    }
    return h;
}

async function postJson(url, bodyObj, headers, timeoutMs, callerSignal, fetchFn) {
    const fetchImpl = fetchFn || globalThis.fetch;
    if (typeof fetchImpl !== 'function') throw new ILinkError('当前运行环境不支持 fetch');
    const signal = withTimeoutSignal(timeoutMs, callerSignal);
    let res;
    try {
        res = await fetchImpl(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(bodyObj),
            redirect: 'error',
            signal
        });
    } catch (e) {
        const abortedByCaller = callerSignal && callerSignal.aborted;
        const isTimeout = !abortedByCaller && (e && (e.name === 'TimeoutError' || e.name === 'AbortError' || (e.cause && (e.cause.name === 'TimeoutError' || e.cause.name === 'AbortError'))));
        throw new ILinkError(isTimeout ? 'timeout' : String(e && e.message || e), {
            code: isTimeout ? 'timeout' : 'network',
            timeout: isTimeout,
            abortedByCaller: !!abortedByCaller
        });
    }
    let text;
    try {
        text = await res.text();
    } catch (e) {
        throw new ILinkError('读取响应失败: ' + String(e && e.message || e), { code: 'network' });
    }
    if (text.length > MAX_RESPONSE_CHARS) throw new ILinkError('响应内容过大', { code: 'too_large' });
    if (res.status === 429) throw new ILinkError('请求过于频繁，稍后重试', { code: 'rate_limited', status: 429 });
    if (res.status === 401 || res.status === 403) throw new ILinkError('微信 Token 被拒绝或失效，请重新扫码', { code: 'token_refused', permanent: true, status: res.status });
    if (!res.ok) throw new ILinkError(`微信接口返回 HTTP ${res.status}`, { code: 'http_error', status: res.status });
    if (!text) return {};
    try { return JSON.parse(text); } catch (_) { throw new ILinkError('微信接口返回了非 JSON 内容', { code: 'bad_json' }); }
}

function sleep(ms, signal) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise(resolve => {
        const t = setTimeout(() => { cleanup(); resolve(); }, ms);
        const onAbort = () => { clearTimeout(t); cleanup(); resolve(); };
        const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
        if (signal) {
            if (signal.aborted) { clearTimeout(t); return resolve(); }
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

// Split into chunks that fit WeChat's ~1800 char practical limit without breaking surrogate pairs.
// Prefers splitting at paragraph/newline boundaries.
function chunkText(input, maxChars = TEXT_LIMIT) {
    const chars = Array.from(String(input == null ? '' : input));
    if (!chars.length) return [];
    const out = [];
    let i = 0;
    while (i < chars.length) {
        if (chars.length - i <= maxChars) { out.push(chars.slice(i).join('')); break; }
        let end = i + maxChars;
        const windowStart = i + Math.floor(maxChars * 0.5);
        for (let j = end - 1; j >= windowStart; j--) {
            if (chars[j] === '\n') { end = j; break; }
        }
        const piece = chars.slice(i, end).join('').trim();
        if (piece) out.push(piece);
        // Advance past trailing newline(s)
        i = end;
        while (i < chars.length && chars[i] === '\n') i++;
    }
    return out.filter(Boolean);
}

function createIlinkClient(options = {}) {
    const fetchFn = options.fetchFn || null;
    const extraAllowedOrigins = options.extraAllowedOrigins || [];

    async function loginStart() {
        const data = await postJson(
            `${DEFAULT_BASE}/ilink/bot/get_bot_qrcode?bot_type=${BOT_TYPE}`,
            { local_token_list: [] },
            baseClientHeaders(null),
            15000,
            null,
            fetchFn
        );
        if (!data || data.qrcode === undefined || data.qrcode === null) {
            throw new ILinkError(data && data.errmsg ? String(data.errmsg) : '微信未返回登录二维码', { code: 'qr_failed' });
        }
        const qrContent = typeof data.qrcode_img_content === 'string' && data.qrcode_img_content.trim()
            ? data.qrcode_img_content.trim() : String(data.qrcode);
        return { qrcode: String(data.qrcode), qrContent, baseUrl: DEFAULT_BASE };
    }

    async function loginWait(qrcode, timeoutMs = 35000, signal = null) {
        const url = `${DEFAULT_BASE}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(String(qrcode))}`;
        const fetchImpl = fetchFn || globalThis.fetch;
        const combinedSignal = withTimeoutSignal(timeoutMs, signal);
        let res;
        try {
            res = await fetchImpl(url, { method: 'GET', headers: baseClientHeaders(null), redirect: 'error', signal: combinedSignal });
        } catch (e) {
            if (signal && signal.aborted) return { status: 'cancelled' };
            if (e && (e.name === 'TimeoutError' || e.name === 'AbortError' || (e.cause && e.cause.name === 'TimeoutError'))) {
                return { status: 'waiting' };
            }
            throw new ILinkError('查询扫码状态失败: ' + String(e && e.message || e), { code: 'network' });
        }
        const text = await res.text().catch(() => '');
        if (res.status === 429) return { status: 'waiting' };
        if (!res.ok) throw new ILinkError(`查询扫码状态失败 HTTP ${res.status}`, { code: 'http_error' });
        let body;
        try { body = text ? JSON.parse(text) : {}; } catch (_) { return { status: 'waiting' }; }
        const status = String(body.status || 'wait');
        if (status === 'expired' || status === 'invalid') return { status: 'expired' };
        if (status === 'scaned' || status === 'scaned_but_redirect' || status === 'binded_redirect') return { status: 'scanned' };
        if (status !== 'confirmed') return { status: 'waiting' };

        let baseUrl = DEFAULT_BASE;
        if (body.baseurl !== undefined && body.baseurl !== null && String(body.baseurl).trim()) {
            const accepted = trustedIlinkBase(String(body.baseurl), extraAllowedOrigins);
            if (!accepted) throw new ILinkError('微信返回了不可信的服务器地址，已拒绝连接', { code: 'untrusted_baseurl', permanent: true });
            baseUrl = accepted;
        }
        const token = String(body.bot_token || '');
        if (!token) throw new ILinkError('扫码确认响应缺少 bot_token', { code: 'no_token' });
        return {
            status: 'done',
            token,
            baseUrl,
            botId: String(body.ilink_bot_id || ''),
            ownerUserId: String(body.ilink_user_id || '')
        };
    }

    async function api(baseUrl, token, endpoint, body, opts = {}) {
        const trusted = trustedIlinkBase(baseUrl || DEFAULT_BASE, extraAllowedOrigins);
        if (!trusted) throw new ILinkError('非法的 iLink 接口地址', { code: 'untrusted_baseurl', permanent: true });
        if (!token) throw new ILinkError('缺少 bot_token', { code: 'no_token', permanent: true });
        return postJson(
            `${trusted}/ilink/bot/${endpoint}`,
            { ...body, base_info: { channel_version: 'lightpilot-2.6' } },
            baseClientHeaders(token),
            opts.timeoutMs || 35000,
            opts.signal || null,
            fetchFn
        );
    }

    async function notifyStart(baseUrl, token, opts = {}) {
        const answer = await api(baseUrl, token, 'msg/notifystart', {}, { timeoutMs: 10000, signal: opts.signal });
        const code = answer && (answer.errcode !== undefined ? answer.errcode : answer.ret);
        if (code !== undefined && code !== null && Number(code) !== 0) {
            const num = Number(code);
            if (num === -14) throw new ILinkError('微信会话已过期，请重新扫码绑定', { code: 'session_expired', ret: num, permanent: true });
            throw new ILinkError(`微信开启会话失败（${code}）`, { code: 'notifystart_failed', ret: num });
        }
        return true;
    }

    async function getUpdates(baseUrl, token, cursor, opts = {}) {
        const answer = await api(baseUrl, token, 'getupdates', { get_updates_buf: cursor || '' }, { timeoutMs: 52000, signal: opts.signal });
        const code = answer && (answer.errcode !== undefined ? answer.errcode : answer.ret);
        if (code !== undefined && code !== null && Number(code) !== 0) {
            const num = Number(code);
            if (num === -14) throw new ILinkError('微信会话已过期，请重新扫码绑定', { code: 'session_expired', ret: num, permanent: true });
            if (num === -401 || num === -403) throw new ILinkError('微信凭证已失效，请重新扫码绑定', { code: 'token_refused', ret: num, permanent: true });
            throw new ILinkError(`getupdates 返回错误码 ${code}`, { code: 'getupdates_error', ret: num });
        }
        if (!Array.isArray(answer.msgs) && typeof answer.get_updates_buf !== 'string') {
            throw new ILinkError('getupdates 返回格式无法识别', { code: 'bad_updates' });
        }
        return {
            msgs: Array.isArray(answer.msgs) ? answer.msgs : [],
            cursor: typeof answer.get_updates_buf === 'string' ? answer.get_updates_buf : (cursor || '')
        };
    }

    async function sendText(baseUrl, token, toUserId, contextToken, text, opts = {}) {
        const chunks = chunkText(text, opts.maxChars || TEXT_LIMIT);
        const ids = [];
        for (let idx = 0; idx < chunks.length; idx++) {
            if (opts.signal && opts.signal.aborted) throw new ILinkError('已取消发送', { code: 'cancelled' });
            const clientId = `lp-${crypto.randomBytes(8).toString('hex')}`;
            const answer = await api(baseUrl, token, 'sendmessage', {
                msg: {
                    from_user_id: '',
                    to_user_id: String(toUserId),
                    client_id: clientId,
                    message_type: 2,
                    message_state: 2,
                    item_list: [{ type: 1, text_item: { text: chunks[idx] } }],
                    ...(contextToken ? { context_token: String(contextToken) } : {})
                }
            }, { timeoutMs: 20000, signal: opts.signal });
            const ret = answer && (answer.ret !== undefined ? answer.ret : answer.errcode);
            if (ret !== undefined && ret !== null && Number(ret) !== 0) {
                throw new ILinkError(`微信拒绝发送消息：${(answer.errmsg) || ret}`, { code: 'send_refused', ret: Number(ret), permanent: true });
            }
            ids.push(clientId);
            if (idx < chunks.length - 1) await (opts.sleepFn || sleep)(opts.chunkGapMs !== undefined ? opts.chunkGapMs : 220, opts.signal);
        }
        return { ok: true, count: chunks.length, ids };
    }

    return { loginStart, loginWait, api, notifyStart, getUpdates, sendText, baseUrlDefault: DEFAULT_BASE };
}

module.exports = { createIlinkClient, chunkText, trustedIlinkBase, ILinkError, DEFAULT_BASE };
