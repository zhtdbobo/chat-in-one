const { resolveStoredProvider } = require('./store');
const { buildSamplingRequestConfig } = require('../modelParameters');
const {
    throwIfAborted,
    createStreamEmitter,
    consumeResponse,
    fetchRoundWithFallback
} = require('./modelTransport');
const { cleanupMcpClients } = require('./mcpClient');

function buildModelRequestConfig(modelName, req = {}) {
    return buildSamplingRequestConfig(modelName, req);
}

function stopStream(event, requestIds) {
    const ids = Array.isArray(requestIds) ? new Set(requestIds) : null;
    const controllers = global.activeStreamControllers || [];
    for (const controller of controllers) {
        if (!ids || ids.has(controller.requestId)) controller.abort();
    }
    global.activeStreamControllers = controllers.filter(c => ids && !ids.has(c.requestId));
    return true;
}

// v2 Phase A1: one-off "direct answer" channel. Same single-round, no-tools,
// no-run behaviour as the old plain chat path, but credentials are resolved
// only by providerId from the saved provider (the Agent rule) and tools/MCP
// are never injected: no tool schemas, no run record, no steps, no approval.
async function handleDirectAnswerRequest(event, requestData = {}) {
    const requestStartedAt = Date.now();
    let firstTokenLatency = null;
    const { modelName, systemPrompt, messages, chatId, requestId,
        enableThinking, temperature, top_p, max_tokens, maxTokenParameter, providerId } = requestData;
    const reply = (channel, data = {}) => event.reply(channel, { chatId, requestId, providerId, modelName, ...data });
    const emitter = createStreamEmitter(reply);
    const controller = new AbortController();
    controller.requestId = requestId;
    controller.mode = 'direct';
    global.activeStreamControllers ||= [];
    global.activeStreamControllers.push(controller);
    try {
        const credentials = resolveStoredProvider(providerId);
        if (credentials.error) throw new Error(credentials.error);
        const { endpoint, apiKey: resolvedApiKey } = credentials;
        throwIfAborted(controller.signal);
        const apiMessages = [{ role: 'system', content: systemPrompt },
            ...(Array.isArray(messages) ? messages : []).map(m => ({ role: m.role, content: m.content }))];
        const outputTokenKey = ['max_tokens', 'max_completion_tokens', 'max_output_tokens'].includes(maxTokenParameter)
            ? maxTokenParameter : 'max_tokens';
        const body = {
            model: modelName, messages: apiMessages,
            ...buildModelRequestConfig(modelName, { temperature, top_p, enableThinking }),
            ...(max_tokens > 0 ? { [outputTokenKey]: max_tokens } : {})
        };
        const response = await fetchRoundWithFallback(endpoint, resolvedApiKey, body, controller);
        reply('stream-start');
        const result = await consumeResponse(response, emitter.emit, controller, enableThinking, modelName, requestStartedAt);
        firstTokenLatency = result.firstTokenLatency;
        emitter.flush();
        throwIfAborted(controller.signal);
        reply('stream-end', {
            usage: result.usage, model: result.model, firstTokenLatency,
            totalDurationMs: Date.now() - requestStartedAt, finishReason: result.finishReason,
            warning: result.warning, time: formatDirectTime(), direct: true
        });
    } catch (error) {
        emitter.flush();
        if (controller.signal.aborted && controller.signal.reason?.name === 'TimeoutError') reply('stream-error', { error: controller.signal.reason.message, totalDurationMs: Date.now() - requestStartedAt });
        else if (controller.signal.aborted || error.name === 'AbortError') reply('stream-end', { cancelled: true, totalDurationMs: Date.now() - requestStartedAt, direct: true });
        else reply('stream-error', { error: error.message, totalDurationMs: Date.now() - requestStartedAt, direct: true });
    } finally {
        global.activeStreamControllers = (global.activeStreamControllers || []).filter(c => c !== controller);
    }
}

function formatDirectTime() {
    const end = new Date();
    return String(end.getMonth() + 1).padStart(2, '0') + '-' + String(end.getDate()).padStart(2, '0') + ' ' +
        String(end.getHours()).padStart(2, '0') + ':' + String(end.getMinutes()).padStart(2, '0');
}

module.exports = { handleDirectAnswerRequest, stopStream, buildModelRequestConfig, cleanupMcpClients };
