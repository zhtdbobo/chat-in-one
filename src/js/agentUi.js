// agentUi.js - Agent timeline, tool cards, approval modal and related UI.
// Untrusted values (tool args/results, diff lines, paths, commands) are always
// written with textContent; model text uses the existing sanitized Markdown
// renderer. No untrusted string is inserted through innerHTML.

const AGENT_TOOL_META = Object.freeze({
    list_dir: { title: '列出目录', icon: 'ph-folder-open' },
    read_file: { title: '读取文件', icon: 'ph-file-text' },
    grep: { title: '搜索', icon: 'ph-magnifying-glass' },
    write_file: { title: '写入文件', icon: 'ph-file-plus' },
    edit_file: { title: '编辑文件', icon: 'ph-pencil-simple' },
    run_command: { title: '执行命令', icon: 'ph-terminal-window' },
    fetch_url: { title: '抓取网页', icon: 'ph-globe' },
    todo_write: { title: '更新待办清单', icon: 'ph-list-checks' },
    // v2.4 B: delegation tools (injected only when subagents are enabled).
    subagent: { title: '启动子 Agent', icon: 'ph-users-three' },
    list_agents: { title: '列出子 Agent', icon: 'ph-users-three' },
    send_message: { title: '发送消息给子 Agent', icon: 'ph-chat-teardrop-text' },
    interrupt_agent: { title: '停止子 Agent', icon: 'ph-prohibit' },
    // v2.5 A: skills progressive disclosure.
    skill: { title: '加载技能', icon: 'ph-lightning' },
    // v2.5 B: tool output management.
    read_spill: { title: '读取落盘结果', icon: 'ph-scroll' }
});

const AGENT_STATUS_LABELS = Object.freeze({
    pending: '等待中',
    awaiting_approval: '待审批',
    running: '执行中',
    ok: '成功',
    error: '失败',
    denied: '已拒绝',
    timeout: '超时',
    cancelled: '已取消',
    skipped: '已跳过',
    unknown: '结果未知',
    interrupted: '因退出而中断',
    expired: '已失效'
});

const AGENT_STATUS_ICONS = Object.freeze({
    pending: 'ph-clock',
    awaiting_approval: 'ph-hand',
    running: 'ph-spinner',
    ok: 'ph-check-circle',
    error: 'ph-x-circle',
    denied: 'ph-prohibit',
    timeout: 'ph-hourglass-medium',
    cancelled: 'ph-stop-circle',
    skipped: 'ph-skip-forward',
    unknown: 'ph-warning-circle',
    interrupted: 'ph-warning',
    expired: 'ph-prohibit'
});

const AGENT_RUN_META = Object.freeze({
    running: { label: '运行中', icon: 'ph-spinner' },
    completed: { label: '已完成', icon: 'ph-check-circle' },
    max_steps: { label: '已达步数上限', icon: 'ph-warning' },
    cancelled: { label: '已停止', icon: 'ph-stop-circle' },
    interrupted: { label: '已中断', icon: 'ph-warning' },
    error: { label: '执行出错', icon: 'ph-x-circle' },
    degraded: { label: '已降级', icon: 'ph-arrow-counter-clockwise' },
    needs_user: { label: '已暂停', icon: 'ph-hand' }
});

// v2.4 C: subagent card status matrix (9 states, spec §2.1).
const AGENT_SUBAGENT_STATUS_META = Object.freeze({
    pending: { label: '等待启动', icon: 'ph-clock', spin: false },
    running: { label: '运行中', icon: 'ph-spinner', spin: true },
    awaiting_approval: { label: '等待审批', icon: 'ph-hand', spin: false },
    completed: { label: '已完成', icon: 'ph-check-circle', spin: false },
    error: { label: '执行出错', icon: 'ph-x-circle', spin: false },
    cancelled: { label: '已停止', icon: 'ph-stop-circle', spin: false },
    interrupted: { label: '已中断', icon: 'ph-warning', spin: false },
    max_steps: { label: '已达步数上限', icon: 'ph-warning', spin: false },
    budget_exceeded: { label: '超出预算', icon: 'ph-warning', spin: false }
});
const AGENT_SUBAGENT_STOP_REASON_LABELS = Object.freeze({
    completed: '已完成', max_steps: '已达步数上限', budget_exceeded: '超出预算',
    cancelled: '已停止', interrupted: '已中断', error: '执行出错'
});
const AGENT_SUBAGENT_TASK_SUMMARY_CHARS = 60;
const AGENT_SUBAGENT_OUTPUT_PREVIEW_CHARS = 2000;

const AGENT_RISK_META = Object.freeze({
    write: { label: '修改文件', icon: 'ph-pencil-simple' },
    command: { label: '执行命令', icon: 'ph-terminal-window' },
    network: { label: '网络访问', icon: 'ph-globe' },
    mcp: { label: 'MCP 工具', icon: 'ph-plugs' },
    unknown: { label: '需要确认', icon: 'ph-warning' }
});

const AGENT_OPERATION_LABELS = Object.freeze({
    create: '新建文件',
    overwrite: '覆盖文件',
    edit: '编辑文件',
    command: '执行命令',
    fetch: '抓取网页',
    mcp: '调用工具',
    // v2.4 B: delegation tool operations
    subagent: '启动子 Agent',
    interrupt: '停止子 Agent',
    message: '发送消息给子 Agent',
    // v2.5 A: skills
    skill: '加载技能',
    // v2.5 B: tool output management
    read_spill: '读取落盘结果'
});

const AGENT_ERROR_COPY = Object.freeze({
    permission_denied: '你拒绝了此操作，未执行。',
    invalid_arguments: '工具参数无效，未执行。',
    unknown_tool: '当前版本不支持该工具。',
    outside_workspace: '路径超出工作区范围，已拒绝。',
    protected_path: '该路径受保护，不能修改。',
    workspace_required: '未选择工作区，无法使用文件或命令工具。',
    no_workspace: '未选择工作区，无法使用文件或命令工具。',
    workspace_unavailable: '工作区不可用，请重新选择工作区。',
    invalid_workspace: '工作区不可用，请重新选择工作区。',
    timeout: '执行超时，已终止。',
    cancelled: '已取消，未执行。',
    interrupted_before_completion: '应用中断，此操作结果未知，请确认后重试。',
    command_failed: '命令执行失败。',
    skipped_max_steps: '已达到步数上限，本工具未执行。',
    not_executed: '任务已暂停，本工具未执行。',
    tool_call_limit: '工具调用数量超过上限，未执行。',
    unknown_skill: '未找到该技能（可能未安装、未启用或名称有误）。',
    skill_not_available: '该技能未启用或不允许模型调用。',
    invalid_spill_id: '未找到该落盘结果（spillId 无效或已清理）。',
    outside_spill_dir: '不能读取当前运行之外的落盘结果。'
});

// v2.3 M3 AC-4: Chinese summaries for the unified model-layer error codes.
// The error card shows one of these plus the code and the request id.
const LLM_ERROR_COPY = Object.freeze({
    AUTH: 'API Key 无效或没有访问权限，请检查服务商配置。',
    QUOTA: '账户额度不足或计费受限，请检查服务商账户。',
    RATE_LIMIT: '请求过于频繁，已触发限流，请稍后重试。',
    INVALID_REQUEST: '请求被服务端拒绝，请检查模型与参数设置。',
    SERVER: '模型服务端暂时不可用，请稍后重试。',
    CONTEXT_WINDOW_EXCEEDED: '上下文超出模型窗口上限，请缩短对话或更换模型。',
    EMPTY_RESPONSE: '模型返回了空响应（没有文本或工具调用）。',
    INVALID_TOOL_ARGUMENTS: '模型返回的工具参数无效。',
    MALFORMED_RESPONSE: '服务端返回了无法解析的回复片段，已保留已收到的内容。',
    STREAM_CLOSED: '服务端连接提前结束，回答可能不完整。',
    TIMEOUT: '请求超时，已终止。',
    TRANSPORT: '网络连接失败，请检查网络或 Endpoint。',
    MISSING_CREDENTIAL: '未配置 API Key，请先在设置页填写。',
    INVALID_CREDENTIAL: 'API Key 格式或权限无效。',
    UNKNOWN_MODEL: '服务端不认识该模型 ID，请检查模型目录。',
    UNSUPPORTED_OPTION: '当前模型或端点不支持所选参数。',
    UNSUPPORTED_REASONING_EFFORT: '所选推理等级不被该模型支持，请在对话设置中重新选择。',
    UNSUPPORTED_CONTENT: '当前模型不支持该输入内容（如图片/文件）。',
    CONTENT_REFUSED: '模型因内容策略拒绝了本次请求。',
    DISCOVERY_FAILED: '获取模型列表失败，请检查 Endpoint 与网络。',
    DISCOVERY_UNSUPPORTED: '当前协议不支持自动发现模型。',
    ABORTED: '请求已取消。',
    UNKNOWN: '发生未知错误。'
});

const AGENT_OPEN_STATUSES = new Set(['pending', 'awaiting_approval', 'running', 'error', 'timeout', 'denied', 'unknown', 'interrupted', 'expired']);
const AGENT_FAILURE_OPEN_STATUSES = new Set(['error', 'timeout', 'denied', 'unknown']);
const AGENT_PREVIEW_LIMIT = 4000;
const AGENT_DIFF_MAX_LINES = 200;
const AGENT_FULL_PAGE_LIMIT = 65536;
const AGENT_RECOVERY_STORAGE_KEY = 'agent.recovery.dismissed.v1';
const AGENT_FIRST_GUIDE_STORAGE_KEY = 'agent-ui.first-guide-dismissed';
const AGENT_RUN_RECORD_TEXT_LIMIT = 4000;
const AGENT_RUN_RECORD_MAX_NOTICES = 100;

// v2.5 C: context-pressure action labels and external usage titles.
const AGENT_CONTEXT_ACTION_LABELS = Object.freeze({
    stub_current: '压缩较早步骤的工具结果',
    fold_current: '折叠较早的工具步骤',
    stub_old: '压缩历史运行的工具结果',
    fold_old: '折叠历史运行步骤',
    drop_old: '丢弃较早对话轮次',
    shrink_latest: '收缩最新一步工具结果',
    fold_latest: '折叠最新一步',
    prune_old: '裁剪旧工具结果'
});
const AGENT_CONTEXT_ACTION_LIMIT = 50;
const AGENT_CONTEXT_WARNING_HIGH = '上下文占用约 %P%，接近上限（85%）：后续步骤会优先裁剪旧工具结果。';
const AGENT_CONTEXT_WARNING_CRITICAL = '上下文占用约 %P%，接近上限（98%）：请压缩对话或更换上下文窗口更大的模型。';
const AGENT_CONTEXT_UNKNOWN_NOTE = '未知窗口：模型未声明上下文窗口，无法计算占用百分比，仅显示估算 token 数与裁剪/落盘统计。';
const AGENT_CONTEXT_NO_BUDGET_NOTE = '本次运行没有上下文预算记录，仅显示落盘/裁剪统计。';
const AGENT_CONTEXT_EXTERNAL_NOTE = '外部引擎用量来自 thread 差分，与内置 Agent 的上下文估算口径不同；不显示内置上下文百分比。';

function agentUiEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
}

function agentUiIcon(className, extraClass) {
    const el = document.createElement('i');
    el.className = ['ph', className, extraClass].filter(Boolean).join(' ');
    el.setAttribute('aria-hidden', 'true');
    return el;
}

function agentUiSetText(el, value) {
    if (!el) return;
    const text = value == null ? '' : String(value);
    if (el.textContent !== text) el.textContent = text;
}

function agentUiSafeStringify(value) {
    try { return JSON.stringify(value, null, 2); } catch (_) { return String(value); }
}

function agentUiTrimPeriod(text) {
    return String(text == null ? '' : text).trim().replace(/[。.]+$/, '');
}

function agentUiWithPeriod(text) {
    const value = String(text == null ? '' : text).trim();
    if (!value) return '';
    return /[。.!！?？]$/.test(value) ? value : value + '。';
}

function agentUiFormatNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toLocaleString() : String(value == null ? '' : value);
}

// v2.5 C: context-pressure formatting (shared rules with Agent.statusText).
function agentUiContextPercent(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(100, Math.round(num)));
}

function agentUiContextLevel(budget) {
    if (!budget || typeof budget !== 'object' || budget.unknownWindow === true) return 'normal';
    const percent = Number(budget.percent);
    if (!Number.isFinite(percent)) return 'normal';
    if (percent >= 98) return 'bad';
    if (percent >= 85) return 'warn';
    return 'normal';
}

function agentUiContextStatusText(budget) {
    if (!budget || typeof budget !== 'object') return '';
    const knownWindow = budget.unknownWindow !== true && Number(budget.contextWindowTokens) > 0;
    const percent = agentUiContextPercent(budget.percent);
    let text = (knownWindow && percent != null) ? ('上下文 ~' + percent + '%') : '上下文 未知窗口';
    const trimmed = Math.max(0, Math.floor(Number(budget.oldResultsTrimmed) || 0)) +
        Math.max(0, Math.floor(Number(budget.prunedCount) || 0));
    if (trimmed > 0) text += ' · 已裁剪 ' + trimmed + ' 处旧结果';
    return text;
}

function agentUiIsAbsolutePath(value) {
    return typeof value === 'string' && (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/'));
}

function agentUiJoinPath(root, relative) {
    if (!root) return relative || '';
    if (!relative || relative === '.') return String(root);
    if (agentUiIsAbsolutePath(relative)) return String(relative);
    const rawRoot = String(root);
    const sep = rawRoot.includes('\\') ? '\\' : '/';
    const base = rawRoot.replace(/[\\/]+$/, '');
    const cleaned = String(relative).replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep);
    return base + sep + cleaned;
}

function agentUiRelativeTo(root, absolute) {
    if (!root || !absolute) return '';
    const normRoot = String(root).replace(/[\\/]+$/, '');
    const normAbs = String(absolute);
    if (normAbs.toLowerCase().startsWith(normRoot.toLowerCase())) {
        return normAbs.slice(normRoot.length).replace(/^[\\/]+/, '');
    }
    return '';
}

function agentUiCountDiffBlocks(diff) {
    if (!diff || !Array.isArray(diff.lines)) return 0;
    let blocks = 0;
    let inBlock = false;
    for (const line of diff.lines) {
        const changed = !!line && (line.type === 'add' || line.type === 'del');
        if (changed && !inBlock) { blocks++; inBlock = true; }
        else if (!changed) inBlock = false;
    }
    return blocks;
}

function agentUiFallbackCopy(text) {
    try {
        const area = document.createElement('textarea');
        area.value = String(text == null ? '' : text);
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        area.remove();
        return !!ok;
    } catch (_) {
        return false;
    }
}

function agentUiMarkCopied(button) {
    if (!button) return;
    if (button.dataset.copyOriginal == null) button.dataset.copyOriginal = button.textContent || '复制';
    button.textContent = '已复制';
    clearTimeout(button._agentCopyTimer);
    button._agentCopyTimer = setTimeout(() => {
        if (button.isConnected) button.textContent = button.dataset.copyOriginal || '复制';
    }, 1200);
}

function agentUiCopyText(text, button) {
    const value = String(text == null ? '' : text);
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(value).then(() => agentUiMarkCopied(button), () => {
                if (agentUiFallbackCopy(value)) agentUiMarkCopied(button);
            });
            return;
        }
    } catch (_) { /* fall through to execCommand */ }
    if (agentUiFallbackCopy(value)) agentUiMarkCopied(button);
}

const AgentUi = {
    STATUS_LABELS: AGENT_STATUS_LABELS,
    STATUS_ICONS: AGENT_STATUS_ICONS,
    RUN_STATUS_LABELS: Object.freeze({
        running: '运行中', completed: '已完成', max_steps: '已达步数上限',
        cancelled: '已停止', error: '执行出错', interrupted: '已中断',
        degraded: '已降级', needs_user: '已暂停'
    }),
    TOOL_META: AGENT_TOOL_META,

    _initialized: false,
    _wrappingSync: false,
    _approvalItems: new Map(),
    _dismissedApprovals: new Map(),
    _approvalModalOpen: false,
    _approvalReturnFocus: null,
    _approvalApiWarned: false,
    _runUiState: new Map(),
    _onDocKeydown: null,
    _onDocFocusIn: null,
    _recoveryDismissedCache: null,
    _recoveryCache: null,
    _recoveryFetchPromise: null,
    _recoveryFetchChatId: null,
    _recoveryFetchToken: 0,
    _recoveryBusy: new Set(),
    _recoveryRestoreBusy: new Set(),
    _recoveryErrors: new Map(),
    _approvalSeq: new Map(),
    _firstGuideDismissedCache: null,
    _placeholderOriginal: null,
    _permissionModalOpen: false,
    _permissionModalReturnFocus: null,
    _permissionPendingValue: null,

    // ------------------------------------------------------------------ init
    init() {
        if (this._initialized || typeof document === 'undefined') return;
        this._initialized = true;
        this.bindStaticUi();
        this.bindRecoveryUi();
        this.bindPhaseAUi();
        this.wrapGlobals();
        if (typeof window !== 'undefined' && window.api) {
            if (typeof window.api.onStreamEnd === 'function') {
                try { window.api.onStreamEnd(data => this.handleRequestFinished(data)); } catch (_) {}
            }
            if (typeof window.api.onStreamError === 'function') {
                try { window.api.onStreamError(data => this.handleRequestFinished(data)); } catch (_) {}
            }
        }
        this.syncInputHint();
        try { this.syncRecoveryBanner(); } catch (error) { console.error('syncRecoveryBanner failed:', error); }
    },

    bindStaticUi() {
        const modal = document.getElementById('agent-approval-modal');
        const stopBtn = document.getElementById('agent-approval-stop-btn');
        const list = document.getElementById('agent-approval-list');
        const panel = modal?.querySelector?.('.agent-approval-panel');
        if (panel) panel.setAttribute('tabindex', '-1');
        if (stopBtn) stopBtn.addEventListener('click', () => this.stopActiveRequest());
        if (modal) {
            // Clicking the backdrop must never close the approval dialog.
            modal.addEventListener('click', event => {
                if (event.target === modal) {
                    event.preventDefault();
                    event.stopPropagation();
                }
            });
        }
        if (list) {
            list.addEventListener('click', event => {
                const button = event.target?.closest?.('.agent-approval-allow, .agent-approval-deny, .agent-approval-remember');
                if (!button || button.disabled) return;
                const itemEl = button.closest('.agent-approval-item');
                const approvalId = itemEl?.dataset?.approvalId;
                const decision = button.dataset.decision;
                if (approvalId && button.dataset.remember === 'true') {
                    void this.submitApproval(approvalId, 'allow_once', button, undefined, true);
                } else if (approvalId && (decision === 'allow_once' || decision === 'deny')) {
                    void this.submitApproval(approvalId, decision, button);
                }
            });
        }
        const chooseBtn = document.getElementById('agent-input-choose-btn');
        if (chooseBtn) {
            chooseBtn.addEventListener('click', () => {
                if (typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy())) return;
                if (typeof Agent !== 'undefined' && typeof Agent.openWorkspaceModal === 'function') {
                    Agent.openWorkspaceModal();
                } else if (typeof showNotification === 'function') {
                    showNotification('当前版本不支持选择工作区。', 'warning');
                }
            });
        }
        const guideDismiss = document.getElementById('agent-first-guide-dismiss');
        if (guideDismiss) guideDismiss.addEventListener('click', () => this.markFirstGuideDismissed());
        const sendButton = document.getElementById('send-btn');
        if (sendButton) {
            sendButton.addEventListener('click', () => {
                const chat = this.currentChat();
                if (chat && !this.isFirstGuideDismissed()) this.markFirstGuideDismissed();
            });
        }
        this._onDocKeydown = event => this.handleModalKeydown(event);
        this._onDocFocusIn = event => {
            if (!this._approvalModalOpen) return;
            const modalEl = document.getElementById('agent-approval-modal');
            if (modalEl && !modalEl.contains(event.target)) this.focusFirstApprovalControl();
        };
    },

    bindRecoveryUi() {
        const banner = document.getElementById('agent-recovery-banner');
        if (!banner) return;
        const runIdFor = element => {
            const button = element && element.closest ? element.closest('button') : null;
            return String((button && button.dataset.runId) || banner.dataset.runId || '');
        };
        const dismissBtn = document.getElementById('agent-recovery-dismiss');
        if (dismissBtn) {
            dismissBtn.addEventListener('click', () => this.dismissRecoveryRun(runIdFor(dismissBtn)));
        }
        // Continue / restore / view are intentionally not bound here: the
        // client integration (events.js -> Agent.continueRun/restoreRunAsMessage/
        // openRunRecord) owns those actions. This module exposes
        // setRecoveryBusy() / showRecoveryError() / hideRecovery() and the
        // openRunRecord() alias used by Agent.openRunRecord.
    },

    bindPhaseAUi() {
        const select = document.getElementById('agent-permission-mode');
        if (select) select.addEventListener('change', () => this.onPermissionSelectChange(select.value));
        const revert = document.getElementById('agent-full-auto-banner-revert');
        if (revert) revert.addEventListener('click', () => this.revertFullAuto());
        const confirm = document.getElementById('agent-full-auto-confirm');
        if (confirm) confirm.addEventListener('click', () => this.confirmFullAuto());
        const cancel = document.getElementById('agent-full-auto-cancel');
        if (cancel) cancel.addEventListener('click', () => this.closeFullAutoModal());
        const modal = document.getElementById('agent-full-auto-modal');
        if (modal) modal.addEventListener('click', event => { if (event.target === modal) this.closeFullAutoModal(); });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && this._permissionModalOpen) {
                event.preventDefault();
                this.closeFullAutoModal();
            }
        });
    },

    wrapGlobals() {
        const global = typeof window !== 'undefined' ? window : globalThis;
        if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function' && !Agent.syncHeader.__agentUiWrapped) {
            const originalSync = Agent.syncHeader;
            const wrapped = function (...args) {
                if (AgentUi._wrappingSync) return originalSync.apply(this, args);
                AgentUi._wrappingSync = true;
                try {
                    const result = originalSync.apply(this, args);
                    try { AgentUi.syncInputHint(); } catch (_) {}
                    try { AgentUi.syncRecoveryBanner(); } catch (_) {}
                    try { if (typeof syncExternalFallback === 'function') syncExternalFallback(); } catch (_) {}
                    return result;
                } finally {
                    AgentUi._wrappingSync = false;
                }
            };
            wrapped.__agentUiWrapped = true;
            Agent.syncHeader = wrapped;
        }
        if (typeof global.stopChatRequests === 'function' && !global.stopChatRequests.__agentUiWrapped) {
            const originalStop = global.stopChatRequests;
            const wrapped = function (...args) {
                try { AgentUi.closeAllApprovals({ focus: false }); } catch (_) {}
                return originalStop.apply(this, args);
            };
            wrapped.__agentUiWrapped = true;
            global.stopChatRequests = wrapped;
        }
        if (typeof global.updateActiveRequestStatus === 'function' && !global.updateActiveRequestStatus.__agentUiWrapped) {
            const originalStatus = global.updateActiveRequestStatus;
            const wrapped = function (request) {
                if (request) {
                    try {
                        if (AgentUi.renderAgentStatus(request)) return;
                    } catch (_) { /* fall through to the original text renderer */ }
                }
                return originalStatus.apply(this, arguments);
            };
            wrapped.__agentUiWrapped = true;
            global.updateActiveRequestStatus = wrapped;
        }
    },

    renderAgentStatus(request) {
        if (!request || !request.contentDiv) return false;
        const node = request.contentDiv.querySelector?.('.request-status');
        if (!node) return false;
        const agent = request.agentState || {};
        const isExternal = !!(agent.backend && agent.backend !== 'builtin');
        const rawMaxSteps = Number(agent.maxSteps);
        const maxSteps = Number.isFinite(rawMaxSteps) && rawMaxSteps > 0 ? Math.max(1, rawMaxSteps) : 0;
        const step = maxSteps > 0 ? Math.min(Math.max(1, Number(agent.currentStep) || 1), maxSteps) : Math.max(1, Number(agent.currentStep) || 1);
        const elapsed = Math.max(0, Date.now() - Number(request.startedAt || Date.now()));
        const idle = Math.max(0, Date.now() - Number(request.lastActivityAt || Date.now()));
        const first = request.firstTokenLatency == null
            ? '等待首个回复片段'
            : '首个回复片段 ' + (request.firstTokenLatency / 1000).toFixed(1) + 's';
        const toolCalls = agent.toolCalls && typeof agent.toolCalls === 'object' ? agent.toolCalls : {};
        const order = Array.isArray(agent.toolOrder) ? agent.toolOrder : [];
        const calls = order.map(id => toolCalls[id]).filter(Boolean);
        const awaiting = calls.filter(call => call.status === 'awaiting_approval');
        const runningCalls = calls.filter(call => call.status === 'running' || call.status === 'pending');
        const finalStatuses = new Set(['ok', 'error', 'denied', 'timeout', 'cancelled', 'skipped', 'unknown', 'interrupted', 'expired']);
        // v2.4 C: subagent status line (spec §2.4 priority 3/4).
        const subagents = Array.isArray(agent.subagents) ? agent.subagents : [];
        const awaitingSubagents = subagents.filter(item => item && item.status === 'awaiting_approval');
        const activeSubagents = subagents.filter(item => item && (item.status === 'running' || item.status === 'pending'));
        let phaseCore = '';
        if (agent.paused) {
            phaseCore = '任务已暂停，等待你的决定';
        } else if (awaiting.length) {
            const firstAwaiting = awaiting[0];
            const approval = Object.values(agent.approvals || {}).find(item => item && item.callId === firstAwaiting.callId) || {};
            const toolName = (approval && approval.title) ||
                (AGENT_TOOL_META[firstAwaiting.tool] && AGENT_TOOL_META[firstAwaiting.tool].title) ||
                firstAwaiting.title || firstAwaiting.tool || '工具';
            phaseCore = '等待确认：' + toolName + (awaiting.length > 1 ? '（共 ' + awaiting.length + ' 项）' : '');
        } else if (awaitingSubagents.length) {
            const firstSub = awaitingSubagents[0];
            phaseCore = '等待审批（子 Agent「' + (firstSub.name || '子 Agent') + '」' +
                (awaitingSubagents.length > 1 ? ' 等 ' + awaitingSubagents.length + ' 个' : '') + '）';
        } else if (activeSubagents.length) {
            const runningCount = subagents.filter(item => item && ['running', 'pending', 'awaiting_approval'].includes(item.status)).length;
            const limit = Number(agent.subagentMaxConcurrent) > 0 ? Math.floor(Number(agent.subagentMaxConcurrent)) : null;
            phaseCore = '正在等待子 Agent（' + runningCount + (limit ? '/' + limit : '') + ' 运行中）';
        } else if (runningCalls.length) {
            const finished = calls.filter(call => finalStatuses.has(call.status)).length;
            phaseCore = '正在执行工具 (' + finished + '/' + calls.length + ')';
        } else {
            const phase = String(request.phase || '');
            if (phase === '正在准备') phaseCore = '正在准备 Agent 任务';
            else if (!phase || phase === '正在等待响应' || phase === '等待首个回复片段' || phase === '正在请求模型') phaseCore = '正在等待模型响应';
            else if (phase === '正在生成') phaseCore = '正在生成';
            else if (phase === '正在思考') phaseCore = '正在思考';
            else if (phase === '正在执行工具') phaseCore = '正在执行工具';
            else if (phase === '等待审批') phaseCore = '等待确认';
            else if (phase === '正在等待下一步') phaseCore = '正在等待下一步';
            else phaseCore = phase;
        }
        const modelWaitPhase = phaseCore === '正在等待模型响应' || phaseCore === '正在生成' || phaseCore === '正在思考';
        let waiting = false;
        if (modelWaitPhase && idle >= 15000) {
            waiting = true;
            phaseCore = '等待服务端继续回复（' + Math.floor(idle / 1000) + 's 未收到新片段，可停止）';
        }
        const externalLabel = (typeof externalBackendName === 'function' && request.agentState && request.agentState.backend)
            ? externalBackendName(request.agentState.backend) : 'Codex';
        const stepLabel = maxSteps > 0 ? '步骤 ' + step + '/' + maxSteps : '步骤 ' + step;
        const phaseText = isExternal ? (externalLabel + ' · ' + (phaseCore || '正在执行')) : (stepLabel + ' · ' + phaseCore);
        const contextText = isExternal ? '' : agentUiContextStatusText(agent.contextBudget);
        const received = (request.content && request.content.length ? request.content.length : 0) +
            (request.reasoning && request.reasoning.length ? request.reasoning.length : 0);
        const metricsText = ' · ' + first + ' · 总耗时 ' + (elapsed / 1000).toFixed(1) + 's · 已接收 ' +
            received.toLocaleString() + ' 字符';
        let phaseEl = node.querySelector('.request-status-phase');
        let metricsEl = node.querySelector('.request-status-metrics');
        if (!phaseEl || !metricsEl) {
            node.textContent = '';
            phaseEl = agentUiEl('span', 'request-status-phase');
            phaseEl.setAttribute('role', 'status');
            phaseEl.setAttribute('aria-live', 'polite');
            phaseEl.setAttribute('aria-atomic', 'true');
            metricsEl = agentUiEl('span', 'request-status-metrics');
            metricsEl.setAttribute('aria-hidden', 'true');
            node.append(phaseEl, metricsEl);
        }
        node.setAttribute('data-agent-status', 'true');
        if (contextText) {
            const budget = agent.contextBudget || {};
            const level = agentUiContextLevel(budget);
            const knownWindow = Number(budget.contextWindowTokens) > 0;
            const detail = '估算输入 ' + agentUiFormatNumber(budget.estimatedInput || 0) +
                ' · 输出预留 ' + agentUiFormatNumber(budget.outputReserve || 0) +
                ' · 窗口 ' + (knownWindow ? agentUiFormatNumber(budget.contextWindowTokens) : '未知') +
                ' · 剩余 ' + (budget.remaining != null ? agentUiFormatNumber(budget.remaining) : '—') +
                (level === 'bad' ? ' · 接近上限（98%）' : (level === 'warn' ? ' · 接近上限（85%）' : ''));
            phaseEl.textContent = '';
            phaseEl.appendChild(document.createTextNode(phaseText + ' · '));
            const contextEl = agentUiEl('span', 'request-status-context', contextText);
            contextEl.dataset.level = level;
            contextEl.title = detail;
            phaseEl.appendChild(contextEl);
            node.title = detail;
        } else {
            agentUiSetText(phaseEl, phaseText);
            if (typeof node.removeAttribute === 'function') node.removeAttribute('title');
            else node.title = '';
        }
        agentUiSetText(metricsEl, metricsText);
        node.classList.toggle('waiting', waiting);
        return true;
    },

    // -------------------------------------------------------------- header/input
    currentChat() {
        return (state.chats || []).find(chat => chat.id === state.currentChatId) || null;
    },

    getWorkspaceForChat(chat) {
        if (!chat || !chat.workspaceId) return null;
        try {
            if (typeof Agent !== 'undefined' && typeof Agent.getWorkspace === 'function') {
                const found = Agent.getWorkspace(chat.workspaceId);
                if (found) return found;
            }
        } catch (_) {}
        return (state.agentWorkspaces || []).find(ws => ws && ws.id === chat.workspaceId) || null;
    },

    syncInputHint() {
        const hint = document.getElementById('agent-input-hint');
        const textEl = document.getElementById('agent-input-hint-text');
        const chooseBtn = document.getElementById('agent-input-choose-btn');
        const skipBtn = document.getElementById('agent-input-skip-btn');
        const useDefaultBtn = document.getElementById('agent-input-use-default-btn');
        const chat = this.currentChat();
        const workspace = this.getWorkspaceForChat(chat);
        const cachePopulated = Array.isArray(state.agentWorkspaces) && state.agentWorkspaces.length > 0;
        const hasExplicit = !!(chat && chat.workspaceId);
        const validWorkspace = !!workspace || (!cachePopulated && hasExplicit);
        const skipped = !!(chat && chat.workspaceSkipped === true);
        const invalid = !!chat && hasExplicit && !validWorkspace;
        const needHint = !!chat && !chat.legacyComparison && !validWorkspace;
        if (hint) {
            hint.hidden = !needHint;
            hint.style.display = needHint ? 'flex' : 'none';
            if (needHint) hint.dataset.state = skipped ? 'skipped' : (invalid ? 'invalid' : 'unassigned');
        }
        if (needHint) {
            const copy = skipped
                ? '此对话尚未选择工作区（旧「仅对话」记录）。'
                : (invalid ? '原工作区已失效，请重新选择工作区。' : '此对话尚未选择工作区。');
            agentUiSetText(textEl, copy);
        }
        const busy = typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy());
        if (useDefaultBtn) {
            useDefaultBtn.hidden = !needHint;
            useDefaultBtn.disabled = busy;
        }
        if (chooseBtn) {
            chooseBtn.hidden = !needHint;
            chooseBtn.disabled = busy;
            chooseBtn.title = busy ? 'Agent 正在执行，结束后才能更换工作区。' : '选择其他工作区…';
        }
        if (skipBtn) {
            skipBtn.hidden = !(needHint && skipped);
            skipBtn.disabled = busy;
        }
        this.syncAgentEntryUi();
        try { this.syncPermissionUi(); } catch (error) { console.error('syncPermissionUi failed:', error); }
    },

    isFirstGuideDismissed() {
        if (this._firstGuideDismissedCache != null) return this._firstGuideDismissedCache;
        let dismissed = false;
        try {
            dismissed = typeof localStorage !== 'undefined' &&
                localStorage.getItem(AGENT_FIRST_GUIDE_STORAGE_KEY) === '1';
        } catch (_) { /* storage unavailable */ }
        this._firstGuideDismissedCache = dismissed;
        return dismissed;
    },

    markFirstGuideDismissed() {
        this._firstGuideDismissedCache = true;
        try {
            if (typeof localStorage !== 'undefined') localStorage.setItem(AGENT_FIRST_GUIDE_STORAGE_KEY, '1');
        } catch (_) { /* session-only */ }
        this.syncAgentEntryUi();
    },

    // P0-1: the in-input "Agent 模式" entry plus the one-time first-use guide.
    syncAgentEntryUi() {
        const chat = this.currentChat();
        const permission = document.getElementById('agent-permission-hint');
        const guide = document.getElementById('agent-first-guide');
        const guideVisible = !!chat && !chat.legacyComparison && !this.isFirstGuideDismissed();
        if (guide) guide.hidden = !guideVisible;
        // Keep the element for aria-describedby/screen readers, hidden visually
        // to avoid repeating the placeholder and the top permission dropdown.
        if (permission) permission.hidden = true;
        const input = document.getElementById('message-input');
        if (input) {
            if (this._placeholderOriginal == null) this._placeholderOriginal = input.getAttribute('placeholder') || '';
            const placeholder = chat
                ? '描述你要做的事…'
                : this._placeholderOriginal;
            if (input.getAttribute('placeholder') !== placeholder) input.setAttribute('placeholder', placeholder);
        }
    },

    // ------------------------------------------ v2 Phase A: permissions / workspace
    getChatPermissionMode(chat) {
        if (typeof Agent !== 'undefined' && typeof Agent.getPermissionMode === 'function') {
            return Agent.getPermissionMode(chat);
        }
        // PB-B1: only the current chat's own grade; no cross-chat global fallback.
        const value = chat && typeof chat.permissionMode === 'string' ? chat.permissionMode : '';
        return value === 'readonly' || value === 'full-auto' ? value : 'standard';
    },

    // Per-chat session view owned by Agent.setPermissionMode; fall back to a
    // local chat write only when Agent is unavailable.
    setChatPermissionMode(chat, value) {
        if (!chat) return { ok: true, permissionMode: value };
        if (typeof Agent !== 'undefined' && typeof Agent.setPermissionMode === 'function') {
            return Agent.setPermissionMode(value, chat);
        }
        chat.permissionMode = value;
        try { if (typeof saveChats === 'function') saveChats(); } catch (_) {}
        return { ok: true, permissionMode: value };
    },

    // Hooks Agent calls after changing the session permission mode / workspace.
    syncPermissionModeUi() { return this.syncPermissionUi(); },

    syncWorkspaceUi() { return this.syncInputHint(); },

    syncPermissionUi() {
        const chat = this.currentChat();
        const control = document.getElementById('agent-permission-control');
        if (control) control.hidden = !chat || !!chat.legacyComparison;
        const select = document.getElementById('agent-permission-mode');
        const banner = document.getElementById('agent-full-auto-banner');
        const chatArea = document.querySelector('.chat-area');
        if (!chat) {
            if (banner) banner.hidden = true;
            if (typeof this.syncPermissionMenuUi === 'function') this.syncPermissionMenuUi();
            return;
        }
        let mode = this.getChatPermissionMode(chat);
        const hasWorkspace = !!this.getWorkspaceForChat(chat) ||
            (!!chat.workspaceId && Array.isArray(state.agentWorkspaces) && state.agentWorkspaces.length === 0);
        if (mode === 'full-auto' && !hasWorkspace) {
            this.setChatPermissionMode(chat, 'standard');
            if (typeof Agent !== 'undefined' && typeof Agent.clearPermissionMode === 'function') {
                try { void Agent.clearPermissionMode(chat.id); } catch (_) {}
            }
            mode = 'standard';
        }
        // v2.2 M1: external engines never run full-auto and (until the M2
        // approval bridge is verified) only expose readonly; clamp the view.
        const externalBackend = !!(chat && typeof isExternalBackendId === 'function' && isExternalBackendId(chat.backend));
        if (externalBackend && mode !== 'readonly') {
            // R11: explain the automatic downgrade (once per chat) instead of
            // silently changing the grade. Clear the authoritative grant first
            // (clearPermissionMode resets the local view to standard), then pin
            // the view to readonly.
            if (!(this._externalReadonlyNotified instanceof Set)) this._externalReadonlyNotified = new Set();
            const notified = this._externalReadonlyNotified.has(chat.id);
            if (typeof Agent !== 'undefined' && typeof Agent.clearPermissionMode === 'function') {
                try { void Agent.clearPermissionMode(chat.id); } catch (_) {}
            }
            this.setChatPermissionMode(chat, 'readonly');
            mode = 'readonly';
            if (!notified) {
                this._externalReadonlyNotified.add(chat.id);
                if (typeof showNotification === 'function') {
                    showNotification('外部引擎仅开放只读权限，已自动切换为只读（全自动/标准不可用）。', 'warning', 5000);
                }
            }
        }
        if (select) {
            if (select.value !== mode) select.value = mode;
            const fullOption = select.querySelector('option[value="full-auto"]');
            const standardOption = select.querySelector('option[value="standard"]');
            if (fullOption) {
                fullOption.disabled = !hasWorkspace || externalBackend;
                fullOption.textContent = externalBackend
                    ? '全自动（外部引擎不支持）'
                    : (hasWorkspace ? '全自动' : '全自动（需先选工作区）');
            }
            if (standardOption) {
                standardOption.disabled = externalBackend;
                standardOption.textContent = externalBackend ? '标准（外部引擎待验证）' : '标准（默认）';
            }
            select.setAttribute('aria-label', 'Agent 权限档位：' + (mode === 'readonly' ? '只读' : mode === 'full-auto' ? '全自动' : '标准（默认）'));
            select.title = externalBackend
                ? '外部引擎当前仅开放只读权限（标准档需审批桥，待验证）'
                : (hasWorkspace ? '' : '未选择工作区时不能使用全自动');
        }
        // 权限已确认开启后不再常驻黄色提醒；当前档位由底部权限胶囊按钮展示。
        if (banner) banner.hidden = true;
        if (chatArea) chatArea.dataset.permissionMode = mode;
        // v2.2 UI review: one-line explanation follows the active grade (and
        // the external engine's readonly-only clamp), per UI spec §4.1/§4.2.
        const hint = document.getElementById('agent-permission-hint');
        if (hint) {
            hint.dataset.permissionMode = mode;
            hint.textContent = externalBackend
                ? '外部引擎仅开放只读权限（标准/全自动不可用）；不保证限制读取范围（工作区外文件可能被读取）。'
                : (mode === 'readonly'
                    ? '只读：只读工具（读文件、列目录、搜索、抓网页）自动执行；写文件、执行命令直接拒绝，不弹审批。'
                    : (mode === 'full-auto'
                        ? '全自动：本会话内写文件、改文件、执行命令与 MCP 工具不再逐次确认（工作区写入沙箱，仅限制工作区写入；读取与网络不受限，不是完整沙箱）；无回滚；切换对话保留本对话档位，重启/重载后失效。'
                        : '标准：读文件、搜索与纯只读命令（查日期、列目录、读文件等）自动执行；写文件、其他命令、MCP 工具会先问你（可选“本次对话不再询问”）。'));
        }
        this.ensurePermissionMenuUi();
        this.syncPermissionMenuUi();
    },

    permissionMenuMeta(mode) {
        if (mode === 'readonly') return {
            label: '仅可查看', icon: 'ph-shield',
            tip: '仅可查看（只读）：只读文件/搜索/抓取工具自动执行，写入与命令直接拒绝'
        };
        if (mode === 'full-auto') return {
            label: '完全权限', icon: 'ph-shield-warning',
            tip: '完全权限（全自动）：写文件、改文件、执行命令与 MCP 工具不再逐次确认（沙箱提权与子智能体委派仍会询问）；本会话内有效'
        };
        return {
            label: '工作区内修改', icon: 'ph-shield-check',
            tip: '工作区内修改（标准）：读文件与纯只读命令自动执行，写入和非只读命令按规则确认'
        };
    },

    ensurePermissionMenuUi() {
        if (this._permissionMenuEventsBound) return;
        const control = document.getElementById('agent-permission-control');
        const trigger = document.getElementById('agent-permission-trigger');
        const menu = document.getElementById('agent-permission-menu');
        const select = document.getElementById('agent-permission-mode');
        if (!control || !trigger || !menu || !select) return;
        this._permissionMenuEventsBound = true;

        trigger.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            this.setPermissionMenuOpen(menu.hidden);
        });
        menu.addEventListener('click', event => {
            const opt = event.target && event.target.closest ? event.target.closest('.agent-permission-option') : null;
            if (!opt) return;
            event.preventDefault();
            event.stopPropagation();
            if (opt.disabled) return;
            const mode = opt.dataset.mode;
            this.setPermissionMenuOpen(false);
            const sel = document.getElementById('agent-permission-mode');
            if (sel) {
                sel.value = mode;
                sel.dispatchEvent(new Event('change', { bubbles: true }));
            }
            this.syncPermissionMenuUi();
            setTimeout(() => this.syncPermissionMenuUi(), 0);
        });
        document.addEventListener('click', event => {
            if (menu.hidden) return;
            if (!control.contains(event.target)) this.setPermissionMenuOpen(false);
        });
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || menu.hidden) return;
            event.preventDefault();
            event.stopPropagation();
            this.setPermissionMenuOpen(false);
        }, true);
        // Sync pill after programmatic select changes as well (tests/restore paths).
        select.addEventListener('change', () => {
            setTimeout(() => this.syncPermissionMenuUi(), 0);
        });
    },

    setPermissionMenuOpen(open) {
        const menu = document.getElementById('agent-permission-menu');
        const trigger = document.getElementById('agent-permission-trigger');
        if (!menu || !trigger) return;
        this.ensurePermissionMenuUi();
        if (open) this.syncPermissionMenuUi();
        menu.hidden = !open;
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        const caret = trigger.querySelector('.agent-permission-trigger-caret');
        if (caret) caret.className = 'ph ' + (open ? 'ph-caret-up' : 'ph-caret-down') + ' agent-permission-trigger-caret';
    },

    syncPermissionMenuUi() {
        const control = document.getElementById('agent-permission-control');
        const trigger = document.getElementById('agent-permission-trigger');
        const menu = document.getElementById('agent-permission-menu');
        const select = document.getElementById('agent-permission-mode');
        if (!trigger || !menu || !select) return;
        this.ensurePermissionMenuUi();
        const chat = typeof this.currentChat === 'function' ? this.currentChat() : null;
        const rawMode = chat ? this.getChatPermissionMode(chat) : (select.value || 'standard');
        const mode = rawMode === 'readonly' || rawMode === 'full-auto' ? rawMode : 'standard';
        const meta = this.permissionMenuMeta(mode);
        const labelEl = document.getElementById('agent-permission-trigger-label');
        if (labelEl) labelEl.textContent = meta.label;
        const icon = trigger.querySelector('.agent-permission-trigger-icon');
        if (icon) icon.className = 'ph ' + meta.icon + ' agent-permission-trigger-icon';
        trigger.dataset.mode = mode;
        trigger.title = meta.tip;
        if (control && control.hidden && !menu.hidden) {
            menu.hidden = true;
            trigger.setAttribute('aria-expanded', 'false');
        }
        menu.querySelectorAll('.agent-permission-option').forEach(opt => {
            const optMode = opt.dataset.mode;
            const active = optMode === mode;
            opt.classList.toggle('active', active);
            opt.setAttribute('aria-checked', active ? 'true' : 'false');
            const check = opt.querySelector('.agent-permission-check');
            if (check) check.hidden = !active;
            const optionEl = select.querySelector('option[value="' + optMode + '"]');
            const disabled = !!(optionEl && optionEl.disabled);
            opt.disabled = disabled;
            opt.classList.toggle('disabled', disabled);
            opt.title = optMode === 'readonly' ? this.permissionMenuMeta('readonly').tip
                : (optMode === 'full-auto' ? (optionEl ? optionEl.textContent : '') : (optionEl ? optionEl.textContent : ''));
        });
    },

    onPermissionSelectChange(value) {
        const chat = this.currentChat();
        const select = document.getElementById('agent-permission-mode');
        if (!chat) return;
        const current = this.getChatPermissionMode(chat);
        if (value === current) return;
        if (value !== 'readonly' && value !== 'standard' && value !== 'full-auto') {
            if (select) select.value = current;
            return;
        }
        if (value === 'full-auto') {
            if (!this.getWorkspaceForChat(chat)) {
                if (select) select.value = current;
                if (typeof showNotification === 'function') {
                    showNotification('未选择工作区，无法启用全自动。请先选择工作区。', 'warning', 5000);
                }
                return;
            }
            this._permissionPendingValue = 'full-auto';
            // 只走一次确认：直接由主进程确认窗口询问一次，不再先弹页内弹窗再弹主进程弹窗。
            this.confirmFullAuto();
            return;
        }
        // PA-B1: the authoritative grade lives in the main process. The local
        // view updates immediately; Agent.mirrorPermissionGrade mirrors the
        // change and rolls the view back to standard if the main process (or
        // the native confirmation) refuses. A missing IPC keeps local-only use.
        this.setChatPermissionMode(chat, value);
        this.syncPermissionUi();
        if (typeof showNotification === 'function') {
            showNotification(value === 'readonly'
                ? '已切换为只读：写文件和执行命令会被直接拒绝，不会弹出审批。'
                : '已切换为标准：写文件、执行命令会先请你确认。', 'info', 4000);
        }
        const mirror = (typeof Agent !== 'undefined' && typeof Agent.mirrorPermissionGrade === 'function')
            ? Agent.mirrorPermissionGrade(value, chat) : null;
        if (mirror && typeof mirror.then === 'function') {
            mirror.then(outcome => {
                if (outcome && outcome.ok !== true && outcome.code !== 'ipc_unavailable') this.syncPermissionUi();
            });
        }
    },

    openFullAutoModal() {
        const modal = document.getElementById('agent-full-auto-modal');
        if (!modal) return;
        this._permissionModalReturnFocus = (document.activeElement && document.activeElement !== document.body) ? document.activeElement : null;
        this._permissionModalOpen = true;
        modal.hidden = false;
        // PB-A3: pull the same main-process confirmation facts used by the
        // native dialog so both surfaces always say the same thing.
        const api = typeof window !== 'undefined' ? window.api : null;
        if (api && typeof api.getPermissionModeConfirmation === 'function') {
            try {
                Promise.resolve(api.getPermissionModeConfirmation()).then(info => {
                    if (!info || info.ok === false) return;
                    this.applyFullAutoConfirmationCopy(info);
                }).catch(() => { /* static fallback copy remains */ });
            } catch (_) { /* static fallback copy remains */ }
        }
        const cancel = document.getElementById('agent-full-auto-cancel');
        if (cancel && typeof cancel.focus === 'function') setTimeout(() => { try { cancel.focus(); } catch (_) {} }, 0);
    },

    applyFullAutoConfirmationCopy(info) {
        if (!info || typeof info !== 'object') return;
        const title = document.getElementById('agent-full-auto-title');
        const desc = document.getElementById('agent-full-auto-desc');
        const list = document.getElementById('agent-full-auto-facts');
        if (title && info.title) agentUiSetText(title, String(info.title));
        if (desc && info.message) agentUiSetText(desc, String(info.message));
        if (list && Array.isArray(info.facts)) {
            list.textContent = '';
            for (const fact of info.facts) {
                if (typeof fact !== 'string' || !fact) continue;
                const item = document.createElement('li');
                item.textContent = fact;
                list.appendChild(item);
            }
        }
        const confirmBtn = document.getElementById('agent-full-auto-confirm');
        const cancelBtn = document.getElementById('agent-full-auto-cancel');
        if (confirmBtn && info.confirmLabel) confirmBtn.textContent = String(info.confirmLabel);
        if (cancelBtn && info.cancelLabel) cancelBtn.textContent = String(info.cancelLabel);
    },

    closeFullAutoModal() {
        const modal = document.getElementById('agent-full-auto-modal');
        if (modal) modal.hidden = true;
        const wasOpen = this._permissionModalOpen;
        this._permissionModalOpen = false;
        this._permissionPendingValue = null;
        const select = document.getElementById('agent-permission-mode');
        const chat = this.currentChat();
        if (select && chat) select.value = this.getChatPermissionMode(chat);
        if (wasOpen) {
            const previous = this._permissionModalReturnFocus;
            this._permissionModalReturnFocus = null;
            if (this.canFocus(previous)) previous.focus();
        }
    },

    confirmFullAuto() {
        const chat = this.currentChat();
        const modal = document.getElementById('agent-full-auto-modal');
        this._permissionModalOpen = false;
        this._permissionPendingValue = null;
        if (modal) modal.hidden = true;
        this._permissionModalReturnFocus = null;
        if (this._fullAutoConfirmPromise && this._fullAutoConfirmChatId === (chat && chat.id)) {
            return this._fullAutoConfirmPromise;
        }
        if (chat) {
            this.setChatPermissionMode(chat, 'full-auto');
            this.syncPermissionUi();
            const mirror = (typeof Agent !== 'undefined' && typeof Agent.mirrorPermissionGrade === 'function')
                ? Agent.mirrorPermissionGrade('full-auto', chat) : null;
            if (mirror && typeof mirror.then === 'function') {
                const p = mirror.then(outcome => {
                    if (!outcome || outcome.ok !== true) {
                        this.syncPermissionUi();
                        return outcome || { ok: false };
                    }
                    if (typeof showNotification === 'function') {
                        showNotification('已开启全自动权限（仅本会话有效）', 'info', 3000);
                    }
                    return outcome;
                }, error => {
                    this.syncPermissionUi();
                    return { ok: false, code: 'error', error: String(error && error.message || error) };
                });
                this._fullAutoConfirmPromise = p;
                this._fullAutoConfirmChatId = chat.id;
                const clear = () => {
                    if (this._fullAutoConfirmPromise === p) { this._fullAutoConfirmPromise = null; this._fullAutoConfirmChatId = null; }
                };
                p.then(clear, clear);
                return p;
            }
        }
        this.syncPermissionUi();
        return Promise.resolve({ ok: false, code: chat ? 'mirror_unavailable' : 'no_chat' });
    },

    revertFullAuto() {
        const chat = this.currentChat();
        if (!chat) return;
        // Local view reverts immediately; the authoritative grade follows.
        this.setChatPermissionMode(chat, 'standard');
        this.syncPermissionUi();
        const mirror = (typeof Agent !== 'undefined' && typeof Agent.mirrorPermissionGrade === 'function')
            ? Agent.mirrorPermissionGrade('standard', chat) : null;
        if (typeof showNotification === 'function') showNotification('已切回标准：写文件、执行命令会先请你确认。', 'info', 4000);
        if (mirror && typeof mirror.then === 'function') {
            mirror.then(outcome => {
                if (outcome && outcome.ok !== true && outcome.code !== 'ipc_unavailable' && typeof showNotification === 'function') {
                    showNotification('切回标准未生效：' + (outcome.error || '主进程未接受该切换'), 'warning', 4500);
                }
            });
        }
    },

    // ------------------------------------------------------------- run state UI
    rememberProcessOpen(runId, open) {
        if (!runId) return;
        const state = this.ensureRunUiState(runId);
        state.processOpen = !!open;
    },

    rememberCardOpen(runId, callId, open) {
        if (!runId || !callId) return;
        const state = this.ensureRunUiState(runId);
        state.cardOpen[callId] = !!open;
    },

    ensureRunUiState(runId) {
        let saved = this._runUiState.get(runId);
        if (!saved) { saved = { processOpen: undefined, cardOpen: {} }; this._runUiState.set(runId, saved); }
        return saved;
    },

    normalizeRunStatus(status) {
        const raw = String(status || 'completed');
        if (raw === 'paused') return 'needs_user';
        return Object.prototype.hasOwnProperty.call(AGENT_RUN_META, raw) ? raw : 'completed';
    },

    formatDuration(ms) {
        const value = Number(ms);
        if (!Number.isFinite(value) || value < 0) return '';
        if (value < 1000) return value + 'ms';
        return (value / 1000).toFixed(1) + 's';
    },

    toolMeta(call = {}) {
        const tool = call.tool || '';
        const source = call.source || 'builtin';
        const meta = AGENT_TOOL_META[tool];
        let title;
        if (source === 'external') title = call.title || tool || '外部工具';
        else if (source === 'mcp') title = call.title || tool || 'MCP 工具';
        else title = (meta && meta.title) || call.title || tool || '工具';
        const icon = (meta && meta.icon) || (source === 'mcp' ? 'ph-plugs' : 'ph-wrench');
        return { title, icon };
    },

    formatTarget(call = {}) {
        const tool = call.tool || '';
        const target = call.target && typeof call.target === 'object' ? call.target : {};
        const args = call.argsSummary && typeof call.argsSummary === 'object'
            ? call.argsSummary
            : (call.args && typeof call.args === 'object' ? call.args : {});
        if (tool === 'grep') {
            const pattern = target.pattern || args.pattern || '';
            let path = target.relative || target.path || args.path || '.';
            if (path === '.') path = '工作区根目录';
            const patternText = pattern ? String(pattern).slice(0, 40) : '搜索';
            return patternText + (path ? ' · ' + path : '');
        }
        if (tool === 'list_dir' || tool === 'read_file') {
            let value = target.relative || target.path || args.path || '.';
            if (value === '.') value = '工作区根目录';
            if (tool === 'read_file' && args.start_line != null && Number(args.start_line) > 1) {
                value += ':' + args.start_line + (args.end_line != null ? '-' + args.end_line : '-');
            }
            return value;
        }
        if (tool === 'write_file' || tool === 'edit_file') {
            return target.relative || target.relativePath || target.path || args.path || '';
        }
        if (tool === 'run_command') {
            const command = String(target.command ?? args.command ?? '');
            const line = command.split(/\r?\n/)[0] || '';
            return line.length > 160 ? line.slice(0, 160) + '…' : line;
        }
        if (tool === 'fetch_url') {
            const raw = String(target.url ?? args.url ?? '');
            if (!raw) return '';
            try {
                const url = new URL(raw);
                return url.host + (url.pathname && url.pathname !== '/' ? url.pathname : '');
            } catch (_) {
                return raw.length > 160 ? raw.slice(0, 160) + '…' : raw;
            }
        }
        if (target.server) return String(target.server) + ' / ' + String(target.tool || call.tool || '');
        // v2.4 B: delegation tools show the target subagent (name / to).
        if (tool === 'subagent' || tool === 'interrupt_agent') {
            return String(target.name || args.name || '').slice(0, 80);
        }
        if (tool === 'send_message') {
            return String(target.to || args.to || '').slice(0, 80);
        }
        if (tool === 'skill') {
            return String(target.name || args.name || '').slice(0, 80);
        }
        if (tool === 'read_spill') {
            const id = String(target.id || args.id || '').slice(0, 64);
            const offset = args.offset != null ? Number(args.offset) : 0;
            const limit = args.limit != null ? Number(args.limit) : 4000;
            return id + ((args.offset != null || args.limit != null) ? ' · 第 ' + offset + '–' + (offset + limit) + ' 字符' : '');
        }
        if (typeof target.relative === 'string' || typeof target.path === 'string') return target.relative || target.path;
        if (typeof target.command === 'string') return target.command.split(/\r?\n/)[0].slice(0, 160);
        if (typeof target.url === 'string') return target.url;
        return '';
    },

    formatTargetTitle(call = {}) {
        const tool = call.tool || '';
        const target = call.target && typeof call.target === 'object' ? call.target : {};
        const args = call.argsSummary && typeof call.argsSummary === 'object'
            ? call.argsSummary
            : (call.args && typeof call.args === 'object' ? call.args : {});
        if (tool === 'run_command') return String(target.command ?? args.command ?? '').slice(0, 2000);
        if (tool === 'fetch_url') return String(target.url ?? args.url ?? '').slice(0, 2000);
        const fullPath = target.absolutePath || target.absolute || target.relative || target.path || args.path;
        if (tool === 'list_dir' || tool === 'read_file' || tool === 'write_file' || tool === 'edit_file') {
            return String(fullPath || '').slice(0, 2000);
        }
        return this.formatTarget(call);
    },

    normalizeError(error) {
        if (!error) return null;
        if (typeof error === 'string') return { code: '', message: error };
        return {
            code: typeof error.code === 'string' ? error.code : '',
            message: error.message != null ? String(error.message) : ''
        };
    },

    errorDisplay(error, status) {
        const normalized = this.normalizeError(error) || { code: '', message: '' };
        if (normalized.code && AGENT_ERROR_COPY[normalized.code]) return AGENT_ERROR_COPY[normalized.code];
        if (status === 'denied' && !normalized.code) return '你拒绝了此操作，未执行。';
        if (status === 'timeout' && !normalized.code) return '执行超时，已终止。';
        if (normalized.message) return '执行失败：' + normalized.message;
        if (status === 'error') return '执行失败：未知错误';
        return '';
    },

    // v2.3 M3 AC-4: error card with Chinese summary + code + requestId +
    // a "复制诊断信息" button. Diagnostic text only carries whitelisted,
    // already-redacted fields (never the API key or full endpoint query).
    buildDiagnosticsText(diagnostics, message) {
        const source = diagnostics && typeof diagnostics === 'object' ? diagnostics : {};
        // Defensive redaction for free text: the main process already redacts
        // the resolved key, but a diagnostic copy must never carry common
        // credential shapes either.
        const redact = value => String(value == null ? '' : value)
            .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{6,}/gi, 'Bearer [redacted]')
            .replace(/\bsk-[A-Za-z0-9._\-]{6,}/g, '[redacted]')
            .replace(/(api[_-]?key|authorization|token)\s*[=:]\s*[^\s,;]+/gi, '$1=[redacted]');
        const safe = {
            code: String(source.code || ''),
            status: Number(source.status) || 0,
            requestId: String(source.requestId || ''),
            providerId: String(source.providerId || ''),
            modelName: String(source.modelName || ''),
            endpointHost: String(source.endpointHost || ''),
            attempts: Number(source.attempts) || 0,
            retryable: source.retryable === true,
            ...(source.param ? { param: String(source.param) } : {}),
            ...(source.providerRequestId ? { providerRequestId: String(source.providerRequestId) } : {}),
            ...(message ? { error: redact(String(message).slice(0, 500)) } : {})
        };
        try { return JSON.stringify(safe, null, 2); }
        catch (_) { return '{}'; }
    },

    createErrorCard(errorText, options = {}) {
        const diagnostics = options.diagnostics && typeof options.diagnostics === 'object' ? options.diagnostics : {};
        const code = String(options.code || diagnostics.code || '');
        const requestId = String(options.requestId || diagnostics.requestId || '');
        const summary = LLM_ERROR_COPY[code] || (errorText ? '请求失败：' + String(errorText).slice(0, 300) : '请求失败。');
        const card = agentUiEl('div', 'message-error agent-error-card');
        card.dataset.code = code;
        card.dataset.errorMessage = String(errorText || '').slice(0, 500);
        if (requestId) card.dataset.requestId = requestId;
        const title = agentUiEl('div', 'agent-error-summary', summary);
        card.appendChild(title);
        if (errorText && String(errorText) !== summary) {
            card.appendChild(agentUiEl('div', 'agent-error-detail', String(errorText).slice(0, 500)));
        }
        const metaParts = [];
        if (code) metaParts.push('错误码：' + code);
        if (requestId) metaParts.push('请求 ID：' + requestId);
        if (diagnostics.status) metaParts.push('HTTP ' + diagnostics.status);
        if (diagnostics.attempts) metaParts.push('尝试 ' + diagnostics.attempts + ' 次');
        if (metaParts.length) card.appendChild(agentUiEl('div', 'agent-error-meta', metaParts.join(' · ')));
        const copyBtn = agentUiEl('button', 'agent-error-copy', '复制诊断信息');
        copyBtn.type = 'button';
        copyBtn.title = '复制已脱敏的诊断信息';
        copyBtn.addEventListener('click', () => {
            agentUiCopyText(this.buildDiagnosticsText(diagnostics, errorText), copyBtn);
        });
        card.appendChild(copyBtn);
        return card;
    },

    // HTML form used by the message renderer (chat.js builds the message with
    // innerHTML). Every field is escaped; the copy button is bound by the
    // delegated listener in events.js.
    renderErrorCardHtml(errorText, options = {}) {
        const escape = typeof escapeHtml === 'function'
            ? escapeHtml
            : value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[ch]));
        const diagnostics = options.diagnostics && typeof options.diagnostics === 'object' ? options.diagnostics : {};
        const code = String(options.code || diagnostics.code || '');
        const requestId = String(options.requestId || diagnostics.requestId || '');
        const summary = LLM_ERROR_COPY[code] || (errorText ? '请求失败：' + String(errorText).slice(0, 300) : '请求失败。');
        const metaParts = [];
        if (code) metaParts.push('错误码：' + code);
        if (requestId) metaParts.push('请求 ID：' + requestId);
        if (diagnostics.status) metaParts.push('HTTP ' + diagnostics.status);
        if (diagnostics.attempts) metaParts.push('尝试 ' + diagnostics.attempts + ' 次');
        const detail = errorText && String(errorText) !== summary
            ? '<div class="agent-error-detail">' + escape(String(errorText).slice(0, 500)) + '</div>' : '';
        const diagnosticsText = this.buildDiagnosticsText(diagnostics, errorText);
        return '<div class="message-error agent-error-card" data-code="' + escape(code) + '"'
            + ' data-error-message="' + escape(String(errorText || '').slice(0, 500)) + '"'
            + (requestId ? ' data-request-id="' + escape(requestId) + '"' : '')
            + ' data-diagnostics="' + escape(diagnosticsText) + '">'
            + '<div class="agent-error-summary">' + escape(summary) + '</div>'
            + detail
            + (metaParts.length ? '<div class="agent-error-meta">' + escape(metaParts.join(' · ')) + '</div>' : '')
            + '<button type="button" class="agent-error-copy" title="复制已脱敏的诊断信息">复制诊断信息</button>'
            + '</div>';
    },

    ensureActiveStructure(request) {
        if (!request || !request.contentDiv) return null;
        const existing = request.agentUi;
        if (existing && existing.root && existing.root.isConnected) return existing;
        const scroll = request.contentDiv.querySelector('.message-scroll');
        if (!scroll) return null;
        scroll.textContent = '';
        const root = agentUiEl('div', 'agent-timeline');
        const live = agentUiEl('div', 'sr-only agent-status-live');
        live.setAttribute('role', 'status');
        live.setAttribute('aria-live', 'polite');
        live.setAttribute('aria-atomic', 'true');
        const thinkingHost = agentUiEl('div', 'agent-thinking-host');
        thinkingHost.hidden = true;
        const notices = agentUiEl('div', 'agent-notices');
        notices.hidden = true;
        notices.setAttribute('role', 'status');
        notices.setAttribute('aria-live', 'polite');
        const outputWrap = agentUiEl('div', 'agent-timeline-output');
        const answer = agentUiEl('div', 'agent-answer markdown-body');
        answer.hidden = true;
        outputWrap.appendChild(answer);
        const pauseHost = agentUiEl('div', 'agent-pause-host');
        pauseHost.hidden = true;
        root.append(live, thinkingHost, notices, outputWrap, pauseHost);
        scroll.appendChild(root);
        if (request.element) {
            request.element.classList.add('agent-message');
            if (request.agentState && request.agentState.runId) request.element.dataset.runId = request.agentState.runId;
            request.element.dataset.runStatus = 'running';
        }
        const statusEl = request.contentDiv.querySelector('.request-status');
        if (statusEl) statusEl.setAttribute('data-agent-status', 'true');
        const ui = {
            root, live, thinkingHost, notices, outputWrap, answer, pauseHost,
            process: null, processHead: null, processStats: null, processState: null,
            processStateIcon: null, processStateText: null, processBody: null,
            stepNodes: new Map(), cardNodes: new Map(),
            noticeCount: 0, limitShown: false,
            thinkingText: null, thinkingLong: null,
            answerLong: null, answerLongStep: null, answerRenderedText: null,
            pauseSignature: '', lastLiveText: '', todoPanel: null, todoSignature: '',
            subagentNodes: new Map(), subagentSignatures: new Map()
        };
        request.agentUi = ui;
        return ui;
    },

    createProcessShell() {
        const details = agentUiEl('details', 'agent-process');
        details.dataset.state = 'running';
        details.dataset.userToggled = 'false';
        details.open = true; // DSH 风格：默认平铺紧凑步骤摘要行，点击头部可整体收起
        const summary = agentUiEl('summary', 'agent-process-head');
        const caret = agentUiIcon('ph-caret-right', 'agent-process-caret');
        const title = agentUiEl('span', 'agent-process-title', '执行过程');
        const stats = agentUiEl('span', 'agent-process-stats', '0 步 · 0 次工具调用');
        const stateEl = agentUiEl('span', 'agent-process-state');
        stateEl.dataset.state = 'running';
        const stateIcon = agentUiIcon('ph-spinner', 'agent-process-state-icon agent-spin');
        const stateText = agentUiEl('span', 'agent-process-state-text', '运行中');
        stateEl.append(stateIcon, stateText);
        const permBadge = agentUiEl('span', 'agent-process-permission');
        permBadge.hidden = true;
        const collapseAllBtn = agentUiEl('button', 'agent-link-btn agent-process-collapse-all', '收起全部');
        collapseAllBtn.type = 'button';
        collapseAllBtn.title = '收起本消息内的全部步骤、工具卡片和子 Agent 卡片';
        collapseAllBtn.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            const scope = details.closest('.agent-timeline, .message-scroll') || details.parentNode || document;
            for (const node of scope.querySelectorAll('details.agent-process, details.agent-tool-card, details.agent-todo-panel, details.agent-subagent-card, details.agent-step-activity')) {
                node.open = false;
                node.dataset.userToggled = 'true';
            }
            const runId = details.closest('[data-run-id]')?.dataset?.runId;
            if (runId) AgentUi.rememberProcessOpen(runId, false);
        });
        summary.append(caret, title, stats, permBadge, stateEl, collapseAllBtn);
        const body = agentUiEl('div', 'agent-process-body');
        details.append(summary, body);
        return { details, summary, caret, title, stats, permBadge, stateEl, stateIcon, stateText, collapseAllBtn, body };
    },

    applyProcessState(shell, state, external = false) {
        if (!shell || !shell.stateEl) return;
        const meta = AGENT_RUN_META[state] || AGENT_RUN_META.running;
        shell.details.dataset.state = state;
        shell.stateEl.dataset.state = state;
        shell.stateIcon.className = 'ph ' + meta.icon + ' agent-process-state-icon' + (state === 'running' ? ' agent-spin' : '');
        // AC-15: external runs show "<engine> · 已完成/已中断/失败".
        let label = meta.label;
        if (external) {
            const engineName = (typeof externalBackendName === 'function' && external.backend) ? externalBackendName(external.backend) : 'Codex';
            label = engineName + ' · ' + (state === 'error' ? '失败' : label);
        }
        agentUiSetText(shell.stateText, label);
        // DSH 风格：默认保持展开以显示单行步骤摘要；用户手动收起过则尊重其选择。
        if (shell.details && shell.details.dataset.userToggled !== 'true') shell.details.open = true;
    },

    applyProcessPermission(shell, mode) {
        if (!shell) return;
        const el = shell.permBadge;
        if (!el) return;
        const value = mode === 'full-auto' || mode === 'readonly' ? mode : '';
        el.dataset.permissionMode = value;
        if (!value) { el.hidden = true; el.textContent = ''; return; }
        agentUiSetText(el, value === 'full-auto' ? '全自动' : '只读');
        el.title = value === 'full-auto'
            ? '本会话为全自动：写文件、执行命令不再逐次确认（工作区写入沙箱，仅限制工作区写入）'
            : '本会话为只读：写文件和执行命令会被直接拒绝，不会弹出审批';
        el.hidden = false;
    },

    ensureProcess(ui, request) {
        if (ui.process && ui.process.isConnected) return ui.process;
        const shell = this.createProcessShell();
        shell.summary.addEventListener('click', () => {
            shell.details.dataset.userToggled = 'true';
            const runId = request?.agentState?.runId;
            setTimeout(() => {
                if (runId) AgentUi.rememberProcessOpen(runId, shell.details.open);
            }, 0);
        });
        ui.root.insertBefore(shell.details, ui.outputWrap);
        ui.process = shell.details;
        ui.processHead = shell.summary;
        ui.processStats = shell.stats;
        ui.processState = shell.stateEl;
        ui.processStateIcon = shell.stateIcon;
        ui.processStateText = shell.stateText;
        ui.processPermission = shell.permBadge;
        ui.processBody = shell.body;
        const activityStatus = agentUiEl('div', 'agent-activity-live-status');
        activityStatus.hidden = true;
        const liveIcon = agentUiIcon('ph-circle-notch', 'agent-activity-live-icon agent-spin');
        const liveText = agentUiEl('span', 'agent-activity-live-text', '正在思考下一步…');
        activityStatus.append(liveIcon, liveText);
        shell.body.appendChild(activityStatus);
        ui.activityStatus = activityStatus;
        return shell.details;
    },

    createStepShell(stepNumber) {
        const section = agentUiEl('div', 'agent-step');
        section.dataset.step = String(stepNumber);
        const text = agentUiEl('div', 'agent-step-text');
        text.hidden = true;
        const activity = agentUiEl('details', 'agent-step-activity');
        activity.dataset.userToggled = 'false';
        activity.open = false;
        const header = agentUiEl('summary', 'agent-step-head agent-step-header agent-activity-head');
        const caret = agentUiIcon('ph-caret-right', 'agent-activity-caret');
        const icon = agentUiIcon('ph-wrench', 'agent-activity-icon');
        const title = agentUiEl('span', 'agent-step-title agent-activity-label', '调用了工具');
        const meta = agentUiEl('span', 'agent-step-meta');
        header.append(caret, icon, title, meta);
        const activityBody = agentUiEl('div', 'agent-step-activity-body');
        const cards = agentUiEl('div', 'agent-step-cards agent-step-tools');
        activityBody.appendChild(cards);
        activity.append(header, activityBody);
        header.addEventListener('click', () => {
            activity.dataset.userToggled = 'true';
            activity.dataset.desiredOpen = activity.open ? 'false' : 'true';
        });
        section.append(text, activity);
        return { section, header, details: activity, activityBody, icon, title, meta, text, cards };
    },

    describeToolPhrase(toolRaw, call = {}) {
        const tool = String(toolRaw || '');
        const target = call.target;
        const path = typeof target === 'string' ? target
            : String((target && target.path) || (call.argsSummary && call.argsSummary.path)
                || (call.args && call.args.path) || '');
        switch (tool) {
            case 'run_command':
                return { key: 'cmd', done: '执行了命令', cont: '执行了命令', icon: 'ph-terminal' };
            case 'write_file':
            case 'edit_file':
                return { key: 'file', done: '修改了文件', cont: '修改了文件', icon: 'ph-pencil-simple' };
            case 'read_file':
                return /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(path)
                    ? { key: 'image', done: '读取了图片', cont: '已读取图片', icon: 'ph-image' }
                    : { key: 'read', done: '读取了文件', cont: '已读取文件', icon: 'ph-file-text' };
            case 'list_dir':
                return { key: 'list', done: '查看了目录', cont: '已查看目录', icon: 'ph-folder-open' };
            case 'grep':
                return { key: 'search', done: '搜索了内容', cont: '已搜索内容', icon: 'ph-magnifying-glass' };
            case 'fetch_url':
                return { key: 'web', done: '获取了网页', cont: '已获取网页', icon: 'ph-globe' };
            case 'todo_write':
                return { key: 'todo', done: '更新了计划', cont: '更新了计划', icon: 'ph-list-checks' };
            case 'subagent':
                return { key: 'subagent', done: '委派了子智能体', cont: '已委派子智能体', icon: 'ph-robot' };
            case 'skill':
                return { key: 'skill', done: '加载了技能', cont: '已加载技能', icon: 'ph-sparkle' };
            case 'read_spill':
                return { key: 'spill', done: '读取了完整结果', cont: '已读取完整结果', icon: 'ph-hard-drives' };
            default:
                if (tool.startsWith('mcp__')) return { key: 'mcp', done: '调用了工具', cont: '已调用工具', icon: 'ph-plug' };
                if (/shell|exec|command/i.test(tool)) return { key: 'cmd', done: '执行了命令', cont: '执行了命令', icon: 'ph-terminal' };
                return { key: 'other', done: '调用了工具', cont: '已调用工具', icon: 'ph-wrench' };
        }
    },

    describeStepActivity(calls = [], options = {}) {
        const list = (Array.isArray(calls) ? calls : []).filter(c => c && typeof c === 'object');
        const phrases = [];
        const seen = new Set();
        let hasError = false;
        let hasApproval = false;
        for (const call of list) {
            const status = String(call.status || '');
            if (AGENT_FAILURE_OPEN_STATUSES.has(status) || status === 'expired') hasError = true;
            if (status === 'awaiting_approval') hasApproval = true;
            const p = this.describeToolPhrase(call.tool || call.name, call);
            if (!seen.has(p.key)) { seen.add(p.key); phrases.push(p); }
        }
        let label;
        if (!phrases.length) label = '调用了工具';
        else if (phrases.length === 1) label = phrases[0].done;
        else if (phrases.length === 2) label = phrases[0].done + '并' + phrases[1].cont;
        else label = phrases[0].done + '，' + phrases.slice(1).map(p => p.cont).join('，');
        if (options.running && !hasError && phrases.length) label += '，正在思考下一步';
        return {
            label,
            icon: phrases.length ? phrases[0].icon : 'ph-wrench',
            hasError,
            hasApproval,
            count: list.length
        };
    },

    // ------------------------------------------------------------- M3 todo list
    createTodoPanel(todos, options = {}) {
        const source = todos && typeof todos === 'object' && Array.isArray(todos.items) ? todos.items : [];
        const items = source.slice(0, 12).map(item => ({
            id: String((item && item.id) || '').slice(0, 40),
            text: String((item && (item.text != null ? item.text : item.content)) || '').slice(0, 200),
            status: ['pending', 'in_progress', 'completed'].includes(item && item.status) ? item.status : 'pending'
        })).filter(item => item.text);
        if (!items.length) return null;
        const details = agentUiEl('details', 'agent-todo-panel');
        details.dataset.field = 'todoPanel';
        details.dataset.count = String(items.length);
        details.open = options.open != null ? !!options.open : items.length <= 8;
        const summary = agentUiEl('summary', 'agent-todo-head');
        summary.appendChild(agentUiEl('span', 'agent-todo-title', '待办清单'));
        const countText = items.length > 8 ? '共 ' + items.length + ' 项，展开' : '共 ' + items.length + ' 项';
        summary.appendChild(agentUiEl('span', 'agent-todo-count', countText));
        details.appendChild(summary);
        const list = agentUiEl('ul', 'agent-todo-list');
        for (const item of items) {
            const li = agentUiEl('li', 'agent-todo-item');
            li.dataset.status = item.status;
            li.dataset.todoId = item.id;
            const mark = agentUiEl('span', 'agent-todo-mark', item.status === 'completed' ? '✓' : (item.status === 'in_progress' ? '◐' : '○'));
            mark.setAttribute('aria-hidden', 'true');
            const textEl = item.status === 'completed'
                ? agentUiEl('s', 'agent-todo-text', item.text)
                : agentUiEl('span', 'agent-todo-text', item.text);
            if (item.status === 'completed') textEl.style.textDecoration = 'line-through';
            li.append(mark, textEl);
            list.appendChild(li);
        }
        details.appendChild(list);
        if (typeof todos.explanation === 'string' && todos.explanation) {
            const explanationEl = agentUiEl('p', 'agent-todo-explanation', todos.explanation);
            explanationEl.dataset.field = 'todoExplanation';
            details.appendChild(explanationEl);
        }
        return details;
    },

    syncTodoPanel(ui, agent) {
        if (!ui || !ui.processBody) return;
        const todos = agent && agent.todos && Array.isArray(agent.todos.items) && agent.todos.items.length ? agent.todos : null;
        if (!todos) {
            if (ui.todoPanel) { ui.todoPanel.remove(); ui.todoPanel = null; ui.todoSignature = ''; }
            return;
        }
        const signature = JSON.stringify(todos);
        if (ui.todoPanel && ui.todoSignature === signature && ui.todoPanel.isConnected) return;
        const open = ui.todoPanel ? !!ui.todoPanel.open : undefined;
        const panel = this.createTodoPanel(todos, { open });
        if (!panel) return;
        if (ui.todoPanel) ui.todoPanel.replaceWith(panel);
        else ui.processBody.insertBefore(panel, ui.processBody.firstChild);
        ui.todoPanel = panel;
        ui.todoSignature = signature;
    },

    ensureStepNode(ui, stepNumber) {
        let node = ui.stepNodes.get(stepNumber);
        if (node && node.section && node.section.isConnected) return node;
        if (!ui.processBody) return null;
        node = this.createStepShell(stepNumber);
        const siblings = Array.from(ui.processBody.children || []).filter(el =>
            String(el.className || '').split(/\s+/).includes('agent-step'));
        const next = siblings.find(el => Number(el.dataset.step) > Number(stepNumber));
        const anchor = next || ui.activityStatus || null;
        ui.processBody.insertBefore(node.section, anchor);
        ui.stepNodes.set(stepNumber, node);
        return node;
    },

    // ------------------------------------------------------- v2.4 C subagents
    // Normalizes a subagent status from the raw status/stopReason (spec §2.1).
    normalizeSubagentStatus(sub) {
        const raw = String((sub && (sub.status || sub.stopReason)) || '').trim();
        const alias = raw === 'failed' ? 'error' : raw;
        if (Object.prototype.hasOwnProperty.call(AGENT_SUBAGENT_STATUS_META, alias)) {
            return { status: alias, rawStatus: raw };
        }
        if (!alias) return { status: 'pending', rawStatus: '' };
        return { status: 'error', rawStatus: raw };
    },

    subagentStatusMeta(status) {
        return AGENT_SUBAGENT_STATUS_META[status] || AGENT_SUBAGENT_STATUS_META.error;
    },

    createSubagentCard(sub, options = {}) {
        const source = sub && typeof sub === 'object' ? sub : {};
        const subagentId = String(source.subagentId || '').slice(0, 80);
        const name = String(source.name || '').slice(0, 80);
        const history = options.history === true;
        const details = agentUiEl('details', 'agent-subagent-card');
        details.dataset.subagentId = subagentId;
        details.dataset.subagentName = name;
        details.dataset.depth = String(Number.isInteger(Number(source.depth)) && Number(source.depth) >= 0 ? Number(source.depth) : 1);
        details.dataset.childRunId = String(source.runId || source.childRunId || '');
        details.dataset.history = history ? 'true' : 'false';
        details.dataset.status = 'pending';
        details.dataset.stopReason = '';
        details.dataset.permissionMode = '';
        details.dataset.permissionTightened = 'false';
        details.open = false;

        const summary = agentUiEl('summary', 'agent-subagent-head');
        const caret = agentUiIcon('ph-caret-right', 'agent-subagent-caret');
        const icon = agentUiIcon('ph-users-three', 'agent-subagent-icon');
        const kind = agentUiEl('span', 'agent-subagent-kind', '子 Agent');
        const nameEl = agentUiEl('span', 'agent-subagent-name', name || '（未命名）');
        const depthValue = Number(details.dataset.depth) || 1;
        const depthEl = agentUiEl('span', 'agent-subagent-depth', '第 ' + depthValue + ' 层');
        depthEl.dataset.depth = String(depthValue);
        const taskText = String(source.task || '');
        const taskSummary = taskText
            ? (taskText.length > AGENT_SUBAGENT_TASK_SUMMARY_CHARS
                ? taskText.slice(0, AGENT_SUBAGENT_TASK_SUMMARY_CHARS) + '…'
                : taskText)
            : '（未提供任务说明）';
        const taskEl = agentUiEl('span', 'agent-subagent-task', taskSummary);
        taskEl.title = taskText.slice(0, 200);
        const statusEl = agentUiEl('span', 'agent-subagent-status');
        const statusIcon = agentUiIcon('ph-clock', 'agent-subagent-status-icon');
        const statusText = agentUiEl('span', 'agent-subagent-status-text');
        statusEl.append(statusIcon, statusText);
        const durationEl = agentUiEl('span', 'agent-subagent-duration');
        const tokensEl = agentUiEl('span', 'agent-subagent-tokens');
        summary.append(caret, icon, kind, nameEl, depthEl, taskEl, statusEl, durationEl, tokensEl);

        const body = agentUiEl('div', 'agent-subagent-body');
        const progress = agentUiEl('div', 'agent-subagent-progress');
        const stepEl = agentUiEl('span', 'agent-subagent-step');
        const lastToolEl = agentUiEl('span', 'agent-subagent-last-tool');
        progress.append(stepEl, lastToolEl);
        progress.hidden = true;

        const taskFull = agentUiEl('div', 'agent-subagent-task-full');
        taskFull.appendChild(agentUiEl('div', 'agent-subagent-section-title', '任务'));
        const taskFullText = agentUiEl('p', 'agent-subagent-task-text', taskText || '（未提供任务说明）');
        taskFull.appendChild(taskFullText);

        const badges = agentUiEl('div', 'agent-subagent-badges');
        const permBadge = agentUiEl('span', 'agent-subagent-permission');
        permBadge.hidden = true;
        const tightenedBadge = agentUiEl('span', 'agent-subagent-tightened', '已收紧');
        tightenedBadge.hidden = true;
        const workspaceEl = agentUiEl('span', 'agent-subagent-workspace');
        workspaceEl.hidden = true;
        badges.append(permBadge, tightenedBadge, workspaceEl);

        const tightenNote = agentUiEl('p', 'agent-subagent-tighten-note',
            '父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）');
        tightenNote.hidden = true;

        const resultWrap = agentUiEl('div', 'agent-subagent-result');
        resultWrap.hidden = true;
        resultWrap.appendChild(agentUiEl('div', 'agent-subagent-section-title', '结果摘要'));
        const outputEl = agentUiEl('p', 'agent-subagent-output');
        const outputNote = agentUiEl('p', 'agent-subagent-output-note');
        outputNote.hidden = true;
        resultWrap.append(outputEl, outputNote);

        const diagnosticEl = agentUiEl('p', 'agent-subagent-diagnostic');
        diagnosticEl.hidden = true;

        const actions = agentUiEl('div', 'agent-subagent-actions');
        const openBtn = agentUiEl('button', 'btn btn-ghost btn-sm agent-subagent-open-record', '查看完整记录');
        openBtn.type = 'button';
        openBtn.setAttribute('aria-label', '查看子 Agent「' + (name || '子 Agent') + '」的完整记录');
        actions.appendChild(openBtn);
        const recordHost = agentUiEl('div', 'agent-subagent-record-host');
        recordHost.hidden = true;

        body.append(progress, taskFull, badges, tightenNote, resultWrap, diagnosticEl, actions, recordHost);
        details.append(summary, body);

        const card = {
            element: details, summary, caret, icon, kind, nameEl, depthEl, taskEl,
            statusEl, statusIcon, statusText, durationEl, tokensEl,
            body, progress, stepEl, lastToolEl, taskFullText, badges, permBadge, tightenedBadge,
            workspaceEl, tightenNote, resultWrap, outputEl, outputNote, diagnosticEl,
            openBtn, recordHost, subagentId, history,
            lastAria: '', lastOpenRecord: false
        };
        openBtn.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            void this.openSubagentRecord(card);
        });
        this.updateSubagentCard(card, source, { history });
        return card;
    },

    updateSubagentCard(card, sub, options = {}) {
        if (!card || !sub) return;
        const source = sub && typeof sub === 'object' ? sub : {};
        const history = options.history === true || card.history === true;
        const normalized = this.normalizeSubagentStatus(source);
        const meta = this.subagentStatusMeta(normalized.status);
        const el = card.element;
        el.dataset.status = normalized.status;
        if (normalized.rawStatus && normalized.rawStatus !== normalized.status) el.dataset.rawStatus = normalized.rawStatus;
        else delete el.dataset.rawStatus;
        const stopReason = String(source.stopReason || '');
        el.dataset.stopReason = stopReason.slice(0, 40);
        const permissionRaw = String(source.permissionMode || '');
        const permissionMode = permissionRaw === 'readonly' ? 'readonly'
            : (permissionRaw === 'standard' || permissionRaw === 'full-auto' ? 'standard' : '');
        el.dataset.permissionMode = permissionMode;
        el.dataset.permissionTightened = source.permissionTightened === true ? 'true' : 'false';
        if (permissionRaw && permissionRaw !== permissionMode) el.dataset.rawPermission = permissionRaw.slice(0, 20);
        else delete el.dataset.rawPermission;
        const childRunId = String(source.runId || source.childRunId || '');
        if (childRunId) el.dataset.childRunId = childRunId.slice(0, 80);

        // Name / task / workspace (textContent only; untrusted values bounded).
        const name = String(source.name || '').slice(0, 80);
        if (name) {
            el.dataset.subagentName = name;
            agentUiSetText(card.nameEl, name);
            card.openBtn.setAttribute('aria-label', '查看子 Agent「' + name + '」的完整记录');
        }
        const taskText = String(source.task || '').slice(0, 500);
        if (taskText) {
            const taskSummary = taskText.length > AGENT_SUBAGENT_TASK_SUMMARY_CHARS
                ? taskText.slice(0, AGENT_SUBAGENT_TASK_SUMMARY_CHARS) + '…' : taskText;
            agentUiSetText(card.taskEl, taskSummary);
            card.taskEl.title = taskText.slice(0, 200);
            agentUiSetText(card.taskFullText, taskText);
        }

        // Status badge.
        card.statusEl.dataset.status = normalized.status;
        card.statusIcon.className = 'ph ' + meta.icon + ' agent-subagent-status-icon' + (meta.spin && !history ? ' agent-spin' : '');
        agentUiSetText(card.statusText, meta.label);

        // Duration / tokens.
        const durationMs = Number(source.durationMs);
        const durationText = Number.isFinite(durationMs) && durationMs > 0 ? this.formatDuration(durationMs) : '';
        agentUiSetText(card.durationEl, durationText);
        card.durationEl.hidden = !durationText;
        const usage = source.usage && typeof source.usage === 'object' ? source.usage : {};
        const totalTokens = Number(usage.total_tokens);
        const tokensText = Number.isFinite(totalTokens) && totalTokens > 0 ? agentUiFormatNumber(totalTokens) + ' tokens' : '';
        agentUiSetText(card.tokensEl, tokensText);
        card.tokensEl.hidden = !tokensText;

        // Progress row (live only; hidden for history or terminal states).
        const live = !history && ['running', 'awaiting_approval'].includes(normalized.status);
        const maxSteps = Number(source.maxSteps) > 0 ? Math.floor(Number(source.maxSteps)) : null;
        const step = Number(source.step) > 0 ? Math.floor(Number(source.step)) : 0;
        const stepText = maxSteps ? '第 ' + (step || 1) + '/' + maxSteps + ' 步' : (step ? '第 ' + step + ' 步' : '');
        agentUiSetText(card.stepEl, stepText);
        card.stepEl.hidden = !stepText;
        const lastToolTitle = String(source.lastToolTitle || '').slice(0, 80);
        agentUiSetText(card.lastToolEl, lastToolTitle ? '最近工具：' + lastToolTitle : '');
        card.lastToolEl.hidden = !lastToolTitle;
        card.progress.hidden = !(live && (stepText || lastToolTitle));

        // Permission badges.
        if (permissionMode) {
            card.permBadge.hidden = false;
            card.permBadge.dataset.permissionMode = permissionMode;
            agentUiSetText(card.permBadge, permissionMode === 'readonly' ? '只读' : '标准');
        } else {
            card.permBadge.hidden = true;
            card.permBadge.dataset.permissionMode = '';
            agentUiSetText(card.permBadge, '');
        }
        const tightened = source.permissionTightened === true;
        card.tightenedBadge.hidden = !tightened;
        const tightenNoteVisible = tightened && String(source.parentPermissionMode || '') === 'full-auto';
        card.tightenNote.hidden = !tightenNoteVisible;
        const workspace = source.workspace && typeof source.workspace === 'object'
            ? String(source.workspace.name || '').slice(0, 80) : '';
        agentUiSetText(card.workspaceEl, workspace ? '工作区：' + workspace : '');
        card.workspaceEl.hidden = !workspace;

        // Result summary (outputPreview ≤200 in the summary, output ≤2000 in the event).
        const outputText = String(source.output || source.outputPreview || '').slice(0, AGENT_SUBAGENT_OUTPUT_PREVIEW_CHARS);
        const showResult = normalized.status === 'completed' && outputText;
        card.resultWrap.hidden = !showResult;
        if (showResult) {
            agentUiSetText(card.outputEl, outputText);
            const outputChars = Number(source.outputChars);
            const truncated = source.truncated === true || (Number.isFinite(outputChars) && outputChars > outputText.length);
            card.outputNote.hidden = !truncated;
            if (truncated) {
                const total = Number.isFinite(outputChars) && outputChars > 0 ? outputChars : null;
                agentUiSetText(card.outputNote, '结果较长，仅显示前 ' + outputText.length + ' 字' +
                    (total ? '（共 ' + agentUiFormatNumber(total) + ' 字符）' : '') + '。完整内容见运行记录。');
            }
        } else {
            agentUiSetText(card.outputEl, '');
            card.outputNote.hidden = true;
        }

        // Diagnostic (failure / stop reason).
        const diagnostic = String(source.diagnostic || '').slice(0, 500);
        const stopLabel = AGENT_SUBAGENT_STOP_REASON_LABELS[stopReason] || (AGENT_SUBAGENT_STATUS_META[normalized.status] && AGENT_SUBAGENT_STATUS_META[normalized.status].label) || '';
        if (diagnostic || (stopReason && stopReason !== 'completed')) {
            card.diagnosticEl.hidden = false;
            agentUiSetText(card.diagnosticEl, '停止原因：' + (stopLabel || stopReason) + (diagnostic ? '（' + diagnostic + '）' : ''));
        } else {
            card.diagnosticEl.hidden = true;
            agentUiSetText(card.diagnosticEl, '');
        }

        // Record button availability.
        const runId = String(source.runId || source.childRunId || '');
        card.openBtn.disabled = !runId;
        card.openBtn.title = runId ? '查看子 Agent 的完整运行记录' : '子运行记录不可用';

        // aria-label updates only when status/step changes (avoid live spam).
        const aria = this.buildSubagentAriaLabel({
            name, status: normalized.status, step, maxSteps, durationMs, totalTokens, tightened
        });
        if (aria !== card.lastAria) {
            card.lastAria = aria;
            card.summary.setAttribute('aria-label', aria);
        }
    },

    buildSubagentAriaLabel(info) {
        const meta = this.subagentStatusMeta(info.status);
        const parts = ['子 Agent ' + (info.name || '子 Agent') + '：' + meta.label];
        if (['running', 'pending', 'awaiting_approval'].includes(info.status) && info.maxSteps) {
            parts.push('第 ' + (info.step || 1) + '/' + info.maxSteps + ' 步');
        }
        if (['completed', 'error', 'cancelled', 'interrupted', 'max_steps', 'budget_exceeded'].includes(info.status)) {
            if (Number.isFinite(info.durationMs) && info.durationMs > 0) {
                parts.push('耗时 ' + (info.durationMs / 1000).toFixed(1) + ' 秒');
            }
            if (Number.isFinite(info.totalTokens) && info.totalTokens > 0) {
                parts.push(agentUiFormatNumber(info.totalTokens) + ' tokens');
            }
        }
        // v2.4 UI review: tightened permission is part of the summary's spoken label (spec §2.2).
        if (info.tightened === true) parts.push('已收紧');
        return parts.join('，');
    },

    async openSubagentRecord(card) {
        if (!card || !card.element) return;
        const runId = String(card.element.dataset.childRunId || '');
        if (!runId) return;
        let record = card.recordHost.querySelector ? card.recordHost.querySelector('.agent-run-record') : null;
        if (!record) {
            record = this.createRunRecordElement(runId, {
                meta: '子 Agent「' + (card.element.dataset.subagentName || '子 Agent') + '」完整记录',
                scope: 'subagent'
            });
            card.recordHost.appendChild(record);
            card.recordHost.hidden = false;
        }
        if (!record.open) record.open = true;
        await this.ensureRunRecordLoaded(record);
    },

    // Live timeline: upsert cards from agent.subagents (start order preserved).
    syncSubagentCards(ui, agent) {
        if (!ui || !ui.processBody) return;
        const subagents = Array.isArray(agent && agent.subagents) ? agent.subagents : [];
        if (!subagents.length) {
            for (const card of ui.subagentNodes.values()) card.element.remove();
            ui.subagentNodes.clear();
            if (ui.subagentSignatures) ui.subagentSignatures.clear();
            return;
        }
        if (!ui.subagentNodes) ui.subagentNodes = new Map();
        if (!ui.subagentSignatures) ui.subagentSignatures = new Map();
        for (const sub of subagents) {
            if (!sub || typeof sub !== 'object') continue;
            const subagentId = String(sub.subagentId || '').slice(0, 80);
            if (!subagentId) continue;
            const signature = JSON.stringify(sub);
            let card = ui.subagentNodes.get(subagentId);
            if (!card) {
                card = this.createSubagentCard(sub, { history: false });
                ui.subagentNodes.set(subagentId, card);
                ui.processBody.appendChild(card.element);
            } else if (ui.subagentSignatures.get(subagentId) !== signature) {
                this.updateSubagentCard(card, sub, { history: false });
            }
            ui.subagentSignatures.set(subagentId, signature);
        }
    },

    // ------------------------------------------------------------ tool cards
    createToolCard(call, options = {}) {
        const details = agentUiEl('details', 'agent-tool-card agent-tool-details');
        details.dataset.callId = call.callId || '';
        details.dataset.tool = call.tool || '';
        details.dataset.source = call.source || 'builtin';
        details.dataset.status = 'pending';
        details.dataset.userToggled = 'false';
        details.dataset.permission = call.permission || 'auto';
        details.open = false;
        const summary = agentUiEl('summary', 'agent-tool-summary agent-tool-head');
        const icon = agentUiIcon('ph-wrench', 'agent-tool-icon');
        const titleEl = agentUiEl('span', 'agent-tool-title agent-tool-name');
        const targetEl = agentUiEl('span', 'agent-tool-target');
        const statusEl = agentUiEl('span', 'agent-tool-status');
        const statusIcon = agentUiIcon('ph-clock', 'agent-tool-status-icon');
        const statusText = agentUiEl('span', 'agent-tool-status-text');
        statusEl.append(statusIcon, statusText);
        const autoBadge = agentUiEl('span', 'agent-tool-auto-badge', '自动执行');
        autoBadge.hidden = true;
        // v2.5 B: tool output management badges (spill / pruned / repeat).
        const badgesEl = agentUiEl('span', 'agent-tool-badges');
        badgesEl.hidden = true;
        const spillBadge = agentUiEl('span', 'agent-tool-badge agent-tool-spill-badge', '已落盘');
        spillBadge.dataset.badge = 'spill';
        spillBadge.hidden = true;
        const prunedBadge = agentUiEl('span', 'agent-tool-badge agent-tool-pruned-badge', '已裁剪');
        prunedBadge.dataset.badge = 'pruned';
        prunedBadge.hidden = true;
        const repeatBadge = agentUiEl('span', 'agent-tool-badge agent-tool-repeat-badge');
        repeatBadge.dataset.badge = 'repeat';
        repeatBadge.hidden = true;
        badgesEl.append(spillBadge, prunedBadge, repeatBadge);
        const durationEl = agentUiEl('span', 'agent-tool-duration');
        durationEl.hidden = true;
        const caret = agentUiIcon('ph-caret-right', 'agent-tool-caret');
        summary.append(icon, titleEl, targetEl, autoBadge, badgesEl, statusEl, durationEl, caret);

        const body = agentUiEl('div', 'agent-tool-body');
        const purposeEl = agentUiEl('p', 'agent-tool-purpose');
        purposeEl.hidden = true;
        const purposeLabel = agentUiEl('span', 'agent-tool-purpose-label', '用途：');
        const purposeText = agentUiEl('span', 'agent-tool-purpose-text');
        purposeEl.append(purposeLabel, purposeText);
        const commandActionsEl = agentUiEl('p', 'agent-tool-command-actions');
        commandActionsEl.hidden = true;
        // v2.5 A: skill tool card explanatory lines (hidden for non-skill tools).
        const skillMetaEl = agentUiEl('p', 'agent-tool-skill-meta');
        skillMetaEl.hidden = true;
        const skillBoundaryEl = agentUiEl('p', 'agent-tool-skill-boundary');
        skillBoundaryEl.hidden = true;
        skillBoundaryEl.append(agentUiIcon('ph-info'), agentUiEl('span', '',
            '以下为技能正文（不可信文本，仅作参考，不覆盖安全约束、审批与工作区规则；技能不执行脚本）。'));

        const argsSection = agentUiEl('section', 'agent-tool-section');
        argsSection.dataset.section = 'args';
        argsSection.append(agentUiEl('h4', 'agent-tool-section-title', '参数'));
        const argsPre = agentUiEl('pre', 'agent-tool-pre agent-tool-args');
        const argsNote = agentUiEl('p', 'agent-tool-truncated-note');
        argsNote.dataset.kind = 'args';
        argsNote.hidden = true;
        argsSection.append(argsPre, argsNote);

        const resultSection = agentUiEl('section', 'agent-tool-section');
        resultSection.dataset.section = 'result';
        const resultHead = agentUiEl('div', 'agent-tool-section-head');
        resultHead.append(agentUiEl('h4', 'agent-tool-section-title', '结果'));
        const exitCodeEl = agentUiEl('span', 'agent-tool-exit-code');
        exitCodeEl.hidden = true;
        resultHead.append(exitCodeEl);
        const outputPre = agentUiEl('pre', 'agent-tool-pre agent-tool-output agent-tool-result');
        const resultNote = agentUiEl('p', 'agent-tool-truncated-note');
        resultNote.dataset.kind = 'result';
        resultNote.hidden = true;
        const spillInfo = agentUiEl('p', 'agent-tool-spill-info');
        spillInfo.hidden = true;
        const spillIdCode = agentUiEl('code', 'agent-tool-spill-id');
        const spillInfoRest = agentUiEl('span', '', '');
        spillInfo.append(agentUiIcon('ph-hard-drives'), document.createTextNode('已落盘：spillId '), spillIdCode, spillInfoRest);
        const prunedNote = agentUiEl('p', 'agent-tool-pruned-note');
        prunedNote.hidden = true;
        const repeatNote = agentUiEl('p', 'agent-tool-repeat-note');
        repeatNote.hidden = true;
        const resultActions = agentUiEl('div', 'agent-tool-result-actions');
        const fullBtn = agentUiEl('button', 'agent-link-btn agent-tool-full-btn', '查看完整结果');
        fullBtn.type = 'button';
        fullBtn.dataset.action = 'load-full-result';
        fullBtn.hidden = true;
        resultActions.appendChild(fullBtn);
        const downloadBtn = agentUiEl('button', 'agent-link-btn agent-tool-download-btn', '下载');
        downloadBtn.type = 'button';
        downloadBtn.hidden = true;
        downloadBtn.setAttribute('aria-label', '下载完整结果');
        downloadBtn.title = '下载完整结果';
        resultActions.appendChild(downloadBtn);
        const fullView = agentUiEl('div', 'agent-tool-full-view');
        fullView.hidden = true;
        const fullPre = agentUiEl('pre', 'agent-tool-pre agent-tool-full-text');
        const fullNav = agentUiEl('div', 'agent-tool-full-nav');
        const fullMeta = agentUiEl('span', 'agent-tool-full-meta');
        const fullPrev = agentUiEl('button', 'btn btn-ghost btn-sm agent-tool-full-prev', '上一段');
        fullPrev.type = 'button';
        const fullNext = agentUiEl('button', 'btn btn-ghost btn-sm agent-tool-full-next', '下一段');
        fullNext.type = 'button';
        const fullClose = agentUiEl('button', 'btn btn-ghost btn-sm agent-tool-full-close', '收起');
        fullClose.type = 'button';
        fullNav.append(fullMeta, fullPrev, fullNext, fullClose);
        fullView.append(fullPre, fullNav);
        const fullError = agentUiEl('p', 'agent-tool-full-error');
        fullError.setAttribute('role', 'alert');
        fullError.hidden = true;
        resultSection.append(resultHead, outputPre, resultNote, spillInfo, prunedNote, repeatNote, resultActions, fullView, fullError);

        const diffSection = agentUiEl('section', 'agent-tool-section');
        diffSection.dataset.section = 'diff';
        diffSection.hidden = true;

        const errorEl = agentUiEl('div', 'agent-tool-error');
        errorEl.hidden = true;
        const errorIcon = agentUiIcon('ph-warning-circle', 'agent-tool-error-icon');
        const errorText = agentUiEl('span', 'agent-tool-error-text');
        errorEl.append(errorIcon, errorText);
        const stateNote = agentUiEl('p', 'agent-tool-state-note');
        stateNote.hidden = true;

        body.append(purposeEl, commandActionsEl, skillMetaEl, skillBoundaryEl, argsSection, resultSection, diffSection, errorEl, stateNote);
        details.append(summary, body);

        const card = {
            element: details, summary, icon, titleEl, targetEl, statusEl, statusIcon, statusText,
            autoBadge,
            badgesEl, spillBadge, prunedBadge, repeatBadge,
            durationEl, caret, body, purposeEl, purposeText, commandActionsEl, skillMetaEl, skillBoundaryEl,
            argsSection, argsPre, argsNote,
            resultSection, exitCodeEl, outputPre, resultNote, spillInfo, spillIdCode, spillInfoRest, prunedNote, repeatNote,
            fullBtn, downloadBtn, fullView, fullPre, fullMeta, fullPrev, fullNext, fullClose, fullError,
            diffSection, errorEl, errorText, stateNote,
            runId: options.runId || null,
            callId: call.callId || '',
            fullOffset: 0, fullLimit: AGENT_FULL_PAGE_LIMIT, fullNextOffset: null,
            fullLoading: false, diffSignature: null
        };

        summary.addEventListener('click', () => {
            details.dataset.userToggled = 'true';
            const callId = card.callId;
            setTimeout(() => {
                const runId = card.runId;
                if (runId && callId) AgentUi.rememberCardOpen(runId, callId, details.open);
            }, 0);
        });
        fullBtn.addEventListener('click', () => { void this.loadFullResult(card, 0); });
        fullPrev.addEventListener('click', () => {
            if (card.fullLoading) return;
            const offset = Math.max(0, Number(card.fullOffset || 0) - Number(card.fullLimit || AGENT_FULL_PAGE_LIMIT));
            void this.loadFullResult(card, offset);
        });
        fullNext.addEventListener('click', () => {
            if (card.fullLoading || card.fullNextOffset == null) return;
            void this.loadFullResult(card, card.fullNextOffset);
        });
        fullClose.addEventListener('click', () => this.closeFullResult(card));
        return card;
    },

    closeFullResult(card) {
        card.fullView.hidden = true;
        card.fullPre.textContent = '';
        card.fullError.hidden = true;
        card.fullOffset = 0;
        card.fullNextOffset = null;
        card.fullPrev.disabled = true;
        card.fullNext.disabled = true;
    },

    async loadFullResult(card, offset = 0) {
        if (!card || card.fullLoading) return;
        const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
        if (!api || typeof api.getAgentToolResult !== 'function') {
            this.showFullResultError(card, '当前版本不支持读取完整结果。');
            return;
        }
        const runId = card.runId;
        const callId = card.callId;
        if (!runId || !callId) {
            this.showFullResultError(card, '完整结果已不可用（运行记录可能已清理）。');
            return;
        }
        card.fullLoading = true;
        card.fullBtn.disabled = true;
        card.fullBtn.textContent = '正在加载…';
        card.fullPrev.disabled = true;
        card.fullNext.disabled = true;
        card.fullError.hidden = true;
        try {
            const result = await api.getAgentToolResult({
                runId, callId, offset: Math.max(0, Number(offset) || 0), limit: AGENT_FULL_PAGE_LIMIT
            });
            if (!card.element.isConnected) return;
            const content = result && result.ok === true ? (typeof result.content === 'string' ? result.content : (typeof result.text === 'string' ? result.text : null)) : null;
            if (content == null) {
                const rawMessage = result && result.error != null ? String(result.error) : '';
                const unavailable = !result || /不存在|未找到|清理/.test(rawMessage);
                const copy = unavailable
                    ? '完整结果已不可用（运行记录可能已清理）。'
                    : (rawMessage ? '完整结果加载失败：' + agentUiWithPeriod(rawMessage) : '完整结果加载失败，请稍后重试。');
                this.showFullResultError(card, copy);
                return;
            }
            const limit = Number(result.limit) > 0 ? Number(result.limit) : AGENT_FULL_PAGE_LIMIT;
            const currentOffset = Number.isFinite(Number(result.offset)) ? Number(result.offset) : Math.max(0, Number(offset) || 0);
            const totalChars = Number(result.totalChars) >= 0 ? Number(result.totalChars) : content.length;
            const totalPages = Math.max(1, Math.ceil(totalChars / limit));
            const page = Math.min(totalPages, Math.floor(currentOffset / limit) + 1);
            card.fullOffset = currentOffset;
            card.fullLimit = limit;
            card.fullNextOffset = result.nextOffset != null ? Number(result.nextOffset) : null;
            card.fullPre.textContent = content;
            card.fullMeta.textContent = '第 ' + page + '/' + totalPages + ' 段 · 共 ' + agentUiFormatNumber(totalChars) + ' 字符';
            card.fullPrev.disabled = currentOffset <= 0;
            card.fullNext.disabled = card.fullNextOffset == null;
            card.fullError.hidden = true;
            card.fullView.hidden = false;
        } catch (error) {
            if (!card.element.isConnected) return;
            const message = error && error.message ? error.message : String(error || '未知错误');
            this.showFullResultError(card, '完整结果加载失败：' + agentUiWithPeriod(message));
        } finally {
            card.fullLoading = false;
            card.fullBtn.disabled = false;
            card.fullBtn.textContent = '查看完整结果';
        }
    },

    showFullResultError(card, message) {
        card.fullError.textContent = message;
        card.fullError.hidden = false;
        card.fullView.hidden = true;
        card.fullPrev.disabled = true;
        card.fullNext.disabled = true;
    },

    updateToolCard(card, call, options = {}) {
        if (call && call.tool === 'todo_write') return;
        const history = !!options.history;
        const runId = options.runId || card.runId || null;
        if (runId) card.runId = runId;
        const callId = call.callId || card.callId || '';
        if (callId) card.callId = callId;
        const rawStatus = typeof call.status === 'string' && Object.prototype.hasOwnProperty.call(AGENT_STATUS_LABELS, call.status)
            ? call.status : (call.status ? 'error' : 'pending');
        let status = rawStatus;
        if (history && options.runStatus === 'interrupted') {
            if (status === 'pending' || status === 'running') status = 'interrupted';
            else if (status === 'awaiting_approval') status = 'expired';
        }
        const statusLabel = AGENT_STATUS_LABELS[status] || status;
        const statusIcon = AGENT_STATUS_ICONS[status] || 'ph-wrench';
        const tool = call.tool || '';
        const source = call.source || 'builtin';
        const meta = this.toolMeta(call);

        card.element.dataset.status = status;
        card.element.dataset.tool = tool;
        card.element.dataset.source = source;
        const permissionValue = call.permission || 'auto';
        card.element.dataset.permission = permissionValue;
        if (callId) card.element.dataset.callId = callId;
        card.icon.className = 'ph ' + meta.icon + ' agent-tool-icon';
        agentUiSetText(card.titleEl, meta.title);
        card.titleEl.title = tool && meta.title !== tool ? tool : '';
        const targetText = this.formatTarget(call);
        agentUiSetText(card.targetEl, targetText);
        card.targetEl.hidden = !targetText;
        card.targetEl.title = this.formatTargetTitle(call) || targetText;
        card.statusEl.dataset.status = status;
        card.statusIcon.className = 'ph ' + statusIcon + ' agent-tool-status-icon' + (status === 'running' ? ' agent-spin' : '');
        agentUiSetText(card.statusText, statusLabel);
        if (card.autoBadge) {
            const isAuto = permissionValue === 'auto' && source !== 'mcp';
            card.autoBadge.hidden = !isAuto;
            card.autoBadge.title = isAuto ? '自动执行：读文件和搜索无需确认' : '';
        }
        const terminal = !['pending', 'awaiting_approval', 'running'].includes(status);
        const durationText = terminal && call.durationMs != null ? this.formatDuration(call.durationMs) : '';
        agentUiSetText(card.durationEl, durationText);
        card.durationEl.hidden = !durationText;

        // Purpose
        const purpose = typeof call.purpose === 'string' ? call.purpose : '';
        agentUiSetText(card.purposeText, purpose);
        card.purposeEl.hidden = !purpose;
        const actionLabels = (Array.isArray(call.commandActions) ? call.commandActions : [])
            .map(action => typeof action === 'string' ? action : String((action && (action.label || action.name || action.command || action.type)) || '').trim())
            .filter(Boolean).slice(0, 20);
        if (card.commandActionsEl) {
            if (actionLabels.length) {
                agentUiSetText(card.commandActionsEl, '动作摘要：' + actionLabels.join('、'));
                card.commandActionsEl.hidden = false;
            } else {
                agentUiSetText(card.commandActionsEl, '');
                card.commandActionsEl.hidden = true;
            }
        }

        // v2.5 A: skill tool card — name / body chars / untrusted boundary line.
        if (tool === 'skill') {
            const skillName = String((call.target && call.target.name) || (call.args && call.args.name) || '').slice(0, 80);
            card.element.dataset.skillName = skillName;
            const outChars = Number(call.outputChars);
            const previewChars = typeof call.outputPreview === 'string' ? call.outputPreview.length : 0;
            const bodyChars = Number.isFinite(outChars) && outChars > 0 ? outChars : previewChars;
            agentUiSetText(card.skillMetaEl, '技能：' + (skillName || '—') + (bodyChars > 0 ? ' · 正文 ' + agentUiFormatNumber(bodyChars) + ' 字符' : ''));
            card.skillMetaEl.hidden = false;
            card.skillBoundaryEl.hidden = false;
        } else {
            delete card.element.dataset.skillName;
            card.skillMetaEl.hidden = true;
            card.skillBoundaryEl.hidden = true;
            agentUiSetText(card.skillMetaEl, '');
        }

        // Arguments preview
        let argsText = '';
        let argsTotal = null;
        let argsTruncated = false;
        if (call.args != null) {
            argsText = agentUiSafeStringify(call.args);
            argsTotal = argsText.length;
        } else if (typeof call.argsPreview === 'string' && call.argsPreview) {
            argsText = call.argsPreview;
            argsTruncated = /…$/.test(argsText) || argsText.length > AGENT_PREVIEW_LIMIT;
        } else if (call.argsSummary != null) {
            argsText = agentUiSafeStringify(call.argsSummary);
            argsTotal = argsText.length;
        }
        const hasArgsInfo = call.args != null || (typeof call.argsPreview === 'string' && call.argsPreview) || call.argsSummary != null;
        if (hasArgsInfo) {
            const originalLength = argsTotal != null ? argsTotal : argsText.length;
            if (argsText.length > AGENT_PREVIEW_LIMIT) {
                argsText = argsText.slice(0, AGENT_PREVIEW_LIMIT);
                argsTruncated = true;
            }
            if (!argsText) argsText = '{}';
            agentUiSetText(card.argsPre, argsText);
            card.argsPre.hidden = false;
            if (argsTruncated) {
                card.argsNote.hidden = false;
                const note = argsTotal != null
                    ? '参数过大，仅显示前 4,000 字符（共 ' + agentUiFormatNumber(originalLength) + ' 字符）。'
                    : '参数过大，仅显示前 4,000 字符。';
                agentUiSetText(card.argsNote, note);
            } else {
                card.argsNote.hidden = true;
                agentUiSetText(card.argsNote, '');
            }
        } else {
            card.argsPre.hidden = true;
            agentUiSetText(card.argsPre, '');
            card.argsNote.hidden = false;
            agentUiSetText(card.argsNote, '详细参数未保存在对话摘要中。');
        }

        // Result preview
        const previewSource = typeof call.outputPreview === 'string' ? call.outputPreview : '';
        const totalChars = Number(call.outputChars);
        const hasTotal = call.outputChars != null && Number.isFinite(totalChars) && totalChars >= 0;
        const previewLength = previewSource.length;
        const truncated = call.truncated === true || (hasTotal && totalChars > previewLength);
        const showResult = status === 'ok' || ((status === 'error' || status === 'timeout' || status === 'unknown') && (previewLength > 0 || call.exitCode != null));
        card.resultSection.hidden = !showResult;
        let displayOutput = '';
        if (showResult) {
            displayOutput = previewSource || (status === 'ok' ? '（无输出）' : '');
            agentUiSetText(card.outputPre, displayOutput);
            card.outputPre.hidden = !displayOutput;
            if (truncated && previewSource) {
                const shown = previewSource.replace(/…$/, '').length;
                const shownCount = Math.min(AGENT_PREVIEW_LIMIT, shown);
                const note = hasTotal
                    ? '结果已截断：显示前 ' + agentUiFormatNumber(shownCount) + ' 字符，共 ' + agentUiFormatNumber(totalChars) + ' 字符。'
                    : '结果已截断：显示前 ' + agentUiFormatNumber(shownCount) + ' 字符。';
                agentUiSetText(card.resultNote, note);
                card.resultNote.hidden = false;
            } else {
                card.resultNote.hidden = true;
                agentUiSetText(card.resultNote, '');
            }
        } else {
            agentUiSetText(card.outputPre, '');
            card.outputPre.hidden = true;
            card.resultNote.hidden = true;
            agentUiSetText(card.resultNote, '');
        }
        // v2.5 B: tool output management badges + spill/pruned/repeat notes.
        const spillId = typeof call.spillId === 'string' ? call.spillId.slice(0, 64) : '';
        const hasSpill = call.spilled === true || !!spillId;
        const prunedInfo = call.pruned && typeof call.pruned === 'object' ? call.pruned : null;
        const hasPruned = !!prunedInfo;
        const repeatCount = Number.isFinite(Number(call.repeatCount)) && Number(call.repeatCount) >= 1
            ? Math.floor(Number(call.repeatCount)) : 0;
        card.element.dataset.spillId = spillId;
        card.element.dataset.pruned = hasPruned ? 'true' : 'false';
        card.element.dataset.repeatCount = repeatCount ? String(repeatCount) : '';
        card.badgesEl.hidden = !(hasSpill || hasPruned || repeatCount);
        card.spillBadge.hidden = !hasSpill;
        card.prunedBadge.hidden = !hasPruned;
        card.repeatBadge.hidden = !repeatCount;
        if (repeatCount) agentUiSetText(card.repeatBadge, '重复调用 ×' + repeatCount);
        card.spillInfo.hidden = !hasSpill;
        if (hasSpill) {
            agentUiSetText(card.spillIdCode, spillId || '—');
            const spillChars = Number(call.spillChars);
            agentUiSetText(card.spillInfoRest,
                (Number.isFinite(spillChars) && spillChars > 0 ? ' · 共 ' + agentUiFormatNumber(spillChars) + ' 字符' : '')
                + '；模型可用 read_spill 分段读取。');
        } else {
            agentUiSetText(card.spillIdCode, '');
            agentUiSetText(card.spillInfoRest, '');
        }
        card.prunedNote.hidden = !hasPruned;
        if (hasPruned) {
            const head = Number(prunedInfo.headChars) > 0 ? agentUiFormatNumber(prunedInfo.headChars) : '4,096';
            const tail = Number(prunedInfo.tailChars) > 0 ? agentUiFormatNumber(prunedInfo.tailChars) : '1,024';
            const original = Number(prunedInfo.originalChars) >= 0 ? agentUiFormatNumber(prunedInfo.originalChars) : '—';
            agentUiSetText(card.prunedNote, '已裁剪：保留头 ' + head + ' + 尾 ' + tail + ' 字符（原 ' + original + ' 字符）。');
        } else {
            agentUiSetText(card.prunedNote, '');
        }
        card.repeatNote.hidden = !repeatCount;
        if (repeatCount) {
            const repeatMessage = typeof call.repeatMessage === 'string' && call.repeatMessage
                ? call.repeatMessage.slice(0, 500)
                : '同一工具与参数在窗口内第 ' + repeatCount + ' 次调用，已附重复调用提醒（仅提醒，不拦截）。';
            agentUiSetText(card.repeatNote, repeatMessage);
        } else {
            agentUiSetText(card.repeatNote, '');
        }
        // Exit code (command tools)
        const hasExitCode = call.exitCode != null;
        card.exitCodeEl.hidden = !hasExitCode;
        if (hasExitCode) {
            agentUiSetText(card.exitCodeEl, '退出码 ' + call.exitCode);
            card.exitCodeEl.classList.toggle('is-error', Number(call.exitCode) !== 0);
        }
        // Full result paging button
        const canLoadFull = !!(runId && callId && typeof window !== 'undefined' && window.api && typeof window.api.getAgentToolResult === 'function');
        const showFullButton = !!(showResult && canLoadFull && (truncated || hasSpill || hasPruned) && (previewSource || (hasTotal && totalChars > 0) || hasSpill));
        card.fullBtn.hidden = !showFullButton;
        card.downloadBtn.hidden = !(showResult && canLoadFull && spillId);
        card.downloadBtn.disabled = !spillId || typeof window === 'undefined' || !window.api || typeof window.api.exportAgentToolResult !== 'function';
        card.downloadBtn.title = card.downloadBtn.disabled ? '当前版本不支持下载' : '下载完整结果';
        if (!showFullButton && !card.fullView.hidden) this.closeFullResult(card);

        // Diff preview
        const diffSource = (call.diff && typeof call.diff === 'object') ? call.diff : (options.approvalDiff && typeof options.approvalDiff === 'object' ? options.approvalDiff : null);
        const normalizedDiff = this.normalizeDiff(diffSource);
        if (normalizedDiff) {
            const signature = JSON.stringify([normalizedDiff.additions, normalizedDiff.deletions, normalizedDiff.truncated, normalizedDiff.lines]);
            if (card.diffSignature !== signature) {
                card.diffSection.textContent = '';
                card.diffSection.appendChild(this.renderDiff(normalizedDiff, { title: '变更预览' }));
                card.diffSignature = signature;
            }
            card.diffSection.hidden = false;
        } else {
            card.diffSection.hidden = true;
            if (card.diffSignature !== null) { card.diffSection.textContent = ''; card.diffSignature = null; }
        }

        // Error block & state note
        const errorObj = this.normalizeError(call.error);
        let errorText = '';
        if (status === 'denied' || status === 'timeout' || status === 'error' || status === 'unknown') {
            errorText = this.errorDisplay(call.error, status);
            if (status === 'denied' && !errorObj) errorText = '你拒绝了此操作，未执行。';
            if (status === 'timeout' && !errorObj) errorText = '执行超时，已终止。';
        }
        card.errorEl.hidden = !errorText;
        agentUiSetText(card.errorText, errorText);
        const rawError = errorObj ? [errorObj.code, errorObj.message].filter(Boolean).join('：') : '';
        if (rawError) card.errorEl.title = rawError; else card.errorEl.removeAttribute('title');

        let stateNote = '';
        if (status === 'pending') stateNote = '等待执行…';
        else if (status === 'awaiting_approval') stateNote = '等待你的确认…';
        else if (status === 'running') stateNote = '执行中…';
        else if (status === 'skipped') stateNote = errorObj && errorObj.code === 'not_executed'
            ? '前序工具连续失败导致任务暂停，本工具未执行。'
            : '已达到步数上限，本步工具未执行。';
        else if (status === 'cancelled') stateNote = '已取消，未执行。';
        else if (status === 'interrupted') stateNote = '应用退出时此步骤尚未完成。';
        else if (status === 'expired') stateNote = '审批请求已失效，未执行。需要时请重新发起任务。';
        else if (status === 'unknown') {
            stateNote = errorObj && errorObj.code === 'unknown_tool' ? '' : '应用中断，此操作结果未知，请确认后重试。';
        }
        if ((status === 'error' || status === 'timeout') && tool === 'fetch_url') {
            stateNote = '访问失败，可让 Agent 换个来源重试。';
        }
        card.stateNote.hidden = !stateNote;
        agentUiSetText(card.stateNote, stateNote);

        // Default open/closed state (a user toggle always wins).
        if (card.element.dataset.userToggled !== 'true') {
            const runState = runId ? this._runUiState.get(runId) : null;
            let open = false;
            if (history && runState && Object.prototype.hasOwnProperty.call(runState.cardOpen, callId)) {
                open = !!runState.cardOpen[callId];
            }
            if (card.element.open !== open) card.element.open = open;
        }
    },

    // --------------------------------------------------------------- timeline
    updateSteps(request) {
        const ui = this.ensureActiveStructure(request);
        if (!ui) return;
        const agent = request.agentState;
        if (!agent) return;
        if (request.element) {
            request.element.classList.add('agent-message');
            if (agent.runId) request.element.dataset.runId = agent.runId;
            request.element.dataset.runStatus = agent.paused ? 'needs_user' : 'running';
        }

        // Group live tool calls by step, preserving model order inside each step.
        const callsById = agent.toolCalls && typeof agent.toolCalls === 'object' ? agent.toolCalls : {};
        const order = Array.isArray(agent.toolOrder) ? agent.toolOrder : [];
        const toolSteps = new Map();
        for (const callId of order) {
            const call = callsById[callId];
            if (!call) continue;
            const step = Number(call.step) || 1;
            if (!toolSteps.has(step)) toolSteps.set(step, []);
            toolSteps.get(step).push(call);
        }
        const subagents = Array.isArray(agent.subagents) ? agent.subagents : [];
        if (toolSteps.size > 0 || subagents.length > 0) {
            this.ensureProcess(ui, request);
            this.syncTodoPanel(ui, agent);
            this.syncSubagentCards(ui, agent);
            const approvalsByCall = new Map();
            for (const approval of Object.values(agent.approvals || {})) {
                if (approval && approval.callId) approvalsByCall.set(approval.callId, approval);
            }
            const sortedSteps = Array.from(toolSteps.keys()).sort((a, b) => a - b);
            for (const stepNumber of sortedSteps) {
                const stepNode = this.ensureStepNode(ui, stepNumber);
                if (!stepNode) continue;
                const calls = toolSteps.get(stepNumber);
                const endedInfo = agent.stepEnds && agent.stepEnds[stepNumber];
                const stepRunning = !endedInfo && !agent.paused;
                const activityInfo = this.describeStepActivity(calls, { running: stepRunning });
                for (const call of calls) {
                    // todo_write is shown in the dedicated todo panel, never as
                    // an ordinary tool card (still counted in toolOrder).
                    if (call.tool === 'todo_write') continue;
                    let card = ui.cardNodes.get(call.callId);
                    if (!card) {
                        card = this.createToolCard(call, { runId: agent.runId || null });
                        ui.cardNodes.set(call.callId, card);
                        stepNode.cards.appendChild(card.element);
                    }
                    const approval = approvalsByCall.get(call.callId);
                    this.updateToolCard(card, call, {
                        history: false,
                        runId: agent.runId || null,
                        approvalDiff: approval && approval.diff ? approval.diff : null
                    });
                }
                if (stepNode.details) {
                    if (stepNode.details.dataset.userToggled === 'true') {
                        if (stepNode.details.dataset.desiredOpen === 'true') stepNode.details.open = true;
                        else if (stepNode.details.dataset.desiredOpen === 'false') stepNode.details.open = false;
                    } else {
                        stepNode.details.open = false;
                    }
                    stepNode.details.dataset.status = activityInfo.hasError ? 'error' : (endedInfo ? 'ok' : 'running');
                }
                if (stepNode.icon) stepNode.icon.className = 'ph ' + activityInfo.icon + ' agent-activity-icon';
                agentUiSetText(stepNode.title, activityInfo.label);
                // Step narration: only completed (or previous) steps live in the step record;
                // the currently streaming step's text stays in the answer area.
                let narration = '';
                const buffers = agent.stepTextBuffers || {};
                const buffer = buffers[stepNumber];
                const ended = !!(agent.stepEnds && agent.stepEnds[stepNumber]);
                if (buffer && (ended || agent.currentStep !== stepNumber)) {
                    narration = typeof buffer.text === 'function' ? buffer.text() : String(buffer || '');
                }
                if (narration) {
                    const trimmed = narration.length > AGENT_PREVIEW_LIMIT ? narration.slice(0, AGENT_PREVIEW_LIMIT) + '…' : narration;
                    agentUiSetText(stepNode.text, trimmed);
                    stepNode.text.hidden = false;
                } else {
                    agentUiSetText(stepNode.text, '');
                    stepNode.text.hidden = true;
                }
                let metaText = '';
                if (endedInfo) {
                    const parts = [];
                    if (endedInfo.durationMs != null) {
                        const duration = this.formatDuration(endedInfo.durationMs);
                        if (duration) parts.push('耗时 ' + duration);
                    }
                    const usage = endedInfo.usage || {};
                    const tokens = usage.total_tokens != null
                        ? usage.total_tokens
                        : (usage.prompt_tokens != null || usage.completion_tokens != null
                            ? Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0) : null);
                    if (tokens != null) parts.push(agentUiFormatNumber(tokens) + ' tokens');
                    metaText = parts.join(' · ');
                    stepNode.section.dataset.done = 'true';
                } else {
                    stepNode.section.dataset.done = 'false';
                }
                agentUiSetText(stepNode.meta, metaText);
            }
            ui.process.dataset.userToggled = ui.process.dataset.userToggled || 'false';
            const toolCount = order.filter(id => callsById[id]).length;
            const statsText = ui.stepNodes.size + ' 步 · ' + toolCount + ' 次工具调用' +
                (subagents.length ? ' · ' + subagents.length + ' 个子 Agent' : '');
            agentUiSetText(ui.processStats, statsText);
            const state = agent.paused ? 'needs_user' : 'running';
            this.applyProcessState({
                details: ui.process,
                stateEl: ui.processState,
                stateIcon: ui.processStateIcon,
                stateText: ui.processStateText
            }, state, !!(agent.backend && agent.backend !== 'builtin') ? { backend: agent.backend } : false);
            if (ui.activityStatus) {
                const runningTools = order.map(id => callsById[id]).filter(c => c && (c.status === 'running' || c.status === 'pending'));
                const phaseText = agent.paused ? '等待你的决定…'
                    : (runningTools.length ? '正在执行工具…' : '正在思考下一步…');
                const textEl = ui.activityStatus.querySelector ? ui.activityStatus.querySelector('.agent-activity-live-text') : null;
                if (textEl) agentUiSetText(textEl, phaseText);
                else ui.activityStatus.textContent = phaseText;
                ui.activityStatus.hidden = false;
            }
            this.applyProcessPermission({
                permBadge: ui.processPermission
            }, agent.permissionMode || this.getChatPermissionMode(this.currentChat()));
        }

        this.syncNotices(ui, request, agent);
        this.syncPausePanel(ui, agent);
        this.syncApprovals(request, agent);

        let liveText = '';
        if (agent.backend && agent.backend !== 'builtin') {
            // AC-15: no "步骤 N/20" for external runs.
            const engineName = (typeof externalBackendName === 'function' && agent.backend) ? externalBackendName(agent.backend) : 'Codex';
            if (agent.paused) liveText = engineName + ' · 等待你的决定';
            else if (agent.approvals && Object.keys(agent.approvals).length) liveText = engineName + ' · 等待确认';
            else liveText = engineName + ' · 正在执行';
        } else if (agent.paused) liveText = '任务已暂停，等待你的决定。';
        else if (agent.approvals && Object.keys(agent.approvals).length) liveText = '等待你的确认。';
        else {
            const rawMax = Number(agent.maxSteps);
            const hasCap = Number.isFinite(rawMax) && rawMax > 0;
            const step = hasCap ? Math.min(Number(agent.currentStep) || 1, rawMax) : (Number(agent.currentStep) || 1);
            liveText = hasCap ? ('步骤 ' + step + '/' + rawMax) : ('步骤 ' + step);
        }
        if (liveText !== ui.lastLiveText) {
            ui.lastLiveText = liveText;
            agentUiSetText(ui.live, liveText);
        }
    },

    syncNotices(ui, request, agent) {
        const notices = Array.isArray(agent.notices) ? agent.notices : [];
        for (let index = ui.noticeCount; index < notices.length; index++) {
            const notice = notices[index] || {};
            const level = notice.level === 'warn' ? 'warn' : 'info';
            const line = agentUiEl('div', 'agent-notice agent-notice-' + level);
            line.dataset.level = level;
            if (notice.code) line.dataset.code = String(notice.code);
            const fallback = {
                no_workspace: '未选择工作区，文件类工具不可用。请先在对话顶部选择工作区。',
                needs_user: '任务已暂停，等待你的决定。',
                max_steps: '已达到最大步数，任务已停止。可以发送“继续”继续完成。'
            };
            line.textContent = notice.message || fallback[notice.code] || (notice.code ? '提示：' + notice.code : '提示');
            ui.notices.appendChild(line);
        }
        if (notices.length > ui.noticeCount) {
            ui.noticeCount = notices.length;
            ui.notices.hidden = false;
        }
        if (agent.limit && !ui.limitShown) {
            const kind = agent.limit.kind || 'max_steps';
            // v2.4 D: a subagent's budget limit is reported on the child card;
            // the parent run keeps going, so no parent "task stopped" notice.
            if (agent.limit.scope === 'subagent') {
                ui.limitShown = false;
            } else {
                ui.limitShown = true;
                const duplicate = kind === 'max_steps' && notices.some(item => item && item.code === 'max_steps');
                if (!duplicate) {
                    const copy = kind === 'max_steps'
                        ? '已达到最大步数，任务已停止。可以发送“继续”继续完成。'
                        : (kind === 'max_tool_calls'
                            ? '已达到单次工具调用上限，任务已停止。'
                            : (kind === 'context' ? '已达到上下文上限，任务已停止。' : '已达到 token 用量上限，任务已停止。'));
                    const line = agentUiEl('div', 'agent-notice agent-notice-warn agent-notice-limit', copy);
                    line.dataset.level = 'warn';
                    line.dataset.code = 'limit_' + kind;
                    ui.notices.appendChild(line);
                }
                ui.notices.hidden = false;
            }
        }
    },

    syncPausePanel(ui, agent) {
        if (agent && agent.paused) {
            const paused = agent.paused;
            const signature = [paused.tool || '', paused.count || '', paused.lastError || '', paused.step || ''].join('|');
            if (ui.pauseSignature !== signature) {
                const prev = ui.pauseHost.querySelector('.agent-pause-panel');
                const panel = this.createPausePanel({
                    tool: paused.tool,
                    count: paused.count,
                    lastError: paused.lastError,
                    step: paused.step,
                    runId: (agent && agent.runId) || ui.runId || null
                });
                if (prev) prev.replaceWith(panel);
                else ui.pauseHost.appendChild(panel);
                ui.pauseSignature = signature;
            }
            ui.pauseHost.hidden = false;
        } else if (ui.pauseSignature) {
            ui.pauseHost.textContent = '';
            ui.pauseHost.hidden = true;
            ui.pauseSignature = '';
        }
    },

    createPausePanel(info = {}) {
        const panel = agentUiEl('div', 'agent-pause-panel');
        panel.dataset.state = 'needs_user';
        const content = agentUiEl('div', 'agent-pause-content');
        content.append(agentUiEl('div', 'agent-pause-title', '任务已暂停，等待你的决定'));
        const rawTool = typeof info.tool === 'string' && info.tool ? info.tool : '';
        const toolDisplay = rawTool ? ((AGENT_TOOL_META[rawTool] && AGENT_TOOL_META[rawTool].title) || rawTool) : '';
        const count = Number(info.count) > 0 ? Number(info.count) : 3;
        const desc = toolDisplay
            ? '工具「' + toolDisplay + '」连续失败 ' + count + ' 次，后续调用未执行。请检查原因后继续，或停止本次任务。'
            : '同一工具连续失败 3 次，后续调用未执行。请检查原因后继续，或停止本次任务。';
        content.appendChild(agentUiEl('div', 'agent-pause-desc', desc));
        if (info.lastError) content.appendChild(agentUiEl('div', 'agent-pause-error', '最后错误：' + info.lastError));
        const feedback = agentUiEl('div', 'agent-pause-feedback');
        feedback.hidden = true;
        const actions = agentUiEl('div', 'agent-pause-actions');
        const stopBtn = agentUiEl('button', 'btn btn-ghost btn-sm agent-pause-stop', '停止');
        stopBtn.type = 'button';
        stopBtn.dataset.action = 'stop';
        stopBtn.title = '停止本次任务';
        stopBtn.setAttribute('aria-label', '停止本次任务');
        const continueBtn = agentUiEl('button', 'btn btn-primary btn-sm agent-pause-continue', '继续');
        continueBtn.type = 'button';
        continueBtn.dataset.action = 'continue';
        continueBtn.title = '立即继续执行本次任务（无需在输入框再按回车）';
        continueBtn.setAttribute('aria-label', '直接继续执行本次任务');
        actions.append(stopBtn, continueBtn);
        panel.append(content, actions, feedback);

        stopBtn.addEventListener('click', () => {
            if (typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy())) {
                if (typeof stopChatRequests === 'function') stopChatRequests();
                return;
            }
            panel.dataset.decision = 'stop';
            stopBtn.disabled = true;
            continueBtn.disabled = true;
            feedback.hidden = false;
            feedback.textContent = '已停止本次任务。';
        });
        continueBtn.addEventListener('click', async () => {
            if (continueBtn.disabled) return;
            stopBtn.disabled = true;
            continueBtn.disabled = true;
            feedback.hidden = false;
            feedback.textContent = '正在继续执行任务…';
            let runId = info.runId ? String(info.runId) : '';
            if (!runId) {
                try {
                    const chat = state.chats && state.chats.find(c => c && c.id === state.currentChatId);
                    const list = chat && Array.isArray(chat.messages) ? chat.messages : [];
                    for (let i = list.length - 1; i >= 0; i--) {
                        if (list[i] && list[i].role === 'assistant' && list[i].agent && list[i].agent.runId) { runId = String(list[i].agent.runId); break; }
                    }
                } catch (_) {}
            }
            let resumeError = '';
            if (runId && typeof Agent !== 'undefined' && typeof Agent.continueRun === 'function') {
                try {
                    const res = await Agent.continueRun(runId);
                    if (res && res.ok) {
                        panel.dataset.decision = 'continue';
                        feedback.textContent = '已直接继续执行本次任务（正在后台续跑）。';
                        return;
                    }
                    resumeError = (res && res.error) ? String(res.error) : '';
                } catch (err) {
                    resumeError = String((err && err.message) || err || '');
                }
            }
            // Fallback: send "继续" immediately without leaving it in the composer.
            const input = document.getElementById('message-input');
            if (input && typeof sendMessage === 'function' && !(typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy()))) {
                const draft = input.value || '';
                input.value = '继续';
                input.dispatchEvent(new Event('input', { bubbles: true }));
                sendMessage();
                if (input.value === '' || input.value === '继续') {
                    input.value = (draft.trim() && draft.trim() !== '继续') ? draft : '';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                }
                panel.dataset.decision = 'continue';
                feedback.textContent = '已直接发送继续指令，正在执行（无需再按回车）。';
                return;
            }
            stopBtn.disabled = false;
            continueBtn.disabled = false;
            feedback.textContent = resumeError ? ('暂时无法继续：' + resumeError) : '当前任务正在运行或暂时无法继续。';
        });
        return panel;
    },

    // ------------------------------------------------------------- active text
    renderActiveRequest(request) {
        const ui = this.ensureActiveStructure(request);
        if (!ui) return;
        const agent = request.agentState || null;
        const showThinking = request.enableThinking !== false && state.settings.enableThinking !== false;
        const richLimit = typeof RICH_TEXT_LIMIT === 'number' ? RICH_TEXT_LIMIT : 30000;
        const reasoning = request.reasoning ? request.reasoning.text() : '';
        // Thinking block (existing appearance, kept separate from tool steps).
        if (showThinking && reasoning) {
            if (reasoning.length > richLimit) {
                if (!ui.thinkingLong) {
                    ui.thinkingHost.textContent = '';
                    const details = agentUiEl('details', 'thinking-block');
                    details.open = false;
                    const summaryEl = agentUiEl('summary', '', '');
                    summaryEl.appendChild(agentUiEl('span', 'thinking-title', '思考过程'));
                    summaryEl.appendChild(agentUiEl('span', 'thinking-preview', reasoning.replace(/\s+/g, ' ').trim().slice(0, 60)));
                    details.appendChild(summaryEl);
                    if (typeof createLongTextView === 'function') {
                        const view = createLongTextView(request.reasoning, true);
                        details.appendChild(view.element);
                        ui.thinkingLong = { details, view };
                    } else {
                        const pre = agentUiEl('pre', 'long-text-content', reasoning);
                        details.appendChild(pre);
                        ui.thinkingLong = { details, view: null, pre };
                    }
                    ui.thinkingHost.appendChild(details);
                    ui.thinkingHost.hidden = false;
                } else if (ui.thinkingLong.view) {
                    ui.thinkingLong.view.update();
                } else if (ui.thinkingLong.pre) {
                    agentUiSetText(ui.thinkingLong.pre, reasoning);
                }
            } else if (ui.thinkingLong) {
                ui.thinkingLong = null;
                ui.thinkingText = null;
                ui.thinkingHost.textContent = '';
                ui.thinkingHost.hidden = true;
            }
            if (!ui.thinkingLong) {
                if (ui.thinkingText !== reasoning) {
                    ui.thinkingText = reasoning;
                    ui.thinkingHost.textContent = '';
                    const details = agentUiEl('details', 'thinking-block');
                    details.open = false;
                    const summaryEl2 = agentUiEl('summary', '', '');
                    summaryEl2.appendChild(agentUiEl('span', 'thinking-title', '思考过程'));
                    summaryEl2.appendChild(agentUiEl('span', 'thinking-preview', reasoning.replace(/\s+/g, ' ').trim().slice(0, 60)));
                    details.appendChild(summaryEl2);
                    const content = agentUiEl('div', 'thinking-content markdown-body');
                    if (typeof renderMarkdownSafe === 'function') content.innerHTML = renderMarkdownSafe(reasoning);
                    else content.textContent = reasoning;
                    details.appendChild(content);
                    ui.thinkingHost.appendChild(details);
                }
                ui.thinkingHost.hidden = false;
            }
        } else if (!ui.thinkingLong && ui.thinkingHost.firstChild) {
            ui.thinkingText = null;
            ui.thinkingHost.textContent = '';
            ui.thinkingHost.hidden = true;
        } else if (ui.thinkingLong) {
            ui.thinkingLong = null;
            ui.thinkingHost.textContent = '';
            ui.thinkingHost.hidden = true;
        }

        // Current step's streamed text only; earlier step narration lives in its step card.
        let answerText = '';
        let answerBuffer = null;
        if (agent && agent.stepTextBuffers) {
            const step = Number(agent.currentStep) || 1;
            const buffer = agent.stepTextBuffers[step];
            if (buffer) {
                answerBuffer = buffer;
                answerText = typeof buffer.text === 'function' ? buffer.text() : String(buffer || '');
            }
        } else {
            answerText = request.content ? request.content.text() : '';
            answerBuffer = request.content || null;
        }
        if (!answerText) {
            if (ui.answerLong) { ui.answerLong = null; ui.answerLongStep = null; }
            ui.answerRenderedText = null;
            ui.answer.textContent = '';
            ui.answer.hidden = true;
            return;
        }
        ui.answer.hidden = false;
        if (answerText.length > richLimit) {
            const step = agent ? (Number(agent.currentStep) || 1) : 1;
            if (!ui.answerLong || ui.answerLongStep !== step) {
                ui.answer.textContent = '';
                if (typeof createLongTextView === 'function') {
                    const view = createLongTextView(answerBuffer || new MessageTextBuffer(answerText), true);
                    ui.answer.appendChild(view.element);
                    ui.answerLong = { step, view };
                } else {
                    const pre = agentUiEl('pre', 'long-text-content', answerText);
                    ui.answer.appendChild(pre);
                    ui.answerLong = { step, view: null, pre };
                }
                ui.answerLongStep = step;
                ui.answerRenderedText = null;
            } else if (ui.answerLong.view) {
                ui.answerLong.view.update();
            } else if (ui.answerLong.pre) {
                agentUiSetText(ui.answerLong.pre, answerText);
            }
        } else {
            if (ui.answerLong) {
                ui.answerLong = null;
                ui.answerLongStep = null;
                ui.answer.textContent = '';
                ui.answerRenderedText = null;
            }
            if (ui.answerRenderedText !== answerText) {
                ui.answerRenderedText = answerText;
                if (typeof renderMarkdownSafe === 'function') ui.answer.innerHTML = renderMarkdownSafe(answerText);
                else ui.answer.textContent = answerText;
            }
        }
    },

    // ---------------------------------------------------------------- history
    normalizeDiff(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const sourceLines = Array.isArray(raw.lines) ? raw.lines : [];
        let truncated = raw.truncated === true;
        const lines = [];
        let hasNumbers = false;
        for (const sourceLine of sourceLines) {
            if (lines.length >= AGENT_DIFF_MAX_LINES) { truncated = true; break; }
            let type = 'context';
            let oldNumber = null;
            let newNumber = null;
            let text = '';
            if (typeof sourceLine === 'string') {
                const prefix = sourceLine.charAt(0);
                if (prefix === '+') { type = 'add'; text = sourceLine.slice(1); }
                else if (prefix === '-') { type = 'del'; text = sourceLine.slice(1); }
                else if (prefix === ' ') { type = 'context'; text = sourceLine.slice(1); }
                else { type = 'context'; text = sourceLine; }
            } else if (sourceLine && typeof sourceLine === 'object') {
                const rawType = String(sourceLine.type || 'context').toLowerCase();
                if (rawType === 'add' || rawType === 'insert' || rawType === '+') type = 'add';
                else if (rawType === 'remove' || rawType === 'del' || rawType === 'delete' || rawType === '-') type = 'del';
                else type = 'context';
                oldNumber = sourceLine.oldNumber ?? sourceLine.oldLine ?? sourceLine.old_number ?? null;
                newNumber = sourceLine.newNumber ?? sourceLine.newLine ?? sourceLine.new_number ?? null;
                text = sourceLine.text != null ? String(sourceLine.text) : '';
            } else {
                continue;
            }
            if (oldNumber != null || newNumber != null) hasNumbers = true;
            lines.push({ type, oldNumber, newNumber, text });
        }
        const additions = Number.isFinite(Number(raw.additions)) ? Number(raw.additions) : lines.filter(line => line.type === 'add').length;
        const deletions = Number.isFinite(Number(raw.deletions)) ? Number(raw.deletions) : lines.filter(line => line.type === 'del').length;
        if (!lines.length && !additions && !deletions) return null;
        return { additions, deletions, lines, truncated, hasNumbers };
    },

    renderDiff(normalized, options = {}) {
        if (!normalized) return null;
        const root = agentUiEl('div', 'agent-diff');
        root.dataset.truncated = normalized.truncated ? 'true' : 'false';
        if (!normalized.hasNumbers) root.dataset.noNumbers = 'true';
        const head = agentUiEl('div', 'agent-diff-head');
        head.append(agentUiEl('span', 'agent-diff-title', options.title || '变更预览'));
        head.append(agentUiEl('span', 'agent-diff-stats', '新增 ' + normalized.additions + ' 行 · 删除 ' + normalized.deletions + ' 行'));
        root.appendChild(head);
        if (normalized.lines.length) {
            const body = agentUiEl('div', 'agent-diff-body');
            body.setAttribute('role', 'group');
            body.setAttribute('tabindex', '0');
            body.setAttribute('aria-label', '变更预览：新增 ' + normalized.additions + ' 行，删除 ' + normalized.deletions + ' 行');
            for (const line of normalized.lines) {
                const row = agentUiEl('div', 'agent-diff-line ' + line.type);
                const gutter = agentUiEl('span', 'agent-diff-gutter');
                gutter.setAttribute('aria-hidden', 'true');
                const oldNum = agentUiEl('span', 'agent-diff-num agent-diff-old', line.oldNumber != null ? String(line.oldNumber) : '');
                const newNum = agentUiEl('span', 'agent-diff-num agent-diff-new', line.newNumber != null ? String(line.newNumber) : '');
                const sign = agentUiEl('span', 'agent-diff-sign', line.type === 'add' ? '+' : (line.type === 'del' ? '−' : ' '));
                gutter.append(oldNum, newNum, sign);
                const code = agentUiEl('code', 'agent-diff-code');
                const srPrefix = agentUiEl('span', 'sr-only', line.type === 'add' ? '新增行：' : (line.type === 'del' ? '删除行：' : '未变更：'));
                code.append(srPrefix, document.createTextNode(line.text));
                row.append(gutter, code);
                body.appendChild(row);
            }
            root.appendChild(body);
        }
        const truncated = agentUiEl('p', 'agent-diff-truncated', '仅显示前 200 行，变更过大。完整内容请打开目标文件查看。');
        truncated.hidden = !normalized.truncated;
        root.appendChild(truncated);
        return root;
    },

    getAnswerText(scroll) {
        if (!scroll) return '';
        const nodes = Array.from(scroll.children).filter(el =>
            el.classList.contains('markdown-body') || el.classList.contains('long-content-slot') || el.classList.contains('agent-answer'));
        return nodes.map(el => el.textContent || '').join('\n');
    },

    parsePauseInfo(agent, answerText) {
        const source = String(answerText || '');
        const match = /工具「([^」]+)」连续失败\s*(\d+)\s*次/.exec(source);
        let tool = match ? match[1] : '';
        const count = match ? Number(match[2]) || 3 : 3;
        if (!tool && agent && Array.isArray(agent.steps)) {
            const calls = [];
            for (const step of agent.steps) {
                for (const call of (step && Array.isArray(step.toolCalls) ? step.toolCalls : [])) calls.push(call);
            }
            const tail = calls.slice(-3);
            if (tail.length === 3 && tail.every(call => call && call.tool === tail[0].tool && ['error', 'timeout', 'denied', 'unknown'].includes(call.status))) {
                tool = tail[0].tool;
            }
        }
        const errorMatch = /最后错误：([^\n]+)/.exec(source);
        const display = tool ? ((AGENT_TOOL_META[tool] && AGENT_TOOL_META[tool].title) || tool) : '';
        return { tool, toolDisplay: display, count, lastError: errorMatch ? errorMatch[1].trim() : '' };
    },

    buildRunStatusCopy(state, agent, answerText, errorText) {
        const steps = agent && Array.isArray(agent.steps) ? agent.steps : [];
        const stepNumbers = steps.map(step => Number(step && step.step)).filter(Number.isFinite);
        const lastStep = stepNumbers.length ? Math.max(...stepNumbers) : null;
        if (state === 'cancelled') return '已停止。未完成的步骤已取消（不会执行）；已写入的文件不会回滚，已生成的内容已保留。';
        if (state === 'max_steps') {
            let limit = null;
            const parsed = /最大步数（\s*(\d+)\s*步/.exec(String(answerText || ''));
            if (parsed) limit = parsed[1];
            else if (lastStep) limit = String(lastStep);
            if (limit) return '已达到最大步数（' + limit + ' 步），任务已停止。可以发送“继续”继续完成。';
            return '已达到最大步数，任务已停止。可以发送“继续”继续完成。';
        }
        if (state === 'interrupted') {
            const parsed = /第\s*(\d+)\s*步/.exec(String(answerText || ''));
            const step = parsed ? parsed[1] : (lastStep ? String(lastStep) : '');
            if (step) return '上次执行在步骤 ' + step + ' 被中断，未完成的操作结果未知；已写入的文件不会回滚。';
            return '上次执行被中断，未完成的操作结果未知；已写入的文件不会回滚。';
        }
        if (state === 'error') {
            const message = agentUiTrimPeriod(errorText || '');
            if (message) return '执行出错：' + message + '。已保留已完成的步骤和已生成的内容。';
            return '执行出错，任务已停止。已保留已完成的步骤和已生成的内容。';
        }
        if (state === 'degraded') return '当前模型未能调用工具，本次已按普通回答完成。';
        if (state === 'needs_user') {
            const info = this.parsePauseInfo(agent, answerText);
            const tool = info.toolDisplay || info.tool;
            return tool
                ? '工具「' + tool + '」连续失败 ' + info.count + ' 次，任务已暂停。等待你的决定。'
                : '任务已暂停：同一工具连续失败 3 次，等待你的决定。';
        }
        return '';
    },

    createRunStatusElement(state, text) {
        const meta = AGENT_RUN_META[state] || { icon: 'ph-info', label: '' };
        const el = agentUiEl('div', 'agent-run-status');
        el.dataset.state = state;
        el.setAttribute('role', 'status');
        el.appendChild(agentUiIcon(meta.icon, 'agent-run-status-icon'));
        el.appendChild(agentUiEl('span', 'agent-run-status-text', text));
        return el;
    },

    appendHistoryTimeline(wrapper, agent) {
        if (!wrapper || !agent || typeof agent !== 'object') return;
        const scroll = wrapper.querySelector?.('.message-scroll');
        if (!scroll) return;
        const runStatus = this.normalizeRunStatus(agent.status);
        wrapper.classList.add('agent-message');
        if (agent.runId) wrapper.dataset.runId = String(agent.runId);
        wrapper.dataset.runStatus = runStatus;

        // The final answer rendered by chat.js is the first content in the scroll.
        // Mark it with the stable selector and keep it ahead of the process block.
        for (const child of Array.from(scroll.children)) {
            if (child.classList.contains('markdown-body') || child.classList.contains('long-content-slot')) {
                child.classList.add('agent-answer');
            }
            if (child.classList.contains('tool-status')) child.remove();
        }
        const answerText = this.getAnswerText(scroll);
        const errorEl = Array.from(scroll.children).find(el => el.classList.contains('message-error'));
        const errorText = errorEl ? String(errorEl.dataset.errorMessage || (errorEl.querySelector('.agent-error-summary') || {}).textContent || '').replace(/^❌\s*/, '').replace(/^请求失败：/, '').trim() : '';
        // The Agent status row below replaces these generic chat.js notices for
        // terminal Agent states; avoid showing the same message twice.
        if (runStatus === 'error' && errorEl) errorEl.remove();
        if (runStatus === 'needs_user' || runStatus === 'max_steps' || runStatus === 'interrupted') {
            for (const child of Array.from(scroll.children)) {
                if (child.classList.contains('message-warning')) child.remove();
            }
        }

        if (runStatus !== 'completed') {
            const copy = this.buildRunStatusCopy(runStatus, agent, answerText, errorText);
            if (copy) scroll.appendChild(this.createRunStatusElement(runStatus, copy));
        }

        if (runStatus === 'needs_user') {
            const pauseInfo = this.parsePauseInfo(agent, answerText);
            const panel = this.createPausePanel(pauseInfo);
            scroll.appendChild(panel);
        }

        const steps = Array.isArray(agent.steps) ? agent.steps.filter(step =>
            step && Array.isArray(step.toolCalls) && step.toolCalls.length > 0) : [];
        const visibleSteps = steps.length ? steps : (Array.isArray(agent.steps) ? agent.steps.filter(step =>
            step && (typeof step.content === 'string' || typeof step.text === 'string') && (step.content || step.text)) : []);
        const hasTodos = !!(agent.todos && typeof agent.todos === 'object' && Array.isArray(agent.todos.items) && agent.todos.items.length);
        const historySubagents = Array.isArray(agent.subagents) ? agent.subagents.filter(item => item && typeof item === 'object' && item.subagentId) : [];
        const hasSubagents = historySubagents.length > 0;
        let processBodyForRecord = null;
        if (visibleSteps.length || hasTodos || hasSubagents) {
            const toolCount = visibleSteps.reduce((count, step) => count + (Array.isArray(step.toolCalls) ? step.toolCalls.length : 0), 0);
            const shell = this.createProcessShell();
            processBodyForRecord = shell.body;
            const details = shell.details;
            details.classList.add('agent-steps-block');
            shell.summary.classList.add('agent-steps-summary');
            shell.body.classList.add('agent-steps-history');
            const runId = agent.runId || wrapper.dataset.runId || null;
            details.dataset.state = runStatus;
            details.dataset.userToggled = 'false';
            agentUiSetText(shell.title, '执行过程');
            agentUiSetText(shell.stats, visibleSteps.length + ' 步 · ' + toolCount + ' 次工具调用' +
                (hasSubagents ? ' · ' + historySubagents.length + ' 个子 Agent' : ''));
            const runState = runId ? this._runUiState.get(runId) : null;
            const openHistory = !(runState && runState.processOpen === false);
            details.open = openHistory;
            shell.summary.addEventListener('click', () => {
                details.dataset.userToggled = 'true';
                setTimeout(() => {
                    if (runId) AgentUi.rememberProcessOpen(runId, details.open);
                }, 0);
            });
            if (agent.stepsTruncated) {
                shell.body.appendChild(agentUiEl('p', 'agent-process-truncated-note',
                    '步骤摘要过长，仅显示前 ' + toolCount + ' 次工具调用。完整记录请查看运行记录。'));
            }
            if (hasTodos) {
                const todoPanel = this.createTodoPanel(agent.todos);
                if (todoPanel) shell.body.appendChild(todoPanel);
            }
            // v2.4 C: history order is todo → subagent cards → steps (spec §1.2/§3.3).
            for (const sub of historySubagents) {
                const card = this.createSubagentCard(sub, { history: true });
                shell.body.appendChild(card.element);
            }
            for (const step of visibleSteps) {
                const stepNumber = Number(step.step) || 1;
                const stepNode = this.createStepShell(stepNumber);
                const usage = step.usage || {};
                const parts = [];
                if (step.durationMs != null) {
                    const duration = this.formatDuration(step.durationMs);
                    if (duration) parts.push('耗时 ' + duration);
                }
                const tokens = usage.total_tokens != null
                    ? usage.total_tokens
                    : (usage.prompt_tokens != null || usage.completion_tokens != null
                        ? Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0) : null);
                if (tokens != null) parts.push(agentUiFormatNumber(tokens) + ' tokens');
                agentUiSetText(stepNode.meta, parts.join(' · '));
                const narration = typeof step.content === 'string' ? step.content : (typeof step.text === 'string' ? step.text : '');
                if (narration) {
                    const trimmed = narration.length > AGENT_PREVIEW_LIMIT ? narration.slice(0, AGENT_PREVIEW_LIMIT) + '…' : narration;
                    agentUiSetText(stepNode.text, trimmed);
                    stepNode.text.hidden = false;
                }
                const activityInfo = this.describeStepActivity(step.toolCalls, { running: false });
                agentUiSetText(stepNode.title, activityInfo.label);
                if (stepNode.icon) stepNode.icon.className = 'ph ' + activityInfo.icon + ' agent-activity-icon';
                if (stepNode.details) {
                    stepNode.details.dataset.status = activityInfo.hasError ? 'error' : 'ok';
                    stepNode.details.open = false;
                }
                for (const call of (Array.isArray(step.toolCalls) ? step.toolCalls : [])) {
                    if (!call) continue;
                    if (call.tool === 'todo_write') continue;
                    const card = this.createToolCard(call, { runId });
                    this.updateToolCard(card, call, { history: true, runId, runStatus: agent.status });
                    stepNode.cards.appendChild(card.element);
                }
                shell.body.appendChild(stepNode.section);
            }
            shell.details.dataset.state = runStatus;
            this.applyProcessState(shell, runStatus, !!(agent.backend && agent.backend !== 'builtin') ? { backend: agent.backend } : false);
            this.applyProcessPermission(shell, agent.permissionMode || this.getChatPermissionMode(this.currentChat()));
            const answerAnchor = Array.from(scroll.children || []).find(el =>
                el && el.classList && el.classList.contains('agent-answer'));
            scroll.insertBefore(details, answerAnchor || null);
        }

        // M3: per-run record entry. It is a collapsed <details> that loads the
        // full record (including the parts omitted from the bounded summary)
        // on first open, so history rendering stays light.
        const recordRunId = agent.runId || wrapper.dataset.runId || null;
        if (recordRunId) {
            // Avoid duplicate run-record (search descendants too since nested in process body).
            const candidateEls = (processBodyForRecord ? Array.from(processBodyForRecord.children || []) : [])
                .concat(Array.from(scroll.children || []));
            const already = candidateEls.some(el => el && el.classList && el.classList.contains('agent-run-record')
                && String(el.dataset.scope || '') !== 'subagent' && String(el.dataset.runId || '') === String(recordRunId));
            if (!already) {
                const nested = !!processBodyForRecord;
                const recordEl = this.createRunRecordElement(recordRunId, {
                    meta: nested ? '完整记录与诊断' : this.describeRunRecordMeta(agent),
                    status: runStatus,
                    compact: nested
                });
                // Mount inside the process body so 执行过程 / 运行记录 are ONE compact section.
                (processBodyForRecord || scroll).appendChild(recordEl);
            }
        }
    },

    // ------------------------------------------------------------- M3 recovery
    recoveryDismissedIds() {
        if (this._recoveryDismissedCache) return this._recoveryDismissedCache;
        const set = new Set();
        try {
            if (typeof localStorage !== 'undefined') {
                const raw = localStorage.getItem(AGENT_RECOVERY_STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        for (const id of parsed) if (typeof id === 'string' && id) set.add(id);
                    }
                }
            }
        } catch (_) { /* storage unavailable: fall back to an in-memory marker */ }
        this._recoveryDismissedCache = set;
        return set;
    },

    hasRecoveryDismissed(runId) {
        if (!runId) return false;
        return this.recoveryDismissedIds().has(String(runId));
    },

    markRecoveryDismissed(runId) {
        if (!runId) return;
        const set = this.recoveryDismissedIds();
        set.add(String(runId));
        let ids = Array.from(set);
        if (ids.length > 200) ids = ids.slice(ids.length - 200);
        this._recoveryDismissedCache = new Set(ids);
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(AGENT_RECOVERY_STORAGE_KEY, JSON.stringify(ids));
            }
        } catch (_) { /* marker still lives for this session */ }
    },

    normalizeRunList(result) {
        const runs = Array.isArray(result)
            ? result
            : (result && result.ok !== false && Array.isArray(result.runs) ? result.runs : []);
        return runs.filter(run => run && typeof run === 'object' && typeof run.runId === 'string' && run.runId);
    },

    chatHasAgentMessageForRun(chat, runId) {
        if (!chat || !runId) return false;
        const messages = Array.isArray(chat.messages) ? chat.messages : [];
        return messages.some(message => {
            if (!message || typeof message !== 'object') return false;
            const fromAgent = message.agent && typeof message.agent === 'object' ? message.agent.runId : '';
            return String(fromAgent || message.agentRunId || '') === String(runId);
        });
    },

    async refreshRecoveryRuns(chatId, options = {}) {
        if (!chatId) return;
        if (this._recoveryFetchPromise && this._recoveryFetchChatId === chatId && !options.force) {
            return this._recoveryFetchPromise;
        }
        const token = (this._recoveryFetchToken || 0) + 1;
        this._recoveryFetchToken = token;
        this._recoveryFetchChatId = chatId;
        const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
        const task = (async () => {
            if (!api || typeof api.listAgentRuns !== 'function') {
                if (token === this._recoveryFetchToken) {
                    this._recoveryCache = { chatId, runs: [], fetchedAt: Date.now(), unsupported: true, error: false };
                }
            } else {
                try {
                    const result = await api.listAgentRuns({ chatId });
                    if (token !== this._recoveryFetchToken) return;
                    const runs = this.normalizeRunList(result);
                    this._recoveryCache = { chatId, runs, fetchedAt: Date.now(), unsupported: false, error: false };
                    if (typeof state !== 'undefined' && state) {
                        const map = state.agentInterruptedRuns instanceof Map ? state.agentInterruptedRuns : new Map();
                        map.set(chatId, runs.filter(run => run && run.status === 'interrupted'));
                        state.agentInterruptedRuns = map;
                    }
                } catch (error) {
                    if (token !== this._recoveryFetchToken) return;
                    this._recoveryCache = { chatId, runs: [], fetchedAt: Date.now(), unsupported: false, error: true };
                }
            }
            if (token === this._recoveryFetchToken) {
                this._recoveryFetchPromise = null;
                this._recoveryFetchChatId = null;
                try { this.renderRecoveryBanner(); } catch (error) { console.error('renderRecoveryBanner failed:', error); }
            }
        })();
        this._recoveryFetchPromise = task;
        return task;
    },

    syncRecoveryBanner(options = {}) {
        // When the renderer's M3 Agent module is present it owns the run list
        // (Agent.syncRecovery fills state.agentRunList and calls this after
        // loading/continuing); do not issue a second list-agent-runs request.
        const integrated = this.recoveryIntegration();
        const chat = this.currentChat();
        if (chat && !integrated) {
            const cache = this._recoveryCache;
            const current = !!(cache && cache.chatId === chat.id);
            const retryError = current && cache.error === true && Date.now() - Number(cache.fetchedAt || 0) > 3000;
            if (options.force || !current || retryError) {
                const loadingSame = !!(this._recoveryFetchPromise && this._recoveryFetchChatId === chat.id);
                if (!loadingSame) void this.refreshRecoveryRuns(chat.id, options);
            }
        }
        try { this.renderRecoveryBanner(); } catch (error) { console.error('renderRecoveryBanner failed:', error); }
    },

    recoveryIntegration() {
        return typeof Agent !== 'undefined' && typeof Agent.getRecoveryInfo === 'function' &&
            typeof Agent.recoverySet === 'function';
    },

    collectRecoveryItem(chat) {
        if (!chat) return null;
        const byNewest = (a, b) => (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0);
        if (this.recoveryIntegration()) {
            const runs = Array.isArray(state.agentRunList) ? state.agentRunList : [];
            let agentDismissed = null;
            try { agentDismissed = Agent.recoverySet(); } catch (_) { agentDismissed = null; }
            const pending = state.agentContinuePending instanceof Set ? state.agentContinuePending : new Set();
            const continued = new Set(runs.filter(run => run && run.continuationOf).map(run => run.continuationOf));
            const dismissed = runId => this.hasRecoveryDismissed(runId) || !!(agentDismissed && agentDismissed.has(runId));
            // R10: external runs are never offered for "continue execution".
            const builtinRun = run => !run.backend || run.backend === 'builtin';
            const interrupted = runs.filter(run => run && builtinRun(run) && run.chatId === chat.id && run.status === 'interrupted' &&
                !continued.has(run.runId) && !pending.has(run.runId) && !dismissed(run.runId)).sort(byNewest);
            if (interrupted.length) return { kind: 'interrupted', run: interrupted[0], more: interrupted.length - 1 };
            const unrecorded = runs.filter(run => run && builtinRun(run) && run.chatId === chat.id &&
                !['running', 'interrupted'].includes(String(run.status || '')) &&
                !continued.has(run.runId) && !pending.has(run.runId) && !dismissed(run.runId) &&
                !this.chatHasAgentMessageForRun(chat, run.runId)).sort(byNewest);
            if (unrecorded.length) return { kind: 'unrecorded', run: unrecorded[0], more: unrecorded.length - 1 };
            return null;
        }
        const cache = this._recoveryCache;
        if (!cache || cache.chatId !== chat.id) return null;
        const runs = (Array.isArray(cache.runs) ? cache.runs : []).filter(run => run && (!run.backend || run.backend === 'builtin'));
        const interrupted = runs
            .filter(run => run && run.status === 'interrupted' && !this.hasRecoveryDismissed(run.runId))
            .sort(byNewest);
        if (interrupted.length) return { kind: 'interrupted', run: interrupted[0], more: interrupted.length - 1 };
        const unrecorded = runs
            .filter(run => run && !['running', 'interrupted'].includes(String(run.status || '')) &&
                !this.hasRecoveryDismissed(run.runId) && !this.chatHasAgentMessageForRun(chat, run.runId))
            .sort(byNewest);
        if (unrecorded.length) return { kind: 'unrecorded', run: unrecorded[0], more: unrecorded.length - 1 };
        return null;
    },

    // P0-3: plain-language tally for the recovery banner, derived from the
    // bounded message.agent.steps summaries (no extra fetch).
    recoverySummaryForRun(chat, runId) {
        const messages = chat && Array.isArray(chat.messages) ? chat.messages : [];
        const message = messages.find(item => item && item.agent && String(item.agent.runId || '') === String(runId));
        const steps = message && message.agent && Array.isArray(message.agent.steps) ? message.agent.steps : [];
        const modified = new Set();
        let writeNotExecuted = 0;
        let unknownCount = 0;
        let failedCount = 0;
        for (const step of steps) {
            const calls = step && Array.isArray(step.toolCalls) ? step.toolCalls : [];
            for (const call of calls) {
                if (!call || typeof call !== 'object') continue;
                const tool = String(call.tool || '');
                const status = String(call.status || '');
                const isWrite = tool === 'write_file' || tool === 'edit_file';
                if (isWrite && status === 'ok') {
                    const target = call.target && typeof call.target === 'object' ? call.target : {};
                    const argsSummary = call.argsSummary && typeof call.argsSummary === 'object' ? call.argsSummary : {};
                    modified.add(String(target.relativePath || target.relative || target.path ||
                        argsSummary.path || call.callId || 'unknown'));
                }
                if (isWrite && ['awaiting_approval', 'pending', 'cancelled', 'skipped', 'denied'].includes(status)) writeNotExecuted += 1;
                if (status === 'unknown' || status === 'interrupted') unknownCount += 1;
                if (status === 'error' || status === 'timeout') failedCount += 1;
            }
        }
        const parts = [];
        if (modified.size) parts.push('已改 ' + modified.size + ' 个文件（不回滚）');
        if (writeNotExecuted) parts.push(writeNotExecuted + ' 个写入未执行');
        if (unknownCount) parts.push(unknownCount + ' 个结果未知');
        if (failedCount) parts.push(failedCount + ' 个失败');
        return parts.join(' · ');
    },

    renderRecoveryBanner() {
        const banner = document.getElementById('agent-recovery-banner');
        if (!banner) return;
        const chat = this.currentChat();
        if (!chat) {
            this.hideRecoveryBanner();
            return;
        }
        const item = this.collectRecoveryItem(chat);
        if (!item) {
            this.hideRecoveryBanner();
            return;
        }
        const run = item.run;
        const runId = String(run.runId);
        this._recoveryLastRunId = runId;
        const stepCount = Math.max(0, Number(run.stepCount) || 0);
        const toolCount = Math.max(0, Number(run.toolCallCount) || 0);
        const rawStatus = String(run.status || '');
        const statusLabel = (AGENT_RUN_META[rawStatus] && AGENT_RUN_META[rawStatus].label) || rawStatus || '未知状态';
        const moreText = item.more > 0 ? ' · 另有 ' + item.more + ' 条较早记录' : '';
        const stepText = stepCount + ' 步 · ' + toolCount + ' 次工具调用';
        let title = '';
        let detail = '';
        let note = '';
        if (item.kind === 'interrupted') {
            title = stepCount > 0 ? '上次 Agent 执行在步骤 ' + stepCount + ' 被中断' : '上次 Agent 执行被中断';
            detail = '状态：' + statusLabel + ' · 停止原因：应用退出或异常终止 · ' + stepText + moreText;
            note = '写文件或命令的结果可能未知；已写入的文件不会回滚。重启后待审批请求已失效，不会自动执行。已完成的保留，写操作会重新确认。';
        } else {
            title = '上次 Agent 执行' + (rawStatus === 'completed' ? '已完成' : '已结束') + '，但结果没有保存到对话中';
            detail = '状态：' + statusLabel + ' · ' + stepText + moreText;
            note = '可以将这次运行的结果恢复为一条消息；已写入的文件不会回滚。';
        }
        banner.hidden = false;
        banner.style.display = '';
        banner.dataset.kind = item.kind;
        banner.dataset.runId = runId;
        banner.dataset.status = rawStatus;
        const summaryEl = document.getElementById('agent-recovery-summary');
        if (summaryEl) {
            const summaryText = item.kind === 'interrupted' ? this.recoverySummaryForRun(chat, runId) : '';
            summaryEl.hidden = !summaryText;
            agentUiSetText(summaryEl, summaryText);
        }
        agentUiSetText(document.getElementById('agent-recovery-title'), title);
        agentUiSetText(document.getElementById('agent-recovery-detail'), detail);
        agentUiSetText(document.getElementById('agent-recovery-note'), note);

        const chatBusy = typeof isCurrentChatBusy === 'function' ? isCurrentChatBusy() : (typeof isChatBusy === 'function' && isChatBusy());
        const continuing = this._recoveryBusy.has(runId);
        const restoring = this._recoveryRestoreBusy.has(runId);
        const viewBtn = document.getElementById('agent-recovery-view-btn');
        const continueBtn = document.getElementById('agent-recovery-continue');
        const restoreBtn = document.getElementById('agent-recovery-restore-btn');
        const dismissBtn = document.getElementById('agent-recovery-dismiss');
        if (viewBtn) {
            viewBtn.dataset.runId = runId;
            viewBtn.disabled = false;
            viewBtn.title = '查看这次运行的完整步骤与工具结果';
        }
        if (continueBtn) {
            continueBtn.hidden = item.kind !== 'interrupted';
            continueBtn.dataset.runId = runId;
            continueBtn.disabled = chatBusy || continuing;
            continueBtn.textContent = continuing ? '正在继续…' : '继续执行';
            continueBtn.setAttribute('aria-disabled', continueBtn.disabled ? 'true' : 'false');
            continueBtn.setAttribute('aria-busy', continuing ? 'true' : 'false');
            continueBtn.title = continuing
                ? '正在继续上次运行…'
                : (chatBusy ? '当前对话正在执行，结束后才能继续。' : '继续执行：已完成的保留，写操作会重新确认。');
        }
        if (restoreBtn) {
            restoreBtn.hidden = item.kind !== 'unrecorded';
            restoreBtn.dataset.runId = runId;
            restoreBtn.disabled = chatBusy || restoring;
            restoreBtn.textContent = restoring ? '正在恢复…' : '恢复为消息';
            restoreBtn.setAttribute('aria-disabled', restoreBtn.disabled ? 'true' : 'false');
            restoreBtn.setAttribute('aria-busy', restoring ? 'true' : 'false');
            restoreBtn.title = restoring
                ? '正在读取运行记录并恢复消息…'
                : (chatBusy ? '当前对话正在执行，结束后才能恢复。' : '将这次运行的结果恢复为一条消息。');
        }
        if (dismissBtn) {
            dismissBtn.dataset.runId = runId;
            dismissBtn.disabled = continuing || restoring;
            dismissBtn.title = '仅隐藏此提示，不执行任何操作。';
        }
        const errorEl = document.getElementById('agent-recovery-error');
        const errorCopy = this._recoveryErrors.get(runId) || '';
        if (errorEl) {
            errorEl.hidden = !errorCopy;
            agentUiSetText(errorEl, errorCopy);
        }
        banner.dataset.hasError = errorCopy ? 'true' : 'false';
        // A record panel hosted under the banner belongs to one run only.
        const host = document.getElementById('agent-recovery-record-host');
        if (host && host.dataset.runId && host.dataset.runId !== runId) {
            host.textContent = '';
            host.hidden = true;
            delete host.dataset.runId;
        }
    },

    hideRecoveryBanner() {
        const banner = document.getElementById('agent-recovery-banner');
        if (banner) {
            banner.hidden = true;
            delete banner.dataset.runId;
            delete banner.dataset.kind;
            delete banner.dataset.status;
            delete banner.dataset.hasError;
        }
        const summaryEl = document.getElementById('agent-recovery-summary');
        if (summaryEl) {
            summaryEl.hidden = true;
            agentUiSetText(summaryEl, '');
        }
        const host = document.getElementById('agent-recovery-record-host');
        if (host) {
            host.textContent = '';
            host.hidden = true;
            delete host.dataset.runId;
        }
    },

    setRecoveryBusy(runId, busy) {
        const id = String(runId || (document.getElementById('agent-recovery-banner')?.dataset.runId) || '');
        if (!id) return;
        if (busy) {
            this._recoveryBusy.add(id);
            this._recoveryErrors.delete(id);
        } else {
            this._recoveryBusy.delete(id);
        }
        this.renderRecoveryBanner();
    },

    showRecoveryError(runId, message) {
        const banner = document.getElementById('agent-recovery-banner');
        // Two call styles are supported:
        //   showRecoveryError(runId, message)   -> prefixes the error for a run
        //   showRecoveryError(message)          -> Agent.showRecoveryError(text);
        //                                          text is already the final copy
        const oneArg = message === undefined;
        let id = '';
        let raw = '';
        if (oneArg) {
            raw = String(runId == null ? '' : runId).trim();
            id = String((banner && banner.dataset.runId) || this._recoveryLastRunId || '');
        } else {
            id = String(runId || (banner && banner.dataset.runId) || this._recoveryLastRunId || '');
            raw = String(message == null ? '' : message).trim();
        }
        if (!id) {
            if (raw && typeof showNotification === 'function') showNotification(agentUiWithPeriod(raw), 'error', 6000);
            return;
        }
        let copy;
        if (!raw) copy = '操作失败，请稍后重试。';
        else if (/^(无法继续执行|无法恢复为消息)[：:]/.test(raw)) copy = agentUiWithPeriod(raw);
        else if (oneArg) copy = agentUiWithPeriod(raw);
        else copy = '无法继续执行：' + agentUiWithPeriod(raw);
        this._recoveryBusy.delete(id);
        this._recoveryErrors.set(id, copy);
        this.renderRecoveryBanner();
        const after = document.getElementById('agent-recovery-banner');
        if ((!after || after.hidden || after.dataset.runId !== id) && typeof showNotification === 'function') {
            showNotification(copy, 'error', 6000);
        }
    },

    clearRecoveryError(runId) {
        const id = String(runId || (document.getElementById('agent-recovery-banner')?.dataset.runId) || '');
        if (!id || !this._recoveryErrors.has(id)) return;
        this._recoveryErrors.delete(id);
        this.renderRecoveryBanner();
    },

    hideRecovery(runId) {
        this.dismissRecoveryRun(runId);
    },

    dismissRecoveryRun(runId) {
        const banner = document.getElementById('agent-recovery-banner');
        const id = String(runId || (banner && banner.dataset.runId) || '');
        if (!id) return;
        const hadFocus = !!(banner && banner.contains(document.activeElement));
        this.markRecoveryDismissed(id);
        try {
            if (typeof Agent !== 'undefined' && typeof Agent.recoverySet === 'function') Agent.recoverySet().add(id);
            if (typeof Agent !== 'undefined' && typeof Agent.refreshRecoveryMap === 'function') Agent.refreshRecoveryMap();
        } catch (_) { /* the local marker still hides this run */ }
        this._recoveryBusy.delete(id);
        this._recoveryRestoreBusy.delete(id);
        this._recoveryErrors.delete(id);
        const host = document.getElementById('agent-recovery-record-host');
        if (host) {
            host.textContent = '';
            host.hidden = true;
            delete host.dataset.runId;
        }
        this.renderRecoveryBanner();
        if (hadFocus) {
            const stillVisible = banner && !banner.hidden;
            if (stillVisible) {
                const next = banner.querySelector('#agent-recovery-continue:not([hidden]):not([disabled])') ||
                    banner.querySelector('#agent-recovery-restore-btn:not([hidden]):not([disabled])') ||
                    banner.querySelector('#agent-recovery-view-btn');
                if (this.canFocus(next)) next.focus();
            } else {
                const input = document.getElementById('message-input');
                if (this.canFocus(input)) input.focus();
            }
        }
    },

    describeRunRecordMeta(agent) {
        if (!agent || typeof agent !== 'object') return '点击查看完整步骤与工具结果';
        const status = this.normalizeRunStatus(agent.status);
        const label = (AGENT_RUN_META[status] && AGENT_RUN_META[status].label) || '运行记录';
        const steps = Array.isArray(agent.steps) ? agent.steps : [];
        let calls = 0;
        for (const step of steps) {
            if (step && Array.isArray(step.toolCalls)) calls += step.toolCalls.length;
        }
        return label + ' · ' + steps.length + ' 步 · ' + calls + ' 次工具调用';
    },

    createRunRecordElement(runId, options = {}) {
        const details = agentUiEl('details', options.compact ? 'agent-run-record agent-run-record-compact' : 'agent-run-record');
        details.dataset.runId = String(runId || '');
        details.dataset.loaded = 'false';
        details.dataset.loading = 'false';
        // v2.4 C: nested subagent records are scoped so the parent lookup never
        // picks a child record inside a subagent card.
        if (options.scope) details.dataset.scope = String(options.scope);
        if (options.subagentId) details.dataset.subagentId = String(options.subagentId);
        if (options.status) details.dataset.status = String(options.status);
        const summary = agentUiEl('summary', 'agent-run-record-head');
        summary.appendChild(agentUiIcon('ph-caret-right', 'agent-process-caret agent-run-record-caret'));
        summary.appendChild(agentUiEl('span', 'agent-run-record-title', options.compact ? '运行详情' : '运行记录'));
        summary.appendChild(agentUiEl('span', 'agent-run-record-meta', options.meta || (options.compact ? '完整记录与诊断' : '点击查看完整步骤与工具结果')));
        const body = agentUiEl('div', 'agent-run-record-body');
        const loading = agentUiEl('p', 'agent-run-record-loading', '正在读取运行记录…');
        loading.setAttribute('role', 'status');
        loading.hidden = true;
        const error = agentUiEl('p', 'agent-run-record-error');
        error.setAttribute('role', 'alert');
        error.hidden = true;
        const content = agentUiEl('div', 'agent-run-record-content');
        content.hidden = true;
        body.append(loading, error, content);
        details.append(summary, body);
        details.addEventListener('toggle', () => {
            if (details.open) this.ensureRunRecordLoaded(details);
        });
        return details;
    },

    async ensureRunRecordLoaded(details) {
        if (!details || !details.isConnected) return;
        if (details.dataset.loaded === 'true' || details.dataset.loading === 'true') return;
        const runId = String(details.dataset.runId || '');
        if (!runId) return;
        const loading = details.querySelector('.agent-run-record-loading');
        const errorEl = details.querySelector('.agent-run-record-error');
        const content = details.querySelector('.agent-run-record-content');
        const meta = details.querySelector('.agent-run-record-meta');
        const showError = message => {
            if (loading) loading.hidden = true;
            if (content) content.hidden = true;
            if (errorEl) {
                errorEl.textContent = message;
                errorEl.hidden = false;
            }
        };
        const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
        if (!api || typeof api.getAgentRun !== 'function') {
            showError('当前版本不支持查看运行记录。');
            details.dataset.loaded = 'true';
            return;
        }
        details.dataset.loading = 'true';
        if (loading) loading.hidden = false;
        if (errorEl) {
            errorEl.hidden = true;
            errorEl.textContent = '';
        }
        if (content) content.hidden = true;
        try {
            const result = await api.getAgentRun({ runId });
            if (!details.isConnected) return;
            if (!result || result.ok === false || !Array.isArray(result.records)) {
                const code = result && result.code;
                const raw = result && (result.error || result.message) ? String(result.error || result.message) : '';
                const unavailable = !result || code === 'not_found' || /不存在|未找到|清理|无效/.test(raw);
                showError(unavailable
                    ? '运行记录已不可用（可能已被清理）。'
                    : (raw ? '读取运行记录失败：' + agentUiWithPeriod(raw) : '读取运行记录失败，请稍后重试。'));
                details.dataset.loading = 'false';
                return;
            }
            const view = this.buildRunRecordView(result);
            if (content) {
                content.replaceChildren(view.content);
                content.hidden = false;
            }
            if (meta) agentUiSetText(meta, view.metaText);
            details.dataset.loaded = 'true';
            details.dataset.status = view.status || '';
            if (typeof state !== 'undefined' && state && state.agentRuns && typeof state.agentRuns === 'object') {
                state.agentRuns[runId] = result;
            }
        } catch (error) {
            if (!details.isConnected) return;
            const message = error && error.message ? error.message : String(error || '');
            showError(message ? '读取运行记录失败：' + agentUiWithPeriod(message) : '读取运行记录失败，请稍后重试。');
        } finally {
            if (loading) loading.hidden = true;
            details.dataset.loading = 'false';
        }
    },

    openRecoveryRunRecord(runId) {
        const id = String(runId || (document.getElementById('agent-recovery-banner')?.dataset.runId) || '');
        if (!id) return;
        this.clearRecoveryError(id);
        let record = null;
        const messages = document.querySelectorAll('.message[data-run-id]');
        for (const message of messages) {
            if (String(message.dataset.runId || '') !== id) continue;
            // v2.4 C: only a top-level record counts (never a nested subagent one).
            record = Array.from(message.querySelectorAll('.agent-run-record'))
                .find(el => String(el.dataset.scope || '') !== 'subagent') || null;
            if (!record) {
                const scroll = message.querySelector('.message-scroll');
                if (scroll) {
                    record = this.createRunRecordElement(id, {});
                    scroll.appendChild(record);
                }
            }
            if (record) break;
        }
        if (!record) {
            const host = document.getElementById('agent-recovery-record-host');
            if (!host) return;
            record = Array.from(host.querySelectorAll('.agent-run-record')).find(el => String(el.dataset.runId || '') === id) || null;
            if (!record) {
                record = this.createRunRecordElement(id, {});
                host.appendChild(record);
            }
            host.hidden = false;
            host.dataset.runId = id;
        }
        if (!record) return;
        if (!record.open) record.open = true;
        void this.ensureRunRecordLoaded(record);
        const summary = record.querySelector('.agent-run-record-head');
        if (typeof record.scrollIntoView === 'function') {
            try { record.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
        }
        if (summary && typeof summary.focus === 'function') {
            try { summary.focus({ preventScroll: true }); } catch (_) { summary.focus(); }
        }
    },

    // Alias used by Agent.openRunRecord (client integration) so the rich
    // run-record panel above is preferred over its minimal fallback.
    openRunRecord(runId) {
        this.openRecoveryRunRecord(runId);
        return true;
    },

    buildRunRecordData(records) {
        const steps = new Map();
        const notices = [];
        // v2.4 C: subagent summaries recorded in the parent run (spec §3.2).
        const subagents = [];
        const subagentIndex = new Map();
        // v2.5 A: loaded-skill summaries (skill-loaded records, merged by name).
        const skillsLoaded = [];
        const skillLoadedIndex = new Map();
        // v2.5 B: output-management records (for the run-record viewer stats).
        const spillRecords = [];
        const prunedRecords = [];
        // v2.5 C: context-pressure projections (bounded to the last 50).
        const contextBudgets = [];
        const toolSpillIds = new Map();
        const callIdIndex = new Map();
        const approvalIndex = new Map();
        let runEnd = null;
        let currentStep = 1;
        const ensureStep = value => {
            const num = Number(value);
            const stepNumber = Number.isFinite(num) && num > 0 ? Math.floor(num) : currentStep;
            let step = steps.get(stepNumber);
            if (!step) {
                step = {
                    step: stepNumber, assistantText: '', reasoning: '', calls: [], callMap: new Map(),
                    endRecord: null, usage: null, finishReason: null, durationMs: null
                };
                steps.set(stepNumber, step);
            }
            currentStep = stepNumber;
            return step;
        };
        const ensureCall = (step, record) => {
            const callId = record && record.callId != null ? String(record.callId) : '';
            if (callId && callIdIndex.has(callId)) return callIdIndex.get(callId);
            const call = {
                callId, step: step.step, tool: (record && record.tool) || '', source: (record && record.source) || 'builtin',
                title: (record && record.title) || '', purpose: (record && record.purpose) || '',
                permission: (record && record.permission) || '', target: null, args: null, argsPreview: '',
                approval: null, approvalId: '', decision: null, decisionBy: '', decisionReason: '',
                started: false, rawStatus: '', result: null, operation: '', impact: '', diff: null
            };
            if (callId) {
                step.callMap.set(callId, call);
                callIdIndex.set(callId, call);
            }
            step.calls.push(call);
            return call;
        };
        for (const record of records) {
            if (!record || typeof record !== 'object') continue;
            switch (record.type) {
                case 'step-start':
                    ensureStep(record.step);
                    break;
                case 'assistant': {
                    const step = ensureStep(record.step);
                    if (typeof record.content === 'string' && record.content) {
                        step.assistantText += (step.assistantText ? '\n' : '') + record.content;
                    }
                    if (typeof record.reasoning === 'string' && record.reasoning) step.reasoning = record.reasoning;
                    if (record.finishReason) step.finishReason = record.finishReason;
                    if (record.usage && typeof record.usage === 'object') step.usage = record.usage;
                    if (Array.isArray(record.toolCalls)) {
                        for (const toolCall of record.toolCalls) {
                            if (!toolCall || typeof toolCall !== 'object') continue;
                            const call = ensureCall(step, {
                                callId: toolCall.id || toolCall.callId,
                                tool: toolCall.name || toolCall.tool,
                                source: toolCall.source
                            });
                            let parsed = null;
                            if (typeof toolCall.args === 'string' && toolCall.args.trim()) {
                                try {
                                    const value = JSON.parse(toolCall.args);
                                    if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value;
                                } catch (_) { /* raw args stay hidden until tool-call record */ }
                            } else if (toolCall.args && typeof toolCall.args === 'object' && !Array.isArray(toolCall.args)) {
                                parsed = toolCall.args;
                            }
                            if (parsed && call.args == null) {
                                call.args = parsed;
                                if (typeof toolCall.args === 'string') call.argsPreview = toolCall.args;
                            }
                        }
                    }
                    break;
                }
                case 'tool-call': {
                    const step = ensureStep(record.step);
                    const call = ensureCall(step, record);
                    if (record.tool) call.tool = record.tool;
                    if (record.source) call.source = record.source;
                    if (record.title) call.title = record.title;
                    if (record.purpose) call.purpose = record.purpose;
                    if (record.permission) call.permission = record.permission;
                    if (record.target && typeof record.target === 'object') call.target = record.target;
                    if (record.args != null) call.args = record.args;
                    if (typeof record.argsPreview === 'string') call.argsPreview = record.argsPreview;
                    if (record.operation) call.operation = record.operation;
                    if (record.status) call.rawStatus = record.status;
                    break;
                }
                case 'tool-start': {
                    const step = ensureStep(record.step);
                    const call = ensureCall(step, record);
                    call.started = true;
                    break;
                }
                case 'approval-request': {
                    const step = ensureStep(record.step);
                    const call = ensureCall(step, record);
                    call.approval = record;
                    if (record.approvalId) {
                        call.approvalId = String(record.approvalId);
                        approvalIndex.set(call.approvalId, call);
                    }
                    if (record.tool) call.tool = record.tool;
                    if (record.source) call.source = record.source;
                    if (record.title) call.title = record.title;
                    if (record.purpose) call.purpose = record.purpose;
                    if (record.target && typeof record.target === 'object') call.target = record.target;
                    if (record.args != null) call.args = record.args;
                    if (record.operation) call.operation = record.operation;
                    if (record.impact) call.impact = record.impact;
                    if (record.diff && typeof record.diff === 'object') call.diff = record.diff;
                    if (!call.permission || call.permission === 'auto') call.permission = 'ask';
                    break;
                }
                case 'approval-decision': {
                    let call = record.callId != null ? callIdIndex.get(String(record.callId)) : null;
                    if (!call && record.approvalId) call = approvalIndex.get(String(record.approvalId)) || null;
                    if (call) {
                        call.decision = record.decision || null;
                        call.decisionBy = record.by || '';
                        call.decisionReason = record.reason || '';
                    }
                    break;
                }
                case 'tool-result': {
                    const step = ensureStep(record.step);
                    const call = ensureCall(step, record);
                    call.result = record;
                    if (record.tool) call.tool = record.tool;
                    if (record.source) call.source = record.source;
                    if (record.purpose) call.purpose = record.purpose;
                    if (record.diff && typeof record.diff === 'object') call.diff = record.diff;
                    if (typeof record.spillId === 'string' && record.spillId && !toolSpillIds.has(record.spillId)) {
                        const chars = Number(record.spillChars != null ? record.spillChars : record.outputChars);
                        toolSpillIds.set(record.spillId, Number.isFinite(chars) && chars > 0 ? chars : 0);
                    }
                    break;
                }
                case 'spill': {
                    const call = record.callId != null ? callIdIndex.get(String(record.callId)) : null;
                    if (call) call.spillRecord = record;
                    spillRecords.push(record);
                    break;
                }
                case 'pruned': {
                    prunedRecords.push(record);
                    for (const id of Array.isArray(record.callIds) ? record.callIds.slice(0, 50) : []) {
                        const call = callIdIndex.get(String(id));
                        if (call && !call.prunedRecord) {
                            call.prunedRecord = {
                                originalChars: Number(call.result && call.result.outputChars) || 0,
                                headChars: 4096,
                                tailChars: 1024
                            };
                        }
                    }
                    break;
                }
                case 'step-end': {
                    const step = ensureStep(record.step);
                    step.endRecord = record;
                    if (record.usage && typeof record.usage === 'object') step.usage = record.usage;
                    if (record.finishReason) step.finishReason = record.finishReason;
                    if (record.durationMs != null) step.durationMs = record.durationMs;
                    break;
                }
                case 'notice':
                    if (notices.length < AGENT_RUN_RECORD_MAX_NOTICES) notices.push(record);
                    break;
                case 'subagent-start': {
                    const subagentId = record.subagentId != null ? String(record.subagentId).slice(0, 80) : '';
                    if (!subagentId) break;
                    const entry = {
                        subagentId,
                        name: String(record.name || '').slice(0, 80),
                        depth: Number.isInteger(Number(record.depth)) ? Math.max(0, Math.min(16, Number(record.depth))) : 1,
                        task: String(record.task || '').slice(0, 500),
                        permissionMode: String(record.permissionMode || '').slice(0, 20),
                        permissionTightened: record.permissionTightened === true,
                        parentPermissionMode: String(record.parentPermissionMode || '').slice(0, 20),
                        childRunId: record.runId != null ? String(record.runId).slice(0, 80) : '',
                        status: 'running',
                        stopReason: '',
                        durationMs: 0,
                        usage: { total_tokens: 0 },
                        outputPreview: '',
                        outputChars: 0,
                        truncated: false,
                        diagnostic: ''
                    };
                    subagents.push(entry);
                    subagentIndex.set(subagentId, entry);
                    break;
                }
                case 'subagent-end': {
                    const subagentId = record.subagentId != null ? String(record.subagentId).slice(0, 80) : '';
                    if (!subagentId) break;
                    let entry = subagentIndex.get(subagentId);
                    if (!entry) {
                        entry = {
                            subagentId, name: String(record.name || '').slice(0, 80),
                            depth: Number.isInteger(Number(record.depth)) ? Math.max(0, Math.min(16, Number(record.depth))) : 1,
                            task: '', permissionMode: '', permissionTightened: false, parentPermissionMode: '',
                            childRunId: record.runId != null ? String(record.runId).slice(0, 80) : '',
                            status: 'completed', stopReason: '', durationMs: 0,
                            usage: { total_tokens: 0 }, outputPreview: '', outputChars: 0, truncated: false, diagnostic: ''
                        };
                        subagents.push(entry);
                        subagentIndex.set(subagentId, entry);
                    }
                    if (record.runId) entry.childRunId = String(record.runId).slice(0, 80);
                    if (record.name) entry.name = String(record.name).slice(0, 80);
                    if (record.status) entry.status = String(record.status).slice(0, 40);
                    if (record.stopReason) entry.stopReason = String(record.stopReason).slice(0, 40);
                    if (Number.isFinite(Number(record.durationMs))) entry.durationMs = Math.max(0, Number(record.durationMs));
                    if (record.usage && typeof record.usage === 'object') {
                        entry.usage = {
                            prompt_tokens: Number(record.usage.prompt_tokens) || 0,
                            completion_tokens: Number(record.usage.completion_tokens) || 0,
                            total_tokens: Number(record.usage.total_tokens) || 0
                        };
                    }
                    if (typeof record.outputPreview === 'string') entry.outputPreview = record.outputPreview.slice(0, 200);
                    if (Number.isFinite(Number(record.outputChars))) entry.outputChars = Number(record.outputChars);
                    if (record.truncated === true) entry.truncated = true;
                    if (typeof record.diagnostic === 'string') entry.diagnostic = record.diagnostic.slice(0, 500);
                    break;
                }
                case 'skill-loaded': {
                    const name = record.name != null ? String(record.name).slice(0, 80) : '';
                    if (!name) break;
                    if (!skillLoadedIndex.has(name) && skillsLoaded.length >= 20) break;
                    let entry = skillLoadedIndex.get(name);
                    if (!entry) {
                        entry = {
                            name,
                            chars: Number.isFinite(Number(record.chars)) ? Math.max(0, Math.floor(Number(record.chars))) : 0,
                            truncated: record.truncated === true,
                            resources: Array.isArray(record.resources) ? record.resources.slice(0, 20).map(x => String(x).slice(0, 120)) : [],
                            count: 1
                        };
                        skillsLoaded.push(entry);
                        skillLoadedIndex.set(name, entry);
                    } else {
                        entry.count += 1;
                        if (Number.isFinite(Number(record.chars))) entry.chars = Math.max(entry.chars, Math.floor(Number(record.chars)));
                        entry.truncated = entry.truncated || record.truncated === true;
                    }
                    break;
                }
                case 'context-budget': {
                    const step = Number(record.step) > 0 ? Math.floor(Number(record.step)) : 1;
                    const boundedNumber = (value, fallback = null) => {
                        if (value == null) return fallback;
                        const num = Number(value);
                        return Number.isFinite(num) && num >= 0 ? num : fallback;
                    };
                    const actions = Array.isArray(record.actions)
                        ? record.actions.slice(0, 20).map(item => {
                            if (!item || typeof item !== 'object') return null;
                            const kind = typeof item.kind === 'string' ? item.kind.slice(0, 40) : '';
                            if (!kind) return null;
                            const count = Number(item.count);
                            return { kind, count: Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0 };
                        }).filter(Boolean)
                        : [];
                    const windowTokens = boundedNumber(record.contextWindowTokens, 0);
                    const rawPercent = boundedNumber(record.percent, null);
                    const percent = rawPercent == null ? null : Math.max(0, Math.min(100, rawPercent));
                    contextBudgets.push({
                        step,
                        estimatedInput: boundedNumber(record.estimatedInput, 0),
                        outputReserve: boundedNumber(record.outputReserve, 0),
                        toolSchemaTokens: boundedNumber(record.toolSchemaTokens, 0),
                        contextWindowTokens: windowTokens,
                        limitTokens: boundedNumber(record.limitTokens, null),
                        remaining: boundedNumber(record.remaining, null),
                        percent,
                        actions,
                        prunedCount: Math.floor(boundedNumber(record.prunedCount, 0)),
                        spilledCount: Math.floor(boundedNumber(record.spilledCount, 0)),
                        oldResultsTrimmed: Math.floor(boundedNumber(record.oldResultsTrimmed, 0)),
                        unknownWindow: record.unknownWindow === true || !(windowTokens > 0) || percent == null
                    });
                    if (contextBudgets.length > 50) contextBudgets.shift();
                    break;
                }
                case 'run-end':
                    runEnd = record;
                    break;
                default:
                    break;
            }
        }
        const spillSeen = new Map();
        for (const record of spillRecords) {
            const id = record && typeof record.spillId === 'string' ? record.spillId : '';
            if (!id || spillSeen.has(id)) continue;
            spillSeen.set(id, Number(record.chars) > 0 ? Number(record.chars) : 0);
        }
        for (const [id, chars] of toolSpillIds) {
            if (!spillSeen.has(id)) spillSeen.set(id, chars);
        }
        let spillChars = 0;
        for (const chars of spillSeen.values()) spillChars += chars;
        const spillStats = { count: spillSeen.size, chars: spillChars };
        let prunedCount = 0;
        let prunedFreedChars = 0;
        for (const record of prunedRecords) {
            const count = Number(record && record.count);
            if (Number.isFinite(count) && count > 0) prunedCount += count;
            const freed = Number(record && record.freedChars);
            if (Number.isFinite(freed) && freed > 0) prunedFreedChars += freed;
        }
        const prunedStats = { count: prunedCount, freedChars: prunedFreedChars };
        return {
            steps, notices, runEnd, subagents, skillsLoaded, spillRecords, prunedRecords,
            contextBudgets, spillStats, prunedStats
        };
    },

    runRecordUsageTotal(records, runEnd) {
        if (runEnd && runEnd.usageTotal && typeof runEnd.usageTotal === 'object') return runEnd.usageTotal;
        const total = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
        let any = false;
        for (const record of records || []) {
            if (!record || record.type !== 'step-end' || !record.usage || typeof record.usage !== 'object') continue;
            const prompt = Number(record.usage.prompt_tokens);
            const completion = Number(record.usage.completion_tokens);
            const all = Number(record.usage.total_tokens);
            if (Number.isFinite(prompt)) { total.prompt_tokens += prompt; any = true; }
            if (Number.isFinite(completion)) { total.completion_tokens += completion; any = true; }
            if (Number.isFinite(all)) { total.total_tokens += all; any = true; }
        }
        return any ? total : null;
    },

    runRecordCardCall(call, runStatus, runEnded) {
        const result = call.result;
        let payload = null;
        if (result && typeof result.content === 'string' && result.content) {
            try {
                const parsed = JSON.parse(result.content);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed;
            } catch (_) { /* truncated/previewed content is not valid JSON */ }
        }
        let status = result && result.status ? String(result.status) : '';
        if (!status) {
            if (call.decision === 'deny') status = 'denied';
            else if (call.decision === 'cancelled') {
                status = (call.decisionReason === 'app_exit' || runStatus === 'interrupted') ? 'expired' : 'cancelled';
            } else if (call.started) status = 'unknown';
            else if (call.approval && !call.decision) {
                status = ['interrupted', 'cancelled'].includes(runStatus)
                    ? 'expired'
                    : (runEnded ? 'cancelled' : 'awaiting_approval');
            } else if (runStatus === 'interrupted') status = 'interrupted';
            else if (call.rawStatus === 'skipped') status = 'skipped';
            else if (runEnded) status = 'cancelled';
            else status = call.rawStatus || 'pending';
        }
        const content = result && typeof result.content === 'string' ? result.content : '';
        const contentChars = result && result.contentChars != null && Number.isFinite(Number(result.contentChars))
            ? Number(result.contentChars) : null;
        const preview = content.length > AGENT_PREVIEW_LIMIT ? content.slice(0, AGENT_PREVIEW_LIMIT) : content;
        let outputChars = null;
        if (result) {
            if (result.outputChars != null && Number.isFinite(Number(result.outputChars))) outputChars = Number(result.outputChars);
            else if (contentChars != null) outputChars = contentChars;
            else outputChars = content.length;
        }
        const truncated = !!(result && (result.truncated === true || result.contentPreview === true ||
            (contentChars != null && contentChars > preview.length) ||
            (outputChars != null && outputChars > preview.length) ||
            content.length > preview.length));
        let error = (result && result.error) || (payload && payload.error) || null;
        if (!error) {
            if (status === 'denied') error = { code: 'permission_denied', message: '用户拒绝了该操作' };
            else if (status === 'cancelled') error = { code: 'cancelled', message: '已取消' };
            else if (status === 'unknown') error = { code: 'interrupted_result_unknown', message: '应用中断，此操作结果未知，未自动重放' };
            else if (status === 'skipped') error = { code: 'not_executed', message: '未执行该工具调用' };
        }
        let diff = call.diff && typeof call.diff === 'object' ? call.diff : null;
        if (!diff && payload && payload.diff && typeof payload.diff === 'object') diff = payload.diff;
        const exitCode = payload && payload.exitCode != null
            ? payload.exitCode
            : (result && result.exitCode != null ? result.exitCode : null);
        const args = call.args && typeof call.args === 'object' && !Array.isArray(call.args) ? call.args : null;
        const argsPreview = call.argsPreview || (typeof call.args === 'string' ? call.args : '');
        const spillId = (result && typeof result.spillId === 'string' && result.spillId)
            || (call.spillRecord && typeof call.spillRecord.spillId === 'string' ? call.spillRecord.spillId : '');
        const spillChars = Number.isFinite(Number(result && result.spillChars)) ? Number(result.spillChars)
            : (call.spillRecord && Number.isFinite(Number(call.spillRecord.chars)) ? Number(call.spillRecord.chars) : null);
        const prunedInfo = call.prunedRecord && typeof call.prunedRecord === 'object'
            ? {
                originalChars: Number(call.prunedRecord.originalChars) || 0,
                headChars: Number(call.prunedRecord.headChars) || 4096,
                tailChars: Number(call.prunedRecord.tailChars) || 1024
            }
            : ((result && result.pruned && typeof result.pruned === 'object') ? result.pruned : null);
        return {
            callId: call.callId, step: call.step, tool: call.tool, source: call.source || 'builtin',
            title: call.title || '', purpose: call.purpose || '',
            permission: call.permission || (call.approval ? 'ask' : 'auto'),
            status, target: call.target || undefined,
            args: args || undefined,
            ...(argsPreview ? { argsPreview } : {}),
            outputPreview: preview, outputChars, truncated,
            error, exitCode,
            durationMs: result && result.durationMs != null ? result.durationMs : null,
            ...(call.decision ? { decision: call.decision } : {}),
            ...(diff ? { diff } : {}),
            ...(call.operation ? { operation: call.operation } : {}),
            ...(spillId ? { spilled: true, spillId, ...(spillChars != null ? { spillChars } : {}) } : {}),
            ...(prunedInfo ? { pruned: prunedInfo } : {}),
            ...(call.repeatCount ? { repeatCount: call.repeatCount, ...(call.repeatMessage ? { repeatMessage: call.repeatMessage } : {}) } : {})
        };
    },

    formatRunTimestamp(value) {
        const number = Number(value);
        if (!Number.isFinite(number) || number <= 0) return '';
        try { return new Date(number).toLocaleString(); } catch (_) { return ''; }
    },

    buildRunRecordView(result) {
        const records = Array.isArray(result && result.records) ? result.records : [];
        const header = result && result.header && typeof result.header === 'object' ? result.header : {};
        const data = this.buildRunRecordData(records);
        const runEnd = data.runEnd;
        const rawStatus = String((result && result.status) || (runEnd && runEnd.status) || '');
        const knownStatus = Object.prototype.hasOwnProperty.call(AGENT_RUN_META, rawStatus) ? rawStatus : '';
        const statusLabel = knownStatus ? AGENT_RUN_META[knownStatus].label : (rawStatus || '未知状态');
        const runEnded = !!runEnd || !!knownStatus;
        const steps = Array.from(data.steps.values()).sort((a, b) => a.step - b.step);
        const content = agentUiEl('div', 'agent-run-record-view');

        const overview = agentUiEl('div', 'agent-run-record-overview');
        const badge = agentUiEl('span', 'agent-run-record-status');
        badge.dataset.status = knownStatus || 'unknown';
        badge.append(
            agentUiIcon(knownStatus ? AGENT_RUN_META[knownStatus].icon : 'ph-info'),
            agentUiEl('span', '', statusLabel)
        );
        overview.appendChild(badge);
        const addOverview = (field, text, title) => {
            if (!text) return;
            const item = agentUiEl('span', 'agent-run-record-overview-item', text);
            item.dataset.field = field;
            if (title) item.title = String(title);
            overview.appendChild(item);
        };
        if (header.modelName) addOverview('model', '模型：' + header.modelName);
        const workspace = header.workspace && typeof header.workspace === 'object' ? header.workspace : null;
        if (workspace) {
            addOverview('workspace', '工作区：' + (workspace.name || workspace.path || '未命名'),
                workspace.path || workspace.name || '');
        }
        if (header.maxSteps != null) addOverview('maxSteps', '步数上限：' + header.maxSteps);
        const started = this.formatRunTimestamp(header.startedAt);
        if (started) addOverview('startedAt', '开始时间：' + started);
        if (header.continuationOf) addOverview('continuationOf', '继续自：' + header.continuationOf, header.continuationOf);
        // v2.4 C: child run identity in its own record view (spec §3.2).
        if (header.parentRunId || (Number(header.depth) || 0) > 0) {
            const depth = Number(header.depth) > 0 ? Math.floor(Number(header.depth)) : 1;
            addOverview('subagentIdentity', '子 Agent：' + (header.name || '子 Agent') + '（第 ' + depth + ' 层）',
                header.name || '');
            if (header.parentRunId) addOverview('parentRun', '父 run：' + header.parentRunId, header.parentRunId);
            if (header.rootRunId && header.rootRunId !== header.parentRunId) {
                addOverview('rootRun', '根 run：' + header.rootRunId, header.rootRunId);
            }
        }
        // v2.4 C: parent overview lists the delegated subagents (only when present).
        if (data.subagents.length) {
            const finished = data.subagents.filter(item => ['completed'].includes(item.status)).length;
            const stopped = data.subagents.length - finished;
            addOverview('subagents', '子 Agent：' + data.subagents.length + ' 个（' + finished + ' 完成 / ' + stopped + ' 停止）');
        }
        // v2.5 A: loaded skills overview (only when skill-loaded records exist).
        if (Array.isArray(data.skillsLoaded) && data.skillsLoaded.length) {
            const names = data.skillsLoaded.map(item => item.name);
            const shown = names.slice(0, 3).join('、') + (names.length > 3 ? ' 等 ' + names.length + ' 个' : '');
            addOverview('skills', '已加载技能：' + shown);
        }
        // v2.5 B: spill / prune totals in the run record overview.
        const spillTotal = Array.isArray(data.spillRecords) ? data.spillRecords.length : 0;
        const prunedTotal = Array.isArray(data.prunedRecords)
            ? data.prunedRecords.reduce((sum, item) => sum + (Number(item && item.count) || 0), 0) : 0;
        if (spillTotal || prunedTotal) {
            addOverview('outputStats', '输出管理：已落盘 ' + spillTotal + ' 条 · 已裁剪 ' + prunedTotal + ' 处');
        }
        const usage = this.runRecordUsageTotal(records, runEnd);
        if (usage) {
            const totalTokens = usage.total_tokens != null
                ? Number(usage.total_tokens)
                : (Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0));
            if (Number.isFinite(totalTokens) && (totalTokens > 0 || usage.prompt_tokens != null || usage.completion_tokens != null)) {
                addOverview('usage', '用量：' + agentUiFormatNumber(totalTokens) + ' tokens',
                    '输入 ' + (usage.prompt_tokens != null ? agentUiFormatNumber(usage.prompt_tokens) : '—') +
                    ' · 输出 ' + (usage.completion_tokens != null ? agentUiFormatNumber(usage.completion_tokens) : '—'));
            }
        }
        content.appendChild(overview);

        const callViews = [];
        for (const step of steps) {
            for (const call of step.calls) {
                callViews.push({ call, card: this.runRecordCardCall(call, knownStatus, runEnded) });
            }
        }
        const expiredCount = callViews.filter(({ call }) => call.approval && (call.decision === 'cancelled' || !call.decision) &&
            (call.decisionReason === 'app_exit' || (!call.decision && ['interrupted', 'cancelled'].includes(knownStatus)))).length;
        const unknownCount = callViews.filter(({ call }) => call.started && !call.result).length;
        const warnings = [];
        if (knownStatus === 'interrupted' || (!runEnd && !knownStatus && records.length)) {
            warnings.push('应用退出或异常终止时此运行尚未完成；未完成的操作结果可能未知，已写入的文件不会回滚。');
        }
        if (expiredCount) warnings.push('应用退出时有 ' + expiredCount + ' 个待审批请求；这些请求已失效，未执行任何操作。');
        if (unknownCount) warnings.push('有 ' + unknownCount + ' 个工具调用在中断前已开始但未完成，结果未知，不会自动重放。');
        if (runEnd && runEnd.error) warnings.push('运行错误：' + String(runEnd.error));
        if (result && Number(result.badLines) > 0) warnings.push('运行记录中有 ' + Number(result.badLines) + ' 行无法解析，已跳过。');
        if (!runEnd && !knownStatus) warnings.push('运行记录不完整（缺少结束记录）。');
        if (warnings.length) {
            const warningWrap = agentUiEl('div', 'agent-run-record-warnings');
            for (const text of warnings) {
                const line = agentUiEl('div', 'agent-run-record-warning');
                line.append(agentUiIcon('ph-warning'), agentUiEl('span', '', text));
                warningWrap.appendChild(line);
            }
            content.appendChild(warningWrap);
        }

        if (data.notices.length) {
            const notices = agentUiEl('div', 'agent-run-record-notices agent-notices');
            for (const record of data.notices) {
                const level = record.level === 'warn' ? 'warn' : 'info';
                const line = agentUiEl('div', 'agent-notice agent-notice-' + level);
                line.dataset.level = level;
                if (record.code) line.dataset.code = String(record.code);
                line.textContent = record.message || (record.code ? '提示：' + record.code : '');
                notices.appendChild(line);
            }
            content.appendChild(notices);
        }

        // v2.5 C: context-pressure section (rendered after notices, before steps).
        const backendId = typeof header.backend === 'string' ? header.backend : '';
        const isExternalRun = !!(backendId && backendId !== 'builtin')
            || !!(header.external && typeof header.external === 'object');
        const usageForContext = this.runRecordUsageTotal(records, runEnd);
        const formatUsageDetail = usage => {
            if (!usage || typeof usage !== 'object') return '—';
            const prompt = usage.prompt_tokens != null && Number.isFinite(Number(usage.prompt_tokens)) ? Number(usage.prompt_tokens) : null;
            const completion = usage.completion_tokens != null && Number.isFinite(Number(usage.completion_tokens)) ? Number(usage.completion_tokens) : null;
            const totalRaw = usage.total_tokens != null && Number.isFinite(Number(usage.total_tokens)) ? Number(usage.total_tokens) : null;
            const total = totalRaw != null ? totalRaw : ((prompt || 0) + (completion || 0));
            if (!(total > 0 || prompt != null || completion != null)) return '—';
            return '输入 ' + (prompt != null ? agentUiFormatNumber(prompt) : '—') +
                ' · 输出 ' + (completion != null ? agentUiFormatNumber(completion) : '—') +
                ' · 合计 ' + agentUiFormatNumber(total) + ' tokens';
        };
        if (isExternalRun) {
            const section = agentUiEl('section', 'agent-run-record-context');
            section.dataset.mode = 'external';
            section.dataset.level = 'normal';
            section.setAttribute('aria-label', '上下文');
            const head = agentUiEl('div', 'agent-run-record-context-head');
            head.appendChild(agentUiIcon('ph-chart-bar'));
            const title = backendId === 'dsh-acp' ? 'DSH (ACP) 用量（thread 差分）'
                : (backendId === 'codex-cli' ? 'Codex 用量（thread 差分）' : '外部引擎用量（thread 差分）');
            head.appendChild(agentUiEl('span', 'agent-run-record-context-title', title));
            section.appendChild(head);
            const grid = agentUiEl('div', 'agent-run-record-context-grid');
            const metric = agentUiEl('div', 'agent-context-metric');
            metric.dataset.field = 'actualUsage';
            metric.appendChild(agentUiEl('span', 'agent-context-metric-label', '用量（thread 差分）'));
            let totalTokens = null;
            if (usageForContext && usageForContext.total_tokens != null && Number.isFinite(Number(usageForContext.total_tokens))) {
                totalTokens = Number(usageForContext.total_tokens);
            } else if (usageForContext && (usageForContext.prompt_tokens != null || usageForContext.completion_tokens != null)) {
                totalTokens = Number(usageForContext.prompt_tokens || 0) + Number(usageForContext.completion_tokens || 0);
            }
            metric.appendChild(agentUiEl('span', 'agent-context-metric-value',
                totalTokens != null && Number.isFinite(totalTokens)
                    ? '用量：' + agentUiFormatNumber(totalTokens) + ' tokens' : '用量：—'));
            grid.appendChild(metric);
            section.appendChild(grid);
            section.appendChild(agentUiEl('p', 'agent-run-record-context-note', AGENT_CONTEXT_EXTERNAL_NOTE));
            content.appendChild(section);
        } else {
            const budgets = Array.isArray(data.contextBudgets) ? data.contextBudgets : [];
            const spillStats = data.spillStats && typeof data.spillStats === 'object' ? data.spillStats : { count: 0, chars: 0 };
            const prunedStats = data.prunedStats && typeof data.prunedStats === 'object' ? data.prunedStats : { count: 0, freedChars: 0 };
            const hasBudget = budgets.length > 0;
            if (hasBudget || spillStats.count > 0 || prunedStats.count > 0) {
                const latest = hasBudget ? budgets[budgets.length - 1] : null;
                const knownWindow = !!(latest && !latest.unknownWindow
                    && Number(latest.contextWindowTokens) > 0 && latest.percent != null);
                const percent = latest && latest.percent != null ? agentUiContextPercent(latest.percent) : null;
                const level = knownWindow ? agentUiContextLevel(latest) : 'normal';
                const section = agentUiEl('section', 'agent-run-record-context');
                section.dataset.mode = 'builtin';
                section.dataset.level = level;
                section.setAttribute('aria-label', '上下文');
                const head = agentUiEl('div', 'agent-run-record-context-head');
                head.appendChild(agentUiIcon('ph-chart-bar'));
                head.appendChild(agentUiEl('span', 'agent-run-record-context-title', '上下文'));
                const levelBadge = agentUiEl('span', 'agent-context-level-badge',
                    level === 'bad' ? '接近/超过上限' : '接近上限');
                levelBadge.dataset.level = level;
                levelBadge.hidden = level === 'normal';
                head.appendChild(levelBadge);
                section.appendChild(head);
                const note = agentUiEl('p', 'agent-run-record-context-note',
                    hasBudget ? (knownWindow ? '' : AGENT_CONTEXT_UNKNOWN_NOTE) : AGENT_CONTEXT_NO_BUDGET_NOTE);
                note.hidden = hasBudget && knownWindow;
                section.appendChild(note);
                const grid = agentUiEl('div', 'agent-run-record-context-grid');
                const addMetric = (field, label, value) => {
                    const metric = agentUiEl('div', 'agent-context-metric');
                    metric.dataset.field = field;
                    metric.appendChild(agentUiEl('span', 'agent-context-metric-label', label));
                    metric.appendChild(agentUiEl('span', 'agent-context-metric-value', value));
                    grid.appendChild(metric);
                };
                addMetric('contextWindow', '上下文窗口',
                    latest && Number(latest.contextWindowTokens) > 0
                        ? agentUiFormatNumber(latest.contextWindowTokens) + ' tokens'
                        : (hasBudget ? '未知窗口' : '—'));
                addMetric('estimatedInput', '估算输入', latest ? agentUiFormatNumber(latest.estimatedInput) + ' tokens' : '—');
                addMetric('outputReserve', '输出预留', latest ? agentUiFormatNumber(latest.outputReserve) + ' tokens' : '—');
                addMetric('percent', '当前占用', knownWindow ? '~' + percent + '%' : '—');
                addMetric('remaining', '剩余',
                    knownWindow && latest.remaining != null ? '~' + agentUiFormatNumber(latest.remaining) + ' tokens' : '—');
                addMetric('actualUsage', '实际 usage', formatUsageDetail(usageForContext));
                addMetric('spillStats', '已落盘',
                    spillStats.count > 0
                        ? ' ' + spillStats.count + ' 处 · ' + agentUiFormatNumber(spillStats.chars) + ' 字符'
                        : ' 0 处');
                addMetric('prunedStats', '已裁剪',
                    prunedStats.count > 0
                        ? ' ' + prunedStats.count + ' 处 · 释放 ' + agentUiFormatNumber(prunedStats.freedChars) + ' 字符'
                        : ' 0 处');
                section.appendChild(grid);
                const warning = agentUiEl('p', 'agent-context-warning');
                warning.hidden = level === 'normal';
                if (level !== 'normal') {
                    warning.appendChild(agentUiIcon('ph-warning'));
                    warning.appendChild(agentUiEl('span', '',
                        (level === 'bad' ? AGENT_CONTEXT_WARNING_CRITICAL : AGENT_CONTEXT_WARNING_HIGH)
                            .replace('%P%', String(percent) + '%')));
                }
                section.appendChild(warning);
                const actionsWrap = agentUiEl('div', 'agent-run-record-context-actions');
                actionsWrap.appendChild(agentUiEl('div', 'agent-run-record-context-actions-title', '裁剪与落盘动作'));
                const actionList = agentUiEl('ul', 'agent-context-action-list');
                const empty = agentUiEl('p', 'agent-context-action-empty', '本次运行没有裁剪或落盘动作。');
                let actionCount = 0;
                let lastPruneCount = 0;
                let truncatedActions = false;
                const sortedBudgets = budgets.slice().sort((a, b) => (Number(a.step) || 0) - (Number(b.step) || 0));
                for (const budget of sortedBudgets) {
                    for (const action of Array.isArray(budget.actions) ? budget.actions : []) {
                        if (!action || typeof action !== 'object') continue;
                        const kind = String(action.kind || '');
                        const count = Math.max(0, Math.floor(Number(action.count) || 0));
                        if (!kind || count <= 0) continue;
                        if (kind === 'prune_old') {
                            if (count <= lastPruneCount) continue;
                            lastPruneCount = count;
                        }
                        if (actionCount >= AGENT_CONTEXT_ACTION_LIMIT) { truncatedActions = true; break; }
                        const li = agentUiEl('li', 'agent-context-action');
                        li.dataset.kind = kind === 'spill' ? 'spill' : 'prune';
                        li.dataset.step = String(budget.step);
                        const label = AGENT_CONTEXT_ACTION_LABELS[kind] || kind;
                        li.textContent = '第 ' + budget.step + ' 步 · ' + label + '：' + count + ' 处';
                        actionList.appendChild(li);
                        actionCount++;
                    }
                    if (truncatedActions) break;
                }
                actionsWrap.appendChild(actionList);
                if (truncatedActions) {
                    actionsWrap.appendChild(agentUiEl('p', 'agent-run-record-note',
                        '…仅显示前 ' + AGENT_CONTEXT_ACTION_LIMIT + ' 条'));
                }
                empty.hidden = actionCount > 0;
                actionsWrap.appendChild(empty);
                section.appendChild(actionsWrap);
                content.appendChild(section);
            }
        }

        const stepsWrap = agentUiEl('div', 'agent-run-record-steps');
        let toolCount = 0;
        for (const step of steps) {
            const stepNode = this.createStepShell(step.step);
            if (stepNode.details) stepNode.details.open = true;
            const recordActivity = this.describeStepActivity(step.calls, { running: false });
            agentUiSetText(stepNode.title, step.calls.length ? recordActivity.label : ('第 ' + (step.step || '') + ' 步'));
            if (stepNode.icon) stepNode.icon.className = 'ph ' + recordActivity.icon + ' agent-activity-icon';
            const ended = step.endRecord || {};
            const parts = [];
            const durationText = this.formatDuration(ended.durationMs != null ? ended.durationMs : step.durationMs);
            if (durationText) parts.push('耗时 ' + durationText);
            const stepUsage = ended.usage || step.usage || null;
            if (stepUsage) {
                const tokens = stepUsage.total_tokens != null
                    ? Number(stepUsage.total_tokens)
                    : (stepUsage.prompt_tokens != null || stepUsage.completion_tokens != null
                        ? Number(stepUsage.prompt_tokens || 0) + Number(stepUsage.completion_tokens || 0) : null);
                if (tokens != null && Number.isFinite(tokens)) parts.push(agentUiFormatNumber(tokens) + ' tokens');
            }
            agentUiSetText(stepNode.meta, parts.join(' · '));
            const narration = String(step.assistantText || '');
            const narrationTruncated = narration.length > AGENT_RUN_RECORD_TEXT_LIMIT;
            if (narration) {
                agentUiSetText(stepNode.text, narrationTruncated
                    ? narration.slice(0, AGENT_RUN_RECORD_TEXT_LIMIT) + '…'
                    : narration);
                stepNode.text.hidden = false;
                if (narrationTruncated) {
                    stepNode.section.appendChild(agentUiEl('p', 'agent-run-record-note',
                        '步骤文本过长，仅显示前 ' + agentUiFormatNumber(AGENT_RUN_RECORD_TEXT_LIMIT) +
                        ' 字符（共 ' + agentUiFormatNumber(narration.length) + ' 字符）。'));
                }
            }
            if (!step.calls.length && !narration) {
                stepNode.section.appendChild(agentUiEl('p', 'agent-run-record-empty', '本步没有可显示的内容。'));
            }
            for (const call of step.calls) {
                const cardData = this.runRecordCardCall(call, knownStatus, runEnded);
                const card = this.createToolCard(cardData, { runId: String(result.runId || header.runId || '') });
                this.updateToolCard(card, cardData, {
                    history: true,
                    runId: String(result.runId || header.runId || ''),
                    runStatus: knownStatus
                });
                card.element.dataset.record = 'true';
                stepNode.cards.appendChild(card.element);
                toolCount++;
            }
            stepsWrap.appendChild(stepNode.section);
        }
        if (steps.length) content.appendChild(stepsWrap);
        else content.appendChild(agentUiEl('p', 'agent-run-record-empty', '这次运行没有可显示的步骤记录。'));

        // v2.4 C: subagent section in the parent run record (spec §3.2).
        if (data.subagents.length) {
            const subWrap = agentUiEl('div', 'agent-run-record-subagents');
            subWrap.appendChild(agentUiEl('div', 'agent-run-record-subagents-title', '子 Agent'));
            for (const sub of data.subagents) {
                const row = agentUiEl('div', 'agent-run-record-subagent');
                row.dataset.subagentId = sub.subagentId;
                row.dataset.status = this.normalizeSubagentStatus(sub).status;
                const meta = this.subagentStatusMeta(this.normalizeSubagentStatus(sub).status);
                const nameEl = agentUiEl('span', 'agent-subagent-name', (sub.name || '子 Agent') + '（第 ' + (sub.depth || 1) + ' 层）');
                const statusEl = agentUiEl('span', 'agent-subagent-status');
                statusEl.dataset.status = row.dataset.status;
                statusEl.append(agentUiIcon(meta.icon, 'agent-subagent-status-icon'), agentUiEl('span', 'agent-subagent-status-text', meta.label));
                const durationText = sub.durationMs > 0 ? this.formatDuration(sub.durationMs) : '';
                const durationEl = agentUiEl('span', 'agent-subagent-duration', durationText);
                durationEl.hidden = !durationText;
                const tokens = Number(sub.usage && sub.usage.total_tokens) || 0;
                const tokensEl = agentUiEl('span', 'agent-subagent-tokens', tokens > 0 ? agentUiFormatNumber(tokens) + ' tokens' : '');
                tokensEl.hidden = tokens <= 0;
                const openBtn = agentUiEl('button', 'btn btn-ghost btn-sm agent-run-record-subagent-open', '查看子 run 记录');
                openBtn.type = 'button';
                openBtn.setAttribute('aria-label', '查看子 Agent「' + (sub.name || '子 Agent') + '」的完整记录');
                const host = agentUiEl('div', 'agent-run-record-subagent-host');
                host.hidden = true;
                if (sub.childRunId) {
                    openBtn.addEventListener('click', event => {
                        event.preventDefault();
                        event.stopPropagation();
                        let record = host.querySelector('.agent-run-record');
                        if (!record) {
                            record = this.createRunRecordElement(sub.childRunId, {
                                meta: '子 Agent「' + (sub.name || '子 Agent') + '」完整记录',
                                scope: 'subagent',
                                subagentId: sub.subagentId
                            });
                            host.appendChild(record);
                            host.hidden = false;
                        }
                        if (!record.open) record.open = true;
                        void this.ensureRunRecordLoaded(record);
                    });
                } else {
                    openBtn.disabled = true;
                    openBtn.title = '子运行记录不可用';
                }
                row.append(nameEl, statusEl, durationEl, tokensEl, openBtn);
                subWrap.append(row, host);
            }
            content.appendChild(subWrap);
        }

        // v2.5 A: loaded skills section after the subagent section.
        if (Array.isArray(data.skillsLoaded) && data.skillsLoaded.length) {
            const skillWrap = agentUiEl('section', 'agent-run-record-skills');
            skillWrap.setAttribute('aria-label', '已加载技能');
            skillWrap.appendChild(agentUiEl('div', 'agent-run-record-skills-title', '已加载技能'));
            for (const item of data.skillsLoaded) {
                const row = agentUiEl('div', 'agent-run-record-skill');
                row.dataset.skillName = item.name;
                row.dataset.truncated = item.truncated === true ? 'true' : 'false';
                row.appendChild(agentUiEl('span', 'agent-run-record-skill-name', item.name));
                let metaText = '正文 ' + agentUiFormatNumber(item.chars) + ' 字符';
                const resourceCount = Array.isArray(item.resources) ? item.resources.length : 0;
                if (resourceCount > 0) metaText += ' · 资源 ' + resourceCount + ' 个';
                if (item.count > 1) metaText += ' · 加载 ' + item.count + ' 次';
                row.appendChild(agentUiEl('span', 'agent-run-record-skill-meta', metaText));
                const badge = agentUiEl('span', 'agent-run-record-skill-badge', '已截断');
                badge.hidden = item.truncated !== true;
                row.appendChild(badge);
                skillWrap.appendChild(row);
            }
            content.appendChild(skillWrap);
        }

        return {
            content,
            status: knownStatus || rawStatus,
            metaText: statusLabel + ' · ' + steps.length + ' 步 · ' + toolCount + ' 次工具调用',
            stepCount: steps.length,
            toolCount
        };
    },


    // -------------------------------------------------------------- approvals
    approvalModal() {
        return document.getElementById('agent-approval-modal');
    },

    hasApprovalApi() {
        return !!(typeof window !== 'undefined' && window.api && typeof window.api.respondAgentApproval === 'function');
    },

    findWorkspaceForApproval(request, agent) {
        if (agent && agent.workspace && typeof agent.workspace === 'object') return agent.workspace;
        const chatId = (request && request.chatId) || state.currentChatId;
        const chat = (state.chats || []).find(item => item.id === chatId);
        return this.getWorkspaceForChat(chat);
    },

    riskForTool(tool, source) {
        if (tool === 'write_file' || tool === 'edit_file') return 'write';
        if (tool === 'run_command') return 'command';
        if (tool === 'fetch_url') return 'network';
        if (source === 'mcp' || String(tool || '').startsWith('mcp__')) return 'mcp';
        return 'unknown';
    },

    nextApprovalSequence(request) {
        if (!(this._approvalSeq instanceof Map)) this._approvalSeq = new Map();
        const key = String((request && request.requestId) || 'global');
        const next = (Number(this._approvalSeq.get(key)) || 0) + 1;
        this._approvalSeq.set(key, next);
        return next;
    },

    // P0-2: a plain-language first line for the approval item, e.g.
    // 「将修改 src/login.js 1 处（+2 −1 行）」.
    buildApprovalSummary(view) {
        if (view && view.isSubagentSource && view.subagent) {
            const base = this.buildApprovalSummaryBase(view);
            return '子 Agent「' + view.subagent.name + '」（第 ' + (view.subagent.depth || 1) + ' 层）请求执行：' + base;
        }
        return this.buildApprovalSummaryBase(view);
    },

    buildApprovalSummaryBase(view) {
        const path = view.relativePath || view.absolutePath || '目标文件';
        const diff = view.normalizedDiff;
        const stats = diff ? '（+' + diff.additions + ' −' + diff.deletions + ' 行）' : '';
        if (view.risk === 'write' || view.tool === 'write_file' || view.tool === 'edit_file') {
            if (view.operation === 'create') {
                return '将新建文件 ' + path +
                    (view.content != null ? '（' + agentUiFormatNumber(view.content.length) + ' 字）' : stats);
            }
            if (view.operation === 'overwrite') return '将覆盖文件 ' + path + stats;
            if (view.operation === 'edit') {
                const blocks = agentUiCountDiffBlocks(diff);
                return '将修改 ' + path + ' ' + Math.max(1, blocks) + ' 处' + stats;
            }
            return '将修改 ' + path + stats;
        }
        if (view.tool === 'subagent') {
            const subagentName = view.subagentName || (view.target && view.target.name) || '';
            return '启动子 Agent' + (subagentName ? '「' + subagentName + '」' : '');
        }
        if (view.risk === 'command' || view.tool === 'run_command') {
            const line = String(view.command || '').split(/\r?\n/)[0] || '';
            return '将执行命令：' + (line.length > 80 ? line.slice(0, 80) + '…' : (line || '（空）'));
        }
        if (view.risk === 'network') {
            try {
                const parsed = new URL(view.url);
                return '将访问 ' + parsed.host + (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '');
            } catch (_) {
                return '将访问 ' + String(view.url || '').slice(0, 120);
            }
        }
        if (view.risk === 'mcp') {
            return '将调用 ' + (view.server || 'MCP') + ' 的 ' + (view.mcpTool || view.tool || '工具');
        }
        return '将执行 ' + (view.displayName || '该操作');
    },

    collectApprovalView(request, agent, approval) {
        const target = approval && approval.target && typeof approval.target === 'object' ? approval.target : {};
        const args = approval && approval.args && typeof approval.args === 'object' ? approval.args : {};
        const tool = approval && approval.tool ? String(approval.tool) : '';
        const source = approval && approval.source ? String(approval.source) : 'builtin';
        let risk = approval && approval.risk ? String(approval.risk) : this.riskForTool(tool, source);
        if (!AGENT_RISK_META[risk]) risk = 'unknown';
        const riskMeta = AGENT_RISK_META[risk] || AGENT_RISK_META.unknown;
        const toolMeta = this.toolMeta({ tool, source, title: approval && approval.title });
        const displayName = toolMeta.title;
        const workspace = this.findWorkspaceForApproval(request, agent);
        // v2.4.x cleanup (V24-8): a child-run approval shows the child run's
        // workspace (from the cached agent-subagent-start snapshot or the live
        // agent.subagents entry) instead of falling back to the current chat.
        const subagentMeta = approval && approval.subagent && typeof approval.subagent === 'object' ? approval.subagent : null;
        const subagentWorkspaceName = (() => {
            if (!subagentMeta || !subagentMeta.subagentId) return '';
            const rawId = String(subagentMeta.subagentId).slice(0, 80);
            // v2.5 fix (V25-5): the cache is scoped by parent/root requestId;
            // child approvals carry a derived requestId (`${parent}#saN`).
            const approvalRequestId = String((request && request.requestId) || approval.requestId || '').slice(0, 200);
            const parentRequestId = approvalRequestId.replace(/(?:#sa\d+)+$/, '');
            const id = parentRequestId ? (parentRequestId + '|' + rawId) : rawId;
            if (agent && agent.subagentWorkspaces && typeof agent.subagentWorkspaces.get === 'function') {
                const cached = agent.subagentWorkspaces.get(id)
                    || (id !== rawId ? agent.subagentWorkspaces.get(rawId) : null);
                if (cached && typeof cached.name === 'string' && cached.name) return cached.name;
            }
            const list = agent && Array.isArray(agent.subagents) ? agent.subagents : [];
            const entry = list.find(item => item && item.subagentId === rawId);
            if (entry && entry.workspace && typeof entry.workspace === 'object'
                && typeof entry.workspace.name === 'string' && entry.workspace.name) {
                return entry.workspace.name;
            }
            return '';
        })();
        const workspaceName = subagentWorkspaceName ||
            (typeof target.workspaceName === 'string' && target.workspaceName) ||
            (typeof target.workspace === 'string' && target.workspace) ||
            (workspace && workspace.name) || '';

        let operation = typeof (approval && approval.operation) === 'string' ? approval.operation
            : (typeof args.operation === 'string' ? args.operation : (typeof target.operation === 'string' ? target.operation : ''));
        if (!operation) {
            if (risk === 'command' || tool === 'run_command') operation = 'command';
            else if (tool === 'edit_file' || (risk === 'write' && (args.old_string != null || args.new_string != null))) operation = 'edit';
            else if (tool === 'write_file' || risk === 'write') {
                const deletions = Number(approval && approval.diff && approval.diff.deletions) || 0;
                if (args.overwrite === true || args.exists === true || target.exists === true || deletions > 0) operation = 'overwrite';
                else operation = 'create';
            } else if (tool === 'fetch_url' || risk === 'network') operation = 'fetch';
            else if (source === 'mcp' || risk === 'mcp') operation = 'mcp';
        }
        const operationLabel = AGENT_OPERATION_LABELS[operation] || operation || '未知操作';
        const external = approval && approval.external && typeof approval.external === 'object' ? approval.external : null;
        const targetOutside = target.outsideWorkspace === true;
        // v2.2 sandbox minimal hardening: heuristic risk tags are display-only.
        const riskTags = (Array.isArray(approval && approval.riskTags) ? approval.riskTags : (Array.isArray(args.riskTags) ? args.riskTags : []))
            .filter(tag => typeof tag === 'string' && tag).slice(0, 10);
        // v2.3 M4: sandbox enforcement facts attached to run_command approvals
        // (partial + unenforced['network','read'] for the Windows backend).
        const sandbox = approval && approval.sandbox && typeof approval.sandbox === 'object' ? approval.sandbox : null;
        // v2.4 B: child-run approval attribution + subagent launch fields.
        const subagent = approval && approval.subagent && typeof approval.subagent === 'object'
            ? {
                subagentId: String(approval.subagent.subagentId || '').slice(0, 80),
                name: String(approval.subagent.name || '').slice(0, 80),
                depth: Number(approval.subagent.depth) || 0
            }
            : null;
        const isSubagentSource = !!(subagent && subagent.name);
        const isSubagentTool = tool === 'subagent';
        const subagentName = isSubagentTool ? String(target.name || args.name || '').slice(0, 24) : '';
        const subagentTask = isSubagentTool
            ? String(target.task || args.taskPreview || args.task || '').slice(0, 500)
            : '';
        const subagentRequestedMode = isSubagentTool ? String(target.requestedMode || args.mode || '') : '';
        const subagentEffectiveMode = isSubagentTool ? String(target.mode || '') : '';
        const subagentTightened = isSubagentTool && target.permissionTightened === true;
        const subagentParentMode = isSubagentTool ? String(target.parentPermissionMode || '') : '';
        const subagentBudget = isSubagentTool && target.budget && typeof target.budget === 'object'
            ? { maxSteps: Number(target.budget.maxSteps) || 12, maxToolCalls: Number(target.budget.maxToolCalls) || 60 }
            : null;

        // Paths (write/edit tools), command/cwd, URL or MCP target.
        let relativePath = '';
        let absolutePath = '';
        if (risk === 'write' || ['write_file', 'edit_file'].includes(tool)) {
            let abs = typeof target.absolutePath === 'string' ? target.absolutePath
                : (typeof target.absolute === 'string' ? target.absolute
                    : (typeof target.path === 'string' && agentUiIsAbsolutePath(target.path) ? target.path : ''));
            let rel = typeof target.relativePath === 'string' && target.relativePath ? target.relativePath
                : (typeof target.relative === 'string' && target.relative ? target.relative
                    : (typeof target.path === 'string' && !agentUiIsAbsolutePath(target.path) ? target.path
                        : (typeof args.path === 'string' && !agentUiIsAbsolutePath(args.path) ? args.path : '')));
            if (!rel && abs && workspace && workspace.path) rel = agentUiRelativeTo(workspace.path, abs) || '';
            if (!abs && rel && workspace && workspace.path) abs = agentUiJoinPath(workspace.path, rel);
            if (!rel && abs && workspace && workspace.path) rel = agentUiRelativeTo(workspace.path, abs) || '';
            relativePath = rel || '';
            absolutePath = abs || '';
        }
        const command = String(target.command != null ? target.command : (args.command != null ? args.command : ''));
        const cwdRaw = String(target.cwd != null ? target.cwd : (args.cwd != null ? args.cwd : '.'));
        let cwdRelative = '';
        let cwdAbsolute = '';
        let cwdOutside = false;
        if (risk === 'command' || tool === 'run_command') {
            const relHint = typeof target.cwdRelative === 'string' ? target.cwdRelative : '';
            if (relHint === '.') {
                cwdRelative = '工作区根目录';
                cwdAbsolute = agentUiIsAbsolutePath(cwdRaw) ? cwdRaw : (workspace && workspace.path ? String(workspace.path) : '');
            } else if (agentUiIsAbsolutePath(cwdRaw)) {
                cwdAbsolute = cwdRaw;
                const guessed = workspace && workspace.path ? agentUiRelativeTo(workspace.path, cwdRaw) : '';
                if (targetOutside) {
                    cwdRelative = '';
                    cwdOutside = true;
                } else if (guessed) {
                    cwdRelative = relHint || guessed;
                } else if (workspace && workspace.path && String(cwdRaw).replace(/[\\/]+$/, '').toLowerCase() === String(workspace.path).replace(/[\\/]+$/, '').toLowerCase()) {
                    cwdRelative = '工作区根目录';
                } else {
                    cwdRelative = '';
                    cwdOutside = true;
                }
            } else if (!cwdRaw || cwdRaw === '.') {
                cwdRelative = '工作区根目录';
                cwdAbsolute = workspace && workspace.path ? String(workspace.path) : '';
            } else {
                cwdRelative = relHint || cwdRaw;
                cwdAbsolute = workspace && workspace.path ? agentUiJoinPath(workspace.path, cwdRelative) : '';
            }
        }
        const url = String(target.url != null ? target.url : (args.url != null ? args.url : ''));
        const server = String(target.server != null ? target.server : (approval && approval.server ? approval.server : ''));
        const mcpTool = String(target.tool != null ? target.tool : (approval && approval.tool ? approval.tool : ''));

        const normalizedDiff = this.normalizeDiff(approval && approval.diff);
        const hasDiff = !!(normalizedDiff && (normalizedDiff.lines.length || normalizedDiff.additions || normalizedDiff.deletions));
        const content = typeof args.content === 'string' ? args.content : null;
        const oldString = typeof args.old_string === 'string' ? args.old_string : null;
        const newString = typeof args.new_string === 'string' ? args.new_string : null;

        let valid = true;
        if (risk === 'write' || tool === 'write_file' || tool === 'edit_file') {
            valid = !!(relativePath || absolutePath) && (hasDiff || content != null || (oldString != null && newString != null));
        } else if (isSubagentTool) {
            valid = !!(subagentName && subagentTask);
        } else if (risk === 'command' || tool === 'run_command') {
            valid = !!command.trim();
        } else if (risk === 'network') {
            valid = !!url.trim();
        } else if (risk === 'mcp') {
            valid = !!(server && (mcpTool || tool));
        } else {
            valid = !!(relativePath || absolutePath || command.trim() || url.trim() || server || target.path || target.url || target.command);
        }

        const relativeDisplay = relativePath || absolutePath || '目标文件';
        const statsText = hasDiff ? '（新增 ' + normalizedDiff.additions + ' 行，删除 ' + normalizedDiff.deletions + ' 行）' : '';
        // M3-S2: an outside-workspace target must never be described as
        // "工作区内" in the impact sentence either (fields already say 工作区外).
        const pathOutsideWorkspace = targetOutside || (!!absolutePath && !relativePath);
        const impactDisplay = pathOutsideWorkspace ? (absolutePath || relativeDisplay) : relativeDisplay;
        let impact = '';
        if (risk === 'write' || tool === 'write_file' || tool === 'edit_file') {
            if (pathOutsideWorkspace) {
                if (operation === 'create') impact = '将在工作区外新建文件「' + impactDisplay + '」，请特别确认。';
                else if (operation === 'overwrite') impact = '将覆盖工作区外文件「' + impactDisplay + '」的现有内容' + statsText + '。此操作无法自动撤销。';
                else if (operation === 'edit') impact = '将修改工作区外文件「' + impactDisplay + '」中的指定内容' + statsText + '，其余内容保持不变。';
                else impact = '将修改工作区外的文件「' + impactDisplay + '」，请特别确认。';
            } else if (operation === 'create') impact = '将在工作区内新建文件「' + relativeDisplay + '」，不会修改其他文件。';
            else if (operation === 'overwrite') impact = '将覆盖文件「' + relativeDisplay + '」的现有内容' + statsText + '。此操作无法自动撤销。';
            else if (operation === 'edit') {
                if (args.replace_all === true) impact = '将替换文件「' + relativeDisplay + '」中所有匹配的文本' + statsText + '，其余内容保持不变。';
                else impact = '将修改文件「' + relativeDisplay + '」中的指定内容' + statsText + '，其余内容保持不变。';
            } else {
                impact = '将修改工作区内的文件「' + relativeDisplay + '」，请仔细确认。';
            }
        } else if (isSubagentTool) {
            const suppliedImpact = approval && typeof approval.impact === 'string' ? approval.impact.trim() : '';
            impact = suppliedImpact || '将启动子 Agent 执行独立任务；会消耗 token，子 Agent 的写操作与命令仍需逐次确认。';
        } else if (risk === 'command' || tool === 'run_command') {
            if (source === 'external') {
                const suppliedImpact = approval && typeof approval.impact === 'string' ? approval.impact.trim() : '';
                impact = suppliedImpact || '将执行上述命令；命令以当前用户权限运行，可能访问工作区外文件与网络；外部引擎沙箱策略见当前权限档。';
            } else {
                impact = '将在沙箱中执行上述命令（仅限制工作区写入，读取与网络不受限制，不是完整沙箱）。';
                if (riskTags.length) impact += '风险提示（启发式，未拦截）：' + riskTags.join('、');
            }
        } else if (risk === 'network') {
            let host = url;
            try { host = new URL(url).host || url; } catch (_) {}
            impact = '将访问外部地址 ' + host + '。';
        } else if (risk === 'mcp') {
            impact = '将调用 MCP 服务器「' + (server || '未知') + '」的工具「' + (mcpTool || tool || '未知') + '」。';
        } else {
            impact = '该操作可能需要修改文件或执行命令，请仔细确认。';
        }

        const targetSummary = this.formatTarget({
            tool, target, argsSummary: args, args
        });
        const purpose = typeof approval.purpose === 'string' && approval.purpose
            ? approval.purpose
            : (typeof approval.note === 'string' && approval.note
                ? approval.note
                : (displayName + (targetSummary ? '：' + targetSummary : '')));
        const reasonText = typeof approval.reason === 'string' && approval.reason.trim()
            ? approval.reason.trim().slice(0, 300)
            : (purpose ? purpose + '（根据工具与目标推断）' : '');
        return {
            approvalId: String(approval.approvalId || ''),
            callId: String(approval.callId || ''),
            requestId: String(approval.requestId || (request && request.requestId) || ''),
            step: approval.step,
            tool,
            source,
            isExternal: !!external,
            external,
            backend: source === 'external'
                ? ((approval && approval.backend) || (request && request.agentState && request.agentState.backend) || 'codex-cli')
                : 'builtin',
            permissionMode: approval.permissionMode || '',
            reason: reasonText,
            sandbox,
            subagent,
            isSubagentSource,
            isSubagentTool,
            subagentName,
            subagentTask,
            subagentRequestedMode,
            subagentEffectiveMode,
            subagentTightened,
            subagentParentMode,
            subagentBudget,
            commandActions: Array.isArray(approval.commandActions) ? approval.commandActions : [],
            riskTags,
            risk,
            riskMeta,
            displayName,
            operation,
            operationLabel,
            workspaceName,
            relativePath,
            absolutePath,
            command,
            cwdRaw,
            cwdRelative,
            cwdAbsolute,
            cwdOutside,
            pathOutsideWorkspace,
            timeoutMs: Number.isFinite(Number(args.timeout_ms)) && Number(args.timeout_ms) > 0 ? Number(args.timeout_ms) : null,
            url,
            server,
            mcpTool,
            normalizedDiff,
            hasDiff,
            content,
            oldString,
            newString,
            valid,
            impact,
            purpose
        };
    },

    buildApprovalField(dl, label, className, dataField, text) {
        const row = agentUiEl('div', 'agent-approval-field');
        row.appendChild(agentUiEl('dt', '', label));
        const dd = agentUiEl('dd', className || '');
        if (dataField) dd.dataset.field = dataField;
        dd.textContent = text == null || text === '' ? '—' : String(text);
        row.appendChild(dd);
        dl.appendChild(row);
        return dd;
    },

    buildApprovalSnippetBlock(title, text) {
        const block = agentUiEl('div', 'agent-approval-snippet');
        block.appendChild(agentUiEl('div', 'agent-approval-snippet-title', title));
        const original = String(text == null ? '' : text);
        const truncated = original.length > AGENT_PREVIEW_LIMIT;
        const pre = agentUiEl('pre', 'agent-tool-pre agent-approval-snippet-pre', truncated ? original.slice(0, AGENT_PREVIEW_LIMIT) : original);
        block.appendChild(pre);
        if (truncated) {
            block.appendChild(agentUiEl('p', 'agent-approval-snippet-note',
                '内容过大，仅显示前 ' + agentUiFormatNumber(AGENT_PREVIEW_LIMIT) + ' 字符（共 ' + agentUiFormatNumber(original.length) + ' 字符）。'));
        }
        return { block, pre };
    },

    createApprovalItem(request, agent, approval, sequence) {
        const view = this.collectApprovalView(request, agent, approval);
        const item = agentUiEl('article', 'agent-approval-item');
        item.dataset.approvalId = view.approvalId;
        item.dataset.callId = view.callId;
        item.dataset.risk = view.risk;
        item.dataset.submitting = 'false';

        const summaryEl = agentUiEl('p', 'agent-approval-summary', this.buildApprovalSummary(view));
        summaryEl.dataset.field = 'summary';
        item.appendChild(summaryEl);
        // v2.4 B: source line for approvals raised by a child run.
        if (view.isSubagentSource && view.subagent) {
            const sourceEl = agentUiEl('p', 'agent-approval-subagent');
            sourceEl.dataset.field = 'subagentSource';
            sourceEl.dataset.subagentId = view.subagent.subagentId;
            sourceEl.dataset.subagentName = view.subagent.name;
            sourceEl.dataset.depth = String(view.subagent.depth || 1);
            sourceEl.append(agentUiIcon('ph-users-three'));
            const label = agentUiEl('span', 'agent-approval-subagent-label', '来源：');
            const name = agentUiEl('span', 'agent-approval-subagent-name',
                '子 Agent「' + view.subagent.name + '」（第 ' + (view.subagent.depth || 1) + ' 层）');
            sourceEl.append(label, name);
            item.appendChild(sourceEl);
        }
        if (view.isExternal) {
            const engineLabel = typeof externalBackendName === 'function' ? externalBackendName(view.backend) : 'Codex';
            const engineBadge = agentUiEl('span', 'agent-approval-engine-badge', engineLabel);
            engineBadge.dataset.field = 'engineBadge';
            item.appendChild(engineBadge);
            const externalNote = agentUiEl('p', 'agent-approval-external-note', '外部引擎（' + engineLabel + '）审批：仅本次有效；其沙箱策略与自带 Agent 不同，部分操作可能不弹卡；不保证读取范围。');
            externalNote.dataset.field = 'externalNote';
            item.appendChild(externalNote);
        }
        const seq = Number(sequence) > 0 ? Math.floor(Number(sequence)) : 0;
        if (seq > 0) {
            const seqEl = agentUiEl('p', 'agent-approval-seq', '本次任务第 ' + seq + ' 次确认');
            seqEl.dataset.field = 'confirmSeq';
            seqEl.dataset.seq = String(seq);
            item.appendChild(seqEl);
        }

        const head = agentUiEl('div', 'agent-approval-item-head');
        const riskBadge = agentUiEl('span', 'agent-risk-badge');
        riskBadge.dataset.risk = view.risk;
        riskBadge.append(agentUiIcon(view.riskMeta.icon), agentUiEl('span', '', view.riskMeta.label));
        head.append(riskBadge, agentUiEl('span', 'agent-approval-tool', view.displayName));
        item.appendChild(head);
        // v2.2 UI review: view.reason already carries purpose (or the model's
        // explicit reason); rendering a separate purpose line duplicated it.
        if (view.purpose && !view.reason) {
            item.appendChild(agentUiEl('p', 'agent-approval-purpose', view.purpose));
        }
        if (view.reason) {
            const reasonEl = agentUiEl('p', 'agent-approval-reason', '为什么需要这一步：' + view.reason);
            reasonEl.dataset.field = 'reason';
            item.appendChild(reasonEl);
        }

        const dl = agentUiEl('dl', 'agent-approval-fields');
        if (view.workspaceName) this.buildApprovalField(dl, '工作区', 'agent-approval-workspace', 'workspace', view.workspaceName);
        this.buildApprovalField(dl, '操作类型', 'agent-approval-operation', 'operation', view.operationLabel);
        if (view.risk === 'write' || view.tool === 'write_file' || view.tool === 'edit_file') {
            const pathValue = view.absolutePath || view.relativePath;
            const absPathDd = this.buildApprovalField(dl, '绝对路径', 'agent-approval-path agent-approval-path-small', 'path', pathValue);
            const copyBtn = agentUiEl('button', 'agent-link-btn agent-approval-copy-btn', '复制');
            copyBtn.type = 'button';
            copyBtn.title = '复制绝对路径';
            copyBtn.setAttribute('aria-label', '复制绝对路径');
            copyBtn.addEventListener('click', () => agentUiCopyText(pathValue, copyBtn));
            absPathDd.appendChild(copyBtn);
            if (view.pathOutsideWorkspace) {
                this.buildApprovalField(dl, '工作区外路径', 'agent-approval-relpath agent-approval-outside', 'relativePath', view.absolutePath);
                const outsideNote = agentUiEl('p', 'agent-approval-outside-note', '该路径在工作区之外，请特别确认。');
                outsideNote.dataset.field = 'outsideWorkspace';
                dl.appendChild(outsideNote);
            } else {
                this.buildApprovalField(dl, '工作区内路径', 'agent-approval-relpath', 'relativePath', view.relativePath || view.absolutePath);
            }
        } else if (view.isSubagentTool) {
            // v2.4 B: delegation launch card fields (no command/diff).
            this.buildApprovalField(dl, '子 Agent 名称', 'agent-approval-subagent-name', 'subagentName', view.subagentName);
            const taskDd = this.buildApprovalField(dl, '任务摘要', 'agent-approval-task', 'taskSummary', view.subagentTask);
            taskDd.style.whiteSpace = 'pre-wrap';
            const modeLabels = { readonly: '只读', standard: '标准', 'full-auto': '全自动' };
            const requested = view.subagentRequestedMode
                ? (modeLabels[view.subagentRequestedMode] || view.subagentRequestedMode)
                : '未指定（继承父档位）';
            const tightened = view.subagentTightened
                ? '（已收紧为' + (modeLabels[view.subagentEffectiveMode] || view.subagentEffectiveMode || '标准') + '）'
                : '';
            this.buildApprovalField(dl, '请求档位', 'agent-approval-requested-permission', 'requestedPermission', requested + tightened);
            const budget = view.subagentBudget || { maxSteps: 12, maxToolCalls: 60 };
            this.buildApprovalField(dl, '预计预算', 'agent-approval-budget', 'estimatedBudget',
                '步数 ≤' + budget.maxSteps + ' · 工具调用 ≤' + budget.maxToolCalls + ' · token ≤ 父剩余 50%');
        } else if (view.risk === 'command' || view.tool === 'run_command') {
            const commandField = agentUiEl('div', 'agent-approval-field');
            commandField.appendChild(agentUiEl('dt', '', '完整命令'));
            const dd = agentUiEl('dd', '');
            dd.dataset.field = 'command';
            dd.appendChild(agentUiEl('pre', 'agent-tool-pre agent-approval-command', view.command));
            commandField.appendChild(dd);
            dl.appendChild(commandField);
            const cwdDisplay = view.cwdOutside
                ? '工作区外：' + (view.cwdAbsolute || view.cwdRaw)
                : (view.cwdAbsolute && view.cwdRelative && view.cwdAbsolute !== view.cwdRelative
                ? view.cwdAbsolute + '（工作区内：' + view.cwdRelative + '）'
                : (view.cwdAbsolute || view.cwdRelative));
            const cwdDd = this.buildApprovalField(dl, '工作目录', 'agent-approval-cwd', 'cwd', cwdDisplay);
            if (view.cwdOutside) cwdDd.dataset.outside = 'true';
            if (view.timeoutMs) {
                this.buildApprovalField(dl, '超时', 'agent-approval-timeout', 'timeout', Math.round(view.timeoutMs) + ' ms');
            }
            if (view.sandbox && view.sandbox.mode) {
                const sb = view.sandbox;
                const modeLabel = sb.mode === 'workspace-write'
                    ? '工作区写入沙箱（仅限制工作区写入）'
                    : (sb.mode === 'read-only'
                        ? '只读沙箱（工作区写入被拒绝）'
                        : (sb.mode === 'danger-full-access' ? '无沙箱（danger-full-access）' : String(sb.mode)));
                const parts = [modeLabel];
                if (sb.enforcement) parts.push('enforcement: ' + sb.enforcement);
                if (Array.isArray(sb.unenforced) && sb.unenforced.length) parts.push('未强制：' + sb.unenforced.join('、'));
                this.buildApprovalField(dl, '沙箱', 'agent-approval-sandbox', 'sandbox', parts.join(' · '));
            }
            const actionLabels = (Array.isArray(view.commandActions) ? view.commandActions : [])
                .map(action => typeof action === 'string' ? action : String((action && (action.label || action.name || action.command || action.type)) || '').trim())
                .filter(Boolean).slice(0, 20);
            if (actionLabels.length) {
                const actionsEl = agentUiEl('div', 'agent-approval-command-actions');
                actionsEl.dataset.field = 'commandActions';
                actionsEl.appendChild(agentUiEl('span', 'agent-approval-command-actions-label', '动作摘要：'));
                for (const label of actionLabels) actionsEl.appendChild(agentUiEl('span', 'agent-approval-command-action', label));
                dl.appendChild(actionsEl);
            }
        } else if (view.risk === 'network') {
            this.buildApprovalField(dl, '目标地址', 'agent-approval-url', 'url', view.url);
        } else if (view.risk === 'mcp') {
            this.buildApprovalField(dl, '服务器', 'agent-approval-server', 'server', view.server);
            this.buildApprovalField(dl, '工具名称', 'agent-approval-mcp-tool', 'tool', view.mcpTool || view.tool);
        }
        item.appendChild(dl);

        const preview = agentUiEl('div', 'agent-approval-preview');
        if (view.hasDiff) {
            preview.dataset.kind = 'diff';
            const diffEl = this.renderDiff(view.normalizedDiff, { title: '变更预览' });
            if (diffEl) preview.appendChild(diffEl);
        } else if (view.risk === 'write' || view.tool === 'write_file' || view.tool === 'edit_file') {
            if (view.operation === 'edit' && view.oldString != null && view.newString != null) {
                preview.dataset.kind = 'snippets';
                const before = this.buildApprovalSnippetBlock('替换前', view.oldString);
                before.pre.classList.add('agent-approval-old');
                const after = this.buildApprovalSnippetBlock('替换后', view.newString);
                after.pre.classList.add('agent-approval-new');
                preview.append(before.block, after.block);
            } else if (view.content != null) {
                preview.dataset.kind = 'content';
                const block = this.buildApprovalSnippetBlock('写入内容预览', view.content);
                block.pre.classList.add('agent-approval-content');
                preview.appendChild(block.block);
            }
        }
        preview.hidden = preview.childNodes.length === 0;
        item.appendChild(preview);

        // v2.2 sandbox minimal hardening: heuristic risk tags (display only,
        // never a sandbox / never blocks the call).
        if (Array.isArray(view.riskTags) && view.riskTags.length) {
            const riskLine = agentUiEl('p', 'agent-approval-risk-tags', '风险提示（启发式，未拦截）：' + view.riskTags.join('、'));
            riskLine.dataset.field = 'riskTags';
            riskLine.dataset.level = 'attention';
            item.appendChild(riskLine);
        }

        const impact = agentUiEl('p', 'agent-approval-impact');
        impact.append(agentUiIcon('ph-info'), (() => {
            const wrap = agentUiEl('span');
            const strong = agentUiEl('strong', '', '预期影响：');
            wrap.append(strong, document.createTextNode(view.impact));
            return wrap;
        })());
        item.appendChild(impact);
        item.appendChild(agentUiEl('p', 'agent-approval-consent-note', '此操作每次都会单独询问；不会记住为会话或永久授权。此操作无法自动撤销。允许后仅执行这一次；拒绝则不会执行该操作，任务会继续。'));

        const invalid = agentUiEl('p', 'agent-approval-invalid', '审批信息不完整，无法确认。你可以拒绝此操作或停止运行。');
        invalid.setAttribute('role', 'alert');
        invalid.hidden = view.valid;
        item.appendChild(invalid);
        const errorEl = agentUiEl('p', 'agent-approval-error');
        errorEl.setAttribute('role', 'alert');
        errorEl.hidden = true;
        item.appendChild(errorEl);

        const actions = agentUiEl('div', 'agent-approval-actions');
        const denyBtn = agentUiEl('button', 'btn btn-ghost agent-approval-deny', '拒绝');
        denyBtn.type = 'button';
        denyBtn.dataset.decision = 'deny';
        denyBtn.title = '拒绝：不执行此操作，任务继续';
        actions.appendChild(denyBtn);
        let rememberBtn = null;
        let allowBtn = null;
        if (view.valid && !view.isExternal) {
            rememberBtn = agentUiEl('button', 'btn btn-ghost agent-approval-remember', '本次对话不再询问');
            rememberBtn.type = 'button';
            rememberBtn.dataset.action = 'remember_session';
            rememberBtn.dataset.remember = 'true';
            rememberBtn.title = '允许本次，并在本次应用运行期间对本对话的「' + (view.tool || '此') + '」工具不再重复弹窗（不跨对话共享，重启/重载或删除对话后恢复询问）';
            actions.appendChild(rememberBtn);
        }
        if (view.valid) {
            allowBtn = agentUiEl('button', 'btn btn-primary agent-approval-allow', '允许一次');
            allowBtn.type = 'button';
            allowBtn.dataset.decision = 'allow_once';
            allowBtn.title = '允许后仅执行这一次；此操作无法自动撤销';
            actions.appendChild(allowBtn);
        }
        item.appendChild(actions);

        const feedbackWrap = agentUiEl('details', 'agent-approval-feedback');
        const feedbackSummary = agentUiEl('summary', 'agent-approval-feedback-summary', '拒绝并说明原因（可选）');
        const feedbackInput = document.createElement('textarea');
        feedbackInput.className = 'agent-approval-feedback-input';
        feedbackInput.dataset.field = 'feedback';
        feedbackInput.maxLength = 500;
        feedbackInput.rows = 2;
        feedbackInput.placeholder = '拒绝并说明原因（可选，≤500 字）';
        feedbackWrap.append(feedbackSummary, feedbackInput);
        item.appendChild(feedbackWrap);

        return { element: item, view, denyBtn, rememberBtn, allowBtn, errorEl, invalidEl: invalid, submitting: false, feedbackInput };
    },

    addApprovalItem(request, agent, approval) {
        if (!approval || !approval.approvalId) return null;
        const requestId = String(approval.requestId || (request && request.requestId) || '');
        const entry = this.createApprovalItem(request, agent, approval, this.nextApprovalSequence(request));
        entry.approvalId = String(approval.approvalId);
        entry.requestId = requestId;
        entry.callId = String(approval.callId || '');
        const list = document.getElementById('agent-approval-list');
        if (!list) return null;
        list.appendChild(entry.element);
        this._approvalItems.set(entry.approvalId, entry);
        if (!this.hasApprovalApi()) {
            entry.errorEl.hidden = false;
            entry.errorEl.textContent = '当前版本不支持审批操作，请升级客户端后再试。';
        }
        this.updateApprovalCount();
        return entry;
    },

    updateApprovalCount() {
        const countEl = document.getElementById('agent-approval-count');
        if (!countEl) return;
        const count = this._approvalItems.size;
        agentUiSetText(countEl, '待确认 ' + count + ' 项');
    },

    syncApprovals(request, agent) {
        const approvals = agent && agent.approvals && typeof agent.approvals === 'object' ? agent.approvals : {};
        const currentIds = Object.keys(approvals);
        // Drop dismissed ids whose approval is no longer pending.
        for (const id of Array.from(this._dismissedApprovals.keys())) {
            if (!currentIds.includes(id)) this._dismissedApprovals.delete(id);
        }
        for (const id of currentIds) {
            if (this._dismissedApprovals.has(id)) continue;
            if (!this._approvalItems.has(id)) {
                this.addApprovalItem(request, agent, approvals[id]);
            }
        }
        const requestId = String(request && request.requestId || '');
        let removedAny = false;
        let removedHadFocus = false;
        for (const item of Array.from(this._approvalItems.values())) {
            if (item.requestId !== requestId) continue;
            if (currentIds.includes(item.approvalId)) continue;
            const hadFocus = !!item.element.contains(document.activeElement);
            if (hadFocus) removedHadFocus = true;
            item.element.remove();
            this._approvalItems.delete(item.approvalId);
            removedAny = true;
        }
        if (removedAny) this.updateApprovalCount();
        if (this._approvalItems.size === 0) {
            if (this._approvalModalOpen) this.closeApprovalModal();
            return;
        }
        const modal = this.approvalModal();
        if (!this._approvalModalOpen) {
            this.openApprovalModal();
        } else {
            this.updateApprovalCount();
            if (removedHadFocus || (modal && !modal.contains(document.activeElement))) this.focusFirstApprovalControl();
        }
    },

    openApprovalModal() {
        const modal = this.approvalModal();
        if (!modal || this._approvalModalOpen || this._approvalItems.size === 0) return;
        this._approvalReturnFocus = (document.activeElement && document.activeElement !== document.body) ? document.activeElement : null;
        this._approvalModalOpen = true;
        modal.hidden = false;
        modal.style.display = 'flex';
        const stopBtn = document.getElementById('agent-approval-stop-btn');
        if (stopBtn) {
            stopBtn.disabled = false;
            stopBtn.textContent = '停止运行';
        }
        this.updateApprovalCount();
        if (this._onDocKeydown) document.addEventListener('keydown', this._onDocKeydown, true);
        if (this._onDocFocusIn) document.addEventListener('focusin', this._onDocFocusIn, true);
        this.focusFirstApprovalControl();
    },

    focusFirstApprovalControl() {
        const modal = this.approvalModal();
        if (!modal || !this._approvalModalOpen) return;
        const target = modal.querySelector('.agent-approval-item .agent-approval-deny') ||
            modal.querySelector('.agent-approval-item button:not([disabled])') ||
            modal.querySelector('.agent-approval-panel');
        if (target && typeof target.focus === 'function') target.focus();
    },

    getModalFocusable() {
        const modal = this.approvalModal();
        if (!modal) return [];
        return Array.from(modal.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
            .filter(el => {
                if (el.hidden || el.getClientRects().length === 0 || el.closest('[hidden]')) return false;
                // v2.2 UI review: a closed <details> (e.g. the deny-feedback
                // block) keeps its children in the DOM; only the summary is
                // focusable while collapsed.
                const closed = el.closest('details:not([open])');
                return !closed || el.tagName === 'SUMMARY';
            });
    },

    handleModalKeydown(event) {
        if (!this._approvalModalOpen) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            return;
        }
        if (event.key !== 'Tab') return;
        const modal = this.approvalModal();
        if (!modal) return;
        const focusables = this.getModalFocusable();
        if (!focusables.length) { event.preventDefault(); return; }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (!modal.contains(active)) {
            event.preventDefault();
            first.focus();
            return;
        }
        if (event.shiftKey && active === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && active === last) {
            event.preventDefault();
            first.focus();
        }
    },

    canFocus(element) {
        return !!(element && element !== document.body && element.isConnected && typeof element.focus === 'function' &&
            !element.disabled && element.getClientRects && element.getClientRects().length > 0);
    },

    focusAfterApprovalClose() {
        const previous = this._approvalReturnFocus;
        this._approvalReturnFocus = null;
        if (this.canFocus(previous)) { previous.focus(); return; }
        const input = document.getElementById('message-input');
        const stopBtn = document.getElementById('stop-btn');
        if (typeof isChatBusy === 'function' && !isChatBusy() && this.canFocus(input)) { input.focus(); return; }
        if (this.canFocus(stopBtn)) { stopBtn.focus(); return; }
        if (this.canFocus(input)) input.focus();
    },

    closeApprovalModal(options = {}) {
        const modal = this.approvalModal();
        const wasOpen = this._approvalModalOpen;
        this._approvalModalOpen = false;
        if (modal) {
            modal.hidden = true;
            modal.style.display = 'none';
        }
        if (this._onDocKeydown) document.removeEventListener('keydown', this._onDocKeydown, true);
        if (this._onDocFocusIn) document.removeEventListener('focusin', this._onDocFocusIn, true);
        if (wasOpen && options.focus !== false) this.focusAfterApprovalClose();
        else this._approvalReturnFocus = null;
    },

    removeApprovalItemNow(approvalId) {
        const item = this._approvalItems.get(approvalId);
        if (!item) return false;
        const hadFocus = !!item.element.contains(document.activeElement);
        item.element.remove();
        this._approvalItems.delete(approvalId);
        this.updateApprovalCount();
        if (this._approvalItems.size === 0) {
            this.closeApprovalModal();
        } else if (this._approvalModalOpen && (hadFocus || !document.getElementById('agent-approval-modal')?.contains(document.activeElement))) {
            this.focusFirstApprovalControl();
        }
        return true;
    },

    closeApprovalsForRequest(requestId, options = {}) {
        if (!requestId) return;
        let removedHadFocus = false;
        for (const item of Array.from(this._approvalItems.values())) {
            if (item.requestId !== requestId) continue;
            if (item.element.contains(document.activeElement)) removedHadFocus = true;
            item.element.remove();
            this._approvalItems.delete(item.approvalId);
        }
        for (const id of Array.from(this._dismissedApprovals.keys())) {
            if (this._dismissedApprovals.get(id) === requestId) this._dismissedApprovals.delete(id);
        }
        this.updateApprovalCount();
        if (this._approvalItems.size === 0) {
            if (this._approvalModalOpen) this.closeApprovalModal(options);
        } else if (this._approvalModalOpen && removedHadFocus) {
            this.focusFirstApprovalControl();
        }
    },

    closeAllApprovals(options = {}) {
        for (const item of this._approvalItems.values()) item.element.remove();
        this._approvalItems.clear();
        this._dismissedApprovals.clear();
        this.updateApprovalCount();
        if (this._approvalModalOpen) this.closeApprovalModal(options);
    },

    restoreApprovalItem(item) {
        if (!item) return;
        item.submitting = false;
        item.element.dataset.submitting = 'false';
        item.element.removeAttribute('aria-busy');
        if (item.denyBtn) {
            item.denyBtn.disabled = false;
            item.denyBtn.textContent = '拒绝';
        }
        if (item.allowBtn) {
            item.allowBtn.disabled = false;
            item.allowBtn.textContent = '允许一次';
        }
        if (item.rememberBtn) {
            item.rememberBtn.disabled = false;
            item.rememberBtn.textContent = '本次对话不再询问';
        }
    },

    isStaleApprovalResult(result) {
        if (!result || result.ok === true) return false;
        const code = result.code || '';
        const message = String(result.error || result.message || '');
        return code === 'stale' || /失效|不存在/.test(message);
    },

    async submitApproval(approvalId, decision, button, feedback, remember = false) {
        const item = this._approvalItems.get(approvalId);
        if (!item || item.submitting) return;
        if (decision !== 'allow_once' && decision !== 'deny') return;
        if (!this.hasApprovalApi()) {
            item.errorEl.hidden = false;
            item.errorEl.textContent = '当前版本不支持审批操作，请升级客户端后再试。';
            if (!this._approvalApiWarned && typeof showNotification === 'function') {
                this._approvalApiWarned = true;
                showNotification('当前版本不支持审批操作，请升级客户端后再试。', 'warning', 6000);
            }
            return;
        }
        item.submitting = true;
        item.element.dataset.submitting = 'true';
        item.element.setAttribute('aria-busy', 'true');
        item.errorEl.hidden = true;
        item.errorEl.textContent = '';
        if (item.allowBtn) item.allowBtn.disabled = true;
        if (item.rememberBtn) item.rememberBtn.disabled = true;
        if (item.denyBtn) item.denyBtn.disabled = true;
        const clicked = button || (decision === 'allow_once' ? item.allowBtn : item.denyBtn);
        const originalLabel = clicked ? clicked.textContent : '';
        if (clicked) clicked.textContent = '正在提交…';
        const feedbackValue = decision === 'deny'
            ? String(feedback != null ? feedback : (item.feedbackInput ? item.feedbackInput.value : '')).trim().slice(0, 500)
            : '';
        try {
            const approvalPayload = {
                requestId: item.requestId,
                approvalId: item.approvalId,
                decision
            };
            if (feedbackValue) approvalPayload.feedback = feedbackValue;
            if (remember && decision === 'allow_once') approvalPayload.remember = true;
            const result = await window.api.respondAgentApproval(approvalPayload);
            if (!this._approvalItems.has(approvalId)) return; // already removed by resolved event
            if (result === true || (result && result.ok === true)) {
                this._dismissedApprovals.set(approvalId, item.requestId);
                this.removeApprovalItemNow(approvalId);
                return;
            }
            if (this.isStaleApprovalResult(result)) {
                this._dismissedApprovals.set(approvalId, item.requestId);
                this.removeApprovalItemNow(approvalId);
                if (typeof showNotification === 'function') showNotification('该审批已失效，操作未执行。', 'warning', 4000);
                return;
            }
            const message = result && (result.error || result.message) ? String(result.error || result.message) : '';
            item.errorEl.hidden = false;
            item.errorEl.textContent = message
                ? '提交失败不代表已拒绝：操作尚未执行，可重试或停止运行（' + agentUiTrimPeriod(message) + '）。'
                : '提交失败不代表已拒绝：操作尚未执行，可重试或停止运行。';
            if (clicked) clicked.textContent = originalLabel || (decision === 'allow_once' ? '允许一次' : '拒绝');
            this.restoreApprovalItem(item);
        } catch (error) {
            if (!this._approvalItems.has(approvalId)) return;
            const message = error && error.message ? error.message : String(error || '');
            if (/失效|不存在/.test(message)) {
                this._dismissedApprovals.set(approvalId, item.requestId);
                this.removeApprovalItemNow(approvalId);
                if (typeof showNotification === 'function') showNotification('该审批已失效，操作未执行。', 'warning', 4000);
                return;
            }
            item.errorEl.hidden = false;
            item.errorEl.textContent = message
                ? '提交失败不代表已拒绝：操作尚未执行，可重试或停止运行（' + agentUiTrimPeriod(message) + '）。'
                : '提交失败不代表已拒绝：操作尚未执行，可重试或停止运行。';
            if (clicked) clicked.textContent = originalLabel || (decision === 'allow_once' ? '允许一次' : '拒绝');
            this.restoreApprovalItem(item);
        }
    },

    stopActiveRequest() {
        const stopBtn = document.getElementById('agent-approval-stop-btn');
        if (stopBtn) {
            if (stopBtn.disabled) return;
            stopBtn.disabled = true;
            stopBtn.textContent = '正在停止…';
        }
        if (typeof stopChatRequests === 'function') {
            try {
                stopChatRequests();
            } catch (error) {
                if (typeof showNotification === 'function') showNotification('停止失败：' + (error && error.message ? error.message : error), 'error');
            }
            // stopChatRequests is wrapped above; close explicitly as a fallback and never
            // leave the modal on screen after the user chose to stop the run.
            this.closeAllApprovals();
        } else {
            this.closeAllApprovals();
            if (typeof showNotification === 'function') showNotification('当前版本不支持停止任务，已关闭确认窗口。', 'warning');
        }
    },

    handleRequestFinished(data) {
        if (!data || typeof data !== 'object') return;
        if (typeof data.requestId === 'string' && data.requestId) {
            this.closeApprovalsForRequest(data.requestId);
            if (this._approvalSeq instanceof Map) this._approvalSeq.delete(data.requestId);
        }
    }
};

if (typeof document !== 'undefined') {
    const bootAgentUi = () => AgentUi.init();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootAgentUi);
    } else {
        setTimeout(bootAgentUi, 0);
    }
}
