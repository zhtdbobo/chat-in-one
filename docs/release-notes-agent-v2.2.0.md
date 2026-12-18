# chat-in-one v2.2.0 发布说明（草稿）

> **文档状态：草稿（2026-12-19）**。当前 HEAD `8a778c2`，`package.json` 仍为 `2.1.1`；本稿只做发布前准备，**未改版本号、未打包、未提交**。标「待定稿 / TODO」的条目待 Chief 通知后再收口，最终测试数字以发布时复跑为准。

发布日期：待定 · 适用平台：Windows 10/11 x64 · 目标版本：v2.2.0

v2.2.0 的主题是「可选外部 Agent 后端 + 体验补课」：对话级可选 Codex CLI 外部引擎（L2 结构化事件 + 审批桥）、内置 Agent 的 todo 只读清单、审批交互打磨。外部引擎为**实验性**能力，默认仍是自带 Agent。

## 更新内容

### 1. 可选外部 Agent 后端（Codex CLI，L2，实验性）

- **对话级引擎选择，默认自带 Agent**：`chat.backend` 缺省 `builtin`；新建对话永远是自带 Agent，没有全局默认开关。对话头部显示当前引擎徽标（「自带 Agent」/「Codex」），点击可切换；未配置外部引擎时入口为禁用态并引导去设置页。
- **切换规则**：空对话直接切换；有消息/步骤时二次确认（历史步骤保留可见，新消息由 Codex 执行，Codex 不继承本对话之前的上下文、从新会话开始）；运行中禁止切换；切回自带 Agent 立即生效。
- **工作区即 cwd**：外部 run 必须绑定已注册工作区，主进程解析真实路径作为子进程 `cwd` 与 `thread/start`/`turn/start` 的 `cwd`；渲染层不传路径。无工作区的旧对话引擎入口禁用并提示先选工作区；运行中禁止切换/移除工作区；切换/移除工作区清除该对话的外部 thread 映射。
- **L2 结构化事件**：`turn/started`、`item/agentMessage/delta`、reasoning delta、`item/started`/`item/completed`（命令/文件变更/MCP/搜索/动态工具）映射到现有时间线与 run 记录（步骤、工具卡片、输出预览、退出码、diff、usage 差分）；未知 item/通知只发 notice 不崩溃；`turn/plan/updated` 仅提示不渲染计划面板。
- **审批桥（`approvalBridge`）**：Codex 的 `item/commandExecution/requestApproval` / `item/fileChange/requestApproval` 透传到现有 `#agent-approval-modal`，决定仍只有「允许一次 / 拒绝」，回写 Codex 只回 `accept`/`decline`/`cancel`，无会话级/永久授权；不支持的服务端请求（权限、用户输入、elicitation 等）fail-closed（JSON-RPC `-32601` + notice），不挂起；文件变更详情 2 秒内拿不到则不弹卡、自动拒绝并提示；只读档下意外到达的审批请求自动拒绝并提示。
- **失败与回退**：外部引擎不可用/进程崩溃/协议错误等不会静默切回自带 Agent；显示错误与回退条，用户可手动「改用自带 Agent 重试」（不自动重发）。外部 run 不支持恢复横幅/「继续执行」（`continueFromRunId` 返回 `external_continue_unsupported`）。
- **不继承凭据与配置**：外部子进程使用最小环境变量白名单，不继承 chat-in-one 的 API Key、MCP 配置、技能与 system prompt；不自动下载/安装/升级外部引擎。

### 2. 权限档与「外部引擎仅只读、standard 待真实冒烟」的诚实说明

- **外部引擎当前只开放「只读」**：`permissionModes: ['readonly']`。请求 `standard` 会被降为 `readonly` 并发 `external_mode_downgraded` notice；请求 `full-auto` 会被降为 `readonly` 并发 `external_full_auto_unsupported` notice。UI 中外部对话的「标准」「全自动」置灰并标「待验证」。
- **为什么不开放 standard**：真实 Codex 0.147.0 冒烟（`docs/agent-v2.2-m1-smoke-report.md`）发现，`read-only + on-request` 下只读命令直接执行不弹审批、普通写文件命令被沙箱直接拒绝而不发审批请求，只有模型显式 `sandbox_permissions:'require_escalated'` 才发 `item/commandExecution/requestApproval`。即「写/命令必弹卡」的 standard 承诺未达 PRD §2.3 的开放门槛。
- **冒烟证据的范围**：真实 Codex 进程、JSONL 协议、`initialize`/`thread/start`/`thread/resume`/`turn/start`/`turn/interrupt`、文本流、取消、崩溃、审批请求字段均已跑通；但中转站返回 403（无额度），**模型输出由本机 Responses 桩产生，真实模型质量与真实模型自发提权行为未验证**。M2 审批桥通过单测与假引擎 E2E 验证，未做真实 Codex 的完整审批弹窗冒烟。
- **外部引擎沙箱边界**：外部引擎的沙箱是其自身的文件写入策略，**不是读取隔离**；工作区边界对内置工具是硬约束，对外部引擎不是硬保证（UI 与切换确认中明示）。

### 3. todo 只读步骤清单（内置 Agent）

- 新增内置工具 `todo_write`（`permission:'auto'`、`mutating:false`、`risk:'read'`）：模型可维护 1–12 条 todo（`pending`/`in_progress`/`completed`，每项 ≤200 字，最多 1 条 `in_progress`，`explanation` ≤500 字）。
- 时间线渲染为可折叠清单（完成项划线），同 run 内实时更新，最终状态随消息落盘、重载可还原；超过 8 条默认折叠。
- **纯展示**：不新增控制流、不阻塞执行、不触发审批、不改变步骤上限/权限/工具调度，不替代审批；只属于自带 Agent，外部引擎 run 不提供该工具（外部引擎的 plan 只提示）。
- `AGENTS.md` 系统指引加一句提示：复杂任务可维护 3–8 条 todo 帮助用户了解进度。

### 4. 审批交互打磨

- **模型「为什么询问」**：内置 ask 工具 schema 增加可选 `purpose`（≤120 字），审批卡显示「为什么需要这一步：…」；模型没给时用现有派生文案并标注「（根据工具与目标推断）」。
- **命令动作摘要**：审批卡与工具卡对命令增加动作标签（读取/搜索/构建/测试/写入/网络等，纯展示）。
- **拒绝附理由**：`deny` 可带 `feedback`（≤500 字），进入工具错误消息供模型调整，并写入审批记录（`feedbackPreview` ≤200）；决定类型仍只有「允许一次 / 拒绝」。
- **「每次都会单独询问」提示**：审批卡固定说明不会记住为会话或永久授权、操作无法自动撤销；拒绝/失败后重试会提示「Agent 正在换方案（第 N 次尝试）」；历史消息的「收起全部」同时收起 todo 面板。
- **外部引擎审批差异提示**：外部审批卡显示引擎徽标（Codex）与差异说明「仅本次有效；其沙箱策略与自带 Agent 不同，部分操作可能不弹卡；不保证读取范围」。
- 修复 M2 遗留（M2-S1..S5、D1..D4）：审批卡字段清洗与限长、工作区外显式标注、终态统一取消挂起审批、空 requestId 不全局取消、审批桥 run 活跃校验、item 类型门控、未知通知 notice、usage 绝对基线、无用量也显示「— tokens」。

### 5. 沙箱最小加固（W109）

- **TODO / 待定稿**：W109 沙箱最小加固在本次起草时**尚未落盘**（`src/` 中未见对应实现）。待定稿后在本节补充实际落地内容（以安全评审与实现记录为准）；若未落地，发布说明需如实写明「本版未包含」。
- 现有边界不变：内置 `run_command` 与 MCP 本地服务器不是沙箱，以当前用户权限运行；`fetch_url` 自动抓取、审批无超时等既有接受风险沿用。

### 6. 其他

- **Gitee 镜像只同步代码与 tag**：`.github/workflows/sync-to-gitee.yml` 的 release job 只推送 tag，不创建 Gitee Release、不传安装包（Gitee Release 附件上限 100 MB，安装包约 109 MB 必失败）；**客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**；`mirror` job 对 push 镜像代码与 tag，并加 3 次重试（每次间隔 30s）。
- 设置页新增「外部引擎」配置区（实验性标注、引擎可用性/版本探测、测试连接、按对话切换后端、失败回退条）；`externalEngines` 由主进程管理，渲染层不传可执行路径。
- 安全评审 M1 复评 Go（0 阻断）、M2 安全评审 Go（0 阻断，5 应修在 M3 修复）；M2 独立验收通过（4 条低优先已在 M3 修复）。

## 移除的功能 / 变更

1. 无移除的既有功能；v2.1.1 的工作区化侧边栏、默认工作区、三档权限（内置）、MCP 管理、直答退场、对比只读等全部沿用。
2. 外部引擎模式下隐藏 MCP 选择器、禁用「标准」「全自动」权限档（仅只读）。
3. 外部引擎 run 不支持恢复/继续执行；外部对话的审批与步骤由外部引擎自行管理，部分操作可能不弹审批卡（UI 已明示）。
4. **待定稿**：若 M3 安全评审/独立验收或 UI 走查发现需移除/变更的项，定稿时补充。

## 兼容与旧数据

| 旧数据 / 行为 | v2.2.0 行为（草稿，待定稿核对） |
|---|---|
| 旧对话无 `chat.backend` | 视为 `builtin`，行为与 v2.1.1 一致 |
| 旧对话无工作区 / 失效工作区 | 仍归「未选择工作区」，可绑默认工作区；外部引擎入口禁用 |
| 旧 `chat.mode` / `legacyComparison` / `workspaceSkipped` / `direct` 等旧字段 | 沿用 v2.1.1 的只读兼容与渲染方式 |
| 旧导出 JSON | 继续可导入（`sanitizeImportedChat` 沿用 v2.1.1 规则）；`backend`/`externalThreads` 的导入清洗为 M1 评审剩余建议，**待定稿确认** |
| 旧 run 记录（无 `backend`） | 视为内置 run；`backend` 字段仅新写入的 index/header 有 |
| 旧审批记录（无 `reason`/`commandActions`/`feedback`） | 按缺失字段渲染，不报错 |
| 旧 `todo` 数据 | 无历史 todo 字段，消息按原样渲染 |

## 升级注意

- 从 v2.1.1 升级：已有对话、设置、API Key、MCP 服务器、工作区、run 记录沿用；外部引擎默认不启用，需要用户在「设置 → 外部引擎」配置并确认。
- 外部引擎是**实验性**功能：协议随 Codex 版本演进可能失败；当前只开放只读档；启用前请确认本机已安装 `codex` CLI（版本要求见实现记录），外部引擎使用其自身登录与额度，chat-in-one 不读取、不转发 API Key。
- 外部引擎仅用于新消息；切换引擎后旧对话历史保留可见但外部引擎不继承之前上下文；外部 run 不支持恢复/继续。
- 升级前建议备份 userData 目录（含 `settings`、`chats`、`agent-runs`）。

## 回滚注意

- 数据层：v2.2 新增 `settings.externalEngines`、`chat.backend`、run 的 `backend`/`external` 字段、`todo-updated` 记录与消息 `agent.todos`、审批 `reason`/`commandActions`/`feedback` 等字段；不删除旧字段、不重写历史数据。
- 回滚到 v2.1.1：可安装 v2.1.1 安装包。旧版本不识别 `backend`/`external` 字段，外部对话回滚后会按内置 Agent 执行（历史消息保留）；todo 面板与审批新字段不显示；`externalEngines` 设置被忽略；`chat.backend` 保留但旧版不读。建议回滚前备份 userData。
- 无 `CHAT_IN_ONE_AGENT_ONLY` 之类运行时回滚开关；回滚只能安装旧版或回退代码重新打包。
- 自动更新不会自动降级：`latest.yml` 仍指向 v2.2.0 时已升级用户不会自动退回；如需停止扩散，需处理 v2.2.0 Release。
- 版本号要求：`latest.yml` 的 `version: 2.2.0` 必须严格大于 2.1.1，且 sha512/size 与安装包一致。

## 已知限制

- **外部引擎（实验性）**：当前仅只读档可用（standard/full-auto 禁用并降档提示）；真实模型输出未验证（中转站 403，冒烟用本机 Responses 桩）；真实模型自发提权审批、真实文件变更审批未冒烟；`standard` 开放需先补完整真实 Codex 冒烟（命令审批、文件变更审批、工作区外读取、联网）。外部引擎的沙箱不是读取隔离；不继承 chat-in-one 凭据/配置；不支持恢复/继续执行；未自动下载/安装引擎。
- **M1 评审剩余建议（未做，非阻断）**：导入清洗未除 `backend`/`externalThreads`；L1 遗留路径的 fail-closed 细节；顶层 settings 未全量白名单；POSIX 下进程组 kill 不完整（项目 Windows-only）。
- **M2/M3 覆盖缺口（待定稿核对）**：fileChange 审批无 Electron E2E；并发审批计数无 UI 断言；usage 差分无 run.js 级集成测试；`item/commandExecution/outputDelta` 等流式聚合未做；`turn/plan/updated` 仅 notice；`chat.externalThreads` 聊天级缓存未写入；外部 run 的「待确认计数」与终态状态行覆盖有限。
- **M3 安全评审 / 独立验收 / UI 走查 / mockup**：**待定稿**（起草时尚未落盘，结论出来后补入本文「验证命令与结果」与「已知限制」）。
- **todo 清单**：仅内置 Agent 可用，纯展示、不阻塞、不审批；不做 Plan 模式 / 计划审批（v2.3 后置）。
- **继承自 v2.1.x 的边界**：仅 Windows x64、未签名（SmartScreen）；工具串行；非 OpenAI 兼容原生协议降级；上下文估算启发式；AGENTS.md 仅工作区根目录；运行记录/聊天摘要本机明文保留 200 个 / 30 天；MCP 配置为本地命令需原生确认（非沙箱）；provider `apiKeyEnv` 已移除；无 git 自动提交/一键回滚/完整 diff 编辑器。
- **未做（v2.2 出界）**：子 Agent/多 Agent 委派、OS 级沙箱执行器、外部引擎默认化、多引擎并行对比、自动下载外部引擎、外部引擎继续执行重放、持久授权、Plan 模式、模型接入层重构、MCP schema v2 / Streamable HTTP / 凭据存储、打包版外部引擎实测与人工走查。

### 安全提示与接受风险（沿用 v2.1.x，待定稿复核）

- 内置 `run_command`、MCP 本地服务器、外部引擎（Codex）均不是 chat-in-one 提供的沙箱：经批准/确认的命令与外部引擎进程以当前用户权限运行，可访问工作区外文件与网络；工作区只约束内置文件工具的 cwd/路径。
- 全自动不是安全模式（仅内置写/改/命令跳过人审，MCP 仍审批，无回滚；外部引擎禁用全自动）；`fetch_url` 自动抓取残余外发、审批无超时与用户社会工程、运行记录/聊天摘要本机明文、Windows 进程树与终端语义残余、DNS/网络环境残余、过宽工作区、强制退出/崩溃不清理等既有接受风险沿用。
- 外部引擎由用户本机安装与登录，chat-in-one 不读取、不转发其 API Key；外部引擎自身的沙箱/权限策略由其管理，UI 已标注差异。
- **待定稿**：M3 安全评审与沙箱最小加固（W109）若新增风险项，定稿时补充。

## 验证命令与结果（草稿；最终以发布时复跑为准）

> 执行前清 `ELECTRON_RUN_AS_NODE`：`Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`。
> 以下为当前自报数字（`docs/agent-v2.2-m3-notes.md`），**M3 安全评审/独立验收定稿后需复跑并回填**。

| 命令 | 当前自报（待定稿复跑） | 说明 |
|---|---|---|
| `npm test -- --runInBand` | 39 suites / 505 tests | Jest 全量（含 v2.2 外部引擎、todo、审批打磨、安全契约测试） |
| `npm run test:external` | 13 项 | 外部引擎 Electron E2E（假引擎；含 L2 工具卡、审批弹窗、m3 审批卡打磨） |
| `npm run test:electron` | 60 项（上报口径） | 渲染器 smoke |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | 内置 Agent 端到端 |
| `npm run test:stress` | 7 + 1 | 长文本压力 + Agent 50 步长任务 |
| `npm run test:agent-only` | 27 项 | v2.1/v2.1.1 独立验收 |
| `npm run dist` | 未执行（草稿阶段不打包） | Windows NSIS x64 安装包 |

- 说明：`test:external` 目前无 `pretest:external` 钩子（不会自动跑 `build:assets`）；若需要，定稿时评估是否补 `pretest:external`。
- **待定稿**：M3 安全评审结论、M3 独立验收结论与最终测试数字。

## 安装说明

- 下载 `chat-in-one-Setup-2.2.0.exe` 运行安装（Windows 10/11 x64）。
- 已安装 v2.1.1 的用户：打开「关于 → 检查更新」应能看到 v2.2.0 并下载、重启安装（仅打包版生效）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示；升级前建议备份 userData。
- 外部引擎默认不启用；需要时在「设置 → 外部引擎」配置并确认，外部引擎当前仅开放只读档（实验性）。
- 完整发布流程与校验见 `docs/release-checklist-agent-v2.2.0.md`（草稿）。
