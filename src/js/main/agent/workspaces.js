// Workspace registry and path containment. Workspaces can only be added through
// the native directory dialog (ipc.js), never from a renderer-supplied path.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { getStore } = require('../store');
let electronApp = null;
try { electronApp = require('electron').app || null; } catch (_) { electronApp = null; }

const DEFAULT_WORKSPACE_ID = 'ws-default';
const DEFAULT_WORKSPACE_NAME = '默认工作区';

const pathApi = process.platform === 'win32' ? path.win32 : path.posix;
const caseInsensitive = process.platform === 'win32';

function normalizeForCompare(target) {
    const resolved = pathApi.resolve(target);
    return caseInsensitive ? resolved.toLowerCase() : resolved;
}

// V21-A2: continuation compares the whole workspace snapshot (id + path).
// Compare normalized paths so Windows casing/trailing separators do not count
// as a different workspace, while a repaired path under the same id does.
function sameWorkspacePath(left, right) {
    if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) return false;
    try { return normalizeForCompare(left) === normalizeForCompare(right); } catch (_) { return false; }
}

function isSameOrInside(root, target) {
    const normalizedRoot = normalizeForCompare(root);
    const normalizedTarget = normalizeForCompare(target);
    if (normalizedRoot === normalizedTarget) return true;
    const prefix = normalizedRoot.endsWith(pathApi.sep) ? normalizedRoot : normalizedRoot + pathApi.sep;
    return normalizedTarget.startsWith(prefix);
}

function relativeTo(root, target) {
    return pathApi.relative(root, target).split(pathApi.sep).join('/');
}

function listWorkspaces() {
    const stored = getStore()?.get('agentWorkspaces');
    if (!Array.isArray(stored)) return [];
    const list = stored.filter(item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.path === 'string')
        .map(item => ({
            id: item.id, name: String(item.name || pathApi.basename(item.path) || item.id),
            path: item.path, addedAt: Number(item.addedAt) || 0, available: isDirectory(item.path),
            ...(item.defaultPermissionMode === 'full-auto' ? { defaultPermissionMode: 'full-auto' } : {})
        }));
    // v2.1: default workspace is always first; other workspaces keep add order.
    return list.sort((a, b) => {
        if (a.id === DEFAULT_WORKSPACE_ID && b.id !== DEFAULT_WORKSPACE_ID) return -1;
        if (b.id === DEFAULT_WORKSPACE_ID && a.id !== DEFAULT_WORKSPACE_ID) return 1;
        return (a.addedAt || 0) - (b.addedAt || 0);
    });
}

function getWorkspace(id) {
    if (typeof id !== 'string' || !id) return null;
    return listWorkspaces().find(item => item.id === id) || null;
}

// Main-process managed workspace default permission mode (never accepted from
// untrusted addWorkspace options). Used by the WeChat dedicated workspace so
// desktop UI and main loop share one default.
function setWorkspaceDefaultPermissionMode(id, mode) {
    if (typeof id !== 'string' || !id) return { ok: false, error: '缺少工作区 ID' };
    const nextMode = mode === 'full-auto' ? 'full-auto' : null;
    const store = getStore();
    const raw = store && typeof store.get === 'function' ? store.get('agentWorkspaces') : null;
    if (!Array.isArray(raw)) return { ok: false, error: '工作区列表不可用' };
    const target = raw.find(w => w && w.id === id);
    if (!target) return { ok: false, error: '工作区不存在' };
    if ((target.defaultPermissionMode || null) === nextMode) return { ok: true, changed: false, workspace: getWorkspace(id) };
    const next = raw.map(w => {
        if (!w || w.id !== id) return w;
        const copy = { ...w };
        if (nextMode) copy.defaultPermissionMode = nextMode;
        else delete copy.defaultPermissionMode;
        return copy;
    });
    store.set('agentWorkspaces', next);
    return { ok: true, changed: true, workspace: getWorkspace(id) };
}

// Returns { workspace } or { error }. Unknown ids never fall back to a path.
function resolveWorkspace(id) {
    if (typeof id !== 'string' || !id) return { error: '未选择工作区' };
    const workspace = getWorkspace(id);
    if (!workspace) return { error: '工作区不存在或已被移除' };
    let real;
    try {
        real = fs.realpathSync.native(workspace.path);
        if (!fs.statSync(real).isDirectory()) return { error: '工作区路径不是目录' };
    } catch (error) {
        return { error: '工作区目录不可用：' + (error.message || '无法访问') };
    }
    return { workspace: { ...workspace, path: real } };
}

function addWorkspace(dirPath, options = {}) {
    if (typeof dirPath !== 'string' || !dirPath.trim()) return { ok: false, error: '无效的目录路径' };
    let real;
    try {
        real = fs.realpathSync.native(dirPath);
        if (!fs.statSync(real).isDirectory()) return { ok: false, error: '所选路径不是目录' };
    } catch (error) {
        return { ok: false, error: '无法访问所选目录：' + (error.message || '') };
    }
    const workspaces = listWorkspaces();
    const existing = workspaces.find(item => normalizeForCompare(item.path) === normalizeForCompare(real));
    if (existing) return { ok: true, workspace: existing, workspaces };
    const name = String(options.name || '').trim() || pathApi.basename(real) || real;
    const workspace = {
        id: 'ws-' + crypto.randomBytes(6).toString('hex'),
        name,
        path: real,
        addedAt: Date.now()
    };
    const next = [...(Array.isArray(getStore()?.get('agentWorkspaces')) ? getStore().get('agentWorkspaces') : workspaces), workspace];
    getStore()?.set('agentWorkspaces', next);
    return { ok: true, workspace, workspaces: next };
}

function removeWorkspace(id, options = {}) {
    if (typeof id !== 'string' || !id) return { ok: false, code: 'invalid', error: '无效的工作区 ID' };
    if (id === DEFAULT_WORKSPACE_ID) return { ok: false, code: 'default_workspace', error: '默认工作区不能移除' };
    if (isWorkspaceActive(id)) return { ok: false, code: 'in_use', error: '该工作区正在被运行中的任务使用，暂时无法移除' };
    const store = getStore();
    const stored = Array.isArray(store?.get('agentWorkspaces')) ? store.get('agentWorkspaces') : [];
    const next = stored.filter(item => item && item.id !== id);
    if (next.length === stored.length) return { ok: false, code: 'not_found', error: '工作区不存在' };
    // v2.1 decision 3: chats referencing the removed workspace lose workspaceId
    // and fall into the "未选择工作区" group; nothing on disk is deleted.
    const chatsRaw = store?.get('chats');
    const chats = Array.isArray(chatsRaw) ? chatsRaw : null;
    const movedChatIds = [];
    let nextChats = chats;
    if (chats) {
        let changed = false;
        nextChats = chats.map(chat => {
            if (!chat || chat.workspaceId !== id) return chat;
            const copy = { ...chat };
            delete copy.workspaceId;
            delete copy.workspaceSkipped;
            delete copy.permissionMode;
            movedChatIds.push(chat.id);
            changed = true;
            return copy;
        });
        if (!changed) nextChats = chats;
    }
    // V21-A3: clear permission grants BEFORE touching the store. A failed
    // store write must never leave a full-auto grant for a removed workspace.
    try {
        const permissionState = require('./permissionState');
        for (const chatId of movedChatIds) permissionState.clearPermissionState(chatId);
    } catch (_) { /* permission module unavailable */ }
    if (typeof options.beforeCommit === 'function') {
        try { options.beforeCommit(movedChatIds.slice(), id); } catch (_) { /* token cleanup is best-effort */ }
    }
    // V21-A3: write both keys in sequence and restore both snapshots on
    // failure, so an exception can never leave a half state behind.
    try {
        store.set('agentWorkspaces', next);
        if (chats && movedChatIds.length) store.set('chats', nextChats);
    } catch (error) {
        try { store.set('agentWorkspaces', stored); } catch (_) { /* restore best-effort */ }
        try { if (chats && movedChatIds.length) store.set('chats', chats); } catch (_) { /* restore best-effort */ }
        return { ok: false, code: 'store_error', error: '移除工作区失败：' + (error?.message || String(error)) };
    }
    // G3: the workspace is gone from the registry; clean up its standing
    // sandbox grant / Low label asynchronously (never blocks or fails the
    // removal; a missing helper is a no-op). The path is taken from the
    // removed record, never from renderer input.
    const removedRecord = stored.find(item => item && item.id === id);
    if (removedRecord && typeof removedRecord.path === 'string' && removedRecord.path) {
        try {
            const sandbox = require('./sandbox');
            Promise.resolve(sandbox.cleanupWorkspaceSandbox(removedRecord.path))
                .catch(() => { /* cleanup is best-effort */ });
        } catch (_) { /* sandbox module unavailable */ }
    }
    return { ok: true, workspaces: listWorkspaces(), movedChatIds, movedCount: movedChatIds.length };
}

// --- v2.1 default workspace ---------------------------------------------------

function isDefaultWorkspace(id) {
    return id === DEFAULT_WORKSPACE_ID;
}

function getDefaultWorkspace() {
    return listWorkspaces().find(item => item.id === DEFAULT_WORKSPACE_ID) || null;
}

function isDirectory(target) {
    try {
        return !!target && fs.statSync(target).isDirectory();
    } catch (_) {
        return false;
    }
}

// Resolve and create the default workspace directory. Only a non-packaged
// build may override it through LIGHTPILOT_DEFAULT_WORKSPACE_DIR (or legacy env).
function resolveDefaultWorkspacePath() {
    const candidates = [];
    try {
        const envDir = process.env.LIGHTPILOT_DEFAULT_WORKSPACE_DIR || process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR;
        if (!(electronApp && electronApp.isPackaged === true) && envDir) {
            candidates.push({ path: path.resolve(envDir), base: 'env' });
        }
    } catch (_) { /* ignore */ }
    try {
        const documents = electronApp?.getPath?.('documents');
        if (typeof documents === 'string' && documents) {
            candidates.push({ path: path.join(documents, 'LightPilot', 'workspace'), base: 'documents' });
        }
    } catch (_) { /* ignore */ }
    try {
        const userData = electronApp?.getPath?.('userData');
        if (typeof userData === 'string' && userData) {
            candidates.push({ path: path.join(userData, 'workspace'), base: 'userData' });
        }
    } catch (_) { /* ignore */ }
    let lastError = null;
    for (const candidate of candidates) {
        try {
            fs.mkdirSync(candidate.path, { recursive: true });
            const real = fs.realpathSync.native(candidate.path);
            if (!fs.statSync(real).isDirectory()) throw new Error('默认工作区路径不是目录');
            return { ok: true, path: real, base: candidate.base };
        } catch (error) {
            lastError = error;
        }
    }
    return { ok: false, error: '无法创建默认工作区目录：' + (lastError?.message || '没有可用路径') };
}

function ensureDefaultWorkspace() {
    try {
        const store = getStore();
        if (!store) return { ok: false, code: 'default_workspace_unavailable', error: '存储尚未初始化', workspaces: [] };
        const stored = Array.isArray(store.get('agentWorkspaces')) ? store.get('agentWorkspaces') : [];
        const existingDefault = stored.find(item => item && item.id === DEFAULT_WORKSPACE_ID);
        if (existingDefault) {
            // Seamless relocation: if the default workspace still points at the
            // legacy <Documents>/<legacy-brand>/workspace folder, move it to
            // <Documents>/LightPilot/workspace so branding is consistent.
            try {
                const documents = electronApp?.getPath?.('documents');
                if (typeof documents === 'string' && documents && isDirectory(existingDefault.path)) {
                    const legacyDir = path.join(documents, 'chat-in-one', 'workspace');
                    const newDir = path.join(documents, 'LightPilot', 'workspace');
                    if (normalizeForCompare(existingDefault.path) === normalizeForCompare(legacyDir)
                        && normalizeForCompare(legacyDir) !== normalizeForCompare(newDir)) {
                        const targetReady = !fs.existsSync(newDir)
                            || (isDirectory(newDir) && fs.readdirSync(newDir).length === 0);
                        if (targetReady) {
                            fs.mkdirSync(path.dirname(newDir), { recursive: true });
                            if (fs.existsSync(newDir)) fs.rmdirSync(newDir);
                            fs.renameSync(existingDefault.path, newDir);
                            existingDefault.path = fs.realpathSync.native(newDir);
                            store.set('agentWorkspaces', stored);
                        }
                    }
                }
            } catch (_) { /* if move fails (locked file), keep existing valid path */ }
            if (isDirectory(existingDefault.path)) {
                return {
                    ok: true, workspace: { ...existingDefault }, workspaces: listWorkspaces(),
                    created: false, repaired: false
                };
            }
            const resolved = resolveDefaultWorkspacePath();
            if (!resolved.ok) {
                return { ok: false, code: 'default_workspace_unavailable', error: resolved.error, workspaces: listWorkspaces() };
            }
            existingDefault.path = resolved.path;
            if (!existingDefault.name) existingDefault.name = DEFAULT_WORKSPACE_NAME;
            store.set('agentWorkspaces', stored);
            return {
                ok: true, workspace: { ...existingDefault }, workspaces: listWorkspaces(),
                created: false, repaired: true
            };
        }
        const resolved = resolveDefaultWorkspacePath();
        if (!resolved.ok) {
            return { ok: false, code: 'default_workspace_unavailable', error: resolved.error, workspaces: listWorkspaces() };
        }
        // Merge a pre-existing user workspace that points to the same path.
        const samePath = stored.find(item => item && typeof item.path === 'string'
            && normalizeForCompare(item.path) === normalizeForCompare(resolved.path));
        if (samePath) {
            const oldId = samePath.id;
            samePath.id = DEFAULT_WORKSPACE_ID;
            if (!samePath.name) samePath.name = DEFAULT_WORKSPACE_NAME;
            store.set('agentWorkspaces', stored);
            if (oldId && oldId !== DEFAULT_WORKSPACE_ID) {
                const chats = store.get('chats');
                if (Array.isArray(chats)) {
                    let changed = false;
                    for (const chat of chats) {
                        if (chat && chat.workspaceId === oldId) { chat.workspaceId = DEFAULT_WORKSPACE_ID; changed = true; }
                    }
                    if (changed) store.set('chats', chats);
                }
            }
            return {
                ok: true, workspace: { ...samePath }, workspaces: listWorkspaces(),
                created: false, repaired: true, merged: true
            };
        }
        const workspace = {
            id: DEFAULT_WORKSPACE_ID,
            name: DEFAULT_WORKSPACE_NAME,
            path: resolved.path,
            addedAt: Date.now()
        };
        store.set('agentWorkspaces', [workspace, ...stored]);
        return { ok: true, workspace: { ...workspace }, workspaces: listWorkspaces(), created: true, repaired: false };
    } catch (error) {
        return { ok: false, code: 'default_workspace_unavailable', error: error?.message || String(error), workspaces: listWorkspaces() };
    }
}

function renameWorkspace(id, name) {
    if (typeof id !== 'string' || !id) return { ok: false, code: 'not_found', error: '工作区不存在' };
    if (typeof name !== 'string') return { ok: false, code: 'invalid_name', error: '工作区名称需为 1–40 个字符，且不能包含控制字符' };
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > 40 || /[\u0000-\u001f\u007f\u202A-\u202E\u2066-\u2069]/.test(trimmed)) {
        return { ok: false, code: 'invalid_name', error: '工作区名称需为 1–40 个字符，且不能包含控制字符' };
    }
    const stored = Array.isArray(getStore()?.get('agentWorkspaces')) ? getStore().get('agentWorkspaces') : [];
    const target = stored.find(item => item && item.id === id);
    if (!target) return { ok: false, code: 'not_found', error: '工作区不存在' };
    target.name = trimmed;
    getStore()?.set('agentWorkspaces', stored);
    return { ok: true, workspace: { id: target.id, name: target.name, path: target.path, addedAt: Number(target.addedAt) || 0 }, workspaces: listWorkspaces() };
}

// --- Active-run bookkeeping ---------------------------------------------------
const activeWorkspaceRuns = new Map();

function acquireWorkspace(id, runId) {
    if (!id) return;
    let runs = activeWorkspaceRuns.get(id);
    if (!runs) { runs = new Set(); activeWorkspaceRuns.set(id, runs); }
    if (runId) runs.add(runId);
}

function releaseWorkspace(id, runId) {
    const runs = activeWorkspaceRuns.get(id);
    if (!runs) return;
    if (runId) runs.delete(runId); else runs.clear();
    if (!runs.size) activeWorkspaceRuns.delete(id);
}

function isWorkspaceActive(id) {
    return (activeWorkspaceRuns.get(id)?.size || 0) > 0;
}

// --- Path containment ---------------------------------------------------------
const RESERVED_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

// Model-supplied paths are strictly relative. Rejects absolute paths, drive
// letters, UNC/extended prefixes, ADS colons, control characters, trailing
// dots/spaces and Windows reserved device names.
function validateRelativePathInput(rawInput) {
    if (rawInput == null || rawInput === '') return { ok: true, input: '.' };
    if (typeof rawInput !== 'string') return failure('invalid_path', '路径必须是字符串');
    if (/[\u0000-\u001f\u007f]/.test(rawInput)) return failure('invalid_path', '路径包含非法控制字符');
    if (rawInput.includes(':')) return failure('invalid_path', '路径不允许包含盘符或冒号（备用数据流）：' + rawInput);
    if (/^[\\/]/.test(rawInput)) return failure('invalid_path', '仅支持工作区内的相对路径，已拒绝绝对路径：' + rawInput);
    const segments = rawInput.split(/[\\/]+/).filter(segment => segment.length > 0);
    if (!segments.length) return { ok: true, input: '.' };
    for (const segment of segments) {
        if (segment === '.' || segment === '..') continue;
        if (/[. ]$/.test(segment)) return failure('invalid_path', '路径段不允许以点或空格结尾：' + rawInput);
        if (RESERVED_DEVICE_NAME.test(segment)) return failure('invalid_path', '路径包含 Windows 保留设备名：' + rawInput);
    }
    return { ok: true, input: segments.join('/') };
}

function failure(code, message) {
    return { ok: false, error: { code, message } };
}

// Resolve a workspace-relative path and prove it cannot escape the workspace,
// including through symlinks or NTFS junctions. Returns:
//   { ok:true, root, absolute, relative, exists } or { ok:false, error:{code,message} }
async function resolveInside(rootPath, inputPath) {
    if (typeof rootPath !== 'string' || !rootPath.trim()) return failure('invalid_workspace', '工作区路径无效');
    const validated = validateRelativePathInput(inputPath);
    if (!validated.ok) return validated;
    const input = validated.input;
    let rootReal;
    try {
        rootReal = await fsp.realpath(rootPath);
        if (rootReal.startsWith('\\\\?\\')) rootReal = rootReal.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
        const stat = await fsp.stat(rootReal);
        if (!stat.isDirectory()) return failure('invalid_workspace', '工作区路径不是目录');
    } catch (error) {
        return failure('invalid_workspace', '工作区目录不可用：' + (error.message || '无法访问'));
    }
    // Lexical normalisation + boundary check (path.relative is case-insensitive
    // on Windows and respects segment boundaries, avoiding sibling-root bypass).
    const resolved = pathApi.resolve(rootReal, input);
    if (!isSameOrInside(rootReal, resolved)) {
        return failure('outside_workspace', '路径超出工作区范围，已拒绝：' + input);
    }
    let candidate;
    let exists = true;
    try {
        candidate = await fsp.realpath(resolved);
    } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') {
            return failure('path_unavailable', '无法访问路径：' + (error.message || '未知错误'));
        }
        exists = false;
        // Resolve the nearest existing ancestor so a symlink/junction earlier in
        // the path cannot redirect a not-yet-created target outside the root.
        let existing = resolved;
        const remainder = [];
        let realAncestor = null;
        while (true) {
            try {
                realAncestor = await fsp.realpath(existing);
                break;
            } catch (ancestorError) {
                if (ancestorError.code !== 'ENOENT' && ancestorError.code !== 'ENOTDIR') {
                    return failure('path_unavailable', '无法访问路径：' + (ancestorError.message || '未知错误'));
                }
                const parent = pathApi.dirname(existing);
                if (parent === existing) return failure('invalid_path', '无法解析路径：' + input);
                const segment = pathApi.basename(existing);
                if (segment === '.' || segment === '..' || !segment || /[. ]$/.test(segment)) {
                    return failure('invalid_path', '路径包含无法解析的路径段：' + input);
                }
                remainder.unshift(segment);
                existing = parent;
            }
        }
        if (realAncestor.startsWith('\\\\?\\')) realAncestor = realAncestor.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
        candidate = pathApi.resolve(realAncestor, ...remainder);
    }
    if (candidate.startsWith('\\\\?\\')) candidate = candidate.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
    if (!isSameOrInside(rootReal, candidate)) {
        return failure('outside_workspace', '路径通过符号链接或目录联接指向工作区外，已拒绝：' + input);
    }
    return {
        ok: true,
        root: rootReal,
        absolute: candidate,
        relative: relativeTo(rootReal, candidate) || '.',
        exists
    };
}

// Final re-check performed inside tools immediately before fs operations.
async function revalidateInside(rootPath, inputPath) {
    return resolveInside(rootPath, inputPath);
}

// True when `candidate` exists and its real path stays inside rootReal.
async function isRealPathInside(rootReal, candidate) {
    try {
        const real = await fsp.realpath(candidate);
        return isSameOrInside(rootReal, real);
    } catch (_) {
        return false;
    }
}

// Git metadata paths that can lead to code execution on later git operations.
function isProtectedPath(rootPath, absolutePath) {
    if (typeof rootPath !== 'string' || typeof absolutePath !== 'string') return false;
    if (!isSameOrInside(rootPath, absolutePath)) return false;
    const rel = relativeTo(rootPath, absolutePath).toLowerCase();
    return rel === '.git' || rel === '.git/config' || rel.startsWith('.git/hooks/') || rel.startsWith('.git/info/');
}

module.exports = {
    DEFAULT_WORKSPACE_ID,
    DEFAULT_WORKSPACE_NAME,
    listWorkspaces,
    setWorkspaceDefaultPermissionMode,
    getWorkspace,
    resolveWorkspace,
    addWorkspace,
    removeWorkspace,
    resolveDefaultWorkspacePath,
    ensureDefaultWorkspace,
    getDefaultWorkspace,
    isDefaultWorkspace,
    renameWorkspace,
    acquireWorkspace,
    releaseWorkspace,
    isWorkspaceActive,
    validateRelativePathInput,
    resolveInside,
    revalidateInside,
    isRealPathInside,
    isProtectedPath,
    isSameOrInside,
    sameWorkspacePath,
    relativeTo
};
