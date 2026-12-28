// externalEngines.js - v2.2 M1 外部引擎设置页与按对话后端选择

let externalBackends = [];
let externalBound = false;
let externalBackendsLoaded = false;
let externalDetectSources = {};
// v2.3 M5: known external backend ids (registry-backed; static fallback for
// code paths that run before the first list-external-backends response).
const KNOWN_EXTERNAL_BACKENDS = ['codex-cli', 'dsh-acp'];
function isExternalBackendId(backendId) {
    if (!backendId || backendId === 'builtin') return false;
    if (externalBackends.some(item => item && item.id === backendId)) return true;
    return KNOWN_EXTERNAL_BACKENDS.includes(backendId);
}
function externalBackendName(backendId) {
    const found = externalBackends.find(item => item && item.id === backendId);
    if (found && found.name) return found.name;
    return backendId === 'dsh-acp' ? 'DSH (ACP)' : (backendId === 'codex-cli' ? 'Codex CLI' : '外部引擎');
}

// Readiness of the codex-cli engine as last seen by the main-process probe.
// Returns { known, ready, reason } — `known` is false until the first list
// call so the renderer never blocks a switch on stale/unknown data.
function externalBackendReadiness(backendId = 'codex-cli') {
    if (!externalBackendsLoaded) return { known: false, ready: true, reason: '' };
    const backend = externalBackends.find(item => item && item.id === backendId);
    if (!backend) return { known: true, ready: false, reason: '外部引擎未配置：请先在 设置 → 外部引擎 选择可执行文件并启用。' };
    if (backend.configured !== true) return { known: true, ready: false, reason: '外部引擎未配置：请先在 设置 → 外部引擎 选择可执行文件并启用。' };
    if (backend.enabled !== true) return { known: true, ready: false, reason: '外部引擎未启用：请在 设置 → 外部引擎 打开启用开关。' };
    if (backend.available !== true) {
        const labels = { not_found: '未找到可执行文件', version_too_old: '版本过低', probe_timeout: '检测超时', probe_failed: '检测失败' };
        return { known: true, ready: false, reason: '外部引擎不可用：' + (labels[backend.reason] || backend.reason || '未知原因') + '。请到 设置 → 外部引擎 检查。' };
    }
    return { known: true, ready: true, reason: '' };
}

function externalBackendStatusText(backend) {
    if (!backend) return '未知';
    if (backend.configured !== true) return '未配置';
    if (backend.enabled !== true) return '已配置（未启用）';
    if (backend.available !== true) {
        const reason = backend.reason || 'unavailable';
        const labels = {
            not_configured: '未配置可执行文件',
            not_found: '未找到可执行文件',
            version_too_old: '版本过低（需要 ' + (backend.minVersion || '') + '）',
            probe_timeout: '检测超时',
            not_executable: '不是可执行文件',
            probe_failed: '检测失败'
        };
        return '不可用：' + (labels[reason] || reason);
    }
    return '可用' + (backend.version ? '（' + backend.version + '）' : '');
}

function externalEngineLabel(backendId) {
    return externalBackendName(backendId);
}

async function refreshExternalBackends() {
    try {
        const result = await window.api.listExternalBackends();
        externalBackends = result && Array.isArray(result.backends) ? result.backends : [];
        externalBackendsLoaded = true;
    } catch (_) {
        externalBackends = [];
        externalBackendsLoaded = false;
    }
    return externalBackends;
}

function renderExternalEngineSettings() {
    const container = document.getElementById('external-engine-list');
    if (!container) return;
    container.innerHTML = '';
    if (!externalBackends.length) {
        const empty = document.createElement('div');
        empty.className = 'external-engine-empty';
        empty.textContent = '暂无外部引擎。';
        container.appendChild(empty);
        return;
    }
    for (const backend of externalBackends) {
        const item = document.createElement('div');
        item.className = 'external-engine-item';
        item.dataset.backendId = backend.id;
        const title = document.createElement('div');
        title.className = 'external-engine-title';
        const name = document.createElement('strong');
        name.textContent = backend.name || backend.id;
        const badge = document.createElement('span');
        badge.className = 'external-engine-status';
        badge.textContent = externalBackendStatusText(backend);
        badge.dataset.state = backend.available ? 'available' : (backend.configured ? 'unavailable' : 'unconfigured');
        title.append(name, badge);

        const hint = document.createElement('p');
        hint.className = 'external-engine-hint';
        const backendLabel = backend.name || backend.id || '外部引擎';
        const srcLabel = externalDetectSources[backend.id] || '';
        hint.textContent = backend.configured
            ? '已配置可执行文件（路径只在主进程保存）' + (srcLabel ? ' · 来源：' + srcLabel : '') + '。版本基线 ' + (backend.minVersion || '') + '。'
            : '尚未选择 ' + backendLabel + ' 可执行文件；可点上方「自动检测本机引擎」或手动选择。';

        const actions = document.createElement('div');
        actions.className = 'external-engine-actions';
        const chooseBtn = document.createElement('button');
        chooseBtn.type = 'button';
        chooseBtn.className = 'btn btn-ghost btn-sm external-engine-choose';
        chooseBtn.textContent = backend.configured ? '重新选择可执行文件…' : '选择可执行文件…';
        chooseBtn.addEventListener('click', () => void chooseExternalEnginePath(backend.id));

        const testBtn = document.createElement('button');
        testBtn.type = 'button';
        testBtn.className = 'btn btn-ghost btn-sm external-engine-test';
        testBtn.textContent = '测试连接';
        testBtn.disabled = backend.configured !== true;
        testBtn.addEventListener('click', () => void testExternalEngine(backend.id, item));

        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn btn-ghost btn-sm external-engine-clear';
        clearBtn.textContent = '清除';
        clearBtn.disabled = backend.configured !== true;
        clearBtn.addEventListener('click', () => void clearExternalEnginePath(backend.id));

        const enabledLabel = document.createElement('label');
        enabledLabel.className = 'external-engine-enabled';
        const enabledInput = document.createElement('input');
        enabledInput.type = 'checkbox';
        enabledInput.className = 'external-engine-enabled-input';
        enabledInput.checked = backend.enabled === true;
        enabledInput.disabled = backend.configured !== true;
        enabledInput.addEventListener('change', () => void setExternalEngineEnabled(backend.id, enabledInput.checked));
        enabledLabel.append(enabledInput, document.createTextNode(' 启用该外部引擎'));

        actions.append(chooseBtn, testBtn, clearBtn, enabledLabel);
        const result = document.createElement('div');
        result.className = 'external-engine-result';
        result.setAttribute('role', 'status');
        result.setAttribute('aria-live', 'polite');
        item.append(title, hint, actions, result);
        container.appendChild(item);
    }
}

async function initExternalEngineSettings() {
    if (!externalBound) {
        externalBound = true;
    }
    const autoBtn = document.getElementById('auto-detect-external-btn');
    if (autoBtn && !autoBtn.__autoDetectBound) {
        autoBtn.__autoDetectBound = true;
        autoBtn.addEventListener('click', () => void autoDetectExternalEngines());
    }
    await refreshExternalBackends();
    renderExternalEngineSettings();
    if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') {
        try { Agent.syncHeader(); } catch (_) { /* ignore */ }
    }
    syncExternalFallback();
}

async function chooseExternalEnginePath(backendId) {
    try {
        const result = await window.api.chooseExternalEnginePath({ backendId });
        if (result && result.canceled) return;
        if (!result || result.ok !== true) {
            if (typeof showNotification === 'function') showNotification((result && result.error) || '选择可执行文件失败', 'error');
            return;
        }
        await initExternalEngineSettings();
        if (typeof showNotification === 'function') showNotification('已保存外部引擎路径（仅主进程可见）', 'success', 3000);
    } catch (error) {
        if (typeof showNotification === 'function') showNotification('选择失败：' + (error && error.message ? error.message : error), 'error');
    }
}

async function autoDetectExternalEngines() {
    const btn = document.getElementById('auto-detect-external-btn');
    const statusEl = document.getElementById('external-detect-status');
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = '正在扫描系统 PATH 与常见安装目录…';
    try {
        const res = window.api && typeof window.api.detectExternalEngines === 'function'
            ? await window.api.detectExternalEngines({}) : { ok: false, error: '当前环境不支持自动检测' };
        if (!res || !res.ok) {
            if (statusEl) statusEl.textContent = (res && res.error) || '自动检测失败';
            return;
        }
        externalDetectSources = {};
        const results = Array.isArray(res.results) ? res.results : [];
        for (const r of results) {
            if (r && r.found && r.source) externalDetectSources[r.backendId] = r.source === 'path' ? '系统 PATH' : '常见安装目录';
        }
        await initExternalEngineSettings();
        const foundReady = results.filter(r => r && r.found && r.configured);
        const foundNames = foundReady.map(r => (r.name || r.backendId) + (r.version ? ' ' + r.version : '')).join('、');
        const notFound = results.filter(r => r && (!r.found || !r.configured)).map(r => r.name || r.backendId);
        const summary = (foundReady.length ? '检测到 ' + foundNames : '未检测到可用外部引擎')
            + (notFound.length ? '；未找到：' + notFound.join('、') : '');
        if (statusEl) statusEl.textContent = foundNames ? summary : summary + '，可手动选择可执行文件。';
        if (typeof showNotification === 'function') {
            showNotification(foundReady.length
                ? summary + '。如需使用请勾选对应卡片的「启用该外部引擎」。'
                : summary, foundReady.length ? 'success' : 'warning', 5000);
        }
        if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
    } catch (error) {
        if (statusEl) statusEl.textContent = '自动检测出错：' + (error?.message || error);
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function clearExternalEnginePath(backendId) {
    try {
        const result = await window.api.clearExternalEnginePath({ backendId });
        if (!result || result.ok !== true) {
            if (typeof showNotification === 'function') showNotification((result && result.error) || '清除失败', 'error');
            return;
        }
        await initExternalEngineSettings();
    } catch (error) {
        if (typeof showNotification === 'function') showNotification('清除失败：' + (error && error.message ? error.message : error), 'error');
    }
}

async function setExternalEngineEnabled(backendId, enabled) {
    try {
        const result = await window.api.setExternalEngineEnabled({ backendId, enabled: enabled === true });
        if (!result || result.ok !== true) {
            if (typeof showNotification === 'function') {
                showNotification(result && result.code === 'not_configured' ? '请先选择可执行文件再启用' : ((result && result.error) || '切换失败'), 'warning', 4000);
            }
        }
        await initExternalEngineSettings();
        if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
    } catch (error) {
        if (typeof showNotification === 'function') showNotification('切换失败：' + (error && error.message ? error.message : error), 'error');
    }
}

async function testExternalEngine(backendId, item) {
    const out = item && item.querySelector ? item.querySelector('.external-engine-result') : null;
    if (out) { out.textContent = '测试中…'; out.className = 'external-engine-result'; }
    try {
        const result = await window.api.testExternalEngine({ backendId });
        const ok = !!(result && result.ok === true);
        const text = ok
            ? '连接成功 · 版本 ' + (result.version || '未知') + ' · 握手 ' + (result.stage || 'initialize')
            : '连接失败：' + ((result && (result.message || result.code)) || '未知错误');
        if (out) { out.textContent = text; out.className = 'external-engine-result ' + (ok ? 'ok' : 'fail'); }
        await initExternalEngineSettings();
    } catch (error) {
        if (out) { out.textContent = '测试失败：' + (error && error.message ? error.message : error); out.className = 'external-engine-result fail'; }
    }
}

// --- per-chat backend selection ---------------------------------------------

function currentChatBackend() {
    const chat = (state.chats || []).find(item => item && item.id === state.currentChatId);
    return chat && isExternalBackendId(chat.backend) ? chat.backend : 'builtin';
}

// v2.3 M5: pick the backend to switch to when toggling from builtin: prefer an
// external engine that is ready (codex-cli first, then dsh-acp).
function preferredExternalBackend() {
    for (const id of KNOWN_EXTERNAL_BACKENDS) {
        const readiness = externalBackendReadiness(id);
        if (!readiness.known || readiness.ready) return id;
    }
    return KNOWN_EXTERNAL_BACKENDS[0];
}

// True only when at least one external engine is configured, enabled and
// available. Until then the header badge is a passive status label.
function anyExternalBackendReady() {
    if (!externalBackendsLoaded) return false;
    return KNOWN_EXTERNAL_BACKENDS.some(id => externalBackendReadiness(id).ready === true);
}

// Switch the current chat backend. Empty chats switch immediately; chats with
// messages need confirmation because the old transcript stays builtin-only.
function selectChatBackend(backendId, options = {}) {
    const chat = (state.chats || []).find(item => item && item.id === state.currentChatId);
    if (!chat) return false;
    if (chat.legacyComparison) {
        if (typeof showNotification === 'function') showNotification('旧对比记录为只读，不能切换引擎。', 'info', 4000);
        return false;
    }
    const target = isExternalBackendId(backendId) ? backendId : 'builtin';
    if ((chat.backend || 'builtin') === target) return true;
    if (typeof isChatBusy === 'function' && isChatBusy()) {
        if (typeof showNotification === 'function') showNotification('任务运行中，结束后才能切换引擎。', 'warning', 4000);
        return false;
    }
    // AC-1/AC-7/AC-17: do not switch to an external engine that is not ready.
    // A2/AC-19: an already-external chat may still be switched back to builtin.
    if (isExternalBackendId(target)) {
        const workspace = (typeof Agent !== 'undefined' && typeof Agent.getWorkspace === 'function')
            ? Agent.getWorkspace(chat.workspaceId) : null;
        const cachePopulated = Array.isArray(state.agentWorkspaces) && state.agentWorkspaces.length > 0;
        const hasWorkspace = !!workspace || (!cachePopulated && !!chat.workspaceId);
        if (!hasWorkspace) {
            if (typeof showNotification === 'function') showNotification('外部引擎需要工作区：请先为当前对话选择工作区。', 'warning', 6000);
            return false;
        }
        const readiness = externalBackendReadiness(target);
        if (readiness.known && !readiness.ready) {
            if (typeof showNotification === 'function') showNotification(readiness.reason, 'warning', 6000);
            return false;
        }
    }
    const apply = () => {
        let downgradedFrom = null;
        if (isExternalBackendId(target)) {
            // R11: external engines only expose readonly; downgrade with a reason.
            const currentMode = typeof Agent !== 'undefined' && typeof Agent.getPermissionMode === 'function'
                ? Agent.getPermissionMode(chat) : (chat.permissionMode || 'standard');
            if (currentMode !== 'readonly') {
                downgradedFrom = currentMode;
                if (typeof Agent !== 'undefined' && typeof Agent.clearPermissionMode === 'function') {
                    try { void Agent.clearPermissionMode(chat.id); } catch (_) {}
                }
                if (typeof Agent !== 'undefined' && typeof Agent.setPermissionMode === 'function') Agent.setPermissionMode('readonly', chat);
                else chat.permissionMode = 'readonly';
            }
        }
        chat.backend = target;
        // Old external thread must not be reused after a backend switch.
        if (target === 'builtin') delete chat.externalThreads;
        if (typeof saveChats === 'function') { try { void saveChats(); } catch (_) {} }
        if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionUi === 'function') AgentUi.syncPermissionUi();
        if (typeof renderSearchableModelSelect === 'function') { try { renderSearchableModelSelect(); } catch (_) {} }
        if (typeof syncMcpSelector === 'function') { try { syncMcpSelector(); } catch (_) {} }
        if (typeof renderChatList === 'function') renderChatList();
        if (typeof showNotification === 'function') {
            if (isExternalBackendId(target) && downgradedFrom) {
                showNotification('已切换到外部引擎（' + externalBackendName(target) + '）；外部引擎仅开放只读权限，权限档已自动降为只读。', 'warning', 5000);
            } else {
                showNotification(isExternalBackendId(target) ? '本对话已切换到外部引擎（' + externalBackendName(target) + '）' : '本对话已切换到内置 Agent', 'info', 3000);
            }
        }
        return true;
    };
    const hasMessages = Array.isArray(chat.messages) && chat.messages.length > 0;
    if (!hasMessages || options.confirmed === true) return apply();
    const message = isExternalBackendId(target)
        ? '切换到外部引擎（' + externalBackendName(target) + '）？\n\n历史步骤保留可见；外部引擎从新会话开始，不继承本对话之前的上下文，也不接收本客户端的工具配置，也不会使用本客户端的 API Key。'
        : '切换回内置 Agent？\n\n已有消息会保留为历史；后续消息由内置 Agent 处理。';
    if (typeof showConfirmDialog === 'function') {
        showConfirmDialog(message, () => { void selectChatBackend(target, { confirmed: true }); }, null, { confirmText: '切换' });
        return true;
    }
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && window.confirm(message)) return apply();
    return false;
}

// Failure fallback: explicitly retry the last user message with the builtin
// Agent. The failed external assistant message (and the user message it
// answered) are removed so the retry does not duplicate the transcript; the
// external engine's side effects are never replayed.
function retryWithBuiltinAgent() {
    const chat = (state.chats || []).find(item => item && item.id === state.currentChatId);
    if (!chat) return false;
    let lastUserIndex = -1;
    for (let i = chat.messages.length - 1; i >= 0; i--) {
        if (chat.messages[i] && chat.messages[i].role === 'user') { lastUserIndex = i; break; }
    }
    if (lastUserIndex < 0) return false;
    const lastUser = chat.messages[lastUserIndex];
    const text = typeof lastUser.content === 'string'
        ? lastUser.content
        : (lastUser.content && typeof lastUser.content.content === 'string' ? lastUser.content.content : '');
    chat.messages.splice(lastUserIndex);
    chat.backend = 'builtin';
    delete chat.externalThreads;
    if (typeof saveChats === 'function') { try { void saveChats(); } catch (_) {} }
    if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
    if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionUi === 'function') AgentUi.syncPermissionUi();
    if (typeof renderSearchableModelSelect === 'function') { try { renderSearchableModelSelect(); } catch (_) {} }
    if (typeof syncMcpSelector === 'function') { try { syncMcpSelector(); } catch (_) {} }
    syncExternalFallback();
    if (typeof renderMessages === 'function') renderMessages(chat.messages);
    if (typeof messageInput !== 'undefined' && messageInput) messageInput.value = text || '';
    if (typeof showNotification === 'function') showNotification('已切换为内置 Agent 并恢复输入；请确认后重新发送（外部引擎已执行的操作不会重放）。', 'info', 6000);
    return true;
}

// Show the "retry with builtin Agent" entry when the last assistant message
// failed while running on an external backend.
function syncExternalFallback() {
    const banner = document.getElementById('agent-external-fallback');
    const chat = (state.chats || []).find(item => item && item.id === state.currentChatId);
    if (banner) {
        const messages = chat && Array.isArray(chat.messages) ? chat.messages : [];
        const last = messages.length ? messages[messages.length - 1] : null;
        const externalFailed = !!(last && last.role === 'assistant' && last.status === 'error'
            && last.agent && last.agent.backend && last.agent.backend !== 'builtin');
        banner.hidden = !externalFailed || !!(chat && chat.legacyComparison);
    }
    // AC-19: an existing external chat whose engine became unavailable still
    // shows history and can switch back to the builtin Agent.
    const unavailableBanner = document.getElementById('agent-external-unavailable');
    if (!unavailableBanner) return;
    const isExternal = !!(chat && isExternalBackendId(chat.backend) && !chat.legacyComparison);
    const readiness = externalBackendReadiness(isExternal ? chat.backend : 'codex-cli');
    const unavailable = isExternal && readiness.known && !readiness.ready;
    unavailableBanner.hidden = !unavailable;
    if (unavailable) {
        const text = unavailableBanner.querySelector('.agent-external-unavailable-text');
        if (text) text.textContent = '当前外部引擎不可用：' + readiness.reason + '历史消息仍可查看与导出，可切回自带 Agent 继续对话。';
    }
}
