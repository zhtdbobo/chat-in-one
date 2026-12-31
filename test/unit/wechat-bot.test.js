'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createIlinkClient, chunkText, trustedIlinkBase, trustedCdnUrl, decodeAesKey, decryptMediaBuffer } = require('../../src/js/main/wechat/ilinkClient');
const { WechatBotManager, DEFAULT_WECHAT_WORKSPACE_PATH } = require('../../src/js/main/wechat/wechatBot');
const permissionState = require('../../src/js/main/agent/permissionState');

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

    test('CDN media download: AES key encodings, AES-128-ECB decrypt, trusted host allowlist and no token leak', async () => {
        const rawKey = crypto.randomBytes(16);
        const hexKey = rawKey.toString('hex');
        const b64RawKey = rawKey.toString('base64');
        const b64HexKey = Buffer.from(hexKey, 'utf8').toString('base64');
        expect(decodeAesKey(hexKey).equals(rawKey)).toBe(true);
        expect(decodeAesKey(b64RawKey).equals(rawKey)).toBe(true);
        expect(decodeAesKey(b64HexKey).equals(rawKey)).toBe(true);

        expect(trustedCdnUrl('https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=x')).toBeTruthy();
        expect(trustedCdnUrl('http://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=x')).toBeNull();
        expect(trustedCdnUrl('https://novac2c.cdn.weixin.qq.com.evil.com/x')).toBeNull();
        expect(trustedCdnUrl('https://user:pw@novac2c.cdn.weixin.qq.com/x')).toBeNull();

        const plainPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
        const cipher = crypto.createCipheriv('aes-128-ecb', rawKey, null);
        const encrypted = Buffer.concat([cipher.update(plainPng), cipher.final()]);
        expect(decryptMediaBuffer(encrypted, b64HexKey, { kind: 'image' }).equals(plainPng)).toBe(true);
        expect(decryptMediaBuffer(plainPng, null, { kind: 'image' }).equals(plainPng)).toBe(true); // plaintext image magic path

        const fetchCalls = [];
        const fetchFn = async (url, init) => {
            fetchCalls.push({ url: String(url), init });
            return {
                ok: true, status: 200,
                headers: { get: () => String(encrypted.length) },
                arrayBuffer: async () => encrypted.buffer.slice(encrypted.byteOffset, encrypted.byteOffset + encrypted.length)
            };
        };
        const client = createIlinkClient({ fetchFn });
        const item = { type: 2, image_item: { file_name: 'pic.png', media: { encrypt_query_param: 'ENCQ1', aes_key: b64HexKey } } };
        const result = await client.downloadMedia(item);
        expect(result.buffer.equals(plainPng)).toBe(true);
        expect(result.mimeType).toBe('image/png');
        expect(fetchCalls[0].url).toBe('https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=ENCQ1');
        expect(fetchCalls[0].init.headers.authorization).toBeUndefined();
        expect(fetchCalls[0].init.headers.Authorization).toBeUndefined();
        expect(fetchCalls[0].init.redirect).toBe('error');

        // Untrusted full_url falls back to official CDN encrypt_query_param URL, never fetches evil host.
        await client.downloadMedia({ type: 2, image_item: { media: { full_url: 'https://evil.example.com/steal', encrypt_query_param: 'SAFEQ', aes_key: hexKey } } });
        expect(fetchCalls[1].url).toContain('https://novac2c.cdn.weixin.qq.com/c2c/download?encrypted_query_param=SAFEQ');
        await expect(client.downloadMedia({ type: 4, file_item: { file_name: 'a.bin', media: { full_url: 'https://evil.example.com/a' } } }))
            .rejects.toMatchObject({ code: 'untrusted_cdn_url' });
        await expect(client.downloadMedia({ type: 5, video_item: { video_size: 30 * 1024 * 1024, media: { encrypt_query_param: 'BIG', aes_key: hexKey } } }))
            .rejects.toMatchObject({ code: 'media_too_large' });
        expect(fetchCalls.length).toBe(2); // oversized/untrusted did not issue network request
    });

    test('outbound media: getuploadurl -> AES-128-ECB CDN POST -> x-encrypted-param -> sendmessage image/file items', async () => {
        const plainPdf = Buffer.from('PDF-BYTES-hello-wechat-file', 'utf8');
        const plainPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('image-body')]);
        const byParam = new Map();
        const sentMsgs = [];
        const calls = [];
        let uploadCount = 0;
        const fetchFn = async (url, init) => {
            calls.push({ url: String(url), init });
            const jsonRes = obj => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
            if (String(url).includes('getuploadurl')) {
                const b = JSON.parse(init.body);
                expect(init.headers.authorization).toBe('Bearer T-UP');
                expect(b.to_user_id).toBe('u-owner');
                expect(b.no_need_thumb).toBe(true);
                expect(b.aeskey).toMatch(/^[0-9a-f]{32}$/);
                expect(b.rawfilemd5).toHaveLength(32);
                const padded = Math.ceil((b.rawsize + 1) / 16) * 16;
                expect(b.filesize).toBe(padded);
                const param = 'UPPARAM-' + uploadCount++;
                byParam.set(param, b);
                // Only upload_param returned -> must construct CDN fallback URL.
                return jsonRes({ ret: 0, upload_param: param });
            }
            if (String(url).includes('/c2c/upload')) {
                expect(init.method).toBe('POST');
                expect(init.headers['Content-Type']).toBe('application/octet-stream');
                expect(init.headers.authorization).toBeUndefined();
                const u = new URL(String(url));
                const param = u.searchParams.get('encrypted_query_param');
                const req = byParam.get(param);
                expect(u.searchParams.get('filekey')).toBe(req.filekey);
                const cipherBytes = Buffer.from(init.body);
                expect(cipherBytes.length).toBe(req.filesize);
                const key = Buffer.from(req.aeskey, 'hex');
                const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
                const plain = Buffer.concat([decipher.update(cipherBytes), decipher.final()]);
                expect(crypto.createHash('md5').update(plain).digest('hex')).toBe(req.rawfilemd5);
                byParam.set('DOWN-' + param, plain);
                return { ok: true, status: 200, headers: { get: h => h.toLowerCase() === 'x-encrypted-param' ? 'DOWN-' + param : null } };
            }
            if (String(url).includes('sendmessage')) {
                const b = JSON.parse(init.body);
                sentMsgs.push(b.msg);
                return jsonRes({ ret: 0 });
            }
            throw new Error('unexpected url ' + url);
        };
        const client = createIlinkClient({ fetchFn });
        const r1 = await client.sendFile('https://ilinkai.weixin.qq.com', 'T-UP', 'u-owner', 'CTX-9', plainPdf, '季度报告.pdf', { retryGapMs: 0 });
        expect(r1.kind).toBe('file');
        const fileMsg = sentMsgs[0];
        expect(fileMsg.context_token).toBe('CTX-9');
        expect(fileMsg.message_type).toBe(2);
        expect(fileMsg.item_list[0].type).toBe(4);
        expect(fileMsg.item_list[0].file_item.file_name).toBe('季度报告.pdf');
        expect(fileMsg.item_list[0].file_item.len).toBe(String(plainPdf.length));
        expect(fileMsg.item_list[0].file_item.media.encrypt_type).toBe(1);
        expect(Buffer.from(fileMsg.item_list[0].file_item.media.aes_key, 'base64').toString('utf8')).toMatch(/^[0-9a-f]{32}$/);
        const dlParam = fileMsg.item_list[0].file_item.media.encrypt_query_param;
        expect(byParam.get(dlParam).equals(plainPdf)).toBe(true);

        const r2 = await client.sendFile('https://ilinkai.weixin.qq.com', 'T-UP', 'u-owner', 'CTX-9', plainPng, 'chart.png', { retryGapMs: 0 });
        expect(r2.kind).toBe('image');
        const imgItem = sentMsgs[1].item_list[0];
        expect(imgItem.type).toBe(2);
        expect(imgItem.image_item.mid_size).toBeGreaterThan(plainPng.length - 16);
        expect(imgItem.image_item.aeskey).toBeUndefined(); // top-level aeskey only for inbound, omitted outbound

        const { mediaKindForFile, buildMediaItemForKind } = require('../../src/js/main/wechat/ilinkClient');
        expect(mediaKindForFile('demo.mp4')).toBe('video');
        const vidItem = buildMediaItemForKind('video', { encryptQueryParam: 'Q', aesKeyBase64: 'AAA=', cipherSize: 32, fileName: 'demo.mp4' });
        expect(vidItem.type).toBe(5);
        expect(vidItem.video_item.video_size).toBe(32);

        // 4xx CDN failure aborts immediately without retrying
        const callsBefore = calls.length;
        const failClient = createIlinkClient({
            fetchFn: async (url) => {
                if (String(url).includes('getuploadurl')) return { ok: true, status: 200, text: async () => JSON.stringify({ upload_full_url: 'https://novac2c.cdn.weixin.qq.com/c2c/upload?encrypted_query_param=p1&filekey=f1' }) };
                return { ok: false, status: 403, headers: { get: () => 'denied' }, arrayBuffer: async () => new ArrayBuffer(0) };
            }
        });
        await expect(failClient.sendFile('https://ilinkai.weixin.qq.com', 'T', 'u', 'C', plainPdf, 'a.pdf')).rejects.toMatchObject({ code: 'cdn_upload_rejected' });
        expect(calls.length).toBe(callsBefore); // uses its own fetchFn, counted separately below
        // Untrusted upload_full_url is rejected before any upload POST
        const evilUploadUrls = [];
        const evilClient = createIlinkClient({
            fetchFn: async (url) => {
                evilUploadUrls.push(String(url));
                return { ok: true, status: 200, text: async () => JSON.stringify({ upload_full_url: 'https://evil.example.com/upload' }) };
            }
        });
        await expect(evilClient.sendFile('https://ilinkai.weixin.qq.com', 'T', 'u', 'C', plainPdf, 'a.pdf')).rejects.toMatchObject({ code: 'untrusted_cdn_url' });
        expect(evilUploadUrls.length).toBe(1); // only getuploadurl, no POST to evil host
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
                getWorkspace: (id) => (store.get('agentWorkspaces') || []).find(w => w && w.id === id) || null,
                setWorkspaceDefaultPermissionMode: (id, mode) => {
                    const cur = store.get('agentWorkspaces') || [];
                    store.set('agentWorkspaces', cur.map(w => {
                        if (!w || w.id !== id) return w;
                        const c = { ...w };
                        if (mode === 'full-auto') c.defaultPermissionMode = 'full-auto';
                        else delete c.defaultPermissionMode;
                        return c;
                    }));
                    return { ok: true };
                },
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

    test('voice transcript is accepted as text; unsupported media-only gets friendly hint', async () => {
        await pairDirectly('owner-1');
        await manager._handleIncomingMessage({ from_user_id: 'owner-1', message_type: 1, client_id: 'v1', context_token: 'C', item_list: [{ type: 3, voice_item: { text: '整理一下文件夹' } }] });
        expect(runs.length).toBe(1);
        await manager._handleIncomingMessage({ from_user_id: 'owner-1', message_type: 1, client_id: 'emoji1', context_token: 'C', item_list: [{ type: 6, emoji_item: {} }] });
        expect(client.sent[client.sent.length - 1].text).toContain('非文字消息');
        expect(runs.length).toBe(1);
        // Image item without any download reference fails clearly without starting an Agent run.
        await manager._handleIncomingMessage({ from_user_id: 'owner-1', message_type: 1, client_id: 'img1', context_token: 'C', item_list: [{ type: 2, image_item: {} }] });
        expect(client.sent[client.sent.length - 1].text).toContain('媒体接收失败');
        expect(runs.length).toBe(1);
    });

    test('non-text input: vision image parts, text file inline, path sanitization and non-vision fallback', async () => {
        await pairDirectly('owner-1');
        manager.deps.resolveModelInfo = () => ({ inputModalities: ['text', 'image'], capabilities: { vision: true }, contextWindow: 64000, reasoningEfforts: {} });
        const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(48, 7)]);
        client.downloadMedia = jest.fn(async ref => {
            if (ref.kind === 'image') return { ok: true, kind: 'image', buffer: pngBytes, mimeType: 'image/png', fileName: ref.fileName };
            if (ref.kind === 'file') return { ok: true, kind: 'file', buffer: Buffer.from('const answer = 42;\n', 'utf8'), mimeType: 'text/plain', fileName: ref.fileName };
            return { ok: true, kind: ref.kind, buffer: Buffer.from('SILKVOICE', 'utf8'), mimeType: 'application/octet-stream', fileName: ref.fileName };
        });

        // 1. Image + text on vision-capable model -> OpenAI image_url content parts
        await manager._handleIncomingMessage({
            from_user_id: 'owner-1', message_type: 1, client_id: 'img-ok-1', context_token: 'C1',
            item_list: [
                { type: 1, text_item: { text: '看看这张图' } },
                { type: 2, image_item: { file_name: 'pic.png', media: { encrypt_query_param: 'QIMG', aes_key: '00112233445566778899aabbccddeeff' } } }
            ]
        });
        expect(runs.length).toBe(1);
        const lastModelMsgs = runs[0].req.messages;
        const lastContent = lastModelMsgs[lastModelMsgs.length - 1].content;
        expect(Array.isArray(lastContent)).toBe(true);
        expect(lastContent.some(p => p.type === 'image_url' && p.image_url.url.startsWith('data:image/png;base64,'))).toBe(true);
        expect(lastContent.find(p => p.type === 'text').text).toContain('看看这张图');
        const savedUserMsg = store.get('chats')[0].messages.find(m => m.role === 'user');
        expect(savedUserMsg.content.attachments[0].name).toBe('pic.png');
        const inboxDir = path.join(manager._wechatWorkspaceRoot(), 'wechat-inbox');
        const savedImages = fs.readdirSync(inboxDir).filter(f => f.endsWith('.png'));
        expect(savedImages.length).toBe(1);
        expect(fs.readFileSync(path.join(inboxDir, savedImages[0])).equals(pngBytes)).toBe(true);

        // 2. Text file -> full file saved in inbox, sanitized filename, content inlined for model
        await manager._handleIncomingMessage({
            from_user_id: 'owner-1', message_type: 1, client_id: 'file-ok-1', context_token: 'C2',
            item_list: [
                { type: 1, text_item: { text: '总结这个文件' } },
                { type: 4, file_item: { file_name: '../../notes.txt', len: '17', media: { encrypt_query_param: 'QFILE', aes_key: '00112233445566778899aabbccddeeff' } } }
            ]
        });
        expect(runs.length).toBe(2);
        const fileTurnMsgs = runs[1].req.messages;
        const fileContent = fileTurnMsgs[fileTurnMsgs.length - 1].content;
        expect(typeof fileContent).toBe('string');
        expect(fileContent).toContain('文本文件附件: notes.txt');
        expect(fileContent).toContain('const answer = 42;');
        expect(fs.readdirSync(inboxDir).some(f => f.includes('notes.txt'))).toBe(true);
        expect(fs.existsSync(path.join(manager._wechatWorkspaceRoot(), 'notes.txt'))).toBe(false); // never escapes inbox

        // 3. Non-vision model -> image saved to workspace path, not sent as image_url, user informed
        manager.deps.resolveModelInfo = () => ({ inputModalities: ['text'], capabilities: {}, contextWindow: 64000, reasoningEfforts: {} });
        await manager._handleIncomingMessage({
            from_user_id: 'owner-1', message_type: 1, client_id: 'img-text-only', context_token: 'C3',
            item_list: [{ type: 2, image_item: { media: { encrypt_query_param: 'QIMG2', aes_key: '00112233445566778899aabbccddeeff' } } }]
        });
        expect(runs.length).toBe(3);
        const textOnlyMsgs = runs[2].req.messages;
        const textOnlyContent = textOnlyMsgs[textOnlyMsgs.length - 1].content;
        expect(typeof textOnlyContent).toBe('string');
        expect(textOnlyContent).toContain('wechat-inbox/');
        expect(textOnlyContent).toContain('未声明图片视觉能力');
        expect(client.sent.map(s => s.text).join('\n')).toContain('未声明图片视觉能力');

        // 4. Voice without transcript -> downloads audio and informs model/user
        await manager._handleIncomingMessage({
            from_user_id: 'owner-1', message_type: 1, client_id: 'voice-raw-1', context_token: 'C4',
            item_list: [{ type: 3, voice_item: { media: { encrypt_query_param: 'QV', aes_key: '00112233445566778899aabbccddeeff' } } }]
        });
        expect(runs.length).toBe(4);
        expect(client.sent.map(s => s.text).join('\n')).toContain('没有文字转写的语音');
    });

    test('/context and /subagent view live context budget, subagent lifecycle and history', async () => {
        manager.shutdownSync();
        buildManager({
            runAgentFn: async (event, req) => {
                runs.push({ event, req });
                event.reply('agent-event', { type: 'agent-step-start', requestId: req.requestId, runId: 'run-parent-abcdef', step: 1 });
                event.reply('agent-event', {
                    type: 'agent-context-budget', requestId: req.requestId, step: 2,
                    estimatedInput: 50000, outputReserve: 4096, toolSchemaTokens: 2048,
                    contextWindowTokens: 128000, remaining: 71752, percent: 42, unknownWindow: false,
                    prunedCount: 1, spilledCount: 0, actions: []
                });
                event.reply('agent-event', {
                    type: 'agent-subagent-start', requestId: req.requestId, subagentId: 'sa-1',
                    runId: 'run-child-123456', parentRunId: 'run-parent-abcdef', rootRunId: 'run-parent-abcdef',
                    name: '代码审查员', task: '检查核心模块的安全性', depth: 1, maxSteps: 12
                });
                event.reply('agent-event', {
                    type: 'agent-subagent-update', requestId: req.requestId, subagentId: 'sa-1',
                    rootRunId: 'run-parent-abcdef', status: 'running', step: 3, maxSteps: 12, phase: '正在检查文件'
                });
                event.reply('agent-event', {
                    type: 'agent-subagent-end', requestId: req.requestId, subagentId: 'sa-1',
                    rootRunId: 'run-parent-abcdef', runId: 'run-child-123456', name: '代码审查员',
                    status: 'completed', stopReason: 'completed', durationMs: 3500,
                    usage: { total_tokens: 12345 }, outputPreview: '发现 0 个高危问题'
                });
                event.reply('stream-chunk', { content: '子智能体检查完毕' });
                event.reply('stream-end', { status: 'complete' });
            }
        });
        await pairDirectly('owner-1');
        await manager.handleOwnerText('审查一下代码', 'CTX');
        const runReply = client.sent.map(s => s.text).join('\n');
        expect(runReply).toContain('子智能体检查完毕');
        expect(runReply).toContain('上下文占用：约 42%');
        expect(runReply).toContain('本轮子智能体 1 个：完成 1');

        // Parent runId must not be overwritten by child subagent runId
        const assistantMsg = store.get('chats')[0].messages.find(m => m.role === 'assistant');
        expect(assistantMsg.agent && assistantMsg.agent.runId).toBe('run-parent-abcdef');

        client.sent.length = 0;
        await manager.handleOwnerText('/context', 'CTX');
        const ctxText = client.sent.map(s => s.text).join('\n');
        expect(ctxText).toContain('约 42%');
        expect(ctxText).toContain('50,000');
        expect(ctxText).toContain('128,000');

        client.sent.length = 0;
        await manager.handleOwnerText('/status', 'CTX');
        expect(client.sent.map(s => s.text).join('\n')).toContain('上下文占用：约 42%');

        const chatId = manager.data.targetChatId;
        expect(store.get('chats').find(c => c.id === chatId).subagentsEnabled).not.toBe(true);
        client.sent.length = 0;
        await manager.handleOwnerText('/subagent', 'CTX'); // bare /subagent now VIEWS status (does not toggle)
        const subText = client.sent.map(s => s.text).join('\n');
        expect(subText).toContain('子智能体情况');
        expect(subText).toContain('代码审查员');
        expect(subText).toContain('已完成');
        expect(store.get('chats').find(c => c.id === chatId).subagentsEnabled).not.toBe(true);

        client.sent.length = 0;
        await manager.handleOwnerText('/agents', 'CTX');
        expect(client.sent.map(s => s.text).join('\n')).toContain('子智能体情况');
        await manager.handleOwnerText('/subagent on', 'CTX');
        expect(store.get('chats').find(c => c.id === chatId).subagentsEnabled).toBe(true);
        await manager.handleOwnerText('/subagent off', 'CTX');
        expect(store.get('chats').find(c => c.id === chatId).subagentsEnabled).toBe(false);

        // Fallback to runStore records after in-memory cache is cleared (e.g. restart)
        manager.chatContextBudgets.clear();
        manager.chatSubagents.clear();
        manager.deps.getRunStore = () => ({
            listRuns: ({ includeSubagents } = {}) => includeSubagents
                ? [{ runId: 'run-child-999999', depth: 1, name: '历史子任务', status: 'completed', startedAt: 12345, stepCount: 4 }]
                : [{ runId: 'run-root-999999', depth: 0, startedAt: 12340 }],
            getRun: () => ({
                ok: true,
                records: [{ type: 'context-budget', step: 3, estimatedInput: 70000, outputReserve: 4096, toolSchemaTokens: 2000, contextWindowTokens: 200000, remaining: 123904, percent: 38, unknownWindow: false }]
            })
        });
        client.sent.length = 0;
        await manager.handleOwnerText('/context', 'CTX');
        expect(client.sent.map(s => s.text).join('\n')).toContain('约 38%');
        client.sent.length = 0;
        await manager.handleOwnerText('/subagent', 'CTX');
        expect(client.sent.map(s => s.text).join('\n')).toContain('历史子任务');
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

    test('slash menu & prefix lookup: bare / shows menu, /mo and /st show matching commands, /y friendly hint', async () => {
        await pairDirectly('owner-1');
        const cmd = async (text) => { client.sent.length = 0; await manager.handleOwnerText(text, 'CTX'); return client.sent.map(s => s.text).join('\n'); };

        const menu = await cmd('/');
        expect(menu).toContain('微信遥控指令菜单');
        expect(menu).toContain('/model');
        expect(menu).toContain('/send');
        expect(menu).not.toContain('未知指令');
        expect(menu.length).toBeLessThan(1800); // fits single WeChat message without chunking
        expect(client.sent.length).toBe(1);

        expect(await cmd('/mo')).toContain('/model');
        expect(await cmd('/mo')).toContain('匹配的指令');
        expect(await cmd('/mo')).not.toContain('未知指令');

        const st = await cmd('/st');
        expect(st).toContain('/status');
        expect(st).toContain('/stop');

        expect(await cmd('/termst')).toContain('/termstop');
        expect(await cmd('/y')).toContain('当前没有等待你审批的请求');
        expect(await cmd('/unknown-cmd')).toContain('未知指令');
        expect(await cmd('/unknown-cmd')).toContain('发 / 查看指令菜单');
        expect(await cmd('/help')).toContain('快捷查指令');
        // Exact commands still dispatch to real handlers, not search
        expect(await cmd('/status')).toContain('微信连接');

        const pure = require('../../src/js/main/wechat/slashHelp');
        expect(pure.resolveSlashHelp('hello')).toBeNull();
        expect(pure.resolveSlashHelp('/ctx')).toBeNull(); // exact alias handled by switch
        expect(pure.resolveSlashHelp('/ 模')).toBeNull(); // non-ascii query after space falls back gracefully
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

    test('WeChat dedicated workspace defaults to full-auto permission (workspace-bound), respects explicit user downgrade and never persists to chat', async () => {
        await pairDirectly('owner-1');
        const root = manager._wechatWorkspaceRoot();
        const wsId = manager._wechatWorkspaceId();

        await manager.handleOwnerText('默认权限跑一次', 'CTX-P1');
        expect(runs.length).toBe(1);
        const chatId = runs[0].req.chatId;
        expect(runs[0].req.permissionMode).toBe('full-auto');
        expect(runs[0].req.workspaceId).toBe(wsId);
        const grantState = permissionState.getEffectiveAuthoritativeState(chatId, wsId);
        expect(grantState.mode).toBe('full-auto');
        expect(grantState.grantId).toBeTruthy();
        expect(permissionState.getPermissionState(chatId).confirmedBy).toBe('workspace-default');
        expect((store.get('agentWorkspaces') || []).find(w => w.id === wsId).defaultPermissionMode).toBe('full-auto');
        expect(permissionState.getEffectiveAuthoritativeState(chatId, 'some-other-workspace').mode).toBe('standard'); // workspace-scoped

        // /status reflects effective full-auto for WeChat workspace
        client.sent.length = 0;
        await manager.handleOwnerText('/status', 'CTX-PS');
        expect(client.sent.map(s => s.text).join('\n')).toContain('权限档位：full-auto');

        // Explicit user downgrade in session is respected and NOT re-granted automatically
        permissionState.setPermissionState(chatId, 'standard');
        await manager.handleOwnerText('用户降级后再跑', 'CTX-P2');
        expect(runs[1].req.permissionMode).toBe('standard');
        permissionState.setPermissionState(chatId, 'readonly');
        await manager.handleOwnerText('只读再跑', 'CTX-P3');
        expect(runs[2].req.permissionMode).toBe('readonly');

        // Never persisted in chats store
        const saved = store.get('chats').find(c => c.id === chatId);
        expect('permissionMode' in saved).toBe(false);
        permissionState.clearPermissionState(chatId);
        expect(root).toBe(manager._wechatWorkspaceRoot());
    });

    test('model-produced files auto-send to WeChat; /send supports path, index, last and blocks escapes/secrets', async () => {
        await pairDirectly('owner-1');
        const root = manager._wechatWorkspaceRoot();
        fs.mkdirSync(path.join(root, 'out'), { recursive: true });
        fs.mkdirSync(path.join(root, 'wechat-inbox'), { recursive: true });
        fs.writeFileSync(path.join(root, 'wechat-inbox', 'user-upload.png'), 'original-user-upload'); // must not be echoed
        fs.writeFileSync(path.join(dir, 'outside-workspace.txt'), 'outside-secret-doc');

        const sentMedia = [];
        client.sendFile = jest.fn(async (base, token, to, ctx, buf, fileName) => {
            sentMedia.push({ to, ctx, buf: Buffer.from(buf), fileName });
            return { ok: true };
        });
        manager.deps.runAgent = async (event) => {
            fs.mkdirSync(path.join(root, 'out'), { recursive: true });
            fs.writeFileSync(path.join(root, 'out', 'report.pdf'), Buffer.from('%PDF-1.4 report-content'));
            fs.writeFileSync(path.join(root, 'out', 'chart.png'), Buffer.from('PNG-CHART-BYTES'));
            fs.writeFileSync(path.join(root, '.env'), 'SECRET=must-not-send'); // sensitive file must be skipped
            fs.writeFileSync(path.join(root, 'out', 'private.pem'), 'PRIVATE KEY'); // sensitive suffix skipped
            event.reply('stream-chunk', { content: '报告和图表已生成到 out 目录' });
            event.reply('stream-end', { status: 'complete' });
        };

        await manager.handleOwnerText('生成报告和图表', 'CTX-PROD');
        const names = sentMedia.map(m => m.fileName).sort();
        expect(names).toEqual(['chart.png', 'report.pdf']);
        expect(sentMedia.every(m => m.ctx === 'CTX-PROD' && m.to === 'owner-1')).toBe(true);
        const pdfSent = sentMedia.find(m => m.fileName === 'report.pdf');
        expect(pdfSent.buf.toString('utf8')).toBe('%PDF-1.4 report-content');
        expect(client.sent.map(s => s.text).join('\n')).toContain('本次新增/修改 2 个文件');

        // Bare /send lists recent produced artifacts with indices
        client.sent.length = 0;
        await manager.handleOwnerText('/send', 'CTX-S');
        const listText = client.sent.map(s => s.text).join('\n');
        expect(listText).toContain('out/report.pdf');
        expect(listText).toContain('/send 序号');

        // /send 1 resends by index
        sentMedia.length = 0;
        await manager.handleOwnerText('/send 1', 'CTX-1');
        expect(sentMedia.length).toBe(1);
        expect(sentMedia[0].ctx).toBe('CTX-1');

        // Explicit path works even while a run is active
        manager.activeRun = { requestId: 'running-x', chatId: 'c', startedAt: Date.now() };
        sentMedia.length = 0;
        await manager.handleOwnerText('/send out/chart.png', 'CTX-2');
        expect(sentMedia.length).toBe(1);
        expect(sentMedia[0].fileName).toBe('chart.png');
        manager.activeRun = null;

        // Traversal outside workspace is refused
        client.sent.length = 0;
        sentMedia.length = 0;
        await manager.handleOwnerText('/send ../outside-workspace.txt', 'CTX-3');
        expect(sentMedia.length).toBe(0);
        expect(client.sent.map(s => s.text).join('\n')).toContain('路径越界');

        // Sensitive file explicitly requested via /send is refused
        client.sent.length = 0;
        await manager.handleOwnerText('/send .env', 'CTX-4');
        expect(sentMedia.length).toBe(0);
        expect(client.sent.map(s => s.text).join('\n')).toContain('安全');

        // Upload/send failure surfaces a readable error instead of throwing
        client.sendFile.mockRejectedValueOnce(new Error('CDN 上传失败（HTTP 500）'));
        client.sent.length = 0;
        await manager.handleOwnerText('/send out/report.pdf', 'CTX-5');
        expect(client.sent.map(s => s.text).join('\n')).toContain('发送文件失败');
    });

    test('stream-end with real agentStatus=cancelled reports abort to WeChat and fills reconcile placeholder', async () => {
        manager.shutdownSync();
        buildManager({
            runAgentFn: async (event) => {
                event.reply('stream-chunk', { content: '我按方案 1 再试一次：' });
                event.reply('stream-end', { agentStatus: 'cancelled', cancelled: true, agentRunId: 'run-cancel-real-1' });
            },
            extraManagerOpts: {
                reconcileRunsFn: () => {
                    manager._mutateStoreChats(list => list.map(c => ({
                        ...c,
                        messages: [...(c.messages || []), {
                            role: 'assistant', mode: 'agent', status: 'cancelled',
                            content: { content: '', reasoning_content: '' },
                            agent: { runId: 'run-cancel-real-1', status: 'cancelled' }, timestamp: Date.now()
                        }]
                    })));
                    return { changed: true };
                }
            }
        });
        await pairDirectly('owner-1');
        await manager.handleOwnerText('好的', 'CTX-CANCEL');
        await flush(40);

        const texts = client.sent.map(s => s.text).join('\n');
        expect(texts).toContain('任务已中止（被取消），没有执行完成');
        expect(texts).toContain('我按方案 1 再试一次：');
        expect(texts).not.toContain('（任务已完成，未产生文字回复');

        const chat = store.get('chats').find(c => c.id === manager.data.targetChatId);
        const matches = chat.messages.filter(m => m.role === 'assistant' && m.agent && m.agent.runId === 'run-cancel-real-1');
        expect(matches).toHaveLength(1);
        expect(matches[0].status).toBe('cancelled');
        expect(String(matches[0].content.content)).toContain('任务已中止');
    });

    test('stream-end with needs_user status sends distinct notice and pushes retry_after_failure once', async () => {
        manager.shutdownSync();
        buildManager({
            runAgentFn: async (event) => {
                event.reply('agent-event', { type: 'agent-notice', code: 'retry_after_failure', level: 'info', message: '上一次操作失败，Agent 正在换方案（第 2 次尝试）' });
                event.reply('agent-event', { type: 'agent-notice', code: 'retry_after_failure', level: 'info', message: '上一次操作失败，Agent 正在换方案（第 2 次尝试）' });
                event.reply('stream-end', {
                    agentStatus: 'needs_user',
                    warning: '工具「run_command」连续失败 3 次，任务已暂停并等待你的决定。',
                    finalText: '【任务已暂停】最后错误：命令退出码 1'
                });
            }
        });
        await pairDirectly('owner-1');
        await manager.handleOwnerText('继续', 'CTX-NU');
        await flush(40);

        const texts = client.sent.map(s => s.text).join('\n');
        const retryHints = client.sent.filter(s => s.text.includes('任务过程提示')).length;
        expect(retryHints).toBe(1);
        expect(texts).toContain('连续失败 3 次');
        expect(texts).toContain('【任务已暂停】最后错误：命令退出码 1');
        expect(texts).not.toContain('任务已完成，未产生文字回复');
    });

    test('_replyToOwner retries once on send failure and records lastError when both attempts fail', async () => {
        await pairDirectly('owner-1');
        client.sendText.mockRejectedValueOnce(new Error('network reset')).mockResolvedValueOnce({ ok: true, count: 1 });
        const r1 = await manager._replyToOwner('重试测试', 'CTX-R');
        expect(r1.ok).toBe(true);

        client.sendText.mockReset();
        client.sendText.mockRejectedValue(new Error('HTTP 429 rate_limited'));
        const r2 = await manager._replyToOwner('必失败消息', 'CTX-R2');
        expect(client.sendText).toHaveBeenCalledTimes(2);
        expect(r2.ok).toBe(false);
        expect(manager.lastError).toContain('微信回复发送失败');
        expect(manager.lastError).toContain('429');
    });

    test('interjection while task is running queues steer instead of rejecting or starting a parallel run', async () => {
        manager.shutdownSync();
        const receivedSteers = [];
        let notifyStarted;
        const startedPromise = new Promise(r => { notifyStarted = r; });
        let releaseRun;
        const runGate = new Promise(r => { releaseRun = r; });
        buildManager({
            runAgentFn: async (event, req) => {
                runs.push({ event, req });
                notifyStarted();
                await runGate;
                const steered = req.consumeSteerMessages();
                receivedSteers.push(...steered);
                event.reply('stream-chunk', { content: '已按插话完成：' + steered.join(',') });
                event.reply('stream-end', { agentStatus: 'completed', finalText: '已按插话完成' });
            }
        });
        await pairDirectly('owner-1');
        const mainRun = manager.handleOwnerText('先跑长任务', 'CTX-1');
        await startedPromise;

        await manager.handleOwnerText('顺便看下代理配置', 'CTX-2');
        const ackText = client.sent.map(s => s.text).join('\n');
        expect(ackText).toContain('插话已收到');
        expect(ackText).not.toContain('等它完成后再发');
        expect(runs.length).toBe(1); // no parallel run

        releaseRun();
        await mainRun;
        await flush(60);
        expect(receivedSteers).toEqual(['顺便看下代理配置']);
        expect(runs.length).toBe(1); // consumed steer -> no extra follow-up run
        expect(client.sent.map(s => s.text).join('\n')).toContain('已按插话完成');
    });

    test('interjection arriving too late to be consumed auto-runs as follow-up turn', async () => {
        manager.shutdownSync();
        const promptsSeen = [];
        let notifyStarted;
        const startedPromise = new Promise(r => { notifyStarted = r; });
        let releaseRun;
        const runGate = new Promise(r => { releaseRun = r; });
        buildManager({
            runAgentFn: async (event, req) => {
                runs.push({ event, req });
                const lastMsg = req.messages[req.messages.length - 1].content;
                const text = typeof lastMsg === 'string' ? lastMsg : String(lastMsg || '');
                promptsSeen.push(text);
                if (promptsSeen.length === 1) {
                    notifyStarted();
                    await runGate;
                    // Simulate loop that never consumed steers (finished before next step).
                    event.reply('stream-chunk', { content: '第一轮完成' });
                    event.reply('stream-end', { agentStatus: 'completed', finalText: '第一轮完成' });
                } else {
                    event.reply('stream-chunk', { content: '已处理追加：' + text.slice(0, 20) });
                    event.reply('stream-end', { agentStatus: 'completed', finalText: '已处理追加' });
                }
            }
        });
        await pairDirectly('owner-1');
        const mainRun = manager.handleOwnerText('原始任务', 'CTX-1');
        await startedPromise;
        await manager.handleOwnerText('追加一个检查', 'CTX-2');
        releaseRun();
        await mainRun;
        await flush(80);

        expect(promptsSeen.length).toBe(2);
        expect(promptsSeen[1]).toContain('追加一个检查');
        const allReplies = client.sent.map(s => s.text).join('\n');
        expect(allReplies).toContain('现在自动接着处理');
        expect(manager.activeRun).toBeNull();
    });

    test('desktop-initiated run on the WeChat chat receives WeChat steers and /stop stops it', async () => {
        const loopMod = require('../../src/js/main/agent/loop');
        await pairDirectly('owner-1');
        // Ensure target chat exists
        const chat = manager._getTargetChat({ allowCreate: true });
        const ac = new AbortController();
        expect(loopMod.acquireChatController(chat.id, ac)).toBe(true);
        try {
            await manager.handleOwnerText('从手机插一句补充', 'CTX-D1');
            expect(runs.length).toBe(0); // did NOT start a parallel run
            const texts1 = client.sent.map(s => s.text).join('\n');
            expect(texts1).toContain('插话已收到');
            expect(texts1).toContain('电脑端发起的任务');
            expect(loopMod.peekChatSteer(chat.id)).toEqual(['从手机插一句补充']);

            await manager.handleOwnerText('/stop', 'CTX-D2');
            expect(ac.signal.aborted).toBe(true);
            expect(loopMod.peekChatSteer(chat.id)).toEqual([]); // cleared on stop
            expect(client.sent.map(s => s.text).join('\n')).toContain('已发送停止指令');
        } finally {
            loopMod.releaseChatController(chat.id, ac);
            loopMod.clearChatSteer(chat.id);
        }
    });

    test('auto follow-up waits until activeChatControllers lock is released', async () => {
        const realLoop = require('../../src/js/main/agent/loop');
        manager.shutdownSync();
        let activeChecks = 0;
        let firstDone = false;
        let notifyStarted;
        const startedPromise = new Promise(r => { notifyStarted = r; });
        let releaseRun;
        const gate = new Promise(r => { releaseRun = r; });
        buildManager({
            runAgentFn: async (event) => {
                if (runs.length === 0) {
                    runs.push(1);
                    notifyStarted();
                    await gate;
                    event.reply('stream-end', { agentStatus: 'completed', finalText: 'first done' });
                    firstDone = true; // runs synchronously before donePromise continuation
                } else {
                    runs.push(2);
                    event.reply('stream-end', { agentStatus: 'completed', finalText: 'follow done' });
                }
            }
        });
        manager.deps.loopModule = {
            ...realLoop,
            isChatControllerActive: (chatId) => {
                if (!firstDone) return false;
                activeChecks++;
                return activeChecks < 4; // lock still held for first 3 checks after stream-end
            }
        };
        await pairDirectly('owner-1');
        const p = manager.handleOwnerText('原始', 'CTX-1');
        await startedPromise;
        await manager.handleOwnerText('迟到插话', 'CTX-2');
        releaseRun();
        await p;
        await flush(80);
        expect(runs).toEqual([1, 2]); // follow-up ran once after lock released
        expect(activeChecks).toBeGreaterThanOrEqual(4);
        expect(client.sent.map(s => s.text).join('\n')).not.toContain('同一对话已有运行中');
    });
});
