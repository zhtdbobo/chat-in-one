// DSH-like session statistics: pure aggregation helpers (UMD, unit-testable)
// plus the composer-bottom stats bar + popover and subagent quick toggle.
(function (root) {
    'use strict';

    function num(value) {
        const n = Number(value);
        return Number.isFinite(n) && n >= 0 ? n : 0;
    }

    function cacheTokensFromUsage(usage) {
        if (!usage || typeof usage !== 'object') return null;
        const details = usage.prompt_tokens_details && typeof usage.prompt_tokens_details === 'object'
            ? usage.prompt_tokens_details : null;
        const raw = usage.prompt_cache_hit_tokens != null
            ? usage.prompt_cache_hit_tokens
            : (usage.cached_tokens != null ? usage.cached_tokens : (details ? details.cached_tokens : null));
        if (raw == null) return null;
        const hit = Number(raw);
        if (!Number.isFinite(hit) || hit < 0) return null;
        const prompt = num(usage.prompt_tokens ?? usage.input_tokens);
        return { hit, prompt };
    }

    // Compute per-run stats from normalized steps + usage summary.
    function computeRunStats(options = {}) {
        const steps = Array.isArray(options.steps) ? options.steps : [];
        const usageTotal = options.usageTotal && typeof options.usageTotal === 'object' ? options.usageTotal : null;
        let modelDurationMs = 0;
        let toolDurationMs = 0;
        let ttftSum = 0;
        let ttftCount = 0;
        let completionTokens = 0;
        let totalTokens = 0;
        let promptTokens = 0;
        let stepPromptSum = 0;
        let cacheHitTokens = 0;
        let cachePromptTokens = 0;
        let stepCompletionSum = 0;
        let stepTotalSum = 0;

        for (const step of steps) {
            if (!step || typeof step !== 'object') continue;
            modelDurationMs += num(step.modelDurationMs);
            const usage = step.usage && typeof step.usage === 'object' ? step.usage : null;
            if (usage) {
                stepPromptSum += num(usage.prompt_tokens ?? usage.input_tokens);
                stepCompletionSum += num(usage.completion_tokens ?? usage.output_tokens);
                const st = num(usage.total_tokens);
                stepTotalSum += st || (num(usage.prompt_tokens) + num(usage.completion_tokens));
            }
            const cache = cacheTokensFromUsage(usage);
            if (cache) {
                cacheHitTokens += cache.hit;
                cachePromptTokens += cache.prompt;
            }
            const calls = Array.isArray(step.toolCalls) ? step.toolCalls : [];
            for (const call of calls) {
                if (call) toolDurationMs += num(call.durationMs);
            }
            if (step.firstTokenLatency != null && Number.isFinite(Number(step.firstTokenLatency))) {
                ttftSum += Math.max(0, Number(step.firstTokenLatency));
                ttftCount += 1;
            }
        }

        const totalRunMs = num(options.totalDurationMs);
        if (modelDurationMs <= 0 && totalRunMs > 0) {
            modelDurationMs = Math.max(0, totalRunMs - toolDurationMs);
        }

        if (usageTotal) {
            completionTokens = num(usageTotal.completion_tokens ?? usageTotal.output_tokens);
            promptTokens = num(usageTotal.prompt_tokens ?? usageTotal.input_tokens) || stepPromptSum || Math.max(0, num(usageTotal.total_tokens) - completionTokens);
            totalTokens = num(usageTotal.total_tokens) || (promptTokens + completionTokens);
        } else {
            completionTokens = stepCompletionSum;
            totalTokens = stepTotalSum;
            promptTokens = stepPromptSum || Math.max(0, stepTotalSum - stepCompletionSum);
        }

        if (ttftCount === 0 && options.firstTokenLatency != null && Number.isFinite(Number(options.firstTokenLatency))) {
            ttftSum = Math.max(0, Number(options.firstTokenLatency));
            ttftCount = 1;
        }

        let contextPercent = null;
        if (options.contextPercent != null && Number.isFinite(Number(options.contextPercent))) {
            contextPercent = Math.max(0, Math.min(100, Math.round(Number(options.contextPercent))));
        }

        return {
            modelDurationMs: Math.round(modelDurationMs),
            toolDurationMs: Math.round(toolDurationMs),
            ttftSumMs: Math.round(ttftSum),
            ttftCount,
            completionTokens: Math.round(completionTokens),
            promptTokens: Math.round(promptTokens),
            totalTokens: Math.round(totalTokens),
            cacheHitTokens: Math.round(cacheHitTokens),
            cachePromptTokens: Math.round(cachePromptTokens),
            contextPercent
        };
    }

    function statsFromMessage(message) {
        const agent = message && message.agent && typeof message.agent === 'object' ? message.agent : null;
        if (agent && agent.stats && typeof agent.stats === 'object') {
            return { ...computeRunStats({}), ...agent.stats };
        }
        return computeRunStats({
            steps: agent && Array.isArray(agent.steps) ? agent.steps : [],
            usageTotal: (agent && agent.usageTotal) || message?.usage || null,
            totalDurationMs: message?.totalDurationMs,
            firstTokenLatency: message?.firstTokenLatency,
            contextPercent: null
        });
    }

    function aggregateSessionStats(messages) {
        const list = Array.isArray(messages) ? messages : [];
        let rounds = 0;
        let steps = 0;
        let toolCalls = 0;
        let modelDurationMs = 0;
        let toolDurationMs = 0;
        let ttftSumMs = 0;
        let ttftCount = 0;
        let completionTokens = 0;
        let promptTokens = 0;
        let totalTokens = 0;
        let cacheHitTokens = 0;
        let cachePromptTokens = 0;
        let contextPercent = null;
        let subagentCount = 0;
        const seenSubagents = new Set();

        for (const msg of list) {
            if (!msg || msg.role !== 'assistant') continue;
            const agent = msg.agent && typeof msg.agent === 'object' ? msg.agent : null;
            // Skip purely synthetic error placeholders that never ran a step.
            if (!agent && msg.error) continue;
            rounds += 1;
            steps += num(agent && agent.stepCount) || (agent && Array.isArray(agent.steps) ? agent.steps.length : 0);
            toolCalls += num(agent && agent.toolCallCount);
            const st = statsFromMessage(msg);
            modelDurationMs += num(st.modelDurationMs);
            toolDurationMs += num(st.toolDurationMs);
            ttftSumMs += num(st.ttftSumMs);
            ttftCount += num(st.ttftCount);
            completionTokens += num(st.completionTokens);
            promptTokens += st.promptTokens != null ? num(st.promptTokens) : Math.max(0, num(st.totalTokens) - num(st.completionTokens));
            totalTokens += num(st.totalTokens);
            cacheHitTokens += num(st.cacheHitTokens);
            cachePromptTokens += num(st.cachePromptTokens);
            if (st.contextPercent != null) contextPercent = st.contextPercent;
            if (agent && Array.isArray(agent.subagents)) {
                for (const sa of agent.subagents) {
                    const key = sa && (sa.subagentId || sa.runId);
                    if (key) {
                        if (seenSubagents.has(key)) continue;
                        seenSubagents.add(key);
                    }
                    subagentCount += 1;
                }
            }
        }

        const modelSec = modelDurationMs / 1000;
        const tps = modelSec >= 0.5 && completionTokens > 0 ? Math.round(completionTokens / modelSec) : null;
        const ttftAvgMs = ttftCount > 0 ? Math.round(ttftSumMs / ttftCount) : null;
        const cacheHitRate = cachePromptTokens > 0 ? Math.round((cacheHitTokens / cachePromptTokens) * 100) : null;

        return {
            rounds, steps, toolCalls,
            modelDurationMs: Math.round(modelDurationMs),
            toolDurationMs: Math.round(toolDurationMs),
            ttftAvgMs, tps,
            completionTokens: Math.round(completionTokens),
            promptTokens: Math.round(promptTokens),
            totalTokens: Math.round(totalTokens),
            cacheHitTokens: Math.round(cacheHitTokens),
            cachePromptTokens: Math.round(cachePromptTokens),
            cacheHitRate,
            contextPercent,
            subagentCount
        };
    }

    function formatDurationZh(ms) {
        const n = Math.max(0, Number(ms) || 0);
        if (n < 1000) return n > 0 ? (Math.round(n / 100) / 10) + '秒' : '0秒';
        const totalSec = n / 1000;
        if (totalSec < 60) return (Math.round(totalSec * 10) / 10) + '秒';
        const totalWhole = Math.round(totalSec);
        const min = Math.floor(totalWhole / 60);
        const sec = totalWhole % 60;
        return min + '分' + sec + '秒';
    }

    function formatTokenCompact(count) {
        const n = Math.max(0, Number(count) || 0);
        if (n >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
        if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
        if (n >= 1e4) return (n / 1e3).toFixed(0) + 'K';
        if (n >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
        return String(Math.round(n));
    }

    function formatTps(tps) {
        return tps != null && Number.isFinite(tps) ? tps + ' tok/s' : '-- tok/s';
    }

    // ---------------- Browser bindings ----------------
    function currentChatSafe() {
        try {
            if (typeof state === 'undefined' || !Array.isArray(state.chats)) return null;
            return state.chats.find(c => c && c.id === state.currentChatId) || null;
        } catch (_) { return null; }
    }

    function syncSubagentQuickToggle() {
        if (typeof document === 'undefined') return;
        const btn = document.getElementById('subagent-quick-toggle');
        const label = document.getElementById('subagent-quick-label');
        if (!btn || !label) return;
        const sub = (typeof state !== 'undefined' && state.settings && state.settings.agent && state.settings.agent.subagents) || {};
        const enabled = sub.enabled === true;
        const chat = currentChatSafe();
        const isExternal = !!(chat && chat.backend && chat.backend !== 'builtin');
        btn.dataset.enabled = enabled ? 'true' : 'false';
        btn.classList.toggle('active', enabled);
        btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        btn.disabled = isExternal;
        label.textContent = enabled ? '子智能体 开' : '子智能体 关';
        btn.title = isExternal
            ? '外部引擎模式下由外部引擎自行管理子任务'
            : (enabled
                ? '子智能体已开启：同时最多 ' + (sub.maxConcurrent || 2) + ' 个、单次任务累计最多 ' + (sub.maxSubagentsPerRun || 4) + ' 个（点击关闭；数量在 设置 → 子智能体 修改）'
                : '开启内置子智能体，让模型可以把子任务委派给子 Agent（点击开启；数量在 设置 → 子智能体 修改）');
        const check = document.getElementById('model-dd-subagent-check');
        if (check) { check.checked = enabled; check.disabled = isExternal; }
        const st = document.getElementById('model-dd-subagent-state');
        if (st) st.textContent = enabled ? '开' : '关';
        const meta = document.getElementById('model-dd-subagent-meta');
        if (meta) meta.textContent = isExternal ? '外部引擎不支持子智能体'
            : (enabled
                ? '并发 ≤' + (sub.maxConcurrent || 2) + ' · 单次 ≤' + (sub.maxSubagentsPerRun || 4) + ' · 创建需确认'
                : '开启后模型可申请委派（需确认）');
        const barBtn = document.getElementById('subagent-bar-toggle');
        if (barBtn) {
            barBtn.disabled = isExternal;
            barBtn.classList.toggle('active', enabled);
            barBtn.dataset.enabled = enabled ? 'true' : 'false';
            barBtn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
            barBtn.title = isExternal ? '外部引擎模式下由外部引擎自行管理子任务' : btn.title;
        }
    }

    let lastLiveContextPercent = null;
    function updateSessionStatsBar(liveContextPercent) {
        if (typeof document === 'undefined') return null;
        const bar = document.getElementById('session-stats-bar');
        if (!bar) return null;
        const chat = currentChatSafe();
        const isLegacy = !!(chat && chat.legacyComparison);
        const wrapper = document.getElementById('session-stats-wrapper');
        if (wrapper) wrapper.style.display = isLegacy ? 'none' : '';
        if (isLegacy) { syncSubagentQuickToggle(); return null; }
        const agg = aggregateSessionStats(chat && chat.messages);
        const roundsSteps = agg.rounds + ' 轮 ' + agg.steps + ' 步';
        const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
        setText('ss-rounds-steps', roundsSteps);
        setText('ss-tps', formatTps(agg.tps));
        setText('ss-tokens', formatTokenCompact(agg.totalTokens) + ' tok');

        const cacheEl = document.getElementById('ss-cache');
        if (cacheEl) {
            cacheEl.hidden = agg.cacheHitRate == null;
            cacheEl.textContent = agg.cacheHitRate != null ? '缓存命中 ' + agg.cacheHitRate + '%' : '';
        }
        let contextPct = null;
        if (liveContextPercent != null && Number.isFinite(Number(liveContextPercent))) {
            contextPct = Math.max(0, Math.min(100, Math.round(Number(liveContextPercent))));
            lastLiveContextPercent = contextPct;
        } else if (lastLiveContextPercent != null) {
            contextPct = lastLiveContextPercent;
        } else if (agg.contextPercent != null) {
            contextPct = agg.contextPercent;
        } else if (typeof getCurrentContextUsageEstimate === 'function') {
            try {
                const est = getCurrentContextUsageEstimate({ includeDraftInput: false });
                if (est && Number(est.contextLimit) > 0) {
                    const used = Number(est.estimatedTotal || est.msgTokens) || 0;
                    contextPct = Math.max(0, Math.min(100, Math.round(used / Number(est.contextLimit) * 100)));
                }
            } catch (_) {}
        }
        const ctxEl = document.getElementById('ss-context');
        if (ctxEl) {
            ctxEl.hidden = false;
            const ctxText = document.getElementById('ss-context-text');
            if (ctxText) ctxText.textContent = contextPct != null ? contextPct + '%' : '--';
            else ctxEl.textContent = '上下文 ' + (contextPct != null ? contextPct + '%' : '--');
            ctxEl.title = contextPct != null ? ('当前上下文已使用约 ' + contextPct + '%（接近上限自动压缩）') : '上下文占用';
        }

        setText('ss-pop-rounds', roundsSteps);
        setText('ss-pop-model-time', formatDurationZh(agg.modelDurationMs));
        setText('ss-pop-tool-time', formatDurationZh(agg.toolDurationMs));
        setText('ss-pop-ttft', agg.ttftAvgMs != null ? (agg.ttftAvgMs / 1000).toFixed(1) + '秒' : '--');
        setText('ss-pop-tps', formatTps(agg.tps));
        const exactTok = n => Math.round(Math.max(0, Number(n) || 0)).toLocaleString('en-US') + ' tok';
        setText('ss-pop-tokens', exactTok(agg.totalTokens));
        setText('ss-pop-cache', agg.cacheHitRate != null ? agg.cacheHitRate + '%' : '--');
        setText('ss-pop-uncached', exactTok(Math.max(0, agg.promptTokens - agg.cacheHitTokens)));
        setText('ss-pop-cache-read', (agg.cacheHitRate == null && agg.cacheHitTokens === 0) ? '--' : exactTok(agg.cacheHitTokens));
        setText('ss-pop-output', exactTok(agg.completionTokens));

        // Context breakdown (system prompt / tool definitions / messages), like reference meter popover.
        let ctxEst = null;
        try {
            if (typeof getCurrentContextUsageEstimate === 'function') ctxEst = getCurrentContextUsageEstimate({ includeDraftInput: false });
        } catch (_) { ctxEst = null; }
        const sysTok = ctxEst ? Math.round(Number(ctxEst.promptTokens) || 0) : 0;
        let toolTok = 0;
        try {
            const reqs = (typeof state !== 'undefined' && state.activeRequests) || {};
            for (const r of Object.values(reqs)) {
                if (r && chat && r.chatId === chat.id && r.agentState && r.agentState.contextBudget && Number(r.agentState.contextBudget.toolSchemaTokens) > 0) {
                    toolTok = Math.round(Number(r.agentState.contextBudget.toolSchemaTokens));
                }
            }
            if (!toolTok && chat && Array.isArray(chat.messages)) {
                for (let i = chat.messages.length - 1; i >= 0; i--) {
                    const cb = chat.messages[i] && chat.messages[i].agent && chat.messages[i].agent.contextBudget;
                    if (cb && Number(cb.toolSchemaTokens) > 0) { toolTok = Math.round(Number(cb.toolSchemaTokens)); break; }
                }
            }
        } catch (_) {}
        const msgTok = ctxEst
            ? Math.round(Math.max(0, Number(ctxEst.msgTokens != null ? ctxEst.msgTokens : (Number(ctxEst.estimatedInput) - sysTok)) || 0))
            : 0;
        const ctxLimit = ctxEst && Number(ctxEst.contextLimit) > 0 ? Math.round(Number(ctxEst.contextLimit)) : 0;
        const usedTok = sysTok + toolTok + msgTok;
        setText('ss-pop-context', contextPct != null ? '上下文已用 ' + contextPct + '%' : '上下文占用');
        setText('ss-ctx-frac', ctxLimit > 0
            ? ('~' + formatTokenCompact(usedTok) + ' / ' + formatTokenCompact(ctxLimit))
            : (contextPct != null ? (contextPct + '%') : '--'));
        const scale = ctxLimit > 0 && usedTok > 0 ? Math.min(1, ctxLimit / Math.max(1, usedTok)) / ctxLimit * 100 : 0;
        const rawW = [sysTok, toolTok, msgTok].map(v => (v > 0 && scale > 0 ? Math.max(1.5, v * scale) : 0));
        const wSum = rawW.reduce((a, b) => a + b, 0);
        const widths = rawW.map(w => (wSum > 100 ? (w / wSum * 100) : w).toFixed(2) + '%');
        const segIds = ['ss-ctx-seg-sys', 'ss-ctx-seg-tool', 'ss-ctx-seg-msg'];
        segIds.forEach((id, i) => { const el = document.getElementById(id); if (el) el.style.width = widths[i]; });
        setText('ss-ctx-sys', sysTok > 0 ? '~' + formatTokenCompact(sysTok) : '--');
        setText('ss-ctx-tool', toolTok > 0 ? '~' + formatTokenCompact(toolTok) : '--');
        setText('ss-ctx-msg', msgTok > 0 ? '~' + formatTokenCompact(msgTok) : '--');
        const saRow = document.getElementById('ss-pop-subagents-row');
        if (saRow) {
            saRow.hidden = agg.subagentCount === 0;
            setText('ss-pop-subagents', agg.subagentCount + ' 个');
        }
        syncSubagentQuickToggle();
        return agg;
    }

    const STATS_PANEL_IDS = {
        speed: 'session-stats-popover',
        token: 'session-stats-popover-token',
        context: 'session-stats-popover-context'
    };
    let activeStatsPanel = null;

    function setStatsPopoverOpen(open, panel) {
        const bar = document.getElementById('session-stats-bar');
        const panelKey = STATS_PANEL_IDS[panel] ? panel : 'speed';
        Object.keys(STATS_PANEL_IDS).forEach(key => {
            const node = document.getElementById(STATS_PANEL_IDS[key]);
            if (node) node.hidden = !(open && key === panelKey);
        });
        activeStatsPanel = open ? panelKey : null;
        if (open) updateSessionStatsBar();
        if (bar) bar.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (typeof document !== 'undefined') {
            const zones = document.querySelectorAll('.ss-zone[data-ss-panel]');
            zones.forEach(z => {
                const isActive = !!(open && z.dataset.ssPanel === panelKey);
                z.classList.toggle('active', isActive);
                z.setAttribute('aria-expanded', isActive ? 'true' : 'false');
            });
        }
    }

    async function toggleSubagentQuickEnabled() {
        if (typeof state === 'undefined' || !window.api || typeof window.api.saveSettings !== 'function') return;
        const chat = currentChatSafe();
        if (chat && chat.backend && chat.backend !== 'builtin') return;
        const currentAgent = state.settings.agent && typeof state.settings.agent === 'object' ? state.settings.agent : {};
        const currentSub = currentAgent.subagents && typeof currentAgent.subagents === 'object' ? currentAgent.subagents : {};
        const nextSub = {
            enabled: currentSub.enabled !== true,
            maxConcurrent: Number(currentSub.maxConcurrent) || 2,
            maxDepth: Number(currentSub.maxDepth) || 1,
            subagentMaxSteps: Number(currentSub.subagentMaxSteps) || 12,
            subagentToolCallBudget: Number(currentSub.subagentToolCallBudget) || 60,
            maxSubagentsPerRun: Number(currentSub.maxSubagentsPerRun) || 4
        };
        const btn = document.getElementById('subagent-quick-toggle');
        if (btn) btn.disabled = true;
        try {
            const payload = { ...state.settings, agent: { ...currentAgent, subagents: nextSub } };
            const result = await window.api.saveSettings(payload);
            if (result && result.ok === false) {
                if (typeof showNotification === 'function') showNotification(result.error || '保存子智能体设置失败', 'error');
                return;
            }
            state.settings.agent = { ...currentAgent, subagents: nextSub };
            if (typeof syncSubagentSettingsUi === 'function') {
                try { syncSubagentSettingsUi(nextSub); } catch (_) {}
            }
            syncSubagentQuickToggle();
            if (typeof showNotification === 'function') {
                showNotification(nextSub.enabled
                    ? '子智能体已开启：同时最多 ' + nextSub.maxConcurrent + ' 个、单次任务累计最多 ' + nextSub.maxSubagentsPerRun + ' 个（可在 设置 → 子智能体 调整数量）'
                    : '子智能体已关闭', 'success', 3000);
            }
        } catch (err) {
            if (typeof showNotification === 'function') showNotification('保存子智能体设置失败：' + (err?.message || err), 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    function initSessionStatsBar() {
        const bar = document.getElementById('session-stats-bar');
        if (bar && !bar.dataset.bound) {
            bar.dataset.bound = '1';
            bar.querySelectorAll('.ss-zone[data-ss-panel]').forEach(zone => {
                zone.addEventListener('click', e => {
                    e.preventDefault();
                    e.stopPropagation();
                    const p = zone.dataset.ssPanel || 'speed';
                    setStatsPopoverOpen(!(activeStatsPanel === p), p);
                });
            });
            document.addEventListener('click', e => {
                const wrap = document.getElementById('session-stats-wrapper');
                if (wrap && !wrap.contains(e.target)) setStatsPopoverOpen(false);
            });
            document.addEventListener('keydown', e => {
                if (e.key === 'Escape') setStatsPopoverOpen(false);
            });
        }
        const saBtn = document.getElementById('subagent-quick-toggle');
        if (saBtn && !saBtn.dataset.bound) {
            saBtn.dataset.bound = '1';
            saBtn.addEventListener('click', e => {
                e.stopPropagation();
                void toggleSubagentQuickEnabled();
            });
        }

        updateSessionStatsBar();
    }

    const api = {
        computeRunStats,
        aggregateSessionStats,
        formatDurationZh,
        formatTokenCompact,
        formatTps,
        updateSessionStatsBar,
        syncSubagentQuickToggle,
        toggleSubagentQuickEnabled,
        initSessionStatsBar,
        setStatsPopoverOpen
    };
    root.SessionStats = api;
    root.updateSessionStatsBar = updateSessionStatsBar;
    root.syncSubagentQuickToggle = syncSubagentQuickToggle;
    root.toggleSubagentQuickEnabled = toggleSubagentQuickEnabled;

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initSessionStatsBar);
        else setTimeout(initSessionStatsBar, 0);
        if (typeof module !== 'undefined' && module.exports) module.exports = api;
    } else if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
