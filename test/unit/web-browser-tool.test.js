// Unit tests for webBrowser tool pure helpers and execute flow (with fake BrowserWindow).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const { normalizeBrowseInput, buildActionScript, createWebBrowserTool, executeWebBrowse } = require('../../src/js/main/agent/tools/webBrowser');

class FakeBrowserWindow {
    constructor(opts) {
        FakeBrowserWindow.instances.push(this);
        this.opts = opts;
        this.destroyed = false;
        this.handlers = {};
        this.jsCalls = [];
        const emitter = new EventEmitter();
        this.webContents = Object.assign(emitter, {
            session: {
                setPermissionRequestHandler: fn => { this.permHandler = fn; },
                setPermissionCheckHandler: fn => { this.permCheckHandler = fn; },
                on: (ev, fn) => { this.handlers['session:' + ev] = fn; }
            },
            setWindowOpenHandler: fn => { this.openHandler = fn; },
            loadURL: async () => {
                setTimeout(() => {
                    emitter.emit('did-navigate', {}, 'https://example.test/', 200);
                    emitter.emit('did-finish-load');
                }, 5);
            },
            executeJavaScript: async script => {
                this.jsCalls.push(script);
                if (script.includes('cfg.type')) {
                    return { ok: true, detail: '模拟点击/填入完成' };
                }
                return { title: '模拟渲染标题', finalUrl: 'https://example.test/rendered', text: '真实渲染后的内容 按钮A', totalChars: 14, textTruncated: false, links: [{ text: '链接1', href: 'https://example.test/a' }], looksLikeBootScreen: false };
            },
            capturePage: async () => ({ toJPEG: () => Buffer.from('fake-jpeg-bytes-123') }),
            sendInputEvent: ev => { this.lastInputEvent = ev; },
            getURL: () => 'https://example.test/rendered'
        });
    }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
}
FakeBrowserWindow.instances = [];

describe('webBrowser tool', () => {
    let tmpDir;
    beforeEach(() => { tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-tool-')); FakeBrowserWindow.instances = []; });
    afterEach(() => { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {} });

    test('definition metadata is builtin auto non-mutating and schema valid', () => {
        const def = createWebBrowserTool();
        expect(def).toMatchObject({ name: 'web_browse', permission: 'auto', source: 'builtin', mutating: false });
        expect(def.parameters.required).toEqual(['url']);
    });

    test('normalizeBrowseInput rejects non-http/credentials URLs and clamps actions/waits', () => {
        expect(normalizeBrowseInput({ url: 'javascript:alert(1)' }).ok).toBe(false);
        expect(normalizeBrowseInput({ url: 'https://u:p@example.com/' }).ok).toBe(false);
        const r = normalizeBrowseInput({
            url: 'https://example.com', wait_ms: 999999, max_chars: 10, screenshot: false,
            actions: [
                { type: 'unknown_thing' },
                { type: 'click_text', text: '确定' },
                ...Array.from({ length: 10 }, () => ({ type: 'wait', ms: 99999 }))
            ]
        });
        expect(r.ok).toBe(true);
        expect(r.args.wait_ms).toBe(12000);
        expect(r.args.max_chars).toBe(500);
        expect(r.args.screenshot).toBe(false);
        expect(r.args.actions.length).toBe(6);
        expect(r.args.actions[0]).toMatchObject({ type: 'click_text', text: '确定' });
        expect(r.args.actions.every(a => a.type !== 'unknown_thing' && (a.ms == null || a.ms <= 6000))).toBe(true);
    });

    test('buildActionScript safely embeds quotes without code injection', () => {
        const script = buildActionScript({ type: 'fill_selector', selector: '#x"]\nalert(1);//', value: "va'l\nue" });
        expect(() => new Function('return ' + script)).not.toThrow();
    });

    test('SSRF blocks literal loopback/private IP unless allowPrivateNetworkFetch enabled', async () => {
        const tool = createWebBrowserTool();
        const r1 = await executeWebBrowse({ url: 'http://127.0.0.1:8080/' }, { runId: 't1', settings: {} });
        expect(r1.ok).toBe(false);
        expect(r1.error.code).toBe('blocked_address');
        // With allowPrivateNetworkFetch true + injected fake window succeeds
        const r2 = await executeWebBrowse({ url: 'http://127.0.0.1:8080/', wait_ms: 0, screenshot: false }, { runId: 't2', settings: { allowPrivateNetworkFetch: true } }, { BrowserWindow: FakeBrowserWindow, electron: { app: { getPath: () => tmpDir } } });
        expect(r2.ok).toBe(true);
        expect(tool).toBeTruthy();
    });

    test('executeWebBrowse runs actions, extracts text, and keeps screenshotDataUrl non-enumerable', async () => {
        const r = await executeWebBrowse({
            url: 'https://example.test/',
            wait_ms: 0,
            actions: [{ type: 'click_text', text: '开始' }, { type: 'fill_selector', selector: '#a', value: 'hi' }, { type: 'press_enter' }, { type: 'wait', ms: 100 }]
        }, { runId: 't3', settings: {} }, { BrowserWindow: FakeBrowserWindow, electron: { app: { getPath: () => tmpDir } } });

        expect(r.ok).toBe(true);
        expect(r.title).toBe('模拟渲染标题');
        expect(r.finalUrl).toBe('https://example.test/rendered');
        expect(r.text).toContain('真实渲染后的内容');
        expect(r.actionsReport).toHaveLength(4);
        expect(r.screenshotFile && fs.existsSync(r.screenshotFile)).toBe(true);
        expect(r.screenshotIncluded).toBe(true);

        // Base64 must NOT appear in JSON.stringify / Object.keys
        expect(r.screenshotDataUrl).toMatch(/^data:image\/jpeg;base64,/);
        expect(Object.keys(r)).not.toContain('screenshotDataUrl');
        expect(JSON.stringify(r)).not.toContain('data:image/jpeg');
        expect(JSON.stringify(r).length).toBeLessThan(6000);

        // Security hardening wired on fake window
        const w = FakeBrowserWindow.instances[0];
        expect(w.webContents.__webBrowseWindow).toBe(true);
        expect(w.opts.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, offscreen: true });
        expect(w.openHandler()).toEqual({ action: 'deny' });
        let permitted = 'unset';
        w.permHandler(null, 'camera', v => { permitted = v; });
        expect(permitted).toBe(false);
        expect(w.destroyed).toBe(true); // cleaned up in finally
    });
});
