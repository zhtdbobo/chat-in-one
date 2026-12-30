'use strict';

// Singleton lifecycle for the WeChat official iLink Bot service.

const { WechatBotManager, registerWechatBotIpc } = require('./wechatBot');

let instance = null;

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
    instance = new WechatBotManager({ userDataDir, notifyDesktopFn: broadcastToDesktopWindows });
    return instance;
}

function initWechatBotService(appLike = null) {
    const manager = getWechatBotManager(appLike);
    // Auto-resume polling if previously bound, enabled and token decrypts on this machine.
    if (manager.data.enabled && manager.token && !manager.polling) {
        try { manager.setEnabled(true); } catch (_) {}
    }
    return manager;
}

function shutdownWechatBotServiceSync() {
    if (!instance) return;
    try { instance.shutdownSync(); } catch (_) {}
}

module.exports = {
    getWechatBotManager,
    initWechatBotService,
    shutdownWechatBotServiceSync,
    registerWechatBotIpc
};
