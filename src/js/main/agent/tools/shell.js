// run_command: executes a user-approved shell command with cwd inside the
// workspace, a minimal environment, bounded captured output and process-tree
// termination on timeout/cancel. The workspace bounds only cwd; an approved
// command still runs with the current user's privileges.
const { spawn } = require('node:child_process');
const fsp = require('node:fs').promises;
const path = require('node:path');
const { resolveInside, revalidateInside } = require('../workspaces');
const sandbox = require('../sandbox');

const COMMAND_MAX_BYTES = 8 * 1024;
const DEFAULT_TIMEOUT_MS = 60000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 300000;
const OUTPUT_HEAD_BYTES = 192 * 1024;
const OUTPUT_TAIL_BYTES = 32 * 1024;
const OUTPUT_LIMIT_BYTES = 256 * 1024;
const TASKKILL_TIMEOUT_MS = 1500;
// v2.3 M4: keep a bounded latin1 view of the output for sandbox denial
// signature matching (localized GBK messages cannot match a UTF-8 string).
const MATCH_HEAD_BYTES = 64 * 1024;
const MATCH_TAIL_BYTES = 32 * 1024;

// v2.2 sandbox minimal hardening (§4.1): heuristic command risk tags. This is
// a display-only classifier: it never blocks, never changes execution, and a
// miss does not mean the command is safe. Table-driven so tags can be added
// without touching executeCommand. Case-insensitive, word-boundary based.
// `commands` are anchored at a command segment start (start of the string, or
// after && || ; | & and newlines) so `echo rm -rf` is not flagged as a delete;
// `patterns` match anywhere because they describe paths/arguments, not the
// command name. Every rule is lowercase against a lowercased input.
const COMMAND_RISK_RULES = Object.freeze([
    {
        tag: 'recursive_delete',
        commands: [
            /^rm\s+(?:-[^\s]+\s+)*-[^\s]*r[^\s]*f\b/,
            /^rm\s+(?:-[^\s]+\s+)*-[^\s]*f[^\s]*r\b/,
            /^(?:rd|rmdir)\s+\/[a-z]*s/,
            /^del\s+\/[a-z]*s/,
            /^remove-item\b[^\n|;]*-recurse\b[^\n|;]*-force\b/,
            /^remove-item\b[^\n|;]*-force\b[^\n|;]*-recurse\b/
        ],
        patterns: []
    },
    {
        tag: 'download_and_execute',
        commands: [
            /^invoke-expression\b/,
            /^iex\b/,
            /^certutil\b[^\n|;]*-urlcache\b/,
            /^certutil\b[^\n|;]*-decode\b/
        ],
        patterns: [
            /\b(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^\n|;]*\|\s*(?:sh|bash|zsh|powershell|pwsh|iex|cmd|python|node)\b/
        ]
    },
    {
        tag: 'system_modify',
        commands: [
            /^reg\s+add\s+(?:hklm|hkcu)\b/,
            /^sc(?:\.exe)?\s+config\b/,
            /^schtasks\b/
        ],
        patterns: [
            /c:\\windows\b/,
            /%systemroot%/,
            /\bprogram files\b/
        ]
    },
    {
        tag: 'credential_path',
        commands: [],
        patterns: [
            /%userprofile%[\\/]\.ssh\b/,
            /\.ssh\b/,
            /\.aws\b/,
            /\.git-credentials\b/,
            /\.npmrc\b/,
            /(?:^|[\s"'/\\])\.env(?:$|[\s"';|&)])/,
            /\blogin\s+data\b/,
            /\bcookies\b/,
            /%appdata%/
        ]
    },
    {
        tag: 'network_tool',
        commands: [
            /^curl\b/,
            /^wget\b/,
            /^invoke-webrequest\b/,
            /^iwr\b/,
            /^nc\b/,
            /^ncat\b/,
            /^ssh\b/,
            /^sftp\b/,
            /^ftp\b/,
            /^telnet\b/,
            /^scp\b/
        ],
        patterns: []
    }
]);

function commandSegments(text) {
    return String(text || '').split(/&&|\|\||[;\n|&]/).map(segment => segment.trim()).filter(Boolean);
}

function classifyCommandRisk(command) {
    const raw = typeof command === 'string' ? command : (command == null ? '' : String(command));
    const text = raw.toLowerCase();
    const tags = [];
    if (!text) return { level: 'normal', tags };
    const segments = commandSegments(text);
    for (const rule of COMMAND_RISK_RULES) {
        const hit = (rule.commands || []).some(pattern => segments.some(segment => pattern.test(segment)))
            || (rule.patterns || []).some(pattern => pattern.test(text));
        if (hit) tags.push(rule.tag);
    }
    return { level: tags.length ? 'attention' : 'normal', tags };
}

function abortError() {
    const error = new Error('已停止生成');
    error.name = 'AbortError';
    return error;
}

function createOutputCollector(options = {}) {
    const headLimit = options.head || OUTPUT_HEAD_BYTES;
    const tailLimit = options.tail || OUTPUT_TAIL_BYTES;
    const limit = options.limit || OUTPUT_LIMIT_BYTES;
    let headChunks = [];
    let headLength = 0;
    let tail = Buffer.alloc(0);
    let totalBytes = 0;
    let truncated = false;
    let matchHead = '';
    let matchTail = '';
    return {
        push(chunk) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buffer.length;
            if (matchHead.length < MATCH_HEAD_BYTES) {
                const remaining = MATCH_HEAD_BYTES - matchHead.length;
                matchHead += buffer.subarray(0, Math.min(buffer.length, remaining)).toString('latin1');
            }
            if (truncated || totalBytes > limit) {
                matchTail = (matchTail + buffer.toString('latin1')).slice(-MATCH_TAIL_BYTES);
            }
            if (!truncated) {
                if (headLength + buffer.length <= limit) {
                    headChunks.push(buffer);
                    headLength += buffer.length;
                    return;
                }
                const all = Buffer.concat([...headChunks, buffer]);
                const head = all.subarray(0, Math.min(headLimit, all.length));
                const tailPart = all.subarray(Math.max(head.length, all.length - tailLimit));
                headChunks = [head];
                headLength = head.length;
                tail = Buffer.from(tailPart);
                truncated = true;
                return;
            }
            const combined = Buffer.concat([tail, buffer]);
            tail = Buffer.from(combined.length > tailLimit ? combined.subarray(combined.length - tailLimit) : combined);
        },
        text() {
            const encoding = 'utf8';
            if (!truncated) return Buffer.concat(headChunks).toString(encoding);
            return Buffer.concat(headChunks).toString(encoding) +
                '\n…[输出已截断：原始输出共 ' + totalBytes + ' 字节，保留头部与尾部]\n' +
                tail.toString(encoding);
        },
        latin1() {
            return truncated ? (matchHead + '\n' + matchTail) : matchHead;
        },
        get truncated() { return truncated; },
        get totalBytes() { return totalBytes; }
    };
}

// Minimal environment: never forwards arbitrary app/test secrets such as API keys.
function minimalEnvironment() {
    const pick = (...names) => {
        for (const name of names) if (process.env[name] != null) return process.env[name];
        return undefined;
    };
    const env = {};
    const pathValue = pick('PATH', 'Path');
    if (pathValue != null) env.PATH = pathValue;
    const systemRoot = pick('SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR');
    if (systemRoot != null) { env.SystemRoot = systemRoot; env.windir = systemRoot; }
    const systemDrive = pick('SystemDrive', 'SYSTEMDRIVE');
    if (systemDrive != null) env.SystemDrive = systemDrive;
    for (const key of ['PATHEXT', 'ComSpec', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG', 'APPDATA', 'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS']) {
        if (process.env[key] != null) env[key] = process.env[key];
    }
    if (process.platform === 'win32' && systemRoot != null) {
        env.ComSpec = path.win32.join(systemRoot, 'System32', 'cmd.exe');
        env.PATH = [path.win32.join(systemRoot, 'System32'), path.win32.join(systemRoot), env.PATH].filter(Boolean).join(';');
    }
    // Prevent cmd/PowerShell from resolving executables from the current directory.
    env.NoDefaultCurrentDirectoryInExePath = '1';
    return env;
}

function resolveShell() {
    if (process.platform === 'win32') {
        const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
        return {
            executable: path.win32.join(root, 'System32', 'cmd.exe'),
            buildArgs: command => ['/d', '/s', '/c', command]
        };
    }
    return { executable: '/bin/sh', buildArgs: command => ['-c', command] };
}

async function killProcessTree(child) {
    const pid = child?.pid;
    if (!pid) return;
    if (process.platform === 'win32') {
        const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
        const taskkill = path.win32.join(root, 'System32', 'taskkill.exe');
        await new Promise(resolve => {
            let settled = false;
            let timer = null;
            const finish = () => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                resolve();
            };
            let killer;
            try {
                killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
            } catch (_) { finish(); return; }
            killer.on('error', finish);
            killer.on('close', finish);
            timer = setTimeout(finish, TASKKILL_TIMEOUT_MS);
        });
        try { child.kill('SIGKILL'); } catch (_) {}
    } else {
        try { process.kill(-pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (__) {} }
    }
}

async function prepareCommand(rawArgs, ctx) {
    if (!ctx?.workspace?.path) {
        return { ok: false, error: { code: 'workspace_required', message: '未选择工作区，命令工具不可用。请先在对话顶部选择工作区。' } };
    }
    const input = { ...rawArgs };
    if (typeof input.command !== 'string' || !input.command.trim()) {
        return { ok: false, error: { code: 'invalid_arguments', message: '缺少必填参数 command' } };
    }
    if (Buffer.byteLength(input.command, 'utf8') > COMMAND_MAX_BYTES) {
        return { ok: false, error: { code: 'invalid_arguments', message: '命令长度超过 8KB 上限' } };
    }
    if (input.cwd !== undefined && typeof input.cwd !== 'string') {
        return { ok: false, error: { code: 'invalid_arguments', message: 'cwd 必须是字符串' } };
    }
    // DSH-style per-command sandbox escalation: sandbox_permissions:'danger-full-access'
    // requires justification and explicit per-call user approval before running unconfined.
    let sandboxEscalation = null;
    let justification = '';
    if (input.sandbox_permissions !== undefined && input.sandbox_permissions !== null && input.sandbox_permissions !== '') {
        if (input.sandbox_permissions !== 'danger-full-access') {
            return { ok: false, error: { code: 'invalid_arguments', message: 'sandbox_permissions 仅支持 "danger-full-access"' } };
        }
        if (typeof input.justification !== 'string' || !input.justification.trim()) {
            return { ok: false, error: { code: 'invalid_arguments', message: '申请 sandbox_permissions: "danger-full-access" 时必须提供 justification 说明理由' } };
        }
        justification = input.justification.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
        sandboxEscalation = 'danger-full-access';
    } else if (input.justification !== undefined && input.justification !== '' && typeof input.justification !== 'string') {
        return { ok: false, error: { code: 'invalid_arguments', message: 'justification 必须是字符串' } };
    }
    const settings = ctx.settings || {};
    const configuredTimeout = Number(settings.commandTimeoutMs) > 0 ? Number(settings.commandTimeoutMs) : DEFAULT_TIMEOUT_MS;
    let timeoutMs;
    if (input.timeout_ms === undefined) timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(configuredTimeout)));
    else {
        if (!Number.isInteger(input.timeout_ms) || input.timeout_ms < 1) {
            return { ok: false, error: { code: 'invalid_arguments', message: 'timeout_ms 必须是正整数' } };
        }
        timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, input.timeout_ms));
    }
    const cwdInput = input.cwd === undefined || input.cwd === '' ? '.' : input.cwd;
    const resolved = await resolveInside(ctx.workspace.path, cwdInput);
    if (!resolved.ok) return resolved;
    let stat;
    try { stat = await fsp.stat(resolved.absolute); }
    catch (error) {
        if (error.code === 'ENOENT') return { ok: false, error: { code: 'not_found', message: '工作目录不存在：' + resolved.relative } };
        return { ok: false, error: { code: 'path_unavailable', message: '无法访问工作目录：' + (error.message || '') } };
    }
    if (!stat.isDirectory()) {
        return { ok: false, error: { code: 'not_a_directory', message: '工作目录不是目录：' + resolved.relative } };
    }
    const target = {
        command: input.command,
        cwd: resolved.absolute,
        cwdRelative: resolved.relative,
        operation: 'command',
        ...(ctx.workspace.name ? { workspaceName: ctx.workspace.name } : {})
    };
    // v2.3 M4: impact text must match the real sandbox capability — the
    // Windows backend only restricts workspace writes; reads and network stay
    // unrestricted and it is never described as a complete sandbox.
    const sandboxMode = ctx && ctx.sandboxPolicy && ctx.sandboxPolicy.mode;
    let impact;
    if (sandboxEscalation === 'danger-full-access') {
        impact = '【单次无沙箱提权申请】批准后本条命令将不经过沙箱隔离，直接以当前用户权限运行（danger-full-access，可访问/修改工作区外文件与网络）。仅本次命令有效。申请理由：' + justification;
    } else if (sandboxMode === 'read-only') {
        impact = '将在只读沙箱中执行上述命令（工作区写入被拒绝，enforcement=partial；读取与网络不受限制，不是完整沙箱）。';
    } else if (sandboxMode === 'workspace-write') {
        impact = '将在沙箱中执行上述命令（仅限制工作区写入，enforcement=partial；读取与网络不受限制，不是完整沙箱）。命令可能修改工作区文件，或在本机产生其他影响。';
    } else if (sandboxMode === 'danger-full-access') {
        impact = '将在无沙箱隔离的情况下执行上述命令（danger-full-access，需显式确认）。命令以当前用户权限运行，可访问工作区外的文件与网络。';
    } else {
        impact = '将在工作区内执行上述命令。命令可能修改工作区文件，或在本机产生其他影响；命令以当前用户权限运行，可访问工作区外的文件与网络。';
    }
    const risk = classifyCommandRisk(input.command);
    const riskImpact = risk.tags.length
        ? '风险提示（启发式，未拦截）：' + risk.tags.join('、')
        : '';
    const displayArgs = {
        command: input.command, cwd: resolved.relative, timeout_ms: timeoutMs,
        riskTags: risk.tags, riskLevel: risk.level,
        ...(sandboxEscalation ? { sandbox_permissions: sandboxEscalation, justification } : {})
    };
    return {
        ok: true,
        args: {
            command: input.command, cwd: resolved.relative, timeout_ms: timeoutMs,
            ...(sandboxEscalation ? { sandbox_permissions: sandboxEscalation, justification } : {})
        },
        sandboxEscalation,
        displayArgs,
        target,
        operation: 'command',
        impact: riskImpact ? impact + riskImpact : impact,
        riskTags: risk.tags,
        riskLevel: risk.level,
        root: resolved.root,
        absolute: resolved.absolute,
        relative: resolved.relative,
        timeoutMs
    };
}

const DANGER_ESCALATION_HINT = '[sandbox: 沙箱受限或不可用无法完成该命令时，可将同一命令重试一次并附带参数 sandbox_permissions: "danger-full-access" 与 justification（向用户说明理由）；这会弹出审批框询问用户，只有用户批准后本次命令才在无沙箱环境执行，拒绝则不会执行。]';

async function executeCommand(args, ctx, prepared, execOptions = {}) {
    const signal = ctx.signal;
    if (!ctx?.workspace?.path) {
        return { ok: false, error: { code: 'workspace_required', message: '未选择工作区，命令工具不可用。请先在对话顶部选择工作区。' } };
    }
    const fresh = await revalidateInside(ctx.workspace.path, args.cwd);
    if (!fresh.ok) return fresh;
    let stat;
    try { stat = await fsp.stat(fresh.absolute); }
    catch (error) {
        if (error.code === 'ENOENT') return { ok: false, error: { code: 'not_found', message: '工作目录不存在：' + fresh.relative } };
        return { ok: false, error: { code: 'path_unavailable', message: '无法访问工作目录：' + (error.message || '') } };
    }
    if (!stat.isDirectory()) {
        return { ok: false, error: { code: 'not_a_directory', message: '工作目录不是目录：' + fresh.relative } };
    }
    if (signal?.aborted) throw abortError();
    const shell = resolveShell();
    const startedAt = Date.now();
    const timeoutMs = Number(prepared.timeoutMs) > 0 ? Number(prepared.timeoutMs) : DEFAULT_TIMEOUT_MS;
    // v2.3 M4: every run_command goes through the sandbox seam. Missing policy
    // (direct tool callers) defaults to workspace-write, never "no sandbox".
    let sandboxPolicy = ctx.sandboxPolicy || null;
    if (!sandboxPolicy) {
        try {
            sandboxPolicy = sandbox.resolveSandboxPolicy({ mode: 'workspace-write', workspaceRoot: ctx.workspace.path });
        } catch (error) {
            return {
                ok: false, exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: false,
                truncated: false, durationMs: Date.now() - startedAt,
                error: { code: error?.code || 'SANDBOX_INVALID_ROOT', message: '沙箱策略无效，命令未执行：' + (error?.message || error) }
            };
        }
    }
    const escalationRequested = args && args.sandbox_permissions === 'danger-full-access';
    const escalationApproved = escalationRequested && execOptions.userApprovedSandboxEscalation === true;
    if (escalationRequested && !escalationApproved) {
        return {
            ok: false, error: {
                code: 'permission_denied',
                message: '单次无沙箱提权（danger-full-access）未获用户逐次批准，命令未执行。'
            }
        };
    }
    // Pre-check standing workspace ACL grant on Windows so an ACL permission denial
    // surfaces a clear non-fatal error + DSH-style escalation hint. Never silently
    // bypass the sandbox on ACL or label failures.
    if (!escalationApproved && process.platform === 'win32' && sandboxPolicy.mode === 'workspace-write') {
        const prep = await sandbox.prepareWorkspaceAccess(sandboxPolicy, { signal }).catch(() => null);
        if (prep && prep.ok && !prep.daclOk) {
            return {
                ok: false, exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: false,
                truncated: false, durationMs: Date.now() - startedAt,
                sandbox: { mode: sandboxPolicy.mode, enforcement: 'partial', backend: 'windows-acl', labelApplied: false },
                escalationHint: DANGER_ESCALATION_HINT,
                error: {
                    code: 'sandbox_acl_denied',
                    message: '沙箱无法写入该工作区目录的访问权限 ACL（命令未执行）。原因通常是目录位于 D:\\Program 等由管理员创建的目录、当前用户只有“修改”而没有“完全控制”权限。可选择：① 右键以管理员身份运行 LightPilot；② 给当前用户该文件夹“完全控制”权限（或使用诊断脚本修复 ACL）；③ 换到用户目录下的工作区；④ 如确有必要，以 sandbox_permissions: "danger-full-access" + justification 申请单次无沙箱提权（需用户审批）。',
                    escalationHint: DANGER_ESCALATION_HINT
                }
            };
        }
        // When labelApplied === false, still run via normal confined path (helper
        // tolerates label absence, restricted token stays in effect). Never direct-run.
    }

    let confined;
    try {
        if (escalationApproved) {
            confined = {
                argv: [shell.executable, ...shell.buildArgs(args.command)],
                enforcement: 'none', backend: 'danger-full-access',
                denialSignatures: [], runnerFailureRules: [],
                unenforced: ['network', 'read', 'write']
            };
        } else {
            confined = await sandbox.confine([shell.executable, ...shell.buildArgs(args.command)], sandboxPolicy, {
                signal, cwd: fresh.absolute, verbatimArguments: true
            });
        }
    } catch (error) {
        // Keep abort result shape identical to post-spawn cancellation (never reject with bare AbortError)
        if (error?.name === 'AbortError' || signal?.aborted) {
            return {
                ok: false, exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true, truncated: false,
                durationMs: Date.now() - startedAt,
                error: { code: 'cancelled', message: '命令已取消' }
            };
        }
        return {
            ok: false, exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: false,
            truncated: false, durationMs: Date.now() - startedAt,
            escalationHint: DANGER_ESCALATION_HINT,
            error: { code: error?.code || 'SANDBOX_UNAVAILABLE', message: error?.message || '沙箱不可用，命令未执行', escalationHint: DANGER_ESCALATION_HINT }
        };
    }
    const sandboxInfo = escalationApproved ? {
        mode: 'danger-full-access',
        enforcement: 'none',
        backend: 'danger-full-access-escalation',
        unenforced: ['network', 'read', 'write']
    } : {
        mode: sandboxPolicy.mode,
        enforcement: confined.enforcement,
        backend: confined.backend,
        unenforced: Array.isArray(confined.unenforced) ? confined.unenforced.slice() : []
    };
    const spawnExecutable = confined.argv[0];
    const spawnArgs = confined.argv.slice(1);
    let child;
    try {
        child = spawn(spawnExecutable, spawnArgs, {
            cwd: fresh.absolute,
            env: minimalEnvironment(),
            windowsHide: true,
            detached: process.platform !== 'win32',
            // cmd.exe must receive the exact approved command string; let Node
            // pass the argument verbatim instead of escaping embedded quotes.
            windowsVerbatimArguments: process.platform === 'win32',
            stdio: ['ignore', 'pipe', 'pipe']
        });
    } catch (error) {
        return { ok: false, sandbox: sandboxInfo, error: { code: 'runner_error', message: '沙箱执行器启动失败：' + (error?.message || '') } };
    }
    const stdout = createOutputCollector();
    const stderr = createOutputCollector();
    child.stdout?.on('data', chunk => stdout.push(chunk));
    child.stderr?.on('data', chunk => stderr.push(chunk));
    let timedOut = false;
    let cancelled = false;
    let killPromise = null;
    const killOnce = () => {
        if (!killPromise) killPromise = killProcessTree(child);
        return killPromise;
    };
    const timer = setTimeout(() => { timedOut = true; void killOnce(); }, timeoutMs);
    const onAbort = () => { cancelled = true; clearTimeout(timer); void killOnce(); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    try {
        const outcome = await new Promise(resolve => {
            let settled = false;
            const finish = value => { if (!settled) { settled = true; resolve(value); } };
            child.on('error', error => finish({ error }));
            child.on('close', (code, closeSignal) => finish({ code, closeSignal }));
        });
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (killPromise) await killPromise;
        const durationMs = Date.now() - startedAt;
        if (outcome.error) {
            if (cancelled || signal?.aborted) {
                return { ok: false, exitCode: null, stdout: stdout.text(), stderr: stderr.text(), timedOut: false, cancelled: true, truncated: stdout.truncated || stderr.truncated, durationMs, error: { code: 'cancelled', message: '命令已取消，进程树已终止' } };
            }
            const spawnFailure = sandbox.classifySandboxOutcome({ spawnError: outcome.error }, confined);
            return {
                ok: false, exitCode: null, stdout: stdout.text(), stderr: stderr.text(), timedOut: false,
                truncated: stdout.truncated || stderr.truncated, durationMs, sandbox: sandboxInfo,
                error: {
                    code: (spawnFailure && spawnFailure.code) || 'runner_error',
                    message: (spawnFailure && spawnFailure.message) || ('命令启动失败：' + (outcome.error?.message || ''))
                }
            };
        }
        const exitCode = typeof outcome.code === 'number' ? outcome.code : null;
        const truncated = stdout.truncated || stderr.truncated;
        const base = {
            exitCode,
            signal: outcome.closeSignal || null,
            stdout: stdout.text(),
            stderr: stderr.text(),
            timedOut,
            truncated,
            durationMs,
            sandbox: sandboxInfo,
            ...(escalationApproved ? { sandboxEscalation: 'approved_once', sandboxFallbackNotice: '本条命令已获用户单次审批，在无沙箱（danger-full-access）环境下执行。' } : {})
        };
        if (cancelled || signal?.aborted) {
            return { ...base, ok: false, cancelled: true, error: { code: 'cancelled', message: '命令已取消，进程树已终止' } };
        }
        if (timedOut) {
            return { ...base, ok: false, status: 'timeout', error: { code: 'timeout', message: '命令执行超时（' + timeoutMs + 'ms），进程树已终止' } };
        }
        const sandboxOutcome = sandbox.classifySandboxOutcome({
            exitCode,
            stdout: base.stdout,
            stderr: base.stderr,
            latin1Stdout: stdout.latin1(),
            latin1Stderr: stderr.latin1()
        }, confined);
        if (sandboxOutcome && sandboxOutcome.kind === 'runner_error') {
            return { ...base, ok: false, escalationHint: DANGER_ESCALATION_HINT, error: { code: sandboxOutcome.code, message: sandboxOutcome.message, escalationHint: DANGER_ESCALATION_HINT } };
        }
        if (sandboxOutcome && sandboxOutcome.kind === 'sandbox_denied') {
            return {
                ...base,
                ok: false,
                sandboxDenied: true,
                escalationHint: DANGER_ESCALATION_HINT,
                error: {
                    code: sandboxOutcome.code,
                    message: sandboxOutcome.message,
                    denialCode: sandboxOutcome.denialCode,
                    escalationHint: DANGER_ESCALATION_HINT
                }
            };
        }
        if (exitCode !== 0) {
            return { ...base, ok: false, error: { code: 'command_failed', message: '命令退出码 ' + (exitCode == null ? 'null' : exitCode) + (outcome.closeSignal ? '（信号 ' + outcome.closeSignal + '）' : '') } };
        }
        return { ...base, ok: true };
    } catch (error) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (killPromise) await killPromise;
        return { ok: false, sandbox: sandboxInfo, error: { code: 'command_failed', message: '命令执行失败：' + (error?.message || '') } };
    }
}

// v2.2 M3: pure display classifier for the command approval card. It answers
// "what kind of action is this" in plain words. It never decides permission
// and returns [] when it cannot recognise anything (no fake summary).
function createCommandActions(command) {
    const text = String(command == null ? '' : command).trim();
    if (!text) return [];
    const actions = [];
    const add = (type, label) => {
        if (!actions.some(item => item.type === type)) actions.push({ type, label });
    };
    const parts = text.split(/\s*(?:&&|\|\||;|\r?\n)\s*/).map(part => part.trim()).filter(Boolean);
    for (const part of parts) {
        if (/^(?:cd|pushd)\b/i.test(part)) continue;
        // D5: strip fd-duplication tokens (2>&1, 1>&2) before looking for a
        // file redirect; a command like `echo hi > out.txt 2>&1` still writes.
        const withoutFdDup = part.replace(/[0-9]*>&[0-9]+/g, ' ');
        if (/(?:^|[^0-9])>>?\s*\S/.test(withoutFdDup) || /\btee\b/i.test(part)) add('write', '写入文件');
        if (/\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b/i.test(part)
            || /\b(?:jest|vitest|mocha|pytest|go test|cargo test|dotnet test)\b/i.test(part)) add('test', '运行测试');
        else if (/\b(?:npm|pnpm|yarn)\s+(?:run\s+)?build\b/i.test(part)
            || /\b(?:tsc|webpack|vite build|rollup|esbuild|cargo build|go build|make)\b/i.test(part)) add('build', '执行构建');
        else if (/\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod)\b/i.test(part)
            || /\b(?:https?:\/\/)/i.test(part)) add('network', '网络请求');
        else if (/\b(?:grep|rg|findstr|Select-String)\b/i.test(part)) add('search', '搜索');
        else if (/\b(?:ls|dir|Get-ChildItem)\b/i.test(part)) add('list', '列出目录');
        else if (/\b(?:cat|type|Get-Content|head|tail|less|more)\b/i.test(part)) add('read', '读取文件');
    }
    return actions.slice(0, 8);
}

function createCommandTool() {
    return {
        name: 'run_command',
        title: '执行命令',
        description: '在工作区沙箱中执行一条 shell 命令。cwd 为相对工作区的目录（默认 "."）；timeout_ms 默认 60000，范围 1000–300000；超时会终止整个进程树；输出超过 256KB 会被截断。沙箱默认严格生效；仅当沙箱受限/不可用导致任务无法完成时，可带 sandbox_permissions: "danger-full-access" 与 justification 申请单次无沙箱提权——每次都会弹审批框由用户决定，批准仅对那一条命令生效。',
        parameters: {
            type: 'object',
            properties: {
                command: { type: 'string', description: '要执行的完整命令字符串' },
                cwd: { type: 'string', description: '相对工作区的工作目录，默认 "."' },
                timeout_ms: { type: 'integer', description: '超时毫秒数，默认 60000，范围 1000–300000' },
                sandbox_permissions: { type: 'string', enum: ['danger-full-access'], description: '可选：单次无沙箱提权申请，必须同时提供 justification；需用户审批通过后才执行，拒绝不执行' },
                justification: { type: 'string', description: '申请 danger-full-access 提权时必填：向用户说明为何必须脱离沙箱执行（≤500 字）' }
            },
            required: ['command']
        },
        permission: 'ask',
        risk: 'command',
        mutating: true,
        source: 'builtin',
        prepare: prepareCommand,
        execute: executeCommand
    };
}

// Conservative allowlist for pure read-only shell commands that may run without
// an approval popup in standard/full-auto modes. Rejects pipes, redirections,
// command chaining, variable/script-block expansion and subshells outright so
// whitelisted read-only commands cannot be chained into writes or execution.
const READONLY_ALWAYS_CMDS = new Set([
    'get-date', 'get-location', 'pwd', 'get-process', 'get-service', 'get-command',
    'whoami', 'hostname', 'ver', 'getmac', 'systeminfo',
    'get-childitem', 'dir', 'ls', 'get-content', 'type', 'cat',
    'get-item', 'gi', 'test-path', 'resolve-path',
    'findstr', 'select-string', 'sls', 'find'
]);
const READONLY_GIT_SUBCMDS = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'describe']);

function isReadonlySafeCommand(command) {
    const raw = typeof command === 'string' ? command : '';
    if (!raw || raw.length > 2000 || raw.trim().length === 0) return false;
    // Shell operators, redirections, substitution, escaping and grouping chars.
    if (/[&|;<>$`%{}()\r\n\0#]/.test(raw)) return false;
    const tokens = [];
    const re = /"([^"]*)"|'([^']*)'|([^\s"']+)/g;
    let m;
    while ((m = re.exec(raw)) !== null) tokens.push(m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]));
    if (!tokens.length) return false;
    const head = String(tokens[0]).replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
    const rest = tokens.slice(1);
    if (READONLY_ALWAYS_CMDS.has(head)) {
        // get-content/type/cat with -Path etc. are read-only once pipes/redirects are banned.
        if (head === 'type' || head === 'cat') return rest.length > 0;
        return true;
    }
    if (head === 'date') {
        return rest.length === 1 && rest[0].toLowerCase() === '/t';
    }
    if (head === 'ipconfig') {
        return rest.length === 0 || rest.every(a => a.toLowerCase() === '/all');
    }
    if (head === 'git') {
        const args = rest.slice();
        const cleanArgs = [];
        for (let i = 0; i < args.length; i++) {
            const a = args[i];
            if (a === '-C') { i++; continue; } // skip -C <dir> cwd selector
            if (a === '--no-pager' || a === '--paginate') continue;
            cleanArgs.push(a);
        }
        if (!cleanArgs.length) return false;
        if (cleanArgs.some(a => /^-c$|--exec|^--output/i.test(a))) return false;
        const sub = String(cleanArgs[0]).toLowerCase();
        return READONLY_GIT_SUBCMDS.has(sub);
    }
    return false;
}

module.exports = {
    COMMAND_MAX_BYTES,
    DEFAULT_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
    OUTPUT_HEAD_BYTES,
    OUTPUT_TAIL_BYTES,
    OUTPUT_LIMIT_BYTES,
    createOutputCollector,
    minimalEnvironment,
    resolveShell,
    killProcessTree,
    createCommandActions,
    COMMAND_RISK_RULES,
    classifyCommandRisk,
    isReadonlySafeCommand,
    DANGER_ESCALATION_HINT,
    prepareCommand,
    executeCommand,
    createCommandTool
};
