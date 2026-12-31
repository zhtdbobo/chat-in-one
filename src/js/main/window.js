const { app, BrowserWindow, Tray, Menu, nativeImage, shell, screen } = require('electron');
const path = require('node:path');
const { getStore } = require('./store');
const windowState = require('./windowState');

let mainWindow = null;
let tray = null;
let isQuitting = false;
let windowStatePersistence = null;

function loadSavedWindowState() {
    try {
        const store = getStore();
        return store && typeof store.get === 'function' ? store.get(windowState.STORE_KEY) : null;
    } catch (_) {
        return null;
    }
}

function saveWindowState(state) {
    try {
        const store = getStore();
        if (store && typeof store.set === 'function') store.set(windowState.STORE_KEY, state);
    } catch (_) {}
}

function getCurrentDisplays() {
    try {
        if (screen && typeof screen.getAllDisplays === 'function') return screen.getAllDisplays() || [];
    } catch (_) {}
    return [];
}

function flushWindowState() {
    try { if (windowStatePersistence) windowStatePersistence.flush(); } catch (_) {}
}

function getTrayIcon() {
    // Prefer .ico on Windows; fall back to a small empty image if missing.
    const icoPath = path.join(__dirname, '../../assets/icon.ico');
    try {
        return nativeImage.createFromPath(icoPath);
    } catch (e) {
        return nativeImage.createEmpty();
    }
}

function createWindow() {
    const restored = windowState.resolveWindowStateForDisplays(loadSavedWindowState(), getCurrentDisplays());
    mainWindow = new BrowserWindow({
        width: restored.options.width,
        height: restored.options.height,
        ...(typeof restored.options.x === 'number' ? { x: restored.options.x } : {}),
        ...(typeof restored.options.y === 'number' ? { y: restored.options.y } : {}),
        title: 'LightPilot',
        titleBarStyle: 'hidden',
        titleBarOverlay: {
            color: '#ffffff',
            symbolColor: '#000000',
            height: 35
        },
        webPreferences: {
            preload: path.join(__dirname, '../../../preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            navigateOnDragDrop: false
        },
        backgroundColor: '#ffffff'
    });
    if (restored.isMaximized) {
        try { mainWindow.maximize(); } catch (_) {}
    }
    if (windowStatePersistence) {
        try { windowStatePersistence.dispose(); } catch (_) {}
    }
    windowStatePersistence = windowState.attachWindowStatePersistence(mainWindow, saveWindowState);

    // The privileged preload bridge is intended only for the packaged local UI.
    // Never let user/model-generated links replace that UI with remote content.
    const openExternalHttpUrl = (url) => {
        try {
            const parsed = new URL(url);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                void shell.openExternal(parsed.toString());
            }
        } catch (error) {
            console.warn('Blocked invalid external URL:', url);
        }
    };

    mainWindow.webContents.on('will-navigate', (event, url) => {
        event.preventDefault();
        openExternalHttpUrl(url);
    });

    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        openExternalHttpUrl(url);
        return { action: 'deny' };
    });

    mainWindow.loadFile(path.join(__dirname, '../../../index.html'));

    // Open DevTools in dev mode
    // mainWindow.webContents.openDevTools();

    mainWindow.on('close', (e) => {
        // Clicking the window X should hide to tray, not quit.
        if (!isQuitting) {
            e.preventDefault();
            mainWindow.hide();
        }
    });

    mainWindow.on('closed', () => {
        mainWindow = null;
    });

    return mainWindow;
}

function createTray() {
    if (tray) return;
    tray = new Tray(getTrayIcon());
    tray.setToolTip('LightPilot');

    const showMainWindow = () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    };

    const toggleWindow = () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isVisible()) mainWindow.hide();
        else showMainWindow();
    };

    tray.on('click', toggleWindow);

    const contextMenu = Menu.buildFromTemplate([
        { label: '显示', click: showMainWindow },
        { label: '隐藏', click: () => mainWindow?.hide() },
        { type: 'separator' },
        {
            label: '退出',
            click: () => {
                isQuitting = true;
                app.quit();
            }
        }
    ]);
    tray.setContextMenu(contextMenu);

    return tray;
}

function getMainWindow() {
    return mainWindow;
}

function getTray() {
    return tray;
}

function setIsQuitting(value) {
    isQuitting = value;
}

function getIsQuitting() {
    return isQuitting;
}

function updateTitlebarTheme(theme) {
    // Only createWindow() enables the native overlay. Auxiliary windows may not have it.
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const dark = theme === 'dark', color = dark ? '#1a1b1e' : '#f8fafc';
    mainWindow.setBackgroundColor(color);
    try {
        mainWindow.setTitleBarOverlay({color,symbolColor:dark?'#ffffff':'#000000'});
        return true;
    } catch (error) {
        console.warn('Could not update native titlebar:', error.message);
        return false;
    }
}

module.exports = {
    createWindow,
    createTray,
    getMainWindow,
    getTray,
    flushWindowState,
    setIsQuitting,
    getIsQuitting,
    updateTitlebarTheme
};
