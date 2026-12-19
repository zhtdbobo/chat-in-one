// mcp.js - v2.1.1 MCP 管理 UI（设置页）与按对话 MCP 选择器

let tempMCPServers = [];
let mcpEditingServerId = null;
let mcpSelectorServers = [];
let mcpSelectorBound = false;
let mcpSettingsBound = false;

function bindMcpSettingsEvents() {
    if (mcpSettingsBound) return;
    mcpSettingsBound = true;
    const add = document.getElementById('mcp-add-server-btn');
    if (add) add.addEventListener('click', () => openMcpServerForm(null));
    const save = document.getElementById('mcp-server-form-save');
    if (save) save.addEventListener('click', () => { void saveMcpServerFromForm(); });
    const test = document.getElementById('mcp-server-form-test');
    if (test) test.addEventListener('click', () => { void testMcpServerFromForm(); });
    const cancel = document.getElementById('mcp-server-form-cancel');
    if (cancel) cancel.addEventListener('click', closeMcpServerForm);
}

function mcpStatusText(server) {
    if (server.enabled === false) return '已禁用';
    if (server.status === 'available') return '可用' + (Number.isFinite(server.toolCount) ? '（' + server.toolCount + ' 个工具）' : '');
    if (server.status === 'unavailable') return '不可用';
    return '未测试';
}

function mcpResultText(result) {
    if (!result || result.ok !== true) {
        const code = result && result.code ? ' [' + result.code + ']' : '';
        return '失败：' + ((result && (result.error || result.message)) || '未知错误') + code;
    }
    const names = Array.isArray(result.tools) ? result.tools.map(t => t && t.name).filter(Boolean).join('、') : '';
    return '连接成功：' + (result.toolCount != null ? result.toolCount : (result.tools || []).length) + ' 个工具'
        + ' · ' + (result.latencyMs != null ? result.latencyMs + 'ms' : '')
        + (names ? ' · ' + names : '');
}

async function loadMcpServerList() {
    try {
        if (window.api && typeof window.api.listMcpServers === 'function') {
            const list = await window.api.listMcpServers();
            if (Array.isArray(list)) return list;
            if (list && Array.isArray(list.servers)) return list.servers;
        }
    } catch (_) { /* fall through */ }
    const cached = state.settings && Array.isArray(state.settings.mcpServers) ? state.settings.mcpServers : [];
    return JSON.parse(JSON.stringify(cached));
}

async function initMCPSettings() {
    bindMcpSettingsEvents();
    tempMCPServers = await loadMcpServerList();
    mcpEditingServerId = null;
    renderMCPServers();
    const form = document.getElementById('mcp-server-form');
    if (form) form.hidden = true;
}

function renderMCPServers() {
    const container = document.getElementById('mcp-servers-container');
    if (!container) return;
    container.innerHTML = '';
    if (!tempMCPServers.length) {
        const empty = document.createElement('div');
        empty.className = 'mcp-server-empty';
        empty.textContent = '暂无 MCP 服务器。点击「添加 MCP 服务器」配置本地命令。';
        container.appendChild(empty);
        return;
    }
    tempMCPServers.forEach(server => {
        const item = document.createElement('div');
        item.className = 'mcp-server-item' + (server.enabled === false ? ' disabled' : '');
        item.dataset.mcpId = server.id;
        const args = Array.isArray(server.args) ? server.args : [];
        const summary = [server.command || '', ...args].join(' ').trim() || '—';
        item.innerHTML = `
            <div class="mcp-server-header">
                <div class="mcp-server-title">
                    <span class="mcp-status-dot ${server.enabled !== false && server.status === 'available' ? 'status-online' : 'status-offline'}"></span>
                    <strong class="mcp-server-name">${escapeHtml(server.name || server.id || '未命名')}</strong>
                    <span class="mcp-server-serverName">${escapeHtml(server.serverName || '')}</span>
                    <span class="mcp-server-type">本地命令</span>
                    <span class="mcp-server-status">${escapeHtml(mcpStatusText(server))}</span>
                </div>
                <label class="mcp-server-enabled-label"><input type="checkbox" class="mcp-server-enabled" ${server.enabled !== false ? 'checked' : ''}> 启用</label>
            </div>
            <div class="mcp-server-command">${escapeHtml(summary)}</div>
            ${server.cwd ? `<div class="mcp-server-cwd">工作目录：${escapeHtml(server.cwd)}</div>` : ''}
            ${server.lastError ? `<div class="mcp-server-error">最近错误：${escapeHtml(server.lastError)}</div>` : ''}
            <div class="mcp-server-actions">
                <button type="button" class="btn btn-ghost btn-sm mcp-server-edit">编辑</button>
                <button type="button" class="btn btn-ghost btn-sm mcp-server-test">测试连接</button>
                <button type="button" class="btn btn-ghost btn-sm mcp-server-delete">删除</button>
            </div>
            <div class="mcp-server-result"></div>
        `;
        item.querySelector('.mcp-server-edit').addEventListener('click', () => openMcpServerForm(server));
        item.querySelector('.mcp-server-delete').addEventListener('click', () => deleteMcpServerFromSettings(server));
        item.querySelector('.mcp-server-test').addEventListener('click', () => testSavedMcpServer(server.id, item));
        item.querySelector('.mcp-server-enabled').addEventListener('change', event => {
            void setMcpServerEnabledFromSettings(server, event.target.checked, item);
        });
        container.appendChild(item);
    });
}

function openMcpServerForm(server) {
    mcpEditingServerId = server ? server.id : null;
    const form = document.getElementById('mcp-server-form');
    if (!form) return;
    const title = document.getElementById('mcp-server-form-title');
    if (title) title.textContent = server ? '编辑 MCP 服务器' : '添加 MCP 服务器';
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.value = value == null ? '' : value; };
    set('mcp-server-form-name', server ? server.name : '');
    set('mcp-server-form-serverName', server ? server.serverName : '');
    set('mcp-server-form-command', server ? server.command : '');
    set('mcp-server-form-args', server && Array.isArray(server.args) ? server.args.join('\n') : '');
    set('mcp-server-form-cwd', server ? server.cwd : '');
    const enabled = document.getElementById('mcp-server-form-enabled');
    if (enabled) enabled.checked = server ? server.enabled !== false : true;
    const result = document.getElementById('mcp-server-form-result');
    if (result) { result.textContent = ''; result.className = 'mcp-server-result'; }
    form.hidden = false;
}

function closeMcpServerForm() {
    mcpEditingServerId = null;
    const form = document.getElementById('mcp-server-form');
    if (form) form.hidden = true;
}

function collectMcpServerForm() {
    const get = id => { const el = document.getElementById(id); return el ? el.value : ''; };
    const args = String(get('mcp-server-form-args') || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const enabledEl = document.getElementById('mcp-server-form-enabled');
    const payload = {
        name: String(get('mcp-server-form-name') || '').trim(),
        serverName: String(get('mcp-server-form-serverName') || '').trim(),
        command: String(get('mcp-server-form-command') || '').trim(),
        args,
        cwd: String(get('mcp-server-form-cwd') || '').trim(),
        enabled: enabledEl ? enabledEl.checked !== false : true
    };
    if (mcpEditingServerId) payload.id = mcpEditingServerId;
    if (!payload.serverName) delete payload.serverName;
    return payload;
}

function setMcpFormResult(text, ok) {
    const el = document.getElementById('mcp-server-form-result');
    if (!el) return;
    el.textContent = text;
    el.className = 'mcp-server-result ' + (ok ? 'ok' : 'fail');
}

async function saveMcpServerFromForm() {
    const payload = collectMcpServerForm();
    try {
        const result = await window.api.saveMcpServer(payload);
        if (!result || result.ok !== true) {
            setMcpFormResult(mcpResultText(result), false);
            return;
        }
        await initMCPSettings();
        closeMcpServerForm();
        if (typeof showNotification === 'function') showNotification('已保存 MCP 服务器：' + ((result.server && result.server.name) || payload.name), 'success', 3000);
        await refreshMcpSelectorServers();
        syncMcpSelector();
    } catch (error) {
        setMcpFormResult('保存失败：' + (error && error.message ? error.message : error), false);
    }
}

async function testMcpServerFromForm() {
    // Editing an existing server: always probe the current unsaved form draft
    // (memory-only, still native-confirmed), never the previously saved config.
    const payload = collectMcpServerForm();
    delete payload.id;
    setMcpFormResult('测试中…', true);
    try {
        const result = await window.api.probeMcpServer(payload);
        setMcpFormResult(mcpResultText(result), !!(result && result.ok));
    } catch (error) {
        setMcpFormResult('测试失败：' + (error && error.message ? error.message : error), false);
    }
}

async function testSavedMcpServer(id, item) {
    const out = item && item.querySelector ? item.querySelector('.mcp-server-result') : null;
    if (out) out.textContent = '测试中…';
    let text = '';
    let ok = false;
    try {
        const result = await window.api.probeMcpServer({ id });
        ok = !!(result && result.ok === true);
        text = mcpResultText(result);
    } catch (error) {
        text = '测试失败：' + (error && error.message ? error.message : error);
    }
    if (out) out.textContent = text;
    await initMCPSettings();
    // v2.1.1 UI review: initMCPSettings() rebuilds the list; re-attach the
    // probe result to the fresh item so tool names / latency / error reason stay visible.
    const fresh = Array.from(document.querySelectorAll('.mcp-server-item'))
        .find(el => el.dataset && el.dataset.mcpId === String(id));
    const freshOut = fresh && fresh.querySelector ? fresh.querySelector('.mcp-server-result') : null;
    if (freshOut) {
        freshOut.textContent = text;
        freshOut.className = 'mcp-server-result ' + (ok ? 'ok' : 'fail');
    }
}

function deleteMcpServerFromSettings(server) {
    const go = async () => {
        try {
            const result = await window.api.deleteMcpServer({ id: server.id });
            if (!result || result.ok !== true) {
                if (typeof showNotification === 'function') showNotification((result && result.error) || '删除 MCP 服务器失败', 'error');
                return;
            }
            await initMCPSettings();
            await refreshMcpSelectorServers();
            syncMcpSelector();
            if (typeof showNotification === 'function') showNotification('已删除 MCP 服务器：' + (server.name || server.id), 'info', 3000);
        } catch (error) {
            if (typeof showNotification === 'function') showNotification('删除失败：' + (error && error.message ? error.message : error), 'error');
        }
    };
    const message = '确认删除 MCP 服务器「' + (server.name || server.id) + '」？引用它的对话选择会被清除。';
    if (typeof showConfirmDialog === 'function') showConfirmDialog(message, () => { void go(); }, null, { confirmText: '删除' });
    else if (typeof window !== 'undefined' && typeof window.confirm === 'function' && window.confirm(message)) void go();
}

async function setMcpServerEnabledFromSettings(server, enabled, item) {
    try {
        const result = await window.api.setMcpServerEnabled({ id: server.id, enabled });
        if (!result || result.ok !== true) {
            if (typeof showNotification === 'function') showNotification((result && result.error) || '切换 MCP 服务器状态失败', 'warning', 4000);
            await initMCPSettings();
            return;
        }
        await initMCPSettings();
        await refreshMcpSelectorServers();
        syncMcpSelector();
    } catch (error) {
        if (typeof showNotification === 'function') showNotification('切换失败：' + (error && error.message ? error.message : error), 'error');
        await initMCPSettings();
    }
}

// ---------------- per-chat MCP selector ----------------

async function refreshMcpSelectorServers() {
    mcpSelectorServers = await loadMcpServerList();
    return mcpSelectorServers;
}

function syncMcpSelector() {
    const control = document.getElementById('agent-mcp-control');
    const btn = document.getElementById('agent-mcp-btn');
    const count = document.getElementById('agent-mcp-count');
    const list = document.getElementById('agent-mcp-list');
    const empty = document.getElementById('agent-mcp-empty');
    if (!control) return;
    const chat = (state.chats || []).find(item => item && item.id === state.currentChatId) || null;
    if (!chat || chat.legacyComparison) { control.hidden = true; return; }
    // v2.2 M1 (PRD §14): external engine chats hide the per-chat MCP selector —
    // the external engine manages its own tools, chat-in-one MCP is not forwarded.
    if (typeof isExternalBackendId === 'function' && isExternalBackendId(chat.backend)) { control.hidden = true; return; }
    control.hidden = false;
    const enabled = (mcpSelectorServers || []).filter(s => s && s.enabled !== false);
    const ids = new Set(enabled.map(s => String(s.id)));
    const rawSelected = Array.isArray(chat.mcpServerIds) ? chat.mcpServerIds : [];
    const selected = rawSelected.map(String).filter(id => ids.has(id));
    if (selected.length !== rawSelected.length) {
        chat.mcpServerIds = selected;
        if (typeof saveChats === 'function') { try { void saveChats(); } catch (_) {} }
    }
    if (count) { count.textContent = String(selected.length); count.hidden = selected.length === 0; }
    if (btn) btn.setAttribute('aria-label', '本对话 MCP 服务器（已选 ' + selected.length + '）');
    if (list) {
        list.innerHTML = '';
        for (const server of enabled) {
            const label = document.createElement('label');
            label.className = 'agent-mcp-option';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.className = 'agent-mcp-option-input';
            input.dataset.serverId = String(server.id);
            input.checked = selected.includes(String(server.id));
            label.appendChild(input);
            const span = document.createElement('span');
            span.textContent = (server.name || server.serverName || server.id);
            label.appendChild(span);
            list.appendChild(label);
        }
        if (empty) empty.hidden = enabled.length > 0;
    }
}

function toggleMcpSelector() {
    const menu = document.getElementById('agent-mcp-menu');
    const btn = document.getElementById('agent-mcp-btn');
    if (!menu) return;
    const next = menu.hidden;
    menu.hidden = !next;
    if (btn) btn.setAttribute('aria-expanded', String(next));
    if (next) { void refreshMcpSelectorServers().then(syncMcpSelector); }
}

function closeMcpSelectorMenu() {
    const menu = document.getElementById('agent-mcp-menu');
    const btn = document.getElementById('agent-mcp-btn');
    if (menu) menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
}

function setMcpServerForCurrentChat(serverId, checked) {
    const chat = (state.chats || []).find(item => item && item.id === state.currentChatId);
    if (!chat) return;
    const next = new Set((Array.isArray(chat.mcpServerIds) ? chat.mcpServerIds : []).map(String));
    if (checked) next.add(String(serverId)); else next.delete(String(serverId));
    chat.mcpServerIds = Array.from(next);
    if (typeof saveChats === 'function') { try { void saveChats(); } catch (_) {} }
    syncMcpSelector();
}

function initMcpSelector() {
    if (!mcpSelectorBound) {
        mcpSelectorBound = true;
        document.addEventListener('click', (event) => {
            const target = event.target;
            if (!target || typeof target.closest !== 'function') return;
            if (target.closest('#agent-mcp-btn')) { event.preventDefault(); event.stopPropagation(); toggleMcpSelector(); return; }
            const box = target.closest('.agent-mcp-option-input');
            if (box) { setMcpServerForCurrentChat(box.dataset.serverId, box.checked); return; }
            if (!target.closest('#agent-mcp-control')) closeMcpSelectorMenu();
        });
    }
    return refreshMcpSelectorServers().then(() => syncMcpSelector());
}

// Legacy no-op retained for callers in old settings code.
function saveCurrentMCPServerData() {}
