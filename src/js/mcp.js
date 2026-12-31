// mcp.js - v2.1.1 MCP 管理 UI（设置页）与按对话 MCP 选择器

let tempMCPServers = [];
let mcpEditingServerId = null;
let mcpSelectorServers = [];
let mcpSelectorBound = false;
let mcpSettingsBound = false;
let mcpFormCredentialStatus = {};

function bindMcpSettingsEvents() {
    if (mcpSettingsBound) return;
    mcpSettingsBound = true;
    const add = document.getElementById('mcp-add-server-btn');
    if (add) add.addEventListener('click', () => openMcpServerForm(null));
    const jsonBtn = document.getElementById('mcp-json-import-btn');
    if (jsonBtn) jsonBtn.addEventListener('click', toggleMcpJsonImportPanel);
    const jsonCancel = document.getElementById('mcp-json-import-cancel');
    if (jsonCancel) jsonCancel.addEventListener('click', closeMcpJsonImportPanel);
    const jsonSubmit = document.getElementById('mcp-json-import-submit');
    if (jsonSubmit) jsonSubmit.addEventListener('click', () => { void importMcpServersFromJson(); });
    const jsonPreview = document.getElementById('mcp-json-import-preview');
    if (jsonPreview) jsonPreview.addEventListener('click', () => { void previewMcpServersJsonImport(); });
    const save = document.getElementById('mcp-server-form-save');
    if (save) save.addEventListener('click', () => { void saveMcpServerFromForm(); });
    const test = document.getElementById('mcp-server-form-test');
    if (test) test.addEventListener('click', () => { void testMcpServerFromForm(); });
    const cancel = document.getElementById('mcp-server-form-cancel');
    if (cancel) cancel.addEventListener('click', closeMcpServerForm);
    const transport = document.getElementById('mcp-server-form-transport');
    if (transport) transport.addEventListener('change', updateMcpFormTransportFields);
}

function mcpStatusText(server) {
    if (server.enabled === false) return '已禁用';
    if (server.status === 'waiting-credentials') return '等待凭据';
    if (server.status === 'available') return '可用' + (Number.isFinite(server.toolCount) ? '（' + server.toolCount + ' 个工具）' : '');
    if (server.status === 'unavailable') return '不可用';
    return '未测试';
}

function mcpTransportLabel(server) {
    return server && server.transport === 'streamable-http' ? 'Streamable HTTP' : '本地命令';
}

function mcpCredentialSummary(server) {
    const refs = Array.isArray(server && server.credentialRefs) ? server.credentialRefs : [];
    if (!refs.length) return '';
    return refs.map(ref => (ref.name || '') + (ref.hasValue ? '（已配置）' : '（未配置）')).join('、');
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
        empty.textContent = '暂无 MCP 服务器。点击「添加 MCP 服务器」配置本地命令或远程 Streamable HTTP 地址。';
        container.appendChild(empty);
        return;
    }
    tempMCPServers.forEach(server => {
        const item = document.createElement('div');
        item.className = 'mcp-server-item' + (server.enabled === false ? ' disabled' : '');
        item.dataset.mcpId = server.id;
        item.dataset.transport = server.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
        const args = Array.isArray(server.args) ? server.args : [];
        const isHttp = server.transport === 'streamable-http';
        const summary = isHttp
            ? (server.url || '—')
            : ([server.command || '', ...args].join(' ').trim() || '—');
        const credentialSummary = mcpCredentialSummary(server);
        item.innerHTML = `
            <div class="mcp-server-header">
                <div class="mcp-server-title">
                    <span class="mcp-status-dot ${server.enabled !== false && server.status === 'available' ? 'status-online' : 'status-offline'}"></span>
                    <strong class="mcp-server-name">${escapeHtml(server.name || server.id || '未命名')}</strong>
                    <span class="mcp-server-serverName">${escapeHtml(server.serverName || '')}</span>
                    <span class="mcp-server-type">${escapeHtml(mcpTransportLabel(server))}</span>
                    <span class="mcp-server-status">${escapeHtml(mcpStatusText(server))}</span>
                </div>
                <label class="mcp-server-enabled-label"><input type="checkbox" class="mcp-server-enabled" ${server.enabled !== false ? 'checked' : ''}> 启用</label>
            </div>
            <div class="mcp-server-command">${escapeHtml(summary)}</div>
            ${server.cwd ? `<div class="mcp-server-cwd">工作目录：${escapeHtml(server.cwd)}</div>` : ''}
            ${credentialSummary ? `<div class="mcp-server-credentials">凭据引用：${escapeHtml(credentialSummary)}</div>` : ''}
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
    set('mcp-server-form-transport', server && server.transport === 'streamable-http' ? 'streamable-http' : 'stdio');
    set('mcp-server-form-command', server ? server.command : '');
    set('mcp-server-form-args', server && Array.isArray(server.args) ? server.args.join('\n') : '');
    set('mcp-server-form-cwd', server ? server.cwd : '');
    const envRefs = server && server.envRefs && typeof server.envRefs === 'object' ? server.envRefs : {};
    set('mcp-server-form-env', Object.entries(envRefs).map(([key, value]) => key + '=' + value).join('\n'));
    set('mcp-server-form-url', server ? server.url || '' : '');
    const headerRefs = server && server.headerRefs && typeof server.headerRefs === 'object' ? server.headerRefs : {};
    set('mcp-server-form-headers', Object.entries(headerRefs).map(([key, value]) => key + ': ' + value).join('\n'));
    set('mcp-server-form-timeoutMs', server && server.timeoutMs ? String(server.timeoutMs) : '');
    set('mcp-server-form-startupTimeoutMs', server && server.startupTimeoutMs ? String(server.startupTimeoutMs) : '');
    set('mcp-server-form-closeTimeoutMs', server && server.closeTimeoutMs ? String(server.closeTimeoutMs) : '');
    // Credential values are write-only: never prefill or echo stored values.
    set('mcp-server-form-credentials', '');
    const enabled = document.getElementById('mcp-server-form-enabled');
    if (enabled) enabled.checked = server ? server.enabled !== false : true;
    mcpFormCredentialStatus = {};
    for (const ref of (Array.isArray(server && server.credentialRefs) ? server.credentialRefs : [])) {
        if (ref && ref.name) mcpFormCredentialStatus[ref.name] = !!ref.hasValue;
    }
    updateMcpFormTransportFields();
    renderMcpFormCredentialStatus();
    const result = document.getElementById('mcp-server-form-result');
    if (result) { result.textContent = ''; result.className = 'mcp-server-result'; }
    form.hidden = false;
}

function updateMcpFormTransportFields() {
    const select = document.getElementById('mcp-server-form-transport');
    const isHttp = !!(select && select.value === 'streamable-http');
    const stdioFields = document.getElementById('mcp-server-form-stdio-fields');
    const httpFields = document.getElementById('mcp-server-form-http-fields');
    if (stdioFields) stdioFields.hidden = isHttp;
    if (httpFields) httpFields.hidden = !isHttp;
}

function renderMcpFormCredentialStatus() {
    const container = document.getElementById('mcp-server-form-credential-status');
    if (!container) return;
    container.innerHTML = '';
    const names = Object.keys(mcpFormCredentialStatus);
    if (!names.length) return;
    const label = document.createElement('span');
    label.className = 'mcp-credential-status-label';
    label.textContent = '已引用凭据：';
    container.appendChild(label);
    for (const name of names) {
        const configured = !!mcpFormCredentialStatus[name];
        const chip = document.createElement('span');
        chip.className = 'mcp-credential-chip' + (configured ? ' configured' : ' missing');
        chip.dataset.credentialName = name;
        chip.textContent = name + (configured ? '（已配置，不可查看）' : '（未配置）');
        container.appendChild(chip);
        if (configured) {
            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'btn btn-ghost btn-sm mcp-credential-clear';
            clearBtn.dataset.credentialName = name;
            clearBtn.textContent = '清除';
            clearBtn.addEventListener('click', () => { void clearMcpCredentialFromForm(name); });
            container.appendChild(clearBtn);
        }
    }
}

async function clearMcpCredentialFromForm(name) {
    try {
        const result = await window.api.clearMcpCredential({ name });
        if (!result || result.ok !== true) {
            setMcpFormResult((result && result.error) || '清除凭据失败', false);
            return;
        }
        mcpFormCredentialStatus[name] = false;
        renderMcpFormCredentialStatus();
        if (typeof showNotification === 'function') showNotification('已清除凭据引用：' + name + '（下次连接将等待重新填写）', 'info', 3000);
    } catch (error) {
        setMcpFormResult('清除凭据失败：' + (error && error.message ? error.message : error), false);
    }
}

function closeMcpServerForm() {
    mcpEditingServerId = null;
    const form = document.getElementById('mcp-server-form');
    if (form) form.hidden = true;
}

function parseMcpKeyValueLines(text, separator, label) {
    const out = {};
    const lines = String(text || '').split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const index = line.indexOf(separator);
        if (index <= 0) throw new Error(label + '格式无效（缺少「' + separator + '」）：' + line);
        const key = line.slice(0, index).trim();
        const value = line.slice(index + separator.length).trim();
        if (!key) throw new Error(label + '格式无效：' + line);
        out[key] = value;
    }
    return out;
}

function collectMcpServerForm() {
    const get = id => { const el = document.getElementById(id); return el ? el.value : ''; };
    const transport = String(get('mcp-server-form-transport') || 'stdio') === 'streamable-http' ? 'streamable-http' : 'stdio';
    const enabledEl = document.getElementById('mcp-server-form-enabled');
    const payload = {
        name: String(get('mcp-server-form-name') || '').trim(),
        serverName: String(get('mcp-server-form-serverName') || '').trim(),
        transport,
        enabled: enabledEl ? enabledEl.checked !== false : true
    };
    if (transport === 'streamable-http') {
        payload.url = String(get('mcp-server-form-url') || '').trim();
        payload.headers = parseMcpKeyValueLines(get('mcp-server-form-headers'), ':', '请求头');
    } else {
        payload.command = String(get('mcp-server-form-command') || '').trim();
        payload.args = String(get('mcp-server-form-args') || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        payload.cwd = String(get('mcp-server-form-cwd') || '').trim();
        payload.env = parseMcpKeyValueLines(get('mcp-server-form-env'), '=', '环境变量');
    }
    const timeoutFields = [
        ['timeoutMs', 'mcp-server-form-timeoutMs'],
        ['startupTimeoutMs', 'mcp-server-form-startupTimeoutMs'],
        ['closeTimeoutMs', 'mcp-server-form-closeTimeoutMs']
    ];
    for (const [field, id] of timeoutFields) {
        const raw = String(get(id) || '').trim();
        if (raw === '') continue;
        const number = Number(raw);
        if (!Number.isFinite(number) || number <= 0) throw new Error(field + ' 必须是正数（毫秒）');
        payload[field] = number;
    }
    const credentialValues = parseMcpKeyValueLines(get('mcp-server-form-credentials'), '=', '凭据');
    if (Object.keys(credentialValues).length) payload.credentials = credentialValues;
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

function toggleMcpJsonImportPanel() {
    const panel = document.getElementById('mcp-json-import-panel');
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
        closeMcpServerForm();
        const ta = document.getElementById('mcp-json-import-text');
        if (ta && typeof ta.focus === 'function') ta.focus();
    }
}

function closeMcpJsonImportPanel() {
    const panel = document.getElementById('mcp-json-import-panel');
    if (panel) panel.hidden = true;
}

function renderMcpJsonImportRows(entries, kind) {
    const list = document.getElementById('mcp-json-import-list');
    if (!list) return;
    list.innerHTML = '';
    (entries || []).forEach(entry => {
        const row = document.createElement('div');
        row.style.marginTop = '4px';
        const color = kind === 'ok' || entry.ok === true ? 'var(--success-color, #16a34a)' : (entry.code === 'confirm_cancelled' ? 'var(--text-muted)' : 'var(--danger-color, #dc2626)');
        row.style.color = color;
        if (kind === 'preview') {
            const endpoint = entry.transport === 'streamable-http'
                ? ('URL: ' + (entry.url || '') + '；请求头: ' + ((entry.headerKeys || []).join(', ') || '无'))
                : ('命令: ' + (entry.command || '') + ' ' + (entry.args || []).join(' ') + '；环境变量: ' + ((entry.envKeys || []).join(', ') || '无'));
            row.textContent = '• ' + (entry.name || '') + ' [' + (entry.serverName || '') + '] ' + (entry.transport === 'streamable-http' ? 'HTTP' : 'stdio') + ' — ' + endpoint
                + (entry.plaintextCount ? ('（' + entry.plaintextCount + ' 个明文值将加密为凭据引用）') : '');
        } else if (kind === 'ok') {
            row.textContent = '✓ 已导入：' + entry.name + '（工具前缀 mcp__' + entry.serverName + '__）'
                + (entry.plaintextCount ? ('，已加密保存 ' + entry.plaintextCount + ' 个凭据') : '');
        } else {
            row.textContent = '✗ 未导入：' + (entry.name || '未命名') + ' — ' + (entry.error || '未知原因') + (entry.code ? ' [' + entry.code + ']' : '');
        }
        list.appendChild(row);
    });
}

async function previewMcpServersJsonImport() {
    const ta = document.getElementById('mcp-json-import-text');
    const resultEl = document.getElementById('mcp-json-import-result');
    const json = ta ? ta.value : '';
    if (!window.api || typeof window.api.previewMcpServersJson !== 'function') return;
    try {
        const res = await window.api.previewMcpServersJson({ json });
        if (!res || res.ok !== true) {
            if (resultEl) { resultEl.textContent = (res && res.error) || 'JSON 解析失败'; resultEl.className = 'mcp-server-result fail'; }
            const list = document.getElementById('mcp-json-import-list'); if (list) list.innerHTML = '';
            return;
        }
        const valid = (res.items || []).filter(i => i.ok);
        const invalid = (res.items || []).filter(i => !i.ok);
        if (resultEl) {
            resultEl.textContent = '格式检查完成：' + valid.length + ' 个有效' + (invalid.length ? ('，' + invalid.length + ' 个有问题') : '') + '。点击「导入并保存」后逐个系统确认。';
            resultEl.className = 'mcp-server-result ' + (invalid.length ? 'fail' : 'ok');
        }
        renderMcpJsonImportRows([...valid, ...invalid], 'preview');
    } catch (error) {
        if (resultEl) { resultEl.textContent = '检查失败：' + (error && error.message ? error.message : error); resultEl.className = 'mcp-server-result fail'; }
    }
}

async function importMcpServersFromJson() {
    const ta = document.getElementById('mcp-json-import-text');
    const submitBtn = document.getElementById('mcp-json-import-submit');
    const resultEl = document.getElementById('mcp-json-import-result');
    const json = ta ? ta.value : '';
    if (!json.trim()) {
        if (resultEl) { resultEl.textContent = '请先粘贴 JSON 配置'; resultEl.className = 'mcp-server-result fail'; }
        return;
    }
    if (!window.api || typeof window.api.importMcpServersJson !== 'function') return;
    if (submitBtn) submitBtn.disabled = true;
    if (resultEl) { resultEl.textContent = '正在导入，请在弹出的系统确认窗口中逐个确认…'; resultEl.className = 'mcp-server-result'; }
    try {
        const res = await window.api.importMcpServersJson({ json });
        const imported = Array.isArray(res && res.imported) ? res.imported : [];
        const failed = Array.isArray(res && res.failed) ? res.failed : [];
        if (res && (res.code === 'invalid_json' || res.code === 'empty_json' || res.code === 'no_servers' || res.code === 'invalid_root') && !imported.length && !failed.length) {
            if (resultEl) { resultEl.textContent = res.error || 'JSON 解析失败'; resultEl.className = 'mcp-server-result fail'; }
            return;
        }
        if (resultEl) {
            resultEl.textContent = '导入完成：成功 ' + imported.length + ' 个，未导入 ' + failed.length + ' 个。' + (failed.some(f => f.code === 'confirm_cancelled') ? '（取消的服务器可在文本框中修改后重新导入）' : '');
            resultEl.className = 'mcp-server-result ' + (imported.length && !failed.length ? 'ok' : (imported.length ? 'warn' : 'fail'));
        }
        await initMCPSettings();
        // Keep textarea content only when there are failed/cancelled items to retry.
        if (!failed.length && ta) ta.value = '';
        await refreshMcpSelectorServers();
        syncMcpSelector();
        if (typeof showNotification === 'function') {
            showNotification('JSON 导入完成：新增 ' + imported.length + ' 个 MCP 服务器' + (failed.length ? ('，' + failed.length + ' 个未导入') : ''), imported.length ? 'success' : 'info', 3500);
        }
        renderMcpJsonImportRows([...imported.map(i => ({ ...i, ok: true })), ...failed], 'mixed');
    } catch (error) {
        if (resultEl) { resultEl.textContent = '导入失败：' + (error && error.message ? error.message : error); resultEl.className = 'mcp-server-result fail'; }
    } finally {
        if (submitBtn) submitBtn.disabled = false;
    }
}

async function saveMcpServerFromForm() {
    let payload;
    try { payload = collectMcpServerForm(); }
    catch (error) { setMcpFormResult(error && error.message ? error.message : String(error), false); return; }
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
    let payload;
    try { payload = collectMcpServerForm(); }
    catch (error) { setMcpFormResult(error && error.message ? error.message : String(error), false); return; }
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

// Global MCP behavior: all configured & enabled MCP servers apply to every
// built-in chat (per-chat selector removed from header). Tool calls still ask.
function getEnabledMcpServerIds() {
    return (Array.isArray(mcpSelectorServers) ? mcpSelectorServers : [])
        .filter(s => s && s.enabled !== false && s.id)
        .map(s => String(s.id)).slice(0, 32);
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
