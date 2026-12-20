# chat-in-one v2.4 B 阶段（委派工具与权限继承）实施记录

- 日期：2026-12-20
- 基线：HEAD `f027874`（A 阶段已提交；v2.3.0 已发布）
- 依据：`docs/agent-v2.4-arch.md` §3（4 个工具 schema）、§4（权限继承矩阵/工作区边界/审批归属/可见性）、§9 B 行、§10.1；`docs/agent-v2.4-prd.md` §2.2、§3、AC-5..AC-11；`docs/ui-v2.4-spec.md` §4（审批来源行与启动审批字段）
- 约束：只做 B（不做 C 的嵌套卡片/历史还原/设置页开关，不做 D 的预算/并发/深度闸门 `budget.js`）；不改 `package.json` version；不 git commit；不动 `release-notes-v1.2.5.md`

## 1. 改动文件

新增：
- `src/js/main/agent/subagents/tools.js` — 4 个委派工具 schema + 参数校验/执行入口
- `src/js/main/agent/subagents/runtime.js` — `createDelegationRuntime`：子 run 生命周期、子 ctx 组装、审批归属、父记录/事件
- `test/unit/agent-subagent-permissions.test.js` — 3×4 收紧矩阵 + 不变量（20 项）
- `test/unit/agent-subagent-manager.test.js` — manager/tools 语义、注入条件、context 指引（8 项）
- `test/unit/agent-subagent-loop.test.js` — 真实 `handleAgentRequest` + loopback 模型委派流程（8 项）
- `test/unit/agent-subagent-renderer.test.js` — 审批来源行 + 启动审批字段（4 项）
- `docs/agent-v2.4-b-notes.md`（本文）

修改：
- `src/js/main/agent/permissions.js` — 新增 `SUBAGENT_TOOL_NAMES`、`resolveSubagentPermission`、`isSubagentTool`；`isReadonlyAllowedTool` 放行委派控制工具（子 run 自身收紧，见 §3 AC-7）
- `src/js/main/agent/subagents/manager.js` — 节点增 `task/permissionMode/outputSchema/key`；全局 nodes Map 改 `rootRunId|subagentId` 组合键（修复跨树 id 冲突）；steer 队列 `steerQueue/queuedMessages`、`consumeSteerMessages`、`deliverSubagentMessage`、`findSubagentByNameAnywhere`、`setSubagentResult`；`drainDescendants` 用组合键收尾
- `src/js/main/agent/context.js` — 新增 `SUBAGENT_GUIDANCE`（仅 `subagentGuidance:true` 时附加；默认 `AGENT_GUIDANCE` 不变）
- `src/js/main/agent/loop.js` — 注入条件（enabled + 非 noTools + 内置引擎）、`createDelegationRuntime` 接 `toolCtx.delegation`、`buildToolSchemasFor`（builtin+subagent ask 工具加 `purpose`）、`subagent` 显示参数/`deriveTarget`、审批透传 `subagent` 元数据、子 run 每步消费 steer 消息
- `src/js/main/agent/approvals.js` — `open` 接受并清洗 `subagent:{subagentId,name,depth}`；`agent-approval-resolved` 透传
- `src/js/agentUi.js` — 4 个委派工具 meta + 操作标签；审批卡来源行 `.agent-approval-subagent[data-field="subagentSource"]`；摘要前缀「子 Agent「name」（第 N 层）请求执行：」；`subagent` 启动卡字段（名称/任务摘要/请求档位/预计预算/工作区）；impact 用主进程给的值
- `src/js/agent.js` — `AGENT_TOOL_NAMES` 增 4 个委派工具

## 2. 实现摘要

### 2.1 委派工具（arch §3）
- `subagent`：`permission:'ask'`、`risk:'command'`、`mutating:false`、`source:'subagent'`；参数 `task`（必填，完整自包含任务，≤2000 字）、`name`（必填，1–24 字，同 root 唯一）、`mode`（可选 `readonly|standard`）、`outputSchema`（可选对象，≤32KB）。**不带 model 参数**。启动前经 `checkSpawn` 闸门（重名/深度/并发/单根上限），闸门失败在审批前返回明确错误码。
- `list_agents`（auto/read）、`send_message`（auto/read，`to`+`message`≤2000 字；运行中 steer、空闲排队；未知目标 `unknown_subagent`，他树 `not_same_tree`）、`interrupt_agent`（ask/command，幂等重复 `already_stopped`）。
- 工具通过 `tools/registry.js` 的 `extraTools` 注入，registry 本体未改。

### 2.2 注入条件（AC-5）
- `delegationAllowed = settings.subagents.enabled === true && !noTools && backend 为内置（空或 'builtin'）`；外部引擎不注入。
- 子 run 的委派工具注入由 `runtime.js` 的 `childCanDelegate = enabled && childDepth < maxDepth` 决定；`depth === maxDepth` 的子 run 只注入内置+MCP，不含 `subagent`（loopback 测试已断言子请求 tools 不含 `subagent`）。
- `subagentGuidance` 只在开启时传给 `context.buildSystemContent`。

### 2.3 权限收紧矩阵（AC-7）
- `permissions.resolveSubagentPermission(parentEffective, requested)`：
  - 缺省 = 继承父档；`stricter(parent, requested)`，结果若为 `full-auto` 强制降为 `standard`。
  - 父非全自动请求 `full-auto` → `{ok:false, code:'invalid_arguments'}`（不弹审批、不建子 run）。
  - `permissionTightened = parent === 'full-auto' || raw !== mode`；`parentPermissionMode` 始终回传。
- 不变量：子 `permissionMode` 永不为 `full-auto`；子排序值 ≤ 父；父 readonly 时子 ask 工具走 `permission_mode_denied`、不弹审批。
- 子 run 的有效档位运行时还会与权威态 `permissionState.getEffectiveAuthoritativeState` 取更严（`childEffectiveMode`），full-auto 再次兜底为 standard。

### 2.4 工作区/对话边界（AC-8）
- 子 run 的 `workspace` 直接继承父快照（同 id/path/name），`toolCtx.workspace` 同源；不接受模型/渲染层 path。
- 子 `chatId` = 父 `chatId`，但用独立 controller，不占 `activeChatControllers`（A 阶段已保证，B 沿用）。
- 默认 `fork:false`：子 `history` 从空开始，只有 `systemContent` + `task`（loopback 测试断言子请求仅 1 条 user 消息且不含父对话）。

### 2.5 审批归属（AC-9）
- `subagent` 启动审批：`target` 带名称/任务摘要/请求档位/收紧标志/预算/工作区；审批卡显示字段与 impact；允许一次才 `spawn`，拒绝返回 `permission_denied`，不建子 run，父继续。
- 子 run 内写/命令/MCP 走同一 `ApprovalBroker`；子 `requestId` = `${parentRequestId}#sa${n}`（`manager.deriveChildRequestId`），父与子审批互不串号。
- `agent-approval-request` / `agent-approval-resolved` 带 `subagent:{subagentId,name,depth}`；子 run 只把审批事件通过父 reply 通道外发（`createChildReply`），文本/步骤/工具卡只进子 run JSONL。
- 子 run 被取消时同步 `broker.cancelRun(childRequestId)`。

### 2.6 委派执行与结果（AC-10 / AC-11）
- `runtime.spawn` 经 `manager.registerSubagent` 注册，创建子 run（`parentRunId/rootRunId/depth/name/outputSchema/task` 写入 header），父 run 写 `subagent-start`/`subagent-end` 记录，父时间线发 `agent-subagent-start`/`agent-subagent-end`。
- 子 run 走同一个 `runAgentLoop(ctx)`（`runChildLoop: runAgentLoop`），不复制循环；共享父的 endpoint/凭据/模型/MCP 定义/沙箱策略（子沙箱由子档位投影）。
- 父 tool-result 用 A 阶段 `buildSubagentResult`：`output` ≤8000、`diagnostic` 脱敏 ≤4096、`stopReason`/`usage`/`name`/`subagentId`/`runId`；`outputSchema` 校验失败 → `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`。
- 子失败/超步/被取消 → 父收到明确 `stopReason`+`diagnostic`，父 run 继续收尾（loopback 测试覆盖 `max_steps`）。
- 子 `subagentMaxSteps` 写入子 run header 并生效；子工具调用上限/预算池 `budget.js` 属 D 阶段（`runtime.budget` 先带默认常量 `{maxSteps:12,maxToolCalls:60}`）。

### 2.7 UI 最小标注（B 范围）
- 审批来源行：`<p class="agent-approval-subagent" data-field="subagentSource" data-subagent-id data-subagent-name data-depth>` + 「来源：」+「子 Agent「name」（第 N 层）」。
- 摘要前缀：`buildApprovalSummary` 在 `isSubagentSource` 时加「子 Agent「name」（第 N 层）请求执行：」。
- `subagent` 启动卡：工作区 → 操作类型「启动子 Agent」→ 子 Agent 名称 → 任务摘要（≤500 字，`pre-wrap`）→ 请求档位（只读/标准/未指定（继承父档位），全自动父收紧时追加「（已收紧为标准）」）→ 预计预算（步数 ≤12 · 工具调用 ≤60 · token ≤ 父剩余 50%）；不渲染命令/diff；缺 name/task 判 `valid=false`。
- 嵌套子卡片、状态行「正在等待子 Agent」、历史还原、run 记录查看器、设置页开关属 C 阶段。

## 3. AC-5..AC-11 逐条对应

| AC | 状态 | 对应实现/测试 |
|---|---|---|
| AC-5 委派工具注入 | 完成 | `loop.js` `delegationAllowed` + `runtime.js` `childCanDelegate`；`agent-subagent-loop.test.js` allow 用例断言父 tools 含 4 个、子 tools 不含 `subagent`、disabled 用例断言无委派工具/无指引 |
| AC-6 委派需审批 | 完成 | `tools.js` `prepareSubagent` 启动字段；`loop.js` 审批透传；loop 测试 allow/deny：deny 时无子 run、无 `subagent-start` 记录、父收 `permission_denied` 继续 |
| AC-7 权限收紧矩阵 | 完成 | `permissions.resolveSubagentPermission`；`agent-subagent-permissions.test.js` 3×4 全组合 + 3 不变量；loop 测试 full-auto→standard+`permissionTightened`、readonly→readonly 且子写 `permission_mode_denied` 不弹卡、standard 父请求 full-auto→`invalid_arguments` |
| AC-8 工作区边界 | 完成 | 子 run `workspace` 继承父快照、`toolCtx.workspace` 同源、不接受模型/渲染层 path；loop 测试断言 `agent-subagent-start.workspace` 与子 header 工作区一致、子请求无父对话 |
| AC-9 审批归属 | 完成 | `approvals.js` 透传 `subagent`；`manager.deriveChildRequestId` 派生 `#sa1`；loop 测试断言子写审批 `requestId='req-sa-appr#sa1'`、`subagent:{subagentId:'sa-1',name:'writer',depth:1}`，父/子审批独立应答；renderer 测试断言来源行与摘要前缀 |
| AC-10 子结果有界 | 完成 | A 阶段 `buildSubagentResult` + `runtime.js` 回填；loop 测试断言父 tool-result JSON 含 `ok/stopReason/name/subagentId/runId/output/usage` |
| AC-11 子失败不阻塞父 | 完成 | `runtime.js` 终态映射 + 父继续；loop 测试 `subagentMaxSteps:1` 子 `stopReason:'max_steps'`、`diagnostic` 含「步数上限」、父 `agentStatus:'completed'` 并给出最终回答 |

## 4. 测试

新增 4 个测试文件、40 项：
- `agent-subagent-permissions.test.js`：20 项（3×4 矩阵、不变量、未知档拒绝、readonly 不变量、full-auto 不降级、prepare 校验、工具元数据、权威态）
- `agent-subagent-manager.test.js`：8 项（重名/跨树同名、闸门、disabled、steer/排队/not_same_tree、interrupt 幂等、list_agents、注入条件静态断言、context 指引）
- `agent-subagent-loop.test.js`：8 项（allow/deny/full-auto/readonly/invalid mode/disabled/子审批归属/子 max_steps）
- `agent-subagent-renderer.test.js`：4 项（来源行与摘要前缀、启动卡字段、收紧徽标与 invalid、工具名）

结果（测试前清 `$env:ELECTRON_RUN_AS_NODE=$null`）：
- `npx jest --ci --runInBand`：**64 套件 / 885 项全部通过**（B 前基线 60 套件 / 845 项；含 A 阶段 `agent-subagents-a.test.js` 18 项，本轮新增 4 套件 40 项）
- `npm run test:electron`：passed **73**
- `npm run test:agent`：main **48** + crash **1** + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：passed **27**
- `npm run test:external`：passed **13**

过程中修复的问题：
1. 不同 root 的 `subagentId` 都从 `sa-1` 起，manager 全局 nodes Map 跨树冲突 → 改 `rootRunId|subagentId` 组合键 `node.key`，内部调用改用 `node.key`，对外仍返回 `subagentId`。
2. `loop.js` 中 `maxResultChars` 在 `createDelegationRuntime` 之后声明 → `Cannot access 'maxResultChars' before initialization`，已提前声明。
3. `permissionTightened` 语义修正为 `parent === 'full-auto' || raw !== mode`（standard 父请求 readonly 不算收紧）。
4. `isReadonlyAllowedTool` 放行委派控制工具（readonly 父可委派只读子任务；子 run 自身收紧为 readonly，`subagent` 仍为 ask）。

## 5. 遗留项（C / D）

- **C 阶段（UI）**：时间线嵌套子 Agent 卡片、状态行「正在等待子 Agent（r/max 运行中）」/「等待审批（子 Agent「name」）」、`message.agent.subagents` 摘要与历史还原、run 记录查看器子区块与「查看完整记录」、设置页 `subagents` 开关/并发/深度/步数/工具上限、外部引擎页说明、`agent-run-start` 带 `subagents:{maxConcurrent,maxDepth}`。
- **D 阶段（预算/并发/深度闸门）**：`budget.js` 父子共享 token 预算池（父剩余 50%）与 `budget_exceeded`、`agent-limit` notice、并发上限可配、单根上限配置化；当前 `runtime.js` 使用硬保护（`DEFAULT_MAX_SUBAGENTS_PER_ROOT=4`、并发取 `maxConcurrent`、深度取 `maxDepth`、子步数取 `subagentMaxSteps`）。
- 子工具调用上限 `subagentToolCallBudget` 尚未在子 run 内强制扣减（D）。
- `agent.subagents` 消息摘要落盘与重启对账（父子都 running → interrupted，子 run 不生成独立消息）补丁（D）。
- Electron 子 Agent E2E `test:subagent`（C/D）。
- 子 run 的 `agent-subagent-update` 节流事件（C，当前仅 start/end）。
