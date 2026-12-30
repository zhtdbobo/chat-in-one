'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createIlinkClient, chunkText, trustedIlinkBase } = require('../../src/js/main/wechat/ilinkClient');
const { WechatBotManager, DEFAULT_WECHAT_WORKSPACE_PATH } = require('../../src/js/main/wechat/wechatBot');

function makeFakeStore(seed = {}) {
    const data = {
        settings: { providers: [{ id: 'p1', name: 'DeepSeek', visibleModels: 'm-a,m-b' }], lastUsedModel: 'p1|m-a', agent: { subagents: { enabled: false } }, mcpServers: [{ id: 'mcp1', enabled: true }, { id: 'mcp2', enabled: false }] },
        chats: [],
        ...seed
    };
    return {
        data,
        get(k) { return data[k]; },
        set(k, v) { data[k] = v; }
    };
}

function makeFakeSafeStorage() {
    return {
        isEncryptionAvailable: () => true,
        encryptString: s => Buffer.from('ENC(' + s + ')', 'utf8'),
        decryptString: buf => {
            const t = buf.toString('utf8');
            if (!t.startsWith('ENC(')) throw new Error('bad cipher');
            return t.slice(4, -1);
        }
    };
}

function makeScriptedIlinkClient(overrides = {}) {
    const sent = [];
    const client = {
        baseUrlDefault: 'https://ilinkai.weixin.qq.com',
        sent,
        loginStartImpl: null,
        loginWaitQueue: [],
        updatesQueue: [],
        updatesResolvers: [],
        loginStart: async () => (client.loginStartImpl ? client.loginStartImpl() : { qrcode: 'qr123', qrContent: 'https://weixin.qq.com/qr-content-abc', baseUrl: 'https://ilinkai.weixin.qq.com' }),
        loginWait: async () => {
            if (client.loginWaitQueue.length) {
                const next = client.loginWaitQueue.shift();
                if (typeof next === 'function') return next();
                return next;
            }
            await new Promise(r => setTimeout(r, 15));
            return { status: 'waiting' };
        },
        notifyStart: jest.fn(async () => true),
        getUpdates: async (baseUrl, token, cursor, opts = {}) => {
            if (client.updatesQueue.length) {
                const item = client.updatesQueue.shift();
                if (item instanceof Error) throw item;
                return item;
            }
            if (opts.signal && opts.signal.aborted) throw Object.assign(new Error('aborted'), { abortedByCaller: true });
            await new Promise(r => setTimeout(r, 15));
            return { msgs: [], cursor: cursor || '' };
        },
        sendText: jest.fn(async (baseUrl, token, to, ctx, text) => {
            sent.push({ to, ctx, text });
            return { ok: true, count: 1, ids: ['c1'] };
        }),
        ...overrides
    };
    return client;
}

const flush = (ms = 40) => new Promise(r => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (fn()) return true;
        await flush(25);
    }
    return false;
}

describe('ilinkClient protocol & safety', () => {
    test('trustedIlinkBase only accepts official HTTPS Tencent iLink hosts on default port', () => {
        expect(trustedIlinkBase('https://ilinkai.weixin.qq.com')).toBe('https://ilinkai.weixin.qq.com');
        expect(trustedIlinkBase('https://api.weixin.qq.com/')).toBe('https://api.weixin.qq.com');
        expect(trustedIlinkBase('http://ilinkai.weixin.qq.com')).toBeNull();
        expect(trustedIlinkBase('https://ilinkai.weixin.qq.com:8443')).toBeNull();
        expect(trustedIlinkBase('https://evil.example.com')).toBeNull();
        expect(trustedIlinkBase('https://ilinkai.weixin.qq.com.evil.com')).toBeNull();
        expect(trustedIlinkBase('https://user:pass@ilinkai.weixin.qq.com')).toBeNull();
    });

    test('chunkText respects limit, prefers newline boundaries and never splits surrogate pairs', () => {
        const text = Array.from({ length: 200 }).join('汉字🙂😀abc') + '\n' + 'x'.repeat(2500);
        const chunks = chunkText(text, 1800);
        expect(chunks.length).toBeGreaterThanOrEqual(2);
        for (const c of chunks) expect(Array.from(c).length).toBeLessThanOrEqual(1800);
        expect(chunks.join('').replace(/\n/g, '')).toContain('汉字🙂😀abc');
        for (const c of chunks) {
            // No lone surrogate at start or end
            const codes = Array.from(c).map(ch => ch.codePointAt(0));
            expect(codes.every(cp => cp < 0xd800 || cp > 0xdfff)).toBe(true);
        }
    });

    test('loginStart / loginWait / getUpdates / sendText build official payloads and verify untrusted baseurl', async () => {
        const calls = [];
        const fetchFn = async (url, init) => {
            calls.push({ url: String(url), init });
            if (url.includes('get_bot_qrcode')) return { ok: true, status: 200, text: async () => JSON.stringify({ qrcode: 'QRID', qrcode_img_content: 'https://weixin.qq.com/content' }) };
            if (url.includes('get_qrcode_status')) return { ok: true, status: 200, text: async () => JSON.stringify({ status: 'confirmed', bot_token: 'SECRET-TOKEN', baseurl: 'https://ilinkai.weixin.qq.com', ilink_bot_id: 'bot123', ilink_user_id: 'user123' }) };
            if (url.includes('sendmessage')) return { ok: true, status: 200, text: async () => JSON.stringify({}) };
            return { ok: true, status: 200, text: async () => JSON.stringify({ msgs: [], get_updates_buf: 'NEXTCUR' }) };
        };
        const c = createIlinkClient({ fetchFn });
        const st = await c.loginStart();
        expect(st.qrcode).toBe('QRID');
        expect(st.qrContent).toBe('https://weixin.qq.com/content');
        expect(calls[0].url).toContain('bot_type=3');
        expect(calls[0].init.headers['iLink-App-Id']).toBe('bot');

        const done = await c.loginWait('QRID', 500);
        expect(done.status).toBe('done');
        expect(done.token).toBe('SECRET-TOKEN');
        expect(done.ownerUserId).toBe('user123');

        const upd = await c.getUpdates(done.baseUrl, done.token, 'CUR1', { timeoutMs: 1000 });
        expect(upd.cursor).toBe('NEXTCUR');
        const getUpCall = calls.find(x => x.url.includes('getupdates'));
        expect(getUpCall.init.headers.authorization).toBe('Bearer SECRET-TOKEN');
        expect(getUpCall.init.headers.AuthorizationType).toBe('ilink_bot_token');
        expect(JSON.parse(getUpCall.init.body).get_updates_buf).toBe('CUR1');

        const longMsg = '段落A\n' + '长内容'.repeat(900);
        await c.sendText(done.baseUrl, done.token, 'user123', 'CTX', longMsg, { chunkGapMs: 0 });
        const sendCalls = calls.filter(x => x.url.includes('sendmessage'));
        expect(sendCalls.length).toBeGreaterThan(1);
        const firstBody = JSON.parse(sendCalls[0].init.body);
        expect(firstBody.msg.to_user_id).toBe('user123');
        expect(firstBody.msg.context_token).toBe('CTX');
        expect(firstBody.msg.message_type).toBe(2);
        expect(firstBody.msg.item_list[0].text_item.text.length).toBeLessThanOrEqual(1800);

        // Untrusted baseurl from QR response must be rejected
        const evilFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: 'confirmed', bot_token: 'T', baseurl: 'https://evil.internal.local' }) });
        await expect(createIlinkClient({ fetchFn: evilFetch }).loginWait('Q', 1000)).rejects.toThrow(/不可信/);
    });
});

describe('WechatBotManager runtime', () => {
    let dir, store, safeStorage, client, manager, runs, resolvedApprovals;

    function buildManager(extraDeps = {}) {
        runs = [];
        resolvedApprovals = [];
        const sentReplies = client.sent;
        manager = new WechatBotManager({
            userDataDir: dir,
            safeStorageLike: safeStorage,
            ilinkClient: client,
            getStoreFn: () => store,
            sleepFn: () => Promise.resolve(),
            runAgentFn: extraDeps.runAgentFn || (async (event, req) => {
                runs.push({ event, req });
                event.reply('stream-chunk', { content: '收到任务：' + req.messages[req.messages.length - 1].content });
                event.reply('stream-end', { status: 'complete' });
            }),
            resolveApprovalFn: extraDeps.resolveApprovalFn || (p => {
                resolvedApprovals.push(p);
                return { ok: true };
            }),
            reconcileRunsFn: () => ({ changed: false }),
            getPermissionModeFn: () => 'standard',
            resolveModelInfoFn: () => ({ reasoningEfforts: { low: 'low', high: 'high' }, defaultEffort: 'high' }),
            defaultWechatWorkspacePath: path.join(dir, 'default-wx-workspace'),
            localTerminalModule: extraDeps.localTerminalModule || { runLocalCommandCore: async ({ command }) => ({ ok: true, code: 0, cwd: 'D:\\ws', output: 'ran:' + command, durationMs: 20 }), stopLocalCommand: () => ({ ok: true }) },
            workspaceFilesModule: extraDeps.workspaceFilesModule || { listWorkspaceDir: async () => ({ ok: true, relPath: '.', items: [{ name: 'src', isDir: true, relPath: 'src' }, { name: 'a.txt', isDir: false }] }), readWorkspaceFile: async (root, rel) => ({ ok: true, content: 'FILE:' + rel, size: 8 }) },
            workspacesModule: {
                ensureDefaultWorkspace: () => ({ ok: true, workspace: { id: 'ws-default', path: path.join(dir, 'ws-default') } }),
                listWorkspaces: () => store.get('agentWorkspaces') || [{ id: 'ws-default', path: path.join(dir, 'ws-default') }],
                addWorkspace: (p, opts = {}) => {
                    const abs = path.resolve(p);
                    const cur = store.get('agentWorkspaces') || [];
                    const hit = cur.find(w => path.resolve(w.path).toLowerCase() === abs.toLowerCase());
                    if (hit) return { ok: true, workspace: hit };
                    const w = { id: 'ws-reg-' + Math.random().toString(36).slice(2, 8), name: opts.name || path.basename(abs), path: abs, addedAt: Date.now() };
                    store.set('agentWorkspaces', [...cur, w]);
                    return { ok: true, workspace: w };
                }
            },
            workspacesModuleExtra: undefined,
            ...extraDeps.extraManagerOpts
        });
        return manager;
    }

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxbot-test-'));
        store = makeFakeStore();
        safeStorage = makeFakeSafeStorage();
        client = makeScriptedIlinkClient();
        buildManager();
    });

    afterEach(() => {
        if (manager) manager.shutdownSync();
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    });

    async function pairDirectly(ownerUserId = 'owner-wx-001') {
        client.loginWaitQueue.push({ status: 'done', token: 'BOT-TOKEN-XYZ', baseUrl: 'https://ilinkai.weixin.qq.com', botId: 'bot-1', ownerUserId });
        const r = await manager.startLogin();
        expect(r.ok).toBe(true);
        await flush(80);
        expect(manager.token).toBe('BOT-TOKEN-XYZ');
        expect(manager.state).toBe('online');
    }

    test('QR pairing encrypts token (never plaintext on disk) and startLogin generates scannable matrix', async () => {
        const r = await manager.startLogin();
        expect(r.ok).toBe(true);
        const st1 = manager.getStatus();
        expect(st1.login.qrMatrix.length).toBeGreaterThan(20);
        expect(st1.login.qrText).toContain('qr-content');

        client.loginWaitQueue.push({ status: 'done', token: 'BOT-TOKEN-XYZ', baseUrl: 'https://ilinkai.weixin.qq.com', botId: 'bot-1', ownerUserId: 'owner-1' });
        await flush(120);
        expect(manager.state).toBe('online');
        expect(manager.data.enabled).toBe(true);

        const diskText = fs.readFileSync(manager.statePath, 'utf8');
        expect(diskText.includes('BOT-TOKEN-XYZ')).toBe(false);
        const diskObj = JSON.parse(diskText);
        expect(diskObj.tokenStorage).toBe('safeStorage');
        expect(diskObj.tokenEnc.length).toBeGreaterThan(5);

        // New manager instance restores token via safeStorage decrypt
        const mgr2 = new WechatBotManager({ userDataDir: dir, safeStorageLike: safeStorage, ilinkClient: makeScriptedIlinkClient(), getStoreFn: () => store, sleepFn: () => Promise.resolve() });
        expect(mgr2.token).toBe('BOT-TOKEN-XYZ');
        expect(mgr2.data.ownerUserId).toBe('owner-1');
        mgr2.shutdownSync();
    });

    test('only owner can control; bot own replies and duplicate frames ignored', async () => {
        await pairDirectly('owner-1');
        const baseMsg = { from_user_id: 'owner-1', to_user_id: 'bot-1', message_type: 1, context_token: 'CTX-1', create_time: 1000, item_list: [{ type: 1, text_item: { text: '你好，帮我看看工作区' } }] };

        // Non-owner message is silently ignored
        await manager._handleIncomingMessage({ ...baseMsg, from_user_id: 'stranger-99', client_id: 'm-stranger' });
        expect(runs.length).toBe(0);
        expect(client.sent.length).toBe(0);

        // Owner message runs Agent and replies with context_token
        await manager._handleIncomingMessage({ ...baseMsg, client_id: 'm-1' });
        expect(runs.length).toBe(1);
        const replyTexts = client.sent.map(s => s.text).join('\n');
        expect(replyTexts).toContain('收到任务：你好，帮我看看工作区');
        expect(client.sent.some(s => s.ctx === 'CTX-1')).toBe(true);

        // Duplicate frame (same client_id redelivered after restart/poll retry) must not run twice
        await manager._handleIncomingMessage({ ...baseMsg, client_id: 'm-1' });
        expect(runs.length).toBe(1);

        // Bot's own message_type=2 echo must not trigger run
        await manager._handleIncomingMessage({ ...baseMsg, message_type: 2, client_id: 'm-own' });
        expect(runs.length).toBe(1);

        // WeChat chat persisted with user + assistant messages and marked as Agent chat
        const saved = store.get('chats')[0];
        expect(saved.messages.some(m => m.role === 'user' && m.content === '你好，帮我看看工作区')).toBe(true);
        expect(saved.messages.some(m => m.role === 'assistant' && (typeof m.content === 'string' ? m.content : (m.content && m.content.content || '')).includes('收到任务'))).toBe(true);
        expect('permissionMode' in saved).toBe(false);
    });

    test('voice transcript is accepted as text; media-only gets friendly hint', async () => {
        await pairDirectly('owner-1');
        await manager._handleIncomingMessage({ from_user_id: 'owner-1', message_type: 1, client_id: 'v1', context_token: 'C', item_list: [{ type: 3, voice_item: { text: '整理一下文件夹' } }] });
        expect(runs.length).toBe(1);
        await manager._handleIncomingMessage({ from_user_id: 'owner-1', message_type: 1, client_id: 'img1', context_token: 'C', item_list: [{ type: 2, image_item: {} }] });
        expect(client.sent[client.sent.length - 1].text).toContain('非文字消息');
    });

    test('commands: /help /new /list /use /model /effort /think /subagent /term /ls /cat /status', async () => {
        await pairDirectly('owner-1');
        const cmd = async (text) => { client.sent.length = 0; await manager.handleOwnerText(text, 'CTX'); return client.sent.map(s => s.text).join('\n'); };

        expect(await cmd('/help')).toContain('/model');
        expect(await cmd('/status')).toContain('微信连接');
        expect(await cmd('/new 项目讨论')).toContain('已新建并切换到会话「项目讨论」');

        // Second chat exists: list & use
        await cmd('/new 另一个');
        expect(await cmd('/list')).toContain('项目讨论');
        expect(await cmd('/use 2')).toContain('已切换到');

        expect(await cmd('/model')).toContain('m-a');
        expect(await cmd('/model 2')).toContain('m-b');
        expect(await cmd('/model 99')).toContain('没找到');

        expect(await cmd('/effort')).toContain('low');
        expect(await cmd('/effort medium')).toContain('不在该模型声明范围内');
        const chatId = manager.data.targetChatId;
        expect(store.get('chats').find(c => c.id === chatId).reasoningEffort).toBeUndefined();
        expect(await cmd('/effort low')).toContain('已设置');
        expect(store.get('chats').find(c => c.id === chatId).reasoningEffort).toBe('low');

        expect(await cmd('/think off')).toContain('关闭');
        expect(store.get('chats').find(c => c.id === chatId).enableThinking).toBe(false);

        expect(await cmd('/subagent on')).toContain('已开启');
        expect(store.get('settings').agent.subagents.enabled).toBe(false); // global setting not mutated; per-chat only
        expect(store.get('chats').find(c => c.id === chatId).subagentsEnabled).toBe(true);
        expect(await cmd('/subagent off')).toContain('已关闭');
        expect(store.get('chats').find(c => c.id === chatId).subagentsEnabled).toBe(false);

        expect(await cmd('/term dir /b')).toContain('ran:dir /b');
        expect(await cmd('/ls')).toContain('src/');
        expect(await cmd('/cat a.txt')).toContain('FILE:a.txt');
        expect(await cmd('/unknown-cmd')).toContain('未知指令');
    });

    test('approval flow: pushes prompt to WeChat, y allows once, n with reason denies, stale approval handled', async () => {
        manager.shutdownSync();
        buildManager({
            runAgentFn: async (event, req) => {
                runs.push({ event, req });
                event.reply('agent-event', { type: 'agent-approval-request', approvalId: 'ap-1', requestId: req.requestId, toolName: 'run_command', args: { command: 'npm test' }, reason: '需要运行测试' });
                await new Promise(resolve => { manager.__finishRun = resolve; });
                event.reply('stream-chunk', { content: '测试通过，共 10 项' });
                event.reply('stream-end', { status: 'complete' });
            }
        });
        await pairDirectly('owner-1');

        const runPromise = manager.handleOwnerText('帮我跑测试', 'CTX');
        await flush(50);
        // Approval prompt was sent to owner WeChat
        const promptSent = client.sent.map(s => s.text).join('\n');
        expect(promptSent).toContain('Agent 请求你的批准');
        expect(promptSent).toContain('npm test');
        expect(manager.pendingApprovals.size).toBe(1);

        // Approve via 'y'
        const resolveSpy = jest.fn(p => {
            resolvedApprovals.push(p);
            // Simulate broker resolution resolving the pending run
            if (manager.__finishRun) manager.__finishRun();
            return { ok: true };
        });
        manager.deps.resolveApproval = resolveSpy;
        await manager.handleOwnerText('y', 'CTX');
        expect(resolvedApprovals[0]).toMatchObject({ approvalId: 'ap-1', decision: 'allow_once' });
        await runPromise;
        await flush(20);
        const finalTexts = client.sent.map(s => s.text).join('\n');
        expect(finalTexts).toContain('已允许执行');
        expect(finalTexts).toContain('测试通过，共 10 项');
        expect(manager.pendingApprovals.size).toBe(0);

        // Deny with feedback
        manager.deps.resolveApproval = (p) => { resolvedApprovals.push(p); return { ok: true }; };
        manager.pendingApprovals.set('ap-2', { approvalId: 'ap-2', requestId: 'req-x', code: 'ABCD', summary: '删除文件', createdAt: Date.now() });
        client.sent.length = 0;
        await manager.handleOwnerText('n 别删重要文件', 'CTX');
        expect(resolvedApprovals[resolvedApprovals.length - 1]).toMatchObject({ decision: 'deny', feedback: '别删重要文件' });
        expect(client.sent.map(s => s.text).join('\n')).toContain('已拒绝');
    });

    test('plain "y" when nothing pending is sent as a normal prompt, /stop stops active run', async () => {
        await pairDirectly('owner-1');
        await manager.handleOwnerText('y', 'CTX');
        expect(runs.length).toBe(1);

        let stoppedIds = null;
        manager.deps.stopStream = (ev, ids) => { stoppedIds = ids; return true; };
        manager.activeRun = { requestId: 'req-active', chatId: 'c1', startedAt: Date.now() };
        client.sent.length = 0;
        await manager.handleOwnerText('/stop', 'CTX');
        expect(stoppedIds).toEqual(['req-active']);
        manager.activeRun = null;
    });

    test('poll loop never blocks on pending approval: next getupdates batch y resolves the waiting run', async () => {
        const clientRef = client;
        manager.shutdownSync();
        buildManager({
            runAgentFn: async (event, req) => {
                runs.push({ event, req });
                event.reply('agent-event', { type: 'agent-approval-request', approvalId: 'ap-poll-1', requestId: req.requestId, toolName: 'run_command', args: { command: 'echo hi' } });
                await new Promise(resolve => { manager.__finishPollRun = resolve; });
                event.reply('stream-chunk', { content: 'poll-approval-ok' });
                event.reply('stream-end', { status: 'complete' });
            }
        });
        // Start polling directly on a clean instance (no prior poll loop running)
        manager.token = 'BOT-TOKEN-XYZ';
        manager.data.enabled = true;
        manager.data.ownerUserId = 'owner-1';
        manager.data.botId = 'bot-1';
        manager.state = 'online';
        clientRef.loginWaitQueue.length = 0;

        const promptBatch = { msgs: [{ from_user_id: 'owner-1', message_type: 1, client_id: 'p-1', context_token: 'C1', create_time: 100, item_list: [{ type: 1, text_item: { text: '执行命令' } }] }], cursor: 'c1' };
        const approveBatch = { msgs: [{ from_user_id: 'owner-1', message_type: 1, client_id: 'p-2', context_token: 'C2', create_time: 200, item_list: [{ type: 1, text_item: { text: 'y' } }] }], cursor: 'c2' };
        clientRef.updatesQueue.push(promptBatch, approveBatch);
        // First batch returns approval-needed run (blocks until resolved); second batch comes on next poll
        const origUpdates = clientRef.getUpdates.bind(clientRef);
        let served = 0;
        clientRef.getUpdates = async (...args) => {
            if (served === 0) { served++; return promptBatch; }
            if (!client.sent.some(s => s.text.includes('Agent 请求你的批准'))) {
                await new Promise(r => setTimeout(r, 10));
                return { msgs: [], cursor: 'c1' };
            }
            if (served === 1) { served++; return approveBatch; }
            return origUpdates(...args);
        };
        manager.deps.resolveApproval = p => {
            resolvedApprovals.push(p);
            if (manager.__finishPollRun) manager.__finishPollRun();
            return { ok: true };
        };

        manager._startPolling();
        await waitUntil(() => client.sent.some(s => s.text.includes('poll-approval-ok')), 4000);

        expect(resolvedApprovals.some(p => p.decision === 'allow_once' && p.approvalId === 'ap-poll-1')).toBe(true);
        expect(manager.data.cursor).toBe('c2');
        manager.shutdownSync();
    });

    test('fixed WeChat workspace defaults to requested path and is configurable & enforced for tools/Agent', async () => {
        expect(DEFAULT_WECHAT_WORKSPACE_PATH).toBe('D:\\Program\\Compiler\\GitFile\\LightPilot-app');
        await pairDirectly('owner-1');

        expect(manager.setWorkspacePath('relative/folder').ok).toBe(false);
        const customDir = path.join(dir, 'custom', 'wx-fixed');
        const r = manager.setWorkspacePath(customDir);
        expect(r.ok).toBe(true);
        expect(fs.existsSync(customDir)).toBe(true);
        const fixedId = r.workspaceId;
        expect(fixedId).toBeTruthy();
        expect(JSON.parse(fs.readFileSync(manager.statePath, 'utf8')).workspacePath).toBe(customDir);

        // Switch /use to a pre-existing chat bound to another workspace; runs must STILL use fixed workspace
        store.set('chats', [{ id: 'other-chat', title: '其他目录对话', model: 'p1|m-a', workspaceId: 'ws-someone-else', messages: [] }]);
        manager.data.targetChatId = 'other-chat';
        const termCalls = [];
        const lsCalls = [];
        manager.deps.localTerminal = { runLocalCommandCore: async o => { termCalls.push(o); return { ok: true, code: 0, cwd: o.baseCwd, output: 'ok', durationMs: 5 }; } };
        manager.deps.workspaceFiles = { listWorkspaceDir: async (root, rel) => { lsCalls.push({ root, rel }); return { ok: true, relPath: '.', items: [] }; } };

        await manager.handleOwnerText('/term echo hi', 'CTX');
        await manager.handleOwnerText('/ls', 'CTX');
        await manager.handleOwnerText('在微信里执行任务', 'CTX');

        expect(termCalls[0].baseCwd).toBe(customDir);
        expect(lsCalls[0].root).toBe(customDir);
        expect(runs[runs.length - 1].req.workspaceId).toBe(fixedId);
    });

    test('setEnabled guards unpaired; disconnect clears token from memory and disk', async () => {
        expect((await manager.setEnabled(true)).code).toBe('not_paired');
        await pairDirectly('owner-1');
        expect(manager.disconnect().ok).toBe(true);
        expect(manager.token).toBe('');
        expect(manager.state).toBe('off');
        const disk = fs.readFileSync(manager.statePath, 'utf8');
        expect(disk.includes('BOT-TOKEN-XYZ')).toBe(false);
        expect(JSON.parse(disk).ownerUserId).toBe('');
    });
});
