// Renders the v2.1 workspace-sidebar design mockups to 1280x800 PNG files.
// Run from the project root with Electron (ELECTRON_RUN_AS_NODE must be unset):
//   npx electron docs/mockups/v2.1/src/render-mockups.cjs [sceneId ...]
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const here = __dirname;
const outDir = path.resolve(here, '..');
const htmlPath = path.join(here, 'mockup.html');

const SCENES = [
    { id: '01', file: '01-sidebar-workspaces.png' },
    { id: '02', file: '02-add-workspace-new-chat.png' },
    { id: '03', file: '03-group-menu-empty-workspace.png' },
    { id: '04', file: '04-unassigned-legacy-readonly.png' },
    { id: '05', file: '05-remove-workspace-confirm.png' },
    { id: '06', file: '06-export-mode-groups.png' },
    { id: '07', file: '07-rename-inline-default-menu.png' }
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
                const list = root && root.querySelector('#chat-list');
                const container = root && root.querySelector('.message-container');
                return {
                    scene: root && root.dataset.scene,
                    viewport: [window.innerWidth, window.innerHeight],
                    dpr: window.devicePixelRatio,
                    chatList: list ? { clientHeight: list.clientHeight, scrollHeight: list.scrollHeight, scrollTop: list.scrollTop } : null,
                    container: container ? { clientHeight: container.clientHeight, scrollHeight: container.scrollHeight } : null,
                    fonts: document.fonts.status
                };
            })()`);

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
