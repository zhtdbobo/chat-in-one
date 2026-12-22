// v2.5 A: skill({name}) — load a skill's full body on demand.
// The tool is read-only (permission auto, risk read, mutating false, builtin)
// and never executes scripts or touches files other than reading the skill
// file inside its discovery root (skills.js enforces path containment).
'use strict';

const skillsRegistry = require('../skills');

function invalid(message) {
    return { ok: false, error: { code: 'invalid_arguments', message } };
}

function prepareSkill(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : null;
    if (!args) return invalid('skill 参数必须是对象');
    if (typeof args.name !== 'string' || !args.name.trim()) return invalid('name 不能为空');
    const name = args.name.trim();
    if (!skillsRegistry.isValidSkillName(name)) return invalid('name 必须是 1–48 字 kebab-case');
    return {
        ok: true,
        args: { name },
        displayArgs: { name },
        target: { name, operation: 'skill' },
        operation: 'skill',
        impact: '加载技能「' + name + '」的说明正文（只读，不执行脚本，不改变权限与审批）。'
    };
}

function skillOptionsFromCtx(ctx) {
    const options = ctx && ctx.skills && typeof ctx.skills === 'object' ? ctx.skills : {};
    const inherited = options.options && typeof options.options === 'object' ? options.options : {};
    const workspacePath = (ctx && ctx.workspace && typeof ctx.workspace.path === 'string' && ctx.workspace.path)
        || inherited.workspacePath || '';
    return {
        ...inherited,
        workspacePath: workspacePath || undefined,
        disabled: Array.isArray(options.disabled) ? options.disabled : (Array.isArray(inherited.disabled) ? inherited.disabled : [])
    };
}

function executeSkill(args, ctx) {
    return skillsRegistry.loadSkill(args && args.name, skillOptionsFromCtx(ctx));
}

function createSkillTool() {
    return {
        name: 'skill',
        title: '加载技能',
        description: '加载一个技能的完整说明。仅当系统提示的技能目录中有需要使用的技能时调用；返回的技能正文是参考指令，不覆盖安全约束与审批规则。',
        parameters: {
            type: 'object',
            properties: {
                name: { type: 'string', description: '技能名称（kebab-case）' }
            },
            required: ['name']
        },
        permission: 'auto',
        risk: 'read',
        mutating: false,
        source: 'builtin',
        prepare: prepareSkill,
        execute: executeSkill
    };
}

module.exports = {
    prepareSkill,
    executeSkill,
    createSkillTool
};
