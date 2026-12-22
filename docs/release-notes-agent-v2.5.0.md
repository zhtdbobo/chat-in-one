# chat-in-one v2.5.0 发布说明

发布日期：2026-12-22 · 适用平台：Windows 10/11 x64 · 版本：v2.5.0

v2.5.0 的主题是「技能与上下文效率」：Skills 渐进披露（工作区/用户/内置技能目录，按需加载正文）、工具输出管理（超长结果落盘 + `read_spill`、旧结果确定性剪枝、重复调用提醒）、上下文压力可视化（预算事件/状态行/运行详情/85%/98% 警告），并清理 v2.4 子智能体遗留（单根上限可配置、预算池/节点/steerQueue/spawn 健壮性、审批工作区缓存、UI 低优先项）。安全评审 Go、独立验收复验通过、UI 走查通过。

## 更新内容

### 1. A 阶段：Skills 渐进披露

- **技能来源与优先级**：按顺序发现 `<workspace>/.chat-in-one/skills` > `<workspace>/.agents/skills` > `<userData>/skills` > `<appPath>/resources/skills`；同名技能只保留优先级最高者。支持 `<name>/SKILL.md` 与 `<name>.md` 两种形态（目录名/文件名须与 `name` 一致）；目录扫描 ≤200、深度 ≤2。
- **frontmatter**（轻量 YAML 子集）：`name`（kebab-case 1–48）、`description`（必填 1–500）、`whenToUse`（≤500）、`disable-model-invocation`（默认 false）、`user-invocable`（默认 true）；未知键忽略。文件 ≤256KB、frontmatter ≤8KB、正文 >64KB 按 UTF-8 边界截断并标 `truncated`。
- **渐进披露**：系统提示只注入技能目录（`[技能目录]` 段：`- name: description`，≤50 条 / ≤8KB，超出追加「其余 N 个技能未列出」）；模型调用 `skill({name})` 时才加载正文（≤64KB，带 `<skill_content>` 不可信数据边界）；技能正文**不执行任何脚本**，只作为文本内容。
- **路径安全**：每个根 `realpathSync.native` 为基，候选文件 realpath 后必须仍在根内（`skill_path_escape` 拒绝并忽略）；不跟随符号链接目录；`openSync` + `fstatSync` 校验普通文件、拒 NUL；技能条目异常记 `skill_entry_error` 不中断其他技能发现；发现失败发 `skill_discovery_failed` warn notice。
- **错误与记录**：缺 description / 名称非法 / 名称不匹配 / 超长 / 逃逸等进 `errors[]` 并忽略该技能，loop 对每条发 `skill_invalid` notice（≤20 条）；加载成功写 `skill-loaded` run 记录；发现可用项目（workspace）技能时每 run 发一次 `project_skills_loaded` info notice。
- **工具与设置**：`skill` 工具 `auto`/只读（readonly 档可用）；`settings.agent.skills = {enabled:true, disabled:[]}`；设置页新增「技能」页签（来源徽标、描述、模型可调用、启用开关、刷新、旧搭子只读区）；旧 `settings.skills` 搭子原样保留（主界面「搭档」切换不变）。
- **提示注入面提示**：工作区技能默认自动进入系统提示（与 `AGENTS.md` 同级），目录头与 `<skill_content>` 明确标记不可信；技能不改变权限/审批/沙箱规则。

### 2. B 阶段：工具输出管理

- **超长结果落盘（spill）**：工具结果 >24,000 字符时写入 `<runsDir>/spill/<runId>/sp-N.txt`（≤2MB，超限按 UTF-8 字节安全截断）；进入模型的消息改为有界视图（`_spilled:true`、`spillId`、`preview`、`hint`）；写 `spill` run 记录；spill 随 run 删除/对话删除/保留策略清理，启动对账清理孤儿 spill 目录。
- **`read_spill({id, offset?, limit?})`**：`auto`/只读工具，只读当前 run 的 spill 文件（`ctx.runId`/`ctx.spillDir` 由主进程注入，模型参数不可指定路径）；`limit` 默认 4000、夹紧 1–8000，`offset` ≥0，按 Unicode 码点切片并返回 `totalChars`/`eof`；错误码：`invalid_spill_id`（不存在或跨 run 的 spillId，统一不泄露其他 run 是否存在）、`outside_spill_dir`（路径穿越/绝对路径/NUL/归属校验失败/realpath 越界）、`invalid_arguments`；`read_spill` schema 首次 spill 成功后按需注入（初始不注入，避免占用 8K 窗口预算）。
- **确定性剪枝**：每步 `fitBudget` 前对**旧**工具结果 >8,192 字符者做头 4,096 + 尾 1,024 + 截断标记（`…[已裁剪：旧工具结果原文 N 字符…完整内容保存在运行记录中]…`）；**最新一步不剪**；代理对安全（不拆 emoji）；不改 `tool_call_id`/配对/数组长度；写 `pruned` run 记录。
- **重复调用提醒**：同一工具同一参数重复调用在 3/5/8 次时各提醒一次（`repeat_tool_call` notice，模型可见）；排除 `todo_write`/`list_agents`/`send_message`/`interrupt_agent`/`skill`；只提醒不拦截。
- **UI**：工具卡显示 spill / pruned / repeat 徽标与说明、spillId、「查看完整结果」；运行记录查看器显示输出统计（spill/pruned 次数与释放字符数）；下载按钮在无 `exportAgentToolResult` IPC 时禁用（见已知限制 U-10）。

### 3. C 阶段：上下文压力可视化

- **`agent-context-budget` 事件**：每步 `fitBudget` 后构建预算 payload（`step`、`estimatedInput`、`outputReserve`、`toolSchemaTokens`、`contextWindowTokens`、`limitTokens`、`remaining`、`percent`、`actions`、`prunedCount`、`spilledCount`、`oldResultsTrimmed`、`unknownWindow`）；限频发送（首步 / percent 差 ≥2 / actions 变化 / 窗口变化 / unknownWindow 变化）；写 `context-budget` run 记录。
- **状态行**：显示「上下文 ~N% · 已裁剪 M 处旧结果」；未知窗口显示「上下文：未知窗口」；外部引擎显示「Codex 用量（thread 差分）」口径（`stream-end.external.usageAccounting:'thread-delta'`）。
- **运行详情「上下文」区块**：内置与外部口径、上下文预算/裁剪动作/剩余 tokens、spill/pruned 统计；85% / 98% 阈值每 run 各警告一次。
- **`fitBudget` 行为与 v2.4.0 完全一致**：只增观测字段（`actions`/`oldResultsTrimmed`），26 组快照逐项对比 26/26 一致（AC-17）；不做自动摘要压缩。

### 4. D 阶段：v2.4 遗留清理

- **单根累计子 Agent 上限可配置**：新增 `settings.agent.subagents.maxSubagentsPerRun`（1–8，默认 4，设置页第 6 个字段）；超限仍在审批前返回 `subagent_limit`。
- **V24-4..V24-8 修复**：预算池 `getBudgetPool`/`releaseBudgetPool` 接入生产路径（root finally 释放）；`resolveNode` 去掉裸 subagentId 全局回退（只认 key 或显式 rootRunId）；`steerQueue` 上限 16 条 / 32KB（超出返回 `steer_queue_full`，不静默丢弃）+ 根结束 `releaseRoot` 清理节点/树；`spawn` 外层 try/catch/finally（异常时取消预算预留、子 run 标 error、释放 controller）；子审批 orphan 兜底使用缓存的工作区快照（`subagentWorkspaceCache` 按 `${parentRequestId}|${subagentId}` 键，V25-5 修正跨对话串键）。
- **UI L-01..L-03 修复**：收起全部按钮 `title` 提子卡片；截断提示/名称截断口径与规格对齐。
- **子 run `max_steps` 的 `agent-limit`**：子 run 达到步数上限时发 `agent-limit{kind:'max_steps', scope:'subagent', subagentId}`（v2.4 观察 O2）。

### 5. 安全评审与修复（v2.5，Go：0 阻断 / 2 应修 / 5 建议）

- 安全评审 `docs/reviews/security-review-v2.5.md`：**Go**（无阻断项）；**V25-1..V25-7 全部已修**：
  - V25-1（应修，中低危）：`skills.js` 用不存在的 `root.realPath` 导致任何符号链接/junction 抛错、全部技能静默失效、逃逸检查成死代码、单测空跑 → 已改 `isSameOrInside(rootReal, real)`，条目级 try/catch 记 `skill_entry_error`，loop catch 发 `skill_discovery_failed` notice，单测修正为真实 junction 断言；
  - V25-2（应修，低危）：子 run 首次 spill 后 `read_spill` schema 重复注入、追加后 token 估算未更新 → 子 `childSchemas` 过滤、loop push 前查重、增量更新 `effectiveToolSchemaTokens`；
  - V25-3（建议）：`readSpill` 的 `eof` 在代理对下提前为 true 且每次 `Array.from` 整文件 → 新增 `sliceCodePoints` 单次扫描、代理对安全；
  - V25-4（建议）：`read_spill` 跨 run 存在性侧信道（1-bit）→ 移除兄弟目录扫描，跨 run 与不存在统一返回 `invalid_spill_id`（`outside_spill_dir` 仅留给路径穿越/归属失败/realpath 越界）；
  - V25-5（建议）：`subagentWorkspaceCache` 裸 id 键跨对话串工作区 → 改为 `${parentRequestId}|${subagentId}`；
  - V25-6（建议）：工作区技能默认进入系统提示无可见提示 → 每 run 发一次 `project_skills_loaded` notice + 设置页说明；
  - V25-7（建议）：`cleanupSpillDir` 未接入清理路径、`discoverSkills` 缓存命中仍全量扫描 → 接入 `session.js` 三个清理路径，缓存命中仅做轻量 stat 校验。

### 6. UI 走查与验收

- **UI 走查** `docs/reviews/ui-v2.5-review.md`：通过；六块界面（技能设置页、spill/prune 工具卡、上下文状态行、运行详情上下文区块、子 Agent 设置第 6 字段等）按规格落地；11 项 UI/UX 缺陷（0 高 / 2 中 / 9 低），**9 项已修**，U-10（下载按钮无 IPC 时 disabled + title）与 U-11（数字字段原生 min/max 校验先于自定义中文校验）低优先未修。
- **独立验收** `docs/agent-v2.5-acceptance-report.md`（§9 复验）：**通过**；23 条 AC — **通过 21 条、部分通过 2 条（AC-21、AC-22）、未通过 0、未验证 0**；无阻断/应修缺陷；复验新增 6 项用例后最终 78 套件 / 1091 项全绿。
- 新增测试：`agent-skills.test.js`、`agent-skills-loop.test.js`、`agent-skills-ui.test.js`、`agent-spill.test.js`、`agent-output-policy.test.js`、`agent-output-loop.test.js`、`agent-output-ui.test.js`、`agent-context-budget.test.js`、`agent-v2.5-acceptance.test.js`、`agent-v2.5-ipc-acceptance.test.js` 等。

### 7. 数据兼容与旧行为

- `schemaVersion` 仍为 2；旧 chats / run 记录 / 导出可读，旧字段不删，新增字段只增不改。
- 旧 `settings.skills`（搭档/预设 system prompt）原样保留，主界面「搭档」切换不变；新增 `settings.agent.skills = {enabled:true, disabled:[]}`。
- 旧 `settings.agent.subagents` 缺 `maxSubagentsPerRun` 时默认 4（clamp 1–8）；设置页子智能体 6 字段。
- 旧 run 记录无 `spill`/`pruned`/`context-budget`/`skill-loaded` 记录时读侧无影响；旧工具结果仍完整保留在 run JSONL；spill 文件为新增目录，旧 run 无 spill。
- 关闭 `skills.enabled` 时不注入技能目录、不注册 `skill` 工具（回退到 v2.4.0 行为）；剪枝/上下文可视化只影响新 run 的模型视图与展示，不改变 `fitBudget` 结果。

## 移除的功能 / 变更

1. 无移除的既有功能；v2.4.0 的子智能体、v2.3.0 的模型接入层/MCP v2.2/沙箱/外部引擎、工作区化侧边栏、todo 只读清单、审批打磨等全部沿用。
2. **新增**：`skill`、`read_spill` 内置工具（auto/只读）；`skill-loaded`、`spill`、`pruned`、`context-budget` run 记录；`agent-context-budget` 事件；`settings.agent.skills`、`settings.agent.subagents.maxSubagentsPerRun`；设置页「技能」页签。
3. **行为变更**：工具结果 >24,000 字符时模型看到的是 spill 视图 + `read_spill`；旧工具结果 >8,192 字符在后续步骤被确定性剪枝（run 记录仍完整）；同工具重复调用 3/5/8 次会提醒；上下文状态行显示百分比与裁剪数。
4. **工具 schema**：`read_spill` 仅在首次 spill 成功后注入；子 run 的 `childSchemas` 过滤 `read_spill` 后由父/子首次 spill 按需注入（去重）。
5. **单根子 Agent 上限**：从硬编码 4 改为 `maxSubagentsPerRun`（1–8，默认 4）。

## 兼容与旧数据

| 旧数据 / 行为 | v2.5.0 行为 |
|---|---|
| 旧 `settings.agent` 无 `skills` | 默认 `{enabled:true, disabled:[]}`（`initStore` 补默认） |
| 旧 `settings.skills`（搭子/预设 system prompt） | 原样保留；主界面「搭档」切换不变；设置页旧搭子只读区展示 |
| 旧 `settings.agent.subagents` 无 `maxSubagentsPerRun` | 默认 4（clamp 1–8）；6 字段白名单 |
| 旧 run 记录（无 `spill`/`pruned`/`context-budget`/`skill-loaded`） | 读侧正常；旧 run 无 spill 目录；旧工具结果完整 |
| 旧工具结果（模型消息） | 新 run 中旧结果 >8,192 字符在后续步骤被剪枝（run JSONL 保留完整原文） |
| 旧技能（内置/用户目录） | 按新目录优先级发现；无 frontmatter 的旧 `SKILL.md` 缺 `description` 会被忽略并提示 `skill_invalid` |
| 旧子 run 数据 | 不受影响；`maxSubagentsPerRun` 只影响新 run 上限 |
| 旧导出 JSON | 沿用 v2.4 兼容；`schemaVersion: 2`、旧字段保留 |
| 回滚到 v2.4.0 | 旧版忽略 `skills`/`spill`/`pruned`/`context-budget`/`maxSubagentsPerRun` 等新字段与目录；技能页/上下文区块不显示；spill 文件为孤儿目录（保留策略/手动清理）；未实测二进制回滚 |

## 升级注意

- 从 v2.4.0 升级：已有配置、对话、API Key、MCP 服务器、工作区、run 记录沿用；`settings.agent.skills` 默认开启（`enabled:true`）。
- **技能默认开启**：工作区根下的 `.chat-in-one/skills/` 与 `.agents/skills/` 中的技能会自动进入模型可见技能目录（只注入 name+description，≤50 条/8KB），模型可调用 `skill({name})` 加载正文（≤64KB）。克隆/打开不可信仓库前请留意（与 `AGENTS.md` 同级提示注入面）；可在设置页「技能」关闭总开关或禁用单个技能。
- **工具输出管理**：超长工具结果落盘到 `<userData>/agent-runs/spill/<runId>/`（明文，与 run JSONL 同信任边界，≤2MB/文件）；旧结果 >8,192 字符会被剪枝，模型看到头 4,096 + 尾 1,024 + 提示，完整内容仍在运行记录中，可通过 `read_spill` 读取当前 run 的 spill。
- **上下文压力**：状态行/运行详情新增上下文预算百分比、已裁剪数、85%/98% 警告；`fitBudget` 结果与 v2.4.0 完全一致（不自动摘要压缩）。
- **子智能体**：设置页新增第 6 个字段「单次任务累计子 Agent 上限（1–8，默认 4）」；此前固定 4，升级后可按需调整。
- 升级前建议备份 userData（`settings`/`chats`/`agent-runs`）。

## 回滚注意

- 数据层：v2.5 新增 `settings.agent.skills`、`settings.agent.subagents.maxSubagentsPerRun`、run 记录 `skill-loaded`/`spill`/`pruned`/`context-budget`、事件 `agent-context-budget`、`project_skills_loaded`/`skill_discovery_failed`/`repeat_tool_call` notice、spill 目录 `<runsDir>/spill/<runId>/sp-N.txt` 等；不删除旧字段、不重写历史数据；`schemaVersion` 仍为 2。
- 回滚到 v2.4.0：可安装 v2.4.0 安装包；旧版忽略新字段/新记录类型/新目录；技能页与上下文区块不显示；`fitBudget` 行为与 v2.5 一致；spill 目录成为孤儿目录（可手动清理或保留策略覆盖）；未实测二进制回滚。
- 无 `CHAT_IN_ONE_AGENT_ONLY` 之类运行时回滚开关；回滚只能安装旧版或回退代码重新打包。
- 自动更新不会自动降级：`latest.yml` 仍指向 v2.5.0 时已升级用户不会自动退回；如需停止扩散，需处理 v2.5.0 Release。
- 版本号要求：`latest.yml` 的 `version: 2.5.0` 必须严格大于 2.4.0，且 sha512/size 与安装包一致。

## 已知限制

- **AC-21（部分通过）**：`agent-subagent-update` 节流事件仍未写 run JSONL（仅事件；`RECORD_TYPES` 无 `subagent-update`，v2.4.x 清理已定不做）。
- **AC-22（部分通过）**：深度 2 孙 Agent 预算结算仅 loop 单测（无 Electron E2E）；v2.3.0 二进制回滚实测未做。
- **UI 低优先未修**：U-10 下载按钮在无 `exportAgentToolResult` IPC 时显示为 disabled + `title`（视觉仍接近可点击链接，键盘/触摸不可达 title）；U-11 数字字段（含 `maxSubagentsPerRun`）的浏览器原生 `min/max` 校验会先于自定义中文校验（既有所有数字字段同一模式）。
- **技能提示注入面**：技能默认开启，工作区技能自动进入系统提示（只注入 name+description，正文按需加载），与 `AGENTS.md` 同级；技能不改变权限/审批/沙箱，但不可信仓库可影响模型可见内容（V25-6 已加 `project_skills_loaded` 提示）。
- **spill 明文**：spill 文件为明文，与 run JSONL 同信任边界（userData 本机保留 200 run / 30 天）；不额外加密。
- **剪枝丢失旧输出细节**：模型视图中的旧工具结果 >8,192 字符被剪枝为头 4,096 + 尾 1,024 + 标记；完整内容仍在 run JSONL，模型可用 `read_spill` 读取当前 run 的 spill（仅当前 run）。
- **v2.4 遗留（V25 之外，沿用）**：外部引擎 Codex/DSH 的 standard 档仍只读（`permissionModes:['readonly']`）；Windows 沙箱 `enforcement:'partial'`（仅限制工作区写入，读取与网络不受限，不是完整沙箱）；M3 推理/compat/协议感知发现未开工；MCP 资源工具/instructions 注入/导入导出、旧式 SSE transport 未做；Responses/Anthropic 适配器未做；安全建议 G1–G7（v2.3）未修；V24-1 口径例外（只读父下委派控制工具仍弹审批）沿用。
- **覆盖缺口（非缺陷）**：无打包版安装/升级/回滚实测；无真实模型技能/委派体验走查；无 v2.5 专属 Electron E2E（以 loop/渲染器单测 + 七条全量回归覆盖）；`agent-subagent-update` 未写 run JSONL。
- **继承 v2.4.x 边界**：仅 Windows x64、未签名（SmartScreen）；非 OpenAI 兼容原生协议降级；上下文估算启发式；运行记录/聊天摘要本机明文；MCP 本地服务器需原生确认（非沙箱）；provider `apiKeyEnv` 已移除。

### 安全提示与接受风险（沿用 v2.4.0）

- 内置 `run_command`、MCP 本地服务器、外部引擎（Codex/DSH）均不是完整沙箱：Windows 沙箱执行器仅限制工作区写入（`enforcement:'partial'`，`unenforced:['network','read']`），读取与网络不受限；沙箱不可用时 fail-closed `SANDBOX_UNAVAILABLE`。
- 技能目录与正文、`AGENTS.md`、工具输出、网页抓取内容均按不可信数据处理；工作区技能默认自动进入系统提示，与 `AGENTS.md` 同级提示注入面；`skill` 只加载文本不执行脚本；`fetch_url` 自动抓取残余外发等既有接受风险沿用。
- 子 Agent 不是独立信任边界（同用户/同工作区/同明文记录）；全自动不是安全模式；审批无超时与用户社会工程、运行记录/聊天摘要本机明文、Windows 进程树与终端语义残余、DNS/网络环境残余、过宽工作区、强制退出/崩溃不清理等既有接受风险沿用。
- 外部引擎由用户本机安装与登录，chat-in-one 不读取、不转发其 API Key；外部引擎仅只读。

## 验证命令与结果（2026-12-22 实测）

> 执行前 `$env:ELECTRON_RUN_AS_NODE = $null`。

| 命令 | 实测结果 | 说明 |
|---|---|---|
| `npx jest --ci --runInBand` | **78 suites / 1091 tests 全通过**（exit 0） | Jest 全量（含 v2.5 A/B/C/D、安全/UI 修复、独立验收 39 项） |
| `npm run test:subagent` | **main 9 + crash 1 + verify 1 全通过**（exit 0） | 子智能体 Electron E2E |
| `npm run test:electron` | **73 项全通过**（exit 0） | 渲染器 smoke |
| `npm run test:agent` | **main 48 + crash 1 + verify 3 全通过**（exit 0） | 内置 Agent 端到端 |
| `npm run test:stress` | **7 + 1 全通过**（exit 0） | 长文本压力 + Agent 50 步长任务 |
| `npm run test:agent-only` | **27 项全通过**（exit 0） | v2.1/v2.1.1 独立验收 |
| `npm run test:external` | **13 项全通过**（exit 0） | 外部引擎 Electron E2E |
| `npm run dist` | **成功**（本次直接成功，未触发 EBUSY）：`chat-in-one-Setup-2.5.0.exe`（116,148,197 字节）、`chat-in-one-Setup-2.5.0.exe.blockmap`（121,528 字节）、`latest.yml`（351 字节，version 2.5.0，sha512 一致） | Windows NSIS x64 安装包；详见检查清单「实际构建产物」 |

- 数据来源：`docs/agent-v2.5-acceptance-report.md` §9（复验）、`docs/reviews/security-review-v2.5.md` §7、`docs/reviews/ui-v2.5-review.md`、`docs/agent-v2.5-{a,b,c}-notes.md`、`docs/agent-v2.5-fix-notes.md`、`docs/agent-v2.4.x-cleanup-notes.md`。

## 安装说明

- 下载 `chat-in-one-Setup-2.5.0.exe` 运行安装（Windows 10/11 x64）。
- 已安装 v2.4.0 的用户：打开「关于 → 检查更新」应能看到 v2.5.0 并下载、重启安装（仅打包版生效；更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示；升级前建议备份 userData。
- 技能默认开启：可在「设置 → 技能」查看来源/描述、启用/禁用单个技能或关闭总开关；工作区技能与 `AGENTS.md` 同级提示注入面。
- 完整发布流程与校验见 `docs/release-checklist-agent-v2.5.0.md`。
