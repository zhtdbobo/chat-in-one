// fetch_url: read-only web fetch with SSRF protection. Connections are made
// through node:http/https with a custom DNS lookup that validates every
// resolved address and pins the connection to the validated address (no DNS
// rebinding between check and connect). Redirects are followed manually with
// per-hop validation; response bodies are read in a streaming, bounded way.
const dns = require('node:dns');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');

const USER_AGENT = 'chat-in-one-agent/1.0';
const ACCEPT_HEADER = 'text/html,application/xhtml+xml,application/json,application/xml,text/plain;q=0.9,*/*;q=0.5';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DEFAULT_MAX_CHARS = 20000;
const MAX_MAX_CHARS = 200000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_IPV4_RANGES = [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
    ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
].map(([base, prefix]) => ({ base: ipv4ToInt(base), mask: prefix === 0 ? 0 : ((0xFFFFFFFF << (32 - prefix)) >>> 0) }));

function ipv4ToInt(ip) {
    const parts = String(ip || '').split('.');
    if (parts.length !== 4) return null;
    let value = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (n > 255) return null;
        value = (value * 256 + n) >>> 0;
    }
    return value;
}

function isBlockedIPv4(ip) {
    const value = ipv4ToInt(ip);
    if (value == null) return true;
    return BLOCKED_IPV4_RANGES.some(range => ((value & range.mask) >>> 0) === ((range.base & range.mask) >>> 0));
}

// Returns 16 bytes or null. Handles :: compression, zone ids and embedded IPv4.
function parseIPv6(input) {
    let s = String(input || '').toLowerCase();
    if (!s) return null;
    const zone = s.indexOf('%');
    if (zone >= 0) s = s.slice(0, zone);
    const lastColon = s.lastIndexOf(':');
    if (lastColon >= 0 && s.slice(lastColon + 1).includes('.')) {
        const v4 = ipv4ToInt(s.slice(lastColon + 1));
        if (v4 == null) return null;
        s = s.slice(0, lastColon + 1) + ((v4 >>> 16) & 0xffff).toString(16) + ':' + (v4 & 0xffff).toString(16);
    }
    const halves = s.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    if (halves.length === 1 && head.length !== 8) return null;
    if (head.length + tail.length > 8) return null;
    if (halves.length === 2 && head.length + tail.length === 8) return null;
    const groups = [...head, ...new Array(8 - head.length - tail.length).fill('0'), ...tail];
    if (groups.length !== 8) return null;
    const bytes = [];
    for (const group of groups) {
        if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
        const value = parseInt(group, 16);
        bytes.push((value >>> 8) & 255, value & 255);
    }
    return bytes;
}

function isBlockedIPv6(ip) {
    const bytes = parseIPv6(ip);
    if (!bytes) return true;
    const zeroRange = (from, to) => {
        for (let i = from; i < to; i++) if (bytes[i] !== 0) return false;
        return true;
    };
    // :: (unspecified) and ::1 (loopback)
    if (zeroRange(0, 15) && (bytes[15] === 0 || bytes[15] === 1)) return true;
    // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96)
    if (zeroRange(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
        return isBlockedIPv4(bytes.slice(12).join('.'));
    }
    if (zeroRange(0, 12)) return isBlockedIPv4(bytes.slice(12).join('.'));
    // NAT64 64:ff9b::/96
    if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zeroRange(4, 12)) {
        return isBlockedIPv4(bytes.slice(12).join('.'));
    }
    // Unique local fc00::/7
    if ((bytes[0] & 0xfe) === 0xfc) return true;
    // Link-local fe80::/10 and site-local fec0::/10
    if (bytes[0] === 0xfe && (bytes[1] & 0xc0) !== 0) return true;
    // Multicast ff00::/8
    if (bytes[0] === 0xff) return true;
    // Documentation 2001:db8::/32
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return true;
    // Teredo 2001::/32
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true;
    // 6to4 2002::/16: inspect the embedded IPv4 address
    if (bytes[0] === 0x20 && bytes[1] === 0x02) return isBlockedIPv4(bytes.slice(2, 6).join('.'));
    // Discard-only 100::/64
    if (bytes[0] === 0x01 && bytes[1] === 0x00 && zeroRange(2, 8)) return true;
    // Benchmarking 2001:2::/48
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x02) return true;
    return false;
}

function stripBrackets(hostname) {
    return String(hostname || '').trim().replace(/^\[/, '').replace(/\]$/, '');
}

function isBlockedAddress(address) {
    const host = stripBrackets(address);
    const version = net.isIP(host);
    if (version === 4) return isBlockedIPv4(host);
    if (version === 6) return isBlockedIPv6(host);
    return true;
}

function taggedError(code, message, tag) {
    const error = new Error(message);
    error.code = tag || code;
    error.safeMessage = message;
    return error;
}

// DNS lookup used by node:http/https. It resolves once, validates every address
// and returns the validated address that the socket will actually connect to.
function createPinnedLookup(allowPrivate) {
    return function pinnedLookup(hostname, options, callback) {
        let opts = options;
        let cb = callback;
        if (typeof options === 'function') { cb = options; opts = {}; }
        opts = opts || {};
        const host = stripBrackets(hostname);
        const finishError = (code, message) => {
            const error = new Error(message);
            error.code = code;
            error.safeMessage = message;
            cb(error);
        };
        if (net.isIP(host)) {
            if (!allowPrivate && isBlockedAddress(host)) {
                return finishError('E_BLOCKED_ADDRESS', '目标地址属于私网、回环或保留网段，已拒绝抓取：' + host);
            }
            const family = net.isIP(host);
            return opts.all ? cb(null, [{ address: host, family }]) : cb(null, host, family);
        }
        dns.lookup(host, { all: true, verbatim: true }, (error, addresses) => {
            if (error || !Array.isArray(addresses) || !addresses.length) {
                return finishError('E_DNS_LOOKUP', '无法解析主机名：' + host);
            }
            if (!allowPrivate) {
                for (const entry of addresses) {
                    if (isBlockedAddress(entry.address)) {
                        return finishError('E_BLOCKED_ADDRESS', '目标主机解析到私网、回环或保留地址（' + entry.address + '），已拒绝抓取：' + host);
                    }
                }
            }
            if (opts.all) return cb(null, addresses.map(entry => ({ address: entry.address, family: entry.family })));
            const chosen = addresses[0];
            return cb(null, chosen.address, chosen.family);
        });
    };
}

// Kept for callers/tests that only need a one-shot validation of a hostname.
async function assertHostAllowed(hostname, { allowPrivate = false } = {}) {
    const host = stripBrackets(hostname).toLowerCase();
    if (!host) return { ok: false, error: { code: 'invalid_url', message: 'URL 缺少主机名' } };
    if (net.isIP(host)) {
        if (!allowPrivate && isBlockedAddress(host)) {
            return { ok: false, error: { code: 'blocked_address', message: '目标地址属于私网、回环或保留网段，已拒绝抓取：' + host } };
        }
        return { ok: true, addresses: [host] };
    }
    let addresses;
    try {
        addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
    } catch (error) {
        return { ok: false, error: { code: 'dns_error', message: '无法解析主机名：' + host } };
    }
    if (!Array.isArray(addresses) || !addresses.length) {
        return { ok: false, error: { code: 'dns_error', message: '无法解析主机名：' + host } };
    }
    if (!allowPrivate) {
        for (const entry of addresses) {
            if (isBlockedAddress(entry.address)) {
                return { ok: false, error: { code: 'blocked_address', message: '目标主机解析到私网、回环或保留地址（' + entry.address + '），已拒绝抓取：' + host } };
            }
        }
    }
    return { ok: true, addresses: addresses.map(entry => entry.address) };
}

function validateFetchUrl(rawUrl) {
    let url;
    try { url = new URL(String(rawUrl || '').trim()); }
    catch (_) { return { ok: false, error: { code: 'invalid_url', message: '无效的 URL' } }; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { ok: false, error: { code: 'unsupported_protocol', message: '仅支持抓取 http/https 网页' } };
    }
    if (url.username || url.password) {
        return { ok: false, error: { code: 'invalid_url', message: 'URL 不允许包含用户名或密码' } };
    }
    if (!url.hostname) return { ok: false, error: { code: 'invalid_url', message: 'URL 缺少主机名' } };
    return { ok: true, url };
}

function precheckLiteralHost(url, allowPrivate) {
    const host = stripBrackets(url.hostname);
    if (net.isIP(host) && !allowPrivate && isBlockedAddress(host)) {
        return { ok: false, error: { code: 'blocked_address', message: '目标地址属于私网、回环或保留网段，已拒绝抓取：' + host } };
    }
    return { ok: true };
}

function decodeEntities(text) {
    const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'",
        mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™', laquo: '«', raquo: '»' };
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity) => {
        const lower = entity.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(named, lower)) return named[lower];
        if (lower.startsWith('#x')) {
            const code = parseInt(lower.slice(2), 16);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
        }
        if (lower.startsWith('#')) {
            const code = parseInt(lower.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
        }
        return match;
    });
}

function htmlToText(html) {
    let text = String(html ?? '');
    text = text.replace(/<!--[\s\S]*?-->/g, ' ');
    text = text.replace(/<(script|style|noscript|template|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
    text = text.replace(/<(br|hr)\s*\/?>/gi, '\n');
    text = text.replace(/<\/(p|div|section|article|header|footer|li|tr|table|h[1-6]|pre|blockquote|ul|ol|dl|dt|dd|form|fieldset|title)\s*>/gi, '\n');
    text = text.replace(/<(p|div|section|article|li|tr|h[1-6]|pre|blockquote|ul|ol|dl|dt|dd|form|fieldset|table)\b[^>]*>/gi, '\n');
    text = text.replace(/<[^>]+>/g, ' ');
    text = decodeEntities(text);
    text = text.replace(/\r\n?/g, '\n');
    const lines = text.split('\n').map(line => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim());
    const compact = [];
    for (const line of lines) {
        if (!line) {
            if (compact.length && compact[compact.length - 1] !== '') compact.push('');
        } else compact.push(line);
    }
    while (compact.length && compact[compact.length - 1] === '') compact.pop();
    return compact.join('\n');
}

function textualKind(contentType) {
    const type = String(contentType || '').split(';')[0].trim().toLowerCase();
    if (!type) return { allowed: true, kind: 'text' };
    if (type.startsWith('text/')) {
        if (type === 'text/html' || type === 'application/xhtml+xml') return { allowed: true, kind: 'html' };
        return { allowed: true, kind: 'text' };
    }
    if (type === 'application/json' || type.endsWith('+json')) return { allowed: true, kind: 'json' };
    if (type === 'application/xml' || type.endsWith('+xml')) return { allowed: true, kind: 'xml' };
    return { allowed: false };
}

function charsetFromContentType(contentType) {
    const match = /charset\s*=\s*"?([^";\s]+)/i.exec(String(contentType || ''));
    return match ? match[1].trim().toLowerCase() : '';
}

function decodeBuffer(buffer, charset) {
    if (charset) {
        try { return new TextDecoder(charset).decode(buffer); } catch (_) { /* fall back to utf-8 */ }
    }
    return new TextDecoder('utf-8').decode(buffer);
}

function abortError() {
    const error = new Error('已停止生成');
    error.name = 'AbortError';
    return error;
}

// Performs one HTTP(S) request with the pinned lookup. Resolves with
// { status, statusMessage, headers, body, bodyTruncated, redirect }.
function requestUrl(url, { signal, allowPrivate }) {
    return new Promise((resolve, reject) => {
        const isHttps = url.protocol === 'https:';
        const hostname = stripBrackets(url.hostname);
        const options = {
            protocol: url.protocol,
            hostname,
            port: url.port || (isHttps ? 443 : 80),
            path: (url.pathname || '/') + (url.search || ''),
            method: 'GET',
            headers: {
                'User-Agent': USER_AGENT,
                'Accept': ACCEPT_HEADER,
                'Accept-Encoding': 'identity',
                'Host': url.host,
                'Connection': 'close'
            },
            lookup: createPinnedLookup(allowPrivate)
        };
        if (isHttps && !net.isIP(hostname)) options.servername = hostname;
        let settled = false;
        const settle = (fn, value) => { if (settled) return; settled = true; fn(value); };
        const cleanup = () => { try { signal?.removeEventListener('abort', onAbort); } catch (_) {} };
        let request;
        const onAbort = () => { try { request?.destroy(abortError()); } catch (_) {} };
        try {
            request = (isHttps ? https : http).request(options);
        } catch (error) {
            return reject(error);
        }
        if (signal) {
            if (signal.aborted) { request.destroy(abortError()); return reject(abortError()); }
            signal.addEventListener('abort', onAbort, { once: true });
        }
        request.on('error', error => { cleanup(); settle(reject, error); });
        request.on('response', response => {
            const status = response.statusCode || 0;
            const headers = response.headers || {};
            if (REDIRECT_STATUSES.has(status)) {
                const location = Array.isArray(headers.location) ? headers.location[0] : headers.location;
                response.resume();
                cleanup();
                return settle(resolve, { status, headers, body: Buffer.alloc(0), bodyTruncated: false, redirect: location || null });
            }
            if (status < 200 || status >= 300) {
                response.resume();
                cleanup();
                return settle(resolve, { status, headers, body: Buffer.alloc(0), bodyTruncated: false });
            }
            const chunks = [];
            let total = 0;
            let bodyTruncated = false;
            response.on('data', chunk => {
                const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                if (total + buffer.length > MAX_BODY_BYTES) {
                    const remaining = MAX_BODY_BYTES - total;
                    if (remaining > 0) chunks.push(buffer.subarray(0, remaining));
                    total = MAX_BODY_BYTES;
                    bodyTruncated = true;
                    try { response.destroy(); } catch (_) {}
                    cleanup();
                    settle(resolve, { status, statusMessage: response.statusMessage || '', headers, body: Buffer.concat(chunks, total), bodyTruncated: true });
                    return;
                }
                chunks.push(buffer);
                total += buffer.length;
            });
            response.on('end', () => {
                cleanup();
                settle(resolve, { status, statusMessage: response.statusMessage || '', headers, body: Buffer.concat(chunks, total), bodyTruncated });
            });
            response.on('error', error => { cleanup(); settle(reject, error); });
        });
        request.end();
    });
}

async function executeFetch(args, ctx = {}) {
    const settings = ctx.settings || {};
    const timeoutMs = Number(settings.fetchTimeoutMs) > 0 ? Number(settings.fetchTimeoutMs) : 20000;
    const allowPrivate = settings.allowPrivateNetworkFetch === true;
    const maxChars = Math.min(MAX_MAX_CHARS, Math.max(1, Math.floor(Number(args.max_chars) || DEFAULT_MAX_CHARS)));
    const initial = validateFetchUrl(args.url);
    if (!initial.ok) return { ok: false, error: initial.error };
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        const error = new Error('抓取超时');
        error.name = 'TimeoutError';
        controller.abort(error);
    }, timeoutMs);
    const onAbort = () => controller.abort(ctx.signal?.reason || abortError());
    if (ctx.signal) {
        if (ctx.signal.aborted) { clearTimeout(timer); throw abortError(); }
        ctx.signal.addEventListener('abort', onAbort, { once: true });
    }
    let currentUrl = initial.url;
    let redirects = 0;
    try {
        while (true) {
            if (ctx.signal?.aborted) throw abortError();
            const literal = precheckLiteralHost(currentUrl, allowPrivate);
            if (!literal.ok) return { ok: false, error: literal.error };
            const response = await requestUrl(currentUrl, { signal: controller.signal, allowPrivate });
            if (REDIRECT_STATUSES.has(response.status)) {
                const location = response.redirect;
                if (!location) return { ok: false, error: { code: 'http_error', message: 'HTTP ' + response.status + ' 重定向缺少 Location', httpStatus: response.status } };
                if (redirects >= MAX_REDIRECTS) return { ok: false, error: { code: 'too_many_redirects', message: '重定向次数超过上限（' + MAX_REDIRECTS + ' 次）' } };
                let nextUrl;
                try { nextUrl = new URL(location, currentUrl); }
                catch (_) { return { ok: false, error: { code: 'invalid_url', message: '重定向地址无效' } }; }
                const validated = validateFetchUrl(nextUrl.toString());
                if (!validated.ok) return { ok: false, error: validated.error };
                redirects++;
                currentUrl = validated.url;
                continue;
            }
            const contentType = response.headers?.['content-type'] || '';
            const kind = textualKind(contentType);
            if (response.status < 200 || response.status >= 300) {
                return {
                    ok: false,
                    ...(response.status ? { httpStatus: response.status } : {}),
                    error: { code: 'http_error', message: '抓取失败：HTTP ' + response.status + ' ' + (response.statusMessage || '') + '（' + currentUrl.toString() + '）' }
                };
            }
            if (!kind.allowed) {
                return { ok: false, error: { code: 'unsupported_content_type', message: '响应类型不是文本内容，已拒绝：' + (contentType || 'unknown') } };
            }
            const bodyTruncated = !!response.bodyTruncated;
            let decoded = decodeBuffer(response.body, charsetFromContentType(contentType));
            if (kind.kind === 'html') decoded = htmlToText(decoded);
            const fullLength = decoded.length;
            let text = decoded;
            let truncated = bodyTruncated;
            if (text.length > maxChars) {
                text = text.slice(0, maxChars) + '\n…（内容已截断：完整内容 ' + fullLength + ' 字符）';
                truncated = true;
            }
            return {
                ok: true,
                status: response.status,
                contentType: contentType || 'text/plain',
                finalUrl: currentUrl.toString(),
                text,
                truncated,
                ...(bodyTruncated ? { bodyTruncated: true } : {}),
                ...(redirects ? { redirects } : {}),
                totalChars: fullLength
            };
        }
    } catch (error) {
        const code = error?.code || '';
        if (code === 'E_BLOCKED_ADDRESS') {
            return { ok: false, error: { code: 'blocked_address', message: error.safeMessage || '目标地址属于私网、回环或保留网段，已拒绝抓取' } };
        }
        if (code === 'E_DNS_LOOKUP') {
            return { ok: false, error: { code: 'dns_error', message: error.safeMessage || '无法解析主机名' } };
        }
        if (ctx.signal?.aborted) throw abortError();
        if (timedOut) return { ok: false, status: 'timeout', error: { code: 'timeout', message: '抓取超时（' + timeoutMs + 'ms）' } };
        if (error?.name === 'AbortError') throw abortError();
        const message = String(error?.message || error || '').slice(0, 300);
        return { ok: false, error: { code: 'network_error', message: '抓取失败：' + message } };
    } finally {
        clearTimeout(timer);
        ctx.signal?.removeEventListener('abort', onAbort);
    }
}

function createFetchTool() {
    return {
        name: 'fetch_url',
        title: '抓取网页',
        description: '抓取一个 http/https 网页并返回纯文本内容（只读）。不发送 Cookie 或凭据；无法访问私网/回环地址。参数: url（必填）、max_chars（可选，默认 20000，最大 200000）。',
        parameters: {
            type: 'object',
            properties: {
                url: { type: 'string', description: '要抓取的 http/https URL' },
                max_chars: { type: 'integer', description: '返回文本的最大字符数，默认 20000，最大 200000' }
            },
            required: ['url']
        },
        permission: 'auto',
        risk: 'network',
        mutating: false,
        source: 'builtin',
        prepare(args) {
            const validated = validateFetchUrl(args.url);
            if (!validated.ok) return { ok: false, error: validated.error };
            const maxCharsValue = args.max_chars === undefined ? DEFAULT_MAX_CHARS : Number(args.max_chars);
            if (!Number.isFinite(maxCharsValue)) return { ok: false, error: { code: 'invalid_arguments', message: 'max_chars 必须是数字' } };
            const maxChars = Math.min(MAX_MAX_CHARS, Math.max(1, Math.floor(maxCharsValue)));
            return { ok: true, args: { url: validated.url.toString(), max_chars: maxChars }, target: { url: validated.url.toString() } };
        },
        execute(args, ctx) { return executeFetch(args, ctx); }
    };
}

module.exports = {
    USER_AGENT,
    MAX_BODY_BYTES,
    MAX_REDIRECTS,
    isBlockedIPv4,
    isBlockedIPv6,
    parseIPv6,
    isBlockedAddress,
    assertHostAllowed,
    validateFetchUrl,
    createPinnedLookup,
    htmlToText,
    requestUrl,
    executeFetch,
    createFetchTool
};
