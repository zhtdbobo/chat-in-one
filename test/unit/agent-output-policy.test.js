// v2.5 B: deterministic old-tool-result pruning + duplicate-call tracker.
'use strict';

const policy = require('../../src/js/main/agent/outputPolicy');

function msg(role, content, extra = {}) {
    return { role, content, ...extra };
}

describe('v2.5 B pruneOldToolResults', () => {
    test('prunes only old oversized role:tool messages; the latest step is protected', () => {
        const old = 'A'.repeat(9000);
        const fresh = 'B'.repeat(9000);
        const messages = [
            msg('user', 'task'),
            msg('assistant', '', { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }),
            msg('tool', old, { tool_call_id: 'call_1' }),
            msg('assistant', '', { tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }),
            msg('tool', fresh, { tool_call_id: 'call_2' })
        ];
        const out = policy.pruneOldToolResults(messages);
        expect(out.count).toBe(1);
        expect(out.freedChars).toBeGreaterThan(0);
        expect(out.messages).toHaveLength(5);
        expect(out.messages[2].tool_call_id).toBe('call_1');
        expect(out.messages[2].content.startsWith('A'.repeat(4096))).toBe(true);
        expect(out.messages[2].content).toContain('已裁剪：旧工具结果原文 9000 字符');
        expect(out.messages[2].content.endsWith('A'.repeat(1024))).toBe(true);
        expect(out.messages[4].content).toBe(fresh); // latest step untouched
        expect(messages[2].content).toBe(old); // input is not mutated
    });

    test('below threshold / short messages / non-string content are unchanged', () => {
        const messages = [
            msg('assistant', '', { tool_calls: [{}] }),
            msg('tool', 'x'.repeat(8192), { tool_call_id: 'a' }),
            msg('tool', 'x'.repeat(8191), { tool_call_id: 'b' }),
            msg('tool', [{ type: 'text', text: 'x'.repeat(9000) }], { tool_call_id: 'c' }),
            msg('assistant', '', { tool_calls: [{}] }),
            msg('tool', 'x'.repeat(9000), { tool_call_id: 'd' })
        ];
        const out = policy.pruneOldToolResults(messages);
        expect(out.count).toBe(0);
        expect(out.messages).toEqual(messages);
    });

    test('marker uses actual original length and keeps unpaired tool_call_id untouched', () => {
        const text = 'z'.repeat(12000);
        const messages = [
            msg('assistant', '', { tool_calls: [{}] }), msg('tool', text, { tool_call_id: 'keep-me' }),
            msg('assistant', '', { tool_calls: [{}] }), msg('tool', 'latest', { tool_call_id: 'latest' })
        ];
        const out = policy.pruneOldToolResults(messages, { minChars: 8192, headChars: 4096, tailChars: 1024 });
        expect(out.count).toBe(1);
        expect(out.messages[1].tool_call_id).toBe('keep-me');
        expect(out.messages[1].content).toContain('旧工具结果原文 12000 字符');
        expect(out.messages[1].content.startsWith('z'.repeat(4096))).toBe(true);
        expect(out.messages[1].content.endsWith('z'.repeat(1024))).toBe(true);
        expect(out.messages[1].content.includes('\uFFFD')).toBe(false);
    });

    test('surrogate pairs are never split at head or tail boundaries', () => {
        // Put a surrogate pair exactly across the 4096 cut.
        const head = 'a'.repeat(4095) + '😀' + 'b'.repeat(5000);
        const messages = [
            msg('assistant', '', { tool_calls: [{}] }), msg('tool', head, { tool_call_id: 'x' }),
            msg('assistant', '', { tool_calls: [{}] }), msg('tool', 'latest', { tool_call_id: 'y' })
        ];
        const out = policy.pruneOldToolResults(messages);
        const content = out.messages[1].content;
        expect(content.charCodeAt(4094)).toBeLessThan(0xDC00); // no lone low right at the cut
        expect(content.slice(0, 4096)).not.toMatch(/[\uD800-\uDBFF]$/);
        expect(content).not.toContain('\uFFFD');
    });

    test('custom options and no assistant tool_calls means all old', () => {
        const messages = [msg('tool', 'x'.repeat(100), { tool_call_id: 'a' })];
        const out = policy.pruneOldToolResults(messages, { minChars: 50, headChars: 10, tailChars: 5 });
        expect(out.count).toBe(1);
        expect(out.messages[0].content.startsWith('x'.repeat(10))).toBe(true);
        expect(out.messages[0].content.endsWith('x'.repeat(5))).toBe(true);
    });
});

describe('v2.5 B RepeatCallTracker', () => {
    test('3/5/8 thresholds fire once each with a ≤500 char message', () => {
        const tracker = new policy.RepeatCallTracker();
        const args = { path: 'README.md' };
        expect(tracker.record('read_file', args)).toBeNull();
        expect(tracker.record('read_file', args)).toBeNull();
        const hit3 = tracker.record('read_file', args);
        expect(hit3).toMatchObject({ count: 3, threshold: 3 });
        expect(hit3.message).toContain('第 3 次');
        expect(hit3.message.length).toBeLessThanOrEqual(500);
        expect(tracker.record('read_file', args)).toBeNull();
        expect(tracker.record('read_file', args)).toMatchObject({ count: 5, threshold: 5 });
        expect(tracker.record('read_file', args)).toBeNull();
        expect(tracker.record('read_file', args)).toBeNull();
        expect(tracker.record('read_file', args)).toMatchObject({ count: 8, threshold: 8 });
        expect(tracker.record('read_file', args)).toBeNull();
    });

    test('same tool + semantically equal args share a key; different args do not', () => {
        const tracker = new policy.RepeatCallTracker();
        tracker.record('read_file', { b: 2, a: 1 });
        tracker.record('read_file', { a: 1, b: 2 });
        expect(tracker.record('read_file', { a: 1, b: 2 })).toMatchObject({ count: 3 });
        expect(tracker.record('read_file', { a: 1, b: 3 })).toBeNull();
    });

    test('excluded tools never remind', () => {
        for (const tool of policy.REPEAT_REMINDER_EXCLUDED) {
            const tracker = new policy.RepeatCallTracker();
            for (let i = 0; i < 10; i += 1) expect(tracker.record(tool, { a: 1 })).toBeNull();
        }
        expect(policy.REPEAT_REMINDER_EXCLUDED.has('read_file')).toBe(false);
        expect(policy.REPEAT_REMINDER_EXCLUDED.has('read_spill')).toBe(false);
    });

    test('LRU caps map at maxKeys and evicts oldest', () => {
        const tracker = new policy.RepeatCallTracker({ maxKeys: 2 });
        tracker.record('a', { x: 1 });
        tracker.record('b', { x: 1 });
        tracker.record('a', { x: 1 }); // refresh a
        tracker.record('c', { x: 1 }); // evict b
        expect(tracker.entries.size).toBe(2);
        expect(Array.from(tracker.entries.keys()).some(k => k.startsWith('b\u0000'))).toBe(false);
    });

    test('args are stable-serialized and capped to 4KB', () => {
        expect(policy.stableStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
        const huge = { s: 'x'.repeat(10000) };
        const key = policy.buildRepeatKey('read_file', huge);
        expect(key.length).toBeLessThan(500);
        expect(policy.buildRepeatKey('read_file', huge)).toBe(key);
    });
});
