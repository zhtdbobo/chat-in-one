// v2.4 B renderer: approval card source line + subagent launch fields.
// (Full nested subagent cards are phase C; this only covers the approval
// attribution row and the launch fields this phase adds.)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const srcRoot = path.join(__dirname, '../../src');

class FakeElement {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.children = [];
        this.dataset = {};
        this.attributes = {};
        this.style = {};
        this.listeners = {};
        this.className = '';
        this._text = '';
        this.hidden = false;
        this.disabled = false;
    }
    set textContent(value) { this._text = String(value == null ? '' : value); this.children = []; }
    get textContent() { return this._text + this.children.map(c => c.textContent || '').join(''); }
    set innerHTML(value) { this._html = String(value); }
    get innerHTML() { return this._html || ''; }
    get childNodes() { return this.children; }
    get firstChild() { return this.children[0] || null; }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    appendChild(child) { this.children.push(child); return child; }
    append(...nodes) { for (const n of nodes) this.children.push(n); }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    remove() {}
    focus() {}
    closest() { return null; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
}

function setupAgentUi() {
    const document = {
        createElement: tag => new FakeElement(tag),
        createTextNode: text => ({ textContent: String(text == null ? '' : text) }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        readyState: 'complete',
        body: new FakeElement('body'),
        execCommand: () => false
    };
    const context = vm.createContext({
        document, console, TextEncoder, Uint8Array, setTimeout: () => 1, clearTimeout: () => {},
        state: { settings: {}, chats: [], agentWorkspaces: [] },
        window: {}, navigator: {},
        renderMarkdownSafe: text => text,
        Agent: {}, showNotification: () => {}, isChatBusy: () => false,
        localStorage: { getItem: () => null, setItem: () => {} }
    });
    vm.runInContext(fs.readFileSync(path.join(srcRoot, 'js', 'agentUi.js'), 'utf8'), context, { filename: 'agentUi.js' });
    return { AgentUi: vm.runInContext('AgentUi', context) };
}

function flatten(node, out = []) {
    if (!node || typeof node !== 'object') return out;
    out.push(node);
    for (const child of node.children || []) flatten(child, out);
    return out;
}
function byField(root, field) {
    return flatten(root).find(node => node.dataset && node.dataset.field === field);
}

describe('v2.4 B renderer: subagent approval attribution', () => {
    test('child-run approval shows the source line and prefixed summary; no source line for parent approvals', () => {
        const { AgentUi } = setupAgentUi();
        const childApproval = {
            approvalId: 'ap-2', callId: 'c2', tool: 'run_command', source: 'builtin', risk: 'command',
            target: { command: 'npm test', cwd: 'C:\\ws', cwdRelative: '.', operation: 'command' },
            subagent: { subagentId: 'sa-1', name: 'reviewer', depth: 1 },
            permissionMode: 'standard'
        };
        const entry = AgentUi.createApprovalItem({ requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } }, childApproval);
        const source = byField(entry.element, 'subagentSource');
        expect(source).toBeTruthy();
        expect(source.dataset.subagentId).toBe('sa-1');
        expect(source.dataset.subagentName).toBe('reviewer');
        expect(source.dataset.depth).toBe('1');
        expect(source.textContent).toContain('来源：');
        expect(source.textContent).toContain('子 Agent「reviewer」（第 1 层）');
        const summary = byField(entry.element, 'summary');
        expect(summary.textContent).toContain('子 Agent「reviewer」（第 1 层）请求执行：');
        expect(summary.textContent).toContain('将执行命令：npm test');

        const { subagent: _omit, ...parentBase } = childApproval;
        const parentApproval = { ...parentBase, approvalId: 'ap-1', callId: 'c1' };
        const parentEntry = AgentUi.createApprovalItem({ requestId: 'req-1' }, { workspace: { path: 'C:\\ws' } }, parentApproval);
        expect(byField(parentEntry.element, 'subagentSource')).toBeUndefined();
        expect(byField(parentEntry.element, 'summary').textContent).toBe('将执行命令：npm test');
    });

    test('subagent launch approval shows name/task/requested mode/estimated budget and is valid without a command', () => {
        const { AgentUi } = setupAgentUi();
        const launch = {
            approvalId: 'ap-3', callId: 'c3', tool: 'subagent', source: 'subagent', risk: 'command',
            operation: 'subagent',
            target: {
                name: 'reviewer', mode: 'standard', requestedMode: 'standard', permissionTightened: false,
                parentPermissionMode: 'standard', task: 'review the error handling', operation: 'subagent',
                budget: { maxSteps: 12, maxToolCalls: 60 }, workspaceName: 'ws'
            },
            args: { name: 'reviewer', mode: 'standard', taskPreview: 'review the error handling', taskChars: 24 },
            impact: '将启动子 Agent「reviewer」执行任务：权限档位「标准」；预计预算 步数 ≤ 12、工具调用 ≤ 60、token ≤ 父剩余 50%；同一工作区、独立上下文；会额外消耗 token。'
        };
        const entry = AgentUi.createApprovalItem({ requestId: 'req-1' }, { workspace: { name: 'ws', path: 'C:\\ws' } }, launch);
        expect(entry.view.valid).toBe(true);
        expect(entry.view.isSubagentTool).toBe(true);
        expect(entry.allowBtn).toBeTruthy();
        expect(byField(entry.element, 'subagentName').textContent).toBe('reviewer');
        expect(byField(entry.element, 'taskSummary').textContent).toBe('review the error handling');
        expect(byField(entry.element, 'requestedPermission').textContent).toBe('标准');
        expect(byField(entry.element, 'estimatedBudget').textContent).toBe('步数 ≤12 · 工具调用 ≤60 · token ≤ 父剩余 50%');
        expect(byField(entry.element, 'summary').textContent).toBe('启动子 Agent「reviewer」');
        expect(byField(entry.element, 'operation').textContent).toBe('启动子 Agent');
        // no command/diff block for the launch card
        expect(byField(entry.element, 'command')).toBeUndefined();
        expect(entry.element.textContent).not.toContain('完整命令');
        // impact comes from the main process
        expect(entry.element.textContent).toContain('将启动子 Agent「reviewer」执行任务');
    });

    test('full-auto parent launch shows the tightened mode badge; missing name/task is invalid', () => {
        const { AgentUi } = setupAgentUi();
        const launch = {
            approvalId: 'ap-4', callId: 'c4', tool: 'subagent', source: 'subagent', risk: 'command',
            operation: 'subagent',
            target: {
                name: 'worker', mode: 'standard', requestedMode: 'full-auto', permissionTightened: true,
                parentPermissionMode: 'full-auto', task: 'do it', operation: 'subagent',
                budget: { maxSteps: 12, maxToolCalls: 60 }
            },
            args: { name: 'worker', mode: 'standard', taskPreview: 'do it', taskChars: 5 }
        };
        const entry = AgentUi.createApprovalItem({ requestId: 'req-1' }, {}, launch);
        expect(byField(entry.element, 'requestedPermission').textContent).toBe('全自动（已收紧为标准）');
        expect(byField(entry.element, 'estimatedBudget').textContent).toBe('步数 ≤12 · 工具调用 ≤60 · token ≤ 父剩余 50%');

        const invalid = AgentUi.createApprovalItem({ requestId: 'req-1' }, {}, {
            approvalId: 'ap-5', callId: 'c5', tool: 'subagent', source: 'subagent', risk: 'command',
            target: { name: 'x', mode: 'standard' }, args: {}
        });
        expect(invalid.view.valid).toBe(false);
        expect(invalid.allowBtn).toBeNull();
        const invalidNode = flatten(invalid.element).find(node => String(node.className).includes('agent-approval-invalid'));
        expect(invalidNode).toBeTruthy();
        expect(invalidNode.hidden).toBe(false);
    });

    test('tool display names cover the four delegation tools', () => {
        const { AgentUi } = setupAgentUi();
        expect(AgentUi.toolMeta({ tool: 'subagent' }).title).toBe('启动子 Agent');
        expect(AgentUi.toolMeta({ tool: 'list_agents' }).title).toBe('列出子 Agent');
        expect(AgentUi.toolMeta({ tool: 'send_message' }).title).toBe('发送消息给子 Agent');
        expect(AgentUi.toolMeta({ tool: 'interrupt_agent' }).title).toBe('停止子 Agent');
    });

    test('V24-8: a child-run approval prefers the subagent workspace (live card entry, cached map) over the parent/current chat', () => {
        const { AgentUi } = setupAgentUi();
        const childApproval = {
            approvalId: 'ap-8', callId: 'c8', tool: 'run_command', source: 'builtin', risk: 'command',
            target: { command: 'npm test', cwd: 'C:\\child', cwdRelative: '.', operation: 'command' },
            subagent: { subagentId: 'sa-1', name: 'writer', depth: 1 }
        };
        // Live path: the agent.subagents entry carries the child workspace.
        const live = AgentUi.createApprovalItem(
            { requestId: 'req-1' },
            { workspace: { name: 'parent-ws', path: 'C:\\parent' }, subagents: [{ subagentId: 'sa-1', workspace: { name: 'child-ws' } }] },
            childApproval
        );
        expect(byField(live.element, 'workspace').textContent).toBe('child-ws');
        // Orphan path: agent.js passes the bounded subagentWorkspaces cache.
        const orphan = AgentUi.createApprovalItem(
            { requestId: 'req-1#sa1' },
            { workspace: { name: 'parent-ws', path: 'C:\\parent' }, subagentWorkspaces: new Map([['sa-1', { name: 'cached-ws' }]]) },
            childApproval
        );
        expect(byField(orphan.element, 'workspace').textContent).toBe('cached-ws');
        // Without any child workspace info the existing parent workspace is used.
        const fallback = AgentUi.createApprovalItem(
            { requestId: 'req-1' },
            { workspace: { name: 'parent-ws', path: 'C:\\parent' } },
            childApproval
        );
        expect(byField(fallback.element, 'workspace').textContent).toBe('parent-ws');
        // Parent approvals are unaffected.
        const parentApproval = { ...childApproval, approvalId: 'ap-9', callId: 'c9' };
        delete parentApproval.subagent;
        const parent = AgentUi.createApprovalItem(
            { requestId: 'req-1' },
            { workspace: { name: 'parent-ws', path: 'C:\\parent' }, subagents: [{ subagentId: 'sa-1', workspace: { name: 'child-ws' } }] },
            parentApproval
        );
        expect(byField(parent.element, 'workspace').textContent).toBe('parent-ws');
    });

    test('V25-5: scoped subagent workspace cache lookup uses the approval requestId prefix', () => {
        const { AgentUi } = setupAgentUi();
        const childApproval = {
            approvalId: 'ap-10', callId: 'c10', tool: 'run_command', source: 'builtin', risk: 'command',
            target: { command: 'npm test', cwd: 'C:\\child', cwdRelative: '.', operation: 'command' },
            subagent: { subagentId: 'sa-1', name: 'writer', depth: 1 }
        };
        const agent = {
            workspace: { name: 'parent-ws', path: 'C:\\parent' },
            subagentWorkspaces: new Map([
                ['req-A|sa-1', { name: 'child-A', path: 'C:\\A' }],
                ['req-B|sa-1', { name: 'child-B', path: 'C:\\B' }]
            ])
        };
        const viewA = AgentUi.createApprovalItem({ requestId: 'req-A#sa1' }, agent, childApproval);
        expect(byField(viewA.element, 'workspace').textContent).toBe('child-A');
        const viewB = AgentUi.createApprovalItem({ requestId: 'req-B#sa1' }, agent, childApproval);
        expect(byField(viewB.element, 'workspace').textContent).toBe('child-B');
        // Nested (grandchild) derived request ids strip every #saN suffix.
        const viewNested = AgentUi.createApprovalItem({ requestId: 'req-A#sa1#sa2' }, agent, childApproval);
        expect(byField(viewNested.element, 'workspace').textContent).toBe('child-A');
        // Unknown request scope falls back to the parent workspace, never another chat's child.
        const viewOther = AgentUi.createApprovalItem({ requestId: 'req-C#sa1' }, agent, childApproval);
        expect(byField(viewOther.element, 'workspace').textContent).toBe('parent-ws');
    });
});
