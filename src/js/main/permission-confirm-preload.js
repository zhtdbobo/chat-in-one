'use strict';
// Isolated preload for the main-process permission confirmation window.
// Exposes only a payload receiver and a decision sender; no filesystem/Node access.
const { contextBridge, ipcRenderer } = require('electron');

let currentToken = '';
let pendingPayload = null;
let initCallback = null;

contextBridge.exposeInMainWorld('permissionConfirmApi', {
    onInit(callback) {
        initCallback = typeof callback === 'function' ? callback : null;
        if (initCallback && pendingPayload) {
            const data = pendingPayload;
            pendingPayload = null;
            initCallback(data);
        }
    },
    decide(response) {
        ipcRenderer.send('permission-confirm:decide', { token: currentToken, response: Number(response) === 0 ? 0 : 1 });
    }
});

ipcRenderer.on('permission-confirm:init', (_event, payload) => {
    if (!payload || typeof payload !== 'object' || typeof payload.token !== 'string') return;
    currentToken = payload.token;
    if (initCallback) initCallback(payload);
    else pendingPayload = payload;
});
