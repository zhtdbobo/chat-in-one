// v2.5 B: spill file storage, safe slicing and read_spill tool.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const spill = require('../../src/js/main/agent/spill');
const { createReadSpillTool, prepareReadSpill, executeReadSpill } = require('../../src/js/main/agent/tools/spill');
const permissions = require('../../src/js/main/agent/permissions');

let root;
let runsDir;
const RUN = 'run-spill0001';
const OTHER = 'run-spill0002';

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-spill-'));
    runsDir = path.join(root, 'agent-runs');
    fs.mkdirSync(runsDir, { recursive: true });
});
afterEach(() => {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
});

describe('v2.5 B spill: id validation, write, read, cleanup', () => {
    test('isValidSpillId accepts sp-1..sp-999999 only', () => {
        expect(spill.isValidSpillId('sp-1')).toBe(true);
        expect(spill.isValidSpillId('sp-999999')).toBe(true);
        expect(spill.isValidSpillId('sp-0')).toBe(false);
        expect(spill.isValidSpillId('sp-01')).toBe(false);
        expect(spill.isValidSpillId('sp-1234567')).toBe(false);
        expect(spill.isValidSpillId('not-a-spill')).toBe(false);
        expect(spill.isValidSpillId('')).toBe(false);
        expect(spill.isValidSpillId(null)).toBe(false);
    });

    test('writeSpill writes <runsDir>/spill/<runId>/sp-N.txt sequentially and returns metadata', () => {
        const a = spill.writeSpill(RUN, 'hello', { runsDir });
        expect(a.ok).toBe(true);
        expect(a.id).toBe('sp-1');
        expect(fs.readFileSync(path.join(runsDir, 'spill', RUN, 'sp-1.txt'), 'utf8')).toBe('hello');
        const b = spill.writeSpill(RUN, 'second', { runsDir });
        expect(b.id).toBe('sp-2');
        expect(fs.existsSync(path.join(runsDir, 'spill', RUN, 'sp-2.txt'))).toBe(true);
        expect(spill.writeSpill('bad id', 'x', { runsDir })).toMatchObject({ ok: false, error: { code: 'invalid_run_id' } });
        expect(a.bytes).toBe(5);
        expect(a.truncated).toBe(false);
    });

    test('writeSpill caps a spill file at 2MB (UTF-8 safe) and marks truncated', () => {
        const big = 'a'.repeat(spill.SPILL_FILE_MAX_BYTES + 5000);
        const result = spill.writeSpill(RUN, big, { runsDir });
        expect(result.ok).toBe(true);
        expect(result.truncated).toBe(true);
        const written = fs.readFileSync(result.path, 'utf8');
        expect(Buffer.byteLength(written, 'utf8')).toBeLessThanOrEqual(spill.SPILL_FILE_MAX_BYTES);
        expect(written).toContain('spill 文件已截断');
    });

    test('readSpill slices with defaults, offset and limit; reports totalChars/eof', () => {
        spill.writeSpill(RUN, 'abcdefghijklmnopqrstuvwxyz', { runsDir });
        const first = spill.readSpill(RUN, 'sp-1', { runsDir });
        expect(first).toMatchObject({ ok: true, id: 'sp-1', offset: 0, limit: 4000, totalChars: 26, eof: true });
        expect(first.content).toBe('abcdefghijklmnopqrstuvwxyz');
        const mid = spill.readSpill(RUN, 'sp-1', { runsDir, offset: 10, limit: 5 });
        expect(mid).toMatchObject({ ok: true, offset: 10, limit: 5, eof: false });
        expect(mid.content).toBe('klmno');
        const huge = spill.readSpill(RUN, 'sp-1', { runsDir, limit: 99999 });
        expect(huge.limit).toBe(spill.READ_SPILL_MAX_LIMIT);
        expect(spill.readSpill(RUN, 'sp-1', { runsDir, offset: -1 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(spill.readSpill(RUN, 'sp-1', { runsDir, limit: 0 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(spill.readSpill(RUN, 'sp-1', { runsDir, offset: 1.5 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
    });

    test('readSpill rejects invalid ids, traversal, missing files and other-run spill files', () => {
        spill.writeSpill(RUN, 'mine', { runsDir });
        spill.writeSpill(OTHER, 'theirs', { runsDir });
        expect(spill.readSpill(RUN, 'sp-0', { runsDir })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        expect(spill.readSpill(RUN, '../x', { runsDir })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
        expect(spill.readSpill(RUN, 'sp-1/../sp-1', { runsDir })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
        expect(spill.readSpill(RUN, 'sp-2', { runsDir })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        fs.mkdirSync(path.join(runsDir, 'spill', OTHER), { recursive: true });
        fs.writeFileSync(path.join(runsDir, 'spill', OTHER, 'sp-9.txt'), 'other-run');
        // V25-4: a spill id that exists only in another run is reported like an
        // unknown id (no cross-run existence side channel).
        expect(spill.readSpill(RUN, 'sp-9', { runsDir })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        // a spillDir pointing at another run is rejected as outside scope
        expect(spill.readSpill(RUN, 'sp-2', { spillDir: path.join(runsDir, 'spill', OTHER) })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
    });

    test('readSpill is code-point safe: emoji boundaries do not produce lone surrogates', () => {
        const text = 'a😀b😀c';
        spill.writeSpill(RUN, text, { runsDir });
        const all = spill.readSpill(RUN, 'sp-1', { runsDir, offset: 0, limit: 100 });
        expect(all.content).toBe(text);
        for (let i = 0; i < 6; i += 1) {
            const part = spill.readSpill(RUN, 'sp-1', { runsDir, offset: i, limit: 1 }).content;
            expect(part).not.toMatch(/^[\uDC00-\uDFFF]$/);
            expect(part).not.toMatch(/[\uD800-\uDBFF]$/);
        }
        // eof counts consumed code points, not UTF-16 code units (V25-3/D3).
        const four = spill.readSpill(RUN, 'sp-1', { runsDir, offset: 0, limit: 4 });
        expect(four).toMatchObject({ ok: true, totalChars: 5, eof: false });
        expect(four.content).toBe('a😀b😀');
        const rest = spill.readSpill(RUN, 'sp-1', { runsDir, offset: 4, limit: 4 });
        expect(rest).toMatchObject({ ok: true, totalChars: 5, eof: true });
        expect(rest.content).toBe('c');
        const emojiAll = spill.readSpill(RUN, 'sp-1', { runsDir, offset: 0, limit: 5 });
        expect(emojiAll).toMatchObject({ ok: true, eof: true });
        expect(emojiAll.content).toBe(text);
        expect(spill.sliceHeadSafe('aaa😀bbb', 4)).toBe('aaa');
        expect(spill.sliceTailSafe('aaa😀bbb', 4)).toBe('bbb');
    });

    test('cleanupSpillDir removes only the run directory; orphan sweep removes only orphan dirs', () => {
        spill.writeSpill(RUN, 'x', { runsDir });
        spill.writeSpill(OTHER, 'y', { runsDir });
        expect(spill.cleanupSpillDir(RUN, runsDir)).toBe(true);
        expect(fs.existsSync(path.join(runsDir, 'spill', RUN))).toBe(false);
        expect(fs.existsSync(path.join(runsDir, 'spill', OTHER))).toBe(true);
        fs.writeFileSync(path.join(runsDir, OTHER + '.jsonl'), '');
        expect(spill.cleanupOrphanSpillDirs(runsDir)).toBe(0); // OTHER has a run file
        fs.writeFileSync(path.join(runsDir, RUN + '.jsonl'), '');
        expect(spill.cleanupOrphanSpillDirs(runsDir)).toBe(0);
        fs.mkdirSync(path.join(runsDir, 'spill', 'run-orphan0001'), { recursive: true });
        expect(spill.cleanupOrphanSpillDirs(runsDir)).toBe(1);
        expect(fs.existsSync(path.join(runsDir, 'spill', 'run-orphan0001'))).toBe(false);
    });

    test('read_spill tool definition is auto/read-only; prepare validation maps errors; execute reads current spill dir', () => {
        const tool = createReadSpillTool();
        expect(tool).toMatchObject({ name: 'read_spill', title: '读取落盘结果', permission: 'auto', risk: 'read', mutating: false, source: 'builtin' });
        expect(tool.parameters.required).toEqual(['id']);
        expect(prepareReadSpill({ id: 'sp-1' }).ok).toBe(true);
        expect(prepareReadSpill({ id: '../x' })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } });
        expect(prepareReadSpill({ id: 'bad' })).toMatchObject({ ok: false, error: { code: 'invalid_spill_id' } });
        expect(prepareReadSpill({ id: 'sp-1', offset: -1 })).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        spill.writeSpill(RUN, 'abcdefghij', { runsDir });
        const out = executeReadSpill({ id: 'sp-1', offset: 2, limit: 3 }, { runId: RUN, spillDir: path.join(runsDir, 'spill', RUN) });
        expect(out).toMatchObject({ ok: true, content: 'cde', eof: false });
        expect(permissions.READONLY_ALLOWED_TOOLS.has('read_spill')).toBe(true);
        expect(permissions.isReadonlyAllowedTool('read_spill')).toBe(true);
    });
});
