// v2.2 M1 test fixture: a fake Codex app-server speaking JSONL JSON-RPC over
// stdio. It never talks to a real model and never touches the network.
//
// Usage: node fake-codex-app-server.cjs [scenario]
// Scenarios: happy (default), slow, crash, hang, no-turn-end.
// Env:
//   FAKE_CODEX_LOG   append every received method + env keys as JSON lines
//   FAKE_CODEX_DELAY per-delta delay in ms (slow scenario)
'use strict';

const fs = require('node:fs');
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

function handle(message) {
    if (!message || typeof message !== 'object') return;
    const method = typeof message.method === 'string' ? message.method : '';
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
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
        notify('thread/started', { thread: { id: threadId } });
        reply(message.id, { thread: { id: threadId }, model: 'fake-model', cwd: (message.params || {}).cwd || '' });
        return;
    }
    if (method === 'thread/resume') {
        threadId = (message.params && message.params.threadId) || threadId;
        notify('thread/started', { thread: { id: threadId } });
        reply(message.id, { thread: { id: threadId }, model: 'fake-model', cwd: (message.params || {}).cwd || '' });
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
