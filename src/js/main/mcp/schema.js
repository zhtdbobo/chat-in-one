// v2.3 M2 MCP server schema v2: field whitelist, legacy read normalisation,
// serverName (tool namespace) validation, Streamable HTTP URL validation and
// `${credential:NAME}` reference enforcement for env/headers.
// Storage stays settings.mcpServers; read-side normalisation never writes back.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const credentials = require('./credentials');
const { validateMcpUrl } = require('./transport');

const MCP_SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MCP_TRANSPORTS = Object.freeze(['stdio', 'streamable-http']);
const MCP_TOOL_LOADING_MODES = Object.freeze(['eager']);
const MCP_SERVER_FIELDS = Object.freeze([
    'id', 'name', 'serverName', 'transport', 'command', 'args', 'cwd', 'enabled',
    'env', 'url', 'headers', 'timeoutMs', 'startupTimeoutMs', 'closeTimeoutMs', 'toolLoading'
]);
const MCP_SERVER_FIELD_SET = new Set(MCP_SERVER_FIELDS);

const DEFAULT_MCP_TIMEOUT_MS = 60000;
const MAX_MCP_TIMEOUT_MS = 300000;
const DEFAULT_MCP_STARTUP_TIMEOUT_MS = 30000;
const DEFAULT_MCP_CLOSE_TIMEOUT_MS = 5000;
const MAX_MCP_CLOSE_TIMEOUT_MS = 60000;
const MIN_MCP_TIMEOUT_MS = 50;

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;
const MAX_SECRET_MAP_ENTRIES = 64;
const MAX_SECRET_VALUE_LENGTH = 4096;

function hasControlChars(value) {
    return /[\u0000-\u001f\u007f\u2028\u2029]/.test(String(value));
}

function hasOwn(target, key) {
    return !!target && Object.prototype.hasOwnProperty.call(target, key);
}

function slugServerName(value, fallback = 'server') {
    let text = String(value == null ? '' : value)
        .trim()
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 32);
    if (!text) {
        text = String(fallback == null ? '' : fallback)
            .replace(/[^A-Za-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 32) || 'server';
    }
    return text;
}

function normalizeArgs(value) {
    if (Array.isArray(value)) return value.map(item => String(item)).filter(Boolean);
    // Old data only: comma-separated string. New saves always require an array.
    if (typeof value === 'string' && value.trim()) {
        return value.split(',').map(item => item.trim()).filter(Boolean);
    }
    return [];
}

function clampTimeout(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
}

// Read-side env/headers normalisation: keep only credential-reference values.
// Legacy plaintext values (never supported by v2.1/v2.2) are dropped rather
// than being copied into the public view or a child process environment.
function normalizeSecretMap(value, keyPattern) {
    const out = {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
    let count = 0;
    for (const [key, raw] of Object.entries(value)) {
        if (count >= MAX_SECRET_MAP_ENTRIES) break;
        if (!keyPattern.test(key)) continue;
        if (typeof raw !== 'string' || !raw || raw.length > MAX_SECRET_VALUE_LENGTH || hasControlChars(raw)) continue;
        if (!credentials.hasCredentialRef(raw)) continue;
        out[key] = raw;
        count += 1;
    }
    return out;
}

function normalizeEnv(value) {
    return normalizeSecretMap(value, ENV_KEY_RE);
}

function normalizeHeaders(value) {
    return normalizeSecretMap(value, HEADER_NAME_RE);
}

// Read-side normalisation for old {id,name,command,args:string} entries and
// v2.1/v2.2 entries without the v2 fields. Does not write back or change
// storage; deterministic for a given list order.
function normalizeMcpServers(list) {
    const source = Array.isArray(list) ? list : [];
    const usedNames = new Set();
    const out = [];
    for (const raw of source) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const id = typeof raw.id === 'string' && raw.id ? raw.id : '';
        if (!id) continue;
        const name = String(raw.name || raw.serverName || id);
        let serverName = typeof raw.serverName === 'string' && MCP_SERVER_NAME_RE.test(raw.serverName)
            ? raw.serverName : slugServerName(raw.serverName || name, id);
        if (usedNames.has(serverName.toLowerCase())) {
            // v2.1.1 fix: preserve the suffix when truncating to 32 chars so
            // two 32-char legacy names can never collide after dedupe.
            const baseName = serverName;
            let i = 2;
            let candidate = baseName;
            do {
                const suffix = '_' + i;
                candidate = baseName.slice(0, Math.max(0, 32 - suffix.length)) + suffix;
                i += 1;
            } while (usedNames.has(candidate.toLowerCase()));
            serverName = candidate;
        }
        usedNames.add(serverName.toLowerCase());
        const transport = raw.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
        out.push({
            ...raw,
            id,
            name,
            serverName,
            transport,
            enabled: raw.enabled !== false,
            command: typeof raw.command === 'string' ? raw.command : '',
            args: normalizeArgs(raw.args),
            cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
            url: typeof raw.url === 'string' ? raw.url.trim() : '',
            env: normalizeEnv(raw.env),
            headers: normalizeHeaders(raw.headers),
            timeoutMs: clampTimeout(raw.timeoutMs, DEFAULT_MCP_TIMEOUT_MS, MIN_MCP_TIMEOUT_MS, MAX_MCP_TIMEOUT_MS),
            startupTimeoutMs: clampTimeout(raw.startupTimeoutMs, DEFAULT_MCP_STARTUP_TIMEOUT_MS, MIN_MCP_TIMEOUT_MS, MAX_MCP_TIMEOUT_MS),
            closeTimeoutMs: clampTimeout(raw.closeTimeoutMs, DEFAULT_MCP_CLOSE_TIMEOUT_MS, MIN_MCP_TIMEOUT_MS, MAX_MCP_CLOSE_TIMEOUT_MS),
            toolLoading: 'eager'
        });
    }
    return out;
}

// Public, whitelisted view. Never include raw env/headers values: only the
// `${credential:NAME}` reference templates (safe by construction) and whether
// each referenced credential is configured (`credentialRefs[].hasValue`).
function toPublicMcpServer(server, options = {}) {
    if (!server || typeof server !== 'object') return null;
    const args = normalizeArgs(server.args);
    const transport = server.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
    const env = normalizeEnv(server.env);
    const headers = normalizeHeaders(server.headers);
    let hasCredential = typeof options.hasCredential === 'function' ? options.hasCredential : null;
    if (!hasCredential) {
        try { hasCredential = name => credentials.hasCredential(name); }
        catch (_) { hasCredential = () => false; }
    }
    const refNames = credentials.collectCredentialRefs({ ...server, env, headers });
    const credentialRefs = refNames.map(name => ({ name, hasValue: !!hasCredential(name) }));
    return {
        id: String(server.id || ''),
        name: String(server.name || server.serverName || server.id || ''),
        serverName: String(server.serverName || ''),
        transport,
        enabled: server.enabled !== false,
        command: typeof server.command === 'string' ? server.command : '',
        args,
        cwd: typeof server.cwd === 'string' ? server.cwd : '',
        url: typeof server.url === 'string' ? server.url.trim() : '',
        timeoutMs: clampTimeout(server.timeoutMs, DEFAULT_MCP_TIMEOUT_MS, MIN_MCP_TIMEOUT_MS, MAX_MCP_TIMEOUT_MS),
        startupTimeoutMs: clampTimeout(server.startupTimeoutMs, DEFAULT_MCP_STARTUP_TIMEOUT_MS, MIN_MCP_TIMEOUT_MS, MAX_MCP_TIMEOUT_MS),
        closeTimeoutMs: clampTimeout(server.closeTimeoutMs, DEFAULT_MCP_CLOSE_TIMEOUT_MS, MIN_MCP_TIMEOUT_MS, MAX_MCP_CLOSE_TIMEOUT_MS),
        toolLoading: 'eager',
        ...(Object.keys(env).length ? { envRefs: env } : {}),
        ...(Object.keys(headers).length ? { headerRefs: headers } : {}),
        ...(credentialRefs.length ? { credentialRefs } : {})
    };
}

function publicMcpServerList(list, options = {}) {
    return normalizeMcpServers(list).map(server => toPublicMcpServer(server, options)).filter(Boolean);
}

function newServerId() {
    return 'mcp-' + crypto.randomBytes(6).toString('hex');
}

function validateSecretMapInput(rawValue, existingValue, field) {
    const source = rawValue !== undefined ? rawValue : (existingValue || {});
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
        return { ok: false, code: field === 'env' ? 'invalid_env' : 'invalid_headers', error: (field === 'env' ? 'env' : 'headers') + ' 必须是键值对象' };
    }
    const entries = Object.entries(source);
    if (entries.length > MAX_SECRET_MAP_ENTRIES) {
        return { ok: false, code: field === 'env' ? 'invalid_env' : 'invalid_headers', error: (field === 'env' ? 'env' : 'headers') + ' 最多 ' + MAX_SECRET_MAP_ENTRIES + ' 项' };
    }
    const keyPattern = field === 'env' ? ENV_KEY_RE : HEADER_NAME_RE;
    const out = {};
    for (const [key, value] of entries) {
        if (!keyPattern.test(key)) {
            return { ok: false, code: field === 'env' ? 'invalid_env' : 'invalid_headers', error: (field === 'env' ? 'env 变量名' : '请求头名称') + '无效：' + key };
        }
        if (typeof value !== 'string' || !value || value.length > MAX_SECRET_VALUE_LENGTH || hasControlChars(value)) {
            return { ok: false, code: field === 'env' ? 'invalid_env' : 'invalid_headers', error: (field === 'env' ? 'env' : 'headers') + ' 的值必须是不超过 ' + MAX_SECRET_VALUE_LENGTH + ' 字符的字符串，且不能包含控制字符' };
        }
        if (!credentials.hasCredentialRef(value)) {
            return {
                ok: false,
                code: field === 'env' ? 'invalid_env' : 'invalid_headers',
                error: (field === 'env' ? 'env' : 'headers') + ' 只能保存 ${credential:名称} 引用，不能保存明文凭据'
            };
        }
        out[key] = value;
    }
    return { ok: true, value: out };
}

function validateTimeoutInput(raw, existing, field, fallback, max) {
    const provided = hasOwn(raw, field) ? raw[field] : (existing ? existing[field] : undefined);
    if (provided === undefined || provided === null || provided === '') return { ok: true, value: fallback };
    const number = Number(provided);
    if (!Number.isFinite(number) || number <= 0) {
        return { ok: false, code: 'invalid_timeout', error: field + ' 必须是正数（毫秒）' };
    }
    return { ok: true, value: Math.min(max, Math.max(MIN_MCP_TIMEOUT_MS, Math.round(number))) };
}

// Validate a save-mcp-server payload against the current list and return the
// canonical server record to store (all fields explicitly whitelisted).
// `existing` is the current record for an edit, null for a new server.
function validateMcpServerInput(payload, existing = null, existingList = [], options = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, code: 'invalid_mcp_server', error: 'MCP 服务器配置格式无效' };
    }
    const raw = {};
    for (const key of Object.keys(payload)) {
        if (MCP_SERVER_FIELD_SET.has(key)) raw[key] = payload[key];
    }
    const name = hasOwn(raw, 'name') ? raw.name : (existing ? existing.name : '');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || hasControlChars(name)) {
        return { ok: false, code: 'invalid_name', error: 'MCP 服务器名称需为 1–80 个字符，且不能包含控制字符' };
    }
    const transport = hasOwn(raw, 'transport') ? raw.transport : ((existing && existing.transport) || 'stdio');
    if (!MCP_TRANSPORTS.includes(transport)) {
        return { ok: false, code: 'invalid_transport', error: 'MCP 传输仅支持 stdio 或 streamable-http' };
    }

    let command = '';
    let args = [];
    let cwd = '';
    if (transport === 'stdio') {
        const rawCommand = hasOwn(raw, 'command') ? raw.command : (existing ? existing.command : '');
        if (typeof rawCommand !== 'string' || !rawCommand.trim() || rawCommand.length > 2048 || hasControlChars(rawCommand)) {
            return { ok: false, code: 'invalid_command', error: 'MCP 服务器命令不能为空且不能包含换行/控制字符' };
        }
        command = rawCommand.trim();
        if (hasOwn(raw, 'args')) {
            if (!Array.isArray(raw.args)) return { ok: false, code: 'invalid_args', error: 'args 必须是字符串数组' };
            if (raw.args.length > 100 || raw.args.some(item => typeof item !== 'string' || item.length > 1000 || hasControlChars(item))) {
                return { ok: false, code: 'invalid_args', error: 'args 必须是最多 100 个字符串的数组，且不能包含换行/控制字符' };
            }
            args = raw.args.map(item => String(item));
        } else {
            args = existing ? normalizeArgs(existing.args) : [];
        }
        const rawCwd = hasOwn(raw, 'cwd') ? raw.cwd : (existing ? existing.cwd || '' : '');
        if (rawCwd != null && (typeof rawCwd !== 'string' || rawCwd.length > 1024 || hasControlChars(rawCwd))) {
            return { ok: false, code: 'invalid_cwd', error: 'cwd 必须是字符串且不能包含换行/控制字符' };
        }
        cwd = typeof rawCwd === 'string' ? rawCwd.trim() : '';
        if (cwd) {
            if (!path.isAbsolute(cwd)) {
                return { ok: false, code: 'invalid_cwd', error: 'cwd 必须是绝对路径' };
            }
            try {
                if (!fs.statSync(cwd).isDirectory()) return { ok: false, code: 'invalid_cwd', error: 'cwd 必须是已存在的目录' };
            } catch (_) {
                return { ok: false, code: 'invalid_cwd', error: 'cwd 目录不存在或不可访问' };
            }
        }
    }

    let url = '';
    if (transport === 'streamable-http') {
        const rawUrl = hasOwn(raw, 'url') ? raw.url : ((existing && existing.transport === 'streamable-http') ? existing.url || '' : '');
        const checkedUrl = validateMcpUrl(rawUrl);
        if (!checkedUrl.ok) return checkedUrl;
        url = checkedUrl.url;
    }

    // env applies to stdio; headers apply to streamable-http. The other field
    // is cleared so a transport switch never keeps stale secrets config.
    let env = {};
    if (transport === 'stdio') {
        const checkedEnv = validateSecretMapInput(hasOwn(raw, 'env') ? raw.env : undefined, existing ? normalizeEnv(existing.env) : {}, 'env');
        if (!checkedEnv.ok) return checkedEnv;
        env = checkedEnv.value;
    }
    let headers = {};
    if (transport === 'streamable-http') {
        const checkedHeaders = validateSecretMapInput(hasOwn(raw, 'headers') ? raw.headers : undefined, existing ? normalizeHeaders(existing.headers) : {}, 'headers');
        if (!checkedHeaders.ok) return checkedHeaders;
        headers = checkedHeaders.value;
    }

    const timeoutChecked = validateTimeoutInput(raw, existing, 'timeoutMs', DEFAULT_MCP_TIMEOUT_MS, MAX_MCP_TIMEOUT_MS);
    if (!timeoutChecked.ok) return timeoutChecked;
    const startupChecked = validateTimeoutInput(raw, existing, 'startupTimeoutMs', DEFAULT_MCP_STARTUP_TIMEOUT_MS, MAX_MCP_TIMEOUT_MS);
    if (!startupChecked.ok) return startupChecked;
    const closeChecked = validateTimeoutInput(raw, existing, 'closeTimeoutMs', DEFAULT_MCP_CLOSE_TIMEOUT_MS, MAX_MCP_CLOSE_TIMEOUT_MS);
    if (!closeChecked.ok) return closeChecked;

    let toolLoading = 'eager';
    if (hasOwn(raw, 'toolLoading') && raw.toolLoading !== 'eager') {
        return { ok: false, code: 'invalid_tool_loading', error: 'toolLoading 目前仅支持 eager' };
    }
    if (!MCP_TOOL_LOADING_MODES.includes(toolLoading)) toolLoading = 'eager';

    const enabled = hasOwn(raw, 'enabled') ? raw.enabled !== false : (existing ? existing.enabled !== false : true);
    const trimmedName = name.trim();
    let serverName;
    if (existing && existing.serverName) {
        // AC-14: serverName is stable once saved; editing the display name or
        // other fields never changes the tool namespace.
        serverName = existing.serverName;
    } else {
        serverName = hasOwn(raw, 'serverName') && raw.serverName != null && raw.serverName !== ''
            ? String(raw.serverName).trim() : slugServerName(trimmedName, existing?.id || trimmedName);
    }
    if (!MCP_SERVER_NAME_RE.test(serverName)) {
        return { ok: false, code: 'invalid_server_name', error: 'serverName 需为 1–32 位字母、数字、_ 或 -' };
    }
    if (!options.allowDuplicateName && existingList.some(item => item && item.id !== (existing ? existing.id : payload.id) && String(item.serverName || '').toLowerCase() === serverName.toLowerCase())) {
        return { ok: false, code: 'server_name_taken', error: 'serverName 已被其他 MCP 服务器使用：' + serverName };
    }
    let serverId;
    if (existing) {
        serverId = existing.id;
    } else {
        if (hasOwn(raw, 'id')) {
            if (typeof raw.id !== 'string' || !raw.id.trim()) {
                return { ok: false, code: 'invalid_id', error: 'MCP 服务器 id 无效' };
            }
            // Renderer-supplied ids are ignored for new servers (main owns ids).
        }
        serverId = newServerId();
    }
    return {
        ok: true,
        server: {
            id: serverId,
            name: trimmedName,
            serverName,
            transport,
            command,
            args,
            cwd,
            url,
            env,
            headers,
            timeoutMs: timeoutChecked.value,
            startupTimeoutMs: startupChecked.value,
            closeTimeoutMs: closeChecked.value,
            toolLoading,
            enabled: enabled !== false
        }
    };
}

module.exports = {
    MCP_SERVER_NAME_RE,
    MCP_TRANSPORTS,
    MCP_TOOL_LOADING_MODES,
    MCP_SERVER_FIELDS,
    DEFAULT_MCP_TIMEOUT_MS,
    MAX_MCP_TIMEOUT_MS,
    DEFAULT_MCP_STARTUP_TIMEOUT_MS,
    DEFAULT_MCP_CLOSE_TIMEOUT_MS,
    MAX_MCP_CLOSE_TIMEOUT_MS,
    MIN_MCP_TIMEOUT_MS,
    slugServerName,
    normalizeArgs,
    normalizeEnv,
    normalizeHeaders,
    normalizeMcpServers,
    toPublicMcpServer,
    publicMcpServerList,
    newServerId,
    validateMcpServerInput
};
