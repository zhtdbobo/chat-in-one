// v2.4 B: real handleAgentRequest + loopback model server delegation flows.
// Covers: allow -> child run -> parent continues; deny -> no child; full-auto
// parent tightens child to standard; readonly parent tightens standard request
// to readonly and child writes are denied without approval; mode full-auto from
// a non-full-auto parent -> invalid_arguments.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

jest.mock('electron', () => ({
    app: { getPath: jest.fn(() => require('node:os').tmpdir()) },
    safeStorage: { isEncryptionAvailable: jest.fn(() => false) }
}));

jest.mock('../../src/js/main/store', () => ({
    resolveStoredProvider: jest.fn(),
    getAgentSettings: jest.fn(),
    getStore: jest.fn(),
    DEFAULT_AGENT_SETTINGS: { maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000, toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false }
}));

const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest, getActiveAgentRunCount } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore, getDefaultRunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const manager = require('../../src/js/main/agent/subagents/manager');

jest.setTimeout(30000);

let baseDir, workspaceDir, runsDir, server, endpoint;
let requests;
let script;

const workspace = () => ({ id: 'ws-1', name: 'ws', path: workspaceDir });

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (error) { reject(error); } });
        req.on('error', reject);
    });
}
function messageText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
    if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
    return '';
}
function jsonReply(res, message) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        choices: [{ message, finish_reason: (message.tool_calls && message.tool_calls.length) ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'agent-model'
    }));
}

function settingsWith(subagents) {
    return {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        subagents: {
            enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60,
            ...(subagents || {})
        }
    };
}

function makePayload(extra = {}) {
    return {
        requestId: 'req-sa-1', chatId: 'chat-sa', providerId: 'prov-1', modelName: 'agent-model',
        systemPrompt: 'PARENT-SYSTEM', messages: [{ role: 'user', content: 'parent task' }],
        enableThinking: false, mode: 'agent', workspaceId: 'ws-1',
        agent: { maxSteps: 6 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: [],
        ...extra
    };
}

// Event collector that answers approvals with `decide(approval, index)`.
async function send(payload, decide) {
    const events = [];
    let approvalIndex = 0;
    const broker = getApprovalBroker();
    const event = {
        reply: (channel, data) => {
            events.push({ channel, data });
            if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                approvalIndex++;
                const decision = decide ? decide(data, approvalIndex) : 'deny';
                if (decision) {
                    queueMicrotask(() => broker.resolve({
                        requestId: data.requestId, approvalId: data.approvalId, decision
                    }));
                }
            }
        }
    };
    await handleAgentRequest(event, payload);
    return { events, approvalIndex };
}
const agentEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const readRunRecords = (runId) => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);

beforeEach(async () => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    closeAllApprovals();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-subagent-loop-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n');
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    requests = [];
    script = null;
    getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [workspace()] : undefined, set: jest.fn() });
    getAgentSettings.mockReturnValue(settingsWith());
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'stored-secret-key' });
    server = http.createServer(async (req, res) => {
        const body = await readBody(req);
        requests.push(body);
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const response = script ? script(body, messages, requests.length) : { content: 'NO-SCRIPT' };
        if (response && response.toolCalls) {
            jsonReply(res, {
                role: 'assistant', content: null,
                tool_calls: response.toolCalls.map(call => ({
                    id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args || {}) }
                }))
            });
        } else {
            jsonReply(res, { role: 'assistant', content: (response && response.content) || '' });
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${server.address().port}/v1`;
    resolveStoredProvider.mockReturnValue({ endpoint, apiKey: 'stored-secret-key' });
});

afterEach(async () => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    resetDefaultRunStore();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    if (server) await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

describe('v2.4 B delegation loop (real handleAgentRequest + loopback model)', () => {
    test('allow: parent delegates -> child run completes -> parent receives SubagentResult and continues (AC-5/AC-6/AC-10/AC-11)', async () => {
        const scripted = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            const lastText = messageText(last.content);
            if (last.role === 'user' && lastText.includes('CHILD-TASK-MARKER')) {
                return { content: 'CHILD-RESULT-OK' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_1', name: 'subagent', args: { task: 'CHILD-TASK-MARKER do the thing', name: 'reviewer' } }] };
            }
            return { content: 'PARENT-FINAL-AFTER-CHILD' };
        };
        script = scripted;
        const payload = makePayload();
        const { events } = await send(payload, () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal).toBeTruthy();
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-FINAL-AFTER-CHILD');

        // Parent tool schemas include the 4 delegation tools; child does not (maxDepth 1).
        const parentTools = (requests[0].tools || []).map(tool => tool.function.name);
        expect(parentTools).toEqual(expect.arrayContaining(['subagent', 'list_agents', 'send_message', 'interrupt_agent']));
        const childRequest = requests.find(body => (body.messages || []).some(m => m.role === 'user' && messageText(m.content).includes('CHILD-TASK-MARKER')));
        expect(childRequest).toBeTruthy();
        const childTools = (childRequest.tools || []).map(tool => tool.function.name);
        expect(childTools).not.toContain('subagent');
        expect(childTools).toContain('read_file');
        // Child sees only systemContent + task (no parent conversation).
        const childUserMessages = childRequest.messages.filter(m => m.role === 'user');
        expect(childUserMessages).toHaveLength(1);
        expect(messageText(childUserMessages[0].content)).toContain('CHILD-TASK-MARKER');
        expect(childRequest.messages.some(m => messageText(m.content).includes('parent task'))).toBe(false);

        // Delegation events on the parent timeline.
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        expect(startEvent).toMatchObject({ name: 'reviewer', depth: 1, permissionMode: 'standard', permissionTightened: false, parentPermissionMode: 'standard' });
        expect(startEvent.workspace).toMatchObject({ id: 'ws-1' });
        const endEvent = agent.find(data => data.type === 'agent-subagent-end');
        expect(endEvent).toMatchObject({ name: 'reviewer', stopReason: 'completed', status: 'completed' });
        expect(endEvent.outputPreview).toContain('CHILD-RESULT-OK');
        expect(endEvent.usage).toMatchObject({ total_tokens: 2 });

        // Approval card carried the launch fields (name/task/mode/budget/workspace).
        const approval = agent.find(data => data.type === 'agent-approval-request');
        expect(approval).toMatchObject({ tool: 'subagent', source: 'subagent', risk: 'command' });
        expect(approval.target).toMatchObject({ name: 'reviewer', mode: 'standard', operation: 'subagent' });
        expect(approval.impact).toContain('步数 ≤ 12');
        expect(approval.target.task).toContain('CHILD-TASK-MARKER');

        // Parent tool result is the bounded SubagentResult.
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        expect(resultEvent.status).toBe('ok');
        const resultPayload = JSON.parse(resultEvent.outputPreview.slice(0, resultEvent.outputPreview.length));
        expect(resultPayload).toMatchObject({ ok: true, stopReason: 'completed', name: 'reviewer', subagentId: 'sa-1' });
        expect(resultPayload.output).toBe('CHILD-RESULT-OK');
        expect(resultPayload.runId).toBe(startEvent.runId);

        // Parent run JSONL has subagent-start/subagent-end; child run header has identity.
        const parentRunId = terminal.data.agentRunId;
        const parentRecords = readRunRecords(parentRunId);
        expect(parentRecords[0]).toMatchObject({ depth: 0, rootRunId: parentRunId, parentRunId: null });
        const startRecord = parentRecords.find(record => record.type === 'subagent-start');
        expect(startRecord).toMatchObject({ subagentId: 'sa-1', runId: startEvent.runId, name: 'reviewer', depth: 1 });
        expect(parentRecords.find(record => record.type === 'subagent-end')).toMatchObject({ subagentId: 'sa-1', stopReason: 'completed' });
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords[0]).toMatchObject({ parentRunId, rootRunId: parentRunId, depth: 1, name: 'reviewer', permissionMode: 'standard' });
        expect(childRecords[0].task).toContain('CHILD-TASK-MARKER');
        expect(childRecords[0].requestId).toBe(payload.requestId + '#sa1');
        expect(childRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'completed', finalText: 'CHILD-RESULT-OK' });

        // Parent model's second request got the child result as the tool message.
        const parentSecond = requests.find(body => (body.messages || []).some(m => m.role === 'tool' && messageText(m.content).includes('CHILD-RESULT-OK')));
        expect(parentSecond).toBeTruthy();
        expect(parentSecond.tools.map(tool => tool.function.name)).toContain('subagent');

        // Child is not in the default run list.
        const listed = getDefaultRunStore().listRuns({ chatId: 'chat-sa' });
        expect(listed.map(run => run.runId)).toEqual([parentRunId]);
        expect(getDefaultRunStore().listRuns({ chatId: 'chat-sa', includeSubagents: true }).map(run => run.runId))
            .toEqual(expect.arrayContaining([parentRunId, startEvent.runId]));
    });

    test('deny: no child run is created and the parent receives permission_denied then continues (AC-6)', async () => {
        script = (body, messages) => {
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_deny', name: 'subagent', args: { task: 'CHILD-TASK-DENIED', name: 'reviewer' } }] };
            }
            return { content: 'PARENT-AFTER-DENY' };
        };
        const { events, approvalIndex } = await send(makePayload({ requestId: 'req-sa-deny' }), () => 'deny');
        expect(approvalIndex).toBe(1);
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-AFTER-DENY');
        // No child run, no subagent events, no subagent-start record.
        expect(agent.some(data => data.type === 'agent-subagent-start')).toBe(false);
        expect(getDefaultRunStore().listRuns({ chatId: 'chat-sa', includeSubagents: true })).toHaveLength(1);
        expect(requests).toHaveLength(2);
        const toolMessage = requests[1].messages.find(message => message.role === 'tool');
        expect(messageText(toolMessage.content)).toContain('permission_denied');
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        expect(resultEvent.status).toBe('denied');
        expect(resultEvent.error.code).toBe('permission_denied');
        const parentRecords = readRunRecords(terminal.data.agentRunId);
        expect(parentRecords.some(record => record.type === 'subagent-start')).toBe(false);
    });

    test('full-auto parent: child is tightened to standard and flagged permissionTightened (AC-7)', async () => {
        permissionState.grantFullAuto('chat-sa', { workspaceId: 'ws-1' });
        getAgentSettings.mockReturnValue(settingsWith());
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-FULLAUTO')) return { content: 'CHILD-DONE' };
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_fa', name: 'subagent', args: { task: 'CHILD-FULLAUTO task', name: 'worker', mode: 'full-auto' } }] };
            }
            return { content: 'PARENT-FULLAUTO-DONE' };
        };
        const payload = makePayload({ requestId: 'req-sa-fa', permissionMode: 'full-auto' });
        const { events } = await send(payload, () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.permissionMode).toBe('full-auto');
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        expect(startEvent).toMatchObject({ name: 'worker', permissionMode: 'standard', permissionTightened: true, parentPermissionMode: 'full-auto' });
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords[0].permissionMode).toBe('standard');
        // The child's write_file would still go through approval (never auto_full):
        // the child run header proves standard, and the delegation approval was asked.
        const approval = agent.find(data => data.type === 'agent-approval-request');
        expect(approval.tool).toBe('subagent');
        expect(approval.target).toMatchObject({ mode: 'standard', permissionTightened: true, parentPermissionMode: 'full-auto' });
    });

    test('readonly parent: standard request is tightened to readonly and child write is denied without approval (AC-7)', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-READONLY')) {
                // Child first step: try to write; second step: finish.
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) {
                    return { toolCalls: [{ id: 'call_child_write', name: 'write_file', args: { path: 'out.txt', content: 'x' } }] };
                }
                return { content: 'CHILD-READONLY-DONE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_ro', name: 'subagent', args: { task: 'CHILD-READONLY task', name: 'reader', mode: 'standard' } }] };
            }
            return { content: 'PARENT-READONLY-DONE' };
        };
        const payload = makePayload({ requestId: 'req-sa-ro', permissionMode: 'readonly' });
        const { events, approvalIndex } = await send(payload, () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.permissionMode).toBe('readonly');
        // Only the subagent launch asked; the child write was denied silently.
        expect(approvalIndex).toBe(1);
        expect(agent.filter(data => data.type === 'agent-approval-request').map(data => data.tool)).toEqual(['subagent']);
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        expect(startEvent).toMatchObject({ name: 'reader', permissionMode: 'readonly', permissionTightened: true, parentPermissionMode: 'readonly' });
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords[0].permissionMode).toBe('readonly');
        const childWrite = childRecords.find(record => record.type === 'tool-result' && record.tool === 'write_file');
        expect(childWrite.status).toBe('denied');
        expect(childWrite.error.code).toBe('permission_mode_denied');
        expect(fs.existsSync(path.join(workspaceDir, 'out.txt'))).toBe(false);
        // Parent still finished after receiving the child result.
        expect(terminal.data.finalText).toBe('PARENT-READONLY-DONE');
    });

    test('mode full-auto from a standard parent -> invalid_arguments, no approval, no child run', async () => {
        script = (body, messages) => {
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_bad', name: 'subagent', args: { task: 'T', name: 'x', mode: 'full-auto' } }] };
            }
            return { content: 'PARENT-AFTER-INVALID' };
        };
        const { events, approvalIndex } = await send(makePayload({ requestId: 'req-sa-bad' }), () => 'allow_once');
        expect(approvalIndex).toBe(0);
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-AFTER-INVALID');
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        expect(resultEvent.status).toBe('error');
        expect(resultEvent.error.code).toBe('invalid_arguments');
        expect(getDefaultRunStore().listRuns({ chatId: 'chat-sa', includeSubagents: true })).toHaveLength(1);
        expect(agent.some(data => data.type === 'agent-subagent-start')).toBe(false);
    });

    test('disabled switch: no delegation tools and no subagent behavior (AC-5/AC-4)', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ enabled: false }));
        script = () => ({ content: 'PLAIN-DONE' });
        const { events } = await send(makePayload({ requestId: 'req-sa-off' }), () => 'allow_once');
        expect(events.find(item => item.channel === 'stream-end').data.finalText).toBe('PLAIN-DONE');
        const tools = (requests[0].tools || []).map(tool => tool.function.name);
        expect(tools).not.toContain('subagent');
        expect(tools).not.toContain('list_agents');
        expect(tools).toContain('read_file');
        const system = messageText(requests[0].messages.find(message => message.role === 'system').content);
        expect(system).not.toContain('subagent');
        expect(system).toContain('你正在以 Agent 模式工作');
    });

    test('child write approval carries subagent metadata and a derived requestId; parent and child approvals resolve independently (AC-9)', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-APPROVAL')) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) {
                    return { toolCalls: [{ id: 'call_child_write', name: 'write_file', args: { path: 'child.txt', content: 'hello' } }] };
                }
                return { content: 'CHILD-WROTE-FILE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_appr', name: 'subagent', args: { task: 'CHILD-APPROVAL write child.txt', name: 'writer' } }] };
            }
            return { content: 'PARENT-AFTER-CHILD-APPROVAL' };
        };
        const approvals = [];
        const broker = getApprovalBroker();
        const events = [];
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    approvals.push(data);
                    queueMicrotask(() => broker.resolve({
                        requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once'
                    }));
                }
            }
        };
        await handleAgentRequest(event, makePayload({ requestId: 'req-sa-appr', chatId: 'chat-sa' }));

        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-AFTER-CHILD-APPROVAL');
        // Two approvals: the parent's subagent launch, then the child's write.
        expect(approvals).toHaveLength(2);
        const launch = approvals[0];
        const childWrite = approvals[1];
        expect(launch.tool).toBe('subagent');
        expect(launch.requestId).toBe('req-sa-appr');
        expect(launch.subagent).toBeUndefined();
        expect(childWrite.tool).toBe('write_file');
        expect(childWrite.requestId).toBe('req-sa-appr#sa1');
        expect(childWrite.subagent).toMatchObject({ subagentId: 'sa-1', name: 'writer', depth: 1 });
        // The child write really executed in the shared workspace after approval.
        expect(fs.readFileSync(path.join(workspaceDir, 'child.txt'), 'utf8')).toBe('hello');
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords[0]).toMatchObject({ requestId: 'req-sa-appr#sa1', permissionMode: 'standard' });
        // The parent's stream never received the child's text chunks.
        expect(events.filter(item => item.channel === 'stream-chunk').every(item => item.data.requestId === 'req-sa-appr')).toBe(true);
    });

    test('child max_steps: parent receives stopReason max_steps + diagnostic and continues (AC-11)', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ subagentMaxSteps: 1 }));
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-MAXSTEP')) {
                // Child always calls a tool; with maxSteps 1 it stops at the step limit.
                return { toolCalls: [{ id: 'call_child_read', name: 'read_file', args: { path: 'README.md' } }] };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_max', name: 'subagent', args: { task: 'CHILD-MAXSTEP task', name: 'slow' } }] };
            }
            return { content: 'PARENT-AFTER-MAXSTEPS' };
        };
        const { events } = await send(makePayload({ requestId: 'req-sa-max' }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-AFTER-MAXSTEPS');
        const endEvent = agent.find(data => data.type === 'agent-subagent-end');
        expect(endEvent).toMatchObject({ name: 'slow', stopReason: 'max_steps', status: 'max_steps' });
        expect(endEvent.diagnostic).toContain('步数上限');
        // v2.4.x cleanup (O2): the child's max_steps limit event is forwarded
        // to the root request with scope/subagentId (the parent keeps running).
        const limitEvent = agent.find(data => data.type === 'agent-limit' && data.kind === 'max_steps');
        expect(limitEvent).toMatchObject({ kind: 'max_steps', scope: 'subagent', subagentId: 'sa-1', limit: 1 });
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        const payload = JSON.parse(resultEvent.outputPreview);
        expect(payload.ok).toBe(false);
        expect(payload.stopReason).toBe('max_steps');
        expect(payload.diagnostic).toContain('步数上限');
        // Parent continues after the failed child (not aborted by it).
        expect(requests.length).toBeGreaterThanOrEqual(3);
        // v2.4.x cleanup (V24-6): the finished root's tree/nodes are released.
        expect(manager.listSubagents(terminal.data.agentRunId)).toEqual([]);
        expect(manager.getActiveSubagentCount()).toBe(0);
    });

    test('C: run-start carries subagents:{maxConcurrent,maxDepth} only when enabled; agent-subagent-update/end carry bounded fields', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (messages.some(message => message.role === 'user' && messageText(message.content).includes('CHILD-C-UPDATE'))) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) {
                    return { toolCalls: [{ id: 'call_child_read', name: 'read_file', args: { path: 'README.md' } }] };
                }
                return { content: 'CHILD-C-DONE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_c', name: 'subagent', args: { task: 'CHILD-C-UPDATE task', name: 'reviewer' } }] };
            }
            return { content: 'PARENT-C-DONE' };
        };
        const { events } = await send(makePayload({ requestId: 'req-sa-c' }), () => 'allow_once');
        const agent = agentEvents(events);
        const runStart = agent.find(data => data.type === 'agent-run-start');
        expect(runStart.subagents).toEqual({ maxConcurrent: 2, maxDepth: 1 });

        const updates = agent.filter(data => data.type === 'agent-subagent-update');
        expect(updates.length).toBeGreaterThanOrEqual(1);
        for (const update of updates) {
            expect(update.subagentId).toBe('sa-1');
            expect(['running', 'awaiting_approval', 'cancelled', 'pending']).toContain(update.status);
            expect(update.maxSteps).toBe(12);
            expect(update).toHaveProperty('step');
            expect(update).toHaveProperty('phase');
            expect(update).toHaveProperty('durationMs');
            expect(update.usage && typeof update.usage === 'object').toBe(true);
        }
        // Throttle: consecutive updates are at least ~200ms apart when both arrive.
        for (let i = 1; i < updates.length; i++) {
            expect(updates[i].ts - updates[i - 1].ts).toBeGreaterThanOrEqual(190);
        }
        // No update after the terminal event.
        const endIndex = agent.findIndex(data => data.type === 'agent-subagent-end');
        expect(endIndex).toBeGreaterThan(-1);
        const lastUpdateIndex = agent.map(data => data.type).lastIndexOf('agent-subagent-update');
        expect(lastUpdateIndex).toBeLessThan(endIndex);
        const endEvent = agent[endIndex];
        expect(endEvent.outputPreview.length).toBeLessThanOrEqual(201);
        expect(typeof endEvent.output).toBe('string');
        expect(endEvent.output.length).toBeLessThanOrEqual(2001);
        expect(endEvent.output).toContain('CHILD-C-DONE');
        expect(endEvent).toMatchObject({ name: 'reviewer', stopReason: 'completed', status: 'completed' });

        // Disabled: run-start has no subagents projection (byte-for-byte v2.3.0 shape).
        getAgentSettings.mockReturnValue(settingsWith({ enabled: false }));
        script = () => ({ content: 'PLAIN-C-DONE' });
        const off = await send(makePayload({ requestId: 'req-sa-c-off' }), () => 'allow_once');
        const offStart = agentEvents(off.events).find(data => data.type === 'agent-run-start');
        expect(offStart).not.toHaveProperty('subagents');
    });

    test('C: child text/tool events stay out of the parent timeline; nested grandchild events are forwarded to the root request', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ maxDepth: 2 }));
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            const lastText = messageText(last.content);
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (lastText.includes('GRANDCHILD-TASK')) return { content: 'GRANDCHILD-RESULT' };
            if (lastText.includes('CHILD-NESTED')) {
                if (!hasToolResult) {
                    return { toolCalls: [{ id: 'call_grand', name: 'subagent', args: { task: 'GRANDCHILD-TASK go', name: 'grand' } }] };
                }
                return { content: 'CHILD-NESTED-DONE' };
            }
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_nested', name: 'subagent', args: { task: 'CHILD-NESTED task', name: 'parent-child' } }] };
            }
            return { content: 'PARENT-NESTED-DONE' };
        };
        const { events } = await send(makePayload({ requestId: 'req-sa-nested' }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PARENT-NESTED-DONE');
        const starts = agent.filter(data => data.type === 'agent-subagent-start');
        expect(starts.map(s => s.name)).toEqual(['parent-child', 'grand']);
        expect(starts.every(s => s.requestId === 'req-sa-nested')).toBe(true);
        const ends = agent.filter(data => data.type === 'agent-subagent-end');
        expect(ends.map(s => s.name)).toEqual(['grand', 'parent-child']);
        expect(ends.every(s => s.requestId === 'req-sa-nested')).toBe(true);
        // Child/grandchild text never reached the parent's stream-chunk.
        const chunks = events.filter(item => item.channel === 'stream-chunk').map(item => item.data.content || '').join('');
        expect(chunks).not.toContain('GRANDCHILD-RESULT');
        expect(chunks).not.toContain('CHILD-NESTED-DONE');
        expect(chunks).toContain('PARENT-NESTED-DONE');
        // Both child and grandchild approvals carried subagent metadata.
        const approvals = agent.filter(data => data.type === 'agent-approval-request');
        expect(approvals.map(a => a.tool)).toEqual(['subagent', 'subagent']);
    });
});

describe('v2.4 D: concurrency gate, cancellation cascade and depth (real handleAgentRequest)', () => {
    test('D: a third concurrent spawn returns concurrency_limit (explicit, not queued); parent continues', async () => {
        // Two children are already active for this root (pre-registered against
        // the root runId captured from agent-run-start). The parent's next
        // subagent call must be rejected before any approval card.
        let seeded = false;
        script = (body, messages) => {
            if (!seeded) {
                seeded = true;
                const rootRunId = startedRunId;
                for (const name of ['busy-1', 'busy-2']) {
                    manager.registerSubagent({
                        rootRunId, parentRunId: rootRunId, parentRequestId: 'req-sa-conc',
                        parentController: new AbortController(), name, depth: 1
                    });
                }
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_conc', name: 'subagent', args: { task: 'CHILD-CONC', name: 'third' } }] };
            }
            return { content: 'PARENT-AFTER-CONCURRENCY' };
        };
        let startedRunId = null;
        const events = [];
        let approvalCount = 0;
        const broker = getApprovalBroker();
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-run-start') startedRunId = data.runId;
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    approvalCount++;
                    queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' }));
                }
            }
        };
        await handleAgentRequest(event, makePayload({ requestId: 'req-sa-conc' }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-AFTER-CONCURRENCY');
        // No approval was asked for the rejected spawn.
        expect(approvalCount).toBe(0);
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        expect(resultEvent.status).toBe('error');
        expect(resultEvent.error.code).toBe('concurrency_limit');
        expect(resultEvent.error.message).toContain('同时运行的子 Agent 已达上限');
        // No third child run was created.
        expect(getDefaultRunStore().listRuns({ chatId: 'chat-sa', includeSubagents: true })).toHaveLength(1);
        expect(agent.some(data => data.type === 'agent-subagent-start')).toBe(false);
    });

    test('D: aborting the parent cancels a running child (child cancelled, pending approval cancelled, active runs reach 0)', async () => {
        // Child asks for a write -> approval is left pending (never resolved);
        // the parent is then aborted, which must cancel the child first.
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-CANCEL')) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) {
                    return { toolCalls: [{ id: 'call_child_cancel_write', name: 'write_file', args: { path: 'never.txt', content: 'x' } }] };
                }
                return { content: 'CHILD-CANCEL-DONE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_cancel', name: 'subagent', args: { task: 'CHILD-CANCEL task', name: 'slow-worker' } }] };
            }
            return { content: 'PARENT-CANCEL-DONE' };
        };
        const events = [];
        let childApprovalSeen = false;
        const broker = getApprovalBroker();
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    if (data.tool === 'subagent') {
                        // Allow the launch so the child run starts.
                        queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' }));
                    } else if (data.tool === 'write_file' && data.subagent) {
                        // Leave the child's write approval pending.
                        childApprovalSeen = true;
                    }
                }
            }
        };
        const parentPromise = handleAgentRequest(event, makePayload({ requestId: 'req-sa-cancel' }));
        // Wait until the child's write approval is pending.
        const deadline = Date.now() + 10000;
        while (!childApprovalSeen && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        expect(childApprovalSeen).toBe(true);
        expect(getActiveAgentRunCount()).toBeGreaterThanOrEqual(1);
        // User clicks "stop": abort the parent controller.
        const parentController = global.activeStreamControllers.find(c => c.requestId === 'req-sa-cancel');
        expect(parentController).toBeTruthy();
        parentController.abort();
        await parentPromise;
        expect(getActiveAgentRunCount()).toBe(0);
        expect(manager.getActiveSubagentCount()).toBe(0);
        const agent = agentEvents(events);
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        expect(startEvent).toBeTruthy();
        const endEvent = agent.find(data => data.type === 'agent-subagent-end');
        expect(endEvent).toMatchObject({ name: 'slow-worker', stopReason: 'cancelled', status: 'cancelled' });
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'cancelled' });
        // The child write was cancelled and never executed.
        const childWriteResult = childRecords.find(record => record.type === 'tool-result' && record.tool === 'write_file');
        expect(childWriteResult.status).toBe('cancelled');
        expect(fs.existsSync(path.join(workspaceDir, 'never.txt'))).toBe(false);
        // The parent itself ended cancelled.
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('cancelled');
        // No residual approval stays pending.
        expect(broker.has('req-sa-cancel#sa1', 'anything')).toBe(false);
    });

    test('D: at depth === maxDepth the child run has no delegation tools; a depth-limit spawn is rejected with depth_limit', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ maxDepth: 2 }));
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            const lastText = messageText(last.content);
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (last.role === 'user' && lastText.includes('GRANDCHILD-DEPTH')) return { content: 'GRANDCHILD-DEPTH-DONE' };
            if (last.role === 'user' && lastText.includes('CHILD-DEPTH')) {
                if (!hasToolResult) {
                    return { toolCalls: [{ id: 'call_grand_depth', name: 'subagent', args: { task: 'GRANDCHILD-DEPTH go', name: 'grand' } }] };
                }
                return { content: 'CHILD-DEPTH-DONE' };
            }
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'call_sa_depth', name: 'subagent', args: { task: 'CHILD-DEPTH task', name: 'child' } }] };
            }
            return { content: 'PARENT-DEPTH-DONE' };
        };
        const { events } = await send(makePayload({ requestId: 'req-sa-depth' }), () => 'allow_once');
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PARENT-DEPTH-DONE');
        // Parent (depth 0) and child (depth 1) have delegation tools; the
        // grandchild (depth 2 = maxDepth) does not.
        const requestsWithTask = marker => requests.filter(body => (body.messages || []).some(m => m.role === 'user' && messageText(m.content).includes(marker)));
        const childRequest = requestsWithTask('CHILD-DEPTH task')[0];
        const grandRequest = requestsWithTask('GRANDCHILD-DEPTH')[0];
        expect(childRequest).toBeTruthy();
        expect(grandRequest).toBeTruthy();
        expect((childRequest.tools || []).map(tool => tool.function.name)).toContain('subagent');
        expect((grandRequest.tools || []).map(tool => tool.function.name)).not.toContain('subagent');
        // A depth-limit spawn is rejected with an explicit depth_limit error.
        const agent = agentEvents(events);
        const starts = agent.filter(data => data.type === 'agent-subagent-start');
        expect(starts.map(s => s.name)).toEqual(['child', 'grand']);
        // No grandchild delegation happened.
        expect(starts.some(s => s.name === 'great-grandchild')).toBe(false);
        // A child runtime at depth === maxDepth rejects checkSpawn with depth_limit.
        const { createDelegationRuntime } = require('../../src/js/main/agent/subagents/runtime');
        const runtime = createDelegationRuntime({
            run: { runId: 'run-depth-check', header: { rootRunId: 'run-depth-check' } },
            chatId: 'chat-sa', requestId: 'req-depth', depth: 2, controller: new AbortController(),
            runStore: getDefaultRunStore(), broker: getApprovalBroker(), emitter: { emit: () => {} },
            settings: settingsWith({ maxDepth: 2 }),
            subagents: { enabled: true, maxConcurrent: 2, maxDepth: 2, subagentMaxSteps: 12, subagentToolCallBudget: 60 },
            shared: { reply: () => {} }
        });
        expect(runtime.checkSpawn({ name: 'too-deep' })).toMatchObject({ ok: false, code: 'depth_limit' });
    });

    test('v2.4.x cleanup (O1): configured maxSubagentsPerRun caps the cumulative subagents of one root; parent continues', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ maxSubagentsPerRun: 2 }));
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            const lastText = messageText(last.content);
            if (last.role === 'user' && lastText.includes('CHILD-CAP-ONE')) return { content: 'CAP-ONE-DONE' };
            if (last.role === 'user' && lastText.includes('CHILD-CAP-TWO')) return { content: 'CAP-TWO-DONE' };
            if (last.role === 'user' && lastText.includes('CHILD-CAP-THREE')) return { content: 'CAP-THREE-DONE' };
            const toolResults = messages.filter(message => message.role === 'tool').length;
            if (toolResults === 0) {
                return { toolCalls: [{ id: 'call_cap_1', name: 'subagent', args: { task: 'CHILD-CAP-ONE task', name: 'one' } }] };
            }
            if (toolResults === 1) {
                return { toolCalls: [{ id: 'call_cap_2', name: 'subagent', args: { task: 'CHILD-CAP-TWO task', name: 'two' } }] };
            }
            if (toolResults === 2) {
                return { toolCalls: [{ id: 'call_cap_3', name: 'subagent', args: { task: 'CHILD-CAP-THREE task', name: 'three' } }] };
            }
            return { content: 'PARENT-AFTER-CAP' };
        };
        let approvalCount = 0;
        const events = [];
        const broker = getApprovalBroker();
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    approvalCount++;
                    queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' }));
                }
            }
        };
        await handleAgentRequest(event, makePayload({ requestId: 'req-sa-cap' }));
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-AFTER-CAP');
        // Only two children were launched; the third spawn was rejected before
        // any approval card (subagent_limit) and the parent kept going.
        expect(approvalCount).toBe(2);
        expect(agent.filter(data => data.type === 'agent-subagent-start').map(data => data.name)).toEqual(['one', 'two']);
        const subagentResults = agent.filter(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        expect(subagentResults).toHaveLength(3);
        expect(subagentResults[2].status).toBe('error');
        expect(subagentResults[2].error.code).toBe('subagent_limit');
        expect(subagentResults[2].error.message).toContain('2');
        // The third child never ran.
        expect(requests.some(body => (body.messages || []).some(m => m.role === 'user' && messageText(m.content).includes('CHILD-CAP-THREE')))).toBe(false);
    });
});
