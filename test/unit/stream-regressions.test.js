jest.mock('../../src/js/main/network', () => ({ fetchChatCompletionWithFallback: jest.fn() }));
jest.mock('../../src/js/main/store', () => ({
    resolveStoredProvider: jest.fn(() => ({ endpoint: 'https://test.invalid/v1', apiKey: 'test' }))
}));
const { fetchChatCompletionWithFallback: fetchRound } = require('../../src/js/main/network');
const { handleDirectAnswerRequest, stopStream } = require('../../src/js/main/stream');
const request = { requestId: 'r1', chatId: 'c1', providerId: 'p1', modelName: 'same-model',
    systemPrompt: 'sys', messages: [{ role: 'user', content: 'hi' }],
    stream: false, temperature: 0, top_p: 0.8, max_tokens: 123 };
const jsonResponse = message => ({ url: 'https://test.invalid', response: { ok: true,
    json: async () => ({ choices: [{ message }], usage: { total_tokens: 12 } }) } });
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };

beforeEach(() => {
    jest.clearAllMocks();
    global.activeStreamControllers = [];
});

test('direct answer uses stored credentials, one round, no tools/stream fields and preserves sampling/output limits', async () => {
    fetchRound.mockResolvedValueOnce(jsonResponse({ content: 'final answer' }));
    const event = { reply: jest.fn() };
    await handleDirectAnswerRequest(event, { ...request, mcpServerIds: ['mcp'], tools: [{ type: 'function' }], endpoint: 'https://attacker.invalid/v1', apiKey: 'attacker-key' });
    expect(fetchRound).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetchRound.mock.calls[0];
    expect(endpoint).toBe('https://test.invalid/v1');
    expect(options.headers.Authorization).toBe('Bearer test');
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ temperature: 0, top_p: 0.8, max_tokens: 123 });
    for (const key of ['stream', 'stream_options', 'tools', 'tool_choice']) expect(body).not.toHaveProperty(key);
    expect(event.reply).toHaveBeenCalledWith('stream-chunk', expect.objectContaining({ content: 'final answer' }));
    expect(event.reply).toHaveBeenCalledWith('stream-end', expect.objectContaining({ direct: true, usage: { total_tokens: 12 } }));
    for (const [, data] of event.reply.mock.calls) expect(data).toMatchObject({ requestId: 'r1', providerId: 'p1', chatId: 'c1', modelName: 'same-model' });
    expect(global.activeStreamControllers).toEqual([]);
});

test('stop only aborts the captured IDs and retains a newer request', () => {
    const old = new AbortController(), next = new AbortController();
    old.requestId = 'old'; next.requestId = 'new';
    global.activeStreamControllers = [old, next];
    stopStream(null, ['old']);
    expect(old.signal.aborted).toBe(true);
    expect(next.signal.aborted).toBe(false);
    expect(global.activeStreamControllers).toEqual([next]);
});

test('stop before HTTP headers resolves without stream-start or stale content', async () => {
    fetchRound.mockImplementation(() => new Promise(() => {}));
    const event = { reply: jest.fn() };
    const pending = handleDirectAnswerRequest(event, request);
    await flush(); stopStream(null, ['r1']); await pending;
    expect(event.reply.mock.calls.map(([name]) => name)).toEqual(['stream-end']);
    expect(event.reply).toHaveBeenCalledWith('stream-end', expect.objectContaining({ cancelled: true, direct: true }));
});

test('API failure reports the request identity and never emits successful completion', async () => {
    fetchRound.mockResolvedValue({ url: 'https://test.invalid', response: { ok: false, status: 500, text: async () => 'failed' } });
    const event = { reply: jest.fn() };
    await handleDirectAnswerRequest(event, request);
    expect(event.reply).toHaveBeenCalledWith('stream-error', expect.objectContaining({ requestId: 'r1', providerId: 'p1', error: expect.stringContaining('500') }));
    expect(event.reply).not.toHaveBeenCalledWith('stream-end', expect.anything());
    expect(global.activeStreamControllers).toEqual([]);
});

test('default sampling values stay omitted', async () => {
    fetchRound.mockResolvedValueOnce(jsonResponse({ content: 'done' }));
    const defaults = { ...request };
    delete defaults.temperature; delete defaults.top_p; delete defaults.max_tokens;
    await handleDirectAnswerRequest({ reply: jest.fn() }, defaults);
    const body = JSON.parse(fetchRound.mock.calls[0][1].body);
    for (const key of ['temperature', 'top_p', 'max_tokens', 'n', 'presence_penalty', 'frequency_penalty', 'stream', 'stream_options']) {
        expect(body).not.toHaveProperty(key);
    }
});

test.each(['max_completion_tokens', 'max_output_tokens'])('explicit output limits use %s', async parameter => {
    fetchRound.mockResolvedValueOnce(jsonResponse({ content: 'done' }));
    await handleDirectAnswerRequest({ reply: jest.fn() }, { ...request, max_tokens: 16384, maxTokenParameter: parameter });
    const body = JSON.parse(fetchRound.mock.calls[0][1].body);
    expect(body[parameter]).toBe(16384);
    expect(body).not.toHaveProperty('max_tokens');
});

function stalledSseReader(lines) {
    let index = 0;
    const reader = {
        read: jest.fn(() => index < lines.length ? Promise.resolve({ done: false, value: new TextEncoder().encode(lines[index++]) }) : new Promise(() => {})),
        cancel: jest.fn().mockResolvedValue(), releaseLock: jest.fn()
    };
    return { reader, response: { url: 'https://test.invalid', response: { ok: true, body: { getReader: () => reader } } } };
}

test('DONE terminates a response whose HTTP connection remains open and retains final usage', async () => {
    const { reader, response } = stalledSseReader([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: 'hello' } }] }) + '\n\n',
        'data: ' + JSON.stringify({ choices: [], usage: { total_tokens: 10 } }) + '\n\ndata: [DONE]\n\n'
    ]);
    fetchRound.mockResolvedValue(response);
    const event = { reply: jest.fn() };
    await handleDirectAnswerRequest(event, request);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.cancel).toHaveBeenCalled();
    expect(event.reply).toHaveBeenCalledWith('stream-end', expect.objectContaining({
        usage: { total_tokens: 10 }, totalDurationMs: expect.any(Number), firstTokenLatency: expect.any(Number), direct: true
    }));
});

function fragmentedBody(text) {
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    const reader = {
        read: jest.fn(async () => {
            if (offset >= bytes.length) return { done: true };
            const value = bytes.slice(offset, offset + 3); offset += 3;
            return { done: false, value };
        }),
        cancel: jest.fn().mockResolvedValue(), releaseLock: jest.fn()
    };
    return { url: 'https://test.invalid', response: { ok: true,
        headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } } };
}

test('JSON is detected from fragmented body bytes even when headers and a legacy stream flag disagree', async () => {
    fetchRound.mockResolvedValue(fragmentedBody('\ufeff \n' + JSON.stringify({ model: 'returned-model',
        choices: [{ message: { content: '你好🙂', reasoning_content: '思考' }, finish_reason: 'length' }], usage: { total_tokens: 15 } })));
    const event = { reply: jest.fn() };
    await handleDirectAnswerRequest(event, { ...request, stream: true });
    expect(event.reply).toHaveBeenCalledWith('stream-chunk', expect.objectContaining({ content: '你好🙂', reasoning_content: '思考' }));
    expect(event.reply).toHaveBeenCalledWith('stream-end', expect.objectContaining({
        model: 'returned-model', finishReason: 'length', usage: { total_tokens: 15 }, warning: undefined, direct: true
    }));
    expect(event.reply).not.toHaveBeenCalledWith('stream-error', expect.anything());
});

test('SSE fragmented UTF-8 and a final line without newline are parsed', async () => {
    const bytes = new TextEncoder().encode([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: '你' } }] }),
        'data: ' + JSON.stringify({ choices: [{ delta: { content: '好' } }] }),
        'data: ' + JSON.stringify({ choices: [], usage: { total_tokens: 9 } })
    ].join('\n'));
    let position = 0;
    const response = { url: 'https://test.invalid', response: { ok: true, body: { getReader: () => ({
        read: async () => {
            if (position >= bytes.length) return { done: true };
            const value = bytes.slice(position, position + 7); position += 7;
            return { done: false, value };
        },
        releaseLock: jest.fn()
    }) } } };
    fetchRound.mockResolvedValueOnce(response);
    const event = { reply: jest.fn() };
    await handleDirectAnswerRequest(event, { ...request, stream: true });
    expect(event.reply).toHaveBeenCalledWith('stream-chunk', expect.objectContaining({ content: '你好' }));
    expect(event.reply).toHaveBeenCalledWith('stream-end', expect.objectContaining({ usage: { total_tokens: 9 }, direct: true }));
});

test('a prematurely closed JSON body reports a parsing error and never successful completion', async () => {
    fetchRound.mockResolvedValue(fragmentedBody('{"choices":[{"message":{"content":"partial'));
    const event = { reply: jest.fn() };
    await handleDirectAnswerRequest(event, request);
    expect(event.reply).toHaveBeenCalledWith('stream-error', expect.objectContaining({ error: expect.stringContaining('无法解析的 JSON') }));
    expect(event.reply).not.toHaveBeenCalledWith('stream-end', expect.anything());
});

test('finish_reason length completes after a short grace period even without DONE or EOF', async () => {
    jest.useFakeTimers();
    try {
        const { response } = stalledSseReader(['data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' }, finish_reason: 'length' }] }) + '\n\n']);
        fetchRound.mockResolvedValue(response);
        const event = { reply: jest.fn() };
        const pending = handleDirectAnswerRequest(event, { ...request, stream: true });
        await jest.advanceTimersByTimeAsync(1100); await pending;
        expect(event.reply).toHaveBeenCalledWith('stream-end', expect.objectContaining({ finishReason: 'length', direct: true }));
        expect(event.reply).not.toHaveBeenCalledWith('stream-error', expect.anything());
    } finally { jest.useRealTimers(); }
});

test('idle stream times out as an error while preserving buffered output', async () => {
    jest.useFakeTimers();
    try {
        const { response } = stalledSseReader(['data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' } }] }) + '\n\n']);
        fetchRound.mockResolvedValue(response);
        const event = { reply: jest.fn() };
        const pending = handleDirectAnswerRequest(event, { ...request, stream: true });
        await jest.advanceTimersByTimeAsync(180001); await pending;
        expect(event.reply).toHaveBeenCalledWith('stream-chunk', expect.objectContaining({ content: 'partial' }));
        expect(event.reply).toHaveBeenCalledWith('stream-error', expect.objectContaining({ error: expect.stringContaining('未返回数据') }));
        expect(event.reply).not.toHaveBeenCalledWith('stream-end', expect.objectContaining({ cancelled: true }));
    } finally { jest.useRealTimers(); }
});

test('HTTP 200 SSE error frames are reported instead of silently treated as successful EOF', async () => {
    const { response } = stalledSseReader(['data: ' + JSON.stringify({ error: { message: 'context limit' } }) + '\n\n']);
    fetchRound.mockResolvedValue(response);
    const event = { reply: jest.fn() };
    await handleDirectAnswerRequest(event, { ...request, stream: true });
    expect(event.reply).toHaveBeenCalledWith('stream-error', expect.objectContaining({ error: expect.stringContaining('context limit') }));
});
