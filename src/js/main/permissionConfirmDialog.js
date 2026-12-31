'use strict';
// Main-process owned styled permission confirmation dialog.
// Runs in its own modal BrowserWindow (never inside the chat renderer) with a
// sandboxed preload. Only the dialog window's webContents plus the one-time
// dialog token can resolve the pending confirmation. Returns { response } where
// 0 = confirm and 1 = cancel/close (cancel is the default on every exit path).
const path = require('node:path');
const crypto = require('node:crypto');
const { BrowserWindow, ipcMain } = require('electron');

const DIALOG_TIMEOUT_MS = 10 * 60 * 1000;

function resolveIsDark(options) {
    if (options && typeof options.isDark === 'boolean') return options.isDark;
    try {
        const { getStore } = require('./store');
        const settings = getStore().get('settings') || {};
        return settings.theme === 'dark';
    } catch (_) { return false; }
}

function showStyledPermissionConfirm({ parentWindow, options = {} } = {}) {
    return new Promise(resolve => {
        const token = crypto.randomBytes(12).toString('hex');
        const isDark = resolveIsDark(options);
        let settled = false;
        let dialogWin = null;
        let timer = null;

        const finish = response => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            ipcMain.removeListener('permission-confirm:decide', onDecide);
            try {
                if (dialogWin && !dialogWin.isDestroyed()) dialogWin.destroy();
            } catch (_) {}
            resolve({ response: response === 0 ? 0 : 1 });
        };

        const onDecide = (event, payload) => {
            if (!dialogWin || dialogWin.isDestroyed()) return;
            if (event.sender !== dialogWin.webContents) return;
            if (!payload || payload.token !== token) return;
            finish(payload.response === 0 ? 0 : 1);
        };

        ipcMain.on('permission-confirm:decide', onDecide);
        timer = setTimeout(() => finish(1), DIALOG_TIMEOUT_MS);
        if (timer && typeof timer.unref === 'function') timer.unref();

        try {
            dialogWin = new BrowserWindow({
                parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
                modal: !!parentWindow,
                show: false,
                width: (Number.isFinite(options.width) ? Math.min(680, Math.max(480, Math.round(options.width))) : 540),
                height: (Number.isFinite(options.height) ? Math.min(720, Math.max(360, Math.round(options.height))) : 560),
                useContentSize: true,
                resizable: false,
                minimizable: false,
                maximizable: false,
                fullscreenable: false,
                frame: false,
                title: options.title || '确认权限',
                backgroundColor: isDark ? '#1e2027' : '#ffffff',
                autoHideMenuBar: true,
                skipTaskbar: true,
                webPreferences: {
                    preload: path.join(__dirname, 'permission-confirm-preload.js'),
                    contextIsolation: true,
                    nodeIntegration: false,
                    sandbox: true,
                    devTools: false,
                    spellcheck: false
                }
            });
        } catch (error) {
            // If a dedicated dialog window cannot be created, fail closed to cancel
            // rather than silently granting full-auto.
            ipcMain.removeListener('permission-confirm:decide', onDecide);
            if (timer) clearTimeout(timer);
            settled = true;
            resolve({ response: 1, error: String(error && error.message || error) });
            return;
        }

        dialogWin.webContents.__permissionConfirmDialog = true;
        dialogWin.on('closed', () => finish(1));
        dialogWin.webContents.on('did-finish-load', () => {
            if (settled || !dialogWin || dialogWin.isDestroyed()) return;
            dialogWin.webContents.send('permission-confirm:init', {
                token,
                title: options.title || '确认权限',
                message: options.message || '确认开启权限？',
                detail: options.detail || '',
                confirmLabel: options.confirmLabel || '确认开启',
                cancelLabel: options.cancelLabel || '取消',
                isDanger: !!options.isDanger,
                subtitle: options.subtitle != null ? String(options.subtitle) : undefined,
                factsTitle: options.factsTitle != null ? String(options.factsTitle) : undefined,
                badgeText: options.badgeText != null ? String(options.badgeText) : undefined,
                isDark
            });
            dialogWin.show();
            dialogWin.focus();
        });

        dialogWin.loadFile(path.join(__dirname, '../../dialog/permission-confirm.html')).catch(() => finish(1));
    });
}

module.exports = { showStyledPermissionConfirm };
