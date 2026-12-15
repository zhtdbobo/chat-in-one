// v2.1.1 MCP probe (thin re-export; the implementation lives in mcpClient.js
// so existing mcpClient mocks keep working).
'use strict';

const { probeMcpServer } = require('../mcpClient');

module.exports = { probeMcpServer };
