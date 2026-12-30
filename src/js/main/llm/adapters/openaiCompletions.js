// v2.3 M1: openai-completions protocol adapter.
// URL construction, headers, request body, SSE/JSON parsing, tool_calls
// normalization, usage mapping and provider error classification all live here.
// The behaviour is byte-equivalent to the previous modelTransport/providerCompat
// implementation (minus new fields): never sends stream/stream_options, never
// sends an output limit unless the caller asked for one.
'use strict';

const { buildSamplingRequestConfig } = require('../../../modelParameters');
const { MessageTextBuffer } = require('../../../longText');
const { redactSecrets } = require('../providerSchema');
const errors = require('../errors');
const reasoning = require('../reasoning');

const MAX_TOOL_CALLS_NORMALIZED = 64;

function buildChatCompletionCandidates(endpoint) {
    const trimmed = String(endpoint || '').trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();
    const base = trimmed.replace(/\/+$/, '');
    const candidates = [];
    if (lower.includes('/chat/completions') || lower.includes('/completions') || lower.includes('/complete')) {
        candidates.push(trimmed);
        try {
            const u = new URL(trimmed);
            const origin = u.origin;
            const path = u.pathname || '';
            const hasV1 = path.includes('/v1/');
            const shortBases = hasV1 ? [origin + '/v1', origin] : [origin, origin + '/v1'];
            for (const b of shortBases) {
                const sb = b.replace(/\/+$/, '');
                candidates.push(`${sb}/chat/completions`, `${sb}/completions`, `${sb}/complete`);
            }
        } catch (_) { /* non-standard URL: fall back to the generic list */ }
    } else if (base.match(/\/v\d+$/i)) {
        candidates.push(`${base}/chat/completions`, `${base}/completions`, `${base}/complete`);
    } else {
        candidates.push(
            `${base}/v1/chat/completions`, `${base}/chat/completions`,
            `${base}/v1/completions`, `${base}/completions`,
            `${base}/v1/complete`, `${base}/complete`
        );
    }
    return Array.from(new Set(candidates));
}

function buildUrl(endpoint) {
    return buildChatCompletionCandidates(endpoint);
}

function buildHeaders(apiKey) {
    return {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey
    };
}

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
        max_tokens, maxTokenParameter, includeTools = true, includeToolChoice = true,
        modelInfo, reasoningEffort, suppressReasoning = false, compat
    } = options;
    const modelCompat = reasoning.normalizeCompat(
        compat || (modelInfo && typeof modelInfo === 'object' ? modelInfo.compat : null)
    );
    let compatMessages = Array.isArray(messages) ? messages : [];
    if (Object.keys(modelCompat).length) compatMessages = reasoning.applyCompatToMessages(compatMessages, modelCompat);
    const body = {
        model: modelName,
        messages: compatMessages,
        // Model-directory defaults apply only when the request did not carry an
        // explicit override; null/undefined still fall back to server defaults.
        ...buildSamplingRequestConfig(modelName, {
            temperature: temperature != null ? temperature : modelInfo?.temperature,
            top_p: top_p != null ? top_p : modelInfo?.topP,
            enableThinking
        })
    };
    // v2.3 M3: reasoning fields come from the model's reasoningEfforts map and
    // compat.thinkingFormat (never from a model-name hardcode). `suppressReasoning`
    // is the degradation rung that removes every reasoning field.
    if (!suppressReasoning) {
        const reasoningConfig = reasoning.resolveReasoningConfig({
            modelInfo: modelInfo && typeof modelInfo === 'object' ? modelInfo : null,
            compat: modelCompat,
            reasoningEffort,
            enableThinking
        });
        if (reasoningConfig && reasoningConfig.ok && reasoningConfig.fields) {
            for (const [key, value] of Object.entries(reasoningConfig.fields)) {
                if (!Object.prototype.hasOwnProperty.call(body, key)) body[key] = value;
            }
        }
    }
    if (max_tokens > 0) {
        const tokenKey = modelCompat.maxTokensField
            || outputTokenKeyFor(maxTokenParameter);
        body[tokenKey] = max_tokens;
    }
    if (includeTools && Array.isArray(tools) && tools.length) {
        body.tools = reasoning.applyCompatToTools(tools, modelCompat);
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

// Normalises tool calls from parsed results (streaming deltas or full JSON)
// and legacy function_call shapes. Guarantees unique, non-empty ids and a JSON
// argument string. Never drops calls; an excessive list is capped for safety.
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
        if (!id || /[\u0000-\u001f\s]/.test(id)) id = `call_${step}_${index}`;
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

// Maps the provider usage object to the internal shape used by the loop.
function mapUsage(rawUsage) {
    if (!rawUsage || typeof rawUsage !== 'object') return null;
    const usage = { ...rawUsage };
    const prompt = rawUsage.prompt_tokens ?? rawUsage.input_tokens;
    const completion = rawUsage.completion_tokens ?? rawUsage.output_tokens;
    const total = rawUsage.total_tokens ?? rawUsage.totalTokens;
    if (prompt !== undefined) usage.prompt_tokens = Number(prompt) || 0;
    if (completion !== undefined) usage.completion_tokens = Number(completion) || 0;
    if (total !== undefined) usage.total_tokens = Number(total) || 0;
    return usage;
}

// --- SSE / JSON parsing -----------------------------------------------------

function agentToolCallAccumulator(result) {
    let openToolIndex = null;
    return function agentToolCall(position, tc) {
        if (tc.type && tc.type !== 'function') return;
        let index;
        if (tc.index != null) index = tc.index;
        else if (tc.id) {
            const existing = result.toolCalls.findIndex(call => call && call.id === tc.id);
            index = existing >= 0 ? existing : result.toolCalls.length;
        } else index = openToolIndex != null ? openToolIndex : position;
        openToolIndex = index;
        const call = result.toolCalls[index] ||= { id: '', name: '', args: '' };
        if (tc.id) call.id = tc.id;
        const incomingName = tc.function?.name;
        if (incomingName) {
            if (!call.name) call.name = incomingName;
            else if (call.name === incomingName) { /* duplicated full name */ }
            else if (incomingName.startsWith(call.name)) call.name = incomingName;
            else if (call.name.endsWith(incomingName)) { /* duplicated tail */ }
            else call.name += incomingName;
        }
        if (tc.function?.arguments != null) {
            call.args += typeof tc.function.arguments === 'object'
                ? JSON.stringify(tc.function.arguments) : tc.function.arguments;
        }
    };
}

// Consumes one HTTP response (SSE or JSON). `options.agent` enables the Agent
// tool-call normalisation; the default path is byte-for-byte the previous
// chat behaviour. Transport primitives (read timeout/abort) are passed in by
// the caller so modelTransport keeps owning timeout/abort.
async function parseResponse(response, reply, controller, enableThinking, modelName, startTime, options = {}) {
    const signal = controller.signal;
    const result = { toolCalls: [], usage: null, model: modelName, firstTokenLatency: null, finishReason: null };
    const content = new MessageTextBuffer(), reasoning = new MessageTextBuffer();
    let doneMarker = false, terminalDeadline = null;
    const withReadTimeout = options.withReadTimeout;
    const throwIfAborted = options.throwIfAborted;
    const agentToolCall = options.agent ? agentToolCallAccumulator(result) : null;

    function processFrame(parsed, partial) {
        if (parsed.error) {
            const error = new Error('服务端错误：' + (parsed.error.message || (typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error))));
            error.inBand = true;
            try { error.body = JSON.stringify(parsed.error); } catch (_) { error.body = String(parsed.error); }
            try {
                const info = typeof parsed.error === 'object' ? parsed.error : null;
                if (info && info.code != null) error.errorCode = String(info.code);
                if (info && info.param != null) error.errorParam = String(info.param);
                error.status = Number(parsed.status) || 200;
            } catch (_) { /* ignore */ }
            error.partialToolCalls = result.toolCalls.some(call => call && (call.name || call.args || call.id));
            error.partialContent = content.text();
            error.partialReasoning = reasoning.text();
            throw error;
        }
        if (parsed.model) result.model = parsed.model;
        if (parsed.usage) result.usage = mapUsage(parsed.usage);
        const choice = parsed.choices?.[0];
        if (choice?.finish_reason) { result.finishReason = choice.finish_reason; terminalDeadline ??= Date.now() + 1000; }
        const message = partial ? choice?.delta : choice?.message;
        if (!message) return;
        if (result.firstTokenLatency == null && (message.content || (enableThinking !== false && message.reasoning_content))) result.firstTokenLatency = Date.now() - startTime;
        if (message.reasoning_content) {
            reasoning.append(message.reasoning_content);
            if (enableThinking !== false) reply('stream-chunk', { reasoning_content: message.reasoning_content, firstTokenLatency: result.firstTokenLatency });
        }
        if (message.content) { content.append(message.content); reply('stream-chunk', { content: message.content, firstTokenLatency: result.firstTokenLatency }); }
        for (const [position, tc] of (message.tool_calls || []).entries()) {
            if (agentToolCall) { agentToolCall(position, tc); continue; }
            const index = partial ? (tc.index ?? position) : position;
            const call = result.toolCalls[index] ||= { id: '', name: '', args: '' };
            if (tc.id) call.id = tc.id;
            if (tc.function?.name) call.name += tc.function.name;
            if (tc.function?.arguments) call.args += tc.function.arguments;
        }
        // Legacy single function_call is normalised only for the Agent loop.
        if (agentToolCall && message.function_call && !(message.tool_calls || []).length) {
            const legacy = message.function_call;
            agentToolCall(0, { index: 0, type: 'function', function: { name: legacy.name, arguments: legacy.arguments } });
        }
    }

    if (!response.body?.getReader) {
        const parsed = await withReadTimeout(() => response.json(), controller);
        throwIfAborted(signal); processFrame(parsed, false);
    } else {
        const reader = response.body.getReader(), decoder = new TextDecoder('utf-8'); let buffer = '';
        const jsonBody = new MessageTextBuffer(); let format;
        function processLine(line) {
            if (doneMarker) return;
            throwIfAborted(signal); let data = line.trim();
            if (data.startsWith('data:')) data = data.slice(5).trim();
            if (data === '[DONE]') { doneMarker = true; return; }
            if (!data || !data.startsWith('{')) return;
            let parsed;
            try { parsed = JSON.parse(data); }
            catch (_) {
                const error = new Error('服务端返回了无法解析的回复片段，已收到的内容已保留。');
                error.llmCode = 'MALFORMED_RESPONSE';
                throw error;
            }
            processFrame(parsed, true);
        }
        try {
            while (!doneMarker) {
                let completionTimer;
                const packet = await withReadTimeout(async () => {
                    try {
                        const read = reader.read();
                        return terminalDeadline ? await Promise.race([read, new Promise(resolve => {
                            completionTimer = setTimeout(() => resolve({ done: true }), Math.max(0, terminalDeadline - Date.now()));
                        })]) : await read;
                    } finally { clearTimeout(completionTimer); }
                }, controller);
                throwIfAborted(signal);
                const decoded = packet.done ? decoder.decode() : decoder.decode(packet.value, { stream: true });
                if (format === 'json') jsonBody.append(decoded);
                else {
                    buffer += decoded;
                    const first = buffer.trimStart()[0];
                    if (!format && first) {
                        format = first === '{' || first === '[' ? 'json' : 'sse';
                        if (format === 'json') { jsonBody.append(buffer); buffer = ''; }
                    }
                }
                if (format === 'json') {
                    if (packet.done) {
                        let parsed;
                        try { parsed = JSON.parse(jsonBody.text()); }
                        catch (_) {
                            const error = new Error('服务端返回了无法解析的 JSON 回复。');
                            error.llmCode = 'MALFORMED_RESPONSE';
                            throw error;
                        }
                        processFrame(parsed, false); break;
                    }
                    continue;
                }
                const lines = buffer.split(/\r?\n/); buffer = lines.pop() || ''; lines.forEach(processLine);
                if (packet.done) { if (buffer.trim()) processLine(buffer); break; }
            }
        } finally {
            try { void reader.cancel?.().catch(() => {}); } catch (_) {}
            try { reader.releaseLock?.(); } catch (_) {}
        }
        // A single JSON reply completes when its HTTP body ends.
        if (format !== 'json' && !doneMarker && !result.finishReason) result.warning = '服务端连接已结束，但未提供完成标记，回答可能不完整。已收到的内容已保留。';
    }
    result.content = content.text(); result.reasoning = reasoning.text(); result.toolCalls = result.toolCalls.filter(Boolean);
    return result;
}

// Classifies an HTTP error into the unified error model.
function classifyHttpFailure(response, url, bodyText, apiKey) {
    const safeUrl = redactSecrets(String(url || ''), [apiKey]);
    const headers = response && response.headers;
    return errors.classifyHttpError({ status: response && response.status, body: bodyText, headers, url: safeUrl, apiKey });
}

const adapter = {
    id: 'openai-completions',
    protocol: 'openai-completions',
    buildUrl,
    buildChatCompletionCandidates,
    buildHeaders,
    buildRequestBody,
    outputTokenKeyFor,
    normalizeToolCalls,
    mapUsage,
    parseResponse,
    classifyHttpFailure,
    supports: protocol => !protocol || protocol === 'openai-completions'
};

module.exports = {
    id: adapter.id,
    protocol: adapter.protocol,
    MAX_TOOL_CALLS_NORMALIZED,
    buildChatCompletionCandidates,
    buildUrl,
    buildHeaders,
    buildRequestBody,
    outputTokenKeyFor,
    normalizeToolCalls,
    mapUsage,
    parseResponse,
    classifyHttpFailure,
    adapter
};
