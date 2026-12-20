// v2.4 A: subagent lifecycle/tree/cancellation skeleton.
// In phase A the delegation tools are not injected yet (settings.subagents
// defaults to false), so this module only owns the runtime bookkeeping the
// later phases build on:
//   - parent/child tree indexed by rootRunId / parentRunId
//   - independent child AbortController (never occupies activeChatControllers)
//   - derived requestId (`${parentRequestId}#sa${n}`) so approvals never collide
//   - cascade cancellation: children first, depth descending, 2s bounded wait
//
// No module-level mutable state is read by the loop driver; the driver receives
// its own ctx and only the outer layer touches this registry.

const MAX_SUBAGENTS_PER_ROOT = 32;
const DRAIN_TIMEOUT_MS = 2000;

const nodes = new Map(); // subagentId -> node
const trees = new Map(); // rootRunId -> { order: string[], counter: number }
const activeControllers = new Set();

function resetSubagentManager() {
    nodes.clear();
    trees.clear();
    activeControllers.clear();
}

function ensureTree(rootRunId) {
    const key = typeof rootRunId === 'string' && rootRunId ? rootRunId : 'root';
    if (!trees.has(key)) trees.set(key, { order: [], counter: 0 });
    return trees.get(key);
}

function nextSubagentId(rootRunId) {
    const tree = ensureTree(rootRunId);
    tree.counter += 1;
    return 'sa-' + tree.counter;
}

// Child approval requests use a derived key so they never collide with the
// parent's pending approvals (arch §4.4).
function deriveChildRequestId(parentRequestId, index) {
    const parent = typeof parentRequestId === 'string' && parentRequestId ? parentRequestId : 'req';
    const n = Number.isInteger(index) && index > 0 ? index : 1;
    return parent + '#sa' + n;
}

// Independent child controller: aborting the parent aborts the child too, but
// the child never occupies activeChatControllers (otherwise parent and child
// would exclude each other in the same chat).
function createChildController(parentController) {
    const controller = new AbortController();
    controller.mode = 'subagent';
    const parentSignal = parentController && parentController.signal;
    let detach = null;
    if (parentSignal) {
        if (parentSignal.aborted) {
            try { controller.abort(parentSignal.reason); } catch (_) { try { controller.abort(); } catch (__) {} }
        } else {
            const onParentAbort = () => {
                try { controller.abort(parentSignal.reason); } catch (_) { try { controller.abort(); } catch (__) {} }
            };
            parentSignal.addEventListener('abort', onParentAbort, { once: true });
            detach = () => {
                try { parentSignal.removeEventListener('abort', onParentAbort); } catch (_) {}
            };
        }
    }
    activeControllers.add(controller);
    controller.detachParent = detach;
    return controller;
}

// Registers a child node. Returns null when the per-root cap is reached; the
// caller (phase B) turns that into an explicit `subagent_limit` error.
function registerSubagent(input = {}) {
    const rootRunId = typeof input.rootRunId === 'string' && input.rootRunId ? input.rootRunId : (input.parentRunId || 'root');
    const tree = ensureTree(rootRunId);
    if (tree.order.length >= MAX_SUBAGENTS_PER_ROOT) return null;
    const subagentId = nextSubagentId(rootRunId);
    const parentRequestId = typeof input.parentRequestId === 'string' ? input.parentRequestId : '';
    const index = Number(subagentId.slice(3)) || 1;
    const requestId = deriveChildRequestId(parentRequestId, index);
    const controller = createChildController(input.parentController);
    controller.requestId = requestId;
    controller.chatId = typeof input.chatId === 'string' ? input.chatId : null;
    let resolveDone;
    const done = new Promise(resolve => { resolveDone = resolve; });
    const node = {
        subagentId,
        name: typeof input.name === 'string' ? input.name.slice(0, 80) : '',
        depth: Number.isInteger(input.depth) && input.depth >= 0 ? input.depth : 1,
        parentRunId: typeof input.parentRunId === 'string' ? input.parentRunId : '',
        rootRunId,
        requestId,
        runId: null,
        controller,
        done,
        status: 'running',
        startedAt: Date.now(),
        endedAt: null,
        resolveDone
    };
    nodes.set(subagentId, node);
    tree.order.push(subagentId);
    return node;
}

function attachChildRun(subagentId, runId) {
    const node = nodes.get(subagentId);
    if (!node) return false;
    node.runId = typeof runId === 'string' ? runId : null;
    if (node.runId) node.controller.runId = node.runId;
    return true;
}

// Idempotent terminal transition: resolves the node's done promise once and
// detaches from the parent signal so long-lived parents do not leak listeners.
function finishSubagent(subagentId, status = 'completed') {
    const node = nodes.get(subagentId);
    if (!node) return false;
    if (node.finished === true) return false;
    node.finished = true;
    node.status = status || 'completed';
    node.endedAt = Date.now();
    activeControllers.delete(node.controller);
    try { if (typeof node.controller.detachParent === 'function') node.controller.detachParent(); } catch (_) {}
    node.resolveDone();
    return true;
}

function getSubagent(subagentId) {
    return nodes.get(subagentId) || null;
}

function listSubagents(rootRunId) {
    const tree = trees.get(rootRunId);
    if (!tree) return [];
    return tree.order.map(id => nodes.get(id)).filter(Boolean);
}

function childrenOf(parentRunId) {
    return Array.from(nodes.values()).filter(node => node.parentRunId === parentRunId);
}

function descendantsOf(rootRunId) {
    return listSubagents(rootRunId);
}

function getActiveSubagentCount() {
    return activeControllers.size;
}

function getActiveSubagentControllers() {
    return Array.from(activeControllers);
}

// Cascade cancellation (arch §6.1): deepest children first; abort the child
// controller and wait for its done promise, bounded by timeoutMs. Children that
// do not settle in time are force-aborted (their controller is already aborted)
// and the parent proceeds with its own cleanup.
async function drainDescendants(rootRunId, timeoutMs = DRAIN_TIMEOUT_MS) {
    const tree = trees.get(rootRunId);
    if (!tree) return 0;
    const active = tree.order
        .map(id => nodes.get(id))
        .filter(node => node && node.status === 'running')
        .sort((a, b) => b.depth - a.depth);
    if (!active.length) return 0;
    for (const node of active) {
        try { node.controller.abort(); } catch (_) {}
    }
    const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : DRAIN_TIMEOUT_MS;
    let timer;
    try {
        await Promise.race([
            Promise.all(active.map(node => node.done)),
            new Promise(resolve => { timer = setTimeout(resolve, limit); })
        ]);
    } finally {
        clearTimeout(timer);
    }
    // Anything still running after the grace period is marked cancelled so the
    // tree never reports a running child after its parent is gone.
    for (const node of active) {
        if (node.status === 'running') finishSubagent(node.subagentId, 'cancelled');
    }
    return active.length;
}

module.exports = {
    MAX_SUBAGENTS_PER_ROOT,
    DRAIN_TIMEOUT_MS,
    resetSubagentManager,
    nextSubagentId,
    deriveChildRequestId,
    createChildController,
    registerSubagent,
    attachChildRun,
    finishSubagent,
    getSubagent,
    listSubagents,
    childrenOf,
    descendantsOf,
    getActiveSubagentCount,
    getActiveSubagentControllers,
    drainDescendants
};
