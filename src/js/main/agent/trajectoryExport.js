// Build a self-contained run-trajectory export payload for ONE chat, including
// full RunStore JSONL records (previewChars:null = no tool-result truncation) for
// root runs and child subagent runs belonging to this chat. Pure / no Electron.
'use strict';

function messageTextOf(m) {
    if (!m || m.content == null) return '';
    const c = m.content;
    if (typeof c === 'string') return c;
    if (typeof c === 'object' && !Array.isArray(c) && typeof c.content === 'string') return c.content;
    return '';
}

function buildChatTrajectoryExport({ chat, runStore, maxRuns = 500 } = {}) {
    if (!chat || typeof chat !== 'object' || typeof chat.id !== 'string' || !chat.id) {
        return { ok: false, code: 'invalid_chat', error: '缺少有效的对话记录' };
    }
    if (!runStore || typeof runStore.listRuns !== 'function' || typeof runStore.getRun !== 'function') {
        return { ok: false, code: 'store_unavailable', error: '运行记录存储不可用' };
    }

    const listed = runStore.listRuns({ chatId: chat.id, includeSubagents: true }) || [];
    // listRuns returns newest first; take up to maxRuns newest then order chronologically.
    const capped = listed.slice(0, maxRuns).slice().reverse();
    const runs = [];
    for (const entry of capped) {
        const runId = entry && entry.runId;
        if (!runId) continue;
        let detail;
        try { detail = runStore.getRun(runId, { previewChars: null }); } catch (_) { detail = null; }
        if (!detail || detail.ok === false) continue;
        runs.push({
            runId,
            parentRunId: entry.parentRunId || detail.header?.parentRunId || null,
            rootRunId: entry.rootRunId || detail.header?.rootRunId || runId,
            depth: Number(entry.depth) || 0,
            status: detail.status || entry.status || 'unknown',
            startedAt: entry.startedAt || 0,
            updatedAt: entry.updatedAt || 0,
            header: detail.header,
            summary: detail.summary,
            records: detail.records || []
        });
    }

    const rawMessages = Array.isArray(chat.messages) ? chat.messages : [];
    const messages = rawMessages.map((m, index) => ({
        index,
        role: m && m.role,
        time: m && m.time != null ? m.time : null,
        model: m && m.model ? m.model : null,
        status: m && m.status ? m.status : null,
        text: messageTextOf(m),
        reasoning: m && m.content && typeof m.content === 'object' && typeof m.content.reasoning_content === 'string'
            ? m.content.reasoning_content : undefined,
        agentRunId: m && m.agent && m.agent.runId ? m.agent.runId : null
    }));

    let toolCallCount = 0;
    let stepCount = 0;
    let subagentRunCount = 0;
    for (const r of runs) {
        if (r.depth > 0 || r.parentRunId) subagentRunCount++;
        const steps = new Set();
        for (const rec of r.records) {
            if (rec && rec.type === 'tool-call') toolCallCount++;
            if (rec && Number.isInteger(rec.step) && rec.step > 0) steps.add(rec.step);
        }
        stepCount += steps.size || Number(r.header?.stepCount) || 0;
    }

    return {
        ok: true,
        trajectory: {
            type: 'lightpilot.chat.run-trajectory',
            version: 1,
            exportedAt: new Date().toISOString(),
            note: '本地对话运行轨迹记录（包含对话文本、Agent 步骤、工具调用与结果等原始记录），含本机文件路径或工具输出时请妥善保管。',
            chat: {
                id: chat.id,
                sessionId: chat.id,
                title: String(chat.title || ''),
                model: chat.model || '',
                providerId: chat.providerId || '',
                workspaceId: chat.workspaceId || '',
                createdAt: chat.createdAt || null,
                messageCount: rawMessages.length
            },
            summary: {
                runCount: runs.length,
                rootRunCount: runs.length - subagentRunCount,
                subagentRunCount,
                stepCount,
                toolCallCount,
                runsLimitedToMax: listed.length > maxRuns,
                maxRuns
            },
            messages,
            runs
        }
    };
}

module.exports = { buildChatTrajectoryExport };
