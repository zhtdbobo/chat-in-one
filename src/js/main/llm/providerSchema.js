// v2.1.1 S1: provider profile field whitelist and normalisation.
// Only declared fields survive save-settings; unknown renderer fields are dropped.
'use strict';

const PROVIDER_PROTOCOLS = Object.freeze(['openai-completions']);
const PROVIDER_FIELDS = Object.freeze([
    'id', 'name', 'endpoint', 'apiKey', 'protocol',
    'allModels', 'visibleModels', 'models', 'compat', 'defaults'
]);
const PROVIDER_FIELD_SET = new Set(PROVIDER_FIELDS);
const MAX_NAME_LENGTH = 80;
const MAX_ID_LENGTH = 128;

function capabilitiesModule() {
    // Lazy require: capabilities.js is independent, but keeping this lazy
    // avoids any module-load cycle if the whitelist is required very early.
    return require('./capabilities');
}

function hasControlChars(value) {
    return /[\u0000-\u001f\u007f\u2028\u2029]/.test(String(value));
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isJsonish(value) {
    try { JSON.stringify(value); return true; } catch (_) { return false; }
}

// Sanitize one provider object. Returns {ok:true, provider, droppedFields}.
// Unknown fields are dropped (never persisted); bad declared values are rejected.
function sanitizeProvider(raw) {
    if (!isPlainObject(raw)) return { ok: false, code: 'invalid_provider', error: '服务商配置格式无效' };
    // v2.1.1 security (V211-B2): apiKeyEnv is not a renderer-writable
    // credential reference; env-backed credentials are deferred to v2.2.
    if (Object.prototype.hasOwnProperty.call(raw, 'apiKeyEnv') && raw.apiKeyEnv !== '' && raw.apiKeyEnv != null) {
        return { ok: false, code: 'api_key_env_forbidden', error: 'apiKeyEnv 暂不支持：v2.1.1 仅接受本机保存的 API Key' };
    }
    const droppedFields = Object.keys(raw).filter(key => !PROVIDER_FIELD_SET.has(key));
    const out = {};
    for (const key of PROVIDER_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(raw, key)) out[key] = raw[key];
    }

    if (typeof out.id !== 'string' || !out.id.trim() || out.id.length > MAX_ID_LENGTH || hasControlChars(out.id)) {
        return { ok: false, code: 'invalid_provider_id', error: '服务商 id 无效' };
    }
    out.id = out.id.trim();

    if (typeof out.name !== 'string' || !out.name.trim() || out.name.trim().length > MAX_NAME_LENGTH || hasControlChars(out.name)) {
        return { ok: false, code: 'invalid_provider_name', error: '服务商名称需为 1–80 个字符，且不能包含控制字符' };
    }
    out.name = out.name.trim();

    if (out.protocol !== undefined && out.protocol !== null && out.protocol !== '') {
        if (typeof out.protocol !== 'string' || !PROVIDER_PROTOCOLS.includes(out.protocol)) {
            return { ok: false, code: 'invalid_protocol', error: '不支持的 API 协议（v2.1 仅支持 openai-completions）' };
        }
    } else {
        delete out.protocol;
    }

    if (out.endpoint !== undefined && out.endpoint !== null && out.endpoint !== '') {
        if (typeof out.endpoint !== 'string' || out.endpoint.length > 4096) {
            return { ok: false, code: 'invalid_endpoint', error: 'Invalid API endpoint' };
        }
        out.endpoint = out.endpoint.trim();
    }

    if (out.apiKey !== undefined && typeof out.apiKey !== 'string') {
        return { ok: false, code: 'invalid_api_key', error: 'API Key 必须是字符串' };
    }

    for (const field of ['allModels', 'visibleModels', 'models']) {
        if (out[field] === undefined) continue;
        if (typeof out[field] === 'string') {
            if (out[field].length > 5 * 1024 * 1024) return { ok: false, code: 'invalid_provider', error: field + ' 过大' };
        } else if (Array.isArray(out[field])) {
            if (!isJsonish(out[field])) return { ok: false, code: 'invalid_provider', error: field + ' 无效' };
            if (field === 'visibleModels') out[field] = out[field].map(String).join(', ');
            // v2.3 M1: allModels may arrive as an array (e.g. a renderer
            // round-trip); store the canonical JSON string with only the
            // declared model fields (unknown renderer fields dropped).
            if (field === 'allModels') out[field] = capabilitiesModule().normalizeAllModels(out[field]);
        } else {
            return { ok: false, code: 'invalid_provider', error: field + ' 无效' };
        }
    }
    // v2.3 M1: a string allModels is normalized through the model-entry
    // whitelist as well (keeps legacy fields, drops unknown ones, canonical
    // JSON string). Empty strings stay empty.
    if (typeof out.allModels === 'string' && out.allModels.trim()) {
        try { out.allModels = capabilitiesModule().normalizeAllModels(out.allModels); }
        catch (_) { /* keep the raw string when normalization fails */ }
    }
    for (const field of ['compat', 'defaults']) {
        if (out[field] === undefined) continue;
        if (!isPlainObject(out[field]) || !isJsonish(out[field])) {
            return { ok: false, code: 'invalid_provider', error: field + ' 必须是对象' };
        }
    }
    return { ok: true, provider: out, droppedFields };
}

function sanitizeProviders(list) {
    if (!Array.isArray(list)) return { ok: false, code: 'invalid_provider', error: 'providers 必须是数组' };
    const seen = new Set();
    const providers = [];
    const droppedFields = [];
    for (const raw of list) {
        const result = sanitizeProvider(raw);
        if (!result.ok) return result;
        if (seen.has(result.provider.id)) {
            return { ok: false, code: 'duplicate_provider_id', error: '服务商 id 重复：' + result.provider.id };
        }
        seen.add(result.provider.id);
        providers.push(result.provider);
        if (result.droppedFields.length) droppedFields.push(...result.droppedFields);
    }
    return { ok: true, providers, droppedFields };
}

// Redact known secret strings from error text/logs. Covers raw, URL-encoded,
// URLSearchParams (+ for spaces) and JSON-escaped variants; longest first.
// Default minimum length 4 avoids mangling ordinary words; callers that hold
// real credentials (MCP, G4) can pass { minLength: 1 }.
function redactSecrets(text, secrets = [], options = {}) {
    let out = String(text == null ? '' : text);
    const requestedMin = Number(options && options.minLength);
    const minLength = Number.isFinite(requestedMin) && requestedMin >= 0 ? Math.floor(requestedMin) : 4;
    const values = Array.from(new Set((Array.isArray(secrets) ? secrets : [secrets]).filter(Boolean).map(String)))
        .filter(secret => secret.length >= Math.max(1, minLength));
    if (!values.length || !out) return out;
    const variants = new Set();
    for (const secret of values) {
        variants.add(secret);
        try {
            const encoded = encodeURIComponent(secret);
            variants.add(encoded);
            variants.add(encoded.replace(/%20/g, '+'));
        } catch (_) { /* ignore */ }
        try {
            const json = JSON.stringify(secret);
            if (typeof json === 'string' && json.length >= 2) variants.add(json.slice(1, -1));
        } catch (_) { /* ignore */ }
        try {
            const form = new URLSearchParams();
            form.set('k', secret);
            variants.add(form.toString().slice(2));
        } catch (_) { /* ignore */ }
    }
    for (const variant of Array.from(variants).filter(Boolean).sort((a, b) => b.length - a.length)) {
        out = out.split(variant).join('[redacted]');
    }
    return out;
}

module.exports = {
    PROVIDER_PROTOCOLS,
    PROVIDER_FIELDS,
    MAX_NAME_LENGTH,
    sanitizeProvider,
    sanitizeProviders,
    redactSecrets
};
