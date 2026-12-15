// v2.1.1 MCP server schema: field whitelist, legacy read normalisation and
// serverName (tool namespace) validation. Storage stays settings.mcpServers.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MCP_SERVER_NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const MCP_TRANSPORTS = Object.freeze(['stdio']);
const MCP_SERVER_FIELDS = Object.freeze([
    'id', 'name', 'serverName', 'transport', 'command', 'args', 'cwd', 'enabled'
]);
const MCP_SERVER_FIELD_SET = new Set(MCP_SERVER_FIELDS);

function hasControlChars(value) {
    return /[\u0000-\u001f\u007f\u2028\u2029]/.test(String(value));
}

function slugServerName(value, fallback = 'server') {
    let text = String(value == null ? '' : value)
        .trim()
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 32);
    if (!text) {
        text = String(fallback == null ? '' : fallback)
            .replace(/[^A-Za-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 32) || 'server';
    }
    return text;
}

function normalizeArgs(value) {
    if (Array.isArray(value)) return value.map(item => String(item)).filter(Boolean);
    // Old data only: comma-separated string. New saves always require an array.
    if (typeof value === 'string' && value.trim()) {
        return value.split(',').map(item => item.trim()).filter(Boolean);
    }
    return [];
}

// Read-side normalisation for old {id,name,command,args:string} entries.
// Does not write back or change storage; deterministic for a given list order.
function normalizeMcpServers(list) {
    const source = Array.isArray(list) ? list : [];
    const usedNames = new Set();
    const out = [];
    for (const raw of source) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
        const id = typeof raw.id === 'string' && raw.id ? raw.id : '';
        if (!id) continue;
        const name = String(raw.name || raw.serverName || id);
        let serverName = typeof raw.serverName === 'string' && MCP_SERVER_NAME_RE.test(raw.serverName)
            ? raw.serverName : slugServerName(raw.serverName || name, id);
        if (usedNames.has(serverName.toLowerCase())) {
            // v2.1.1 fix: preserve the suffix when truncating to 32 chars so
            // two 32-char legacy names can never collide after dedupe.
            const baseName = serverName;
            let i = 2;
            let candidate = baseName;
            do {
                const suffix = '_' + i;
                candidate = baseName.slice(0, Math.max(0, 32 - suffix.length)) + suffix;
                i += 1;
            } while (usedNames.has(candidate.toLowerCase()));
            serverName = candidate;
        }
        usedNames.add(serverName.toLowerCase());
        out.push({
            ...raw,
            id,
            name,
            serverName,
            transport: raw.transport === 'streamable-http' ? 'streamable-http' : 'stdio',
            enabled: raw.enabled !== false,
            command: typeof raw.command === 'string' ? raw.command : '',
            args: normalizeArgs(raw.args),
            cwd: typeof raw.cwd === 'string' ? raw.cwd : ''
        });
    }
    return out;
}

// Public, whitelisted view: never include env/headers/credential-ish fields
// even if future schema adds them.
function toPublicMcpServer(server) {
    if (!server || typeof server !== 'object') return null;
    const args = normalizeArgs(server.args);
    return {
        id: String(server.id || ''),
        name: String(server.name || server.serverName || server.id || ''),
        serverName: String(server.serverName || ''),
        transport: server.transport === 'streamable-http' ? 'streamable-http' : 'stdio',
        enabled: server.enabled !== false,
        command: typeof server.command === 'string' ? server.command : '',
        args,
        cwd: typeof server.cwd === 'string' ? server.cwd : ''
    };
}

function publicMcpServerList(list) {
    return normalizeMcpServers(list).map(toPublicMcpServer).filter(Boolean);
}

function newServerId() {
    return 'mcp-' + crypto.randomBytes(6).toString('hex');
}

// Validate a save-mcp-server payload against the current list and return the
// canonical server record to store (all fields explicitly whitelisted).
// `existing` is the current record for an edit, null for a new server.
function validateMcpServerInput(payload, existing = null, existingList = [], options = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { ok: false, code: 'invalid_mcp_server', error: 'MCP 服务器配置格式无效' };
    }
    const raw = {};
    for (const key of Object.keys(payload)) {
        if (MCP_SERVER_FIELD_SET.has(key)) raw[key] = payload[key];
    }
    const name = Object.prototype.hasOwnProperty.call(raw, 'name') ? raw.name : (existing ? existing.name : '');
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || hasControlChars(name)) {
        return { ok: false, code: 'invalid_name', error: 'MCP 服务器名称需为 1–80 个字符，且不能包含控制字符' };
    }
    const command = Object.prototype.hasOwnProperty.call(raw, 'command') ? raw.command : (existing ? existing.command : '');
    if (typeof command !== 'string' || !command.trim() || command.length > 2048 || hasControlChars(command)) {
        return { ok: false, code: 'invalid_command', error: 'MCP 服务器命令不能为空且不能包含换行/控制字符' };
    }
    const transport = Object.prototype.hasOwnProperty.call(raw, 'transport') ? raw.transport : ((existing && existing.transport) || 'stdio');
    if (transport !== 'stdio') {
        return { ok: false, code: 'invalid_transport', error: 'v2.1 仅支持 stdio MCP 服务器' };
    }
    let args;
    if (Object.prototype.hasOwnProperty.call(raw, 'args')) {
        if (!Array.isArray(raw.args)) return { ok: false, code: 'invalid_args', error: 'args 必须是字符串数组' };
        if (raw.args.length > 100 || raw.args.some(item => typeof item !== 'string' || item.length > 1000 || hasControlChars(item))) {
            return { ok: false, code: 'invalid_args', error: 'args 必须是最多 100 个字符串的数组，且不能包含换行/控制字符' };
        }
        args = raw.args.map(item => String(item));
    } else {
        args = existing ? normalizeArgs(existing.args) : [];
    }
    const rawCwd = Object.prototype.hasOwnProperty.call(raw, 'cwd') ? raw.cwd : (existing ? existing.cwd || '' : '');
    if (rawCwd != null && (typeof rawCwd !== 'string' || rawCwd.length > 1024 || hasControlChars(rawCwd))) {
        return { ok: false, code: 'invalid_cwd', error: 'cwd 必须是字符串且不能包含换行/控制字符' };
    }
    const cwd = typeof rawCwd === 'string' ? rawCwd.trim() : '';
    if (cwd) {
        if (!path.isAbsolute(cwd)) {
            return { ok: false, code: 'invalid_cwd', error: 'cwd 必须是绝对路径' };
        }
        try {
            if (!fs.statSync(cwd).isDirectory()) return { ok: false, code: 'invalid_cwd', error: 'cwd 必须是已存在的目录' };
        } catch (_) {
            return { ok: false, code: 'invalid_cwd', error: 'cwd 目录不存在或不可访问' };
        }
    }
    const enabled = Object.prototype.hasOwnProperty.call(raw, 'enabled') ? raw.enabled !== false : (existing ? existing.enabled !== false : true);
    const trimmedName = name.trim();
    let serverName = Object.prototype.hasOwnProperty.call(raw, 'serverName') && raw.serverName != null && raw.serverName !== ''
        ? String(raw.serverName).trim() : (existing?.serverName || slugServerName(trimmedName, existing?.id || trimmedName));
    if (!MCP_SERVER_NAME_RE.test(serverName)) {
        return { ok: false, code: 'invalid_server_name', error: 'serverName 需为 1–32 位字母、数字、_ 或 -' };
    }
    if (existing && existing.serverName && serverName !== existing.serverName && existingList.some(item => item && item.id !== existing.id && item.serverName === serverName)) {
        // handled by uniqueness check below
    }
    if (!options.allowDuplicateName && existingList.some(item => item && item.id !== (existing ? existing.id : payload.id) && String(item.serverName || '').toLowerCase() === serverName.toLowerCase())) {
        return { ok: false, code: 'server_name_taken', error: 'serverName 已被其他 MCP 服务器使用：' + serverName };
    }
    let serverId;
    if (existing) {
        serverId = existing.id;
    } else {
        if (Object.prototype.hasOwnProperty.call(raw, 'id')) {
            if (typeof raw.id !== 'string' || !raw.id.trim()) {
                return { ok: false, code: 'invalid_id', error: 'MCP 服务器 id 无效' };
            }
            // Renderer-supplied ids are ignored for new servers (main owns ids).
        }
        serverId = newServerId();
    }
    return {
        ok: true,
        server: {
            id: serverId,
            name: trimmedName,
            serverName,
            transport: 'stdio',
            command: command.trim(),
            args,
            cwd,
            enabled: enabled !== false
        }
    };
}

module.exports = {
    MCP_SERVER_NAME_RE,
    MCP_TRANSPORTS,
    MCP_SERVER_FIELDS,
    slugServerName,
    normalizeArgs,
    normalizeMcpServers,
    toPublicMcpServer,
    publicMcpServerList,
    newServerId,
    validateMcpServerInput
};
