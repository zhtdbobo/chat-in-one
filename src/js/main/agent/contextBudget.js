// v2.5 C: context-pressure projection. Pure builder that turns one step's
// fitBudget result plus run counters into the bounded `agent-context-budget`
// event payload / `context-budget` run record (numbers and action summaries
// only — never message content).
const CONTEXT_WARN_PERCENT = 85;
const CONTEXT_CRITICAL_PERCENT = 98;
const CONTEXT_ACTIONS_MAX = 20;

function finiteNonNegative(value, fallback = 0) {
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function buildContextBudget({
    step,
    fitted,
    outputReserve,
    toolSchemaTokens,
    contextWindowTokens,
    prunedCount,
    spilledCount
} = {}) {
    const source = fitted && typeof fitted === 'object' ? fitted : {};
    const estimatedInput = Math.floor(finiteNonNegative(source.estimatedTokens, 0));
    const reserve = Math.floor(finiteNonNegative(outputReserve, 0));
    const schemaTokens = Math.floor(finiteNonNegative(toolSchemaTokens, 0));
    const rawWindow = Number(contextWindowTokens);
    const windowTokens = Number.isFinite(rawWindow) && rawWindow > 0 ? Math.floor(rawWindow) : 0;
    const unknownWindow = !(windowTokens > 0);
    const total = estimatedInput + reserve + schemaTokens;
    const percent = unknownWindow ? null : Math.min(100, Math.round(total / windowTokens * 100));
    const remaining = unknownWindow ? null : Math.max(0, windowTokens - total);
    const limitTokens = unknownWindow
        ? null
        : (Number.isFinite(Number(source.limitTokens)) ? Number(source.limitTokens) : null);
    const actions = [];
    if (Array.isArray(source.actions)) {
        for (const action of source.actions.slice(0, CONTEXT_ACTIONS_MAX)) {
            if (!action || typeof action !== 'object') continue;
            const kind = typeof action.kind === 'string' ? action.kind.slice(0, 40) : '';
            const count = Math.floor(finiteNonNegative(action.count, 0));
            if (kind && count > 0) actions.push({ kind, count });
        }
    }
    const pruned = Math.floor(finiteNonNegative(prunedCount, 0));
    if (pruned > 0 && actions.length < CONTEXT_ACTIONS_MAX) {
        actions.push({ kind: 'prune_old', count: pruned });
    }
    return {
        step: Math.max(1, Math.floor(finiteNonNegative(step, 1))),
        estimatedInput,
        outputReserve: reserve,
        toolSchemaTokens: schemaTokens,
        contextWindowTokens: windowTokens,
        limitTokens,
        remaining,
        percent,
        actions,
        prunedCount: pruned,
        spilledCount: Math.floor(finiteNonNegative(spilledCount, 0)),
        oldResultsTrimmed: Math.floor(finiteNonNegative(source.oldResultsTrimmed, 0)),
        unknownWindow
    };
}

module.exports = {
    CONTEXT_WARN_PERCENT,
    CONTEXT_CRITICAL_PERCENT,
    CONTEXT_ACTIONS_MAX,
    buildContextBudget
};
