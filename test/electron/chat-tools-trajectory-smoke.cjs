// Real Electron E2E for per-chat Pin, Fork, Copy Session ID and Export Run
// Trajectory Log (real RunStore JSONL on disk, real clipboard, real file write).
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
const { app, BrowserWindow, dialog, clipboard } = electron;
const delay = ms => new Promise(r => setTimeout(r, ms));

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-chattools-e2e-'));
    const userData = path.join(baseDir, 'user-data');
    const wsDir = path.join(baseDir, 'ws');
    fs.mkdirSync(userData, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });
    app.setPath('userData', userData);

    const { initStore, getStore } = require('../../src/js/main/store');
    const { setupIpcHandlers } = require('../../src/js/main/ipc');
    const { getDefaultRunStore } = require('../../src/js/main/agent/session');
    const store = await initStore();
    store.set('agentWorkspaces', [{ id: 'ws-t', name: 'ws-t', path: wsDir, addedAt: Date.now() }]);
    const seeded = JSON.parse(JSON.stringify(store.get('settings') || {}));
    seeded.mcpServers = [];
    store.set('settings', seeded);
    const longToolOut = 'T'.repeat(7800) + '_END_MARKER_FULL';
    store.set('chats', [
        { id: 'chat-t1', title: '追踪对话', model: 'p|m', workspaceId: 'ws-t', messages: [{ role: 'user', content: { content: '读文件' } }, { role: 'assistant', content: { content: '完成' }, status: 'complete', agent: { runId: 'placeholder' } }] },
        { id: 'chat-t2', title: '第二对话', model: 'p|m', workspaceId: 'ws-t', messages: [{ role: 'user', content: { content: '二' } }] }
    ]);
    // Seed a real run on disk with long tool result (>4000 chars)
    const runStore = getDefaultRunStore();
    const created = runStore.createRun({ chatId: 'chat-t1', modelName: 'm', workspace: { id: 'ws-t', name: 'ws-t', path: wsDir } });
    runStore.appendRecord(created.runId, { type: 'step', step: 1 });
    runStore.appendRecord(created.runId, { type: 'tool-call', callId: 'c1', tool: 'read_file', step: 1, args: { path: 'a.txt' } });
    runStore.appendRecord(created.runId, { type: 'tool-result', callId: 'c1', tool: 'read_file', step: 1, status: 'ok', content: longToolOut });
    runStore.appendRecord(created.runId, { type: 'run-end', step: 1, status: 'completed' });
    // Link chat message agent.runId
    const chatsNow = store.get('chats');
    chatsNow[0].messages[1].agent.runId = created.runId;
    // Inline summary with steps/toolCalls like real buildRunSummary produces (for UI execution timeline)
    chatsNow[0].messages[1].agent.status = 'completed';
    chatsNow[0].messages[1].agent.steps = [{
        step: 1, content: '读取 a.txt 文件',
        toolCalls: [{ callId: 'c1', tool: 'read_file', status: 'ok', title: '读取文件 a.txt' }]
    }];
    store.set('chats', chatsNow);

    dialog.showMessageBox = async () => ({ response: 0 });
    setupIpcHandlers();

    const win = new BrowserWindow({
        show: false, width: 1280, height: 900,
        webPreferences: {
            preload: path.join(repo, 'preload.js'), contextIsolation: true, nodeIntegration: false,
            sandbox: true, backgroundThrottling: false, offscreen: true
        }
    });
    let currentStep = 'init';
    win.webContents.on('console-message', (ev, ...args) => {
        const m = ev.message ?? args[1];
        if (m && !/Autofill|DevTools/i.test(String(m))) console.error('RENDERER:', String(m).slice(0, 300));
    });

    try {
        currentStep = 'loadFile';
        await win.loadFile(path.join(repo, 'index.html'));
        const exec = code => win.webContents.executeJavaScript(code, true);
        for (let i = 0; i < 100; i++) {
            if (await exec('typeof state !== "undefined" && Array.isArray(state.chats) && state.chats.length === 2 && typeof togglePinChat === "function"')) break;
            await delay(100);
        }
        await exec('(async () => { await Agent.refreshWorkspaces(); renderChatList(); return true; })()');

        // 1. Pin via menu click -> dedicated TOP "置顶对话" section (moved OUT of original folder); unpin restores to original folder
        currentStep = 'pin';
        const pinRes = await exec(`(() => {
            const item2 = document.querySelector('.chat-item[data-chat-id="chat-t2"]');
            item2.querySelector('.more-btn').click();
            document.querySelector('#chat-item-context-menu [data-action="pin"]').click();
            const pinnedGroup = document.getElementById('pinned-chats-group');
            const listEl = document.getElementById('chat-list');
            const firstSection = listEl.firstElementChild;
            const inPinned = pinnedGroup && !!pinnedGroup.querySelector('.chat-item[data-chat-id="chat-t2"] .chat-pin-badge, .chat-item[data-chat-id="chat-t2"]');
            const itemInPin = pinnedGroup && pinnedGroup.querySelector('.chat-item[data-chat-id="chat-t2"]');
            return {
                isFirstSectionPinned: !!firstSection && firstSection.id === 'pinned-chats-group',
                movedToPinned: !!itemInPin,
                hasPinIcon: !!(itemInPin && itemInPin.querySelector('.chat-pin-badge')),
                stillInOriginalFolder: !!document.querySelector('.workspace-group[data-workspace-id="ws-t"]:not(#pinned-chats-group) .chat-item[data-chat-id="chat-t2"]'),
                menuPinLabelNow: (document.querySelector('#pinned-chats-group .chat-item[data-chat-id="chat-t2"] .more-btn').click(), document.querySelector('#chat-item-context-menu [data-action="pin"] span').textContent)
            };
        })()`);
        assert.equal(pinRes.isFirstSectionPinned, true, 'pinned dedicated section sits at the very top of sidebar');
        assert.equal(pinRes.movedToPinned, true);
        assert.equal(pinRes.hasPinIcon, true);
        assert.equal(pinRes.stillInOriginalFolder, false, 'pinned chat moved out of original folder group');
        assert.equal(pinRes.menuPinLabelNow, '取消置顶');
        assert.equal(getStore().get('chats').find(c => c.id === 'chat-t2').pinned, true);

        // Unpin via menu item "取消置顶" -> restored back to original folder group, pinned section removed
        const unpinRes = await exec(`(() => {
            document.querySelector('#chat-item-context-menu [data-action="pin"]').click();
            return {
                pinnedSectionGone: !document.getElementById('pinned-chats-group'),
                backInOriginalFolder: !!document.querySelector('.workspace-group[data-workspace-id="ws-t"] .chat-item[data-chat-id="chat-t2"]'),
                pinnedFlagCleared: !state.chats.find(c => c.id === 'chat-t2').pinned
            };
        })()`);
        assert.deepEqual(unpinRes, { pinnedSectionGone: true, backInOriginalFolder: true, pinnedFlagCleared: true });
        assert.equal(getStore().get('chats').find(c => c.id === 'chat-t2').pinned, undefined);

        // 2. Fork via menu click -> preserves execution timeline AND clones run records under fork chatId
        currentStep = 'fork';
        const forkRes = await exec(`(() => {
            document.querySelector('.chat-item[data-chat-id="chat-t1"] .more-btn').click();
            document.querySelector('#chat-item-context-menu [data-action="fork"]').click();
            return new Promise(resolve => {
                let tries = 0;
                const timer = setInterval(() => {
                    const fork = state.chats.find(c => c.forkedFrom === 'chat-t1');
                    const isCurrent = fork && state.currentChatId === fork.id;
                    if ((isCurrent && fork.messages[1].agent && fork.messages[1].agent.runId !== ${JSON.stringify(created.runId)}) || ++tries > 40) {
                        clearInterval(timer);
                        const forkMsg = fork && fork.messages[1];
                        resolve(fork ? {
                            id: fork.id, title: fork.title, msgCount: fork.messages.length,
                            agentKept: !!forkMsg.agent && Array.isArray(forkMsg.agent.steps),
                            newRunId: forkMsg.agent ? forkMsg.agent.runId : null,
                            oldRunId: ${JSON.stringify(created.runId)},
                            currentId: state.currentChatId,
                            hasTimelineDom: !!document.querySelector('.message.assistant .agent-steps-block')
                        } : null);
                    }
                }, 50);
            });
        })()`);
        assert.ok(forkRes && forkRes.title === '追踪对话（分支）' && forkRes.msgCount === 2);
        assert.equal(forkRes.agentKept, true, 'fork keeps message.agent steps summary');
        assert.ok(forkRes.newRunId && forkRes.newRunId !== forkRes.oldRunId, 'fork message points to cloned runId');
        assert.equal(forkRes.currentId, forkRes.id);
        assert.equal(getStore().get('chats').some(c => c.id === forkRes.id), true);
        assert.equal(forkRes.hasTimelineDom, true, 'forked message renders execution process block in DOM');

        // Verify cloned run on disk belongs to fork chat and contains full untruncated tool output
        const clonedInfo = getDefaultRunStore().getRunInfo(forkRes.newRunId);
        assert.equal(clonedInfo.header.chatId, forkRes.id);
        assert.equal(clonedInfo.status, 'completed');
        const clonedDetail = getDefaultRunStore().getRun(forkRes.newRunId, { previewChars: null });
        assert.equal(clonedDetail.records.find(r => r.type === 'tool-result').content, longToolOut);

        // 3. Copy Session ID via menu -> clipboard writer receives exact chat id (and OS clipboard matches when OS allows access)
        currentStep = 'copy-session-id';
        let osClipboardUsable = false;
        try { clipboard.writeText('__os_clip_probe__'); osClipboardUsable = clipboard.readText() === '__os_clip_probe__'; } catch (_) { osClipboardUsable = false; }
        let writtenToClipboard = null;
        const origMainWrite = clipboard.writeText.bind(clipboard);
        clipboard.writeText = (t) => { writtenToClipboard = t; return origMainWrite(t); };
        try {
            await exec(`(async () => {
                document.querySelector('.chat-item[data-chat-id="chat-t1"] .more-btn').click();
                document.querySelector('#chat-item-context-menu [data-action="copy-session-id"]').click();
                await new Promise(r => setTimeout(r, 350));
            })()`);
        } finally {
            clipboard.writeText = origMainWrite;
        }
        assert.equal(writtenToClipboard, 'chat-t1', 'copy-session-id menu passes exact Session ID to clipboard writer');
        await delay(300);
        if (osClipboardUsable) assert.equal(clipboard.readText(), 'chat-t1', 'clipboard holds exact Session ID');
        else console.log('NOTE: host OS clipboard locked (OpenClipboard denied); verified exact text passed to clipboard writer instead.');

        // 4. Export run trajectory via menu click -> native save dialog stub -> file on disk has FULL untruncated 7800+ tool output
        currentStep = 'export-trajectory';
        const exportTarget = path.join(baseDir, 'trajectory-export.json');
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportTarget });
        await exec(`(async () => {
            document.querySelector('.chat-item[data-chat-id="chat-t1"] .more-btn').click();
            document.querySelector('#chat-item-context-menu [data-action="export-trajectory"]').click();
            return true;
        })()`);
        for (let i = 0; i < 40 && !fs.existsSync(exportTarget); i++) await delay(100);
        assert.ok(fs.existsSync(exportTarget), 'trajectory file written');
        const exported = JSON.parse(fs.readFileSync(exportTarget, 'utf8'));
        assert.equal(exported.type, 'lightpilot.chat.run-trajectory');
        assert.equal(exported.chat.id, 'chat-t1');
        assert.equal(exported.summary.runCount, 1);
        const tr = exported.runs[0].records.find(r => r.type === 'tool-result' && r.callId === 'c1');
        assert.ok(tr, 'tool-result record present');
        assert.equal(tr.content, longToolOut, 'tool result NOT truncated to 4000 chars');
        assert.ok(tr.content.endsWith('_END_MARKER_FULL'));

        console.log(JSON.stringify({ ok: true, pin: true, fork: true, sessionIdCopied: clipboard.readText(), trajectoryRunCount: exported.summary.runCount, fullToolChars: tr.content.length }));
        win.destroy();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (error) {
        console.error('CHAT TOOLS & TRAJECTORY E2E FAILED AT STEP [' + currentStep + ']:', error);
        try { win.destroy(); } catch (_) {}
        app.exit(1);
    }
}

main().catch(err => { console.error(err); process.exit(1); });
