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
        { id: 'files', label: '文件', icon: 'ph-files', sectionId: 'rs-files-section' },
        { id: 'git', label: 'Git', icon: 'ph-git-branch', sectionId: 'rs-git-section' },
        { id: 'terminal', label: '命令行', icon: 'ph-terminal-window', sectionId: 'rs-terminal-section' },
        { id: 'todo', label: 'TODO', icon: 'ph-list-checks', sectionId: 'rs-todo-section' },
        { id: 'subagents', label: '子智能体', icon: 'ph-git-fork', sectionId: 'rs-subagents-section' }
    ];
    const DEFAULT_OPEN_SHEETS = [];

    function sanitizeOpenSheets(ids) {
        const valid = new Set(SHEETS.map(s => s.id));
        const out = [];
        for (const id of (Array.isArray(ids) ? ids : [])) {
            if (valid.has(id) && !out.includes(id)) out.push(id);
        }
        return out;
    }

    function resolveActiveSheet(active, openIds) {
        const open = sanitizeOpenSheets(openIds);
        return open.includes(active) ? active : (open[0] || null);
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
        openSheets: [],
        activeSheet: null,
        _sheetMenuOpen: false,
        _termRunning: false,
        _termHistory: [],
        _termHistoryIdx: -1,
        _filesExpanded: Object.create(null),
        _filesChildren: Object.create(null),
        _filesSelected: '',
        _filesSelectedIsDir: false,
        _filesWsKey: '',
        _filesInlineMode: '',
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
                // 移除与右上「环境」卡片重复的「工作区」「前后台任务」标签页；标签由用户通过 + 添加
                if (localStorage.getItem('lightpilot.noDupEnvSheetsV1') !== '1') {
                    this.openSheets = sanitizeOpenSheets(this.openSheets.filter(id => id !== 'workspace' && id !== 'tasks'));
                    this.activeSheet = resolveActiveSheet(this.activeSheet, this.openSheets);
                    localStorage.setItem('lightpilot.noDupEnvSheetsV1', '1');
                    this.saveSheets();
                }
            } catch (_) {}
            try {
                const savedWidth = Number(localStorage.getItem('lightpilot.rightSidebarWidth'));
                if (Number.isFinite(savedWidth) && savedWidth > 0) this.setSidebarWidth(savedWidth);
            } catch (_) {}
            const on = (id, evt, fn) => { const node = document.getElementById(id); if (node) node.addEventListener(evt, fn); };
            this.bindResizer();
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
            const bindFileBtn = (id, fn) => { const b = document.getElementById(id); if (b) b.addEventListener('click', fn); };
            bindFileBtn('rs-file-new-file', () => this.startFileInline('create-file'));
            bindFileBtn('rs-file-new-dir', () => this.startFileInline('create-dir'));
            bindFileBtn('rs-file-rename', () => this.startFileInline('rename'));
            bindFileBtn('rs-file-delete', () => this.showFileDeleteBar());
            bindFileBtn('rs-file-refresh', () => void this.loadFilesTree(true));
            bindFileBtn('rs-file-reveal', () => void this.openSelectedFile(true));
            bindFileBtn('rs-file-preview-open', () => void this.openSelectedFile(false));
            bindFileBtn('rs-files-inline-ok', () => void this.confirmFileInline());
            bindFileBtn('rs-files-inline-cancel', () => this.hideFileInline());
            bindFileBtn('rs-files-delete-ok', () => void this.confirmFileDelete());
            bindFileBtn('rs-files-delete-cancel', () => { const bar = document.getElementById('rs-files-delete-bar'); if (bar) bar.hidden = true; });
            const inlineInput = document.getElementById('rs-files-inline-input');
            if (inlineInput) inlineInput.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); void this.confirmFileInline(); }
                else if (e.key === 'Escape') { e.preventDefault(); this.hideFileInline(); }
            });
            const termScreen = document.getElementById('rs-term-screen');
            if (termScreen) termScreen.addEventListener('click', () => {
                const sel = window.getSelection && window.getSelection();
                if (!sel || !String(sel).trim()) {
                    const input = document.getElementById('rs-term-input');
                    if (input && !input.disabled) input.focus();
                }
            });
            on('rs-term-clear', 'click', () => {
                const log = document.getElementById('rs-term-log');
                if (log) log.textContent = '';
                const input = document.getElementById('rs-term-input');
                if (input && !input.disabled) input.focus();
            });
            document.addEventListener('keydown', e => {
                const mod = e.ctrlKey || e.metaKey;
                if (!mod || e.shiftKey || e.altKey) return;
                if (e.key && e.key.toLowerCase() === 'p') {
                    e.preventDefault();
                    this.openSheetFromStart('files');
                } else if (e.key === '`') {
                    e.preventDefault();
                    this.openSheetFromStart('terminal');
                }
            });
            on('rs-term-stop', 'click', () => {
                if (window.api && typeof window.api.stopLocalTerminal === 'function') {
                    void window.api.stopLocalTerminal({ sessionId: 'main' });
                }
            });
            const termInput = document.getElementById('rs-term-input');
            if (termInput) termInput.addEventListener('keydown', e => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    void this.runTerminalCommand();
                } else if (e.key === 'ArrowUp') {
                    if (!this._termHistory.length) return;
                    e.preventDefault();
                    this._termHistoryIdx = this._termHistoryIdx < 0
                        ? this._termHistory.length - 1
                        : Math.max(0, this._termHistoryIdx - 1);
                    termInput.value = this._termHistory[this._termHistoryIdx] || '';
                } else if (e.key === 'ArrowDown') {
                    if (this._termHistoryIdx < 0) return;
                    e.preventDefault();
                    this._termHistoryIdx += 1;
                    if (this._termHistoryIdx >= this._termHistory.length) {
                        this._termHistoryIdx = -1;
                        termInput.value = '';
                    } else termInput.value = this._termHistory[this._termHistoryIdx] || '';
                }
            });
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
            if (typeof window !== 'undefined' && window.StartupLayout && typeof window.StartupLayout.recompute === 'function') {
                try { window.StartupLayout.recompute(); } catch (_) {}
            }
        },

        isEffectivelyOpen() {
            return !!this.open && !this._spaceSuppressed;
        },

        applyVisibility() {
            const aside = document.getElementById('right-sidebar');
            const effective = this.isEffectivelyOpen();
            if (aside) aside.hidden = !effective;
            const btn = document.getElementById('right-sidebar-toggle');
            if (btn) btn.setAttribute('aria-pressed', effective ? 'true' : 'false');
            if (typeof window !== 'undefined' && window.DshWidgets && typeof window.DshWidgets.renderEnvCard === 'function') {
                try { window.DshWidgets.renderEnvCard(); } catch (_) {}
            }
            if (effective) this.refresh();
        },

        saveSheets() {
            try {
                localStorage.setItem('lightpilot.rightSheets', JSON.stringify({ open: this.openSheets, active: this.activeSheet }));
            } catch (_) {}
        },

        setSidebarWidth(px) {
            const aside = document.getElementById('right-sidebar');
            if (!aside) return;
            const maxW = Math.min(760, Math.floor((window.innerWidth || 1440) * 0.85));
            const w = Math.max(240, Math.min(maxW, Math.round(Number(px) || 300)));
            aside.style.setProperty('--rs-width', w + 'px');
        },

        bindResizer() {
            const handle = document.getElementById('rs-resizer');
            const aside = document.getElementById('right-sidebar');
            if (!handle || !aside || handle.dataset.bound) return;
            handle.dataset.bound = '1';
            handle.addEventListener('mousedown', e => {
                if (e.button !== 0) return;
                e.preventDefault();
                const startX = e.clientX;
                const startW = aside.getBoundingClientRect().width || 300;
                document.body.classList.add('rs-resizing');
                const onMove = ev => {
                    this.setSidebarWidth(startW + (startX - ev.clientX));
                };
                const onUp = () => {
                    document.body.classList.remove('rs-resizing');
                    document.removeEventListener('mousemove', onMove);
                    document.removeEventListener('mouseup', onUp);
                    try { localStorage.setItem('lightpilot.rightSidebarWidth', String(Math.round(aside.getBoundingClientRect().width))); } catch (_) {}
                };
                document.addEventListener('mousemove', onMove);
                document.addEventListener('mouseup', onUp);
            });
        },

        selectSheet(id) {
            if (!SHEETS.some(s => s.id === id)) return;
            this.activeSheet = resolveActiveSheet(id, this.openSheets);
            if (!this.openSheets.includes(this.activeSheet)) {
                this.openSheets = sanitizeOpenSheets([...this.openSheets, id]);
            }
            this.saveSheets();
            this.renderSheets();
            if (this.activeSheet === 'git') void this.refreshGit(true);
            if (this.activeSheet === 'files') void this.loadFilesTree();
            if (this.activeSheet === 'terminal') {
                const input = document.getElementById('rs-term-input');
                if (input) input.focus();
            }
        },

        setTerminalPromptCwd(cwd) {
            const label = document.getElementById('rs-term-prompt-label');
            if (label && cwd) {
                label.textContent = 'PS ' + cwd + '>';
                label.title = cwd;
            }
        },

        _termSessionId() { return 'main'; },

        _termAppend(text, kind = 'out') {
            const log = document.getElementById('rs-term-log');
            if (!log) return;
            const line = document.createElement('div');
            line.className = 'term-line term-' + kind;
            line.textContent = String(text == null ? '' : text).replace(/\n$/, '');
            if (!line.textContent && kind === 'out') return;
            log.appendChild(line);
            const scroller = document.getElementById('rs-term-scroll') || log;
            scroller.scrollTop = scroller.scrollHeight;
        },

        _termSetRunning(running) {
            this._termRunning = !!running;
            const stopBtn = document.getElementById('rs-term-stop');
            const input = document.getElementById('rs-term-input');
            if (stopBtn) stopBtn.disabled = !running;
            if (input) {
                input.disabled = !!running;
                input.placeholder = '';
            }
        },

        async runTerminalCommand() {
            if (this._termRunning) return;
            const input = document.getElementById('rs-term-input');
            if (!input) return;
            const command = String(input.value || '').trim();
            if (!command) return;
            const ws = this.currentWorkspace();
            const wsId = (ws && ws.id) || 'ws-default';
            this._termHistory.push(command);
            if (this._termHistory.length > 100) this._termHistory.shift();
            this._termHistoryIdx = -1;
            input.value = '';
            const promptNow = document.getElementById('rs-term-prompt-label');
            this._termAppend((promptNow ? promptNow.textContent : 'PS >') + ' ' + command, 'cmd');
            this._termSetRunning(true);
            try {
                if (!window.api || typeof window.api.runLocalTerminal !== 'function') {
                    this._termAppend('当前环境不支持本地命令行接口。', 'err');
                    return;
                }
                const res = await window.api.runLocalTerminal({
                    command, workspaceId: wsId, sessionId: this._termSessionId(), timeoutMs: 60000
                });
                if (res && res.cwd) this.setTerminalPromptCwd(res.cwd);
                if (res && res.output) this._termAppend(res.output, (res.code && res.code !== 0) || res.timedOut || res.stopped ? 'err' : 'out');
                if (res && res.ok === false && res.error) this._termAppend(res.error, 'err');
                else if (res && typeof res.code === 'number' && res.code !== 0 && !res.output) this._termAppend('[退出码 ' + res.code + ']', 'muted');
            } catch (err) {
                this._termAppend('命令执行异常：' + (err && err.message ? err.message : String(err)), 'err');
            } finally {
                this._termSetRunning(false);
                if (this.activeSheet === 'terminal') input.focus();
            }
        },

        addOrActivateSheet(id) {
            if (!SHEETS.some(s => s.id === id)) return;
            this.openSheets = sanitizeOpenSheets([...this.openSheets, id]);
            this.activeSheet = id;
            this._sheetMenuOpen = false;
            this.saveSheets();
            this.renderSheets();
            if (id === 'git') void this.refreshGit(true);
            if (id === 'files') void this.loadFilesTree();
            if (id === 'terminal') {
                const input = document.getElementById('rs-term-input');
                if (input) input.focus();
            }
        },

        openSheetFromStart(id) {
            if (!SHEETS.some(s => s.id === id)) return;
            this.openSheets = sanitizeOpenSheets([...this.openSheets, id]);
            this.activeSheet = id;
            this._sheetMenuOpen = false;
            this.saveSheets();
            if (!this.open) this.setOpen(true);
            this.renderSheets();
            if (id === 'git') void this.refreshGit(true);
            if (id === 'files') void this.loadFilesTree();
            if (id === 'terminal') {
                const input = document.getElementById('rs-term-input');
                if (input) input.focus();
            }
        },

        closeSheet(id) {
            this.openSheets = this.openSheets.filter(s => s !== id);
            this.activeSheet = resolveActiveSheet(this.activeSheet, this.openSheets);
            this.saveSheets();
            this.renderSheets();
        },

        _sheetCardDefs() {
            return [
                { id: 'files', title: '工作区文件', sub: '浏览、预览和管理会话工作区文件（Ctrl+P）', icon: 'ph-folder-simple', tone: 'amber' },
                { id: 'terminal', title: '新建终端', sub: '在会话工作区运行命令（Ctrl+`）', icon: 'ph-terminal', tone: 'blue' },
                { id: 'git', title: 'Git 状态', sub: '查看分支状态、变更文件与只读 diff', icon: 'ph-git-branch', tone: 'purple' },
                { id: 'todo', title: 'TODO 清单', sub: '查看当前任务的待办清单与 JSON', icon: 'ph-list-checks', tone: 'green' },
                { id: 'subagents', title: '子智能体', sub: '开关当前会话子智能体并查看子任务状态', icon: 'ph-git-fork', tone: 'cyan' }
            ];
        },

        _fillStartCards(container) {
            if (!container) return;
            for (const card of this._sheetCardDefs()) {
                const opened = this.openSheets.includes(card.id);
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'rs-start-card' + (opened ? ' opened' : '');
                btn.dataset.sheetOption = card.id;
                const iconBox = document.createElement('span');
                iconBox.className = 'rs-card-icon ' + card.tone;
                iconBox.appendChild(Object.assign(document.createElement('i'), { className: 'ph ' + card.icon }));
                const textBox = document.createElement('span');
                textBox.className = 'rs-card-text';
                const t = document.createElement('span');
                t.className = 'rs-card-title';
                t.textContent = card.title;
                const sub = document.createElement('span');
                sub.className = 'rs-card-sub';
                sub.textContent = card.sub;
                textBox.append(t, sub);
                const stateEl = document.createElement('span');
                stateEl.className = 'rs-card-state' + (opened ? ' is-open' : '');
                stateEl.title = opened ? '已打开（点击切换过去）' : '点击添加标签';
                stateEl.appendChild(Object.assign(document.createElement('i'), { className: 'ph ' + (opened ? 'ph-check' : 'ph-plus') }));
                btn.append(iconBox, textBox, stateEl);
                btn.addEventListener('click', e => { e.stopPropagation(); this.openSheetFromStart(card.id); });
                container.appendChild(btn);
            }
        },

        resetToStartPage() {
            this.openSheets = [];
            this.activeSheet = null;
            this._sheetMenuOpen = false;
            this.saveSheets();
            this.renderSheets();
        },

        renderSheets() {
            this.openSheets = sanitizeOpenSheets(this.openSheets);
            if (!this.openSheets.includes(this.activeSheet)) this.activeSheet = this.openSheets[0] || null;
            const isStartPage = this.openSheets.length === 0;
            const hint = document.getElementById('rs-no-sheet-hint');
            if (hint) hint.hidden = true; // replaced by in-flow start page
            const startPage = document.getElementById('rs-start-page');
            if (startPage) {
                startPage.hidden = !isStartPage;
                if (isStartPage) {
                    startPage.textContent = '';
                    const hero = document.createElement('div');
                    hero.className = 'rs-start-hero';
                    const heroIcon = document.createElement('div');
                    heroIcon.className = 'rs-start-hero-icon';
                    heroIcon.appendChild(Object.assign(document.createElement('i'), { className: 'ph ph-squares-four' }));
                    const heroTitle = document.createElement('div');
                    heroTitle.className = 'rs-start-hero-title';
                    heroTitle.textContent = '开始';
                    const heroSub = document.createElement('div');
                    heroSub.className = 'rs-start-hero-sub';
                    heroSub.textContent = '新对话默认不打开标签。点下面卡片添加工具面板，或点右上角 + 添加。';
                    hero.append(heroIcon, heroTitle, heroSub);
                    startPage.appendChild(hero);
                    const grid = document.createElement('div');
                    grid.className = 'rs-start-page-grid';
                    this._fillStartCards(grid);
                    startPage.appendChild(grid);
                }
            }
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
                    const close = document.createElement('span');
                    close.className = 'rs-sheet-close';
                    close.textContent = '×';
                    close.title = this.openSheets.length > 1 ? '关闭该标签' : '关闭标签，回到开始页';
                    close.addEventListener('click', e => {
                        e.stopPropagation();
                        this.closeSheet(id);
                    });
                    tab.appendChild(close);
                    tab.addEventListener('click', () => this.selectSheet(id));
                    tabsEl.appendChild(tab);
                }
            }
            const addBtn = document.getElementById('rs-sheet-add-btn');
            if (addBtn) addBtn.setAttribute('aria-expanded', this._sheetMenuOpen ? 'true' : 'false');
            const menu = document.getElementById('rs-sheet-add-menu');
            if (menu) {
                menu.classList.add('rs-start-menu');
                menu.hidden = !this._sheetMenuOpen;
                if (this._sheetMenuOpen) {
                    menu.textContent = '';
                    const head = document.createElement('div');
                    head.className = 'rs-start-head';
                    head.textContent = '添加或切换工具标签';
                    menu.appendChild(head);
                    this._fillStartCards(menu);
                }
            }
            for (const def of SHEETS) {
                const section = document.getElementById(def.sectionId);
                if (section) {
                    section.hidden = def.id !== this.activeSheet;
                    section.classList.toggle('rs-sheet-page', true);
                }
            }
            const body = document.getElementById('right-sidebar-body');
            if (body && body.classList) {
                body.classList.toggle('rs-body-start-mode', isStartPage);
                body.classList.toggle('rs-body-terminal-mode', this.activeSheet === 'terminal');
                body.classList.toggle('rs-body-files-mode', this.activeSheet === 'files');
            }
        },

        filesWorkspaceId() {
            const ws = this.currentWorkspace();
            return (ws && ws.id) || 'ws-default';
        },

        async loadFilesTree(force = false) {
            const ws = this.currentWorkspace();
            const treeEl = document.getElementById('rs-file-tree');
            if (!treeEl || !window.api || typeof window.api.listWorkspaceFiles !== 'function') return;
            const wsKey = ws ? (ws.id + ':' + (ws.path || '')) : '';
            if (this._filesWsKey !== wsKey) {
                this._filesWsKey = wsKey;
                this._filesExpanded = Object.create(null);
                this._filesChildren = Object.create(null);
                this._filesSelected = '';
                this._filesSelectedIsDir = false;
            }
            if (force) {
                const prevExpanded = Object.keys(this._filesExpanded).filter(rel => this._filesExpanded[rel]);
                this._filesChildren = Object.create(null);
                for (const rel of prevExpanded) {
                    try {
                        const sub = await window.api.listWorkspaceFiles({ workspaceId: this.filesWorkspaceId(), relPath: rel });
                        if (sub && sub.ok) this._filesChildren[rel] = sub.items || [];
                    } catch (_) {}
                }
            }
            try {
                const res = await window.api.listWorkspaceFiles({ workspaceId: this.filesWorkspaceId(), relPath: '.' });
                if (res && res.ok) this._filesChildren['.'] = res.items || [];
                else {
                    treeEl.textContent = (res && res.error) || '无法读取目录';
                    return;
                }
            } catch (err) {
                treeEl.textContent = '读取目录失败';
                return;
            }
            this.renderFilesTree();
        },

        renderFilesTree() {
            const treeEl = document.getElementById('rs-file-tree');
            if (!treeEl) return;
            treeEl.textContent = '';
            const renderLevel = (rel, depth) => {
                const items = this._filesChildren[rel] || [];
                if (!items.length && rel === '.') {
                    const empty = document.createElement('div');
                    empty.className = 'files-empty-hint';
                    empty.textContent = '空文件夹（可点上方新建文件/文件夹）';
                    treeEl.appendChild(empty);
                }
                for (const item of items) {
                    const row = document.createElement('button');
                    row.type = 'button';
                    row.className = 'file-tree-row' + (this._filesSelected === item.relPath ? ' selected' : '');
                    row.dataset.rel = item.relPath;
                    row.style.paddingLeft = (6 + depth * 13) + 'px';
                    row.title = item.relPath;
                    const caret = document.createElement('span');
                    caret.className = 'file-caret';
                    const expanded = item.isDir && !!this._filesExpanded[item.relPath];
                    caret.textContent = item.isDir ? (expanded ? '▾' : '▸') : '';
                    const icon = document.createElement('i');
                    let iconClass = 'ph-file';
                    if (item.isDir) iconClass = 'ph-folder';
                    else if (/\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(item.name)) iconClass = 'ph-image';
                    else if (/\.(js|ts|py|java|cs|c|cpp|go|rs|json|html|css|sh|ps1)$/i.test(item.name)) iconClass = 'ph-file-code';
                    else if (/\.(md|txt)$/i.test(item.name)) iconClass = 'ph-file-text';
                    icon.className = 'ph ' + iconClass + ' file-item-icon' + (item.isDir ? ' is-folder' : '');
                    const label = document.createElement('span');
                    label.className = 'file-item-name';
                    label.textContent = item.name;
                    row.append(caret, icon, label);
                    row.addEventListener('click', () => {
                        if (item.isDir) void this.toggleFileDir(item.relPath);
                        else {
                            this._filesSelected = item.relPath;
                            this._filesSelectedIsDir = false;
                            this.renderFilesTree();
                            void this.loadFilePreview(item.relPath);
                        }
                    });
                    treeEl.appendChild(row);
                    if (item.isDir && expanded) renderLevel(item.relPath, depth + 1);
                }
            };
            renderLevel('.', 0);
        },

        async toggleFileDir(rel) {
            if (this._filesExpanded[rel]) {
                delete this._filesExpanded[rel];
            } else {
                if (!this._filesChildren[rel] && window.api && typeof window.api.listWorkspaceFiles === 'function') {
                    const res = await window.api.listWorkspaceFiles({ workspaceId: this.filesWorkspaceId(), relPath: rel });
                    if (res && res.ok) this._filesChildren[rel] = res.items || [];
                }
                this._filesExpanded[rel] = true;
            }
            this._filesSelected = rel;
            this._filesSelectedIsDir = true;
            this.renderFilesTree();
        },

        async loadFilePreview(rel) {
            const nameEl = document.getElementById('rs-file-preview-name');
            const pre = document.getElementById('rs-file-preview-text');
            if (nameEl) nameEl.textContent = rel;
            if (pre) pre.textContent = '加载中…';
            try {
                const res = await window.api.readWorkspaceFile({ workspaceId: this.filesWorkspaceId(), relPath: rel });
                if (pre) {
                    if (res && res.ok) pre.textContent = res.binary ? '（二进制文件，可点击「打开」用系统程序查看）' : (res.content || '') + (res.truncated ? '\n…（预览已截断）' : '');
                    else pre.textContent = '无法读取：' + ((res && res.error) || '未知错误');
                }
            } catch (err) {
                if (pre) pre.textContent = '读取异常';
            }
        },

        startFileInline(mode) {
            if ((mode === 'rename') && !this._filesSelected) {
                if (typeof showNotification === 'function') showNotification('请先在文件树中选择一个文件或文件夹', 'info', 2500);
                return;
            }
            this._filesInlineMode = mode;
            const bar = document.getElementById('rs-files-inline');
            const input = document.getElementById('rs-files-inline-input');
            if (bar) bar.hidden = false;
            if (input) {
                input.value = mode === 'rename' ? (this._filesSelected.split('/').pop() || '') : '';
                input.placeholder = mode === 'create-dir' ? '新文件夹名称' : (mode === 'rename' ? '新名称' : '新文件名（如 test.txt）');
                input.focus();
                if (mode === 'rename') input.select();
            }
        },

        hideFileInline() {
            this._filesInlineMode = '';
            const bar = document.getElementById('rs-files-inline');
            if (bar) bar.hidden = true;
        },

        async confirmFileInline() {
            const mode = this._filesInlineMode;
            const input = document.getElementById('rs-files-inline-input');
            if (!mode || !input) return;
            const name = input.value.trim();
            if (!name) { input.focus(); return; }
            const wsId = this.filesWorkspaceId();
            let res;
            if (mode === 'rename') {
                res = await window.api.renameWorkspaceFile({ workspaceId: wsId, relPath: this._filesSelected, name });
            } else {
                let parentRel = '.';
                if (this._filesSelected) {
                    parentRel = this._filesSelectedIsDir ? this._filesSelected : (this._filesSelected.split('/').slice(0, -1).join('/') || '.');
                }
                res = await window.api.createWorkspaceFile({ workspaceId: wsId, parentRel, name, isDir: mode === 'create-dir' });
                if (res && res.ok) this._filesExpanded[parentRel] = true;
            }
            if (!res || !res.ok) {
                if (typeof showNotification === 'function') showNotification((res && res.error) || '操作失败', 'error', 3500);
                return;
            }
            this.hideFileInline();
            await this.loadFilesTree(true);
        },

        showFileDeleteBar() {
            if (!this._filesSelected) {
                if (typeof showNotification === 'function') showNotification('请先选择要删除的文件或文件夹', 'info', 2500);
                return;
            }
            const bar = document.getElementById('rs-files-delete-bar');
            const text = document.getElementById('rs-files-delete-text');
            if (bar) bar.hidden = false;
            if (text) text.textContent = '移入回收站：' + this._filesSelected;
        },

        async confirmFileDelete() {
            const res = await window.api.deleteWorkspaceFile({ workspaceId: this.filesWorkspaceId(), relPath: this._filesSelected });
            const bar = document.getElementById('rs-files-delete-bar');
            if (bar) bar.hidden = true;
            if (!res || !res.ok) {
                if (typeof showNotification === 'function') showNotification((res && res.error) || '删除失败', 'error', 3500);
                return;
            }
            this._filesSelected = '';
            const pre = document.getElementById('rs-file-preview-text');
            if (pre) pre.textContent = '已删除（移入回收站）';
            await this.loadFilesTree(true);
        },

        async openSelectedFile(reveal) {
            const ws = this.currentWorkspace();
            const relPath = this._filesSelected || '.';
            if (window.api && typeof window.api.openWorkspaceFile === 'function') {
                const res = await window.api.openWorkspaceFile({ workspaceId: (ws && ws.id) || 'ws-default', relPath, reveal: !!reveal });
                if (res && res.ok === false && typeof showNotification === 'function') showNotification(res.error || '打开失败', 'error', 3000);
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
            if (!this._termRunning) {
                const label = document.getElementById('rs-term-prompt-label');
                const wsKey = (ws && (ws.id + ':' + (ws.path || ''))) || '';
                if (label && label.dataset.wsKey !== wsKey) {
                    label.dataset.wsKey = wsKey;
                    this.setTerminalPromptCwd((ws && ws.path) || '');
                }
            }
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
                    ? ('已开启 · 并发 ≤' + (subCfg.maxConcurrent || 8) + ' · 每任务 ≤' + (subCfg.maxSubagentsPerRun || 8) + ' 个（在「设置 → 子智能体」调整）')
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
