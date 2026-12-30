// v2.5 B: deterministic old-tool-result pruning + duplicate-call tracker.
'use strict';

const policy = require('../../src/js/main/agent/outputPolicy');

function msg(role, content, extra = {}) {
    return { role, content, ...extra };
}

describe('DSH-aligned pruneToolResultsSurface (pruneOldToolResults alias)', () => {
    test('prunes ALL oversized tool messages on the supplied surface (DSH overflow semantics, no latest-step exemption)', () => {
        const old = 'A'.repeat(9000);
        const fresh = 'B'.repeat(9000);
        const messages = [
            msg('user', 'task'),
            msg('assistant', '', { tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }),
            msg('tool', old, { tool_call_id: 'call_1' }),
            msg('assistant', '', { tool_calls: [{ id: 'call_2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] }),
            msg('tool', fresh, { tool_call_id: 'call_2' })
        ];
        const out = policy.pruneToolResultsSurface(messages);
        expect(out.count).toBe(2);
        expect(out.freedChars).toBeGreaterThan(0);
        expect(out.messages).toHaveLength(5);
        expect(out.messages[2].tool_call_id).toBe('call_1');
        expect(out.messages[2].content.startsWith('A'.repeat(4096))).toBe(true);
        expect(out.messages[2].content).toContain(policy.PRUNE_MARKER);
        expect(out.messages[2].content.endsWith('A'.repeat(1024))).toBe(true);
        expect(out.messages[4].content).toContain(policy.PRUNE_MARKER);
        expect(policy.PRUNE_MARKER).toBe('\n\n[... tool result middle pruned ...]\n\n');
        expect(messages[2].content).toBe(old); // input is not mutated
        expect(messages[4].content).toBe(fresh);
    });

    test('code-point threshold: exactly 8192 unchanged; non-string content unchanged', () => {
        const messages = [
            msg('tool', 'x'.repeat(8192), { tool_call_id: 'a' }),
            msg('tool', 'x'.repeat(8191), { tool_call_id: 'b' }),
            msg('tool', [{ type: 'text', text: 'x'.repeat(9000) }], { tool_call_id: 'c' }),
            msg('tool', 'x'.repeat(8193), { tool_call_id: 'd' })
        ];
        const out = policy.pruneToolResultsSurface(messages);
        expect(out.count).toBe(1);
        expect(out.messages.slice(0, 3)).toEqual(messages.slice(0, 3));
        expect(out.messages[3].content).toContain(policy.PRUNE_MARKER);
    });

    test('pruned output always fits within threshold and is strictly smaller (one-pass convergence)', () => {
        const text = 'z'.repeat(12000);
        const next = policy.pruneToolResultContent(text, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 });
        expect(policy.codePointLength(next)).toBeLessThanOrEqual(8192);
        expect(policy.codePointLength(next)).toBeLessThan(policy.codePointLength(text));
        // Second pass is a no-op.
        expect(policy.pruneToolResultContent(next)).toBeNull();
        const re = policy.pruneToolResultsSurface([
            msg('tool', text, { tool_call_id: 'keep-me' }), msg('tool', 'small', { tool_call_id: 'keep-small' })
        ]);
        expect(re.messages[0].tool_call_id).toBe('keep-me');
        expect(re.messages[0].content.startsWith('z'.repeat(4096))).toBe(true);
        expect(re.messages[0].content.endsWith('z'.repeat(1024))).toBe(true);
        expect(re.messages[1].content).toBe('small');
    });

    test('Unicode code-point slicing never splits surrogate pairs', () => {
        const big = 'a'.repeat(4095) + '😀' + 'b'.repeat(5000);
        const next = policy.pruneToolResultContent(big);
        const headPart = next.split(policy.PRUNE_MARKER)[0];
        expect(Array.from(headPart).length).toBe(4096);
        expect(headPart.endsWith('😀')).toBe(true);
        expect(next).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
        expect(next).not.toContain('\uFFFD');
    });

    test('custom options', () => {
        const messages = [msg('tool', 'x'.repeat(100), { tool_call_id: 'a' })];
        const out = policy.pruneToolResultsSurface(messages, { thresholdChars: 50, headChars: 10, tailChars: 5 });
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
