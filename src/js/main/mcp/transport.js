// v2.3 M2: MCP transport factory (stdio + Streamable HTTP).
// - only http:/https: URLs, no embedded username/password;
// - cross-origin redirects are refused so configured headers/credentials are
//   never forwarded to another origin;
// - stdio environment = SDK safe whitelist + explicitly configured env, never
//   process.env;
// - `${credential:NAME}` templates are resolved here (missing → structured
//   MCP_CREDENTIALS_UNAVAILABLE error, no process is spawned).
'use strict';

const { getDefaultEnvironment, StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const credentials = require('./credentials');
const { MCP_ERROR_CODES, mcpError } = require('./errors');

const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function hasControlChars(value) {
    return /[\u0000-\u001f\u007f\u2028\u2029]/.test(String(value));
}

// Shared URL validation (used by schema.js on save and transport.js on connect).
function validateMcpUrl(value) {
    if (typeof value !== 'string' || !value.trim()) {
        return { ok: false, code: 'invalid_url', error: 'Streamable HTTP 服务器需要填写 URL' };
    }
    const raw = value.trim();
    if (raw.length > MAX_URL_LENGTH) {
        return { ok: false, code: 'invalid_url', error: 'MCP URL 过长（上限 ' + MAX_URL_LENGTH + ' 字符）' };
    }
    if (hasControlChars(raw) || /\s/.test(raw)) {
        return { ok: false, code: 'invalid_url', error: 'MCP URL 不能包含空白或控制字符' };
    }
    let parsed;
    try {
        parsed = new URL(raw);
    } catch (_) {
        return { ok: false, code: 'invalid_url', error: 'MCP URL 格式无效' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, code: 'invalid_url', error: 'MCP URL 仅支持 http 或 https' };
    }
    if (parsed.username || parsed.password) {
        return { ok: false, code: 'invalid_url', error: 'MCP URL 不能内嵌用户名或密码；请使用 ${credential:名称} 引用凭据' };
    }
    if (!parsed.hostname) {
        return { ok: false, code: 'invalid_url', error: 'MCP URL 缺少主机名' };
    }
    return { ok: true, url: parsed.toString() };
}

// Fetch wrapper: manual redirect handling. Same-origin redirects are followed
// (headers preserved); cross-origin redirects are rejected and never receive
// the configured headers/credentials.
function createGuardedFetch(baseFetch) {
    const fetchFn = typeof baseFetch === 'function' ? baseFetch : fetch;
    return async function guardedFetch(input, init = {}) {
        let url;
        let requestInit = { ...init };
        if (typeof input === 'string' || input instanceof URL) {
            try { url = new URL(String(input)); } catch (_) { throw mcpError(MCP_ERROR_CODES.REQUEST_FAILED, '无效的 MCP 请求地址'); }
        } else if (input && typeof input === 'object' && typeof input.url === 'string') {
            try { url = new URL(input.url); } catch (_) { throw mcpError(MCP_ERROR_CODES.REQUEST_FAILED, '无效的 MCP 请求地址'); }
            requestInit = {
                method: input.method,
                headers: input.headers,
                body: input.body,
                signal: input.signal,
                ...init
            };
        } else {
            throw mcpError(MCP_ERROR_CODES.REQUEST_FAILED, '无效的 MCP 请求地址');
        }
        const initialOrigin = url.origin;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
            const response = await fetchFn(url.toString(), { ...requestInit, redirect: 'manual' });
            if (!response || !REDIRECT_STATUSES.has(response.status)) return response;
            const location = response.headers && typeof response.headers.get === 'function'
                ? response.headers.get('location') : null;
            if (!location) return response;
            let next;
            try { next = new URL(location, url); } catch (_) { return response; }
            if (next.protocol !== 'http:' && next.protocol !== 'https:') {
                throw mcpError(MCP_ERROR_CODES.SERVER_UNAVAILABLE, '已拒绝重定向：目标协议不被允许');
            }
            if (next.origin !== initialOrigin) {
                throw mcpError(MCP_ERROR_CODES.SERVER_UNAVAILABLE, '已拒绝跨源重定向：不会将请求头或凭据转发到其他来源');
            }
            const nextInit = { ...requestInit };
            const method = String(nextInit.method || 'GET').toUpperCase();
            if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
                nextInit.method = 'GET';
                delete nextInit.body;
            }
            url = next;
            requestInit = nextInit;
        }
        throw mcpError(MCP_ERROR_CODES.SERVER_UNAVAILABLE, 'MCP 重定向次数过多');
    };
}

// Build a SDK transport for one server. Returns
// { ok:true, transport, secrets, server } or a structured error
// { ok:false, code, error, missing? }. Never spawns/connects by itself.
function createMcpTransport(server, options = {}) {
    if (!server || typeof server !== 'object') {
        return { ok: false, code: MCP_ERROR_CODES.SERVER_UNAVAILABLE, error: 'MCP 服务器配置无效' };
    }
    const transportKind = server.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
    if (transportKind === 'streamable-http') {
        const checkedUrl = validateMcpUrl(server.url);
        if (!checkedUrl.ok) {
            return { ok: false, code: MCP_ERROR_CODES.SERVER_UNAVAILABLE, error: checkedUrl.error };
        }
        const expanded = credentials.expandServerTemplates(server, options);
        if (!expanded.ok) return expanded;
        const headers = {};
        for (const [key, value] of Object.entries(expanded.server.headers || {})) {
            headers[key] = String(value);
        }
        const sdkTransport = new StreamableHTTPClientTransport(new URL(checkedUrl.url), {
            requestInit: { headers },
            fetch: createGuardedFetch(options.fetch)
        });
        return {
            ok: true,
            kind: 'streamable-http',
            transport: sdkTransport,
            secrets: expanded.secrets,
            server: expanded.server
        };
    }
    if (!server.command || typeof server.command !== 'string') {
        return { ok: false, code: MCP_ERROR_CODES.SERVER_UNAVAILABLE, error: '缺少 MCP 服务器命令' };
    }
    const expanded = credentials.expandServerTemplates(server, options);
    if (!expanded.ok) return expanded;
    const defaultEnv = typeof getDefaultEnvironment === 'function' ? getDefaultEnvironment() : {};
    const transportOptions = {
        command: expanded.server.command,
        args: Array.isArray(expanded.server.args) ? expanded.server.args : [],
        // SDK safe whitelist + explicitly configured (resolved) env only.
        env: { ...defaultEnv, ...(expanded.server.env || {}) }
    };
    if (typeof expanded.server.cwd === 'string' && expanded.server.cwd) transportOptions.cwd = expanded.server.cwd;
    const sdkTransport = new StdioClientTransport(transportOptions);
    return {
        ok: true,
        kind: 'stdio',
        transport: sdkTransport,
        secrets: expanded.secrets,
        server: expanded.server
    };
}

module.exports = {
    MAX_URL_LENGTH,
    MAX_REDIRECTS,
    validateMcpUrl,
    createGuardedFetch,
    createMcpTransport
};
