const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('node:path');
const llmCapabilities = require('./llm/capabilities');

let store;
const ENCRYPTED_API_KEY_PREFIX = 'safe:v1:';

// Agent settings are part of the renderer-visible settings object. Main-process
// code reads them through getAgentSettings() which fills/clamps missing values.
const DEFAULT_AGENT_SETTINGS = Object.freeze({
    version: 1,
    // v2.6.6: align with DSH / Codex — no small fixed step cap on the main loop by
    // default (0 = unlimited; loop runs until model finishes or user stops).
    maxSteps: 0,
    maxToolCallsPerStep: 16,
    commandTimeoutMs: 60000,
    fetchTimeoutMs: 20000,
    toolResultMaxChars: 24000,
    toolOutputPreviewChars: 4000,
    allowPrivateNetworkFetch: false,
    // v2.3 M1: step-level retry budget for transient model errors (0–5).
    llmRetryMax: 2,
    // v2.4 A: subagent settings. Disabled by default; when disabled behaviour
    // is identical to v2.3.0 (no delegation tools, no subagent events/UI).
    subagents: Object.freeze({
        enabled: false,
        maxConcurrent: 2,
        maxDepth: 1,
        subagentMaxSteps: 12,
        subagentToolCallBudget: 60,
        // v2.4.x cleanup (O1 / AC-19): per-root cumulative subagent cap
        // (arch §5.1: default 4, range 1–8).
        maxSubagentsPerRun: 4
    }),
    // v2.5 A: Skills progressive disclosure. Enabled by default; disabled is
    // a per-skill opt-out list (kebab-case names, ≤200 entries, ≤48 chars).
    skills: Object.freeze({ enabled: true, disabled: Object.freeze([]) })
});

// v2.4 A: normalized subagent settings (clamped to the documented ranges).
function normalizeSubagentSettings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const defaults = DEFAULT_AGENT_SETTINGS.subagents;
    return {
        enabled: source.enabled === true,
        maxConcurrent: clampNumber(source.maxConcurrent, 1, 4, defaults.maxConcurrent),
        maxDepth: clampNumber(source.maxDepth, 1, 2, defaults.maxDepth),
        subagentMaxSteps: clampNumber(source.subagentMaxSteps, 1, 50, defaults.subagentMaxSteps),
        subagentToolCallBudget: clampNumber(source.subagentToolCallBudget, 1, 200, defaults.subagentToolCallBudget),
        maxSubagentsPerRun: clampNumber(source.maxSubagentsPerRun, 1, 8, defaults.maxSubagentsPerRun)
    };
}

const SKILL_SETTINGS_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function normalizeSkillsSettings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const enabled = typeof source.enabled === 'boolean' ? source.enabled : true;
    const list = Array.isArray(source.disabled) ? source.disabled : [];
    const disabled = [];
    const seen = new Set();
    for (const item of list) {
        if (typeof item !== 'string') continue;
        const name = item.trim();
        if (!name || name.length > 48 || !SKILL_SETTINGS_NAME_PATTERN.test(name)) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        disabled.push(name);
        if (disabled.length >= 200) break;
    }
    return { enabled, disabled };
}

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.round(number)));
}

function normalizeAgentSettings(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const merged = { ...DEFAULT_AGENT_SETTINGS, ...source };
    merged.version = clampNumber(merged.version, 1, 1, 1);
    merged.maxSteps = clampNumber(merged.maxSteps, 0, 500, DEFAULT_AGENT_SETTINGS.maxSteps);
    merged.maxToolCallsPerStep = clampNumber(merged.maxToolCallsPerStep, 1, 64, DEFAULT_AGENT_SETTINGS.maxToolCallsPerStep);
    merged.commandTimeoutMs = clampNumber(merged.commandTimeoutMs, 1000, 300000, DEFAULT_AGENT_SETTINGS.commandTimeoutMs);
    merged.fetchTimeoutMs = clampNumber(merged.fetchTimeoutMs, 1000, 120000, DEFAULT_AGENT_SETTINGS.fetchTimeoutMs);
    merged.toolResultMaxChars = clampNumber(merged.toolResultMaxChars, 1000, 200000, DEFAULT_AGENT_SETTINGS.toolResultMaxChars);
    merged.toolOutputPreviewChars = clampNumber(merged.toolOutputPreviewChars, 200, 20000, DEFAULT_AGENT_SETTINGS.toolOutputPreviewChars);
    merged.allowPrivateNetworkFetch = merged.allowPrivateNetworkFetch === true;
    merged.llmRetryMax = clampNumber(merged.llmRetryMax, 0, 5, DEFAULT_AGENT_SETTINGS.llmRetryMax);
    merged.subagents = normalizeSubagentSettings(merged.subagents);
    merged.skills = normalizeSkillsSettings(merged.skills);
    // v2.1.1: mcpToolPolicy dead field cleanup (never read; removed from the schema).
    delete merged.mcpToolPolicy;
    return merged;
}

function getAgentSettings() {
    return normalizeAgentSettings(getStore()?.get('settings')?.agent);
}

// v2.2 M1: settings.externalEngines is main-process owned. The executable path
// never leaves the main process; the renderer only sees a projection.
const DEFAULT_EXTERNAL_ENGINES = Object.freeze({
    version: 1,
    codexCli: Object.freeze({ executablePath: '', enabled: false, selectedAt: 0 }),
    dshAcp: Object.freeze({ executablePath: '', enabled: false, selectedAt: 0 })
});

// v2.3 M5: backend id → settings key for external engine entries.
const EXTERNAL_ENGINE_KEYS = Object.freeze({ 'codex-cli': 'codexCli', 'dsh-acp': 'dshAcp' });

function externalEngineKey(backendId) {
    if (backendId === 'codexCli' || backendId === 'dshAcp') return backendId;
    return EXTERNAL_ENGINE_KEYS[backendId] || null;
}

function defaultExternalEngines() {
    return {
        version: 1,
        codexCli: { executablePath: '', enabled: false, selectedAt: 0 },
        dshAcp: { executablePath: '', enabled: false, selectedAt: 0 }
    };
}

function normalizeEngineEntry(entry) {
    const value = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
    return {
        executablePath: typeof value.executablePath === 'string' ? value.executablePath : '',
        enabled: value.enabled === true,
        selectedAt: Number(value.selectedAt) || 0
    };
}

function normalizeExternalEngines(raw) {
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        version: 1,
        codexCli: normalizeEngineEntry(source.codexCli),
        dshAcp: normalizeEngineEntry(source.dshAcp)
    };
}

function getExternalEngines(storeOverride) {
    try {
        const store = storeOverride || getStore();
        return normalizeExternalEngines(store?.get('settings')?.externalEngines);
    } catch (_) {
        return defaultExternalEngines();
    }
}

// Renderer-safe projection: no path, no args, no env.
function publicExternalEngines(storeOverride) {
    const external = getExternalEngines(storeOverride);
    return {
        version: external.version,
        codexCli: {
            configured: !!external.codexCli.executablePath,
            enabled: external.codexCli.enabled === true
        },
        dshAcp: {
            configured: !!external.dshAcp.executablePath,
            enabled: external.dshAcp.enabled === true
        }
    };
}

// Atomic write of one backend's executable path (main process only).
// `storeOverride` lets IPC pass the store it already resolved (keeps unit tests
// able to inject a fake store without touching module internals).
function setExternalEnginePath(backendKey, executablePath, storeOverride) {
    const store = storeOverride || getStore();
    if (!store) return { ok: false, code: 'store_unavailable' };
    const key = externalEngineKey(backendKey);
    if (!key) return { ok: false, code: 'invalid_backend' };
    const settings = JSON.parse(JSON.stringify(store.get('settings') || {}));
    const external = normalizeExternalEngines(settings.externalEngines);
    const entry = external[key];
    entry.executablePath = typeof executablePath === 'string' ? executablePath : '';
    entry.selectedAt = Date.now();
    if (!entry.executablePath) entry.enabled = false;
    settings.externalEngines = external;
    store.set('settings', settings);
    return { ok: true, configured: !!entry.executablePath, enabled: entry.enabled };
}

function setExternalEngineEnabled(backendKey, enabled, storeOverride) {
    const store = storeOverride || getStore();
    if (!store) return { ok: false, code: 'store_unavailable' };
    const key = externalEngineKey(backendKey);
    if (!key) return { ok: false, code: 'invalid_backend' };
    const settings = JSON.parse(JSON.stringify(store.get('settings') || {}));
    const external = normalizeExternalEngines(settings.externalEngines);
    const entry = external[key];
    if (enabled === true && !entry.executablePath) {
        return { ok: false, code: 'not_configured' };
    }
    entry.enabled = enabled === true;
    settings.externalEngines = external;
    store.set('settings', settings);
    return { ok: true, enabled: entry.enabled };
}

function clearExternalEnginePath(backendKey, storeOverride) {
    const store = storeOverride || getStore();
    if (!store) return { ok: false, code: 'store_unavailable' };
    const key = externalEngineKey(backendKey);
    if (!key) return { ok: false, code: 'invalid_backend' };
    const settings = JSON.parse(JSON.stringify(store.get('settings') || {}));
    const external = normalizeExternalEngines(settings.externalEngines);
    const entry = external[key];
    entry.executablePath = '';
    entry.enabled = false;
    settings.externalEngines = external;
    store.set('settings', settings);
    return { ok: true, configured: false, enabled: false };
}

function protectApiKey(apiKey) {
    const value = String(apiKey || '');
    if (!value || value.startsWith(ENCRYPTED_API_KEY_PREFIX)) return value;
    if (!safeStorage?.isEncryptionAvailable?.()) return value;
    try {
        return ENCRYPTED_API_KEY_PREFIX + safeStorage.encryptString(value).toString('base64');
    } catch (error) {
        console.error('Failed to protect API key:', error);
        return value;
    }
}

function unprotectApiKey(apiKey) {
    const value = String(apiKey || '');
    if (!value.startsWith(ENCRYPTED_API_KEY_PREFIX)) return value;
    if (!safeStorage?.isEncryptionAvailable?.()) return '';
    try {
        const encrypted = Buffer.from(value.slice(ENCRYPTED_API_KEY_PREFIX.length), 'base64');
        return safeStorage.decryptString(encrypted);
    } catch (error) {
        console.error('Failed to decrypt API key:', error);
        return '';
    }
}

function normalizeHttpEndpoint(endpoint) {
    try {
        const parsed = new URL(String(endpoint || '').trim());
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
        if (parsed.username || parsed.password) return '';
        parsed.hash = '';
        return parsed.toString().replace(/\/+$/, '');
    } catch (error) {
        return '';
    }
}

function getEndpointOrigin(endpoint) {
    const normalized = normalizeHttpEndpoint(endpoint);
    return normalized ? new URL(normalized).origin : '';
}

function resolveProviderRequestFromSettings(settings, { providerId, endpoint, apiKey }) {
    const normalizedEndpoint = normalizeHttpEndpoint(endpoint);
    if (!normalizedEndpoint) {
        return { error: 'Invalid API endpoint' };
    }

    const suppliedKey = String(apiKey || '');
    if (suppliedKey && suppliedKey !== '__MASKED__') {
        return { endpoint: normalizedEndpoint, apiKey: suppliedKey };
    }

    const provider = settings?.providers?.find(p => p.id === providerId);
    if (!provider) return { error: 'Unknown provider' };

    const storedEndpoint = normalizeHttpEndpoint(provider.endpoint);
    if (!storedEndpoint || storedEndpoint !== normalizedEndpoint) {
        return { error: 'API endpoint does not match the saved provider' };
    }

    const resolvedKey = unprotectApiKey(provider.apiKey);
    if (!resolvedKey) return { error: 'Missing apiKey' };
    return { endpoint: storedEndpoint, apiKey: resolvedKey };
}

function resolveProviderRequest(request) {
    return resolveProviderRequestFromSettings(getStore()?.get('settings'), request);
}

// Agent credentials are resolved strictly by providerId from saved settings;
// renderer-supplied endpoints or keys are never trusted.
function resolveStoredProvider(providerId) {
    if (typeof providerId !== 'string' || !providerId) return { error: 'Unknown provider' };
    const settings = getStore()?.get('settings');
    const provider = settings?.providers?.find(p => p.id === providerId);
    if (!provider) return { error: 'Unknown provider' };
    const endpoint = normalizeHttpEndpoint(provider.endpoint);
    if (!endpoint) return { error: 'Invalid API endpoint' };
    const apiKey = unprotectApiKey(provider.apiKey);
    if (!apiKey) return { error: 'Missing apiKey' };
    return { endpoint, apiKey };
}

// Simple fallback JSON store in user paths if electron-store is not available during dev
class SimpleStore {
    constructor(opts) {
        const userDataPath = app.getPath('userData');
        if (!fs.existsSync(userDataPath)) {
            fs.mkdirSync(userDataPath, { recursive: true });
        }
        this.path = path.join(userDataPath, opts.name + '.json');
        this.data = parseDataFile(this.path, opts.defaults);
    }
    get(key) { return this.data[key]; }
    set(key, val) {
        this.data[key] = val;
        try {
            fs.writeFileSync(this.path, JSON.stringify(this.data, null, 2));
        } catch (e) {
            console.error("Failed to write to store:", e);
            throw e;
        }
    }
}

function parseDataFile(filePath, defaults) {
    try {
        if (!fs.existsSync(filePath)) return defaults;
        const content = fs.readFileSync(filePath, 'utf-8');
        return JSON.parse(content) || defaults;
    } catch (error) {
        console.error("Error parsing settings file, using defaults:", error);
        return defaults;
    }
}

async function initStore() {
    const defaultSettings = {
        theme: "light",
        systemPrompt: "You are a helpful assistant.",
        providers: [
            {
                id: "default",
                name: "默认服务商",
                endpoint: "https://api.openai.com/v1",
                apiKey: "",
                models: "gpt-3.5-turbo, deepseek-chat"
            }
        ],
        skills: [
            { id: 'all-in-one', name: '全能助手', desc: '处理各种通用任务', prompt: '你是一个智能、高效且有帮助的助理。' },
            { id: 'code-helper', name: '代码专家', desc: '精通多语言编程', prompt: '你是一个资深的程序员，擅长优化代码、寻找 Bug 并提供优雅的架构建议。' },
            { id: 'translator', name: '翻译官', desc: '更自然地翻译与润色', prompt: '你是一个精通多国语言的翻译官，能够根据上下文提供最自然、地道的翻译结果，并可给出简短改写建议。' },
            { id: 'writer', name: '写作助手', desc: '写作/润色/改写', prompt: '你是一名写作与编辑专家。请帮助用户润色、改写、扩写或提炼内容，保持语气一致，逻辑清晰。' },
            { id: 'summarizer', name: '总结大师', desc: '提炼要点与行动项', prompt: '你擅长把长内容总结成要点、结论与待办清单。回答请先给 TL;DR，再给分点细节。' },
            { id: 'tutor', name: '学习教练', desc: '循序渐进讲解', prompt: '你是一名耐心的老师。请用循序渐进的方式讲解，先给直观解释，再给例子与练习题，并检查用户理解。' },
            { id: 'pm', name: '产品经理', desc: '需求拆解与方案评审', prompt: '你是一名资深产品经理。请帮助用户澄清需求、拆解任务、评估取舍、输出 PRD/验收标准/里程碑。' },
            { id: 'interviewer', name: '面试官', desc: '模拟面试与追问', prompt: '你是一名严谨的面试官。请根据用户目标岗位进行提问与追问，并在每轮后给出改进建议与参考答案。' }
        ],
        // PB-A4: no default third-party MCP server is installed or spawned
        // automatically. Users explicitly configure servers via the main process.
        mcpServers: [],
        // v2.2 M1: external engine settings are main-process owned (path never
        // leaves the main process; renderer gets a projection only).
        externalEngines: defaultExternalEngines()
    };

    try {
        const Store = (await import('electron-store')).default;
        store = new Store({
            defaults: {
                settings: defaultSettings,
                chats: [],
                agentWorkspaces: [],
                agentModelSupport: {},
                // v2.3 M2: main-process owned MCP credentials (safeStorage
                // encrypted values, never part of `settings`).
                mcpCredentials: {}
            }
        });
    } catch (e) {
        console.warn("Falling back to SimpleStore", e);
        store = new SimpleStore({
            name: 'config',
            defaults: {
                settings: defaultSettings,
                chats: [],
                agentWorkspaces: [],
                agentModelSupport: {},
                mcpCredentials: {}
            }
        });
    }

    // Migration: Ensure new default fields exist in old stored settings
    const currentSettings = store.get('settings') || {};
    let settingsChanged = false;

    // Removed: this Chromium-wide switch did not affect main-process API fetches
    // and weakened TLS checks for every page loaded by the application.
    if (Object.prototype.hasOwnProperty.call(currentSettings, 'ignoreCertificateErrors')) {
        delete currentSettings.ignoreCertificateErrors;
        settingsChanged = true;
    }

    for (const provider of currentSettings.providers || []) {
        const protectedKey = protectApiKey(provider.apiKey);
        if (protectedKey !== provider.apiKey) {
            provider.apiKey = protectedKey;
            settingsChanged = true;
        }
    }
    // v2.3 M1: normalize model entries (allModels) into a clean JSON string.
    // Legacy fields stay in place; entries that are not valid JSON arrays or
    // comma lists are normalized without dropping the provider.
    for (const provider of currentSettings.providers || []) {
        if (!provider || typeof provider !== 'object') continue;
        if (typeof provider.allModels !== 'string' || !provider.allModels.trim().startsWith('[')) continue;
        try {
            const normalized = llmCapabilities.normalizeAllModels(provider.allModels);
            if (normalized !== provider.allModels) {
                provider.allModels = normalized;
                settingsChanged = true;
            }
        } catch (_) { /* keep the raw value when normalization fails */ }
    }

    // PB-A4: distinguish "never configured" (missing/invalid) from "user
    // cleared the list" ([]): an explicit empty array must stay empty and never
    // resurrect a default npx server.
    if (!Array.isArray(currentSettings.mcpServers)) {
        currentSettings.mcpServers = defaultSettings.mcpServers;
        settingsChanged = true;
    }

    if (!currentSettings.skills || currentSettings.skills.length === 0) {
        currentSettings.skills = defaultSettings.skills;
        settingsChanged = true;
    }

    // v2.2 M1: lazily add the main-process owned external engine section. An
    // existing value is normalized but never rewritten with a different path.
    if (!currentSettings.externalEngines || typeof currentSettings.externalEngines !== 'object' || Array.isArray(currentSettings.externalEngines)) {
        currentSettings.externalEngines = defaultExternalEngines();
        settingsChanged = true;
    } else {
        const normalized = normalizeExternalEngines(currentSettings.externalEngines);
        if (JSON.stringify(normalized) !== JSON.stringify(currentSettings.externalEngines)) {
            currentSettings.externalEngines = normalized;
            settingsChanged = true;
        }
    }

    // Agent settings: only fill missing keys, never overwrite user values.
    if (!currentSettings.agent || typeof currentSettings.agent !== 'object' || Array.isArray(currentSettings.agent)) {
        currentSettings.agent = { ...DEFAULT_AGENT_SETTINGS };
        settingsChanged = true;
    } else {
        for (const [key, value] of Object.entries(DEFAULT_AGENT_SETTINGS)) {
            if (!Object.prototype.hasOwnProperty.call(currentSettings.agent, key)) {
                currentSettings.agent[key] = value;
                settingsChanged = true;
            }
        }
        if (Object.prototype.hasOwnProperty.call(currentSettings.agent, 'mcpToolPolicy')) {
            delete currentSettings.agent.mcpToolPolicy;
            settingsChanged = true;
        }
    }

    if (settingsChanged) {
        store.set('settings', currentSettings);
    }

    // Main-process owned top-level keys (never overwritten by renderer save-settings).
    if (!Array.isArray(store.get('agentWorkspaces'))) store.set('agentWorkspaces', []);
    if (!store.get('agentModelSupport') || typeof store.get('agentModelSupport') !== 'object' || Array.isArray(store.get('agentModelSupport'))) {
        store.set('agentModelSupport', {});
    }
    // v2.3 M2: MCP credentials live in their own top-level key so a renderer
    // save-settings payload can never carry them; missing/invalid → {}.
    const storedCredentials = store.get('mcpCredentials');
    if (!storedCredentials || typeof storedCredentials !== 'object' || Array.isArray(storedCredentials)) {
        store.set('mcpCredentials', {});
    }

    return store;
}

function getStore() {
    return store;
}

function resolveApiKey(providerId) {
    if (!providerId) return '';
    const s = getStore();
    if (!s) return '';
    const settings = s.get('settings');
    const provider = settings?.providers?.find(p => p.id === providerId);
    return unprotectApiKey(provider?.apiKey);
}

module.exports = {
    initStore,
    getStore,
    SimpleStore,
    parseDataFile,
    resolveApiKey,
    protectApiKey,
    unprotectApiKey,
    normalizeHttpEndpoint,
    getEndpointOrigin,
    resolveProviderRequestFromSettings,
    resolveProviderRequest,
    resolveStoredProvider,
    DEFAULT_AGENT_SETTINGS,
    normalizeAgentSettings,
    normalizeSubagentSettings,
    normalizeSkillsSettings,
    getAgentSettings,
    DEFAULT_EXTERNAL_ENGINES,
    defaultExternalEngines,
    normalizeExternalEngines,
    getExternalEngines,
    publicExternalEngines,
    setExternalEnginePath,
    setExternalEngineEnabled,
    clearExternalEnginePath,
    externalEngineKey
};
