// v2.5 B: read_spill({id, offset?, limit?}) — read a spilled tool result in
// safe character slices. Read-only, permission auto, no approval; only reads
// the current run's own spill directory (never workspace files).
'use strict';

const spill = require('../spill');

function invalid(message) {
    return { ok: false, error: { code: 'invalid_arguments', message } };
}

function looksLikeTraversal(id) {
    return typeof id === 'string' && (id.includes('\0') || id.includes('..') || id.includes('/') || id.includes('\\') || require('node:path').isAbsolute(id));
}

function prepareReadSpill(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : null;
    if (!args) return invalid('read_spill 参数必须是对象');
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) return { ok: false, error: { code: 'invalid_spill_id', message: '缺少 spillId' } };
    if (looksLikeTraversal(id)) return { ok: false, error: { code: 'outside_spill_dir', message: 'spillId 不能包含路径' } };
    if (!spill.isValidSpillId(id)) return { ok: false, error: { code: 'invalid_spill_id', message: '无效的 spillId：' + id.slice(0, 80) } };
    let offset;
    let limit;
    if (args.offset !== undefined) {
        if (!Number.isInteger(args.offset) || args.offset < 0) return invalid('offset 必须是非负整数');
        offset = args.offset;
    }
    if (args.limit !== undefined) {
        if (!Number.isInteger(args.limit) || args.limit < 1) return invalid('limit 必须是正整数');
        limit = Math.min(spill.READ_SPILL_MAX_LIMIT, args.limit);
    }
    const normalized = { id, ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}) };
    return {
        ok: true,
        args: normalized,
        displayArgs: normalized,
        target: { id, ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}), operation: 'read_spill' },
        operation: 'read_spill',
        impact: '读取已落盘的工具结果片段（只读，不访问工作区文件）。'
    };
}

function executeReadSpill(args, ctx) {
    const runId = ctx && (ctx.runId || (ctx.skills && ctx.skills.runId));
    const spillDir = ctx && ctx.spillDir ? ctx.spillDir : undefined;
    return spill.readSpill(runId, args && args.id, {
        offset: args && args.offset,
        limit: args && args.limit,
        ...(spillDir ? { spillDir } : {})
    });
}

function createReadSpillTool() {
    return {
        name: 'read_spill',
        title: '读取落盘结果',
        description: '分段读取已落盘的工具结果（spillId 来自工具结果的 spillId 字段）。',
        parameters: {
            type: 'object',
            properties: {
                id: { type: 'string', description: 'spillId，例如 sp-1' },
                offset: { type: 'integer', description: '起始字符偏移，默认 0' },
                limit: { type: 'integer', description: '本次读取字符数，默认 4000，最大 8000' }
            },
            required: ['id']
        },
        permission: 'auto',
        risk: 'read',
        mutating: false,
        source: 'builtin',
        prepare: prepareReadSpill,
        execute: executeReadSpill
    };
}

module.exports = {
    prepareReadSpill,
    executeReadSpill,
    createReadSpillTool
};
