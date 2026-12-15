// v2.1: the legacy single-round answer channel has been removed. This module
// now only keeps shared stream control and compatibility exports used by
// main.js and existing tests.
const { buildSamplingRequestConfig } = require('../modelParameters');
const { cleanupMcpClients } = require('./mcpClient');

function buildModelRequestConfig(modelName, req = {}) {
    return buildSamplingRequestConfig(modelName, req);
}

function stopStream(event, requestIds) {
    const ids = Array.isArray(requestIds) ? new Set(requestIds) : null;
    const controllers = global.activeStreamControllers || [];
    for (const controller of controllers) {
        if (!ids || ids.has(controller.requestId)) controller.abort();
    }
    global.activeStreamControllers = controllers.filter(c => ids && !ids.has(c.requestId));
    return true;
}

module.exports = { stopStream, buildModelRequestConfig, cleanupMcpClients };
