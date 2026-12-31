// v2 Phase B（纯 Agent 化）独立验收单测：
// 1) 静态门禁：src/ 无旧 mode 分支 / 旧入口 / 旧互斥函数残留（仅允许兼容读写字段）；
// 2) B3 旧数据懒兼容：normalizeChatShape / normalizeChats（legacyComparison 只读标记、旧字段不删、幂等）；
// 3) B3 导出：prepareChatsForExport（schemaVersion 2、旧字段保留、不伪造 permissionMode）；
// 4) 权限模块：canUseAgentMode 已删（功能已删），三档权限仍可用。
// 独立于客户端开发维护的 test/unit/agent-*.test.js；只验证公开契约，不重复其断言口径。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '../..');
const srcRoot = path.join(repoRoot, 'src');

function collectSourceFiles(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) collectSourceFiles(full, out);
        else if (/\.(js|html|css)$/i.test(entry.name)) out.push(full);
    }
    return out;
}

function loadRendererHelpers() {
    const context = vm.createContext({
        console,
        state: { chats: [], settings: { providers: [] } },
        document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
        window: { api: {} },
        setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 2, clearInterval: () => {},
        getAllCompanions: () => [], showNotification: () => {}
    });
    for (const file of ['chat.js', 'export.js']) {
        vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', file), 'utf8'), context, { filename: file });
    }
    return context;
}

describe('v2 Phase B 独立验收（静态门禁 + 旧数据兼容 + 导出）', () => {
    test('静态门禁：src/ 无 chat.mode / request.mode / isAgentChat / handleStreamRequest / canUseAgentMode 等分支残留', () => {
        const files = collectSourceFiles(srcRoot).concat([path.join(repoRoot, 'index.html')]);
        const forbidden = [
            { name: 'chat.mode', re: /\bchat\.mode\b/ },
            { name: 'request.mode', re: /\brequest\.mode\b/ },
            { name: 'requestData.mode', re: /\brequestData\.mode\b/ },
            { name: 'isAgentChat', re: /\bisAgentChat\b/ },
            { name: 'handleStreamRequest', re: /\bhandleStreamRequest\b/ },
            { name: 'canUseAgentMode', re: /\bcanUseAgentMode\b/ },
            { name: 'isComparisonStream', re: /\bisComparisonStream\b/ },
            { name: 'enabledMcpServerIds', re: /\benabledMcpServerIds\b/ },
            { name: 'selectedComparisonModels', re: /\bselectedComparisonModels\b/ },
            { name: 'comparisonModels 发送/分栏状态', re: /\bstate\.isComparisonMode\b/ }
        ];
        const hits = [];
        for (const file of files) {
            const text = fs.readFileSync(file, 'utf8');
            for (const rule of forbidden) {
                if (rule.re.test(text)) hits.push(path.relative(repoRoot, file) + ' → ' + rule.name);
            }
        }
        expect(hits).toEqual([]);

        // 允许的兼容读 / 兼容写仍存在：legacyComparison 只读、旧对比字段读取、run/消息内部 mode 标记
        const chatJs = fs.readFileSync(path.join(srcRoot, 'js/chat.js'), 'utf8');
        expect(chatJs).toContain('legacyComparison');
        expect(chatJs).toContain('comparisonModelId');
        const ipcJs = fs.readFileSync(path.join(srcRoot, 'js/main/ipc.js'), 'utf8');
        // v2.1: direct answer removed; every request goes through the Agent loop.
        expect(ipcJs).not.toContain('handleDirectAnswerRequest');
        expect(ipcJs).not.toContain('direct === true');
        expect(ipcJs).toContain('handleAgentRequest');
        const requestsJs = fs.readFileSync(path.join(srcRoot, 'js/requests.js'), 'utf8');
        expect(requestsJs).toContain("mode: 'agent'"); // 消息内部兼容标记（非请求 mode 分支）

        // UI 入口：无模式开关 / 无对比入口 / 无直答下拉 / 无全局新对话按钮与第一屏
        const indexHtml = fs.readFileSync(path.join(repoRoot, 'index.html'), 'utf8');
        for (const id of ['agent-mode-switch', 'agent-mode-toggle', 'agent-mode-chat', 'agent-mode-agent', 'comparison-toggle-btn', 'multi-model-modal',
            'send-options-btn', 'send-option-direct', 'new-chat-btn', 'agent-workspace-firstrun']) {
            expect(indexHtml).not.toContain('id="' + id + '"');
        }
        expect(indexHtml).toContain('workspace-chat-list');
        expect(indexHtml).toContain('id="add-workspace-btn"');
    });

    test('normalizeChatShape / normalizeChats：旧对比会话幂等标 legacyComparison、旧字段不删；v1.2.5 / v1.3.0 普通会话不误标、不写 mode', () => {
        const c = loadRendererHelpers();
        const legacyComparison = {
            id: 'legacy-cmp', title: '旧对比', model: 'p1|m',
            isComparisonMode: true, comparisonModels: ['p1|m', 'p2|m'],
            messages: [
                { role: 'user', content: { content: 'q' } },
                { role: 'assistant', comparisonModelId: 'p1|m', content: { content: 'A' } }
            ]
        };
        c.normalizeChatShape(legacyComparison);
        expect(legacyComparison.legacyComparison).toBe(true);
        expect(legacyComparison.isComparisonMode).toBe(true); // 旧字段保留
        expect(legacyComparison.comparisonModels).toEqual(['p1|m', 'p2|m']);
        expect(legacyComparison.messages[1].comparisonModelId).toBe('p1|m');
        // 幂等
        c.normalizeChatShape(legacyComparison);
        expect(legacyComparison.legacyComparison).toBe(true);

        // PB-S1：即使 comparisonModels 缺失/不足，只要旧 isComparisonMode 为 true 也标只读
        const single = { id: 'one', isComparisonMode: true, comparisonModels: ['p1|m'], messages: [] };
        c.normalizeChatShape(single);
        expect(single.legacyComparison).toBe(true);

        // PB-S1：没有 isComparisonMode 但消息里带 comparisonModelId → 同样标只读
        const mixed = { id: 'mixed', messages: [{ role: 'assistant', comparisonModelId: 'p1|m', content: { content: 'A' } }] };
        c.normalizeChatShape(mixed);
        expect(mixed.legacyComparison).toBe(true);
        expect(mixed).not.toHaveProperty('isComparisonMode'); // 不伪造旧字段

        // v1.2.5 普通会话：无 mode、无 agent 字段 → 不标只读、不补 mode、不破坏消息
        const plain = { id: 'v125', title: '旧会话', model: 'p1|m', messages: [{ role: 'user', content: { content: '旧问题' } }] };
        c.normalizeChats([plain]);
        expect(plain).not.toHaveProperty('legacyComparison');
        expect(plain).not.toHaveProperty('mode');
        expect(plain.messages).toHaveLength(1);

        // v1.3.0 chat.mode:'chat' → 保留原字段，不标只读
        const chatMode = { id: 'v130', mode: 'chat', messages: [] };
        c.normalizeChatShape(chatMode);
        expect(chatMode.mode).toBe('chat');
        expect(chatMode).not.toHaveProperty('legacyComparison');

        // 缺 messages 的旧记录补空数组；非数组输入归一化为 []
        const broken = { id: 'broken' };
        c.normalizeChatShape(broken);
        expect(broken.messages).toEqual([]);
        expect(c.normalizeChats(null)).toEqual([]);
    });

    test('prepareChatsForExport：schemaVersion:2、保留旧对比/旧字段、不伪造 permissionMode', () => {
        const c = loadRendererHelpers();
        const legacy = {
            id: 'legacy-cmp', title: '旧对比', model: 'p1|m',
            isComparisonMode: true, comparisonModels: ['p1|m', 'p2|m'],
            messages: [
                { role: 'user', content: { content: 'q' } },
                { role: 'assistant', comparisonModelId: 'p2|m', content: { content: 'B' } }
            ]
        };
        const plain = { id: 'plain', title: '普通', model: 'p1|m', messages: [{ role: 'user', content: { content: 'hi' } }] };
        const granted = { id: 'granted', title: '全自动', model: 'p1|m', permissionMode: 'full-auto', messages: [] };
        const exported = c.prepareChatsForExport([legacy, plain, granted]);
        expect(exported).toHaveLength(3);
        expect(exported.every(chat => chat.schemaVersion === 2)).toBe(true);

        const outLegacy = exported.find(chat => chat.id === 'legacy-cmp');
        expect(outLegacy.legacyComparison).toBe(true);
        expect(outLegacy.isComparisonMode).toBe(true);
        expect(outLegacy.comparisonModels).toEqual(['p1|m', 'p2|m']);
        expect(outLegacy.messages[1].comparisonModelId).toBe('p2|m');

        const outPlain = exported.find(chat => chat.id === 'plain');
        expect(outPlain).not.toHaveProperty('permissionMode');
        expect(outPlain).not.toHaveProperty('mode');
        expect(outPlain.messages[0].content.content).toBe('hi');

        const outGranted = exported.find(chat => chat.id === 'granted');
        expect(outGranted).not.toHaveProperty('permissionMode'); // PB-A5/S3：会话级权限档不随导出
    });

    test('sanitizeImportedChat（PB-A5）：导入剥离 permissionMode / workspaceSkipped / mcpServerIds；仅保留已注册 workspaceId；旧对比标只读', () => {
        const c = loadRendererHelpers();
        c.state.agentWorkspaces = [{ id: 'ws-1' }];
        const hostile = {
            id: 'imported-hostile', model: 'p1|m', workspaceId: 'ws-1',
            permissionMode: 'full-auto', workspaceSkipped: true, mcpServerIds: ['everything'],
            isComparisonMode: true, comparisonModels: ['p1|m', 'p2|m'],
            messages: [{ role: 'user', content: { content: 'q' } }]
        };
        c.sanitizeImportedChat(hostile);
        expect(hostile).not.toHaveProperty('permissionMode');
        expect(hostile).not.toHaveProperty('workspaceSkipped');
        expect(hostile).not.toHaveProperty('mcpServerIds');
        expect(hostile.workspaceId).toBe('ws-1'); // 已注册工作区保留
        expect(hostile.legacyComparison).toBe(true);
        expect(hostile.isComparisonMode).toBe(true); // 旧字段保留

        const unknownWorkspace = { id: 'imported-unknown-ws', workspaceId: 'ws-not-registered', messages: [] };
        c.sanitizeImportedChat(unknownWorkspace);
        expect(unknownWorkspace).not.toHaveProperty('workspaceId');
        expect(unknownWorkspace.messages).toEqual([]);
    });

    test('权限模块：canUseAgentMode 已移除（功能已删），三档权限仍按设计工作', () => {
        const permissions = require('../../src/js/main/agent/permissions');
        expect(permissions.canUseAgentMode).toBeUndefined();
        expect([...permissions.PERMISSION_MODES]).toEqual(['readonly', 'standard', 'full-auto']);
        const writeDef = { name: 'write_file', source: 'builtin', permission: 'ask' };
        const readDef = { name: 'read_file', source: 'builtin', permission: 'auto' };
        const mcpDef = { name: 'mcp__s__t', source: 'mcp', permission: 'ask' };
        const ask = { permission: 'ask', requiresApproval: true };
        expect(permissions.evaluatePermissionMode('readonly', ask, writeDef)).toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        expect(permissions.evaluatePermissionMode('readonly', ask, mcpDef)).toMatchObject({ decision: 'deny' });
        expect(permissions.evaluatePermissionMode('readonly', { permission: 'auto', requiresApproval: false }, readDef)).toBeNull();
        expect(permissions.evaluatePermissionMode('full-auto', ask, writeDef)).toMatchObject({ decision: 'auto_full' });
        expect(permissions.evaluatePermissionMode('full-auto', ask, mcpDef)).toMatchObject({ decision: 'auto_full' }); // full-auto 自动放行 MCP
        expect(permissions.evaluatePermissionMode('standard', ask, writeDef)).toBeNull();
    });
});
