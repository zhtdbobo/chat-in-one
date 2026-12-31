// export.js - Import/Export functions

// -----------------------------------------
// Export Mode Logics
// -----------------------------------------
function enterExportMode() {
    state.isExportMode = true;
    state._collapsedBeforeExport = new Set(state.collapsedWorkspaces || []);
    state.collapsedWorkspaces = new Set();
    if (typeof closeSettings === 'function') closeSettings();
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
    // Imported chats appear in the active list rather than staying hidden as archived.
    delete chat.archivedAt;
    delete chat.archived;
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

async function exportChatRunTrajectory(chatId) {
    if (!chatId || !window.api || typeof window.api.getChatRunTrajectory !== 'function') {
        return { ok: false, error: '当前版本不支持导出运行轨迹' };
    }
    try {
        const res = await window.api.getChatRunTrajectory({ chatId });
        if (!res || res.ok !== true || !res.trajectory) {
            const msg = (res && res.error) || '读取运行轨迹失败';
            if (typeof showNotification === 'function') showNotification(msg, 'error', 5000);
            return { ok: false, error: msg };
        }
        const title = String(res.trajectory.chat.title || chatId).replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 50);
        const dateStr = new Date().toISOString().slice(0, 10);
        const result = await window.api.saveJsonFile({
            data: res.trajectory,
            defaultName: `${title}_运行轨迹_${dateStr}.json`,
            title: '导出运行轨迹日志'
        });
        if (result && result.canceled) return { ok: false, canceled: true };
        if (result && result.ok) {
            if (typeof showNotification === 'function') {
                showNotification(`运行轨迹日志已导出（${res.trajectory.summary.runCount} 次运行记录）`, 'success', 3500);
            }
            return { ok: true, filePath: result.filePath };
        }
        const errMsg = (result && result.error) || '导出失败';
        if (typeof showNotification === 'function') showNotification(errMsg, 'error', 5000);
        return { ok: false, error: errMsg };
    } catch (error) {
        const msg = error && error.message ? error.message : String(error);
        if (typeof showNotification === 'function') showNotification(msg, 'error', 5000);
        return { ok: false, error: msg };
    }
}

function showDeleteConfirm(chatItemEl, chatId) {
    if (typeof promptDeleteChat === 'function') return promptDeleteChat(chatId);
    executeDeleteChat(chatId);
}

function executeDeleteChat(chatId) {
    const target = (state.chats || []).find(c => c && c.id === chatId);
    if (!target) return { ok: false, code: 'not_found' };
    // Stop any in-flight requests belonging to THIS chat (never silently drop
    // deletion just because another chat in the background is running).
    const activeForChat = Object.values(state.activeRequests || {}).filter(r => r && r.chatId === chatId);
    const requestIds = activeForChat.map(r => r.requestId);
    if (requestIds.length) {
        try { if (typeof Agent !== 'undefined' && typeof Agent.closeApprovalsForRequests === 'function') Agent.closeApprovalsForRequests(requestIds); } catch (_) {}
        try { if (window.api && typeof window.api.stopStream === 'function') Promise.resolve(window.api.stopStream(requestIds)).catch(() => {}); } catch (_) {}
        for (const r of activeForChat) {
            if (r._stopFallbackTimer) clearTimeout(r._stopFallbackTimer);
            if (state.activeRequests) delete state.activeRequests[r.requestId];
        }
    }
    state.chats = state.chats.filter(c => c.id !== chatId);
    saveChats();
    renderChatList();
    if (typeof renderArchivedSettingsList === 'function') { try { renderArchivedSettingsList(); } catch (_) {} }

    if (state.currentChatId === chatId) {
        const isArch = c => typeof isChatArchived === 'function' && isChatArchived(c);
        const next = state.chats.find(c => c && c.workspaceId === target.workspaceId && !isArch(c))
            || state.chats.find(c => c && !isArch(c));
        if (next) {
            switchChat(next.id);
        } else if (typeof createNewChat === 'function') {
            createNewChat(target.workspaceId || undefined);
        } else {
            state.currentChatId = null;
        }
    }
    if (typeof updateRequestControls === 'function') { try { updateRequestControls(); } catch (_) {} }
    return { ok: true };
}
