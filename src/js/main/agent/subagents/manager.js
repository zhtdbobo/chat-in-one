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
// v2.4.x cleanup (V24-6): bounded parent→child steer queue. Messages over the
// limit are rejected explicitly (never silently dropped) so a parent cannot
// grow one child's queue without bound.
const MAX_STEER_QUEUE_LENGTH = 16;
const MAX_STEER_QUEUE_BYTES = 32 * 1024;

const nodes = new Map(); // key (`${rootRunId}|${subagentId}`) -> node
const trees = new Map(); // rootRunId -> { order: string[], counter: number }
const activeControllers = new Set();

function nodeKey(rootRunId, subagentId) {
    return String(rootRunId || 'root') + '|' + String(subagentId || '');
}

// Resolves a node by internal key (`${rootRunId}|${subagentId}`) or by
// (subagentId + rootRunId). v2.4.x cleanup (V24-5): the old global scan that
// returned the first node with a matching bare subagentId was removed — the
// same subagentId (sa-1) exists in every tree, so a bare lookup could cross
// trees. Callers that only have a subagentId must pass rootRunId.
function resolveNode(subagentId, rootRunId) {
    if (typeof subagentId !== 'string' || !subagentId) return null;
    if (nodes.has(subagentId)) return nodes.get(subagentId);
    if (typeof rootRunId === 'string' && rootRunId && nodes.has(nodeKey(rootRunId, subagentId))) {
        return nodes.get(nodeKey(rootRunId, subagentId));
    }
    return null;
}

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
        key: nodeKey(rootRunId, subagentId),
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
        resolveDone,
        // v2.4 B: delegation metadata (bounded) + steer/idle message queues.
        task: typeof input.task === 'string' ? input.task.slice(0, 2000) : '',
        permissionMode: typeof input.permissionMode === 'string' ? input.permissionMode : 'standard',
        outputSchema: input.outputSchema && typeof input.outputSchema === 'object' ? input.outputSchema : null,
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        durationMs: 0,
        stopReason: null,
        steerQueue: [],
        queuedMessages: []
    };
    nodes.set(node.key, node);
    tree.order.push(node.key);
    return node;
}

function attachChildRun(subagentId, runId) {
    const node = resolveNode(subagentId);
    if (!node) return false;
    node.runId = typeof runId === 'string' ? runId : null;
    if (node.runId) node.controller.runId = node.runId;
    return true;
}

// Idempotent terminal transition: resolves the node's done promise once and
// detaches from the parent signal so long-lived parents do not leak listeners.
function finishSubagent(subagentId, status = 'completed') {
    const node = resolveNode(subagentId);
    if (!node) return false;
    if (node.finished === true) return false;
    node.finished = true;
    node.status = status || 'completed';
    node.endedAt = Date.now();
    node.durationMs = Math.max(0, node.endedAt - (node.startedAt || node.endedAt));
    activeControllers.delete(node.controller);
    try { if (typeof node.controller.detachParent === 'function') node.controller.detachParent(); } catch (_) {}
    node.resolveDone();
    return true;
}

// v2.4 B: records the bounded child result summary on the node (used by
// list_agents and the parent timeline).
function setSubagentResult(subagentId, patch = {}) {
    const node = resolveNode(subagentId);
    if (!node || !patch || typeof patch !== 'object') return false;
    if (patch.usage && typeof patch.usage === 'object') {
        node.usage = {
            prompt_tokens: Number(patch.usage.prompt_tokens) || 0,
            completion_tokens: Number(patch.usage.completion_tokens) || 0,
            total_tokens: Number(patch.usage.total_tokens) || 0
        };
    }
    if (typeof patch.stopReason === 'string') node.stopReason = patch.stopReason;
    if (Number.isFinite(Number(patch.durationMs))) node.durationMs = Math.max(0, Number(patch.durationMs));
    if (typeof patch.diagnostic === 'string') node.diagnostic = patch.diagnostic.slice(0, 4096);
    return true;
}

function findSubagentByName(rootRunId, name) {
    if (typeof name !== 'string' || !name) return null;
    const tree = trees.get(rootRunId);
    if (tree) {
        for (const key of tree.order) {
            const node = nodes.get(key);
            if (node && node.name === name) return node;
        }
    }
    return null;
}

// Any node with this name in another root (used to distinguish not_same_tree
// from unknown_subagent).
function findSubagentByNameAnywhere(name) {
    if (typeof name !== 'string' || !name) return null;
    for (const node of nodes.values()) {
        if (node && node.name === name) return node;
    }
    return null;
}

// Delivers a message to a node: running children are steered at their next
// step boundary; anything else is queued (idle queue).
function deliverSubagentMessage(node, message) {
    if (!node) return { ok: false, code: 'unknown_subagent' };
    const text = typeof message === 'string' ? message.slice(0, 2000) : '';
    if (!text) return { ok: false, code: 'invalid_arguments' };
    if (node.status === 'running') {
        if (!Array.isArray(node.steerQueue)) node.steerQueue = [];
        const textBytes = Buffer.byteLength(text, 'utf8');
        let queuedBytes = 0;
        for (const item of node.steerQueue) queuedBytes += Buffer.byteLength(String(item), 'utf8');
        if (node.steerQueue.length >= MAX_STEER_QUEUE_LENGTH || queuedBytes + textBytes > MAX_STEER_QUEUE_BYTES) {
            return {
                ok: false,
                code: 'steer_queue_full',
                message: '子 Agent 待处理的补充说明已达上限（' + MAX_STEER_QUEUE_LENGTH + ' 条 / 32KB），请等待其处理后再发送'
            };
        }
        node.steerQueue.push(text);
        return { ok: true, delivery: 'steer' };
    }
    node.queuedMessages.push(text);
    if (node.queuedMessages.length > 32) node.queuedMessages.splice(0, node.queuedMessages.length - 32);
    return { ok: true, delivery: 'queued' };
}

function consumeSteerMessages(subagentId) {
    const node = resolveNode(subagentId);
    if (!node || !node.steerQueue.length) return [];
    const messages = node.steerQueue.splice(0, node.steerQueue.length);
    return messages;
}

function getSubagent(subagentId, rootRunId) {
    return resolveNode(subagentId, rootRunId);
}

function listSubagents(rootRunId) {
    const tree = trees.get(rootRunId);
    if (!tree) return [];
    return tree.order.map(key => nodes.get(key)).filter(Boolean);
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
        .map(key => nodes.get(key))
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
        if (node.status === 'running') finishSubagent(node.key, 'cancelled');
    }
    return active.length;
}

// v2.4.x cleanup (V24-6): removes a finished root run's tree and every node
// (and controller) registered under it, so long sessions do not accumulate
// ended nodes. Called from the root run's finally after descendants are
// drained. Any straggler still marked running is finished as cancelled first.
function releaseRoot(rootRunId) {
    if (typeof rootRunId !== 'string' || !rootRunId) return false;
    const tree = trees.get(rootRunId);
    const keys = new Set(tree ? tree.order : []);
    for (const [key, node] of Array.from(nodes.entries())) {
        if (node && node.rootRunId === rootRunId) keys.add(key);
    }
    for (const key of keys) {
        const node = nodes.get(key);
        if (!node) continue;
        if (node.status === 'running') {
            try { node.controller.abort(); } catch (_) {}
            finishSubagent(key, 'cancelled');
        } else {
            activeControllers.delete(node.controller);
            try { if (typeof node.controller.detachParent === 'function') node.controller.detachParent(); } catch (_) {}
        }
        nodes.delete(key);
    }
    return trees.delete(rootRunId);
}

module.exports = {
    MAX_SUBAGENTS_PER_ROOT,
    DRAIN_TIMEOUT_MS,
    MAX_STEER_QUEUE_LENGTH,
    MAX_STEER_QUEUE_BYTES,
    resetSubagentManager,
    nextSubagentId,
    deriveChildRequestId,
    createChildController,
    registerSubagent,
    attachChildRun,
    finishSubagent,
    setSubagentResult,
    findSubagentByName,
    findSubagentByNameAnywhere,
    deliverSubagentMessage,
    consumeSteerMessages,
    getSubagent,
    listSubagents,
    childrenOf,
    descendantsOf,
    getActiveSubagentCount,
    getActiveSubagentControllers,
    drainDescendants,
    releaseRoot
};
