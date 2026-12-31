// Real Chromium DOM E2E for chat Archive / Restore / Delete menus & modal.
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
const delay = ms => new Promise(r => setTimeout(r, ms));

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-chat-arch-e2e-'));
    const userData = path.join(baseDir, 'user-data');
    const wsDir = path.join(baseDir, 'ws');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });
    app.setPath('userData', userData);

    const { initStore, getStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    const store = await initStore();
    store.set('agentWorkspaces', [{ id: 'ws-arch', name: 'ws-arch', path: wsDir, addedAt: Date.now() }]);
    const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
    seeded.mcpServers = [];
    store.set('settings', seeded);
    store.set('chats', [
        { id: 'ch-a', title: 'Alpha对话', model: 'p|m', workspaceId: 'ws-arch', messages: [{ role: 'user', content: 'a' }] },
        { id: 'ch-b', title: 'Beta对话', model: 'p|m', workspaceId: 'ws-arch', messages: [{ role: 'user', content: 'b' }] },
        { id: 'ch-c', title: 'Gamma对话', model: 'p|m', workspaceId: 'ws-arch', messages: [{ role: 'user', content: 'c' }] }
    ]);
    dialog.showMessageBox = async () => ({ response: 0 });
    setupIpcHandlers();

    const win = new BrowserWindow({
        show: false, width: 1280, height: 900,
        webPreferences: {
            preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false,
            sandbox: true, backgroundThrottling: false, offscreen: true
        }
    });
    const errors = [];
    win.webContents.on('console-message', (event, ...args) => {
        const msg = event.message ?? args[1];
        if (/Uncaught|ReferenceError|SyntaxError/i.test(String(msg || ''))) errors.push(String(msg));
    });

    try {
        await win.loadFile(path.join(repo, 'index.html'));
        const exec = code => win.webContents.executeJavaScript(code, true);
        for (let i = 0; i < 100; i++) {
            if (await exec('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length === 3 && typeof renderChatList === "function"')) break;
            await delay(100);
        }
        await exec('(async () => { await Agent.refreshWorkspaces(); renderChatList(); return true; })()');

        // 1. Right-click context menu on Beta chat -> archive (moves out of sidebar entirely; managed in Settings)
        const menuCheck = await exec(`(() => {
            const item = document.querySelector('.chat-item[data-chat-id="ch-b"]');
            item.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 160, clientY: 160 }));
            const menu = document.getElementById('chat-item-context-menu');
            const labels = menu ? Array.from(menu.querySelectorAll('.chat-context-item')).map(b => b.textContent.trim()) : [];
            // Click 归档对话
            const archiveBtn = menu && menu.querySelector('[data-action="archive"]');
            archiveBtn.click();
            const after = document.querySelector('.chat-item[data-chat-id="ch-b"]');
            const archivedGroup = document.getElementById('archived-chats-group');
            return {
                labels,
                closedAfterClick: !document.getElementById('chat-item-context-menu'),
                anywhereInSidebarHasBeta: !!document.querySelector('#chat-list .chat-item[data-chat-id="ch-b"]'),
                noSidebarArchivedGroup: !archivedGroup
            };
        })()`);
        assert.deepEqual(menuCheck.labels, ['置顶对话', '分叉对话', '归档对话', '导出运行轨迹日志', '复制 Session ID', '导出对话记录', '删除对话']);
        assert.equal(menuCheck.closedAfterClick, true);
        assert.equal(menuCheck.anywhereInSidebarHasBeta, false, 'archived chat hidden from sidebar list');
        assert.equal(menuCheck.noSidebarArchivedGroup, true, 'no bottom archived group in sidebar (moved to Settings)');
        assert.equal(getStore().get('chats').find(c => c.id === 'ch-b') && getStore().get('chats').find(c => c.id === 'ch-b').archivedAt > 0, true, 'archivedAt persisted to main store');

        // 2. Settings -> 已归档对话 tab lists archived chat; 恢复 restores to original group without submitting settings form
        const restoreCheck = await exec(`(async () => {
            openSettings();
            document.querySelector('.settings-tab[data-tab="tab-archived"]').click();
            await new Promise(r => setTimeout(r, 100));
            const tabActive = document.getElementById('tab-archived').classList.contains('active');
            const row = document.querySelector('#archived-settings-list .archived-settings-item[data-chat-id="ch-b"]');
            const rowText = row ? row.textContent : '';
            // Search filter inside settings archived list
            const filterEl = document.getElementById('archived-chats-filter');
            filterEl.value = '不存在的标题xyz';
            filterEl.dispatchEvent(new Event('input'));
            const filteredEmpty = document.querySelectorAll('#archived-settings-list .archived-settings-item').length === 0;
            filterEl.value = '';
            filterEl.dispatchEvent(new Event('input'));
            const row2 = document.querySelector('#archived-settings-list .archived-settings-item[data-chat-id="ch-b"]');
            row2.querySelector('.archived-restore-btn').click();
            await new Promise(r => setTimeout(r, 150));
            const modalStillOpen = document.getElementById('settings-modal').style.display === 'flex';
            const settingsFormNotSubmitted = tabActive && document.getElementById('tab-archived').classList.contains('active');
            const rowGone = !document.querySelector('#archived-settings-list .archived-settings-item[data-chat-id="ch-b"]');
            closeSettings();
            return {
                tabActive,
                rowTextHasTitleAndMeta: rowText.includes('Beta对话') && rowText.includes('原工作区'),
                filteredEmpty, modalStillOpen, settingsFormNotSubmitted, rowGone,
                backInWorkspace: !!document.querySelector('.workspace-group[data-workspace-id="ws-arch"] .chat-item[data-chat-id="ch-b"]'),
                flagCleared: !state.chats.find(c => c.id === 'ch-b').archivedAt
            };
        })()`);
        assert.equal(restoreCheck.tabActive, true);
        assert.equal(restoreCheck.rowTextHasTitleAndMeta, true);
        assert.equal(restoreCheck.filteredEmpty, true);
        assert.equal(restoreCheck.modalStillOpen, true, 'settings modal stays open after clicking 恢复 (button type=button)');
        assert.equal(restoreCheck.settingsFormNotSubmitted, true, 'settings form NOT submitted');
        assert.equal(restoreCheck.rowGone, true);
        assert.equal(restoreCheck.backInWorkspace, true, 'restored chat back in original ws-arch group');
        assert.equal(restoreCheck.flagCleared, true);

        // 3. Delete via more-btn menu -> styled modal opens WITHOUT deleting yet; cancel keeps; confirm deletes & persists
        const delCheck = await exec(`(async () => {
            const item = document.querySelector('.chat-item[data-chat-id="ch-c"]');
            item.querySelector('.more-btn').click();
            document.querySelector('#chat-item-context-menu [data-action="delete"]').click();
            const modal = document.getElementById('chat-delete-modal');
            const stillThereBefore = !!state.chats.find(c => c.id === 'ch-c');
            const activeIdDefault = document.activeElement && document.activeElement.className;
            // Click cancel
            modal.querySelector('.chat-delete-cancel-btn').click();
            const modalGoneAfterCancel = !document.getElementById('chat-delete-modal');
            const stillAfterCancel = !!state.chats.find(c => c.id === 'ch-c');

            // Delete again with confirm, while simulating another chat busy
            state.isStreaming = true;
            item2 = document.querySelector('.chat-item[data-chat-id="ch-c"]');
            item2.querySelector('.more-btn').click();
            document.querySelector('#chat-item-context-menu [data-action="delete"]').click();
            document.querySelector('#chat-delete-modal .chat-delete-confirm-btn').click();
            state.isStreaming = false;
            await new Promise(r => setTimeout(r, 300));
            return {
                stillThereBefore, activeIdDefault, modalGoneAfterCancel, stillAfterCancel,
                goneAfterConfirm: !state.chats.find(c => c.id === 'ch-c'),
                modalGoneAfterConfirm: !document.getElementById('chat-delete-modal')
            };
        })()`);
        assert.equal(delCheck.stillThereBefore, true, 'chat must NOT be deleted before modal confirm');
        assert.ok(String(delCheck.activeIdDefault).includes('chat-delete-cancel-btn'), 'cancel button focused by default');
        assert.equal(delCheck.modalGoneAfterCancel, true);
        assert.equal(delCheck.stillAfterCancel, true);
        assert.equal(delCheck.goneAfterConfirm, true, 'chat deleted after confirm even when other chat busy');
        assert.equal(delCheck.modalGoneAfterConfirm, true);
        assert.equal(getStore().get('chats').some(c => c.id === 'ch-c'), false, 'deletion persisted to disk store');
        assert.deepEqual(errors, [], 'no renderer errors: ' + errors.join(';'));

        console.log(JSON.stringify({ ok: true, archiveRestoreDelete: true }));
        win.destroy();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (error) {
        console.error('CHAT ARCHIVE/DELETE E2E FAILED:', error);
        console.error('Renderer errors:', errors);
        try { win.destroy(); } catch (_) {}
        app.exit(1);
    }
}

main().catch(err => { console.error(err); process.exit(1); });
