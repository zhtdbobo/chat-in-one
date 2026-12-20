// v2.3 M3: model-level reasoning effort + gateway compat switches.
// The adapter builds reasoning/thinking fields from the model's
// reasoningEfforts map and compat.thinkingFormat instead of hardcoding model
// names. All helpers are pure so they can be unit-tested without network I/O.
'use strict';

const capabilities = require('./capabilities');

const COMPAT_KEYS = capabilities.COMPAT_KEYS;

function normalizeEfforts(raw) {
    return capabilities.normalizeReasoningEfforts(raw);
}

function normalizeCompat(raw) {
    return capabilities.normalizeCompat(raw);
}

// Resolves the reasoning request fields for one call.
// - `reasoningEffort` is the session choice (a key of reasoningEfforts).
// - `enableThinking` is the legacy boolean; false maps to the declared `off`
//   level when present, otherwise it suppresses reasoning fields entirely.
// Returns { ok, effort, fields, hasThinking, code? }. An undeclared explicit
// effort is rejected before any network I/O with UNSUPPORTED_REASONING_EFFORT.
function resolveReasoningConfig(options = {}) {
    const modelInfo = options.modelInfo && typeof options.modelInfo === 'object' ? options.modelInfo : {};
    const efforts = normalizeEfforts(modelInfo.reasoningEfforts);
    const compat = normalizeCompat(options.compat || modelInfo.compat);
    const format = compat.thinkingFormat || '';
    const effortKeys = Object.keys(efforts);
    const hasDeclaredEfforts = effortKeys.length > 0;

    let effort;
    const explicit = typeof options.reasoningEffort === 'string' && options.reasoningEffort.trim()
        ? options.reasoningEffort.trim() : '';
    if (explicit) {
        if (!hasDeclaredEfforts || !Object.prototype.hasOwnProperty.call(efforts, explicit)) {
            return {
                ok: false,
                code: 'UNSUPPORTED_REASONING_EFFORT',
                error: '模型「' + String(modelInfo.modelName || modelInfo.id || '') + '」不支持推理等级「' + explicit + '」。',
                effort: explicit,
                fields: {},
                hasThinking: false
            };
        }
        effort = explicit;
    } else if (options.enableThinking === false) {
        if (hasDeclaredEfforts && Object.prototype.hasOwnProperty.call(efforts, 'off')) effort = 'off';
        else if (format === 'deepseek') effort = 'off';
        else effort = undefined;
    } else if (hasDeclaredEfforts && typeof modelInfo.defaultEffort === 'string'
        && Object.prototype.hasOwnProperty.call(efforts, modelInfo.defaultEffort)) {
        effort = modelInfo.defaultEffort;
    } else {
        effort = undefined;
    }

    const fields = {};
    let hasThinking = false;

    if (effort !== undefined) {
        const isOff = effort === 'off';
        if (hasDeclaredEfforts && Object.prototype.hasOwnProperty.call(efforts, effort)) {
            const sendValue = efforts[effort];
            if (typeof sendValue === 'string' && sendValue) {
                fields.reasoning_effort = sendValue;
                hasThinking = true;
            }
        }
        if (format === 'deepseek') {
            if (isOff) {
                fields.thinking = { type: 'disabled' };
                hasThinking = true;
            } else if (options.enableThinking !== false) {
                fields.thinking = { type: 'enabled' };
                hasThinking = true;
            }
        }
    } else if (format === 'deepseek' && options.enableThinking !== false) {
        // No level selected but the gateway uses the deepseek thinking switch:
        // the legacy "depth thinking" option still enables it.
        fields.thinking = { type: 'enabled' };
        hasThinking = true;
    }

    return {
        ok: true,
        effort,
        fields,
        hasThinking,
        hasDeclaredEfforts,
        availableEfforts: effortKeys
    };
}

// Applies the message-level compat switches to a request transcript.
// The input array and its messages are never mutated.
function applyCompatToMessages(messages, compat) {
    if (!Array.isArray(messages)) return [];
    const cfg = normalizeCompat(compat);
    if (!Object.keys(cfg).length) return messages;
    const toolNames = new Map();
    let out = [];
    for (const raw of messages) {
        if (!raw || typeof raw !== 'object') { out.push(raw); continue; }
        let message = raw;
        if (Array.isArray(raw.tool_calls)) {
            for (const call of raw.tool_calls) {
                const id = call && call.id;
                const name = call && call.function && call.function.name;
                if (id && name) toolNames.set(id, name);
            }
        }
        if (message.role === 'system' && cfg.systemRole === 'developer') {
            message = { ...message, role: 'developer' };
        }
        if (message.role === 'assistant' && cfg.requiresNonNullAssistantContent && (message.content === null || message.content === undefined)) {
            message = { ...message, content: '' };
        }
        if (message.role === 'assistant' && cfg.requiresThinkingAsText && typeof message.reasoning_content === 'string' && message.reasoning_content) {
            const prefix = typeof message.content === 'string' && message.content ? message.content + '\n' : '';
            message = { ...message, content: prefix + message.reasoning_content };
            delete message.reasoning_content;
        }
        if (message.role === 'tool' && cfg.requiresToolResultName) {
            const name = message.name || toolNames.get(message.tool_call_id);
            if (name) message = { ...message, name };
        }
        out.push(message);
    }
    if (cfg.requiresAssistantAfterToolResult) {
        const patched = [];
        for (let i = 0; i < out.length; i++) {
            patched.push(out[i]);
            if (out[i] && out[i].role === 'tool') {
                const next = out[i + 1];
                if (!next || next.role !== 'assistant') {
                    patched.push({ role: 'assistant', content: '' });
                }
            }
        }
        out = patched;
    }
    return out;
}

// Applies the tool-definition compat switches. Never mutates the input.
function applyCompatToTools(tools, compat) {
    if (!Array.isArray(tools)) return tools;
    const cfg = normalizeCompat(compat);
    if (cfg.supportsStrictTools !== true) return tools;
    return tools.map(tool => {
        if (!tool || typeof tool !== 'object' || !tool.function) return tool;
        return { ...tool, function: { ...tool.function, strict: true } };
    });
}

module.exports = {
    COMPAT_KEYS,
    normalizeEfforts,
    normalizeCompat,
    resolveReasoningConfig,
    applyCompatToMessages,
    applyCompatToTools
};
