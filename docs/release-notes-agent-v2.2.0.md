# chat-in-one v2.2.0 发布说明

发布日期：2026-12-19 · 适用平台：Windows 10/11 x64 · 版本：v2.2.0

v2.2.0 的主题是「可选外部 Agent 后端 + 体验补课」：对话级可选 Codex CLI 外部引擎（L2 结构化事件 + 审批桥）、内置 Agent 的 todo 只读清单、审批交互打磨、命令沙箱最小加固。外部引擎为**实验性**能力，默认仍是自带 Agent，当前仅开放只读权限档。

## 更新内容

### 1. 可选外部 Agent 后端（Codex CLI，L2，实验性）

- **对话级引擎选择，默认自带 Agent**：`chat.backend` 缺省 `builtin`；新建对话永远是自带 Agent，没有全局默认开关。对话头部显示当前引擎徽标（「自带 Agent」/「Codex」），点击可切换；未配置外部引擎时入口为禁用态并引导去设置页。
- **切换规则**：空对话直接切换；有消息/步骤时二次确认（历史步骤保留可见，新消息由 Codex 执行，Codex 不继承本对话之前的上下文、从新会话开始）；运行中禁止切换；切回自带 Agent 立即生效。
- **工作区即 cwd**：外部 run 必须绑定已注册工作区，主进程解析真实路径作为子进程 `cwd` 与 `thread/start`/`turn/start` 的 `cwd`；渲染层不传路径。无工作区的旧对话引擎入口禁用并提示先选工作区；运行中禁止切换/移除工作区；切换/移除工作区清除该对话的外部 thread 映射。
- **L2 结构化事件**：`turn/started`、`item/agentMessage/delta`、reasoning delta、`item/started`/`item/completed`（命令/文件变更/MCP/搜索/动态工具）映射到现有时间线与 run 记录（步骤、工具卡片、输出预览、退出码、diff、usage 差分）；未知 item/通知只发 notice 不崩溃；`turn/plan/updated` 仅提示不渲染计划面板；裸补丁 diff 文本按 kind 统计新增/删除；同一 callId 的重复终态结果只发一次。
- **审批桥（`approvalBridge`）**：Codex 的 `item/commandExecution/requestApproval` / `item/fileChange/requestApproval` 透传到现有 `#agent-approval-modal`，决定仍只有「允许一次 / 拒绝」，回写 Codex 只回 `accept`/`decline`/`cancel`，无会话级/永久授权；不支持的服务端请求（权限、用户输入、elicitation 等）fail-closed（JSON-RPC `-32601` + notice），不挂起；文件变更详情 2 秒内拿不到则不弹卡、自动拒绝并提示；只读档下意外到达的审批请求自动拒绝并提示；所有终态统一取消挂起审批。
- **失败与回退**：外部引擎不可用/进程崩溃/协议错误等不会静默切回自带 Agent；显示错误与回退条，用户可手动「改用自带 Agent 重试」（不自动重发）。外部 run 不支持恢复横幅/「继续执行」（`continueFromRunId` 返回 `external_continue_unsupported`）。
- **不继承凭据与配置**：外部子进程使用最小环境变量白名单，不继承 chat-in-one 的 API Key、MCP 配置、技能与 system prompt；不自动下载/安装/升级外部引擎。
- **安全评审与验收**：M1 安全复评 Go（0 阻断）、M2 安全评审 Go（0 阻断，5 应修在 M3 修复）、M3 安全评审 Go（0 阻断，2 项低危应修已修）；M1/M2/M3 独立验收通过；M1/M2/M3 遗留项与 UI 走查 6 个缺陷已修。

### 2. 权限档与「外部引擎仅只读、standard 不开放」的诚实说明

- **外部引擎当前只开放「只读」**：`permissionModes: ['readonly']`。请求 `standard` 会被降为 `readonly` 并发 `external_mode_downgraded` notice；请求 `full-auto` 会被降为 `readonly` 并发 `external_full_auto_unsupported` notice。UI 中外部对话的「标准」「全自动」置灰并标「待验证」。
- **为什么不开放 standard**：真实 Codex 0.147.0 冒烟（`docs/agent-v2.2-standard-smoke-report.md`）发现，用户真实的 Codex 配置 `[windows] sandbox = "elevated"` 下，普通写命令被沙箱直接拒绝且不发 `item/commandExecution/requestApproval`、普通联网命令也不发审批请求；只有临时去掉该配置时写命令才弹审批。行为依赖用户 Codex 配置，chat-in-one 无法保证「写与命令必弹卡、联网需确认」的一致语义，未达 PRD §2.3 的开放门槛。
- **冒烟证据的范围**：真实 Codex 进程、JSONL 协议、`initialize`/`thread/start`/`thread/resume`/`turn/start`/`turn/interrupt`、文本流、取消、崩溃、审批请求字段均已跑通；但中转站返回 403（无额度），**模型输出由本机 Responses 桩产生，真实模型质量与真实模型自发提权行为未验证**。M2 审批桥通过单测与假引擎 E2E 验证，真实 Codex 上命令/文件变更审批的 allow/deny/取消在 standard 冒烟中已验证，但 standard 仍不开放。
- **外部引擎沙箱边界**：外部引擎的沙箱是其自身的文件写入策略，**不是读取隔离**；工作区边界对内置工具是硬约束，对外部引擎不是硬保证（UI 与切换确认中明示）。外部引擎模式下隐藏 MCP 选择器、禁用「标准」「全自动」权限档。

### 3. todo 只读步骤清单（内置 Agent）

- 新增内置工具 `todo_write`（`permission:'auto'`、`mutating:false`、`risk:'read'`）：模型可维护 1–12 条 todo（`pending`/`in_progress`/`completed`，每项 ≤200 字，最多 1 条 `in_progress`，`explanation` ≤500 字；非法输入返回 `invalid_arguments` 不抛异常）。
- 时间线渲染为可折叠清单（完成项划线），同 run 内实时更新，最终状态随消息落盘、重载可还原；超过 8 条默认折叠。
- **纯展示**：不新增控制流、不阻塞执行、不触发审批、不改变步骤上限/权限/工具调度，不替代审批；只属于自带 Agent，外部引擎 run 不提供该工具。
- `AGENTS.md` 系统指引加一句提示：复杂任务可维护 3–8 条 todo 帮助用户了解进度。

### 4. 审批交互打磨

- **模型「为什么询问」**：内置 ask 工具 schema 增加可选 `purpose`（≤120 字），审批卡显示「为什么需要这一步：…」；模型没给时用现有派生文案并标注「（根据工具与目标推断）」。
- **命令动作摘要**：审批卡与工具卡对命令增加动作标签（读取/搜索/构建/测试/写入/网络等，纯展示；`2>&1` 等 fd 复制不再压掉同段写入重定向的识别）。
- **拒绝附理由**：`deny` 可带 `feedback`（≤500 字，清洗控制字符/换行/双向控制符），进入工具错误消息供模型调整，并写入审批记录（`feedbackPreview` ≤200）；决定类型仍只有「允许一次 / 拒绝」。
- **「每次都会单独询问」提示**：审批卡固定说明不会记住为会话或永久授权、操作无法自动撤销；拒绝/失败后重试会提示「Agent 正在换方案（第 N 次尝试）」；历史消息的「收起全部」同时收起 todo 面板。
- **外部引擎审批差异提示**：外部审批卡显示引擎徽标（Codex）与差异说明「仅本次有效；其沙箱策略与自带 Agent 不同，部分操作可能不弹卡；不保证读取范围」；工作区外路径的「预期影响」明确写「工作区外」。
- 修复 M2 遗留（M2-S1..S5、D1..D4）：审批卡字段清洗与限长、工作区外显式标注、终态统一取消挂起审批、空 requestId 不全局取消、审批桥 run 活跃校验、item 类型门控、未知通知 notice、usage 绝对基线、无用量也显示「— tokens」。

### 5. 命令沙箱最小加固（W109）

- **风险标注（启发式，不是沙箱）**：新增纯函数 `classifyCommandRisk(command)` 对五类危险命令做风险提示并写入审批卡 `riskTags` 与 `impact`：递归删除（`recursive_delete`）、下载并执行（`download_and_execute`）、修改系统（`system_modify`）、凭据路径（`credential_path`）、网络工具（`network_tool`）。命中**不拦截**，未命中**不代表安全**；仅展示，不改变执行/权限。
- 审批卡命令区新增「超时」字段（`data-field="timeout"`）与风险提示行；`AGENT_GUIDANCE` 补充「run_command 以当前用户权限运行，不是沙箱：可访问工作区外文件与网络」；`FULL_AUTO_CONFIRMATION_FACTS` 原文保留并新增静态门禁（全仓不得出现全自动/沙箱保护类正面表述）。
- **运行记录显式声明非沙箱**：run header、索引、摘要、`agent-run-start`、`stream-end`、`permission-mode` 记录恒写 `sandboxMode:'none'`、`enforcement:'none'`；旧记录缺字段归一为 `none`（不回填 full/true）。
- 不改变现有边界与不变量：`executeCommand` 的 spawn/timeout/取消/进程树/输出截断不变；`resolveInside`/`revalidateInside` 不变；`run_command` 仍 `permission:'ask'`；只读强校验保持；环境变量最小白名单保持。
- **明确不做（v2.2 范围外）**：不实现 OS 级沙箱（Windows 受限令牌/ACL 等留给 v2.3+）；不新增 `sandbox_denied`/`runner_error`/`SANDBOX_UNAVAILABLE` 错误码。

### 6. UI 修复与 Gitee / 更新通道

- **UI 走查修复（6 项）**：todo 面板/审批徽标/动作标签引用未定义 CSS 变量导致边框缺失；深色主题审批反馈输入框白底黑字；purpose 与 reason 两行重复；折叠 `<details>` 内 textarea 被计入 Tab 焦点环；权限档一句话说明不随档位更新（补 `aria-live`/`aria-describedby`）；风险标签样式补齐。8 个低优先/规格偏差项未改（记录在 `docs/reviews/ui-v2.2-review.md`）。
- **Gitee 只镜像代码与 tag**：`.github/workflows/sync-to-gitee.yml` 的 release job 只推送 tag，不创建 Gitee Release、不上传安装包（Gitee Release 附件上限 100 MB，安装包约 109 MB 必失败）；`mirror` job 对 push 镜像代码与 tag，并加 3 次重试（每次间隔 30s）。
- **更新通道**：**客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**；安装包只发布在 GitHub Release。

## 移除的功能 / 变更

1. 无移除的既有功能；v2.1.1 的工作区化侧边栏、默认工作区、三档权限（内置）、MCP 管理、直答退场、对比只读等全部沿用。
2. 外部引擎模式下隐藏 MCP 选择器、禁用「标准」「全自动」权限档（仅只读）。
3. 外部引擎 run 不支持恢复/继续执行；外部对话的审批与步骤由外部引擎自行管理，部分操作可能不弹审批卡（UI 已明示）。
4. 新增 `todo_write` 内置工具与 todo 只读清单；审批卡新增 `reason`/`commandActions`/`feedback`/`riskTags`/`timeout` 展示字段。
5. run 记录新增 `sandboxMode:'none'`/`enforcement:'none'` 显式声明；`external`/`backend`/`todo-updated` 等新字段。

## 兼容与旧数据

| 旧数据 / 行为 | v2.2.0 行为 |
|---|---|
| 旧对话无 `chat.backend` | 视为 `builtin`，行为与 v2.1.1 一致 |
| 旧对话无工作区 / 失效工作区 | 仍归「未选择工作区」，可绑默认工作区；外部引擎入口禁用 |
| 旧 `chat.mode` / `legacyComparison` / `workspaceSkipped` / `direct` 等旧字段 | 沿用 v2.1.1 的只读兼容与渲染方式 |
| 旧导出 JSON | 继续可导入（`sanitizeImportedChat` 沿用 v2.1.1 规则）；旧字段保留 |
| 旧 run 记录（无 `backend`/`sandboxMode`） | 视为内置 run、`sandboxMode` 归一为 `none`；`backend` 字段仅新写入的 index/header 有 |
| 旧审批记录（无 `reason`/`commandActions`/`feedback`） | 按缺失字段渲染，不报错 |
| 旧 `todo` 数据 | 无历史 todo 字段，消息按原样渲染 |
| 旧 `settings.externalEngines` 缺失 | 默认关闭/未配置，不影响内置 Agent |

## 升级注意

- 从 v2.1.1 升级：已有对话、设置、API Key、MCP 服务器、工作区、run 记录沿用；外部引擎默认不启用，需要用户在「设置 → 外部引擎」配置并确认。
- 外部引擎是**实验性**功能：协议随 Codex 版本演进可能失败；当前只开放只读档；启用前请确认本机已安装 `codex` CLI（版本要求见实现记录），外部引擎使用其自身登录与额度，chat-in-one 不读取、不转发 API Key。
- 外部引擎仅用于新消息；切换引擎后旧对话历史保留可见但外部引擎不继承之前上下文；外部 run 不支持恢复/继续。
- 升级前建议备份 userData 目录（含 `settings`、`chats`、`agent-runs`）。

## 回滚注意

- 数据层：v2.2 新增 `settings.externalEngines`、`chat.backend`、run 的 `backend`/`external`/`sandboxMode`/`enforcement` 字段、`todo-updated` 记录与消息 `agent.todos`、审批 `reason`/`commandActions`/`feedback`/`riskTags` 等字段；不删除旧字段、不重写历史数据。
- 回滚到 v2.1.1：可安装 v2.1.1 安装包。旧版本不识别 `backend`/`external` 字段，外部对话回滚后会按内置 Agent 执行（历史消息保留）；todo 面板与审批新字段不显示；`externalEngines` 设置被忽略；`chat.backend` 保留但旧版不读。建议回滚前备份 userData。
- 无 `CHAT_IN_ONE_AGENT_ONLY` 之类运行时回滚开关；回滚只能安装旧版或回退代码重新打包。
- 自动更新不会自动降级：`latest.yml` 仍指向 v2.2.0 时已升级用户不会自动退回；如需停止扩散，需处理 v2.2.0 Release。
- 版本号要求：`latest.yml` 的 `version: 2.2.0` 必须严格大于 2.1.1，且 sha512/size 与安装包一致。

## 已知限制

- **外部引擎（实验性）**：当前仅只读档可用（standard/full-auto 禁用并降档提示）；真实模型输出未验证（中转站 403，冒烟用本机 Responses 桩）；真实模型自发提权审批、真实文件变更审批的完整 UI 流程未在真实 Codex 上人工走查；`standard` 开放需先解决「用户 Codex 配置下写命令不弹审批/联网不弹审批」问题并补完整真实冒烟。外部引擎的沙箱不是读取隔离；不继承 chat-in-one 凭据/配置；不支持恢复/继续执行；未自动下载/安装引擎。
- **M1 评审剩余建议（未做，非阻断）**：导入清洗未除 `backend`/`externalThreads`；L1 遗留路径的 fail-closed 细节；顶层 settings 未全量白名单；POSIX 下进程组 kill 不完整（项目 Windows-only）。
- **M2/M3 覆盖缺口（非阻断）**：fileChange 审批无 Electron E2E；并发审批计数无 UI 断言；usage 差分无 run.js 级集成测试；`item/commandExecution/outputDelta` 等流式聚合未做；`turn/plan/updated` 仅 notice；`chat.externalThreads` 聊天级缓存未写入；todo 无 Electron 级 E2E、内置审批卡 reason/commandActions/deny feedback 无 Electron E2E；外部 run 的「待确认计数」与终态状态行覆盖有限。
- **UI 低优先未改（8 项）**：反馈 textarea 无 `aria-label`/字数计数、reason 无 `data-field`/来源小字、todo 面板无 `aria-controls`/sr-only 状态词、规格中的拒绝二次展开/计数按钮未实现、信息不全兜底走卡片内提示、独立保留说明/模式说明未拆出、状态行未追加「· 权限：X」、`docs/mockups/v2.2/README.md` 缺失（记录在 `docs/reviews/ui-v2.2-review.md`）。
- **命令沙箱**：只有启发式风险标注（`classifyCommandRisk`）与 `sandboxMode:'none'` 显式声明，**没有 OS 级沙箱**；`run_command`、MCP 本地服务器、外部引擎均以当前用户权限运行。
- **todo 清单**：仅内置 Agent 可用，纯展示、不阻塞、不审批；不做 Plan 模式 / 计划审批（v2.3 后置）。
- **继承自 v2.1.x 的边界**：仅 Windows x64、未签名（SmartScreen）；工具串行；非 OpenAI 兼容原生协议降级；上下文估算启发式；AGENTS.md 仅工作区根目录；运行记录/聊天摘要本机明文保留 200 个 / 30 天；MCP 配置为本地命令需原生确认（非沙箱）；provider `apiKeyEnv` 已移除；无 git 自动提交/一键回滚/完整 diff 编辑器。
- **未做（v2.2 出界）**：子 Agent/多 Agent 委派、OS 级沙箱执行器、外部引擎默认化、多引擎并行对比、自动下载外部引擎、外部引擎继续执行重放、持久授权、Plan 模式、模型接入层重构、MCP schema v2 / Streamable HTTP / 凭据存储、打包版外部引擎实测与人工走查。

### 安全提示与接受风险（沿用 v2.1.x）

- 内置 `run_command`、MCP 本地服务器、外部引擎（Codex）均不是 chat-in-one 提供的沙箱：经批准/确认的命令与外部引擎进程以当前用户权限运行，可访问工作区外文件与网络；工作区只约束内置文件工具的 cwd/路径。
- 全自动不是安全模式（仅内置写/改/命令跳过人审，MCP 仍审批，无回滚；外部引擎禁用全自动）；`fetch_url` 自动抓取残余外发、审批无超时与用户社会工程、运行记录/聊天摘要本机明文、Windows 进程树与终端语义残余、DNS/网络环境残余、过宽工作区、强制退出/崩溃不清理等既有接受风险沿用。
- 外部引擎由用户本机安装与登录，chat-in-one 不读取、不转发其 API Key；外部引擎自身的沙箱/权限策略由其管理，UI 已标注差异。
- 命令风险标注是启发式展示，命中不拦截、未命中不代表安全，不构成沙箱或安全保证。

## 验证命令与结果（2026-12-19 实测）

> 执行前清 `ELECTRON_RUN_AS_NODE`：`Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`（或 `$env:ELECTRON_RUN_AS_NODE=$null`）。

| 命令 | 实测结果 | 说明 |
|---|---|---|
| `npm test -- --ci --runInBand` | **40 suites / 560 tests 全通过**（exit 0） | Jest 全量（含外部引擎、todo、审批打磨、沙箱最小加固、UI 修复、v2.2 验收） |
| `npm run test:external` | **13 项全通过**（exit 0） | 外部引擎 Electron E2E（假 Codex app-server 夹具；配置/选择、L1 流、L2 工具卡、命令审批 allow/deny、审批卡打磨、停止、崩溃回退、full-auto 降级、no-leaks） |
| `npm run test:electron` | **60 项（上报口径）全通过**（exit 0） | 渲染器 smoke |
| `npm run test:agent` | **main 48 + crash 1 + verify 3 全通过**（exit 0） | 内置 Agent 端到端 |
| `npm run test:stress` | **7 + 1 全通过**（exit 0） | 长文本压力 + Agent 50 步长任务 |
| `npm run test:agent-only` | **27 项全通过**（exit 0） | v2.1/v2.1.1 独立验收 |
| `npm run dist` | **成功**：`chat-in-one-Setup-2.2.0.exe`（115,711,911 字节）、`.blockmap`（121,063 字节）、`latest.yml`（351 字节，version 2.2.0，sha512 一致） | Windows NSIS x64 安装包；详见检查清单「实际构建产物」 |

- 说明：`test:external` 无 `pretest:external` 钩子（不自动跑 `build:assets`）；本次六条命令均在 `package.json` 版本号改为 2.2.0 之后执行。
- 数据来源：`docs/agent-v2.2-m3-acceptance-report.md`（独立验收通过）、`docs/reviews/security-review-v2.2-m3.md`（Go，2 项低危应修已修）、`docs/agent-v2.2-sandbox-notes.md`（W109）、`docs/reviews/ui-v2.2-review.md`（6 缺陷已修）、`docs/agent-v2.2-standard-smoke-report.md`（standard 不开放依据）。

## 安装说明

- 下载 `chat-in-one-Setup-2.2.0.exe` 运行安装（Windows 10/11 x64）。
- 已安装 v2.1.1 的用户：打开「关于 → 检查更新」应能看到 v2.2.0 并下载、重启安装（仅打包版生效；更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示；升级前建议备份 userData。
- 外部引擎默认不启用；需要时在「设置 → 外部引擎」配置并确认，外部引擎当前仅开放只读档（实验性）。
- 完整发布流程与校验见 `docs/release-checklist-agent-v2.2.0.md`。
