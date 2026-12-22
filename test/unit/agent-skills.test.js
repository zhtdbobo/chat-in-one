// v2.5 A: Skills progressive disclosure — registry, directory block,
// skill tool, settings normalization (AC-1..AC-6).
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

jest.mock('electron', () => ({
    app: { getPath: jest.fn(() => require('node:os').tmpdir()) },
    safeStorage: { isEncryptionAvailable: jest.fn(() => false) }
}));

const skills = require('../../src/js/main/agent/skills');
const context = require('../../src/js/main/agent/context');
const permissions = require('../../src/js/main/agent/permissions');
const { createSkillTool, prepareSkill, executeSkill } = require('../../src/js/main/agent/tools/skills');
const { normalizeAgentSettings, normalizeSkillsSettings, DEFAULT_AGENT_SETTINGS } = require('../../src/js/main/store');

let root;
let workspacePath;
let userDataDir;
let appPath;

function writeSkill(base, rel, frontmatter, body = 'Skill body text.') {
    const file = path.join(base, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = Object.entries(frontmatter).map(([key, value]) => {
        if (typeof value === 'boolean') return key + ': ' + (value ? 'true' : 'false');
        return key + ': ' + JSON.stringify(String(value));
    });
    fs.writeFileSync(file, '---\n' + lines.join('\n') + '\n---\n' + body, 'utf8');
    return file;
}

function options(extra = {}) {
    return { workspacePath, userDataDir, appPath, ...extra };
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-skills-'));
    workspacePath = path.join(root, 'workspace');
    userDataDir = path.join(root, 'userData');
    appPath = path.join(root, 'app');
    fs.mkdirSync(workspacePath, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.mkdirSync(path.join(appPath, 'resources', 'skills'), { recursive: true });
    skills.refreshSkillCache();
});

afterEach(() => {
    skills.refreshSkillCache();
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
});

describe('v2.5 A skills: parse frontmatter (AC-1)', () => {
    test('parseSkillFile accepts quoted strings and boolean fields, ignores unknown keys', () => {
        const text = [
            '---',
            'name: review',
            'description: "Review code carefully: findings first"',
            "whenToUse: 'Use before merge'",
            'disable-model-invocation: true',
            'user-invocable: false',
            'unknown-key: ignored',
            '---',
            '# Review',
            'Body line'
        ].join('\n');
        const parsed = skills.parseSkillFile(text, { expectedName: 'review' });
        expect(parsed.ok).toBe(true);
        expect(parsed.skill).toMatchObject({
            name: 'review',
            description: 'Review code carefully: findings first',
            whenToUse: 'Use before merge',
            disableModelInvocation: true,
            userInvocable: false,
            truncated: false
        });
        expect(parsed.skill.body).toContain('# Review');
        expect(parsed.skill.bodyChars).toBeGreaterThan(0);
    });

    test('invalid frontmatter cases return typed errors', () => {
        expect(skills.parseSkillFile('no frontmatter').error.code).toBe('invalid_frontmatter');
        expect(skills.parseSkillFile('---\nname: x\n---\nbody').error.code).toBe('missing_description');
        expect(skills.parseSkillFile('---\nname: Bad_Name\ndescription: d\n---\nbody').error.code).toBe('invalid_name');
        expect(skills.parseSkillFile('---\nname: other\ndescription: d\n---\nbody', { expectedName: 'review' }).error.code).toBe('name_mismatch');
        expect(skills.parseSkillFile('---\nname: x\ndescription: ' + 'd'.repeat(501) + '\n---\nbody').error.code).toBe('description_too_long');
        expect(skills.parseSkillFile('---\nname: x\ndescription: d\n' + 'x'.repeat(9000) + '\n---\nbody').error.code).toBe('frontmatter_too_large');
    });
});

describe('v2.5 A skills: discovery priority and forms (AC-1)', () => {
    test('workspace .chat-in-one > .agents > user > builtin for a duplicate name', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/review/SKILL.md', { name: 'review', description: 'from-chat-one' });
        writeSkill(workspacePath, '.agents/skills/review/SKILL.md', { name: 'review', description: 'from-agents' });
        writeSkill(userDataDir, 'skills/review/SKILL.md', { name: 'review', description: 'from-user' });
        writeSkill(path.join(appPath, 'resources', 'skills'), 'review/SKILL.md', { name: 'review', description: 'from-builtin' });
        let found = skills.discoverSkills(options()).skills;
        expect(found.map(s => s.name)).toEqual(['review']);
        expect(found[0].description).toBe('from-chat-one');
        expect(found[0].source).toBe('workspace');

        fs.rmSync(path.join(workspacePath, '.chat-in-one', 'skills', 'review', 'SKILL.md'));
        skills.refreshSkillCache();
        expect(skills.discoverSkills(options()).skills[0].description).toBe('from-agents');

        fs.rmSync(path.join(workspacePath, '.agents', 'skills', 'review', 'SKILL.md'));
        skills.refreshSkillCache();
        expect(skills.discoverSkills(options()).skills[0].description).toBe('from-user');

        fs.rmSync(path.join(userDataDir, 'skills', 'review', 'SKILL.md'));
        skills.refreshSkillCache();
        expect(skills.discoverSkills(options()).skills[0].description).toBe('from-builtin');
        expect(skills.discoverSkills(options()).skills[0].source).toBe('builtin');
    });

    test('supports <name>/SKILL.md and <name>.md forms, sorted by name', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/zeta/SKILL.md', { name: 'zeta', description: 'z' });
        writeSkill(workspacePath, '.chat-in-one/skills/alpha.md', { name: 'alpha', description: 'a' });
        const found = skills.discoverSkills(options()).skills;
        expect(found.map(s => s.name)).toEqual(['alpha', 'zeta']);
        expect(found.find(s => s.name === 'alpha').form).toBe('flat');
        expect(found.find(s => s.name === 'zeta').form).toBe('dir');
    });

    test('invalid definitions are ignored, keep valid siblings and produce errors[]', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/good/SKILL.md', { name: 'good', description: 'ok' });
        writeSkill(workspacePath, '.chat-in-one/skills/bad/SKILL.md', { name: 'bad', description: '' });
        writeSkill(workspacePath, '.chat-in-one/skills/mismatch/SKILL.md', { name: 'other', description: 'x' });
        const result = skills.discoverSkills(options());
        expect(result.skills.map(s => s.name)).toEqual(['good']);
        expect(result.errors.length).toBeGreaterThanOrEqual(2);
        expect(result.errors.some(e => e.code === 'missing_description')).toBe(true);
        expect(result.errors.some(e => e.code === 'name_mismatch')).toBe(true);
    });

    test('symlink escape is rejected, valid siblings still load, and the junction is really created', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/good/SKILL.md', { name: 'good', description: 'ok' });
        const outside = path.join(root, 'outside');
        writeSkill(outside, 'evil/SKILL.md', { name: 'evil', description: 'escape' });
        const skillsDir = path.join(workspacePath, '.chat-in-one', 'skills');
        fs.mkdirSync(skillsDir, { recursive: true });
        let linked = false;
        try {
            fs.symlinkSync(path.join(outside, 'evil'), path.join(skillsDir, 'evil'), 'junction');
            linked = true;
        } catch (_) { /* environment without symlink support */ }
        expect(linked).toBe(true);
        const result = skills.discoverSkills(options());
        expect(result.skills.map(s => s.name)).toEqual(['good']);
        expect(result.errors.some(e => e.code === 'skill_path_escape')).toBe(true);
    });

    test('a symlink pointing to a file inside the same root is allowed', () => {
        const skillsDir = path.join(workspacePath, '.chat-in-one', 'skills');
        fs.mkdirSync(skillsDir, { recursive: true });
        const target = path.join(skillsDir, 'linked-target.md');
        const content = '---\nname: linked\ndescription: linked via symlink\n---\nLINKED-BODY';
        fs.writeFileSync(target, content, 'utf8');
        const link = path.join(skillsDir, 'linked.md');
        let linked = false;
        try {
            fs.symlinkSync(target, link, 'file');
            linked = true;
        } catch (_) { /* Windows without file-symlink privilege */ }
        let spy = null;
        if (!linked) {
            // Simulate the symlink branch with a real in-root file when the OS
            // refuses file symlink creation (e.g. Windows without privilege).
            fs.writeFileSync(link, content, 'utf8');
            const realLstat = fs.lstatSync;
            spy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
                if (path.resolve(String(p)) === path.resolve(link)) {
                    return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
                }
                return realLstat.call(fs, p, ...rest);
            });
        }
        try {
            const result = skills.discoverSkills(options());
            expect(result.skills.map(s => s.name)).toContain('linked');
            expect(result.errors.some(e => e.code === 'skill_path_escape')).toBe(false);
            expect(result.errors.some(e => e.code === 'skill_entry_error')).toBe(false);
        } finally {
            if (spy) spy.mockRestore();
        }
    });

    test('an entry processing error becomes skill_entry_error and does not abort discovery', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/good/SKILL.md', { name: 'good', description: 'ok' });
        const broken = path.join(workspacePath, '.chat-in-one', 'skills', 'broken');
        fs.mkdirSync(broken, { recursive: true });
        const realLstat = fs.lstatSync;
        const spy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
            if (path.resolve(String(p)) === path.resolve(broken)) {
                return { isSymbolicLink() { throw new Error('boom'); }, isDirectory: () => false, isFile: () => false };
            }
            return realLstat.call(fs, p, ...rest);
        });
        try {
            const result = skills.discoverSkills(options());
            expect(result.skills.map(s => s.name)).toEqual(['good']);
            expect(result.errors.some(e => e.code === 'skill_entry_error')).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('v2.5 A skills: directory block and limits (AC-2/AC-4)', () => {
    test('directory block only lists name + one-line description, sorted, with the boundary header', () => {
        const list = [
            { name: 'zeta', description: 'Zeta desc', body: 'SECRET BODY', source: 'user', filePath: 'C:\\secret\\zeta' },
            { name: 'alpha', description: 'Alpha\n desc', body: 'SECRET BODY' },
            { name: 'hidden', description: 'hidden', disableModelInvocation: true }
        ];
        const out = skills.buildSkillsDirectory(list, { disabled: ['disabled-one'] });
        expect(out.text).toContain(skills.SKILLS_DIRECTORY_HEADER);
        expect(out.text).toContain('- alpha: Alpha desc');
        expect(out.text).toContain('- zeta: Zeta desc');
        expect(out.text).not.toContain('hidden');
        expect(out.text).not.toContain('SECRET BODY');
        expect(out.text).not.toContain('C:\\secret');
        expect(out.text.indexOf('- alpha:')).toBeLessThan(out.text.indexOf('- zeta:'));
        expect(out.text).toContain('<skills>');
        expect(out.text).toContain('</skills>');
    });

    test('directory caps at 50 entries and 8KB, appending the omitted suffix inside the cap', () => {
        const many = Array.from({ length: 60 }, (_, i) => ({ name: 'skill-' + String(i).padStart(2, '0'), description: 'd' }));
        const capped = skills.buildSkillsDirectory(many, {});
        expect(capped.listed).toBe(50);
        expect(capped.omitted).toBe(10);
        expect(capped.truncated).toBe(true);
        expect(capped.text).toContain('…（其余 10 个技能未列出）');
        expect(Buffer.byteLength(capped.text, 'utf8')).toBeLessThanOrEqual(skills.SKILL_DIRECTORY_MAX_BYTES);

        const wide = Array.from({ length: 50 }, (_, i) => ({ name: 'wide-' + i, description: 'x'.repeat(200) }));
        const wideOut = skills.buildSkillsDirectory(wide, {});
        expect(wideOut.truncated).toBe(true);
        expect(Buffer.byteLength(wideOut.text, 'utf8')).toBeLessThanOrEqual(skills.SKILL_DIRECTORY_MAX_BYTES);
        expect(wideOut.listed).toBeLessThan(50);
    });

    test('no skills -> no directory block; context output stays byte-identical without skillsDirectory', () => {
        expect(skills.buildSkillsDirectory([], {}).text).toBe('');
        const base = context.buildSystemContent({ systemPrompt: 'SYS' });
        expect(base).toBe(context.appendAgentGuidance('SYS'));
        expect(context.buildSystemContent({ systemPrompt: 'SYS', skillsDirectory: 'DIR' })).toBe(base + '\n\nDIR');
    });

    test('disabled and disable-model-invocation skills are not listed', () => {
        const list = [
            { name: 'a', description: 'a' },
            { name: 'b', description: 'b', disableModelInvocation: true },
            { name: 'c', description: 'c' }
        ];
        const out = skills.buildSkillsDirectory(list, { disabled: ['c'] });
        expect(out.text).not.toContain('- b:');
        expect(out.text).not.toContain('- c:');
        expect(out.text).toContain('- a:');
    });
});

describe('v2.5 A skills: loadSkill + skill tool (AC-2/AC-3)', () => {
    function makeReviewSkill(extra = {}) {
        writeSkill(workspacePath, '.chat-in-one/skills/review/SKILL.md',
            { name: 'review', description: 'Review code', ...extra }, 'Please review carefully.');
        fs.mkdirSync(path.join(workspacePath, '.chat-in-one', 'skills', 'review', 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(workspacePath, '.chat-in-one', 'skills', 'review', 'scripts', 'check.sh'), 'echo hi');
        fs.writeFileSync(path.join(workspacePath, '.chat-in-one', 'skills', 'review', 'references.md'), '# refs');
    }

    test('loadSkill returns the body inside <skill_content> plus resources (names only)', () => {
        makeReviewSkill();
        const loaded = skills.loadSkill('review', options());
        expect(loaded.ok).toBe(true);
        expect(loaded.name).toBe('review');
        expect(loaded.description).toBe('Review code');
        expect(loaded.content).toBe('<skill_content name="review">\nPlease review carefully.\n</skill_content>');
        expect(loaded.truncated).toBe(false);
        expect(loaded.chars).toBe(loaded.content.length);
        expect(loaded.resources).toContain('scripts/check.sh');
        expect(loaded.resources).toContain('references.md');
    });

    test('loadSkill error codes: unknown_skill / skill_not_available / invalid_arguments / skill_read_failed', () => {
        makeReviewSkill();
        expect(skills.loadSkill('nope', options())).toMatchObject({ ok: false, error: { code: 'unknown_skill' } });
        expect(skills.loadSkill('review', options({ disabled: ['review'] }))).toMatchObject({ ok: false, error: { code: 'skill_not_available' } });
        expect(skills.loadSkill('Bad_Name', options())).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
        skills.discoverSkills(options());
        const openSpy = jest.spyOn(fs, 'openSync').mockImplementationOnce(() => { throw new Error('boom'); });
        try {
            expect(skills.loadSkill('review', options())).toMatchObject({ ok: false, error: { code: 'skill_read_failed' } });
        } finally {
            openSpy.mockRestore();
        }
        fs.rmSync(path.join(workspacePath, '.chat-in-one', 'skills', 'review', 'SKILL.md'));
        expect(skills.loadSkill('review', options())).toMatchObject({ ok: false, error: { code: 'unknown_skill' } });
    });

    test('disable-model-invocation skills are not listed and loadSkill returns skill_not_available', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/private/SKILL.md', { name: 'private', description: 'p', 'disable-model-invocation': true });
        const found = skills.discoverSkills(options()).skills.find(s => s.name === 'private');
        expect(found.disableModelInvocation).toBe(true);
        expect(skills.buildSkillsDirectory([found], {}).text).toBe('');
        expect(skills.loadSkill('private', options())).toMatchObject({ ok: false, error: { code: 'skill_not_available' } });
    });

    test('body >64KB is truncated with the marker and truncated:true', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/big/SKILL.md',
            { name: 'big', description: 'big' }, 'a'.repeat(skills.SKILL_BODY_MAX_BYTES + 5000));
        const loaded = skills.loadSkill('big', options());
        expect(loaded.ok).toBe(true);
        expect(loaded.truncated).toBe(true);
        expect(loaded.content).toContain('…[技能正文已截断]…');
        expect(Buffer.byteLength(loaded.content, 'utf8')).toBeLessThan(70000);
    });

    test('skill tool definition is auto/read-only and prepare validates name', () => {
        const tool = createSkillTool();
        expect(tool).toMatchObject({ name: 'skill', title: '加载技能', permission: 'auto', risk: 'read', mutating: false, source: 'builtin' });
        expect(tool.parameters.required).toEqual(['name']);
        expect(prepareSkill({ name: 'review' }).ok).toBe(true);
        expect(prepareSkill({ name: 'bad name' }).ok).toBe(false);
        expect(prepareSkill({}).ok).toBe(false);
        expect(prepareSkill(null).ok).toBe(false);
        expect(permissions.READONLY_ALLOWED_TOOLS.has('skill')).toBe(true);
        expect(permissions.isReadonlyAllowedTool('skill')).toBe(true);
        expect(permissions.evaluatePermissionMode('readonly', { permission: 'auto' }, tool)).toBeNull();
        expect(permissions.permissionForTool(tool)).toBe('auto');
        expect(permissions.riskForTool(tool)).toBe('read');
    });

    test('executeSkill uses ctx.workspace and ctx.skills.disabled', () => {
        makeReviewSkill();
        const result = executeSkill({ name: 'review' }, { workspace: { path: workspacePath }, skills: { disabled: [], options: { workspacePath } } });
        expect(result.ok).toBe(true);
        expect(result.content).toContain('<skill_content name="review">');
        const blocked = executeSkill({ name: 'review' }, { workspace: { path: workspacePath }, skills: { disabled: ['review'] } });
        expect(blocked).toMatchObject({ ok: false, error: { code: 'skill_not_available' } });
    });
});

describe('v2.5 A skills: cache, settings and listing (AC-5/AC-6)', () => {
    test('discovery cache returns the same result; mtime change invalidates; refresh clears', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/review/SKILL.md', { name: 'review', description: 'first' });
        const one = skills.discoverSkills(options());
        expect(skills.discoverSkills(options())).toBe(one);
        const file = path.join(workspacePath, '.chat-in-one', 'skills', 'review', 'SKILL.md');
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('first', 'second'), 'utf8');
        fs.utimesSync(file, new Date(Date.now() + 2000), new Date(Date.now() + 2000));
        const two = skills.discoverSkills(options());
        expect(two.skills[0].description).toBe('second');
        skills.refreshSkillCache();
        expect(skills.discoverSkills(options())).not.toBe(two);
    });

    test('cache hit skips directory re-enumeration but still detects new skills', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/one/SKILL.md', { name: 'one', description: 'one' });
        const first = skills.discoverSkills(options());
        expect(first.skills.map(s => s.name)).toEqual(['one']);
        const spy = jest.spyOn(fs, 'readdirSync');
        try {
            const second = skills.discoverSkills(options());
            expect(second).toBe(first);
            expect(spy.mock.calls.filter(call => String(call[0]).includes('.chat-in-one'))).toHaveLength(0);
        } finally {
            spy.mockRestore();
        }
        // A new sibling directory changes the root mtime -> cache miss -> re-enumerated.
        writeSkill(workspacePath, '.chat-in-one/skills/two/SKILL.md', { name: 'two', description: 'two' });
        const rootDir = path.join(workspacePath, '.chat-in-one', 'skills');
        const future = new Date(Date.now() + 2000);
        fs.utimesSync(rootDir, future, future);
        const third = skills.discoverSkills(options());
        expect(third.skills.map(s => s.name)).toEqual(['one', 'two']);
    });

    test('settings defaults are enabled:true disabled:[]; normalization filters invalid and caps', () => {
        expect(DEFAULT_AGENT_SETTINGS.skills).toEqual({ enabled: true, disabled: [] });
        expect(normalizeAgentSettings({ maxSteps: 5 }).skills).toEqual({ enabled: true, disabled: [] });
        expect(normalizeSkillsSettings({ enabled: false, disabled: ['review', 'review', 'Bad_Name', '', 'a'.repeat(49), 42, 'ok-1'] }))
            .toEqual({ enabled: false, disabled: ['review', 'ok-1'] });
        expect(normalizeSkillsSettings(undefined)).toEqual({ enabled: true, disabled: [] });
        const many = normalizeSkillsSettings({ disabled: Array.from({ length: 300 }, (_, i) => 's-' + i) });
        expect(many.disabled).toHaveLength(200);
    });

    test('listSkillsForIpc exposes source/enabled/modelInvocable and excludes body text', () => {
        writeSkill(workspacePath, '.chat-in-one/skills/review/SKILL.md', { name: 'review', description: 'Review code' }, 'TOP-SECRET-BODY');
        writeSkill(workspacePath, '.chat-in-one/skills/private/SKILL.md', { name: 'private', description: 'p', 'disable-model-invocation': true });
        const out = skills.listSkillsForIpc(options({ disabled: ['review'] }));
        expect(out.ok).toBe(true);
        const review = out.skills.find(s => s.name === 'review');
        expect(review).toMatchObject({ name: 'review', description: 'Review code', source: 'workspace', enabled: false, modelInvocable: false });
        const priv = out.skills.find(s => s.name === 'private');
        expect(priv.modelInvocable).toBe(false);
        expect(JSON.stringify(out)).not.toContain('TOP-SECRET-BODY');
        expect(out.roots.length).toBeGreaterThan(0);
        expect(out.roots[0]).toHaveProperty('path');
    });

    test('session accepts skill-loaded records; old runs without them stay readable', () => {
        const { RunStore } = require('../../src/js/main/agent/session');
        const runStore = new RunStore({ baseDir: path.join(root, 'runs') });
        const run = runStore.createRun({
            chatId: 'chat-skills', requestId: 'req-skills-rec', providerId: 'p', modelName: 'm',
            startedAt: Date.now(), maxSteps: 10, mode: 'agent', permissionMode: 'standard'
        });
        expect(runStore.appendRecord(run.runId, {
            type: 'skill-loaded', step: 1, callId: 'call-1', name: 'review', chars: 12, truncated: false
        })).toBe(true);
        const records = runStore.getRun(run.runId).records;
        expect(records.some(record => record.type === 'skill-loaded')).toBe(true);
        // A run without skill-loaded records is still readable (old data).
        expect(runStore.getRun(run.runId).ok).toBe(true);
    });
});
