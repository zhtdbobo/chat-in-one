// companions.js - Expert Roles modal (plugin-like enable/on-demand catalog).
// Replaces legacy custom companion CRUD. Keeps openCompanionsManager /
// closeCompanionsManager entry names used by sidebar, settings and closeAllModals.

const agencyPageFilter = { query: '', division: 'all', enabled: 'all' };
let agencyPreviewRoleId = null;

function closeCompanionsManager() {
    closeAgencyPromptPreview();
    if (typeof closeSettings === 'function') { try { closeSettings(); } catch (_) {} }
}

let agencyTabLoadPromise = null;
async function loadAndRenderAgencyTab() {
    const pane = document.getElementById('tab-agency');
    if (!pane) return;
    bindAgencyPageEvents(pane);
    const grid = document.getElementById('agency-cards-grid');
    if (!getAgencyCatalogCache() && grid) grid.innerHTML = '<div class="agency-loading-tip">正在加载角色库…</div>';
    if (!agencyTabLoadPromise) {
        agencyTabLoadPromise = loadAgencyCatalog(true).finally(() => { agencyTabLoadPromise = null; });
    }
    await agencyTabLoadPromise;
    renderAgencyPageMeta();
    renderAgencyCards();
}

function bindAgencySettingsTabOnce() {
    if (typeof document === 'undefined' || document.__agencyTabSwitchBound) return;
    const tab = document.querySelector('.settings-tab[data-tab="tab-agency"]');
    if (!tab) return;
    document.__agencyTabSwitchBound = true;
    tab.addEventListener('click', () => { void loadAndRenderAgencyTab(); });
    const search = document.getElementById('agency-search-input');
    // Inside settings-form: Enter in search box must NOT submit/save settings form.
    if (search && !search.__enterGuardBound) {
        search.__enterGuardBound = true;
        search.addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
    }
}

async function openCompanionsManager() {
    if (typeof closeAbout === 'function') { try { closeAbout(); } catch (_) {} }
    const settingsModal = document.getElementById('settings-modal');
    const settingsOpen = settingsModal && settingsModal.style.display !== 'none' && settingsModal.style.display !== '';
    if (!settingsOpen && typeof openSettings === 'function') openSettings();
    bindAgencySettingsTabOnce();
    const tab = document.querySelector('.settings-tab[data-tab="tab-agency"]');
    if (tab && !tab.classList.contains('active')) tab.click();
    else await loadAndRenderAgencyTab();
}

async function useAgencyRoleNow(id) {
    const catalog = getAgencyCatalogCache();
    const item = catalog && Array.isArray(catalog.agents) ? catalog.agents.find(a => a.id === id) : null;
    if (item && !item.enabled && window.api && typeof window.api.setAgencyAgentEnabled === 'function') {
        const res = await window.api.setAgencyAgentEnabled({ id, enabled: true });
        if (!res || !res.ok) throw new Error((res && res.error) || '启用失败');
        updateAgencyEnabledInCache(id, true);
    }
    const ok = await applyAgencyRoleToCurrentChat(id);
    if (ok) {
        closeAgencyPromptPreview();
        if (typeof closeSettings === 'function') closeSettings();
        if (typeof showNotification === 'function') {
            showNotification('已为本对话启用专家：' + ((item && item.nameLabel) || id), 'success', 2400);
        }
    }
    return ok;
}

function closeAgencyPromptPreview() {
    agencyPreviewRoleId = null;
    const m = document.getElementById('agency-prompt-modal');
    if (m) m.style.display = 'none';
}

function bindAgencyPromptModalEvents() {
    const m = document.getElementById('agency-prompt-modal');
    if (!m || m.__promptBound) return;
    m.__promptBound = true;
    const close = () => closeAgencyPromptPreview();
    const b1 = document.getElementById('agency-prompt-close');
    const b2 = document.getElementById('agency-prompt-close-2');
    if (b1) b1.addEventListener('click', close);
    if (b2) b2.addEventListener('click', close);
    m.addEventListener('click', e => { if (e.target === m) close(); });

    const copyBtn = document.getElementById('agency-prompt-copy');
    if (copyBtn) {
        copyBtn.addEventListener('click', async () => {
            const pre = document.getElementById('agency-prompt-content');
            const text = pre ? pre.textContent || '' : '';
            if (!text || text === '正在加载提示词…') return;
            let ok = false;
            try { await navigator.clipboard.writeText(text); ok = true; } catch (_) {}
            if (!ok) {
                try {
                    const ta = document.createElement('textarea');
                    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
                    document.body.appendChild(ta); ta.select();
                    ok = document.execCommand('copy');
                    document.body.removeChild(ta);
                } catch (_) {}
            }
            if (typeof showNotification === 'function') {
                showNotification(ok ? '提示词已复制到剪贴板' : '复制失败，请手动全选复制', ok ? 'success' : 'warning', 2200);
            }
        });
    }

    const useBtn = document.getElementById('agency-prompt-use');
    if (useBtn) {
        useBtn.addEventListener('click', async () => {
            const id = agencyPreviewRoleId;
            if (!id || useBtn.disabled) return;
            useBtn.disabled = true;
            try { await useAgencyRoleNow(id); }
            catch (err) {
                if (typeof showNotification === 'function') showNotification('操作失败：' + (err?.message || err), 'error');
            } finally {
                useBtn.disabled = false;
            }
        });
    }
}

async function openAgencyPromptPreview(roleId) {
    const m = document.getElementById('agency-prompt-modal');
    if (!m) return;
    bindAgencyPromptModalEvents();
    agencyPreviewRoleId = roleId;
    m.style.display = 'flex';
    const pre = document.getElementById('agency-prompt-content');
    const title = document.getElementById('agency-prompt-title');
    const sub = document.getElementById('agency-prompt-subtitle');
    const useBtn = document.getElementById('agency-prompt-use');
    if (pre) pre.textContent = '正在加载提示词…';
    if (title) title.textContent = '角色提示词预览';
    if (sub) sub.textContent = '';
    if (useBtn) useBtn.disabled = true;

    const detail = await getAgencyRoleDetail(roleId);
    if (agencyPreviewRoleId !== roleId) return; // closed or switched meanwhile
    if (!detail || !detail.prompt) {
        if (pre) pre.textContent = '未找到该角色的提示词内容。';
        return;
    }
    if (title) title.textContent = (detail.emoji ? detail.emoji + ' ' : '') + detail.name;
    if (sub) sub.textContent = detail.divisionLabel + (detail.originalName ? ' · ' + detail.originalName : '') + ' · ' + detail.prompt.length + ' 字符';
    if (pre) pre.textContent = detail.prompt;
    if (useBtn) {
        useBtn.disabled = false;
        useBtn.textContent = detail.enabled ? '用于当前对话' : '启用并使用';
    }
}

function bindAgencyPageEvents(modal) {
    if (modal.__agencyPageBound) return;
    modal.__agencyPageBound = true;

    const search = document.getElementById('agency-search-input');
    if (search) {
        search.addEventListener('input', () => {
            agencyPageFilter.query = search.value || '';
            renderAgencyCards();
        });
    }
    const divFilter = document.getElementById('agency-division-filter');
    if (divFilter) {
        divFilter.addEventListener('change', () => {
            agencyPageFilter.division = divFilter.value || 'all';
            renderAgencyCards();
        });
    }
    const enabledFilter = document.getElementById('agency-enabled-filter');
    if (enabledFilter) {
        enabledFilter.addEventListener('change', () => {
            agencyPageFilter.enabled = enabledFilter.value || 'all';
            renderAgencyCards();
        });
    }

    modal.addEventListener('change', async e => {
        const target = e.target;
        if (target && target.classList && target.classList.contains('agency-card-toggle')) {
            const id = target.dataset.id;
            const enabled = target.checked === true;
            target.disabled = true;
            try {
                const res = window.api && typeof window.api.setAgencyAgentEnabled === 'function'
                    ? await window.api.setAgencyAgentEnabled({ id, enabled }) : { ok: false };
                if (res && res.ok) {
                    updateAgencyEnabledInCache(id, enabled);
                    if (enabled) void ensureAgencyPrompts([id]);
                    renderCompanionsList();
                    renderAgencyPageMeta();
                } else if (typeof showNotification === 'function') {
                    showNotification('更新启用状态失败：' + ((res && res.error) || '未知错误'), 'error');
                }
            } finally {
                renderAgencyCards();
            }
        }
    });

    modal.addEventListener('click', async e => {
        const target = e.target;
        const previewBtn = target && target.closest ? target.closest('[data-preview-id]') : null;
        if (previewBtn) {
            await openAgencyPromptPreview(previewBtn.dataset.previewId);
            return;
        }
        const btn = target && target.closest ? target.closest('[data-use-id]') : null;
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        try { await useAgencyRoleNow(btn.dataset.useId); }
        catch (err) {
            if (typeof showNotification === 'function') showNotification('操作失败：' + (err?.message || err), 'error');
        } finally {
            renderAgencyCards();
        }
    });

    const updateBtn = document.getElementById('agency-update-btn');
    if (updateBtn) {
        updateBtn.addEventListener('click', async () => {
            if (updateBtn.disabled) return;
            const originalHtml = updateBtn.innerHTML;
            updateBtn.disabled = true;
            updateBtn.textContent = '正在拉取上游更新…';
            try {
                const res = window.api && typeof window.api.updateAgencyAgents === 'function'
                    ? await window.api.updateAgencyAgents() : { ok: false, error: '当前环境不支持更新' };
                if (res && res.ok) {
                    clearAgencyPromptCache();
                    await loadAgencyCatalog(true);
                    renderCompanionsList();
                    renderAgencyPageMeta();
                    renderAgencyCards();
                    if (typeof showNotification === 'function') {
                        showNotification('专家角色库已更新（共 ' + (res.count || 0) + ' 个角色' + (res.usedMirror ? '，经加速镜像拉取' : '') + '）', 'success', 3200);
                    }
                } else if (typeof showNotification === 'function') {
                    showNotification('角色库更新失败：' + ((res && res.error) || '请稍后重试') + '（仍可使用当前角色库）', 'warning', 5000);
                }
            } catch (err) {
                if (typeof showNotification === 'function') showNotification('角色库更新失败：' + (err?.message || err), 'error');
            } finally {
                updateBtn.disabled = false;
                updateBtn.innerHTML = originalHtml;
            }
        });
    }

    const resetBtn = document.getElementById('agency-reset-btn');
    if (resetBtn) {
        resetBtn.addEventListener('click', async () => {
            if (resetBtn.disabled) return;
            resetBtn.disabled = true;
            try {
                const res = window.api && typeof window.api.resetAgencyAgents === 'function'
                    ? await window.api.resetAgencyAgents() : { ok: false };
                if (res && res.ok) {
                    clearAgencyPromptCache();
                    await loadAgencyCatalog(true);
                    renderCompanionsList();
                    renderAgencyPageMeta();
                    renderAgencyCards();
                    if (typeof showNotification === 'function') showNotification('已恢复为软件内置的角色库', 'info', 2500);
                }
            } finally {
                resetBtn.disabled = false;
            }
        });
    }
}

function renderAgencyPageMeta() {
    const catalog = getAgencyCatalogCache();
    const meta = catalog && catalog.meta ? catalog.meta : {};
    const agents = catalog && Array.isArray(catalog.agents) ? catalog.agents : [];
    const enabledCount = agents.filter(a => a.enabled).length;

    const totalEl = document.getElementById('agency-total-count');
    const enabledEl = document.getElementById('agency-enabled-count');
    if (totalEl) totalEl.textContent = String(meta.totalCount || agents.length || 0);
    if (enabledEl) enabledEl.textContent = String(enabledCount);

    const sourceEl = document.getElementById('agency-source-label');
    if (sourceEl) {
        if (meta.source === 'online-cache') {
            const when = meta.syncedAt ? new Date(meta.syncedAt).toLocaleString() : '';
            sourceEl.textContent = '已在线更新角色库' + (when ? ' · ' + when : '');
        } else {
            sourceEl.textContent = '当前使用内置基线角色库';
        }
    }
    const resetBtn = document.getElementById('agency-reset-btn');
    if (resetBtn) resetBtn.hidden = meta.source !== 'online-cache';

    const divFilter = document.getElementById('agency-division-filter');
    if (divFilter && catalog && Array.isArray(catalog.divisions)) {
        const prev = agencyPageFilter.division;
        const options = ['<option value="all">全部分类</option>']
            .concat(catalog.divisions.map(d => `<option value="${escapeHtml(d.key)}">${escapeHtml(d.labelZh || d.label)}（${d.count}）</option>`));
        divFilter.innerHTML = options.join('');
        divFilter.value = prev && (prev === 'all' || catalog.divisions.some(d => d.key === prev)) ? prev : 'all';
        agencyPageFilter.division = divFilter.value;
    }
}

function renderAgencyCards() {
    const grid = document.getElementById('agency-cards-grid');
    const emptyTip = document.getElementById('agency-empty-tip');
    if (!grid) return;
    const catalog = getAgencyCatalogCache();
    if (!catalog || !Array.isArray(catalog.agents)) {
        grid.innerHTML = '<div class="agency-loading-tip">角色库暂不可用，请重启后重试。</div>';
        if (emptyTip) emptyTip.hidden = true;
        return;
    }
    const divLabels = {};
    const divColors = {};
    for (const d of (catalog.divisions || [])) { divLabels[d.key] = d.labelZh || d.label; divColors[d.key] = d.color; }

    const q = String(agencyPageFilter.query || '').trim().toLowerCase();
    const list = catalog.agents.filter(a => {
        if (agencyPageFilter.division !== 'all' && a.division !== agencyPageFilter.division) return false;
        if (agencyPageFilter.enabled === 'enabled' && !a.enabled) return false;
        if (agencyPageFilter.enabled === 'disabled' && a.enabled) return false;
        if (q) {
            const hay = (String(a.nameLabel || '') + ' ' + String(a.name || '') + ' ' + String(a.descLabel || '')).toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });

    if (emptyTip) emptyTip.hidden = list.length > 0;
    grid.innerHTML = list.map(a => {
        const divName = divLabels[a.division] || a.division;
        const divColor = a.color || divColors[a.division] || '#6366f1';
        const metaLine = a.nameZh && a.name && a.nameZh !== a.name
            ? divName + ' · ' + a.name : divName;
        return '<div class="agency-card' + (a.enabled ? ' enabled' : '') + '" data-role-id="' + escapeHtml(a.id) + '">' +
            '<div class="agency-card-top">' +
                '<span class="agency-emoji" style="background:' + divColor + '18;color:' + divColor + '">' + escapeHtml(a.emoji || '🤖') + '</span>' +
                '<div class="agency-card-title">' + escapeHtml(a.nameLabel || a.name) + '</div>' +
                '<label class="switch" title="' + (a.enabled ? '已启用（点击停用）' : '未启用（点击启用）') + '">' +
                    '<input type="checkbox" class="agency-card-toggle" data-id="' + escapeHtml(a.id) + '"' + (a.enabled ? ' checked' : '') + '>' +
                    '<span class="slider round"></span>' +
                '</label>' +
            '</div>' +
            '<div class="agency-card-meta">' + escapeHtml(metaLine) + '</div>' +
            '<div class="agency-card-desc">' + escapeHtml(a.descLabel || '') + '</div>' +
            '<div class="agency-card-foot">' +
                '<button type="button" class="btn btn-sm btn-ghost" data-preview-id="' + escapeHtml(a.id) + '">预览提示词</button>' +
                '<button type="button" class="btn btn-sm ' + (a.enabled ? 'btn-subtle' : 'btn-ghost') + '" data-use-id="' + escapeHtml(a.id) + '">' +
                    (a.enabled ? '用于当前对话' : '启用并使用') +
                '</button>' +
            '</div>' +
        '</div>';
    }).join('');
}

// Bind settings tab switcher on DOM ready
if (typeof document !== 'undefined' && !document.__agencyInitBound) {
    document.__agencyInitBound = true;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindAgencySettingsTabOnce);
    else setTimeout(bindAgencySettingsTabOnce, 0);
}
