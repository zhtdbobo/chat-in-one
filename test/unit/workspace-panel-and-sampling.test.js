// v2.6.8 layout & sampling defaults: model temperature/topP, git panel helpers, right sidebar aggregators, DOM placement.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const cap = require('../../src/js/main/llm/capabilities');
const { sanitizeProviders } = require('../../src/js/main/llm/providerSchema');
const { buildRequestBody } = require('../../src/js/main/llm/adapters/openaiCompletions');
const gitPanel = require('../../src/js/main/agent/gitPanel');
const rsPure = require('../../src/js/rightSidebar');

describe('model-level sampling defaults (temperature / topP)', () => {
    test('whitelistModelEntry + sanitizeProviders keep valid defaults and drop out-of-range ones', () => {
        const out = cap.whitelistModelEntry({ id: 'm1', temperature: '0.3', topP: 0.85 });
        expect(out).toMatchObject({ id: 'm1', temperature: 0.3, topP: 0.85 });

        const bad = cap.whitelistModelEntry({ id: 'm1', temperature: 2.5, topP: -0.1 });
        expect(bad).not.toHaveProperty('temperature');
        expect(bad).not.toHaveProperty('topP');

        const sanitized = sanitizeProviders([{
            id: 'p1', name: 'P1', endpoint: 'https://api.example.com/v1', protocol: 'openai-completions',
            allModels: JSON.stringify([{ id: 'm1', temperature: 0.7, topP: 0.9 }])
        }]);
        expect(sanitized.ok).toBe(true);
        const stored = JSON.parse(sanitized.providers[0].allModels)[0];
        expect(stored.temperature).toBe(0.7);
        expect(stored.topP).toBe(0.9);
    });

    test('resolveModelInfo exposes model sampling defaults and buildRequestBody applies them only when request omits values', () => {
        const provider = { id: 'p1', allModels: JSON.stringify([{ id: 'm1', temperature: 0.4, topP: 0.8 }]) };
        const info = cap.resolveModelInfo('p1', 'm1', { provider });
        expect(info.temperature).toBe(0.4);
        expect(info.topP).toBe(0.8);

        const msgs = [{ role: 'user', content: 'hi' }];
        const withDefaults = buildRequestBody({ modelName: 'm1', messages: msgs, modelInfo: info });
        expect(withDefaults.temperature).toBe(0.4);
        expect(withDefaults.top_p).toBe(0.8);

        const explicit = buildRequestBody({ modelName: 'm1', messages: msgs, modelInfo: info, temperature: 0, top_p: 1 });
        expect(explicit.temperature).toBe(0);
        expect(explicit.top_p).toBe(1);

        const serverDefault = buildRequestBody({ modelName: 'm1', messages: msgs, modelInfo: { id: 'm1' } });
        expect(serverDefault).not.toHaveProperty('temperature');
        expect(serverDefault).not.toHaveProperty('top_p');
    });
});

describe('right sidebar read-only Git helpers', () => {
    test('parsePorcelainStatusZ handles branch ahead/behind, spaces and rename pairs', () => {
        const raw = [
            '## master...origin/master [ahead 2, behind 1]',
            ' M src/a file.js',
            'R  new-name.txt\0old-name.txt',
            '?? docs/notes.md'
        ].join('\0') + '\0';
        const parsed = gitPanel.parsePorcelainStatusZ(raw);
        expect(parsed.branch).toBe('master');
        expect(parsed.ahead).toBe(2);
        expect(parsed.behind).toBe(1);
        expect(parsed.files).toEqual([
            { status: 'M', rawStatus: ' M', path: 'src/a file.js' },
            { status: 'R', rawStatus: 'R ', path: 'new-name.txt' },
            { status: '??', rawStatus: '??', path: 'docs/notes.md' }
        ]);
    });

    test('resolveContainedPath blocks traversal, absolute paths and root itself', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitpanel-'));
        try {
            expect(gitPanel.resolveContainedPath(root, '../secret.txt')).toBeNull();
            expect(gitPanel.resolveContainedPath(root, 'a/../../secret.txt')).toBeNull();
            expect(gitPanel.resolveContainedPath(root, path.resolve('C:\\Windows\\win.ini'))).toBeNull();
            expect(gitPanel.resolveContainedPath(root, '')).toBeNull();
            const ok = gitPanel.resolveContainedPath(root, 'src/app.js');
            expect(ok).toBe(path.join(root, 'src', 'app.js'));
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    test('getWorkspaceGitStatus and getWorkspaceFileDiff use read-only argv and never shell', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitpanel-'));
        fs.writeFileSync(path.join(root, 'new.txt'), 'hello new file\n', 'utf8');
        try {
            const nonRepo = await gitPanel.getWorkspaceGitStatus({
                workspacePath: root,
                execFileImpl: async (cmd, args) => ({ code: 128, stdout: '', stderr: 'fatal: not a git repository' })
            });
            expect(nonRepo).toMatchObject({ ok: true, isRepo: false });

            const missingGit = await gitPanel.getWorkspaceGitStatus({
                workspacePath: root,
                execFileImpl: async () => ({ code: 127, stdout: '', stderr: 'spawn git ENOENT' })
            });
            expect(missingGit.ok).toBe(false);
            expect(missingGit.code).toBe('git_unavailable');

            const calls = [];
            const ok = await gitPanel.getWorkspaceGitStatus({
                workspacePath: root,
                execFileImpl: async (cmd, args, opts) => {
                    calls.push({ cmd, args, opts });
                    if (args[0] === 'rev-parse') return { code: 0, stdout: 'true\n', stderr: '' };
                    return { code: 0, stdout: '## main\0?? new.txt\0', stderr: '' };
                }
            });
            expect(ok).toMatchObject({ ok: true, isRepo: true, branch: 'main', clean: false });
            expect(calls.every(c => c.cmd === 'git' && Array.isArray(c.args))).toBe(true);

            let diffCalled = false;
            const badDiff = await gitPanel.getWorkspaceFileDiff({
                workspacePath: root, relPath: '../../outside.js',
                execFileImpl: async () => { diffCalled = true; return { code: 0, stdout: '' }; }
            });
            expect(badDiff.ok).toBe(false);
            expect(diffCalled).toBe(false);

            const untrackedDiff = await gitPanel.getWorkspaceFileDiff({
                workspacePath: root, relPath: 'new.txt',
                execFileImpl: async () => ({ code: 0, stdout: '', stderr: '' })
            });
            expect(untrackedDiff.ok).toBe(true);
            expect(untrackedDiff.diff).toContain('hello new file');
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('right sidebar pure aggregators & DOM placement', () => {
    test('TODO defaults to structured JSON object; live run overrides saved summary', () => {
        const chat = {
            id: 'c1',
            messages: [
                { role: 'assistant', agent: { todos: { items: [{ content: '旧任务', status: 'completed' }] } } },
                { role: 'assistant', agent: { todos: { items: [{ content: '读取代码', status: 'in_progress' }, { content: '写测试', status: 'pending', extra: 'drop' }], explanation: '计划说明' } } }
            ]
        };
        const saved = rsPure.collectTodoObject(chat, {});
        expect(saved).toEqual({
            items: [{ content: '读取代码', status: 'in_progress' }, { content: '写测试', status: 'pending' }],
            explanation: '计划说明'
        });
        const live = rsPure.collectTodoObject(chat, {
            r1: { chatId: 'c1', agentState: { todos: { items: [{ content: '进行中', status: 'in_progress' }] } } }
        });
        expect(live.items[0].content).toBe('进行中');
        expect(JSON.parse(JSON.stringify(rsPure.collectTodoObject({ messages: [] }, {})))).toEqual({ items: [] });
    });

    test('session file changes collect only successful write/edit calls; subagents prefer live status', () => {
        const chat = {
            id: 'c1',
            messages: [{
                role: 'assistant',
                agent: {
                    steps: [{ toolCalls: [
                        { tool: 'write_file', status: 'ok', argsSummary: { path: 'src/a.js' } },
                        { tool: 'edit_file', status: 'ok', argsSummary: { path: 'src/b.js' } },
                        { tool: 'write_file', status: 'error', argsSummary: { path: 'src/bad.js' } },
                        { tool: 'read_file', status: 'ok', argsSummary: { path: 'src/read.js' } }
                    ] }],
                    subagents: [{ subagentId: 'sa1', name: 'reviewer', status: 'completed', task: '审查代码' }]
                }
            }]
        };
        const files = rsPure.collectSessionChangedFiles(chat, {});
        expect(files.map(f => f.path).sort()).toEqual(['src/a.js', 'src/b.js']);

        const subs = rsPure.collectSubagentSummaries(chat, {
            r1: { chatId: 'c1', agentState: { subagents: [{ subagentId: 'sa2', name: 'tester', status: 'running', task: '跑测试' }] } }
        });
        expect(subs.length).toBe(2);
        const liveTester = subs.find(s => s.name === 'tester');
        expect(liveTester.status).toBe('running');
    });

    test('index.html places reasoning next to model selector, removes toolbar sliders, has right sidebar', () => {
        const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
        expect(html).not.toContain('id="conversation-settings-btn"');
        expect(html).not.toContain('id="context-compress-btn"');
        const modelIdx = html.indexOf('id="model-select-wrapper"');
        const effortIdx = html.indexOf('id="reasoning-effort-setting"');
        const modalIdx = html.indexOf('id="conversation-settings-modal"');
        expect(modelIdx).toBeGreaterThan(-1);
        expect(effortIdx).toBeGreaterThan(modelIdx);
        expect(effortIdx).toBeLessThan(modalIdx);
        for (const id of ['right-sidebar', 'rs-files-section', 'rs-git-section', 'rs-todo-json', 'rs-terminal-section', 'rs-subagents-section', 'subagent-quick-toggle']) {
            expect(html).toContain('id="' + id + '"');
        }
        expect(html.indexOf('id="subagent-quick-toggle"')).toBeGreaterThan(html.indexOf('id="right-sidebar"'));
    });
});
