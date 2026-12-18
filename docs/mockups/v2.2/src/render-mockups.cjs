// Renders the v2.2 design mockups (todo list panel, approval polish,
// permission modes) to 1280x800 PNG files.
// Run from the project root with Electron (ELECTRON_RUN_AS_NODE must be unset):
//   npx electron docs/mockups/v2.2/src/render-mockups.cjs [sceneId ...]
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const here = __dirname;
const outDir = path.resolve(here, '..');
const htmlPath = path.join(here, 'mockup.html');

const SCENES = [
    {
        id: '01', file: '01-todo-panel-live.png',
        expects: ['待办清单', '共 5 项', '先读代码再改，最后跑测试验证。', '读取 src/login.js 了解现有登录校验', '补上密码为空的校验', '运行 npm test 验证修复', '更新登录接口文档', '整理变更说明'],
        selectors: ['.agent-todo-panel[open]', '.agent-todo-item[data-status="completed"]', '.agent-todo-item[data-status="in_progress"]', '.agent-todo-item[data-status="pending"]', '.agent-process[open]', '.agent-tool-card']
    },
    {
        id: '02', file: '02-todo-panel-history-collapsed.png',
        expects: ['执行过程', '运行记录', '已完成 · 2 步 · 3 次工具调用', '待办清单', '共 5 项', '已在 src/login.js 补上密码为空的校验'],
        selectors: ['.agent-answer', '.agent-process[open]', '.agent-todo-panel:not([open])', '.agent-run-record', '.agent-run-record:not([open])']
    },
    {
        id: '03', file: '03-approval-reason-command-actions.png',
        expects: ['将执行命令：npm test && npm run build', '为什么需要这一步：运行测试和构建，确认登录校验的修复没有回归', '动作摘要：', '运行测试', '执行构建', '此操作每次都会单独询问；不会记住为会话或永久授权。'],
        selectors: ['.agent-approval-reason[data-field="reason"]', '.agent-approval-command-actions[data-field="commandActions"]', '.agent-approval-feedback:not([open])', '.agent-approval-deny', '.agent-approval-allow']
    },
    {
        id: '04', file: '04-approval-deny-feedback.png',
        expects: ['为什么需要这一步：运行测试和构建，确认登录校验的修复没有回归', '拒绝并说明原因（可选）', '不要改测试文件，先看 src/auth/login.js'],
        selectors: ['.agent-approval-feedback[open]', 'textarea.agent-approval-feedback-input[data-field="feedback"]'],
        feedbackValue: '不要改测试文件，先看 src/auth/login.js'
    },
    {
        id: '05', file: '05-approval-reason-derived.png',
        expects: ['将修改 src/login.js 1 处（+2 −1 行）', '为什么需要这一步：编辑文件：src/login.js（根据工具与目标推断）', '变更预览', '新增 2 行 · 删除 1 行'],
        selectors: ['.agent-approval-reason[data-field="reason"]', '.agent-approval-preview[data-kind="diff"]', '.agent-diff-line.add', '.agent-diff-line.del'],
        theme: 'light'
    },
    {
        id: '06', file: '06-approval-mode-fullauto-mcp.png',
        expects: ['全自动 · 本会话 · 写文件/改文件/执行命令不再确认（非沙箱，可访问工作区外与网络，无回滚）', '切回标准', '将调用 Fake_MCP 的 echo', '为什么需要这一步：调用MCP · Fake_MCP/echo（根据工具与目标推断）', '全自动'],
        selectors: ['.agent-full-auto-banner:not([hidden])', '.agent-process-permission[data-permission-mode="full-auto"]', '.agent-approval-item[data-risk="mcp"]', '.agent-tool-card[data-status="awaiting_approval"]']
    },
    {
        id: '07', file: '07-approval-external-readonly.png',
        expects: ['Codex · 实验性 · 仅文本', '标准（外部引擎待验证）', '全自动（外部引擎不支持）', '外部引擎（Codex）审批：仅本次有效；其沙箱策略与自带 Agent 不同，部分操作可能不弹卡；不保证读取范围。', '为什么需要这一步：运行测试确认登录校验的修复没有回归'],
        selectors: ['#agent-backend-badge[data-backend="codex-cli"]', '#agent-permission-mode option[value="standard"][disabled]', '#agent-permission-mode option[value="full-auto"][disabled]', '.agent-approval-engine-badge[data-field="engineBadge"]', '.agent-approval-external-note[data-field="externalNote"]', '.agent-process-permission[data-permission-mode="readonly"]']
    },
    {
        id: '08', file: '08-external-incomplete-notice.png',
        expects: ['外部引擎审批请求信息不完整，已自动拒绝：command missing', '只读权限档下外部引擎请求了审批操作，已自动拒绝。', 'Codex · 运行中', '只读'],
        selectors: ['.agent-notice-warn[data-code="external_approval_incomplete"]', '.agent-notice-warn[data-code="external_approval_readonly_denied"]', '#agent-approval-modal[hidden]', '.agent-tool-card[data-source="external"]', '.agent-process-permission[data-permission-mode="readonly"]']
    },
    {
        id: '09', file: '09-todo-panel-collapsed-limit.png',
        expects: ['待办清单', '共 10 项，展开', '整理回归测试报告'],
        selectors: ['.agent-todo-panel:not([open])', '.agent-todo-panel[data-count="10"]', '.agent-todo-item[data-status="in_progress"]']
    }
];

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

app.whenReady().then(async () => {
    const wanted = process.argv.slice(2).filter(arg => /^\d\d$/.test(arg));
    const scenes = wanted.length ? SCENES.filter(scene => wanted.includes(scene.id)) : SCENES;
    const win = new BrowserWindow({
        width: 1280,
        height: 800,
        useContentSize: true,
        show: false,
        frame: false,
        backgroundColor: '#14151a',
        webPreferences: {
            backgroundThrottling: false,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });
    const problems = [];
    win.webContents.on('console-message', (event, ...args) => {
        const message = event.message ?? args[1];
        if (/ReferenceError|TypeError|SyntaxError|Failed to load|ERR_FILE_NOT_FOUND/i.test(String(message || ''))) {
            problems.push(String(message));
        }
    });

    let failed = false;
    try {
        for (const scene of scenes) {
            await win.loadFile(htmlPath, { query: { scene: scene.id } });
            await win.webContents.executeJavaScript('document.fonts.ready.then(() => true)');
            await delay(180);

            const checks = await win.webContents.executeJavaScript(`(() => {
                const scene = ${JSON.stringify(scene)};
                const root = document.querySelector('.mockup-scene:not([hidden])');
                const text = root ? (root.textContent || '') : '';
                const missing = (scene.expects || []).filter(value => !text.includes(value));
                const missingSelectors = (scene.selectors || []).filter(sel => {
                    try { return !root.querySelector(sel); } catch (_) { return true; }
                });
                const badText = /undefined|NaN|\\[object Object\\]/.test(text);
                const feedback = root.querySelector('textarea.agent-approval-feedback-input');
                const feedbackValue = feedback ? feedback.value : null;
                const overflow = [];
                const boxes = {};
                const measure = (name, sel) => {
                    const el = root.querySelector(sel);
                    if (!el) return;
                    const rect = el.getBoundingClientRect();
                    boxes[name] = {
                        x: Math.round(rect.x), y: Math.round(rect.y),
                        w: Math.round(rect.width), h: Math.round(rect.height),
                        clientW: el.clientWidth, scrollW: el.scrollWidth,
                        clientH: el.clientHeight, scrollH: el.scrollHeight,
                        scrollTop: el.scrollTop
                    };
                    if (el.scrollWidth > el.clientWidth + 1) overflow.push(name + ' horizontal ' + el.scrollWidth + '>' + el.clientWidth);
                    if (rect.right > window.innerWidth + 1 || rect.left < -1) overflow.push(name + ' x out of viewport ' + Math.round(rect.left) + '..' + Math.round(rect.right));
                };
                measure('messageContainer', '.message-container');
                measure('chatList', '#chat-list');
                measure('approvalPanel', '.agent-approval-panel');
                measure('approvalBody', '.agent-approval-body');
                measure('approvalItem', '.agent-approval-item');
                measure('todoPanel', '.agent-todo-panel');
                measure('process', '.agent-process');
                measure('inputArea', '#input-area');
                measure('header', '.chat-header');
                return {
                    scene: root && root.dataset.scene,
                    theme: document.body.className,
                    viewport: [window.innerWidth, window.innerHeight],
                    dpr: window.devicePixelRatio,
                    fonts: document.fonts.status,
                    missing,
                    missingSelectors,
                    badText,
                    feedbackValue,
                    overflow,
                    boxes
                };
            })()`);

            if (checks.missing.length) { failed = true; console.error(`[${scene.id}] missing text: ${JSON.stringify(checks.missing)}`); }
            if (checks.missingSelectors.length) { failed = true; console.error(`[${scene.id}] missing selectors: ${JSON.stringify(checks.missingSelectors)}`); }
            if (checks.badText) { failed = true; console.error(`[${scene.id}] placeholder text (undefined/NaN/[object Object]) found`); }
            if (checks.overflow.length) { failed = true; console.error(`[${scene.id}] overflow: ${JSON.stringify(checks.overflow)}`); }
            if (checks.feedbackValue !== null && scene.feedbackValue != null && checks.feedbackValue !== scene.feedbackValue) {
                failed = true; console.error(`[${scene.id}] feedback value mismatch: ${JSON.stringify(checks.feedbackValue)}`);
            }

            const image = await win.webContents.capturePage();
            const size = image.getSize();
            if (size.width !== 1280 || size.height !== 800) {
                failed = true;
                console.error(`[${scene.id}] unexpected capture size ${size.width}x${size.height}`);
            }
            const target = path.join(outDir, scene.file);
            fs.writeFileSync(target, image.toPNG());
            const bytes = fs.statSync(target).size;
            console.log(JSON.stringify({ scene: scene.id, file: target, bytes, size: [size.width, size.height], checks }));
        }
    } catch (error) {
        failed = true;
        console.error(error && error.stack ? error.stack : String(error));
    } finally {
        if (problems.length) {
            failed = true;
            console.error('Renderer problems: ' + JSON.stringify(problems));
        }
        win.destroy();
        app.exit(failed ? 1 : 0);
    }
});
