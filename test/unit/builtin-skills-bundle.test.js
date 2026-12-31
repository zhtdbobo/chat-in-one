// Bundled builtin skills shipped in resources/skills/ — exact 7 names matching
// DSH's default set, adapted to LightPilot tools, discoverable & loadable.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const skills = require('../../src/js/main/agent/skills');

const EXPECTED = [
    'computer-use',
    'diagnose-windows-sandbox-acl',
    'dsh-doc',
    'dsh-upgrade-plugin',
    'office',
    'official-plugins',
    'personalized-pages'
];

describe('bundled resources/skills default skills', () => {
    const repoRoot = path.resolve(__dirname, '../..');

    test('exact 7 builtin skills discovered from <appPath>/resources/skills with 0 errors, all load untruncated', () => {
        const emptyUser = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-empty-user-skills-'));
        try {
            const found = skills.discoverSkills({ workspacePath: null, userDataDir: emptyUser, appPath: repoRoot, disabled: [] });
            expect(found.errors).toEqual([]);
            expect(found.skills).toHaveLength(7);
            expect(found.skills.every(s => s.source === 'builtin')).toBe(true);
            expect(found.skills.map(s => s.name).sort()).toEqual(EXPECTED);

            for (const name of EXPECTED) {
                const loaded = skills.loadSkill(name, { userDataDir: emptyUser, appPath: repoRoot, disabled: [] });
                expect(loaded.ok).toBe(true);
                expect(loaded.truncated).toBe(false);
                expect(loaded.content).toContain(`<skill_content name="${name}">`);
                expect(loaded.chars).toBeGreaterThan(500);
            }

            const dir = skills.buildSkillsDirectory(found.skills, { disabled: [] });
            expect(dir.listed).toBe(7);
            expect(dir.omitted).toBe(0);
            expect(dir.truncated).toBe(false);
        } finally {
            try { fs.rmSync(emptyUser, { recursive: true, force: true }); } catch (_) {}
        }
    });

    test('workspace skill with same name overrides builtin skill (priority order preserved)', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-ws-override-skill-'));
        try {
            const dir = path.join(tmp, '.chat-in-one', 'skills', 'office');
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: office\ndescription: workspace office override\n---\n\nWORKSPACE_OFFICE_BODY\n', 'utf8');
            const found = skills.discoverSkills({ workspacePath: tmp, userDataDir: path.join(tmp, 'user'), appPath: repoRoot, disabled: [] });
            const office = found.skills.find(s => s.name === 'office');
            expect(office.source).toBe('workspace');
            expect(found.skills).toHaveLength(7); // deduped by name, workspace wins
            expect(skills.loadSkill('office', { workspacePath: tmp, userDataDir: path.join(tmp, 'user'), appPath: repoRoot }).content).toContain('WORKSPACE_OFFICE_BODY');
        } finally {
            try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
        }
    });

    test('package.json build.files packs resources/skills into app.asar', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
        expect(pkg.build.files).toContain('**/*');
    });
});
