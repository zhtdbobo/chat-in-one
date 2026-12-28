// skills.js - Renderer catalog helpers for built-in expert roles (agency-agents).
// Keeps getAllCompanions / renderCompanionsList / renderSkillsBar names so the
// existing chat request pipeline (chat.skillId -> skill.prompt) stays unchanged.

let agencyCatalogCache = null;
let agencyCatalogLoading = null;
const agencyPromptCache = new Map();

function getCompanionIconInfo(name) {
    const n = String(name || '').toLowerCase();
    if (n.includes('翻译') || n.includes('translate')) return { icon: 'ph-translate', color: '#3b82f6' };
    if (n.includes('代码') || n.includes('code') || n.includes('架构') || n.includes('python') || n.includes('软件工程师') || n.includes('开发') || n.includes('工程师') || n.includes('artifact')) return { icon: 'ph-code', color: '#10b981' };
    if (n.includes('写作') || n.includes('文案') || n.includes('营销') || n.includes('市场') || n.includes('创意')) return { icon: 'ph-pencil-circle', color: '#f59e0b' };
    if (n.includes('测试') || n.includes('质量') || n.includes('test')) return { icon: 'ph-flask', color: '#0ea5e9' };
    if (n.includes('安全') || n.includes('security')) return { icon: 'ph-shield-check', color: '#ef4444' };
    if (n.includes('数据') || n.includes('dba') || n.includes('数据库')) return { icon: 'ph-database', color: '#64748b' };
    if (n.includes('学习') || n.includes('老师') || n.includes('英文') || n.includes('培训')) return { icon: 'ph-chalkboard-teacher', color: '#ec4899' };
    if (n.includes('心理') || n.includes('情绪') || n.includes('咨询') || n.includes('客服')) return { icon: 'ph-heart-straight', color: '#ef4444' };
    if (n.includes('调研') || n.includes('搜索') || n.includes('信息') || n.includes('研究')) return { icon: 'ph-magnifying-glass', color: '#6366f1' };
    return { icon: 'ph-user-focus', color: '#6366f1' };
}

async function ensureAgencyPrompts(ids) {
    const list = Array.isArray(ids) ? Array.from(new Set(ids.filter(id => typeof id === 'string' && id))) : [];
    const missing = list.filter(id => !agencyPromptCache.has(id));
    if (!missing.length) return;
    if (typeof window === 'undefined' || !window.api || typeof window.api.getAgencyAgentPrompts !== 'function') return;
    try {
        const res = await window.api.getAgencyAgentPrompts(missing);
        if (res && res.ok && res.prompts) {
            for (const [id, prompt] of Object.entries(res.prompts)) {
                if (typeof prompt === 'string') agencyPromptCache.set(id, prompt);
            }
        }
    } catch (_) { /* selection handler awaits this before applying */ }
}

function clearAgencyPromptCache() {
    agencyPromptCache.clear();
}

// Full detail + prompt text for the role preview dialog (loads prompt via IPC).
async function getAgencyRoleDetail(roleId) {
    const catalog = agencyCatalogCache || await loadAgencyCatalog(true);
    if (!catalog || !Array.isArray(catalog.agents)) return null;
    const raw = catalog.agents.find(a => a && a.id === roleId);
    if (!raw) return null;
    await ensureAgencyPrompts([roleId]);
    const prompt = agencyPromptCache.get(roleId) || '';
    const div = (catalog.divisions || []).find(d => d.key === raw.division);
    return {
        id: raw.id,
        name: raw.nameLabel || raw.name || raw.id,
        originalName: raw.name || '',
        desc: raw.descLabel || '',
        divisionLabel: div ? (div.labelZh || div.label) : raw.division,
        emoji: raw.emoji || '',
        color: raw.color || '#6366f1',
        enabled: raw.enabled === true,
        prompt
    };
}

async function loadAgencyCatalog(force = false) {
    if (typeof window === 'undefined' || !window.api || typeof window.api.listAgencyAgents !== 'function') {
        return { ok: false, agents: [], divisions: [] };
    }
    if (agencyCatalogCache && !force) return agencyCatalogCache;
    if (agencyCatalogLoading && !force) return agencyCatalogLoading;
    agencyCatalogLoading = (async () => {
        try {
            const res = await window.api.listAgencyAgents();
            if (res && res.ok && Array.isArray(res.agents)) {
                agencyCatalogCache = res;
                // Prefetch prompts of enabled roles so getAllCompanions() has them ready.
                const enabledIds = res.agents.filter(a => a.enabled).map(a => a.id);
                void ensureAgencyPrompts(enabledIds);
            }
            return agencyCatalogCache || { ok: false, agents: [], divisions: [] };
        } catch (_) {
            return agencyCatalogCache || { ok: false, agents: [], divisions: [] };
        } finally {
            agencyCatalogLoading = null;
        }
    })();
    return agencyCatalogLoading;
}

function getAgencyCatalogCache() {
    return agencyCatalogCache;
}

function updateAgencyEnabledInCache(id, enabled) {
    if (agencyCatalogCache && Array.isArray(agencyCatalogCache.agents)) {
        const found = agencyCatalogCache.agents.find(a => a.id === id);
        if (found) found.enabled = enabled === true;
    }
}

function getAllCompanions() {
    if (!agencyCatalogCache || !Array.isArray(agencyCatalogCache.agents)) return [];
    return agencyCatalogCache.agents
        .filter(a => a && a.enabled)
        .map(a => ({
            id: a.id,
            name: a.nameLabel || a.name || a.id,
            desc: a.descLabel || '',
            prompt: agencyPromptCache.get(a.id) || '',
            emoji: a.emoji || '',
            color: a.color || '',
            isBuiltIn: true
        }));
}

async function applyAgencyRoleToCurrentChat(roleId) {
    const currentChat = (typeof state !== 'undefined' && Array.isArray(state.chats))
        ? state.chats.find(c => c && c.id === state.currentChatId) : null;
    if (!roleId) {
        if (currentChat) currentChat.skillId = null;
        if (typeof state !== 'undefined') state.activeSkillId = null;
        if (typeof saveChats === 'function') saveChats();
        renderCompanionsList();
        if (typeof updateWelcomeScreen === 'function') updateWelcomeScreen();
        return true;
    }
    // Ensure full prompt is cached before any message can be sent.
    await ensureAgencyPrompts([roleId]);
    const enabledRole = getAllCompanions().find(c => c.id === roleId);
    if (!enabledRole) return false;
    if (!agencyPromptCache.get(roleId)) {
        // Prompt fetch failed or not available; do not set a role without prompt.
        if (typeof showNotification === 'function') showNotification('角色提示词加载失败，请稍后重试', 'error');
        return false;
    }
    if (currentChat) {
        currentChat.skillId = roleId;
        if (typeof saveChats === 'function') saveChats();
    }
    if (typeof state !== 'undefined') state.activeSkillId = roleId;
    renderCompanionsList();
    if (typeof updateWelcomeScreen === 'function') updateWelcomeScreen();
    if (typeof renderChatList === 'function') renderChatList();
    return true;
}

function renderCompanionsList() {
    const select = typeof document !== 'undefined' ? document.getElementById('agency-role-select') : null;
    const control = typeof document !== 'undefined' ? document.getElementById('agency-role-control') : null;
    const currentChat = (typeof state !== 'undefined' && Array.isArray(state.chats))
        ? state.chats.find(c => c && c.id === state.currentChatId) : null;

    if (control) control.hidden = !currentChat || !!currentChat.legacyComparison;

    if (!select) return;
    const roles = getAllCompanions();
    const selectedId = currentChat && currentChat.skillId
        ? currentChat.skillId : (!currentChat && typeof state !== 'undefined' ? state.activeSkillId : '');
    const hasSelected = roles.some(r => r.id === selectedId);

    select.innerHTML = '<option value="">默认对话</option>' +
        roles.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml((r.emoji ? r.emoji + ' ' : '') + r.name)}</option>`).join('') +
        '<option value="__manage__">管理专家角色…</option>';
    select.value = hasSelected ? selectedId : '';

    if (!select.__agencyRoleBound) {
        select.__agencyRoleBound = true;
        select.addEventListener('change', async () => {
            const val = select.value;
            if (val === '__manage__') {
                renderCompanionsList();
                if (typeof openCompanionsManager === 'function') openCompanionsManager();
                return;
            }
            const ok = await applyAgencyRoleToCurrentChat(val);
            if (ok && val && typeof showNotification === 'function') {
                const r = roles.find(item => item.id === val);
                if (r) showNotification('本对话已启用专家：' + r.name, 'success', 2200);
            } else renderCompanionsList();
        });
    }

    // Initial background load (only once per session on failure; never loop)
    // + prompt prefetch for restored chat skillId.
    if (!agencyCatalogCache && !agencyCatalogLoading && !window.__agencyAutoLoadTried) {
        window.__agencyAutoLoadTried = true;
        void loadAgencyCatalog().then(res => {
            if (res && res.ok) renderCompanionsList();
        });
    } else if (selectedId && !agencyPromptCache.has(selectedId)) {
        void ensureAgencyPrompts([selectedId]);
    }
}

function renderSkillsBar() {
    renderCompanionsList();
}
