// v2.3 M2: structured MCP error codes — classification and redaction.
'use strict';

const errors = require('../../src/js/main/mcp/errors');

describe('v2.3 M2 MCP error codes', () => {
    test('canonical codes are uppercase MCP_*; legacy lowercase codes normalize', () => {
        expect(errors.MCP_ERROR_CODES.TOOL_ERROR).toBe('MCP_TOOL_ERROR');
        expect(errors.MCP_ERROR_CODES.TIMEOUT).toBe('MCP_TIMEOUT');
        expect(errors.MCP_ERROR_CODES.CONNECTION_CLOSED).toBe('MCP_CONNECTION_CLOSED');
        expect(errors.MCP_ERROR_CODES.SERVER_UNAVAILABLE).toBe('MCP_SERVER_UNAVAILABLE');
        expect(errors.MCP_ERROR_CODES.INVALID_RESULT).toBe('MCP_INVALID_RESULT');
        expect(errors.MCP_ERROR_CODES.REQUEST_FAILED).toBe('MCP_REQUEST_FAILED');
        expect(errors.MCP_ERROR_CODES.CREDENTIALS_UNAVAILABLE).toBe('MCP_CREDENTIALS_UNAVAILABLE');
        expect(errors.MCP_ERROR_CODES.TOOL_REGISTRATION_FAILED).toBe('MCP_TOOL_REGISTRATION_FAILED');
        expect(errors.MCP_ERROR_CODES.ABORTED).toBe('ABORTED');
        expect(errors.normalizeMcpErrorCode('mcp_timeout')).toBe('MCP_TIMEOUT');
        expect(errors.normalizeMcpErrorCode('mcp_tool_error')).toBe('MCP_TOOL_ERROR');
        expect(errors.normalizeMcpErrorCode('mcp_server_unavailable')).toBe('MCP_SERVER_UNAVAILABLE');
        expect(errors.normalizeMcpErrorCode('timeout')).toBe('MCP_TIMEOUT');
        expect(errors.normalizeMcpErrorCode('MCP_INVALID_RESULT')).toBe('MCP_INVALID_RESULT');
        expect(errors.normalizeMcpErrorCode('something_else')).toBe('');
    });

    test('classifyMcpError maps timeout / connection closed / RPC codes / HTTP statuses', () => {
        const timeout = Object.assign(new Error('MCP 工具调用超时'), { name: 'McpTimeoutError' });
        expect(errors.classifyMcpError(timeout).code).toBe('MCP_TIMEOUT');
        const abort = Object.assign(new Error('已停止'), { name: 'AbortError' });
        expect(errors.classifyMcpError(abort).code).toBe('ABORTED');
        const rpcTimeout = Object.assign(new Error('Request timed out'), { code: -32001 });
        expect(errors.classifyMcpError(rpcTimeout).code).toBe('MCP_TIMEOUT');
        const rpcClosed = Object.assign(new Error('Connection closed'), { code: -32000 });
        expect(errors.classifyMcpError(rpcClosed).code).toBe('MCP_CONNECTION_CLOSED');
        const rpcOther = Object.assign(new Error('Bad params'), { code: -32602 });
        expect(errors.classifyMcpError(rpcOther).code).toBe('MCP_REQUEST_FAILED');
        expect(errors.classifyMcpError(new Error('Server not initialized')).code).toBe('MCP_CONNECTION_CLOSED');
        expect(errors.classifyMcpError(new Error('fetch failed')).code).toBe('MCP_SERVER_UNAVAILABLE');
        expect(errors.classifyMcpError(new Error('Error POSTing to endpoint (HTTP 401): nope')).code).toBe('MCP_CREDENTIALS_UNAVAILABLE');
        expect(errors.classifyMcpError(new Error('HTTP 503 service unavailable')).code).toBe('MCP_SERVER_UNAVAILABLE');
        expect(errors.classifyMcpError(new Error('HTTP 429')).code).toBe('MCP_REQUEST_FAILED');
        expect(errors.classifyMcpError(new Error('unknown'), { fallbackCode: 'MCP_REQUEST_FAILED' }).code).toBe('MCP_REQUEST_FAILED');
        expect(errors.classifyHttpStatus(401)).toBe('MCP_CREDENTIALS_UNAVAILABLE');
        expect(errors.classifyHttpStatus(403)).toBe('MCP_CREDENTIALS_UNAVAILABLE');
        expect(errors.classifyHttpStatus(504)).toBe('MCP_TIMEOUT');
        expect(errors.classifyHttpStatus(500)).toBe('MCP_SERVER_UNAVAILABLE');
        expect(errors.classifyHttpStatus(400)).toBe('MCP_REQUEST_FAILED');
    });

    test('mcpError produces an Error with canonical code and extra fields', () => {
        const error = errors.mcpError('MCP_SERVER_UNAVAILABLE', 'down', { serverName: 'srv' });
        expect(error).toBeInstanceOf(Error);
        expect(error.code).toBe('MCP_SERVER_UNAVAILABLE');
        expect(error.serverName).toBe('srv');
        const legacy = errors.mcpError('mcp_timeout', 'slow');
        expect(legacy.code).toBe('MCP_TIMEOUT');
    });

    test('sanitizeMcpMessage redacts resolved secrets (raw + URL encoded), strips control chars, truncates', () => {
        const secret = 'ghp/secret value';
        const message = 'failed with ' + secret + ' and ' + encodeURIComponent(secret) + ' \u0007 end';
        const sanitized = errors.sanitizeMcpMessage(message, [secret]);
        expect(sanitized).not.toContain(secret);
        expect(sanitized).not.toContain(encodeURIComponent(secret));
        expect(sanitized).toContain('[redacted]');
        expect(sanitized).not.toContain('\u0007');
        const long = errors.sanitizeMcpMessage('x'.repeat(2000), []);
        expect(long.length).toBe(errors.MAX_ERROR_MESSAGE_CHARS + 1);
        expect(long.endsWith('…')).toBe(true);
    });
});
