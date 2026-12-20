// v2.3 M3: protocol-aware model discovery (llm/discovery.js).
'use strict';

const discovery = require('../../src/js/main/llm/discovery');

function jsonResponse(body, options = {}) {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    const headers = new Map(Object.entries(options.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    return {
        ok: options.ok !== false,
        status: options.status || 200,
        headers: { get: name => headers.get(String(name).toLowerCase()) ?? null },
        text: async () => text
    };
}

function streamResponse(chunks, options = {}) {
    let index = 0;
    return {
        ok: options.ok !== false,
        status: options.status || 200,
        headers: { get: () => null },
        body: {
            getReader: () => ({
                read: async () => index >= chunks.length ? { done: true } : { done: false, value: chunks[index++] },
                cancel: async () => {},
                releaseLock: () => {}
            })
        }
    };
}

describe('llm/discovery: URL and auth per protocol', () => {
    test('openai-completions: GET {baseURL}/models with Bearer', () => {
        expect(discovery.buildModelListUrls('https://api.example.com/v1')).toEqual([
            'https://api.example.com/v1/models', 'https://api.example.com/models'
        ]);
        expect(discovery.buildModelListUrls('https://api.example.com')).toEqual([
            'https://api.example.com/v1/models', 'https://api.example.com/models'
        ]);
        expect(discovery.buildModelListUrls('https://api.example.com/v1/chat/completions')).toEqual([
            'https://api.example.com/v1/models', 'https://api.example.com/models'
        ]);
        expect(discovery.buildModelListUrls('')).toEqual([]);
        expect(discovery.buildModelListHeaders('sk-1')).toEqual({ Accept: 'application/json', Authorization: 'Bearer sk-1' });
        expect(discovery.buildModelListHeaders('')).toEqual({ Accept: 'application/json' });
    });

    test('discoverProviderModels uses GET + Bearer and sends no key in the URL', async () => {
        const calls = [];
        const fetchImpl = async (url, init) => {
            calls.push({ url, init });
            return jsonResponse({ data: [{ id: 'm1' }] });
        };
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: 'sk-secret', fetchImpl });
        expect(result.ok).toBe(true);
        expect(result.models).toHaveLength(1);
        expect(calls[0].url).toBe('https://api.example.com/v1/models');
        expect(calls[0].init.method).toBe('GET');
        expect(calls[0].init.headers.Authorization).toBe('Bearer sk-secret');
        expect(calls[0].url).not.toContain('sk-secret');
    });
});

describe('llm/discovery: missing credential + response normalization', () => {
    test('missing API key returns {ok:true, models:[], code:"MISSING_CREDENTIAL"} without any request', async () => {
        const fetchImpl = jest.fn();
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: '', fetchImpl });
        expect(result).toEqual({ ok: true, models: [], code: 'MISSING_CREDENTIAL' });
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(discovery.isMissingCredential('Missing apiKey')).toBe(true);
        expect(discovery.isMissingCredential('Unknown provider')).toBe(false);
    });

    test('normalizes {id,name,contextWindow,maxOutputTokens} and keeps raw fields; provider-wide defaults merged', async () => {
        const fetchImpl = async () => jsonResponse({
            default_parameters: { temperature: 0.6 },
            data: [
                { id: 'm1', name: 'Model One', context_length: 131072, top_provider: { max_completion_tokens: 32768 } },
                { id: 'm2', context_window: 8192, max_output_tokens: 4096 },
                { name: 'only-name' },
                { id: '' },
                'not-an-object'
            ]
        });
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: 'sk-1', fetchImpl });
        expect(result.ok).toBe(true);
        expect(result.models.map(m => m.id)).toEqual(['m1', 'm2', 'only-name']);
        expect(result.models[0]).toMatchObject({
            id: 'm1', name: 'Model One', contextWindow: 131072, maxOutputTokens: 32768,
            default_parameters: { temperature: 0.6 }, top_provider: { max_completion_tokens: 32768 }
        });
        expect(result.models[1]).toMatchObject({ id: 'm2', contextWindow: 8192, maxOutputTokens: 4096 });
        expect(result.models[2]).toMatchObject({ id: 'only-name', name: 'only-name' });
        expect(result.models[2]).not.toHaveProperty('contextWindow');
        expect(result.models[2]).not.toHaveProperty('maxOutputTokens');
    });

    test('accepts the models[] and bare-array response shapes', async () => {
        const modelsShape = await discovery.discoverProviderModels({
            endpoint: 'https://api.example.com/v1', apiKey: 'k', fetchImpl: async () => jsonResponse({ models: [{ id: 'a' }] })
        });
        expect(modelsShape.models.map(m => m.id)).toEqual(['a']);
        const arrayShape = await discovery.discoverProviderModels({
            endpoint: 'https://api.example.com/v1', apiKey: 'k', fetchImpl: async () => jsonResponse([{ id: 'b' }])
        });
        expect(arrayShape.models.map(m => m.id)).toEqual(['b']);
    });
});

describe('llm/discovery: 4 MiB response body limit', () => {
    test('content-length over the limit is rejected before reading', async () => {
        const fetchImpl = async () => jsonResponse({ data: [] }, { headers: { 'content-length': String(discovery.MAX_RESPONSE_BYTES + 1) } });
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: 'k', fetchImpl });
        expect(result.ok).toBe(false);
        expect(result.error).toContain('上限');
    });

    test('streamed body over the limit is rejected while reading', async () => {
        const chunk = new Uint8Array(1024 * 1024);
        const fetchImpl = async () => streamResponse([chunk, chunk, chunk, chunk, chunk]);
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: 'k', fetchImpl });
        expect(result.ok).toBe(false);
        expect(result.error).toContain('上限');
    });

    test('streamed body under the limit is parsed', async () => {
        const text = JSON.stringify({ data: [{ id: 'streamed' }] });
        const fetchImpl = async () => streamResponse([new TextEncoder().encode(text)]);
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: 'k', fetchImpl });
        expect(result.ok).toBe(true);
        expect(result.models[0].id).toBe('streamed');
    });

    test('readBoundedBody respects a custom smaller limit', async () => {
        const fetchImpl = async () => jsonResponse({ data: [] }, { headers: { 'content-length': '50' } });
        await expect(discovery.readBoundedBody(await fetchImpl(), 10)).rejects.toThrow('上限');
    });
});

describe('llm/discovery: failure paths and redaction', () => {
    test('HTTP errors are classified and the key is redacted from error text', async () => {
        const fetchImpl = async () => jsonResponse('{"error":{"message":"bad key sk-secret-123"}}', { ok: false, status: 401, headers: { 'x-request-id': 'req-1' } });
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: 'sk-secret-123', fetchImpl });
        expect(result.ok).toBe(false);
        expect(result.code).toBe('AUTH');
        expect(result.status).toBe(401);
        expect(result.requestId).toBe('req-1');
        expect(result.error).not.toContain('sk-secret-123');
    });

    test('timeout returns a structured TIMEOUT failure', async () => {
        const fetchImpl = (url, init) => new Promise((resolve, reject) => {
            init.signal.addEventListener('abort', () => {
                const error = new Error('aborted'); error.name = 'AbortError'; reject(error);
            });
        });
        const result = await discovery.discoverProviderModels({ endpoint: 'https://api.example.com/v1', apiKey: 'k', fetchImpl, timeoutMs: 20 });
        expect(result).toMatchObject({ ok: false, code: 'TIMEOUT' });
    });
});

describe('llm/discovery: testProviderConnection structured result', () => {
    const okResponse = body => ({
        ok: true, status: 200, headers: { get: name => name.toLowerCase() === 'x-request-id' ? 'req-ok' : null },
        text: async () => JSON.stringify(body)
    });

    test('success returns {ok, latencyMs, model, usage, sample}', async () => {
        const result = await discovery.testProviderConnection({
            endpoint: 'https://api.example.com/v1', apiKey: 'k', modelName: 'm1',
            fetchWithFallback: async () => ({ response: okResponse({ model: 'm1', usage: { total_tokens: 3 }, choices: [{ message: { content: 'pong' } }] }), url: 'https://api.example.com/v1/chat/completions' })
        });
        expect(result).toMatchObject({ ok: true, model: 'm1', usage: { total_tokens: 3 }, sample: 'pong', url: 'https://api.example.com/v1/chat/completions' });
        expect(Number.isFinite(result.latencyMs)).toBe(true);
    });

    test('failure returns {ok:false, code, status, requestId, latencyMs, error} redacted', async () => {
        const result = await discovery.testProviderConnection({
            endpoint: 'https://api.example.com/v1', apiKey: 'sk-secret-123', modelName: 'm1',
            fetchWithFallback: async () => ({
                response: {
                    ok: false, status: 401, headers: { get: name => name.toLowerCase() === 'x-request-id' ? 'req-bad' : null },
                    text: async () => 'bad key sk-secret-123'
                },
                url: 'https://api.example.com/v1/chat/completions'
            })
        });
        expect(result).toMatchObject({ ok: false, code: 'AUTH', status: 401, requestId: 'req-bad' });
        expect(result.error).not.toContain('sk-secret-123');
    });

    test('missing endpoint/model/key return structured codes without network', async () => {
        expect(await discovery.testProviderConnection({ endpoint: '', modelName: 'm', apiKey: 'k' })).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
        expect(await discovery.testProviderConnection({ endpoint: 'https://x.invalid', modelName: '', apiKey: 'k' })).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
        expect(await discovery.testProviderConnection({ endpoint: 'https://x.invalid', modelName: 'm', apiKey: '' })).toMatchObject({ ok: false, code: 'MISSING_CREDENTIAL' });
    });
});
