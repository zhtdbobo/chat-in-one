// Read-only filesystem tools for the Agent loop (list_dir, read_file).
// Write/edit tools belong to M2. Every path is resolved through
// workspaces.resolveInside so symlinks/junctions cannot escape the workspace.
const fsp = require('node:fs').promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveInside, revalidateInside, isProtectedPath } = require('../workspaces');
const { isSensitivePath, sensitiveFileError } = require('../sensitive');
const { createDiffPreview } = require('../diff');

const MAX_LIST_ENTRIES = 500;
const MAX_LIST_DEPTH = 3;
const READ_MAX_LINES = 2000;
const READ_MAX_BYTES = 200 * 1024;
const READ_MAX_FILE_BYTES = 20 * 1024 * 1024;
const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', 'dist']);
const WRITE_MAX_BYTES = 1024 * 1024;
const EDIT_MAX_STRING_BYTES = 1024 * 1024;
const EDITABLE_FILE_MAX_BYTES = 10 * 1024 * 1024;
const DIFF_PREVIEW_LINES = 200;
const DIFF_PREVIEW_BYTES = 16384;
const ARGS_PREVIEW_CHARS = 4000;

function abortError() {
    const error = new Error('已停止生成');
    error.name = 'AbortError';
    return error;
}

function throwIfAborted(signal) {
    if (signal?.aborted) throw abortError();
}

function noWorkspaceError() {
    return { ok: false, error: { code: 'workspace_required', message: '未选择工作区，文件工具不可用。请先在对话顶部选择工作区。' } };
}

async function prepareInside(args, ctx) {
    if (!ctx?.workspace?.path) return noWorkspaceError();
    return resolveInside(ctx.workspace.path, args.path);
}

function truncateToBytes(text, maxBytes) {
    const value = String(text);
    if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value;
    let low = 0, high = value.length;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (Buffer.byteLength(value.slice(0, mid), 'utf8') <= maxBytes) low = mid;
        else high = mid - 1;
    }
    return value.slice(0, low);
}

// --- list_dir ----------------------------------------------------------------
async function executeListDir(args, ctx, prepared) {
    const signal = ctx.signal;
    // Re-validate immediately before touching the filesystem, independent of
    // the earlier permission-stage resolution.
    const fresh = await revalidateInside(ctx.workspace.path, args.path);
    if (!fresh.ok) return fresh;
    if (isSensitivePath(fresh.relative)) return sensitiveFileError(fresh.relative);
    const target = fresh;
    let stat;
    try { stat = await fsp.stat(target.absolute); }
    catch (error) {
        if (error.code === 'ENOENT') return { ok: false, error: { code: 'not_found', message: '目录不存在：' + target.relative } };
        return { ok: false, error: { code: 'path_unavailable', message: '无法访问目录：' + (error.message || '') } };
    }
    if (!stat.isDirectory()) {
        return { ok: false, error: { code: 'not_a_directory', message: '目标不是目录：' + target.relative } };
    }
    const entries = [];
    let truncated = false;
    let enumError = null;
    async function walk(dirAbsolute, dirRelative, remainingDepth) {
        if (entries.length >= MAX_LIST_ENTRIES) { truncated = true; return; }
        throwIfAborted(signal);
        let dirents;
        try { dirents = await fsp.readdir(dirAbsolute, { withFileTypes: true }); }
        catch (error) { enumError = error; return; }
        dirents.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        for (const dirent of dirents) {
            if (entries.length >= MAX_LIST_ENTRIES) { truncated = true; return; }
            const name = dirent.name;
            if (!args.includeHidden && name.startsWith('.')) continue;
            const childAbsolute = path.join(dirAbsolute, name);
            const childRelative = dirRelative && dirRelative !== '.' ? dirRelative + '/' + name : name;
            if (isSensitivePath(childRelative)) continue;
            let lst;
            try { lst = await fsp.lstat(childAbsolute); } catch (_) { continue; }
            const isSymlink = lst.isSymbolicLink();
            const isDirectory = !isSymlink && lst.isDirectory();
            if (isDirectory && SKIP_DIR_NAMES.has(name)) continue;
            const type = isSymlink ? 'symlink' : isDirectory ? 'dir' : lst.isFile() ? 'file' : 'other';
            entries.push({
                path: childRelative,
                name,
                type,
                size: type === 'file' ? lst.size : 0,
                modified: new Date(lst.mtimeMs).toISOString()
            });
            if (isDirectory && remainingDepth > 0) {
                await walk(childAbsolute, childRelative, remainingDepth - 1);
                if (enumError) return;
            }
        }
    }
    await walk(target.absolute, target.relative, args.depth - 1);
    if (enumError && !entries.length) {
        return { ok: false, error: { code: 'path_unavailable', message: '无法读取目录：' + (enumError.message || '') } };
    }
    return {
        ok: true,
        path: target.relative,
        depth: args.depth,
        entries,
        count: entries.length,
        truncated
    };
}

function createListDirTool() {
    return {
        name: 'list_dir',
        title: '列出目录',
        description: '列出工作区内某个目录的内容（只读）。默认跳过 .git、node_modules、dist 与隐藏文件；depth 为 1–3，默认 1；最多返回 500 条。',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: '相对工作区的目录路径，默认 "."' },
                depth: { type: 'integer', description: '递归深度 1–3，默认 1' },
                includeHidden: { type: 'boolean', description: '是否包含以 . 开头的隐藏文件，默认 false' }
            }
        },
        permission: 'auto', risk: 'read', mutating: false, source: 'builtin',
        async prepare(rawArgs, ctx) {
            const input = { ...rawArgs };
            if (input.path === undefined || input.path === '') input.path = '.';
            if (typeof input.path !== 'string') return { ok: false, error: { code: 'invalid_arguments', message: 'path 必须是字符串' } };
            if (input.depth === undefined) input.depth = 1;
            if (!Number.isInteger(input.depth)) return { ok: false, error: { code: 'invalid_arguments', message: 'depth 必须是整数（1–3）' } };
            if (input.depth < 1 || input.depth > MAX_LIST_DEPTH) return { ok: false, error: { code: 'invalid_arguments', message: 'depth 必须在 1 到 3 之间' } };
            if (input.includeHidden !== undefined && typeof input.includeHidden !== 'boolean') return { ok: false, error: { code: 'invalid_arguments', message: 'includeHidden 必须是布尔值' } };
            const resolved = await prepareInside(input, ctx);
            if (!resolved.ok) return resolved;
            if (isSensitivePath(resolved.relative)) return sensitiveFileError(resolved.relative);
            return {
                ok: true,
                args: { path: resolved.relative, depth: input.depth, includeHidden: input.includeHidden === true },
                target: { relative: resolved.relative, path: resolved.relative },
                root: resolved.root,
                absolute: resolved.absolute,
                relative: resolved.relative
            };
        },
        execute: executeListDir
    };
}

// --- read_file ---------------------------------------------------------------
async function executeReadFile(args, ctx, prepared) {
    const signal = ctx.signal;
    const fresh = await revalidateInside(ctx.workspace.path, args.path);
    if (!fresh.ok) return fresh;
    if (isSensitivePath(fresh.relative)) return sensitiveFileError(fresh.relative);
    const target = fresh;
    let stat;
    try { stat = await fsp.stat(target.absolute); }
    catch (error) {
        if (error.code === 'ENOENT') return { ok: false, error: { code: 'not_found', message: '文件不存在：' + target.relative } };
        return { ok: false, error: { code: 'path_unavailable', message: '无法访问文件：' + (error.message || '') } };
    }
    if (!stat.isFile()) return { ok: false, error: { code: 'not_a_file', message: '目标不是文件：' + target.relative } };
    if (stat.size > READ_MAX_FILE_BYTES) {
        return { ok: false, error: { code: 'file_too_large', message: '文件过大（' + stat.size + ' 字节），超过单次读取限制（' + READ_MAX_FILE_BYTES + ' 字节）。' } };
    }
    let handle;
    try {
        handle = await fsp.open(target.absolute, 'r');
        const probe = Buffer.alloc(Math.min(8192, stat.size));
        if (probe.length) await handle.read(probe, 0, probe.length, 0);
        if (probe.includes(0)) {
            return { ok: false, error: { code: 'binary_file', message: '该文件包含 NUL 字节，疑似二进制文件，已拒绝按文本读取：' + target.relative } };
        }
        const startLine = args.start_line;
        const cappedEnd = args.end_line;
        const explicitEnd = prepared.requestedEnd == null ? null : prepared.requestedEnd;
        const rangeBeyondCap = explicitEnd != null && explicitEnd > startLine + READ_MAX_LINES - 1;
        const lines = [];
        let lineNo = 0, bytes = 0, hasMore = false, bytesTruncated = false, stop = false, eof = false;
        const decoder = new TextDecoder('utf-8');
        let position = 0, partial = '';
        const consumeLine = line => {
            lineNo++;
            if (lineNo < startLine) return;
            if (lineNo > cappedEnd) { hasMore = true; stop = true; return; }
            const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
            if (bytes + lineBytes > READ_MAX_BYTES) {
                bytesTruncated = true;
                if (!lines.length) lines.push(truncateToBytes(line, READ_MAX_BYTES));
                stop = true;
                return;
            }
            lines.push(line);
            bytes += lineBytes;
        };
        const CHUNK = 64 * 1024;
        while (position < stat.size && !stop) {
            throwIfAborted(signal);
            const length = Math.min(CHUNK, stat.size - position);
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, position);
            if (!bytesRead) break;
            position += bytesRead;
            const text = decoder.decode(buffer.subarray(0, bytesRead), { stream: position < stat.size });
            const parts = (partial + text).split(/\r?\n/);
            partial = parts.pop() ?? '';
            for (const line of parts) {
                consumeLine(line);
                if (stop) break;
            }
        }
        if (!stop && partial !== '') consumeLine(partial);
        if (stop && partial === '' && position >= stat.size && !hasMore && !bytesTruncated) eof = true;
        if (!stop) eof = true;
        const endLine = lines.length ? startLine + lines.length - 1 : startLine - 1;
        const truncated = bytesTruncated || rangeBeyondCap || (hasMore && explicitEnd == null);
        const content = lines.map((line, index) => (startLine + index) + '\t' + line).join('\n');
        return {
            ok: true,
            path: target.relative,
            startLine,
            endLine: Math.max(endLine, 0),
            lineCount: lines.length,
            content,
            truncated,
            ...(truncated ? {
                hint: '内容超出单次读取上限（' + READ_MAX_LINES + ' 行 / ' + Math.round(READ_MAX_BYTES / 1024) + 'KB），请使用 start_line/end_line 分段读取。',
                nextStartLine: lines.length ? endLine + 1 : startLine
            } : {}),
            ...(eof ? { totalLines: lineNo } : {})
        };
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        if (signal?.aborted) throw abortError();
        return { ok: false, error: { code: 'read_failed', message: '读取文件失败：' + (error?.message || String(error)) } };
    } finally {
        try { await handle?.close(); } catch (_) {}
    }
}

function createReadFileTool() {
    return {
        name: 'read_file',
        title: '读取文件',
        description: '读取工作区内的 UTF-8 文本文件并返回带行号的内容（只读）。单次最多 2000 行 / 200KB；文件较大时请用 start_line/end_line 分段。',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: '相对工作区的文件路径' },
                start_line: { type: 'integer', description: '起始行号（1-based），默认 1' },
                end_line: { type: 'integer', description: '结束行号（含），默认 start_line + 1999' }
            },
            required: ['path']
        },
        permission: 'auto', risk: 'read', mutating: false, source: 'builtin',
        async prepare(rawArgs, ctx) {
            const input = { ...rawArgs };
            if (typeof input.path !== 'string' || !input.path.trim()) return { ok: false, error: { code: 'invalid_arguments', message: '缺少必填参数 path' } };
            const startLine = input.start_line === undefined ? 1 : input.start_line;
            if (!Number.isInteger(startLine) || startLine < 1) return { ok: false, error: { code: 'invalid_arguments', message: 'start_line 必须是大于等于 1 的整数' } };
            let requestedEnd = null;
            if (input.end_line !== undefined) {
                if (!Number.isInteger(input.end_line) || input.end_line < 1) return { ok: false, error: { code: 'invalid_arguments', message: 'end_line 必须是大于等于 1 的整数' } };
                if (input.end_line < startLine) return { ok: false, error: { code: 'invalid_arguments', message: 'end_line 不能小于 start_line' } };
                requestedEnd = input.end_line;
            }
            const resolved = await prepareInside(input, ctx);
            if (!resolved.ok) return resolved;
            if (isSensitivePath(resolved.relative)) return sensitiveFileError(resolved.relative);
            const cappedEnd = requestedEnd == null ? startLine + READ_MAX_LINES - 1 : Math.min(requestedEnd, startLine + READ_MAX_LINES - 1);
            return {
                ok: true,
                args: { path: resolved.relative, start_line: startLine, end_line: cappedEnd },
                target: { relative: resolved.relative, path: resolved.relative },
                root: resolved.root,
                absolute: resolved.absolute,
                relative: resolved.relative,
                requestedEnd
            };
        },
        execute: executeReadFile
    };
}

// --- write_file / edit_file ---------------------------------------------------
function previewText(text, limit) {
    const value = String(text ?? '');
    return value.length > limit ? value.slice(0, limit) + '…（已截断，共 ' + value.length + ' 字符）' : value;
}

function countLines(text) {
    const value = String(text ?? '');
    if (!value) return 0;
    const lines = value.split(/\r?\n/);
    return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

function sha256Hex(value) {
    return crypto.createHash('sha256').update(value).digest('hex');
}

function decodeUtf8Strict(buffer) {
    try { return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) }; }
    catch (_) { return { ok: false }; }
}

async function readExistingText(absolutePath, relativePath) {
    let stat;
    try { stat = await fsp.stat(absolutePath); }
    catch (error) {
        if (error.code === 'ENOENT') return { ok: true, exists: false };
        return { ok: false, error: { code: 'path_unavailable', message: '无法访问文件：' + relativePath + '（' + (error.message || '') + '）' } };
    }
    if (!stat.isFile()) return { ok: false, error: { code: 'not_a_file', message: '目标不是文件：' + relativePath } };
    if (stat.size > EDITABLE_FILE_MAX_BYTES) {
        return { ok: false, error: { code: 'file_too_large', message: '文件过大（' + stat.size + ' 字节），超过可修改上限（' + EDITABLE_FILE_MAX_BYTES + ' 字节）：' + relativePath } };
    }
    let buffer;
    try { buffer = await fsp.readFile(absolutePath); }
    catch (error) { return { ok: false, error: { code: 'path_unavailable', message: '读取文件失败：' + (error.message || '') } }; }
    if (buffer.subarray(0, 8192).includes(0)) {
        return { ok: false, error: { code: 'binary_file', message: '该文件包含 NUL 字节，疑似二进制文件，已拒绝修改：' + relativePath } };
    }
    const decoded = decodeUtf8Strict(buffer);
    if (!decoded.ok) {
        return { ok: false, error: { code: 'not_utf8', message: '文件不是有效的 UTF-8 文本，已拒绝修改：' + relativePath } };
    }
    return { ok: true, exists: true, text: decoded.text, hash: sha256Hex(buffer), size: buffer.length };
}

async function atomicWriteFile(absolutePath, content, options = {}) {
    const directory = path.dirname(absolutePath);
    if (options.createDirs !== false) await fsp.mkdir(directory, { recursive: true });
    const tempPath = path.join(directory, '.chat-in-one-' + crypto.randomUUID() + '.tmp');
    let handle = null;
    try {
        // wx = O_CREAT|O_EXCL: never follows/reuses a pre-existing name or symlink.
        handle = await fsp.open(tempPath, 'wx', 0o600);
        await handle.writeFile(content, 'utf8');
        await handle.sync();
        await handle.close();
        handle = null;
        await fsp.rename(tempPath, absolutePath);
    } catch (error) {
        if (handle) { try { await handle.close(); } catch (_) {} }
        try { await fsp.unlink(tempPath); } catch (_) {}
        throw error;
    }
}

function protectedWriteError(relativePath) {
    return { ok: false, error: { code: 'protected_path', message: '该路径属于受保护的 Git 元数据路径，不允许写入：' + relativePath } };
}

function sameAbsolutePath(left, right) {
    const a = path.resolve(left);
    const b = path.resolve(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function publicWriteTarget(resolved, workspace, operation) {
    return {
        path: resolved.absolute,
        relativePath: resolved.relative,
        operation,
        ...(workspace?.name ? { workspaceName: workspace.name } : {})
    };
}

function countOccurrences(haystack, needle) {
    if (!needle) return 0;
    let count = 0, index = 0;
    while (true) {
        const found = haystack.indexOf(needle, index);
        if (found === -1) break;
        count++;
        index = found + needle.length;
    }
    return count;
}

// Applies a literal replacement while preserving the file's dominant line ending.
function buildEditedText(rawText, oldString, newString, replaceAll) {
    const hasCRLF = rawText.includes('\r\n');
    const fileLF = rawText.replace(/\r\n/g, '\n');
    const oldLF = oldString.replace(/\r\n/g, '\n');
    const newLF = newString.replace(/\r\n/g, '\n');
    const matches = countOccurrences(fileLF, oldLF);
    let replacement;
    if (replaceAll) replacement = fileLF.split(oldLF).join(newLF);
    else {
        const index = fileLF.indexOf(oldLF);
        replacement = index < 0 ? fileLF : fileLF.slice(0, index) + newLF + fileLF.slice(index + oldLF.length);
    }
    return { canonicalText: hasCRLF ? replacement.replace(/\n/g, '\r\n') : replacement, matches, hasCRLF };
}

function createDiffOptions() {
    return { maxLines: DIFF_PREVIEW_LINES, maxBytes: DIFF_PREVIEW_BYTES };
}

async function prepareWriteFile(rawArgs, ctx) {
    if (!ctx?.workspace?.path) return noWorkspaceError();
    const input = { ...rawArgs };
    if (typeof input.path !== 'string' || !input.path.trim()) return { ok: false, error: { code: 'invalid_arguments', message: '缺少必填参数 path' } };
    if (typeof input.content !== 'string') return { ok: false, error: { code: 'invalid_arguments', message: '缺少必填参数 content（字符串）' } };
    if (input.overwrite !== undefined && typeof input.overwrite !== 'boolean') return { ok: false, error: { code: 'invalid_arguments', message: 'overwrite 必须是布尔值' } };
    if (input.create_dirs !== undefined && typeof input.create_dirs !== 'boolean') return { ok: false, error: { code: 'invalid_arguments', message: 'create_dirs 必须是布尔值' } };
    const contentBytes = Buffer.byteLength(input.content, 'utf8');
    if (contentBytes > WRITE_MAX_BYTES) return { ok: false, error: { code: 'invalid_arguments', message: '文件内容超过 1MB 上限（' + contentBytes + ' 字节）' } };
    const overwrite = input.overwrite === true;
    const createDirs = input.create_dirs !== false;
    const resolved = await resolveInside(ctx.workspace.path, input.path);
    if (!resolved.ok) return resolved;
    if (isProtectedPath(resolved.root, resolved.absolute)) return protectedWriteError(resolved.relative);
    if (isSensitivePath(resolved.relative)) return sensitiveFileError(resolved.relative);
    let operation = 'create';
    let oldText = '';
    let snapshotHash = null;
    let expectedExists = false;
    if (resolved.exists) {
        const existing = await readExistingText(resolved.absolute, resolved.relative);
        if (!existing.ok) return existing;
        if (existing.exists) {
            if (!overwrite) {
                return { ok: false, error: { code: 'file_exists', message: '文件已存在：' + resolved.relative + '。如需覆盖请设置 overwrite=true。' } };
            }
            operation = 'overwrite';
            oldText = existing.text;
            snapshotHash = existing.hash;
            expectedExists = true;
        }
    }
    if (!expectedExists && !createDirs) {
        const parent = path.dirname(resolved.absolute);
        try {
            const parentStat = await fsp.stat(parent);
            if (!parentStat.isDirectory()) return { ok: false, error: { code: 'parent_not_found', message: '父目录不存在，且 create_dirs=false：' + resolved.relative } };
        } catch (error) {
            if (error.code === 'ENOENT') return { ok: false, error: { code: 'parent_not_found', message: '父目录不存在，且 create_dirs=false：' + resolved.relative } };
            return { ok: false, error: { code: 'path_unavailable', message: '无法访问父目录：' + (error.message || '') } };
        }
    }
    const diff = createDiffPreview(oldText, input.content, createDiffOptions());
    const lines = countLines(input.content);
    const impact = operation === 'create'
        ? '将在工作区内新建文件「' + resolved.relative + '」（' + contentBytes + ' 字节，' + lines + ' 行），不会修改其他文件。'
        : '将覆盖文件「' + resolved.relative + '」的现有内容（新增 ' + diff.additions + ' 行，删除 ' + diff.deletions + ' 行）。此操作无法自动撤销。';
    const contentHash = sha256Hex(Buffer.from(input.content, 'utf8'));
    const displayArgs = {
        path: resolved.relative,
        overwrite,
        create_dirs: createDirs,
        contentPreview: previewText(input.content, ARGS_PREVIEW_CHARS),
        contentChars: input.content.length,
        contentBytes,
        contentHash
    };
    return {
        ok: true,
        args: { path: resolved.relative, content: input.content, overwrite, create_dirs: createDirs },
        displayArgs,
        target: publicWriteTarget(resolved, ctx.workspace, operation),
        operation,
        impact,
        diff,
        root: resolved.root,
        absolute: resolved.absolute,
        relative: resolved.relative,
        snapshotHash,
        expectedExists,
        bytes: contentBytes,
        lines
    };
}

async function executeWriteFile(args, ctx, prepared) {
    if (!ctx?.workspace?.path) return noWorkspaceError();
    if (ctx.signal?.aborted) throw abortError();
    const fresh = await resolveInside(ctx.workspace.path, args.path);
    if (!fresh.ok) return fresh;
    if (isProtectedPath(fresh.root, fresh.absolute)) return protectedWriteError(fresh.relative);
    if (isSensitivePath(fresh.relative)) return sensitiveFileError(fresh.relative);
    if (!sameAbsolutePath(fresh.absolute, prepared.absolute)) {
        return { ok: false, error: { code: 'stale_approval', message: '目标路径在确认后发生变化，未执行写入，请重新发起操作' } };
    }
    const existing = await readExistingText(fresh.absolute, fresh.relative);
    if (!existing.ok) return existing;
    if (prepared.operation === 'create') {
        if (existing.exists) return { ok: false, error: { code: 'stale_approval', message: '目标文件在确认后已被创建，未执行写入，请重新发起操作' } };
    } else {
        if (!existing.exists) return { ok: false, error: { code: 'stale_approval', message: '目标文件在确认后已被删除，未执行写入，请重新发起操作' } };
        if (existing.hash !== prepared.snapshotHash) {
            return { ok: false, error: { code: 'stale_approval', message: '文件内容在确认后发生变化，未执行写入，请重新发起操作' } };
        }
    }
    if (ctx.signal?.aborted) throw abortError();
    try {
        await atomicWriteFile(fresh.absolute, args.content, { createDirs: args.create_dirs !== false });
    } catch (error) {
        return { ok: false, error: { code: 'write_failed', message: '写入文件失败：' + (error?.message || '') } };
    }
    const oldText = prepared.operation === 'create' ? '' : existing.text;
    const diff = createDiffPreview(oldText, args.content, createDiffOptions());
    return {
        ok: true,
        path: fresh.relative,
        operation: prepared.operation,
        bytes: Buffer.byteLength(args.content, 'utf8'),
        lines: countLines(args.content),
        additions: diff.additions,
        deletions: diff.deletions,
        diff,
        truncated: diff.truncated
    };
}

async function prepareEditFile(rawArgs, ctx) {
    if (!ctx?.workspace?.path) return noWorkspaceError();
    const input = { ...rawArgs };
    if (typeof input.path !== 'string' || !input.path.trim()) return { ok: false, error: { code: 'invalid_arguments', message: '缺少必填参数 path' } };
    if (typeof input.old_string !== 'string' || !input.old_string) return { ok: false, error: { code: 'invalid_arguments', message: 'old_string 必须是非空字符串' } };
    if (typeof input.new_string !== 'string') return { ok: false, error: { code: 'invalid_arguments', message: 'new_string 必须是字符串' } };
    if (input.replace_all !== undefined && typeof input.replace_all !== 'boolean') return { ok: false, error: { code: 'invalid_arguments', message: 'replace_all 必须是布尔值' } };
    if (Buffer.byteLength(input.old_string, 'utf8') > EDIT_MAX_STRING_BYTES) return { ok: false, error: { code: 'invalid_arguments', message: 'old_string 超过 1MB 上限' } };
    if (Buffer.byteLength(input.new_string, 'utf8') > EDIT_MAX_STRING_BYTES) return { ok: false, error: { code: 'invalid_arguments', message: 'new_string 超过 1MB 上限' } };
    const replaceAll = input.replace_all === true;
    const resolved = await resolveInside(ctx.workspace.path, input.path);
    if (!resolved.ok) return resolved;
    if (isProtectedPath(resolved.root, resolved.absolute)) return protectedWriteError(resolved.relative);
    if (isSensitivePath(resolved.relative)) return sensitiveFileError(resolved.relative);
    if (!resolved.exists) return { ok: false, error: { code: 'not_found', message: '文件不存在：' + resolved.relative } };
    const existing = await readExistingText(resolved.absolute, resolved.relative);
    if (!existing.ok) return existing;
    if (!existing.exists) return { ok: false, error: { code: 'not_found', message: '文件不存在：' + resolved.relative } };
    const edited = buildEditedText(existing.text, input.old_string, input.new_string, replaceAll);
    if (edited.matches === 0) return { ok: false, error: { code: 'edit_conflict', message: '未找到要替换的文本（old_string），文件未修改' } };
    if (!replaceAll && edited.matches > 1) {
        return { ok: false, error: { code: 'edit_conflict', message: '找到 ' + edited.matches + ' 处匹配，请提供更唯一的 old_string，或设置 replace_all=true' } };
    }
    const diff = createDiffPreview(existing.text, edited.canonicalText, createDiffOptions());
    const impact = replaceAll
        ? '将替换文件「' + resolved.relative + '」中所有匹配的文本（新增 ' + diff.additions + ' 行，删除 ' + diff.deletions + ' 行），其余内容保持不变。'
        : '将修改文件「' + resolved.relative + '」中的指定内容（新增 ' + diff.additions + ' 行，删除 ' + diff.deletions + ' 行），其余内容保持不变。';
    const displayArgs = {
        path: resolved.relative,
        old_string: previewText(input.old_string, ARGS_PREVIEW_CHARS),
        new_string: previewText(input.new_string, ARGS_PREVIEW_CHARS),
        old_string_chars: input.old_string.length,
        new_string_chars: input.new_string.length,
        replace_all: replaceAll
    };
    return {
        ok: true,
        args: { path: resolved.relative, old_string: input.old_string, new_string: input.new_string, replace_all: replaceAll },
        displayArgs,
        target: publicWriteTarget(resolved, ctx.workspace, 'edit'),
        operation: 'edit',
        impact,
        diff,
        root: resolved.root,
        absolute: resolved.absolute,
        relative: resolved.relative,
        snapshotHash: existing.hash,
        matches: edited.matches,
        bytes: Buffer.byteLength(edited.canonicalText, 'utf8')
    };
}

async function executeEditFile(args, ctx, prepared) {
    if (!ctx?.workspace?.path) return noWorkspaceError();
    if (ctx.signal?.aborted) throw abortError();
    const fresh = await resolveInside(ctx.workspace.path, args.path);
    if (!fresh.ok) return fresh;
    if (isProtectedPath(fresh.root, fresh.absolute)) return protectedWriteError(fresh.relative);
    if (isSensitivePath(fresh.relative)) return sensitiveFileError(fresh.relative);
    if (!sameAbsolutePath(fresh.absolute, prepared.absolute)) {
        return { ok: false, error: { code: 'stale_approval', message: '目标路径在确认后发生变化，未执行修改，请重新发起操作' } };
    }
    const existing = await readExistingText(fresh.absolute, fresh.relative);
    if (!existing.ok) return existing;
    if (!existing.exists) return { ok: false, error: { code: 'stale_approval', message: '目标文件在确认后已被删除，未执行修改，请重新发起操作' } };
    if (existing.hash !== prepared.snapshotHash) {
        return { ok: false, error: { code: 'stale_approval', message: '文件内容在确认后发生变化，未执行修改，请重新发起操作' } };
    }
    const edited = buildEditedText(existing.text, args.old_string, args.new_string, args.replace_all === true);
    if (edited.matches === 0) return { ok: false, error: { code: 'edit_conflict', message: '未找到要替换的文本（old_string），文件未修改' } };
    if (args.replace_all !== true && edited.matches > 1) {
        return { ok: false, error: { code: 'edit_conflict', message: '找到 ' + edited.matches + ' 处匹配，请提供更唯一的 old_string，或设置 replace_all=true' } };
    }
    if (ctx.signal?.aborted) throw abortError();
    try {
        await atomicWriteFile(fresh.absolute, edited.canonicalText, { createDirs: false });
    } catch (error) {
        return { ok: false, error: { code: 'write_failed', message: '写入文件失败：' + (error?.message || '') } };
    }
    const diff = createDiffPreview(existing.text, edited.canonicalText, createDiffOptions());
    return {
        ok: true,
        path: fresh.relative,
        operation: 'edit',
        replaced: edited.matches,
        bytes: Buffer.byteLength(edited.canonicalText, 'utf8'),
        lines: countLines(edited.canonicalText),
        additions: diff.additions,
        deletions: diff.deletions,
        diff,
        truncated: diff.truncated
    };
}

function createWriteFileTool() {
    return {
        name: 'write_file',
        title: '写入文件',
        description: '在工作区内新建或覆盖文本文件（写入前必须获得用户审批）。overwrite 默认 false：默认只新建文件，覆盖已有文件需显式 overwrite=true；content 最大 1MB；写入采用同目录临时文件 + 原子 rename。',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: '相对工作区的文件路径' },
                content: { type: 'string', description: '完整文件内容（UTF-8，最大 1MB）' },
                overwrite: { type: 'boolean', description: '是否允许覆盖已存在文件，默认 false' },
                create_dirs: { type: 'boolean', description: '父目录不存在时是否创建，默认 true' }
            },
            required: ['path', 'content']
        },
        permission: 'ask', risk: 'write', mutating: true, source: 'builtin',
        prepare: prepareWriteFile,
        execute: executeWriteFile
    };
}

function createEditFileTool() {
    return {
        name: 'edit_file',
        title: '编辑文件',
        description: '在工作区内的文本文件中做精确字符串替换（修改前必须获得用户审批）。old_string 必须在文件中唯一匹配（除非 replace_all=true）；保留原换行风格；使用原子写入。',
        parameters: {
            type: 'object',
            properties: {
                path: { type: 'string', description: '相对工作区的文件路径' },
                old_string: { type: 'string', description: '要被替换的原始文本（非空，必须精确匹配）' },
                new_string: { type: 'string', description: '替换后的文本' },
                replace_all: { type: 'boolean', description: '是否替换所有匹配项，默认 false' }
            },
            required: ['path', 'old_string', 'new_string']
        },
        permission: 'ask', risk: 'write', mutating: true, source: 'builtin',
        prepare: prepareEditFile,
        execute: executeEditFile
    };
}

module.exports = {
    MAX_LIST_ENTRIES,
    MAX_LIST_DEPTH,
    READ_MAX_LINES,
    READ_MAX_BYTES,
    READ_MAX_FILE_BYTES,
    SKIP_DIR_NAMES,
    WRITE_MAX_BYTES,
    EDIT_MAX_STRING_BYTES,
    createListDirTool,
    createReadFileTool,
    createWriteFileTool,
    createEditFileTool,
    executeListDir,
    executeReadFile,
    executeWriteFile,
    executeEditFile,
    prepareWriteFile,
    prepareEditFile,
    atomicWriteFile,
    truncateToBytes
};
