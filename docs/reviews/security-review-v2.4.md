# chat-in-one v2.4 安全评审（子智能体 A–D）

- **评审对象**：HEAD `a31df54`（v2.4 A–D 提交链：`f027874` A 阶段数据与运行时骨架、`52a5024` B 阶段委派工具与权限继承、`f3a2cea` C 阶段嵌套子卡片 UI、`2010ecf` D 阶段预算与可观测性；独立验收 `331fdca`）
- **评审日期**：2026-12-21
- **评审范围**：子智能体（委派工具、权限继承、工作区/对话边界、审批归属、结果脱敏、预算与拒绝服务、取消与恢复、注入面、外部引擎/开关、回归）
- **依据**：`docs/agent-v2.4-prd.md` §3 与 AC-5..AC-23、`docs/agent-v2.4-arch.md` §3–§6 与 §11、`docs/agent-v2.4-{a,b,c,d}-notes.md`、`docs/agent-v2.4-acceptance-report.md`、`docs/reviews/security-review-v2.3.md`
- **评审方式**：威胁建模 + 逐文件代码核查（行号按 `git show HEAD:...` 核对）+ 既有测试证据回归。**只读评审，未改 `src/`，未 git commit。**

## 1. 结论

**Go**（无阻断项）。

- **阻断：0 项**
- **应修：1 项**（V24-1，低危：readonly 档下委派控制工具的审批口径不一致）
- **建议：7 项**（V24-2..V24-8）

权限继承、工作区/对话边界、审批归属与串号、取消与恢复、预算闸门、外部引擎与开关隔离、v2.3 既有边界均**未发现可被模型或渲染层利用的越权路径**。V24-1 不影响只读档「子不能执行写/命令」的核心不变量，但建议在 v2.4.0 发布前统一口径（改代码或改文档/验收表述二选一）。

## 2. 应修项

### V24-1（应修，低危）readonly 父下 `subagent` / `interrupt_agent` 仍弹审批，与 readonly「ask 工具直接拒绝、不弹窗」口径冲突

- **位置**：`src/js/main/agent/permissions.js:32`（注释：「readonly: ask tools are rejected directly (permission_mode_denied), no dialog」）、`permissions.js:99-106`（`isReadonlyAllowedTool` 放行 `SUBAGENT_TOOL_NAMES`）、`permissions.js:125-134`（`evaluatePermissionMode`：`def` 存在且 `isReadonlyAllowedTool(name)` 为 true 时返回 `null`，不拒绝）、`src/js/main/agent/loop.js:935`（readonly 白名单放行）、`loop.js:973-1010`（`requiresApproval` 仍走 `broker.open` 弹审批卡）、`src/js/main/agent/subagents/tools.js:248`（`subagent` `permission:'ask'`）、`tools.js:297`（`interrupt_agent` `permission:'ask'`）、`docs/agent-v2.4-b-notes.md` §3 第 4 点（承认「`subagent` 仍为 ask」）、`docs/agent-v2.4-acceptance-report.md` AC-7 行（「仅启动审批 1 次」）。
- **影响**：父 run 为 `readonly` 时，模型调用 `subagent` 或 `interrupt_agent` 会弹出审批卡（`list_agents`/`send_message` 为 `auto`，直接放行）。子 run 自身被收紧为 `readonly`，子内的 `write_file`/`edit_file`/`run_command`/MCP 工具仍被 `permission_mode_denied` 拒绝（`loop.js:935-943`、`permissions.js:125-130`），**不放大权限**；实际风险是：① 与 v2.1.1 起「readonly 档不弹审批」的用户预期和 `permissions.js:32` 注释不一致；② 用户可能误以为只读档发起了写类操作而点拒绝，导致只读子任务无法委派；③ 与 PRD §3 不变量「父只读时子不能有任何 `ask` 工具成功执行」在字面上需要更精确的表述（该不变量实际由子 run 内 `permission_mode_denied` 满足，但 `subagent` 启动审批卡在父 readonly 下确实弹出，容易被读成违反）。
- **复现/证据**：`node -e` 实测（临时脚本已删）：`isReadonlyAllowedTool('subagent') === true`、`evaluatePermissionMode('readonly', {requiresApproval:true, permission:'ask'}, {name:'subagent', source:'subagent'}) === null`，而 `write_file`/`run_command` 返回 `{decision:'deny', code:'permission_mode_denied'}`。验收报告 AC-7 行亦记录「readonly parent … 仅启动审批 1 次，子 write denied」。
- **建议修复**（二选一，并同步 PRD/验收措辞与测试）：
  - (a) 保持 readonly「不弹窗」语义：`loop.js:935` 的 readonly 白名单分支把 `subagent`/`interrupt_agent` 视为「按档位直接拒绝」（`permission_mode_denied`），只读档不提供委派；或
  - (b) 保留只读档可委派只读子任务，但把 `subagent`/`interrupt_agent` 在 `readonly` 下改为 `auto`（不弹审批，启动信息在子卡片/run 记录展示），与 `list_agents`/`send_message` 一致，并把 `permissions.js:32` 注释与 PRD §3 不变量改写为「readonly 档不弹审批；子 run 内 ask 工具一律 `permission_mode_denied`」。

## 3. 建议项

### V24-2（建议）`buildSubagentResult` 调用未传 `secrets`，结果层脱敏依赖调用方

- **位置**：`src/js/main/agent/subagents/result.js:29-33`（`secrets` 缺省 `[]`，`redactSecrets(text, [])` 不脱敏）、`result.js:121-127`（`buildSubagentResult` 只透传 `source.secrets`）、`src/js/main/agent/subagents/runtime.js:482-498`（`diagnostic` 已先 `redactSecrets(...,[shared.apiKey])`，但调用 `buildSubagentResult` 时未传 `secrets`）。
- **影响**：当前 runtime 的 `diagnostic` 要么是固定文案（`:474-480`）、要么已脱敏（`:482-483`），**实际不泄露**；但 `buildSubagentResult` 是导出 API（`result.js:175`），单测或未来调用方若直接传入未脱敏文本（如子错误原文），`diagnostic` 不会被脱敏。
- **建议**：runtime 调用处补 `secrets: [shared.apiKey]`；`buildSubagentResult` 内对 `diagnostic` 默认至少用调用方传入的 `secrets` 脱敏，并在注释中写明 `output` 不做凭据脱敏（沿用 v2.3 模型输出语义）。

### V24-3（建议）`outputSchema` 32KB 上限按 UTF-16 字符数而非 UTF-8 字节数

- **位置**：`src/js/main/agent/subagents/tools.js:18`（常量名 `OUTPUT_SCHEMA_MAX_BYTES`）、`tools.js:60-64`（`serialized.length > OUTPUT_SCHEMA_MAX_BYTES`）、`src/js/main/agent/session.js:68-76`（`cloneOutputSchema` 同用 `.length`）。
- **影响**：含中文/emoji 的 schema 实际可到 ~96KB UTF-8 字节才被拒；错误文案「不能超过 32KB」与实现不一致，属轻微超限，不影响权限。
- **建议**：改用 `Buffer.byteLength(serialized, 'utf8') > 32 * 1024`；两处同步，并补一个多字节字符单测。

### V24-4（建议）`getBudgetPool` / `releaseBudgetPool` 为死代码

- **位置**：`src/js/main/agent/subagents/budget.js:208-219`、`:232-233`（导出）；生产代码仅 `loop.js:1735` 与 `runtime.js:68` 使用 `createBudgetPool` 局部创建，随 run 结束 GC（无泄漏）；`getBudgetPool` 的模块级 `pools` Map 仅测试（`test/unit/agent-subagent-budget.test.js:188-195`）使用。
- **影响**：无运行时风险；但若未来改用 `getBudgetPool` 而忘记 `releaseBudgetPool`，`pools` 会常驻累积。
- **建议**：删除死代码，或改为在 root run `finally` 调用 `releaseBudgetPool(run.runId)` 以保持 API 语义一致。

### V24-5（建议）`resolveNode` 的全局遍历回退可能按裸 `subagentId` 跨树取第一个

- **位置**：`src/js/main/agent/subagents/manager.js:26-36`（`nodes.has(subagentId)` 未命中后遍历全部节点取第一个 `subagentId` 相同者）。
- **影响**：当前生产调用都传 `node.key`（`runtime.js:230, 233, 524, 527`）或经 `findSubagentByName(rootRunId, name)`（`runtime.js:562-568`），正常路径不串树；`getSubagent`（`manager.js:221-223`）无生产调用点。属防御深度问题：未来若按裸 id 调用，同名 `sa-1` 可能取到另一棵树的节点。
- **建议**：`resolveNode` 去掉无 `rootRunId` 的全局回退（或要求调用方必须给 `rootRunId`），并补一条跨树单测。

### V24-6（建议）`steerQueue` 无长度上限；子节点/树不随 root run 结束清理

- **位置**：`src/js/main/agent/subagents/manager.js:205-207`（运行中子 `send_message` 直接 `steerQueue.push(text)`，无条数上限；`queuedMessages` 有 32 上限 `:209-210`）；`manager.js:16-17, 92-133`（`nodes`/`trees` 只增；`resetSubagentManager` 仅测试调用，生产无清理）。
- **影响**：运行中的子 Agent 被父反复 `send_message` 时，`steerQueue` 受工具调用预算约束（单 run 最多 200 次 × 2000 字 ≈ 400KB/子），有界但偏大；每个 root 最多 4 个节点，长会话多次委派会在 `nodes`/`trees` 累积已结束节点（含 ≤2000 字 task、≤32KB outputSchema）。
- **建议**：`steerQueue` 加条数/字节上限（如 16 条或 32KB，超出拒绝或丢弃最旧）；root run 结束时按 `rootRunId` 清理 `trees` 与对应 `nodes`。

### V24-7（建议）`spawn` 无外层 `try/finally`，中间意外抛错会留下 running 节点与未释放预算

- **位置**：`src/js/main/agent/subagents/runtime.js:155-551`（`registerSubagent` 在 `:183`；`finishSubagent` 在 `:527`；中间 `createDelegationRuntime`（`:323`）、`createAgentEmitter`（`:336`）、`createToolRegistry`（`:427`）等若抛错会直接冒泡，无 `finally` 收尾）。`runChildLoop` 有 try/catch（`:444-448`），`createRun` 有 try/catch（`:218-241`）。
- **影响**：正常路径不触发；异常路径下节点停在 `running`、预算预留不 `cancelChild`，直到父 run 结束 `drainDescendants` 才清理。低概率，属健壮性缺口。
- **建议**：`spawn` 主体包一层 `try { ... } catch { finishSubagent(node.key,'error'); budgetPool.cancelChild(reservation); throw/return error }`，并在 `finally` 保证 `updateEnded`/`onChildAbort` 清理。

### V24-8（建议）子审批 orphan 兜底缺 workspace 上下文，卡片「工作区」可能回退到当前对话

- **位置**：`src/js/agent.js:1264-1305`（`orphanApprovalContexts` 只在 `agent-run-start` 记录；子 run 不发 run-start，故子审批走 `context.workspace = null`）、`agentUi.js:3847-3852`（`findWorkspaceForApproval` 在 `agent.workspace` 为空时回退 `state.currentChatId`）、`agentUi.js:3928-3931`（`workspaceName` 优先 `target.workspaceName`，否则回退 workspace）。
- **影响**：子 run 的 `write_file`/`run_command` 审批卡在 `target.workspaceName` 缺失时会显示「当前对话」的工作区名；用户若在子审批挂起期间切到另一对话，卡片上的工作区名可能与子任务实际工作区不符（目标路径、cwd、diff 仍来自主进程真实数据，不影响授权判断）。`subagent` 启动卡自身带 `workspace.name`（`tools.js:118`），不受影响。
- **建议**：子审批事件/兜底上下文带上子 run 的 `workspace` 快照（`runtime.js:243-252` 的 `startPayload` 已有 workspace，可在 `agent.js` 缓存 `subagentId → workspace`），或审批卡在 `subagent` 存在时直接显示子 run workspace。

## 4. 已验证通过的边界

### 4.1 权限继承（AC-7）

- `resolveSubagentPermission`（`permissions.js:49-69`）：未知 mode → `invalid_arguments`；父非 `full-auto` 请求 `full-auto` → `invalid_arguments`（`:55-57`）；`stricterPermissionMode` 后 `full-auto` 一律降 `standard`（`:58-59`）；`permissionTightened` 语义 `parent==='full-auto' || raw!==mode`（`:62`）。
- 子 run 有效档位：`runtime.js:157` 解析、`:222` 写 run header `permissionMode`、`:247-249` 事件带 `permissionMode/parentPermissionMode/permissionTightened`；`childEffectiveMode`（`:269-278`）每次取「当前权威态与子档位更严者」，并再兜底 `full-auto → standard`；父 run 期间用户把对话调成 `readonly`，子也随之收紧。
- 子内 ask 工具：`loop.js:935-943` readonly 白名单外直接 `denied/permission_mode_denied`（`write_file`/`edit_file`/`run_command`/MCP 均不在 `READONLY_ALLOWED_TOOLS`（`permissions.js:36`），也不在 `SUBAGENT_TOOL_NAMES`）；`permissions.js:120-134` 兜底拒绝；`permissions.js:135-142` full-auto 仅 `source==='builtin' && FULL_AUTO_BUILTIN_TOOLS`（`write_file/edit_file/run_command`）走 `auto_full`，MCP/未知 source 仍走 ask，且子档位永不为 full-auto。
- 权威态不可被渲染层/模型绕过：`loop.js:1418-1439` 运行档位 = `stricter(权威态, 请求)`，full-auto 只能由主进程 `set-agent-permission-mode` 授予，且 `permissionState.js` 绑定 `(chatId, workspaceId)`（不匹配降 standard）；`loop.js:1432-1436` full-auto 无 workspace 降 standard；`dangerFullAccessGranted`（`:1443-1445`）要求 full-auto + 授权 + 无 mismatch；`runtime.js:201` 子 sandbox 用 `{dangerFullAccess:false}`，子永不为 danger-full-access。
- 子 sandbox fail-closed：`runtime.js:196-215` 准备失败记 `enforcement:'none'` + `error`；`shell.js:351-375` 对无策略/失败走重新 resolve，失败即 `SANDBOX_UNAVAILABLE` 不 spawn（沿用 v2.3）。
- **V24-1 见 §2**：readonly 父下 `subagent`/`interrupt_agent` 的 ask 行为是唯一口径偏差，不放大权限。

### 4.2 工作区与对话边界（AC-8）

- 子 workspace 直接继承父快照：`runtime.js:77-79`、`:294`（`childCtx.workspace` 只含 `id/name/path`），`tools.js:82-84` 的启动卡 workspace 也只读父 `ctx.workspace`；`subagent` 工具参数 schema（`tools.js:242-247`）没有 `workspace`/`path`/`cwd`/`model` 字段，模型传入被忽略。
- 子 run header 的 workspace 用同一快照（`runtime.js:221`）；`session.js:79-98` 的 `subagentHeaderFields` 不含 workspace 覆盖入口。
- 路径工具仍走 `workspaces.resolveInside`（工具层 `prepare` 用 `toolCtx.workspace`，`runtime.js:429-436`）；子不换/不扩工作区。
- 子不读父对话：`runtime.js:296` `history: [{ role:'user', content: task }]`，`childSystem` 仅 `shared.systemPrompt + agentsMd + subagentGuidance`（`:280-283`），`fork:false`。
- 子不占 `activeChatControllers`：`runtime.js:290-321` 子 ctx 不带 `chatId` 互斥注册（`loop.js:1387/1501` 仅 `runAgent` 入口），父子互斥由父 run 占用保证；父取消时子由 `drainDescendants` 与 `createChildController` 联动（`manager.js:67-88`、`loop.js:1949-1957`）——通过。

### 4.3 审批归属与串号（AC-9）

- 子 requestId 派生：`manager.js:58-62` `deriveChildRequestId(parentRequestId, index)` → `${parent}#sa${n}`，`registerSubagent`（`:99`）生成；审批事件用 `childRequestId`（`runtime.js:145-151`），与父 `requestId` 不冲突；`approvals.js:84-96` `cancelRun` 只按精确 `requestId` 取消，空/非字符串直接返回 0（M2-S3 保持）。
- `subagent` 元数据来源可信：`runtime.js:193` 由 `node.subagentId/node.name/node.depth` 构造（`node.name` 来自 `tools.js:48-50` `stripControl` + ≤24 字），`approvals.js:45-47` 再 `slice(0,80)`/`Number(depth)||0`；`loop.js:1008,1022` 的 `subagent` 只来自 `subagentMeta`（`loop.js:386-388` 由 `ctx.subagentId` 派生，非模型输入）；`agentUi.js:3955-3960` 展示前再截断。
- 决定词表：`approvals.js:8` `VALID_DECISIONS = allow_once/deny`（`ALL_DECISIONS` 含内部 `cancelled`），`agentUi.js:4642` 仅 `allow_once/deny`；`ipc.js:680-687` 直接转 `resolveApproval`。
- 父子/多子并发审批：每个 `approvalId` 独立 pending 条目（`approvals.js:37-50`），`submitApproval` 按 `approvalId` 应答（`agentUi.js:4639-4701`），`has/listPending` 按 `requestId` 隔离（`:53-61`）。
- 取消父时子挂起审批取消且不执行：父 abort → `createChildController` 联动子 abort（`manager.js:67-88`）→ `onChildAbort` `broker.cancelRun(childRequestId)`（`runtime.js:265-267`）；父 `finally` 先 `broker.cancelRun(requestId)` 再 `drainDescendants`（`loop.js:1945-1957`）；`loop.js:1067-1071` `!entry.finalized && (runCancelled || aborted)` 守卫保证审批通过后 abort 不执行工具。
- 审批卡不可信文本：`agentUi.js:160-165` `agentUiEl` 用 `textContent`；来源行 `:4196-4206` 用 `agentUiEl` + dataset；`subagentTask` `:4266-4267` 用 `buildApprovalField`（`textContent`）；`reason` `:4232-4241` 同。

### 4.4 结果与诊断脱敏（AC-10）

- `output` ≤8000 字（`result.js:6, 21-26`），`diagnostic` 先脱敏再按 UTF-8 字节 ≤4096 且不切断字符（`:29-47`）；`buildSubagentResult` 的 `ok`/`structured` 逻辑（`:121-163`）：`outputSchema` 校验失败 `structured=undefined`、`diagnostic='output_schema_mismatch'`，不塞原始文本（`:128-144`）；`validateStructuredOutput` 深度上限 8（`:65-104`）。
- 子 run 记录：`runtime.js:482-483` 错误 `diagnostic` 先 `redactSecrets(...,[shared.apiKey])` 再 `slice(500)`；`finishRun` 存 `error: built.diagnostic`（`:508-512`）；`endPayload` `outputPreview` 200 / `output` 2000（`:534-535`），`agent.js:1240-1245` 再截断 200/2000/500；`subagent-end` 记录只存 `outputChars/truncated/diagnostic`（`:541-548`），不落完整 output。
- `message.agent.subagents` 4KB 裁剪：`agent.js:1968-2006`（`boundSubagentSummary`）与 `session.js:442-455` 双重裁剪；`subagentSummaries` 有界（`session.js:360-394`）。
- `V24-2`/`V24-3` 见 §3。

### 4.5 预算与拒绝服务（AC-11..AC-14）

- 闸门：`checkSpawn`（`runtime.js:88-123`）检查 enabled、`depth >= maxDepth`、重名、并发 `active >= maxConcurrent`、单根 `nodes.length >= maxSubagentsPerRoot`（4）、`canAcquire('steps')`/`canAcquire('toolCalls')`/token 剩余；`tools.js:75-78` 在 `prepare`（审批前）调用，审批前拒绝；`spawn` 内 `:161` 再查一次（防 prepare 与 execute 间并发 TOCTOU）。
- 深度：`runtime.js:279` `childCanDelegate = enabled && childDepth < maxDepth`（maxDepth 1–2）；孙（depth 2）在 maxDepth=1 时子不注入委派工具；`checkSpawn` 用 `depth >= maxDepth` 兜底；`createDelegationRuntime` 子 runtime `depth: childDepth`（`:326`）。
- 预算池：`budget.js:30-45` `limits.steps = parentMaxSteps + subagentMaxSteps*maxSubagents`、`toolCalls = MAX_TOOL_CALLS_PER_RUN(200)`、token 上限 = 上下文窗口；`reserveChild`（`:122-151`）预留 steps/toolCalls 与 50% 剩余 token，失败回滚已预留项；`settleChild`（`:154-162`）结算实际 steps/toolCalls、释放 token 预留；`cancelChild`（`:164-170`）全释放；`runtime.js:169-180` 失败返回 `budget_exhausted`、`:189-191`/`:232` 异常回滚。
- 执行中上限：`loop.js:518-526` 子每步前查 token 预算超限 `stopForBudget` + break；`loop.js:863-869` 子工具调用超预算返回 `budget_exceeded`；`loop.js:1172-1184` 子本步出现 `budget_exceeded` → `stopForBudget`（`agent-limit{kind:'budget_exceeded',scope:'subagent'}` + `agent-notice` + 记录）+ break，不静默截断；`loop.js:871` 仅父 `record('toolCalls',1)`；`loop.js:697-705` token 每次模型调用记一次，不重复；`runtime.js:517-523` 子结束 `settleChild` 并把子用量（含孙）加进父一次；`manager.js:13-14` 单根 32 硬上限（runtime 侧 4）。
- token 放大：最多 4 子、并发 2，每个子预留 ≤50% 剩余 token（第二个 25%），父 + 子有界；默认 `enabled:false`（`store.js:24-30`）。
- `V24-4`/`V24-6` 见 §3。

### 4.6 取消与恢复（AC-20..AC-22）

- 父取消：`loop.js:1945-1957` `finally` 先 `broker.cancelRun(requestId)` 再 `drainDescendants(run.runId, 2000)`；`manager.js:251-278` 深度降序 abort、`Promise.race(node.done, timeout)`、2s 后仍 running 标 `cancelled`；`finishSubagent`（`:145-157`）幂等并 `activeControllers.delete` + `detachParent`。
- `shutdownAgentRuns`（`loop.js:1997-2009`）先 `drainDescendants` 再 abort 父；`main.js:94-97` 退出调用 `shutdownAgentRuns(1500)` + `sweepWorkspaceSandboxes`。
- 子审批随子取消：`runtime.js:265-267` 监听子 controller abort 取消子 requestId；父 abort 联动子（`manager.js:67-88`）；`approvals.js:84-96` 精确匹配。
- 重启对账：`session.js:660-714` 父 interrupted 时子补标 interrupted、`reason:'parent_interrupted'`、待审批记 `cancelled/app_exit`；`reconcileChats` 跳过子 run（`:1149-1161`）不为子生成独立消息；`deleteRunsForChat` 按 chatId 连带删子 run（`:892-907`）；`continueFromRunId` 子 run → `subagent_not_continuable`（`loop.js:1396-1401`，`diagnostics.code` 保留 `:1921-1922`）。
- 子 run 不继续：`CONTINUATION_ALLOWED_STATUSES` 之外的状态不可续；子 run 无 `continueFromRunId` 入口。

### 4.7 注入面

- `name`：`tools.js:48-50` `stripControl`（去 C0/双向控制符）+ ≤24 字；`task`：`:45-47` ≤2000 字；`message`：`:174-176` ≤2000 字；`to`/`name`（send_message/interrupt）：`:171-173`、`:209-211` `stripControl` + ≤80/24 字。
- 进入系统提示：子 `childSystem` 只拼 `systemPrompt + agentsMd + subagentGuidance`（`runtime.js:280-283`），模型生成的 `name`/`task` 只进 `history` 的 user 消息（`:296`）与事件/记录，不进 system prompt；`subagentGuidance` 是静态文案（`context.js:474-515`）。
- 进入审批卡：`subagent` 启动卡 `name/taskPreview/mode/budget` 来自 `prepare` 结果（`tools.js:108-124`），`taskPreview` ≤500（`:85`），全部 `textContent` 渲染；`agent-approval-request` 的 `subagent` 元数据仅主进程构造（见 §4.3）。
- 进入事件/记录：`runtime.js:243-262` `task` 截 500、`name` 来自 node（≤80）；`session.js:87-89` 再截 80/2000；`agent.js:1151-1247` 渲染层再截断；`list_agents` 每项截 80/80/40/400，最多 32 项（`tools.js:16-17, 150-163`）。
- `send_message` 仅同树：`runtime.js:562-569` `resolveTarget` 先 `findSubagentByName(rootRunId, name)`，跨树返回 `not_same_tree`；`interrupt_agent` 幂等：`runtime.js:579-589` 非 running 返回 `already_stopped`。
- 子 `send_message` 注入子历史：`loop.js:505-511` 以 `【来自父任务的补充说明】` 前缀拼入 user 消息，属预期 steer 语义；内容来自父模型/父用户，不跨树。

### 4.8 外部引擎与开关

- 委派工具仅注入内置 Agent：`loop.js:1615` `delegationAllowed = subagentsEnabled && !noTools && (backend == null || backend === '' || backend === 'builtin')`；外部引擎走 `external/run.js`，不经 `loop.js` 工具装配；`loop.js:1617` `noTools` 只留 systemPrompt、`:1704` `toolSchemas=[]`、`:1622` `requestedMcpIds=[]`。
- 开关默认 false 且严格 `=== true`：`store.js:24-30`、`:38`、`loop.js:1481`、`runtime.js:89`。
- 设置白名单 5 字段：`store.js:34-43`（enabled、maxConcurrent 1–4、maxDepth 1–2、subagentMaxSteps 1–50、subagentToolCallBudget 1–200）；`ipc.js:264-277` get 投影 5 字段；`ipc.js:372-389` save 只按白名单合并，其余 agent 字段保持主进程所有。
- `schemaVersion` 仍 2：`export.js:56`；导出/导入不含 run 记录（`export.js` 不引用 `runStore`）。
- `V24-5`/`V24-7`/`V24-8` 见 §3。

### 4.9 数据兼容与回滚（AC-23）

- `session.js:19-24` `RECORD_TYPES` 含 `subagent-start`/`subagent-end`；`subagentHeaderFields`/`subagentIndexFields`（`:79-115`）对旧 run 读取为 `depth:0/parentRunId:null/rootRunId:runId` 且不改写文件；`listRuns` 默认过滤 `depth===0`，`includeSubagents:true` 才含子（`:981-1018`）；`reconcileChats` 跳过子（`:1149-1161`）；未知字段读取忽略（单测 `agent-subagent-recovery.test.js`）。
- `runtime.js:219-229` 子 run header 新字段只增不改；`runtime.js:255-261` 父 run `subagent-start` 记录只增不改。

## 5. v2.3 回归（既有边界未被破坏）

- `acceptForSession` / `acceptWithExecpolicyAmendment` / `applyNetworkPolicyAmendment` 在 `src/` 中 grep 计数 **0**。
- 两外部 backend 仍 `permissionModes: ['readonly']`（`src/js/main/agent/external/backendRegistry.js:38, 62`），非支持档降级 `:93-97`。
- MCP 凭据主进程独占：`mcpBridge.js` 池化改动仅 `session.getClient/getSecrets` 复用；`get-settings` 删 `mcpCredentials`（`ipc.js:261`）；`ipc.js:391-393` MCP server 列表主进程所有。
- 沙箱 fail-closed 与 G1–G6 修复仍在（`a35a2b7..HEAD` 的 `sandbox.js`/`winAcl.js` 改动即 S4 提交 `6715ee0`，已由 v2.3 S4 收尾复核；本轮 `331fdca..HEAD` 无 `src/` 变更）。
- `permissionState` 权威态绑定 `(chatId, workspaceId)` 与 full-auto/danger 授权路径未变；`apiKeyEnv` 仍禁（v2.1.1 B2 保持，`store.js`/`ipc.js` 未见放开）。

## 6. 回归结果（证据）

> 说明：测试在 `331fdca`（验收提交）实测；`331fdca..HEAD`（`842bde6`、`a31df54`）**仅改 docs/**（`git diff --stat 331fdca..HEAD` 为 10 个 docs 文件），`src/` 无变更，故结果对 HEAD `a31df54` 有效。本轮评审未重跑全量测试（时间约束），以下为实测记录。

| 命令 | 结果 |
|---|---|
| `npx jest --ci --runInBand`（清 `$env:ELECTRON_RUN_AS_NODE=$null`） | **68 套件 / 954 项全部通过** |
| `npm run test:subagent` | main 9 项 PASS + crash 阶段 + verify `passed:true`（marked 2 / reconciled 1 / requestCount 20） |
| `npm run test:agent` | main 48 项 PASS + crash + verify 3 项 `passed:true`（restart-marked-interrupted / restart-approval-invalidated / restart-approval-not-executed） |

`test:agent` stderr 有 `[agent] 非打包测试环境：跳过全自动权限原生确认（打包版始终要求用户确认）。`——属测试环境提示，不是权限绕过。

## 7. 未验证 / 遗留风险

- **未跑**：`test:electron`、`test:external`、`test:agent-only`、`test:agent-stress` 本轮未重跑（v2.3 评审时 `test:external` 13/13 通过；`src/` 在 `331fdca` 后无变更，但严格说属未验证）。
- **未跑**：打包版（NSIS）下子 Agent 与沙箱 helper 的联合行为（沿用 v2.3 未验证项）。
- **未跑**：真实模型长任务委派下的 token 放大实测（仅按预算池上限推导）。
- **已接受风险（非 v2.4 新增）**：子 `output` 不做凭据脱敏，沿用 v2.3「模型输出原样进消息」语义；`message.agent.subagents` 仅 4KB 裁剪，子 `outputPreview` 200 字可能含工具读到的文件片段；AGENTS.md 提示注入对父子同样生效（v2.2 既有）；`list-agent-runs`/`get-agent-run` 无 chat/owner 校验（信任同源渲染层，v2.3 既有）。
- **V24-1** 是唯一建议在发布前处理的口径问题；V24-2..V24-8 可排入 v2.4.x 或随下一阶段修复。

## 8. 处理结果（Chief 记录，2026-12-21）

- **V24-1（应修，低危）已按「改文档/口径 + 注释」处理，保留现有行为**：选择保留只读档可委派只读子任务（AC-6 委派需审批 + AC-7 只读父收紧子为只读），`subagent`/`interrupt_agent` 在只读档仍弹一次启动/中断审批卡；`permissions.js` 顶部注释与 `isReadonlyAllowedTool` 注释已写明这是 v2.4 的有意例外，PRD §3 不变量改写为「父只读时子 run 内不能有任何 ask 工具成功执行」，并补测试 `agent-subagent-permissions.test.js`「V24-1」断言。子 run 内 `write_file`/`edit_file`/`run_command`/MCP 仍 `permission_mode_denied`，不放大权限。
- **V24-2（建议）已修**：`runtime.js` 调 `buildSubagentResult` 时传 `secrets: [shared.apiKey]`；`result.js` 已有 `boundDiagnostic` 先脱敏。
- **V24-3（建议）已修**：`tools.js` 与 `session.js` 的 `outputSchema` 32KB 上限改为按 UTF-8 字节（`Buffer.byteLength`），补多字节字符单测「V24-3」。
- **V24-4..V24-8（建议）未修，列入遗留**：`getBudgetPool/releaseBudgetPool` 死代码（仅测试用）、`resolveNode` 全局回退（生产调用均传 key/rootRunId）、`steerQueue` 无条数上限与 `nodes/trees` 不随 root 清理、`spawn` 无外层 try/finally、子审批 orphan 兜底缺 workspace 上下文。均属防御深度/健壮性，当前路径不触发，排入 v2.4.x。