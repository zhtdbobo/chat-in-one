# chat-in-one v2.3 架构方案：子智能体（Subagent）

- 状态：架构设计稿（v2.2 M1 实施中，本方案只写文档）
- 日期：2026-12-17
- 基线：v2.1.1 已发布（HEAD 86e6649）；v2.2 正在实施 M1（外部 Codex 后端），本文档以「v2.2 交付后」为落地前提
- 依据：`docs/agent-v2.2-borrowed-designs.md` §4（DSH SubagentRuntime / Codex multi_agent，主要依据）；`docs/agent-v2.1-v2.2-roadmap.md` §3.2 第 7 行（子 Agent 明确后置、v2 已预留 `parentRunId`）；`docs/agent-v2.2-arch.md`（external/ 模块与 loop.js 集成方式）
- 范围：只新增本文档；不改 `src/`、不改 `package.json`、不 git commit

---

## 0. 结论摘要

1. **循环不复制**：`loop.js` 的 `handleAgentRequest`（第 262 行起）抽出内层可重入 driver `runAgentLoop(ctx)`，父 run 与子 run 都调它；`handleAgentRequest` 退化为「请求解析 + 权限/工作区解析 + 建 run + 调 driver + 收尾」。抽出的边界是「一次模型请求 + 工具调度 + 审批」，不是整个函数。
2. **新增 `src/js/main/agent/subagents/`**：`manager.js`（父子树、生命周期、并发/深度闸门、级联取消）、`tools.js`（`subagent` / `list_agents` / `send_message` / `interrupt_agent` 四个委派工具）、`budget.js`（父子共享预算池与扣减）。
3. **委派工具默认 `permission:'ask'`**：启动子 Agent 是一次「会花 token、可能写文件」的动作，必须用户确认一次；`list_agents`/`send_message`/`interrupt_agent` 为 `auto`（只读树信息/同树通信）。
4. **权限继承是最关键的安全设计**：子 Agent 有效权限 = `stricter(parentEffective, requested)`；**`full-auto` 永不继承**（子 run 上限锁 `standard`，需要写时逐次审批）；子不能扩大/切换工作区、不能跨对话；审批走同一 `ApprovalBroker`，卡片标注来源子 Agent。
5. **预算与并发**：默认并发 2、深度 1（可配 2）；步数/工具调用/token 三份预算在父子间共享扣减，超限发 `agent-limit` 并回填 `budget_exceeded`，不静默截断。
6. **取消级联、子优先释放**：父 `abort` → `drainDescendants()` 先取消子（含 `turn/interrupt` 外部子进程）→ 再收父；子 run 的 emitter/seq 独立，但终态回填到父的 `agent-tool-result`。
7. **数据只增不改**：`run-header` 增 `parentRunId`/`depth`/`name`/`outputSchema`（可选）；子 run 独立 JSONL；索引增父子字段；`RECORD_TYPES` 只加 `subagent-start`/`subagent-end` 两条；`schemaVersion` 仍为 2。
8. **事件与 UI**：新增 `agent-subagent-start`/`agent-subagent-update`/`agent-subagent-end`；时间线嵌套子 Agent 卡片（名称/任务/状态/耗时/token/结果折叠）；与 v2.2 的 `agent-todo` 面板并列不冲突（todo 在父层，子卡片内不再嵌套 todo）。
9. **不做**：跨对话子 Agent、>2 层嵌套、子 Agent 独立工作区、与外部引擎（Codex multi_agent）混用一套模型。
10. **估算**：A 数据与运行时骨架 3–4 人日 → B 委派工具与权限继承 3–4 人日 → C UI 嵌套展示 2–3 人日 → D 预算与观测 2–3 人日，合计 **10–14 人日**（与 borrowed-designs §4 的 8–12 人日同量级，含测试）。

---

## 1. 现状锚点（v2.2 交付后）

| 位置 | 事实 | 对子 Agent 的意义 |
|---|---|---|
| `loop.js:37` `activeRuns`（Map controller→{controller,done}） | 全进程 run 注册表，`shutdownAgentRuns` 遍历它 | 子 run 也注册进来即可被关停；但需要父子标记才能级联 |
| `loop.js:39` `activeChatControllers` | `chatId → controller`，一对话一 run | 子 run **不占用** chatId 槽位（否则父子互斥）；用独立 `activeSubagentControllers` |
| `loop.js:262` `handleAgentRequest` | 约 1050 行的单函数：解析 → 建 run → 循环 → 收尾 | 必须抽出内层 driver，否则子 Agent 只能复制循环 |
| `loop.js:276` `createAgentEmitter(reply, base)` | `seq` 单调、文本合帧 | 子 run 用独立 emitter（独立 `seq`），经同一 `reply` 但带 `subagentId` 区分 |
| `loop.js:288` `getApprovalBroker()` | 单例 broker，`requestId` 隔离 | 子 run 用 `requestId` 派生子 key（`${requestId}#sa${n}`）避免与父审批串号 |
| `loop.js:409` `createRun({...})` | run-header 字段固定 | 需新增可选 `parentRunId/depth/name/outputSchema` |
| `loop.js:580` `toolCtx` | `{workspace, signal, settings}` | 子 run 的 `toolCtx` 必须带 `depth`/`subagentId`/预算句柄 |
| `loop.js:727` `for (let step = 1; step <= maxSteps; step++)` | 主循环体 | driver 的抽取边界 |
| `loop.js:1077` `evaluatePermissionMode(effectiveMode, ...)` | 按 run 的档位裁决 | 子 run 的 `effectiveMode` 由父档位收紧而来 |
| `loop.js:1097` `broker.open({...})` | 审批入 broker | 子 run 打开审批需带 `subagent` 元数据 |
| `loop.js:1327` `shutdownAgentRuns` | abort 全部 + external hooks | 需加 `drainDescendants()` |
| `session.js:14` `RECORD_TYPES` | 闭集，非法 type 被 `appendRecord` 丢弃 | 新记录类型必须加入闭集 |
| `session.js:521` `createRun` | 写 `run-header`（v:1） | 加可选字段，`v` 仍为 1 |
| `session.js:752` `listRuns(filter)` | 只支持 `chatId/status/permissionMode` | 加 `parentRunId`/`rootRunId`/`depth` 过滤 |
| `session.js:517` `markInterruptedRuns` | 非本进程 active 的 running → interrupted | 父子都 running 时天然都会被标；需补父子一致性 |
| `permissions.js:32` `PERMISSION_MODES` | `readonly/standard/full-auto` | 子 Agent 有效档位上限 `standard` |
| `permissionState.js:39` `stricterPermissionMode` | 已有更严格者比较 | 直接复用于权限继承 |
| `registry.js:101` `extraTools` | 支持注入额外工具 | 委派工具按深度注入，不需要改 registry |
| `agent.js:951` `handleEvent` | unknown type 忽略 | 新增子 Agent 事件对旧渲染层安全 |
| `agentUi.js:981` `createProcessShell` | 过程块，含「收起全部」 | 子 Agent 卡片复用同一折叠语义 |

---

## 2. 运行时架构

### 2.1 模块划分

```
src/js/main/agent/subagents/
  manager.js   父子树（rootOf/descendants）、spawn/fork、并发与深度闸门、
               级联取消（drainDescendants）、生命周期与结果汇总
  tools.js     委派工具定义：subagent / list_agents / send_message / interrupt_agent
  budget.js    父子共享预算池：steps / toolCalls / tokens 的 acquire 与扣减、超限信号
  result.js    SubagentResult 组装与有界化（output/structured/diagnostic/stopReason）
```

复用（不改）：`agent/events.js`、`agent/session.js`、`agent/approvals.js`、`agent/permissions.js`、`agent/permissionState.js`、`agent/workspaces.js`。

### 2.2 `loop.js` 抽成可重入函数（关键改造）

现状：`handleAgentRequest`（262 行）从解析请求一路写到 `finally`，中间是 727 行的 `for` 循环。改造后拆成两层：

```
handleAgentRequest(event, requestData)         // 外层：一次对话请求（保持现有签名/行为）
  ├─ 解析 chatId/requestId/provider/workspace/permissionMode（现有 264–407 行逻辑不动）
  ├─ 建 run（现有 409 行，加可选 parentRunId/depth/name）
  ├─ 注册 activeRuns / activeChatControllers / acquireWorkspace（现有 417–418）
  ├─ 构造 ctx（见 2.3）
  ├─ await runAgentLoop(ctx)                   // ← 新：内层 driver
  └─ 收尾（现有 1264–1315 行的 catch/finally 逻辑）

runAgentLoop(ctx)                              // 内层：可重入、无全局副作用
  ├─ 727 行起的 for 循环（step 1..maxSteps）
  ├─ 734 fitBudget、835 normalizeToolCalls、940 assistantToolCallsMessage、945 entries 全部保留
  ├─ 1066 checkPermission / 1077 evaluatePermissionMode / 1097 broker.open 保留
  └─ return { terminalStatus, finalText, usageTotal, stepSummaries, terminalError }
```

**抽取原则（必须遵守）**：

1. **ctx 显式化**：`{ run, chatId, requestId, emitter, controller, broker, runStore, registry, workspace, toolCtx, history, systemContent, maxSteps, maxToolCallsPerStep, permissionMode, getEffectivePermissionMode, budget, depth, subagentId, parentRunId }`。driver 内不读模块级可变状态（`activeRuns`/`activeChatControllers` 由外层管）。
2. **不复制循环**：子 Agent 的 `runAgentLoop` 调用与父完全同一条代码路径；差异只在 ctx 的字段（更严的权限、独立 emitter、共享预算）。
3. **终态由外层发**：driver 返回终态，`stream-end`/`stream-error`/`run-end` 仍由外层发（子 run 由 manager 发），保证「终态唯一」守卫只有一处。
4. **不能整段复制 `handleAgentRequest` 给子 Agent**：那会带来双份凭据解析、双份 MCP 桥、双份工作区 acquire。子 run 的 MCP 与凭据由父 ctx 传入（见 §3.4 明确不做项）。

### 2.3 emitter / seq / 取消的隔离与联动

| 维度 | 父 run | 子 run | 联动规则 |
|---|---|---|---|
| emitter | `createAgentEmitter(reply, {chatId, requestId, providerId, modelName})` | 独立 emitter，`base` 加 `subagentId`、`parentRunId`、`depth` | 子 emitter 的 `seq` 独立从 0 起；渲染层按 `subagentId` 分组，不与父 seq 比较 |
| 通道 | `agent-event` / `stream-*` | 同通道 | 子 run 的 `stream-chunk` **不外发**（父不把子文本混进主回答）；子文本只经 `agent-subagent-update` 摘要与最终 `agent-tool-result` 回填 |
| controller | 每对话一个 | 每子 run 一个（`activeSubagentControllers` Map） | 子 controller 的 `signal` 同时监听父 signal（`parent.signal.addEventListener('abort', ...)`） |
| requestId | 原始 `requestId` | `${requestId}#sa${n}`（派生子 key） | broker 按 requestId 隔离；取消父时 `broker.cancelRun(parentRequestId)` 之外还要逐个 `cancelRun(childRequestId)` |
| 取消传播 | 用户点停止 | 父 abort → 子 abort → 子 `finally` | `drainDescendants()` **子优先**：先取消全部子、等子 `done`，再收父 |
| 审批 | 父卡片 | 子卡片（标 `subagent`） | 同一个 broker 单例，卡片标题/来源写明「子 Agent「name」」 |

**子 run 事件是否进父时间线**：进，但只进「子 Agent 卡片」这一层（`agent-subagent-start/update/end`），子 run 内部的 `agent-tool-call`/`agent-tool-result` **不进父时间线**（否则父时间线爆炸）；这些只写子 run 自己的 JSONL，用户在子卡片展开时可点「查看完整记录」走 `get-agent-run(childRunId)` 打开。

### 2.4 生命周期

```
parent calls subagent tool
  → manager.spawn({ parentCtx, task, name, mode?, outputSchema? })
     ├─ 校验：深度/并发/预算/权限/工作区（任一不满足 → 立即返回错误，不建 run）
     ├─ createRun({ parentRunId, depth, name, outputSchema, ... })   // 子 JSONL
     ├─ registry = createToolRegistry({ extraTools: depth < maxDepth ? delegationTools : [] })
     ├─ emitter = createAgentEmitter(reply, { subagentId, parentRunId, depth })
     ├─ emit agent-subagent-start → 父
     └─ await runAgentLoop(childCtx)
  → 结果：SubagentResult{ output, structured, diagnostic, stopReason }
  → emit agent-subagent-end → 父；父把结果作为该 tool_call 的 result 回填
```

子 run 的 `stopReason` ∈ `completed | max_steps | budget_exceeded | cancelled | error | interrupted`。

---

## 3. 委派工具 schema

### 3.1 `subagent`（启动子任务）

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

- `permission:'ask'`：启动子 Agent 会消耗 token、可能触发写/命令审批，必须用户确认一次。审批卡片展示：子 Agent 名称、任务摘要（≤500 字）、请求档位、预计预算、工作区。
- `mode` 只能「更严格」：`readonly` < `standard`；传 `full-auto` → `invalid_arguments`（明确不支持）。
- `mutating:false` 表示工具本身不直接改文件（实际副作用由子 run 内工具逐个审批），但 `risk:'command'` 让审批卡片用醒目的风险色。

### 3.2 `list_agents`（列同树成员）

```json
{
  "name": "list_agents",
  "parameters": { "type": "object", "properties": {} },
  "permission": "auto", "risk": "read", "mutating": false, "source": "subagent"
}
```

返回同树（同一 root）所有成员：`[{ subagentId, name, depth, status, task 摘要, startedAt, durationMs, tokenUsage }]`，上限 32 条、每条 ≤400 字。

### 3.3 `send_message`（仅同树）

```json
{
  "name": "send_message",
  "parameters": {
    "type": "object",
    "properties": {
      "to": { "type": "string", "description": "目标子 Agent 名称（同树）" },
      "message": { "type": "string", "description": "消息内容，≤2000 字" }
    },
    "required": ["to", "message"]
  },
  "permission": "auto", "risk": "read", "mutating": false, "source": "subagent"
}
```

v2.3 只支持「运行中 steer / 空闲排队」两种投递；目标不存在或跨树 → `unknown_subagent` / `not_same_tree`。

### 3.4 `interrupt_agent`（可选，建议 v2.3 后段）

```json
{
  "name": "interrupt_agent",
  "parameters": { "type": "object", "properties": { "name": { "type": "string" } }, "required": ["name"] },
  "permission": "ask", "risk": "command", "mutating": false, "source": "subagent"
}
```

### 3.5 返回值形态

```jsonc
// 工具 result（进父 run 的 tool-result，同时是模型看到的 tool message）
{
  "ok": true,
  "output": "子 Agent 的最终文本（≤8000 字，超出截断并标 truncated）",
  "structured": { /* outputSchema 校验通过时为对象，否则缺省 */ },
  "diagnostic": "失败/停止原因摘要（≤4096 字节，脱敏：不含文件内容、命令输出原文、凭据）",
  "stopReason": "completed",
  "subagentId": "sa-1", "runId": "r-…", "name": "reviewer",
  "durationMs": 4213, "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0 }
}
```

- `diagnostic` **硬上限 4096 字节**（DSH 同口径），超长截断；只放「哪一步失败、错误码、是否超预算」，不放工具原文。
- `structured` 若 `outputSchema` 校验失败 → `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`，不把原始文本塞进 structured。

### 3.6 工具注入规则

- 由 `registry.js:101` 的 `extraTools` 注入，不改 registry 本体。
- **仅当 `depth < maxDepth` 时注入 `subagent`/`list_agents`/`send_message`**；`depth === maxDepth` 的子 run 只有内置工具 + MCP（不能无限嵌套）。
- `noTools`（旧「仅对话」）下不注入任何委派工具。
- 外部后端（`backend:'codex-cli'`）不注入委派工具：外部引擎用自己的 multi_agent（见 §9 不做项）。

---

## 4. 权限继承模型（最关键的安全设计）

### 4.1 继承公式

```
childEffective = stricter(parentEffective, requestedMode)
childEffective = min(childEffective, 'standard')          // full-auto 永不继承
parentEffective = getEffectivePermissionMode()            // loop.js:405，读权威态
```

- `requestedMode` 来自工具参数 `mode`（缺省 = 继承父档位）。
- **`full-auto` 硬上限**：即使父 run 处于 full-auto，子 run 一律降为 `standard`；子 run 的写/命令**逐次审批**。理由：full-auto 的授权是用户对「这个对话 + 这个工作区 + 这一次确认」的信任，不能隐式扩散到模型自建的子任务。
- 子 run 的 `permissionMode` 写入自己的 run-header 与 `agent-subagent-start` 事件，UI 卡片显示「只读」/「标准（已收紧）」徽标。

### 4.2 权限收紧矩阵（测试基线）

| 父档位 | 请求 `readonly` | 请求 `standard` | 请求 `full-auto` | 缺省 |
|---|---|---|---|---|
| `readonly` | readonly | readonly | 拒绝（`invalid_arguments`） | readonly |
| `standard` | readonly | standard | 拒绝 | standard |
| `full-auto` | readonly | standard | **standard（收紧）** | standard |

不变量（必须由单测断言）：

1. 子 run 的 `permissionMode` 永不为 `full-auto`。
2. 子 run 的 `permissionMode` 排序值 ≤ 父 run 的排序值。
3. 父 `readonly` 时子 run 不能出现任何 `ask` 工具的成功执行（只能 `denied`）。

### 4.3 工作区与对话边界

- **不能扩大工作区**：子 run 的 `workspace` 就是父 run 的 workspace 快照（同 id、同 path），`toolCtx.workspace` 直接继承；不接受任何来自模型/渲染层的 path。
- **不能切换工作区**：子 run 没有 `workspaceId` 请求字段；`agent-subagent-start` 里带的是父的 workspace，UI 只读展示。
- **不能跨对话**：子 run 的 `chatId` = 父 chatId（用于 run 归属与清理），但**不占用** `activeChatControllers`；`activeSubagentControllers` 独立计数。
- **不能读父对话敏感内容**：默认 `fork:false`——子 run 的 `history` 从空开始，只有 `systemContent`（工作区 AGENTS.md 摘要 + 安全约束）+ `task`。不做 `subagent_fork`（v2.3 明确不做，见 §9）。

### 4.4 审批归属

- 子 run 的写/命令/MCP 工具仍走同一个 `ApprovalBroker`（`loop.js:1097` 路径不变），但：
  - `requestId` 用派生子 key（`${parentRequestId}#sa${n}`），与父审批互不串号；
  - `agent-approval-request` 增 `subagent: { subagentId, name, depth }`；
  - 审批卡片标题显示「子 Agent「reviewer」请求执行…」，并在卡片上标注「来源：子 Agent（第 1 层）」；
  - 用户拒绝 → 子 run 收到 `permission_denied`，子 run 继续（与现有语义一致），最终 `stopReason` 可能是 `completed`（子自己决定收尾）或 `error`。
- 并发审批：父与多个子可能同时挂起审批，broker 现有 pending Map 天然支持；UI 弹窗按到达顺序列出，每项独立决定。

### 4.5 拒绝与降级的可见性

- 父档位 full-auto 但子被收紧 → `agent-subagent-start` 带 `permissionTightened:true` + `parentPermissionMode:'full-auto'`，UI 卡片提示「父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）」。
- 子 run 因权限被拒导致任务无法完成 → `diagnostic` 写 `permission_mode_denied`，父模型可据此换策略（例如改只读方案）。

---

## 5. 预算与并发

### 5.1 上限常量（`budget.js`）

| 项 | 默认 | 可配 | 说明 |
|---|---:|---|---|
| `maxConcurrentSubagents` | 2 | 1–4（settings.agent） | 同一次根 run 内同时运行的子 Agent 数 |
| `maxDepth` | 1 | 1–2 | 1 = 只允许一层子 Agent；2 = 允许孙 Agent |
| `maxSubagentsPerRun` | 4 | 1–8 | 单次根 run 累计创建的子 Agent 数（防「无限重启子任务」） |
| `subagentMaxSteps` | 12 | 1–50 | 子 run 的步数上限（独立于父的 maxSteps） |
| `subagentToolCallBudget` | 60 | 1–200 | 子 run 工具调用上限 |
| `subagentTokenBudget` | 父剩余预算的 50% | — | 见 5.2 |
| `subagentOutputChars` | 8000 | — | 回填给父的 output 上限 |
| `diagnosticBytes` | 4096 | — | diagnostic 上限 |

### 5.2 预算扣减（父子共享池）

```
rootBudget = {
  steps:  父 maxSteps + Σ(允许的子 subagentMaxSteps)     // 只在 spawn 时预留
  toolCalls: MAX_TOOL_CALLS_PER_RUN (200, loop.js:23)
  tokens: 父 contextWindowTokens 派生 / 或父 usageTotal 上限（可配，默认不限硬值）
}
```

- **预留式**：`spawn` 时 `budget.acquire('steps', subagentMaxSteps)` 与 `acquire('toolCalls', subagentToolCallBudget)`；子 run 结束时按实际用量 `settle` 退回未用部分。
- **超限终止**：子 run 在 `for` 循环每步开头检查 `budget.exhausted()`；超限 → 发 `agent-limit{kind:'budget_exceeded', scope:'subagent'}`，`terminalStatus='max_steps'`（复用现有枚举）或新增 `budget_exceeded` 写入 `stopReason`，并回填 `diagnostic`。
- **父侧可见**：`agent-subagent-update` 每步带 `usage`；父 run 的 `stream-end.usageTotal` 含子 run 用量（`addUsage` 汇总），保证成本可见。
- **不静默截断**：预算不足时 `spawn` 直接失败并返回明确错误码（`budget_exhausted` / `concurrency_limit` / `depth_limit` / `subagent_limit`），让父模型自己决定是否降级任务。

### 5.3 并发闸门

- `manager` 持有 `activeByRoot: Map<rootRunId, Set<subagentId>>`；`spawn` 前检查 `size < maxConcurrentSubagents`，超限**不排队**（直接返回 `concurrency_limit`），避免父 run 卡死等子。
- 全局并发：`activeRuns.size`（loop.js:37）已含子 run；再加 `MAX_TOTAL_RUNS = 8` 硬上限，超过直接拒绝，防止多对话 × 多子 Agent 叠加耗尽内存。
- 同一子 Agent 名称在同一 root 内唯一（`name` 冲突 → `duplicate_subagent_name`）。

---

## 6. 取消与恢复

### 6.1 级联取消（子优先）

```
用户停止 / 父 run abort / 应用退出
  → manager.drainDescendants(rootRunId)
      ├─ 对每个活跃子（按 depth 降序，深的先）：
      │    ├─ childController.abort()
      │    ├─ broker.cancelRun(childRequestId)      // 挂起审批 → cancelled
      │    ├─ 若是外部子引擎：turn/interrupt + killTree
      │    └─ await child.done（超时 2s 后强杀）
      └─ 返回后父才继续自己的 finally
```

- 父 `finally`（loop.js:1288–1314）新增：`await manager.drainDescendants(run.runId, 2000)`，位置在 `broker.cancelRun(requestId)` **之后**、`runStore.finishRun` **之前**。
- `shutdownAgentRuns`（loop.js:1327）遍历 `activeRuns` 时先 `drainDescendants` 再 abort 父，避免父先死、子成孤儿。
- 子 run 的 `finally` 必须幂等（重复 abort 不报错），并保证 `runStore.finishRun` 一定被调用（否则重启后只能靠 `markInterruptedRuns` 兜底）。

### 6.2 重启与对账

- `markInterruptedRuns`（session.js:517）：现有逻辑把「非本进程 active 的 running」标 interrupted，父子都 running 时天然都会命中。**补充一致性**：若父被标 interrupted 而子仍是 running（异常顺序），把子也标 interrupted，并在子 JSONL 追加 `run-end{status:'interrupted', reason:'parent_interrupted'}`。
- `reconcileAgentRuns`（session.js:969）：启动对账时，**子 run 不单独生成对话消息**（子 run 没有独立 assistant 消息），只更新父消息的 `agent` 摘要里的子 Agent 卡片状态。
- 恢复语义：**不支持「继续执行」子 run**（`continueFromRunId` 传子 runId → 明确报错 `subagent_not_continuable`）。原因：子 run 的上下文是父在特定时刻的委托，重放会与父当前状态不一致。用户可在父层重新发消息，让模型重新委派。

### 6.3 取消竞态

| 竞态 | 处理 |
|---|---|
| 父取消的同时子刚完成 | 子结果丢弃（父已终态），子 run 记录仍完整落盘；父 `agent-tool-result` 写 `cancelled` |
| 子取消的同时审批刚通过 | 与现有「审批通过但已 abort」一致：**不执行**（loop.js:1148–1152 的 `!entry.finalized` + `controller.signal.aborted` 守卫） |
| 同一子被两次 interrupt | `interrupt_agent` 幂等，第二次返回 `already_stopped` |
| 父 `finally` 等子超时 | 2s 超时后强杀子 controller（拒绝其 promise），父继续收尾；子 JSONL 靠 `markInterruptedRuns` 兜底 |

---

## 7. 数据模型

### 7.1 `run-header` 新增字段（全部可选）

```jsonc
{
  "type": "run-header", "v": 1,          // v 不变
  "runId": "r-…", "chatId": "chat-1", "requestId": "req-1#sa1",
  "parentRunId": "r-parent…",            // 子 run 才有
  "rootRunId": "r-root…",                // 便于按树查询（父 run 也写，= 自己）
  "depth": 1,                            // 父 run = 0
  "name": "reviewer",                    // 子 Agent 名称；父 run 无
  "outputSchema": { /* 可选，原样存 */ },
  "task": "审查 src/js/agent.js 的错误处理", // 可选，≤2000 字，审计用
  "workspace": { "id": "ws-default", "name": "默认工作区", "path": "D:\\…" },
  "permissionMode": "standard"
}
```

- 旧数据无这些字段 → 视为 `depth:0`、`parentRunId:null`、`rootRunId:runId`（读取时兜底，不批量改写）。
- `schemaVersion` 仍为 2（`chats` 的导出字段不变，子 run 不产生对话消息）。

### 7.2 子 run 独立 JSONL

- 复用 `RunStore`，文件名不变（`<userData>/agent-runs/<runId>.jsonl`）。
- 索引 `index.json` 的 run 条目新增：`parentRunId`、`rootRunId`、`depth`、`name`。
- `listRuns(filter)`（session.js:752）新增过滤：`parentRunId`、`rootRunId`、`depth`、`includeSubagents`（默认 false —— 现有 UI 的「运行记录」列表不应被大量子 run 淹没）。
- `deleteRunsForChats`（session.js:680）：删对话时按 `chatId` 删除，子 run 同 chatId 天然被带走。

### 7.3 `RECORD_TYPES` 扩展

`session.js:14` 的闭集新增两条：

```js
'subagent-start', 'subagent-end'
```

- `subagent-start { subagentId, name, depth, task摘要, permissionMode, outputSchema? }`
- `subagent-end { subagentId, stopReason, durationMs, usage, outputChars, diagnosticBytes }`
- 子 run 自己的 JSONL **不需要** `subagent-start/end`（它的 header 已说明身份）；这两条只写**父 run**，用于父时间线还原。

### 7.4 父消息摘要（有界）

`message.agent.subagents`（可选，≤4KB）：

```jsonc
[{ "subagentId":"sa-1", "name":"reviewer", "depth":1, "status":"completed",
   "task":"审查错误处理", "durationMs":4213, "usage":{"total_tokens":8123},
   "outputPreview":"前 200 字…", "truncated":false }]
```

`boundSummary`（agent.js:1703，64KB 总预算）内优先保留 `subagents` 的紧凑字段，`outputPreview` 超限先截。

---

## 8. 事件与 UI

### 8.1 事件契约

| 事件 | 字段 | 时机 |
|---|---|---|
| `agent-subagent-start` | `subagentId, parentRunId, rootRunId, name, depth, task（≤500 字）, permissionMode, parentPermissionMode, permissionTightened, maxSteps, workspace` | 子 run 建好、开跑前 |
| `agent-subagent-update` | `subagentId, status('running'|'awaiting_approval'|'cancelled'), step, maxSteps, phase, lastToolTitle, usage, durationMs` | 子 run 每步结束 / 状态变化（节流 ≥200ms） |
| `agent-subagent-end` | `subagentId, stopReason, status, durationMs, usage, outputPreview（≤200 字）, outputChars, truncated, diagnostic, errorCode?` | 子 run 终态 |
| `agent-limit`（复用） | `kind:'budget_exceeded'|'concurrency_limit'|'depth_limit', scope:'subagent', subagentId?` | 预算/闸门触发 |

- 全部走现有 `agent-event` 通道；旧渲染层 unknown type 忽略（agent.js:951 的 default 分支）。
- `agent-subagent-*` 的 `seq` 用**父 emitter** 发（保证父时间线顺序稳定），子 emitter 只用于子内部记录与子卡片明细。

### 8.2 时间线渲染（`agentUi.js`）

- 新卡片 `createSubagentCard(sub)`：`<details class="agent-subagent-card">`，summary 行显示：图标 + 名称 + 任务摘要（≤60 字）+ 状态徽标 + 耗时 + token；展开后显示完整任务、权限徽标（含「已收紧」）、最终输出（折叠，≤2000 字预览 + 「查看完整记录」按钮 → `get-agent-run(childRunId)`）。
- 位置：与工具卡同级，插入到父时间线的 `agent-process-body` 内，**按 `subagent-start` 到达顺序**排列；子卡片内部**不再嵌套**父层的 todo 面板（避免视觉重复）。
- `appendHistoryTimeline`（agentUi.js:1995）从 `agent.subagents` 还原同样卡片（`history:true`，不显示实时状态动画）。
- 「收起全部」（agentUi.js:997）选择器需包含 `details.agent-subagent-card`，保持一键全收。
- 与 v2.2 `agent-todo` 面板共存：todo 面板在父层（步骤区之前），子 Agent 卡片在步骤区内；子 run 的 todo（若子自己调用 `todo_write`）只写子 JSONL、不渲染到父时间线，避免多份 todo 混淆。

### 8.3 状态行与文案

- 父状态行：`正在等待子 Agent（1/2 运行中）`；有子等待审批时 `等待审批（子 Agent「reviewer」）`。
- 子卡片终态文案：`completed` 完成 / `max_steps` 已达步数上限 / `budget_exceeded` 超出预算 / `cancelled` 已停止 / `error` 执行出错 / `interrupted` 已中断。

---

## 9. 测试策略

### 9.1 单测（Jest，无 Electron）

| 文件 | 覆盖 |
|---|---|
| `test/unit/agent-subagent-permissions.test.js` | §4.2 收紧矩阵 3×4 全组合；子档位永不为 full-auto；父 readonly 时子无 ask 工具成功执行 |
| `test/unit/agent-subagent-manager.test.js` | 并发上限（第 3 个 spawn 返回 `concurrency_limit`）；深度上限（depth=maxDepth 无委派工具）；`maxSubagentsPerRun`；重名拒绝；`drainDescendants` 子优先顺序 |
| `test/unit/agent-subagent-budget.test.js` | 预留/结算/退回；步数与工具调用超限终止；`budget_exhausted` 错误码；父 usageTotal 含子用量 |
| `test/unit/agent-subagent-session.test.js` | run-header 新字段读写；`RECORD_TYPES` 接受 `subagent-start/end`；`listRuns` 新过滤；`includeSubagents:false` 默认；旧数据（无 parentRunId）读取兜底 |
| `test/unit/agent-subagent-recovery.test.js` | 父子都 running → 都标 interrupted；父先标子后标的顺序补丁；`continueFromRunId` 传子 runId 报 `subagent_not_continuable` |
| `test/unit/agent-subagent-result.test.js` | `output` 8000 字截断；`diagnostic` ≤4096 字节；`outputSchema` 校验失败 → `output_schema_mismatch`；诊断不含凭据/文件内容 |

### 9.2 E2E（`test/electron/agent-subagent.cjs`，新增 `npm run test:subagent`）

仿 `test/electron/agent-loop.cjs`：临时 userData、临时工作区、隐藏 BrowserWindow、真实 preload/IPC、loopback 模型服务器（父模型第一轮返回 `subagent` tool_call，子 run 走第二套脚本化响应）。

用例：

1. 父委派 1 个子任务 → 子卡片出现 → 子完成 → 父收到结果并输出最终回答；`agent.subagents` 落盘、重载后卡片仍在。
2. 权限收紧：父 full-auto → 子卡片显示「标准（已收紧）」；子 run 的 `write_file` 弹审批（而非自动执行）。
3. 父只读 → 子 run 请求 `standard` 被收紧为 readonly；子调 `write_file` 直接 `permission_mode_denied`，不弹卡。
4. 并发：连续 spawn 3 个 → 第 3 个返回 `concurrency_limit`，父收到工具错误并继续。
5. 深度：`maxDepth:1` 的子 run 工具列表不含 `subagent`。
6. 取消：父运行中点停止 → 子 run 也 cancelled，子卡片状态「已停止」，无残留 controller（断言 `getActiveAgentRunCount()` 归零）。
7. 审批归属：子 run 的审批卡片带 `subagent` 元数据与子名称；允许后子继续、父最终回答正确。
8. 预算：子 `subagentMaxSteps:2` 且任务需要 5 步 → 子 `max_steps` 终止，父收到 `stopReason:'max_steps'` 并可继续。
9. 崩溃恢复：子 run 运行中 kill 应用 → 重启后父子都 interrupted，父消息卡片显示「已中断」。

### 9.3 回归

`npm test`、`npm run test:electron`、`npm run test:agent`、`npm run test:stress`、`npm run test:agent-only` 全绿；`docs/test-change-log-v2.md` 追加章节，不删既有断言。

---

## 10. 分阶段实施

| 阶段 | 范围（可独立验收） | 新增 | 修改 | 估算 |
|---|---|---|---|---:|
| **A 数据与运行时骨架** | `loop.js` 抽出 `runAgentLoop(ctx)`；run-header 新字段；`RECORD_TYPES` 两条；`listRuns` 过滤；父子取消骨架（无委派工具） | `subagents/manager.js`（树/闸门/drain）、`subagents/budget.js` | `loop.js`（拆函数 + finally 加 drain）、`session.js`（header/闭集/listRuns/对账）、`ipc.js`（`list-agent-runs` 透传新过滤） | 3–4 |
| **B 委派工具与权限继承** | `subagent`/`list_agents`/`send_message` 可用；权限收紧矩阵；审批归属；`SubagentResult` | `subagents/tools.js`、`subagents/result.js` | `loop.js`（toolCtx 带 depth/subagentId/budget）、`permissions.js`（`stricter` + 上限 standard 的判定入口）、`context.js`（一句委派指引）、`approvals.js`（事件透传 subagent 元数据） | 3–4 |
| **C UI 嵌套展示** | 三个 `agent-subagent-*` 事件；子卡片渲染/历史还原/收起全部；状态行文案 | — | `agent.js`（`createRequestState.subagents`、handleEvent 三分支、buildSummary 有界）、`agentUi.js`（createSubagentCard/updateSubagentCard/appendHistoryTimeline/statusText）、`index.html`+CSS（卡片样式） | 2–3 |
| **D 预算与观测** | token 预算扣减、`agent-limit{scope:'subagent'}`、父 usageTotal 汇总、运行记录页展示子 run | — | `subagents/budget.js`（token 部分）、`agentUi.js`（运行记录列表过滤子 run）、`session.js`（usage 汇总） | 2–3 |
| **合计** | | | | **10–14 人日** |

**依赖顺序**：A → B → C → D（硬依赖：B 的工具需要 A 的 driver 与 manager；C 的事件需要 B 的结果形态冻结；D 依赖 B/C 的用量字段）。C 与 D 可在 B 完成后并行（C 改渲染层、D 改主进程预算）。每阶段结束按团队约定 commit + push，并跑新增单测 + 既有四项回归。

---

## 11. 风险与不做

| 风险 | 影响 | 缓解 |
|---|---|---|
| **token 翻倍** | 一个父任务 + 2 个子 = 3 倍上下文成本，用户无感知 | 委派工具默认 `ask`（用户看到「预计预算」）；`subagentTokenBudget` 默认父剩余 50%；`agent-subagent-update` 实时显示用量；父 `stream-end` 汇总含子用量 |
| **审批风暴** | 子 Agent 写/命令逐个审批，弹窗连出 | 子 run 上限 standard（不自动）；同一步多工具仍逐项（沿用现有语义）；UI 弹窗按到达顺序排队、支持「停止运行」一键全停；卡片标注来源避免误判 |
| **取消竞态** | 父子互相等待、终态重复 | 子优先 drain + 2s 超时强杀；子 `finally` 幂等；终态仍由外层 `endEmitted` 守卫唯一发 |
| **恢复复杂度** | 重启后父子状态不一致、孤儿 run | 父标 interrupted 时补标子；`reconcileAgentRuns` 不单独为子生成消息；不支持子 run 继续执行 |
| **`loop.js` 拆分引入回归** | 1411 行大函数拆错，现有 305 单测/48 E2E 红 | A 阶段**只做等价重构**（不改行为），先跑全量回归再进 B；driver 的 ctx 字段用显式对象，禁止读模块级可变状态 |
| **子 Agent 逃逸工作区** | 通过 path/符号链接访问工作区外 | 子 run 的 `toolCtx.workspace` 直接继承父快照；所有路径工具仍走 `workspaces.resolveInside` 校验；不接受模型提供的绝对路径 |
| **子 Agent 读父上下文** | 越权获取父对话敏感内容 | 默认 `fork:false`，子只有 systemContent + task；v2.3 不做 `subagent_fork` |

**明确不做（v2.3）**：

1. **跨对话子 Agent**：子 run 必须属于父 chat，不能把任务委派到另一个对话。
2. **>2 层嵌套**：`maxDepth` 上限 2；默认 1。深层委派难以审计与预算控制。
3. **子 Agent 独立工作区**：子 run 永远继承父 workspace，不能 `--add-dir` 或切到别的目录。
4. **与外部引擎混用**：`backend:'codex-cli'` 的对话不注入 chat-in-one 委派工具；Codex 自己的 `collabAgentToolCall`/`subAgentActivity` 若要在时间线展示，另开 v2.4 议题，不与本方案共用 `subagents/` 模块。
5. **`subagent_fork`（继承父上下文）**：v2.3 不做，只做独立上下文的 `spawn`。
6. **子 Agent 长期记忆/跨 run 复用**：每次委派都是新 run，不复用上次子 Agent 的会话。

---

## 12. 未决问题（需产品确认，不阻塞 A 阶段）

1. 委派工具默认 `ask` 是否太重？备选：`standard` 档下首个委派 `ask`、后续同 root 的委派 `auto`（需评估审批疲劳与安全）。
2. `maxDepth` 默认 1 是否够用？若真实用户有「调研 → 子调研 → 再拆」需求，可提到 2 但需单独评估预算与 UI。
3. 子卡片是否需要「实时子输出流」？本方案只给 `agent-subagent-update` 摘要（无 token 流），避免父时间线噪音；若用户需要，可在 C 阶段加「展开查看实时输出」（仍走子 emitter 独立通道）。
4. `subagent` 工具是否应允许 `model` 参数（用更便宜模型跑子任务）？v2.3 不做（模型选择仍由对话决定），可作 v2.4 成本优化项。
