// v2.2 M2 review/acceptance leftovers (M2-S1..S5, D1..D4) — unit regressions.
'use strict';

const path = require('node:path');
const { createApprovalBridge } = require('../../src/js/main/agent/external/approvalBridge');
const { ApprovalBroker } = require('../../src/js/main/agent/approvals');
const { createEventMap } = require('../../src/js/main/agent/external/eventMap');

const WS = path.resolve('C:\\Users\\test\\ws');

function bridgeWith(options = {}) {
    const events = [];
    const records = [];
    const broker = options.broker || new ApprovalBroker({ makeId: (() => { let i = 0; return () => 'a-' + (++i); })() });
    const bridge = createApprovalBridge({
        broker,
        emitter: { emit: (type, payload) => events.push({ type, ...payload }) },
        appendRecord: rec => records.push(rec),
        getRunId: () => 'run-1',
        getPermissionMode: () => options.permissionMode || 'standard',
        requestId: 'req-1',
        workspace: { id: 'ws-1', name: 'ws1', path: WS },
        itemCache: options.itemCache || new Map(),
        emitNotice: (code, message, level) => events.push({ type: 'agent-notice', code, message, level }),
        incompleteWaitMs: 30,
        ...(options.isRunActive ? { isRunActive: options.isRunActive } : {})
    });
    return { bridge, broker, events, records };
}

function makeEventMap() {
    const events = [];
    const records = [];
    const em = createEventMap({
        emitter: { emit: (type, payload) => events.push({ type, ...payload }), emitText: (channel, payload) => events.push({ channel, ...payload }) },
        getRunId: () => 'run-1',
        appendRecord: rec => records.push(rec),
        workspace: { id: 'ws-1', name: 'ws1', path: WS },
        emitNotice: (code, message, level) => { events.push({ type: 'agent-notice', code, message, level }); records.push({ type: 'notice', code, message, level }); }
    });
    return { em, events, records };
}

describe('M2-S1: approval card fields are cleaned and bounded; outside-workspace is explicit', () => {
    test('command view clips command/cwd/ids/reason and marks cwd outside the workspace', () => {
        const { bridge } = bridgeWith();
        const view = bridge.buildCommandView({
            itemId: 'i'.repeat(300), command: 'x'.repeat(5000), cwd: 'C:\\Windows\\System32',
            threadId: 't'.repeat(300), turnId: 'u'.repeat(300), reason: 'r'.repeat(400)
        });
        expect(view.target.command.length).toBe(4000);
        expect(view.target.cwd.length).toBeLessThanOrEqual(1000);
        expect(view.target.cwdRelative).toBe('');
        expect(view.target.outsideWorkspace).toBe(true);
        expect(view.itemId.length).toBe(200);
        expect(view.threadId.length).toBe(200);
        expect(view.turnId.length).toBe(200);
        expect(view.reason.length).toBe(300);
    });

    test('command view keeps a normal workspace cwd as relative (no regression)', () => {
        const { bridge } = bridgeWith();
        const view = bridge.buildCommandView({ itemId: 'c1', command: 'npm test', cwd: path.join(WS, 'sub') });
        expect(view.target.cwdRelative).toBe('sub');
        expect(view.target.outsideWorkspace).toBeUndefined();
    });

    test('fileChange view never puts an absolute outside path into relativePath', () => {
        const { bridge } = bridgeWith();
        const outside = path.join(path.dirname(WS), 'elsewhere', 'evil.txt');
        const view = bridge.buildFileChangeView({ itemId: 'fc1' }, { changes: [{ path: outside, kind: { type: 'update' }, diff: '+x' }] });
        expect(view.target.relativePath).toBe('');
        expect(view.target.outsideWorkspace).toBe(true);
        expect(view.target.absolutePath).toBe(outside);
    });

    // M3-S2: the impact sentence must say "工作区外" for an outside path too.
    test('fileChange impact says 工作区外 (never 工作区内/工作区文件) for an outside path', () => {
        const { bridge } = bridgeWith();
        const outside = path.join(path.dirname(WS), 'elsewhere', 'evil.txt');
        const view = bridge.buildFileChangeView({ itemId: 'fc1' }, { changes: [{ path: outside, kind: { type: 'update' }, diff: '+x' }] });
        expect(view.impact).toContain('工作区外');
        expect(view.impact).not.toContain('工作区内');
        expect(view.impact).not.toContain('工作区文件');
        expect(view.impact).toContain(outside);
        // Inside path keeps the original wording.
        const inside = bridge.buildFileChangeView({ itemId: 'fc2' }, { changes: [{ path: path.join(WS, 'a.txt'), kind: { type: 'update' }, diff: '+x' }] });
        expect(inside.impact).toContain('将修改工作区文件');
    });

    test('eventMap command target marks an outside cwd instead of claiming the workspace root', () => {
        const { em, events } = makeEventMap();
        em.handleNotification('item/started', { item: { id: 'c1', type: 'commandExecution', command: 'x', cwd: 'C:\\Windows\\System32' } });
        const call = events.find(e => e.type === 'agent-tool-call');
        expect(call.target.cwdRelative).toBe('');
        expect(call.target.outsideWorkspace).toBe(true);
    });
});

describe('M2-S3: cancelRun does not treat an empty requestId as "all chats"', () => {
    test('cancelRun(undefined) / cancelRun("") are no-ops; a matching id still cancels only its own', async () => {
        const broker = new ApprovalBroker({ makeId: (() => { let i = 0; return () => 'b-' + (++i); })() });
        const one = broker.open({ requestId: 'req-a', callId: 'c1' });
        const two = broker.open({ requestId: 'req-b', callId: 'c2' });
        expect(broker.cancelRun(undefined)).toBe(0);
        expect(broker.cancelRun('')).toBe(0);
        expect(broker.pending.size).toBe(2);
        expect(broker.cancelRun('req-a')).toBe(1);
        expect(broker.pending.size).toBe(1);
        await expect(one.promise).rejects.toMatchObject({ name: 'AbortError' });
        broker.resolve({ requestId: 'req-b', approvalId: two.approvalId, decision: 'allow_once' });
        expect(await two.promise).toBe('allow_once');
    });
});

describe('M2-S4: approvalBridge refuses approvals once the run is inactive', () => {
    test('inactive run → decline + notice, never opens a broker card', async () => {
        const { bridge, broker, events } = bridgeWith({ isRunActive: () => false });
        const result = await bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c1', command: 'ls', cwd: WS });
        expect(result).toEqual({ decision: 'decline' });
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
        expect(events.some(e => e.code === 'external_approval_inactive')).toBe(true);
        expect(broker.pending.size).toBe(0);
    });

    test('active run still opens the normal card', async () => {
        const { bridge, broker, events } = bridgeWith({ isRunActive: () => true });
        const pending = bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c2', command: 'ls', cwd: WS });
        await new Promise(resolve => setTimeout(resolve, 0));
        const req = events.find(e => e.type === 'agent-approval-request');
        expect(req).toBeTruthy();
        broker.resolve({ requestId: 'req-1', approvalId: req.approvalId, decision: 'allow_once' });
        expect(await pending).toEqual({ decision: 'accept' });
    });
});

describe('M2-S5 / D1: item/completed is gated by item type (no fake tool results)', () => {
    test('reasoning / userMessage / unknown item/completed never emit agent-tool-result', () => {
        const { em, events, records } = makeEventMap();
        em.handleNotification('item/completed', { item: { id: 'r1', type: 'reasoning', text: 'think' } });
        em.handleNotification('item/completed', { item: { id: 'u1', type: 'userMessage', text: 'hi' } });
        em.handleNotification('item/completed', { item: { id: 'x1', type: 'mysteryThing', text: '??' } });
        expect(events.filter(e => e.type === 'agent-tool-result')).toHaveLength(0);
        expect(records.filter(r => r.type === 'tool-result')).toHaveLength(0);
        expect(records.some(r => r.type === 'notice' && r.code === 'external_unknown_item')).toBe(true);
    });

    test('unknown item/started does not bump toolCallCount', () => {
        const { em } = makeEventMap();
        em.handleNotification('item/started', { item: { id: 'u1', type: 'mysteryThing' } });
        expect(em.state.toolCallCount).toBe(0);
    });
});

describe('D3: usage baseline is the thread-absolute total, not the previous delta', () => {
    test('eventMap records usageAbsolute from tokenUsage.total (unchanged by baseline subtraction)', () => {
        const h = makeEventMap();
        h.em.handleNotification('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 140, outputTokens: 50, totalTokens: 190 } } });
        expect(h.em.state.usageAbsolute).toEqual({ inputTokens: 140, outputTokens: 50, totalTokens: 190 });
    });

    test('findPreviousUsageBaseline prefers usageAbsolute over the delta usageTotal', () => {
        const { findPreviousUsageBaseline } = require('../../src/js/main/agent/external/run');
        const runStore = {
            listRuns: () => [{ runId: 'run-1' }],
            getRunInfo: () => ({
                header: { backend: 'codex-cli', workspace: { id: 'ws-1' }, external: { threadId: 'thr-1' } },
                end: {
                    usageTotal: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
                    usageAbsolute: { inputTokens: 140, outputTokens: 50, totalTokens: 190 }
                }
            })
        };
        expect(findPreviousUsageBaseline('chat-1', 'ws-1', runStore)).toEqual({ inputTokens: 140, outputTokens: 50, totalTokens: 190 });
    });
});

describe('D4: AC-15 placeholders/copy', () => {
    test('chat.js always renders the token placeholder (— tokens) when no usage exists', () => {
        const fs = require('node:fs');
        const source = fs.readFileSync(path.join(__dirname, '../../src/js/chat.js'), 'utf8');
        expect(source).toContain('parts.push(`${tokens} tokens`)');
    });
});

// M3-S1: deny feedback is free text; control chars / bidi controls must never
// reach feedbackPreview or the permission_denied error line.
describe('M3-S1: deny feedback is sanitized (control chars, newlines, bidi controls)', () => {
    test('sanitizeFeedback strips C0 controls, newlines, U+2028/2029 and bidi controls, collapsing whitespace', () => {
        const { sanitizeFeedback } = require('../../src/js/main/agent/approvals');
        const dirty = 'a\u0000b\nc\u202ed\u2066e\u2028f\tg';
        const clean = sanitizeFeedback(dirty);
        expect(clean).toBe('a b c d e f g');
        expect(clean).not.toMatch(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
    });

    test('resolve() stores the sanitized feedback and emits a clean feedbackPreview', async () => {
        const events = [];
        const broker = new ApprovalBroker({ makeId: () => 'a1' });
        const opened = broker.open({ requestId: 'req-1', callId: 'c1', emit: (channel, data) => events.push({ channel, data }) });
        const result = broker.resolve({
            requestId: 'req-1', approvalId: 'a1', decision: 'deny',
            feedback: '  第一行\n第二行\u202e反向\u0000  '
        });
        expect(result).toEqual({ ok: true });
        expect(opened.getFeedback()).toBe('第一行 第二行 反向');
        expect(opened.getFeedback()).not.toMatch(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
        await opened.promise;
        const resolved = events.find(e => e.channel === 'agent-approval-resolved').data;
        expect(resolved.feedbackPreview).toBe('第一行 第二行 反向');
        expect(resolved.feedbackPreview).not.toMatch(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
    });

    test('feedback with only control characters becomes empty (no feedbackPreview emitted)', async () => {
        const events = [];
        const broker = new ApprovalBroker({ makeId: () => 'a2' });
        const opened = broker.open({ requestId: 'req-1', callId: 'c1', emit: (channel, data) => events.push({ channel, data }) });
        expect(broker.resolve({ requestId: 'req-1', approvalId: 'a2', decision: 'deny', feedback: '\u0000\n\u202e' })).toEqual({ ok: true });
        await opened.promise;
        expect(opened.getFeedback()).toBe('');
        const resolved = events.find(e => e.channel === 'agent-approval-resolved').data;
        expect(resolved).not.toHaveProperty('feedbackPreview');
    });
});
