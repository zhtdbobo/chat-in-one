# chat-in-one v2.4 产品需求文档：子智能体（Subagent）

- 日期：2026-12-20 · 作者：产品负责人 · 状态：需求评审稿
- 项目基线：**v2.3.0 已发布**（HEAD `a35a2b7`）。纯 Agent 客户端；内置 Agent 已含 todo 只读清单、审批打磨、模型接入层（元数据/错误码/重试/发现）、MCP v2.2（schema v2 / Streamable HTTP / 凭据 / 连接复用）、完整沙箱执行器（Windows 受限令牌，`enforcement: partial`）；外部引擎 Codex（L2，仅只读）与 DSH ACP（L1/L2，仅只读）。
- 自动化基线：`npm test` 54 套件 / 759 项、`test:electron` 60、`test:agent` 48+1+3、`test:stress` 7+1、`agent-only` 27。
- 依据文档：`docs/agent-v2.3-subagent-arch.md`（子智能体技术方案，508 行）、`docs/agent-v2.1-v2.2-roadmap.md` §6（v2.4 专项规划）、`docs/agent-v2.2-borrowed-designs.md` §4（借鉴依据）、`docs/agent-v2.3-prd.md`（结构参考）。
- 说明：本文只定需求、范围、验收与优先级；技术细节以 `agent-v2.3-subagent-arch.md` 为准。

## 0. 结论与关键决策（先看这里）

| # | 决策 | 结论 |
|---|---|---|
| D1 | v2.4 主题 | **子智能体（多任务委派）**：模型把独立子任务交给子 Agent 执行并拿回结果；子 Agent 用更严格的权限、同一工作区、独立上下文 |
| D2 | 版本归属 | 独立版本 v2.4（不在 v2.3 内）；v2.4 与 v2.5 不并行；v2.4 发布后才评估下一版 |
| D3 | 默认开关 | `settings.agent.subagents.enabled` **默认 `false`**；关闭时完全等同 v2.3.0（无委派工具、无子 Agent 事件/UI） |
| D4 | 四阶段 | **A 数据与运行时骨架**（内部不可见）→ **B 委派工具与权限继承**（模型可委派）→ **C 嵌套 UI 卡片（发布门槛）**→ **D 预算与观测**；A/B 完成可内部试用（默认关闭），**C 完成才允许对外发布** |
| D5 | 权限继承 | 子有效权限 = 父与请求的**更严格者**；**`full-auto` 永不继承**（子上限 `standard`，写/命令逐次审批）；子不能换/扩工作区；子审批走同一弹窗并标注来源 |
| D6 | 委派审批 | `subagent` 工具默认 `permission:'ask'`：启动子 Agent 会花 token、可能写文件，必须用户确认一次；`list_agents`/`send_message` 为 `auto`；`interrupt_agent` 为 `ask` |
| D7 | 并发与深度 | 并发默认 **2**（可配 1–4）、深度默认 **1**（可配 1–2）；超限**明确拒绝不排队**；单次根 run 累计子 Agent 上限 4 |
| D8 | 用户手动创建 | **v2.4 不做**：先只做模型自主委派（用户仍通过 `subagent` 审批把关）；手动创建子任务后置 |
| D9 | 工作量 | **10–14 人日**（A 3–4 / B 3–4 / C 2–3 / D 2–3），加独立验收/安全评审/发布约 2 人日 |

**口径纠正（对照路线图与代码事实）**：

1. 路线图 §6.6 写「v2.2 收尾预埋 `run-header` 的 `parentRunId/depth/name`（0.2 人日）」——**实际未做**（`session.js` 的 `RECORD_TYPES`/`createRun` 均无这些字段）。v2.4 A 阶段必须补，且比预埋多出 `rootRunId`、`outputSchema`、`task`（见 §5）。
2. 路线图 §6.2 的 B 阶段列 3 个委派工具（`subagent`/`list_agents`/`interrupt_agent`）；架构方案 §3 列 4 个（多 `send_message`）。**以架构方案为准（4 个）**，`send_message` 用于同树通信。
3. 架构文档标题与正文写「v2.3」（写作时子 Agent 原定 v2.3），**其「v2.3」均指本 PRD 的 v2.4**；不改变其内容。
4. 估算口径：路线图 §6.2 为 9–15 人日，架构 §10 为 10–14 人日；**采用架构的 10–14**（A 3–4 / B 3–4 / C 2–3 / D 2–3）。
5. 架构 §4.2 收紧矩阵的「请求 full-auto」一律 `invalid_arguments`；与路线图「full-auto 不继承」一致，本 PRD 按架构执行。

---

## 1. 目标、非目标

### 1.1 背景

v2.3.0 的单 Agent 循环一次只能串行做一件事。长任务里「并行调研、独立代码审查、可拆分的子任务」只能挤在同一上下文里排队做，上下文越来越长、步骤越来越慢，用户也看不到哪些工作是独立的。

### 1.2 目标（用户价值）

1. **长任务能拆**：模型可以把独立子任务交给子 Agent 并行执行，父任务等结果继续；用户能在时间线上看到每个子 Agent 在做什么。
2. **安全不放大**：子 Agent 永远不会比父更宽——`full-auto` 不继承、不能换/扩工作区、写与命令逐次审批，审批卡能看出是哪个子 Agent 发起的。
3. **成本可看见、可控制**：启动子 Agent 前用户确认一次（看到名称/任务/档位/预算）；运行中能看到用量；并发、深度、步数、token 都有上限，超限明确终止并说明原因。
4. **默认关闭、可回滚**：不开开关就完全等同 v2.3.0；出问题关开关即回到 v2.3.0 行为，数据只增不改。

### 1.3 非目标（v2.4 明确不做）

| 不做 | 理由 |
|---|---|
| 跨对话子 Agent | 子 run 必须属于父 chat；跨对话会带来上下文串味、权限与计费归属混乱 |
| 嵌套超过 2 层 | 深度默认 1、上限 2；再深则取消/审批/成本无法预测 |
| 子 Agent 独立工作区 | 子 run 永远继承父 workspace，不能 `--add-dir` 或切到别的目录 |
| 子 Agent 与外部引擎混用 | 自带 Agent 的子 Agent 与 Codex/DSH 的 multi-agent 是两套模型；外部引擎对话不注入委派工具 |
| 子 Agent 独立模型配置 / 独立 system prompt | 沿用父的模型与指令，避免「同一个任务两套规则」；`subagent` 工具不带 `model` 参数 |
| 子结果伪造为父助手消息 | 子结果以折叠卡片呈现，不写入父的助手文本，不冒充父的回答 |
| 远程/第三方子 Agent | 只做本地进程内子 run |
| 子 Agent 竞速择优（同一任务多子 Agent 对比取优） | 只做委派，不做并行竞速 |
| `subagent_fork`（继承父上下文） | 只做独立上下文的 `spawn`；子只有 systemContent + task |
| 子 Agent 长期记忆 / 跨 run 复用 | 每次委派都是新 run，不复用上次子 Agent 会话 |
| 用户手动创建子 Agent | 见 §10 Q2；v2.4 只做模型自主委派 |
| 子 run「继续执行」/断点续跑 | 子 run 上下文是父在特定时刻的委托，重放会与父当前状态不一致；`continueFromRunId` 传子 runId 明确报 `subagent_not_continuable` |
| 子卡片实时子输出流 | v2.4 只给 `agent-subagent-update` 摘要（步/状态/用量），不把子文本混进父时间线 |
| 委派工具「同 root 后续 auto」 | v2.4 一律 `ask`；审批疲劳若真实出现，v2.4.x 再评估 |

---

## 2. 四阶段范围与用户可见行为

### 2.1 A 阶段：数据与运行时骨架（内部不可见）

**范围**：`loop.js` 抽出可重入 driver `runAgentLoop(ctx)`（父/子走同一循环，不复制第二份实现）；`run-header` 增 `parentRunId/rootRunId/depth/name/outputSchema/task`（全部可选）；`session.js` 支持子 run 独立 JSONL、`RECORD_TYPES` 加 `subagent-start`/`subagent-end`、`listRuns` 加 `parentRunId/rootRunId/depth/includeSubagents` 过滤（默认 `includeSubagents:false`）；父子取消骨架；开关 `subagents.enabled` 默认 `false`。

**用户可见行为**：无。A 阶段不注入委派工具、不产生子 Agent 事件、不改变任何现有界面。**开关关闭时行为与 v2.3.0 逐项一致**。

**验收**：§4.1（AC-1..AC-4）。

### 2.2 B 阶段：委派工具与权限继承（模型可委派）

**范围**：注入 4 个委派工具——`subagent`（启动并等待子任务）、`list_agents`（列同树成员）、`send_message`（同树通信）、`interrupt_agent`（停止子 Agent）；权限收紧矩阵；审批归属（`subagent` 启动审批 + 子 run 内工具审批）；`SubagentResult`（`output`/`structured`/`diagnostic`/`stopReason`）。

**用户可见行为**：
- 开关打开后，模型在合适的长任务中会调用 `subagent`；用户会先看到一张审批卡：**子 Agent 名称、任务摘要（≤500 字）、请求档位、预计预算、工作区**；点「允许一次」才启动，点「拒绝」则不建子 run、模型收到 `permission_denied` 后自行换方案。
- 子 Agent 的写/命令/MCP 工具仍逐次弹审批卡，卡片标注**来源子 Agent 名称与层级**（如「子 Agent「reviewer」（第 1 层）」）。
- 父为全自动时，子卡片/启动事件提示**「父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）」**。
- 子 Agent 返回结果给父模型（有界文本 + 可选结构化），父继续完成主任务。

**验收**：§4.2（AC-5..AC-11）。

### 2.3 C 阶段：嵌套 UI 卡片（发布门槛）

**范围**：三个事件 `agent-subagent-start`/`agent-subagent-update`/`agent-subagent-end`；时间线嵌套子 Agent 卡片；历史还原；状态行文案；「收起全部」覆盖；run 记录查看器展开子 run。

**用户可见行为**：
- 父过程块内出现**子 Agent 卡片**（与工具卡同级、按启动顺序）：标题行显示名称、任务摘要（≤60 字）、状态徽标（运行中/等待审批/完成/已停止/出错/已中断）、耗时、token；展开显示完整任务、权限徽标（含「已收紧」）、最终输出（≤2000 字预览 +「查看完整记录」）。
- 运行中子卡片实时更新（状态、步数、最近工具、耗时、用量）；重载对话后卡片与状态仍在。
- 父状态行显示「正在等待子 Agent（1/2 运行中）」；子等待审批时显示「等待审批（子 Agent「reviewer」）」。
- 子 run 内部的工具卡与 todo **不进父时间线**；在子卡片「查看完整记录」里看（走 `get-agent-run(childRunId)`）。
- 无子 Agent 的 run 不出现空卡片；「收起全部」一并收起子卡片。

**发布门槛**：C 完成前不得对外发布 v2.4（无 UI 不发布）。

**验收**：§4.3（AC-12..AC-16）。

### 2.4 D 阶段：预算与观测

**范围**：并发/深度/单根子 Agent 数/步数/工具调用/token 预算；超限终止与说明；父子取消级联（子优先）；父用量汇总含子用量；设置页开关与可调项；运行记录展示。

**用户可见行为**：
- 设置页「Agent」区新增**子智能体开关（默认关）**、并发上限（1–4，默认 2）、深度上限（1–2，默认 1）；子步数/工具调用预算可在设置中看到默认值（12 / 60）。
- 超过并发或深度时模型收到明确错误（`concurrency_limit` / `depth_limit`），父模型可降级任务，界面不挂起。
- 子 run 超步/超预算时终止并在卡片显示原因（「已达步数上限」「超出预算」），父可继续。
- 父用量与子用量合并展示；运行记录中可看到子 run 的用量汇总。
- 点「停止运行」或关闭窗口：先停子 Agent，再停父，无残留。

**验收**：§4.4（AC-17..AC-23）。

---

## 3. 权限继承产品规则

**公式**：`子有效权限 = 更严格者(父有效权限, 请求档位)`，且 `子有效权限 ≤ standard`。

| 父档位 | 请求只读 | 请求标准 | 请求全自动 | 缺省（不传） |
|---|---|---|---|---|
| 只读 | 只读 | **只读**（收紧） | 拒绝（`invalid_arguments`） | 只读 |
| 标准 | 只读 | 标准 | 拒绝（`invalid_arguments`） | 标准 |
| 全自动 | 只读 | 标准 | **标准**（收紧，不报错） | 标准 |

- **`full-auto` 永不继承**：父处于全自动时，子 run 上限锁 `standard`，写/命令/改文件**逐次审批**；即使请求 `full-auto` 也只降到 `standard`（不拒绝，但事件带 `permissionTightened:true` 与 `parentPermissionMode:'full-auto'`，UI 提示已收紧）。
- **不能换/扩工作区**：子 run 的 workspace 就是父 run 的 workspace 快照（同 id、同 path）；不接受任何来自模型或渲染层的路径；所有路径工具仍走工作区包含校验。
- **不能跨对话**：子 run 的 `chatId` = 父 `chatId`，但不占用 `activeChatControllers`（否则父子互斥）；用独立的子 run 计数。
- **不能读父对话**：默认 `fork:false`，子只有 systemContent（工作区 AGENTS.md 摘要 + 安全约束）+ `task`。
- **审批归属**：子 run 的写/命令/MCP 走同一 `ApprovalBroker` 与同一 `#agent-approval-modal`；决定仍只有「允许一次 / 拒绝」；`agent-approval-request` 带 `subagent:{subagentId,name,depth}`；卡片标题显示「子 Agent「name」请求执行…」与层级。
- **审批串号防护**：子 run 的 `requestId` 用派生子 key（`${父requestId}#sa${n}`）；取消父时逐个取消子审批。
- **不变量**（必须由测试断言）：子 run 的 `permissionMode` 永不为 `full-auto`；子 run 的权限排序值 ≤ 父；父只读时子 run 内不能有任何 `ask` 工具成功执行（子内 `write_file`/`edit_file`/`run_command`/MCP 一律 `permission_mode_denied`）。**只读档的委派控制工具口径（V24-1）**：`subagent`/`interrupt_agent` 仍为 `ask`，只读父调用它们时各弹一次启动/中断审批卡（AC-6 要求委派需审批），`list_agents`/`send_message` 为 `auto` 直接放行；委派出的子 run 被收紧为 `readonly`，不放大权限。

---

## 4. 验收标准（逐条可检查，共 23 条）

### 4.1 A 阶段（AC-1..AC-4）

1. **AC-1 等价重构**：给定 v2.3.0 的对话与工具流程，当 `loop.js` 抽出可重入 driver 后，则行为与 v2.3.0 一致；`npm test` 54 套件 / 759 项基线只增不减、五条全量回归通过。
2. **AC-2 run-header 字段**：给定子 run 创建，则其 `run-header` 含 `parentRunId`、`rootRunId`、`depth`、`name`（可选 `outputSchema`/`task`）；父 run `depth:0`、`rootRunId=runId`；旧 run（无这些字段）读取时按 `depth:0`/`parentRunId:null` 兜底，不报错。
3. **AC-3 父子索引与过滤**：给定 `listRuns`，则支持按 `parentRunId`/`rootRunId`/`depth` 过滤，且默认 `includeSubagents:false`；现有「运行记录」列表不列子 run；`deleteRunsForChats` 按 `chatId` 连带删除子 run。
4. **AC-4 开关默认关闭**：给定未改设置，则 `settings.agent.subagents.enabled` 为 `false`；关闭时无委派工具、无子 Agent 事件、无子 Agent UI，行为完全等同 v2.3.0；旧 settings 缺字段走默认值；开关保存走既有 `save-settings` 白名单与范围校验。

### 4.2 B 阶段（AC-5..AC-11）

5. **AC-5 委派工具注入**：给定开关打开且 `depth < maxDepth`，则内置 Agent 的工具列表含 `subagent`/`list_agents`/`send_message`/`interrupt_agent`；`depth === maxDepth` 的子 run 不含 `subagent`；外部引擎对话不注入；旧 `noTools` 对话不注入。
6. **AC-6 委派需审批**：给定模型调用 `subagent`，则弹出审批卡展示名称、任务摘要（≤500 字）、请求档位、预计预算、工作区；点「允许一次」才创建子 run；点「拒绝」不建子 run，模型收到 `permission_denied` 后可继续。
7. **AC-7 权限收紧矩阵**：给定 §3 的 3×4 组合，则子 run 有效档位与表格一致；父 `readonly` 时子请求 `standard` 被收紧为 `readonly`；父 `full-auto` 时子最高 `standard` 且事件带 `permissionTightened:true`；请求 `full-auto` 在父非全自动时返回 `invalid_arguments`；子 run 的 `permissionMode` 永不为 `full-auto`。
8. **AC-8 工作区边界**：给定子 run，则其 workspace 与父一致；模型/渲染层传入的路径不被接受；子 run 的路径工具仍受工作区包含校验，越界被拒。
9. **AC-9 审批归属**：给定子 run 发起写/命令/MCP 审批，则走现有 `#agent-approval-modal`，卡片显示子 Agent 名称与层级；决定仍只有「允许一次 / 拒绝」；子 run 的 `requestId` 与父不串号；父与多个子并发审批可逐项独立应答。
10. **AC-10 子结果有界**：给定子 run 结束，则回填父的结果含 `output`（≤8000 字，超出截断并标 `truncated`）、`diagnostic`（≤4096 字节，脱敏，不含凭据/文件内容/命令原文）、`stopReason`、`usage`；`outputSchema` 校验失败返回 `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`，不把原始文本塞进 `structured`。
11. **AC-11 子失败不阻塞父**：给定子 run 失败、超步或被拒，则父收到明确 `stopReason` 与 `diagnostic`，父 run 继续收尾并给出最终回答（不因单个子失败而整体失败）。

### 4.3 C 阶段（AC-12..AC-16）

12. **AC-12 子 Agent 卡片**：给定父 run 启动子 Agent，则时间线过程块内出现嵌套子卡片（名称、任务摘要、状态徽标、耗时、token），运行中实时更新（状态、步数、最近工具、用量）；卡片按启动顺序排列。
13. **AC-13 历史还原**：给定含子 Agent 的对话，则重载后从 `message.agent.subagents` 还原子卡片与状态（不显示实时动画）；`outputPreview` 超限先截断，总摘要不超 64KB。
14. **AC-14 归属与状态行**：给定子 run 等待审批，则卡片/状态行显示「等待审批（子 Agent「name」）」；父状态行显示运行中子 Agent 数（如「正在等待子 Agent（1/2 运行中）」）。
15. **AC-15 收起全部与共存**：给定父过程块，则「收起全部」同时收起子卡片；无子 Agent 的 run 不出现空卡片；子 run 的 todo 不渲染到父时间线（与父 todo 面板不冲突）。
16. **AC-16 运行记录查看器**：给定子卡片，则「查看完整记录」可打开子 run 的完整记录（`get-agent-run(childRunId)`）；默认运行记录列表不列子 run，可按需展开查看。

### 4.4 D 阶段（AC-17..AC-23）

17. **AC-17 并发上限**：给定并发上限默认 2（可配 1–4），则第 3 个同时运行的 `subagent` 调用返回 `concurrency_limit`（明确错误、不排队挂起），父模型可继续；同一 root 内子 Agent 名称唯一，重名返回 `duplicate_subagent_name`。
18. **AC-18 深度上限**：给定深度默认 1（可配 1–2），则 `depth === maxDepth` 的子 run 不再有委派工具；超过深度上限的请求被拒绝并说明。
19. **AC-19 预算与终止**：给定子 run 步数上限默认 12（1–50）、工具调用上限 60（1–200）、token 预算默认父剩余 50%，则超限时子 run 终止并显示原因（「已达步数上限」/「超出预算」），父可继续；单次根 run 累计子 Agent 上限 4，超出返回 `subagent_limit`；不静默截断。
20. **AC-20 父子取消**：给定父 run 运行中点「停止运行」或关闭窗口，则先取消全部子 run（子终态 `cancelled`），再收尾父；无残留 controller/进程；取消子时挂起审批被取消，子 run 不再执行。
21. **AC-21 用量观测**：给定含子 Agent 的父 run，则父 `stream-end.usageTotal` 含子 run 用量；子卡片显示 token；运行记录含子 run 用量汇总；子 Agent 用量不重复计入父。
22. **AC-22 重启对账**：给定子 run 运行中杀应用，则重启后父子 run 均标 `interrupted`，父消息卡片显示「已中断」；子 run 不生成独立对话消息；`continueFromRunId` 传子 runId 返回 `subagent_not_continuable`。
23. **AC-23 数据兼容与回滚**：给定 v2.3.0 的 `chats`、run 记录与导出 JSON，则升级后旧数据可读、旧字段不删；新增字段只增不改；`schemaVersion` 仍为 2；关闭开关后行为回到 v2.3.0；回滚到 v2.3.0 时未知字段被忽略、父子 run 记录仍可只读查看、不崩溃。

---

## 5. 数据兼容

| 数据 | v2.4 变化 | 兼容策略 |
|---|---|---|
| `run-header` | 新增可选 `parentRunId`/`rootRunId`/`depth`/`name`/`outputSchema`/`task`；`v` 仍为 1 | 只增不改；旧 run 无字段读取兜底 `depth:0`/`parentRunId:null`/`rootRunId:runId`；不批量改写 |
| 子 run 记录 | 复用 `RunStore` 与现有 JSONL；父 run 新增 `subagent-start`/`subagent-end` 两条记录类型 | 旧版本遇到未知 `type` 忽略；子 run 独立文件 |
| 索引 | run 条目新增 `parentRunId`/`rootRunId`/`depth`/`name` | 旧条目缺字段按根 run 处理；`listRuns` 默认不列子 run |
| Agent 消息摘要 | 新增可选 `subagents`（≤4KB） | 旧消息无该字段按无子 Agent 渲染；`boundSummary` 64KB 内优先保留紧凑字段 |
| 事件 | 新增 `agent-subagent-start`/`update`/`end`；`agent-limit` 复用 | 旧渲染层忽略未知事件（现有 `default` 分支） |
| 设置 | `settings.agent` 新增 `subagents` 段（`enabled` 默认 false、并发/深度/预算） | 旧设置缺字段走默认值；`get-settings` 只回投影；不进入导出 |
| 导出 / 导入 | `schemaVersion` **保持 2** | 子 run 不产生对话消息，导出不含子 run 文件；导入忽略未知字段 |
| 回滚 | 回滚到 v2.3.0 | 新字段被忽略；父 run 记录仍可读；子 run JSONL 保留但不在旧 UI 显示；不丢数据 |

**回滚要求**：关闭 `subagents.enabled` 即完全回到 v2.3.0 行为；回滚到 v2.3.0 后现有对话、run 记录可读，含子 Agent 的父消息按普通消息渲染，不崩溃。

---

## 6. UI 入口清单

| 位置 | 元素 | 说明 |
|---|---|---|
| 设置页 → Agent | **子智能体开关**（默认关） | 关闭时无委派能力；说明写清「开启后模型可委派子任务，会额外消耗 token」 |
| 设置页 → Agent | 并发上限（1–4，默认 2）、深度上限（1–2，默认 1） | 与开关同区；超限提示 |
| 设置页 → Agent | 子步数上限（12）、工具调用上限（60） | 可显示默认值并可调；token 预算显示「父剩余 50%」说明 |
| 时间线（过程块内） | 子 Agent 卡片（`details.agent-subagent-card`） | 标题行：名称 + 任务摘要 + 状态徽标 + 耗时 + token；展开：完整任务、权限徽标（含「已收紧」）、最终输出、「查看完整记录」 |
| 时间线状态行 | 「正在等待子 Agent（1/2 运行中）」/「等待审批（子 Agent「name」）」 | 复用现有状态行 |
| 审批弹窗 `#agent-approval-modal` | 现有卡片 + 子 Agent 来源标注 | 标题/字段显示「子 Agent「name」（第 N 层）」；决定仍只有「允许一次 / 拒绝」 |
| 审批弹窗（`subagent` 启动） | 名称、任务摘要、请求档位、预计预算、工作区 | 复用同一弹窗，新增字段 |
| 运行记录查看器 | 子 run 记录入口（从子卡片打开） | 默认列表不列子 run；按需展开 |
| 时间线「收起全部」 | 现有按钮 | 选择器包含 `details.agent-subagent-card` |
| 外部引擎对话 | 不注入委派工具 | 引擎菜单/说明写清「外部引擎使用自身 multi-agent，不提供本客户端子 Agent」 |

---

## 7. 测试要点

1. **单测**：权限收紧矩阵 3×4 全组合、子档位永不为 `full-auto`、父只读时子无 ask 工具成功执行；并发/深度/单根上限/重名拒绝、`drainDescendants` 子优先顺序；预算预留/结算/退回与超限终止；run-header 新字段读写与旧数据兜底、`RECORD_TYPES`、`listRuns` 过滤；父子都 running 的恢复对账与 `subagent_not_continuable`；`output`/`diagnostic` 有界与 `outputSchema` 校验失败；审批归属与串号防护。
2. **Electron E2E**（新增 `npm run test:subagent`）：父委派 1 个子任务 → 子卡片 → 子完成 → 父最终回答与落盘还原；父 full-auto → 子收紧 standard 并逐次审批；父只读 → 子写被拒；并发第 3 个返回 `concurrency_limit`；`maxDepth:1` 子无委派工具；取消父 → 子也 cancelled 且无残留；子审批卡带来源；子超步 `max_steps` 父继续；崩溃恢复父子都 interrupted。
3. **回归（发布门槛）**：`npm test`（54 套件 / 759 项基线只增不减）、`test:electron` 60、`test:agent` 48+1+3、`test:stress` 7+1、`agent-only` 27；同步更新 `docs/test-change-log-v2.md`。
4. **安全评审（独立）**：权限继承、工作区边界、审批归属、子结果脱敏、取消竞态、外部引擎不混用。
5. **回滚验证**：关闭开关后跑 v2.3.0 验收用例；装回 v2.3.0 打开 v2.4 数据不崩溃。
6. **手工走查**：长任务委派（并行调研/代码审查）的真实体验、审批疲劳、卡片可读性。

---

## 8. 人力估算与风险

**估算（单人净开发，含单测）**：

| 阶段 | 内容 | 人日 |
|---|---|---:|
| A | 数据与运行时骨架（driver 抽取、header、父子索引、取消骨架、开关） | 3–4 |
| B | 委派工具与权限继承（4 工具、收紧矩阵、审批归属、结果有界） | 3–4 |
| C | 嵌套 UI 卡片（事件、卡片、历史还原、状态行、收起全部、记录查看） | 2–3 |
| D | 预算与观测（并发/深度/预算、取消级联、用量汇总、设置项） | 2–3 |
| **合计** | | **10–14** |

加独立验收、UI 走查、安全评审、发布约 2 人日。A→B→C→D 串行；C 与 D 在 B 完成后可并行（C 改渲染层、D 改主进程预算）。

| 风险 | 影响 | 缓解 |
|---|---|---|
| 权限被放大 | 安全事故 | 更严格者胜、`full-auto` 永不继承、子不能换/扩工作区、审批标注来源、专门安全用例 |
| 父子取消不彻底 | 子 run 残留、后台烧 token | 子优先 drain + 2s 超时强杀；`shutdownAgentRuns` 先 drain；退出/窗口销毁钩子；测试断言无残留 |
| token 与成本翻倍 | 用户账单超预期 | 默认关闭；`subagent` 启动审批展示预计预算；token 预算父剩余 50%；实时用量与父汇总 |
| 审批风暴 | 弹窗连出、用户疲劳 | 子上限 standard 逐次审批；启动委派本身一次审批；「停止运行」一键全停；卡片标来源 |
| 上下文膨胀 | 父上下文被挤爆 | 子结果有界（output ≤8000 字、diagnostic ≤4096 字节）；完整内容只进子 JSONL |
| 用户看不懂「谁在做什么」 | 信任下降 | C 阶段强制嵌套卡片 + 状态 + 归属；无 UI 不发布 |
| `loop.js` 拆分回归 | 现有 759 项测试红 | A 阶段只做等价重构，先跑全量回归再进 B；driver 显式 ctx，不读模块级可变状态 |
| 恢复复杂度 | 重启后父子不一致 | 父标 interrupted 时补标子；不为子单独生成消息；不支持子 run 继续执行 |
| 子 Agent 读父上下文 | 越权 | 默认 `fork:false`；只给 systemContent + task |

---

## 9. 回答路线图待确认项

> 路线图 §6.5 与 §5 遗留的 3 个子 Agent 小项；架构 §12 的 4 个未决问题一并回答。

1. **A 阶段「无 UI 后端能力」是否允许先合入主线默认关闭？** → **允许（但不得对外发布）**。v2.4 已是独立版本，A/B 阶段可增量合入 `master`、开关默认关闭、仅内部试用；**C（嵌套 UI）完成前不发布 v2.4**。与之前「不把 A 拆进 v2.3」不矛盾：那时是跨版本拆，现在是 v2.4 内部阶段。理由：A/B 默认关闭且无行为变化，早合入能尽早发现 `loop.js` 拆分回归；但无 UI 不发布（用户看不见却在付 token）。
2. **子 Agent 是否允许用户手动创建（不只模型自主）？** → **v2.4 不做，先只做模型自主委派**。手动创建需要新的任务输入 UI、子 Agent 列表与管理、权限选择，成本高且价值待验证；当前用户仍通过 `subagent` 审批卡把关（能看到名称/任务/档位/预算）。若后续真实用户需要，再单列 v2.4.x。
3. **并发上限 1 还是 2？** → **默认 2，可配 1–4；深度默认 1，可配 1–2**。并发 1 等于只能串行，子 Agent 只剩「隔离上下文」的价值，失去「并行调研/独立审查」的核心价值；在默认关闭 + 启动审批 + 权限收紧 + 预算上限四重兜底下，2 是可接受的风险。深度默认 1，需要更深时用户可调到 2。
4. **委派工具默认 `ask` 是否太重？**（架构 §12 Q1）→ **保持 `ask`**。启动子 Agent 会花 token、可能触发写审批，必须让用户看到并确认一次；不做「同 root 后续 auto」。
5. **`maxDepth` 默认 1 是否够用？**（架构 §12 Q2）→ **默认 1**，可配 2；真实需求出现再评估。
6. **子卡片是否需要实时子输出流？**（架构 §12 Q3）→ **v2.4 不做**；只给摘要（状态/步数/最近工具/用量），子文本不混进父时间线；在「查看完整记录」里看。
7. **`subagent` 工具是否允许 `model` 参数？**（架构 §12 Q4）→ **不做**（属非目标「子 Agent 独立模型配置」）；成本优化后置。

---

## 10. 与其他文档的对应关系

| 文档 | 职责 | 与本文关系 |
|---|---|---|
| `docs/agent-v2.4-prd.md`（本文） | 要什么、不做什么、验收与优先级 | — |
| `docs/agent-v2.3-subagent-arch.md` | 子智能体技术方案（运行时、工具 schema、权限矩阵、预算、取消、数据、UI、阶段） | 技术细节以它为准；其「v2.3」即本 PRD 的 v2.4 |
| `docs/agent-v2.1-v2.2-roadmap.md` §6 | v2.4 版本归属与专项规划 | 范围一致；估算以架构 10–14 为准（路线图 9–15 为区间） |
| `docs/agent-v2.2-borrowed-designs.md` §4 | 借鉴依据（DSH SubagentRuntime / Codex multi_agent） | 一致：spawn 独立上下文、树形、父子取消、权限收紧 |
| `docs/agent-v2.3-prd.md` | 上一版 PRD（结构参考） | 本文沿用其章节风格与冲突裁决规则 |

**冲突裁决**：技术细节以 `agent-v2.3-subagent-arch.md` 为准；用户可见行为与验收以本 PRD 为准。若实现中发现与 AC 冲突，以 AC 为准并回写架构方案。

---

## 11. 待拍板（2 项，非阻塞）

1. **子 Agent 是否允许用户手动创建**（§9 Q2）？推荐**先只做模型自主委派**；若要手动创建，v2.4 需增加约 2–3 人日并单列小版本。
2. **A/B 阶段是否允许先合入 `master` 默认关闭**（§9 Q1）？推荐**允许**（不发布）；若不允许，A/B 需在独立分支等待 C 完成后再合并，周期不变但回归发现更晚。
