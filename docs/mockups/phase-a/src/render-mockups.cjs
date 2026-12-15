// Renders the Phase A design mockups to 1280x800 PNG files.
// Run from the project root with Electron (ELECTRON_RUN_AS_NODE must be unset):
//   npx electron docs/mockups/phase-a/src/render-mockups.cjs [sceneId ...]
// Optional: MOCKUP_SCROLL_06=<px> sets the message-container scroll offset for scene 06.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const here = __dirname;
const outDir = path.resolve(here, '..');
const htmlPath = path.join(here, 'mockup.html');

const SCENES = [
    { id: '01', file: '01-workspace-firstrun.png' },
    { id: '02', file: '02-agent-main-permission.png' },
    { id: '03', file: '03-direct-answer.png' },
    { id: '04', file: '04-approval-modal.png' },
    { id: '05', file: '05-full-auto-confirm-banner.png' },
    { id: '06', file: '06-mcp-tool-cards.png' }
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

            const metrics = await win.webContents.executeJavaScript(`(() => {
                const root = document.querySelector('.mockup-scene:not([hidden])');
                const container = root && root.querySelector('.message-container');
                const input = root && root.querySelector('.input-area');
                const firstrun = root && root.querySelector('.agent-workspace-firstrun:not([hidden])');
                const welcome = root && root.querySelector('.welcome-screen');
                return {
                    scene: root && root.dataset.scene,
                    viewport: [window.innerWidth, window.innerHeight],
                    dpr: window.devicePixelRatio,
                    container: container ? { clientHeight: container.clientHeight, scrollHeight: container.scrollHeight, scrollTop: container.scrollTop } : null,
                    inputHeight: input ? Math.round(input.getBoundingClientRect().height) : null,
                    firstrunHeight: firstrun ? Math.round(firstrun.getBoundingClientRect().height) : null,
                    welcomeHeight: welcome && welcome.style.display !== 'none' ? Math.round(welcome.getBoundingClientRect().height) : null,
                    fonts: document.fonts.status
                };
            })()`);

            if (scene.id === '06') {
                // Scene 06 is a long live timeline; the page scrolls to the latest
                // output by default. MOCKUP_SCROLL_06 overrides the offset.
                const hasOverride = process.env.MOCKUP_SCROLL_06 != null && process.env.MOCKUP_SCROLL_06 !== '';
                const offset = hasOverride ? (Number(process.env.MOCKUP_SCROLL_06) || 0) : 'max';
                const applied = await win.webContents.executeJavaScript(`(() => {
                    const c = document.querySelector('.mockup-scene:not([hidden]) .message-container');
                    if (!c) return null;
                    ${offset === 'max' ? 'c.scrollTop = c.scrollHeight;' : `c.scrollTop = ${offset};`}
                    return c ? { scrollTop: c.scrollTop, max: c.scrollHeight - c.clientHeight } : null;
                })()`);
                console.log('scroll06', JSON.stringify(applied));
                win.webContents.invalidate();
                await delay(200);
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
            console.log(JSON.stringify({ scene: scene.id, file: target, bytes, size: [size.width, size.height], metrics }));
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
