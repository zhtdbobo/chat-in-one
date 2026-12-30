// DSH-style per-command danger-full-access escalation through real handleAgentRequest + ApprovalBroker:
// never skipped by full-auto policy or session tool grants; explicit user allow_once runs once
// unconfined without caching session grants; deny never executes.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('electron', () => ({
    app: { getPath: jest.fn(() => require('node:os').tmpdir()) },
    safeStorage: { isEncryptionAvailable: jest.fn(() => false) }
}));

jest.mock('../../src/js/main/modelTransport', () => {
    const actual = jest.requireActual('../../src/js/main/modelTransport');
    return { ...actual, fetchRoundWithFallback: jest.fn(), consumeResponse: jest.fn() };
});

jest.mock('../../src/js/main/store', () => ({
    resolveStoredProvider: jest.fn(),
    getAgentSettings: jest.fn(),
    getStore: jest.fn(),
    DEFAULT_AGENT_SETTINGS: { maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000, toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false }
}));

const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const approvalMemory = require('../../src/js/main/agent/approvalMemory');
const sandbox = require('../../src/js/main/agent/sandbox');

jest.setTimeout(30000);

let baseDir, workspaceDir, runsDir, provider;

beforeEach(() => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esc-loop-'));
    workspaceDir = path.join(baseDir, 'ws');
    runsDir = path.join(baseDir, 'runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    permissionState.clearAllPermissionStates();
    approvalMemory.clearAllToolGrants();
    closeAllApprovals();
    provider = {
        id: 'prov-1', name: 'P1', endpoint: 'https://stored.invalid/v1',
        allModels: JSON.stringify([{ id: 'm1', contextWindow: 128000, capabilities: { tools: true } }]), apiKey: 'k'
    };
    getStore.mockReturnValue({
        get: key => key === 'agentWorkspaces' ? [{ id: 'ws-esc', name: 'ESC-WS', path: workspaceDir }] : (key === 'settings' ? { providers: [provider], agent: {} } : undefined)
    });
    getAgentSettings.mockImplementation(() => ({
        maxSteps: 10, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        skills: { enabled: false, disabled: [] },
        subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 }
    }));
    resolveStoredProvider.mockReturnValue(provider);
    fetchRoundWithFallback.mockReset();
    consumeResponse.mockReset();
    // Keep sandbox policy pre-check harmless; approved escalation never calls confine anyway.
    jest.spyOn(sandbox, 'prepareWorkspaceAccess').mockResolvedValue({ ok: true, daclOk: true, labelApplied: true });
});

afterEach(() => {
    jest.restoreAllMocks();
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    approvalMemory.clearAllToolGrants();
    resetDefaultRunStore();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

function scriptEscalationCalls(command, callsOut) {
    const toolCallsPlan = Array.isArray(command) ? command : [{ args: command }];
    let mainIdx = 0;
    fetchRoundWithFallback.mockImplementation(async (endpoint, key, body) => {
        const isSummary = !body.tools || body.tools.length === 0;
        if (isSummary) return { __sum: true };
        callsOut.push(body);
        mainIdx++;
        if (mainIdx <= toolCallsPlan.length) return { __main: true, idx: mainIdx };
        return { __final: true };
    });
    consumeResponse.mockImplementation(async res => {
        if (res.__sum) return { content: '', toolCalls: [] };
        if (res.__main) {
            const item = toolCallsPlan[res.idx - 1];
            return { content: '', reasoning: '', toolCalls: [{ id: 'call_esc_' + res.idx, name: 'run_command', args: JSON.stringify(item.args) }], usage: null, finishReason: 'tool_calls' };
        }
        return { content: 'ESC_LOOP_DONE', reasoning: '', toolCalls: [], usage: null, finishReason: 'stop' };
    });
}

async function runWithApprovalScript({ chatId, requestId, decisions }) {
    const events = [];
    const broker = getApprovalBroker();
    let promptCount = 0;
    const decisionLog = [];
    const event = {
        reply: (channel, data) => {
            events.push({ channel, data });
            if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                const idx = promptCount++;
                decisionLog.push(data);
                const plan = decisions[Math.min(idx, decisions.length - 1)];
                queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, ...plan }));
            }
        }
    };
    await handleAgentRequest(event, {
        requestId, chatId, providerId: 'prov-1', modelName: 'm1', systemPrompt: 'SYS',
        messages: [{ role: 'user', content: '尝试沙箱外提权命令' }], enableThinking: false,
        workspaceId: 'ws-esc', permissionMode: 'full-auto',
        agent: { maxSteps: 8 }, modelCapabilities: { tools: true }, contextWindowTokens: 128000, agentRunRefs: []
    });
    const terminal = events.filter(e => e.channel === 'stream-end').at(-1);
    return { events, terminal, promptCount, decisionLog };
}

test('full-auto + session grant never auto-approves danger-full-access escalation; allow_once runs once unconfined without remember caching', async () => {
    const chatId = 'chat-esc-1';
    permissionState.grantFullAuto(chatId, { workspaceId: 'ws-esc' });
    approvalMemory.grantToolForSession(chatId, 'run_command'); // pre-existing session grant must NOT bypass escalation prompt

    const args = { command: 'echo ESC_ONCE_RAN', sandbox_permissions: 'danger-full-access', justification: '验证沙箱受限下的单次提权审批' };
    const bodies = [];
    scriptEscalationCalls(args, bodies);

    const r = await runWithApprovalScript({
        chatId, requestId: 'req-esc-1',
        decisions: [{ decision: 'allow_once', remember: true }]
    });
    expect(r.terminal.data.agentStatus).toBe('completed');
    expect(r.promptCount).toBe(1);
    expect(r.decisionLog[0].reason).toContain('无沙箱提权');
    expect(JSON.stringify(r.decisionLog[0].args)).toContain('danger-full-access');

    // Run JSONL: approval decision by user (not auto_full), tool executed with approved sandbox escalation.
    const runId = r.terminal.data.agentRunId;
    const records = fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const dec = records.find(x => x.type === 'approval-decision' && x.callId === 'call_esc_1');
    expect(dec).toMatchObject({ decision: 'allow_once', by: 'user' });
    const toolRes = records.find(x => x.type === 'tool-result' && x.callId === 'call_esc_1');
    expect(toolRes.status).toBe('ok');
    expect(toolRes.content).toContain('ESC_ONCE_RAN');
    expect(toolRes.content).toContain('danger-full-access');

    // remember:true during escalation must NOT grant persistent session tool memory.
    expect(approvalMemory.hasToolGrant(chatId, 'run_command')).toBe(true); // pre-grant still there (wasn't bypassed)

    // Fresh chat WITHOUT pre-grant: remember:true on escalation does not create session tool grant.
    const chatId2 = 'chat-esc-2';
    permissionState.grantFullAuto(chatId2, { workspaceId: 'ws-esc' });
    scriptEscalationCalls(args, []);
    const r2 = await runWithApprovalScript({ chatId: chatId2, requestId: 'req-esc-2', decisions: [{ decision: 'allow_once', remember: true }] });
    expect(r2.promptCount).toBe(1);
    expect(r2.terminal.data.agentStatus).toBe('completed');
    expect(approvalMemory.hasToolGrant(chatId2, 'run_command')).toBe(false);

    // Second escalation on chat2 still prompts even after first allow_once, and deny prevents execution.
    scriptEscalationCalls({ command: 'echo SHOULD_NOT_RUN_ESC', sandbox_permissions: 'danger-full-access', justification: '第二次申请验证拒绝不执行' }, []);
    const r3 = await runWithApprovalScript({ chatId: chatId2, requestId: 'req-esc-3', decisions: [{ decision: 'deny' }] });
    expect(r3.promptCount).toBe(1);
    const records3 = fs.readFileSync(path.join(runsDir, r3.terminal.data.agentRunId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const tr3 = records3.find(x => x.type === 'tool-result' && x.callId === 'call_esc_1');
    expect(JSON.parse(tr3.content)).toMatchObject({ ok: false });
    expect(tr3.content).toContain('permission_denied');
    expect(tr3.content).not.toContain('SHOULD_NOT_RUN_ESC\r\n');
});
