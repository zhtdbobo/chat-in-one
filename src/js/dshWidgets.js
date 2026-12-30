// DSH-style composer/chat chrome widgets:
// - Left-edge user question quick-jump tick rail (#question-nav-rail)
// - Collapsible task bar above the composer (#composer-task-bar)
// - Floating top-right environment & background tasks card (#env-tasks-card)
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api.pure;
    if (root && typeof document !== 'undefined') {
        root.DshWidgets = api.widgets;
        const boot = () => { try { api.widgets.init(); } catch (_) {} };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
        else setTimeout(boot, 0);
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const TODO_STATUSES = ['pending', 'in_progress', 'completed'];

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function iconEl(name, extraClass) {
        return el('i', ('ph ' + name + (extraClass ? ' ' + extraClass : '')).trim());
    }

    function normalizeTodos(todos) {
        const items = todos && Array.isArray(todos.items) ? todos.items : [];
        const clean = [];
        for (const item of items) {
            if (!item || typeof item !== 'object') continue;
            const rawText = item.text != null ? item.text : item.content;
            if (typeof rawText !== 'string' || !rawText.trim()) continue;
            clean.push({
                id: String(item.id || ('t' + (clean.length + 1))).slice(0, 40),
                text: rawText.trim().slice(0, 200),
                status: TODO_STATUSES.includes(item.status) ? item.status : 'pending'
            });
            if (clean.length >= 12) break;
        }
        return { items: clean };
    }

    function summarizeTodos(todos) {
        const { items } = normalizeTodos(todos);
        let completed = 0;
        let inProgress = 0;
        let pending = 0;
        for (const it of items) {
            if (it.status === 'completed') completed++;
            else if (it.status === 'in_progress') inProgress++;
            else pending++;
        }
        const parts = [];
        if (completed) parts.push(completed + ' 已完成');
        if (inProgress) parts.push(inProgress + ' 进行中');
        if (pending || !parts.length) parts.push(pending + ' 待处理');
        return { total: items.length, completed, inProgress, pending, text: parts.join(' · '), items };
    }

    function formatRelativeTime(ts, now = Date.now()) {
        const time = Number(ts);
        if (!Number.isFinite(time) || time <= 0) return '';
        const diffSec = Math.max(0, Math.floor((now - time) / 1000));
        if (diffSec < 45) return '刚刚';
        if (diffSec < 3600) return Math.max(1, Math.floor(diffSec / 60)) + '分钟前';
        if (diffSec < 86400) return Math.max(1, Math.floor(diffSec / 3600)) + '小时前';
        const d = new Date(time);
        return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }

    function runStatusPresentation(status) {
        const raw = String(status || '').toLowerCase();
        if (raw === 'running' || raw === 'pending' || raw === 'awaiting_approval' || raw === 'in_progress') {
            return { kind: 'running', icon: 'ph-circle-notch', spin: true, label: '运行中' };
        }
        if (raw === 'completed' || raw === 'complete' || raw === 'ok') {
            return { kind: 'ok', icon: 'ph-check-circle', spin: false, label: '已完成' };
        }
        if (raw === 'error' || raw === 'failed' || raw === 'timeout' || raw === 'max_steps') {
            return { kind: 'error', icon: 'ph-x-circle', spin: false, label: '失败' };
        }
        if (raw === 'cancelled' || raw === 'interrupted' || raw === 'aborted') {
            return { kind: 'cancelled', icon: 'ph-prohibit', spin: false, label: '已取消' };
        }
        return { kind: 'other', icon: 'ph-clock', spin: false, label: raw || '未知' };
    }

    // positions: array of target rects' top offsets relative to the same coordinate space;
    // threshold: y position within which an item counts as reached.
    function computeActiveQuestionIndex(positions, threshold) {
        if (!Array.isArray(positions) || !positions.length) return -1;
        let active = 0;
        for (let i = 0; i < positions.length; i++) {
            if (Number(positions[i]) <= threshold) active = i;
        }
        return active;
    }

    function computeActiveQuestionIndexNearEnd(positions, threshold, nearBottom) {
        if (nearBottom && positions.length) return positions.length - 1;
        return computeActiveQuestionIndex(positions, threshold);
    }

    // Background tasks for the current view: tasks started after the baseline
    // (session start / entering a fresh new chat) plus any still-running tasks.
    function filterRelevantTasks(items, baselineTs) {
        const base = Number(baselineTs) || 0;
        return (Array.isArray(items) ? items : []).filter(it => {
            if (!it) return false;
            const meta = runStatusPresentation(it.status);
            if (meta.kind === 'running') return true;
            return (Number(it.startedAt) || 0) >= base;
        });
    }

    const pure = {
        normalizeTodos, summarizeTodos, formatRelativeTime, runStatusPresentation,
        computeActiveQuestionIndex, computeActiveQuestionIndexNearEnd, filterRelevantTasks
    };

    const widgets = {
        _inited: false,
        _envOpen: true,
        _taskOpen: true,
        _envRuns: [],
        _runsLoading: false,
        _lastRunsAt: 0,
        _expandedTasks: Object.create(null),
        _qnSignature: '',
        _activeTick: -1,
        _sessionStartedAt: 0,
        _lastChatId: null,
        _blankEnteredAt: 0,
        _eventTimer: null,
        _qnRaf: 0,
        _scrollRaf: 0,
        _observer: null,

        currentChat() {
            try {
                if (typeof state === 'undefined' || !Array.isArray(state.chats)) return null;
                return state.chats.find(c => c && c.id === state.currentChatId) || null;
            } catch (_) { return null; }
        },

        currentWorkspace(chat = this.currentChat()) {
            const wsList = (typeof state !== 'undefined' && Array.isArray(state.agentWorkspaces)) ? state.agentWorkspaces : [];
            const id = chat && chat.workspaceId ? chat.workspaceId : 'ws-default';
            return wsList.find(w => w && w.id === id) || wsList.find(w => w && w.id === 'ws-default') || wsList[0] || null;
        },

        init() {
            if (this._inited) return;
            this._inited = true;
            if (!this._sessionStartedAt) this._sessionStartedAt = Date.now();
            try {
                this._envOpen = localStorage.getItem('lightpilot.envCardOpen') !== 'false';
                this._taskOpen = localStorage.getItem('lightpilot.taskBarOpen') !== 'false';
            } catch (_) {}
            this.ensureDom();
            if (typeof MutationObserver === 'function') {
                const list = document.getElementById('messages-list');
                if (list) {
                    this._observer = new MutationObserver(() => this.scheduleQuestionRail());
                    this._observer.observe(list, { childList: true, subtree: true });
                }
            }
            const container = document.getElementById('message-container');
            if (container && typeof container.addEventListener === 'function') {
                container.addEventListener('scroll', () => this.scheduleActiveTick(), { passive: true });
            }
            setInterval(() => {
                void this.refreshRuns();
                this.renderTaskBar();
                this.renderEnvCard();
            }, 5000);
            this.refresh(true);
        },

        ensureDom() {
            const chatArea = document.querySelector('.chat-area');
            // 1. Left question nav rail
            let rail = document.getElementById('question-nav-rail');
            if (!rail && chatArea) {
                rail = el('nav', 'question-nav-rail');
                rail.id = 'question-nav-rail';
                rail.setAttribute('aria-label', '快速跳转到用户提问');
                rail.hidden = true;
                rail.appendChild(el('div', 'qnr-list'));
                chatArea.appendChild(rail);
            }
            // 2. Composer task bar above .input-wrapper
            let taskBar = document.getElementById('composer-task-bar');
            const inputArea = document.getElementById('input-area');
            const inputWrapper = inputArea ? inputArea.querySelector('.input-wrapper') : null;
            if (!taskBar && inputArea) {
                taskBar = el('div', 'composer-task-bar');
                taskBar.id = 'composer-task-bar';
                taskBar.dataset.open = this._taskOpen ? 'true' : 'false';
                taskBar.hidden = true;
                const head = el('button', 'ctb-head');
                head.type = 'button';
                head.id = 'ctb-head';
                head.append(el('span', 'ctb-title', '任务'),
                    el('span', 'ctb-stats', ''), iconEl('ph-caret-down', 'ctb-caret'));
                head.addEventListener('click', () => {
                    this._taskOpen = !this._taskOpen;
                    try { localStorage.setItem('lightpilot.taskBarOpen', this._taskOpen ? 'true' : 'false'); } catch (_) {}
                    this.renderTaskBar();
                });
                const list = el('ul', 'ctb-list');
                list.id = 'ctb-list';
                taskBar.append(head, list);
                if (inputWrapper && inputWrapper.parentNode === inputArea) inputArea.insertBefore(taskBar, inputWrapper);
                else inputArea.appendChild(taskBar);
            }
            // 3. Top-right environment & background tasks card
            let envCard = document.getElementById('env-tasks-card');
            if (!envCard && chatArea) {
                envCard = el('section', 'env-tasks-card');
                envCard.id = 'env-tasks-card';
                envCard.setAttribute('aria-label', '环境与后台任务');
                const envHead = el('button', 'etc-head');
                envHead.type = 'button';
                envHead.id = 'etc-head';
                const headLeft = el('span', 'etc-head-label');
                headLeft.append(el('span', '', '环境'), iconEl('ph-caret-down', 'etc-caret'));
                envHead.appendChild(headLeft);
                envHead.addEventListener('click', () => {
                    this._envOpen = !this._envOpen;
                    try { localStorage.setItem('lightpilot.envCardOpen', this._envOpen ? 'true' : 'false'); } catch (_) {}
                    this.renderEnvCard();
                });
                const body = el('div', 'etc-body');
                body.id = 'etc-body';
                envCard.append(envHead, body);
                chatArea.appendChild(envCard);
            }
        },

        onAgentEvent(data) {
            if (!data) return;
            if (data.type === 'agent-todo' || this._eventTimer == null) {
                if (this._eventTimer != null) return;
                this._eventTimer = setTimeout(() => {
                    this._eventTimer = null;
                    this.renderTaskBar();
                    this.renderEnvCard();
                }, 160);
            }
        },

        refresh(forceRuns = false) {
            const chat = this.currentChat();
            const cid = chat ? chat.id : '__none__';
            if (cid !== this._lastChatId) {
                this._lastChatId = cid;
                this._expandedTasks = Object.create(null);
                this._blankEnteredAt = 0;
            }
            this.renderQuestionRail();
            this.renderTaskBar();
            this.renderEnvCard();
            void this.refreshRuns(forceRuns);
        },

        taskBaselineTs() {
            if (!this._sessionStartedAt) this._sessionStartedAt = Date.now();
            const chat = this.currentChat();
            const isBlank = !chat || !Array.isArray(chat.messages) || chat.messages.length === 0;
            if (isBlank) {
                if (!this._blankEnteredAt) this._blankEnteredAt = Date.now();
                return this._blankEnteredAt;
            }
            this._blankEnteredAt = 0;
            return this._sessionStartedAt;
        },

        // ---------------- Todo collection & task bar ----------------
        collectCurrentTodos() {
            const chat = this.currentChat();
            if (!chat) return { items: [] };
            const active = (typeof state !== 'undefined' && state.activeRequests) || {};
            const reqs = Object.values(active).filter(r => r && r.chatId === chat.id);
            for (let i = reqs.length - 1; i >= 0; i--) {
                const t = reqs[i].agentState && reqs[i].agentState.todos;
                if (t && Array.isArray(t.items) && t.items.length) return normalizeTodos(t);
            }
            const msgs = Array.isArray(chat.messages) ? chat.messages : [];
            for (let i = msgs.length - 1; i >= 0; i--) {
                const t = msgs[i] && msgs[i].agent && msgs[i].agent.todos;
                if (t && Array.isArray(t.items) && t.items.length) return normalizeTodos(t);
            }
            return { items: [] };
        },

        renderTaskBar() {
            const bar = document.getElementById('composer-task-bar');
            if (!bar) return;
            const chat = this.currentChat();
            const inputArea = document.getElementById('input-area');
            const hiddenByLayout = !!(inputArea && inputArea.style.display === 'none');
            const summary = summarizeTodos(this.collectCurrentTodos());
            if (!summary.total || (chat && chat.legacyComparison) || hiddenByLayout) {
                bar.hidden = true;
                return;
            }
            bar.hidden = false;
            bar.dataset.open = this._taskOpen ? 'true' : 'false';
            const head = document.getElementById('ctb-head');
            if (head) head.setAttribute('aria-expanded', this._taskOpen ? 'true' : 'false');
            const stats = bar.querySelector('.ctb-stats');
            if (stats) stats.textContent = summary.text;
            const list = document.getElementById('ctb-list');
            if (list) {
                list.textContent = '';
                for (const item of summary.items) {
                    const li = el('li', 'ctb-item');
                    li.dataset.status = item.status;
                    const markText = item.status === 'completed' ? '✓' : (item.status === 'in_progress' ? '●' : '○');
                    li.append(el('span', 'ctb-mark', markText), el('span', 'ctb-text', item.text));
                    list.appendChild(li);
                }
            }
        },

        // ---------------- Question nav rail ----------------
        getUserMessageElements() {
            const chat = this.currentChat();
            if (chat && chat.legacyComparison) return [];
            if (typeof document.querySelectorAll !== 'function') return [];
            return Array.from(document.querySelectorAll('#messages-list .message.user'))
                .filter(node => !(node.closest && node.closest('.comparison-grid-container, .comparison-body')));
        },

        scheduleQuestionRail() {
            if (this._qnRaf || typeof requestAnimationFrame !== 'function') {
                this.renderQuestionRail();
                return;
            }
            this._qnRaf = requestAnimationFrame(() => {
                this._qnRaf = 0;
                this.renderQuestionRail();
            });
        },

        scheduleActiveTick() {
            if (this._scrollRaf || typeof requestAnimationFrame !== 'function') {
                this.updateActiveTick();
                return;
            }
            this._scrollRaf = requestAnimationFrame(() => {
                this._scrollRaf = 0;
                this.updateActiveTick();
            });
        },

        renderQuestionRail() {
            const rail = document.getElementById('question-nav-rail');
            if (!rail) return;
            const chat = this.currentChat();
            const targets = this.getUserMessageElements();
            if (!chat || chat.legacyComparison || !targets.length) {
                rail.hidden = true;
                this._qnSignature = '';
                return;
            }
            const sig = chat.id + '|' + targets.map((t, i) => {
                const raw = String(t.textContent || '').replace(/\s+/g, ' ').trim();
                return i + ':' + raw.slice(0, 32);
            }).join('|');
            rail.hidden = false;
            if (sig !== this._qnSignature) {
                this._qnSignature = sig;
                const list = rail.querySelector('.qnr-list') || rail.firstElementChild || rail;
                list.textContent = '';
                targets.forEach((node, i) => {
                    const preview = String(node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
                    const btn = el('button', 'qnr-tick');
                    btn.type = 'button';
                    btn.dataset.qnIndex = String(i);
                    btn.title = (i + 1) + '. ' + (preview || '第 ' + (i + 1) + ' 条提问');
                    btn.setAttribute('aria-label', '跳转到第 ' + (i + 1) + ' 条提问：' + (preview || ''));
                    btn.appendChild(el('span', 'qnr-bar'));
                    btn.addEventListener('click', e => {
                        if (e) e.stopPropagation();
                        this.jumpToQuestion(i);
                    });
                    list.appendChild(btn);
                });
            }
            this.updateActiveTick();
        },

        jumpToQuestion(index) {
            const targets = this.getUserMessageElements();
            const target = targets[index];
            if (!target) return;
            const container = document.getElementById('message-container');
            if (container && typeof container.getBoundingClientRect === 'function') {
                const top = target.getBoundingClientRect().top - container.getBoundingClientRect().top
                    + container.scrollTop - 18;
                if (typeof container.scrollTo === 'function') container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
                else container.scrollTop = Math.max(0, top);
            } else if (typeof target.scrollIntoView === 'function') {
                target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
            this.setActiveTick(index);
        },

        updateActiveTick() {
            const rail = document.getElementById('question-nav-rail');
            if (!rail || rail.hidden) return;
            const container = document.getElementById('message-container');
            const targets = this.getUserMessageElements();
            if (!container || !targets.length) return;
            const cRect = container.getBoundingClientRect();
            const positions = targets.map(t => t.getBoundingClientRect().top);
            const threshold = cRect.top + Math.min(180, Math.max(80, cRect.height * 0.35));
            const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
            const idx = computeActiveQuestionIndexNearEnd(positions, threshold, nearBottom);
            this.setActiveTick(Math.max(0, idx));
        },

        setActiveTick(index) {
            const rail = document.getElementById('question-nav-rail');
            if (!rail) return;
            const ticks = rail.querySelectorAll('.qnr-tick');
            for (let i = 0; i < ticks.length; i++) {
                ticks[i].classList.toggle('active', i === index);
            }
            this._activeTick = index;
        },

        // ---------------- Environment & background tasks card ----------------
        async refreshRuns(force = false) {
            if (this._runsLoading) return;
            if (!force && Date.now() - this._lastRunsAt < 3500) return;
            if (!window.api || typeof window.api.listAgentRuns !== 'function') return;
            this._runsLoading = true;
            try {
                const res = await window.api.listAgentRuns({ includeSubagents: false });
                const arr = Array.isArray(res) ? res : (res && Array.isArray(res.runs) ? res.runs : []);
                this._envRuns = arr.filter(r => r && typeof r === 'object' && !r.parentRunId && !r.subagentId).slice(0, 20);
                this._lastRunsAt = Date.now();
                this.renderEnvCard();
            } catch (_) { /* best effort */ } finally {
                this._runsLoading = false;
            }
        },

        collectTaskItems() {
            const items = [];
            const seenRuns = new Set();
            const chatTitle = id => {
                const c = (typeof state !== 'undefined' && Array.isArray(state.chats))
                    ? state.chats.find(x => x && x.id === id) : null;
                return c && c.title ? String(c.title) : '';
            };
            // Live active requests first (guarantees running tasks appear immediately)
            const active = (typeof state !== 'undefined' && state.activeRequests) || {};
            for (const req of Object.values(active)) {
                if (!req || typeof req !== 'object') continue;
                const key = req.runId || ('req:' + (req.requestId || items.length));
                items.push({
                    key,
                    chatId: req.chatId || '',
                    runId: req.runId || '',
                    status: req.agentState && req.agentState.paused ? 'awaiting_approval' : 'running',
                    title: chatTitle(req.chatId) || String(req.phase || '正在执行的任务').slice(0, 80),
                    modelName: req.modelName || (req.model ? String(req.model).split('|').pop() : ''),
                    startedAt: Number(req.startedAt) || Date.now(),
                    updatedAt: Date.now(),
                    stepCount: Number(req.agentState && req.agentState.currentStep) || 1,
                    toolCallCount: Number(req.agentState && Array.isArray(req.agentState.toolOrder) ? req.agentState.toolOrder.length : 0)
                });
            }
            const baseline = this.taskBaselineTs();
            const relevantRuns = filterRelevantTasks(this._envRuns, baseline);
            for (const run of relevantRuns) {
                if (run.runId && seenRuns.has(run.runId)) continue;
                if (run.runId && items.some(it => it.runId === run.runId)) continue;
                if (run.runId) seenRuns.add(run.runId);
                items.push({
                    key: String(run.runId || ('run:' + items.length)),
                    chatId: run.chatId || '',
                    runId: run.runId || '',
                    status: run.status || 'running',
                    title: chatTitle(run.chatId) || '后台运行任务',
                    modelName: run.modelName || '',
                    startedAt: Number(run.startedAt) || 0,
                    updatedAt: Number(run.updatedAt) || Number(run.startedAt) || 0,
                    stepCount: Number(run.stepCount) || 0,
                    toolCallCount: Number(run.toolCallCount) || 0
                });
            }
            return items.slice(0, 6);
        },

        setEnvLayoutHidden(hidden) {
            this.setEnvPresentation(hidden ? 'hidden' : 'docked');
        },

        setEnvPresentation(presentation) {
            this._envPresentation = (presentation === 'overlay' || presentation === 'hidden') ? presentation : 'docked';
            this.renderEnvCard();
        },

        renderEnvCard() {
            const card = document.getElementById('env-tasks-card');
            if (!card) return;
            const chatArea = card.closest ? (card.closest('.chat-area') || document.querySelector('.chat-area')) : document.querySelector('.chat-area');
            const chat = this.currentChat();
            const aside = document.getElementById('right-sidebar');
            const rightPanelOpen = !!((typeof window !== 'undefined' && window.RightSidebarPanel
                && (typeof window.RightSidebarPanel.isEffectivelyOpen === 'function' ? window.RightSidebarPanel.isEffectivelyOpen() : window.RightSidebarPanel.open))
                || (aside && !aside.hidden));
            // DSH-style presentation: hidden (no dock room) / docked (reserve 348px) / overlay (temporary float)
            let presentation = this._envPresentation || 'docked';
            if ((chat && chat.legacyComparison) || (rightPanelOpen && presentation === 'docked')) presentation = 'hidden';
            if (card.classList) card.classList.toggle('env-card-overlay', presentation === 'overlay');
            card.dataset.presentation = presentation;
            if (presentation === 'hidden') {
                card.hidden = true;
                if (chatArea && chatArea.classList) chatArea.classList.remove('has-env-card');
                return;
            }
            card.hidden = false;
            if (chatArea && chatArea.classList) {
                if (presentation === 'docked') chatArea.classList.add('has-env-card');
                else chatArea.classList.remove('has-env-card');
            }
            card.dataset.open = this._envOpen ? 'true' : 'false';
            const caret = card.querySelector('.etc-caret');
            if (caret) caret.style.transform = this._envOpen ? '' : 'rotate(-90deg)';
            const body = document.getElementById('etc-body');
            if (!body) return;
            body.hidden = !this._envOpen;
            body.style.display = this._envOpen ? '' : 'none';
            body.textContent = '';

            const ws = this.currentWorkspace(chat);
            const wsName = ws ? (ws.name || '工作区') : 'LightPilot';
            const wsPath = ws ? (ws.path || '') : '';
            const wsId = (chat && chat.workspaceId) || (ws && ws.id) || 'ws-default';

            const envRow1 = el('div', 'etc-env-row etc-ws-name-row');
            envRow1.append(iconEl('ph-cube', 'etc-row-icon'), el('span', 'etc-ws-name', wsName));
            const gearBtn = el('button', 'etc-gear-btn');
            gearBtn.type = 'button';
            gearBtn.title = '切换或管理工作区';
            gearBtn.setAttribute('aria-label', '切换或管理工作区');
            gearBtn.appendChild(iconEl('ph-gear'));
            gearBtn.addEventListener('click', e => {
                e.stopPropagation();
                const chip = document.getElementById('agent-workspace-chip');
                if (chip) chip.click();
                else if (window.RightSidebarPanel && typeof window.RightSidebarPanel.setOpen === 'function') window.RightSidebarPanel.setOpen(true);
            });
            envRow1.appendChild(gearBtn);

            const envRow2 = el('button', 'etc-env-row etc-folder-row');
            envRow2.type = 'button';
            envRow2.title = wsPath ? (wsPath + '（点击在资源管理器中打开）') : '选择工作区文件夹';
            envRow2.append(iconEl('ph-folder', 'etc-row-icon'), el('span', 'etc-folder-text', wsPath ? (wsName + ' · ' + wsPath) : wsName));
            envRow2.addEventListener('click', async () => {
                if (window.api && typeof window.api.openAgentWorkspace === 'function') {
                    try { await window.api.openAgentWorkspace({ id: wsId }); } catch (_) {}
                } else if (chipClickFallback()) { /* noop */ }
            });
            function chipClickFallback() {
                const chip = document.getElementById('agent-workspace-chip');
                if (chip) { chip.click(); return true; }
                return false;
            }

            const tasks = this.collectTaskItems();
            const tasksHead = el('div', 'etc-tasks-head');
            tasksHead.append(el('span', '', '后台任务'), el('span', 'etc-count', String(tasks.length)));
            const list = el('div', 'etc-tasks-list');
            if (!tasks.length) list.appendChild(el('div', 'etc-empty', '暂无后台任务'));
            for (const task of tasks) {
                const meta = runStatusPresentation(task.status);
                const wrap = el('div', 'etc-task-item');
                wrap.dataset.status = String(task.status || '');
                const row = el('button', 'etc-task-row');
                row.type = 'button';
                const icon = iconEl(meta.icon, 'etc-task-icon' + (meta.spin ? ' agent-spin' : ''));
                const timeLabel = formatRelativeTime(meta.kind === 'running' ? task.startedAt : (task.updatedAt || task.startedAt));
                row.dataset.kind = meta.kind;
                row.append(icon, el('span', 'etc-task-title', task.title), el('span', 'etc-task-time', timeLabel), iconEl('ph-caret-down', 'etc-task-caret'));
                row.addEventListener('click', () => {
                    this._expandedTasks[task.key] = !this._expandedTasks[task.key];
                    this.renderEnvCard();
                });
                wrap.appendChild(row);
                if (this._expandedTasks[task.key]) {
                    const detail = el('div', 'etc-task-detail');
                    detail.appendChild(el('div', 'etc-task-detail-line', meta.label
                        + (task.modelName ? ' · ' + task.modelName : '')
                        + (task.stepCount ? ' · ' + task.stepCount + ' 步' : '')
                        + (task.toolCallCount ? ' · ' + task.toolCallCount + ' 次工具调用' : '')));
                    if (task.chatId) {
                        const openBtn = el('button', 'etc-open-chat-btn', '查看所在对话');
                        openBtn.type = 'button';
                        openBtn.addEventListener('click', e => {
                            e.stopPropagation();
                            if (typeof switchChat === 'function') switchChat(task.chatId);
                        });
                        detail.appendChild(openBtn);
                    }
                    wrap.appendChild(detail);
                }
                list.appendChild(wrap);
            }

            body.append(envRow1, envRow2, tasksHead, list);
        }
    };

    return { pure, widgets };
});
