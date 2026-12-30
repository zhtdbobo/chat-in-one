'use strict';
// Workspace file explorer backend for the right-panel 文件 sheet.
// Every target is resolved with workspaces.resolveInside (realpath containment
// against symlink/traversal escape). Delete moves to OS recycle bin via shell.trashItem.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { resolveInside, isProtectedPath } = require('./agent/workspaces');

const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_LIST_ITEMS = 800;

function cleanEntryName(name) {
    const raw = String(name == null ? '' : name).trim();
    if (!raw || raw === '.' || raw === '..') return null;
    if (raw.length > 200) return null;
    if (/[\/\\<>"|?*\x00-\x1f]/.test(raw)) return null;
    return raw;
}

async function listWorkspaceDir(rootPath, relPath = '.') {
    const r = await resolveInside(rootPath, relPath || '.');
    if (!r.ok) return r;
    try {
        const stat = await fsp.stat(r.absolute);
        if (!stat.isDirectory()) return { ok: false, code: 'not_directory', error: '目标不是文件夹' };
        const dirents = await fsp.readdir(r.absolute, { withFileTypes: true });
        const rootAbs = path.resolve(rootPath);
        const items = [];
        for (const d of dirents) {
            if (d.name === '.git') continue;
            const full = path.join(r.absolute, d.name);
            const rel = path.relative(rootAbs, full).split(path.sep).join('/');
            items.push({
                name: d.name,
                relPath: rel,
                isDir: d.isDirectory(),
                ext: d.isDirectory() ? '' : path.extname(d.name).toLowerCase()
            });
            if (items.length >= MAX_LIST_ITEMS) break;
        }
        items.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name, 'zh-CN')));
        const relOut = path.relative(rootAbs, r.absolute).split(path.sep).join('/');
        return { ok: true, relPath: relOut || '.', items };
    } catch (err) {
        return { ok: false, code: err.code || 'list_failed', error: String(err.message || err) };
    }
}

async function readWorkspaceFile(rootPath, relPath) {
    const r = await resolveInside(rootPath, relPath || '.');
    if (!r.ok) return r;
    try {
        const stat = await fsp.stat(r.absolute);
        if (stat.isDirectory()) return { ok: false, code: 'is_directory', error: '这是文件夹' };
        const fd = await fsp.open(r.absolute, 'r');
        try {
            const len = Math.min(stat.size, MAX_PREVIEW_BYTES);
            const buf = Buffer.alloc(len);
            await fd.read(buf, 0, len, 0);
            const sniffLen = Math.min(buf.length, 8192);
            for (let i = 0; i < sniffLen; i++) {
                if (buf[i] === 0) return { ok: true, binary: true, size: stat.size, name: path.basename(r.absolute), content: '' };
            }
            return {
                ok: true, binary: false, size: stat.size, name: path.basename(r.absolute),
                content: buf.toString('utf8'), truncated: stat.size > MAX_PREVIEW_BYTES
            };
        } finally {
            await fd.close();
        }
    } catch (err) {
        return { ok: false, code: err.code || 'read_failed', error: String(err.message || err) };
    }
}

async function createWorkspaceEntry(rootPath, parentRel, name, isDir) {
    const clean = cleanEntryName(name);
    if (!clean) return { ok: false, code: 'invalid_name', error: '名称无效或包含非法字符' };
    const parent = await resolveInside(rootPath, parentRel || '.');
    if (!parent.ok) return parent;
    const parentStat = await fsp.stat(parent.absolute).catch(() => null);
    if (!parentStat || !parentStat.isDirectory()) return { ok: false, code: 'not_directory', error: '目标父级不是文件夹' };
    const targetRel = parent.relative && parent.relative !== '.' ? parent.relative + '/' + clean : clean;
    const dest = await resolveInside(rootPath, targetRel);
    if (!dest.ok) return dest;
    try {
        await fsp.access(dest.absolute);
        return { ok: false, code: 'exists', error: '同名文件或文件夹已存在' };
    } catch (_) {}
    try {
        if (isDir) await fsp.mkdir(dest.absolute);
        else await fsp.writeFile(dest.absolute, '', { encoding: 'utf8', flag: 'wx' });
        return { ok: true };
    } catch (err) {
        return { ok: false, code: err.code || 'create_failed', error: String(err.message || err) };
    }
}

async function renameWorkspaceEntry(rootPath, relPath, newName) {
    if (!relPath || relPath === '.' || relPath === '/') return { ok: false, code: 'invalid_target', error: '不能重命名工作区根目录' };
    const clean = cleanEntryName(newName);
    if (!clean) return { ok: false, code: 'invalid_name', error: '名称无效或包含非法字符' };
    const src = await resolveInside(rootPath, relPath);
    if (!src.ok) return src;
    if (isProtectedPath(rootPath, src.absolute)) return { ok: false, code: 'protected_path', error: 'Git 内部文件受保护，不能重命名' };
    const destAbs = path.join(path.dirname(src.absolute), clean);
    const rootReal = await fsp.realpath(rootPath);
    const relToRoot = path.relative(rootReal, destAbs);
    if (!relToRoot || relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
        return { ok: false, code: 'outside_workspace', error: '目标路径超出工作区' };
    }
    if (isProtectedPath(rootPath, destAbs)) return { ok: false, code: 'protected_path', error: '目标为受保护路径' };
    try { await fsp.access(destAbs); return { ok: false, code: 'exists', error: '同名文件或文件夹已存在' }; } catch (_) {}
    try {
        await fsp.rename(src.absolute, destAbs);
        return { ok: true };
    } catch (err) {
        return { ok: false, code: err.code || 'rename_failed', error: String(err.message || err) };
    }
}

async function deleteWorkspaceEntry(rootPath, relPath, shellLike) {
    if (!relPath || relPath === '.' || relPath === '/') return { ok: false, code: 'invalid_target', error: '不能删除工作区根目录' };
    const src = await resolveInside(rootPath, relPath);
    if (!src.ok) return src;
    if (isProtectedPath(rootPath, src.absolute)) return { ok: false, code: 'protected_path', error: 'Git 内部文件受保护，不能删除' };
    try {
        if (shellLike && typeof shellLike.trashItem === 'function') await shellLike.trashItem(src.absolute);
        else await fsp.rm(src.absolute, { recursive: true, force: true });
        return { ok: true };
    } catch (err) {
        return { ok: false, code: err.code || 'delete_failed', error: String(err.message || err) };
    }
}

function registerWorkspaceFilesIpc(handleTrusted, resolveWorkspaceRoot, shellLike) {
    handleTrusted('local-fs-list', (event, payload = {}) => {
        const root = resolveWorkspaceRoot(payload.workspaceId);
        if (!root) return { ok: false, error: '未选择可用工作区' };
        return listWorkspaceDir(root, payload.relPath || '.');
    });
    handleTrusted('local-fs-read', (event, payload = {}) => {
        const root = resolveWorkspaceRoot(payload.workspaceId);
        if (!root) return { ok: false, error: '未选择可用工作区' };
        return readWorkspaceFile(root, payload.relPath);
    });
    handleTrusted('local-fs-create', (event, payload = {}) => {
        const root = resolveWorkspaceRoot(payload.workspaceId);
        if (!root) return { ok: false, error: '未选择可用工作区' };
        return createWorkspaceEntry(root, payload.parentRel || '.', payload.name, !!payload.isDir);
    });
    handleTrusted('local-fs-rename', (event, payload = {}) => {
        const root = resolveWorkspaceRoot(payload.workspaceId);
        if (!root) return { ok: false, error: '未选择可用工作区' };
        return renameWorkspaceEntry(root, payload.relPath, payload.name);
    });
    handleTrusted('local-fs-delete', (event, payload = {}) => {
        const root = resolveWorkspaceRoot(payload.workspaceId);
        if (!root) return { ok: false, error: '未选择可用工作区' };
        return deleteWorkspaceEntry(root, payload.relPath, shellLike);
    });
    handleTrusted('local-fs-open', async (event, payload = {}) => {
        const root = resolveWorkspaceRoot(payload.workspaceId);
        if (!root) return { ok: false, error: '未选择可用工作区' };
        const r = await resolveInside(root, payload.relPath || '.');
        if (!r.ok) return r;
        if (payload.reveal && shellLike && typeof shellLike.showItemInFolder === 'function') {
            shellLike.showItemInFolder(r.absolute);
            return { ok: true };
        }
        if (shellLike && typeof shellLike.openPath === 'function') {
            const errMsg = await shellLike.openPath(r.absolute);
            return errMsg ? { ok: false, error: errMsg } : { ok: true };
        }
        return { ok: false, error: '系统打开接口不可用' };
    });
}

module.exports = {
    cleanEntryName, listWorkspaceDir, readWorkspaceFile,
    createWorkspaceEntry, renameWorkspaceEntry, deleteWorkspaceEntry,
    registerWorkspaceFilesIpc
};
