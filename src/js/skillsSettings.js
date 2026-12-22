// v2.5 A: settings page "Skills" tab — list, source badges, enable toggles,
// refresh, invalid definitions and the read-only legacy companions section.
// All untrusted text is written with textContent / dataset only (no innerHTML).
'use strict';

let skillsSettingsLoaded = false;
let skillsSettingsLoading = false;
// v2.5 review: unsaved global-switch draft. Keep the form draft out of
// state.settings so cancelling the settings modal cannot make the renderer
// believe skills are off while the main process still has them enabled.
let skillsGlobalDraft = null;

function skillsSettingsWorkspaceId() {
    try {
        const chats = Array.isArray(state.chats) ? state.chats : [];
        const current = chats.find(chat => chat && chat.id === state.currentChatId) || null;
        if (current && typeof current.workspaceId === 'string' && current.workspaceId) return current.workspaceId;
        if (state.currentChat && typeof state.currentChat.workspaceId === 'string') return state.currentChat.workspaceId;
        if (typeof state.currentWorkspaceId === 'string') return state.currentWorkspaceId;
    } catch (_) { /* renderer state unavailable in tests */ }
    return '';
}

function skillsSourceLabel(source) {
    if (source === 'workspace') return '项目';
    if (source === 'user') return '用户';
    if (source === 'builtin') return '内置';
    if (source === 'legacy') return '旧搭子';
    return String(source || '');
}

function skillsSetText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text == null ? '' : String(text);
    return el;
}

function skillsGlobalEnabled() {
    if (typeof skillsGlobalDraft === 'boolean') return skillsGlobalDraft;
    const skills = state.settings && state.settings.agent && state.settings.agent.skills;
    return !(skills && skills.enabled === false);
}

function applySkillsGlobalState() {
    const enabled = skillsGlobalEnabled();
    const tab = document.getElementById('tab-skills');
    if (tab) tab.dataset.skillsEnabled = enabled ? 'true' : 'false';
    const toggle = document.getElementById('skills-enabled');
    if (toggle) toggle.checked = enabled;
    const note = document.getElementById('skills-global-off-note');
    if (note) note.hidden = enabled;
    if (typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.skill-item-enabled').forEach(input => {
            input.disabled = !enabled;
        });
    }
}

function renderSkillsLegacy() {
    const list = document.getElementById('skills-legacy-list');
    if (!list) return;
    list.textContent = '';
    let all = [];
    try { if (typeof getAllCompanions === 'function') all = getAllCompanions() || []; } catch (_) { all = []; }
    const builtIn = all.filter(item => item && item.isBuiltIn).length;
    const custom = Math.max(0, all.length - builtIn);
    skillsSetText('skills-legacy-count', '内置 ' + builtIn + ' 个 · 自定义 ' + custom + ' 个');
    for (const item of all) {
        if (!item) continue;
        const row = document.createElement('div');
        row.className = 'skill-legacy-item';
        row.dataset.skillName = String(item.name || '').slice(0, 80);
        row.dataset.source = 'legacy';
        if (item.isBuiltIn) row.dataset.builtin = 'true';
        const icon = document.createElement('i');
        icon.className = 'ph ph-sparkle';
        icon.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'skill-legacy-name';
        name.textContent = String(item.name || '');
        const desc = document.createElement('span');
        desc.className = 'skill-legacy-desc';
        desc.textContent = String(item.desc || '');
        row.append(icon, name, desc);
        list.appendChild(row);
    }
}

function renderSkillsList(data) {
    const list = document.getElementById('skills-list');
    if (!list) return;
    list.textContent = '';
    const skills = Array.isArray(data && data.skills) ? data.skills : [];
    const errors = Array.isArray(data && data.errors) ? data.errors : [];
    for (const skill of skills) {
        const name = String(skill.name || '').slice(0, 80);
        const modelInvocable = skill.modelInvocable !== false;
        const enabled = skill.enabled !== false;
        const item = document.createElement('div');
        item.className = 'skill-item';
        item.setAttribute('role', 'listitem');
        item.dataset.skillName = name;
        item.dataset.source = String(skill.source || '');
        item.dataset.enabled = enabled ? 'true' : 'false';
        item.dataset.modelInvocable = modelInvocable ? 'true' : 'false';
        if (!enabled) item.classList.add('is-disabled');

        const main = document.createElement('div');
        main.className = 'skill-item-main';
        const head = document.createElement('div');
        head.className = 'skill-item-head';
        const icon = document.createElement('i');
        icon.className = 'ph ph-lightning skill-item-icon';
        icon.setAttribute('aria-hidden', 'true');
        const nameEl = document.createElement('span');
        nameEl.className = 'skill-item-name';
        nameEl.textContent = name;
        const sourceBadge = document.createElement('span');
        sourceBadge.className = 'skill-source-badge';
        sourceBadge.dataset.source = String(skill.source || '');
        sourceBadge.textContent = skillsSourceLabel(skill.source);
        const modelBadge = document.createElement('span');
        modelBadge.className = 'skill-model-badge';
        modelBadge.dataset.modelInvocable = modelInvocable ? 'true' : 'false';
        modelBadge.textContent = modelInvocable ? '模型可调用' : '模型不可调用';
        if (!modelInvocable) modelBadge.title = 'disable-model-invocation：不进技能目录，模型不能调用';
        const disabledBadge = document.createElement('span');
        disabledBadge.className = 'skill-disabled-badge';
        disabledBadge.textContent = '已停用';
        disabledBadge.hidden = enabled;
        head.append(icon, nameEl, sourceBadge, modelBadge, disabledBadge);

        const descEl = document.createElement('p');
        descEl.className = 'skill-item-desc';
        descEl.textContent = String(skill.description || '（无描述）');
        const metaEl = document.createElement('p');
        metaEl.className = 'skill-item-meta';
        const parts = [];
        if (skill.bodyChars != null) parts.push('正文 ' + Number(skill.bodyChars) + ' 字符');
        const resourceCount = Array.isArray(skill.resources) ? skill.resources.length : 0;
        if (resourceCount > 0) parts.push('资源 ' + resourceCount + ' 个');
        if (parts.length) metaEl.textContent = parts.join(' · ');
        else metaEl.hidden = true;
        main.append(head, descEl, metaEl);

        const label = document.createElement('label');
        label.className = 'switch skill-item-toggle';
        label.title = '启用或停用技能 ' + name;
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'skill-item-enabled';
        checkbox.checked = enabled;
        checkbox.disabled = !skillsGlobalEnabled();
        checkbox.setAttribute('aria-label', '启用技能 ' + name);
        checkbox.addEventListener('change', () => {
            item.dataset.enabled = checkbox.checked ? 'true' : 'false';
            disabledBadge.hidden = checkbox.checked;
            if (checkbox.checked) item.classList.remove('is-disabled'); else item.classList.add('is-disabled');
        });
        const slider = document.createElement('span');
        slider.className = 'slider round';
        label.append(checkbox, slider);
        item.append(main, label);
        list.appendChild(item);
    }

    const empty = document.getElementById('skills-empty');
    if (empty) empty.hidden = skills.length > 0;
    const invalid = document.getElementById('skills-invalid');
    if (invalid) {
        if (errors.length) {
            const shown = errors.slice(0, 5).map(error => (error.name || error.path || '未知') + '（' + (error.message || error.code || '无效') + '）').join('、');
            invalid.textContent = '已忽略 ' + errors.length + ' 个无效技能定义：' + shown + (errors.length > 5 ? ' 等 ' + errors.length + ' 个' : '');
            invalid.hidden = false;
        } else {
            invalid.textContent = '';
            invalid.hidden = true;
        }
    }

    const rootsEl = document.getElementById('skills-roots');
    if (rootsEl) {
        const roots = Array.isArray(data && data.roots) ? data.roots : [];
        if (roots.length) {
            rootsEl.textContent = '发现位置：' + roots.map(root => (root.label || root.source || '') + ' ' + (root.path || '')).join(' · ');
        } else {
            rootsEl.textContent = '发现位置：未选择工作区';
        }
    }
}

function skillsSetStatus(text, stateName) {
    const el = document.getElementById('skills-list-status');
    if (!el) return;
    el.textContent = text == null ? '' : String(text);
    if (stateName) el.dataset.state = stateName; else delete el.dataset.state;
}

function skillsSetLoading(loading) {
    skillsSettingsLoading = loading;
    const btn = document.getElementById('skills-refresh-btn');
    if (!btn) return;
    btn.disabled = loading;
    btn.setAttribute('aria-busy', loading ? 'true' : 'false');
    // Keep the refresh icon: update only the label span instead of replacing
    // the button's textContent (which used to erase the <i> icon on first load).
    let label = typeof btn.querySelector === 'function' ? btn.querySelector('.skills-refresh-label') : null;
    if (!label) {
        btn.textContent = '';
        const icon = document.createElement('i');
        icon.className = 'ph ph-arrows-clockwise';
        icon.setAttribute('aria-hidden', 'true');
        label = document.createElement('span');
        label.className = 'skills-refresh-label';
        btn.append(icon, document.createTextNode(' '), label);
    }
    label.textContent = loading ? '刷新中…' : '刷新技能';
    const icon = typeof btn.querySelector === 'function' ? btn.querySelector('i.ph-arrows-clockwise') : null;
    if (icon && icon.classList) {
        if (loading) icon.classList.add('agent-spin');
        else icon.classList.remove('agent-spin');
    }
}

async function loadSkillsSettings(options = {}) {
    if (skillsSettingsLoading) return null;
    const refresh = options.refresh === true;
    skillsSetLoading(true);
    skillsSetStatus(refresh ? '正在刷新技能…' : '正在读取技能…', 'loading');
    try {
        const api = (typeof window !== 'undefined' && window.api) ? window.api : null;
        let result = null;
        if (api && refresh && typeof api.refreshAgentSkills === 'function') {
            result = await api.refreshAgentSkills({ workspaceId: skillsSettingsWorkspaceId() });
        } else if (api && typeof api.listAgentSkills === 'function') {
            result = await api.listAgentSkills({ workspaceId: skillsSettingsWorkspaceId() });
        } else if (api && typeof api.listSkills === 'function') {
            result = await api.listSkills({ workspaceId: skillsSettingsWorkspaceId(), refresh });
        }
        if (!result || result.ok === false) {
            skillsSetStatus('刷新失败：' + ((result && (result.error || result.message)) || '未知错误'), 'error');
            return result;
        }
        skillsSettingsLoaded = true;
        renderSkillsList(result);
        const skills = Array.isArray(result.skills) ? result.skills : [];
        const enabledCount = skills.filter(item => item && item.enabled !== false).length;
        const errors = Array.isArray(result.errors) ? result.errors.length : 0;
        let text;
        if (refresh) {
            text = skills.length === 0
                ? '已刷新：共 0 个技能'
                : '已刷新：共 ' + skills.length + ' 个技能（启用 ' + enabledCount + ' 个）';
            if (errors > 0) text += '；忽略 ' + errors + ' 个无效定义';
        } else {
            text = skills.length === 0 ? '已加载 0 个技能' : '已加载 ' + skills.length + ' 个技能（启用 ' + enabledCount + ' 个）';
        }
        skillsSetStatus(text, refresh ? 'refreshed' : 'loaded');
        applySkillsGlobalState();
        return result;
    } catch (error) {
        skillsSetStatus('刷新失败：' + (error && error.message ? error.message : String(error)), 'error');
        return null;
    } finally {
        skillsSetLoading(false);
    }
}

function initSkillsSettings() {
    skillsGlobalDraft = null;
    applySkillsGlobalState();
    renderSkillsLegacy();
    const tab = document.querySelector && document.querySelector('.settings-tab[data-tab="tab-skills"]');
    if (tab && !tab.__skillsTabBound) {
        tab.__skillsTabBound = true;
        tab.addEventListener('click', () => { if (!skillsSettingsLoaded) void loadSkillsSettings(); });
    }
    const toggle = document.getElementById('skills-enabled');
    if (toggle && !toggle.__skillsToggleBound) {
        toggle.__skillsToggleBound = true;
        toggle.addEventListener('change', () => {
            skillsGlobalDraft = toggle.checked;
            applySkillsGlobalState();
        });
    }
    const refreshBtn = document.getElementById('skills-refresh-btn');
    if (refreshBtn && !refreshBtn.__skillsRefreshBound) {
        refreshBtn.__skillsRefreshBound = true;
        refreshBtn.addEventListener('click', () => { void loadSkillsSettings({ refresh: true }); });
    }
    const openCompanionsBtn = document.getElementById('skills-open-companions-btn');
    if (openCompanionsBtn && !openCompanionsBtn.__skillsCompanionsBound) {
        openCompanionsBtn.__skillsCompanionsBound = true;
        openCompanionsBtn.addEventListener('click', () => {
            if (typeof openCompanionsManager === 'function') openCompanionsManager();
        });
    }
    if (typeof window !== 'undefined' && window.api && (window.api.listAgentSkills || window.api.listSkills)) {
        void loadSkillsSettings();
    }
    return null;
}
