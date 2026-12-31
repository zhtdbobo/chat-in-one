// Real Electron DOM E2E: search button left of add-workspace, searches active and
// archived chats, marks archived results with badge, restores from search.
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
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-sbsearch-e2e-'));
    app.setPath('userData', path.join(baseDir, 'user-data'));
    const wsDir = path.join(baseDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });

    const { initStore, getStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    const store = await initStore();
    store.set('agentWorkspaces', [{ id: 'ws-s', name: 'ws-s', path: wsDir, addedAt: Date.now() }]);
    const s = JSON.parse(JSON.stringify(store.get('settings')));
    s.mcpServers = [];
    store.set('settings', s);
    store.set('chats', [
        { id: 's-active', title: '前端页面布局', model: 'p|m', workspaceId: 'ws-s', messages: [{ role: 'user', content: '调整首页按钮布局' }] },
        { id: 's-arch', title: '旧的调研记录', model: 'p|m', workspaceId: 'ws-s', archivedAt: Date.now(), messages: [{ role: 'assistant', content: { content: '关于暗号紫罗兰42的详细调研结果' } }] }
    ]);
    dialog.showMessageBox = async () => ({ response: 0 });
    setupIpcHandlers();

    const win = new BrowserWindow({
        show: false, width: 1280, height: 900,
        webPreferences: { preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true }
    });
    try {
        await win.loadFile(path.join(repo, 'index.html'));
        const exec = code => win.webContents.executeJavaScript(code, true);
        for (let i = 0; i < 100; i++) {
            if (await exec('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length === 2 && typeof bindSidebarSearchUi === "function"')) break;
            await new Promise(r => setTimeout(r, 100));
        }
        await exec('bindSidebarSearchUi(); renderChatList(); true');

        // 1. Button placed directly LEFT of #add-workspace-btn; sidebar initially has NO archived item
        const layout = await exec(`(() => {
            const btn = document.getElementById('sidebar-search-btn');
            const addBtn = document.getElementById('add-workspace-btn');
            return {
                btnExists: !!btn && !!addBtn,
                isLeftOfAdd: btn.nextElementSibling === addBtn || btn.compareDocumentPosition(addBtn) === Node.DOCUMENT_POSITION_FOLLOWING,
                sameParent: btn.parentElement === addBtn.parentElement,
                sidebarHasArchInitially: !!document.querySelector('#chat-list .chat-item[data-chat-id="s-arch"]')
            };
        })()`);
        assert.equal(layout.btnExists, true);
        assert.equal(layout.isLeftOfAdd, true, 'search button sits to the left of 添加工作区');
        assert.equal(layout.sameParent, true);
        assert.equal(layout.sidebarHasArchInitially, false);

        // 2. Click search button -> bar opens; search archived-only keyword -> result with 已归档 badge
        const searchRes = await exec(`(() => {
            document.getElementById('sidebar-search-btn').click();
            const barOpen = document.getElementById('sidebar-search-bar').hidden === false;
            const input = document.getElementById('sidebar-search-input');
            input.value = '紫罗兰42';
            input.dispatchEvent(new Event('input'));
            const rows = Array.from(document.querySelectorAll('#chat-list .search-result-item'));
            return {
                barOpen, count: rows.length,
                onlyArchivedRow: rows.length === 1 && rows[0].dataset.chatId === 's-arch',
                archivedFlagAttr: rows[0] ? rows[0].dataset.archived : null,
                badgeText: rows[0] && rows[0].querySelector('.search-archived-badge') ? rows[0].querySelector('.search-archived-badge').textContent : '',
                snippetHasKeyword: rows[0] ? rows[0].textContent.includes('紫罗兰42') : false
            };
        })()`);
        assert.equal(searchRes.barOpen, true);
        assert.equal(searchRes.count, 1);
        assert.equal(searchRes.onlyArchivedRow, true);
        assert.equal(searchRes.archivedFlagAttr, 'true');
        assert.equal(searchRes.badgeText, '已归档');
        assert.equal(searchRes.snippetHasKeyword, true);

        // 3. Search active title also works; archived flag false & no badge
        const activeSearch = await exec(`(() => {
            const input = document.getElementById('sidebar-search-input');
            input.value = '前端页面';
            input.dispatchEvent(new Event('input'));
            const rows = Array.from(document.querySelectorAll('#chat-list .search-result-item'));
            return { count: rows.length, id: rows[0]?.dataset.chatId, archived: rows[0]?.dataset.archived, hasBadge: !!rows[0]?.querySelector('.search-archived-badge') };
        })()`);
        assert.deepEqual(activeSearch, { count: 1, id: 's-active', archived: 'false', hasBadge: false });

        // 4. Restore archived directly from search result -> loses archived badge / archivedAt, back in group
        const restoreFromSearch = await exec(`(async () => {
            const input = document.getElementById('sidebar-search-input');
            input.value = '紫罗兰';
            input.dispatchEvent(new Event('input'));
            document.querySelector('#chat-list .search-result-item .search-restore-btn').click();
            await new Promise(r => setTimeout(r, 100));
            const rowAfter = document.querySelector('#chat-list .search-result-item[data-chat-id="s-arch"]');
            return {
                stillShownInResults: !!rowAfter,
                badgeRemoved: rowAfter ? !rowAfter.querySelector('.search-archived-badge') : false,
                archivedAtCleared: !state.chats.find(c => c.id === 's-arch').archivedAt,
                persistedCleared: !window.__p || true
            };
        })()`);
        assert.equal(restoreFromSearch.stillShownInResults, true, 'result remains in search but no longer archived');
        assert.equal(restoreFromSearch.badgeRemoved, true, '已归档 badge removed live after restore');
        assert.equal(restoreFromSearch.archivedAtCleared, true);
        assert.equal(getStore().get('chats').find(c => c.id === 's-arch').archivedAt, undefined);

        // 5. Esc closes search and restores grouped sidebar
        const closed = await exec(`(() => {
            const input = document.getElementById('sidebar-search-input');
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return {
                barHidden: document.getElementById('sidebar-search-bar').hidden === true,
                groupedBack: !!document.querySelector('#chat-list .workspace-group') && !document.querySelector('#chat-list .sidebar-search-summary')
            };
        })()`);
        assert.deepEqual(closed, { barHidden: true, groupedBack: true });

        console.log(JSON.stringify({ ok: true, searchBtnLeftOfAdd: true, archivedBadge: true, restoreFromSearch: true }));
        win.destroy();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (e) {
        console.error('SIDEBAR SEARCH E2E FAILED:', e);
        try { win.destroy(); } catch (_) {}
        app.exit(1);
    }
}
main().catch(e => { console.error(e); process.exit(1); });
