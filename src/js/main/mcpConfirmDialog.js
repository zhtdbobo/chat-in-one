'use strict';
// Styled main-process-owned confirmation for MCP server save/enable/probe/JSON
// import (replaces the legacy native Win32 dialog.showMessageBox popup).
// Uses permissionConfirmDialog's frameless modal BrowserWindow + isolated
// preload + one-time token/sender binding (webContents.__permissionConfirmDialog
// so session-boundary reset & wechat broadcast skip it). Cancel is default on
// every exit (Esc, close button, Enter outside button, timeout, destroy).
// Returns { response } (0 confirm / 1 cancel), or null when running under a Jest
// mock BrowserWindow so callers can fall back to dialog.showMessageBox stubs.
const { BrowserWindow } = require('electron');

const clean = value => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');

function buildDetailLines(server) {
    const isHttp = server && server.transport === 'streamable-http';
    const metaLines = [
        '服务器：' + clean(server && (server.name || server.serverName || '')),
        'serverName：' + clean(server && server.serverName || ''),
        '传输：' + (isHttp ? 'Streamable HTTP' : '本地命令（stdio）')
    ];
    const facts = [];
    if (isHttp) {
        metaLines.push('URL：' + clean(server.url || ''));
        const headers = server.headers && typeof server.headers === 'object' ? server.headers : {};
        const headerKeys = Object.keys(headers);
        metaLines.push('请求头引用：' + (headerKeys.length ? headerKeys.map(k => clean(k) + ': ' + clean(headers[k])).join('; ') : '（无）'));
        const envKeys = server.env && typeof server.env === 'object' ? Object.keys(server.env) : [];
        if (envKeys.length) metaLines.push('环境变量引用：' + envKeys.map(clean).join(', '));
        facts.push('远程 MCP 服务器会收到本客户端发出的请求（含上面请求头引用解析后的内容）。');
        facts.push('凭据值仅加密保存在本机凭据库中，不会明文写入服务器配置。');
    } else {
        metaLines.push('命令：' + JSON.stringify(clean(server && server.command || '')));
        const args = Array.isArray(server && server.args) ? server.args : [];
        if (args.length) metaLines.push('参数：' + args.map(a => JSON.stringify(clean(a))).join(' '));
        if (server && server.cwd) metaLines.push('工作目录：' + clean(server.cwd));
        const envKeys = server && server.env && typeof server.env === 'object' ? Object.keys(server.env) : [];
        if (envKeys.length) metaLines.push('环境变量引用：' + envKeys.map(clean).join(', '));
        facts.push('本地命令将以你的用户权限运行，不经沙箱。');
    }
    facts.push('取消或关闭窗口不会写入服务器配置，也不会保存任何凭据。');
    return { metaLines, facts };
}

function buildStyledMcpOptions(server, action) {
    const isHttp = server && server.transport === 'streamable-http';
    const { metaLines, facts } = buildDetailLines(server || {});
    const detail = [...metaLines, '', ...facts].join('\n');
    // Estimate content height conservatively (~46 chars/line at 500px inner width)
    const allLines = [...metaLines, ...facts];
    const textRows = allLines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 44)), 0);
    const height = Math.min(700, Math.max(380, 220 + textRows * 21 + allLines.length * 7));
    return {
        width: 580,
        height,
        title: isHttp ? '确认 MCP 远程连接' : '确认 MCP 本地命令',
        message: '确认' + (action || '保存') + '「' + clean(server && (server.name || server.serverName || '')) + '」？',
        subtitle: 'MCP 服务器配置 · 确认后生效',
        detail,
        confirmLabel: '确认',
        cancelLabel: '取消',
        badgeText: 'MCP',
        factsTitle: '安全说明',
        isDanger: false
    };
}

// Byte-identical legacy native fallback payload (used in Jest / test stubs).
function buildNativeMcpConfirmPayload({ server, action } = {}) {
    const isHttp = server.transport === 'streamable-http';
    const lines = [
        '服务器：' + clean(server.name || server.serverName || server.id || ''),
        'serverName：' + clean(server.serverName || ''),
        '传输：' + (isHttp ? 'Streamable HTTP' : '本地命令（stdio）')
    ];
    if (isHttp) {
        const headerKeys = server.headers && typeof server.headers === 'object' ? Object.keys(server.headers) : [];
        lines.push('URL：' + clean(server.url || ''));
        lines.push('请求头：' + (headerKeys.length ? headerKeys.map(key => clean(key) + ': ' + clean(server.headers[key])).join('; ') : '（无）'));
        lines.push('环境变量：' + (server.env && typeof server.env === 'object' && Object.keys(server.env).length
            ? Object.keys(server.env).map(key => clean(key)).join(', ') : '（无）'));
        lines.push('');
        lines.push('远程 MCP 服务器会收到本客户端发出的请求（含上面列出的请求头引用解析结果）。');
    } else {
        const argsText = Array.isArray(server.args) && server.args.length
            ? server.args.map(arg => JSON.stringify(clean(arg))).join(' ') : '（无参数）';
        lines.push('命令：' + JSON.stringify(clean(server.command || '')));
        lines.push('参数：' + argsText);
        lines.push('工作目录：' + (server.cwd ? clean(server.cwd) : '（默认）'));
        const envKeys = server.env && typeof server.env === 'object' ? Object.keys(server.env) : [];
        if (envKeys.length) lines.push('环境变量引用：' + envKeys.map(clean).join(', '));
        lines.push('');
        lines.push('本地命令将以你的用户权限运行，不经沙箱。');
    }
    lines.push('确认后才会' + (action || '保存') + '该 MCP 服务器。');
    return {
        type: 'warning',
        title: isHttp ? '确认 MCP 远程连接' : '确认 MCP 本地命令',
        message: '确认' + (action || '保存') + ' MCP 服务器「' + (server.name || server.serverName || '') + '」？',
        detail: lines.join('\n'),
        buttons: ['确认', '取消'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
    };
}

async function showMcpConfirmDialog({ parentWindow, server, action } = {}) {
    if (typeof BrowserWindow !== 'function' || BrowserWindow._isMockFunction) return null;
    const options = buildStyledMcpOptions(server, action);
    const permissionConfirmDialog = require('./permissionConfirmDialog');
    return permissionConfirmDialog.showStyledPermissionConfirm({ parentWindow, options });
}

module.exports = { showMcpConfirmDialog, buildStyledMcpOptions, buildNativeMcpConfirmPayload };
