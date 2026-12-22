// v2.5 B: tool output management — spill files for oversized tool results.
//
// Spill files live at <runsDir>/spill/<runId>/sp-N.txt (N from 1). They are
// only readable through read_spill and only within the current run's own
// spill directory. Nothing here reads workspace files or executes anything.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SPILL_ID_PATTERN = /^sp-[1-9][0-9]{0,5}$/;
const SPILL_DIR_NAME = 'spill';
const SPILL_FILE_MAX_BYTES = 2 * 1024 * 1024;
const SPILL_PREVIEW_HEAD_CHARS = 4000;
const SPILL_PREVIEW_TAIL_CHARS = 1000;
const READ_SPILL_DEFAULT_LIMIT = 4000;
const READ_SPILL_MAX_LIMIT = 8000;
const SPILL_FILE_TRUNCATED_MARKER = '\n…[spill 文件已截断：超过 2MB 上限]…';

function getRunsDir(runsDir) {
    if (typeof runsDir === 'string' && runsDir) return runsDir;
    try { return require('./session').resolveRunsDir(); } catch (_) { return ''; }
}

function isInsideDir(rootDir, targetPath) {
    const root = path.resolve(rootDir);
    const target = path.resolve(targetPath);
    const rel = path.relative(root, target);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function spillRootDir(runsDir) {
    return path.join(getRunsDir(runsDir), SPILL_DIR_NAME);
}

function spillDirFor(runId, runsDir) {
    if (typeof runId !== 'string' || !require('./session').isValidRunId(runId)) return null;
    const root = spillRootDir(runsDir);
    const dir = path.resolve(root, runId);
    if (!isInsideDir(root, dir)) return null;
    return dir;
}

function isValidSpillId(id) {
    return typeof id === 'string' && SPILL_ID_PATTERN.test(id);
}

// Slices a string by Unicode code points without allocating an array of the
// whole file. `offset`/`limit` count code points; surrogate pairs are never
// split. Returns { content, totalChars, consumed }.
function sliceCodePoints(text, offset, limit) {
    const value = typeof text === 'string' ? text : String(text == null ? '' : text);
    const startOffset = Number.isInteger(offset) && offset > 0 ? offset : 0;
    const maxChars = Number.isInteger(limit) && limit > 0 ? limit : 0;
    const endOffset = startOffset + maxChars;
    const length = value.length;
    let totalChars = 0;
    let startIndex = -1;
    let endIndex = length;
    for (let i = 0; i < length;) {
        const code = value.charCodeAt(i);
        const pair = code >= 0xD800 && code <= 0xDBFF && i + 1 < length
            && value.charCodeAt(i + 1) >= 0xDC00 && value.charCodeAt(i + 1) <= 0xDFFF;
        if (totalChars === startOffset) startIndex = i;
        if (maxChars > 0 && totalChars === endOffset) endIndex = i;
        totalChars += 1;
        i += pair ? 2 : 1;
    }
    if (startIndex < 0) startIndex = length;
    if (maxChars <= 0) endIndex = startIndex;
    if (endIndex < startIndex) endIndex = startIndex;
    const content = value.slice(startIndex, endIndex);
    const consumed = Math.max(0, Math.min(maxChars, totalChars - startOffset));
    return { content, totalChars, consumed };
}

// Allocates the next sequential id for this run by scanning existing files.
function allocateSpillId(runId, runsDir) {
    const dir = spillDirFor(runId, runsDir);
    if (!dir) return null;
    let max = 0;
    try {
        for (const name of fs.readdirSync(dir)) {
            const match = /^sp-([0-9]{1,6})\.txt$/.exec(name);
            if (match) max = Math.max(max, Number(match[1]));
        }
    } catch (_) { /* directory does not exist yet */ }
    if (max >= 999999) return null;
    return 'sp-' + (max + 1);
}

// UTF-8 byte-safe slice: iterates code points so no surrogate pair is split.
function sliceUtf8Bytes(text, maxBytes) {
    let out = '';
    let used = 0;
    for (const ch of String(text == null ? '' : text)) {
        const bytes = Buffer.byteLength(ch, 'utf8');
        if (used + bytes > maxBytes) break;
        out += ch;
        used += bytes;
    }
    return out;
}

function writeSpill(runId, text, options = {}) {
    const runsDir = options.runsDir;
    const dir = spillDirFor(runId, runsDir);
    if (!dir) return { ok: false, error: { code: 'invalid_run_id', message: '无效的 runId' } };
    try { fs.mkdirSync(dir, { recursive: true }); } catch (error) {
        return { ok: false, error: { code: 'spill_write_failed', message: error.message || String(error) } };
    }
    const id = allocateSpillId(runId, runsDir);
    if (!id) return { ok: false, error: { code: 'spill_write_failed', message: 'spill 序号已用尽' } };
    const filePath = path.join(dir, id + '.txt');
    if (!isInsideDir(dir, filePath)) return { ok: false, error: { code: 'outside_spill_dir', message: 'spill 路径越界' } };
    let original = String(text == null ? '' : text);
    let bytes = Buffer.byteLength(original, 'utf8');
    let truncated = false;
    if (bytes > SPILL_FILE_MAX_BYTES) {
        const marker = SPILL_FILE_TRUNCATED_MARKER;
        const budget = SPILL_FILE_MAX_BYTES - Buffer.byteLength(marker, 'utf8');
        original = sliceUtf8Bytes(original, budget) + marker;
        bytes = Buffer.byteLength(original, 'utf8');
        truncated = true;
    }
    try { fs.writeFileSync(filePath, original, 'utf8'); } catch (error) {
        return { ok: false, error: { code: 'spill_write_failed', message: error.message || String(error) } };
    }
    return { ok: true, id, path: filePath, chars: original.length, bytes, truncated };
}

// Reads one safe slice of a spill file. Returns { ok:true, id, offset, limit,
// totalChars, eof, content } or { ok:false, error:{ code, message } }.
function readSpill(runId, id, options = {}) {
    const rawId = typeof id === 'string' ? id : '';
    if (rawId.includes('\0') || rawId.includes('..') || rawId.includes('/') || rawId.includes('\\') || path.isAbsolute(rawId)) {
        return { ok: false, error: { code: 'outside_spill_dir', message: 'spillId 不能包含路径' } };
    }
    if (!isValidSpillId(rawId)) return { ok: false, error: { code: 'invalid_spill_id', message: '无效的 spillId' } };
    const dir = options.spillDir
        ? path.resolve(options.spillDir)
        : spillDirFor(runId, options.runsDir);
    if (!dir) return { ok: false, error: { code: 'outside_spill_dir', message: '当前 run 的 spill 目录不可用' } };
    if (options.spillDir && typeof runId === 'string' && path.basename(dir) !== runId) {
        return { ok: false, error: { code: 'outside_spill_dir', message: 'spill 目录不属于当前 run' } };
    }
    const filePath = path.join(dir, rawId + '.txt');
    if (!isInsideDir(dir, filePath)) return { ok: false, error: { code: 'outside_spill_dir', message: 'spill 路径越界' } };
    let real;
    try { real = fs.realpathSync.native(filePath); } catch (_) {
        // A valid id that exists only in another run's spill directory is an
        // out-of-scope access, not an unknown id.
        try {
            const root = path.dirname(dir);
            for (const name of fs.readdirSync(root)) {
                if (name === path.basename(dir)) continue;
                if (fs.existsSync(path.join(root, name, rawId + '.txt'))) {
                    return { ok: false, error: { code: 'outside_spill_dir', message: '不能读取其他运行的 spill 结果' } };
                }
            }
        } catch (_) {}
        return { ok: false, error: { code: 'invalid_spill_id', message: '未找到该 spill 结果' } };
    }
    if (!isInsideDir(dir, real)) return { ok: false, error: { code: 'outside_spill_dir', message: 'spill 路径越界' } };
    let text;
    try { text = fs.readFileSync(real, 'utf8'); } catch (_) { return { ok: false, error: { code: 'invalid_spill_id', message: '未找到该 spill 结果' } }; }
    let offset = options.offset === undefined ? 0 : Number(options.offset);
    let limit = options.limit === undefined ? READ_SPILL_DEFAULT_LIMIT : Number(options.limit);
    if (!Number.isInteger(offset) || offset < 0) return { ok: false, error: { code: 'invalid_arguments', message: 'offset 必须是非负整数' } };
    if (!Number.isInteger(limit) || limit < 1) return { ok: false, error: { code: 'invalid_arguments', message: 'limit 必须是正整数' } };
    if (limit > READ_SPILL_MAX_LIMIT) limit = READ_SPILL_MAX_LIMIT;
    const sliced = sliceCodePoints(text, offset, limit);
    return {
        ok: true,
        id: rawId,
        offset,
        limit,
        totalChars: sliced.totalChars,
        eof: offset + sliced.consumed >= sliced.totalChars,
        content: sliced.content
    };
}

function cleanupSpillDir(runId, runsDir) {
    if (typeof runId !== 'string' || !runId) return false;
    const dir = spillDirFor(runId, runsDir);
    if (!dir) return false;
    try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch (_) { return false; }
}

// Optional orphan sweep: spill dirs without a matching <runId>.jsonl.
function cleanupOrphanSpillDirs(runsDir) {
    const root = getRunsDir(runsDir);
    const spillRoot = path.join(root, SPILL_DIR_NAME);
    let names;
    try { names = fs.readdirSync(spillRoot, { withFileTypes: true }); } catch (_) { return 0; }
    let removed = 0;
    for (const entry of names) {
        if (!entry || !entry.isDirectory()) continue;
        if (!/^[a-z0-9-]{8,}$/.test(entry.name)) continue;
        if (fs.existsSync(path.join(root, entry.name + '.jsonl'))) continue;
        try { fs.rmSync(path.join(spillRoot, entry.name), { recursive: true, force: true }); removed += 1; } catch (_) {}
    }
    return removed;
}

// Surrogate-pair-safe slices for previews/pruning. The cut point may not end
// (head) / start (tail) on half of a surrogate pair.
function sliceHeadSafe(text, n) {
    const value = String(text == null ? '' : text);
    let cut = Math.max(0, Math.min(value.length, Number(n) || 0));
    if (cut > 0 && cut < value.length) {
        const code = value.charCodeAt(cut - 1);
        if (code >= 0xD800 && code <= 0xDBFF) cut -= 1;
    }
    return value.slice(0, cut);
}

function sliceTailSafe(text, n) {
    const value = String(text == null ? '' : text);
    let cut = Math.max(0, Math.min(value.length, Number(n) || 0));
    let start = value.length - cut;
    if (start > 0 && start < value.length) {
        const code = value.charCodeAt(start);
        if (code >= 0xDC00 && code <= 0xDFFF) start += 1;
    }
    return value.slice(start);
}

module.exports = {
    SPILL_ID_PATTERN,
    SPILL_DIR_NAME,
    SPILL_FILE_MAX_BYTES,
    SPILL_PREVIEW_HEAD_CHARS,
    SPILL_PREVIEW_TAIL_CHARS,
    READ_SPILL_DEFAULT_LIMIT,
    READ_SPILL_MAX_LIMIT,
    SPILL_FILE_TRUNCATED_MARKER,
    isValidSpillId,
    spillRootDir,
    spillDirFor,
    allocateSpillId,
    writeSpill,
    readSpill,
    cleanupSpillDir,
    cleanupOrphanSpillDirs,
    sliceUtf8Bytes,
    sliceHeadSafe,
    sliceTailSafe
};
