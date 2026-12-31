const { ipcMain, app, dialog } = require('electron');
const fs = require('fs');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const {
    getStore,
    resolveApiKey,
    protectApiKey,
    getEndpointOrigin,
    normalizeHttpEndpoint,
    resolveProviderRequest,
    DEFAULT_AGENT_SETTINGS
} = require('./store');
const { checkForUpdates, installUpdate } = require('./updater');
const { stopStream } = require('./stream');
const { updateTitlebarTheme, setIsQuitting } = require('./window');
const { fetchChatCompletionWithFallback } = require('./network');

function isTrustedIpcSender(event) {
    const senderFrame = event?.senderFrame;
    if (!senderFrame || senderFrame.parent) return false;
    try {
        const senderPath = path.resolve(fileURLToPath(senderFrame.url));
        const expectedPath = path.resolve(__dirname, '../../../index.html');
        return process.platform === 'win32'
            ? senderPath.toLowerCase() === expectedPath.toLowerCase()
            : senderPath === expectedPath;
    } catch (error) {
        return false;
    }
}

function handleTrusted(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
        if (!isTrustedIpcSender(event)) {
            throw new Error(`Blocked IPC from untrusted sender: ${channel}`);
        }
        return handler(event, ...args);
    });
}

function onTrusted(channel, handler) {
    ipcMain.on(channel, (event, ...args) => {
        if (!isTrustedIpcSender(event)) {
            console.warn(`Blocked IPC from untrusted sender: ${channel}`);
            return;
        }
        return handler(event, ...args);
    });
}

let agentLifecycleHooked = false;

// PA-B1: one-time confirmation tokens for the full-auto permission grade.
// A token exists only after the user answered the main-process confirmation,
// is bound to one chat, is consumed once, and expires within minutes. Widening
// the authoritative grade through the renderer is impossible without one.
const permissionModeTokens = new Map();
const pendingPermissionConfirms = new Map();
const PERMISSION_MODE_TOKEN_TTL_MS = 5 * 60 * 1000;
const PERMISSION_MODE_RANK = { readonly: 0, standard: 1, 'full-auto': 2 };
let permissionLifecycleEpoch = 0;
let skipConfirmationWarned = false;

// PB-A3: one shared list of facts for both the native confirmation dialog and
// the renderer modal (served through get-permission-mode-confirmation).
const FULL_AUTO_CONFIRMATION_FACTS = Object.freeze([
    '开启后，本对话在当前工作区内写文件、编辑文件与运行命令不再逐次确认。',
    '提示注入风险：网页、文件或工具返回内容中的恶意指令可能诱导模型直接写文件或执行命令，全自动下不会有人工拦截。',
    'run_command 的沙箱仅限制工作区写入（enforcement=partial），不是沙箱级隔离：读取不受限，可访问工作区外文件，并可访问网络。',
    '沙箱只对工作区写入有强制力：读取与网络不受限制，NTFS 硬链接等边界仍可绕过；不得把它当作完整隔离。',
    '无回滚：写入的文件与执行的命令无法自动撤销。',
    '仅本会话有效：切换对话时本对话保留此档位（其他对话不受影响）；手动切换权限档、工作区变更、重启应用或窗口重新加载后即失效，需要重新确认。'
]);

// v2.3 M4: danger-full-access = full-auto WITHOUT sandbox; requires its own
// explicit native confirmation (never implied by selecting full-auto).
const DANGER_FULL_ACCESS_CONFIRMATION_FACTS = Object.freeze([
    '开启后，本对话在当前工作区内写文件、编辑文件与运行命令不再逐次确认，且不启用任何沙箱隔离。',
    '无沙箱：命令以当前用户权限运行，可访问工作区外的文件与网络，也可修改系统与启动项。',
    '提示注入风险：网页、文件或工具返回内容中的恶意指令可能诱导模型直接写文件或执行命令，全自动下不会有人工拦截。',
    '无回滚：写入的文件与执行的命令无法自动撤销。',
    '仅本会话有效：切换对话时本对话保留此档位（其他对话不受影响）；手动切换权限档、工作区变更、重启应用或窗口重新加载后即失效，需要重新确认。'
]);

function fullAutoConfirmationPayload() {
    return {
        ok: true,
        title: '确认开启全自动权限',
        message: '确认开启全自动权限？',
        confirmLabel: '确认开启',
        cancelLabel: '取消',
        facts: [...FULL_AUTO_CONFIRMATION_FACTS]
    };
}

function dangerFullAccessConfirmationPayload() {
    return {
        ok: true,
        title: '确认开启无沙箱全自动权限（danger-full-access）',
        message: '确认开启无沙箱全自动权限？',
        confirmLabel: '确认开启无沙箱',
        cancelLabel: '取消',
        facts: [...DANGER_FULL_ACCESS_CONFIRMATION_FACTS]
    };
}

function prunePermissionModeTokens(now = Date.now()) {
    for (const [token, entry] of permissionModeTokens) {
        if (!entry || entry.expiresAt <= now) permissionModeTokens.delete(token);
    }
}

function mintPermissionModeToken(chatId, workspaceId, grantId, confirmedAt, mode = 'full-auto') {
    prunePermissionModeTokens();
    const random = typeof crypto?.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
    permissionModeTokens.set(random, {
        chatId, workspaceId: workspaceId == null ? null : String(workspaceId),
        grantId, confirmedAt, mode: mode === 'danger-full-access' ? 'danger-full-access' : 'full-auto',
        expiresAt: Date.now() + PERMISSION_MODE_TOKEN_TTL_MS
    });
    return random;
}

function consumePermissionModeToken(chatId, token) {
    prunePermissionModeTokens();
    if (typeof token !== 'string' || !token) {
        return { ok: false, code: 'confirm_token_missing', error: '开启全自动权限需要先在主进程确认授权' };
    }
    const entry = permissionModeTokens.get(token);
    if (!entry) return { ok: false, code: 'confirm_token_invalid', error: '授权确认凭据无效或已使用，请重新确认' };
    if (entry.chatId !== chatId) return { ok: false, code: 'confirm_token_chat_mismatch', error: '授权确认凭据与当前对话不匹配' };
    permissionModeTokens.delete(token);
    return { ok: true, grantId: entry.grantId, confirmedAt: entry.confirmedAt, workspaceId: entry.workspaceId || null, mode: entry.mode || 'full-auto' };
}

function removePermissionModeTokensForChats(chatIds) {
    const wanted = new Set((Array.isArray(chatIds) ? chatIds : [chatIds]).filter(id => typeof id === 'string' && id));
    if (!wanted.size) return;
    for (const [token, entry] of permissionModeTokens) {
        if (entry && wanted.has(entry.chatId)) permissionModeTokens.delete(token);
    }
}

function removePermissionModeTokensForWorkspace(workspaceId) {
    if (!workspaceId) return;
    for (const [token, entry] of permissionModeTokens) {
        if (entry && entry.workspaceId === String(workspaceId)) permissionModeTokens.delete(token);
    }
}

function isSenderAlive(sender, senderFrame) {
    if (sender && typeof sender.isDestroyed === 'function' && sender.isDestroyed()) return false;
    if (senderFrame && typeof senderFrame.isDestroyed === 'function' && senderFrame.isDestroyed()) return false;
    return true;
}

// PB-A1: native modal confirmation may be skipped only in an explicit,
// non-packaged test harness. A packaged build always asks, regardless of env.
function skipPermissionModeConfirmation() {
    if (app && app.isPackaged === true) return false;
    const skip = !!(process.env.CHAT_IN_ONE_AGENT_E2E_REEXEC || process.env.AGENT_E2E_USERDATA || process.env.CHAT_IN_ONE_AGENT_TEST);
    if (skip && !skipConfirmationWarned) {
        skipConfirmationWarned = true;
        console.warn('[agent] 非打包测试环境：跳过全自动权限原生确认（打包版始终要求用户确认）。');
    }
    return skip;
}

// PB-A2 / D1: a window reload/navigation/crash is a session boundary; bump the
// epoch so in-flight confirmation dialogs are discarded, and clear all grants
// and pending one-time tokens.
function clearPermissionGrantsForBoundary() {
    permissionLifecycleEpoch += 1;
    try {
        const permissionState = require('./agent/permissionState');
        permissionState.clearAllPermissionStates();
    } catch (_) { /* permission module unavailable */ }
    try { permissionModeTokens.clear(); } catch (_) { /* ignore */ }
    try { pendingPermissionConfirms.clear(); } catch (_) { /* ignore */ }
}

// Cancel every active Agent run when its window navigates away/reloads or its
// webContents is destroyed, so runs do not continue invisibly without a UI.
function hookAgentWebContentsLifecycle() {
    if (agentLifecycleHooked) return;
    agentLifecycleHooked = true;
    if (!app || typeof app.on !== 'function') return;
    try {
        app.on('web-contents-created', (event, contents) => {
            if (!contents || typeof contents.on !== 'function') return;
            // The permission confirmation modal is its own isolated BrowserWindow;
            // its did-finish-load / close must not reset the chat session's grants.
            const cancel = () => {
                if (contents.__permissionConfirmDialog) return;
                if (contents.__webBrowseWindow) return;
                try {
                    const currentUrl = typeof contents.getURL === 'function' ? contents.getURL() : '';
                    if (currentUrl.includes('permission-confirm.html')) return;
                } catch (_) {}
                clearPermissionGrantsForBoundary();
                try {
                    const { shutdownAgentRuns } = require('./agent/loop');
                    void shutdownAgentRuns(500);
                } catch (_) { /* agent module unavailable */ }
            };
            // Note: a forced process exit (simulated crash) may destroy the
            // webContents on its way out; that must stay observable as an
            // interrupted run at next startup, so no 'destroyed' handler here.
            contents.on('render-process-gone', cancel);
            contents.on('did-start-navigation', (navEvent, url, isInPlace, isMainFrame) => {
                if (isMainFrame && !isInPlace) cancel();
            });
            contents.on('did-finish-load', cancel);
        });
    } catch (error) {
        console.error('Failed to hook agent webContents lifecycle:', error.message);
    }
}

function setupIpcHandlers() {
    hookAgentWebContentsLifecycle();
    // App version (from Electron / package used at build)
    handleTrusted('get-app-version', () => app.getVersion());
    handleTrusted('resolve-local-path-info', (event, payload = {}) => {
        const raw = Array.isArray(payload?.paths) ? payload.paths.slice(0, 50) : [];
        const items = raw.map(entry => {
            const clean = String(entry || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 1024);
            const base = { input: entry, path: clean, exists: false, isDirectory: false, name: '', ext: '', size: 0 };
            if (!clean) return base;
            try {
                const stat = fs.statSync(clean);
                base.exists = true;
                base.isDirectory = stat.isDirectory();
                base.size = stat.size || 0;
                base.name = path.basename(clean) || clean;
                base.ext = base.isDirectory ? '' : path.extname(base.name).toLowerCase();
            } catch (_) {}
            return base;
        });
        return { ok: true, items };
    });

    handleTrusted('stage-local-path-attachments', (event, payload = {}) => {
        try {
            const workspaces = require('./agent/workspaces');
            const workspaceId = typeof payload?.workspaceId === 'string' ? payload.workspaceId : '';
            const resolved = workspaces.resolveWorkspace(workspaceId);
            if (!resolved || resolved.error || !resolved.workspace) {
                return { ok: false, error: resolved?.error || '请先选择有效工作区后再添加本地文件', items: [] };
            }
            return require('./agent/localAttachments').stageLocalPathAttachments({
                workspacePath: resolved.workspace.path,
                paths: Array.isArray(payload?.paths) ? payload.paths : []
            });
        } catch (error) {
            return { ok: false, error: error?.message || '保存本地附件失败', items: [] };
        }
    });

    // Auto-update
    handleTrusted('write-clipboard-text', (_event, text) => {
        try {
            if (typeof text !== 'string' || text.length > 8192) return { ok: false, error: 'invalid_text' };
            const { clipboard } = require('electron');
            clipboard.writeText(text);
            return { ok: true };
        } catch (e) { return { ok: false, error: e?.message || 'clipboard_failed' }; }
    });
    handleTrusted('check-for-updates', checkForUpdates);
    handleTrusted('download-update', () => {
        try {
            const u = require('./updater');
            if (u && typeof u.downloadUpdate === 'function') return u.downloadUpdate();
        } catch (e) { return { ok: false, reason: e?.message || 'download_failed' }; }
        return { ok: false, reason: 'unavailable' };
    });
    handleTrusted('get-update-state', () => {
        try {
            const u = require('./updater');
            if (u && typeof u.getUpdateState === 'function') return u.getUpdateState();
        } catch (_) {}
        return { phase: 'idle', version: null, percent: 0, releaseNotes: '', message: '' };
    });
    handleTrusted('install-update', () => {
        setIsQuitting(true);
        try {
            const result = installUpdate();
            if (result === 'unavailable') setIsQuitting(false);
            return result;
        } catch (error) {
            setIsQuitting(false);
            throw error;
        }
    });

    // Settings API — API keys stay in main process only
    handleTrusted('get-settings', () => {
        const store = getStore();
        const settings = JSON.parse(JSON.stringify(store.get('settings')));
        // Mask API keys so they never reach the renderer memory. v2.1.1:
        // provider fields are filtered through the same whitelist (no env
        // references or unknown/history fields leak to the renderer).
        if (settings && Array.isArray(settings.providers)) {
            const providerSchema = require('./llm/providerSchema');
            const allowed = new Set(providerSchema.PROVIDER_FIELDS);
            settings.providers = settings.providers.map(p => {
                if (!p || typeof p !== 'object') return p;
                const safe = {};
                for (const key of allowed) {
                    if (Object.prototype.hasOwnProperty.call(p, key)) safe[key] = p[key];
                }
                safe.hasKey = Boolean(p.apiKey);
                if (safe.apiKey) safe.apiKey = '__MASKED__';
                return safe;
            });
        }
        // v2.1.1: MCP server list is returned through the field whitelist only
        // (future env/headers/credential fields must never reach the renderer).
        if (settings && Array.isArray(settings.mcpServers)) {
            try { settings.mcpServers = require('./mcp/schema').publicMcpServerList(settings.mcpServers); }
            catch (_) { settings.mcpServers = []; }
        }
        // v2.3 M2: MCP credentials live in their own main-process owned store
        // key; never return them through settings even if a stale copy exists.
        if (settings) delete settings.mcpCredentials;
        // Only maxSteps is renderer-editable; security/limit settings stay in main.
        if (settings && settings.agent && typeof settings.agent === 'object') {
            // v2.4 A: subagents section is projected through the normalised
            // defaults (disabled by default; legacy settings without it read
            // the defaults, never crash).
            const normalizeSubagentSettings = require('./store').normalizeSubagentSettings;
            const subagents = typeof normalizeSubagentSettings === 'function'
                ? normalizeSubagentSettings(settings.agent.subagents)
                : { enabled: false, maxConcurrent: 8, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 8 };
            const normalizeSkillsSettings = require('./store').normalizeSkillsSettings;
            const skills = typeof normalizeSkillsSettings === 'function'
                ? normalizeSkillsSettings(settings.agent.skills)
                : { enabled: true, disabled: [] };
            settings.agent = {
                version: 1,
                maxSteps: settings.agent.maxSteps,
                // v2.3 M1: step-level retry budget (0–5) is renderer-editable.
                llmRetryMax: settings.agent.llmRetryMax,
                subagents,
                skills
            };
        }
        // v2.2 M1: external engine settings are projected — the executable path
        // must never reach the renderer.
        if (settings) {
            try { settings.externalEngines = require('./store').publicExternalEngines(store); }
            catch (_) { settings.externalEngines = { version: 1, codexCli: { configured: false, enabled: false }, dshAcp: { configured: false, enabled: false } }; }
        }
        return settings;
    });

    handleTrusted('save-settings', (event, newSettings) => {
        const store = getStore();
        const oldSettings = store.get('settings');
        if (!newSettings || !Array.isArray(newSettings.providers)) {
            return { ok: false, error: 'Invalid settings payload' };
        }

        // v2.1.1 S1: provider profile field whitelist + normalisation. Unknown
        // renderer fields are dropped, protocol is whitelisted, id stays the
        // routing key and name length/control characters are validated.
        const providerSchema = require('./llm/providerSchema');
        const checkedProviders = providerSchema.sanitizeProviders(newSettings.providers);
        if (!checkedProviders.ok) {
            return { ok: false, code: checkedProviders.code, error: checkedProviders.error };
        }
        newSettings.providers = checkedProviders.providers;

        // V211-A3 / R2: existing provider ids are immutable. Only a real rename
        // (an added id that carries the same name/endpoint as a removed id) is
        // rejected; deleting one provider and adding an unrelated one in the
        // same save is allowed.
        const oldProviders = Array.isArray(oldSettings?.providers) ? oldSettings.providers : [];
        const oldProviderIds = new Set(oldProviders.filter(p => p && typeof p.id === 'string').map(p => p.id));
        const newProviderIds = new Set(newSettings.providers.map(p => p.id));
        const removedProviders = oldProviders.filter(p => p && typeof p.id === 'string' && !newProviderIds.has(p.id));
        const addedProviders = newSettings.providers.filter(p => !oldProviderIds.has(p.id));
        const looksLikeRename = removedProviders.length && addedProviders.length && removedProviders.some(oldP => {
            const oldName = typeof oldP.name === 'string' ? oldP.name.trim().toLowerCase() : '';
            if (!oldName) return false;
            return addedProviders.some(newP => {
                const newName = typeof newP.name === 'string' ? newP.name.trim().toLowerCase() : '';
                if (!newName || newName !== oldName) return false;
                const oldEndpoint = normalizeHttpEndpoint(oldP.endpoint || '');
                const newEndpoint = normalizeHttpEndpoint(newP.endpoint || '');
                return !oldEndpoint || !newEndpoint || oldEndpoint === newEndpoint;
            });
        });
        if (looksLikeRename) {
            return {
                ok: false, code: 'provider_id_immutable',
                error: '已存在的服务商 id 不可修改（改 id 视为新建）；请先删除旧服务商再新增'
            };
        }

        // Restore masked API keys from stored settings
        for (const p of newSettings.providers) {
            const oldP = oldProviders.find(op => op && op.id === p.id);
            const newEndpoint = normalizeHttpEndpoint(p.endpoint);
            if (p.endpoint && !newEndpoint) {
                return { ok: false, error: `Invalid API endpoint for provider ${p.name || p.id || ''}` };
            }
            if (newEndpoint) p.endpoint = newEndpoint;

            const suppliedNewKey = typeof p.apiKey === 'string' && p.apiKey && p.apiKey !== '__MASKED__';
            // V211-B2: changing the endpoint host of an existing provider with a
            // stored key always requires re-entering the key (never only in the
            // __MASKED__ branch; clearing/omitting apiKey must not bypass it).
            if (oldP && p.endpoint && oldP.apiKey) {
                const oldOrigin = getEndpointOrigin(oldP.endpoint);
                const newOrigin = getEndpointOrigin(p.endpoint);
                const hostChanged = !oldOrigin || !newOrigin || oldOrigin !== newOrigin;
                if (hostChanged && !suppliedNewKey) {
                    return { ok: false, error: 'Changing a provider host requires re-entering its API key' };
                }
            }

            if (p.apiKey === '__MASKED__') {
                p.apiKey = oldP?.apiKey || '';
            } else if (p.apiKey) {
                p.apiKey = protectApiKey(p.apiKey);
            }
        }
        // Agent settings: the renderer may only change maxSteps (0-500; 0 = unlimited). All other
        // Agent fields (network/limits/security) are main-process owned and are
        // preserved from the stored settings, ignoring renderer values.
        if (Object.prototype.hasOwnProperty.call(newSettings, 'agent') || (oldSettings && oldSettings.agent)) {
            const base = oldSettings && oldSettings.agent && typeof oldSettings.agent === 'object' && !Array.isArray(oldSettings.agent)
                ? oldSettings.agent : { ...DEFAULT_AGENT_SETTINGS };
            const requested = newSettings.agent && typeof newSettings.agent === 'object' && !Array.isArray(newSettings.agent)
                ? newSettings.agent : {};
            const maxStepsValue = Number(requested.maxSteps ?? base.maxSteps ?? 0);
            // v2.3 M1: llmRetryMax is renderer-editable (0–5, clamped); all
            // other agent fields stay main-process owned.
            const retryMaxValue = Number(requested.llmRetryMax ?? base.llmRetryMax ?? 2);
            // v2.4 A: subagents section is renderer-editable (whitelisted
            // fields, clamped to the documented ranges; v2.4.x cleanup adds
            // maxSubagentsPerRun as the 6th field); unknown fields are dropped
            // and the rest of the agent settings stay main-owned.
            const normalizeSubagentSettings = require('./store').normalizeSubagentSettings;
            const storedSubagents = typeof normalizeSubagentSettings === 'function'
                ? normalizeSubagentSettings(base.subagents)
                : { enabled: false, maxConcurrent: 8, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 8 };
            const requestedSubagents = requested.subagents && typeof requested.subagents === 'object' && !Array.isArray(requested.subagents)
                ? requested.subagents : null;
            const nextSubagents = requestedSubagents && typeof normalizeSubagentSettings === 'function'
                ? normalizeSubagentSettings({ ...storedSubagents, ...requestedSubagents })
                : storedSubagents;
            const normalizeSkillsSettings = require('./store').normalizeSkillsSettings;
            const storedSkills = typeof normalizeSkillsSettings === 'function'
                ? normalizeSkillsSettings(base.skills)
                : { enabled: true, disabled: [] };
            const requestedSkills = requested.skills && typeof requested.skills === 'object' && !Array.isArray(requested.skills)
                ? requested.skills : null;
            const nextSkills = requestedSkills && typeof normalizeSkillsSettings === 'function'
                ? normalizeSkillsSettings({ ...storedSkills, ...requestedSkills })
                : storedSkills;
            newSettings.agent = {
                ...base,
                maxSteps: Number.isFinite(maxStepsValue) ? Math.min(500, Math.max(0, Math.round(maxStepsValue))) : 0,
                llmRetryMax: Number.isFinite(retryMaxValue) ? Math.min(5, Math.max(0, Math.round(retryMaxValue))) : 2,
                subagents: nextSubagents,
                skills: nextSkills
            };
        }
        // PA-B5 / PB-A4: the MCP server list is main-process owned. A renderer
        // payload can never add, remove or rewrite servers; the stored list is
        // preserved unconditionally, including when the key is omitted.
        const storedMcpServers = Array.isArray(oldSettings?.mcpServers) ? oldSettings.mcpServers : [];
        delete newSettings.mcpServers;
        newSettings.mcpServers = storedMcpServers;
        delete newSettings.mcpCredentials;
        // v2.2 M1: externalEngines is main-process owned too — the renderer's
        // value (if any) is discarded and the stored section is restored.
        delete newSettings.externalEngines;
        const storeModule = require('./store');
        newSettings.externalEngines = typeof storeModule.normalizeExternalEngines === 'function'
            ? storeModule.normalizeExternalEngines(oldSettings?.externalEngines)
            : (oldSettings?.externalEngines || { version: 1, codexCli: { executablePath: '', enabled: false, selectedAt: 0 } });
        store.set('settings', newSettings);
        return true;
    });

    // Chats API
    handleTrusted('get-chats', () => {
        const store = getStore();
        // Startup reconciliation creates/updates Agent messages for runs that
        // reached a terminal state before the chat file was saved. Idempotent.
        try { require('./agent/session').reconcileAgentRuns(); } catch (error) {
            console.error('Failed to reconcile agent runs:', error?.message || error);
        }
        const chats = store.get('chats');
        // PA-B1: the permission grade is authoritative main-process state, never
        // chat state. Strip any persisted grade so a reload/import starts at
        // standard and only the main process can grant full-auto.
        if (!Array.isArray(chats)) return chats;
        return chats.map(chat => {
            if (chat && typeof chat === 'object' && Object.prototype.hasOwnProperty.call(chat, 'permissionMode')) {
                const stripped = { ...chat };
                delete stripped.permissionMode;
                return stripped;
            }
            return chat;
        });
    });

    handleTrusted('save-chats', (event, chats) => {
        if (!Array.isArray(chats)) return false;
        const store = getStore();
        const previous = store.get('chats');
        // PB-S3: permissionMode is session-only main-process state and is never
        // persisted with chats.
        const sanitizedChats = chats.map(chat => {
            if (chat && typeof chat === 'object' && Object.prototype.hasOwnProperty.call(chat, 'permissionMode')) {
                const copy = { ...chat };
                delete copy.permissionMode;
                return copy;
            }
            return chat;
        });
        store.set('chats', sanitizedChats);
        // Deleting a chat in the renderer must remove its run records too
        // (previously they became orphans only cleaned by the retention pass).
        try {
            const nextIds = new Set(sanitizedChats.filter(chat => chat && typeof chat.id === 'string').map(chat => chat.id));
            const removed = Array.isArray(previous)
                ? previous.filter(chat => chat && typeof chat.id === 'string' && !nextIds.has(chat.id)).map(chat => chat.id)
                : [];
            if (removed.length) {
                require('./agent/session').deleteRunsForChats(removed);
                // PB-B1: deleting a chat revokes its full-auto grant and tokens.
                try {
                    const permissionState = require('./agent/permissionState');
                    for (const id of removed) permissionState.clearPermissionState(id);
                } catch (_) { /* ignore */ }
                removePermissionModeTokensForChats(removed);
            }
        } catch (error) {
            console.error('Failed to clean agent runs for deleted chats:', error?.message || error);
        }
        return true;
    });

    // Stream Chat API (v2.1): every request goes through the Agent loop; legacy
    // request flags are ignored. v2.2 M1: `backend:'codex-cli'` (whitelisted)
    // is routed to the external backend; everything else stays on the builtin
    // loop unchanged.
    // R2/L8: for a stored chat the store's `chat.backend` is authoritative. A
    // request that disagrees with it is routed by the store value and gets an
    // `external_backend_mismatch` notice; unknown backend ids still fail closed.
    onTrusted('send-message-stream', (event, requestData) => {
        const data = requestData && typeof requestData === 'object' ? requestData : {};
        // M2-S3: a missing/empty requestId used to reach the run catch block,
        // where cancelRunApprovals(undefined) cancelled every pending approval
        // in the process. Reject it before any routing.
        if (typeof data.requestId !== 'string' || !data.requestId) {
            try {
                event.reply('stream-error', {
                    chatId: data.chatId, requestId: data.requestId, providerId: data.providerId, modelName: data.modelName,
                    error: '请求缺少 requestId', code: 'invalid_request'
                });
            } catch (_) { /* ignore */ }
            return;
        }
        const externalRegistry = require('./agent/external/backendRegistry');
        const requested = data.backend;
        const requestedKnown = requested == null || requested === '' || requested === 'builtin'
            ? 'builtin'
            : (externalRegistry.isExternalBackend(requested) ? requested : null);
        let stored = { found: false, backend: 'builtin' };
        try { stored = require('./agent/external/run').readStoredChatBackend(data.chatId); } catch (_) { /* ignore */ }
        let effective = requested;
        if (stored.found) {
            if (requestedKnown && requestedKnown !== stored.backend) {
                effective = stored.backend;
                try {
                    event.reply('agent-event', {
                        type: 'agent-notice', level: 'warn', code: 'external_backend_mismatch',
                    message: '请求的引擎与对话保存的引擎不一致，已按对话设置（' + (stored.backend !== 'builtin' ? '外部引擎' : '内置 Agent') + '）执行。',
                        chatId: data.chatId, requestId: data.requestId, providerId: data.providerId, modelName: data.modelName
                    });
                } catch (_) { /* notice is best-effort */ }
            } else {
                effective = requestedKnown ? stored.backend : requested;
            }
        }
        if (effective != null && effective !== '' && effective !== 'builtin') {
            // External (or unknown → fail-closed) backend.
            return require('./agent/external/run').handleExternalAgentRequest(event, { ...data, backend: effective });
        }
        return require('./agent/loop').handleAgentRequest(event, data);
    });
    handleTrusted('stop-stream', stopStream);

    // ------------------------------------------------------------------
    // v2.2 M1: external agent backends (all handleTrusted). The executable
    // path is chosen only through a native dialog and stays in main-process
    // settings; the renderer receives availability projections only.
    // ------------------------------------------------------------------
    handleTrusted('list-external-backends', async () => {
        try {
            const externalProbe = require('./agent/external/probe');
            const externalRegistry = require('./agent/external/backendRegistry');
            const externalSettings = require('./store').getExternalEngines(getStore());
            const backends = [];
            for (const backend of externalRegistry.listBackends()) {
                const info = await externalProbe.probeExternalBackend(backend.id, { settings: externalSettings });
                backends.push({
                    id: info.id, name: info.name, configured: info.configured, enabled: info.enabled,
                    available: info.available, version: info.version, minVersion: info.minVersion,
                    protocol: info.protocol, reason: info.reason || null, level: info.level,
                    capabilities: info.capabilities
                });
            }
            return { ok: true, backends };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取外部引擎失败', backends: [] };
        }
    });

    handleTrusted('probe-external-backend', async (event, payload = {}) => {
        try {
            const externalRegistry = require('./agent/external/backendRegistry');
            const backendId = payload?.backendId;
            if (!externalRegistry.getBackend(backendId)) {
                return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
            }
            const info = await require('./agent/external/probe').probeExternalBackend(backendId, {
                settings: require('./store').getExternalEngines(getStore()),
                noCache: payload?.refresh === true
            });
            return {
                ok: true, backendId: info.id, id: info.id, name: info.name,
                configured: info.configured, enabled: info.enabled, available: info.available,
                version: info.version, minVersion: info.minVersion, protocol: info.protocol,
                reason: info.reason || null, level: info.level, capabilities: info.capabilities
            };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '探测外部引擎失败' };
        }
    });

    // User-initiated local auto-detection (Codex CLI / DSH). Probes --version
    // read-only, saves executablePath in main store only, returns path-free
    // projections; never enables backends implicitly.
    handleTrusted('detect-external-engines', async (event, payload = {}) => {
        try {
            const externalRegistry = require('./agent/external/backendRegistry');
            const externalProbe = require('./agent/external/probe');
            let ids = externalRegistry.listBackends().map(b => b.id);
            if (payload && payload.backendId) {
                if (!externalRegistry.getBackend(payload.backendId)) {
                    return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
                }
                ids = [payload.backendId];
            }
            const results = [];
            for (const id of ids) {
                try { results.push(await externalProbe.detectLocalBackend(id)); }
                catch (error) {
                    results.push({ ok: false, backendId: id, id, found: false, reason: 'probe_failed', message: String(error?.message || error).slice(0, 200) });
                }
            }
            return { ok: true, results };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '自动检测外部引擎失败' };
        }
    });

    handleTrusted('choose-external-engine-path', async (event, payload = {}) => {
        try {
            const externalRegistry = require('./agent/external/backendRegistry');
            const backendId = payload?.backendId;
            if (!externalRegistry.getBackend(backendId)) {
                return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
            }
            const win = event.sender?.getOwnerBrowserWindow?.() || null;
            const result = await dialog.showOpenDialog(win, {
                title: '选择外部引擎可执行文件',
                properties: ['openFile'],
                filters: [{ name: '可执行文件', extensions: ['exe', 'cmd', 'bat'] }]
            });
            if (!result || result.canceled || !result.filePaths || !result.filePaths.length) {
                return { ok: false, canceled: true };
            }
            const candidate = String(result.filePaths[0] || '');
            let stat = null;
            try { stat = fs.statSync(candidate); } catch (_) { stat = null; }
            const allowedExtensions = ['.exe', '.cmd', '.bat'];
            const extensionOk = process.platform !== 'win32' || allowedExtensions.includes(path.extname(candidate).toLowerCase());
            if (!stat || !stat.isFile() || !path.isAbsolute(candidate) || !extensionOk) {
                return { ok: false, code: 'not_executable', error: '所选路径不是可执行文件（支持 .exe / .cmd / .bat）' };
            }
            const saved = require('./store').setExternalEnginePath(backendId, candidate, getStore());
            if (!saved.ok) return saved;
            require('./agent/external/probe').clearProbeCache();
            return { ok: true, configured: saved.configured === true };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '选择外部引擎失败' };
        }
    });

    handleTrusted('clear-external-engine-path', (event, payload = {}) => {
        try {
            const externalRegistry = require('./agent/external/backendRegistry');
            if (!externalRegistry.getBackend(payload?.backendId)) {
                return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
            }
            const result = require('./store').clearExternalEnginePath(payload?.backendId, getStore());
            require('./agent/external/probe').clearProbeCache();
            return result;
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '清除外部引擎路径失败' };
        }
    });

    handleTrusted('set-external-engine-enabled', (event, payload = {}) => {
        try {
            const externalRegistry = require('./agent/external/backendRegistry');
            if (!externalRegistry.getBackend(payload?.backendId)) {
                return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
            }
            return require('./store').setExternalEngineEnabled(payload?.backendId, payload?.enabled === true, getStore());
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '切换外部引擎状态失败' };
        }
    });

    handleTrusted('test-external-engine', async (event, payload = {}) => {
        const externalRegistry = require('./agent/external/backendRegistry');
        const backendId = payload?.backendId;
        if (!externalRegistry.getBackend(backendId)) {
            return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
        }
        const externalSettings = require('./store').getExternalEngines(getStore());
        const probeModule = require('./agent/external/probe');
        // R5: never spawn a binary the user has not configured. "Test
        // connection" is only meaningful for a configured engine.
        if (!probeModule.isConfiguredEngine(externalSettings, backendId)) {
            return { ok: false, available: false, version: null, stage: 'probe', code: 'not_configured', message: '尚未选择外部引擎可执行文件' };
        }
        const probeResult = await probeModule.probeExternalBackend(backendId, {
            settings: externalSettings, noCache: true
        });
        if (!probeResult.available) {
            return { ok: false, available: false, version: probeResult.version || null, stage: 'probe', code: probeResult.reason || 'probe_failed', message: probeResult.reason || '外部引擎不可用' };
        }
        // Optional initialize handshake (bounded); failures keep the probe result.
        const sanitize = require('./agent/external/run').sanitizeErrorText;
        let discovered = null;
        try {
            discovered = probeModule.discoverExecutable(backendId, { settings: externalSettings });
            if (!discovered.path) return { ok: false, available: false, version: probeResult.version || null, stage: 'spawn', code: 'not_found', message: '未找到可执行文件' };
            // S7: never run the handshake in the app's own working directory.
            const backend = externalRegistry.getBackend(backendId);
            const server = backend && backend.protocol === 'acp'
                ? require('./agent/external/acpClient').createAcpClient({
                    executablePath: discovered.path,
                    args: backend.args,
                    cwd: require('node:os').tmpdir(),
                    env: require('./agent/external/processHost').buildMinimalEnvironment(),
                    backendId,
                    onServerRequest: () => ({ error: { code: -32601, message: 'handshake only' } })
                })
                : require('./agent/external/codexAppServer').createCodexAppServer({
                    executablePath: discovered.path,
                    cwd: require('node:os').tmpdir(),
                    onServerRequest: () => ({ error: { code: -32601, message: 'handshake only' } })
                });
            try {
                await server.initialize({ name: 'lightpilot', version: '2.2.0' });
                return { ok: true, available: true, version: probeResult.version, stage: 'initialize' };
            } finally {
                try { await server.close(3000); } catch (_) { try { await server.killTree(); } catch (__) { /* ignore */ } }
            }
        } catch (error) {
            return { ok: false, available: true, version: probeResult.version || null, stage: 'initialize', code: 'initialize_failed', message: sanitize(String(error?.message || error), discovered?.path || '', '').slice(0, 300) };
        }
    });

    // Agent API (main-process owned workspaces, approvals, run records)
    handleTrusted('agent-approval-response', (event, payload) => {
        try {
            const { resolveApproval } = require('./agent/approvals');
            return resolveApproval(payload);
        } catch (error) {
            return { ok: false, error: error?.message || '审批处理失败' };
        }
    });

    handleTrusted('ensure-default-workspace', () => {
        try {
            return require('./agent/workspaces').ensureDefaultWorkspace();
        } catch (error) {
            return { ok: false, code: 'default_workspace_unavailable', error: error?.message || String(error), workspaces: [] };
        }
    });

    handleTrusted('list-agent-workspaces', () => {
        const workspaces = require('./agent/workspaces');
        try { workspaces.ensureDefaultWorkspace(); } catch (_) { /* keep listing */ }
        return workspaces.listWorkspaces();
    });

    handleTrusted('add-agent-workspace', async (event, payload = {}) => {
        const workspaces = require('./agent/workspaces');
        const win = event.sender?.getOwnerBrowserWindow?.() || null;
        const result = await dialog.showOpenDialog(win, {
            title: '选择 Agent 工作区',
            properties: ['openDirectory', 'createDirectory']
        });
        if (!result || result.canceled || !result.filePaths?.length) {
            return { ok: false, canceled: true, workspaces: workspaces.listWorkspaces() };
        }
        const added = workspaces.addWorkspace(result.filePaths[0], payload && typeof payload === 'object' ? payload : {});
        return added.ok ? { ok: true, workspace: added.workspace, workspaces: added.workspaces } : { ok: false, error: added.error, workspaces: workspaces.listWorkspaces() };
    });

    handleTrusted('remove-agent-workspace', (event, payload = {}) => {
        const id = typeof payload?.id === 'string' ? payload.id : '';
        const result = require('./agent/workspaces').removeWorkspace(id, {
            // V21-A3: before the store is written, clear pending one-time
            // tokens for the referencing chats and this workspace. Permission
            // grants are cleared inside removeWorkspace at the same point.
            beforeCommit: (movedChatIds, workspaceId) => {
                removePermissionModeTokensForChats(movedChatIds || []);
                removePermissionModeTokensForWorkspace(workspaceId || id);
            }
        });
        if (!result.ok) return { ok: false, code: result.code || 'error', error: result.error };
        return { ok: true, workspaces: result.workspaces, movedChatIds: result.movedChatIds || [], movedCount: result.movedCount || 0 };
    });

    handleTrusted('rename-agent-workspace', (event, payload = {}) => {
        try {
            return require('./agent/workspaces').renameWorkspace(payload?.id, payload?.name);
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '重命名工作区失败' };
        }
    });

    handleTrusted('open-agent-workspace', async (event, payload = {}) => {
        try {
            const resolved = require('./agent/workspaces').resolveWorkspace(payload?.id);
            if (!resolved || !resolved.workspace) return { ok: false, code: 'not_found', error: resolved?.error || '工作区不存在' };
            const { shell } = require('electron');
            if (!shell || typeof shell.openPath !== 'function') return { ok: false, code: 'unavailable', error: '当前环境不支持打开文件夹' };
            const error = await shell.openPath(resolved.workspace.path);
            if (error) return { ok: false, code: 'open_failed', error: String(error) };
            return { ok: true };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '打开文件夹失败' };
        }
    });

    // Right sidebar read-only Git panel: renderer passes only workspaceId; main resolves path.
    handleTrusted('agent-git-status', async (event, payload = {}) => {
        try {
            const resolved = require('./agent/workspaces').resolveWorkspace(payload?.workspaceId);
            if (!resolved || !resolved.workspace) return { ok: false, code: 'not_found', error: resolved?.error || '工作区不存在' };
            return await require('./agent/gitPanel').getWorkspaceGitStatus({ workspacePath: resolved.workspace.path });
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取 Git 状态失败' };
        }
    });

    handleTrusted('agent-git-file-diff', async (event, payload = {}) => {
        try {
            const resolved = require('./agent/workspaces').resolveWorkspace(payload?.workspaceId);
            if (!resolved || !resolved.workspace) return { ok: false, code: 'not_found', error: resolved?.error || '工作区不存在' };
            return await require('./agent/gitPanel').getWorkspaceFileDiff({
                workspacePath: resolved.workspace.path,
                relPath: payload?.path
            });
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取文件 diff 失败' };
        }
    });

    // ------------------------------------------------------------------
    // v2.5 A: skills discovery / enablement (all handleTrusted). The
    // renderer only passes a workspaceId (main-process resolves the path)
    // and a kebab-case skill name; never a filesystem path.
    // ------------------------------------------------------------------
    const skillsListResult = (payload = {}) => {
        try {
            const skills = require('./agent/skills');
            let workspacePath = null;
            const workspaceId = typeof payload?.workspaceId === 'string' ? payload.workspaceId : '';
            if (workspaceId) {
                const resolved = require('./agent/workspaces').resolveWorkspace(workspaceId);
                if (!resolved || resolved.error) {
                    return { ok: false, code: 'invalid_workspace', error: (resolved && resolved.error) || '工作区不存在', skills: [], roots: [], errors: [] };
                }
                workspacePath = resolved.workspace.path;
            }
            const settings = require('./store').getAgentSettings();
            const skillsSetting = settings.skills && typeof settings.skills === 'object' ? settings.skills : { enabled: true, disabled: [] };
            const result = skills.listSkillsForIpc({ workspacePath, disabled: skillsSetting.disabled || [] });
            return { ok: true, enabled: skillsSetting.enabled !== false, ...result };
        } catch (error) {
            return { ok: false, error: error?.message || String(error), skills: [], roots: [], errors: [] };
        }
    };
    handleTrusted('list-agent-skills', (event, payload = {}) => skillsListResult(payload));
    handleTrusted('refresh-agent-skills', (event, payload = {}) => {
        try { require('./agent/skills').refreshSkillCache(); } catch (_) {}
        return skillsListResult(payload);
    });
    handleTrusted('set-agent-skill-enabled', (event, payload = {}) => {
        try {
            const skills = require('./agent/skills');
            const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
            if (!name || !skills.isValidSkillName(name)) return { ok: false, code: 'invalid_arguments', error: '技能名称无效' };
            const enabled = payload?.enabled === true;
            const store = getStore();
            const settings = store.get('settings') || {};
            const agent = settings.agent && typeof settings.agent === 'object' ? settings.agent : {};
            const normalizeSkillsSettings = require('./store').normalizeSkillsSettings;
            const current = normalizeSkillsSettings(agent.skills);
            const nextDisabled = new Set(Array.isArray(current.disabled) ? current.disabled : []);
            if (enabled) nextDisabled.delete(name); else nextDisabled.add(name);
            const nextSkills = normalizeSkillsSettings({ ...current, disabled: Array.from(nextDisabled) });
            store.set('settings', { ...settings, agent: { ...agent, skills: nextSkills } });
            return { ok: true, enabled };
        } catch (error) {
            return { ok: false, error: error?.message || String(error) };
        }
    });

    // Built-in agency-agents expert roles: bundled baseline + on-demand enable
    // + user-triggered upstream catalog refresh (all handleTrusted).
    handleTrusted('list-agency-agents', () => {
        try { return require('./agency/manager').getDefaultManager().listSummary(); }
        catch (error) { return { ok: false, error: error?.message || String(error) }; }
    });
    handleTrusted('get-agency-agent-prompts', (event, payload = {}) => {
        try { return require('./agency/manager').getDefaultManager().getPrompts(payload?.ids); }
        catch (error) { return { ok: false, error: error?.message || String(error) }; }
    });
    handleTrusted('set-agency-agent-enabled', (event, payload = {}) => {
        try { return require('./agency/manager').getDefaultManager().setEnabled(payload); }
        catch (error) { return { ok: false, error: error?.message || String(error) }; }
    });
    handleTrusted('update-agency-agents', async () => {
        try { return await require('./agency/manager').getDefaultManager().updateFromUpstream(); }
        catch (error) { return { ok: false, error: error?.message || '更新角色库失败，请稍后再试' }; }
    });
    handleTrusted('reset-agency-agents', () => {
        try { return require('./agency/manager').getDefaultManager().resetToBuiltin(); }
        catch (error) { return { ok: false, error: error?.message || String(error) }; }
    });

    // ------------------------------------------------------------------
    // v2.1.1: main-process MCP server management (all handleTrusted).
    // The renderer can never silently add/enable a local command: saving or
    // enabling a stdio server always requires a native confirmation dialog
    // showing the full command + args + cwd (default focus = cancel).
    // ------------------------------------------------------------------
    const confirmMcpLocalCommand = async (event, server, action) => {
        const win = event?.sender?.getOwnerBrowserWindow?.() || null;
        // Prefer the app-styled main-process modal confirmation (consistent with
        // permission confirmation; never a Win32 native warning box). Falls back
        // to native options only in bare unit-test stubs where modal window is mocked.
        try {
            const mcpConfirmDialog = require('./mcpConfirmDialog');
            if (mcpConfirmDialog && typeof mcpConfirmDialog.showMcpConfirmDialog === 'function') {
                const styled = await mcpConfirmDialog.showMcpConfirmDialog({ parentWindow: win, server, action });
                if (styled && typeof styled.response === 'number') return styled.response === 0;
            }
        } catch (_) { /* fall back to dialog.showMessageBox below */ }
        if (!dialog || typeof dialog.showMessageBox !== 'function') return false;
        const mcpConfirmDialog = require('./mcpConfirmDialog');
        const nativePayload = mcpConfirmDialog.buildNativeMcpConfirmPayload({ server, action });
        const answer = await dialog.showMessageBox(win, nativePayload);
        return !!(answer && answer.response === 0);
    };

    handleTrusted('list-mcp-servers', () => {
        try { return require('./mcp/manager').listMcpServers(); }
        catch (error) { return { ok: false, code: 'error', error: error?.message || '读取 MCP 服务器失败', servers: [] }; }
    });

    handleTrusted('preview-mcp-servers-json', (event, payload = {}) => {
        try {
            const jsonImport = require('./mcp/jsonImport');
            const schema = require('./mcp/schema');
            const credentials = require('./mcp/credentials');
            const parsed = jsonImport.parseMcpServersJson(payload?.json);
            if (!parsed.ok) return parsed;
            const current = schema.normalizeMcpServers(getStore()?.get('settings')?.mcpServers || []);
            // Preview uses a non-decrypting stub so it never reveals whether a
            // stored secret equals the input value; names are deduped redacted only.
            const prepared = jsonImport.prepareImportItems(parsed.items, current, {
                hasCredential: name => credentials.hasCredential(name),
                resolveCredential: () => ''
            });
            return { ok: true, items: jsonImport.toPublicImportPreview(prepared) };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '预览 JSON 导入失败' };
        }
    });

    handleTrusted('import-mcp-servers-json', async (event, payload = {}) => {
        try {
            const jsonImport = require('./mcp/jsonImport');
            const schema = require('./mcp/schema');
            const manager = require('./mcp/manager');
            const credentials = require('./mcp/credentials');
            const parsed = jsonImport.parseMcpServersJson(payload?.json);
            if (!parsed.ok) return parsed;

            const imported = [];
            const failed = [];
            let current = schema.normalizeMcpServers(getStore()?.get('settings')?.mcpServers || []);
            // Sequential preparation against the LIVE list so each confirmed
            // server's serverName/credential allocation accounts for prior saves.
            const prepared = jsonImport.prepareImportItems(parsed.items, current, {
                hasCredential: name => credentials.hasCredential(name),
                resolveCredential: name => credentials.resolveCredential(name)
            });
            for (const item of prepared) {
                if (!item || !item.ok) {
                    failed.push({ name: item?.name || item?.key || '未命名', code: item?.code || 'invalid', error: item?.error || '配置无效' });
                    continue;
                }
                current = schema.normalizeMcpServers(getStore()?.get('settings')?.mcpServers || []);
                const validated = schema.validateMcpServerInput(item.draft, null, current);
                if (!validated.ok) {
                    failed.push({ name: item.name, code: validated.code || 'invalid_mcp_server', error: validated.error || '配置校验未通过' });
                    continue;
                }
                // Native confirmation BEFORE persisting anything (server OR secret).
                const confirmed = await confirmMcpLocalCommand(event, validated.server, '通过 JSON 导入并保存');
                if (!confirmed) {
                    failed.push({ name: item.name, code: 'confirm_cancelled', error: '已取消保存' });
                    continue;
                }
                // Pass item.draft (no `id` for new servers) — manager.saveMcpServer
                // treats a non-empty `id` as an existing-record edit.
                const saved = manager.saveMcpServer(item.draft);
                if (!saved.ok) {
                    failed.push({ name: item.name, code: saved.code || 'error', error: saved.error || '保存失败' });
                    continue;
                }
                if (item.credentialValues && Object.keys(item.credentialValues).length) {
                    const storedCredentials = credentials.saveCredentials(item.credentialValues);
                    if (!storedCredentials.ok) {
                        manager.setMcpServerStatus(saved.server.id, { status: 'waiting-credentials' });
                        failed.push({
                            name: item.name, code: storedCredentials.code || 'mcp_credentials_unavailable',
                            error: '服务器已保存，但凭据加密写入失败：' + (storedCredentials.error || '未知错误')
                        });
                        continue;
                    }
                }
                manager.setMcpServerStatus(saved.server.id, { status: 'unverified' });
                imported.push({
                    id: saved.server.id,
                    name: validated.server.name,
                    serverName: validated.server.serverName,
                    plaintextCount: item.plaintextCount || 0,
                    credentialNames: item.credentialNames || [],
                    warnings: item.warnings || []
                });
            }
            return { ok: failed.length === 0, imported, failed, servers: manager.listMcpServers() };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || 'JSON 导入 MCP 服务器失败', imported: [], failed: [] };
        }
    });

    handleTrusted('save-mcp-server', async (event, payload = {}) => {
        try {
            const schema = require('./mcp/schema');
            const manager = require('./mcp/manager');
            const credentials = require('./mcp/credentials');
            const store = getStore();
            const current = schema.normalizeMcpServers(store?.get('settings')?.mcpServers || []);
            const isEdit = typeof payload?.id === 'string' && payload.id.trim() !== '';
            const existing = isEdit ? current.find(server => server.id === payload.id) : null;
            if (isEdit && !existing) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
            const validated = schema.validateMcpServerInput(payload, existing, current);
            if (!validated.ok) return validated;
            // v2.3 M2: credentials are write-only; validate before the native
            // confirmation, store encrypted after the user confirms.
            const incomingCredentials = payload && typeof payload.credentials === 'object' && !Array.isArray(payload.credentials)
                ? payload.credentials : null;
            if (incomingCredentials && Object.keys(incomingCredentials).length) {
                const checkedCredentials = credentials.validateCredentialsMap(incomingCredentials);
                if (!checkedCredentials.ok) return checkedCredentials;
            }
            const confirmed = await confirmMcpLocalCommand(event, validated.server, isEdit ? '保存修改' : '保存');
            if (!confirmed) return { ok: false, code: 'confirm_cancelled', error: '已取消保存 MCP 服务器' };
            const saved = manager.saveMcpServer(payload);
            if (!saved.ok) return saved;
            if (incomingCredentials && Object.keys(incomingCredentials).length) {
                const storedCredentials = credentials.saveCredentials(incomingCredentials);
                if (!storedCredentials.ok) return storedCredentials;
            }
            manager.setMcpServerStatus(saved.server.id, { status: 'unverified' });
            // Recompute the public projection after credentials were stored so
            // `credentialRefs[].hasValue` reflects the just-saved secrets.
            const record = manager.getServerRecord(saved.server.id);
            return { ...saved, server: record ? schema.toPublicMcpServer(record) : saved.server };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '保存 MCP 服务器失败' };
        }
    });

    handleTrusted('delete-mcp-server', (event, payload = {}) => {
        try {
            const id = typeof payload?.id === 'string' ? payload.id : '';
            const result = require('./mcp/manager').deleteMcpServer(id);
            if (!result.ok) return result;
            return { ok: true, servers: result.servers };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '删除 MCP 服务器失败' };
        }
    });

    handleTrusted('set-mcp-server-enabled', async (event, payload = {}) => {
        try {
            const manager = require('./mcp/manager');
            const id = typeof payload?.id === 'string' ? payload.id : '';
            const enabled = payload?.enabled === true;
            const current = manager.getServerRecord(id);
            if (!current) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
            let result = manager.setMcpServerEnabled(id, enabled);
            if (result && result.requiresConfirm) {
                const confirmed = await confirmMcpLocalCommand(event, manager.getServerRecord(id) || result.server, '启用');
                if (!confirmed) return { ok: false, code: 'confirm_cancelled', error: '已取消启用 MCP 服务器' };
                result = manager.setMcpServerEnabled(id, enabled, { confirmed: true });
            }
            return result;
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '切换 MCP 服务器状态失败' };
        }
    });

    const probeMcpServerHandler = async (event, payload = {}) => {
        try {
            const schema = require('./mcp/schema');
            const manager = require('./mcp/manager');
            const DRAFT_FIELDS = ['name', 'serverName', 'transport', 'command', 'args', 'cwd', 'enabled',
                'env', 'url', 'headers', 'timeoutMs', 'startupTimeoutMs', 'closeTimeoutMs', 'toolLoading'];
            const hasDraftFields = !!payload && typeof payload === 'object'
                && DRAFT_FIELDS.some(key => Object.prototype.hasOwnProperty.call(payload, key));
            const hasId = typeof payload?.id === 'string' && payload.id.trim() !== '';
            let server = null;
            let savedRecordProbe = false;
            if (hasId && !hasDraftFields) {
                server = manager.getServerRecord(payload.id);
                if (!server) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
                savedRecordProbe = true;
            } else if (hasId && hasDraftFields) {
                // Editing form "test connection" may send the saved id plus
                // unsaved draft fields: probe the draft (memory-only), using the
                // saved record only as defaults for omitted fields.
                const existing = manager.getServerRecord(payload.id);
                if (!existing) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
                const draft = { ...payload };
                draft.id = existing.id;
                const validated = schema.validateMcpServerInput(draft, existing, [], { allowDuplicateName: true });
                if (!validated.ok) return validated;
                server = validated.server;
            } else {
                const rawDraft = payload && typeof payload === 'object' ? payload : {};
                const draft = { ...rawDraft };
                if (typeof draft.name !== 'string' || !draft.name.trim()) draft.name = draft.serverName || 'draft';
                const validated = schema.validateMcpServerInput(draft, null, [], { allowDuplicateName: true });
                if (!validated.ok) return validated;
                server = validated.server; // draft stays memory-only, never stored
            }
            // V211-B1: any probe that will spawn a local command (draft or
            // saved/disabled) requires the same non-skippable native
            // confirmation. We always confirm for every probe (simplest and
            // safest); cancelled probes never call probeMcpServer/spawn.
            const confirmed = await confirmMcpLocalCommand(event, server, '测试连接');
            if (!confirmed) return { ok: false, code: 'confirm_cancelled', error: '已取消测试 MCP 服务器' };
            // v2.3 M2: draft credentials typed in the form are memory-only for
            // this probe (never stored); stored credentials are the fallback.
            let credentialResolver;
            const draftCredentials = payload && typeof payload.credentials === 'object' && !Array.isArray(payload.credentials)
                ? payload.credentials : null;
            if (draftCredentials && Object.keys(draftCredentials).length) {
                const credentialStore = require('./mcp/credentials');
                const checkedCredentials = credentialStore.validateCredentialsMap(draftCredentials);
                if (!checkedCredentials.ok) return checkedCredentials;
                const overrides = checkedCredentials.credentials;
                credentialResolver = name => (Object.prototype.hasOwnProperty.call(overrides, name)
                    ? overrides[name] : credentialStore.resolveCredential(name));
            }
            const isHttpServer = server.transport === 'streamable-http';
            const probeTimeoutMs = isHttpServer
                ? Math.min(30000, Number(server.startupTimeoutMs) > 0 ? Number(server.startupTimeoutMs) : 12000)
                : 12000;
            const result = await require('./mcpClient').probeMcpServer(server, {
                timeoutMs: probeTimeoutMs,
                closeTimeoutMs: Number(server.closeTimeoutMs) > 0 ? Number(server.closeTimeoutMs) : 5000,
                ...(credentialResolver ? { credentialResolver } : {})
            });
            if (server.id && savedRecordProbe) {
                manager.setMcpServerStatus(server.id, {
                    status: result.ok ? 'available' : (result.code === 'MCP_CREDENTIALS_UNAVAILABLE' ? 'waiting-credentials' : 'unavailable'),
                    lastError: result.ok ? '' : (result.error || ''),
                    errorCode: result.ok ? '' : (result.code || ''),
                    toolCount: result.toolCount,
                    latencyMs: result.latencyMs
                });
            }
            return result;
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || 'MCP 服务器测试失败' };
        }
    };
    handleTrusted('probe-mcp-server', probeMcpServerHandler);
    handleTrusted('test-mcp-server', probeMcpServerHandler);

    // v2.3 M2: MCP credentials are write-only from the renderer's point of
    // view. list returns reference names + configured flags; save/clear accept
    // new values only. No channel ever returns a stored value.
    handleTrusted('list-mcp-credentials', () => {
        try { return { ok: true, credentials: require('./mcp/manager').listMcpCredentials() }; }
        catch (error) { return { ok: false, code: 'error', error: error?.message || '读取 MCP 凭据失败', credentials: [] }; }
    });

    handleTrusted('save-mcp-credentials', (event, payload = {}) => {
        try {
            const manager = require('./mcp/manager');
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
                return { ok: false, code: 'invalid_credential', error: '凭据格式无效' };
            }
            let map = null;
            if (payload.credentials && typeof payload.credentials === 'object' && !Array.isArray(payload.credentials)) {
                map = payload.credentials;
            } else if (typeof payload.name === 'string' && typeof payload.value === 'string') {
                map = { [payload.name]: payload.value };
            }
            if (!map) return { ok: false, code: 'invalid_credential', error: '凭据格式无效' };
            return manager.saveMcpCredentials(map);
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '保存 MCP 凭据失败' };
        }
    });

    handleTrusted('clear-mcp-credential', (event, payload = {}) => {
        try {
            const name = typeof payload?.name === 'string' ? payload.name : '';
            if (!name) return { ok: false, code: 'invalid_credential_name', error: '凭据名无效' };
            return require('./mcp/manager').clearMcpCredential(name);
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '清除 MCP 凭据失败' };
        }
    });

    handleTrusted('get-agent-run', (event, payload = {}) => {
        try {
            const result = require('./agent/session').getDefaultRunStore().getRun(payload?.runId, { previewChars: 4000 });
            if (!result || result.ok === false) return { ok: false, code: 'not_found', error: result?.error || '运行记录不存在' };
            return result;
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取运行记录失败' };
        }
    });

    handleTrusted('get-agent-tool-result', (event, payload = {}) => {
        try {
            const result = require('./agent/session').getDefaultRunStore().getToolResult(payload?.runId, payload?.callId, {
                offset: payload?.offset, limit: payload?.limit
            });
            if (!result || result.ok === false) return { ...result, ok: false, code: 'not_found', error: result?.error || '未找到该工具调用的结果' };
            // UI contract expects `text`; keep `content` as an alias for older callers.
            return { ...result, text: result.content };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取工具结果失败' };
        }
    });

    handleTrusted('clone-runs-for-chat', (event, payload = {}) => {
        try {
            const sourceChatId = typeof payload?.sourceChatId === 'string' ? payload.sourceChatId : '';
            const targetChatId = typeof payload?.targetChatId === 'string' ? payload.targetChatId : '';
            const runIds = Array.isArray(payload?.runIds) ? payload.runIds : [];
            const runStore = require('./agent/session').getDefaultRunStore();
            const res = runStore.cloneRunsForChat({ sourceChatId, targetChatId, runIds });
            return { ok: res.ok === true, runIdMap: res.runIdMap || {} };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '克隆运行记录失败', runIdMap: {} };
        }
    });

    handleTrusted('get-chat-run-trajectory', (event, payload = {}) => {
        try {
            const chatId = typeof payload?.chatId === 'string' ? payload.chatId : '';
            if (!chatId) return { ok: false, code: 'invalid_chat', error: '缺少对话 ID' };
            const store = getStore();
            const chats = store?.get('chats');
            const chat = Array.isArray(chats) ? chats.find(c => c && c.id === chatId) : null;
            if (!chat) return { ok: false, code: 'not_found', error: '对话不存在或已被删除' };
            const runStore = require('./agent/session').getDefaultRunStore();
            return require('./agent/trajectoryExport').buildChatTrajectoryExport({ chat, runStore });
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取运行轨迹失败' };
        }
    });

    // Agent permission grade (PA-B1): authoritative main-process state, changed
    // only through these channels. full-auto is reachable solely after a native
    // confirmation that mints a one-time token; standard/readonly need no dialog
    // because they never widen anything.
    handleTrusted('get-permission-mode-confirmation', () => fullAutoConfirmationPayload());

    handleTrusted('request-agent-permission-mode', async (event, payload = {}) => {
        try {
            const chatId = typeof payload?.chatId === 'string' ? payload.chatId : '';
            const mode = payload?.mode;
            const isDanger = mode === 'danger-full-access';
            if (!chatId || (mode !== 'full-auto' && !isDanger)) {
                return { ok: false, code: 'invalid_request', error: '仅全自动权限需要确认' };
            }
            const permissionState = require('./agent/permissionState');
            const workspaces = require('./agent/workspaces');
            const resolved = workspaces.resolveWorkspace(payload?.workspaceId);
            if (!resolved || !resolved.workspace) {
                return { ok: false, code: 'workspace_unavailable', error: '未选择可用工作区，不能开启全自动权限' };
            }
            const workspaceId = resolved.workspace.id;
            // V21-A1: always require a stored chat whose workspaceId equals the
            // requested (registered) workspace. An empty chats store must
            // reject as chat_not_found, never skip the check as a wildcard.
            // A chat without workspaceId (legacy, or after its workspace was
            // removed) is not eligible for full-auto until it is bound again.
            const store = getStore();
            const chats = Array.isArray(store.get('chats')) ? store.get('chats') : [];
            const chat = chats.find(item => item && item.id === chatId);
            if (!chat) {
                return { ok: false, code: 'chat_not_found', error: '对话不存在或尚未保存，无法开启全自动权限' };
            }
            const chatWorkspaceId = typeof chat.workspaceId === 'string' && chat.workspaceId ? chat.workspaceId : '';
            if (!chatWorkspaceId || chatWorkspaceId !== workspaceId) {
                return { ok: false, code: 'workspace_mismatch', error: '对话当前工作区与授权工作区不一致，请重新选择工作区' };
            }
            // R12: external engine chats never get a full-auto grant.
            if (require('./agent/external/backendRegistry').isExternalBackend(chat.backend)) {
                return { ok: false, code: 'external_full_auto_unsupported', error: '外部引擎对话不支持全自动权限' };
            }
            // Single-flight per (chatId, workspaceId, mode): concurrent UI/mirror triggers
            // share ONE confirmation window and one result instead of stacking dialogs.
            const confirmKey = chatId + '|' + workspaceId + '|' + mode;
            const existingConfirm = pendingPermissionConfirms.get(confirmKey);
            if (existingConfirm) return existingConfirm;
            const runConfirm = (async () => {
            const sender = event?.sender || null;
            const senderFrame = event?.senderFrame || null;
            if (!isSenderAlive(sender, senderFrame)) {
                return { ok: false, code: 'sender_unavailable', error: '窗口不可用，无法确认授权' };
            }
            const epochAtStart = permissionLifecycleEpoch;
            if (!skipPermissionModeConfirmation()) {
                const facts = isDanger ? DANGER_FULL_ACCESS_CONFIRMATION_FACTS : FULL_AUTO_CONFIRMATION_FACTS;
                const detail = [
                    `对话：${chat?.title || chatId}`,
                    `工作区：${resolved.workspace.path}`,
                    '',
                    ...facts
                ].join('\n');
                const win = sender?.getOwnerBrowserWindow?.() || null;
                const permissionConfirmDialog = require('./permissionConfirmDialog');
                const answer = await permissionConfirmDialog.showStyledPermissionConfirm({
                    parentWindow: win,
                    options: {
                    type: 'warning',
                    title: isDanger ? '确认开启无沙箱全自动权限（danger-full-access）' : '确认开启全自动权限',
                    message: isDanger ? '确认开启无沙箱全自动权限？' : '确认开启全自动权限？',
                    detail,
                    confirmLabel: isDanger ? '确认开启无沙箱' : '确认开启',
                    cancelLabel: '取消',
                    isDanger,
                    buttons: isDanger ? ['确认开启无沙箱', '取消'] : ['确认开启', '取消'],
                    defaultId: 1,
                    cancelId: 1,
                    noLink: true
                    }
                });
                // PB-A2: if the window reloaded/navigated (or was destroyed) while
                // the dialog was open, discard the stale confirmation.
                if (epochAtStart !== permissionLifecycleEpoch || !isSenderAlive(sender, senderFrame)) {
                    return { ok: false, code: 'confirm_stale', error: '窗口已重新加载或导航，授权确认已失效，请重新确认' };
                }
                if (!answer || answer.response !== 0) {
                    return { ok: false, code: 'confirm_cancelled', error: '已取消开启全自动权限，权限档未改变' };
                }
            } else if (epochAtStart !== permissionLifecycleEpoch || !isSenderAlive(sender, senderFrame)) {
                return { ok: false, code: 'confirm_stale', error: '窗口已重新加载或导航，授权确认已失效，请重新确认' };
            }
            // PB-A2: do NOT grant here. Only mint a one-time token bound to
            // (chatId, workspaceId); the grant is written when the token is
            // consumed by set-agent-permission-mode.
            const grantId = 'pm-grant-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
            const confirmedAt = Date.now();
            const confirmationToken = mintPermissionModeToken(chatId, workspaceId, grantId, confirmedAt, mode);
            return {
                ok: true, mode, workspaceId, grantId, confirmedAt,
                confirmationToken, requiresApply: true
            };
            })();
            pendingPermissionConfirms.set(confirmKey, runConfirm);
            const cleanup = () => {
                if (pendingPermissionConfirms.get(confirmKey) === runConfirm) pendingPermissionConfirms.delete(confirmKey);
            };
            runConfirm.then(cleanup, cleanup);
            return runConfirm;
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '授权确认失败' };
        }
    });

    handleTrusted('set-agent-permission-mode', (event, payload = {}) => {
        try {
            const chatId = typeof payload?.chatId === 'string' ? payload.chatId : '';
            const mode = payload?.mode;
            const isDanger = mode === 'danger-full-access';
            if (!chatId || (mode !== 'readonly' && mode !== 'standard' && mode !== 'full-auto' && !isDanger)) {
                return { ok: false, code: 'invalid_request', error: '参数不完整' };
            }
            const permissionState = require('./agent/permissionState');
            const before = permissionState.getPermissionState(chatId);
            let grantId = null;
            let confirmedAt = null;
            let workspaceId = null;
            if (mode === 'full-auto' || isDanger) {
                // R12: reject before consuming the token when the chat is external.
                try {
                    const chats = Array.isArray(getStore()?.get('chats')) ? getStore().get('chats') : [];
                    const chat = chats.find(item => item && item.id === chatId);
                    if (chat && require('./agent/external/backendRegistry').isExternalBackend(chat.backend)) {
                        return { ok: false, code: 'external_full_auto_unsupported', error: '外部引擎对话不支持全自动权限' };
                    }
                } catch (_) { /* fall through to token check */ }
                const consumed = consumePermissionModeToken(chatId, payload?.confirmationToken);
                if (!consumed.ok) return { ok: false, code: consumed.code, error: consumed.error };
                if ((consumed.mode || 'full-auto') !== mode) {
                    return { ok: false, code: 'confirm_token_invalid', error: '授权确认凭据类型不匹配，请重新确认' };
                }
                const workspaces = require('./agent/workspaces');
                const resolved = workspaces.resolveWorkspace(consumed.workspaceId);
                if (!resolved || !resolved.workspace) {
                    return { ok: false, code: 'workspace_unavailable', error: '授权确认的工作区已不可用，请重新确认' };
                }
                grantId = consumed.grantId;
                confirmedAt = consumed.confirmedAt;
                workspaceId = resolved.workspace.id;
                if (isDanger) permissionState.grantDangerFullAccess(chatId, { grantId, confirmedAt, workspaceId });
                else permissionState.grantFullAuto(chatId, { grantId, confirmedAt, workspaceId });
            } else {
                if (payload.resetToWorkspaceDefault === true && mode === 'standard') {
                    permissionState.clearPermissionState(chatId);
                } else {
                    permissionState.setPermissionState(chatId, mode, {
                        grantId: null, confirmedAt: null, confirmedBy: null, workspaceId: null
                    });
                }
                removePermissionModeTokensForChats([chatId]);
            }
            const state = permissionState.getPermissionState(chatId);
            require('./agent/loop').notePermissionModeChange(chatId, {
                mode: isDanger ? 'full-auto' : mode,
                action: (mode === 'full-auto' || isDanger) ? 'grant' : 'set',
                grantId: state.grantId || null, confirmedAt: state.confirmedAt || null,
                workspaceId: (mode === 'full-auto' || isDanger) ? (state.workspaceId || workspaceId || null) : null
            });
            return {
                ok: true, mode: state.mode,
                previousMode: before.mode,
                ...(state.dangerFullAccess ? { dangerFullAccess: true } : {}),
                ...(state.grantId ? { grantId: state.grantId } : {}),
                ...(state.confirmedAt ? { confirmedAt: state.confirmedAt } : {}),
                ...(state.workspaceId ? { workspaceId: state.workspaceId } : {})
            };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '切换权限档失败' };
        }
    });

    handleTrusted('list-agent-runs', (event, payload = {}) => {
        try {
            const runs = require('./agent/session').getDefaultRunStore().listRuns({
                chatId: payload?.chatId, status: payload?.status, permissionMode: payload?.permissionMode,
                // v2.4 A: subagent filters; includeSubagents defaults to false so
                // the regular run list never shows child runs unless asked.
                parentRunId: payload?.parentRunId, rootRunId: payload?.rootRunId, depth: payload?.depth,
                includeSubagents: payload?.includeSubagents === true
            });
            // Return the plain array (UI normalizeRunList accepts both; v2
            // acceptance reads it directly). The array itself carries `ok`.
            try { Object.defineProperty(runs, 'ok', { value: true, enumerable: false }); } catch (_) {}
            return runs;
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取运行列表失败', runs: [] };
        }
    });

    // M4: agentModelSupport memory (main-process owned) and its reset entry.
    const getAgentModelSupport = () => {
        try {
            const providerCompat = require('./agent/providerCompat');
            const store = getStore();
            return { ok: true, entries: providerCompat.listModelSupport(store), agentModelSupport: JSON.parse(JSON.stringify(store.get('agentModelSupport') || {})) };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '读取模型能力记忆失败', entries: [] };
        }
    };
    handleTrusted('get-agent-model-support', getAgentModelSupport);
    const resetAgentModelSupport = (event, payload = {}) => {
        try {
            const providerCompat = require('./agent/providerCompat');
            const store = getStore();
            const filter = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
            const removed = providerCompat.clearModelToolsSupport(store, filter);
            return { ok: true, removed, entries: providerCompat.listModelSupport(store) };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || '重置模型能力记忆失败' };
        }
    };
    handleTrusted('reset-agent-model-support', resetAgentModelSupport);
    handleTrusted('clear-agent-model-support', resetAgentModelSupport);

    onTrusted('update-titlebar-theme', (event, theme) => {
        updateTitlebarTheme(theme);
    });

    // Window Management API
    handleTrusted('is-maximized', () => {
        const { getMainWindow } = require('./window');
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
            return mainWindow.isMaximized();
        }
        return false;
    });

    handleTrusted('maximize-window', () => {
        const { getMainWindow } = require('./window');
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMaximized()) {
            mainWindow.maximize();
        }
        return true;
    });

    handleTrusted('unmaximize-window', () => {
        const { getMainWindow } = require('./window');
        const mainWindow = getMainWindow();
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()) {
            mainWindow.unmaximize();
        }
        return true;
    });

    // Connection test (for providers that may not support /models)
    handleTrusted('test-provider-connection', async (event, payload) => {
        const { endpoint, apiKey, modelName, providerId } = payload || {};
        if (!endpoint) return { ok: false, error: 'Missing endpoint' };
        if (!modelName) return { ok: false, error: 'Missing modelName' };

        const credentials = resolveProviderRequest({ providerId, endpoint, apiKey });
        if (credentials.error) {
            const missing = require('./llm/discovery').isMissingCredential(credentials.error);
            return { ok: false, ...(missing ? { code: 'MISSING_CREDENTIAL' } : {}), error: credentials.error };
        }
        const { endpoint: resolvedEndpoint, apiKey: resolvedKey } = credentials;
        // v2.3 M3: structured result via the protocol-aware discovery module
        // ({ok, code?, status?, requestId?, latencyMs, model, usage?}).
        return require('./llm/discovery').testProviderConnection({
            endpoint: resolvedEndpoint,
            apiKey: resolvedKey,
            redactKeys: [resolvedKey, apiKey].filter(Boolean),
            modelName,
            fetchWithFallback: fetchChatCompletionWithFallback,
            timeoutMs: 12000
        });
    });

    // One-shot summarization (context compression)
    handleTrusted('summarize-chat', async (event, payload) => {
        const { endpoint, apiKey, modelName, providerId, systemPrompt, messages, max_tokens, temperature } = payload || {};
        if (!endpoint) return { ok: false, error: 'Missing endpoint' };
        if (!modelName) return { ok: false, error: 'Missing modelName' };

        const credentials = resolveProviderRequest({ providerId, endpoint, apiKey });
        if (credentials.error) return { ok: false, error: credentials.error };
        const { endpoint: resolvedEndpoint, apiKey: resolvedKey } = credentials;

        const controller = new AbortController();
        const timeoutMs = 45000;
        const t = setTimeout(() => controller.abort(), timeoutMs);

        const start = Date.now();
        try {
            const apiMessages = [
                ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
                ...((messages || []).map(m => ({ role: m.role, content: m.content })))
            ];

            const { response: resp, url: usedUrl } = await fetchChatCompletionWithFallback(
                resolvedEndpoint,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${resolvedKey}`
                    },
                    body: JSON.stringify({
                        model: modelName,
                        stream: false,
                        temperature: (temperature != null ? temperature : 0.2),
                        max_tokens: max_tokens || 800,
                        messages: apiMessages
                    })
                },
                controller
            );

            const latencyMs = Date.now() - start;
            const text = await resp.text();

            if (!resp.ok) {
                return {
                    ok: false,
                    status: resp.status,
                    latencyMs,
                    error: require('./llm/providerSchema').redactSecrets(text || `HTTP ${resp.status}`, [resolvedKey, apiKey]).slice(0, 800),
                    url: usedUrl
                };
            }

            let json = null;
            try { json = JSON.parse(text); } catch (e) { }
            const usedModel = json?.model || modelName;
            const usage = json?.usage || null;
            const content = json?.choices?.[0]?.message?.content ?? '';

            return {
                ok: true,
                latencyMs,
                model: usedModel,
                usage,
                summary: String(content || '').trim(),
                url: usedUrl
            };
        } catch (err) {
            const latencyMs = Date.now() - start;
            const aborted = err?.name === 'AbortError';
            return {
                ok: false,
                latencyMs,
                error: aborted ? `Timeout after ${timeoutMs}ms` : require('./llm/providerSchema').redactSecrets(err?.message || String(err), [resolvedKey, apiKey])
            };
        } finally {
            clearTimeout(t);
        }
    });

    // Fetch models from provider endpoint (resolves API key server-side)
    handleTrusted('fetch-provider-models', async (event, payload) => {
        const { endpoint, apiKey, providerId } = payload || {};
        if (!endpoint) return { ok: false, error: 'Missing endpoint' };

        const credentials = resolveProviderRequest({ providerId, endpoint, apiKey });
        if (credentials.error) {
            const missing = require('./llm/discovery').isMissingCredential(credentials.error);
            if (missing) return { ok: true, models: [], code: 'MISSING_CREDENTIAL' };
            return { ok: false, error: credentials.error };
        }
        const { endpoint: resolvedEndpoint, apiKey: resolvedKey } = credentials;
        // v2.3 M3: protocol-aware discovery (GET {baseURL}/models + Bearer,
        // 4 MiB body cap, normalized {id,name,contextWindow,maxOutputTokens}).
        let protocol = 'openai-completions';
        try {
            const settings = getStore()?.get('settings');
            const storedProvider = Array.isArray(settings?.providers)
                ? settings.providers.find(item => item && item.id === providerId) : null;
            if (storedProvider && typeof storedProvider.protocol === 'string') protocol = storedProvider.protocol;
        } catch (_) { /* default protocol */ }
        return require('./llm/discovery').discoverProviderModels({
            endpoint: resolvedEndpoint,
            apiKey: resolvedKey,
            protocol,
            timeoutMs: 12000
        });
    });

    // Generic: save arbitrary JSON data to a file via native save dialog
    handleTrusted('save-json-file', async (event, { data, defaultName, title }) => {
        const win = event.sender.getOwnerBrowserWindow?.() || null;
        const result = await dialog.showSaveDialog(win, {
            title: title || '保存文件',
            defaultPath: defaultName || `export_${new Date().toISOString().slice(0, 10)}.json`,
            filters: [{ name: 'JSON', extensions: ['json'] }]
        });

        if (result.canceled || !result.filePath) {
            return { ok: false, canceled: true };
        }

        try {
            fs.writeFileSync(result.filePath, JSON.stringify(data, null, 2), 'utf-8');
            return { ok: true, filePath: result.filePath };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    });

    // Save provider profiles to a file via native save dialog.
    // v2.1.1 S1: the default export never contains API keys — the apiKey
    // field is omitted entirely and masked values are never resolved here.
    handleTrusted('export-providers-to-file', async (event, providers) => {
        if (!Array.isArray(providers) || providers.length === 0) {
            return { ok: false, error: 'No providers to export' };
        }

        const providerSchema = require('./llm/providerSchema');
        const resolved = providers.map(p => {
            if (!p || typeof p !== 'object') return null;
            const r = {};
            for (const key of providerSchema.PROVIDER_FIELDS) {
                if (Object.prototype.hasOwnProperty.call(p, key)) r[key] = p[key];
            }
            delete r.apiKey;
            return r;
        }).filter(Boolean);

        const win = event.sender?.getOwnerBrowserWindow?.() || null;
        const result = await dialog.showSaveDialog(win, {
            title: '导出服务商配置',
            defaultPath: `providers_export_${new Date().toISOString().slice(0, 10)}.json`,
            filters: [{ name: 'JSON', extensions: ['json'] }]
        });

        if (result.canceled || !result.filePath) {
            return { ok: false, canceled: true };
        }

        try {
            fs.writeFileSync(result.filePath, JSON.stringify(resolved, null, 2), 'utf-8');
            return { ok: true, filePath: result.filePath };
        } catch (err) {
            return { ok: false, error: providerSchema.redactSecrets(err?.message || String(err), providers.map(p => p && p.apiKey)) };
        }
    });

    const resolveRegisteredWorkspaceRoot = workspaceId => {
        try {
            const workspaces = require('./agent/workspaces');
            const r = workspaces.resolveWorkspace(workspaceId || 'ws-default');
            return r && r.workspace && r.workspace.path ? r.workspace.path : null;
        } catch (_) { return null; }
    };
    require('./localTerminal').registerLocalTerminalIpc(handleTrusted, resolveRegisteredWorkspaceRoot);
    require('./workspaceFiles').registerWorkspaceFilesIpc(
        handleTrusted, resolveRegisteredWorkspaceRoot, require('electron').shell || null
    );
    // Legacy silent sandbox fallback removed (DSH-style per-command approval instead).
    try { getStore()?.delete?.('sandboxLabelFallbackFullAuto'); } catch (_) {}
    const wechatModule = require('./wechat');
    wechatModule.registerWechatBotIpc(handleTrusted, wechatModule.getWechatBotManager(), { registry: wechatModule.getWechatAccountRegistry() });
}

module.exports = {
    setupIpcHandlers,
    isTrustedIpcSender
};
