// Real Electron E2E for exclamation ("!") hover tooltips using native input events.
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
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-uihints-e2e-'));
    app.setPath('userData', path.join(baseDir, 'user-data'));
    dialog.showMessageBox = async () => ({ response: 1 });

    const { initStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    await initStore();
    setupIpcHandlers();

    const win = new BrowserWindow({
        width: 1200, height: 820, show: false,
        webPreferences: { preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, paintWhenInitiallyHidden: true }
    });
    try {
        await win.loadFile(path.join(repo, 'index.html'));
        await delay(1800);
        win.show();
        await delay(400);
        let stepName = '';
        const exec = async code => {
            try { return await win.webContents.executeJavaScript(code, true); }
            catch (err) { throw new Error('step [' + stepName + '] failed: ' + err.message); }
        };

        // Helpers using real Chromium input pipeline (triggers real CSS/DOM hover hit-testing)
        async function mouseMoveToEl(sel) {
            stepName = 'hover ' + sel;
            const rect = await exec(`(() => {
                const el = document.querySelector(${JSON.stringify(sel)});
                if (!el) return null;
                el.scrollIntoView({ block: 'center' });
                const r = el.getBoundingClientRect();
                return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            })()`);
            assert.ok(rect, 'element found for ' + sel);
            await delay(60);
            // Re-read after scrollIntoView settles
            const r2 = await exec(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
            win.webContents.sendInputEvent({ type: 'mouseMove', x: r2.x, y: r2.y });
            await delay(120);
            return r2;
        }

        // 1. Open Settings -> Subagents: long inline notes hidden, ! icons present
        stepName = 'open-settings-subagents';
        await exec(`openSettings(); document.querySelector('.settings-tab[data-tab="tab-subagents"]').click();`);
        await delay(200);
        const subStatic = await exec(`(() => ({
            hintHidden: document.getElementById('agent-subagents-hint').hidden,
            tokenHidden: document.getElementById('agent-subagents-token-note').hidden,
            visibleSubHintCount: Array.from(document.querySelectorAll('#tab-subagents .agent-subagents-hint')).filter(el => !el.hidden && el.getClientRects().length).length,
            triggerCount: document.querySelectorAll('#tab-subagents .ui-hint-trigger').length,
            bubbleInitiallyHidden: document.getElementById('ui-hint-tooltip').hidden
        }))()`);
        assert.equal(subStatic.hintHidden, true);
        assert.equal(subStatic.tokenHidden, true);
        assert.equal(subStatic.visibleSubHintCount, 0, 'subagent inline hint paragraphs are no longer laid out');
        assert.ok(subStatic.triggerCount >= 7, 'subagent tab has exclamation triggers');
        assert.equal(subStatic.bubbleInitiallyHidden, true);

        // 2. Real mouse hover on label "!" shows tooltip with source text; moving away hides it
        const subTriggerSel = '#tab-subagents .ui-hint-trigger[data-hint-source="agent-subagents-hint"]';
        await mouseMoveToEl(subTriggerSel);
        const hoverState = await exec(`(() => {
            const b = document.getElementById('ui-hint-tooltip');
            const r = b.getBoundingClientRect();
            return { hidden: b.hidden, text: b.textContent, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
                     vw: window.innerWidth, vh: window.innerHeight, aria: document.querySelector(${JSON.stringify(subTriggerSel)}).getAttribute('aria-describedby') };
        })()`);
        assert.equal(hoverState.hidden, false, 'tooltip visible on real mouse hover');
        assert.ok(hoverState.text.includes('默认关闭'), 'tooltip shows full subagent explanation');
        assert.equal(hoverState.aria, 'ui-hint-tooltip');
        assert.ok(hoverState.left >= 0 && hoverState.right <= hoverState.vw, 'tooltip horizontally inside viewport');
        assert.ok(hoverState.top >= 0 && hoverState.bottom <= hoverState.vh, 'tooltip vertically inside viewport');

        // Move mouse far away to neutral corner -> tooltip hides after grace delay
        win.webContents.sendInputEvent({ type: 'mouseMove', x: 3, y: 790 });
        await delay(350);
        assert.equal(await exec(`document.getElementById('ui-hint-tooltip').hidden`), true, 'tooltip hides after mouse leaves');

        // 3. Clicking "!" next to checkbox does NOT toggle checkbox; pins tooltip until Esc
        const beforeChecked = await exec(`document.getElementById('agent-subagents-enabled').checked`);
        const trigRect = await exec(`(() => { const r = document.querySelector(${JSON.stringify(subTriggerSel)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }; })()`);
        win.webContents.sendInputEvent({ type: 'mouseDown', x: trigRect.x, y: trigRect.y, button: 'left', clickCount: 1 });
        win.webContents.sendInputEvent({ type: 'mouseUp', x: trigRect.x, y: trigRect.y, button: 'left', clickCount: 1 });
        await delay(150);
        assert.equal(await exec(`document.getElementById('agent-subagents-enabled').checked`), beforeChecked, 'clicking ! does not toggle checkbox');
        win.webContents.sendInputEvent({ type: 'mouseMove', x: 3, y: 790 });
        await delay(300);
        assert.equal(await exec(`document.getElementById('ui-hint-tooltip').hidden`), false, 'clicked tooltip stays pinned');
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape', windowsVirtualKeyCode: 27, nativeKeyCode: 27 });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape', windowsVirtualKeyCode: 27, nativeKeyCode: 27 });
        await delay(120);
        assert.equal(await exec(`document.getElementById('ui-hint-tooltip').hidden`), true, 'Esc closes pinned tooltip');

        // 4. Skills tab: roots paths shown in tooltip on demand, JSON import has <code> preserved
        // (Esc in step 3 may also close Settings; reopen cleanly)
        await exec(`if (document.getElementById('settings-modal').style.display !== 'flex') openSettings(); document.querySelector('.settings-tab[data-tab="tab-skills"]').click();`);
        await delay(400);
        await mouseMoveToEl('#tab-skills .ui-hint-trigger[aria-label="查看技能发现目录"]');
        const rootsText = await exec(`document.getElementById('ui-hint-tooltip').textContent`);
        assert.ok(rootsText.includes('发现位置'), 'hover reveals live skills discovery paths');
        win.webContents.sendInputEvent({ type: 'mouseMove', x: 3, y: 790 });
        await delay(300);

        await exec(`document.querySelector('.settings-tab[data-tab="tab-mcp"]').click();`);
        await delay(150);
        await exec(`document.getElementById('mcp-json-import-btn').click();`);
        await delay(120);
        await mouseMoveToEl('.ui-hint-trigger[data-hint-source="mcp-json-import-help"]');
        const codeCount = await exec(`document.querySelectorAll('#ui-hint-tooltip code').length`);
        assert.ok(codeCount >= 3, 'JSON import tooltip preserves formatted <code> examples');

        // 5. Static prose reduction audit across settings tabs: no visible converted source paragraphs
        win.webContents.sendInputEvent({ type: 'mouseMove', x: 3, y: 790 });
        await delay(300);
        const audit = await exec(`(() => {
            const hiddenSources = ['subagents-intro-detail','agent-subagents-hint','agent-subagents-token-note','skills-intro-detail','skills-enabled-hint','skills-roots','mcp-intro-detail','mcp-json-import-help','external-intro-detail','external-limit-detail','wechat-intro-detail','wechat-security-detail','archived-intro-detail'];
            const stillVisible = hiddenSources.filter(id => { const el = document.getElementById(id); return el && !el.hidden && el.getClientRects().length > 0; });
            const totalTriggers = document.querySelectorAll('.ui-hint-trigger').length;
            const wechatDetailsClosed = !document.querySelector('.wxb-cmds-details').open;
            return { stillVisible, totalTriggers, wechatDetailsClosed };
        })()`);
        assert.deepEqual(audit.stillVisible, [], 'all converted static explanation sources stay out of layout');
        assert.ok(audit.totalTriggers >= 25, 'exclamation triggers deployed broadly (got ' + audit.totalTriggers + ')');
        assert.equal(audit.wechatDetailsClosed, true, 'wechat long command list collapsed by default');

        console.log(JSON.stringify({ ok: true, triggers: audit.totalTriggers }));
        win.destroy();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (e) {
        console.error('UI HINTS E2E FAILED:', e);
        try { win.destroy(); } catch (_) {}
        app.exit(1);
    }
}
main().catch(e => { console.error(e); process.exit(1); });
