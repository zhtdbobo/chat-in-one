// v2.4 B: delegation tools (subagent / list_agents / send_message /
// interrupt_agent). Definitions are injected through the registry's
// `extraTools` mechanism (never registered as builtin tools), so the builtin
// allowlists, full-auto auto-approval and readonly exact allow-list stay
// untouched. Runtime behaviour (spawn / tree / cancel) lives in the loop's
// `toolCtx.delegation` object; this module only validates arguments and
// forwards to it.
'use strict';

const { resolveSubagentPermission } = require('../permissions');

const TASK_MAX_CHARS = 2000;
const NAME_MAX_CHARS = 24;
const MESSAGE_MAX_CHARS = 2000;
const TASK_PREVIEW_CHARS = 500;
const MAX_LIST_ITEMS = 32;
const LIST_ITEM_TASK_CHARS = 400;
const OUTPUT_SCHEMA_MAX_BYTES = 32 * 1024;
const MODES = Object.freeze(['readonly', 'standard', 'full-auto']);
const MODE_LABELS = Object.freeze({ readonly: '只读', standard: '标准', 'full-auto': '全自动' });

function charLength(value) {
    return Array.from(String(value == null ? '' : value)).length;
}

function invalid(code, message) {
    return { ok: false, error: { code, message } };
}

function stripControl(value) {
    return String(value == null ? '' : value)
        .replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')
        .trim();
}

function modeLabel(mode) {
    return MODE_LABELS[mode] || String(mode || '');
}

// --- subagent ---------------------------------------------------------------

function prepareSubagent(rawArgs, ctx) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : null;
    if (!args) return invalid('invalid_arguments', 'subagent 参数必须是对象');
    const task = typeof args.task === 'string' ? args.task.trim() : '';
    if (!task) return invalid('invalid_arguments', 'task 不能为空');
    if (charLength(task) > TASK_MAX_CHARS) return invalid('invalid_arguments', 'task 不能超过 ' + TASK_MAX_CHARS + ' 字');
    const name = typeof args.name === 'string' ? stripControl(args.name) : '';
    if (!name) return invalid('invalid_arguments', 'name 不能为空');
    if (charLength(name) > NAME_MAX_CHARS) return invalid('invalid_arguments', 'name 不能超过 ' + NAME_MAX_CHARS + ' 字');
    const modeRaw = args.mode === undefined || args.mode === null || args.mode === '' ? undefined : args.mode;
    if (modeRaw !== undefined && !MODES.includes(modeRaw)) {
        return invalid('invalid_arguments', 'mode 只能是 readonly 或 standard');
    }
    let outputSchema = null;
    if (args.outputSchema !== undefined && args.outputSchema !== null) {
        if (typeof args.outputSchema !== 'object' || Array.isArray(args.outputSchema)) {
            return invalid('invalid_arguments', 'outputSchema 必须是 JSON Schema 对象');
        }
        let serialized;
        try { serialized = JSON.stringify(args.outputSchema); }
        catch (_) { return invalid('invalid_arguments', 'outputSchema 无法序列化'); }
        if (Buffer.byteLength(serialized, 'utf8') > OUTPUT_SCHEMA_MAX_BYTES) return invalid('invalid_arguments', 'outputSchema 不能超过 32KB');
        outputSchema = JSON.parse(serialized);
    }
    const delegation = ctx && ctx.delegation;
    if (!delegation || typeof delegation.spawn !== 'function') {
        return invalid('subagent_unavailable', '当前运行不支持委派子 Agent');
    }
    const permission = resolveSubagentPermission(delegation.getPermissionMode(), modeRaw);
    if (!permission.ok) return invalid(permission.code || 'invalid_arguments', permission.message || '权限档位无效');
    // Pre-approval gates: duplicate name / depth / concurrency / per-root cap
    // are reported before the approval card so the model gets a clear error
    // and the user is never asked for a call that cannot run.
    const gate = typeof delegation.checkSpawn === 'function'
        ? delegation.checkSpawn({ name, mode: permission.mode })
        : { ok: true };
    if (!gate.ok) return invalid(gate.code || 'subagent_limit', gate.message || '无法启动子 Agent');
    const budget = delegation.budget && typeof delegation.budget === 'object'
        ? delegation.budget
        : { maxSteps: 12, maxToolCalls: 60 };
    const workspace = ctx && ctx.workspace
        ? { id: ctx.workspace.id || '', name: ctx.workspace.name || '', path: ctx.workspace.path || '' }
        : null;
    const taskPreview = task.length > TASK_PREVIEW_CHARS ? task.slice(0, TASK_PREVIEW_CHARS) + '…' : task;
    const launch = {
        name,
        taskPreview,
        taskChars: task.length,
        requestedMode: modeRaw || permission.parentPermissionMode,
        mode: permission.mode,
        permissionTightened: permission.permissionTightened === true,
        parentPermissionMode: permission.parentPermissionMode,
        budget: { maxSteps: Number(budget.maxSteps) || 12, maxToolCalls: Number(budget.maxToolCalls) || 60 },
        workspace,
        depth: Number.isInteger(delegation.depth) ? delegation.depth + 1 : 1,
        outputSchema: !!outputSchema
    };
    const normalized = {
        name, task,
        ...(modeRaw !== undefined ? { mode: modeRaw } : {}),
        ...(outputSchema ? { outputSchema } : {})
    };
    const budgetText = '步数 ≤ ' + launch.budget.maxSteps + '、工具调用 ≤ ' + launch.budget.maxToolCalls + '、token ≤ 父剩余 50%';
    return {
        ok: true,
        args: normalized,
        displayArgs: {
            name, mode: permission.mode, requestedMode: launch.requestedMode,
            taskPreview, taskChars: task.length, outputSchema: launch.outputSchema
        },
        target: {
            name, mode: permission.mode, requestedMode: launch.requestedMode,
            permissionTightened: permission.permissionTightened === true,
            parentPermissionMode: permission.parentPermissionMode,
            task: taskPreview, operation: 'subagent',
            budget: launch.budget,
            ...(workspace && workspace.name ? { workspaceName: workspace.name } : {})
        },
        operation: 'subagent',
        impact: '将启动子 Agent「' + name + '」执行任务：权限档位「' + modeLabel(permission.mode) + '」'
            + (permission.permissionTightened ? '（已收紧）' : '') + '；预计预算 ' + budgetText
            + '；同一工作区、独立上下文；会额外消耗 token。',
        subagent: launch
    };
}

async function executeSubagent(args, ctx) {
    const delegation = ctx && ctx.delegation;
    if (!delegation || typeof delegation.spawn !== 'function') {
        return { ok: false, error: { code: 'subagent_unavailable', message: '当前运行不支持委派子 Agent' } };
    }
    return delegation.spawn(args);
}

// --- list_agents -------------------------------------------------------------

function prepareListAgents(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    return {
        ok: true,
        args: {},
        displayArgs: {},
        target: { operation: 'list_agents' },
        operation: 'list_agents',
        impact: '仅列出同树子 Agent 的状态，不会修改文件或执行命令。'
    };
}

async function executeListAgents(args, ctx) {
    const delegation = ctx && ctx.delegation;
    const list = delegation && typeof delegation.list === 'function' ? delegation.list() : [];
    const agents = (Array.isArray(list) ? list : []).slice(0, MAX_LIST_ITEMS).map(item => ({
        subagentId: String(item.subagentId || '').slice(0, 80),
        name: String(item.name || '').slice(0, 80),
        depth: Number.isInteger(item.depth) ? item.depth : 1,
        status: String(item.status || 'running').slice(0, 40),
        task: String(item.task || '').slice(0, LIST_ITEM_TASK_CHARS),
        startedAt: Number(item.startedAt) || 0,
        durationMs: Number(item.durationMs) || 0,
        tokenUsage: Number(item.tokenUsage) || 0
    }));
    return { ok: true, agents };
}

// --- send_message ------------------------------------------------------------

function prepareSendMessage(rawArgs, ctx) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : null;
    if (!args) return invalid('invalid_arguments', 'send_message 参数必须是对象');
    const to = typeof args.to === 'string' ? stripControl(args.to) : '';
    if (!to) return invalid('invalid_arguments', 'to 不能为空');
    if (charLength(to) > 80) return invalid('invalid_arguments', 'to 不能超过 80 字');
    const message = typeof args.message === 'string' ? args.message.trim() : '';
    if (!message) return invalid('invalid_arguments', 'message 不能为空');
    if (charLength(message) > MESSAGE_MAX_CHARS) return invalid('invalid_arguments', 'message 不能超过 ' + MESSAGE_MAX_CHARS + ' 字');
    const delegation = ctx && ctx.delegation;
    if (!delegation || typeof delegation.resolveTarget !== 'function') {
        return invalid('subagent_unavailable', '当前运行不支持子 Agent 通信');
    }
    const target = delegation.resolveTarget(to);
    if (!target || target.ok !== true) {
        return invalid((target && target.code) || 'unknown_subagent', (target && target.message) || ('找不到名为「' + to + '」的子 Agent'));
    }
    const normalized = { to, message };
    return {
        ok: true,
        args: normalized,
        displayArgs: normalized,
        target: { to, operation: 'message' },
        operation: 'message',
        impact: '将向子 Agent「' + to + '」发送一条消息（≤2000 字）：运行中的子 Agent 会在下一步开始时收到，已结束的进入排队。'
    };
}

async function executeSendMessage(args, ctx) {
    const delegation = ctx && ctx.delegation;
    if (!delegation || typeof delegation.sendMessage !== 'function') {
        return { ok: false, error: { code: 'subagent_unavailable', message: '当前运行不支持子 Agent 通信' } };
    }
    return delegation.sendMessage(args.to, args.message);
}

// --- interrupt_agent ---------------------------------------------------------

function prepareInterruptAgent(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : null;
    if (!args) return invalid('invalid_arguments', 'interrupt_agent 参数必须是对象');
    const name = typeof args.name === 'string' ? stripControl(args.name) : '';
    if (!name) return invalid('invalid_arguments', 'name 不能为空');
    if (charLength(name) > NAME_MAX_CHARS) return invalid('invalid_arguments', 'name 不能超过 ' + NAME_MAX_CHARS + ' 字');
    return {
        ok: true,
        args: { name },
        displayArgs: { name },
        target: { name, operation: 'interrupt' },
        operation: 'interrupt',
        impact: '将停止子 Agent「' + name + '」：取消其运行与挂起审批；已结束的子 Agent 不会被再次停止。'
    };
}

async function executeInterruptAgent(args, ctx) {
    const delegation = ctx && ctx.delegation;
    if (!delegation || typeof delegation.interrupt !== 'function') {
        return { ok: false, error: { code: 'subagent_unavailable', message: '当前运行不支持停止子 Agent' } };
    }
    return delegation.interrupt(args.name);
}

// --- definitions -------------------------------------------------------------

function createSubagentTools() {
    return [
        {
            name: 'subagent',
            title: '启动子 Agent',
            description: '把一段独立任务交给子 Agent 执行并等待结果。子 Agent 使用更严格的权限、同一工作区、独立上下文（看不到本对话，只能看到你给的任务说明）；适合并行调研、独立代码审查、可拆分的子任务。启动前需要用户批准一次。',
            parameters: {
                type: 'object',
                properties: {
                    task: { type: 'string', description: '完整、自包含的任务说明（子 Agent 看不到父对话；≤2000 字）' },
                    name: { type: 'string', description: '子 Agent 名称，1–24 字，同一次运行内唯一' },
                    mode: { type: 'string', enum: ['readonly', 'standard'], description: '请求的权限档，只能更严格，默认继承父档位；full-auto 永不继承' },
                    outputSchema: { type: 'object', description: '可选 JSON Schema，要求子 Agent 返回结构化结果' }
                },
                required: ['task', 'name']
            },
            permission: 'ask',
            risk: 'command',
            mutating: false,
            source: 'subagent',
            prepare: prepareSubagent,
            execute: executeSubagent
        },
        {
            name: 'list_agents',
            title: '列出子 Agent',
            description: '列出同一次任务树中已创建的子 Agent 及其状态、任务摘要、耗时与 token 用量。',
            parameters: { type: 'object', properties: {} },
            permission: 'auto',
            risk: 'read',
            mutating: false,
            source: 'subagent',
            prepare: prepareListAgents,
            execute: executeListAgents
        },
        {
            name: 'send_message',
            title: '发送消息给子 Agent',
            description: '向同树中指定名称的子 Agent 发送一条消息（≤2000 字）。运行中的子 Agent 会在下一步开始时收到；已结束的子 Agent 只进入排队。',
            parameters: {
                type: 'object',
                properties: {
                    to: { type: 'string', description: '目标子 Agent 名称（同一任务树内）' },
                    message: { type: 'string', description: '消息内容，≤2000 字' }
                },
                required: ['to', 'message']
            },
            permission: 'auto',
            risk: 'read',
            mutating: false,
            source: 'subagent',
            prepare: prepareSendMessage,
            execute: executeSendMessage
        },
        {
            name: 'interrupt_agent',
            title: '停止子 Agent',
            description: '停止同树中指定名称的子 Agent（取消其运行与挂起审批）。幂等：已结束的子 Agent 返回 already_stopped。',
            parameters: {
                type: 'object',
                properties: {
                    name: { type: 'string', description: '目标子 Agent 名称（同一任务树内）' }
                },
                required: ['name']
            },
            permission: 'ask',
            risk: 'command',
            mutating: false,
            source: 'subagent',
            prepare: prepareInterruptAgent,
            execute: executeInterruptAgent
        }
    ];
}

module.exports = {
    TASK_MAX_CHARS,
    NAME_MAX_CHARS,
    MESSAGE_MAX_CHARS,
    TASK_PREVIEW_CHARS,
    MAX_LIST_ITEMS,
    OUTPUT_SCHEMA_MAX_BYTES,
    MODES,
    prepareSubagent,
    executeSubagent,
    prepareListAgents,
    executeListAgents,
    prepareSendMessage,
    executeSendMessage,
    prepareInterruptAgent,
    executeInterruptAgent,
    createSubagentTools
};
