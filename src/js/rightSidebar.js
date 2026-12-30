// Right sidebar workspace panel:
// - 工作区文件夹 + 本次会话改动文件
// - Git 分支/状态/文件 diff（通过主进程只读 IPC）
// - TODO（默认 JSON 视图，可切列表/复制 JSON）
// - 前台（当前对话）与后台（其他会话运行中）任务
// - 子智能体开关与子任务列表
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api.pure;
    if (root && typeof document !== 'undefined') {
        root.RightSidebarPanel = api.panel;
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => api.panel.init());
        else setTimeout(() => api.panel.init(), 0);
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const FILE_TOOLS = { write_file: '写入', edit_file: '编辑' };
    const TODO_STATUSES = ['pending', 'in_progress', 'completed'];
    const ACTIVE_SUB_STATUSES = new Set(['pending', 'running', 'awaiting_approval']);
    const SHEETS = [
        { id: 'workspace', label: '工作区', icon: 'ph-folder', sectionId: 'rs-workspace-section' },
        { id: 'git', label: 'Git', icon: 'ph-git-branch', sectionId: 'rs-git-section' },
        { id: 'todo', label: 'TODO', icon: 'ph-list-checks', sectionId: 'rs-todo-section' },
        { id: 'subagents', label: '子智能体', icon: 'ph-git-fork', sectionId: 'rs-subagents-section' },
        { id: 'tasks', label: '任务', icon: 'ph-stack', sectionId: 'rs-tasks-section' }
    ];
    const DEFAULT_OPEN_SHEETS = ['workspace', 'git'];

    function sanitizeOpenSheets(ids) {
        const valid = new Set(SHEETS.map(s => s.id));
        const out = [];
        for (const id of (Array.isArray(ids) ? ids : [])) {
            if (valid.has(id) && !out.includes(id)) out.push(id);
        }
        return out.length ? out : DEFAULT_OPEN_SHEETS.slice();
    }

    function resolveActiveSheet(active, openIds) {
        const open = sanitizeOpenSheets(openIds);
        return open.includes(active) ? active : open[0];
    }

    function isWriteCallOk(call) {
        if (!call || typeof call !== 'object') return false;
        const tool = String(call.tool || call.name || '');
        if (!FILE_TOOLS[tool]) return false;
        const status = String(call.status || '');
        return status === 'ok' || status === 'completed' || status === 'auto';
    }

    function callFilePath(call) {
        const args = call.argsSummary && typeof call.argsSummary === 'object' ? call.argsSummary
            : (call.args && typeof call.args === 'object' ? call.args : {});
        const p = args.path || call.target || '';
        return typeof p === 'string' && p.trim() ? p.trim().slice(0, 400) : '';
    }

    function normalizeTodo(todos) {
        const items = todos && Array.isArray(todos.items) ? todos.items : [];
        const cleanItems = items.filter(it => it && typeof it === 'object'
            && (typeof it.text === 'string' || typeof it.content === 'string')).slice(0, 20).map(it => ({
                content: String(it.text != null ? it.text : it.content).slice(0, 200),
                status: TODO_STATUSES.includes(it.status) ? it.status : 'pending'
            }));
        const out = { items: cleanItems };
        if (todos && typeof todos.explanation === 'string' && todos.explanation.trim()) {
            out.explanation = String(todos.explanation).slice(0, 500);
        }
        return out;
    }

    function collectTodoObject(chat, activeRequests) {
        if (!chat) return { items: [] };
        for (const req of Object.values(activeRequests || {})) {
            if (req && req.chatId === chat.id && req.agentState && req.agentState.todos && req.agentState.todos.items && req.agentState.todos.items.length) {
                return normalizeTodo(req.agentState.todos);
            }
        }
        const msgs = Array.isArray(chat.messages) ? chat.messages : [];
        for (let i = msgs.length - 1; i >= 0; i--) {
            const t = msgs[i] && msgs[i].agent && msgs[i].agent.todos;
            if (t && Array.isArray(t.items) && t.items.length) return normalizeTodo(t);
        }
        return { items: [] };
    }

    function collectSessionChangedFiles(chat, activeRequests) {
        if (!chat) return [];
        const map = new Map();
        const visitCall = (call, orderKey) => {
            if (!isWriteCallOk(call)) return;
            const p = callFilePath(call);
            if (!p) return;
            map.set(p, { path: p, action: FILE_TOOLS[call.tool || call.name] || '修改', order: orderKey || 0 });
        };
        (chat.messages || []).forEach((m, mi) => {
            const steps = m && m.agent && Array.isArray(m.agent.steps) ? m.agent.steps : [];
            steps.forEach((step, si) => (step.toolCalls || []).forEach((c, ci) => visitCall(c, mi * 10000 + si * 100 + ci)));
        });
        for (const req of Object.values(activeRequests || {})) {
            if (!req || req.chatId !== chat.id || !req.agentState) continue;
            const ag = req.agentState;
            const order = Array.isArray(ag.toolOrder) ? ag.toolOrder : [];
            order.forEach((id, i) => visitCall(ag.toolCalls && ag.toolCalls[id], 1e8 + i));
        }
        return Array.from(map.values()).sort((a, b) => b.order - a.order).slice(0, 50);
    }

    function collectSubagentSummaries(chat, activeRequests) {
        if (!chat) return [];
        const map = new Map();
        (chat.messages || []).forEach(m => {
            const subs = m && m.agent && Array.isArray(m.agent.subagents) ? m.agent.subagents : [];
            subs.forEach(s => {
                if (s && (s.subagentId || s.runId)) map.set(s.subagentId || s.runId, { ...s });
            });
        });
        for (const req of Object.values(activeRequests || {})) {
            if (!req || req.chatId !== chat.id || !req.agentState || !Array.isArray(req.agentState.subagents)) continue;
            for (const s of req.agentState.subagents) {
                if (!s || !(s.subagentId || s.runId)) continue;
                map.set(s.subagentId || s.runId, { ...(map.get(s.subagentId || s.runId) || {}), ...s });
            }
        }
        return Array.from(map.values()).slice(-20).reverse();
    }

    function subStatusText(status) {
        const map = {
            pending: '等待中', running: '运行中', awaiting_approval: '待审批',
            completed: '已完成', failed: '失败', cancelled: '已取消',
            interrupted: '已中断', error: '错误', budget_exceeded: '超预算', max_steps: '达步数上限'
        };
        return map[status] || String(status || '未知');
    }

    const pure = {
        normalizeTodo, collectTodoObject, collectSessionChangedFiles,
        collectSubagentSummaries, subStatusText, sanitizeOpenSheets, resolveActiveSheet
    };

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    const panel = {
        open: true,
        todoView: 'json',
        openSheets: DEFAULT_OPEN_SHEETS.slice(),
        activeSheet: 'workspace',
        _sheetMenuOpen: false,
        _inited: false,
        _gitLoading: false,
        _lastGitAt: 0,
        _lastGitWorkspace: '',
        _timer: null,
        _refreshScheduled: false,

        currentChat() {
            if (typeof state === 'undefined' || !Array.isArray(state.chats)) return null;
            return state.chats.find(c => c.id === state.currentChatId) || null;
        },

        currentWorkspace(chat = this.currentChat()) {
            const id = chat && chat.workspaceId ? chat.workspaceId : 'ws-default';
            if (typeof state !== 'undefined' && Array.isArray(state.agentWorkspaces)) {
                return state.agentWorkspaces.find(w => w.id === id) || state.agentWorkspaces.find(w => w.id === 'ws-default') || null;
            }
            return null;
        },

        init() {
            if (this._inited) return;
            this._inited = true;
            try {
                const savedOpen = localStorage.getItem('lightpilot.rightSidebarOpen');
                this.open = savedOpen === 'true'; // 默认折叠；仅用户显式展开过才自动恢复展开
                const savedView = localStorage.getItem('lightpilot.todoView');
                this.todoView = savedView === 'list' ? 'list' : 'json';
            } catch (_) {}
            try {
                const savedSheets = JSON.parse(localStorage.getItem('lightpilot.rightSheets') || 'null');
                if (savedSheets && typeof savedSheets === 'object') {
                    this.openSheets = sanitizeOpenSheets(savedSheets.open);
                    this.activeSheet = resolveActiveSheet(savedSheets.active, this.openSheets);
                }
            } catch (_) {}
            const on = (id, evt, fn) => { const node = document.getElementById(id); if (node) node.addEventListener(evt, fn); };
            on('rs-sheet-add-btn', 'click', e => {
                if (e && e.stopPropagation) e.stopPropagation();
                this._sheetMenuOpen = !this._sheetMenuOpen;
                this.renderSheets();
            });
            document.addEventListener('click', e => {
                if (!this._sheetMenuOpen) return;
                const bar = document.querySelector('.rs-sheet-bar');
                const menu = document.getElementById('rs-sheet-add-menu');
                if ((bar && bar.contains(e.target)) || (menu && menu.contains(e.target))) return;
                this._sheetMenuOpen = false;
                this.renderSheets();
            });
            on('right-sidebar-close', 'click', () => this.setOpen(false));
            on('rs-ws-switch', 'click', () => document.getElementById('agent-workspace-chip')?.click());
            on('rs-ws-open', 'click', async () => {
                const chat = this.currentChat();
                const wsId = (chat && chat.workspaceId) || 'ws-default';
                if (window.api && typeof window.api.openAgentWorkspace === 'function') {
                    const res = await window.api.openAgentWorkspace({ id: wsId });
                    if (res && res.ok === false && typeof showNotification === 'function') showNotification(res.error || '打开文件夹失败', 'error');
                }
            });
            on('rs-git-refresh', 'click', () => this.refreshGit(true));
            on('rs-git-diff-close', 'click', () => {
                const wrap = document.getElementById('rs-git-diff-wrap');
                if (wrap) wrap.hidden = true;
            });
            on('rs-todo-view-toggle', 'click', () => {
                this.todoView = this.todoView === 'json' ? 'list' : 'json';
                try { localStorage.setItem('lightpilot.todoView', this.todoView); } catch (_) {}
                this.renderTodo();
            });
            on('rs-todo-copy', 'click', () => {
                const text = document.getElementById('rs-todo-json')?.textContent || '{}';
                if (typeof copyText === 'function') copyText(text, document.getElementById('rs-todo-copy'));
                else if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
                if (typeof showNotification === 'function') showNotification('已复制 TODO JSON', 'success', 1500);
            });
            this.applyVisibility();
            this.renderSheets();
            this.timer = setInterval(() => {
                if (this.open) {
                    this.refreshLocal();
                    void this.refreshRuns();
                    if (Date.now() - this._lastGitAt > 15000) void this.refreshGit();
                }
            }, 5000);
        },

        toggle() { this.setOpen(!this.open); },

        setOpen(open) {
            this.open = !!open;
            try { localStorage.setItem('lightpilot.rightSidebarOpen', this.open ? 'true' : 'false'); } catch (_) {}
            this.applyVisibility();
        },

        applyVisibility() {
            const aside = document.getElementById('right-sidebar');
            if (aside) aside.hidden = !this.open;
            const btn = document.getElementById('right-sidebar-toggle');
            if (btn) btn.setAttribute('aria-pressed', this.open ? 'true' : 'false');
            if (typeof window !== 'undefined' && window.DshWidgets && typeof window.DshWidgets.renderEnvCard === 'function') {
                try { window.DshWidgets.renderEnvCard(); } catch (_) {}
            }
            if (this.open) this.refresh();
        },

        saveSheets() {
            try {
                localStorage.setItem('lightpilot.rightSheets', JSON.stringify({ open: this.openSheets, active: this.activeSheet }));
            } catch (_) {}
        },

        selectSheet(id) {
            this.activeSheet = resolveActiveSheet(id, this.openSheets);
            if (!this.openSheets.includes(this.activeSheet)) {
                this.openSheets = sanitizeOpenSheets([...this.openSheets, this.activeSheet]);
            }
            this.saveSheets();
            this.renderSheets();
            if (this.activeSheet === 'git') void this.refreshGit(true);
        },

        addOrActivateSheet(id) {
            if (!SHEETS.some(s => s.id === id)) return;
            this.openSheets = sanitizeOpenSheets([...this.openSheets, id]);
            this.activeSheet = id;
            this._sheetMenuOpen = false;
            this.saveSheets();
            this.renderSheets();
            if (id === 'git') void this.refreshGit(true);
        },

        closeSheet(id) {
            if (this.openSheets.length <= 1) return;
            this.openSheets = this.openSheets.filter(s => s !== id);
            this.activeSheet = resolveActiveSheet(this.activeSheet, this.openSheets);
            this.saveSheets();
            this.renderSheets();
        },

        renderSheets() {
            const tabsEl = document.getElementById('rs-sheet-tabs');
            if (tabsEl) {
                tabsEl.textContent = '';
                for (const id of this.openSheets) {
                    const def = SHEETS.find(s => s.id === id);
                    if (!def) continue;
                    const tab = document.createElement('button');
                    tab.type = 'button';
                    tab.className = 'rs-sheet-tab' + (this.activeSheet === id ? ' active' : '');
                    tab.dataset.sheet = id;
                    tab.setAttribute('role', 'tab');
                    tab.setAttribute('aria-selected', this.activeSheet === id ? 'true' : 'false');
                    tab.title = def.label;
                    const icon = document.createElement('i');
                    icon.className = 'ph ' + def.icon;
                    tab.append(icon, document.createTextNode(def.label));
                    if (this.openSheets.length > 1) {
                        const close = document.createElement('span');
                        close.className = 'rs-sheet-close';
                        close.textContent = '×';
                        close.title = '关闭该标签（可在 + 中重新添加）';
                        close.addEventListener('click', e => {
                            e.stopPropagation();
                            this.closeSheet(id);
                        });
                        tab.appendChild(close);
                    }
                    tab.addEventListener('click', () => this.selectSheet(id));
                    tabsEl.appendChild(tab);
                }
            }
            const addBtn = document.getElementById('rs-sheet-add-btn');
            if (addBtn) addBtn.setAttribute('aria-expanded', this._sheetMenuOpen ? 'true' : 'false');
            const menu = document.getElementById('rs-sheet-add-menu');
            if (menu) {
                menu.hidden = !this._sheetMenuOpen;
                if (this._sheetMenuOpen) {
                    menu.textContent = '';
                    for (const def of SHEETS) {
                        const opened = this.openSheets.includes(def.id);
                        const item = document.createElement('button');
                        item.type = 'button';
                        item.className = 'rs-sheet-menu-item' + (opened ? ' opened' : '');
                        item.dataset.sheetOption = def.id;
                        const icon = document.createElement('i');
                        icon.className = 'ph ' + (opened ? 'ph-check' : 'ph-plus');
                        item.append(icon, document.createTextNode(def.label));
                        item.addEventListener('click', e => {
                            e.stopPropagation();
                            this.addOrActivateSheet(def.id);
                        });
                        menu.appendChild(item);
                    }
                }
            }
            for (const def of SHEETS) {
                const section = document.getElementById(def.sectionId);
                if (section) {
                    section.hidden = def.id !== this.activeSheet;
                    section.classList.toggle('rs-sheet-page', true);
                }
            }
        },

        onChatOrModelChanged() {
            if (typeof window !== 'undefined' && window.DshWidgets) {
                try { window.DshWidgets.refresh(true); } catch (_) {}
            }
            if (!this._inited) return;
            this.refreshLocal();
            void this.refreshGit();
        },

        onAgentEvent(data) {
            if (typeof window !== 'undefined' && window.DshWidgets && data) {
                try { window.DshWidgets.onAgentEvent(data); } catch (_) {}
            }
            if (!this.open || !data) return;
            if (this._refreshScheduled) return;
            this._refreshScheduled = true;
            setTimeout(() => {
                this._refreshScheduled = false;
                if (this.open) this.refreshLocal();
            }, 200);
        },

        refresh() {
            this.refreshLocal();
            void this.refreshGit();
            void this.refreshRuns();
        },

        refreshLocal() {
            if (!this.open) return;
            const chat = this.currentChat();
            const ws = this.currentWorkspace(chat);
            const nameEl = document.getElementById('rs-ws-name');
            const pathEl = document.getElementById('rs-ws-path');
            if (nameEl) nameEl.textContent = ws ? (ws.name || ws.id) : '未选择工作区';
            if (pathEl) { pathEl.textContent = ws ? (ws.path || '') : '—'; pathEl.title = ws ? (ws.path || '') : ''; }

            const changes = collectSessionChangedFiles(chat, typeof state !== 'undefined' ? state.activeRequests : null);
            const countEl = document.getElementById('rs-changes-count');
            if (countEl) countEl.textContent = String(changes.length);
            const list = document.getElementById('rs-changes-list');
            if (list) {
                list.textContent = '';
                if (!changes.length) list.appendChild(el('div', 'rs-muted', '暂无文件改动记录'));
                for (const item of changes) {
                    const row = el('button', 'rs-row-btn rs-file-row');
                    row.type = 'button';
                    row.title = item.path + '（点击复制路径）';
                    row.append(el('span', 'rs-badge rs-badge-edit', item.action), el('span', 'rs-file-path', item.path));
                    row.addEventListener('click', () => {
                        if (typeof copyText === 'function') copyText(item.path, row);
                    });
                    list.appendChild(row);
                }
            }

            this.renderTodo();
            this.renderForegroundTasks();
            this.renderSubagents(chat);
            if (typeof syncSubagentQuickToggle === 'function') {
                try { syncSubagentQuickToggle(); } catch (_) {}
            }
        },

        renderTodo() {
            const chat = this.currentChat();
            const todoObj = collectTodoObject(chat, typeof state !== 'undefined' ? state.activeRequests : null);
            const countEl = document.getElementById('rs-todo-count');
            if (countEl) countEl.textContent = String(todoObj.items.length);
            const toggleBtn = document.getElementById('rs-todo-view-toggle');
            if (toggleBtn) toggleBtn.textContent = this.todoView === 'json' ? '列表' : 'JSON';
            const pre = document.getElementById('rs-todo-json');
            const listEl = document.getElementById('rs-todo-list');
            const jsonText = JSON.stringify(todoObj, null, 2);
            if (pre) {
                pre.hidden = this.todoView !== 'json';
                pre.textContent = jsonText;
            }
            if (listEl) {
                listEl.hidden = this.todoView === 'json';
                listEl.textContent = '';
                if (!todoObj.items.length) listEl.appendChild(el('div', 'rs-muted', '暂无 TODO 项'));
                for (const item of todoObj.items) {
                    const row = el('div', 'rs-todo-item rs-todo-' + item.status);
                    const icon = item.status === 'completed' ? '☑' : (item.status === 'in_progress' ? '▶' : '☐');
                    row.append(el('span', 'rs-todo-icon', icon), el('span', 'rs-todo-text', item.content));
                    listEl.appendChild(row);
                }
            }
        },

        renderForegroundTasks() {
            const box = document.getElementById('rs-fg-tasks');
            if (!box) return;
            const chat = this.currentChat();
            box.textContent = '';
            const active = chat && typeof state !== 'undefined' && state.activeRequests
                ? Object.values(state.activeRequests).filter(r => r && r.chatId === chat.id) : [];
            if (!active.length) { box.appendChild(el('div', 'rs-muted', '当前对话空闲')); return; }
            for (const req of active) {
                const row = el('div', 'rs-card-mini');
                const step = req.agentState && req.agentState.currentStep ? ' · 第 ' + req.agentState.currentStep + ' 步' : '';
                row.append(el('div', 'rs-strong', '运行中' + step), el('div', 'rs-muted', String(req.phase || 'Agent 正在执行').slice(0, 80)));
                box.appendChild(row);
            }
        },

        async refreshRuns() {
            const box = document.getElementById('rs-bg-tasks');
            if (!box || !window.api || typeof window.api.listAgentRuns !== 'function') return;
            try {
                const runs = await window.api.listAgentRuns({ includeSubagents: false });
                const arr = Array.isArray(runs) ? runs : (runs && Array.isArray(runs.runs) ? runs.runs : []);
                const chat = this.currentChat();
                const bg = arr.filter(r => r && r.status === 'running' && (!chat || r.chatId !== chat.id)).slice(0, 20);
                box.textContent = '';
                if (!bg.length) { box.appendChild(el('div', 'rs-muted', '无后台运行任务')); return; }
                for (const run of bg) {
                    const owner = typeof state !== 'undefined' && Array.isArray(state.chats) ? state.chats.find(c => c.id === run.chatId) : null;
                    const row = el('div', 'rs-card-mini');
                    row.append(el('div', 'rs-strong', owner ? (owner.title || '未命名对话') : String(run.chatId || '').slice(0, 12)),
                        el('div', 'rs-muted', '运行 ID：' + String(run.runId || '').slice(0, 22)));
                    box.appendChild(row);
                }
            } catch (_) { /* best effort */ }
        },

        renderSubagents(chat) {
            const summaryEl = document.getElementById('rs-subagent-summary');
            const list = document.getElementById('rs-subagent-list');
            if (summaryEl) {
                const subCfg = (typeof state !== 'undefined' && state.settings && state.settings.agent && state.settings.agent.subagents) || {};
                summaryEl.textContent = subCfg.enabled === true
                    ? ('已开启 · 并发 ≤' + (subCfg.maxConcurrent || 2) + ' · 每任务 ≤' + (subCfg.maxSubagentsPerRun || 4) + ' 个（在「设置 → 子智能体」调整）')
                    : '当前未开启；点上方「子智能体 关」可开启';
            }
            if (!list) return;
            const subs = collectSubagentSummaries(chat, typeof state !== 'undefined' ? state.activeRequests : null);
            list.textContent = '';
            if (!subs.length) { list.appendChild(el('div', 'rs-muted', '暂无子智能体任务')); return; }
            for (const sub of subs) {
                const btn = el('button', 'rs-sub-card');
                btn.type = 'button';
                const head = el('div', 'rs-sub-head');
                head.append(el('span', 'rs-strong', sub.name || '子 Agent'), el('span', 'rs-badge ' + (ACTIVE_SUB_STATUSES.has(sub.status) ? 'rs-badge-live' : ''), subStatusText(sub.status)));
                btn.append(head, el('div', 'rs-muted rs-sub-task', String(sub.task || '').slice(0, 90)));
                btn.addEventListener('click', () => {
                    const sid = sub.subagentId && CSS.escape ? CSS.escape(String(sub.subagentId)) : '';
                    const card = sid ? document.querySelector('.agent-subagent-card[data-subagent-id="' + sid + '"]') : null;
                    if (card) {
                        let p = card.parentElement;
                        while (p) { if (p.tagName === 'DETAILS') p.open = true; p = p.parentElement; }
                        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    } else if (sub.runId && typeof AgentUi !== 'undefined' && typeof AgentUi.openRunRecord === 'function') {
                        try { AgentUi.openRunRecord(sub.runId); } catch (_) {}
                    }
                });
                list.appendChild(btn);
            }
        },

        async refreshGit(force) {
            if (!this.open || !window.api || typeof window.api.getWorkspaceGitStatus !== 'function') return;
            if (this._gitLoading) return;
            const chat = this.currentChat();
            const wsId = (chat && chat.workspaceId) || 'ws-default';
            if (!force && wsId === this._lastGitWorkspace && Date.now() - this._lastGitAt < 10000) return;
            this._gitLoading = true;
            this._lastGitAt = Date.now();
            this._lastGitWorkspace = wsId;
            try {
                const res = await window.api.getWorkspaceGitStatus({ workspaceId: wsId });
                const meta = document.getElementById('rs-git-meta');
                const list = document.getElementById('rs-git-files');
                if (!meta || !list) return;
                list.textContent = '';
                if (!res || res.ok === false) {
                    meta.textContent = res && res.code === 'git_unavailable' ? '未安装/未找到 git 命令' : '未选择可用工作区';
                    return;
                }
                if (!res.isRepo) {
                    meta.textContent = '当前文件夹不是 Git 仓库';
                    return;
                }
                const syncNote = (res.ahead ? ' ↑' + res.ahead : '') + (res.behind ? ' ↓' + res.behind : '');
                meta.textContent = '分支：' + (res.branch || 'HEAD') + syncNote + (res.clean ? ' · 工作区干净' : ' · ' + res.files.length + ' 个改动');
                for (const f of res.files.slice(0, 100)) {
                    const row = el('button', 'rs-row-btn rs-file-row');
                    row.type = 'button';
                    row.title = f.path + '（点击查看 diff）';
                    row.append(el('span', 'rs-badge rs-badge-git', f.status || 'M'), el('span', 'rs-file-path', f.path));
                    row.addEventListener('click', () => void this.showFileDiff(wsId, f.path));
                    list.appendChild(row);
                }
            } catch (_) {
                const meta = document.getElementById('rs-git-meta');
                if (meta) meta.textContent = 'Git 状态读取失败';
            } finally {
                this._gitLoading = false;
            }
        },

        async showFileDiff(workspaceId, filePath) {
            if (!window.api || typeof window.api.getWorkspaceFileDiff !== 'function') return;
            const wrap = document.getElementById('rs-git-diff-wrap');
            const title = document.getElementById('rs-git-diff-title');
            const pre = document.getElementById('rs-git-diff');
            if (!wrap || !pre) return;
            wrap.hidden = false;
            if (title) title.textContent = filePath;
            pre.textContent = '加载中…';
            const res = await window.api.getWorkspaceFileDiff({ workspaceId, path: filePath });
            pre.textContent = res && res.ok ? res.diff : ('读取失败：' + ((res && res.error) || ''));
        }
    };

    return { pure, panel };
});
