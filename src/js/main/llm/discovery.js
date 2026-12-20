// v2.3 M3: protocol-aware model discovery + connection test.
// URL and auth are derived from the provider protocol; the response body is
// bounded (4 MiB) before parsing; models are normalized to
// {id, name, contextWindow?, maxOutputTokens?} while keeping the raw server
// fields (defaults/limits/supported parameters) the settings UI already uses.
// Candidates are never persisted here and the API key is never logged.
'use strict';

const { redactSecrets } = require('./providerSchema');
const llmErrors = require('./errors');

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 12000;

function baseUrlOf(endpoint) {
    return String(endpoint || '').trim()
        .replace(/\/(chat\/completions|completions|complete)\/?$/i, '')
        .replace(/\/+$/, '');
}

// Builds candidate model-list URLs for the protocol.
// openai-completions: GET {baseURL}/models with Bearer auth.
function buildModelListUrls(endpoint, protocol = 'openai-completions') {
    const base = baseUrlOf(endpoint);
    if (!base) return [];
    const candidates = [];
    if (/\/v\d+$/i.test(base)) {
        candidates.push(base + '/models');
        candidates.push(base.replace(/\/v\d+$/i, '') + '/models');
    } else {
        candidates.push(base + '/v1/models');
        candidates.push(base + '/models');
    }
    return Array.from(new Set(candidates));
}

function buildModelListHeaders(apiKey, protocol = 'openai-completions') {
    const headers = { Accept: 'application/json' };
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    return headers;
}

// Reads a response body up to maxBytes: checks content-length first, then
// accumulates chunks. Never buffers more than maxBytes + 1 bytes.
async function readBoundedBody(response, maxBytes = MAX_RESPONSE_BYTES) {
    const declared = Number(response?.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
        const error = new Error('响应体超过 ' + maxBytes + ' 字节上限');
        error.code = 'DISCOVERY_FAILED';
        throw error;
    }
    if (!response?.body || typeof response.body.getReader !== 'function') {
        // Minimal/mocked responses may only implement json().
        const text = typeof response.text === 'function'
            ? await response.text()
            : (typeof response.json === 'function' ? JSON.stringify(await response.json()) : '');
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
            const error = new Error('响应体超过 ' + maxBytes + ' 字节上限');
            error.code = 'DISCOVERY_FAILED';
            throw error;
        }
        return text;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
            total += chunk.byteLength;
            if (total > maxBytes) {
                const error = new Error('响应体超过 ' + maxBytes + ' 字节上限');
                error.code = 'DISCOVERY_FAILED';
                throw error;
            }
            chunks.push(Buffer.from(chunk));
        }
    } finally {
        try { void reader.cancel?.().catch(() => {}); } catch (_) { /* ignore */ }
        try { reader.releaseLock?.(); } catch (_) { /* ignore */ }
    }
    return Buffer.concat(chunks).toString('utf8');
}

function positiveInt(value) {
    const number = typeof value === 'string' && value.trim() ? Number(value) : value;
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : undefined;
}

// Normalizes one discovered model. The raw entry is kept (settings.js merges
// default_parameters/supported_parameters/top_provider into the directory), and
// canonical {id, name, contextWindow, maxOutputTokens} fields are added.
function normalizeDiscoveredModel(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || raw.name || raw.model || '').trim();
    if (!id) return null;
    const name = String(raw.name || raw.display_name || raw.displayName || id).trim() || id;
    const contextWindow = positiveInt(raw.contextWindow ?? raw.context_window ?? raw.context_length
        ?? raw.contextLength ?? raw.max_context_tokens ?? raw.maxContextTokens ?? raw.max_input_tokens
        ?? raw.maxInputTokens ?? raw.top_provider?.context_length);
    const maxOutputTokens = positiveInt(raw.maxOutputTokens ?? raw.max_output_tokens ?? raw.max_completion_tokens
        ?? raw.maxCompletionTokens ?? raw.top_provider?.max_completion_tokens ?? raw.limits?.max_output_tokens);
    return {
        ...raw,
        id,
        name,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {})
    };
}

// Extracts the model list from the common response shapes (data / models /
// bare array). Provider-wide defaults published next to the list are merged
// into each model entry, exactly like the previous IPC handler did.
function extractDiscoveredModels(data) {
    let models = [];
    if (data && Array.isArray(data.data)) models = data.data;
    else if (Array.isArray(data)) models = data;
    else if (data && Array.isArray(data.models)) models = data.models;
    const common = Object.fromEntries(['default_parameters', 'parameter_defaults', 'defaults', 'parameter_limits', 'supported_parameters']
        .filter(key => data && typeof data === 'object' && data[key] !== undefined)
        .map(key => [key, data[key]]));
    if (Object.keys(common).length) {
        models = models.map(model => model && typeof model === 'object' ? { ...common, ...model } : model);
    }
    return models.map(normalizeDiscoveredModel).filter(Boolean);
}

function isMissingCredential(error) {
    const text = String(error || '');
    return /missing\s*api\s*key|missing\s*credential|缺少\s*api\s*key|未配置\s*api\s*key/i.test(text);
}

// Discovers the model list for a provider.
// Returns { ok:true, models, code?:'MISSING_CREDENTIAL' } or
// { ok:false, error, code, status? }. Missing credentials are not an error:
// the caller shows a hint instead of a failed request.
async function discoverProviderModels(options = {}) {
    const protocol = options.protocol || 'openai-completions';
    const endpoint = String(options.endpoint || '').trim();
    const apiKey = String(options.apiKey || '');
    const fetchImpl = options.fetchImpl || fetch;
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_RESPONSE_BYTES;
    const urls = buildModelListUrls(endpoint, protocol);
    if (!urls.length) return { ok: false, code: 'DISCOVERY_FAILED', error: 'Missing endpoint' };
    if (!apiKey) return { ok: true, models: [], code: 'MISSING_CREDENTIAL' };

    const controller = options.controller || new AbortController();
    const timer = options.controller ? null : setTimeout(() => controller.abort(), timeoutMs);
    let lastError = null;
    try {
        for (const url of urls) {
            try {
                const response = await fetchImpl(url, {
                    method: 'GET',
                    headers: buildModelListHeaders(apiKey, protocol),
                    signal: controller.signal
                });
                if (!response.ok) {
                    lastError = {
                        status: response.status,
                        requestId: llmErrors.readRequestId(response.headers),
                        error: 'HTTP ' + response.status + ' @ ' + redactSecrets(url, [apiKey])
                    };
                    continue;
                }
                const text = await readBoundedBody(response, maxBytes);
                let data;
                try { data = JSON.parse(text); }
                catch (_) {
                    lastError = { status: response.status, error: '响应不是有效的 JSON' };
                    continue;
                }
                const models = extractDiscoveredModels(data);
                return {
                    ok: true,
                    models,
                    ...(response.status ? { status: response.status } : {}),
                    ...(llmErrors.readRequestId(response.headers) ? { requestId: llmErrors.readRequestId(response.headers) } : {})
                };
            } catch (error) {
                if (error?.name === 'AbortError') {
                    lastError = { code: 'TIMEOUT', error: 'Timeout after ' + timeoutMs + 'ms' };
                    break;
                }
                lastError = { code: error?.code === 'DISCOVERY_FAILED' ? 'DISCOVERY_FAILED' : 'TRANSPORT', error: error?.message || String(error) };
            }
        }
        const message = redactSecrets(lastError?.error || 'Failed to fetch models', [apiKey]).slice(0, 500);
        return {
            ok: false,
            code: lastError?.code || (lastError?.status ? llmErrors.classifyHttpStatus(lastError.status, lastError.error) : 'DISCOVERY_FAILED'),
            ...(lastError?.status ? { status: lastError.status } : {}),
            ...(lastError?.requestId ? { requestId: lastError.requestId } : {}),
            error: message
        };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// Structured connection test: POST one tiny chat-completions request through
// the caller-provided transport (so tests can mock it). Returns
// { ok, code?, status?, requestId?, latencyMs, model, usage?, sample?, url?, error? }.
async function testProviderConnection(options = {}) {
    const { endpoint, apiKey, modelName } = options;
    const redactKeys = Array.isArray(options.redactKeys) && options.redactKeys.length
        ? options.redactKeys.filter(Boolean) : (apiKey ? [apiKey] : []);
    const fetchWithFallback = options.fetchWithFallback;
    if (!endpoint) return { ok: false, code: 'INVALID_REQUEST', error: 'Missing endpoint' };
    if (!modelName) return { ok: false, code: 'INVALID_REQUEST', error: 'Missing modelName' };
    if (!apiKey) return { ok: false, code: 'MISSING_CREDENTIAL', error: 'Missing apiKey' };
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const start = Date.now();
    try {
        const { response: resp, url: usedUrl } = await fetchWithFallback(
            endpoint,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
                body: JSON.stringify({
                    model: modelName, stream: false, temperature: 0, max_tokens: 1,
                    messages: [{ role: 'user', content: 'ping' }]
                })
            },
            controller
        );
        const latencyMs = Date.now() - start;
        const text = await resp.text();
        const requestId = llmErrors.readRequestId(resp.headers);
        if (!resp.ok) {
            return {
                ok: false,
                code: llmErrors.classifyHttpStatus(resp.status, text),
                status: resp.status,
                ...(requestId ? { requestId } : {}),
                latencyMs,
                error: redactSecrets(text || ('HTTP ' + resp.status), redactKeys).slice(0, 500),
                url: usedUrl
            };
        }
        let json = null;
        try { json = JSON.parse(text); } catch (_) { /* keep null */ }
        const usedModel = json?.model || modelName;
        const usage = json?.usage || null;
        const content = json?.choices?.[0]?.message?.content || json?.choices?.[0]?.delta?.content || '';
        return {
            ok: true,
            latencyMs,
            model: usedModel,
            usage,
            sample: content ? String(content).slice(0, 200) : '',
            url: usedUrl
        };
    } catch (err) {
        const latencyMs = Date.now() - start;
        const aborted = err?.name === 'AbortError';
        const code = aborted ? 'TIMEOUT' : (err?.code && /^[A-Z][A-Z0-9_]*$/.test(err.code) ? err.code : 'TRANSPORT');
        return {
            ok: false,
            code,
            latencyMs,
            error: aborted ? 'Timeout after ' + timeoutMs + 'ms' : redactSecrets(err?.message || String(err), redactKeys).slice(0, 500)
        };
    } finally {
        clearTimeout(timer);
    }
}

module.exports = {
    MAX_RESPONSE_BYTES,
    DEFAULT_TIMEOUT_MS,
    baseUrlOf,
    buildModelListUrls,
    buildModelListHeaders,
    readBoundedBody,
    normalizeDiscoveredModel,
    extractDiscoveredModels,
    isMissingCredential,
    discoverProviderModels,
    testProviderConnection
};
