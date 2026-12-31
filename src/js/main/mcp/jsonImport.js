// Traditional MCP JSON configuration import (Claude Desktop / zcode style):
// supports { mcpServers: {...} }, { servers: {...} } and bare { "<name>": {...} }
// maps with `type: "http" | "stdio"` (`url` / `command` + `args` / `headers` /
// `env`). Plaintext header/env secrets are converted in MAIN process into
// `${credential:NAME}` references plus a credentials write map that the caller
// saves (encrypted via safeStorage) ONLY AFTER native user confirmation.
// Secret values never leave this module's caller into renderer responses.
'use strict';

const schema = require('./schema');
const credentials = require('./credentials');

const MAX_JSON_CHARS = 128 * 1024;
const MAX_IMPORT_SERVERS = 30;
const CRED_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

// Strip // and /* */ comments plus trailing commas OUTSIDE string literals so
// URLs like "https://host/mcp" and "a,b" values are preserved byte-for-byte.
function stripJsonCommentsAndTrailingCommas(input) {
    let out = '';
    let i = 0;
    const n = input.length;
    let inStr = false;
    while (i < n) {
        const ch = input[i];
        if (inStr) {
            out += ch;
            if (ch === '\\' && i + 1 < n) { out += input[i + 1]; i += 2; continue; }
            if (ch === '"') inStr = false;
            i++;
            continue;
        }
        if (ch === '"') { inStr = true; out += ch; i++; continue; }
        if (ch === '/' && input[i + 1] === '/') {
            i += 2;
            while (i < n && input[i] !== '\n') i++;
            continue;
        }
        if (ch === '/' && input[i + 1] === '*') {
            i += 2;
            while (i < n && !(input[i] === '*' && input[i + 1] === '/')) {
                if (input[i] === '\n') out += '\n';
                i++;
            }
            i = Math.min(n, i + 2);
            continue;
        }
        if (ch === ',') {
            let j = i + 1;
            while (j < n && /\s/.test(input[j])) j++;
            if (input[j] === '}' || input[j] === ']') { i++; continue; }
        }
        out += ch;
        i++;
    }
    return out;
}

function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

function cleanLabel(raw, fallback) {
    const s = String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, 80);
    return s || fallback;
}

function unwrapEntries(parsed) {
    if (!isPlainObject(parsed)) return { ok: false, error: 'JSON 顶层必须是对象（{ "名称": {...} } 或 { "mcpServers": {...} }）' };
    if ('mcpServers' in parsed && parsed.mcpServers !== undefined) {
        if (!isPlainObject(parsed.mcpServers)) return { ok: false, error: 'mcpServers 字段必须是对象' };
        return { ok: true, map: parsed.mcpServers };
    }
    if ('servers' in parsed && isPlainObject(parsed.servers) && !('command' in parsed) && !('url' in parsed)) {
        return { ok: true, map: parsed.servers };
    }
    // Bare map of { "<server-name>": {...} }, OR a single server definition object.
    if (typeof parsed.command === 'string' || typeof parsed.url === 'string') {
        return { ok: true, map: { imported_server: parsed } };
    }
    return { ok: true, map: parsed };
}

function normalizeTransport(entry) {
    const rawType = String(entry.type || entry.transport || '').trim().toLowerCase();
    if (rawType === 'http' || rawType === 'streamable-http' || rawType === 'streamablehttp' || rawType === 'streamable_http') {
        return { ok: true, transport: 'streamable-http' };
    }
    if (rawType === 'stdio' || rawType === 'local') return { ok: true, transport: 'stdio' };
    if (rawType === 'sse') {
        return { ok: false, code: 'unsupported_transport', error: '暂不支持旧版 sse 传输；请改用 Streamable HTTP（type: "http"）' };
    }
    if (rawType) return { ok: false, code: 'invalid_transport', error: '不支持的传输类型 type: ' + rawType.slice(0, 32) };
    if (typeof entry.command === 'string' && entry.command.trim()) return { ok: true, transport: 'stdio' };
    if (typeof entry.url === 'string' && entry.url.trim()) return { ok: true, transport: 'streamable-http' };
    return { ok: false, code: 'missing_endpoint', error: '缺少 url（http）或 command（stdio）' };
}

function parseMcpServersJson(rawText) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
        return { ok: false, code: 'empty_json', error: '请粘贴 JSON 配置内容' };
    }
    if (rawText.length > MAX_JSON_CHARS) {
        return { ok: false, code: 'json_too_large', error: 'JSON 内容过大（上限 ' + Math.round(MAX_JSON_CHARS / 1024) + ' KB）' };
    }
    let parsed;
    try {
        parsed = JSON.parse(stripJsonCommentsAndTrailingCommas(rawText));
    } catch (error) {
        return { ok: false, code: 'invalid_json', error: 'JSON 解析失败：' + String(error && error.message || error).slice(0, 160) };
    }
    const unwrapped = unwrapEntries(parsed);
    if (!unwrapped.ok) return { ok: false, code: 'invalid_root', error: unwrapped.error };

    const keys = Object.keys(unwrapped.map).filter(k => isPlainObject(unwrapped.map[k]));
    if (!keys.length) return { ok: false, code: 'no_servers', error: 'JSON 中没有找到有效的 MCP 服务器配置对象' };
    if (keys.length > MAX_IMPORT_SERVERS) {
        return { ok: false, code: 'too_many_servers', error: '单次最多导入 ' + MAX_IMPORT_SERVERS + ' 个 MCP 服务器' };
    }

    const items = keys.map((key, idx) => {
        const entry = unwrapped.map[key];
        const displayName = cleanLabel(entry.displayName || entry.name || key, 'server-' + (idx + 1));
        const baseItem = { key, name: displayName };
        const t = normalizeTransport(entry);
        if (!t.ok) return { ...baseItem, ok: false, code: t.code, error: t.error };

        const enabled = entry.disabled === true ? false : entry.enabled !== false;
        const draft = {
            name: displayName,
            transport: t.transport,
            enabled
        };
        for (const f of ['timeoutMs', 'startupTimeoutMs', 'closeTimeoutMs']) {
            if (entry[f] !== undefined && entry[f] !== null && entry[f] !== '') draft[f] = entry[f];
        }
        const warnings = [];
        let headersRaw = {};
        let envRaw = {};

        if (t.transport === 'streamable-http') {
            const url = typeof entry.url === 'string' ? entry.url.trim() : '';
            if (!url) return { ...baseItem, ok: false, code: 'missing_url', error: 'http 类型缺少有效的 url' };
            draft.url = url;
            if (entry.headers !== undefined && !isPlainObject(entry.headers)) {
                return { ...baseItem, ok: false, code: 'invalid_headers', error: 'headers 必须是键值对象' };
            }
            headersRaw = entry.headers || {};
        } else {
            const command = typeof entry.command === 'string' ? entry.command.trim() : '';
            if (!command) return { ...baseItem, ok: false, code: 'invalid_command', error: 'stdio 类型缺少 command' };
            draft.command = command;
            if (Array.isArray(entry.args)) {
                draft.args = entry.args.map(a => (typeof a === 'string' ? a : String(a)));
            } else if (typeof entry.args === 'string' && entry.args.trim()) {
                draft.args = schema.normalizeArgs(entry.args);
                warnings.push('args 为字符串，已按逗号拆分为参数数组');
            } else {
                draft.args = [];
            }
            if (entry.cwd !== undefined && entry.cwd !== null) {
                if (typeof entry.cwd !== 'string') return { ...baseItem, ok: false, code: 'invalid_cwd', error: 'cwd 必须是字符串绝对路径' };
                draft.cwd = entry.cwd.trim();
            }
            if (entry.env !== undefined && !isPlainObject(entry.env)) {
                return { ...baseItem, ok: false, code: 'invalid_env', error: 'env 必须是键值对象' };
            }
            envRaw = entry.env || {};
        }

        const serverNameHint = entry.serverName && typeof entry.serverName === 'string' ? entry.serverName : key;
        return {
            ...baseItem,
            ok: true,
            transport: t.transport,
            draft,
            serverNameBase: schema.slugServerName(serverNameHint, 'server-' + (idx + 1)),
            headersRaw,
            envRaw,
            warnings
        };
    });

    return { ok: true, items };
}

function uniqueName(base, maxLen, isTaken) {
    const cleanBase = String(base || 'server');
    let candidate = cleanBase.slice(0, maxLen);
    let n = 2;
    while (isTaken(candidate)) {
        const suffix = '_' + n;
        candidate = cleanBase.slice(0, Math.max(1, maxLen - suffix.length)) + suffix;
        n++;
        if (n > 999) throw new Error('可用唯一名称数量耗尽');
    }
    return candidate;
}

function toEnvCredBase(key, index) {
    let s = String(key).replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '');
    if (!s) s = 'ENV_' + (index + 1);
    if (/^[0-9]/.test(s)) s = 'K_' + s;
    return s.slice(0, 48).toUpperCase();
}

function toHeaderCredBase(serverName, headerKey) {
    const left = String(serverName || 'mcp').replace(/[^A-Za-z0-9]/g, '_').toUpperCase() || 'MCP';
    const right = String(headerKey).replace(/[^A-Za-z0-9]/g, '_').toUpperCase() || 'HEADER';
    const joined = left.slice(0, 24) + '_' + right;
    return joined.replace(/^_+/, '').slice(0, 48) || 'MCP_HEADER';
}

// Assigns unique serverName and converts plaintext header/env values into
// ${credential:NAME} references + a `credentialValues` plaintext map (main-only).
// `credStore` = { hasCredential(name), resolveCredential(name) } injected by caller.
function prepareImportItems(items, existingServers, credStore) {
    const list = Array.isArray(items) ? items : [];
    const usedServerNames = new Set((existingServers || []).map(s => String(s && (s.serverName || s.name || '')).toLowerCase()));
    const usedCredNames = new Set();
    const hasStoredCred = credStore && typeof credStore.hasCredential === 'function' ? credStore.hasCredential : () => false;
    const readCred = credStore && typeof credStore.resolveCredential === 'function' ? credStore.resolveCredential : () => '';

    return list.map(item => {
        if (!item || !item.ok) return item;
        const serverName = uniqueName(item.serverNameBase || 'server', 32, name => usedServerNames.has(name.toLowerCase()));
        usedServerNames.add(serverName.toLowerCase());

        const outMap = {};
        const credentialValues = {};
        const credentialNames = [];
        const fieldErrors = [];
        let plainCount = 0;
        const sourceMap = item.transport === 'streamable-http' ? item.headersRaw : item.envRaw;
        const entries = Object.entries(sourceMap || {});
        if (entries.length > 64) {
            return { ...item, ok: false, serverName, code: 'too_many_secrets', error: (item.transport === 'streamable-http' ? 'headers' : 'env') + ' 最多 64 项' };
        }

        entries.forEach(([key, rawVal], index) => {
            if (typeof rawVal !== 'string' || !rawVal || rawVal.length > 4096 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(rawVal)) {
                fieldErrors.push(key + ' 的值必须是非空且不含控制字符的字符串（≤4096 字符）');
                return;
            }
            if (credentials.hasCredentialRef(rawVal)) {
                outMap[key] = rawVal;
                return;
            }
            // Plaintext secret: keep secrets out of server config by wrapping in a credential.
            plainCount++;
            let secretValue = rawVal;
            let wrap = name => credentials.credentialRef(name);
            if (item.transport === 'streamable-http') {
                const m = rawVal.match(/^Bearer\s+(.+)$/i);
                if (m && m[1].trim()) {
                    secretValue = m[1].trim();
                    wrap = name => 'Bearer ' + credentials.credentialRef(name);
                }
            }
            if (secretValue.length > 8192 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(secretValue)) {
                fieldErrors.push(key + ' 提取出的凭据含控制字符或超过 8192 字符');
                return;
            }
            const base = item.transport === 'streamable-http'
                ? toHeaderCredBase(item.serverNameBase || serverName, key)
                : toEnvCredBase(key, index);
            const credName = uniqueName(CRED_NAME_RE.test(base) ? base : 'MCP_KEY', 64, name => {
                if (usedCredNames.has(name)) return true;
                if (!hasStoredCred(name)) return false;
                // Reuse an existing credential with the exact same value (idempotent re-import).
                try { return readCred(name) !== secretValue; } catch (_) { return true; }
            });
            usedCredNames.add(credName);
            credentialValues[credName] = secretValue;
            credentialNames.push(credName);
            outMap[key] = wrap(credName);
        });

        if (fieldErrors.length) {
            return { ...item, ok: false, serverName, code: 'invalid_secret_map', error: fieldErrors.slice(0, 3).join('；') };
        }

        const draft = { ...item.draft, serverName };
        if (item.transport === 'streamable-http') draft.headers = outMap;
        else draft.env = outMap;

        return {
            ...item,
            serverName,
            draft,
            credentialValues,
            credentialNames,
            plaintextCount: plainCount
        };
    });
}

function toPublicImportPreview(items) {
    return (Array.isArray(items) ? items : []).map(item => {
        if (!item || !item.ok) {
            return { ok: false, name: item && item.name, key: item && item.key, code: item && item.code, error: item && item.error };
        }
        const d = item.draft || {};
        return {
            ok: true,
            name: item.name,
            key: item.key,
            serverName: item.serverName,
            transport: d.transport,
            ...(d.transport === 'streamable-http'
                ? { url: d.url, headerKeys: Object.keys(item.headersRaw || {}) }
                : { command: d.command, args: d.args || [], cwd: d.cwd || '', envKeys: Object.keys(item.envRaw || {}) }),
            enabled: d.enabled !== false,
            plaintextCount: item.plaintextCount || 0,
            credentialNames: Array.isArray(item.credentialNames) ? item.credentialNames : [],
            warnings: Array.isArray(item.warnings) ? item.warnings : []
        };
    });
}

module.exports = {
    MAX_JSON_CHARS,
    MAX_IMPORT_SERVERS,
    stripJsonCommentsAndTrailingCommas,
    parseMcpServersJson,
    prepareImportItems,
    toPublicImportPreview
};
