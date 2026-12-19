// v2.3 M1: protocol adapter registry + openai-completions adapter.
'use strict';

const registry = require('../../src/js/main/llm/adapters/registry');
const adapter = require('../../src/js/main/llm/adapters/openaiCompletions');
const { buildRequestBody, normalizeToolCalls, outputTokenKeyFor } = require('../../src/js/main/agent/providerCompat');

describe('llm/adapters/registry', () => {
    test('defaults to openai-completions; unknown protocol falls back', () => {
        expect(registry.DEFAULT_PROTOCOL).toBe('openai-completions');
        expect(registry.getAdapter()).toBe(adapter.adapter);
        expect(registry.getAdapter('openai-completions')).toBe(adapter.adapter);
        expect(registry.getAdapter('unknown-proto')).toBe(adapter.adapter);
        expect(registry.hasAdapter('openai-completions')).toBe(true);
        expect(registry.hasAdapter('openai-responses')).toBe(false);
        expect(registry.listProtocols()).toEqual(['openai-completions']);
    });
});

describe('llm/adapters/openaiCompletions: URL construction', () => {
    test('builds candidate URLs for short/full endpoints', () => {
        expect(adapter.buildUrl('')).toEqual([]);
        expect(adapter.buildUrl('https://api.example.com/v1')).toContain('https://api.example.com/v1/chat/completions');
        expect(adapter.buildUrl('https://api.example.com')).toContain('https://api.example.com/v1/chat/completions');
        const full = adapter.buildUrl('https://api.example.com/v1/chat/completions');
        expect(full[0]).toBe('https://api.example.com/v1/chat/completions');
        expect(full).toContain('https://api.example.com/v1/completions');
    });
});

describe('llm/adapters/openaiCompletions: headers/body invariants', () => {
    test('headers: JSON content type + Bearer key', () => {
        expect(adapter.buildHeaders('sk-123')).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer sk-123' });
    });

    test('body: never sends stream/stream_options, no output limit unless asked, tools + tool_choice auto', () => {
        const tools = [{ type: 'function', function: { name: 'read_file', description: 'd', parameters: { type: 'object', properties: {} } } }];
        const body = buildRequestBody({ modelName: 'unknown-model', messages: [{ role: 'user', content: 'hi' }], tools });
        expect(body).not.toHaveProperty('stream');
        expect(body).not.toHaveProperty('stream_options');
        for (const key of ['max_tokens', 'max_completion_tokens', 'max_output_tokens', 'temperature', 'top_p']) {
            expect(body).not.toHaveProperty(key);
        }
        expect(body.tools).toEqual(tools);
        expect(body.tool_choice).toBe('auto');
        expect(body.model).toBe('unknown-model');
    });

    test('body: explicit max_tokens maps through maxTokenParameter; includeTools/includeToolChoice rungs', () => {
        const tools = [{ type: 'function', function: { name: 'read_file', parameters: {} } }];
        expect(buildRequestBody({ modelName: 'm', messages: [], max_tokens: 123, maxTokenParameter: 'max_output_tokens', tools }))
            .toMatchObject({ max_output_tokens: 123, tools, tool_choice: 'auto' });
        const noChoice = buildRequestBody({ modelName: 'm', messages: [], tools, includeToolChoice: false });
        expect(noChoice.tools).toEqual(tools);
        expect(noChoice).not.toHaveProperty('tool_choice');
        const noTools = buildRequestBody({ modelName: 'm', messages: [], tools, includeTools: false });
        expect(noTools).not.toHaveProperty('tools');
        expect(noTools).not.toHaveProperty('tool_choice');
        expect(outputTokenKeyFor('bogus')).toBe('max_tokens');
    });
});

describe('llm/adapters/openaiCompletions: tool-call normalization and usage mapping', () => {
    test('normalizeToolCalls is re-exported by providerCompat and keeps legacy behaviour', () => {
        const a = normalizeToolCalls({ toolCalls: [{ id: '', name: 'read_file', args: '{}' }] }, 1);
        const b = adapter.normalizeToolCalls({ toolCalls: [{ id: '', name: 'read_file', args: '{}' }] }, 1);
        expect(a).toEqual(b);
        const calls = adapter.normalizeToolCalls({ toolCalls: [
            { id: '', name: 'read_file', args: '{"path":"a"}' },
            { id: 'dup', name: 'list_dir', args: '{}' },
            { id: 'dup', name: 'grep', args: '{}' }
        ] }, 2);
        expect(calls.map(c => c.id)).toEqual(['call_2_0', 'dup', 'dup_2']);
        const legacy = adapter.normalizeToolCalls({ toolCalls: [], function_call: { name: 'read_file', arguments: '{"path":"x"}' } }, 3);
        expect(legacy).toEqual([{ id: 'call_3_0', name: 'read_file', args: '{"path":"x"}' }]);
    });

    test('mapUsage maps input/output/total tokens into prompt/completion/total', () => {
        expect(adapter.mapUsage({ input_tokens: 10, output_tokens: 5, totalTokens: 15 }))
            .toMatchObject({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
        expect(adapter.mapUsage(null)).toBeNull();
    });
});

describe('llm/adapters/openaiCompletions: parseResponse', () => {
    const withReadTimeout = (action) => action();
    const throwIfAborted = signal => { if (signal?.aborted) { const e = new Error('已停止生成'); e.name = 'AbortError'; throw e; } };

    test('parses a non-streaming JSON response and emits stream-chunk', async () => {
        const events = [];
        const reply = (channel, data) => events.push({ channel, data });
        const response = { ok: true, json: async () => ({
            model: 'returned-model',
            choices: [{ message: { content: 'plain JSON answer' }, finish_reason: 'stop' }],
            usage: { total_tokens: 12 }
        }) };
        const result = await adapter.parseResponse(response, reply, new AbortController(), false, 'test-model', Date.now(), { withReadTimeout, throwIfAborted });
        expect(result.content).toBe('plain JSON answer');
        expect(result.usage).toEqual({ total_tokens: 12 });
        expect(events.some(e => e.channel === 'stream-chunk' && e.data.content === 'plain JSON answer')).toBe(true);
    });

    test('parses SSE frames, [DONE] marker, usage and fragmented UTF-8', async () => {
        const text = [
            'data: ' + JSON.stringify({ choices: [{ delta: { content: '你' } }] }),
            'data: ' + JSON.stringify({ choices: [{ delta: { content: '好' } }] }),
            'data: ' + JSON.stringify({ choices: [], usage: { total_tokens: 9 } }),
            'data: [DONE]'
        ].join('\n');
        const bytes = new TextEncoder().encode(text);
        let offset = 0;
        const response = { ok: true, body: { getReader: () => ({
            read: async () => {
                if (offset >= bytes.length) return { done: true };
                const value = bytes.slice(offset, offset + 7); offset += 7;
                return { done: false, value };
            },
            cancel: async () => {}, releaseLock: () => {}
        }) } };
        const result = await adapter.parseResponse(response, () => {}, new AbortController(), false, 'm', Date.now(), { withReadTimeout, throwIfAborted });
        expect(result.content).toBe('你好');
        expect(result.usage).toEqual({ total_tokens: 9 });
    });

    test('in-band error frames throw with inBand/body/partial fields; malformed frames get llmCode MALFORMED_RESPONSE', async () => {
        const errorFrame = { ok: true, body: { getReader: () => ({
            read: (() => { let sent = false; return async () => {
                if (sent) return { done: true };
                sent = true;
                return { done: false, value: new TextEncoder().encode('data: ' + JSON.stringify({ error: { message: 'context limit' } }) + '\n\n') };
            }; })(),
            cancel: async () => {}, releaseLock: () => {}
        }) } };
        await expect(adapter.parseResponse(errorFrame, () => {}, new AbortController(), false, 'm', Date.now(), { withReadTimeout, throwIfAborted }))
            .rejects.toMatchObject({ inBand: true, message: expect.stringContaining('context limit') });

        const badFrame = { ok: true, body: { getReader: () => ({
            read: (() => { let sent = false; return async () => {
                if (sent) return { done: true };
                sent = true;
                return { done: false, value: new TextEncoder().encode('data: {not json\n\n') };
            }; })(),
            cancel: async () => {}, releaseLock: () => {}
        }) } };
        await expect(adapter.parseResponse(badFrame, () => {}, new AbortController(), false, 'm', Date.now(), { withReadTimeout, throwIfAborted }))
            .rejects.toMatchObject({ llmCode: 'MALFORMED_RESPONSE' });
    });

    test('agent mode accumulates streamed tool_calls deltas and legacy function_call', async () => {
        const frames = [
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_file', arguments: '{"path":' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'read_file', arguments: '"a.txt"}' } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ].map(f => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n';
        const response = { ok: true, body: { getReader: () => ({
            read: (() => { let sent = false; return async () => {
                if (sent) return { done: true };
                sent = true;
                return { done: false, value: new TextEncoder().encode(frames) };
            }; })(),
            cancel: async () => {}, releaseLock: () => {}
        }) } };
        const result = await adapter.parseResponse(response, () => {}, new AbortController(), false, 'm', Date.now(), { withReadTimeout, throwIfAborted, agent: true });
        expect(result.toolCalls).toEqual([{ id: 'c1', name: 'read_file', args: '{"path":"a.txt"}' }]);
    });
});
