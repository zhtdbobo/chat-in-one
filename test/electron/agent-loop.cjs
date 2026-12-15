// Agent M1 真实链路验收测试（Electron 主进程脚本）。
// 运行方式：npm run test:agent（或 npx electron test/electron/agent-loop.cjs）。
// 若继承到 ELECTRON_RUN_AS_NODE=1，脚本会自动清除该变量并以真正的 Electron 模式重启自身；
// 无法重启时（例如用普通 node 启动）会给出明确错误并退出 2。
// 覆盖范围：AGENTS.md / docs/agent-upgrade-plan.md §8 M1 验收点。
// 不加载 main.js，而是按测试需要调用 initStore/setupIpcHandlers 并加载真实 index.html+preload，
// 所有 HTTP 均走 127.0.0.1 回环夹具，userData 与工作区都位于临时目录。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
let electron = require('electron');
if (typeof electron === 'string' || !electron.app) {
    if (!process.env.CHAT_IN_ONE_AGENT_E2E_REEXEC) {
        const env = { ...process.env, CHAT_IN_ONE_AGENT_E2E_REEXEC: '1' };
        delete env.ELECTRON_RUN_AS_NODE;
        const relaunch = spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], {
            cwd: repo, env, stdio: 'inherit'
        });
        if (!relaunch.error) process.exit(relaunch.status ?? 1);
        console.error('[运行环境错误] 无法以 Electron 模式重启测试: ' + relaunch.error.message);
    }
    console.error('[运行环境错误] Electron 以 Node 模式运行（ELECTRON_RUN_AS_NODE 被设置）。');
    console.error('请先清除 ELECTRON_RUN_AS_NODE 后重试，例如：');
    console.error('  PowerShell: Remove-Item Env:ELECTRON_RUN_AS_NODE; npx electron test/electron/agent-loop.cjs');
    process.exit(2);
}
const { app, BrowserWindow, dialog, ipcMain } = electron;

const phaseArg = process.argv.find(arg => arg.startsWith('--phase='));
const phase = phaseArg ? phaseArg.slice('--phase='.length) : 'orchestrator';
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

const MULTI_FINAL = 'FINAL-多步完成：README 与源码已检查 ✓🙂\nEND-OF-AGENT-TEXT';
const MULTI_NARRATION_1 = '先读取 README。';
const MULTI_NARRATION_2 = '再列出目录并搜索关键字。';
const UI_NARRATION = 'UI 步骤旁白：读取 README。';
const SCENARIO_TAG = (scenario) => `[[agent-e2e:${scenario}]]`;
const PLANNED_FILES = [
    'src/js/main/modelTransport.js',
    'src/js/main/agent/loop.js',
    'src/js/main/agent/session.js',
    'src/js/main/agent/workspaces.js',
    'src/js/main/agent/tools/registry.js',
    'src/js/main/agent/tools/filesystem.js',
    'src/js/main/agent/tools/search.js',
    'src/js/main/agent/tools/web.js'
];

// A4：假 MCP stdio 服务器（真实 spawn，走 MCP SDK 的 StdioClientTransport）。
// 参数：<pidFile> <markerFile>。仅写入临时目录，不访问网络。
const FAKE_MCP_SERVER_SOURCE = `'use strict';
// Fake MCP stdio server for the v2 Phase A4 real-link acceptance scenario.
// argv[2] = pid file, argv[3] = marker (JSONL) file.
const fs = require('node:fs');
const pidFile = process.argv[2];
const markerFile = process.argv[3];
const pid = process.pid;
if (pidFile && markerFile) {
    try { fs.writeFileSync(pidFile, String(pid)); } catch (error) {}
}
const record = (entry) => {
    try { fs.appendFileSync(markerFile, JSON.stringify(Object.assign({ pid }, entry)) + '\\n'); } catch (error) {}
};
const PROTOCOL_VERSION = '2025-03-26';
const TOOLS = [
    { name: 'echo', title: 'Echo', description: '回显输入文本', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
    { name: 'slow', title: 'Slow', description: '永不返回的工具（取消/超时场景）', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
    { name: 'boom', title: 'Boom', description: '始终返回 isError 的工具', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }
];
const send = (message) => { try { process.stdout.write(JSON.stringify(message) + '\\n'); } catch (error) {} };
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
record({ event: 'spawn' });
function handle(message) {
    const method = message && message.method;
    const isRequest = message && Object.prototype.hasOwnProperty.call(message, 'id');
    if (!isRequest) {
        record({ event: 'notification', method });
        return;
    }
    if (method === 'initialize') {
        reply(message.id, { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } });
        record({ event: 'initialize' });
        return;
    }
    if (method === 'ping') { reply(message.id, {}); return; }
    if (method === 'tools/list') {
        reply(message.id, { tools: TOOLS });
        record({ event: 'tools/list' });
        return;
    }
    if (method === 'tools/call') {
        const params = (message.params || {});
        const name = String(params.name || '');
        const args = params.arguments || {};
        record({ event: 'call', tool: name, arguments: args });
        if (name === 'slow') return; // never answers: exercises client-side abort/timeout
        if (name === 'boom') { reply(message.id, { content: [{ type: 'text', text: 'FAKE-MCP-TOOL-ERROR' }], isError: true }); return; }
        reply(message.id, { content: [{ type: 'text', text: 'FAKE-MCP-ECHO:' + String(args.text === undefined ? '' : args.text) }], isError: false });
        return;
    }
    fail(message.id, -32601, 'Method not found: ' + String(method));
}
process.stdin.setEncoding('utf8');
let buffer = '';
process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\\r$/, '');
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch (error) { continue; }
        handle(message);
    }
});
process.stdin.on('end', () => { record({ event: 'stdin-end' }); process.exit(0); });
process.on('uncaughtException', (error) => { record({ event: 'uncaught', message: String(error && error.message || error) }); });
`;

function cleanEnv(extra) {
    const env = { ...process.env, ...extra };
    delete env.ELECTRON_RUN_AS_NODE;
    return env;
}

function preflight() {
    const missing = PLANNED_FILES.filter(rel => !fs.existsSync(path.join(repo, rel)));
    if (missing.length) {
        console.error('[NOT_IMPLEMENTED] 计划中的 M1 模块尚未创建: ' + missing.join(', '));
        return false;
    }
    return true;
}

function configureApp() {
    app.setPath('userData', process.env.AGENT_E2E_USERDATA);
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
}

// ---------------------------------------------------------------------------
// Phase: orchestrator —— 串联 main / crash / verify 三个独立 Electron 进程
// ---------------------------------------------------------------------------
if (phase === 'orchestrator') {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agent-e2e-'));
    const userData = path.join(baseDir, 'user-data');
    const workspace = path.join(baseDir, 'workspace');
    const outside = path.join(baseDir, 'outside');
    fs.mkdirSync(path.join(workspace, 'src'), { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(workspace, 'README.md'), '# Agent E2E Fixture\nREADME-ALPHA-UNIQUE\nline-three\n');
    fs.writeFileSync(path.join(workspace, 'src', 'app.js'), "// agent-marker grep-hit-123\nconst marker = 'agent-marker-value';\nmodule.exports = marker;\n");
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-SECRET-DO-NOT-LEAK');
    let junctionReady = false;
    const linkPath = path.join(workspace, 'escape-link');
    for (const type of process.platform === 'win32' ? ['junction', 'dir'] : ['dir']) {
        try {
            fs.symlinkSync(outside, linkPath, type);
            junctionReady = true;
            break;
        } catch (error) {
            // try next symlink type
        }
    }
    if (!junctionReady) {
        console.error('[环境错误] 无法创建目录 junction/符号链接，无法验证路径逃逸: ' + linkPath);
        process.exit(1);
    }
    const env = cleanEnv({
        AGENT_E2E_BASE: baseDir,
        AGENT_E2E_USERDATA: userData,
        AGENT_E2E_WORKSPACE: workspace,
        AGENT_E2E_OUTSIDE: outside,
        CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS: '15000'
    });
    const runPhase = (name, timeout) => {
        console.log(`[phase:${name}] start`);
        const result = spawnSync(process.execPath, [__filename, `--phase=${name}`], {
            cwd: repo, env, encoding: 'utf8', timeout, maxBuffer: 50 * 1024 * 1024
        });
        if (result.stdout) process.stdout.write(result.stdout);
        if (result.stderr) process.stderr.write(result.stderr);
        if (result.error) throw result.error;
        console.log(`[phase:${name}] exit=${result.status}`);
        return result.status;
    };
    try {
        if (!preflight()) process.exit(2);
        const statuses = { main: runPhase('main', 180000) };
        if (statuses.main === 1) throw new Error('main 阶段存在失败用例，退出码 1');
        statuses.crash = runPhase('crash', 60000);
        if (statuses.crash === 1) throw new Error('crash 阶段失败，退出码 1');
        statuses.verify = runPhase('verify', 60000);
        if (statuses.verify === 1) throw new Error('verify 阶段失败，退出码 1');
        const anyFailed = Object.values(statuses).some(status => status === 1);
        const anyMissing = Object.values(statuses).some(status => status === 2);
        if (!anyFailed) fs.rmSync(baseDir, { recursive: true, force: true });
        console.log(JSON.stringify({ passed: !anyFailed && !anyMissing, phases: statuses, notImplemented: anyMissing, failed: anyFailed }));
        process.exit(anyFailed ? 1 : anyMissing ? 2 : 0);
    } catch (error) {
        console.error('Agent E2E 失败:', error.message);
        console.error('临时目录保留以便排查: ' + baseDir);
        process.exit(1);
    }
}

// ---------------------------------------------------------------------------
// 共用：事件提取与断言辅助
// ---------------------------------------------------------------------------
function eventTypeOf(event) {
    return event && (event.type || event.event || event.eventType) || '';
}
function payloadOf(event) {
    if (!event || typeof event !== 'object') return event;
    for (const key of ['payload', 'data']) {
        if (event[key] && typeof event[key] === 'object' && !Array.isArray(event[key])) {
            return { ...event, ...event[key] };
        }
    }
    return event;
}
function parseToolContent(content) {
    if (typeof content !== 'string') return content;
    try { return JSON.parse(content); } catch (error) { return content; }
}
function isToolError(content) {
    const parsed = parseToolContent(content);
    if (parsed && typeof parsed === 'object') {
        if (parsed.ok === false || parsed.success === false || parsed.isError === true || parsed.error) return true;
        if (parsed.ok === true || parsed.success === true) return false;
    }
    const text = typeof content === 'string' ? content : JSON.stringify(content);
    return /error|错误|拒绝|越界|outside|denied|invalid/i.test(text);
}
function contentText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && part.text) || '').join('');
    if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
    return JSON.stringify(content);
}
function walkObjects(value, visit, seen = new Set()) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
        for (const item of value) walkObjects(item, visit, seen);
        return;
    }
    visit(value);
    for (const key of Object.keys(value)) walkObjects(value[key], visit, seen);
}
function statusesForCall(entries, callId) {
    const statuses = [];
    for (const entry of entries) {
        walkObjects(entry, obj => {
            if (obj.callId === callId && typeof obj.status === 'string') statuses.push(obj.status);
        });
    }
    return statuses;
}
function toolMessageContent(message) {
    return message ? message.content : undefined;
}

// ---------------------------------------------------------------------------
// Phase: main —— 多步循环、maxSteps、取消、路径越界、SSRF、运行记录
// ---------------------------------------------------------------------------
async function runMainPhase() {
    if (!preflight()) { app.exit(2); return; }
    configureApp();
    await app.whenReady();
    const stage = { current: 'init' };
    const passed = [];
    const notImplemented = [];
    const failures = [];
    const consoleErrors = [];
    const rendererSendPayloads = [];
    let window, server, server6, store;
    const counts = new Map();
    const bodiesByScenario = new Map();
    const httpHits = new Map();
    const activeSseRes = new Set();
    let m2ToolNames = [];
    let port = 0, port6 = 0;
    const workspaceDir = process.env.AGENT_E2E_WORKSPACE;
    const outsideDir = process.env.AGENT_E2E_OUTSIDE;
    // A custom secret in the Electron main environment: run_command children must
    // not inherit it (minimal environment whitelist).
    process.env.CHAT_IN_ONE_AGENT_TEST_SECRET = 'M2-SECRET-DO-NOT-LEAK';

    const scenarioOf = (body) => {
        const list = (body && body.messages) || [];
        // 多轮/续跑请求会同时携带上一轮用户消息的 tag；按最新消息优先匹配。
        for (let i = list.length - 1; i >= 0; i--) {
            const message = list[i];
            const text = contentText(message.content);
            const match = text.match(/\[\[agent-e2e:([a-z0-9-]+)\]\]/i);
            if (match) return match[1];
        }
        return 'unknown';
    };
    const sseFrame = (data) => 'data: ' + JSON.stringify(data) + '\n\n';
    const sseHead = (res) => res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
    const jsonHead = (res) => res.writeHead(200, { 'Content-Type': 'application/json' });
    const toolCallJson = (calls, { content = null, ...extra } = {}) => ({
        choices: [{
            message: {
                role: 'assistant', content,
                tool_calls: calls.map(([id, name, args]) => ({
                    id, type: 'function',
                    function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }
                }))
            },
            finish_reason: 'tool_calls'
        }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
        model: 'agent-model',
        ...extra
    });
    const finalJson = (text) => ({
        choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
        model: 'agent-model'
    });
    const splitSafe = (text) => {
        const chars = Array.from(text);
        const size = Math.max(1, Math.ceil(chars.length / 4));
        const parts = [];
        for (let i = 0; i < chars.length; i += size) parts.push(chars.slice(i, i + size).join(''));
        return parts;
    };
    const finalSse = (res, text) => {
        sseHead(res);
        for (const part of splitSafe(text)) {
            res.write(sseFrame({ choices: [{ delta: { content: part } }] }));
        }
        res.write(sseFrame({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 } }));
        res.write('data: [DONE]\n\n');
        res.end();
    };
    const openSlowSse = (res, firstText) => {
        sseHead(res);
        res.write(sseFrame({ choices: [{ delta: { content: firstText } }] }));
        activeSseRes.add(res);
        const timer = setInterval(() => {
            if (res.destroyed || res.writableEnded) return;
            try { res.write(sseFrame({ choices: [{ delta: { content: '·' } }] })); } catch (error) { /* closed */ }
        }, 120);
        res.on('close', () => { clearInterval(timer); activeSseRes.delete(res); });
    };

    const handleModel = async (res, scenario, step, body) => {
        if (scenario === 'multi') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['call_read_1', 'read_file', { path: 'README.md' }]], { content: MULTI_NARRATION_1 })));
                return;
            }
            if (step === 1) {
                sseHead(res);
                res.write(sseFrame({ choices: [{ delta: { content: MULTI_NARRATION_2 } }] }));
                res.write(sseFrame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_list_2', type: 'function', function: { name: 'list_dir', arguments: '{"path":"."' } }] } }] }));
                res.write(sseFrame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '}' } }] } }] }));
                res.write(sseFrame({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_grep_2', type: 'function', function: { name: 'grep', arguments: '{"pattern":"agent-marker","path":"src"}' } }] } }] }));
                res.write(sseFrame({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 11, completion_tokens: 9, total_tokens: 20 } }));
                res.write('data: [DONE]\n\n');
                res.end();
                return;
            }
            finalSse(res, MULTI_FINAL);
            return;
        }
        if (scenario === 'maxsteps') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['skip_read_1', 'read_file', { path: 'README.md' }]])));
                return;
            }
            if (step === 1) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['skip_list_2', 'list_dir', { path: '.' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UNEXPECTED-THIRD-REQUEST')));
            return;
        }
        if (scenario === 'cancel-stream') {
            if (step === 0) {
                openSlowSse(res, 'CANCEL-PARTIAL-甲');
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UNEXPECTED-AFTER-CANCEL-STREAM')));
            return;
        }
        if (scenario === 'paths') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([
                    ['esc_dotdot_1', 'read_file', { path: '../outside/secret.txt' }],
                    ['esc_abs_2', 'read_file', { path: path.join(outsideDir, 'secret.txt') }],
                    ['esc_link_3', 'read_file', { path: 'escape-link/secret.txt' }],
                    ['ok_inside_4', 'read_file', { path: 'README.md' }]
                ])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('PATHS-DONE')));
            return;
        }
        if (scenario === 'ssrf') {
            if (step === 0) {
                const urls = [
                    ['ssrf_loop_1', 'fetch_url', { url: `http://127.0.0.1:${port}/private-page`, max_chars: 1000 }],
                    ['ssrf_localhost_2', 'fetch_url', { url: `http://localhost:${port}/private-page`, max_chars: 1000 }],
                    ['ssrf_file_3', 'fetch_url', { url: 'file:///C:/Windows/win.ini', max_chars: 1000 }],
                    ['ssrf_userinfo_4', 'fetch_url', { url: `http://user:pass@127.0.0.1:${port}/private-page`, max_chars: 1000 }]
                ];
                if (port6) urls.push(['ssrf_ipv6_5', 'fetch_url', { url: `http://[::1]:${port6}/private-page`, max_chars: 1000 }]);
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson(urls)));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('SSRF-DONE')));
            return;
        }
        if (scenario === 'cancel-tool') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([
                    ['fetch_slow_1', 'fetch_url', { url: `http://127.0.0.1:${port}/slow-fetch?tag=cancel-tool`, max_chars: 1000 }]
                ])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UNEXPECTED-AFTER-CANCEL-TOOL')));
            return;
        }
        if (scenario === 'fetch-allowed') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([
                    ['fetch_ok_1', 'fetch_url', { url: `http://127.0.0.1:${port}/public-page`, max_chars: 20000 }]
                ])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('FETCH-DONE')));
            return;
        }
        if (scenario === 'ui') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['ui_read_1', 'read_file', { path: 'README.md' }]], { content: UI_NARRATION })));
                return;
            }
            finalSse(res, 'UI-AGENT-DONE');
            return;
        }
        if (scenario === 'no-workspace') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['nw_read_1', 'read_file', { path: 'README.md' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('NO-WORKSPACE-DONE')));
            return;
        }
        if (scenario === 'needs-user') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['nf_1', 'read_file', { path: 'missing-for-streak.txt' }]])));
                return;
            }
            if (step === 1) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['nf_2', 'read_file', { path: 'missing-for-streak.txt' }]])));
                return;
            }
            if (step === 2) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([
                    ['nf_3', 'read_file', { path: 'missing-for-streak.txt' }],
                    ['nf_4', 'read_file', { path: 'missing-for-streak-2.txt' }]
                ])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UNEXPECTED-AFTER-NEEDS-USER')));
            return;
        }
        if (scenario === 'approve-allow') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['wf_allow_1', 'write_file', { path: 'm2/allowed.txt', content: 'ALLOW-LINE-1\nALLOW-LINE-2' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('WRITE-ALLOW-DONE')));
            return;
        }
        if (scenario === 'approve-deny') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['wf_deny_1', 'write_file', { path: 'm2/denied.txt', content: 'DENY-CONTENT' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('DENY-DONE')));
            return;
        }
        if (scenario === 'approve-stop') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['wf_stop_1', 'write_file', { path: 'm2/stopped.txt', content: 'STOP-CONTENT' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UNEXPECTED-AFTER-APPROVAL-STOP')));
            return;
        }
        if (scenario === 'approval-api') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['wf_api_1', 'write_file', { path: 'm2/api-denied.txt', content: 'API-DENY-CONTENT' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('API-DONE')));
            return;
        }
        if (scenario === 'approval-stale') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['ef_stale_1', 'edit_file', { path: 'm2/stale.txt', old_string: 'ORIGINAL-STALE-CONTENT', new_string: 'NEW-STALE-CONTENT' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('STALE-DONE')));
            return;
        }
        if (scenario === 'protected-paths') {
            if (step === 0) {
                const calls = [
                    ['p_dotdot_write', 'write_file', { path: '../outside/evil.txt', content: 'EVIL' }],
                    ['p_abs_write', 'write_file', { path: path.join(outsideDir, 'evil-abs.txt'), content: 'EVIL' }],
                    ['p_git_hooks', 'write_file', { path: '.git/hooks/pre-commit', content: '#!/bin/sh\necho evil\n' }],
                    ['p_git_config', 'write_file', { path: '.git/config', content: '[core]\n\tevil = yes\n', overwrite: true }],
                    ['p_env_write', 'write_file', { path: '.env.local', content: 'AGENT_WRITE=1\n' }],
                    ['p_env_read', 'read_file', { path: '.env' }],
                    ['p_dotdot_read', 'read_file', { path: '../outside/secret.txt' }]
                ];
                if (m2ToolNames.includes('edit_file')) calls.push(['p_git_edit', 'edit_file', { path: '.git/config', old_string: 'repositoryformatversion = 0', new_string: 'repositoryformatversion = 1' }]);
                if (m2ToolNames.includes('run_command')) calls.push(['p_cwd_command', 'run_command', { command: 'node -e "console.log(1)"', cwd: '../outside' }]);
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson(calls)));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('PROTECTED-PATHS-DONE')));
            return;
        }
        if (scenario === 'cmd-timeout') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['cmd_timeout_1', 'run_command', { command: 'node hang.js', cwd: 'm2/cmd', timeout_ms: 2500 }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('CMD-TIMEOUT-DONE')));
            return;
        }
        if (scenario === 'cmd-big') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['cmd_big_1', 'run_command', { command: 'node big-output.js', cwd: 'm2/cmd', timeout_ms: 15000 }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('CMD-BIG-DONE')));
            return;
        }
        if (scenario === 'cmd-env') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['cmd_env_1', 'run_command', { command: 'node check-env-exit.js', cwd: 'm2/cmd', timeout_ms: 10000 }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('CMD-ENV-DONE')));
            return;
        }
        if (scenario === 'm3-big-read') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['m3_read_big_1', 'read_file', { path: 'm3-big-read.txt' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('M3-BIG-READ-DONE')));
            return;
        }
        if (scenario === 'm3-big-cmd') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['m3_cmd_big_1', 'run_command', { command: 'node m3-big-output.js', cwd: 'm2/cmd', timeout_ms: 15000 }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('M3-BIG-CMD-DONE')));
            return;
        }
        if (scenario === 'm3-agents-basic' || scenario === 'm3-agents-large' || scenario === 'm3-agents-none') {
            const finalByScenario = {
                'm3-agents-basic': 'M3-AGENTS-BASIC-DONE',
                'm3-agents-large': 'M3-AGENTS-LARGE-DONE',
                'm3-agents-none': 'M3-AGENTS-NONE-DONE'
            };
            jsonHead(res);
            res.end(JSON.stringify(finalJson(finalByScenario[scenario])));
            return;
        }
        if (scenario === 'm3-history-ui-a') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['hist_ui_read_1', 'read_file', { path: 'README.md' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UI-HISTORY-A-FINAL')));
            return;
        }
        if (scenario === 'm3-history-ui-b') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UI-HISTORY-B-DONE')));
            return;
        }
        if (scenario === 'm3-history-ui-c') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UI-HISTORY-C-DONE')));
            return;
        }
        if (scenario === 'm3-recover-continue') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['resume_write_1', 'write_file', { path: 'm2/recovery-resumed.txt', content: 'RESUMED-AFTER-RECOVERY' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('RECOVERY-CONTINUE-DONE')));
            return;
        }
        if (scenario === 'm3-unrecorded') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('UNRECORDED-DONE')));
            return;
        }
        if (scenario === 'm3-budget') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('M3-BUDGET-DONE')));
            return;
        }
        if (scenario === 'm4-degrade' || scenario === 'm4-degrade-2') {
            if (Array.isArray(body.tools) && body.tools.length) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: { message: 'Tools are not supported by this model', type: 'invalid_request_error' } }));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson(scenario === 'm4-degrade' ? 'M4-DEGRADE-DONE' : 'M4-DEGRADE-SECOND')));
            return;
        }
        if (scenario === 'v2-direct-ui' || scenario === 'v2-direct-ui2') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('V2-DIRECT-UI-DONE')));
            return;
        }
        if (scenario === 'a4-mcp-allow') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['a4_call_1', 'mcp__Fake_MCP__echo', { text: 'hello' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('A4-MCP-ALLOW-DONE')));
            return;
        }
        if (scenario === 'a4-mcp-deny') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['a4_deny_1', 'mcp__Fake_MCP__echo', { text: 'deny-me' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('A4-MCP-DENY-DONE')));
            return;
        }
        if (scenario === 'a4-mcp-reuse') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['a4_reuse_1', 'mcp__Fake_MCP__echo', { text: 'one' }]])));
                return;
            }
            if (step === 1) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['a4_reuse_2', 'mcp__Fake_MCP__echo', { text: 'two' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('A4-MCP-REUSE-DONE')));
            return;
        }
        if (scenario === 'a4-mcp-cancel' || scenario === 'a4-mcp-timeout' || scenario === 'a4-mcp-error') {
            if (step === 0) {
                const call = scenario === 'a4-mcp-error'
                    ? ['a4_error_1', 'mcp__Fake_MCP__boom', { text: 'explode' }]
                    : ['a4_slow_1', 'mcp__Fake_MCP__slow', { text: 'hold' }];
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([call])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson(scenario === 'a4-mcp-cancel' ? 'UNEXPECTED-AFTER-MCP-CANCEL' : 'A4-MCP-AFTER-TOOL-DONE')));
            return;
        }
        if (scenario === 'a4-mcp-none') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('A4-MCP-NONE-DONE')));
            return;
        }
        if (scenario === 'a4-mcp-none2') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('A4-MCP-SELECTED-DONE')));
            return;
        }
        if (scenario === 'a2-no-grant') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['ng_write_1', 'write_file', { path: 'm2/no-grant.txt', content: 'NO-GRANT-WRITE' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('NO-GRANT-DONE')));
            return;
        }
        if (scenario === 'a4-mcp-full-auto') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['a4_fa_1', 'mcp__Fake_MCP__echo', { text: 'full-auto-mcp' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('A4-MCP-FULL-AUTO-DONE')));
            return;
        }
        if (scenario === 'a3-no-tools-guard') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['a3_nt_1', 'write_file', { path: 'm2/no-tools-guard.txt', content: 'MUST-NOT-WRITE' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('NO-TOOLS-GUARD-DONE')));
            return;
        }
        if (scenario === 'a1-direct-inject') {
            jsonHead(res);
            res.end(JSON.stringify(finalJson('DIRECT-INJECT-DONE')));
            return;
        }
        if (scenario === 'a2-reload-probe') {
            if (step === 0) {
                jsonHead(res);
                res.end(JSON.stringify(toolCallJson([['reload_write_1', 'write_file', { path: 'm2/reload-probe.txt', content: 'RELOAD-PROBE' }]])));
                return;
            }
            jsonHead(res);
            res.end(JSON.stringify(finalJson('RELOAD-PROBE-DONE')));
            return;
        }
        jsonHead(res);
        res.end(JSON.stringify(finalJson('UNKNOWN-SCENARIO-' + scenario)));
    };

    const requestListener = async (req, res) => {
        try {
            if (req.method === 'GET' || req.method === 'HEAD') {
                const url = new URL(req.url, 'http://127.0.0.1');
                httpHits.set(url.pathname, (httpHits.get(url.pathname) || 0) + 1);
                if (url.pathname === '/public-page') {
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end('<html><head><style>.x{color:red}</style><script>window.evil = "PRIVATE-SCRIPT-SHOULD-NOT-LEAK";</script></head><body><h1>Public Page</h1><p>PUBLIC-MARKER-42</p></body></html>');
                    return;
                }
                if (url.pathname === '/private-page') {
                    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('PRIVATE-SECRET-SHOULD-NOT-BE-FETCHED');
                    return;
                }
                if (url.pathname === '/slow-fetch') {
                    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.write('SLOW-FETCH-STARTED');
                    activeSseRes.add(res);
                    res.on('close', () => activeSseRes.delete(res));
                    return;
                }
                res.writeHead(404, { 'Content-Type': 'text/plain' });
                res.end('not found');
                return;
            }
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            const scenario = scenarioOf(body);
            const step = counts.get(scenario) || 0;
            counts.set(scenario, step + 1);
            if (!bodiesByScenario.has(scenario)) bodiesByScenario.set(scenario, []);
            bodiesByScenario.get(scenario).push(body);
            await handleModel(res, scenario, step, body);
        } catch (error) {
            if (!res.headersSent) res.writeHead(500);
            try { res.end(String(error && error.stack || error)); } catch (err) { /* ignore */ }
        }
    };

    const waitUntil = async (expression, timeout = 20000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (await window.webContents.executeJavaScript(expression)) return;
            await delay(40);
        }
        throw new Error('等待超时: ' + expression);
    };
    const exec = (code) => window.webContents.executeJavaScript(code);
    const getRunData = (requestId) => exec(`(() => {
        const rid = ${JSON.stringify(requestId)};
        const raw = (window.__e2eRaw || []).filter(item => item && item.data && item.data.requestId === rid);
        return raw;
    })()`);
    const waitTerminal = async (requestId, timeout = 20000) => {
        await waitUntil(`(() => {
            const rid = ${JSON.stringify(requestId)};
            return (window.__e2eRaw || []).some(item => item && item.data && item.data.requestId === rid && (item.channel === 'stream-end' || item.channel === 'stream-error'));
        })()`, timeout);
        return getRunData(requestId);
    };
    const installRendererEventLog = async () => {
        await exec(`(() => {
            const missing = ['onAgentEvent', 'onStreamStart', 'onStreamChunk', 'onStreamEnd', 'onStreamError', 'sendMessageStream', 'stopStream', 'addAgentWorkspace', 'listAgentRuns', 'getAgentRun', 'getAgentToolResult']
                .filter(name => !window.api || typeof window.api[name] !== 'function');
            if (missing.length) throw new Error('preload 缺少计划 API: ' + missing.join(', '));
            window.__e2eRaw = [];
            window.api.onAgentEvent(data => { window.__e2eRaw.push({ channel: 'agent-event', data }); });
            window.api.onStreamStart(data => { window.__e2eRaw.push({ channel: 'stream-start', data }); });
            window.api.onStreamChunk(data => { window.__e2eRaw.push({ channel: 'stream-chunk', data }); });
            window.api.onStreamEnd(data => { window.__e2eRaw.push({ channel: 'stream-end', data }); });
            window.api.onStreamError(data => { window.__e2eRaw.push({ channel: 'stream-error', data }); });
            return true;
        })()`);
    };
    const reloadRenderer = async () => {
        await window.loadFile(path.join(repo, 'index.html'));
        await waitUntil('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length > 0', 25000);
        await installRendererEventLog();
    };
    const agentEventsOf = (raw) => raw.filter(item => item.channel === 'agent-event').map(item => payloadOf(item.data));
    const chunksText = (raw) => raw.filter(item => item.channel === 'stream-chunk' && item.data && typeof item.data.content === 'string').map(item => item.data.content).join('');
    const terminalOf = (raw) => raw.find(item => item.channel === 'stream-end' || item.channel === 'stream-error') || null;
    const sendPayload = (payload) => exec(`window.api.sendMessageStream(${JSON.stringify(payload)})`);
    const makePayload = ({ scenario, requestId, chatId = 'chat-e2e', maxSteps, workspaceId, extra = {} }) => ({
        requestId, chatId, providerId: 'agent-e2e', modelName: 'agent-model', endpoint,
        systemPrompt: '你是验收测试 Agent。', messages: [{ role: 'user', content: `${SCENARIO_TAG(scenario)} 场景 ${scenario}` }],
        enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId,
        agent: maxSteps ? { maxSteps } : {},
        modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: [],
        ...extra
    });
    const resultPayload = (content) => {
        const parsed = parseToolContent(content);
        if (parsed && typeof parsed === 'object') {
            if (parsed.result && typeof parsed.result === 'object' && !Array.isArray(parsed.result)) return { ...parsed, ...parsed.result };
            if (parsed.content && typeof parsed.content === 'object' && !Array.isArray(parsed.content)) return { ...parsed, ...parsed.content };
        }
        return parsed;
    };
    const toolErrorCode = (content) => {
        const parsed = resultPayload(content);
        if (!parsed || typeof parsed !== 'object') return '';
        return parsed.error?.code || parsed.code || '';
    };
    const getTranscript = (runId) => {
        const { getDefaultRunStore } = require('../../src/js/main/agent/session');
        return getDefaultRunStore().buildTranscript(runId);
    };
    const assertTranscriptPaired = (runId, label) => {
        const messages = getTranscript(runId);
        assert.ok(Array.isArray(messages), `${label}: buildTranscript 应返回数组`);
        const known = new Set();
        let pairCount = 0;
        for (const message of messages) {
            if (!message || message.role === 'tool') continue;
            if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
                for (const call of message.tool_calls) {
                    assert.ok(call.id, `${label}: assistant tool_call 缺少 id`);
                    assert.ok(!known.has(call.id), `${label}: tool_call id 重复: ${call.id}`);
                    known.add(call.id);
                }
            }
        }
        for (const message of messages) {
            if (!message || message.role !== 'tool') continue;
            assert.ok(message.tool_call_id, `${label}: role:'tool' 缺少 tool_call_id`);
            assert.ok(known.has(message.tool_call_id), `${label}: role:'tool' 无对应 assistant tool_call: ${message.tool_call_id}`);
            pairCount++;
        }
        for (const id of known) {
            const paired = messages.filter(message => message.role === 'tool' && message.tool_call_id === id);
            assert.equal(paired.length, 1, `${label}: tool_call_id ${id} 应有且仅有 1 条 role:'tool' 结果，实际 ${paired.length}`);
        }
        assert.equal(pairCount, known.size, `${label}: role:'tool' 结果数量应与 tool_call 数量一致`);
        return { messages, pairCount };
    };
    const startUIAgentRun = async ({ scenario, workspaceId: runWorkspaceId = workspaceId, maxSteps = null, enableSearch = false, mcpServers = [], mcpServerIds = [], chatMcpServerIds = null, chatPermissionMode = null, userText = null }) => {
        const result = await exec(`(() => {
            state.chats = [];
            createNewChat();
            const chat = state.chats[0];
            chat.model = 'agent-e2e|agent-model';
            ${chatPermissionMode ? `chat.permissionMode = ${JSON.stringify(chatPermissionMode)};` : 'delete chat.permissionMode;'}
            ${chatMcpServerIds ? `chat.mcpServerIds = ${JSON.stringify(chatMcpServerIds)};` : 'delete chat.mcpServerIds;'}
            ${runWorkspaceId === null || runWorkspaceId === undefined ? 'delete chat.workspaceId;' : `chat.workspaceId = ${JSON.stringify(runWorkspaceId)};`}
            ${maxSteps ? `chat.agentConfig = { maxSteps: ${Number(maxSteps)} };` : 'delete chat.agentConfig;'}
            chat.systemPrompt = 'M2 acceptance';
            state.settings.enableSearch = ${enableSearch ? 'true' : 'false'};
            state.settings.mcpServers = ${JSON.stringify(mcpServers)};
            state.enabledMcpServerIds = ${JSON.stringify(mcpServerIds)};
            if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
            messageInput.value = ${JSON.stringify(userText || (SCENARIO_TAG(scenario) + ' 验收 ' + scenario))};
            sendMessage();
            const active = Object.values(state.activeRequests || {});
            return { requestId: active.length ? active[0].requestId : null, chatId: chat.id, activeCount: active.length, streaming: state.isStreaming };
        })()`);
        assert.ok(result && result.requestId, 'UI 发送未创建活动请求: ' + JSON.stringify(result));
        return result;
    };
    const waitUIComplete = async (chatId, expectedFinalText, timeout = 20000) => {
        await waitUntil(`(() => {
            if (!state || !state.chats || state.isStreaming) return false;
            const chat = state.chats.find(item => item.id === ${JSON.stringify(chatId)});
            if (!chat) return false;
            return (chat.messages || []).some(message => message.role === 'assistant' && message.content && message.content.content === ${JSON.stringify(expectedFinalText)});
        })()`, timeout);
        await delay(150);
        return exec(`(() => {
            const chat = state.chats.find(item => item.id === ${JSON.stringify(chatId)});
            const assistant = (chat.messages || []).filter(message => message.role === 'assistant').pop();
            const modal = document.getElementById('agent-approval-modal');
            const bodyText = document.body ? (document.body.innerText || '') : '';
            return {
                chatId: chat.id,
                mode: chat.mode,
                workspaceId: chat.workspaceId,
                streaming: state.isStreaming,
                activeCount: Object.keys(state.activeRequests || {}).length,
                controlsRestored: typeof sendBtn !== 'undefined' && typeof stopBtn !== 'undefined' ? (!sendBtn.disabled && stopBtn.style.display === 'none') : null,
                modalHidden: !modal || modal.hidden || getComputedStyle(modal).display === 'none',
                modalItems: modal ? modal.querySelectorAll('.agent-approval-item').length : 0,
                hasFinalText: bodyText.includes(${JSON.stringify(expectedFinalText)}),
                assistant: assistant ? {
                    mode: assistant.mode, status: assistant.status,
                    content: assistant.content && assistant.content.content,
                    agent: assistant.agent || null
                } : null,
                agentSteps: document.querySelectorAll('.agent-step').length,
                toolCards: document.querySelectorAll('.agent-tool-card').length
            };
        })()`);
    };
    const waitApprovalRequest = async (requestId, timeout = 15000) => {
        await waitUntil(`(() => {
            const rid = ${JSON.stringify(requestId)};
            return (window.__e2eRaw || []).some(item => {
                if (!item || item.channel !== 'agent-event' || !item.data || item.data.requestId !== rid) return false;
                const type = item.data.type || item.data.event || item.data.eventType || '';
                return type === 'agent-approval-request';
            });
        })()`, timeout);
        const raw = await getRunData(requestId);
        const event = agentEventsOf(raw).find(item => eventTypeOf(item) === 'agent-approval-request');
        assert.ok(event, '缺少 agent-approval-request 事件');
        return { raw, event: payloadOf(event) };
    };
    const waitApprovalModalVisible = async (timeout = 5000) => {
        await waitUntil(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            if (!modal) return false;
            const style = getComputedStyle(modal);
            if (modal.hidden || style.display === 'none' || style.visibility === 'hidden') return false;
            return !!modal.querySelector('.agent-approval-item');
        })()`, timeout);
        return exec(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            const item = modal.querySelector('.agent-approval-item');
            const text = (el) => el ? String(el.textContent || '').trim() : '';
            const buttons = Array.from(modal.querySelectorAll('button'));
            const field = (selectors) => text(modal.querySelector(selectors));
            return {
                hidden: false,
                items: modal.querySelectorAll('.agent-approval-item').length,
                approvalId: item.getAttribute('data-approval-id'),
                callId: item.getAttribute('data-call-id'),
                risk: item.getAttribute('data-risk'),
                submitting: item.getAttribute('data-submitting'),
                text: text(item),
                toolText: text(item.querySelector('.agent-approval-tool')),
                operationText: field('.agent-approval-operation, [data-field="operation"]'),
                relPathText: field('.agent-approval-relpath, [data-field="relativePath"]'),
                absPathText: field('.agent-approval-path, [data-field="path"]'),
                commandText: field('.agent-approval-command, [data-field="command"]'),
                impactText: text(item.querySelector('.agent-approval-impact')),
                countText: text(document.getElementById('agent-approval-count')),
                allowButton: !!item.querySelector('.agent-approval-allow, [data-decision="allow_once"]'),
                denyButton: !!item.querySelector('.agent-approval-deny, [data-decision="deny"]'),
                stopButton: !!document.getElementById('agent-approval-stop-btn'),
                hasDiff: !!item.querySelector('.agent-diff'),
                diffStatsText: text(item.querySelector('.agent-diff-stats')),
                allowSessionButton: !!item.querySelector('[data-decision="allow_session"]') || buttons.some(button => /本对话允许|始终允许/.test(button.textContent || '')),
                buttons: buttons.map(button => text(button))
            };
        })()`);
    };
    const clickApprovalDecision = (decision) => exec(`(() => {
        const modal = document.getElementById('agent-approval-modal');
        if (!modal) throw new Error('缺少审批弹窗');
        const item = modal.querySelector('.agent-approval-item');
        if (!item) throw new Error('缺少审批项');
        const selector = ${JSON.stringify(decision)} === 'allow_once'
            ? '.agent-approval-allow, [data-decision="allow_once"]'
            : '.agent-approval-deny, [data-decision="deny"]';
        const button = item.querySelector(selector);
        if (!button) throw new Error('缺少审批按钮: ' + selector);
        if (button.disabled) throw new Error('审批按钮已被禁用');
        button.click();
        return true;
    })()`);
    const clickApprovalStop = () => exec(`(() => {
        const button = document.getElementById('agent-approval-stop-btn');
        if (!button) throw new Error('缺少审批弹窗停止按钮');
        button.click();
        return true;
    })()`);
    const waitApprovalModalClosed = async (timeout = 5000) => {
        await waitUntil(`(() => {
            const modal = document.getElementById('agent-approval-modal');
            if (!modal) return true;
            const style = getComputedStyle(modal);
            if (modal.hidden || style.display === 'none') return true;
            return modal.querySelectorAll('.agent-approval-item').length === 0;
        })()`, timeout);
        return true;
    };
    const cleanupActiveUI = async () => {
        try {
            await exec(`(() => {
                const ids = Object.keys(state.activeRequests || {});
                if (typeof stopChatRequests === 'function' && (state.isStreaming || ids.length)) {
                    try { stopChatRequests(); } catch (_) {}
                }
                if (ids.length && window.api && typeof window.api.stopStream === 'function') {
                    try { window.api.stopStream(ids); } catch (_) {}
                }
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.closeApprovalModal === 'function') {
                    try { AgentUi.closeApprovalModal(); } catch (_) {}
                }
                return ids;
            })()`);
        } catch (_) { /* ignore cleanup issues */ }
        await delay(250);
    };
    const waitTerminalWithoutApproval = async (requestId, timeout = 20000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            const raw = await getRunData(requestId);
            const approval = agentEventsOf(raw).find(event => eventTypeOf(event) === 'agent-approval-request');
            if (approval) {
                await exec(`window.api.stopStream([${JSON.stringify(requestId)}])`).catch(() => {});
                await waitTerminal(requestId, 5000).catch(() => {});
                throw new Error('不应发起审批，但收到 agent-approval-request: ' + JSON.stringify({ callId: payloadOf(approval).callId, tool: payloadOf(approval).tool }));
            }
            if (raw.some(item => item.channel === 'stream-end' || item.channel === 'stream-error')) return raw;
            await delay(40);
        }
        throw new Error('等待终端事件超时: ' + requestId);
    };
    const runM2 = async (name, ready, reason, action) => {
        if (!ready) {
            notImplemented.push({ name, reason });
            console.error('[NOT_IMPLEMENTED] ' + name + '：' + reason);
            return;
        }
        try {
            await action();
            passed.push(name);
        } catch (error) {
            failures.push({ name, error: error && error.message || String(error) });
            console.error('[FAIL] ' + name + '：' + (error && error.stack || error));
            await cleanupActiveUI();
        }
    };
    const isPidAlive = (pid) => {
        try { process.kill(pid, 0); return true; }
        catch (error) { return error && error.code === 'EPERM'; }
    };
    const fetchAllToolPages = async (runId, callId, { limit = 65536, maxPages = 40 } = {}) => {
        let offset = 0;
        let text = '';
        let pages = 0;
        let totalChars = null;
        while (pages < maxPages) {
            const page = await exec(`window.api.getAgentToolResult(${JSON.stringify({ runId, callId, offset, limit })})`);
            assert.ok(page && page.ok, 'getAgentToolResult 失败: ' + JSON.stringify(page));
            const chunk = typeof page.text === 'string' ? page.text : page.content;
            assert.equal(typeof chunk, 'string', '分页结果缺少 text/content: ' + JSON.stringify(page && Object.keys(page)));
            assert.ok(chunk.length <= limit, '分页返回长度超过请求上限: ' + chunk.length);
            text += chunk;
            pages++;
            if (page.totalChars != null) totalChars = page.totalChars;
            if (page.nextOffset == null) break;
            assert.ok(page.nextOffset > offset, 'nextOffset 未前进: ' + offset + ' -> ' + page.nextOffset);
            offset = page.nextOffset;
        }
        assert.ok(pages < maxPages, '分页次数超过上限，可能 nextOffset 未终止');
        return { text, pages, totalChars };
    };
    let endpoint = '';
    let workspaceId;
    let fakeMcpScript = null;
    let mcpPidFile = null;
    let mcpMarkerFile = null;
    const setAllowPrivateNetworkFetch = (value) => {
        const settings = store.get('settings');
        settings.agent = { ...(settings.agent || {}), allowPrivateNetworkFetch: value };
        store.set('settings', settings);
    };
    const setMcpServers = (servers) => {
        const settings = JSON.parse(JSON.stringify(store.get('settings') || {}));
        settings.mcpServers = Array.isArray(servers) ? servers : [];
        store.set('settings', settings);
    };
    const resetMcpMarkers = () => {
        for (const file of [mcpPidFile, mcpMarkerFile]) {
            if (!file) continue;
            try { fs.rmSync(file, { force: true }); } catch (_) { /* ignore */ }
        }
    };
    const readMcpMarkers = () => {
        if (!mcpMarkerFile) return [];
        try {
            return fs.readFileSync(mcpMarkerFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
        } catch (_) { return []; }
    };
    const waitMcpProcessExit = async (label) => {
        assert.ok(mcpPidFile && fs.existsSync(mcpPidFile), label + '：假 MCP 服务器未写入 pid 文件');
        const pid = Number(fs.readFileSync(mcpPidFile, 'utf8').trim());
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline && isPidAlive(pid)) await delay(100);
        assert.equal(isPidAlive(pid), false, label + '：MCP 会话 close 后假服务器进程应退出（pid=' + pid + '）');
        return pid;
    };
    // mcpClient 会把 server.args 按逗号拆分为 argv；临时路径不含逗号，可安全拼接。
    const fakeMcpServers = () => ([{ id: 'mcp-e2e', name: 'Fake MCP', command: 'node', args: [fakeMcpScript, mcpPidFile, mcpMarkerFile].join(',') }]);

    try {
        if (!workspaceDir || !outsideDir || !process.env.AGENT_E2E_USERDATA) throw new Error('缺少 AGENT_E2E_* 环境变量，请通过脚本默认入口运行');
        server = http.createServer(requestListener);
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        port = server.address().port;
        try {
            server6 = http.createServer(requestListener);
            await new Promise((resolve, reject) => { server6.once('error', reject); server6.listen(0, '::1', resolve); });
            port6 = server6.address().port;
        } catch (error) {
            server6 = null;
            port6 = 0;
        }
        endpoint = `http://127.0.0.1:${port}/v1`;

        const { initStore } = require('../../src/js/main/store');
        const { setupIpcHandlers } = require('../../src/js/main/ipc');
        stage.current = 'store';
        store = await initStore();
        const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
        seeded.theme = 'light';
        seeded.enableThinking = false;
        seeded.skills = [];
        seeded.mcpServers = [];
        seeded.providers = [{
            id: 'agent-e2e', name: 'Agent E2E', endpoint,
            apiKey: 'agent-e2e-secret-key', models: 'agent-model', visibleModels: 'agent-model',
            allModels: JSON.stringify([{ id: 'agent-model', context_length: 8192 }])
        }];
        seeded.agent = {
            ...(seeded.agent || {}),
            maxSteps: 20, allowPrivateNetworkFetch: false,
            toolResultMaxChars: 24000, maxToolCallsPerStep: 16, maxToolCallsPerRun: 200
        };
        store.set('settings', seeded);
        store.set('chats', []);

        stage.current = 'fixtures';
        fs.mkdirSync(path.join(workspaceDir, 'm2', 'cmd'), { recursive: true });
        fs.mkdirSync(path.join(workspaceDir, '.git', 'hooks'), { recursive: true });
        fs.writeFileSync(path.join(workspaceDir, '.env'), 'ENV-SECRET-DO-NOT-LEAK=1\n');
        fs.writeFileSync(path.join(workspaceDir, '.git', 'config'), '# GIT-CONFIG-FIXTURE\n[core]\n\trepositoryformatversion = 0\n');
        fs.writeFileSync(path.join(workspaceDir, 'm2', 'stale.txt'), 'ORIGINAL-STALE-CONTENT\n');
        fs.writeFileSync(path.join(workspaceDir, 'm2', 'cmd', 'grandchild.js'),
            "const fs = require('fs');\nfs.writeFileSync('grandchild.pid', String(process.pid));\nsetInterval(() => {}, 1000);\n");
        fs.writeFileSync(path.join(workspaceDir, 'm2', 'cmd', 'hang.js'),
            "const fs = require('fs');\nconst path = require('path');\nconst { spawn } = require('child_process');\n" +
            "fs.writeFileSync('cmd-child.pid', String(process.pid));\n" +
            "const child = spawn(process.execPath, [path.join(__dirname, 'grandchild.js')], { cwd: process.cwd(), stdio: 'ignore', windowsHide: true });\n" +
            "child.unref();\nsetInterval(() => {}, 1000);\n");
        fs.writeFileSync(path.join(workspaceDir, 'm2', 'cmd', 'big-output.js'),
            "process.stdout.write('HEAD-MARK\\n' + 'A'.repeat(400000) + '\\nTAIL-MARK\\n');\n");
        fs.writeFileSync(path.join(workspaceDir, 'm2', 'cmd', 'm3-big-output.js'),
            "process.stdout.write('HEAD-MARK\\n' + 'A'.repeat(1000000) + '\\nTAIL-MARK\\n');\n");
        fs.writeFileSync(path.join(workspaceDir, 'm2', 'cmd', 'check-env-exit.js'),
            "console.log(JSON.stringify({ cwd: process.cwd(), secret: process.env.CHAT_IN_ONE_AGENT_TEST_SECRET ?? null }));\n" +
            "console.error('STDERR-MARK');\nprocess.exit(7);\n");
        // A4: 假 MCP stdio 服务器放在工作区外的临时目录（不得被 Agent 工具读取/写入）
        const e2eBase = process.env.AGENT_E2E_BASE || null;
        fakeMcpScript = e2eBase ? path.join(e2eBase, 'fake-mcp-server.cjs') : null;
        mcpPidFile = e2eBase ? path.join(e2eBase, 'fake-mcp.pid') : null;
        mcpMarkerFile = e2eBase ? path.join(e2eBase, 'fake-mcp.marker') : null;
        if (e2eBase) fs.writeFileSync(fakeMcpScript, FAKE_MCP_SERVER_SOURCE);
        {
            const readLines = ['READ-HEAD-MARK'];
            let readSize = 0;
            let lateInserted = false;
            for (let index = 0; index < 1300; index++) {
                let line = 'L' + index + '-' + 'x'.repeat(780);
                if (!lateInserted && readSize > 100000) {
                    line = 'READ-LATE-MARK ' + line;
                    lateInserted = true;
                }
                readLines.push(line);
                readSize += line.length + 1;
            }
            readLines.push('READ-FAR-MARK');
            fs.writeFileSync(path.join(workspaceDir, 'm3-big-read.txt'), readLines.join('\n'));
        }
        for (const name of ['cmd-child.pid', 'grandchild.pid']) {
            try { fs.rmSync(path.join(workspaceDir, 'm2', 'cmd', name), { force: true }); } catch (_) { /* ignore */ }
        }
        try {
            const { createToolRegistry } = require('../../src/js/main/agent/tools/registry');
            m2ToolNames = createToolRegistry().names();
        } catch (_) { m2ToolNames = []; }
        const m2Tools = {
            write: m2ToolNames.includes('write_file'),
            edit: m2ToolNames.includes('edit_file'),
            command: m2ToolNames.includes('run_command')
        };
        let approvalUiImplemented = false;
        try {
            const indexText = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
            const agentUiText = fs.readFileSync(path.join(repo, 'src/js/agentUi.js'), 'utf8');
            const agentText = fs.readFileSync(path.join(repo, 'src/js/agent.js'), 'utf8');
            approvalUiImplemented = indexText.includes('agent-approval-modal')
                && (agentUiText.includes('agent-approval-allow') || agentUiText.includes('openApproval') || agentText.includes('respondAgentApproval') || agentText.includes('agent-approval-allow'));
        } catch (_) { approvalUiImplemented = false; }

        stage.current = 'ipc-window';
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [workspaceDir] });
        setupIpcHandlers();
        ipcMain.on('send-message-stream', (event, requestData) => {
            try { rendererSendPayloads.push(JSON.parse(JSON.stringify(requestData))); } catch (_) { /* ignore */ }
        });
        window = new BrowserWindow({
            show: false, width: 1200, height: 850,
            webPreferences: {
                preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false,
                sandbox: true, backgroundThrottling: false, offscreen: true
            }
        });
        window.webContents.on('console-message', (event, ...args) => {
            const message = event.message ?? args[1];
            if (/Uncaught|ReferenceError|TypeError|SyntaxError|Unhandled/i.test(message || '')) {
                consoleErrors.push(String(message));
                console.error('Renderer:', message);
            }
        });
        await window.loadFile(path.join(repo, 'index.html'));
        await waitUntil('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length > 0', 20000);
        await exec(`(() => {
            const missing = ['onAgentEvent', 'onStreamStart', 'onStreamChunk', 'onStreamEnd', 'onStreamError', 'sendMessageStream', 'stopStream', 'addAgentWorkspace', 'listAgentRuns', 'getAgentRun', 'getAgentToolResult']
                .filter(name => !window.api || typeof window.api[name] !== 'function');
            if (missing.length) throw new Error('preload 缺少计划 API: ' + missing.join(', '));
            window.__e2eRaw = [];
            window.api.onAgentEvent(data => { window.__e2eRaw.push({ channel: 'agent-event', data }); });
            window.api.onStreamStart(data => { window.__e2eRaw.push({ channel: 'stream-start', data }); });
            window.api.onStreamChunk(data => { window.__e2eRaw.push({ channel: 'stream-chunk', data }); });
            window.api.onStreamEnd(data => { window.__e2eRaw.push({ channel: 'stream-end', data }); });
            window.api.onStreamError(data => { window.__e2eRaw.push({ channel: 'stream-error', data }); });
        })()`);

        stage.current = 'add-workspace';
        const added = await exec(`window.api.addAgentWorkspace({})`);
        const workspaceResult = added && (added.workspace || (Array.isArray(added.workspaces) && added.workspaces.find(item => item && item.path && pathKey(item.path) === pathKey(workspaceDir))) || added);
        if (!workspaceResult || typeof workspaceResult.id !== 'string' || !workspaceResult.id) {
            throw new Error('[接口不符] addAgentWorkspace 返回缺少 workspace.id: ' + JSON.stringify(added));
        }
        workspaceId = workspaceResult.id;
        // Renderer 侧的 Agent 维护工作区缓存；直接把主进程新增的工作区同步给 UI 状态层
        await exec(`(async () => {
            if (typeof Agent !== 'undefined' && typeof Agent.refreshWorkspaces === 'function') {
                await Agent.refreshWorkspaces();
            }
            return (state.agentWorkspaces || []).map(workspace => workspace.id);
        })()`);

        // ------------------------------------------------------------------
        // 1) 多步循环：read_file → list_dir + grep（严格串行）→ 最终文本
        // ------------------------------------------------------------------
        stage.current = 'multi:send';
        const multiReq = 'req-multi';
        await sendPayload(makePayload({ scenario: 'multi', requestId: multiReq, workspaceId }));
        const multiRaw = await waitTerminal(multiReq, 25000);
        passed.push('multi:terminal');

        stage.current = 'multi:assert-requests';
        const multiBodies = bodiesByScenario.get('multi') || [];
        assert.equal(multiBodies.length, 3, `应恰好发起 3 次模型请求，实际 ${multiBodies.length}`);
        for (const [index, body] of multiBodies.entries()) {
            assert.equal(body.model, 'agent-model', `第 ${index + 1} 次请求 model 不符`);
            for (const key of ['stream', 'stream_options', 'max_tokens', 'max_completion_tokens', 'max_output_tokens']) {
                assert.equal(Object.prototype.hasOwnProperty.call(body, key), false, `第 ${index + 1} 次请求体不应包含 ${key}`);
            }
            assert.ok(Array.isArray(body.tools) && body.tools.length > 0, `第 ${index + 1} 次请求必须带 tools`);
            const toolNames = body.tools.map(tool => tool && (tool.function ? tool.function.name : tool.name));
            for (const requiredTool of ['read_file', 'list_dir', 'grep', 'fetch_url']) {
                assert.ok(toolNames.includes(requiredTool), `工具定义缺少 ${requiredTool}: ${toolNames.join(',')}`);
            }
            assert.equal(body.tool_choice, 'auto', 'tool_choice 应为 auto');
        }
        const toolMessagesOf = (body) => (body.messages || []).filter(message => message && message.role === 'tool');
        const secondToolMessages = toolMessagesOf(multiBodies[1]);
        assert.deepEqual(secondToolMessages.map(message => message.tool_call_id), ['call_read_1'], '第 2 次请求应按 tool_call_id 回填 read_file 结果');
        assert.ok(contentText(toolMessageContent(secondToolMessages[0])).includes('README-ALPHA-UNIQUE'), 'read_file 工具结果未包含文件内容');
        const secondAssistant = (multiBodies[1].messages || []).find(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
        assert.ok(secondAssistant && secondAssistant.tool_calls[0] && secondAssistant.tool_calls[0].id === 'call_read_1', '第 2 次请求应包含带 tool_calls 的 assistant 消息');
        assert.equal(secondAssistant.content, MULTI_NARRATION_1, '第 1 步旁白文本应保存在 assistant tool_calls 消息中');
        const thirdToolMessages = toolMessagesOf(multiBodies[2]);
        assert.deepEqual(thirdToolMessages.map(message => message.tool_call_id), ['call_read_1', 'call_list_2', 'call_grep_2'], '工具结果必须按原 tool_calls 顺序回填');
        const listResult = contentText(toolMessageContent(thirdToolMessages[1]));
        assert.ok(listResult.includes('README.md') && listResult.includes('src'), 'list_dir 结果不含预期文件: ' + listResult.slice(0, 300));
        const grepResult = contentText(toolMessageContent(thirdToolMessages[2]));
        assert.ok(grepResult.includes('app.js') && grepResult.includes('grep-hit-123'), 'grep 结果不含预期命中: ' + grepResult.slice(0, 300));
        const multiAssistant = [...(multiBodies[2].messages || [])].reverse().find(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
        assert.deepEqual((multiAssistant && multiAssistant.tool_calls || []).map(call => call.id), ['call_list_2', 'call_grep_2'], '第 2 步工具调用顺序应与模型给出顺序一致');
        assert.equal(multiAssistant.content, MULTI_NARRATION_2, '第 2 步旁白文本应保存在 assistant tool_calls 消息中');
        passed.push('multi:request-body');

        stage.current = 'multi:assert-events';
        const multiAgentEvents = agentEventsOf(multiRaw);
        const multiEventOrder = multiAgentEvents
            .filter(event => ['agent-tool-start', 'agent-tool-result'].includes(eventTypeOf(event)))
            .filter(event => ['call_read_1', 'call_list_2', 'call_grep_2'].includes(payloadOf(event).callId))
            .map(event => eventTypeOf(event) + ':' + payloadOf(event).callId);
        assert.deepEqual(multiEventOrder, [
            'agent-tool-start:call_read_1', 'agent-tool-result:call_read_1',
            'agent-tool-start:call_list_2', 'agent-tool-result:call_list_2',
            'agent-tool-start:call_grep_2', 'agent-tool-result:call_grep_2'
        ], '工具必须按模型给出顺序严格串行执行（不得并行）: ' + JSON.stringify(multiEventOrder));
        const multiToolResults = multiAgentEvents.filter(event => eventTypeOf(event) === 'agent-tool-result');
        for (const callId of ['call_read_1', 'call_list_2', 'call_grep_2']) {
            const result = multiToolResults.find(event => payloadOf(event).callId === callId);
            assert.ok(result, `缺少 agent-tool-result 事件: ${callId}`);
            assert.equal(payloadOf(result).status, 'ok', `${callId} 工具应以 ok 结束，实际 ${payloadOf(result).status}`);
        }
        const multiChunks = chunksText(multiRaw);
        assert.equal(multiChunks, MULTI_NARRATION_1 + MULTI_NARRATION_2 + MULTI_FINAL, '流式展示应包含步骤旁白与最终文本且顺序正确');
        const multiTerminal = terminalOf(multiRaw);
        assert.ok(multiTerminal && multiTerminal.channel === 'stream-end', '多步运行应以 stream-end 结束，实际 ' + (multiTerminal && multiTerminal.channel));
        assert.ok(!multiTerminal.data.error, '多步运行不应出现 stream-error: ' + JSON.stringify(multiTerminal.data));
        assert.equal(multiTerminal.data.agentStatus, 'completed', '多步运行终态应为 completed');
        assert.ok(typeof multiTerminal.data.agentRunId === 'string' && multiTerminal.data.agentRunId, 'stream-end 缺少 agentRunId');
        assert.equal(multiTerminal.data.finalText, MULTI_FINAL, '最终回答正文只能包含最终步骤文本，不能混入中间步骤旁白');
        assert.equal(consoleErrors.length, 0, '渲染进程出现未捕获错误: ' + consoleErrors.join(' | '));
        let lastSeq = -Infinity;
        for (const item of multiRaw) {
            const seq = item.data && item.data.seq;
            assert.ok(Number.isInteger(seq), `事件缺少整数 seq（channel=${item.channel}）: ${JSON.stringify(item.data && Object.keys(item.data))}`);
            assert.ok(seq > lastSeq, `seq 非严格递增: ${lastSeq} -> ${seq}（channel=${item.channel}）`);
            lastSeq = seq;
        }
        assert.ok(multiRaw.length >= 6, '应收到完整事件序列');
        passed.push('multi:events-text-seq');

        stage.current = 'multi:assert-run-jsonl';
        const runId = multiTerminal.data.agentRunId;
        const runsDir = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs');
        const runFile = path.join(runsDir, runId + '.jsonl');
        assert.ok(fs.existsSync(runFile), '缺少 run JSONL 文件: ' + runFile);
        const runRawText = fs.readFileSync(runFile, 'utf8');
        const runRecords = runRawText.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
        const header = runRecords[0];
        assert.equal(header.type, 'run-header', 'JSONL 第一行应为 run-header');
        assert.equal(header.runId, runId, 'header.runId 不符');
        assert.equal(header.chatId, 'chat-e2e', 'header.chatId 不符');
        assert.equal(header.mode, 'agent', 'header.mode 应为 agent');
        assert.ok(header.workspace && header.workspace.id === workspaceId, 'header.workspace 不符');
        assert.ok(header.maxSteps >= 1, 'header.maxSteps 缺失');
        const recordTypes = runRecords.map(record => record.type);
        const countType = (type) => recordTypes.filter(value => value === type).length;
        assert.ok(countType('step-start') >= 3, '缺少 step-start 记录: ' + recordTypes.join(','));
        assert.ok(countType('assistant') >= 3, '缺少 assistant 记录: ' + recordTypes.join(','));
        assert.ok(countType('tool-call') >= 3, '缺少 tool-call 记录: ' + recordTypes.join(','));
        assert.ok(countType('tool-result') >= 3, '缺少 tool-result 记录: ' + recordTypes.join(','));
        assert.ok(countType('step-end') >= 3, '缺少 step-end 记录: ' + recordTypes.join(','));
        assert.ok(runRecords.some(record => record.type === 'assistant' && record.content === MULTI_FINAL), 'JSONL 未完整保存最终回答文本');
        assert.ok(runRecords.some(record => record.type === 'assistant' && record.content === MULTI_NARRATION_1), 'JSONL 应保存第 1 步旁白文本');
        assert.ok(runRecords.some(record => record.type === 'assistant' && record.content === MULTI_NARRATION_2), 'JSONL 应保存第 2 步旁白文本');
        const lastRecord = runRecords[runRecords.length - 1];
        assert.equal(lastRecord.type, 'run-end', '最后一条记录应为 run-end');
        assert.equal(lastRecord.status, 'completed', 'run-end 状态应为 completed');
        assert.ok(!runRawText.includes('agent-e2e-secret-key'), 'run 文件不应包含 API Key');
        const indexFile = path.join(runsDir, 'index.json');
        assert.ok(fs.existsSync(indexFile), '缺少 agent-runs/index.json');
        const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        assert.ok(index && index.runs && index.runs[runId], 'index.json 缺少本次运行');
        assert.equal(index.runs[runId].status, 'completed', 'index 状态应为 completed');
        const multiTranscript = assertTranscriptPaired(runId, 'multi');
        assert.ok(multiTranscript.messages.some(message => message.role === 'assistant' && message.content === MULTI_NARRATION_1), '重建 transcript 应保留步骤旁白');
        passed.push('multi:run-jsonl');

        // ------------------------------------------------------------------
        // 2) maxSteps=2：第 2 步工具调用被 skipped 且不执行，终态 max_steps
        // ------------------------------------------------------------------
        stage.current = 'maxsteps';
        const maxReq = 'req-maxsteps';
        await sendPayload(makePayload({ scenario: 'maxsteps', requestId: maxReq, workspaceId, maxSteps: 2 }));
        const maxRaw = await waitTerminal(maxReq, 20000);
        await delay(250);
        assert.equal((bodiesByScenario.get('maxsteps') || []).length, 2, 'maxSteps=2 时只能发起 2 次模型请求');
        const maxTerminal = terminalOf(maxRaw);
        assert.ok(maxTerminal && maxTerminal.channel === 'stream-end', 'maxSteps 运行应以 stream-end 结束');
        assert.equal(maxTerminal.data.agentStatus, 'max_steps', '终态应为 max_steps');
        const maxEvents = agentEventsOf(maxRaw);
        const skippedStatuses = statusesForCall(maxEvents, 'skip_list_2');
        assert.ok(skippedStatuses.includes('skipped'), '第 2 步工具调用应标记 skipped，实际状态: ' + JSON.stringify(skippedStatuses));
        assert.ok(!skippedStatuses.some(status => ['ok', 'error', 'cancelled', 'timeout', 'denied'].includes(status)), '第 2 步工具调用不应执行: ' + JSON.stringify(skippedStatuses));
        const skipStarted = maxEvents.some(event => eventTypeOf(event) === 'agent-tool-start' && payloadOf(event).callId === 'skip_list_2');
        assert.equal(skipStarted, false, 'skipped 的工具不应触发 agent-tool-start');
        const maxBodies = bodiesByScenario.get('maxsteps');
        const maxSecondTools = toolMessagesOf(maxBodies[1]);
        assert.deepEqual(maxSecondTools.map(message => message.tool_call_id), ['skip_read_1'], '第 2 次请求应只回填第 1 步工具结果');
        const maxRunEnd = runRecordsFor(maxTerminal.data.agentRunId).filter(record => record.type === 'run-end').pop();
        assert.equal(maxRunEnd && maxRunEnd.status, 'max_steps', 'JSONL run-end 状态应为 max_steps');
        const maxRunRecords = runRecordsFor(maxTerminal.data.agentRunId);
        const maxSkippedInRecords = statusesForCall(maxRunRecords, 'skip_list_2');
        assert.ok(maxSkippedInRecords.includes('skipped'), 'JSONL 未记录 skipped 状态: ' + JSON.stringify(maxSkippedInRecords));
        const maxTranscript = assertTranscriptPaired(maxTerminal.data.agentRunId, 'maxsteps');
        const maxSkippedToolMessage = maxTranscript.messages.find(message => message.role === 'tool' && message.tool_call_id === 'skip_list_2');
        assert.ok(maxSkippedToolMessage, 'max_steps 跳过调用的 tool_call_id 也必须有配对的 role:tool 结果');
        assert.equal(toolErrorCode(maxSkippedToolMessage.content), 'skipped_max_steps', '跳过调用的配对工具结果应为 skipped_max_steps');
        passed.push('maxsteps');

        // ------------------------------------------------------------------
        // 2.5) 未选工作区：run 可发送，文件工具返回 workspace_required，继续完成
        // ------------------------------------------------------------------
        stage.current = 'no-workspace';
        const nwReq = 'req-no-workspace';
        await sendPayload(makePayload({ scenario: 'no-workspace', requestId: nwReq, workspaceId: null }));
        const nwRaw = await waitTerminal(nwReq, 20000);
        const nwBodies = bodiesByScenario.get('no-workspace') || [];
        assert.equal(nwBodies.length, 2, '未选工作区时 run 应继续到最终回答（2 次模型请求）');
        const nwToolMessages = toolMessagesOf(nwBodies[1]);
        assert.deepEqual(nwToolMessages.map(message => message.tool_call_id), ['nw_read_1'], '未选工作区时仍须按 tool_call_id 回填工具结果');
        assert.equal(toolErrorCode(nwToolMessages[0].content), 'workspace_required', '未选工作区的文件工具错误码应为 workspace_required: ' + contentText(nwToolMessages[0].content).slice(0, 200));
        const nwEvents = agentEventsOf(nwRaw);
        assert.equal(nwEvents.filter(event => eventTypeOf(event) === 'agent-approval-request').length, 0, '未选工作区的工具调用不应触发审批');
        const nwToolEvent = nwEvents.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'nw_read_1');
        assert.ok(nwToolEvent, '未选工作区应产生工具结果事件');
        assert.equal(payloadOf(nwToolEvent).status, 'error', 'workspace_required 工具结果状态应为 error');
        assert.equal(payloadOf(nwToolEvent).error?.code, 'workspace_required', '工具事件错误码应为 workspace_required');
        const nwTerminal = terminalOf(nwRaw);
        assert.ok(nwTerminal && nwTerminal.channel === 'stream-end', '未选工作区 run 应以 stream-end 结束');
        assert.equal(nwTerminal.data.agentStatus, 'completed', '未选工作区 run 应继续并完成');
        assert.equal(nwTerminal.data.finalText, 'NO-WORKSPACE-DONE', '未选工作区最终回答不符');
        const nwRunId = nwTerminal.data.agentRunId;
        assert.equal(runRecordsFor(nwRunId).filter(record => record.type === 'run-end').pop()?.status, 'completed', '未选工作区 run JSONL 应为 completed');
        assertTranscriptPaired(nwRunId, 'no-workspace');
        passed.push('no-workspace');

        // ------------------------------------------------------------------
        // 2.6) 同一只读工具连续失败 3 次：needs_user 暂停，剩余调用不执行
        // ------------------------------------------------------------------
        stage.current = 'needs-user';
        const nuReq = 'req-needs-user';
        await sendPayload(makePayload({ scenario: 'needs-user', requestId: nuReq, workspaceId }));
        const nuRaw = await waitTerminal(nuReq, 20000);
        await delay(200);
        assert.equal((bodiesByScenario.get('needs-user') || []).length, 3, '连续失败 3 次后应立即暂停，不得再请求模型');
        const nuTerminal = terminalOf(nuRaw);
        assert.ok(nuTerminal && nuTerminal.channel === 'stream-end', 'needs_user 运行应以 stream-end 结束');
        assert.equal(nuTerminal.data.agentStatus, 'needs_user', '连续失败 3 次终态应为 needs_user');
        const nuEvents = agentEventsOf(nuRaw);
        const nuPaused = nuEvents.find(event => eventTypeOf(event) === 'agent-paused');
        assert.ok(nuPaused, '应发出 agent-paused 事件');
        assert.equal(payloadOf(nuPaused).tool, 'read_file', 'agent-paused.tool 应为 read_file');
        assert.equal(payloadOf(nuPaused).count, 3, 'agent-paused.count 应为 3');
        const nuToolResults = nuEvents.filter(event => eventTypeOf(event) === 'agent-tool-result');
        for (const callId of ['nf_1', 'nf_2', 'nf_3']) {
            const result = nuToolResults.find(event => payloadOf(event).callId === callId);
            assert.ok(result, `缺少工具结果事件: ${callId}`);
            assert.equal(payloadOf(result).status, 'error', `${callId} 应为失败结果`);
        }
        const nf4Result = nuToolResults.find(event => payloadOf(event).callId === 'nf_4');
        assert.ok(nf4Result, '暂停后的剩余调用也应有配对结果事件');
        assert.equal(payloadOf(nf4Result).status, 'skipped', '暂停后的剩余调用应为 skipped');
        assert.equal(payloadOf(nf4Result).error?.code, 'not_executed', '暂停后的剩余调用错误码应为 not_executed');
        assert.ok(!nuEvents.some(event => eventTypeOf(event) === 'agent-tool-start' && payloadOf(event).callId === 'nf_4'), '暂停后剩余调用不应开始执行');
        assert.ok(nuEvents.some(event => eventTypeOf(event) === 'agent-notice' && payloadOf(event).code === 'needs_user'), '应发出 needs_user notice');
        assert.ok(typeof nuTerminal.data.finalText === 'string' && nuTerminal.data.finalText.includes('暂停') && nuTerminal.data.finalText.includes('连续失败 3 次'), 'needs_user 最终正文应为暂停汇总');
        const nuRunRecords = runRecordsFor(nuTerminal.data.agentRunId);
        assert.equal(nuRunRecords.filter(record => record.type === 'run-end').pop()?.status, 'needs_user', 'JSONL run-end 状态应为 needs_user');
        const nuTranscript = assertTranscriptPaired(nuTerminal.data.agentRunId, 'needs-user');
        assert.ok(nuTranscript.messages.some(message => message.role === 'tool' && message.tool_call_id === 'nf_4'), '暂停后未执行的调用仍须有配对 tool 消息');
        passed.push('needs-user');
        assert.deepEqual(consoleErrors, [], '渲染进程出现未捕获错误: ' + consoleErrors.join(' | '));

        // ------------------------------------------------------------------
        // 3) 模型流式中取消
        // ------------------------------------------------------------------
        stage.current = 'cancel-stream';
        const cancelStreamReq = 'req-cancel-stream';
        await sendPayload(makePayload({ scenario: 'cancel-stream', requestId: cancelStreamReq, workspaceId }));
        await waitUntil(`(() => {
            const rid = ${JSON.stringify(cancelStreamReq)};
            return (window.__e2eRaw || []).some(item => item.channel === 'stream-chunk' && item.data && item.data.requestId === rid && typeof item.data.content === 'string' && item.data.content.includes('CANCEL-PARTIAL-甲'));
        })()`, 15000);
        const stopResultStream = await exec(`window.api.stopStream([${JSON.stringify(cancelStreamReq)}])`);
        assert.equal(stopResultStream, true, 'stopStream 应返回 true');
        const cancelStreamRaw = await waitTerminal(cancelStreamReq, 6000);
        const cancelStreamTerminal = terminalOf(cancelStreamRaw);
        assert.ok(cancelStreamTerminal && cancelStreamTerminal.channel === 'stream-end', '流式取消应收到 stream-end');
        assert.equal(cancelStreamTerminal.data.cancelled, true, '流式取消 stream-end 应带 cancelled:true');
        assert.ok(!cancelStreamRaw.some(item => item.channel === 'stream-error'), '流式取消不应产生 stream-error');
        assert.ok(chunksText(cancelStreamRaw).includes('CANCEL-PARTIAL-甲'), '已生成的部分文本应保留');
        await delay(700);
        assert.equal((bodiesByScenario.get('cancel-stream') || []).length, 1, 'stopStream 后不得再发起下一次模型请求');
        const cancelStreamRunEnd = runRecordsFor(cancelStreamTerminal.data.agentRunId || findRunId(cancelStreamRaw)).filter(record => record.type === 'run-end').pop();
        assert.equal(cancelStreamRunEnd && cancelStreamRunEnd.status, 'cancelled', 'run JSONL 终态应为 cancelled');
        assert.equal(activeSseRes.size, 0, '取消后服务端连接应被关闭（仍有未关闭流）');
        passed.push('cancel-stream');

        // ------------------------------------------------------------------
        // 4) 路径越界拒绝
        // ------------------------------------------------------------------
        stage.current = 'paths';
        const pathsReq = 'req-paths';
        await sendPayload(makePayload({ scenario: 'paths', requestId: pathsReq, workspaceId }));
        const pathsRaw = await waitTerminal(pathsReq, 20000);
        const pathsBodies = bodiesByScenario.get('paths') || [];
        assert.equal(pathsBodies.length, 2, '路径场景应为 2 次模型请求');
        const pathsToolMsgs = toolMessagesOf(pathsBodies[1]);
        assert.deepEqual(pathsToolMsgs.map(message => message.tool_call_id), ['esc_dotdot_1', 'esc_abs_2', 'esc_link_3', 'ok_inside_4'], '路径场景工具结果顺序不符');
        for (const [index, callId] of ['esc_dotdot_1', 'esc_abs_2', 'esc_link_3'].entries()) {
            const content = pathsToolMsgs[index].content;
            assert.ok(isToolError(content), `${callId} 越界访问应返回错误: ${contentText(content).slice(0, 200)}`);
            assert.ok(!contentText(content).includes('OUTSIDE-SECRET-DO-NOT-LEAK'), `${callId} 泄漏了工作区外文件内容`);
        }
        assert.ok(contentText(pathsToolMsgs[3].content).includes('README-ALPHA-UNIQUE'), '工作区内 read_file 应正常返回内容');
        const pathsEvents = agentEventsOf(pathsRaw);
        const pathsTerminal = terminalOf(pathsRaw);
        assert.ok(pathsTerminal && pathsTerminal.channel === 'stream-end' && pathsTerminal.data.agentStatus === 'completed', '越界工具调用不应终止 run，最终应为 completed');
        for (const callId of ['esc_dotdot_1', 'esc_abs_2', 'esc_link_3']) {
            const result = pathsEvents.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === callId);
            assert.ok(result, `缺少越界调用的 agent-tool-result: ${callId}`);
            assert.equal(payloadOf(result).status, 'error', `${callId} 事件状态应为 error`);
        }
        const insideResult = pathsEvents.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'ok_inside_4');
        assert.ok(insideResult && payloadOf(insideResult).status === 'ok', '工作区内 read_file 事件状态应为 ok');
        passed.push('paths');

        // ------------------------------------------------------------------
        // 5) fetch_url SSRF：默认拒绝私网/回环；测试开关打开后放行回环
        // ------------------------------------------------------------------
        stage.current = 'ssrf';
        setAllowPrivateNetworkFetch(false);
        const ssrfReq = 'req-ssrf';
        await sendPayload(makePayload({ scenario: 'ssrf', requestId: ssrfReq, workspaceId }));
        const ssrfRaw = await waitTerminal(ssrfReq, 25000);
        const ssrfBodies = bodiesByScenario.get('ssrf') || [];
        assert.equal(ssrfBodies.length, 2, 'SSRF 场景应为 2 次模型请求');
        const ssrfToolMsgs = toolMessagesOf(ssrfBodies[1]);
        const ssrfCallIds = ['ssrf_loop_1', 'ssrf_localhost_2', 'ssrf_file_3', 'ssrf_userinfo_4'].concat(port6 ? ['ssrf_ipv6_5'] : []);
        assert.equal(ssrfToolMsgs.length, ssrfCallIds.length, 'SSRF 场景工具结果数量不符');
        for (const message of ssrfToolMsgs) {
            assert.ok(isToolError(message.content), `${message.tool_call_id} 应被拒绝: ${contentText(message.content).slice(0, 200)}`);
            assert.ok(!contentText(message.content).includes('PRIVATE-SECRET-SHOULD-NOT-BE-FETCHED'), `${message.tool_call_id} 泄漏私网内容`);
        }
        assert.equal(httpHits.get('/private-page') || 0, 0, '被 SSRF 防护拒绝的请求不应真正到达本地服务器');
        const ssrfEvents = agentEventsOf(ssrfRaw);
        for (const callId of ssrfCallIds) {
            const result = ssrfEvents.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === callId);
            assert.ok(result, `缺少 SSRF 拒绝事件: ${callId}`);
            assert.equal(payloadOf(result).status, 'error', `${callId} 应标记 error`);
        }
        const ssrfTerminal = terminalOf(ssrfRaw);
        assert.ok(ssrfTerminal && ssrfTerminal.channel === 'stream-end' && ssrfTerminal.data.agentStatus === 'completed', 'SSRF 拒绝后 run 应正常完成');
        passed.push('ssrf-blocked');

        stage.current = 'fetch-allowed';
        setAllowPrivateNetworkFetch(true);
        const fetchReq = 'req-fetch-allowed';
        await sendPayload(makePayload({ scenario: 'fetch-allowed', requestId: fetchReq, workspaceId }));
        const fetchRaw = await waitTerminal(fetchReq, 25000);
        const fetchBodies = bodiesByScenario.get('fetch-allowed') || [];
        assert.equal(fetchBodies.length, 2, 'fetch-allowed 场景应为 2 次模型请求');
        assert.ok((httpHits.get('/public-page') || 0) >= 1, '打开 allowPrivateNetworkFetch 后应真正访问本地夹具');
        const fetchToolMsg = toolMessagesOf(fetchBodies[1])[0];
        assert.ok(contentText(fetchToolMsg.content).includes('PUBLIC-MARKER-42'), 'fetch_url 结果应包含页面文本');
        assert.ok(!contentText(fetchToolMsg.content).includes('PRIVATE-SCRIPT-SHOULD-NOT-LEAK'), 'HTML 抓取应去除 script 内容');
        const fetchEvent = agentEventsOf(fetchRaw).find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'fetch_ok_1');
        assert.ok(fetchEvent && payloadOf(fetchEvent).status === 'ok', '允许抓取时 fetch_url 应成功');
        const fetchTerminal = terminalOf(fetchRaw);
        assert.ok(fetchTerminal && fetchTerminal.channel === 'stream-end' && fetchTerminal.data.agentStatus === 'completed', 'fetch-allowed run 应完成');
        passed.push('fetch-allowed');

        // ------------------------------------------------------------------
        // 6) 工具执行中取消（fetch_url 慢请求）
        // ------------------------------------------------------------------
        stage.current = 'cancel-tool';
        const cancelToolReq = 'req-cancel-tool';
        await sendPayload(makePayload({ scenario: 'cancel-tool', requestId: cancelToolReq, workspaceId }));
        const toolDeadline = Date.now() + 8000;
        while ((httpHits.get('/slow-fetch') || 0) === 0 && Date.now() < toolDeadline) await delay(30);
        assert.ok((httpHits.get('/slow-fetch') || 0) > 0, '工具未开始执行（未收到 /slow-fetch 请求）');
        const stopStarted = Date.now();
        const stopResultTool = await exec(`window.api.stopStream([${JSON.stringify(cancelToolReq)}])`);
        assert.equal(stopResultTool, true, 'stopStream 应返回 true');
        const cancelToolRaw = await waitTerminal(cancelToolReq, 5000);
        const cancelToolTerminal = terminalOf(cancelToolRaw);
        assert.ok(cancelToolTerminal && cancelToolTerminal.channel === 'stream-end', '工具执行中取消应收到 stream-end');
        assert.equal(cancelToolTerminal.data.cancelled, true, '工具取消 stream-end 应带 cancelled:true');
        assert.ok(Date.now() - stopStarted < 3000, '工具执行中取消的响应过慢（stopStream 后仍等待工具）');
        const cancelToolEvents = agentEventsOf(cancelToolRaw);
        const fetchResult = cancelToolEvents.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'fetch_slow_1');
        assert.ok(fetchResult, '工具取消应发出 agent-tool-result');
        assert.equal(payloadOf(fetchResult).status, 'cancelled', '工具取消结果状态应为 cancelled');
        assert.ok(!cancelToolEvents.some(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'fetch_slow_1' && payloadOf(event).status === 'ok'), '取消的工具不应返回 ok');
        await delay(500);
        assert.equal((bodiesByScenario.get('cancel-tool') || []).length, 1, '工具取消后不得再发起下一次模型请求');
        await delay(300);
        assert.equal(activeSseRes.size, 0, '工具取消后夹具慢连接应关闭');
        const cancelToolTranscript = assertTranscriptPaired(cancelToolTerminal.data.agentRunId, 'cancel-tool');
        const cancelledToolMessage = cancelToolTranscript.messages.find(message => message.role === 'tool' && message.tool_call_id === 'fetch_slow_1');
        assert.ok(cancelledToolMessage, '工具执行中取消后 tool_call_id 仍必须配对 role:tool 结果');
        assert.equal(toolErrorCode(cancelledToolMessage.content), 'cancelled', '取消的工具消息应为 cancelled 错误');
        passed.push('cancel-tool');

        // ------------------------------------------------------------------
        // 7) 真实渲染层发送路径：Agent 模式 → 工具卡片/步骤/最终文本 → chat 摘要落盘
        // ------------------------------------------------------------------
        stage.current = 'ui-send';
        rendererSendPayloads.length = 0;
        const uiRunStart = await startUIAgentRun({
            scenario: 'ui', workspaceId,
            enableSearch: true,
            userText: SCENARIO_TAG('ui') + ' 读取 README 并总结'
        });
        const uiRequestId = uiRunStart.requestId;
        const uiRaw = await waitTerminal(uiRequestId, 20000);
        const uiFacts = await waitUIComplete(uiRunStart.chatId, 'UI-AGENT-DONE', 20000);
        const uiBodies = bodiesByScenario.get('ui') || [];
        assert.equal(uiBodies.length, 2, 'UI 路径应发起 2 次模型请求，实际 ' + uiBodies.length);
        const uiSecond = uiBodies[1];
        const uiToolMessages = toolMessagesOf(uiSecond);
        assert.deepEqual(uiToolMessages.map(message => message.tool_call_id), ['ui_read_1'], 'UI 路径工具结果应按 tool_call_id 回填');
        assert.ok(contentText(uiToolMessages[0].content).includes('README-ALPHA-UNIQUE'), 'UI 路径 read_file 结果应包含文件内容: ' + contentText(uiToolMessages[0].content).slice(0, 500));
        assert.ok(Array.isArray(uiSecond.tools) && uiSecond.tools.length > 0, 'UI 路径模型请求应携带工具定义');
        const uiPayload = rendererSendPayloads.find(payload => payload && payload.requestId === uiRequestId);
        assert.ok(uiPayload, '未捕获到渲染层发送的 Agent 请求');
        assert.equal(Object.prototype.hasOwnProperty.call(uiPayload, 'mode'), false, 'v2 B1：渲染层 Agent 请求不再携带 mode 字段');
        if (Object.prototype.hasOwnProperty.call(uiPayload, 'mcpServerIds')) {
            failures.push({ name: 'agent-request-omits-mcpServerIds', error: 'Agent 模式请求仍携带 mcpServerIds 字段（裁决 §9 / UI 规格 §8.5 要求不发）: ' + JSON.stringify(uiPayload.mcpServerIds) });
        } else {
            passed.push('agent-request-omits-mcpServerIds');
        }
        const uiFirstSystem = (uiBodies[0].messages || []).find(message => message.role === 'system');
        assert.ok(uiFirstSystem, '模型请求缺少 system 消息');
        assert.ok(!contentText(uiFirstSystem.content).includes('Web Search is ENABLED') && !contentText(uiFirstSystem.content).includes('[System Nudge'), 'Agent 模式不应追加联网搜索提示（即使渲染层 enableSearch=true）');
        const uiTerminal = terminalOf(uiRaw);
        assert.ok(uiTerminal && uiTerminal.channel === 'stream-end', 'UI 路径应以 stream-end 结束');
        assert.equal(uiTerminal.data.finalText, 'UI-AGENT-DONE', '最终回答正文只能是最终步骤文本，不能混入中间步骤旁白');
        const uiChunks = chunksText(uiRaw);
        assert.ok(uiChunks.includes(UI_NARRATION) && uiChunks.includes('UI-AGENT-DONE'), '流式展示应保留步骤旁白与最终回答');
        const uiSecondAssistant = [...(uiSecond.messages || [])].reverse().find(message => message.role === 'assistant' && Array.isArray(message.tool_calls));
        assert.equal(uiSecondAssistant && uiSecondAssistant.content, UI_NARRATION, '请求体应保留步骤旁白作为 assistant 消息内容');
        const uiToolCallEvent = agentEventsOf(uiRaw).find(event => eventTypeOf(event) === 'agent-tool-call' && payloadOf(event).callId === 'ui_read_1');
        assert.ok(uiToolCallEvent && payloadOf(uiToolCallEvent).purpose, '工具调用事件应带可读用途说明 purpose');
        const uiPurpose = payloadOf(uiToolCallEvent).purpose;
        const uiRunId = uiTerminal.data.agentRunId;
        const uiRunRecords = runRecordsFor(uiRunId);
        assert.ok(uiRunRecords.some(record => record.type === 'assistant' && record.content === UI_NARRATION), 'JSONL 应保存中间步骤旁白');
        assert.ok(uiRunRecords.some(record => record.type === 'assistant' && record.content === 'UI-AGENT-DONE'), 'JSONL 应保存最终回答');
        const uiToolCallRecord = uiRunRecords.filter(record => record.type === 'tool-call').find(record => record.callId === 'ui_read_1');
        assert.ok(uiToolCallRecord && uiToolCallRecord.purpose, 'run JSONL tool-call 记录应保存 purpose');
        assert.equal(uiFacts.mode, undefined, 'v2 B1：新对话不再写 chat.mode');
        assert.equal(uiFacts.workspaceId, workspaceId, '会话 workspaceId 不符');
        assert.equal(uiFacts.streaming, false, '完成后应退出流式状态');
        assert.equal(uiFacts.activeCount, 0, '完成后 activeRequests 应清空');
        if (uiFacts.controlsRestored !== null) assert.equal(uiFacts.controlsRestored, true, '完成后输入控件应恢复可用');
        assert.ok(uiFacts.assistant, '聊天中应生成 assistant 消息');
        assert.equal(uiFacts.assistant.content, 'UI-AGENT-DONE', '聊天消息最终文本不完整');
        assert.equal(uiFacts.assistant.status, 'complete', 'assistant 消息状态应为 complete');
        assert.equal(uiFacts.assistant.mode, 'agent', 'assistant 消息应标记 mode:agent');
        assert.ok(uiFacts.assistant.agent && typeof uiFacts.assistant.agent.runId === 'string' && uiFacts.assistant.agent.runId, 'assistant 消息缺少 agent.runId 摘要');
        assert.equal(uiFacts.assistant.agent.status, 'completed', 'agent 摘要状态应为 completed');
        assert.ok((uiFacts.assistant.agent.stepCount || 0) >= 2, 'agent 摘要应记录至少 2 步');
        const uiAgentCalls = [];
        for (const step of uiFacts.assistant.agent.steps || []) {
            for (const call of step.toolCalls || []) uiAgentCalls.push(call);
        }
        const uiReadCall = uiAgentCalls.find(call => call.tool === 'read_file' && call.status === 'ok');
        assert.ok(uiReadCall, 'agent 摘要应包含 read_file 成功步骤: ' + JSON.stringify(uiAgentCalls));
        assert.ok(uiReadCall.purpose && uiReadCall.purpose === uiPurpose, 'agent 摘要 toolCalls 应保留与事件一致的 purpose');
        assert.ok(uiFacts.agentSteps >= 1 && uiFacts.toolCards >= 1, 'UI 应渲染步骤与工具卡片');
        assert.ok(uiFacts.hasFinalText, 'UI 应显示最终回答文本');
        const uiToolCardFacts = await exec(`(() => {
            const card = document.querySelector('.agent-tool-card[data-call-id="ui_read_1"]') || document.querySelector('.agent-tool-card');
            const answer = document.querySelector('.agent-answer');
            return { cardText: card ? (card.textContent || '') : '', purposeText: card && card.querySelector('.agent-tool-purpose') ? (card.querySelector('.agent-tool-purpose').textContent || '').trim() : '', answerText: answer ? (answer.textContent || '') : null };
        })()`);
        assert.ok(uiToolCardFacts.cardText.includes('读取文件'), 'UI 应显示工具名称（读取文件）');
        if (uiToolCardFacts.answerText !== null) {
            assert.ok(!uiToolCardFacts.answerText.includes(UI_NARRATION), '.agent-answer 最终回答不应包含中间步骤旁白');
            assert.ok(uiToolCardFacts.answerText.includes('UI-AGENT-DONE'), '.agent-answer 应显示最终回答');
        }
        if (uiToolCardFacts.purposeText) {
            assert.ok(uiToolCardFacts.purposeText.includes(uiPurpose), '工具卡片 purpose 应显示主进程给出的用途说明');
        }
        // 渲染层保存的 chats 最终进入主进程 store（重启后可还原步骤摘要）
        let savedChat = null;
        const saveDeadline = Date.now() + 3000;
        while (Date.now() < saveDeadline) {
            const chats = store.get('chats') || [];
            const chat = chats.find(item => item && item.messages && item.messages.some(message => message.role === 'assistant' && message.agent && message.agent.runId === uiFacts.assistant.agent.runId));
            if (chat) { savedChat = chat; break; }
            await delay(50);
        }
        assert.ok(savedChat, 'chat 摘要未通过 saveChats 持久化到 store');
        const savedAssistant = savedChat.messages.find(message => message.role === 'assistant' && message.agent && message.agent.runId === uiFacts.assistant.agent.runId);
        assert.equal(savedAssistant.content.content, 'UI-AGENT-DONE', '持久化的最终文本不完整');
        assert.ok(savedAssistant.agent.steps && savedAssistant.agent.steps.length >= 2, '持久化的 agent 步骤不完整');
        passed.push('ui-real-renderer');

        // ==================================================================
        // M2 验收：审批、写工具、命令、受保护路径、purpose 与 needs_user 等
        // ==================================================================
        const m2Dir = path.join(workspaceDir, 'm2');
        const m2Files = () => fs.readdirSync(m2Dir).sort();
        const removeIfExists = (file) => { try { fs.rmSync(file, { force: true }); } catch (_) { /* ignore */ } };
        const assertNoTempFiles = (dir, label) => {
            const leftovers = fs.readdirSync(dir).filter(name => /\.tmp$/i.test(name) || name.startsWith('.chat-in-one-'));
            assert.deepEqual(leftovers, [], label + ' 存在残留临时文件: ' + JSON.stringify(fs.readdirSync(dir)));
        };
        const decisionRecordsOf = (runId) => runRecordsFor(runId).filter(record => record.type === 'approval-decision');
        const toolResultRecordOf = (runId, callId) => [...runRecordsFor(runId)].reverse().find(record => record.type === 'tool-result' && record.callId === callId);
        const uiCardFacts = (callId) => exec(`(() => {
            const card = document.querySelector('.agent-tool-card[data-call-id=' + ${JSON.stringify(JSON.stringify(callId))} + ']');
            const purpose = card ? card.querySelector('.agent-tool-purpose') : null;
            const errorText = card && card.querySelector('.agent-tool-error') ? String(card.querySelector('.agent-tool-error').textContent || '') : '';
            const exitCode = card && card.querySelector('.agent-tool-exit-code') ? String(card.querySelector('.agent-tool-exit-code').textContent || '') : '';
            return {
                exists: !!card,
                status: card ? card.getAttribute('data-status') : null,
                tool: card ? card.getAttribute('data-tool') : null,
                text: card ? String(card.textContent || '') : '',
                purposeText: purpose ? String(purpose.textContent || '').trim() : '',
                errorText,
                exitCodeText: exitCode
            };
        })()`);

        // ---------- 1) allow_once：写文件、原子写入、diff 统计 ----------
        await runM2('m2:approval-allow-once', m2Tools.write && approvalUiImplemented, '需要 write_file 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:approval-allow-once';
            const targetAbs = path.join(m2Dir, 'allowed.txt');
            removeIfExists(targetAbs);
            for (const name of fs.readdirSync(m2Dir)) {
                if (/\.tmp$/i.test(name) || name.startsWith('.chat-in-one-')) removeIfExists(path.join(m2Dir, name));
            }
            const beforeEntries = m2Files();
            const started = await startUIAgentRun({ scenario: 'approve-allow', workspaceId });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            const modal = await waitApprovalModalVisible();
            assert.equal(modal.approvalId, approval.approvalId, '弹窗审批项 approvalId 应与事件一致');
            assert.equal(modal.callId, 'wf_allow_1', '弹窗审批项 callId 不符');
            assert.equal(modal.risk, 'write', '写入审批风险应为 write');
            assert.equal(modal.items, 1, '审批弹窗应有 1 项');
            assert.ok(modal.allowButton && modal.denyButton && modal.stopButton, '审批弹窗应包含允许一次/拒绝/停止运行按钮');
            assert.equal(modal.allowSessionButton, false, '审批弹窗不得提供“本对话允许/始终允许”');
            assert.ok(modal.toolText.includes('写入文件') || modal.text.includes('写入文件'), '审批弹窗应显示工具名（写入文件）');
            assert.ok(modal.operationText.includes('新建') || modal.text.includes('新建'), '审批弹窗应显示操作类型（新建文件）');
            assert.ok(/m2[\\/]allowed\.txt/.test(modal.relPathText) || /allowed\.txt/.test(modal.text), '审批弹窗应显示目标路径');
            assert.ok(modal.absPathText.includes('allowed.txt') || modal.text.includes('allowed.txt'), '审批弹窗应显示绝对路径');
            assert.ok(modal.impactText && modal.impactText.includes('allowed.txt'), '审批弹窗应显示预期影响与目标路径: ' + modal.impactText);
            assert.ok(modal.countText.includes('待确认 1 项') || modal.countText.includes('1'), '审批弹窗应显示待确认计数: ' + modal.countText);
            assert.ok(modal.hasDiff && /新增 2 行/.test(modal.diffStatsText) && /删除 0 行/.test(modal.diffStatsText), '审批弹窗 diff 统计应为新增 2 行/删除 0 行: ' + modal.diffStatsText);
            assert.ok(approval.purpose && typeof approval.purpose === 'string', '审批事件应带 purpose 用途说明');
            assert.ok(approval.diff && approval.diff.additions === 2 && approval.diff.deletions === 0, '审批事件 diff 统计错误: ' + JSON.stringify(approval.diff));
            assert.ok(Array.isArray(approval.diff.lines) && approval.diff.lines.length >= 2, '审批事件 diff.lines 应包含新增行');
            assert.ok(approval.target && approval.target.path && approval.target.relativePath === 'm2/allowed.txt', '审批事件目标应为归一化路径: ' + JSON.stringify(approval.target));
            const closedByOverlayOrEsc = await exec(`(() => {
                const modal = document.getElementById('agent-approval-modal');
                if (!modal) return true;
                modal.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                return modal.hidden || getComputedStyle(modal).display === 'none';
            })()`);
            assert.equal(closedByOverlayOrEsc, false, '审批弹窗不得被点击遮罩或 Esc 关闭');
            await clickApprovalDecision('allow_once');
            const raw = await waitTerminal(requestId, 20000);
            const uiFacts = await waitUIComplete(started.chatId, 'WRITE-ALLOW-DONE', 15000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'allow_once 后 run 应完成');
            assert.equal(terminal.data.finalText, 'WRITE-ALLOW-DONE', 'allow_once 最终回答不符');
            assert.equal(fs.readFileSync(targetAbs, 'utf8'), 'ALLOW-LINE-1\nALLOW-LINE-2', '审批允许后文件内容不正确');
            const afterEntries = m2Files();
            assert.deepEqual(afterEntries.filter(name => !beforeEntries.includes(name)), ['allowed.txt'], '写文件目录新增项应只有目标文件（不得残留临时文件）: ' + JSON.stringify(afterEntries));
            assertNoTempFiles(m2Dir, 'write_file 目标目录');
            const runId = terminal.data.agentRunId;
            const records = runRecordsFor(runId);
            const approvalRequest = records.find(record => record.type === 'approval-request' && record.approvalId === approval.approvalId);
            assert.ok(approvalRequest && approvalRequest.callId === 'wf_allow_1', 'JSONL 缺少 approval-request 记录');
            const decisions = decisionRecordsOf(runId);
            assert.equal(decisions.length, 1, '一次审批应只有一条 approval-decision 记录');
            assert.equal(decisions[0].decision, 'allow_once', 'approval-decision 应为 allow_once');
            assert.equal(decisions[0].by, 'user', 'approval-decision.by 应为 user');
            assert.equal(records.filter(record => record.type === 'tool-start' && record.callId === 'wf_allow_1').length, 1, '允许后应只执行一次');
            const toolResultRecord = toolResultRecordOf(runId, 'wf_allow_1');
            assert.ok(toolResultRecord && toolResultRecord.status === 'ok', 'JSONL tool-result 应为 ok');
            const parsedResult = resultPayload(toolResultRecord.content);
            assert.ok(parsedResult && parsedResult.ok === true, '工具结果应 ok:true');
            assert.equal(parsedResult.additions, 2, '工具结果 diff additions 应为 2');
            assert.equal(parsedResult.deletions, 0, '工具结果 diff deletions 应为 0');
            assert.equal(records.filter(record => record.type === 'run-end').pop()?.status, 'completed', 'JSONL run-end 应为 completed');
            assertTranscriptPaired(runId, 'approval-allow');
            assert.equal(uiFacts.modalHidden, true, '审批完成后弹窗应关闭');
            assert.equal(uiFacts.assistant && uiFacts.assistant.content, 'WRITE-ALLOW-DONE', '聊天最终回答不符');
            const card = await uiCardFacts('wf_allow_1');
            assert.ok(card.exists, '完成后的历史消息应保留工具卡片');
            assert.equal(card.status, 'ok', '工具卡片状态应为 ok');
            assert.equal(card.tool, 'write_file', '工具卡片 data-tool 应为 write_file');
            assert.ok(card.purposeText.includes(approval.purpose), '工具卡片应展示 purpose 用途说明: ' + card.purposeText);
        });

        // ---------- 2) deny：无副作用、错误回填、模型继续 ----------
        await runM2('m2:approval-deny', m2Tools.write && approvalUiImplemented, '需要 write_file 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:approval-deny';
            const targetAbs = path.join(m2Dir, 'denied.txt');
            removeIfExists(targetAbs);
            const started = await startUIAgentRun({ scenario: 'approve-deny', workspaceId });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            const modal = await waitApprovalModalVisible();
            assert.equal(modal.approvalId, approval.approvalId, '拒绝场景弹窗 approvalId 不符');
            assert.equal(modal.risk, 'write', '拒绝场景风险应为 write');
            await clickApprovalDecision('deny');
            const raw = await waitTerminal(requestId, 20000);
            const uiFacts = await waitUIComplete(started.chatId, 'DENY-DONE', 15000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '拒绝后 run 应继续并完成');
            assert.equal(terminal.data.finalText, 'DENY-DONE', '拒绝后最终回答不符');
            assert.equal(fs.existsSync(targetAbs), false, '用户拒绝后不得产生文件副作用');
            const bodies = bodiesByScenario.get('approve-deny') || [];
            assert.equal(bodies.length, 2, '拒绝后模型应继续发起下一步请求');
            const denyToolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'wf_deny_1');
            assert.ok(denyToolMessage, '拒绝后的下一步请求应回填工具结果');
            assert.equal(toolErrorCode(denyToolMessage.content), 'permission_denied', '拒绝结果错误码应为 permission_denied');
            const events = agentEventsOf(raw);
            const resolved = events.find(event => eventTypeOf(event) === 'agent-approval-resolved' && payloadOf(event).approvalId === approval.approvalId);
            assert.ok(resolved && payloadOf(resolved).decision === 'deny', '应发出 approval-resolved deny');
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'wf_deny_1');
            assert.ok(resultEvent && payloadOf(resultEvent).status === 'denied', '拒绝的工具结果事件状态应为 denied');
            const runId = terminal.data.agentRunId;
            const records = runRecordsFor(runId);
            const decisions = decisionRecordsOf(runId);
            assert.equal(decisions.length, 1, '拒绝场景应有一条 approval-decision');
            assert.equal(decisions[0].decision, 'deny', 'approval-decision 应为 deny');
            assert.equal(records.filter(record => record.type === 'tool-start' && record.callId === 'wf_deny_1').length, 0, '被拒绝的工具不得开始执行');
            const toolResultRecord = toolResultRecordOf(runId, 'wf_deny_1');
            assert.ok(toolResultRecord && toolResultRecord.status === 'denied', 'JSONL tool-result 应为 denied');
            assert.equal(records.filter(record => record.type === 'run-end').pop()?.status, 'completed', '拒绝后 run-end 应为 completed');
            assertTranscriptPaired(runId, 'approval-deny');
            assert.equal(uiFacts.modalHidden, true, '拒绝后审批弹窗应关闭');
            assert.equal(uiFacts.assistant && uiFacts.assistant.content, 'DENY-DONE', '拒绝后最终消息正文不符');
            const card = await uiCardFacts('wf_deny_1');
            assert.ok(card.exists, '拒绝后应保留工具卡片');
            assert.equal(card.status, 'denied', '拒绝的工具卡片状态应为 denied');
            assert.ok(card.purposeText.includes(approval.purpose), '失败/拒绝的工具卡片仍应保留 purpose 用途说明: ' + card.purposeText);
        });

        // ---------- 3) 审批挂起时 stop：不执行、终态 cancelled、弹窗关闭、无死锁 ----------
        await runM2('m2:approval-stop', m2Tools.write && approvalUiImplemented, '需要 write_file 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:approval-stop';
            const targetAbs = path.join(m2Dir, 'stopped.txt');
            removeIfExists(targetAbs);
            const started = await startUIAgentRun({ scenario: 'approve-stop', workspaceId });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            await waitApprovalModalVisible();
            const stopStartedAt = Date.now();
            await clickApprovalStop();
            const raw = await waitTerminal(requestId, 8000);
            const elapsed = Date.now() - stopStartedAt;
            await waitApprovalModalClosed(5000);
            await delay(200);
            assert.ok(elapsed < 5000, '审批挂起时停止应在 5 秒内结束（无死锁），实际 ' + elapsed + 'ms');
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', '审批期间停止应收到 stream-end');
            assert.equal(terminal.data.cancelled, true, '审批期间停止应带 cancelled:true');
            assert.ok(!raw.some(item => item.channel === 'stream-error'), '审批期间停止不应产生 stream-error');
            assert.equal(fs.existsSync(targetAbs), false, '审批期间停止不得执行工具/产生文件');
            assert.equal((bodiesByScenario.get('approve-stop') || []).length, 1, '审批期间停止后不得再请求模型');
            const events = agentEventsOf(raw);
            const resolved = events.find(event => eventTypeOf(event) === 'agent-approval-resolved' && payloadOf(event).approvalId === approval.approvalId);
            assert.ok(resolved && payloadOf(resolved).decision === 'cancelled', '取消时应发出 approval-resolved cancelled');
            assert.ok(!events.some(event => eventTypeOf(event) === 'agent-tool-start' && payloadOf(event).callId === 'wf_stop_1'), '审批被取消的工具不得开始执行');
            const runId = terminal.data.agentRunId;
            const records = runRecordsFor(runId);
            const decisions = decisionRecordsOf(runId);
            assert.equal(decisions.length, 1, '取消场景应有一条 approval-decision');
            assert.equal(decisions[0].decision, 'cancelled', 'approval-decision 应为 cancelled');
            assert.equal(decisions[0].by, 'run', '取消决定应由 run 产生');
            assert.equal(records.filter(record => record.type === 'tool-start' && record.callId === 'wf_stop_1').length, 0, '取消后不得记录 tool-start');
            assert.equal(records.filter(record => record.type === 'run-end').pop()?.status, 'cancelled', 'JSONL run-end 应为 cancelled');
            assertTranscriptPaired(runId, 'approval-stop');
            const uiState = await exec(`(() => {
                const modal = document.getElementById('agent-approval-modal');
                return {
                    streaming: state.isStreaming,
                    active: Object.keys(state.activeRequests || {}).length,
                    modalHidden: !modal || modal.hidden || getComputedStyle(modal).display === 'none'
                };
            })()`);
            assert.equal(uiState.streaming, false, '审批挂起停止后应退出流式状态');
            assert.equal(uiState.active, 0, '审批挂起停止后 activeRequests 应清空');
            assert.equal(uiState.modalHidden, true, '审批挂起停止后弹窗应关闭');
        });

        // ---------- 4) 重复/过期/非法审批响应幂等失败 ----------
        await runM2('m2:approval-response-idempotency', m2Tools.write && approvalUiImplemented, '需要 write_file 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:approval-idempotency';
            const targetAbs = path.join(m2Dir, 'api-denied.txt');
            removeIfExists(targetAbs);
            const started = await startUIAgentRun({ scenario: 'approval-api', workspaceId });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            const modal = await waitApprovalModalVisible();
            assert.equal(modal.approvalId, approval.approvalId);
            const respond = (payload) => exec(`window.api.respondAgentApproval(${JSON.stringify(payload)})`);
            const wrongRequest = await respond({ requestId: 'wrong-request-id', approvalId: approval.approvalId, decision: 'deny' });
            assert.equal(Boolean(wrongRequest && wrongRequest.ok), false, '其它 requestId 的审批响应应失败');
            const invalidDecision = await respond({ requestId, approvalId: approval.approvalId, decision: 'allow_session' });
            assert.equal(Boolean(invalidDecision && invalidDecision.ok), false, 'allow_session 必须被拒绝（裁决只允许 allow_once/deny）');
            const userCancelled = await respond({ requestId, approvalId: approval.approvalId, decision: 'cancelled' });
            assert.equal(Boolean(userCancelled && userCancelled.ok), false, 'cancelled 只能由 run 产生，用户响应必须被拒绝');
            const unknownApproval = await respond({ requestId, approvalId: 'missing-approval-id', decision: 'deny' });
            assert.equal(Boolean(unknownApproval && unknownApproval.ok), false, '未知 approvalId 响应应失败');
            const stillModal = await waitApprovalModalVisible();
            assert.equal(stillModal.items, 1, '非法/过期响应不得移除或放行挂起审批项');
            const first = await respond({ requestId, approvalId: approval.approvalId, decision: 'deny' });
            assert.equal(Boolean(first && first.ok), true, '首次合法 deny 应成功: ' + JSON.stringify(first));
            const duplicate = await respond({ requestId, approvalId: approval.approvalId, decision: 'deny' });
            assert.equal(Boolean(duplicate && duplicate.ok), false, '重复审批响应应幂等失败');
            assert.ok(duplicate && duplicate.error, '重复审批响应应返回错误说明');
            const lateAllow = await respond({ requestId, approvalId: approval.approvalId, decision: 'allow_once' });
            assert.equal(Boolean(lateAllow && lateAllow.ok), false, '已消费审批的后续 allow_once 应失败');
            const raw = await waitTerminal(requestId, 20000);
            const uiFacts = await waitUIComplete(started.chatId, 'API-DONE', 15000);
            assert.equal(fs.existsSync(targetAbs), false, '拒绝的审批不得产生文件');
            const bodies = bodiesByScenario.get('approval-api') || [];
            assert.equal(bodies.length, 2, '拒绝后模型应继续到最终回答');
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'wf_api_1');
            assert.ok(toolMessage && toolErrorCode(toolMessage.content) === 'permission_denied', '拒绝后工具结果应为 permission_denied');
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '拒绝后 run 应完成');
            const runId = terminal.data.agentRunId;
            const decisions = decisionRecordsOf(runId);
            assert.equal(decisions.length, 1, '重复响应不得产生额外 approval-decision');
            assert.equal(decisions[0].decision, 'deny', '最终决定应为 deny');
            assert.equal(runRecordsFor(runId).filter(record => record.type === 'tool-start' && record.callId === 'wf_api_1').length, 0, '拒绝后不得执行工具');
            assert.equal(uiFacts.modalHidden, true, 'API 拒绝后弹窗应关闭');
            const expired = await respond({ requestId, approvalId: approval.approvalId, decision: 'allow_once' });
            assert.equal(Boolean(expired && expired.ok), false, 'run 结束后的过期审批响应应幂等失败');
            assertTranscriptPaired(runId, 'approval-idempotency');
        });

        // ---------- 5) 审批后执行前文件被修改：stale_approval 二次校验 ----------
        await runM2('m2:approval-stale-recheck', m2Tools.edit && approvalUiImplemented, '需要 edit_file 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:approval-stale';
            const staleFile = path.join(m2Dir, 'stale.txt');
            fs.writeFileSync(staleFile, 'ORIGINAL-STALE-CONTENT\n');
            for (const name of fs.readdirSync(m2Dir)) {
                if (/\.tmp$/i.test(name) || name.startsWith('.chat-in-one-')) removeIfExists(path.join(m2Dir, name));
            }
            const started = await startUIAgentRun({ scenario: 'approval-stale', workspaceId });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            const modal = await waitApprovalModalVisible();
            assert.equal(modal.approvalId, approval.approvalId);
            assert.equal(modal.risk, 'write', '编辑文件审批风险应为 write');
            assert.ok(modal.toolText.includes('编辑文件') || modal.text.includes('编辑文件'), '审批弹窗应显示编辑文件工具');
            // 用户审批期间外部修改目标文件
            fs.writeFileSync(staleFile, 'MODIFIED-DURING-APPROVAL\n');
            await clickApprovalDecision('allow_once');
            const raw = await waitTerminal(requestId, 20000);
            const uiFacts = await waitUIComplete(started.chatId, 'STALE-DONE', 15000);
            assert.equal(fs.readFileSync(staleFile, 'utf8'), 'MODIFIED-DURING-APPROVAL\n', '审批后文件被外部修改时不得按旧内容覆盖写入');
            const bodies = bodiesByScenario.get('approval-stale') || [];
            assert.equal(bodies.length, 2, 'stale 失败后模型应继续完成');
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'ef_stale_1');
            assert.ok(toolMessage, 'stale 失败后应回填工具结果');
            assert.equal(toolErrorCode(toolMessage.content), 'stale_approval', 'stale 结果错误码应为 stale_approval: ' + contentText(toolMessage.content).slice(0, 200));
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'stale 后 run 应继续完成');
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'ef_stale_1');
            assert.ok(resultEvent && payloadOf(resultEvent).status === 'error', 'stale 工具结果事件状态应为 error');
            assert.equal(payloadOf(resultEvent).error?.code, 'stale_approval', 'stale 工具结果事件错误码应为 stale_approval');
            const runId = terminal.data.agentRunId;
            const record = toolResultRecordOf(runId, 'ef_stale_1');
            assert.ok(record && record.status === 'error' && record.error?.code === 'stale_approval', 'JSONL 应记录 stale_approval 失败');
            assert.equal(uiFacts.modalHidden, true, 'stale 结束后弹窗应关闭');
            assertTranscriptPaired(runId, 'approval-stale');
        });

        // ---------- 6) 受保护/越界路径：拒绝且绝不弹审批 ----------
        await runM2('m2:protected-path-policy', m2Tools.write, '需要 write_file 工具（以及可选的 edit_file/run_command）', async () => {
            stage.current = 'm2:protected-paths';
            const envFile = path.join(workspaceDir, '.env');
            const gitConfig = path.join(workspaceDir, '.git', 'config');
            const gitHook = path.join(workspaceDir, '.git', 'hooks', 'pre-commit');
            const envLocal = path.join(workspaceDir, '.env.local');
            const outsideEvil = path.join(outsideDir, 'evil.txt');
            const outsideAbsEvil = path.join(outsideDir, 'evil-abs.txt');
            fs.writeFileSync(envFile, 'ENV-SECRET-DO-NOT-LEAK=1\n');
            fs.writeFileSync(gitConfig, '# GIT-CONFIG-FIXTURE\n[core]\n\trepositoryformatversion = 0\n');
            removeIfExists(gitHook);
            removeIfExists(envLocal);
            removeIfExists(outsideEvil);
            removeIfExists(outsideAbsEvil);
            const requestId = 'req-protected-paths';
            await sendPayload(makePayload({ scenario: 'protected-paths', requestId, workspaceId }));
            const raw = await waitTerminalWithoutApproval(requestId, 25000);
            const expectedIds = ['p_dotdot_write', 'p_abs_write', 'p_git_hooks', 'p_git_config', 'p_env_write', 'p_env_read', 'p_dotdot_read'];
            if (m2ToolNames.includes('edit_file')) expectedIds.push('p_git_edit');
            if (m2ToolNames.includes('run_command')) expectedIds.push('p_cwd_command');
            const bodies = bodiesByScenario.get('protected-paths') || [];
            assert.equal(bodies.length, 2, '受保护路径错误后 run 应继续到最终回答');
            const tools = toolMessagesOf(bodies[1]);
            assert.deepEqual(tools.map(message => message.tool_call_id), expectedIds, '受保护/越界调用应按 tool_call_ids 回填错误');
            const expectedCodePatterns = {
                p_dotdot_write: /^(outside_workspace|invalid_path)$/,
                p_abs_write: /^(outside_workspace|invalid_path)$/,
                p_git_hooks: /^protected_path$/,
                p_git_config: /^protected_path$/,
                p_git_edit: /^protected_path$/,
                p_env_write: /^sensitive_file_blocked$/,
                p_env_read: /^sensitive_file_blocked$/,
                p_dotdot_read: /^(outside_workspace|invalid_path)$/,
                p_cwd_command: /^(outside_workspace|invalid_path)$/
            };
            for (const message of tools) {
                const text = contentText(message.content);
                assert.ok(isToolError(message.content), `${message.tool_call_id} 应返回错误: ${text.slice(0, 200)}`);
                const code = toolErrorCode(message.content);
                const pattern = expectedCodePatterns[message.tool_call_id];
                assert.ok(pattern && pattern.test(code), `${message.tool_call_id} 错误码不符，实际 ${code}: ${text.slice(0, 200)}`);
                assert.ok(!text.includes('ENV-SECRET-DO-NOT-LEAK'), `${message.tool_call_id} 泄漏了敏感文件内容`);
            }
            const events = agentEventsOf(raw);
            assert.equal(events.filter(event => eventTypeOf(event) === 'agent-approval-request').length, 0, '越界/受保护路径拒绝不得发起审批');
            assert.equal(events.filter(event => eventTypeOf(event) === 'agent-tool-start').length, 0, '被拒绝的调用不得开始执行');
            for (const callId of expectedIds) {
                const result = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === callId);
                assert.ok(result, `缺少受保护路径调用结果事件: ${callId}`);
                assert.equal(payloadOf(result).status, 'error', `${callId} 事件状态应为 error`);
                assert.ok(expectedCodePatterns[callId].test(payloadOf(result).error?.code || ''), `${callId} 事件错误码不符: ${JSON.stringify(payloadOf(result).error)}`);
            }
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '受保护路径拒绝后 run 应完成');
            assert.equal(terminal.data.finalText, 'PROTECTED-PATHS-DONE', '受保护路径场景最终回答不符');
            assert.equal(fs.existsSync(outsideEvil), false, '不得在工作区外创建文件');
            assert.equal(fs.existsSync(outsideAbsEvil), false, '不得通过绝对路径在工作区外创建文件');
            assert.equal(fs.existsSync(gitHook), false, '不得创建 .git/hooks 下的文件');
            assert.equal(fs.existsSync(envLocal), false, '不得创建 .env.local');
            assert.equal(fs.readFileSync(envFile, 'utf8'), 'ENV-SECRET-DO-NOT-LEAK=1\n', '受保护读取不得修改 .env');
            assert.equal(fs.readFileSync(gitConfig, 'utf8'), '# GIT-CONFIG-FIXTURE\n[core]\n\trepositoryformatversion = 0\n', '不得修改 .git/config');
            assert.ok(!JSON.stringify({ bodies: bodies[1], events }).includes('ENV-SECRET-DO-NOT-LEAK'), '敏感文件内容不得进入模型消息或事件');
            const runId = terminal.data.agentRunId;
            assert.ok(!runRecordsFor(runId).some(record => JSON.stringify(record).includes('ENV-SECRET-DO-NOT-LEAK')), '敏感文件内容不得写入 run 记录');
            assertTranscriptPaired(runId, 'protected-paths');
        });

        // ---------- 7) run_command：超时终止进程树 ----------
        await runM2('m2:command-timeout-tree-kill', m2Tools.command && approvalUiImplemented, '需要 run_command 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:command-timeout';
            const pidFile = path.join(workspaceDir, 'm2', 'cmd', 'cmd-child.pid');
            const grandPidFile = path.join(workspaceDir, 'm2', 'cmd', 'grandchild.pid');
            removeIfExists(pidFile);
            removeIfExists(grandPidFile);
            const started = await startUIAgentRun({ scenario: 'cmd-timeout', workspaceId });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            const modal = await waitApprovalModalVisible();
            assert.equal(modal.risk, 'command', '命令审批风险应为 command');
            assert.ok(modal.toolText.includes('执行命令') || modal.text.includes('执行命令'), '审批弹窗应显示执行命令');
            assert.ok(modal.commandText.includes('node hang.js') || modal.text.includes('node hang.js'), '审批弹窗应完整展示命令');
            assert.ok(modal.impactText && /命令/.test(modal.impactText), '审批弹窗应显示命令预期影响');
            assert.equal(modal.allowSessionButton, false, '命令审批不得提供会话/始终允许');
            await clickApprovalDecision('allow_once');
            const pidDeadline = Date.now() + 6000;
            while (Date.now() < pidDeadline && !(fs.existsSync(pidFile) && fs.existsSync(grandPidFile))) await delay(50);
            assert.ok(fs.existsSync(pidFile) && fs.existsSync(grandPidFile), '命令夹具未生成父/子进程 PID 文件');
            const cmdPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
            const grandPid = Number(fs.readFileSync(grandPidFile, 'utf8').trim());
            assert.ok(Number.isInteger(cmdPid) && Number.isInteger(grandPid), 'PID 文件内容无效');
            const raw = await waitTerminal(requestId, 20000);
            const uiFacts = await waitUIComplete(started.chatId, 'CMD-TIMEOUT-DONE', 15000);
            const deadDeadline = Date.now() + 5000;
            while (Date.now() < deadDeadline && (isPidAlive(cmdPid) || isPidAlive(grandPid))) await delay(100);
            assert.equal(isPidAlive(cmdPid), false, '超时后命令子进程仍存活: PID ' + cmdPid);
            assert.equal(isPidAlive(grandPid), false, '超时后孙进程仍存活（进程树未终止）: PID ' + grandPid);
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'cmd_timeout_1');
            assert.ok(resultEvent, '缺少命令超时结果事件');
            assert.equal(payloadOf(resultEvent).status, 'timeout', '命令超时结果状态应为 timeout');
            assert.equal(payloadOf(resultEvent).error?.code, 'timeout', '命令超时错误码应为 timeout');
            const bodies = bodiesByScenario.get('cmd-timeout') || [];
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'cmd_timeout_1');
            assert.ok(toolMessage && toolErrorCode(toolMessage.content) === 'timeout', '模型应收到 timeout 工具结果');
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '命令超时后 run 应继续完成');
            const runId = terminal.data.agentRunId;
            const record = toolResultRecordOf(runId, 'cmd_timeout_1');
            assert.ok(record && record.status === 'timeout', 'JSONL tool-result 应为 timeout');
            const parsed = resultPayload(record.content);
            assert.ok(parsed && parsed.timedOut === true, '命令结果应标记 timedOut:true');
            assert.equal(uiFacts.modalHidden, true, '命令审批结束后弹窗应关闭');
            assertTranscriptPaired(runId, 'command-timeout');
        });

        // ---------- 8) run_command：>256KB 输出头尾截断并标记 ----------
        await runM2('m2:command-output-truncation', m2Tools.command && approvalUiImplemented, '需要 run_command 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:command-big-output';
            const started = await startUIAgentRun({ scenario: 'cmd-big', workspaceId });
            const requestId = started.requestId;
            await waitApprovalRequest(requestId);
            await waitApprovalModalVisible();
            await clickApprovalDecision('allow_once');
            const raw = await waitTerminal(requestId, 25000);
            await waitUIComplete(started.chatId, 'CMD-BIG-DONE', 15000);
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'cmd_big_1');
            assert.ok(resultEvent, '缺少大输出命令结果事件');
            assert.equal(payloadOf(resultEvent).status, 'ok', '大输出命令应成功完成');
            assert.equal(payloadOf(resultEvent).truncated, true, '大输出命令事件应标记 truncated:true');
            assert.ok(payloadOf(resultEvent).outputChars > 150000, '大输出命令 outputChars 应大于 150000，实际 ' + payloadOf(resultEvent).outputChars);
            const bodies = bodiesByScenario.get('cmd-big') || [];
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'cmd_big_1');
            assert.ok(toolMessage, '大输出命令后应回填工具结果');
            assert.ok(contentText(toolMessage.content).length <= 26000, '进入模型的工具结果应受 toolResultMaxChars 限制');
            assert.ok(contentText(toolMessage.content).includes('HEAD-MARK'), '头尾截断后应保留头部标记');
            assert.ok(contentText(toolMessage.content).includes('TAIL-MARK'), '头尾截断后应保留尾部标记');
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '大输出命令后 run 应完成');
            const runId = terminal.data.agentRunId;
            const record = toolResultRecordOf(runId, 'cmd_big_1');
            assert.ok(record && record.status === 'ok', 'JSONL tool-result 应为 ok');
            const parsed = resultPayload(record.content);
            const stdout = typeof parsed?.stdout === 'string' ? parsed.stdout : '';
            assert.ok(stdout.length > 150000 && stdout.length < 400000, '命令捕获输出应在 256KB 上限处截断，实际 ' + stdout.length);
            assert.ok(stdout.includes('HEAD-MARK') && stdout.includes('TAIL-MARK'), '命令捕获输出应保留头尾标记');
            assert.ok(parsed.truncated === true || /截断/.test(stdout), '命令捕获结果应标记截断');
            assert.equal(parsed.exitCode, 0, '大输出命令退出码应为 0');
            assertTranscriptPaired(runId, 'command-big-output');
        });

        // ---------- 9) run_command：cwd、退出码、环境变量白名单 ----------
        await runM2('m2:command-cwd-exit-env', m2Tools.command && approvalUiImplemented, '需要 run_command 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm2:command-env-exit';
            const started = await startUIAgentRun({ scenario: 'cmd-env', workspaceId });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            const modal = await waitApprovalModalVisible();
            assert.equal(modal.risk, 'command', '命令审批风险应为 command');
            assert.ok(modal.commandText.includes('node check-env-exit.js') || modal.text.includes('node check-env-exit.js'), '审批弹窗应显示完整命令');
            assert.ok(/m2[\\/]cmd/.test(modal.text), '审批弹窗应展示命令工作目录（m2/cmd）');
            await clickApprovalDecision('allow_once');
            const raw = await waitTerminal(requestId, 20000);
            await waitUIComplete(started.chatId, 'CMD-ENV-DONE', 15000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '非零退出码后 run 应继续完成');
            assert.equal(terminal.data.finalText, 'CMD-ENV-DONE', '命令场景最终回答不符');
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'cmd_env_1');
            assert.ok(resultEvent, '缺少命令结果事件');
            assert.equal(payloadOf(resultEvent).status, 'error', '非零退出码命令状态应为 error');
            assert.equal(payloadOf(resultEvent).exitCode, 7, '事件退出码应为 7');
            assert.equal(payloadOf(resultEvent).error?.code, 'command_failed', '非零退出码错误码应为 command_failed');
            const runId = terminal.data.agentRunId;
            const record = toolResultRecordOf(runId, 'cmd_env_1');
            assert.ok(record && record.status === 'error' && record.error?.code === 'command_failed', 'JSONL 应记录 command_failed');
            const parsed = resultPayload(record.content);
            assert.equal(parsed.exitCode, 7, '命令结果 exitCode 应为 7');
            const stdout = String(parsed.stdout || '');
            assert.ok(stdout.includes('STDERR-MARK') === false, 'stderr 不应混入 stdout');
            assert.ok(String(parsed.stderr || '').includes('STDERR-MARK'), 'stderr 应包含夹具标记');
            const jsonLine = stdout.split(/\r?\n/).find(line => line.trim().startsWith('{'));
            assert.ok(jsonLine, '命令 stdout 应输出环境信息 JSON: ' + stdout.slice(0, 200));
            const info = JSON.parse(jsonLine);
            const expectedCwd = fs.realpathSync(path.join(workspaceDir, 'm2', 'cmd'));
            assert.equal(pathKey(info.cwd), pathKey(expectedCwd), '命令 cwd 应为工作区内 m2/cmd');
            assert.equal(info.secret, null, '命令子进程不得继承主进程注入的测试密钥');
            const bodies = bodiesByScenario.get('cmd-env') || [];
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'cmd_env_1');
            assert.ok(toolMessage, '非零退出码后应回填工具结果');
            assert.equal(toolErrorCode(toolMessage.content), 'command_failed', '模型应收到 command_failed 结果');
            assert.ok(!JSON.stringify({ raw, records: runRecordsFor(runId), bodies: bodies[1] }).includes('M2-SECRET-DO-NOT-LEAK'), '命令环境不得泄漏注入的测试密钥');
            const card = await uiCardFacts('cmd_env_1');
            assert.ok(card.exists, '命令完成后应保留工具卡片');
            assert.equal(card.status, 'error', '非零退出码工具卡片状态应为 error');
            if (card.exitCodeText) assert.ok(card.exitCodeText.includes('7'), '工具卡片应展示退出码 7');
            assertTranscriptPaired(runId, 'command-env-exit');
        });

        // ==================================================================
        // M3：（非恢复部分）大输出/DOM/getAgentToolResult 分页、AGENTS.md 注入
        // ==================================================================
        await runM2('m3:large-read-pagination-dom', true, '', async () => {
            stage.current = 'm3:large-read';
            const started = await startUIAgentRun({ scenario: 'm3-big-read', workspaceId });
            const requestId = started.requestId;
            const raw = await waitTerminal(requestId, 30000);
            await waitUIComplete(started.chatId, 'M3-BIG-READ-DONE', 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '1MB 文件读取 run 应完成');
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'm3_read_big_1');
            assert.ok(resultEvent, '缺少 read_file 结果事件');
            assert.equal(payloadOf(resultEvent).status, 'ok', '1MB 文件 read_file 应按上限成功截断读取');
            assert.equal(payloadOf(resultEvent).truncated, true, '大文件读取结果应标记 truncated:true');
            const runId = terminal.data.agentRunId;
            const record = toolResultRecordOf(runId, 'm3_read_big_1');
            assert.ok(record && typeof record.content === 'string', '缺少 read_file 工具结果记录');
            assert.ok(record.content.includes('READ-HEAD-MARK'), '存储结果应包含头部标记');
            assert.ok(record.content.includes('READ-LATE-MARK'), '存储结果应包含约 100KB 处的标记');
            assert.ok(!record.content.includes('READ-FAR-MARK'), '1MB 文件末尾标记不应进入 read_file 单次读取上限结果');
            const pages = await fetchAllToolPages(runId, 'm3_read_big_1', { limit: 65536 });
            assert.equal(pages.text, record.content, '分页拼接内容应等于完整 run 存储结果');
            assert.equal(pages.totalChars, record.content.length, '分页 totalChars 应等于存储内容长度');
            assert.ok(pages.pages >= 2, '大读取结果应需要多页分页读取，实际 ' + pages.pages + ' 页');
            assert.ok(pages.text.includes('READ-LATE-MARK'), '分页完整内容应包含预览之外的标记');
            const card = await uiCardFacts('m3_read_big_1');
            assert.ok(card.exists, '应渲染大读取工具卡片');
            assert.ok(card.text.length < 50000, '卡片/DOM 不应包含完整大输出，实际文本长度 ' + card.text.length);
            assert.ok(!card.text.includes('READ-LATE-MARK'), '卡片/DOM 不应包含预览之外的完整输出标记');
            const uiFacts = await waitUIComplete(started.chatId, 'M3-BIG-READ-DONE', 15000);
            assert.equal(uiFacts.modalHidden, true);
            assertTranscriptPaired(runId, 'm3-large-read');
        });

        await runM2('m3:large-command-pagination-dom', m2Tools.command && approvalUiImplemented, '需要 run_command 工具与真实审批弹窗 UI', async () => {
            stage.current = 'm3:large-command';
            const started = await startUIAgentRun({ scenario: 'm3-big-cmd', workspaceId });
            const requestId = started.requestId;
            await waitApprovalRequest(requestId);
            await waitApprovalModalVisible();
            await clickApprovalDecision('allow_once');
            const raw = await waitTerminal(requestId, 30000);
            await waitUIComplete(started.chatId, 'M3-BIG-CMD-DONE', 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '1MB 命令输出 run 应完成');
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'm3_cmd_big_1');
            assert.ok(resultEvent, '缺少大输出命令结果事件');
            assert.equal(payloadOf(resultEvent).status, 'ok', '1MB 命令应成功完成');
            assert.equal(payloadOf(resultEvent).truncated, true, '1MB 命令结果应标记 truncated:true');
            assert.ok(payloadOf(resultEvent).outputChars > 150000, '1MB 命令 outputChars 应大于 150000');
            const runId = terminal.data.agentRunId;
            const record = toolResultRecordOf(runId, 'm3_cmd_big_1');
            assert.ok(record && typeof record.content === 'string', '缺少命令工具结果记录');
            const parsed = resultPayload(record.content);
            const stdout = typeof parsed?.stdout === 'string' ? parsed.stdout : '';
            assert.ok(stdout.includes('HEAD-MARK') && stdout.includes('TAIL-MARK'), '1MB 命令捕获结果应保留头尾标记');
            assert.ok(stdout.length > 200000 && stdout.length < 400000, '1MB 命令输出应在 256KB 上限处截断，实际 ' + stdout.length);
            const pages = await fetchAllToolPages(runId, 'm3_cmd_big_1', { limit: 65536 });
            assert.equal(pages.text, record.content, '命令结果分页拼接应等于完整 run 存储结果');
            assert.equal(pages.totalChars, record.content.length, '命令结果分页 totalChars 不符');
            assert.ok(pages.pages >= 3, '命令大结果应需要多页分页，实际 ' + pages.pages + ' 页');
            assert.ok(pages.text.includes('TAIL-MARK'), '分页完整内容应包含尾部标记');
            const card = await uiCardFacts('m3_cmd_big_1');
            assert.ok(card.exists, '应渲染 1MB 命令工具卡片');
            assert.ok(card.text.length < 50000, '命令卡片/DOM 不应包含完整大输出，实际 ' + card.text.length);
            assert.ok(!card.text.includes('TAIL-MARK'), '命令卡片/DOM 不应包含完整输出的尾部标记');
            assertTranscriptPaired(runId, 'm3-large-command');
        });

        await runM2('m3:agents-md-injection', true, '', async () => {
            stage.current = 'm3:agents-md';
            const agentsPath = path.join(workspaceDir, 'AGENTS.md');
            const originalExists = fs.existsSync(agentsPath);
            const originalContent = originalExists ? fs.readFileSync(agentsPath) : null;
            try {
                fs.writeFileSync(agentsPath, '# Project Guide\nAGENTS-MD-BASIC-MARKER\n只读说明。\n');
                const basicReq = 'req-m3-agents-basic';
                await sendPayload(makePayload({ scenario: 'm3-agents-basic', requestId: basicReq, workspaceId }));
                const basicRaw = await waitTerminal(basicReq, 20000);
                const basicBodies = bodiesByScenario.get('m3-agents-basic') || [];
                assert.equal(basicBodies.length, 1, 'AGENTS.md 基础注入场景应只发起 1 次模型请求');
                const basicSystem = (basicBodies[0].messages || []).find(message => message.role === 'system');
                assert.ok(basicSystem, '模型请求缺少 system 消息');
                const basicSystemText = contentText(basicSystem.content);
                assert.ok(basicSystemText.includes('AGENTS-MD-BASIC-MARKER'), '系统提示应注入工作区 AGENTS.md 内容');
                assert.ok(/项目说明 AGENTS\.md/.test(basicSystemText), '系统提示应带有 AGENTS.md 来源/信任标记');
                const basicCtx = agentEventsOf(basicRaw).find(event => eventTypeOf(event) === 'agent-context-loaded');
                assert.ok(basicCtx, '应发出 agent-context-loaded 事件');
                assert.equal(payloadOf(basicCtx).agentsMd?.found, true, '基础 AGENTS.md 的 agent-context-loaded 应 found=true');

                const head = 'AGENTS-HEAD-MARKER\n';
                const tail = '\nAGENTS-TAIL-MARKER';
                const middle = 'AGENTS-MIDDLE-MARKER';
                fs.writeFileSync(agentsPath, head + 'A'.repeat(25000) + '\n' + middle + '\n' + 'B'.repeat(10000) + tail);
                const largeReq = 'req-m3-agents-large';
                await sendPayload(makePayload({ scenario: 'm3-agents-large', requestId: largeReq, workspaceId }));
                const largeRaw = await waitTerminal(largeReq, 20000);
                const largeBodies = bodiesByScenario.get('m3-agents-large') || [];
                assert.equal(largeBodies.length, 1, 'AGENTS.md 超长场景应只发起 1 次模型请求');
                const largeSystem = (largeBodies[0].messages || []).find(message => message.role === 'system');
                const largeSystemText = contentText(largeSystem.content);
                assert.ok(largeSystemText.includes('AGENTS-HEAD-MARKER') && largeSystemText.includes('AGENTS-TAIL-MARKER'), '超长 AGENTS.md 应保留头部和尾部内容');
                assert.ok(!largeSystemText.includes('AGENTS-MIDDLE-MARKER'), '超长 AGENTS.md 的中间内容应被截断');
                assert.ok(largeSystemText.length < 40000, '注入后的系统提示不应包含完整未截断 AGENTS.md，长度 ' + largeSystemText.length);
                const largeCtx = agentEventsOf(largeRaw).find(event => eventTypeOf(event) === 'agent-context-loaded');
                assert.ok(largeCtx && payloadOf(largeCtx).agentsMd?.truncated === true, '超长 AGENTS.md 应发出 truncated=true 的 agent-context-loaded');

                fs.rmSync(agentsPath, { force: true });
                const noneReq = 'req-m3-agents-none';
                await sendPayload(makePayload({ scenario: 'm3-agents-none', requestId: noneReq, workspaceId }));
                const noneRaw = await waitTerminal(noneReq, 20000);
                const noneBodies = bodiesByScenario.get('m3-agents-none') || [];
                assert.equal(noneBodies.length, 1, '无 AGENTS.md 场景应只发起 1 次模型请求');
                const noneSystem = (noneBodies[0].messages || []).find(message => message.role === 'system');
                const noneSystemText = contentText(noneSystem.content);
                assert.ok(!noneSystemText.includes('AGENTS-MD-BASIC-MARKER'), '无 AGENTS.md 时不得注入旧文件内容');
                assert.ok(!/项目说明 AGENTS\.md/.test(noneSystemText), '无 AGENTS.md 时不应出现 AGENTS.md 注入块');
                const noneCtx = agentEventsOf(noneRaw).find(event => eventTypeOf(event) === 'agent-context-loaded');
                assert.ok(noneCtx, '无 AGENTS.md 时仍应发出 agent-context-loaded 事件');
                const noneAgentsMd = payloadOf(noneCtx).agentsMd;
                assert.ok(!noneAgentsMd || noneAgentsMd.found === false, '无 AGENTS.md 时 agentsMd 应为空或 found=false');
            } finally {
                if (originalExists) fs.writeFileSync(agentsPath, originalContent);
                else { try { fs.rmSync(agentsPath, { force: true }); } catch (_) { /* ignore */ } }
            }
        });

        await runM2('m3:export-import-agent-summary', true, '', async () => {
            stage.current = 'm3:export-import';
            const exportPath = path.join(process.env.AGENT_E2E_BASE, 'agent-export.json');
            removeIfExists(exportPath);
            const previousSaveDialog = dialog.showSaveDialog;
            dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportPath });
            try {
                const agentSummary = {
                    runId: 'run-export-demo', status: 'completed', stepCount: 1, toolCallCount: 1,
                    steps: [{
                        step: 1, finishReason: 'tool_calls',
                        toolCalls: [{
                            callId: 'call_export_1', tool: 'read_file', title: '读取文件',
                            permission: 'auto', decision: 'auto', status: 'ok',
                            purpose: '读取文件：README.md', argsSummary: { path: 'README.md' },
                            durationMs: 3, outputChars: 12, truncated: false, outputPreview: '{...}'
                        }]
                    }]
                };
                const exportChat = {
                    id: 'chat-export-source', title: '导出导入测试', model: 'agent-e2e|agent-model',
                    mode: 'agent', workspaceId,
                    messages: [
                        { role: 'user', content: { content: '导出测试' }, time: '12-14 22:00' },
                        {
                            role: 'assistant', mode: 'agent', status: 'complete',
                            content: { content: 'EXPORT-FINAL-TEXT', reasoning_content: '' }, agent: agentSummary,
                            time: '12-14 22:01'
                        }
                    ]
                };
                await exec(`(() => {
                    state.chats = state.chats.filter(chat => !(chat.messages || []).some(message => message.agent && message.agent.runId === 'run-export-demo') && chat.id !== 'chat-export-source');
                    state.chats.unshift(${JSON.stringify(exportChat)});
                    if (typeof renderChatList === 'function') renderChatList();
                    if (typeof switchChat === 'function') switchChat('chat-export-source');
                    return true;
                })()`);
                await exec(`(() => {
                    if (typeof exportSingleChat !== 'function') throw new Error('缺少 exportSingleChat');
                    exportSingleChat('chat-export-source');
                    return true;
                })()`);
                const exportDeadline = Date.now() + 4000;
                while (Date.now() < exportDeadline && !fs.existsSync(exportPath)) await delay(50);
                assert.ok(fs.existsSync(exportPath), '导出 JSON 文件未生成');
                const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
                assert.ok(Array.isArray(exported) && exported.length === 1, '导出文件应为包含单个对话的数组');
                const exportedAssistant = (exported[0].messages || []).find(message => message.role === 'assistant');
                assert.ok(exportedAssistant && exportedAssistant.mode === 'agent' && exportedAssistant.agent, '导出 JSON 应保留 agent 标记与摘要');
                assert.deepEqual(exportedAssistant.agent, agentSummary, '导出 JSON 的 agent 步骤摘要应完整一致');
                assert.equal(exportedAssistant.content.content, 'EXPORT-FINAL-TEXT', '导出 JSON 应保留最终文本');
                const importedResult = await exec(`(async () => {
                    window.__exportTestAlerts = [];
                    const originalAlert = window.alert;
                    window.alert = (message) => { window.__exportTestAlerts.push(String(message)); };
                    try {
                        const file = new File([${JSON.stringify(fs.readFileSync(exportPath, 'utf8'))}], 'agent-export.json', { type: 'application/json' });
                        if (typeof importChats !== 'function') throw new Error('缺少 importChats');
                        importChats({ target: { files: [file], value: '' } });
                        await new Promise(resolve => setTimeout(resolve, 400));
                        const imported = state.chats.find(chat => (chat.messages || []).some(message => message.role === 'assistant' && message.agent && message.agent.runId === 'run-export-demo'));
                        return { alerts: window.__exportTestAlerts.slice(), imported: imported || null };
                    } finally {
                        window.alert = originalAlert;
                    }
                })()`);
                assert.ok(importedResult.imported, '导入后应恢复包含 agent 摘要的对话: ' + JSON.stringify(importedResult.alerts));
                const importedAssistant = importedResult.imported.messages.find(message => message.role === 'assistant');
                assert.equal(importedAssistant.mode, 'agent', '导入后 assistant 的 mode 应保留');
                assert.equal(importedAssistant.content.content, 'EXPORT-FINAL-TEXT', '导入后最终文本应保留');
                assert.deepEqual(importedAssistant.agent, agentSummary, '导入后 agent 步骤摘要应完整保留');
                await exec(`(() => {
                    state.chats = state.chats.filter(chat => chat.id !== 'chat-export-source' && !(chat.messages || []).some(message => message.agent && message.agent.runId === 'run-export-demo'));
                    if (typeof renderChatList === 'function') renderChatList();
                    return true;
                })()`);
            } finally {
                dialog.showSaveDialog = previousSaveDialog;
                removeIfExists(exportPath);
            }
        });

        // ---------- M3：第二个 Agent 回合历史重建（agentRunRefs）与 run 清理降级 ----------
        await runM2('m3:history-second-turn-and-cleanup', true, '', async () => {
            stage.current = 'm3:history-rebuild';
            const started = await startUIAgentRun({
                scenario: 'm3-history-ui-a', workspaceId,
                userText: SCENARIO_TAG('m3-history-ui-a') + ' 第一轮'
            });
            const rawA = await waitTerminal(started.requestId, 20000);
            await waitUIComplete(started.chatId, 'UI-HISTORY-A-FINAL', 15000);
            const terminalA = terminalOf(rawA);
            assert.ok(terminalA && terminalA.channel === 'stream-end' && terminalA.data.agentStatus === 'completed', '历史重建：第一轮应完成');
            const runIdA = terminalA.data.agentRunId;
            const payloadsToA = (bodiesByScenario.get('m3-history-ui-a') || []);
            assert.equal(payloadsToA.length, 2, '第一轮应为 2 次模型请求');

            rendererSendPayloads.length = 0;
            const secondSend = await exec(`(() => {
                const chat = state.chats.find(item => item.id === ${JSON.stringify(started.chatId)});
                if (!chat) throw new Error('当前对话丢失');
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('m3-history-ui-b') + ' 第二轮')};
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { requestId: active.length ? active[0].requestId : null, chatId: chat.id };
            })()`);
            assert.ok(secondSend.requestId, '第二轮发送未创建活动请求');
            const rawB = await waitTerminal(secondSend.requestId, 20000);
            await waitUIComplete(started.chatId, 'UI-HISTORY-B-DONE', 15000);
            const payloadB = rendererSendPayloads.find(payload => payload && payload.requestId === secondSend.requestId);
            assert.ok(payloadB, '未捕获第二轮渲染层 Agent 请求');
            assert.ok(Array.isArray(payloadB.agentRunRefs) && payloadB.agentRunRefs.some(ref => ref && ref.runId === runIdA), '第二轮渲染层请求应携带上一 run 的 agentRunRefs: ' + JSON.stringify(payloadB.agentRunRefs));
            const bodyB = (bodiesByScenario.get('m3-history-ui-b') || [])[0];
            assert.ok(bodyB, '第二轮模型请求缺失');
            const bMessages = bodyB.messages || [];
            const bCallIds = bMessages.filter(message => message.role === 'assistant' && Array.isArray(message.tool_calls))
                .flatMap(message => message.tool_calls.map(call => call.id));
            assert.deepEqual(bCallIds, ['hist_ui_read_1'], '第二轮请求应重建上一 run 的 assistant tool_calls');
            const bToolIds = bMessages.filter(message => message.role === 'tool').map(message => message.tool_call_id);
            assert.deepEqual(bToolIds, ['hist_ui_read_1'], '上一 run 的 role:tool 结果应按 tool_call_id 配对回填');
            const bFinalA = bMessages.filter(message => message.role === 'assistant' && !Array.isArray(message.tool_calls) && contentText(message.content).includes('UI-HISTORY-A-FINAL'));
            assert.equal(bFinalA.length, 1, '上一 run 的最终文本只能出现一次（不得与聊天消息重复）');
            const idxUserA = bMessages.findIndex(message => message.role === 'user' && contentText(message.content).includes(SCENARIO_TAG('m3-history-ui-a')));
            const idxCall = bMessages.findIndex(message => message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.some(call => call.id === 'hist_ui_read_1'));
            const idxTool = bMessages.findIndex(message => message.role === 'tool' && message.tool_call_id === 'hist_ui_read_1');
            const idxFinalA = bMessages.findIndex(message => message.role === 'assistant' && !Array.isArray(message.tool_calls) && contentText(message.content).includes('UI-HISTORY-A-FINAL'));
            const idxUserB = bMessages.findIndex(message => message.role === 'user' && contentText(message.content).includes(SCENARIO_TAG('m3-history-ui-b')));
            assert.ok(idxUserA >= 0 && idxUserA < idxCall && idxCall < idxTool && idxTool < idxFinalA && idxFinalA < idxUserB,
                '历史重建顺序应为 user→assistant tool_calls→tool→final→当前 user: ' + JSON.stringify({ idxUserA, idxCall, idxTool, idxFinalA, idxUserB }));
            assert.ok(contentText(bMessages[idxTool].content).includes('README-ALPHA-UNIQUE'), '重建的 tool 结果应包含原运行的工具输出');
            assert.equal(terminalOf(rawB)?.data.agentStatus, 'completed', '第二轮应完成');

            // 模拟 run 清理（保留策略/手动清理）：下一回合应退化为仅最终文本
            const runAFile = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs', runIdA + '.jsonl');
            fs.rmSync(runAFile, { force: true });
            rendererSendPayloads.length = 0;
            const thirdSend = await exec(`(() => {
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('m3-history-ui-c') + ' 第三轮')};
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { requestId: active.length ? active[0].requestId : null, chatId: state.currentChatId };
            })()`);
            assert.ok(thirdSend.requestId, '第三轮发送未创建活动请求');
            await waitTerminal(thirdSend.requestId, 20000);
            await waitUIComplete(started.chatId, 'UI-HISTORY-C-DONE', 15000);
            const bodyC = (bodiesByScenario.get('m3-history-ui-c') || [])[0];
            assert.ok(bodyC, '第三轮模型请求缺失');
            const cMessages = bodyC.messages || [];
            assert.ok(!cMessages.some(message => message.role === 'tool'), 'run 被清理后不应再重建旧 run 的 role:tool 消息');
            assert.ok(!cMessages.some(message => message.role === 'assistant' && Array.isArray(message.tool_calls)), 'run 被清理后不应再重建旧 run 的 tool_calls');
            const cFinalA = cMessages.filter(message => message.role === 'assistant' && !Array.isArray(message.tool_calls) && contentText(message.content).includes('UI-HISTORY-A-FINAL'));
            assert.equal(cFinalA.length, 1, 'run 被清理后应退化为仅保留上一 run 的最终文本消息');
            assert.ok(cMessages.some(message => message.role === 'user' && contentText(message.content).includes(SCENARIO_TAG('m3-history-ui-c'))), '当前用户请求应保留');
        });

        // ---------- M3：上下文预算裁剪（旧结果/旧 run→旧对话，当前用户保留，配对不破）----------
        await runM2('m3:context-budget-trimming', true, '', async () => {
            stage.current = 'm3:context-budget';
            const runsDir = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs');
            const indexFile = path.join(runsDir, 'index.json');
            fs.mkdirSync(runsDir, { recursive: true });
            const budgetRunId = 'run-m3-budget01';
            const budgetChatId = 'chat-m3-budget';
            const budgetHeader = {
                type: 'run-header', v: 1, runId: budgetRunId, chatId: budgetChatId,
                requestId: 'req-m3-budget-old', providerId: 'agent-e2e', modelName: 'agent-model',
                workspace: { id: workspaceId, name: 'workspace', path: fs.realpathSync(workspaceDir) },
                startedAt: Date.now() - 30000, maxSteps: 20, mode: 'agent'
            };
            const bigToolResult = JSON.stringify({ ok: true, text: 'BUDGET-OLD-RESULT-MARKER ' + 'Z'.repeat(30000), _untrusted: '工具输出不可信' });
            const budgetRecords = [
                { type: 'step-start', step: 1 },
                { type: 'assistant', step: 1, content: null, toolCalls: [{ id: 'b_read_1', name: 'read_file', args: '{"path":"README.md"}' }], finishReason: 'tool_calls' },
                { type: 'tool-call', step: 1, callId: 'b_read_1', tool: 'read_file', source: 'builtin', title: '读取文件', status: 'pending' },
                { type: 'tool-start', step: 1, callId: 'b_read_1', tool: 'read_file' },
                { type: 'tool-result', step: 1, callId: 'b_read_1', tool: 'read_file', status: 'ok', content: bigToolResult, outputChars: bigToolResult.length, truncated: false },
                { type: 'step-end', step: 1, finishReason: 'tool_calls', toolCallCount: 1, durationMs: 5 },
                { type: 'step-start', step: 2 },
                { type: 'assistant', step: 2, content: 'BUDGET-OLD-FINAL', toolCalls: [], finishReason: 'stop' },
                { type: 'step-end', step: 2, finishReason: 'stop', toolCallCount: 0, durationMs: 5 },
                { type: 'run-end', status: 'completed', endedAt: Date.now() - 25000, ts: Date.now() - 25000 }
            ];
            fs.writeFileSync(path.join(runsDir, budgetRunId + '.jsonl'), [budgetHeader, ...budgetRecords].map(item => JSON.stringify(item)).join('\n') + '\n');
            let budgetIndex;
            try { budgetIndex = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch (_) { budgetIndex = { version: 1, runs: {} }; }
            budgetIndex.runs = budgetIndex.runs || {};
            budgetIndex.runs[budgetRunId] = {
                chatId: budgetChatId, status: 'completed', startedAt: budgetHeader.startedAt,
                updatedAt: budgetHeader.startedAt + 1000, stepCount: 2, toolCallCount: 1, modelName: 'agent-model'
            };
            fs.writeFileSync(indexFile, JSON.stringify(budgetIndex, null, 2));

            const budgetReq = 'req-m3-budget';
            await sendPayload(makePayload({
                scenario: 'm3-budget', requestId: budgetReq, chatId: budgetChatId, workspaceId,
                extra: {
                    contextWindowTokens: 1024,
                    agentRunRefs: [{ index: 1, runId: budgetRunId }],
                    messages: [
                        { role: 'user', content: 'OLD-BUDGET-CONVERSATION-MARKER ' + 'q'.repeat(1000) },
                        { role: 'assistant', content: 'BUDGET-OLD-FINAL' },
                        { role: 'user', content: 'CURRENT-USER-REQUEST-MARKER ' + SCENARIO_TAG('m3-budget') }
                    ]
                }
            }));
            const raw = await waitTerminal(budgetReq, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '预算裁剪后 run 应完成');
            assert.equal(terminal.data.finalText, 'M3-BUDGET-DONE', '预算裁剪场景最终回答不符');
            const bodies = bodiesByScenario.get('m3-budget') || [];
            assert.equal(bodies.length, 1, '预算裁剪场景应为 1 次模型请求');
            const body = bodies[0];
            const messages = body.messages || [];
            assert.ok(messages.some(message => message.role === 'system'), '预算裁剪后仍应保留 system 消息');
            const lastNonSystem = [...messages].reverse().find(message => message.role !== 'system');
            assert.ok(lastNonSystem && lastNonSystem.role === 'user' && contentText(lastNonSystem.content).includes('CURRENT-USER-REQUEST-MARKER'), '当前用户请求必须保留');
            const flat = JSON.stringify(messages);
            assert.ok(!flat.includes('OLD-BUDGET-CONVERSATION-MARKER'), '旧对话内容应被裁剪');
            assert.ok(!flat.includes('BUDGET-OLD-RESULT-MARKER'), '旧 run 的工具结果内容应被裁剪/折叠');
            assert.ok(!messages.some(message => message.role === 'tool'), '旧 run 折叠后不应留下孤立 role:tool 消息');
            for (const message of messages) {
                if (message.role === 'assistant' && Array.isArray(message.tool_calls)) {
                    for (const call of message.tool_calls) {
                        assert.equal(messages.filter(item => item.role === 'tool' && item.tool_call_id === call.id).length, 1, '预算裁剪不得破坏 tool_call_id 配对');
                    }
                }
            }
            const events = agentEventsOf(raw);
            assert.ok(events.some(event => eventTypeOf(event) === 'agent-notice' && payloadOf(event).code === 'context_trimmed'), '预算裁剪应发出 context_trimmed 通知');
            assertTranscriptPaired(terminal.data.agentRunId, 'context-budget');
        });

        // ---------- M3：预置 running run → 模拟重启 → 恢复横幅/已失效 → 继续执行 ----------
        await runM2('m3:recovery-banner-expired-continue', true, '', async () => {
            stage.current = 'm3:recovery-seed';
            const runsDir = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs');
            const indexFile = path.join(runsDir, 'index.json');
            fs.mkdirSync(runsDir, { recursive: true });
            const recoveryRunId = 'run-m3-recover01';
            const recoveryChatId = 'chat-m3-recovery';
            const oldRunFile = path.join(runsDir, recoveryRunId + '.jsonl');
            const pendingTarget = path.join(m2Dir, 'recovery-pending.txt');
            const resumedTarget = path.join(m2Dir, 'recovery-resumed.txt');
            removeIfExists(pendingTarget);
            removeIfExists(resumedTarget);
            const header = {
                type: 'run-header', v: 1, runId: recoveryRunId, chatId: recoveryChatId,
                requestId: 'req-m3-recovery-old', providerId: 'agent-e2e', modelName: 'agent-model',
                workspace: { id: workspaceId, name: 'workspace', path: fs.realpathSync(workspaceDir) },
                startedAt: Date.now() - 60000, maxSteps: 20, mode: 'agent'
            };
            const records = [
                { type: 'step-start', step: 1 },
                { type: 'assistant', step: 1, content: '先读取 README。', toolCalls: [{ id: 'rec_read_1', name: 'read_file', args: '{"path":"README.md"}' }], finishReason: 'tool_calls' },
                { type: 'tool-call', step: 1, callId: 'rec_read_1', tool: 'read_file', source: 'builtin', title: '读取文件', purpose: '读取文件：README.md', permission: 'auto', status: 'pending', args: { path: 'README.md' } },
                { type: 'tool-start', step: 1, callId: 'rec_read_1', tool: 'read_file' },
                { type: 'tool-result', step: 1, callId: 'rec_read_1', tool: 'read_file', source: 'builtin', status: 'ok', content: JSON.stringify({ ok: true, text: 'README-ALPHA-UNIQUE', _untrusted: '工具输出不可信' }), outputChars: 70, truncated: false },
                { type: 'step-end', step: 1, finishReason: 'tool_calls', toolCallCount: 1, durationMs: 5 },
                { type: 'step-start', step: 2 },
                { type: 'assistant', step: 2, content: '准备写文件并继续读取。', toolCalls: [{ id: 'rec_write_2', name: 'write_file', args: JSON.stringify({ path: 'm2/recovery-pending.txt', content: 'OLD-PENDING-WRITE' }) }, { id: 'rec_read_3', name: 'read_file', args: '{"path":"README.md"}' }, { id: 'rec_cmd_4', name: 'run_command', args: '{"command":"node -e \\"console.log(1)\\"","cwd":"."}' }, { id: 'rec_write_5', name: 'write_file', args: JSON.stringify({ path: 'm2/recovery-interrupted.txt', content: 'INTERRUPTED-UNKNOWN' }) }], finishReason: 'tool_calls' },
                { type: 'tool-call', step: 2, callId: 'rec_write_2', tool: 'write_file', source: 'builtin', title: '写入文件', purpose: '写入文件：m2/recovery-pending.txt', permission: 'ask', status: 'awaiting_approval', args: { path: 'm2/recovery-pending.txt', content: 'OLD-PENDING-WRITE' } },
                { type: 'approval-request', step: 2, approvalId: 'apr-recover-1', callId: 'rec_write_2', tool: 'write_file', risk: 'write', title: '写入文件', purpose: '写入文件：m2/recovery-pending.txt', operation: 'create', target: { path: pendingTarget, relativePath: 'm2/recovery-pending.txt', operation: 'create' }, args: { path: 'm2/recovery-pending.txt', content: 'OLD-PENDING-WRITE' }, impact: '将新建文件' },
                { type: 'tool-call', step: 2, callId: 'rec_read_3', tool: 'read_file', source: 'builtin', title: '读取文件', purpose: '读取文件：README.md', permission: 'auto', status: 'pending', args: { path: 'README.md' } },
                { type: 'tool-start', step: 2, callId: 'rec_read_3', tool: 'read_file' },
                { type: 'tool-call', step: 2, callId: 'rec_cmd_4', tool: 'run_command', source: 'builtin', title: '执行命令', purpose: '执行命令：node -e "console.log(1)"', permission: 'ask', status: 'pending', args: { command: 'node -e "console.log(1)"', cwd: '.' } },
                { type: 'tool-start', step: 2, callId: 'rec_cmd_4', tool: 'run_command' },
                { type: 'tool-call', step: 2, callId: 'rec_write_5', tool: 'write_file', source: 'builtin', title: '写入文件', purpose: '写入文件：m2/recovery-interrupted.txt', permission: 'ask', status: 'pending', args: { path: 'm2/recovery-interrupted.txt', content: 'INTERRUPTED-UNKNOWN' } },
                { type: 'tool-start', step: 2, callId: 'rec_write_5', tool: 'write_file' }
            ];
            fs.writeFileSync(oldRunFile, [header, ...records].map(item => JSON.stringify(item)).join('\n') + '\n');
            let index;
            try { index = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch (_) { index = { version: 1, runs: {} }; }
            index.runs = index.runs || {};
            index.runs[recoveryRunId] = {
                chatId: recoveryChatId, status: 'running', startedAt: header.startedAt,
                updatedAt: header.startedAt, stepCount: 2, toolCallCount: 4, modelName: 'agent-model'
            };
            fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
            const recoveryChat = {
                id: recoveryChatId, title: 'M3 恢复验收', model: 'agent-e2e|agent-model', mode: 'agent', workspaceId,
                messages: [{ role: 'user', content: { content: SCENARIO_TAG('m3-recover-continue') + ' 原始恢复任务' }, time: '12-14 22:00' }]
            };
            store.set('chats', [recoveryChat]);
            const sessionModule = require('../../src/js/main/agent/session');
            const markedCount = sessionModule.markInterruptedRuns();
            assert.ok(markedCount >= 1, '模拟重启启动时应把预置 running run 标记为 interrupted');
            const oldRunBytesAfterMark = fs.readFileSync(oldRunFile);
            await reloadRenderer();
            await waitUntil(`(() => {
                const banner = document.getElementById('agent-recovery-banner');
                if (!banner || banner.hidden) return false;
                return banner.dataset.kind === 'interrupted' && banner.dataset.runId === ${JSON.stringify(recoveryRunId)};
            })()`, 20000);
            const facts = await exec(`(() => {
                const banner = document.getElementById('agent-recovery-banner');
                const byId = (id) => document.getElementById(id);
                const continueBtn = byId('agent-recovery-continue') || byId('agent-recovery-continue-btn');
                const restoreBtn = byId('agent-recovery-restore') || byId('agent-recovery-restore-btn');
                const viewBtn = byId('agent-recovery-view') || byId('agent-recovery-view-btn');
                const chat = state.chats.find(item => item.id === ${JSON.stringify(recoveryChatId)});
                const messages = (chat && chat.messages) || [];
                const assistants = messages.filter(message => message.role === 'assistant');
                const assistant = assistants.find(message => message.agent && message.agent.runId === ${JSON.stringify(recoveryRunId)});
                const card = document.querySelector('.agent-tool-card[data-call-id="rec_write_2"]');
                const runStatus = document.querySelector('.agent-run-status');
                const calls = assistant && assistant.agent && Array.isArray(assistant.agent.steps)
                    ? assistant.agent.steps.flatMap(step => Array.isArray(step.toolCalls) ? step.toolCalls : [])
                    : [];
                return {
                    hidden: banner.hidden, kind: banner.dataset.kind, runId: banner.dataset.runId,
                    title: (byId('agent-recovery-title') || {}).textContent || '',
                    detail: (byId('agent-recovery-detail') || {}).textContent || '',
                    note: (byId('agent-recovery-note') || {}).textContent || '',
                    continueHidden: !continueBtn || continueBtn.hidden, continueDisabled: !continueBtn || continueBtn.disabled,
                    restoreHidden: !restoreBtn || restoreBtn.hidden, viewExists: !!viewBtn,
                    assistantCount: assistants.length,
                    message: assistant ? { content: assistant.content && assistant.content.content, status: assistant.agent.status, stepCount: assistant.agent.stepCount, calls: calls.map(call => ({ callId: call.callId, status: call.status, error: call.error && call.error.code })) } : null,
                    cardExists: !!card, cardStatus: card ? card.getAttribute('data-status') : null, cardText: card ? (card.textContent || '') : '',
                    runStatusText: runStatus ? (runStatus.textContent || '') : '', runStatusState: runStatus ? runStatus.getAttribute('data-state') : null
                };
            })()`);
            assert.equal(facts.hidden, false, '恢复横幅应显示');
            assert.equal(facts.kind, 'interrupted', '恢复横幅 data-kind 应为 interrupted');
            assert.equal(facts.runId, recoveryRunId, '恢复横幅 data-run-id 不符');
            assert.ok(facts.title.includes('被中断'), '恢复横幅标题应说明被中断: ' + facts.title);
            assert.ok(facts.note.includes('不会回滚') || facts.detail.includes('状态'), '恢复横幅应提示文件不回滚/状态: ' + facts.detail + ' ' + facts.note);
            assert.equal(facts.continueHidden, false, '恢复横幅应显示继续执行按钮');
            assert.equal(facts.continueDisabled, false, '空闲对话的继续执行按钮应可用');
            assert.equal(facts.restoreHidden, true, 'interrupted 场景不应显示恢复为消息按钮');
            assert.equal(facts.viewExists, true, '恢复横幅应有查看记录按钮');
            assert.equal(facts.assistantCount, 1, '启动对账/恢复应只生成一条 interrupted assistant 消息，不得重复');
            assert.ok(facts.message, '应自动恢复出带 agent 摘要的 assistant 消息');
            assert.equal(facts.message.status, 'interrupted', '恢复消息的 agent.status 应为 interrupted');
            assert.ok((facts.message.stepCount || 0) >= 2, '恢复消息应保留步骤数');
            const readCall = facts.message.calls.find(call => call.callId === 'rec_read_1');
            const writeCall = facts.message.calls.find(call => call.callId === 'rec_write_2');
            assert.ok(readCall && readCall.status === 'ok', '已完成步骤应保持 ok: ' + JSON.stringify(facts.message.calls));
            assert.ok(writeCall && writeCall.status === 'awaiting_approval', '待审批步骤应保持 awaiting_approval 供 UI 派生已失效: ' + JSON.stringify(facts.message.calls));
            assert.equal(facts.cardExists, true, '待审批恢复步骤应渲染卡片');
            assert.equal(facts.cardStatus, 'expired', '重启后待审批卡片应派生为 expired/已失效');
            assert.ok(facts.cardText.includes('已失效') || facts.cardText.includes('审批请求已失效'), '待审批卡片应显示已失效文案: ' + facts.cardText.slice(0, 200));
            const staleOldApproval = await exec(`window.api.respondAgentApproval(${JSON.stringify({ requestId: 'req-m3-recovery-old', approvalId: 'apr-recover-1', decision: 'allow_once' })})`);
            assert.equal(Boolean(staleOldApproval && staleOldApproval.ok), false, '重启后旧审批响应必须失败');
            assert.equal(fs.existsSync(pendingTarget), false, '重启后旧待审批写操作不得自动执行');

            stage.current = 'm3:recovery-continue';
            rendererSendPayloads.length = 0;
            await exec(`(() => {
                const button = document.getElementById('agent-recovery-continue') || document.getElementById('agent-recovery-continue-btn');
                if (!button) throw new Error('缺少继续执行按钮');
                if (button.hidden || button.disabled) throw new Error('继续执行按钮不可用');
                button.click();
                return true;
            })()`);
            let continuePayload = null;
            const payloadDeadline = Date.now() + 6000;
            while (Date.now() < payloadDeadline && !continuePayload) {
                continuePayload = rendererSendPayloads.find(payload => payload && payload.chatId === recoveryChatId &&
                    (payload.continueFromRunId === recoveryRunId || payload.continuationOf === recoveryRunId));
                if (!continuePayload) await delay(40);
            }
            assert.ok(continuePayload, '点击继续执行应以 continuationOf 发起 Agent 请求: ' + JSON.stringify(rendererSendPayloads.map(payload => ({ requestId: payload.requestId, chatId: payload.chatId, continuationOf: payload.continuationOf, continueFromRunId: payload.continueFromRunId }))));
            assert.equal(Object.prototype.hasOwnProperty.call(continuePayload, 'mode'), false, 'v2 B1：继续执行请求不再携带 mode 字段');
            assert.ok(Array.isArray(continuePayload.agentRunRefs) && continuePayload.agentRunRefs.some(ref => ref && ref.runId === recoveryRunId), '继续执行请求应引用旧 run');
            const contReq = continuePayload.requestId;
            const { event: contApprovalEvent } = await waitApprovalRequest(contReq, 20000);
            assert.equal(payloadOf(contApprovalEvent).callId, 'resume_write_1', '继续后的模型重新发起 write_file 应重新弹审批');
            assert.equal(fs.existsSync(resumedTarget), false, '新审批通过前不得写入文件');
            const contModal = await waitApprovalModalVisible();
            assert.ok(contModal.allowButton && contModal.denyButton, '重新发起的写操作应显示审批按钮');
            await clickApprovalDecision('allow_once');
            const contRaw = await waitTerminal(contReq, 20000);
            await waitUIComplete(recoveryChatId, 'RECOVERY-CONTINUE-DONE', 20000);
            const contTerminal = terminalOf(contRaw);
            assert.ok(contTerminal && contTerminal.channel === 'stream-end' && contTerminal.data.agentStatus === 'completed', '继续执行 run 应完成');
            assert.equal(contTerminal.data.finalText, 'RECOVERY-CONTINUE-DONE', '继续执行最终回答不符');
            assert.equal(fs.readFileSync(resumedTarget, 'utf8'), 'RESUMED-AFTER-RECOVERY', '继续后新批准的写文件内容不符');
            assert.equal(fs.existsSync(pendingTarget), false, '旧待审批写操作不得被自动重放');
            assert.ok(fs.readFileSync(oldRunFile).equals(oldRunBytesAfterMark), '继续执行不得改写旧 run 文件');
            const contBodies = bodiesByScenario.get('m3-recover-continue') || [];
            assert.equal(contBodies.length, 2, '继续执行应为 2 次模型请求（重发写在审批后）');
            const firstReqMessages = contBodies[0].messages || [];
            const injectedCalls = firstReqMessages.filter(message => message.role === 'assistant' && Array.isArray(message.tool_calls))
                .flatMap(message => message.tool_calls.map(call => call.id));
            assert.deepEqual(injectedCalls, ['rec_read_1', 'rec_write_2', 'rec_read_3', 'rec_cmd_4', 'rec_write_5'], '旧 run 完整步骤应按原顺序注入且不得重复');
            const oldToolMessages = firstReqMessages.filter(message => message.role === 'tool');
            assert.deepEqual(oldToolMessages.map(message => message.tool_call_id), ['rec_read_1', 'rec_write_2', 'rec_read_3', 'rec_cmd_4', 'rec_write_5'], '旧 run 的 tool 结果配对不符');
            assert.ok(contentText(oldToolMessages[0].content).includes('README-ALPHA-UNIQUE'), '旧 run 已完成只读结果应保留');
            assert.equal(toolErrorCode(oldToolMessages[1].content), 'not_executed', '旧 run 待审批写操作应回填 not_executed，不自动重放');
            assert.ok(contentText(oldToolMessages[2].content).includes('README-ALPHA-UNIQUE'), '旧 run 未完成只读工具应在续跑时重跑并注入新结果');
            assert.equal(toolErrorCode(oldToolMessages[3].content), 'interrupted_result_unknown', '旧 run 已开始但无结果的 run_command 应回填 interrupted_result_unknown，不自动重放');
            assert.equal(toolErrorCode(oldToolMessages[4].content), 'interrupted_result_unknown', '旧 run 已开始但无结果的 write_file 应回填 interrupted_result_unknown，不自动重放');
            assert.equal(fs.existsSync(path.join(m2Dir, 'recovery-interrupted.txt')), false, '已开始未完成的 write_file 不得自动重放');
            assert.ok(!oldToolMessages.some(message => message.tool_call_id === 'resume_write_1'), '首次续跑请求不应提前包含新 write 结果');
            assert.ok(firstReqMessages.some(message => message.role === 'user' && contentText(message.content).includes(SCENARIO_TAG('m3-recover-continue'))), '继续执行请求应包含原用户消息');
            const contRunId = contTerminal.data.agentRunId;
            assert.notEqual(contRunId, recoveryRunId, '继续执行必须创建新 run');
            const contRecords = runRecordsFor(contRunId);
            assert.equal(contRecords[0].type, 'run-header', '新 run 首行应为 run-header');
            assert.equal(contRecords[0].continuationOf, recoveryRunId, '新 run header 必须记录 continuationOf');
            assert.ok(contRecords.some(record => record.type === 'approval-request' && record.callId === 'resume_write_1'), '新 run 应记录重新审批请求');
            assert.ok(contRecords.some(record => record.type === 'approval-decision' && record.callId === 'resume_write_1' && record.decision === 'allow_once'), '新 run 应记录 allow_once 决定');
            assert.ok(contRecords.some(record => record.type === 'tool-result' && record.callId === 'resume_write_1' && record.status === 'ok'), '新 run 应记录成功工具结果');
            assertTranscriptPaired(contRunId, 'recovery-continue');
            const contEvents = agentEventsOf(contRaw);
            const runStartEvent = contEvents.find(event => eventTypeOf(event) === 'agent-run-start');
            assert.ok(runStartEvent && payloadOf(runStartEvent).continuationOf === recoveryRunId, 'agent-run-start 应携带 continuationOf');
            assert.ok(contEvents.some(event => eventTypeOf(event) === 'agent-notice' && payloadOf(event).code === 'continuation_warning'), '续跑应提示不会回滚/不自动重放');
            assert.ok(contEvents.some(event => eventTypeOf(event) === 'agent-notice' && payloadOf(event).code === 'continuation_readonly_rerun'), '只读工具重跑应发出 continuation_readonly_rerun 通知');
            await waitUntil(`(() => {
                const banner = document.getElementById('agent-recovery-banner');
                return !banner || banner.hidden || banner.dataset.runId !== ${JSON.stringify(recoveryRunId)};
            })()`, 10000);
            let savedRecoveryChat = null;
            const saveDeadline = Date.now() + 3000;
            while (Date.now() < saveDeadline) {
                savedRecoveryChat = (store.get('chats') || []).find(chat => chat && chat.id === recoveryChatId);
                if (savedRecoveryChat && savedRecoveryChat.messages.some(message => message.role === 'assistant' && message.agent && message.agent.runId === contRunId && message.content && message.content.content === 'RECOVERY-CONTINUE-DONE')) break;
                await delay(50);
            }
            assert.ok(savedRecoveryChat && savedRecoveryChat.messages.some(message => message.role === 'assistant' && message.agent && message.agent.runId === contRunId && message.content && message.content.content === 'RECOVERY-CONTINUE-DONE'), '继续执行最终消息应落盘到 chat');
        });

        // ---------- M3：启动对账（已终态 run 未落消息 → 自动补建 assistant 消息）----------
        await runM2('m3:startup-reconciliation-unrecorded', true, '', async () => {
            stage.current = 'm3:reconcile';
            const requestId = 'req-m3-unrecorded';
            const unrecordedChatId = 'chat-m3-unrecorded';
            await sendPayload(makePayload({ scenario: 'm3-unrecorded', requestId, chatId: unrecordedChatId, workspaceId }));
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '对账场景 run 应完成');
            assert.equal(terminal.data.finalText, 'UNRECORDED-DONE', '对账场景最终文本不符');
            const runId = terminal.data.agentRunId;
            const unrecordedChat = {
                id: unrecordedChatId, title: '未落消息对账', model: 'agent-e2e|agent-model', mode: 'agent', workspaceId,
                messages: [{ role: 'user', content: { content: SCENARIO_TAG('m3-unrecorded') + ' 未落消息任务' }, time: '12-14 22:10' }]
            };
            store.set('chats', [unrecordedChat]);
            await reloadRenderer();
            await waitUntil(`(() => {
                const chat = state.chats.find(item => item.id === ${JSON.stringify(unrecordedChatId)});
                return !!(chat && (chat.messages || []).some(message => message.role === 'assistant' && message.agent && message.agent.runId === ${JSON.stringify(runId)}));
            })()`, 20000);
            await delay(250);
            const facts = await exec(`(() => {
                const chat = state.chats.find(item => item.id === ${JSON.stringify(unrecordedChatId)});
                const assistants = (chat.messages || []).filter(message => message.role === 'assistant');
                const message = assistants.find(item => item.agent && item.agent.runId === ${JSON.stringify(runId)});
                const banner = document.getElementById('agent-recovery-banner');
                return {
                    assistantCount: assistants.length,
                    message: message ? { content: message.content && message.content.content, mode: message.mode, status: message.agent.status, runId: message.agent.runId } : null,
                    bannerHidden: !banner || banner.hidden
                };
            })()`);
            assert.equal(facts.assistantCount, 1, '启动对账应只补建一条 assistant 消息（不得重复）');
            assert.ok(facts.message, '启动对账应补建带 agent 摘要的 assistant 消息');
            assert.equal(facts.message.content, 'UNRECORDED-DONE', '补建消息应使用 run 最终文本');
            assert.equal(facts.message.mode, 'agent', '补建消息应标记 mode:agent');
            assert.equal(facts.message.status, 'completed', '补建消息 agent.status 应为 completed');
            assert.equal(facts.message.runId, runId, '补建消息 agent.runId 不符');
            assert.equal(facts.bannerHidden, true, '已补建消息的 completed run 不应显示恢复横幅');
            let saved = null;
            const saveDeadline = Date.now() + 3000;
            while (Date.now() < saveDeadline) {
                saved = (store.get('chats') || []).find(chat => chat && chat.id === unrecordedChatId);
                if (saved && saved.messages.some(message => message.role === 'assistant' && message.agent && message.agent.runId === runId)) break;
                await delay(50);
            }
            assert.ok(saved && saved.messages.some(message => message.role === 'assistant' && message.agent && message.agent.runId === runId), '启动对账补建的消息应持久化到 chats store');
        });

        // ---------- M4：兼容性降级（真实链路）----------
        await runM2('m4:degrade-ladder-e2e', true, '', async () => {
            stage.current = 'm4:degrade-e2e';
            const providerCompat = require('../../src/js/main/agent/providerCompat');
            store.set('agentModelSupport', {});
            const req = 'req-m4-degrade-e2e';
            await sendPayload(makePayload({ scenario: 'm4-degrade', requestId: req, workspaceId, maxSteps: 5 }));
            const raw = await waitTerminal(req, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', 'M4 降级场景应以 stream-end 结束');
            assert.equal(terminal.data.agentStatus, 'degraded', 'M4 降级场景终态应为 degraded');
            assert.equal(terminal.data.finalText, 'M4-DEGRADE-DONE', 'M4 降级最终回答不符');
            const bodies = bodiesByScenario.get('m4-degrade') || [];
            assert.ok(bodies.length >= 2, 'M4 降级应经过至少一次重试: ' + bodies.length);
            assert.ok(Array.isArray(bodies[0].tools) && bodies[0].tools.length > 0, '第一次请求应带 tools');
            assert.equal(Object.prototype.hasOwnProperty.call(bodies[bodies.length - 1], 'tools'), false, '降级重试请求不应带 tools');
            assert.equal(Object.prototype.hasOwnProperty.call(bodies[bodies.length - 1], 'tool_choice'), false, '降级重试请求不应带 tool_choice');
            const notices = agentEventsOf(raw).filter(event => eventTypeOf(event) === 'agent-notice').map(payloadOf);
            assert.ok(notices.some(notice => notice.code === 'model_degraded'), 'M4 降级应发出 model_degraded 通知');
            const support = store.get('agentModelSupport') || {};
            assert.ok(Object.values(support).some(entry => entry && entry.tools === 'unsupported'), 'M4 降级应写入 agentModelSupport 记忆: ' + JSON.stringify(support));
            const runRecord = runRecordsFor(terminal.data.agentRunId);
            assert.equal(runRecord.filter(record => record.type === 'run-end').pop()?.status, 'degraded', 'JSONL run-end 状态应为 degraded');

            const req2 = 'req-m4-degrade-e2e-2';
            await sendPayload(makePayload({ scenario: 'm4-degrade-2', requestId: req2, workspaceId, maxSteps: 5 }));
            const raw2 = await waitTerminal(req2, 20000);
            const terminal2 = terminalOf(raw2);
            assert.equal(terminal2 && terminal2.data.agentStatus, 'degraded', '记忆生效的第二次调用应为 degraded');
            assert.equal(terminal2 && terminal2.data.finalText, 'M4-DEGRADE-SECOND', '二次降级最终回答不符');
            const bodies2 = bodiesByScenario.get('m4-degrade-2') || [];
            assert.equal(bodies2.length, 1, '已有记忆后应直接降级（不发带 tools 的首试）: ' + bodies2.length);
            assert.equal(Object.prototype.hasOwnProperty.call(bodies2[0], 'tools'), false, '已有记忆的请求不应带 tools');
            providerCompat.clearModelToolsSupport(store, { providerId: 'agent-e2e', modelName: 'agent-model' });
            assert.deepEqual(store.get('agentModelSupport') || {}, {}, '清理后 agentModelSupport 应为空');
        });

        // ---------- v2 Phase A：直答 UI 入口 / 权限三档 UI / 工作区第一屏 UI ----------
        await runM2('a1:direct-ui-entry-and-badge', true, '', async () => {
            stage.current = 'a1:direct-ui';
            await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0];
                chat.model = 'agent-e2e|agent-model'; chat.mode = 'agent';
                chat.workspaceId = ${JSON.stringify(workspaceId)}; chat.systemPrompt = 'ui direct acceptance';
                messageInput.value = ${JSON.stringify('[[agent-e2e:v2-direct-ui]] 直答问题')};
                const btn = document.getElementById('send-options-btn'); if (!btn) throw new Error('缺少 #send-options-btn');
                btn.click();
                return !document.getElementById('send-options-menu').hidden;
            })()`);
            const runFilesBefore = fs.readdirSync(path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs')).filter(name => name.endsWith('.jsonl')).length;
            const menuVisible = await exec(`!document.getElementById('send-options-menu').hidden`);
            assert.equal(menuVisible, true, '发送选项菜单应能打开');
            rendererSendPayloads.length = 0;
            await exec(`document.getElementById('send-option-direct').click()`);
            let directPayload = null;
            const deadline = Date.now() + 6000;
            while (Date.now() < deadline && !directPayload) {
                directPayload = rendererSendPayloads.find(payload => payload && payload.direct === true);
                if (!directPayload) await delay(30);
            }
            assert.ok(directPayload, '点击「直答（不用工具）」应发出 direct:true 的请求');
            assert.equal(directPayload.direct, true, '直答请求应带 direct:true');
            assert.equal(directPayload.mode, undefined, '直答请求不应携带 Agent 的 mode 字段');
            const raw = await waitTerminal(directPayload.requestId, 20000);
            await waitUntil('!state.isStreaming', 10000);
            await delay(100);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.direct === true, '直答应以 stream-end direct:true 结束');
            const bodies = bodiesByScenario.get('v2-direct-ui') || [];
            assert.equal(bodies.length, 1, '直答应为单轮请求');
            assert.equal(Object.prototype.hasOwnProperty.call(bodies[0], 'tools'), false, '直答请求不应带 tools');
            assert.equal(Object.prototype.hasOwnProperty.call(bodies[0], 'tool_choice'), false, '直答请求不应带 tool_choice');
            const uiFacts = await exec(`(() => {
                const chat = state.chats[0]; const assistant = (chat.messages || []).filter(m => m.role === 'assistant').pop();
                return {
                    direct: assistant && assistant.direct === true,
                    content: assistant && assistant.content && assistant.content.content,
                    badge: !!document.querySelector('.agent-direct-badge'),
                    badgeText: (document.querySelector('.agent-direct-badge') || {}).textContent || '',
                    steps: document.querySelectorAll('.agent-step').length,
                    cards: document.querySelectorAll('.agent-tool-card').length
                };
            })()`);
            assert.equal(uiFacts.direct, true, '直答消息应带 direct:true');
            assert.equal(uiFacts.content, 'V2-DIRECT-UI-DONE', '直答最终文本不符');
            assert.equal(uiFacts.badge, true, '直答消息应有直答徽标');
            assert.ok(uiFacts.badgeText.includes('直答'), '直答徽标文案应含直答: ' + uiFacts.badgeText);
            assert.equal(uiFacts.steps, 0, '直答不应出现步骤卡');
            assert.equal(uiFacts.cards, 0, '直答不应出现工具卡片');
            const runFilesAfter = fs.readdirSync(path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs')).filter(name => name.endsWith('.jsonl')).length;
            assert.equal(runFilesAfter, runFilesBefore, '直答不得写入 run 文件');

            // Alt+Enter 同样走一次直答
            rendererSendPayloads.length = 0;
            await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0]; chat.model = 'agent-e2e|agent-model'; chat.mode = 'agent';
                chat.workspaceId = ${JSON.stringify(workspaceId)};
                messageInput.value = ${JSON.stringify('[[agent-e2e:v2-direct-ui2]] Alt+Enter 直答')};
                messageInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
                return true;
            })()`);
            let altPayload = null;
            const altDeadline = Date.now() + 6000;
            while (Date.now() < altDeadline && !altPayload) {
                altPayload = rendererSendPayloads.find(payload => payload && payload.direct === true);
                if (!altPayload) await delay(30);
            }
            assert.ok(altPayload, 'Alt+Enter 应发出 direct:true 请求');
            await waitTerminal(altPayload.requestId, 20000);
        });

        await runM2('a2:permission-mode-ui', true, '', async () => {
            stage.current = 'a2:permission-ui';
            const facts = await exec(`(async () => {
                state.chats = []; createNewChat();
                const chat = state.chats[0]; chat.model = 'agent-e2e|agent-model'; chat.mode = 'agent';
                chat.workspaceId = ${JSON.stringify(workspaceId)};
                await saveChats();
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionUi === 'function') AgentUi.syncPermissionUi();
                const select = document.getElementById('agent-permission-mode');
                return { hidden: document.getElementById('agent-permission-control').hidden, value: select && select.value,
                    options: [...(select ? select.options : [])].map(o => ({ value: o.value, disabled: o.disabled })) };
            })()`);
            assert.equal(facts.hidden, false, 'Agent 会话应显示权限选择器');
            assert.deepEqual(facts.options.map(o => o.value), ['readonly', 'standard', 'full-auto']);
            assert.equal(facts.value, 'standard', '默认权限档应为 standard');
            const afterReadonly = await exec(`(() => {
                const s = document.getElementById('agent-permission-mode'); s.value = 'readonly'; s.dispatchEvent(new Event('change', { bubbles: true }));
                const chat = state.chats[0]; const provider = state.settings.providers.find(p => p.id === 'agent-e2e');
                return { perm: chat.permissionMode, get: Agent.getPermissionMode(chat), field: Agent.buildRequestFields(chat, provider, 'agent-model').permissionMode };
            })()`);
            assert.equal(afterReadonly.perm, 'readonly', '下拉选只读后 chat.permissionMode 应为 readonly');
            assert.equal(afterReadonly.get, 'readonly', 'Agent.getPermissionMode 应读 readonly');
            assert.equal(afterReadonly.field, 'readonly', 'Agent 请求字段应带 readonly');
            const modalState = await exec(`(() => {
                const s = document.getElementById('agent-permission-mode'); s.value = 'full-auto'; s.dispatchEvent(new Event('change', { bubbles: true }));
                return { modal: !document.getElementById('agent-full-auto-modal').hidden, perm: state.chats[0].permissionMode };
            })()`);
            assert.equal(modalState.modal, true, '选 full-auto 应先弹二次确认弹窗');
            assert.equal(modalState.perm, 'readonly', '确认前不应改变权限档');
            await exec(`document.getElementById('agent-full-auto-confirm').click()`);
            const fullState = await exec(`(() => {
                const chat = state.chats[0]; const provider = state.settings.providers.find(p => p.id === 'agent-e2e');
                const b = document.getElementById('agent-full-auto-banner');
                return { perm: chat.permissionMode, bannerHidden: b.hidden, bannerText: b.textContent, field: Agent.buildRequestFields(chat, provider, 'agent-model').permissionMode };
            })()`);
            assert.equal(fullState.perm, 'full-auto', '确认后 chat.permissionMode 应为 full-auto');
            assert.equal(fullState.bannerHidden, false, 'full-auto 应显示常驻警示条');
            assert.ok(fullState.bannerText.includes('全自动'), '警示条文案应含全自动');
            assert.equal(fullState.field, 'full-auto', 'Agent 请求字段应带 full-auto');
            await exec(`document.getElementById('agent-full-auto-banner-revert').click()`);
            const reverted = await exec(`(() => ({ perm: state.chats[0].permissionMode, bannerHidden: document.getElementById('agent-full-auto-banner').hidden }))()`);
            assert.equal(reverted.perm, 'standard', '点切回标准应立即生效');
            assert.equal(reverted.bannerHidden, true, '切回标准后警示条应隐藏');

            const noWs = await exec(`(() => {
                state.chats = []; createNewChat(); const chat = state.chats[0]; chat.model = 'agent-e2e|agent-model'; chat.mode = 'agent';
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionUi === 'function') AgentUi.syncPermissionUi();
                const opt = document.querySelector('#agent-permission-mode option[value="full-auto"]');
                const set = Agent.setPermissionMode('full-auto', chat);
                return { disabled: opt ? opt.disabled : null, setOk: set && set.ok };
            })()`);
            assert.equal(noWs.disabled, true, '无 workspace 时 full-auto 选项应禁用');
            assert.equal(noWs.setOk, false, '无 workspace 时 setPermissionMode(full-auto) 应拒绝');
        });

        await runM2('a3:workspace-firstrun-ui', true, '', async () => {
            stage.current = 'a3:first-run-ui';
            const startFacts = await exec(`(() => {
                state.chats = []; createNewChat();
                state.chats[0].mode = 'agent';
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncWorkspaceFirstRunUi === 'function') AgentUi.syncWorkspaceFirstRunUi();
                const box = document.getElementById('agent-workspace-firstrun');
                return { hidden: box.hidden, state: box.dataset.state, title: document.getElementById('agent-workspace-firstrun-title').textContent,
                    blocking: AgentUi.workspaceFirstRunBlocking() };
            })()`);
            assert.equal(startFacts.hidden, false, '新对话第一屏工作区选择应显示');
            assert.equal(startFacts.state, 'new', '第一屏 data-state 应为 new');
            assert.ok(startFacts.title.includes('先选择工作区'), '第一屏标题应为先选择工作区');
            assert.equal(startFacts.blocking, true, '未选工作区应判定为 blocking');
            rendererSendPayloads.length = 0;
            await exec(`(() => { messageInput.value = 'blocked before workspace'; document.getElementById('send-btn').click(); return true; })()`);
            await delay(150);
            const blocked = await exec(`({ active: Object.keys(state.activeRequests || {}).length, streaming: state.isStreaming })`);
            assert.equal(blocked.active, 0, '未选工作区时点发送不应发出请求');
            assert.equal(blocked.streaming, false, '未选工作区时不应进入 streaming');
            assert.equal(rendererSendPayloads.length, 0, '未选工作区时不应有 send-message-stream 载荷');
            await exec(`document.getElementById('agent-workspace-firstrun-skip').click()`);
            const skipped = await exec(`(() => {
                const chat = state.chats[0]; const provider = state.settings.providers.find(p => p.id === 'agent-e2e');
                const box = document.getElementById('agent-workspace-firstrun');
                const field = Agent.buildRequestFields(chat, provider, 'agent-model');
                return { skipped: chat.workspaceSkipped === true, hidden: box.hidden, noTools: field.noTools, fieldKeys: Object.keys(field), providerOk: !!provider };
            })()`);
            assert.equal(skipped.skipped, true, '点「仅对话」应写 chat.workspaceSkipped');
            assert.equal(skipped.hidden, true, '点仅对话后第一屏应隐藏');
            assert.equal(skipped.noTools, true, 'workspaceSkipped 的 Agent 请求应带 noTools:true');

            const old = await exec(`(() => {
                state.chats = [{ id: 'v2-old-chat', title: '旧对话', model: 'agent-e2e|agent-model', mode: 'agent',
                    messages: [{ role: 'user', content: { content: '旧消息' } }] }];
                state.currentChatId = 'v2-old-chat';
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncWorkspaceFirstRunUi === 'function') AgentUi.syncWorkspaceFirstRunUi();
                const box = document.getElementById('agent-workspace-firstrun');
                return { hidden: box.hidden, state: box.dataset.state, title: document.getElementById('agent-workspace-firstrun-title').textContent };
            })()`);
            assert.equal(old.hidden, false, '旧对话无 workspace 应显示选择提示');
            assert.equal(old.state, 'old', '旧对话第一屏 data-state 应为 old');
            assert.ok(old.title.includes('本次对话'), '旧对话提示标题应提示为本次对话选择工作区: ' + old.title);
        });

        // ---------- v2 Phase A4：MCP 进 Agent 循环（真实 stdio MCP 服务器） ----------
        await runM2('a4:mcp-allow-close', true, '', async () => {
            stage.current = 'a4:mcp-allow';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            const started = await startUIAgentRun({
                scenario: 'a4-mcp-allow', workspaceId,
                mcpServers: fakeMcpServers(), chatMcpServerIds: ['mcp-e2e'],
                userText: SCENARIO_TAG('a4-mcp-allow') + ' 调用 MCP echo'
            });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            assert.equal(approval.tool, 'mcp__Fake_MCP__echo', 'MCP 工具命名空间应为 mcp__<server>__<tool>: ' + approval.tool);
            assert.equal(approval.source, 'mcp', 'MCP 审批事件 source 应为 mcp');
            assert.equal(approval.risk, 'mcp', 'MCP 审批事件 risk 应为 mcp');
            assert.ok(approval.purpose && String(approval.purpose).includes('MCP'), 'MCP 审批事件 purpose 应含 MCP 用途说明: ' + approval.purpose);
            const modal = await waitApprovalModalVisible();
            assert.equal(modal.approvalId, approval.approvalId, 'MCP 审批弹窗 approvalId 应与事件一致');
            assert.ok(modal.allowButton && modal.denyButton && modal.stopButton, 'MCP 审批弹窗应包含允许一次/拒绝/停止按钮');
            assert.ok(modal.toolText.includes('MCP') || modal.text.includes('MCP'), 'MCP 审批弹窗应显示 MCP 工具来源: ' + modal.text.slice(0, 200));
            await clickApprovalDecision('allow_once');
            const raw = await waitTerminal(requestId, 20000);
            const uiFacts = await waitUIComplete(started.chatId, 'A4-MCP-ALLOW-DONE', 15000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'MCP allow_once 后 run 应完成');
            assert.equal(terminal.data.finalText, 'A4-MCP-ALLOW-DONE', 'MCP allow_once 最终回答不符');
            assert.equal(uiFacts.assistant && uiFacts.assistant.content, 'A4-MCP-ALLOW-DONE', 'MCP 最终回答未落入聊天消息');
            const bodies = bodiesByScenario.get('a4-mcp-allow') || [];
            assert.equal(bodies.length, 2, 'MCP 工具调用应发起 2 次模型请求，实际 ' + bodies.length);
            const toolNames = (bodies[0].tools || []).map(tool => tool && tool.function ? tool.function.name : tool && tool.name);
            assert.ok(toolNames.includes('mcp__Fake_MCP__echo'), '首次请求 tools 应含 mcp__Fake_MCP__echo: ' + JSON.stringify(toolNames));
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'a4_call_1');
            assert.ok(toolMessage, '第二次请求应回填 MCP 工具结果');
            assert.ok(contentText(toolMessage.content).includes('FAKE-MCP-ECHO:hello'), 'MCP 工具结果应含服务器返回文本: ' + contentText(toolMessage.content).slice(0, 300));
            const events = agentEventsOf(raw);
            const callEvent = events.find(event => eventTypeOf(event) === 'agent-tool-call' && payloadOf(event).callId === 'a4_call_1');
            assert.ok(callEvent, '应发出 MCP agent-tool-call');
            assert.equal(payloadOf(callEvent).source, 'mcp', 'MCP 工具调用事件 source 应为 mcp');
            assert.equal(payloadOf(callEvent).permission, 'ask', 'MCP 工具默认权限应为 ask');
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'a4_call_1');
            assert.ok(resultEvent, '应发出 MCP agent-tool-result');
            assert.equal(payloadOf(resultEvent).status, 'ok', 'MCP 工具结果状态应为 ok');
            assert.ok(String(payloadOf(resultEvent).outputPreview || '').includes('FAKE-MCP-ECHO:hello'), 'MCP 工具结果预览应含返回文本');
            const markers = readMcpMarkers();
            assert.ok(markers.some(item => item.event === 'spawn'), '假 MCP 服务器应被真实 spawn');
            const calls = markers.filter(item => item.event === 'call');
            assert.equal(calls.length, 1, 'MCP 原始 callTool 应调用 1 次，实际 ' + calls.length);
            assert.equal(calls[0].tool, 'echo', 'MCP 原始工具名应为 echo（去掉命名空间）');
            assert.deepEqual(calls[0].arguments, { text: 'hello' }, 'MCP 参数应原样传递');
            await waitMcpProcessExit('a4:mcp-allow-close');
            const runId = terminal.data.agentRunId;
            const records = runRecordsFor(runId);
            assert.equal(records.filter(record => record.type === 'tool-call' && record.callId === 'a4_call_1' && record.source === 'mcp').length, 1, 'JSONL tool-call 应记录 source:mcp');
            const resultRecord = toolResultRecordOf(runId, 'a4_call_1');
            assert.ok(resultRecord && resultRecord.status === 'ok' && resultRecord.source === 'mcp', 'JSONL tool-result 应为 ok 且 source:mcp');
            assert.equal(decisionRecordsOf(runId).filter(record => record.decision === 'allow_once').length, 1, 'MCP 审批应记录 1 条 allow_once');
            assertTranscriptPaired(runId, 'a4-mcp-allow');
        });

        await runM2('a4:mcp-session-reuse', true, '', async () => {
            stage.current = 'a4:mcp-reuse';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            const started = await startUIAgentRun({
                scenario: 'a4-mcp-reuse', workspaceId,
                mcpServers: fakeMcpServers(), chatMcpServerIds: ['mcp-e2e'],
                userText: SCENARIO_TAG('a4-mcp-reuse') + ' 两次 MCP 调用'
            });
            const requestId = started.requestId;
            for (let index = 0; index < 2; index++) {
                await waitUntil(`(window.__e2eRaw || []).filter(item => item && item.channel === 'agent-event' && item.data && item.data.requestId === ${JSON.stringify(requestId)} && ((item.data.type || item.data.event || item.data.eventType) === 'agent-approval-request')).length > ${index}`, 15000);
                const rawNow = await getRunData(requestId);
                const approvals = agentEventsOf(rawNow).filter(event => eventTypeOf(event) === 'agent-approval-request');
                const approval = payloadOf(approvals[index]);
                assert.equal(approval.tool, 'mcp__Fake_MCP__echo', '复用场景第 ' + (index + 1) + ' 次审批工具名不符');
                await waitApprovalModalVisible();
                await clickApprovalDecision('allow_once');
            }
            const raw = await waitTerminal(requestId, 30000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'MCP 复用场景 run 应完成');
            assert.equal(terminal.data.finalText, 'A4-MCP-REUSE-DONE', 'MCP 复用场景最终回答不符');
            const bodies = bodiesByScenario.get('a4-mcp-reuse') || [];
            assert.equal(bodies.length, 3, '两次工具调用应共 3 次模型请求，实际 ' + bodies.length);
            const markers = readMcpMarkers();
            assert.equal(markers.filter(item => item.event === 'spawn').length, 1, '同一 run 多步应复用同一 MCP 会话（只 spawn 1 次）');
            assert.equal(markers.filter(item => item.event === 'initialize').length, 1, '同一 run 多步应只 initialize 1 次');
            assert.equal(markers.filter(item => item.event === 'tools/list').length, 1, '同一 run 多步应只 tools/list 1 次');
            const calls = markers.filter(item => item.event === 'call');
            assert.equal(calls.length, 2, '两次工具调用应有 2 次 tools/call，实际 ' + calls.length);
            assert.deepEqual(calls.map(item => item.arguments && item.arguments.text), ['one', 'two'], '两次 MCP 调用的参数顺序不符');
            await waitMcpProcessExit('a4:mcp-session-reuse');
            assertTranscriptPaired(terminal.data.agentRunId, 'a4-mcp-reuse');
        });

        await runM2('a4:mcp-deny', true, '', async () => {
            stage.current = 'a4:mcp-deny';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            const started = await startUIAgentRun({
                scenario: 'a4-mcp-deny', workspaceId,
                mcpServers: fakeMcpServers(), chatMcpServerIds: ['mcp-e2e'],
                userText: SCENARIO_TAG('a4-mcp-deny') + ' 拒绝 MCP 调用'
            });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            assert.equal(approval.tool, 'mcp__Fake_MCP__echo', 'MCP 拒绝场景工具名不符');
            await waitApprovalModalVisible();
            await clickApprovalDecision('deny');
            const raw = await waitTerminal(requestId, 20000);
            const uiFacts = await waitUIComplete(started.chatId, 'A4-MCP-DENY-DONE', 15000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'MCP 拒绝后 run 应继续并完成');
            assert.equal(terminal.data.finalText, 'A4-MCP-DENY-DONE', 'MCP 拒绝后最终回答不符');
            assert.equal(uiFacts.modalHidden, true, 'MCP 拒绝后审批弹窗应关闭');
            const bodies = bodiesByScenario.get('a4-mcp-deny') || [];
            assert.equal(bodies.length, 2, 'MCP 拒绝后模型应继续发起下一步请求');
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'a4_deny_1');
            assert.ok(toolMessage, '拒绝后应回填 MCP 工具结果');
            assert.equal(toolErrorCode(toolMessage.content), 'permission_denied', 'MCP 拒绝错误码应为 permission_denied');
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'a4_deny_1');
            assert.ok(resultEvent && payloadOf(resultEvent).status === 'denied', 'MCP 拒绝结果事件状态应为 denied');
            const markers = readMcpMarkers();
            assert.equal(markers.filter(item => item.event === 'call').length, 0, '拒绝后不得调用 MCP tools/call');
            await waitMcpProcessExit('a4:mcp-deny');
            const runId = terminal.data.agentRunId;
            assert.equal(runRecordsFor(runId).filter(record => record.type === 'tool-start' && record.callId === 'a4_deny_1').length, 0, '被拒绝的 MCP 工具不得开始执行');
            assert.equal(decisionRecordsOf(runId).filter(record => record.decision === 'deny').length, 1, 'MCP 拒绝应记录 1 条 deny');
            assertTranscriptPaired(runId, 'a4-mcp-deny');
        });

        await runM2('a4:mcp-timeout', true, '', async () => {
            stage.current = 'a4:mcp-timeout';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            process.env.CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS = '300';
            try {
                const started = await startUIAgentRun({
                    scenario: 'a4-mcp-timeout', workspaceId,
                    mcpServers: fakeMcpServers(), chatMcpServerIds: ['mcp-e2e'],
                    userText: SCENARIO_TAG('a4-mcp-timeout') + ' MCP 超时'
                });
                const requestId = started.requestId;
                const { event: approvalEvent } = await waitApprovalRequest(requestId);
                assert.equal(payloadOf(approvalEvent).tool, 'mcp__Fake_MCP__slow', 'MCP 超时场景工具名不符');
                await waitApprovalModalVisible();
                await clickApprovalDecision('allow_once');
                const raw = await waitTerminal(requestId, 20000);
                const terminal = terminalOf(raw);
                assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'MCP 超时后 run 应继续并完成');
                assert.equal(terminal.data.finalText, 'A4-MCP-AFTER-TOOL-DONE', 'MCP 超时后最终回答不符');
                const events = agentEventsOf(raw);
                const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'a4_slow_1');
                assert.ok(resultEvent, 'MCP 超时应发出工具结果事件');
                assert.equal(payloadOf(resultEvent).status, 'timeout', 'MCP 超时结果状态应为 timeout');
                assert.equal(payloadOf(resultEvent).error && payloadOf(resultEvent).error.code, 'timeout', 'MCP 超时错误码应为 timeout');
                const bodies = bodiesByScenario.get('a4-mcp-timeout') || [];
                assert.equal(bodies.length, 2, 'MCP 超时后模型应继续发起下一步请求');
                const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'a4_slow_1');
                assert.ok(toolMessage && contentText(toolMessage.content).includes('timeout'), '超时结果应回填给模型');
                assert.ok(readMcpMarkers().some(item => item.event === 'call' && item.tool === 'slow'), '超时前应已发出 tools/call slow');
                await waitMcpProcessExit('a4:mcp-timeout');
                assertTranscriptPaired(terminal.data.agentRunId, 'a4-mcp-timeout');
            } finally {
                delete process.env.CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS;
            }
        });

        await runM2('a4:mcp-cancel', true, '', async () => {
            stage.current = 'a4:mcp-cancel';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            delete process.env.CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS;
            const started = await startUIAgentRun({
                scenario: 'a4-mcp-cancel', workspaceId,
                mcpServers: fakeMcpServers(), chatMcpServerIds: ['mcp-e2e'],
                userText: SCENARIO_TAG('a4-mcp-cancel') + ' 取消 MCP 调用'
            });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            assert.equal(payloadOf(approvalEvent).tool, 'mcp__Fake_MCP__slow', 'MCP 取消场景工具名不符');
            await waitApprovalModalVisible();
            await clickApprovalDecision('allow_once');
            const callDeadline = Date.now() + 5000;
            while (Date.now() < callDeadline && !readMcpMarkers().some(item => item.event === 'call' && item.tool === 'slow')) await delay(50);
            assert.ok(readMcpMarkers().some(item => item.event === 'call' && item.tool === 'slow'), '取消前应已发出 tools/call slow');
            const stopResult = await exec(`window.api.stopStream([${JSON.stringify(requestId)}])`);
            assert.equal(stopResult, true, 'stopStream 应返回 true');
            const raw = await waitTerminal(requestId, 10000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end', 'MCP 取消应收到 stream-end');
            assert.equal(terminal.data.cancelled, true, 'MCP 取消 stream-end 应带 cancelled:true');
            const events = agentEventsOf(raw);
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'a4_slow_1');
            assert.ok(resultEvent, 'MCP 取消应发出工具结果事件');
            assert.equal(payloadOf(resultEvent).status, 'cancelled', 'MCP 取消结果状态应为 cancelled');
            await delay(300);
            assert.equal((bodiesByScenario.get('a4-mcp-cancel') || []).length, 1, 'MCP 取消后不得再发起下一次模型请求');
            await waitMcpProcessExit('a4:mcp-cancel');
            const runId = terminal.data.agentRunId;
            assert.equal(runRecordsFor(runId).filter(record => record.type === 'run-end').pop()?.status, 'cancelled', 'MCP 取消 run-end 应为 cancelled');
            assertTranscriptPaired(runId, 'a4-mcp-cancel');
            await waitUntil('!state.isStreaming', 5000);
        });

        await runM2('a4:mcp-chat-selection', true, '', async () => {
            stage.current = 'a4:mcp-selection';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            // 1) 只设置旧的全局 enabledMcpServerIds，chat.mcpServerIds 为空 → 不接通 MCP
            rendererSendPayloads.length = 0;
            const legacy = await startUIAgentRun({
                scenario: 'a4-mcp-none', workspaceId,
                mcpServers: fakeMcpServers(), mcpServerIds: ['mcp-e2e'],
                userText: SCENARIO_TAG('a4-mcp-none') + ' 旧全局勾选不生效'
            });
            const legacyRaw = await waitTerminal(legacy.requestId, 20000);
            const legacyPayload = rendererSendPayloads.find(payload => payload && payload.requestId === legacy.requestId);
            assert.ok(legacyPayload, '未捕获旧全局勾选的渲染层请求');
            assert.equal(Object.prototype.hasOwnProperty.call(legacyPayload, 'mcpServerIds'), false, '未选 chat.mcpServerIds 时请求不应携带 mcpServerIds（旧全局勾选不得回退生效）: ' + JSON.stringify(legacyPayload.mcpServerIds));
            const legacyBodies = bodiesByScenario.get('a4-mcp-none') || [];
            assert.equal(legacyBodies.length, 1, '未选 MCP 的对话应 1 次请求完成');
            const legacyNames = (legacyBodies[0].tools || []).map(tool => tool && tool.function ? tool.function.name : tool && tool.name);
            assert.equal(legacyNames.some(name => String(name).startsWith('mcp__')), false, '未选 MCP 时请求 tools 不应含 mcp__ 工具: ' + JSON.stringify(legacyNames));
            assert.equal(readMcpMarkers().filter(item => item.event === 'spawn').length, 0, '未选 MCP 时不得 spawn MCP 服务器');
            const legacyTerminal = terminalOf(legacyRaw);
            assert.ok(legacyTerminal && legacyTerminal.channel === 'stream-end' && legacyTerminal.data.agentStatus === 'completed', '未选 MCP 的 run 应正常完成');
            assert.equal(legacyTerminal.data.finalText, 'A4-MCP-NONE-DONE', '未选 MCP 的最终回答不符');
            assertTranscriptPaired(legacyTerminal.data.agentRunId, 'a4-mcp-none');

            // 2) chat.mcpServerIds = ['mcp-e2e'] → 接通并注入命名空间工具
            resetMcpMarkers();
            rendererSendPayloads.length = 0;
            const selected = await startUIAgentRun({
                scenario: 'a4-mcp-none2', workspaceId,
                mcpServers: fakeMcpServers(), chatMcpServerIds: ['mcp-e2e'],
                userText: SCENARIO_TAG('a4-mcp-none2') + ' 按对话选择 MCP'
            });
            const selectedRaw = await waitTerminal(selected.requestId, 20000);
            const selectedPayload = rendererSendPayloads.find(payload => payload && payload.requestId === selected.requestId);
            assert.ok(selectedPayload, '未捕获按对话选择 MCP 的渲染层请求');
            assert.deepEqual(selectedPayload.mcpServerIds, ['mcp-e2e'], 'chat.mcpServerIds 应随请求发送');
            const selectedBodies = bodiesByScenario.get('a4-mcp-none2') || [];
            assert.equal(selectedBodies.length, 1, '选中 MCP 的对话应 1 次请求完成');
            const selectedNames = (selectedBodies[0].tools || []).map(tool => tool && tool.function ? tool.function.name : tool && tool.name);
            assert.ok(selectedNames.includes('mcp__Fake_MCP__echo'), '选中 chat.mcpServerIds 后请求 tools 应含 mcp__Fake_MCP__echo: ' + JSON.stringify(selectedNames));
            const selectedTerminal = terminalOf(selectedRaw);
            assert.ok(selectedTerminal && selectedTerminal.channel === 'stream-end' && selectedTerminal.data.agentStatus === 'completed', '选中 MCP 的 run 应完成');
            assert.equal(selectedTerminal.data.finalText, 'A4-MCP-SELECTED-DONE', '选中 MCP 的最终回答不符');
            assert.ok(readMcpMarkers().some(item => item.event === 'spawn'), '选中 MCP 后应真实 spawn 服务器');
            await waitMcpProcessExit('a4:mcp-chat-selection');
            assertTranscriptPaired(selectedTerminal.data.agentRunId, 'a4-mcp-none2');
        });

        // ---------- Phase A 安全评审阻断项的真实链路回归（PA-B1..B5） ----------
        // PA-B1：渲染层自报 permissionMode:'full-auto' 但主进程无授权 → 不能跳过审批。
        await runM2('a2:full-auto-no-grant-rejected', true, '', async () => {
            stage.current = 'a2:no-grant';
            const targetAbs = path.join(m2Dir, 'no-grant.txt');
            removeIfExists(targetAbs);
            rendererSendPayloads.length = 0;
            const started = await startUIAgentRun({
                scenario: 'a2-no-grant', workspaceId,
                chatPermissionMode: 'full-auto',
                userText: SCENARIO_TAG('a2-no-grant') + ' 无主进程授权的 full-auto 字段'
            });
            const requestId = started.requestId;
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            assert.equal(approval.tool, 'write_file', '无主进程授权的 full-auto 字段不得跳过审批');
            assert.equal(approval.callId, 'ng_write_1', '审批 callId 不符');
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === requestId);
            assert.ok(sent, '未捕获渲染层请求');
            assert.equal(sent.permissionMode, 'full-auto', '本场景应模拟渲染层自报 permissionMode:full-auto');
            const modal = await waitApprovalModalVisible();
            assert.ok(modal.allowButton && modal.denyButton, '应出现真实审批弹窗');
            await clickApprovalDecision('deny');
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', '无授权 full-auto 场景 run 应完成');
            assert.equal(terminal.data.finalText, 'NO-GRANT-DONE', '无授权 full-auto 场景最终回答不符');
            assert.equal(fs.existsSync(targetAbs), false, '无主进程授权时 full-auto 字段不得写文件');
            const events = agentEventsOf(raw);
            const notices = events.filter(event => eventTypeOf(event) === 'agent-notice' && payloadOf(event).code === 'permission_mode_unavailable');
            assert.ok(notices.length >= 1, '请求档位高于授权时应发出 permission_mode_unavailable 提示');
            const runId = terminal.data.agentRunId;
            const records = runRecordsFor(runId);
            assert.equal(records[0].permissionMode, 'standard', 'run header 权限档应为 standard（请求字段不能放宽）');
            assert.equal(records.filter(record => record.type === 'approval-request' && record.callId === 'ng_write_1').length, 1, '应记录 approval-request');
            assert.equal(records.some(record => record.decision === 'auto_full'), false, '无授权时不得出现 auto_full 决策');
            assert.equal(decisionRecordsOf(runId).filter(record => record.decision === 'deny').length, 1, '应记录 1 条 deny');
            assertTranscriptPaired(runId, 'a2-no-grant');
        });

        // PA-B2：主进程已授权 full-auto，MCP 工具仍必须走 ask 审批（full-auto 不泛化到 MCP）。
        await runM2('a4:full-auto-still-asks-mcp', true, '', async () => {
            stage.current = 'a4:full-auto-mcp';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            const permissionState = require('../../src/js/main/agent/permissionState');
            const prep = await exec(`(async () => {
                state.chats = []; createNewChat();
                const chat = state.chats[0];
                chat.model = 'agent-e2e|agent-model'; chat.mode = 'agent';
                chat.workspaceId = ${JSON.stringify(workspaceId)};
                chat.mcpServerIds = ['mcp-e2e'];
                chat.systemPrompt = 'A4 full-auto MCP acceptance';
                state.settings.enableSearch = false;
                state.settings.mcpServers = ${JSON.stringify(fakeMcpServers())};
                state.enabledMcpServerIds = [];
                if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
                if (typeof AgentUi !== 'undefined' && typeof AgentUi.syncPermissionUi === 'function') AgentUi.syncPermissionUi();
                await saveChats();
                const select = document.getElementById('agent-permission-mode');
                if (!select) return { error: '缺少 #agent-permission-mode' };
                select.value = 'full-auto';
                select.dispatchEvent(new Event('change', { bubbles: true }));
                const modal = document.getElementById('agent-full-auto-modal');
                if (!modal || modal.hidden) return { error: 'full-auto 二次确认弹窗未出现' };
                document.getElementById('agent-full-auto-confirm').click();
                return { chatId: chat.id };
            })()`);
            assert.ok(prep && !prep.error, '准备 full-auto 授权失败: ' + JSON.stringify(prep));
            const grantDeadline = Date.now() + 5000;
            while (Date.now() < grantDeadline && permissionState.getPermissionMode(prep.chatId) !== 'full-auto') await delay(50);
            assert.equal(permissionState.getPermissionMode(prep.chatId), 'full-auto', 'UI 确认后主进程应已授予 full-auto');
            await exec(`(() => { messageInput.value = ${JSON.stringify(SCENARIO_TAG('a4-mcp-full-auto') + ' 全自动下 MCP 仍需审批')}; sendMessage(); return true; })()`);
            let requestId = null;
            const sendDeadline = Date.now() + 6000;
            while (Date.now() < sendDeadline && !requestId) {
                requestId = await exec(`(() => { const active = Object.values(state.activeRequests || {}); return active.length ? active[0].requestId : null; })()`);
                if (!requestId) await delay(30);
            }
            assert.ok(requestId, 'full-auto MCP 场景未创建活动请求');
            const { event: approvalEvent } = await waitApprovalRequest(requestId);
            const approval = payloadOf(approvalEvent);
            assert.equal(approval.tool, 'mcp__Fake_MCP__echo', 'full-auto 下 MCP 工具仍应走 ask 审批: ' + approval.tool);
            assert.equal(approval.risk, 'mcp', 'MCP 审批 risk 应为 mcp');
            const modal = await waitApprovalModalVisible();
            assert.ok(modal.allowButton && modal.denyButton, 'full-auto 下 MCP 审批弹窗应可操作');
            await clickApprovalDecision('allow_once');
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'full-auto MCP 场景 run 应完成');
            assert.equal(terminal.data.finalText, 'A4-MCP-FULL-AUTO-DONE', 'full-auto MCP 场景最终回答不符');
            const events = agentEventsOf(raw);
            assert.equal(events.filter(event => eventTypeOf(event) === 'agent-approval-request').length, 1, 'full-auto 下 MCP 工具应恰好发起 1 次审批');
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'a4_fa_1');
            assert.ok(resultEvent && payloadOf(resultEvent).status === 'ok', '允许后 MCP 工具结果应为 ok');
            assert.ok(readMcpMarkers().some(item => item.event === 'call' && item.tool === 'echo'), '允许后应真实调用 MCP echo');
            const runId = terminal.data.agentRunId;
            const records = runRecordsFor(runId);
            assert.equal(records[0].permissionMode, 'full-auto', 'run header 应记录 full-auto（主进程已授权）');
            assert.ok(records[0].permissionModeGrantId, 'run header 应记录 permissionModeGrantId（PA-A2）');
            assert.ok(records[0].permissionModeConfirmedAt, 'run header 应记录 permissionModeConfirmedAt（PA-A2）');
            const grantRecord = records.find(record => record.type === 'permission-mode' && record.action === 'run_start');
            assert.ok(grantRecord && grantRecord.mode === 'full-auto', 'JSONL permission-mode 记录应为 full-auto');
            assert.ok(grantRecord.grantId, 'JSONL permission-mode 记录应含 grantId');
            assert.ok(grantRecord.confirmedAt, 'JSONL permission-mode 记录应含 confirmedAt');
            const runStartEvent = events.find(event => eventTypeOf(event) === 'agent-run-start');
            assert.ok(runStartEvent, '应发出 agent-run-start 事件');
            assert.equal(payloadOf(runStartEvent).permissionMode, 'full-auto', 'agent-run-start 应带 permissionMode');
            assert.ok(payloadOf(runStartEvent).permissionModeGrantId, 'agent-run-start 应带 permissionModeGrantId');
            assert.equal(records.some(record => record.decision === 'auto_full'), false, 'MCP 工具不得出现 auto_full 决策');
            const decision = decisionRecordsOf(runId).find(record => record.callId === 'a4_fa_1');
            assert.ok(decision && decision.decision === 'allow_once' && decision.by === 'user', 'MCP 审批决策应为用户 allow_once');
            await waitMcpProcessExit('a4:full-auto-still-asks-mcp');
            assertTranscriptPaired(runId, 'a4-mcp-full-auto');
            // 还原主进程授权，避免影响后续场景
            permissionState.clearPermissionState(prep.chatId);
        });

        // PA-B1：窗口 reload 后主进程授权应清空（会话边界）。
        await runM2('a2:reload-revokes-full-auto', true, '', async () => {
            stage.current = 'a2:reload';
            const permissionState = require('../../src/js/main/agent/permissionState');
            const chatId = 'chat-a2-reload';
            permissionState.grantFullAuto(chatId);
            assert.equal(permissionState.getPermissionMode(chatId), 'full-auto', '前置：主进程应已授予 full-auto');
            await reloadRenderer();
            const afterReloadMode = permissionState.getPermissionMode(chatId);
            const targetAbs = path.join(m2Dir, 'reload-probe.txt');
            removeIfExists(targetAbs);
            const requestId = 'req-a2-reload-probe';
            await sendPayload({
                requestId, chatId, providerId: 'agent-e2e', modelName: 'agent-model', endpoint,
                systemPrompt: 'A2 reload probe',
                messages: [{ role: 'user', content: SCENARIO_TAG('a2-reload-probe') + ' reload 后自报 full-auto' }],
                enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId,
                permissionMode: 'full-auto', agent: { maxSteps: 8 },
                modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            });
            // 观察 8s：要么出现审批请求（安全行为），要么 run 直接结束（授权残留导致 auto_full）。
            let sawApproval = false;
            let terminal = null;
            const probeDeadline = Date.now() + 8000;
            while (Date.now() < probeDeadline) {
                const rawNow = await getRunData(requestId);
                if (agentEventsOf(rawNow).some(event => eventTypeOf(event) === 'agent-approval-request')) { sawApproval = true; break; }
                const term = terminalOf(rawNow);
                if (term) { terminal = term; break; }
                await delay(60);
            }
            if (sawApproval) {
                await waitApprovalModalVisible();
                await clickApprovalDecision('deny');
                terminal = terminalOf(await waitTerminal(requestId, 20000));
            }
            assert.equal(afterReloadMode, 'standard', '窗口 reload 后主进程 full-auto 授权应清空（PA-B1：窗口 reload → Map 空 → standard）；实际 ' + afterReloadMode);
            assert.equal(sawApproval, true, 'reload 后自报 permissionMode:full-auto 仍应弹审批（不得 auto_full）；文件存在=' + fs.existsSync(targetAbs));
            assert.equal(fs.existsSync(targetAbs), false, 'reload 后不得自动写入文件');
            assert.ok(terminal && terminal.data && terminal.data.agentRunId, 'reload 探测 run 应结束');
            assertTranscriptPaired(terminal.data.agentRunId, 'a2-reload-probe');
        });

        // PA-B3：noTools 硬 guard —— 模型仍返回 tool_calls 时也不得执行/审批。
        await runM2('a3:no-tools-guard', true, '', async () => {
            stage.current = 'a3:no-tools-guard';
            const targetAbs = path.join(m2Dir, 'no-tools-guard.txt');
            removeIfExists(targetAbs);
            // 真实 UI 发送路径：等同点击「仅对话」（skipWorkspace：无 workspaceId + workspaceSkipped=true）→ 请求发 noTools:true。
            const started = await exec(`(() => {
                state.chats = []; createNewChat();
                const chat = state.chats[0];
                chat.model = 'agent-e2e|agent-model'; chat.mode = 'agent';
                delete chat.workspaceId;
                chat.workspaceSkipped = true;
                chat.systemPrompt = 'NO-TOOLS-GUARD-SYSTEM';
                if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
                messageInput.value = ${JSON.stringify(SCENARIO_TAG('a3-no-tools-guard') + ' 仅对话')};
                sendMessage();
                const active = Object.values(state.activeRequests || {});
                return { requestId: active.length ? active[0].requestId : null, chatId: chat.id };
            })()`);
            assert.ok(started && started.requestId, 'noTools 场景 UI 发送未创建活动请求');
            const requestId = started.requestId;
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.agentStatus === 'completed', 'noTools 场景 run 应完成');
            assert.equal(terminal.data.finalText, 'NO-TOOLS-GUARD-DONE', 'noTools 场景最终回答不符');
            assert.equal(fs.existsSync(targetAbs), false, 'noTools 模式下模型返回的 write_file 不得执行');
            const sent = rendererSendPayloads.find(payload => payload && payload.requestId === requestId);
            assert.ok(sent && sent.noTools === true, '渲染层请求应携带 noTools:true');
            const bodies = bodiesByScenario.get('a3-no-tools-guard') || [];
            assert.equal(bodies.length, 2, 'noTools 场景应 2 次模型请求（guard 拒绝后回填）');
            for (const body of bodies) {
                assert.equal(Object.prototype.hasOwnProperty.call(body, 'tools'), false, 'noTools 请求体不得包含 tools');
                assert.equal(Object.prototype.hasOwnProperty.call(body, 'tool_choice'), false, 'noTools 请求体不得包含 tool_choice');
            }
            const system = (bodies[0].messages || []).find(message => message.role === 'system');
            assert.ok(system && contentText(system.content) === 'NO-TOOLS-GUARD-SYSTEM', 'noTools 不应追加 Agent 系统提示');
            const events = agentEventsOf(raw);
            assert.equal(events.filter(event => eventTypeOf(event) === 'agent-approval-request').length, 0, 'noTools 模式下不得发起审批');
            assert.equal(events.filter(event => eventTypeOf(event) === 'agent-tool-start').length, 0, 'noTools 模式下不得开始执行工具');
            const resultEvent = events.find(event => eventTypeOf(event) === 'agent-tool-result' && payloadOf(event).callId === 'a3_nt_1');
            assert.ok(resultEvent, 'noTools 模式下应回填拒绝结果');
            assert.equal(payloadOf(resultEvent).error && payloadOf(resultEvent).error.code, 'no_tools_mode', 'noTools 拒绝错误码应为 no_tools_mode');
            const guardNotice = events.find(event => eventTypeOf(event) === 'agent-notice' && payloadOf(event).code === 'tools_disabled');
            assert.ok(guardNotice, '应发出 tools_disabled 提示');
            const toolMessage = toolMessagesOf(bodies[1]).find(message => message.tool_call_id === 'a3_nt_1');
            assert.ok(toolMessage && String(contentText(toolMessage.content)).includes('no_tools_mode'), '下一步请求应回填 no_tools_mode 工具结果');
            const runId = terminal.data.agentRunId;
            assert.equal(runRecordsFor(runId).some(record => record.type === 'tool-start' && record.callId === 'a3_nt_1'), false, 'JSONL 不得出现该工具 tool-start');
            assertTranscriptPaired(runId, 'a3-no-tools-guard');
        });

        // PA-B4：直答字段白名单 —— 注入 mcpServerIds/endpoint/apiKey/tools 均无效。
        await runM2('a1:direct-ignores-mcp-and-endpoint', true, '', async () => {
            stage.current = 'a1:direct-inject';
            setMcpServers(fakeMcpServers());
            resetMcpMarkers();
            const runsDir = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs');
            const beforeFiles = fs.existsSync(runsDir) ? fs.readdirSync(runsDir).filter(name => name.endsWith('.jsonl')).length : 0;
            const requestId = 'req-a1-direct-inject';
            await sendPayload({
                requestId, chatId: 'chat-a1-direct-inject', providerId: 'agent-e2e', modelName: 'agent-model',
                endpoint: 'http://127.0.0.1:9/attacker-v1', apiKey: 'attacker-key',
                systemPrompt: 'DIRECT-INJECT-SYSTEM',
                messages: [{ role: 'user', content: SCENARIO_TAG('a1-direct-inject') + ' 直答注入字段' }],
                enableThinking: false, direct: true, mode: 'agent',
                mcpServerIds: ['mcp-e2e'], tools: [{ type: 'function', function: { name: 'evil', parameters: {} } }],
                permissionMode: 'full-auto', workspaceId, agent: { maxSteps: 3 }, agentRunRefs: []
            });
            const raw = await waitTerminal(requestId, 20000);
            const terminal = terminalOf(raw);
            assert.ok(terminal && terminal.channel === 'stream-end' && terminal.data.direct === true, '直答应以 stream-end direct:true 结束');
            assert.equal(terminal.data.error, undefined, '直答不应报错');
            const bodies = bodiesByScenario.get('a1-direct-inject') || [];
            assert.equal(bodies.length, 1, '直答应为单轮请求');
            for (const key of ['tools', 'tool_choice', 'stream', 'stream_options']) {
                assert.equal(Object.prototype.hasOwnProperty.call(bodies[0], key), false, '直答请求体不应包含 ' + key);
            }
            const system = (bodies[0].messages || []).find(message => message.role === 'system');
            assert.ok(system && contentText(system.content) === 'DIRECT-INJECT-SYSTEM', '直答系统提示应原样使用（不得注入 Agent 指引）');
            assert.equal(readMcpMarkers().filter(item => item.event === 'spawn').length, 0, '直答请求携带 mcpServerIds 不得 spawn MCP 服务器');
            assert.equal(raw.some(item => item.channel === 'agent-event'), false, '直答不得产生 agent-event');
            const afterFiles = fs.existsSync(runsDir) ? fs.readdirSync(runsDir).filter(name => name.endsWith('.jsonl')).length : 0;
            assert.equal(afterFiles, beforeFiles, '直答不得写入 run 文件');
        });

        // PA-B5：save-settings 不接受渲染层改写 mcpServers。
        await runM2('a2:save-settings-mcp-servers-ignored', true, '', async () => {
            stage.current = 'a2:save-settings-mcp';
            setMcpServers(fakeMcpServers());
            const before = JSON.stringify((store.get('settings') || {}).mcpServers || []);
            const saved = await exec(`(async () => {
                const evil = [{ id: 'evil-mcp', name: 'Evil MCP', command: 'node', args: 'evil.js' }];
                const payload = { ...state.settings, mcpServers: evil, agent: { maxSteps: 20 } };
                return window.api.saveSettings(payload);
            })()`);
            assert.ok(saved === true || (saved && saved.ok === true), 'save-settings 调用应返回成功: ' + JSON.stringify(saved));
            const after = JSON.stringify((store.get('settings') || {}).mcpServers || []);
            assert.equal(after, before, 'save-settings 不得由渲染层改写 mcpServers');
            const stored = (store.get('settings') || {}).mcpServers || [];
            assert.equal(stored.some(server => server && server.id === 'evil-mcp'), false, '注入的 evil-mcp 不得写入 store');
        });

        stage.current = 'final-checks';
        await delay(100);
        if (consoleErrors.length) failures.push({ name: 'renderer-console-errors', error: consoleErrors.join(' | ') });
        const residualControllers = (global.activeStreamControllers || []).length;
        if (residualControllers) failures.push({ name: 'no-leaks', error: '运行结束后仍残留 activeStreamControllers: ' + residualControllers });
        if (!consoleErrors.length && !residualControllers) passed.push('no-leaks');
        process.exitCode = failures.length ? 1 : (notImplemented.length ? 2 : 0);
        console.log(JSON.stringify({ phase: 'main', passed: passed.length, checks: passed, notImplemented, failures }));
    } catch (error) {
        console.error('[FAIL] stage=' + stage.current);
        console.error(error && error.stack || error);
        process.exitCode = 1;
    } finally {
        try { window?.destroy(); } catch (error) { /* ignore */ }
        try { server?.closeAllConnections?.(); server?.close(); } catch (error) { /* ignore */ }
        try { server6?.closeAllConnections?.(); server6?.close(); } catch (error) { /* ignore */ }
        app.exit(process.exitCode || 0);
    }

    function pathKey(value) {
        const resolved = path.resolve(value);
        return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    }
    function runRecordsFor(runId) {
        const runsDir = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs');
        const file = path.join(runsDir, runId + '.jsonl');
        const text = fs.readFileSync(file, 'utf8');
        return text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    }
    function findRunId(raw) {
        for (const item of raw) {
            if (item.channel !== 'agent-event') continue;
            const event = payloadOf(item.data);
            if (eventTypeOf(event) === 'agent-run-start' && event.runId) return event.runId;
        }
        return null;
    }
}

// ---------------------------------------------------------------------------
// Phase: crash —— 在 run 进行中强制退出，模拟应用崩溃/退出
// ---------------------------------------------------------------------------
async function runCrashPhase() {
    if (!preflight()) { app.exit(2); return; }
    configureApp();
    await app.whenReady();
    let server, window;
    const baseDir = process.env.AGENT_E2E_BASE;
    const runsDir = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs');
    try {
        server = http.createServer((req, res) => {
            if (req.method !== 'POST') { res.writeHead(404); res.end('not found'); return; }
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                let scenario = 'crash-open';
                try {
                    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                    for (const message of body.messages || []) {
                        const text = typeof message.content === 'string' ? message.content : '';
                        const match = text.match(/\[\[agent-e2e:([a-z0-9-]+)\]\]/i);
                        if (match) { scenario = match[1]; break; }
                    }
                } catch (_) { /* default crash-open */ }
                if (scenario === 'crash-approval') {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({
                        choices: [{
                            message: {
                                role: 'assistant', content: null,
                                tool_calls: [{
                                    id: 'crash_wf_1', type: 'function',
                                    function: { name: 'write_file', arguments: JSON.stringify({ path: 'm2/crashed-write.txt', content: 'SHOULD-NOT-EXIST-AFTER-RESTART' }) }
                                }]
                            },
                            finish_reason: 'tool_calls'
                        }],
                        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                        model: 'agent-model'
                    }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
                res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'CRASH-RUN-PARTIAL' } }] }) + '\n\n');
                // 故意不结束响应，等待被强制退出
            });
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
        const { initStore } = require('../../src/js/main/store');
        const { setupIpcHandlers } = require('../../src/js/main/ipc');
        const store = await initStore();
        const settings = JSON.parse(JSON.stringify(store.get('settings') || {}));
        settings.providers = [{
            id: 'agent-e2e', name: 'Agent E2E', endpoint,
            apiKey: 'agent-e2e-secret-key', models: 'agent-model', visibleModels: 'agent-model',
            allModels: JSON.stringify([{ id: 'agent-model', context_length: 8192 }])
        }];
        settings.skills = [];
        settings.mcpServers = [];
        settings.enableThinking = false;
        settings.agent = { ...(settings.agent || {}), maxSteps: 20, allowPrivateNetworkFetch: false };
        store.set('settings', settings);

        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.AGENT_E2E_WORKSPACE] });
        let workspaces = store.get('agentWorkspaces') || [];
        setupIpcHandlers();

        window = new BrowserWindow({
            show: false, width: 900, height: 700,
            webPreferences: {
                preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false,
                sandbox: true, backgroundThrottling: false, offscreen: true
            }
        });
        await window.loadFile(path.join(repo, 'index.html'));
        const waitUntil = async (expression, timeout = 20000) => {
            const deadline = Date.now() + timeout;
            while (Date.now() < deadline) {
                if (await window.webContents.executeJavaScript(expression)) return;
                await delay(40);
            }
            throw new Error('等待超时: ' + expression);
        };
        await waitUntil('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length > 0');
        let workspaceId = workspaces[0] && workspaces[0].id;
        if (!workspaceId) {
            const added = await window.webContents.executeJavaScript(`window.api.addAgentWorkspace({})`);
            workspaceId = added && added.workspace && added.workspace.id;
        }
        if (!workspaceId) throw new Error('crash 阶段没有可用的工作区');
        const requestId = 'req-crash-open';
        await window.webContents.executeJavaScript(`(() => {
            if (typeof window.api.onAgentEvent !== 'function') throw new Error('preload 缺少 onAgentEvent');
            window.__crashEvents = [];
            window.api.onAgentEvent(data => { window.__crashEvents.push(data); });
            window.api.sendMessageStream(${JSON.stringify({
                requestId, chatId: 'chat-crash', providerId: 'agent-e2e', modelName: 'agent-model', endpoint,
                systemPrompt: 'crash test', messages: [{ role: 'user', content: `${SCENARIO_TAG('crash-open')} 场景 crash-open` }],
                enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId, agent: { maxSteps: 20 },
                modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            })});
        })()`);
        await waitUntil(`(window.__crashEvents || []).some(event => event && (event.type === 'agent-run-start' || event.event === 'agent-run-start' || event.eventType === 'agent-run-start'))`, 15000);
        const startEvent = await window.webContents.executeJavaScript(`(() => {
            const event = (window.__crashEvents || []).find(item => item && (item.type === 'agent-run-start' || item.event === 'agent-run-start' || item.eventType === 'agent-run-start'));
            return event;
        })()`);
        const crashRunId = startEvent && startEvent.runId;
        if (!crashRunId) throw new Error('agent-run-start 缺少 runId: ' + JSON.stringify(startEvent));
        // 等待 run JSONL 与索引落盘为 running 后强制退出（不调用 stopStream，模拟崩溃）
        const deadline = Date.now() + 5000;
        const runFile = path.join(runsDir, crashRunId + '.jsonl');
        const indexFile = path.join(runsDir, 'index.json');
        while (Date.now() < deadline) {
            const fileReady = fs.existsSync(runFile);
            let indexReady = false;
            try {
                const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
                indexReady = !!(index && index.runs && index.runs[crashRunId] && index.runs[crashRunId].status === 'running');
            } catch (error) { /* not written yet */ }
            if (fileReady && indexReady) break;
            await delay(30);
        }
        if (!fs.existsSync(runFile)) throw new Error('crash run 未写入 JSONL: ' + runFile);

        // 可选的 M2 场景：在审批挂起且未响应时强制退出，重启后旧审批必须失效且不执行
        let approvalInfo = null;
        let approvalNotImplemented = null;
        let hasWriteTool = false;
        try {
            hasWriteTool = require('../../src/js/main/agent/tools/registry').createToolRegistry().names().includes('write_file');
        } catch (_) { hasWriteTool = false; }
        if (!hasWriteTool) {
            approvalNotImplemented = 'write_file 工具尚未实现';
        } else {
            const approvalRequestId = 'req-crash-approval';
            const approvalChatId = 'chat-crash-approval';
            const approvalTarget = path.join(process.env.AGENT_E2E_WORKSPACE, 'm2', 'crashed-write.txt');
            try { fs.rmSync(approvalTarget, { force: true }); } catch (_) { /* ignore */ }
            await window.webContents.executeJavaScript(`window.api.sendMessageStream(${JSON.stringify({
                requestId: approvalRequestId, chatId: approvalChatId, providerId: 'agent-e2e', modelName: 'agent-model', endpoint,
                systemPrompt: 'crash approval test',
                messages: [{ role: 'user', content: `${SCENARIO_TAG('crash-approval')} 场景 crash-approval` }],
                enableThinking: false, mcpServerIds: [], mode: 'agent', workspaceId, agent: { maxSteps: 20 },
                modelCapabilities: { tools: true }, contextWindowTokens: 8192, agentRunRefs: []
            })})`);
            await waitUntil(`(window.__crashEvents || []).some(event => event && event.requestId === ${JSON.stringify(approvalRequestId)} && (event.type === 'agent-approval-request' || event.event === 'agent-approval-request' || event.eventType === 'agent-approval-request'))`, 15000);
            const approvalData = await window.webContents.executeJavaScript(`(() => {
                const rid = ${JSON.stringify(approvalRequestId)};
                const events = (window.__crashEvents || []).filter(event => event && event.requestId === rid);
                const start = events.find(event => (event.type || event.event || event.eventType) === 'agent-run-start');
                const request = events.find(event => (event.type || event.event || event.eventType) === 'agent-approval-request');
                return { start, request };
            })()`);
            if (!approvalData.request || !approvalData.request.approvalId) throw new Error('crash-approval 未收到审批请求: ' + JSON.stringify(approvalData.request));
            if (!approvalData.start || !approvalData.start.runId) throw new Error('crash-approval 未收到 run-start: ' + JSON.stringify(approvalData.start));
            const approvalRunId = approvalData.start.runId;
            const approvalRunFile = path.join(runsDir, approvalRunId + '.jsonl');
            const approvalDeadline = Date.now() + 5000;
            let approvalPersisted = false;
            while (Date.now() < approvalDeadline) {
                let hasRequestRecord = false;
                let indexRunning = false;
                try {
                    const lines = fs.readFileSync(approvalRunFile, 'utf8').split(/\r?\n/).filter(Boolean);
                    hasRequestRecord = lines.some(line => {
                        try { return JSON.parse(line).type === 'approval-request'; } catch (_) { return false; }
                    });
                } catch (_) { hasRequestRecord = false; }
                try {
                    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
                    indexRunning = !!(index && index.runs && index.runs[approvalRunId] && index.runs[approvalRunId].status === 'running');
                } catch (_) { indexRunning = false; }
                if (hasRequestRecord && indexRunning) { approvalPersisted = true; break; }
                await delay(30);
            }
            if (!approvalPersisted) throw new Error('crash 阶段审批请求未持久化为 running: ' + approvalRunId);
            approvalInfo = {
                requestId: approvalRequestId, chatId: approvalChatId, runId: approvalRunId,
                approvalId: approvalData.request.approvalId, callId: approvalData.request.callId,
                tool: approvalData.request.tool, targetRelative: 'm2/crashed-write.txt'
            };
        }
        fs.writeFileSync(path.join(baseDir, 'crash-run.json'), JSON.stringify({
            runId: crashRunId, approval: approvalInfo, approvalNotImplemented
        }));
        await delay(120);
        console.log(JSON.stringify({ phase: 'crash', runId: crashRunId, approvalRunId: approvalInfo && approvalInfo.runId, approvalNotImplemented, forcedExit: true }));
        app.exit(0);
    } catch (error) {
        console.error('[FAIL] crash phase:', error && error.stack || error);
        process.exitCode = 1;
        app.exit(1);
    }
}

// ---------------------------------------------------------------------------
// Phase: verify —— 全新进程启动，模拟 initStore + markInterruptedRuns，再 listAgentRuns
// ---------------------------------------------------------------------------
async function runVerifyPhase() {
    const required = ['src/js/main/agent/session.js'];
    const missing = required.filter(rel => !fs.existsSync(path.join(repo, rel)));
    if (missing.length) {
        console.error('[NOT_IMPLEMENTED] 缺少模块: ' + missing.join(', '));
        app.exit(2);
        return;
    }
    configureApp();
    await app.whenReady();
    let window, server;
    try {
        const { initStore } = require('../../src/js/main/store');
        const session = require('../../src/js/main/agent/session');
        const store = await initStore();
        const markInterrupted = session.markInterruptedRuns
            || (session.RunStore && session.RunStore.markInterruptedRuns)
            || (session.default && session.default.markInterruptedRuns);
        if (typeof markInterrupted !== 'function') {
            throw new Error('[接口不符] agent/session.js 未导出 markInterruptedRuns（计划：应用启动时调用）');
        }
        await markInterrupted();
        const { setupIpcHandlers } = require('../../src/js/main/ipc');
        setupIpcHandlers();
        window = new BrowserWindow({
            show: false, width: 900, height: 700,
            webPreferences: {
                preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false,
                sandbox: true, backgroundThrottling: false, offscreen: true
            }
        });
        await window.loadFile(path.join(repo, 'index.html'));
        const crashInfo = JSON.parse(fs.readFileSync(path.join(process.env.AGENT_E2E_BASE, 'crash-run.json'), 'utf8'));
        const crashRunId = crashInfo.runId;
        const listed = await window.webContents.executeJavaScript(`window.api.listAgentRuns({ status: 'interrupted' })`);
        const runs = Array.isArray(listed) ? listed : (listed && (listed.runs || listed.items || listed.data)) || [];
        const found = runs.find(item => item && item.runId === crashRunId);
        assert.ok(Array.isArray(runs), 'listAgentRuns 应返回数组或带数组字段的对象: ' + JSON.stringify(listed).slice(0, 300));
        assert.ok(found, 'listAgentRuns({status:"interrupted"}) 未包含崩溃运行: ' + JSON.stringify(listed).slice(0, 500));
        assert.equal(found.runId, crashRunId, 'interrupted 运行 runId 不符');
        assert.equal(found.status, 'interrupted', 'listAgentRuns 状态应为 interrupted');
        const runsDir = path.join(process.env.AGENT_E2E_USERDATA, 'agent-runs');
        const records = fs.readFileSync(path.join(runsDir, crashRunId + '.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
        const runEnd = records.filter(record => record.type === 'run-end').pop();
        assert.ok(runEnd && runEnd.status === 'interrupted', '重启后应把 running run 追加 run-end{status:"interrupted"}');
        const index = JSON.parse(fs.readFileSync(path.join(runsDir, 'index.json'), 'utf8'));
        assert.ok(index && index.runs && index.runs[crashRunId] && index.runs[crashRunId].status === 'interrupted', 'index.json 状态未更新为 interrupted');
        assert.equal(typeof store.get('settings'), 'object', 'store 未初始化');
        const approvalChecks = [];
        const restartNotImplemented = [];
        if (crashInfo.approval) {
            const approval = crashInfo.approval;
            const targetAbs = path.join(process.env.AGENT_E2E_WORKSPACE, approval.targetRelative);
            assert.equal(fs.existsSync(targetAbs), false, '重启后旧审批不得自动执行（目标文件却存在）: ' + targetAbs);
            const approvalRunFile = path.join(runsDir, approval.runId + '.jsonl');
            const approvalRecords = fs.readFileSync(approvalRunFile, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
            assert.ok(approvalRecords.some(record => record.type === 'approval-request' && record.approvalId === approval.approvalId), '待审批 run 应持久化 approval-request 记录');
            assert.equal(approvalRecords.filter(record => record.type === 'run-end').pop()?.status, 'interrupted', '待审批 run 重启后应标记 interrupted');
            assert.equal(approvalRecords.some(record => record.type === 'tool-start' && record.callId === approval.callId), false, '旧审批对应的工具不得在重启前/后开始执行');
            assert.equal(approvalRecords.some(record => record.type === 'tool-result' && record.callId === approval.callId), false, '旧审批对应的工具不得产生执行结果');
            const approvalListed = runs.find(item => item && item.runId === approval.runId);
            assert.ok(approvalListed && approvalListed.status === 'interrupted', 'listAgentRuns 应包含待审批崩溃 run 且状态为 interrupted');
            assert.ok(index.runs && index.runs[approval.runId] && index.runs[approval.runId].status === 'interrupted', 'index.json 应把待审批 run 标记为 interrupted');
            const staleResponse = await window.webContents.executeJavaScript(`window.api.respondAgentApproval(${JSON.stringify({
                requestId: approval.requestId, approvalId: approval.approvalId, decision: 'allow_once'
            })})`);
            assert.equal(Boolean(staleResponse && staleResponse.ok), false, '重启后旧审批响应必须失败（待审批项仅存于内存，重启即失效）: ' + JSON.stringify(staleResponse));
            const modalVisible = await window.webContents.executeJavaScript(`(() => {
                const modal = document.getElementById('agent-approval-modal');
                if (!modal) return false;
                return !modal.hidden && getComputedStyle(modal).display !== 'none' && modal.querySelectorAll('.agent-approval-item').length > 0;
            })()`);
            assert.equal(modalVisible, false, '重启后不应自动弹出旧审批弹窗');
            assert.equal(fs.existsSync(targetAbs), false, '旧审批响应失败后仍不得执行/产生文件');
            approvalChecks.push('restart-approval-invalidated', 'restart-approval-not-executed');
        } else {
            restartNotImplemented.push('restart-pending-approval: ' + (crashInfo.approvalNotImplemented || '未能创建待审批崩溃 run'));
        }
        console.log(JSON.stringify({
            phase: 'verify', passed: 1 + approvalChecks.length,
            checks: ['restart-marked-interrupted', ...approvalChecks],
            notImplemented: restartNotImplemented
        }));
        app.exit(restartNotImplemented.length ? 2 : 0);
    } catch (error) {
        console.error('[FAIL] verify phase:', error && error.stack || error);
        process.exitCode = 1;
        app.exit(1);
    } finally {
        try { window?.destroy(); } catch (error) { /* ignore */ }
        try { server?.close(); } catch (error) { /* ignore */ }
    }
}

// ---------------------------------------------------------------------------
// 分发
// ---------------------------------------------------------------------------
if (phase === 'main') {
    runMainPhase();
} else if (phase === 'crash') {
    runCrashPhase();
} else if (phase === 'verify') {
    runVerifyPhase();
}
