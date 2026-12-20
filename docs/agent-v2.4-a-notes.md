# chat-in-one v2.4 A 阶段（数据与运行时骨架）实施记录

- 日期：2026-12-20
- 基线：HEAD `40de18d`（v2.3.0 已发布；M3 / MCP 复用 / 沙箱 S4 已完成）
- 依据：`docs/agent-v2.4-arch.md` §2.2/§2.3/§7/§9（A 阶段行）、`docs/agent-v2.4-prd.md` AC-1..AC-4、`docs/ui-v2.4-spec.md`（设置投影口径）
- 约束：默认关闭、内部不可见；不做委派工具（B）、不做 UI（C）；不改 `package.json` version；不 git commit

## 1. 改动文件

新增：
- `src/js/main/agent/subagents/manager.js` — 父子树/派生 requestId/独立 controller/级联取消骨架
- `src/js/main/agent/subagents/result.js` — `SubagentResult` 有界化（纯函数）
- `test/unit/agent-subagents-a.test.js` — A 阶段 18 项单测
- `docs/agent-v2.4-a-notes.md`（本文）

修改：
- `src/js/main/agent/loop.js` — 抽出可重入 `runAgentLoop(ctx)`；外层保留凭据/工作区/权限/run 创建/终态；`finally` 与 `shutdownAgentRuns` 加子优先 drain 骨架
- `src/js/main/agent/session.js` — `run-header` 新增 `parentRunId/rootRunId/depth/name/outputSchema/task`；`RECORD_TYPES` 加 `subagent-start`/`subagent-end`；`listRuns` 过滤与 `includeSubagents`（默认 false）；`listChildRuns`；旧记录兜底；`reconcileChats` 跳过子 run
- `src/js/main/store.js` — `DEFAULT_AGENT_SETTINGS.subagents`（enabled false / maxConcurrent 2 / maxDepth 1 / subagentMaxSteps 12 / subagentToolCallBudget 60）+ `normalizeSubagentSettings`
- `src/js/main/ipc.js` — `get-settings` 投影 `agent.subagents`；`save-settings` 白名单 + clamp；`list-agent-runs` 透传 `parentRunId/rootRunId/depth/includeSubagents`
- `test/unit/agent-m3-acceptance.test.js` — `get-settings` 断言补 `subagents` 投影（2 处）

## 2. 实现摘要

### 2.1 可重入 driver（AC-1）
`handleAgentRequest` 的内层 `for (let step...)` 循环整体移入 `runAgentLoop(ctx)`（导出），父 run 与子 run 共用同一条循环；外层保留请求解析、凭据、工作区、权限/沙箱策略、run 创建、`activeRuns`/`activeChatControllers`/`workspace acquire`、终态（`stream-end`/`stream-error`）与 `finally` 收尾。
- `ctx` 显式传入：`run/chatId/requestId/providerId/modelName/emitter/controller/broker/runStore/registry/workspace/toolCtx/history/systemContent/maxSteps/maxToolCallsPerStep/permissionMode/getEffectivePermissionMode/settings/retryMax/noTools/runSandbox/enableThinking/temperature/top_p/max_tokens/maxTokenParameter/resolvedModelInfo/modelEchoReasoning/reasoningEffort/validContextWindow/explicitMaxTokens/maxResultChars/toolSchemas/toolSchemaTokens/currentRunStartIndex/modelSupportStore/endpoint/resolvedApiKey/resolvedApiKeyForRedaction/startedAt/state`。
- 可变计数器（`terminalStatus/finalText/lastWarning/lastModel/lastUsage/lastFinishReason/firstTokenLatency/degraded/degradedNoticeSent/sandboxFatal/lastAttemptsUsed/runToolCalls/limitNoticeSent/noToolsNoticeSent/emittedNoticeCodes/failureStreak/usageTotal/stepSummaries/retryNoticeSent`）放在 `ctx.state`，driver 在 `finally` 写回；外层 `catch`/`finally` 读同一对象，行为与 v2.3.0 等价。
- 外层 `finally` 在 `broker.cancelRun` 之后、`finishRun` 之前调用 `manager.drainDescendants(run.runId, 2000)`；**仅当有活跃子 run 时才 await**（无子 Agent 路径与 v2.3.0 完全同步等价，避免拖慢既有的终态后置断言）。`shutdownAgentRuns` 先对每个活跃 run drain 子再 abort 父。

### 2.2 run 数据（AC-2 / AC-3）
- `createRun` 新增可选输入 `parentRunId/rootRunId/depth/name/outputSchema/task`：根 run 写 `depth:0`、`rootRunId=runId`、`parentRunId:null`；子 run 额外写 `parentRunId` 与（若有）`name/task/outputSchema`（`outputSchema` ≤32KB、`task` ≤2000 字）。
- 读取兜底：`_parseRunFile` 对旧 header 补 `parentRunId:null`、`rootRunId:runId`、`depth:0`（**不写回文件**）；`_rebuildIndex`/`createRun` 的索引条目带同样字段。
- `RECORD_TYPES` 新增 `subagent-start`、`subagent-end`（仅父 run 写入）。
- `listRuns(filter)` 支持 `parentRunId/rootRunId/depth/includeSubagents`；`includeSubagents` 默认 `false`（`depth===0` 才列出）；新增 `listChildRuns(parentRunId)`。
- `deleteRunsForChats` 按 `chatId` 连带删除子 run（子 run 与父同 `chatId`）。
- `reconcileChats` 跳过子 run（`parentRunId` 非空或 `depth>0`），子 run 不生成独立对话消息。
- `schemaVersion` 仍为 2，未改导出格式。

### 2.3 运行时骨架（AC-4）
- `subagents/manager.js`：
  - `registerSubagent({rootRunId, parentRunId, parentRequestId, parentController, chatId, name, depth})` → `{subagentId:'sa-N', requestId:'<parent>#saN', controller, done, ...}`；`MAX_SUBAGENTS_PER_ROOT=32`，超限返回 `null`。
  - `createChildController(parentController)`：独立 `AbortController`（`mode:'subagent'`），监听父 signal 联动；**不写入** `activeChatControllers`。
  - `finishSubagent(id, status)` 幂等（`finished` 标志），释放 controller、解除父 signal 监听、resolve `done`。
  - `drainDescendants(rootRunId, timeoutMs=2000)`：活跃子按 `depth` 降序 abort，`Promise.race` 等待 `done`，超时后把仍 running 的标 `cancelled`；返回处理数量。
  - 查询：`getSubagent/listSubagents/childrenOf/descendantsOf/getActiveSubagentCount/getActiveSubagentControllers/resetSubagentManager`。
- `subagents/result.js`：`buildSubagentResult`（`output` ≤8000 字并标 `truncated`；`diagnostic` 先脱敏再按字节 ≤4096、去控制字符；`outputSchema` 最小 JSON Schema 校验，失败 → `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`，不塞 `structured`；`normalizeUsage/normalizeStopReason/boundOutput/boundDiagnostic/validateStructuredOutput`）。
- 设置：`DEFAULT_AGENT_SETTINGS.subagents = { enabled:false, maxConcurrent:2, maxDepth:1, subagentMaxSteps:12, subagentToolCallBudget:60 }`（frozen）；`normalizeAgentSettings` 归一化 + clamp（并发 1–4、深度 1–2、步数 1–50、工具调用 1–200、`enabled` 严格 `=== true`）；旧设置缺字段走默认。
- `ipc.js`：`get-settings` 投影 `agent.subagents`；`save-settings` 只接受这 5 个字段并 clamp（其余 agent 字段仍主进程独占）；`list-agent-runs` 透传子 run 过滤参数。

## 3. 测试

新增 `test/unit/agent-subagents-a.test.js`（18 项）：
- store：默认值冻结、旧设置兜底、clamp（2 项）
- session：子 run header 字段/独立 JSONL/索引、根 run `depth:0`、旧 header 兜底不改写文件、`RECORD_TYPES` 接受两条新类型（4 项）
- `listRuns`：默认隐藏子 run / `includeSubagents:true`、按 `parentRunId/rootRunId/depth` 过滤 + `listChildRuns`、`deleteRunsForChats` 连带删除、`reconcileChats` 跳过子 run（4 项）
- manager：派生 requestId + 独立 controller + 不占 chat 槽、父 abort 联动子、`finishSubagent` 幂等、`drainDescendants` 子优先 + 超时强制 cancelled（4 项）
- result：output 8000 截断、diagnostic 4096 字节 + 脱敏、outputSchema 失败语义（3 项）
- 可重入 driver：真实 `handleAgentRequest` 父 run 等待子 `runAgentLoop` 完成后继续并输出 `PARENT-FINAL`；子 run 独立 JSONL/seq 从 1 起、子文本不进父 stream、子不占 `activeChatControllers`、父 `depth:0`（1 项）

结果（测试前清 `ELECTRON_RUN_AS_NODE`）：
- `npx jest --ci --runInBand`：**60 套件 / 845 项全部通过**（基线 59/827，+1 套件 +18 项）
- `npm run test:electron`：passed **73**
- `npm run test:agent`：main **48** + crash **1** + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：passed **27**
- `npm run test:external`：passed **13**

过程中修复的一处回归：外层 `finally` 无条件 `await drainDescendants` 会把「终态事件后的清理」推迟一个微任务，导致 `agent-v2-acceptance.test.js` 的 3 个 MCP 用例在 `stream-end` 后立即断言 `closeMcpSession` 时计数为 0；改为仅在存在活跃子 run 时 drain 后恢复全绿。

## 4. 遗留项（留给 B/C/D）

- 未注入委派工具（`subagent`/`list_agents`/`send_message`/`interrupt_agent`，B 阶段）；`subagents.enabled` 目前仅存在于设置与投影，无运行时消费点。
- 子 run 的权限收紧矩阵（B）、审批归属/`subagent` 元数据（B）、预算池 `budget.js`（D）、父消息 `agent.subagents` 摘要与 UI 卡片/历史还原/状态行（C）、用量汇总与重启对账补丁（D）均未做。
- `runAgentLoop` 的 `ctx` 尚未包含 `depth/subagentId/parentRunId/budget` 的运行时消费（字段已可传入）；manager 的并发/深度/单根闸门与 `budget.js` 未接线。
- 未做 Electron 子 Agent E2E（`test:subagent` 留待 C/D）；未改 `docs/test-change-log-v2.md`。
