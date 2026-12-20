# chat-in-one v2.4 D 阶段（预算与观测）实施记录

- 日期：2026-12-20
- 基线：HEAD `f3a2cea`（C 阶段已提交；v2.3.0 已发布）
- 依据：`docs/agent-v2.4-arch.md` §5（上限常量/预算池/并发闸门）、§6（取消与恢复/重启对账/取消竞态）、§7.4、§9 D 行、§10.1；`docs/agent-v2.4-prd.md` AC-17..AC-23；`docs/agent-v2.4-b-notes.md` §5、`docs/agent-v2.4-c-notes.md` §5
- 约束：只做 D（不重做 B/C 的委派工具、权限矩阵、卡片 UI）；不改 `package.json` version；不 git commit；不动 `release-notes-v1.2.5.md`

## 1. 改动文件

新增：
- `src/js/main/agent/subagents/budget.js` — 父子共享预算池（steps/toolCalls/tokens；acquire/release/record/settle/reserveChild/settleChild/cancelChild/exhausted/snapshot；getBudgetPool/releaseBudgetPool/resetBudgetPools）
- `test/unit/agent-subagent-budget.test.js` — 6 项（池预留/结算/退回/超限；子工具调用超限 `budget_exceeded` 父继续；父 `usageTotal` 含子用量且不重复；池上限/step 预留）
- `test/unit/agent-subagent-recovery.test.js` — 12 项（父子都 running → 都 interrupted + 子 `reason:'parent_interrupted'`；父已结束的子仍标 interrupted；`reconcileChats` 子不生成消息且父消息还原子卡片；`buildRunSummary` 子状态；`continueFromRunId` 子 runId → `subagent_not_continuable`；`drainDescendants` 取消子挂起审批；并发/深度/单根上限与 `budget_exhausted` 前置闸门；关闭开关回 v2.3.0 + 旧记录/未来字段可读；设置仍 5 字段）
- `docs/agent-v2.4-d-notes.md`（本文）

修改：
- `src/js/main/agent/subagents/runtime.js` — 每 root 一个预算池（`host.budgetPool` / `shared.budgetPool` / 按设置自建）；`spawn` 前 `reserveChild`（steps/toolCalls/tokens 50%）并在失败/注册失败时 `cancelChild`；`checkSpawn` 增加预算前置检查（`budget_exhausted`，在审批卡之前）；子 ctx 增加 `budget{pool,owner:'child',toolCallsLimit,tokenBudget,stepsLimit}` 与独立 `usageTotal`；子终态映射支持 `budget_exceeded`（stopReason/status/error.code/diagnostic）；`settleChild` 结算实际步数/工具调用；父 `shared.usageTotal` 一次性 `addUsage(child usageTotal)`；子 `agent-limit` 事件转发到根 requestId；子 runtime 传递 `budgetPool/maxSteps` 与 `shared.usageTotal`
- `src/js/main/agent/loop.js` — 新增 `budget` ctx 字段（关闭时不创建池，路径与 v2.3.0 一致）；父 run 每步/每工具调用向池 `record`；子 run 步首检查 token 预算、每次工具调用检查 `toolCallsLimit`（第 N+1 个返回 `budget_exceeded` 并终止，不静默截断）；`stopForBudget` 发 `agent-limit{kind:'budget_exceeded',scope:'subagent',subagentId}` + notice + run 记录；`max_steps`/`max_tool_calls` 的 `agent-limit` 在子 run 带 `scope/subagentId`；`stepsUsed` 写入 runState 供结算；`continueFromRunId` 在 chat 归属校验前先拒绝子 run（`subagent_not_continuable`），diagnostics 保留该 code；`stream-end.usageTotal` 因父 usageTotal 被 runtime 汇总子用量而包含子用量
- `src/js/main/agent/session.js` — `_loadIndexInternal(markStale)` 增加 stale 集合 + `hasInterruptedAncestor`：父子同批 running 时子 `run-end{status:'interrupted', reason:'parent_interrupted'}`，父已 interrupted 的子也带该 reason，无父者不带；`buildRunSummary` 汇总 `subagent-start/subagent-end` → `agent.subagents`（≤4KB，父非 completed 时把仍 running 的子标 interrupted/cancelled/error）；`reconcileChats` 合并子卡片状态/用量/耗时到父消息（保留已有 outputPreview/diagnostic）
- `src/js/agent.js` — `agent-limit` 保留 `scope/subagentId` 并在子卡片写 `limitKind`（既有）；`agent.subagents` 事件状态机（C 已有，D 确认）
- `src/js/agentUi.js` — 子 Agent 的 `agent-limit{scope:'subagent'}` 不再触发父「任务已停止」提示（父仍在运行），仍更新子卡片 `limitKind`；子卡片 9 态含 `budget_exceeded`（C 已有）
- `test/unit/agent-subagent-loop.test.js` — +3 项 D（第 3 个并发 `concurrency_limit` 且不弹审批父继续；父 abort → 子 cancelled、挂起审批取消、不写文件、`getActiveAgentRunCount()` 归零；`depth===maxDepth` 子无委派工具且 `depth_limit` 拒绝），共 13 项
- `test/unit/agent-subagent-ui.test.js` — +1 项 D（`syncNotices` 忽略 `agent-limit{scope:'subagent'}`，父自身 limit 仍提示且不重复），共 24 项
- `test/electron/agent-subagent.cjs` — 改为 orchestrator → main/crash/verify 三阶段；main 新增 `budget:child-exceeds-tool-budget`、`concurrency:third-spawn-rejected`、`cancel:parent-stop-cancels-child`（共 9 项）；crash 阶段真实崩溃（父子都 running + 子挂起审批）；verify 阶段 `markInterruptedRuns` → 父子 interrupted + 子 `reason:'parent_interrupted'` + 子审批 cancelled + 不写文件 + 子无独立消息 + 父消息子卡片 interrupted + `continueFromRunId(child)` → `subagent_not_continuable` 且不建新 run
- `docs/test-change-log-v2.md` — 追加 v2.4 D 章节

## 2. 实现摘要

### 2.1 预算池（`subagents/budget.js`）
- `createBudgetPool({rootRunId, maxSteps, subagentMaxSteps, maxSubagents, maxToolCalls, tokenLimit})`：
  - `steps` 上限 = 父 `maxSteps` + `subagentMaxSteps × maxSubagents`（架构 §5.2）；
  - `toolCalls` 上限 = `MAX_TOOL_CALLS_PER_RUN`（200）；
  - `tokens` 上限 = 模型 `contextWindowTokens`（未声明则不限）；子 run 每次 `reserveChild` 预留「父剩余 × 50%」。
- 预留式：`reserveChild({steps,toolCalls})` 同时预留 steps/toolCalls/token（tokens 取剩余 50%），任一不足整体失败且回滚已预留部分（返回 `{ok:false, code:'budget_exhausted', kind, limit, used, reserved, available, message}`）；`settleChild` 释放预留并记录实际用量；`cancelChild` 只释放不记用量。
- `record(kind, amount)` 只记实际用量（父 loop 每步 `steps`、每次工具调用 `toolCalls`、每次模型响应 `tokens`）；`exhausted()` 返回首个用满的 kind 或 null；`snapshot()` 供观测/测试。
- 池只在一个 root run 内共享：`loop.js` 在 `delegationAllowed` 时创建 `createBudgetPool({rootRunId: run.runId, maxSteps, tokenLimit: validContextWindow})` 并传给 runtime 的 `budgetPool`/`shared.budgetPool`；子 runtime 复用同一池；关闭开关时不创建池（行为与 v2.3.0 逐字节一致）。
- 单根累计上限 `DEFAULT_MAX_SUBAGENTS_PER_ROOT=4`（沿用 `runtime.js` 硬编码，B 阶段已定；不新增设置字段，5 个白名单字段不变）。

### 2.2 闸门强制（AC-17/18/19）
- 并发（AC-17）：`runtime.checkSpawn` 用 `manager.listSubagents(rootRunId)` 统计 `status==='running'` 的节点，`>= maxConcurrent`（默认 2，设置 1–4）返回 `concurrency_limit`（不排队、不弹审批）；同 root 重名 `duplicate_subagent_name`；累计 `>=4` 返回 `subagent_limit`；预算不足返回 `budget_exhausted`（均在审批卡之前）。
- 深度（AC-18）：`depth >= maxDepth` 返回 `depth_limit`；`childCanDelegate = enabled && childDepth < maxDepth`，`depth===maxDepth` 的子 run 不注入 4 个委派工具（B 已有，D 补 loop 级测试：父/子有、孙无；子 runtime 在 depth 2 拒绝 `depth_limit`）。
- 预算（AC-19）：
  - 子 run 工具调用：loop 在每次工具调用准备阶段检查 `runToolCalls >= budget.toolCallsLimit` → 该调用 `readyError={code:'budget_exceeded'}`，本轮结束后子 run 以 `stopReason/status:'budget_exceeded'` 终止，发 `agent-limit{kind:'budget_exceeded',scope:'subagent',subagentId}` + `agent-notice` + 子 run `run-end`，父继续；
  - 子 run token：每步开头检查 `budgetTokensUsed > tokenBudget` → 终止并说明；
  - 子 run 步数：`maxSteps = subagentMaxSteps` 已生效（B），超限 `max_steps` + 「已达步数上限」；
  - 不静默截断：`checkSpawn` 与 `reserveChild` 都显式失败返回 `budget_exhausted`；`stopForBudget` 写入 `finalText`、notice、run 记录。
- 子 run 预算结算：`runtime.spawn` 结束时 `settleChild(reservation, {steps: state.stepsUsed, toolCalls: state.runToolCalls})`；token 用量由每步模型响应 `record('tokens')` 记一次，不重复计。

### 2.3 用量观测（AC-21）
- 父 `stream-end.usageTotal`：父 loop 只累计自己的模型调用（`addUsage(usageTotal, result.usage)`）；`runtime.spawn` 结束时 `addUsage(shared.usageTotal, childUsageTotal)` 把子 run（含孙）总用量一次性并入父 `usageTotal`，因此 `stream-end.usageTotal` 与 `run-end.usageTotal` 含子用量且不重复。
- 子卡片 token：`agent-subagent-update/end` 的 `usage`（C 已有）；父记录查看器子 Agent 区块显示 `usage`（C 已有）；`buildRunSummary` 的 `agent.subagents[].usage.total_tokens` 来自 `subagent-end` 记录（D 新增，供重载还原）。
- 子 run 自己的 `run-end.usageTotal` 是子 run 自身（含其孙）用量，不重复计入父以外的位置。

### 2.4 父子取消（AC-20）
- 父 run 停止（`stop-stream` → abort）/关闭窗口（`shutdownAgentRuns`）→ 子 controller 经 `createChildController` 的父 signal 监听被 abort；子 controller abort 触发 `broker.cancelRun(childRequestId)` 取消子挂起审批；父 `finally` 先 `drainDescendants(run.runId, 2000)` 再 `finishRun`；子 `run-end` 为 `cancelled`，审批 `approval-decision{decision:'cancelled',by:'run'}`；`activeRuns` 与 `manager.activeControllers` 归零。
- 测试覆盖：`agent-subagent-loop.test.js`（父 abort → 子 cancelled、挂起审批取消、`never.txt` 不存在、`getActiveAgentRunCount()===0`、`getActiveSubagentCount()===0`）；`agent-subagent-recovery.test.js`（`drainDescendants` 取消挂起审批）；E2E `cancel:parent-stop-cancels-child`（真实 `stopChatRequests()` → 父 cancelled、子 cancelled、子审批 cancelled、无残留 controller）。

### 2.5 重启对账（AC-22）
- `markInterruptedRuns`：先收集本进程不拥有的 running 集合 `staleIds`；`hasInterruptedAncestor(runId)` 沿 `parentRunId` 上溯（≤16 层）：父已 `interrupted` 或同批 `staleIds` → 子 `run-end{status:'interrupted', reason:'parent_interrupted'}`；父已 completed/error 或无父 → 普通 `interrupted`。父子同批 running 都标 `interrupted`。
- `reconcileChats`：子 run 仍不生成独立对话消息（A 已有）；父消息 `agent.subagents` 从 run 记录恢复并按 `subagentId` 合并最新状态/stopReason/usage/duration/runId（保留已有 outputPreview/diagnostic）。
- `buildRunSummary`：`subagent-start/end` → `agent.subagents`（≤4KB）；父非 completed 时仍 running 的子映射为 interrupted/cancelled/error（不显示转圈）。
- `continueFromRunId`：传子 runId → `stream-error` 错误含 `subagent_not_continuable`，`code:'subagent_not_continuable'`（diagnostics 保留该 code，不折叠为 UNKNOWN），不创建新 run、无 `stream-end`。
- 父消息卡片「已中断」：`buildRunSummary`/`reconcileChats` 的子卡片 status `interrupted`，UI 9 态含 `interrupted`（C 已有）。

### 2.6 兼容与回滚（AC-23）
- 关闭 `subagents.enabled`：不创建预算池、不注入委派工具、`agent-run-start` 无 `subagents` 投影、无 `agent-subagent-*` 事件、无 `subagent-start/end` 记录（测试断言）。
- 旧数据：v2.3.0 run header（无 subagent 字段）读取为 `depth:0, parentRunId:null, rootRunId:runId`，`summary.agent` 无 `subagents`；未知未来字段保留/忽略均不崩溃；`schemaVersion` 仍为 2（未改导出）；设置仍 5 字段（未扩字段）。
- 新增字段只增不改：run header 已有 `parentRunId/rootRunId/depth/name/outputSchema/task`（A），`subagent-end` 记录含 `usage/status/durationMs/diagnostic`；未改既有记录类型与字段语义。

## 3. AC-17..AC-23 逐条对应

| AC | 状态 | 对应实现/测试 |
|---|---|---|
| AC-17 并发上限 | 完成 | `runtime.checkSpawn`：`concurrency_limit`（不排队、不弹审批）/`duplicate_subagent_name`；单测 `agent-subagent-manager`（checkSpawn）+ `agent-subagent-recovery`（闸门）+ loop 测试（第 3 个并发 + 父继续）+ E2E `concurrency:third-spawn-rejected` |
| AC-18 深度上限 | 完成 | `depth_limit`；`depth===maxDepth` 不注入委派工具；loop 测试（父/子有、孙无 + depth 2 runtime 拒绝）；manager 测试（maxDepth 1 与 2） |
| AC-19 预算与终止 | 完成 | `budget.js` 池（steps/toolCalls/tokens 50%）；子工具调用超限 `budget_exceeded` + `agent-limit{scope:'subagent'}` + 父继续；子步数 `max_steps`「已达步数上限」；单根 4 个 `subagent_limit`；不静默截断（`checkSpawn`/`reserveChild` 显式失败）；单测 budget 6 项 + loop 3 项 + E2E `budget:child-exceeds-tool-budget` |
| AC-20 父子取消 | 完成 | `drainDescendants` 子优先 + 子审批取消；loop 测试（父 abort → 子 cancelled、挂起审批取消、不写文件、`getActiveAgentRunCount()` 归零）；recovery 测试（`drainDescendants` 取消审批）；E2E `cancel:parent-stop-cancels-child`（无残留 controller） |
| AC-21 用量观测 | 完成 | 父 `usageTotal` 汇总子（`addUsage` 一次）；子用量不重复（父 assistant 记录仅含自身）；子卡片 token（C）；记录查看器子区块 usage（C）；`buildRunSummary` 子 usage；loop 测试（10+40+20=70，父 assistant 记录 [10,20]） |
| AC-22 重启对账 | 完成 | `markInterruptedRuns` 父子同批 → 都 interrupted，子 `reason:'parent_interrupted'`；父已结束的子仍 interrupted；`reconcileChats` 子无独立消息 + 父消息子卡片；`buildRunSummary` 子状态；`continueFromRunId` 子 → `subagent_not_continuable`；recovery 单测 + E2E crash/verify 两阶段（真实崩溃后新进程对账） |
| AC-23 数据兼容与回滚 | 完成 | 关闭开关回 v2.3.0（无池/无工具/无事件/无记录）；旧 header/summary 可读；未来字段忽略；`schemaVersion:2` 未变；设置 5 字段不变；recovery 单测 + 既有 disabled 测试 |

## 4. 测试

新增/扩展：
- `test/unit/agent-subagent-budget.test.js`：**6 项**
- `test/unit/agent-subagent-recovery.test.js`：**12 项**
- `test/unit/agent-subagent-loop.test.js`：+3 项 D（共 13 项）
- `test/unit/agent-subagent-ui.test.js`：+1 项 D（共 24 项）
- `test/electron/agent-subagent.cjs`：main **9 项**（原 6 + budget/concurrency/cancel）+ crash 1 + verify 1（新增两阶段）

结果（测试前清 `$env:ELECTRON_RUN_AS_NODE=$null`）：
- `npx jest --ci --runInBand`：**67 套件 / 932 项全部通过**（D 前基线 65 套件 / 910 项；新增 2 套件 18 项 + loop 3 项 + ui 1 项）
- `npm run test:subagent`：main **9** + crash 1 + verify 1，exit 0
- `npm run test:electron`：**73**
- `npm run test:agent`：main **48** + crash 1 + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：**27**
- `npm run test:external`：**13**

过程中修复的问题：
1. 子 run 工具调用预算最初在步首检查 `runToolCalls >= limit`，导致刚好用完预算的子 run 无法再走一步做最终文本回答；改为**每次工具调用**检查（第 N+1 个才 `budget_exceeded`），步首只检查 token 预算。
2. `budget_exhausted` 终止时子 run 缺 `step-end` 记录/事件 → 补发 `agent-step-end` 与 `step-end` 记录再终止。
3. `continueFromRunId` 原先先校验 `chatId` 再判断子 run，导致子 run 报「原运行不属于当前对话」；调整为先拒绝子 run（`subagent_not_continuable`），再校验 chat 归属。
4. 取消测试断言 `activeStreamControllers` 立即为 0 失败：`loop` 在 `finally` 里先 `drainDescendants` 再删 controller（有子时异步）；测试改为等待（≤8s）后断言。
5. E2E crash/verify 阶段 `initStore`/`setupIpcHandlers` 前需先 `markInterruptedRuns` 才会触发对账（verify 直接调用 session 导出）；verify 复用 crash 阶段注册的工作区，不再重复 `addAgentWorkspace`。
6. E2E `concurrency` 场景模型延迟 350ms 回复，给测试留出为 root run 预注册 2 个活跃子节点的窗口（loop 内工具调用串行，闸门需要已有活跃子节点才能触发）。

## 5. 遗留项

- **token 预算的硬上限**：`tokenLimit` 取模型 `contextWindowTokens`（未声明则不限）；架构 §5.2 的「父 usageTotal 上限（默认不限硬值）」未引入额外配置项（未扩设置字段，5 字段不变）。
- **子 run 步数超限诊断**：`stopReason:'max_steps'` + diagnostic「子 Agent 已达步数上限（N 步）」；未另发 `agent-limit{scope:'subagent'}` 给 max_steps（子卡 `data-status=max_steps` 已表达；`agent-limit{scope:'subagent'}` 目前由 `budget_exceeded` 与 `max_tool_calls` 发出）。
- **`maxSubagentsPerRun` 未配置化**：按架构默认 4 硬上限（`DEFAULT_MAX_SUBAGENTS_PER_ROOT`），未新增设置字段（A 阶段 5 字段白名单与 `agent-m3-acceptance` 的 `exposed.agent` 精确断言保持不变）。
- **E2E 未覆盖深度 2 的孙 Agent 预算结算**：由 loop 单测覆盖（maxDepth 2 的孙事件转发）；E2E 以 maxDepth 1 为主。
- **`agent-limit` 子 run 的 `max_steps` 未带 `scope`**：保持 C 阶段字段形状，避免影响现有 UI 测试；`agent-subagent-end.stopReason` 已足够表达。
