'use strict';

// WeChat official iLink Bot protocol client (ilinkai.weixin.qq.com).
// Protocol aligned with the official iLink Bot API (as implemented in MIT dsh-im):
//   - QR login: POST ilink/bot/get_bot_qrcode?bot_type=3, GET get_qrcode_status
//   - Open session: POST msg/notifystart (required before getupdates)
//   - Poll: POST getupdates with get_updates_buf cursor
//   - Send text: POST sendmessage with context_token (~1800 char chunks)
// Pure Node fetch, zero external dependencies, strict Tencent HTTPS origin allowlist.

const crypto = require('node:crypto');
const path = require('node:path');

const DEFAULT_BASE = 'https://ilinkai.weixin.qq.com';
const CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c';
const BOT_TYPE = '3';
const ILINK_APP_ID = 'bot';
const ILINK_CLIENT_VERSION = (2 << 16) | (4 << 8) | 6; // 2.4.6
const TEXT_LIMIT = 1800;
const MAX_RESPONSE_CHARS = 4 * 1024 * 1024;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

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

// Inbound media references (media.full_url) may only point at Tencent CDN HTTPS hosts.
function trustedCdnUrl(raw, extraAllowedOrigins = []) {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    let u;
    try { u = new URL(raw.trim()); } catch (_) { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.hash) return null;
    if (u.port && u.port !== '443') return null;
    if (/(^|\.)cdn\.weixin\.qq\.com$/i.test(u.hostname) || /(^|\.)cdn\.wechat\.qq\.com$/i.test(u.hostname)) return u.href;
    const allowed = (extraAllowedOrigins || []).some(entry => {
        try { return new URL(entry).origin === u.origin; } catch (_) { return false; }
    });
    return allowed ? u.href : null;
}

function imageMimeFromMagic(buf) {
    if (!buf || buf.length < 12) return '';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
    return '';
}

function aesEcbPaddedSize(plainSize) {
    const n = Math.max(0, Math.floor(Number(plainSize) || 0));
    return Math.ceil((n + 1) / 16) * 16;
}

function encryptAesEcb(plainBuffer, keyBuffer) {
    const cipher = crypto.createCipheriv('aes-128-ecb', keyBuffer, null);
    cipher.setAutoPadding(true);
    return Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
}

function headerValue(headers, name) {
    if (!headers) return '';
    if (typeof headers.get === 'function') return headers.get(name) || headers.get(String(name).toLowerCase()) || '';
    return headers[name] || headers[String(name).toLowerCase()] || '';
}

// Align with Tencent openclaw-weixin send-media.ts: images and MP4 videos use
// dedicated bubble types, everything else (including audio) goes as a file card.
function mediaKindForFile(fileName) {
    const ext = path.extname(String(fileName || '')).toLowerCase();
    if (['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext)) return 'image';
    if (ext === '.mp4') return 'video';
    return 'file';
}

function buildMediaItemForKind(kind, upload) {
    const media = {
        encrypt_query_param: String(upload.encryptQueryParam || ''),
        aes_key: String(upload.aesKeyBase64 || ''),
        encrypt_type: 1
    };
    if (kind === 'image') {
        return { type: 2, image_item: { media, mid_size: Number(upload.cipherSize) || 0 } };
    }
    if (kind === 'video') {
        return { type: 5, video_item: { media, video_size: Number(upload.cipherSize) || 0 } };
    }
    return {
        type: 4,
        file_item: {
            media,
            file_name: cleanMediaFileName(upload.fileName || 'file.bin'),
            len: String(Math.max(0, Number(upload.plainSize) || 0))
        }
    };
}

// Protocol accepts three AES key encodings: bare 32-char hex, base64(16 raw bytes),
// and base64(32-char hex string). Image items may also carry top-level `aeskey` (hex).
function decodeAesKey(raw) {
    if (!raw) return null;
    if (Buffer.isBuffer(raw)) {
        if (raw.length === 16) return raw;
        if (raw.length === 32 && /^[0-9a-fA-F]{32}$/.test(raw.toString('utf8'))) return Buffer.from(raw.toString('utf8'), 'hex');
        return null;
    }
    const s = String(raw).trim();
    if (!s) return null;
    if (/^[0-9a-fA-F]{32}$/.test(s)) return Buffer.from(s, 'hex');
    try {
        const buf = Buffer.from(s, 'base64');
        if (buf.length === 16) return buf;
        if (buf.length === 32 && /^[0-9a-fA-F]{32}$/.test(buf.toString('utf8'))) return Buffer.from(buf.toString('utf8'), 'hex');
    } catch (_) {}
    return null;
}

function decryptMediaBuffer(ciphertext, aesKey, opts = {}) {
    const key = Buffer.isBuffer(aesKey) ? aesKey : decodeAesKey(aesKey);
    const isImage = opts.kind === 'image';
    if (isImage && imageMimeFromMagic(ciphertext)) return ciphertext; // plaintext image fast path
    if (!key || key.length !== 16) {
        if (isImage && imageMimeFromMagic(ciphertext)) return ciphertext;
        throw new ILinkError('媒体消息缺少有效的解密密钥', { code: 'media_key_missing' });
    }
    try {
        const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
        decipher.setAutoPadding(true);
        const out = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        if (!out.length && ciphertext.length) throw new Error('empty');
        return out;
    } catch (_) {
        throw new ILinkError('媒体解密失败（密文或密钥无效）', { code: 'media_decrypt_failed' });
    }
}

function extractMediaRef(item) {
    if (!item || typeof item !== 'object') return null;
    const type = Number(item.type);
    const map = {
        2: { kind: 'image', body: item.image_item || {} },
        3: { kind: 'voice', body: item.voice_item || {} },
        4: { kind: 'file', body: item.file_item || {} },
        5: { kind: 'video', body: item.video_item || {} }
    };
    const entry = map[type];
    if (!entry) return null;
    const body = entry.body || {};
    const media = (body.media && typeof body.media === 'object') ? body.media : body;
    const aeskey = body.aeskey || body.aes_key_hex || '';
    const aesKey = media.aes_key || body.aes_key || '';
    const rawName = body.file_name || body.name || '';
    const fallbackName = { image: 'image.jpg', voice: 'voice.silk', file: 'attachment.bin', video: 'video.mp4' }[entry.kind];
    const size = Number(body.len || body.size || body.filesize || body.video_size || body.mid_size || 0);
    return {
        type,
        kind: entry.kind,
        encryptQueryParam: String(media.encrypt_query_param || body.encrypt_query_param || ''),
        fullUrl: String(media.full_url || body.full_url || body.url || ''),
        aeskey: typeof aeskey === 'string' ? aeskey : '',
        aesKey: typeof aesKey === 'string' ? aesKey : '',
        fileName: cleanMediaFileName(rawName || fallbackName),
        declaredSize: Number.isFinite(size) && size > 0 ? size : 0,
        mimeType: String(body.mime_type || body.mimetype || ''),
        voiceText: type === 3 && body.text !== undefined && body.text !== null ? String(body.text) : ''
    };
}

function cleanMediaFileName(name) {
    const base = path.basename(String(name || '').replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return (base || 'attachment.bin').slice(0, 120);
}

async function readBufferBounded(res, maxBytes) {
    const headers = res && res.headers;
    const lenHeader = headers && typeof headers.get === 'function' ? headers.get('content-length') : null;
    if (lenHeader && Number(lenHeader) > maxBytes) {
        throw new ILinkError('媒体文件超过大小上限', { code: 'media_too_large' });
    }
    if (res && typeof res.arrayBuffer === 'function') {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > maxBytes) throw new ILinkError('媒体文件超过大小上限', { code: 'media_too_large' });
        return buf;
    }
    if (res && res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > maxBytes) {
                try { await reader.cancel(); } catch (_) {}
                throw new ILinkError('媒体文件超过大小上限', { code: 'media_too_large' });
            }
            chunks.push(Buffer.from(value));
        }
        return Buffer.concat(chunks, total);
    }
    const text = res && typeof res.text === 'function' ? await res.text() : '';
    const buf = Buffer.from(String(text || ''), 'utf8');
    if (buf.length > maxBytes) throw new ILinkError('媒体文件超过大小上限', { code: 'media_too_large' });
    return buf;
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

    // Download and AES-128-ECB decrypt one inbound media item. Never sends bot_token
    // to the CDN and never follows redirects.
    async function downloadMedia(itemOrRef, opts = {}) {
        const ref = itemOrRef && itemOrRef.kind && (itemOrRef.encryptQueryParam !== undefined || itemOrRef.fullUrl !== undefined)
            ? itemOrRef : extractMediaRef(itemOrRef);
        if (!ref) throw new ILinkError('无法识别的媒体消息类型', { code: 'media_type_unsupported' });
        if (ref.kind === 'voice' && ref.voiceText && !opts.downloadTranscribedVoice) {
            return { ok: true, skipped: true, reason: 'transcript_available', kind: ref.kind, ref };
        }
        const maxBytes = Number(opts.maxBytes) > 0 ? Math.min(MAX_MEDIA_BYTES, Math.floor(Number(opts.maxBytes))) : MAX_MEDIA_BYTES;
        const candidateUrl = ref.fullUrl ? trustedCdnUrl(ref.fullUrl, extraAllowedOrigins) : null;
        const downloadUrl = candidateUrl
            || (ref.encryptQueryParam ? `${CDN_BASE}/download?encrypted_query_param=${encodeURIComponent(ref.encryptQueryParam)}` : '');
        if (!downloadUrl || !trustedCdnUrl(downloadUrl, extraAllowedOrigins)) {
            throw new ILinkError('媒体下载地址不在可信的微信 CDN 范围内', { code: 'untrusted_cdn_url', permanent: true });
        }
        if (ref.declaredSize && ref.declaredSize > maxBytes) {
            throw new ILinkError('媒体文件超过大小上限（20MB）', { code: 'media_too_large' });
        }
        const fetchImpl = fetchFn || globalThis.fetch;
        if (typeof fetchImpl !== 'function') throw new ILinkError('当前运行环境不支持 fetch');
        const signal = withTimeoutSignal(opts.timeoutMs || 30000, opts.signal || null);
        let res;
        try {
            res = await fetchImpl(downloadUrl, { method: 'GET', redirect: 'error', signal, headers: { Accept: '*/*' } });
        } catch (e) {
            throw new ILinkError('下载微信媒体失败: ' + String(e && e.message || e), { code: 'media_download_failed' });
        }
        if (!res || !res.ok) {
            throw new ILinkError(`下载微信媒体失败（HTTP ${res && res.status || 0}）`, { code: 'cdn_http_error', status: res && res.status });
        }
        const ciphertext = await readBufferBounded(res, maxBytes);
        const key = ref.aeskey || ref.aesKey;
        const plain = decryptMediaBuffer(ciphertext, key, { kind: ref.kind });
        if (plain.length > maxBytes) throw new ILinkError('媒体解密后超过大小上限', { code: 'media_too_large' });
        const magicMime = ref.kind === 'image' ? imageMimeFromMagic(plain) : '';
        const mimeType = magicMime || ref.mimeType || (ref.kind === 'image' ? 'image/jpeg' : (ref.kind === 'video' ? 'video/mp4' : 'application/octet-stream'));
        return {
            ok: true,
            kind: ref.kind,
            buffer: plain,
            size: plain.length,
            mimeType,
            fileName: cleanMediaFileName(ref.fileName || (ref.kind === 'image' ? 'image.jpg' : 'attachment.bin')),
            ref
        };
    }

    // Upload plaintext bytes to Tencent C2C CDN via official getuploadurl flow and
    // build a send-ready media item. Never attaches bot_token to CDN requests.
    async function uploadMedia(baseUrl, token, toUserId, plainBuffer, opts = {}) {
        const buf = Buffer.isBuffer(plainBuffer) ? plainBuffer : Buffer.from(plainBuffer || '');
        const maxBytes = Number(opts.maxBytes) > 0 ? Math.min(100 * 1024 * 1024, Math.floor(Number(opts.maxBytes))) : MAX_MEDIA_BYTES;
        if (!buf.length) throw new ILinkError('不能发送空文件', { code: 'media_empty' });
        if (buf.length > maxBytes) throw new ILinkError(`文件超过大小上限（${Math.round(maxBytes / 1024 / 1024)}MB）`, { code: 'media_too_large' });
        const fileName = cleanMediaFileName(opts.fileName || 'file.bin');
        const kind = opts.kind || mediaKindForFile(fileName);
        const mediaType = { image: 1, video: 2, file: 3 }[kind] || 3;
        const rawsize = buf.length;
        const aesKeyRaw = crypto.randomBytes(16);
        const aesKeyHex = aesKeyRaw.toString('hex');
        const filekey = crypto.randomBytes(16).toString('hex');
        const cipherBuf = encryptAesEcb(buf, aesKeyRaw);
        const rawfilemd5 = crypto.createHash('md5').update(buf).digest('hex');

        const uploadInfo = await api(baseUrl, token, 'getuploadurl', {
            filekey,
            media_type: mediaType,
            to_user_id: String(toUserId),
            rawsize,
            rawfilemd5,
            filesize: cipherBuf.length,
            no_need_thumb: true,
            aeskey: aesKeyHex
        }, { timeoutMs: opts.uploadUrlTimeoutMs || 20000, signal: opts.signal || null });

        const uploadFullUrl = uploadInfo && uploadInfo.upload_full_url ? String(uploadInfo.upload_full_url) : '';
        const uploadParam = uploadInfo && uploadInfo.upload_param ? String(uploadInfo.upload_param) : '';
        let uploadUrl = '';
        if (uploadFullUrl) {
            uploadUrl = trustedCdnUrl(uploadFullUrl, extraAllowedOrigins) || '';
            if (!uploadUrl) throw new ILinkError('微信返回了不可信的上传地址，已拒绝上传', { code: 'untrusted_cdn_url', permanent: true });
        } else if (uploadParam) {
            uploadUrl = `${CDN_BASE}/upload?encrypted_query_param=${encodeURIComponent(uploadParam)}&filekey=${encodeURIComponent(filekey)}`;
        }
        if (!uploadUrl || !trustedCdnUrl(uploadUrl, extraAllowedOrigins)) {
            const retCode = uploadInfo && (uploadInfo.ret !== undefined ? uploadInfo.ret : uploadInfo.errcode);
            const hint = retCode && Number(retCode) !== 0 ? `（错误码 ${retCode}）` : '';
            throw new ILinkError(`微信未返回可用的媒体上传参数${hint}`, { code: 'upload_url_missing', ret: retCode });
        }

        const fetchImpl = fetchFn || globalThis.fetch;
        if (typeof fetchImpl !== 'function') throw new ILinkError('当前运行环境不支持 fetch');
        const maxAttempts = Math.max(1, Math.min(3, Math.floor(Number(opts.maxAttempts) || 3)));
        const retryGapMs = opts.retryGapMs !== undefined ? Number(opts.retryGapMs) : 800;
        let encryptQueryParam = '';
        let lastError = null;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (opts.signal && opts.signal.aborted) throw new ILinkError('已取消上传', { code: 'cancelled' });
            try {
                const signal = withTimeoutSignal(opts.timeoutMs || 60000, opts.signal || null);
                const res = await fetchImpl(uploadUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: new Uint8Array(cipherBuf.buffer, cipherBuf.byteOffset, cipherBuf.length),
                    redirect: 'error',
                    signal
                });
                const param = res && res.status === 200 ? String(headerValue(res.headers, 'x-encrypted-param') || '').trim() : '';
                if (param) {
                    encryptQueryParam = param;
                    break;
                }
                const status = res ? res.status : 0;
                const errHeader = res ? String(headerValue(res.headers, 'x-error-message') || '').slice(0, 120) : '';
                lastError = new ILinkError(`CDN 上传失败（HTTP ${status}${errHeader ? '：' + errHeader : ''}）`, {
                    code: status >= 400 && status < 500 ? 'cdn_upload_rejected' : 'cdn_upload_failed',
                    status
                });
                if (status >= 400 && status < 500) throw lastError;
            } catch (e) {
                if (e && e.code === 'cdn_upload_rejected') throw e;
                lastError = e instanceof ILinkError ? e : new ILinkError('CDN 上传网络异常：' + String(e && e.message || e), { code: 'cdn_upload_failed' });
            }
            if (attempt < maxAttempts) await (opts.sleepFn || sleep)(retryGapMs, opts.signal || null);
        }
        if (!encryptQueryParam) throw lastError || new ILinkError('CDN 上传未返回下载参数', { code: 'cdn_upload_no_param' });

        const aesKeyBase64 = Buffer.from(aesKeyHex, 'utf8').toString('base64');
        return { encryptQueryParam, aesKeyBase64, kind, mediaType, plainSize: rawsize, cipherSize: cipherBuf.length, fileName };
    }

    // Send an already-built media item (image/video/file) via sendmessage.
    async function sendMedia(baseUrl, token, toUserId, contextToken, item, opts = {}) {
        if (!item || typeof item !== 'object') throw new ILinkError('媒体消息 item 不能为空', { code: 'invalid_media_item' });
        const clientId = `lp-${crypto.randomBytes(8).toString('hex')}`;
        const answer = await api(baseUrl, token, 'sendmessage', {
            msg: {
                from_user_id: '',
                to_user_id: String(toUserId),
                client_id: clientId,
                message_type: 2,
                message_state: 2,
                item_list: [item],
                ...(contextToken ? { context_token: String(contextToken) } : {})
            }
        }, { timeoutMs: opts.timeoutMs || 20000, signal: opts.signal || null });
        const ret = answer && (answer.ret !== undefined ? answer.ret : answer.errcode);
        if (ret !== undefined && ret !== null && Number(ret) !== 0) {
            throw new ILinkError(`微信拒绝发送媒体：${answer.errmsg || ret}`, {
                code: 'send_refused', ret: Number(ret), permanent: Number(ret) !== -12
            });
        }
        return { ok: true, id: clientId };
    }

    async function sendFile(baseUrl, token, toUserId, contextToken, plainBuffer, fileName, opts = {}) {
        const uploaded = await uploadMedia(baseUrl, token, toUserId, plainBuffer, { ...opts, fileName });
        const item = buildMediaItemForKind(uploaded.kind, uploaded);
        const sent = await sendMedia(baseUrl, token, toUserId, contextToken, item, opts);
        return { ok: true, kind: uploaded.kind, fileName: uploaded.fileName, size: uploaded.plainSize, id: sent.id };
    }

    return {
        loginStart, loginWait, api, notifyStart, getUpdates,
        sendText, sendMedia, uploadMedia, sendFile, downloadMedia,
        baseUrlDefault: DEFAULT_BASE, cdnBaseDefault: CDN_BASE
    };
}

module.exports = {
    createIlinkClient, chunkText, trustedIlinkBase, trustedCdnUrl,
    decodeAesKey, decryptMediaBuffer, extractMediaRef, imageMimeFromMagic,
    aesEcbPaddedSize, mediaKindForFile, buildMediaItemForKind,
    ILinkError, DEFAULT_BASE, CDN_BASE, MAX_MEDIA_BYTES
};
