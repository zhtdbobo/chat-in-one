// Settings -> 已归档对话 management view: list archived chats with search,
// 查看 (open read view), 恢复 (restore to original workspace), 删除 (confirm modal).
(function (root) {
    'use strict';

    function archivedChats() {
        if (typeof state === 'undefined' || !Array.isArray(state.chats)) return [];
        return state.chats
            .filter(c => c && typeof isChatArchived === 'function' && isChatArchived(c))
            .sort((a, b) => (Number(b.archivedAt) || 0) - (Number(a.archivedAt) || 0));
    }

    function workspaceLabel(chat) {
        if (!chat || !chat.workspaceId) return '未绑定工作区';
        const ws = Array.isArray(state.agentWorkspaces)
            ? state.agentWorkspaces.find(w => w && w.id === chat.workspaceId) : null;
        return ws ? (ws.name || ws.path || ws.id) : '原工作区（' + chat.workspaceId + '）';
    }

    function formatTime(ts) {
        const n = Number(ts);
        if (!Number.isFinite(n) || n <= 0) return '—';
        try { return new Date(n).toLocaleString('zh-CN', { hour12: false }); } catch (_) { return String(ts); }
    }

    function makeBtn(label, icon, cls, onClick) {
        const b = document.createElement('button');
        b.type = 'button'; // inside settings-form: never submit the settings form
        b.className = cls;
        const ic = document.createElement('i');
        ic.className = 'ph ' + icon;
        const sp = document.createElement('span');
        sp.textContent = label;
        b.append(ic, sp);
        b.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            onClick(b);
        });
        return b;
    }

    function renderArchivedSettingsList() {
        const list = document.getElementById('archived-settings-list');
        if (!list) return;
        const all = archivedChats();
        const filterEl = document.getElementById('archived-chats-filter');
        const q = filterEl && typeof filterEl.value === 'string' ? filterEl.value.trim().toLowerCase() : '';
        const shown = q ? all.filter(c => String(c.title || '').toLowerCase().includes(q)) : all;

        const countEl = document.getElementById('archived-chats-count');
        if (countEl) countEl.textContent = q ? ('匹配 ' + shown.length + ' / 共 ' + all.length + ' 条') : ('共 ' + all.length + ' 条');

        list.innerHTML = '';
        if (!shown.length) {
            const empty = document.createElement('div');
            empty.className = 'archived-settings-empty';
            empty.textContent = all.length
                ? '没有匹配标题的已归档对话。'
                : '暂无已归档对话。在左侧对话条目的「…」菜单里选择「归档对话」即可归档。';
            list.appendChild(empty);
            return;
        }

        for (const chat of shown) {
            const row = document.createElement('div');
            row.className = 'archived-settings-item';
            row.dataset.chatId = chat.id;

            const info = document.createElement('div');
            info.className = 'archived-settings-info';
            const title = document.createElement('div');
            title.className = 'archived-settings-title';
            title.textContent = chat.title || '未命名对话';
            const meta = document.createElement('div');
            meta.className = 'archived-settings-meta';
            const msgCount = Array.isArray(chat.messages) ? chat.messages.length : 0;
            meta.textContent = '原工作区：' + workspaceLabel(chat) + ' · ' + msgCount + ' 条消息 · 归档于 ' + formatTime(chat.archivedAt);
            info.append(title, meta);

            const actions = document.createElement('div');
            actions.className = 'archived-settings-actions';
            actions.append(
                makeBtn('查看', 'ph-eye', 'btn btn-ghost btn-sm archived-view-btn', () => {
                    if (typeof closeSettings === 'function') closeSettings();
                    if (typeof switchChat === 'function') switchChat(chat.id);
                    if (typeof showNotification === 'function') {
                        showNotification('正在查看已归档对话；如需恢复请点击菜单「恢复对话」，或直接发送一条消息自动恢复', 'info', 3600);
                    }
                }),
                makeBtn('恢复', 'ph-arrow-counter-clockwise', 'btn btn-primary btn-sm archived-restore-btn', () => {
                    if (typeof toggleChatArchive === 'function') toggleChatArchive(chat.id, false);
                    renderArchivedSettingsList();
                }),
                makeBtn('删除', 'ph-trash', 'btn btn-ghost btn-sm archived-delete-btn', () => {
                    if (typeof promptDeleteChat === 'function') promptDeleteChat(chat.id);
                })
            );
            const delBtn = actions.querySelector('.archived-delete-btn');
            if (delBtn) delBtn.classList.add('archived-danger-btn');

            row.append(info, actions);
            list.appendChild(row);
        }
    }

    function isTabActive() {
        const pane = document.getElementById('tab-archived');
        return !!(pane && pane.classList.contains('active'));
    }

    function bindArchivedSettings() {
        const tab = document.querySelector('.settings-tab[data-tab="tab-archived"]');
        if (tab && !tab.dataset.archBound) {
            tab.dataset.archBound = '1';
            tab.addEventListener('click', () => renderArchivedSettingsList());
        }
        const filter = document.getElementById('archived-chats-filter');
        if (filter && !filter.dataset.archBound) {
            filter.dataset.archBound = '1';
            filter.addEventListener('input', () => renderArchivedSettingsList());
        }
        const modal = document.getElementById('settings-modal');
        if (modal && typeof MutationObserver !== 'undefined' && !modal.dataset.archObserved) {
            modal.dataset.archObserved = '1';
            try {
                new MutationObserver(() => { if (isTabActive()) renderArchivedSettingsList(); })
                    .observe(modal, { attributes: true, attributeFilter: ['style', 'class'] });
            } catch (_) {}
        }
        renderArchivedSettingsList();
    }

    root.renderArchivedSettingsList = renderArchivedSettingsList;
    if (typeof module !== 'undefined' && module.exports) module.exports = { renderArchivedSettingsList };
    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindArchivedSettings);
        else setTimeout(bindArchivedSettings, 0);
    }
})(typeof window !== 'undefined' ? window : globalThis);
