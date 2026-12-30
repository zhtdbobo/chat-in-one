// ui.js - UI update functions

// -----------------------------------------
// Searchable Model Select Implementation
// -----------------------------------------
let modelSearchQuery = '';
function renderSearchableModelSelect() {
    const container = document.getElementById('model-select-wrapper') || document.querySelector('.tools-right');
    if (!container) return;

    // v2.2 M1 (PRD §2.1/§8): external chats do not use chat-in-one models; the
    // selector is replaced by a read-only label (Codex uses its own login/quota).
    const activeChatForBackend = (state.chats || []).find(c => c.id === state.currentChatId);
    const externalChat = !!(activeChatForBackend && typeof isExternalBackendId === 'function' && isExternalBackendId(activeChatForBackend.backend));
    const existingSelect = document.getElementById('model-searchable-select');
    if (externalChat) {
        if (existingSelect) existingSelect.remove();
        let label = document.getElementById('external-model-label');
        if (!label) {
            label = document.createElement('span');
            label.id = 'external-model-label';
            label.className = 'external-model-label';
            container.appendChild(label);
        }
        const external = activeChatForBackend.agent && activeChatForBackend.agent.external;
        const model = (external && external.model) || '当前模型';
        const engineLabel = typeof externalBackendName === 'function' ? externalBackendName(activeChatForBackend.backend) : 'Codex';
        label.textContent = engineLabel + (model ? ' · ' + model : '');
        label.title = '由 ' + engineLabel + ' 执行，使用其自身登录与额度；本客户端不转发自己的模型与服务商配置';
        for (const id of ['thinking-setting', 'reasoning-effort-setting']) {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        }
        if (window.RightSidebarPanel) window.RightSidebarPanel.onChatOrModelChanged();
        return;
    }
    const staleLabel = document.getElementById('external-model-label');
    if (staleLabel) staleLabel.remove();

    // Check if it already exists
    let searchableSelect = document.getElementById('model-searchable-select');
    if (!searchableSelect) {
        searchableSelect = document.createElement('div');
        searchableSelect.className = 'searchable-select';
        searchableSelect.id = 'model-searchable-select';
        container.appendChild(searchableSelect);
    }

    searchableSelect.innerHTML = `
        <div class="select-trigger">
            <i class="ph ph-cpu"></i>
            <span class="selected-value">选择模型...</span>
            <i class="ph ph-caret-down"></i>
        </div>
        <div class="select-dropdown model-menu-l1">
            <button type="button" class="mm-l1-item mm-current-item" data-submenu="models" title="切换模型">
                <i class="ph ph-cpu"></i>
                <span class="mm-l1-label" id="mm-current-model-label">选择模型...</span>
                <i class="ph ph-caret-right mm-arrow"></i>
            </button>
            <div class="mm-sep"></div>
            <button type="button" class="mm-l1-item" data-submenu="effort" title="配置思考强度">
                <i class="ph ph-brain"></i>
                <span class="mm-l1-label">思考强度</span>
                <span class="mm-sub-val" id="mm-effort-value">默认</span>
                <i class="ph ph-caret-right mm-arrow"></i>
            </button>
            <div class="mm-l1-item mm-sub-row-static">
                <i class="ph ph-git-fork"></i>
                <span class="mm-label-stack">
                    <span class="mm-title">子智能体</span>
                    <span class="mm-meta" id="model-dd-subagent-meta">每次创建需确认</span>
                </span>
                <label class="mdc-switch-wrap">
                    <span class="mdc-state" id="model-dd-subagent-state">关</span>
                    <input type="checkbox" id="model-dd-subagent-check">
                    <span class="mdc-switch"></span>
                </label>
            </div>

            <!-- Level-2 submenu: model list -->
            <div class="model-submenu mm-models-sub" id="mm-sub-models">
                <div class="select-search">
                    <i class="ph ph-magnifying-glass"></i>
                    <input type="text" placeholder="搜索模型..." id="model-search-input">
                </div>
                <div class="select-options mm-options-scroll" id="model-options-list"></div>
            </div>
            <!-- Level-2 submenu: reasoning effort -->
            <div class="model-submenu mm-effort-sub" id="mm-sub-effort">
                <div class="mm-sub-head">思考强度</div>
                <div class="mm-effort-list" id="model-dd-effort-list"></div>
                <div class="mm-sub-foot" id="model-dd-effort-hint">按模型能力配置思考强度</div>
            </div>
        </div>
    `;

    const trigger = searchableSelect.querySelector('.select-trigger');
    const dropdown = searchableSelect.querySelector('.select-dropdown');
    const searchInput = searchableSelect.querySelector('#model-search-input');
    const optionsList = searchableSelect.querySelector('#model-options-list');
    const selectedText = searchableSelect.querySelector('.selected-value');

    const activeChat = state.chats.find(c => c.id === state.currentChatId);
    let currentVal = activeChat ? activeChat.model : '';
    let activeSub = null;
    let subHideTimer = null;

    const showSubmenu = which => {
        if (subHideTimer) { clearTimeout(subHideTimer); subHideTimer = null; }
        activeSub = which || null;
        const subModels = dropdown.querySelector('#mm-sub-models');
        const subEffort = dropdown.querySelector('#mm-sub-effort');
        if (subModels) subModels.classList.toggle('show', activeSub === 'models');
        if (subEffort) subEffort.classList.toggle('show', activeSub === 'effort');
        dropdown.querySelectorAll('.mm-l1-item[data-submenu]').forEach(item => {
            item.classList.toggle('active', item.dataset.submenu === activeSub);
        });
        if (activeSub === 'models') {
            const item = dropdown.querySelector('[data-submenu="models"]');
            if (subModels && item) subModels.style.top = item.offsetTop + 'px';
            if (searchInput) { modelSearchQuery = ''; searchInput.value = ''; }
            refreshOptions();
        } else if (activeSub === 'effort') {
            const item = dropdown.querySelector('[data-submenu="effort"]');
            if (subEffort && item) subEffort.style.top = item.offsetTop + 'px';
        }
    };
    const scheduleHideSub = () => {
        if (subHideTimer) clearTimeout(subHideTimer);
        subHideTimer = setTimeout(() => { activeSub = null; showSubmenu(null); }, 220);
    };
    searchableSelect.closeMenu = () => {
        dropdown.classList.remove('show');
        showSubmenu(null);
    };

    const refreshOptions = () => {
        optionsList.innerHTML = '';
        const query = modelSearchQuery.toLowerCase();
        let firstMatch = null;

        state.settings.providers.forEach(p => {
            // Use visibleModels instead of models to only show models enabled in settings
            const models = (p.visibleModels || "").split(',').map(m => m.trim()).filter(m => m);
            const filtered = models.filter(m => m.toLowerCase().includes(query)
                || getModelDisplayName(p, m).toLowerCase().includes(query));

            if (filtered.length > 0) {
                const groupLabel = document.createElement('div');
                groupLabel.className = 'option-group-label';
                groupLabel.textContent = p.name || '未命名服务商';
                optionsList.appendChild(groupLabel);

                filtered.forEach(m => {
                    const val = `${p.id}|${m}`;
                    const label = getModelDisplayName(p, m);
                    const opt = document.createElement('div');
                    opt.className = `select-option ${val === currentVal ? 'selected' : ''}`;
                    opt.textContent = label;
                    opt.title = label === m ? m : `${label} (${m})`;
                    opt.dataset.value = val;
                    if (!firstMatch) firstMatch = opt;

                    if (val === currentVal) {
                        selectedText.textContent = label;
                        const mmLabel = dropdown.querySelector('#mm-current-model-label');
                        if (mmLabel) mmLabel.textContent = label;
                    }

                    opt.addEventListener('click', (e) => {
                        if (isChatBusy()) return;
                        e.stopPropagation();
                        searchableSelect.closeMenu();

                        if (!state.currentChatId) return;
                        const chat = state.chats.find(c => c.id === state.currentChatId);
                        if (chat) {
                            changeConversationModel(chat, val);
                            refreshOpenConversationModelSettings(chat);
                            state.settings.lastUsedModel = val;
                            window.api.saveSettings(state.settings);
                            saveChats();
                            currentVal = val;

                            // Visual update to avoid completely destroying DOM container in active state
                            const prevSelected = optionsList.querySelector('.select-option.selected');
                            if (prevSelected) prevSelected.classList.remove('selected');
                            opt.classList.add('selected');
                            selectedText.textContent = label;
                            const mmLabel2 = dropdown.querySelector('#mm-current-model-label');
                            if (mmLabel2) mmLabel2.textContent = label;
                        }
                    });
                    optionsList.appendChild(opt);
                });
            }
        });

        if (!currentVal && firstMatch) {
            // handle initial display if no model selected
        }
    };

    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = dropdown.classList.contains('show');
        // Close other dropdowns
        document.querySelectorAll('.select-dropdown.show, .mcp-dropdown.show').forEach(d => d.classList.remove('show'));

        if (!isOpen) {
            dropdown.classList.add('show');
            modelSearchQuery = '';
            searchInput.value = '';
            refreshOptions();
            // 一级菜单初始只显示紧凑几项，二级子菜单默认收起
            showSubmenu(null);
            const curLabel = dropdown.querySelector('#mm-current-model-label');
            if (curLabel) curLabel.textContent = selectedText.textContent;
            if (typeof syncModelDropdownConfig === 'function') {
                try { syncModelDropdownConfig(state.chats.find(c => c.id === state.currentChatId)); } catch (_) {}
            }
        } else {
            showSubmenu(null);
        }
    });

    // Hover/click on level-1 items opens the corresponding level-2 flyout; only one open at a time.
    dropdown.querySelectorAll('.mm-l1-item[data-submenu]').forEach(item => {
        const id = item.dataset.submenu;
        item.addEventListener('mouseenter', () => showSubmenu(id));
        item.addEventListener('focus', () => showSubmenu(id));
        item.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            showSubmenu(activeSub === id ? null : id);
        });
    });
    dropdown.addEventListener('mouseleave', scheduleHideSub);
    dropdown.addEventListener('mouseenter', () => {
        if (subHideTimer) { clearTimeout(subHideTimer); subHideTimer = null; }
    });
    dropdown.querySelectorAll('.model-submenu').forEach(sub => {
        sub.addEventListener('mouseenter', () => {
            if (subHideTimer) { clearTimeout(subHideTimer); subHideTimer = null; }
        });
        sub.addEventListener('mouseleave', scheduleHideSub);
    });

    searchInput.addEventListener('input', (e) => {
        modelSearchQuery = e.target.value;
        refreshOptions();
    });

    searchInput.addEventListener('click', e => e.stopPropagation());
    // Keep dropdown open when interacting with config controls; events are dispatched programmatically by them.
    dropdown.addEventListener('click', e => e.stopPropagation());
    const mmSubStatic = dropdown.querySelector('.mm-sub-row-static');
    if (mmSubStatic) mmSubStatic.addEventListener('mouseenter', () => {
        // Hovering the static subagent row closes any open flyout after grace so menu stays tidy.
        scheduleHideSub();
    });
    const ddSubCheck = document.getElementById('model-dd-subagent-check');
    if (ddSubCheck) ddSubCheck.addEventListener('change', () => {
        const fn = (typeof toggleSubagentQuickEnabled === 'function')
            ? toggleSubagentQuickEnabled
            : (typeof SessionStats !== 'undefined' ? SessionStats.toggleSubagentQuickEnabled : null);
        if (fn) fn();
        else if (typeof syncSubagentQuickToggle === 'function') syncSubagentQuickToggle();
    });

    // Outside click handler is now handled globally in setupEvents
    refreshOptions();
    if (typeof syncQuickReasoningControls === 'function') {
        try { syncQuickReasoningControls(activeChat); } catch (_) {}
    }
    if (typeof syncModelDropdownConfig === 'function') {
        try { syncModelDropdownConfig(activeChat); } catch (_) {}
    }
    if (window.RightSidebarPanel) window.RightSidebarPanel.onChatOrModelChanged();
}

function closeModelSelectMenu() {
    const el = document.getElementById('model-searchable-select');
    if (el && typeof el.closeMenu === 'function') el.closeMenu();
    document.querySelectorAll('#model-searchable-select .select-dropdown, #model-searchable-select .model-submenu').forEach(d => d.classList.remove('show'));
}

// -----------------------------------------
// Notification System (replaces alert)
// -----------------------------------------
function showNotification(message, type = 'info', duration = 3000) {
    let notificationContainer = document.getElementById('notification-container');
    if (!notificationContainer) {
        notificationContainer = document.createElement('div');
        notificationContainer.id = 'notification-container';
        document.body.appendChild(notificationContainer);
    }

    const notification = document.createElement('div');
    notification.className = `notification notification-${type}`;
    notification.textContent = message;
    notification.style.animation = 'slideIn 0.3s ease-out';

    notificationContainer.appendChild(notification);

    if (duration > 0) {
        setTimeout(() => {
            notification.style.animation = 'slideOut 0.3s ease-out';
            setTimeout(() => notification.remove(), 300);
        }, duration);
    }
}

// -----------------------------------------
// Model Selection Panel
// -----------------------------------------
let modelCapabilityFieldId = 0;
function createModelCapabilityCard(model) {
    const info = getModelCapabilityInfo(typeof model === 'object' ? model : {});
    const card = document.createElement('section'); card.className = 'model-capability-card';
    const fields = document.createElement('div'); fields.className = 'model-capability-fields';
    for (const [labelText, value] of [['上下文窗口（Token）', info.contextWindowTokens], ['最大输出上限（Token）', info.maxOutputTokens]]) {
        const item = document.createElement('div'); item.className = 'setting-item';
        const label = document.createElement('label'); label.textContent = labelText;
        const field = document.createElement('input'); field.type = 'text'; field.readOnly = true;
        field.className = 'model-number-input'; field.id = 'model-capability-field-' + ++modelCapabilityFieldId; label.htmlFor = field.id;
        field.value = value === undefined ? '未提供' : String(value); field.setAttribute('aria-label', labelText);
        item.append(label, field); fields.append(item);
        if (value === undefined) {
            const hint = document.createElement('p'); hint.className = 'parameter-hint';
            hint.textContent = labelText.startsWith('最大输出') ? '未获取到输出上限；实际限制以服务端为准。' : '未获取到模型上下文窗口。';
            field.title = hint.textContent; item.append(hint);
        }
    }
    card.append(fields);
    const types = document.createElement('div'); types.className = 'model-input-types';
    const title = document.createElement('div'); title.className = 'model-input-label'; title.textContent = '输入类型'; types.append(title);
    const options = document.createElement('div'); options.className = 'model-input-options'; types.append(options);
    if (!info.inputTypes) {
        const unknown = document.createElement('span'); unknown.textContent = '未提供（暂无法确认）'; options.append(unknown);
        const hint = document.createElement('p'); hint.className = 'parameter-hint';
        hint.textContent = '未获取到支持的输入格式；这不表示模型不支持图片。'; types.append(hint);
    }
    else {
        const names = { text: '文本', image: '图片', audio: '音频', video: '视频', file: '文件' };
        for (const type of [...new Set(['text', 'image', ...info.inputTypes])]) {
            const label = document.createElement('label'), check = document.createElement('input');
            check.type = 'checkbox'; check.disabled = true; check.checked = info.inputTypes.includes(type);
            label.append(check, document.createTextNode(names[type] || type)); options.append(label);
        }
    }
    card.append(types);
    return card;
}

// Dialog shown right after fetching a provider's model list: pick the models to add to the directory.
// onDone(selectedModels) receives the ticked models; onDone(null) means the user cancelled.
function showModelSelectionPanel(fetchedModels, provider, onDone) {
    const modal = document.createElement('div');
    modal.className = 'modal-overlay model-selection-overlay';
    modal.id = 'model-selection-modal';

    const panel = document.createElement('div');
    panel.className = 'model-selection-panel';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'btn btn-ghost btn-sm model-panel-close';
    closeBtn.title = '关闭';
    closeBtn.innerHTML = '<i class="ph ph-x"></i>';

    const title = document.createElement('div');
    title.className = 'model-selection-title';
    title.textContent = '选择要添加的模型';

    const subtitle = document.createElement('p');
    subtitle.className = 'model-selection-subtitle';
    subtitle.textContent = '以下是模型提供商的可用模型，勾选要添加的模型。';

    const toolbar = document.createElement('div');
    toolbar.className = 'model-selection-toolbar';
    const searchInput = document.createElement('input');
    searchInput.type = 'text';
    searchInput.className = 'model-search-input';
    searchInput.placeholder = '搜索模型';
    const selectAllBtn = document.createElement('button');
    selectAllBtn.type = 'button';
    selectAllBtn.className = 'btn-link model-select-all';
    selectAllBtn.textContent = '全选';
    toolbar.append(searchInput, selectAllBtn);

    const listEl = document.createElement('div');
    listEl.className = 'model-selection-list';

    const footer = document.createElement('div');
    footer.className = 'model-selection-footer';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-ghost';
    cancelBtn.textContent = '取消';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'btn btn-primary';
    confirmBtn.textContent = '添加所选';
    footer.append(cancelBtn, confirmBtn);

    panel.append(closeBtn, title, subtitle, toolbar, listEl, footer);
    modal.appendChild(panel);

    const modelId = model => String(model?.id || model || '').trim();
    const listedIds = new Set((typeof getProviderModelDirectory === 'function'
        ? getProviderModelDirectory(provider) : []).map(model => model.id));
    const selectedIds = new Set(fetchedModels.map(modelId).filter(id => listedIds.has(id)));
    let searchQuery = '';
    let settled = false;

    const matchingModels = () => {
        const query = searchQuery.trim().toLowerCase();
        if (!query) return fetchedModels;
        return fetchedModels.filter(model => {
            const id = modelId(model).toLowerCase();
            const name = String(model?.name || '').toLowerCase();
            return id.includes(query) || name.includes(query);
        });
    };

    const updateSelectAllLabel = models => {
        const allPicked = models.length > 0 && models.every(model => selectedIds.has(modelId(model)));
        selectAllBtn.textContent = allPicked ? '取消全选' : '全选';
        selectAllBtn.disabled = models.length === 0;
    };

    const renderList = () => {
        const models = matchingModels();
        listEl.innerHTML = '';
        if (models.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty-search-result';
            empty.textContent = '未找到匹配的模型';
            listEl.appendChild(empty);
        }
        models.forEach(model => {
            const id = modelId(model);
            const name = String(model?.name || '');
            const item = document.createElement('label');
            item.className = 'model-selection-item';
            item.dataset.modelId = id;

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'model-select-checkbox';
            checkbox.checked = selectedIds.has(id);
            checkbox.addEventListener('change', () => {
                if (checkbox.checked) selectedIds.add(id); else selectedIds.delete(id);
                updateSelectAllLabel(matchingModels());
            });

            const nameEl = document.createElement('span');
            nameEl.className = 'model-name';
            nameEl.textContent = id;

            item.append(checkbox, nameEl);
            if (name && name !== id) {
                const displayEl = document.createElement('span');
                displayEl.className = 'model-display-name';
                displayEl.textContent = name;
                item.appendChild(displayEl);
            }
            listEl.appendChild(item);
        });
        updateSelectAllLabel(models);
    };

    const close = result => {
        if (settled) return;
        settled = true;
        modal.remove();
        if (onDone) onDone(result);
    };

    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value;
        renderList();
    });

    selectAllBtn.addEventListener('click', () => {
        const models = matchingModels();
        const allPicked = models.length > 0 && models.every(model => selectedIds.has(modelId(model)));
        models.forEach(model => {
            if (allPicked) selectedIds.delete(modelId(model)); else selectedIds.add(modelId(model));
        });
        renderList();
    });

    cancelBtn.addEventListener('click', () => close(null));
    closeBtn.addEventListener('click', () => close(null));
    confirmBtn.addEventListener('click', () => {
        const picked = fetchedModels.filter(model => selectedIds.has(modelId(model)));
        if (picked.length === 0) {
            showNotification('请至少勾选一个模型', 'warning');
            return;
        }
        close(picked);
    });

    modal.addEventListener('click', e => {
        if (e.target === modal) close(null);
    });

    document.body.appendChild(modal);
    renderList();
    searchInput.focus();
}

// -----------------------------------------
// Confirmation Dialog
// -----------------------------------------
function showConfirmDialog(message, onConfirm, onCancel, options = {}) {
    const { confirmText = '删除', cancelText = '取消' } = options;
    const dialog = document.createElement('div');
    dialog.className = 'simple-confirm-dialog';
    dialog.innerHTML = `
        <div class="confirm-dialog-message">${escapeHtml(message)}</div>
        <div class="confirm-dialog-buttons">
            <button class="btn btn-ghost btn-sm" id="confirm-cancel">${escapeHtml(cancelText)}</button>
            <button class="btn btn-danger btn-sm" id="confirm-ok">${escapeHtml(confirmText)}</button>
        </div>
    `;

    document.body.appendChild(dialog);

    const cancelBtn = dialog.querySelector('#confirm-cancel');
    const okBtn = dialog.querySelector('#confirm-ok');
    let isHandled = false;

    const cleanup = () => {
        if (isHandled) return;
        isHandled = true;
        dialog.style.animation = 'slideOut 0.3s ease-out';
        setTimeout(() => {
            if (dialog.parentElement) {
                dialog.remove();
            }
        }, 300);
    };

    cancelBtn.addEventListener('click', () => {
        cleanup();
        if (onCancel) onCancel();
    });

    okBtn.addEventListener('click', () => {
        cleanup();
        if (onConfirm) onConfirm();
    });
}

// -----------------------------------------
// Custom Input Dialog (replaces prompt() for Electron)
// -----------------------------------------
function showInputDialog(options) {
    return new Promise((resolve) => {
        const { title = '请输入', placeholder = '', defaultValue = '', multiline = false } = options;

        // Create modal overlay
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.style.zIndex = '10003';

        const panel = document.createElement('div');
        panel.className = 'model-selection-panel';
        panel.style.maxWidth = '400px';
        panel.style.width = '90%';

        panel.innerHTML = `
            <div style="font-weight: 600; margin-bottom: 16px; font-size: 16px;">${escapeHtml(title)}</div>
            ${multiline
                ? `<textarea class="model-search-input" placeholder="${escapeHtml(placeholder)}" rows="5" style="resize: vertical; min-height: 100px;">${escapeHtml(defaultValue)}</textarea>`
                : `<input type="text" class="model-search-input" placeholder="${escapeHtml(placeholder)}" value="${escapeHtml(defaultValue)}">`
            }
            <div style="display: flex; gap: 8px; margin-top: 16px; justify-content: flex-end;">
                <button class="btn btn-ghost btn-sm" id="input-dialog-cancel">取消</button>
                <button class="btn btn-primary btn-sm" id="input-dialog-ok">确定</button>
            </div>
        `;

        overlay.appendChild(panel);
        document.body.appendChild(overlay);

        const inputEl = panel.querySelector(multiline ? 'textarea' : 'input');
        const cancelBtn = panel.querySelector('#input-dialog-cancel');
        const okBtn = panel.querySelector('#input-dialog-ok');

        // Focus input
        setTimeout(() => inputEl.focus(), 0);

        // Handle enter key for single line input
        if (!multiline) {
            inputEl.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    okBtn.click();
                }
            });
        }

        const cleanup = () => {
            overlay.remove();
        };

        cancelBtn.addEventListener('click', () => {
            cleanup();
            resolve(null);
        });

        okBtn.addEventListener('click', () => {
            const value = inputEl.value.trim();
            cleanup();
            resolve(value || null);
        });

        // Close on overlay click
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                cleanup();
                resolve(null);
            }
        });
    });
}

// Multi-field input dialog for creating/editing companions
function showCompanionDialog(options) {
    return new Promise((resolve) => {
        const { title = '创建搭档', name = '', prompt: promptText = '', isEdit = false } = options;

        // Create modal overlay
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.style.zIndex = '10003';

        const panel = document.createElement('div');
        panel.className = 'model-selection-panel';
        panel.style.maxWidth = '480px';
        panel.style.width = '90%';

        panel.innerHTML = `
            <div style="font-weight: 600; margin-bottom: 16px; font-size: 16px;">${escapeHtml(title)}</div>
            <div style="margin-bottom: 12px;">
                <label style="display: block; font-size: 13px; color: var(--text-secondary); margin-bottom: 6px;">名称</label>
                <input type="text" id="companion-name-input" class="model-search-input" placeholder="请输入搭档名称" value="${escapeHtml(name)}">
            </div>
            <div style="margin-bottom: 16px;">
                <label style="display: block; font-size: 13px; color: var(--text-secondary); margin-bottom: 6px;">系统提示词 (Prompt)</label>
                <textarea id="companion-prompt-input" class="model-search-input" placeholder="请输入系统提示词，定义搭档的行为和角色" rows="4" style="resize: vertical; min-height: 80px;">${escapeHtml(promptText)}</textarea>
            </div>
            <div style="display: flex; gap: 8px; justify-content: flex-end;">
                <button class="btn btn-ghost btn-sm" id="companion-dialog-cancel">取消</button>
                <button class="btn btn-primary btn-sm" id="companion-dialog-ok">${isEdit ? '保存' : '创建'}</button>
            </div>
        `;

        overlay.appendChild(panel);
        document.body.appendChild(overlay);

        const nameInput = panel.querySelector('#companion-name-input');
        const promptInput = panel.querySelector('#companion-prompt-input');
        const cancelBtn = panel.querySelector('#companion-dialog-cancel');
        const okBtn = panel.querySelector('#companion-dialog-ok');

        // Focus name input
        setTimeout(() => nameInput.focus(), 0);

        // Handle enter key in name input to move to prompt
        nameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                promptInput.focus();
            }
        });

        const cleanup = () => {
            overlay.remove();
        };

        cancelBtn.addEventListener('click', () => {
            cleanup();
            resolve(null);
        });

        okBtn.addEventListener('click', () => {
            const nameValue = nameInput.value.trim();
            const promptValue = promptInput.value.trim();
            if (!nameValue) {
                showNotification('请输入搭档名称', 'error');
                return;
            }
            cleanup();
            resolve({ name: nameValue, prompt: promptValue });
        });

        // Close on overlay click
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                cleanup();
                resolve(null);
            }
        });
    });
}

/**
 * 互斥关闭所有覆盖层弹窗，确保侧边栏功能切换流畅
 */
function closeAllModals() {
    if (typeof closeSettings === 'function') closeSettings();
    if (typeof closeAbout === 'function') closeAbout();
    if (typeof closeCompanionsManager === 'function') closeCompanionsManager();

    // 同时也通过 DOM 强制清理 (以防万一)
    const modals = ['settings-modal', 'about-modal', 'companions-modal'];
    modals.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.style.display = 'none';
    });
    if (typeof Agent !== 'undefined' && typeof Agent.closeWorkspaceModal === 'function') Agent.closeWorkspaceModal();
}
