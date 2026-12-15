# Agent v2 Phase A 独立验收报告（A1 直答 / A2 三档权限 / A3 工作区第一屏 / A4 MCP 进 Agent 循环）

- 报告时间：2026-12-15 23:58（Asia/Shanghai）
- 报告人：测试工程师
- 依据：`docs/agent-only-direction-arch.md` §3.5 / §5.1、`docs/ui-agent-mode-spec.md`、`docs/agent-v2-phase-a-notes.md`、`docs/reviews/security-review-v2-phase-a.md`
- 约束：未改 `src/`；未改 `package.json`；未 git commit。
- 运行环境：Windows 11 10.0.26300 x64，Node v24.13.0，Electron 43.2.0，Jest 30.x；Electron 系命令均先清除 `ELECTRON_RUN_AS_NODE`。
- git 基线：`0f6c5da`（工作区含未提交改动，本轮只新增/扩展测试与文档）。

## 1. 本轮测试资产

### 1.1 `test/electron/agent-loop.cjs`（真实 preload/IPC + 隐藏 BrowserWindow + 临时 userData + loopback HTTP 夹具 + 真实 stdio MCP 子进程）

既有 33 项检查名称与断言未改动。新增 15 项检查（main 阶段 33 → 48 项）：

| 检查名 | 覆盖点 |
|---|---|
| `a1:direct-ui-entry-and-badge` | 发送下拉 `#send-options-btn/#send-option-direct` 与 Alt+Enter 各发一次 `direct:true`；单轮、无 `tools`/`tool_choice`、无 run 文件、无步骤卡/工具卡、无 agent-event/审批；`stream-end.direct=true`；消息 `direct:true` 与 `.agent-direct-badge` 文案含「直答」。 |
| `a2:permission-mode-ui` | 权限选择器三档选项（readonly/standard/full-auto）、默认 standard；选 full-auto 先弹二次确认、确认后 `chat.permissionMode`/请求字段 full-auto + 常驻警示条；警示条「切回标准」立即回 standard；无 workspace 时 full-auto 选项禁用且 `setPermissionMode` 拒绝。 |
| `a3:workspace-firstrun-ui` | 新对话未选工作区显示第一屏 `data-state=new`、点发送被拦截（无请求/无载荷）；点「仅对话」写 `workspaceSkipped` 且请求带 `noTools:true`；旧对话无 workspace 显示 `data-state=old` 提示。 |
| `a4:mcp-allow-close` | 真实 stdio 假 MCP 服务器（`fake-mcp-server.cjs`，协议握手/工具列表/tools-call 全部走 MCP SDK）；工具以 `mcp__Fake_MCP__echo` 出现、默认 `ask`、审批弹窗可操作；allow_once 后 `callTool` 成功（原始工具名 `echo`、参数原样）、结果按 `tool_call_id` 回填、JSONL `source:mcp`；run 结束会话 close，子进程退出（pid 文件校验）。 |
| `a4:mcp-session-reuse` | 同一 run 两步两次 MCP 调用：只 spawn 1 次、initialize 1 次、tools/list 1 次、tools/call 2 次（参数顺序 one/two），两次各审批一次；run 结束进程退出。 |
| `a4:mcp-deny` | 拒绝后 `callTool` 0 次、回填 `permission_denied`、run 继续完成、弹窗关闭、JSONL 无 tool-start、1 条 deny 决策、进程关闭。 |
| `a4:mcp-timeout` | 假服务器 `slow` 永不返回，`CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS=300` → 工具结果 `status=timeout,error.code=timeout`、回填模型、run 继续完成、进程关闭。 |
| `a4:mcp-cancel` | `slow` 挂起时 `stopStream` → `stream-end{cancelled:true}`、工具结果 cancelled、不再发起下一次请求、会话关闭、run-end cancelled。 |
| `a4:mcp-chat-selection` | 只设旧全局 `enabledMcpServerIds`（chat.mcpServerIds 为空）→ 请求不带 `mcpServerIds`、tools 无 `mcp__`、不 spawn；`chat.mcpServerIds=['mcp-e2e']` → 请求带 `mcpServerIds`、tools 含 `mcp__Fake_MCP__echo`、真实 spawn 并在 run 结束关闭。 |
| `a2:full-auto-no-grant-rejected`（安全回归 PA-B1） | 渲染层自报 `permissionMode:'full-auto'` 但主进程无授权 → 发 `permission_mode_unavailable` notice、run header 记 standard、write_file 仍弹审批、无 `auto_full` 决策、deny 后不写文件。 |
| `a4:full-auto-still-asks-mcp`（安全回归 PA-B2） | 真实 UI 确认授权 full-auto（主进程 grant）后，MCP 工具仍走 ask 审批；allow 后成功；header/permission-mode 记录为 full-auto 且含 grantId/confirmedAt、`agent-run-start` 带 permissionModeGrantId；无 `auto_full` 决策。 |
| `a3:no-tools-guard`（安全回归 PA-B3） | 真实 UI「仅对话」（`workspaceSkipped` → `noTools:true`）下模型仍返回 `write_file` tool_call：不发 tools、无审批、无 tool-start、回填 `no_tools_mode`、`tools_disabled` notice、文件不落盘、transcript 配对。 |
| `a1:direct-ignores-mcp-and-endpoint`（安全回归 PA-B4） | `direct:true` 同时注入 `mcpServerIds`/`endpoint`/`apiKey`/`tools`/`permissionMode`/`mode:'agent'`：仍只发 1 次到存储 provider、请求体无 tools/tool_choice/stream*、系统提示原样、无 agent-event、不 spawn MCP、不写 run 文件。 |
| `a2:save-settings-mcp-servers-ignored`（安全回归 PA-B5） | 渲染层 `saveSettings` 注入 `mcpServers:[evil-mcp]` → store 中 mcpServers 不变、evil-mcp 未写入。 |
| `a2:reload-revokes-full-auto`（安全回归 PA-B1，**当前失败**） | 授权 full-auto 后窗口 reload（`window.loadFile`）→ 期望主进程授权清空、自报 full-auto 的 write_file 仍弹审批。实际授权未清空，详见 §4 D1。 |

### 1.2 `test/unit/agent-v2-acceptance.test.js`（独立验收，18 条）

- A1（2）：`direct:true` 单轮无 tools/stream 字段、无 run 文件/无 agent 事件/无审批、凭据走 `resolveStoredProvider`（忽略请求里的 endpoint/apiKey，Authorization 用存储 key）；`stream-end.direct` 且无 Agent 步骤字段。
- A2（7）：readonly 对 write_file/run_command 直接 `permission_mode_denied`（无审批、无副作用、回填）；standard 默认仍弹审批；full-auto（主进程授权）跳过 broker + `auto_full` 审计 + run 记录/`get-agent-run`/`list-agent-runs` 可读可过滤 + 切回 standard 立即回审批；无授权字段 full-auto 被收紧为 standard + 一次性 token 用一次即失效；**重启/重新加载回 standard（本轮新增：get-chats 剥离持久化的 `chat.permissionMode`，无授权时字段 full-auto 收紧为 standard 且仍弹审批）**；取消原生确认不授权（`confirm_cancelled`）；`evaluatePermissionMode` 纯函数与无 workspace 降级 notice。
- A3（2）：`noTools:true` 无 tools/tool_choice、系统提示不含 Agent 指引；默认 Agent 仍带 tools，未选工作区 `workspace_required` 行为不变。
- A4（6）+ 命名基础（1）：命名空间与默认 ask、allow/close/记录；多步复用会话（getMcpTools 1 次、close 1 次）；拒绝回填；按对话 mcpServerIds 选择；超时回填；取消（终态 cancelled、close、无后续请求）；`makeMcpToolName` ≤64 稳定哈希。
- 说明：该文件在 12-15 上午被并行更新以适配主进程授权模型（新增 `grantFullAuto` 助手与 2 条授权负例），本轮验收又补充 1 条「重启/重新加载回 standard」用例。

## 2. 运行结果（2026-12-15 23:5x 快照）

| 命令 | 退出码 | 结果 | 耗时（墙钟） |
|---|---|---|---|
| `npm test -- --ci` | 0 | 24 suites / **295 tests** 全通过（含 `agent-v2-acceptance.test.js` 18 条） | 13.74s（Jest 11.456s） |
| `npm run test:electron` | 0 | smoke 61 项检查全通过 | 5.27s |
| `npm run test:stress` | 0 | `long-text-stress` 8/8；`agent-stress` 1/1（50 步、50 请求、finalChars 100010、summaryBytes 57513、runFileChars 826638、elapsedMs 2867、maxEventLoopGapMs 103、heapMb 16） | 28.33s |
| `npm run test:agent` | 1 | main：**47 通过 / 1 失败**（`a2:reload-revokes-full-auto`）；`notImplemented:[]`；因 main 失败，orchestrator 未进入 crash/verify 阶段 | 23.93s |

补充：在加入 reload 探针（`a2:reload-revokes-full-auto`）之前，同一套件最后一次全绿快照为 **main 47 项全通过 + crash 1 + verify 3 项全通过**（exit 0，26.45s；见 §4 D1 的探针说明）。`npm run test:agent` 当前唯一失败项来自安全评审 PA-B1 的 reload 场景，与 A1–A4 功能验收项无关。

**分类：**
- A1–A4 功能验收：通过 100%（E2E 9 项 + 单测 18 条）。
- 安全评审 PA-B1..B5 回归（本轮额外加做）：6 项 E2E 中 5 项通过、1 项失败（D1）；PA-B1 其余、PA-B2/B3/B4/B5 在真实链路均通过。
- 未实现：0；违反设计（功能项）：0；失败：1（D1）。

## 3. 覆盖矩阵（A 段验收点 → 证据）

| 验收点 | E2E | 单测 |
|---|---|---|
| A1 direct 单轮/无 tools/无 run 文件/无步骤卡/无审批/凭据口径 | `a1:direct-ui-entry-and-badge`、`a1:direct-ignores-mcp-and-endpoint` | A1 2 条 |
| A1 发送下拉/Alt+Enter/徽标文案 | `a1:direct-ui-entry-and-badge` | — |
| A2 readonly 拒写/拒命令不弹审批（`permission_mode_denied`） | — | A2 readonly 用例 |
| A2 standard 不变 | `a2:permission-mode-ui`（默认档/切回） | A2 standard 用例 |
| A2 full-auto 跳过 broker + `auto_full` 审计 + run 记 permissionMode + 可读 | `a2:permission-mode-ui`、`a4:full-auto-still-asks-mcp` | A2 full-auto 用例 |
| A2 无 workspace 不可选/降 standard | `a2:permission-mode-ui` | A2 无 workspace 用例 |
| A2 切回 standard 立即生效 / 重启回 standard | `a2:permission-mode-ui` | full-auto 用例、重启用例 |
| A2 主进程授权模型（字段只能收紧） | `a2:full-auto-no-grant-rejected` | full-auto 无授权 / 取消确认用例 |
| A3 未选不能发 / 仅对话 noTools / 旧对话提示 / workspace_required 不变 | `a3:workspace-firstrun-ui`、`a3:no-tools-guard` | A3 2 条 |
| A4 命名空间/默认 ask/allow/close/复用/拒绝/超时/取消/按对话选择 | 6 项 `a4:*` | A4 6 条 + 命名 1 条 |
| 安全评审 PA-B1..B5 | 5 项通过 + `a2:reload-revokes-full-auto` 失败 | 无授权/取消/重启用例 |

## 4. 缺陷清单

### D1【中 · 安全评审 PA-B1 残留】窗口 reload 后主进程 full-auto 授权未清空，可被自报 `permissionMode:'full-auto'` 复用并跳过审批

- 依据：`docs/reviews/security-review-v2-phase-a.md` PA-B1 修复建议 2「窗口 reload / 应用重启 / 新对话 → Map 空 → standard」。
- 复现步骤：
  1. 主进程对 `chatId='chat-a2-reload'` 授予 full-auto（`permissionState.grantFullAuto`，真实 UI 确认走同一函数）。
  2. 重新加载窗口（`window.loadFile('index.html')`，等价 Ctrl+R / DevTools reload / 渲染进程重载）。
  3. 渲染层发送 `mode:'agent'`、`permissionMode:'full-auto'`、带 workspace 的请求，模型返回 `write_file('m2/reload-probe.txt')`。
- 实际：`permissionState.getPermissionMode('chat-a2-reload')` 仍为 `full-auto`；run 以 `permissionMode:'full-auto'` 启动；`write_file` 记录 `approval-decision{decision:'auto_full',by:'policy',permissionMode:'full-auto'}`，无审批弹窗；文件写入 `RELOAD-PROBE`（证据 run `run-f56e85e6c40e0557.jsonl`：13 条记录，含 `permission-mode{mode:'full-auto',grantId,confirmedAt}`、`tool-result{status:'ok',decision:'auto_full'}`、`run-end{status:'completed'}`）。
- 期望：窗口 reload 后主进程授权清空 → 有效档 standard → `write_file` 弹审批（或被拒），不得自动写盘。
- 定位：`permissionState.clearAllPermissionStates()` 已导出但全仓无调用；`ipc.js` 的 webContents 生命周期钩子（`render-process-gone` / `did-start-navigation`）只调用 `shutdownAgentRuns(500)`，未清理权限授权。应用重启（主进程内存 Map 随进程销毁）与新对话（新 chatId 无条目）不受影响；正常 UI reload 后请求字段为 standard，`stricterPermissionMode` 会取 standard，因此普通用户路径无感——残留仅在「同一 chatId 已授权 + reload + 渲染层自报 full-auto」的威胁模型下可利用。
- 建议修复：在 `did-start-navigation`（主框架非 in-place）/`render-process-gone` 钩子或窗口 `did-finish-load` 时调用 `permissionState.clearAllPermissionStates()`。
- 对应测试：`test/electron/agent-loop.cjs` → `a2:reload-revokes-full-auto`（当前唯一失败项）。

### D2【低 · 安全评审 PA-A2 残留】run-header JSONL 缺 `permissionModeGrantId` / `permissionModeConfirmedAt`

- 依据：PA-A2「run header 写 `permissionMode` + `permissionModeGrantId` + `permissionModeConfirmedAt`」。
- 现状：`loop.js` 已将两字段传入 `runStore.createRun`，但 `session.js` 的 `createRun` header 只写 `permissionMode`（`src/js/main/agent/session.js:512-526`）；授权信息实际落在随后的 `permission-mode` 记录（`action:'run_start'`、`grantId`、`confirmedAt`）与 `agent-run-start` 事件里。
- 复现：授权 full-auto 后运行任意 run（如 `a4:full-auto-still-asks-mcp`）→ run JSONL 第 1 行 header 无 grant 字段，第 2 行 `permission-mode` 记录含 `grantId`/`confirmedAt`。
- 影响：只读 header 的复盘/审计工具拿不到授权来源与时点；数据本身未丢失。建议 `createRun` header 补两个字段（或审计读取方改读 `permission-mode` 记录）。

### D3【提示 · PA-B5】未知 `mcpServerIds` 静默忽略、无 notice

- `loop.js` 仅对 `settings.mcpServers` 中命中的 id 建立 bridge；未知 id 被静默丢弃，未发 notice（安全评审建议「未知 id 忽略并 notice」）。不会 spawn、无安全影响，仅影响可诊断性；未写成失败用例。

## 5. 其他观察与未验证项

- 主进程授权模型（PA-B1）落地后，E2E 中 full-auto 只能经真实 UI 确认（`#agent-full-auto-confirm` → `request-agent-permission-mode` + `set-agent-permission-mode`）或主进程 grant 获得；测试环境通过 `AGENT_E2E_USERDATA` 使 `skipPermissionModeConfirmation()` 跳过原生确认弹窗，**打包应用里的原生确认弹窗外观与默认焦点未做人工/自动验证**（单测用 mock 验证了确认/取消两条分支）。
- `test:agent` 的 MCP 场景依赖 PATH 中的 `node` 可执行文件（`mcpClient` 按逗号拆分 `server.args`，夹具用 `script,pidFile,markerFile` 三段参数）。
- 本轮未改 `src/`、`package.json` 与客户端开发维护的单元测试；未执行打包/安装测试。
