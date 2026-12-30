// v2 Phase A security fix (PA-B1): authoritative, in-memory permission-grade
// state. This is the ONLY source the Agent loop trusts. It is never read from
// or written to chats/settings; a window reload / app restart / new chat
// yields a missing entry -> 'standard'. full-auto requires a main-process
// confirmation (dialog) recorded as a grant (grantId/confirmedAt).
//
// No persistence exists on purpose: full-auto is "本会话" only.
const permissionStates = new Map();
const workspaceDefaultModes = new Map(); // workspaceId -> 'full-auto' (main-process explicit registration)
const lastDefaultWorkspaceByChat = new Map(); // chatId -> workspaceId (session hint for no-arg reads)
let materializingWorkspaceDefault = false;

function workspaceDefaultPermissionMode(workspaceId) {
    if (!workspaceId) return null;
    const wid = String(workspaceId);
    if (workspaceDefaultModes.get(wid) === 'full-auto') return 'full-auto';
    try {
        const ws = require('./workspaces').getWorkspace(wid);
        return ws && ws.defaultPermissionMode === 'full-auto' ? 'full-auto' : null;
    } catch (_) {
        return null;
    }
}

function setWorkspaceDefaultMode(workspaceId, mode) {
    if (typeof workspaceId !== 'string' || !workspaceId) return;
    if (mode === 'full-auto') workspaceDefaultModes.set(workspaceId, 'full-auto');
    else workspaceDefaultModes.delete(workspaceId);
}

// Materialize an in-memory workspace-default full-auto grant on first read unless
// the user explicitly set a grade on this chat in the current session. Auto-default
// entries are tagged confirmedBy:'workspace-default'; any user action via
// setPermissionState/grantFullAuto overwrites confirmedBy (or mode) and is respected.
function applyWorkspaceDefaultIfUnset(chatId, workspaceId) {
    if (materializingWorkspaceDefault) return;
    const key = chatKey(chatId);
    if (!key) return;
    const wid = workspaceId != null && workspaceId !== '' ? String(workspaceId) : (lastDefaultWorkspaceByChat.get(key) || null);
    if (!wid || workspaceDefaultPermissionMode(wid) !== 'full-auto') return;
    const raw = permissionStates.get(key);
    if (raw && raw.confirmedBy !== 'workspace-default') return; // explicit user/manual state -> respect
    if (raw && raw.mode === 'full-auto' && raw.confirmedBy === 'workspace-default' && raw.workspaceId === wid) {
        lastDefaultWorkspaceByChat.set(key, wid);
        return;
    }
    materializingWorkspaceDefault = true;
    try {
        grantFullAuto(key, { workspaceId: wid, confirmedBy: 'workspace-default' });
        lastDefaultWorkspaceByChat.set(key, wid);
    } finally {
        materializingWorkspaceDefault = false;
    }
}

const MODES = Object.freeze(['readonly', 'standard', 'full-auto']);
const RANK = Object.freeze({ readonly: 0, standard: 1, 'full-auto': 2 });

function normalizePermissionMode(mode) {
    return MODES.includes(mode) ? mode : 'standard';
}

function defaultState() {
    return {
        mode: 'standard', grantId: null, confirmedAt: null, confirmedBy: null, workspaceId: null,
        // v2.3 M4: danger-full-access is an explicit, separately confirmed
        // grant on top of full-auto (no sandbox; never implied by full-auto).
        dangerFullAccess: false, dangerGrantId: null, dangerConfirmedAt: null
    };
}

function chatKey(chatId) {
    return typeof chatId === 'string' ? chatId : (chatId == null ? '' : String(chatId));
}

function getPermissionState(chatId) {
    applyWorkspaceDefaultIfUnset(chatId, null);
    const entry = permissionStates.get(chatKey(chatId));
    if (!entry) return { ...defaultState(), source: 'default' };
    return { ...entry, source: 'session' };
}

function getPermissionMode(chatId) {
    const entry = permissionStates.get(chatKey(chatId));
    return entry ? entry.mode : 'standard';
}

// Strictest of two modes: readonly < standard < full-auto in permissiveness.
// Used by the loop for "权限只能即时收紧、放宽只在下一 run": effective =
// stricter(current authoritative state, run-start snapshot).
function stricterPermissionMode(a, b) {
    const left = normalizePermissionMode(a);
    const right = normalizePermissionMode(b);
    return RANK[left] <= RANK[right] ? left : right;
}

function setPermissionState(chatId, mode, meta = {}) {
    const key = chatKey(chatId);
    const normalized = normalizePermissionMode(mode);
    if (normalized === 'standard') {
        permissionStates.set(key, { ...defaultState() });
        return getPermissionState(chatId);
    }
    const state = {
        mode: normalized,
        grantId: meta.grantId || null,
        confirmedAt: Number(meta.confirmedAt) || null,
        confirmedBy: meta.confirmedBy || null,
        workspaceId: meta.workspaceId == null ? null : String(meta.workspaceId),
        dangerFullAccess: false,
        dangerGrantId: null,
        dangerConfirmedAt: null
    };
    permissionStates.set(key, state);
    return getPermissionState(chatId);
}

function grantFullAuto(chatId, meta = {}) {
    return setPermissionState(chatId, 'full-auto', {
        grantId: meta.grantId || ('pm-grant-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)),
        confirmedAt: Number(meta.confirmedAt) || Date.now(),
        confirmedBy: meta.confirmedBy || 'user',
        workspaceId: meta.workspaceId == null ? null : String(meta.workspaceId)
    });
}

// v2.3 M4: explicit danger-full-access grant (no sandbox). Requires the
// full-auto grant context and is bound to the same (chatId, workspaceId).
function grantDangerFullAccess(chatId, meta = {}) {
    const state = setPermissionState(chatId, 'full-auto', {
        grantId: meta.grantId || ('pm-grant-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)),
        confirmedAt: Number(meta.confirmedAt) || Date.now(),
        confirmedBy: 'user',
        workspaceId: meta.workspaceId == null ? null : String(meta.workspaceId)
    });
    const entry = permissionStates.get(chatKey(chatId));
    if (entry) {
        entry.dangerFullAccess = true;
        entry.dangerGrantId = meta.dangerGrantId || state.grantId || null;
        entry.dangerConfirmedAt = Number(meta.dangerConfirmedAt) || Number(meta.confirmedAt) || Date.now();
    }
    return getPermissionState(chatId);
}

function clearPermissionState(chatId) {
    permissionStates.delete(chatKey(chatId));
    lastDefaultWorkspaceByChat.delete(chatKey(chatId));
    try { require('./approvalMemory').clearToolGrants(chatId); } catch (_) { /* optional */ }
}

function clearAllPermissionStates() {
    permissionStates.clear();
    lastDefaultWorkspaceByChat.clear();
    try { require('./approvalMemory').clearAllToolGrants(); } catch (_) { /* optional */ }
}

function hasFullAutoGrant(chatId, grantId) {
    const entry = permissionStates.get(chatKey(chatId));
    return !!(entry && entry.mode === 'full-auto' && entry.grantId
        && (grantId === undefined || entry.grantId === grantId));
}

function getPermissionSnapshot(chatId) {
    const state = getPermissionState(chatId);
    return {
        mode: state.mode, grantId: state.grantId, confirmedAt: state.confirmedAt, confirmedBy: state.confirmedBy,
        workspaceId: state.workspaceId, dangerFullAccess: state.dangerFullAccess === true,
        dangerGrantId: state.dangerGrantId || null, dangerConfirmedAt: state.dangerConfirmedAt || null
    };
}

// v2 Phase B (PB-B1): a full-auto grant is scoped to the exact chat AND the
// workspace that was confirmed. Any other workspace (or no workspace) sees
// standard instead; other grades (readonly/standard) are not workspace-scoped.
function getEffectiveAuthoritativeState(chatId, workspaceId) {
    applyWorkspaceDefaultIfUnset(chatId, workspaceId);
    const state = getPermissionState(chatId);
    if (state.mode !== 'full-auto') return { ...state, mismatch: false };
    const grantWorkspaceId = state.workspaceId || null;
    const targetWorkspaceId = workspaceId == null ? null : String(workspaceId);
    if (!targetWorkspaceId || !grantWorkspaceId || grantWorkspaceId !== targetWorkspaceId) {
        return { ...state, mode: 'standard', grantId: null, confirmedAt: null, mismatch: true, dangerFullAccess: false, dangerGrantId: null, dangerConfirmedAt: null };
    }
    return { ...state, mismatch: false };
}

module.exports = {
    MODES,
    setWorkspaceDefaultMode,
    workspaceDefaultPermissionMode,
    getPermissionState,
    getPermissionMode,
    getPermissionSnapshot,
    getEffectiveAuthoritativeState,
    setPermissionState,
    grantFullAuto,
    grantDangerFullAccess,
    clearPermissionState,
    clearAllPermissionStates,
    hasFullAutoGrant,
    stricterPermissionMode,
    normalizePermissionMode
};
