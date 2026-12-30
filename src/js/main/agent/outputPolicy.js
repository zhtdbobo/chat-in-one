// v2.5 B: deterministic old-tool-result pruning + duplicate-call reminders.
// Pure helpers; no I/O, no permission/approval side effects, no blocking.
'use strict';

const crypto = require('node:crypto');

const PRUNE_MIN_CHARS = 8192;
const PRUNE_HEAD_CHARS = 4096;
const PRUNE_TAIL_CHARS = 1024;
// Aligned with @deepseek-ai/dsh-compaction-tool-result-pruner defaults.
const PRUNE_MARKER = '\n\n[... tool result middle pruned ...]\n\n';

const REPEAT_THRESHOLDS = Object.freeze([3, 5, 8]);
const REPEAT_MAX_KEYS = 500;
const REPEAT_ARGS_MAX_BYTES = 4096;
const REPEAT_REMINDER_EXCLUDED = Object.freeze(new Set([
    'todo_write', 'list_agents', 'send_message', 'interrupt_agent', 'skill'
]));

function codePointLength(text) {
    return Array.from(String(text == null ? '' : text)).length;
}

// DSH ToolResultPruner.pruneContent equivalent for plain string tool content:
// Unicode code-point slicing, never splitting surrogate pairs; head + marker +
// tail <= thresholdChars guarantees one-pass convergence without rewrites.
function pruneToolResultContent(content, limits = {}) {
    const text = String(content == null ? '' : content);
    const thresholdChars = Number(limits.thresholdChars) > 0 ? Math.floor(Number(limits.thresholdChars)) : PRUNE_MIN_CHARS;
    const headChars = Number.isFinite(Number(limits.headChars)) && Number(limits.headChars) >= 0 ? Math.floor(Number(limits.headChars)) : PRUNE_HEAD_CHARS;
    const tailChars = Number.isFinite(Number(limits.tailChars)) && Number(limits.tailChars) >= 0 ? Math.floor(Number(limits.tailChars)) : PRUNE_TAIL_CHARS;
    const totalPoints = Array.from(text);
    if (totalPoints.length <= thresholdChars) return null;
    const headEnd = Math.min(headChars, totalPoints.length);
    const tailStart = Math.max(0, totalPoints.length - tailChars);
    const next = totalPoints.slice(0, headEnd).join('') + PRUNE_MARKER + (tailStart > headEnd ? totalPoints.slice(tailStart).join('') : '');
    if (codePointLength(next) >= totalPoints.length) return null;
    return next;
}

// DSH-aligned surface pruning: every role:'tool' string message on the supplied
// current surface whose text exceeds thresholdChars is replaced (no latest-step
// exemption — invoked during context-overflow recovery before summary). Pure,
// non-mutating; original objects stay untouched.
function pruneToolResultsSurface(messages, options = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const thresholdChars = Number(options.thresholdChars || options.minChars) > 0
        ? Math.floor(Number(options.thresholdChars || options.minChars)) : PRUNE_MIN_CHARS;
    const headChars = Number(options.headChars) > 0 ? Math.floor(Number(options.headChars)) : PRUNE_HEAD_CHARS;
    const tailChars = Number(options.tailChars) >= 0 ? Math.floor(Number(options.tailChars)) : PRUNE_TAIL_CHARS;
    let count = 0;
    let freedChars = 0;
    const prunedCallIds = [];
    const out = list.map((message, index) => {
        if (message && message.role === 'tool' && typeof message.content === 'string') {
            const nextContent = pruneToolResultContent(message.content, { thresholdChars, headChars, tailChars });
            if (nextContent !== null) {
                count += 1;
                freedChars += Math.max(0, message.content.length - nextContent.length);
                if (typeof message.tool_call_id === 'string' && message.tool_call_id) prunedCallIds.push(message.tool_call_id.slice(0, 80));
                return { ...message, content: nextContent };
            }
        }
        return message;
    });
    return { messages: out, count, freedChars, prunedCallIds };
}

const pruneOldToolResults = pruneToolResultsSurface;

function stableStringify(value, depth = 0) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
    if (depth > 8) return '"[depth]"';
    if (Array.isArray(value)) return '[' + value.map(item => stableStringify(item, depth + 1)).join(',') + ']';
    const keys = Object.keys(value).sort();
    return '{' + keys.map(key => JSON.stringify(key) + ':' + stableStringify(value[key], depth + 1)).join(',') + '}';
}

function normalizeArgsForRepeat(args) {
    try {
        let text = stableStringify(args === undefined ? {} : args);
        if (Buffer.byteLength(text, 'utf8') > REPEAT_ARGS_MAX_BYTES) {
            text = text.slice(0, REPEAT_ARGS_MAX_BYTES);
        }
        return text;
    } catch (_) { return '{}'; }
}

function buildRepeatKey(tool, args) {
    const text = normalizeArgsForRepeat(args);
    const digest = crypto.createHash('sha1').update(String(tool || '') + '\u0000' + text).digest('hex');
    return String(tool || '') + '\u0000' + digest;
}

class RepeatCallTracker {
    constructor(options = {}) {
        this.thresholds = Array.isArray(options.thresholds) && options.thresholds.length
            ? options.thresholds.slice().sort((a, b) => a - b) : Array.from(REPEAT_THRESHOLDS);
        this.maxKeys = Number(options.maxKeys) > 0 ? Math.floor(Number(options.maxKeys)) : REPEAT_MAX_KEYS;
        this.entries = new Map();
    }

    record(tool, args) {
        const name = String(tool || '');
        if (!name || REPEAT_REMINDER_EXCLUDED.has(name)) return null;
        const key = buildRepeatKey(name, args);
        let entry = this.entries.get(key);
        if (!entry) {
            entry = { count: 0, notified: new Set() };
        } else {
            this.entries.delete(key); // refresh LRU position
        }
        entry.count += 1;
        this.entries.set(key, entry);
        if (this.entries.size > this.maxKeys) {
            const oldest = this.entries.keys().next().value;
            this.entries.delete(oldest);
        }
        for (const threshold of this.thresholds) {
            if (entry.count >= threshold && !entry.notified.has(threshold)) {
                entry.notified.add(threshold);
                const message = '【重复调用提醒】你已第 ' + entry.count + ' 次以相同参数调用工具「' + name.slice(0, 80)
                    + '」。请确认是否已完成，或换一种方案；重复调用不会被拦截。';
                return { count: entry.count, threshold, message: message.slice(0, 500), tool: name };
            }
        }
        return null;
    }
}

module.exports = {
    PRUNE_MIN_CHARS,
    PRUNE_HEAD_CHARS,
    PRUNE_TAIL_CHARS,
    PRUNE_MARKER,
    codePointLength,
    pruneToolResultContent,
    pruneToolResultsSurface,
    REPEAT_THRESHOLDS,
    REPEAT_MAX_KEYS,
    REPEAT_ARGS_MAX_BYTES,
    REPEAT_REMINDER_EXCLUDED,
    pruneOldToolResults,
    stableStringify,
    buildRepeatKey,
    RepeatCallTracker
};
