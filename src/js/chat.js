// chat.js - Chat management functions

// -----------------------------------------
// Chat Management Logics
// -----------------------------------------
// v2 Phase B3: lazy, idempotent, in-memory compatibility for old chat records.
// Never deletes legacy fields (the old mode / comparison markers stay intact).
function normalizeChatShape(chat) {
    if (!chat || typeof chat !== 'object') return chat;
    const messages = Array.isArray(chat.messages) ? chat.messages : [];
    const hasComparisonMessages = messages.some(message => message && typeof message === 'object'
        && (message.comparisonModelId || message.comparisonModelName));
    // PB-S1: any old comparison flag or comparison message marks the record
    // read-only, even when comparisonModels is missing or incomplete.
    if (chat.isComparisonMode === true || hasComparisonMessages) {
        chat.legacyComparison = true;
    }
    if (!Array.isArray(chat.messages)) chat.messages = [];
    return chat;
}

function normalizeChats(chats) {
    if (!Array.isArray(chats)) return [];
    return chats.map(normalizeChatShape);
}

const COLLAPSED_WORKSPACES_STORAGE_KEY = 'agent-ui.collapsed-workspaces';
const COLLAPSED_WORKSPACES_MAX_RAW = 4096;
const COLLAPSED_WORKSPACES_MAX_ITEMS = 200;
const COLLAPSED_WORKSPACES_MAX_ID = 200;
function loadCollapsedWorkspaces() {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COLLAPSED_WORKSPACES_STORAGE_KEY) : null;
        if (typeof raw === 'string' && raw.length > COLLAPSED_WORKSPACES_MAX_RAW) {
            state.collapsedWorkspaces = new Set();
            return state.collapsedWorkspaces;
        }
        const parsed = raw ? JSON.parse(raw) : [];
        state.collapsedWorkspaces = new Set(Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string' && id && id.length <= COLLAPSED_WORKSPACES_MAX_ID).slice(0, COLLAPSED_WORKSPACES_MAX_ITEMS) : []);
    } catch (_) {
        state.collapsedWorkspaces = new Set();
    }
    return state.collapsedWorkspaces;
}
function persistCollapsedWorkspaces() {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(COLLAPSED_WORKSPACES_STORAGE_KEY, JSON.stringify(Array.from(state.collapsedWorkspaces || [])));
        }
    } catch (_) { /* storage unavailable */ }
}

function createNewChat(workspaceId) {
    if (typeof closeAllModals === 'function') closeAllModals();
    if (state.isCompressing) return;

    // Clear attachments preview and message input
    const attachmentsPreview = document.getElementById('attachments-preview');
    const attachmentsList = document.getElementById('attachments-list');
    if (attachmentsPreview) attachmentsPreview.style.display = 'none';
    if (attachmentsList) attachmentsList.innerHTML = '';
        if (typeof clearLocalPathChips === 'function') clearLocalPathChips();
    if (messageInput) messageInput.value = '';

    // Reset upload inputs to allow re-uploading the same files
    const imageUploadInput = document.getElementById('image-upload-input');
    const fileUploadInput = document.getElementById('file-upload-input');
    if (imageUploadInput) imageUploadInput.value = '';
    if (fileUploadInput) fileUploadInput.value = '';

    // Get default model from last used or first provider
    let defaultModel = state.settings.lastUsedModel || '';
    if (!defaultModel) {
        const providers = state.settings.providers || [];
        if (providers.length > 0) {
            const p = providers[0];
            const models = (p.models || "").split(',').map(m => m.trim()).filter(m => m);
            if (models.length > 0) {
                defaultModel = `${p.id}|${models[0]}`;
            }
        }
    }

    const targetWs = typeof Agent !== 'undefined' && typeof Agent.resolveNewChatWorkspace === 'function'
        ? Agent.resolveNewChatWorkspace(workspaceId)
        : (workspaceId || 'ws-default');
    // Reuse an existing blank chat in the same workspace (no messages / no run).
    const blank = (state.chats || []).find(chat => chat && chat.workspaceId === targetWs
        && Array.isArray(chat.messages) && chat.messages.length === 0
        && !(typeof hasActiveRequestsForChat === 'function' && hasActiveRequestsForChat(chat.id))
        && !(chat.agent && chat.agent.runId) && !chat.legacyComparison);
    if (blank) {
        const blankWsDefault = typeof Agent !== 'undefined' && typeof Agent.getWorkspaceDefaultPermissionMode === 'function'
            ? Agent.getWorkspaceDefaultPermissionMode(targetWs) : null;
        if (blankWsDefault && !blank.permissionMode) blank.permissionMode = blankWsDefault;
        if (!state.collapsedWorkspaces) state.collapsedWorkspaces = new Set();
        state.collapsedWorkspaces.delete(targetWs);
        persistCollapsedWorkspaces();
        switchChat(blank.id);
        try { if (typeof window !== 'undefined' && window.RightSidebarPanel && typeof window.RightSidebarPanel.resetToStartPage === 'function') window.RightSidebarPanel.resetToStartPage(); } catch (_) {}
        return blank.id;
    }

    const defaultSubagentsOn = !!(state.settings && state.settings.agent && state.settings.agent.subagents && state.settings.agent.subagents.enabled === true);
    const wsDefaultMode = typeof Agent !== 'undefined' && typeof Agent.getWorkspaceDefaultPermissionMode === 'function'
        ? Agent.getWorkspaceDefaultPermissionMode(targetWs) : null;
    const newChat = {
        id: generateId(),
        title: "新对话",
        model: defaultModel,
        workspaceId: targetWs,
        ...(wsDefaultMode ? { permissionMode: wsDefaultMode } : {}),
        messages: [],
        skillId: null, // 默认新对话不使用搭档
        ...(defaultSubagentsOn ? { subagentsEnabled: true } : {})
    };

    state.activeSkillId = null; // 同时也重置全局激活的搭档状态

    state.chats.unshift(newChat); // Add to top
    if (!state.collapsedWorkspaces) state.collapsedWorkspaces = new Set();
    state.collapsedWorkspaces.delete(targetWs);
    persistCollapsedWorkspaces();
    state.isNewFreshChat = true;
    state._newlyCreatedId = newChat.id; // temporary tracker
    saveChats();
    renderChatList();
    switchChat(newChat.id);
    try { if (typeof window !== 'undefined' && window.RightSidebarPanel && typeof window.RightSidebarPanel.resetToStartPage === 'function') window.RightSidebarPanel.resetToStartPage(); } catch (_) {}
    return newChat.id;
}

function switchChat(chatId) {
    if (typeof closeAllModals === 'function') closeAllModals();
    // Switching conversations is always allowed while a task runs in any chat;
    // only a global context compression in progress briefly holds navigation.
    if (state.isCompressing) return;
    if (!state.chats.some(c => c && c.id === chatId)) return;

    // v2.6.3: permission grade stays per-chat in memory when switching chats
    // (no cross-chat inheritance: each chat keeps its own mode). Grants are still
    // revoked on workspace change/removal, manual downgrade, reload/restart, and
    // never persisted to disk via save-chats.

    // Clear attachments preview and message input
    const attachmentsPreview = document.getElementById('attachments-preview');
    const attachmentsList = document.getElementById('attachments-list');
    if (attachmentsPreview) attachmentsPreview.style.display = 'none';
    if (attachmentsList) attachmentsList.innerHTML = '';
        if (typeof clearLocalPathChips === 'function') clearLocalPathChips();
    if (messageInput) messageInput.value = '';

    // Reset upload inputs to allow re-uploading the same files
    const imageUploadInput = document.getElementById('image-upload-input');
    const fileUploadInput = document.getElementById('file-upload-input');
    if (imageUploadInput) imageUploadInput.value = '';
    if (fileUploadInput) fileUploadInput.value = '';

    // Only keep flag if we are switching to the chat we just created
    if (state._newlyCreatedId !== chatId) {
        state.isNewFreshChat = false;
    }
    state._newlyCreatedId = null; // consume it

    state.currentChatId = chatId;
    const chat = normalizeChatShape(state.chats.find(c => c.id === chatId));
    try { if (typeof syncSubagentQuickToggle === 'function') syncSubagentQuickToggle(); } catch (_) {}
    try { if (typeof window !== 'undefined' && window.StartupLayout && typeof window.StartupLayout.recompute === 'function') window.StartupLayout.recompute(); } catch (_) {}

    if (chat) {
        if (typeof Agent !== 'undefined' && typeof Agent.expandChatGroup === 'function') {
            try { Agent.expandChatGroup(chat); } catch (_) {}
        }
        currentChatTitle.textContent = chat.title;

        // 切换对话时，先隐藏容器并禁用消息动画，避免闪烁
        messageContainer.classList.add('switching');
        messageContainer.classList.add('no-animation');

        requestAnimationFrame(() => {
            if (state.currentChatId !== chat.id) return;
            scrollToBottom();

            // 等待 DOM 布局完成后再显示（双 rAF 确保浏览器已完成 layout + paint）
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    if (state.currentChatId !== chat.id) return;
                    // 先移除 switching 显示容器（no-animation 仍然保持，确保没有过渡动画）
                    messageContainer.classList.remove('switching');

                    // 再使用一帧延迟后移除 no-animation，恢复后续新消息的动画
                    requestAnimationFrame(() => {
                        if (state.currentChatId !== chat.id) return;
                        messageContainer.classList.remove('no-animation');
                    });
                });
            });
        });

        // Backward compatibility for old model names without provider id
        if (chat.model && !chat.model.includes('|')) {
            const providers = state.settings.providers || [];
            let found = false;
            for (const p of providers) {
                if (p.models && p.models.includes(chat.model)) {
                    chat.model = `${p.id}|${chat.model}`;
                    found = true; break;
                }
            }
            if (!found && providers.length > 0) {
                chat.model = `${providers[0].id}|${chat.model}`;
            }

        }

        // 同步当前激活的搭档
        state.activeSkillId = chat.skillId || null;
        if (typeof renderCompanionsList === 'function') {
            renderCompanionsList();
        }

        // Sync model dropdown
        renderSearchableModelSelect();

        // Legacy comparison chats are read-only: hide the input area so no new
        // request can be sent from them. Old fields stay untouched on disk.
        const inputArea = document.getElementById('input-area');
        if (inputArea) inputArea.style.display = chat.legacyComparison ? 'none' : '';
        // Sync the layout first, then replace history before a send can append a live reply.
        renderMessages(chat.messages);
        // Re-attach live in-flight request cards for this chat so background
        // streaming continues rendering immediately after switching back.
        if (state.activeRequests && typeof messagesList !== 'undefined' && messagesList) {
            for (const request of Object.values(state.activeRequests)) {
                if (!request || request.chatId !== chat.id || !request.element) continue;
                messagesList.appendChild(request.element);
                if (request.contentDiv) request.contentDiv.messageTextBuffer = request.content;
                try { renderActiveRequest(request); updateActiveRequestStatus(request); } catch (_) {}
            }
        }
        if (typeof updateRequestControls === 'function') { try { updateRequestControls(); } catch (_) {} }
        if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
        if (typeof syncMcpSelector === 'function') { try { syncMcpSelector(); } catch (_) {} }
        if (typeof syncExternalFallback === 'function') { try { syncExternalFallback(); } catch (_) {} }
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncRecoveryBanner === 'function') {
            try { AgentUi.syncRecoveryBanner(); } catch (error) { console.error('AgentUi.syncRecoveryBanner failed:', error); }
        }
    }

    renderChatList(); // Update active class

    if (window.innerWidth < 768) {
        // Handle mobile sidebar auto-hide could go here
    }
}

function createChatItemElement(chat, group = null) {
    const div = document.createElement('div');
    const groupInfo = group || (typeof Agent !== 'undefined' && typeof Agent.sidebarGroupOf === 'function'
        ? Agent.sidebarGroupOf(chat) : { kind: 'unassigned', workspaceId: '' });
    const classes = ['chat-item'];
    if (chat.id === state.currentChatId) classes.push('active');
    if (chat.legacyComparison) classes.push('legacy-readonly');
    const chatRunning = typeof hasActiveRequestsForChat === 'function' && hasActiveRequestsForChat(chat.id);
    if (chatRunning) classes.push('is-running');
    div.className = classes.join(' ');
    div.dataset.chatId = chat.id;
    div.dataset.workspaceId = groupInfo.kind === 'workspace' ? groupInfo.workspaceId : '';

    // 获取图标信息
    let iconHtml = '<i class="ph ph-chat-circle"></i>';
    if (chat.skillId && typeof getCompanionIconInfo === 'function') {
        const allCompanions = getAllCompanions();
        const skill = allCompanions.find(s => s.id === chat.skillId);
        if (skill) {
            const info = getCompanionIconInfo(skill.name);
            iconHtml = `<i class="ph-fill ${info.icon}" style="color: ${info.color}"></i>`;
        }
    }
    let badgeHtml = '';
    if (groupInfo.kind === 'unassigned' && typeof chat.workspaceId === 'string' && chat.workspaceId) {
        badgeHtml += '<span class="chat-item-warn" title="原工作区已失效，请重新选择工作区"><i class="ph ph-warning"></i></span>';
    }
    if (chat.workspaceSkipped === true) {
        badgeHtml += '<span class="chat-item-badge" title="旧「仅对话（不用工具）」对话">仅对话</span>';
    }
    div.innerHTML = `
        <input type="checkbox" class="chat-item-checkbox" data-id="${escapeHtml(chat.id)}">
        ${iconHtml}
        <span class="chat-item-title">${escapeHtml(chat.title)}</span>
        ${chatRunning ? '<span class="chat-running-dot" title="任务运行中" aria-label="任务运行中"></span>' : ''}
        ${badgeHtml}
        <div class="chat-actions">
            <button class="more-btn" title="更多操作"><i class="ph ph-dots-three-outline"></i></button>
            <div class="chat-actions-menu">
                <button class="del-btn" title="删除"><i class="ph ph-trash"></i></button>
            </div>
        </div>
    `;

    const checkbox = div.querySelector('.chat-item-checkbox');
    if (checkbox) {
        checkbox.addEventListener('click', (e) => e.stopPropagation());
        checkbox.addEventListener('change', updateSelectedCount);
    }
    const moreBtn = div.querySelector('.more-btn');
    const menu = div.querySelector('.chat-actions-menu');
    if (moreBtn && menu) {
        moreBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.querySelectorAll('.chat-actions-menu.show').forEach(m => { if (m !== menu) m.classList.remove('show'); });
            menu.classList.toggle('show');
        });
    }
    const delBtn = div.querySelector('.del-btn');
    if (delBtn) {
        delBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (menu) menu.classList.remove('show');
            executeDeleteChat(chat.id);
        });
    }
    div.addEventListener('click', (e) => {
        if (!e.target.closest('.chat-actions') && !e.target.closest('.chat-item-checkbox')) switchChat(chat.id);
    });
    return div;
}

function renderWorkspaceGroupElement(workspace, chats) {
    const isDefault = workspace.id === 'ws-default';
    const hasActive = chats.some(chat => chat.id === state.currentChatId);
    const collapsed = !!(state.collapsedWorkspaces && state.collapsedWorkspaces.has(workspace.id)) && !hasActive;
    const unavailable = workspace.unavailable === true || workspace.available === false;
    const bodyId = 'ws-chats-' + workspace.id;
    const section = document.createElement('section');
    section.className = 'workspace-group' + (unavailable ? ' warning' : '');
    section.dataset.workspaceId = workspace.id;
    section.dataset.kind = 'workspace';
    if (isDefault) section.dataset.default = 'true';
    const name = String(workspace.name || workspace.id);
    const pathTitle = workspace.path || name;
    const newTitle = isDefault ? '在此工作区新建对话 (Ctrl+N)' : '在此工作区新建对话';
    const menuHtml = isDefault
        ? '<button type="button" role="menuitem" data-action="rename-workspace"><i class="ph ph-pencil-simple"></i>重命名</button>'
            + '<button type="button" role="menuitem" data-action="open-workspace"><i class="ph ph-folder-open"></i>打开文件夹</button>'
            + '<p class="workspace-group-menu-note" role="presentation">默认工作区不可移除</p>'
        : '<button type="button" role="menuitem" data-action="rename-workspace"><i class="ph ph-pencil-simple"></i>重命名</button>'
            + '<button type="button" role="menuitem" data-action="open-workspace"><i class="ph ph-folder-open"></i>打开文件夹</button>'
            + '<button type="button" role="menuitem" class="danger" data-action="remove-workspace"><i class="ph ph-trash"></i>移除工作区</button>';
    section.innerHTML = `
        <header class="workspace-group-header">
            <button type="button" class="workspace-group-toggle" aria-expanded="${collapsed ? 'false' : 'true'}"
                    aria-controls="${escapeHtml(bodyId)}" aria-label="折叠/展开 ${escapeHtml(name)}" title="折叠/展开">
                <i class="ph ph-caret-right"></i>
            </button>
            <span class="workspace-group-icon" aria-hidden="true"><i class="ph ph-folder"></i></span>
            <span class="workspace-group-name" title="${escapeHtml(pathTitle)}">${escapeHtml(name)}</span>
            ${isDefault ? '<span class="workspace-group-badge" title="主进程自动创建的默认工作区">默认</span>' : ''}
            <span class="workspace-group-count" aria-label="${chats.length} 个对话">${chats.length}</span>
            <button type="button" class="workspace-group-new" data-action="new-chat" title="${newTitle}"
                    aria-label="在${escapeHtml(name)}新建对话"><i class="ph ph-plus"></i></button>
            <div class="workspace-group-actions">
                <button type="button" class="workspace-group-more" data-action="workspace-menu" title="工作区操作"
                        aria-haspopup="menu" aria-expanded="false" aria-label="${escapeHtml(name)} 工作区操作">
                    <i class="ph ph-dots-three-outline"></i>
                </button>
                <div class="workspace-group-menu" role="menu" aria-label="${escapeHtml(name)} 工作区操作" hidden>
                    ${menuHtml}
                </div>
            </div>
        </header>
        <div class="workspace-group-chats" id="${escapeHtml(bodyId)}"${collapsed ? ' hidden' : ''}></div>
    `;
    const body = section.querySelector('.workspace-group-chats');
    if (unavailable) {
        const warning = document.createElement('div');
        warning.className = 'workspace-group-warning';
        const text = isDefault ? '默认工作区目录不可用。' : '工作区目录不可访问。';
        warning.innerHTML = '<i class="ph ph-warning"></i><span>' + text + '</span>';
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'agent-link-btn';
        action.dataset.action = isDefault ? 'repair-workspace' : 'remove-workspace';
        action.textContent = isDefault ? '重新创建文件夹' : '移除工作区';
        warning.appendChild(action);
        body.appendChild(warning);
    }
    if (!chats.length) {
        const empty = document.createElement('div');
        empty.className = 'workspace-group-empty';
        const label = document.createElement('span');
        label.textContent = '暂无对话';
        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.className = 'workspace-group-empty-new';
        newBtn.dataset.action = 'new-chat';
        newBtn.innerHTML = '<i class="ph ph-plus"></i>新对话';
        empty.append(label, newBtn);
        body.appendChild(empty);
    } else {
        for (const chat of chats) body.appendChild(createChatItemElement(chat, { kind: 'workspace', workspaceId: workspace.id }));
    }
    return section;
}

function renderSpecialGroupElement(kind, chats) {
    if (!chats.length) return null;
    const key = kind === 'legacy-comparison' ? 'legacy-comparison' : 'unassigned';
    const collapsed = !!(state.collapsedWorkspaces && state.collapsedWorkspaces.has(key))
        && !chats.some(chat => chat.id === state.currentChatId);
    const bodyId = kind === 'legacy-comparison' ? 'ws-chats-legacy' : 'ws-chats-unassigned';
    const section = document.createElement('section');
    section.className = 'workspace-group';
    section.dataset.workspaceId = '';
    section.dataset.kind = kind;
    const isLegacy = kind === 'legacy-comparison';
    const name = isLegacy ? '旧对比记录' : '未选择工作区';
    const icon = isLegacy ? 'ph-columns' : 'ph-folder-dashed';
    const title = isLegacy ? '旧版多模型对比记录（只读）' : '没有绑定工作区的旧对话（含旧「仅对话」与失效工作区）';
    section.innerHTML = `
        <header class="workspace-group-header">
            <button type="button" class="workspace-group-toggle" aria-expanded="${collapsed ? 'false' : 'true'}"
                    aria-controls="${bodyId}" aria-label="折叠/展开 ${name}" title="折叠/展开">
                <i class="ph ph-caret-right"></i>
            </button>
            <span class="workspace-group-icon" aria-hidden="true"><i class="ph ${icon}"></i></span>
            <span class="workspace-group-name" title="${title}">${name}</span>
            ${isLegacy ? '<span class="workspace-group-badge" data-kind="readonly">只读</span>' : ''}
            <span class="workspace-group-count" aria-label="${chats.length} 个对话">${chats.length}</span>
        </header>
        <div class="workspace-group-chats" id="${bodyId}"${collapsed ? ' hidden' : ''}></div>
    `;
    const body = section.querySelector('.workspace-group-chats');
    for (const chat of chats) body.appendChild(createChatItemElement(chat, { kind: isLegacy ? 'legacy-comparison' : 'unassigned', workspaceId: '' }));
    return section;
}

function renderChatList() {
    if (!chatListEl) return;
    const workspaces = typeof Agent !== 'undefined' && typeof Agent.getSidebarWorkspaces === 'function'
        ? Agent.getSidebarWorkspaces()
        : [];
    const groups = new Map(workspaces.map(ws => [ws.id, []]));
    const unassigned = [];
    const legacy = [];
    for (const chat of state.chats || []) {
        if (!chat) continue;
        const group = typeof Agent !== 'undefined' && typeof Agent.sidebarGroupOf === 'function'
            ? Agent.sidebarGroupOf(chat) : { kind: 'unassigned', workspaceId: '' };
        if (group.kind === 'legacy-comparison') legacy.push(chat);
        else if (group.kind === 'workspace' && groups.has(group.workspaceId)) groups.get(group.workspaceId).push(chat);
        else unassigned.push(chat);
    }
    chatListEl.innerHTML = '';
    for (const ws of workspaces) {
        chatListEl.appendChild(renderWorkspaceGroupElement(ws, groups.get(ws.id) || []));
    }
    const unassignedEl = renderSpecialGroupElement('unassigned', unassigned);
    if (unassignedEl) chatListEl.appendChild(unassignedEl);
    const legacyEl = renderSpecialGroupElement('legacy-comparison', legacy);
    if (legacyEl) chatListEl.appendChild(legacyEl);
    const activeEl = chatListEl.querySelector('.chat-item.active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        try { activeEl.scrollIntoView({ block: 'nearest' }); } catch (_) {}
    }
}

let chatMenuCloseHandlerInitialized = false;
function initChatMenuCloseHandler() {
    if (chatMenuCloseHandlerInitialized) return;
    chatMenuCloseHandlerInitialized = true;
    document.addEventListener('click', (event) => {
        document.querySelectorAll('.chat-actions-menu.show').forEach(m => m.classList.remove('show'));
        // v2.1 UI review: the delegated opener (events.js) runs in this same
        // click dispatch — don't immediately close the group menu it opened.
        const origin = event && event.target && typeof event.target.closest === 'function' ? event.target : null;
        if (origin && origin.closest('.workspace-group-more, .workspace-group-menu')) return;
        document.querySelectorAll('.workspace-group-menu').forEach(menu => {
            if (menu.hidden) return;
            menu.hidden = true;
            const header = menu.closest('.workspace-group-header');
            if (header) {
                header.classList.remove('menu-open');
                const more = header.querySelector('.workspace-group-more');
                if (more) more.setAttribute('aria-expanded', 'false');
            }
        });
    });
}

async function copyToClipboard(text, btn) {
    try {
        await navigator.clipboard.writeText(text);
        const icon = btn.querySelector('i');
        const oldClass = icon.className;
        icon.className = 'ph ph-check-circle';
        btn.classList.add('copied');
        setTimeout(() => {
            icon.className = oldClass;
            btn.classList.remove('copied');
        }, 2000);
    } catch (err) {
        console.error('Failed to copy: ', err);
    }
}

function saveChats() {
    return window.api.saveChats(state.chats).then(saved => {
        if (saved === false) throw new Error('未能写入对话文件');
        return saved;
    }).catch(error => {
        showNotification('对话保存失败：' + error.message + '。当前页面内容仍保留，请先导出对话。', 'error', 10000);
        return false;
    });
}

// -----------------------------------------
// Messaging Logics
// -----------------------------------------
function comparisonColumnId(modelId) { return 'comp-body-' + encodeURIComponent(modelId); }

function renderMessages(messages) {
    if (!messagesList) return;
    messagesList.innerHTML = '';
    if (typeof window !== 'undefined' && typeof window.updateSessionStatsBar === 'function') {
        try { window.updateSessionStatsBar(); } catch (_) {}
    }

    const fragment = document.createDocumentFragment();
    const companionsPanel = document.getElementById('companions-panel');
    const isNewFresh = (messages.length === 0);
    const currentChat = (state.chats || []).find(c => c.id === state.currentChatId);
    // B2: comparison entry is removed; only old records (legacyComparison) keep
    // the read-only column view.
    const legacyComparisonModels = currentChat && currentChat.legacyComparison
        && Array.isArray(currentChat.comparisonModels) && currentChat.comparisonModels.length >= 2
        ? currentChat.comparisonModels : null;
    if (messageContainer && messageContainer.classList) {
        messageContainer.classList.toggle('comparison-layout', !!legacyComparisonModels && !isNewFresh);
    }

    if (isNewFresh) {
        updateWelcomeScreen();
        renderSkillsBar();
        welcomeScreen.style.display = 'flex';
        if (companionsPanel) {
            companionsPanel.style.display = 'none'; // roles live on the dedicated 专家角色 page + header dropdown
        }
    } else {
        // --- Legacy comparison record: read-only column layout ---
        if (legacyComparisonModels) {
            welcomeScreen.style.display = 'none';
            if (companionsPanel) companionsPanel.style.display = 'none';

            const container = document.createElement('div');
            container.className = 'comparison-grid-container';
            
            // For each model, create a column and render the full history (User messages + this Model's responses)
            legacyComparisonModels.forEach(modelId => {
                const [pId, mName] = modelId.split('|');
                const provider = state.settings.providers.find(p => p.id === pId);
                const providerName = provider ? provider.name : pId;

                const col = document.createElement('div');
                col.className = 'comparison-column';
                col.dataset.modelId = modelId;

                // Column Header
                const header = document.createElement('div');
                header.className = 'comparison-header';
                header.innerHTML = `
                    <div class="model-name">
                        <i class="ph ph-cpu"></i>
                        <span title="${escapeHtml(providerName)} · ${escapeHtml(mName)}">${escapeHtml(mName)}</span>
                    </div>
                    <div class="model-status">就绪</div>
                `;
                col.appendChild(header);

                // Column Body (List of messages)
                const body = document.createElement('div');
                body.className = 'comparison-body';
                body.id = comparisonColumnId(modelId);
                
                // Render this specific model's timeline
                messages.forEach(msg => {
                    const role = msg.role || 'assistant';
                    // Show every user message, but only assistant messages aimed at this specific model
                    if (role === 'user' || role === 'system' || (role === 'assistant' && (msg.comparisonModelId ? msg.comparisonModelId === modelId : (msg.comparisonModelName === mName || msg.comparisonModelName === modelId)))) {
                        const payload = (msg && typeof msg === 'object' && 'content' in msg) ? msg.content : msg;
                        const messageItem = renderMessageItem(role, payload, msg);
                        if (messageItem) {
                            messageItem.style.marginBottom = '20px'; // Add some spacing
                            body.appendChild(messageItem);
                        }
                    }
                });

                const lastResponse = messages.filter(msg => msg.role === 'assistant' && (msg.comparisonModelId
                    ? msg.comparisonModelId === modelId
                    : msg.comparisonModelName === mName || msg.comparisonModelName === modelId)).at(-1);
                if (lastResponse) header.querySelector('.model-status').textContent = { error: '发生错误', cancelled: '已停止', truncated: '达到输出上限', interrupted: '回复中断' }[lastResponse.status] || '✓ 完成';
                col.appendChild(body);
                container.appendChild(col);
            });

            messagesList.appendChild(container);
        } else {
            // --- Normal Interleaved Layout ---
            welcomeScreen.style.display = 'none';
            if (companionsPanel) companionsPanel.style.display = 'none';

            let i = 0;
            while (i < messages.length) {
                const msg = messages[i];

                // 检查是否为旧版对比模式的历史响应 (打包显示)
                if (msg && typeof msg === 'object' && msg.role === 'assistant' && (msg.comparisonModelId || msg.comparisonModelName)) {
                    const compGroup = [];
                    while (i < messages.length && messages[i] && typeof messages[i] === 'object' && messages[i].role === 'assistant' && (messages[i].comparisonModelId || messages[i].comparisonModelName)) {
                        compGroup.push(messages[i]);
                        i++;
                    }

                    const grid = document.createElement('div');
                    grid.className = 'comparison-grid';
                    grid.style.margin = '8px 0 24px 0';
                    grid.style.display = 'flex';
                    grid.style.gap = '12px';
                    grid.style.overflowX = 'auto';

                    compGroup.forEach(cMsg => {
                        const col = document.createElement('div');
                        col.className = 'comparison-column';
                        col.style.flex = '1 1 300px';
                        col.style.minWidth = '300px';
                        col.style.border = '1px solid var(--border-subtle)';
                        col.style.borderRadius = '12px';
                        col.style.display = 'flex';
                        col.style.flexDirection = 'column';

                        const pName = cMsg.comparisonModelName;
                        const status = { error: '发生错误', cancelled: '已停止', truncated: '达到输出上限', interrupted: '回复中断' }[cMsg.status] || '✓ 完成';
                        const header = document.createElement('div');
                        header.className = 'comparison-header';
                        header.innerHTML = '<div class="model-name"><strong>' + escapeHtml(pName) + '</strong></div><div class="model-status">' + status + '</div>';
                        const body = document.createElement('div');
                        body.className = 'comparison-body';
                        body.appendChild(renderMessageItem('assistant', cMsg.content, cMsg));
                        col.append(header, body);
                        grid.appendChild(col);
                    });
                    fragment.appendChild(grid);
                    continue;
                }

                try {
                    const role = msg && typeof msg === 'object' && msg.role ? msg.role : 'assistant';
                    const payload = (msg && typeof msg === 'object' && 'content' in msg) ? msg.content : msg;
                    const messageItem = renderMessageItem(role, payload, msg);
                    if (messageItem) fragment.appendChild(messageItem);
                } catch (e) {
                    console.error('Failed to render message item:', e, msg);
                }
                i++;
            }
            messagesList.appendChild(fragment);
        }
    }

    // 后续逻辑保持不变
    if (typeof hljs !== 'undefined' && typeof hljs.highlightElement === 'function') {
        messagesList.querySelectorAll('pre code').forEach((block) => {
            try { hljs.highlightElement(block); } catch (e) {}
        });
    }
    updateBadge();
    requestAnimationFrame(() => {
        scrollToBottom();
    });
}

function renderMarkdownSafe(text) {
    const raw = typeof text === 'string' ? text : String(text ?? '');
    if (raw.length > RICH_TEXT_LIMIT) return '<pre class="long-text-content">' + escapeHtml(raw) + '</pre>';
    try {
        const sanitized = DOMPurify.sanitize(marked.parse(raw), {
            FORBID_TAGS: ['button', 'form', 'input', 'textarea', 'select', 'option', 'style'],
            FORBID_ATTR: ['id', 'name', 'style']
        });
        // Create application controls only after untrusted Markdown is sanitized.
        const root = document.createElement('div');
        root.innerHTML = sanitized;
        root.querySelectorAll('.code-block > pre > code[data-raw-b64]').forEach(code => {
            const block = code.closest('.code-block');
            let actions = block.querySelector('.code-actions');
            if (!actions) { actions = document.createElement('div'); actions.className = 'code-actions'; block.prepend(actions); }
            actions.replaceChildren();
            for (const [name, icon, label] of [['preview', 'play', '预览'], ['copy', 'copy', '复制']]) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'code-action-btn code-' + name + '-btn';
                button.title = label + '代码';
                button.innerHTML = '<i class="ph ph-' + icon + '"></i><span>' + label + '</span>';
                actions.appendChild(button);
            }
        });
        return root.innerHTML;
    } catch (e) {
        console.error('Markdown render error, fallback to plain text:', e);
        return `<pre class="markdown-body">${escapeHtml(raw)}</pre>`;
    }
}

function renderMessageItem(role, content, fullMsgObj = null) {
    welcomeScreen.style.display = 'none';

    // Agent messages delegate to the Agent timeline renderer when available.
    if (role === 'assistant' && fullMsgObj && fullMsgObj.agent && typeof AgentUi !== 'undefined' && typeof AgentUi.renderMessage === 'function') {
        try {
            const rendered = AgentUi.renderMessage(fullMsgObj);
            if (rendered) return rendered;
        } catch (error) {
            console.error('AgentUi.renderMessage failed:', error);
        }
    }

    const wrapper = document.createElement('div');
    wrapper.className = `message ${role}`;

    let icon = role === 'user' ? '<i class="ph ph-user"></i>' : '<i class="ph ph-robot"></i>';
    if (role === 'system') icon = '<i class="ph ph-warning"></i>';

    let htmlContent = '';
    if (role === 'system') {
        htmlContent = `<div class="markdown-body">${escapeHtml(typeof content === 'string' ? content : String(content ?? ''))}</div>`;
    } else if (role === 'assistant' || role === 'user') {
        // Backward-compatible: allow both string content and object payloads
        const rawContent = (content && typeof content === 'object' && content.content !== undefined) ? content.content : content;
        const rawReasoning = (content && typeof content === 'object' && content.reasoning_content) ? content.reasoning_content : '';

        if (rawReasoning && state.settings.enableThinking !== false) {
            htmlContent += `
                <details class="thinking-block">
                    <summary><i class="ph ph-brain"></i> 思考过程 <span class="thinking-preview">${escapeHtml(String(rawReasoning).replace(/\s+/g, ' ').trim().slice(0, 60))}</span></summary>
                    <div class="thinking-content markdown-body">${rawReasoning.length > RICH_TEXT_LIMIT ? '<div class="long-reasoning-slot"></div>' : renderMarkdownSafe(rawReasoning)}</div>
                </details>
            `;
        }
        if (rawContent != null && rawContent !== '') {
            htmlContent += rawContent.length > RICH_TEXT_LIMIT ? '<div class="long-content-slot"></div>' : `<div class="markdown-body">${renderMarkdownSafe(rawContent)}</div>`;
        }

        // Add attachments
        const attachments = (content && typeof content === 'object' && content.attachments) ? content.attachments : [];
        if (attachments.length > 0) {
            htmlContent += '<div class="attachments-container" style="margin-top: 12px; display: flex; gap: 8px; flex-wrap: wrap;">';
            attachments.forEach(attachment => {
                const attachmentType = String(attachment?.type || '');
                const attachmentName = escapeHtml(attachment?.name || '附件');
                const attachmentData = String(attachment?.data || '');
                const isImage = attachmentType.startsWith('image/');
                const safeImageData = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(attachmentData)
                    ? escapeHtml(attachmentData)
                    : '';
                if (isImage) {
                    htmlContent += `
                        <div style="position: relative; width: 80px; height: 80px; border-radius: var(--radius-sm); overflow: hidden; border: 1px solid var(--border-subtle);">
                            ${safeImageData ? `<img src="${safeImageData}" style="width: 100%; height: 100%; object-fit: cover;">` : '<i class="ph ph-image-broken"></i>'}
                            <div style="position: absolute; bottom: 0; left: 0; right: 0; background: rgba(0, 0, 0, 0.6); color: white; font-size: 10px; padding: 2px 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                                ${attachmentName}
                            </div>
                        </div>
                    `;
                } else {
                    htmlContent += `
                        <div style="position: relative; width: 80px; height: 80px; border-radius: var(--radius-sm); overflow: hidden; border: 1px solid var(--border-subtle); background: var(--bg-surface-elevated); display: flex; flex-direction: column; align-items: center; justify-content: center;">
                            <i class="ph ph-file" style="font-size: 24px; color: var(--text-muted);"></i>
                            <div style="font-size: 10px; color: var(--text-secondary); text-align: center; padding: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; width: 90%;">
                                ${attachmentName}
                            </div>
                        </div>
                    `;
                }
            });
            htmlContent += '</div>';
        }
    }

    if (fullMsgObj?.error) {
        // v2.3 M3 AC-4: error card with Chinese summary + code + requestId +
        // "复制诊断信息". Falls back to the plain line when AgentUi is absent.
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.renderErrorCardHtml === 'function') {
            htmlContent += AgentUi.renderErrorCardHtml(fullMsgObj.error, {
                code: fullMsgObj.errorCode || (fullMsgObj.diagnostics && fullMsgObj.diagnostics.code) || '',
                requestId: fullMsgObj.requestId || (fullMsgObj.diagnostics && fullMsgObj.diagnostics.requestId) || '',
                diagnostics: fullMsgObj.diagnostics || {}
            });
        } else {
            htmlContent += '<div class="message-error">❌ ' + escapeHtml(fullMsgObj.error) + '</div>';
        }
    }
    if (fullMsgObj?.warning) htmlContent += '<div class="message-warning">' + escapeHtml(fullMsgObj.warning) + '</div>';
    if (fullMsgObj?.status === 'cancelled') htmlContent += '<div class="tool-status">已停止生成</div>';

    const dataRaw = (content && typeof content === 'object' && content.content !== undefined) ? content.content : content;
    const dataReasoning = (content && typeof content === 'object' && content.reasoning_content) ? content.reasoning_content : '';

    wrapper.innerHTML = `
        <div class="avatar">${icon}</div>
        <div class="message-content">
            <div class="message-scroll">
                ${htmlContent || '<div class="markdown-body"></div>'}
            </div>
            ${(role === 'assistant' || role === 'user') ? `
                <div class="message-actions">
                    <button class="message-action-btn copy-btn" title="复制内容">
                        <i class="ph ph-copy"></i>
                    </button>
                    ${role === 'user' ? '<button class="message-action-btn edit-msg-btn" title="编辑并重新发送"><i class="ph ph-pencil-simple"></i></button>' : ''}
                </div>
            ` : ''}
            ${role === 'assistant' && !fullMsgObj ? '<div class="request-status" role="status"></div>' : ''}
        </div>
    `;

    wrapper.querySelector('.long-content-slot')?.append(createLongTextView(String(dataRaw)).element);
    wrapper.querySelector('.long-reasoning-slot')?.append(createLongTextView(String(dataReasoning)).element);

    // Agent replies keep the final answer first; tool steps live in a collapsible block.
    if (fullMsgObj && fullMsgObj.agent && typeof AgentUi !== 'undefined' && typeof AgentUi.appendHistoryTimeline === 'function') {
        AgentUi.appendHistoryTimeline(wrapper, fullMsgObj.agent);
    }

    // Attempt to render history meta info if available
    if (fullMsgObj) {
        const textRawForCount = typeof dataRaw === 'string' ? dataRaw : String(dataRaw || '');
        const wordCount = countMessageWords(textRawForCount);

        if (role === 'assistant') {
            const tokens = fullMsgObj.usage?.total_tokens ?? fullMsgObj.usage?.completion_tokens ?? fullMsgObj.usage?.output_tokens ?? '—';
            const latencyS = fullMsgObj.firstTokenLatency != null ? (fullMsgObj.firstTokenLatency / 1000).toFixed(1) + 's' : '';

            let providerNameLabel = '';
            if (fullMsgObj.model && state.chats) {
                // Determine model provider name if available
                const chat = state.chats.find(c => c.id === state.currentChatId);
                if (chat && chat.model && chat.model.includes('|')) {
                    const pId = fullMsgObj.providerId || chat.model.split('|')[0];
                    const provider = state.settings.providers.find(p => p.id === pId);
                    if (provider) providerNameLabel = provider.name;
                }
            }

            const parts = [];
            if (providerNameLabel) {
                parts.push(`${providerNameLabel} (${fullMsgObj.model || '—'})`);
            } else {
                parts.push(fullMsgObj.model || '—');
            }
            // AC-15: no usage still shows the placeholder “—”.
            parts.push(`${tokens} tokens`);
            parts.push(`${wordCount} words`);
            if (latencyS) parts.push('首个回复片段 ' + latencyS);
            if (fullMsgObj.totalDurationMs != null) parts.push('总耗时 ' + (fullMsgObj.totalDurationMs / 1000).toFixed(1) + 's');
            if (fullMsgObj.time) parts.push(fullMsgObj.time);

            const metaStr = parts.join(' · ');
            const messageContentEl = wrapper.querySelector('.message-content');
            if (messageContentEl) {
                // L3 (PRD §2.1/§8): per-message engine metadata for external runs.
                const agentSummary = fullMsgObj.agent && typeof fullMsgObj.agent === 'object' ? fullMsgObj.agent : null;
                if (agentSummary && agentSummary.backend && agentSummary.backend !== 'builtin') {
                    const external = agentSummary.external && typeof agentSummary.external === 'object' ? agentSummary.external : {};
                    const engineLabel = typeof externalBackendName === 'function' ? externalBackendName(agentSummary.backend) : 'Codex';
                    const engineParts = [(engineLabel === 'Codex CLI' ? '由 Codex 执行' : '由 ' + engineLabel + ' 执行')];
                    if (external.threadId) engineParts.push('thread ' + String(external.threadId).slice(0, 8));
                    if (external.model) engineParts.push('模型 ' + String(external.model).slice(0, 80));
                    const engineEl = document.createElement('div');
                    engineEl.className = 'message-engine-meta';
                    engineEl.dataset.backend = String(agentSummary.backend);
                    engineEl.textContent = engineParts.join(' · ');
                    messageContentEl.appendChild(engineEl);
                }
                const metaEl = document.createElement('div');
                metaEl.className = 'message-meta';
                metaEl.textContent = metaStr;
                messageContentEl.appendChild(metaEl);
            }
        } else if (role === 'user') {
            const parts = [`${wordCount} words`];
            if (fullMsgObj.time) parts.push(fullMsgObj.time);
            const metaStr = parts.join(' · ');
            const messageContentEl = wrapper.querySelector('.message-content');
            if (messageContentEl) {
                const metaEl = document.createElement('div');
                metaEl.className = 'message-meta';
                metaEl.style.textAlign = 'right';
                metaEl.textContent = metaStr;
                messageContentEl.appendChild(metaEl);
            }
        }
    }

    if (role === 'assistant' || role === 'user') {
        const copyBtn = wrapper.querySelector('.copy-btn');
        const messageContentEl = wrapper.querySelector('.message-content');
        copyBtn.addEventListener('click', () => copyToClipboard(getMessageRawText(messageContentEl), copyBtn));

        // Edit & resend for user messages
        const editBtn = wrapper.querySelector('.edit-msg-btn');
        if (editBtn && role === 'user') {
            editBtn.addEventListener('click', function handleEditClick() {
                if (typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy())) return;
                const currentText = getMessageRawText(messageContentEl);
                const messageScroll = wrapper.querySelector('.message-scroll');
                const actionsEl = wrapper.querySelector('.message-actions');
                const metaEl = wrapper.querySelector('.message-meta');

                // Build edit UI via DOM (avoids template literal nesting issues)
                var editContainer = document.createElement('div');
                editContainer.className = 'edit-message-container';

                var ta = document.createElement('textarea');
                ta.className = 'edit-msg-textarea';
                ta.style.cssText = 'width:100%;max-height:300px;padding:0;border:none;background:transparent;color:var(--text-primary);font-family:inherit;font-size:14px;line-height:1.6;resize:none;outline:none;overflow:hidden;';
                ta.value = currentText;

                // Auto-resize textarea height to fit content
                function autoResize() {
                    ta.style.height = 'auto';
                    ta.style.height = ta.scrollHeight + 'px';
                }
                ta.addEventListener('input', autoResize);

                var btnRow = document.createElement('div');
                btnRow.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px;padding-top:8px;border-top:1px solid var(--border-subtle);';

                var cancelBtn = document.createElement('button');
                cancelBtn.className = 'btn btn-ghost';
                cancelBtn.style.cssText = 'padding:5px 14px;font-size:12px;border-radius:6px;';
                cancelBtn.textContent = '取消';

                var submitBtn = document.createElement('button');
                submitBtn.className = 'btn btn-primary';
                submitBtn.style.cssText = 'padding:5px 14px;font-size:12px;border-radius:6px;';
                submitBtn.textContent = '保存并发送';

                btnRow.appendChild(cancelBtn);
                btnRow.appendChild(submitBtn);
                editContainer.appendChild(ta);
                editContainer.appendChild(btnRow);

                // Hide original display, show editor
                messageScroll.style.display = 'none';
                if (actionsEl) actionsEl.style.display = 'none';
                if (metaEl) metaEl.style.display = 'none';
                messageContentEl.appendChild(editContainer);

                ta.focus();
                ta.selectionStart = ta.selectionEnd = ta.value.length;
                // Initial resize to fit existing content
                requestAnimationFrame(autoResize);

                cancelBtn.addEventListener('click', function() {
                    editContainer.remove();
                    messageScroll.style.display = '';
                    if (actionsEl) actionsEl.style.display = '';
                    if (metaEl) metaEl.style.display = '';
                });

                submitBtn.addEventListener('click', function() {
                    if (typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy())) return;
                    var newText = ta.value.trim();
                    if (!newText) return;

                    var chat = state.chats.find(function(c) { return c.id === state.currentChatId; });
                    if (!chat || !fullMsgObj) return;

                    var msgIndex = chat.messages.indexOf(fullMsgObj);
                    if (msgIndex === -1) {
                        // fallback: find by reference equality via findIndex
                        msgIndex = chat.messages.findIndex(function(m) { return m === fullMsgObj; });
                    }
                    if (msgIndex === -1) return;

                    // Truncate history from this user message onward (remove it + all following)
                    chat.messages.splice(msgIndex);
                    saveChats();
                    renderMessages(chat.messages);

                    // Put edited text into the input box and send
                    messageInput.value = newText;
                    messageInput.style.height = 'auto';
                    sendMessage();
                });
            });
        }
    }

    const messageContentEl = wrapper.querySelector('.message-content');
    if (messageContentEl) {
        messageContentEl.rawText = dataRaw ?? '';
        if (String(dataRaw ?? '').length <= RICH_TEXT_LIMIT) messageContentEl.dataset.raw = dataRaw ?? '';
        if (String(dataReasoning ?? '').length <= RICH_TEXT_LIMIT) messageContentEl.dataset.reasoning = dataReasoning ?? '';
    }

    return wrapper;
}

function sendMessage() {
    if (typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy())) return;
    const chat = state.chats.find(c => c.id === state.currentChatId);
    if (!chat) return;
    if (chat.legacyComparison) {
        showNotification('旧模型对比记录为只读，无法继续发送。请新建对话。', 'info', 4000);
        return;
    }
    const workspace = typeof Agent !== 'undefined' && typeof Agent.getWorkspace === 'function' ? Agent.getWorkspace(chat.workspaceId) : null;
    const cachePopulated = Array.isArray(state.agentWorkspaces) && state.agentWorkspaces.length > 0;
    const hasWorkspace = !!workspace || (!cachePopulated && !!chat.workspaceId);
    if (!chat.workspaceSkipped && !hasWorkspace) {
        showNotification('请先为当前对话选择工作区，或继续仅对话（不用工具）。', 'warning', 5000);
        return;
    }
    const text = messageInput.value.trim();
    const attachmentsList = document.getElementById('attachments-list');
    const attachments = Array.from(attachmentsList?.querySelectorAll('[data-file-name]') || []).map(item => ({
        name: item.dataset.fileName, type: item.dataset.fileType,
        size: parseInt(item.dataset.fileSize, 10), data: item.dataset.fileData
    }));
    const pendingPathChips = typeof getLocalPathChips === 'function' ? getLocalPathChips() : [];
    const NL = String.fromCharCode(10);
    const pathLines = pendingPathChips.map(p => '- ' + p.path).join(NL);
    const finalMessageText = text + (pathLines ? (text ? NL + NL : '') + '本地路径：' + NL + pathLines : '');
    if (!finalMessageText && attachments.length === 0) return;
    const messageContent = { content: finalMessageText, ...(attachments.length ? { attachments } : {}) };
    let finalSystemPrompt = chat.systemPrompt ?? state.settings.systemPrompt ?? '';
    const overrides = getConversationNumericOverrides(chat);
    const enableThinking = chat.enableThinking ?? (state.settings.enableThinking !== false);
    // v2.3 M3: the selected reasoning effort (a key of the model's
    // reasoningEfforts map). Legacy enableThinking stays as the fallback.
    const reasoningEffort = typeof getConversationReasoningEffort === 'function'
        ? getConversationReasoningEffort(chat) : undefined;
    const skill = state.activeSkillId && getAllCompanions().find(s => s.id === state.activeSkillId);
    if (skill?.prompt) finalSystemPrompt = skill.prompt;
    const [providerId, modelName] = String(chat.model || '').split('|');
    const provider = (state.settings.providers || []).find(p => p.id === providerId);
    // v2.2 M1: an external backend chat does not use chat-in-one credentials,
    // history or tools; it only forwards the current user text plus the
    // whitelisted backend id and the workspace id.
    const chatBackend = (typeof Agent !== 'undefined' && typeof Agent.getChatBackend === 'function')
        ? Agent.getChatBackend(chat) : 'builtin';
    let request;
    try {
        if (chatBackend !== 'builtin') {
            request = {
                requestId: generateId(), chatId: chat.id,
                backend: chatBackend,
                providerId: providerId || '', modelName: modelName || '',
                messages: [{ role: 'user', content: messageContent }],
                workspaceId: workspace ? workspace.id : (chat.workspaceId || null),
                // v2.2 M1: external engines only expose readonly (standard needs
                // the approval bridge, which is M2). The renderer can never widen it.
                permissionMode: 'readonly'
            };
        } else {
        if (!provider || !modelName || !provider.endpoint || !provider.apiKey) {
            throw new Error('请先配置当前模型的服务商、API Key 和模型 ID。');
        }
        const parameterInfo = getModelParameterInfo(getConversationModelMetadata(provider, modelName));
        validateModelParameterOverrides(overrides, parameterInfo);
        const prepared = (typeof prepareMessagesForModelWithRefs === 'function')
            ? prepareMessagesForModelWithRefs([...chat.messages, { role: 'user', content: messageContent }], provider, modelName)
            : { messages: prepareMessagesForModel([...chat.messages, { role: 'user', content: messageContent }], provider, modelName), runRefs: [] };
        const messages = prepared.messages;
        if (typeof estimateConversationTokens === 'function') {
            const est = estimateConversationTokens({ systemPrompt: finalSystemPrompt, messages, modelName,
                contextLimitTokens: getContextWindowTokensFromProvider(provider, modelName) });
            if (est.estimatedTotal > Math.floor(est.contextLimit * 0.98)) showNotification('模型「' + modelName + '」输入可能超过上下文上限（估算）。完整输入仍会发送，实际限制由服务端校验。', 'warning', 8000);
            if (est.estimatedTotal > Math.floor(est.contextLimit * 0.85)) showNotification('模型「' + modelName + '」接近上下文上限。', 'warning');
        }
        request = {
            requestId: generateId(), endpoint: provider.endpoint, providerId, modelName,
            systemPrompt: finalSystemPrompt, messages, chatId: chat.id,
            enableThinking,
            ...(reasoningEffort ? { reasoningEffort } : {}),
            ...Object.fromEntries(['temperature', 'top_p'].filter(key => overrides[key] !== undefined).map(key => [key, overrides[key]])),
            ...Agent.buildRequestFields(chat, provider, modelName, { agentRunRefs: prepared.runRefs || [] })
        };
        }
    } catch (error) {
        showNotification(error.message, 'error', 6000);
        return;
    }
    const requests = [request];
    chat.skillId = state.activeSkillId || null;
    // Now commit the user message to UI/state
    const d = new Date();
    const timeStr = String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');

    const userMsgObj = { role: 'user', content: messageContent, time: timeStr };
    chat.messages.push(userMsgObj);
    const userMsgEl = renderMessageItem('user', messageContent, userMsgObj);
    if (messagesList) {
        messagesList.appendChild(userMsgEl);
    } else {
        messageContainer.appendChild(userMsgEl);
    }

    // Hide welcome elements once first message is sent
    if (welcomeScreen) welcomeScreen.style.display = 'none';
    const companionsPanel = document.getElementById('companions-panel');
    if (companionsPanel) companionsPanel.style.display = 'none';
    const skillSection = document.querySelector('.skills-section');
    if (skillSection) skillSection.style.display = 'none';
    state.isNewFreshChat = false;

    messageInput.value = '';
    messageInput.style.height = 'auto'; // reset textarea height
    scrollToBottom();

    // Try to generate title after first user message
    if (chat.messages.length === 1 && chat.title === "新对话") {
        chat.title = generateTitleFromContent(messageContent);
        currentChatTitle.textContent = chat.title;
        renderChatList();
    }

    saveChats();


    if (attachmentsList) attachmentsList.innerHTML = '';
        if (typeof clearLocalPathChips === 'function') clearLocalPathChips();
    const attachmentsPreview = document.getElementById('attachments-preview');
    if (attachmentsPreview) attachmentsPreview.style.display = 'none';
    for (const id of ['image-upload-input', 'file-upload-input']) {
        const input = document.getElementById(id);
        if (input) input.value = '';
    }
    beginChatRequests(requests);
    for (const request of requests) {
        try { window.api.sendMessageStream(request); }
        catch (error) { finishChatRequest({ ...request, error: error.message }); }
    }
}

function scrollToBottom() {
    messageContainer.scrollTop = messageContainer.scrollHeight;
}

// -----------------------------------------
// Context usage + compression helpers (UI button)
// -----------------------------------------

function getCurrentChatProviderAndModel(chat) {
    let providerId, modelName;
    if (chat?.model && chat.model.includes('|')) {
        [providerId, modelName] = chat.model.split('|').map(s => s.trim());
    } else {
        const providers = state.settings.providers || [];
        if (providers.length > 0) {
            providerId = providers[0].id;
            const models = (providers[0].models || "").split(',').map(m => m.trim()).filter(m => m);
            modelName = models[0];
        }
    }
    const provider = (state.settings.providers || []).find(p => p.id === providerId);
    return { providerId, modelName, provider };
}

function getContextWindowTokensFromProvider(provider, modelName) {
    return getModelParameterInfo(getConversationModelMetadata(provider, modelName)).contextWindowTokens || null;
}

function buildMessagesForModelPreview(chat, extraUserText = '') {
    if (!chat) return [];
    const { provider, modelName } = getCurrentChatProviderAndModel(chat);
    let messages = chat.messages || [];
    const trimmed = String(extraUserText || '').trim();
    if (trimmed) messages = [...messages, { role: 'user', content: { content: trimmed } }];
    if (!provider) return messages;
    try {
        return prepareMessagesForModel(messages, provider, modelName);
    } catch (_) {
        // Estimation remains available even if a model cannot accept a stored attachment.
        return messages;
    }
}

function getCurrentContextUsageEstimate({ includeDraftInput = false } = {}) {
    const chat = state.chats.find(c => c.id === state.currentChatId);
    if (!chat) return null;

    const { modelName, provider } = getCurrentChatProviderAndModel(chat);
    const contextLimitTokens = getContextWindowTokensFromProvider(provider, modelName);

    let systemPrompt = chat.systemPrompt || state.settings.systemPrompt || '';
    if (state.activeSkillId) {
        const allCompanions = getAllCompanions();
        const skill = allCompanions.find(s => s.id === state.activeSkillId);
        if (skill?.prompt) systemPrompt = skill.prompt;
    }
    const draft = includeDraftInput ? (messageInput?.value || '') : '';
    const messagesForModel = buildMessagesForModelPreview(chat, draft);

    if (typeof estimateConversationTokens !== 'function') return null;
    return estimateConversationTokens({
        systemPrompt,
        messages: messagesForModel,
        modelName,
        contextLimitTokens
    });
}

async function compressCurrentChatContext() {
    if (isChatBusy()) return;
    const chat = state.chats.find(c => c.id === state.currentChatId);
    if (!chat) return;
    const { modelName, provider } = getCurrentChatProviderAndModel(chat);
    if (!provider?.apiKey || !provider?.endpoint) {
        showNotification('请先配置当前模型的服务商', 'error');
        return;
    }
    const keepLast = 6;
    const snapshot = chat.messages.slice();
    if (snapshot.length <= keepLast + 2) {
        showNotification('当前对话内容较少，无需压缩。', 'info');
        return;
    }
    const older = snapshot.slice(0, -keepLast);
    const transcript = older.map(m => {
        const payload = m.content;
        const text = Array.isArray(payload)
            ? payload.filter(part => part?.type === 'text').map(part => part.text).join(' ')
            : typeof payload === 'string' ? payload : (payload?.content || '');
        const files = (payload?.attachments || []).map(a => '[附件: ' + a.name + ']').join(' ');
        const model = m.comparisonModelId || m.comparisonModelName;
        return m.role + (model ? ' (' + model + ')' : '') + ': ' + text + ' ' + files;
    }).join('\n');
    state.isCompressing = true;
    updateRequestControls();
    try {
        showNotification('正在压缩上下文…', 'info');
        const res = await window.api.summarizeChat({ endpoint: provider.endpoint, providerId: provider.id, modelName,
            systemPrompt: 'You are a helpful assistant.', temperature: 0.2, max_tokens: 800,
            messages: [{ role: 'user', content: '请把下列对话及已有摘要合并成中文长期记忆摘要。保留关键事实、目标、约束和待办，不要编造。\n\n' + transcript }] });
        if (!res?.ok || !res.summary) throw new Error(res?.error || '未收到摘要');
        // Do not overwrite edits or deleted conversations. Preserve any appended messages.
        if (!state.chats.includes(chat) || !snapshot.every((m, i) => chat.messages[i] === m)) throw new Error('对话已发生变化，请重新压缩。');
        const appended = chat.messages.slice(snapshot.length);
        chat.messages = [{ role: 'system', content: '[对话摘要] (' + new Date().toLocaleString() + ')\n' + res.summary }, ...snapshot.slice(-keepLast), ...appended];
        saveChats();
        if (state.currentChatId === chat.id) { renderMessages(chat.messages); scrollToBottom(); }
        showNotification('已压缩早期对话，保留最近 ' + keepLast + ' 条消息。', 'success');
    } catch (error) {
        showNotification('压缩失败：' + error.message, 'error', 6000);
    } finally {
        state.isCompressing = false;
        updateRequestControls();
    }
}

// Textarea auto-resize - moved to setupEvents() in events.js
