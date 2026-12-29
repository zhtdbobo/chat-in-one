'use strict';

const {
    computeRunStats,
    aggregateSessionStats,
    formatDurationZh,
    formatTokenCompact,
    formatTps
} = require('../../src/js/sessionStats');

describe('session stats aggregation and formatting', () => {
    test('computeRunStats sums model/tool durations, TTFT samples, cache tokens and context percent', () => {
        const stats = computeRunStats({
            steps: [
                {
                    modelDurationMs: 4000, firstTokenLatency: 2000,
                    usage: { prompt_tokens: 10000, completion_tokens: 500, total_tokens: 10500, prompt_cache_hit_tokens: 8000 },
                    toolCalls: [{ durationMs: 300 }]
                },
                {
                    modelDurationMs: 2000, firstTokenLatency: 1000,
                    usage: { prompt_tokens: 12000, completion_tokens: 300, total_tokens: 12300, prompt_cache_hit_tokens: 11000 },
                    toolCalls: [{ durationMs: 700 }]
                }
            ],
            usageTotal: { prompt_tokens: 22000, completion_tokens: 800, total_tokens: 22800 },
            contextPercent: 42.4
        });
        expect(stats.modelDurationMs).toBe(6000);
        expect(stats.toolDurationMs).toBe(1000);
        expect(stats.ttftSumMs).toBe(3000);
        expect(stats.ttftCount).toBe(2);
        expect(stats.completionTokens).toBe(800);
        expect(stats.cacheHitTokens).toBe(19000);
        expect(stats.cachePromptTokens).toBe(22000);
        expect(stats.contextPercent).toBe(42);
    });

    test('computeRunStats falls back to totalDurationMs minus tool time when modelDurationMs missing', () => {
        const stats = computeRunStats({
            steps: [{ toolCalls: [{ durationMs: 1500 }] }],
            totalDurationMs: 10000,
            firstTokenLatency: 1200,
            usageTotal: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 }
        });
        expect(stats.modelDurationMs).toBe(8500);
        expect(stats.ttftCount).toBe(1);
        expect(stats.ttftSumMs).toBe(1200);
    });

    test('aggregateSessionStats combines rounds, steps, TPS, cache hit rate and dedupes subagents', () => {
        const agg = aggregateSessionStats([
            { role: 'user', content: 'hi' },
            {
                role: 'assistant',
                agent: {
                    stepCount: 2, toolCallCount: 3,
                    subagents: [{ subagentId: 'sa1' }, { subagentId: 'sa2' }],
                    stats: { modelDurationMs: 10000, toolDurationMs: 2000, ttftSumMs: 3000, ttftCount: 2, completionTokens: 1000, totalTokens: 11000, cacheHitTokens: 9000, cachePromptTokens: 10000, contextPercent: 18 }
                }
            },
            {
                role: 'assistant',
                agent: {
                    stepCount: 1, toolCallCount: 1,
                    subagents: [{ subagentId: 'sa1' }, { subagentId: 'sa3' }],
                    stats: { modelDurationMs: 5000, toolDurationMs: 500, ttftSumMs: 1000, ttftCount: 1, completionTokens: 500, totalTokens: 8000, cacheHitTokens: 0, cachePromptTokens: 0, contextPercent: 25 }
                }
            }
        ]);
        expect(agg.rounds).toBe(2);
        expect(agg.steps).toBe(3);
        expect(agg.toolCalls).toBe(4);
        expect(agg.modelDurationMs).toBe(15000);
        expect(agg.toolDurationMs).toBe(2500);
        expect(agg.ttftAvgMs).toBe(Math.round(4000 / 3));
        expect(agg.tps).toBe(100); // 1500 tokens / 15s
        expect(agg.totalTokens).toBe(19000);
        expect(agg.cacheHitRate).toBe(90);
        expect(agg.contextPercent).toBe(25);
        expect(agg.subagentCount).toBe(3);
    });

    test('formatters render DSH-like strings', () => {
        expect(formatDurationZh(3870000)).toBe('64分30秒');
        expect(formatDurationZh(6100)).toBe('6.1秒');
        expect(formatTokenCompact(147000000)).toBe('147M');
        expect(formatTps(206)).toBe('206 tok/s');
        expect(formatTps(null)).toBe('-- tok/s');
    });
});
