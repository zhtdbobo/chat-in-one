'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const {
    stageLocalPathAttachments, guessLocalFileMime, iconForLocalItem
} = (() => {
    const main = require('../../src/js/main/agent/localAttachments');
    const chips = require('../../src/js/localPathChips');
    return { stageLocalPathAttachments: main.stageLocalPathAttachments, guessLocalFileMime: chips.guessLocalFileMime, iconForLocalItem: chips.iconForLocalItem };
})();

describe('local attachment staging into workspace', () => {
    let tmpRoot, wsDir;
    beforeEach(() => {
        tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-stage-src-'));
        wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-stage-ws-'));
    });
    afterEach(() => {
        for (const d of [tmpRoot, wsDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} }
    });

    test('copies local image/file paths into workspace attachments/, returns inline image data + relative localPath, never writes 本地路径 prompt text', () => {
        const imgA = path.join(tmpRoot, 'a.png');
        const imgB = path.join(tmpRoot, 'b.jpg');
        const txt = path.join(tmpRoot, 'note.txt');
        const zip = path.join(tmpRoot, 'pack.zip');
        const secret = path.join(tmpRoot, '.env');
        fs.writeFileSync(imgA, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
        fs.writeFileSync(imgB, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 4, 5]));
        fs.writeFileSync(txt, 'hello 附件', 'utf8');
        fs.writeFileSync(zip, Buffer.from('PK\x03\x04', 'binary'));
        fs.writeFileSync(secret, 'API_KEY=secret', 'utf8');

        const res = stageLocalPathAttachments({ workspacePath: wsDir, paths: [imgA, imgB, txt, zip, secret, path.join(tmpRoot, 'missing.png'), path.join(tmpRoot)] });
        expect(res.ok).toBe(true);
        const okItems = res.items.filter(i => i.ok);
        const files = okItems.filter(i => !i.isDirectory);
        expect(files).toHaveLength(4);

        for (const f of files) {
            expect(f.localPath).toMatch(/^attachments\//);
            expect(fs.existsSync(path.join(wsDir, f.localPath))).toBe(true);
        }
        const imgItems = files.filter(f => f.isImage);
        expect(imgItems).toHaveLength(2);
        for (const im of imgItems) {
            expect(im.type).toMatch(/^image\//);
            expect(im.data).toMatch(/^data:image\/(png|jpeg);base64,/);
        }
        expect(files.find(f => f.name === 'pack.zip').data).toBeUndefined();
        expect(files.find(f => f.name === 'note.txt').data).toMatch(/^data:text\/plain;base64,/);

        // Sensitive .env rejected and NOT copied into workspace
        const secretItem = res.items.find(i => i.name === '.env');
        expect(secretItem.ok).toBe(false);
        expect(fs.existsSync(path.join(wsDir, 'attachments', '.env'))).toBe(false);
        const dirItem = okItems.find(i => i.isDirectory);
        expect(dirItem.path).toBe(tmpRoot);
        expect(dirItem.copied).toBe(false);
        expect(res.items.some(i => !i.ok && i.reason && i.name.includes('missing'))).toBe(true);
    });

    test('same filename different content never overwrites existing file; identical content reuses destination', () => {
        const sub1 = path.join(tmpRoot, 's1'); fs.mkdirSync(sub1);
        const sub2 = path.join(tmpRoot, 's2'); fs.mkdirSync(sub2);
        const f1 = path.join(sub1, 'pic.png');
        const f2 = path.join(sub2, 'pic.png');
        fs.writeFileSync(f1, Buffer.from('first-bytes'));
        fs.writeFileSync(f2, Buffer.from('second-bytes-longer'));

        const r1 = stageLocalPathAttachments({ workspacePath: wsDir, paths: [f1, f2, f1] });
        const paths = r1.items.filter(i => i.ok).map(i => i.localPath);
        expect(new Set(paths).size).toBe(2); // identical f1 reused, f2 got a new name
        expect(fs.readFileSync(path.join(wsDir, paths[0]), 'utf8')).toBe('first-bytes');
        expect(fs.readFileSync(path.join(wsDir, paths[1]), 'utf8')).toBe('second-bytes-longer');
    });

    test('module-level mime & icon helpers', () => {
        expect(guessLocalFileMime({ name: 'a.JPG', type: '' })).toBe('image/jpeg');
        expect(guessLocalFileMime({ name: 'b.bin', type: 'application/zip' })).toBe('application/zip');
        expect(iconForLocalItem({ ext: '.jpg' }).icon).toBe('ph-image');
    });
});

describe('renderer model messages and bubble layout for staged local attachments', () => {
    function makeElement(tag = 'div') {
        const el = {
            tagName: String(tag).toUpperCase(), className: '', style: {}, dataset: {}, children: [],
            _html: '', _attrs: {}, textContent: '', value: '',
            set innerHTML(v) { this._html = String(v); },
            get innerHTML() { return this._html; },
            appendChild(c) { this.children.push(c); return c; },
            append(...cs) { this.children.push(...cs); },
            setAttribute(k, v) { this._attrs[k] = String(v); },
            getAttribute(k) { return this._attrs[k] ?? null; },
            addEventListener() {}, removeEventListener() {}, focus() {},
            querySelector(sel) {
                if (sel === '.copy-btn') return { addEventListener() {} };
                if (sel === '.message-content') return { appendChild() {}, dataset: {} };
                if (sel === '.long-content-slot' || sel === '.long-reasoning-slot') return null;
                return null;
            },
            querySelectorAll() { return []; }
        };
        return el;
    }

    function loadRenderer({ vision = true, pathChips = [], stagedResult = null } = {}) {
        const pngData = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64');
        const attachItems = [
            makeElement(), makeElement()
        ].map((el, i) => ({
            ...el, dataset: { fileName: `chip${i}.png`, fileType: 'image/png', fileSize: '12', fileData: pngData }
        }));
        const attachmentsList = { querySelectorAll: () => attachItems, innerHTML: '', children: [] };
        const stageCalls = [];
        const windowObj = {
            api: {
                sendMessageStream: jest.fn(), saveChats: jest.fn(),
                stageLocalPathAttachments: jest.fn(payload => { stageCalls.push(payload); return Promise.resolve(stagedResult); })
            }
        };
        const state = {
            settings: { providers: [{ id: 'p1', endpoint: 'https://test.invalid/v1', apiKey: 'k', allModels: JSON.stringify([{ id: 'm1', capabilities: { vision } }]) }], mcpServers: [] },
            chats: [{ id: 'c1', title: '新对话', model: 'p1|m1', workspaceId: 'ws-1', messages: [] }],
            currentChatId: 'c1', activeRequests: {}, isStreaming: false, isCompressing: false,
            agentWorkspaces: [{ id: 'ws-1', name: 'ws', path: '/tmp/ws' }]
        };
        const messageInput = { value: '这两个的区别是什么', style: {} };
        const elements = {
            'attachments-list': attachmentsList,
            'attachments-preview': { style: {} },
            'welcome-screen': { style: {} },
            'companions-panel': { style: {} }
        };
        const doc = {
            getElementById: id => elements[id] || null,
            querySelector: () => null, querySelectorAll: () => [],
            createElement: tag => makeElement(tag),
            body: makeElement('body'), documentElement: makeElement('html'),
            addEventListener() {}, removeEventListener() {}
        };
        const ctx = vm.createContext({
            state, window: windowObj, document: doc, console,
            TextEncoder, TextDecoder, Uint8Array, atob: d => Buffer.from(d, 'base64').toString('binary'),
            setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
            messageInput, sendBtn: { style: {} }, stopBtn: { style: {} },
            messagesList: { appendChild() {} }, messageContainer: { appendChild() {}, style: {} },
            welcomeScreen: { style: {} }, currentChatTitle: { textContent: '' },
            showNotification: jest.fn(), alert: jest.fn(), requestAnimationFrame: () => {},
            renderMarkdownSafe: s => '<p>' + String(s) + '</p>',
            escapeHtml: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
            countMessageWords: s => String(s || '').length,
            createLongTextView: t => ({ element: makeElement('div') }),
            getAllCompanions: () => [], getModelParameterInfo: () => ({}),
            getConversationModelMetadata: () => ({ capabilities: { vision } }),
            getModelCapabilityInfo: () => ({}),
            detectModelCapabilities: () => ({ vision }),
            validateModelParameterOverrides: () => {},
            getConversationNumericOverrides: () => ({}),
            getConversationReasoningEffort: () => undefined,
            saveChats: () => {}, renderChatList() {}, renderMessages() {}, renderCompanionsList() {},
            beginChatRequests() {}, finishChatRequest() {}, updateRequestControls() {},
            generateId: (() => { let n = 0; return () => 'req-' + (++n); })(),
            Agent: {
                getWorkspace: () => ({ id: 'ws-1', name: 'ws', path: '/tmp/ws' }),
                buildRequestFields: () => ({}), getChatBackend: () => 'builtin'
            },
            getLocalPathChips: () => pathChips.map(p => ({ path: p })),
            clearLocalPathChips: jest.fn()
        });
        ctx.isChatBusy = () => false; ctx.isCurrentChatBusy = () => false;
        for (const f of ['longText.js', 'messageFormatConverter.js', 'requests.js', 'chat.js']) {
            // Provide minimal parameter helpers before chat.js loads.
            if (f === 'requests.js') {
                ctx.getModelParameterInfo = () => ({ contextWindowTokens: 32768 });
            }
            vm.runInContext(fs.readFileSync(path.join(__dirname, '../../src/js', f), 'utf8'), ctx, { filename: f });
        }
        // Override DOM-heavy helpers in VM for deterministic unit assertions.
        vm.runInContext("renderMarkdownSafe = function(s) { return '<p>' + String(s) + '</p>'; }; generateTitleFromContent = function(m) { return (m.content || '附件消息').slice(0, 15); }; renderChatList = function() {}; saveChats = function() {}; scrollToBottom = function() {}; beginChatRequests = function() {}; updateRequestControls = function() {};", ctx);
        ctx.estimateConversationTokens = () => ({ estimatedTotal: 10, contextLimit: 32768 });
        ctx.getContextWindowTokensFromProvider = () => 32768;
        return { ctx, state, windowObj, messageInput, attachmentsList };
    }

    test('renderMessageItem puts attachments container BEFORE text markdown on the first line', () => {
        const { ctx } = loadRenderer();
        ctx.welcomeScreen = { style: {} };
        ctx.scrollToBottom = () => {};
        const pngData = 'data:image/png;base64,' + Buffer.from('img').toString('base64');
        const wrapper = ctx.renderMessageItem('user', { content: '这两个的区别是什么', attachments: [{ name: 'a.png', type: 'image/png', data: pngData, localPath: 'attachments/a.png' }] }, null);
        const html = wrapper.innerHTML;
        const attIdx = html.indexOf('attachments-container');
        const textIdx = html.indexOf('这两个的区别是什么');
        expect(attIdx).toBeGreaterThan(-1);
        expect(textIdx).toBeGreaterThan(-1);
        expect(attIdx).toBeLessThan(textIdx);
        expect(html).toContain('msg-attachment-image');
    });

    test('staged path chip images produce clean bubble text (no 本地路径 block), two attachments and vision image_url parts + workspace paths', async () => {
        const pngData = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64');
        const stagedResult = {
            ok: true,
            items: [
                { ok: true, isDirectory: false, name: 'a.png', type: 'image/png', size: 100, localPath: 'attachments/a.png', data: pngData, isImage: true },
                { ok: true, isDirectory: false, name: 'b.jpg', type: 'image/jpeg', size: 100, localPath: 'attachments/b.jpg', data: pngData, isImage: true }
            ]
        };
        const { ctx, state, windowObj } = loadRenderer({
            vision: true, pathChips: ['D:\\pics\\a.png', 'D:\\pics\\b.jpg'], stagedResult
        });
        // attachments-list empty in this case so only path chips drive attachments
        windowObj.document = null;
        // Override getElementById via document already in ctx: set attachments-list empty
        ctx.document.getElementById = id => id === 'attachments-list' ? { querySelectorAll: () => [], innerHTML: '', children: [] } : (id === 'attachments-preview' ? { style: {} } : (id === 'welcome-screen' ? { style: {} } : null));

        ctx.sendMessage();
        // Staging is async: nothing committed yet
        expect(windowObj.api.sendMessageStream).not.toHaveBeenCalled();
        await new Promise(r => setTimeout(r, 20));

        expect(windowObj.api.stageLocalPathAttachments).toHaveBeenCalledTimes(1);
        expect(windowObj.api.sendMessageStream).toHaveBeenCalledTimes(1);
        const committed = state.chats[0].messages[0].content;
        expect(committed.content).toBe('这两个的区别是什么');
        expect(committed.content).not.toContain('本地路径');
        expect(committed.attachments).toHaveLength(2);
        expect(committed.attachments[0].localPath).toBe('attachments/a.png');
        expect(state.chats[0].title).toBe('这两个的区别是什么');

        const reqMessages = windowObj.api.sendMessageStream.mock.calls[0][0].messages;
        const lastUser = reqMessages[reqMessages.length - 1];
        const imageParts = lastUser.content.filter(p => p.type === 'image_url');
        expect(imageParts).toHaveLength(2);
        expect(lastUser.content.some(p => p.type === 'text' && p.text.includes('attachments/a.png'))).toBe(true);
    });

    test('prepareMessagesForModel handles staged non-vision images and staged zip via workspace localPath without throwing', () => {
        const { ctx } = loadRenderer({ vision: false });
        const provider = { id: 'p1', endpoint: 'https://test.invalid/v1' };
        const msg = {
            role: 'user',
            content: {
                content: '看看',
                attachments: [
                    { name: 'a.png', type: 'image/png', data: 'data:image/png;base64,YWJj', localPath: 'attachments/a.png' },
                    { name: 'pack.zip', type: 'application/zip', localPath: 'attachments/pack.zip' }
                ]
            }
        };
        const out = ctx.prepareMessagesForModel([msg], provider, 'm1');
        expect(typeof out[0].content === 'string' || Array.isArray(out[0].content)).toBe(true);
        const flatText = JSON.stringify(out[0].content);
        expect(flatText).toContain('attachments/a.png');
        expect(flatText).toContain('attachments/pack.zip');
    });

    test('image and file upload inputs in index.html allow multiple selection', () => {
        const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
        expect(html).toMatch(/id="image-upload-input"[^>]*\bmultiple\b/);
        expect(html).toMatch(/id="file-upload-input"[^>]*\bmultiple\b/);
    });
});
