# v2「纯 Agent 化」测试变更总账（test-change-log-v2）· 定稿 v1.0

- 状态：**定稿 v1.0（B4 独立验收完成）**
- 定稿时间：2026-12-16 01:10（Asia/Shanghai）
- 盘点/审核/定稿：测试工程师
- 依据：`docs/agent-only-direction-arch.md` §2.1–§2.8 / §3.3 / §3.5（B4）/ §4.1 / §5.1、`docs/reviews/security-review-v2-phase-a.md`、`docs/reviews/security-review-v2-phase-b.md`、`docs/agent-v2-phase-b-acceptance-report.md`
- 约束：测试工程师只改测试与文档，未改 `src/`、未改 `package.json`、未 git commit。
- git 基线：`0f6c5da` + 未提交改动。
- 说明：B4 验收期间客户端开发并行落地了 Phase B 安全评审修复（PB-B1 / PB-A1..A6 / PB-S1..S3）及对应测试；本总账以 **2026-12-16 01:10 最终快照** 为准，包含这些修复带来的测试新增。

## 0. 最终基线（2026-12-16 01:10 实跑）

| 资产 | v1.3 基线（B 改造前） | v2 最终（B 改造后） | 说明 |
|---|---:|---:|---|
| Jest（`npm test`） | 24 suites / 295 tests | **26 suites / 305 tests** | 原 295 = 264 未改 + 20 改写 + 11 删除；新增 21（客户端开发 16 + B4 独立验收 5） |
| `test:electron`（renderer-smoke） | 61 checks（上报口径） | **60 checks（上报口径；实际断言 63 条）** | 删 10 项对比检查、新增 9 项、适配 3 项；外部断言 7 → 10 条但 `passed` 仍按 +7 上报（见 §6 观察 2） |
| `test:agent`（agent-loop.cjs） | main 48 + crash 1 + verify 3 | **main 48 + crash 1 + verify 3** | 检查名不变；3 处断言适配去 mode；B4 补 2 条 run header grant 字段断言；`a2:reload-revokes-full-auto` 已通过（D1 修复） |
| `test:stress` | long-text 8 + agent-stress 1 | **long-text 7 + agent-stress 1** | comparison case 删除；7 项改走 Agent 默认路径（noTools）；B4 补回输出上限 warning 断言 |
| `test:agent-only`（B4 新增，`npx electron test/electron/agent-only.cjs`） | — | **15 checks** | 纯 Agent 默认路径 / 直答 / 工作区首屏 / readonly / PB-B1 授权作用域 / 旧数据兼容 5 类 / 导出导入 / 缺 run 文件降级 |

## 1. 变更说明

### 1.1 v2 契约变化（B1 / B2 / B3 + 安全评审修复）

1. **B1 请求路径统一（去 mode）**：删除 `chat.mode` / `requestData.mode` / `isAgentChat` 分支与旧 `handleStreamRequest`；`sendMessage()` 只有一种请求 shape（`Agent.buildRequestFields`，不写 `mode`）；`send-message-stream` 默认走 `handleAgentRequest`，`direct === true` 走 `handleDirectAnswerRequest`；旧 `mode` 入参字段被忽略；直答凭据统一 `resolveStoredProvider(providerId)`；`stopChatRequests` 统一为 Agent 权威终态等待语义（保留 2s 兜底）。
2. **B2 对比下线**：删除 `state.isComparisonMode` / `selectedComparisonModels` / 对比开关 / 对比选择弹窗 / 新分栏；旧对比会话标 `legacyComparison=true` 只读（复用旧分栏渲染、隐藏输入区、不可发送）；`permissions.canUseAgentMode` 删除。
3. **B3 旧数据与导入导出**：`normalizeChatShape/normalizeChats`（`init.js` 加载时懒兼容、幂等、不删旧字段）；旧对比只读标记；`prepareChatsForExport` 加 `schemaVersion:2`；`importChats` 接受无 `schemaVersion` 的旧导出并 normalize。
4. **Phase B 安全评审修复（验收期间并行落地）**：
   - PB-B1（阻断）：full-auto 授权绑定 `(chatId, workspaceId)`（`permissionState.js` 记 `workspaceId`；`getEffectiveAuthoritativeState` 在 workspace 不匹配时降 `standard` 并 notice）；`request-agent-permission-mode` 校验对话/工作区一致性；grant 在 `set-agent-permission-mode` 消费一次性 token 时才写入；切换对话/删除对话清除 grant 与 token；去掉 `state.agentPermissionMode` 跨对话全局回退。
   - PB-A1/A2/A3：测试环境跳过原生确认要求 `!app.isPackaged`；确认期间 reload/导航使确认失效；原生确认与渲染层文案共享关键事实（提示注入、非沙箱、无回滚、失效条件）。
   - PB-A4：`save-settings` 无条件保留旧 `mcpServers`。
   - PB-A5：导入剥离 `permissionMode`/`workspaceSkipped`/`mcpServerIds`，`workspaceId` 仅在已注册时保留；导出不再带 `permissionMode`。
   - PB-A6：`noTools` continuation 不再重跑未完成的只读/网络工具。
   - PB-S1/S3：任何旧 `isComparisonMode` 或含 `comparisonModelId/Name` 消息的会话都标只读；`save-chats` 落盘剥离 `permissionMode`。

### 1.2 测试处置原则（依据 §4.1）

- 旧 stream 基线由「直答通道」转生（断言保留/加强，入口改 `handleDirectAnswerRequest`）。
- 只有两类专用条目退出：① comparison 对比专用；② 旧普通聊天 MCP 两轮专用（MCP 已迁入 Agent 循环，由 A4 测试覆盖）。
- renderer 的请求状态 / 压缩 / 附件 / 上下文用例改到 Agent 默认路径后保留原断言；fixture 补 `workspaceId` 等 v2 前置。
- agent-\* 测试全留；请求 `mode` 字段不再分发，断言改为 no-mode 新契约；run header / 消息内部 `mode:'agent'` 兼容标记保留。
- 新增验收：`test/electron/agent-only.cjs`、`test/unit/agent-v2-phase-b-acceptance.test.js` 及客户端开发的 PB 安全测试。

### 1.3 处置口径（图例）

| 处置 | 含义 |
|---|---|
| 未改 | 测试/断言不变（含仅同步 import/mock 路径） |
| 改写/适配 | 保留原核心断言，入口/字段/fixture/终态语义随 v2 契约调整（原断言见 §3 说明） |
| 删除 | 随对比下线或旧普通聊天 MCP 两轮退出；必须登记「功能已删」+ 替代覆盖 |
| 新增 | 新验收点（注明作者：客户端开发 / B4 独立验收） |

## 2. 纪律（B4 审核结论：遵守）

1. 未使用 `test.skip` / `test.todo`；无整文件删除；所有减少条目均在本表逐条登记（B4 审核确认）。
2. 每条被删/被改测试在本表有行：`文件:测试名 → 原断言 → 处置 → 替代/说明 → 最终结果`。
3. 改写仅适配契约字段，未放宽核心语义；B4 发现并修复 1 处放宽（long-text-stress 输出上限 warning 断言，见 §6）。
4. 测试总数下降已由本表逐条对平（Jest 295 → 305：−11 删除 + 21 新增；Electron：smoke 61 → 60 上报、stress 8 → 7）。
5. 发布口径：`npm test`、`test:electron`、`test:agent`、`test:stress`、`test:agent-only` 全绿（本快照全部通过）。

## 3. 逐条登记表

### 3.1 `test/unit/stream.test.js`（12 → 12；未改 10 / 改写 2）

| 测试名 | 原断言（摘要） | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|
| `buildModelRequestConfig` 5 项（含 test.each×3） | 未知模型 `{}`、kimi-k2.6 `{thinking:{type:'enabled'}}`、默认采样省略、显式 temperature/top_p 保留、禁用 thinking 不发参数 | 未改 | 纯函数仍由 `stream.js` 导出 | 通过 |
| `stopStream` 3 项 | 清空/abort 控制器、null/空数组返回 true | 未改 | — | 通过 |
| `handleStreamRequest › parses non-streaming JSON responses` → `handleDirectAnswerRequest › parses non-streaming JSON responses with stored credentials and direct:true` | 原：直接调用旧 `handleStreamRequest`，回复 `stream-chunk`/`stream-end` 带 chatId/usage | 改写（入口改直答） | 断言增强：mock `resolveStoredProvider`，断言请求发往存储 endpoint、Authorization 为存储 key、`stream-end.direct===true`；覆盖「忽略 renderer endpoint/apiKey」 | 通过 |
| `handleStreamRequest › ignores renderer-supplied MCP command objects` → `handleDirectAnswerRequest › ignores renderer-supplied MCP/tools fields and never spawns an MCP server` | 原：携带 `mcpServers` 命令对象不被使用 | 改写（入口改直答） | 额外注入 `mcpServerIds`/`tools`，断言请求体无 `tools`/`tool_choice` 且 `StdioClientTransport` 未构造 | 通过 |

### 3.2 `test/unit/stream-regressions.test.js`（20 → 14；删除 7 / 改写 12 / 未改 1 / 新增 1）

| # | 原测试名 | 原断言（摘要） | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|---|
| 1 | `MCP JSON second round preserves zero temperature and output limit without overriding response format` | 第 2 轮 MCP 请求保留采样/输出参数、assistant tool_calls 回填、callTool 调用、transport 关闭 | 删除 | 功能已删（旧普通聊天 MCP 两轮）；替代：新增 `direct answer uses stored credentials, one round, no tools/stream fields and preserves sampling/output limits` + A4 MCP 测试 | 已删（登记） |
| 2 | `stop during a pending tool cancels it, closes transport and prevents the second round` | MCP 工具挂起时 stop → 1 次请求、transport 关闭、signal aborted、`stream-end{cancelled}` | 删除 | 功能已删；替代：`agent-v2-acceptance` A4 MCP 取消 + `agent-loop.cjs` `a4:mcp-cancel` | 已删（登记） |
| 3 | `stop during MCP connect returns promptly and closes the pending transport` | MCP connect 挂起时 stop → 不请求模型、transport 关闭 | 删除 | 功能已删；`agent-mcp-bridge`/A4 覆盖 MCP 生命周期（见 §7 E5 缺口建议） | 已删（登记） |
| 4 | `stop only aborts the captured IDs and retains a newer request` | 只 abort 指定 id、保留新请求 | 未改 | — | 通过 |
| 5 | `stop before HTTP headers resolves without stream-start or stale content` | stop 前仅 `stream-end`、无 `stream-start`/旧内容 | 改写（直答入口） | 追加 `cancelled:true, direct:true` 断言 | 通过 |
| 6 | `SSE fragmented tool calls, UTF-8 and a final line without newline work in both rounds` → `SSE fragmented UTF-8 and a final line without newline are parsed` | 两轮 SSE 分片工具调用/UTF-8/末行无换行 | 改写（直答单轮） | 工具两轮部分删除；保留 SSE 分片/UTF-8/无换行解析断言（单轮） | 通过 |
| 7 | `API failure reports the request identity and never emits successful completion` | 500 → `stream-error` 带身份，无 `stream-end`，控制器清空 | 改写（直答入口） | 断言不变 | 通过 |
| 8 | `shutdown cleanup waits for a transport already being closed by cancellation` | `cleanupMcpClients` 等待正在关闭的 transport，只 close 一次 | 删除 | 功能已删（旧 stream 与 MCP 清理耦合）；替代：`integration/main-lifecycle.test.js`（before-quit 调 cleanupMcpClients）+ A4 close 断言 | 已删（登记） |
| 9 | `default sampling values stay omitted in both MCP rounds` → `default sampling values stay omitted` | 默认采样/输出/stream 字段全省略 | 改写（单轮直答） | 断言保留（两轮→单轮） | 通过 |
| 10–11 | `explicit output limits use max_completion_tokens / max_output_tokens in both MCP rounds` → `explicit output limits use %s` | 指定输出参数名且不含 `max_tokens` | 改写（单轮直答） | 断言保留 | 通过 |
| 12 | `DONE terminates a response whose HTTP connection remains open and retains final usage` | `[DONE]` 结束保持连接响应、保留 usage/两耗时 | 改写（直答入口） | 追加 `direct:true` 断言 | 通过 |
| 13 | `JSON is detected from fragmented body bytes even when headers and a legacy stream flag disagree` | 分片字节检测 JSON、忽略旧 `stream:true`、回传 model/finishReason/usage | 改写（直答入口） | 追加 `direct:true` 断言 | 通过 |
| 14–15 | `MCP independently detects each round when the service switches response format: sse-first / json-first`（test.each×2） | 两轮各自识别 SSE/JSON 切换 | 删除 | 功能已删（两轮）；单轮格式检测由 #13 覆盖（见 §7 A7 建议） | 已删（登记） |
| 16 | `a prematurely closed JSON body reports a parsing error and never successful completion` | 截断 JSON → `stream-error`「无法解析的 JSON」，无 `stream-end` | 改写（直答入口） | 断言不变 | 通过 |
| 17 | `finish_reason length completes after a short grace period even without DONE or EOF` | length 宽限完成并 `stream-end{finishReason:'length'}` | 改写（直答入口） | 追加 `direct:true` | 通过 |
| 18 | `idle stream times out as an error while preserving buffered output` | 空闲超时保留已收片段并 `stream-error`「未返回数据」 | 改写（直答入口） | 断言不变 | 通过 |
| 19 | `HTTP 200 SSE error frames are reported instead of silently treated as successful EOF` | 200 + `data:{"error":...}` → `stream-error` | 改写（直答入口） | 断言不变 | 通过 |
| 20 | `total elapsed time includes tool execution while first fragment timing is preserved across rounds` | 两轮含工具耗时：firstTokenLatency=0、totalDurationMs≥1000 | 删除 | 功能已删（两轮）；Agent 步骤耗时由 agent-loop 测试/E2E 覆盖 | 已删（登记） |
| 新 | `direct answer uses stored credentials, one round, no tools/stream fields and preserves sampling/output limits` | — | 新增（客户端开发） | 覆盖 B1 直答单轮、存储凭据、忽略 endpoint/apiKey/mcpServerIds/tools、采样/输出参数保留 | 通过 |

### 3.3 `test/unit/renderer-regressions.test.js`（24 → 25；删除 3 / 改写 5 / 未改 16 / 新增 4）

setup 变更：VM 加载真实 `agent.js`；chat 带 `workspaceId:'ws-test'`；捕获 `setTimeout` 回调验证 2s 取消兜底；`state.agentPermissionMode` 初始 standard。

| # | 原测试名 | 原断言（摘要） | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|---|
| 1–2 | `legacy streamOutput=true/false does not override the server response format`（test.each×2） | 请求不含 `stream`/`stream_options` | 未改（fixture 补 workspace） | — | 通过 |
| 3 | `pending requests lock sending and switching before stream-start` | 发送后 streaming、重复发送/切换被锁、stopBtn 显示 | 未改（fixture 补 workspace） | — | 通过 |
| 4 | `same-named comparison models route independently; first completion keeps the pending peer locked` | 两列对比独立路由、先完成者锁定 | 删除 | 功能已删（对比下线）；替代：`legacy comparison chats are normalised to read-only and cannot send` + renderer-smoke 旧对比只读检查 | 已删（登记） |
| 5 | `stop saves cancellation and ignores late chunks, completion and errors` → `stopChatRequests waits for the authoritative cancelled stream-end and keeps a 2s fallback` | 原：stop 立即把普通请求写 cancelled | 改写 | B1：stop 统一 Agent 等待语义——停止后不乐观落消息，2000ms 兜底回调后才写 cancelled，随后忽略迟到 chunk/错误 | 通过 |
| 6 | `failed output retains error and partial text after completion arrives` | 错误后保留 error+部分文本；可发送消息 1 条 | 未改（fixture 补 workspace） | — | 通过 |
| 7 | `comparison histories include shared messages and only the matching provider and model` | `prepareMessagesForModel(...,true)` 只取共享+当前模型 | 删除 | 功能已删（comparison 过滤分支删除） | 已删（登记） |
| 8 | `normal and comparison paths preserve images and use metadata for custom vision models` → `image attachments preserve vision metadata and reject text-only models` | 普通+对比两路径图片/vision 元数据 | 改写（单路径） | 去掉 comparison 分支，保留图片转 `image_url` 与 text-only 抛错断言 | 通过 |
| 9 | `PDF uses file input, UTF-8 text becomes text and unsupported binary is rejected` | PDF→file、txt→文本、zip 拒绝 | 未改 | — | 通过 |
| 10 | `send retains temperature zero and does not commit unsupported attachments` | `temperature:0`；不支持附件不提交/不发送 | 未改（fixture 补 workspace） | — | 通过 |
| 11–13 | 压缩 3 项（previous summary / refuse overwrite / failure keeps history） | 压缩锁控件、带旧摘要、失败保留原历史 | 未改 | — | 通过 |
| 14 | `comparison history retains the summary and all matching messages without a count limit` | 对比历史按模型过滤 | 删除 | 功能已删 | 已删（登记） |
| 15 | `PDF base64 is not tokenized as plain text in context estimates` | 1MB PDF base64 token < 2000 | 未改 | — | 通过 |
| 16 | `all comparison providers are validated before committing or dispatching any request` → `invalid provider is rejected before committing the user message or dispatching` | 对比多 provider 校验不通过则不提交 | 改写（单请求） | 当前模型 provider 无效时不提交/不发送/输入保留 | 通过 |
| 17 | `compression keeps text from legacy multimodal content arrays` | 压缩保留旧多模态数组文本 | 未改 | — | 通过 |
| 18 | `send omits unspecified sampling and output limits instead of substituting local defaults` | 未指定时不含 temperature/top_p/max_tokens | 未改（fixture 补 workspace） | — | 通过 |
| 19 | `removed history count is ignored and both request and context preview retain the full history` | `maxMessageCount` 被忽略、请求 messages 32 条含 system | 未改（fixture 补 workspace） | Agent 路径仍发送全量历史（B4 复跑通过） | 通过 |
| 20 | `removed output overrides are ignored even after JSON reload with a published output cap` | 旧输出上限覆盖被忽略 | 未改（fixture 补 workspace） | — | 通过 |
| 21 | `output-limit termination saves a warning and both timings instead of silently completing` → `output-limit termination retains a warning and both timings on the Agent message` | 原：普通聊天 `status:'truncated'` | 改写（Agent 终态语义） | Agent 消息 `status:'complete'` + `warning` 含输出长度上限 + `agent.status:'completed'` + 两耗时保留；**行为变化见 §6 观察 1** | 通过 |
| 22 | `approximate context estimates warn but do not truncate or block a million-character input` | 百万字符不截断、提示「完整输入仍会发送」 | 未改（fixture 补 workspace） | — | 通过 |
| 23 | `high-frequency chunks are buffered for one scheduled render and stop preserves all unpainted content` → `... and stop fallback preserves all unpainted content` | 原：1000 chunk 只调度 1 次渲染；stop 立即完成 | 改写 | 仅 100ms 渲染定时器 1 次；stop 后 2s 兜底完成并保留全部字符 | 通过 |
| 24 | `attachment validation uses the same refreshed input modalities as model capability cards` | 附件校验用同一刷新后 modalities | 未改 | — | 通过 |
| 新 1 | `sendMessage builds a single Agent request shape (no mode / comparison fields)` | — | 新增（客户端开发） | 验收单一请求 shape、无 mode/isComparisonStream、直答字段独立 | 通过 |
| 新 2 | `legacy comparison chats are normalised to read-only and cannot send` | — | 新增（客户端开发） | B3 normalize 幂等、旧字段保留、禁止发送；v1.2.5 不误标 | 通过 |
| 新 3 | `PB-B1: permission grade is per-chat only (no global fallback) and switching chats clears the old grant` | — | 新增（客户端开发，PB-B1） | 每对话权限档、无全局回退、切换对话清除旧 grant | 通过 |
| 新 4 | `PB-A5: importChats strips session/MCP/workspace fields, validates workspaceId, marks legacy comparison and export drops permissionMode` | — | 新增（客户端开发，PB-A5/S3） | 导入剥离 permissionMode/workspaceSkipped/mcpServerIds、校验 workspaceId、导出不带 permissionMode | 通过 |

### 3.4 `test/unit/agent-permissions.test.js`（14 → 13；删除 1）

| 测试名 | 原断言 | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|
| `Agent and comparison mode are mutually exclusive` | `canUseAgentMode({mode:'agent'},false)===true` 等 3 条 | 删除 | 功能已删：`canUseAgentMode` 随模式开关/对比互斥下线；替代：B4 静态门禁（`agent-v2-phase-b-acceptance`）断言该符号 0 残留 + `agent-only.cjs` 无模式开关/对比入口 DOM 检查 | 已删（登记） |
| 其余 13 项（权限分类、审批目标、三档权限、白名单、授权状态、stricter 等） | — | 未改 | — | 通过 |

### 3.5 `test/unit/agent-m1-acceptance.test.js`（7 → 7；改写 1 / 未改 6）

| 测试名 | 原断言（摘要） | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|
| `PRD AC1：未携带 mode 的普通聊天请求仍走原有路径，请求体不带 Agent tools 且无 agent 事件` → `v2 Phase B1：未携带 mode 的请求默认走 Agent 路径（旧 mode 字段被忽略），请求体带 tools 且有 agent 事件` | 原：无 mode → 旧普通聊天（agentStatus undefined、无 tools、无 agent 事件） | 改写（契约反转） | v2 断言：`agentStatus==='completed'`、`finalText`、请求体含 tools/`tool_choice:'auto'`、存在 `agent-run-start`；B4 在 `agent-only.cjs` 另用真实 IPC 验证旧 `mode:'chat'` 字段被忽略 | 通过 |
| 其余 6 项（initStore 兼容、AC2 无工作区、AC3 越界、AC5 多步、信任边界、IPC 安全） | — | 未改 | 请求 payload 仍带 `mode:'agent'`（已被忽略，无断言依赖） | 通过 |

### 3.6 `test/unit/ipc.test.js`（14 → 15；未改 14 / 新增 1）

| 测试名 | 原断言 | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|
| 原 14 项 | handlers 注册、settings、来源校验、provider models 等 | 未改 | mock `stream` 改为提供 `handleDirectAnswerRequest` 并 mock `agent/loop` | 通过 |
| 新 `send-message-stream defaults to the Agent loop, routes direct:true to direct answer and ignores legacy mode` | — | 新增（客户端开发） | 无 mode/`mode:'chat'` → `handleAgentRequest`；`direct:true` → `handleDirectAnswerRequest` | 通过 |

### 3.7 `test/unit/agent-loop.test.js`（33 → 35；未改 33 / 新增 2）

| 测试名 | 处置 | 说明 | 最终结果 |
|---|---|---|---|
| 原 33 项 | 未改 | — | 通过 |
| 新 `PB-B1: a full-auto grant bound to ws-1 is tightened to standard for another workspace and emits a notice` | 新增（客户端开发，PB-B1） | 跨工作区授权收紧为 standard + notice | 通过 |
| 新 `PB-A6: noTools continuation never reruns unfinished read-only/network tools` | 新增（客户端开发，PB-A6） | noTools 续跑不重跑任何工具 | 通过 |

### 3.8 `test/unit/agent-phase-b-security.test.js`（新文件 8 项，客户端开发）

| 测试名 | 说明 | 最终结果 |
|---|---|---|
| `PB-A1: confirmation can be skipped only in a non-packaged test harness` | 打包版不可跳过原生确认 | 通过 |
| `PB-A2: a reload/navigation while the native dialog is open discards the stale confirmation` | 确认期间 reload/导航 → confirm_stale | 通过 |
| `PB-A2: grant is written only when the one-time token is consumed` | grant 在 token 消费时写入 | 通过 |
| `PB-B1: chat/workspace consistency and grant workspace binding` | 对话/工作区一致性 + grant 绑 workspace | 通过 |
| `PB-B1: standard/readonly downgrade invalidates pending full-auto tokens` | 降档使待用 token 失效 | 通过 |
| `PB-B1: deleting a chat revokes its grant/tokens and save-chats never persists permissionMode` | 删除对话撤销 grant/token；save-chats 不落 permissionMode | 通过 |
| `PB-A4: save-settings always preserves the stored mcpServers list (omitted or forged)` | 省略/伪造 mcpServers 均保留旧值 | 通过 |
| `PB-A3: confirmation facts are shared by IPC/native dialog and cover injection/sandbox/no-rollback/lifetime` | 确认文案关键事实 | 通过 |

### 3.9 `test/unit/agent-v2-phase-b-acceptance.test.js`（B4 新增 5 项）

| 测试名 | 说明 | 最终结果 |
|---|---|---|
| `静态门禁：src/ 无 chat.mode / request.mode / isAgentChat / handleStreamRequest / canUseAgentMode 等分支残留` | 扫描 `src/**/*.js|html|css` + `index.html`：10 类禁用符号 0 命中；允许的兼容读（legacyComparison/comparisonModelId）与内部 `mode:'agent'` 标记仍在；DOM 无模式开关/对比入口/保留直答下拉 | 通过 |
| `normalizeChatShape / normalizeChats：旧对比会话幂等标 legacyComparison、旧字段不删；v1.2.5 / v1.3.0 普通会话不误标、不写 mode` | 含 PB-S1：仅 `isComparisonMode:true`（comparisonModels 不完整）或消息带 comparisonModelId 也标只读；幂等；v1.2.5/v1.3.0 不误标 | 通过 |
| `prepareChatsForExport：schemaVersion:2、保留旧对比/旧字段、不伪造 permissionMode` | 导出不携带 permissionMode（PB-A5/S3）；旧对比字段保留；`schemaVersion:2` | 通过 |
| `sanitizeImportedChat（PB-A5）：导入剥离 permissionMode / workspaceSkipped / mcpServerIds；仅保留已注册 workspaceId；旧对比标只读` | 导入安全清理 | 通过 |
| `权限模块：canUseAgentMode 已移除（功能已删），三档权限仍按设计工作` | `canUseAgentMode === undefined`；readonly 白名单拒绝、full-auto 仅 3 个内置写工具、MCP 不自动放行 | 通过 |

### 3.10 未改动的既有测试文件（原样保留，全部通过）

| 文件 | 数量 | 说明 |
|---|---:|---|
| `test/unit/agent-compat.test.js` | 22 | 无 mode/comparison 依赖 |
| `test/unit/agent-context.test.js` | 9 | 无 |
| `test/unit/agent-session.test.js` | 11 | run header `mode:'agent'` 为内部字段 |
| `test/unit/agent-tools.test.js` | 24 | 无 |
| `test/unit/agent-mcp-bridge.test.js` | 9 | 无 |
| `test/unit/agent-m2-acceptance.test.js` | 2 | 无 |
| `test/unit/agent-m3-acceptance.test.js` | 5 | 1 处 payload 仍带 `mode:'agent'`（被忽略，无断言依赖） |
| `test/unit/agent-m4-acceptance.test.js` | 10 | 1 处 payload 仍带 `mode:'agent'`（被忽略） |
| `test/unit/agent-v2-acceptance.test.js` | 18 | Phase A 独立验收；`openAgentSession` 仍带 `mode:'agent'`（被忽略，断言不依赖 mode）；全部通过 |
| `test/unit/model-parameters.test.js` | 24 | 无 |
| `test/unit/store.test.js` | 12 | 无 |
| `test/unit/network.test.js` | 11 | 无 |
| `test/unit/updater.test.js` | 4 | 无 |
| `test/unit/window.test.js` | 6 | 无 |
| `test/unit/long-text.test.js` | 2 | 无 |
| `test/integration/app.test.js` | 1 | 可加载 main.js |
| `test/integration/main-lifecycle.test.js` | 1 | before-quit 清理（mock stream.cleanupMcpClients 仍有效） |

### 3.11 `test/electron/agent-loop.cjs`（main 48 + crash 1 + verify 3；名称不变）

| 检查 / 位置 | 原断言（摘要） | 处置 | 说明 | 最终结果 |
|---|---|---|---|---|
| `ui-real-renderer` | `uiPayload.mode==='agent'`；`uiFacts.mode==='agent'` | 改写 | 改为断言请求无 `mode` 字段、新对话 `chat.mode` 为 undefined；其余断言不变（消息 `mode:'agent'` 兼容字段保留） | 通过 |
| `m3:recovery-banner-expired-continue` | `continuePayload.mode==='agent'` | 改写 | 改为断言续跑请求无 `mode` 字段 | 通过 |
| `a4:full-auto-still-asks-mcp` | 授权后验证 MCP 仍 ask、审计字段 | 适配 + B4 补强 | 客户端开发补 `await saveChats()` 以配合 PB-B1 的对话/工作区校验；B4 新增断言：run header `permissionModeGrantId`、`permissionModeConfirmedAt` 非空（PA-A2 修复验证） | 通过 |
| `a2:reload-revokes-full-auto` | reload 后授权清空、自报 full-auto 仍弹审批 | 未改（Phase A 失败项） | 客户端开发修复 D1（`clearAllPermissionStates` 接入生命周期）后通过 | 通过 |
| 其余 45 项（M1–M4、A1–A4、安全回归等） | 名称与断言未改 | 未改 | 夹具仍部分带 `chat.mode='agent'`/`mode:'agent'`（兼容字段，被忽略，无断言依赖） | 通过 |

### 3.12 `test/electron/renderer-smoke.cjs`（61 → 60 上报口径；删 10 / 改写 4 / 未改 47）

| 类别 | 条目 | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|
| 对比删除（10 项内部检查） | `comparison echoes per-provider defaults`；`comparison creates all pending columns`；`first completion keeps pending peer locked`；`comparison unlocks after all finish`；`comparison error is retained`；`same-named provider histories isolated`；`error status survives comparison reload`；`error survives normal history layout`；`switch synchronously replaces comparison history with normal layout`；`switch synchronously restores comparison layout before the next send` | 删除 | 功能已删（对比入口下线）；替代新增：`old comparison chat is normalised to legacyComparison`、`legacy comparison renders read-only columns`、`legacy column A keeps its own history`、`legacy column error status is retained`、`legacy comparison chat hides the input area`、`legacy comparison chat cannot send`、`normal chat input area is restored` | 已删（登记） |
| 发送路径适配（3 项内部检查） | `pending send is locked and stoppable`；`duplicate sends and switching blocked`；`stop ignores stale chunks` | 改写/适配 | 对话补 `workspaceId='ws-smoke'`；stop 先断言等待权威终态，再 `finishChatRequest(cancelled)` 模拟终态并忽略迟到 chunk | 通过 |
| 新增内部检查（9 项） | `Agent stop waits for the authoritative stream-end`；`mode switch and comparison entry are removed`；+ 上述 7 项旧对比只读检查 | 新增（客户端开发） | 覆盖 B1 stop 语义、B1/B2 入口移除、B2/B3 旧对比只读 | 通过 |
| 外部断言（7 → 10 条） | 原 `sent.length===3`（1 regular + 2 comparison）改为 `sent.length===1`（1 个 Agent 请求）；新增：无 `mode`/`isComparisonStream`、`workspaceId==='ws-smoke'`、`permissionMode==='standard'`；保留：omit stream、temperature 0、无 max_tokens、stopped.length===1、stopped[0] 等于请求 id、无渲染错误 | 改写 + 新增 | 对比请求删除；`passed` 仍按 53+7=60 上报（实际 53+10=63 条断言），见 §6 观察 2 | 通过 |

### 3.13 `test/electron/long-text-stress.cjs`（8 → 7）

| case / 断言 | 原断言（摘要） | 处置 | 替代 / 说明 | 最终结果 |
|---|---|---|---|---|
| `comparison` | 对比双模型各 1 条助手消息 | 删除 | 功能已删（对比下线） | 已删（登记） |
| `million`、`five-million`、`json`、`terminal-only`、`eof`、`idle`、`cancel`（7 项） | 旧普通聊天路径；非 JSON/terminal-only 状态 `truncated`；eof 状态 `interrupted` | 改写（Agent 默认路径） | `chat.workspaceSkipped=true`（noTools）走默认 Agent 路径；终态断言改为 Agent 语义：正常/输出上限 `complete` + warning（B4 补回「输出长度上限」warning 断言）、eof `complete` + 「未提供完成标记」、idle `error`、cancel `cancelled`；长文本分页/复制/落盘/事件循环/取消断言保留 | 通过 |

### 3.14 `test/electron/agent-stress.cjs`（1）

| case | 处置 | 说明 | 最终结果 |
|---|---|---|---|
| `agent-stress`（50 步 / 50 请求 / 10 万字符） | 未改 | payload 仍带 `mode:'agent'`（被忽略，无断言依赖）；断言全部通过 | 通过 |

### 3.15 `test/electron/agent-only.cjs`（B4 新增 15 项检查）

运行：`npx electron test/electron/agent-only.cjs`（脚本自动处理 `ELECTRON_RUN_AS_NODE` 并重启自身；**未加 npm script**，因 B4 约束不改 `package.json`；建议 B5/客户端开发补 `"test:agent-only": "electron test/electron/agent-only.cjs"`）。

| # | 检查名 | 覆盖点 | 最终结果 |
|---|---|---|---|
| 1 | `ui:no-mode-switch-no-comparison-entry` | DOM 无模式开关/对比入口/对比弹窗，保留直答发送下拉 | 通过 |
| 2 | `legacy:comparison-readonly-no-send` | 旧对比会话 normalize 为只读、旧字段保留、2 列只读渲染、输入区隐藏、不可发送 | 通过 |
| 3 | `legacy:plain-v125-continue` | v1.2.5 普通会话可读、未选工作区拦截、选工作区后继续走 Agent 默认路径（无 mode、带 tools、新 run） | 通过 |
| 4 | `legacy:chat-mode-v130-continue` | v1.3.0 `chat.mode:'chat'` 忽略 mode、继续走 Agent 默认路径、旧字段保留 | 通过 |
| 5 | `default:ui-send-no-mode` | 新对话 UI 发送：请求无 `mode`、带 workspaceId/permissionMode/modelCapabilities/agentRunRefs；2 次请求、tools、tool 回填 | 通过 |
| 6 | `default:run-steps-and-no-mode-chat` | run JSONL（header 含 permissionMode 与 grant 字段、tool-call/result、run-end completed）；新对话不写 `chat.mode`；UI 步骤/卡片；assistant agent 摘要 | 通过 |
| 7 | `legacy:agent-v130-history-continue` | 重载后旧 Agent 会话（`chat.mode:'agent'` + agent 摘要 + run 文件）重建步骤/卡片；续发请求带 `agentRunRefs`，请求体含上一 run 的 assistant tool_calls 与 role:tool 结果 | 通过 |
| 8 | `direct:ui-entry-and-badge` | 发送下拉直答：`direct:true`、无 mode/workspaceId/agentRunRefs、单轮无 tools/stream 字段、无 run 文件、无 agent-event、直答徽标、无步骤卡 | 通过 |
| 9 | `default:legacy-mode-field-ignored` | 真实 IPC 发送 `mode:'chat'` 字段仍走 Agent 默认路径（带 tools、run、agent-run-start） | 通过 |
| 10 | `workspace:first-screen-and-no-tools` | 未选工作区不能发；「仅对话」`workspaceSkipped` → `noTools:true` → 模型请求无 tools/tool_choice/Agent 指引；`agent-run-start.noTools` | 通过 |
| 11 | `permission:readonly-write-denied` | UI 切 readonly → 主进程生效；write_file 直接 `permission_mode_denied`（无审批、无 approval-request 记录、不落盘、回填模型） | 通过 |
| 12 | `permission:full-auto-workspace-scoped-and-switch-clears` | PB-B1：真实 UI 确认授权 full-auto 绑定 workspace1；同一 chatId 用 workspace2 请求 full-auto → 收紧 standard + notice、写文件仍需审批、不落盘、无 auto_full；切换对话后旧对话 grant 清除（主进程 + 本地） | 通过 |
| 13 | `legacy:export-import-roundtrip` | 导出 `schemaVersion:2`、不导出 permissionMode、保留旧对比字段；导入旧 JSON（含恶意字段）剥离 permissionMode/workspaceSkipped/mcpServerIds 与未注册 workspaceId、保留已注册 workspaceId、旧对比标只读、agent 摘要保留、持久化到 store | 通过 |
| 14 | `legacy:imported-agent-run-ref-missing` | 导入的 Agent 会话缺 run 文件 → `run_ref_missing` notice、退化为旧最终文本历史、仍可继续 | 通过 |
| 15 | `no-leaks` | 无渲染器脚本错误、无残留 activeStreamControllers | 通过 |

## 4. 处置汇总

### 4.1 Jest（295 → 305）

| 处置 | 数量 | 构成 |
|---|---:|---|
| 未改（原样保留） | 264 | 见 §3.10 与各文件「未改」行 |
| 改写/适配（保留核心断言） | 20 | stream.test.js 2 + stream-regressions 12 + renderer-regressions 5 + agent-m1 1 |
| 删除（功能已删，已登记） | 11 | stream-regressions 7 + renderer-regressions 3 + agent-permissions 1 |
| 新增（客户端开发） | 16 | stream-regressions 1 + renderer-regressions 4 + ipc 1 + agent-loop 2 + agent-phase-b-security 8 |
| 新增（B4 独立验收） | 5 | agent-v2-phase-b-acceptance.test.js 5 |
| **合计** | **305** | 264 + 20 + 16 + 5 = 305（原 295 − 11 删除 = 284 保留 + 21 新增） |

### 4.2 Electron 测试

| 资产 | 原数量 | 最终 | 处置 |
|---|---:|---:|---|
| renderer-smoke.cjs | 61（上报） | 60（上报；实际断言 63） | 删 10 对比检查、新增 9、适配 3、外部断言 7→10（上报仍 +7） |
| long-text-stress.cjs | 8 cases | 7 cases | 删除 1（comparison）、7 项改 Agent 默认路径（B4 补回 warning 断言） |
| agent-loop.cjs | main 48 + crash 1 + verify 3 | 48 + 1 + 3 | 3 处断言适配 + B4 补 2 条 header grant 断言；D1/D2 修复验证通过 |
| agent-stress.cjs | 1 | 1 | 未改 |
| agent-only.cjs（B4 新增） | — | 15 checks | 新文件（真实链路独立验收） |

## 5. 验收命令与结果（2026-12-16 01:10 快照）

| 命令 | 退出码 | 结果 |
|---|---|---|
| `npm test -- --ci` | 0 | 26 suites / 305 tests 全通过 |
| `npm run test:electron` | 0 | 60 checks（上报口径）全通过 |
| `npm run test:agent` | 0 | main 48 + crash 1 + verify 3 全通过 |
| `npm run test:stress` | 0 | long-text 7 + agent-stress 1 全通过 |
| `npx electron test/electron/agent-only.cjs` | 0 | 15 checks 全通过（B4 新增） |
| 静态门禁（B4 单测 + grep） | — | `src/` 中 `chat.mode` / `request.mode` / `requestData.mode` / `isAgentChat` / `handleStreamRequest` / `canUseAgentMode` / `isComparisonStream` / `enabledMcpServerIds` / `selectedComparisonModels` 均 0 命中；允许的兼容读（`legacyComparison`、`comparisonModelId`）与内部 `mode:'agent'` 标记保留 |

（Electron 系命令均先清除 `ELECTRON_RUN_AS_NODE`。）

## 6. B4 审核结论（客户端开发测试改动是否合理）

**结论：合理，未发现「删测试不登记」；发现 1 处断言放宽（已由 B4 补回）与 2 处口径/表述问题（已登记/更正）。**

1. **观察 1（已修复）**：`long-text-stress.cjs` 的 5 个 length case 改为 Agent 终态 `status:'complete'` 后，原 `truncated` 状态断言被去掉且未断言截断 warning（仅由 renderer-regressions 单测覆盖）。B4 已补 `facts.warnings` 含「输出长度上限」断言并通过（test:stress 7/7）。
2. **观察 2（口径）**：`renderer-smoke.cjs` 外部断言由 7 条增至 10 条，但 `passed = Object.keys(facts).length + 7` 仍按 +7 上报（53+7=60，实际 63 条断言）。断言本身未削弱；建议后续改为实际计数。
3. **观察 3（表述）**：客户端开发台账原稿写「其余 48 项检查名称与断言未改」，实际是 3 处断言已适配、45 项未改；已在本表更正。
4. **观察 4（补登记）**：`agent-stress.cjs` 未改（payload 仍带 `mode:'agent'`，被忽略、无断言依赖）；客户端开发台账原稿未提，本表补登记。
5. **合理项**：11 条删除均有原因与替代覆盖；20 条改写均保留原核心断言（直答入口、单轮/两轮删减、Agent 终态语义、PB-S1/PB-A5 收紧均为新契约要求）；客户端开发新增 16 条（含 PB 安全测试）均对应新契约/安全修复。
6. **行为变化提示（非缺陷）**：v2 统一 Agent 终态后，Agent 消息 `status` 仅 `complete/error/cancelled`；输出长度上限与未提供完成标记通过 `warning` 表达（直答通道仍保留 `truncated`/`interrupted` 状态）。`renderer-regressions` #21 与 `long-text-stress` 已按此断言，用户仍会看到警告提示。
7. **验收期间并行落地的安全修复**：Phase B 安全评审（`docs/reviews/security-review-v2-phase-b.md`）的 PB-B1 阻断项与 PB-A1..A6/PB-S1/S3 修复在 B4 窗口内落地，客户端开发新增 `agent-phase-b-security.test.js`（8）、`agent-loop.test.js`（+2）、`renderer-regressions.test.js`（+2）并在 `agent-loop.cjs` 的 full-auto 流程补 `saveChats()`；B4 独立测试亦补充 PB-B1 真实链路（agent-only #12）、PB-A5 导出/导入（unit + agent-only #13）与 D1/D2 回归断言。

## 7. B4 验收点清单与最终覆盖状态

| 编号 | 验收点 | 状态 | 证据 |
|---|---|---|---|
| A1 | `send-message-stream` 默认→Agent、`direct:true`→直答、旧 mode 字段忽略 | ✅ | `ipc.test.js` 新测试；`agent-only` #9；`agent-m1` AC1 |
| A2 | 渲染层单一请求 shape（无 mode、带 workspaceId/permissionMode/modelCapabilities/agentRunRefs） | ✅ | `renderer-regressions` 新测试；`agent-only` #5 |
| A3 | 真实链路默认 Agent 多步循环、run/步骤/卡片、新对话不写 mode | ✅ | `agent-only` #5/#6；`agent-loop.cjs` 全量 |
| A4 | 静态门禁：旧 mode 分支/旧入口/旧互斥函数 0 残留 | ✅ | `agent-v2-phase-b-acceptance` 静态门禁；grep |
| A5 | UI 无模式开关/对比入口，默认即 Agent，旧 `mode:'chat'` 可继续 | ✅ | `agent-only` #1/#4；`renderer-smoke` 新检查 |
| A6 | 直答凭据口径 `resolveStoredProvider`、忽略 endpoint/apiKey | ✅ | `stream.test.js` 改写；`agent-v2-acceptance` A1 |
| A7 | Agent 每步独立识别 SSE/JSON（格式切换） | ⚠️ 未单独新增 | 旧两轮用例已删；单轮格式检测由 `stream-regressions` #13 覆盖；`agent-compat`/`agent-loop` 覆盖 Agent 请求解析（建议后续补两步格式切换 E2E） |
| B1 | `direct:true` 单轮无 tools/stream 字段、无 run/步骤/审批/agent-event、徽标 | ✅ | `agent-direct` 用例（stream/ipc/agent-v2 A1）；`agent-only` #8；`agent-loop.cjs` a1 |
| B2 | 发送下拉/Alt+Enter 只发一次直答；直答消息可作普通历史 | ✅ | `agent-loop.cjs` a1；`agent-only` #8 |
| B3 | 旧 stream 回归改直答后全绿；long-text 7 项全绿 | ✅ | `stream.test.js`、`stream-regressions`、`long-text-stress` |
| B4 | 直答输出参数名等价断言 | ✅ | `stream-regressions` #10–11 |
| B5 | 直答携带 mcpServerIds/tools/agent/permissionMode 被忽略 | ✅ | `stream.test.js`；`agent-loop.cjs` `a1:direct-ignores-mcp-and-endpoint` |
| B6 | 直答长文本/上下文提示 | ⚠️ 部分 | 直答单测覆盖长文本解析机制；E2E 长文本压力改走 Agent 默认路径（观察项，未单列直答长文本 stress） |
| C1 | 默认 standard：写/命令弹审批、只读自动 | ✅ | `agent-v2-acceptance` A2；`agent-loop.cjs` M2/A2 |
| C2 | readonly：写/命令/MCP 直接 `permission_mode_denied`，白名单 | ✅ | `agent-v2-acceptance`；`agent-permissions`；`agent-only` #11 |
| C3 | full-auto：主进程授权（原生确认+一次性 token）、仅 3 内置写工具、MCP 仍 ask、无 workspace 不可选、切回 standard 立即生效、reload/重启回 standard、PB-B1 工作区绑定/切对话失效 | ✅ | `agent-v2-acceptance` A2；`agent-phase-b-security`；`agent-loop.cjs` a2/a4/`a2:reload-revokes-full-auto`；`agent-only` #12 |
| C4 | run header/permission-mode 记录/summary/get/list 可读 permissionMode + 过滤 + grant 字段（D2） | ✅ | `agent-v2-acceptance`；`agent-loop.cjs` a4 header 断言；`agent-only` #6 |
| C5 | 无 mode 请求仍携带 permissionMode | ✅ | `agent-only` #5（permissionMode standard）；#12（full-auto） |
| D1 | 新对话未选工作区不能发；第一屏选择/仅对话 | ✅ | `agent-loop.cjs` a3；`agent-only` #10；`renderer-smoke` |
| D2 | 「仅对话」→ noTools → 无 tools/无 Agent 指引；幻觉 tool_calls 硬 guard | ✅ | `agent-loop.cjs` `a3:no-tools-guard`；`agent-only` #10；`agent-v2-acceptance` A3 |
| D3 | 旧对话无 workspace 提示；workspace_required 不变 | ✅ | `agent-loop.cjs` a3；`agent-v2-acceptance` A3；`agent-only` #3 |
| D4 | 无工作区发送兜底路径 | ✅ | `agent-loop.cjs` `no-workspace` |
| E1 | MCP 命名空间/ask/allow/close/复用/拒绝/超时/取消 | ✅ | `agent-v2-acceptance` A4；`agent-loop.cjs` a4×6 |
| E2 | 按对话 mcpServerIds 选择；旧全局不生效；未知 id 不 spawn | ✅ | `agent-loop.cjs` `a4:mcp-chat-selection`；`agent-v2-acceptance` |
| E3 | save-settings 不可改 mcpServers；PB-A4 省略/伪造也保留 | ✅ | `agent-loop.cjs` `a2:save-settings-mcp-servers-ignored`；`agent-phase-b-security` PB-A4 |
| E4 | MCP 命名冲突/超长/描述与结果不可信（PA-A5/A6） | ✅ | `agent-mcp-bridge.test.js` |
| E5 | MCP 连接中取消、两步间格式切换 | ⚠️ 未新增 | 旧 stream 两轮用例已删；`agent-mcp-bridge`/A4 覆盖生命周期与取消；建议后续补（同 A7） |
| E6 | full-auto 下 MCP 仍 ask、readonly 直接拒 | ✅ | `agent-loop.cjs` a4 full-auto；`agent-permissions` |
| F1 | v1.2.5 普通会话可读可续 | ✅ | `agent-only` #3；`agent-m1` initStore 兼容 |
| F2 | v1.3.0 `chat.mode:'chat'` 忽略 mode 可续 | ✅ | `agent-only` #4 |
| F3 | v1.3.0 Agent 会话历史重建、续发 transcript、缺 run 文件降级 | ✅ | `agent-only` #7/#14；`agent-loop.cjs` M3 用例 |
| F4 | 旧对比只读不可发送、旧字段保留、导出原样 | ✅ | `agent-only` #2/#13；`renderer-smoke` 新检查；`renderer-regressions` |
| F5 | 旧导出/导入（无 schemaVersion）接受 + normalize + PB-A5 剥离 | ✅ | `agent-only` #13；`agent-v2-phase-b-acceptance`；`renderer-regressions` 新测试 |
| F6 | 导入带 full-auto 只作展示、主进程无授权 → standard | ✅ | `agent-v2-acceptance`「重启/重新加载回 standard」；`agent-only` #13（permissionMode 被剥离） |
| G1 | 五条命令全绿 | ✅ | §5 |
| G2 | 基线数字回填并同步 AGENTS/README | ⚠️ 待 B5 | 本表已填；AGENTS.md/README 更新属 B5（本轮未改） |
| G3 | 无新增 test.skip；旧符号 0 分支；comparison 仅 legacy；canUseAgentMode 已删 | ✅ | 静态门禁单测；grep |
| G4 | 真实启动冒烟 | ⚠️ 部分 | `agent-only.cjs` 覆盖真实 preload/IPC 隐藏窗口链路；未做人工可见窗口/打包版走查 |

## 8. v2 基线数字（最终）

| 指标 | v1.3 基线 | v2 定稿 | 差异 |
|---|---:|---:|---|
| Jest suites | 24 | **26** | +2（`agent-phase-b-security.test.js`、`agent-v2-phase-b-acceptance.test.js`） |
| Jest tests | 295 | **305** | −11 删除 +16 客户端新增 +5 B4 新增 |
| `test:electron`（renderer-smoke） | 61（上报） | **60（上报）/ 63（实际断言）** | −10 对比检查 +9 新增（口径未更新，见 §6 观察 2） |
| `test:agent` main | 48 | **48** | 名称不变；3 处断言适配 + 2 条 header 断言 |
| `test:agent` crash + verify | 3 | **3** | — |
| `test:stress` long-text | 8 | **7** | −1 comparison |
| `test:stress` agent-stress | 1 | **1** | — |
| `test:agent-only`（新） | — | **15** | B4 新增（`npx electron test/electron/agent-only.cjs`） |
| 删除并登记条目 | — | **22** | Jest 11 + renderer-smoke 10 + long-text-stress 1 |

> 口径：发布时 `AGENTS.md` / `README.md` 中的测试数字必须与本表一致（B5 待更新）；任何减少均能由 §3 逐条解释。

---

## 9. v2.1 工作区化侧边栏 测试变更（2026-12-16）

基线：v2.0 结项 26 套件 / 305 项、test:electron 60、test:agent main 48+3、test:stress 7+1、agent-only 15。
v2.1 结项：**27 套件 / 308 项**、test:electron 60、test:agent main 48+3、test:stress 7+1、agent-only 15。

| 文件:用例 | 原断言 | 处置 | 替代 / 原因 |
|---|---|---|---|
| test/unit/stream.test.js: `handleDirectAnswerRequest` 2 项 | 直答单轮/无 tools | 删除 | v2.1 直答退场，stream.js 只留 buildModelRequestConfig/stopStream；新增 stop IDs 用例；文件 10→9 |
| test/unit/stream-regressions.test.js: 直答入口 14 项 | 经 handleDirectAnswerRequest 测 consumeResponse | 重写为 modelTransport 直测 10 项 | 直答退场；consumeResponse/fetchRoundWithFallback 的 SSE/JSON/DONE/超时/错误覆盖保留（10 项） |
| test/unit/agent-v2-acceptance.test.js: A1 直答 2 项 | direct:true 单轮无 tools、无 run 文件、无 agent 事件 | 改写为「直答退场」2 项：direct:true 被忽略仍走 Agent（带 tools/agent 事件/run 文件），无 direct 身份 | v2.1 决策 1；主进程不再分流 direct:true |
| test/unit/agent-v2-phase-b-acceptance.test.js: 静态门禁 | ipc.js 含 direct===true/handleDirectAnswerRequest；index.html 保留 send-options | 改为 v2.1：无 direct 路由、无 send-options、无 new-chat-btn/firstrun；含 workspace-chat-list/add-workspace-btn | v2.1 直答/第一屏/全局新对话退场 |
| test/unit/renderer-regressions.test.js: `sendMessage builds a single Agent request shape` 的直答段 | sendMessage({direct:true}) 带 direct:true 无 Agent 字段 | 改为 v2.1：direct 选项被忽略，仍是 Agent shape（workspaceId/permissionMode/agentRunRefs，无 direct/mode/noTools） | v2.1 决策 1 |
| test/unit/ipc.test.js: `send-message-stream defaults...` | direct:true→handleDirectAnswerRequest | 改为 direct:true 也走 handleAgentRequest（2 次调用） | v2.1 直答退场 |
| test/electron/agent-loop.cjs: `a1:direct-ui-entry-and-badge` | 发送下拉直答入口/徽标 | 重写为 `a1:direct-entry-removed`：DOM 无 send-options/send-option-direct/firstrun/new-chat-btn，普通发送为 Agent 请求 | 直答退场（决策 1） |
| test/electron/agent-loop.cjs: `a3:workspace-firstrun-ui` | 新对话第一屏/skip 入口 | 重写：新对话 workspaceId=ws-default、无 firstrun、默认组存在；旧未选择工作区提示条/使用默认工作区绑定；旧 workspaceSkipped 提示条+noTools | 决策 2/3 |
| test/electron/agent-loop.cjs: `a1:direct-ignores-mcp-and-endpoint` | 直答白名单 | 重写为 `a1:direct-flag-ignored`：direct:true 按 Agent 执行（tools/agent 事件/run 文件，伪造 tools 忽略） | 直答退场 |
| test/electron/agent-loop.cjs: `a2:permission-mode-ui` 无 workspace 段 | 新对话默认无 workspace，full-auto 禁用 | 该段显式 delete chat.workspaceId（新对话默认绑定 ws-default，无法再构造无 workspace 新对话） | 决策 2：新对话一律绑定工作区 |
| test/electron/agent-loop.cjs: 全部 Electron 测试入口 | 无默认目录隔离 | 加 `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR` 临时目录 env（renderer-smoke/long-text-stress/agent-stress/agent-only 同） | §5.3 防止写用户文档目录 |
| test/electron/agent-only.cjs: `ui:no-mode-switch...`/`direct:ui-entry-and-badge`/`workspace:first-screen-and-no-tools`/legacy 续聊 2 项 | v2.0 直答/第一屏/未选工作区假设 | 更新：无直答入口→`direct:entry-removed`；新对话默认组/旧提示→`workspace:default-workspace-and-legacy-hints`；旧对话续聊先点「使用默认工作区」 | 决策 1/2 |
| 新增 test/unit/agent-workspaces.test.js（5 项） | — | 新增：ensureDefaultWorkspace 路径/幂等、userData 回退、打包忽略 env、rename 校验、remove 迁移（清 workspaceId 不删磁盘） | v2.1 主进程工作区管理 |
| 新增 test/unit/renderer-regressions.test.js（+2 项） | — | 新增：getSidebarWorkspaces 排序/sidebarGroupOf；createNewChat 工作区绑定+空白对话复用 | v2.1 侧边栏算法 |
| 新增 test/unit/agent-phase-b-security.test.js（+1 项） | — | 新增：旧 chat 无 workspaceId 仅可为 ws-default 授权 | v2.1 旧对话权限兜底 |

未改：`test/electron/renderer-smoke.cjs` 既有 60 项保持（mocked list-agent-workspaces 返回 [] 时 getSidebarWorkspaces 合成默认组兜底）；`test/electron/long-text-stress.cjs` 7 项、agent-stress 1 项保持（只加默认目录 env）；`test/electron/agent-loop.cjs` 其余 main 48 项名称保持为 v2.1 语义占位（a3/a1 名称沿用但断言已改）。

### 9.1 B4 独立验收补充与最终定稿（测试工程师 · 2026-12-16 02:12）

> §9 上表为客户端开发 1:50 初稿（27 套件 / 308 项）。02:00–02:08 客户端开发又按 `docs/reviews/security-review-v2.1.md` 修了 V21-A1/A2/A3/S2/S3 并同步测试，随后测试工程师补独立验收；**最终数字以本节为准**。

**最终结项数字**：`npm test` **28 套件 / 319 项**；`test:electron` **60**；`test:agent` main **48** + crash 1 + verify 3；`test:stress` **7 + 1**；`test:agent-only` **24 checks**（原 15 + B4 新增 9）。
- 客户端开发部分 v2.0 305 → 313（+8）：+ 新文件 agent-workspaces 5、agent-phase-b-security 8→10（V21-A1 1 条换 2 条 +1）、agent-loop.test 35→37（V21-A2 +2）、agent-workspaces 5→6（V21-A3 +1）、renderer-regressions 27→28（V21-S3 +1）等（另含初稿的 27 套件/308 项）；− stream 12→11、stream-regressions 14→10、renderer-regressions +2 等初稿项。
- B4 独立验收新增：`test/unit/agent-v2.1-acceptance.test.js` 6 项（新文件）+ `test/electron/agent-only.cjs` 15→24 checks（+9：v21:* 前缀）。

**B4 对 §9 初稿的核对与更正（均已写入上表/见验收报告 §4）**：
1. `stream.test.js` 初稿写「文件 10→9」有误：v2.0 12 → v2.1 11（删 2 条 `handleDirectAnswerRequest` 用例 + 从 stream-regressions 迁入 `stop only aborts…` 1 条）。`stream-regressions.test.js` 14→10 正确（10 条直答入口改写为 modelTransport 直测 10 条；`stop only aborts…` 迁至 stream.test.js）。其余说明「直答入口 14 项」应为 14→10 后净减 4。
2. `renderer-regressions.test.js` 初稿未提 `sendMessage builds a single Agent request shape` 的直答段已改（direct 选项被忽略、仍 Agent shape），表中已补，文件名 +2 的新增也核对为 getSidebarWorkspaces/createNewChat 两项。
3. `agent-loop.cjs` 初稿说「其余 main 48 项名称保持」：实际 48 项中 3 项断言改写（a1:direct-entry-removed、a1:direct-flag-ignored、a3:workspace-firstrun-ui），45 项未改；另有 `a2:permission-mode-ui` 的「无 workspace 段显式 delete chat.workspaceId」为段内微调。补充 `a2:permission-mode-ui` 无 workspace 段处理。
4. 初稿未提 `agent-stress.cjs`：未改（只加默认目录 env）；已核对。
5. `agent-v2-acceptance.test.js` 的 A2 `grantFullAuto` 辅助在 V21-A1 后补「先把 chat 放进 store（id+workspaceId）」；`full-auto 无授权`/`取消确认` 断言随 V21-A1 更严格（无 chat → chat_not_found）。§9 原表未写，已补记。
6. V21-A1 严格化后的新验收：无 workspaceId 的旧对话不可凭 ws-default 兜底拿 full-auto（改 `workspace_mismatch`）；chats 为空 → `chat_not_found`；已在客户端 agent-phase-b-security.test.js 10 项（见 §10）与 B4 独立验收覆盖。
7. 安全评审 V21-A3「remove 应迁默认工作区」与已拍板「移除工作区清 workspaceId」冲突：按已拍板行为「清 workspaceId 归未选择工作区」为准（`agent-v2.1-notes.md` 同结论）；报告已记为「与评审建议的差异（已按拍板）」。

**B4 独立验收新增明细（`test/unit/agent-v2.1-acceptance.test.js` 6 项）**：
- 静态门禁（v2.1）：src js/html 无 `direct:true`/`direct === true`/`handleDirectAnswerRequest`/`send-option-direct`/`agent-direct-badge|startDirectSend`；index 无 send-options/send-option-direct/new-chat-btn/agent-workspace-firstrun；有 add-workspace-btn/agent-input-use-default-btn/agent-input-skip-btn/workspace-chat-list；stream.js 无 handleDirectAnswerRequest。
- getSidebarWorkspaces（默认第一/活动排序/addedAt 降序）；sidebarGroupOf 四类；createNewChat 绑定/同组空白复用/未知回退默认；折叠 localStorage（读写/坏 JSON 容错/展开助手）；ensureDefaultWorkspace（documents 路径/幂等/置顶/不可移除）；rename 校验 + remove 清 workspaceId/workspaceSkipped/permissionMode/不删磁盘/in_use。
- 并注明：`agent.css` 残留已删元素死样式（.agent-workspace-firstrun*/.send-options-*/.agent-direct-badge 共 12 行）— 无 DOM/功能，列低优先清理。

**B4 独立验收新增明细（`test/electron/agent-only.cjs` +9 checks）**：`v21:default-workspace-bootstrap`、`v21:sidebar-grouping-and-order`、`v21:sidebar-collapse-persist`、`v21:group-new-chat-and-reuse`、`v21:add-workspace-creates-chat`、`v21:rename-and-remove-workspace`、`v21:ctrl-n`、`v21:direct-flag-ignored`、`v21:continuation-workspace-changed`。

**最终状态：定稿。** 五条命令全绿（结果见 `docs/agent-v2.1-acceptance-report.md`）；v2.1 测试资产 = Jest 319 + smoke 60 + agent 48+3 + stress 7+1 + agent-only 24。

---

## 10. v2.1 安全评审应修项（V21-A1/A2/A3）测试变更（2026-12-16）

| 文件:用例 | 原断言 | 处置 | 替代 / 原因 |
|---|---|---|---|
| test/unit/agent-phase-b-security.test.js: `PB-B1 v2.1: a legacy chat without workspaceId may only be granted for ws-default` | 无 workspaceId 旧对话可授 ws-default full-auto | 改写为 V21-A1：无 workspaceId 旧对话 → workspace_mismatch，无 token/无弹窗 | 安全评审 V21-A1：取消 ws-default 兜底 |
| 新增 test/unit/agent-phase-b-security.test.js: `V21-A1: an empty chats store cannot bypass the chat/workspace check` | — | 新增：chats=[] 时 request-agent-permission-mode → chat_not_found，无 token/无弹窗 | V21-A1（原 `chats.length>0` 早退绕过） |
| 新增 test/unit/agent-loop.test.js: `V21-A2: an old run without a workspace snapshot...` / `...same workspace id with a different path...`（2 项） | — | 新增：旧 run 无 workspace 快照、同 id 换 path 均判 changed → 不重跑 read_file + continuation_workspace_changed notice | V21-A2 |
| test/unit/agent-workspaces.test.js: removeWorkspace 原用例补 grant 断言 + 新增 `V21-A3: removeWorkspace clears permission first and restores both store keys when the second write throws`（+1 项） | — | 新增：先清 grant；第二次 store.set 抛错 → 两个 key 回滚、permission 已清；重试成功 | V21-A3 |
| test/unit/agent-workspaces.test.js: renameWorkspace 用例加 Unicode 双向控制字符断言 | — | 新增：U+202E 名称 → invalid_name | 建议 V21-S2 |
| 新增 test/unit/renderer-regressions.test.js: `V21-S3: collapsed workspace localStorage parsing is bounded`（+1 项） | — | 新增：数组 >200 截断、原串 >4KB 忽略、id >200 忽略 | 建议 V21-S3 |
| test/unit/agent-v2-acceptance.test.js: grantFullAuto helper / 取消确认用例 | 未给 store 建 chat 记录 | 补 chat 记录（chatId+workspaceId）；取消用例补 chats 并 finally 清理 | V21-A1 之后 request-agent-permission-mode 要求聊天存在 |

本轮后（含测试工程师 v2.1 独立验收，`agent-v2.1-acceptance.test.js` 6 项）：**28 套件 / 319 项**（W45 时 27/308 → W46 后 28/314 → 本轮 +5 → 319）；test:electron 60；test:agent main 48+3；test:stress 7+1；test:agent-only 24。

---

## 11. v2.1 UI 走查遗留项（U-04 ~ U-09）修复测试（2026-12-16）

新增 `test/unit/ui-v2.1-review-fixes.test.js`（6 项）：

| 文件:用例 | 断言 |
|---|---|
| U-04 组头标题行折叠 | events.js 有 `.workspace-group-header` 标题行点击 → 同一 `.workspace-group-toggle` 分支（排除 button/input/actions） |
| U-05 组菜单键盘导航 | 存在 ArrowDown/ArrowUp/Home/End → `button[role="menuitem"]:not([disabled])` 焦点移动 |
| U-06 synthetic 默认组警告 | `unavailable = workspace.unavailable === true || workspace.available === false`（去掉 `!workspace.synthetic`） |
| U-07 repair 弹窗路径 | `#agent-workspace-repair-path` 填 `workspace.path`（不再清空） |
| U-08 确认弹窗 Esc/焦点循环 | `.agent-confirm-overlay:not([hidden])` Esc → 对应 cancel；Tab 在弹窗内循环 |
| U-09 add-workspace-btn 语义 | `Agent.addWorkspace()` 添加并切换当前对话，不新建对话（chats 长度不变、workspaceId 变新） |

本轮后：**29 套件 / 325 项**（+1 套件 6 项）；test:electron 60；test:agent main 48+3；test:stress 7+1；test:agent-only 24。

---

## 12. v2.1.1 凭据与配置契约（S1）+ MCP 可用性 测试变更（2026-12-16）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/mcp-v2.1.1.test.js`（5 项） | 新增：schema 旧 args 字符串归一/唯一 serverName、serverName/args 校验、manager 删除清理 chat.mcpServerIds、跨服务器同名 `search` 都保留 + 单服务器失败隔离、probeMcpServer | v2.1.1 MCP 可用性（S4） |
| `test/unit/agent-phase-b-security.test.js` +6 项 | 新增：S1 provider 白名单/协议/name/apiKeyEnv 校验；export 无明文 apiKey；list-mcp-servers 脱敏；save-mcp-server 原生确认（默认取消）；set-enabled 确认 + delete 清引用；probe-mcp-server 草稿不落盘 | v2.1.1 S1 + MCP CRUD/确认/探活 |
| `test/unit/agent-mcp-bridge.test.js` +1 项 | 新增：serverName 命名空间 + displayArgs 上限 | v2.1.1 S4 |
| `test/unit/agent-m1-acceptance.test.js` | mcpToolPolicy 默认值断言改为 `not.toHaveProperty('mcpToolPolicy')` | v2.1.1 mcpToolPolicy 死字段清理 |
| `test/unit/agent-phase-b-security.test.js` electron mock | dialog 增加 showSaveDialog mock（导出测试） | S1 export 测试 |

本轮后：**30 套件 / 337 项**（+1 套件 +12 项）；test:electron 60；test:agent main 48+3；test:stress 7+1；test:agent-only 24。

---

## 13. v2.1.1 安全评审修复（V211-B1/B2/A1-A4）测试变更（2026-12-16）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| `test/unit/agent-phase-b-security.test.js` +2 项 | 新增：V211-A4 `test-provider-connection` 先脱敏后截断 500；V211-B1 探活草稿/禁用 id 必须原生确认、取消不调用 probeMcpServer；更新 S1 测试：apiKeyEnv 拒绝（`api_key_env_forbidden`）、id 不可改（`provider_id_immutable`）、换 host 清空/省略 key 均拒绝；getEndpointOrigin mock 改为真实解析 origin | 安全评审 V211-B1/B2/A3/A4 |
| `test/unit/mcp-v2.1.1.test.js` +3 项（共 8 项） | 新增：V211-A1 command/cwd/args 控制字符拒绝 + cwd 存在绝对目录校验 + cwd 传给 StdioClientTransport；V211-A2 abort 路径挂起 transport.close 仍按预算返回；V211-A4 redactSecrets 多编码变体/先脱敏后截断 | 安全评审 V211-A1/A2/A4 |
| `test/unit/agent-loop.test.js` +1 项 | 新增：Agent provider key 从 `stream-error` 与 run JSONL 中脱敏 | V211-A4 Agent 链路覆盖 |
| `test/unit/agent-v2.1.1-acceptance.test.js`（测试工程师并行更新，20 项） | 更新为安全修复后契约（apiKeyEnv 禁用、provider id 不可变、探活确认、cwd、abort 预算等），本轮全部通过 | 验收测试同步 |

本轮后：**31 套件 / 363 项**（含 `agent-v2.1.1-acceptance.test.js` 20 项）；test:electron 60；test:agent main 48+3；test:stress 7+1；test:agent-only 27。

### 13.1 独立验收补充与最终定稿（测试工程师 · 2026-12-16）

- 审核客户端测试改动：无删除测试文件/用例、无 `test.skip`/`only`；删除行仅为 mock/期望随契约更新（`showSaveDialog` mock、`DEFAULT_AGENT_SETTINGS` 去 `mcpToolPolicy`、`getEndpointOrigin` 真实解析等）；断言总体变严（apiKeyEnv 拒绝、provider id 不可变、换 host 清空/省略 key 拒绝、探活必须确认），未发现放宽断言。
- 新增独立验收 `test/unit/agent-v2.1.1-acceptance.test.js`（20 项；真实 SimpleStore + 真实 `ipc.js` 注册 + 回环 HTTP + 真实 stdio MCP 子进程）：provider 白名单/校验/端点规范化/掩码恢复/换 host/ id 不可变/apiKeyEnv 禁用/导出/错误脱敏（截断边界 + 明文/URL/表单/JSON 变体）；MCP schema/manager/CRUD/原生确认/探活（含超时预算与草稿不落盘）/受信任 IPC/跨服务器同名工具/per-server 失败隔离/cwd 透传/displayArgs 4000/structuredContent 2MB/mcpToolPolicy 清理/静态门禁。
- `test/electron/agent-only.cjs` **24 → 27**：
  - `v211:mcp-crud-confirm-probe-selector`（真实 preload+IPC：保存取消/确认、探活取消/确认、草稿不落盘、设置页列表与已保存服务器测试结果保留 M-02、表单 label/live region M-06、按对话选择器勾选/持久化/徽标/未知 id 过滤/旧对比隐藏/Esc 关闭 M-05/禁用清引用与空态/删除清引用）；
  - `v211:mcp-loop-same-name-isolation-approval`（真实 Agent 循环：两台服务器同名 `search` 均保留、per-server `mcp_server_unavailable` notice 事件+run JSONL、审批 `source/risk/target` 与 run `permission:'ask'`/`allow_once`、5000 字符参数下审批/记录 args 截断 V211-S1）；
  - `v211:provider-contract-export-and-error-redaction`（真实渲染层：get-settings 掩码+hasKey、save-settings 白名单、apiKeyEnv 拒绝、provider id 不可变、导出无 apiKey/`__MASKED__`/hasKey、Agent provider 401 回显 key 时 `stream-error` 与 run JSONL 脱敏 V211-A4）。
- 最终五条（03:18:31 最终快照）：`npm test` 31 套件 / 363 项；test:electron 60；test:agent main 48 + crash 1 + verify 3；test:stress 7+1；test:agent-only 27。
- 独立验收发现 3 个未修复低优先问题（旧数据 32 字符同名 `serverName` 去重失败、`validateMcpServerInput` 接受空白 id、编辑已保存 MCP 时表单「测试连接」探测已保存配置而非草稿），详见 `docs/agent-v2.1.1-acceptance-report.md` §4.2；不阻断发布。

---

## 14. v2.1.1 独立验收低优先缺陷修复（#W58，2026-12-16）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| `test/unit/mcp-v2.1.1.test.js` +1 项 | 新增：32 字符同名旧条目 `normalizeMcpServers` 去重保留 `_2` 后缀且 ≤32；`validateMcpServerInput({id:'  '})` → `invalid_id`；新服务器非空 renderer id 被忽略并生成 `mcp-<hex>` | 验收报告 §4.2 #1/#2 |
| `test/unit/agent-phase-b-security.test.js` +1 项 | 新增：`probe-mcp-server` 带已保存 id + 草稿字段时探测草稿配置（不落盘、确认框展示草稿 command/args），仅 `{id}` 仍探测已保存配置 | 验收报告 §4.2 #3 |

本轮后：**31 套件 / 365 项**；test:electron 60；test:agent main 48+3；test:stress 7+1；test:agent-only 27。

---

## 15. v2.1.1 安全复评剩余项修复（#W59，2026-12-16）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| `test/unit/mcp-v2.1.1.test.js` +1 项 | 新增 V211-A2-R：connect 失败且 `transport.close()` 永不 resolve 时，probe 在 close 预算内返回且 `activeMcpSessions` 清零 | 复评应修 V211-A2-R |
| `test/unit/agent-phase-b-security.test.js` +1 项（+草稿 probe 断言） | 新增 V211-R2：同单删 p2 增 p3（无关）允许；草稿 probe 不调用 `setMcpServerStatus`（R1） | 复评建议 R1/R2 |
| `test/unit/agent-mcp-bridge.test.js` +1 项 | 新增 V211-R3：`mcpToolResultToText` 超大 `structuredContent` 有界输出、小对象原样 | 复评建议 R3 |

本轮后：**31 套件 / 368 项**；test:electron 60；test:agent main 48+3；test:stress 7+1；test:agent-only 27。

---

## 16. v2.2 M1 外部 Agent 后端骨架 测试变更（2026-12-17/18）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 test/unit/agent-external-process.test.js（26 项，客户端开发） | 新增：registry 目录/L1 能力/权限映射/full-auto 降级/版本比较/选择校验；probe 版本解析/发现顺序/缓存/旧版本/缺失；processHost 最小环境/.cmd 包装/分帧/坏行/超限行/超时/stderr 环；jsonRpcClient 乱序/超时/错误/通知/服务端请求 fail-closed/坏消息/close | v2.2 M1 外部后端骨架 |
| 新增 test/unit/agent-external-ipc.test.js（13 项，客户端开发） | 新增：settings.externalEngines 独占（get 投影/save 回填/path helpers）、6 个 IPC（含原生对话框/非法路径/取消）、send-message-stream 路由（builtin/缺省/codex-cli/未知）、外部 run 拒绝链、L1 文本流+run-header external+无步骤/工具/审批事件、full-auto 降级、崩溃终态、空消息拒绝 | v2.2 M1 |
| test/unit/ipc.test.js | save-settings 期望增加 externalEngines 回填字段（契约变更，非放宽） | v2.2 M1 契约 |
| 新增 test/fixtures/fake-codex-app-server.cjs、test/fixtures/fake-codex.cjs | 新增：模拟 JSONL JSON-RPC app-server（happy/crash/hang/no-turn-end）与 --version 假可执行文件，供单测与后续 E2E 使用 | v2.2 M1 夹具 |
| 新增 test/unit/agent-v2.2-m1-acceptance.test.js（11 项，测试工程师独立验收） | 新增：静态门禁（6 IPC handleTrusted/preload/无持久授权/L1 能力/无伪造事件）、路径只主进程、路由 fail-closed、AC-8 cwd 与 env 白名单实测、AC-9 只读审批 fail-closed、AC-11 full-auto 降级、版本过低不启动、停止 turn/interrupt、AC-26 导出/导入、AC-2/3/4/5 渲染层切换、AC-18 回退雏形 | v2.2 M1 独立验收 |

本轮后：**34 套件 / 418 项**（含独立验收 11 项；客户端自报 33 套件 / 407 项）；test:electron 60；test:agent main 48+3；test:stress 7+1；test:agent-only 27。

- 审核结论：无删测试、无 .skip/.only、未放宽既有断言；客户端两套单测覆盖 registry/probe/processHost/rpc/路由/拒绝链/L1/降级/崩溃，但缺 cwd 实测、只读审批响应、停止路径、渲染层切换/回退、导出兼容与真实 env 集合断言，已由独立验收套件补齐。
- 独立验收发现：阻断 1（真实 Codex 冒烟缺失但 standard 已开放）、应修 3（入口无禁用态/提示、AC-19 缺提示、外部模式未隐藏模型选择器）、低优先 8，详见 docs/agent-v2.2-m1-acceptance-report.md。

### 16.1 v2.2 M1 修复复验（2026-12-18，HEAD 5a2d7fe）

- 复验轮次新增/变更测试（客户端）：`test/unit/agent-v2.2-m1-renderer-fixes.test.js` 5 项（R10/R11/L3）；`agent-external-ipc.test.js` +10（R1、R2/L8、R3、R4/L7、R5、R6、R7、R12、R13、L5）；`agent-external-process.test.js` +1（R8）；`agent-v2.2-m1-acceptance.test.js` +2（B1 退出、R9）；新增 `test/electron/agent-external.cjs`（9 项，`npm run test:external`）与 `docs/agent-v2.2-m1-smoke-report.md`。
- 复验结果：`npm test -- --ci --runInBand` **35 套件 / 436 项**；`npm run test:external` **9 项**；`test:electron` 60；`test:agent` 48+3；`test:stress` 7+1；`test:agent-only` 27。
- 复验结论：原阻断 1、应修 3 与 7 项低优先可复核项均关闭（L6 未修，本轮未复现）；安全评审 R1–R13 均有实现+测试；AC 由 3/7/1/1 更新为 **8 通过 / 3 部分 / 0 未通过 / 1 未验证**（AC-4/6/26 仍部分通过为覆盖缺口）。详见 `docs/agent-v2.2-m1-acceptance-report.md` §13。

---

## 17. v2.2 M2 / M3 测试变更与独立验收（2026-12-18/19）

### 17.1 M2（HEAD `88d0e63`，37 套件 / 462 项）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-external-eventmap.test.js`（13 项，客户端开发） | 新增：turn 生命周期、delta 去重/补后缀、reasoning、command 工具卡、fileChange diff、mcp/webSearch/unknown、usage baseline、plan、step-end 幂等、approval→tool-start | v2.2 M2 eventMap |
| 新增 `test/unit/agent-external-approval.test.js`（10 项，客户端开发） | 新增：command allow/deny/cancel、并发、fileChange itemCache+diff、2s 超时 fail-closed、unknown 方法、readonly auto-decline、无原始 JSON-RPC id 泄漏 | v2.2 M2 approvalBridge |
| `test/unit/agent-external-ipc.test.js` 13→23（+3 M2 集成） | 新增 run.js→approvalBridge 集成（accept/decline/readonly decline）；断言随 L2 契约更新（level l1→l2、去 L1 步骤断言、AC-9 改 decline） | v2.2 M2 |
| `test/electron/agent-external.cjs` 9→12 | 新增 `l2:tool-card-command`、`l2:approval-command-modal-allow`、`l2:approval-command-modal-deny` | v2.2 M2 E2E |
| `test/unit/agent-v2.2-m1-acceptance.test.js` 11→13 | 断言随 L2 更新 + R9/B1 既有；M2 后 13 项 | M1 复验/M2 契约 |

- M2 独立验收（`docs/agent-v2.2-m2-acceptance-report.md`）：通过 1（AC-12）/部分通过 4（AC-13/14/15/16）/0 未通过/0 未验证；未修复低优先 D1–D4。
- M2 审核结论：无删测试、无 `.skip`/`.only`；唯一删除行是 `agent-loop.test.js` 工具列表期望加 `todo_write`（后续 M3 契约），断言总体未放宽。

### 17.2 M3（HEAD `8a778c2`，39 套件 / 505 项）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-todo.test.js`（25 项，客户端开发） | 新增：todo schema/校验、registered auto/readonly、deny feedback、commandActions、purpose 剥离、agent-todo 渲染态与 boundSummary、todo 面板/审批卡 VM | v2.2 M3 |
| 新增 `test/unit/agent-v2.2-m2-fixes.test.js`（12 项，客户端开发；notes 写 10 项，实为 12） | 新增：S1 字段清洗/工作区外、S3 空 requestId、S4 run 活跃、S5/D1 类型门控、D3 usageAbsolute、D4 文案 | M2 评审/验收遗留修复 |
| `test/unit/agent-loop.test.js` 38→41 | 新增 3 项（todo_write 事件+记录+摘要、purpose/commandActions、deny feedback）；工具列表期望加 `todo_write` | v2.2 M3 |
| `test/unit/agent-external-ipc.test.js` 26→29 | 新增 S2 终态清审批、D2 未知通知、S3 缺 requestId；R7 时序竞态改等 initialize 日志 | M2 遗留修复 |
| `test/electron/agent-external.cjs` 12→13 | 新增 `m3:approval-card-polish-and-feedback` | M3 E2E |
| `test/fixtures/fake-codex-app-server.cjs` | 新增 `approval-orphan`、`unknown-notification` 场景 | M2-S2/D2 |
| 新增 `test/unit/agent-v2.2-m3-acceptance.test.js`（32 项，测试工程师独立验收） | 新增：AC-20/21/22/23/24/25 独立验证、M2-S1..S5 与 D1..D4 独立复核、AC-15 状态行回归；含 D5 缺陷探针 | v2.2 M3 独立验收 |

- 本轮后（2026-12-19 01:08:44 终快照，HEAD `48122ec`，含 W109 沙箱最小加固 +12 项）：`npm test -- --ci --runInBand` **40 套件 / 549 项**（客户端 39/517 + 独立验收 32）；`npm run test:external` **13 项**；`test:electron` **60**；`test:agent` **48+3**；`test:stress` **7+1**；`test:agent-only` **27**，全部 exit 0。
- 审核结论：无删测试、无 `.skip`/`.only`、未放宽既有断言（唯一删除行是工具列表期望加 `todo_write` 的契约更新）；M2 遗留修复测试覆盖充分，但缺内置审批卡 reason/commandActions/feedback 的 Electron E2E、todo 的 Electron E2E，已由独立验收 VM + 真实 loop/RunStore 测试补齐到单元层，E2E 缺口列报告 §8。
- 独立验收结论：M3 **通过**；AC-20..AC-25 = 通过 5 / 部分通过 1（AC-21，D5）/ 未通过 0 / 未验证 0；M2-S1..S5 与 D1..D4 全部关闭；未修复缺陷 1 条低优先（D5 动作摘要对 `2>&1` 过度抑制）。详见 `docs/agent-v2.2-m3-acceptance-report.md`。

---

## 18. v2.3 独立验收（2026-12-20，HEAD 62bb82e + 工作区 W138 收尾）

- 本轮新增（测试工程师独立验收）：`test/unit/agent-v2.3-acceptance.test.js` **35 项**——M1 元数据/错误码/重试/适配器（10 项）、M2 schema/URL/引用/脱敏/错误码/超时（11 项）、M4 沙箱 S0-S3（6 项）、M5 dsh-acp 后端/ACP（5 项）、静态门禁（3 项）。
- 客户端 v2.3 新增测试（审核）：`llm-errors/retry/capabilities/adapters/loop-retry.test.js`（M1）、`mcp-v2-schema/credentials/errors/http/v2-ipc.test.js`（M2）、`agent-external-acp.test.js`（M5）、`agent-sandbox.test.js` 21 项（M4）、`agent-v2.3-security-fixes.test.js`（V23-1..4）、llm-errors +2 / mcp-credentials +1。
- 审核结论：无删测试、无 `.skip`/`.only`（security-fixes 的 `itCompile = canCompile ? test : test.skip` 为环境条件选择，本机 canCompile 时执行）；删除行均为契约更新（dsh-acp 后端列表 2 项、MCP 错误码大写 `MCP_*`、M4 sandbox 语义文案/字段等）且都有对应新断言，非放宽。
- 最终快照（08:01:43–08:03:14，清 `ELECTRON_RUN_AS_NODE`）：`npm test -- --ci --runInBand` **54 套件 / 759 项**；`npm run test:electron` 60；`npm run test:agent` 48+1+3；`npm run test:stress` 7+1；`npm run test:agent-only` 27；`npm run test:external` 13 —— 全 exit 0（含独立验收 35 项）。
- 验收期间发现并已修：M4 AGENT_GUIDANCE 第 9 条变长 → `test:agent` `m2:protected-path-policy` context_trimmed 失败（47/48）→ 客户端压回文案后 48/48；安全评审 V23-1..V23-4 应修在复评前已修（复评 §7 确认）。
- 报告：`docs/agent-v2.3-acceptance-report.md`（结论：通过；AC 30 条 = 通过 24 / 部分 2 / 未通过 0 / 未验证 4）。

---

## 19. v2.4 子智能体（A/B/C/D 阶段测试变更）

### 19.1 A 阶段（HEAD `f027874`，59 套件 / 827 项）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-subagents-a.test.js`（18 项，客户端开发） | 新增：store `agent.subagents` 默认/归一化、run-header 子字段与旧记录回退、`RECORD_TYPES` 加 `subagent-start/end`、`listRuns` includeSubagents/parentRunId/rootRunId/depth、级联删除、`reconcileChats` 子 run 不建消息、manager 树/controller/drain、result 有界化、可重入 `runAgentLoop` | v2.4 A |

### 19.2 B 阶段（HEAD `52a5024`，60 套件 / 845 项）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-subagent-permissions.test.js`（20 项） | 新增：3×4 收紧矩阵 + 3 条不变量（子永不为 full-auto/≤父/父 readonly 无 ask 成功） | v2.4 B |
| 新增 `test/unit/agent-subagent-manager.test.js`（8 项） | 新增：重名拒绝、深度/并发/单根闸门、send_message/interrupt_agent 语义、drain 子优先、注入条件静态门禁 | v2.4 B |
| 新增 `test/unit/agent-subagent-loop.test.js`（8 项） | 新增：真实 `handleAgentRequest` 委派允许/拒绝/收紧/非法参数/禁用/子审批元数据/子 max_steps | v2.4 B |
| 新增 `test/unit/agent-subagent-renderer.test.js`（4 项） | 新增：审批来源行/摘要前缀/启动卡/子卡片渲染器 | v2.4 B |

### 19.3 C 阶段（HEAD `f3a2cea`，65 套件 / 910 项）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-subagent-ui.test.js`（23 项） | 新增：卡片 DOM/9 态/权限徽标/实时更新/历史还原/收起全部/子记录加载/状态机/状态行/摘要 4KB/设置页/记录查看器 | v2.4 C |
| 新增 `test/electron/agent-subagent.cjs`（6 项，`npm run test:subagent`） | 新增：delegate 卡片+落盘+历史还原、子写审批来源行、full-auto 收紧卡片、无委派无空卡片、设置页字段、no-leaks | v2.4 C E2E |
| `test/unit/agent-subagent-loop.test.js` +2（共 10 项） | 新增：run-start `subagents` 投影与 update/end 字段+节流；子/孙事件隔离与根 request 转发 | v2.4 C |

### 19.4 D 阶段（HEAD `f3a2cea` + 工作区，67 套件 / 932 项）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-subagent-budget.test.js`（6 项，客户端开发） | 新增：预算池 limits/预留/结算/退回/超限；`reserveChild` 回滚；`getBudgetPool` 缓存/释放；子工具调用超限 `budget_exceeded` 父继续 + `agent-limit{scope:'subagent'}`；父 `usageTotal` 含子用量且不重复（10+40+20=70）；池上限与 step 预留 | v2.4 D |
| 新增 `test/unit/agent-subagent-recovery.test.js`（12 项，客户端开发） | 新增：父子都 running → 都 interrupted + 子 `reason:'parent_interrupted'`；父已结束子仍 interrupted；`reconcileChats` 子无消息+父消息子卡片；`buildRunSummary` 子状态；`continueFromRunId(child)` → `subagent_not_continuable` 不建 run；`drainDescendants` 取消子挂起审批；并发/深度/单根/预算闸门；关闭开关回 v2.3.0；旧记录/未来字段可读；设置 5 字段不变 | v2.4 D |
| `test/unit/agent-subagent-loop.test.js` +3（共 13 项） | 新增：第 3 个并发 `concurrency_limit` 不弹审批父继续；父 abort → 子 cancelled + 挂起审批取消 + 不写文件 + `getActiveAgentRunCount()` 归零；`depth===maxDepth` 子无委派工具 + `depth_limit` | v2.4 D |
| `test/unit/agent-subagent-ui.test.js` +1（共 24 项） | 新增：`syncNotices` 忽略 `agent-limit{scope:'subagent'}`（父仍在运行不显示「任务已停止」），父自身 limit 仍提示且不重复 | v2.4 D |
| `test/electron/agent-subagent.cjs` 6→9 + crash 1 + verify 1 | 新增：`budget:child-exceeds-tool-budget`、`concurrency:third-spawn-rejected`、`cancel:parent-stop-cancels-child`；新增 orchestrator→main/crash/verify 两阶段（真实崩溃后父子 interrupted + 子 `parent_interrupted` + 子审批 cancelled + 子无独立消息 + 父消息子卡片 interrupted + 继续子 run 被拒） | v2.4 D E2E |

- 本轮后：`npx jest --ci --runInBand` **67 套件 / 932 项**；`npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 记录：`docs/agent-v2.4-a-notes.md`、`docs/agent-v2.4-b-notes.md`、`docs/agent-v2.4-c-notes.md`、`docs/agent-v2.4-d-notes.md`。

### 19.5 独立验收（测试工程师，2026-12-20，HEAD `2010ecf` + 工作区）

- 新增 `test/unit/agent-v2.4-acceptance.test.js` **22 项**：开关关闭等价 v2.3.0（无委派工具/事件/记录/投影）、旧设置默认与 clamp、noTools/外部后端不注入、子无委派工具且无 SUBAGENT_GUIDANCE、委派主流程与启动审批字段、子 header/父 header 字段与 listRuns 过滤、工作区继承与模型路径参数被忽略 + 子越界写被拒、outputSchema 失败/成功语义与 output 8000 字截断 + diagnostic 4096 字节脱敏、3×4 权限不变量、只读父下子写被拒且不弹子审批、多子/父审批独立与派生 requestId、token 预算超限 `budget_exceeded` + `agent-limit{scope:'subagent'}`、单根 `subagent_limit` 与重名拒绝、可配 maxConcurrent=1、`shutdownAgentRuns` 取消子与挂起审批、两层嵌套用量汇总不重复、重启对账（父子 interrupted/`parent_interrupted`/子无独立消息/`subagent_not_continuable`）、卡片 9 态与历史还原/状态行/收起全部、schemaVersion=2 与旧 header 兜底不改写。
- 最终快照（23:43:48–23:45:40，清 `ELECTRON_RUN_AS_NODE`）：`npx jest --ci --runInBand` **68 套件 / 954 项**（客户端 67/932 + 独立验收 22）；`test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 审核结论：v2.4 提交内无删测试、无 `.skip`/`.only`；既有断言按新契约更新未被放宽；独立验收补齐了 noTools/外部注入、子越界写、真实 loop 的 outputSchema、token 预算、单根上限、多子审批隔离、`shutdownAgentRuns` 子取消、嵌套用量、重启对账与 `subagent_not_continuable` 的独立证据。
- 验收结论：**通过**；AC-1..AC-23 = 通过 22 / 部分通过 1（AC-19，单根上限 4 硬编码未配置化）/ 未通过 0 / 未验证 0；无阻断/应修缺陷。报告 `docs/agent-v2.4-acceptance-report.md`。

---

## 20. v2.4.x 遗留清理（2026-12-22，HEAD `3b3000d` + 工作区）

- 性质：v2.5 前质量清理（O1、V24-4..V24-8、L-01..L-03、O2、深度 2 孙 Agent 预算结算）。
- 新增/扩展（均不删既有断言、无 `.skip`/`.only`）：

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| `test/unit/agent-subagent-manager.test.js` +5（8→13） | 新增：V24-5 跨树 `resolveNode` 单测；V24-6 steerQueue 16 条/32KB `steer_queue_full`；V24-6 `releaseRoot`；V24-7 spawn 中途抛错清理；O1 `maxSubagentsPerRun` 1–8/clamp | v2.4.x 清理 |
| `test/unit/agent-subagent-loop.test.js` +1（13→14）；max_steps 用例 +2 断言 | 新增：O1 `maxSubagentsPerRun:2` 真实 handleAgentRequest 第 3 个 `subagent_limit` 父继续；child max_steps 断言 `agent-limit{scope:'subagent'}`（O2）与 run 结束 `listSubagents` 清零（V24-6） | v2.4.x 清理 |
| `test/unit/agent-subagent-budget.test.js` +2（6→8） | 新增：深度 2 孙 Agent 用量 40→child 90→parent 150 只记一次；V24-4 getBudgetPool/releaseBudgetPool 接线 | v2.4.x 清理 |
| `test/unit/agent-subagent-ui.test.js` +1（24→25）；设置页断言 5→6 字段；L-01/ O2 断言 | 新增：V24-8 orphan 审批工作区缓存；设置页 `agent-subagents-max-subagents` 回填/保存/校验；collapse-all title；max_steps limitKind | v2.4.x 清理 |
| `test/unit/agent-subagent-renderer.test.js` +1（4→5） | 新增：V24-8 审批卡优先子 run workspace（live/缓存/回退/父审批） | v2.4.x 清理 |
| `test/unit/agent-subagents-a.test.js` | 契约更新：默认/归一化补 `maxSubagentsPerRun`（4，clamp 8）；manager 调用改 `node.key`（V24-5） | 契约同步 |
| `test/unit/agent-subagent-recovery.test.js` | 契约更新：manager 调用改 `node.key`；设置归一化 5→6 字段（`maxSubagentsPerRun` clamp 8） | 契约同步 |
| `test/unit/agent-m3-acceptance.test.js` | 契约更新：`exposed.agent` 精确断言补 `maxSubagentsPerRun:4`（2 处） | 新增设置字段 |
| `test/unit/agent-v2.4-acceptance.test.js` | 契约更新：设置默认/clamp 断言补 `maxSubagentsPerRun` | 新增设置字段 |
| `test/electron/agent-subagent.cjs` | 契约更新：settings 检查 5→6 字段（`agent-subagents-max-subagents`，values 2/4/1/12/60），deepEqual 加 `maxSubagentsPerRun`；`finishSubagent(node.key)` | 新增设置字段 / V24-5 |

- 最终快照（清 `ELECTRON_RUN_AS_NODE`）：`npx jest --ci --runInBand` **68 套件 / 966 项**（基线 68/956，+10）；`npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 详细逐项：`docs/agent-v2.4.x-cleanup-notes.md`。

---

## 21. v2.5 A 阶段：Skills 渐进披露（2026-12-22，HEAD `17481f3` + 工作区）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-skills.test.js`（20 项） | 新增：frontmatter 合法/非法、发现优先级 4 级、目录/扁平两种形态、非法忽略 + errors、符号链接逃逸、目录段格式与 50 条/8KB、loadSkill 成功/错误/截断/资源、skill 工具定义、缓存 mtime 失效、settings 归一化、listSkillsForIpc、skill-loaded 记录 | v2.5 A（AC-1..AC-6） |
| 新增 `test/unit/agent-skills-loop.test.js`（3 项） | 新增：真实 handleAgentRequest 注入技能目录 → 模型调用 skill → 正文返回 → skill-loaded 记录；skills.enabled=false/disabled 清单不注入；noTools/外部 backend 不注入 | v2.5 A loop 集成 |
| 新增 `test/unit/agent-skills-ui.test.js`（7 项） | 新增：设置页技能列表/来源徽标/全局开关禁用/刷新/空态/无效定义/旧搭子；skill 工具卡与 skill-loaded 记录查看器；handleSettingsSave 写 agent.skills | v2.5 A 渲染器 |
| `test/unit/agent-m3-acceptance.test.js` | 契约更新：`exposed.agent` 精确断言补 `skills:{enabled:true,disabled:[]}`（2 处） | 新增 skills 投影字段 |

- 最终快照（清 `ELECTRON_RUN_AS_NODE`）：`npx jest --ci --runInBand` **71 套件 / 996 项**（基线 68/966，+3 套件 +30 项）；`npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 详细：`docs/agent-v2.5-a-notes.md`。

---

## 22. v2.5 B 阶段：工具输出管理（2026-12-22，HEAD `70b44ca` + 工作区）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-spill.test.js`（8 项） | 新增：spillId 校验、write 序号/路径/2MB 截断、read 分段/offset/limit/eof、invalid_spill_id/outside_spill_dir/invalid_arguments、代理对安全、cleanup/orphan、read_spill 工具定义/只读白名单 | v2.5 B（AC-7/8/11） |
| 新增 `test/unit/agent-output-policy.test.js`（10 项） | 新增：pruneOldToolResults 头4096+尾1024+标记/最新一步保护/配对不变/代理对安全；RepeatCallTracker 3/5/8、排除、LRU、稳定 args | v2.5 B（AC-9/10） |
| 新增 `test/unit/agent-output-loop.test.js`（3 项） | 新增：真实 handleAgentRequest 大结果落盘 → 模型见 spillId → read_spill 取回；旧结果剪枝；重复调用提醒 notice 不拦截 | v2.5 B（AC-7/9/10） |
| 新增 `test/unit/agent-output-ui.test.js`（4 项） | 新增：spill/pruned/repeat 徽标/说明、read_spill 卡、spill/pruned 记录与 outputStats、textContent 无 innerHTML | v2.5 B（AC-12） |

- 最终快照（清 `ELECTRON_RUN_AS_NODE`）：`npx jest --ci --runInBand` **75 套件 / 1021 项**（基线 71/996，+4 套件 +25 项）；`npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 详细：`docs/agent-v2.5-b-notes.md`。

---

## 23. v2.5 C 阶段：上下文压力可视化（2026-12-22，HEAD `932d953` + 工作区）

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-context-budget.test.js`（23 项） | 新增：`buildContextBudget` 字段/取整/clamp/未知窗口/remaining/actions 合并/prune_old（4）；AC-17 同输入 26 组快照对比（messages sha256/长度/角色/trimmed/skipped/estimatedTokens/limitTokens/notices 与 v2.4.0 一致，仅新增 actions/oldResultsTrimmed）+ 7 种动作统计 + 不修改输入（3）；真实 `handleAgentRequest` 限频（首步/percent≥2/actions 变化才发）、`context-budget` 记录、85%/98% notice 每 run 一次、未知窗口不警告、prune/spill 计数（5）；`Agent.statusText`/`handleEvent`（2）；`AgentUi.renderAgentStatus` 上下文段与 data-level（2）；运行详情上下文区块（指标/警告/动作/未知窗口/旧 run 不显示/仅 spill-pruned/外部 Codex/DSH 口径/50 条上限）（7） | v2.5 C（AC-14..AC-17） |
| 新增 `test/fixtures/agent-fitbudget-scenarios.js`、`test/fixtures/agent-fitbudget-v2.4.0.json` | 新增：AC-17 对比输入与从 HEAD `932d953`（修改前）代码路径捕获的 `fitBudget` 输出快照（26 组） | v2.5 C AC-17 |

- 最终快照（清 `ELECTRON_RUN_AS_NODE`）：`npx jest --ci --runInBand` **76 套件 / 1044 项**（基线 75/1021，+1 套件 +23 项）；`npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 详细：`docs/agent-v2.5-c-notes.md`。

---

## 24. v2.5 独立验收（测试工程师，2026-12-22，HEAD `4144db4` + 工作区）

- 性质：独立验收（未改 `src/`、未改既有测试与断言、未 git commit）。新增文件：

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| 新增 `test/unit/agent-v2.5-acceptance.test.js`（29 项） | 新增：A（AC-1 优先级/非法忽略/loop notice；**AC-1/AC-3 符号链接 junction 逃逸 → 1 项失败复现 D1**；AC-2/AC-3 skill 成功与错误码 + 有界 `skill-loaded`；AC-3 只读档 skill/read_spill 无审批；AC-4 无技能/关开关/外部不注入且无技能时 systemContent 与 v2.4.0 一致；AC-6 新记录类型/旧 run 可读）；B（AC-7 阈值边界 L / L-1 + 模型视图合法 JSON + spill 文件；AC-8 read_spill 错误码/分段/跨 run/clamp；AC-9 剪枝头尾/最新一步/配对/代理对 + loop 原文保留；AC-10 3/5/8 每档一次/排除项/不拦截；AC-11 deleteRun/deleteRunsForChat/cleanupRetention 清 spill + 2MB 上限；AC-13 external 不引用 spill/outputPolicy；**AC-7/AC-11 子 run 首次 spill 后 tools 工具名唯一 → 1 项失败复现 D2**）；C（AC-14 事件必填字段/记录无正文/未知窗口不警告；AC-15 85%/98% 每 run 一次；AC-17 快照一致 + 无自动压缩；渲染器 AC-15 状态行/renderAgentStatus/运行详情区块、AC-16 外部 Codex 口径、AC-12 outputStats）；D（AC-18 设置页/源码链路；AC-19 V24-4/V24-5/V24-6 独立用例 + V24-7/V24-8 源码接线；AC-20 title/spec 回写；AC-21 子 max_steps `agent-limit` 接线；AC-22 深度 2 为单测、无 E2E 与回滚记录；AC-23 schemaVersion 2/导出无 spill/skills） | v2.5 独立验收（AC-1..AC-23） |
| 新增 `test/unit/agent-v2.5-ipc-acceptance.test.js`（4 项） | 新增：真实主进程 store + 真实 IPC handler：`get-settings` 投影 `agent.skills` 与 subagents 6 字段（默认 4）；`save-settings` 归一化 `skills.disabled`（去重/非法名过滤）与 `maxSubagentsPerRun` clamp（99→8、0→1、2.7→3）；未知 agent 字段仍被丢弃、旧 `settings.skills` 不变；默认值/归一化函数；`list-agent-skills`（workspaceId 主进程解析、不泄露正文、非法工作区 `invalid_workspace`）；`set-agent-skill-enabled` 持久化并影响列表、`refresh-agent-skills` 清缓存后发现新技能、非法名被拒；`export.js` `schemaVersion: 2` 且无 spill | v2.5 独立验收（AC-5/AC-18/AC-23） |

- 不删/不改既有断言：`agent-v2.5-acceptance.test.js` 中 2 项按**预期行为**断言失败（D1、D2 复现证据），未放宽、未 skip；其余 31 项通过。
- 最终快照（清 `ELECTRON_RUN_AS_NODE`，2026-12-22 09:00:15–09:02:10，HEAD `4144db4` + 工作区并行 UI 修复）：
  - `npx jest --ci --runInBand`：**78 套件（77 通过 / 1 失败：`agent-v2.5-acceptance.test.js`）/ 1077 项（1075 通过 / 2 失败：D1、D2 复现用例）**；客户端既有基线 **76 套件 / 1044 项全绿**（08:47 首轮与 08:56 终快照一致）。
  - `npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 并行改动说明：验收期间 UI 走查修复落盘（08:56:50–08:57:29）：`src/js/skillsSettings.js`、`index.html`、`src/assets/css/agent.css`、`src/js/agentUi.js`、`src/js/main/agent/skills.js`（仅 `listSkillsForIpc` 错误项增 `name/path`；D1 所在 `:245` 未改）、`test/unit/agent-context-budget.test.js`、`test/unit/agent-skills-ui.test.js`（2 处文案断言随实现精确同步：合计/剩余加 `tokens`、spill/pruned 标签去重、来源徽标「工作区」→「项目」，未放宽断言）。本人工件未改 `src/`、未改既有测试。
- 验收结论：**不通过**（AC 通过 20 / 部分通过 2（AC-21、AC-22）/ 未通过 1（AC-1）/ 未验证 0；缺陷 应修 2（D1 `skills.js:245 root.realPath` 导致符号链接/junction 使技能发现抛错、全部技能静默失效；D2 子 run 首次 spill 后 `read_spill` schema 重复注入）、低 1（D3 `read_spill` 的 `eof` 在代理对下提前为 true））。
- 报告：`docs/agent-v2.5-acceptance-report.md`；安全评审交叉印证 `docs/reviews/security-review-v2.5.md`（V25-1/V25-2/V25-3 与 D1/D2/D3 一致）。

---

## 25. v2.5 验收/安全评审缺陷修复（2026-12-22，HEAD `4144db4` + 工作区）

- 性质：修复安全评审 V25-1..V25-7 与独立验收 D1/D2/D3；未改独立验收测试断言（`agent-v2.5-acceptance.test.js` / `agent-v2.5-ipc-acceptance.test.js` 原样运行并转绿）；同步 UI 规格与 notes 数字口径。
- 测试变更（均不删既有断言、无 `.skip`/`.only`）：

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| `test/unit/agent-skills.test.js` +3（20→23） | 修正符号链接逃逸用例：先 `mkdirSync` 父目录、断言 junction 创建成功、`errors` 含 `skill_path_escape` 且合法技能仍列出；新增「根内文件符号链接允许」（无文件符号链接权限时 mock lstat 覆盖同分支）、「条目异常记 `skill_entry_error` 不中断发现」、「缓存命中不重枚举但仍发现新技能」 | V25-1 / V25-7 |
| `test/unit/agent-skills-loop.test.js` +2（3→5） | 新增：项目技能一次 `project_skills_loaded` info notice + 记录、无技能不发；`discoverSkills` 抛错发 `skill_discovery_failed` warn notice + 记录且 run 继续、不注入目录/无 skill 工具 | V25-6 / V25-1 |
| `test/unit/agent-spill.test.js`（既有用例内补断言） | 新增 `a😀b😀c` 的 `eof` 断言：`offset=0,limit=4` → `eof:false`；`offset=4` → `c`/`eof:true`；整段 `eof:true` | V25-3 / D3 |
| `test/unit/agent-output-loop.test.js` +1（3→4） | 新增：子 run 首次 spill 后下一步 child tools 中 `read_spill` 只出现一次且工具名唯一 | V25-2 / D2 |
| `test/unit/agent-subagent-ui.test.js` +1（25→26）；V24-8 断言更新 | 新增：两个对话同名 `sa-1` 的 orphan 子审批各自显示本对话子工作区、缓存键为 `req-A|sa-1`/`req-B|sa-1`；V24-8 断言从裸 `sa-1` 改为 scoped key `req-parent|sa-1`（契约更新） | V25-5 |
| `test/unit/agent-subagent-renderer.test.js` +1（5→6） | 新增：scoped 缓存按 approval `requestId` 前缀查找、嵌套 `#saN` 链、未知 scope 回退父工作区不取其他对话 | V25-5 |

- 最终快照（清 `ELECTRON_RUN_AS_NODE`）：
  - 定向独立验收：`npx jest --ci --runInBand test/unit/agent-v2.5-acceptance.test.js test/unit/agent-v2.5-ipc-acceptance.test.js` → **2 套件 / 33 项全部通过**（D1、D2 复现用例转绿）。
  - `npx jest --ci --runInBand`：**78 套件 / 1085 项全部通过**（基线 78 套件 / 1077 项 = 客户端 76/1044 + 独立验收 2/33；本轮 +8 项：agent-skills +3、agent-skills-loop +2、agent-output-loop +1、agent-subagent-ui +1、agent-subagent-renderer +1）。
  - `npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 未做项：V25-4（独立验收 `agent-v2.5-acceptance.test.js:433` 断言跨 run 为 `outside_spill_dir`，本轮不改该测试、保持兼容；侧信道登记下一轮）；U-10/U-11 与 README/发布说明/回滚实测属发布准备。
- 详细逐项：`docs/agent-v2.5-fix-notes.md`。

---

## 26. v2.5 修复后复验（测试工程师，2026-12-22，HEAD `c2b769b` + 工作区）

- 性质：修复后独立复验（未改 `src/`、未改既有断言、未 git commit）。仅在本人 `test/unit/agent-v2.5-acceptance.test.js` 追加 6 项复验用例（29→35 项；另一文件 `agent-v2.5-ipc-acceptance.test.js` 4 项不变，合计 39 项）；原 2 项缺陷复现用例转绿，未删/未放宽。

| 文件:用例 | 处置 | 原因 |
|---|---|---|
| `test/unit/agent-v2.5-acceptance.test.js` +6（29→35） | 新增：① loop 级 junction 逃逸被忽略、合法技能仍注入并提示 `skill_invalid`、无 `skill_discovery_failed`；② `discoverSkills` 抛错时发 `skill_discovery_failed` warn notice + 记录、run 继续；③ V25-6 `project_skills_loaded` 每 run 一次 + 记录、无技能不发；④ V25-7 缓存命中不重枚举（spy `readdirSync` 0 次）且新增技能目录被发现；⑤ V25-3/D3 `a😀b😀c` 的 `eof`/切片无孤立代理；⑥ V25-5/V25-7/V25-1 源码接线（`parentRequestId|subagentId` 分键、`cleanupSpillDir` 接入、无 `root.realPath`、`skill_entry_error`、`effectiveToolSchemaTokens`、子 `childSchemas` 过滤 `read_spill`） | v2.5 修复后复验（D1/D2/D3、V25-5/6/7） |
| `test/unit/agent-v2.5-acceptance.test.js` 既有用例 | 加强：子 run spill 用例新增断言——父 step1 / 子 step1 无 `read_spill`、子 spill 后恰好 1 个且工具名唯一、父 step2（未 spill）仍无 `read_spill` | 复验 V25-2/D2 |
| 既有失败用例 2 项 | 转绿（未修改断言）：`AC-1/AC-3 符号链接（junction）逃逸…`、`AC-7/AC-11 子 run 首次 spill 后 tools 工具名唯一…` | D1、D2 已修 |

- 复验结论：**通过**。D1/D2/D3 已修并独立确认；V25-5/V25-6/V25-7 已修抽查无回归；V25-4 未修（建议本轮改统一 `invalid_spill_id`，需同步 `agent-spill.test.js:85` 与本人 `agent-v2.5-acceptance.test.js` 提交版 L433/当前 L528 两处断言，由 Chief 决定）。修复后 AC 四态：通过 21 / 部分通过 2（AC-21、AC-22）/ 未通过 0 / 未验证 0。
- 最终快照（清 `ELECTRON_RUN_AS_NODE`，2026-12-22 09:15:11–09:17:01，HEAD `c2b769b` + 工作区）：
  - `npx jest --ci --runInBand`：**78 套件 / 1091 项全部通过**（客户端 76 套件 / 1052 项 + 独立验收 2 套件 / 39 项；较 `c2b769b` 的 1085 项 +6 为本轮复验新增）。
  - `npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— 全部 exit 0。
- 报告：`docs/agent-v2.5-acceptance-report.md` §9（§1–§8 保留修复前「不通过」历史）。


## 14. v2.6.0 测试变更记录（2026-12-28）

因产品需求调整（去掉重复的底部添加工作区行、移除右上角按对话 MCP 选择器改为「已启用 MCP 全局对所有内置对话生效」），同步更新以下测试断言，主进程 MCP `mcpServerIds` IPC 契约单测保持不变：

- `test/unit/agent-v2.1-acceptance.test.js`：静态门禁断言从「`chat.js` 生成 `add-workspace-row`」改为「不再生成重复底部行」（顶部 `#add-workspace-btn` 仍必须存在）。
- `test/electron/agent-loop.cjs`：`startUIAgentRun` 同步设置 `mcpSelectorServers` 缓存；`a4:mcp-chat-selection` 改为两组：无启用 MCP（含只残留旧 `state.enabledMcpServerIds`）不注入/不 spawn，已配置启用 MCP 在 `chat.mcpServerIds` 为空时仍自动发送 `mcpServerIds` 并注入命名空间工具，且断言 `#agent-mcp-control` 已从 DOM 移除。`full-auto` MCP 仍 ask 场景补自包含缓存赋值。
- `test/electron/agent-only.cjs`：MCP 第 6/7 段由「按对话选择器勾选/计数/Esc」改为「顶栏选择器 DOM 不存在 + `getEnabledMcpServerIds()` 全局列表随启用/禁用/重启用正确变化 + 禁用/删除仍清理旧引用」；`v21:sidebar-grouping-and-order` 的 `hasAddBtn` 改为断言顶部按钮存在且底部行不存在。计数仍为 27 checks。
- `test/electron/agent-external.cjs`：外部模式下 `mcpHidden` 断言改为选择器 DOM 不存在（`!mcp` 即 true）。计数仍为 13 checks。
- 新增：`test/unit/agency-agents.test.js`（角色目录/ZIP 安全/更新缓存与加速源回退生命周期）、`test/unit/external-auto-detect.test.js`（本机自动检测、版本基线、无路径泄露投影）、`test/electron/agency-agents-smoke.cjs`（`npm run test:agency`，10 checks 真实 Electron E2E）；`test/unit/renderer-regressions.test.js` 增补全局 MCP 请求参数用例、`test/unit/agent-tools.test.js` 增补 fake-ip 代理回退与 SSRF 安全边界用例、`test/unit/agent-v2.3-security-fixes.test.js` 增补 asar 解包与 GBK 解码回归用例。

## v2.6.3 审批体验调整（对标 DSH/Codex 均衡方案）测试变更台账
- 背景：用户反馈「查看日期、截屏等操作频繁弹窗」。调整后默认 `standard` 档下纯只读命令（保守白名单 + 拒绝管道/重定向/分号/$ 等拼接）自动执行并写 `auto_readonly` 审计记录；审批卡片（内置 Agent 且非外部引擎）新增「本次对话不再询问」按钮，通过 `agent-approval-response` 的附加布尔字段 `remember: true` 触发（`decision` 仍严格为 `allow_once`/`deny`，`allow_session` 依然非法）；主进程新增按 `chatId` 隔离的内存 `approvalMemory`，窗口重载/切换权限档删除对话/重启后清空，且永不绕过 `readonly` 拒绝分支。
- 改写用例 1：`test/unit/renderer-regressions.test.js` 原「PB-B1 … switching chats clears the old grant」改写为「PB-B1 (v2.6.3) … switching chats keeps each chat own grade」——`switchChat` 不再清空原对话的 `permissionMode` / 主进程授权，改为断言「按对话各自保留、其它对话仍为 standard、无全局回退」。`save-chats` 不落盘 `permissionMode` 的安全契约保持不变（`agent-phase-b-security.test.js` 原断言不动）。
- 改写用例 2：`test/electron/agent-only.cjs` 第 10b 项（`permission:full-auto-workspace-scoped-and-switch-clears`）中「切换对话清除 grant」断言改写为「切换对话原对话保留 full-auto、其它对话仍为 standard、切回原对话仍有效」，断言后清理主进程与本地状态；跨工作区降级断言完全未变。检查总数仍为 27。
- 新增测试：`test/unit/approval-memory.test.js` 覆盖只读命令白名单正/反例、会话审批记忆按 chatId 隔离与清理、broker `remember` 参数校验与 `allow_session` 拒绝、以及真实 `handleAgentRequest` 下「写文件 allow+remember 一次后第二次不再弹窗且落盘」「`Get-Date` 标准档零审批直接完成」。

## v2.6.6 主循环默认不限步数（对齐 DSH/Codex）测试变更台账
- 产品调整：`settings.agent.maxSteps` 默认由 `20` 改为 `0`（0 = 不限步数），可配置范围由 `1–50` 改为 `0–500`（设置页文案同步说明 0 = 不限；`loop.js` `clampMaxSteps` 支持 0，循环条件 `maxSteps <= 0 || step <= maxSteps`，有限上限才在 `step === maxSteps` 处跳过工具）。子 Agent 的 `subagentMaxSteps`（默认 12）独立配额不变；父 `maxSteps=0` 时共享预算池 `limits.steps` 设为 `null`（池步数不封顶，子 Agent 自身循环仍按 `subagentMaxSteps` 收口）。渲染层状态栏在无上限时只显示 `步骤 N`（不再拼 `/20`）。`run-header.maxSteps` 保留 `0`（`session.js` 不再用 `|| 20` 吞掉 0）。
- 改写旧用例（共 3 个测试文件的范围断言）：
  - `test/unit/agent-m1-acceptance.test.js`：迁移默认值断言 `maxSteps: 20` 改为 `maxSteps: 0`，范围断言改为 `0..500`。
  - `test/unit/agent-m2-acceptance.test.js`：`save-settings` 超上限输入 `999` 期望由 `50` 改为 `500`；`0` 期望由 `1` 改为 `0`（合法不限）；非数字 `'many'` 回退期望由 `20` 改为 `0`。主进程独占字段拒绝改写断言未变。
  - `test/unit/agent-m3-acceptance.test.js`：`500` 期望改为 `500`；`0` 及二次读取期望由 `1` 改为 `0`。
- 新增测试：`test/unit/unlimited-max-steps.test.js`（2 条真实主循环集成测试：`maxSteps=0` 连续 25 次工具调用、第 26 次模型调用正常产出最终文本、零 `max_steps` 通知；显式 `maxSteps=3` 仍在第 3 步以 `max_steps` 终态触发上限并记录 `notice`）。


## v2.6.8 上下文自动压缩与 DSH/Codex 式界面分工测试变更台账

- 产品调整：
  1. 上下文压缩自动化（新增 `src/js/main/agent/autoCompaction.js` + `loop.js` 接入）：步边界压力达到 `floor(min(W*0.9, W-32768))`（仅 W>32768 启用阈值）时调用模型生成摘要检查点（保留初始目标与最近配对平衡尾部，工具配对平衡/非收缩保护，连续失败 3 次熔断）；服务商返回上下文超限且尚无可见输出时自动溢出压缩并重试当前步骤（最多 1 次，防死循环）。手动压缩按钮 `#context-compress-btn` 及 tooltip 绑定移除；底部会话统计条移入 `.input-wrapper` 内居中显示上下文百分比；执行过程面板默认折叠（仅用户点击展开）。`compressCurrentChatContext` 纯函数保留以兼容既有回归测试。
  2. 模型参数归位：温度/Top P 默认值移至「设置 → 服务商 → 模型目录 → 编辑元数据」中的模型级 `temperature`/`topP`（`capabilities.js` 白名单与 `normalizeModelInfo` 放行 0–2 / 0–1 范围，`openaiCompletions.buildRequestBody` 在请求未显式传入时应用模型默认值）。
  3. 推理思考控件移至模型选择器旁：`#reasoning-effort-setting` / `#conversation-reasoning-effort` 与 `#thinking-setting` / `#conversation-enable-thinking` 移入 `.tools-right`，change 即保存并写回每模型记忆。
  4. 移除工具栏 `#conversation-settings-btn` 滑块按钮；顶部标题栏新增「…」菜单（重命名对话、系统提示词、切换工作区）与右侧边栏开关；`#conversation-settings-modal` 精简为对话名称 + 系统提示词，未主动修改提示词时保持 `chat.systemPrompt === undefined` 跟随全局默认提示词（修复此前仅保存名称就把全局默认固化进会话的问题），「恢复默认提示词」按钮删除会话覆盖。
  5. 新增右侧边栏 `<aside id="right-sidebar">`（`src/js/rightSidebar.js`）：工作区文件夹（切换/打开目录 + 本次会话改动文件）、子智能体（迁移原 `#subagent-quick-toggle` 按钮 + 子任务列表与状态点击定位）、Git（只读 `gitPanel.js` + `agent-git-status` / `agent-git-file-diff` IPC，argv 无 shell + 路径包含校验）、TODO（默认 JSON 视图 `#rs-todo-json`，可切列表/复制 JSON）、前后台任务（当前对话活跃请求 + 其他会话 running runs）。
- 测试变更：
  - `test/unit/auto-compaction.test.js`（新增 7 例）：DSH 压力阈值公式（含 W≤32768 禁用阈值）、配对平衡检测、裁剪/应用/非收缩拒绝、图片与超大工具输出截断、溢出错误识别、压力阈值与溢出恢复主循环集成。修复测试中 `providers[0].allModels` 固化窗口导致的溢出用例多触发一次压力压缩问题（将溢出用例模型窗口同步设为 64000）。
  - `test/unit/workspace-panel-and-sampling.test.js`（新增 8 例）：模型温度/TopP 白名单与 `sanitizeProviders` 往返、`resolveModelInfo` 与 `buildRequestBody` 默认/显式优先级、porcelain -z 解析（重命名/空格/ahead-behind）、路径穿越拒绝、只读 git 调用与未跟踪文件预览、TODO/改动文件/子智能体聚合、`index.html` DOM 位置断言。
  - `test/electron/renderer-smoke.cjs`（改写约 40 条旧弹窗温度/推理断言为新位置断言，checks 数由 73 调整为 71，外部统计口径仍为上报值）：验证工具栏滑块按钮移除、推理/思考控件在 `.tools-right` 即时保存与按模型恢复、默认提示词跟随/覆盖/恢复默认、顶部「…」菜单打开重命名弹窗、右侧栏包含子智能体开关且 TODO 默认 JSON、模型目录温度/TopP 经 `save-settings` 白名单持久化；模型能力断言改为显式写入 p2 目录并同步 `rememberProviderModelMetadata`（不再依赖旧弹窗隐式拉取远端 /models）。
- 验证快照：Jest 88 套件 / 1146 用例全通过；`test:electron`（71）、`test:agent`（48+1+3）、`test:agent-only`（27）、`test:subagent`（9+1+1）、`test:agency`（10）全部 exit 0。

## v2.6.8 发布收尾 UI 变更台账（紧凑执行摘要 / 任务条 / 环境卡片 / 提问刻度）

- `src/js/agentUi.js`：执行过程改为紧凑单行步骤摘要（`.agent-step-activity`），外层 `.agent-process` 默认 `open=true`（平铺摘要行，点击收起全部可整体折叠），已完成的正常步骤默认 `open=false` 收为单行，运行中/待审批/失败步骤自动展开；历史时间线插入在最终回答 `.agent-answer` 之前；运行记录步骤行也采用紧凑摘要。保留 `.agent-process-body`、`.agent-step`、`.agent-tool-card`、`.agent-process-stats` 等选择器钩子。
- 新增界面挂件脚本与对应样式表：左侧提问跳转刻度条（`#question-nav-rail`）、输入框上方任务条（`#composer-task-bar`）、右上环境与后台任务卡片（`#env-tasks-card`）。
- `src/js/rightSidebar.js`：`normalizeTodo` 同时兼容 `item.text` 与 `item.content`（修复主进程 `text` 字段导致右侧栏 TODO 为空的问题）。
- `src/assets/css/input.css`：`.input-wrapper` `max-width` 由 800px 调整为 960px；`agency.css` 会话统计弹层锚定 `.input-wrapper` 居中并完整浮在卡片上方。
- 测试调整：`test/unit/agent-v2.2-m3-acceptance.test.js` 中 AC-24 历史外层 `.agent-process` 断言改为「默认 open=true，点击收起全部后 open=false」；新增 `test/unit/dsh-widgets-and-activity.test.js` 覆盖步骤摘要文案、历史布局顺序、todo 统计与相对时间。


## 14. v2.6.13 变更（DSH 对齐的上下文裁剪/压缩持久化、微信默认完全权限、沙箱逐次提权审批）

| 原用例 | 处理 | 替代断言 / 原因 |
|---|---|---|
| `agent-output-policy.test.js` 旧「只剪旧消息、最新一步受保护 / 中文含原长标记 / UTF-16 下标不切代理对」 | 改写 | DSH `dsh-compaction-tool-result-pruner` 语义：对传入当前 surface 全部 >8192 码点 tool 文本裁剪为头 4096 + 官方英文 marker + 尾 1024 码点、一次收敛 ≤threshold、整串无孤立代理对（码点切片非 UTF-16 下标） |
| `agent-v2.5-acceptance.test.js` AC-9 纯函数与 AC-9 loop「旧 12k 下一步前剪枝」 | 改写 | AC-9 纯函数验证全 surface 2 条均剪、tool_call_id/配对/原数组不变；AC-9 loop 改为「未溢出日常步骤不静默剪枝」，断言请求与 JSONL 均保留未剪原文 |
| `agent-output-loop.test.js`「旧 12k 下一步前剪枝」 | 改写 | 同上，日常步骤无 `pruned`/`context-pruned` 记录 |
| `agent-context-budget.test.js` 85%/98% 警告要求 `actions.length > 0`、`prunedCount=1` 断言 | 改写 | loop 改用 `fitBudget({measureOnly:true})` 只测不折，断言 `actions` 为空、日常步骤 `prunedCount` 全 0 且无剪枝记录 |
| `sandbox-label-fallback.test.js` 两条「勾选回退后 full-auto 直跑 `fallback-direct`」 | 删除直跑断言并替换 | 静默回退已移除：断言即使旧 store 开关为 true 也永不直跑、ACL 失败返回 `escalationHint`；新增 `sandbox_permissions:'danger-full-access'` 参数校验、无审批 token 拒跑 fail-closed、有审批 token 单次无沙箱执行验证 |
| `test/electron/wechat-bot.cjs` `write_file` 微信 `y` 审批步骤 | 改写 + 扩充 | 微信默认 `full-auto` 下 `write_file` 自动批准（仍 workspace-write 沙箱）并回传附件卡片；新增「默认 full-auto 下模型申请 `sandbox_permissions:'danger-full-access'` 仍推送微信审批且回 `y` 后才执行」端到端链路 |

| `agent-loop.cjs` 的 `m3:context-budget-trimming`（Electron E2E） | 改写 | 验证非溢出步骤 `measureOnly` 不静默丢弃旧对话/工具结果、无 `context_trimmed` 通知、预算压力警告与 `context-budget`（`actions:[]`）正常、工具配对不破 |

新增测试套件：
- `test/unit/context-dsh-parity.test.js`（跨轮持久化压缩检查点回放、溢出先剪工具结果后重试并跨轮 `buildTranscript` 回放剪后内容且原 JSONL 原文不变、纯 `buildTranscript` 本地 `context-compacted` splice + `context-pruned` 顺序回放）；
- `test/unit/sandbox-escalation-loop.test.js`（真实 `handleAgentRequest` + ApprovalBroker 验证 `full-auto` 和会话 `approvalMemory` 均不能跳过提权审批、`allow_once` 单次无沙箱执行且 `remember:true` 不写会话授权、二次申请仍弹窗且 `deny` 不执行）；
- `wechat-bot.test.js` 新增微信专用工作区默认 `full-auto`、工作区绑定、尊重用户会话内降级为 standard/readonly、不落盘用例。


## 15. v2.6.14 热修（微信工作区默认完全权限同步到桌面 UI 与新建会话）

- 背景：v2.6.13 只在微信发消息时写入主进程内存授权，桌面权限下拉框/胶囊读的是渲染层 `chat.permissionMode` 未同步，且新建会话和旧会话未发微信消息前仍显示「工作区内修改（standard）」。
- 新增 `test/unit/workspace-default-full-auto.test.js`（3 项）：验证主进程 `workspaces.setWorkspaceDefaultPermissionMode` 白名单透传与 `addWorkspace` 拒绝外部传入默认权限、`permissionState.getEffectiveAuthoritativeState` 自动物化绑定工作区的 `workspace-default` 授权且尊重显式降级、清除后恢复默认；VM 加载真实 `agent.js` + `agentUi.js` + `chat.js` 验证 `AgentUi.syncPermissionUi` 下拉框与胶囊文案显示「完全权限」、`createNewChat('ws-wechat')` 默认 `full-auto`、普通工作区仍默认 `standard`、手动降级后保持。
- 同步更新 `wechat-bot.test.js` 授权来源断言为 `confirmedBy:'workspace-default'` 并校验工作区记录标记。


## 16. v2.6.15 变更（系统提示注入当前调用模型标识）

- `context.js` 新增纯函数 `buildModelIdentityBlock` 与 `buildSystemContent` 可选参数 `modelIdentity`（不传时输出与原来完全一致）；`loop.js` 在内置 Agent 系统提示尾部传入当前 `modelName` 与服务商显示名（provider.name + provider.id，不含 API Key）。
- `agent-v2.5-acceptance.test.js` AC-4 原「无技能时 systemContent 与旧版严格相等」改为：去掉尾部 `[运行环境·当前调用模型]` 块后与原 `buildSystemContent({systemPrompt:'SYS'})` 字节级相等，并验证模型块包含当前模型名。
- `agent-context.test.js` 新增 `buildModelIdentityBlock` 单测：可选注入、控制字符清理、长度上限、无 modelName 不注入、auto/ 路由别名提示。


## 17. v2.6.16 本地路径附件落工作区、首行显示与多选修复（本地候选，未推送）

- 新增 `src/js/main/agent/localAttachments.js`：把本地路径 chips 复制进工作区 `attachments/`（唯一命名/同内容复用/敏感凭据拒绝/50MB 上限），返回 `localPath` 与内联 `data:`。
- `chat.js`：`renderMessageItem` 附件区放在气泡第一行（正文上方），图片缩略图 180×132 且支持点击放大；`sendMessage` 对有本地路径 chips 的情况先经 `stage-local-path-attachments` IPC 落盘生成真实附件再发送，不再拼 `本地路径：- ...` 文本；无 chips 时保持同步发送。
- `requests.js`：带 `localPath` 的附件在非视觉模型或不支持内联的二进制格式下回落为工作区路径文本，图片视觉模型额外附带工作区路径提示；无 `localPath` 的纯 base64 附件原有抛错断言保持不变。
- `index.html`/`events.js`：图片与文件上传 input 增加 `multiple` 并遍历全部所选文件（上限 30），修复一次选两张只进第一张的问题；`localPathChips.js` 粘贴同时合并 files 与路径文本并补 MIME 推断。
- 新增 `test/unit/local-attachment-staging.test.js`（7 项）覆盖落盘去重/敏感文件拦截/气泡首行顺序/双图 `image_url` 与干净正文/多选属性；全量 Jest 98 套件 / 1203 项通过。
- 新增真实 Electron E2E `test/electron/local-attachments-smoke.cjs`（npm script `test:local-attachments`）：真 preload IPC + 真 `setupIpcHandlers` + loopback HTTP 夹具验证多选一次添加 2 张图、2 个路径 chips 复制到工作区 `attachments/`、请求体含 2 个 `image_url` 与 `attachments/` 相对路径且无 `本地路径：`、气泡首行渲染 2 张真实解码缩略图、点击放大开关正常、系统提示含模型身份块；并跑全部 7 个既有 Electron E2E 回归。


## 18. v2.6.16 内置 7 个默认技能与 MCP 传统 JSON 导入（本地候选，未推送）

- 新增 `resources/skills/` 7 个内置技能（`computer-use`、`diagnose-windows-sandbox-acl`、`dsh-doc`、`dsh-upgrade-plugin`、`office`、`official-plugins`、`personalized-pages`），正文自包含并适配 LightPilot 实际工具。`skills.js` `defaultAppPath()` 兼容嵌套脚本入口。
- 测试隔离：`agent-loop.test.js` 与 `agent-v2.5-acceptance.test.js` 的 electron mock 增加 `getAppPath` 指向空临时目录。
- 新增 `src/js/main/mcp/jsonImport.js` 与传统 MCP JSON 导入：支持 `mcpServers`/`servers` 包裹、裸映射、`type:"http"`/`stdio`、注释与尾逗号容错；明文 `headers`/`env` 自动转 credential 引用（Bearer 前缀保留），真实密钥经 `credentials.saveCredentials` 加密存 safeStorage；复用原生确认框逐台确认后才写盘，取消时零落盘。
- IPC：新增 `preview-mcp-servers-json` 与 `import-mcp-servers-json`（均 `handleTrusted`）及 preload 桥；设置→MCP 新增「JSON 导入」按钮、面板、「检查格式（不落盘）」与「导入并保存」。
- 新增单测：`builtin-skills-bundle.test.js`（3 项）与 `mcp-json-import.test.js`（8 项）。全量 Jest 100 套件 / 1214 项通过。
- 新增真实 Electron E2E：`test/electron/skills-and-mcp-import-smoke.cjs`（npm script `test:skills-mcp-import`），连同 `local-attachments-smoke.cjs` 与 7 个既有 E2E 共 9 个全部通过。

- 补充验证：克隆 run 完整记录与 `completed` 状态、归属新 chatId、跨所有者克隆拒绝、`buildAgentHistory` 重放工具 transcript 零 `run_ref_` 警告；真实 Electron E2E 验证分叉后界面渲染出 `.agent-steps-block` 执行过程块。

## 24. 说明文字感叹号悬浮精简（v2.6.16 发布后本地候选，未推送）

- 新增通用悬浮说明组件 `src/js/uiHints.js` + `src/assets/css/ui-hints.css`：标题/标签旁的圆圈感叹号 `.ui-hint-trigger`（`data-hint` 纯文本或 `data-hint-source="id1,id2"` 引用隐藏原文节点以保留 `<code>` 排版与动态 textContent）；单例 fixed 浮层 `#ui-hint-tooltip` 挂在 body 上（z-index 300000，不被设置滚动容器裁切），支持真实鼠标悬浮、键盘聚焦、点击固定（`preventDefault`+`stopPropagation` 防止触发 label 复选框/表单提交/`<summary>` 折叠）、Esc 捕获阶段关闭、点击外部关闭、视口边缘自动翻转与滚动跟随。
- 精简范围：常规（沙箱策略/思考过程/最大步数/重试次数）、子智能体（概览、默认开关、并发/累计/深度/步数/工具上限、token 预算）、技能（SKILL.md 介绍、开关说明、技能发现目录长路径 `#skills-roots` 收进刷新按钮旁 `!`）、MCP（概览、JSON 导入 196 字说明、serverName/env/URL/headers/凭据/启用长括号标签）、外部引擎（概览与只读限制）、微信连接（简介与安全说明、工作区说明，手机指令列表折叠为默认收起的 `<details class="wxb-cmds-details">`）、已归档对话页说明、专家角色页脚来源说明。保留动态状态提示与审批安全确认原文。
- 测试兼容：`#agent-subagents-hint`（含「默认关闭」与 `aria-describedby`）、`#agent-subagents-token-note`（含「父剩余」）、`#skills-roots`（含「发现位置：」）改为 `hidden` 源节点，`textContent` 与无障碍引用不变；`#skills-global-off-note.hidden` 切换逻辑不变。新增单测 `test/unit/ui-hints.test.js` 与 Electron E2E `test/electron/ui-hints-smoke.cjs`（npm script `test:ui-hints`，`webContents.sendInputEvent` 真实鼠标坐标 hover/click/Escape 验证）。全量 Jest 107 套件 1247 项通过，7 个相关 E2E 通过。

## 25. 运行中切换权限实时生效（本地候选，未推送）

- 问题：任务执行过程中用户把权限从「工作区内修改（standard）」切到「完全权限（full-auto）」后仍弹确认。原因是 `loop.js` 的 `getEffectivePermissionMode()` 每次把主进程实时档位与运行启动快照 `permissionSnapshotMode` 取 `stricterPermissionMode`（更严格者），导致调高被启动快照压回 standard（调低有效、调高无效）；切档 IPC 虽实时写入主进程内存并调用 `notePermissionModeChange` 写审计记录，却未改变快照。
- 修复（`src/js/main/agent/loop.js`）：记录运行启动时主进程档位 `initialMainPermissionMode = permissionSnapshot.mode`；工具执行前若主进程实时档位已不同于启动时主进程档位（说明用户本轮内经可信 `set-agent-permission-mode` IPC 切过档），直接采用实时档位（调高、调低均立即生效；跨工作区不匹配仍在 `getEffectiveAuthoritativeState` 内降级 standard）；若主进程状态未变，保持 `permissionSnapshotMode` 以保留载荷 `readonly` 收紧和 PB-B1 防伪造上限。单次无沙箱提权 `sandbox_permissions:"danger-full-access"`、MCP 工具与 `subagent` 等非内置白名单 ask 工具在 full-auto 下仍按既定规则要求确认（安全设计未改）。
- 测试：新增 `test/unit/midrun-permission-switch.test.js`（3 项：中途 standard→full-auto 后续写文件免审批、中途 full-auto→readonly 后续写文件拒绝、完全权限下提权申请仍弹确认且拒绝后不执行）。全量 Jest 108 套件 1250 项全部通过；本机已重新打包安装并核验安装包内 `loop.js` 含修复代码。

## 27. v2.6.18 更新确认后下载与日志显示修复（已发布）

- `updater.js`：`autoDownload` 改为 false，`autoInstallOnAppQuit` 改为 false；新增 `downloadUpdate()`（防重复触发，失败广播 error 允许重试）与 `__test.setAutoUpdater` 测试钩子。`fetchReleaseNotes` 补 `User-Agent: LightPilot-Updater`，空正文不写缓存且继续尝试下一 URL，`lastNotesFailAt` 3 秒冷却重试；`getUpdateState()` 在无 notes 且 phase 为 available/progress 时主动触发 `ensureReleaseNotes`。`recordStatusInCache` 的 error 分支在非 downloaded 阶段切到 `error` 并重置 `downloadStarted`。IPC `download-update`（`handleTrusted`）+ preload `downloadUpdate`。
- `updateBanner.js`：未下载时不显示进度条，副标题「尚未下载（点击确认后才开始下载）」，主按钮 `确认下载更新`（`data-action="download"` 调用 `window.api.downloadUpdate()`）；progress 显示进度条与置灰 `下载中 XX%`；downloaded 显示 `重启并安装更新`；error 提供 `重试下载更新`；打开弹窗时主动 `getUpdateState()` 刷新。`.update-notes-body` 增加 `overflow-x:hidden` 与 code/pre/table 换行/限宽规则。E2E `update-banner-smoke.cjs` 更新覆盖确认下载全流程，单测 `updater-state.test.js` 新增 2 项（共 109 套件 1257 项）。

## 28. 完全权限放行 MCP + 专家角色移入设置标签页（v2.6.19 已发布；本机按用户要求保留 v2.6.18）

- `permissions.js`：`evaluatePermissionMode` 的 `full-auto` 分支在原有内置三件套基础上对 `source === "mcp"` 返回 `{decision:"auto_full"}`；`source === "subagent"`（子智能体委派）与未知来源仍返回 null 保持询问；`danger-full-access` 沙箱提权仍由 `loop.js`（`entry.sandboxEscalation ? null : ...`）拦截询问。`agentUi.js` 权限菜单 tip 与说明同步更新。改写原 PA-B2 策略断言（`agent-permissions.test.js`、`agent-v2-phase-b-acceptance.test.js`）以及 `test/electron/agent-loop.cjs` 的 `a4:full-auto-auto-approves-mcp` 场景（改为 0 审批事件、MCP 真实调用成功、`auto_full` 决策记录）。
- 专家角色移入设置：`index.html` 移除左侧底部 `#companions-btn` 和独立弹窗 `#companions-modal`，在设置导航「技能」之后新增 `data-tab="tab-agency"`，面板 `#tab-agency`（在 `settings-form` 内，全部按钮 `type="button"`；搜索框回车 `preventDefault` 防提交）。`companions.js` `openCompanionsManager` 改为打开/切换到设置内「专家角色」标签页并加载角色库；手动点该标签页也自动加载；「用于当前对话」应用后关闭设置回到对话。保留对话顶部「角色」下拉「管理专家角色…」（`skills.js`）与「技能」页跳转按钮入口，均进入此标签页。`events.js` 空按钮保护与移除旧弹窗绑定。`agency.css` 适配设置内边距/卡片列宽。`agency-agents-smoke.cjs` 10 项检查同步更新并通过。全量 Jest 109 套件 1257 项通过，相关 E2E 通过。
- v2.6.19 发布前全量 Jest 109 套件 1257 项与全部 16 个 Electron E2E 套件均通过。

## 29. 内置浏览器工具 web_browse 与 shell 取消一致性（v2.6.20 已发布；本机按方案 B 保留 v2.6.18）

- 新增 `src/js/main/agent/tools/webBrowser.js`：`web_browse`（`source:builtin`、`permission:auto`、`mutating:false`、`risk:network`，加入 `READONLY_ALLOWED_TOOLS`）。用 Electron 主进程 offscreen 隐藏 `BrowserWindow`（独立内存 partition、contextIsolation/sandbox/webSecurity 开启、禁 nodeIntegration）执行 JS 渲染页面，提取标题/最终 URL/可见正文（递归遍历 open ShadowRoot 文本节点并跳过 script/style、尝试同源 iframe 文本）/链接列表/iframe src 列表；支持 `actions`（最多 6 个：click_text、click_selector、fill_selector 触发 input/change、press_enter、wait，全部参数 JSON.stringify 转义注入脚本）与 `wait_ms`（0–12000 默认 3500）/`max_chars`（500–20000 默认 12000）/`screenshot`（默认 true）。安全：复用 `validateFetchUrl`，拒绝凭据 URL 与非 http/https 跳转、非 allowPrivateNetworkFetch 时拦截字面私网/回环 IP（兼容 fake-ip 走系统代理），拒弹窗/下载/权限请求/证书错误；截图保存 JPEG 到 `<userData>/web-browse-shots/`。截图 base64 挂在结果的非枚举 `screenshotDataUrl` 上，不进 JSON.stringify 与 run JSONL；`loop.js` `finalizeEntry` 摘到 `entry.modelImageDataUrl`，在本步所有 `tool` 配对消息追加后仅对支持图片输入的模型追加一条带 `image_url` 的 user 消息（不改聊天落盘）。工具描述引导模型优先用 `web_browse` 处理 JS 页面而不用 run_command 拼 curl/无头 Chrome。
- `shell.js` 修复：`confine()` 准备阶段收到 abort 原先 `throw abortError()` 导致 promise reject，改为返回与 spawn 后取消一致的 `{ok:false, cancelled:true, error:{code:"cancelled"}}` 结果对象（消除测试反复 flake 与调用方不一致）。
- 测试：单测 `web-browser-tool.test.js`、`web-browse-loop.test.js`（视觉模型第 2 轮请求收到配对后的 `image_url` 截图、纯文本模型不注入、JSONL 无 base64）；`agent-loop.test.js` 内置工具列表期望加入 `web_browse`。真实 Electron E2E `web-browser-smoke.cjs`（npm script `test:web-browse`）验证本地 0% 启动页经 JS 渲染后提取真实正文、输入+点击动作生效、Shadow DOM 文本提取、JPEG 截图落盘且无 base64 泄漏。
- v2.6.20 发布前全量 Jest 111 套件 1264 项零重试全过，全部 17 个 Electron E2E 套件全过。

## 30. 微信实时插话、多账号白名单与回传/浏览器稳定性修复（v2.6.21）

- 修复 `web_browse` 自我取消：`webBrowser.js` 离屏窗口标记 `__webBrowseWindow`，`ipc.js` `hookAgentWebContentsLifecycle` 跳过该标记，避免其 `loadURL` 触发全局 `shutdownAgentRuns` 与权限清空导致 20ms 内自取消。
- 修复微信回传字段错位：`loop.js` `stream-end` 携带 `agentStatus`（非 `status`），`wechatBot.js` 原先读 `payload.status` 把 `cancelled` 误判为 `complete`；现统一解析 `agentStatus`/`status`/`cancelled` 并区分 `cancelled`/`error`/`needs_user`/`budget_exceeded`/`max_steps`/`completed`，落盘兜底原地补全 reconcile 空占位消息；推送 `retry_after_failure`/`needs_user`/warn 级过程提示（去重、每轮上限 6 条）；`_replyToOwner` 失败重试一次并记录 `lastError`；10 秒无文字才发普通等待提示，移除「当前第 1 步」误导提示。
- 实时插话：`loop.js` 新增按 `chatId` 共享的 `chatSteerQueues`/`chatSteerListeners`/`chatSteerDeliveredCounts` 与 `enqueueChatSteer`/`consumeChatSteer`/`peekChatSteer`/`clearChatSteer`/`stopChatAgentRun`；根循环 `loopCtx` 消费聊天级插话队列（桌面发起的运行同样可接收微信插话），步骤边界注入前缀 `【用户插话补充】`（子智能体仍用默认父任务前缀）并写 `steer` JSONL 记录（`session.js` `RECORD_TYPES` 加入 `steer`、`buildTranscript` 回放为 `role:'user'`）；每步模型请求改用挂在主 `controller` 下的独立 `stepModelAbort`（保留主 `controller.signal` 的闲置超时 `TimeoutError` 原因透传为 `TIMEOUT` 错误），收到插话立即打断当前模型流、保留部分文本立即重开下一轮，且不计入步数预算消耗；未消费的微信插话在任务正常完成后先等 `activeChatControllers` 锁释放再自动续跑。微信 `/stop` 也可停电脑端在同会话的运行并清空插话队列。
- 多微信号白名单：新增 `src/js/main/wechat/accounts.js` `WechatAccountRegistry`（主账号沿用原 `wechat-bot/state.json`；每个白名单账号在 `wechat-accounts/<accountId>/` 独立存 safeStorage 加密凭证与游标、跑独立 `WechatBotManager` 轮询；`onConnectedFn` 拒绝重复 token/owner；按 `accountId` 隔离会话 `wechatAccountId` 与 `/list`、`/use`，共用工作区；`registry.json` 持久化列表，重启自动恢复）。`wechatBot.js` 支持 `accountId`/`dedicatedChatOnly`/`slotLabel`/`onConnectedFn` 并注册 4 个 `handleTrusted` IPC（start/cancel add-account login、set-account-enabled、remove-account）；`preload.js` 与 `wechatSettings.js` + `index.html` 增加多账号列表与白名单扫码面板。
- 测试：新增 `test/unit/wechat-multi-accounts.test.js`；扩充 `wechat-bot.test.js`、`agent-loop.test.js`（步骤边界注入与回放、收尾续跑、模型流中途实时打断且主运行不取消、闲置超时 `TIMEOUT` 保留未返回数据文案、累计编号）、`agent-phase-b-security.test.js`、`web-browser-tool.test.js`。全量 Jest 112 套件 1284 项零重试通过，全部 19 个 Electron E2E 文件通过。
- 关于页下载进度修复（并入 v2.6.21 更新构建）：`about.js` 统一 `renderAboutUpdate` 渲染 `available`（显示「下载更新」按钮 `about-download-btn` 与进度条 `about-update-progress-wrap/bar`）、`progress`、`downloaded` 等真实状态，初始化与切到关于标签页时调用 `getUpdateState` 同步后台下载进度；`updater.js` 在 `runUpdateCheckWithFallback` 每源循环开始与成功返回时复位 `suppressUpdaterEvents`、`downloadUpdate` 强制清除抑制与旧 `checkingWithFallback` 并发立即发 `progress(0)`、新增 90 秒无进度看门狗复位 `downloadStarted` 并上报错误、下载失败/`downloaded`/`not-available` 均复位 `downloadStarted`。补充 `updater.test.js` 与 `about-tab-version.test.js` 回归用例。
