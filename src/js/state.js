// state.js - Global state and DOM elements

// Initial app state
let state = {
    settings: {},
    chats: [],
    currentChatId: null,
    isStreaming: false,
    isCompressing: false,
    activeRequests: {}, // requestId -> pending or streaming request
    isExportMode: false,
    activeSkillId: null,
    _newlyCreatedId: null,
    isNewFreshChat: false,
    // Agent UI state (in-memory only; runs are persisted by the main process)
    agentWorkspaces: [],
    agentWorkspaceModalChatId: null,
    agentApprovals: new Map(),          // approvalId -> { requestId, approvalId, callId, risk, item }
    agentApprovalReturnFocus: null,     // focused element before opening the approval modal
    agentInterruptedRuns: new Map(),    // chatId -> interrupted run summaries (M3)
    agentRuns: {},                      // runId -> run summary (M3)
    agentRunList: [],
    agentRecoveryDismissed: new Set(),  // interrupted runIds already handled/continued
    agentContinuePending: new Set(),    // runIds with an in-flight continuation request
    agentRecoveryLoaded: false,
    collapsedWorkspaces: new Set(),      // v2.1: workspace/special group collapse state
    _collapsedBeforeExport: null,
    chatFilterText: ''
};

// DOM Elements
const chatListEl = document.getElementById('chat-list');
const messageContainer = document.getElementById('message-container');
const messagesList = document.getElementById('messages-list'); // 新增：专门存放消息的容器
const messageInput = document.getElementById('message-input');
const sendBtn = document.getElementById('send-btn');
const stopBtn = document.getElementById('stop-btn');
const settingsBtn = document.getElementById('settings-btn');
const aboutBtn = document.getElementById('about-btn');
const companionsBtn = document.getElementById('companions-btn');

// Settings Modal
const settingsModal = document.getElementById('settings-modal');
const settingsForm = document.getElementById('settings-form');
const closeSettingsBtn = document.getElementById('close-settings-btn');
const cancelSettingsBtn = document.getElementById('cancel-settings-btn');

// Conversation Settings Modal
const conversationSettingsModal = document.getElementById('conversation-settings-modal');
const closeConversationSettingsBtn = document.getElementById('close-conversation-settings-btn');
const cancelConversationSettingsBtn = document.getElementById('cancel-conversation-settings-btn');
const saveConversationSettingsBtn = document.getElementById('save-conversation-settings-btn');
const conversationSettingsBtn = document.getElementById('conversation-settings-btn');

// About Modal
const aboutModal = document.getElementById('about-modal');
const closeAboutBtn = document.getElementById('close-about-btn');

// Companions Modal
const companionsModal = document.getElementById('companions-modal');
const closeCompanionsBtn = document.getElementById('close-companions-btn');
const addCompanionBtn = document.getElementById('add-companion-btn');

// Status badging & controls
const currentChatTitle = document.getElementById('current-chat-title');
const welcomeScreen = document.getElementById('welcome-screen');
