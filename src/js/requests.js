// Register identities before sending IPC. Keep text outside DOM attributes and batch display work.
let requestStatusTimer = null;
function isChatBusy() { return state.isStreaming || state.isCompressing; }
function hasActiveRequestsForChat(chatId) {
    return Object.values(state.activeRequests || {}).some(r => r && r.chatId === chatId);
}
// Chat-scoped busy: a run in chat A never locks chat B's send/stop controls.
// Context compression stays global while it rewrites history.
function isCurrentChatBusy() {
    return !!state.isCompressing || hasActiveRequestsForChat(state.currentChatId);
}
function updateRequestControls() {
    state.isStreaming = Object.keys(state.activeRequests || {}).length > 0;
    const currentBusy = isCurrentChatBusy();
    sendBtn.disabled = currentBusy; sendBtn.style.display = currentBusy ? 'none' : 'flex';
    stopBtn.style.display = currentBusy ? 'flex' : 'none';
    if (state.isStreaming && !requestStatusTimer) requestStatusTimer = setInterval(() => {
        Object.values(state.activeRequests).forEach(updateActiveRequestStatus);
    }, 1000);
    if (!state.isStreaming && requestStatusTimer) { clearInterval(requestStatusTimer); requestStatusTimer = null; }
    if (typeof Agent !== 'undefined' && typeof Agent.syncHeader === 'function') Agent.syncHeader();
}
function beginChatRequests(requests) {
    state.activeRequests = state.activeRequests || {};
    // Keep other chats' in-flight requests intact so runs in different chats
    // can progress (and be switched between) concurrently.
    const startingChatIds = new Set(requests.map(r => r && r.chatId));
    for (const [key, prev] of Object.entries(state.activeRequests)) {
        if (prev && startingChatIds.has(prev.chatId)) delete state.activeRequests[key];
    }
    for (const request of requests) {
        const active = { ...request, element: null, contentDiv: null, startedAt: Date.now(), lastActivityAt: Date.now(),
            phase: '正在等待响应', content: new MessageTextBuffer(), reasoning: new MessageTextBuffer() };
        if (typeof Agent !== 'undefined') active.agentState = active.agentState || Agent.createRequestState(active);
        state.activeRequests[request.requestId] = active;
        let element = null;
        if (typeof AgentUi !== 'undefined' && typeof AgentUi.mountActive === 'function') {
            try { element = AgentUi.mountActive(active); } catch (error) { console.error('AgentUi.mountActive failed:', error); element = null; }
        }
        if (!element) element = renderMessageItem('assistant', '');
        const contentDiv = element.querySelector('.message-content');
        active.element = element;
        active.contentDiv = contentDiv;
        if (active.chatId === state.currentChatId || !state.currentChatId) messagesList.appendChild(element);
        if (contentDiv) contentDiv.messageTextBuffer = active.content;
        state.activeRequests[request.requestId] = active;
        renderActiveRequest(active); updateActiveRequestStatus(active); scrollRequestToBottom(active);
    }
    updateRequestControls();
    if (typeof renderChatList === 'function') { try { renderChatList(); } catch (_) {} }
}
function scrollRequestToBottom(request) {
    if (request && request.chatId && request.chatId !== state.currentChatId) return;
    scrollToBottom();
}
function getActiveRequest(data) {
    const request = state.activeRequests?.[data.requestId];
    return request && request.chatId === data.chatId ? request : null;
}
function updateActiveRequestStatus(request) {
    if (typeof AgentUi !== 'undefined' && typeof AgentUi.updateActiveStatus === 'function') {
        try { if (AgentUi.updateActiveStatus(request) !== false) return; } catch (error) { console.error('AgentUi.updateActiveStatus failed:', error); }
    }
    const elapsed = Math.max(0, Date.now() - request.startedAt), idle = Date.now() - request.lastActivityAt;
    const first = request.firstTokenLatency == null ? '等待首个回复片段' : '首个回复片段 ' + (request.firstTokenLatency / 1000).toFixed(1) + 's';
    const phase = idle >= 15000 ? '等待服务端继续回复（' + Math.floor(idle / 1000) + 's 未收到新片段，可停止）' : request.phase;
    const agentPrefix = typeof Agent !== 'undefined' && typeof Agent.statusText === 'function'
        ? Agent.statusText(request) : '';
    const text = (agentPrefix ? agentPrefix + ' · ' : '') + phase + ' · ' + first + ' · 总耗时 ' + (elapsed / 1000).toFixed(1) + 's · 已接收 ' + (request.content.length + request.reasoning.length).toLocaleString() + ' 字符';
    const node = request.contentDiv?.querySelector('.request-status');
    if (node) {
        const phaseEl = node.querySelector?.('.request-status-phase');
        const metricsEl = node.querySelector?.('.request-status-metrics');
        if (phaseEl && metricsEl) {
            phaseEl.textContent = (agentPrefix ? agentPrefix + ' · ' : '') + phase;
            metricsEl.textContent = first + ' · 总耗时 ' + (elapsed / 1000).toFixed(1) + 's · 已接收 ' + (request.content.length + request.reasoning.length).toLocaleString() + ' 字符';
            if (node.dataset) node.dataset.agentStatus = request.phase || 'requesting';
        } else {
            node.textContent = text;
            if (node.classList) node.classList.toggle('waiting', idle >= 15000);
        }
    }
}
function renderActiveRequest(request) {
    const div = request.contentDiv, scroll = div.querySelector('.message-scroll');
    if (!scroll) return;
    if (typeof AgentUi !== 'undefined') {
        if (typeof AgentUi.renderActiveAnswer === 'function') {
            try { AgentUi.renderActiveAnswer(request); } catch (error) { console.error('AgentUi.renderActiveAnswer failed:', error); }
            updateActiveRequestStatus(request);
            return;
        }
        if (typeof AgentUi.renderActiveRequest === 'function') {
            try { AgentUi.renderActiveRequest(request); } catch (error) { console.error('AgentUi.renderActiveRequest failed:', error); }
            updateActiveRequestStatus(request);
            return;
        }
    }
    // Minimal fallback when the Agent UI layer is unavailable (unit harnesses).
    if (request.content.length + request.reasoning.length > RICH_TEXT_LIMIT) {
        if (!request.longViews) {
            scroll.innerHTML = '';
            request.longViews = [];
            if (request.enableThinking !== false && state.settings.enableThinking !== false) {
                const details = document.createElement('details'); details.className = 'thinking-block';
                details.open = false; const summary = document.createElement('summary'); summary.innerHTML = '<span class="thinking-title">思考过程</span><span class="thinking-preview">' + String(request.reasoning.text() || '').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</span>'; details.append(summary);
                const view = createLongTextView(request.reasoning, true); details.append(view.element); scroll.append(details);
                request.longViews.push({ view, container: details, buffer: request.reasoning });
            }
            const view = createLongTextView(request.content, true); scroll.append(view.element);
            request.longViews.push({ view, container: view.element, buffer: request.content });
            delete div.dataset.raw; delete div.dataset.reasoning;
        }
        for (const item of request.longViews) { item.container.hidden = !item.buffer.length; if (item.buffer.length) item.view.update(); }
    } else {
        div.dataset.raw = request.content.text(); div.dataset.reasoning = request.reasoning.text();
        let html = '';
        if (request.reasoning.length && request.enableThinking !== false && state.settings.enableThinking !== false) html += '<details class="thinking-block"><summary><span class="thinking-title">思考过程</span><span class="thinking-preview">' + escapeHtml(String(div.dataset.reasoning || '').replace(/\s+/g, ' ').trim().slice(0, 60)) + '</span></summary><div class="thinking-content markdown-body">' + renderMarkdownSafe(div.dataset.reasoning) + '</div></details>';
        if (request.content.length) html += '<div class="markdown-body">' + renderMarkdownSafe(div.dataset.raw) + '</div>';
        scroll.innerHTML = html || '<div class="tool-status">' + request.phase + '...</div>';
    }
    updateActiveRequestStatus(request);
}
function flushActiveRequest(request) {
    clearTimeout(request.renderTimer); request.renderTimer = null;
    renderActiveRequest(request); scrollRequestToBottom(request);
}
function handleStreamStart(data) {
    const request = getActiveRequest(data); if (!request) return;
    request.phase = '等待首个回复片段'; request.lastActivityAt = Date.now(); updateActiveRequestStatus(request);
}
function handleStreamChunk(data) {
    const request = getActiveRequest(data); if (!request) return;
    request.lastActivityAt = Date.now();
    if (data.step && request.agentState) { request.agentState.currentStep = data.step; }
    if (request.agentState && data.content) {
        const agent = request.agentState;
        const step = data.step || agent.currentStep || 1;
        agent.stepTextBuffers ||= {};
        if (!agent.stepTextBuffers[step]) agent.stepTextBuffers[step] = new MessageTextBuffer();
        agent.stepTextBuffers[step].append(data.content);
    }
    if (data.tool_call) request.phase = data.tool_call === 'calling' ? '正在调用工具' : '正在生成回答';
    if (data.content) { request.content.append(data.content); request.phase = '正在生成'; }
    if (data.reasoning_content) { request.reasoning.append(data.reasoning_content); if (!request.content.length) request.phase = '正在思考'; }
    if (request.firstTokenLatency == null && (data.content || data.reasoning_content)) request.firstTokenLatency = data.firstTokenLatency ?? Date.now() - request.startedAt;
    if (!request.renderTimer) request.renderTimer = setTimeout(() => flushActiveRequest(request), 100);
}
function finishReasonNotice(reason) {
    return { length: '已达到服务端或本次设置的输出长度上限，回答可能未完成。内容已保留，可发送“继续”或按章节生成。',
        content_filter: '服务端因内容过滤结束了回复，已收到的内容已保留。',
        insufficient_system_resource: '服务端因资源不足中断了生成，已收到的内容已保留，可稍后继续。',
        aborted: '服务端中断了生成，已收到的内容已保留。' }[reason];
}
function finishChatRequest(data) {
    const request = getActiveRequest(data); if (!request) return;
    clearTimeout(request.renderTimer);
    if (request._stopFallbackTimer) { clearTimeout(request._stopFallbackTimer); request._stopFallbackTimer = null; }
    const chat = state.chats.find(c => c.id === request.chatId);
    const reasonWarning = finishReasonNotice(data.finishReason);
    const warning = reasonWarning || data.warning;
    if (typeof Agent !== 'undefined' && typeof Agent.closeApprovalsForRequests === 'function') Agent.closeApprovalsForRequests([request.requestId]);
    else if (typeof AgentUi !== 'undefined' && typeof AgentUi.cancelApprovalsForRequests === 'function') AgentUi.cancelApprovalsForRequests([request.requestId]);
    const status = data.error ? 'error' : data.cancelled ? 'cancelled' : 'complete';
    const agentSummary = typeof Agent !== 'undefined' ? Agent.buildSummary(request, data) : undefined;
    const finalContentText = typeof Agent !== 'undefined' && typeof Agent.finalText === 'function'
        ? Agent.finalText(request, data) : request.content.text();
    const message = {
        role: 'assistant', content: { content: finalContentText, reasoning_content: request.reasoning.text() },
        requestId: request.requestId, providerId: request.providerId, model: data.model || request.modelName,
        mode: 'agent',
        ...(agentSummary ? { agent: agentSummary } : {}),
        status, warning, error: data.error,
        // v2.3 M3 AC-4: unified error diagnostics shown on the error card.
        ...(data.code ? { errorCode: data.code } : {}),
        ...(data.diagnostics && typeof data.diagnostics === 'object' ? { diagnostics: data.diagnostics } : {}),
        usage: data.usageTotal || data.usage, finishReason: data.finishReason,
        firstTokenLatency: data.firstTokenLatency ?? request.firstTokenLatency,
        totalDurationMs: data.totalDurationMs ?? Math.max(0, Date.now() - request.startedAt), time: data.time
    };
    if (chat) { chat.messages.push(message); saveChats(); }
    if (state.currentChatId === request.chatId) {
        const replacement = renderMessageItem('assistant', message.content, message);
        if (request.element && typeof request.element.replaceWith === 'function') {
            request.element.replaceWith(replacement); request.element = replacement;
        } else if (typeof renderMessages === 'function') {
            renderMessages(chat ? chat.messages : [message]);
        }
    }
    if (typeof window !== 'undefined' && typeof window.updateSessionStatsBar === 'function') {
        try { window.updateSessionStatsBar(); } catch (_) {}
    }
    delete state.activeRequests[data.requestId]; updateRequestControls();
    if (typeof renderChatList === 'function') { try { renderChatList(); } catch (_) {} }
    if (typeof Agent !== 'undefined' && typeof Agent.onRequestFinished === 'function') {
        try { Agent.onRequestFinished(request, message, data); } catch (error) { console.error('Agent.onRequestFinished failed:', error); }
    }
    if (data.error || warning) showNotification(data.error || warning, 'warning', 8000);
    if (!isCurrentChatBusy() && state.currentChatId === request.chatId && messageInput) messageInput.focus();
    scrollRequestToBottom(request);
}
function stopChatRequests() {
    const requests = Object.values(state.activeRequests || {}).filter(r => r && (!state.currentChatId || r.chatId === state.currentChatId));
    const ids = requests.map(r => r.requestId);
    if (typeof Agent !== 'undefined' && typeof Agent.closeApprovalsForRequests === 'function') Agent.closeApprovalsForRequests(ids);
    else if (typeof AgentUi !== 'undefined' && typeof AgentUi.cancelApprovalsForRequests === 'function') AgentUi.cancelApprovalsForRequests(ids);
    window.api.stopStream(ids).catch(error => showNotification(error.message, 'error'));
    for (const request of requests) {
        // Agent summaries are authoritative in the main process: wait for the
        // cancelled stream-end (with steps/usage) instead of finalizing an
        // optimistic message that would drop the step summary. A short
        // fallback still restores the UI if the terminal event is lost.
        if (request.stopping) continue;
        request.stopping = true;
        request.phase = '正在停止…';
        updateActiveRequestStatus(request);
        if (request._stopFallbackTimer) clearTimeout(request._stopFallbackTimer);
        request._stopFallbackTimer = setTimeout(() => {
            if (state.activeRequests && state.activeRequests[request.requestId] === request) {
                finishChatRequest({ requestId: request.requestId, chatId: request.chatId, cancelled: true, agentStatus: 'cancelled' });
            }
        }, 2000);
    }
}

function getStoredModelCapabilities(provider, modelName) {
    const model = getConversationModelMetadata(provider, modelName);
    const capabilities = model?.capabilities && !Array.isArray(model.capabilities) ? model.capabilities : detectModelCapabilities(modelName, model);
    const inputTypes = getModelCapabilityInfo(model).inputTypes;
    return { ...capabilities, ...(inputTypes ? {vision:inputTypes.includes('image')} : {}) };
}

function attachmentContentPart(attachment) {
    const type = String(attachment.type || '').toLowerCase();
    const data = String(attachment.data || '');
    const base64 = data.includes(',') ? data.slice(data.indexOf(',') + 1) : data;
    const hasBase64 = base64.length > 0;
    if (hasBase64 && /^image\/(png|jpe?g|gif|webp)$/.test(type)) {
        return { type: 'image', source: { type: 'base64', media_type: type, data: base64 } };
    }
    if (hasBase64 && (type === 'application/pdf' || /\.pdf$/i.test(attachment.name || ''))) {
        return { type: 'file', file: { filename: attachment.name || 'attachment.pdf', file_data: `data:application/pdf;base64,${base64}` } };
    }
    if (hasBase64 && (type.startsWith('text/') || /^(application\/(json|xml|javascript|x-yaml))$/.test(type) || /\.(txt|md|csv|tsv|json|jsonl|xml|yaml|yml|js|ts|py|java|c|cpp|h|css|html|sql|log)$/i.test(attachment.name || ''))) {
        const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch (_) { text = new TextDecoder('utf-8', { fatal: false }).decode(bytes); }
        const pathHint = attachment.localPath ? `\n（完整文件已保存到工作区 ${attachment.localPath}）` : '';
        return { type: 'text', text: `[附件: ${attachment.name || '文本文件'}]\n${text}${pathHint}` };
    }
    // Files staged into the current workspace can always be referenced by their
    // workspace-relative path for Agent tools (scripts, converters, etc.).
    if (attachment.isDirectory || type === 'inode/directory') {
        return { type: 'text', text: `[目录附件: ${attachment.name || '目录'}]（原始路径：${attachment.path || attachment.localPath || ''}）` };
    }
    if (attachment.localPath) {
        return { type: 'text', text: `[文件附件: ${attachment.name || '文件'}] 已保存到当前工作区 ${attachment.localPath}（${type || '未知类型'}，${Number(attachment.size) || 0} 字节），可用工作区工具或 run_command 脚本读取/处理。` };
    }
    throw new Error(`暂不支持附件「${attachment.name || type}」的格式，请转换为图片、PDF 或 UTF-8 文本。`);
}

function prepareMessagesForModelWithRefs(messages, provider, modelName) {
    const selected = messages.filter(message => {
        if (message.role !== 'assistant') return true;
        if (message.status === 'error' || (message.status === 'cancelled' && !message.content?.content)) return false;
        return true;
    });
    const capabilities = getStoredModelCapabilities(provider, modelName);
    const refs = [];
    const neutral = selected.map(message => {
        const payload = message.content;
        // M4: tool-protocol messages pass through untouched (OpenAI-compatible
        // shape). role:'tool' keeps tool_call_id; assistant tool_calls keeps
        // content:null and its tool_calls array.
        if (message.role === 'tool') {
            const text = typeof payload === 'string'
                ? payload
                : (payload && typeof payload === 'object' && typeof payload.content === 'string'
                    ? payload.content : (payload == null ? '' : JSON.stringify(payload)));
            return { role: 'tool', content: text, ...(message.tool_call_id != null ? { tool_call_id: message.tool_call_id } : {}) };
        }
        if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
            let text = null;
            if (typeof payload === 'string') text = payload;
            else if (payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.content === 'string' && payload.content) text = payload.content;
            return { role: 'assistant', content: text, tool_calls: message.tool_calls };
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { role: message.role, content: payload };
        const parts = [];
        if (payload.content) parts.push({ type: 'text', text: payload.content });
        const stagedImagePaths = [];
        for (const attachment of payload.attachments || []) {
            const part = attachmentContentPart(attachment);
            if ((part.type === 'image' || part.type === 'file') && !capabilities.vision) {
                if (attachment && attachment.localPath) {
                    parts.push({ type: 'text', text: `[图片/文档附件: ${attachment.name || '附件'}] 当前模型不支持直接识别图片/PDF 画面，文件已保存到当前工作区 ${attachment.localPath}，可用 run_command 运行脚本查看尺寸、像素或转换格式。` });
                    continue;
                }
                throw new Error(`模型「${modelName}」不支持图片或 PDF，请选择支持视觉能力的模型。`);
            }
            parts.push(part);
            if (part.type === 'image' && attachment && attachment.localPath) stagedImagePaths.push(attachment.localPath);
        }
        if (stagedImagePaths.length) {
            parts.push({ type: 'text', text: `[运行环境提示] 以上图片已同时复制保存到当前工作区：${stagedImagePaths.join('、')}。需要裁剪、对比文件、格式转换或用脚本分析时可直接使用这些工作区相对路径，文件在工作区内可以正常读取。` });
        }
        if (!parts.length) parts.push({ type: 'text', text: '' });
        // Text attachments also work with text-only models and APIs expecting a string.
        const content = parts.every(part => part.type === 'text')
            ? parts.map(part => part.text).join('\n\n') : parts;
        return { role: message.role, content };
    });
    selected.forEach((message, index) => {
        if (message && message.role === 'assistant' && message.agent && typeof message.agent.runId === 'string' && message.agent.runId) {
            refs.push({ index, runId: message.agent.runId });
        }
    });
    const converted = convertMessageForProvider(provider.id, neutral, provider.endpoint);
    // The converter is 1:1; guard anyway so an index can never point at a
    // different message if a provider converter ever flattens entries.
    const runRefs = Array.isArray(converted) && converted.length === neutral.length
        ? refs
        : refs.filter(ref => ref.index < (Array.isArray(converted) ? converted.length : 0));
    return { messages: converted, runRefs };
}

function prepareMessagesForModel(messages, provider, modelName) {
    return prepareMessagesForModelWithRefs(messages, provider, modelName).messages;
}
