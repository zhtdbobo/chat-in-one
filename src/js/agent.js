// agent.js - Renderer-side Agent data layer: mode switching, workspace cache,
// approval queue/IPC wrappers, event normalisation and the bounded message
// summary. DOM rendering lives in agentUi.js (AgentUi).
const AGENT_DEFAULT_MAX_STEPS = 0;
const AGENT_DEFAULT_SETTINGS = {
    maxSteps: 0, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
    toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false
};
const AGENT_TOOL_NAMES = {
    list_dir: '列出目录', read_file: '读取文件', write_file: '写入文件', edit_file: '编辑文件',
    grep: '搜索', fetch_url: '抓取网页', run_command: '执行命令',
    // v2.4 B: delegation tools
    subagent: '启动子 Agent', list_agents: '列出子 Agent',
    send_message: '发送消息给子 Agent', interrupt_agent: '停止子 Agent',
    // v2.5 A: skills
    skill: '加载技能'
};
const AGENT_DEFAULT_WORKSPACE_ID = 'ws-default';
const AGENT_DEFAULT_WORKSPACE_NAME = '默认工作区';

function agentApprovalMap() {
    if (!(state.agentApprovals instanceof Map)) state.agentApprovals = new Map();
    return state.agentApprovals;
}

// Context for runs that are not tracked in state.activeRequests (for example a
// run started through raw IPC after a renderer reload). Pending approvals from
// such runs must still reach the user instead of being silently ignored.
const orphanApprovalContexts = new Map();
const ORPHAN_APPROVAL_CONTEXT_LIMIT = 16;
// v2.4.x cleanup (V24-8): child approvals arrive on a derived requestId
// (`${parent}#saN`) that has no agent-run-start context of its own. Cache the
// bounded workspace snapshot from agent-subagent-start so the approval card
// (and the orphan safety net) can show the child run's workspace instead of
// falling back to the currently selected chat's workspace.
const subagentWorkspaceCache = new Map();
const SUBAGENT_WORKSPACE_CACHE_LIMIT = 32;

// v2.5 fix (V25-5): subagentId (`sa-1`) is only unique within one root tree,
// so the cache key is scoped by the parent/root requestId to keep concurrent
// chats from overwriting each other's child workspace snapshots.
function normalizeSubagentParentRequestId(value) {
    return String(value == null ? '' : value).trim().replace(/(?:#sa\d+)+$/, '').slice(0, 200);
}

function subagentWorkspaceCacheKey(parentRequestId, subagentId) {
    const id = typeof subagentId === 'string' ? subagentId.slice(0, 80) : '';
    if (!id) return '';
    const parent = normalizeSubagentParentRequestId(parentRequestId);
    return (parent ? parent + '|' : '') + id;
}

function rememberSubagentWorkspace(parentRequestId, subagentId, workspace) {
    const key = subagentWorkspaceCacheKey(parentRequestId, subagentId);
    if (!key || !workspace || typeof workspace !== 'object') return;
    const name = typeof workspace.name === 'string' ? workspace.name.slice(0, 80) : '';
    if (!name) return;
    const snapshot = {
        id: typeof workspace.id === 'string' ? workspace.id.slice(0, 80) : '',
        name,
        path: typeof workspace.path === 'string' ? workspace.path.slice(0, 1024) : ''
    };
    subagentWorkspaceCache.delete(key);
    subagentWorkspaceCache.set(key, snapshot);
    while (subagentWorkspaceCache.size > SUBAGENT_WORKSPACE_CACHE_LIMIT) {
        const oldest = subagentWorkspaceCache.keys().next().value;
        subagentWorkspaceCache.delete(oldest);
    }
}

function agentText(value) {
    return value == null ? '' : String(value);
}

// v2.5 C: context-pressure status line (same formatting rules as
// AgentUi.renderAgentStatus: Math.round + clamp 0–100 + "~" prefix).
function agentContextPercent(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(100, Math.round(num)));
}

function agentContextStatusText(budget) {
    if (!budget || typeof budget !== 'object') return '';
    const knownWindow = budget.unknownWindow !== true && Number(budget.contextWindowTokens) > 0;
    const percent = agentContextPercent(budget.percent);
    let text = (knownWindow && percent != null) ? ('上下文 ~' + percent + '%') : '上下文 未知窗口';
    const trimmed = Math.max(0, Math.floor(Number(budget.oldResultsTrimmed) || 0)) +
        Math.max(0, Math.floor(Number(budget.prunedCount) || 0));
    if (trimmed > 0) text += ' · 已裁剪 ' + trimmed + ' 处旧结果';
    return text;
}

const Agent = {
    DEFAULT_WORKSPACE_ID: AGENT_DEFAULT_WORKSPACE_ID,
    DEFAULT_WORKSPACE_NAME: AGENT_DEFAULT_WORKSPACE_NAME,

    currentChat() {
        return (state.chats || []).find(chat => chat.id === state.currentChatId) || null;
    },

    // --- v2.1 workspace grouping helpers ---------------------------------------
    getSidebarWorkspaces() {
        const raw = Array.isArray(state.agentWorkspaces) ? state.agentWorkspaces.filter(ws => ws && ws.id) : [];
        let workspaces = raw.map(ws => ({ ...ws }));
        if (!workspaces.some(ws => ws.id === AGENT_DEFAULT_WORKSPACE_ID)) {
            workspaces.unshift({
                id: AGENT_DEFAULT_WORKSPACE_ID, name: AGENT_DEFAULT_WORKSPACE_NAME,
                path: '', addedAt: 0, unavailable: true, synthetic: true
            });
        }
        // Default first; other workspaces by most recent chat activity (state.chats
        // is newest-first), then empty ones by addedAt descending.
        const activity = new Map();
        for (let index = 0; index < (state.chats || []).length; index++) {
            const chat = state.chats[index];
            const group = this.sidebarGroupOf(chat);
            if (group.kind !== 'workspace') continue;
            if (!activity.has(group.workspaceId)) activity.set(group.workspaceId, index);
        }
        const defaultWs = workspaces.find(ws => ws.id === AGENT_DEFAULT_WORKSPACE_ID);
        const others = workspaces.filter(ws => ws.id !== AGENT_DEFAULT_WORKSPACE_ID);
        others.sort((a, b) => {
            const aIndex = activity.has(a.id) ? activity.get(a.id) : null;
            const bIndex = activity.has(b.id) ? activity.get(b.id) : null;
            if (aIndex != null && bIndex != null) return aIndex - bIndex;
            if (aIndex != null) return -1;
            if (bIndex != null) return 1;
            return (Number(b.addedAt) || 0) - (Number(a.addedAt) || 0);
        });
        return defaultWs ? [defaultWs, ...others] : others;
    },

    sidebarGroupOf(chat) {
        if (!chat || typeof chat !== 'object') return { kind: 'unassigned', workspaceId: '' };
        if (chat.legacyComparison === true) return { kind: 'legacy-comparison', workspaceId: '' };
        const id = typeof chat.workspaceId === 'string' && chat.workspaceId ? chat.workspaceId : '';
        if (id === AGENT_DEFAULT_WORKSPACE_ID) return { kind: 'workspace', workspaceId: id };
        if (id && this.getWorkspace(id)) return { kind: 'workspace', workspaceId: id };
        return { kind: 'unassigned', workspaceId: '' };
    },

    // Arch compatibility helper: request-side fallback id (never used for grouping).
    effectiveWorkspaceId(chat) {
        if (chat && typeof chat.workspaceId === 'string' && chat.workspaceId) {
            if (this.getWorkspace(chat.workspaceId)) return chat.workspaceId;
            if (!Array.isArray(state.agentWorkspaces) || state.agentWorkspaces.length === 0) return chat.workspaceId;
        }
        return AGENT_DEFAULT_WORKSPACE_ID;
    },

    resolveNewChatWorkspace(workspaceId) {
        const id = typeof workspaceId === 'string' && workspaceId ? workspaceId : '';
        if (!id) return AGENT_DEFAULT_WORKSPACE_ID;
        if (this.getWorkspace(id)) return id;
        if (!Array.isArray(state.agentWorkspaces) || state.agentWorkspaces.length === 0) return id;
        return AGENT_DEFAULT_WORKSPACE_ID;
    },

    groupKeyForChat(chat) {
        const group = this.sidebarGroupOf(chat);
        if (group.kind === 'workspace') return group.workspaceId;
        return group.kind === 'legacy-comparison' ? 'legacy-comparison' : 'unassigned';
    },

    expandChatGroup(chat) {
        const key = this.groupKeyForChat(chat);
        if (!state.collapsedWorkspaces) state.collapsedWorkspaces = new Set();
        const changed = state.collapsedWorkspaces.delete(key);
        if (changed && typeof persistCollapsedWorkspaces === 'function') persistCollapsedWorkspaces();
        return key;
    },

    expandWorkspaceGroup(workspaceId) {
        if (!state.collapsedWorkspaces) state.collapsedWorkspaces = new Set();
        const changed = state.collapsedWorkspaces.delete(workspaceId);
        if (changed && typeof persistCollapsedWorkspaces === 'function') persistCollapsedWorkspaces();
    },

    getSettings() {
        const raw = state.settings && state.settings.agent && typeof state.settings.agent === 'object' ? state.settings.agent : {};
        return { ...AGENT_DEFAULT_SETTINGS, ...raw };
    },

    clampSteps(value, fallback = AGENT_DEFAULT_MAX_STEPS) {
        const number = Number(value);
        if (!Number.isFinite(number)) return fallback;
        return Math.min(500, Math.max(0, Math.round(number)));
    },

    maxStepsForChat(chat) {
        return this.clampSteps(chat?.agentConfig?.maxSteps ?? this.getSettings().maxSteps, AGENT_DEFAULT_MAX_STEPS);
    },

    getPermissionMode(chat = this.currentChat()) {
        const chatMode = chat && chat.permissionMode;
        if (['readonly', 'standard', 'full-auto'].includes(chatMode)) return chatMode;
        // PB-B1: every chat shows only its own effective grade; never fall back
        // to a global/session value from another chat.
        return 'standard';
    },

    // Session-level only: never written to chat, never saved to settings.
    setPermissionMode(mode, chat = this.currentChat()) {
        const next = ['readonly', 'standard', 'full-auto'].includes(mode) ? mode : 'standard';
        if (next === 'full-auto' && !(chat && chat.workspaceId)) return { ok: false, error: '未选择工作区，不能使用全自动权限档位' };
        if (chat) chat.permissionMode = next;
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionModeUi === 'function') {
            try { AgentUi.syncPermissionModeUi(); } catch (error) { console.error('AgentUi.syncPermissionModeUi failed:', error); }
        }
        return { ok: true, permissionMode: next };
    },

    // --- v2 Phase A (PA-B1): main-process permission grade --------------------
    // The permission grade is authoritative main-process state. The UI's chat
    // permission is only a session view of it; the actions below mirror that view
    // into the main process. setPermissionMode above stays local-only (the E2E
    // contract), so every UI-driven grade change goes through here instead.
    permissionModeApi() {
        const api = window.api || {};
        return {
            request: typeof api.requestPermissionMode === 'function' ? api.requestPermissionMode : null,
            set: typeof api.setPermissionModeAuthoritative === 'function' ? api.setPermissionModeAuthoritative : null
        };
    },

    // Ask the main process to confirm full-auto (native dialog) and then apply the
    // authoritative grade. Returns a promise so callers can react to a refusal.
    requestPermissionMode(mode, chat = this.currentChat()) {
        const api = this.permissionModeApi();
        const next = ['readonly', 'standard', 'full-auto'].includes(mode) ? mode : 'standard';
        if (!chat) return Promise.resolve({ ok: false, code: 'not_agent_chat', error: '当前没有对话' });
        if (next === 'full-auto' && !chat.workspaceId) return Promise.resolve({ ok: false, code: 'workspace_required', error: '未选择工作区，不能使用全自动权限档位' });
        if (!api.request) return Promise.resolve({ ok: false, code: 'ipc_unavailable', error: '当前版本不支持权限授权' });
        return Promise.resolve(api.request({ mode: next, chatId: chat.id, workspaceId: chat.workspaceId || null }));
    },

    applyPermissionMode(mode, chat = this.currentChat()) {
        const api = this.permissionModeApi();
        const next = ['readonly', 'standard', 'full-auto'].includes(mode) ? mode : 'standard';
        if (next === 'full-auto' && !(chat && chat.workspaceId)) return Promise.resolve({ ok: false, error: '未选择工作区，不能使用全自动权限档位' });
        if (!api.set) return Promise.resolve({ ok: false, code: 'ipc_unavailable', error: '当前版本不支持权限切换' });
        return Promise.resolve(api.set({ mode: next, chatId: chat?.id || null }));
    },

    // Full main-process round trip for a UI-driven change: for full-auto the
    // confirmation must be granted first, and the one-time token it returns is
    // what actually applies the grade.
    mirrorPermissionMode(mode, chat = this.currentChat()) {
        if (!chat) return Promise.resolve({ ok: false, code: 'no_chat' });
        const api = this.permissionModeApi();
        if (mode === 'full-auto') {
            if (!api.request || !api.set) return Promise.resolve({ ok: false, code: 'ipc_unavailable' });
            return this.requestPermissionMode('full-auto', chat)
                .then(granted => {
                    if (!granted || granted.ok !== true || !granted.confirmationToken) {
                        return { ok: false, code: granted?.code || 'confirm_failed', error: granted?.error || '未获得全自动授权' };
                    }
                    // PB-B1: if the chat was left or the grade was reverted while
                    // the native dialog was open, never apply the stale token.
                    const current = this.currentChat();
                    if (!current || current.id !== chat.id || chat.permissionMode !== 'full-auto') {
                        return { ok: false, code: 'permission_context_changed', error: '对话已切换或权限档已改变，授权确认已取消' };
                    }
                    return Promise.resolve(api.set({ mode: 'full-auto', chatId: chat.id, confirmationToken: granted.confirmationToken }))
                        .then(applied => ({ ok: applied && applied.ok === true, code: applied?.code, error: applied?.error, granted }));
                });
        }
        if (!api.set) return Promise.resolve({ ok: false, code: 'ipc_unavailable' });
        return Promise.resolve(api.set({ mode, chatId: chat.id }))
            .then(applied => ({ ok: applied && applied.ok === true, code: applied?.code, error: applied?.error }));
    },

    // Mirror one UI action into the authoritative grade and keep the local view
    // honest: if the main process refuses (or the user cancels the confirmation),
    // fall back to standard locally so the UI never claims a grade the run will
    // not get. Only an explicit main-process refusal rolls back; a missing IPC
    // (no main process) leaves the session view untouched.
    mirrorPermissionGrade(mode, chat = this.currentChat()) {
        return this.mirrorPermissionMode(mode, chat).then(outcome => {
            if (outcome && outcome.ok === true) return outcome;
            if (outcome && outcome.code === 'ipc_unavailable') return outcome;
            if (chat && this.getPermissionMode(chat) === mode) {
                const fallback = 'standard';
                chat.permissionMode = fallback;
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionModeUi === 'function') {
                    try { AgentUi.syncPermissionModeUi(); } catch (error) { console.error('AgentUi.syncPermissionModeUi failed:', error); }
                }
                if (typeof showNotification === 'function') {
                    const reason = outcome?.code === 'confirm_cancelled' ? '已取消授权' : (outcome?.error || '主进程未接受该权限切换');
                    showNotification(mode === 'full-auto'
                        ? `未开启全自动：${reason}`
                        : `权限档切换未生效：${reason}`, 'warning', 4000);
                }
            }
            return { ok: false, code: outcome?.code, error: outcome?.error };
        });
    },

    // PB-B1: clear a chat's authoritative permission state in the main process
    // (used when leaving a chat, changing its workspace or deleting it).
    clearPermissionMode(chatId) {
        if (!chatId) return Promise.resolve({ ok: false, code: 'invalid_request' });
        const chat = (state.chats || []).find(item => item && item.id === chatId);
        if (chat) chat.permissionMode = 'standard';
        const api = this.permissionModeApi();
        if (!api.set) return Promise.resolve({ ok: true, localOnly: true });
        try {
            return Promise.resolve(api.set({ mode: 'standard', chatId }))
                .then(result => ({ ok: !(result && result.ok === false), ...(result || {}) }))
                .catch(error => ({ ok: false, code: 'error', error: error?.message || String(error) }));
        } catch (error) {
            return Promise.resolve({ ok: false, code: 'error', error: error?.message || String(error) });
        }
    },

    resetChatPermissionOnWorkspaceChange(chat) {
        if (!chat || !chat.id) return;
        chat.permissionMode = 'standard';
        void this.clearPermissionMode(chat.id);
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionModeUi === 'function') {
            try { AgentUi.syncPermissionModeUi(); } catch (_) {}
        }
    },

    init() {
        const openWorkspace = () => {
            if (typeof AgentUi !== 'undefined' && typeof AgentUi.openWorkspacePopover === 'function') AgentUi.openWorkspacePopover();
            else this.openWorkspaceModal();
        };
        for (const id of ['agent-workspace-chip', 'agent-input-choose-btn']) {
            const el = document.getElementById(id);
            if (el) el.addEventListener('click', openWorkspace);
        }
        for (const id of ['agent-workspace-close-btn']) {
            const el = document.getElementById(id);
            if (el) el.addEventListener('click', () => {
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.closeWorkspacePopover === 'function') AgentUi.closeWorkspacePopover();
                else this.closeWorkspaceModal();
            });
        }
        const modal = document.getElementById('agent-workspace-modal');
        if (modal) modal.addEventListener('click', event => { if (event.target === modal) this.closeWorkspaceModal(); });
        this.syncHeader();
        void this.refreshWorkspaces();
        void this.syncRecovery();
    },

    // --- Header / workspace sync ------------------------------------------------
    syncHeader() {
        const chat = this.currentChat();
        const chatArea = document.querySelector('.chat-area');
        if (chatArea) chatArea.dataset.mode = 'agent';
        const chip = document.getElementById('agent-workspace-chip');
        if (chip) {
            const legacy = !!(chat && chat.legacyComparison);
            chip.style.display = legacy ? 'none' : 'flex';
            const workspace = this.getWorkspace(chat?.workspaceId);
            const cachePopulated = Array.isArray(state.agentWorkspaces) && state.agentWorkspaces.length > 0;
            const hasExplicit = !!(chat && chat.workspaceId);
            const valid = !!workspace || (!cachePopulated && hasExplicit);
            const invalid = !legacy && hasExplicit && !valid;
            const busy = typeof isChatBusy === 'function' && isChatBusy();
            const nameEl = document.getElementById('agent-workspace-name') || document.getElementById('agent-workspace-chip-name');
            if (nameEl) nameEl.textContent = workspace ? workspace.name
                : (invalid ? '工作区已失效，请重选'
                    : (chat?.workspaceId === AGENT_DEFAULT_WORKSPACE_ID ? AGENT_DEFAULT_WORKSPACE_NAME : '选择工作区'));
            chip.title = busy ? '任务运行中，结束后才能切换工作区'
                : (workspace ? '工作区：' + workspace.path + '（点击切换）' : (invalid ? '工作区已失效，请重选' : '选择工作区'));
            chip.classList.toggle('missing', invalid);
            if (chip.dataset) chip.dataset.workspaceState = valid ? 'selected' : (invalid ? 'invalid' : 'empty');
            if ('disabled' in chip) chip.disabled = busy;
        }
        // v2.2 M1: backend badge (builtin / Codex) + full-auto disabled for
        // external chats.
        const badge = document.getElementById('agent-backend-badge');
        if (badge) {
            const external = !!(chat && typeof isExternalBackendId === 'function' && isExternalBackendId(chat.backend));
            badge.hidden = !chat || !!chat.legacyComparison;
            if (!badge.hidden) {
                const readiness = (typeof externalBackendReadiness === 'function')
                    ? externalBackendReadiness(external ? chat.backend : 'codex-cli') : { known: false, ready: true, reason: '' };
                const engineReady = !readiness.known || readiness.ready;
                const engineLabel = typeof externalBackendName === 'function'
                    ? externalBackendName(external ? chat.backend : 'codex-cli') : 'Codex CLI';
                badge.textContent = external ? engineLabel + ' · 实验性' : '内置 Agent';
                badge.dataset.backend = external ? chat.backend : 'builtin';
                const canSwitchOut = !external && typeof anyExternalBackendReady === 'function' && anyExternalBackendReady();
                badge.dataset.engineReady = engineReady ? 'true' : 'false';
                badge.dataset.clickable = (external || canSwitchOut) ? 'true' : 'false';
                badge.setAttribute('aria-disabled', (external || canSwitchOut) ? 'false' : 'true');
                badge.title = external
                    ? '本对话由外部引擎（' + engineLabel + '）执行：实验性；外部引擎自行管理工具与权限，沙箱策略由引擎决定（点击切回内置 Agent）'
                    : (canSwitchOut ? '本对话由内置 Agent 执行（点击切换到可用外部引擎）' : '本对话由内置 Agent 执行');
            }
        }
    },

    getWorkspace(id) {
        if (!id) return null;
        return (state.agentWorkspaces || []).find(workspace => workspace.id === id) || null;
    },

    normalizeWorkspaceList(result) {
        if (Array.isArray(result)) return result;
        if (result && Array.isArray(result.workspaces)) return result.workspaces;
        return Array.isArray(state.agentWorkspaces) ? state.agentWorkspaces : [];
    },

    async initWorkspaces() {
        return this.refreshWorkspaces();
    },

    async refreshWorkspaces() {
        let list = [];
        try {
            if (window.api && typeof window.api.ensureDefaultWorkspace === 'function') {
                try { await window.api.ensureDefaultWorkspace(); } catch (_) { /* keep going */ }
            }
            if (window.api && typeof window.api.listAgentWorkspaces === 'function') {
                const result = await window.api.listAgentWorkspaces();
                list = this.normalizeWorkspaceList(result);
            }
        } catch (_) { list = Array.isArray(state.agentWorkspaces) ? state.agentWorkspaces : []; }
        state.agentWorkspaces = list;
        if (document.getElementById('agent-workspace-modal')?.style.display !== 'none') this.renderWorkspaceModal();
        this.syncHeader();
        if (typeof renderChatList === 'function') {
            try { renderChatList(); } catch (_) { /* DOM may not be ready */ }
        }
        return list;
    },

    openWorkspaceModal() {
        state.agentWorkspaceModalChatId = state.currentChatId;
        const modal = document.getElementById('agent-workspace-modal');
        if (!modal) return;
        this.renderWorkspaceModal();
        modal.style.display = 'flex';
        void this.refreshWorkspaces();
    },

    closeWorkspaceModal() {
        const modal = document.getElementById('agent-workspace-modal');
        if (modal) modal.style.display = 'none';
        state.agentWorkspaceModalChatId = null;
    },

    renderWorkspaceModal() {
        const listEl = document.getElementById('agent-workspace-list');
        if (!listEl || !document.getElementById('agent-workspace-modal')) return;
        listEl.innerHTML = '';
        const workspaces = this.getSidebarWorkspaces();
        const chat = (state.chats || []).find(item => item.id === (state.agentWorkspaceModalChatId || state.currentChatId));
        for (const workspace of workspaces) {
            const isDefault = workspace.id === AGENT_DEFAULT_WORKSPACE_ID;
            const row = document.createElement('div');
            row.className = 'agent-workspace-item' + (chat?.workspaceId === workspace.id ? ' active' : '');
            row.dataset.workspaceId = workspace.id;
            if (isDefault) row.dataset.default = 'true';
            const pick = document.createElement('button');
            pick.type = 'button';
            pick.className = 'agent-workspace-pick';
            pick.title = workspace.path || workspace.name;
            const nameEl = document.createElement('span');
            nameEl.className = 'agent-workspace-item-name';
            nameEl.textContent = workspace.name;
            if (isDefault) {
                const badge = document.createElement('span');
                badge.className = 'workspace-group-badge';
                badge.textContent = '默认';
                nameEl.appendChild(document.createTextNode(' '));
                nameEl.appendChild(badge);
            }
            const pathEl = document.createElement('span');
            pathEl.className = 'agent-workspace-item-path';
            pathEl.textContent = workspace.path || '';
            pick.append(nameEl, pathEl);
            pick.addEventListener('click', event => {
                event.stopPropagation();
                this.selectWorkspace(workspace.id);
            });
            const check = document.createElement('span');
            check.className = 'agent-workspace-check';
            check.setAttribute('aria-hidden', 'true');
            check.innerHTML = chat?.workspaceId === workspace.id ? '<i class="ph ph-check"></i>' : '';
            row.append(pick, check);
            if (!isDefault) {
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'btn btn-icon btn-ghost agent-workspace-remove';
                remove.title = '移除工作区';
                remove.dataset.workspaceId = workspace.id;
                remove.innerHTML = '<i class="ph ph-trash"></i>';
                remove.addEventListener('click', event => {
                    event.stopPropagation();
                    this.openRemoveWorkspaceConfirm(workspace.id);
                });
                row.appendChild(remove);
            }
            listEl.appendChild(row);
        }
    },

    selectWorkspace(id) {
        const chat = (state.chats || []).find(item => item.id === (state.agentWorkspaceModalChatId || state.currentChatId));
        const workspace = this.getWorkspace(id) || (id === AGENT_DEFAULT_WORKSPACE_ID
            ? { id: AGENT_DEFAULT_WORKSPACE_ID, name: AGENT_DEFAULT_WORKSPACE_NAME, path: '' } : null);
        if (!chat || !workspace) return false;
        if (chat.legacyComparison) return false;
        if (typeof isChatBusy === 'function' && isChatBusy()) {
            showNotification('任务运行中，结束后才能切换工作区', 'warning', 4000);
            return false;
        }
        if (chat.workspaceId === workspace.id && !chat.workspaceSkipped) {
            this.closeWorkspaceModal();
            return true;
        }
        this.closeWorkspaceModal();
        const hasMessages = Array.isArray(chat.messages) && chat.messages.length > 0;
        if (hasMessages) {
            this._pendingWorkspaceSwitch = { chatId: chat.id, workspaceId: workspace.id };
            const modal = document.getElementById('agent-workspace-switch-confirm');
            const desc = document.getElementById('agent-workspace-switch-desc');
            if (modal) {
                if (desc) desc.textContent = '后续消息将在新工作区「' + workspace.name + '」执行，历史步骤与记录保留，权限档将重置为标准。';
                modal.hidden = false;
                const cancel = document.getElementById('agent-workspace-switch-cancel');
                if (cancel && typeof cancel.focus === 'function') setTimeout(() => { try { cancel.focus(); } catch (_) {} }, 0);
            } else {
                // No modal available (unit harness): apply directly.
                return this.applyWorkspaceSwitch(chat, workspace);
            }
            return true;
        }
        return this.applyWorkspaceSwitch(chat, workspace);
    },

    applyWorkspaceSwitch(chat, workspace, options = {}) {
        if (!chat || !workspace) return false;
        const workspaceChanged = chat.workspaceId !== workspace.id || chat.workspaceSkipped === true;
        chat.workspaceId = workspace.id;
        delete chat.workspaceSkipped;
        if (workspaceChanged) this.resetChatPermissionOnWorkspaceChange(chat);
        this.expandWorkspaceGroup(workspace.id);
        saveChats();
        this.closeWorkspaceModal();
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.closeWorkspacePopover === 'function') AgentUi.closeWorkspacePopover();
        if (typeof renderChatList === 'function') renderChatList();
        this.syncHeader();
        showNotification((options.notice || '已切换工作区：') + workspace.name, 'success');
        return true;
    },

    resolveWorkspaceSwitch(confirmed) {
        const pending = this._pendingWorkspaceSwitch;
        this._pendingWorkspaceSwitch = null;
        const modal = document.getElementById('agent-workspace-switch-confirm');
        if (modal) modal.hidden = true;
        if (!confirmed || !pending) return false;
        const chat = (state.chats || []).find(item => item.id === pending.chatId);
        const workspace = this.getWorkspace(pending.workspaceId) || (pending.workspaceId === AGENT_DEFAULT_WORKSPACE_ID
            ? { id: AGENT_DEFAULT_WORKSPACE_ID, name: AGENT_DEFAULT_WORKSPACE_NAME, path: '' } : null);
        if (!chat || !workspace) return false;
        return this.applyWorkspaceSwitch(chat, workspace);
    },

    bindChatWorkspace(chat, workspaceId, options = {}) {
        if (!chat) return false;
        const workspace = this.getWorkspace(workspaceId) || (workspaceId === AGENT_DEFAULT_WORKSPACE_ID
            ? { id: AGENT_DEFAULT_WORKSPACE_ID, name: AGENT_DEFAULT_WORKSPACE_NAME, path: '' } : null);
        if (!workspace) return false;
        return this.applyWorkspaceSwitch(chat, workspace, options);
    },

    useDefaultWorkspaceForCurrentChat() {
        const chat = this.currentChat();
        if (!chat) return false;
        return this.bindChatWorkspace(chat, AGENT_DEFAULT_WORKSPACE_ID, { notice: '已选择工作区：' });
    },

    continueOnlyChatForCurrentChat() {
        const chat = this.currentChat();
        if (!chat) return false;
        chat.workspaceSkipped = true;
        delete chat.workspaceId;
        this.resetChatPermissionOnWorkspaceChange(chat);
        saveChats();
        this.expandWorkspaceGroup('unassigned');
        if (typeof renderChatList === 'function') renderChatList();
        this.syncHeader();
        showNotification('已选择：继续仅对话（不用工具）。', 'info', 4000);
        return true;
    },

    // Legacy alias retained for old callers/tests.
    skipWorkspace(chat = this.currentChat()) {
        if (!chat) return false;
        chat.workspaceSkipped = true;
        delete chat.workspaceId;
        this.resetChatPermissionOnWorkspaceChange(chat);
        saveChats();
        if (typeof renderChatList === 'function') renderChatList();
        this.syncHeader();
        return true;
    },

    async chooseWorkspace() {
        return this.addWorkspace();
    },

    async createChatInNewWorkspace() {
        if (typeof isChatBusy === 'function' && isChatBusy()) {
            showNotification('任务运行中，结束后才能新建对话', 'warning', 4000);
            return { ok: false, code: 'busy' };
        }
        try {
            if (!window.api || typeof window.api.addAgentWorkspace !== 'function') {
                showNotification('当前环境不支持选择工作区', 'error');
                return { ok: false };
            }
            const result = await window.api.addAgentWorkspace({});
            if (result?.canceled || result?.cancelled) return { ok: false, canceled: true };
            if (!result?.ok) {
                showNotification(result?.error || '添加工作区失败', 'error');
                return { ok: false, error: result?.error };
            }
            state.agentWorkspaces = Array.isArray(result.workspaces) ? result.workspaces : state.agentWorkspaces;
            this.closeWorkspaceModal();
            if (result.workspace) {
                this.expandWorkspaceGroup(result.workspace.id);
                if (typeof createNewChat === 'function') createNewChat(result.workspace.id);
                showNotification('已添加工作区：' + result.workspace.name + '，并新建对话', 'info', 4000);
            }
            this.renderWorkspaceModal();
            if (typeof AgentUi !== 'undefined') {
                if (typeof AgentUi.closeWorkspacePopover === 'function') AgentUi.closeWorkspacePopover();
            }
            this.syncHeader();
            return { ok: true, workspace: result.workspace };
        } catch (error) {
            showNotification('选择工作区失败：' + (error?.message || error), 'error');
            return { ok: false, error: error?.message || String(error) };
        }
    },

    async addWorkspaceOnly() {
        try {
            if (!window.api || typeof window.api.addAgentWorkspace !== 'function') {
                showNotification('当前环境不支持选择工作区', 'error');
                return { ok: false };
            }
            const result = await window.api.addAgentWorkspace({});
            if (result?.canceled || result?.cancelled) return { ok: false, canceled: true };
            if (!result?.ok) {
                showNotification(result?.error || '添加工作区失败', 'error');
                return { ok: false, error: result?.error };
            }
            state.agentWorkspaces = Array.isArray(result.workspaces) ? result.workspaces : state.agentWorkspaces;
            if (result.workspace) this.expandWorkspaceGroup(result.workspace.id);
            if (typeof renderChatList === 'function') renderChatList();
            this.syncHeader();
            return { ok: true, workspace: result.workspace };
        } catch (error) {
            showNotification('添加工作区失败：' + (error?.message || error), 'error');
            return { ok: false, error: error?.message || String(error) };
        }
    },

    async addWorkspace() {
        // UI spec §3.5: the chip modal's #agent-add-workspace-btn adds a
        // workspace and switches the current chat to it (the "add and create a
        // new chat" action is #agent-workspace-new-chat-btn → createChatInNewWorkspace).
        try {
            if (typeof isChatBusy === 'function' && isChatBusy()) {
                showNotification('任务运行中，结束后才能切换工作区', 'warning', 4000);
                return { ok: false, code: 'busy' };
            }
            if (!window.api || typeof window.api.addAgentWorkspace !== 'function') {
                showNotification('当前环境不支持选择工作区', 'error');
                return { ok: false };
            }
            const result = await window.api.addAgentWorkspace({});
            if (result?.canceled || result?.cancelled) return { ok: false, canceled: true };
            if (!result?.ok) {
                showNotification(result?.error || '添加工作区失败', 'error');
                return { ok: false, error: result?.error };
            }
            state.agentWorkspaces = Array.isArray(result.workspaces) ? result.workspaces : state.agentWorkspaces;
            const chat = (state.chats || []).find(item => item.id === (state.agentWorkspaceModalChatId || state.currentChatId));
            if (result.workspace) this.expandWorkspaceGroup(result.workspace.id);
            if (chat && result.workspace) {
                this.applyWorkspaceSwitch(chat, result.workspace);
            } else {
                if (typeof renderChatList === 'function') renderChatList();
                this.syncHeader();
            }
            this.renderWorkspaceModal();
            if (typeof AgentUi !== 'undefined' && typeof AgentUi.closeWorkspacePopover === 'function') AgentUi.closeWorkspacePopover();
            return { ok: true, workspace: result.workspace };
        } catch (error) {
            showNotification('选择工作区失败：' + (error?.message || error), 'error');
            return { ok: false, error: error?.message || String(error) };
        }
    },

    async renameWorkspace(id, name) {
        try {
            if (!window.api || typeof window.api.renameAgentWorkspace !== 'function') {
                return { ok: false, code: 'unavailable', error: '当前环境不支持重命名工作区' };
            }
            const result = await window.api.renameAgentWorkspace({ id, name });
            if (!result?.ok) return result || { ok: false, code: 'error', error: '重命名工作区失败' };
            state.agentWorkspaces = Array.isArray(result.workspaces) ? result.workspaces : state.agentWorkspaces;
            if (typeof renderChatList === 'function') renderChatList();
            this.renderWorkspaceModal();
            this.syncHeader();
            return result;
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || String(error) };
        }
    },

    openRemoveWorkspaceConfirm(id) {
        const workspace = this.getWorkspace(id);
        if (!workspace) {
            showNotification('工作区不存在', 'error');
            return false;
        }
        if (id === AGENT_DEFAULT_WORKSPACE_ID) {
            showNotification('默认工作区不能移除', 'warning');
            return false;
        }
        const modal = document.getElementById('agent-workspace-remove-confirm');
        if (!modal) return false;
        const count = (state.chats || []).filter(chat => chat && chat.workspaceId === id).length;
        const title = document.getElementById('agent-workspace-remove-title');
        const desc = document.getElementById('agent-workspace-remove-desc');
        if (title) title.textContent = '移除工作区「' + workspace.name + '」？';
        if (desc) desc.textContent = '其下 ' + count + ' 个对话将移到「未选择工作区」，不会删除磁盘上的文件夹或文件；历史保留但需重新选择工作区才能继续。';
        this._pendingRemoveWorkspaceId = id;
        modal.hidden = false;
        const cancel = document.getElementById('agent-workspace-remove-cancel');
        if (cancel && typeof cancel.focus === 'function') setTimeout(() => { try { cancel.focus(); } catch (_) {} }, 0);
        return true;
    },

    closeRemoveWorkspaceConfirm() {
        this._pendingRemoveWorkspaceId = null;
        const modal = document.getElementById('agent-workspace-remove-confirm');
        if (modal) modal.hidden = true;
    },

    async confirmRemoveWorkspace() {
        const id = this._pendingRemoveWorkspaceId;
        this.closeRemoveWorkspaceConfirm();
        if (!id) return { ok: false, code: 'invalid' };
        return this.removeWorkspace(id);
    },

    async removeWorkspace(id) {
        if (id === AGENT_DEFAULT_WORKSPACE_ID) {
            showNotification('默认工作区不能移除', 'warning');
            return { ok: false, code: 'default_workspace' };
        }
        const removedName = this.getWorkspace(id)?.name || id;
        try {
            const result = await window.api.removeAgentWorkspace({ id });
            if (!result?.ok) {
                const message = result?.code === 'in_use' ? '该工作区正在被运行中的任务使用，暂时无法移除'
                    : result?.code === 'default_workspace' ? '默认工作区不能移除'
                        : (result?.code === 'not_found' ? '工作区不存在' : (result?.error || '移除工作区失败'));
                showNotification(message, 'error');
                return { ok: false, error: result?.error };
            }
            state.agentWorkspaces = Array.isArray(result.workspaces) ? result.workspaces : (state.agentWorkspaces || []).filter(item => item.id !== id);
            const moved = new Set(Array.isArray(result.movedChatIds) ? result.movedChatIds : []);
            for (const chat of state.chats || []) {
                if (chat.workspaceId === id || moved.has(chat.id)) {
                    delete chat.workspaceId;
                    delete chat.workspaceSkipped;
                    chat.permissionMode = 'standard';
                }
            }
            this.expandWorkspaceGroup('unassigned');
            if (typeof renderChatList === 'function') renderChatList();
            this.renderWorkspaceModal();
            this.syncHeader();
            if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionModeUi === 'function') {
                try { AgentUi.syncPermissionModeUi(); } catch (_) {}
            }
            showNotification('已移除工作区：' + removedName, 'info', 3000);
            return { ok: true, workspaces: result.workspaces, movedChatIds: result.movedChatIds || [], movedCount: result.movedCount || 0 };
        } catch (error) {
            showNotification('移除工作区失败：' + (error?.message || error), 'error');
            return { ok: false, error: error?.message || String(error) };
        }
    },

    async repairDefaultWorkspace() {
        try {
            if (!window.api || typeof window.api.ensureDefaultWorkspace !== 'function') return { ok: false };
            const result = await window.api.ensureDefaultWorkspace();
            if (result?.ok) {
                if (Array.isArray(result.workspaces)) state.agentWorkspaces = result.workspaces;
                if (typeof renderChatList === 'function') renderChatList();
                this.syncHeader();
                showNotification('已重新创建默认工作区文件夹', 'success', 3000);
            } else {
                showNotification(result?.error || '默认工作区目录不可用', 'error');
            }
            return result;
        } catch (error) {
            return { ok: false, error: error?.message || String(error) };
        }
    },

    async openWorkspaceFolder(id) {
        try {
            if (!window.api || typeof window.api.openAgentWorkspace !== 'function') {
                showNotification('当前环境不支持打开文件夹', 'warning');
                return { ok: false };
            }
            const result = await window.api.openAgentWorkspace({ id });
            if (result && result.ok === false) showNotification(result.error || '打开文件夹失败', 'error');
            return result;
        } catch (error) {
            showNotification('打开文件夹失败：' + (error?.message || error), 'error');
            return { ok: false, error: error?.message || String(error) };
        }
    },

    // --- Request assembly --------------------------------------------------------
    buildAgentRequest(chat, baseRequest = {}) {
        const modelId = chat?.model || '';
        const [providerId, modelName] = String(modelId).split('|');
        const provider = (state.settings?.providers || []).find(item => item.id === providerId);
        return { ...baseRequest, ...this.buildRequestFields(chat, provider, modelName) };
    },

    buildRequestFields(chat, provider, modelName, options = {}) {
        let capabilities = {};
        try {
            capabilities = typeof getStoredModelCapabilities === 'function' ? getStoredModelCapabilities(provider, modelName) : {};
        } catch (_) { capabilities = {}; }
        let contextWindowTokens = null;
        try {
            contextWindowTokens = typeof getContextWindowTokensFromProvider === 'function'
                ? getContextWindowTokensFromProvider(provider, modelName) : null;
        } catch (_) { contextWindowTokens = null; }
        const workspace = this.getWorkspace(chat.workspaceId);
        const override = Number(chat?.agentConfig?.maxSteps);
        const hasOverride = chat?.agentConfig?.maxSteps != null && Number.isInteger(override) && override >= 0 && override <= 500;
        // If the renderer cache is empty (not loaded yet), still pass the chat's
        // workspace id and let the main-process registry validate it. When the
        // cache is populated and the id is missing, send null (stale workspace).
        const workspaceKnown = workspace ? workspace.id : null;
        const cachePopulated = Array.isArray(state.agentWorkspaces) && state.agentWorkspaces.length > 0;
        const workspaceId = workspaceKnown || (!cachePopulated && chat.workspaceId ? chat.workspaceId : null);
        // Global MCP: all configured & enabled servers apply to every chat.
        const mcpServerIds = typeof getEnabledMcpServerIds === 'function'
            ? getEnabledMcpServerIds()
            : (Array.isArray(chat.mcpServerIds) ? chat.mcpServerIds : []).map(String).filter(Boolean).slice(0, 32);
        // v2.2 M1: external backend selection is a whitelisted id only — the
        // renderer never sends paths, args, env or cwd.
        const backend = chat && typeof isExternalBackendId === 'function' && isExternalBackendId(chat.backend) ? chat.backend : 'builtin';
        const externalFields = backend !== 'builtin'
            ? {
                backend,
                // External engines get only the current user text; no chat-in-one
                // history/tools/MCP/system prompt are forwarded. M1 only exposes
                // readonly (standard needs the M2 approval bridge).
                permissionMode: 'readonly'
            }
            : {
                ...(hasOverride ? { agent: { maxSteps: override } } : {}),
                modelCapabilities: {
                    tools: capabilities.tools !== false,
                    reasoning: capabilities.reasoning === true,
                    vision: capabilities.vision === true
                },
                ...(contextWindowTokens ? { contextWindowTokens } : {}),
                permissionMode: this.getPermissionMode(chat),
                ...(chat.workspaceSkipped === true ? { noTools: true } : {}),
                ...(mcpServerIds.length ? { mcpServerIds } : {})
            };
        return {
            workspaceId,
            ...externalFields,
            agentRunRefs: Array.isArray(options?.agentRunRefs)
                ? options.agentRunRefs.filter(ref => ref && Number.isInteger(ref.index) && typeof ref.runId === 'string').slice(0, 64)
                : []
        };
    },

    // v2.2 M1: chat backend id (missing/invalid → builtin).
    getChatBackend(chat) {
        return chat && typeof isExternalBackendId === 'function' && isExternalBackendId(chat.backend) ? chat.backend : 'builtin';
    },

    // --- Normalisation helpers (pure) -------------------------------------------
    formatDuration(ms) {
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.formatDuration === 'function') return AgentUi.formatDuration(ms);
        const value = Number(ms);
        if (!Number.isFinite(value) || value < 0) return '';
        return value < 1000 ? value + 'ms' : (value / 1000).toFixed(1) + 's';
    },

    getToolDisplayName(tool) {
        return AGENT_TOOL_NAMES[tool] || tool || '工具';
    },

    normalizeTarget(target, args = null, context = {}) {
        const source = target && typeof target === 'object' ? target : {};
        const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
        const normalized = {
            ...source,
            path: agentText(source.path || (typeof input.path === 'string' ? input.path : '')),
            relativePath: agentText(source.relativePath || source.relative || (typeof input.path === 'string' ? input.path : ''))
        };
        if (!normalized.path && normalized.relativePath) normalized.path = normalized.relativePath;
        if (source.command == null && typeof input.command === 'string') normalized.command = input.command;
        if (normalized.command != null) normalized.command = String(normalized.command);
        if (source.cwd == null && input.cwd != null) normalized.cwd = String(input.cwd);
        if (source.cwdRelative == null && (input.cwd != null || source.operation === 'command' || context.tool === 'run_command')) normalized.cwdRelative = String(source.cwdRelative ?? input.cwd ?? '.');
        if (source.url == null && typeof input.url === 'string') normalized.url = input.url;
        if (source.operation == null && context.operation) normalized.operation = context.operation;
        if (source.workspaceName == null && context.workspace?.name) normalized.workspaceName = context.workspace.name;
        return normalized;
    },

    normalizeDiff(diff) {
        if (!diff || typeof diff !== 'object') return null;
        const lines = Array.isArray(diff.lines) ? diff.lines.map(line => ({
            type: line.type === 'add' || line.type === 'remove' || line.type === 'del' ? (line.type === 'del' ? 'remove' : line.type) : 'equal',
            text: agentText(line.text ?? line.content ?? ''),
            ...(line.oldNumber ?? line.oldLine != null ? { oldNumber: line.oldNumber ?? line.oldLine } : {}),
            ...(line.newNumber ?? line.newLine != null ? { newNumber: line.newNumber ?? line.newLine } : {})
        })) : [];
        return {
            additions: Number(diff.additions) || 0,
            deletions: Number(diff.deletions) || 0,
            lines,
            truncated: !!diff.truncated,
            ...(lines.length ? { hasNumbers: lines.some(line => line.oldNumber != null || line.newNumber != null) } : {})
        };
    },

    normalizeToolCall(eventOrStored, context = {}) {
        const source = eventOrStored && typeof eventOrStored === 'object' ? eventOrStored : {};
        const tool = source.tool || '';
        const status = source.status || 'pending';
        const args = source.args && typeof source.args === 'object' ? source.args : null;
        const argsSummary = source.argsSummary && typeof source.argsSummary === 'object' ? source.argsSummary : null;
        const target = this.normalizeTarget(source.target, args || argsSummary, { tool, operation: source.operation, workspace: context.workspace });
        const diff = this.normalizeDiff(source.diff);
        const error = source.error && typeof source.error === 'object'
            ? { code: source.error.code || 'error', message: source.error.message || '' }
            : (typeof source.error === 'string' && source.error ? { code: 'error', message: source.error } : null);
        const outputPreview = typeof source.outputPreview === 'string' ? source.outputPreview : '';
        return {
            callId: source.callId || '', step: source.step || context.step || 1,
            tool, source: source.source || 'builtin', title: source.title || this.getToolDisplayName(tool),
            displayName: source.title || this.getToolDisplayName(tool),
            permission: source.permission || 'auto', status,
            target, targetSummary: target.relativePath || target.path || target.url || target.command || '',
            purpose: source.purpose || '', args: args || argsSummary,
            argsPreview: typeof source.argsPreview === 'string' ? source.argsPreview
                : (args || argsSummary ? JSON.stringify(args || argsSummary, null, 2) : ''),
            outputPreview, outputChars: source.outputChars ?? null, outputTruncated: !!source.truncated,
            fullResultAvailable: !!(source.outputChars || source.truncated),
            error, exitCode: source.exitCode ?? null, durationMs: source.durationMs ?? null,
            diff, operation: source.operation || target.operation || null, impact: source.impact || null,
            ...(context.runId ? { runId: context.runId } : {})
        };
    },

    // --- Request/approval state --------------------------------------------------
    createRequestState(request) {
        return {
            runId: null, chatId: request?.chatId || null, workspace: null,
            permissionMode: request?.permissionMode || 'standard',
            maxSteps: this.maxStepsForChat(this.currentChat()), currentStep: 1, step: 1,
            steps: [], stepEnds: {}, toolCalls: {}, toolOrder: [],
            notices: [], limit: null, agentsMd: null, approvals: {},
            phase: '正在准备', serverSummary: null, seq: 0, todos: null,
            stepTextBuffers: {}, finalStepText: null, paused: null,
            // v2.4 C: subagent cards (ordered by first arrival, keyed by subagentId).
            subagents: [], subagentMaxConcurrent: null,
            // v2.5 C: latest context-pressure projection (null until the first event).
            contextBudget: null
        };
    },

    ensureStep(agent, stepNumber) {
        if (!agent.steps.some(step => step.step === stepNumber)) {
            agent.steps.push({ step: stepNumber });
            agent.steps.sort((a, b) => a.step - b.step);
        }
        return agent.steps.find(step => step.step === stepNumber);
    },

    statusText(request) {
        const agent = request?.agentState;
        if (!agent) return '';
        const parts = [];
        if (agent.backend && agent.backend !== 'builtin') {
            // v2.2 M1: external engines have no model step budget. M2: L2 uses
            // the product-facing "Codex" label; only an L1 downgrade stays L1.
            const engineLabel = typeof externalBackendName === 'function' ? externalBackendName(agent.backend) : 'Codex';
            parts.push(engineLabel);
            if (request.phase) parts.push(request.phase);
            return parts.filter(Boolean).join(' · ');
        }
        if (agent.maxSteps > 0) parts.push('步骤 ' + Math.min(agent.currentStep || 1, agent.maxSteps) + '/' + agent.maxSteps);
        else if (agent.maxSteps === 0 && agent.currentStep) parts.push('步骤 ' + agent.currentStep);
        const calls = agent.toolOrder.map(id => agent.toolCalls[id]).filter(Boolean);
        // v2.4 C: subagent status line (same priority as renderAgentStatus).
        const subagents = Array.isArray(agent.subagents) ? agent.subagents : [];
        const awaitingSub = subagents.filter(item => item && item.status === 'awaiting_approval');
        const activeSub = subagents.filter(item => item && (item.status === 'running' || item.status === 'pending'));
        let subagentPhase = '';
        if (awaitingSub.length) {
            const first = awaitingSub[0];
            subagentPhase = '等待审批（子 Agent「' + (first.name || '子 Agent') + '」' + (awaitingSub.length > 1 ? ' 等 ' + awaitingSub.length + ' 个' : '') + '）';
        } else if (activeSub.length) {
            const limit = Number(agent.subagentMaxConcurrent) > 0 ? Math.floor(Number(agent.subagentMaxConcurrent)) : null;
            const runningCount = subagents.filter(item => item && ['running', 'pending', 'awaiting_approval'].includes(item.status)).length;
            subagentPhase = '正在等待子 Agent（' + runningCount + (limit ? '/' + limit : '') + ' 运行中）';
        }
        if (calls.length) {
            const waiting = calls.filter(call => call.status === 'awaiting_approval').length;
            const running = calls.filter(call => call.status === 'running' || call.status === 'pending').length;
            const finalStatuses = new Set(['ok', 'error', 'denied', 'timeout', 'cancelled', 'skipped', 'unknown']);
            const finished = calls.filter(call => finalStatuses.has(call.status)).length;
            if (waiting) {
                const call = calls.find(item => item.status === 'awaiting_approval');
                parts.push('等待确认：' + (call?.title || call?.tool || '工具'));
            } else if (subagentPhase) parts.push(subagentPhase);
            else if (running) parts.push('正在执行工具 (' + finished + '/' + calls.length + ')');
        } else if (subagentPhase) {
            parts.push(subagentPhase);
        }
        if (agent.contextBudget) {
            const contextText = agentContextStatusText(agent.contextBudget);
            if (contextText) parts.push(contextText);
        }
        return parts.join(' · ');
    },

    // --- agent-event handling ----------------------------------------------------
    handleEvent(data) {
        if (!data || typeof data !== 'object') return;
        if (typeof window !== 'undefined' && window.RightSidebarPanel) {
            try { window.RightSidebarPanel.onAgentEvent(data); } catch (_) {}
        }
        const request = state.activeRequests ? state.activeRequests[data.requestId] : null;
        if (!request || request.chatId !== data.chatId) {
            this.handleOrphanApprovalEvent(data);
            return;
        }
        if (!request.agentState) request.agentState = this.createRequestState(request);
        const agent = request.agentState;
        if (typeof data.seq === 'number') agent.seq = data.seq;
        switch (data.type) {
            case 'agent-run-start':
                agent.runId = data.runId || null;
                agent.continuationOf = data.continuationOf || null;
                agent.workspace = data.workspace || null;
                if (data.permissionMode) agent.permissionMode = data.permissionMode;
                if (data.subagents && typeof data.subagents === 'object') {
                    const limit = Number(data.subagents.maxConcurrent);
                    agent.subagentMaxConcurrent = Number.isInteger(limit) && limit > 0 ? limit : null;
                }
                // v2.2 M1: external runs have no model step budget (maxSteps null).
                if (data.backend && data.backend !== 'builtin') {
                    agent.backend = data.backend;
                    agent.external = data.external && typeof data.external === 'object' ? data.external : null;
                    agent.maxSteps = null;
                } else {
                    agent.maxSteps = this.clampSteps(data.maxSteps, agent.maxSteps || AGENT_DEFAULT_MAX_STEPS);
                }
                request.phase = '正在准备';
                break;
            case 'agent-context-loaded':
                agent.agentsMd = data.agentsMd || null;
                break;
            case 'agent-step-start':
                agent.currentStep = data.step || agent.currentStep;
                agent.step = agent.currentStep;
                if (data.maxSteps) agent.maxSteps = data.maxSteps;
                this.ensureStep(agent, agent.currentStep);
                request.phase = '正在请求模型';
                agent.phase = '正在请求模型';
                break;
            case 'agent-tool-call': {
                const step = data.step || agent.currentStep || 1;
                this.ensureStep(agent, step);
                const call = {
                    callId: data.callId, step, tool: data.tool, source: data.source || 'builtin',
                    title: data.title || this.getToolDisplayName(data.tool), purpose: data.purpose || '',
                    args: data.args ?? null,
                    argsPreview: typeof data.argsPreview === 'string' ? data.argsPreview : '',
                    permission: data.permission || 'auto', target: data.target || {},
                    status: data.status || 'pending', decision: data.decision || null,
                    operation: data.operation || null, impact: data.impact || null,
                    durationMs: null, outputChars: null, outputPreview: '', truncated: false, error: null,
                    ...(Array.isArray(data.commandActions) ? { commandActions: data.commandActions } : {})
                };
                if (!agent.toolCalls[data.callId]) agent.toolOrder.push(data.callId);
                agent.toolCalls[data.callId] = { ...(agent.toolCalls[data.callId] || {}), ...call };
                request.phase = call.status === 'awaiting_approval' ? '等待审批' : '正在执行工具';
                agent.phase = request.phase;
                break;
            }
            case 'agent-approval-request': {
                const approvals = agentApprovalMap();
                agent.approvals[data.approvalId] = data;
                approvals.set(data.approvalId, { requestId: data.requestId, approvalId: data.approvalId, callId: data.callId, risk: data.risk, item: data });
                const call = agent.toolCalls[data.callId];
                if (call) {
                    call.status = 'awaiting_approval';
                    call.operation = data.operation ?? call.operation;
                    call.impact = data.impact ?? call.impact;
                    call.target = data.target || call.target;
                    call.args = data.args ?? call.args;
                    call.diff = data.diff || call.diff;
                    call.purpose = data.purpose || call.purpose;
                    call.title = data.title || call.title;
                    call.reason = data.reason || call.reason || '';
                    if (Array.isArray(data.commandActions)) call.commandActions = data.commandActions;
                }
                request.phase = '等待审批';
                agent.phase = request.phase;
                break;
            }
            case 'agent-approval-resolved': {
                const approvals = agentApprovalMap();
                approvals.delete(data.approvalId);
                delete agent.approvals[data.approvalId];
                const call = agent.toolCalls[data.callId];
                if (call) {
                    call.decision = data.decision || null;
                    if (data.feedbackPreview) call.feedbackPreview = String(data.feedbackPreview).slice(0, 200);
                    if (data.decision === 'deny') call.status = 'denied';
                    else if (data.decision === 'cancelled') call.status = 'cancelled';
                }
                break;
            }
            case 'agent-tool-start': {
                const call = agent.toolCalls[data.callId];
                if (call) { call.status = 'running'; call.startedAt = Date.now(); }
                request.phase = '正在执行工具';
                agent.phase = request.phase;
                break;
            }
            case 'agent-tool-result': {
                const call = agent.toolCalls[data.callId] || (agent.toolCalls[data.callId] = {
                    callId: data.callId, step: data.step || agent.currentStep || 1,
                    tool: data.tool, source: 'builtin', title: this.getToolDisplayName(data.tool),
                    args: null, argsPreview: '', permission: 'auto', target: {}, status: 'pending'
                });
                if (!agent.toolOrder.includes(data.callId)) agent.toolOrder.push(data.callId);
                this.ensureStep(agent, call.step);
                call.tool = data.tool || call.tool;
                call.purpose = data.purpose || call.purpose || '';
                call.status = data.status || 'error';
                call.durationMs = data.durationMs ?? call.durationMs;
                call.outputChars = data.outputChars ?? call.outputChars;
                call.outputPreview = typeof data.outputPreview === 'string' ? data.outputPreview : '';
                call.truncated = !!data.truncated;
                // v2.5 B: spilled tool-result metadata (bounded).
                call.spilled = data.spilled === true;
                call.spillId = typeof data.spillId === 'string' ? data.spillId.slice(0, 40) : '';
                call.spillChars = Number.isFinite(Number(data.spillChars)) ? Number(data.spillChars) : null;
                call.error = data.error || null;
                if (data.diff) call.diff = data.diff;
                if (data.exitCode != null) call.exitCode = data.exitCode;
                request.lastActivityAt = Date.now();
                break;
            }
            case 'agent-step-end':
                if (data.step) {
                    this.ensureStep(agent, data.step);
                    agent.stepEnds[data.step] = {
                        finishReason: data.finishReason || null, usage: data.usage || null,
                        toolCallCount: data.toolCallCount || 0, durationMs: data.durationMs ?? null
                    };
                    if ((data.toolCallCount || 0) === 0) {
                        agent.finalStepText = agent.stepTextBuffers?.[data.step]?.text?.() ?? '';
                    }
                }
                request.phase = '正在等待下一步';
                agent.phase = request.phase;
                break;
            case 'agent-paused':
                agent.paused = { tool: data.tool, count: data.count, lastError: data.lastError || '', code: data.code || '', step: data.step || agent.currentStep };
                request.phase = '任务已暂停，等待你的决定';
                agent.phase = request.phase;
                break;
            case 'agent-notice':
                agent.notices.push({ level: data.level || 'info', code: data.code || 'notice', message: data.message || '' });
                if ((data.code === 'repeat_tool_call' || data.code === 'duplicate_tool_call') && data.tool) {
                    for (let i = agent.toolOrder.length - 1; i >= 0; i -= 1) {
                        const targetCall = agent.toolCalls[agent.toolOrder[i]];
                        if (targetCall && targetCall.tool === data.tool) {
                            targetCall.repeatCount = Number(data.count) || 0;
                            targetCall.repeatMessage = String(data.message || '').slice(0, 500);
                            break;
                        }
                    }
                }
                break;
            case 'agent-context-budget': {
                // v2.5 C: bounded context-pressure projection (numbers and
                // action summaries only; no message text).
                const num = value => {
                    const n = Number(value);
                    return Number.isFinite(n) && n >= 0 ? n : null;
                };
                let percent = num(data.percent);
                // Compatibility: a 0–1 fractional percent is scaled to 0–100.
                if (percent != null && percent > 0 && percent < 1) percent *= 100;
                if (percent != null) percent = Math.max(0, Math.min(100, percent));
                const windowTokens = num(data.contextWindowTokens);
                const unknownWindow = data.unknownWindow === true || !(windowTokens > 0) || percent == null;
                const actions = Array.isArray(data.actions)
                    ? data.actions.slice(0, 20).map(item => {
                        if (!item || typeof item !== 'object') return null;
                        const kind = typeof item.kind === 'string' ? item.kind.slice(0, 40) : '';
                        if (!kind) return null;
                        const count = Number(item.count);
                        return { kind, count: Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0 };
                    }).filter(Boolean)
                    : [];
                agent.contextBudget = {
                    step: Number.isFinite(Number(data.step)) && Number(data.step) > 0
                        ? Math.floor(Number(data.step)) : (agent.currentStep || 1),
                    estimatedInput: num(data.estimatedInput) ?? 0,
                    outputReserve: num(data.outputReserve) ?? 0,
                    toolSchemaTokens: num(data.toolSchemaTokens) ?? 0,
                    contextWindowTokens: windowTokens ?? 0,
                    limitTokens: num(data.limitTokens),
                    remaining: num(data.remaining),
                    percent: unknownWindow ? null : percent,
                    actions,
                    prunedCount: Math.floor(num(data.prunedCount) ?? 0),
                    spilledCount: Math.floor(num(data.spilledCount) ?? 0),
                    oldResultsTrimmed: Math.floor(num(data.oldResultsTrimmed) ?? 0),
                    unknownWindow
                };
                if (typeof window !== 'undefined' && typeof window.updateSessionStatsBar === 'function') {
                    try { window.updateSessionStatsBar(agent.contextBudget && agent.contextBudget.percent != null ? agent.contextBudget.percent : null); } catch (_) {}
                }
                break;
            }
            case 'agent-todo': {
                // v2.2 M3: display-only todo snapshot (the full list each time).
                const items = Array.isArray(data.items) ? data.items.slice(0, 12).map(item => ({
                    id: String((item && item.id) || '').slice(0, 40),
                    text: String((item && item.text) || '').slice(0, 200),
                    status: ['pending', 'in_progress', 'completed'].includes(item && item.status) ? item.status : 'pending'
                })).filter(item => item.text) : [];
                agent.todos = items.length
                    ? { items, ...(typeof data.explanation === 'string' && data.explanation ? { explanation: String(data.explanation).slice(0, 500) } : {}) }
                    : null;
                break;
            }
            case 'agent-limit':
                agent.limit = {
                    kind: data.kind || 'max_steps',
                    limit: data.limit ?? null,
                    ...(data.scope === 'subagent' ? { scope: 'subagent' } : {}),
                    ...(data.subagentId ? { subagentId: String(data.subagentId).slice(0, 80) } : {})
                };
                if (data.scope === 'subagent' && data.subagentId) {
                    const target = (agent.subagents || []).find(item => item.subagentId === data.subagentId);
                    if (target) target.limitKind = data.kind || 'max_steps';
                }
                break;
            case 'agent-subagent-start': {
                // v2.4 C: subagent card state. Untrusted strings are bounded here;
                // rendering always uses textContent.
                const subagentId = typeof data.subagentId === 'string' ? data.subagentId.slice(0, 80) : '';
                if (!subagentId) break;
                rememberSubagentWorkspace(request.requestId || data.requestId, subagentId, data.workspace);
                const existing = (agent.subagents || []).find(item => item.subagentId === subagentId);
                if (existing) break;
                if (!Array.isArray(agent.subagents)) agent.subagents = [];
                agent.subagents.push({
                    subagentId,
                    name: typeof data.name === 'string' ? data.name.slice(0, 80) : '',
                    depth: Number.isInteger(Number(data.depth)) ? Math.max(0, Math.min(16, Number(data.depth))) : 1,
                    task: typeof data.task === 'string' ? data.task.slice(0, 500) : '',
                    permissionMode: ['readonly', 'standard'].includes(data.permissionMode) ? data.permissionMode : 'standard',
                    permissionTightened: data.permissionTightened === true,
                    parentPermissionMode: typeof data.parentPermissionMode === 'string' ? data.parentPermissionMode.slice(0, 20) : '',
                    maxSteps: Number(data.maxSteps) > 0 ? Math.floor(Number(data.maxSteps)) : null,
                    workspace: data.workspace && typeof data.workspace === 'object'
                        ? { name: typeof data.workspace.name === 'string' ? data.workspace.name.slice(0, 80) : '' } : null,
                    runId: typeof data.runId === 'string' ? data.runId.slice(0, 80) : null,
                    status: 'pending',
                    stopReason: '',
                    step: 0,
                    phase: '',
                    lastToolTitle: '',
                    durationMs: 0,
                    usage: { total_tokens: 0 },
                    outputPreview: '',
                    output: '',
                    truncated: false,
                    diagnostic: ''
                });
                break;
            }
            case 'agent-subagent-update': {
                const subagentId = typeof data.subagentId === 'string' ? data.subagentId.slice(0, 80) : '';
                if (!subagentId) break;
                const target = (agent.subagents || []).find(item => item.subagentId === subagentId);
                if (!target) break;
                const allowed = ['pending', 'running', 'awaiting_approval', 'cancelled'];
                if (allowed.includes(data.status)) target.status = data.status;
                if (Number(data.step) >= 0) target.step = Math.floor(Number(data.step));
                if (Number(data.maxSteps) > 0) target.maxSteps = Math.floor(Number(data.maxSteps));
                if (typeof data.phase === 'string') target.phase = data.phase.slice(0, 60);
                if (typeof data.lastToolTitle === 'string') target.lastToolTitle = data.lastToolTitle.slice(0, 80);
                if (data.usage && typeof data.usage === 'object') {
                    target.usage = {
                        prompt_tokens: Number(data.usage.prompt_tokens) || 0,
                        completion_tokens: Number(data.usage.completion_tokens) || 0,
                        total_tokens: Number(data.usage.total_tokens) || 0
                    };
                }
                if (Number.isFinite(Number(data.durationMs)) && Number(data.durationMs) >= 0) {
                    target.durationMs = Number(data.durationMs);
                }
                break;
            }
            case 'agent-subagent-end': {
                const subagentId = typeof data.subagentId === 'string' ? data.subagentId.slice(0, 80) : '';
                if (!subagentId) break;
                let target = (agent.subagents || []).find(item => item.subagentId === subagentId);
                if (!target) {
                    // A terminal event without a start (dropped/ordered) still
                    // shows a bounded card instead of silently disappearing.
                    if (!Array.isArray(agent.subagents)) agent.subagents = [];
                    target = {
                        subagentId,
                        name: typeof data.name === 'string' ? data.name.slice(0, 80) : '',
                        depth: Number.isInteger(Number(data.depth)) ? Math.max(0, Math.min(16, Number(data.depth))) : 1,
                        task: '', permissionMode: 'standard', permissionTightened: false, parentPermissionMode: '',
                        maxSteps: null, workspace: null, runId: null, step: 0, phase: '', lastToolTitle: '',
                        usage: { total_tokens: 0 }, outputPreview: '', output: '', truncated: false, diagnostic: ''
                    };
                    agent.subagents.push(target);
                }
                if (typeof data.runId === 'string' && data.runId) target.runId = data.runId.slice(0, 80);
                if (typeof data.name === 'string' && data.name) target.name = data.name.slice(0, 80);
                if (typeof data.stopReason === 'string') target.stopReason = data.stopReason.slice(0, 40);
                if (typeof data.status === 'string') target.status = data.status.slice(0, 40);
                if (Number.isFinite(Number(data.durationMs)) && Number(data.durationMs) >= 0) {
                    target.durationMs = Number(data.durationMs);
                }
                if (data.usage && typeof data.usage === 'object') {
                    target.usage = {
                        prompt_tokens: Number(data.usage.prompt_tokens) || 0,
                        completion_tokens: Number(data.usage.completion_tokens) || 0,
                        total_tokens: Number(data.usage.total_tokens) || 0
                    };
                }
                if (typeof data.outputPreview === 'string') target.outputPreview = data.outputPreview.slice(0, 200);
                if (typeof data.output === 'string') target.output = data.output.slice(0, 2000);
                if (typeof data.outputChars === 'number') target.outputChars = data.outputChars;
                if (data.truncated === true) target.truncated = true;
                if (typeof data.diagnostic === 'string') target.diagnostic = data.diagnostic.slice(0, 500);
                if (typeof data.errorCode === 'string') target.errorCode = data.errorCode.slice(0, 60);
                break;
            }
            default:
                return; // forward-compatible: ignore unknown event types
        }
        request.lastActivityAt = Date.now();
        // Legacy M1 renderer fallback (new AgentUi handles rendering via its own hooks).
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.updateSteps === 'function'
            && typeof AgentUi.applyAgentEvent !== 'function' && typeof AgentUi.handleAgentEvent !== 'function') {
            try { AgentUi.updateSteps(request); } catch (error) { console.error('AgentUi.updateSteps failed:', error); }
        }
        if (typeof updateActiveRequestStatus === 'function') updateActiveRequestStatus(request);
        if (typeof scrollRequestToBottom === 'function') scrollRequestToBottom(request);
    },

    // Safety net: surface pending approvals even when the renderer has no active
    // request record for the run. Only approval lifecycle events are handled;
    // everything else keeps the previous ignore behaviour.
    handleOrphanApprovalEvent(data) {
        if (!data || typeof data !== 'object') return;
        const requestId = typeof data.requestId === 'string' ? data.requestId : '';
        if (!requestId) return;
        const type = data.type || data.event || data.eventType || '';
        if (type === 'agent-run-start') {
            orphanApprovalContexts.delete(requestId);
            orphanApprovalContexts.set(requestId, {
                chatId: typeof data.chatId === 'string' ? data.chatId : '',
                workspace: data.workspace && typeof data.workspace === 'object' ? data.workspace : null
            });
            while (orphanApprovalContexts.size > ORPHAN_APPROVAL_CONTEXT_LIMIT) {
                const oldest = orphanApprovalContexts.keys().next().value;
                orphanApprovalContexts.delete(oldest);
            }
            return;
        }
        // v2.4.x cleanup (V24-8): remember the child run's workspace snapshot
        // even when the parent run has no active request record (renderer
        // reload / raw IPC). Nested subagent events carry the root requestId,
        // but the cache is keyed by subagentId so child approvals can find it.
        if (type === 'agent-subagent-start') {
            rememberSubagentWorkspace(data.requestId, data.subagentId, data.workspace);
            return;
        }
        if (type !== 'agent-approval-request' && type !== 'agent-approval-resolved') return;
        const approvals = agentApprovalMap();
        if (type === 'agent-approval-request') {
            if (!data.approvalId) return;
            approvals.set(data.approvalId, {
                requestId, approvalId: data.approvalId, callId: data.callId, risk: data.risk, item: data
            });
        } else if (data.approvalId) {
            approvals.delete(data.approvalId);
        }
        if (typeof AgentUi === 'undefined' || typeof AgentUi.syncApprovals !== 'function') return;
        // Child approvals use a derived requestId (`${parent}#saN`): fall back
        // to the parent's run-start context and prefer the cached workspace of
        // the subagent named in the approval metadata.
        const parentRequestId = normalizeSubagentParentRequestId(requestId) || requestId;
        const baseContext = orphanApprovalContexts.get(requestId) || orphanApprovalContexts.get(parentRequestId) || null;
        const subagentId = data.subagent && typeof data.subagent === 'object' && typeof data.subagent.subagentId === 'string'
            ? data.subagent.subagentId.slice(0, 80) : '';
        const cachedWorkspace = subagentId
            ? subagentWorkspaceCache.get(subagentWorkspaceCacheKey(parentRequestId, subagentId)) || null
            : null;
        const context = {
            chatId: (baseContext && baseContext.chatId) || (typeof data.chatId === 'string' ? data.chatId : ''),
            workspace: cachedWorkspace || (baseContext && baseContext.workspace) || null
        };
        const pending = {};
        for (const [approvalId, entry] of approvals) {
            if (entry && entry.requestId === requestId) pending[approvalId] = entry.item || entry;
        }
        try {
            AgentUi.syncApprovals(
                { requestId, chatId: context.chatId },
                { approvals: pending, workspace: context.workspace || null, subagentWorkspaces: subagentWorkspaceCache }
            );
        } catch (error) { console.error('Orphan approval UI sync failed:', error); }
    },

    // --- Approval IPC wrappers ---------------------------------------------------
    getApproval(approvalId) {
        return agentApprovalMap().get(approvalId) || null;
    },

    // Called when an approval IPC response reports stale (already resolved/expired).
    handleApprovalStale({ requestId, approvalId, callId } = {}) {
        agentApprovalMap().delete(approvalId);
        const request = state.activeRequests ? state.activeRequests[requestId] : null;
        if (request?.agentState) {
            delete request.agentState.approvals[approvalId];
            const call = callId ? request.agentState.toolCalls[callId] : null;
            if (call && call.status === 'awaiting_approval') call.status = 'cancelled';
        }
        const synthetic = {
            type: 'agent-approval-resolved', requestId, chatId: request?.chatId,
            approvalId, callId, decision: 'cancelled', by: 'run'
        };
        if (typeof AgentUi !== 'undefined') {
            try {
                if (typeof AgentUi.applyAgentEvent === 'function' && request) AgentUi.applyAgentEvent(request, synthetic);
                else if (typeof AgentUi.handleAgentEvent === 'function') AgentUi.handleAgentEvent(synthetic);
                else if (typeof AgentUi.updateSteps === 'function' && request) AgentUi.updateSteps(request);
            } catch (error) { console.error('AgentUi stale approval cleanup failed:', error); }
        }
    },

    async respondApproval(payload) {
        try {
            if (!window.api || typeof window.api.respondAgentApproval !== 'function') {
                return { ok: false, code: 'unavailable', error: '当前环境不支持审批' };
            }
            const result = await window.api.respondAgentApproval(payload);
            if (result && result.ok !== false) return { ok: true };
            const error = result?.error || '审批提交失败';
            if (result?.code === 'stale' || /不存在|已失效/.test(error)) return { ok: false, code: 'stale', error };
            return { ok: false, code: result?.code || 'error', error };
        } catch (error) {
            return { ok: false, code: 'error', error: error?.message || String(error) };
        }
    },

    closeApprovalsForRequests(ids) {
        const list = Array.isArray(ids) ? ids : [ids];
        const wanted = new Set(list);
        const approvals = agentApprovalMap();
        for (const [approvalId, entry] of Array.from(approvals.entries())) {
            if (wanted.has(entry?.requestId)) approvals.delete(approvalId);
        }
        for (const request of Object.values(state.activeRequests || {})) {
            if (!request?.agentState || !wanted.has(request.requestId)) continue;
            request.agentState.approvals = {};
        }
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.cancelApprovalsForRequests === 'function') {
            try { AgentUi.cancelApprovalsForRequests(list); } catch (error) { console.error('AgentUi.cancelApprovalsForRequests failed:', error); }
        }
    },

    // --- Recovery / continuation (M3) ------------------------------------------
    async getModelSupport() {
        try {
            if (window.api && typeof window.api.getAgentModelSupport === 'function') {
                return await window.api.getAgentModelSupport();
            }
        } catch (error) { console.error('getAgentModelSupport failed:', error); }
        return { ok: false, entries: [] };
    },

    // Clears the main-process agentModelSupport memory so a model can be
    // retried with tools (S18: reset/retry entry).
    async resetModelSupport(payload = {}) {
        try {
            if (window.api && typeof window.api.resetAgentModelSupport === 'function') {
                const result = await window.api.resetAgentModelSupport(payload || {});
                if (result && result.ok && typeof showNotification === 'function') {
                    showNotification('已清除模型工具能力记忆，下次发送将重新尝试工具调用。', 'success', 4000);
                }
                return result;
            }
        } catch (error) { console.error('resetAgentModelSupport failed:', error); }
        return { ok: false, error: '当前版本不支持重置模型能力记忆' };
    },

    // --- Recovery / continuation (M3) ------------------------------------------
    recoverySet() {
        if (!(state.agentRecoveryDismissed instanceof Set)) state.agentRecoveryDismissed = new Set();
        return state.agentRecoveryDismissed;
    },

    continuePendingSet() {
        if (!(state.agentContinuePending instanceof Set)) state.agentContinuePending = new Set();
        return state.agentContinuePending;
    },

    messageFromRun(result) {
        if (!result || result.ok === false) return null;
        const header = result.header || {};
        const runId = result.runId || header.runId;
        if (!runId) return null;
        const summary = result.summary || {};
        const agent = summary.agent && typeof summary.agent === 'object'
            ? summary.agent
            : { runId, status: result.status || 'completed', stepCount: 0, toolCallCount: 0, steps: [] };
        if (!agent.runId) agent.runId = runId;
        // L3: restored external runs keep their engine markers for rendering.
        if (header.backend && header.backend !== 'builtin') {
            if (!agent.backend) agent.backend = header.backend;
            if (!agent.external && header.external && typeof header.external === 'object') {
                agent.external = {
                    ...(header.external.threadId ? { threadId: String(header.external.threadId).slice(0, 200) } : {}),
                    ...(header.external.model ? { model: String(header.external.model).slice(0, 200) } : {}),
                    ...(header.external.level ? { level: String(header.external.level).slice(0, 8) } : {})
                };
            }
        }
        const finalText = typeof summary.finalText === 'string' ? summary.finalText : '';
        const records = Array.isArray(result.records) ? result.records : [];
        const end = [...records].reverse().find(record => record && record.type === 'run-end');
        const endedAt = Number(end?.endedAt || end?.ts || header.startedAt || Date.now());
        const d = new Date(endedAt);
        const time = String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' +
            String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
        const status = agent.status === 'error' ? 'error' : (agent.status === 'cancelled' ? 'cancelled' : 'complete');
        const message = {
            role: 'assistant',
            content: { content: finalText, reasoning_content: '' },
            mode: 'agent',
            status,
            agent: this.boundSummary(agent),
            time
        };
        if (header.requestId) message.requestId = header.requestId;
        if (header.providerId) message.providerId = header.providerId;
        if (header.modelName) message.model = header.modelName;
        if (end?.error) message.error = end.error;
        if (agent.usageTotal) message.usage = agent.usageTotal;
        return message;
    },

    refreshRecoveryMap() {
        if (!(state.agentInterruptedRuns instanceof Map)) state.agentInterruptedRuns = new Map();
        const map = new Map();
        const runs = Array.isArray(state.agentRunList) ? state.agentRunList : [];
        const continued = new Set(runs.filter(run => run && run.continuationOf).map(run => run.continuationOf));
        const dismissed = this.recoverySet();
        const pending = this.continuePendingSet();
        for (const run of runs) {
            if (!run || run.status !== 'interrupted') continue;
            // R10: external runs do not support "continue execution" (no safe
            // replay of engine-side state); never surface them in recovery.
            if (run.backend && run.backend !== 'builtin') continue;
            if (continued.has(run.runId) || dismissed.has(run.runId) || pending.has(run.runId)) continue;
            if (!(state.chats || []).some(chat => chat && chat.id === run.chatId)) continue;
            if (!map.has(run.chatId)) map.set(run.chatId, []);
            map.get(run.chatId).push(run);
        }
        for (const list of map.values()) list.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
        state.agentInterruptedRuns = map;
    },

    async syncRecovery(options = {}) {
        const autoRestore = options.autoRestore !== false;
        if (this._recoveryPromise) return this._recoveryPromise;
        this._recoveryPromise = (async () => {
            let runs = [];
            try {
                if (window.api && typeof window.api.listAgentRuns === 'function') {
                    const result = await window.api.listAgentRuns({});
                    runs = Array.isArray(result) ? result : (result && Array.isArray(result.runs) ? result.runs : []);
                }
            } catch (_) { runs = []; }
            state.agentRuns = {};
            state.agentRunList = runs;
            for (const run of runs) if (run && run.runId) state.agentRuns[run.runId] = run;

            const restoredChatIds = new Set();
            if (autoRestore && window.api && typeof window.api.getAgentRun === 'function') {
                for (const chat of state.chats || []) {
                    if (!chat || !Array.isArray(chat.messages)) continue;
                    for (const run of runs) {
                        if (!run || run.chatId !== chat.id || run.status === 'running') continue;
                        if (chat.messages.some(message => message && message.role === 'assistant' && message.agent && message.agent.runId === run.runId)) continue;
                        try {
                            const full = await window.api.getAgentRun({ runId: run.runId });
                            if (!full || !full.ok) continue;
                            const message = this.messageFromRun(full);
                            if (!message) continue;
                            chat.messages.push(message);
                            restoredChatIds.add(chat.id);
                        } catch (_) { /* keep going */ }
                    }
                }
            }
            if (restoredChatIds.size && typeof saveChats === 'function') {
                try { await saveChats(); } catch (_) { /* ignore */ }
                const current = this.currentChat();
                if (current && restoredChatIds.has(current.id) && typeof renderMessages === 'function') {
                    try { renderMessages(current.messages); } catch (_) { /* ignore */ }
                }
            }
            this.refreshRecoveryMap();
            state.agentRecoveryLoaded = true;
            this.syncRecoveryBanner();
            return runs;
        })();
        try { return await this._recoveryPromise; }
        finally { this._recoveryPromise = null; }
    },

    syncRecoveryBanner() {
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncRecoveryBanner === 'function') {
            try { AgentUi.syncRecoveryBanner(); } catch (error) { console.error('AgentUi.syncRecoveryBanner failed:', error); }
        }
    },

    getRecoveryInfo(chatId) {
        const chat = chatId ? (state.chats || []).find(item => item && item.id === chatId) : this.currentChat();
        if (!chat) return null;
        // R10: external runs are excluded from recovery / continue flows.
        const runs = (Array.isArray(state.agentRunList) ? state.agentRunList : [])
            .filter(run => run && run.chatId === chat.id && (!run.backend || run.backend === 'builtin'));
        const continued = new Set(runs.filter(run => run.continuationOf).map(run => run.continuationOf));
        const dismissed = this.recoverySet();
        const pending = this.continuePendingSet();
        const interrupted = runs
            .filter(run => run.status === 'interrupted' && !continued.has(run.runId) && !dismissed.has(run.runId) && !pending.has(run.runId))
            .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0];
        if (interrupted) {
            const stepCount = Number(interrupted.stepCount) || 0;
            return {
                kind: 'interrupted', runId: interrupted.runId, status: 'interrupted', stepCount, run: interrupted,
                title: '上次 Agent 执行在步骤 ' + stepCount + ' 被中断',
                detail: '写文件或命令的结果可能未知；已写入的文件不会回滚。'
            };
        }
        const messages = Array.isArray(chat.messages) ? chat.messages : [];
        const unrecorded = runs
            .filter(run => run.status !== 'running' && !dismissed.has(run.runId) &&
                !messages.some(message => message && message.role === 'assistant' && message.agent && message.agent.runId === run.runId))
            .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0];
        if (unrecorded) {
            return {
                kind: 'unrecorded', runId: unrecorded.runId, status: unrecorded.status,
                stepCount: Number(unrecorded.stepCount) || 0, run: unrecorded,
                title: '上次 Agent 执行已完成，但结果没有保存到对话中',
                detail: '可以将这次运行的结果恢复为一条消息。'
            };
        }
        if (!runs.length) {
            const message = messages.find(item => item && item.agent && item.agent.status === 'interrupted' && item.agent.runId);
            if (message) {
                return {
                    kind: 'interrupted', runId: message.agent.runId, status: 'interrupted',
                    stepCount: Number(message.agent.stepCount) || 0,
                    run: { runId: message.agent.runId, chatId: chat.id, status: 'interrupted', stepCount: Number(message.agent.stepCount) || 0 }
                };
            }
        }
        return null;
    },

    showRecoveryError(message) {
        const text = String(message || '操作失败');
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.showRecoveryError === 'function') {
            try { AgentUi.showRecoveryError(text); return; } catch (_) { /* fall through */ }
        }
        const errorEl = document.getElementById('agent-recovery-error');
        if (errorEl) {
            errorEl.hidden = false;
            errorEl.textContent = text;
        }
        if (typeof showNotification === 'function') showNotification(text, 'warning', 8000);
    },

    async continueRun(runId) {
        const key = String(runId || '');
        if (!key) return { ok: false, error: '缺少运行 ID' };
        if (this.continuePendingSet().has(key)) return { ok: false, code: 'busy', error: '正在继续执行，请稍候。' };
        if (typeof isChatBusy === 'function' && isChatBusy()) return { ok: false, code: 'busy', error: '当前对话正在执行，结束后才能继续。' };
        const chat = this.currentChat();
        if (!chat) return { ok: false, error: '没有当前对话' };
        if (chat.legacyComparison) return { ok: false, error: '旧模型对比记录为只读，无法继续执行。' };
        const summary = state.agentRuns && state.agentRuns[key];
        // R10: external engine runs cannot be "continued" — re-sending the last
        // user message would replay the task. Ask the user to send a new message.
        if ((typeof isExternalBackendId === 'function' && isExternalBackendId(chat.backend)) || (summary && summary.backend && summary.backend !== 'builtin')) {
            return { ok: false, code: 'external_continue_unsupported', error: '外部引擎对话不支持继续执行，请直接发送新消息。' };
        }
        if (summary) {
            if (summary.chatId && summary.chatId !== chat.id) return { ok: false, error: '该运行不属于当前对话。' };
            if (summary.status === 'running') return { ok: false, error: '该任务仍在执行中。' };
            if (!['interrupted', 'max_steps', 'cancelled', 'needs_user', 'error'].includes(summary.status)) {
                return { ok: false, error: '该任务已正常完成，无需继续。' };
            }
        }
        if (typeof prepareMessagesForModelWithRefs !== 'function') return { ok: false, error: '当前版本不支持 Agent 继续执行。' };
        const [providerId, modelName] = String(chat.model || '').split('|');
        const provider = (state.settings?.providers || []).find(item => item.id === providerId);
        if (!provider || !modelName || !provider.endpoint || !provider.apiKey) {
            return { ok: false, error: '请先配置所有选中模型的服务商、API Key 和模型 ID。' };
        }
        let overrides = {};
        try {
            overrides = typeof getConversationNumericOverrides === 'function' ? (getConversationNumericOverrides(chat) || {}) : {};
            if (typeof getConversationModelMetadata === 'function' && typeof getModelParameterInfo === 'function' && typeof validateModelParameterOverrides === 'function') {
                validateModelParameterOverrides(overrides, getModelParameterInfo(getConversationModelMetadata(provider, modelName)));
            }
        } catch (error) {
            return { ok: false, error: error?.message || String(error) };
        }
        let systemPrompt = chat.systemPrompt ?? state.settings.systemPrompt ?? '';
        const skill = state.activeSkillId && typeof getAllCompanions === 'function'
            ? getAllCompanions().find(item => item.id === state.activeSkillId) : null;
        if (skill?.prompt) systemPrompt = skill.prompt;
        const enableThinking = chat.enableThinking ?? (state.settings.enableThinking !== false);
        const reasoningEffort = typeof getConversationReasoningEffort === 'function'
            ? getConversationReasoningEffort(chat) : undefined;
        let prepared;
        try {
            prepared = prepareMessagesForModelWithRefs(chat.messages || [], provider, modelName, false);
        } catch (error) {
            return { ok: false, error: error?.message || String(error) };
        }
        const request = {
            requestId: generateId(), endpoint: provider.endpoint, providerId, modelName,
            systemPrompt, messages: prepared.messages, chatId: chat.id, enableThinking,
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...Object.fromEntries(['temperature', 'top_p'].filter(name => overrides[name] !== undefined).map(name => [name, overrides[name]])),
            ...this.buildRequestFields(chat, provider, modelName, { agentRunRefs: prepared.runRefs || [] }),
            continueFromRunId: key,
            continuationOf: key
        };
        this.continuePendingSet().add(key);
        this.recoverySet().add(key);
        try {
            beginChatRequests([request]);
        } catch (error) {
            this.continuePendingSet().delete(key);
            this.recoverySet().delete(key);
            return { ok: false, error: error?.message || String(error) };
        }
        this.syncRecoveryBanner();
        try {
            window.api.sendMessageStream(request);
        } catch (error) {
            try { finishChatRequest({ requestId: request.requestId, chatId: chat.id, error: error?.message || String(error) }); } catch (_) { /* ignore */ }
            this.continuePendingSet().delete(key);
            this.recoverySet().delete(key);
            return { ok: false, error: error?.message || String(error) };
        }
        return { ok: true, requestId: request.requestId, chatId: chat.id };
    },

    async restoreRunAsMessage(runId) {
        if (!runId) return { ok: false, error: '缺少运行 ID' };
        if (!window.api || typeof window.api.getAgentRun !== 'function') return { ok: false, error: '当前版本不支持恢复运行记录' };
        let result;
        try { result = await window.api.getAgentRun({ runId }); }
        catch (error) { return { ok: false, error: error?.message || String(error) }; }
        if (!result || result.ok === false) return { ok: false, error: result?.error || '运行记录不存在或已不可用' };
        const header = result.header || {};
        const chat = (state.chats || []).find(item => item && item.id === header.chatId) || this.currentChat();
        if (!chat) return { ok: false, error: '找不到对应的对话' };
        if (!Array.isArray(chat.messages)) chat.messages = [];
        if (chat.messages.some(message => message && message.role === 'assistant' && message.agent && message.agent.runId === runId)) {
            this.recoverySet().add(runId);
            this.refreshRecoveryMap();
            this.syncRecoveryBanner();
            return { ok: true, existed: true };
        }
        const message = this.messageFromRun(result);
        if (!message) return { ok: false, error: '无法从运行记录生成消息' };
        chat.messages.push(message);
        this.recoverySet().add(runId);
        if (typeof saveChats === 'function') { try { await saveChats(); } catch (_) { /* ignore */ } }
        if (state.currentChatId === chat.id && typeof renderMessages === 'function') {
            try { renderMessages(chat.messages); } catch (_) { /* ignore */ }
        }
        this.refreshRecoveryMap();
        this.syncRecoveryBanner();
        return { ok: true, message };
    },

    onRequestFinished(request, message, data = {}) {
        if (!request) return;
        const pending = this.continuePendingSet();
        if (request.continuationOf) {
            if (data && data.error) {
                this.recoverySet().delete(request.continuationOf);
                this.showRecoveryError('无法继续执行：' + (data.error || '未知错误'));
            } else {
                this.recoverySet().add(request.continuationOf);
            }
            pending.delete(request.continuationOf);
        }
        this.resetRecoveryButtons();
        if (typeof this.syncRecovery === 'function') void this.syncRecovery();
    },

    resetRecoveryButtons() {
        try {
            const buttons = document.querySelectorAll('#agent-recovery-continue-btn, #agent-recovery-continue, #agent-recovery-restore-btn, #agent-recovery-restore');
            for (const button of buttons) {
                if (button.dataset && button.dataset.agentRecoverySubmitting === 'true') {
                    button.dataset.agentRecoverySubmitting = 'false';
                    button.disabled = false;
                    button.removeAttribute('aria-busy');
                    button.textContent = button.dataset.agentRecoveryLabel || button.textContent;
                }
            }
        } catch (_) { /* ignore */ }
    },

    // Read-only run record panel. Prefers AgentUi's implementation; falls back
    // to a minimal spec-compatible <details class="agent-run-record"> when the
    // UI layer has not provided one (never a duplicate banner/modal).
    async openRunRecord(runId) {
        if (!runId) return { ok: false, error: '缺少运行 ID' };
        if (typeof AgentUi !== 'undefined') {
            for (const name of ['openRunRecord', 'showRunRecord', 'toggleRunRecord', 'renderRunRecord']) {
                if (typeof AgentUi[name] === 'function') {
                    try { await AgentUi[name](runId); return { ok: true, ui: true }; }
                    catch (error) { return { ok: false, error: error?.message || String(error) }; }
                }
            }
        }
        if (!window.api || typeof window.api.getAgentRun !== 'function') return { ok: false, error: '当前版本不支持查看运行记录' };
        let panel = Array.from(document.querySelectorAll('.agent-run-record')).find(el => el.dataset && el.dataset.runId === String(runId));
        if (!panel) {
            panel = document.createElement('details');
            panel.className = 'agent-run-record';
            panel.dataset.runId = String(runId);
            panel.open = true;
            const summary = document.createElement('summary');
            summary.className = 'agent-run-record-head';
            summary.textContent = '运行记录';
            const body = document.createElement('div');
            body.className = 'agent-run-record-body';
            const loading = document.createElement('p');
            loading.className = 'agent-run-record-loading';
            loading.setAttribute('role', 'status');
            loading.textContent = '正在读取运行记录…';
            const errorEl = document.createElement('p');
            errorEl.className = 'agent-run-record-error';
            errorEl.setAttribute('role', 'alert');
            errorEl.hidden = true;
            const content = document.createElement('div');
            content.className = 'agent-run-record-content';
            body.append(loading, errorEl, content);
            panel.append(summary, body);
            const banner = document.getElementById('agent-recovery-banner');
            const container = document.getElementById('message-container') || document.querySelector('.chat-area') || document.body;
            if (banner && banner.parentNode) banner.parentNode.insertBefore(panel, banner.nextSibling);
            else container.appendChild(panel);
        } else {
            panel.open = true;
        }
        const loading = panel.querySelector('.agent-run-record-loading');
        const errorEl = panel.querySelector('.agent-run-record-error');
        const content = panel.querySelector('.agent-run-record-content');
        if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
        if (loading) { loading.hidden = false; loading.textContent = '正在读取运行记录…'; }
        let result;
        try { result = await window.api.getAgentRun({ runId }); }
        catch (error) { result = { ok: false, error: error?.message || String(error) }; }
        if (loading) loading.hidden = true;
        if (!result || result.ok === false) {
            if (errorEl) {
                errorEl.hidden = false;
                errorEl.textContent = result?.code === 'not_found' || /不存在/.test(String(result?.error || ''))
                    ? '运行记录已不可用（可能已被清理）。'
                    : '读取运行记录失败：' + (result?.error || '未知错误');
            }
            return { ok: false, error: result?.error };
        }
        if (content) {
            content.textContent = '';
            const records = Array.isArray(result.records) ? result.records : [];
            const lines = [];
            for (const record of records) {
                if (!record || typeof record !== 'object') continue;
                if (record.type === 'assistant' && record.content) lines.push('步骤 ' + (record.step || '?') + '：' + String(record.content).slice(0, 2000));
                else if (record.type === 'tool-call') lines.push('工具调用：' + (record.tool || '') + ' ' + (record.purpose || ''));
                else if (record.type === 'tool-result') lines.push('工具结果：' + (record.tool || '') + ' · ' + (record.status || '') + ' ' + String(record.content || '').slice(0, 400));
                else if (record.type === 'approval-decision') lines.push('审批决定：' + (record.decision || ''));
                else if (record.type === 'run-end') lines.push('结束：' + (record.status || ''));
            }
            const pre = document.createElement('pre');
            pre.className = 'agent-run-record-text';
            pre.textContent = lines.join('\n') || '（无步骤记录）';
            content.appendChild(pre);
        }
        return { ok: true, ui: false };
    },

    // --- Final message helpers ---------------------------------------------------
    finalText(request, data = {}) {
        if (typeof data?.finalText === 'string') return data.finalText;
        const agent = request?.agentState;
        const status = data?.agentStatus || (data?.cancelled ? 'cancelled' : (data?.error ? 'error' : 'completed'));
        if (status === 'cancelled' || status === 'error' || data?.error || data?.cancelled) {
            return request.content ? request.content.text() : '';
        }
        if (agent && typeof agent.finalStepText === 'string') return agent.finalStepText;
        return request.content ? request.content.text() : '';
    },

    buildSummary(request, data = {}) {
        const agent = request.agentState || this.createRequestState(request);
        const serverSteps = Array.isArray(data.steps) ? data.steps : null;
        let steps;
        if (serverSteps) {
            steps = serverSteps;
        } else {
            steps = agent.steps.map(step => {
                const ended = agent.stepEnds[step.step] || {};
                const toolCalls = agent.toolOrder
                    .filter(id => (agent.toolCalls[id]?.step || 1) === step.step)
                    .map(id => {
                        const call = agent.toolCalls[id];
                        return {
                            callId: call.callId, tool: call.tool, source: call.source || 'builtin',
                            title: call.title || this.getToolDisplayName(call.tool),
                            purpose: call.purpose || '',
                            permission: call.permission || 'auto',
                            ...(call.decision ? { decision: call.decision } : {}),
                            status: call.status === 'running' || call.status === 'pending' || call.status === 'awaiting_approval' ? 'cancelled' : call.status,
                            argsSummary: call.args && typeof call.args === 'object' ? call.args : undefined,
                            durationMs: call.durationMs ?? 0, outputChars: call.outputChars ?? 0,
                            truncated: !!call.truncated,
                            outputPreview: typeof call.outputPreview === 'string' ? call.outputPreview.slice(0, 2000) : '',
                            error: call.error || null,
                            exitCode: call.exitCode ?? null,
                            ...(call.operation ? { operation: call.operation } : {}),
                            ...(call.target ? { target: call.target } : {}),
                            ...(call.diff ? { diff: call.diff } : {}),
                            ...(Array.isArray(call.commandActions) && call.commandActions.length ? { commandActions: call.commandActions } : {})
                        };
                    });
                return { step: step.step, finishReason: ended.finishReason || null, usage: ended.usage || null, toolCalls };
            });
        }
        const toolCallCount = steps.reduce((count, step) => count + (Array.isArray(step?.toolCalls) ? step.toolCalls.length : 0), 0);
        const status = data.agentStatus
            || (data.cancelled ? 'cancelled' : (data.error ? 'error' : 'completed'));
        const todos = this.boundTodoSummary(agent.todos);
        // v2.4 C: message.agent.subagents (bounded to ≤4KB, compact fields).
        const subagents = this.boundSubagentSummary(agent.subagents);
    const summary = {
        ...(data.agentRunId || agent.runId ? { runId: data.agentRunId || agent.runId } : {}),
        status,
        stepCount: steps.length,
        toolCallCount,
        ...(data.permissionMode || agent.permissionMode ? { permissionMode: data.permissionMode || agent.permissionMode } : {}),
        ...(todos ? { todos } : {}),
        ...(subagents ? { subagents } : {}),
        steps
    };
        if (data.usageTotal) summary.usageTotal = data.usageTotal;
        if (typeof SessionStats !== 'undefined' && typeof SessionStats.computeRunStats === 'function') {
            try {
                summary.stats = SessionStats.computeRunStats({
                    steps,
                    usageTotal: data.usageTotal || null,
                    totalDurationMs: data.totalDurationMs,
                    firstTokenLatency: data.firstTokenLatency,
                    contextPercent: agent.contextBudget && agent.contextBudget.percent != null ? agent.contextBudget.percent : null
                });
            } catch (_) {}
        }
        if (data.stepsTruncated) summary.stepsTruncated = true;
        // v2.2 M1: external backend markers (absent for builtin runs).
        if (data.backend && data.backend !== 'builtin') summary.backend = data.backend;
        if (data.external && typeof data.external === 'object') {
            summary.external = {
                ...(data.external.threadId ? { threadId: String(data.external.threadId).slice(0, 200) } : {}),
                ...(data.external.model ? { model: String(data.external.model).slice(0, 200) } : {}),
                ...(data.external.level ? { level: String(data.external.level).slice(0, 8) } : {})
            };
        }
        return this.boundSummary(summary);
    },

    summaryBytes(value) {
        const json = JSON.stringify(value);
        if (typeof TextEncoder !== 'undefined') {
            try { return new TextEncoder().encode(json).length; } catch (_) { /* fall through */ }
        }
        return json.length;
    },

    // Keeps the per-message agent summary within 64KB. The full record stays in
    // the main-process run JSONL; the compact copy is what chats/export contain.
    boundSummary(summary) {
        if (!summary || typeof summary !== 'object') return summary;
        const maxBytes = 64 * 1024;
        if (this.summaryBytes(summary) <= maxBytes) return summary;
        let truncated = !!summary.stepsTruncated;
        const steps = (Array.isArray(summary.steps) ? summary.steps : []).map(step => {
            if (!step || typeof step !== 'object') return step;
            return {
                ...step,
                toolCalls: (Array.isArray(step.toolCalls) ? step.toolCalls : []).map(call => {
                    if (!call || typeof call !== 'object') return call;
                    const next = { ...call };
                    if (typeof next.outputPreview === 'string' && next.outputPreview.length > 1000) {
                        next.outputPreview = next.outputPreview.slice(0, 1000) + '…';
                        truncated = true;
                    }
                    if (next.argsSummary && JSON.stringify(next.argsSummary).length > 400) {
                        next.argsSummary = { _truncated: JSON.stringify(next.argsSummary).slice(0, 400) + '…' };
                        truncated = true;
                    }
                    if (next.diff && Array.isArray(next.diff.lines) && next.diff.lines.length > 100) {
                        next.diff = { ...next.diff, lines: next.diff.lines.slice(0, 100), truncated: true };
                        truncated = true;
                    }
                    return next;
                })
            };
        });
        let candidate = { ...summary, steps, ...(truncated ? { stepsTruncated: true } : {}) };
        if (this.summaryBytes(candidate) <= maxBytes) return candidate;
        const bounded = [];
        let dropped = false;
        for (const step of steps) {
            if (!step || typeof step !== 'object') continue;
            const kept = { ...step, toolCalls: [] };
            if (this.summaryBytes({ ...candidate, steps: [...bounded, kept] }) > maxBytes) {
                dropped = true;
                continue;
            }
            for (const call of step.toolCalls || []) {
                const test = { ...candidate, steps: [...bounded, { ...kept, toolCalls: [...kept.toolCalls, call] }] };
                if (this.summaryBytes(test) > maxBytes) {
                    dropped = true;
                    continue;
                }
                kept.toolCalls.push(call);
            }
            bounded.push(kept);
        }
        candidate = { ...candidate, steps: bounded, ...(dropped || truncated ? { stepsTruncated: true } : {}) };
        if (this.summaryBytes(candidate) > maxBytes) {
            candidate = { ...candidate, steps: [], stepCount: summary.stepCount || 0, stepsTruncated: true };
        }
        return candidate;
    },

    // v2.2 M3: message.agent.todos is bounded to ≤2KB. The main-process
    // validator already enforced the shape; this is the renderer-side trim.
    boundTodoSummary(todos) {
        if (!todos || typeof todos !== 'object' || !Array.isArray(todos.items)) return null;
        const items = todos.items.slice(0, 12).map(item => ({
            id: String((item && item.id) || '').slice(0, 40),
            text: String((item && item.text) || '').slice(0, 200),
            status: ['pending', 'in_progress', 'completed'].includes(item && item.status) ? item.status : 'pending'
        })).filter(item => item.text);
        if (!items.length) return null;
        const out = { items, ...(typeof todos.explanation === 'string' && todos.explanation ? { explanation: todos.explanation.slice(0, 500) } : {}) };
        while (this.summaryBytes(out) > 2048) {
            if (out.explanation) { delete out.explanation; continue; }
            if (out.items.length > 1) { out.items.pop(); continue; }
            if (out.items[0].text.length <= 1) break;
            out.items[0].text = out.items[0].text.slice(0, Math.floor(out.items[0].text.length / 2));
        }
        return out;
    },

    // v2.4 C: message.agent.subagents is bounded to ≤4KB. The full child run
    // stays in the child JSONL; this compact copy is what chats/export hold.
    boundSubagentSummary(subagents) {
        if (!Array.isArray(subagents)) return null;
        const items = [];
        for (const item of subagents) {
            if (!item || typeof item !== 'object') continue;
            const subagentId = String(item.subagentId || '').slice(0, 80);
            if (!subagentId) continue;
            const usage = item.usage && typeof item.usage === 'object' ? item.usage : {};
            items.push({
                subagentId,
                name: String(item.name || '').slice(0, 80),
                depth: Number.isInteger(Number(item.depth)) ? Math.max(0, Math.min(16, Number(item.depth))) : 1,
                status: String(item.status || 'completed').slice(0, 40),
                ...(item.stopReason ? { stopReason: String(item.stopReason).slice(0, 40) } : {}),
                task: String(item.task || '').slice(0, 500),
                durationMs: Number.isFinite(Number(item.durationMs)) ? Math.max(0, Number(item.durationMs)) : 0,
                usage: { total_tokens: Number(usage.total_tokens) || 0 },
                outputPreview: String(item.outputPreview || '').slice(0, 200),
                truncated: item.truncated === true,
                ...(item.runId ? { runId: String(item.runId).slice(0, 80) } : {}),
                ...(item.diagnostic ? { diagnostic: String(item.diagnostic).slice(0, 500) } : {}),
                ...(item.permissionMode ? { permissionMode: String(item.permissionMode).slice(0, 20) } : {}),
                ...(item.permissionTightened === true ? { permissionTightened: true } : {}),
                ...(item.parentPermissionMode ? { parentPermissionMode: String(item.parentPermissionMode).slice(0, 20) } : {})
            });
        }
        if (!items.length) return null;
        while (this.summaryBytes(items) > 4096) {
            if (items.length > 1) { items.pop(); continue; }
            const only = items[0];
            if (only.outputPreview && only.outputPreview.length > 1) {
                only.outputPreview = only.outputPreview.slice(0, Math.floor(only.outputPreview.length / 2));
                continue;
            }
            if (only.diagnostic) { delete only.diagnostic; continue; }
            if (only.task && only.task.length > 1) { only.task = only.task.slice(0, Math.floor(only.task.length / 2)); continue; }
            break;
        }
        return items;
    },
};

function handleAgentEvent(data) {
    if (typeof Agent !== 'undefined') Agent.handleEvent(data);
}

// PA-B1: the UI writes the session permission view synchronously (E2E reads it
// right after the click), but the authoritative grade lives in the main process.
// agentUi.js binds its own controls, so the three grade-changing actions are
// wrapped here — kept in this file, not in agentUi.js — to mirror each change
// into the main process in the background. A refusal rolls the view back.
(function wrapAgentUiPermissionActions() {
    if (typeof AgentUi === 'undefined' || !AgentUi || AgentUi.__permissionMirrorWrapped) return;
    AgentUi.__permissionMirrorWrapped = true;
    const chatOf = ui => (ui && typeof ui.currentChat === 'function' ? ui.currentChat() : null);
    const originalConfirmFullAuto = AgentUi.confirmFullAuto;
    if (typeof originalConfirmFullAuto === 'function') {
        AgentUi.confirmFullAuto = function confirmFullAuto() {
            const result = originalConfirmFullAuto.apply(this, arguments);
            try { Agent.mirrorPermissionGrade('full-auto', chatOf(this)); } catch (_) {}
            return result;
        };
    }
    const originalSelectChange = AgentUi.onPermissionSelectChange;
    if (typeof originalSelectChange === 'function') {
        AgentUi.onPermissionSelectChange = function onPermissionSelectChange(value) {
            const result = originalSelectChange.apply(this, arguments);
            if (value === 'readonly' || value === 'standard') {
                try { Agent.mirrorPermissionGrade(value, chatOf(this)); } catch (_) {}
            }
            return result;
        };
    }
    const originalRevertFullAuto = AgentUi.revertFullAuto;
    if (typeof originalRevertFullAuto === 'function') {
        AgentUi.revertFullAuto = function revertFullAuto() {
            const result = originalRevertFullAuto.apply(this, arguments);
            try { Agent.mirrorPermissionGrade('standard', chatOf(this)); } catch (_) {}
            return result;
        };
    }
})();
