(function () {
    'use strict';
    let decided = false;
    const api = window.permissionConfirmApi;

    function make(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function submit(response) {
        if (decided) return;
        decided = true;
        const confirmBtn = document.getElementById('confirm-btn');
        const cancelBtn = document.getElementById('cancel-btn');
        if (confirmBtn) confirmBtn.disabled = true;
        if (cancelBtn) cancelBtn.disabled = true;
        api.decide(response);
    }

    api.onInit(function (payload) {
        if (payload.isDark) document.body.classList.add('dark-theme');
        document.title = payload.title || '确认权限';
        document.getElementById('title').textContent = payload.message || payload.title || '确认权限';
        document.getElementById('subtitle').textContent = payload.subtitle != null
            ? String(payload.subtitle)
            : (payload.isDanger
                ? '高权限操作 · 需确认后生效（仅本会话有效）'
                : '会话权限调整 · 确认后仅对当前对话与工作区生效');
        if (payload.badgeText) {
            const badge = document.querySelector('.badge');
            if (badge) { badge.textContent = String(payload.badgeText); badge.classList.add('mcp'); }
        }
        const factsTitleEl = document.querySelector('.facts-title');
        if (factsTitleEl && payload.factsTitle) factsTitleEl.textContent = String(payload.factsTitle);

        const meta = document.getElementById('meta');
        const facts = document.getElementById('facts');
        const lines = String(payload.detail || '').split(/\r?\n/);
        const factLines = [];
        let blankSeen = false;
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) { if (meta.children.length) blankSeen = true; continue; }
            const metaMatch = /^([^:：\n]{1,12})[:：]\s*(.*)$/.exec(trimmed);
            if (metaMatch && !blankSeen) {
                const row = make('div', 'meta-row');
                const monoLabels = ['工作区', 'URL', '命令', '参数', '请求头引用', '环境变量引用', 'serverName'];
                row.append(make('span', 'meta-label', metaMatch[1]), make('span', 'meta-value' + (monoLabels.includes(metaMatch[1]) ? ' path' : ''), metaMatch[2]));
                meta.appendChild(row);
            } else {
                factLines.push(trimmed);
            }
        }
        if (!meta.children.length) meta.style.display = 'none';
        for (const fact of factLines) facts.appendChild(make('li', '', fact));

        const confirmBtn = document.getElementById('confirm-btn');
        confirmBtn.textContent = payload.confirmLabel || '确认开启';
        if (payload.isDanger) confirmBtn.classList.add('danger');
        document.getElementById('cancel-btn').textContent = payload.cancelLabel || '取消';

        // 安全默认：焦点默认落在取消按钮上，回车默认取消，需明确点击确认按钮才开启。
        document.getElementById('cancel-btn').focus();
    });

    document.getElementById('confirm-btn').addEventListener('click', () => submit(0));
    document.getElementById('cancel-btn').addEventListener('click', () => submit(1));
    document.getElementById('close-btn').addEventListener('click', () => submit(1));
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') { e.preventDefault(); submit(1); }
        else if (e.key === 'Enter' && document.activeElement && document.activeElement.tagName !== 'BUTTON') { e.preventDefault(); submit(1); }
    });
})();
