// v2.5 B: deterministic old-tool-result pruning + duplicate-call reminders.
// Pure helpers; no I/O, no permission/approval side effects, no blocking.
'use strict';

const crypto = require('node:crypto');

const PRUNE_MIN_CHARS = 8192;
const PRUNE_HEAD_CHARS = 4096;
const PRUNE_TAIL_CHARS = 1024;
const PRUNE_MARKER = '\n…[已裁剪：旧工具结果原文 %N% 字符，保留头 4,096 + 尾 1,024；完整内容保存在运行记录中]…\n';

const REPEAT_THRESHOLDS = Object.freeze([3, 5, 8]);
const REPEAT_MAX_KEYS = 500;
const REPEAT_ARGS_MAX_BYTES = 4096;
const REPEAT_REMINDER_EXCLUDED = Object.freeze(new Set([
    'todo_write', 'list_agents', 'send_message', 'interrupt_agent', 'skill'
]));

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

// Prunes only old role:'tool' messages: the messages after the last assistant
// message that carries tool_calls are the current (protected) step. Returns a
// new messages array (original objects untouched except the rewritten copies).
function pruneOldToolResults(messages, options = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const minChars = Number(options.minChars) > 0 ? Math.floor(Number(options.minChars)) : PRUNE_MIN_CHARS;
    const headChars = Number(options.headChars) > 0 ? Math.floor(Number(options.headChars)) : PRUNE_HEAD_CHARS;
    const tailChars = Number(options.tailChars) > 0 ? Math.floor(Number(options.tailChars)) : PRUNE_TAIL_CHARS;
    let lastAssistantToolCall = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
        const message = list[i];
        if (message && message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
            lastAssistantToolCall = i;
            break;
        }
    }
    let count = 0;
    let freedChars = 0;
    const prunedCallIds = [];
    const out = list.map((message, index) => {
        if (lastAssistantToolCall === -1 || index < lastAssistantToolCall) {
            // old message (before the latest step): a candidate
            if (message && message.role === 'tool' && typeof message.content === 'string' && message.content.length > minChars) {
                const original = message.content;
                const marker = PRUNE_MARKER.replace('%N%', String(original.length));
                const nextContent = sliceHeadSafe(original, headChars) + marker + sliceTailSafe(original, tailChars);
                count += 1;
                freedChars += Math.max(0, original.length - nextContent.length);
                if (typeof message.tool_call_id === 'string' && message.tool_call_id) prunedCallIds.push(message.tool_call_id.slice(0, 80));
                return { ...message, content: nextContent };
            }
            return message;
        }
        return message;
    });
    return { messages: out, count, freedChars, prunedCallIds };
}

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
    REPEAT_THRESHOLDS,
    REPEAT_MAX_KEYS,
    REPEAT_ARGS_MAX_BYTES,
    REPEAT_REMINDER_EXCLUDED,
    pruneOldToolResults,
    stableStringify,
    buildRepeatKey,
    RepeatCallTracker,
    sliceHeadSafe,
    sliceTailSafe
};
