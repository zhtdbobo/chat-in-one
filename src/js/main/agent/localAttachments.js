// Stage user-picked local files (path chips / dropped files) into the target
// chat workspace under attachments/ so Agent tools can access them inside the
// workspace boundary, and produce real chat attachments (image thumbnails +
// inline model data for images/PDF/text) instead of bare path text.
'use strict';

const fs = require('fs');
const path = require('node:path');
const { isSensitivePath } = require('./sensitive');

const MAX_ITEMS = 30;
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_INLINE_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_INLINE_PDF_BYTES = 20 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES = 2 * 1024 * 1024;

const MIME_BY_EXT = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
    '.log': 'text/plain', '.json': 'application/json', '.jsonl': 'application/json',
    '.yaml': 'application/x-yaml', '.yml': 'application/x-yaml', '.xml': 'application/xml',
    '.js': 'text/javascript', '.mjs': 'text/javascript', '.cjs': 'text/javascript', '.ts': 'text/plain',
    '.py': 'text/x-python', '.java': 'text/x-java-source', '.c': 'text/plain', '.cpp': 'text/plain',
    '.h': 'text/plain', '.css': 'text/css', '.html': 'text/html', '.sql': 'application/sql',
    '.zip': 'application/zip', '.mp4': 'video/mp4'
};

const INLINE_TEXT_EXTS = new Set([
    '.txt', '.md', '.csv', '.tsv', '.log', '.json', '.jsonl', '.yaml', '.yml', '.xml',
    '.js', '.mjs', '.cjs', '.ts', '.py', '.java', '.c', '.cpp', '.h', '.css', '.html', '.sql', '.ini', '.toml'
]);
const VISION_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

function mimeForName(name) {
    return MIME_BY_EXT[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream';
}

function safeBaseName(name) {
    const clean = String(name || 'file')
        .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
        .replace(/^\.+$/, '_')
        .trim()
        .slice(0, 120);
    return clean || 'file';
}

// Allocate a collision-free destination inside attachmentsDir without ever
// overwriting an existing file. Identical content already on disk is reused.
function writeUniqueInDir(destDir, baseName, buffer) {
    const ext = path.extname(baseName);
    const stem = baseName.slice(0, baseName.length - ext.length) || 'file';
    for (let n = 0; n < 1000; n++) {
        const candidateName = n === 0 ? baseName : `${stem}-${n}${ext}`;
        const candidate = path.join(destDir, candidateName);
        try {
            if (fs.existsSync(candidate)) {
                const st = fs.statSync(candidate);
                if (st.isFile() && st.size === buffer.length) {
                    const existing = fs.readFileSync(candidate);
                    if (existing.equals(buffer)) return candidate;
                }
                continue;
            }
            fs.writeFileSync(candidate, buffer, { flag: 'wx' });
            return candidate;
        } catch (error) {
            if (error && error.code === 'EEXIST') continue;
            throw error;
        }
    }
    throw new Error('目标目录可用文件名耗尽');
}

function stageLocalPathAttachments({ workspacePath, paths } = {}) {
    if (typeof workspacePath !== 'string' || !workspacePath) {
        return { ok: false, error: '缺少有效工作区路径，无法保存附件', items: [] };
    }
    const list = Array.isArray(paths) ? paths.slice(0, MAX_ITEMS) : [];
    if (!list.length) return { ok: true, items: [] };

    const attachDir = path.join(workspacePath, 'attachments');
    let attachDirReady = false;
    const items = [];

    for (const raw of list) {
        const clean = String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/^["']|["']$/g, '');
        if (!clean) continue;
        try {
            const stat = fs.statSync(clean);
            const baseName = path.basename(clean) || clean;
            if (stat.isDirectory()) {
                items.push({
                    ok: true, input: raw, isDirectory: true, copied: false,
                    name: baseName, path: clean, size: 0, type: 'inode/directory'
                });
                continue;
            }
            if (!stat.isFile()) {
                items.push({ ok: false, input: raw, name: baseName, reason: '不是普通文件' });
                continue;
            }
            const normalizedForSensitive = clean.replace(/\\/g, '/');
            if (isSensitivePath(normalizedForSensitive) || isSensitivePath(baseName)) {
                items.push({ ok: false, input: raw, name: baseName, reason: '敏感凭据文件不能作为附件读取' });
                continue;
            }
            if (stat.size > MAX_FILE_BYTES) {
                items.push({ ok: false, input: raw, name: baseName, reason: '文件超过 50MB 大小上限' });
                continue;
            }
            const type = mimeForName(baseName);
            const ext = path.extname(baseName).toLowerCase();
            const isVisionImage = VISION_IMAGE_MIMES.has(type);
            const canInlineImage = isVisionImage && stat.size <= MAX_INLINE_IMAGE_BYTES;
            const canInlinePdf = type === 'application/pdf' && stat.size <= MAX_INLINE_PDF_BYTES;
            const canInlineText = INLINE_TEXT_EXTS.has(ext) && stat.size <= MAX_INLINE_TEXT_BYTES;

            // Only create attachments/ when at least one file is copied.
            if (!attachDirReady) { fs.mkdirSync(attachDir, { recursive: true }); attachDirReady = true; }

            let buffer;
            const resolvedSrc = path.resolve(clean);
            // If source is already a plain file directly in this workspace's
            // attachments dir, use it in place (avoid self-copy duplicates).
            const directInPlace = path.dirname(resolvedSrc).toLowerCase() === path.resolve(attachDir).toLowerCase()
                && fs.realpathSync(resolvedSrc).toLowerCase().startsWith(fs.realpathSync(attachDir).toLowerCase() + path.sep);
            let destFile;
            if (directInPlace) {
                destFile = resolvedSrc;
            } else {
                buffer = fs.readFileSync(clean);
                destFile = writeUniqueInDir(attachDir, safeBaseName(baseName), buffer);
            }
            if (!buffer) buffer = fs.readFileSync(destFile);

            const destName = path.basename(destFile);
            const item = {
                ok: true, input: raw, isDirectory: false, copied: true,
                name: baseName, fileName: destName,
                localPath: 'attachments/' + destName.split(path.sep).join('/'),
                type, ext, size: buffer.length, isImage: isVisionImage
            };
            if (canInlineImage || canInlinePdf || canInlineText) {
                item.data = `data:${type};base64,${buffer.toString('base64')}`;
            }
            items.push(item);
        } catch (error) {
            items.push({
                ok: false, input: raw, name: path.basename(clean) || clean,
                reason: String(error && error.message || '读取失败').slice(0, 120)
            });
        }
    }
    return { ok: true, items };
}

module.exports = {
    MAX_ITEMS, MAX_FILE_BYTES, MAX_INLINE_IMAGE_BYTES, MAX_INLINE_PDF_BYTES, MAX_INLINE_TEXT_BYTES,
    mimeForName, safeBaseName, stageLocalPathAttachments
};
