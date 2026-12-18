// v2.2 M1 test fixture: a fake Codex app-server speaking JSONL JSON-RPC over
// stdio. It never talks to a real model and never touches the network.
//
// Usage: node fake-codex-app-server.cjs [scenario]
// Scenarios: happy (default), slow, crash, hang, no-turn-end, bad-lines,
//            fail-init, hang-init, command-tool, approval-command, approval-file,
//            approval-incomplete, approval-orphan, unknown-notification.
// Env:
//   FAKE_CODEX_LOG   append every received method + env keys as JSON lines
//   FAKE_CODEX_DELAY per-delta delay in ms (slow scenario)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const scenario = process.argv[2] || process.env.FAKE_CODEX_SCENARIO || 'happy';
const logPath = process.env.FAKE_CODEX_LOG || '';
const deltaDelay = Number(process.env.FAKE_CODEX_DELAY) > 0 ? Number(process.env.FAKE_CODEX_DELAY) : 0;

function log(entry) {
    if (!logPath) return;
    try { fs.appendFileSync(logPath, JSON.stringify(entry) + '\n', 'utf8'); } catch (_) { /* ignore */ }
}

// Log env keys once (never values) so tests can assert no secrets leak in.
log({ kind: 'env', keys: Object.keys(process.env).sort(), cwd: process.cwd(), argv: process.argv.slice(2) });

const send = message => { try { process.stdout.write(JSON.stringify(message) + '\n'); } catch (_) { /* ignore */ } };
const reply = (id, result) => send({ id, result });
const notify = (method, params) => send({ method, params });

let threadId = 'thr_fake_1';
let turnCount = 0;
let lastCwd = process.cwd();
const pendingApprovals = new Map(); // jsonrpc id -> callback(decision)

function pushTextAndComplete(threadIdValue, turnIdValue, text) {
    const deltas = String(text || 'Hello from fake Codex').match(/.{1,6}/g) || [String(text || 'Hello from fake Codex')];
    let index = 0;
    const push = () => {
        if (index < deltas.length) {
            notify('item/agentMessage/delta', { threadId: threadIdValue, turnId: turnIdValue, itemId: 'item_msg_1', delta: deltas[index] });
            index += 1;
            setTimeout(push, deltaDelay || 5);
            return;
        }
        notify('turn/completed', { threadId: threadIdValue, turn: { id: turnIdValue, status: 'completed' } });
    };
    setTimeout(push, deltaDelay || 5);
}

function handle(message) {
    if (!message || typeof message !== 'object') return;
    const method = typeof message.method === 'string' ? message.method : '';
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    if (hasId && !method) {
        const pending = pendingApprovals.get(message.id);
        if (pending) {
            pendingApprovals.delete(message.id);
            const decision = message.result && message.result.decision ? message.result.decision : (message.error ? 'error' : '');
            log({ kind: 'approval-response', id: message.id, decision, frame: message });
            pending(decision);
        }
        return;
    }
    if (hasId) log({ kind: 'request', method, params: message.params });
    if (!hasId) { log({ kind: 'notification', method }); return; }

    if (method === 'initialize') {
        if (scenario === 'fail-init') {
            send({ id: message.id, error: { code: -32600, message: 'initialize rejected by fake' } });
            return;
        }
        if (scenario === 'hang-init') return; // never replies to initialize
        reply(message.id, { userAgent: 'fake-codex/0.147.0', platformOs: process.platform, codexHome: '/fake/codex-home' });
        return;
    }
    if (method === 'thread/start') {
        threadId = 'thr_fake_' + (turnCount + 1);
        lastCwd = (message.params && message.params.cwd) || lastCwd;
        notify('thread/started', { thread: { id: threadId } });
        reply(message.id, { thread: { id: threadId }, model: 'fake-model', cwd: lastCwd });
        return;
    }
    if (method === 'thread/resume') {
        threadId = (message.params && message.params.threadId) || threadId;
        lastCwd = (message.params && message.params.cwd) || lastCwd;
        notify('thread/started', { thread: { id: threadId } });
        reply(message.id, { thread: { id: threadId }, model: 'fake-model', cwd: lastCwd });
        return;
    }
    if (method === 'turn/start') {
        turnCount += 1;
        const turnId = 'turn_fake_' + turnCount;
        reply(message.id, { turn: { id: turnId, status: 'inProgress' } });
        notify('turn/started', { threadId, turn: { id: turnId } });
        if (scenario === 'crash') { setTimeout(() => process.exit(3), 20); return; }
        if (scenario === 'hang') return; // never sends anything else
        if (scenario === 'bad-lines') {
            for (let i = 0; i < 30; i += 1) { try { process.stdout.write('not-json-line-' + i + '\n'); } catch (_) { /* ignore */ } }
            return;
        }
        if (scenario === 'unknown-notification') {
            notify('fake/unknownNotification', { foo: 'bar' });
            pushTextAndComplete(threadId, turnId, 'Hello from fake Codex');
            return;
        }
        if (scenario === 'command-tool') {
            const cmdId = 'item_cmd_tool_1';
            const commandItem = { type: 'commandExecution', id: cmdId, command: 'echo hola', cwd: lastCwd, status: 'inProgress', commandActions: [{ type: 'unknown', command: 'echo hola' }] };
            notify('item/started', { threadId, turnId, item: commandItem });
            setTimeout(() => {
                notify('item/completed', { threadId, turnId, item: { ...commandItem, status: 'completed', exitCode: 0, durationMs: 12, aggregatedOutput: 'hola\n' } });
                pushTextAndComplete(threadId, turnId, 'Hello from fake Codex');
            }, 10);
            return;
        }
        if (scenario === 'approval-command') {
            const itemId = 'item_cmd_approval_1';
            const commandItem = { type: 'commandExecution', id: itemId, command: 'echo approved', cwd: lastCwd, status: 'inProgress', commandActions: [{ type: 'unknown', command: 'echo approved' }] };
            notify('item/started', { threadId, turnId, item: commandItem });
            const reqId = 9001;
            pendingApprovals.set(reqId, decision => {
                const accepted = decision === 'accept';
                notify('item/completed', { threadId, turnId, item: { ...commandItem, status: accepted ? 'completed' : 'declined', exitCode: accepted ? 0 : -1, durationMs: 20, aggregatedOutput: accepted ? 'approved\n' : null } });
                pushTextAndComplete(threadId, turnId, 'Hello from fake Codex');
            });
            send({ id: reqId, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId, command: 'echo approved', cwd: lastCwd, reason: '需要运行命令', commandActions: [{ type: 'unknown', command: 'echo approved' }], startedAtMs: Date.now() } });
            return;
        }
        if (scenario === 'approval-file') {
            const itemId = 'item_fc_approval_1';
            const changePath = path.join(lastCwd, 'a.txt');
            const fileChangeItem = { type: 'fileChange', id: itemId, status: 'inProgress', changes: [{ path: changePath, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' }] };
            notify('item/started', { threadId, turnId, item: fileChangeItem });
            const reqId = 9002;
            pendingApprovals.set(reqId, decision => {
                const accepted = decision === 'accept';
                notify('item/completed', { threadId, turnId, item: { ...fileChangeItem, status: accepted ? 'completed' : 'declined' } });
                pushTextAndComplete(threadId, turnId, 'Hello from fake Codex');
            });
            send({ id: reqId, method: 'item/fileChange/requestApproval', params: { threadId, turnId, itemId, reason: '需要修改文件', startedAtMs: Date.now() } });
            return;
        }
        if (scenario === 'approval-incomplete') {
            const reqId = 9003;
            pendingApprovals.set(reqId, () => pushTextAndComplete(threadId, turnId, 'Hello from fake Codex'));
            send({ id: reqId, method: 'item/fileChange/requestApproval', params: { threadId, turnId, itemId: 'missing-item', reason: 'missing detail', startedAtMs: Date.now() } });
            return;
        }
        if (scenario === 'approval-orphan') {
            const itemId = 'item_cmd_orphan_1';
            const commandItem = { type: 'commandExecution', id: itemId, command: 'echo orphan', cwd: lastCwd, status: 'inProgress' };
            notify('item/started', { threadId, turnId, item: commandItem });
            pendingApprovals.set(9004, () => {});
            send({ id: 9004, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId, command: 'echo orphan', cwd: lastCwd } });
            // End the turn without ever answering the pending approval.
            setTimeout(() => notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } }), 30);
            return;
        }
        const deltas = ['Hello', ' from', ' fake', ' Codex'];
        let index = 0;
        const push = () => {
            if (index < deltas.length) {
                notify('item/agentMessage/delta', { threadId, turnId, itemId: 'item_msg_1', delta: deltas[index] });
                index += 1;
                setTimeout(push, deltaDelay || 5);
                return;
            }
            if (scenario === 'no-turn-end') return;
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
        };
        setTimeout(push, deltaDelay || 5);
        return;
    }
    if (method === 'turn/interrupt') {
        reply(message.id, {});
        notify('turn/completed', { threadId, turn: { id: 'turn_fake_' + turnCount, status: 'interrupted' } });
        return;
    }
    send({ id: message.id, error: { code: -32601, message: 'method not found: ' + method } });
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch (_) { continue; }
        try { handle(message); } catch (error) { log({ kind: 'handler-error', error: String(error && error.message || error) }); }
    }
});
process.stdin.on('end', () => process.exit(0));
