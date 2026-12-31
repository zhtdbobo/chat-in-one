// Real Electron E2E for remembering main window position/size/maximized state
// across window recreation using real store + real screen workArea.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
let electron = require('electron');
if (typeof electron === 'string' || !electron.app) {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const relaunch = spawnSync(process.execPath, [__filename], { cwd: repo, env, stdio: 'inherit' });
    process.exit(relaunch.status ?? 1);
}
const { app, screen } = electron;
const delay = ms => new Promise(r => setTimeout(r, ms));

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-winstate-e2e-'));
    app.setPath('userData', path.join(baseDir, 'user-data'));
    const { initStore, getStore } = require('../../src/js/main/store');
    await initStore();
    const winMod = require('../../src/js/main/window');

    const wa = screen.getPrimaryDisplay().workArea;
    // Target inside primary workArea (normal, unmaximized).
    const target = {
        x: Math.round(wa.x + 40),
        y: Math.round(wa.y + 40),
        width: Math.min(1150, Math.round(wa.width) - 120),
        height: Math.min(760, Math.round(wa.height) - 120)
    };

    try {
        // 1. Default creation without saved state -> 1000x700 (or primary-clamped), no saved flag
        const w1 = winMod.createWindow();
        const firstBounds = w1.getBounds();
        assert.equal(w1.isMaximized(), false);

        // 2. Move & resize via setBounds -> debounce persists bounds into store
        w1.setBounds(target);
        await delay(700);
        winMod.flushWindowState();
        const saved = getStore().get('windowBounds');
        assert.ok(saved && typeof saved.width === 'number', 'windowBounds persisted to store');
        const afterBounds = w1.getBounds();
        assert.equal(saved.width, afterBounds.width);
        assert.equal(saved.height, afterBounds.height);
        assert.equal(saved.x, afterBounds.x);
        assert.equal(saved.y, afterBounds.y);
        assert.equal(saved.isMaximized, false);

        // 3. Close-to-tray (X button simulation: close while !isQuitting hides & saves)
        w1.close();
        await delay(200);
        assert.equal(w1.isDestroyed(), false, 'close hides to tray without destroying window');
        assert.equal(getStore().get('windowBounds').width, afterBounds.width);

        // 4. Destroy and recreate (simulates next app launch): restored bounds match
        w1.destroy();
        await delay(100);
        const w2 = winMod.createWindow();
        await delay(300);
        const b2 = w2.getBounds();
        assert.equal(b2.width, afterBounds.width, 'restored width matches');
        assert.equal(b2.height, afterBounds.height, 'restored height matches');
        assert.equal(b2.x, afterBounds.x, 'restored x matches');
        assert.equal(b2.y, afterBounds.y, 'restored y matches');

        // 5. Maximize -> saved isMaximized:true + normal bounds; recreate restores maximized state
        w2.maximize();
        await delay(250);
        winMod.flushWindowState();
        const savedMax = getStore().get('windowBounds');
        assert.equal(savedMax.isMaximized, true, 'maximized state persisted');
        w2.destroy();
        await delay(100);
        const w3 = winMod.createWindow();
        await delay(250);
        assert.equal(w3.isMaximized(), true, 'recreated window restored maximized state');
        winMod.setIsQuitting(true);
        w3.destroy();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        console.log(JSON.stringify({ ok: true, savedBounds: afterBounds, restoredBounds: b2, maximizedRestored: true, firstW: firstBounds.width }));
        app.exit(0);
    } catch (error) {
        console.error('WINDOW STATE E2E FAILED:', error);
        winMod.setIsQuitting(true);
        app.exit(1);
    }
}

main().catch(err => { console.error(err); process.exit(1); });
