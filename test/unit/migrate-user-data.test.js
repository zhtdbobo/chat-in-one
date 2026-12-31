// One-time userData migration from legacy folder to LightPilot + legacy cache cleanup.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateLegacyUserData, cleanupLegacyUpdaterCache } = require('../../src/js/main/migrateUserData');

describe('migrateLegacyUserData', () => {
    let base;
    beforeEach(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-mig-test-')); });
    afterEach(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {} });

    test('moves full user state to %APPDATA%/LightPilot, drops caches, removes legacy dir, keeps encrypted store intact', () => {
        const legacy = path.join(base, 'chat-in-one');
        const target = path.join(base, 'LightPilot');
        fs.mkdirSync(path.join(legacy, 'agent-runs'), { recursive: true });
        fs.mkdirSync(path.join(legacy, 'wechat-bot'), { recursive: true });
        fs.mkdirSync(path.join(legacy, 'Local Storage'), { recursive: true });
        fs.mkdirSync(path.join(legacy, 'Cache'), { recursive: true });
        fs.writeFileSync(path.join(legacy, 'config.json'), '{"chats":[1,2,3],"safeKey":"safe:v1:abc"}');
        fs.writeFileSync(path.join(legacy, 'agent-runs', 'r1.jsonl'), '{"type":"run-header"}');
        fs.writeFileSync(path.join(legacy, 'wechat-bot', 'state.json'), '{"bot_token":"safe:v1:tok"}');
        fs.writeFileSync(path.join(legacy, '.updaterId'), 'upd-123');
        fs.writeFileSync(path.join(legacy, 'Local Storage', 'leveldb.ldb'), 'prefs');
        fs.writeFileSync(path.join(legacy, 'Cache', 'cache-index'), 'cache');

        const r = migrateLegacyUserData({ appDataDir: base });
        expect(r.migrated).toBe(true);
        expect(r.userDataDir).toBe(target);
        expect(fs.readFileSync(path.join(target, 'config.json'), 'utf8')).toContain('safe:v1:abc');
        expect(fs.existsSync(path.join(target, 'agent-runs', 'r1.jsonl'))).toBe(true);
        expect(fs.existsSync(path.join(target, 'wechat-bot', 'state.json'))).toBe(true);
        expect(fs.existsSync(path.join(target, 'Local Storage', 'leveldb.ldb'))).toBe(true);
        expect(fs.existsSync(path.join(target, '.updaterId'))).toBe(true);
        expect(fs.existsSync(path.join(target, 'Cache'))).toBe(false);
        expect(fs.existsSync(legacy)).toBe(false); // legacy directory removed completely

        // Second call is a no-op and never overwrites updated target store
        fs.writeFileSync(path.join(target, 'config.json'), '{"updated":true}');
        const r2 = migrateLegacyUserData({ appDataDir: base });
        expect(r2.migrated).toBe(false);
        expect(fs.readFileSync(path.join(target, 'config.json'), 'utf8')).toContain('"updated":true');
    });

    test('fresh install with no legacy dir creates clean LightPilot dir and reports no_legacy', () => {
        const r = migrateLegacyUserData({ appDataDir: base });
        expect(r.migrated).toBe(false);
        expect(r.reason).toBe('no_legacy');
        expect(r.userDataDir).toBe(path.join(base, 'LightPilot'));
        expect(fs.existsSync(r.userDataDir)).toBe(true);
    });

    test('cleanupLegacyUpdaterCache removes only old updater download cache folder', () => {
        const oldCache = path.join(base, 'chat-in-one-updater');
        fs.mkdirSync(oldCache, { recursive: true });
        fs.writeFileSync(path.join(oldCache, 'installer.exe'), 'cached');
        expect(cleanupLegacyUpdaterCache(base)).toBe(true);
        expect(fs.existsSync(oldCache)).toBe(false);
    });
});
