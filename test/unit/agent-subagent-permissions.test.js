// v2.4 B: subagent permission tightening matrix (AC-7) + invariants.
const permissions = require('../../src/js/main/agent/permissions');
const permissionState = require('../../src/js/main/agent/permissionState');
const { prepareSubagent, createSubagentTools } = require('../../src/js/main/agent/subagents/tools');

const RANK = { readonly: 0, standard: 1, 'full-auto': 2 };

// Expected effective child mode for every (parent, requested) combination.
// `full-auto` requested from a non-full-auto parent is rejected
// (invalid_arguments); from a full-auto parent it is tightened to standard.
const MATRIX = [
    ['readonly', 'readonly', 'readonly', false],
    ['readonly', 'standard', 'readonly', true],
    ['readonly', 'full-auto', null, null],
    ['readonly', undefined, 'readonly', false],
    ['standard', 'readonly', 'readonly', false],
    ['standard', 'standard', 'standard', false],
    ['standard', 'full-auto', null, null],
    ['standard', undefined, 'standard', false],
    ['full-auto', 'readonly', 'readonly', true],
    ['full-auto', 'standard', 'standard', true],
    ['full-auto', 'full-auto', 'standard', true],
    ['full-auto', undefined, 'standard', true]
];

describe('v2.4 B permission tightening matrix (AC-7)', () => {
    test.each(MATRIX)('parent=%s requested=%s -> mode=%s tightened=%s', (parent, requested, expectedMode, expectedTightened) => {
        const result = permissions.resolveSubagentPermission(parent, requested);
        if (expectedMode === null) {
            expect(result.ok).toBe(false);
            expect(result.code).toBe('invalid_arguments');
            return;
        }
        expect(result.ok).toBe(true);
        expect(result.mode).toBe(expectedMode);
        expect(result.permissionTightened).toBe(expectedTightened);
        expect(result.parentPermissionMode).toBe(parent);
    });

    test('full-auto is never inherited: child mode is never full-auto', () => {
        for (const parent of ['readonly', 'standard', 'full-auto']) {
            for (const requested of ['readonly', 'standard', 'full-auto', undefined]) {
                const result = permissions.resolveSubagentPermission(parent, requested);
                if (result.ok) expect(result.mode).not.toBe('full-auto');
            }
        }
    });

    test('child rank is always <= parent rank', () => {
        for (const parent of ['readonly', 'standard', 'full-auto']) {
            for (const requested of ['readonly', 'standard', 'full-auto', undefined]) {
                const result = permissions.resolveSubagentPermission(parent, requested);
                if (!result.ok) continue;
                expect(RANK[result.mode]).toBeLessThanOrEqual(RANK[parent]);
            }
        }
    });

    test('unknown requested mode is rejected with invalid_arguments', () => {
        for (const requested of ['admin', 'danger-full-access', 'RO', 123, {}]) {
            const result = permissions.resolveSubagentPermission('standard', requested);
            expect(result.ok).toBe(false);
            expect(result.code).toBe('invalid_arguments');
        }
    });

    test('readonly parent: child cannot run any ask tool (evaluatePermissionMode denies)', () => {
        const child = permissions.resolveSubagentPermission('readonly', 'standard');
        expect(child.mode).toBe('readonly');
        for (const name of ['write_file', 'edit_file', 'run_command', 'mcp__srv__tool']) {
            const decision = permissions.evaluatePermissionMode(child.mode, { requiresApproval: true, permission: 'ask' }, { name, source: 'builtin' });
            expect(decision).toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        }
        // readonly allow-list stays exactly the read-only tools + delegation controls
        for (const allowed of ['list_dir', 'read_file', 'grep', 'fetch_url', 'todo_write', 'subagent', 'list_agents', 'send_message', 'interrupt_agent']) {
            expect(permissions.isReadonlyAllowedTool(allowed)).toBe(true);
        }
        for (const denied of ['write_file', 'edit_file', 'run_command', 'mcp__srv__tool', 'unknown_tool']) {
            expect(permissions.isReadonlyAllowedTool(denied)).toBe(false);
        }
    });

    test('full-auto parent: child write/command still goes through approval (never auto_full)', () => {
        const child = permissions.resolveSubagentPermission('full-auto', 'standard');
        expect(child.mode).toBe('standard');
        for (const name of ['write_file', 'edit_file', 'run_command']) {
            const decision = permissions.evaluatePermissionMode(child.mode, { requiresApproval: true, permission: 'ask' }, { name, source: 'builtin' });
            expect(decision).toBeNull(); // normal ask path (broker)
        }
    });

    test('prepareSubagent validates name/task/mode and enforces the matrix via delegation ctx', () => {
        const tools = createSubagentTools();
        expect(tools.map(tool => tool.name)).toEqual(['subagent', 'list_agents', 'send_message', 'interrupt_agent']);
        const subagentTool = tools.find(tool => tool.name === 'subagent');
        expect(subagentTool).toMatchObject({ permission: 'ask', risk: 'command', mutating: false, source: 'subagent' });
        expect(subagentTool.parameters.properties).not.toHaveProperty('model');
        expect(tools.find(tool => tool.name === 'list_agents')).toMatchObject({ permission: 'auto', risk: 'read', mutating: false });
        expect(tools.find(tool => tool.name === 'send_message')).toMatchObject({ permission: 'auto', risk: 'read', mutating: false });
        expect(tools.find(tool => tool.name === 'interrupt_agent')).toMatchObject({ permission: 'ask', risk: 'command', mutating: false });

        const makeCtx = (mode) => ({
            workspace: { id: 'ws-1', name: 'ws', path: 'C:\\ws' },
            delegation: {
                depth: 0,
                getPermissionMode: () => mode,
                checkSpawn: () => ({ ok: true }),
                budget: { maxSteps: 12, maxToolCalls: 60 },
                spawn: jest.fn()
            }
        });

        // invalid arguments
        expect(prepareSubagent(null, makeCtx('standard'))).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        expect(prepareSubagent({ task: '', name: 'a' }, makeCtx('standard'))).toMatchObject({ ok: false });
        expect(prepareSubagent({ task: 't', name: '' }, makeCtx('standard'))).toMatchObject({ ok: false });
        expect(prepareSubagent({ task: 't', name: 'x'.repeat(25) }, makeCtx('standard'))).toMatchObject({ ok: false });
        expect(prepareSubagent({ task: 't', name: 'a', mode: 'full-auto' }, makeCtx('standard'))).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });

        // standard parent requesting standard
        const std = prepareSubagent({ task: 'task body', name: 'reviewer' }, makeCtx('standard'));
        expect(std.ok).toBe(true);
        expect(std.subagent).toMatchObject({ name: 'reviewer', mode: 'standard', permissionTightened: false, parentPermissionMode: 'standard', depth: 1 });
        expect(std.subagent.taskPreview).toBe('task body');
        expect(std.impact).toContain('步数 ≤ 12');
        expect(std.impact).toContain('工具调用 ≤ 60');

        // readonly parent requesting standard -> tightened to readonly
        const ro = prepareSubagent({ task: 't', name: 'r', mode: 'standard' }, makeCtx('readonly'));
        expect(ro.ok).toBe(true);
        expect(ro.subagent).toMatchObject({ mode: 'readonly', permissionTightened: true, parentPermissionMode: 'readonly' });

        // full-auto parent -> child tightened to standard, flagged
        const fa = prepareSubagent({ task: 't', name: 'r', mode: 'full-auto' }, makeCtx('full-auto'));
        expect(fa.ok).toBe(true);
        expect(fa.subagent).toMatchObject({ mode: 'standard', permissionTightened: true, parentPermissionMode: 'full-auto' });
        expect(fa.impact).toContain('已收紧');

        // gate rejection is surfaced as a tool error before any approval
        const blocked = prepareSubagent({ task: 't', name: 'r' }, {
            workspace: null,
            delegation: { depth: 0, getPermissionMode: () => 'standard', checkSpawn: () => ({ ok: false, code: 'concurrency_limit', message: 'full' }), budget: { maxSteps: 12, maxToolCalls: 60 }, spawn: jest.fn() }
        });
        expect(blocked).toMatchObject({ ok: false, error: { code: 'concurrency_limit' } });

        // task preview is bounded to 500 chars; task itself stays full in args
        const longTask = 'x'.repeat(900);
        const preview = prepareSubagent({ task: longTask, name: 'big' }, makeCtx('standard'));
        expect(preview.ok).toBe(true);
        expect(preview.subagent.taskPreview).toHaveLength(501);
        expect(preview.args.task).toHaveLength(900);
        expect(preview.displayArgs.taskChars).toBe(900);

        // outputSchema must be a plain object and is bounded
        expect(prepareSubagent({ task: 't', name: 'a', outputSchema: [] }, makeCtx('standard'))).toMatchObject({ ok: false });
        const withSchema = prepareSubagent({ task: 't', name: 'a', outputSchema: { type: 'object' } }, makeCtx('standard'));
        expect(withSchema.ok).toBe(true);
        expect(withSchema.args.outputSchema).toEqual({ type: 'object' });
    });

    test('subagent tools are not builtin tools and do not enter full-auto auto-approval', () => {
        const tools = createSubagentTools();
        for (const tool of tools) {
            expect(permissions.permissionForTool(tool)).toBe(tool.permission);
            expect(permissions.riskForTool(tool)).toBe(tool.risk);
            expect(permissions.isMutatingTool(tool)).toBe(false);
            expect(permissions.isSubagentTool(tool.name)).toBe(true);
            // full-auto only auto-approves builtin write/edit/run_command
            if (tool.permission === 'ask') {
                const decision = permissions.evaluatePermissionMode('full-auto', { requiresApproval: true, permission: 'ask' }, tool);
                expect(decision).toBeNull();
            }
        }
        expect(permissions.isSubagentTool('read_file')).toBe(false);
        // The delegation tools are not part of the builtin permission/risk tables.
        for (const name of ['subagent', 'list_agents', 'send_message', 'interrupt_agent']) {
            expect(permissions.BUILTIN_PERMISSIONS).not.toHaveProperty(name);
            expect(permissions.BUILTIN_RISKS).not.toHaveProperty(name);
        }
    });

    test('authoritative state is read for the child effective mode (mid-run downgrade)', () => {
        permissionState.clearAllPermissionStates();
        permissionState.grantFullAuto('chat-b', { workspaceId: 'ws-1' });
        const authoritative = permissionState.getEffectiveAuthoritativeState('chat-b', 'ws-1').mode;
        expect(authoritative).toBe('full-auto');
        const child = permissions.resolveSubagentPermission(authoritative, 'standard');
        expect(child).toMatchObject({ mode: 'standard', permissionTightened: true });
        permissionState.clearAllPermissionStates();
    });

    // V24-1 (documented口径): in readonly the delegation control tools stay on
    // the normal ask path (one launch approval card), while every ask tool
    // inside the tightened child is still denied with permission_mode_denied.
    test('V24-1: readonly parent keeps delegation control tools on the ask path; child ask tools stay denied', () => {
        const tools = createSubagentTools();
        for (const tool of tools) {
            const decision = permissions.evaluatePermissionMode(
                'readonly', { requiresApproval: true, permission: 'ask' }, tool);
            if (tool.permission === 'ask') {
                expect(decision).toBeNull(); // subagent / interrupt_agent -> normal broker ask
            } else {
                expect(decision).toBeNull(); // list_agents / send_message (auto)
            }
        }
        const child = permissions.resolveSubagentPermission('readonly', 'standard');
        expect(child.mode).toBe('readonly');
        for (const name of ['write_file', 'edit_file', 'run_command', 'mcp__srv__tool']) {
            expect(permissions.evaluatePermissionMode(child.mode, { requiresApproval: true, permission: 'ask' }, { name, source: 'builtin' }))
                .toMatchObject({ decision: 'deny', code: 'permission_mode_denied' });
        }
    });

    // V24-3: outputSchema 32KB cap is measured in UTF-8 bytes, not UTF-16 units.
    test('V24-3: outputSchema size cap counts UTF-8 bytes (multibyte schemas are rejected past 32KB)', () => {
        const ctx = {
            workspace: { id: 'ws-1', name: 'ws', path: 'C:\\ws' },
            delegation: {
                depth: 0,
                getPermissionMode: () => 'standard',
                checkSpawn: () => ({ ok: true }),
                budget: { maxSteps: 12, maxToolCalls: 60 },
                spawn: jest.fn()
            }
        };
        const big = { type: 'object', description: '中'.repeat(12000) }; // 36KB UTF-8, 12K chars
        expect(prepareSubagent({ task: 't', name: 'bytes', outputSchema: big }, ctx))
            .toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        const okSchema = { type: 'object', description: '中'.repeat(3000) }; // 9KB UTF-8
        expect(prepareSubagent({ task: 't', name: 'bytes-ok', outputSchema: okSchema }, ctx).ok).toBe(true);
    });
});
