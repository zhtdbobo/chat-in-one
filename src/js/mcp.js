// mcp.js - MCP related functions

// -----------------------------------------
// MCP Settings Logics
// -----------------------------------------
let tempMCPServers = [];

// Re-add these to openSettings or call manually
function initMCPSettings() {
    tempMCPServers = JSON.parse(JSON.stringify(state.settings.mcpServers || []));
    renderMCPServers();
}

// Note: addMcpBtn event binding moved to setupEvents() in events.js to avoid duplicate bindings

function renderMCPServers() {
    const container = document.getElementById('mcp-servers-container');
    if (!container) return;
    container.innerHTML = '';
    tempMCPServers.forEach((server, index) => {
        const item = document.createElement('div');
        item.className = 'mcp-server-item';
        const isConfigured = server.command && server.command.trim().length > 0;
        const statusClass = isConfigured ? 'status-online' : 'status-offline';
        const statusText = isConfigured ? '配置就绪' : '部分配置缺失';
        // PB-A4: read-only display. MCP servers are main-process owned; edits here
        // are never sent and could be silently dropped, so no editable controls.
        item.innerHTML = `
            <div class="mcp-server-header">
                <div style="display:flex; align-items:center; gap:8px;">
                    <span class="mcp-status-dot ${statusClass}"></span>
                    <h4>服务器 #${index + 1}: ${escapeHtml(server.name || '未命名')}</h4>
                </div>
                <span class="mcp-readonly-badge">只读</span>
            </div>
            <div class="mcp-server-form">
                <div class="form-group">
                    <label>名称 (可选)</label>
                    <div class="mcp-readonly-value">${escapeHtml(server.name || '未命名')}</div>
                </div>
                <div class="mcp-server-row">
                    <div class="form-group" style="flex: 2;">
                        <label>执行命令 (Command)</label>
                        <div class="mcp-readonly-value">${escapeHtml(server.command || '—')}</div>
                    </div>
                    <div class="form-group" style="flex: 3;">
                        <label>参数 (Arguments, 逗号分隔)</label>
                        <div class="mcp-readonly-value">${escapeHtml(server.args || '—')}</div>
                    </div>
                </div>
            </div>
        `;
        container.appendChild(item);
    });
}

function saveCurrentMCPServerData() {
    // PB-A4: MCP configuration is main-process owned; nothing to collect here.
}
