// v2.3 M2: structured MCP error codes (architecture §4.5 / PRD AC-19).
// Canonical codes are uppercase MCP_*; legacy lowercase codes from v2.1/v2.2
// are mapped on read so older run records / notices stay interpretable.
'use strict';

const providerSchema = require('../llm/providerSchema');

const MCP_ERROR_CODES = Object.freeze({
    TOOL_ERROR: 'MCP_TOOL_ERROR',
    TIMEOUT: 'MCP_TIMEOUT',
    CONNECTION_CLOSED: 'MCP_CONNECTION_CLOSED',
    SERVER_UNAVAILABLE: 'MCP_SERVER_UNAVAILABLE',
    INVALID_RESULT: 'MCP_INVALID_RESULT',
    REQUEST_FAILED: 'MCP_REQUEST_FAILED',
    CREDENTIALS_UNAVAILABLE: 'MCP_CREDENTIALS_UNAVAILABLE',
    TOOL_REGISTRATION_FAILED: 'MCP_TOOL_REGISTRATION_FAILED',
    ABORTED: 'ABORTED'
});

const KNOWN_CODES = new Set(Object.values(MCP_ERROR_CODES));

// Legacy lowercase codes (v2.1/v2.2) → canonical uppercase codes.
const LEGACY_CODE_MAP = Object.freeze({
    mcp_tool_error: MCP_ERROR_CODES.TOOL_ERROR,
    mcp_timeout: MCP_ERROR_CODES.TIMEOUT,
    timeout: MCP_ERROR_CODES.TIMEOUT,
    mcp_connection_closed: MCP_ERROR_CODES.CONNECTION_CLOSED,
    mcp_server_unavailable: MCP_ERROR_CODES.SERVER_UNAVAILABLE,
    mcp_invalid_result: MCP_ERROR_CODES.INVALID_RESULT,
    mcp_request_failed: MCP_ERROR_CODES.REQUEST_FAILED,
    mcp_credentials_unavailable: MCP_ERROR_CODES.CREDENTIALS_UNAVAILABLE,
    mcp_tool_registration_failed: MCP_ERROR_CODES.TOOL_REGISTRATION_FAILED
});

function normalizeMcpErrorCode(code) {
    if (typeof code !== 'string' || !code) return '';
    if (KNOWN_CODES.has(code)) return code;
    return LEGACY_CODE_MAP[code.toLowerCase()] || '';
}

function mcpError(code, message, extra = {}) {
    const canonical = normalizeMcpErrorCode(code) || code || MCP_ERROR_CODES.REQUEST_FAILED;
    const error = new Error(String(message || canonical));
    error.name = 'McpError';
    error.code = canonical;
    error.mcpCode = canonical;
    if (extra && typeof extra === 'object') {
        for (const [key, value] of Object.entries(extra)) {
            if (value !== undefined && key !== 'code' && key !== 'message') error[key] = value;
        }
    }
    return error;
}

function classifyHttpStatus(status) {
    const code = Number(status);
    if (code === 401 || code === 403) return MCP_ERROR_CODES.CREDENTIALS_UNAVAILABLE;
    if (code === 408 || code === 504) return MCP_ERROR_CODES.TIMEOUT;
    if (code >= 500 && code <= 599) return MCP_ERROR_CODES.SERVER_UNAVAILABLE;
    return MCP_ERROR_CODES.REQUEST_FAILED;
}

// Classify an arbitrary SDK / transport / runtime error into a canonical
// MCP_* code. `context.fallbackCode` decides the default when nothing matches.
function classifyMcpError(error, context = {}) {
    const fallback = normalizeMcpErrorCode(context.fallbackCode) || MCP_ERROR_CODES.SERVER_UNAVAILABLE;
    // During the connect stage the SDK reports spawn/startup failures as
    // "Connection closed" (-32000); for the caller that is a server that
    // could not be started/connected (MCP_SERVER_UNAVAILABLE), while a close
    // during an established session stays MCP_CONNECTION_CLOSED.
    const finalize = result => {
        if (context.stage === 'connect' && result && result.code === MCP_ERROR_CODES.CONNECTION_CLOSED) {
            return { ...result, code: MCP_ERROR_CODES.SERVER_UNAVAILABLE };
        }
        return result;
    };
    if (!error) return { code: fallback, message: 'MCP 请求失败' };
    const direct = normalizeMcpErrorCode(error.code);
    if (direct) return finalize({ code: direct, message: String(error.message || direct) });
    const name = String(error.name || '');
    if (name === 'AbortError') return { code: MCP_ERROR_CODES.ABORTED, message: String(error.message || '已取消') };
    if (name === 'McpTimeoutError') return { code: MCP_ERROR_CODES.TIMEOUT, message: String(error.message || 'MCP 超时') };
    const message = String(error.message || error);
    if (typeof error.code === 'number') {
        // SDK StreamableHTTPError uses the numeric HTTP status as `code`.
        if (error.code >= 100 && error.code <= 599) {
            return { code: classifyHttpStatus(error.code), message, status: error.code };
        }
        // JSON-RPC / MCP SDK error codes.
        if (error.code === -32001) return { code: MCP_ERROR_CODES.TIMEOUT, message };
        if (error.code === -32000) return finalize({ code: MCP_ERROR_CODES.CONNECTION_CLOSED, message });
        return { code: MCP_ERROR_CODES.REQUEST_FAILED, message, rpcCode: error.code };
    }
    if (/timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(message)) {
        return { code: MCP_ERROR_CODES.TIMEOUT, message };
    }
    if (/connection closed|not connected|not initialized|session not found|transport closed|EPIPE|ECONNRESET|socket hang up|terminated/i.test(message)) {
        return finalize({ code: MCP_ERROR_CODES.CONNECTION_CLOSED, message });
    }
    const status = Number(context.status);
    if (Number.isFinite(status) && status >= 400) {
        return { code: classifyHttpStatus(status), message };
    }
    const httpMatch = /HTTP\s+(\d{3})/i.exec(message);
    if (httpMatch) {
        return { code: classifyHttpStatus(Number(httpMatch[1])), message };
    }
    if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|getaddrinfo|HTTP 5\d\d|HTTP 4\d\d/i.test(message)) {
        return { code: MCP_ERROR_CODES.SERVER_UNAVAILABLE, message };
    }
    return { code: fallback, message };
}

const MAX_ERROR_MESSAGE_CHARS = 500;

// Replace resolved credential values (raw + URL/JSON/form-encoded variants)
// without truncating or altering the rest of the text. Used for tool result
// content, which must keep its original size/formatting (bounded elsewhere).
function redactMcpSecrets(text, secrets = []) {
    let out = String(text == null ? '' : text);
    const values = (Array.isArray(secrets) ? secrets : [secrets]).filter(Boolean).map(String);
    if (!values.length || !out) return out;
    // G4: MCP credentials are real secrets of any length — do not apply the
    // generic >=4 filter that exists to avoid mangling ordinary words.
    try { out = providerSchema.redactSecrets(out, values, { minLength: 1 }); } catch (_) { /* keep original */ }
    return out;
}

// Redact resolved credential values (including URL-encoded forms) and bound
// the message length before it enters notices / run records / UI.
function sanitizeMcpMessage(message, secrets = []) {
    let text = redactMcpSecrets(message, secrets);
    text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029]/g, ' ');
    if (text.length > MAX_ERROR_MESSAGE_CHARS) text = text.slice(0, MAX_ERROR_MESSAGE_CHARS) + '…';
    return text;
}

module.exports = {
    MCP_ERROR_CODES,
    KNOWN_CODES,
    LEGACY_CODE_MAP,
    MAX_ERROR_MESSAGE_CHARS,
    normalizeMcpErrorCode,
    mcpError,
    classifyHttpStatus,
    classifyMcpError,
    redactMcpSecrets,
    sanitizeMcpMessage
};
