# chat-in-one v2.2：可选外部 Agent 后端技术方案

- 状态：设计稿，待评审；只写文档，不改代码
- 日期：2026-12-16
- 项目基线：chat-in-one 纯 Agent 化 v2.0.0（Phase B 已完成：单一 Agent 路径 + 按次直答 `direct:true`；三档权限；工作区第一屏；MCP 已进入 Agent 循环）；v2.1 工作区侧边栏 PRD 已立项
- 目标：在**保留自研 Agent 循环为主路径**的前提下，增加可选的本地外部 Agent 后端（先接 Codex CLI，DSH ACP 作为第二后端），让用户可按对话选择「chat-in-one 自带 Agent」或「Codex / DSH 引擎」
- 与产品路线图对齐：`docs/agent-v2.1-v2.2-roadmap.md` 把 v2.2 首批定为「审批交互打磨 + todo 只读清单 + 外部 Agent 后端 MVP（至少一个引擎做到 L2 结构化事件/审批透传）」；本方案按该口径把 Codex CLI app-server 作为 v2.2 唯一的 L2 外部后端，DSH ACP 放 v2.3；沙箱/权限预设的完整执行器、Skills 升级等放 v2.2 后段或 v2.3（详见 `docs/agent-v2.2-borrowed-designs.md`）

---

## 0. 结论摘要

1. **主路径不变**：`builtin` 仍是默认后端，也是唯一默认路径；`direct:true` 单轮直答保持不动；外部后端只是按对话可选的能力，不替换自研循环、不替换模型配置页、不影响普通对话/直答/工作区/权限/恢复链路。
2. **v2.2 最小范围只接一个后端：Codex CLI（`codex app-server`）**。理由（均已核实，见 §1.2）：
   - `codex app-server` 通过 stdio JSONL JSON-RPC 提供 `initialize` / `thread/start` / `turn/start` / `turn/interrupt`，并且有**逐 delta 文本与推理流**、**结构化工具项**（commandExecution / fileChange / mcpToolCall / webSearch 等）、**审批请求**（命令/文件变更/额外权限）、**计划更新**（`turn/plan/updated`）、**token 用量**、**持久 thread**；与 chat-in-one 现有时间线/审批 UI 的映射最完整。
   - 本机已安装 `codex-cli 0.147.0`，可用 `codex app-server generate-json-schema` 固化协议 fixture，便于做版本探测与回归测试。
3. **DSH ACP 放到 v2.3，作为通用 ACP 适配器的第一个后端**。本机 `dsh 0.3.0-rc.2` 的 `dsh --profile acp` 已提供标准 ACP v1 stdio 服务，协议干净、权限模型与「允许一次/拒绝」高度一致；但它刻意只发**已提交语义更新**（无 token delta），且不暴露 plan/todo/终端/客户端文件系统/命令，`session/request_permission` 只带 `toolCallId`（需要客户端自己用先前 `tool_call` 更新做关联）。因此它更适合作为第二阶段「协议生态」验证，而不是 v2.2 的体验保真验证。
4. **外部后端的权限语义与内置 Agent 不完全等价**，必须诚实标注：
   - 外部后端由它自己的沙箱与审批策略控制；chat-in-one 只负责把它发起的审批请求转成现有审批卡片并回传一次性决定。
   - **不转发 `acceptForSession` / `allow_always` 等持久授权**；只映射为「允许一次 / 拒绝」。
   - v2.2 外部后端**禁用全自动权限档**；`readonly` / `standard` 做严格映射（见 §3.6），并在切换/运行前明确告知「外部引擎的沙箱策略与内置 Agent 不同；工作区内部分操作可能不弹卡片；沙箱不保证限制读取范围」。
   - 外部引擎使用自己的登录与模型配置（Codex 的 `~/.codex` / ChatGPT 登录或 API Key），**不把 chat-in-one 保存的服务商 API Key 传给子进程**；外部模式下隐藏/禁用 chat-in-one 的模型选择器，展示后端自己的模型信息。
5. **v2.2 明确不做**：DSH ACP/通用 ACP、Codex `exec` 模式、外部后端的子 Agent/计划审批/继续执行重放、持久授权、把 chat-in-one 的 MCP 工具盒/技能转发给外部后端、外部后端用于 `direct:true` 或对比模式、跨平台打包外部二进制。
6. **工作量估算**：Codex 外部后端 v2.2 约 **7–10 人日**（单人净开发，含单测与真实链路夹具）；DSH ACP/通用 ACP v2.3 约 **4–6 人日**；后续增强（计划卡片、动态工具、恢复续跑）另计 2–4 人日。

---

## 1. 事实核实（2026-12-16）

> 本机核实方式：阅读 chat-in-one 当前源码；运行 `codex --version` / `codex --help` / `codex app-server --help` / `codex exec --help` / `codex sandbox --help` / `codex features list`，并用 `codex app-server generate-json-schema --out <临时目录>` 导出协议 schema 读取方法名与字段；运行 `dsh --version` / `dsh --help` / `dsh --profile acp --help` / `dsh --profile acp --dump-config`，只读解析本地 DSH 安装的 `app.asar` 中 `@deepseek-ai/dsh-acp` 的 README 与源码。未修改 DSH 安装，也未修改项目源码。

### 1.1 chat-in-one 当前实现（v2.0.0 Phase B 基线）

| 模块 | 已核实事实 | 对 v2.2 的意义 |
|---|---|---|
| `src/js/main/ipc.js` | `send-message-stream` 仅两条路径：`requestData.direct === true` → `stream.js` 的 `handleDirectAnswerRequest`；否则一律 `agent/loop.js` 的 `handleAgentRequest`。Agent 通道：`agent-approval-response`、`list/add/remove-agent-workspace`、`get-agent-run`、`get-agent-tool-result`、`list-agent-runs`、`request/set-agent-permission-mode`、`get/reset-agent-model-support`。 | 外部后端作为 `handleAgentRequest` 的第三分支或独立 `external/run.js` 接入，沿用同一 `requestId` 空间与 IPC 守卫。 |
| `src/js/main/agent/loop.js` | `handleAgentRequest`（约 256 行起）负责：凭据解析、同对话单 run 守卫、run 创建、工作区/权限档计算、MCP 桥、工具注册表、`context.fitBudget`、多步模型请求与降级、`normalizeToolCalls`、工具串行调度、审批 broker、连续失败 3 次暂停、run 结束。`activeRuns` / `activeChatControllers` 做进程内并发与关停。 | 外部后端复用其外围契约（事件信封、run 存储、审批 broker、权限状态、取消注册表），但内部循环改由外部协议驱动。 |
| `src/js/main/agent/events.js` | `createAgentEmitter(reply, base)`：文本 32ms/4096 字符合帧，非 chunk 事件先 flush，`seq` 单调递增，Agent 生命周期事件统一走 `agent-event` 通道（带 `type`）。 | 外部后端必须经同一 emitter 发事件，保证顺序、`seq`、终态唯一。 |
| `src/js/main/agent/session.js` | `RunStore`（约 348 行起）写 `<userData>/agent-runs/<runId>.jsonl` 与索引；记录类型含 `run-header`、`step-start`、`assistant`、`tool-call`、`approval-request`、`approval-decision`、`tool-start`、`tool-result`、`step-end`、`notice`、`run-end`；支持 `buildTranscript`、`getUnfinishedCalls`、`markInterruptedRuns`、`reconcileAgentRuns`、`deleteRunsForChats`。 | 外部运行可直接写同一 JSONL，`run-header` 增加 `external` 元数据即可复用恢复/对账/查看记录。 |
| `src/js/main/agent/approvals.js` | `ApprovalBroker` 单例：`open` 生成 `approvalId` 并等待；`VALID_DECISIONS = allow_once / deny`，`cancelled` 只由 `cancelRun`/`closeAll` 产生；`resolveApproval` 校验 `requestId + approvalId` 幂等；取消时同步 reject 所有挂起审批。 | 外部审批桥可直接调用 broker，渲染层无需新增审批 IPC 或决定类型。 |
| `src/js/main/agent/permissions.js` / `permissionState.js` | 工具级 `auto/ask`：只读 4 个内置工具 auto，写/命令 ask，MCP 默认 ask；运行级三档 `readonly / standard / full-auto`（主进程权威、仅内存、不落盘）；`full-auto` 仅自动放行内置 `write_file/edit_file/run_command`，且授权绑定 `chatId + workspaceId`，需主进程原生确认并一次性 token；`readonly` 是白名单（MCP/未知工具一律拒绝）。 | 外部后端需要独立的后端级权限映射，不能把三档直接当成 Codex 的 sandbox/approval 参数；见 §3.6。 |
| `src/js/main/agent/context.js` | 系统提示追加 `AGENT_GUIDANCE`（安全约束优先级、不可信数据、路径/凭据/审批等 7 条）；`loadAgentsMd` 只读工作区根 `AGENTS.md/agents.md`，拒绝符号链接逃逸/NUL，32,000 字符上限（头 24,000+尾 4,000）；`buildSystemContent` 把 AGENTS.md 作为不可信项目说明注入；`fitBudget` 做历史/工具结果裁剪；`serializeToolResultForModel` 先截断字符串叶再 stringify。 | 外部后端由外部引擎自己组装 system prompt/上下文，chat-in-one 不注入 `AGENT_GUIDANCE`/AGENTS.md/历史 transcript；只在 UI 层提示用户外部引擎的指令来自其自身配置。 |
| `src/js/main/agent/tools/*` | 内置工具：`list_dir/read_file/grep/write_file/edit_file/run_command/fetch_url`；`registry.js` 限制 64 个 schema、单 schema 16KB、普通 args 64KB、写/编辑 args 2MB；`shell.js` 注释明确「workspace bounds only cwd; approved command runs with current user's privileges」；`minimalEnvironment()` 白名单环境变量、不继承任意密钥；超时/取消杀进程树；`sensitive.js` 硬拦凭据文件；`filesystem.js` 原子写、受保护 `.git` 路径、diff 预览；`web.js` SSRF 防护 + 逐跳校验。 | 这些是内置后端的能力，外部后端不复用工具实现；但「最小环境变量」「输出上限」「路径展示」「不可信输出转义」的设计原则应复用到子进程与事件桥。 |
| `src/js/agent.js` / `agentUi.js` / `chat.js` | 渲染层 `Agent.handleEvent` 消费 `agent-run-start`、`agent-context-loaded`、`agent-step-start`、`agent-tool-call`、`agent-approval-request/resolved`、`agent-tool-start/result`、`agent-step-end`、`agent-paused`、`agent-notice`、`agent-limit`，未知事件忽略；`AgentUi` 维护工具卡片/步骤/审批弹窗/恢复横幅/运行记录；审批弹窗 `collectApprovalView` 按 `risk/target/args/diff/operation/impact/purpose` 组装并校验信息完整性；`chat.js` `sendMessage` 通过 `Agent.buildRequestFields` 发送 `workspaceId/permissionMode/noTools/agentRunRefs/mcpServerIds` 等。 | 外部后端应尽量只发既有事件；少量新增（外部标识、plan）需要渲染层同步兼容。 |
| 测试基线 | `test/unit/agent-*.test.js`、`test/electron/agent-loop.cjs`、`agent-only.cjs`、`agent-stress.cjs`、`renderer-smoke.cjs`、`long-text-stress.cjs`；`docs/agent-v2-phase-b-notes.md` 记录 Phase B 后 26 套件/305 单测、smoke 80 项、agent 48/48 + crash + verify 3/3、stress 7/7 + agent-stress 1/1。 | v2.2 不得破坏这些基线；外部后端新增独立测试脚本，不改既有断言。 |

### 1.2 Codex CLI（本机 `codex-cli 0.147.0`）

**已核实的进程/协议入口**

| 入口 | 事实 | 适用性 |
|---|---|---|
| `codex exec` | 非交互执行；`--json` 输出 JSONL 事件；支持 `-m/-s/--ask-for-approval?`（help 中可见 `--approve-for-me`、`--dangerously-bypass-approvals-and-sandbox`、`-C`、`--add-dir`、`--ephemeral`、`--output-schema`、`--output-last-message`、`--skip-git-repo-check` 等）；`exec resume` 可续会话。 | 不适合作为 v2.2 主集成：非交互模式没有面向客户端的审批请求应答通道，难以把「写/命令需用户确认」可靠桥接到现有审批弹窗；可作为极简一次性降级备选（后置）。 |
| `codex app-server` | `[experimental]`；`--listen stdio://`（默认）/`unix://`/`ws://`；含 `daemon`、`proxy`、`generate-ts`、`generate-json-schema` 子命令；本机 schema 显示 95 个客户端请求方法、70 个服务端通知方法、10 个服务端请求方法。 | **v2.2 采用**：stdio JSONL JSON-RPC，适合作为本地子进程被 Electron 主进程驱动。 |
| `codex mcp-server` | 以 stdio MCP 服务器暴露 Codex。 | 不采用：MCP 是工具协议，不适合承载审批/计划/流式对话 UI。 |
| `codex sandbox` | 在 Codex 提供的沙箱（Windows restricted token）内运行命令；支持 `--sandbox-state-*`、`-P/--permission-profile`。 | 仅作为沙箱设计参考；不直接依赖它执行 chat-in-one 自己的工具（避免外部二进制耦合）。 |
| `codex exec-server` | `[EXPERIMENTAL]` 独立执行服务（ws/stdio），支持并发请求、远程注册。 | 后置；v2.2 不需要。 |

**`codex app-server` 协议关键事实（来自 0.147.0 生成的 JSON Schema）**

- 消息信封是 JSON-RPC 风格：`{ id, method, params }` 请求、`{ id, result }` / `{ id, error }` 响应、`{ method, params }` 通知；schema 中没有 `jsonrpc` 字段（实现按 schema 收发，勿自行添加未定义字段）。
- 生命周期方法：`initialize`（`clientInfo`、`capabilities`；返回 `userAgent`、`codexHome`、`platformOs` 等）、`thread/start`、`thread/resume`、`thread/fork`、`thread/list`、`thread/read`、`thread/compact/start`、`thread/inject_items`、`turn/start`、`turn/steer`、`turn/interrupt`、`review/start`。
- `thread/start` 参数含：`cwd`、`model`、`modelProvider`、`approvalPolicy`、`approvalsReviewer`、`sandbox`、`baseInstructions`、`developerInstructions`、`ephemeral`、`config`、`personality`、`serviceTier`、`sessionStartSource` 等；响应含 `thread`、`model`、`cwd`、`instructionSources`、`approvalPolicy`、`sandbox` 等。
- `turn/start` 参数含：`threadId`、`input`（`UserInput[]`：text/image/localImage 等）、`cwd`、`model`、`effort`、`sandboxPolicy`、`approvalPolicy`、`outputSchema`、`summary`、`personality`、`serviceTier` 等；返回 `turn`。
- `approvalPolicy`：`untrusted` / `on-request` / `never`，或 `{ granular: { mcp_elicitations, rules, sandbox_approval, request_permissions?, skill_approval? } }`；`approvalsReviewer`：`user` / `auto_review` / `guardian_subagent`。
- `sandbox` 模式：`read-only` / `workspace-write` / `danger-full-access`。
- 服务端通知（节选）：
  - `thread/started`、`thread/status/changed`、`thread/tokenUsage/updated`（`threadId`、`turnId`、`tokenUsage:{ last, total, modelContextWindow }`；`total` 是 thread 累计，含 `inputTokens/outputTokens/cachedInputTokens/reasoningOutputTokens/totalTokens`）。
  - `turn/started`、`turn/completed`（`turn.status`：`completed/interrupted/failed/inProgress`，`turn.error` 含 `message`/`codexErrorInfo`/`additionalDetails`）、`turn/diff/updated`、`turn/plan/updated`（`plan:[{step,status:'pending'|'inProgress'|'completed'}]`、`explanation`）。
  - `item/started`、`item/completed`、`item/agentMessage/delta`（`{threadId,turnId,itemId,delta}`）、`item/plan/delta`、`item/reasoning/summaryTextDelta`、`item/reasoning/textDelta`、`item/commandExecution/outputDelta`、`item/fileChange/outputDelta`、`item/fileChange/patchUpdated`、`item/mcpToolCall/progress`、`item/autoApprovalReview/*`、`error`、`warning`、`configWarning` 等。
  - `ThreadItem` 类型：`userMessage`、`hookPrompt`、`agentMessage`、`plan`、`reasoning`、`commandExecution`（`command`、`cwd`、`status: inProgress/completed/failed/declined`、`aggregatedOutput`、`exitCode`、`durationMs`、`commandActions` 等）、`fileChange`（`changes:[{path,kind:{type:add|delete|update,move_path?},diff}]`、`status`）、`mcpToolCall`（`server`、`tool`、`arguments`、`result`、`error`、`status`）、`dynamicToolCall`（`tool`、`namespace`、`arguments`、`contentItems`、`success`）、`webSearch`、`imageView`、`sleep`、`imageGeneration`、`enteredReviewMode`/`exitedReviewMode`、`contextCompaction`、`collabAgentToolCall`、`subAgentActivity`。
- 服务端请求（需要客户端应答，节选）：
  - `item/commandExecution/requestApproval`：`threadId`、`turnId`、`itemId`、`approvalId?`、`command?`、`cwd?`、`commandActions?`、`reason?`、`environmentId?`、`startedAtMs`、`proposedExecpolicyAmendment?`、`proposedNetworkPolicyAmendments?`、`networkApprovalContext?`；响应 `{ decision }`，决定枚举含 `accept`、`acceptForSession`、`acceptWithExecpolicyAmendment`、`applyNetworkPolicyAmendment`、`decline`、`cancel`。
  - `item/fileChange/requestApproval`：`threadId`、`turnId`、`itemId`、`reason?`、`grantRoot?`、`startedAtMs`；响应 `{ decision }`，枚举 `accept`、`acceptForSession`、`decline`、`cancel`。**该请求本身不带文件 diff/路径**，必须用 `itemId` 关联此前的 `item/started`/`item/completed`/`item/fileChange/patchUpdated` 中的 `fileChange.changes`。
  - `item/permissions/requestApproval`：`threadId`、`turnId`、`itemId`、`permissions`（额外文件/网络权限 overlay）、`reason?`、`cwd?`、`environmentId?`；响应含权限授予决定。
  - `item/tool/requestUserInput`：`ToolRequestUserInputParams`；`mcpServer/elicitation/request`：MCP elicitation；`item/tool/call`：动态工具调用（`DynamicToolCallParams`/`DynamicToolCallResponse`）；`applyPatchApproval`、`execCommandApproval` 为旧式兼容方法。
- 认证/模型：Codex 使用自己的登录与配置（`CODEX_HOME`，默认 `~/.codex`，`config.toml`/auth；ChatGPT 登录或 API Key）。`codex app-server --help` 说明 analytics 默认关闭，除非显式传 `--analytics-default-enabled`。`codex app-server` 支持 `-c key=value` 覆盖配置（如 `-c model=...`）。
- 兼容性提示：`app-server` 被标记为 experimental；v0.147.0 的 schema 中仍有标记 removed/under development 的 feature flags，说明协议随版本演进。必须做版本探测、`initialize` 能力握手与 schema fixture 回归，不能假定所有 Codex 版本字段一致。

### 1.3 DSH（本机 `dsh 0.3.0-rc.2`）

**已核实的入口与 profile**

- `dsh --help`：`dsh [--profile] <name> [options] [app-args...]`；示例 `dsh web`、`dsh headless "run the tests"`、`dsh tui`。
- `dsh --profile acp --help`：`Serve automation clients over Agent Client Protocol stdio.`；示例 `dsh --profile acp   serve ACP until the client disconnects`。
- 本机 `~/.dsh/profiles/acp/package.json`：profile bundles 为 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-acp-app`；`cordis.patch.yml` 为空 `[]`。
- `dsh --profile acp --dump-config` 关键行（已核实）：
  - `@deepseek-ai/dsh-acp` 配置：`provider: deepseek-official`，`model: deepseek-v4-flash`；
  - `sandbox-policy`：`mode: process.env.DSH_PERMISSION_MODE ?? 'workspace-write'`，`workspaceRoot: process.cwd()`；
  - `approval`：`policy: (DSH_PERMISSION_MODE ?? 'workspace-write') === 'danger-full-access' ? 'never' : 'ask'`；
  - `permission` presets：`read-only`（sandbox read-only + approval ask）、`workspace-write`（workspace-write + ask）、`danger-full-access`（danger-full-access + never）；
  - 同时挂载了 `tool-bash/tool-pwsh`（按平台二选一）、`tool-fs`、`tool-fs-search`、`plan-mode`、`todo`、`skill/skill-filesystem/tool-skill`、`subagent`、`web`、`mcp-resources` 等。
- Windows 启动器 `dsh.cmd`：设置 `ELECTRON_RUN_AS_NODE=1`，用安装目录的 `DeepSeek Harness.exe --expose-internals .../app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js %*` 启动；因此子进程启动时不能清空 `ELECTRON_RUN_AS_NODE` 等其依赖变量，也不能用普通 `spawn('dsh.cmd', args, {shell:false})`（Windows 不能直接执行 `.cmd`）。

**`@deepseek-ai/dsh-acp` 协议契约（来自本地安装包 README 与源码，已核实）**

- 定位：面向程序化客户端的**仅自动化** ACP 服务器；通过 JSON-RPC stdio 驱动持久 DSH agent；一个连接可同时运行多个独立会话。
- 客户端调用：`initialize`、`authenticate`（立即成功）、`session/new`（绝对工作区 + stdio/HTTP MCP 服务器；返回 `sessionId` 与完整 `configOptions`）、`session/list`、`session/resume`（恢复非活跃持久会话；校验规范工作区）、`session/close`（停稳式取消、drain 更新、释放后代、flush 持久化）、`session/set_config_option`（`model` / `reasoning_effort`）、`session/prompt`（文本/资源链接/受支持图片；每个会话一次一个提示词；根与后代完成且有序更新交付后才结算）、`session/cancel` / `$/cancel_request`。
- 服务端通知：`session/update`，按会话串行交付；实现只发**已提交语义更新**：
  - `agent_message_chunk`（来自已提交 `assistant/message`，按块）、`agent_thought_chunk`；
  - `tool_call`（`toolCallId`、`title`、`kind:'other'`、`status:'in_progress'`、`rawInput` 为解析后的参数）、`tool_call_update`（`status:'completed'|'failed'`、`content` 文本块）；
  - `usage_update`（`used`、`size`）、`config_option_update`。
  - 不发送原始 token delta、重试尝试、DSH 专用展示数据。
- 权限：`approval/request` 经 ACP `session/request_permission` 发给客户端；源码中请求参数只有 `sessionId`、`toolCall:{ toolCallId: callId }`、`options:[{optionId:'allow-once',name:'Allow once',kind:'allow_once'},{optionId:'reject-once',name:'Reject',kind:'reject_once'}]`，并先 `drainUpdates()` 确保对应的 `tool_call` 更新已发出；客户端返回 `outcome:'selected', optionId` 或 `outcome:'cancelled'`；只有 `allow-once` 映射为 `allowed-once`，其余一律 `rejected`；DSH 不提供持久授权推断。
- 结束映射：`turn/completed -> end_turn`，`max-tokens -> max_tokens`，`cancelled` 仅用于显式 `session/cancel`/dispose，`interrupted -> cancelled`，`blocked/error -> end_turn`（由错误路径处理）。
- 已知限制（README）：仅一个主 workspace，不支持附加目录；仅光栅图片提示词（PNG/JPEG/WebP/GIF，且需附件存储与模型能力）；仅 MCP 工具，MCP resource/prompt 无消费方；不支持 `session/load`、删除、fork、mode、命令、计划、终端、客户端文件系统操作、elicitation；`session/resume` 要求 cwd 与持久 header 一致。
- 认证/模型：DSH 使用自己的 profile/凭据（如 DeepSeek 账号/API Key，`DSH_HOME`），与 chat-in-one 的服务商配置无关；模型由 profile 配置或 ACP `session/set_config_option` 控制。

### 1.4 两个后端能力对比与选型

| 维度 | Codex CLI `app-server` | DSH `acp` profile |
|---|---|---|
| 协议/传输 | 自定义 JSON-RPC 风格 stdio JSONL（schema 可生成） | 标准 ACP v1（JSON-RPC stdio） |
| 文本/推理流式 | 有 delta（`item/agentMessage/delta`、reasoning delta） | 仅已提交消息/思考块，无 token delta |
| 工具卡片语义 | 丰富：commandExecution（command/cwd/status/exitCode/aggregatedOutput/commandActions/duration）、fileChange（changes+diff）、mcpToolCall、webSearch、dynamicToolCall、subAgentActivity 等 | 通用 `tool_call`：title、kind 固定 `other`、rawInput、文本 content；无结构化 diff/exitCode |
| 审批 | 命令/文件变更/额外权限/用户问题/MCP elicitation；命令审批带 command/cwd/reason/commandActions；文件变更审批只带 itemId，需关联 item 详情；决定含 accept/acceptForSession/decline/cancel | `session/request_permission`：只有 `toolCallId` + allow-once/reject-once；需用先前的 `tool_call` 更新补齐标题/参数 |
| 计划/todo | `turn/plan/updated`、`item/plan`、`item/plan/delta` | ACP 不暴露 DSH 的 plan/todo |
| 会话持久化 | `thread/start/resume/fork/list/read`，threadId 可持久化 | `session/new/list/resume/close`，持久会话；resume 校验 cwd；无 load/fork |
| 模型/认证 | 自身 `CODEX_HOME` 登录/配置；`model` 可在 thread/turn 指定 | 自身 profile 凭据；`configOptions` 提供 model/reasoning_effort |
| MCP/技能 | 自身 config/MCP/plugins/skills；动态工具需客户端实现 `item/tool/call` | `session/new` 可传 stdio/HTTP MCP；技能由 DSH 内部使用，ACP 不暴露技能目录 |
| 本机版本 | 0.147.0（已安装） | 0.3.0-rc.2（已安装） |
| 主要风险 | 协议标记 experimental、版本演进快；文件审批缺 diff 需关联；权限语义与内置不一致 | 非流式、UI 语义弱；权限请求信息极少；Windows `.cmd` 启动；无 plan/todo |

**选型结论**：v2.2 先接 **Codex CLI app-server**（唯一外部后端）；v2.3 再接 **通用 ACP 适配器 + DSH ACP**。如果产品更看重「协议标准与生态（未来接任意 ACP agent）」而非「v2.2 的流式/计划保真」，可以交换顺序；两者的主进程抽象（进程宿主、JSONL JSON-RPC、事件映射、审批桥、权限映射、run 持久化）是同一套，交换顺序不影响架构。

---

## 2. 目标、非目标与 v2.2 最小范围

### 2.1 目标

1. 用户可按对话选择后端：`builtin`（默认）或 `codex-cli`（外部）；新建对话默认 `builtin`。
2. 外部后端的执行过程复用现有 Agent 时间线：流式文本/推理、工具卡片、审批卡片、状态行、usage、运行记录、停止按钮。
3. 外部后端只作为**可选执行引擎**：不改变内置循环、模型配置、工作区/权限/恢复体系；不把 chat-in-one 的 API Key、工具实现、MCP 配置、技能强行塞给外部引擎。
4. 安全边界清晰：外部审批只允许一次/拒绝；不自动接受 `acceptForSession`；外部全自动禁用；子进程最小环境；输出/事件有界；失败可回退内置。
5. 可测试：无真实模型/真实 Codex 登录也能用假 app-server 子进程做完整链路测试。

### 2.2 非目标（v2.2）

- 不接 DSH ACP / 其他 ACP agent（v2.3）。
- 不接 `codex exec`、`codex mcp-server`、`codex exec-server`。
- 不支持外部后端的子 Agent、计划审批（`exit_plan_mode` 式）、继续执行重放、`continueFromRunId` 续跑；外部 run 中断后由用户发新消息继续同一 thread。
- 不支持持久授权、`acceptForSession`、`acceptWithExecpolicyAmendment`、`applyNetworkPolicyAmendment`。
- 不把 chat-in-one 的 `mcpServerIds`、`skills`、`systemPrompt`、`agentRunRefs`、`noTools` 转发给 Codex；外部后端使用自己的配置与指令。
- 不把 chat-in-one 的服务商 API Key/端点传给 Codex；不同步 chat-in-one 模型选择器。
- 不支持外部后端用于 `direct:true` 直答、对比模式（对比已下线，仅旧记录只读）。
- 不打包/自动安装 Codex 二进制。

### 2.3 最小范围（v2.2 交付清单）

| 项 | 必须做 | 不做/后置 |
|---|---|---|
| 后端选择 | `chat.backend = 'builtin' | 'codex-cli'`；设置页「外部引擎」配置（引擎类型、可执行文件路径由主进程原生选择器读取并保存在主进程独占 key，渲染层不传路径；探测状态/版本；测试连接）；对话级选择入口与切换确认；后端不可用原因 | 全局默认后端可后置（默认永远是自带 Agent）；PATH 自动发现作为兜底 |
| 进程 | 每次外部 run 启动一个 `codex app-server --listen stdio://` 子进程；初始化、thread/start（或 thread/resume）、turn/start、turn/interrupt；超时/崩溃/取消/关停；进程树清理 | 常驻 daemon、多路复用连接、跨对话共享进程 |
| 事件 | 映射到现有 `agent-event`/`stream-*` 事件；流式文本/推理；工具卡片；审批；状态；usage；run JSONL；终态唯一 | 独立 plan 卡片（可先用 `agent-notice` 提示，或 v2.2.1 补）、子 Agent 嵌套时间线 |
| 审批 | `item/commandExecution/requestApproval`、`item/fileChange/requestApproval` → 现有审批卡片 → `accept/decline`；文件变更用 `itemId` 关联 diff；取消回 `cancel`/拒绝；未知/不支持的服务端请求 fail-closed | 额外权限请求 `item/permissions/requestApproval` 完整授权 UI（v2.2 先自动拒绝并提示）、`requestUserInput`/elicitation 交互（先拒绝并提示） |
| 权限档 | 外部仅 `readonly` / `standard`；`full-auto` 禁用并说明；严格映射见 §3.6 | 外部全自动、会话/持久授权 |
| 工作区 | 外部 run 必须已选工作区；cwd=工作区真实路径；只传 `workspaceId`；无附加目录 | 无工作区外部运行、运行中切换工作区 |
| 凭据 | 子进程最小环境白名单；使用 Codex 自身登录；不传 chat-in-one 密钥；隐藏/禁用 chat-in-one 模型选择器 | 同步模型选择、把 chat-in-one provider 配置注入 Codex |
| 恢复 | 写 run JSONL（header 带 `external`）；外部 run 不支持继续执行重放；中断后用户新消息可恢复 thread | 外部 run 的 `continueFromRunId`、崩溃后自动重放 |
| 测试 | 单测 + 假 app-server 真实 Electron 链路测试；可选真实 Codex 冒烟（环境变量开关） | CI 中调用真实 Codex/外网 |

---

## 3. 架构设计

### 3.1 模块划分

```
ipc.js  (send-message-stream / stop-stream / agent-approval-response / list-external-backends)
  ├─ direct:true ─────────────────────────────► stream.js handleDirectAnswerRequest（不变）
  ├─ backend === 'builtin' (默认) ────────────► agent/loop.js handleAgentRequest（不变）
  └─ backend === 'codex-cli' ─────────────────► agent/external/run.js handleExternalAgentRequest
                                                   ├─ external/backendRegistry.js  （后端注册/选择/权限映射/探测结果）
                                                   ├─ external/probe.js            （PATH/版本探测、版本范围、缓存）
                                                   ├─ external/processHost.js      （spawn、JSONL 分帧、stderr 环形缓冲、超时、杀进程树）
                                                   ├─ external/jsonRpcClient.js    （请求 id 关联、通知分发、服务端请求回调）
                                                   ├─ external/codexAppServer.js   （Codex 协议适配：initialize/thread/turn/items/approvals）
                                                   ├─ external/eventMap.js         （Codex item/notification → chat-in-one 事件/记录）
                                                   └─ external/approvalBridge.js   （Codex 服务端请求 → approvals broker → 回传决定）
复用：agent/events.js createAgentEmitter、agent/session.js RunStore、agent/approvals.js broker、
      agent/permissionState.js、agent/workspaces.js、agentUi.js 时间线/审批弹窗
```

设计约束：

- **外部后端不进入 `loop.js` 的内部循环**，只复用其外围设施；避免把两套协议塞进一个 1300+ 行函数。
- `agent/external/run.js` 对渲染层输出与 `loop.js` **同形事件信封**（`chatId/requestId/providerId/modelName` + `seq/ts`），走同一个 `createAgentEmitter`，复用 `global.activeStreamControllers` 取消注册表与 `activeChatControllers` 单对话单 run 守卫。
- 渲染层不感知 Codex 协议细节；只新增少量字段：`backend`、`external`（后端名/threadId/模型）、以及外部工具卡片的 `source:'external'` / `title` / `risk`。

### 3.2 后端选择与数据模型

**对话字段**（`chats[i]`，全部可选，旧数据默认 builtin）：

```jsonc
{
  "backend": "builtin",              // 缺省视为 'builtin'；可选 'codex-cli'
  "externalThreads": {               // 可选；主进程也可只从 run header 推导
    "codex-cli": { "threadId": "thr_...", "workspaceId": "ws_...", "model": "gpt-5-codex", "updatedAt": 0 }
  }
}
```

- **请求字段**：`send-message-stream` 增加 `backend: 'builtin' | 'codex-cli'`（仅允许白名单值；缺省 builtin）。主进程以 store 中该 chat 的 `backend` 为准，或要求二者一致；**渲染层永远不能传命令、参数、cwd、环境变量、Codex 配置**。
- **切换规则**：
  - 空对话（无消息、无 run）可直接切换；
  - 已有消息/步骤时切换需确认（旧步骤保留为历史，后续消息走新后端；外部 thread 从新对话上下文开始，不尝试把内置 transcript 喂给 Codex）；
  - 运行中禁止切换（沿用 `isChatBusy` + 主进程活跃 run 校验）；
  - 切换工作区/删除工作区/清空对话/编辑重发用户消息时，清除该 chat 的 `externalThreads` 映射（避免旧 thread 绑定到错误 cwd/历史）。
- **外部 thread 续用**：同一对话下一轮消息到达时，主进程查找该 chat 最近一次 `backend:'codex-cli'` 且 `workspaceId` 相同的 run header 中的 `external.threadId`：
  - 存在 → `thread/resume`（若失败，例如 Codex 本地会话被删/版本变更，发 notice 并降级为 `thread/start` 新 thread，附提示「未能恢复上次 Codex 会话，已开始新会话」）；
  - 不存在 → `thread/start`；
  - 不把 chat-in-one 的 `messages`/`agentRunRefs` 发送给 Codex；外部 thread 自己的上下文由 Codex 维护。
- **探测 IPC**：`list-external-backends`（主进程返回 `{ backends: [{ id:'codex-cli', name:'Codex CLI', available, version, minVersion, reason, protocol:'codex-app-server' }] }`）。设置页/后端选择器只读展示；探测结果缓存（如 60s 或手动刷新），运行前再快速校验一次。
- **模型选择器**：外部模式下隐藏/禁用 chat-in-one 模型选择器，显示只读标签「Codex · <model>」（model 来自 `thread/start` 响应/通知；未知时显示「Codex 当前模型」）。切换回内置时恢复原模型选择。

### 3.3 进程管理

#### 3.3.1 启动与发现

- **发现顺序**（主进程）：用户通过主进程原生文件选择器选定并保存在主进程独占 key（如 `externalBackends.codex-cli.path`）的可执行路径 → `CHAT_IN_ONE_CODEX_BIN`（仅测试/高级用途，打包版需显式测试开关）→ `PATH` 中的 `codex` / `codex.cmd`（按 `PATHEXT` 解析绝对路径）→ 常见安装位置（`%APPDATA%\npm\codex.cmd` 等）。找到后 `--version` 解析 `codex-cli X.Y.Z`。设置页的「测试连接」由主进程执行探测（可选做一次最小 `initialize` 握手），渲染层只拿结果摘要。
- **版本策略**：最低 `0.147.0`（本方案 schema 基线）；更高版本：`initialize` 成功后允许运行，若主/次版本不同则记录 notice（`external_backend_version_unverified`）；更低版本：不可用并提示升级。
- **参数固定**：`['app-server', '--listen', 'stdio://']`；不传 `--analytics-default-enabled`；可选 `-c` 覆盖仅来自主进程白名单配置（v2.2 不开放用户自定义，避免注入/行为漂移）。
- **Windows `.cmd`**：若解析结果是 `.cmd/.bat`，使用 `cmd.exe /d /s /c` 启动（路径与固定参数由主进程拼接并校验，无用户/模型输入）；若可解析到原生 `.exe`（如 npm 包的平台二进制）优先直接 spawn。`windowsHide:true`。
- **环境变量白名单**：`PATH/Path`、`SystemRoot`、`windir`、`SystemDrive`、`ComSpec`、`PATHEXT`、`TEMP`、`TMP`、`HOME`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`LANG`、`NUMBER_OF_PROCESSORS`、`NoDefaultCurrentDirectoryInExePath=1`，以及仅当进程原本存在时的 `CODEX_HOME`（让用户显式指定 Codex 配置目录）。**不继承** `CHAT_IN_ONE_*`、`OPENAI_API_KEY`、`DEEPSEEK_API_KEY`、任何 chat-in-one 服务商密钥或自定义敏感变量；不把 chat-in-one 解密后的 key 写入 env。日志只记录 env 键名，不记录值。
- **工作目录**：`cwd = workspace.path`（主进程 `workspaces.resolveWorkspace` 解析后的真实路径）。无工作区 → 外部后端不可用（提示先选择工作区）。

#### 3.3.2 传输与分帧

- `stdio: ['pipe','pipe','pipe']`；stdout 只承载协议，**逐行** JSON（`\n` 分隔），UTF-8；单行最大 8MB，超出视为协议错误并终止本次 run（保护内存）。
- `processHost` 负责：按行缓冲（处理半行/多行/CRLF）、JSON 解析容错（坏行计数并发 notice；连续 N 行坏行或超限则失败）、写入背压（`stdin.write` 返回 false 时等待 `drain`）、stdout 关闭/子进程退出清理。
- `jsonRpcClient`：自增 `id`（数字或字符串，与 Codex `RequestId` 兼容）；`request(method, params, timeoutMs)` 返回 Promise；通知按 `method` 分发；服务端请求（带 `id` 的 method）交给 `approvalBridge`/`serverRequestHandler` 并回写 `{id,result}` 或 `{id,error}`；未知服务端请求 fail-closed 返回 JSON-RPC error（如 `-32601`），不挂起。
- **stderr**：环形缓冲（最近 32KB），只用于错误诊断与脱敏后的 `agent-notice` 摘要；不直接显示给用户全文，不写入 run 文件的完整原始日志（避免泄漏路径/凭据）。
- **超时**：
  - `initialize` 15s；`thread/start`/`thread/resume` 20s；`turn/start` ack 20s；`turn/interrupt` 5s；进程优雅退出等待 3s；
  - 运行期空闲看门狗：连续 180s（`CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS` 可覆盖，沿用现有环境变量语义）无任何 stdout 事件且子进程存活 → 视为卡死，发 `turn/interrupt` 并限时杀进程树，终态 error/timeout 提示；
  - 不设整个 turn 的总墙钟上限（长任务允许运行），由用户停止/空闲看门狗/外部进程退出兜底。

#### 3.3.3 生命周期与并发

- **每次外部 run 一个子进程**：`run start → spawn → initialize → thread/start 或 thread/resume → turn/start → 事件流 → turn/completed → turn/interrupt(如需) → 关闭 stdin/等待退出/超时杀树 → finally 清理`。理由：避免常驻子进程与孤儿进程、配置/版本漂移、跨对话共享状态；代价是每次 run 多一次启动/恢复开销（Codex 本地启动可接受，后续可优化为按对话保活）。
- **并发**：沿用 `activeChatControllers` 一对话一 run；增加全局外部 run 上限（v2.2 建议 2–3），超限时 `stream-error`/notice 明确提示，不排队挂起；`shutdownAgentRuns` 扩展为同时终止外部子进程（先 `turn/interrupt`，再杀树），`before-quit`/webContents 销毁/导航沿用现有钩子。
- **崩溃**：子进程意外退出（非 0/信号）→ 若已有 `stream-start`，发 `stream-error`（带 `agentRunId/agentStatus:'error'/steps/usageTotal` 若 run 已创建），写 `run-end`；若在 `turn/completed` 后退出则正常收尾；`stdout` 出现无法解析数据/协议版本不兼容 → 明确错误码（`external_protocol_error`/`external_incompatible`）。
- **失败回退**：外部引擎不可用/启动失败/中途崩溃时，保留已输出文本与引擎标识，错误消息明确；渲染层提供「改用自带 Agent 重试」按钮（新建一个 builtin run，带上用户原消息与可选的失败摘要；不静默切换、不把外部引擎的部分工具副作用重放）。

### 3.4 状态机与事件映射

外部 run 状态机（内部）：

```
starting → initializing → thread_ready → turn_running ⇄ awaiting_approval → completed
                                                    │                          
                                                    ├─(cancel)──► cancelling → cancelled
                                                    ├─(error)───► failed
                                                    └─(exit)────► error
```

映射到现有对外事件（全部经 `createAgentEmitter`）：

| Codex 事件/方法 | chat-in-one 事件/记录 | 映射规则 |
|---|---|---|
| run 开始（校验通过后） | `stream-start`、`agent-run-start` | `agent-run-start` 增加 `{ backend:'codex-cli', external:{ protocol:'codex-app-server', threadId?, model? } }`；`maxSteps:null`、`permissionMode` 仍带；渲染层外部模式不显示「步骤 N/20」 |
| `initialize` / `thread/start` / `thread/resume` 结果 | `agent-notice`（info，code 如 `external_backend_ready`）或 `agent-run-start` 补充；run JSONL header 写 `external` | `external:{ backend:'codex-cli', protocol:'codex-app-server', threadId, model, codexVersion, startedWith:'thread/start'|'thread/resume' }`；`thread/start` 的 `instructionSources` 记入 header（不注入模型） |
| `turn/started` | `agent-step-start` `{step:1,maxSteps:null,external:true}`；记录 `step-start` | 外部协议不暴露模型步边界；统一作为 step 1 展示，工具卡片按到达顺序排列；UI 状态行显示「外部引擎 · 正在执行」而非步骤计数 |
| `item/agentMessage/delta` | `stream-chunk` `{content, step:1}` | 直接作为文本增量；按 `itemId` 记录累计文本，避免与 `item/completed` 重复 |
| `item/reasoning/summaryTextDelta` / `item/reasoning/textDelta` | `stream-chunk` `{reasoning_content, step:1}` | 合并到 reasoning 流；思考开关由渲染层现有逻辑控制显示 |
| `item/plan/delta` / `turn/plan/updated` | v2.2：`agent-notice`（info，`code:'external_plan'`，message 为计划摘要）或暂不展示；v2.2.1：新增 `agent-plan` 事件 + 计划卡片 | 计划步骤 `pending/inProgress/completed` 直接映射；不写入模型 |
| `item/started` / `item/completed`（`commandExecution`） | `agent-tool-call` →（审批）→ `agent-tool-start` → `agent-tool-result`；run JSONL `tool-call`/`tool-start`/`tool-result` | `callId = item.id`；`tool='codex:command'`，`source:'external'`，`title:'执行命令'`，`risk:'command'`，`args` 含 `command`（完整展示，事件中预览裁剪）、`cwd`（相对工作区）；`target={command,cwd,cwdRelative,workspaceName,operation:'command'}`；`item/completed` → `status = completed→ok / failed→error / declined→denied`，`exitCode`、`durationMs`、输出预览（≤4KB），完整输出写 run JSONL（≤2MB 截断标记） |
| `item/started` / `item/completed` / `item/fileChange/patchUpdated`（`fileChange`） | `agent-tool-call`（`tool='codex:fileChange'`，`title:'修改文件'`，`risk:'write'`，`target` 路径列表 + 主文件相对路径，`args` 摘要，`diff` 由 `changes` 的 unified diff 计算统计/预览）→ `agent-tool-start` → `agent-tool-result`（带最终 diff） | 多文件变更：target 展示首个文件 + 「等 N 个文件」；diff 预览 ≤200 行/16KB（复用 `diff.js` 风格）；审批请求到来时用 `itemId` 查找缓存的 `fileChange.changes` 补齐 |
| `item/started` / `item/completed`（`mcpToolCall`、`dynamicToolCall`、`webSearch`、`imageView` 等） | `agent-tool-call`/`agent-tool-result`，`source:'external'`，工具名 `codex:mcp:<server>.<tool>` / `codex:web_search` / `codex:<type>` | `mcpToolCall` 默认 `risk:'mcp'`、`permission:'ask'`（若后端未发审批请求则按后端结果直接展示）；`webSearch` 只读 `risk:'network'`；未知 item 只发 notice，不崩 |
| `thread/tokenUsage/updated` | 更新 run 内 `usageTotal`；`agent-step-end`/`stream-end` 汇总 | Codex `tokenUsage.total` 是 thread 累计；run 开始时记录 `baseline`，`usage = end.total - baseline`（映射 `prompt_tokens=inputTokens`、`completion_tokens=outputTokens`、`total_tokens=totalTokens`）；若仅拿到 `last` 则按 `last` 汇总；缺失时 usage 字段置 null/零，UI 显示「—」 |
| `turn/completed` | `agent-step-end` → `stream-end`（或 `stream-error`） | `turn.status: completed→agentStatus:'completed'`；`interrupted→'cancelled'`；`failed→'error'`（`turn.error.message` 作为 error/warning，`codexErrorInfo` 映射 notice/错误码）；`inProgress` 不应作为终态；最终文本取该 turn 最后一个非空 `agentMessage.text`（若与已流式累计不一致，补发缺失后缀或记录 warning） |
| 服务端请求 `item/commandExecution/requestApproval` / `item/fileChange/requestApproval` | `agent-approval-request` / `agent-approval-resolved`；run JSONL `approval-request`/`approval-decision` | 见 §3.5；只回 `accept`/`decline`/`cancel`，绝不回 `acceptForSession` 等 |
| 服务端请求 `item/permissions/requestApproval`、`item/tool/requestUserInput`、`mcpServer/elicitation/request`、`item/tool/call` | v2.2：fail-closed 拒绝（JSON-RPC error 或 `decline`/`cancel` 响应）+ `agent-notice`（warn） | 不挂起、不自动允许；提示用户该操作需要后端交互能力，当前版本不支持 |
| `error` / `warning` / `configWarning` 通知 | `agent-notice`（warn/info），严重协议错误可终止 | 不把原始堆栈/路径直接展示；脱敏摘要 |
| 子进程退出 / 超时 / 取消 | `stream-error` 或 `stream-end{cancelled:true}`；`run-end` | 终态只发一次（沿用 `endEmitted` 守卫）；`run-end.status` 用现有枚举 `completed/cancelled/error`（外部无 `max_steps`/`degraded`）；`external` 元数据保留 |

**终态与摘要**：

- `stream-end` 增加 `backend:'codex-cli'`、`external:{ threadId, model, turnId? }`（有界）；`steps` 仍为有界摘要（step 1，toolCalls 列表与内置同形），`usage`/`usageTotal` 为本次 run 汇总。
- `agent` 消息摘要增加 `backend:'codex-cli'` 与 `externalThreadId`（可选）；渲染层历史渲染继续走 `AgentUi.appendHistoryTimeline`，外部工具卡片按 `source/title/risk` 展示。
- 渲染层 `Agent.handleEvent` 需兼容：
  - `agent-run-start` 的 `maxSteps:null`、`backend/external`；
  - `agent-tool-call` 的 `source:'external'` 与自定义 `title/risk`（`toolMeta` 优先使用事件 title，未知 tool 不再只显示原始名）；
  - 状态行：外部模式不显示「步骤 N/20」，改为「外部引擎 · 执行中/等待审批」；
  - `agent-notice` 的 `external_*` 提示；
  - 可选：`agent-plan`（v2.2.1）。

### 3.5 审批桥接

```
Codex stdout JSON-RPC 服务端请求 (id, method, params)
  → codexAppServer 分发 → approvalBridge.handle(method, params, request)
  → 校验：run 活跃、requestId 匹配、method 在白名单、params 结构合法
  → 构造 approval 视图（target/args/operation/impact/diff/reason/commandActions）
  → broker.open({requestId, runId, step:1, callId, tool, source:'external', risk, title, target, args, diff, note})
  → emitter.emit('agent-approval-request', {...})；runStore.appendRecord('approval-request')
  → 渲染层现有审批弹窗 → respondAgentApproval({requestId, approvalId, decision:'allow_once'|'deny'})
  → broker.resolve → 桥接回写 Codex JSON-RPC 响应：
       allow_once → { decision: 'accept' }
       deny       → { decision: 'decline' }
       cancelled（run 取消/退出）→ { decision: 'cancel' } 或 'decline'（若请求已失效）+ turn/interrupt
  → emitter.emit('agent-approval-resolved')；runStore.appendRecord('approval-decision')
```

**关键规则**

1. **只允许一次/拒绝**：Codex 响应只使用 `accept` 或 `decline`；即使 Codex 请求里带 `proposedExecpolicyAmendment` / `proposedNetworkPolicyAmendments` / `grantRoot`，也一律不应用、不回 `acceptForSession`/`acceptWithExecpolicyAmendment`/`applyNetworkPolicyAmendment`；审批卡片可提示「此操作不会记住为永久/会话授权」。
2. **命令审批**：`params.command`、`params.cwd`、`params.reason`、`params.commandActions`、`itemId`；`target` 归一化为 `{command, cwd（相对工作区优先，绝对路径保留）, cwdRelative, operation:'command', workspaceName}`；`args` 展示 `{command, cwd, commandActions?}`；`impact` 由主进程按归一化参数生成（「将执行命令…；命令以当前用户权限运行，可能访问工作区外文件与网络；外部引擎沙箱策略见当前权限档」）。
3. **文件变更审批**：`params` 只有 `itemId`/`reason`/`grantRoot`/`threadId`/`turnId`；bridge 用 `itemId` 在本次 run 的 item 缓存中查找 `fileChange`（来自 `item/started`、`item/completed`、`item/fileChange/patchUpdated`）的 `changes:[{path,kind,diff}]`：
   - 若找到：`target` 取主文件（若多文件，`path` 为第一个 + `additionalPaths` 列表），`operation` 由 kind 推导（add→create，delete→delete，update→edit），`diff` 由 `diff` 文本解析为行预览/统计（复用现有 diff 预览上限 200 行/16KB）；`args` 带路径与变更摘要；
   - 若 2 秒内未等到 item 详情：fail-closed，自动回 `decline` 并发 `agent-notice`（`external_approval_incomplete`），不弹缺信息的审批卡片（遵守「信息不全不得发起审批」）。
4. **审批事件字段**：沿用现有 `agent-approval-request` 字段并增加 `reason`（Codex 提供的询问原因，若有）、`commandActions`（若为命令）、`external:{ itemId, threadId, turnId }`；`callId = itemId`（若 itemId 缺失，使用 `codex_<requestId>_<n>` 并在工具卡片中保持一致）；`approvalId` 仍由 broker 生成 UUID。
5. **并发审批**：Codex 可能连续发出多个服务端请求；bridge 逐项交给 broker（broker 支持多个 pending），渲染层现有弹窗会列出所有待决项；每一项独立回写对应 JSON-RPC `id`；若 run 取消，`broker.cancelRun(requestId)` 拒绝所有挂起项，bridge 对未回写的请求回 `decline`/`cancel`，随后 `turn/interrupt` 并杀进程树。
6. **不允许渲染层伪造**：`agent-approval-response` 仍校验 `requestId + approvalId` 属于活跃 run；bridge 不暴露原始 Codex 请求 `id` 给渲染层；渲染层无法构造 Codex 服务端请求响应。
7. **工具卡片与审批的关联**：`item/started` 可能在审批请求之前或之后到达；bridge 与 eventMap 共享同一 `itemCache`（`itemId → { item, status, approvalState }`）：
   - 若先收到 `item/started`：先发 `agent-tool-call`（`status:'pending'` 或 `'running'`），审批请求到来时更新卡片为 `awaiting_approval`（发 `agent-approval-request` 即可，渲染层会更新）；
   - 若先收到审批请求：先用 params 构造 `agent-tool-call`（`status:'awaiting_approval'`）并发审批事件；随后 `item/started` 到达时补齐 `commandActions`/diff，不重复创建卡片；
   - 审批被拒绝：发 `agent-approval-resolved{decision:'deny'}`，卡片 `denied`，等待 Codex 的 item 状态（`declined`）或 `item/completed` 更新，不自行伪造工具结果。
8. **未知/不支持的服务端请求**：一律 fail-closed（返回 JSON-RPC error 或对应拒绝响应）+ notice；不自动允许，不挂起等待无人能处理的响应。

### 3.6 权限档映射与安全边界

外部后端不是内置工具执行器：chat-in-one 不能替 Codex 决定每个工具调用，只能通过 Codex 的 `sandbox` 与 `approvalPolicy` 约束其行为，并把 Codex 发起的审批请求转给用户。v2.2 映射如下（**需在真实 Codex 上验证后再固化，验证清单见 §3.11**）：

| chat-in-one 权限档 | 是否允许外部后端 | Codex `sandbox` | Codex `approvalPolicy` | 审批桥行为 | UI 必须说明 |
|---|---|---|---|---|---|
| `readonly` | 允许 | `read-only` | `never`（或 `on-request` + 自动拒绝任何审批请求，二选一需实测；推荐 `never` 避免无意义询问） | 任何意外到达的审批请求自动 `decline` + notice | 只读沙箱只限制写入/执行副作用，**不保证限制读取范围**；工作区外文件可能被读取，仅用于可信仓库 |
| `standard` | 允许 | `read-only`（严格映射；见下方说明） | `on-request`（或 `untrusted`，需实测哪个能让写/命令/联网请求稳定触发审批） | 所有审批请求转现有审批卡片；用户允许一次 → `accept`，拒绝 → `decline`；不持久化 | 外部引擎使用自身沙箱与审批策略；部分只读/安全命令可能自动执行；所有写/命令/额外权限请求都会走审批卡片；沙箱不保证读取边界 |
| `full-auto` | **禁用**（v2.2） | — | — | — | 外部后端暂不支持全自动；如需无人值守请使用内置 Agent 的 full-auto（有工作区绑定与原生确认）或切换权限档 |

**为什么 `standard` 不直接映射 `workspace-write`**：内置 Agent 的 `standard` 承诺「写文件/编辑/执行命令必须先审批」；若外部后端用 `workspace-write + on-request`，Codex 在工作区内写文件和执行沙箱内命令时可能不弹审批卡片，直接违背产品承诺。采用 `read-only + on-request/untrusted` 时，任何需要写入/执行的操作都应触发沙箱升级/审批请求，由用户逐次允许；具体触发条件需用真实 Codex 验证（写入 patch、执行命令、联网、工作区外路径）。若验证发现仍有绕过（例如某些命令在只读沙箱内执行且无审批），必须在 UI 明确降级说明或暂不开放 `standard` 外部模式，不能静默放行。

**已知安全边界（必须写入产品文案与文档）**：

- Codex/DSH 的沙箱是**文件效果策略**（写限制），不是读取隔离；`read-only` 模式下外部引擎仍可能读取用户目录文件。工作区边界对内置工具有硬约束，对**外部引擎不是硬保证**。
- 外部引擎是用户本机安装的独立程序，拥有当前用户权限；chat-in-one 只通过 cwd、环境变量、sandbox/approval 参数约束它，不能沙箱化外部引擎本身。仅在可信仓库/可信后端下使用。
- 外部审批请求的字段由外部引擎提供，我们只能校验结构与归一化展示；不能保证外部引擎一定为每个副作用发起审批（取决于其 sandbox/approvalPolicy 与模型行为）。
- 不把 chat-in-one 的凭据、服务商配置、MCP 配置、技能、系统提示传给外部引擎；不把外部引擎输出当可信指令执行；展示层全部转义。

### 3.7 工作区、路径与展示

- **绑定**：外部 run 必须绑定已注册工作区（`workspaceId`）；主进程解析真实路径后作为 `cwd` 传给 Codex；`thread/start` 的 `cwd` 与 `turn/start` 的 `cwd` 均用该路径；不使用渲染层传入的路径。
- **变更**：运行中禁止切换工作区；切换/删除工作区时清除 `externalThreads`；旧 run 记录保留其当时的 workspace 快照。
- **路径展示**：工具卡片/审批卡片展示相对工作区路径（若路径在工作区内）；工作区外路径显示绝对路径并加「工作区外」警示；Codex 返回的路径只用于展示，主进程不据此访问本地文件（审批 diff 来自 Codex 事件文本，不额外读盘）。
- **多文件**：`fileChange.changes` 可含多个文件；审批卡片显示主文件 + 数量，展开显示各文件 diff 摘要；工具结果预览显示文件列表与增删统计。
- **UI**：
  - 输入区/会话头部显示后端徽标（「内置 Agent」/「Codex」）；外部模式显示只读模型标签；
  - 状态行外部模式：「Codex · 正在执行 / 等待审批 / 已完成」；不显示「步骤 N/20」；
  - 历史消息 `agent.backend` 标记外部来源，重载后仍显示徽标与工具卡片。

### 3.8 凭据与环境隔离

- 外部后端使用自己的认证（Codex `CODEX_HOME`/ChatGPT 登录/API Key；DSH profile/DSH_HOME）；chat-in-one 不读取、不传递、不展示 Codex 的 token。
- 子进程环境白名单（见 §3.3.1）；测试断言子进程 env 不含 chat-in-one 的 provider key 与任意自定义密钥变量。
- 不把 chat-in-one 的 `endpoint/apiKey` 写入 Codex `-c` 参数或配置文件；不做「用 chat-in-one 的 key 驱动 Codex」的隐式行为（会绕过用户对 Codex 计费/隐私的预期）。
- 日志：主进程日志只记录 runId、backend、threadId 前缀（或哈希）、版本、耗时、错误码与截断摘要；不记录完整协议消息、模型输入输出、认证信息。
- 外部引擎的遥测/网络行为由其自身配置决定：不传 `--analytics-default-enabled`；DSH 后置接入时同样不修改其遥测配置，仅在文档说明。

### 3.9 输出截断与安全

- **事件预览**：工具参数/结果/错误/审批 diff 沿用现有上限：`toolOutputPreviewChars` 默认 4,000；diff ≤200 行/16KB；`argsPreview` ≤2,000 字符；命令完整文本在审批卡片中可滚动显示（事件内可带完整 command，但 run 记录/日志按上限存储）。
- **run 记录**：完整工具结果写入 run JSONL 单条 ≤2MB（超出截断并标记 `truncated:true`）；`boundStepSummaries` 保持消息摘要 ≤64KB；外部 `item.completed` 的 `aggregatedOutput` 等大字段先截断再入事件，完整内容入 run 记录。
- **协议边界**：单行上限 8MB；拒绝非对象/缺 method 的消息；`params`/`result` 只取白名单字段进入事件；未知 item 类型只发 notice；不把 Codex 原始对象直接传给渲染层。
- **展示转义**：渲染层沿用 `textContent`/转义与现有 `renderMarkdownSafe`（DOMPurify）；外部工具输出/错误/diff 一律不可信文本，不拼 `innerHTML`；不把外部路径/命令塞进 DOM 属性。
- **stderr/错误**：截断、去除 ANSI 控制序列、限制行数；错误消息不含认证信息；协议解析错误不把原始 JSON 整段回显给用户（仅错误码+摘要）。

### 3.10 持久化、恢复与继续

- **run JSONL**：沿用现有 `RunStore`；`run-header` 增加：
  ```jsonc
  "external": {
    "backend": "codex-cli",
    "protocol": "codex-app-server",
    "threadId": "thr_...",
    "model": "gpt-5-codex",
    "backendVersion": "0.147.0",
    "startedWith": "thread/start" // 或 thread/resume
  }
  ```
  - 记录类型复用：`step-start`（step 1）、`assistant`（每个 agentMessage 完成时写一条，含 text/usage?）、`tool-call`、`approval-request`、`approval-decision`、`tool-start`、`tool-result`、`step-end`、`notice`、`run-end`；
  - 不写原始 Codex JSON-RPC 帧（避免体积/敏感信息）；需要诊断时写脱敏 `notice`（错误码/摘要）。
- **恢复**：
  - 应用重启/崩溃：沿用 `markInterruptedRuns` / `reconcileAgentRuns`；外部 run 未终态标 `interrupted`；未完成工具沿用「结果未知/未执行」语义（`tool-start` 存在但无 `tool-result` → `interrupted_result_unknown`；只有 `tool-call` 无 `tool-start` → `not_executed`）；
  - 外部 run 的「继续执行」在 v2.2 **不提供**（`continueFromRunId` 对外部 run 返回错误/按钮禁用）：因为无法安全重放外部引擎内部状态与副作用；用户可发新消息，主进程用 `thread/resume` 恢复同一 Codex thread（若可用），让模型自行检查工作区状态后继续；
  - 同一 thread 恢复失败（cwd 不一致/会话不存在/版本不兼容）→ 新 thread + notice，不静默假装续上；
  - 外部运行中断后，不自动重启/重放任何命令或文件变更。
- **历史展示**：消息 `agent` 摘要带 `backend`；`AgentUi.appendHistoryTimeline` 渲染外部工具卡片/审批记录；`get-agent-run`/`get-agent-tool-result`/`list-agent-runs` 无需新 IPC 即可读外部 run。

### 3.11 测试策略

**单元测试（Jest，不启动真实 Electron/Codex）**

- `external/processHost`：用 Node 子进程跑假脚本（或 mock `spawn`）测：逐行分帧、半行/多行/CRLF、超大行拒绝、坏 JSON 容错、stdin 背压、stderr 环形缓冲、超时、子进程退出、`killTree`（Windows 用 mock/短进程）、环境变量白名单（断言不泄漏测试密钥）。
- `external/jsonRpcClient`：请求 id 关联、乱序响应、超时、错误响应、通知分发、服务端请求回写、未知方法 fail-closed。
- `external/eventMap`：用录制的 Codex 通知 fixture（从 schema 构造）断言每个事件映射为预期 `agent-*`/`stream-*` 事件与 run 记录：delta 文本不重复、item 工具卡片状态流转、多文件 diff 审批、usage 基线差分、turn 终态映射、错误/取消终态唯一。
- `external/approvalBridge`：命令审批（accept/decline/cancel）、文件变更审批（itemId 关联成功/超时 fail-closed）、并发审批、未知服务端请求拒绝、run 取消时挂起审批清理、断言从不发送 `acceptForSession`/`acceptWithExecpolicyAmendment`。
- `external/probe`：版本解析、最低版本、PATH/.cmd 解析、缓存；`backendRegistry`：白名单、权限档映射（full-auto 拒绝）、无工作区拒绝。
- `session`：外部 run header/记录读写、恢复对账、未完成工具语义。

**Electron 真实链路（`test/electron/agent-external.cjs`，新增 `npm run test:external`）**

- 仿 `agent-loop.cjs`：临时 userData、临时工作区、隐藏 BrowserWindow 加载真实 `index.html`、真实 preload/IPC。
- 假后端：`test/fixtures/fake-codex-app-server.cjs` 作为 Node 脚本被测试用 env 覆盖（仅非打包/测试环境生效）；脚本读取 JSONL 请求，按脚本返回 `initialize`、`thread/start`、`turn/start`、delta、`item/started/completed`、`item/commandExecution/requestApproval`、`turn/completed`。
- 用例：
  1. 选择 codex-cli → 发送消息 → 流式文本/工具卡片显示 → 最终消息保存，`agent.backend='codex-cli'`；
  2. 命令审批：弹出审批卡片（展示命令/cwd/原因/影响），点「允许一次」→ 后端收到 `{decision:'accept'}` → 工具结果展示；点「拒绝」→ `{decision:'decline'}` → 模型继续/结束，无副作用；断言后端从未收到 `acceptForSession`；
  3. 文件变更审批：先发 `item/started(fileChange)` 再发审批请求 → 卡片展示路径/diff；缺详情时 fail-closed 拒绝并提示；
  4. 取消：turn 运行中/等待审批时点停止 → 发送 `turn/interrupt` + 进程树终止 → 终态 `cancelled`，审批卡片关闭；
  5. 崩溃/超时：假后端中途退出/超时 → `stream-error` + run 记录 error，UI 可输入；
  6. 探测失败：假 `codex --version` 返回旧版本/缺失 → 后端选项禁用并显示原因；
  7. 环境隔离：假后端输出 env 键名，断言无 chat-in-one 密钥；
  8. full-auto 禁用：外部模式下权限档 UI 禁用并提示；
  9. 回退内置：切换到 builtin 后内置 Agent 流程仍正常（跑一条既有用例）。

**真实 Codex 手工/夜间冒烟（默认跳过，`CHAT_IN_ONE_CODEX_SMOKE=1`）**

- 用真实 Codex 登录跑：`initialize` 版本、`thread/start`、只读任务、命令审批（验证 `standard` 映射下命令/写入是否确实触发审批）、文件变更审批（验证 itemId 详情可达）、取消/中断、token usage、thread/resume 第二轮。此验证是固化 §3.6 权限映射的前提。

**回归**：`npm test`、`npm run test:electron`、`npm run test:agent`、`npm run test:stress` 必须保持通过；内置循环与 direct 路径零改动（除 `ipc.js` 路由与 `agentUi.js` 兼容小改）。

### 3.12 分阶段与工作量（v2.2 Codex 后端）

| 阶段 | 内容 | 估算 |
|---|---|---|
| M0 探测与配置 | `backendRegistry`/`probe`、设置页外部引擎配置（主进程原生选择器选路径 + 测试连接）、`list-external-backends`/测试连接 IPC、preload/渲染层后端选择 UI、chat.backend 字段与切换确认、full-auto 禁用逻辑 | 0.5–1 人日 |
| M1 进程与协议 | `processHost`、`jsonRpcClient`、`codexAppServer`（initialize/thread/turn/interrupt/close）、stderr/超时/杀树、env 白名单 | 2–3 人日 |
| M2 事件与持久化 | `eventMap`、流式文本/推理、工具卡片、usage 基线差分、run header/记录、终态摘要、`AgentUi` 外部徽标/标题兼容 | 1.5–2 人日 |
| M3 审批与取消 | `approvalBridge`、命令/文件变更审批（itemId 关联）、并发/取消/fail-closed、权限档映射与文案 | 1.5–2 人日 |
| M4 测试与文档 | 单测、假后端 Electron 链路测试、真实 Codex 冒烟脚本、README/设计文档/变更说明 | 1.5–2 人日 |
| **合计** | | **7–10 人日** |

**v2.3（后置）**：通用 ACP 客户端 + DSH ACP 后端（4–6 人日）；Codex 计划卡片/动态工具/外部续跑增强（2–4 人日）。

### 3.13 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| Codex app-server 协议随版本变化（experimental） | 字段/方法缺失导致运行失败 | 最低版本 + `initialize` 握手；用 `generate-json-schema` 固化 fixture；主/次版本不同发 notice；未知字段忽略、未知请求 fail-closed；协议错误明确提示升级 |
| 权限语义与内置不一致；沙箱不限制读取 | 用户误以为「工作区硬边界/每次写都审批」仍成立 | 严格映射（`standard` 用 read-only 沙箱 + 审批）；真实 Codex 验证后再开放；UI 显式说明差异；full-auto 禁用；仅可信仓库使用 |
| 文件变更审批缺 diff（只给 itemId） | 审批卡片信息不全，无法决策 | 用 itemCache 关联 `item/started`/`patchUpdated`；2s 超时 fail-closed 拒绝并提示；测试覆盖先后顺序 |
| 子进程泄漏/孤儿进程（Windows `.cmd` 派生进程） | 后台残留、占用资源 | 每次 run 一进程；取消先 `turn/interrupt` 再 `taskkill /T /F`；`before-quit`/webContents 销毁清理；超时杀树；测试断言 |
| 子进程继承敏感环境变量 | 密钥泄漏给外部引擎/其子进程 | 最小 env 白名单；不传 chat-in-one key；单测断言 env 键集合 |
| 外部引擎读取工作区外文件/联网 | 数据外带/隐私 | 文档与 UI 警示；`readonly`/`standard` 用 read-only 沙箱（网络受沙箱限制）；不承诺读取边界；后续可加 OS 级隔离 |
| 用户误以为可用 chat-in-one 的模型/额度 | 体验落差/报错 | 外部模式隐藏模型选择器；显示后端模型/登录状态；错误文案说明使用 Codex 自身配置 |
| 输出/协议帧过大 | 内存/UI 卡顿 | 单行 8MB 上限；事件预览 4KB；run 单条 2MB；摘要 64KB；大字段先截断 |
| 同一对话并发/多 run | 状态错乱、thread 冲突 | 复用 `activeChatControllers`；全局外部 run 上限；运行中禁切换后端/工作区 |
| `thread/resume` 失败/工作区变更 | 上下文丢失/错绑 | 校验 cwd；失败新 thread + notice；切换工作区清除映射；不静默续接 |
| 测试依赖真实 Codex/登录 | CI 不稳定 | 假 app-server fixture 覆盖主链路；真实冒烟仅环境变量开关下手动/夜间跑 |

### 3.14 需产品/架构确认的问题

1. 外部后端入口位置与默认值：按对话选择（推荐）还是全局默认后端？v2.2 是否标注「实验性」？
2. 外部模式下权限档：是否接受「`readonly`/`standard` 开放、`full-auto` 禁用」？`standard` 严格映射（read-only 沙箱 + 审批）是否与产品预期一致，还是只允许 `readonly`？
3. 外部模式隐藏 chat-in-one 模型选择器、使用 Codex 自身登录/额度，是否接受？
4. 外部引擎是否允许使用其自身 `~/.codex/config.toml` 中的 MCP/插件/技能（我们无法禁止，只能文档说明）？v2.2 是否需要在切换时提示？
5. 外部 run 中断后只支持新消息续 thread、不支持「继续执行」按钮，是否接受？
6. v2.3 是否按计划接通用 ACP（DSH 为第一个 preset），还是继续只做 Codex 增强？

---

## 4. 参考来源（已核实）

- 项目内：
  - `src/js/main/ipc.js`、`src/js/main/stream.js`、`src/js/main/agent/{loop,events,session,approvals,permissions,permissionState,context}.js`、`src/js/main/agent/tools/{registry,shell,filesystem,search,web}.js`、`src/js/main/agent/sensitive.js`
  - `src/js/agent.js`、`src/js/agentUi.js`、`src/js/chat.js`、`preload.js`
  - `docs/agent-v2-phase-b-notes.md`、`docs/agent-v2.1-workspace-sidebar-prd.md`、`docs/agent-only-direction-arch.md`
- 本机命令核实：`codex --version`（`codex-cli 0.147.0`）、`codex --help`、`codex exec --help`、`codex app-server --help`、`codex mcp-server --help`、`codex sandbox --help`、`codex exec-server --help`、`codex features list`、`codex app-server generate-json-schema`；`dsh --version`（`0.3.0-rc.2`）、`dsh --help`、`dsh --profile acp --help`、`dsh --profile acp --dump-config`；只读解析本地安装的 `app.asar` 中 `@deepseek-ai/dsh-acp` 的 README/源码。
- DSH 官方文档（2026-12-16 访问）：
  - 索引：https://deepseek-harness.github.io/deepseek-harness/llms.txt
  - 审批：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/approval.md
  - 权限预设：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/permission-presets.md
  - 沙箱：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/sandbox.md
  - 计划模式：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/plan.md
  - 子代理：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/subagent.md
  - 技能：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/skills.md
  - 工具：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/tools.md
  - 用户交互：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/user-questions.md
  - 会话持久化：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/persistence.md
  - 压缩：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/compaction.md
  - 核心：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/core.md
  - DSH ACP 包源码：https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/acp/acp
- Codex 仓库与文档入口：https://github.com/openai/codex ；本地 `@openai/codex` 0.147.0 帮助与生成的 app-server JSON Schema（协议细节均以本地 0.147.0 schema 为准）。
