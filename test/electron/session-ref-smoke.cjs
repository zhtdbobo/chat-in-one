// Real Electron E2E: pasting an existing Session ID into ANOTHER chat makes the
// model receive that local chat's actual history in its request (no guessing).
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
const delay = ms => new Promise(r => setTimeout(r, ms));
const ID_A = '73ec4f70-77f0-412e-9768-4c480c34c211';

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-sessref-e2e-'));
    app.setPath('userData', path.join(baseDir, 'user-data'));
    const wsDir = path.join(baseDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });

    const bodies = [];
    const server = http.createServer(async (req, res) => {
        let raw = '';
        for await (const c of req) raw += c;
        try { bodies.push(JSON.parse(raw)); } catch (_) {}
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: '暗号是蓝色考拉927' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }, model: 'm'
        }));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;

    const { initStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    const store = await initStore();
    store.set('agentWorkspaces', [{ id: 'ws-sr', name: 'ws-sr', path: wsDir, addedAt: Date.now() }]);
    const s = JSON.parse(JSON.stringify(store.get('settings')));
    s.mcpServers = [];
    s.providers = [{
        id: 'p1', name: 'P1', endpoint, apiKey: '{{SECRET_hc2fhe2i}}',
        models: 'm', visibleModels: 'm', allModels: JSON.stringify([{ id: 'm', context_length: 65536 }])
    }];
    store.set('settings', s);
    store.set('chats', [
        { id: ID_A, title: '贪吃蛇与暗号', model: 'p1|m', workspaceId: 'ws-sr', messages: [
            { role: 'user', content: '暗号是蓝色考拉927，请记住' },
            { role: 'assistant', content: { content: '记住了，暗号是蓝色考拉927' } }
        ] },
        { id: 'chat-B', title: '接收引用的新对话', model: 'p1|m', workspaceId: 'ws-sr', messages: [] }
    ]);
    dialog.showMessageBox = async () => ({ response: 0 });
    setupIpcHandlers();

    const win = new BrowserWindow({
        show: false, width: 1200, height: 850,
        webPreferences: { preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, offscreen: true }
    });
    try {
        await win.loadFile(path.join(repo, 'index.html'));
        const exec = code => win.webContents.executeJavaScript(code, true);
        for (let i = 0; i < 100; i++) {
            if (await exec('typeof state !== "undefined" && Array.isArray(state.chats) && typeof sendMessage === "function"')) break;
            await delay(100);
        }
        await exec('(async () => { await Agent.refreshWorkspaces(); return true; })()');
        await exec(`(() => {
            switchChat('chat-B');
            state.chats.find(c => c.id === 'chat-B').model = 'p1|m';
            document.getElementById('message-input').value = '73ec4f70-77f0-412e-9768-4c480c34c211 这个会话里的暗号是什么？直接告诉我';
            sendMessage();
            return true;
        })()`);
        for (let i = 0; i < 80 && bodies.length < 1; i++) await delay(100);
        assert.ok(bodies.length >= 1, 'model request sent');
        // Serialize all non-system messages or user content to check referenced session text present
        const serialized = JSON.stringify(bodies[0].messages);
        assert.ok(serialized.includes('蓝色考拉927'), 'model request contains referenced chat content');
        assert.ok(serialized.includes('贪吃蛇与暗号'), 'model request contains referenced chat title');

        // Also verify the bubble text in chat-B does NOT have the huge reference dump polluted in UI
        const bubbleClean = await exec(`(() => {
            const chat = state.chats.find(c => c.id === 'chat-B');
            const userMsg = chat.messages.find(m => m.role === 'user');
            const txt = typeof userMsg.content === 'string' ? userMsg.content : userMsg.content.content;
            return !txt.includes('引用会话资料') && txt.includes('这个会话里的暗号是什么');
        })()`);
        assert.equal(bubbleClean, true, 'UI user bubble and persisted message stay clean');

        console.log(JSON.stringify({ ok: true, sessionRefInjected: true, bubbleClean }));
        win.destroy(); server.close();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (e) {
        console.error('SESSION REF E2E FAILED:', e);
        try { win.destroy(); } catch (_) {}
        server.close();
        app.exit(1);
    }
}
main().catch(e => { console.error(e); process.exit(1); });
