// grep tool: read-only search inside the workspace.
const fsp = require('node:fs').promises;
const path = require('node:path');
const { resolveInside, revalidateInside, isRealPathInside } = require('../workspaces');
const { isSensitivePath, sensitiveFileError } = require('../sensitive');

const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', 'dist']);
const DEFAULT_MAX_RESULTS = 100;
const MAX_RESULTS_LIMIT = 500;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;
const MAX_LINE_PREVIEW = 500;

function abortError() {
    const error = new Error('已停止生成');
    error.name = 'AbortError';
    return error;
}

function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(glob, caseInsensitive) {
    const source = String(glob || '');
    let regex = '';
    for (let i = 0; i < source.length; i++) {
        const char = source[i];
        if (char === '*') {
            if (source[i + 1] === '*') {
                regex += '.*';
                i++;
                if (source[i + 1] === '/') i++;
            } else regex += '[^/]*';
        } else if (char === '?') regex += '[^/]';
        else regex += escapeRegExp(char);
    }
    try { return new RegExp('^' + regex + '$', caseInsensitive ? 'i' : ''); }
    catch (_) { return null; }
}

async function collectFiles(startAbsolute, startRelative, globRegex, signal) {
    const stat = await fsp.stat(startAbsolute);
    if (stat.isFile()) return [{ absolute: startAbsolute, relative: startRelative }];
    if (!stat.isDirectory()) return [];
    const files = [];
    const stack = [{ absolute: startAbsolute, relative: startRelative }];
    while (stack.length) {
        if (signal?.aborted) throw abortError();
        const current = stack.pop();
        let dirents;
        try { dirents = await fsp.readdir(current.absolute, { withFileTypes: true }); }
        catch (_) { continue; }
        dirents.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        for (const dirent of dirents) {
            if (signal?.aborted) throw abortError();
            const name = dirent.name;
            const absolute = path.join(current.absolute, name);
            const relative = current.relative && current.relative !== '.' ? current.relative + '/' + name : name;
            if (isSensitivePath(relative)) continue;
            let lst;
            try { lst = await fsp.lstat(absolute); } catch (_) { continue; }
            if (lst.isSymbolicLink()) continue; // never traverse through symlinks/junctions
            if (lst.isDirectory()) {
                if (SKIP_DIR_NAMES.has(name)) continue;
                stack.push({ absolute, relative });
            } else if (lst.isFile()) {
                if (lst.size > MAX_SEARCH_FILE_BYTES) continue;
                if (globRegex && !globRegex.test(relative) && !globRegex.test(name)) continue;
                files.push({ absolute, relative, size: lst.size });
            }
        }
        // Yield so cancellation/UI updates are not starved on large trees.
        if (files.length % 64 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return files;
}

async function executeGrep(args, ctx, prepared) {
    const signal = ctx.signal;
    const fresh = await revalidateInside(ctx.workspace.path, args.path);
    if (!fresh.ok) return fresh;
    if (isSensitivePath(fresh.relative)) return sensitiveFileError(fresh.relative);
    const target = fresh;
    let stat;
    try { stat = await fsp.stat(target.absolute); }
    catch (error) {
        if (error.code === 'ENOENT') return { ok: false, error: { code: 'not_found', message: '搜索路径不存在：' + target.relative } };
        return { ok: false, error: { code: 'path_unavailable', message: '无法访问搜索路径：' + (error.message || '') } };
    }
    const globRegex = args.glob ? globToRegExp(args.glob, !args.caseSensitive) : null;
    let files;
    try {
        files = stat.isFile()
            ? [{ absolute: target.absolute, relative: target.relative, size: stat.size }]
            : await collectFiles(target.absolute, target.relative, globRegex, signal);
    } catch (error) {
        if (error?.name === 'AbortError') throw error;
        return { ok: false, error: { code: 'path_unavailable', message: '无法遍历目录：' + (error?.message || String(error)) } };
    }
    const regex = new RegExp(args.regex ? args.pattern : escapeRegExp(args.pattern), args.caseSensitive ? '' : 'i');
    const matches = [];
    let truncated = false;
    let scanned = 0;
    outer: for (const file of files) {
        if (signal?.aborted) throw abortError();
        if (isSensitivePath(file.relative)) continue;
        if (stat.isFile() && file.size > MAX_SEARCH_FILE_BYTES) continue;
        if (!(await isRealPathInside(target.root, file.absolute))) continue;
        let buffer;
        try { buffer = await fsp.readFile(file.absolute); } catch (_) { continue; }
        if (buffer.subarray(0, 8192).includes(0)) continue; // binary
        const text = buffer.toString('utf8');
        if (!text) continue;
        const lines = text.split(/\r?\n/);
        for (let index = 0; index < lines.length; index++) {
            if (signal?.aborted) throw abortError();
            const line = lines[index];
            if (!regex.test(line)) continue;
            if (matches.length >= args.max_results) { truncated = true; break outer; }
            const preview = line.length > MAX_LINE_PREVIEW ? line.slice(0, MAX_LINE_PREVIEW) + '…' : line;
            matches.push({ path: file.relative, line: index + 1, text: preview });
        }
        scanned++;
        if (scanned % 16 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return {
        ok: true,
        pattern: args.pattern,
        path: target.relative,
        matches,
        matchCount: matches.length,
        truncated,
        limit: args.max_results,
        ...(truncated ? { hint: '结果超过 max_results 上限，已截断；请缩小路径 / 添加 glob 或提高 max_results（最多 500）。' } : {})
    };
}

function createGrepTool() {
    return {
        name: 'grep',
        title: '搜索',
        description: '在工作区文件中按行搜索文本（只读）。支持正则或普通文本、glob 文件过滤；跳过 .git、node_modules、dist、二进制文件和大于 1MB 的文件；默认最多返回 100 条（上限 500）。',
        parameters: {
            type: 'object',
            properties: {
                pattern: { type: 'string', description: '要搜索的文本或正则表达式' },
                regex: { type: 'boolean', description: '是否把 pattern 当作正则，默认 true；false 表示普通文本' },
                path: { type: 'string', description: '相对工作区的文件或目录路径，默认 "."' },
                glob: { type: 'string', description: '文件名/相对路径 glob 过滤，如 "*.js" 或 "src/**/*.ts"' },
                caseSensitive: { type: 'boolean', description: '是否区分大小写，默认 false' },
                max_results: { type: 'integer', description: '最大返回条数，默认 100，上限 500' }
            },
            required: ['pattern']
        },
        permission: 'auto', risk: 'read', mutating: false, source: 'builtin',
        async prepare(rawArgs, ctx) {
            if (!ctx?.workspace?.path) {
                return { ok: false, error: { code: 'workspace_required', message: '未选择工作区，文件工具不可用。请先在对话顶部选择工作区。' } };
            }
            const input = { ...rawArgs };
            if (typeof input.pattern !== 'string' || !input.pattern) return { ok: false, error: { code: 'invalid_arguments', message: '缺少必填参数 pattern' } };
            if (input.regex !== undefined && typeof input.regex !== 'boolean') return { ok: false, error: { code: 'invalid_arguments', message: 'regex 必须是布尔值' } };
            if (input.caseSensitive !== undefined && typeof input.caseSensitive !== 'boolean') return { ok: false, error: { code: 'invalid_arguments', message: 'caseSensitive 必须是布尔值' } };
            if (input.glob !== undefined && typeof input.glob !== 'string') return { ok: false, error: { code: 'invalid_arguments', message: 'glob 必须是字符串' } };
            let maxResults = input.max_results === undefined ? DEFAULT_MAX_RESULTS : input.max_results;
            if (!Number.isInteger(maxResults) || maxResults < 1) return { ok: false, error: { code: 'invalid_arguments', message: 'max_results 必须是正整数' } };
            maxResults = Math.min(MAX_RESULTS_LIMIT, maxResults);
            const regex = input.regex !== false;
            const caseSensitive = input.caseSensitive === true;
            try { new RegExp(regex ? input.pattern : escapeRegExp(input.pattern), caseSensitive ? '' : 'i'); }
            catch (error) { return { ok: false, error: { code: 'invalid_pattern', message: '正则表达式无效：' + (error.message || '') } }; }
            if (input.glob && !globToRegExp(input.glob, !caseSensitive)) return { ok: false, error: { code: 'invalid_arguments', message: 'glob 过滤表达式无效' } };
            if (input.path === undefined || input.path === '') input.path = '.';
            if (typeof input.path !== 'string') return { ok: false, error: { code: 'invalid_arguments', message: 'path 必须是字符串' } };
            const resolved = await resolveInside(ctx.workspace.path, input.path);
            if (!resolved.ok) return resolved;
            if (isSensitivePath(resolved.relative)) return sensitiveFileError(resolved.relative);
            return {
                ok: true,
                args: {
                    pattern: input.pattern, regex, path: resolved.relative,
                    glob: input.glob || undefined, caseSensitive, max_results: maxResults
                },
                target: { relative: resolved.relative, path: resolved.relative, pattern: input.pattern },
                root: resolved.root,
                absolute: resolved.absolute,
                relative: resolved.relative
            };
        },
        execute: executeGrep
    };
}

module.exports = {
    DEFAULT_MAX_RESULTS,
    MAX_RESULTS_LIMIT,
    MAX_SEARCH_FILE_BYTES,
    SKIP_DIR_NAMES,
    escapeRegExp,
    globToRegExp,
    collectFiles,
    executeGrep,
    createGrepTool
};
