// v2.1 workspace registry: default workspace bootstrap, rename, remove migration.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const mockApp = {
    isPackaged: false,
    getPath: jest.fn()
};
const mockData = { agentWorkspaces: [], chats: [], settings: {} };
let mockFailChatsSet = false;
jest.mock('electron', () => ({ app: mockApp }));
jest.mock('../../src/js/main/store', () => ({
    getStore: jest.fn(() => ({
        get: key => mockData[key],
        set: (key, value) => {
            if (mockFailChatsSet && key === 'chats') throw new Error('disk full');
            mockData[key] = value;
        }
    }))
}));

const workspaces = require('../../src/js/main/agent/workspaces');
const permissionState = require('../../src/js/main/agent/permissionState');

let root, documents, userData;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-workspaces-'));
    documents = path.join(root, 'documents');
    userData = path.join(root, 'userData');
    fs.mkdirSync(documents, { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    mockApp.isPackaged = false;
    mockApp.getPath.mockImplementation(key => key === 'documents' ? documents : (key === 'userData' ? userData : ''));
    mockData.agentWorkspaces = [];
    mockData.chats = [];
    mockFailChatsSet = false;
    permissionState.clearAllPermissionStates();
    delete process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR;
    delete process.env.LIGHTPILOT_DEFAULT_WORKSPACE_DIR;
});
afterEach(() => {
    delete process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR;
    delete process.env.LIGHTPILOT_DEFAULT_WORKSPACE_DIR;
    fs.rmSync(root, { recursive: true, force: true });
});

test('ensureDefaultWorkspace relocates an existing legacy default workspace folder into documents/LightPilot/workspace', () => {
    const legacyDir = path.join(documents, 'chat-in-one', 'workspace');
    fs.mkdirSync(path.join(legacyDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'keep.txt'), 'precious user file');
    mockData.agentWorkspaces = [{ id: 'ws-default', name: '默认工作区', path: legacyDir, addedAt: 1 }];
    const r = workspaces.ensureDefaultWorkspace();
    expect(r.ok).toBe(true);
    expect(r.workspace.path).toBe(fs.realpathSync.native(path.join(documents, 'LightPilot', 'workspace')));
    expect(fs.readFileSync(path.join(r.workspace.path, 'keep.txt'), 'utf8')).toBe('precious user file');
    expect(fs.existsSync(path.join(r.workspace.path, 'sub'))).toBe(true); // relative tree preserved
    expect(fs.existsSync(legacyDir)).toBe(false);
});

test('ensureDefaultWorkspace creates and registers ws-default idempotently under documents/LightPilot/workspace', () => {
    const first = workspaces.ensureDefaultWorkspace();
    expect(first.ok).toBe(true);
    expect(first.created).toBe(true);
    expect(first.workspace.id).toBe('ws-default');
    expect(first.workspace.name).toBe('默认工作区');
    expect(first.workspace.path).toBe(fs.realpathSync.native(path.join(documents, 'LightPilot', 'workspace')));
    expect(fs.statSync(first.workspace.path).isDirectory()).toBe(true);
    expect(mockData.agentWorkspaces).toHaveLength(1);
    const second = workspaces.ensureDefaultWorkspace();
    expect(second.ok).toBe(true);
    expect(second.created).toBe(false);
    expect(mockData.agentWorkspaces).toHaveLength(1);
    expect(workspaces.listWorkspaces()[0].id).toBe('ws-default');
});

test('ensureDefaultWorkspace falls back to userData/workspace when documents is unavailable', () => {
    mockApp.getPath.mockImplementation(key => {
        if (key === 'documents') throw new Error('documents unavailable');
        return userData;
    });
    const result = workspaces.ensureDefaultWorkspace();
    expect(result.ok).toBe(true);
    expect(result.workspace.path).toBe(fs.realpathSync.native(path.join(userData, 'workspace')));
});

test('packaged build ignores CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR override', () => {
    const override = path.join(root, 'override-workspace');
    process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR = override;
    mockApp.isPackaged = true;
    const result = workspaces.ensureDefaultWorkspace();
    expect(result.ok).toBe(true);
    expect(result.workspace.path).not.toContain('override-workspace');
    expect(result.workspace.path).toContain(path.join('LightPilot', 'workspace'));
});

test('renameWorkspace validates name and never touches the path', () => {
    const ensured = workspaces.ensureDefaultWorkspace();
    const originalPath = ensured.workspace.path;
    const renamed = workspaces.renameWorkspace('ws-default', '我的默认');
    expect(renamed.ok).toBe(true);
    expect(renamed.workspace.name).toBe('我的默认');
    expect(renamed.workspace.path).toBe(originalPath);
    expect(workspaces.renameWorkspace('ws-default', '   ').code).toBe('invalid_name');
    expect(workspaces.renameWorkspace('ws-default', 'x'.repeat(41)).code).toBe('invalid_name');
    expect(workspaces.renameWorkspace('ws-default', 'a\u0001b').code).toBe('invalid_name');
    expect(workspaces.renameWorkspace('ws-default', 'a\u202Eb').code).toBe('invalid_name');
    expect(workspaces.renameWorkspace('missing', 'name').code).toBe('not_found');
});

test('removeWorkspace rejects default and migrates referencing chats to unassigned (clears workspaceId, keeps disk)', () => {
    const ensured = workspaces.ensureDefaultWorkspace();
    const dir = path.join(root, 'project-a');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'keep.txt'), 'keep');
    const added = workspaces.addWorkspace(dir);
    expect(added.ok).toBe(true);
    mockData.chats = [
        { id: 'c1', workspaceId: added.workspace.id, messages: [] },
        { id: 'c2', workspaceId: ensured.workspace.id, messages: [] }
    ];
    permissionState.grantFullAuto('c1', { workspaceId: added.workspace.id });
    expect(workspaces.removeWorkspace('ws-default')).toMatchObject({ ok: false, code: 'default_workspace' });
    const removed = workspaces.removeWorkspace(added.workspace.id);
    expect(removed.ok).toBe(true);
    expect(removed.movedChatIds).toEqual(['c1']);
    expect(removed.movedCount).toBe(1);
    expect(permissionState.getPermissionMode('c1')).toBe('standard');
    expect(mockData.chats.find(c => c.id === 'c1')).not.toHaveProperty('workspaceId');
    expect(mockData.chats.find(c => c.id === 'c2').workspaceId).toBe('ws-default');
    expect(fs.existsSync(path.join(dir, 'keep.txt'))).toBe(true);
    expect(workspaces.listWorkspaces().some(w => w.id === added.workspace.id)).toBe(false);
});

test('V21-A3: removeWorkspace clears permission first and restores both store keys when the second write throws', () => {
    workspaces.ensureDefaultWorkspace();
    const dir = path.join(root, 'project-b');
    fs.mkdirSync(dir, { recursive: true });
    const added = workspaces.addWorkspace(dir);
    mockData.chats = [{ id: 'c1', workspaceId: added.workspace.id, messages: [] }];
    permissionState.grantFullAuto('c1', { workspaceId: added.workspace.id });
    const beforeWorkspaces = JSON.parse(JSON.stringify(mockData.agentWorkspaces));
    const beforeChats = JSON.parse(JSON.stringify(mockData.chats));

    mockFailChatsSet = true;
    const failed = workspaces.removeWorkspace(added.workspace.id);
    expect(failed).toMatchObject({ ok: false, code: 'store_error' });
    expect(mockData.agentWorkspaces).toEqual(beforeWorkspaces);
    expect(mockData.chats).toEqual(beforeChats);
    expect(permissionState.getPermissionMode('c1')).toBe('standard');

    mockFailChatsSet = false;
    const retried = workspaces.removeWorkspace(added.workspace.id);
    expect(retried.ok).toBe(true);
    expect(mockData.chats.find(c => c.id === 'c1')).not.toHaveProperty('workspaceId');
});
