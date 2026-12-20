// v2.1: the legacy direct-answer channel is removed; stream.js only keeps
// shared stream control and compatibility exports.
jest.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
    Client: jest.fn().mockImplementation(() => ({
        connect: jest.fn().mockResolvedValue(),
        listTools: jest.fn().mockResolvedValue({ tools: [] }),
        callTool: jest.fn().mockResolvedValue({ content: 'Tool result' })
    }))
}));
jest.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
    StdioClientTransport: jest.fn().mockImplementation(() => ({ close: jest.fn().mockResolvedValue() }))
}));

const { buildModelRequestConfig, stopStream } = require('../../src/js/main/stream');

describe('Stream Module', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        global.activeStreamControllers = [];
    });

    describe('buildModelRequestConfig', () => {
        test('omits sampling parameters when using server defaults', () => {
            expect(buildModelRequestConfig('unknown-model')).toEqual({});
        });
        // v2.3 M3: the kimi-k2.6 thinking hardcode is removed; reasoning fields
        // are built by the protocol adapter from model metadata, so the shared
        // sampling helper never injects thinking for any model name.
        test.each(['kimi-k2.6', 'kimi-k2-thinking-v1', 'kimi-k2-v1', 'moonshot-v1'])('%s uses server sampling defaults', model => {
            expect(buildModelRequestConfig(model)).toEqual({});
        });
        test('preserves explicit temperature and top_p values', () => {
            expect(buildModelRequestConfig('unknown-model', { temperature: 0.5, top_p: 0.8 })).toEqual({ temperature: 0.5, top_p: 0.8 });
        });
        test('disabled thinking does not send a thinking parameter', () => {
            expect(buildModelRequestConfig('kimi-k2.6', { enableThinking: false })).toEqual({});
            expect(buildModelRequestConfig('kimi-k2.6', { enableThinking: true })).toEqual({});
        });
    });

    describe('stopStream', () => {
        test('should clear active stream controllers', () => {
            const mockAbort1 = jest.fn();
            const mockAbort2 = jest.fn();
            global.activeStreamControllers = [
                { abort: mockAbort1 },
                { abort: mockAbort2 }
            ];
            const result = stopStream();
            expect(global.activeStreamControllers).toEqual([]);
            expect(mockAbort1).toHaveBeenCalled();
            expect(mockAbort2).toHaveBeenCalled();
            expect(result).toBe(true);
        });

        test('should handle null active stream controllers', () => {
            global.activeStreamControllers = null;
            expect(stopStream()).toBe(true);
        });

        test('should handle empty active stream controllers', () => {
            global.activeStreamControllers = [];
            expect(stopStream()).toBe(true);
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
    });
});
