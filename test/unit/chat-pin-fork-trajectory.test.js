// Unit tests: per-chat pin / fork / copy-id helpers & run trajectory export builder.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { buildChatTrajectoryExport } = require('../../src/js/main/agent/trajectoryExport');

describe('trajectoryExport builder', () => {
    test('exports full (untruncated) records for root and subagent runs chronologically with summary stats', () => {
        const calls = [];
        const longContent = 'X'.repeat(9000);
        const fakeRunStore = {
            listRuns: filter => {
                calls.push({ method: 'listRuns', filter });
                expect(filter).toEqual({ chatId: 'c1', includeSubagents: true });
                return [
                    { runId: 'r-child', startedAt: 200, status: 'complete', parentRunId: 'r-root', depth: 1 },
                    { runId: 'r-root', startedAt: 100, status: 'complete', depth: 0 }
                ];
            },
            getRun: (runId, opts) => {
                calls.push({ method: 'getRun', runId, opts });
                expect(opts.previewChars).toBeNull();
                if (runId === 'r-root') {
                    return {
                        ok: true, runId, status: 'complete',
                        header: { runId, chatId: 'c1', modelName: 'm1', stepCount: 2 },
                        summary: { agent: { status: 'completed' } },
                        records: [
                            { type: 'run-header', step: 0 },
                            { type: 'tool-call', callId: 't1', tool: 'read_file', step: 1 },
                            { type: 'tool-result', callId: 't1', tool: 'read_file', content: longContent, step: 1 }
                        ]
                    };
                }
                return {
                    ok: true, runId, status: 'complete',
                    header: { runId, chatId: 'c1', parentRunId: 'r-root', depth: 1 },
                    records: [{ type: 'tool-call', callId: 't2', tool: 'grep', step: 1 }]
                };
            }
        };
        const chat = {
            id: 'c1', title: '会话标题', model: 'p|m1', messages: [
                { role: 'user', content: { content: '你好' }, time: '01-01 10:00' },
                { role: 'assistant', content: { content: '回复', reasoning_content: '思考' }, status: 'complete', agent: { runId: 'r-root' } }
            ]
        };
        const res = buildChatTrajectoryExport({ chat, runStore: fakeRunStore });
        expect(res.ok).toBe(true);
        const t = res.trajectory;
        expect(t.chat.id).toBe('c1');
        expect(t.chat.sessionId).toBe('c1');
        expect(t.runs.map(r => r.runId)).toEqual(['r-root', 'r-child']); // chronological
        expect(t.summary.runCount).toBe(2);
        expect(t.summary.subagentRunCount).toBe(1);
        expect(t.summary.rootRunCount).toBe(1);
        expect(t.summary.toolCallCount).toBe(2);
        expect(t.summary.stepCount).toBe(2); // distinct steps {0,1} + {1} -> 2 + 1? computed below
        const toolResult = t.runs[0].records.find(r => r.type === 'tool-result');
        expect(toolResult.content).toHaveLength(9000); // NOT truncated to 4000
        expect(t.messages).toHaveLength(2);
        expect(t.messages[1].text).toBe('回复');
        expect(t.messages[1].agentRunId).toBe('r-root');
        expect(JSON.stringify(t)).not.toContain('apiKey');
    });

    test('rejects missing chat or invalid runStore gracefully', () => {
        expect(buildChatTrajectoryExport({ chat: null, runStore: {} }).ok).toBe(false);
        expect(buildChatTrajectoryExport({ chat: { id: 'c1' }, runStore: null }).ok).toBe(false);
    });
});

describe('chat pin and fork helpers', () => {
    function loadChatVm() {
        const chats = [
            { id: 'a', title: 'A', workspaceId: 'ws-1', model: 'p|m', permissionMode: 'full-auto', messages: [{ role: 'assistant', content: { content: '原文' }, agent: { runId: 'old-run' } }] },
            { id: 'b', title: 'B', workspaceId: 'ws-1', messages: [] }
        ];
        const saved = [];
        const switched = [];
        const ctx = vm.createContext({
            state: {
                chats, currentChatId: 'a', collapsedWorkspaces: new Set(), activeRequests: {},
                settings: { providers: [{ id: 'p', models: 'm' }], agent: {} }, agentWorkspaces: [{ id: 'ws-1', name: 'ws' }]
            },
            document: { getElementById: () => null, querySelectorAll: () => [], addEventListener() {}, createElement: () => ({ style: {}, remove() {}, click() {} }), body: { appendChild() {} } },
            window: { innerWidth: 1200, innerHeight: 800, api: { saveChats: async c => { saved.push(JSON.parse(JSON.stringify(c))); return true; } } },
            navigator: { clipboard: { writeText: async () => {} } },
            console, setTimeout: () => 1, clearTimeout() {}, localStorage: { getItem: () => null, setItem() {} },
            generateId: () => 'fork-' + Math.random().toString(36).slice(2, 7),
            saveChats: () => { saved.push(JSON.parse(JSON.stringify(chats))); },
            renderChatList: () => {}, switchChat: id => { switched.push(id); ctx.state.currentChatId = id; },
            showNotification: () => {}, closeAllModals: () => {}
        });
        for (const f of ['export.js', 'chat.js']) {
            vm.runInContext(fs.readFileSync(path.join(__dirname, '../../src/js', f), 'utf8'), ctx, { filename: f });
        }
        vm.runInContext('var __switched = []; renderChatList = function() {}; switchChat = function(id) { state.currentChatId = id; __switched.push(id); };', ctx);
        return { ctx, chats, saved, get switched() { return vm.runInContext('__switched', ctx); } };
    }

    test('togglePinChat sets pinned + pinnedAt and persists; second toggle unpins and removes fields', () => {
        const { ctx, saved } = loadChatVm();
        const c = ctx.state.chats[0];
        expect(ctx.togglePinChat('a')).toEqual({ ok: true, pinned: true });
        expect(ctx.isChatPinned(c)).toBe(true);
        expect(c.pinnedAt).toBeGreaterThan(0);
        expect(saved.at(-1)[0].pinned).toBe(true);
        expect(ctx.togglePinChat('a')).toEqual({ ok: true, pinned: false });
        expect(c.pinned).toBeUndefined();
        expect(c.pinnedAt).toBeUndefined();
    });

    test('forkChat keeps agent summary for timeline, remaps runId via cloneRunsForChat and never copies session fields', async () => {
        const { ctx, chats, switched } = loadChatVm();
        const calls = [];
        ctx.window.api.cloneRunsForChat = async payload => { calls.push(payload); return { ok: true, runIdMap: { 'old-run': 'new-run-cloned' } }; };
        const res = await ctx.forkChat('a');
        expect(res.ok).toBe(true);
        expect(calls).toHaveLength(1);
        expect(calls[0].sourceChatId).toBe('a');
        expect(calls[0].targetChatId).toBe(res.chatId);
        expect(chats[1].id).toBe(res.chatId);
        const forked = res.chat;
        expect(forked.title).toBe('A（分支）');
        expect(forked.messages[0].content.content).toBe('原文');
        expect(forked.messages[0].agent).toBeDefined(); // execution summary KEPT for timeline!
        expect(forked.messages[0].agent.runId).toBe('new-run-cloned'); // remapped to fork-owned run
        expect(forked.permissionMode).toBeUndefined();
        forked.messages[0].content.content = '改过';
        expect(chats[0].messages[0].content.content).toBe('原文');
        expect(switched).toContain(forked.id);
    });

    test('forkChat without cloneRunsForChat bridge keeps agent steps but drops unmapped runId to avoid warnings', async () => {
        const { ctx } = loadChatVm(); // window.api only has saveChats
        ctx.state.chats[0].messages[0].agent.steps = [{ step: 1, toolCalls: [{ callId: 't1' }] }];
        const res = await ctx.forkChat('a');
        expect(res.chat.messages[0].agent.steps).toHaveLength(1);
        expect(res.chat.messages[0].agent.runId).toBeUndefined();
    });
});

describe('RunStore.cloneRunsForChat on real JSONL files', () => {
    test('clones full records to new runId owned by targetChatId, keeps completed status, replays history cleanly and blocks cross-owner clone', () => {
        const os = require('node:os');
        const fsMod = fs;
        const tmp = fsMod.mkdtempSync(require('node:path').join(os.tmpdir(), 'lp-clone-runs-'));
        try {
            const { RunStore } = require('../../src/js/main/agent/session');
            const { buildAgentHistory } = require('../../src/js/main/agent/context');
            const store = new RunStore({ baseDir: tmp });
            const src = store.createRun({ chatId: 'c-src', modelName: 'm1' });
            store.appendRecord(src.runId, { type: 'step-start', step: 1 });
            store.appendRecord(src.runId, { type: 'assistant', content: '我来读文件', toolCalls: [{ id: 'tc-1', name: 'read_file', args: '{"path":"README.md"}' }], step: 1 });
            store.appendRecord(src.runId, { type: 'tool-call', callId: 'tc-1', tool: 'read_file', step: 1, args: { path: 'README.md' } });
            store.appendRecord(src.runId, { type: 'tool-result', callId: 'tc-1', tool: 'read_file', step: 1, status: 'ok', content: 'README BODY CONTENT' });
            store.finishRun(src.runId, { status: 'completed', finalText: '读完了' });

            const cl = store.cloneRunsForChat({ sourceChatId: 'c-src', targetChatId: 'c-dst', runIds: [src.runId] });
            expect(cl.ok).toBe(true);
            const newRunId = cl.runIdMap[src.runId];
            expect(newRunId).toBeTruthy();
            expect(newRunId).not.toBe(src.runId);

            const info = store.getRunInfo(newRunId);
            expect(info.header.chatId).toBe('c-dst');
            expect(info.status).toBe('completed');
            const detail = store.getRun(newRunId, { previewChars: null });
            const tr = detail.records.find(r => r.type === 'tool-result');
            expect(tr.content).toBe('README BODY CONTENT');

            // Original run still untouched for source chat
            expect(store.getRunInfo(src.runId).header.chatId).toBe('c-src');

            // buildAgentHistory replays full tool transcript for fork with 0 chat-mismatch warnings
            const messages = [
                { role: 'user', content: '读 README' },
                { role: 'assistant', content: '读完了', agent: { runId: newRunId } }
            ];
            const hist = buildAgentHistory({ messages, agentRunRefs: [{ index: 1, runId: newRunId }], chatId: 'c-dst', runStore: store });
            expect(hist.messages.some(m => m.role === 'tool')).toBe(true);
            expect((hist.notices || []).filter(n => /run_ref_/.test(n.code || ''))).toEqual([]);

            // Cross-owner clone rejected
            const bad = store.cloneRunsForChat({ sourceChatId: 'c-other', targetChatId: 'c-dst2', runIds: [src.runId] });
            expect(bad.runIdMap).toEqual({});
        } finally {
            try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
        }
    });
});
