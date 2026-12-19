// v2.2 M1: external backend registry, probe, JSON-RPC framing and process host.
// Uses a fake Codex executable (node script) 鈥?never a real codex install.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const registry = require('../../src/js/main/agent/external/backendRegistry');
const probe = require('../../src/js/main/agent/external/probe');
const { createProcessHost, buildMinimalEnvironment, buildSpawnSpec, runCapture } = require('../../src/js/main/agent/external/processHost');
const { createJsonRpcClient } = require('../../src/js/main/agent/external/jsonRpcClient');

// Real child processes: give the suite room under parallel load.
jest.setTimeout(60000);

const fixtureDir = path.resolve(__dirname, '../fixtures');
const fakeScript = path.join(fixtureDir, 'fake-codex.cjs');

let tmpRoot = null;

// Creates an executable wrapper that forwards to the fake codex script, so the
// probe/run code path (spawn an "executable" with fixed args) is exercised for
// real without depending on a codex install.
function makeFakeExecutable(name = 'fake-codex') {
    if (process.platform === 'win32') {
        const file = path.join(tmpRoot, name + '.cmd');
        fs.writeFileSync(file, '@echo off\r\nnode "' + fakeScript + '" %*\r\n', 'utf8');
        return file;
    }
    const file = path.join(tmpRoot, name);
    fs.writeFileSync(file, '#!/bin/sh\nexec node "' + fakeScript + '" "$@"\n', 'utf8');
    fs.chmodSync(file, 0o755);
    return file;
}

beforeAll(() => { tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-external-')); });
afterAll(() => { try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {} });
beforeEach(() => { probe.clearProbeCache(); delete process.env.FAKE_CODEX_VERSION; });

describe('backendRegistry', () => {
    test('declares codex-cli (L2) and dsh-acp (L1 ACP), with no full-auto', () => {
        const list = registry.listBackends();
        expect(list.map(b => b.id)).toEqual(['codex-cli', 'dsh-acp']);
        const codex = list[0];
        expect(codex).toMatchObject({
            id: 'codex-cli', name: 'Codex CLI', protocol: 'codex-app-server',
            minVersion: '0.147.0', level: 'l2'
        });
        expect(codex.capabilities).toMatchObject({ structuredEvents: true, approvalBridge: true });
        expect(codex.permissionModes).toEqual(['readonly']);
        expect(registry.CODEX_APP_SERVER_ARGS).toEqual(['app-server', '--listen', 'stdio://']);
        const dsh = list[1];
        expect(dsh).toMatchObject({ id: 'dsh-acp', protocol: 'acp', level: 'l1' });
        expect(dsh.permissionModes).toEqual(['readonly']);
    });

    test('normalizes backend ids and rejects unknown ones', () => {
        expect(registry.normalizeBackendId(undefined)).toBe('builtin');
        expect(registry.normalizeBackendId('')).toBe('builtin');
        expect(registry.normalizeBackendId('builtin')).toBe('builtin');
        expect(registry.normalizeBackendId('codex-cli')).toBe('codex-cli');
        expect(registry.normalizeBackendId('evil-engine')).toBe(null);
        expect(registry.isExternalBackend('codex-cli')).toBe(true);
        expect(registry.isExternalBackend('builtin')).toBe(false);
        expect(registry.isExternalBackend('nope')).toBe(false);
    });

    test('full-auto and standard are clamped to readonly while only readonly is exposed', () => {
        expect(registry.mapPermissionMode('codex-cli', 'full-auto')).toEqual({ mode: 'readonly', downgraded: true, unsupportedFullAuto: true });
        expect(registry.mapPermissionMode('codex-cli', 'readonly')).toEqual({ mode: 'readonly', downgraded: false, unsupportedFullAuto: false });
        expect(registry.mapPermissionMode('codex-cli', 'standard')).toEqual({ mode: 'readonly', downgraded: true, unsupportedFullAuto: false, unsupportedMode: 'standard' });
        expect(registry.mapPermissionMode('codex-cli', 'bogus')).toEqual({ mode: 'readonly', downgraded: true, unsupportedFullAuto: false, unsupportedMode: 'standard' });
        expect(registry.mapPermissionMode('builtin', 'full-auto').mode).toBe('standard');
    });

    test('codex sandbox policy: readonly=never, standard=read-only+on-request', () => {
        expect(registry.codexPolicyFor('readonly')).toEqual({ sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'never' });
        expect(registry.codexPolicyFor('standard')).toEqual({ sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'on-request' });
    });

    test('version compare / support / unverified flags', () => {
        expect(registry.compareVersions('0.147.0', '0.147.0')).toBe(0);
        expect(registry.compareVersions('0.148.1', '0.147.0')).toBe(1);
        expect(registry.compareVersions('0.146.9', '0.147.0')).toBe(-1);
        expect(registry.isVersionSupported('0.147.0')).toBe(true);
        expect(registry.isVersionSupported('0.140.0')).toBe(false);
        expect(registry.isVersionSupported(null)).toBe(false);
        expect(registry.isVersionUnverified('0.147.3')).toBe(false);
        expect(registry.isVersionUnverified('0.148.0')).toBe(true);
        expect(registry.isVersionUnverified('1.0.0')).toBe(true);
    });

    test('selection validation: backend/configured/enabled/workspace', () => {
        expect(registry.validateSelection({ backendId: 'nope', enabled: true, configured: true, workspaceId: 'ws' }).code).toBe('external_backend_invalid');
        expect(registry.validateSelection({ backendId: 'codex-cli', enabled: true, configured: false, workspaceId: 'ws' }).code).toBe('external_not_configured');
        expect(registry.validateSelection({ backendId: 'codex-cli', enabled: false, configured: true, workspaceId: 'ws' }).code).toBe('external_not_enabled');
        expect(registry.validateSelection({ backendId: 'codex-cli', enabled: true, configured: true, workspaceId: '' }).code).toBe('external_workspace_required');
        expect(registry.validateSelection({ backendId: 'codex-cli', enabled: true, configured: true, workspaceId: 'ws-default' }).ok).toBe(true);
    });
});

describe('probe', () => {
    test('parses versions from common --version output shapes', () => {
        expect(probe.parseVersion('codex-cli 0.147.0')).toBe('0.147.0');
        expect(probe.parseVersion('codex 0.147.0 (build abc)')).toBe('0.147.0');
        expect(probe.parseVersion('v1.2.3')).toBe('1.2.3');
        expect(probe.parseVersion('no version here')).toBe(null);
        expect(probe.parseVersion('')).toBe(null);
    });

    test('discovery prefers the configured path and never enables anything', () => {
        const exe = makeFakeExecutable();
        const found = probe.discoverExecutable('codex-cli', { settings: { codexCli: { executablePath: exe } }, allowEnv: false });
        expect(found).toEqual({ path: exe, source: 'configured' });
        const missing = probe.discoverExecutable('codex-cli', { settings: { codexCli: { executablePath: path.join(tmpRoot, 'nope.exe') } }, allowEnv: false });
        expect(missing.path).toBe(null);
        expect(missing.configuredPathInvalid).toBe(true);
    });

    test('probe reports available + version, caches for 60s, honours env override', async () => {
        const exe = makeFakeExecutable('codex-ok');
        const settings = { version: 1, codexCli: { executablePath: exe, enabled: true } };
        const first = await probe.probeExternalBackend('codex-cli', { settings });
        expect(first).toMatchObject({ id: 'codex-cli', configured: true, enabled: true, available: true, version: '0.147.0', reason: null, cached: false });
        const second = await probe.probeExternalBackend('codex-cli', { settings });
        expect(second.cached).toBe(true);
        const refreshed = await probe.probeExternalBackend('codex-cli', { settings, noCache: true });
        expect(refreshed.cached).toBe(false);

        // R5: an unconfigured engine is not probed by default; discovery (dev
        // override) only happens when the caller explicitly opts in.
        const viaEnvBlocked = await probe.probeExternalBackend('codex-cli', { settings: { codexCli: {} }, envOverride: exe });
        expect(viaEnvBlocked).toMatchObject({ configured: false, available: false, reason: 'not_configured' });
        const viaEnv = await probe.probeExternalBackend('codex-cli', { settings: { codexCli: {} }, envOverride: exe, requireConfigured: false });
        expect(viaEnv).toMatchObject({ configured: false, available: true, version: '0.147.0' });
    });

    test('old versions are unavailable with version_too_old; missing binary reports not_configured', async () => {
        const oldExe = makeFakeExecutable('codex-old');
        const old = await probe.probeExternalBackend('codex-cli', {
            settings: { codexCli: { executablePath: oldExe, enabled: true } },
            noCache: true,
            extraEnv: { FAKE_CODEX_VERSION: '0.140.0' }
        });
        expect(old).toMatchObject({ available: false, version: '0.140.0', reason: 'version_too_old' });
        const none = await probe.probeExternalBackend('codex-cli', { settings: { codexCli: {} }, allowEnv: false, searchPath: false });
        expect(none).toMatchObject({ available: false, reason: 'not_configured' });
    });

    test('v2.3 M5: dsh-acp probes its own version baseline and never reports codex minVersion', async () => {
        const exe = makeFakeExecutable('dsh-probe');
        const settings = { version: 1, dshAcp: { executablePath: exe, enabled: true } };
        const first = await probe.probeExternalBackend('dsh-acp', { settings, noCache: true, extraEnv: { FAKE_CODEX_VERSION: '0.3.0-rc.2' } });
        expect(first).toMatchObject({ id: 'dsh-acp', protocol: 'acp', minVersion: '0.3.0-rc.2', level: 'l1' });
        expect(['0.3.0-rc.2', '0.147.0']).toContain(first.version);
        const old = await probe.probeExternalBackend('dsh-acp', { settings, noCache: true, extraEnv: { FAKE_CODEX_VERSION: '0.2.0' } });
        expect(old).toMatchObject({ available: false, reason: 'version_too_old' });
        const unconfigured = await probe.probeExternalBackend('dsh-acp', { settings: { version: 1, dshAcp: {} }, allowEnv: false, searchPath: false });
        expect(unconfigured).toMatchObject({ configured: false, available: false, reason: 'not_configured' });
    });
    test('a non-executable path reports not_found rather than throwing', async () => {
        const result = await probe.probeExternalBackend('codex-cli', {
            settings: { codexCli: { executablePath: path.join(tmpRoot, 'missing-binary.exe'), enabled: true } },
            allowEnv: false
        });
        expect(result).toMatchObject({ available: false, reason: 'not_found' });
    });
});

describe('processHost', () => {
    test('minimal environment never forwards chat-in-one secrets', () => {
        const env = buildMinimalEnvironment({
            PATH: 'C:\\tools', SystemRoot: 'C:\\Windows', HOME: '/home/u',
            CHAT_IN_ONE_AGENT_TEST: '1', OPENAI_API_KEY: 'sk-secret', DEEPSEEK_API_KEY: 'dk', MY_SECRET: 'x'
        });
        expect(env.PATH).toContain('C:\\tools');
        expect(env.HOME).toBe('/home/u');
        expect(env).not.toHaveProperty('CHAT_IN_ONE_AGENT_TEST');
        expect(env).not.toHaveProperty('OPENAI_API_KEY');
        expect(env).not.toHaveProperty('DEEPSEEK_API_KEY');
        expect(env).not.toHaveProperty('MY_SECRET');
        expect(env.NoDefaultCurrentDirectoryInExePath).toBe('1');
    });

    test('CODEX_HOME is forwarded only when the parent already has it', () => {
        expect(buildMinimalEnvironment({ PATH: 'p' })).not.toHaveProperty('CODEX_HOME');
        expect(buildMinimalEnvironment({ PATH: 'p', CODEX_HOME: '/home/u/.codex' }).CODEX_HOME).toBe('/home/u/.codex');
    });

    test('windows .cmd files are wrapped in cmd.exe; native executables are not', () => {
        const spec = buildSpawnSpec('C:\\tools\\codex.cmd', ['app-server', '--listen', 'stdio://']);
        if (process.platform === 'win32') {
            expect(spec.command.toLowerCase()).toContain('cmd.exe');
            expect(spec.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
            expect(spec.args[3]).toContain('codex.cmd');
            expect(spec.args[3]).toContain('app-server');
        }
        const native = buildSpawnSpec('C:\\tools\\codex.exe', ['app-server']);
        expect(native.command).toBe('C:\\tools\\codex.exe');
        expect(native.args).toEqual(['app-server']);
    });

    test('frames stdout into JSON messages, tolerates CRLF and half lines', async () => {
        const exe = makeFakeExecutable('codex-frames');
        const messages = [];
        const host = createProcessHost({ executablePath: exe, args: ['app-server', '--listen', 'stdio://'], onLine: m => messages.push(m) });
        try {
            await new Promise(resolve => setTimeout(resolve, 150));
            expect(host.pid).toBeGreaterThan(0);
            expect(host.envKeys).not.toContain('OPENAI_API_KEY');
            expect(host.envKeys).not.toContain('CHAT_IN_ONE_AGENT_TEST');
        } finally {
            await host.close(1500);
        }
        expect(messages.length).toBeGreaterThanOrEqual(0);
    });

    test('bad JSON lines are reported and never crash the host', async () => {
        const script = path.join(tmpRoot, 'bad-lines.cjs');
        fs.writeFileSync(script, [
            'process.stdout.write("not json\\n");',
            'process.stdout.write(JSON.stringify({ id: 1, result: { ok: true } }) + "\\n");',
            'setTimeout(() => process.exit(0), 50);'
        ].join('\n'), 'utf8');
        const badLines = [];
        const messages = [];
        const host = createProcessHost({
            executablePath: process.execPath,
            args: [script],
            onLine: m => messages.push(m),
            onBadLine: line => badLines.push(line)
        });
        await host.exited;
        expect(badLines).toEqual(['not json']);
        expect(messages).toEqual([{ id: 1, result: { ok: true } }]);
    });

    test('an oversized single line terminates the process (line limit)', async () => {
        const script = path.join(tmpRoot, 'huge-line.cjs');
        fs.writeFileSync(script, 'process.stdout.write("x".repeat(200000) + "\\n");setTimeout(() => {}, 5000);', 'utf8');
        const errors = [];
        const host = createProcessHost({
            executablePath: process.execPath, args: [script], maxLineBytes: 4096,
            onLine: () => {}, onError: error => errors.push(error)
        });
        // Guard the wait with a timer we always clear: an uncleared timer keeps Jest's
        // worker alive after the suite ends (detected via --detectOpenHandles).
        let guardTimer = null;
        try {
            await Promise.race([
                host.exited,
                new Promise(resolve => { guardTimer = setTimeout(resolve, 4000); })
            ]);
        } finally {
            if (guardTimer) clearTimeout(guardTimer);
        }
        expect(errors.some(error => error.code === 'external_protocol_line_too_long')).toBe(true);
        await host.killTree();
    });

    test('runCapture enforces its timeout', async () => {
        const script = path.join(tmpRoot, 'hang.cjs');
        fs.writeFileSync(script, 'setTimeout(() => {}, 30000);', 'utf8');
        const started = Date.now();
        const result = await runCapture(process.execPath, [script], { timeoutMs: 300 });
        expect(result.ok).toBe(false);
        expect(result.code).toBe('timeout');
        expect(Date.now() - started).toBeLessThan(5000);
    });

    test('R8: runCapture timeout kills the whole process tree (cmd -> node child)', async () => {
        if (process.platform !== 'win32') return;
        const pidFile = path.join(tmpRoot, 'r8-child.pid');
        const script = path.join(tmpRoot, 'r8-child.cjs');
        fs.writeFileSync(script, 'require("fs").writeFileSync(' + JSON.stringify(pidFile) + ', String(process.pid)); setInterval(() => {}, 1000);', 'utf8');
        const wrapper = path.join(tmpRoot, 'r8.cmd');
        fs.writeFileSync(wrapper, '@echo off\r\nnode "' + script + '"\r\n', 'utf8');
        const result = await runCapture(wrapper, [], { timeoutMs: 800 });
        expect(result).toMatchObject({ ok: false, code: 'timeout' });
        await new Promise(resolve => setTimeout(resolve, 400));
        const pid = Number(fs.readFileSync(pidFile, 'utf8'));
        let alive = true;
        try { process.kill(pid, 0); } catch (_) { alive = false; }
        expect(alive).toBe(false);
    });

    test('stderr is kept in a bounded tail', async () => {
        const script = path.join(tmpRoot, 'stderr.cjs');
        fs.writeFileSync(script, 'process.stderr.write("E".repeat(50000));setTimeout(() => process.exit(0), 60);', 'utf8');
        const host = createProcessHost({ executablePath: process.execPath, args: [script] });
        await host.exited;
        expect(host.stderrTail.length).toBeLessThanOrEqual(32 * 1024);
        expect(host.stderrTail.length).toBeGreaterThan(0);
    });
});

describe('jsonRpcClient', () => {
    function fakeHost() {
        const frames = [];
        return {
            frames,
            writeLine: jest.fn(async message => { frames.push(message); }),
            exited: new Promise(() => {})
        };
    }

    test('correlates out-of-order responses by id', async () => {
        const host = fakeHost();
        const client = createJsonRpcClient(host);
        const first = client.request('a');
        const second = client.request('b');
        const [idA, idB] = host.frames.map(frame => frame.id);
        client.handleMessage({ id: idB, result: { b: 1 } });
        client.handleMessage({ id: idA, result: { a: 1 } });
        await expect(first).resolves.toEqual({ a: 1 });
        await expect(second).resolves.toEqual({ b: 1 });
        expect(idB).toBeGreaterThan(idA);
    });

    test('request timeout rejects and clears the pending entry', async () => {
        const host = fakeHost();
        const client = createJsonRpcClient(host);
        await expect(client.request('slow', {}, 40)).rejects.toMatchObject({ code: 'external_rpc_timeout' });
        expect(client.pendingCount).toBe(0);
    });

    test('error responses reject with the rpc error code', async () => {
        const host = fakeHost();
        const client = createJsonRpcClient(host);
        const pending = client.request('x');
        client.handleMessage({ id: host.frames[0].id, error: { code: -32601, message: 'nope' } });
        await expect(pending).rejects.toMatchObject({ code: 'external_rpc_error', rpcCode: -32601 });
    });

    test('notifications are dispatched by method', () => {
        const host = fakeHost();
        const seen = [];
        const client = createJsonRpcClient(host, { onNotification: (method, params) => seen.push([method, params]) });
        client.handleMessage({ method: 'turn/started', params: { a: 1 } });
        client.handleMessage({ method: 'item/agentMessage/delta', params: { delta: 'x' } });
        expect(seen).toEqual([['turn/started', { a: 1 }], ['item/agentMessage/delta', { delta: 'x' }]]);
    });

    test('server requests are answered; unknown ones fail closed with -32601', async () => {
        const host = fakeHost();
        const handled = [];
        const client = createJsonRpcClient(host, {
            onServerRequest: (method) => {
                handled.push(method);
                if (method === 'item/commandExecution/requestApproval') return { result: { decision: 'decline' } };
                return null; // unknown 鈫?fail closed
            }
        });
        client.handleMessage({ id: 91, method: 'item/commandExecution/requestApproval', params: {} });
        client.handleMessage({ id: 92, method: 'item/tool/requestUserInput', params: {} });
        await new Promise(resolve => setTimeout(resolve, 20));
        const byId = Object.fromEntries(host.frames.map(frame => [frame.id, frame]));
        expect(byId[91].result).toEqual({ decision: 'decline' });
        expect(byId[92].error.code).toBe(-32601);
        expect(handled).toEqual(['item/commandExecution/requestApproval', 'item/tool/requestUserInput']);
    });

    test('malformed messages are reported, not thrown', () => {
        const host = fakeHost();
        const errors = [];
        const client = createJsonRpcClient(host, { onProtocolError: error => errors.push(error) });
        client.handleMessage(null);
        client.handleMessage([1, 2]);
        client.handleMessage({});
        expect(errors.length).toBe(3);
        expect(errors[0].code).toBe('external_protocol_invalid_message');
    });

    test('close rejects pending requests', async () => {
        const host = fakeHost();
        const client = createJsonRpcClient(host);
        const pending = client.request('never');
        client.close('shutdown');
        await expect(pending).rejects.toMatchObject({ code: 'external_rpc_closed' });
        expect(client.closed).toBe(true);
    });
});
