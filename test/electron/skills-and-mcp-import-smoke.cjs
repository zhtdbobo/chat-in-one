// Real Electron E2E: 7 builtin skills visible to Agent loop + `skill` tool loads
// builtin office body from disk, and MCP traditional JSON import via preload IPC
// encrypts secrets, asks native confirmation and never leaks token to renderer.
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
const EXPECTED = [
    'computer-use', 'diagnose-windows-sandbox-acl', 'dsh-doc', 'dsh-upgrade-plugin',
    'office', 'official-plugins', 'personalized-pages'
];

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-skills-mcp-e2e-'));
    const userData = path.join(baseDir, 'user-data');
    const wsDir = path.join(baseDir, 'ws');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });
    app.setPath('userData', userData);

    const bodies = [];
    const server = http.createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch (_) {}
        bodies.push(body);
        const toolMsgs = (body.messages || []).filter(m => m.role === 'tool');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (!toolMsgs.length) {
            res.end(JSON.stringify({
                choices: [{
                    message: {
                        role: 'assistant', content: '先加载 office 技能',
                        tool_calls: [{ id: 'call_skill_office_1', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ name: 'office' }) } }]
                    },
                    finish_reason: 'tool_calls'
                }],
                usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
                model: 'skill-model'
            }));
            return;
        }
        res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'SKILLS_MCP_E2E_DONE' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 120, completion_tokens: 6, total_tokens: 126 },
            model: 'skill-model'
        }));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;

    const { initStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    const { getStore } = require('../../src/js/main/store');
    const credentials = require('../../src/js/main/mcp/credentials');
    const store = await initStore();
    store.set('agentWorkspaces', [{ id: 'ws-sm', name: 'ws-sm', path: wsDir, addedAt: Date.now() }]);
    const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
    seeded.theme = 'light';
    seeded.mcpServers = [];
    seeded.agent = { ...(seeded.agent || {}), skills: { enabled: true, disabled: [] } };
    seeded.providers = [{
        id: 'p-skill', name: 'Skill Provider', endpoint, apiKey: '{{SECRET_apwqy233}}',
        models: 'skill-model', visibleModels: 'skill-model',
        allModels: JSON.stringify([{ id: 'skill-model', context_length: 65536, capabilities: { vision: false } }])
    }];
    store.set('settings', seeded);
    store.set('chats', [{ id: 'chat-skill-e2e', title: '技能E2E', model: 'p-skill|skill-model', workspaceId: 'ws-sm', messages: [] }]);

    let nativeDialogCalls = 0;
    dialog.showMessageBox = async () => { nativeDialogCalls++; return { response: 1 }; };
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

    const SECRET = 'e2e-bearer-' + '9f8e7d6c5b';
    try {
        await win.loadFile(path.join(repo, 'index.html'));
        const exec = code => win.webContents.executeJavaScript(code, true);
        for (let i = 0; i < 100; i++) {
            if (await exec('typeof state !== "undefined" && Array.isArray(state.chats) && typeof sendMessage === "function"')) break;
            await delay(100);
        }
        await exec('(async () => { await Agent.refreshWorkspaces(); return true; })()');

        // 1. list-agent-skills via real preload shows 7 builtin enabled entries
        const listed = await exec(`window.api.listAgentSkills({ workspaceId: 'ws-sm' })`);
        const builtinNames = (listed.skills || []).filter(s => s.source === 'builtin' && s.enabled).map(s => s.name).sort();
        assert.deepEqual(builtinNames, EXPECTED, '7 builtin skills listed via IPC: ' + JSON.stringify({ listed, appPathProbe: await exec('window.api.getAppVersion()') }));

        // 2. Full Agent loop: model sees [技能目录] + 7 names and calls skill(office) which executes from resources/skills
        await exec(`(async () => {
            state.currentChatId = 'chat-skill-e2e';
            const chat = state.chats.find(c => c.id === 'chat-skill-e2e');
            chat.model = 'p-skill|skill-model';
            chat.workspaceId = 'ws-sm';
            document.getElementById('message-input').value = '请加载 office 技能并确认';
            sendMessage();
            return true;
        })()`);

        let done = false;
        for (let i = 0; i < 120; i++) {
            done = await exec(`(() => {
                const chat = state.chats.find(c => c.id === 'chat-skill-e2e');
                const last = chat && chat.messages[chat.messages.length - 1];
                return !!(last && last.role === 'assistant' && String(last.content?.content || '').includes('SKILLS_MCP_E2E_DONE'));
            })()`);
            if (done) break;
            await delay(100);
        }
        assert.equal(done, true, 'agent loop completed with skills (bodies=' + bodies.length + ', errors=' + errors.join('|') + ')');
        assert.ok(bodies.length >= 2, 'at least 2 model steps');
        assert.ok(String(bodies[0].messages[0].content).includes('[技能目录'), 'system prompt includes skills directory');
        for (const n of EXPECTED) assert.ok(String(bodies[0].messages[0].content).includes('- ' + n + ':'), 'directory lists ' + n);
        const toolMsg = bodies[1].messages.find(m => m.role === 'tool' && m.tool_call_id === 'call_skill_office_1');
        assert.ok(toolMsg, 'step 2 receives skill tool result');
        let innerSkillText = String(toolMsg.content);
        try { const parsedTool = JSON.parse(String(toolMsg.content)); if (parsedTool && parsedTool.content) innerSkillText = String(parsedTool.content); } catch (_) {}
        assert.ok(innerSkillText.includes('<skill_content name="office">') && innerSkillText.includes('Office 文档任务'), 'skill(office) returned real builtin SKILL.md body');

        // 3. MCP traditional JSON import via real preload IPC with REAL styled modal
        //    BrowserWindow confirmation (no native Win32 dialog.showMessageBox).
        const mcpUrl = `http://127.0.0.1:${server.address().port}/mcp`;
        const importJson = JSON.stringify({
            'my-mcp-server': { type: 'http', url: mcpUrl, headers: { Authorization: 'Bearer ' + SECRET } }
        });

        const findDialogWin = () => BrowserWindow.getAllWindows().find(w =>
            w !== win && !w.isDestroyed() && w.webContents && w.webContents.__permissionConfirmDialog
        ) || null;
        const runImportAndClick = async buttonId => {
            const beforeIds = new Set(BrowserWindow.getAllWindows().map(w => w.id));
            await exec(`(() => { window.__impPromise = window.api.importMcpServersJson({ json: ${JSON.stringify(importJson)} }); return true; })()`);
            let modalWin = null;
            for (let i = 0; i < 80; i++) {
                modalWin = BrowserWindow.getAllWindows().find(w =>
                    !beforeIds.has(w.id) && !w.isDestroyed() && w.webContents && w.webContents.__permissionConfirmDialog
                ) || null;
                if (modalWin) {
                    // Wait until init payload rendered into title
                    const rendered = await modalWin.webContents.executeJavaScript(
                        'document.getElementById("title") && document.getElementById("title").textContent.length > 0 && document.getElementById("meta").children.length > 0'
                    );
                    if (rendered) break;
                }
                await delay(50);
            }
            assert.ok(modalWin, 'styled MCP confirmation BrowserWindow opened');
            const info = await modalWin.webContents.executeJavaScript(`(() => ({
                badge: document.querySelector('.badge')?.textContent,
                isMcpBadge: document.querySelector('.badge')?.classList.contains('mcp'),
                title: document.getElementById('title')?.textContent,
                metaText: document.getElementById('meta')?.textContent,
                confirmLabel: document.getElementById('confirm-btn')?.textContent,
                cancelLabel: document.getElementById('cancel-btn')?.textContent,
                activeId: document.activeElement && document.activeElement.id,
                confirmBg: getComputedStyle(document.getElementById('confirm-btn')).backgroundColor,
                factsTitle: document.querySelector('.facts-title')?.textContent
            }))()`);
            assert.equal(info.badge, 'MCP', 'styled badge text');
            assert.equal(info.isMcpBadge, true);
            assert.ok(info.title.includes('my-mcp-server'), 'modal title includes server name: ' + info.title);
            assert.ok(info.metaText.includes(mcpUrl) && info.metaText.includes('${credential:'), 'meta shows URL and credential ref');
            assert.ok(!info.metaText.includes(SECRET), 'modal never shows plaintext secret');
            assert.equal(info.confirmLabel, '确认');
            assert.equal(info.cancelLabel, '取消');
            assert.equal(info.activeId, 'cancel-btn', 'focus defaults to cancel for safety');
            assert.equal(info.factsTitle, '安全说明');
            assert.equal(info.confirmBg, 'rgb(59, 130, 246)', 'confirm button uses app primary blue theme');
            await modalWin.webContents.executeJavaScript(`document.getElementById('${buttonId}').click(); true`);
            return exec('window.__impPromise');
        };

        // 3a. First open modal, click cancel -> nothing persisted (server OR credential)
        const cancelledRes = await runImportAndClick('cancel-btn');
        assert.equal(cancelledRes.imported.length, 0);
        assert.equal(cancelledRes.failed[0].code, 'confirm_cancelled');
        assert.equal(getStore().get('settings').mcpServers.length, 0);
        assert.deepEqual(getStore().get('mcpCredentials'), {});

        // 3b. Second open modal, click styled confirm -> saves server + encrypted creds
        const impRes = await runImportAndClick('confirm-btn');
        assert.equal(impRes.imported.length, 1, 'imported 1 MCP server: ' + JSON.stringify(impRes.failed));
        assert.equal(impRes.failed.length, 0);
        assert.ok(!JSON.stringify(impRes).includes(SECRET), 'renderer import result never contains token');
        const savedServers = getStore().get('settings').mcpServers;
        assert.equal(savedServers.length, 1);
        assert.equal(savedServers[0].transport, 'streamable-http');
        assert.equal(savedServers[0].url, mcpUrl);
        assert.ok(/^Bearer \$\{credential:/.test(savedServers[0].headers.Authorization));
        assert.ok(!JSON.stringify(getStore().get('settings')).includes(SECRET), 'store settings has zero plaintext token');
        const credName = impRes.imported[0].credentialNames[0];
        assert.ok(getStore().get('mcpCredentials')[credName].startsWith('safe:v1:'), 'credential stored encrypted');
        assert.equal(credentials.resolveCredential(credName), SECRET, 'main can decrypt credential for actual use');
        assert.equal(nativeDialogCalls, 0, 'native Win32 dialog.showMessageBox was never used');

        // 4. Settings UI JSON import panel button & read-only format check in real DOM
        const uiRes = await exec(`(async () => {
            if (typeof initMCPSettings === 'function') await initMCPSettings();
            document.getElementById('mcp-json-import-btn').click();
            const panelOpen = document.getElementById('mcp-json-import-panel').hidden === false;
            document.getElementById('mcp-json-import-text').value = ${JSON.stringify(importJson)};
            document.getElementById('mcp-json-import-preview').click();
            await new Promise(r => setTimeout(r, 400));
            const listText = document.getElementById('mcp-json-import-list').textContent;
            return { panelOpen, listText, hasNoToken: !listText.includes('e2e-bearer-'), inputBtnExists: !!document.getElementById('mcp-json-import-submit') };
        })()`);
        assert.equal(uiRes.panelOpen, true);
        assert.equal(uiRes.inputBtnExists, true);
        assert.ok(uiRes.listText.includes('my-mcp-server') && uiRes.listText.includes('加密为凭据引用'), 'preview renders server summary: ' + uiRes.listText);
        assert.equal(uiRes.hasNoToken, true, 'UI preview shows no token');
        assert.deepEqual(errors, [], 'no uncaught renderer errors: ' + errors.join(';'));

        console.log(JSON.stringify({ ok: true, builtinCount: builtinNames.length, skillBodyChars: toolMsg.content.length, mcpImported: impRes.imported[0].serverName }));
        win.destroy();
        server.close();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (error) {
        console.error('SKILLS & MCP IMPORT E2E FAILED:', error);
        console.error('Renderer errors:', errors);
        try { win.destroy(); } catch (_) {}
        server.close();
        app.exit(1);
    }
}

main().catch(err => { console.error(err); process.exit(1); });
