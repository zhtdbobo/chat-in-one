# Agent v2 Phase A 实施说明（双模式下可独立上线）

日期：2026-12-14 · 依据：`docs/agent-only-direction-arch.md` §2/§3/§5/§6、`docs/agent-only-direction-product.md`

Phase A 不改默认模式、不删 `chat.mode` / `request.mode` 分支；v1 的普通聊天与 Agent 路径均保留。

## A1 按次直答

- `src/js/main/stream.js` 新增 `handleDirectAnswerRequest(event, requestData)`：单轮、无 tools/tool_choice、无 MCP、无 run 记录、无步骤/审批/agent-event；凭据只走 `resolveStoredProvider(providerId)`（忽略 renderer 的 endpoint/apiKey）。`stream-end` 带 `direct:true`。
- `ipc.js` 的 `send-message-stream`：`requestData.direct===true` 先于 mode 分支处理；`mode:'agent'` 旧路径不变。
- 渲染层：`sendMessage(options)` 支持 `{direct:true}`，也从 `AgentUi.consumeDirectSendIntent()` 消费 UI 的直答入口；请求带 `direct:true`；`finishChatRequest` 落 `message.direct=true`；`renderMessageItem` 加 `.agent-direct-badge`（`data-direct`）并委托 `AgentUi.decorateDirectMessage`。
- UI 工程师提供 `#send-options-btn` / `#send-options-menu` / `#send-option-direct`（发送按钮下拉）与 Alt+Enter（capture keydown → `AgentUi.startDirectSend()`）；我在 `events.js` 的 keydown 也保留 Alt+Enter 兜底，并在 UI 未提供下拉时用 `setupDirectAnswerEntry()` 建最小下拉。

## A2 三档权限

- `permissions.js`：`PERMISSION_MODES=['readonly','standard','full-auto']`、`normalizePermissionMode()`、`evaluatePermissionMode(mode, permissionInfo)`。`readonly` 对需审批（`permission==='ask'`）的工具返回 `{decision:'deny',code:'permission_mode_denied',...}`（不打开 broker、不弹审批）；`full-auto` 返回 `{decision:'auto_full'}`；`standard` 返回 null（走 v1 原审批）。
- `loop.js` 从 `data.permissionMode`（或 `data.agent.permissionMode`）读取，默认 `standard`；`permissionMode==='full-auto' && !workspace` 强制降 `standard` 并发 `agent-notice{code:'permission_mode_unavailable'}`。run 级快照写入 run header；`agent-run-start`、`stream-end`、`agent-tool-call/result`（含 skipped 路径）都带 `permissionMode`；`tool-call`/`tool-result` 记录带 `permissionMode`；full-auto 写 `approval-decision{decision:'auto_full',by:'policy',permissionMode:'full-auto'}` 审计记录且不发 `agent-approval-request`；`agent` summary 顶层有 `permissionMode`。
- `session.js`：header/index `permissionMode`（默认 standard）、`buildRunSummary.agent.permissionMode`、`listRuns()` 返回并支持 `permissionMode` 过滤；`ipc.js` `list-agent-runs` 透传过滤并把结果改成数组（`ok` 不可枚举属性，兼容旧 `{ok:true,runs}` 的消费者经 `normalizeRunList` 归一化）。
- 渲染层：`Agent.getPermissionMode(chat)` 读 chat.permissionMode（UI 保存）；`Agent.setPermissionMode(mode,chat)` 写 `state.agentPermissionMode` + chat.permissionMode；`Agent.buildRequestFields` 发 `permissionMode`。`init.js` 启动加载 chats 后把 `chat.permissionMode==='full-auto'` 重置为 `standard`（仅本会话，不跨重启）。`state.agentPermissionMode` 默认 standard。
- UI 工程师已加 `#agent-permission-mode` select、`#agent-full-auto-banner` 警示条、`#agent-full-auto-modal` 二次确认；`AgentUi.syncPermissionUi/onPermissionSelectChange/...`。

## A3 工作区第一屏 / noTools

- `loop.js`: `data.noTools===true` → `toolSchemas=[]`（不发送 tools/tool_choice）、`systemContent` 仅用 systemPrompt（不追加 Agent 指引）、不加载 AGENTS.md；仍走 Agent loop（run 记录照常，终态 completed）。
- `chat.js` `sendMessage`：agent 模式 chat 无 `workspaceId` 且未 `workspaceSkipped` 时提示并 return（保留 v1 main-loop 无工作区 `workspace_required` 原行为，direct main 测试不受影响）；`Agent.buildRequestFields` 在 `chat.workspaceSkipped===true` 时发 `noTools:true`；`Agent.skipWorkspace(chat)` 可设 `workspaceSkipped=true`。
- UI 工程师已加 `#agent-workspace-firstrun` 首屏（choose/skip）与 `#agent-input-skip-btn`；skip→`chat.workspaceSkipped=true`。
- 旧对话缺 workspace：UI `syncWorkspaceFirstRunUi` 提示 `为本次对话选择工作区`（`data-state=old`）。

## A4 MCP 进 Agent 循环

- 新增 `src/js/main/agent/tools/mcpBridge.js`：`makeMcpToolName(serverName, tool)` → `mcp__<server>__<tool>`（sanitize；>64 截断 + sha1 8 位稳定后缀）、`buildMcpToolDefinitions(tools,{session,servers,timeoutMs})` → `{name,title:'MCP · server/tool',description,parameters:inputSchema,permission:'ask',risk:'mcp',source:'mcp',mutating:true,prepare,execute}`、`createMcpBridge(servers,{signal})`（调一次 `getMcpTools`，返回 `{session,tools,definitions,close}`）。
- `loop.js`：`data.mcpServerIds`（仅 chat.mcpServerIds，不再读 `state.enabledMcpServerIds`）过滤 `settings.mcpServers` → run 开始时 `createMcpBridge` 一次（`getMcpTools` 一次），`createToolRegistry({extraTools: definitions})`；`toolSchemaTokens` 经 `textBudget.estimateToolSchemas(toolSchemas)` 计入预算（含 MCP）；run `finally` 调用 bridge.close() → `closeMcpSession(session)` 一次；失败/中止会 catch 发 `mcp_unavailable` notice。
- MCP 工具默认 `ask`（走既有 broker，allow_once/deny；拒绝回填 permission_denied）；`execute` 调 `client.callTool({name:originalName,arguments:args},undefined,{signal,timeout})`，用人工超时（默认 60s，上限 300s，`CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS` 测试注入）→ 返回 `{ok:false,status:'timeout',error:{code:'timeout'}}`；Abort → 抛 AbortError，loop 回填 cancelled；`isError` → `mcp_tool_error`；内容取 text、非文本占位。
- 选择按对话：渲染层请求 `mcpServerIds: chat.mcpServerIds`（`Agent.buildRequestFields` 读取，未选不传）。

## 测试

- `npm test`：24 suites / 281 tests 全过（含新增 `test/unit/agent-v2-acceptance.test.js` 15 项、`agent-mcp-bridge.test.js`、`agent-permissions.test.js` 增补）。
- `npm run test:electron` 61；`npm run test:agent` main 33 + crash/verify 3；`npm run test:stress` 8+1。
- 关键验证：A1 direct 无 tools 无 run 文件；A2 readonly 无审批 `permission_mode_denied`、full-auto 无审批 + auto_full 审计 + list/get 可读；A3 noTools 无 tools 无 Agent 指引；A4 MCP 命名空间/ask/复用 1 次/close 1 次/拒绝/超时/取消。

## 偏离 / 风险

- UI 工程师将权限档存 `chat.permissionMode`（并 saveChats）；主进程用启动时 `init.js` 强制把已达 full-auto 的 chat 重置 standard，以满足“不随 chat 持久化、重启回 standard”。日常会话内靠 chat.permissionMode 生效。
- `list-agent-runs` 成功返回从 `{ok:true,runs}` 改为数组（并带不可枚举 ok），为通过 v2 验收直接断言；`AgentUi.normalizeRunList`/`Agent.syncRecovery` 两种都兼容。
- `Agent.buildRequestFields` 不再从 `state.enabledMcpServerIds` 回退（旧全局工具盒勾选在 Agent 请求中不再生效，v1 old E2E 要求 mcpServerIds 不出现）。旧数据兼容走 chat.mcpServerIds 缺省空数组。
- 未做 Phase B（删 mode 分支、对比下线、迁移、文档大改）。
