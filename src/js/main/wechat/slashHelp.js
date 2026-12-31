// Pure slash-command menu & prefix search helpers for WeChat bot.
// Phone WeChat cannot show a native autocomplete popup for third-party bots,
// so sending "/" or "/mo" makes the bot immediately reply with matching commands.
'use strict';

const SLASH_COMMANDS = [
    { cmd: '/help', aliases: ['/start'], desc: '查看完整详细说明', group: 'help' },
    { cmd: '/status', desc: '当前连接、会话、模型与运行状态', group: 'session' },
    { cmd: '/new', usage: '/new [标题]', desc: '新建微信会话', group: 'session' },
    { cmd: '/list', desc: '查看最近对话列表（带序号）', group: 'session' },
    { cmd: '/use', usage: '/use 序号或关键词', desc: '切换当前操作的会话', group: 'session' },
    { cmd: '/model', usage: '/model [序号]', desc: '查看或切换模型', group: 'session' },
    { cmd: '/effort', usage: '/effort 档位', desc: '设置思考强度（如 low/medium/high）', group: 'session' },
    { cmd: '/think', usage: '/think on|off', desc: '开启或关闭思考过程', group: 'session' },
    { cmd: '/context', aliases: ['/ctx'], usage: '/context', desc: '查看当前会话上下文占用（简写 /ctx）', group: 'session' },
    { cmd: '/subagent', usage: '/subagent [on|off]', desc: '查看子智能体状态，或加 on/off 开关', group: 'task' },
    { cmd: '/agents', aliases: ['/subagents'], usage: '/agents', desc: '查看子智能体列表（同 /subagent）', group: 'task' },
    { cmd: '/stop', desc: '停止正在执行的微信任务', group: 'task' },
    { cmd: '/term', usage: '/term 命令', desc: '在工作区执行命令并回显结果', group: 'file' },
    { cmd: '/termstop', desc: '终止正在运行的 /term 命令', group: 'file' },
    { cmd: '/ls', usage: '/ls [子目录]', desc: '查看工作区文件列表', group: 'file' },
    { cmd: '/cat', usage: '/cat 文件路径', desc: '读取工作区文本文件内容', group: 'file' },
    { cmd: '/send', aliases: ['/file'], usage: '/send [路径/序号]', desc: '把文件/图片发回微信（不带参数列出最近产物）', group: 'file' }
];

const ALL_TOKENS = [];
for (const item of SLASH_COMMANDS) {
    ALL_TOKENS.push({ token: item.cmd, item });
    for (const a of (item.aliases || [])) ALL_TOKENS.push({ token: a, item });
}

function buildSlashMenu() {
    return [
        '⌨️ 微信遥控指令菜单',
        '',
        '【会话与模型】',
        '/list — 对话列表 · /use 序号 — 切换会话',
        '/new [标题] — 新建对话 · /status — 当前状态',
        '/model [序号] — 查看/切换模型',
        '/effort 档位 — 思考强度 · /think on|off — 思考开关',
        '/context — 上下文占用（可简写 /ctx）',
        '',
        '【任务与协作】',
        '/stop — 停止正在执行的任务',
        '/subagent — 子智能体状态 · /subagent on|off 开关',
        '/term 命令 — 执行终端命令（/termstop 终止）',
        '/ls [目录] — 文件列表 · /cat 路径 — 读文件',
        '/send [路径或序号] — 发文件/图片回微信',
        '',
        '【审批】收到审批详情后：回复 y 允许 / n 拒绝（也可写「n 原因」）',
        '',
        '💡 用法：发「/」可再次打开本菜单；发「/」加字母（如 /mo）可筛选匹配指令；发「帮助」看完整说明。'
    ].join('\n');
}

// Given raw slash text, returns a reply string for menu/prefix lookup, or null
// when input is an exact command handled by the main switch or not a command.
function resolveSlashHelp(text) {
    if (typeof text !== 'string') return null;
    const trimmed = text.trim();
    if (!trimmed.startsWith('/')) return null;
    const sp = trimmed.search(/\s/);
    const token = (sp < 0 ? trimmed : trimmed.slice(0, sp)).toLowerCase();
    const arg = sp < 0 ? '' : trimmed.slice(sp + 1).trim();

    // Bare "/" (or "/ " with nothing else) -> full compact menu.
    if (token === '/') {
        if (arg) {
            // "/ 关键词" form: treat arg as search term without slash
            const q = arg.toLowerCase().replace(/^\//, '');
            if (q) return formatMatches(findByPrefix('/' + q), q);
        }
        return buildSlashMenu();
    }

    // Never intercept approval shortcuts /y /n here when reached via default:
    if (token === '/y' || token === '/n') {
        return '当前没有等待你审批的请求。任务需要授权时，回复 y 允许一次、n 拒绝（也可写「n 原因」）。';
    }

    // Exact known command (should be handled by switch, not here) -> null
    if (ALL_TOKENS.some(t => t.token === token)) return null;

    // Prefix search (e.g. /mo -> /model, /st -> /status & /stop)
    if (/^\/[a-z0-9_-]{1,32}$/.test(token)) {
        return formatMatches(findByPrefix(token), token.slice(1));
    }
    return null;
}

function findByPrefix(prefix) {
    const out = [];
    const seen = new Set();
    for (const { token, item } of ALL_TOKENS) {
        if (!token.startsWith(prefix)) continue;
        // Only match primary names first; include alias match only if it is the token itself
        if (item.cmd !== token && !token.startsWith(item.cmd)) continue;
        const key = item.cmd;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
    }
    return out;
}

function formatMatches(items, q) {
    if (!items.length) return null; // caller falls back to unknown command message
    const lines = items.slice(0, 8).map(it => `${it.usage || it.cmd} — ${it.desc}`);
    const more = items.length > 8 ? `\n…共 ${items.length} 个，继续输入更多字母缩小范围` : '';
    return `🔎 与「/${q}」匹配的指令（${items.length} 个）：\n` + lines.join('\n') + more + '\n\n直接发送上面完整的指令即可执行；发「/」查看全部指令菜单。';
}

module.exports = { SLASH_COMMANDS, buildSlashMenu, resolveSlashHelp };
