// Shared model request/response primitives. Extracted from stream.js without
// changing the streaming behaviour used by normal chat and comparison mode.
const { fetchChatCompletionWithFallback } = require('./network');
const { MessageTextBuffer } = require('../longText');
const { redactSecrets } = require('./llm/providerSchema');

const configuredTimeout = Number(process.env.CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS);
const STREAM_IDLE_TIMEOUT_MS = configuredTimeout > 0 && Number.isFinite(configuredTimeout) ? configuredTimeout : 180000;

function throwIfAborted(signal) {
    if (signal?.aborted) {
        const error = new Error('已停止生成');
        error.name = 'AbortError';
        throw error;
    }
}

// Race even non-cooperative transports against cancellation, while observing late rejections.
async function withAbort(action, signal) {
    throwIfAborted(signal);
    let onAbort;
    const cancellation = new Promise((_, reject) => {
        onAbort = () => {
            const error = new Error('已停止生成');
            error.name = 'AbortError';
            reject(error);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([Promise.resolve().then(() => {
            throwIfAborted(signal);
            return action();
        }), cancellation]);
    } finally {
        signal?.removeEventListener('abort', onAbort);
    }
}

// A deadline applies to inactivity, not the full duration of a long generation.
async function withReadTimeout(action, controller) {
    const timer = setTimeout(() => {
        const reason = new Error('服务端连续 ' + Math.round(STREAM_IDLE_TIMEOUT_MS / 1000) + ' 秒未返回数据，连接已停止。已收到的内容已保留，可稍后继续。');
        reason.name = 'TimeoutError'; controller.abort(reason);
    }, STREAM_IDLE_TIMEOUT_MS);
    try { return await withAbort(action, controller.signal); }
    finally { clearTimeout(timer); }
}

function createStreamEmitter(reply) {
    let content = [], reasoning = [], length = 0, timer, firstTokenLatency;
    function flush() {
        clearTimeout(timer); timer = null;
        if (length) reply('stream-chunk', { ...(content.length ? {content:content.join('')} : {}),
            ...(reasoning.length ? {reasoning_content:reasoning.join('')} : {}), firstTokenLatency });
        content = []; reasoning = []; length = 0;
    }
    function emit(channel, data = {}) {
        if (channel !== 'stream-chunk' || data.tool_call || (!data.content && !data.reasoning_content)) { flush(); reply(channel, data); return; }
        if (data.content) { content.push(data.content); length += data.content.length; }
        if (data.reasoning_content) { reasoning.push(data.reasoning_content); length += data.reasoning_content.length; }
        firstTokenLatency ??= data.firstTokenLatency;
        if (length >= 4096) flush();
        else if (!timer) timer = setTimeout(flush, 32);
    }
    return { emit, flush };
}

// Honor application-level terminal signals even when a proxy leaves HTTP open.
// `options.agent` enables extra normalisation used only by the Agent loop; the
// default path is byte-for-byte the previous chat behaviour.
async function consumeResponse(response, reply, controller, enableThinking, modelName, startTime, options = {}) {
    const signal = controller.signal;
    const result = { toolCalls: [], usage: null, model: modelName, firstTokenLatency: null, finishReason: null };
    const content = new MessageTextBuffer(), reasoning = new MessageTextBuffer();
    let doneMarker = false, terminalDeadline = null;
    // Agent-only streaming tool_call accumulation: handles deltas without an
    // index, repeated full names, id on later chunks and legacy function_call.
    let openToolIndex = null;
    function agentToolCall(position, tc) {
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
    }
    function processFrame(parsed, partial) {
        if (parsed.error) {
            const error = new Error('服务端错误：' + (parsed.error.message || (typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error))));
            // Keep enough of the in-band error frame for the M4 degradation
            // classifier (status is 200 but the body may point at tools).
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
        if (parsed.usage) result.usage = parsed.usage;
        const choice = parsed.choices?.[0];
        if (choice?.finish_reason) { result.finishReason = choice.finish_reason; terminalDeadline ??= Date.now() + 1000; }
        const message = partial ? choice?.delta : choice?.message;
        if (!message) return;
        if (result.firstTokenLatency == null && (message.content || (enableThinking !== false && message.reasoning_content))) result.firstTokenLatency = Date.now() - startTime;
        if (message.reasoning_content) {
            reasoning.append(message.reasoning_content);
            if (enableThinking !== false) reply('stream-chunk', { reasoning_content:message.reasoning_content, firstTokenLatency:result.firstTokenLatency });
        }
        if (message.content) { content.append(message.content); reply('stream-chunk', {content:message.content, firstTokenLatency:result.firstTokenLatency}); }
        for (const [position, tc] of (message.tool_calls || []).entries()) {
            if (options.agent) { agentToolCall(position, tc); continue; }
            const index = partial ? (tc.index ?? position) : position;
            const call = result.toolCalls[index] ||= { id: '', name: '', args: '' };
            if (tc.id) call.id = tc.id;
            if (tc.function?.name) call.name += tc.function.name;
            if (tc.function?.arguments) call.args += tc.function.arguments;
        }
        // Legacy single function_call is normalised only for the Agent loop.
        if (options.agent && message.function_call && !(message.tool_calls || []).length) {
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
            catch (_) { throw new Error('服务端返回了无法解析的回复片段，已收到的内容已保留。'); }
            processFrame(parsed, true);
        }
        try {
            while (!doneMarker) {
                let completionTimer;
                const packet = await withReadTimeout(async () => {
                    try {
                        const read = reader.read();
                        return terminalDeadline ? await Promise.race([read, new Promise(resolve => {
                            completionTimer = setTimeout(() => resolve({done:true}), Math.max(0, terminalDeadline - Date.now()));
                        })]) : await read;
                    } finally { clearTimeout(completionTimer); }
                }, controller);
                throwIfAborted(signal);
                const decoded = packet.done ? decoder.decode() : decoder.decode(packet.value, {stream:true});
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
                        catch (_) { throw new Error('服务端返回了无法解析的 JSON 回复。'); }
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

// POST one chat-completions round with endpoint fallback, idle timeout and abort.
// The error shape matches the previous inline implementation in stream.js.
async function fetchRoundWithFallback(endpoint, apiKey, body, controller) {
    throwIfAborted(controller.signal);
    const { response, url } = await withReadTimeout(() => fetchChatCompletionWithFallback(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
        body: JSON.stringify(body)
    }, controller), controller);
    throwIfAborted(controller.signal);
    if (!response.ok) {
        const errorBody = await withReadTimeout(() => response.text(), controller);
        // V211-A4: provider error bodies may echo request headers/secrets.
        // Redact the full text before any truncation/storage/event emission.
        const safeErrorBody = redactSecrets(errorBody, [apiKey]);
        const safeUrl = redactSecrets(url, [apiKey]);
        const error = new Error('API Error: ' + response.status + ' - ' + safeErrorBody + ' (' + safeUrl + ')');
        error.status = response.status;
        error.body = safeErrorBody;
        error.url = safeUrl;
        throw error;
    }
    return response;
}

module.exports = {
    STREAM_IDLE_TIMEOUT_MS,
    throwIfAborted,
    withAbort,
    withReadTimeout,
    createStreamEmitter,
    consumeResponse,
    fetchRoundWithFallback
};
