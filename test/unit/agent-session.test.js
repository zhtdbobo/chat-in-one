// Agent run storage: JSONL append/read tolerance, atomic index/rebuild,
// restart marking and transcript synthesis.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RunStore, resetDefaultRunStore } = require('../../src/js/main/agent/session');

let baseDir, store;
beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-session-'));
    store = new RunStore({ baseDir });
    resetDefaultRunStore();
});
afterEach(() => {
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

const header = { chatId: 'chat-1', requestId: 'req-1', providerId: 'p', modelName: 'm', workspace: { id: 'ws', name: 'ws', path: 'C:\\ws' }, startedAt: 1000, maxSteps: 5, mode: 'agent' };
const readLines = runId => fs.readFileSync(path.join(baseDir, runId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);

test('createRun writes header, updates atomic index, and append/finish records persist in order', () => {
    const { runId, header: created } = store.createRun(header);
    expect(runId).toMatch(/^[a-z0-9-]{8,}$/);
    expect(created).toMatchObject({ type: 'run-header', v: 1, chatId: 'chat-1', mode: 'agent', maxSteps: 5 });
    expect(fs.existsSync(path.join(baseDir, 'index.json'))).toBe(true);
    let index = JSON.parse(fs.readFileSync(path.join(baseDir, 'index.json'), 'utf8'));
    expect(index.runs[runId]).toMatchObject({ status: 'running', chatId: 'chat-1' });

    store.appendRecord(runId, { type: 'step-start', step: 1 });
    store.appendRecord(runId, { type: 'assistant', step: 1, content: 'hello', toolCalls: [], finishReason: 'stop' });
    store.appendRecord(runId, { type: 'tool-call', step: 1, callId: 'c1', tool: 'read_file' });
    store.appendRecord(runId, { type: 'tool-start', step: 1, callId: 'c1', tool: 'read_file' });
    store.appendRecord(runId, { type: 'tool-result', step: 1, callId: 'c1', tool: 'read_file', status: 'ok', content: 'x'.repeat(50) });
    store.appendRecord(runId, { type: 'step-end', step: 1, finishReason: 'stop', toolCallCount: 1 });
    store.finishRun(runId, { status: 'completed', usageTotal: { total_tokens: 12 } });

    index = JSON.parse(fs.readFileSync(path.join(baseDir, 'index.json'), 'utf8'));
    expect(index.runs[runId]).toMatchObject({ status: 'completed', stepCount: 1, toolCallCount: 1 });
    const records = readLines(runId);
    expect(records.map(record => record.type)).toEqual([
        'run-header', 'step-start', 'assistant', 'tool-call', 'tool-start', 'tool-result', 'step-end', 'run-end'
    ]);
    expect(records.at(-1)).toMatchObject({ type: 'run-end', status: 'completed' });
    expect(store.finishRun(runId, { status: 'error' })).toBeNull(); // idempotent
});

test('run file readers tolerate corrupt/truncated lines and reject invalid run ids', () => {
    const { runId } = store.createRun(header);
    store.appendRecord(runId, { type: 'step-start', step: 1 });
    store.finishRun(runId, { status: 'completed' });
    const file = path.join(baseDir, runId + '.jsonl');
    fs.appendFileSync(file, '{"type":"assistant","step":1,"broken\n');
    const run = store.getRun(runId);
    expect(run.ok).toBe(true);
    expect(run.badLines).toBe(1);
    expect(run.records.length).toBe(2);
    expect(run.status).toBe('completed');
    for (const bad of ['../../package.json', '..\\..\\x', '/etc/passwd', '', 'short']) {
        expect(store.getRun(bad).ok).toBe(false);
        expect(store.getToolResult(bad, 'c1').ok).toBe(false);
    }
});

test('index.json is rebuilt from JSONL headers when missing or corrupt', () => {
    const first = store.createRun(header);
    store.appendRecord(first.runId, { type: 'step-start', step: 1 });
    store.finishRun(first.runId, { status: 'completed' });
    const second = store.createRun({ ...header, chatId: 'chat-2' });
    store.appendRecord(second.runId, { type: 'tool-call', step: 1, callId: 'c1', tool: 'grep' });
    fs.writeFileSync(path.join(baseDir, 'index.json'), '{not json');
    const runs = store.listRuns();
    expect(runs.map(run => run.runId).sort()).toEqual([first.runId, second.runId].sort());
    const firstSummary = runs.find(run => run.runId === first.runId);
    expect(firstSummary).toMatchObject({ chatId: 'chat-1', status: 'completed', stepCount: 1 });
    const secondSummary = runs.find(run => run.runId === second.runId);
    expect(secondSummary).toMatchObject({ chatId: 'chat-2', status: 'running', toolCallCount: 1 });
    const index = JSON.parse(fs.readFileSync(path.join(baseDir, 'index.json'), 'utf8'));
    expect(Object.keys(index.runs)).toHaveLength(2);
});

test('markInterruptedRuns (new process) appends run-end interrupted and invalidates pending approvals', () => {
    const { runId } = store.createRun(header);
    store.appendRecord(runId, { type: 'step-start', step: 1 });
    store.appendRecord(runId, { type: 'approval-request', step: 1, approvalId: 'ap-1', callId: 'c1', tool: 'write_file' });
    // Simulate a fresh process with an empty active-run set.
    const restarted = new RunStore({ baseDir });
    const marked = restarted.markInterruptedRuns();
    expect(marked).toBe(1);
    const records = readLines(runId);
    const end = records.filter(record => record.type === 'run-end').pop();
    expect(end).toMatchObject({ status: 'interrupted' });
    const decision = records.find(record => record.type === 'approval-decision');
    expect(decision).toMatchObject({ approvalId: 'ap-1', decision: 'cancelled', by: 'run' });
    const index = JSON.parse(fs.readFileSync(path.join(baseDir, 'index.json'), 'utf8'));
    expect(index.runs[runId].status).toBe('interrupted');
    const listed = restarted.listRuns({ status: 'interrupted' });
    expect(listed.map(run => run.runId)).toEqual([runId]);
    // Active runs in the owning store are not marked.
    const live = store.createRun(header);
    const restartedAgain = new RunStore({ baseDir });
    expect(restartedAgain.markInterruptedRuns()).toBe(1);
    expect(restartedAgain.listRuns({ status: 'running' }).map(run => run.runId)).not.toContain(live.runId);
    expect(readLines(live.runId).some(record => record.type === 'run-end')).toBe(true);
});

test('getRun trims previews and getToolResult paginates with clamped bounds', () => {
    const { runId } = store.createRun(header);
    const content = 'abcdefghij'.repeat(10);
    store.appendRecord(runId, { type: 'tool-result', step: 1, callId: 'c1', tool: 'read_file', status: 'ok', content });
    store.finishRun(runId, { status: 'completed' });
    const run = store.getRun(runId, { previewChars: 20 });
    const result = run.records.find(record => record.type === 'tool-result');
    expect(result.content).toBe(content.slice(0, 20));
    expect(result.contentPreview).toBe(true);
    expect(result.contentChars).toBe(content.length);

    const page1 = store.getToolResult(runId, 'c1', { offset: 0, limit: 10 });
    expect(page1.ok).toBe(true);
    expect(page1.content).toBe('abcdefghij');
    expect(page1.totalChars).toBe(100);
    expect(page1.truncated).toBe(true);
    expect(page1.nextOffset).toBe(10);
    const page2 = store.getToolResult(runId, 'c1', { offset: 10, limit: 5 });
    expect(page2.content).toBe('abcdefghij'.slice(0, 5));
    const huge = store.getToolResult(runId, 'c1', { offset: -5, limit: 10 ** 9 });
    expect(huge.offset).toBe(0);
    expect(huge.limit).toBeLessThanOrEqual(262144);
    expect(store.getToolResult(runId, 'missing').ok).toBe(false);
});

test('buildTranscript pairs every assistant tool_calls with a tool message and synthesises missing results', () => {
    const { runId } = store.createRun(header);
    store.appendRecord(runId, { type: 'assistant', step: 1, content: 'checking', toolCalls: [
        { id: 'c1', name: 'read_file', args: '{"path":"a"}' },
        { id: 'c2', name: 'read_file', args: '{"path":"b"}' }
    ] });
    store.appendRecord(runId, { type: 'tool-call', step: 1, callId: 'c1', tool: 'read_file', status: 'pending' });
    store.appendRecord(runId, { type: 'tool-call', step: 1, callId: 'c2', tool: 'read_file', status: 'skipped' });
    store.appendRecord(runId, { type: 'tool-start', step: 1, callId: 'c1', tool: 'read_file' });
    store.appendRecord(runId, { type: 'assistant', step: 2, content: 'final', toolCalls: [] });
    store.finishRun(runId, { status: 'interrupted' });
    const transcript = store.buildTranscript(runId);
    expect(transcript.map(message => message.role)).toEqual(['assistant', 'tool', 'tool', 'assistant']);
    expect(transcript[0].tool_calls.map(call => call.id)).toEqual(['c1', 'c2']);
    const started = JSON.parse(transcript[1].content);
    expect(started.ok).toBe(false);
    expect(started.error.code).toBe('interrupted_result_unknown');
    const skipped = JSON.parse(transcript[2].content);
    expect(skipped.error.code).toBe('skipped_max_steps');
    expect(transcript[3].content).toBe('final');
});

test('listRuns filters by chatId/status and sorts newest first', () => {
    const a = store.createRun({ ...header, startedAt: 1000 });
    store.finishRun(a.runId, { status: 'completed' });
    const b = store.createRun({ ...header, chatId: 'chat-2', startedAt: 2000 });
    store.finishRun(b.runId, { status: 'cancelled' });
    expect(store.listRuns().map(run => run.runId)).toEqual([b.runId, a.runId]);
    expect(store.listRuns({ chatId: 'chat-1' }).map(run => run.runId)).toEqual([a.runId]);
    expect(store.listRuns({ status: 'cancelled' }).map(run => run.runId)).toEqual([b.runId]);
    expect(store.listRuns({ chatId: 123, status: 456 }).length).toBe(2);
});

test('reconcileChats creates a message for a terminal run without one and restores interrupted status/steps', () => {
    const completed = store.createRun(header);
    store.appendRecord(completed.runId, { type: 'step-start', step: 1 });
    store.appendRecord(completed.runId, { type: 'assistant', step: 1, content: 'doing', toolCalls: [{ id: 'c1', name: 'read_file', args: '{"path":"a"}' }] });
    store.appendRecord(completed.runId, { type: 'tool-call', step: 1, callId: 'c1', tool: 'read_file', status: 'pending', args: { path: 'a' } });
    store.appendRecord(completed.runId, { type: 'tool-start', step: 1, callId: 'c1', tool: 'read_file' });
    store.appendRecord(completed.runId, { type: 'tool-result', step: 1, callId: 'c1', tool: 'read_file', status: 'ok', content: JSON.stringify({ ok: true, content: 'hi' }) });
    store.appendRecord(completed.runId, { type: 'assistant', step: 2, content: 'FINAL-OK', toolCalls: [] });
    store.finishRun(completed.runId, { status: 'completed', finalText: 'FINAL-OK' });

    const interrupted = store.createRun({ ...header, chatId: 'chat-1' });
    store.appendRecord(interrupted.runId, { type: 'step-start', step: 1 });
    store.appendRecord(interrupted.runId, {
        type: 'assistant', step: 1, content: 'narration',
        toolCalls: [{ id: 'w1', name: 'write_file', args: '{"path":"x.txt","content":"x"}' }]
    });
    store.appendRecord(interrupted.runId, { type: 'tool-call', step: 1, callId: 'w1', tool: 'write_file', status: 'awaiting_approval' });
    store.appendRecord(interrupted.runId, { type: 'approval-request', step: 1, approvalId: 'ap-1', callId: 'w1', tool: 'write_file' });
    const restarted = new RunStore({ baseDir });
    restarted.markInterruptedRuns();

    const chats = [{ id: 'chat-1', title: 'c', messages: [{ role: 'user', content: { content: 'hi' } }] }];
    const result = restarted.reconcileChats(chats);
    expect(result.changed).toBe(true);
    const messages = chats[0].messages.filter(message => message.role === 'assistant');
    expect(messages.map(message => message.agent.runId).sort()).toEqual([completed.runId, interrupted.runId].sort());
    const completedMsg = messages.find(message => message.agent.runId === completed.runId);
    expect(completedMsg).toMatchObject({ mode: 'agent', status: 'complete' });
    expect(completedMsg.content.content).toBe('FINAL-OK');
    expect(completedMsg.agent.status).toBe('completed');
    expect(completedMsg.agent.steps[0].toolCalls[0]).toMatchObject({ callId: 'c1', tool: 'read_file', status: 'ok' });
    const interruptedMsg = messages.find(message => message.agent.runId === interrupted.runId);
    expect(interruptedMsg.agent.status).toBe('interrupted');
    expect(interruptedMsg.agent.steps[0].toolCalls[0]).toMatchObject({ callId: 'w1', status: 'awaiting_approval' });
    // Pending approval was invalidated in the run log and never executed.
    const records = readLines(interrupted.runId);
    expect(records.some(record => record.type === 'approval-decision' && record.decision === 'cancelled')).toBe(true);
    expect(records.some(record => record.type === 'tool-start')).toBe(false);

    // Idempotent: a second pass changes nothing and never duplicates messages.
    const again = restarted.reconcileChats(chats);
    expect(again.changed).toBe(false);
    expect(chats[0].messages.filter(message => message.role === 'assistant')).toHaveLength(2);

    // Existing messages are repaired from run records (status/steps).
    const stale = [{ id: 'chat-1', messages: [{ role: 'assistant', mode: 'agent', agent: { runId: completed.runId, status: 'cancelled', steps: [] } }] }];
    const repaired = restarted.reconcileChats(stale);
    expect(repaired.changed).toBe(true);
    expect(stale[0].messages[0].agent.status).toBe('completed');
    expect(stale[0].messages[0].agent.steps[0].toolCalls[0].callId).toBe('c1');
});

test('getUnfinishedCalls distinguishes started (unknown) from unstarted and ignores chat/unknown runs safely', () => {
    const { runId } = store.createRun(header);
    store.appendRecord(runId, {
        type: 'assistant', step: 1, content: '',
        toolCalls: [
            { id: 'started', name: 'write_file', args: '{"path":"a"}' },
            { id: 'pending', name: 'read_file', args: '{"path":"b"}' },
            { id: 'done', name: 'read_file', args: '{"path":"c"}' }
        ]
    });
    store.appendRecord(runId, { type: 'tool-call', step: 1, callId: 'started', tool: 'write_file', status: 'pending' });
    store.appendRecord(runId, { type: 'tool-start', step: 1, callId: 'started', tool: 'write_file' });
    store.appendRecord(runId, { type: 'tool-call', step: 1, callId: 'pending', tool: 'read_file', status: 'pending' });
    store.appendRecord(runId, { type: 'tool-result', step: 1, callId: 'done', tool: 'read_file', status: 'ok', content: '{}' });
    const unfinished = store.getUnfinishedCalls(runId);
    expect(unfinished.map(item => item.callId)).toEqual(['started', 'pending']);
    expect(unfinished[0]).toMatchObject({ tool: 'write_file', started: true });
    expect(unfinished[1]).toMatchObject({ tool: 'read_file', started: false });
    expect(store.getUnfinishedCalls('../bad')).toEqual([]);
});

test('buildTranscript applies overrides and keeps large stored results bounded with valid JSON', () => {
    const { runId } = store.createRun(header);
    store.appendRecord(runId, {
        type: 'assistant', step: 1, content: '',
        toolCalls: [{ id: 'c1', name: 'read_file', args: '{"path":"big"}' }, { id: 'c2', name: 'read_file', args: '{"path":"small"}' }]
    });
    const bigContent = JSON.stringify({ ok: true, content: 'H'.repeat(5000) + 'TAIL-MARK', truncated: true });
    store.appendRecord(runId, { type: 'tool-result', step: 1, callId: 'c1', tool: 'read_file', status: 'ok', content: bigContent });
    store.appendRecord(runId, { type: 'tool-result', step: 1, callId: 'c2', tool: 'read_file', status: 'ok', content: JSON.stringify({ ok: true, content: 'small' }) });
    const transcript = store.buildTranscript(runId, {
        maxResultChars: 1200,
        overrides: new Map([['c2', JSON.stringify({ ok: true, content: 'RERUN' })]])
    });
    const toolMessages = transcript.filter(message => message.role === 'tool');
    const first = JSON.parse(toolMessages[0].content);
    expect(first.ok).toBe(true);
    expect(first.content.length).toBeLessThan(1200);
    expect(first.content).toContain('H');
    expect(first.content).toContain('TAIL-MARK');
    expect(first).toMatchObject({ _modelTruncated: true });
    expect(JSON.parse(toolMessages[1].content)).toEqual({ ok: true, content: 'RERUN' });
});

test('deleteRunsForChat removes terminal runs of that chat but keeps active ones', () => {
    const completed = store.createRun(header);
    store.finishRun(completed.runId, { status: 'completed' });
    const otherChat = store.createRun({ ...header, chatId: 'chat-2' });
    store.finishRun(otherChat.runId, { status: 'completed' });
    const active = store.createRun(header);
    const removed = store.deleteRunsForChat('chat-1');
    expect(removed).toBe(1);
    const index = JSON.parse(fs.readFileSync(path.join(baseDir, 'index.json'), 'utf8'));
    expect(index.runs[completed.runId]).toBeUndefined();
    expect(index.runs[otherChat.runId]).toBeDefined();
    expect(index.runs[active.runId]).toBeDefined();
    expect(fs.existsSync(path.join(baseDir, completed.runId + '.jsonl'))).toBe(false);
});
