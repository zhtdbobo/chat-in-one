// Workspace registry and path containment. Workspaces can only be added through
// the native directory dialog (ipc.js), never from a renderer-supplied path.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { getStore } = require('../store');

const pathApi = process.platform === 'win32' ? path.win32 : path.posix;
const caseInsensitive = process.platform === 'win32';

function normalizeForCompare(target) {
    const resolved = pathApi.resolve(target);
    return caseInsensitive ? resolved.toLowerCase() : resolved;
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
    return stored.filter(item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.path === 'string')
        .map(item => ({ id: item.id, name: String(item.name || pathApi.basename(item.path) || item.id), path: item.path, addedAt: Number(item.addedAt) || 0 }));
}

function getWorkspace(id) {
    if (typeof id !== 'string' || !id) return null;
    return listWorkspaces().find(item => item.id === id) || null;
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
    const next = [...workspaces, workspace];
    getStore()?.set('agentWorkspaces', next);
    return { ok: true, workspace, workspaces: next };
}

function removeWorkspace(id) {
    if (typeof id !== 'string' || !id) return { ok: false, code: 'invalid', error: '无效的工作区 ID' };
    if (isWorkspaceActive(id)) return { ok: false, code: 'in_use', error: '该工作区正在被运行中的任务使用，暂时无法移除' };
    const workspaces = listWorkspaces();
    const next = workspaces.filter(item => item.id !== id);
    if (next.length === workspaces.length) return { ok: false, code: 'not_found', error: '工作区不存在' };
    getStore()?.set('agentWorkspaces', next);
    return { ok: true, workspaces: next };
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
    listWorkspaces,
    getWorkspace,
    resolveWorkspace,
    addWorkspace,
    removeWorkspace,
    acquireWorkspace,
    releaseWorkspace,
    isWorkspaceActive,
    validateRelativePathInput,
    resolveInside,
    revalidateInside,
    isRealPathInside,
    isProtectedPath,
    isSameOrInside,
    relativeTo
};
