const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('fs');

// 导入模块
const { initStore, parseDataFile } = require('./src/js/main/store');
const { createWindow, createTray, setIsQuitting, getTray } = require('./src/js/main/window');
const { initAutoUpdater } = require('./src/js/main/updater');
const { setupIpcHandlers } = require('./src/js/main/ipc');
const { cleanupMcpClients } = require('./src/js/main/stream');

// Pin app name & userData to LightPilot. On first launch after upgrade from an
// older build that still used the legacy data folder, atomically move all state
// (config.json with encrypted keys, agent-runs, wechat-bot state, Local Storage,
// updater .updaterId, skills) into %APPDATA%\LightPilot before initStore().
try {
    app.setName('LightPilot');
    const { migrateLegacyUserData, cleanupLegacyUpdaterCache } = require('./src/js/main/migrateUserData');
    const migrated = migrateLegacyUserData({ appDataDir: app.getPath('appData') });
    if (migrated.userDataDir) app.setPath('userData', migrated.userDataDir);
    setTimeout(() => {
        try {
            const localDir = process.env.LOCALAPPDATA || path.resolve(app.getPath('appData'), '..', 'Local');
            cleanupLegacyUpdaterCache(localDir);
        } catch (_) {}
    }, 5000);

} catch (_) { /* minimal test mocks may omit setName/setPath; use default userData */ }

// Work around Windows cache permission issues (0x5).
// Force Chromium cache directories to a writable userData subfolder.
try {
    const userDataPath = app.getPath('userData');
    const cacheDir = path.join(userDataPath, 'Cache');
    if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
    app.commandLine.appendSwitch('disk-cache-dir', cacheDir);
    app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
} catch (e) {
    // If this fails, Electron will fall back to its default behavior.
}

app.whenReady().then(async () => {
    await initStore();
    try {
        // v2.1: bootstrap the fixed default workspace (idempotent; never blocks startup).
        require('./src/js/main/agent/workspaces').ensureDefaultWorkspace();
    } catch (defaultWorkspaceError) {
        console.error('Failed to ensure default workspace:', defaultWorkspaceError);
    }
    try {
        // Runs left in "running" state by a previous process can never resume.
        const { markInterruptedRuns, reconcileAgentRuns, getDefaultRunStore } = require('./src/js/main/agent/session');
        markInterruptedRuns();
        // Rebuild missing agent messages for runs that finished before their
        // chat message was persisted, then apply the retention policy once.
        try { reconcileAgentRuns(); } catch (reconcileError) {
            console.error('Failed to reconcile agent runs:', reconcileError);
        }
        try { getDefaultRunStore().cleanupRetention(); } catch (retentionError) {
            console.error('Failed to clean agent runs:', retentionError);
        }
    } catch (error) {
        console.error('Failed to mark interrupted agent runs:', error);
    }
    initAutoUpdater();
    setupIpcHandlers();
    createWindow();
    createTray();
    try {
        require('./src/js/main/wechat').initWechatBotService();
    } catch (wechatInitError) {
        console.error('Failed to init WeChat bot service:', wechatInitError);
    }

    app.on('activate', function () {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', function () {
    // Keep app running in tray on Windows/Linux. Quit only via tray "退出".
    if (process.platform === 'darwin') app.quit();
});

let quitCleanupPhase = 'idle'; // idle -> cleaning -> ready

function boundedStep(promise, timeoutMs) {
    return new Promise(resolve => {
        let settled = false;
        const timer = setTimeout(() => { if (!settled) { settled = true; resolve('timeout'); } }, timeoutMs);
        Promise.resolve(promise).then(
            () => { if (!settled) { settled = true; clearTimeout(timer); resolve('done'); } },
            () => { if (!settled) { settled = true; clearTimeout(timer); resolve('error'); } }
        );
    });
}

// Electron does not await async 'before-quit' handlers. Prevent the first quit,
// cancel runs/approvals/command trees and close MCP within a bounded budget
// (< 2s), then let the real quit proceed. Idempotent and failure tolerant.
app.on('before-quit', (event) => {
    setIsQuitting(true);
    try { require('./src/js/main/window').flushWindowState(); } catch (_) {}
    if (quitCleanupPhase === 'ready') return;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (quitCleanupPhase === 'cleaning') return;
    quitCleanupPhase = 'cleaning';
    const cleanup = (async () => {
        try {
            const tray = getTray();
            if (tray) {
                tray.removeAllListeners();
                tray.destroy();
            }
        } catch (error) {
            console.error('Error cleaning up tray:', error);
        }
        try {
            const { shutdownAgentRuns } = require('./src/js/main/agent/loop');
            // Aborts all active runs (and their command trees) and cancels approvals.
            await boundedStep(shutdownAgentRuns(1500), 1600);
        } catch (error) {
            console.error('Error shutting down agent runs:', error);
        }
        try {
            require('./src/js/main/wechat').shutdownWechatBotServiceSync();
        } catch (_) { /* ignore */ }
        try {
            await boundedStep(cleanupMcpClients(), 300);
        } catch (error) {
            console.error('Error cleaning up MCP clients:', error);
        }
        try {
            // G3: S4 sandbox sweep — health-check every registered workspace
            // and clean residue only where the check fails (bounded; an
            // unprepared helper is a no-op).
            const sandbox = require('./src/js/main/agent/sandbox');
            const workspaces = require('./src/js/main/agent/workspaces');
            const roots = workspaces.listWorkspaces().map(item => item && item.path).filter(Boolean);
            if (roots.length) await boundedStep(sandbox.sweepWorkspaceSandboxes(roots), 500);
        } catch (error) {
            console.error('Error sweeping sandbox residue:', error);
        }
    })();
    return cleanup.finally(() => {
        quitCleanupPhase = 'ready';
        try { app.quit(); } catch (error) { /* ignore */ }
    });
});
