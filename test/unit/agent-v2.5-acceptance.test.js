// v2.5 独立验收测试（测试工程师，2026-12-22，HEAD 4144db4）
//
// 独立于客户端开发测试：只新增本文件，不改既有断言。覆盖 A（Skills）、B（工具输出管理）、
// C（上下文压力）、D（v2.4 遗留清理）中工单点名「重点独立核验」的行为，优先真实链路
// （真实 handleAgentRequest + 真实 RunStore + 真实磁盘技能/spill 文件 + 渲染器 VM）。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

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
const { resetDefaultRunStore, RunStore } = require('../../src/js/main/agent/session');
const { getApprovalBroker, closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');
const manager = require('../../src/js/main/agent/subagents/manager');
const budgetModule = require('../../src/js/main/agent/subagents/budget');
const skills = require('../../src/js/main/agent/skills');
const context = require('../../src/js/main/agent/context');
const spill = require('../../src/js/main/agent/spill');
const outputPolicy = require('../../src/js/main/agent/outputPolicy');
const contextBudget = require('../../src/js/main/agent/contextBudget');
const permissions = require('../../src/js/main/agent/permissions');
const { createSkillTool } = require('../../src/js/main/agent/tools/skills');
const { createReadSpillTool, prepareReadSpill, executeReadSpill } = require('../../src/js/main/agent/tools/spill');

const repoRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(repoRoot, 'src');

jest.setTimeout(30000);

let baseDir;
let workspaceDir;
let runsDir;

function settingsWith(extra = {}) {
    return {
        maxSteps: 20, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000,
        toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false, llmRetryMax: 0,
        skills: { enabled: true, disabled: [] },
        subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 },
        ...extra
    };
}

function makePayload(extra = {}) {
    return {
        requestId: 'req-ac25-1', chatId: 'chat-ac25', providerId: 'prov-1', modelName: 'agent-model',
        systemPrompt: 'SYS', messages: [{ role: 'user', content: 'v2.5 acceptance' }],
        enableThinking: false, mode: 'agent', workspaceId: 'ws-ac25',
        agent: { maxSteps: 8 }, modelCapabilities: { tools: true }, contextWindowTokens: 100000, agentRunRefs: [],
        ...extra
    };
}

function writeSkillFile(base, rel, frontmatter, body = 'Skill body.') {
    const file = path.join(base, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = Object.entries(frontmatter).map(([key, value]) => {
        if (typeof value === 'boolean') return key + ': ' + (value ? 'true' : 'false');
        return key + ': ' + JSON.stringify(String(value));
    });
    fs.writeFileSync(file, '---\n' + lines.join('\n') + '\n---\n' + body, 'utf8');
    return file;
}

function writeWorkspaceSkill(name, frontmatter, body, root = '.chat-in-one/skills') {
    return writeSkillFile(path.join(workspaceDir, root), name + '/SKILL.md', frontmatter, body);
}

const agentEvents = events => events.filter(item => item.channel === 'agent-event').map(item => item.data);
const readRunRecords = runId => fs.readFileSync(path.join(runsDir, runId + '.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map(JSON.parse);
const lastRequestBody = i => fetchRoundWithFallback.mock.calls[i][2];

function eventSend() {
    const events = [];
    const broker = getApprovalBroker();
    const event = {
        reply: (channel, data) => {
            events.push({ channel, data });
            if (channel === 'agent-event' && data && data.type === 'agent-approval-request') {
                queueMicrotask(() => broker.resolve({ requestId: data.requestId, approvalId: data.approvalId, decision: 'allow_once' }));
            }
        }
    };
    return { event, events };
}

function modelStep(overrides = {}) {
    return { content: '', reasoning: '', toolCalls: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'agent-model', finishReason: 'stop', ...overrides };
}

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    closeAllApprovals();
    skills.refreshSkillCache();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-v25-accept-'));
    workspaceDir = path.join(baseDir, 'workspace');
    runsDir = path.join(baseDir, 'agent-runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# Demo\n');
    fs.writeFileSync(path.join(workspaceDir, 'small.txt'), 's'.repeat(100));
    fs.writeFileSync(path.join(workspaceDir, 'medium.txt'), 'm'.repeat(12000));
    fs.writeFileSync(path.join(workspaceDir, 'big.txt'), 'b'.repeat(30000));
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = runsDir;
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    getStore.mockReturnValue({
        get: key => key === 'agentWorkspaces' ? [{ id: 'ws-ac25', name: 'ws', path: workspaceDir }] : undefined,
        set: jest.fn()
    });
    getAgentSettings.mockReturnValue(settingsWith());
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://stored.invalid/v1', apiKey: 'accept-test-key' });
    fetchRoundWithFallback.mockReset();
    fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
    consumeResponse.mockReset();
});

afterEach(() => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    manager.resetSubagentManager();
    resetDefaultRunStore();
    skills.refreshSkillCache();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

// ===========================================================================
// A 阶段：Skills 渐进披露（AC-1..AC-6）
// ===========================================================================
describe('v2.5 独立验收 A：Skills', () => {
    test('AC-1 发现优先级（.chat-in-one > .agents）、非法定义被忽略，loop 发 skill_invalid 且合法技能仍注入目录', async () => {
        writeWorkspaceSkill('review', { name: 'review', description: 'workspace-desc' }, 'BODY-WORKSPACE');
        writeWorkspaceSkill('review', { name: 'review', description: 'agents-desc' }, 'BODY-AGENTS', '.agents/skills');
        writeWorkspaceSkill('bad', { name: 'bad', description: '' }, 'BAD-BODY');
        writeWorkspaceSkill('other', { name: 'other', description: 'other-desc' }, 'OTHER-BODY');

        consumeResponse.mockResolvedValue(modelStep({ content: 'AC1-DONE' }));
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ac1', chatId: 'chat-ac1' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('AC1-DONE');

        const body = JSON.stringify(lastRequestBody(0));
        expect(body).toContain('- other: other-desc');
        expect(body).toContain('- review: workspace-desc');
        expect(body).not.toContain('agents-desc');
        expect(body).not.toContain('- bad:');
        expect(body).not.toContain('BODY-WORKSPACE');

        const agent = agentEvents(events);
        const invalid = agent.filter(data => data.type === 'agent-notice' && data.code === 'skill_invalid');
        expect(invalid.length).toBeGreaterThanOrEqual(1);
        expect(invalid.some(item => String(item.message).includes('bad'))).toBe(true);
        expect(invalid.every(item => item.level === 'warn')).toBe(true);
    });

    // 缺陷（应修）：skills.js:245 使用了未定义的 root.realPath（应为闭包里的 rootReal），
    // 只要技能根下存在任何符号链接/junction，isSameOrInside(undefined, real) 就抛 TypeError：
    // discoverSkills 直接抛出（不返回 errors[]），loop 的 try/catch 把整次发现置空 -> 所有技能静默消失。
    // 预期行为（PRD AC-1/AC-3）：该符号链接被忽略并记录 skill_path_escape，其余技能正常可用。
    test('AC-1/AC-3 符号链接（junction）逃逸应被拒绝并忽略，且不影响其他合法技能', () => {
        writeWorkspaceSkill('good', { name: 'good', description: 'good-desc' }, 'GOOD-BODY');
        const outside = path.join(baseDir, 'outside');
        writeSkillFile(outside, 'evil/SKILL.md', { name: 'evil', description: 'escape' }, 'EVIL-BODY');
        fs.symlinkSync(path.join(outside, 'evil'), path.join(workspaceDir, '.chat-in-one', 'skills', 'evil'), 'junction');

        let result = null;
        let thrown = null;
        try {
            result = skills.discoverSkills({ workspacePath: workspaceDir, userDataDir: path.join(baseDir, 'userData'), appPath: path.join(baseDir, 'app') });
        } catch (error) {
            thrown = error;
        }
        expect(thrown).toBeNull();
        expect(result.skills.map(skill => skill.name)).toEqual(['good']);
        expect(result.errors.some(error => error.code === 'skill_path_escape')).toBe(true);
    });

    // v2.5 修复复验（V25-1/D1）：符号链接逃逸不再让 loop 静默丢失全部技能；
    // 合法技能仍注入目录、逃逸条目记 skill_invalid notice（而非 skill_discovery_failed）。
    test('复验 V25-1：loop 中 junction 逃逸被忽略，合法技能仍注入并提示 skill_invalid，不出现 skill_discovery_failed', async () => {
        writeWorkspaceSkill('good', { name: 'good', description: 'good-desc' }, 'GOOD-BODY');
        const outside = path.join(baseDir, 'outside-loop');
        writeSkillFile(outside, 'evil/SKILL.md', { name: 'evil', description: 'escape' }, 'EVIL-BODY');
        fs.symlinkSync(path.join(outside, 'evil'), path.join(workspaceDir, '.chat-in-one', 'skills', 'evil'), 'junction');

        consumeResponse.mockResolvedValue(modelStep({ content: 'V251-DONE' }));
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-v251', chatId: 'chat-v251' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        const body = JSON.stringify(lastRequestBody(0));
        expect(body).toContain('- good: good-desc');
        expect(body).toContain('"name":"skill"');
        expect(body).not.toContain('- evil:');
        expect(body).not.toContain('EVIL-BODY');
        const agent = agentEvents(events);
        const invalid = agent.filter(data => data.type === 'agent-notice' && data.code === 'skill_invalid');
        expect(invalid.some(item => String(item.message).includes('evil'))).toBe(true);
        expect(agent.some(data => data.type === 'agent-notice' && data.code === 'skill_discovery_failed')).toBe(false);
    });

    // v2.5 修复复验（V25-1）：discoverSkills 抛错时 loop 不再静默，发 warn notice + 记录并继续 run。
    test('复验 V25-1：技能发现抛错时发 skill_discovery_failed 警告 notice 与记录，run 继续完成', async () => {
        consumeResponse.mockResolvedValue(modelStep({ content: 'V251-FAIL-DONE' }));
        const spy = jest.spyOn(skills, 'discoverSkills').mockImplementationOnce(() => { throw new Error('boom'); });
        try {
            const { event, events } = eventSend();
            await handleAgentRequest(event, makePayload({ requestId: 'req-v251-fail', chatId: 'chat-v251-fail' }));
            const terminal = events.find(item => item.channel === 'stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.finalText).toBe('V251-FAIL-DONE');
            const agent = agentEvents(events);
            const notice = agent.find(data => data.type === 'agent-notice' && data.code === 'skill_discovery_failed');
            expect(notice).toBeTruthy();
            expect(notice.level).toBe('warn');
            expect(String(notice.message)).toContain('技能发现失败');
            const records = readRunRecords(terminal.data.agentRunId);
            expect(records.some(record => record.type === 'notice' && record.code === 'skill_discovery_failed')).toBe(true);
            expect(JSON.stringify(lastRequestBody(0))).not.toContain('技能目录');
            expect(JSON.stringify(lastRequestBody(0))).not.toContain('"name":"skill"');
        } finally {
            spy.mockRestore();
        }
    });

    // v2.5 修复复验（V25-6）：发现可用项目技能时每 run 一次 project_skills_loaded info notice + 记录；无技能不发。
    test('复验 V25-6：项目技能加载提示每 run 一次并写 notice 记录；无技能时不发', async () => {
        writeWorkspaceSkill('review', { name: 'review', description: 'Review code' }, 'BODY');
        consumeResponse.mockResolvedValue(modelStep({ content: 'V256-DONE' }));
        let send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-v256', chatId: 'chat-v256' }));
        let agent = agentEvents(send.events);
        const projectNotices = agent.filter(data => data.type === 'agent-notice' && data.code === 'project_skills_loaded');
        expect(projectNotices).toHaveLength(1);
        expect(projectNotices[0].level).toBe('info');
        expect(String(projectNotices[0].message)).toContain('1 个项目技能');
        let terminal = send.events.find(item => item.channel === 'stream-end');
        expect(readRunRecords(terminal.data.agentRunId).some(record => record.type === 'notice' && record.code === 'project_skills_loaded')).toBe(true);

        fs.rmSync(path.join(workspaceDir, '.chat-in-one'), { recursive: true, force: true });
        skills.refreshSkillCache();
        consumeResponse.mockReset();
        fetchRoundWithFallback.mockClear();
        consumeResponse.mockResolvedValue(modelStep({ content: 'V256-NONE' }));
        send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-v256-none', chatId: 'chat-v256' }));
        agent = agentEvents(send.events);
        expect(agent.some(data => data.type === 'agent-notice' && data.code === 'project_skills_loaded')).toBe(false);
    });

    // v2.5 修复复验（V25-7）：discoverSkills 缓存命中不重新枚举目录，但新增技能目录（mtime 变化）仍被发现。
    test('复验 V25-7：缓存命中不重枚举目录；新增技能目录后仍被发现', () => {
        writeWorkspaceSkill('one', { name: 'one', description: 'one' }, 'ONE');
        const opts = { workspacePath: workspaceDir, userDataDir: path.join(baseDir, 'userData'), appPath: path.join(baseDir, 'app') };
        const first = skills.discoverSkills(opts);
        expect(first.skills.map(skill => skill.name)).toEqual(['one']);
        const spy = jest.spyOn(fs, 'readdirSync');
        try {
            const second = skills.discoverSkills(opts);
            expect(second).toBe(first);
            expect(spy.mock.calls.filter(call => String(call[0]).includes('.chat-in-one'))).toHaveLength(0);
        } finally {
            spy.mockRestore();
        }
        writeWorkspaceSkill('two', { name: 'two', description: 'two' }, 'TWO');
        const rootDir = path.join(workspaceDir, '.chat-in-one', 'skills');
        const future = new Date(Date.now() + 2000);
        fs.utimesSync(rootDir, future, future);
        const third = skills.discoverSkills(opts);
        expect(third.skills.map(skill => skill.name)).toEqual(['one', 'two']);
    });

    test('AC-2/AC-3 loop：skill 成功写有界 skill-loaded；unknown_skill / skill_not_available / invalid_arguments 返回错误码；全程无审批', async () => {
        writeWorkspaceSkill('review', { name: 'review', description: 'Review code' }, 'FOLLOW-CHECKLIST');
        for (let i = 1; i <= 25; i += 1) {
            fs.writeFileSync(path.join(workspaceDir, '.chat-in-one', 'skills', 'review', 'res-' + String(i).padStart(2, '0') + '.txt'), 'r');
        }
        writeWorkspaceSkill('private', { name: 'private', description: 'hidden', 'disable-model-invocation': true }, 'PRIVATE-BODY');
        writeWorkspaceSkill('muted', { name: 'muted', description: 'muted' }, 'MUTED-BODY');
        getAgentSettings.mockReturnValue(settingsWith({ skills: { enabled: true, disabled: ['muted'] } }));

        const calls = [
            { id: 'c1', name: 'skill', args: JSON.stringify({ name: 'review' }) },
            { id: 'c2', name: 'skill', args: JSON.stringify({ name: 'private' }) },
            { id: 'c3', name: 'skill', args: JSON.stringify({ name: 'muted' }) },
            { id: 'c4', name: 'skill', args: JSON.stringify({ name: 'nope' }) },
            { id: 'c5', name: 'skill', args: JSON.stringify({ name: 'Bad Name' }) }
        ];
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index < calls.length) { index += 1; return modelStep({ toolCalls: [calls[index - 1]], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'AC2-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ac2', chatId: 'chat-ac2' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');

        const agent = agentEvents(events);
        const results = agent.filter(data => data.type === 'agent-tool-result' && data.tool === 'skill');
        expect(results).toHaveLength(5);
        expect(results.map(item => item.status)).toEqual(['ok', 'error', 'error', 'error', 'error']);
        expect(results[1].error.code).toBe('skill_not_available');
        expect(results[2].error.code).toBe('skill_not_available');
        expect(results[3].error.code).toBe('unknown_skill');
        expect(results[4].error.code).toBe('invalid_arguments');
        expect(agent.some(data => data.type === 'agent-approval-request')).toBe(false);

        const body = JSON.stringify(lastRequestBody(0));
        expect(body).toContain('- review: Review code');
        expect(body).not.toContain('- private:');
        expect(body).not.toContain('- muted:');

        const records = readRunRecords(terminal.data.agentRunId);
        const loaded = records.filter(record => record.type === 'skill-loaded');
        expect(loaded).toHaveLength(1);
        expect(loaded[0]).toMatchObject({ name: 'review', step: 1, callId: 'c1', truncated: false });
        expect(loaded[0].name.length).toBeLessThanOrEqual(48);
        expect(loaded[0].resources.length).toBeLessThanOrEqual(20);
        expect(loaded[0].chars).toBeGreaterThan(0);
    });

    test('AC-3 只读档：skill 与 read_spill 可调用且不弹任何审批；read_file 仍可读并落盘', async () => {
        writeWorkspaceSkill('review', { name: 'review', description: 'Review code' }, 'CHECKLIST');
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'ro1', name: 'skill', args: JSON.stringify({ name: 'review' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index += 1; return modelStep({ toolCalls: [{ id: 'ro2', name: 'read_file', args: JSON.stringify({ path: 'big.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 2) { index += 1; return modelStep({ toolCalls: [{ id: 'ro3', name: 'read_spill', args: JSON.stringify({ id: 'sp-1', offset: 0, limit: 50 }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'AC3-READONLY-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ac3-ro', chatId: 'chat-ac3', permissionMode: 'readonly' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.permissionMode).toBe('readonly');

        const agent = agentEvents(events);
        expect(agent.some(data => data.type === 'agent-approval-request')).toBe(false);
        const skillResult = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'skill');
        expect(skillResult.status).toBe('ok');
        expect(agent.find(data => data.type === 'agent-tool-call' && data.tool === 'skill').permission).toBe('auto');
        const readResult = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'read_file');
        expect(readResult.status).toBe('ok');
        expect(readResult.spilled).toBe(true);
        const spillResult = agent.find(data => data.type === 'agent-tool-result' && data.tool === 'read_spill');
        expect(spillResult.status).toBe('ok');
        expect(JSON.parse(spillResult.outputPreview)).toMatchObject({ ok: true, id: 'sp-1', offset: 0, limit: 50 });
    });

    test('AC-4 无技能时 systemContent 与 v2.4.0 一致且无 skill 工具；关闭开关/外部后端不注入目录', async () => {
        // (1) no skills on disk: no directory section, no skill tool, system content unchanged.
        consumeResponse.mockResolvedValue(modelStep({ content: 'AC4-NONE' }));
        let send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac4-none', chatId: 'chat-ac4' }));
        let body = lastRequestBody(0);
        expect(body.messages[0].content).toBe(context.buildSystemContent({ systemPrompt: 'SYS' }));
        expect(JSON.stringify(body)).not.toContain('技能目录');
        expect(JSON.stringify(body)).not.toContain('"name":"skill"');

        // (2) skills exist but the switch is off: still nothing injected.
        writeWorkspaceSkill('review', { name: 'review', description: 'Review code' }, 'BODY');
        getAgentSettings.mockReturnValue(settingsWith({ skills: { enabled: false, disabled: [] } }));
        consumeResponse.mockReset();
        fetchRoundWithFallback.mockClear();
        consumeResponse.mockResolvedValue(modelStep({ content: 'AC4-OFF' }));
        send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac4-off', chatId: 'chat-ac4' }));
        body = lastRequestBody(0);
        expect(JSON.stringify(body)).not.toContain('技能目录');
        expect(JSON.stringify(body)).not.toContain('"name":"skill"');

        // (3) external backend: no skills directory injection either.
        getAgentSettings.mockReturnValue(settingsWith());
        consumeResponse.mockReset();
        fetchRoundWithFallback.mockClear();
        consumeResponse.mockResolvedValue(modelStep({ content: 'AC4-EXT' }));
        send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac4-ext', chatId: 'chat-ac4', backend: 'codex-cli' }));
        const extBodies = fetchRoundWithFallback.mock.calls.map(call => JSON.stringify(call[2]));
        for (const extBody of extBodies) {
            expect(extBody).not.toContain('技能目录');
            expect(extBody).not.toContain('"name":"skill"');
        }
    });

    test('AC-6 新记录类型可追加（skill-loaded/spill/pruned/context-budget），旧 run 无新记录可读，未知类型被拒绝', () => {
        const runStore = new RunStore({ baseDir: path.join(baseDir, 'records-runs') });
        const run = runStore.createRun({
            chatId: 'chat-rec', requestId: 'req-rec', providerId: 'p', modelName: 'm',
            startedAt: Date.now(), maxSteps: 5, mode: 'agent', permissionMode: 'standard'
        });
        // Old-style run (no v2.5 records) stays readable.
        const before = runStore.getRun(run.runId);
        expect(before.ok).toBe(true);
        expect(before.records.some(record => record.type === 'skill-loaded')).toBe(false);
        for (const type of ['skill-loaded', 'spill', 'pruned', 'context-budget']) {
            expect(runStore.appendRecord(run.runId, { type, step: 1 })).toBe(true);
        }
        expect(runStore.appendRecord(run.runId, { type: 'unknown-record-type' })).toBe(false);
        const after = runStore.getRun(run.runId);
        expect(after.ok).toBe(true);
        expect(after.records.filter(record => ['skill-loaded', 'spill', 'pruned', 'context-budget'].includes(record.type))).toHaveLength(4);
    });
});

// ===========================================================================
// B 阶段：工具输出管理（AC-7..AC-13）
// ===========================================================================
describe('v2.5 独立验收 B：工具输出管理', () => {
    test('AC-7 阈值边界：等于阈值不落盘、超过即落盘；模型视图为合法 JSON 含 spillId/preview/hint；spill 文件与记录一致', async () => {
        // Measure the serialized read_file result length L for small.txt.
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'm1', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'MEASURE-DONE' });
        });
        let send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac7-measure', chatId: 'chat-ac7' }));
        let terminal = send.events.find(item => item.channel === 'stream-end');
        let records = readRunRecords(terminal.data.agentRunId);
        const measured = records.find(record => record.type === 'tool-result');
        const L = measured.content.length;
        expect(measured.spillId).toBeUndefined();
        expect(records.some(record => record.type === 'spill')).toBe(false);

        // threshold === L -> NOT spilled (strictly greater required).
        getAgentSettings.mockReturnValue(settingsWith({ toolResultMaxChars: L }));
        index = 0;
        consumeResponse.mockReset();
        fetchRoundWithFallback.mockClear();
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'm2', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'EQ-DONE' });
        });
        send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac7-eq', chatId: 'chat-ac7' }));
        terminal = send.events.find(item => item.channel === 'stream-end');
        records = readRunRecords(terminal.data.agentRunId);
        expect(records.find(record => record.type === 'tool-result').spillId).toBeUndefined();
        expect(records.some(record => record.type === 'spill')).toBe(false);

        // threshold === L - 1 -> spilled.
        getAgentSettings.mockReturnValue(settingsWith({ toolResultMaxChars: L - 1 }));
        index = 0;
        consumeResponse.mockReset();
        fetchRoundWithFallback.mockClear();
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'm3', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'LT-DONE' });
        });
        send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac7-lt', chatId: 'chat-ac7' }));
        terminal = send.events.find(item => item.channel === 'stream-end');
        records = readRunRecords(terminal.data.agentRunId);
        const toolResult = records.find(record => record.type === 'tool-result');
        expect(toolResult).toMatchObject({ spillId: 'sp-1', spilled: true, callId: 'm3' });
        expect(toolResult.content.length).toBe(L);
        expect(records.find(record => record.type === 'spill')).toMatchObject({ spillId: 'sp-1', callId: 'm3', chars: L });

        const spillFile = path.join(runsDir, 'spill', terminal.data.agentRunId, 'sp-1.txt');
        expect(fs.existsSync(spillFile)).toBe(true);
        expect(fs.readFileSync(spillFile, 'utf8')).toBe(toolResult.content);

        const toolMessage = lastRequestBody(1).messages.find(message => message.role === 'tool');
        const view = JSON.parse(toolMessage.content);
        expect(view).toMatchObject({ ok: true, _spilled: true, _modelTruncated: true, spillId: 'sp-1', totalChars: L });
        expect(typeof view.preview).toBe('string');
        expect(view.preview.length).toBeGreaterThan(0);
        expect(view.hint).toContain('read_spill');
        expect(view.hint).toContain('sp-1');
        expect(view._untrusted).toBeTruthy();
    });

    test('AC-8 read_spill：分段/offset/limit/eof/clamp、invalid_spill_id/outside_spill_dir/invalid_arguments、跨 run 拒绝、只读 auto', () => {
        const runId = 'run-aaaaaaaa1111';
        const otherRunId = 'run-bbbbbbbb2222';
        fs.mkdirSync(path.join(runsDir, 'spill', runId), { recursive: true });
        fs.mkdirSync(path.join(runsDir, 'spill', otherRunId), { recursive: true });
        const text = '😀'.repeat(10) + 'abcdefghij'; // 20 code points
        fs.writeFileSync(path.join(runsDir, 'spill', runId, 'sp-1.txt'), text, 'utf8');
        fs.writeFileSync(path.join(runsDir, 'spill', otherRunId, 'sp-2.txt'), 'other-run-secret', 'utf8');

        const first = spill.readSpill(runId, 'sp-1', { runsDir, offset: 0, limit: 5 });
        expect(first).toMatchObject({ ok: true, id: 'sp-1', offset: 0, limit: 5, totalChars: 20, eof: false });
        expect(first.content).toBe('😀😀😀😀😀');
        const tail = spill.readSpill(runId, 'sp-1', { runsDir, offset: 18, limit: 100 });
        expect(tail).toMatchObject({ ok: true, offset: 18, eof: true });
        expect(tail.content).toBe('ij');
        expect(spill.readSpill(runId, 'sp-1', { runsDir, limit: 99999 }).limit).toBe(8000);
        expect(spill.readSpill(runId, 'sp-1', { runsDir, offset: 999 }).content).toBe('');

        expect(spill.readSpill(runId, 'sp-0', { runsDir })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        expect(spill.readSpill(runId, 'sp-99', { runsDir })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        expect(spill.readSpill(runId, '../sp-1', { runsDir })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
        expect(spill.readSpill(runId, 'C:\\x\\sp-1', { runsDir })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
        // V25-4: cross-run spill ids are reported as unknown (no existence side channel).
        expect(spill.readSpill(runId, 'sp-2', { runsDir })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        expect(spill.readSpill(runId, 'sp-1', { runsDir, offset: -1 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(spill.readSpill(runId, 'sp-1', { runsDir, limit: 0 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });

        expect(prepareReadSpill({ id: '../x' })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
        expect(prepareReadSpill({ id: 'bad' })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        expect(prepareReadSpill({ id: 'sp-1', offset: 1.5 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareReadSpill({ id: 'sp-1', limit: 0 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });

        const tool = createReadSpillTool();
        expect(tool).toMatchObject({ name: 'read_spill', title: '读取落盘结果', permission: 'auto', risk: 'read', mutating: false, source: 'builtin' });
        expect(permissions.READONLY_ALLOWED_TOOLS.has('read_spill')).toBe(true);
        const executed = executeReadSpill({ id: 'sp-1', offset: 0, limit: 2 }, { runId, spillDir: path.join(runsDir, 'spill', runId) });
        expect(executed).toMatchObject({ ok: true, totalChars: 20, content: '😀😀' });
        // A spillDir that belongs to another run is refused.
        expect(executeReadSpill({ id: 'sp-2' }, { runId, spillDir: path.join(runsDir, 'spill', otherRunId) }))
            .toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
    });

    // v2.5 修复复验（V25-3/D3）：eof 按已消费码点数计算，含 emoji（代理对）时不再提前为 true。
    test('复验 V25-3/D3：read_spill 的 eof 在含 emoji 内容下按码点数正确判断', () => {
        const runId = 'run-emoji00001';
        const dir = path.join(runsDir, 'spill', runId);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'sp-1.txt'), 'a😀b😀c', 'utf8'); // 5 code points, 7 UTF-16 units
        const part = spill.readSpill(runId, 'sp-1', { runsDir, offset: 0, limit: 4 });
        expect(part).toMatchObject({ ok: true, totalChars: 5, eof: false });
        expect(part.content).toBe('a😀b😀');
        const rest = spill.readSpill(runId, 'sp-1', { runsDir, offset: 4, limit: 4 });
        expect(rest).toMatchObject({ ok: true, totalChars: 5, eof: true });
        expect(rest.content).toBe('c');
        const whole = spill.readSpill(runId, 'sp-1', { runsDir, offset: 0, limit: 5 });
        expect(whole).toMatchObject({ ok: true, totalChars: 5, eof: true });
        expect(whole.content).toBe('a😀b😀c');
        const past = spill.readSpill(runId, 'sp-1', { runsDir, offset: 9, limit: 2 });
        expect(past).toMatchObject({ ok: true, eof: true, content: '' });
        // No lone surrogate in any slice.
        for (const item of [part, rest, whole, past]) {
            expect(item.content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
        }
    });

    test('AC-9 剪枝：头 4,096 + 尾 1,024 + 标记、最新一步不剪、配对/tool_call_id 不变、代理对安全、原数组不被修改', () => {
        const big = '头'.repeat(8000) + '😀'.repeat(100) + '尾'.repeat(2000);
        const messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'q' },
            { role: 'assistant', content: 'old', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 't1', content: big },
            { role: 'assistant', content: 'new', tool_calls: [{ id: 't2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 't2', content: 'N'.repeat(9000) }
        ];
        const before = JSON.stringify(messages);
        const result = outputPolicy.pruneOldToolResults(messages);
        expect(result.count).toBe(1);
        expect(result.freedChars).toBeGreaterThan(0);
        const pruned = result.messages.find(message => message.tool_call_id === 't1');
        expect(pruned.content.startsWith('头'.repeat(4096))).toBe(true);
        expect(pruned.content).toContain('已裁剪：旧工具结果原文 ' + big.length + ' 字符');
        expect(pruned.content).toContain('保留头 4,096 + 尾 1,024');
        expect(pruned.content.endsWith('尾'.repeat(1024))).toBe(true);
        // Latest step protected.
        expect(result.messages.find(message => message.tool_call_id === 't2').content).toBe('N'.repeat(9000));
        // Pairing, array length and tool_call_id unchanged.
        expect(result.messages).toHaveLength(messages.length);
        expect(result.messages.filter(message => message.role === 'tool').map(message => message.tool_call_id)).toEqual(['t1', 't2']);
        expect(result.prunedCallIds).toEqual(['t1']);
        // Input not mutated.
        expect(JSON.stringify(messages)).toBe(before);

        // Surrogate-pair boundary: cut at 4096 lands inside an emoji -> backed off, no lone surrogate.
        const emojiBig = 'a'.repeat(4095) + '😀' + 'b'.repeat(5000);
        const emojiResult = outputPolicy.pruneOldToolResults([
            { role: 'assistant', content: 'x', tool_calls: [{ id: 'e1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'e1', content: emojiBig },
            { role: 'assistant', content: 'y', tool_calls: [{ id: 'e2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'e2', content: 'small' }
        ]);
        const emojiPruned = emojiResult.messages.find(message => message.tool_call_id === 'e1').content;
        const head = emojiPruned.split('\n')[0];
        expect(head).toBe('a'.repeat(4095));
        expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emojiPruned)).toBe(false);
    });

    test('AC-9 loop：旧 12k 结果在下一步请求前被剪枝，run 记录仍保留完整原文，工具配对不变', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'p1', name: 'read_file', args: JSON.stringify({ path: 'medium.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index += 1; return modelStep({ toolCalls: [{ id: 'p2', name: 'read_file', args: JSON.stringify({ path: 'README.md' }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'AC9-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ac9', chatId: 'chat-ac9' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');

        // Step 2 request still has the unpruned (latest-step) result.
        expect(JSON.stringify(lastRequestBody(1))).not.toContain('已裁剪：旧工具结果原文');
        const step3 = lastRequestBody(2);
        const toolMessages = step3.messages.filter(message => message.role === 'tool');
        expect(toolMessages).toHaveLength(2);
        expect(toolMessages[0].tool_call_id).toBe('p1');
        expect(toolMessages[0].content).toContain('已裁剪：旧工具结果原文');
        expect(toolMessages[1].tool_call_id).toBe('p2');
        expect(toolMessages[1].content).not.toContain('已裁剪：旧工具结果原文');
        expect(step3.messages.filter(message => message.role === 'assistant' && Array.isArray(message.tool_calls)).length).toBeGreaterThanOrEqual(2);

        const records = readRunRecords(terminal.data.agentRunId);
        const stored = records.find(record => record.type === 'tool-result' && record.callId === 'p1');
        expect(stored.content.length).toBeGreaterThan(8192);
        expect(stored.content).not.toContain('已裁剪：旧工具结果原文');
        expect(records.some(record => record.type === 'pruned' && record.count === 1 && record.freedChars > 0)).toBe(true);
    });

    test('AC-10 重复提醒：3/5/8 每档一次、排除项不提醒；loop 中只提醒不拦截且不改状态/审批/存盘原文', async () => {
        const tracker = new outputPolicy.RepeatCallTracker();
        const fired = [];
        for (let i = 1; i <= 10; i += 1) {
            const hit = tracker.record('read_file', { path: 'a.txt' });
            if (hit) fired.push(hit);
        }
        expect(fired.map(item => item.count)).toEqual([3, 5, 8]);
        for (const hit of fired) {
            expect(hit.message.length).toBeLessThanOrEqual(500);
            expect(hit.message).toContain('重复调用提醒');
            expect(hit.message).toContain('重复调用不会被拦截');
        }
        for (const excluded of ['todo_write', 'list_agents', 'send_message', 'interrupt_agent', 'skill']) {
            const t = new outputPolicy.RepeatCallTracker();
            for (let i = 0; i < 10; i += 1) expect(t.record(excluded, { x: 1 })).toBeNull();
        }
        // Different args produce a different key (read_spill by offset is not a repeat).
        const t2 = new outputPolicy.RepeatCallTracker();
        const offsets = [];
        for (let i = 1; i <= 8; i += 1) {
            const hit = t2.record('read_spill', { id: 'sp-1', offset: i });
            if (hit) offsets.push(hit.count);
        }
        expect(offsets).toEqual([]);

        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index < 3) { index += 1; return modelStep({ toolCalls: [{ id: 'r' + index, name: 'read_file', args: JSON.stringify({ path: 'README.md' }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'AC10-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ac10', chatId: 'chat-ac10' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        const agent = agentEvents(events);
        const results = agent.filter(data => data.type === 'agent-tool-result' && data.tool === 'read_file');
        expect(results).toHaveLength(3);
        expect(results.every(item => item.status === 'ok')).toBe(true);
        expect(agent.some(data => data.type === 'agent-approval-request')).toBe(false);
        const notices = agent.filter(data => data.type === 'agent-notice' && data.code === 'repeat_tool_call');
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({ level: 'info', count: 3, tool: 'read_file' });
        expect(JSON.stringify(lastRequestBody(3))).toContain('重复调用提醒');
        const records = readRunRecords(terminal.data.agentRunId);
        expect(records.find(record => record.type === 'tool-result' && record.callId === 'r1').content).not.toContain('重复调用提醒');
        expect(records.some(record => record.type === 'notice' && record.code === 'repeat_tool_call')).toBe(true);
    });

    test('AC-11 删除 run / 删除对话 / 保留策略连带删除 spill 目录；tool-result 2MB 存储上限不变', () => {
        const dir = path.join(baseDir, 'runs-ac11');
        const store = new RunStore({ baseDir: dir });
        const mk = chatId => store.createRun({
            chatId, requestId: 'req-' + chatId, providerId: 'p', modelName: 'm',
            startedAt: Date.now(), maxSteps: 5, mode: 'agent', permissionMode: 'standard'
        });

        const r1 = mk('chat-del-1');
        expect(spill.writeSpill(r1.runId, 'x'.repeat(30000), { runsDir: dir }).ok).toBe(true);
        expect(fs.existsSync(path.join(dir, 'spill', r1.runId, 'sp-1.txt'))).toBe(true);
        expect(store.deleteRun(r1.runId)).toBe(true);
        expect(fs.existsSync(path.join(dir, 'spill', r1.runId))).toBe(false);
        expect(fs.existsSync(path.join(dir, r1.runId + '.jsonl'))).toBe(false);

        const r2 = mk('chat-del-2');
        spill.writeSpill(r2.runId, 'y'.repeat(30000), { runsDir: dir });
        store.finishRun(r2.runId, { status: 'completed' });
        expect(store.deleteRunsForChat('chat-del-2')).toBeGreaterThanOrEqual(1);
        expect(fs.existsSync(path.join(dir, 'spill', r2.runId))).toBe(false);

        const r3 = mk('chat-old');
        spill.writeSpill(r3.runId, 'z'.repeat(30000), { runsDir: dir });
        store.finishRun(r3.runId, { status: 'completed' });
        const indexPath = path.join(dir, 'index.json');
        const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
        index.runs[r3.runId].startedAt = old;
        index.runs[r3.runId].updatedAt = old;
        fs.writeFileSync(indexPath, JSON.stringify(index), 'utf8');
        store.cleanupRetention({ maxRuns: 1000, maxAgeMs: 30 * 24 * 60 * 60 * 1000 });
        expect(fs.existsSync(path.join(dir, 'spill', r3.runId))).toBe(false);

        // 2MB stored tool-result cap unchanged.
        const r4 = mk('chat-2mb');
        expect(store.appendRecord(r4.runId, {
            type: 'tool-result', step: 1, callId: 'c', tool: 'read_file', content: 'x'.repeat(2 * 1024 * 1024 + 10)
        })).toBe(true);
        const tr = store.getRun(r4.runId, { previewChars: null }).records.find(record => record.type === 'tool-result');
        expect(tr.content.length).toBe(2 * 1024 * 1024);
        expect(tr.storedTruncated).toBe(true);
    });

    test('AC-13 外部引擎不接入输出管理：external/run.js 不引用 spill/outputPolicy，仅新增 usageAccounting 字段', () => {
        const source = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'external', 'run.js'), 'utf8');
        expect(source).not.toContain('outputPolicy');
        expect(source).not.toContain("require('../spill')");
        expect(source).not.toContain('pruneOldToolResults');
        expect(source).toContain("usageAccounting: 'thread-delta'");
    });

    // 缺陷（应修/低，与安全评审 V25-2 一致）：子 run 的 childSchemas 未过滤 read_spill（runtime.js:472），
    // 子 run 首次 spill 时 loop.js:473-478 又 push 一个 read_spill schema -> 下一步 tools 出现两个同名 read_spill。
    // 预期：任意 run 的 tools 中工具名唯一；read_spill 只在需要时出现一次。
    test('AC-7/AC-11 子 run 首次 spill 后 tools 中的工具名应唯一（read_spill 不重复注入）', async () => {
        getAgentSettings.mockReturnValue(settingsWith({
            subagents: { enabled: true, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 6, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 }
        }));
        const toolSnapshots = [];
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            const latest = fetchRoundWithFallback.mock.calls[fetchRoundWithFallback.mock.calls.length - 1];
            toolSnapshots.push((((latest && latest[2] && latest[2].tools) || [])).map(tool => tool.function.name));
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'p_sa', name: 'subagent', args: JSON.stringify({ task: 'child read big', name: 'reader' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index += 1; return modelStep({ toolCalls: [{ id: 'c_read', name: 'read_file', args: JSON.stringify({ path: 'big.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 2) { index += 1; return modelStep({ content: 'CHILD-DONE' }); }
            index += 1;
            return modelStep({ content: 'PARENT-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ac-child-spill', chatId: 'chat-child-spill' }));
        const terminal = events.find(item => item.channel === 'stream-end');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('PARENT-DONE');
        // [0]=parent step1, [1]=child step1, [2]=child step2 (after the spill), [3]=parent step2.
        // 复验 V25-2/D2：spill 之前父/子都不应看到 read_spill schema；spill 后子只多出 1 个；父未 spill 不注入。
        expect(toolSnapshots[0]).not.toContain('read_spill');
        expect(toolSnapshots[1]).not.toContain('read_spill');
        const childAfterSpill = toolSnapshots[2];
        expect(childAfterSpill.filter(name => name === 'read_spill')).toHaveLength(1);
        expect(new Set(childAfterSpill).size).toBe(childAfterSpill.length);
        expect(toolSnapshots[3]).not.toContain('read_spill');
        // 父 run 的工具列表在子 run spill 后仍保持唯一。
        expect(new Set(toolSnapshots[3]).size).toBe(toolSnapshots[3].length);
    });
});

// ===========================================================================
// C 阶段：上下文压力可视化（AC-14..AC-17）
// ===========================================================================
describe('v2.5 独立验收 C：上下文压力（loop）', () => {
    test('AC-14 agent-context-budget 必填字段/remaining 公式/actions、context-budget 记录有界无正文；未知窗口不警告', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'b1', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'AC14-DONE' });
        });
        let send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac14-known', chatId: 'chat-ac14', contextWindowTokens: 20000 }));
        let agent = agentEvents(send.events);
        let terminal = send.events.find(item => item.channel === 'stream-end');
        const budgets = agent.filter(data => data.type === 'agent-context-budget');
        expect(budgets.length).toBeGreaterThanOrEqual(1);
        for (const key of ['step', 'estimatedInput', 'outputReserve', 'contextWindowTokens', 'percent', 'actions', 'remaining']) {
            expect(budgets[0]).toHaveProperty(key);
        }
        expect(budgets[0]).toMatchObject({ step: 1, contextWindowTokens: 20000, unknownWindow: false });
        expect(Number.isInteger(budgets[0].percent)).toBe(true);
        expect(budgets[0].percent).toBeGreaterThanOrEqual(0);
        expect(budgets[0].percent).toBeLessThanOrEqual(100);
        expect(budgets[0].remaining).toBe(Math.max(0, 20000 - budgets[0].estimatedInput - budgets[0].outputReserve - budgets[0].toolSchemaTokens));
        expect(Array.isArray(budgets[0].actions)).toBe(true);
        // One event per step at most.
        expect(budgets.length).toBeLessThanOrEqual(2);

        const records = readRunRecords(terminal.data.agentRunId);
        const budgetRecords = records.filter(record => record.type === 'context-budget');
        expect(budgetRecords.length).toBeGreaterThanOrEqual(1);
        expect(budgetRecords[0]).toMatchObject({ step: 1, contextWindowTokens: 20000 });
        const serialized = JSON.stringify(budgetRecords[0]);
        expect(serialized).not.toContain('"content"');
        expect(serialized).not.toContain('"messages"');
        expect(serialized.length).toBeLessThan(2000);

        // Unknown window -> unknownWindow payload, no pressure warning.
        index = 0;
        consumeResponse.mockReset();
        fetchRoundWithFallback.mockClear();
        consumeResponse.mockImplementation(async () => modelStep({ content: 'AC14-UNKNOWN' }));
        send = eventSend();
        await handleAgentRequest(send.event, makePayload({ requestId: 'req-ac14-unknown', chatId: 'chat-ac14', contextWindowTokens: undefined }));
        agent = agentEvents(send.events);
        const unknownBudgets = agent.filter(data => data.type === 'agent-context-budget');
        expect(unknownBudgets).toHaveLength(1);
        expect(unknownBudgets[0]).toMatchObject({ unknownWindow: true, percent: null, remaining: null, contextWindowTokens: 0 });
        expect(agent.some(data => data.type === 'agent-notice' && String(data.code || '').startsWith('context_pressure_'))).toBe(false);
    });

    test('AC-15 85%/98% 警告每 run 每档一次并写 notice 记录；context-budget 记录与事件同形', async () => {
        let index = 0;
        consumeResponse.mockImplementation(async () => {
            if (index === 0) { index += 1; return modelStep({ toolCalls: [{ id: 'w1', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            if (index === 1) { index += 1; return modelStep({ toolCalls: [{ id: 'w2', name: 'read_file', args: JSON.stringify({ path: 'small.txt' }) }], finishReason: 'tool_calls' }); }
            index += 1;
            return modelStep({ content: 'AC15-DONE' });
        });
        const { event, events } = eventSend();
        await handleAgentRequest(event, makePayload({ requestId: 'req-ac15-warn', chatId: 'chat-ac15', contextWindowTokens: 1024 }));
        const agent = agentEvents(events);
        const high = agent.filter(data => data.type === 'agent-notice' && data.code === 'context_pressure_high');
        const critical = agent.filter(data => data.type === 'agent-notice' && data.code === 'context_pressure_critical');
        expect(high).toHaveLength(1);
        expect(critical).toHaveLength(1);
        expect(high[0].level).toBe('warn');
        expect(high[0].percent).toBeGreaterThanOrEqual(85);
        expect(critical[0].percent).toBeGreaterThanOrEqual(98);
        expect(high[0].message).toContain('85%');
        expect(critical[0].message).toContain('98%');
        const records = readRunRecords(events.find(item => item.channel === 'stream-end').data.agentRunId);
        expect(records.filter(record => record.type === 'notice' && record.code === 'context_pressure_high')).toHaveLength(1);
        expect(records.filter(record => record.type === 'notice' && record.code === 'context_pressure_critical')).toHaveLength(1);
    });

    test('AC-17 fitBudget 观测字段只增不改：actions/oldResultsTrimmed 之外与 v2.4.0 快照一致；未新增自动压缩入口', () => {
        const scenarios = require('../fixtures/agent-fitbudget-scenarios');
        const snapshot = require('../fixtures/agent-fitbudget-v2.4.0.json');
        expect(snapshot.length).toBe(scenarios.buildFitBudgetScenarios().length);
        for (const scenario of scenarios.buildFitBudgetScenarios()) {
            const expected = snapshot.find(item => item.name === scenario.name);
            const options = scenarios.resolveOptions(scenario);
            const result = context.fitBudget(scenario.messages, options);
            expect(JSON.stringify(result.messages)).toBe(JSON.stringify(context.fitBudget(scenario.messages, options).messages));
            expect(result.messages).toHaveLength(expected.messagesLength);
            expect(result.messages.map(message => message.role)).toEqual(expected.roles);
            expect(result.trimmed).toBe(expected.trimmed);
            expect(result.skipped).toBe(expected.skipped);
            expect(result.estimatedTokens).toBe(expected.estimatedTokens);
            expect(result.limitTokens).toBe(expected.limitTokens);
            expect(result.notices).toEqual(expected.notices);
            expect(Array.isArray(result.actions)).toBe(true);
            expect(result.oldResultsTrimmed).toBeGreaterThanOrEqual(0);
        }
        // No automatic summary compression: chat.js is untouched by v2.5 (manual compress stays).
        const chatSource = fs.readFileSync(path.join(srcRoot, 'js', 'chat.js'), 'utf8');
        expect(chatSource).toContain('compressCurrentChatContext');
        expect(chatSource).not.toContain('autoCompressContext');
        const loopSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'loop.js'), 'utf8');
        expect(loopSource).not.toContain('summarizeHistory');
    });
});

// ===========================================================================
// D 阶段：v2.4 遗留清理（AC-18..AC-20）
// ===========================================================================
describe('v2.5 独立验收 D：v2.4 遗留清理', () => {
    test('AC-18 设置页/源码链路含 maxSubagentsPerRun（1–32 默认 8）：index.html 第 6 字段、settings.js 校验、loop 读取配置', () => {
        const html = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
        expect(html).toContain('id="agent-subagents-max-subagents"');
        expect(html).toMatch(/id="agent-subagents-max-subagents"[^>]*min="1"[^>]*max="32"[^>]*value="8"/);
        const settingsSource = fs.readFileSync(path.join(srcRoot, 'js', 'settings.js'), 'utf8');
        expect(settingsSource).toContain("'agent-subagents-max-subagents'");
        expect(settingsSource).toContain('maxSubagentsPerRun');
        expect(settingsSource).toContain('子 Agent 单次任务累计上限必须是 1 到 32 的整数。');
        const loopSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'loop.js'), 'utf8');
        expect(loopSource).toContain('subagentSettings.maxSubagentsPerRun');
        expect(loopSource).toContain('Math.min(32, Math.floor(configuredMaxSubagents))');
        const runtimeSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'subagents', 'runtime.js'), 'utf8');
        expect(runtimeSource).toContain('subagents.maxSubagentsPerRun');
        expect(runtimeSource).toContain('MAX_SUBAGENTS_PER_ROOT_SETTING = 32');
    });

    test('AC-19 V24-4：getBudgetPool/releaseBudgetPool 不再是死代码（loop 接线 + 池释放语义）', () => {
        const loopSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'loop.js'), 'utf8');
        expect(loopSource).toContain('subagentsBudget.getBudgetPool(run.runId');
        expect(loopSource).toContain('subagentsBudget.releaseBudgetPool(run.runId)');
        expect(loopSource).toContain('subagentManager.releaseRoot(run.runId)');
        budgetModule.resetBudgetPools();
        const poolA = budgetModule.getBudgetPool('root-v24-4', { rootRunId: 'root-v24-4', maxSteps: 10, maxSubagents: 6 });
        expect(budgetModule.getBudgetPool('root-v24-4')).toBe(poolA);
        expect(poolA.snapshot().limits).toMatchObject({ maxSubagents: 6 });
        expect(budgetModule.releaseBudgetPool('root-v24-4')).toBe(true);
        const poolB = budgetModule.getBudgetPool('root-v24-4', { rootRunId: 'root-v24-4', maxSteps: 10, maxSubagents: 6 });
        expect(poolB).not.toBe(poolA);
        expect(budgetModule.releaseBudgetPool('root-v24-4')).toBe(true);
    });

    test('AC-19 V24-5 跨树隔离：裸 subagentId 不再全局回退，必须给内部 key 或 rootRunId', () => {
        manager.resetSubagentManager();
        const a = manager.registerSubagent({ rootRunId: 'root-x', parentRunId: 'root-x', parentRequestId: 'req-x', parentController: new AbortController(), name: 'w', depth: 1 });
        const b = manager.registerSubagent({ rootRunId: 'root-y', parentRunId: 'root-y', parentRequestId: 'req-y', parentController: new AbortController(), name: 'w', depth: 1 });
        expect(a.subagentId).toBe('sa-1');
        expect(b.subagentId).toBe('sa-1');
        expect(manager.getSubagent('sa-1')).toBeNull();
        expect(manager.getSubagent('sa-1', 'root-x')).toBe(a);
        expect(manager.getSubagent('sa-1', 'root-y')).toBe(b);
        expect(manager.finishSubagent('sa-1', 'completed')).toBe(false);
        expect(a.status).toBe('running');
        expect(manager.finishSubagent(a.key, 'completed')).toBe(true);
        expect(b.status).toBe('running');
        expect(manager.getSubagent('sa-1', 'root-y').status).toBe('running');
    });

    test('AC-19 V24-6：steerQueue 16 条/32KB 显式拒绝；releaseRoot 只清本树并取消残留', () => {
        manager.resetSubagentManager();
        const nodeA = manager.registerSubagent({ rootRunId: 'root-qa', parentRunId: 'root-qa', parentRequestId: 'req-a', parentController: new AbortController(), name: 'a', depth: 1 });
        const nodeB = manager.registerSubagent({ rootRunId: 'root-qb', parentRunId: 'root-qb', parentRequestId: 'req-b', parentController: new AbortController(), name: 'b', depth: 1 });
        for (let i = 0; i < manager.MAX_STEER_QUEUE_LENGTH; i += 1) {
            expect(manager.deliverSubagentMessage(nodeA, 'm' + i)).toEqual({ ok: true, delivery: 'steer' });
        }
        const full = manager.deliverSubagentMessage(nodeA, 'one-more');
        expect(full).toMatchObject({ ok: false, code: 'steer_queue_full' });
        expect(nodeA.steerQueue).toHaveLength(16);
        manager.consumeSteerMessages(nodeA.key);
        const cjk = '汉'.repeat(2000); // 6000 UTF-8 bytes
        for (let i = 0; i < 5; i += 1) expect(manager.deliverSubagentMessage(nodeA, cjk)).toMatchObject({ ok: true });
        expect(manager.deliverSubagentMessage(nodeA, cjk)).toMatchObject({ ok: false, code: 'steer_queue_full' });
        expect(nodeA.steerQueue).toHaveLength(5);

        expect(manager.getActiveSubagentCount()).toBe(2);
        expect(manager.releaseRoot('root-qa')).toBe(true);
        expect(manager.listSubagents('root-qa')).toEqual([]);
        expect(nodeA.status).toBe('cancelled');
        expect(nodeA.controller.signal.aborted).toBe(true);
        expect(manager.getSubagent(nodeA.key)).toBeNull();
        expect(manager.listSubagents('root-qb')).toEqual([nodeB]);
        expect(manager.getActiveSubagentCount()).toBe(1);
        expect(manager.releaseRoot('root-qb')).toBe(true);
        expect(manager.getActiveSubagentCount()).toBe(0);
    });

    test('AC-19 V24-7/V24-8 源码接线：spawn 外层 try/finally、子审批 orphan 工作区缓存（子 run workspace 优先）', () => {
        const runtimeSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'subagents', 'runtime.js'), 'utf8');
        expect(runtimeSource).toContain('const runSpawn = async () =>');
        expect(runtimeSource).toContain('try {\n            return await runSpawn();');
        expect(runtimeSource).toContain('budgetSettled');
        const agentSource = fs.readFileSync(path.join(srcRoot, 'js', 'agent.js'), 'utf8');
        expect(agentSource).toContain('subagentWorkspaceCache');
        expect(agentSource).toContain('rememberSubagentWorkspace');
        expect(agentSource).toContain('subagentWorkspaces: subagentWorkspaceCache');
        const uiSource = fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8');
        expect(uiSource).toContain('subagentWorkspaceName');
        expect(uiSource).toContain('subagentWorkspaces.get(id)');
    });

    // v2.5 修复复验（V25-5/V25-7/V25-1）：子审批缓存按 parentRequestId|subagentId 分键；
    // spill 清理接入 cleanupSpillDir；skills.js 不再有 root.realPath 且条目错误记 skill_entry_error。
    test('复验 V25-5/V25-7/V25-1 源码接线：缓存分键、cleanupSpillDir 接入、skill_entry_error', () => {
        const agentSource = fs.readFileSync(path.join(srcRoot, 'js', 'agent.js'), 'utf8');
        expect(agentSource).toContain('normalizeSubagentParentRequestId');
        expect(agentSource).toContain("return (parent ? parent + '|' : '') + id;");
        expect(agentSource).toContain('subagentWorkspaceCacheKey(parentRequestId, subagentId)');
        const uiSource = fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8');
        expect(uiSource).toContain("parentRequestId + '|' + rawId");
        const sessionSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'session.js'), 'utf8');
        expect(sessionSource).toContain("require('./spill').cleanupSpillDir(runId, this.baseDir)");
        const skillsSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'skills.js'), 'utf8');
        expect(skillsSource).not.toContain('root.realPath');
        expect(skillsSource).toContain("code: 'skill_entry_error'");
        expect(skillsSource).toContain('isSameOrInside(rootReal, real)');
        const loopSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'loop.js'), 'utf8');
        expect(loopSource).toContain("code: 'skill_discovery_failed'");
        expect(loopSource).toContain("code: 'project_skills_loaded'");
        expect(loopSource).toContain('effectiveToolSchemaTokens');
        const runtimeSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'subagents', 'runtime.js'), 'utf8');
        expect(runtimeSource).toContain("schema.function.name !== 'read_spill'");
    });

    test('AC-20 UI 遗留：收起全部 title 提及子 Agent 卡片；ui-v2.4-spec L-02/L-03 口径回写', () => {
        const uiSource = fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8');
        expect(uiSource).toContain("'收起本消息内的全部步骤、工具卡片和子 Agent 卡片'");
        const spec = fs.readFileSync(path.join(repoRoot, 'docs', 'ui-v2.4-spec.md'), 'utf8');
        expect(spec).toContain('收起本消息内的全部步骤、工具卡片和子 Agent 卡片');
        expect(spec).toContain('仅显示前 <实际显示字数> 字');
        expect(spec).toContain('后端硬上限 24 字');
        expect(spec).toContain('maxSubagentsPerRun');
    });

    test('AC-21 子 run max_steps 补发 agent-limit{scope:subagent}（源码接线）；agent-subagent-update 仍未写 JSONL', () => {
        const loopSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'loop.js'), 'utf8');
        expect(loopSource).toMatch(/kind: 'max_steps', limit: maxSteps,\s*\n\s*\.\.\.\(subagentMeta \? \{ scope: 'subagent', subagentId: subagentMeta\.subagentId \} : \{\}\)/);
        const sessionSource = fs.readFileSync(path.join(srcRoot, 'js', 'main', 'agent', 'session.js'), 'utf8');
        // Observed gap: the throttled progress event is not persisted as a run record type.
        expect(sessionSource).not.toContain("'subagent-update'");
    });

    test('AC-22 深度 2 孙 Agent 预算结算以 loop 单测覆盖（非 Electron E2E）；无 v2.3.0 回滚实测记录', () => {
        const budgetTest = fs.readFileSync(path.join(repoRoot, 'test', 'unit', 'agent-subagent-budget.test.js'), 'utf8');
        expect(budgetTest).toContain('depth-2 grandchild usage is folded into the child and parent exactly once');
        const e2e = fs.readFileSync(path.join(repoRoot, 'test', 'electron', 'agent-subagent.cjs'), 'utf8');
        // Observed gap: the Electron E2E has no depth-2/grandchild budget case.
        expect(e2e).not.toMatch(/grandchild|depth-?2.*budget|budget.*depth-?2/i);
        // v2.5.0 release notes are created during release preparation (was an observed gap before).
        expect(fs.existsSync(path.join(repoRoot, 'docs', 'release-notes-agent-v2.5.0.md'))).toBe(true);
    });

    test('AC-23 数据兼容：schemaVersion 仍 2；导出不含 spill/技能文件；关闭技能与子 Agent 开关回到 v2.4.0 行为', () => {
        const exportSource = fs.readFileSync(path.join(srcRoot, 'js', 'export.js'), 'utf8');
        expect(exportSource).toContain('schemaVersion: 2');
        expect(exportSource).not.toContain('spillId');
        expect(exportSource).not.toContain('skill-loaded');
        expect(exportSource).not.toContain('skills.disabled');
        // Disabling skills (enabled=false) leaves no directory/skill tool (see AC-4) and
        // subagents stay default-off (no delegation tools) — verified in the loop tests above.
        expect(permissions.BUILTIN_PERMISSIONS).toMatchObject({ skill: 'auto', read_spill: 'auto' });
        expect(permissions.BUILTIN_RISKS).toMatchObject({ skill: 'read', read_spill: 'read' });
    });
});

// ===========================================================================
// 渲染器（C 状态行/运行详情、AC-12 输出统计、AC-16 外部口径）
// ===========================================================================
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
    get textContent() { return this._text + this.children.map(child => child.textContent || '').join(''); }
    set textContent(value) { this._text = String(value == null ? '' : value); this.children = []; }
    set innerHTML(value) { this._text = String(value == null ? '' : value); this.children = []; }
    get innerHTML() { return this._text; }
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
    append(...nodes) { for (const child of nodes) this.appendChild(child); }
    insertBefore(child, ref) { child.parentNode = this; const i = this.children.indexOf(ref); if (i < 0) this.children.push(child); else this.children.splice(i, 0, child); return child; }
    remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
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

const walkNodes = (node, out = []) => {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) walkNodes(child, out);
    return out;
};

function setupAgentUi() {
    const document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
        getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
        addEventListener: () => {}, readyState: 'complete', body: new FakeElement('body'), execCommand: () => false
    };
    const contextObj = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: {}, chats: [], agentWorkspaces: [] },
        window: { api: {} }, navigator: {}, renderMarkdownSafe: text => text, Agent: {},
        showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8'), contextObj, { filename: 'agentUi.js' });
    return { AgentUi: vm.runInContext('AgentUi', contextObj) };
}

function setupRendererAgent() {
    const contextObj = vm.createContext({
        state: { settings: {}, chats: [], currentChatId: null, activeRequests: {}, isStreaming: false, isCompressing: false, agentWorkspaces: [] },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: {} }, console, TextEncoder, Uint8Array,
        setTimeout: () => 1, clearTimeout: () => {},
        showNotification: () => {}, scrollRequestToBottom: () => {}, updateActiveRequestStatus: () => {}
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agent.js'), 'utf8'), contextObj, { filename: 'agent.js' });
    return { Agent: vm.runInContext('Agent', contextObj), state: vm.runInContext('state', contextObj) };
}

describe('v2.5 独立验收渲染器：状态行 / 运行详情 / 外部口径', () => {
    test('AC-15 状态行：上下文 ~N% · 已裁剪 M 处旧结果；未知窗口不显示百分比；无事件/外部引擎不追加', () => {
        const { Agent, state } = setupRendererAgent();
        const request = { requestId: 'r-ctx', chatId: 'c1', phase: '正在请求模型', startedAt: Date.now(), lastActivityAt: Date.now(), agentState: null };
        state.activeRequests['r-ctx'] = request;
        Agent.handleEvent({ type: 'agent-run-start', requestId: 'r-ctx', chatId: 'c1', runId: 'run-ctx', maxSteps: 20 });
        expect(Agent.statusText(request)).toBe('步骤 1/20');
        Agent.handleEvent({
            type: 'agent-context-budget', requestId: 'r-ctx', chatId: 'c1', step: 2,
            estimatedInput: 8000, outputReserve: 1000, toolSchemaTokens: 200, contextWindowTokens: 20000,
            limitTokens: 13000, remaining: 10800, percent: 46,
            actions: [{ kind: 'stub_current', count: 1 }], prunedCount: 2, spilledCount: 1, oldResultsTrimmed: 1, unknownWindow: false
        });
        expect(Agent.statusText(request)).toBe('步骤 1/20 · 上下文 ~46% · 已裁剪 3 处旧结果');
        Agent.handleEvent({
            type: 'agent-context-budget', requestId: 'r-ctx', chatId: 'c1', step: 3,
            contextWindowTokens: 0, percent: null, remaining: null, unknownWindow: true,
            actions: [], prunedCount: 0, spilledCount: 0, oldResultsTrimmed: 0
        });
        expect(Agent.statusText(request)).toBe('步骤 1/20 · 上下文 未知窗口');
        // External backend never appends the builtin context segment.
        expect(Agent.statusText({ phase: '正在执行', agentState: { backend: 'codex-cli', contextBudget: request.agentState.contextBudget } }))
            .toBe('Codex · 正在执行');
    });

    test('AC-15/AC-16 运行详情：内置上下文区块指标与警告；外部 Codex 用量（thread 差分）无内置百分比；旧 run 不渲染区块', () => {
        const { AgentUi } = setupAgentUi();
        const sectionOf = view => walkNodes(view.content).find(node => String(node.className || '').split(/\s+/).includes('agent-run-record-context'));
        const fieldsOf = view => {
            const map = {};
            for (const node of walkNodes(view.content)) if (node.dataset && node.dataset.field) map[node.dataset.field] = node;
            return map;
        };
        const contextRecord = {
            type: 'context-budget', step: 1, estimatedInput: 82000, outputReserve: 2048, toolSchemaTokens: 500,
            contextWindowTokens: 128000, limitTokens: 110000, remaining: 43452, percent: 86,
            actions: [{ kind: 'stub_current', count: 1 }], prunedCount: 1, spilledCount: 1, oldResultsTrimmed: 1, unknownWindow: false
        };
        const records = [
            { type: 'step-start', step: 1 },
            contextRecord,
            { type: 'spill', step: 1, callId: 'c1', spillId: 'sp-1', chars: 30000 },
            { type: 'pruned', step: 2, count: 2, freedChars: 15000 },
            { type: 'run-end', status: 'completed', usageTotal: { prompt_tokens: 80000, completion_tokens: 1200, total_tokens: 81200 } }
        ];
        const data = AgentUi.buildRunRecordData(records);
        expect(data.spillStats).toEqual({ count: 1, chars: 30000 });
        expect(data.prunedStats).toEqual({ count: 2, freedChars: 15000 });
        const builtinView = AgentUi.buildRunRecordView({ runId: 'run-b', header: { runId: 'run-b' }, records, status: 'completed' });
        const builtinSection = sectionOf(builtinView);
        expect(builtinSection.dataset.mode).toBe('builtin');
        expect(builtinSection.dataset.level).toBe('warn');
        const fields = fieldsOf(builtinView);
        expect(fields.percent.textContent).toBe('当前占用~86%');
        expect(fields.contextWindow.textContent).toBe('上下文窗口128,000 tokens');
        expect(fields.spillStats.textContent).toContain('已落盘 1 处');
        expect(fields.prunedStats.textContent).toContain('已裁剪 2 处');
        expect(fields.actualUsage.textContent).toContain('合计 81,200');
        const overview = walkNodes(builtinView.content).find(node => node.dataset && node.dataset.field === 'outputStats');
        expect(overview.textContent).toBe('输出管理：已落盘 1 条 · 已裁剪 2 处');

        const externalView = AgentUi.buildRunRecordView({
            runId: 'run-ext', header: { runId: 'run-ext', backend: 'codex-cli', external: { threadId: 'thr-1' } },
            records: [{ type: 'run-end', status: 'completed', usageTotal: { total_tokens: 4321 } }], status: 'completed'
        });
        const extSection = sectionOf(externalView);
        expect(extSection.dataset.mode).toBe('external');
        const extTitle = walkNodes(extSection).find(node => String(node.className || '').includes('agent-run-record-context-title'));
        expect(extTitle.textContent).toBe('Codex 用量（thread 差分）');
        const extFields = fieldsOf(externalView);
        expect(extFields.percent).toBeUndefined();
        expect(extFields.contextWindow).toBeUndefined();
        expect(extFields.actualUsage.textContent).toContain('用量：4,321 tokens');
        const extNote = walkNodes(extSection).find(node => String(node.className || '').includes('agent-run-record-context-note'));
        expect(extNote.textContent).toContain('口径不同');

        const oldView = AgentUi.buildRunRecordView({
            runId: 'run-old', header: { runId: 'run-old' },
            records: [{ type: 'step-start', step: 1 }, { type: 'run-end', status: 'completed' }], status: 'completed'
        });
        expect(sectionOf(oldView)).toBeUndefined();
    });

    test('AC-15 AgentUi.renderAgentStatus：上下文段作为独立 span 且 data-level 与 title 明细正确', () => {
        const { AgentUi } = setupAgentUi();
        const phaseEl = new FakeElement('span');
        phaseEl.className = 'request-status-phase';
        const metricsEl = new FakeElement('span');
        metricsEl.className = 'request-status-metrics';
        const statusNode = new FakeElement('div');
        statusNode.className = 'request-status';
        statusNode.querySelector = selector => {
            if (String(selector).includes('request-status-phase')) return phaseEl;
            if (String(selector).includes('request-status-metrics')) return metricsEl;
            return null;
        };
        const request = {
            requestId: 'req-ui', chatId: 'c1', startedAt: Date.now(), lastActivityAt: Date.now(),
            phase: '正在等待模型响应', firstTokenLatency: null, content: { length: 0 }, reasoning: { length: 0 },
            contentDiv: { querySelector: selector => (String(selector).includes('request-status') ? statusNode : null) },
            agentState: {
                backend: 'builtin', maxSteps: 20, currentStep: 2, toolOrder: [], toolCalls: {}, approvals: {}, subagents: [],
                contextBudget: {
                    step: 2, estimatedInput: 82000, outputReserve: 2048, contextWindowTokens: 128000,
                    percent: 86, remaining: 43952, actions: [], prunedCount: 2, spilledCount: 0,
                    oldResultsTrimmed: 1, unknownWindow: false
                }
            }
        };
        expect(AgentUi.renderAgentStatus(request)).toBe(true);
        expect(phaseEl.textContent).toBe('步骤 2/20 · 正在等待模型响应 · 上下文 ~86% · 已裁剪 3 处旧结果');
        const contextEl = phaseEl.children.find(child => String(child.className).includes('request-status-context'));
        expect(contextEl).toBeTruthy();
        expect(contextEl.dataset.level).toBe('warn');
        expect(statusNode.title).toContain('接近上限（85%）');
        expect(statusNode.title).toContain('128,000');
    });
});
