// Real Electron E2E: update-available button appears ONLY when update exists
// (incl. cache catch-up before renderer loads), click opens release-notes modal,
// live progress & downloaded state update modal button (no real install run).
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
const { app, BrowserWindow, dialog } = electron;

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-updbanner-e2e-'));
    app.setPath('userData', path.join(baseDir, 'user-data'));
    const { initStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    const updater = require('../../src/js/main/updater');
    await initStore();
    setupIpcHandlers();
    dialog.showMessageBox = async () => ({ response: 1 });

    // Emit update-available BEFORE window exists -> tests get-update-state cache catch-up on load.
    // Prevent background release-notes fetch from reaching network by pre-seeding via available with notes.
    updater.sendUpdateStatus({
        type: 'available', version: '9.9.9',
        releaseNotes: '## 9.9.9 更新内容\n\n- 新增自动化测试功能甲\n- 修复已知问题乙'
    });

    const win = new BrowserWindow({
        show: false, width: 1200, height: 850,
        webPreferences: { preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true }
    });
    try {
        await win.loadFile(path.join(repo, 'index.html'));
        const exec = code => win.webContents.executeJavaScript(code, true);
        let visible = false;
        for (let i = 0; i < 100; i++) {
            visible = await exec('!!(document.getElementById("update-available-btn") && !document.getElementById("update-available-btn").hidden)');
            if (visible) break;
            await new Promise(r => setTimeout(r, 100));
        }
        assert.equal(visible, true, 'update button visible from cached state after renderer load');
        const initialLabel = await exec('document.getElementById("update-available-btn-label").textContent');
        assert.ok(initialLabel.includes('9.9.9'), 'button label shows new version: ' + initialLabel);

        // Click update button -> styled update content modal pops up with release notes
        const modalCheck = await exec(`(async () => {
            document.getElementById('update-available-btn').click();
            await new Promise(r => setTimeout(r, 150));
            const m = document.getElementById('update-content-modal');
            if (!m) return { exists: false };
            return {
                exists: true,
                heading: m.querySelector('.update-modal-heading').textContent,
                notesText: m.querySelector('.update-notes-body').textContent,
                hasProgress: !m.querySelector('.update-progress-wrap').hidden,
                primaryText: m.querySelector('.update-primary-btn').textContent
            };
        })()`);
        assert.equal(modalCheck.exists, true);
        assert.ok(modalCheck.heading.includes('9.9.9'));
        assert.ok(modalCheck.notesText.includes('新增自动化测试功能甲') && modalCheck.notesText.includes('修复已知问题乙'), 'notes rendered: ' + modalCheck.notesText);
        assert.equal(modalCheck.hasProgress, false, 'progress bar hidden before user confirms download');
        assert.equal(modalCheck.primaryText, '确认下载更新');

        // Confirm-before-download flow: clicking 确认下载更新 calls downloadUpdate once, then progress 45%
        let fakeDownloadCalls = 0;
        updater.__test.setAutoUpdater({
            downloadUpdate: async () => {
                fakeDownloadCalls++;
                updater.sendUpdateStatus({ type: 'progress', percent: 3 });
            }
        });
        await exec(`document.querySelector('#update-content-modal .update-primary-btn').click()`);
        await new Promise(r => setTimeout(r, 300));
        assert.equal(fakeDownloadCalls, 1, 'download started ONLY after user clicked 确认下载更新');

        // Progress event updates modal progress bar & primary disabled
        updater.sendUpdateStatus({ type: 'progress', percent: 45 });
        await new Promise(r => setTimeout(r, 150));
        const prog = await exec(`(() => {
            const m = document.getElementById('update-content-modal');
            return { width: m.querySelector('.update-progress-bar').style.width, text: m.querySelector('.update-primary-btn').textContent, disabled: m.querySelector('.update-primary-btn').disabled };
        })()`);
        assert.equal(prog.width, '45%');
        assert.equal(prog.disabled, true);
        assert.ok(prog.text.includes('45%'));

        // Downloaded event -> button shows ready and primary becomes 重启并安装更新
        updater.sendUpdateStatus({ type: 'downloaded', version: '9.9.9' });
        await new Promise(r => setTimeout(r, 150));
        const done = await exec(`(() => {
            const m = document.getElementById('update-content-modal');
            const b = document.getElementById('update-available-btn');
            return { primary: m.querySelector('.update-primary-btn').textContent, disabled: m.querySelector('.update-primary-btn').disabled, bannerReady: b.classList.contains('ready') };
        })()`);
        assert.equal(done.primary, '重启并安装更新');
        assert.equal(done.disabled, false);
        assert.equal(done.bannerReady, true);

        // Close via 稍后 -> modal closes, banner stays visible
        const closed = await exec(`(async () => {
            document.querySelector('#update-content-modal .update-later-btn').click();
            await new Promise(r => setTimeout(r, 50));
            return { modalGone: !document.getElementById('update-content-modal'), bannerStillVisible: !document.getElementById('update-available-btn').hidden };
        })()`);
        assert.deepEqual(closed, { modalGone: true, bannerStillVisible: true });

        updater.__test.setAutoUpdater(null);
        console.log(JSON.stringify({ ok: true, updateBannerAndModal: true, confirmBeforeDownload: true }));
        win.destroy();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (e) {
        console.error('UPDATE BANNER E2E FAILED:', e);
        try { win.destroy(); } catch (_) {}
        app.exit(1);
    }
}
main().catch(e => { console.error(e); process.exit(1); });
