'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    cleanEntryName, listWorkspaceDir, readWorkspaceFile,
    createWorkspaceEntry, renameWorkspaceEntry, deleteWorkspaceEntry
} = require('../../src/js/main/workspaceFiles');

describe('workspace file explorer core', () => {
    let root;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-files-'));
    });
    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('create, list, read, rename and trash delete roundtrip inside workspace', async () => {
        const fakeShell = { trashItem: jest.fn(async abs => { fs.rmSync(abs, { recursive: true, force: true }); }) };
        expect((await createWorkspaceEntry(root, '.', 'notes', true)).ok).toBe(true);
        expect((await createWorkspaceEntry(root, 'notes', 'a.txt', false)).ok).toBe(true);
        expect((await createWorkspaceEntry(root, 'notes', 'bad/name.txt', false)).ok).toBe(false);
        fs.writeFileSync(path.join(root, 'notes', 'a.txt'), 'hello 世界', 'utf8');

        const list = await listWorkspaceDir(root, '.');
        expect(list.ok).toBe(true);
        expect(list.items.map(i => i.name)).toContain('notes');
        const sub = await listWorkspaceDir(root, 'notes');
        expect(sub.items[0]).toMatchObject({ name: 'a.txt', isDir: false, relPath: 'notes/a.txt' });

        const read = await readWorkspaceFile(root, 'notes/a.txt');
        expect(read.ok && read.content).toBe('hello 世界');

        const ren = await renameWorkspaceEntry(root, 'notes/a.txt', 'b.txt');
        expect(ren.ok).toBe(true);
        expect(fs.existsSync(path.join(root, 'notes', 'b.txt'))).toBe(true);

        const delRoot = await deleteWorkspaceEntry(root, '.', fakeShell);
        expect(delRoot.ok).toBe(false);
        const del = await deleteWorkspaceEntry(root, 'notes/b.txt', fakeShell);
        expect(del.ok && fakeShell.trashItem).toBeTruthy();
        expect(fakeShell.trashItem).toHaveBeenCalledTimes(1);
    });

    test('blocks traversal outside workspace and duplicate/invalid names and .git ops', async () => {
        const outside = path.join(os.tmpdir(), 'outside-' + path.basename(root) + '.txt');
        fs.writeFileSync(outside, 'secret');
        try {
            const readOut = await readWorkspaceFile(root, '../' + path.basename(outside));
            expect(readOut.ok).toBe(false);
            const listOut = await listWorkspaceDir(root, '../../');
            expect(listOut.ok).toBe(false);
            const createOut = await createWorkspaceEntry(root, '..', 'evil.txt', false);
            expect(createOut.ok).toBe(false);
            expect(cleanEntryName('a/b')).toBeNull();
            expect(cleanEntryName('..')).toBeNull();

            fs.mkdirSync(path.join(root, '.git'));
            fs.writeFileSync(path.join(root, '.git', 'config'), '[core]');
            const renGit = await renameWorkspaceEntry(root, '.git/config', 'config2');
            expect(renGit.ok).toBe(false);
            const list = await listWorkspaceDir(root, '.');
            expect(list.items.some(i => i.name === '.git')).toBe(false);

            fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
            const binRead = await readWorkspaceFile(root, 'bin.dat');
            expect(binRead.binary).toBe(true);
        } finally {
            fs.rmSync(outside, { force: true });
        }
    });
});
