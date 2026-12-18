// v2.2 M2: external eventMap unit tests — codex app-server notifications map to
// the existing agent events / run records (L2 structured timeline).
'use strict';

const path = require('node:path');
const { createEventMap, parseUnifiedDiff, buildDiffSummary } = require('../../src/js/main/agent/external/eventMap');

const WS = path.resolve('C:\\Users\\test\\ws');
const ws = { id: 'ws-1', name: 'ws1', path: WS };

function makeHarness(options = {}) {
    const events = [];
    const records = [];
    const emitter = {
        emit: (type, payload) => events.push({ type, ...payload }),
        emitText: (channel, payload) => events.push({ channel, ...payload })
    };
    const em = createEventMap({
        emitter,
        workspace: ws,
        getRunId: () => 'run-1',
        appendRecord: rec => records.push(rec),
        emitNotice: (code, message, level) => { events.push({ type: 'agent-notice', code, message, level }); records.push({ type: 'notice', code, message, level }); },
        onTurnCompleted: options.onTurnCompleted || (() => {}),
        usageBaseline: options.usageBaseline
    });
    return { em, events, records };
}

describe('eventMap: turn lifecycle and text', () => {
    test('turn/started emits agent-step-start (step 1, maxSteps null, external) and records step-start', () => {
        const { em, events, records } = makeHarness();
        expect(em.handleNotification('turn/started', { threadId: 't1', turn: { id: 'turn-1' } })).toBe(true);
        const step = events.find(e => e.type === 'agent-step-start');
        expect(step).toMatchObject({ step: 1, maxSteps: null, external: true, runId: 'run-1' });
        expect(records).toContainEqual(expect.objectContaining({ type: 'step-start', step: 1 }));
        expect(em.state.turnId).toBe('turn-1');
    });

    test('agentMessage delta accumulates; item/completed fills a missing suffix without duplicating', () => {
        const { em, events, records } = makeHarness();
        em.handleNotification('item/agentMessage/delta', { itemId: 'm1', delta: 'Hel' });
        em.handleNotification('item/agentMessage/delta', { itemId: 'm1', delta: 'lo' });
        em.handleNotification('item/completed', { item: { id: 'm1', type: 'agentMessage', text: 'Hello world' } });
        const text = events.filter(e => e.channel === 'stream-chunk').map(e => e.content).join('');
        expect(text).toBe('Hello world');
        expect(em.state.assistantText).toBe('Hello world');
        expect(records.some(r => r.type === 'assistant' && r.content === 'Hello world')).toBe(true);
        expect(em.state.assistantRecorded).toBe(true);
    });

    test('reasoning deltas go to stream-chunk reasoning_content', () => {
        const { em, events } = makeHarness();
        em.handleNotification('item/reasoning/summaryTextDelta', { delta: 'think' });
        const chunk = events.find(e => e.channel === 'stream-chunk');
        expect(chunk).toMatchObject({ reasoning_content: 'think', step: 1 });
    });

    test('turn/completed sets state and invokes onTurnCompleted', () => {
        let called = 0;
        const { em } = makeHarness({ onTurnCompleted: () => { called += 1; } });
        em.handleNotification('turn/completed', { turn: { id: 't', status: 'completed' } });
        expect(em.state.turnCompleted).toBe(true);
        expect(em.state.turnStatus).toBe('completed');
        expect(called).toBe(1);
    });
});

describe('eventMap: commandExecution tool cards', () => {
    test('item/started + item/completed maps to agent-tool-call → agent-tool-result and run records', () => {
        const { em, events, records } = makeHarness();
        const item = {
            id: 'cmd-1', type: 'commandExecution', command: 'npm test', cwd: WS, status: 'inProgress',
            commandActions: [{ type: 'unknown', command: 'npm test' }], durationMs: 42
        };
        em.handleNotification('item/started', { item });
        let call = events.find(e => e.type === 'agent-tool-call');
        expect(call).toMatchObject({
            callId: 'cmd-1', tool: 'codex:command', source: 'external', title: '执行命令', risk: 'command',
            status: 'pending', operation: 'command'
        });
        expect(call.target).toMatchObject({ command: 'npm test', cwdRelative: '.', operation: 'command' });
        expect(call.args.command).toBe('npm test');
        expect(records.find(r => r.type === 'tool-call').callId).toBe('cmd-1');

        em.handleNotification('item/completed', { item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: 'all good' } });
        const result = events.find(e => e.type === 'agent-tool-result');
        expect(result).toMatchObject({ callId: 'cmd-1', status: 'ok', exitCode: 0, outputChars: 8, truncated: false });
        expect(result.outputPreview).toBe('all good');
        const rec = records.find(r => r.type === 'tool-result');
        expect(rec).toMatchObject({ callId: 'cmd-1', status: 'ok', source: 'external' });
        expect(JSON.parse(rec.content).exitCode).toBe(0);
        expect(em.state.toolCallCount).toBe(1);
    });

    test('failed command executes as error with exitCode; declined maps to denied', () => {
        const { em, events } = makeHarness();
        em.handleNotification('item/started', { item: { id: 'c2', type: 'commandExecution', command: 'false', cwd: WS } });
        em.handleNotification('item/completed', { item: { id: 'c2', type: 'commandExecution', command: 'false', cwd: WS, status: 'failed', exitCode: 7, aggregatedOutput: 'boom' } });
        let r = events.find(e => e.type === 'agent-tool-result' && e.callId === 'c2');
        expect(r).toMatchObject({ status: 'error', exitCode: 7 });
        expect(r.error).toBeTruthy();
        em.handleNotification('item/started', { item: { id: 'c3', type: 'commandExecution', command: 'rm', cwd: WS } });
        em.handleNotification('item/completed', { item: { id: 'c3', type: 'commandExecution', command: 'rm', cwd: WS, status: 'declined' } });
        r = events.find(e => e.type === 'agent-tool-result' && e.callId === 'c3');
        expect(r.status).toBe('denied');
    });
});

describe('eventMap: fileChange and other items', () => {
    test('fileChange item maps title/operation/diff and records a diff summary', () => {
        const { em, events } = makeHarness();
        const diffText = '@@ -1,2 +1,2 @@\n-old line\n+new line\n same';
        const item = {
            id: 'fc-1', type: 'fileChange', status: 'inProgress',
            changes: [{ path: path.join(WS, 'src', 'a.js'), kind: { type: 'update' }, diff: diffText }]
        };
        em.handleNotification('item/started', { item });
        const call = events.find(e => e.type === 'agent-tool-call');
        expect(call).toMatchObject({ tool: 'codex:fileChange', source: 'external', title: '修改文件', risk: 'write', operation: 'edit' });
        expect(call.target.relativePath).toBe(path.join('src', 'a.js'));
        expect(call.target.fileCount).toBe(1);
        em.handleNotification('item/completed', { item: { ...item, status: 'completed' } });
        const result = events.find(e => e.type === 'agent-tool-result');
        expect(result.diff).toMatchObject({ additions: 1, deletions: 1 });
        expect(result.diff.lines.length).toBeGreaterThan(0);
    });

    test('parseUnifiedDiff counts add/delete and truncates', () => {
        const d = parseUnifiedDiff('--- a\n+++ b\n@@\n+one\n-two\n context');
        expect(d).toMatchObject({ additions: 1, deletions: 1 });
        expect(d.lines).toEqual(['+one', '-two', ' context']);
    });

    // v2.2 standard smoke §2.2: real Codex fileChange.changes[].diff is raw
    // patch text with no +/- prefixes (e.g. a new file's plain content).
    test('parseUnifiedDiff counts raw patch text: plain lines are additions (create) or deletions (delete)', () => {
        const created = parseUnifiedDiff('hello-from-patch\nsecond-line\n', { kind: 'add' });
        expect(created).toMatchObject({ additions: 2, deletions: 0, truncated: false });
        expect(created.lines).toEqual(['+hello-from-patch', '+second-line']);
        const updated = parseUnifiedDiff('hello-from-patch\nsecond-line\n', { kind: 'update' });
        expect(updated.additions).toBe(2);
        expect(updated.lines).toEqual(['+hello-from-patch', '+second-line']);
        const deleted = parseUnifiedDiff('old-line\n', { kind: 'delete' });
        expect(deleted).toMatchObject({ additions: 0, deletions: 1 });
        expect(deleted.lines).toEqual(['-old-line']);
        // No trailing newline / interior blank lines are kept.
        expect(parseUnifiedDiff('a\n\nb').additions).toBe(3);
    });

    test('buildDiffSummary over raw patch changes reports non-zero stats and matching lines', () => {
        const changes = [{ path: path.join(WS, 'codex-std-patch.txt'), kind: { type: 'add' }, diff: 'hello-from-patch\nsecond-line\n' }];
        const summary = buildDiffSummary(changes);
        expect(summary).toMatchObject({ additions: 2, deletions: 0, truncated: false });
        expect(summary.lines).toEqual(['+hello-from-patch', '+second-line']);
    });

    test('parseUnifiedDiff stats are consistent with the truncated line set (never report more than shown)', () => {
        const many = Array.from({ length: 260 }, (_, i) => 'line-' + i).join('\n');
        const d = parseUnifiedDiff(many);
        expect(d.truncated).toBe(true);
        expect(d.lines).toHaveLength(200);
        expect(d.additions).toBe(200);
    });

    test('a raw single line that begins with "+" is never counted as a deletion', () => {
        const d = parseUnifiedDiff('+1\n');
        expect(d.additions).toBe(1);
        expect(d.deletions).toBe(0);
        // A real unified diff keeps prefix-based parsing.
        const real = parseUnifiedDiff('--- a\n+++ b\n@@\n+one\n-two\n context');
        expect(real).toMatchObject({ additions: 1, deletions: 1 });
    });

    // v2.2 standard smoke §2.1: real Codex sends two item/completed(status='declined')
    // notifications for one rejected command; only the first emits a result.
    test('duplicate item/completed(status=declined) for the same callId emits/records agent-tool-result once', () => {
        const { em, events, records } = makeHarness();
        const item = { id: 'call_1', type: 'commandExecution', command: 'echo nope', cwd: WS, status: 'inProgress' };
        em.handleNotification('item/started', { item });
        em.handleNotification('item/completed', { item: { ...item, status: 'declined', exitCode: null } });
        em.handleNotification('item/completed', { item: { ...item, status: 'declined', exitCode: -1, aggregatedOutput: 'exec command rejected by user' } });
        const results = events.filter(e => e.type === 'agent-tool-result' && e.callId === 'call_1');
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ status: 'denied', error: { code: 'permission_denied' } });
        const recordResults = records.filter(r => r.type === 'tool-result' && r.callId === 'call_1');
        expect(recordResults).toHaveLength(1);
        expect(recordResults[0].status).toBe('denied');
    });

    test('a normal completed item still emits exactly one result (dedupe does not drop the first)', () => {
        const { em, events, records } = makeHarness();
        em.handleNotification('item/started', { item: { id: 'cmd-ok', type: 'commandExecution', command: 'echo ok', cwd: WS } });
        em.handleNotification('item/completed', { item: { id: 'cmd-ok', type: 'commandExecution', command: 'echo ok', cwd: WS, status: 'completed', exitCode: 0, aggregatedOutput: 'ok' } });
        expect(events.filter(e => e.type === 'agent-tool-result' && e.callId === 'cmd-ok')).toHaveLength(1);
        expect(records.filter(r => r.type === 'tool-result' && r.callId === 'cmd-ok')).toHaveLength(1);
    });

    test('mcpToolCall / webSearch get stable names; unknown item emits a notice only', () => {
        const { em, events, records } = makeHarness();
        em.handleNotification('item/started', { item: { id: 'm1', type: 'mcpToolCall', server: 'srv', tool: 'search', arguments: { q: 'x' } } });
        expect(events.find(e => e.type === 'agent-tool-call' && e.callId === 'm1').tool).toBe('codex:mcp:srv.search');
        em.handleNotification('item/started', { item: { id: 'w1', type: 'webSearch', query: 'hello' } });
        expect(events.find(e => e.type === 'agent-tool-call' && e.callId === 'w1').tool).toBe('codex:web_search');
        em.handleNotification('item/started', { item: { id: 'u1', type: 'mysteryThing' } });
        expect(records.some(r => r.type === 'notice' && r.code === 'external_unknown_item')).toBe(true);
        // unknown does not throw / does not crash
        expect(em.handleNotification('item/started', { item: { id: 'u2', type: 'anotherThing' } })).toBe(true);
    });
});

describe('eventMap: usage / plan / step-end / approval decision', () => {
    test('thread/tokenUsage/updated uses total (minus baseline) and falls back to last', () => {
        const h = makeHarness();
        h.em.handleNotification('thread/tokenUsage/updated', { tokenUsage: {
            total: { inputTokens: 100, outputTokens: 40, totalTokens: 140 },
            last: { inputTokens: 12, outputTokens: 5, totalTokens: 17 }
        } });
        expect(h.em.state.usageTotal).toEqual({ prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 });
        const b = makeHarness({ usageBaseline: { inputTokens: 100, outputTokens: 40, totalTokens: 140 } });
        b.em.handleNotification('thread/tokenUsage/updated', { tokenUsage: {
            total: { inputTokens: 110, outputTokens: 45, totalTokens: 155 },
            last: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
        } });
        expect(b.em.state.usageTotal).toEqual({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
        const l = makeHarness();
        l.em.handleNotification('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 2, outputTokens: 3, totalTokens: 5 } } });
        expect(l.em.state.usageTotal).toEqual({ prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 });
    });

    test('turn/plan/updated emits external_plan notice', () => {
        const { em, records } = makeHarness();
        em.handleNotification('turn/plan/updated', { plan: [{ step: '读文件', status: 'completed' }, { step: '改代码', status: 'inProgress' }] });
        expect(records.some(r => r.type === 'notice' && r.code === 'external_plan' && String(r.message).includes('读文件'))).toBe(true);
    });

    test('emitStepEnd emits agent-step-end with usage/toolCallCount and is idempotent', () => {
        const { em, events, records } = makeHarness();
        em.handleNotification('turn/started', { turn: { id: 't1' } });
        em.handleNotification('item/started', { item: { id: 'c1', type: 'commandExecution', command: 'x', cwd: WS } });
        em.handleNotification('thread/tokenUsage/updated', { tokenUsage: { last: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } } });
        em.emitStepEnd('stop');
        em.emitStepEnd('stop');
        const ends = events.filter(e => e.type === 'agent-step-end');
        expect(ends).toHaveLength(1);
        expect(ends[0]).toMatchObject({ finishReason: 'stop', toolCallCount: 1 });
        expect(ends[0].usage).toMatchObject({ total_tokens: 7 });
        expect(records.filter(r => r.type === 'step-end')).toHaveLength(1);
    });

    test('approval allow emits agent-tool-start for the cached call', () => {
        const { em, events } = makeHarness();
        em.handleNotification('item/started', { item: { id: 'cmd-9', type: 'commandExecution', command: 'ls', cwd: WS } });
        em.handleApprovalDecision('cmd-9', 'allow_once');
        const start = events.find(e => e.type === 'agent-tool-start');
        expect(start).toMatchObject({ callId: 'cmd-9', tool: 'codex:command' });
    });
});
