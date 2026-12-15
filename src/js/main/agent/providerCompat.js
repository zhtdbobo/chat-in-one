// Provider compatibility helpers for the Agent loop: request-body assembly,
// tool-call normalisation, provider-error classification and the M4
// degradation ladder (drop thinking -> drop tool_choice -> drop tools and
// flatten the transcript -> plain answer), plus agentModelSupport memory.
const { buildSamplingRequestConfig } = require('../../modelParameters');

const MAX_TOOL_CALLS_NORMALIZED = 64;

// Models that require reasoning_content to be echoed back with tool calls.
// Kept empty in v1 (default off); M4 enables entries per verified model.
const ECHO_REASONING_MODELS = new Set();

function outputTokenKeyFor(maxTokenParameter) {
    return ['max_tokens', 'max_completion_tokens', 'max_output_tokens'].includes(maxTokenParameter)
        ? maxTokenParameter : 'max_tokens';
}

// Builds one Agent step request. Invariants shared with normal chat:
// - never sends stream / stream_options;
// - sends no output limit unless the caller explicitly provided max_tokens > 0;
// - sampling parameters go through buildSamplingRequestConfig.
// `includeToolChoice:false` is the tool_choice degradation rung: tools stay but
// the optional tool_choice field is omitted. `enableThinking:false` is the
// thinking-conflict rung: buildSamplingRequestConfig will not inject thinking.
function buildRequestBody(options = {}) {
    const {
        modelName, messages, tools, temperature, top_p, enableThinking,
        max_tokens, maxTokenParameter, includeTools = true, includeToolChoice = true
    } = options;
    const body = {
        model: modelName,
        messages: Array.isArray(messages) ? messages : [],
        ...buildSamplingRequestConfig(modelName, { temperature, top_p, enableThinking })
    };
    if (max_tokens > 0) body[outputTokenKeyFor(maxTokenParameter)] = max_tokens;
    if (includeTools && Array.isArray(tools) && tools.length) {
        body.tools = tools;
        if (includeToolChoice !== false) body.tool_choice = 'auto';
    }
    return body;
}

function safeString(value) {
    if (typeof value === 'string') return value;
    if (value == null) return '';
    if (typeof value === 'object') {
        try { return JSON.stringify(value); } catch (_) { return String(value); }
    }
    return String(value);
}

// Normalises tool calls from consumeResponse (streaming deltas or full JSON)
// and legacy function_call shapes. Guarantees unique, non-empty ids and a JSON
// argument string. Never drops calls (the loop answers every call to keep the
// chat protocol consistent); an excessive list is capped for safety.
function normalizeToolCalls(result, step = 1, options = {}) {
    const maxCalls = Number.isInteger(options.maxCalls) && options.maxCalls > 0
        ? options.maxCalls : MAX_TOOL_CALLS_NORMALIZED;
    let rawCalls = Array.isArray(result?.toolCalls) ? result.toolCalls.filter(Boolean) : [];
    if (!rawCalls.length && result?.function_call) {
        rawCalls = [{ id: '', name: result.function_call.name, args: result.function_call.arguments }];
    }
    const calls = [];
    const seenIds = new Map();
    for (let index = 0; index < rawCalls.length && calls.length < maxCalls; index++) {
        const raw = rawCalls[index] || {};
        let id = safeString(raw.id).trim();
        if (!id || /[\u0000-\u001f\s]/.test(id)) {
            id = `call_${step}_${index}`;
        }
        if (id.length > 128) id = id.slice(0, 128);
        if (seenIds.has(id)) {
            let suffix = 2;
            while (seenIds.has(id + '_' + suffix)) suffix++;
            id = id + '_' + suffix;
        }
        seenIds.set(id, true);
        const name = safeString(raw.name ?? raw.function?.name).trim();
        let args = raw.args ?? raw.function?.arguments;
        if (args == null || args === '') args = '{}';
        else if (typeof args !== 'string') args = safeString(args);
        calls.push({ id, name, args });
    }
    return calls;
}

// `options.reasoning` (when shouldEchoReasoning is true for the model) adds
// the previous step's reasoning_content to a tool-continuation assistant
// message, matching ordinary chat's MCP second-round behaviour.
function assistantToolCallsMessage(content, calls, options = {}) {
    const message = {
        role: 'assistant',
        content: content || null,
        tool_calls: calls.map(call => ({
            id: call.id, type: 'function',
            function: { name: call.name, arguments: call.args || '{}' }
        }))
    };
    if (options && typeof options.reasoning === 'string' && options.reasoning) {
        message.reasoning_content = options.reasoning;
    }
    return message;
}

function shouldEchoReasoning(modelName) {
    return ECHO_REASONING_MODELS.has(String(modelName || '').trim().toLowerCase());
}

function messageText(value) {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(item => (item && typeof item === 'object' ? (item.text || '') : String(item || ''))).join('\n');
    if (typeof value === 'object' && typeof value.content === 'string') return value.content;
    try { return JSON.stringify(value); } catch (_) { return String(value); }
}

// Converts an Agent transcript with assistant tool_calls and role:'tool'
// results to plain chat text for the no-tools degradation rung. The output
// contains no role:'tool' message and no tool_calls field, and keeps enough
// text (the calls and their results) for the model to answer the user.
function flattenTranscriptForPlainChat(messages) {
    if (!Array.isArray(messages)) return [];
    const out = [];
    for (const raw of messages) {
        if (!raw || typeof raw !== 'object') continue;
        const message = { ...raw };
        delete message.tool_calls;
        delete message.tool_call_id;
        delete message.reasoning_content;
        if (message.role === 'tool') {
            const text = messageText(message.content);
            out.push({ role: 'user', content: '[工具结果 ' + (raw.tool_call_id || '') + ']\n' + text });
            continue;
        }
        if (raw.role === 'assistant' && Array.isArray(raw.tool_calls) && raw.tool_calls.length) {
            const lines = (raw.tool_calls || []).map(call => {
                const fn = call && call.function ? call.function : {};
                return '- ' + (fn.name || call.name || 'tool') + ' ' + String(fn.arguments || call.args || '{}');
            });
            const prefix = messageText(raw.content);
            message.content = (prefix ? prefix + '\n' : '') + '[已调用工具]\n' + lines.join('\n');
        } else if (message.content && typeof message.content === 'object' && !Array.isArray(message.content)) {
            message.content = messageText(message.content);
        }
        out.push(message);
    }
    return out;
}

// Extracts the text and structured fields from an HTTP error (fetchRoundWithFallback
// sets status/body) or an in-band SSE/JSON error frame set by consumeResponse.
function errorDetails(error) {
    const parts = [];
    if (error && error.message != null) parts.push(String(error.message));
    if (error && error.body != null) parts.push(typeof error.body === 'string' ? error.body : JSON.stringify(error.body));
    let code = '';
    let param = '';
    if (error && error.body) {
        try {
            const parsed = typeof error.body === 'string' ? JSON.parse(error.body) : error.body;
            const info = parsed && typeof parsed === 'object' ? (parsed.error && typeof parsed.error === 'object' ? parsed.error : parsed) : null;
            if (info && typeof info === 'object') {
                if (info.code != null) code = String(info.code);
                if (info.param != null) param = String(info.param);
                if (typeof info.message === 'string') parts.push(info.message);
                if (typeof info.type === 'string') parts.push(info.type);
            }
        } catch (_) { /* non-JSON error body: text already included */ }
    }
    if (error && error.errorCode) code = String(error.errorCode);
    if (error && error.errorParam) param = String(error.errorParam);
    if (code) parts.push(code);
    if (param) parts.push(param);
    return { text: parts.join('\n'), code, param };
}

// Classifies a provider error for the M4 degradation ladder. Only 400/422/501
// HTTP errors (or an in-band error frame from consumeResponse) whose text or
// structured code/param points at tools/function/tool_choice qualify.
function classifyProviderError(error) {
    const status = Number(error?.status) || 0;
    const inBand = error?.inBand === true;
    const details = errorDetails(error);
    const text = details.text;
    const eligibleStatus = [400, 422, 501].includes(status) || inBand;
    if (!eligibleStatus) return { kind: 'other', status, toolRelated: false };
    if (/api[ _-]?key|unauthori[sz]ed|forbidden|quota|billing|rate limit|insufficient/i.test(text)) {
        return { kind: 'other', status, toolRelated: false };
    }
    if (/context[ _-]?(length|window|limit)|maximum context|too many tokens|token limit|上下文(长度|窗口)?|超出.{0,4}(长度|上限)/i.test(text)) {
        return { kind: 'context-length', status, toolRelated: false };
    }
    // tool_choice-specific rejection: keep tools, drop only tool_choice next.
    if (/tool_choice/i.test(text)) {
        return { kind: 'tool-choice-unsupported', status, toolRelated: true, toolChoiceRelated: true };
    }
    if (/\btools?\b|function/i.test(text)) {
        return { kind: 'tools-unsupported', status, toolRelated: true };
    }
    // A thinking/reasoning conflict that names tools may come without the word
    // "tools" in compatible gateways; treat it as a thinking-conflict rung.
    if (/thinking|reasoning/i.test(text) && /conflict|not support|unsupported|不支持|冲突/i.test(text)) {
        return { kind: 'thinking-conflict', status, toolRelated: true };
    }
    return { kind: 'other', status, toolRelated: false };
}

// --- agentModelSupport memory (main-process exclusive top-level store key) ---

function normalizeEndpointForSupport(endpoint) {
    return String(endpoint || '').trim().replace(/\/+$/, '').toLowerCase();
}

function getModelSupportKey(providerId, modelName) {
    return String(providerId || '') + '|' + String(modelName || '');
}

function readModelSupport(storeLike) {
    try {
        const raw = storeLike && typeof storeLike.get === 'function' ? storeLike.get('agentModelSupport') : null;
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    } catch (_) { /* ignore */ }
    return {};
}

// True when the saved memory says tools are unsupported for this provider/model
// at this endpoint. Endpoint changes invalidate the memory (S18).
function isModelToolsUnsupported(storeLike, { providerId, modelName, endpoint } = {}) {
    const map = readModelSupport(storeLike);
    const entry = map[getModelSupportKey(providerId, modelName)];
    if (!entry || typeof entry !== 'object') return false;
    if (entry.tools !== 'unsupported' && entry.tools !== 'tools-unsupported') return false;
    if (entry.endpoint && endpoint && normalizeEndpointForSupport(entry.endpoint) !== normalizeEndpointForSupport(endpoint)) return false;
    return true;
}

function recordModelToolsUnsupported(storeLike, { providerId, modelName, endpoint, reason, message } = {}) {
    if (!storeLike || typeof storeLike.set !== 'function') return null;
    const map = { ...readModelSupport(storeLike) };
    const key = getModelSupportKey(providerId, modelName);
    map[key] = {
        tools: 'unsupported',
        updatedAt: Date.now(),
        ...(reason ? { reason: String(reason) } : {}),
        ...(message ? { message: String(message).slice(0, 500) } : {}),
        ...(endpoint ? { endpoint: normalizeEndpointForSupport(endpoint) } : {})
    };
    try { storeLike.set('agentModelSupport', map); } catch (_) { return null; }
    return map[key];
}

function clearModelToolsSupport(storeLike, filter = {}) {
    if (!storeLike || typeof storeLike.set !== 'function') return 0;
    const map = { ...readModelSupport(storeLike) };
    let removed = 0;
    const hasFilter = filter && (filter.providerId || filter.modelName || filter.key || filter.all !== true);
    if (!hasFilter || filter.all === true) {
        removed = Object.keys(map).length;
        try { storeLike.set('agentModelSupport', {}); } catch (_) { return 0; }
        return removed;
    }
    for (const key of Object.keys(map)) {
        const [providerId, modelName] = key.split('|');
        if (filter.key && key !== filter.key) continue;
        if (filter.providerId && providerId !== String(filter.providerId)) continue;
        if (filter.modelName && modelName !== String(filter.modelName)) continue;
        delete map[key];
        removed++;
    }
    try { storeLike.set('agentModelSupport', map); } catch (_) { return 0; }
    return removed;
}

function listModelSupport(storeLike) {
    const map = readModelSupport(storeLike);
    return Object.entries(map).map(([key, entry]) => ({
        key,
        providerId: String(key).split('|')[0] || '',
        modelName: String(key).split('|').slice(1).join('|') || '',
        tools: entry && entry.tools || '',
        updatedAt: entry && entry.updatedAt || 0,
        ...(entry && entry.reason ? { reason: entry.reason } : {}),
        ...(entry && entry.message ? { message: entry.message } : {}),
        ...(entry && entry.endpoint ? { endpoint: entry.endpoint } : {})
    }));
}

module.exports = {
    MAX_TOOL_CALLS_NORMALIZED,
    ECHO_REASONING_MODELS,
    outputTokenKeyFor,
    buildRequestBody,
    normalizeToolCalls,
    assistantToolCallsMessage,
    shouldEchoReasoning,
    flattenTranscriptForPlainChat,
    classifyProviderError,
    getModelSupportKey,
    readModelSupport,
    isModelToolsUnsupported,
    recordModelToolsUnsupported,
    clearModelToolsSupport,
    listModelSupport
};
