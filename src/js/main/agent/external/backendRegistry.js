// v2.2 M1: external backend registry — the only place that declares which
// external engines exist, what they can do, and how chat-in-one permission
// grades map onto them. The renderer can only reference a backend by id; it can
// never supply a path, args, env or cwd.
'use strict';

const CODEX_CLI = 'codex-cli';
const BUILTIN = 'builtin';
const MIN_CODEX_VERSION = '0.147.0';
// Fixed protocol args (no user input, no analytics opt-in).
const CODEX_APP_SERVER_ARGS = Object.freeze(['app-server', '--listen', 'stdio://']);

const BACKENDS = Object.freeze({
    [CODEX_CLI]: {
        id: CODEX_CLI,
        name: 'Codex CLI',
        protocol: 'codex-app-server',
        transport: 'stdio-jsonl',
        minVersion: MIN_CODEX_VERSION,
        args: CODEX_APP_SERVER_ARGS,
        // M1 runs the L1 text-stream profile: no structured step/tool cards and
        // no approval bridging yet (M2 adds L2). Declaring L1 keeps the UI
        // honest instead of faking step cards.
        level: 'l1',
        capabilities: {
            structuredEvents: false,
            approvalBridge: false,
            reasoningStream: false,
            threadResume: true,
            tools: true
        },
        // v2.2 M1: real-codex smoke showed the app-server approval protocol
        // works, but M1 (L1) has no approval bridge — every approval request is
        // fail-closed. Opening `standard` would silently auto-decline writes
        // and commands, so only `readonly` is exposed until M2 lands the bridge.
        permissionModes: Object.freeze(['readonly'])
    }
});

function listBackends() {
    return Object.keys(BACKENDS).map(id => ({ ...BACKENDS[id], capabilities: { ...BACKENDS[id].capabilities }, permissionModes: BACKENDS[id].permissionModes.slice() }));
}

function getBackend(id) {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(BACKENDS, id) ? BACKENDS[id] : null;
}

// 'builtin' is the default and always valid; unknown ids are rejected.
function normalizeBackendId(value) {
    if (value == null || value === '') return BUILTIN;
    if (value === BUILTIN) return BUILTIN;
    return getBackend(value) ? value : null;
}

function isExternalBackend(id) {
    return !!getBackend(id);
}

// External engines never get full-auto and, while M1 only exposes readonly,
// anything wider is clamped to the strictest allowed grade. `unsupportedMode`
// names the requested-but-unavailable grade so run.js can explain the clamp.
function mapPermissionMode(backendId, mode) {
    const backend = getBackend(backendId);
    if (!backend) return { mode: 'standard', downgraded: false, unsupportedFullAuto: false };
    const normalized = ['readonly', 'standard', 'full-auto'].includes(mode) ? mode : 'standard';
    if (normalized === 'full-auto') {
        const allowed = backend.permissionModes.includes('standard') ? 'standard' : (backend.permissionModes[0] || 'readonly');
        return { mode: allowed, downgraded: true, unsupportedFullAuto: true };
    }
    if (!backend.permissionModes.includes(normalized)) {
        return { mode: backend.permissionModes[0] || 'readonly', downgraded: true, unsupportedFullAuto: false, unsupportedMode: normalized };
    }
    return { mode: normalized, downgraded: false, unsupportedFullAuto: false };
}

// Codex sandbox/approval parameters per chat-in-one grade (arch §3.6).
// `standard` deliberately uses the read-only sandbox so any write/command needs
// an approval request instead of silently running.
// `thread/start` takes `sandbox` as a SandboxMode string; `turn/start` takes
// `sandboxPolicy` as an internally tagged object ({ type: 'readOnly' }) —
// verified against real codex-cli 0.147.0 (string form is rejected with -32600).
function codexPolicyFor(mode) {
    if (mode === 'readonly') {
        return { sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'never' };
    }
    return { sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'on-request' };
}

function compareVersions(a, b) {
    const parse = value => String(value || '').split('.').map(part => {
        const number = parseInt(String(part).replace(/[^0-9].*$/, ''), 10);
        return Number.isFinite(number) ? number : 0;
    });
    const left = parse(a);
    const right = parse(b);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const l = left[i] || 0;
        const r = right[i] || 0;
        if (l > r) return 1;
        if (l < r) return -1;
    }
    return 0;
}

function isVersionSupported(version) {
    if (!version) return false;
    return compareVersions(version, MIN_CODEX_VERSION) >= 0;
}

// True when major.minor differ from the baseline (notice-worthy but allowed).
function isVersionUnverified(version) {
    if (!version) return false;
    const base = MIN_CODEX_VERSION.split('.');
    const parts = String(version).split('.');
    return parts[0] !== base[0] || parts[1] !== base[1];
}

// Selection validation used by run.js before any process is spawned.
function validateSelection({ backendId, enabled, configured, workspaceId }) {
    const backend = getBackend(backendId);
    if (!backend) return { ok: false, code: 'external_backend_invalid', error: '未知的外部引擎' };
    if (!configured) return { ok: false, code: 'external_not_configured', error: '尚未选择外部引擎可执行文件' };
    if (enabled !== true) return { ok: false, code: 'external_not_enabled', error: '外部引擎未启用' };
    if (typeof workspaceId !== 'string' || !workspaceId) {
        return { ok: false, code: 'external_workspace_required', error: '外部引擎需要先选择工作区' };
    }
    return { ok: true, backend };
}

module.exports = {
    CODEX_CLI,
    BUILTIN,
    MIN_CODEX_VERSION,
    CODEX_APP_SERVER_ARGS,
    listBackends,
    getBackend,
    normalizeBackendId,
    isExternalBackend,
    mapPermissionMode,
    codexPolicyFor,
    compareVersions,
    isVersionSupported,
    isVersionUnverified,
    validateSelection
};
