// Real Electron E2E: web_browse renders a JS boot-screen page (like PocketBay's 0%
// shell) via built-in offscreen BrowserWindow, performs fill+click actions, and
// returns real rendered text + JPEG screenshot file (no base64 in JSON text).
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
const { app } = electron;

async function main() {
    await app.whenReady();
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-webbrowse-e2e-'));
    app.setPath('userData', path.join(baseDir, 'user-data'));

    const htmlPage = `<!doctype html><html><head><title>启动中</title></head><body>
        <div id="splash">Opening your app<br>You'll enter automatically when ready. No refresh needed.<br>0%</div>
        <script>
            setTimeout(function () {
                document.title = '语音实验室 - 已就绪';
                document.body.innerHTML = '<h1>语音实验室真实界面</h1><p>这是 JavaScript 渲染出来的正文内容。</p>' +
                    '<input id="nick" placeholder="输入昵称"><button id="start-btn">开始体验</button><div id="out">尚未开始</div>' +
                    '<a href="https://example.org/about">关于页面链接</a>';
                document.getElementById('start-btn').onclick = function () {
                    document.getElementById('out').textContent = '已开始体验：' + document.getElementById('nick').value;
                };
                var sh = document.createElement('div');
                document.body.appendChild(sh);
                sh.attachShadow({ mode: 'open' }).innerHTML = '<p>影子树内的验证说明文字</p>';
            }, 800);
        </script>
    </body></html>`;

    const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlPage);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/`;

    try {
        const { executeWebBrowse } = require('../../src/js/main/agent/tools/webBrowser');
        const { createWebBrowserTool } = require('../../src/js/main/agent/tools/webBrowser');
        const { createToolRegistry } = require('../../src/js/main/agent/tools/registry');
        const registry = createToolRegistry();
        assert.ok(registry.lookup('web_browse'), 'web_browse registered in builtin tool registry');
        assert.ok(require('../../src/js/main/agent/permissions').isReadonlyAllowedTool('web_browse'), 'web_browse allowed in readonly mode like fetch_url');

        // Simulate run_command shell sandbox failure scenario is bypassed: direct tool call with loopback allowed for local test
        const res = await executeWebBrowse({
            url,
            wait_ms: 1800,
            actions: [
                { type: 'fill_selector', selector: '#nick', value: '手机用户' },
                { type: 'click_text', text: '开始体验' }
            ],
            max_chars: 8000,
            screenshot: true
        }, { runId: 'e2e-webbrowse', settings: { allowPrivateNetworkFetch: true } });

        assert.equal(res.ok, true, 'web_browse ok: ' + JSON.stringify(res).slice(0, 200));
        assert.equal(res.title, '语音实验室 - 已就绪', 'JS boot screen replaced and title updated');
        assert.ok(res.text.includes('语音实验室真实界面'), 'rendered JS content present');
        assert.ok(res.text.includes('已开始体验：手机用户'), 'fill input + click_text action worked: ' + res.text);
        assert.ok(res.text.includes('影子树内的验证说明文字'), 'open shadow DOM text also extracted');
        assert.ok(!res.text.includes('Opening your app'), 'boot splash text gone after JS render');
        assert.ok(res.links.some(l => l.href.includes('example.org/about')), 'links extracted');
        assert.equal(res.actionsReport.every(a => a.ok), true, 'all actions succeeded: ' + JSON.stringify(res.actionsReport));
        assert.ok(res.screenshotFile && fs.existsSync(res.screenshotFile), 'screenshot saved to file: ' + res.screenshotFile);
        assert.ok(fs.statSync(res.screenshotFile).size > 1000, 'screenshot JPEG non-trivial size');
        assert.ok(res.screenshotDataUrl.startsWith('data:image/jpeg;base64,'), 'data url available for vision loop');
        assert.equal(JSON.stringify(res).includes('data:image'), false, 'base64 never leaks into JSON serialization');
        assert.ok(res.screenshotFile.startsWith(path.join(app.getPath('userData'), 'web-browse-shots')), 'screenshot stored inside userData');

        console.log(JSON.stringify({ ok: true, jsRendered: true, actionsWorked: true, screenshotSaved: true }));
        server.close();
        try { fs.rmSync(baseDir, { recursive: true, force: true }); } catch (_) {}
        app.exit(0);
    } catch (e) {
        console.error('WEB BROWSER E2E FAILED:', e);
        try { server.close(); } catch (_) {}
        app.exit(1);
    }
}
main().catch(e => { console.error(e); process.exit(1); });
