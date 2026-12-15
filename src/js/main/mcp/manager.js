// v2.1.1: main-process owned MCP server list (settings.mcpServers) CRUD.
// All writes go through schema.validateMcpServerInput; sensitive fields are
// never returned to the renderer (public view is whitelisted in schema).
'use strict';

const { getStore } = require('../store');
const schema = require('./schema');

const runtimeStatus = new Map();

function readServers() {
    const store = getStore();
    const settings = store && typeof store.get === 'function' ? store.get('settings') : null;
    return schema.normalizeMcpServers(settings && settings.mcpServers);
}

function writeServers(next) {
    const store = getStore();
    const settings = store.get('settings') || {};
    const cloned = JSON.parse(JSON.stringify(settings));
    cloned.mcpServers = next;
    store.set('settings', cloned);
}

function listMcpServers() {
    return readServers().map(server => {
        const pub = schema.toPublicMcpServer(server);
        const st = runtimeStatus.get(server.id) || null;
        return {
            ...pub,
            status: st ? st.status : 'unverified',
            ...(st && st.lastError ? { lastError: st.lastError } : {}),
            ...(st && Number.isFinite(st.toolCount) ? { toolCount: st.toolCount } : {}),
            ...(st && Number.isFinite(st.latencyMs) ? { latencyMs: st.latencyMs } : {})
        };
    });
}

function getServerRecord(id) {
    return readServers().find(server => server.id === id) || null;
}

function saveMcpServer(payload) {
    const list = readServers();
    const isEdit = payload && typeof payload.id === 'string' && payload.id.trim();
    const existing = isEdit ? list.find(server => server.id === payload.id) : null;
    if (isEdit && !existing) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
    const validated = schema.validateMcpServerInput(payload, existing, list);
    if (!validated.ok) return validated;
    const next = list.map(server => server.id === validated.server.id ? validated.server : server);
    if (!existing) next.push(validated.server);
    writeServers(next);
    return { ok: true, server: schema.toPublicMcpServer(validated.server), servers: listMcpServers() };
}

function deleteMcpServer(id) {
    const list = readServers();
    const target = list.find(server => server.id === id);
    if (!target) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
    writeServers(list.filter(server => server.id !== id));
    clearChatReferences(id);
    runtimeStatus.delete(id);
    return { ok: true, servers: listMcpServers() };
}

function clearChatReferences(id) {
    const store = getStore();
    const chats = store.get('chats');
    if (!Array.isArray(chats)) return 0;
    let changed = 0;
    for (const chat of chats) {
        if (!chat || !Array.isArray(chat.mcpServerIds)) continue;
        const next = chat.mcpServerIds.filter(item => String(item) !== String(id));
        if (next.length !== chat.mcpServerIds.length) { chat.mcpServerIds = next; changed++; }
    }
    if (changed) store.set('chats', chats);
    return changed;
}

function setMcpServerEnabled(id, enabled, options = {}) {
    const list = readServers();
    const target = list.find(server => server.id === id);
    if (!target) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
    if (enabled === true && target.enabled === false && !options.confirmed) {
        return { ok: true, requiresConfirm: true, server: schema.toPublicMcpServer(target) };
    }
    target.enabled = enabled === true;
    writeServers(list);
    if (!target.enabled) clearChatReferences(id);
    return { ok: true, server: schema.toPublicMcpServer(target), servers: listMcpServers() };
}

function setMcpServerStatus(id, patch) {
    if (!id) return;
    runtimeStatus.set(id, { ...(runtimeStatus.get(id) || {}), ...(patch || {}), at: Date.now() });
}

function getMcpServerStatus(id) {
    return runtimeStatus.get(id) || null;
}

function resetMcpServerStatusForTests() { runtimeStatus.clear(); }

module.exports = {
    listMcpServers,
    getServerRecord,
    saveMcpServer,
    deleteMcpServer,
    setMcpServerEnabled,
    clearChatReferences,
    setMcpServerStatus,
    getMcpServerStatus,
    resetMcpServerStatusForTests
};
