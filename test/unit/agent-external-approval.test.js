// v2.2 M2: external approvalBridge unit tests.
// Covers command / fileChange approvals, itemId association (2s fail-closed),
// concurrency, cancel and fail-closed unsupported server requests.
'use strict';

const path = require('node:path');
const { createApprovalBridge } = require('../../src/js/main/agent/external/approvalBridge');
const { ApprovalBroker } = require('../../src/js/main/agent/approvals');
const { createEventMap } = require('../../src/js/main/agent/external/eventMap');

const WS = path.resolve('C:\\Users\\test\\ws');

function setup(options = {}) {
    const events = [];
    const records = [];
    const broker = new ApprovalBroker({ makeId: (() => { let i = 0; return () => 'approval-' + (++i); })() });
    const itemCache = options.itemCache || new Map();
    const bridge = createApprovalBridge({
        broker,
        emitter: { emit: (type, payload) => events.push({ type, ...payload }) },
        appendRecord: rec => records.push(rec),
        getRunId: () => 'run-1',
        getPermissionMode: () => options.permissionMode || 'standard',
        requestId: 'req-1',
        workspace: { id: 'ws-1', name: 'ws1', path: WS },
        itemCache,
        emitNotice: (code, message, level) => events.push({ type: 'agent-notice', code, message, level }),
        incompleteWaitMs: options.incompleteWaitMs != null ? options.incompleteWaitMs : 50,
        onDecision: options.onDecision
    });
    return { bridge, broker, events, records, itemCache };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('approvalBridge: command approval', () => {
    test('allow_once → {decision:"accept"} with a full agent-approval-request event', async () => {
        const { bridge, broker, events, records } = setup();
        const pending = bridge.handleServerRequest('item/commandExecution/requestApproval', {
            threadId: 'thr-1', turnId: 'turn-1', itemId: 'cmd-1', command: 'npm test', cwd: WS,
            reason: '需要运行测试', commandActions: [{ type: 'unknown', command: 'npm test' }]
        });
        await flush();
        const request = events.find(e => e.type === 'agent-approval-request');
        expect(request).toBeTruthy();
        expect(request).toMatchObject({
            source: 'external', risk: 'command', title: '执行命令', callId: 'cmd-1',
            reason: '需要运行测试', external: { itemId: 'cmd-1', threadId: 'thr-1', turnId: 'turn-1' }
        });
        expect(request.commandActions).toEqual([{ type: 'unknown', command: 'npm test' }]);
        expect(request.target).toMatchObject({ command: 'npm test', cwdRelative: '.', operation: 'command' });
        expect(request.approvalId).toBeTruthy();
        expect(records.some(r => r.type === 'approval-request' && r.approvalId === request.approvalId)).toBe(true);

        const result = await (async () => {
            broker.resolve({ requestId: 'req-1', approvalId: request.approvalId, decision: 'allow_once' });
            return pending;
        })();
        expect(result).toEqual({ decision: 'accept' });
        expect(records.some(r => r.type === 'approval-decision' && r.decision === 'allow_once' && r.by === 'user')).toBe(true);
        expect(events.some(e => e.type === 'agent-approval-resolved' && e.decision === 'allow_once')).toBe(true);
        // Never sends a session-wide/policy-amendment decision anywhere.
        expect(JSON.stringify(events) + JSON.stringify(records)).not.toMatch(/acceptForSession|acceptWithExecpolicyAmendment|applyNetworkPolicyAmendment/);
    });

    test('deny → {decision:"decline"}', async () => {
        const { bridge, broker, events } = setup();
        const pending = bridge.handleServerRequest('item/commandExecution/requestApproval', {
            threadId: 'thr-1', turnId: 'turn-1', itemId: 'cmd-2', command: 'rm -rf x', cwd: WS
        });
        await flush();
        const request = events.find(e => e.type === 'agent-approval-request');
        broker.resolve({ requestId: 'req-1', approvalId: request.approvalId, decision: 'deny' });
        expect(await pending).toEqual({ decision: 'decline' });
    });

    test('cancelRun while pending → {decision:"cancel"} and a cancelled record', async () => {
        const { bridge, broker, records } = setup();
        const pending = bridge.handleServerRequest('item/commandExecution/requestApproval', {
            threadId: 'thr-1', turnId: 'turn-1', itemId: 'cmd-3', command: 'sleep 60', cwd: WS
        });
        await flush();
        broker.cancelRun('req-1');
        expect(await pending).toEqual({ decision: 'cancel' });
        expect(records.some(r => r.type === 'approval-decision' && r.decision === 'cancelled' && r.by === 'run')).toBe(true);
    });

    test('concurrent approvals resolve independently by approvalId', async () => {
        const { bridge, broker, events } = setup();
        const p1 = bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c-a', command: 'a', cwd: WS });
        const p2 = bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c-b', command: 'b', cwd: WS });
        await flush();
        const requests = events.filter(e => e.type === 'agent-approval-request');
        expect(requests).toHaveLength(2);
        expect(requests[0].approvalId).not.toBe(requests[1].approvalId);
        const [one, two] = requests;
        broker.resolve({ requestId: 'req-1', approvalId: two.approvalId, decision: 'deny' });
        expect(await p2).toEqual({ decision: 'decline' });
        let settled = false; p1.then(() => { settled = true; });
        await flush();
        expect(settled).toBe(false);
        broker.resolve({ requestId: 'req-1', approvalId: one.approvalId, decision: 'allow_once' });
        expect(await p1).toEqual({ decision: 'accept' });
    });
});

describe('approvalBridge: fileChange approval + itemCache', () => {
    test('fileChange approval uses the cached item changes for path/operation/diff', async () => {
        const events = [];
        const records = [];
        const map = new Map();
        const em = createEventMap({
            emitter: { emit: (t, p) => events.push({ type: t, ...p }), emitText: () => {} },
            getRunId: () => 'run-1', appendRecord: r => records.push(r),
            workspace: { id: 'ws-1', name: 'ws1', path: WS }, emitNotice: () => {}
        });
        em.handleNotification('item/started', { item: {
            id: 'fc-1', type: 'fileChange', status: 'inProgress',
            changes: [{ path: path.join(WS, 'src', 'a.js'), kind: { type: 'update' }, diff: '+new\n-old' }]
        } });
        const { bridge, broker, events: bridgeEvents } = setup({ itemCache: em.getItemCache() });
        const pending = bridge.handleServerRequest('item/fileChange/requestApproval', { itemId: 'fc-1', threadId: 'thr', turnId: 'turn' });
        await flush();
        const request = bridgeEvents.find(e => e.type === 'agent-approval-request');
        expect(request).toBeTruthy();
        expect(request.tool).toBe('codex:fileChange');
        expect(request.risk).toBe('write');
        expect(request.target.relativePath).toBe(path.join('src', 'a.js'));
        expect(request.target.operation).toBe('edit');
        expect(request.diff.additions).toBe(1);
        expect(request.diff.deletions).toBe(1);
        broker.resolve({ requestId: 'req-1', approvalId: request.approvalId, decision: 'allow_once' });
        expect(await pending).toEqual({ decision: 'accept' });
    });

    test('fileChange without item detail after the wait is fail-closed decline + notice (no card)', async () => {
        const { bridge, events } = setup({ incompleteWaitMs: 30 });
        const result = await bridge.handleServerRequest('item/fileChange/requestApproval', { itemId: 'missing-fc' });
        expect(result).toEqual({ decision: 'decline' });
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
        expect(events.some(e => e.code === 'external_approval_incomplete')).toBe(true);
    });
});

describe('approvalBridge: fail-closed + readonly', () => {
    test('unsupported server requests get a JSON-RPC error and a notice (never hang)', async () => {
        for (const method of ['item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request', 'item/tool/call']) {
            const { bridge, events } = setup();
            const result = await bridge.handleServerRequest(method, {});
            expect(result).toEqual({ error: { code: -32601, message: expect.stringContaining(method) } });
            expect(events.some(e => e.code === 'external_approval_unsupported')).toBe(true);
        }
    });

    test('readonly grade auto-declines any unexpected approval request without a card', async () => {
        const { bridge, events } = setup({ permissionMode: 'readonly' });
        const result = await bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c1', command: 'x', cwd: WS });
        expect(result).toEqual({ decision: 'decline' });
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
        expect(events.some(e => e.code === 'external_approval_readonly_denied')).toBe(true);
    });

    test('command approval without a command is fail-closed decline + notice', async () => {
        const { bridge, events } = setup();
        const result = await bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c1' });
        expect(result).toEqual({ decision: 'decline' });
        expect(events.some(e => e.code === 'external_approval_incomplete')).toBe(true);
    });

    test('the emitted approval request never carries the raw JSON-RPC request id', async () => {
        const { bridge, events, broker } = setup();
        const pending = bridge.handleServerRequest('item/commandExecution/requestApproval', { itemId: 'c9', command: 'ls', cwd: WS });
        await flush();
        const request = events.find(e => e.type === 'agent-approval-request');
        expect(request).not.toHaveProperty('jsonRpcId');
        expect(request).not.toHaveProperty('id');
        broker.resolve({ requestId: 'req-1', approvalId: request.approvalId, decision: 'deny' });
        await pending;
    });
});
