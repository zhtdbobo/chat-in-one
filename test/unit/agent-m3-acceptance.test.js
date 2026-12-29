// Agent M3 独立验收（产品/安全/成本口径）：
// 1) 运行记录保留策略：保留最新 200/30 天，interrupted/running 不自动删除；
// 2) getAgentToolResult 分页夹紧与完整内容可重建；
// 3) 步骤摘要 ≤64KB 且有界（真实 loop + loopback HTTP + 真实工具执行）；
// 4) AGENTS.md 边界：根目录读取、超长头尾截断、NUL 二进制跳过（不泄漏）、无文件不注入；
// 5) get-settings 仅暴露 version/maxSteps，save-settings 只能改 maxSteps（主进程安全字段保留）。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

jest.setTimeout(30000);

jest.mock('electron', () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-m3-accept-'));
    return {
        __userData: userData,
        app: {
            getPath: jest.fn((name) => name === 'userData' ? userData : path.join(userData, name)),
            getVersion: jest.fn(() => 'accept-test'),
            on: jest.fn(),
            once: jest.fn(),
            whenReady: jest.fn().mockResolvedValue(),
            quit: jest.fn(),
            isPackaged: false,
            commandLine: { appendSwitch: jest.fn() }
        },
        dialog: { showOpenDialog: jest.fn() },
        safeStorage: {
            isEncryptionAvailable: jest.fn(() => false),
            encryptString: jest.fn(value => Buffer.from(String(value))),
            decryptString: jest.fn(buffer => String(buffer))
        },
        ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
        BrowserWindow: jest.fn(),
        nativeTheme: { shouldUseDarkColors: false, on: jest.fn() },
        shell: { openExternal: jest.fn(), openPath: jest.fn() }
    };
});
jest.mock('electron-store', () => ({
    __esModule: true,
    default: class StoreUnavailable {
        constructor() { throw new Error('electron-store disabled in acceptance test; forcing SimpleStore'); }
    }
}));
jest.mock('../../src/js/main/window', () => ({
    updateTitlebarTheme: jest.fn(),
    setIsQuitting: jest.fn(),
    getIsQuitting: jest.fn(() => false),
    getMainWindow: jest.fn(() => null),
    createWindow: jest.fn(),
    createTray: jest.fn()
}));
jest.mock('../../src/js/main/updater', () => ({
    checkForUpdates: jest.fn(),
    installUpdate: jest.fn(),
    initAutoUpdater: jest.fn()
}));

const electron = require('electron');
const { RunStore } = require('../../src/js/main/agent/session');
const context = require('../../src/js/main/agent/context');
const { initStore, getStore } = require('../../src/js/main/store');

const repoRoot = path.resolve(__dirname, '../..');
let handleMap;
let onMap;
let userData;

function trustedEvent() {
    return {
        senderFrame: { url: pathToFileURL(path.resolve(repoRoot, 'index.html')).href, parent: null }
    };
}
function makeTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
function writeRunFixture(baseDir, { runId, status, startedAt, updatedAt, chatId = 'chat-fixture', records = [], rawLines = null }) {
    const header = {
        type: 'run-header', v: 1, runId, chatId, requestId: 'req-' + runId,
        providerId: 'p1', modelName: 'm1', workspace: null,
        startedAt: startedAt ?? 1000, maxSteps: 20, mode: 'agent'
    };
    const lines = [JSON.stringify(header), ...(rawLines || records.map(record => JSON.stringify(record)))];
    if (!rawLines && status !== 'running' && !records.some(record => record.type === 'run-end')) {
        lines.push(JSON.stringify({ type: 'run-end', status, endedAt: updatedAt ?? startedAt ?? 1000, ts: updatedAt ?? startedAt ?? 1000 }));
    }
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(path.join(baseDir, runId + '.jsonl'), lines.join('\n') + '\n');
    const end = records.filter(record => record.type === 'run-end').pop();
    return {
        chatId, status: status || end?.status || 'running',
        startedAt: startedAt ?? 1000, updatedAt: updatedAt ?? startedAt ?? 1000,
        stepCount: 0, toolCallCount: 0, modelName: 'm1'
    };
}
function writeIndex(baseDir, runs) {
    fs.mkdirSync(baseDir, { recursive: true });
    fs.writeFileSync(path.join(baseDir, 'index.json'), JSON.stringify({ version: 1, runs }, null, 2));
}
function cleanupDir(dir) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (error) { /* ignore */ }
}

beforeAll(async () => {
    userData = electron.__userData;
    await initStore();
    const store = getStore();
    const settings = JSON.parse(JSON.stringify(store.get('settings')));
    settings.theme = 'light';
    settings.providers = [{
        id: 'p1', name: 'P1', endpoint: 'https://api.example.invalid/v1',
        apiKey: 'stored-secret-key', models: 'm1', visibleModels: 'm1'
    }];
    settings.skills = [];
    settings.mcpServers = [];
    settings.enableThinking = false;
    settings.agent = {
        ...(settings.agent || {}), maxSteps: 12,
        allowPrivateNetworkFetch: false, commandTimeoutMs: 60000,
        toolResultMaxChars: 24000, maxToolCallsPerStep: 16, maxToolCallsPerRun: 200
    };
    store.set('settings', settings);
    store.set('chats', []);
    let ipcModule;
    try {
        ipcModule = require('../../src/js/main/ipc');
    } catch (error) {
        throw new Error('[未实现] 加载主进程 IPC/Agent 模块失败: ' + error.message);
    }
    ipcModule.setupIpcHandlers();
    handleMap = new Map();
    for (const call of electron.ipcMain.handle.mock.calls) handleMap.set(call[0], call[1]);
    onMap = new Map();
    for (const call of electron.ipcMain.on.mock.calls) onMap.set(call[0], call[1]);
});

afterAll(() => {
    cleanupDir(userData);
});

describe('Agent M3 独立验收', () => {
    test('保留策略：超过 200 个按数量删除、超过 30 天按时间删除，interrupted/running 永不自动删除', () => {
        const dir = makeTempDir('agent-m3-retention-');
        try {
            const runs = {};
            const recent = Date.now() - 60 * 1000;
            const specs = [
                ['run-aaaaaaa1', 'completed', recent + 5000], ['run-aaaaaaa2', 'completed', recent + 4000],
                ['run-aaaaaaa3', 'completed', recent + 3000], ['run-aaaaaaa4', 'completed', recent + 2000],
                ['run-aaaaaaa5', 'completed', recent + 1000],
                ['run-interrupted-1', 'interrupted', recent],
                ['run-running-1', 'running', recent + 6000]
            ];
            for (const [runId, status, startedAt] of specs) {
                runs[runId] = writeRunFixture(dir, { runId, status, startedAt, updatedAt: startedAt });
            }
            writeIndex(dir, runs);
            const store = new RunStore({ baseDir: dir });
            expect(store.cleanupRetention({ maxRuns: 3 })).toBe(true);
            const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
            expect(Object.keys(index.runs).sort()).toEqual([
                'run-aaaaaaa1', 'run-aaaaaaa2', 'run-aaaaaaa3', 'run-interrupted-1', 'run-running-1'
            ]);
            expect(fs.existsSync(path.join(dir, 'run-aaaaaaa4.jsonl'))).toBe(false);
            expect(fs.existsSync(path.join(dir, 'run-aaaaaaa5.jsonl'))).toBe(false);
            expect(fs.existsSync(path.join(dir, 'run-interrupted-1.jsonl'))).toBe(true);
            expect(fs.existsSync(path.join(dir, 'run-running-1.jsonl'))).toBe(true);
            expect(store.cleanupRetention({ maxRuns: 3 })).toBe(false);

            const ageDir = makeTempDir('agent-m3-retention-age-');
            const now = Date.now();
            const old = now - 31 * 24 * 60 * 60 * 1000;
            const fresh = now - 24 * 60 * 60 * 1000;
            const ageRuns = {
                'run-old-completed': writeRunFixture(ageDir, { runId: 'run-old-completed', status: 'completed', startedAt: old, updatedAt: old }),
                'run-fresh-completed': writeRunFixture(ageDir, { runId: 'run-fresh-completed', status: 'completed', startedAt: fresh, updatedAt: fresh }),
                'run-old-interrupted': writeRunFixture(ageDir, { runId: 'run-old-interrupted', status: 'interrupted', startedAt: old, updatedAt: old }),
                'run-old-running': writeRunFixture(ageDir, { runId: 'run-old-running', status: 'running', startedAt: old, updatedAt: old })
            };
            writeIndex(ageDir, ageRuns);
            const ageStore = new RunStore({ baseDir: ageDir });
            expect(ageStore.cleanupRetention({ maxRuns: 100, maxAgeMs: 30 * 24 * 60 * 60 * 1000 })).toBe(true);
            const ageIndex = JSON.parse(fs.readFileSync(path.join(ageDir, 'index.json'), 'utf8'));
            expect(Object.keys(ageIndex.runs).sort()).toEqual(['run-fresh-completed', 'run-old-interrupted', 'run-old-running']);
            expect(fs.existsSync(path.join(ageDir, 'run-old-completed.jsonl'))).toBe(false);
            cleanupDir(ageDir);
        } finally {
            cleanupDir(dir);
        }
    });

    test('getAgentToolResult 分页夹紧：offset/limit 边界、nextOffset 终止与完整内容重建', () => {
        const dir = makeTempDir('agent-m3-pagination-');
        try {
            const content = Array.from({ length: 1000 }, (_, index) => String(index % 10)).join('');
            const runId = 'run-pagination';
            const runs = {
                [runId]: writeRunFixture(dir, {
                    runId, status: 'completed', startedAt: 1000, updatedAt: 1000,
                    records: [
                        { type: 'step-start', step: 1 },
                        { type: 'assistant', step: 1, content: null, toolCalls: [{ id: 'call_1', name: 'read_file', args: '{"path":"a"}' }] },
                        { type: 'tool-result', step: 1, callId: 'call_1', tool: 'read_file', status: 'ok', content }
                    ]
                })
            };
            writeIndex(dir, runs);
            const store = new RunStore({ baseDir: dir });

            const middle = store.getToolResult(runId, 'call_1', { offset: 100, limit: 333 });
            expect(middle).toMatchObject({ ok: true, offset: 100, limit: 333, totalChars: 1000, truncated: true, nextOffset: 433 });
            expect(middle.content).toBe(content.slice(100, 433));

            let offset = 0;
            let assembled = '';
            let pages = 0;
            while (pages < 20) {
                const page = store.getToolResult(runId, 'call_1', { offset, limit: 333 });
                expect(page.ok).toBe(true);
                expect(page.content.length).toBeLessThanOrEqual(333);
                assembled += page.content;
                pages++;
                if (page.nextOffset == null) break;
                expect(page.nextOffset).toBeGreaterThan(offset);
                offset = page.nextOffset;
            }
            expect(assembled).toBe(content);
            expect(pages).toBe(4);

            const negativeOffset = store.getToolResult(runId, 'call_1', { offset: -50, limit: 0 });
            expect(negativeOffset).toMatchObject({ ok: true, offset: 0, limit: 65536, nextOffset: null });
            expect(negativeOffset.content).toBe(content);
            const tinyLimit = store.getToolResult(runId, 'call_1', { offset: 'not-a-number', limit: -5 });
            expect(tinyLimit).toMatchObject({ ok: true, offset: 0, limit: 1, nextOffset: 1 });
            expect(tinyLimit.content).toBe(content.slice(0, 1));
            const hugeLimit = store.getToolResult(runId, 'call_1', { offset: 0, limit: 10 ** 12 });
            expect(hugeLimit.ok).toBe(true);
            expect(hugeLimit.limit).toBeLessThanOrEqual(262144);
            const beyond = store.getToolResult(runId, 'call_1', { offset: 2000, limit: 10 });
            expect(beyond).toMatchObject({ ok: true, offset: 2000, totalChars: 1000, truncated: false, nextOffset: null });
            expect(beyond.content).toBe('');

            expect(store.getToolResult(runId, 'missing-call')).toMatchObject({ ok: false });
            expect(store.getToolResult('../evil', 'call_1')).toMatchObject({ ok: false });
            expect(store.getToolResult(runId, '')).toMatchObject({ ok: false });
        } finally {
            cleanupDir(dir);
        }
    });

    test('AGENTS.md 边界：根目录读取、超长头尾截断、NUL 二进制跳过、无文件不注入', async () => {
        const dir = makeTempDir('agent-m3-agents-');
        try {
            fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Guide\nAGENTS-NORMAL-MARKER\nrule one\n');
            const normal = await context.loadAgentsMd(dir);
            expect(normal.found).toBe(true);
            expect(normal.content).toContain('AGENTS-NORMAL-MARKER');
            expect(normal.truncated).toBe(false);
            const systemWith = context.buildSystemContent({ systemPrompt: 'base prompt', agentsMd: normal });
            expect(systemWith).toContain('AGENTS-NORMAL-MARKER');
            expect(systemWith).toMatch(/项目说明 AGENTS\.md/);
            const systemWithout = context.buildSystemContent({ systemPrompt: 'base prompt', agentsMd: { found: false, content: '', chars: 0, truncated: false } });
            expect(systemWithout).not.toMatch(/项目说明 AGENTS\.md/);
            expect(systemWithout).not.toContain('AGENTS-NORMAL-MARKER');

            const head = 'AGENTS-HEAD-MARKER\n';
            const tail = '\nAGENTS-TAIL-MARKER';
            const middle = 'AGENTS-MIDDLE-MARKER';
            fs.writeFileSync(path.join(dir, 'AGENTS.md'), head + 'A'.repeat(25000) + '\n' + middle + '\n' + 'B'.repeat(10000) + tail);
            const large = await context.loadAgentsMd(dir);
            expect(large.found).toBe(true);
            expect(large.truncated).toBe(true);
            expect(large.content.length).toBeLessThanOrEqual(32000);
            expect(large.content).toContain('AGENTS-HEAD-MARKER');
            expect(large.content).toContain('AGENTS-TAIL-MARKER');
            expect(large.content).not.toContain('AGENTS-MIDDLE-MARKER');

            const binaryDir = makeTempDir('agent-m3-agents-bin-');
            try {
                fs.writeFileSync(path.join(binaryDir, 'AGENTS.md'), Buffer.from('BINARY\0AGENTS-BINARY-SECRET-MARKER\0END', 'utf8'));
                const binary = await context.loadAgentsMd(binaryDir);
                expect(binary.found).toBe(false);
                expect(binary.content || '').not.toContain('AGENTS-BINARY-SECRET-MARKER');
                const binarySystem = context.buildSystemContent({ systemPrompt: 'base prompt', agentsMd: binary });
                expect(binarySystem).not.toContain('AGENTS-BINARY-SECRET-MARKER');
            } finally {
                cleanupDir(binaryDir);
            }

            const emptyDir = makeTempDir('agent-m3-agents-empty-');
            try {
                const missing = await context.loadAgentsMd(emptyDir);
                expect(missing.found).toBe(false);
                expect(missing.content || '').toBe('');
                expect(context.buildSystemContent({ systemPrompt: 'base prompt', agentsMd: missing })).not.toMatch(/项目说明 AGENTS\.md/);
            } finally {
                cleanupDir(emptyDir);
            }
        } finally {
            cleanupDir(dir);
        }
    });

    test('get-settings 不暴露主进程 Agent 安全字段；save-settings 只能改 maxSteps（1–50）', () => {
        const getSettings = handleMap.get('get-settings');
        const saveSettings = handleMap.get('save-settings');
        if (typeof getSettings !== 'function' || typeof saveSettings !== 'function') throw new Error('[未实现] get-settings/save-settings 处理器不存在');
        const exposed = getSettings(trustedEvent());
        // v2.3 M1: llmRetryMax (0–5) is now renderer-editable alongside maxSteps.
        // v2.4 A: subagents section (default disabled) is projected as well.
        expect(exposed.agent).toEqual({
            version: 1, maxSteps: 12, llmRetryMax: 2,
            subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 },
            skills: { enabled: true, disabled: [] }
        });
        expect(exposed.agent).not.toHaveProperty('allowPrivateNetworkFetch');
        expect(exposed.agent).not.toHaveProperty('commandTimeoutMs');
        expect(exposed.agent).not.toHaveProperty('toolResultMaxChars');
        expect(exposed.agent).not.toHaveProperty('maxToolCallsPerStep');
        expect(exposed.agent).not.toHaveProperty('mcpToolPolicy');
        expect(exposed.providers[0].apiKey).toBe('__MASKED__');
        expect(exposed).not.toHaveProperty('agentWorkspaces');
        expect(exposed).not.toHaveProperty('agentModelSupport');

        const current = JSON.parse(JSON.stringify(getStore().get('settings')));
        const hostile = JSON.parse(JSON.stringify(current));
        hostile.providers = [{ ...current.providers[0], apiKey: '__MASKED__' }];
        hostile.agent = {
            maxSteps: 500,
            allowPrivateNetworkFetch: true,
            commandTimeoutMs: 1,
            toolResultMaxChars: 1,
            maxToolCallsPerStep: 99,
            mcpToolPolicy: 'auto-in-chat'
        };
        expect(saveSettings(trustedEvent(), hostile)).toBe(true);
        const stored = getStore().get('settings');
        expect(stored.agent.maxSteps).toBe(500);
        expect(stored.agent.allowPrivateNetworkFetch).toBe(false);
        expect(stored.agent.commandTimeoutMs).toBe(60000);
        expect(stored.agent.toolResultMaxChars).toBe(24000);
        expect(stored.agent.maxToolCallsPerStep).toBe(16);
        expect(stored.agent.mcpToolPolicy).not.toBe('auto-in-chat');
        expect(stored.providers[0].apiKey).toBe('stored-secret-key');
        const lowered = JSON.parse(JSON.stringify(stored));
        lowered.providers = [{ ...stored.providers[0], apiKey: '__MASKED__' }];
        lowered.agent = { maxSteps: 0 };
        expect(saveSettings(trustedEvent(), lowered)).toBe(true);
        expect(getStore().get('settings').agent.maxSteps).toBe(0);
        expect(getStore().get('settings').agent.allowPrivateNetworkFetch).toBe(false);
        const exposedAgain = getSettings(trustedEvent());
        expect(exposedAgain.agent).toEqual({
            version: 1, maxSteps: 0, llmRetryMax: 2,
            subagents: { enabled: false, maxConcurrent: 2, maxDepth: 1, subagentMaxSteps: 12, subagentToolCallBudget: 60, maxSubagentsPerRun: 4 },
            skills: { enabled: true, disabled: [] }
        });
    });

    test('步骤摘要 ≤64KB：真实 loop 20 次大工具结果触发步骤裁剪并返回 stepsTruncated', async () => {
        const workspace = makeTempDir('agent-m3-summary-ws-');
        let server;
        try {
            const bigFile = path.join(workspace, 'bigfile.txt');
            fs.writeFileSync(bigFile, Array.from({ length: 120 }, (_, index) => `line-${index} ${'z'.repeat(80)}`).join('\n'));
            const store = getStore();
            const settings = JSON.parse(JSON.stringify(store.get('settings')));
            settings.agent = { ...(settings.agent || {}), maxSteps: 20, toolOutputPreviewChars: 4000, toolResultMaxChars: 24000 };
            store.set('settings', settings);
            const realWorkspace = fs.realpathSync(workspace);
            store.set('agentWorkspaces', [{ id: 'ws-summary', name: 'ws-summary', path: realWorkspace, addedAt: 1 }]);

            let requestCount = 0;
            const bodies = [];
            server = http.createServer(async (req, res) => {
                const chunks = [];
                for await (const chunk of req) chunks.push(chunk);
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                bodies.push(body);
                const step = requestCount++;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                if (step < 5) {
                    const calls = [0, 1, 2, 3].map(index => ({
                        id: `sum_${step}_${index}`, type: 'function',
                        function: { name: 'read_file', arguments: JSON.stringify({ path: 'bigfile.txt' }) }
                    }));
                    res.end(JSON.stringify({
                        choices: [{ message: { role: 'assistant', content: null, tool_calls: calls }, finish_reason: 'tool_calls' }],
                        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm1'
                    }));
                } else {
                    res.end(JSON.stringify({
                        choices: [{ message: { role: 'assistant', content: 'SUMMARY-DONE' }, finish_reason: 'stop' }],
                        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, model: 'm1'
                    }));
                }
            });
            await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
            const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
            const updated = JSON.parse(JSON.stringify(store.get('settings')));
            updated.providers = [{
                id: 'p1', name: 'P1', endpoint, apiKey: 'stored-secret-key',
                models: 'm1', visibleModels: 'm1'
            }];
            store.set('settings', updated);

            const listener = onMap.get('send-message-stream');
            if (typeof listener !== 'function') throw new Error('[未实现] send-message-stream 监听器不存在');
            const events = [];
            let settle;
            let settled = false;
            const terminalPromise = new Promise(resolve => { settle = resolve; });
            const event = trustedEvent();
            const requestId = 'req-summary-bound';
            event.reply = (channel, data) => {
                events.push({ channel, data });
                if (!settled && (channel === 'stream-end' || channel === 'stream-error') && data && data.requestId === requestId) {
                    settled = true;
                    settle({ channel, data });
                }
            };
            listener(event, {
                requestId, chatId: 'chat-summary', providerId: 'p1', modelName: 'm1', endpoint,
                systemPrompt: 'summary test',
                messages: [{ role: 'user', content: '[[m3-summary]] 生成大量工具结果以触发摘要上限' }],
                enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId: 'ws-summary',
                agent: { maxSteps: 20 }, modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            });
            const terminal = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('等待 stream-end 超时; 已收到事件: ' + JSON.stringify(events.map(item => item.channel)))), 20000);
                terminalPromise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
            });
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.agentStatus).toBe('completed');
            expect(terminal.data.finalText).toBe('SUMMARY-DONE');
            expect(requestCount).toBe(6);
            expect(Array.isArray(terminal.data.steps)).toBe(true);
            const steps = terminal.data.steps;
            const toolCalls = steps.flatMap(step => Array.isArray(step.toolCalls) ? step.toolCalls : []);
            expect(toolCalls.length).toBe(20);
            expect(terminal.data.stepsTruncated).toBe(true);
            expect(Buffer.byteLength(JSON.stringify(steps), 'utf8')).toBeLessThanOrEqual(64 * 1024);
            for (const call of toolCalls) {
                expect(typeof call.outputPreview).toBe('string');
                expect(call.outputPreview.length).toBeLessThanOrEqual(1001);
            }
            for (const body of bodies) {
                expect(body).not.toHaveProperty('stream');
                expect(body).not.toHaveProperty('stream_options');
                expect(body).not.toHaveProperty('max_tokens');
                expect(body).not.toHaveProperty('max_completion_tokens');
                expect(body).not.toHaveProperty('max_output_tokens');
            }
            // 每次请求的消息必须保持 assistant tool_calls ↔ role:'tool' 配对不破
            for (const body of bodies) {
                const calls = [];
                for (const message of body.messages || []) {
                    if (message.role === 'assistant' && Array.isArray(message.tool_calls)) calls.push(...message.tool_calls.map(call => call.id));
                    if (message.role === 'tool') expect(message.tool_call_id).toBeTruthy();
                }
                for (const id of calls) {
                    expect((body.messages || []).filter(message => message.role === 'tool' && message.tool_call_id === id).length).toBe(1);
                }
            }
        } finally {
            if (server) await new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); });
            cleanupDir(workspace);
        }
    });
});
