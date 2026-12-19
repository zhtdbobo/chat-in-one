// v2.3 M1: protocol → adapter registry. Unknown/absent protocols fall back to
// openai-completions (the only protocol supported in v2.3 M1; Responses and
// Anthropic adapters are M3 optional).
'use strict';

const openaiCompletions = require('./openaiCompletions');

const DEFAULT_PROTOCOL = 'openai-completions';
const ADAPTERS = new Map([[openaiCompletions.protocol, openaiCompletions.adapter]]);

function getAdapter(protocol) {
    const key = typeof protocol === 'string' && protocol ? protocol : DEFAULT_PROTOCOL;
    return ADAPTERS.get(key) || ADAPTERS.get(DEFAULT_PROTOCOL);
}

function hasAdapter(protocol) {
    return typeof protocol === 'string' && ADAPTERS.has(protocol);
}

function listProtocols() {
    return Array.from(ADAPTERS.keys());
}

module.exports = {
    DEFAULT_PROTOCOL,
    getAdapter,
    hasAdapter,
    listProtocols
};
