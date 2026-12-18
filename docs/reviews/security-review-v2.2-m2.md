# chat-in-one v2.2 M2 安全评审（外部引擎 eventMap + approvalBridge）

- 评审日期：2026-12-18
- 评审对象：HEAD `88d0e63`（M2 实现；基线 `c7c731e`，即 M1 复评 Go）
- 评审范围：`src/js/main/agent/external/eventMap.js`、`approvalBridge.js`、`run.js`、`backendRegistry.js`、`src/js/agentUi.js`、`src/js/agent.js`、`src/js/main/agent/session.js` 及相关测试
- 依据：`docs/agent-v2.2-arch.md` §2.9/§2.6/§2.7/§6/附录 A.5；`docs/agent-v2.2-m2-notes.md`；`docs/reviews/security-review-v2.2-m1.md`（M1 安全边界，含 §7 复评）
- 说明：只读评审；未改 src、未 git commit。本地复跑：`npx jest --runInBand` **37 套件 / 462 项全过**，`npm run test:external` **12/12 通过**。

## 0. 结论

**Go（无阻断；应修 5 项；建议 7 项）。**

M2 的审批协议主路径正确：只回 `accept` / `decline` / `cancel`，无任何会话级/策略修订型 decision 字面量；原始 JSON-RPC id 不进渲染层；fileChange 的 itemCache 2s 超时 fail-closed；未知/不支持服务端请求回 `-32601` 不挂起；readonly 档意外审批自动 decline；`permissionModes` 仍 `['readonly']`，full-auto 仍被钳制为 readonly；M1 R1–R13 的修复仍在、测试全绿。

**前提**：以下 5 项应修多数属于「标准档审批桥」的潜在问题，当前 `permissionModes:['readonly']` 下命令/文件变更审批全部在 `approvalBridge.js:234-237` 自动 decline、不弹卡，因此不阻断本次 readonly-only 的 M2。**在把 `permissionModes` 改为 `['readonly','standard']`（开放标准档）之前，必须修掉 M2-S1～M2-S4（至少 S1/S2/S3）。**

## 1. 评审重点逐条结论（9 项）

| # | 评审重点 | 结论 | 证据 |
|---|---|---|---|
| 1 | 只回 accept/decline/cancel；无 acceptForSession 等字面量 | **通过** | `git grep -nE 'acceptForSession\|acceptWithExecpolicyAmendment\|applyNetworkPolicyAmendment' -- src` = **0 条**；`approvalBridge.js:126-134` 只从 `allow_once/deny/cancelled` 映射 `accept/decline/cancel`；`:236` readonly 只回 `decline`；`:242` 不支持只回 error。 |
| 2 | 原始 JSON-RPC id 不泄露渲染层 | **通过** | `jsonRpcClient.js:55` 把 `message.id` 只作为第三参加入 `onServerRequest(...)`；`run.js:435` 的箭头只接 `(method, params)`，第三参丢弃；`approvalBridge.js:91-95` 的 callId 只来自 `params.itemId` 或本地 `sequence`，`approvalId` 来自 `approvals.js:20,27` 的 `crypto.randomUUID()`；事件 `approvalBridge.js:105-114` 无 id 字段。测试 `agent-external-approval.test.js:170-179`。 |
| 3 | itemCache 的 itemId 关联 / 2s 超时 fail-closed | **通过** | `approvalBridge.js:214-228`：缺 `itemId` → `invalid`（`:216`）→ `decline`；无缓存 → `waitForItem(itemId, 2000)`（`:195-206`，默认 `DEFAULT_INCOMPLETE_WAIT_MS=2000` 在 `:22,75`）→ 超时 `external_approval_incomplete` notice + `{decision:'decline'}`（`:219-222`）→ 不再 `broker.open` 不弹卡；`buildFileChangeView`（`:163-193`）无 changes 时 `:223-226` 再 decline。伪造 itemId 只会命中非 fileChange/空 changes 条目 → `buildFileChangeView` 返回 null → decline。 |
| 4 | 未知/不支持服务端请求 fail-closed；readonly 意外审批 auto-decline | **通过** | `approvalBridge.js:16-21,240-244`：`item/permissions/requestApproval`、`item/tool/requestUserInput`、`mcpServer/elicitation/request`、`item/tool/call` 及任意其他 string → `{error:{code:-32601}}` + `external_approval_unsupported` notice，立即返回不挂起；`jsonRpcClient.js:59-64` 兜底对 null 也回 -32601。readonly：`approvalBridge.js:234-237` 在 `getPermissionMode()==='readonly'` 时对 command/fileChange 直接 `{decision:'decline'}` + `external_approval_readonly_denied`，不开 broker；`run.js:399` 传入的是 `permissionMode`。 |
| 5 | 审批卡片字段可被 Codex 任意内容伪造（reason/commandActions/target 的校验、断长、控制字符） | **部分通过 → M2-S1** | 已做：`reason` `cleanText(，300)`（`approvalBridge.js:27-29,143,179`）、`commandActions` 规范化限 20（`:31-42`）、`operation` 白名单（`:54-59`）。**未做**：`params.command` / `params.cwd` 原样进 `target/args`（`:140-141,146-151,154`，无 cleanText 无长度上限）；`cwdRelative` 对工作区外路径 `|| '.'`（`:147`；`eventMap.js:153` 同），`agentUi.js:3220-3223,3410-3412` 于是会显示「`C:\Windows…（工作区内：工作区根目录）`」；fileChange `target.relativePath` 对工作区外路径回落为绝对路径（`:171-174`）并在「工作区内路径」字段展示（`agentUi.js:3401`）。 |
| 6 | 并发审批、取消、run 结束时挂起审批清理 | **部分通过 → M2-S2/S3/S4** | 并发独立 `broker.open`（`approvalBridge.js:97-136`，多个 pending 互不串；测试 `agent-external-approval.test.js:88-104`）；`broker.cancelRun → AbortError → {decision:'cancel'}`（`:129-135`）通过。**但** `run.js` 只在 fatal（`:540`）、cancelled（`:546`）、catch（`:578`）调 `cancelRunApprovals(requestId)`；completed（`:553-557`）、interrupted（`:558-562`）、failed（`:563-566`）、exitInfo（`:567-569`）、timeout（`:570-573`）均未调 → 挂起审批遗留。另 `run.js:578` 的 `requestId` 可为 undefined（无入口校验），而 `approvals.js:65` 的 `if (requestId && ...) continue` 使其变成**全局** cancel。 |
| 7 | 事件映射：外部输出按不可信数据处理；usage/tool 事件越权/注入 | **通过（有小项）** | 新增文案全部经 `agentUiEl` 的 `textContent`（`agentUi.js:103-107`）；`collectApprovalView` 的 reason/external/commandActions 只作数据字段，未拼 HTML（`:3291-3327`）；tool/usage 只影响展示/统计（`eventMap.js:408-437,468-475`），不改权限状态。小项：`eventMap.js:370-398` 的 `item/completed` 未判类型就 `resultForItem`（`registerItem` 对 userMessage/reasoning 返回 null，见 `:252`），会为 userMessage 发 `codex:userMessage` 的 `agent-tool-result`（`callPayloadForItem` 的 generic 分支 `:230-238`）→ 见 M2-S5。 |
| 8 | 权限：M2 仍 permissionModes ['readonly']；full-auto 仍强制 readonly | **通过** | `backendRegistry.js:34` `permissionModes: Object.freeze(['readonly'])`；`mapPermissionMode` `:60-72` 把 standard/full-auto 收成 readonly（`unsupportedMode`/`unsupportedFullAuto`）；`run.js:340-353` 仍是 `getEffectiveAuthoritativeState + stricterPermissionMode` → map 后 `permissionMode` 必 readonly；`chat.js`/`agent.js` 外部请求固定 `'readonly'`（上游 M1 修复仍在）。 |
| 9 | 是否破坏 M1 安全边界（R1–R13） | **通过** | 抽查：R1 预约（`run.js:312-321`）、R2 store 权威（`:288-290`）、R3 取更严（`:340-353`）、R6 坏行（`:410-419`）、R7 `throwIfAborted`（`:359,364,405,...`）、R9 工作区（`:335-336`）、R13 sanitize（`:196,232`）均在；`backendRegistry.js:34` 仍 readonly。无需改动的 M1 相关全量测试：**37 suites / 462 tests 全过**、`test:external` **12/12**。 |

## 2. 阻断

**无阻断。** 默认配置 `permissionModes:['readonly']` 下，`approvalBridge.js:234-237` 会把所有 command/fileChange 审批请求直接 `{decision:'decline'}`（不弹卡、不开 broker），M2 新增的审批 UI 路径在生产默认下不可达；事件映射只影响展示，不改变权限状态；M1 的 R1–R13 修复无回归。

## 3. 应修（5 项，标准档开放前必须解决）

### M2-S1 审批卡片字段未清洗/断长；cwdRelative 把工作区外 cwd 误显示为「工作区内」

- **证据**：`approvalBridge.js:140-141` 的 `command`/`cwd` 只做 `typeof === 'string'` 判断，无 `cleanText`、无长度上限；`:146-151,154` 原样进入 `target`/`args`/`argsPreview`（json 序列化前可 8MB）。`approvalBridge.js:147` `cwdRelative: relativeToWorkspace(workspacePath, cwd) || '.'`；`eventMap.js:153` 同。`agentUi.js:3220-3223` 看到 `relHint === '.'` 就把 `cwdRelative='工作区根目录'` 且 `cwdAbsolute=cwdRaw`；`agentUi.js:3410-3412` 渲染为 `cwdAbsolute + '（工作区内：' + cwdRelative + '）'`。fileChange 同样：`approvalBridge.js:170-174` 的 `relativePath || absolutePath` 把绝对路径填进 `relativePath`，`agentUi.js:3401` 的字段标签是「工作区内路径」。
- **攻击场景**：恶意/被提示注入的外部引擎发送 `item/commandExecution/requestApproval { command:'...', cwd:'C:\\Windows\\System32' }`（标准档开放后）。卡片「工作目录」会写成 `C:\Windows\System32（工作区内：工作区根目录）`，把工作区外说成工作区内；再叠加 command 内的换行/控制字符/极长文本，可掩盖真实命令，诱导用户点「允许一次」。fileChange 的 `target.relativePath=绝对路径` 同样被标成「工作区内路径」。
- **修复**：`buildCommandView`/`buildFileChangeView` 对 `command`、`cwd`、路径、`additionalPaths`、`threadId`、`turnId`、`itemId` 统一 `cleanText(...)+maxLength`（command 可截 2000/4000）；`cwdRelative` 只在 `relativeToWorkspace` 真返回非空且非 `..` 时设，工作区外留 `''` 并加 `outsideWorkspace:true`/「工作区外」显式警示（arch §3.7）；不要用 `|| '.'` 兜底。

### M2-S2 run 的多数终态没有取消挂起审批

- **证据**：`run.js` 只在 `fatalError` 分支 `:540`、`cancelled` 分支 `:546`、`catch` `:578` 调 `cancelRunApprovals(requestId)`；`turnCompleted && completed` `:553-557`、`interrupted` `:558-562`、`failed` `:563-566`、`server.exitInfo` `:567-569`、`external_timeout` `:570-573` 都没调。`approvals.js:62-70` `cancelRun` 负责把 pending 置 cancelled。
- **场景**：标准档下 engine 发出 `item/commandExecution/requestApproval` 后不回应（或发 `turn/completed`/进程崩溃）→ run 已 `stream-end`/`stream-error`，`broker.pending` 里仍留 approval（`approvalBridge` 的 `pendingCount` >0，`openApproval` promise 永不 settle）；之后窗口还挂着已结束 run 的审批（或 `agent-approval-response` 仍能 `broker.resolve` 触发 `agent-approval-resolved`/`approval-decision` record 写入已 finish 的 run）。`run 结束时挂起审批是否清理` = 否。
- **修复**：在 `finally`（或所有终态出口统一的 `finally`）无条件 `cancelRunApprovals(requestId)`（须校验 requestId 非空），并加「run 结束仍有 pending approval」单测；`pendingCount` 归零断言。

### M2-S3 `cancelRunApprovals(undefined)` 会取消全局所有挂起审批

- **证据**：`run.js:578` 无条件 `cancelRunApprovals(requestId)`；`requestId` 来自 `data`（`:156`）无类型/非空校验（`ipc.js:419-447` 的 send-message-stream 也无 requestId 校验）。`approvals.js:65` `if (requestId && entry.requestId !== requestId) continue;` —— `requestId` 为 `undefined`/`''` 时条件不成立，遍历所有 `pending` 并 `_finish(entry,'cancelled')`。
- **攻击场景**：被篡改的渲染层发一条 `send-message-stream`：`{backend:'codex-cli', chatId:'任意非空字符串', workspaceId:'已注册工作区', messages:[]}`（无 `requestId`）。校验链走到 `run.js:356-357` 的 `if (!userText) throw external_invalid_request` → `catch` 的 `:578` 执行 → **全局**所有对话（内置 + 外部）正在等待的审批被 `cancelled`、所有审批弹窗消失。属于跨对话审批 DoS/状态污染（requestId 有时也会是 `''`）。不产生 allow 绕过。
- **修复**：`send-message-stream` 入口校验 `requestId` 非空 string；`run.js` 的 `cancelRunApprovals` 只在 `typeof requestId === 'string' && requestId` 时调用；`approvals.cancelRun(requestId)` 对非字符串/空参直接 `return 0` 而不是取消全部。加回归测试。

### M2-S4 approvalBridge 没有「run 活跃」校验

- **证据**：`approvalBridge.createApprovalBridge(options)`（`:61-76`）没有 `isRunActive`/`isCancelled` 参数；`handleServerRequest`（`:231-245`）只判 method 与 permission。`run.js:435` 直接 `onServerRequest: (method, params) => approvalBridge.handleServerRequest(method, params)`；`run.js:593` `await server.close(EXIT_GRACE_MS)` 的 3s 优雅退出期内 `onServerRequest` 仍会被调用（`jsonRpcClient` 在 `client.close` 前仍处理）。
- **场景**：标准档下，engine 在 `turn/completed` 已发（或进程即将退出）后补发一条 `item/commandExecution/requestApproval`，`run.js` 已走 `:553-557` 的 completed 分支发 `stream-end`、renderer 已 `finishChatRequest` 删掉 activeRequest → 该 approval 走 `Agent.handleOrphanApprovalEvent`（`agent.js:1114-...`）进入 orphan 审批表，可能仍弹出；若用户返回 allow，`broker.resolve` 后 bridge 返回 accept，但 run 已结束（jsonRpcClient closed 后 reply 不写）。违反 arch §2.9 的「校验 run 活跃 / 1 轮白名单」。
- **修复**：给 bridge 传 `isRunActive: () => !endEmitted && !controller.signal.aborted`（`run.js` 的 `endEmitted` 在当前作用域可取），`handleServerRequest` 开头为 false 时回 `{decision:'decline'}`（或 -32601）+ notice，不 `broker.open`；`run.js` 在 `emitTerminalEnd/Error` 前设 `endEmitted` 已做。`run` 未创建前（`getRunId()==null`）也应拒。
- 备注：readonly 下所有 approval 都被 auto-decline，不触发该问题；标准档开放前修。

### M2-S5 `eventMap` 的 `item/completed` 未按 item 类型门控，会为 userMessage/reasoning 发 `agent-tool-result`

- **证据**：`eventMap.js:252` `registerItem` 对 `userMessage`/`reasoning`/`agentMessage` 返回 null（前两者），但 `:370-398` 的 `item/completed` 分支只单独处理 `agentMessage` 后，仍 `const entry = registerItem(item)` → `const result = resultForItem(item)` → `emit('agent-tool-result', payload)`。`resultForItem` 的 `callPayloadForItem(item).tool` 走 `:230-238` generic：`'codex:' + String(item.type||'unknown')`。于是 `item/completed(item.type='userMessage')` 会产生 `agent-tool-result{callId:item.id, tool:'codex:userMessage'}`，renderer `Agent.handleEvent` 的 agent-tool-result 分支会为不存在的 call 建一个 tool call 对象（`agent.js:1040` 附近）并显示假「工具结果」卡。
- **场景**：Codex 正常的 `userMessage` item 完成后（或恶意 engine 伪造 item 类型），时间线凭空出现 `codex:userMessage` 的「工具」卡；若 item 带 `aggregatedOutput`/超长文本，会被当成工具输出渲染。属于事件映射信任边界的小洞（不涉权限/不执行）。**建议修法**： `item/completed` 只对 `entry && entry.payload`（已注册工具类）走 result；`!entry` 直接 `return true`；`resultForItem` 的 `callPayloadForItem` 只允许白名单 type（`commandExecution/fileChange/mcpToolCall/webSearch/dynamicToolCall`），其余给 notice。
- 同族：`:267-269` 对未知 type 的 `item/started` 只发 notice（好），但 `:370-398` 的 completed 补了上面的口子。

## 4. 建议（不阻断）

- **G1 fail-open 的决策映射默认**：`approvalBridge.js:120` `const recorded = decision === 'deny' ? 'deny' : (decision === 'cancelled' ? 'cancelled' : 'allow_once');` —— 未列出的值（undefined / 'cancel' / 未来新值）会落成 `allow_once` → 返回 `accept`。当前 `approvals.js:8` 的 `VALID_DECISIONS` 只允许 allow_once/deny，暂时到不了；建议改成显式白名单 `decision === 'allow_once' ? 'allow_once' : (decision === 'deny' ? 'deny' : 'cancelled')` 的 fail-closed 顺序。
- **G2 无待决审批上限**：`approvalBridge.js:79,98` 的 `pendingCount` 只自增没有上限/cap；恶意 engine 可逐条 `item/commandExecution/requestApproval` 灌爆 modal/`broker.pending`。建议每 run 最多 N 条（如 16），超出回 `-32603` + notice。
- **G3 eventMap 的 item.id 直接做 renderer 对象 key**：`eventMap.js:162,189,211,223,233,303` 的 `callId=String(item.id||'')`；renderer `agent.js:1008-1009` 用它做 `agent.toolCalls[data.callId]`、`agent.toolOrder.push`。`item.id='__proto__'` 可改该对象原型（非全局原型污染，但可打乱 UI）。建议 callId 白名单 `[A-Za-z0-9_-]{1,64}`/否则本地生成。
- **G4 eventMap 异常静默**：`eventMap.js:458-460` 的 catch 返回 false（run.js 落空）；建议发 `external_protocol_error` notice / failFatal（与 R6 同类），别静默丢。
- **G5 无界字段**：`eventMap.js:144-145` `commandActions.slice(0,50)` 没逐项归一；`eventMap.js:148-157` command/cwd 无长度；`eventMap.js:350-352` `assistantText += delta` 无上限；这些沿用 M1 的 8MB 单行上限但可累积。建议统一 clip/累计上限（16MB 级）。
- **G6 校验缺失的补强**：`approvalBridge.buildCommandView` 不核 `threadId/turnId` 是否本 run 的（`eventMap.state.turnId`），也不核对 `itemId` 与 itemCache 是否有 commandExecution 条目；standard 开放时恶意 engine 可拼旧 id 文本。建议用 `eventMap` 的 current turn/thread 值校验。
- **G7 `pendingCount` 只是计数**：`approvalBridge.js:79,98,119,131` 自增自减无并发闸；`getPendingCount` 未在 run 检查。与 G2 同。

## 5. 复核方法与测试

- `git show 88d0e63 --stat`：15 files changed, +1658/−79；审阅 `eventMap.js`（517 行）、`approvalBridge.js`（260 行）、`run.js`（633 行）全文 + `agentUi.js`/`agent.js`/`session.js`/`backendRegistry.js` 的 M2 diff。
- 关键字静态检查：`git grep -nE 'acceptForSession|acceptWithExecpolicyAmendment|applyNetworkPolicyAmendment' -- src` = **0 条**；`git grep -n 'jsonRpcClient.*message.id'` 证明 id 只入第三参（`jsonRpcClient.js:55`），`run.js:435` 丢弃。
- 本地复跑：`npx jest --runInBand` → **37 suites / 462 tests passed**；`npm run test:external` → **12 passed**（含 3 个 L2 场景 `l2:tool-card-command`、`l2:approval-command-modal-allow`、`l2:approval-command-modal-deny`）。新增单测：`agent-external-eventmap.test.js` 13 项、`agent-external-approval.test.js` 10 项。
- 未执行：真实 Codex 的 standard 审批冒烟仍缺（`docs/agent-v2.2-m2-notes.md:61-62` 自认）；按 `permissionModes:['readonly']` 当前不开放 standard，符合产品门槛。

## 6. 关闭条件（standard 开放前的 checklist）

1. M2-S1：所有审批卡字段 cleanText/限长；cwdRelative 工作区外必须显示「工作区外」而非「工作区内：工作区根目录」；fileChange 的 relativePath 不把绝对路径冒充「工作区内路径」。
2. M2-S2：`run` 所有终态统一 `cancelRunApprovals(requestId)`，无挂起 pending；加单测。
3. M2-S3：`send-message-stream` 校验 `requestId` 非空 string；`cancelRunApprovals` 对空参 no-op。
4. M2-S4：`approvalBridge.handleServerRequest` 增加 run 活跃校验（endEmitted/aborted 后 decline）。
5. M2-S5：`item/completed` 的 type 白名单门控。
6. 以上修复后复跑 `npm test -- --ci --runInBand` / `npm run test:external`，并补 2 个 fail-closed 单测（工作区外 cwd、pending 清理）。
7. 顺带 G1–G7 清理或记录延期（都不阻断）。
