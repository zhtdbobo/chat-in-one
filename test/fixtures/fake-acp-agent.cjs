#!/usr/bin/env node
// v2.3 M5: fake ACP agent over stdio JSONL JSON-RPC. Used by unit tests to
// exercise acpClient / acpAdapter / run.js dispatch without a real DSH install.
// Scenarios (argv[2] or FAKE_ACP_SCENARIO):
//   happy        - initialize / session/new / prompt: thought chunk, message
//                  chunk, tool_call + tool_call_update, usage_update, end_turn
//   permission   - emits a tool_call, then session/request_permission
//                  (allow_once/reject_once), waits for the client response,
//                  then tool_call_update completed and ends
//   permission-no-allow - request_permission without an allow_once option
//   crash        - exits(3) right after session/prompt starts
//   hang         - never responds to session/prompt
'use strict';

// `--version` probe (probe.js runs `--version` before spawning the ACP agent).
if (process.argv.includes('--version')) {
    process.stdout.write((process.env.FAKE_ACP_VERSION || '0.3.0-rc.2') + '\n');
    process.exit(0);
}
const scenario = process.env.FAKE_ACP_SCENARIO || process.argv[2] || 'happy';
const logFile = process.env.FAKE_ACP_LOG || '';
const fs = require('node:fs');

function log(entry) {
    if (!logFile) return;
    try { fs.appendFileSync(logFile, JSON.stringify(entry) + '\n', 'utf8'); } catch (_) { /* ignore */ }
}

let buffer = '';
let nextRequestId = 1000;
const pendingClientRequests = new Map();
const sessions = new Map();

function send(message) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}

function request(method, params) {
    const id = nextRequestId++;
    return new Promise(resolve => {
        pendingClientRequests.set(id, resolve);
        send({ id, method, params });
    });
}

function respond(id, result) { send({ id, result }); }
function respondError(id, code, message) { send({ id, error: { code, message } }); }
function update(sessionId, payload) { send({ method: 'session/update', params: { sessionId, update: payload } }); }

async function runPrompt(sessionId, params) {
    if (scenario === 'hang') return;
    if (scenario === 'crash') { setTimeout(() => process.exit(3), 30); return; }
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking...' } });
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ACP ' } });
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } });
    if (scenario === 'happy' || scenario === 'permission' || scenario === 'permission-no-allow') {
        update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'tool_1', title: 'Run a command', kind: 'other', status: 'in_progress', rawInput: { command: 'echo hi' } });
        if (scenario === 'permission' || scenario === 'permission-no-allow') {
            const options = scenario === 'permission'
                ? [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }]
                : [{ optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }];
            const response = await request('session/request_permission', {
                sessionId,
                toolCall: { toolCallId: 'tool_1' },
                options
            });
            log({ kind: 'permission-response', response });
        }
        update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'tool_1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'hi' } }] });
    }
    update(sessionId, { sessionUpdate: 'usage_update', used: 120, size: 100000 });
    respond(pendingPromptId, { stopReason: 'end_turn' });
}

let pendingPromptId = null;

process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch (_) { continue; }
        log({ kind: 'received', message });
        if (message.id != null && pendingClientRequests.has(message.id)) {
            const resolve = pendingClientRequests.get(message.id);
            pendingClientRequests.delete(message.id);
            resolve(message.result || message.error || null);
            continue;
        }
        if (message.method == null) continue;
        const params = message.params && typeof message.params === 'object' ? message.params : {};
        switch (message.method) {
            case 'initialize':
                respond(message.id, {
                    protocolVersion: 1,
                    agentInfo: { name: 'fake-acp-agent', version: '0.0.1' },
                    agentCapabilities: { promptCapabilities: { image: false, audio: false }, sessionCapabilities: { close: {}, list: {}, resume: {} } },
                    authMethods: []
                });
                break;
            case 'authenticate':
                respond(message.id, {});
                break;
            case 'session/new': {
                const sessionId = 'sess_' + Date.now();
                sessions.set(sessionId, { cwd: params.cwd });
                log({ kind: 'env', keys: Object.keys(process.env).sort(), cwd: process.cwd() });
                respond(message.id, { sessionId, configOptions: [] });
                break;
            }
            case 'session/resume': {
                const sessionId = String(params.sessionId || 'sess_resumed');
                sessions.set(sessionId, { cwd: params.cwd });
                respond(message.id, { sessionId, configOptions: [] });
                break;
            }
            case 'session/prompt': {
                pendingPromptId = message.id;
                const sessionId = String(params.sessionId || '');
                runPrompt(sessionId, params).catch(() => {});
                break;
            }
            case 'session/cancel':
                send({ method: 'session/cancelled', params: { sessionId: params.sessionId } });
                break;
            case 'session/close':
                sessions.delete(String(params.sessionId || ''));
                respond(message.id, {});
                break;
            default:
                if (message.id != null) respondError(message.id, -32601, 'unknown method ' + message.method);
        }
    }
});
process.stdin.on('end', () => { setTimeout(() => process.exit(0), 20); });
