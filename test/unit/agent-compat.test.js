// Provider compatibility: request-body invariants, tool-call parsing and
// normalisation, plus the single Agent event emitter (seq + flush ordering).
const {
    buildRequestBody, normalizeToolCalls, classifyProviderError, assistantToolCallsMessage,
    flattenTranscriptForPlainChat, shouldEchoReasoning, ECHO_REASONING_MODELS,
    isModelToolsUnsupported, recordModelToolsUnsupported, clearModelToolsSupport, listModelSupport
} = require('../../src/js/main/agent/providerCompat');
const { createAgentEmitter } = require('../../src/js/main/agent/events');
const { consumeResponse } = require('../../src/js/main/modelTransport');
const converter = require('../../src/js/messageFormatConverter');

function sseResponse(frames) {
    const text = frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n';
    const bytes = new TextEncoder().encode(text);
    let position = 0;
    return {
        body: {
            getReader: () => ({
                read: async () => {
                    if (position >= bytes.length) return { done: true };
                    const value = bytes.slice(position, position + 23);
                    position += 23;
                    return { done: false, value };
                },
                cancel: async () => {},
                releaseLock: () => {}
            })
        }
    };
}

describe('buildRequestBody', () => {
    const tools = [{ type: 'function', function: { name: 'read_file', description: 'd', parameters: { type: 'object', properties: {} } } }];
    test('never sends stream fields or default output limits, keeps tools and tool_choice', () => {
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
    test('omits tools/tool_choice when there are no tools', () => {
        const body = buildRequestBody({ modelName: 'm', messages: [], tools: [] });
        expect(body).not.toHaveProperty('tools');
        expect(body).not.toHaveProperty('tool_choice');
    });
    test('preserves explicit sampling, thinking and output-token parameter', () => {
        const body = buildRequestBody({
            modelName: 'kimi-k2.6', messages: [], temperature: 0, top_p: 0.5, enableThinking: true,
            max_tokens: 123, maxTokenParameter: 'max_output_tokens', tools,
            // v2.3 M3: thinking comes from model metadata (compat.thinkingFormat),
            // never from a model-name hardcode.
            modelInfo: { id: 'kimi-k2.6', reasoningEfforts: {}, compat: { thinkingFormat: 'deepseek' } }
        });
        expect(body).toMatchObject({ temperature: 0, top_p: 0.5, thinking: { type: 'enabled' }, max_output_tokens: 123 });
        expect(body).not.toHaveProperty('max_tokens');
    });
    test('without model metadata no thinking field is injected for any model name', () => {
        const body = buildRequestBody({
            modelName: 'kimi-k2.6', messages: [], temperature: 0, top_p: 0.5, enableThinking: true,
            max_tokens: 123, maxTokenParameter: 'max_output_tokens', tools
        });
        expect(body).not.toHaveProperty('thinking');
        expect(body).not.toHaveProperty('reasoning_effort');
    });
    test('classifies tool-related provider errors only for 400/422/501', () => {
        expect(classifyProviderError({ status: 400, body: 'tools are not supported' })).toMatchObject({ kind: 'tools-unsupported', toolRelated: true });
        expect(classifyProviderError({ status: 400, body: 'invalid api key' }).toolRelated).toBe(false);
        expect(classifyProviderError({ status: 500, body: 'tool error' }).toolRelated).toBe(false);
    });
    test('classifies tool_choice, structured error and in-band frames; context-length is never tools-unsupported', () => {
        expect(classifyProviderError({ status: 400, body: 'tool_choice is not supported' }))
            .toMatchObject({ kind: 'tool-choice-unsupported', toolRelated: true, toolChoiceRelated: true });
        expect(classifyProviderError({ status: 422, body: JSON.stringify({ error: { code: 'invalid_request_error', param: 'tools', message: 'unsupported' } }) }).toolRelated).toBe(true);
        expect(classifyProviderError({ inBand: true, body: JSON.stringify({ message: 'function calling is not supported' }) }).toolRelated).toBe(true);
        expect(classifyProviderError({ status: 400, body: 'context length exceeded: too many tokens' }).toolRelated).toBe(false);
        expect(classifyProviderError({ status: 400, body: 'maximum context window exceeded' }).kind).toBe('context-length');
        expect(classifyProviderError({ status: 400, body: 'invalid model name' }).toolRelated).toBe(false);
    });
    test('includeToolChoice:false keeps tools but omits tool_choice (tool_choice degradation rung)', () => {
        const body = buildRequestBody({ modelName: 'm', messages: [], tools, includeToolChoice: false });
        expect(body.tools).toEqual(tools);
        expect(body).not.toHaveProperty('tool_choice');
        const noTools = buildRequestBody({ modelName: 'm', messages: [], tools, includeTools: false });
        expect(noTools).not.toHaveProperty('tools');
        expect(noTools).not.toHaveProperty('tool_choice');
    });
});

describe('normalizeToolCalls', () => {
    test('generates ids for missing ids and de-duplicates repeated ids', () => {
        const calls = normalizeToolCalls({ toolCalls: [
            { id: '', name: 'read_file', args: '{"path":"a"}' },
            { id: 'dup', name: 'list_dir', args: '{}' },
            { id: 'dup', name: 'grep', args: '{}' }
        ] }, 2);
        expect(calls.map(call => call.id)).toEqual(['call_2_0', 'dup', 'dup_2']);
        expect(calls[0]).toMatchObject({ name: 'read_file', args: '{"path":"a"}' });
    });
    test('serialises object arguments and legacy function_call, defaults empty args', () => {
        const calls = normalizeToolCalls({ toolCalls: [
            { id: 'a', name: 'read_file', args: { path: 'README.md' } },
            { id: 'b', name: 'list_dir', args: null }
        ] }, 1);
        expect(calls[0].args).toBe('{"path":"README.md"}');
        expect(calls[1].args).toBe('{}');
        const legacy = normalizeToolCalls({ toolCalls: [], function_call: { name: 'read_file', arguments: '{"path":"x"}' } }, 3);
        expect(legacy).toEqual([{ id: 'call_3_0', name: 'read_file', args: '{"path":"x"}' }]);
    });
    test('caps an excessive list for safety', () => {
        const calls = normalizeToolCalls({ toolCalls: Array.from({ length: 80 }, (_, i) => ({ id: 'c' + i, name: 'list_dir', args: '{}' })) }, 1);
        expect(calls).toHaveLength(64);
    });
    test('assistant tool_calls message keeps content and pairs ids', () => {
        const message = assistantToolCallsMessage('note', [{ id: 'c1', name: 'read_file', args: '{}' }]);
        expect(message).toMatchObject({ role: 'assistant', content: 'note' });
        expect(message.tool_calls[0]).toEqual({ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } });
    });
    test('reasoning echo is opt-in per model and assistant tool_calls message can carry reasoning_content', () => {
        expect(shouldEchoReasoning('any-model')).toBe(false);
        expect(assistantToolCallsMessage('note', [{ id: 'c1', name: 'read_file', args: '{}' }])).not.toHaveProperty('reasoning_content');
        const message = assistantToolCallsMessage('note', [{ id: 'c1', name: 'read_file', args: '{}' }], { reasoning: 'why' });
        expect(message.reasoning_content).toBe('why');
        ECHO_REASONING_MODELS.add('echo-model');
        try { expect(shouldEchoReasoning('Echo-Model')).toBe(true); }
        finally { ECHO_REASONING_MODELS.delete('echo-model'); }
    });
    test('flattenTranscriptForPlainChat removes role:tool and tool_calls while preserving the text', () => {
        const flattened = flattenTranscriptForPlainChat([
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'q' },
            { role: 'assistant', content: 'calling', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] },
            { role: 'tool', tool_call_id: 'c1', content: '{"ok":true,"text":"RESULT-TEXT"}' },
            { role: 'assistant', content: 'final', tool_calls: [] }
        ]);
        expect(flattened.some(message => message.role === 'tool')).toBe(false);
        expect(flattened.some(message => Array.isArray(message.tool_calls) && message.tool_calls.length)).toBe(false);
        expect(JSON.stringify(flattened)).toContain('RESULT-TEXT');
        expect(JSON.stringify(flattened)).toContain('read_file');
        expect(flattened.find(message => message.role === 'system').content).toBe('sys');
        expect(flattened.at(-1)).toMatchObject({ role: 'assistant', content: 'final' });
    });
});

describe('agentModelSupport memory', () => {
    function fakeStore(initial = {}) {
        let value = initial;
        return {
            get: key => key === 'agentModelSupport' ? value : undefined,
            set: (key, next) => { if (key === 'agentModelSupport') value = next; },
            read: () => value
        };
    }
    test('records tools-unsupported with endpoint fingerprint; endpoint change invalidates; reset clears', () => {
        const store = fakeStore({});
        expect(isModelToolsUnsupported(store, { providerId: 'p', modelName: 'm', endpoint: 'https://a/v1' })).toBe(false);
        recordModelToolsUnsupported(store, { providerId: 'p', modelName: 'm', endpoint: 'https://a/v1', reason: 'tools-unsupported' });
        expect(isModelToolsUnsupported(store, { providerId: 'p', modelName: 'm', endpoint: 'https://a/v1' })).toBe(true);
        expect(store.read()['p|m']).toMatchObject({ tools: 'unsupported' });
        expect(isModelToolsUnsupported(store, { providerId: 'p', modelName: 'm', endpoint: 'https://b/v1' })).toBe(false);
        expect(listModelSupport(store)[0]).toMatchObject({ providerId: 'p', modelName: 'm', tools: 'unsupported' });
        expect(clearModelToolsSupport(store, { providerId: 'p', modelName: 'm' })).toBe(1);
        expect(isModelToolsUnsupported(store, { providerId: 'p', modelName: 'm', endpoint: 'https://a/v1' })).toBe(false);
    });
    test('clear-all and filtered clear', () => {
        const store = fakeStore({});
        recordModelToolsUnsupported(store, { providerId: 'p1', modelName: 'm1', endpoint: 'https://a' });
        recordModelToolsUnsupported(store, { providerId: 'p2', modelName: 'm2', endpoint: 'https://b' });
        expect(listModelSupport(store)).toHaveLength(2);
        expect(clearModelToolsSupport(store, { providerId: 'p1' })).toBe(1);
        expect(listModelSupport(store).map(entry => entry.providerId)).toEqual(['p2']);
        expect(clearModelToolsSupport(store, { all: true })).toBe(1);
        expect(listModelSupport(store)).toHaveLength(0);
    });
});

describe('messageFormatConverter tool-message pass-through', () => {
    const messages = [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' }
    ];
    test('OpenAI-compatible formats keep role tool / tool_call_id / tool_calls and content:null', () => {
        for (const endpoint of ['https://api.openai.com/v1', 'https://api.deepseek.com/v1']) {
            const out = converter.convertMessageForProvider('p', messages, endpoint);
            expect(out[1]).toMatchObject({ role: 'assistant', content: null });
            expect(out[1].tool_calls[0].id).toBe('c1');
            expect(out[2]).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' });
        }
    });
    test('existing image content-array conversion is unchanged', () => {
        const imageMessages = [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image', source: { media_type: 'image/png', data: 'QUJD' } }] }];
        const out = converter.convertToOpenAIFormat(imageMessages);
        expect(out[0].content[0]).toEqual({ type: 'text', text: 'look' });
        expect(out[0].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD', detail: 'auto' } });
    });
    test('native protocol providers (Claude/Gemini) explicitly reject tool protocol messages', () => {
        expect(() => converter.convertMessageForProvider('p', messages, 'https://api.anthropic.com/v1')).toThrow(/不支持/);
        expect(() => converter.convertMessageForProvider('p', messages, 'https://generativelanguage.googleapis.com/v1')).toThrow(/不支持/);
        expect(converter.messagesHaveToolProtocol(messages)).toBe(true);
        expect(converter.providerSupportsToolMessages('p', 'https://api.openai.com/v1')).toBe(true);
    });
});

describe('prepareMessagesForModel keeps tool-message shape', () => {
    const fs = require('node:fs');
    const pathMod = require('node:path');
    const vm = require('node:vm');
    test('role:tool, tool_call_id and assistant tool_calls survive preparation', () => {
        const sandbox = { console };
        vm.createContext(sandbox);
        vm.runInContext(fs.readFileSync(pathMod.join(__dirname, '../../src/js/messageFormatConverter.js'), 'utf8'), sandbox, { filename: 'messageFormatConverter.js' });
        vm.runInContext(fs.readFileSync(pathMod.join(__dirname, '../../src/js/requests.js'), 'utf8'), sandbox, { filename: 'requests.js' });
        sandbox.getStoredModelCapabilities = () => ({ vision: true });
        const provider = { id: 'p1', endpoint: 'https://api.openai.com/v1' };
        const messages = [
            { role: 'user', content: { content: 'hi' } },
            { role: 'assistant', content: { content: '' }, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
            { role: 'user', content: { content: 'next' } }
        ];
        const out = sandbox.prepareMessagesForModel(messages, provider, 'gpt-x', false);
        expect(out).toHaveLength(4);
        expect(out[1]).toMatchObject({ role: 'assistant', content: null });
        expect(out[1].tool_calls[0].id).toBe('c1');
        expect(out[2]).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' });
        expect(out[3]).toMatchObject({ role: 'user', content: 'next' });
    });
});

describe('agent tool_call parsing in consumeResponse', () => {
    const collect = async response => {
        const controller = new AbortController();
        const chunks = [];
        const result = await consumeResponse(response, (channel, data) => chunks.push({ channel, data }), controller, false, 'm', Date.now(), { agent: true });
        return { result, chunks };
    };

    test('streams arguments split across deltas and handles missing index / new id without index', async () => {
        const { result } = await collect(sseResponse([
            { choices: [{ delta: { content: 'thinking aloud', tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"RE' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ function: { arguments: 'ADME.md"}' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ id: 'call_b', type: 'function', function: { name: 'list_dir', arguments: '{"path":"."}' } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ]));
        expect(result.content).toBe('thinking aloud');
        expect(result.toolCalls).toHaveLength(2);
        expect(result.toolCalls[0]).toMatchObject({ id: 'call_a', name: 'read_file', args: '{"path":"README.md"}' });
        expect(result.toolCalls[1]).toMatchObject({ id: 'call_b', name: 'list_dir', args: '{"path":"."}' });
    });

    test('repeated full tool names are not duplicated and object arguments are serialised', async () => {
        const streamed = await collect(sseResponse([
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_x', type: 'function', function: { name: 'read_file', arguments: '' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'read_file', arguments: '{"path":"a"}' } }] } }] }
        ]));
        expect(streamed.result.toolCalls[0]).toMatchObject({ name: 'read_file', args: '{"path":"a"}' });

        const json = {
            json: async () => ({ choices: [{ message: { content: null, tool_calls: [
                { id: 'obj', type: 'function', function: { name: 'read_file', arguments: { path: 'README.md' } } }
            ] } }] })
        };
        const objectArgs = await collect(json);
        expect(objectArgs.result.toolCalls[0]).toMatchObject({ id: 'obj', name: 'read_file', args: '{"path":"README.md"}' });
    });

    test('legacy function_call responses produce a tool call and unknown types are ignored', async () => {
        const legacy = await collect({
            json: async () => ({ choices: [{ message: { content: null, function_call: { name: 'grep', arguments: '{"pattern":"x"}' } }, finish_reason: 'function_call' }] })
        });
        expect(legacy.result.toolCalls).toHaveLength(1);
        expect(legacy.result.toolCalls[0]).toMatchObject({ name: 'grep', args: '{"pattern":"x"}' });
        expect(legacy.result.finishReason).toBe('function_call');

        const unknownType = await collect(sseResponse([
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'bad', type: 'retrieval', function: { name: 'read_file', arguments: '{}' } }] } }] }
        ]));
        expect(unknownType.result.toolCalls).toHaveLength(0);
    });
});

describe('createAgentEmitter', () => {
    test('assigns increasing seq, flushes pending text before agent events, and routes agent events to agent-event', () => {
        const replies = [];
        const emitter = createAgentEmitter((channel, data) => replies.push({ channel, data }), { chatId: 'c', requestId: 'r', providerId: 'p', modelName: 'm' });
        emitter.setStep(2);
        emitter.emitText('stream-chunk', { content: 'hello ', firstTokenLatency: 7 });
        emitter.emitText('stream-chunk', { content: 'world', firstTokenLatency: 7 });
        expect(replies).toHaveLength(0); // buffered until flush/agent event
        emitter.emit('agent-step-start', { step: 2, maxSteps: 5 });
        expect(replies.map(item => item.channel)).toEqual(['stream-chunk', 'agent-event']);
        expect(replies[0].data).toMatchObject({ content: 'hello world', step: 2, seq: 1, requestId: 'r' });
        expect(replies[1].data).toMatchObject({ type: 'agent-step-start', step: 2, maxSteps: 5, seq: 2 });
        emitter.emit('stream-end', { agentStatus: 'completed' });
        expect(replies[2].channel).toBe('stream-end');
        expect(replies[2].data.seq).toBe(3);
        expect(replies.map(item => item.data.seq)).toEqual([1, 2, 3]);
        emitter.flush();
        expect(replies).toHaveLength(3);
    });
});
