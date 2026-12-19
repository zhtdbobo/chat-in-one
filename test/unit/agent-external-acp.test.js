// v2.3 M5: ACP client / adapter / backend registry / run dispatch tests.
// Uses the fake ACP agent fixture over real child processes; never a real DSH.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const registry = require('../../src/js/main/agent/external/backendRegistry');
const { createAcpClient } = require('../../src/js/main/agent/external/acpClient');
const { createAcpAdapter, textFromContent, riskForKind } = require('../../src/js/main/agent/external/acpAdapter');
const { buildMinimalEnvironment } = require('../../src/js/main/agent/external/processHost');
const { createApprovalBridge } = require('../../src/js/main/agent/external/approvalBridge');

jest.setTimeout(60000);

const fixtureDir = path.resolve(__dirname, '../fixtures');
const fakeAgent = path.join(fixtureDir, 'fake-acp-agent.cjs');
let tmpRoot = null;

function makeFakeExecutable(name = 'fake-acp', scenario = 'happy', extraEnv = {}) {
    if (process.platform === 'win32') {
        const file = path.join(tmpRoot, name + '.cmd');
        const envLines = Object.entries({ FAKE_ACP_SCENARIO: scenario, ...extraEnv })
            .map(([key, value]) => 'set "' + key + '=' + String(value).replace(/"/g, '') + '"\r\n').join('');
        fs.writeFileSync(file, '@echo off\r\n' + envLines + 'node "' + fakeAgent + '" %*\r\n', 'utf8');
        return file;
    }
    const file = path.join(tmpRoot, name);
    const envLines = Object.entries({ FAKE_ACP_SCENARIO: scenario, ...extraEnv })
        .map(([key, value]) => 'export ' + key + '="' + String(value).replace(/"/g, '') + '"\n').join('');
    fs.writeFileSync(file, '#!/bin/sh\n' + envLines + 'exec node "' + fakeAgent + '" "$@"\n', 'utf8');
    fs.chmodSync(file, 0o755);
    return file;
}

function startClient(scenario = 'happy', options = {}) {
    const exe = makeFakeExecutable('fake-acp-' + scenario + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), scenario, options.extraEnv || {});
    return createAcpClient({
        executablePath: exe,
        args: ['--profile', 'acp'],
        cwd: options.cwd || tmpRoot,
        env: buildMinimalEnvironment(),
        backendId: 'dsh-acp',
        onNotification: options.onNotification,
        onServerRequest: options.onServerRequest,
        onBadLine: options.onBadLine
    });
}

beforeAll(() => { tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-acp-')); });
afterAll(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {} });

describe('backendRegistry dsh-acp entry', () => {
    test('declares dsh-acp with ACP protocol, L1 capability facts and readonly only', () => {
        const list = registry.listBackends();
        expect(list.map(b => b.id)).toEqual(['codex-cli', 'dsh-acp']);
        const dsh = list.find(b => b.id === 'dsh-acp');
        expect(dsh).toMatchObject({
            id: 'dsh-acp', name: 'DSH (ACP)', protocol: 'acp', transport: 'stdio-jsonrpc',
            minVersion: '0.3.0-rc.2', level: 'l1'
        });
        expect(dsh.args).toEqual(['--profile', 'acp']);
        expect(dsh.capabilities).toMatchObject({
            structuredEvents: true, approvalBridge: true, reasoningStream: false,
            threadResume: true, tools: true, tokenDelta: false
        });
        expect(dsh.permissionModes).toEqual(['readonly']);
    });

    test('dsh-acp normalizes and maps permissions like codex (no full-auto, standard clamped)', () => {
        expect(registry.normalizeBackendId('dsh-acp')).toBe('dsh-acp');
        expect(registry.isExternalBackend('dsh-acp')).toBe(true);
        expect(registry.mapPermissionMode('dsh-acp', 'readonly')).toEqual({ mode: 'readonly', downgraded: false, unsupportedFullAuto: false });
        expect(registry.mapPermissionMode('dsh-acp', 'full-auto')).toEqual({ mode: 'readonly', downgraded: true, unsupportedFullAuto: true });
        expect(registry.mapPermissionMode('dsh-acp', 'standard')).toEqual({ mode: 'readonly', downgraded: true, unsupportedFullAuto: false, unsupportedMode: 'standard' });
    });

    test('version support is per backend', () => {
        expect(registry.isVersionSupportedFor('dsh-acp', '0.3.0-rc.2')).toBe(true);
        expect(registry.isVersionSupportedFor('dsh-acp', '0.3.1')).toBe(true);
        expect(registry.isVersionSupportedFor('dsh-acp', '0.2.9')).toBe(false);
        expect(registry.isVersionSupportedFor('codex-cli', '0.147.0')).toBe(true);
        expect(registry.isVersionSupportedFor('codex-cli', '0.146.0')).toBe(false);
        expect(registry.isVersionUnverifiedFor('dsh-acp', '0.4.0')).toBe(true);
        expect(registry.isVersionUnverifiedFor('dsh-acp', '0.3.5')).toBe(false);
    });

    test('acpArgsFor returns fixed args; unknown backend is empty', () => {
        expect(registry.acpArgsFor('dsh-acp')).toEqual(['--profile', 'acp']);
        expect(registry.acpArgsFor('nope')).toEqual([]);
    });
});

describe('acpClient over real fake ACP process', () => {
    test('initialize -> authenticate -> session/new -> prompt with updates', async () => {
        const notifications = [];
        const client = startClient('happy', { onNotification: (method, params) => notifications.push({ method, params }) });
        try {
            const init = await client.initialize({ name: 'test', version: '1' });
            expect(init.protocolVersion).toBe(1);
            expect(init.agentInfo.name).toBe('fake-acp-agent');
            await client.authenticate();
            const session = await client.newSession({ cwd: tmpRoot, mcpServers: [] });
            expect(session.sessionId).toBeTruthy();
            expect(session.configOptions).toEqual([]);
            const result = await client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
            expect(result.stopReason).toBe('end_turn');
            expect(notifications.length).toBeGreaterThan(0);
            expect(notifications[0].method).toBe('session/update');
        } finally {
            await client.close(1000);
        }
    });

    test('frames sent to ACP carry jsonrpc 2.0', async () => {
        const logFile = path.join(tmpRoot, 'frames-' + Date.now() + '.jsonl');
        const client = startClient('happy', { extraEnv: { FAKE_ACP_LOG: logFile } });
        try {
            await client.initialize({ name: 'test', version: '1' });
            await client.newSession({ cwd: tmpRoot });
            const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
            const received = lines.filter(entry => entry.kind === 'received').map(entry => entry.message);
            expect(received.length).toBeGreaterThan(0);
            for (const message of received) expect(message.jsonrpc).toBe('2.0');
        } finally {
            await client.close(1000);
        }
    });

    test('crash scenario rejects the pending prompt (no hang)', async () => {
        const client = startClient('crash');
        try {
            await client.initialize({ name: 'test', version: '1' });
            const session = await client.newSession({ cwd: tmpRoot });
            await expect(client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'hi' }] })).rejects.toBeTruthy();
        } finally {
            await client.close(1000);
        }
    });

    test('cancel sends session/cancel notification; closeSession best-effort', async () => {
        const logFile = path.join(tmpRoot, 'cancel-' + Date.now() + '.jsonl');
        const client = startClient('hang', { extraEnv: { FAKE_ACP_LOG: logFile } });
        try {
            await client.initialize({ name: 'test', version: '1' });
            const session = await client.newSession({ cwd: tmpRoot });
            await client.cancel(session.sessionId);
            const promptPromise = client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: 'hi' }] });
            promptPromise.catch(() => {});
            await new Promise(resolve => setTimeout(resolve, 150));
            await client.cancel(session.sessionId);
            await new Promise(resolve => setTimeout(resolve, 150));
            const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
            const cancels = lines.filter(entry => entry.kind === 'received' && entry.message.method === 'session/cancel');
            expect(cancels.length).toBeGreaterThanOrEqual(1);
        } finally {
            await client.close(1000);
        }
    });
});

describe('acpAdapter event mapping', () => {
    function makeAdapter(extra = {}) {
        const events = [];
        const records = [];
        const notices = [];
        const emitter = {
            emit: (type, payload) => events.push({ type, payload }),
            emitText: (channel, payload) => events.push({ type: channel, payload })
        };
        const adapter = createAcpAdapter({
            emitter,
            requestId: 'req-1',
            workspace: { id: 'ws-1', name: 'ws', path: 'C:\\ws' },
            getRunId: () => 'run-1',
            getPermissionMode: () => extra.permissionMode || 'readonly',
            isRunActive: () => extra.isRunActive !== false,
            appendRecord: record => records.push(record),
            emitNotice: (code, message, level) => notices.push({ code, message, level }),
            broker: extra.broker
        });
        return { adapter, events, records, notices };
    }

    test('message/thought chunks map to stream-chunk; text accumulates', () => {
        const { adapter, events } = makeAdapter();
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } } });
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think' } } });
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } } });
        expect(adapter.state.assistantText).toBe('hello world');
        expect(adapter.state.reasoningText).toBe('think');
        const chunks = events.filter(e => e.type === 'stream-chunk');
        expect(chunks.map(c => c.payload.content || c.payload.reasoning_content)).toEqual(['hello ', 'think', 'world']);
        expect(events.some(e => e.type === 'agent-step-start')).toBe(true);
    });

    test('tool_call / tool_call_update map to tool card events and records', () => {
        const { adapter, events, records } = makeAdapter();
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run', kind: 'other', status: 'in_progress', rawInput: { command: 'echo hi' } } });
        const call = events.find(e => e.type === 'agent-tool-call');
        expect(call.payload).toMatchObject({ callId: 't1', tool: 'acp:tool', source: 'external', title: 'Run' });
        expect(call.payload.target.operation).toBe('command');
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi' } }] } });
        const result = events.find(e => e.type === 'agent-tool-result');
        expect(result.payload).toMatchObject({ callId: 't1', status: 'ok', outputPreview: 'hi' });
        expect(records.some(r => r.type === 'tool-result' && r.callId === 't1')).toBe(true);
    });

    test('usage_update maps to usageTotal/usageAbsolute', () => {
        const { adapter } = makeAdapter();
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'usage_update', used: 500, size: 100000 } });
        expect(adapter.state.usageTotal.total_tokens).toBe(500);
        expect(adapter.state.usageAbsolute.context_size).toBe(100000);
    });

    test('unknown sessionUpdate only notifies once', () => {
        const { adapter, notices } = makeAdapter();
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'weird_new' } });
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'weird_new' } });
        expect(notices.filter(n => n.code === 'external_unknown_update').length).toBe(1);
    });

    test('handlePromptResult records stopReason and settled flag', () => {
        const { adapter } = makeAdapter();
        let settled = null;
        const { adapter: adapter2 } = makeAdapter();
        expect(adapter.handlePromptResult({ stopReason: 'end_turn' })).toBe('end_turn');
        expect(adapter.state.promptSettled).toBe(true);
        expect(adapter.state.stopReason).toBe('end_turn');
        expect(adapter2.handlePromptResult({ stopReason: 'cancelled' })).toBe('cancelled');
        expect(adapter2.state.cancelled).toBe(true);
        expect(settled).toBe(null);
    });

    test('request_permission in readonly auto-rejects without opening a card', async () => {
        const { adapter, events, notices } = makeAdapter({ permissionMode: 'readonly' });
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Write', kind: 'edit', status: 'in_progress', rawInput: { path: 'C:\\ws\\a.txt' } } });
        const response = await adapter.handlePermissionRequest({
            sessionId: 's1', toolCall: { toolCallId: 't1' },
            options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }]
        });
        expect(response).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } });
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
        expect(notices.some(n => n.code === 'external_approval_readonly_denied')).toBe(true);
    });

    test('request_permission without allow_once option fails closed', async () => {
        const { adapter, events } = makeAdapter({ permissionMode: 'standard' });
        const response = await adapter.handlePermissionRequest({
            sessionId: 's1', toolCall: { toolCallId: 't1' },
            options: [{ optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }]
        });
        expect(response.outcome.outcome).toBe('selected');
        expect(response.outcome.optionId).toBe('reject-once');
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
    });

    test('request_permission in standard opens a card, maps allow_once and deny', async () => {
        const decisions = [];
        const broker = {
            open: options => {
                const approvalId = 'ap-' + (decisions.length + 1);
                let resolve, reject;
                const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
                decisions.push({ approvalId, options, resolve, reject });
                return { approvalId, promise };
            }
        };
        const { adapter, events, records } = makeAdapter({ permissionMode: 'standard', broker });
        adapter.handleUpdate('session/update', { update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit file', kind: 'edit', status: 'in_progress', rawInput: { path: 'C:\\ws\\a.txt' } } });
        const params = {
            sessionId: 's1', toolCall: { toolCallId: 't1' },
            options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }]
        };
        const pending = adapter.handlePermissionRequest(params);
        await new Promise(resolve => setTimeout(resolve, 10));
        const approval = events.find(e => e.type === 'agent-approval-request');
        expect(approval.payload).toMatchObject({ tool: 'acp:tool', source: 'external', risk: 'write' });
        expect(approval.payload.target.relativePath).toBe('a.txt');
        decisions[0].resolve('allow_once');
        const response = await pending;
        expect(response).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } });
        expect(records.some(r => r.type === 'approval-decision' && r.decision === 'allow_once')).toBe(true);

        const pending2 = adapter.handlePermissionRequest(params);
        await new Promise(resolve => setTimeout(resolve, 10));
        decisions[1].resolve('deny');
        expect(await pending2).toEqual({ outcome: { outcome: 'selected', optionId: 'reject-once' } });
    });

    test('request_permission after the run ended is auto-rejected', async () => {
        const { adapter, events } = makeAdapter({ permissionMode: 'standard', isRunActive: false });
        const response = await adapter.handlePermissionRequest({
            sessionId: 's1', toolCall: { toolCallId: 't1' },
            options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }]
        });
        expect(response.outcome.optionId).toBe('reject-once');
        expect(events.some(e => e.type === 'agent-approval-request')).toBe(false);
    });

    test('textFromContent / riskForKind helpers', () => {
        expect(textFromContent({ type: 'text', text: 'abc' })).toBe('abc');
        expect(textFromContent([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])).toBe('ab');
        expect(textFromContent({ type: 'content', content: { type: 'text', text: 'x' } })).toBe('x');
        expect(riskForKind('execute', 'x', {})).toBe('command');
        expect(riskForKind('edit', 'x', {})).toBe('write');
        expect(riskForKind('fetch', 'x', {})).toBe('network');
        expect(riskForKind('other', '执行命令', { command: 'ls' })).toBe('command');
        expect(riskForKind('other', 'unknown', {})).toBe('unknown');
    });
});
