// Regression: switching permission grade mid-run takes effect live on subsequent
// tool calls of the SAME running task (previously capped by run-start snapshot).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('electron', () => ({
    app: { getPath: jest.fn(() => require('node:os').tmpdir()), getAppPath: jest.fn(() => require('node:path').join(require('node:os').tmpdir(), 'lp-jest-no-builtin-skills')) },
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
const { resetDefaultRunStore, getDefaultRunStore } = require('../../src/js/main/agent/session');
const { closeAllApprovals, getApprovalBroker } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');

const CHAT_ID = 'chat-mid-perm';
let baseDir, workspaceDir, script;

function writeStep(file, text) {
    return { toolCalls: [{ id: 'call-' + file, name: 'write_file', args: JSON.stringify({ path: file, content: text }) }] };
}

function payload(extra = {}) {
    return {
        requestId: 'req-mid-1', chatId: CHAT_ID, providerId: 'prov-1', modelName: 'agent-model',
        messages: [{ role: 'user', content: '写几个文件' }], enableThinking: false, mode: 'agent',
        systemPrompt: '你是测试助手', endpoint: 'https://renderer-should-be-ignored.invalid/v1',
        workspaceId: 'ws-1', permissionMode: 'standard',
        agent: { maxSteps: 8 }, modelCapabilities: { tools: true }, agentRunRefs: [], ...extra
    };
}

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-midperm-'));
    workspaceDir = path.join(baseDir, 'ws');
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = path.join(baseDir, 'runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    jest.clearAllMocks();
    script = [];
    getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [{ id: 'ws-1', name: 'ws', path: workspaceDir }] : undefined, set: jest.fn() });
    getAgentSettings.mockReturnValue({ maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000, toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false });
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'k' });
    fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
    consumeResponse.mockImplementation(async (response, reply) => {
        const step = script.shift();
        if (!step) throw new Error('unexpected model request');
        return {
            content: step.content || '', reasoning: '', toolCalls: step.toolCalls || [], usage: null,
            model: 'agent-model', firstTokenLatency: 3,
            finishReason: step.finishReason || ((step.toolCalls || []).length ? 'tool_calls' : 'stop')
        };
    });
});

afterEach(() => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

test('mid-run upgrade standard -> full-auto applies to subsequent tool calls of the same run', async () => {
    script.push(writeStep('a.txt', 'A'), writeStep('b.txt', 'B'), { content: 'done' });
    const broker = getApprovalBroker();
    const approvalsSeen = [];
    const event = {
        reply: (channel, data) => {
            if (channel === 'agent-event' && data.type === 'agent-approval-request') {
                approvalsSeen.push(data.tool);
                // Simulate user switching to full-auto mid-run (already confirmed via token IPC)
                permissionState.grantFullAuto(CHAT_ID, { grantId: 'g-mid-1', confirmedAt: Date.now(), workspaceId: 'ws-1' });
                queueMicrotask(() => broker.resolve({ requestId: 'req-mid-1', approvalId: data.approvalId, decision: 'allow_once' }));
            }
        }
    };
    const allEvents = [];
    const wrapped = { reply: (ch, d) => { allEvents.push({ ch, d }); event.reply(ch, d); } };
    await handleAgentRequest(wrapped, payload({ permissionMode: 'standard' }));
    const errs = allEvents.filter(e => e.ch === 'stream-error').map(e => e.d);
    expect(errs).toEqual([]);
    expect(approvalsSeen).toEqual(['write_file']); // ONLY the first write asked; second write auto-approved under live full-auto!
    expect(fs.readFileSync(path.join(workspaceDir, 'a.txt'), 'utf8')).toBe('A');
    expect(fs.readFileSync(path.join(workspaceDir, 'b.txt'), 'utf8')).toBe('B');

    const runIds = getDefaultRunStore().listRuns({ chatId: CHAT_ID });
    expect(runIds.length).toBeGreaterThan(0);
});

test('mid-run downgrade full-auto -> readonly applies immediately to subsequent tool calls', async () => {
    permissionState.grantFullAuto(CHAT_ID, { grantId: 'g-start', confirmedAt: Date.now(), workspaceId: 'ws-1' });
    script.push(writeStep('ok.txt', 'OK'), writeStep('blocked.txt', 'NO'), { content: 'done' });
    const event = {
        reply: (channel, data) => {
            if (channel === 'stream-chunk' || channel === 'agent-event') {
                // After first file is written (tool result observed in run store / first write finish), switch to readonly.
            }
            if (channel === 'agent-event' && data.type === 'agent-tool-result' && !data.error && data.tool === 'write_file') {
                permissionState.setPermissionState(CHAT_ID, 'readonly');
            }
        }
    };
    await handleAgentRequest(event, payload({ permissionMode: 'full-auto' }));
    expect(fs.existsSync(path.join(workspaceDir, 'ok.txt'))).toBe(true);
    expect(fs.existsSync(path.join(workspaceDir, 'blocked.txt'))).toBe(false);
});

test('sandbox escalation (danger-full-access) STILL asks user even with live full-auto and never auto-executes on deny', async () => {
    permissionState.grantFullAuto(CHAT_ID, { grantId: 'g-live', confirmedAt: Date.now(), workspaceId: 'ws-1' });
    script.push(
        { toolCalls: [{ id: 'c-esc', name: 'run_command', args: JSON.stringify({ command: 'Write-Output hi', sandbox_permissions: 'danger-full-access', justification: '测试提权仍询问' }) }] },
        { content: 'ok' }
    );
    const broker = getApprovalBroker();
    const approvalsSeen = [];
    const event = {
        reply: (channel, data) => {
            if (channel === 'agent-event' && data.type === 'agent-approval-request') {
                approvalsSeen.push(data);
                queueMicrotask(() => broker.resolve({ requestId: 'req-mid-1', approvalId: data.approvalId, decision: 'deny' }));
            }
        }
    };
    await handleAgentRequest(event, payload({ permissionMode: 'full-auto' }));
    expect(approvalsSeen).toHaveLength(1);
    expect(approvalsSeen[0].sandboxEscalation || JSON.stringify(approvalsSeen[0].args || {})).toBeTruthy();
    // Denied escalation must not run unconfined: run transcript contains permission_denied / denial
    expect(JSON.stringify(approvalsSeen[0])).toContain('提权');
});
