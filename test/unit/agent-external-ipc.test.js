// v2.2 M1: settings.externalEngines main-process ownership, IPC routing and the
// external run handler (L1 text stream, stop, error fallback).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const mockState = { settings: {}, chats: [], workspaces: [] };
const mockDialog = { showMessageBox: jest.fn(), showOpenDialog: jest.fn(), showSaveDialog: jest.fn() };

jest.mock('electron', () => {
    const handlers = new Map();
    const onHandlers = new Map();
    const appHandlers = new Map();
    const app = {
        isPackaged: false,
        getVersion: jest.fn(() => '2.2.0'),
        on: jest.fn((event, handler) => { appHandlers.set(event, handler); })
    };
    return {
        ipcMain: {
            handle: jest.fn((channel, handler) => { handlers.set(channel, handler); }),
            on: jest.fn((channel, handler) => { onHandlers.set(channel, handler); })
        },
        app,
        dialog: mockDialog,
        __test: { handlers, onHandlers, appHandlers }
    };
});

jest.mock('../../src/js/main/store', () => {
    const actual = jest.requireActual('../../src/js/main/store');
    return {
        ...actual,
        getStore: jest.fn(() => ({
            get: key => key === 'settings' ? mockState.settings
                : key === 'chats' ? mockState.chats
                    : key === 'agentWorkspaces' ? mockState.workspaces : undefined,
            set: (key, value) => {
                if (key === 'settings') mockState.settings = value;
                if (key === 'chats') mockState.chats = value;
            }
        })),
        resolveApiKey: jest.fn(() => 'key'),
        protectApiKey: jest.fn(value => value),
        getEndpointOrigin: jest.fn(value => { try { return new URL(value).origin; } catch (_) { return ''; } }),
        normalizeHttpEndpoint: jest.fn(value => value),
        resolveProviderRequest: jest.fn(),
        resolveStoredProvider: jest.fn(() => ({ endpoint: 'https://x.invalid/v1', apiKey: 'k' }))
    };
});

jest.mock('../../src/js/main/agent/workspaces', () => ({
    DEFAULT_WORKSPACE_ID: 'ws-default',
    resolveWorkspace: jest.fn(id => {
        const workspace = mockState.workspaces.find(item => item.id === id);
        return workspace ? { workspace } : { error: 'workspace_not_found' };
    })
}));

jest.mock('../../src/js/main/agent/loop', () => ({
    handleAgentRequest: jest.fn(),
    shutdownAgentRuns: jest.fn().mockResolvedValue(),
    notePermissionModeChange: jest.fn(),
    registerExternalRunShutdown: jest.fn(() => () => {}),
    isChatControllerActive: jest.fn(() => false),
    acquireChatController: jest.fn(() => true),
    releaseChatController: jest.fn(),
    getActiveAgentRunCount: jest.fn(() => 0)
}));

jest.mock('../../src/js/main/agent/session', () => {
    const actual = jest.requireActual('../../src/js/main/agent/session');
    return {
        ...actual,
        deleteRunsForChats: jest.fn()
    };
});

const electron = require('electron');
const { setupIpcHandlers } = require('../../src/js/main/ipc');
const externalRun = require('../../src/js/main/agent/external/run');
const externalRegistry = require('../../src/js/main/agent/external/backendRegistry');
const externalProbe = require('../../src/js/main/agent/external/probe');
const storeModule = require('../../src/js/main/store');

const trustedEvent = (extra = {}) => ({
    senderFrame: { url: pathToFileURL(path.resolve(__dirname, '../../index.html')).href, parent: null },
    ...extra
});

// Real child processes: give the suite room under parallel load.
jest.setTimeout(60000);

function handler(channel) {
    const fn = electron.__test.handlers.get(channel);
    if (typeof fn !== 'function') throw new Error('missing handler ' + channel);
    return fn;
}

let tmpRoot = null;
const fakeScript = path.resolve(__dirname, '../fixtures/fake-codex.cjs');

function makeFakeExecutable(name = 'fake-codex', options = {}) {
    const scenario = options.scenario ? String(options.scenario) : '';
    const logFile = options.logFile ? String(options.logFile) : '';
    if (process.platform === 'win32') {
        const file = path.join(tmpRoot, name + '.cmd');
        const setLine = (scenario ? 'set FAKE_CODEX_SCENARIO=' + scenario + '\r\n' : '')
            + (logFile ? 'set "FAKE_CODEX_LOG=' + logFile + '"\r\n' : '');
        fs.writeFileSync(file, '@echo off\r\n' + setLine + 'node "' + fakeScript + '" %*\r\n', 'utf8');
        return file;
    }
    const file = path.join(tmpRoot, name);
    const exportLine = (scenario ? 'export FAKE_CODEX_SCENARIO=' + scenario + '\n' : '')
        + (logFile ? 'export FAKE_CODEX_LOG="' + logFile + '"\n' : '');
    fs.writeFileSync(file, '#!/bin/sh\n' + exportLine + 'exec node "' + fakeScript + '" "$@"\n', 'utf8');
    fs.chmodSync(file, 0o755);
    return file;
}

beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-external-ipc-'));
    setupIpcHandlers();
});

afterAll(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {} });

beforeEach(() => {
    externalProbe.clearProbeCache();
    mockState.settings = {
        providers: [{ id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: 'k' }],
        mcpServers: [],
        agent: { maxSteps: 20 },
        externalEngines: { version: 1, codexCli: { executablePath: '', enabled: false, selectedAt: 0 } }
    };
    mockState.chats = [];
    mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
    mockDialog.showOpenDialog.mockReset();
    mockDialog.showSaveDialog.mockReset();
});

describe('settings.externalEngines is main-process owned', () => {
    test('get-settings projects only configured/enabled 鈥?never the path', () => {
        mockState.settings.externalEngines.codexCli = { executablePath: 'C:\\secret\\codex.cmd', enabled: true, selectedAt: 1 };
        const visible = handler('get-settings')(trustedEvent());
        expect(visible.externalEngines).toEqual({
            version: 1,
            codexCli: { configured: true, enabled: true },
            dshAcp: { configured: false, enabled: false }
        });
        expect(JSON.stringify(visible)).not.toContain('secret');
        expect(JSON.stringify(visible)).not.toContain('executablePath');
    });

    test('save-settings restores the stored section and ignores renderer values', () => {
        mockState.settings.externalEngines.codexCli = { executablePath: 'C:\\real\\codex.cmd', enabled: true, selectedAt: 5 };
        const result = handler('save-settings')(trustedEvent(), {
            providers: [{ id: 'p1', name: 'P1', endpoint: 'https://x.invalid/v1', apiKey: '__MASKED__' }],
            externalEngines: { version: 1, codexCli: { executablePath: 'C:\\evil\\codex.exe', enabled: true } }
        });
        expect(result).toBe(true);
        expect(mockState.settings.externalEngines.codexCli.executablePath).toBe('C:\\real\\codex.cmd');
        expect(mockState.settings.externalEngines.codexCli.enabled).toBe(true);
    });

    test('path helpers: set/enable/clear keep the path out of the renderer view', () => {
        const exe = makeFakeExecutable('codex-settings');
        const fakeStore = { get: key => key === 'settings' ? mockState.settings : undefined, set: (key, value) => { if (key === 'settings') mockState.settings = value; } };
        expect(storeModule.setExternalEngineEnabled('codexCli', true, fakeStore)).toMatchObject({ ok: false, code: 'not_configured' });
        expect(storeModule.setExternalEnginePath('codexCli', exe, fakeStore)).toMatchObject({ ok: true, configured: true });
        expect(storeModule.setExternalEngineEnabled('codexCli', true, fakeStore)).toMatchObject({ ok: true, enabled: true });
        expect(storeModule.publicExternalEngines(fakeStore)).toEqual({
            version: 1,
            codexCli: { configured: true, enabled: true },
            dshAcp: { configured: false, enabled: false }
        });
        expect(storeModule.clearExternalEnginePath('codexCli', fakeStore)).toMatchObject({ ok: true, configured: false, enabled: false });
        expect(storeModule.getExternalEngines(fakeStore).codexCli.executablePath).toBe('');
    });
});

describe('external backend IPC', () => {
    test('list-external-backends reports availability without the path', async () => {
        const exe = makeFakeExecutable('codex-list');
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const result = await handler('list-external-backends')(trustedEvent());
        expect(result.ok).toBe(true);
        expect(result.backends).toHaveLength(2);
        expect(result.backends[1]).toMatchObject({ id: 'dsh-acp', name: 'DSH (ACP)', configured: false, enabled: false, available: false, protocol: 'acp', reason: 'not_configured' });
        expect(result.backends[0]).toMatchObject({
            id: 'codex-cli', name: 'Codex CLI', configured: true, enabled: true,
            available: true, version: '0.147.0', minVersion: '0.147.0', protocol: 'codex-app-server', reason: null
        });
        expect(JSON.stringify(result)).not.toContain(tmpRoot);
    });

    test('probe-external-backend rejects unknown backends and reports the unconfigured state', async () => {
        expect(await handler('probe-external-backend')(trustedEvent(), { backendId: 'nope' })).toMatchObject({ ok: false, code: 'external_backend_invalid' });
        const unconfigured = await handler('probe-external-backend')(trustedEvent(), { backendId: 'codex-cli' });
        expect(unconfigured).toMatchObject({ ok: true, configured: false });
        // Availability without a configured path depends on PATH discovery; when
        // no codex binary exists it must report a reason instead of throwing.
        if (unconfigured.available !== true) {
            expect(['not_configured', 'not_found']).toContain(unconfigured.reason);
        }
    });

    test('choose-external-engine-path uses a native dialog and never returns the path', async () => {
        const exe = makeFakeExecutable('codex-choose');
        mockDialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [exe] });
        const chosen = await handler('choose-external-engine-path')(trustedEvent(), { backendId: 'codex-cli' });
        expect(chosen).toEqual({ ok: true, configured: true });
        expect(JSON.stringify(chosen)).not.toContain(exe);
        expect(mockState.settings.externalEngines.codexCli.executablePath).toBe(exe);
        expect(mockDialog.showOpenDialog.mock.calls[0][1].properties).toEqual(['openFile']);

        mockDialog.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
        expect(await handler('choose-external-engine-path')(trustedEvent(), { backendId: 'codex-cli' })).toMatchObject({ ok: false, canceled: true });
        mockDialog.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [path.join(tmpRoot, 'missing.exe')] });
        expect(await handler('choose-external-engine-path')(trustedEvent(), { backendId: 'codex-cli' })).toMatchObject({ ok: false, code: 'not_executable' });
    });

    test('clear / enable / test IPC', async () => {
        const exe = makeFakeExecutable('codex-toggle');
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: false, selectedAt: 1 };
        expect(handler('set-external-engine-enabled')(trustedEvent(), { backendId: 'codex-cli', enabled: true })).toMatchObject({ ok: true, enabled: true });
        expect(await handler('test-external-engine')(trustedEvent(), { backendId: 'codex-cli' })).toMatchObject({ ok: true, available: true, version: '0.147.0', stage: 'initialize' });
        expect(handler('clear-external-engine-path')(trustedEvent(), { backendId: 'codex-cli' })).toMatchObject({ ok: true, configured: false, enabled: false });
        expect(handler('set-external-engine-enabled')(trustedEvent(), { backendId: 'nope', enabled: true })).toMatchObject({ ok: false, code: 'external_backend_invalid' });
    });
});

describe('send-message-stream routing', () => {
    const onStream = () => {
        const fn = electron.__test.onHandlers.get('send-message-stream');
        if (typeof fn !== 'function') throw new Error('missing send-message-stream listener');
        return fn;
    };

    test('builtin/absent backend goes to the builtin loop; codex-cli goes to the external handler', () => {
        const loop = require('../../src/js/main/agent/loop');
        const spy = jest.spyOn(externalRun, 'handleExternalAgentRequest').mockResolvedValue();
        try {
            onStream()(trustedEvent(), { requestId: 'r1', chatId: 'c1' });
            expect(loop.handleAgentRequest).toHaveBeenCalledTimes(1);
            onStream()(trustedEvent(), { requestId: 'r2', chatId: 'c1', backend: 'builtin' });
            expect(loop.handleAgentRequest).toHaveBeenCalledTimes(2);
            onStream()(trustedEvent(), { requestId: 'r3', chatId: 'c1', backend: 'codex-cli' });
            expect(spy).toHaveBeenCalledTimes(1);
            // Unknown backend ids fail closed through the external handler too.
            onStream()(trustedEvent(), { requestId: 'r4', chatId: 'c1', backend: 'evil' });
            expect(spy).toHaveBeenCalledTimes(2);
            expect(loop.handleAgentRequest).toHaveBeenCalledTimes(2);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('external run handler (L1)', () => {
    function makeEvent() {
        const events = [];
        return {
            events,
            reply: (channel, payload) => events.push({ channel, data: payload })
        };
    }
    const waitFor = async (predicate, timeout = 15000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (predicate()) return true;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        return false;
    };
    const terminalOf = events => events.find(item => item.channel === 'stream-end' || item.channel === 'stream-error');
    const noticesOf = events => events.filter(item => item.channel === 'agent-event' && item.data.type === 'agent-notice').map(item => item.data);

    test('rejects unknown backend, unconfigured engine and missing workspace without spawning', async () => {
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, { requestId: 'e1', chatId: 'c1', backend: 'nope', workspaceId: 'ws-1' });
        expect(terminalOf(event.events).data.code).toBe('external_backend_invalid');

        const event2 = makeEvent();
        await externalRun.handleExternalAgentRequest(event2, { requestId: 'e2', chatId: 'c1', backend: 'codex-cli', workspaceId: 'ws-1' });
        expect(terminalOf(event2.events).data.code).toBe('external_not_configured');

        const exe = makeFakeExecutable('codex-run-nows');
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event3 = makeEvent();
        await externalRun.handleExternalAgentRequest(event3, { requestId: 'e3', chatId: 'c1', backend: 'codex-cli', workspaceId: '' });
        expect(terminalOf(event3.events).data.code).toBe('external_workspace_required');
    });

    test('streams L2 text + structured step events, records the run', async () => {
        const exe = makeFakeExecutable('codex-run-happy');
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-run', name: 'ws-run', path: tmpRoot }];
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'e-happy', chatId: 'chat-happy', backend: 'codex-cli', workspaceId: 'ws-run',
            messages: [{ role: 'user', content: 'hello external' }]
        });
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.backend).toBe('codex-cli');
        expect(terminal.data.finalText).toBe('Hello from fake Codex');
        expect(terminal.data.agentStatus).toBe('completed');
        const text = event.events.filter(item => item.channel === 'stream-chunk').map(item => item.data.content || '').join('');
        expect(text).toBe('Hello from fake Codex');
        const agentEvents = event.events.filter(item => item.channel === 'agent-event').map(item => item.data);
        expect(agentEvents.some(item => item.type === 'agent-run-start' && item.backend === 'codex-cli' && item.maxSteps === null)).toBe(true);
        expect(agentEvents.some(item => item.type === 'agent-step-start')).toBe(true);
        expect(agentEvents.some(item => item.type === 'agent-step-end')).toBe(true);
        expect(agentEvents.some(item => item.type === 'agent-tool-call')).toBe(false);
        expect(agentEvents.some(item => item.type === 'agent-approval-request')).toBe(false);
        expect(noticesOf(event.events).some(notice => notice.code === 'external_l1_notice')).toBe(false);
        expect(noticesOf(event.events).some(notice => notice.code === 'external_backend_ready')).toBe(true);
        const runId = terminal.data.agentRunId;
        expect(runId).toBeTruthy();
        const info = require('../../src/js/main/agent/session').getDefaultRunStore().getRunInfo(runId);
        expect(info.header).toMatchObject({ backend: 'codex-cli' });
        expect(info.header.external).toMatchObject({ backend: 'codex-cli', protocol: 'codex-app-server', level: 'l2' });
        expect(info.header.external.threadId).toBeTruthy();
        expect(info.status).toBe('completed');
    });

    test('full-auto requests are downgraded to readonly with a notice', async () => {
        const exe = makeFakeExecutable('codex-run-fa');
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'e-fa', chatId: 'chat-fa', backend: 'codex-cli', workspaceId: 'ws-1',
            permissionMode: 'full-auto', messages: [{ role: 'user', content: 'hi' }]
        });
        expect(noticesOf(event.events).some(notice => notice.code === 'external_full_auto_unsupported')).toBe(true);
        const start = event.events.find(item => item.channel === 'agent-event' && item.data.type === 'agent-run-start').data;
        expect(start.permissionMode).toBe('readonly');
    });

    test('a crash mid-turn ends with stream-error and records the failure', async () => {
        const exe = makeFakeExecutable('codex-run-crash', { scenario: 'crash' });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'e-crash', chatId: 'chat-crash', backend: 'codex-cli', workspaceId: 'ws-1',
            messages: [{ role: 'user', content: 'crash please' }]
        });
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-error');
        expect(['external_process_exited', 'external_turn_failed', 'external_timeout', 'external_error']).toContain(terminal.data.code);
    });

    test('an empty user message is rejected after validation (no protocol run)', async () => {
        const exe = makeFakeExecutable('codex-run-empty');
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event = makeEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'e-empty', chatId: 'chat-empty', backend: 'codex-cli', workspaceId: 'ws-1', messages: []
        });
        const terminal = terminalOf(event.events);
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data.code).toBe('external_invalid_request');
    });
});

describe('v2.2 M1 security-review fixes (R1/R2/R3/R4/R5/R6/R7/R12/R13 + L5)', () => {
    const waitFor = async (predicate, timeout = 15000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (predicate()) return true;
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        return false;
    };
    const makeRunEvent = () => {
        const events = [];
        return { events, reply: (channel, payload) => events.push({ channel, data: payload }) };
    };
    const terminalOfRun = events => events.find(item => item.channel === 'stream-end' || item.channel === 'stream-error');

    test('R1: the concurrency slot is reserved before the first await (no TOCTOU)', async () => {
        const exe = makeFakeExecutable('codex-r1', { scenario: 'hang' });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const events = []; const pending = [];
        for (let i = 0; i < 4; i += 1) {
            const ev = makeRunEvent(); events.push(ev);
            pending.push(externalRun.handleExternalAgentRequest(ev, {
                requestId: 'r1-' + i, chatId: 'chat-r1-' + i, backend: 'codex-cli', workspaceId: 'ws-1',
                messages: [{ role: 'user', content: 'hi' }]
            }));
        }
        await waitFor(() => events.some(ev => terminalOfRun(ev.events) && terminalOfRun(ev.events).data.code === 'external_too_many_runs'), 5000);
        const rejected = events.filter(ev => terminalOfRun(ev.events) && terminalOfRun(ev.events).data.code === 'external_too_many_runs');
        expect(rejected).toHaveLength(1);
        expect(externalRun.getActiveExternalRunCount()).toBe(3);
        // cleanup: abort the three reserved runs
        for (const controller of (global.activeStreamControllers || []).slice()) { try { controller.abort(); } catch (_) {} }
        await Promise.all(pending);
        expect(externalRun.getActiveExternalRunCount()).toBe(0);
    });

    test('R2/L8: store chat.backend is authoritative for send-message-stream routing', () => {
        const loop = require('../../src/js/main/agent/loop');
        const spy = jest.spyOn(externalRun, 'handleExternalAgentRequest').mockResolvedValue();
        const notices = [];
        const ev = { ...trustedEvent(), reply: (channel, data) => notices.push({ channel, data }) };
        try {
            // store says builtin; renderer asks codex-cli 鈫?builtin wins + notice
            mockState.chats = [{ id: 'chat-r2-builtin', backend: 'builtin', messages: [] }];
            const before = loop.handleAgentRequest.mock.calls.length;
            electron.__test.onHandlers.get('send-message-stream')(ev, { requestId: 'r2-a', chatId: 'chat-r2-builtin', backend: 'codex-cli', messages: [] });
            expect(loop.handleAgentRequest.mock.calls.length).toBe(before + 1);
            expect(spy).not.toHaveBeenCalled();
            expect(notices.some(n => n.data && n.data.type === 'agent-notice' && n.data.code === 'external_backend_mismatch')).toBe(true);

            // store says codex-cli; renderer asks builtin 鈫?external wins
            mockState.chats = [{ id: 'chat-r2-ext', backend: 'codex-cli', messages: [] }];
            electron.__test.onHandlers.get('send-message-stream')(ev, { requestId: 'r2-b', chatId: 'chat-r2-ext', backend: 'builtin', messages: [] });
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
            mockState.chats = [];
        }
    });

    test('R3: external run uses the stricter of authoritative state and renderer request', async () => {
        const permissionState = require('../../src/js/main/agent/permissionState');
        const exe = makeFakeExecutable('codex-r3');
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        permissionState.setPermissionState('chat-r3', 'readonly');
        try {
            const event = makeRunEvent();
            await externalRun.handleExternalAgentRequest(event, {
                requestId: 'r3', chatId: 'chat-r3', backend: 'codex-cli', workspaceId: 'ws-1',
                permissionMode: 'standard', messages: [{ role: 'user', content: 'hi' }]
            });
            const start = event.events.find(i => i.channel === 'agent-event' && i.data.type === 'agent-run-start');
            expect(start.data.permissionMode).toBe('readonly');
            const notices = event.events.filter(i => i.channel === 'agent-event' && i.data.type === 'agent-notice').map(i => i.data.code);
            expect(notices).toContain('external_permission_clamped');
        } finally { permissionState.clearPermissionState('chat-r3'); }
    });

    test('R4/L7: CHAT_IN_ONE_CODEX_BIN is ignored in packaged builds', () => {
        const exe = makeFakeExecutable('codex-r4');
        const prevEnv = process.env.CHAT_IN_ONE_CODEX_BIN;
        const prevPackaged = electron.app.isPackaged;
        process.env.CHAT_IN_ONE_CODEX_BIN = exe;
        try {
            electron.app.isPackaged = true;
            expect(externalProbe.envOverrideAllowed()).toBe(false);
            const found = externalProbe.discoverExecutable('codex-cli', { settings: { codexCli: {} }, searchPath: false });
            expect(found.path).toBe(null);
            electron.app.isPackaged = false;
            expect(externalProbe.envOverrideAllowed()).toBe(true);
            const found2 = externalProbe.discoverExecutable('codex-cli', { settings: { codexCli: {} }, searchPath: false });
            expect(found2).toMatchObject({ path: exe, source: 'env' });
        } finally {
            electron.app.isPackaged = prevPackaged;
            if (prevEnv === undefined) delete process.env.CHAT_IN_ONE_CODEX_BIN; else process.env.CHAT_IN_ONE_CODEX_BIN = prevEnv;
        }
    });

    test('R5: unconfigured probe / list / test do not spawn', async () => {
        const exe = makeFakeExecutable('codex-r5');
        const prevEnv = process.env.CHAT_IN_ONE_CODEX_BIN;
        process.env.CHAT_IN_ONE_CODEX_BIN = exe;
        try {
            mockState.settings.externalEngines.codexCli = { executablePath: '', enabled: false, selectedAt: 0 };
            externalProbe.clearProbeCache();
            const list = await handler('list-external-backends')(trustedEvent());
            expect(list.backends[0]).toMatchObject({ configured: false, available: false, reason: 'not_configured' });
            const probed = await handler('probe-external-backend')(trustedEvent(), { backendId: 'codex-cli' });
            expect(probed).toMatchObject({ ok: true, configured: false, available: false, reason: 'not_configured' });
            const tested = await handler('test-external-engine')(trustedEvent(), { backendId: 'codex-cli' });
            expect(tested).toMatchObject({ ok: false, code: 'not_configured' });
        } finally {
            if (prevEnv === undefined) delete process.env.CHAT_IN_ONE_CODEX_BIN; else process.env.CHAT_IN_ONE_CODEX_BIN = prevEnv;
        }
    });

    test('R6: a stream of unparseable protocol lines ends the run with external_protocol_error', async () => {
        const exe = makeFakeExecutable('codex-r6', { scenario: 'bad-lines' });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'r6', chatId: 'chat-r6', backend: 'codex-cli', workspaceId: 'ws-1',
            messages: [{ role: 'user', content: 'bad lines' }]
        });
        const terminal = terminalOfRun(event.events);
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data.code).toBe('external_protocol_error');
    });

    test('R7: abort during initialize cancels the run and never sends turn/start', async () => {
        const logFile = path.join(tmpRoot, 'codex-r7.log.jsonl');
        const exe = makeFakeExecutable('codex-r7', { scenario: 'hang-init', logFile });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event = makeRunEvent();
        const pending = externalRun.handleExternalAgentRequest(event, {
            requestId: 'r7', chatId: 'chat-r7', backend: 'codex-cli', workspaceId: 'ws-1',
            messages: [{ role: 'user', content: 'hang init' }]
        });
        const controller = (global.activeStreamControllers || []).find(c => c.requestId === 'r7');
        await waitFor(() => !!controller, 2000);
        // Wait until the fake engine actually logged the initialize request
        // (the .cmd wrapper can take longer than 200ms under load).
        await waitFor(() => {
            try { return fs.readFileSync(logFile, 'utf8').includes('"method":"initialize"'); } catch (_) { return false; }
        }, 5000);
        controller.abort();
        await pending;
        const terminal = terminalOfRun(event.events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.cancelled).toBe(true);
        const log = fs.readFileSync(logFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
        expect(log.some(entry => entry.kind === 'request' && entry.method === 'initialize')).toBe(true);
        expect(log.some(entry => entry.kind === 'request' && entry.method === 'turn/start')).toBe(false);
    });

    test('R12: request/set-agent-permission-mode reject full-auto for external chats', async () => {
        mockState.chats = [{ id: 'chat-r12', title: 'R12', workspaceId: 'ws-1', backend: 'codex-cli' }];
        const res = await handler('request-agent-permission-mode')(trustedEvent(), { chatId: 'chat-r12', mode: 'full-auto', workspaceId: 'ws-1' });
        expect(res).toMatchObject({ ok: false, code: 'external_full_auto_unsupported' });
        const res2 = handler('set-agent-permission-mode')(trustedEvent(), { chatId: 'chat-r12', mode: 'full-auto' });
        expect(res2).toMatchObject({ ok: false, code: 'external_full_auto_unsupported' });
        mockState.chats = [];
    });

    test('R13: error text never leaks the configured executable path', () => {
        const exe = makeFakeExecutable('codex-r13');
        expect(externalRun.sanitizeErrorText('spawn ' + exe + ' ENOENT', exe, tmpRoot)).not.toContain(exe);
        expect(externalRun.sanitizeErrorText('spawn ' + exe + ' ENOENT', exe, tmpRoot)).toContain('<external-engine>');
        expect(externalRun.sanitizeErrorText('C:\\Users\\alice\\AppData\\x', exe, tmpRoot)).not.toContain('alice');
    });

    test('L5: initialize failure still leaves a run record with error status', async () => {
        const exe = makeFakeExecutable('codex-l5', { scenario: 'fail-init' });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'l5', chatId: 'chat-l5', backend: 'codex-cli', workspaceId: 'ws-1',
            messages: [{ role: 'user', content: 'hi' }]
        });
        const terminal = terminalOfRun(event.events);
        expect(terminal.channel).toBe('stream-error');
        expect(terminal.data.agentRunId).toBeTruthy();
        const info = require('../../src/js/main/agent/session').getDefaultRunStore().getRunInfo(terminal.data.agentRunId);
        expect(info.header).toMatchObject({ backend: 'codex-cli' });
        expect(info.status).toBe('error');
    });
});

describe('v2.2 M2 approval bridge through run.js', () => {
    const waitFor = async (predicate, timeout = 15000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) { if (predicate()) return true; await new Promise(resolve => setTimeout(resolve, 20)); }
        return false;
    };
    const makeRunEvent = () => { const events = []; return { events, reply: (channel, payload) => events.push({ channel, data: payload }) }; };
    const terminalOfRun = events => events.find(item => item.channel === 'stream-end' || item.channel === 'stream-error');
    const readLog = p => fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));

    test('command approval allow_once 鈫?agent-approval-request 鈫?Codex receives {decision:"accept"} 鈫?tool result ok', async () => {
        const logPath = path.join(tmpRoot, 'approval-run-allow.log.jsonl');
        const exe = makeFakeExecutable('codex-approval-allow', { scenario: 'approval-command', logFile: logPath });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const reg = require('../../src/js/main/agent/external/backendRegistry');
        const spy = jest.spyOn(reg, 'mapPermissionMode').mockReturnValue({ mode: 'standard', downgraded: false, unsupportedFullAuto: false });
        try {
            const event = makeRunEvent();
            const requestId = 'appr-allow-' + Date.now();
            const pending = externalRun.handleExternalAgentRequest(event, {
                requestId, chatId: requestId + '-chat', backend: 'codex-cli', workspaceId: 'ws-1',
                permissionMode: 'standard', messages: [{ role: 'user', content: 'run a command' }]
            });
            await waitFor(() => event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request'));
            const request = event.events.find(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request').data;
            expect(request).toMatchObject({ source: 'external', risk: 'command', title: '执行命令', callId: 'item_cmd_approval_1' });
            expect(request.external).toMatchObject({ itemId: 'item_cmd_approval_1' });
            const approvals = require('../../src/js/main/agent/approvals');
            expect(approvals.resolveApproval({ requestId, approvalId: request.approvalId, decision: 'allow_once' })).toEqual({ ok: true });
            await pending;
            const terminal = terminalOfRun(event.events);
            expect(terminal.channel).toBe('stream-end');
            expect(terminal.data.finalText).toBe('Hello from fake Codex');
            expect(event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-tool-result' && i.data.status === 'ok')).toBe(true);
            const log = readLog(logPath);
            expect(log.find(e => e.kind === 'approval-response').decision).toBe('accept');
            expect(log.some(e => e.kind === 'request' && e.method === 'thread/start' && e.params.approvalPolicy === 'on-request')).toBe(true);
        } finally { spy.mockRestore(); }
    });

    test('command approval deny 鈫?Codex receives {decision:"decline"} and item denied', async () => {
        const logPath = path.join(tmpRoot, 'approval-run-deny.log.jsonl');
        const exe = makeFakeExecutable('codex-approval-deny', { scenario: 'approval-command', logFile: logPath });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const reg = require('../../src/js/main/agent/external/backendRegistry');
        const spy = jest.spyOn(reg, 'mapPermissionMode').mockReturnValue({ mode: 'standard', downgraded: false, unsupportedFullAuto: false });
        try {
            const event = makeRunEvent();
            const requestId = 'appr-deny-' + Date.now();
            const pending = externalRun.handleExternalAgentRequest(event, {
                requestId, chatId: requestId + '-chat', backend: 'codex-cli', workspaceId: 'ws-1',
                permissionMode: 'standard', messages: [{ role: 'user', content: 'run a command' }]
            });
            await waitFor(() => event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request'));
            const request = event.events.find(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request').data;
            require('../../src/js/main/agent/approvals').resolveApproval({ requestId, approvalId: request.approvalId, decision: 'deny' });
            await pending;
            const log = readLog(logPath);
            expect(log.find(e => e.kind === 'approval-response').decision).toBe('decline');
            expect(event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-tool-result' && i.data.status === 'denied')).toBe(true);
        } finally { spy.mockRestore(); }
    });

    test('readonly grade auto-declines a stray approval request without any card', async () => {
        const logPath = path.join(tmpRoot, 'approval-run-ro.log.jsonl');
        const exe = makeFakeExecutable('codex-approval-ro', { scenario: 'approval-command', logFile: logPath });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event = makeRunEvent();
        const requestId = 'appr-ro-' + Date.now();
        await externalRun.handleExternalAgentRequest(event, {
            requestId, chatId: requestId + '-chat', backend: 'codex-cli', workspaceId: 'ws-1',
            permissionMode: 'readonly', messages: [{ role: 'user', content: 'x' }]
        });
        expect(event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request')).toBe(false);
        expect(event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-notice' && i.data.code === 'external_approval_readonly_denied')).toBe(true);
        expect(readLog(logPath).find(e => e.kind === 'approval-response').decision).toBe('decline');
    });

    test('M2-S2: a terminal run cancels its pending approval (no pending left)', async () => {
        const exe = makeFakeExecutable('codex-approval-orphan', { scenario: 'approval-orphan' });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const reg = require('../../src/js/main/agent/external/backendRegistry');
        const spy = jest.spyOn(reg, 'mapPermissionMode').mockReturnValue({ mode: 'standard', downgraded: false, unsupportedFullAuto: false });
        try {
            const event = makeRunEvent();
            const requestId = 'appr-orphan-' + Date.now();
            const pending = externalRun.handleExternalAgentRequest(event, {
                requestId, chatId: requestId + '-chat', backend: 'codex-cli', workspaceId: 'ws-1',
                permissionMode: 'standard', messages: [{ role: 'user', content: 'orphan approval' }]
            });
            await waitFor(() => event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request'));
            const request = event.events.find(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request').data;
            await pending;
            expect(terminalOfRun(event.events).channel).toBe('stream-end');
            const approvals = require('../../src/js/main/agent/approvals');
            expect(approvals.getApprovalBroker().listPending(requestId)).toHaveLength(0);
            expect(approvals.resolveApproval({ requestId, approvalId: request.approvalId, decision: 'allow_once' }).code).toBe('stale');
        } finally { spy.mockRestore(); }
    });

    test('D2: an unknown notification emits an external_unknown_event notice (no crash)', async () => {
        const exe = makeFakeExecutable('codex-unknown-notification', { scenario: 'unknown-notification' });
        mockState.settings.externalEngines.codexCli = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'unknown-notif-' + Date.now(), chatId: 'unknown-notif-chat', backend: 'codex-cli', workspaceId: 'ws-1',
            messages: [{ role: 'user', content: 'unknown notification' }]
        });
        expect(event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-notice' && i.data.code === 'external_unknown_event')).toBe(true);
        expect(terminalOfRun(event.events).channel).toBe('stream-end');
    });

    test('M2-S3: send-message-stream without requestId is rejected before routing', () => {
        const onStream = electron.__test.onHandlers.get('send-message-stream');
        const spy = jest.spyOn(externalRun, 'handleExternalAgentRequest').mockResolvedValue();
        try {
            const replies = [];
            const evt = trustedEvent({ reply: (channel, payload) => replies.push({ channel, payload }) });
            onStream(evt, { chatId: 'c1', backend: 'codex-cli' });
            expect(spy).not.toHaveBeenCalled();
            expect(replies[0].channel).toBe('stream-error');
            expect(replies[0].payload.code).toBe('invalid_request');
        } finally { spy.mockRestore(); }
    });
});

describe('v2.3 M5 ACP (dsh-acp) run dispatch', () => {
    const fakeAcpScript = path.resolve(__dirname, '../fixtures/fake-acp-agent.cjs');
    const waitFor = async (predicate, timeout = 15000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) { if (predicate()) return true; await new Promise(resolve => setTimeout(resolve, 20)); }
        return false;
    };
    const makeRunEvent = () => { const events = []; return { events, reply: (channel, payload) => events.push({ channel, data: payload }) }; };
    const terminalOfRun = events => events.find(item => item.channel === 'stream-end' || item.channel === 'stream-error');
    const noticesOfRun = events => events.filter(item => item.channel === 'agent-event' && item.data.type === 'agent-notice').map(item => item.data);
    const readLog = p => fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));

    function makeFakeAcpExecutable(name, scenario = 'happy', logFile = '') {
        if (process.platform === 'win32') {
            const file = path.join(tmpRoot, name + '.cmd');
            const setLine = (scenario ? 'set FAKE_ACP_SCENARIO=' + scenario + '\r\n' : '')
                + (logFile ? 'set "FAKE_ACP_LOG=' + logFile + '"\r\n' : '');
            fs.writeFileSync(file, '@echo off\r\n' + setLine + 'node "' + fakeAcpScript + '" %*\r\n', 'utf8');
            return file;
        }
        const file = path.join(tmpRoot, name);
        const exportLine = (scenario ? 'export FAKE_ACP_SCENARIO=' + scenario + '\n' : '')
            + (logFile ? 'export FAKE_ACP_LOG="' + logFile + '"\n' : '');
        fs.writeFileSync(file, '#!/bin/sh\n' + exportLine + 'exec node "' + fakeAcpScript + '" "$@"\n', 'utf8');
        fs.chmodSync(file, 0o755);
        return file;
    }

    test('dsh-acp is not spawned when unconfigured or no workspace', async () => {
        mockState.settings.externalEngines.dshAcp = { executablePath: '', enabled: false, selectedAt: 0 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event1 = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event1, {
            requestId: 'dsh-unconfigured', chatId: 'dsh-unconfigured-chat', backend: 'dsh-acp', workspaceId: 'ws-1',
            messages: [{ role: 'user', content: 'hi' }]
        });
        expect(terminalOfRun(event1.events).data.code).toBe('external_not_configured');
        const exe = makeFakeAcpExecutable('fake-acp-nows', 'happy');
        mockState.settings.externalEngines.dshAcp = { executablePath: exe, enabled: true, selectedAt: 1 };
        const event2 = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event2, {
            requestId: 'dsh-nows', chatId: 'dsh-nows-chat', backend: 'dsh-acp', workspaceId: '',
            messages: [{ role: 'user', content: 'hi' }]
        });
        expect(terminalOfRun(event2.events).data.code).toBe('external_workspace_required');
    });

    test('dsh-acp happy path: ACP session/new + prompt, L1 text + tool cards + usage, run header backend dsh-acp', async () => {
        const logPath = path.join(tmpRoot, 'acp-happy.log.jsonl');
        const exe = makeFakeAcpExecutable('fake-acp-happy', 'happy', logPath);
        mockState.settings.externalEngines.dshAcp = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'dsh-happy-' + Date.now(), chatId: 'dsh-happy-chat-' + Date.now(), backend: 'dsh-acp', workspaceId: 'ws-1',
            permissionMode: 'readonly', messages: [{ role: 'user', content: 'hello acp' }]
        });
        const terminal = terminalOfRun(event.events);
        expect(terminal.channel).toBe('stream-end');
        expect(terminal.data.backend).toBe('dsh-acp');
        expect(terminal.data.agentStatus).toBe('completed');
        expect(terminal.data.finalText).toBe('ACP hello');
        const text = event.events.filter(i => i.channel === 'stream-chunk').map(i => i.data.content || '').join('');
        expect(text).toBe('ACP hello');
        const agentEvents = event.events.filter(i => i.channel === 'agent-event').map(i => i.data);
        expect(agentEvents.some(i => i.type === 'agent-run-start' && i.backend === 'dsh-acp' && i.maxSteps === null)).toBe(true);
        expect(agentEvents.some(i => i.type === 'agent-tool-call' && i.tool === 'acp:tool')).toBe(true);
        expect(agentEvents.some(i => i.type === 'agent-tool-result' && i.status === 'ok')).toBe(true);
        expect(agentEvents.some(i => i.type === 'agent-step-end')).toBe(true);
        expect(noticesOfRun(event.events).some(n => n.code === 'external_no_token_delta')).toBe(true);
        expect(agentEvents.some(i => i.type === 'agent-approval-request')).toBe(false);
        const runId = terminal.data.agentRunId;
        const info = require('../../src/js/main/agent/session').getDefaultRunStore().getRunInfo(runId);
        expect(info.header).toMatchObject({ backend: 'dsh-acp' });
        expect(info.header.external).toMatchObject({ backend: 'dsh-acp', protocol: 'acp', level: 'l1' });
        expect(info.header.external.threadId).toBeTruthy();
        expect(info.status).toBe('completed');
        const log = readLog(logPath);
        expect(log.some(e => e.kind === 'received' && e.message.method === 'initialize')).toBe(true);
        const realTmpRoot = fs.realpathSync.native(tmpRoot);
        expect(log.some(e => e.kind === 'received' && e.message.method === 'session/new' && e.message.params.cwd === realTmpRoot)).toBe(true);
        expect(log.some(e => e.kind === 'received' && e.message.method === 'session/prompt')).toBe(true);
        const envEntry = log.find(e => e.kind === 'env');
        expect(envEntry.keys).not.toContain('OPENAI_API_KEY');
        expect(envEntry.keys).not.toContain('CODEX_API_KEY');
    });

    test('dsh-acp readonly auto-rejects session/request_permission and never opens an approval card', async () => {
        const logPath = path.join(tmpRoot, 'acp-perm-ro.log.jsonl');
        const exe = makeFakeAcpExecutable('fake-acp-perm-ro', 'permission', logPath);
        mockState.settings.externalEngines.dshAcp = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'dsh-perm-ro-' + Date.now(), chatId: 'dsh-perm-ro-chat', backend: 'dsh-acp', workspaceId: 'ws-1',
            permissionMode: 'readonly', messages: [{ role: 'user', content: 'run a tool' }]
        });
        const agentEvents = event.events.filter(i => i.channel === 'agent-event').map(i => i.data);
        expect(agentEvents.some(i => i.type === 'agent-approval-request')).toBe(false);
        expect(noticesOfRun(event.events).some(n => n.code === 'external_approval_readonly_denied')).toBe(true);
        const log = readLog(logPath);
        const permissionResponse = log.find(e => e.kind === 'permission-response');
        expect(permissionResponse.response.outcome).toEqual({ outcome: 'selected', optionId: 'reject-once' });
        expect(terminalOfRun(event.events).channel).toBe('stream-end');
    });

    test('dsh-acp standard (mocked registry) maps allow_once to ACP option and deny to reject_once', async () => {
        const reg = require('../../src/js/main/agent/external/backendRegistry');
        const spy = jest.spyOn(reg, 'mapPermissionMode').mockReturnValue({ mode: 'standard', downgraded: false, unsupportedFullAuto: false });
        try {
            const logPath = path.join(tmpRoot, 'acp-perm-allow.log.jsonl');
            const exe = makeFakeAcpExecutable('fake-acp-perm-allow', 'permission', logPath);
            mockState.settings.externalEngines.dshAcp = { executablePath: exe, enabled: true, selectedAt: 1 };
            mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
            const event = makeRunEvent();
            const requestId = 'dsh-perm-allow-' + Date.now();
            const pending = externalRun.handleExternalAgentRequest(event, {
                requestId, chatId: requestId + '-chat', backend: 'dsh-acp', workspaceId: 'ws-1',
                permissionMode: 'standard', messages: [{ role: 'user', content: 'run a tool' }]
            });
            await waitFor(() => event.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request'));
            const request = event.events.find(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request').data;
            expect(request).toMatchObject({ tool: 'acp:tool', source: 'external', risk: 'command' });
            expect(request.external).toMatchObject({ itemId: 'tool_1' });
            const approvals = require('../../src/js/main/agent/approvals');
            expect(approvals.resolveApproval({ requestId, approvalId: request.approvalId, decision: 'allow_once' })).toEqual({ ok: true });
            await pending;
            const log = readLog(logPath);
            expect(log.find(e => e.kind === 'permission-response').response.outcome).toEqual({ outcome: 'selected', optionId: 'allow-once' });
            expect(terminalOfRun(event.events).channel).toBe('stream-end');

            const logPath2 = path.join(tmpRoot, 'acp-perm-deny.log.jsonl');
            const exe2 = makeFakeAcpExecutable('fake-acp-perm-deny', 'permission', logPath2);
            mockState.settings.externalEngines.dshAcp = { executablePath: exe2, enabled: true, selectedAt: 1 };
            const event2 = makeRunEvent();
            const requestId2 = 'dsh-perm-deny-' + Date.now();
            const pending2 = externalRun.handleExternalAgentRequest(event2, {
                requestId: requestId2, chatId: requestId2 + '-chat', backend: 'dsh-acp', workspaceId: 'ws-1',
                permissionMode: 'standard', messages: [{ role: 'user', content: 'run a tool' }]
            });
            await waitFor(() => event2.events.some(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request'));
            const request2 = event2.events.find(i => i.channel === 'agent-event' && i.data.type === 'agent-approval-request').data;
            expect(approvals.resolveApproval({ requestId: requestId2, approvalId: request2.approvalId, decision: 'deny' })).toEqual({ ok: true });
            await pending2;
            const log2 = readLog(logPath2);
            expect(log2.find(e => e.kind === 'permission-response').response.outcome).toEqual({ outcome: 'selected', optionId: 'reject-once' });
        } finally { spy.mockRestore(); }
    });

    test('dsh-acp crash mid-prompt ends with stream-error and records the failure', async () => {
        const exe = makeFakeAcpExecutable('fake-acp-crash', 'crash');
        mockState.settings.externalEngines.dshAcp = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'dsh-crash-' + Date.now(), chatId: 'dsh-crash-chat', backend: 'dsh-acp', workspaceId: 'ws-1',
            permissionMode: 'readonly', messages: [{ role: 'user', content: 'crash' }]
        });
        const terminal = terminalOfRun(event.events);
        expect(terminal.channel).toBe('stream-error');
        expect(['external_process_exited', 'external_turn_failed', 'external_error', 'external_protocol_error']).toContain(terminal.data.code);
    });

    test('dsh-acp full-auto is downgraded to readonly with a notice', async () => {
        const exe = makeFakeAcpExecutable('fake-acp-fa', 'happy');
        mockState.settings.externalEngines.dshAcp = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'dsh-fa-' + Date.now(), chatId: 'dsh-fa-chat', backend: 'dsh-acp', workspaceId: 'ws-1',
            permissionMode: 'full-auto', messages: [{ role: 'user', content: 'hi' }]
        });
        expect(noticesOfRun(event.events).some(n => n.code === 'external_full_auto_unsupported')).toBe(true);
        const start = event.events.find(i => i.channel === 'agent-event' && i.data.type === 'agent-run-start').data;
        expect(start.permissionMode).toBe('readonly');
    });

    test('dsh-acp stored chat backend mismatch fails closed', async () => {
        mockState.chats = [{ id: 'dsh-mismatch-chat', backend: 'codex-cli' }];
        const exe = makeFakeAcpExecutable('fake-acp-mismatch', 'happy');
        mockState.settings.externalEngines.dshAcp = { executablePath: exe, enabled: true, selectedAt: 1 };
        mockState.workspaces = [{ id: 'ws-1', name: 'ws1', path: tmpRoot }];
        const event = makeRunEvent();
        await externalRun.handleExternalAgentRequest(event, {
            requestId: 'dsh-mismatch', chatId: 'dsh-mismatch-chat', backend: 'dsh-acp', workspaceId: 'ws-1',
            messages: [{ role: 'user', content: 'hi' }]
        });
        expect(terminalOfRun(event.events).data.code).toBe('external_backend_mismatch');
    });
});
