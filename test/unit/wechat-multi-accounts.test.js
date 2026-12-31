'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WechatBotManager } = require('../../src/js/main/wechat/wechatBot');
const { WechatAccountRegistry } = require('../../src/js/main/wechat/accounts');

function makeStore() {
    const data = {
        settings: { providers: [{ id: 'p1', name: 'P1', visibleModels: 'm1' }], lastUsedModel: 'p1|m1', agent: {} },
        chats: [],
        agentWorkspaces: [{ id: 'ws-default', name: '默认', path: 'D:\\ws-default' }]
    };
    return { data, get: k => data[k], set: (k, v) => { data[k] = v; } };
}

function makeSafeStorage() {
    return {
        isEncryptionAvailable: () => true,
        encryptString: s => Buffer.from('ENC(' + s + ')', 'utf8'),
        decryptString: buf => {
            const t = buf.toString('utf8');
            if (!t.startsWith('ENC(')) throw new Error('bad');
            return t.slice(4, -1);
        }
    };
}

function makeScriptedClient() {
    const client = {
        baseUrlDefault: 'https://ilinkai.weixin.qq.com',
        sent: [],
        loginWaitQueue: [],
        loginStart: async () => ({ qrcode: 'QR-' + Math.random().toString(36).slice(2), qrContent: 'https://weixin.qq.com/qr-x', baseUrl: 'https://ilinkai.weixin.qq.com' }),
        loginWait: async () => {
            if (client.loginWaitQueue.length) return client.loginWaitQueue.shift();
            await new Promise(r => setTimeout(r, 10));
            return { status: 'waiting' };
        },
        notifyStart: async () => true,
        getUpdates: async (base, token, cursor, opts = {}) => new Promise(resolve => {
            const finish = () => resolve({ msgs: [], cursor: cursor || '' });
            if (opts.signal) {
                if (opts.signal.aborted) return finish();
                opts.signal.addEventListener('abort', finish, { once: true });
            }
            setTimeout(finish, 5000).unref();
        }),
        sendText: async (base, token, to, ctx, text) => { client.sent.push({ token, to, ctx, text }); return { ok: true }; }
    };
    return client;
}

describe('WechatAccountRegistry multi-account whitelist', () => {
    let dir, store, safeStorage, primaryClient, primary, registry, allClients, agentCalls, managers;

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wxmulti-'));
        store = makeStore();
        safeStorage = makeSafeStorage();
        allClients = [];
        managers = [];
        agentCalls = [];

        const factory = (opts) => {
            const client = makeScriptedClient();
            allClients.push(client);
            const m = new WechatBotManager({
                ...opts,
                ilinkClient: client,
                safeStorageLike: safeStorage,
                getStoreFn: () => store,
                runAgentFn: async (event, req) => {
                    agentCalls.push({ chatId: req.chatId, requestId: req.requestId });
                    event.reply('stream-chunk', { content: '最终回复' });
                    event.reply('stream-end', { agentStatus: 'completed', finalText: '最终回复' });
                },
                reconcileRunsFn: () => ({ changed: false }),
                getPermissionModeFn: () => 'standard',
                sleepFn: () => new Promise(r => setTimeout(r, 5))
            });
            managers.push(m);
            return m;
        };

        primaryClient = makeScriptedClient();
        primary = new WechatBotManager({
            userDataDir: dir,
            accountId: 'primary',
            ilinkClient: primaryClient,
            safeStorageLike: safeStorage,
            getStoreFn: () => store,
            runAgentFn: async (event, req) => {
                agentCalls.push({ chatId: req.chatId, requestId: req.requestId, isPrimary: true });
                event.reply('stream-end', { agentStatus: 'completed', finalText: '主账号回复' });
            },
            reconcileRunsFn: () => ({ changed: false }),
            getPermissionModeFn: () => 'standard',
            sleepFn: () => new Promise(r => setTimeout(r, 5))
        });
        managers.push(primary);

        primaryClient.loginWaitQueue.push({ status: 'done', token: 'TOK-PRIMARY', baseUrl: 'https://ilinkai.weixin.qq.com', botId: 'bot-A', ownerUserId: 'owner-A' });
        await primary.startLogin();
        await new Promise(r => setTimeout(r, 30));

        registry = new WechatAccountRegistry({
            primary,
            appUserDataDir: dir,
            managerFactory: factory,
            notifyDesktopFn: () => {}
        });
    });

    afterEach(() => {
        try { registry.shutdownAll(); } catch (_) {}
        for (const m of managers) { try { m.shutdownSync(); } catch (_) {} }
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    });

    async function addSlotViaQr(token, botId, ownerUserId) {
        const start = await registry.startAddAccountLogin();
        expect(start.ok).toBe(true);
        const slotClient = registry.addingSlot.client;
        slotClient.loginWaitQueue.push({ status: 'done', token, baseUrl: 'https://ilinkai.weixin.qq.com', botId, ownerUserId });
        await new Promise(r => setTimeout(r, 60));
        return { accountId: start.accountId, mgr: registry.slots.get(start.accountId), client: slotClient };
    }

    test('adds a second WeChat via QR without touching primary; separate sessions, isolated replies and tokens encrypted', async () => {
        expect(primary.data.ownerUserId).toBe('owner-A');
        expect(primary.data.enabled).toBe(true);

        const slot = await addSlotViaQr('TOK-SECOND', 'bot-B', 'owner-B');
        expect(slot.mgr).toBeTruthy();
        expect(registry.listAccounts().length).toBe(2);
        // Primary untouched
        expect(primary.token).toBe('TOK-PRIMARY');
        expect(primary.data.ownerUserId).toBe('owner-A');
        // Slot token encrypted on disk, never plaintext
        const slotStatePath = path.join(dir, 'wechat-accounts', slot.accountId, 'wechat-bot', 'state.json');
        const raw = fs.readFileSync(slotStatePath, 'utf8');
        expect(raw.includes('TOK-SECOND')).toBe(false);
        expect(JSON.parse(raw).tokenStorage).toBe('safeStorage');

        const chatA = primary._getTargetChat({ allowCreate: true });
        const chatB = slot.mgr._getTargetChat({ allowCreate: true });
        expect(chatA.id).not.toBe(chatB.id);
        expect(chatB.wechatAccountId).toBe(slot.accountId);
        // Slot cannot hijack primary's chat
        expect(chatB.title).not.toBe('微信遥控');

        // Primary sends task -> primary client replies to owner-A only
        primaryClient.sent.length = 0;
        await primary.handleOwnerText('主账号问一句', 'CTX-A');
        expect(primaryClient.sent.some(s => s.to === 'owner-A' && s.text.includes('主账号回复'))).toBe(true);
        expect(slot.client.sent.filter(s => s.to === 'owner-A').length).toBe(0);

        // Second account sends task -> slot client replies to owner-B on its own chat, primary gets nothing
        primaryClient.sent.length = 0;
        slot.client.sent.length = 0;
        await slot.mgr.handleOwnerText('第二个微信的任务', 'CTX-B');
        expect(slot.client.sent.some(s => s.to === 'owner-B' && s.text.includes('最终回复'))).toBe(true);
        expect(primaryClient.sent.length).toBe(0);
        expect(agentCalls[agentCalls.length - 1].chatId).toBe(chatB.id);

        // Unknown stranger messaging slot B is ignored
        slot.client.sent.length = 0;
        await slot.mgr._handleIncomingMessage({
            from_user_id: 'stranger-X', message_type: 1, client_id: 'str-1', context_token: 'CTX-S',
            item_list: [{ type: 1, text_item: { text: '陌生人指令' } }]
        });
        expect(slot.client.sent.length).toBe(0);

        // Scoped /list on slot B only lists its own chats
        slot.client.sent.length = 0;
        await slot.mgr.handleOwnerText('/list', 'CTX-L');
        const listText = slot.client.sent.map(s => s.text).join('\n');
        expect(listText).not.toContain('主账号');
    });

    test('rejects duplicate QR login for same owner or same bot token and never starts a competing poller', async () => {
        const slot1 = await addSlotViaQr('TOK-SECOND', 'bot-B', 'owner-B');
        expect(slot1.mgr).toBeTruthy();

        // Same owner scans again
        const dupUser = await addSlotViaQr('TOK-THIRD', 'bot-C', 'owner-B');
        expect(dupUser.mgr).toBeUndefined(); // not accepted into slots
        expect(registry.listAccounts().length).toBe(2);
        expect(registry.getAddLoginProjection().error).toContain('已经在白名单');
        expect(registry.addingSlot.polling).toBe(false);
        registry.cancelAddAccountLogin();

        // Different owner but same bot token (would fight cursor)
        const dupTok = await addSlotViaQr('TOK-PRIMARY', 'bot-A', 'owner-C');
        expect(dupTok.mgr).toBeUndefined();
        expect(registry.getAddLoginProjection().error).toContain('已经在白名单');
        expect(registry.addingSlot.polling).toBe(false);
    });

    test('remove account cleans state on disk; registry restore recreates persisted accounts after restart', async () => {
        const slot = await addSlotViaQr('TOK-SECOND', 'bot-B', 'owner-B');
        expect(fs.existsSync(path.join(dir, 'wechat-accounts', slot.accountId, 'wechat-bot', 'state.json'))).toBe(true);

        // Simulate restart: new primary + new registry reading registry.json from disk
        const mgr2 = new WechatBotManager({ userDataDir: dir, ilinkClient: makeScriptedClient(), safeStorageLike: safeStorage, getStoreFn: () => store });
        expect(mgr2.token).toBe('TOK-PRIMARY'); // primary state preserved
        mgr2.shutdownSync();

        const registry2 = new WechatAccountRegistry({
            primary: mgr2, appUserDataDir: dir,
            managerFactory: opts => new WechatBotManager({ ...opts, ilinkClient: makeScriptedClient(), safeStorageLike: safeStorage, getStoreFn: () => store, sleepFn: async () => {} }),
            notifyDesktopFn: () => {}
        });
        registry2.restore();
        expect(registry2.listAccounts().length).toBe(2);
        const restoredSlot = registry2.slots.get(slot.accountId);
        expect(restoredSlot).toBeTruthy();
        expect(restoredSlot.token).toBe('TOK-SECOND');
        expect(restoredSlot.data.ownerUserId).toBe('owner-B');
        expect(restoredSlot.data.workspacePath).toBe(primary.data.workspacePath);
        registry2.shutdownAll();

        // Remove account from original registry deletes persisted files
        expect(registry.removeAccount(slot.accountId).ok).toBe(true);
        expect(registry.listAccounts().length).toBe(1);
        expect(fs.existsSync(path.join(dir, 'wechat-accounts', slot.accountId))).toBe(false);
        expect(JSON.parse(fs.readFileSync(registry.registryPath, 'utf8')).accountIds).toEqual([]);
    });
});
