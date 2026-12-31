// One-time userData directory migration from legacy %APPDATA%\chat-in-one to
// %APPDATA%\LightPilot. Pure Node (no Electron import) so unit tests can run it
// against temporary directories directly.
'use strict';

const fs = require('fs');
const path = require('path');

// Pure Chromium caches / locks are safe to drop during move (recreated on launch).
const EXCLUDED_TOP_ENTRIES = new Set([
    'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
    'Dictionaries', 'Shared Dictionary', 'Crashpad'
]);
const TRANSIENT_PREFIXES = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];

function migrateLegacyUserData({ appDataDir, legacyName = 'chat-in-one', newName = 'LightPilot' } = {}) {
    if (!appDataDir) return { migrated: false, reason: 'no_appdata', userDataDir: '' };
    const target = path.join(appDataDir, newName);
    const legacy = path.join(appDataDir, legacyName);
    try {
        const targetCfg = path.join(target, 'config.json');
        // Already migrated (target already has a real store) -> never touch again.
        if (fs.existsSync(targetCfg)) return { migrated: false, reason: 'target_exists', userDataDir: target };
        const legacyExists = fs.existsSync(legacy) && fs.statSync(legacy).isDirectory();
        if (!legacyExists) {
            fs.mkdirSync(target, { recursive: true });
            return { migrated: false, reason: 'no_legacy', userDataDir: target };
        }

        fs.mkdirSync(target, { recursive: true });
        let movedCount = 0;
        for (const name of fs.readdirSync(legacy)) {
            if (EXCLUDED_TOP_ENTRIES.has(name) || TRANSIENT_PREFIXES.some(p => name.startsWith(p))) continue;
            const from = path.join(legacy, name);
            const to = path.join(target, name);
            if (fs.existsSync(to)) continue;
            try {
                // Same volume rename: atomic, instant, no duplicate data footprint.
                fs.renameSync(from, to);
                movedCount++;
            } catch (_) {
                try {
                    fs.cpSync(from, to, { recursive: true });
                    fs.rmSync(from, { recursive: true, force: true });
                    movedCount++;
                } catch (_) { /* keep remaining item in legacy rather than lose it */ }
            }
        }
        // Remove legacy folder only if no config.json was left behind in it.
        if (!fs.existsSync(path.join(legacy, 'config.json'))) {
            try { fs.rmSync(legacy, { recursive: true, force: true }); } catch (_) {}
        }
        if (fs.existsSync(path.join(legacy, 'config.json')) && !fs.existsSync(targetCfg)) {
            return { migrated: false, reason: 'fallback_legacy', userDataDir: legacy };
        }
        return { migrated: movedCount > 0, reason: 'moved', userDataDir: target };
    } catch (_) {
        // Never block startup on migration failure; use legacy if its store survived.
        if (fs.existsSync(path.join(legacy, 'config.json'))) return { migrated: false, reason: 'error_fallback', userDataDir: legacy };
        try { fs.mkdirSync(target, { recursive: true }); } catch (__) {}
        return { migrated: false, reason: 'error_target', userDataDir: target };
    }
}

// Old electron-updater download cache folder (pure installer cache, not user data).
function cleanupLegacyUpdaterCache(localAppDataDir) {
    if (!localAppDataDir) return false;
    const cacheDir = path.join(localAppDataDir, 'chat-in-one-updater');
    try {
        if (fs.existsSync(cacheDir)) fs.rmSync(cacheDir, { recursive: true, force: true });
        return true;
    } catch (_) { return false; }
}

module.exports = { migrateLegacyUserData, cleanupLegacyUpdaterCache };
