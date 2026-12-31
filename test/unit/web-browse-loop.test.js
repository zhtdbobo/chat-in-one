// Loop integration: web_browse screenshot delivered ONLY to vision models after paired tool messages;
// base64 never written into tool messages or run JSONL on disk.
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
    DEFAULT_AGENT_SETTINGS: { maxSteps: 10, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000, toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false }
}));

jest.mock('../../src/js/main/agent/tools/webBrowser', () => ({
    createWebBrowserTool: jest.fn(() => ({
        name: 'web_browse', title: '浏览器打开网页', permission: 'auto', risk: 'network', mutating: false, source: 'builtin',
        parameters: { type: 'object', properties: { url: { type: 'string' } } },
        prepare: args => ({ ok: true, args }),
        execute: async args => {
            const r = { ok: true, text: 'JS渲染后的正文文字', finalUrl: args.url, title: '渲染页' };
            Object.defineProperty(r, 'screenshotDataUrl', { value: 'data:image/jpeg;base64,MOCKJPEG', enumerable: false });
            return r;
        }
    })),
    normalizeBrowseInput: args => ({ ok: true, args }),
    executeWebBrowse: jest.fn()
}));

const { fetchRoundWithFallback, consumeResponse } = require('../../src/js/main/modelTransport');
const { getStore, getAgentSettings, resolveStoredProvider } = require('../../src/js/main/store');
const { handleAgentRequest } = require('../../src/js/main/agent/loop');
const { resetDefaultRunStore, getDefaultRunStore } = require('../../src/js/main/agent/session');
const { closeAllApprovals } = require('../../src/js/main/agent/approvals');
const permissionState = require('../../src/js/main/agent/permissionState');

let baseDir, workspaceDir, script, modelRequestsBodies;

async function runOnce(vision) {
    script = [
        { toolCalls: [{ id: 'call_wb_1', name: 'web_browse', args: JSON.stringify({ url: 'https://example.test/' }) }] },
        { content: '看到了网页正文和截图' }
    ];
    modelRequestsBodies = [];
    consumeResponse.mockImplementation(async (response) => {
        modelRequestsBodies.push(response);
        const step = script.shift();
        return { content: step.content || '', reasoning: '', toolCalls: step.toolCalls || [], usage: null, model: 'm', firstTokenLatency: 2, finishReason: step.content ? 'stop' : 'tool_calls' };
    });
    const events = [];
    await handleAgentRequest({ reply: (ch, d) => events.push({ ch, d }) }, {
        requestId: 'req-wb-' + Math.random().toString(36).slice(2, 7), chatId: 'chat-wb', providerId: 'prov-1', modelName: vision ? 'vision-model' : 'text-model',
        messages: [{ role: 'user', content: '打开网页看看' }], workspaceId: 'ws-wb', permissionMode: 'full-auto', agent: { maxSteps: 5 }, modelCapabilities: { tools: true }, agentRunRefs: []
    });
    return events;
}

beforeEach(() => {
    permissionState.clearAllPermissionStates();
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-loop-'));
    workspaceDir = path.join(baseDir, 'ws');
    process.env.CHAT_IN_ONE_AGENT_RUNS_DIR = path.join(baseDir, 'runs');
    fs.mkdirSync(workspaceDir, { recursive: true });
    resetDefaultRunStore();
    global.activeStreamControllers = [];
    jest.clearAllMocks();
    script = [];
    getStore.mockReturnValue({
        get: key => {
            if (key === 'agentWorkspaces') return [{ id: 'ws-wb', name: 'ws', path: workspaceDir }];
            if (key === 'settings') return {
                providers: [{ id: 'prov-1', name: 'p1', endpoint: 'https://ep.invalid/v1', allModels: [
                    { id: 'vision-model', inputModalities: ['text', 'image'], capabilities: { vision: true } },
                    { id: 'text-model', inputModalities: ['text'] }
                ] }]
            };
            return undefined;
        },
        set: jest.fn()
    });
    getAgentSettings.mockReturnValue({ maxSteps: 10, maxToolCallsPerStep: 16, commandTimeoutMs: 60000, fetchTimeoutMs: 20000, toolResultMaxChars: 24000, toolOutputPreviewChars: 4000, allowPrivateNetworkFetch: false });
    resolveStoredProvider.mockReturnValue({ endpoint: 'https://ep.invalid/v1', apiKey: 'k' });
    fetchRoundWithFallback.mockResolvedValue({ body: 'unused' });
});

afterEach(() => {
    closeAllApprovals();
    permissionState.clearAllPermissionStates();
    delete process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
});

test('vision model receives screenshot image_url AFTER paired tool results; JSONL clean', async () => {
    const events = await runOnce(true);
    expect(events.find(e => e.ch === 'stream-error')).toBeUndefined();
    expect(modelRequestsBodies.length).toBe(2);

    // Loop passes modelInfo into buildRequestBody; inspect call args body.messages via fetchRoundWithFallback.mock.calls[1][2]
    const secondBody = fetchRoundWithFallback.mock.calls[1][2];
    const msgs = secondBody.messages;
    const toolIdx = msgs.findIndex(m => m.role === 'tool' && m.tool_call_id === 'call_wb_1');
    expect(toolIdx).toBeGreaterThan(0);
    const imgMsg = msgs[toolIdx + 1];
    expect(imgMsg.role).toBe('user');
    expect(Array.isArray(imgMsg.content)).toBe(true);
    const imgPart = imgMsg.content.find(p => p.type === 'image_url');
    expect(imgPart && imgPart.image_url.url).toBe('data:image/jpeg;base64,MOCKJPEG');
    // Tool message text itself contains no base64
    expect(String(msgs[toolIdx].content)).not.toContain('MOCKJPEG');

    // Run JSONL has no base64 screenshot embedded
    const runsDir = process.env.CHAT_IN_ONE_AGENT_RUNS_DIR;
    const files = fs.readdirSync(runsDir).filter(f => f.endsWith('.jsonl'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
        expect(fs.readFileSync(path.join(runsDir, f), 'utf8')).not.toContain('MOCKJPEG');
    }
});

test('non-vision text-only model does NOT get image part injected (text result only)', async () => {
    await runOnce(false);
    const secondBody = fetchRoundWithFallback.mock.calls[1][2];
    const msgs = secondBody.messages;
    const hasInlineImage = msgs.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'));
    expect(hasInlineImage).toBe(false);
    expect(msgs.some(m => m.role === 'tool' && String(m.content).includes('JS渲染后的正文文字'))).toBe(true);
});
