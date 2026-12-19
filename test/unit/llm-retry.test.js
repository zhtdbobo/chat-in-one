// v2.3 M1: step-level retry policy (llm/retry.js).
'use strict';

const retry = require('../../src/js/main/llm/retry');
const { LlmError } = require('../../src/js/main/llm/errors');

describe('llm/retry: retryable codes and visibility guard', () => {
    test.each(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED'])('%s is retryable', code => {
        expect(retry.isRetryableError(new LlmError('x', code))).toBe(true);
    });

    test.each(['AUTH', 'QUOTA', 'INVALID_REQUEST', 'CONTEXT_WINDOW_EXCEEDED', 'ABORTED', 'MALFORMED_RESPONSE', 'UNKNOWN'])('%s is not retryable', code => {
        expect(retry.isRetryableError(new LlmError('x', code))).toBe(false);
    });

    test('AbortError and retryable:false are never retried', () => {
        const abort = Object.assign(new Error('stopped'), { name: 'AbortError' });
        expect(retry.isRetryableError(abort)).toBe(false);
        const flagged = new LlmError('x', 'SERVER', { retryable: false });
        expect(retry.isRetryableError(flagged)).toBe(false);
    });

    test('shouldRetry blocks after visible output, after the retry limit, at the step budget, or when aborted', () => {
        const error = new LlmError('x', 'SERVER');
        expect(retry.shouldRetry({ error, attempt: 1, retryMax: 2 })).toMatchObject({ retry: true, code: 'SERVER' });
        expect(retry.shouldRetry({ error, attempt: 1, retryMax: 2, visibleOutput: true })).toMatchObject({ retry: false, reason: 'visible_output' });
        expect(retry.shouldRetry({ error, attempt: 3, retryMax: 2 })).toMatchObject({ retry: false, reason: 'retry_limit' });
        expect(retry.shouldRetry({ error, attempt: 1, retryMax: 2, attemptsUsed: 5 })).toMatchObject({ retry: false, reason: 'step_attempt_limit' });
        const controller = new AbortController(); controller.abort();
        expect(retry.shouldRetry({ error, attempt: 1, retryMax: 2, signal: controller.signal })).toMatchObject({ retry: false, reason: 'aborted' });
        expect(retry.shouldRetry({ error: new LlmError('x', 'AUTH'), attempt: 1, retryMax: 2 })).toMatchObject({ retry: false, reason: 'not_retryable' });
    });

    test('clampRetryMax bounds 0..5 with a default of 2', () => {
        expect(retry.clampRetryMax(undefined)).toBe(2);
        expect(retry.clampRetryMax(-3)).toBe(0);
        expect(retry.clampRetryMax(99)).toBe(5);
        expect(retry.clampRetryMax(3.6)).toBe(4);
    });
});

describe('llm/retry: delay policy', () => {
    test('exponential backoff 500ms base, capped at 10s, with ±10% jitter', () => {
        const fixed = () => 0.5;
        expect(retry.computeRetryDelay(1, null, { random: fixed })).toBe(500);
        expect(retry.computeRetryDelay(2, null, { random: fixed })).toBe(1000);
        expect(retry.computeRetryDelay(3, null, { random: fixed })).toBe(2000);
        expect(retry.computeRetryDelay(6, null, { random: fixed })).toBe(10000);
        expect(retry.computeRetryDelay(1, null, { random: () => 0 })).toBe(450);
        expect(retry.computeRetryDelay(1, null, { random: () => 1 })).toBe(550);
    });

    test('providerRetryAfterMs wins within the policy bounds', () => {
        const error = new LlmError('x', 'RATE_LIMIT', { providerRetryAfterMs: 1500 });
        expect(retry.computeRetryDelay(1, error)).toBe(1500);
        const huge = new LlmError('x', 'RATE_LIMIT', { providerRetryAfterMs: 600000 });
        expect(retry.computeRetryDelay(1, huge)).toBe(retry.MAX_DELAY_MS);
    });

    test('sleepWithSignal resolves after the delay and rejects on abort', async () => {
        await expect(retry.sleepWithSignal(5)).resolves.toBeUndefined();
        const controller = new AbortController();
        const pending = retry.sleepWithSignal(10000, controller.signal);
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    });
});
