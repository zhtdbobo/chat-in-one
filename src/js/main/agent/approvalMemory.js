// Session-scoped tool approval memory (in-memory only, per chatId).
// - Never persisted to disk, never shared across chats.
// - Cleared on window reload/navigation boundary, chat/workspace deletion and app restart.
// - Never overrides `readonly` mode rejections (those are decided before this is consulted).
'use strict';

const grantsByChat = new Map(); // chatId -> Set<string>
const SUBAGENT_CONSENT_KEY = '__subagent_consent__';

function chatKey(chatId) {
    return typeof chatId === 'string' ? chatId : (chatId == null ? '' : String(chatId));
}

function setFor(chatId, create) {
    const key = chatKey(chatId);
    if (!key) return null;
    let set = grantsByChat.get(key);
    if (!set && create) {
        set = new Set();
        grantsByChat.set(key, set);
    }
    return set || null;
}

function scopeKeyForTool(toolName) {
    return 'tool:' + String(toolName || '');
}

function hasToolGrant(chatId, toolName) {
    if (!toolName) return false;
    const set = setFor(chatId, false);
    return !!(set && set.has(scopeKeyForTool(toolName)));
}

function grantToolForSession(chatId, toolName) {
    if (!toolName) return false;
    const set = setFor(chatId, true);
    if (!set) return false;
    set.add(scopeKeyForTool(toolName));
    if (toolName === 'subagent') set.add(SUBAGENT_CONSENT_KEY);
    return true;
}

function hasSubagentConsent(chatId) {
    const set = setFor(chatId, false);
    return !!(set && set.has(SUBAGENT_CONSENT_KEY));
}

function grantSubagentConsent(chatId) {
    const set = setFor(chatId, true);
    if (!set) return false;
    set.add(SUBAGENT_CONSENT_KEY);
    return true;
}

function clearToolGrants(chatId) {
    grantsByChat.delete(chatKey(chatId));
}

function clearAllToolGrants() {
    grantsByChat.clear();
}

module.exports = {
    scopeKeyForTool,
    hasToolGrant,
    grantToolForSession,
    hasSubagentConsent,
    grantSubagentConsent,
    clearToolGrants,
    clearAllToolGrants
};
