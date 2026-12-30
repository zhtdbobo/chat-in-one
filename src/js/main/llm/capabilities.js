// v2.3 M1: main-process model metadata resolution.
// Facts come from settings.providers[].allModels only. Underspecified means
// unknown: missing input modalities default to ['text']; capabilities are not
// filled in (in particular tools is NOT defaulted to true). The renderer's
// 125+ name library stays a UI suggestion only.
'use strict';

const MODALITIES = Object.freeze(['text', 'image', 'audio', 'video', 'file']);
const COMPAT_KEYS = Object.freeze([
    'maxTokensField', 'systemRole', 'requiresReasoningContentOnAssistantMessages',
    'requiresToolResultName', 'requiresAssistantAfterToolResult', 'requiresNonNullAssistantContent',
    'requiresThinkingAsText', 'supportsStrictTools', 'thinkingFormat'
]);
const MODEL_ENTRY_FIELDS = Object.freeze([
    'id', 'name',
    // v2.3 canonical fields
    'contextWindow', 'maxOutputTokens', 'inputModalities', 'reasoningEfforts', 'defaultEffort',
    'temperature', 'topP',
    'capabilities', 'compat', 'supportedParameters',
    // legacy / raw server metadata kept for the UI and backward compatibility
    'capabilitiesSource', 'contextWindowTokens', 'context_window', 'context_length', 'contextLength',
    'max_context_tokens', 'maxContextTokens', 'max_input_tokens', 'maxInputTokens', 'input_tokens', 'inputTokens',
    'max_output_tokens', 'max_completion_tokens', 'maxCompletionTokens', 'top_provider',
    'architecture', 'modalities', 'vision', 'parameters', 'parameter_schema', 'parameter_limits',
    'default_parameters', 'parameter_defaults', 'defaults', 'limits', 'supported_parameters'
]);
const MODEL_ENTRY_FIELD_SET = new Set(MODEL_ENTRY_FIELDS);
const MAX_CONTEXT_WINDOW = 100000000;

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function positiveInt(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return undefined;
    if (typeof value === 'string' && !value.trim()) return undefined;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return undefined;
    return Math.min(Math.floor(number), MAX_CONTEXT_WINDOW);
}

function firstPositive(values) {
    for (const value of values) {
        const number = positiveInt(value);
        if (number !== undefined) return number;
    }
    return undefined;
}

function boundedFloat(value, min, max) {
    if (typeof value !== 'number' && typeof value !== 'string') return undefined;
    if (typeof value === 'string' && !value.trim()) return undefined;
    const num = Number(value);
    if (!Number.isFinite(num) || num < min || num > max) return undefined;
    return num;
}

function normalizeModalities(value) {
    if (!Array.isArray(value)) return null;
    const list = [];
    for (const item of value) {
        const key = String(item == null ? '' : item).trim().toLowerCase();
        if (!key) continue;
        const known = MODALITIES.includes(key) ? key : (key === 'images' || key === 'vision' ? 'image' : key.slice(0, 20));
        if (!list.includes(known)) list.push(known);
    }
    return list.length ? list : null;
}

// Accepts the legacy server field names and returns the canonical
// inputModalities. `capabilities.vision === true` implies image input; an
// explicit false does not remove text.
function inputModalitiesOf(entry) {
    if (!isPlainObject(entry)) return ['text'];
    const declared = firstArray([
        entry.inputModalities,
        entry.architecture && entry.architecture.input_modalities,
        entry.input_modalities,
        entry.modalities && entry.modalities.input
    ]);
    if (declared) {
        const normalized = normalizeModalities(declared);
        if (normalized) return normalized;
    }
    const capabilities = entry.capabilities;
    if (Array.isArray(capabilities)) {
        const list = ['text'];
        if (capabilities.includes('vision') || capabilities.includes('image')) list.push('image');
        return list;
    }
    const vision = isPlainObject(capabilities) && typeof capabilities.vision === 'boolean'
        ? capabilities.vision
        : (typeof entry.vision === 'boolean' ? entry.vision : undefined);
    if (vision === true) return ['text', 'image'];
    return ['text'];
}

function firstArray(values) {
    for (const value of values) if (Array.isArray(value)) return value;
    return null;
}

function normalizeCompat(raw) {
    if (!isPlainObject(raw)) return {};
    const out = {};
    for (const key of COMPAT_KEYS) {
        if (raw[key] === undefined || raw[key] === null) continue;
        if (key === 'maxTokensField') {
            if (['max_tokens', 'max_completion_tokens', 'max_output_tokens'].includes(raw[key])) out[key] = raw[key];
        } else if (key === 'systemRole') {
            if (['system', 'developer'].includes(raw[key])) out[key] = raw[key];
        } else if (key === 'thinkingFormat') {
            if (typeof raw[key] === 'string' && /^[a-z0-9_-]{1,32}$/i.test(raw[key])) out[key] = raw[key];
        } else if (typeof raw[key] === 'boolean') {
            out[key] = raw[key];
        }
    }
    return out;
}

function normalizeReasoningEfforts(raw) {
    if (!isPlainObject(raw)) return {};
    const out = {};
    for (const [key, value] of Object.entries(raw).slice(0, 16)) {
        const name = String(key == null ? '' : key).trim();
        if (!/^[a-z0-9_-]{1,32}$/i.test(name)) continue;
        if (typeof value !== 'string') continue;
        out[name] = value.trim().slice(0, 80);
    }
    return out;
}

// Only declared capability booleans survive; unknown stays absent.
function normalizeCapabilities(raw, entry) {
    const out = {};
    const source = isPlainObject(raw) ? raw : {};
    for (const key of ['tools', 'vision', 'reasoning']) {
        if (typeof source[key] === 'boolean') out[key] = source[key];
    }
    if (out.vision === undefined && typeof entry.vision === 'boolean') out.vision = entry.vision;
    return out;
}

// Canonical model metadata used by the main process. Keeps only known fields
// and never invents facts that were not declared.
function normalizeModelInfo(entry, modelName) {
    const source = isPlainObject(entry) ? entry : {};
    const id = String(source.id || modelName || '').trim();
    const contextWindow = firstPositive([
        source.contextWindow, source.contextWindowTokens, source.context_window, source.context_length,
        source.contextLength, source.max_context_tokens, source.maxContextTokens, source.max_input_tokens,
        source.maxInputTokens, source.top_provider && source.top_provider.context_length
    ]);
    const maxOutputTokens = firstPositive([
        source.maxOutputTokens, source.max_output_tokens, source.max_completion_tokens,
        source.maxCompletionTokens, source.top_provider && source.top_provider.max_completion_tokens,
        source.limits && source.limits.max_output_tokens
    ]);
    const reasoningEfforts = normalizeReasoningEfforts(source.reasoningEfforts);
    const defaultEffort = typeof source.defaultEffort === 'string' && source.defaultEffort.trim()
        ? source.defaultEffort.trim().slice(0, 32) : undefined;
    const compat = normalizeCompat(source.compat);
    const capabilities = normalizeCapabilities(source.capabilities, source);
    const supportedParameters = Array.isArray(source.supportedParameters)
        ? source.supportedParameters.map(String).slice(0, 32)
        : (Array.isArray(source.supported_parameters) ? source.supported_parameters.map(String).slice(0, 32) : undefined);
    const temperature = boundedFloat(source.temperature, 0, 2);
    const topP = boundedFloat(source.topP, 0, 1);
    return {
        id,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(temperature !== undefined ? { temperature } : {}),
        ...(topP !== undefined ? { topP } : {}),
        inputModalities: inputModalitiesOf(source),
        reasoningEfforts,
        ...(defaultEffort ? { defaultEffort } : {}),
        compat,
        capabilities,
        ...(supportedParameters ? { supportedParameters } : {})
    };
}

function emptyModelInfo(modelName) {
    return {
        id: String(modelName || ''),
        inputModalities: ['text'],
        reasoningEfforts: {},
        compat: {},
        capabilities: {}
    };
}

function parseAllModels(provider) {
    const raw = provider && provider.allModels;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) return parsed;
        } catch (_) { /* legacy comma separated list */ }
        return raw.split(',').map(item => item.trim()).filter(Boolean);
    }
    return [];
}

function findModelEntry(provider, modelName) {
    const target = String(modelName || '').trim();
    if (!target) return null;
    for (const entry of parseAllModels(provider)) {
        if (typeof entry === 'string') {
            if (entry.trim() === target) return { id: target, name: target };
            continue;
        }
        if (!isPlainObject(entry)) continue;
        const id = String(entry.id || entry.name || entry.model || '').trim();
        if (id === target || String(entry.name || '').trim() === target) return entry;
    }
    return null;
}

// Settings.providers[].allModels entry whitelist (renderer save path). Known
// legacy + v2.3 fields survive; unknown renderer fields are dropped.
function whitelistModelEntry(raw) {
    if (typeof raw === 'string') {
        const id = raw.trim();
        return id ? { id, name: id } : null;
    }
    if (!isPlainObject(raw)) return null;
    const out = {};
    for (const key of MODEL_ENTRY_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(raw, key)) out[key] = raw[key];
    }
    if (typeof out.id !== 'string' || !out.id.trim()) {
        const fallback = typeof out.name === 'string' ? out.name.trim() : '';
        if (!fallback) return null;
        out.id = fallback;
    }
    out.id = out.id.trim().slice(0, 200);
    if (out.name === undefined) out.name = out.id;
    if (out.name !== undefined) out.name = String(out.name).trim().slice(0, 200) || out.id;
    for (const key of ['contextWindow', 'maxOutputTokens']) {
        if (out[key] !== undefined) {
            const number = positiveInt(out[key]);
            if (number !== undefined) out[key] = number; else delete out[key];
        }
    }
    if (out.temperature !== undefined) {
        const temp = boundedFloat(out.temperature, 0, 2);
        if (temp !== undefined) out.temperature = temp; else delete out.temperature;
    }
    if (out.topP !== undefined) {
        const topP = boundedFloat(out.topP, 0, 1);
        if (topP !== undefined) out.topP = topP; else delete out.topP;
    }
    if (out.inputModalities !== undefined) {
        const modalities = normalizeModalities(out.inputModalities);
        if (modalities) out.inputModalities = modalities; else delete out.inputModalities;
    }
    if (out.reasoningEfforts !== undefined) {
        const efforts = normalizeReasoningEfforts(out.reasoningEfforts);
        if (Object.keys(efforts).length) out.reasoningEfforts = efforts; else delete out.reasoningEfforts;
    }
    if (out.defaultEffort !== undefined && typeof out.defaultEffort !== 'string') delete out.defaultEffort;
    if (out.compat !== undefined) {
        const compat = normalizeCompat(out.compat);
        if (Object.keys(compat).length) out.compat = compat; else delete out.compat;
    }
    if (out.capabilities !== undefined) {
        if (!isPlainObject(out.capabilities)) delete out.capabilities;
        else {
            const caps = normalizeCapabilities(out.capabilities, out);
            if (Object.keys(caps).length) out.capabilities = caps; else delete out.capabilities;
        }
    }
    if (out.supportedParameters !== undefined && !Array.isArray(out.supportedParameters)) delete out.supportedParameters;
    return out;
}

// Returns a JSON string for allModels (the stored format) with every entry
// normalized; legacy entries stay in place (no fields renamed away).
function normalizeAllModels(raw) {
    let entries;
    if (Array.isArray(raw)) entries = raw;
    else if (typeof raw === 'string' && raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            entries = Array.isArray(parsed) ? parsed : raw.split(',');
        } catch (_) { entries = raw.split(','); }
    } else entries = [];
    const out = [];
    const seen = new Set();
    for (const entry of entries) {
        const normalized = whitelistModelEntry(entry);
        if (!normalized) continue;
        if (seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        out.push(normalized);
    }
    return JSON.stringify(out);
}

function resolveModelInfo(providerId, modelName, options = {}) {
    let provider = options.provider && isPlainObject(options.provider) ? options.provider : null;
    if (!provider) {
        try {
            const store = options.store || require('../store').getStore();
            const settings = store && typeof store.get === 'function' ? store.get('settings') : null;
            const providers = settings && Array.isArray(settings.providers) ? settings.providers : [];
            provider = providers.find(item => item && item.id === providerId) || null;
        } catch (_) { provider = null; }
    }
    const entry = findModelEntry(provider, modelName);
    const info = entry ? normalizeModelInfo(entry, modelName) : emptyModelInfo(modelName);
    // v2.3 M3: gateway compat switches may be declared on the provider and
    // overridden per model. Provider-level compat applies to every model of
    // that provider (still limited to the whitelist).
    const providerCompat = normalizeCompat(provider && provider.compat);
    if (Object.keys(providerCompat).length) {
        info.compat = { ...providerCompat, ...(info.compat || {}) };
    }
    return {
        providerId: String(providerId || ''),
        modelName: String(modelName || ''),
        found: !!entry,
        source: entry ? 'store' : 'default',
        ...info
    };
}

module.exports = {
    MODALITIES,
    COMPAT_KEYS,
    MODEL_ENTRY_FIELDS,
    MODEL_ENTRY_FIELD_SET,
    normalizeModalities,
    inputModalitiesOf,
    normalizeCompat,
    normalizeReasoningEfforts,
    normalizeCapabilities,
    normalizeModelInfo,
    parseAllModels,
    findModelEntry,
    whitelistModelEntry,
    normalizeAllModels,
    resolveModelInfo
};
