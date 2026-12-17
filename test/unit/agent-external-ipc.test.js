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
    if (process.platform === 'win32') {
        const file = path.join(tmpRoot, name + '.cmd');
        const setLine = scenario ? 'set FAKE_CODEX_SCENARIO=' + scenario + '\r\n' : '';
        fs.writeFileSync(file, '@echo off\r\n' + setLine + 'node "' + fakeScript + '" %*\r\n', 'utf8');
        return file;
    }
    const file = path.join(tmpRoot, name);
    const exportLine = scenario ? 'export FAKE_CODEX_SCENARIO=' + scenario + '\n' : '';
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
    test('get-settings projects only configured/enabled — never the path', () => {
        mockState.settings.externalEngines.codexCli = { executablePath: 'C:\\secret\\codex.cmd', enabled: true, selectedAt: 1 };
        const visible = handler('get-settings')(trustedEvent());
        expect(visible.externalEngines).toEqual({ version: 1, codexCli: { configured: true, enabled: true } });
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
        expect(storeModule.publicExternalEngines(fakeStore)).toEqual({ version: 1, codexCli: { configured: true, enabled: true } });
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
        expect(result.backends).toHaveLength(1);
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

    test('streams L1 text, records the run and never emits step/tool/approval events', async () => {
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
        expect(agentEvents.some(item => item.type === 'agent-step-start')).toBe(false);
        expect(agentEvents.some(item => item.type === 'agent-tool-call')).toBe(false);
        expect(agentEvents.some(item => item.type === 'agent-approval-request')).toBe(false);
        expect(noticesOf(event.events).some(notice => notice.code === 'external_l1_notice')).toBe(true);
        expect(noticesOf(event.events).some(notice => notice.code === 'external_backend_ready')).toBe(true);
        const runId = terminal.data.agentRunId;
        expect(runId).toBeTruthy();
        const info = require('../../src/js/main/agent/session').getDefaultRunStore().getRunInfo(runId);
        expect(info.header).toMatchObject({ backend: 'codex-cli' });
        expect(info.header.external).toMatchObject({ backend: 'codex-cli', protocol: 'codex-app-server', level: 'l1' });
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
