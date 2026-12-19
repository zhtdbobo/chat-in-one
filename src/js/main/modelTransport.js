// Shared model request/response primitives. Extracted from stream.js without
// changing the streaming behaviour used by normal chat and comparison mode.
// v2.3 M1: protocol-specific parsing moved to llm/adapters/*; this module
// keeps only generic transport/timeout/abort/framing primitives.
const { fetchChatCompletionWithFallback } = require('./network');
const { redactSecrets } = require('./llm/providerSchema');
const { getAdapter } = require('./llm/adapters/registry');
const errors = require('./llm/errors');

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
// `options.protocol` selects the adapter (default openai-completions).
async function consumeResponse(response, reply, controller, enableThinking, modelName, startTime, options = {}) {
    const adapter = getAdapter(options.protocol);
    return adapter.parseResponse(response, reply, controller, enableThinking, modelName, startTime, {
        ...options,
        withReadTimeout,
        throwIfAborted
    });
}

// POST one chat-completions round with endpoint fallback, idle timeout and abort.
// The error shape matches the previous inline implementation in stream.js; the
// unified LlmError also carries `failure` diagnostics.
async function fetchRoundWithFallback(endpoint, apiKey, body, controller, options = {}) {
    throwIfAborted(controller.signal);
    const adapter = getAdapter(options.protocol);
    const { response, url } = await withReadTimeout(() => fetchChatCompletionWithFallback(endpoint, {
        method: 'POST', headers: adapter.buildHeaders(apiKey),
        body: JSON.stringify(body)
    }, controller), controller);
    throwIfAborted(controller.signal);
    if (!response.ok) {
        const errorBody = await withReadTimeout(() => response.text(), controller);
        // V211-A4: provider error bodies may echo request headers/secrets.
        // Redact the full text before any truncation/storage/event emission.
        const safeErrorBody = redactSecrets(errorBody, [apiKey]);
        const safeUrl = redactSecrets(url, [apiKey]);
        throw errors.classifyHttpError({
            status: response.status, body: errorBody, headers: response.headers,
            url: safeUrl, apiKey
        });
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
