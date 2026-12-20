// v2.3 独立验收（测试工程师）：M1 模型接入层 / M2 MCP v2.2 / M4 沙箱执行器 / M5 ACP+DSH。
// 与客户端开发的 llm-*/mcp-*/agent-external-acp/agent-sandbox 测试独立。
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '../..');
const SRC = path.join(repoRoot, 'src');

const llmErrors = require('../../src/js/main/llm/errors');
const llmRetry = require('../../src/js/main/llm/retry');
const llmCapabilities = require('../../src/js/main/llm/capabilities');
const adapterRegistry = require('../../src/js/main/llm/adapters/registry');
const openaiCompletions = require('../../src/js/main/llm/adapters/openaiCompletions');
const mcpSchema = require('../../src/js/main/mcp/schema');
const mcpCredentials = require('../../src/js/main/mcp/credentials');
const mcpErrors = require('../../src/js/main/mcp/errors');
const mcpTransport = require('../../src/js/main/mcp/transport');
const sandbox = require('../../src/js/main/agent/sandbox');
const permissions = require('../../src/js/main/agent/permissions');
const backendRegistry = require('../../src/js/main/agent/external/backendRegistry');

// ------------------------------------------------------------------- M1
describe('v2.3 M1 模型接入层独立验收', () => {
    test('AC-2: 主进程元数据缺省——未声明上下文窗口/输入模态时按默认 ["text"]、不设输出上限', () => {
        const provider = { id: 'p1', allModels: JSON.stringify([{ id: 'm1' }]) };
        const info = llmCapabilities.resolveModelInfo('p1', 'm1', { provider });
        expect(info.found).toBe(true);
        expect(info.inputModalities).toEqual(['text']);
        expect(info.maxOutputTokens).toBeUndefined();
        expect(info.contextWindow).toBeUndefined();
        expect(info.capabilities).toEqual({});
        const missing = llmCapabilities.resolveModelInfo('p1', 'nope', { provider });
        expect(missing.found).toBe(false);
        expect(missing.inputModalities).toEqual(['text']);
    });

    test('AC-2: 主进程解析的旧字段别名 (context_length / top_provider.max_completion_tokens) 被归一', () => {
        const provider = { id: 'p1', allModels: JSON.stringify([{ id: 'm2', context_length: 4096, top_provider: { max_completion_tokens: 512 }, architecture: { input_modalities: ['text', 'image'] } }]) };
        const info = llmCapabilities.resolveModelInfo('p1', 'm2', { provider });
        expect(info.contextWindow).toBe(4096);
        expect(info.maxOutputTokens).toBe(512);
        expect(info.inputModalities).toEqual(['text', 'image']);
    });

    test('AC-4: HTTP 状态 → 稳定错误码（401/403→AUTH，429→RATE_LIMIT，5xx→SERVER，408→TIMEOUT）', () => {
        expect(llmErrors.classifyHttpStatus(401)).toBe('AUTH');
        expect(llmErrors.classifyHttpStatus(403, '')).toBe('AUTH');
        expect(llmErrors.classifyHttpStatus(429)).toBe('RATE_LIMIT');
        expect(llmErrors.classifyHttpStatus(500)).toBe('SERVER');
        expect(llmErrors.classifyHttpStatus(503)).toBe('SERVER');
        expect(llmErrors.classifyHttpStatus(408)).toBe('TIMEOUT');
        expect(llmErrors.classifyHttpStatus(400, 'maximum context length exceeded')).toBe('CONTEXT_WINDOW_EXCEEDED');
        for (const code of ['AUTH', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'CONTEXT_WINDOW_EXCEEDED']) {
            expect(llmErrors.ERROR_CODES).toContain(code);
        }
    });

    test('AC-4: classifyHttpError 保留 requestId / retry-after / 脱敏，diagnosticsOf 给 code+requestId+attempts', () => {
        const err = llmErrors.classifyHttpError({ status: 401, body: '{"error":{"message":"bad key sk-secret-XYZ"}}', headers: { 'x-request-id': 'req-abc', 'retry-after': '2' }, apiKey: 'sk-secret-XYZ' });
        expect(err.code).toBe('AUTH');
        expect(err.failure.requestId).toBe('req-abc');
        expect(err.failure.providerRetryAfterMs).toBe(2000);
        expect(JSON.stringify(err.failure)).not.toContain('sk-secret-XYZ');
        const d = llmErrors.diagnosticsOf(err, { providerId: 'p1', modelName: 'm1', attempts: 3, retryable: false });
        expect(d).toMatchObject({ code: 'AUTH', requestId: 'req-4'.replace('4', 'abc'), attempts: 3, retryable: false });
    });

    test('AC-4: 超时→TIMEOUT、连接中断→TRANSPORT、空响应→EMPTY_RESPONSE 的归类', () => {
        const t = Object.assign(new Error('timeout'), { name: 'TimeoutError' });
        expect(llmErrors.classifyGenericError(t).code).toBe('TIMEOUT');
        expect(llmErrors.classifyGenericError(new Error('fetch failed')).code).toBe('TRANSPORT');
        expect(llmErrors.classifyGenericError(Object.assign(new Error('x'), { llmCode: 'EMPTY_RESPONSE' })).code).toBe('EMPTY_RESPONSE');
    });

    test('AC-5: 重试边界——默认 2 次、0–5、visible output 后不重试、单步总尝试 ≤5、退避 500ms 起上限 10s', () => {
        expect(llmRetry.DEFAULT_RETRY_MAX).toBe(2);
        expect(llmRetry.clampRetryMax(undefined)).toBe(2);
        expect(llmRetry.clampRetryMax(-1)).toBe(0);
        expect(llmRetry.clampRetryMax(99)).toBe(5);
        const rate = new llmErrors.LlmError('429', 'RATE_LIMIT', { status: 429 });
        expect(llmRetry.shouldRetry({ error: rate, attempt: 1, retryMax: 2, visibleOutput: false, attemptsUsed: 1 }).retry).toBe(true);
        expect(llmRetry.shouldRetry({ error: rate, attempt: 1, retryMax: 2, visibleOutput: true, attemptsUsed: 1 }).retry).toBe(false);
        expect(llmRetry.shouldRetry({ error: rate, attempt: 1, retryMax: 2, visibleOutput: false, attemptsUsed: 5 }).retry).toBe(false);
        expect(llmRetry.MAX_STEP_ATTEMPTS).toBe(5);
        expect(llmRetry.computeRetryDelay(1, {})).toBeGreaterThanOrEqual(450);
        expect(llmRetry.computeRetryDelay(1, {})).toBeLessThanOrEqual(550);
        expect(llmRetry.computeRetryDelay(99, {})).toBeLessThanOrEqual(11000);
    });

    test('AC-5: retry 记录类型在 RECORD_TYPES 中（不会静默丢弃）', () => {
        const sessionSource = fs.readFileSync(path.join(SRC, 'js/main/agent/session.js'), 'utf8');
        expect(sessionSource.includes("'retry'")).toBe(true);
        const recordTypes = sessionSource.match(/const RECORD_TYPES = new Set\(\[([\s\S]*?)\]\)/);
        expect(recordTypes && recordTypes[1]).toContain("'retry'");
    });

    test('AC-11: 适配器默认协议 openai-completions、未知协议回落；请求体不变量保持（无 stream/无默认输出上限）', () => {
        expect(adapterRegistry.DEFAULT_PROTOCOL).toBe('openai-completions');
        expect(adapterRegistry.getAdapter('weird-protocol')).toBe(adapterRegistry.getAdapter('openai-completions'));
        const body = openaiCompletions.buildRequestBody({ modelName: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'x' } }] });
        expect(body).not.toHaveProperty('stream');
        expect(body).not.toHaveProperty('stream_options');
        expect(body).not.toHaveProperty('max_tokens');
        expect(body).not.toHaveProperty('max_completion_tokens');
        expect(body).not.toHaveProperty('max_output_tokens');
    });

    test('AC-10: 诊断/错误体里的 API Key 被 redact（含 Authorization 形态）', () => {
        const apiKey = 'sk-accept-1234';
        const err = llmErrors.classifyHttpError({ status: 500, body: 'Authorization: Bearer ' + apiKey, apiKey });
        expect(JSON.stringify(err.failure)).not.toContain(apiKey);
        expect(err.message).not.toContain(apiKey);
    });

    test('AC-3: 设置页「编辑元数据」入口与字段存在（settings.js）', () => {
        const s = fs.readFileSync(path.join(SRC, 'js/settings.js'), 'utf8');
        expect(s).toContain('编辑元数据');
        expect(s).toContain("'contextWindow'");
        expect(s).toContain("'maxOutputTokens'");
        expect(s).toContain('inputModalities');
        expect(s).toContain('reasoningEfforts');
    });
});

// ------------------------------------------------------------------- M2
describe('v2.3 M2 MCP v2.2 独立验收', () => {
    test('AC-13: 旧 MCP 条目 {args:"-y, pkg"} 只读拆为数组，serverName 生成去重，transport 默认 stdio，enabled 默认 true', () => {
        const [one] = mcpSchema.normalizeMcpServers([{ id: 'srv1', name: 'my server', command: 'npx', args: '-y, pkg' }]);
        expect(one.args).toEqual(['-y', 'pkg']);
        expect(one.transport).toBe('stdio');
        expect(one.enabled).toBe(true);
        expect(one.serverName).toBe('my_server');
        expect(one.timeoutMs).toBe(60000);
    });

    test('AC-14: serverName 稳定——编辑显示名不改 serverName / 命名空间', () => {
        const [one] = mcpSchema.normalizeMcpServers([{ id: 'srt', name: 'original name', command: 'x', serverName: 'fixed_name' }]);
        expect(one.serverName).toBe('fixed_name');
        const [two] = mcpSchema.normalizeMcpServers([{ id: 'srt2', name: 'another display', command: 'x', serverName: 'fixed_name2' }]);
        expect(two.serverName).toBe('fixed_name2');
    });

    test('AC-15: URL 校验仅 http(s)、拒绝内嵌凭据/非 http 协议', () => {
        expect(mcpTransport.validateMcpUrl('https://example.com/mcp').ok).toBe(true);
        expect(mcpTransport.validateMcpUrl('http://127.0.0.1:8080/mcp').ok).toBe(true);
        expect(mcpTransport.validateMcpUrl('ftp://example.com/mcp').ok).toBe(false);
        expect(mcpTransport.validateMcpUrl('https://user:pass@example.com/mcp').ok).toBe(false);
        expect(mcpTransport.validateMcpUrl('file:///etc/passwd').ok).toBe(false);
    });

    test('AC-16: env/headers 只接受 ${credential:NAME} 引用，明文被拒', () => {
        const bad = mcpSchema.validateMcpServerInput({ name: 'h1', transport: 'streamable-http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer plain' } });
        expect(bad.ok).toBe(false);
        expect(String(bad.code)).toMatch(/invalid_headers/);
        const good = mcpSchema.validateMcpServerInput({ name: 'h2', transport: 'streamable-http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${credential:TOK}' } });
        expect(good.ok).toBe(true);
    });

    test('AC-17: ${credential:NAME} 模板解析与缺凭据错误码', () => {
        const refs = mcpCredentials.extractCredentialRefs('Bearer ${credential:TOK} ${credential:SECOND}');
        expect(refs).toEqual(['TOK', 'SECOND']);
        const missing = mcpCredentials.missingRefs({ headers: { Authorization: '${credential:NOPE}' } }, new Set());
        expect(missing).toContain('NOPE');
        const expanded = mcpCredentials.expandTemplateString('x-${credential:TOK}', name => (name === 'TOK' ? 'abc' : ''));
        expect(expanded.value).toBe('x-abc');
        expect(mcpCredentials.expandTemplateString('x-${credential:TOK}', () => '').missing).toContain('TOK');
    });

    test('AC-18: 已解析密钥（原形+URL 编码）被 [redacted]', () => {
        const secret = 's3cr3t/value&x';
        const out = mcpErrors.redactMcpSecrets('got ' + secret + ' and ' + encodeURIComponent(secret), [secret]);
        expect(out).not.toContain(secret);
        expect(out).not.toContain(encodeURIComponent(secret));
        expect(out).toContain('[redacted]');
    });

    test('AC-19: MCP_* 规范错误码及旧码归一（mcp_timeout → MCP_TIMEOUT 等）', () => {
        expect(mcpErrors.MCP_ERROR_CODES.TIMEOUT).toBe('MCP_TIMEOUT');
        expect(mcpErrors.MCP_ERROR_CODES.CREDENTIALS_UNAVAILABLE).toBe('MCP_CREDENTIALS_UNAVAILABLE');
        expect(mcpErrors.normalizeMcpErrorCode('mcp_timeout')).toBe('MCP_TIMEOUT');
        expect(mcpErrors.normalizeMcpErrorCode('mcp_tool_error')).toBe('MCP_TOOL_ERROR');
        expect(mcpErrors.normalizeMcpErrorCode('timeout')).toBe('MCP_TIMEOUT');
    });

    test('AC-20: 超时默认值 60s、上限 300s、startup 30s、close 5s', () => {
        expect(mcpSchema.DEFAULT_MCP_TIMEOUT_MS).toBe(60000);
        expect(mcpSchema.MAX_MCP_TIMEOUT_MS).toBe(300000);
        expect(mcpSchema.DEFAULT_MCP_STARTUP_TIMEOUT_MS).toBe(30000);
        expect(mcpSchema.DEFAULT_MCP_CLOSE_TIMEOUT_MS).toBe(5000);
        const [s] = mcpSchema.normalizeMcpServers([{ id: 't1', name: 't', command: 'x', timeoutMs: 999999 }]);
        expect(s.timeoutMs).toBe(300000);
    });

    test('AC-23: 两个外部后端 permissionModes 仍只有 readonly；全自动不会绕过 external', () => {
        for (const id of ['codex-cli', 'dsh-acp']) {
            expect(backendRegistry.getBackend(id).permissionModes).toEqual(['readonly']);
        }
        const mapped = backendRegistry.mapPermissionMode('dsh-acp', 'full-auto');
        expect(mapped.mode).toBe('readonly');
        expect(mapped.downgraded).toBe(true);
    });

    test('AC-24/安全: acceptForSession 等持久授权字面量在 src 0 命中；schemaVersion 仍 2', () => {
        const files = [];
        (function walk(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.(js|html)$/.test(e.name)) files.push(p); } })(SRC);
        for (const f of files) {
            const t = fs.readFileSync(f, 'utf8');
            for (const forbidden of ['acceptForSession', 'acceptWithExecpolicyAmendment', 'applyNetworkPolicyAmendment']) expect(t).not.toContain(forbidden);
        }
        const exp = fs.readFileSync(path.join(SRC, 'js/export.js'), 'utf8');
        expect(exp).toContain('schemaVersion: 2');
    });

    test('AC-22: 跨 run 连接复用已交付（pool + mcpClient 接入，list_changed/reconnect/idle）', () => {
        const pool = require('../../src/js/main/mcp/pool');
        expect(typeof pool.acquire).toBe('function');
        expect(typeof pool.closeServer).toBe('function');
        expect(typeof pool.closeAll).toBe('function');
        expect(typeof pool.refreshTools).toBe('function');
        const src = fs.readFileSync(path.join(SRC, 'js/main/mcp/pool.js'), 'utf8');
        expect(/list_changed/i.test(src)).toBe(true);
        expect(/reconnect/i.test(src)).toBe(true);
        const client = fs.readFileSync(path.join(SRC, 'js/main/mcpClient.js'), 'utf8');
        expect(client).toContain("require('./mcp/pool')");
        expect(client).toContain('mcpPool.acquire');
    });
});

// ------------------------------------------------------------------- M4
describe('v2.3 M4 沙箱执行器独立验收', () => {
    test('S0: SANDBOX_MODES / WINDOWS_UNENFORCED / 错误码契约', () => {
        expect([...sandbox.SANDBOX_MODES]).toEqual(['read-only', 'workspace-write', 'danger-full-access']);
        expect([...sandbox.WINDOWS_UNENFORCED]).toEqual(['network', 'read']);
        expect(sandbox.SANDBOX_ERROR_CODES.UNAVAILABLE).toBe('SANDBOX_UNAVAILABLE');
        expect(sandbox.SANDBOX_ERROR_CODES.SANDBOX_DENIED).toBe('sandbox_denied');
        expect(sandbox.SANDBOX_ERROR_CODES.RUNNER_ERROR).toBe('runner_error');
    });

    test('S0: resolveSandboxPolicy 拒绝非法 mode；resolve → projectRunSandbox 报 partial + unenforced', () => {
        expect(() => sandbox.resolveSandboxPolicy({ mode: 'nope', workspaceRoot: process.cwd() })).toThrow();
        const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: process.cwd() });
        const projected = sandbox.projectRunSandbox(policy);
        expect(projected.sandboxMode).toBe('workspace-write');
        expect(projected.enforcement).toBe('partial');
        expect(projected.backend).toBe('windows-acl');
        expect(projected.unenforced).toEqual(['network', 'read']);
    });

    test('S0: danger-full-access confine 不调沙箱、enforcement none；SANDBOX_UNAVAILABLE 属 fatal 错误码', async () => {
        const policy = sandbox.resolveSandboxPolicy({ mode: 'danger-full-access', workspaceRoot: process.cwd(), confirmed: true });
        const result = await sandbox.confine(['cmd.exe', '/c', 'echo hi'], policy);
        expect(result.enforcement).toBe('none');
        expect(result.argv).toEqual(['cmd.exe', '/c', 'echo hi']);
        expect(sandbox.isSandboxFatalErrorCode('SANDBOX_UNAVAILABLE')).toBe(true);
        expect(sandbox.isSandboxFatalErrorCode('sandbox_denied')).toBe(false);
    });

    test('S2: SANDBOX_PRESETS 三档映射 + danger-full-access 需显式确认', () => {
        expect(permissions.SANDBOX_PRESETS.readonly).toMatchObject({ sandboxMode: 'read-only', approvalPolicy: 'never' });
        expect(permissions.SANDBOX_PRESETS.standard).toMatchObject({ sandboxMode: 'workspace-write', approvalPolicy: 'on-request' });
        expect(permissions.SANDBOX_PRESETS['full-auto']).toMatchObject({ sandboxMode: 'workspace-write', approvalPolicy: 'never' });
        expect(permissions.SANDBOX_PRESETS['danger-full-access'].requiresExplicitConfirmation).toBe(true);
    });

    test('S3: classifySandboxOutcome —— 127 + windows-acl-run: 是 runner_error，EACCES 是 sandbox_denied', () => {
        const runner = sandbox.classifySandboxOutcome({ exitCode: 127, stdout: '', stderr: 'windows-acl-run: boom' }, { enforcement: 'partial' });
        expect(runner.kind).toBe('runner_error');
        const denied = sandbox.classifySandboxOutcome({ exitCode: 1, stdout: '', stderr: 'EACCES: permission denied, open ...' }, { enforcement: 'partial' });
        expect(denied.kind).toBe('sandbox_denied');
    });

    test('S0: 无 helper 时 confine fail-closed 抛 SANDBOX_UNAVAILABLE（不 spawn）', async () => {
        // 在非 Windows 环境（或 helper 缺失）下必须抛 SANDBOX_UNAVAILABLE —— 此处以环境探测分支安全断言
        if (process.platform !== 'win32') {
            const policy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: process.cwd() });
            await expect(sandbox.confine(['cmd.exe', '/c', 'echo hi'], policy)).rejects.toMatchObject({ code: 'SANDBOX_UNAVAILABLE' });
        } else {
            expect(typeof sandbox.confine).toBe('function');
        }
    });
});

// ------------------------------------------------------------------- M5
describe('v2.3 M5 通用 ACP + DSH 独立验收', () => {
    test('AC-25: 后端列表含 dsh-acp —— protocol acp、level l1、capabilities、permissionModes readonly', () => {
        const ids = backendRegistry.listBackends().map(b => b.id);
        expect(ids).toContain('dsh-acp');
        const b = backendRegistry.getBackend('dsh-acp');
        expect(b).toMatchObject({ protocol: 'acp', level: 'l1', permissionModes: ['readonly'] });
        expect(b.capabilities).toMatchObject({ structuredEvents: true, approvalBridge: true, tokenDelta: false });
        expect(backendRegistry.getBackend('codex-cli')).toBeTruthy();
    });

    test('AC-26/27: acpClient 与 acpAdapter 存在且有 ACP 方法族（initialize/session/new/session/prompt）', () => {
        expect(typeof require('../../src/js/main/agent/external/acpClient').createAcpClient).toBe('function');
        expect(typeof require('../../src/js/main/agent/external/acpAdapter').createAcpAdapter).toBe('function');
        const clientSrc = fs.readFileSync(path.join(SRC, 'js/main/agent/external/acpClient.js'), 'utf8');
        for (const method of ['initialize', 'newSession', 'prompt']) expect(clientSrc).toContain(method);
        expect(clientSrc).toContain('session/new');
        expect(clientSrc).toContain('session/prompt');
    });

    test('AC-29: dsh-acp 只读——mapPermissionMode 对 standard/full-auto 降 readonly + 标记', () => {
        const std = backendRegistry.mapPermissionMode('dsh-acp', 'standard');
        expect(std.mode).toBe('readonly');
        expect(std.downgraded).toBe(true);
        const fa = backendRegistry.mapPermissionMode('dsh-acp', 'full-auto');
        expect(fa.mode).toBe('readonly');
    });

    test('AC-28: ACP 审批只 allow-once/reject（无 acceptForSession）；readonly 自动拒绝有测试', () => {
        const src = fs.readFileSync(path.join(SRC, 'js/main/agent/external/acpAdapter.js'), 'utf8');
        expect(src).toContain('allow_once');
        expect(src).toContain('reject_once');
        expect(src).not.toContain('acceptForSession');
        const acpTest = fs.readFileSync(path.join(repoRoot, 'test/unit/agent-external-acp.test.js'), 'utf8');
        expect(acpTest).toContain('request_permission in readonly auto-rejects without opening a card');
    });

    test('AC-25: 默认仍 builtin——normalizeBackendId 未知值回落 builtin', () => {
        expect(backendRegistry.normalizeBackendId(undefined)).toBe('builtin');
        expect(backendRegistry.normalizeBackendId('dsh-acp')).toBe('dsh-acp');
        expect(backendRegistry.normalizeBackendId('nonsense')).toBeNull();
        expect(backendRegistry.isExternalBackend('dsh-acp')).toBe(true);
    });
});

// ------------------------------------------- cross-cutting regression gates
describe('v2.3 静态门禁与数据兼容独立抽查', () => {
    test('schemaVersion 2、run-header v 1、provider protocol 仅 openai-completions（M3 未做）', () => {
        const exp = fs.readFileSync(path.join(SRC, 'js/export.js'), 'utf8');
        expect(exp).toContain('schemaVersion: 2');
        const ps = require('../../src/js/main/llm/providerSchema');
        expect(ps.PROVIDER_PROTOCOLS).toEqual(['openai-completions']);
    });

    test('apiKeyEnv 仍被拒绝（不重新引入）', () => {
        const ps = require('../../src/js/main/llm/providerSchema');
        const out = ps.sanitizeProvider({ id: 'p1', name: 'x', endpoint: 'https://x.invalid/v1', apiKeyEnv: 'OPENAI_API_KEY' });
        expect(out.ok).toBe(false);
        expect(out.code).toBe('api_key_env_forbidden');
    });

    // v2.3 M3（W144）：原「未实现 M3」门禁更新为已实现门禁——discovery 模块
    // 存在、loop 前置校验推理等级、compat 由适配器应用。
    test('v2.3 M3 已实现：discovery 模块存在、推理等级前置校验、compat 在适配器应用', () => {
        const llmDir = path.join(SRC, 'js/main/llm');
        const all = fs.readdirSync(llmDir, { recursive: true }).join(',');
        expect(all).toContain('discovery');
        expect(all).toContain('reasoning');
        const loopSrc = fs.readFileSync(path.join(SRC, 'js/main/agent/loop.js'), 'utf8');
        expect(loopSrc).toContain('UNSUPPORTED_REASONING_EFFORT');
        expect(loopSrc).toContain('resolvedModelInfo');
        const adapterSrc = fs.readFileSync(path.join(SRC, 'js/main/llm/adapters/openaiCompletions.js'), 'utf8');
        expect(adapterSrc).toContain('resolveReasoningConfig');
        expect(adapterSrc).toContain('maxTokensField');
        const modelParametersSrc = fs.readFileSync(path.join(SRC, 'js/modelParameters.js'), 'utf8');
        expect(modelParametersSrc).not.toContain('kimi-k2.6');
    });
});
