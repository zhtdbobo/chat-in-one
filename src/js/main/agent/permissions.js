// Permission classification and approval target normalisation.
// v1 approval decisions are only allow_once / deny (cancelled is produced by
// run cancellation). There is no session cache, persistent grant or MCP policy.
const { isProtectedPath, isSameOrInside } = require('./workspaces');
const { stricterPermissionMode } = require('./permissionState');

const BUILTIN_PERMISSIONS = Object.freeze({
    list_dir: 'auto',
    read_file: 'auto',
    grep: 'auto',
    fetch_url: 'auto',
    write_file: 'ask',
    edit_file: 'ask',
    run_command: 'ask',
    todo_write: 'auto',
    skill: 'auto',
    read_spill: 'auto'
});

const BUILTIN_RISKS = Object.freeze({
    list_dir: 'read',
    read_file: 'read',
    grep: 'read',
    fetch_url: 'network',
    write_file: 'write',
    edit_file: 'write',
    run_command: 'command',
    todo_write: 'read',
    skill: 'read',
    read_spill: 'read'
});

const PATH_TOOLS = new Set(['list_dir', 'read_file', 'grep', 'write_file', 'edit_file']);

// v2 Phase A: three permission grades for a run (not a tool-level change).
// readonly: ask tools are rejected directly (permission_mode_denied), no dialog.
//   v2.4 exception (V24-1): the delegation control tools (subagent /
//   interrupt_agent) stay on the normal ask path even in readonly so a
//   read-only parent can still delegate read-only work; the child run is
//   itself tightened to readonly, so every ask tool inside the child is
//   still denied with permission_mode_denied.
// standard: v1 behaviour (readonly auto; write/command ask via broker).
// full-auto: skip the broker (audit decision auto_full), only for a workspace session.
const PERMISSION_MODES = Object.freeze(['readonly', 'standard', 'full-auto']);
const READONLY_ALLOWED_TOOLS = Object.freeze(new Set(['list_dir', 'read_file', 'grep', 'fetch_url', 'web_browse', 'todo_write', 'skill', 'read_spill']));
const FULL_AUTO_BUILTIN_TOOLS = Object.freeze(new Set(['write_file', 'edit_file', 'run_command']));

// v2.4 B: subagent delegation tools. They are injected through the registry's
// extraTools mechanism (never registered as builtin tools) so the builtin
// allowlists / full-auto auto-approval stay unchanged.
const SUBAGENT_TOOL_NAMES = Object.freeze(new Set(['subagent', 'list_agents', 'send_message', 'interrupt_agent']));

// v2.4 B (AC-7): permission tightening matrix for a delegated child run.
//   child = stricter(parentEffective, requested)  and child <= standard
//   (full-auto is never inherited).
// Returns { ok:true, mode, permissionTightened, parentPermissionMode } or
// { ok:false, code:'invalid_arguments', message }.
function resolveSubagentPermission(parentEffective, requested) {
    const parent = normalizePermissionMode(parentEffective);
    const raw = requested === undefined || requested === null || requested === '' ? parent : requested;
    if (raw !== 'readonly' && raw !== 'standard' && raw !== 'full-auto') {
        return { ok: false, code: 'invalid_arguments', message: 'mode 只能是 readonly 或 standard' };
    }
    if (raw === 'full-auto' && parent !== 'full-auto') {
        return { ok: false, code: 'invalid_arguments', message: '只有全自动权限的父任务才能请求 full-auto；子 Agent 请求 full-auto 不会被执行' };
    }
    let mode = stricterPermissionMode(parent, raw);
    if (mode === 'full-auto') mode = 'standard';
    // Tightened = the child ended up stricter than what was requested (a
    // full-auto parent always tightens, even when the request was full-auto).
    const permissionTightened = parent === 'full-auto' || raw !== mode;
    return {
        ok: true,
        mode,
        permissionTightened,
        parentPermissionMode: parent
    };
}

function isSubagentTool(nameOrDefinition) {
    const name = typeof nameOrDefinition === 'string' ? nameOrDefinition : nameOrDefinition?.name;
    return typeof name === 'string' && SUBAGENT_TOOL_NAMES.has(name);
}

// v2.3 M4 (S2): permission presets project the three existing grades onto two
// orthogonal dimensions (sandboxMode × approvalPolicy). MODES stays unchanged
// for v2.1.1 compatibility. danger-full-access is NOT a fourth grade: it is a
// separately confirmed override on top of full-auto (no sandbox, enforcement
// none), never implied by full-auto itself.
const SANDBOX_PRESETS = Object.freeze({
    readonly: Object.freeze({ preset: 'readonly', sandboxMode: 'read-only', approvalPolicy: 'never' }),
    standard: Object.freeze({ preset: 'standard', sandboxMode: 'workspace-write', approvalPolicy: 'on-request' }),
    'full-auto': Object.freeze({ preset: 'full-auto', sandboxMode: 'workspace-write', approvalPolicy: 'never' }),
    'danger-full-access': Object.freeze({
        preset: 'danger-full-access', sandboxMode: 'danger-full-access', approvalPolicy: 'never',
        requiresExplicitConfirmation: true
    })
});

function resolvePermissionPreset(mode, options = {}) {
    const normalized = normalizePermissionMode(mode);
    if (normalized === 'full-auto' && options && options.dangerFullAccess === true) {
        return { ...SANDBOX_PRESETS['danger-full-access'] };
    }
    return { ...SANDBOX_PRESETS[normalized] };
}

function isReadonlyAllowedTool(nameOrDefinition) {
    const name = typeof nameOrDefinition === 'string' ? nameOrDefinition : nameOrDefinition?.name;
    if (typeof name !== 'string') return false;
    // v2.4 B: delegation control tools are allowed in readonly mode because
    // the child run is itself tightened to readonly (a readonly parent can
    // still delegate read-only work; `subagent`/`interrupt_agent` remain ask
    // and therefore still show one launch approval card).
    return READONLY_ALLOWED_TOOLS.has(name) || SUBAGENT_TOOL_NAMES.has(name);
}

function normalizePermissionMode(mode) {
    return PERMISSION_MODES.includes(mode) ? mode : 'standard';
}

// Applies the run's permission grade to a permissionInfo that would otherwise
// need approval. Returns null when the normal flow (standard / auto) applies.
//
// PA-A4: readonly is a whitelist (list_dir/read_file/grep/fetch_url only),
// not merely "requiresApproval -> deny". Every other tool name (mcp__*,
// unknown, future tools) is rejected with permission_mode_denied.
// PA-B2: full-auto only auto-approves the three builtin mutating tools;
// MCP tools and any unknown source stay on the normal ask path.
function evaluatePermissionMode(mode, permissionInfo, definition) {
    const normalized = normalizePermissionMode(mode);
    const needsApproval = permissionInfo && (permissionInfo.requiresApproval === true || permissionInfo.permission === 'ask');
    const def = definition || permissionInfo?.definition || null;
    const name = typeof def === 'string' ? def : def?.name;
    if (normalized === 'readonly') {
        if (def) {
            return isReadonlyAllowedTool(name) ? null : {
                decision: 'deny', code: 'permission_mode_denied',
                message: '当前为只读权限档位，已拒绝写入或执行命令'
            };
        }
        if (!needsApproval) return null;
        return { decision: 'deny', code: 'permission_mode_denied', message: '当前为只读权限档位，已拒绝写入或执行命令' };
    }
    if (normalized === 'full-auto') {
        if (!needsApproval) return null;
        if (def) {
            const source = def.source || 'unknown';
            if (source === 'builtin' && FULL_AUTO_BUILTIN_TOOLS.has(name)) return { decision: 'auto_full' };
            // full-auto also auto-approves MCP tools (covers default WeChat full-auto
            // and desktop full-auto). Subagent delegation (source 'subagent') and
            // sandbox escalation (filtered out in loop.js) still require approval.
            return source === 'mcp' ? { decision: 'auto_full' } : null;
        }
        return { decision: 'auto_full' };
    }
    return null;
}

function permissionForTool(definition) {
    if (definition && (definition.permission === 'auto' || definition.permission === 'ask')) return definition.permission;
    const name = definition?.name;
    if (Object.prototype.hasOwnProperty.call(BUILTIN_PERMISSIONS, name)) return BUILTIN_PERMISSIONS[name];
    return 'ask';
}

function riskForTool(definition) {
    if (definition && typeof definition.risk === 'string') return definition.risk;
    const name = definition?.name;
    if (Object.prototype.hasOwnProperty.call(BUILTIN_RISKS, name)) return BUILTIN_RISKS[name];
    return 'command';
}

function isMutatingTool(definition) {
    if (definition && typeof definition.mutating === 'boolean') return definition.mutating;
    return permissionForTool(definition) === 'ask';
}

// Normalised, main-process-owned target shown in approval requests/events.
function normalizeApprovalTarget(definition, prepared, workspace) {
    const name = definition?.name || '';
    const target = prepared?.target || {};
    if (name === 'run_command') {
        const cwdRelative = target.cwdRelative ?? prepared?.relative ?? prepared?.args?.cwd ?? '.';
        return {
            command: String(target.command ?? prepared?.args?.command ?? ''),
            cwd: target.cwd ?? prepared?.absolute ?? cwdRelative,
            cwdRelative,
            operation: 'command',
            ...(workspace?.name || target.workspaceName ? { workspaceName: workspace?.name || target.workspaceName } : {})
        };
    }
    if (name === 'fetch_url') {
        return { url: String(target.url ?? prepared?.args?.url ?? ''), operation: 'fetch' };
    }
    if (PATH_TOOLS.has(name)) {
        if (name === 'write_file' || name === 'edit_file') {
            const relativePath = target.relativePath || target.relative || prepared?.relative || prepared?.args?.path || '.';
            return {
                path: target.path || prepared?.absolute || relativePath,
                relativePath,
                operation: target.operation || prepared?.operation || (name === 'edit_file' ? 'edit' : 'write'),
                ...(target.workspaceName || workspace?.name ? { workspaceName: target.workspaceName || workspace?.name } : {})
            };
        }
        return {
            path: target.relative ?? prepared?.relative ?? prepared?.args?.path ?? '.',
            ...(prepared?.absolute ? { absolutePath: prepared.absolute } : {}),
            ...(workspace?.name ? { workspace: workspace.name } : {})
        };
    }
    return target && typeof target === 'object' ? { ...target } : {};
}

// Pure permission decision. Only "auto" and one-shot "ask" exist.
function checkPermission({ definition, prepared = {}, workspace = null }) {
    const permission = permissionForTool(definition);
    const risk = riskForTool(definition);
    const target = normalizeApprovalTarget(definition, prepared, workspace);
    const operation = prepared?.operation || target.operation || null;
    const impact = prepared?.impact || null;
    if (permission === 'auto') {
        return { permission, risk, target, operation, impact, decision: 'auto', requiresApproval: false };
    }
    return { permission, risk, target, operation, impact, decision: 'ask', requiresApproval: true };
}

function assertWritableTarget(root, resolved) {
    if (resolved && resolved.absolute && isProtectedPath(root, resolved.absolute)) {
        return { ok: false, error: { code: 'protected_path', message: '该路径属于受保护的 Git 元数据路径，不允许写入：' + (resolved.relative || resolved.absolute) } };
    }
    if (resolved && resolved.absolute && !isSameOrInside(root, resolved.absolute)) {
        return { ok: false, error: { code: 'outside_workspace', message: '路径超出工作区范围，已拒绝。' } };
    }
    return { ok: true };
}

module.exports = {
    BUILTIN_PERMISSIONS,
    BUILTIN_RISKS,
    PERMISSION_MODES,
    READONLY_ALLOWED_TOOLS,
    FULL_AUTO_BUILTIN_TOOLS,
    SUBAGENT_TOOL_NAMES,
    resolveSubagentPermission,
    isSubagentTool,
    SANDBOX_PRESETS,
    resolvePermissionPreset,
    normalizePermissionMode,
    evaluatePermissionMode,
    isReadonlyAllowedTool,
    permissionForTool,
    riskForTool,
    isMutatingTool,
    normalizeApprovalTarget,
    checkPermission,
    assertWritableTarget
};
