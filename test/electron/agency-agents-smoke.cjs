// Expert Roles (agency-agents) page E2E smoke: real preload + real setupIpcHandlers
// + hidden BrowserWindow + isolated temp userData. Run:
//   npx electron test/electron/agency-agents-smoke.cjs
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
    const relaunch = spawnSync(process.execPath, [__filename, ...process.argv.slice(2)], {
        cwd: repo, env, stdio: 'inherit'
    });
    process.exit(relaunch.status ?? 1);
}
const { app, BrowserWindow, dialog } = electron;

const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-in-one-agency-e2e-'));
app.setPath('userData', path.join(baseDir, 'user-data'));
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
const delay = ms => new Promise(r => setTimeout(r, ms));

app.whenReady().then(async () => {
    const passed = [];
    let window;
    const consoleErrors = [];
    const runCheck = async (name, fn) => {
        try { await fn(); passed.push(name); console.log('PASS ' + name); }
        catch (err) { console.error('FAIL ' + name + ': ' + (err?.stack || err)); }
    };
    try {
        const { initStore } = require('../../src/js/main/store');
        const { setupIpcHandlers } = require('../../src/js/main/ipc');
        const store = await initStore();
        // Seed a configured provider so welcome screen default branch is used.
        const settings = store.get('settings') || {};
        const providers = Array.isArray(settings.providers) && settings.providers.length
            ? settings.providers : [{ id: 'p1', name: 'mock', endpoint: 'http://127.0.0.1:1/v1', models: [{ id: 'm1', name: 'm1' }] }];
        providers[0].apiKey = 'sk-test-dummy';
        providers[0].endpoint = providers[0].endpoint || 'http://127.0.0.1:1/v1';
        store.set('settings', { ...settings, providers });
        store.set('chats', [{
            id: 'c-agency-1', title: '新对话', model: `${providers[0].id}|${providers[0].models?.[0]?.id || 'm1'}`,
            messages: [], skillId: null, workspaceId: 'ws-default', createdAt: Date.now()
        }]);
        dialog.showMessageBox = async () => ({ response: 0 });
        setupIpcHandlers();

        window = new BrowserWindow({
            show: false, width: 1280, height: 860,
            webPreferences: {
                preload: path.join(repo, 'preload.js'), contextIsolation: true,
                nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true
            }
        });
        window.webContents.on('console-message', (event, ...args) => {
            const msg = String(event.message ?? args[1] ?? '');
            if (/Uncaught|ReferenceError|SyntaxError/i.test(msg)) consoleErrors.push(msg);
        });
        await window.loadFile(path.join(repo, 'index.html'));
        const exec = code => window.webContents.executeJavaScript(code);
        for (let i = 0; i < 50; i++) {
            if (await exec(`typeof state !== 'undefined' && Array.isArray(state.chats) && state.chats.length > 0 && typeof getAllCompanions === 'function'`)) break;
            await delay(100);
        }
        await exec(`if (typeof switchChat === 'function') switchChat('c-agency-1'); true`);
        // Wait for initial agency catalog IPC load
        for (let i = 0; i < 50; i++) {
            if (await exec(`getAllCompanions().length > 0`)) break;
            await delay(100);
        }

        await runCheck('expert roles live in Settings tab, sidebar button removed, legacy chip bar hidden', async () => {
            const r = await exec(`({
                noSidebarBtn: !document.getElementById('companions-btn'),
                settingsTab: !!document.querySelector('.settings-tab[data-tab="tab-agency"]'),
                tabPaneInSettings: !!(document.getElementById('settings-modal') && document.getElementById('settings-modal').contains(document.getElementById('tab-agency'))),
                panelDisplay: getComputedStyle(document.getElementById('companions-panel')).display,
                roleSelectExists: !!document.getElementById('agency-role-select')
            })`);
            assert.equal(r.noSidebarBtn, true);
            assert.equal(r.settingsTab, true);
            assert.equal(r.tabPaneInSettings, true);
            assert.equal(r.panelDisplay, 'none');
            assert.ok(r.roleSelectExists);
        });

        await runCheck('default welcome subtitle removed and placeholder/hint simplified', async () => {
            const r = await exec(`({
                welcomeP: document.querySelector('#welcome-screen p, .welcome-screen p') ? true : !document.querySelector('h1') ? false : Array.from(document.querySelectorAll('h1')).filter(h => h.textContent.includes('准备就绪')).some(h => h.parentElement.querySelector('p')),
                ph: document.getElementById('message-input').getAttribute('placeholder'),
                permHidden: document.getElementById('agent-permission-hint').hidden,
                disclaimer: !!document.querySelector('.ai-disclaimer')
            })`);
            assert.equal(r.welcomeP, false, 'configured welcome subtitle <p> should be omitted');
            assert.equal(r.ph, '描述你要做的事…');
            assert.equal(r.permHidden, true);
            assert.equal(r.disclaimer, false);
        });

        await runCheck('listAgencyAgents returns 269 Chinese-labelled roles in 18 divisions', async () => {
            const res = await exec(`window.api.listAgencyAgents()`);
            assert.equal(res.ok, true);
            assert.equal(res.agents.length, 269);
            assert.equal(res.divisions.length, 18);
            assert.ok(res.agents.every(a => a.nameLabel && a.descLabel));
        });

        await runCheck('opening expert roles opens Settings tab-agency, renders cards and search keeps focus', async () => {
            await exec(`openCompanionsManager(); true`);
            await delay(600);
            const initCount = await exec(`document.querySelectorAll('#agency-cards-grid .agency-card').length`);
            assert.equal(initCount, 269);
            const r = await exec(`(async () => {
                const input = document.getElementById('agency-search-input');
                input.focus();
                input.value = '前端';
                input.dispatchEvent(new Event('input', { bubbles: true }));
                await new Promise(r => setTimeout(r, 50));
                return {
                    cards: document.querySelectorAll('#agency-cards-grid .agency-card').length,
                    focused: document.activeElement && document.activeElement.id === 'agency-search-input',
                    settingsDisplay: document.getElementById('settings-modal').style.display,
                    tabActive: document.getElementById('tab-agency').classList.contains('active')
                };
            })()`);
            assert.ok(r.cards > 0 && r.cards < 269);
            assert.equal(r.focused, true);
            assert.equal(r.settingsDisplay, 'flex');
            assert.equal(r.tabActive, true);
        });

        await runCheck('enable toggle and "用于当前对话" apply role prompt to current chat and close page', async () => {
            const r = await exec(`(async () => {
                const before = getAllCompanions();
                // Clear search filter so we can pick a specific non-enabled role deterministically.
                const input = document.getElementById('agency-search-input');
                input.value = '';
                input.dispatchEvent(new Event('input', { bubbles: true }));
                const target = document.querySelector('.agency-card:not(.enabled) [data-use-id]');
                const roleId = target.dataset.useId;
                target.click();
                for (let i = 0; i < 30; i++) {
                    if (document.getElementById('settings-modal').style.display === 'none') break;
                    await new Promise(r => setTimeout(r, 50));
                }
                const chat = state.chats.find(c => c.id === state.currentChatId);
                const sel = document.getElementById('agency-role-select');
                return {
                    roleId,
                    closed: document.getElementById('settings-modal').style.display === 'none',
                    chatSkillId: chat && chat.skillId,
                    selectValue: sel.value,
                    enabledIds: (await window.api.listAgencyAgents()).agents.filter(a => a.enabled).map(a => a.id)
                };
            })()`);
            assert.ok(r.roleId);
            assert.equal(r.closed, true);
            assert.equal(r.chatSkillId, r.roleId);
            assert.equal(r.selectValue, r.roleId);
            assert.ok(r.enabledIds.includes(r.roleId));
        });

        await runCheck('permission below input, no top-right MCP selector, single add-workspace button', async () => {
            const r = await exec(`({
                permInInputRow: !!document.querySelector('.input-row-tools #agent-permission-control'),
                permInHeader: !!document.querySelector('.chat-header #agent-permission-control, header #agent-permission-control'),
                headerMcp: !!document.getElementById('agent-mcp-control'),
                topAddBtn: !!document.getElementById('add-workspace-btn'),
                bottomAddRow: !!document.getElementById('add-workspace-row')
            })`);
            assert.equal(r.permInInputRow, true);
            assert.equal(r.permInHeader, false);
            assert.equal(r.headerMcp, false);
            assert.equal(r.topAddBtn, true);
            assert.equal(r.bottomAddRow, false);
        });

        await runCheck('prompt preview modal shows full role prompt and Esc closes preview only', async () => {
            await exec(`openCompanionsManager(); true`);
            await delay(300);
            const r = await exec(`(async () => {
                const card = document.querySelector('.agency-card[data-role-id]');
                const roleId = card.dataset.roleId;
                card.querySelector('[data-preview-id]').click();
                for (let i = 0; i < 30; i++) {
                    const txt = document.getElementById('agency-prompt-content').textContent;
                    if (txt && txt.length > 200 && txt !== '正在加载提示词…') break;
                    await new Promise(r => setTimeout(r, 50));
                }
                const promptText = document.getElementById('agency-prompt-content').textContent;
                const modalVisible = document.getElementById('agency-prompt-modal').style.display !== 'none';
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                await new Promise(r => setTimeout(r, 30));
                return {
                    modalVisible,
                    promptLen: promptText.length,
                    previewClosedAfterEsc: document.getElementById('agency-prompt-modal').style.display === 'none',
                    catalogStillOpenAfterEsc: document.getElementById('settings-modal').style.display === 'flex' && document.getElementById('tab-agency').classList.contains('active')
                };
            })()`);
            assert.equal(r.modalVisible, true);
            assert.ok(r.promptLen > 200);
            assert.equal(r.previewClosedAfterEsc, true);
            assert.equal(r.catalogStillOpenAfterEsc, true);
            await exec(`closeSettings(); true`);
        });

        await runCheck('settings centered modal closes on backdrop, roles live inside settings (no separate roles overlay)', async () => {
            const r = await exec(`(async () => {
                openSettings();
                await new Promise(r => setTimeout(r, 80));
                const sm = document.getElementById('settings-modal');
                const card = sm.querySelector('.settings-dialog-card');
                const rect = card.getBoundingClientRect();
                const cs = getComputedStyle(sm);
                const settingsFixed = cs.position === 'fixed';
                const settingsCentered = Math.abs((rect.left + rect.width / 2) - window.innerWidth / 2) < 45 && rect.width < window.innerWidth - 80;
                sm.click(); // click on backdrop itself closes settings
                await new Promise(r => setTimeout(r, 50));
                const settingsClosedByBackdrop = sm.style.display === 'none';

                await openCompanionsManager();
                await new Promise(r => setTimeout(r, 150));
                const rolesInsideSettings = !!document.getElementById('tab-agency') && document.getElementById('settings-modal').contains(document.getElementById('tab-agency')) && document.getElementById('tab-agency').classList.contains('active');
                const noSeparateRolesOverlay = !document.getElementById('companions-modal');
                return { settingsFixed, settingsCentered, settingsClosedByBackdrop, rolesInsideSettings, noSeparateRolesOverlay };
            })()`);
            assert.deepEqual(r, { settingsFixed: true, settingsCentered: true, settingsClosedByBackdrop: true, rolesInsideSettings: true, noSeparateRolesOverlay: true });
            await exec(`closeSettings(); true`);
        });

        await runCheck('builtin backend badge is passive when no external engine is configured (click shows no warning)', async () => {
            const r = await exec(`(async () => {
                window.__notifLog = [];
                const orig = window.showNotification;
                window.showNotification = (msg, ...rest) => { window.__notifLog.push(String(msg)); if (typeof orig === 'function') return orig(msg, ...rest); };
                const badge = document.getElementById('agent-backend-badge');
                const cursor = getComputedStyle(badge).cursor;
                badge.click();
                await new Promise(r => setTimeout(r, 120));
                window.showNotification = orig;
                return { cursor, clickable: badge.dataset.clickable, warnings: window.__notifLog.filter(m => m.includes('外部引擎')) };
            })()`);
            assert.equal(r.clickable, 'false');
            assert.equal(r.cursor, 'default');
            assert.deepEqual(r.warnings, []);
        });

        await runCheck('no uncaught renderer JS errors', async () => {
            assert.deepEqual(consoleErrors, []);
        });
    } catch (error) {
        console.error('BOOT ERROR:', error);
    } finally {
        console.log('RESULT_JSON=' + JSON.stringify({ passed: passed.length, checks: passed }));
        try { window && window.destroy(); } catch (_) {}
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    }
});
