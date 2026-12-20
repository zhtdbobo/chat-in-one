# chat-in-one v2.4.0 发布说明

发布日期：2026-12-21 · 适用平台：Windows 10/11 x64 · 版本：v2.4.0

v2.4.0 的主题是「子智能体（Subagent）」：主 Agent 可以在任务中委派只读/受控的子任务给子 Agent，支持委派工具、权限收紧继承、嵌套时间线卡片、审批归属、父子共享预算与重启对账。**子智能体默认关闭**，关闭时行为与 v2.3.0 完全一致；打开后也不会放宽任何现有权限。

## 更新内容

### 1. 子智能体 A 阶段：数据与运行时骨架

- **可重入 Agent 循环**：`loop.js` 抽出 `runAgentLoop(ctx)`，父 run 与子 run 共用同一条多步循环；外层保留凭据、工作区、权限/沙箱策略、run 创建、终态与 `finally` 收尾。行为与 v2.3.0 等价。
- **子 run 数据模型**：`run-header` 新增 `parentRunId`、`rootRunId`、`depth`、`name`（可选 `outputSchema`/`task`）；父 `depth:0`、`rootRunId=runId`；旧 run 读取兜底（缺字段按 `depth:0`/`parentRunId:null`，文件不改写）；`RECORD_TYPES` 新增 `subagent-start`/`subagent-end`。
- **索引与过滤**：`listRuns` 支持 `parentRunId`/`rootRunId`/`depth` 过滤与 `includeSubagents`（默认 `false`，列表不列子 run）；`deleteRunsForChats` 连带删除子 run；`reconcileChats` 跳过子 run（子 run 不生成独立对话消息）。
- **默认关闭**：`settings.agent.subagents` 默认 `enabled:false`（`maxConcurrent:2`、`maxDepth:1`、`subagentMaxSteps:12`、`subagentToolCallBudget:60`）；关闭时无委派工具、无子 Agent 事件/记录/UI，`get-settings` 投影与保存白名单/clamp 走既有机制。

### 2. 子智能体 B 阶段：委派工具与权限继承

- **4 个委派工具**：`subagent`（启动子 Agent）、`list_agents`、`send_message`、`interrupt_agent`。仅当 `subagents.enabled` 打开、内置引擎、非 `noTools` 且 `depth < maxDepth` 时注入；`depth === maxDepth` 的子 run 不再有委派工具；外部引擎（Codex/DSH）不注入子 Agent 工具。
- **委派需审批**：`subagent` 工具走审批（`allow_once`/`deny`），审批卡展示名称、任务摘要（≤500 字）、请求档位、预计预算、工作区；允许才创建子 run，拒绝不建子 run、模型收到 `permission_denied` 后继续。
- **权限收紧矩阵（子 = stricter(父, 请求)，full-auto 永不继承，子上限 standard）**：
  - 子有效档位 = `stricter(父当前档位, 请求档位)`；子 `permissionMode` 永不为 `full-auto`；父 `full-auto` 下子最高 `standard` 且带 `permissionTightened:true`；父 `readonly` 请求 `standard` 收紧为 `readonly`；父非全自动请求 `full-auto` 返回 `invalid_arguments`；父 `readonly` 下 `subagent`/`interrupt_agent` 仍会弹一次启动/中断审批卡（V24-1 口径，见安全评审）。
  - 子 run 内的写/命令/MCP 仍受子档位约束：父只读时子 `write_file`/`edit_file`/`run_command`/MCP 返回 `permission_mode_denied`，不放大权限。
- **工作区与对话边界**：子 run 继承父工作区（`fork:false`，模型/渲染层传入的 `workspaceId`/`path` 被忽略）；子路径工具仍受工作区包含校验，越界被拒；子不读父对话历史，`chatId` 与父相同但消息不落到父对话。
- **审批归属**：子写/命令/MCP 走同一 `#agent-approval-modal`，卡片显示子 Agent 名称与层级；决定仍只有「允许一次 / 拒绝」；子 `requestId` 为派生 `${parent}#saN`，父与多子并发审批互不串号（跨 requestId 的 resolve 返回 `stale`）；子文本/工具事件不进父时间线。
- **结果有界**：`output` ≤8000 字（截断标 `truncated`）、`diagnostic` ≤4096 字节（脱敏）、返回 `stopReason`/`usage`；`outputSchema` 校验失败返回 `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`，不把原始文本塞进 `structured`；子失败/超步/被拒不阻塞父，父收到明确 `stopReason` 与 `diagnostic` 后继续收尾。

### 3. 子智能体 C 阶段：嵌套 UI 卡片

- **子 Agent 卡片 9 态**：时间线过程块内嵌套子卡片（名称、任务摘要、状态徽标、耗时、token），按启动顺序排列；状态覆盖 `pending/running/awaiting_approval/completed/failed/cancelled/budget_exceeded/max_steps/error` 等；运行中实时更新（`agent-subagent-update` 节流 ≥200ms：状态/步数/最近工具/用量/耗时）。
- **父状态行**：父运行中显示「正在等待子 Agent（N/M 运行中）」；子等待审批时卡片与状态行显示「等待审批（子 Agent「name」）」。
- **审批来源行**：审批卡显示子 Agent 来源行（名称、第 N 层）与摘要前缀「子 Agent「name」（第 N 层）请求执行：」。
- **run 记录查看器**：子卡片「查看完整记录」打开子 run 完整记录；父运行记录含子 Agent 区块；默认运行记录列表不列子 run，可按需展开。
- **历史还原**：重载后从 `message.agent.subagents` 还原卡片（`data-history=true`，无动画），`outputPreview` 超限先截断、总摘要 ≤64KB；「收起全部」同时收起子卡片；子 run 的 todo 不渲染到父时间线。
- **设置页 5 字段**：子智能体开关、最大并发、最大深度、子 Agent 步数上限、子 Agent 工具调用上限（保存走白名单与范围校验：并发 1–4、深度 1–2、步数 1–50、工具 1–200）。
- **外部引擎说明**：设置页外部引擎区注明外部引擎不提供子 Agent；外部对话不注入委派工具。

### 4. 子智能体 D 阶段：预算与可观测

- **预算池**：父子共享预算池（steps/toolCalls/tokens；预留/结算/回滚）；子步数上限默认 12（1–50）、工具调用上限 60（1–200）、token 预算默认父剩余 50%；超限子以 `budget_exceeded` 终止并显示原因，不静默截断，父继续。
- **闸门与上限**：并发上限默认 2（可配 1–4），第 3 个同时运行返回 `concurrency_limit`（明确错误、不排队挂起）；深度上限默认 1（可配 1–2），超深返回 `depth_limit`；**单根累计子 Agent 上限 4**（硬编码，超限返回 `subagent_limit`，在审批前拒绝）；同一 root 内名称唯一，重名返回 `duplicate_subagent_name`。
- **父子取消**：父运行中点停止或关闭窗口 → 先取消全部子 run（子终态 `cancelled`）再收尾父；子挂起审批被取消，子不再执行；无残留 controller/进程。
- **重启对账**：子 run 运行中强制退出 → 重启后父子 run 均标 `interrupted`，子 `run-end{reason:'parent_interrupted'}`，父消息子卡片显示「已中断」；子 run 不生成独立对话消息；`continueFromRunId` 传子 runId 返回 `subagent_not_continuable`。
- **用量观测**：父 `stream-end.usageTotal` 含子 run 用量且不重复计入（含孙级嵌套）；子卡片显示 token；运行记录含子 run 用量汇总。

### 5. 安全评审与修复（v2.4，Go：0 阻断 / 1 应修 / 7 建议）

- 安全评审 `docs/reviews/security-review-v2.4.md`：**Go**（无阻断项）；权限继承、工作区/对话边界、审批归属与串号、取消与恢复、预算闸门、外部引擎与开关隔离、v2.3 既有边界均未发现可被模型或渲染层利用的越权路径。
- **V24-1（应修，低危，已按「改文档/口径 + 注释」处理，保留现有行为）**：readonly 父下 `subagent`/`interrupt_agent` 仍弹一次启动/中断审批卡，与 readonly「ask 工具直接拒绝、不弹窗」口径存在例外——选择保留只读档可委派只读子任务；`permissions.js` 注释与 PRD §3 不变量已改写为「父只读时子 run 内不能有任何 ask 工具成功执行」，并补测试断言；子 run 内写/命令/MCP 仍 `permission_mode_denied`，不放大权限。
- **V24-2（建议）已修**：`runtime.js` 调 `buildSubagentResult` 时传 `secrets`，结果层诊断脱敏。
- **V24-3（建议）已修**：`outputSchema` 32KB 上限改为按 UTF-8 字节（`Buffer.byteLength`），补多字节字符单测。
- **V24-4..V24-8（建议，未修，列入遗留）**：`getBudgetPool`/`releaseBudgetPool` 死代码（仅测试用）、`resolveNode` 全局回退（生产调用均传 key/rootRunId）、`steerQueue` 无条数上限与 `nodes/trees` 不随 root 清理、`spawn` 无外层 try/finally、子审批 orphan 兜底缺 workspace 上下文；均属防御深度/健壮性，当前路径不触发，排入 v2.4.x。

### 6. UI 走查与测试

- UI 走查 `docs/reviews/ui-v2.4-review.md`：6 块界面（子 Agent 卡片 9 态、父状态行、审批归属与启动审批、run 记录查看器、历史还原、设置页开关）按规格落地；3 个低优先 UI 缺陷（U-01 委派工具卡目标列、U-02 结果截断提示样式、U-03 `aria-label` 含「已收紧」）已修并复测；L-01~L-03 低优先/口径偏差未改。
- 新增 `npm run test:subagent`（`test/electron/agent-subagent.cjs`）：子智能体 E2E（main 9 + crash 1 + verify 1）。
- 独立验收 `docs/agent-v2.4-acceptance-report.md`：23 条 AC — **通过 22 条、部分通过 1 条（AC-19，单根上限未配置化）、未通过 0 条、未验证 0 条**；无阻断/应修级产品缺陷；低优先观察 3 条（O1 单根上限硬编码 4、O2 子 run 的 `max_steps` 不另发 `agent-limit`、O3 未实测 v2.3.0 二进制打开 v2.4 数据）。

### 7. 数据兼容与关闭开关

- **`schemaVersion` 仍为 2**；v2.3.0 的 chats / run 记录 / 导出可读，旧字段不删；新增字段只增不改；旧 run header 缺 `parentRunId`/`rootRunId`/`depth` 时读侧兜底为 `depth:0`/`parentRunId:null`/`rootRunId=runId`，不改写文件。
- **关闭开关回到 v2.3.0 行为**：`subagents.enabled=false` 时无委派工具、无子 Agent 事件/记录/UI、`agent-run-start` 无 `subagents` 投影，行为与 v2.3.0 一致。
- 子 run 文件保留在 `agent-runs`（与父 run 同目录），默认列表不显示、`includeSubagents:true` 可查、按需清理；旧 v2.3.0 程序打开 v2.4 数据时未知字段被忽略（未实测二进制回滚）。

### 8. 同时带入的 v2.3 补充提交（v2.3.0 安装包之后完成，本版首次进入安装包）

- **MCP 跨 run 连接复用（`b24bd28`）**：新增 `src/js/main/mcp/pool.js` 连接池——按 `serverId` 跨 run 复用（懒连接）、空闲 TTL 5 分钟、配置变化关旧建新、断线重连指数退避 500ms→30s 最多 10 次（稳定 30s 重置）、`tools/list_changed` 50ms 防抖后原子刷新工具列表；`mcpClient.getMcpTools` 走池（原 run 级逻辑保留为 `getMcpToolsOneShot` 供探活）、`cleanupMcpClients` 退出时 `closeAll`、manager 在保存/删除/禁用/改凭据时关闭对应池连接。
- **`[hidden]` CSS 修复（`1d432f7`）**：`src/assets/css/base.css` 增加 `[hidden] { display: none !important; }`，修复 4 个带 `hidden` 属性却因类选择器 `display:flex/inline-flex` 一直显示的提示条（外部引擎失败/不可用提示、后端徽标、MCP 控件）。
- **沙箱 S4 收尾 + 安全建议 G1–G6（`6715ee0`）**：`helperAvailability()` 区分 `prepared`/`compilable` 并如实上报 `enforcement:'none'`；拒绝签名行首锚定；`cleanupWorkspaceSandbox` 接到 `removeWorkspace`、`sweepWorkspaceSandboxes` 接到 `before-quit`；`redactSecrets` 支持 `minLength`；acpAdapter 标题截断；外部审批去掉 `reject_always` 回退。
- **M3 模型接入进阶（`40de18d`）**：推理等级（`llm/reasoning.js`，按模型声明 `reasoningEfforts` 构造 `reasoning_effort`/deepseek `thinking`，非法等级网络 I/O 前 `UNSUPPORTED_REASONING_EFFORT`）、compat 开关（`maxTokensField`/`systemRole`/`requiresReasoningContentOnAssistantMessages`/`requiresToolResultName`/`requiresAssistantAfterToolResult`/`requiresNonNullAssistantContent`/`requiresThinkingAsText`/`supportsStrictTools`/`thinkingFormat`，provider 级与模型级合并）、协议感知发现（`llm/discovery.js`，4 MiB 上限、`MISSING_CREDENTIAL`、结构化 `test-provider-connection`）、错误卡片（中文摘要 + code + requestId +「复制诊断信息」）。
- 验证：上述补充提交已含在本次七条测试（`npx jest` 68 套件 / 956 项含 `llm-reasoning-compat`、`llm-discovery`、`llm-reasoning-loop`、`agent-v2.3-m3-renderer`、`mcp-pool` 等）与 v2.3 安全评审/验收结论内。

## 移除的功能 / 变更

1. 无移除的既有功能；v2.3.0 的模型接入层、MCP v2.2、Windows 沙箱执行器、外部引擎 Codex/DSH、工作区化侧边栏、todo 只读清单、审批打磨等全部沿用。
2. 新增 `settings.agent.subagents`（5 字段，默认关闭）、4 个委派工具（开关打开时注入）、子 run 数据字段与 `subagent-start`/`subagent-end` 记录、子 Agent 事件（`agent-subagent-start/update/end`）、`agent-limit{scope:'subagent'}`。
3. `loop.js` 抽出可重入 `runAgentLoop`（行为等价）；`session.js` 的 `listRuns` 默认不列子 run（`includeSubagents` 可选）。
4. `permissions.js` 放行只读档下的 `subagent`/`interrupt_agent`（V24-1 口径，仅委派控制工具，子 run 内 ask 工具仍拒绝）。

## 兼容与旧数据

| 旧数据 / 行为 | v2.4.0 行为 |
|---|---|
| 旧 `settings.agent` 无 `subagents` | 默认 `{enabled:false, maxConcurrent:2, maxDepth:1, subagentMaxSteps:12, subagentToolCallBudget:60}`（`initStore` 补默认，0–5 之外 clamp） |
| 旧 chats / run 记录 / 导出 | 可读；`schemaVersion` 仍为 2；旧字段不删；未知字段读侧忽略 |
| 旧 run header 无 `parentRunId`/`rootRunId`/`depth`/`name` | 读侧兜底为 `depth:0`/`parentRunId:null`/`rootRunId=runId`，文件不改写 |
| 旧 `message.agent` 无 `subagents` | 不渲染子卡片；摘要 `subagent` 字段缺省不影响既有展示 |
| 子 run 文件 | 存于 `agent-runs`，默认 `listRuns` 不列、`includeSubagents:true` 可查；删除对话连带删除；不生成独立消息 |
| 关闭开关 | 等同 v2.3.0：无委派工具/事件/记录/UI |
| 外部引擎对话（Codex/DSH） | 不注入委派工具，不提供子 Agent |
| 回滚到 v2.3.0 | 未知字段被忽略（`parentRunId`/`rootRunId`/`depth`/`subagents`/`subagent-start/end` 等），父子 run 记录仍可只读查看；未实测二进制回滚 |

## 升级注意

- 从 v2.3.0 升级：已有配置、对话、API Key、MCP 服务器、工作区、run 记录沿用；子智能体**默认关闭**，需要到「设置 → 通用 → 子智能体」打开。
- 打开子智能体后：委派工具会出现在内置 Agent 的工具列表（`subagent`/`list_agents`/`send_message`/`interrupt_agent`）；每次启动子 Agent 需审批；子 Agent 继承父工作区、不读父对话历史；子权限永不高于父、永不为 full-auto。
- 子 Agent 运行中产生的子 run 记录保存在 `agent-runs`，默认运行记录列表不显示，可在父卡片「查看完整记录」中查看；子 run 不支持独立继续执行。
- 升级前建议备份 userData（`settings`/`chats`/`agent-runs`）。

## 回滚注意

- 数据层：v2.4 新增 `settings.agent.subagents`、run header 的 `parentRunId`/`rootRunId`/`depth`/`name`/`outputSchema`/`task`、`subagent-start`/`subagent-end` 记录、消息 `agent.subagents`、子 Agent 事件与 `agent-limit{scope:'subagent'}` 等；不删除旧字段、不重写历史数据；`schemaVersion` 仍为 2。
- 回滚到 v2.3.0：可安装 v2.3.0 安装包；旧版忽略未知字段，父子 run 记录仍可只读查看；子卡片/设置页子智能体区块不显示；关闭开关即等同 v2.3.0 行为。**v2.3.0 二进制打开 v2.4 数据未实测**（O3），回滚前请备份 userData。
- 无 `CHAT_IN_ONE_AGENT_ONLY` 之类运行时回滚开关；回滚只能安装旧版或回退代码重新打包。
- 自动更新不会自动降级：`latest.yml` 仍指向 v2.4.0 时已升级用户不会自动退回；如需停止扩散，需处理 v2.4.0 Release。
- 版本号要求：`latest.yml` 的 `version: 2.4.0` 必须严格大于 2.3.0，且 sha512/size 与安装包一致。

## 已知限制

- **单根累计子 Agent 上限固定 4 未配置化**：`DEFAULT_MAX_SUBAGENTS_PER_ROOT=4` 硬编码，设置页 5 字段不含该项（PRD AC-19 只要求上限 4，不阻断；AC-19 记部分通过）。
- **不做（v2.4 范围外）**：用户手动创建子 Agent（仅模型委派）、子 run 断点续跑/独立继续执行（`subagent_not_continuable`）、跨对话子 Agent、子 Agent 独立模型/服务商配置、并行工具执行（子 run 在单父串行工具循环下真实并发不可达，并发闸门由预注册节点/manager 单测覆盖）。
- **V24-4..V24-8 建议未修（不阻断）**：`getBudgetPool`/`releaseBudgetPool` 死代码、`resolveNode` 全局回退、`steerQueue` 无条数上限与 `nodes/trees` 不随 root 清理、`spawn` 无外层 try/finally、子审批 orphan 兜底缺 workspace 上下文。
- **UI 走查 L-01~L-03 未修**：收起全部按钮 `title` 未提子卡片、规格与实现两处口径差异（截断提示长度、名称截断长度）。
- **低优先观察 O1–O3**：O1 单根上限硬编码；O2 子 run 的 `max_steps` 不另发 `agent-limit`（仅 `agent-subagent-end.stopReason`/`data-status`）；O3 v2.3.0 二进制打开 v2.4 数据未实测。
- **覆盖缺口（非缺陷）**：无打包版安装/升级/回滚实测；无真实模型委派体验走查；真实 Codex/DSH 外部引擎与子 Agent 交互未冒烟（设计上不注入）；`agent-subagent-update` 节流事件未写 run JSONL；E2E 未覆盖深度 2 孙 Agent 预算结算。
- **v2.3 遗留（沿用）**：外部引擎 Codex/DSH 的 standard 档仍只读（`permissionModes:['readonly']`）；Windows 沙箱 `enforcement:'partial'`（仅限制工作区写入，读取与网络不受限，不是完整沙箱）；MCP 资源工具/instructions 注入/导入导出、旧式 SSE transport 未做；M3 遗留：真实服务商推理/compat 联调、发现缓存、`test-provider-connection` 仍走 chat-completions ping；安全建议 G7（protocol 白名单未扩）未做。**v2.3 发布后的补充提交已在本版首次进入安装包**：MCP 跨 run 连接复用（`b24bd28`）、`[hidden]` CSS 修复（`1d432f7`）、沙箱 S4 收尾 + 安全建议 G1–G6（`6715ee0`）、M3 模型接入进阶（`40de18d`），详见 §「同时带入的 v2.3 补充提交」。
- **继承 v2.3.x 边界**：仅 Windows x64、未签名（SmartScreen）；非 OpenAI 兼容原生协议降级；上下文估算启发式；AGENTS.md 仅工作区根目录；运行记录/聊天摘要本机明文保留 200 个 / 30 天；MCP 本地服务器需原生确认（非沙箱）；provider `apiKeyEnv` 已移除。

### 安全提示与接受风险（沿用 v2.3.0）

- 内置 `run_command`、MCP 本地服务器、外部引擎（Codex/DSH）均不是完整沙箱：Windows 沙箱执行器仅限制工作区写入（`enforcement:'partial'`，`unenforced:['network','read']`），读取与网络不受限；沙箱不可用时 fail-closed `SANDBOX_UNAVAILABLE`。
- 子 Agent 不是独立信任边界：子 run 与父 run 共用同一本地用户权限、同一工作区和同一 `agent-runs` 明文记录；子 Agent 的权限永不高于父（full-auto 不继承，子上限 standard），但父被提示注入诱导时子也会在收紧后的档位内执行；子委派控制工具在只读父下仍弹审批（V24-1 口径）。
- 全自动不是安全模式；`fetch_url` 自动抓取残余外发、审批无超时与用户社会工程、运行记录/聊天摘要本机明文、Windows 进程树与终端语义残余、DNS/网络环境残余、过宽工作区、强制退出/崩溃不清理等既有接受风险沿用。
- 外部引擎由用户本机安装与登录，chat-in-one 不读取、不转发其 API Key；外部引擎仅只读。

## 验证命令与结果（2026-12-21 实测）

> 执行前 `$env:ELECTRON_RUN_AS_NODE = $null`。

| 命令 | 实测结果 | 说明 |
|---|---|---|
| `npx jest --ci --runInBand` | **68 suites / 956 tests 全通过**（exit 0） | Jest 全量（含 v2.4 子智能体 A–D、安全修复、UI 修复、独立验收 22 项） |
| `npm run test:subagent` | **main 9 + crash 1 + verify 1 全通过**（exit 0） | 子智能体 Electron E2E |
| `npm run test:electron` | **73 项全通过**（exit 0） | 渲染器 smoke |
| `npm run test:agent` | **main 48 + crash 1 + verify 3 全通过**（exit 0） | 内置 Agent 端到端 |
| `npm run test:stress` | **7 + 1 全通过**（exit 0） | 长文本压力 + Agent 50 步长任务 |
| `npm run test:agent-only` | **27 项全通过**（exit 0） | v2.1/v2.1.1 独立验收 |
| `npm run test:external` | **13 项全通过**（exit 0） | 外部引擎 Electron E2E |
| `npm run dist` | **成功**（EBUSY 后改用外部临时 config 输出到 `%TEMP%`）：`chat-in-one-Setup-2.4.0.exe`（116,013,342 字节）、`chat-in-one-Setup-2.4.0.exe.blockmap`（121,305 字节）、`latest.yml`（351 字节，version 2.4.0，sha512 一致） | Windows NSIS x64 安装包；详见检查清单「实际构建产物」 |

- 数据来源：`docs/agent-v2.4-acceptance-report.md`、`docs/reviews/security-review-v2.4.md`、`docs/reviews/ui-v2.4-review.md`、`docs/agent-v2.4-{a,b,c,d}-notes.md`。

## 安装说明

- 下载 `chat-in-one-Setup-2.4.0.exe` 运行安装（Windows 10/11 x64）。
- 已安装 v2.3.0 的用户：打开「关于 → 检查更新」应能看到 v2.4.0 并下载、重启安装（仅打包版生效；更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示；升级前建议备份 userData。
- 子智能体默认关闭；需要时在「设置 → 通用 → 子智能体」打开（并发 1–4、深度 1–2、子步数 1–50、子工具调用 1–200）。
- 完整发布流程与校验见 `docs/release-checklist-agent-v2.4.0.md`。
