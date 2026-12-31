// Built-in browser tool (`web_browse`): opens a URL in LightPilot's OWN offscreen
// Electron Chromium window (runs in the main process as a Chromium renderer, NOT
// inside the restricted-token shell sandbox, so Chrome Mojo/Schannel sandbox
// failures of external `chrome --headless` via run_command do not apply).
// Executes JS (passes JS boot/splash screens), optionally performs a few bounded
// click/fill/wait actions, returns rendered innerText + links, and provides a JPEG
// screenshot that loop.js attaches inline for vision models (never in tool JSON).
'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const { validateFetchUrl, isBlockedAddress } = require('./web');

const ALLOWED_ACTION_TYPES = new Set(['click_selector', 'click_text', 'fill_selector', 'press_enter', 'wait']);
const MAX_ACTIONS = 6;

function clampInt(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.floor(n)));
}

function cleanStr(v, maxLen) {
    return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, maxLen);
}

function normalizeBrowseInput(rawArgs = {}) {
    const checked = validateFetchUrl(rawArgs.url);
    if (!checked.ok) return { ok: false, error: checked.error };
    const url = checked.url.toString();

    const waitMs = clampInt(rawArgs.wait_ms, 0, 12000, 3500);
    const maxChars = clampInt(rawArgs.max_chars, 500, 20000, 12000);
    const screenshot = rawArgs.screenshot !== false;
    const rawActions = Array.isArray(rawArgs.actions)
        ? rawArgs.actions.filter(a => a && typeof a === 'object' && ALLOWED_ACTION_TYPES.has(String(a.type || ''))).slice(0, MAX_ACTIONS)
        : [];
    const actions = [];
    for (const a of rawActions) {
        if (!a || typeof a !== 'object' || !ALLOWED_ACTION_TYPES.has(String(a.type || ''))) continue;
        const type = String(a.type);
        const item = { type };
        if (a.selector != null) item.selector = cleanStr(a.selector, 300);
        if (a.text != null) item.text = cleanStr(a.text, 120);
        if (a.value != null) item.value = cleanStr(a.value, 1000);
        if (type === 'wait') item.ms = clampInt(a.ms, 100, 6000, 1500);
        actions.push(item);
    }
    return {
        ok: true,
        args: { url, wait_ms: waitMs, max_chars: maxChars, screenshot, actions },
        target: { url }
    };
}

function isLiteralBlockedHost(urlObj, allowPrivate) {
    if (allowPrivate) return false;
    const host = String(urlObj.hostname || '').replace(/^\[|\]$/g, '');
    return net.isIP(host) !== 0 && isBlockedAddress(host);
}

function checkNavAllowed(targetUrl, allowPrivate) {
    const v = validateFetchUrl(targetUrl);
    if (!v.ok) return false;
    return !isLiteralBlockedHost(v.url, allowPrivate);
}

// JS executed inside the page to extract visible rendered text & links.
function buildExtractScript(maxChars) {
    return `(function () {
        function collectWithShadow(node) {
            if (!node) return '';
            if (node.nodeType === 3) return node.nodeValue || '';
            var out = [];
            if (node.shadowRoot) out.push(collectWithShadow(node.shadowRoot));
            var kids = node.childNodes || [];
            for (var i = 0; i < kids.length; i++) {
                var k = kids[i];
                if (k.nodeType === 1 && /^(SCRIPT|STYLE|NOSCRIPT)$/.test(k.tagName)) continue;
                out.push(collectWithShadow(k));
            }
            return out.join(' ');
        }
        var raw = collectWithShadow(document.body);
        var iframes = [];
        try {
            var frames = document.querySelectorAll('iframe');
            for (var f = 0; f < frames.length && f < 10; f++) {
                var src = String(frames[f].src || '').slice(0, 500);
                iframes.push({ src: src, title: String(frames[f].title || '').slice(0, 120) });
                try {
                    if (frames[f].contentDocument && frames[f].contentDocument.body) {
                        raw += '\\n' + collectWithShadow(frames[f].contentDocument.body);
                    }
                } catch (ce) {}
            }
        } catch (e0) {}
        raw = String(raw || '').replace(/\\u00a0/g, ' ').replace(/\\s+/g, ' ').trim();
        var total = raw.length;
        var links = [];
        try {
            var anchors = document.querySelectorAll('a[href]');
            for (var i = 0; i < anchors.length && links.length < 30; i++) {
                var a = anchors[i];
                var href = a.href || '';
                if (href.indexOf('http://') !== 0 && href.indexOf('https://') !== 0) continue;
                links.push({ text: String(a.innerText || '').trim().slice(0, 100), href: href.slice(0, 500) });
            }
        } catch (e) {}
        var looksLikeBoot = false;
        if (total < 600 && /(Opening your app|You'll enter automatically|please wait|loading\\.\\.\\.|加载中|正在启动)/i.test(raw)) looksLikeBoot = true;
        return {
            title: String(document.title || '').slice(0, 200),
            finalUrl: String(location.href || '').slice(0, 1000),
            text: raw.slice(0, ${maxChars}),
            totalChars: total,
            textTruncated: total > ${maxChars},
            links: links,
            iframes: iframes,
            looksLikeBootScreen: looksLikeBoot
        };
    })()`;
}

// JS executed inside the page to perform one click/fill action.
function buildActionScript(action) {
    const safe = JSON.stringify({
        type: action.type || '',
        selector: action.selector || '',
        text: action.text || '',
        value: action.value || ''
    });
    return `(function (cfg) {
        function norm(s) { return String(s || '').replace(/\\s+/g, ' ').trim(); }
        try {
            if (cfg.type === 'click_selector') {
                if (!cfg.selector) return { ok: false, detail: '缺少 selector' };
                var el = document.querySelector(cfg.selector);
                if (!el) return { ok: false, detail: '未找到选择器对应元素: ' + cfg.selector };
                el.scrollIntoView({ block: 'center' });
                el.click();
                return { ok: true, detail: '已点击选择器元素: ' + cfg.selector };
            }
            if (cfg.type === 'click_text') {
                var target = cfg.text.trim();
                if (!target) return { ok: false, detail: '缺少 text 按钮文字' };
                var candidates = Array.prototype.slice.call(document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"], summary'));
                var exact = candidates.filter(function (e) {
                    var t = norm(e.innerText || e.value || e.getAttribute('aria-label') || '');
                    return t === target;
                });
                var partial = candidates.filter(function (e) {
                    var t = norm(e.innerText || e.value || e.getAttribute('aria-label') || '');
                    return t.indexOf(target) !== -1;
                });
                var hit = exact[0] || partial[0] || null;
                if (!hit) return { ok: false, detail: '未找到文字包含「' + target + '」的可点击按钮或链接' };
                hit.scrollIntoView({ block: 'center' });
                hit.click();
                return { ok: true, detail: '已点击「' + norm(hit.innerText || hit.value || target).slice(0, 60) + '」' };
            }
            if (cfg.type === 'fill_selector') {
                if (!cfg.selector) return { ok: false, detail: '缺少 selector' };
                var input = document.querySelector(cfg.selector);
                if (!input) return { ok: false, detail: '未找到输入框选择器: ' + cfg.selector };
                input.focus();
                try {
                    var proto = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
                    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
                    if (desc && desc.set) desc.set.call(input, cfg.value); else input.value = cfg.value;
                } catch (e2) { input.value = cfg.value; }
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                return { ok: true, detail: '已向 ' + cfg.selector + ' 填入内容' };
            }
        } catch (e) {
            return { ok: false, detail: '动作执行异常: ' + String(e && e.message || e).slice(0, 160) };
        }
        return { ok: false, detail: '不支持的动作类型' };
    })(${safe})`;
}

function interruptibleSleep(ms, signal) {
    return new Promise(resolve => {
        if (!ms || ms <= 0 || (signal && signal.aborted)) return resolve();
        const end = Date.now() + ms;
        const tick = () => {
            if ((signal && signal.aborted) || Date.now() >= end) return resolve();
            setTimeout(tick, Math.min(150, Math.max(20, end - Date.now())));
        };
        tick();
    });
}

function loadUrlInWindow(win, targetUrl, timeoutMs, signal) {
    return new Promise(resolve => {
        const wc = win.webContents;
        let done = false;
        const finish = info => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try { wc.removeListener('did-finish-load', onFinish); } catch (_) {}
            try { wc.removeListener('did-fail-load', onFail); } catch (_) {}
            if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
            resolve(info);
        };
        const onFinish = () => finish({ loaded: true });
        const onFail = (_e, code, desc, validatedUrl, isMainFrame) => {
            // -3 = ERR_ABORTED (common for JS/redirect sub-navigation); only treat main-frame non-abort as failure
            if (isMainFrame && code !== -3) finish({ loaded: false, error: String(desc || '加载失败') + ' (' + code + ')' });
        };
        const onAbort = () => finish({ loaded: false, aborted: true });
        const timer = setTimeout(() => finish({ loaded: false, error: '页面加载超时（返回当前已渲染内容）' }), timeoutMs);
        try {
            wc.on('did-finish-load', onFinish);
            wc.on('did-fail-load', onFail);
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            const p = wc.loadURL(targetUrl);
            if (p && typeof p.catch === 'function') p.catch(err => finish({ loaded: false, error: String(err && err.message || err) }));
        } catch (err) {
            finish({ loaded: false, error: String(err && err.message || err) });
        }
    });
}

async function executeWebBrowse(args, ctx = {}, deps = {}) {
    const normalized = normalizeBrowseInput(args);
    if (!normalized.ok) return { ok: false, error: normalized.error };
    const opts = normalized.args;
    const allowPrivate = !!(ctx.settings && ctx.settings.allowPrivateNetworkFetch === true);
    if (!checkNavAllowed(opts.url, allowPrivate)) {
        return { ok: false, error: { code: 'blocked_address', message: 'URL 协议或目标地址不被允许（仅限 http/https，且非公网受限地址）' } };
    }

    const electron = deps.electron || require('electron');
    const BrowserWindowCtor = deps.BrowserWindow || (electron && electron.BrowserWindow);
    if (!BrowserWindowCtor) return { ok: false, error: { code: 'browser_unavailable', message: '当前环境没有可用的内置浏览器窗口' } };

    const partition = 'web-browse-' + String(ctx.runId || 'run').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) + '-' + Date.now();
    let win = null;
    let lastStatus = null;
    try {
        win = new BrowserWindowCtor({
            show: false,
            width: 1280,
            height: 860,
            webPreferences: {
                partition,
                offscreen: true,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true,
                allowRunningInsecureContent: false,
                javascript: true,
                backgroundThrottling: false
            }
        });
        const wc = win.webContents;
        // Mark internal browser windows so the main-window session-boundary hook
        // in ipc.js does not treat our loadURL() as an app reload/navigation and
        // abort the very Agent run that invoked web_browse.
        if (wc) wc.__webBrowseWindow = true;
        const ses = wc.session;
        if (ses) {
            try { ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false)); } catch (_) {}
            try { if (typeof ses.setPermissionCheckHandler === 'function') ses.setPermissionCheckHandler(() => false); } catch (_) {}
            try { ses.on('will-download', event => { event.preventDefault(); }); } catch (_) {}
        }
        if (typeof wc.setWindowOpenHandler === 'function') wc.setWindowOpenHandler(() => ({ action: 'deny' }));
        if (typeof wc.on === 'function') {
            wc.on('did-navigate', (_e, _navUrl, httpResponseCode) => { if (httpResponseCode) lastStatus = httpResponseCode; });
            wc.on('will-navigate', (e, navUrl) => { if (!checkNavAllowed(navUrl, allowPrivate)) e.preventDefault(); });
            wc.on('will-redirect', (e, navUrl) => { if (!checkNavAllowed(navUrl, allowPrivate)) e.preventDefault(); });
            wc.on('certificate-error', (event, _url, _error, _cert, cb) => { event.preventDefault(); cb(false); });
        }

        const firstLoad = await loadUrlInWindow(win, opts.url, 20000, ctx.signal);
        if (ctx.signal && ctx.signal.aborted) return { ok: false, status: 'cancelled', error: { code: 'cancelled', message: '已取消浏览' } };

        await interruptibleSleep(opts.wait_ms, ctx.signal);
        const actionsReport = [];
        for (const action of opts.actions) {
            if (ctx.signal && ctx.signal.aborted) break;
            try {
                if (action.type === 'wait') {
                    await interruptibleSleep(action.ms, ctx.signal);
                    actionsReport.push({ type: 'wait', ok: true, detail: '已等待 ' + action.ms + 'ms' });
                } else if (action.type === 'press_enter') {
                    if (action.selector) {
                        await wc.executeJavaScript(`(function(){var el=document.querySelector(${JSON.stringify(action.selector)});if(el){el.focus();return true;}return false;})()`, true).catch(() => false);
                    }
                    if (typeof wc.sendInputEvent === 'function') {
                        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
                        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
                    } else {
                        await wc.executeJavaScript(`document.activeElement && document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',keyCode:13,which:13,bubbles:true}))`, true).catch(() => {});
                    }
                    await interruptibleSleep(1200, ctx.signal);
                    actionsReport.push({ type: 'press_enter', ok: true, detail: '已按下回车键' });
                } else {
                    const r = await wc.executeJavaScript(buildActionScript(action), true);
                    actionsReport.push({ type: action.type, ok: !!(r && r.ok), detail: String(r && r.detail || '').slice(0, 200) });
                    await interruptibleSleep(1000, ctx.signal);
                }
            } catch (err) {
                actionsReport.push({ type: action.type, ok: false, detail: String(err && err.message || err).slice(0, 160) });
            }
        }

        const info = await wc.executeJavaScript(buildExtractScript(opts.max_chars), true);
        let screenshotFile = null;
        let screenshotDataUrl = '';
        if (opts.screenshot && !(ctx.signal && ctx.signal.aborted) && typeof wc.capturePage === 'function') {
            try {
                const nativeImg = await wc.capturePage();
                const jpg = nativeImg && typeof nativeImg.toJPEG === 'function' ? nativeImg.toJPEG(72) : null;
                if (jpg && jpg.length) {
                    try {
                        const electronApp = electron.app;
                        const baseDir = electronApp && typeof electronApp.getPath === 'function' ? electronApp.getPath('userData') : (deps.shotsDir || path.join(require('os').tmpdir(), 'lightpilot-web-shots'));
                        const shotsDir = path.join(baseDir, 'web-browse-shots');
                        fs.mkdirSync(shotsDir, { recursive: true });
                        const fname = 'web-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 7) + '.jpg';
                        screenshotFile = path.join(shotsDir, fname);
                        fs.writeFileSync(screenshotFile, jpg);
                    } catch (_) { screenshotFile = null; }
                    screenshotDataUrl = 'data:image/jpeg;base64,' + jpg.toString('base64');
                }
            } catch (_) { /* screenshot optional; text still returned */ }
        }

        const result = {
            ok: true,
            url: opts.url,
            finalUrl: info.finalUrl || opts.url,
            status: lastStatus || (firstLoad && firstLoad.loaded ? 200 : null),
            title: info.title || '',
            text: info.text || '',
            totalChars: info.totalChars || 0,
            textTruncated: !!info.textTruncated,
            links: Array.isArray(info.links) ? info.links : [],
            iframes: Array.isArray(info.iframes) ? info.iframes : [],
            loadNote: firstLoad && firstLoad.loaded ? '' : (firstLoad && firstLoad.error ? firstLoad.error : ''),
            bootScreenHint: info.looksLikeBootScreen ? '页面当前仍像启动加载页（内容少于 600 字）；可加大 wait_ms（如 8000）重试或结合截图观察' : undefined,
            ...(actionsReport.length ? { actionsReport } : {}),
            screenshotFile,
            screenshotIncluded: !!screenshotDataUrl,
            note: '返回的是已执行 JS 后的可见文本与链接；若你具备视觉能力且收到网页截图图片，请以截图与正文结合判断页面内容。'
        };
        // Non-enumerable so JSON.stringify (run JSONL, model JSON text, previews) NEVER embeds base64.
        if (screenshotDataUrl) Object.defineProperty(result, 'screenshotDataUrl', { value: screenshotDataUrl, enumerable: false });
        return result;
    } catch (err) {
        return { ok: false, error: { code: 'web_browse_failed', message: String(err && err.message || err).slice(0, 300) } };
    } finally {
        try {
            if (win && !(typeof win.isDestroyed === 'function' && win.isDestroyed()) && typeof win.destroy === 'function') win.destroy();
        } catch (_) {}
    }
}

function createWebBrowserTool() {
    return {
        name: 'web_browse',
        title: '浏览器打开网页',
        description: '用内置 Chromium 浏览器真实打开网页并执行 JavaScript（能穿过 Loading/0% 启动加载页与 SPA 页面），返回渲染后的可见正文、最终网址、链接列表，并自动截取网页画面供视觉模型直接查看。支持可选的少量交互动作 actions（click_text 按按钮/链接文字点击、click_selector 按选择器点击、fill_selector 输入框填值、press_enter 回车、wait 等待）。需要打开网页查看真实内容、静态抓取只拿到加载外壳、或需要在网页里简单点击输入时优先使用本工具，不要用 run_command 去跑 curl 或外部无头 Chrome。',
        permission: 'auto',
        risk: 'network',
        mutating: false,
        source: 'builtin',
        parameters: {
            type: 'object',
            required: ['url'],
            properties: {
                url: { type: 'string', description: '要打开的 http/https 网址' },
                wait_ms: { type: 'number', description: '页面加载完成后额外等待毫秒数，默认 3500（给 JS 启动/跳转留时间），范围 0–12000' },
                actions: {
                    type: 'array',
                    description: '可选：页面加载后按顺序执行的动作（最多 6 个）。每项形如 {"type":"click_text","text":"按钮文字"} 或 {"type":"fill_selector","selector":"#q","value":"关键词"} 或 {"type":"press_enter"} 或 {"type":"wait","ms":2000}',
                    items: {
                        type: 'object',
                        properties: {
                            type: { type: 'string', enum: ['click_selector', 'click_text', 'fill_selector', 'press_enter', 'wait'] },
                            selector: { type: 'string', description: 'CSS 选择器（click_selector / fill_selector 必填）' },
                            text: { type: 'string', description: '按钮或链接可见文字（click_text 必填）' },
                            value: { type: 'string', description: '要填入的文本（fill_selector 必填）' },
                            ms: { type: 'number', description: 'wait 动作的等待毫秒数' }
                        },
                        required: ['type']
                    }
                },
                max_chars: { type: 'number', description: '返回正文最大字符数，默认 12000，范围 500–20000' },
                screenshot: { type: 'boolean', description: '是否截取网页画面（默认 true）' }
            }
        },
        prepare(args) { return normalizeBrowseInput(args); },
        execute(preparedArgs, ctx) { return executeWebBrowse(preparedArgs, ctx); }
    };
}

module.exports = {
    createWebBrowserTool,
    normalizeBrowseInput,
    buildExtractScript,
    buildActionScript,
    executeWebBrowse,
    ALLOWED_ACTION_TYPES
};
