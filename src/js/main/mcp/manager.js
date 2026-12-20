// v2.1.1: main-process owned MCP server list (settings.mcpServers) CRUD.
// All writes go through schema.validateMcpServerInput; sensitive fields are
// never returned to the renderer (public view is whitelisted in schema).
'use strict';

const { getStore } = require('../store');
const schema = require('./schema');
const credentials = require('./credentials');

const runtimeStatus = new Map();

// v2.3 P1: close the pooled connection for one server (best-effort, async).
function closePooledServer(id) {
    if (!id) return;
    try {
        const pool = require('./pool');
        void pool.closeServer(id).catch(() => {});
    } catch (_) { /* pool unavailable (unit tests) */ }
}

// Close pooled connections for every server that references any of `names`.
function closePooledServersUsingCredentials(names) {
    const set = new Set((Array.isArray(names) ? names : []).map(String));
    if (!set.size) return;
    try {
        const pool = require('./pool');
        for (const server of readServers()) {
            // The pool keeps the last connected config; use it when present so
            // a server whose saved config no longer references the credential
            // still drops the connection that was opened with it.
            const pooled = typeof pool.getStatus === 'function' ? pool.getStatus(server.id) : null;
            const live = pooled && pool._entries && pool._entries.get(server.id);
            const refs = credentials.collectCredentialRefs(live && live.server ? live.server : server);
            if (refs.some(name => set.has(name))) closePooledServer(server.id);
        }
    } catch (_) { /* ignore */ }
}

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
        const missingCredentials = credentials.missingRefs(server);
        let status = st ? st.status : 'unverified';
        // AC-17 / AC-21: missing credential references show as waiting-credentials
        // (server is skipped at connect time; other servers keep working).
        if (missingCredentials.length) status = 'waiting-credentials';
        else if (status === 'waiting-credentials') status = 'unverified';
        return {
            ...pub,
            status,
            ...(missingCredentials.length ? { missingCredentials } : {}),
            ...(st && st.lastError ? { lastError: st.lastError } : {}),
            ...(st && st.errorCode ? { errorCode: st.errorCode } : {}),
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
    closePooledServer(validated.server.id);
    return { ok: true, server: schema.toPublicMcpServer(validated.server), servers: listMcpServers() };
}

function deleteMcpServer(id) {
    const list = readServers();
    const target = list.find(server => server.id === id);
    if (!target) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
    const remaining = list.filter(server => server.id !== id);
    writeServers(remaining);
    closePooledServer(id);
    clearChatReferences(id);
    runtimeStatus.delete(id);
    // v2.3 M2: drop credentials that no other server references any more.
    // Shared credentials stay until the last referencing server is gone.
    const stillUsed = new Set();
    for (const server of remaining) {
        for (const name of credentials.collectCredentialRefs(server)) stillUsed.add(name);
    }
    for (const name of credentials.collectCredentialRefs(target)) {
        if (!stillUsed.has(name)) credentials.clearCredential(name);
    }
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
    if (!target.enabled) closePooledServer(id);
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

// ---------------- v2.3 M2: credential references (write-only) ----------------

// Names + configured flag only; values never leave the main process.
function listMcpCredentials() {
    return credentials.listCredentialNames().sort().map(name => ({ name, hasValue: true }));
}

function saveMcpCredentials(map) {
    const result = credentials.saveCredentials(map);
    if (!result.ok) return result;
    closePooledServersUsingCredentials(result.names);
    return { ok: true, names: result.names, credentials: listMcpCredentials() };
}

function clearMcpCredential(name) {
    const result = credentials.clearCredential(name);
    if (!result.ok) return result;
    closePooledServersUsingCredentials([name]);
    return { ok: true, removed: !!result.removed, credentials: listMcpCredentials() };
}

function hasMcpCredential(name) {
    return credentials.hasCredential(name);
}

// Credential status for one saved server (used by the settings UI): which
// references it uses and whether each is configured.
function describeServerCredentials(id) {
    const server = getServerRecord(id);
    if (!server) return { ok: false, code: 'not_found', error: 'MCP 服务器不存在' };
    const names = credentials.collectCredentialRefs(server);
    return {
        ok: true,
        credentialRefs: names.map(name => ({ name, hasValue: credentials.hasCredential(name) })),
        missing: names.filter(name => !credentials.hasCredential(name))
    };
}

module.exports = {
    listMcpServers,
    getServerRecord,
    saveMcpServer,
    deleteMcpServer,
    setMcpServerEnabled,
    clearChatReferences,
    setMcpServerStatus,
    getMcpServerStatus,
    resetMcpServerStatusForTests,
    listMcpCredentials,
    saveMcpCredentials,
    clearMcpCredential,
    hasMcpCredential,
    describeServerCredentials
};
