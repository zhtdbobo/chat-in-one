// Sidebar search across ALL conversations (active + archived): title & message
// content, archived results clearly marked with 「已归档」 badge.
(function (root) {
    'use strict';

    const searchState = { open: false, query: '' };
    const MAX_RENDER = 100;

    function messageTextOf(m) {
        if (!m || m.content == null) return '';
        const c = m.content;
        if (typeof c === 'string') return c;
        if (Array.isArray(c)) return c.map(p => p && typeof p.text === 'string' ? p.text : '').join(' ');
        if (typeof c === 'object' && typeof c.content === 'string') return c.content;
        return '';
    }

    function isArchived(chat) {
        return typeof isChatArchived === 'function' ? isChatArchived(chat) : !!(chat && chat.archivedAt);
    }

    // Pure search returning { id, title, archived, score, snippet, messageCount }[]
    function searchConversations(chats, rawQuery, options = {}) {
        const q = String(rawQuery || '').trim().toLowerCase();
        if (!q) return [];
        const terms = q.split(/\s+/).filter(Boolean);
        if (!terms.length) return [];
        const max = Number.isInteger(options.maxResults) && options.maxResults > 0 ? options.maxResults : MAX_RENDER;
        const results = [];

        for (const chat of (Array.isArray(chats) ? chats : [])) {
            if (!chat || !chat.id) continue;
            const title = String(chat.title || '未命名对话');
            const titleLower = title.toLowerCase();
            const msgList = Array.isArray(chat.messages) ? chat.messages : [];
            const texts = msgList.map(messageTextOf).filter(Boolean);
            const fullBody = texts.join('\n').toLowerCase();

            let score = 0;
            let matchedAll = true;
            for (const term of terms) {
                const tHit = titleLower.includes(term);
                const bHit = fullBody.includes(term);
                if (!tHit && !bHit) { matchedAll = false; break; }
                score += (tHit ? 5 : 0) + (bHit ? 1 : 0);
            }
            if (!matchedAll) continue;

            // Build a snippet around first term occurrence in a message
            let snippet = '';
            const firstTerm = terms[0];
            for (const rawText of texts) {
                const lower = rawText.toLowerCase();
                const idx = lower.indexOf(firstTerm);
                if (idx >= 0) {
                    const start = Math.max(0, idx - 24);
                    const end = Math.min(rawText.length, idx + firstTerm.length + 48);
                    snippet = (start > 0 ? '…' : '') + rawText.slice(start, end).replace(/\s+/g, ' ').trim() + (end < rawText.length ? '…' : '');
                    break;
                }
            }
            if (!snippet && texts.length) {
                const first = texts[0].replace(/\s+/g, ' ').trim();
                snippet = first.slice(0, 60) + (first.length > 60 ? '…' : '');
            }

            results.push({
                chat,
                id: chat.id,
                title,
                archived: isArchived(chat),
                pinned: typeof isChatPinned === 'function' ? isChatPinned(chat) : false,
                messageCount: msgList.length,
                score,
                snippet
            });
        }

        results.sort((a, b) => (b.score - a.score) || (Number(a.archived) - Number(b.archived)));
        return results.slice(0, max).map(r => ({ ...r, chat: r.chat }));
    }

    function isSidebarSearchActive() {
        return !!(searchState.open && searchState.query.trim());
    }

    function workspaceNameOf(chat) {
        if (!chat || !chat.workspaceId) return '未选择工作区';
        const ws = Array.isArray(state.agentWorkspaces) ? state.agentWorkspaces.find(w => w && w.id === chat.workspaceId) : null;
        return ws ? (ws.name || ws.id) : '未选择工作区';
    }

    function renderSidebarSearchResults(container) {
        if (!container || typeof document === 'undefined') return;
        const results = searchConversations(state.chats, searchState.query, { maxResults: MAX_RENDER });
        const allCount = searchConversations(state.chats, searchState.query, { maxResults: 100000 }).length;
        container.innerHTML = '';

        const head = document.createElement('div');
        head.className = 'sidebar-search-summary';
        head.textContent = allCount
            ? ('搜索结果 ' + (allCount > results.length ? (results.length + '/' + allCount) : String(allCount)) + ' 条（含已归档）')
            : '未找到匹配的对话（含已归档）';
        container.appendChild(head);

        for (const r of results) {
            const row = document.createElement('div');
            row.className = 'chat-item search-result-item' + (r.id === state.currentChatId ? ' active' : '');
            row.dataset.chatId = r.id;
            row.dataset.archived = r.archived ? 'true' : 'false';

            const icon = document.createElement('i');
            icon.className = 'ph ' + (r.archived ? 'ph-archive' : 'ph-chat-circle') + ' search-result-icon';

            const main = document.createElement('div');
            main.className = 'search-result-main';

            const titleRow = document.createElement('div');
            titleRow.className = 'search-result-title-row';
            const titleSpan = document.createElement('span');
            titleSpan.className = 'chat-item-title';
            titleSpan.textContent = r.title;
            titleRow.appendChild(titleSpan);

            if (r.archived) {
                const badge = document.createElement('span');
                badge.className = 'search-archived-badge';
                badge.textContent = '已归档';
                titleRow.appendChild(badge);
            }
            if (r.pinned) {
                const pin = document.createElement('i');
                pin.className = 'ph ph-push-pin chat-pin-badge';
                titleRow.appendChild(pin);
            }

            const sub = document.createElement('div');
            sub.className = 'search-result-sub';
            sub.textContent = workspaceNameOf(r.chat) + (r.snippet ? ' · ' + r.snippet : '');
            main.append(titleRow, sub);
            row.append(icon, main);

            if (r.archived) {
                const restoreBtn = document.createElement('button');
                restoreBtn.type = 'button';
                restoreBtn.className = 'search-restore-btn';
                restoreBtn.title = '取消归档并恢复到原工作区';
                restoreBtn.textContent = '恢复';
                restoreBtn.addEventListener('click', e => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typeof toggleChatArchive === 'function') toggleChatArchive(r.id, false);
                    // renderChatList is called inside toggleChatArchive and refreshes results
                    renderChatList();
                });
                row.appendChild(restoreBtn);
            }

            row.title = (r.archived ? '已归档对话 · ' : '') + r.title + '\n' + (r.snippet || '');
            row.addEventListener('click', (e) => {
                if (e.target && typeof e.target.closest === 'function' && e.target.closest('.search-restore-btn')) return;
                if (r.archived && typeof showNotification === 'function') {
                    showNotification('已打开已归档对话（标题带「已归档」标志；点「恢复」或发送消息可移回列表）', 'info', 3000);
                }
                if (typeof switchChat === 'function') switchChat(r.id);
                renderChatList();
            });
            container.appendChild(row);
        }
    }

    function syncSearchUi() {
        const bar = document.getElementById('sidebar-search-bar');
        const btn = document.getElementById('sidebar-search-btn');
        if (bar) bar.hidden = !searchState.open;
        if (btn) {
            btn.classList.toggle('active', searchState.open);
            btn.setAttribute('aria-expanded', searchState.open ? 'true' : 'false');
        }
    }

    function openSidebarSearch() {
        searchState.open = true;
        syncSearchUi();
        const input = document.getElementById('sidebar-search-input');
        if (input) {
            input.value = searchState.query;
            if (typeof input.focus === 'function') input.focus();
        }
        if (isSidebarSearchActive() && typeof renderChatList === 'function') renderChatList();
    }

    function closeSidebarSearch() {
        searchState.open = false;
        searchState.query = '';
        const input = document.getElementById('sidebar-search-input');
        if (input) input.value = '';
        syncSearchUi();
        if (typeof renderChatList === 'function') renderChatList();
    }

    function toggleSidebarSearch() {
        if (searchState.open) closeSidebarSearch();
        else openSidebarSearch();
    }

    function bindSidebarSearchUi() {
        const btn = document.getElementById('sidebar-search-btn');
        if (btn && !btn.dataset.searchBound) {
            btn.dataset.searchBound = '1';
            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                toggleSidebarSearch();
            });
        }
        const input = document.getElementById('sidebar-search-input');
        if (input && !input.dataset.searchBound) {
            input.dataset.searchBound = '1';
            input.addEventListener('input', () => {
                searchState.query = input.value || '';
                if (typeof renderChatList === 'function') renderChatList();
            });
            input.addEventListener('keydown', e => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    closeSidebarSearch();
                }
            });
        }
        const clearBtn = document.getElementById('sidebar-search-clear');
        if (clearBtn && !clearBtn.dataset.searchBound) {
            clearBtn.dataset.searchBound = '1';
            clearBtn.addEventListener('click', e => {
                e.preventDefault();
                closeSidebarSearch();
            });
        }
    }

    const api = { searchConversations, isSidebarSearchActive, renderSidebarSearchResults, openSidebarSearch, closeSidebarSearch, toggleSidebarSearch, bindSidebarSearchUi, _state: searchState };
    if (typeof root !== 'undefined') {
        root.searchConversations = searchConversations;
        root.isSidebarSearchActive = isSidebarSearchActive;
        root.renderSidebarSearchResults = renderSidebarSearchResults;
        root.openSidebarSearch = openSidebarSearch;
        root.closeSidebarSearch = closeSidebarSearch;
        root.toggleSidebarSearch = toggleSidebarSearch;
        root.bindSidebarSearchUi = bindSidebarSearchUi;
        root.__sidebarSearchState = searchState;
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindSidebarSearchUi);
        else setTimeout(bindSidebarSearchUi, 0);
    }
})(typeof window !== 'undefined' ? window : globalThis);
