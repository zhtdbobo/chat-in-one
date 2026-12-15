// v2.1: migrated from the removed direct-answer entry to direct modelTransport
// regression tests (same transport behaviour coverage).
jest.mock('../../src/js/main/network', () => ({ fetchChatCompletionWithFallback: jest.fn() }));
const { fetchChatCompletionWithFallback: fetchRound } = require('../../src/js/main/network');
const { consumeResponse, fetchRoundWithFallback } = require('../../src/js/main/modelTransport');

function collect() {
    const events = [];
    return { events, reply: (channel, data) => events.push({ channel, data }) };
}

test('consumeResponse parses non-streaming JSON responses', async () => {
    const { events, reply } = collect();
    const response = { ok: true, json: async () => ({
        model: 'returned-model',
        choices: [{ message: { content: 'plain JSON answer' }, finish_reason: 'stop' }],
        usage: { total_tokens: 12 }
    }) };
    const controller = new AbortController();
    const result = await consumeResponse(response, reply, controller, false, 'test-model', Date.now());
    expect(result.content).toBe('plain JSON answer');
    expect(result.usage).toEqual({ total_tokens: 12 });
    expect(events.some(item => item.channel === 'stream-chunk' && item.data.content === 'plain JSON answer')).toBe(true);
});

function stalledSseReader(lines) {
    let index = 0;
    const reader = {
        read: jest.fn(() => index < lines.length ? Promise.resolve({ done: false, value: new TextEncoder().encode(lines[index++]) }) : new Promise(() => {})),
        cancel: jest.fn().mockResolvedValue(), releaseLock: jest.fn()
    };
    return { reader, response: { ok: true, body: { getReader: () => reader } } };
}

test('DONE terminates a response whose HTTP connection remains open and retains final usage', async () => {
    const { reader, response } = stalledSseReader([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: 'hello' } }] }) + '\n\n',
        'data: ' + JSON.stringify({ choices: [], usage: { total_tokens: 10 } }) + '\n\ndata: [DONE]\n\n'
    ]);
    const { events, reply } = collect();
    const controller = new AbortController();
    const result = await consumeResponse(response, reply, controller, false, 'test-model', Date.now());
    expect(result.content).toBe('hello');
    expect(result.usage).toEqual({ total_tokens: 10 });
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.cancel).toHaveBeenCalled();
    expect(events.some(item => item.channel === 'stream-chunk' && item.data.content === 'hello')).toBe(true);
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
    return { ok: true, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } };
}

test('JSON is detected from fragmented body bytes even when headers disagree', async () => {
    const response = fragmentedBody('\ufeff \n' + JSON.stringify({ model: 'returned-model',
        choices: [{ message: { content: '你好🙂', reasoning_content: '思考' }, finish_reason: 'length' }], usage: { total_tokens: 15 } }));
    const { events, reply } = collect();
    const result = await consumeResponse(response, reply, new AbortController(), true, 'test-model', Date.now());
    expect(result.content).toBe('你好🙂');
    expect(result.reasoning).toBe('思考');
    expect(result.model).toBe('returned-model');
    expect(result.finishReason).toBe('length');
    expect(result.usage).toEqual({ total_tokens: 15 });
    expect(events.some(item => item.channel === 'stream-chunk' && item.data.reasoning_content === '思考')).toBe(true);
});

test('SSE fragmented UTF-8 and a final line without newline are parsed', async () => {
    const bytes = new TextEncoder().encode([
        'data: ' + JSON.stringify({ choices: [{ delta: { content: '你' } }] }),
        'data: ' + JSON.stringify({ choices: [{ delta: { content: '好' } }] }),
        'data: ' + JSON.stringify({ choices: [], usage: { total_tokens: 9 } })
    ].join('\n'));
    let position = 0;
    const response = { ok: true, body: { getReader: () => ({
        read: async () => {
            if (position >= bytes.length) return { done: true };
            const value = bytes.slice(position, position + 7); position += 7;
            return { done: false, value };
        },
        releaseLock: jest.fn()
    }) } };
    const result = await consumeResponse(response, collect().reply, new AbortController(), false, 'test-model', Date.now());
    expect(result.content).toBe('你好');
    expect(result.usage).toEqual({ total_tokens: 9 });
});

test('a prematurely closed JSON body reports a parsing error', async () => {
    const response = fragmentedBody('{"choices":[{"message":{"content":"partial');
    await expect(consumeResponse(response, collect().reply, new AbortController(), false, 'test-model', Date.now()))
        .rejects.toThrow(/无法解析的 JSON/);
});

test('finish_reason length completes after a short grace period even without DONE or EOF', async () => {
    jest.useFakeTimers();
    try {
        const { response } = stalledSseReader(['data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' }, finish_reason: 'length' }] }) + '\n\n']);
        const pending = consumeResponse(response, collect().reply, new AbortController(), false, 'test-model', Date.now());
        await jest.advanceTimersByTimeAsync(1100);
        const result = await pending;
        expect(result.finishReason).toBe('length');
        expect(result.content).toBe('partial');
    } finally { jest.useRealTimers(); }
});

test('idle stream aborts with TimeoutError while preserving buffered output', async () => {
    jest.useFakeTimers();
    try {
        const { response } = stalledSseReader(['data: ' + JSON.stringify({ choices: [{ delta: { content: 'partial' } }] }) + '\n\n']);
        const { events, reply } = collect();
        const controller = new AbortController();
        const pending = consumeResponse(response, reply, controller, false, 'test-model', Date.now());
        const guarded = pending.catch(error => error);
        await jest.advanceTimersByTimeAsync(180001);
        const error = await guarded;
        expect(error).toBeTruthy();
        expect(controller.signal.aborted).toBe(true);
        expect(controller.signal.reason?.name).toBe('TimeoutError');
        expect(events.some(item => item.channel === 'stream-chunk' && item.data.content === 'partial')).toBe(true);
    } finally { jest.useRealTimers(); }
});

test('HTTP 200 SSE error frames are reported instead of silently treated as successful EOF', async () => {
    const { response } = stalledSseReader(['data: ' + JSON.stringify({ error: { message: 'context limit' } }) + '\n\n']);
    await expect(consumeResponse(response, collect().reply, new AbortController(), false, 'test-model', Date.now()))
        .rejects.toThrow(/context limit/);
});

test('fetchRoundWithFallback reports API failures with status and URL', async () => {
    fetchRound.mockResolvedValue({ url: 'https://test.invalid/v1', response: { ok: false, status: 500, text: async () => 'failed' } });
    const controller = new AbortController();
    await expect(fetchRoundWithFallback('https://test.invalid/v1', 'key', { model: 'm' }, controller))
        .rejects.toMatchObject({ status: 500, url: 'https://test.invalid/v1', body: 'failed' });
});

test('fetchRoundWithFallback stops promptly when aborted during a pending request', async () => {
    fetchRound.mockImplementation(() => new Promise(() => {}));
    const controller = new AbortController();
    const pending = fetchRoundWithFallback('https://test.invalid/v1', 'key', { model: 'm' }, controller);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});
