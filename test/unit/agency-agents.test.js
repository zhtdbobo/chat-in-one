'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const {
    parseAgentMarkdown,
    unzipEntries,
    filesFromZip,
    buildCatalogFromFiles
} = require('../../src/js/main/agency/catalogCore');
const { createAgencyAgentsManager } = require('../../src/js/main/agency/manager');

function makeZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, content } of entries) {
        const nameBuf = Buffer.from(name, 'utf8');
        const data = Buffer.from(content, 'utf8');
        const comp = zlib.deflateRawSync(data);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(comp.length, 18);
        lh.writeUInt32LE(data.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        locals.push(lh, nameBuf, comp);

        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0);
        ch.writeUInt16LE(20, 4);
        ch.writeUInt16LE(20, 6);
        ch.writeUInt16LE(8, 10);
        ch.writeUInt32LE(comp.length, 20);
        ch.writeUInt32LE(data.length, 24);
        ch.writeUInt16LE(nameBuf.length, 28);
        ch.writeUInt32LE(offset, 42);
        centrals.push(ch, nameBuf);
        offset += lh.length + nameBuf.length + comp.length;
    }
    const localBuf = Buffer.concat(locals);
    const cdBuf = Buffer.concat(centrals);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(localBuf.length, 16);
    return Buffer.concat([localBuf, cdBuf, eocd]);
}

function makeTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockStore(initial = {}) {
    const data = { ...initial };
    return {
        data,
        get(k) { return data[k]; },
        set(k, v) { data[k] = JSON.parse(JSON.stringify(v)); }
    };
}

describe('agency-agents catalog core & bundled baseline', () => {
    test('bundled baseline has 269 roles across 18 divisions with Chinese labels', () => {
        const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'data', 'agency-agents-baseline.json'), 'utf8'));
        expect(baseline.agents).toHaveLength(269);
        expect(baseline.divisions).toHaveLength(18);
        expect(baseline.agents.every(a => a.nameZh && a.descZh && a.prompt.length > 50)).toBe(true);
        const lic = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'data', 'agency-agents-LICENSE.txt'), 'utf8');
        expect(lic).toContain('MIT License');
    });

    test('parseAgentMarkdown handles BOM/CRLF/quoted values/colons and rejects invalid files', () => {
        const raw = '\uFEFF---\r\nname: "前端专家"\r\ndescription: 擅长 React、组件设计: 以及性能优化\r\ncolor: "#FFAA00"\r\nemoji: 🎯\r\n---\r\n你是前端专家，请用中文回答。\r\n';
        const p = parseAgentMarkdown(raw);
        expect(p.name).toBe('前端专家');
        expect(p.description).toContain('组件设计: 以及');
        expect(p.color).toBe('#FFAA00');
        expect(p.emoji).toBe('🎯');
        expect(p.prompt).toBe('你是前端专家，请用中文回答。');
        expect(parseAgentMarkdown('plain text no frontmatter')).toBeNull();
        expect(parseAgentMarkdown('---\nname: A\n---\n')).toBeNull();
    });

    test('unzipEntries reads deflate entries and blocks zip-slip traversal paths', () => {
        const zip = makeZip([
            { name: 'repo-main/divisions.json', content: '{"divisions":{}}' },
            { name: '../outside.md', content: 'evil' },
            { name: 'repo-main/engineering/a.md', content: '---\nname: A\n---\nhello world body' }
        ]);
        const map = unzipEntries(zip);
        expect(map.has('../outside.md')).toBe(false);
        expect(map.get('repo-main/engineering/a.md').toString('utf8')).toContain('hello world body');
        expect(() => unzipEntries(Buffer.from('not a zip'))).toThrow();
    });
});

describe('agency-agents main manager lifecycle', () => {
    const tempDirs = [];
    afterAll(() => { for (const d of tempDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

    function fixtureZip() {
        const divJson = JSON.stringify({ divisions: { engineering: { label: 'Engineering', color: '#3B82F6', icon: 'Code' } } });
        return makeZip([
            { name: 'agency-agents-main/divisions.json', content: divJson },
            { name: 'agency-agents-main/engineering/engineering-frontend-developer.md', content: '---\nname: Frontend Developer\ndescription: Updated desc\nemoji: 💻\ncolor: "#111111"\n---\nUPDATED PROMPT BODY' },
            { name: 'agency-agents-main/engineering/engineering-new-role.md', content: '---\nname: New Role\ndescription: Brand new role added upstream\n---\nNEW ROLE PROMPT' },
            { name: 'agency-agents-main/LICENSE', content: 'MIT License' }
        ]);
    }

    test('baseline summary -> enable toggle persisted -> online update cached -> restart reads cache -> reset reverts', async () => {
        const dir = makeTempDir('agency-mgr-');
        tempDirs.push(dir);
        const store = makeMockStore();
        const mgr = createAgencyAgentsManager({ store, userDataDir: dir, downloadZip: async () => fixtureZip() });

        const s0 = mgr.listSummary();
        expect(s0.ok).toBe(true);
        expect(s0.meta.source).toBe('builtin');
        expect(s0.meta.totalCount).toBe(269);

        // Toggle an enabled role off and verify persistence in store
        const firstEnabled = s0.agents.find(a => a.enabled);
        expect(firstEnabled).toBeTruthy();
        const rToggle = mgr.setEnabled({ id: firstEnabled.id, enabled: false });
        expect(rToggle.ok).toBe(true);
        expect(store.get('agencyAgents').enabledIds).not.toContain(firstEnabled.id);

        // Online update via injected zip (no real network)
        const u = await mgr.updateFromUpstream();
        expect(u.ok).toBe(true);
        expect(u.count).toBe(2);
        expect(mgr.metaInfo().source).toBe('online-cache');
        expect(fs.existsSync(path.join(dir, 'agency-agents-catalog.json'))).toBe(true);
        const p = mgr.getPrompts(['engineering-frontend-developer']);
        expect(p.prompts['engineering-frontend-developer']).toBe('UPDATED PROMPT BODY');

        // Simulate app restart: a fresh manager instance reads cache + store
        const mgr2 = createAgencyAgentsManager({ store, userDataDir: dir });
        expect(mgr2.listSummary().meta.source).toBe('online-cache');
        expect(mgr2.listSummary().agents.map(a => a.id).sort()).toEqual(['engineering-frontend-developer', 'engineering-new-role']);

        // Reset back to bundled baseline removes cache
        const rr = mgr2.resetToBuiltin();
        expect(rr.meta.source).toBe('builtin');
        expect(rr.count).toBe(269);
        expect(fs.existsSync(path.join(dir, 'agency-agents-catalog.json'))).toBe(false);
    });

    test('failed online update rejects cleanly and keeps the working baseline available', async () => {
        const dir = makeTempDir('agency-mgr-fail-');
        tempDirs.push(dir);
        const store = makeMockStore();
        const mgr = createAgencyAgentsManager({
            store, userDataDir: dir,
            downloadZip: async () => { throw new Error('HTTP 403'); }
        });
        await expect(mgr.updateFromUpstream()).rejects.toThrow('HTTP 403');
        expect(mgr.listSummary().meta.source).toBe('builtin');
        expect(mgr.listSummary().meta.totalCount).toBe(269);
    });

    test('online update falls back to gh-proxy mirror when official source fails', async () => {
        const dir = makeTempDir('agency-mgr-mirror-');
        tempDirs.push(dir);
        const urls = [];
        const mgr = createAgencyAgentsManager({
            store: makeMockStore(), userDataDir: dir,
            downloadZip: async (url) => {
                urls.push(url);
                if (url.includes('gh-proxy.com')) return fixtureZip();
                throw new Error('官方源连接超时');
            }
        });
        const res = await mgr.updateFromUpstream();
        expect(res.ok).toBe(true);
        expect(res.usedMirror).toBe(true);
        expect(res.count).toBe(2);
        expect(urls).toHaveLength(2);
        expect(urls[0]).toContain('codeload.github.com');
        expect(urls[1]).toContain('gh-proxy.com');
    });

    test('filesFromZip extracts division markdowns for catalog builder', () => {
        const zip = fixtureZip();
        const { files } = filesFromZip(zip);
        const built = buildCatalogFromFiles(files, { zhMap: {} });
        expect(built.agents.map(a => a.id).sort()).toEqual(['engineering-frontend-developer', 'engineering-new-role']);
    });
});
