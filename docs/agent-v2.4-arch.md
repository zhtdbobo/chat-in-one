# chat-in-one v2.4 架构方案：子智能体（Subagent）实施定稿

- 状态：架构定稿（对齐 `docs/agent-v2.4-prd.md` 23 条 AC；实施依据）
- 日期：2026-12-20
- 基线：v2.3.0 已发布（HEAD `a35a2b7`；PRD 提交 `8ac968c`）；v2.4 与 v2.5 不并行
- 依据：`docs/agent-v2.4-prd.md`（用户可见行为与 AC 为准）；`docs/agent-v2.3-subagent-arch.md`（技术方案，其「v2.3」即本版 v2.4）；`docs/agent-v2.1-v2.2-roadmap.md` §6；`docs/agent-v2.2-borrowed-designs.md` §4；`docs/agent-v2.2-arch.md`（结构参考）
- 范围：只写文档，不改 `src/`、不改 `package.json`、不 git commit

---

## 0. 结论摘要

1. **循环不复制**：`loop.js` 的 `handleAgentRequest`（322 行）抽出内层可重入 driver `runAgentLoop(ctx)`；父 run 与子 run 走同一条代码路径，差异只在 ctx 字段。外层保留请求解析、凭据/工作区/权限解析、run 创建、注册与收尾。
2. **子 run 独立**：独立 `emitter`（`seq` 独立、`stream-chunk` 不外发）、独立 `controller`（`activeSubagentControllers`）、派生 `requestId`（`${父requestId}#sa${n}`）、**不占用** `activeChatControllers`（避免父子互斥）；子 run 内部工具事件只写子 JSONL，不进父时间线。
3. **新增 `src/js/main/agent/subagents/`**：`manager.js`（父子树/闸门/级联取消）、`tools.js`（4 个委派工具）、`budget.js`（父子共享预算池）、`result.js`（`SubagentResult` 有界化）。
4. **委派工具**：`subagent`（启动并等待，`permission:'ask'`）、`list_agents`/`send_message`（`auto`）、`interrupt_agent`（`ask`）；仅在 `subagents.enabled=true` 且 `depth < maxDepth` 时注入；外部引擎对话与旧 `noTools` 对话不注入。
5. **权限继承（最关键）**：`child = stricter(parent, requested)`，且 **`full-auto` 永不继承**（子上限 `standard`）；父 `full-auto` 时请求 `full-auto` 降到 `standard` 不报错（带 `permissionTightened:true`）；父非全自动时请求 `full-auto` 返回 `invalid_arguments`。子不能换/扩工作区、不能跨对话、默认不 fork 父上下文；审批走同一 broker 并标 `subagent:{subagentId,name,depth}`。
6. **预算并发**：并发默认 2（1–4）、深度默认 1（1–2）、单根累计 4 个子、子 12 步/60 工具调用、token 预算父剩余 50%；超限**明确拒绝不排队**（`concurrency_limit`/`depth_limit`/`subagent_limit`/`budget_exhausted`）。
7. **取消与恢复**：`drainDescendants` 子优先 + 2s 强杀；父 `finally` 在 `broker.cancelRun` 后、`finishRun` 前调用；`markInterruptedRuns` 补「父 interrupted → 子也 interrupted」；子 run 不支持继续执行（`subagent_not_continuable`）。
8. **数据只增不改**：`run-header` 增 `parentRunId/rootRunId/depth/name/outputSchema/task`（可选）；`RECORD_TYPES` 加 `subagent-start`/`subagent-end`；`listRuns` 加 `parentRunId/rootRunId/depth/includeSubagents`（默认 false）；子 run 独立 JSONL；`schemaVersion` 仍为 2。
9. **事件与 UI**：`agent-subagent-start/update/end` + 复用 `agent-limit{scope:'subagent'}`；时间线嵌套子 Agent 卡片（名称/任务/状态/耗时/token/输出折叠）、历史还原、状态行文案、收起全部覆盖；与 v2.2 `agent-todo` 面板不冲突。
10. **开关默认关闭**：`settings.agent.subagents.enabled` 默认 `false`，关闭时行为与 v2.3.0 逐项一致；A/B 可先合入 `master` 默认关闭，**C 完成前不发布**。
11. **阶段**：A 数据与运行时骨架 3–4 → B 委派工具与权限继承 3–4 → C 嵌套 UI 2–3 → D 预算与观测 2–3，合计 **10–14 人日**（+ 验收/评审/发布约 2 人日）。

---

## 1. 与 PRD 的对齐

### 1.1 AC → 模块/阶段映射

| AC | 内容 | 阶段 | 主要模块 |
|---|---|---|---|
| AC-1 | 等价重构，基线只增不减 | A | `loop.js`（`runAgentLoop(ctx)`）、全部回归 |
| AC-2 | `run-header` 字段 + 旧数据兜底 | A | `session.js`（`createRun` 580、`_rebuildIndex` 494、`buildRunSummary` 161） |
| AC-3 | `listRuns` 过滤 + `includeSubagents:false` + 连带删除 | A | `session.js`（`listRuns` 823、`deleteRunsForChats` 751） |
| AC-4 | 开关默认关闭 | A | `store.js`（`DEFAULT_AGENT_SETTINGS`）、`ipc.js`（`get/save-settings` 白名单）、`loop.js` |
| AC-5 | 委派工具注入条件 | B | `tools.js`、`loop.js`（`createToolRegistry({extraTools})` 716） |
| AC-6 | `subagent` 需审批 | B | `tools.js`、`loop.js`（审批路径）、`agentUi.js`（`collectApprovalView` 3275、`createApprovalItem` 3505） |
| AC-7 | 权限收紧矩阵 | B | `subagents/manager.js`、`permissions.js`（`evaluatePermissionMode` 78）、`permissionState.js`（`stricterPermissionMode` 44） |
| AC-8 | 工作区边界 | B | `subagents/manager.js`、`tools/*`（`resolveInside` 不变） |
| AC-9 | 审批归属 | B | `approvals.js`（`open` 37、`resolve` 61）、`loop.js`、`agentUi.js` |
| AC-10 | 子结果有界 | B | `subagents/result.js`、`tools.js` |
| AC-11 | 子失败不阻塞父 | B | `subagents/manager.js`、`loop.js` |
| AC-12 | 子 Agent 卡片 | C | `agent.js`（`createRequestState` 913、`handleEvent` 961）、`agentUi.js` |
| AC-13 | 历史还原 | C | `agent.js`（`buildSummary` 1681、`boundSummary` 1753）、`agentUi.js`（`appendHistoryTimeline` 2122） |
| AC-14 | 归属与状态行 | C | `agent.js`（`statusText` 933）、`agentUi.js` |
| AC-15 | 收起全部与共存 | C | `agentUi.js`（`collapseAllBtn` 1034、`createTodoPanel` 1120） |
| AC-16 | 运行记录查看器 | C | `agentUi.js`、`ipc.js`（`get-agent-run` 复用） |
| AC-17 | 并发上限 | D | `subagents/manager.js`、`subagents/budget.js` |
| AC-18 | 深度上限 | D | `subagents/manager.js`、`tools.js` |
| AC-19 | 预算与终止 | D | `subagents/budget.js`、`loop.js`、`agentUi.js` |
| AC-20 | 父子取消 | D | `loop.js`（`shutdownAgentRuns` 1638、finally 1605 前）、`subagents/manager.js` |
| AC-21 | 用量观测 | D | `session.js`（`finishRun` 669）、`agent.js`、`agentUi.js` |
| AC-22 | 重启对账 | D | `session.js`（`markInterruptedRuns` 576）、`reconcileAgentRuns` |
| AC-23 | 数据兼容与回滚 | 全程 | `session.js`、`chats`/导出不变 |

### 1.2 对 PRD 口径纠正的落实

1. **`parentRunId/depth/name` 预埋未做**：`session.js` 的 `createRun`（580 行）当前 header 只有 `chatId/requestId/providerId/modelName/workspace/startedAt/maxSteps/mode/permissionMode/sandboxMode/enforcement/permissionModeGrantId/permissionModeConfirmedAt/backend/external/continuationOf`，**无父子字段**。A 阶段补 `parentRunId/rootRunId/depth/name/outputSchema/task`，且 `rootRunId` 是新增口径（原 v2.2 只提 `parentRunId/depth/name`）。
2. **委派工具 4 个**：按架构（`subagent`/`list_agents`/`send_message`/`interrupt_agent`），不是路线图 §6.2 的 3 个。
3. **「v2.3」即 v2.4**：`docs/agent-v2.3-subagent-arch.md` 标题/正文里的 v2.3 均指本版 v2.4，不改其内容。
4. **估算采用 10–14 人日**（架构口径），不采用路线图 9–15。
5. **请求 `full-auto`**：父非全自动 → `invalid_arguments`；父全自动 → 降为 `standard`（不报错）+ `permissionTightened:true`（PRD §3 表格）。

---

## 2. 运行时架构

### 2.1 模块划分（新增 `src/js/main/agent/subagents/`）

```
subagents/
  manager.js   父子树（rootOf/descendants/names）、spawn/fork、并发/深度/单根闸门、
               级联取消 drainDescendants、结果汇总
  tools.js     4 个委派工具定义（schema + prepare/execute + permission/risk）
  budget.js    父子共享预算池：steps / toolCalls / tokens 的 acquire/settle、超限信号
  result.js    SubagentResult 组装与有界化（output 8000 字 / diagnostic 4096 字节 / stopReason）
```

复用（不改）：`agent/events.js`、`agent/session.js`、`agent/approvals.js`、`agent/permissions.js`、`agent/permissionState.js`、`agent/workspaces.js`、`agent/sandbox.js`。

### 2.2 `loop.js` 抽成可重入 `runAgentLoop(ctx)`（A 阶段核心）

现状（v2.3.0）：`handleAgentRequest` 322 行起，约 1290 行的大函数；内部 `for (let step = 1; step <= maxSteps; step++)` 从 906 行开始。改造：

```
handleAgentRequest(event, requestData)          // 外层：一次对话请求（签名/行为不变）
  ├─ 解析 chatId/requestId/provider/workspace/permissionMode（现有 324–495 行逻辑不动）
  ├─ 解析 sandbox 策略（现有 499–525 行不动）
  ├─ 建 run（528 行 createRun，A 阶段加可选 parentRunId/depth/name）
  ├─ 注册 activeRuns / activeChatControllers / acquireWorkspace（547 行）
  ├─ 构造 ctx（见 2.3）
  ├─ await runAgentLoop(ctx)                    // ← 新：内层 driver
  └─ 收尾（现有 catch/finally：cancelRun → drainDescendants → finishRun 1605 → 清理）

runAgentLoop(ctx)                               // 内层：可重入、无全局副作用
  ├─ 906 行起的 for 循环（step 1..maxSteps）
  ├─ 913 fitBudget、normalizeToolCalls、assistantToolCallsMessage、entries 全部保留
  ├─ checkPermission / evaluatePermissionMode / broker.open 保留
  └─ return { terminalStatus, finalText, usageTotal, stepSummaries, terminalError }
```

**抽取原则（必须遵守）**：

1. **ctx 显式化**：`{ run, chatId, requestId, emitter, controller, broker, runStore, registry, workspace, toolCtx, history, systemContent, maxSteps, maxToolCallsPerStep, permissionMode, getEffectivePermissionMode, budget, depth, subagentId, parentRunId }`。driver 内不读模块级可变状态（`activeRuns`/`activeChatControllers` 由外层管）。
2. **不复制循环**：子 Agent 调用同一条 `runAgentLoop`；差异只在 ctx 字段（更严权限、独立 emitter、共享预算）。
3. **终态由外层发**：driver 返回终态，`stream-end`/`stream-error`/`run-end` 仍由外层发（子 run 由 manager 发），保证「终态唯一」守卫只有一处。
4. **不能整段复制 `handleAgentRequest`**：那会带来双份凭据解析、双份 MCP 桥、双份工作区 acquire。子 run 的凭据与 MCP 由父 ctx 传入（见 §3.5）。
5. **A 阶段只做等价重构**：不改行为、不改事件、不改请求体；先跑全量回归（`npm test` 54 套件 / 759 项）再进 B。

### 2.3 emitter / seq / controller 的隔离与联动

| 维度 | 父 run | 子 run | 规则 |
|---|---|---|---|
| emitter | `createAgentEmitter(reply, {chatId, requestId, providerId, modelName})`（352 行） | 独立 emitter，`base` 加 `subagentId`/`parentRunId`/`depth` | 子 `seq` 独立从 0 起；渲染层按 `subagentId` 分组 |
| 通道 | `agent-event` / `stream-*` | 同通道 | 子 `stream-chunk` **不外发**；子文本只经 `agent-subagent-update` 摘要与最终 `agent-tool-result` 回填 |
| controller | 每对话一个（`activeChatControllers` 547 行） | 每子 run 一个（`activeSubagentControllers`） | 子 controller 同时监听父 signal（`parent.signal.addEventListener('abort', ...)`） |
| requestId | 原始 `requestId` | `${requestId}#sa${n}` | broker 按 requestId 隔离；取消父时逐个 `cancelRun(childRequestId)` |
| 审批 | 父卡片 | 子卡片（标 `subagent`） | 同一 broker 单例；`agent-approval-request` 带 `subagent:{subagentId,name,depth}` |
| 预算 | 根池 | 从根池预留 | 见 §5 |

### 2.4 生命周期

```
parent calls subagent tool
  → manager.spawn({ parentCtx, task, name, mode?, outputSchema? })
     ├─ 校验：开关/深度/并发/单根上限/预算/权限/工作区（任一不满足 → 立即返回错误，不建 run）
     ├─ createRun({ parentRunId, rootRunId, depth, name, outputSchema, task, ... })   // 子 JSONL
     ├─ registry = createToolRegistry({ extraTools: depth < maxDepth ? delegationTools : [] })
     ├─ emitter = createAgentEmitter(reply, { subagentId, parentRunId, depth })
     ├─ emit agent-subagent-start → 父
     └─ await runAgentLoop(childCtx)
  → 结果：SubagentResult{ output, structured, diagnostic, stopReason, ... }
  → emit agent-subagent-end → 父；父把结果作为该 tool_call 的 result 回填
```

子 run 的 `stopReason` ∈ `completed | max_steps | budget_exceeded | cancelled | error | interrupted`。

---

## 3. 委派工具 schema（4 个）

### 3.1 `subagent`（启动并等待）

```json
{
  "name": "subagent",
  "title": "启动子 Agent",
  "description": "把一段独立任务交给子 Agent 执行并等待结果。子 Agent 使用更严格的权限、同一工作区、独立上下文；适合并行调研、独立代码审查、可拆分的子任务。",
  "parameters": {
    "type": "object",
    "properties": {
      "task": { "type": "string", "description": "完整、自包含的任务说明（子 Agent 看不到父对话）" },
      "name": { "type": "string", "description": "子 Agent 名称，1–24 字，同一次运行内唯一" },
      "mode": { "type": "string", "enum": ["readonly", "standard"], "description": "请求的权限档，只能更严格，默认继承父档位" },
      "outputSchema": { "type": "object", "description": "可选 JSON Schema，要求子 Agent 返回结构化结果" }
    },
    "required": ["task", "name"]
  },
  "permission": "ask", "risk": "command", "mutating": false, "source": "subagent"
}
```

- **启动审批**：`permission:'ask'`，审批卡展示名称、任务摘要（≤500 字）、请求档位、预计预算、工作区；点「允许一次」才建子 run，拒绝则不建、模型收 `permission_denied`。
- `mode` 只能更严格：`readonly` < `standard`；`full-auto` 在父非全自动时 `invalid_arguments`，父全自动时降为 `standard`。
- 不带 `model` 参数（PRD 非目标：子 Agent 独立模型配置）。

### 3.2 `list_agents`

```json
{ "name": "list_agents", "parameters": { "type": "object", "properties": {} },
  "permission": "auto", "risk": "read", "mutating": false, "source": "subagent" }
```

返回同树成员：`[{ subagentId, name, depth, status, task 摘要, startedAt, durationMs, tokenUsage }]`，上限 32 条、每条 ≤400 字。

### 3.3 `send_message`（仅同树）

```json
{ "name": "send_message",
  "parameters": { "type": "object", "properties": {
    "to": { "type": "string" }, "message": { "type": "string" } }, "required": ["to", "message"] },
  "permission": "auto", "risk": "read", "mutating": false, "source": "subagent" }
```

`message` ≤2000 字；仅「运行中 steer / 空闲排队」两种投递；目标不存在或跨树 → `unknown_subagent` / `not_same_tree`。

### 3.4 `interrupt_agent`

```json
{ "name": "interrupt_agent",
  "parameters": { "type": "object", "properties": { "name": { "type": "string" } }, "required": ["name"] },
  "permission": "ask", "risk": "command", "mutating": false, "source": "subagent" }
```

幂等：重复 interrupt 返回 `already_stopped`。

### 3.5 返回值与注入规则

```jsonc
// SubagentResult（进父 run 的 tool-result，同时是模型看到的 tool message）
{
  "ok": true,
  "output": "子 Agent 最终文本（≤8000 字，超出截断并标 truncated）",
  "structured": { /* outputSchema 校验通过时为对象 */ },
  "diagnostic": "失败/停止原因摘要（≤4096 字节，脱敏：不含文件内容、命令输出原文、凭据）",
  "stopReason": "completed",
  "subagentId": "sa-1", "runId": "r-…", "name": "reviewer",
  "durationMs": 4213, "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0 }
}
```

- `outputSchema` 校验失败 → `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`，不把原始文本塞进 `structured`。
- **注入条件**：`subagents.enabled === true` 且 `depth < maxDepth` 且非外部引擎（`chat.backend==='builtin'`）且非 `noTools`；`depth === maxDepth` 的子 run 只有内置工具 + MCP（不能无限嵌套）；外部引擎（`codex-cli`/`dsh-acp`）不注入委派工具。
- 工具注入走 `registry.js` 的 `extraTools`（103 行），不改 registry 本体。
- 子 run 的凭据/模型沿用父（PRD 非目标：子 Agent 独立模型配置）；MCP 服务器列表沿用父对话的 `mcpServerIds`（不新增选择）。

---

## 4. 权限继承模型

### 4.1 继承公式

```
childEffective = stricter(parentEffective, requestedMode)     // permissionState.stricterPermissionMode (44)
childEffective = min(childEffective, 'standard')              // full-auto 永不继承
parentEffective = getEffectivePermissionMode()                // 读权威态
```

- `requestedMode` 来自工具参数 `mode`（缺省 = 继承父档位）。
- **`full-auto` 硬上限**：即使父 run 处于 full-auto，子 run 一律 `standard`；子 run 的写/命令**逐次审批**。
- 子 run 的 `permissionMode` 写入自己的 run-header 与 `agent-subagent-start`；UI 卡片显示「只读」/「标准（已收紧）」徽标。

### 4.2 收紧矩阵（测试基线，AC-7）

| 父档位 | 请求 `readonly` | 请求 `standard` | 请求 `full-auto` | 缺省 |
|---|---|---|---|---|
| `readonly` | readonly | readonly | 拒绝（`invalid_arguments`） | readonly |
| `standard` | readonly | standard | 拒绝（`invalid_arguments`） | standard |
| `full-auto` | readonly | standard | **standard（收紧，不报错）** | standard |

不变量（必须由单测断言）：

1. 子 run 的 `permissionMode` 永不为 `full-auto`。
2. 子 run 的权限排序值 ≤ 父 run 的排序值。
3. 父 `readonly` 时子 run 不能有任何 `ask` 工具成功执行（只能 `denied`）。

### 4.3 工作区与对话边界

- **不能扩大工作区**：子 run 的 `workspace` 就是父 run 的 workspace 快照（同 id、同 path），`toolCtx.workspace` 直接继承；不接受任何来自模型/渲染层的 path。
- **不能切换工作区**：子 run 没有 `workspaceId` 请求字段；`agent-subagent-start` 带父的 workspace，UI 只读展示。
- **不能跨对话**：子 run 的 `chatId` = 父 chatId（用于 run 归属与清理），但**不占用** `activeChatControllers`；用 `activeSubagentControllers` 独立计数。
- **不能读父对话敏感内容**：默认 `fork:false`——子 run 的 `history` 从空开始，只有 `systemContent`（工作区 AGENTS.md 摘要 + 安全约束）+ `task`。不做 `subagent_fork`。

### 4.4 审批归属

- 子 run 的写/命令/MCP 工具仍走同一个 `ApprovalBroker`（`approvals.js` 单例，`VALID_DECISIONS` 仍只有 `allow_once`/`deny`），但：
  - `requestId` 用派生子 key（`${parentRequestId}#sa${n}`），与父审批互不串号；
  - `agent-approval-request` 增 `subagent:{subagentId,name,depth}`；
  - 审批卡标题显示「子 Agent「reviewer」请求执行…」与「来源：子 Agent（第 1 层）」；
  - 用户拒绝 → 子 run 收到 `permission_denied`，子 run 继续（与现有语义一致），最终 `stopReason` 可能是 `completed` 或 `error`。
- 并发审批：父与多个子可能同时挂起审批，broker 现有 pending Map 天然支持；UI 弹窗按到达顺序列出，每项独立决定。

### 4.5 可见性

- 父档位 full-auto 但子被收紧 → `agent-subagent-start` 带 `permissionTightened:true` + `parentPermissionMode:'full-auto'`，UI 提示「父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）」。
- 子 run 因权限被拒导致任务无法完成 → `diagnostic` 写 `permission_mode_denied`，父模型可据此换策略。

---

## 5. 预算与并发

### 5.1 上限常量（`budget.js`）

| 项 | 默认 | 可配 | 说明 |
|---|---:|---|---|
| `maxConcurrentSubagents` | 2 | 1–4（`settings.agent.subagents`） | 同一次根 run 内同时运行的子 Agent 数 |
| `maxDepth` | 1 | 1–2 | 1 = 只允许一层；2 = 允许孙 Agent |
| `maxSubagentsPerRun` | 4 | 1–8 | 单次根 run 累计创建的子 Agent 数 |
| `subagentMaxSteps` | 12 | 1–50 | 子 run 步数上限（独立于父 maxSteps） |
| `subagentToolCallBudget` | 60 | 1–200 | 子 run 工具调用上限 |
| `subagentTokenBudget` | 父剩余预算的 50% | — | 见 5.2 |
| `subagentOutputChars` | 8000 | — | 回填给父的 output 上限 |
| `diagnosticBytes` | 4096 | — | diagnostic 上限 |

### 5.2 预算扣减（父子共享池）

```
rootBudget = { steps: 父 maxSteps + Σ(允许的子 subagentMaxSteps),
               toolCalls: MAX_TOOL_CALLS_PER_RUN (200, loop.js:28),
               tokens: 父 contextWindowTokens 派生 / 父 usageTotal 上限（默认不限硬值） }
```

- **预留式**：`spawn` 时 `budget.acquire('steps', subagentMaxSteps)` 与 `acquire('toolCalls', subagentToolCallBudget)`；子 run 结束时按实际用量 `settle` 退回未用部分。
- **超限终止**：子 run 每步开头检查 `budget.exhausted()`；超限 → 发 `agent-limit{kind:'budget_exceeded', scope:'subagent'}`，`stopReason='budget_exceeded'`，并回填 `diagnostic`。
- **父侧可见**：`agent-subagent-update` 每步带 `usage`；父 run 的 `stream-end.usageTotal` 含子 run 用量（`addUsage` 汇总），子用量不重复计入父。
- **不静默截断**：预算不足时 `spawn` 直接失败并返回明确错误码（`budget_exhausted`/`concurrency_limit`/`depth_limit`/`subagent_limit`），让父模型自己决定是否降级任务。

### 5.3 并发闸门

- `manager` 持有 `activeByRoot: Map<rootRunId, Set<subagentId>>`；`spawn` 前检查 `size < maxConcurrentSubagents`，超限**不排队**（直接返回 `concurrency_limit`）。
- 全局并发：`activeRuns.size`（loop.js:89）已含子 run；再加 `MAX_TOTAL_RUNS = 8` 硬上限。
- 同一子 Agent 名称在同一 root 内唯一（`duplicate_subagent_name`）。
- 设置项 `settings.agent.subagents = { enabled:false, maxConcurrent:2, maxDepth:1, maxSteps:12, maxToolCalls:60 }`；`get-settings` 只回投影；不进入导出。

---

## 6. 取消与恢复

### 6.1 级联取消（子优先）

```
用户停止 / 父 run abort / 应用退出
  → manager.drainDescendants(rootRunId)
      ├─ 对每个活跃子（按 depth 降序）：
      │    ├─ childController.abort()
      │    ├─ broker.cancelRun(childRequestId)      // 挂起审批 → cancelled
      │    ├─ 若是外部子引擎：turn/interrupt + killTree
      │    └─ await child.done（超时 2s 后强杀）
      └─ 返回后父才继续自己的 finally
```

- 父 `finally`（loop.js 约 1605 行附近）新增：`await manager.drainDescendants(run.runId, 2000)`，位置在 `broker.cancelRun(requestId)` **之后**、`runStore.finishRun` **之前**。
- `shutdownAgentRuns`（loop.js:1638）遍历 `activeRuns` 时先 `drainDescendants` 再 abort 父，避免父先死、子成孤儿。
- 子 run 的 `finally` 必须幂等，并保证 `runStore.finishRun` 一定被调用（否则重启后只能靠 `markInterruptedRuns` 兜底）。

### 6.2 重启与对账

- `markInterruptedRuns`（session.js:576）：现有逻辑把「非本进程 active 的 running」标 interrupted；父子都 running 时天然都会命中。**补充一致性**：若父被标 interrupted 而子仍 running，把子也标 interrupted，并在子 JSONL 追加 `run-end{status:'interrupted', reason:'parent_interrupted'}`。
- `reconcileAgentRuns`（session.js:1045）：子 run **不单独生成对话消息**，只更新父消息 `agent.subagents` 里子卡片状态。
- 恢复语义：**不支持「继续执行」子 run**（`continueFromRunId` 传子 runId → `subagent_not_continuable`）。

### 6.3 取消竞态

| 竞态 | 处理 |
|---|---|
| 父取消的同时子刚完成 | 子结果丢弃（父已终态），子 run 记录仍完整落盘；父 `agent-tool-result` 写 `cancelled` |
| 子取消的同时审批刚通过 | 与现有「审批通过但已 abort」一致：**不执行**（`!entry.finalized` + `controller.signal.aborted` 守卫） |
| 同一子被两次 interrupt | `interrupt_agent` 幂等，第二次返回 `already_stopped` |
| 父 `finally` 等子超时 | 2s 超时后强杀子 controller，父继续收尾；子 JSONL 靠 `markInterruptedRuns` 兜底 |

---

## 7. 数据模型

### 7.1 `run-header` 新增字段（全部可选，`v` 仍为 1）

```jsonc
{
  "type": "run-header", "v": 1,
  "runId": "r-…", "chatId": "chat-1", "requestId": "req-1#sa1",
  "parentRunId": "r-parent…",            // 子 run 才有
  "rootRunId": "r-root…",                // 父 run 也写，= 自己
  "depth": 1,                            // 父 run = 0
  "name": "reviewer",                    // 子 Agent 名称；父 run 无
  "outputSchema": { /* 可选，原样存 */ },
  "task": "审查 src/js/agent.js 的错误处理", // 可选，≤2000 字，审计用
  "permissionMode": "standard"
}
```

- 旧数据无这些字段 → 读取时兜底 `depth:0`、`parentRunId:null`、`rootRunId:runId`（不批量改写）。
- `schemaVersion` 仍为 2（`chats` 的导出字段不变，子 run 不产生对话消息）。

### 7.2 子 run 独立 JSONL 与索引

- 复用 `RunStore`，文件名不变（`<userData>/agent-runs/<runId>.jsonl`）。
- 索引 `index.json` 的 run 条目新增 `parentRunId`/`rootRunId`/`depth`/`name`。
- `listRuns(filter)`（session.js:823）新增过滤：`parentRunId`、`rootRunId`、`depth`、`includeSubagents`（**默认 false**）；现有「运行记录」列表不列子 run。
- `deleteRunsForChats`（session.js:751）：按 `chatId` 删除，子 run 同 chatId 天然被带走。

### 7.3 `RECORD_TYPES` 扩展

`session.js:19` 的闭集当前含 `step-start/assistant/tool-call/tool-start/approval-request/approval-decision/tool-result/step-end/notice/permission-mode/run-end/todo-updated/retry`，新增两条：

```js
'subagent-start', 'subagent-end'
```

- `subagent-start { subagentId, name, depth, task摘要, permissionMode, outputSchema? }`
- `subagent-end { subagentId, stopReason, durationMs, usage, outputChars, diagnosticBytes }`
- 这两条只写**父 run**；子 run 自己的 JSONL 不需要（其 header 已说明身份）。

### 7.4 父消息摘要（有界）

`message.agent.subagents`（可选，≤4KB）：

```jsonc
[{ "subagentId":"sa-1", "name":"reviewer", "depth":1, "status":"completed",
   "task":"审查错误处理", "durationMs":4213, "usage":{"total_tokens":8123},
   "outputPreview":"前 200 字…", "truncated":false }]
```

`boundSummary`（agent.js:1753，64KB 总预算）内优先保留 `subagents` 紧凑字段，`outputPreview` 超限先截。

---

## 8. 事件与 UI 契约

### 8.1 事件契约

| 事件 | 字段 | 时机 |
|---|---|---|
| `agent-subagent-start` | `subagentId, parentRunId, rootRunId, name, depth, task（≤500 字）, permissionMode, parentPermissionMode, permissionTightened, maxSteps, workspace` | 子 run 建好、开跑前 |
| `agent-subagent-update` | `subagentId, status('running'|'awaiting_approval'|'cancelled'), step, maxSteps, phase, lastToolTitle, usage, durationMs` | 子 run 每步结束 / 状态变化（节流 ≥200ms） |
| `agent-subagent-end` | `subagentId, stopReason, status, durationMs, usage, outputPreview（≤200 字）, outputChars, truncated, diagnostic, errorCode?` | 子 run 终态 |
| `agent-limit`（复用） | `kind:'budget_exceeded'|'concurrency_limit'|'depth_limit', scope:'subagent', subagentId?` | 预算/闸门触发 |

- 全部走现有 `agent-event` 通道；旧渲染层 unknown type 忽略（`agent.js:961` 的 `default` 分支）。
- `agent-subagent-*` 的 `seq` 用**父 emitter** 发（保证父时间线顺序稳定），子 emitter 只用于子内部记录与子卡片明细。

### 8.2 时间线渲染（`agentUi.js`）

- 新卡片 `createSubagentCard(sub)`：`<details class="agent-subagent-card">`，summary 行显示：图标 + 名称 + 任务摘要（≤60 字）+ 状态徽标 + 耗时 + token；展开后显示完整任务、权限徽标（含「已收紧」）、最终输出（折叠，≤2000 字预览 + 「查看完整记录」按钮 → `get-agent-run(childRunId)`）。
- 位置：与工具卡同级，插入到父时间线的 `agent-process-body` 内，**按 `subagent-start` 到达顺序**排列；子卡片内部**不再嵌套**父层 todo 面板。
- `appendHistoryTimeline`（agentUi.js:2122）从 `agent.subagents` 还原同样卡片（`history:true`，不显示实时状态动画）。
- 「收起全部」（agentUi.js:1034）选择器需包含 `details.agent-subagent-card`。
- 与 v2.2 `agent-todo` 面板共存：todo 面板在父层（`createTodoPanel` 1120），子 Agent 卡片在步骤区内；子 run 的 todo（若子自己调用 `todo_write`）只写子 JSONL、不渲染到父时间线。
- 审批卡：`collectApprovalView`（3275）读 `approval.subagent`，`createApprovalItem`（3505）渲染来源标注；`subagent` 启动审批卡展示名称/任务/档位/预算/工作区。

### 8.3 状态行与文案

- 父状态行（`agent.js:933` `statusText`）：`正在等待子 Agent（1/2 运行中）`；有子等待审批时 `等待审批（子 Agent「reviewer」）`。
- 子卡片终态文案：`completed` 完成 / `max_steps` 已达步数上限 / `budget_exceeded` 超出预算 / `cancelled` 已停止 / `error` 执行出错 / `interrupted` 已中断。

---

## 9. 分阶段 A–D：模块改动、依赖与验收命令

| 阶段 | 范围 | 新增 | 修改 | 验收命令 | 估时 |
|---|---|---|---|---|---:|
| **A 数据与运行时骨架** | driver 抽取、run-header 新字段、`RECORD_TYPES` 两条、`listRuns` 过滤、父子取消骨架、开关默认 false（无委派工具） | `subagents/manager.js`（树/闸门/drain 骨架）、`subagents/budget.js` | `loop.js`（拆 `runAgentLoop(ctx)` + finally 加 drain）、`session.js`（header/闭集/listRuns/对账）、`store.js`（`DEFAULT_AGENT_SETTINGS.subagents`）、`ipc.js`（settings 投影）、`agent.js`（无行为变化） | `npm test`（54 套件/759 项只增不减）、`npm run test:electron`、`test:agent`、`test:stress`、`test:agent-only` | 3–4 |
| **B 委派工具与权限继承** | 4 工具注入、收紧矩阵、审批归属、`SubagentResult` | `subagents/tools.js`、`subagents/result.js` | `loop.js`（toolCtx 带 depth/subagentId/budget）、`permissions.js`（收紧入口）、`approvals.js`（事件透传 subagent 元数据）、`context.js`（一句委派指引）、`agentUi.js`（审批来源标注） | `npm test -- agent-subagent-permissions agent-subagent-manager agent-subagent-result`、`test:agent` | 3–4 |
| **C 嵌套 UI**（发布门槛） | 三个事件、子卡片、历史还原、状态行、收起全部、记录查看 | — | `agent.js`（`subagents` 状态、handleEvent 三分支、buildSummary 有界）、`agentUi.js`（createSubagentCard/updateSubagentCard/appendHistoryTimeline/statusText）、`index.html` + CSS | `npm test -- renderer-regressions`、`npm run test:electron`、`test:agent`、`npm run test:subagent` | 2–3 |
| **D 预算与观测** | 并发/深度/预算扣减、`agent-limit{scope:'subagent'}`、用量汇总、设置项 | — | `subagents/budget.js`（token 部分）、`subagents/manager.js`（闸门）、`loop.js`（usage 汇总）、`session.js`（finishRun）、`agentUi.js`（记录列表过滤子 run）、`settings.js`（开关/并发/深度/预算项） | `npm test -- agent-subagent-budget`、`test:stress`、全量五项 | 2–3 |
| **合计** | | | | | **10–14** |

**依赖顺序**：A → B → C → D（硬依赖：B 需要 A 的 driver 与 manager；C 需要 B 的结果形态冻结；D 依赖 B/C 的用量字段）。**C 与 D 在 B 完成后可并行**（C 改渲染层、D 改主进程预算）。每阶段结束按团队约定 commit + push，并跑新增单测 + 既有四项回归；A/B 可先合入 `master` 默认关闭（不发布），**C 完成前不发布 v2.4**。

---

## 10. 测试策略与夹具

### 10.1 单测（Jest，无 Electron）

| 文件 | 覆盖 |
|---|---|
| `test/unit/agent-subagent-permissions.test.js` | §4.2 收紧矩阵 3×4 全组合；子档位永不为 full-auto；父 readonly 时子无 ask 工具成功执行 |
| `test/unit/agent-subagent-manager.test.js` | 并发上限（第 3 个 spawn 返回 `concurrency_limit`）；深度上限（depth=maxDepth 无委派工具）；`maxSubagentsPerRun`；重名拒绝；`drainDescendants` 子优先顺序 |
| `test/unit/agent-subagent-budget.test.js` | 预留/结算/退回；步数与工具调用超限终止；`budget_exhausted` 错误码；父 usageTotal 含子用量且不重复 |
| `test/unit/agent-subagent-session.test.js` | run-header 新字段读写；`RECORD_TYPES` 接受 `subagent-start/end`；`listRuns` 新过滤；`includeSubagents:false` 默认；旧数据（无 parentRunId）读取兜底 |
| `test/unit/agent-subagent-recovery.test.js` | 父子都 running → 都标 interrupted；父先标子后标的顺序补丁；`continueFromRunId` 传子 runId 报 `subagent_not_continuable` |
| `test/unit/agent-subagent-result.test.js` | `output` 8000 字截断；`diagnostic` ≤4096 字节；`outputSchema` 校验失败 → `output_schema_mismatch`；诊断不含凭据/文件内容 |

### 10.2 Electron E2E（新增 `npm run test:subagent` → `test/electron/agent-subagent.cjs`）

仿 `test/electron/agent-loop.cjs`：临时 userData、临时工作区、隐藏 BrowserWindow、真实 preload/IPC、loopback 模型服务器（父模型第一轮返回 `subagent` tool_call，子 run 走第二套脚本化响应）。

用例：父委派 1 个子任务 → 子卡片出现 → 子完成 → 父最终回答与落盘还原；父 full-auto → 子卡片显示「标准（已收紧）」且子 `write_file` 弹审批；父只读 → 子写被拒且不弹卡；并发第 3 个返回 `concurrency_limit`；`maxDepth:1` 子无委派工具；取消父 → 子也 cancelled 且 `getActiveAgentRunCount()` 归零；子审批卡带 `subagent` 元数据与子名称；子 `subagentMaxSteps:2` 超步 → 父收到 `stopReason:'max_steps'` 并继续；崩溃恢复父子都 interrupted。

### 10.3 夹具与回归

- **模拟子 run**：不引入真实子进程；用 loopback 模型服务器按调用顺序返回脚本化响应（父首轮 tool_calls=`subagent`，子 run 的请求走另一条预设队列）；`subagent` 审批用现有 `respondAgentApproval`。
- **回归（发布门槛）**：`npm test`（54 套件 / 759 项只增不减）、`test:electron` 60、`test:agent` 48+1+3、`test:stress` 7+1、`agent-only` 27；`docs/test-change-log-v2.md` 追加章节，不删既有断言。
- **回滚验证**：关闭开关后跑 v2.3.0 验收用例；装回 v2.3.0 打开 v2.4 数据不崩溃。

---

## 11. 风险与不做

| 风险 | 影响 | 缓解 |
|---|---|---|
| token 翻倍 | 一个父任务 + 2 个子 = 3 倍上下文成本 | 默认关闭；`subagent` 启动审批展示预计预算；`subagentTokenBudget` 默认父剩余 50%；实时用量与父汇总 |
| 审批风暴 | 子 Agent 写/命令逐个审批，弹窗连出 | 子上限 standard；启动委派本身一次审批；「停止运行」一键全停；卡片标来源 |
| 取消竞态 | 父子互相等待、终态重复 | 子优先 drain + 2s 超时强杀；子 `finally` 幂等；终态由外层 `endEmitted` 守卫唯一发 |
| 恢复复杂度 | 重启后父子状态不一致、孤儿 run | 父标 interrupted 时补标子；`reconcileAgentRuns` 不单独为子生成消息；不支持子 run 继续执行 |
| `loop.js` 拆分引入回归 | 759 项测试红 | A 阶段只做等价重构；先跑全量回归再进 B；driver 显式 ctx，不读模块级可变状态 |
| 子 Agent 逃逸工作区 | 通过 path/符号链接访问工作区外 | 子 run 的 `toolCtx.workspace` 直接继承父快照；路径工具仍走 `workspaces.resolveInside` |
| 子 Agent 读父上下文 | 越权 | 默认 `fork:false`，子只有 systemContent + task |

**明确不做（v2.4）**：跨对话子 Agent；>2 层嵌套；子 Agent 独立工作区；与外部引擎混用；子 Agent 独立模型配置/system prompt；子结果伪造为父助手消息；远程/第三方子 Agent；竞速择优；`subagent_fork`；子 Agent 长期记忆/跨 run 复用；用户手动创建子 Agent；子 run 继续执行/断点续跑；子卡片实时子输出流；委派工具「同 root 后续 auto」。

---

## 12. 待确认问题（不阻塞 A 阶段）

1. `send_message` 的「空闲排队」语义（目标子 run 已结束是否报错）需在 B 阶段定稿时明确。
2. 子 run 是否允许继承父的 `mcpServerIds`（本方案默认沿用父对话的 MCP 选择；若产品要求子不碰 MCP，可加开关）。
3. 设置页子步数/工具调用上限是否开放可调（PRD 说「可显示默认值并可调」，D 阶段定 UI 形态）。
4. 子卡片是否显示子 run 的最终 `output` 全文（默认只 2000 字预览 + 查看完整记录）。
