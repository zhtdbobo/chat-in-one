const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
    // App info & update
    getAppVersion: () => ipcRenderer.invoke('get-app-version'),
    getFilePath: (file) => { try { return webUtils.getPathForFile(file) || ''; } catch (_) { return ''; } },
    resolveLocalPathInfo: (paths) => ipcRenderer.invoke('resolve-local-path-info', { paths: Array.isArray(paths) ? paths : [] }),
    stageLocalPathAttachments: (payload) => ipcRenderer.invoke('stage-local-path-attachments', payload || {}),
    checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
    downloadUpdate: () => ipcRenderer.invoke('download-update'),
    getUpdateState: () => ipcRenderer.invoke('get-update-state'),
    writeClipboardText: (text) => ipcRenderer.invoke('write-clipboard-text', text),
    installUpdate: () => ipcRenderer.invoke('install-update'),
    onUpdateStatus: (callback) => {
        const fn = (e, data) => callback(data);
        ipcRenderer.on('update-status', fn);
        return () => ipcRenderer.removeListener('update-status', fn);
    },

    // Settings API
    getSettings: () => ipcRenderer.invoke('get-settings'),
    saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
    testProviderConnection: (payload) => ipcRenderer.invoke('test-provider-connection', payload),
    summarizeChat: (payload) => ipcRenderer.invoke('summarize-chat', payload),
    fetchProviderModels: (payload) => ipcRenderer.invoke('fetch-provider-models', payload),
    exportProvidersToFile: (providers) => ipcRenderer.invoke('export-providers-to-file', providers),

    // v2.1.1 MCP server management API
    listMcpServers: () => ipcRenderer.invoke('list-mcp-servers'),
    saveMcpServer: (payload) => ipcRenderer.invoke('save-mcp-server', payload || {}),
    previewMcpServersJson: (payload) => ipcRenderer.invoke('preview-mcp-servers-json', payload || {}),
    importMcpServersJson: (payload) => ipcRenderer.invoke('import-mcp-servers-json', payload || {}),
    deleteMcpServer: (payload) => ipcRenderer.invoke('delete-mcp-server', payload || {}),
    setMcpServerEnabled: (payload) => ipcRenderer.invoke('set-mcp-server-enabled', payload || {}),
    probeMcpServer: (payload) => ipcRenderer.invoke('probe-mcp-server', payload || {}),
    testMcpServer: (payload) => ipcRenderer.invoke('probe-mcp-server', payload || {}),
    // v2.3 M2: MCP credentials are write-only (values never come back).
    listMcpCredentials: () => ipcRenderer.invoke('list-mcp-credentials'),
    saveMcpCredentials: (payload) => ipcRenderer.invoke('save-mcp-credentials', payload || {}),
    clearMcpCredential: (payload) => ipcRenderer.invoke('clear-mcp-credential', payload || {}),

    // Generic file save
    saveJsonFile: (payload) => ipcRenderer.invoke('save-json-file', payload),

    // Chats API
    getChats: () => ipcRenderer.invoke('get-chats'),
    saveChats: (chats) => ipcRenderer.invoke('save-chats', chats),

    // Stream Chat API
    sendMessageStream: (requestData) => ipcRenderer.send('send-message-stream', requestData),
    stopStream: (requestIds) => ipcRenderer.invoke('stop-stream', requestIds),
    updateTitlebarTheme: (theme) => ipcRenderer.send('update-titlebar-theme', theme),

    // Window Management API
    isMaximized: () => ipcRenderer.invoke('is-maximized'),
    maximizeWindow: () => ipcRenderer.invoke('maximize-window'),
    unmaximizeWindow: () => ipcRenderer.invoke('unmaximize-window'),

    // Agent API
    respondAgentApproval: (payload) => ipcRenderer.invoke('agent-approval-response', payload),
    getAgentRun: (payload) => ipcRenderer.invoke('get-agent-run', payload),
    getChatRunTrajectory: (payload) => ipcRenderer.invoke('get-chat-run-trajectory', payload || {}),
    cloneRunsForChat: (payload) => ipcRenderer.invoke('clone-runs-for-chat', payload || {}),
    getAgentToolResult: (payload) => ipcRenderer.invoke('get-agent-tool-result', payload),
    listAgentRuns: (payload) => ipcRenderer.invoke('list-agent-runs', payload),
    getAgentModelSupport: () => ipcRenderer.invoke('get-agent-model-support'),
    resetAgentModelSupport: (payload) => ipcRenderer.invoke('reset-agent-model-support', payload || {}),
    listAgentWorkspaces: () => ipcRenderer.invoke('list-agent-workspaces'),
    ensureDefaultWorkspace: () => ipcRenderer.invoke('ensure-default-workspace'),
    addAgentWorkspace: (payload) => ipcRenderer.invoke('add-agent-workspace', payload || {}),
    removeAgentWorkspace: (payload) => ipcRenderer.invoke('remove-agent-workspace', payload),
    renameAgentWorkspace: (payload) => ipcRenderer.invoke('rename-agent-workspace', payload),
    openAgentWorkspace: (payload) => ipcRenderer.invoke('open-agent-workspace', payload),
    getWorkspaceGitStatus: (payload) => ipcRenderer.invoke('agent-git-status', payload || {}),
    getWorkspaceFileDiff: (payload) => ipcRenderer.invoke('agent-git-file-diff', payload || {}),
    runLocalTerminal: (payload) => ipcRenderer.invoke('local-terminal-run', payload || {}),
    stopLocalTerminal: (payload) => ipcRenderer.invoke('local-terminal-stop', payload || {}),
    resetLocalTerminalCwd: (payload) => ipcRenderer.invoke('local-terminal-reset-cwd', payload || {}),
    listWorkspaceFiles: (payload) => ipcRenderer.invoke('local-fs-list', payload || {}),
    readWorkspaceFile: (payload) => ipcRenderer.invoke('local-fs-read', payload || {}),
    createWorkspaceFile: (payload) => ipcRenderer.invoke('local-fs-create', payload || {}),
    renameWorkspaceFile: (payload) => ipcRenderer.invoke('local-fs-rename', payload || {}),
    deleteWorkspaceFile: (payload) => ipcRenderer.invoke('local-fs-delete', payload || {}),
    openWorkspaceFile: (payload) => ipcRenderer.invoke('local-fs-open', payload || {}),
    // v2.5 A: skills registry (workspaceId resolved in main; no paths from renderer).
    listAgentSkills: (payload) => ipcRenderer.invoke('list-agent-skills', payload || {}),
    refreshAgentSkills: (payload) => ipcRenderer.invoke('refresh-agent-skills', payload || {}),
    setAgentSkillEnabled: (payload) => ipcRenderer.invoke('set-agent-skill-enabled', payload || {}),
    listAgencyAgents: () => ipcRenderer.invoke('list-agency-agents'),
    getAgencyAgentPrompts: (ids) => ipcRenderer.invoke('get-agency-agent-prompts', { ids: Array.isArray(ids) ? ids : [] }),
    setAgencyAgentEnabled: (payload) => ipcRenderer.invoke('set-agency-agent-enabled', payload || {}),
    updateAgencyAgents: () => ipcRenderer.invoke('update-agency-agents'),
    resetAgencyAgents: () => ipcRenderer.invoke('reset-agency-agents'),
    // PA-B1: permission grade is main-process owned. requestPermissionMode
    // runs the native full-auto confirmation and returns a one-time token;
    // applyPermissionMode sets the authoritative state (full-auto needs it).
    requestPermissionMode: (payload) => ipcRenderer.invoke('request-agent-permission-mode', payload || {}),
    setPermissionModeAuthoritative: (payload) => ipcRenderer.invoke('set-agent-permission-mode', payload || {}),
    getPermissionModeConfirmation: () => ipcRenderer.invoke('get-permission-mode-confirmation'),

    // v2.2 M1: external agent backends (path is main-process owned)
    listExternalBackends: () => ipcRenderer.invoke('list-external-backends'),
    detectExternalEngines: (payload) => ipcRenderer.invoke('detect-external-engines', payload || {}),
    probeExternalBackend: (payload) => ipcRenderer.invoke('probe-external-backend', payload || {}),
    chooseExternalEnginePath: (payload) => ipcRenderer.invoke('choose-external-engine-path', payload || {}),
    clearExternalEnginePath: (payload) => ipcRenderer.invoke('clear-external-engine-path', payload || {}),
    setExternalEngineEnabled: (payload) => ipcRenderer.invoke('set-external-engine-enabled', payload || {}),
    testExternalEngine: (payload) => ipcRenderer.invoke('test-external-engine', payload || {}),

    // WeChat official iLink Bot remote control (local desktop settings only)

    wechatBotGetState: () => ipcRenderer.invoke('wechat-bot-get-state'),
    wechatBotStartLogin: () => ipcRenderer.invoke('wechat-bot-start-login'),
    wechatBotCancelLogin: () => ipcRenderer.invoke('wechat-bot-cancel-login'),
    wechatBotSetEnabled: (enabled) => ipcRenderer.invoke('wechat-bot-set-enabled', { enabled: enabled === true }),
    wechatBotDisconnect: () => ipcRenderer.invoke('wechat-bot-disconnect'),
    wechatBotSetWorkspace: (workspacePath) => ipcRenderer.invoke('wechat-bot-set-workspace', { workspacePath: String(workspacePath || '') }),
    wechatBotPickWorkspace: () => ipcRenderer.invoke('wechat-bot-pick-workspace'),
    wechatBotStartAddAccountLogin: () => ipcRenderer.invoke('wechat-bot-start-add-account-login'),
    wechatBotCancelAddAccountLogin: () => ipcRenderer.invoke('wechat-bot-cancel-add-account-login'),
    wechatBotSetAccountEnabled: (accountId, enabled) => ipcRenderer.invoke('wechat-bot-set-account-enabled', { accountId: String(accountId || ''), enabled: enabled === true }),
    wechatBotRemoveAccount: (accountId) => ipcRenderer.invoke('wechat-bot-remove-account', { accountId: String(accountId || '') }),
    onWechatBotStatus: (callback) => {
        const fn = (event, data) => callback(data);
        ipcRenderer.on('wechat-bot-status', fn);
        return () => ipcRenderer.removeListener('wechat-bot-status', fn);
    },
    onWechatChatsUpdated: (callback) => {
        const fn = (event, data) => callback(data);
        ipcRenderer.on('wechat-chats-updated', fn);
        return () => ipcRenderer.removeListener('wechat-chats-updated', fn);
    },

    // Listeners
    onStreamStart: (callback) => ipcRenderer.on('stream-start', (event, data) => callback(data)),
    onStreamChunk: (callback) => ipcRenderer.on('stream-chunk', (event, data) => callback(data)),
    onStreamEnd: (callback) => ipcRenderer.on('stream-end', (event, data) => callback(data)),
    onStreamError: (callback) => ipcRenderer.on('stream-error', (event, data) => callback(data)),
    onAgentEvent: (callback) => {
        const fn = (event, data) => callback(data);
        ipcRenderer.on('agent-event', fn);
        return () => ipcRenderer.removeListener('agent-event', fn);
    }
});
