// v2.4 D: parent/child shared budget pool.
//
// One pool per root run (keyed by rootRunId). The root run creates it when
// subagents are enabled; every child runtime (depth 1, 2) shares the same pool.
//   steps     : parent maxSteps + Σ child subagentMaxSteps (reserved at spawn,
//               settled with the child's actual step count)
//   toolCalls : MAX_TOOL_CALLS_PER_RUN (200); each child reserves
//               subagentToolCallBudget (default 60) and settles actual usage
//   tokens    : optional token ceiling derived from the model context window;
//               each child reserves 50% of the remaining budget
//
// Over-budget is never silent: acquire/reserveChild return
// { ok:false, code:'budget_exhausted', ... } and the child loop terminates with
// stopReason 'budget_exceeded'.
'use strict';

const MAX_TOOL_CALLS_PER_RUN = 200;
const DEFAULT_MAX_SUBAGENTS_PER_ROOT = 4;
const DEFAULT_SUBAGENT_MAX_STEPS = 12;
const DEFAULT_SUBAGENT_TOOL_CALL_BUDGET = 60;
const TOKEN_SHARE_RATIO = 0.5;

const pools = new Map(); // rootRunId -> pool

function positiveInt(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : fallback;
}

function createBudgetPool(options = {}) {
    const rootRunId = typeof options.rootRunId === 'string' && options.rootRunId ? options.rootRunId : 'root';
    const parentUnlimitedSteps = Number(options.maxSteps) === 0;
    const parentMaxSteps = parentUnlimitedSteps ? 0 : positiveInt(options.maxSteps, 20);
    const subagentMaxSteps = positiveInt(options.subagentMaxSteps, DEFAULT_SUBAGENT_MAX_STEPS);
    const maxSubagents = positiveInt(options.maxSubagents, DEFAULT_MAX_SUBAGENTS_PER_ROOT);
    const toolCallsLimit = positiveInt(options.maxToolCalls, MAX_TOOL_CALLS_PER_RUN);
    const tokenLimit = Number.isFinite(Number(options.tokenLimit)) && Number(options.tokenLimit) > 0
        ? Math.floor(Number(options.tokenLimit)) : null;
    const limits = {
        // null = pool step ceiling unbounded (parent maxSteps=0); per-child
        // subagentMaxSteps is still enforced inside each child's own loop.
        steps: parentUnlimitedSteps ? null : parentMaxSteps + subagentMaxSteps * maxSubagents,
        toolCalls: toolCallsLimit,
        tokens: tokenLimit,
        maxSubagents,
        subagentMaxSteps,
        parentMaxSteps
    };
    const state = {
        steps: { used: 0, reserved: 0 },
        toolCalls: { used: 0, reserved: 0 },
        tokens: { used: 0, reserved: 0 }
    };

    function bucket(kind) {
        return Object.prototype.hasOwnProperty.call(state, kind) ? state[kind] : null;
    }

    function canAcquire(kind, amount) {
        const limit = limits[kind];
        const slot = bucket(kind);
        if (!slot) return false;
        const need = Number(amount);
        if (!Number.isFinite(need) || need < 0) return false;
        if (limit == null) return true; // tokens with no ceiling: unlimited
        return slot.used + slot.reserved + need <= limit;
    }

    function acquire(kind, amount) {
        const slot = bucket(kind);
        if (!slot) return { ok: false, code: 'invalid_arguments', kind, message: '未知预算类型：' + kind };
        const need = Number(amount);
        if (!Number.isFinite(need) || need < 0) return { ok: false, code: 'invalid_arguments', kind, message: '预算数量无效' };
        const limit = limits[kind];
        if (limit == null) return { ok: true, kind, reserved: 0 };
        if (!canAcquire(kind, need)) {
            const available = Math.max(0, limit - slot.used - slot.reserved);
            return {
                ok: false, code: 'budget_exhausted', kind, limit, used: slot.used, reserved: slot.reserved, available,
                message: '预算不足（' + kind + '）：需要 ' + need + '，可用 ' + available + '，上限 ' + limit
            };
        }
        slot.reserved += need;
        return { ok: true, kind, reserved: need };
    }

    // Releases a reservation without recording usage (used when a later
    // reservation in the same spawn fails).
    function release(kind, amount) {
        const slot = bucket(kind);
        if (!slot) return false;
        const value = Number(amount);
        if (!Number.isFinite(value) || value <= 0) return false;
        slot.reserved = Math.max(0, slot.reserved - value);
        return true;
    }

    // Records actual usage (never reserved). Used by the loop for every model
    // response so tokens are counted once per model call (parent + each child).
    function record(kind, amount) {
        const slot = bucket(kind);
        if (!slot) return false;
        const value = Number(amount);
        if (!Number.isFinite(value) || value <= 0) return false;
        slot.used += value;
        return true;
    }

    // Settles a reservation: the reserved amount is released and the actual
    // usage is added to used. Returns the unused amount (may be negative when
    // the child overshot its reservation).
    function settle(kind, reservedAmount, actualAmount) {
        const slot = bucket(kind);
        if (!slot) return { ok: false, code: 'invalid_arguments' };
        const reserved = Number(reservedAmount) > 0 ? Number(reservedAmount) : 0;
        const actual = Number(actualAmount) > 0 ? Number(actualAmount) : 0;
        slot.reserved = Math.max(0, slot.reserved - reserved);
        slot.used += actual;
        return { ok: true, kind, reserved, actual, unused: reserved - actual };
    }

    // Reserves a child's step / tool-call budget and 50% of the remaining token
    // budget. Returns { ok, reservation:{steps, toolCalls, tokenBudget}, tokenBudget }
    // or { ok:false, code:'budget_exhausted', kind, ... }.
    function reserveChild(input = {}) {
        const steps = positiveInt(input.steps, limits.subagentMaxSteps);
        const toolCalls = positiveInt(input.toolCalls, DEFAULT_SUBAGENT_TOOL_CALL_BUDGET);
        const stepsRes = acquire('steps', steps);
        if (!stepsRes.ok) return stepsRes;
        const toolRes = acquire('toolCalls', toolCalls);
        if (!toolRes.ok) {
            release('steps', steps);
            return toolRes;
        }
        let tokenBudget = null;
        if (limits.tokens != null) {
            const remaining = Math.max(0, limits.tokens - state.tokens.used - state.tokens.reserved);
            tokenBudget = Math.floor(remaining * TOKEN_SHARE_RATIO);
            if (tokenBudget <= 0) {
                release('steps', steps);
                release('toolCalls', toolCalls);
                return {
                    ok: false, code: 'budget_exhausted', kind: 'tokens', limit: limits.tokens,
                    used: state.tokens.used, reserved: state.tokens.reserved, available: remaining,
                    message: '预算不足（tokens）：父剩余预算已不足，无法再委派子 Agent'
                };
            }
            state.tokens.reserved += tokenBudget;
        }
        return {
            ok: true,
            tokenBudget,
            reservation: { steps, toolCalls, tokenBudget }
        };
    }

    function settleChild(reservation, actual = {}) {
        if (!reservation || typeof reservation !== 'object') return { ok: false };
        const stepsResult = settle('steps', reservation.steps, actual.steps);
        const toolsResult = settle('toolCalls', reservation.toolCalls, actual.toolCalls);
        // Token usage is recorded per model call by the loop; only the
        // reservation is released here so nothing is counted twice.
        if (reservation.tokenBudget != null) settle('tokens', reservation.tokenBudget, 0);
        return { ok: true, steps: stepsResult, toolCalls: toolsResult };
    }

    function cancelChild(reservation) {
        if (!reservation || typeof reservation !== 'object') return { ok: false };
        release('steps', reservation.steps);
        release('toolCalls', reservation.toolCalls);
        if (reservation.tokenBudget != null) release('tokens', reservation.tokenBudget);
        return { ok: true };
    }

    function exhausted() {
        for (const kind of ['steps', 'toolCalls', 'tokens']) {
            const limit = limits[kind];
            if (limit == null) continue;
            if (state[kind].used >= limit) return { kind, used: state[kind].used, limit };
        }
        return null;
    }

    function snapshot() {
        return {
            rootRunId,
            limits: { ...limits },
            steps: { ...state.steps },
            toolCalls: { ...state.toolCalls },
            tokens: { ...state.tokens }
        };
    }

    return {
        rootRunId,
        limits,
        state,
        acquire,
        canAcquire,
        release,
        record,
        settle,
        reserveChild,
        settleChild,
        cancelChild,
        exhausted,
        snapshot
    };
}

function getBudgetPool(rootRunId, options = {}) {
    const key = typeof rootRunId === 'string' && rootRunId ? rootRunId : 'root';
    if (!pools.has(key)) {
        pools.set(key, createBudgetPool({ ...options, rootRunId: key }));
    }
    return pools.get(key);
}

function releaseBudgetPool(rootRunId) {
    if (typeof rootRunId !== 'string' || !rootRunId) return false;
    return pools.delete(rootRunId);
}

function resetBudgetPools() {
    pools.clear();
}

module.exports = {
    MAX_TOOL_CALLS_PER_RUN,
    DEFAULT_MAX_SUBAGENTS_PER_ROOT,
    DEFAULT_SUBAGENT_MAX_STEPS,
    DEFAULT_SUBAGENT_TOOL_CALL_BUDGET,
    TOKEN_SHARE_RATIO,
    createBudgetPool,
    getBudgetPool,
    releaseBudgetPool,
    resetBudgetPools
};
