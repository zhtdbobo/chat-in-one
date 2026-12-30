// v2.3 M4: sandbox executor seam (S0–S4).
//
//   resolveSandboxPolicy({ mode, workspaceRoot, extraWritableRoots? })
//   confine(argv, policy, { signal, cwd }) -> {
//     argv, enforcement, backend, denialSignatures, runnerFailureRules, unenforced
//   }
//
// Design follows docs/agent-v2.3-arch.md §5 and docs/reviews/sandbox-research.md:
//   - Windows backend = WRITE_RESTRICTED restricted token + Low integrity level
//     + per-workspace / per-temp capability SIDs (ACL grant + world
//     FILE_DELETE_CHILD deny + Low mandatory label) via the compiled helper
//     windows-acl-run.exe.
//   - The Windows backend reports enforcement:'partial' and
//     unenforced:['network','read'] — reads and network are NOT restricted.
//   - danger-full-access is the only mode that does not call the sandbox; it
//     returns the original argv with enforcement:'none' (requires explicit
//     user confirmation at the permission-preset layer).
//   - Fail-closed: missing backend / helper / invalid roots throw
//     SANDBOX_UNAVAILABLE / SANDBOX_INVALID_* — the command is never spawned
//     unrestricted.
//   - sandbox_denied (write denied by the sandbox) vs runner_error (helper
//     failure: `windows-acl-run: <detail>` + exit code 127) are distinct.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const winAcl = require('./sandbox/winAcl');

const SANDBOX_MODES = Object.freeze(['read-only', 'workspace-write', 'danger-full-access']);
const SANDBOX_ERROR_CODES = Object.freeze({
    UNAVAILABLE: 'SANDBOX_UNAVAILABLE',
    PREPARATION_FAILED: 'SANDBOX_PREPARATION_FAILED',
    INVALID_ROOT: 'SANDBOX_INVALID_ROOT',
    INVALID_TEMP_ROOT: 'SANDBOX_INVALID_TEMP_ROOT',
    INVALID_POLICY: 'SANDBOX_INVALID_POLICY',
    SANDBOX_DENIED: 'sandbox_denied',
    RUNNER_ERROR: 'runner_error'
});

const FATAL_SANDBOX_ERROR_CODES = Object.freeze(new Set([
    'runner_error',
    'SANDBOX_UNAVAILABLE',
    'SANDBOX_PREPARATION_FAILED',
    'SANDBOX_INVALID_ROOT',
    'SANDBOX_INVALID_TEMP_ROOT',
    'SANDBOX_INVALID_POLICY'
]));

const WINDOWS_UNENFORCED = Object.freeze(['network', 'read']);
const DANGER_UNENFORCED = Object.freeze(['network', 'read', 'write']);
const RUNNER_SIGNATURE = 'windows-acl-run:';
const RUNNER_FAILURE_EXIT = 127;

class SandboxError extends Error {
    constructor(code, message, details = {}) {
        super(message || code);
        this.name = 'SandboxError';
        this.code = code || SANDBOX_ERROR_CODES.UNAVAILABLE;
        this.details = details && typeof details === 'object' ? details : {};
    }
}

function hasControlChars(value) {
    return /[\u0000-\u001f\u007f\u2028\u2029]/.test(String(value));
}

function canonicalDirectory(value, code, label) {
    if (typeof value !== 'string' || !value.trim() || hasControlChars(value)) {
        throw new SandboxError(code, label + ' 必须是有效的绝对路径');
    }
    if (!path.isAbsolute(value)) {
        throw new SandboxError(code, label + ' 必须是绝对路径');
    }
    let resolved;
    try {
        resolved = fs.realpathSync.native ? fs.realpathSync.native(value) : fs.realpathSync(value);
    } catch (_) {
        throw new SandboxError(code, label + ' 不存在或不可访问：' + value);
    }
    let stat;
    try { stat = fs.statSync(resolved); } catch (_) { throw new SandboxError(code, label + ' 不存在或不可访问：' + value); }
    if (!stat.isDirectory()) throw new SandboxError(code, label + ' 不是目录：' + value);
    return resolved;
}

function isInsideOrEqual(parent, child) {
    const normParent = path.resolve(parent).replace(/[\\/]+$/, '');
    const normChild = path.resolve(child).replace(/[\\/]+$/, '');
    if (process.platform === 'win32') {
        const p = normParent.toLowerCase();
        const c = normChild.toLowerCase();
        return c === p || c.startsWith(p + '\\');
    }
    return normChild === normParent || normChild.startsWith(normParent + path.sep);
}

// Deterministic capability SID derived from the canonical workspace path:
// S-1-4-<a>-<b> (30-bit sub-authorities). The same workspace always gets the
// same SID so its standing ACE is materialized once per machine.
function deriveWorkspaceSid(workspaceRoot) {
    const digest = crypto.createHash('sha256').update(String(workspaceRoot), 'utf8').digest();
    const max = 2 ** 30 - 1;
    const first = (digest.readUInt32LE(0) % max) + 1;
    const second = (digest.readUInt32LE(4) % max) + 1;
    return 'S-1-4-' + first + '-' + second;
}

// Per-private-temp-directory capability SID: S-1-4-<a>-<b>-1 (the trailing 1
// domain-separates temp SIDs from workspace SIDs).
function deriveTempSid(tempDir) {
    const digest = crypto.createHash('sha256').update('temp\0', 'utf8').update(String(tempDir), 'utf8').digest();
    const max = 2 ** 30 - 1;
    const first = (digest.readUInt32LE(0) % max) + 1;
    const second = (digest.readUInt32LE(4) % max) + 1;
    return 'S-1-4-' + first + '-' + second + '-1';
}

function createTempRootPath() {
    return path.join(os.tmpdir(), 'chat-in-one-sbx-' + crypto.randomBytes(8).toString('hex'));
}

// Resolve and validate a sandbox policy. Pure with respect to the filesystem
// (only stat/realpath reads). Throws SANDBOX_INVALID_* on invalid input.
function resolveSandboxPolicy(input = {}) {
    const raw = input && typeof input === 'object' ? input : {};
    const mode = raw.mode;
    if (!SANDBOX_MODES.includes(mode)) {
        throw new SandboxError(SANDBOX_ERROR_CODES.INVALID_POLICY, '未知的沙箱模式：' + String(mode));
    }
    const network = raw.network === undefined ? 'inherit' : raw.network;
    if (network !== 'inherit') {
        throw new SandboxError(SANDBOX_ERROR_CODES.INVALID_POLICY, 'Windows 沙箱后端不支持网络限制（仅支持 network:inherit）');
    }
    if (mode === 'danger-full-access') {
        // No isolation; the caller must have obtained explicit user consent.
        let workspaceRoot = '';
        if (typeof raw.workspaceRoot === 'string' && raw.workspaceRoot.trim()) {
            try { workspaceRoot = canonicalDirectory(raw.workspaceRoot, SANDBOX_ERROR_CODES.INVALID_ROOT, 'workspaceRoot'); }
            catch (_) { workspaceRoot = raw.workspaceRoot; }
        }
        return {
            mode,
            workspaceRoot,
            extraWritableRoots: [],
            tempRoot: null,
            tempSid: null,
            workspaceSid: null,
            network: 'inherit',
            requiresExplicitConfirmation: true
        };
    }
    const workspaceRoot = canonicalDirectory(raw.workspaceRoot, SANDBOX_ERROR_CODES.INVALID_ROOT, 'workspaceRoot');
    const extras = [];
    if (Array.isArray(raw.extraWritableRoots)) {
        for (const candidate of raw.extraWritableRoots.slice(0, 16)) {
            const resolved = canonicalDirectory(candidate, SANDBOX_ERROR_CODES.INVALID_ROOT, 'extraWritableRoots');
            if (resolved !== workspaceRoot && !extras.includes(resolved)) extras.push(resolved);
        }
    }
    let tempRoot = null;
    let tempSid = null;
    let workspaceSid = null;
    if (mode === 'workspace-write') {
        workspaceSid = deriveWorkspaceSid(workspaceRoot);
        if (raw.tempRoot !== undefined && raw.tempRoot !== null && raw.tempRoot !== '') {
            if (typeof raw.tempRoot !== 'string' || !path.isAbsolute(raw.tempRoot) || hasControlChars(raw.tempRoot)) {
                throw new SandboxError(SANDBOX_ERROR_CODES.INVALID_TEMP_ROOT, 'tempRoot 必须是绝对路径');
            }
            const normalizedTemp = path.resolve(raw.tempRoot);
            if (isInsideOrEqual(workspaceRoot, normalizedTemp) || isInsideOrEqual(normalizedTemp, workspaceRoot)
                || extras.some(extra => isInsideOrEqual(extra, normalizedTemp) || isInsideOrEqual(normalizedTemp, extra))) {
                throw new SandboxError(SANDBOX_ERROR_CODES.INVALID_TEMP_ROOT, 'tempRoot 不能与工作区/可写根重叠：' + normalizedTemp);
            }
            tempRoot = normalizedTemp;
        } else {
            tempRoot = createTempRootPath();
        }
        tempSid = deriveTempSid(tempRoot);
    }
    return {
        mode,
        workspaceRoot,
        extraWritableRoots: extras,
        tempRoot,
        tempSid,
        workspaceSid,
        network: 'inherit'
    };
}

// Quote one argument per CommandLineToArgvW rules.
function quoteWindowsArgument(argument) {
    const text = String(argument == null ? '' : argument);
    if (text === '') return '""';
    if (!/[\s"]/.test(text)) return text;
    let quoted = '"';
    for (let i = 0; i < text.length; i++) {
        let backslashes = 0;
        while (i < text.length && text[i] === '\\') { backslashes++; i++; }
        if (i === text.length) {
            quoted += '\\'.repeat(backslashes * 2);
        } else if (text[i] === '"') {
            quoted += '\\'.repeat(backslashes * 2 + 1) + '"';
        } else {
            quoted += '\\'.repeat(backslashes) + text[i];
        }
    }
    return quoted + '"';
}

// Build the CreateProcessAsUserW command line. With verbatimArguments (the
// shell.js behaviour, windowsVerbatimArguments:true) only argv[0] is quoted
// and the remaining args are joined verbatim so cmd /d /s /c receives the
// exact approved command string.
function buildWindowsCommandLine(argv, options = {}) {
    const list = Array.isArray(argv) ? argv.map(item => String(item == null ? '' : item)) : [];
    if (!list.length) throw new SandboxError(SANDBOX_ERROR_CODES.INVALID_POLICY, '缺少要执行的命令');
    if (options.verbatimArguments === true) {
        return [quoteWindowsArgument(list[0]), ...list.slice(1)].join(' ');
    }
    return list.map(quoteWindowsArgument).join(' ');
}

function makeAbortError() {
    const error = new Error('已停止生成');
    error.name = 'AbortError';
    return error;
}

// Denial signatures (backend-declared facts). Patterns are matched against a
// latin1 view of the output so localized GBK messages (拒绝访问 / 访问被拒绝)
// match byte-for-byte regardless of the UTF-8 decoding of the visible text.
// G2: matching is anchored to the START of a line (optionally after a leading
// "Error: ") and must end at a token boundary, so a command's own prose that
// merely mentions "access denied" or "EPERM" mid-sentence is not classified
// as a sandbox denial. The matching line is kept as `evidence`.
const GBK_DENIED = Buffer.from([0xbe, 0xdc, 0xbe, 0xf8, 0xb7, 0xc3, 0xce, 0xca]).toString('latin1');
const GBK_ACCESS_DENIED = Buffer.from([0xb7, 0xc3, 0xce, 0xca, 0xb1, 0xbb, 0xbe, 0xdc, 0xbe, 0xf8]).toString('latin1');
const WINDOWS_DENIAL_SIGNATURES = Object.freeze([
    Object.freeze({ code: 'EACCES', label: 'access is denied', pattern: 'access is denied' }),
    Object.freeze({ code: 'EACCES', label: 'access denied', pattern: 'access denied' }),
    Object.freeze({ code: 'EACCES', label: 'permission denied', pattern: 'permission denied' }),
    Object.freeze({ code: 'EPERM', label: 'EPERM', pattern: 'eperm' }),
    Object.freeze({ code: 'EACCES', label: 'EACCES', pattern: 'eacces' }),
    Object.freeze({ code: 'EROFS', label: 'EROFS', pattern: 'erofs' }),
    Object.freeze({ code: 'EACCES', label: '拒绝访问（GBK）', pattern: GBK_DENIED }),
    Object.freeze({ code: 'EACCES', label: '访问被拒绝（GBK）', pattern: GBK_ACCESS_DENIED })
]);
const WINDOWS_RUNNER_FAILURE_RULES = Object.freeze([
    Object.freeze({ pattern: RUNNER_SIGNATURE, code: 'runner_error', exitCode: RUNNER_FAILURE_EXIT })
]);

function isSandboxFatalErrorCode(code) {
    return typeof code === 'string' && FATAL_SANDBOX_ERROR_CODES.has(code);
}

const workspacePrepareCache = new Map();
const WORKSPACE_PREPARE_TTL_MS = 30000;

async function prepareWorkspaceAccess(policy, options = {}) {
    if (process.platform !== 'win32' || !policy || policy.mode !== 'workspace-write') {
        return { ok: true, skipped: true, daclOk: true, labelApplied: true };
    }
    if (options.signal?.aborted) throw makeAbortError();
    const resolved = resolveSandboxPolicy(policy);
    const key = resolved.mode + '|' + resolved.workspaceRoot.toLowerCase() + '|' + resolved.workspaceSid;
    const hit = workspacePrepareCache.get(key);
    if (hit && Date.now() - hit.at < WORKSPACE_PREPARE_TTL_MS) return { ok: true, daclOk: hit.daclOk, labelApplied: hit.labelApplied, cached: true };

    const helper = await winAcl.ensureHelper();
    const b64 = text => Buffer.from(String(text), 'utf8').toString('base64');
    const statusFile = path.join(os.tmpdir(), 'lp-sb-prep-' + process.pid + '-' + crypto.randomBytes(8).toString('hex') + '.json');
    const args = [
        '--prepare-only', '--mode', resolved.mode,
        '--workspace-base64', b64(resolved.workspaceRoot), '--workspace-sid', resolved.workspaceSid
    ];
    for (const extra of resolved.extraWritableRoots) args.push('--extra-root-base64', b64(extra));
    args.push('--status-file-base64', b64(statusFile));

    let data = null;
    try {
        const result = await winAcl.runHelper(helper, args, 15000);
        if (result && result.code === 0 && fs.existsSync(statusFile)) {
            data = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
        }
    } finally {
        try { fs.unlinkSync(statusFile); } catch (_) {}
    }
    if (!data || typeof data.daclOk !== 'boolean') return { ok: false, daclOk: true, labelApplied: true };
    workspacePrepareCache.set(key, { daclOk: data.daclOk, labelApplied: data.labelApplied === true, at: Date.now() });
    return { ok: true, daclOk: data.daclOk, labelApplied: data.labelApplied === true, cached: false };
}

// Wrap argv for the Windows backend. Returns the confine result; throws
// SandboxError(SANDBOX_UNAVAILABLE / SANDBOX_INVALID_*) on any failure.
async function confine(argv, policy, options = {}) {
    if (!Array.isArray(argv) || !argv.length) {
        throw new SandboxError(SANDBOX_ERROR_CODES.INVALID_POLICY, '缺少要执行的命令');
    }
    if (!policy || typeof policy !== 'object' || !SANDBOX_MODES.includes(policy.mode)) {
        throw new SandboxError(SANDBOX_ERROR_CODES.INVALID_POLICY, '沙箱策略无效');
    }
    if (options.signal?.aborted) throw makeAbortError();
    if (policy.mode === 'danger-full-access') {
        return {
            argv: argv.slice(),
            enforcement: 'none',
            backend: 'none',
            denialSignatures: [],
            runnerFailureRules: [],
            unenforced: DANGER_UNENFORCED.slice()
        };
    }
    if (process.platform !== 'win32') {
        throw new SandboxError(SANDBOX_ERROR_CODES.UNAVAILABLE, '当前平台没有可用的沙箱后端（仅支持 Windows 受限令牌后端）');
    }
    // Re-resolve the policy so a hand-built policy object cannot skip validation.
    const resolved = resolveSandboxPolicy(policy);
    let helper;
    try {
        helper = await winAcl.ensureHelper();
    } catch (error) {
        throw new SandboxError(SANDBOX_ERROR_CODES.UNAVAILABLE, error?.message || 'Windows 沙箱 helper 不可用', { cause: error?.code || '' });
    }
    if (options.signal?.aborted) throw makeAbortError();
    const cwd = options.cwd ? path.resolve(String(options.cwd)) : resolved.workspaceRoot;
    const application = String(argv[0] == null ? '' : argv[0]);
    const commandLine = buildWindowsCommandLine(argv, { verbatimArguments: options.verbatimArguments === true });
    const b64 = text => Buffer.from(String(text), 'utf8').toString('base64');
    const helperArgs = ['--mode', resolved.mode, '--workspace-base64', b64(resolved.workspaceRoot)];
    if (resolved.mode === 'workspace-write') {
        helperArgs.push('--workspace-sid', resolved.workspaceSid);
        for (const extra of resolved.extraWritableRoots) {
            helperArgs.push('--extra-root-base64', b64(extra));
        }
        helperArgs.push('--temp-root-base64', b64(resolved.tempRoot), '--temp-sid', resolved.tempSid);
    }
    helperArgs.push(
        '--application-base64', b64(application),
        '--command-line-base64', Buffer.from(commandLine, 'utf16le').toString('base64'),
        '--cwd-base64', b64(cwd)
    );
    return {
        argv: [helper, ...helperArgs],
        enforcement: 'partial',
        backend: 'windows-acl',
        denialSignatures: WINDOWS_DENIAL_SIGNATURES.map(item => ({ ...item })),
        runnerFailureRules: WINDOWS_RUNNER_FAILURE_RULES.map(item => ({ ...item })),
        unenforced: WINDOWS_UNENFORCED.slice(),
        policy: {
            mode: resolved.mode,
            workspaceRoot: resolved.workspaceRoot,
            extraWritableRoots: resolved.extraWritableRoots,
            tempRoot: resolved.tempRoot,
            workspaceSid: resolved.workspaceSid,
            tempSid: resolved.tempSid
        }
    };
}

// Project the run-level sandbox facts (header / approval card / summary):
// Windows backend reports partial + unenforced ['network','read'] ONLY when a
// verified helper is prepared right now (G1: csc.exe presence is not proof).
// Otherwise the projection is honest ('none' + sandboxError).
function projectRunSandbox(policy) {
    if (!policy || policy.mode === 'danger-full-access') {
        return {
            sandboxMode: policy && policy.mode ? policy.mode : 'none',
            enforcement: 'none',
            backend: 'none',
            unenforced: DANGER_UNENFORCED.slice()
        };
    }
    if (process.platform !== 'win32') {
        return {
            sandboxMode: policy.mode,
            enforcement: 'none',
            backend: 'none',
            unenforced: DANGER_UNENFORCED.slice(),
            error: SANDBOX_ERROR_CODES.UNAVAILABLE
        };
    }
    if (winAcl.preparedHelperAvailable()) {
        return {
            sandboxMode: policy.mode,
            enforcement: 'partial',
            backend: 'windows-acl',
            unenforced: WINDOWS_UNENFORCED.slice()
        };
    }
    return {
        sandboxMode: policy.mode,
        enforcement: 'none',
        backend: 'none',
        unenforced: DANGER_UNENFORCED.slice(),
        error: SANDBOX_ERROR_CODES.UNAVAILABLE,
        errorMessage: winAcl.canCompileHelper()
            ? 'Windows 沙箱 helper 尚未准备（将在首次执行命令时编译）'
            : 'Windows 沙箱 helper 不可用'
    };
}

// G1: prepare the helper (compile on first use) BEFORE projecting the run
// header, so the recorded enforcement is the real value (partial only when
// the helper actually exists). Failure is reported as 'none' + sandboxError
// and the run_command still fails closed with SANDBOX_UNAVAILABLE.
function isSandboxPrepared() {
    return winAcl.preparedHelperAvailable();
}

async function prepareRunSandbox(policy) {
    if (!policy || policy.mode === 'danger-full-access' || process.platform !== 'win32') {
        return projectRunSandbox(policy);
    }
    try {
        await winAcl.ensureHelper();
    } catch (error) {
        return {
            sandboxMode: policy.mode,
            enforcement: 'none',
            backend: 'none',
            unenforced: DANGER_UNENFORCED.slice(),
            error: error?.code || SANDBOX_ERROR_CODES.UNAVAILABLE,
            errorMessage: error?.message || 'Windows 沙箱 helper 不可用'
        };
    }
    return projectRunSandbox(policy);
}

// G2 helper: match one line against a signature. A line matches when, after
// stripping a leading "error:" / "error: ", it starts with the pattern and
// the next character is a boundary (end, whitespace, ':', '.', ',', ';', '(', '[').
// GBK byte patterns are specific enough to match anywhere in the line.
function lineMatchesDenial(line, signature) {
    if (!line || !signature || typeof signature.pattern !== 'string' || !signature.pattern) return false;
    const needle = signature.pattern.toLowerCase();
    const raw = String(line).toLowerCase();
    if (/[^\u0000-\u007f]/.test(needle)) return raw.includes(needle);
    const stripped = raw.replace(/^\s*(?:error:\s*)?/, '').replace(/^\s+/, '');
    if (!stripped.startsWith(needle)) return false;
    const rest = stripped.slice(needle.length);
    if (!rest) return true;
    return /^[\s:.,;(\[]/.test(rest);
}

// Classify a finished command outcome into sandbox_denied / runner_error / null.
function classifySandboxOutcome(result, confineResult) {
    if (!result || typeof result !== 'object') return null;
    if (result.spawnError) {
        return {
            kind: 'runner_error',
            code: SANDBOX_ERROR_CODES.RUNNER_ERROR,
            message: '沙箱执行器启动失败：' + String(result.spawnError?.message || result.spawnError)
        };
    }
    const stderrLatin1 = String(result.latin1Stderr != null ? result.latin1Stderr : (result.stderr || ''));
    const stdoutLatin1 = String(result.latin1Stdout != null ? result.latin1Stdout : (result.stdout || ''));
    const exitCode = typeof result.exitCode === 'number' ? result.exitCode : null;
    if (exitCode === RUNNER_FAILURE_EXIT && stderrLatin1.includes(RUNNER_SIGNATURE)) {
        const line = stderrLatin1.split(/\r?\n/).find(item => item.includes(RUNNER_SIGNATURE)) || stderrLatin1;
        const detail = line.slice(line.indexOf(RUNNER_SIGNATURE) + RUNNER_SIGNATURE.length).trim().slice(0, 300);
        return {
            kind: 'runner_error',
            code: SANDBOX_ERROR_CODES.RUNNER_ERROR,
            message: '沙箱执行器故障（' + SANDBOX_ERROR_CODES.RUNNER_ERROR + '）：' + (detail || 'windows-acl-run 失败')
        };
    }
    const signatures = confineResult && Array.isArray(confineResult.denialSignatures)
        ? confineResult.denialSignatures : WINDOWS_DENIAL_SIGNATURES;
    const streams = [stderrLatin1];
    if (exitCode !== 0) streams.push(stdoutLatin1);
    for (const stream of streams) {
        for (const line of String(stream || '').split(/\r?\n/)) {
            if (!line.trim()) continue;
            for (const signature of signatures) {
                if (!lineMatchesDenial(line, signature)) continue;
                return {
                    kind: 'sandbox_denied',
                    code: SANDBOX_ERROR_CODES.SANDBOX_DENIED,
                    denialCode: signature.code || 'EACCES',
                    pattern: signature.label || signature.pattern,
                    evidence: line.trim().slice(0, 300),
                    message: '沙箱拒绝了该操作：写入被限制在工作区内（' + (signature.code || 'EACCES') + '）'
                };
            }
        }
    }
    return null;
}

// S4: health check / cleanup for the standing workspace grant (ACE + Low
// label; the world deny ACE is left in place as harmless residue).
async function checkWorkspaceSandbox(workspaceRoot) {
    if (process.platform !== 'win32') {
        return { ok: false, code: SANDBOX_ERROR_CODES.UNAVAILABLE, error: '仅支持 Windows' };
    }
    // G1/G3: never compile the helper just to inspect; an unprepared helper
    // means no grant/label of ours exists to check.
    if (!winAcl.preparedHelperAvailable()) {
        return { ok: false, code: SANDBOX_ERROR_CODES.UNAVAILABLE, error: 'Windows 沙箱 helper 尚未准备' };
    }
    let root;
    try { root = canonicalDirectory(workspaceRoot, SANDBOX_ERROR_CODES.INVALID_ROOT, 'workspaceRoot'); }
    catch (error) { return { ok: false, code: error.code, error: error.message }; }
    let helper;
    try { helper = await winAcl.ensureHelper(); }
    catch (error) { return { ok: false, code: SANDBOX_ERROR_CODES.UNAVAILABLE, error: error?.message || 'helper 不可用' }; }
    const result = await winAcl.runHelper(helper, [
        '--check', '--workspace-base64', Buffer.from(root, 'utf8').toString('base64'),
        '--workspace-sid', deriveWorkspaceSid(root)
    ]);
    const text = String(result.stdout || '');
    const flag = name => new RegExp('\\b' + name + '=1\\b').test(text);
    return {
        ok: result.code === 0 && flag('ok'),
        hasGrant: flag('hasGrant'),
        hasDeny: flag('hasDeny'),
        hasLowLabel: flag('hasLowLabel'),
        workspaceSid: deriveWorkspaceSid(root),
        stderr: String(result.stderr || '').slice(0, 300)
    };
}

async function cleanupWorkspaceSandbox(workspaceRoot, extraRoots = []) {
    if (process.platform !== 'win32') {
        return { ok: false, code: SANDBOX_ERROR_CODES.UNAVAILABLE, error: '仅支持 Windows' };
    }
    // G1/G3: never compile the helper just to clean; an unprepared helper
    // means no grant/label of ours exists to revoke.
    if (!winAcl.preparedHelperAvailable()) {
        return { ok: false, code: SANDBOX_ERROR_CODES.UNAVAILABLE, error: 'Windows 沙箱 helper 尚未准备' };
    }
    let root;
    try { root = canonicalDirectory(workspaceRoot, SANDBOX_ERROR_CODES.INVALID_ROOT, 'workspaceRoot'); }
    catch (error) { return { ok: false, code: error.code, error: error.message }; }
    let helper;
    try { helper = await winAcl.ensureHelper(); }
    catch (error) { return { ok: false, code: SANDBOX_ERROR_CODES.UNAVAILABLE, error: error?.message || 'helper 不可用' }; }
    const args = ['--cleanup', '--workspace-base64', Buffer.from(root, 'utf8').toString('base64'),
        '--workspace-sid', deriveWorkspaceSid(root)];
    for (const extra of Array.isArray(extraRoots) ? extraRoots : []) {
        try {
            const resolved = canonicalDirectory(extra, SANDBOX_ERROR_CODES.INVALID_ROOT, 'extraWritableRoots');
            args.push('--extra-root-base64', Buffer.from(resolved, 'utf8').toString('base64'));
        } catch (_) { /* skip invalid extra root */ }
    }
    const result = await winAcl.runHelper(helper, args);
    return {
        ok: result.code === 0,
        stdout: String(result.stdout || '').slice(0, 200),
        stderr: String(result.stderr || '').slice(0, 300)
    };
}

// G3: bounded sweep used at app quit / maintenance — health-check every
// registered workspace and clean up residue only where the check fails (a
// healthy standing grant + Low label is kept; re-granting is idempotent).
async function sweepWorkspaceSandboxes(roots) {
    const list = Array.isArray(roots) ? Array.from(new Set(roots.filter(item => typeof item === 'string' && item))) : [];
    const summary = { checked: 0, healthy: 0, cleaned: 0, failed: 0, results: [] };
    // G1: never compile the helper just to sweep; an unprepared helper means
    // there is no grant/label of ours to inspect or clean.
    if (!winAcl.preparedHelperAvailable()) {
        return { ...summary, skipped: true, reason: SANDBOX_ERROR_CODES.UNAVAILABLE };
    }
    for (const root of list) {
        const health = await checkWorkspaceSandbox(root);
        summary.checked += 1;
        if (health.ok) {
            summary.healthy += 1;
            summary.results.push({ root, ok: true, action: 'none' });
            continue;
        }
        // Only a real directory can be cleaned; skip missing roots.
        let cleanup = { ok: false };
        try { cleanup = await cleanupWorkspaceSandbox(root); } catch (_) { cleanup = { ok: false }; }
        if (cleanup.ok) {
            summary.cleaned += 1;
            summary.results.push({ root, ok: true, action: 'cleanup' });
        } else {
            summary.failed += 1;
            summary.results.push({ root, ok: false, action: 'failed', error: cleanup.error || health.error || '' });
        }
    }
    return summary;
}

module.exports = {
    SANDBOX_MODES,
    SANDBOX_ERROR_CODES,
    FATAL_SANDBOX_ERROR_CODES,
    WINDOWS_UNENFORCED,
    DANGER_UNENFORCED,
    WINDOWS_DENIAL_SIGNATURES,
    WINDOWS_RUNNER_FAILURE_RULES,
    RUNNER_SIGNATURE,
    RUNNER_FAILURE_EXIT,
    SandboxError,
    isInsideOrEqual,
    deriveWorkspaceSid,
    deriveTempSid,
    createTempRootPath,
    resolveSandboxPolicy,
    quoteWindowsArgument,
    buildWindowsCommandLine,
    confine,
    prepareWorkspaceAccess,
    projectRunSandbox,
    isSandboxPrepared,
    prepareRunSandbox,
    classifySandboxOutcome,
    lineMatchesDenial,
    isSandboxFatalErrorCode,
    checkWorkspaceSandbox,
    cleanupWorkspaceSandbox,
    sweepWorkspaceSandboxes
};
