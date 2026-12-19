// v2.3 M1: bounded step-level retry policy for model requests.
// Retry only before any visible text/reasoning/tool call has been produced for
// the attempt, only for transient error codes, with exponential backoff and
// jitter. The total attempts per step (retries + degradation ladder) are capped
// at MAX_STEP_ATTEMPTS.
'use strict';

const { toLlmError, isLlmError } = require('./errors');

const RETRYABLE_CODES = Object.freeze(new Set([
    'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED'
]));
const DEFAULT_RETRY_MAX = 2;
const MAX_RETRY_MAX = 5;
const MAX_STEP_ATTEMPTS = 5;
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 10000;
const JITTER_RATIO = 0.1;

function clampRetryMax(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return DEFAULT_RETRY_MAX;
    return Math.min(MAX_RETRY_MAX, Math.max(0, Math.round(number)));
}

// Only transient codes qualify. Aborted runs never retry; a retryable flag
// from the error is respected only as an additional restriction.
function isRetryableError(error) {
    if (!error) return false;
    if (error.name === 'AbortError' || error.code === 'ABORTED') return false;
    const llm = isLlmError(error) ? error : toLlmError(error);
    if (llm.name === 'AbortError') return false;
    if (llm.failure && llm.failure.retryable === false) return false;
    return RETRYABLE_CODES.has(llm.code);
}

function retryableCode(error) {
    const llm = isLlmError(error) ? error : toLlmError(error);
    return llm.code;
}

// attempt is 1-based: the first retry uses attempt=1 -> 500ms.
function computeRetryDelay(attempt, error, options = {}) {
    const base = Number(options.baseMs) > 0 ? Number(options.baseMs) : BASE_DELAY_MS;
    const max = Number(options.maxMs) > 0 ? Number(options.maxMs) : MAX_DELAY_MS;
    const jitterRatio = Number.isFinite(Number(options.jitterRatio)) ? Math.max(0, Math.min(1, Number(options.jitterRatio))) : JITTER_RATIO;
    const providerAfter = error && error.failure ? Number(error.failure.providerRetryAfterMs)
        : (error ? Number(error.providerRetryAfterMs) : NaN);
    if (Number.isFinite(providerAfter) && providerAfter >= 0) {
        // Provider hint wins within the policy bounds.
        return Math.min(max, Math.floor(providerAfter));
    }
    const step = Math.max(0, (Number(attempt) || 1) - 1);
    const raw = Math.min(max, base * Math.pow(2, step));
    const jitter = raw * jitterRatio;
    const random = typeof options.random === 'function' ? Number(options.random()) : Math.random();
    const bounded = Math.max(0, Math.min(1, Number.isFinite(random) ? random : 0.5));
    return Math.max(0, Math.round(raw - jitter + bounded * 2 * jitter));
}

function sleepWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
        const delay = Math.max(0, Number(ms) || 0);
        if (signal && signal.aborted) {
            const error = new Error('已停止生成');
            error.name = 'AbortError';
            reject(error);
            return;
        }
        let timer = null;
        const onAbort = () => {
            if (timer) clearTimeout(timer);
            const error = new Error('已停止生成');
            error.name = 'AbortError';
            reject(error);
        };
        if (signal && typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', onAbort, { once: true });
        }
        timer = setTimeout(() => {
            if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort);
            resolve();
        }, delay);
    });
}

// Decides whether another attempt is allowed for the current step. The caller
// owns the shared step-attempt budget (`attemptsUsed` counts every attempt,
// including degradation-ladder attempts).
function shouldRetry(options = {}) {
    const {
        error, attempt = 1, retryMax, visibleOutput = false, signal,
        attemptsUsed = attempt, maxStepAttempts = MAX_STEP_ATTEMPTS
    } = options;
    if (signal && signal.aborted) return { retry: false, reason: 'aborted' };
    if (visibleOutput) return { retry: false, reason: 'visible_output' };
    if (!isRetryableError(error)) return { retry: false, reason: 'not_retryable' };
    const limit = clampRetryMax(retryMax);
    if (attempt > limit) return { retry: false, reason: 'retry_limit' };
    if (attemptsUsed >= maxStepAttempts) return { retry: false, reason: 'step_attempt_limit' };
    return { retry: true, reason: 'retryable', code: retryableCode(error), retryIndex: attempt };
}

module.exports = {
    RETRYABLE_CODES,
    DEFAULT_RETRY_MAX,
    MAX_RETRY_MAX,
    MAX_STEP_ATTEMPTS,
    BASE_DELAY_MS,
    MAX_DELAY_MS,
    JITTER_RATIO,
    clampRetryMax,
    isRetryableError,
    retryableCode,
    computeRetryDelay,
    sleepWithSignal,
    shouldRetry
};
