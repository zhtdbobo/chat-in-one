// v2.3 M1: unified model-layer error model (llm/errors.js).
'use strict';

const errors = require('../../src/js/main/llm/errors');
const { LlmError, classifyHttpError, classifyGenericError, toLlmError, diagnosticsOf, readRequestId, readRetryAfterMs, parseProviderErrorBody } = errors;

function headers(map) { return { get: name => map[String(name).toLowerCase()] ?? null }; }

describe('llm/errors: LlmError shape', () => {
    test('LlmError carries code + failure and keeps legacy fields readable', () => {
        const err = new LlmError('boom', 'RATE_LIMIT', { status: 429, requestId: 'req-1', providerRetryAfterMs: 1500, retryable: true });
        expect(err).toBeInstanceOf(Error);
        expect(err.name).toBe('LlmError');
        expect(err.code).toBe('RATE_LIMIT');
        expect(err.failure).toMatchObject({ code: 'RATE_LIMIT', message: 'boom', status: 429, requestId: 'req-1', providerRetryAfterMs: 1500, retryable: true });
        expect(err.status).toBe(429);
        expect(err.requestId).toBe('req-1');
        expect(err.retryable).toBe(true);
    });

    test('unknown code normalizes to UNKNOWN; HTTP_<status> style codes are preserved', () => {
        expect(new LlmError('x', 'SOMETHING_ELSE').code).toBe('SOMETHING_ELSE');
        expect(new LlmError('x', '').code).toBe('UNKNOWN');
        expect(new LlmError('x', 'HTTP_418').code).toBe('HTTP_418');
    });

    test('isLlmError recognizes LlmError and plain objects with name+code', () => {
        expect(errors.isLlmError(new LlmError('x', 'AUTH'))).toBe(true);
        expect(errors.isLlmError({ name: 'LlmError', code: 'AUTH' })).toBe(true);
        expect(errors.isLlmError(new Error('x'))).toBe(false);
        expect(errors.isLlmError(null)).toBe(false);
    });
});

describe('llm/errors: HTTP classification', () => {
    test.each([
        [401, '{"error":{"message":"bad key"}}', 'AUTH'],
        [402, '{"error":{"message":"no credit"}}', 'QUOTA'],
        [403, '{"error":{"message":"quota exceeded"}}', 'QUOTA'],
        [403, '{"error":{"message":"forbidden"}}', 'AUTH'],
        [429, '{"error":{"message":"slow down"}}', 'RATE_LIMIT'],
        [500, 'internal error', 'SERVER'],
        [503, 'overloaded', 'SERVER'],
        [400, '{"error":{"message":"context length exceeded"}}', 'CONTEXT_WINDOW_EXCEEDED'],
        [400, '{"error":{"message":"invalid request"}}', 'INVALID_REQUEST'],
        [404, '{"error":{"code":"model_not_found","message":"nope"}}', 'UNKNOWN_MODEL'],
        [408, 'timeout', 'TIMEOUT'],
        [418, 'teapot', 'HTTP_418']
    ])('status %i + %s → %s', (status, body, code) => {
        expect(classifyHttpError({ status, body, url: 'https://x.invalid/v1/chat/completions', apiKey: 'sk-test' }).code).toBe(code);
    });

    test('reads x-request-id / request-id and retry-after-ms / retry-after', () => {
        expect(readRequestId(headers({ 'x-request-id': 'r-123' }))).toBe('r-123');
        expect(readRequestId(headers({ 'request-id': 'r-456' }))).toBe('r-456');
        expect(readRetryAfterMs(headers({ 'retry-after-ms': '750' }))).toBe(750);
        expect(readRetryAfterMs(headers({ 'retry-after': '2' }))).toBe(2000);
        expect(readRetryAfterMs(headers({}))).toBeNull();
        const err = classifyHttpError({
            status: 429, body: '{"error":{"message":"rate limited"}}',
            headers: headers({ 'x-request-id': 'r-9', 'retry-after': '3' }),
            url: 'https://x.invalid/v1', apiKey: 'sk-test'
        });
        expect(err.failure).toMatchObject({ requestId: 'r-9', providerRetryAfterMs: 3000, status: 429 });
    });

    test('parses provider error body fields (code/param/message) and redacts the api key from message/body', () => {
        const err = classifyHttpError({
            status: 400,
            body: JSON.stringify({ error: { code: 'invalid_request_error', param: 'tools', message: 'unsupported: key sk-secret-123' } }),
            url: 'https://x.invalid/v1?key=sk-secret-123', apiKey: 'sk-secret-123'
        });
        expect(err.failure).toMatchObject({ param: 'tools' });
        expect(err.failure.providerMessage).not.toContain('sk-secret-123');
        expect(err.failure.body).not.toContain('sk-secret-123');
        expect(err.failure.url).not.toContain('sk-secret-123');
        expect(err.message).not.toContain('sk-secret-123');
        expect(err.message).toContain('[redacted]');
        expect(parseProviderErrorBody(err.failure.body).message).toBeTruthy();
    });

    test('truncates long provider messages', () => {
        const err = classifyHttpError({ status: 500, body: JSON.stringify({ error: { message: 'x'.repeat(5000) } }), url: 'https://x.invalid', apiKey: 'k' });
        expect(err.failure.providerMessage.length).toBeLessThanOrEqual(errors.MAX_PROVIDER_MESSAGE);
    });
});

describe('llm/errors: generic classification & diagnostics', () => {
    test('classifies timeout/abort/transport/malformed/empty errors', () => {
        const timeout = Object.assign(new Error('idle'), { name: 'TimeoutError' });
        expect(classifyGenericError(timeout).code).toBe('TIMEOUT');
        const abort = Object.assign(new Error('stopped'), { name: 'AbortError' });
        expect(classifyGenericError(abort).code).toBe('ABORTED');
        expect(classifyGenericError(new Error('fetch failed: ECONNRESET')).code).toBe('TRANSPORT');
        expect(classifyGenericError(new Error('服务端返回了无法解析的 JSON 回复。')).code).toBe('MALFORMED_RESPONSE');
        expect(classifyGenericError(new Error('模型返回了空响应')).code).toBe('UNKNOWN');
        expect(classifyGenericError({ status: 400, body: 'bad' }).code).toBe('INVALID_REQUEST');
    });

    test('toLlmError redacts the api key and is idempotent', () => {
        const raw = new Error('API Error: 500 - echo sk-secret-999');
        const converted = toLlmError(raw, { apiKey: 'sk-secret-999' });
        expect(converted).toBeInstanceOf(LlmError);
        expect(converted.message).not.toContain('sk-secret-999');
        expect(converted.failure.message).not.toContain('sk-secret-999');
        expect(toLlmError(converted)).toBe(converted);
    });

    test('diagnosticsOf exposes code/status/requestId/providerId/modelName/endpointHost/attempts/retryable', () => {
        const err = classifyHttpError({
            status: 429, body: '{"error":{"message":"slow"}}',
            headers: headers({ 'x-request-id': 'prov-req-1', 'retry-after-ms': '1200' }),
            url: 'https://api.example.com/v1/chat/completions', apiKey: 'k'
        });
        const diag = diagnosticsOf(err, {
            providerId: 'p1', modelName: 'm1', endpoint: 'https://api.example.com/v1', attempts: 2, retryable: true
        });
        expect(diag).toMatchObject({
            code: 'RATE_LIMIT', status: 429, requestId: 'prov-req-1', providerId: 'p1', modelName: 'm1',
            endpointHost: 'api.example.com', attempts: 2, retryable: true, providerRetryAfterMs: 1200
        });
    });
});

describe('v2.3 security fix V23-3: inBand providerMessage redaction', () => {
    test('classifyGenericError inBand branch redacts providerMessage when apiKey is provided', () => {
        const apiKey = 'sk-inband-echo-123456789';
        const inBand = new Error('服务端错误：invalid key ' + apiKey);
        inBand.inBand = true;
        inBand.status = 200;
        inBand.body = JSON.stringify({ error: { message: 'rejected key: ' + apiKey, code: 'invalid_api_key' } });
        inBand.apiKey = apiKey;
        const converted = classifyGenericError(inBand);
        expect(converted.code).toBe('INVALID_API_KEY');
        expect(converted.failure.providerMessage).not.toContain(apiKey);
        expect(converted.failure.providerMessage).toContain('[redacted]');
    });

    test('toLlmError re-redacts failure.providerMessage for inBand and all classification paths', () => {
        const apiKey = 'sk-re-redact-987654321';
        const inBand = new Error('服务端错误');
        inBand.inBand = true;
        inBand.status = 200;
        inBand.body = JSON.stringify({ error: { message: 'echo ' + apiKey } });
        const converted = toLlmError(inBand, { apiKey });
        expect(converted.failure.providerMessage).not.toContain(apiKey);
        expect(converted.failure.providerMessage).toContain('[redacted]');
        expect(converted.providerMessage).not.toContain(apiKey);

        const fromHttp = new LlmError('boom', 'SERVER', { providerMessage: 'token=' + apiKey });
        const rewritten = toLlmError(fromHttp, { apiKey });
        expect(rewritten.failure.providerMessage).not.toContain(apiKey);
        expect(rewritten.failure.providerMessage).toContain('[redacted]');
    });
});
