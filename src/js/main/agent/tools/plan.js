// v2.2 M3: todo_write — a display-only todo list for the builtin Agent.
// It never touches files, never blocks execution, never asks for approval and
// never changes permission / step limits. Validation is deliberately strict:
// malformed todo payloads are rejected with invalid_arguments and do not
// change any state.
'use strict';

const MAX_ITEMS = 12;
const MIN_ITEMS = 1;
const MAX_TEXT_CHARS = 200;
const MAX_ID_CHARS = 40;
const MAX_EXPLANATION_CHARS = 500;
const STATUSES = Object.freeze(['pending', 'in_progress', 'completed']);

function charLength(value) {
    return Array.from(String(value == null ? '' : value)).length;
}

function invalid(message) {
    return { ok: false, error: { code: 'invalid_arguments', message } };
}

function prepareTodoWrite(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : null;
    if (!args) return invalid('todo_write 参数必须是对象');
    const rawItems = args.items;
    if (!Array.isArray(rawItems)) return invalid('items 必须是数组');
    if (rawItems.length < MIN_ITEMS || rawItems.length > MAX_ITEMS) {
        return invalid('items 数量必须在 ' + MIN_ITEMS + '–' + MAX_ITEMS + ' 项之间');
    }
    const items = [];
    const seenIds = new Set();
    let inProgress = 0;
    for (let index = 0; index < rawItems.length; index += 1) {
        const raw = rawItems[index];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('items[' + index + '] 必须是对象');
        const text = typeof raw.text === 'string' ? raw.text.trim() : '';
        if (!text) return invalid('items[' + index + '].text 不能为空');
        if (charLength(text) > MAX_TEXT_CHARS) return invalid('items[' + index + '].text 不能超过 ' + MAX_TEXT_CHARS + ' 字');
        if (!STATUSES.includes(raw.status)) return invalid('items[' + index + '].status 必须是 pending / in_progress / completed');
        if (raw.status === 'in_progress') inProgress += 1;
        let id = typeof raw.id === 'string' ? raw.id.trim() : '';
        if (id && charLength(id) > MAX_ID_CHARS) return invalid('items[' + index + '].id 不能超过 ' + MAX_ID_CHARS + ' 字');
        if (!id) id = 't' + (index + 1);
        if (seenIds.has(id)) return invalid('items[' + index + '].id 重复：' + id);
        seenIds.add(id);
        items.push({ id, text, status: raw.status });
    }
    if (inProgress > 1) return invalid('最多只能有 1 个 in_progress 项');
    let explanation = '';
    if (args.explanation != null) {
        if (typeof args.explanation !== 'string') return invalid('explanation 必须是字符串');
        explanation = args.explanation.trim();
        if (charLength(explanation) > MAX_EXPLANATION_CHARS) return invalid('explanation 不能超过 ' + MAX_EXPLANATION_CHARS + ' 字');
    }
    const normalized = { items, ...(explanation ? { explanation } : {}) };
    return {
        ok: true,
        args: normalized,
        displayArgs: normalized,
        target: { operation: 'todo' },
        operation: 'todo',
        impact: '仅更新待办清单展示，不会修改文件或执行命令。'
    };
}

function executeTodoWrite(args) {
    return { ok: true, items: args.items, ...(args.explanation ? { explanation: args.explanation } : {}) };
}

function createTodoWriteTool() {
    return {
        name: 'todo_write',
        title: '更新待办清单',
        description: '维护当前任务的待办清单，仅用于向用户展示进度。复杂任务可随时更新；不是审批，也不控制执行。',
        parameters: {
            type: 'object',
            properties: {
                items: {
                    type: 'array', minItems: MIN_ITEMS, maxItems: MAX_ITEMS,
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', maxLength: MAX_ID_CHARS },
                            text: { type: 'string', maxLength: MAX_TEXT_CHARS },
                            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }
                        },
                        required: ['text', 'status']
                    }
                },
                explanation: { type: 'string', maxLength: MAX_EXPLANATION_CHARS }
            },
            required: ['items']
        },
        permission: 'auto',
        risk: 'read',
        mutating: false,
        source: 'builtin',
        prepare: prepareTodoWrite,
        execute: executeTodoWrite
    };
}

module.exports = {
    MAX_ITEMS, MIN_ITEMS, MAX_TEXT_CHARS, MAX_ID_CHARS, MAX_EXPLANATION_CHARS,
    prepareTodoWrite, executeTodoWrite, createTodoWriteTool
};
