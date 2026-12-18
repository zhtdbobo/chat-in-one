# chat-in-one v2.2 里程碑 M2：外部引擎结构化事件（eventMap）+ 审批桥（approvalBridge）实施记录

- 日期：2026-12-18
- 基线：HEAD `c7c731e`（M1 安全复评 Go + 独立复验通过）
- 范围：M2（L2 结构化事件 + 审批桥）。未做 M3（todo、审批交互打磨）
- 依据：`docs/agent-v2.2-arch.md` §2.6/§2.9/§8/§10，`docs/agent-v2.2-external-harness-arch.md` §3.4/§3.5/§3.6，`docs/agent-v2.2-prd.md` §6.3 AC-12..AC-16

## 1. 新增模块

### `src/js/main/agent/external/eventMap.js`
`createEventMap({ emitter, getRunId, appendRecord, workspace, emitNotice, onTurnCompleted, usageBaseline })`：

- `turn/started` → `agent-step-start{step:1, maxSteps:null, external:true}` + `step-start` 记录；
- `item/agentMessage/delta` → `stream-chunk{content,step:1}`，按 itemId 累计；`item/completed(agentMessage)` 只补缺失后缀（不重复），写 `assistant` 记录；
- `item/reasoning/summaryTextDelta` / `item/reasoning/textDelta` → `stream-chunk{reasoning_content}`；
- `item/started` / `item/completed`（`commandExecution`）→ `agent-tool-call`（tool `codex:command`、source `external`、title `执行命令`、risk `command`、target `{command,cwd,cwdRelative,workspaceName,operation:'command'}`）→ `agent-tool-result`（status ok/error/denied、exitCode、durationMs、outputPreview≤4KB、truncated）；同形 run 记录 `tool-call`/`tool-result`；
- `fileChange` → `codex:fileChange` / `修改文件` / risk `write` / operation create|edit|delete（由 PatchChangeKind 映射）、`target.relativePath/additionalPaths/fileCount`、`diff`（unified diff → `{additions,deletions,lines,truncated}`，≤200 行/16KB）、`item/fileChange/patchUpdated` 更新 itemCache；
- `mcpToolCall` → `codex:mcp:<server>.<tool>`（risk mcp）；`webSearch` → `codex:web_search`（risk network）；`dynamicToolCall` → `codex:<type>`；未知 item 只发 `external_unknown_item` notice，不崩；
- `thread/tokenUsage/updated` → `state.usageTotal`（有 `usageBaseline` 时用 total−baseline 差分，否则用 total；无 total 用 last；映射 prompt_tokens/completion_tokens/total_tokens）；
- `turn/plan/updated` → `external_plan` notice（摘要，不渲染计划面板，v2.3 再做）；
- `turn/completed` → 记录 state（turnId/status/error），不直接发终态（run.js 统一 `emitStepEnd` + `stream-end/stream-error`）；
- `emitStepEnd(finishReason)` 幂等 → `agent-step-end` + `step-end` 记录（usage/toolCallCount/durationMs）；
- `handleApprovalDecision(callId,'allow_once')` → `agent-tool-start` + `tool-start` 记录（审批通过后卡片才进入 running）。

### `src/js/main/agent/external/approvalBridge.js`
`createApprovalBridge({ broker, emitter, requestId, workspace, itemCache, getRunId, getPermissionMode, appendRecord, emitNotice, onDecision, incompleteWaitMs })`：

- `handleServerRequest(method, params)`（async，jsonRpcClient 的 onServerRequest 支持 Promise）：
  - `item/commandExecution/requestApproval`：构建 `{callId=itemId, tool:'codex:command', source:'external', risk:'command', title:'执行命令', target{command,cwd,cwdRelative,operation}, args{command,cwd,commandActions}, reason, commandActions, impact}` → `broker.open(...)` → `agent-approval-request` + `approval-request` 记录 → 等 broker 决策 → 回写 Codex `{decision:'accept'|'decline'|'cancel'}` → `approval-decision` 记录；
  - `item/fileChange/requestApproval`：用 `itemCache` 里 `fileChange.changes` 构造 target（path/relativePath/additionalPaths/fileCount/operation）与 diff；若 2s 内（`incompleteWaitMs`）没有 item 详情 → 不弹卡，自动回 `{decision:'decline'}` + `external_approval_incomplete` notice；
  - 不支持的服务端请求（`item/permissions/requestApproval`、`item/tool/requestUserInput`、`mcpServer/elicitation/request`、`item/tool/call` 或任意未知）→ JSON-RPC error `-32601` + `external_approval_unsupported` notice，不挂起；
  - readonly 权限档下任何意外到达的 command/fileChange 审批 → 不弹卡，自动 `{decision:'decline'}` + `external_approval_readonly_denied` notice（§3.6）；
  - 只回 `accept`/`decline`/`cancel` 三种 decision；模块内不出现会话级/策略修订型 decision 的字面量（M1 静态门禁仍全绿）；
  - 不把 Codex JSON-RPC 原始 id 传给渲染层（只在本模块闭包里用于回写 correlation，不进入事件字段）；
  - 并发：每个请求独立 `broker.open`（broker.pending 多份），独立回写；`broker.cancelRun(requestId)` 的 AbortError → `{decision:'cancel'}`。
- `approval-request` 事件/记录的 `external:{itemId,threadId,turnId}` 字段、`reason`、`commandActions` 按 A.5。

## 2. 修改的模块

| 文件 | 改动 |
|---|---|
| `src/js/main/agent/external/run.js` | 接 `createEventMap`+`createApprovalBridge`；删 M1 的内联 delta/turn 处理与 `external_l1_notice`；onNotification 先交 `eventMap.handleNotification`（未处理再走 thread/started、error/warning/configWarning）；onServerRequest → `approvalBridge.handleServerRequest`；终态用 `eventMap.state`（turnCompleted/turnStatus/turnError/assistantText）并 `emitStepEnd`/`ensureAssistantRecord`；取消/异常时 `cancelRunApprovals(requestId)`；`stream-end` 带 `usageTotal`、external 带 `turnId`；`usageBaseline`=同 thread 上一个 run 的 `run-end.usageTotal`；`finishRun` 记 usageTotal |
| `src/js/main/agent/external/backendRegistry.js` | `level:'l2'`、`capabilities:{structuredEvents:true, approvalBridge:true, reasoningStream:true}`；**permissionModes 仍 `['readonly']`**（见 §3） |
| `src/js/agentUi.js` | `toolMeta` 对 `source:'external'` 优先 `call.title`；`collectApprovalView` 增加 `isExternal/external/backend/permissionMode/reason/commandActions`；`createApprovalItem` 对 `view.isExternal` 加 `data-field="externalNote"`（「外部引擎（Codex）审批：仅本次有效；沙箱与权限策略由 Codex 管理，不保证读取范围」）；`renderAgentStatus` / `updateSteps` 对外部 run 不显示「步骤 N/20」，显示「Codex · 正在执行/等待确认」 |
| `src/js/agent.js` | 外部状态行 label：L1 时 `外部引擎 · L1`，否则 `Codex`（AC-15） |
| `src/js/main/agent/session.js` | `buildRunSummary` 的 agent 摘要增加 `backend` 与 `external{threadId,model,level}`（历史消息还原用） |
| `test/fixtures/fake-codex-app-server.cjs` | 新增场景 `command-tool`、`approval-command`、`approval-file`、`approval-incomplete`；支持 server request→response 的 `pendingApprovals` 机制（log `approval-response`） |
| `test/electron/agent-external.cjs` | 更新 M1 断言到 L2（step-start/step-end 存在、无 l1 notice、level l2）；新增 `l2:tool-card-command`、`l2:approval-command-modal-allow`、`l2:approval-command-modal-deny` 三个真实 DOM/preload 场景（临时替换 `mapPermissionMode` 以模拟标准档） |
| `test/unit/agent-external-ipc.test.js` | M2 断言更新 + 新增 3 个 run.js→approvalBridge 集成用例（允许 accept / 拒绝 decline / readonly 自动 decline） |
| `test/unit/agent-external-process.test.js` | L2 能力声明期望更新 |
| `test/unit/agent-v2.2-m1-acceptance.test.js` | M1 的 L1 断言更新为 L2（step-start 存在、level l2）；AC-9 只读审批响应改为 `{decision:'decline'}` + `external_approval_readonly_denied` |

新增测试：
- `test/unit/agent-external-eventmap.test.js`（13 项）：turn 生命周期、delta 去重/补后缀、reasoning、command 工具卡、fileChange diff、mcp/webSearch/unknown、usage baseline、plan、step-end 幂等、approval→tool-start；
- `test/unit/agent-external-approval.test.js`（10 项）：command allow/deny/cancel、并发、fileChange itemCache+diff、2s 超时 fail-closed、unknown 方法、readonly auto-decline、无原始 JSON-RPC id 泄漏。

## 3. 权限档是否开放 standard（重新评估）

**结论：仍不开放，`permissionModes` 保持 `['readonly']`。**
- 依据：`docs/agent-v2.2-m1-smoke-report.md` §3 的真实 codex-cli 0.147.0 实测：`read-only + on-request` 下只读命令**直接执行不弹审批**；写文件命令被沙箱直接拒绝（未发审批请求）；只有模型显式 `sandbox_permissions:'require_escalated'` 才发 `item/commandExecution/requestApproval`。即「写/命令必弹卡」的 standard 承诺未达 PRD §2.3 的开放门槛（未过则只开放只读）。
- 审批桥落地后，显式提权的那条 `item/commandExecution/requestApproval` 已可透传到现有审批弹窗（unit + Electron modal 场景验证）；但 M1 冒烟暴露的两个缺陷（只读命令自动执行、普通写命令被拒不发审批）未被新的真实冒烟覆盖，也没有文件变更审批的真实冒烟。
- 下一步：按 PRD §2.3 补完整真实 Codex 冒烟（命令审批需用户允许、文件变更审批、工作区外读取、联网），通过后再把 `backendRegistry.permissionModes` 改回 `['readonly','standard']` 并放开 `agentUi.syncPermissionUi` 的标准档禁用/`chat.js` 的固定 readonly 发送。
- 其它权限映射不变：full-auto → 强制 readonly + `external_full_auto_unsupported` notice（不因 M2 放开）。

## 4. 测试结果（清 ELECTRON_RUN_AS_NODE）

- `npm test -- --ci --runInBand`：**37 套件 / 462 项**全过（M1 基线 35/436；+2 套件 +26 项）
- `npm run test:external`：**12 项**全过（原 9 + 3 个 L2 场景）
- `npm run test:electron`：passed 60
- `npm run test:agent`：main 48 + crash 1 + verify 3
- `npm run test:stress`：7 + 1
- `npm run test:agent-only`：27

## 5. 遗留 / 未做（M3 或后续）

- standard 档未开放（见 §3），M2 审批桥在标准档实际启用前只能由单测/E2E 模拟标准档路径验证。
- `item/commandExecution/outputDelta` / `item/fileChange/outputDelta` 未做流式聚合（只用 `item/completed.aggregatedOutput`）。
- `item/permissions/requestApproval`、`requestUserInput`、`mcpServer/elicitation/request`、`item/tool/call` 只 fail-closed，无 UI 透传（按 §3.5 是 v2.2 后置）。
- `turn/plan/updated` 只发 `external_plan` notice（计划面板 v2.3）。
- `usageTotal` baseline 依赖上一轮 run-end 的 usageTotal；跨进程/无上一轮时按 total 直接显示，可能为 thread 累计值。
- 任务 `chat.externalThreads` 的 chat 级缓存仍未写入（以 run header 为权威，M1 遗留）。
- 未追加 `docs/test-change-log-v2.md`（本轮只按 W102 要求写本 notes）。

## 6. M2 评审/验收遗留修复（W105，2026-12-19）

安全评审 M2-S1..S5 与验收低优先 D1..D4 全部修复，并补单测。

| 项 | 修复 |
|---|---|
| M2-S1 | `approvalBridge.buildCommandView` / `buildFileChangeView` 对 `itemId/command/cwd/threadId/turnId/reason` 统一 `cleanText` + 长度上限（command 4000、path 1000、id 200）；`relativeToWorkspace` 不再 `|| '.'`，工作区外 `cwdRelative=''` + `outsideWorkspace:true`；`eventMap.commandTarget`/`fileChangeTarget` 同步（fileChange 的 `relativePath` 不再回落为绝对路径）。`agentUi.collectApprovalView` 据此输出 `cwdOutside`/`pathOutsideWorkspace`，审批卡显示「工作区外：…」/「工作区外路径」而非「工作区内：工作区根目录」 |
| M2-S2 | `run.js` 的 `finally` 统一 `cancelRunApprovals(requestId)`（覆盖 completed/interrupted/failed/exit/timeout/catch 所有终态），并用 `fake-codex-app-server.cjs` 新增 `approval-orphan` 场景验证 `listPending` 归零、之后 resolve 返回 `stale` |
| M2-S3 | `ipc.js send-message-stream` 入口校验 `requestId` 非空 string（返回 `stream-error{code:'invalid_request'}`）；`run.js` 各处 `cancelRunApprovals` 仅在 `typeof requestId === 'string' && requestId` 时调用；`approvals.cancelRun` 对非字符串/空参直接 `return 0` |
| M2-S4 | `approvalBridge` 新增 `isRunActive` 选项（`run.js` 传 `!endEmitted && !aborted && !!run`）；不活跃时对 command/fileChange 审批回 `{decision:'decline'}` + `external_approval_inactive` notice，不开 broker |
| M2-S5 | `eventMap` 只对白名单工具类型（commandExecution/fileChange/mcpToolCall/webSearch/dynamicToolCall）注册与发 `agent-tool-result`；`userMessage`/`reasoning`/未知类型在 `item/started`/`item/completed` 一律只 notice（每类型一次），未知 item 不再 `toolCallCount += 1`；`dynamicToolCall` 有独立命名 `codex:dynamicToolCall` |
| D1 | 同 M2-S5 |
| D2 | `run.js onNotification` 对 `eventMap` 未处理的通知发一次 `external_unknown_event` notice（按 method 去重）；`fake-codex-app-server.cjs` 新增 `unknown-notification` 场景 + 集成测试 |
| D3 | `eventMap` 记录 `usageAbsolute`（thread 绝对累计，来自 `tokenUsage.total`）；`run.js` 把它写入 `run-end.usageAbsolute`，`findPreviousUsageBaseline` 优先取 `usageAbsolute` 再退回 `usageTotal`（差分只作兜底） |
| D4 | `chat.js` 无 usage 时也渲染 `— tokens`；`agentUi.applyProcessState` 支持 `external` 参数，外部 run 状态行显示「Codex · 已完成/已中断/失败」 |

顺带清理：`approvalBridge` 的决策映射改为显式白名单（未知值 fail-closed 为 cancelled，G1）；`loop.js` 审批/失败重试时发 `retry_after_failure` notice（PRD §3.5）。

新增/扩展测试：`test/unit/agent-v2.2-m2-fixes.test.js`（10 项：S1 字段清洗与工作区外、S3 空 requestId no-op、S4 run 活跃校验、S5/D1 类型门控、D3 usageAbsolute 基线、D4 文案）；`agent-external-ipc.test.js` +3（S2 挂起审批清理、D2 未知通知、S3 缺 requestId 拒绝）；`agent-external-eventmap.test.js` 断言保持不变；`fake-codex-app-server.cjs` +2 场景（`approval-orphan`、`unknown-notification`）。另修 R7 用例的时序竞态（等 fake 日志出现 initialize 再 abort，而非固定 200ms）。

## 7. standard 真实冒烟暴露的 2 个 M2 缺陷修复（W117，2026-12-19）

依据 `docs/agent-v2.2-standard-smoke-report.md` §2.1/§2.2；`eventMap.js` 两处修改：

- **fileChange diff 统计为 0（§2.2）**：真实 Codex 的 `fileChange.changes[].diff` 是**裸补丁文本**（无 `+`/`-` 行前缀，如 `hello-from-patch\nsecond-line\n`），原 `parseUnifiedDiff` 只统计 `+`/`-` 开头行 → `additions/deletions=0`。
  - 修法：`looksLikeUnifiedDiff()` 区分标准 unified diff（`diff --git` / `---`+`+++` / `@@` 或全行带 `+`/`-`/空格前缀且含 `+` 行）与裸补丁文本；裸补丁按 `kind` 判定（`delete` → 全为删除，其余 → 全为新增），并给 `lines` 补 `+`/`-` 前缀以便渲染层按新增/删除显示（不再当 context）；`buildDiffSummary` 跨多个 `changes` 累计时对 `lines` 与字符数同样截断，`additions/deletions` 只统计进入 `lines` 的候选行，保证「统计与展示一致」（截断时不会报比展示更多的行数）。
  - 测试：`agent-external-eventmap.test.js` 新增 4 项（裸补丁 create/update/delete、`buildDiffSummary` 非零统计、截断一致性、单行 `+` 开头不误判为删除）。
- **拒绝时重复 `agent-tool-result`（§2.1）**：真实 Codex 对被拒命令发两条 `item/completed(status='declined')`（`exitCode:null` 与 `exitCode:-1, aggregatedOutput:"exec command rejected by user"`），原实现每条都发一次 `agent-tool-result` 并写 `tool-result` 记录。
  - 修法：`itemCache` 的 entry 增加 `terminalResultEmitted` 标记；`item/completed` 发出首个终态结果后，同一 `callId` 的后续 `item/completed` 直接忽略（事件与 `tool-result` 记录均只写一次）。
  - 测试：`agent-external-eventmap.test.js` 新增 2 项（重复 declined 只发一次 denied 结果；正常 completed 仍恰好一次）。

测试结果（清 `ELECTRON_RUN_AS_NODE`）：`npm test -- --ci --runInBand` **40 套件 / 556 项**全过（基线 40/549）；`npm run test:external` **13 项**全过。
