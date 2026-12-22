// v2.5 A: real handleAgentRequest loop access with Skills progressive disclosure
// (skill directory injection -> skill tool -> skill-loaded record).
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
const manager = require('../../src/js/main/agent/subagents/manager');
const skillsModule = require('../../src/js/main/agent/skills');

jest.setTimeout(30000);

let baseDir, workspaceDir, runsDir;

function settingsWith(skills = {}) {
    return {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        skills: { enabled: true, disabled: [], ...skills },
        subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 }
    };
}

function makePayload(extra = {}) {
    return {
        requestId: 'req-skills-1', chatId: 'chat-skills', providerId: 'prov-1', modelName: 'agent-model',
        systemPrompt: 'PARENT-SYSTEM', messages: [{ role: 'user', content: 'use a skill' }],
        enableThinking: false, mode: 'agent', workspaceId: 'ws-skills',
        agent: { maxSteps: 6 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: [],
        ...extra
    };
}

function writeReviewSkill(desc = 'Review code changes and report findings', body = 'FOLLOW THE CHECKLIST') {
    const dir = path.join(workspaceDir, '.chat-in-one', 'skills', 'review');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: review\ndescription: ' + JSON.stringify(desc) + '\n---\n' + body, 'utf8');
}

const agentEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const readRunRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);
function eventSend(decide) {
    const events = [];
    const broker = getApprovalBroker();
    const event = {
        reply: (channel, data) => {
            events.push({ channel, data });
            if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: decide ? decide(data) : 'allow_once' }));
            }
        }
    };
    return { event, events };
}

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    closeAllApprovals();
    skillsModule.refreshSkillCache();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-skills-loop-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    getStore.mockReturnValue({ get: key => key === 'agentWorkspaces' ? [{ id: 'ws-skills', name: 'ws', path: workspaceDir }] : undefined, set: jest.fn() });
    getAgentSettings.mockReturnValue(settingsWith());
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'stored-secret-key' });
    fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
    fetchRoundWithFallback.mockClear();
    consumeResponse.mockClear();
});

afterEach(() => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    skillsModule.refreshSkillCache();
    resetDefaultRunStore();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

describe('v2.5 A loop: skill directory injection + skill tool + skill-loaded record', () => {
    test('system prompt lists only name+description, skill tool returns body and writes skill-loaded', async () => {
        writeReviewSkill();
        let index = 0;
        consumeResponse.mockImplementation(async (response) => {
            if (index === 0) {
                index++;
                return { content: '', reasoning: '', toolCalls: [{ id: 'call_skill_1', name: 'skill', args: JSON.stringify({ name: 'review' }) }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'agent-model', finishReason: 'tool_calls' };
            }
            index++;
            return { content: 'SKILL-TEST-DONE', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'agent-model', finishReason: 'stop' };
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload());
        const agent = agentEvents(events);
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('SKILL-TEST-DONE');
        const seen = fetchRoundWithFallback.mock.calls.map(call => JSON.stringify(call[2]));

        // The first request's system message contains the directory but NOT the body.
        expect(seen[0]).toContain('[技能目录｜以下为可选指令');
        expect(seen[0]).toContain('- review: Review code changes and report findings');
        expect(seen[0]).not.toContain('FOLLOW THE CHECKLIST');
        // The skill tool is in the tool list.
        expect(seen[0]).toContain('"name":"skill"');
        // No approval was requested for the auto skill tool.
        expect(agent.some(data => data.type === 'agent-approval-request')).toBe(false);

        const callEvent = agent.find(data => data.type === 'agent-tool-call' && data.tool === 'skill');
        expect(callEvent).toBeTruthy();
        expect(callEvent.permission).toBe('auto');
        expect(callEvent.target).toMatchObject({ name: 'review' });
        const resultEvent = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'skill');
        expect(resultEvent.status).toBe('ok');
        const previewPayload = JSON.parse(resultEvent.outputPreview);
        expect(previewPayload.content).toContain('<skill_content name="review">');
        expect(previewPayload.content).toContain('FOLLOW THE CHECKLIST');

        const runId = terminal.data.agentRunId;
        const records = readRunRecords(runId);
        const loaded = records.find(record => record.type === 'skill-loaded');
        expect(loaded).toMatchObject({ type: 'skill-loaded', step: 1, callId: 'call_skill_1', name: 'review', truncated: false });
        expect(loaded.chars).toBeGreaterThan(0);
    });

    test('skills.enabled=false -> no directory, no skill tool; skill-disabled list removes one skill from the directory', async () => {
        writeReviewSkill();
        let index = 0;
        consumeResponse.mockImplementation(async (response) => {
            index++;
            if (index === 1) return { content: '', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' };
            return { content: 'DONE', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' };
        });
        getAgentSettings.mockReturnValue(settingsWith({ enabled: false }));
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-skills-off', chatId: 'chat-skills' }));
        const firstOff = fetchRoundWithFallback.mock.calls.length;
        expect(firstOff).toBeGreaterThan(0);
        expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0][2])).not.toContain('技能目录');
        expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0][2])).not.toContain('"name":"skill"');

        // Disabling one skill removes it from the directory but leaves the (now empty) block out.
        getAgentSettings.mockReturnValue(settingsWith({ disabled: ['review'] }));
        consumeResponse.mockClear();
        index = 0;
        consumeResponse.mockImplementation(async () => {
            index++;
            return index === 1 ? { content: 'DONE2', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' } : null;
        });
        const second = eventSend();
        await handleAgentRequest(second.event, makePayload({ requestId: 'req-skills-disabled', chatId: 'chat-skills' }));
        expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0][2])).not.toContain('- review:');
        expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0][2])).not.toContain('"name":"skill"');
    });

    test('noTools and external backend never see a skills directory', async () => {
        writeReviewSkill();
        consumeResponse.mockImplementation(async () => ({ content: 'PLAIN', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' }));
        const noTools = eventSend();
        await handleAgentRequest(noTools.event, makePayload({ requestId: 'req-skills-notools', noTools: true }));
        expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0][2])).not.toContain('技能目录');

        consumeResponse.mockClear();
        const ext = eventSend();
        await handleAgentRequest(ext.event, makePayload({ requestId: 'req-skills-ext', backend: 'codex-cli' }));
        expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0] ? fetchRoundWithFallback.mock.calls[0][2] : {})).not.toContain('技能目录');
    });

    test('project skills emit one project_skills_loaded info notice; no skills -> no notice', async () => {
        writeReviewSkill();
        consumeResponse.mockResolvedValue({ content: 'PROJECT-DONE', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' });
        let send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-skills-project', chatId: 'chat-skills-project' }));
        let agent = agentEvents(send.events);
        const notices = agent.filter(data => data.type === 'agent-notice' && data.code === 'project_skills_loaded');
        expect(notices).toHaveLength(1);
        expect(notices[0].level).toBe('info');
        expect(notices[0].message).toContain('1 个项目技能');
        let terminal = send.events.find(item => item.channel === 'stream-end');
        expect(readRunRecords(terminal.data.agentRunId).some(record => record.type === 'notice' && record.code === 'project_skills_loaded')).toBe(true);

        // No skills on disk -> no project-skills notice (system prompt stays byte-identical to v2.4.0).
        fs.rmSync(path.join(workspaceDir, '.chat-in-one'), { recursive: true, force: true });
        skillsModule.refreshSkillCache();
        consumeResponse.mockClear();
        consumeResponse.mockResolvedValue({ content: 'NO-SKILL-DONE', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' });
        send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-skills-none', chatId: 'chat-skills-none' }));
        agent = agentEvents(send.events);
        expect(agent.some(data => data.type === 'agent-notice' && data.code === 'project_skills_loaded')).toBe(false);
    });

    test('skill discovery failure emits a warn notice + run record instead of silently dropping all skills', async () => {
        consumeResponse.mockResolvedValue({ content: 'FAIL-DONE', reasoning: '', toolCalls: [], usage: null, model: 'agent-model', finishReason: 'stop' });
        const spy = jest.spyOn(skillsModule, 'discoverSkills').mockImplementation(() => { throw new Error('boom'); });
        try {
            const { event, events } = eventSend();
            await handleAgentRequest(event, makePayload({ requestId: 'req-skills-fail', chatId: 'chat-skills-fail' }));
            const agent = agentEvents(events);
            const notice = agent.find(data => data.type === 'agent-notice' && data.code === 'skill_discovery_failed');
            expect(notice).toBeTruthy();
            expect(notice.level).toBe('warn');
            expect(notice.message).toContain('技能发现失败');
            const terminal = events.find(item => item.channel === 'stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(readRunRecords(terminal.data.agentRunId).some(record => record.type === 'notice' && record.code === 'skill_discovery_failed')).toBe(true);
            expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0][2])).not.toContain('技能目录');
            expect(JSON.stringify(fetchRoundWithFallback.mock.calls[0][2])).not.toContain('"name":"skill"');
        } finally {
            spy.mockRestore();
        }
    });
});
