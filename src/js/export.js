// export.js - Import/Export functions

// -----------------------------------------
// Export Mode Logics
// -----------------------------------------
function enterExportMode() {
    state.isExportMode = true;
    state._collapsedBeforeExport = new Set(state.collapsedWorkspaces || []);
    state.collapsedWorkspaces = new Set();
    document.getElementById('sidebar-actions-default').style.display = 'none';
    document.getElementById('sidebar-actions-export').style.display = 'flex';
    document.getElementById('chat-list').classList.add('export-mode');
    const sidebar = document.getElementById('sidebar');
    if (sidebar) sidebar.classList.add('export-mode');
    document.getElementById('select-all-chats').checked = false;
    updateSelectedCount();
    renderChatList();
}

function exitExportMode() {
    state.isExportMode = false;
    if (state._collapsedBeforeExport) {
        state.collapsedWorkspaces = new Set(state._collapsedBeforeExport);
        state._collapsedBeforeExport = null;
        if (typeof persistCollapsedWorkspaces === 'function') persistCollapsedWorkspaces();
    }
    document.getElementById('sidebar-actions-default').style.display = 'flex';
    document.getElementById('sidebar-actions-export').style.display = 'none';
    document.getElementById('chat-list').classList.remove('export-mode');
    const sidebar = document.getElementById('sidebar');
    if (sidebar) sidebar.classList.remove('export-mode');
    renderChatList();
}

function toggleSelectAll(e) {
    const checked = e.target.checked;
    document.querySelectorAll('.chat-item-checkbox').forEach(cb => {
        cb.checked = checked;
    });
    updateSelectedCount();
}

function updateSelectedCount() {
    const selected = document.querySelectorAll('.chat-item-checkbox:checked').length;
    document.getElementById('selected-count').textContent = `${selected} 已选`;

    const total = document.querySelectorAll('.chat-item-checkbox').length;
    document.getElementById('select-all-chats').checked = total > 0 && selected === total;
}

// v2 Phase B3: exports stay backward compatible (same chat shape) and add an
// optional schemaVersion/permissionMode marker. Old fields are never stripped.
function prepareChatsForExport(chats) {
    return (Array.isArray(chats) ? chats : []).map(chat => {
        const normalized = typeof normalizeChatShape === 'function' ? normalizeChatShape(chat) : chat;
        const exported = { ...normalized, schemaVersion: 2 };
        // PB-A5 / PB-S3: session-only permission grade is never exported.
        delete exported.permissionMode;
        return exported;
    });
}

// PB-A5: imported chats are untrusted data. Strip session-only / security
// sensitive fields and only keep a workspaceId that still exists in the
// renderer's registered workspace list.
function sanitizeImportedChat(chat) {
    if (!chat || typeof chat !== 'object') return chat;
    delete chat.permissionMode;
    delete chat.workspaceSkipped;
    delete chat.mcpServerIds;
    const validWorkspaceIds = new Set((Array.isArray(state.agentWorkspaces) ? state.agentWorkspaces : [])
        .map(item => item && item.id).filter(Boolean).map(String));
    if (chat.workspaceId != null && !validWorkspaceIds.has(String(chat.workspaceId))) {
        delete chat.workspaceId;
    }
    if (typeof normalizeChatShape === 'function') normalizeChatShape(chat);
    return chat;
}

function confirmExport() {
    const selectedIds = Array.from(document.querySelectorAll('.chat-item-checkbox:checked'))
        .map(cb => cb.dataset.id);

    if (selectedIds.length === 0) {
        alert("请至少选择一个对话进行导出。");
        return;
    }

    const chatsToExport = state.chats.filter(c => selectedIds.includes(c.id));
    window.api.saveJsonFile({
        data: prepareChatsForExport(chatsToExport),
        defaultName: `chats_export_${new Date().toISOString().slice(0, 10)}.json`,
        title: '导出对话'
    }).then(result => {
        if (result.canceled) return;
        if (result.ok) {
            if (typeof showNotification === 'function') showNotification("导出成功", "success");
        } else {
            alert("导出失败: " + (result.error || '未知错误'));
        }
    });

    exitExportMode();
}

// -----------------------------------------
// Import / Export Logics
// -----------------------------------------
function exportChats() {
    if (state.chats.length === 0) {
        alert("没有可导出的对话。");
        return;
    }
    window.api.saveJsonFile({
        data: prepareChatsForExport(state.chats),
        defaultName: `chat_history_${new Date().toISOString().slice(0, 10)}.json`,
        title: '导出全部对话'
    }).then(result => {
        if (result.canceled) return;
        if (result.ok) {
            if (typeof showNotification === 'function') showNotification("导出成功", "success");
        } else {
            alert("导出失败: " + (result.error || '未知错误'));
        }
    });
}

function importChats(e) {
    if (isChatBusy()) return;
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function (event) {
        if (isChatBusy()) { e.target.value = ''; return; }
        try {
            const importedChats = JSON.parse(event.target.result);
            if (!Array.isArray(importedChats)) {
                throw new Error("Invalid format");
            }

            // Merge or replace options. Here we simply prepend and avoid ID collision.
            const existingIds = new Set(state.chats.map(c => c.id));
            importedChats.forEach(chat => {
                if (!chat.id || !chat.messages) return;
                // Basic validation
                if (existingIds.has(chat.id)) {
                    chat.id = generateId(); // Assign a new ID to avoid conflict
                }
                // Accept old export/backup formats (no schemaVersion) and lazily
                // mark legacy comparison records as read-only in memory; strip
                // imported session/MCP/workspace fields (PB-A5).
                sanitizeImportedChat(chat);
                state.chats.unshift(chat);
                if (typeof Agent !== 'undefined' && typeof Agent.expandChatGroup === 'function') {
                    try { Agent.expandChatGroup(chat); } catch (_) {}
                }
            });
            saveChats();
            renderChatList();
            if (state.chats.length > 0) switchChat(state.chats[0].id);
            alert("导入成功！");
        } catch (error) {
            alert("文件格式不正确，导入失败。");
            console.error(error);
        }
        // Reset file input
        e.target.value = '';
    };
    reader.readAsText(file);
}

function exportSingleChat(chatId) {
    if (!chatId) return;
    const chat = state.chats.find(c => c.id === chatId);
    if (!chat || chat.messages.length === 0) {
        alert("当前对话为空，无法导出。");
        return;
    }
    window.api.saveJsonFile({
        data: prepareChatsForExport([chat]),
        defaultName: `chat_${chat.title}_${new Date().toISOString().slice(0, 10)}.json`,
        title: '导出单个对话'
    }).then(result => {
        if (result.canceled) return;
        if (result.ok) {
            if (typeof showNotification === 'function') showNotification("导出成功", "success");
        } else {
            alert("导出失败: " + (result.error || '未知错误'));
        }
    });
}

function showDeleteConfirm(chatItemEl, chatId) {
    // Remove any existing overlays first
    document.querySelectorAll('.delete-confirm-overlay').forEach(el => el.remove());

    const overlay = document.createElement('div');
    overlay.className = 'delete-confirm-overlay';
    overlay.innerHTML = `
        <button class="btn btn-danger btn-sm confirm-btn">确认删除</button>
        <button class="btn btn-ghost btn-sm cancel-btn">取消</button>
    `;

    overlay.querySelector('.confirm-btn').onclick = (e) => {
        e.stopPropagation();
        executeDeleteChat(chatId);
    };

    overlay.querySelector('.cancel-btn').onclick = (e) => {
        e.stopPropagation();
        overlay.remove();
    };

    chatItemEl.appendChild(overlay);

    // Click outside to cancel
    const onOutsideClick = (e) => {
        if (!overlay.contains(e.target)) {
            overlay.remove();
            document.removeEventListener('mousedown', onOutsideClick);
        }
    };
    setTimeout(() => document.addEventListener('mousedown', onOutsideClick), 0);
}

function executeDeleteChat(chatId) {
    if (isChatBusy()) return;
    state.chats = state.chats.filter(c => c.id !== chatId);
    saveChats();
    renderChatList();

    if (state.currentChatId === chatId) {
        if (state.chats.length > 0) {
            switchChat(state.chats[0].id);
        } else {
            createNewChat();
        }
    }
}
