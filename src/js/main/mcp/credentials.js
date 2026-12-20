// v2.3 M2: main-process owned MCP credentials (architecture §4.3).
// Secrets live under the top-level store key `mcpCredentials`, encrypted with
// Electron safeStorage (`safe:v1:` prefix, same scheme as provider API keys).
// The renderer can only write (save/clear) and read reference names /
// configured flags — values never leave the main process.
'use strict';

const { getStore, protectApiKey, unprotectApiKey } = require('../store');

const CREDENTIAL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const CREDENTIAL_REF_RE = /\$\{credential:([A-Za-z_][A-Za-z0-9_]{0,63})\}/g;
const MAX_CREDENTIAL_VALUE_LENGTH = 8192;
const MAX_CREDENTIALS = 128;
const MAX_CREDENTIAL_MAP_ENTRIES = 64;

// V23-4: safeStorage must be available before a credential may be written.
// protectApiKey() silently returns the plaintext when safeStorage is not
// available, so saveCredentials refuses to store anything in that state.
function isSafeStorageAvailable() {
    try {
        const { safeStorage } = require('electron');
        return !!(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function'
            && safeStorage.isEncryptionAvailable() === true);
    } catch (_) {
        return false;
    }
}

function isValidCredentialName(name) {
    return typeof name === 'string' && CREDENTIAL_NAME_RE.test(name);
}

function credentialRef(name) {
    return '${credential:' + name + '}';
}

function extractCredentialRefs(text) {
    const out = [];
    if (typeof text !== 'string' || !text) return out;
    const re = new RegExp(CREDENTIAL_REF_RE.source, 'g');
    let match;
    while ((match = re.exec(text)) !== null) {
        if (!out.includes(match[1])) out.push(match[1]);
    }
    return out;
}

function hasCredentialRef(text) {
    return typeof text === 'string' && new RegExp(CREDENTIAL_REF_RE.source).test(text);
}

// All `${credential:NAME}` references in the fields that support templates.
function collectCredentialRefs(server) {
    const names = [];
    const add = text => {
        for (const name of extractCredentialRefs(text)) {
            if (!names.includes(name)) names.push(name);
        }
    };
    if (!server || typeof server !== 'object') return names;
    for (const key of ['command', 'cwd', 'url']) add(server[key]);
    if (Array.isArray(server.args)) for (const arg of server.args) add(String(arg == null ? '' : arg));
    if (server.env && typeof server.env === 'object' && !Array.isArray(server.env)) {
        for (const value of Object.values(server.env)) add(String(value == null ? '' : value));
    }
    if (server.headers && typeof server.headers === 'object' && !Array.isArray(server.headers)) {
        for (const value of Object.values(server.headers)) add(String(value == null ? '' : value));
    }
    return names;
}

function readCredentialMap() {
    let store = null;
    try { store = getStore(); } catch (_) { store = null; }
    const raw = store && typeof store.get === 'function' ? store.get('mcpCredentials') : null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [name, value] of Object.entries(raw)) {
        if (isValidCredentialName(name) && typeof value === 'string' && value) out[name] = value;
    }
    return out;
}

function writeCredentialMap(map) {
    let store = null;
    try { store = getStore(); } catch (_) { store = null; }
    if (!store || typeof store.set !== 'function') return false;
    store.set('mcpCredentials', map);
    return true;
}

function encryptValue(value) {
    return typeof protectApiKey === 'function' ? protectApiKey(String(value)) : String(value);
}

function decryptValue(stored) {
    if (typeof unprotectApiKey !== 'function') return String(stored || '');
    return unprotectApiKey(String(stored || ''));
}

function listCredentialNames() {
    return Object.keys(readCredentialMap());
}

function configuredNameSet() {
    return new Set(listCredentialNames());
}

function hasCredential(name) {
    if (!isValidCredentialName(name)) return false;
    return Object.prototype.hasOwnProperty.call(readCredentialMap(), name);
}

// Main-process only: decrypt and return a credential value. Never expose this
// result to the renderer.
function resolveCredential(name) {
    if (!isValidCredentialName(name)) return '';
    const map = readCredentialMap();
    if (!Object.prototype.hasOwnProperty.call(map, name)) return '';
    try {
        return decryptValue(map[name]);
    } catch (_) {
        return '';
    }
}

function validateCredentialValue(value) {
    if (typeof value !== 'string' || value.length === 0) {
        return { ok: false, code: 'invalid_credential', error: '凭据值不能为空' };
    }
    if (value.length > MAX_CREDENTIAL_VALUE_LENGTH) {
        return { ok: false, code: 'invalid_credential', error: '凭据值过长（上限 ' + MAX_CREDENTIAL_VALUE_LENGTH + ' 字符）' };
    }
    if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(value)) {
        return { ok: false, code: 'invalid_credential', error: '凭据值不能包含控制字符或换行' };
    }
    return { ok: true };
}

// Validate a `{ NAME: value }` credential write payload without storing it.
function validateCredentialsMap(map) {
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
        return { ok: false, code: 'invalid_credential', error: '凭据格式无效' };
    }
    const entries = Object.entries(map);
    if (entries.length > MAX_CREDENTIAL_MAP_ENTRIES) {
        return { ok: false, code: 'invalid_credential', error: '一次最多保存 ' + MAX_CREDENTIAL_MAP_ENTRIES + ' 个凭据' };
    }
    const normalized = {};
    for (const [name, value] of entries) {
        if (!isValidCredentialName(name)) {
            return { ok: false, code: 'invalid_credential_name', error: '凭据名需为 1–64 位字母、数字或下划线，且以字母或下划线开头' };
        }
        const checked = validateCredentialValue(value);
        if (!checked.ok) return { ...checked, error: checked.error + '（' + name + '）' };
        normalized[name] = value;
    }
    return { ok: true, credentials: normalized };
}

function saveCredentials(map) {
    const checked = validateCredentialsMap(map);
    if (!checked.ok) return checked;
    const names = Object.keys(checked.credentials);
    if (!names.length) return { ok: true, names: [] };
    // V23-4: fail closed — never write plaintext MCP credentials to disk.
    if (!isSafeStorageAvailable()) {
        return { ok: false, code: 'MCP_CREDENTIALS_UNAVAILABLE', error: 'safeStorage 不可用，无法加密保存 MCP 凭据（未写入）' };
    }
    const existing = readCredentialMap();
    if (Object.keys(existing).length + names.length > MAX_CREDENTIALS) {
        return { ok: false, code: 'invalid_credential', error: '凭据数量超过上限（' + MAX_CREDENTIALS + '）' };
    }
    for (const name of names) {
        const encrypted = encryptValue(checked.credentials[name]);
        if (typeof encrypted !== 'string' || !encrypted.startsWith('safe:v1:')) {
            return { ok: false, code: 'MCP_CREDENTIALS_UNAVAILABLE', error: 'safeStorage 加密失败，MCP 凭据未写入' };
        }
        existing[name] = encrypted;
    }
    if (!writeCredentialMap(existing)) {
        return { ok: false, code: 'mcp_credentials_unavailable', error: '无法写入 MCP 凭据存储' };
    }
    return { ok: true, names };
}

function saveCredential(name, value) {
    return saveCredentials({ [name]: value });
}

function clearCredential(name) {
    if (!isValidCredentialName(name)) {
        return { ok: false, code: 'invalid_credential_name', error: '凭据名无效' };
    }
    const existing = readCredentialMap();
    if (!Object.prototype.hasOwnProperty.call(existing, name)) {
        return { ok: true, removed: false };
    }
    delete existing[name];
    if (!writeCredentialMap(existing)) {
        return { ok: false, code: 'mcp_credentials_unavailable', error: '无法写入 MCP 凭据存储' };
    }
    return { ok: true, removed: true };
}

function missingRefs(server) {
    return collectCredentialRefs(server).filter(name => !hasCredential(name));
}

function expandTemplateString(text, resolveFn) {
    if (typeof text !== 'string' || text.indexOf('${credential:') === -1) {
        return { value: text, missing: [], secrets: [] };
    }
    const missing = new Set();
    const secrets = new Set();
    const re = new RegExp(CREDENTIAL_REF_RE.source, 'g');
    const value = text.replace(re, (whole, name) => {
        let resolved = '';
        try { resolved = resolveFn(name); } catch (_) { resolved = ''; }
        if (resolved == null || resolved === '') {
            missing.add(name);
            return whole;
        }
        secrets.add(String(resolved));
        return String(resolved);
    });
    return { value, missing: Array.from(missing), secrets: Array.from(secrets) };
}

// Resolve `${credential:NAME}` in command/args/cwd/url/env/headers at connect
// time. Missing credentials return a structured error (server status becomes
// `waiting-credentials`; other servers continue).
function expandServerTemplates(server, options = {}) {
    if (!server || typeof server !== 'object') {
        return { ok: false, code: 'MCP_SERVER_UNAVAILABLE', error: 'MCP 服务器配置无效' };
    }
    const resolveFn = typeof options.resolve === 'function' ? options.resolve : resolveCredential;
    const missing = new Set();
    const secrets = new Set();
    const expand = text => {
        const result = expandTemplateString(text, resolveFn);
        for (const name of result.missing) missing.add(name);
        for (const secret of result.secrets) secrets.add(secret);
        return result.value;
    };
    const expanded = { ...server };
    for (const key of ['command', 'cwd', 'url']) {
        if (typeof expanded[key] === 'string') expanded[key] = expand(expanded[key]);
    }
    expanded.args = Array.isArray(server.args) ? server.args.map(arg => expand(String(arg == null ? '' : arg))) : [];
    expanded.env = {};
    if (server.env && typeof server.env === 'object' && !Array.isArray(server.env)) {
        for (const [key, value] of Object.entries(server.env)) {
            expanded.env[key] = expand(String(value == null ? '' : value));
        }
    }
    expanded.headers = {};
    if (server.headers && typeof server.headers === 'object' && !Array.isArray(server.headers)) {
        for (const [key, value] of Object.entries(server.headers)) {
            expanded.headers[key] = expand(String(value == null ? '' : value));
        }
    }
    if (missing.size) {
        const names = Array.from(missing);
        return {
            ok: false,
            code: 'MCP_CREDENTIALS_UNAVAILABLE',
            missing: names,
            error: '缺少凭据：' + names.join('、')
        };
    }
    return { ok: true, server: expanded, secrets: Array.from(secrets) };
}

module.exports = {
    CREDENTIAL_NAME_RE,
    CREDENTIAL_REF_RE,
    MAX_CREDENTIAL_VALUE_LENGTH,
    MAX_CREDENTIALS,
    MAX_CREDENTIAL_MAP_ENTRIES,
    isSafeStorageAvailable,
    isValidCredentialName,
    credentialRef,
    extractCredentialRefs,
    hasCredentialRef,
    collectCredentialRefs,
    listCredentialNames,
    configuredNameSet,
    hasCredential,
    resolveCredential,
    validateCredentialValue,
    validateCredentialsMap,
    saveCredentials,
    saveCredential,
    clearCredential,
    missingRefs,
    expandTemplateString,
    expandServerTemplates
};
