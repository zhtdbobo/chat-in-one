# chat-in-one v2.2 里程碑 M1：外部 Agent 后端骨架（Codex CLI app-server）实施记录

- 日期：2026-12-16/17
- 基线：v2.1.1（HEAD `78f0b19`），未提交工作树
- 依据：`docs/agent-v2.2-arch.md` §2（外部引擎后端架构）、§5（数据兼容）、§8（M1 范围）；`docs/agent-v2.2-external-harness-arch.md` §1.2（Codex app-server 协议事实）、§3.1–§3.9
- 范围：**仅 M1**。未做 M2（`eventMap` 结构化事件映射、`approvalBridge` 审批桥）与 M3（todo、审批打磨）

## 1. 新增模块（`src/js/main/agent/external/`）

| 文件 | 职责 |
|---|---|
| `backendRegistry.js` | 后端目录（仅 `codex-cli`）、能力声明、`normalizeBackendId`/`isExternalBackend`、权限档映射（外部只 `readonly`/`standard`，`full-auto` → `standard` + `unsupportedFullAuto`）、`codexPolicyFor`（readonly→`read-only`+`never`，standard→`read-only`+`on-request`）、版本比较/最低版本 `0.147.0`/同主次版本校验、`validateSelection`、固定参数 `['app-server','--listen','stdio://']` |
| `probe.js` | 可执行文件发现（已配置 path → `CHAT_IN_ONE_CODEX_BIN`（可关）→ `PATH`+`PATHEXT` → 常见安装位置）、`--version` 解析（5s 超时）、60s 内存缓存（`clearProbeCache`）、`reason` 码 `not_configured/not_found/version_too_old/probe_timeout/probe_failed`、`versionUnverified` |
| `processHost.js` | spawn（`.cmd/.bat` 走 `cmd.exe /d /s /c` + 外层引号，`windowsHide`）、JSONL 逐行分帧（半行/CRLF/多行）、单行 8MB 上限、坏行计数回调、stderr 32KB 环形缓冲、`writeLine`（drain 语义）、`killTree`（Windows `taskkill /T /F`）、`close(graceMs)`、`runCapture`（`--version` 用）、`buildMinimalEnvironment` 白名单（不继承 `CHAT_IN_ONE_*`/`OPENAI_API_KEY`/任意密钥；`CODEX_HOME` 仅在父进程已有时透传） |
| `jsonRpcClient.js` | 自增 id 请求-响应关联（乱序响应 OK）、超时、错误响应映射 `external_rpc_error`、通知分发、服务端请求回调（未知/未处理 → `-32601` fail-closed，不挂起）、`close` 拒绝所有 pending |
| `codexAppServer.js` | `initialize`（15s）/`thread/start`（20s）/`thread/resume`（20s）/`turn/start`（20s）/`turn/interrupt`（5s）/`close` 封装，固定 app-server 参数 |
| `run.js` | `handleExternalAgentRequest()`：校验（后端白名单/已配置/已启用/工作区/并发上限/同对话单 run）→ 权限映射（full-auto 降级 + notice）→ 探活（缓存）→ spawn → initialize → `thread/resume`（失败回退 `thread/start` + notice）→ `turn/start` → L1 文本流 → 终态（`stream-end`/`stream-error`）→ `run-end`；`turn/interrupt` + 杀树；空闲看门狗（默认 180s，`CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS`）；全局并发上限（默认 3，`CHAT_IN_ONE_EXTERNAL_MAX_RUNS`）；`activeExternalRuns` 注册到 `loop.registerExternalRunShutdown` |

复用（未改内部逻辑）：`agent/events.js createAgentEmitter`、`agent/session.js RunStore`（`createRun` 新增可选 `backend`/`external`）、`agent/workspaces.js resolveWorkspace`、`agent/permissionState.js`、`agent/loop.js` 的 `activeChatControllers` 守卫（新增 `isChatControllerActive`/`acquireChatController`/`releaseChatController` 导出）。

## 2. 配置与存储

- `settings.externalEngines`（主进程独占）：`{ version:1, codexCli:{ executablePath, enabled, selectedAt } }`。
  - `store.js`：`defaultExternalEngines/normalizeExternalEngines/getExternalEngines/publicExternalEngines/setExternalEnginePath/setExternalEngineEnabled/clearExternalEnginePath`；`initStore` 懒补齐并归一化（不重写已有路径）。
  - `get-settings`：只下发投影 `{ version:1, codexCli:{ configured, enabled } }`，**永不含路径**。
  - `save-settings`：渲染层提交的 `externalEngines` 一律丢弃并按 store 归一化回填（与 `mcpServers` 同口径）。
  - 路径只能由 `choose-external-engine-path` 的原生 `showOpenDialog({properties:['openFile']})` 写入；校验绝对路径 + `statSync().isFile()`；返回 `{ok, configured}` 不含路径。

## 3. IPC / preload / 路由

新增全部 `handleTrusted`：

| channel | 说明 |
|---|---|
| `list-external-backends` | `{ok, backends:[{id,name,configured,enabled,available,version,minVersion,protocol,reason,level,capabilities}]}`（无路径） |
| `probe-external-backend` | `{backendId, refresh?}` → 单后端投影 |
| `choose-external-engine-path` | `{backendId}` → 原生对话框 → `{ok, configured}` |
| `clear-external-engine-path` | `{backendId}` → `{ok, configured:false, enabled:false}` |
| `set-external-engine-enabled` | `{backendId, enabled}` → `{ok, enabled}`（未配置时 `not_configured`） |
| `test-external-engine` | `{backendId}` → 探活 + 一次 `initialize` 握手 → `{ok, available, version, stage}` |

`send-message-stream` 路由：`backend` 缺省/`'builtin'` → `agent/loop.handleAgentRequest`（原样）；`backend === 'codex-cli'` → `agent/external/run.handleExternalAgentRequest`；**未知 backend id 也走外部 handler**（fail-closed，返回 `external_backend_invalid`），绝不静默回落内置。

preload 新增：`listExternalBackends`、`probeExternalBackend`、`chooseExternalEnginePath`、`clearExternalEnginePath`、`setExternalEngineEnabled`、`testExternalEngine`。

## 4. 渲染层最小接线

- `chat.backend`（`'builtin'` 缺省 / `'codex-cli'`）；`chat.externalThreads` 预留（切换后端/失败回退时清除）。
- `chat.js sendMessage`：外部对话只发 `{ requestId, chatId, backend:'codex-cli', providerId, modelName, messages:[当前用户消息], workspaceId, permissionMode }`，**不**构造内置 transcript、不带 `mcpServerIds`/`agentRunRefs`/`modelCapabilities`/`systemPrompt`；也不要求配置 chat-in-one 服务商。
- `agent.js`：`getChatBackend(chat)`；`buildRequestFields` 对外部对话只输出 `backend`+`workspaceId`+收紧后的 `permissionMode`；`handleEvent('agent-run-start')` 读 `backend/external` 并把 `maxSteps` 置 null；`buildSummary` 追加 `backend`/`external{threadId,model,level}`；`statusText` 外部显示「外部引擎 · L1」而非步骤计数；`syncHeader` 维护 `#agent-backend-badge`（内置 Agent / Codex（L1），点击切换）。
- `agentUi.js`：外部对话权限选择器禁用「全自动（外部引擎不支持）」；`full-auto` 状态自动回退 standard；`syncExternalFallback` 挂在 `Agent.syncHeader` 包装里。
- 新增 `src/js/externalEngines.js`：设置页「外部引擎」页签（引擎名/检测状态/版本、选择可执行文件、测试连接、清除、启用开关、说明文案）、`selectChatBackend`（空对话直接切；有消息弹确认；运行中拒绝；切回内置清 `externalThreads`）、`retryWithBuiltinAgent`（去掉最后一条用户消息与失败回复、切 builtin、回填输入框，不静默重放）。
- `index.html`：`#agent-backend-badge`、`#agent-external-fallback`(+`-retry`)、`tab-external` 页签与 `#external-engine-list`；`src/assets/css/sidebar-v21.css` 追加外部引擎/徽标/回退条样式。
- `events.js`：委托 `#agent-external-fallback-retry`、`#agent-backend-badge`。
- `settings.js`：打开设置时 `initExternalEngineSettings()`。

## 5. 安全约束落地

1. **最小环境变量**：`buildMinimalEnvironment` 只透传 `PATH/SystemRoot/windir/SystemDrive/ComSpec/PATHEXT/TEMP/TMP/HOME/USERPROFILE/LANG/APPDATA/LOCALAPPDATA/NUMBER_OF_PROCESSORS` + 父进程已有的 `CODEX_HOME` + `NoDefaultCurrentDirectoryInExePath=1`；单测断言不含 `CHAT_IN_ONE_AGENT_TEST`/`OPENAI_API_KEY`/`DEEPSEEK_API_KEY`/自定义密钥。
2. **不注入 chat-in-one 凭据**：外部 run 只从 `settings.externalEngines` 取路径；`resolveStoredProvider` 结果不进入子进程（外部请求也不调用它）。
3. **cwd 主进程校验**：只用 `workspaces.resolveWorkspace(workspaceId)` 的真实路径；渲染层传入的路径字段一律忽略；无工作区 → `external_workspace_required` 且不 spawn。
4. **不可信输出**：外部文本只经 `stream-chunk`/`agent-notice` 的字符串字段下发（渲染层走既有 `textContent`/`renderMarkdownSafe` 管线）；notice 文本去控制字符并截断 600 字。
5. **协议边界**：单行 8MB 上限（超限终止）；坏行回调；未知服务端请求一律 `-32601` 拒绝 + notice；stderr 只进环形缓冲，不上屏全文。
6. **权限语义**：外部只 `readonly`/`standard`；`full-auto` 强制降级 + `agent-notice{code:'external_full_auto_unsupported'}`；L1 期间任何审批类服务端请求直接拒绝 + `external_approval_unsupported` notice。
7. **超时与杀树**：initialize 15s / thread 20s / turn ack 20s / interrupt 5s / 优雅退出 3s 后 `taskkill /T /F`；空闲看门狗 180s。
8. **数据只增不改**：`chat.backend`、`chat.externalThreads`、`message.agent.backend`、`run-header.backend/external`；`schemaVersion:2` 不变；旧数据不重写。

## 6. 测试

新增：
- `test/unit/agent-external-process.test.js`（26 项）：backendRegistry 目录/白名单/权限映射/版本比较/选择校验；probe 版本解析/发现顺序/缓存/旧版本/缺失；processHost 最小环境、`.cmd` 包装、分帧、坏行、超限行、`runCapture` 超时、stderr 环；jsonRpcClient 乱序关联/超时/错误/通知/服务端请求 fail-closed/坏消息/close。
- `test/unit/agent-external-ipc.test.js`（13 项）：`get-settings` 投影不含路径、`save-settings` 回填、path helpers、6 个 IPC（含原生对话框与非法路径）、`send-message-stream` 路由（builtin/缺省/codex-cli/未知）、外部 run 的 L1 文本流 + run header `external` + 无步骤/工具/审批事件、full-auto 降级、崩溃终态、空消息拒绝。
- `test/fixtures/fake-codex-app-server.cjs`（模拟 JSONL JSON-RPC：initialize/thread/turn/delta/turn-completed/interrupt/crash/hang）、`test/fixtures/fake-codex.cjs`（`--version` + app-server 转发）。

改动既有测试（仅期望随契约更新）：`test/unit/ipc.test.js` 的 `save-settings` 期望增加 `externalEngines` 回填字段。

最终结果（清除 `ELECTRON_RUN_AS_NODE`）：
- `npm test`：**33 套件 / 407 项**全过（v2.1.1 基线 31/368 → +2 套件 / +39 项）
- `npm run test:electron`：passed 60
- `npm run test:agent`：main 48 + crash 1 + verify 3
- `npm run test:stress`：long-text 7 + agent-stress 1
- `npm run test:agent-only`：passed 27

## 7. 遗留与后续（M2/M3 范围，本次未做）

- **未实现结构化事件映射**（`eventMap.js`）：外部工具卡片、`agent-step-start`、usage、`turn/plan/updated` 均未映射；L1 只发文本流 + notice。因此 `backendRegistry` 对 codex-cli 声明 `capabilities.structuredEvents:false`、`level:'l1'`，UI 徽标显示「Codex（L1）」并提示不展示步骤/审批。
- **未实现审批桥**（`approvalBridge.js`）：L1 期间所有服务端审批请求直接拒绝（fail-closed）。
- 未新增 `test/electron/agent-external.cjs` 真实链路 E2E（架构 §7.1 建议 M1/M2 各阶段补；本轮用真实子进程的单测覆盖了 spawn/协议/终态/崩溃）。
- 未做 `chat.externalThreads` 的 UI 展示与切换工作区时的自动清理（run header 已为权威来源，`findPreviousThread` 按 workspaceId 过滤）。
- 未接 `continueFromRunId`（架构 §2.10 明确外部 run 不支持「继续执行」）。
- 未做真实 Codex 冒烟（`CHAT_IN_ONE_CODEX_SMOKE=1` 脚本），因此 `standard` 权限映射（read-only 沙箱 + on-request）尚未在真实 Codex 上验证，与架构 §9 的风险项一致。
- `docs/` 既有文档未改（按要求）；`package.json` version 未改；未 git commit。

## 8. 2026-12-18 收尾：真实 Codex 冒烟 + Electron 外部 E2E

### 8.1 真实冒烟（详见 docs/agent-v2.2-m1-smoke-report.md）
- 环境：真实 codex-cli 0.147.0（`codex.cmd`）；本机 `codex login status` 为 Not logged in（认证来自用户级 env，按安全约束子进程不继承），冒烟用**临时 CODEX_HOME**（不碰用户 `~/.codex`）；中转站 403 无额度，文本由本机 127.0.0.1 Responses 桩产生，codex 进程/协议/线程/取消/审批请求/沙箱均为真实。
- 通过：probe（0.147.0）/ `test-external-engine` initialize / 只读档文本流 / 停止（turn/interrupt） / 崩溃与坏路径回退 / full-auto 降档 / thread/resume 第二轮。
- 发现并修复：
  1. `turn/start` 的 `sandboxPolicy` 必须是对象 `{type:'readOnly'}`（原代码传字符串 → 真实 codex -32600）；
  2. `turn/interrupt` 必须带 `turnId`（原代码只传 threadId）；
  3. `startedWith` 在 resume 失败回退 start 时改为 `thread/start`；
  4. 安全评审 B1：`shutdownAgentRuns` 现在等待外部 shutdown hook（直接 killTree），并纳入同一超时预算；
  5. **按 PRD §2.3/§14 把外部权限收成只读**：`backendRegistry.permissionModes=['readonly']`；`mapPermissionMode` 把 standard/full-auto 都收成 readonly（full-auto 带 `unsupportedFullAuto`，standard 带 `unsupportedMode`）；`run.js` 发 `external_full_auto_unsupported` / `external_mode_downgraded` notice；`chat.js`/`agent.js` 外部分支固定发 `permissionMode:'readonly'`；`agentUi.js` 外部对话禁用「标准」「全自动」并标「待验证」。
- `standard` 档结论：**暂不开放**。真实 codex 在 read-only + on-request 下只读命令直接执行、写操作被沙箱拒绝、只有显式 `sandbox_permissions=require_escalated` 才发 `item/commandExecution/requestApproval`；M1（L1）无审批桥只能 fail-closed 拒绝。审批请求协议本身已在真实 codex 上验证可用（字段与架构 §3.5 一致），等 M2 审批桥落地并复测后再开放 standard。

### 8.2 Electron 外部链路 E2E（新增 `test/electron/agent-external.cjs`，`npm run test:external`）
9 项检查全过：配置（原生对话框 mock → choose + enable）→ 设置页/投影不泄露路径 → 选后端 + UI 发送 L1 文本流（徽标/模型只读标签/MCP 隐藏/请求只带当前用户消息/固定只读/run-header external）→ 停止（turn/interrupt + cancelled）→ 崩溃回退（失败条 + 改用自带 Agent 重试）→ full-auto 降档 notice → 无泄漏。

### 8.3 测试结果（清 ELECTRON_RUN_AS_NODE）
- `npm test`：34 套件 / 419 项全过
- `npm run test:electron`：passed 60
- `npm run test:agent`：main 48 + crash 1 + verify 3
- `npm run test:stress`：long-text 7 + agent-stress 1
- `npm run test:agent-only`：passed 27
- `npm run test:external`：passed 9

### 8.4 其它渲染层收尾
- 徽标改为「Codex · 实验性 · 仅文本」；外部对话隐藏模型下拉并显示只读标签「Codex · 当前模型」（`ui.js`）；切换/回退时同步刷新模型选择器与 MCP 选择器；切换确认文案补充「历史步骤保留可见 / Codex 不继承本对话之前的上下文」。
- 未改：`package.json` version（仍 2.1.1）、未 git commit、未改 docs 既有文档。

## 9. 2026-12-18 安全评审 R1–R13 / 验收低优先 L1–L8 收尾

### 9.1 安全评审应修（本轮全修，均有单测）
- R1 并发上限 TOCTOU：`run.js` 在第一个 await（probe）之前就 `activeExternalRuns.set(controller)` 预留槽位并注册 shutdown hook；finally 统一 delete。
- R2 / L8 主进程以 store 的 `chat.backend` 为权威：`ipc.js send-message-stream` 先读 store chats 的 backend，与请求不一致时以 store 为准并 `agent-event{type:'agent-notice',code:'external_backend_mismatch'}`；store 无该 chat 时按渲染层白名单；`run.js readStoredChatBackend()` 在 handler 内二次拒绝被篡改的 builtin chat（`external_backend_mismatch`）。
- R3 外部 run 权限档与权威态取更严：`run.js` 用 `permissionState.getEffectiveAuthoritativeState` + `stricterPermissionMode` 再 `mapPermissionMode`；被收紧时发 `external_permission_clamped` notice。
- R4 / L7 打包版 `CHAT_IN_ONE_CODEX_BIN` 失效：`probe.envOverrideAllowed()`，`app.isPackaged===true` 时仅 `CHAT_IN_ONE_CODEX_TEST_SMOKE=1` 才允许 env override；`discoverExecutable` 的 allowEnv 默认改用它。
- R5 未配置/未启用不得 spawn：`probeExternalBackend` 默认 `requireConfigured=true`（未配置直接返 `not_configured`，不 discover/不 spawn）；`test-external-engine` 未配置返 `{ok:false,code:'not_configured'}`；list/probe 复用默认。
- R6 坏行/超长行终止 run：`processHost` 超长行（带换行）也 `fail + killTree`；`codexAppServer` 加 `onMessage` 透传；`run.js` 传 `onBadLine` 计数（连续 20 行 → `failFatal('external_protocol_error')`，首行发 `external_protocol_bad_line` notice）；`onProtocolError`/`onProcessError` 改 `failFatal`（spawn 错误 → `external_process_error`，行超长 → `external_protocol_error`），不再只发 notice。
- R7 取消后不再 spawn/发 turn：`throwIfAborted()` 加在 probe 前后、spawn 前、initialize 前后、thread 前后、startTurn 前；abort 监听在 turn 未开始时 `client.close()` 立刻解除 pending RPC。
- R8 `runCapture` 超时杀整棵进程树：抽出 `killProcessTree(child)`（taskkill /T /F），`processHost.killTree` 与 `runCapture` 超时两处共用。
- R9 外部 run 登记工作区占用：`workspaces.acquireWorkspace(workspaceId, 'external:<requestId>')` / finally `releaseWorkspace`（removeWorkspace 期间返回 in_use）。
- R10 恢复横幅/继续执行不对接外部 run：`agent.js refreshRecoveryMap` / `getRecoveryInfo` 过滤 `backend !== builtin`；`continueRun` 对外部 chat/summary 返 `{ok:false, code:'external_continue_unsupported'}`；`agentUi.collectRecoveryItem` 过滤；`session.listRuns`/index 增加 `backend` 字段（只增）。
- R11 AC-11 降档有原因提示：`externalEngines.selectChatBackend` 切到 codex-cli 且原档≠readonly 时降为 readonly 并发 warning；`agentUi.syncPermissionUi` 的静默收紧补一次 `showNotification`（每 chat 一次）。
- R12 外部对话禁止授予 full-auto：`ipc.js request-agent-permission-mode` 对 `chat.backend==='codex-cli'` 返 `external_full_auto_unsupported`（在原生确认前）；`set-agent-permission-mode` 同样在消费 token 前拒绝。
- R13 错误文本脱敏：新增 `run.sanitizeErrorText(text, executablePath, workspacePath)`（替换 executablePath 及父目录→`<external-engine>`、`C:\Users\<user>`→`%USERPROFILE%`），`emitNotice`/`emitTerminalError`/catch 统一走它；`test-external-engine` 的 message 也走它。

### 9.2 验收低优先 L1–L8
- L1 徽标文案（Codex · 实验性 · 仅文本）、L2 确认文案（历史步骤保留可见 / Codex 不继承…）已在 2e58d30 修复。
- L3 消息级引擎元信息：`chat.js` 为 assistant 消息渲染 `.message-engine-meta`（「由 Codex 执行 · thread <前8位> · 模型 xxx」）；`agent.messageFromRun` 从 header 回填 backend/external。
- L4 已修（startedWith 回退）。
- L5 initialize/thread 早期失败有 run 文件：`run.js ensureEarlyRun()`（catch 且 probe 已通过时 createRun，带 backend/external、status error）。
- L6 Jest worker 告警：**未修**。`--detectOpenHandles` 无任何报告；且 --testPathIgnorePatterns 排掉外部相关套件后偶发也会出现（与外部套件无必然关系），属 Jest worker 池偶发，未定位到属于本轮代码的句柄。
- L7 同 R4；L8 同 R2。

### 9.3 顺手处理的建议项
- S1 空用户文本校验前移到 probe/spawn 前；S3 行长用 UTF-8 字节；S4 model 限 100/threadId 限 200 字符并去控制字符；S5 truncateNotice 去 U+2028/U+2029、stripAnsi 加 OSC/C0；S6 findOnPath 要求绝对路径、choose 扩展名白名单（exe/cmd/bat）；S7 test-external-engine 握手 cwd=os.tmpdir()；S9 test-external 错误脱敏。未做：S2（导出导入 backend 清洗）、S8（L1 审批回 decline 而非 -32601）、S10（settings 全量白名单）。

### 9.4 本轮测试
- 新增 `test/unit/agent-v2.2-m1-renderer-fixes.test.js`（5 项：R10/R11/L3）
- `agent-external-ipc.test.js` +10 项（R1/R2/R3/R4/R5/R6/R7/R12/R13/L5）
- `agent-external-process.test.js` +1 项（R8）；`agent-v2.2-m1-acceptance.test.js` +1 项（R9）
- 全量：**35 套件 / 436 项**；`npm run test:external` 9 项；`npm run test:electron`、`npm run test:agent` 全绿
