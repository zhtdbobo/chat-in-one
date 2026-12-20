// v2.3 M1: unified model-layer error model.
// LlmError carries a stable `code` plus a bounded, redacted `failure` object
// shared by the agent loop, run records and the renderer diagnostics.
'use strict';

const { redactSecrets } = require('./providerSchema');

const ERROR_CODES = Object.freeze([
    'AUTH', 'QUOTA', 'RATE_LIMIT', 'INVALID_REQUEST', 'SERVER', 'CONTEXT_WINDOW_EXCEEDED',
    'EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE', 'STREAM_CLOSED', 'TIMEOUT',
    'TRANSPORT', 'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'UNKNOWN_MODEL', 'UNSUPPORTED_OPTION',
    'UNSUPPORTED_REASONING_EFFORT', 'UNSUPPORTED_CONTENT', 'CONTENT_REFUSED', 'DISCOVERY_FAILED',
    'DISCOVERY_UNSUPPORTED', 'ABORTED', 'UNKNOWN'
]);
const ERROR_CODE_SET = new Set(ERROR_CODES);
const MAX_PROVIDER_MESSAGE = 1000;
const MAX_BODY = 4000;

class LlmError extends Error {
    constructor(message, code = 'UNKNOWN', failure = {}) {
        const normalizedCode = normalizeCode(code);
        super(String(message == null ? '' : message));
        this.name = 'LlmError';
        this.code = normalizedCode;
        const safeFailure = failure && typeof failure === 'object' ? failure : {};
        this.failure = {
            ...safeFailure,
            code: normalizedCode,
            message: String(message == null ? '' : message)
        };
        // Keep the legacy error shape readable for the M4 degradation ladder
        // (classifyProviderError reads status/body/inBand/errorCode/errorParam)
        // and for existing tests that assert status/url/body on the error.
        for (const key of ['status', 'body', 'url', 'inBand', 'errorCode', 'errorParam', 'requestId', 'providerRetryAfterMs', 'param', 'providerMessage', 'retryable', 'attempts']) {
            if (safeFailure[key] !== undefined) this[key] = safeFailure[key];
        }
        if (safeFailure.cause !== undefined) this.cause = safeFailure.cause;
    }
}

function normalizeCode(code) {
    if (typeof code === 'string' && code) {
        if (ERROR_CODE_SET.has(code)) return code;
        if (/^HTTP_\d{3}$/.test(code)) return code;
        if (/^[A-Z][A-Z0-9_]*$/.test(code) && code.length <= 64) return code;
    }
    return 'UNKNOWN';
}

function isLlmError(error) {
    return !!error && (error instanceof LlmError || (error.name === 'LlmError' && typeof error.code === 'string'));
}

function headerValue(headers, name) {
    if (!headers) return '';
    try {
        if (typeof headers.get === 'function') {
            const value = headers.get(name);
            if (value != null) return String(value);
        }
    } catch (_) { /* ignore */ }
    const lower = name.toLowerCase();
    for (const key of Object.keys(headers || {})) {
        if (String(key).toLowerCase() === lower) return String(headers[key]);
    }
    return '';
}

function readRequestId(headers) {
    return (headerValue(headers, 'x-request-id') || headerValue(headers, 'request-id')).trim().slice(0, 200);
}

function readRetryAfterMs(headers) {
    const ms = headerValue(headers, 'retry-after-ms');
    if (ms) {
        const value = Number(ms);
        if (Number.isFinite(value) && value >= 0) return Math.min(Math.floor(value), 600000);
    }
    const after = headerValue(headers, 'retry-after');
    if (after) {
        const seconds = Number(after);
        if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.floor(seconds * 1000), 600000);
        const date = Date.parse(after);
        if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), 600000);
    }
    return null;
}

function parseProviderErrorBody(body) {
    let parsed = null;
    if (body && typeof body === 'object') parsed = body;
    else if (typeof body === 'string' && body.trim()) {
        try { parsed = JSON.parse(body); } catch (_) { parsed = null; }
    }
    const info = parsed && typeof parsed === 'object'
        ? (parsed.error && typeof parsed.error === 'object' ? parsed.error : parsed)
        : null;
    if (!info || typeof info !== 'object') return { code: '', type: '', param: '', message: '' };
    return {
        code: info.code != null ? String(info.code).slice(0, 120) : '',
        type: info.type != null ? String(info.type).slice(0, 120) : '',
        param: info.param != null ? String(info.param).slice(0, 200) : '',
        message: typeof info.message === 'string' ? info.message : (typeof parsed.error === 'string' ? parsed.error : '')
    };
}

function classifyHttpStatus(status, bodyText, info = null) {
    const parsed = info || parseProviderErrorBody(bodyText);
    const text = String(bodyText || '') + '\n' + parsed.code + ' ' + parsed.type + ' ' + parsed.message;
    const numeric = Number(status) || 0;
    if (numeric === 401) return 'AUTH';
    if (numeric === 402) return 'QUOTA';
    if (numeric === 403) return /quota|billing|insufficient|余额|额度|欠费/i.test(text) ? 'QUOTA' : 'AUTH';
    if (numeric === 408) return 'TIMEOUT';
    if (numeric === 429) return 'RATE_LIMIT';
    if (numeric >= 500 && numeric <= 599) return 'SERVER';
    if (/insufficient_quota|quota_exceeded|billing_hard_limit/i.test(text)) return 'QUOTA';
    if (/rate_limit|too many requests/i.test(text)) return 'RATE_LIMIT';
    if (/context[ _-]?(length|window|limit)|maximum context|too many tokens|token limit|上下文(长度|窗口)?|超出.{0,4}(长度|上限)/i.test(text)) {
        return 'CONTEXT_WINDOW_EXCEEDED';
    }
    if (/invalid_api_key|authentication|unauthori[sz]ed/i.test(text) && numeric >= 400) return 'AUTH';
    if (/model_not_found|unknown model|does not exist/i.test(text) && numeric === 404) return 'UNKNOWN_MODEL';
    if (numeric === 400 || numeric === 404 || numeric === 409 || numeric === 413 || numeric === 422) return 'INVALID_REQUEST';
    return numeric ? ('HTTP_' + numeric) : 'UNKNOWN';
}

function classifyHttpError(options = {}) {
    const status = Number(options.status) || 0;
    const rawBody = options.body == null ? '' : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    const safeBody = redactSecrets(rawBody, options.apiKey ? [options.apiKey] : []).slice(0, MAX_BODY);
    const safeUrl = redactSecrets(String(options.url || ''), options.apiKey ? [options.apiKey] : []);
    const info = parseProviderErrorBody(options.body);
    const code = classifyHttpStatus(status, rawBody, info);
    const message = 'API Error: ' + status + ' - ' + safeBody + (safeUrl ? ' (' + safeUrl + ')' : '');
    const failure = {
        status,
        body: safeBody,
        url: safeUrl,
        requestId: readRequestId(options.headers),
        providerRetryAfterMs: readRetryAfterMs(options.headers),
        param: info.param || '',
        providerMessage: redactSecrets(info.message, options.apiKey ? [options.apiKey] : []).slice(0, MAX_PROVIDER_MESSAGE)
    };
    return new LlmError(message, code, failure);
}

function classifyGenericError(error) {
    if (isLlmError(error)) return error;
    if (!error || typeof error !== 'object') {
        return new LlmError(String(error == null ? '未知错误' : error), 'UNKNOWN', {});
    }
    const name = String(error.name || '');
    const message = String(error.message || error);
    if (name === 'TimeoutError') return new LlmError(message, 'TIMEOUT', {});
    if (name === 'AbortError') return new LlmError(message, 'ABORTED', {});
    if (error.llmCode) return new LlmError(message, error.llmCode, {
        status: error.status,
        body: typeof error.body === 'string' ? error.body : undefined,
        inBand: error.inBand === true,
        errorCode: error.errorCode,
        errorParam: error.errorParam
    });
    if (error.inBand) {
        const info = parseProviderErrorBody(error.body);
        const code = error.status && error.status >= 400
            ? classifyHttpStatus(error.status, error.body, info)
            : (info.code ? normalizeCode(String(info.code).toUpperCase()) : 'INVALID_REQUEST');
        // V23-3: providerMessage can echo credentials from the 200 response
        // body (e.g. an error detail containing Authorization) — redact here
        // when the caller supplied the apiKey context.
        const providerMessage = redactSecrets(
            info.message || '',
            error.apiKey ? [error.apiKey] : []
        ).slice(0, MAX_PROVIDER_MESSAGE);
        return new LlmError(message, code, {
            status: error.status,
            body: typeof error.body === 'string' ? error.body : undefined,
            inBand: true,
            errorCode: error.errorCode,
            errorParam: error.errorParam,
            param: error.errorParam || info.param || '',
            providerMessage
        });
    }
    if (error.status) {
        return classifyHttpError({
            status: error.status,
            body: error.body != null ? error.body : message,
            headers: error.headers,
            url: error.url,
            apiKey: error.apiKey
        });
    }
    if (/无法解析的回复片段|无法解析的 JSON/.test(message)) {
        return new LlmError(message, 'MALFORMED_RESPONSE', {});
    }
    if (/fetch failed|network|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|terminated|aborted the connection/i.test(message + ' ' + String(error.code || ''))) {
        return new LlmError(message, 'TRANSPORT', {});
    }
    return new LlmError(message, 'UNKNOWN', {});
}

function toLlmError(error, options = {}) {
    const converted = classifyGenericError(error);
    if (options.apiKey) {
        const redacted = redactSecrets(converted.message, [options.apiKey]);
        if (redacted !== converted.message) {
            converted.message = redacted;
            converted.failure.message = redacted;
        }
        // V23-3: also cover failure.providerMessage for every classification
        // path (inBand was the one that used to bypass redaction).
        const failure = converted.failure || {};
        if (typeof failure.providerMessage === 'string' && failure.providerMessage) {
            const redactedProviderMessage = redactSecrets(failure.providerMessage, [options.apiKey]);
            if (redactedProviderMessage !== failure.providerMessage) {
                converted.failure.providerMessage = redactedProviderMessage;
                converted.providerMessage = redactedProviderMessage;
            }
        }
    }
    return converted;
}

function endpointHostOf(endpoint) {
    try { return new URL(String(endpoint || '')).host; } catch (_) { return ''; }
}

// Diagnostics shown by stream-error and stored in the run-end record.
function diagnosticsOf(error, options = {}) {
    const llmError = toLlmError(error, { apiKey: options.apiKey });
    const failure = llmError.failure || {};
    return {
        code: llmError.code,
        status: Number(failure.status) || 0,
        requestId: failure.requestId || '',
        providerId: String(options.providerId || ''),
        modelName: String(options.modelName || ''),
        endpointHost: endpointHostOf(options.endpoint),
        attempts: Number(options.attempts) || 0,
        retryable: options.retryable != null ? !!options.retryable : (failure.retryable === true),
        ...(failure.param ? { param: failure.param } : {}),
        ...(failure.providerMessage ? { providerMessage: failure.providerMessage } : {}),
        ...(failure.providerRetryAfterMs != null ? { providerRetryAfterMs: failure.providerRetryAfterMs } : {})
    };
}

module.exports = {
    ERROR_CODES,
    ERROR_CODE_SET,
    MAX_PROVIDER_MESSAGE,
    LlmError,
    isLlmError,
    normalizeCode,
    headerValue,
    readRequestId,
    readRetryAfterMs,
    parseProviderErrorBody,
    classifyHttpStatus,
    classifyHttpError,
    classifyGenericError,
    toLlmError,
    endpointHostOf,
    diagnosticsOf
};
