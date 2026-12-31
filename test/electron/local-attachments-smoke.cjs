// Local attachment staging + first-line image rendering Electron E2E.
// Real preload IPC + setupIpcHandlers + agent loop against a 127.0.0.1 fixture.
// Run: npx electron test/electron/local-attachments-smoke.cjs (self-reexecs without ELECTRON_RUN_AS_NODE)
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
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

// Two tiny valid 1x1 PNGs (distinct bytes so both stage cleanly).
const PNG_A = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const PNG_B = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const delay = ms => new Promise(r => setTimeout(r, ms));

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-local-attach-e2e-'));
    const userData = path.join(baseDir, 'user-data');
    const wsDir = path.join(baseDir, 'ws');
    const outsideDir = path.join(baseDir, 'outside');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    app.setPath('userData', userData);

    const imgA = path.join(outsideDir, 'first.png');
    const imgB = path.join(outsideDir, 'second.png');
    fs.writeFileSync(imgA, PNG_A);
    fs.writeFileSync(imgB, PNG_B);

    const bodies = [];
    const server = http.createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (_) {}
        bodies.push(body);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'LOCAL-IMG-E2E-DONE' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 },
            model: 'vis-model'
        }));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;

    const { initStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    const store = await initStore();
    store.set('agentWorkspaces', [{ id: 'ws-local-e2e', name: 'ws-local-e2e', path: wsDir, addedAt: Date.now() }]);
    const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
    seeded.theme = 'light';
    seeded.skills = [];
    seeded.mcpServers = [];
    seeded.providers = [{
        id: 'p-local', name: 'Local Provider', endpoint, apiKey: 'sk-local-attach-e2e',
        models: 'vis-model', visibleModels: 'vis-model',
        allModels: JSON.stringify([{ id: 'vis-model', context_length: 65536, capabilities: { vision: true }, inputModalities: ['text', 'image'] }])
    }];
    store.set('settings', seeded);
    store.set('chats', [{ id: 'chat-local-e2e', title: '新对话', model: 'p-local|vis-model', workspaceId: 'ws-local-e2e', messages: [] }]);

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
        const exec = (code) => win.webContents.executeJavaScript(code, true);
        for (let i = 0; i < 100; i++) {
            const ready = await exec('typeof state !== "undefined" && Array.isArray(state.chats) && typeof sendMessage === "function"');
            if (ready) break;
            await delay(100);
        }
        await exec('(async () => { await Agent.refreshWorkspaces(); return true; })()');

        // 1. Direct real IPC stage check
        const directStage = await exec(`window.api.stageLocalPathAttachments({ workspaceId: 'ws-local-e2e', paths: ${JSON.stringify([imgA])} })`);
        assert.equal(directStage.ok, true);
        assert.equal(directStage.items[0].ok, true);
        assert.ok(directStage.items[0].localPath.startsWith('attachments/'));

        // 2. Select two images via #image-upload-input DataTransfer (multi-select DOM handler)
        const multiCount = await exec(`(async () => {
            const input = document.getElementById('image-upload-input');
            const dt = new DataTransfer();
            dt.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10,1])], 'm1.png', { type: 'image/png' }));
            dt.items.add(new File([new Uint8Array([137,80,78,71,13,10,26,10,2])], 'm2.png', { type: 'image/png' }));
            input.files = dt.files;
            input.dispatchEvent(new Event('change'));
            for (let i = 0; i < 40; i++) {
                if (document.getElementById('attachments-list').children.length === 2) break;
                await new Promise(r => setTimeout(r, 50));
            }
            const n = document.getElementById('attachments-list').children.length;
            document.getElementById('attachments-list').innerHTML = '';
            document.getElementById('attachments-preview').style.display = 'none';
            return { count: n, multi: input.multiple, fileMulti: document.getElementById('file-upload-input').multiple };
        })()`);
        assert.equal(multiCount.count, 2, 'multi image selection must add both files');
        assert.equal(multiCount.multi, true);
        assert.equal(multiCount.fileMulti, true);

        // 3. Add two path chips via real chip API + sendMessage full loop
        await exec(`(async () => {
            state.currentChatId = 'chat-local-e2e';
            const chat = state.chats.find(c => c.id === 'chat-local-e2e');
            chat.model = 'p-local|vis-model';
            chat.workspaceId = 'ws-local-e2e';
            await addLocalPaths(${JSON.stringify([imgA, imgB])});
            document.getElementById('message-input').value = '这两个的区别是什么';
            sendMessage();
            return true;
        })()`);

        let result = null;
        for (let i = 0; i < 120; i++) {
            result = await exec(`(() => {
                const chat = state.chats.find(c => c.id === 'chat-local-e2e');
                const last = chat && chat.messages[chat.messages.length - 1];
                return { done: !!(last && last.role === 'assistant' && String(last.content?.content || '').includes('LOCAL-IMG-E2E-DONE')), len: chat?.messages.length, lastContent: last?.content };
            })()`);
            if (result.done) break;
            await delay(100);
        }
        assert.equal(result.done, true, 'agent loop did not complete: ' + JSON.stringify(result) + ' serverBodies=' + bodies.length + ' errors=' + errors.join('|'));

        // Server body verification
        assert.ok(bodies.length >= 1, 'model HTTP request captured');
        const sysMsg = bodies[0].messages[0];
        assert.ok(String(sysMsg.content).includes('运行环境·当前调用模型') && String(sysMsg.content).includes('vis-model'), 'system prompt carries model identity block');
        const lastUser = bodies[0].messages.filter(m => m.role === 'user').pop();
        assert.ok(Array.isArray(lastUser.content), 'last user content is multimodal array');
        const imgs = lastUser.content.filter(p => p.type === 'image_url');
        assert.equal(imgs.length, 2, 'model receives exactly 2 image_url parts');
        const texts = lastUser.content.filter(p => p.type === 'text').map(p => p.text).join('\n');
        assert.ok(!texts.includes('本地路径：'), 'model text does not contain 本地路径 block');
        assert.ok(texts.includes('这两个的区别是什么') && texts.includes('attachments/'), 'text includes user text and workspace relative paths');

        // Workspace files on disk
        const stagedFiles = fs.readdirSync(path.join(wsDir, 'attachments')).filter(f => /\.png$/i.test(f));
        assert.equal(stagedFiles.length, 2, 'two png files copied into workspace attachments/');

        // DOM bubble checks: attachments on first line, images decoded, no 本地路径 text, click zoom works
        const domCheck = await exec(`(async () => {
            const nodes = Array.from(document.querySelectorAll('.message.user'));
            const el = nodes[nodes.length - 1];
            if (!el) return { error: 'no user bubble in DOM' };
            const scroll = el.querySelector('.message-scroll');
            const firstChild = scroll.firstElementChild;
            const imgs = Array.from(el.querySelectorAll('.msg-attachment-image'));
            for (let i = 0; i < 30; i++) {
                if (imgs.every(im => im.complete && im.naturalWidth > 0)) break;
                await new Promise(r => setTimeout(r, 50));
            }
            const firstTag = firstChild ? firstChild.className : '';
            imgs[0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            const overlayOpen = !!document.querySelector('.msg-image-overlay');
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
            document.querySelector('.msg-image-overlay')?.click();
            const overlayClosed = !document.querySelector('.msg-image-overlay');
            return {
                firstIsAttachments: firstTag.includes('attachments-container'),
                imgCount: imgs.length,
                decoded: imgs.map(im => im.complete && im.naturalWidth > 0),
                bubbleHasNoPathBlock: !el.textContent.includes('本地路径：'),
                textPresent: el.textContent.includes('这两个的区别是什么'),
                overlayOpen, overlayClosed
            };
        })()`);
        assert.equal(domCheck.firstIsAttachments, true, 'attachments container is first element of bubble: ' + JSON.stringify(domCheck));
        assert.equal(domCheck.imgCount, 2);
        assert.deepEqual(domCheck.decoded, [true, true]);
        assert.equal(domCheck.bubbleHasNoPathBlock, true);
        assert.equal(domCheck.textPresent, true);
        assert.equal(domCheck.overlayOpen, true);
        assert.equal(domCheck.overlayClosed, true);
        assert.deepEqual(errors, [], 'no uncaught renderer errors: ' + errors.join(';'));

        console.log(JSON.stringify({ ok: true, stagedFiles, domCheck, checks: 20 }));
        win.destroy();
        server.close();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (error) {
        console.error('LOCAL ATTACHMENTS E2E FAILED:', error);
        console.error('Renderer errors:', errors);
        try { win.destroy(); } catch (_) {}
        server.close();
        app.exit(1);
    }
}

main().catch(err => { console.error(err); process.exit(1); });
