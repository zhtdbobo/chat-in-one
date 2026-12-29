// Pure helpers for choosing DSH ACP session model config options so external
// runs use DSH's configured default / logged-in account model instead of the
// ACP bundle's hardcoded `deepseek-official` API-key default.
'use strict';

function flattenAcpModelOptions(configOptions) {
    if (!Array.isArray(configOptions)) return null;
    const opt = configOptions.find(o => o && (o.category === 'model' || o.id === 'model'));
    if (!opt || !Array.isArray(opt.options)) return null;
    const items = [];
    const seen = new Set();
    for (const entry of opt.options) {
        if (!entry) continue;
        const children = Array.isArray(entry.options) ? entry.options : [entry];
        for (const child of children) {
            if (!child || child.value == null) continue;
            const value = String(child.value);
            if (seen.has(value)) continue;
            seen.add(value);
            items.push({ name: String(child.name || value), value });
        }
    }
    return items.length ? { configId: String(opt.id || 'model'), currentValue: opt.currentValue != null ? String(opt.currentValue) : '', items } : null;
}

function normalizeModelDefaultEntry(entry) {
    if (!entry || typeof entry !== 'object') return null;
    if (entry.id !== 'agent-default-model') return null;
    const src = entry.config && typeof entry.config === 'object' ? { ...entry, ...entry.config } : entry;
    if (typeof src.provider !== 'string' || typeof src.model !== 'string' || !src.provider || !src.model) return null;
    return { provider: src.provider, model: src.model, value: JSON.stringify([src.provider, src.model]) };
}

// Extract `- id: agent-default-model` provider/model lines from a Cordis YAML
// patch file text without a YAML dependency (ignores all other rows/secrets).
function parseDefaultModelFromPatchText(text) {
    const lines = String(text || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*-\s+id:\s*agent-default-model\s*$/.test(lines[i])) continue;
        let provider = '';
        let model = '';
        for (let j = i + 1; j < Math.min(lines.length, i + 16); j++) {
            const l = lines[j];
            if (/^\s*-\s+id:/.test(l)) break; // next row entry
            const pm = /^\s*provider:\s*(.+?)\s*$/.exec(l);
            const mm = /^\s*model:\s*(.+?)\s*$/.exec(l);
            if (pm) provider = pm[1].replace(/^['"]|['"]$/g, '').trim();
            if (mm) model = mm[1].replace(/^['"]|['"]$/g, '').trim();
            if (provider && model) break;
        }
        if (provider && model) return { provider, model, value: JSON.stringify([provider, model]) };
    }
    return null;
}

// Decides which model option to select right after session creation.
// - Honours DSH's own configured default if that route is available in ACP.
// - If ACP initial route is the bundle hardcoded official API default and DSH
//   has an account-route model available, prefer the account-route model.
// - Otherwise leaves currentValue untouched (never overrides explicit choice).
function chooseInitialAcpModel(configOptions, dshDefault) {
    const model = flattenAcpModelOptions(configOptions);
    if (!model) return null;
    const cur = model.currentValue;
    if (dshDefault && dshDefault.value && dshDefault.value !== cur) {
        const match = model.items.find(item => item.value === dshDefault.value);
        if (match) return { configId: model.configId, ...match, reason: 'dsh-config' };
    }
    const isOfficialDefault = /^\["deepseek-official"/.test(cur) || cur === 'deepseek-official';
    if (isOfficialDefault) {
        const accountItem = model.items.find(item => /account/i.test(item.value));
        if (accountItem && accountItem.value !== cur) return { configId: model.configId, ...accountItem, reason: 'account-route' };
    }
    return null;
}

// Fallback candidates after a missing-API-key prompt failure (ordered).
function buildModelRetryCandidates(configOptions, excludeValues = []) {
    const model = flattenAcpModelOptions(configOptions);
    if (!model) return [];
    const excluded = new Set(excludeValues.filter(Boolean));
    const distinct = model.items.filter(item => !excluded.has(item.value));
    return distinct.sort((a, b) => Number(/account/i.test(b.value)) - Number(/account/i.test(a.value))).slice(0, 3);
}

function isMissingApiKeyError(promptError) {
    if (!promptError) return false;
    const text = String(promptError.rpcMessage || promptError.message || '');
    return /no API key|missing[^\n]{0,30}api[ _-]?key|API key[^\n]{0,20}(missing|required|not found)|DEEPSEEK_API_KEY|auth_required|credential[^\n]{0,20}required/i.test(text);
}

module.exports = {
    flattenAcpModelOptions,
    normalizeModelDefaultEntry,
    parseDefaultModelFromPatchText,
    chooseInitialAcpModel,
    buildModelRetryCandidates,
    isMissingApiKeyError
};
