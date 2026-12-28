// fetch_url: read-only web fetch with SSRF protection. Connections are made
// through node:http/https with a custom DNS lookup that validates every
// resolved address and pins the connection to the validated address (no DNS
// rebinding between check and connect). Redirects are followed manually with
// per-hop validation; response bodies are read in a streaming, bounded way.
const dns = require('node:dns');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const { execFile } = require('node:child_process');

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

function isLoopbackAddress(address) {
    const ip = stripBrackets(address).toLowerCase();
    if (ip === '::1') return true;
    return net.isIP(ip) === 4 && ip.startsWith('127.');
}

// Domain names resolving to loopback (hosts overrides) or fake-ip ranges
// (Clash/mihomo 198.18.0.0/15) are common local proxy setups; tell the user
// and the model why SSRF protection refused and what to check instead of
// blindly retrying or falling back to unconfined commands.
function blockedResolvedMessage(host, address) {
    const base = '目标主机解析到私网、回环或保留地址（' + address + '），已拒绝抓取：' + host;
    if (isLoopbackAddress(address)) {
        return base + '。提示：该域名被本机解析到回环地址，通常是系统 hosts 文件或本地代理/加速工具（如 Watt Toolkit、Clash 等）的映射；请检查 C:\\Windows\\System32\\drivers\\etc\\hosts 中对应域名条目或相关加速/代理规则';
    }
    const v4 = stripBrackets(address);
    if (isFakeIpAddress(v4)) {
        return base + '。提示：198.18.0.0/15 常被代理软件的 fake-ip DNS 使用；可在代理软件中将该域名加入 fake-ip-filter（排除 fake-ip）后重试';
    }
    return base;
}

function isFakeIpAddress(address) {
    const ip = stripBrackets(address);
    return net.isIP(ip) === 4 && /^198\.(18|19)\./.test(ip);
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
        const finishError = (code, message, extra) => {
            const error = new Error(message);
            error.code = code;
            error.safeMessage = message;
            if (extra && typeof extra === 'object') Object.assign(error, extra);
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
                        return finishError('E_BLOCKED_ADDRESS', blockedResolvedMessage(host, entry.address),
                            isFakeIpAddress(entry.address) ? { fakeIp: true } : undefined);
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
                return { ok: false, error: { code: 'blocked_address', message: blockedResolvedMessage(host, entry.address) } };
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

function parseHttpProxy(raw) {
    const text = String(raw || '').trim();
    if (!text) return null;
    const withScheme = text.includes('://') ? text : 'http://' + text;
    let url;
    try { url = new URL(withScheme); } catch (_) { return null; }
    if (url.protocol !== 'http:' || !url.hostname) return null;
    const port = Number(url.port || 80);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    const info = { host: stripBrackets(url.hostname), port };
    if (url.username || url.password) {
        info.auth = 'Basic ' + Buffer.from(decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password), 'utf8').toString('base64');
    }
    return info;
}

// Read Windows system proxy (HKCU Internet Settings ProxyServer). Cached for
// 30s so we do not spawn reg.exe on every request. PAC-only setups are not
// handled here (return null -> direct fetch error preserved).
let systemProxyCache = { value: null, expiresAt: 0 };
function getWindowsSystemProxy() {
    return new Promise(resolve => {
        if (process.platform !== 'win32') return resolve(null);
        const now = Date.now();
        if (systemProxyCache.expiresAt > now) return resolve(systemProxyCache.value);
        execFile('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'], {
            windowsHide: true, timeout: 4000
        }, (error, stdout) => {
            let result = null;
            try {
                if (!error && stdout) {
                    const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout);
                    const enabledMatch = /ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(text);
                    const serverMatch = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(text);
                    if (enabledMatch && parseInt(enabledMatch[1], 16) === 1 && serverMatch) {
                        const raw = serverMatch[1].trim();
                        let server = raw;
                        if (raw.includes('=')) {
                            const parts = raw.split(';').map(s => s.trim());
                            server = (parts.find(s => s.toLowerCase().startsWith('https=')) || parts.find(s => s.toLowerCase().startsWith('http=')) || '').split('=').slice(1).join('=');
                        }
                        result = parseHttpProxy(server);
                    }
                }
            } catch (_) { result = null; }
            systemProxyCache = { value: result, expiresAt: Date.now() + 30000 };
            resolve(result);
        });
    });
}

async function resolveFetchProxy(settings = {}) {
    if (typeof settings.fetchProxyUrl === 'string' && settings.fetchProxyUrl.trim()) {
        return parseHttpProxy(settings.fetchProxyUrl);
    }
    if (settings.fetchSystemProxyFallback === false) return null;
    const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy || '';
    const envParsed = envProxy ? parseHttpProxy(envProxy) : null;
    if (envParsed) return envParsed;
    return getWindowsSystemProxy();
}

function baseFetchHeaders(url) {
    return {
        'User-Agent': USER_AGENT,
        'Accept': ACCEPT_HEADER,
        'Accept-Encoding': 'identity',
        'Host': url.host,
        'Connection': 'close'
    };
}

// Performs one HTTP(S) request, directly with pinned lookup or through an
// explicit HTTP proxy. Proxy mode never resolves the target hostname locally
// (avoids fake-ip DNS and local hosts overrides); literal private/loopback IPs
// are still rejected by precheckLiteralHost before reaching here.
function requestUrl(url, { signal, allowPrivate, proxy }) {
    return new Promise((resolve, reject) => {
        const isHttps = url.protocol === 'https:';
        const hostname = stripBrackets(url.hostname);
        const targetPort = url.port || (isHttps ? 443 : 80);
        const path = (url.pathname || '/') + (url.search || '');
        const baseOptions = {
            protocol: url.protocol,
            hostname,
            port: targetPort,
            path,
            method: 'GET',
            headers: baseFetchHeaders(url),
            agent: proxy ? false : undefined
        };
        if (!proxy) {
            baseOptions.agent = undefined;
            baseOptions.lookup = createPinnedLookup(allowPrivate);
        }
        let settled = false;
        let connectReq = null;
        let tunnelSocket = null;
        const destroyExtras = () => {
            for (const item of [connectReq, tunnelSocket]) {
                try { item?.destroy?.(); } catch (_) {}
            }
        };
        const settle = (fn, value) => { if (settled) return; settled = true; cleanup(); fn(value); };
        const cleanup = () => {
            try { signal?.removeEventListener('abort', onAbort); } catch (_) {}
            destroyExtras();
        };
        let request;
        const onAbort = () => {
            try { request?.destroy(abortError()); } catch (_) {}
            destroyExtras();
        };
        if (signal) {
            if (signal.aborted) { return reject(abortError()); }
            signal.addEventListener('abort', onAbort, { once: true });
        }
        const attachRequest = req => {
            request = req;
            req.on('error', error => settle(reject, error));
            req.on('response', response => {
                const status = response.statusCode || 0;
                const headers = response.headers || {};
                if (REDIRECT_STATUSES.has(status)) {
                    const location = Array.isArray(headers.location) ? headers.location[0] : headers.location;
                    response.resume();
                    return settle(resolve, { status, headers, body: Buffer.alloc(0), bodyTruncated: false, redirect: location || null });
                }
                if (status < 200 || status >= 300) {
                    response.resume();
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
                        return settle(resolve, { status, statusMessage: response.statusMessage || '', headers, body: Buffer.concat(chunks, total), bodyTruncated: true });
                    }
                    chunks.push(buffer);
                    total += buffer.length;
                });
                response.on('end', () => settle(resolve, { status, statusMessage: response.statusMessage || '', headers, body: Buffer.concat(chunks, total), bodyTruncated }));
                response.on('error', error => settle(reject, error));
            });
            req.end();
        };
        try {
            if (!proxy) {
                const options = { ...baseOptions };
                if (isHttps && !net.isIP(hostname)) options.servername = hostname;
                attachRequest((isHttps ? https : http).request(options));
                return;
            }
            if (url.protocol === 'http:') {
                const headers = baseFetchHeaders(url);
                if (proxy.auth) headers['Proxy-Authorization'] = proxy.auth;
                const options = {
                    protocol: 'http:', hostname: proxy.host, port: proxy.port,
                    path: url.toString(), method: 'GET', headers, agent: false
                };
                attachRequest(http.request(options));
                return;
            }
            // HTTPS via HTTP CONNECT tunnel; TLS verified against target host.
            const connectHeaders = { Host: hostname + ':' + targetPort };
            if (proxy.auth) connectHeaders['Proxy-Authorization'] = proxy.auth;
            connectReq = http.request({
                protocol: 'http:', hostname: proxy.host, port: proxy.port,
                method: 'CONNECT', path: hostname + ':' + targetPort, headers: connectHeaders, agent: false
            });
            connectReq.on('error', error => settle(reject, error));
            connectReq.on('connect', (connectRes, socket) => {
                if (settled || signal?.aborted) { socket.destroy(); return; }
                if (connectRes.statusCode !== 200) {
                    socket.destroy();
                    return settle(reject, taggedError('E_PROXY_CONNECT', 'HTTP 代理 CONNECT 失败（状态码 ' + (connectRes.statusCode || 0) + '）'));
                }
                tunnelSocket = tls.connect({
                    socket,
                    servername: net.isIP(hostname) ? undefined : hostname,
                    rejectUnauthorized: true
                });
                tunnelSocket.on('error', error => settle(reject, error));
                const headers = baseFetchHeaders(url);
                attachRequest(https.request({
                    protocol: 'https:', hostname, port: targetPort, path, method: 'GET',
                    headers, servername: net.isIP(hostname) ? undefined : hostname,
                    agent: false, createConnection: () => tunnelSocket
                }));
            });
            connectReq.end();
        } catch (error) {
            settle(reject, error);
        }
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
    let proxy = null;
    try {
        while (true) {
            if (ctx.signal?.aborted) throw abortError();
            const literal = precheckLiteralHost(currentUrl, allowPrivate);
            if (!literal.ok) return { ok: false, error: literal.error };
            let response;
            try {
                response = await requestUrl(currentUrl, { signal: controller.signal, allowPrivate, proxy });
            } catch (error) {
                // Fake-ip DNS (198.18.0.0/15) means a local TUN/proxy client is
                // hijacking DNS. Fall back to the system HTTP proxy (CONNECT
                // tunnel) so domain traffic is proxied just like the browser.
                // Never do this for loopback/private resolutions (SSRF risk).
                if (!proxy && !allowPrivate && error?.fakeIp === true) {
                    proxy = await resolveFetchProxy(settings);
                    if (!proxy) throw error;
                    response = await requestUrl(currentUrl, { signal: controller.signal, allowPrivate, proxy });
                } else {
                    throw error;
                }
            }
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
                ...(proxy ? { viaProxy: true } : {}),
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
        if (code === 'E_PROXY_CONNECT') {
            return { ok: false, error: { code: 'proxy_error', message: String(error?.message || '代理连接失败').slice(0, 300) } };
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
    isFakeIpAddress,
    resolveFetchProxy,
    assertHostAllowed,
    validateFetchUrl,
    createPinnedLookup,
    htmlToText,
    requestUrl,
    executeFetch,
    createFetchTool
};
