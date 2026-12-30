// v2.4 B: delegation runtime. Owns the child run lifecycle for one run (root
// or a nested child): gates, child run creation, independent emitter/controller,
// shared credentials/MCP/sandbox policy, the reentrant runAgentLoop call, the
// bounded SubagentResult and the parent timeline records/events.
//
// The child never copies the loop: it is the same runAgentLoop(ctx) driver
// with its own ctx. The parent's toolCtx.delegation points at this runtime.
'use strict';

const manager = require('./manager');
const { buildSubagentResult } = require('./result');
const { createSubagentTools } = require('./tools');
const { createSkillTool } = require('../tools/skills');
const spillStore = require('../spill');
const budgetModule = require('./budget');
const permissions = require('../permissions');
const permissionState = require('../permissionState');
const context = require('../context');
const sandbox = require('../sandbox');
const providerSchema = require('../../llm/providerSchema');
const { createAgentEmitter } = require('../events');
const { createToolRegistry } = require('../tools/registry');
const textBudget = require('../../../textBudget');

// Configurable per-root cap (settings.agent.subagents.maxSubagentsPerRun):
// default 8, range 1–32 (manager hard ceiling MAX_SUBAGENTS_PER_ROOT = 32).
const DEFAULT_MAX_SUBAGENTS_PER_ROOT = 8;
const MIN_SUBAGENTS_PER_ROOT = 1;
const MAX_SUBAGENTS_PER_ROOT_SETTING = 32;
const TASK_EVENT_PREVIEW_CHARS = 500;
const OUTPUT_PREVIEW_CHARS = 200;
// v2.4 C: expanded result preview carried by the end event (the bounded summary
// keeps the ≤200 char outputPreview).
const OUTPUT_EVENT_PREVIEW_CHARS = 2000;
const UPDATE_THROTTLE_MS = 200;

    function previewText(value, limit) {
    const text = typeof value === 'string' ? value : String(value == null ? '' : value);
    return text.length > limit ? text.slice(0, limit) + '…' : text;
}

function addUsage(total, usage) {
    if (!total || typeof total !== 'object' || !usage || typeof usage !== 'object') return;
    const prompt = Number(usage.prompt_tokens ?? usage.input_tokens);
    const completion = Number(usage.completion_tokens ?? usage.output_tokens);
    const sum = Number(usage.total_tokens);
    if (Number.isFinite(prompt)) total.prompt_tokens += prompt;
    if (Number.isFinite(completion)) total.completion_tokens += completion;
    if (Number.isFinite(sum)) total.total_tokens += sum;
    else if (Number.isFinite(prompt) || Number.isFinite(completion)) {
        total.total_tokens += (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0);
    }
}

function createDelegationRuntime(host = {}) {
    const settings = host.settings || {};
    const subagents = host.subagents || settings.subagents || {};
    const maxConcurrent = Number.isInteger(subagents.maxConcurrent) && subagents.maxConcurrent > 0 ? subagents.maxConcurrent : 8;
    const maxDepth = Number.isInteger(subagents.maxDepth) && subagents.maxDepth > 0 ? subagents.maxDepth : 1;
    const childMaxSteps = Number.isInteger(subagents.subagentMaxSteps) && subagents.subagentMaxSteps > 0 ? subagents.subagentMaxSteps : 12;
    const childToolBudget = Number.isInteger(subagents.subagentToolCallBudget) && subagents.subagentToolCallBudget > 0
        ? subagents.subagentToolCallBudget : budgetModule.DEFAULT_SUBAGENT_TOOL_CALL_BUDGET;
    const configuredMaxSubagents = Number(subagents.maxSubagentsPerRun);
    const maxSubagentsPerRoot = Number.isFinite(configuredMaxSubagents) && configuredMaxSubagents >= MIN_SUBAGENTS_PER_ROOT
        ? Math.min(MAX_SUBAGENTS_PER_ROOT_SETTING, Math.floor(configuredMaxSubagents))
        : DEFAULT_MAX_SUBAGENTS_PER_ROOT;
    const depth = Number.isInteger(host.depth) && host.depth >= 0 ? host.depth : 0;
    const shared = host.shared && typeof host.shared === 'object' ? host.shared : {};
    const parentRun = host.run || {};
    const parentRunId = parentRun.runId || '';
    const rootRunId = (parentRun.header && parentRun.header.rootRunId) || parentRunId || 'root';
    // v2.4 D: one budget pool per root run, shared by every child runtime.
    let budgetPool = host.budgetPool || (shared && shared.budgetPool) || null;
    if (!budgetPool && subagents.enabled === true) {
        budgetPool = budgetModule.createBudgetPool({
            rootRunId,
            maxSteps: Number(host.maxSteps) > 0 ? Number(host.maxSteps) : (Number(settings.maxSteps) > 0 ? Number(settings.maxSteps) : 0),
            subagentMaxSteps: childMaxSteps,
            maxSubagents: maxSubagentsPerRoot,
            maxToolCalls: budgetModule.MAX_TOOL_CALLS_PER_RUN,
            tokenLimit: Number(shared.validContextWindow) > 0 ? Number(shared.validContextWindow) : null
        });
    }
    const workspace = host.workspace && typeof host.workspace === 'object'
        ? { id: host.workspace.id || '', name: host.workspace.name || '', path: host.workspace.path || '' }
        : null;
    const getPermissionMode = () => (typeof host.getPermissionMode === 'function' ? host.getPermissionMode() : 'standard');
    const buildToolSchemas = typeof host.buildToolSchemas === 'function'
        ? host.buildToolSchemas
        : (registry) => registry.toolSchemas();
    // Child runtimes are constructed before their emitter exists; the loop
    // sets it right after (a child's delegation events go to the child emitter).
    let currentEmitter = host.emitter || null;

    function checkSpawn({ name } = {}) {
        if (subagents.enabled !== true) {
            return { ok: false, code: 'subagents_disabled', message: '子智能体功能未开启（settings.agent.subagents.enabled=false）' };
        }
        if (depth >= maxDepth) {
            return { ok: false, code: 'depth_limit', message: '已达子 Agent 深度上限（' + maxDepth + ' 层），当前层不能继续委派' };
        }
        if (typeof name === 'string' && name && manager.findSubagentByName(rootRunId, name)) {
            return { ok: false, code: 'duplicate_subagent_name', message: '本次任务中已存在同名子 Agent：' + name };
        }
        const nodes = manager.listSubagents(rootRunId);
        const active = nodes.filter(node => node && node.status === 'running').length;
        if (active >= maxConcurrent) {
            return { ok: false, code: 'concurrency_limit', message: '同时运行的子 Agent 已达上限（' + maxConcurrent + '），请等待一个完成后再试' };
        }
        if (nodes.length >= maxSubagentsPerRoot) {
            return { ok: false, code: 'subagent_limit', message: '本次任务累计子 Agent 数已达上限（' + maxSubagentsPerRoot + '）' };
        }
        // v2.4 D: report budget exhaustion before the approval card so the user
        // is never asked to approve a spawn that cannot be paid for.
        if (budgetPool && typeof budgetPool.canAcquire === 'function') {
            if (!budgetPool.canAcquire('steps', childMaxSteps)) {
                return { ok: false, code: 'budget_exhausted', message: '预算不足（steps）：无法再启动子 Agent' };
            }
            if (!budgetPool.canAcquire('toolCalls', childToolBudget)) {
                return { ok: false, code: 'budget_exhausted', message: '预算不足（toolCalls）：无法再启动子 Agent' };
            }
            if (budgetPool.limits && budgetPool.limits.tokens != null) {
                const remaining = Math.max(0, budgetPool.limits.tokens - budgetPool.state.tokens.used - budgetPool.state.tokens.reserved);
                if (Math.floor(remaining * budgetModule.TOKEN_SHARE_RATIO) <= 0) {
                    return { ok: false, code: 'budget_exhausted', message: '预算不足（tokens）：父剩余预算已不足，无法再委派子 Agent' };
                }
            }
        }
        return { ok: true };
    }

    // Child approval events are the only child events that reach the renderer;
    // everything else (text, steps, tool cards) stays in the child run JSONL.
    const rootRequestId = shared.rootRequestId || host.requestId || '';
    function createChildReply(childRequestId, subagentMeta, rootRequestId) {
        return (channel, payload = {}) => {
            if (channel !== 'agent-event') return;
            const type = payload && payload.type;
            if (typeof shared.reply !== 'function') return;
            // v2.4 C: nested delegation events (grandchild start/update/end)
            // belong to the root timeline; forward them with the root requestId.
            if (typeof type === 'string' && type.startsWith('agent-subagent-')) {
                shared.reply('agent-event', { ...payload, requestId: rootRequestId || childRequestId });
                return;
            }
            // v2.4 D: budget/limit notices raised by a child run are surfaced on
            // the root timeline (agent-limit{kind:'budget_exceeded', scope:'subagent'}).
            if (type === 'agent-limit') {
                shared.reply('agent-event', { ...payload, requestId: rootRequestId || childRequestId });
                return;
            }
            if (type !== 'agent-approval-request' && type !== 'agent-approval-resolved') return;
            shared.reply('agent-event', {
                ...payload,
                requestId: childRequestId,
                chatId: payload.chatId,
                subagent: subagentMeta
            });
        };
    }

    async function spawn(args = {}) {
        const startedAt = Date.now();
        const permission = permissions.resolveSubagentPermission(getPermissionMode(), args.mode);
        if (!permission.ok) {
            return { ok: false, error: { code: permission.code || 'invalid_arguments', message: permission.message || '权限档位无效' } };
        }
        const gate = checkSpawn({ name: args.name });
        if (!gate.ok) return { ok: false, error: { code: gate.code, message: gate.message } };

        // v2.4 D: reserve the child's step/tool/token budget before the run is
        // created; over-budget fails explicitly (never queued or silently cut).
        let budgetReservation = null;
        let tokenBudget = null;
        if (budgetPool) {
            const reserved = budgetPool.reserveChild({ steps: childMaxSteps, toolCalls: childToolBudget });
            if (!reserved.ok) {
                return {
                    ok: false,
                    error: {
                        code: 'budget_exhausted',
                        message: reserved.message || '预算不足，无法启动子 Agent'
                    }
                };
            }
            budgetReservation = reserved.reservation;
            tokenBudget = reserved.tokenBudget;
        }
        const childDepth = depth + 1;
        let node = null;
        let childRun = null;
        // v2.4.x cleanup (V24-7): state shared with the outer try/catch/finally.
        // `budgetSettled` prevents a double cancel/settle; `updateEnded` and
        // `updateTimer` stop the throttled progress timer; `onChildAbort` is
        // detached from the child signal on every exit path.
        let budgetSettled = false;
        let updateEnded = false;
        let updateTimer = null;
        let onChildAbort = null;
        // The whole spawn body runs inside this helper so any unexpected throw
        // (sandbox setup, emitter/registry construction, …) is caught once and
        // cleaned up below: the node never stays `running` and the reserved
        // budget is always released.
        const runSpawn = async () => {
            node = manager.registerSubagent({
                rootRunId, parentRunId, parentRequestId: host.requestId,
                parentController: host.controller, chatId: host.chatId,
                name: args.name, depth: childDepth, task: args.task,
                permissionMode: permission.mode, outputSchema: args.outputSchema || null
            });
            if (!node) {
                if (budgetPool && budgetReservation) {
                    budgetSettled = true;
                    budgetPool.cancelChild(budgetReservation);
                }
                return { ok: false, error: { code: 'subagent_limit', message: '本次任务累计子 Agent 数已达上限' } };
            }
            const subagentMeta = { subagentId: node.subagentId, name: node.name, depth: childDepth };
            const childRequestId = node.requestId;

            // Child sandbox projection: derived from the child's effective grade
            // (never full-auto), same workspace root as the parent.
            let childSandboxPolicy = null;
            let childSandbox = { sandboxMode: 'none', enforcement: 'none', backend: 'none', unenforced: ['network', 'read', 'write'] };
            if (workspace) {
                const preset = permissions.resolvePermissionPreset(permission.mode, { dangerFullAccess: false });
                try {
                    childSandboxPolicy = sandbox.resolveSandboxPolicy({ mode: preset.sandboxMode, workspaceRoot: workspace.path });
                    childSandbox = sandbox.isSandboxPrepared()
                        ? sandbox.projectRunSandbox(childSandboxPolicy)
                        : await sandbox.prepareRunSandbox(childSandboxPolicy);
                } catch (error) {
                    childSandboxPolicy = null;
                    childSandbox = {
                        sandboxMode: preset.sandboxMode, enforcement: 'none', backend: 'none',
                        unenforced: ['network', 'read', 'write'],
                        error: error && error.code ? error.code : 'SANDBOX_INVALID_ROOT'
                    };
                }
            }

            try {
                childRun = host.runStore.createRun({
                    chatId: host.chatId, requestId: childRequestId, providerId: host.providerId, modelName: host.modelName,
                    workspace: workspace ? { id: workspace.id, name: workspace.name, path: workspace.path } : null,
                    startedAt, maxSteps: childMaxSteps, mode: 'agent', permissionMode: permission.mode,
                    sandboxMode: childSandbox.sandboxMode, enforcement: childSandbox.enforcement,
                    sandboxBackend: childSandbox.backend, sandboxUnenforced: childSandbox.unenforced,
                    ...(childSandbox.error ? { sandboxError: childSandbox.error } : {}),
                    parentRunId, rootRunId, depth: childDepth, name: node.name,
                    ...(args.outputSchema ? { outputSchema: args.outputSchema } : {}),
                    task: args.task
                });
                manager.attachChildRun(node.key, childRun.runId);
            } catch (error) {
                if (budgetPool && budgetReservation && !budgetSettled) {
                    budgetSettled = true;
                    budgetPool.cancelChild(budgetReservation);
                }
                manager.finishSubagent(node.key, 'error');
                return {
                    ok: false,
                    error: {
                        code: 'subagent_run_failed',
                        message: providerSchema.redactSecrets('无法创建子 Agent 运行记录：' + String(error && error.message || error), [shared.apiKey]).slice(0, 300)
                    }
                };
            }

            const startPayload = {
                runId: childRun.runId, subagentId: node.subagentId, parentRunId, rootRunId,
                name: node.name, depth: childDepth,
                task: previewText(args.task, TASK_EVENT_PREVIEW_CHARS),
                permissionMode: permission.mode,
                parentPermissionMode: permission.parentPermissionMode,
                permissionTightened: permission.permissionTightened === true,
                maxSteps: childMaxSteps,
                workspace: workspace ? { id: workspace.id, name: workspace.name, path: workspace.path } : null
            };
            try { if (currentEmitter) currentEmitter.emit('agent-subagent-start', startPayload); } catch (_) { /* display only */ }
            try {
                host.runStore.appendRecord(parentRunId, {
                    type: 'subagent-start', subagentId: node.subagentId, runId: childRun.runId, name: node.name,
                    depth: childDepth, task: previewText(args.task, TASK_EVENT_PREVIEW_CHARS),
                    permissionMode: permission.mode, permissionTightened: permission.permissionTightened === true,
                    parentPermissionMode: permission.parentPermissionMode,
                    ...(args.outputSchema ? { outputSchema: true } : {})
                });
            } catch (_) { /* record is best-effort */ }

            // A cancelled child must also cancel its own pending approvals.
            onChildAbort = () => { try { host.broker.cancelRun(childRequestId); } catch (_) {} };
            if (node.controller.signal.aborted) onChildAbort();
            else node.controller.signal.addEventListener('abort', onChildAbort, { once: true });

            const childEffectiveMode = () => {
                let mode = 'standard';
                try {
                    const authoritative = permissionState.getEffectiveAuthoritativeState(
                        host.chatId, workspace ? workspace.id : null).mode;
                    mode = permissionState.stricterPermissionMode(authoritative, permission.mode);
                } catch (_) { mode = permission.mode; }
                // full-auto is never inherited by a child (AC-7 invariant).
                return mode === 'full-auto' ? 'standard' : mode;
            };
            const childCanDelegate = subagents.enabled === true && childDepth < maxDepth;
        const childSystem = context.buildSystemContent({
            systemPrompt: shared.systemPrompt, agentsMd: shared.agentsMd,
            subagentGuidance: childCanDelegate,
            skillsDirectory: shared.skillsDirectory,
            modelIdentity: { modelName: host.modelName || shared.modelName, providerLabel: host.providerId || shared.providerId || '' }
        });

            let childDelegation = null;
            // v2.4 D: the child owns its own usage accumulator; child runtime adds
            // grandchildren usage into it, and the parent adds this child's total
            // once at the end (never double counted).
            const childUsageTotal = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
            const childCtx = {
                run: childRun, chatId: host.chatId, requestId: childRequestId,
                providerId: host.providerId, modelName: host.modelName,
                emitter: null, controller: node.controller, broker: host.broker, runStore: host.runStore,
                registry: null, workspace: workspace ? { id: workspace.id, name: workspace.name, path: workspace.path } : null,
                toolCtx: null,
                history: [{ role: 'user', content: String(args.task || '') }],
                systemContent: childSystem,
                maxSteps: childMaxSteps, maxToolCallsPerStep: host.maxToolCallsPerStep,
                permissionMode: permission.mode, getEffectivePermissionMode: childEffectiveMode,
                settings, retryMax: host.retryMax, noTools: false, runSandbox: childSandbox,
                enableThinking: shared.enableThinking, temperature: shared.temperature, top_p: shared.top_p,
                max_tokens: shared.max_tokens, maxTokenParameter: shared.maxTokenParameter,
                resolvedModelInfo: shared.resolvedModelInfo, modelEchoReasoning: shared.modelEchoReasoning === true,
                reasoningEffort: shared.reasoningEffort,
                validContextWindow: shared.validContextWindow, explicitMaxTokens: shared.explicitMaxTokens,
                maxResultChars: shared.maxResultChars,
                toolSchemas: [], toolSchemaTokens: 0, currentRunStartIndex: 0,
                modelSupportStore: shared.modelSupportStore,
                endpoint: shared.endpoint, resolvedApiKey: shared.apiKey, resolvedApiKeyForRedaction: shared.apiKey,
                startedAt: Date.now(), depth: childDepth, subagentId: node.subagentId, subagentName: node.name,
                parentRunId,
                consumeSteerMessages: () => manager.consumeSteerMessages(node.key),
                budget: budgetPool ? {
                    pool: budgetPool,
                    owner: 'child',
                    toolCallsLimit: budgetReservation ? budgetReservation.toolCalls : null,
                    tokenBudget,
                    stepsLimit: childMaxSteps
                } : null,
                state: { usageTotal: childUsageTotal }
            };
            if (childCanDelegate) {
                childDelegation = createDelegationRuntime({
                    run: childRun, chatId: host.chatId, requestId: childRequestId,
                    providerId: host.providerId, modelName: host.modelName,
                    depth: childDepth, subagentId: node.subagentId,
                    emitter: null, controller: node.controller, runStore: host.runStore, broker: host.broker,
                    workspace: childCtx.workspace, getPermissionMode: childEffectiveMode,
                    settings, subagents, maxToolCallsPerStep: host.maxToolCallsPerStep, retryMax: host.retryMax,
                    budgetPool,
                    maxSteps: childMaxSteps,
                    shared: { ...shared, reply: shared.reply, usageTotal: childUsageTotal, budgetPool },
                    buildToolSchemas, runChildLoop: host.runChildLoop
                });
            }
            const childEmitter = createAgentEmitter(
                createChildReply(childRequestId, subagentMeta, rootRequestId),
                {
                    chatId: host.chatId, requestId: childRequestId, providerId: host.providerId, modelName: host.modelName,
                    subagentId: node.subagentId, parentRunId, depth: childDepth
                }
            );
            if (childDelegation) childDelegation._setEmitter(childEmitter);
            childCtx.emitter = childEmitter;

            // v2.4 C: parent-timeline progress updates (throttled ≥200ms). Only
            // bounded summary fields leave the child run; text/tool cards/todos
            // stay in the child JSONL.
            let pendingUpdate = null;
            let lastUpdateAt = 0;
            let updateStatus = 'running';
            let updatePhase = '正在准备';
            let updateStep = 0;
            let updateLastTool = '';
            const updateUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
            const sendUpdate = payload => {
                lastUpdateAt = Date.now();
                try { if (currentEmitter) currentEmitter.emit('agent-subagent-update', payload); } catch (_) { /* display only */ }
            };
            const flushUpdate = () => {
                updateTimer = null;
                if (!pendingUpdate || updateEnded) return;
                const payload = pendingUpdate;
                pendingUpdate = null;
                sendUpdate(payload);
            };
            const queueUpdate = (patch = {}) => {
                if (updateEnded) return;
                pendingUpdate = {
                    subagentId: node.subagentId, parentRunId, rootRunId, name: node.name, depth: childDepth,
                    status: updateStatus, step: updateStep, maxSteps: childMaxSteps, phase: updatePhase,
                    ...(updateLastTool ? { lastToolTitle: updateLastTool } : {}),
                    usage: { ...updateUsage },
                    durationMs: Date.now() - startedAt,
                    ...patch
                };
                const wait = lastUpdateAt + UPDATE_THROTTLE_MS - Date.now();
                if (wait <= 0) {
                    if (updateTimer) { clearTimeout(updateTimer); updateTimer = null; }
                    flushUpdate();
                } else if (!updateTimer) {
                    updateTimer = setTimeout(flushUpdate, wait);
                    if (typeof updateTimer.unref === 'function') updateTimer.unref();
                }
            };
            const rawChildEmit = childEmitter.emit;
            childEmitter.emit = function wrappedChildEmit(channel, data = {}) {
                const result = rawChildEmit.call(this, channel, data);
                try {
                    if (channel === 'agent-step-start') {
                        updateStep = Number(data.step) || updateStep || 1;
                        updatePhase = '正在请求模型';
                        updateStatus = updateStatus === 'awaiting_approval' ? 'awaiting_approval' : 'running';
                        queueUpdate();
                    } else if (channel === 'agent-tool-call' || channel === 'agent-tool-start') {
                        updateLastTool = String(data.title || data.tool || '').slice(0, 80);
                        updatePhase = '正在执行工具';
                        updateStatus = 'running';
                        queueUpdate({ step: Number(data.step) || updateStep });
                    } else if (channel === 'agent-approval-request') {
                        updateStatus = 'awaiting_approval';
                        updatePhase = '等待审批';
                        queueUpdate({ step: Number(data.step) || updateStep });
                    } else if (channel === 'agent-approval-resolved') {
                        updateStatus = 'running';
                        updatePhase = '正在执行工具';
                        queueUpdate();
                    } else if (channel === 'agent-step-end') {
                        if (data.usage && typeof data.usage === 'object') {
                            updateUsage.prompt_tokens += Number(data.usage.prompt_tokens) || 0;
                            updateUsage.completion_tokens += Number(data.usage.completion_tokens) || 0;
                            updateUsage.total_tokens += Number(data.usage.total_tokens) || 0;
                        }
                        updatePhase = '正在等待下一步';
                        queueUpdate({ step: Number(data.step) || updateStep, durationMs: Number(data.durationMs) >= 0 ? Number(data.durationMs) : undefined });
                    }
                } catch (_) { /* progress updates are display-only */ }
                return result;
            };

        const childExtraTools = [
            ...(Array.isArray(shared.mcpBridgeDefinitions) ? shared.mcpBridgeDefinitions : []),
            ...(childCanDelegate ? createSubagentTools() : []),
            ...(shared.skillsDirectory ? [createSkillTool()] : [])
        ];
            const childRegistry = createToolRegistry({ extraTools: childExtraTools });
            childCtx.registry = childRegistry;
        childCtx.toolCtx = {
            workspace: childCtx.workspace,
            signal: node.controller.signal,
            settings,
            sandboxPolicy: childSandboxPolicy,
            sandboxProjection: childSandbox,
            runId: childRun.runId,
            spillDir: (host.runStore && host.runStore.baseDir ? spillStore.spillDirFor(childRun.runId, host.runStore.baseDir) : null) || undefined,
            delegation: childDelegation,
            ...(shared.skillsDirectory ? {
                skills: {
                    disabled: Array.isArray(shared.skillsDisabled) ? shared.skillsDisabled : [],
                    options: { workspacePath: workspace ? workspace.path : null }
                }
            } : {})
        };
            // v2.5 fix (V25-2): read_spill stays registered for execution but
            // its schema is withheld until this run actually spills a result
            // (loop.js adds it once); the parent run uses the same gate.
            const childSchemas = buildToolSchemas(childRegistry)
                .filter(schema => !schema || !schema.function || schema.function.name !== 'read_spill');
            childCtx.toolSchemas = childSchemas;
            childCtx.toolSchemaTokens = textBudget.estimateToolSchemas(childSchemas);

            queueUpdate({ status: 'running', step: 0, phase: '正在准备' });
            let driverResult = null;
            let caughtError = null;
            try {
                driverResult = await host.runChildLoop(childCtx);
            } catch (error) {
                caughtError = error;
            }
            try { node.controller.signal.removeEventListener('abort', onChildAbort); } catch (_) {}
            // Stop progress updates before the terminal event: an update must never
            // arrive after agent-subagent-end.
            updateEnded = true;
            if (updateTimer) { clearTimeout(updateTimer); updateTimer = null; }
            pendingUpdate = null;

            const aborted = node.controller.signal.aborted || (caughtError && caughtError.name === 'AbortError');
            const terminalStatus = aborted ? 'cancelled'
                : (caughtError ? 'error' : (driverResult && driverResult.terminalStatus) || 'completed');
            const stopReason = terminalStatus === 'completed' || terminalStatus === 'degraded' ? 'completed'
                : (terminalStatus === 'max_steps' ? 'max_steps'
                    : (terminalStatus === 'budget_exceeded' ? 'budget_exceeded'
                    : (terminalStatus === 'cancelled' ? 'cancelled'
                        : (terminalStatus === 'interrupted' ? 'interrupted' : 'error'))));
            const runStatus = stopReason === 'completed' ? 'completed'
                : (stopReason === 'max_steps' ? 'max_steps'
                    : (stopReason === 'budget_exceeded' ? 'budget_exceeded'
                        : (stopReason === 'cancelled' ? 'cancelled' : (stopReason === 'interrupted' ? 'interrupted' : 'error'))));
            const finalText = (driverResult && typeof driverResult.finalText === 'string' && driverResult.finalText)
                || (childCtx.state && typeof childCtx.state.finalText === 'string' ? childCtx.state.finalText : '');
            const usageTotal = (driverResult && driverResult.usageTotal) || (childCtx.state && childCtx.state.usageTotal)
                || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

            let diagnostic = '';
            if (stopReason === 'max_steps') diagnostic = '子 Agent 已达步数上限（' + childMaxSteps + ' 步）';
            else if (stopReason === 'budget_exceeded') {
                diagnostic = (childCtx.state && typeof childCtx.state.lastWarning === 'string' && childCtx.state.lastWarning)
                    || '子 Agent 超出预算';
            }
            else if (stopReason === 'cancelled') diagnostic = '子 Agent 已停止';
            else if (stopReason === 'interrupted') diagnostic = '子 Agent 被中断';
            else if (stopReason === 'error') {
                diagnostic = providerSchema.redactSecrets(
                    String((caughtError && caughtError.message) || caughtError || '子 Agent 执行失败'), [shared.apiKey]).slice(0, 500);
            }
            let structured;
            if (args.outputSchema) {
                try {
                    const parsed = JSON.parse(finalText);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) structured = parsed;
                } catch (_) { /* mismatch reported by buildSubagentResult */ }
            }
            const built = buildSubagentResult({
                output: finalText, structured,
                outputSchema: args.outputSchema || null,
                stopReason, diagnostic,
                secrets: shared.apiKey ? [shared.apiKey] : [],
                subagentId: node.subagentId, runId: childRun.runId, name: node.name,
                durationMs: Date.now() - startedAt, usage: usageTotal
            });
            if (built.ok !== true && !built.error) {
                built.error = {
                    code: stopReason === 'cancelled' ? 'cancelled'
                        : (stopReason === 'max_steps' ? 'subagent_max_steps'
                            : (stopReason === 'budget_exceeded' ? 'budget_exceeded' : 'subagent_error')),
                    message: built.diagnostic || '子 Agent 执行失败'
                };
            }

            try {
                host.runStore.finishRun(childRun.runId, {
                    status: runStatus, usageTotal, finalText,
                    ...(built.diagnostic ? { error: built.diagnostic } : {})
                });
            } catch (_) { /* finish is idempotent */ }
            // v2.4 D: settle actual child usage back into the shared pool and fold
            // the child's usage (including grandchildren) into the parent's
            // usageTotal exactly once.
            if (budgetPool && budgetReservation) {
                budgetSettled = true;
                budgetPool.settleChild(budgetReservation, {
                    steps: Number(childCtx.state && childCtx.state.stepsUsed) || 0,
                    toolCalls: Number(childCtx.state && childCtx.state.runToolCalls) || 0
                });
            }
            if (shared.usageTotal && typeof shared.usageTotal === 'object') addUsage(shared.usageTotal, usageTotal);
            manager.setSubagentResult(node.key, {
                usage: built.usage, stopReason: built.stopReason, durationMs: built.durationMs, diagnostic: built.diagnostic
            });
            manager.finishSubagent(node.key, runStatus);

            const endPayload = {
                runId: childRun.runId, subagentId: node.subagentId, parentRunId, rootRunId,
                name: node.name, depth: childDepth,
                stopReason: built.stopReason, status: runStatus,
                durationMs: built.durationMs, usage: built.usage,
                outputPreview: previewText(built.output, OUTPUT_PREVIEW_CHARS),
                output: previewText(built.output, OUTPUT_EVENT_PREVIEW_CHARS),
                outputChars: built.output.length, truncated: built.truncated === true,
                ...(built.diagnostic ? { diagnostic: built.diagnostic } : {}),
                ...(built.error ? { errorCode: built.error.code } : {})
            };
            try { if (currentEmitter) currentEmitter.emit('agent-subagent-end', endPayload); } catch (_) { /* display only */ }
            try {
                host.runStore.appendRecord(parentRunId, {
                    type: 'subagent-end', subagentId: node.subagentId, runId: childRun.runId, name: node.name,
                    depth: childDepth, stopReason: built.stopReason, status: runStatus,
                    durationMs: built.durationMs, usage: built.usage,
                    outputChars: built.output.length, truncated: built.truncated === true,
                    ...(built.diagnostic ? { diagnostic: built.diagnostic } : {})
                });
            } catch (_) { /* record is best-effort */ }
            return built;
        };

        try {
            return await runSpawn();
        } catch (error) {
            // v2.4.x cleanup (V24-7): unexpected failure mid-spawn. Never leave
            // a running node, a reserved budget slot or a pending timer behind.
            if (budgetPool && budgetReservation && !budgetSettled) {
                budgetSettled = true;
                try { budgetPool.cancelChild(budgetReservation); } catch (_) {}
            }
            if (node) {
                try { manager.finishSubagent(node.key, 'error'); } catch (_) {}
            }
            if (childRun && childRun.runId) {
                try {
                    host.runStore.finishRun(childRun.runId, {
                        status: 'error',
                        error: providerSchema.redactSecrets(String((error && error.message) || error), [shared.apiKey]).slice(0, 500)
                    });
                } catch (_) { /* finish is idempotent */ }
            }
            return {
                ok: false,
                error: {
                    code: 'subagent_run_failed',
                    message: providerSchema.redactSecrets('子 Agent 执行异常：' + String((error && error.message) || error), [shared.apiKey]).slice(0, 300)
                }
            };
        } finally {
            updateEnded = true;
            if (updateTimer) { clearTimeout(updateTimer); updateTimer = null; }
            if (node && onChildAbort) {
                try { node.controller.signal.removeEventListener('abort', onChildAbort); } catch (_) {}
            }
        }
    }

    function list() {
        return manager.listSubagents(rootRunId).map(node => ({
            subagentId: node.subagentId, name: node.name, depth: node.depth,
            status: node.status, task: node.task || '',
            startedAt: node.startedAt || 0, durationMs: node.durationMs || 0,
            tokenUsage: (node.usage && Number(node.usage.total_tokens)) || 0
        }));
    }

    function resolveTarget(name) {
        const node = manager.findSubagentByName(rootRunId, name);
        if (node) return { ok: true, node };
        if (manager.findSubagentByNameAnywhere(name)) {
            return { ok: false, code: 'not_same_tree', message: '子 Agent「' + name + '」不属于本次任务树，不能通信' };
        }
        return { ok: false, code: 'unknown_subagent', message: '找不到名为「' + name + '」的子 Agent' };
    }

    async function sendMessage(to, message) {
        const target = resolveTarget(to);
        if (!target.ok) return { ok: false, error: { code: target.code, message: target.message } };
        const delivered = manager.deliverSubagentMessage(target.node, message);
        if (!delivered.ok) {
            return {
                ok: false,
                error: { code: delivered.code || 'invalid_arguments', message: delivered.message || '消息未发送' }
            };
        }
        return { ok: true, to, delivery: delivered.delivery };
    }

    async function interrupt(name) {
        const target = resolveTarget(name);
        if (!target.ok) return { ok: false, error: { code: target.code, message: target.message } };
        const node = target.node;
        if (node.status !== 'running') {
            return { ok: false, error: { code: 'already_stopped', message: '子 Agent「' + name + '」已停止（状态：' + node.status + '）' } };
        }
        try { node.controller.abort(); } catch (_) {}
        try { host.broker.cancelRun(node.requestId); } catch (_) {}
        return { ok: true, name, interrupted: true };
    }

    const runtime = {
        depth,
        subagentId: host.subagentId || null,
        getPermissionMode,
        checkSpawn,
        spawn,
        list,
        resolveTarget,
        sendMessage,
        interrupt,
        budget: { maxSteps: childMaxSteps, maxToolCalls: childToolBudget },
        budgetPool,
        _emitter: host.emitter || null,
        _setEmitter(emitter) { this._emitter = emitter; currentEmitter = emitter; }
    };
    return runtime;
}

module.exports = {
    DEFAULT_MAX_SUBAGENTS_PER_ROOT,
    createDelegationRuntime
};
