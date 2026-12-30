// DSH-style automatic context compaction: policy, balanced pairing safety, and loop integration.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    resolveAutoCompactionPolicy,
    isBalancedToolPairs,
    planCompactionSpan,
    applyCompactionToHistory,
    formatSpanForSummary,
    buildSummaryPromptMessages,
    isContextOverflowError,
    CONTEXT_CHECKPOINT_MARKER
} = require('../../src/js/main/agent/autoCompaction');

jest.mock('electron', () => ({
    app: { getPath: jest.fn(() => require('node:os').tmpdir()) },
    safeStorage: { isEncryptionAvailable: jest.fn(() => false) }
}));

jest.mock('../../src/js/main/modelTransport', () => {
    const actual = jest.requireActual('../../src/js/main/modelTransport');
    return { ...actual, fetchRoundWithFallback: jest.fn(), consumeResponse: jest.fn() };
});

jest.mock('../../src/js/main/store', () => ({
    resolveStoredProvider: jest.fn(),
    getAgentSettings: jest.fn(),
    getStore: jest.fn(),
    DEFAULT_AGENT_SETTINGS: {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false,
        llmRetryMax: 0
    }
}));

const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');

describe('DSH auto-compaction policy and pairing safety', () => {
    test('policy uses DSH floor(min(W*0.9, W-32768)) when W-32768 > 0 and disables threshold for tiny windows', () => {
        expect(resolveAutoCompactionPolicy(128000).triggerTokens).toBe(Math.floor(Math.min(128000 * 0.9, 128000 - 32768)));
        expect(resolveAutoCompactionPolicy(200000).triggerTokens).toBe(200000 - 32768);
        expect(resolveAutoCompactionPolicy(64000).triggerTokens).toBe(64000 - 32768);
        expect(resolveAutoCompactionPolicy(32768).triggerTokens).toBeNull();
        expect(resolveAutoCompactionPolicy(1024).triggerTokens).toBeNull();
        expect(resolveAutoCompactionPolicy(20000).triggerTokens).toBeNull();
        expect(resolveAutoCompactionPolicy(undefined).triggerTokens).toBeNull();
    });

    test('isBalancedToolPairs detects orphan/missing/duplicate tool results', () => {
        const good = [
            { role: 'user', content: 'go' },
            { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 't1', content: 'ok' },
            { role: 'assistant', content: 'done' }
        ];
        expect(isBalancedToolPairs(good)).toBe(true);
        expect(isBalancedToolPairs(good.slice(2))).toBe(false); // starts with tool
        expect(isBalancedToolPairs([good[0], good[1], good[3]])).toBe(false); // missing tool result
        expect(isBalancedToolPairs([good[0], good[1], { role: 'tool', tool_call_id: 't1', content: 'a' }, { role: 'tool', tool_call_id: 't1', content: 'b' }])).toBe(false);
    });

    test('plan + apply compacts middle span into checkpoint, keeps goal & balanced tail, and rejects non-shrinking summary', () => {
        // Custom deterministic estimator for crisp boundaries (1 token per char / 4)
        const est = msgs => msgs.reduce((s, m) => s + JSON.stringify(m).length, 0);
        const history = [{ role: 'user', content: 'ORIGINAL-GOAL-保留' }];
        for (let i = 0; i < 12; i++) {
            const id = 'call_' + i;
            history.push({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'f' + i }) } }] });
            history.push({ role: 'tool', tool_call_id: id, content: '文件内容-' + i + '-' + 'x'.repeat(600) });
        }
        const policy = resolveAutoCompactionPolicy(128000, { tailRatio: 0.02, tailCapTokens: 600 });
        const originalSnapshot = JSON.parse(JSON.stringify(history));
        const plan = planCompactionSpan(history, policy, { estimate: est });
        expect(plan.ok).toBe(true);
        expect(plan.headEnd).toBe(1); // goal kept verbatim
        expect(history.slice(plan.tailStart)[0].role).not.toBe('tool');

        // Non-shrinking summary rejected and history untouched
        const huge = applyCompactionToHistory(history, plan, 'y'.repeat(100000), { estimate: est });
        expect(huge.ok).toBe(false);
        expect(JSON.stringify(history)).toBe(JSON.stringify(originalSnapshot));

        const applied = applyCompactionToHistory(history, plan, '已完成前段读取任务，关键事实：文件正常可读。', { estimate: est });
        expect(applied.ok).toBe(true);
        expect(applied.afterTokens).toBeLessThan(applied.beforeTokens);
        expect(history[0].content).toBe('ORIGINAL-GOAL-保留');
        expect(String(history[1].content)).toContain(CONTEXT_CHECKPOINT_MARKER);
        expect(String(history[1].content)).toContain('已完成前段读取任务');
        expect(isBalancedToolPairs(history)).toBe(true);
    });

    test('summary prompt strips base64 images and truncates huge tool output within maxChars', () => {
        const span = [
            { role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(500000) } }] },
            { role: 'tool', tool_call_id: 't1', content: 'B'.repeat(50000) }
        ];
        const s = formatSpanForSummary(span, 20000);
        expect(s.length).toBeLessThanOrEqual(20000);
        expect(s).not.toContain('AAAA');
        expect(buildSummaryPromptMessages(span)).toHaveLength(2);
    });

    test('isContextOverflowError detects provider context overflow codes/messages only', () => {
        expect(isContextOverflowError({ code: 'CONTEXT_WINDOW_EXCEEDED' })).toBe(true);
        expect(isContextOverflowError({ message: 'maximum context length is 8192 tokens' })).toBe(true);
        expect(isContextOverflowError({ message: 'context_length_exceeded' })).toBe(true);
        expect(isContextOverflowError({ message: '网络连接超时' })).toBe(false);
        expect(isContextOverflowError({ code: 'RATE_LIMIT', message: 'rate limit exceeded' })).toBe(false);
    });
});

describe('loop integration: DSH automatic compaction during a run', () => {
    let baseDir, workspaceDir, runsDir, configuredWindow, providers, mode, summaryCallCount, mainCallCount, failedMainCount, capturedMainBodies, summaryBodies;

    beforeEach(() => {
        permissionState.clearAllPermissionStates();
        baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cio-autocompact-'));
        workspaceDir = path.join(baseDir, 'ws');
        runsDir = path.join(baseDir, 'runs');
        fs.mkdirSync(workspaceDir, { recursive: true });
        process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
        resetDefaultRunStore();
        global.activeStreamControllers = [];
        jest.clearAllMocks();
        configuredWindow = 40000; // trigger = min(36000, 7232) = 7232 tokens
        mode = 'pressure';
        summaryCallCount = 0;
        mainCallCount = 0;
        failedMainCount = 0;
        summaryBodies = new WeakSet();
        capturedMainBodies = [];
        providers = [{ id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1', allModels: JSON.stringify([{ id: 'm1', contextWindow: configuredWindow }]), apiKey: 'k' }];
        getStore.mockReturnValue({
            get: key => key === 'agentWorkspaces' ? [{ id: 'ws-1', name: 'WS', path: workspaceDir }] : (key === 'settings' ? { providers, agent: {} } : undefined)
        });
        getAgentSettings.mockImplementation(() => ({
            maxSteps: 0, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
            toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0
        }));
        resolveStoredProvider.mockReturnValue(providers[0]);
        fetchRoundWithFallback.mockImplementation(async (endpoint, apiKey, body) => {
            capturedMainBodies.push(body);
            const isSum = !!(body && (!body.tools || body.tools.length === 0) && body.messages && body.messages[0] && /上下文压缩器/.test(String(body.messages[0].content || '')));
            if (isSum) summaryBodies.add(body);
            if (!isSum && mode === 'overflow' && failedMainCount === 0) {
                failedMainCount++;
                const err = new Error('API Error: 400 - context_length_exceeded maximum context length exceeded');
                err.status = 400;
                throw err;
            }
            return { __body: body };
        });
        consumeResponse.mockImplementation(async (response) => {
            const isSummary = summaryBodies.has(response && response.__body);
            if (isSummary) {
                summaryCallCount++;
                return {
                    content: '早期执行已完成文件检查与关键步骤验证，确认项目文件结构正常，当前继续完成剩余核对任务并给出最终结论。',
                    reasoning: '', toolCalls: [], usage: { prompt_tokens: 800, completion_tokens: 120, total_tokens: 920 },
                    model: 'm1', firstTokenLatency: 2, finishReason: 'stop'
                };
            }
            if (mode === 'pressure') {
                // After compaction, finish on first post-compaction main call
                mainCallCount++;
                if (mainCallCount === 1) {
                    return { content: '', reasoning: '', toolCalls: [{ id: 'r1', name: 'read_file', args: JSON.stringify({ path: 'big.txt' }) }], usage: null, model: 'm1', firstTokenLatency: 1, finishReason: 'tool_calls' };
                }
                return { content: 'COMPACTED-RUN-DONE', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1000, completion_tokens: 30, total_tokens: 1030 }, model: 'm1', firstTokenLatency: 1, finishReason: 'stop' };
            }
            mainCallCount++;
            return { content: 'OVERFLOW-RECOVERED-DONE', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1000, completion_tokens: 30, total_tokens: 1030 }, model: 'm1', firstTokenLatency: 1, finishReason: 'stop' };
        });
        // large.txt ~ 50000 chars so initial history (with prior turns) or step 1 result triggers pressure
        fs.writeFileSync(path.join(workspaceDir, 'big.txt'), '数据内容abcdefghij'.repeat(3000), 'utf8');
    });

    afterEach(() => {
        getApprovalBroker().closeAll();
        permissionState.clearAllPermissionStates();
        resetDefaultRunStore();
        delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
    });

    test('pressure threshold triggers model summary checkpoint before main request and run finishes normally', async () => {
        // Build long user/assistant history > trigger (7232 tokens) so step 1 compacts before first main call
        const longTurns = [];
        for (let i = 0; i < 10; i++) {
            longTurns.push({ role: 'user', content: '历史提问' + i + '：' + '背景描述abcde'.repeat(200) });
            longTurns.push({ role: 'assistant', content: '历史回答' + i + '：' + '分析结论fghij'.repeat(200) });
        }
        const events = [];
        await handleAgentRequest({ reply: (channel, data) => events.push({ channel, data }) }, {
            chatId: 'c-pressure-compact', requestId: 'req-pressure-compact', providerId: 'prov-1', modelName: 'm1',
            messages: [...longTurns, { role: 'user', content: '最后请读取 big.txt 并给出最终总结' }],
            contextWindowTokens: configuredWindow,
            workspaceId: 'ws-1', permissionMode: 'standard'
        });
        const end = events.find(e => e.channel === 'stream-end');
        expect(end).toBeTruthy();
        expect(end.data.finalText).toBe('COMPACTED-RUN-DONE');
        expect(summaryCallCount).toBeGreaterThanOrEqual(1);
        const notices = events.filter(e => e.channel === 'agent-event' && e.data && e.data.type === 'agent-notice');
        expect(notices.some(e => e.data.code === 'context_auto_compacted')).toBe(true);
        // Post-compaction main request carries checkpoint summary message and no orphan tool results
        const mainBodies = capturedMainBodies.filter(b => b.tools && b.tools.length > 0);
        expect(mainBodies.length).toBeGreaterThanOrEqual(1);
        const msgs = mainBodies[0].messages;
        expect(msgs.some(m => typeof m.content === 'string' && m.content.includes(CONTEXT_CHECKPOINT_MARKER) && m.content.includes('早期执行已完成文件检查'))).toBe(true);
        expect(msgs[1].role).not.toBe('tool'); // after system prompt, no orphan tool
    });

    test('provider context-overflow triggers one compaction and retries step to success (no infinite loop)', async () => {
        mode = 'overflow';
        configuredWindow = 64000; // trigger = min(57600, 31232) = 31232 tokens; initial history stays below pressure
        providers[0].allModels = JSON.stringify([{ id: 'm1', contextWindow: configuredWindow }]);
        const events = [];
        await handleAgentRequest({ reply: (channel, data) => events.push({ channel, data }) }, {
            chatId: 'c-overflow-compact', requestId: 'req-overflow-compact', providerId: 'prov-1', modelName: 'm1',
            messages: (() => {
                const arr = [{ role: 'user', content: '初始目标：检查 big.txt（原始任务目标保留）' }];
                for (let i = 0; i < 10; i++) {
                    arr.push({ role: 'assistant', content: '早期分析步骤 ' + i + '：' + '步骤细节与中间发现记录'.repeat(110) });
                    arr.push({ role: 'user', content: '补充反馈 ' + i + '：' + '用户阶段性反馈背景信息'.repeat(40) });
                }
                arr.push({ role: 'user', content: '现在继续读取 big.txt 并给出结论' });
                return arr;
            })(),
            contextWindowTokens: configuredWindow,
            workspaceId: 'ws-1', permissionMode: 'standard'
        });
        const end = events.find(e => e.channel === 'stream-end');
        expect(end).toBeTruthy();
        expect(end.data.agentStatus).toBe('completed');
        expect(end.data.finalText).toBe('OVERFLOW-RECOVERED-DONE');
        expect(summaryCallCount).toBe(1);
        expect(failedMainCount).toBe(1);
        expect(mainCallCount).toBe(1);
        const notices = events.filter(e => e.channel === 'agent-event' && e.data && e.data.type === 'agent-notice');
        expect(notices.some(e => e.data.code === 'context_overflow_compacted')).toBe(true);
    });
});
