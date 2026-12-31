'use strict';

// Singleton lifecycle for the WeChat official iLink Bot service.

const { WechatBotManager, registerWechatBotIpc } = require('./wechatBot');
const { WechatAccountRegistry } = require('./accounts');

let instance = null;
let registryInstance = null;
let resolvedAppUserDataDir = '';

function broadcastToDesktopWindows(channel, payload) {
    try {
        const { BrowserWindow } = require('electron');
        for (const win of BrowserWindow.getAllWindows()) {
            if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) continue;
            if (win.webContents.__permissionConfirmDialog) continue;
            let url = '';
            try { url = win.webContents.getURL() || ''; } catch (_) {}
            if (url.includes('permission-confirm')) continue;
            win.webContents.send(channel, payload);
        }
    } catch (_) {}
}

function getWechatBotManager(appLike = null) {
    if (instance) return instance;
    let userDataDir = '';
    try {
        const targetApp = appLike || require('electron').app;
        userDataDir = targetApp.getPath('userData');
    } catch (_) {
        userDataDir = require('node:os').tmpdir();
    }
    resolvedAppUserDataDir = userDataDir;
    instance = new WechatBotManager({ userDataDir, notifyDesktopFn: broadcastToDesktopWindows });
    return instance;
}

function getWechatAccountRegistry(appLike = null) {
    if (registryInstance) return registryInstance;
    getWechatBotManager(appLike);
    registryInstance = new WechatAccountRegistry({
        primary: instance,
        appUserDataDir: resolvedAppUserDataDir,
        notifyDesktopFn: broadcastToDesktopWindows
    });
    return registryInstance;
}

function initWechatBotService(appLike = null) {
    const manager = getWechatBotManager(appLike);
    // Auto-resume polling if previously bound, enabled and token decrypts on this machine.
    if (manager.data.enabled && manager.token && !manager.polling) {
        try { manager.setEnabled(true); } catch (_) {}
    }
    try { getWechatAccountRegistry(appLike).restore(); } catch (_) {}
    return manager;
}

function shutdownWechatBotServiceSync() {
    if (registryInstance) { try { registryInstance.shutdownAll(); } catch (_) {} }
    if (!instance) return;
    try { instance.shutdownSync(); } catch (_) {}
}

module.exports = {
    getWechatBotManager,
    getWechatAccountRegistry,
    initWechatBotService,
    shutdownWechatBotServiceSync,
    registerWechatBotIpc
};
