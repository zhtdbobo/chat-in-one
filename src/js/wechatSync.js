// Keeps the desktop renderer's in-memory chat list in sync when messages are
// appended by the WeChat bot in the main process, preventing desktop save-chats
// from overwriting phone-side messages.

(function initWechatChatSync() {
    let reloadTimer = null;

    function isChatLocallyActive(chatId) {
        const active = state.activeRequests || {};
        for (const k of Object.keys(active)) {
            const item = active[k];
            if (item && (item.chatId === chatId || (item.request && item.request.chatId === chatId))) return true;
        }
        return false;
    }

    async function reloadFromMain() {
        if (typeof state === 'undefined' || !window.api || typeof window.api.getChats !== 'function') return;
        let fresh;
        try { fresh = await window.api.getChats(); } catch (_) { return; }
        if (!Array.isArray(fresh)) return;

        const localById = new Map((state.chats || []).map(c => [c && c.id, c]));
        const freshIds = new Set();
        const merged = [];
        for (const fc of fresh) {
            if (!fc || !fc.id) continue;
            freshIds.add(fc.id);
            const lc = localById.get(fc.id);
            // Preserve local streaming chat object so in-flight desktop render isn't interrupted
            if (lc && isChatLocallyActive(fc.id)) merged.push(lc);
            else merged.push(fc);
        }
        // Keep any local-only chats that haven't persisted yet
        for (const [id, lc] of localById) if (id && !freshIds.has(id)) merged.push(lc);

        state.chats = merged;
        try {
            if (typeof window.api.getSettings === 'function') {
                const freshSettings = await window.api.getSettings();
                if (freshSettings && freshSettings.agent) {
                    state.settings = { ...state.settings, agent: { ...state.settings?.agent, subagents: freshSettings.agent.subagents } };
                }
            }
        } catch (_) {}
        try { if (typeof renderChatList === 'function') renderChatList(); } catch (_) {}
        try {
            const current = state.chats.find(c => c && c.id === state.currentChatId);
            if (current && !isChatLocallyActive(current.id) && typeof renderMessages === 'function') {
                renderMessages(current.messages || []);
            }
        } catch (_) {}
        try { if (typeof syncSubagentQuickToggle === 'function') syncSubagentQuickToggle(); } catch (_) {}
    }

    function bind() {
        if (!window.api || typeof window.api.onWechatChatsUpdated !== 'function') return;
        window.api.onWechatChatsUpdated(() => {
            if (reloadTimer) clearTimeout(reloadTimer);
            reloadTimer = setTimeout(() => { reloadTimer = null; void reloadFromMain(); }, 220);
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
    else bind();
})();
