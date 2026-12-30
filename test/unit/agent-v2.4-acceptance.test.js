// v2.4 独立验收（测试工程师）：子智能体 A–D 阶段，AC-1..AC-23 关键边界。
// 与客户端开发的 agent-subagent-*.test.js 独立；真实 handleAgentRequest + 回环模型。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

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
const { handleAgentRequest, getActiveAgentRunCount, shutdownAgentRuns } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore, getDefaultRunStore, RunStore, buildRunSummary } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals, ApprovalBroker } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const manager = require('../../src/js/main/agent/subagents/manager');
const { createDelegationRuntime } = require('../../src/js/main/agent/subagents/runtime');
const { prepareSubagent } = require('../../src/js/main/agent/subagents/tools');
const resultModule = require('../../src/js/main/agent/subagents/result');
const permissions = require('../../src/js/main/agent/permissions');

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
function jsonReply(res, message, usage) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        choices: [{ message, finish_reason: (message.tool_calls && message.tool_calls.length) ? 'tool_calls' : 'stop' }],
        usage: usage || { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'agent-model'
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
        requestId: 'req-v24-1', chatId: 'chat-v24', providerId: 'prov-1', modelName: 'agent-model',
        systemPrompt: 'PARENT-SYSTEM', messages: [{ role: 'user', content: 'parent task' }],
        enableThinking: false, mode: 'agent', workspaceId: 'ws-1',
        agent: { maxSteps: 6 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: [],
        ...extra
    };
}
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
                    queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision }));
                }
            }
        }
    };
    await handleAgentRequest(event, payload);
    return { events, approvalIndex };
}
const agentEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const readRunRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);

beforeEach(async () => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    closeAllApprovals();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v24-accept-'));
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
            }, response.usage);
        } else {
            jsonReply(res, { role: 'assistant', content: (response && response.content) || '' }, response && response.usage);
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

describe('AC-4/AC-23 关闭开关：无委派工具、无子 Agent 事件/记录、run-start 无 subagents 投影', () => {
    test('disabled: tools unchanged, no SUBAGENT_GUIDANCE, no agent-subagent-* events, no subagent-start/end records, no subagents projection', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ enabled: false }));
        script = () => ({ content: 'PLAIN-DONE' });
        const { events } = await send(makePayload({ requestId: 'req-off' }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PLAIN-DONE');
        const tools = (requests[0].tools || []).map(tool => tool.function.name);
        expect(tools).not.toContain('subagent');
        expect(tools).not.toContain('list_agents');
        expect(tools).not.toContain('send_message');
        expect(tools).not.toContain('interrupt_agent');
        expect(tools).toContain('read_file');
        const system = messageText(requests[0].messages.find(message => message.role === 'system').content);
        expect(system).not.toContain('subagent');
        expect(system).not.toContain('list_agents');
        const runStart = agent.find(data => data.type === 'agent-run-start');
        expect(runStart).not.toHaveProperty('subagents');
        expect(agent.some(data => String(data.type || '').startsWith('agent-subagent-'))).toBe(false);
        const parentRecords = readRunRecords(terminal.data.agentRunId);
        expect(parentRecords.some(record => record.type === 'subagent-start' || record.type === 'subagent-end')).toBe(false);
        const allRuns = getDefaultRunStore().listRuns({ chatId: 'chat-v24', includeSubagents: true });
        expect(allRuns).toHaveLength(1);
    });

    test('AC-4: legacy settings without a subagents section read the disabled defaults; values clamp to documented ranges', () => {
        const store = require('../../src/js/main/store');
        const actual = jest.requireActual('../../src/js/main/store');
        const merged = actual.normalizeAgentSettings({ maxSteps: 10 });
        expect(merged.subagents).toEqual({ enabled: false, maxConcurrent: 8, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 8 });
        expect(actual.normalizeSubagentSettings({ enabled: 'yes', maxConcurrent: 99, maxDepth: 99, subagentMaxSteps: 999, subagentToolCallBudget: 999, maxSubagentsPerRun: 99 }))
            .toEqual({ enabled: false, maxConcurrent: 32, maxDepth: 2, subagentMaxSteps: 50, subagentToolCallBudget: 200, maxSubagentsPerRun: 32 });
    });
});

describe('AC-5 委派工具注入边界', () => {
    test('noTools 对话与外部后端（backend=codex-cli）不注入 4 个委派工具', async () => {
        script = () => ({ content: 'NO-TOOLS-DONE' });
        const { events } = await send(makePayload({ requestId: 'req-notools', noTools: true }), () => 'allow_once');
        expect(events.find(item => item.channel === 'stream-end').data.finalText).toBe('NO-TOOLS-DONE');
        expect((requests[0].tools || [])).toHaveLength(0);
        const notoolsEvents = agentEvents(events);
        expect(notoolsEvents.some(data => String(data.type || '').startsWith('agent-subagent-'))).toBe(false);

        requests = [];
        script = () => ({ content: 'EXTERNAL-BACKEND-DONE' });
        const second = await send(makePayload({ requestId: 'req-ext', backend: 'codex-cli' }), () => 'allow_once');
        expect(second.events.find(item => item.channel === 'stream-end').data.finalText).toBe('EXTERNAL-BACKEND-DONE');
        const tools = (requests[0].tools || []).map(tool => tool.function.name);
        expect(tools).not.toContain('subagent');
        expect(tools).not.toContain('list_agents');
        const system = messageText(requests[0].messages.find(message => message.role === 'system').content);
        expect(system).not.toContain('subagent');
    });

    test('AC-5: enabled parent gets the 4 tools; maxDepth 1 child gets none; child system has no SUBAGENT_GUIDANCE', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-AC5')) return { content: 'CHILD-AC5-DONE' };
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_ac5', name: 'subagent', args: { task: 'CHILD-AC5 task', name: 'worker' } }] };
            return { content: 'PARENT-AC5-DONE' };
        };
        const { events } = await send(makePayload({ requestId: 'req-ac5' }), () => 'allow_once');
        expect(events.find(item => item.channel === 'stream-end').data.finalText).toBe('PARENT-AC5-DONE');
        const parentTools = (requests[0].tools || []).map(tool => tool.function.name);
        for (const name of ['subagent', 'list_agents', 'send_message', 'interrupt_agent']) expect(parentTools).toContain(name);
        const childRequest = requests.find(body => (body.messages || []).some(m => m.role === 'user' && messageText(m.content).includes('CHILD-AC5')));
        expect(childRequest).toBeTruthy();
        const childTools = (childRequest.tools || []).map(tool => tool.function.name);
        for (const name of ['subagent', 'list_agents', 'send_message', 'interrupt_agent']) expect(childTools).not.toContain(name);
        expect(childTools).toContain('read_file');
        const childSystem = messageText(childRequest.messages.find(message => message.role === 'system').content);
        expect(childSystem).not.toContain('仅当任务可拆分为独立的子任务');
    });
});

describe('AC-6/AC-8/AC-10/AC-11 委派主流程、工作区边界与结果有界', () => {
    test('AC-6/AC-10: launch approval carries name/task/mode/budget/workspace; allowed -> child runs; parent receives bounded result', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-MAIN')) return { content: 'CHILD-MAIN-RESULT' };
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_main', name: 'subagent', args: { task: 'CHILD-MAIN task', name: 'reviewer' } }] };
            return { content: 'PARENT-MAIN-DONE' };
        };
        const { events } = await send(makePayload({ requestId: 'req-main' }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PARENT-MAIN-DONE');
        const launch = agent.find(data => data.type === 'agent-approval-request');
        expect(launch.tool).toBe('subagent');
        expect(launch.target).toMatchObject({ name: 'reviewer', operation: 'subagent', workspaceName: 'ws' });
        expect(launch.target.task).toContain('CHILD-MAIN task');
        expect(launch.target.budget).toEqual({ maxSteps: 12, maxToolCalls: 60 });
        expect(launch.target.mode).toBe('standard');
        expect(launch.subagent).toBeUndefined();
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        const payload = JSON.parse(resultEvent.outputPreview);
        expect(payload).toMatchObject({ ok: true, stopReason: 'completed', name: 'reviewer', subagentId: 'sa-1' });
        expect(payload.output).toContain('CHILD-MAIN-RESULT');
        expect(payload.runId).toBeTruthy();
        expect(payload.usage && typeof payload.usage === 'object').toBe(true);
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        const childHeader = readRunRecords(startEvent.runId)[0];
        expect(childHeader).toMatchObject({ parentRunId: terminal.data.agentRunId, rootRunId: terminal.data.agentRunId, depth: 1, name: 'reviewer', permissionMode: 'standard' });
        expect(childHeader.workspace).toMatchObject({ id: 'ws-1', path: workspaceDir });
        const parentHeader = readRunRecords(terminal.data.agentRunId)[0];
        expect(parentHeader).toMatchObject({ parentRunId: null, depth: 0 });
        expect(parentHeader.rootRunId).toBe(terminal.data.agentRunId);
        // listRuns default hides the child; includeSubagents shows both; parentRunId filter finds the child.
        expect(getDefaultRunStore().listRuns({ chatId: 'chat-v24' })).toHaveLength(1);
        expect(getDefaultRunStore().listRuns({ chatId: 'chat-v24', includeSubagents: true })).toHaveLength(2);
        expect(getDefaultRunStore().listRuns({ parentRunId: terminal.data.agentRunId, includeSubagents: true }).map(run => run.runId)).toEqual([startEvent.runId]);
        const parentRecords = readRunRecords(terminal.data.agentRunId);
        expect(parentRecords.filter(r => r.type === 'subagent-start')).toHaveLength(1);
        expect(parentRecords.filter(r => r.type === 'subagent-end')).toHaveLength(1);
    });

    test('AC-8: child workspace equals parent; model-supplied path/workspace args are ignored; child write outside workspace is denied', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-ESC')) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) return { toolCalls: [{ id: 'child_esc_write', name: 'write_file', args: { path: '../outside-evil.txt', content: 'x' } }] };
                return { content: 'CHILD-ESC-DONE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) {
                return { toolCalls: [{ id: 'sa_esc', name: 'subagent', args: { task: 'CHILD-ESC task', name: 'escaper', workspaceId: 'ws-other', workspace: 'C:\\Windows', path: '../..' } }] };
            }
            return { content: 'PARENT-ESC-DONE' };
        };
        const { events } = await send(makePayload({ requestId: 'req-esc' }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PARENT-ESC-DONE');
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        expect(startEvent.workspace).toMatchObject({ id: 'ws-1', path: workspaceDir });
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords[0].workspace).toMatchObject({ id: 'ws-1', path: workspaceDir });
        const writeResult = childRecords.find(record => record.type === 'tool-result' && record.callId === 'child_esc_write');
        expect(writeResult.status).toBe('error');
        expect(['outside_workspace', 'invalid_path']).toContain(writeResult.error.code);
        expect(fs.existsSync(path.join(baseDir, 'outside-evil.txt'))).toBe(false);
        // The child's write approval was never requested (denied by workspace check).
        expect(agent.some(data => data.type === 'agent-approval-request' && data.subagent)).toBe(false);
    });

    test('AC-10: outputSchema mismatch -> ok:false, stopReason error, diagnostic output_schema_mismatch, no structured; valid JSON passes', async () => {
        const schema = { type: 'object', required: ['answer'], properties: { answer: { type: 'string' } } };
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-SCHEMA-BAD')) return { content: 'not json at all' };
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_schema_bad', name: 'subagent', args: { task: 'CHILD-SCHEMA-BAD task', name: 'bad-schema', outputSchema: schema } }] };
            return { content: 'PARENT-SCHEMA-BAD-DONE' };
        };
        const first = await send(makePayload({ requestId: 'req-schema-bad' }), () => 'allow_once');
        expect(first.events.find(item => item.channel === 'stream-end').data.finalText).toBe('PARENT-SCHEMA-BAD-DONE');
        const badResult = agentEvents(first.events).find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        const badPayload = JSON.parse(badResult.outputPreview);
        expect(badPayload.ok).toBe(false);
        expect(badPayload.stopReason).toBe('error');
        expect(badPayload.diagnostic).toBe('output_schema_mismatch');
        expect(badPayload).not.toHaveProperty('structured');
        const badEnd = agentEvents(first.events).find(data => data.type === 'agent-subagent-end');
        expect(badEnd.stopReason).toBe('error');

        requests = [];
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-SCHEMA-OK')) return { content: '{"answer":"yes"}' };
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_schema_ok', name: 'subagent', args: { task: 'CHILD-SCHEMA-OK task', name: 'good-schema', outputSchema: schema } }] };
            return { content: 'PARENT-SCHEMA-OK-DONE' };
        };
        const second = await send(makePayload({ requestId: 'req-schema-ok' }), () => 'allow_once');
        const okResult = agentEvents(second.events).find(data => data.type === 'agent-tool-result' && data.tool === 'subagent');
        const okPayload = JSON.parse(okResult.outputPreview);
        expect(okPayload.ok).toBe(true);
        expect(okPayload.stopReason).toBe('completed');
        expect(okPayload.structured).toEqual({ answer: 'yes' });
    });

    test('AC-10: output is bounded to 8000 chars and flagged truncated', () => {
        const big = 'x'.repeat(9000);
        const built = resultModule.buildSubagentResult({ output: big, stopReason: 'completed' });
        expect(built.output.length).toBe(8000);
        expect(built.truncated).toBe(true);
        expect(built.ok).toBe(true);
        const small = resultModule.buildSubagentResult({ output: 'short', stopReason: 'completed' });
        expect(small.truncated).toBeUndefined();
        // diagnostic: <=4096 bytes, redacted, control chars stripped
        const secret = 'sk-accept-1234';
        const diagnostic = resultModule.boundDiagnostic('err ' + secret + ' \u0000\u0007 ' + 'y'.repeat(6000), { secrets: [secret] });
        expect(Buffer.byteLength(diagnostic, 'utf8')).toBeLessThanOrEqual(4096);
        expect(diagnostic).not.toContain(secret);
        expect(diagnostic).not.toContain('\u0000');
        expect(diagnostic).not.toContain('\u0007');
    });
});

describe('AC-7 权限收紧不变量（独立复核）', () => {
    test('3x4 matrix invariants: child never full-auto, rank <= parent, full-auto parent tightens, readonly parent denies child ask tools', () => {
        const RANK = { readonly: 0, standard: 1, 'full-auto': 2 };
        const expected = [
            ['readonly', 'readonly', 'readonly'], ['readonly', 'standard', 'readonly'], ['readonly', undefined, 'readonly'],
            ['standard', 'readonly', 'readonly'], ['standard', 'standard', 'standard'], ['standard', undefined, 'standard'],
            ['full-auto', 'readonly', 'readonly'], ['full-auto', 'standard', 'standard'], ['full-auto', 'full-auto', 'standard'], ['full-auto', undefined, 'standard']
        ];
        for (const [parent, requested, mode] of expected) {
            const r = permissions.resolveSubagentPermission(parent, requested);
            expect(r.ok).toBe(true);
            expect(r.mode).toBe(mode);
            expect(r.mode).not.toBe('full-auto');
            expect(RANK[r.mode]).toBeLessThanOrEqual(RANK[parent]);
        }
        for (const parent of ['readonly', 'standard']) {
            expect(permissions.resolveSubagentPermission(parent, 'full-auto')).toMatchObject({ ok: false, code: 'invalid_arguments' });
        }
        expect(permissions.resolveSubagentPermission('full-auto', 'full-auto')).toMatchObject({ ok: true, mode: 'standard', permissionTightened: true });
        for (const name of ['write_file', 'edit_file', 'run_command', 'mcp__srv__x']) {
            expect(permissions.evaluatePermissionMode('readonly', { requiresApproval: true, permission: 'ask' }, { name, source: 'builtin' }))
                .toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        }
    });

    test('readonly parent: child write is denied without any child approval; parent continues', async () => {
        permissionState.setPermissionState('chat-v24', 'readonly');
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-RO')) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) return { toolCalls: [{ id: 'child_ro_write', name: 'write_file', args: { path: 'ro-out.txt', content: 'x' } }] };
                return { content: 'CHILD-RO-DONE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_ro', name: 'subagent', args: { task: 'CHILD-RO task', name: 'reader', mode: 'standard' } }] };
            return { content: 'PARENT-RO-DONE' };
        };
        const { events, approvalIndex } = await send(makePayload({ requestId: 'req-ro', permissionMode: 'readonly' }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PARENT-RO-DONE');
        expect(approvalIndex).toBe(1); // only the launch approval
        expect(agent.filter(data => data.type === 'agent-approval-request').map(data => data.tool)).toEqual(['subagent']);
        const startEvent = agent.find(data => data.type === 'agent-subagent-start');
        expect(startEvent).toMatchObject({ name: 'reader', permissionMode: 'readonly', permissionTightened: true, parentPermissionMode: 'readonly' });
        const childRecords = readRunRecords(startEvent.runId);
        expect(childRecords[0].permissionMode).toBe('readonly');
        const childWrite = childRecords.find(record => record.type === 'tool-result' && record.tool === 'write_file');
        expect(childWrite.status).toBe('denied');
        expect(childWrite.error.code).toBe('permission_mode_denied');
        expect(fs.existsSync(path.join(workspaceDir, 'ro-out.txt'))).toBe(false);
    });
});

describe('AC-9 审批归属与串号防护（独立复核）', () => {
    test('derived child requestIds are distinct per child; approvals resolve independently; parent approval is separate', async () => {
        const broker = new ApprovalBroker({ makeId: (() => { let i = 0; return () => 'ap-' + (++i); })() });
        const parentController = new AbortController();
        const one = manager.registerSubagent({ rootRunId: 'run-multi', parentRunId: 'run-multi', parentRequestId: 'req-multi', parentController, chatId: 'chat-v24', name: 'a', depth: 1 });
        const two = manager.registerSubagent({ rootRunId: 'run-multi', parentRunId: 'run-multi', parentRequestId: 'req-multi', parentController, chatId: 'chat-v24', name: 'b', depth: 1 });
        expect(one.requestId).toBe('req-multi#sa1');
        expect(two.requestId).toBe('req-multi#sa2');
        expect(one.subagentId).not.toBe(two.subagentId);
        const p1 = broker.open({ requestId: one.requestId, callId: 'c1', tool: 'write_file' });
        const p2 = broker.open({ requestId: two.requestId, callId: 'c2', tool: 'run_command' });
        const pp = broker.open({ requestId: 'req-multi', callId: 'c0', tool: 'subagent' });
        // Resolve in reverse order; each only settles its own promise.
        expect(broker.resolve({ requestId: two.requestId, approvalId: p2.approvalId, decision: 'deny' })).toEqual({ ok: true });
        expect(await p2.promise).toBe('deny');
        // p1 and parent are still pending.
        expect(broker.listPending(one.requestId)).toHaveLength(1);
        expect(broker.listPending('req-multi')).toHaveLength(1);
        expect(broker.resolve({ requestId: one.requestId, approvalId: p1.approvalId, decision: 'allow_once' })).toEqual({ ok: true });
        expect(await p1.promise).toBe('allow_once');
        expect(broker.resolve({ requestId: 'req-multi', approvalId: pp.approvalId, decision: 'deny' })).toEqual({ ok: true });
        expect(await pp.promise).toBe('deny');
        // A cross-request resolve is rejected as stale.
        expect(broker.resolve({ requestId: one.requestId, approvalId: p2.approvalId, decision: 'allow_once' })).toMatchObject({ ok: false, code: 'stale' });
        for (const node of [one, two]) manager.finishSubagent(node.key, 'completed');
    });

    test('child approval event carries subagent metadata and derived requestId; parent/child approvals resolve independently in a real run', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-APPR')) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) return { toolCalls: [{ id: 'child_appr_write', name: 'write_file', args: { path: 'child-appr.txt', content: 'hello' } }] };
                return { content: 'CHILD-APPR-DONE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_appr', name: 'subagent', args: { task: 'CHILD-APPR task', name: 'writer' } }] };
            return { content: 'PARENT-APPR-DONE' };
        };
        const approvals = [];
        const broker = getApprovalBroker();
        const events = [];
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    approvals.push(data);
                    queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' }));
                }
            }
        };
        await handleAgentRequest(event, makePayload({ requestId: 'req-appr', chatId: 'chat-v24' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PARENT-APPR-DONE');
        expect(approvals).toHaveLength(2);
        expect(approvals[0]).toMatchObject({ tool: 'subagent', requestId: 'req-appr' });
        expect(approvals[0].subagent).toBeUndefined();
        expect(approvals[1]).toMatchObject({ tool: 'write_file', requestId: 'req-appr#sa1' });
        expect(approvals[1].subagent).toMatchObject({ subagentId: 'sa-1', name: 'writer', depth: 1 });
        expect(fs.readFileSync(path.join(workspaceDir, 'child-appr.txt'), 'utf8')).toBe('hello');
        // child text never leaks to parent stream-chunk
        expect(events.filter(item => item.channel === 'stream-chunk').every(item => item.data.requestId === 'req-appr')).toBe(true);
    });
});

describe('AC-19 预算与闸门（独立复核）', () => {
    test('token budget: child exceeds reserved token budget -> budget_exceeded, agent-limit{scope:subagent}, parent continues', async () => {
        // contextWindowTokens 8192 -> parent call 1 uses 100 -> child reserves 50% of 8092 = 4046.
        // Child call 1 uses 5000 -> next step start detects budgetTokensUsed (5000) > 4046 -> stop.
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-TOK')) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) return { toolCalls: [{ id: 'child_tok_read', name: 'read_file', args: { path: 'README.md' } }], usage: { prompt_tokens: 2000, completion_tokens: 3000, total_tokens: 5000 } };
                return { content: 'CHILD-TOK-SHOULD-NOT-REACH' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_tok', name: 'subagent', args: { task: 'CHILD-TOK task', name: 'token-hog' } }], usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 100 } };
            return { content: 'PARENT-TOK-DONE', usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } };
        };
        const { events } = await send(makePayload({ requestId: 'req-tok', contextWindowTokens: 8192 }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-TOK-DONE');
        const endEvent = agent.find(data => data.type === 'agent-subagent-end');
        expect(endEvent).toMatchObject({ name: 'token-hog', stopReason: 'budget_exceeded', status: 'budget_exceeded' });
        expect(String(endEvent.diagnostic || '')).toContain('token 预算');
        const limitEvent = agent.find(data => data.type === 'agent-limit' && data.kind === 'budget_exceeded');
        expect(limitEvent).toMatchObject({ scope: 'subagent', subagentId: 'sa-1' });
        const childRecords = readRunRecords(agent.find(data => data.type === 'agent-subagent-start').runId);
        expect(childRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'budget_exceeded' });
        // Parent's own limit notice was not raised.
        expect(agent.some(data => data.type === 'agent-limit' && data.kind === 'budget_exceeded' && data.scope !== 'subagent')).toBe(false);
    });

    test('subagent_limit: the 5th child under configured cap 4 is rejected before approval; duplicate name is rejected', async () => {
        const capSettings = settingsWith({ maxSubagentsPerRun: 4 });
        const runStore = getDefaultRunStore();
        const runtime = createDelegationRuntime({
            run: { runId: 'run-cap', header: { rootRunId: 'run-cap' } },
            chatId: 'chat-v24', requestId: 'req-cap', depth: 0,
            controller: new AbortController(), runStore, broker: getApprovalBroker(),
            emitter: { emit: () => {} }, workspace: workspace(),
            getPermissionMode: () => 'standard',
            settings: capSettings,
            subagents: capSettings.subagents,
            shared: { reply: () => {} }
        });
        const nodes = [];
        for (let i = 0; i < 4; i += 1) {
            const node = manager.registerSubagent({ rootRunId: 'run-cap', parentRunId: 'run-cap', parentRequestId: 'req-cap', parentController: new AbortController(), chatId: 'chat-v24', name: 'n' + i, depth: 1 });
            nodes.push(node);
        }
        for (const node of nodes) manager.finishSubagent(node.key, 'completed');
        expect(runtime.checkSpawn({ name: 'fifth' })).toMatchObject({ ok: false, code: 'subagent_limit' });
        const prepared = prepareSubagent({ task: 't', name: 'fifth' }, { delegation: runtime, workspace: workspace() });
        expect(prepared).toMatchObject({ ok: false, error: { code: 'subagent_limit' } });
        // duplicate name is rejected even when the previous same-name child is finished
        const dupRuntime = createDelegationRuntime({
            run: { runId: 'run-dup', header: { rootRunId: 'run-dup' } },
            chatId: 'chat-v24', requestId: 'req-dup', depth: 0,
            controller: new AbortController(), runStore, broker: getApprovalBroker(),
            emitter: { emit: () => {} }, workspace: workspace(),
            getPermissionMode: () => 'standard',
            settings: capSettings, subagents: capSettings.subagents,
            shared: { reply: () => {} }
        });
        const first = manager.registerSubagent({ rootRunId: 'run-dup', parentRunId: 'run-dup', parentRequestId: 'req-dup', parentController: new AbortController(), chatId: 'chat-v24', name: 'same', depth: 1 });
        manager.finishSubagent(first.key, 'completed');
        expect(dupRuntime.checkSpawn({ name: 'same' })).toMatchObject({ ok: false, code: 'duplicate_subagent_name' });
        expect(runtime.checkSpawn({ name: 'other' })).toMatchObject({ ok: false, code: 'subagent_limit' });
    });

    test('AC-17: configurable maxConcurrent=1 rejects the 2nd concurrently running child; after the 1st finishes a new child is allowed', () => {
        const runStore = getDefaultRunStore();
        const runtime = createDelegationRuntime({
            run: { runId: 'run-c1', header: { rootRunId: 'run-c1' } },
            chatId: 'chat-v24', requestId: 'req-c1', depth: 0,
            controller: new AbortController(), runStore, broker: getApprovalBroker(),
            emitter: { emit: () => {} }, workspace: workspace(),
            getPermissionMode: () => 'standard',
            settings: settingsWith({ maxConcurrent: 1 }), subagents: settingsWith({ maxConcurrent: 1 }).subagents,
            shared: { reply: () => {} }
        });
        const first = manager.registerSubagent({ rootRunId: 'run-c1', parentRunId: 'run-c1', parentRequestId: 'req-c1', parentController: new AbortController(), chatId: 'chat-v24', name: 'one', depth: 1 });
        expect(runtime.checkSpawn({ name: 'two' })).toMatchObject({ ok: false, code: 'concurrency_limit' });
        manager.finishSubagent(first.key, 'completed');
        expect(runtime.checkSpawn({ name: 'two' })).toMatchObject({ ok: true });
    });
});

describe('AC-20 父子取消与退出清理（独立复核）', () => {
    test('shutdownAgentRuns cancels a running child and its pending approval, leaves no file and no active run', async () => {
        script = (body, messages) => {
            const last = messages[messages.length - 1] || {};
            if (last.role === 'user' && messageText(last.content).includes('CHILD-SHUT')) {
                const hasToolResult = messages.some(message => message.role === 'tool');
                if (!hasToolResult) return { toolCalls: [{ id: 'child_shut_write', name: 'write_file', args: { path: 'shutdown-never.txt', content: 'x' } }] };
                return { content: 'CHILD-SHUT-DONE' };
            }
            const hasToolResult = messages.some(message => message.role === 'tool');
            if (!hasToolResult) return { toolCalls: [{ id: 'sa_shut', name: 'subagent', args: { task: 'CHILD-SHUT task', name: 'slow' } }] };
            return { content: 'PARENT-SHUT-DONE' };
        };
        const events = [];
        let childApprovalSeen = false;
        const broker = getApprovalBroker();
        const event = {
            reply: (channel, data) => {
                events.push({ channel, data });
                if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                    if (data.tool === 'subagent') queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' }));
                    else if (data.tool === 'write_file' && data.subagent) childApprovalSeen = true;
                }
            }
        };
        const parentPromise = handleAgentRequest(event, makePayload({ requestId: 'req-shut', chatId: 'chat-v24' }));
        const deadline = Date.now() + 10000;
        while (!childApprovalSeen && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        expect(childApprovalSeen).toBe(true);
        await shutdownAgentRuns(500);
        await parentPromise;
        expect(getActiveAgentRunCount()).toBe(0);
        expect(manager.getActiveSubagentCount()).toBe(0);
        const agent = agentEvents(events);
        const endEvent = agent.find(data => data.type === 'agent-subagent-end');
        expect(endEvent).toMatchObject({ name: 'slow', stopReason: 'cancelled', status: 'cancelled' });
        expect(fs.existsSync(path.join(workspaceDir, 'shutdown-never.txt'))).toBe(false);
        // no pending approval remains
        expect(broker.pending.size).toBe(0);
    });
});

describe('AC-21/AC-22 用量观测与重启对账（独立复核）', () => {
    test('AC-21: nested grandchild usage is included exactly once in the child and in the parent (no double counting)', async () => {
        getAgentSettings.mockReturnValue(settingsWith({ maxDepth: 2 }));
        const childCalls = { n: 0 };
        const parentCalls = { n: 0 };
        script = (body, messages) => {
            const lastUser = [...messages].reverse().find(message => message.role === 'user');
            const text = messageText(lastUser && lastUser.content);
            if (text.includes('GRAND-NEST')) {
                return { content: 'GRAND-NEST-DONE', usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } };
            }
            if (text.includes('CHILD-NEST')) {
                childCalls.n += 1;
                if (childCalls.n === 1) {
                    return { toolCalls: [{ id: 'grand_nest', name: 'subagent', args: { task: 'GRAND-NEST task', name: 'grand' } }], usage: { prompt_tokens: 8, completion_tokens: 12, total_tokens: 20 } };
                }
                return { content: 'CHILD-NEST-DONE', usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } };
            }
            parentCalls.n += 1;
            if (parentCalls.n === 1) {
                return { toolCalls: [{ id: 'child_nest', name: 'subagent', args: { task: 'CHILD-NEST task', name: 'child' } }], usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 } };
            }
            return { content: 'PARENT-NEST-DONE', usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } };
        };
        const { events } = await send(makePayload({ requestId: 'req-nest', chatId: 'chat-v24' }), () => 'allow_once');
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.finalText).toBe('PARENT-NEST-DONE');
        // Parent own 10 + 5 = 15; child total = 20 + 5 + 30 = 55; parent total = 70.
        expect(terminal.data.usageTotal.total_tokens).toBe(70);
        const ends = agent.filter(data => data.type === 'agent-subagent-end');
        const childEnd = ends.find(data => data.name === 'child');
        const grandEnd = ends.find(data => data.name === 'grand');
        expect(childEnd.usage.total_tokens).toBe(55);
        expect(grandEnd.usage.total_tokens).toBe(30);
        const parentRecords = readRunRecords(terminal.data.agentRunId);
        expect(parentRecords.at(-1)).toMatchObject({ type: 'run-end', status: 'completed', usageTotal: { total_tokens: 70 } });
        // Parent assistant records only contain its own usage (10, 5), never the child's.
        const parentAssistantUsages = parentRecords.filter(record => record.type === 'assistant').map(record => record.usage && record.usage.total_tokens);
        expect(parentAssistantUsages).toEqual([10, 5]);
    });

    test('AC-22: both parent and child running -> both interrupted (child reason parent_interrupted); no child message; child run not continuable', async () => {
        const dir = path.join(baseDir, 'runs-recover');
        const first = new RunStore({ baseDir: dir });
        const parent = first.createRun({ chatId: 'chat-r', requestId: 'req-r', providerId: 'p', modelName: 'm', workspace: workspace(), startedAt: 1, maxSteps: 6, permissionMode: 'standard' });
        const child = first.createRun({
            chatId: 'chat-r', requestId: 'req-r#sa1', providerId: 'p', modelName: 'm', workspace: workspace(), startedAt: 2, maxSteps: 12, permissionMode: 'standard',
            parentRunId: parent.runId, rootRunId: parent.runId, depth: 1, name: 'worker', task: 'do work'
        });
        first.appendRecord(parent.runId, { type: 'subagent-start', subagentId: 'sa-1', runId: child.runId, name: 'worker', depth: 1, task: 'do work', permissionMode: 'standard' });
        first.appendRecord(parent.runId, { type: 'approval-request', approvalId: 'ap-x', callId: 'c-x', tool: 'subagent' });
        const restarted = new RunStore({ baseDir: dir });
        const marked = restarted.markInterruptedRuns();
        expect(marked).toBe(2);
        expect(restarted.getRunInfo(parent.runId).status).toBe('interrupted');
        expect(restarted.getRunInfo(child.runId).status).toBe('interrupted');
        const childEnd = restarted.getRunInfo(child.runId).end;
        expect(childEnd).toMatchObject({ status: 'interrupted', reason: 'parent_interrupted' });
        const parentEnd = restarted.getRunInfo(parent.runId).end;
        expect(parentEnd.status).toBe('interrupted');
        expect(parentEnd.reason).toBeUndefined();
        // reconcileChats: no message is created for the child; parent message gets the subagent card.
        const chats = [{ id: 'chat-r', messages: [] }];
        restarted.reconcileChats(chats);
        expect(chats[0].messages).toHaveLength(1);
        expect(chats[0].messages[0].agent.runId).toBe(parent.runId);
        expect(chats[0].messages[0].agent.subagents).toEqual(expect.arrayContaining([expect.objectContaining({ subagentId: 'sa-1', name: 'worker', status: 'interrupted' })]));
        // buildRunSummary on the interrupted parent reports the child as interrupted (not running).
        const summary = restarted.summarizeRun(parent.runId);
        expect(summary.agent.subagents[0].status).toBe('interrupted');
        // A child run is not continuable: loop rejects before creating any run.
        process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = dir;
        resetDefaultRunStore();
        script = () => ({ content: 'SHOULD-NOT-RUN' });
        const events = [];
        await handleAgentRequest({ reply: (channel, data) => events.push({ channel, data }) }, makePayload({
            requestId: 'req-cont-child', chatId: 'chat-r', continueFromRunId: child.runId
        }));
        const terminal = events.find(item => item.channel === 'stream-error' || item.channel === 'stream-end');
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data.code).toBe('subagent_not_continuable');
        expect(requests).toHaveLength(0);
        const runsAfter = restarted.listRuns({ chatId: 'chat-r', includeSubagents: true });
        expect(runsAfter).toHaveLength(2);
    });
});

// ------------------------------------------------------------ renderer (VM)
class FakeElement {
    constructor(tag) {
        this.tagName = String(tag || '').toUpperCase();
        this.children = [];
        this.dataset = {};
        this.style = {};
        this.attributes = {};
        this.listeners = {};
        this._text = '';
        this.className = '';
        this.hidden = false;
        this.open = false;
        this.disabled = false;
        this.title = '';
        this.parentNode = null;
    }
    get childNodes() { return this.children; }
    get firstChild() { return this.children[0] || null; }
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
    set textContent(value) { this._text = String(value == null ? '' : value); this.children.length = 0; }
    set innerHTML(value) { this._text = String(value == null ? '' : value); this.children.length = 0; }
    get innerHTML() { return this._text; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    insertBefore(child, ref) { child.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); return child; }
    replaceWith(next) { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children[i] = next; next.parentNode = this.parentNode; }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
    get isConnected() { return !!this.parentNode; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
        const classes = String(selector || '').split(',').map(part => {
            const trimmed = part.trim();
            const dot = trimmed.lastIndexOf('.');
            return dot >= 0 ? trimmed.slice(dot + 1) : trimmed;
        });
        const found = [];
        const visit = node => {
            for (const child of node.children || []) {
                const list = String(child.className || '').split(/\s+/);
                if (classes.some(name => list.includes(name))) found.push(child);
                visit(child);
            }
        };
        visit(this);
        return found;
    }
    closest() { return null; }
    contains() { return false; }
    focus() {}
    get classList() {
        const el = this;
        return {
            add(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.add(n)); el.className = [...set].join(' '); },
            remove(...names) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); names.forEach(n => set.delete(n)); el.className = [...set].join(' '); },
            toggle(name, force) { const set = new Set(el.className.split(/\s+/).filter(Boolean)); const on = force === undefined ? !set.has(name) : !!force; if (on) set.add(name); else set.delete(name); el.className = [...set].join(' '); },
            contains(name) { return el.className.split(/\s+/).includes(name); }
        };
    }
}
function walk(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) walk(child, out);
    return out;
}
function setupAgentUi() {
    const document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        readyState: 'complete',
        body: new FakeElement('body'),
        execCommand: () => false
    };
    const context = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: {}, chats: [], agentWorkspaces: [] },
        window: {}, navigator: {},
        renderMarkdownSafe: text => text,
        Agent: {}, showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../src/js/agentUi.js'), 'utf8'), context, { filename: 'agentUi.js' });
    return { c: context, AgentUi: vm.runInContext('AgentUi', context) };
}
function setupRendererAgent() {
    const context = vm.createContext({
        state: { settings: {}, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false, agentWorkspaces: [] },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: {} },
        console, TextEncoder, Uint8Array,
        setTimeout: () => 1, clearTimeout: () => {},
        showNotification: () => {},
        scrollRequestToBottom: () => {},
        updateActiveRequestStatus: () => {}
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../src/js/agent.js'), 'utf8'), context, { filename: 'agent.js' });
    return { c: context, Agent: vm.runInContext('Agent', context) };
}
const baseSub = overrides => ({
    subagentId: 'sa-1', name: 'reviewer', depth: 1, task: '审查错误处理',
    permissionMode: 'standard', permissionTightened: false, parentPermissionMode: 'standard',
    maxSteps: 12, workspace: { name: '默认工作区' }, runId: 'child-run-1',
    status: 'running', step: 2, lastToolTitle: 'read_file', durationMs: 1500,
    usage: { total_tokens: 1234 }, outputPreview: '完成', output: '完成', truncated: false, diagnostic: '',
    ...overrides
});

describe('AC-12/13/14/15 渲染器独立复核（VM）', () => {
    test('AC-12: card shows name/task/status/duration/tokens; all 9 statuses have labels; failed alias; unknown -> error', () => {
        const { AgentUi } = setupAgentUi();
        const card = AgentUi.createSubagentCard(baseSub());
        expect(card.element.dataset.subagentId).toBe('sa-1');
        expect(card.nameEl.textContent).toBe('reviewer');
        expect(card.taskEl.textContent).toBe('审查错误处理');
        expect(card.statusText.textContent).toBe('运行中');
        expect(card.tokensEl.textContent).toBe('1,234 tokens');
        expect(card.durationEl.textContent).toBe('1.5s');
        const expected = { pending: '等待启动', running: '运行中', awaiting_approval: '等待审批', completed: '已完成', error: '执行出错', cancelled: '已停止', interrupted: '已中断', max_steps: '已达步数上限', budget_exceeded: '超出预算' };
        for (const [status, label] of Object.entries(expected)) {
            const built = AgentUi.createSubagentCard(baseSub({ status }));
            expect(built.statusText.textContent).toBe(label);
            expect(built.element.dataset.status).toBe(status);
        }
        const failed = AgentUi.createSubagentCard(baseSub({ status: 'failed' }));
        expect(failed.element.dataset.status).toBe('error');
        const unknown = AgentUi.createSubagentCard(baseSub({ status: 'weird' }));
        expect(unknown.element.dataset.status).toBe('error');
        expect(unknown.element.dataset.rawStatus).toBe('weird');
    });

    test('AC-13: history restores card with data-history=true, no spin/progress; no subagents -> no card', () => {
        const { AgentUi } = setupAgentUi();
        AgentUi._runUiState = new Map();
        const wrapper = new FakeElement('div');
        wrapper.className = 'agent-message';
        const scroll = new FakeElement('div');
        scroll.className = 'message-scroll';
        wrapper.appendChild(scroll);
        AgentUi.appendHistoryTimeline(wrapper, {
            runId: 'run-hist', status: 'completed',
            subagents: [{ subagentId: 'sa-1', name: 'reviewer', depth: 1, task: '审查', status: 'completed', durationMs: 1000, usage: { total_tokens: 50 }, outputPreview: 'done' }]
        });
        const cards = walk(scroll).filter(node => String(node.className || '').split(/\s+/).includes('agent-subagent-card'));
        expect(cards).toHaveLength(1);
        expect(cards[0].dataset.history).toBe('true');
        expect(walk(cards[0]).some(node => String(node.className || '').includes('agent-spin'))).toBe(false);
        const wrapper2 = new FakeElement('div');
        const scroll2 = new FakeElement('div');
        scroll2.className = 'message-scroll';
        wrapper2.appendChild(scroll2);
        AgentUi.appendHistoryTimeline(wrapper2, { runId: 'run-hist-2', status: 'completed' });
        expect(walk(scroll2).some(node => String(node.className || '').split(/\s+/).includes('agent-subagent-card'))).toBe(false);
    });

    test('AC-14/AC-15: statusText shows child awaiting approval and running count; collapse-all includes subagent cards', () => {
        const { Agent } = setupRendererAgent();
        const awaiting = Agent.statusText({ phase: 'x', agentState: {
            maxSteps: 20, currentStep: 1, toolCalls: {}, toolOrder: [],
            subagents: [{ subagentId: 'sa-1', name: 'reviewer', status: 'awaiting_approval' }]
        } });
        expect(awaiting).toContain('等待审批（子 Agent「reviewer」）');
        const running = Agent.statusText({ phase: 'x', agentState: {
            maxSteps: 20, currentStep: 1, toolCalls: {}, toolOrder: [],
            subagentMaxConcurrent: 2,
            subagents: [{ subagentId: 'sa-1', name: 'a', status: 'running' }]
        } });
        expect(running).toContain('正在等待子 Agent（1/2 运行中）');
        const { AgentUi } = setupAgentUi();
        const processEl = new FakeElement('details');
        processEl.className = 'agent-process';
        const subCard = new FakeElement('details');
        subCard.className = 'agent-subagent-card';
        subCard.open = true;
        const body = new FakeElement('div');
        body.className = 'agent-process-body';
        body.appendChild(subCard);
        processEl.appendChild(body);
        const shell = AgentUi.createProcessShell();
        processEl.appendChild(shell.details);
        // The collapse-all handler queries the closest scope; FakeElement.closest returns null, so
        // verify the selector includes subagent cards (static contract) and the collapse button exists.
        const collapseSrc = fs.readFileSync(path.join(__dirname, '../../src/js/agentUi.js'), 'utf8');
        expect(collapseSrc).toContain('details.agent-subagent-card');
        expect(shell.collapseAllBtn.textContent).toBe('收起全部');
        // syncSubagentCards appends in start order and renders no card when empty
        const ui = { processBody: body, subagentNodes: new Map(), subagentSignatures: new Map() };
        AgentUi.syncSubagentCards(ui, { subagents: [{ subagentId: 'sa-1', name: 'a', status: 'running' }, { subagentId: 'sa-2', name: 'b', status: 'running' }] });
        expect(ui.subagentNodes.size).toBe(2);
        AgentUi.syncSubagentCards(ui, { subagents: [] });
        expect(ui.subagentNodes.size).toBe(0);
    });

    test('AC-23: export schemaVersion stays 2; legacy run header reads as a root run without rewriting the file', () => {
        const exportSource = fs.readFileSync(path.join(__dirname, '../../src/js/export.js'), 'utf8');
        expect(exportSource).toContain('schemaVersion: 2');
        const dir = path.join(baseDir, 'legacy-runs');
        fs.mkdirSync(dir, { recursive: true });
        const runId = 'run-legacy001';
        const header = { type: 'run-header', v: 1, runId, chatId: 'chat-l', requestId: 'req-l', providerId: 'p', modelName: 'm', workspace: null, startedAt: 1, maxSteps: 20, mode: 'agent' };
        fs.writeFileSync(path.join(dir, runId + '.jsonl'), JSON.stringify(header) + '\n' + JSON.stringify({ type: 'run-end', status: 'completed', endedAt: 2 }) + '\n');
        const store = new RunStore({ baseDir: dir });
        const info = store.getRunInfo(runId);
        expect(info.header).toMatchObject({ depth: 0, parentRunId: null, rootRunId: runId });
        const raw = fs.readFileSync(path.join(dir, runId + '.jsonl'), 'utf8');
        expect(raw).not.toContain('"depth"');
        expect(store.summarizeRun(runId).agent.subagents).toBeUndefined();
    });
});
