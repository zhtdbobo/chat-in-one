# chat-in-one v2.2 M3 安全评审（todo 只读清单 + 审批交互打磨 + M2 遗留修复）

- 评审日期：2026-12-19
- 评审对象：HEAD `9ffc75d`（M3 提交 `8a778c2`；其后 `48122ec` 为沙箱最小加固，`76652ee`/`11ebd90` 为文档与验收）
- 基线：`docs/reviews/security-review-v2.2-m2.md`（Go，0 阻断 / 5 应修 / 7 建议）
- 依据：`docs/agent-v2.2-arch.md` §3、§4、§6；`docs/agent-v2.2-m3-notes.md`；`docs/agent-v2.2-m2-notes.md` §6
- 范围：`tools/plan.js`、`permissions.js`、`tools/registry.js`、`loop.js`、`session.js`、`approvals.js`、`external/approvalBridge.js`、`external/eventMap.js`、`external/run.js`、`ipc.js`、`agent.js`、`agentUi.js`、`shell.js`、`index.html`
- 说明：所有行号均按 `HEAD 9ffc75d` 的 `git show HEAD:<file>` 核对。评审时工作区另有未提交改动（`eventMap.js` diff 解析与 `terminalResultEmitted` 去重、`shell.js` `2>&1` 写重定向识别、对应单测），不属于 M3 提交；结论按 HEAD 给出，未提交改动另见 §5 末注

## 0. 结论

**Go（0 阻断；应修 2 项，均为低危展示文案/清洗；建议 5 项）。**

M3 未新增权限或执行面：`todo_write` 为 `auto`/`read`/`mutating:false` 的纯展示工具，不弹审批、不改变权限判定、失败计数只走既有 `failureStreak`；审批决定集合仍为 `allow_once`/`deny`，`approvalBridge` 仍只回 `accept`/`decline`/`cancel`；M2 的 M2-S1..S5 五项遗留修复全部核实成立。两个应修项都只影响卡片/错误文案的诚实性（其中一项只在外部引擎开放 `standard` 后才可达），不构成越权、不改变执行结果。

**前提**：外部引擎仍 `permissionModes:['readonly']`（`backendRegistry.js:34`），M3-S2 的「工作区内」误标仅在外部 `standard` 开放后可见；若要在开放前关闭，按 §3 修。

## 1. 评审重点逐条结论（6 项）

| # | 评审重点 | 结论 | 证据 |
|---|---|---|---|
| 1 | `todo_write` 的 `permission:'auto'`/`mutating:false`/只读白名单 | **通过** | `plan.js:95-97` `permission:'auto'`、`risk:'read'`、`mutating:false`；`executeTodoWrite`（`plan.js:67-69`）只回显 `args.items`/`explanation`，无文件/进程/网络操作；`permissions.js:14,25` 分类表一致；`permissions.js:35` `READONLY_ALLOWED_TOOLS` 加入 `todo_write` 合理——readonly 档白名单语义（`permissions.js:38-40`）下它是唯一无副作用的非读取工具，且 `loop.js` 的 readonly 前置拒绝（`loop.js:1137-1145` 区域）对 `todo_write` 放行只影响展示。不进入 `FULL_AUTO_BUILTIN_TOOLS`（`permissions.js:36`） |
| 2 | 1–12 项 / ≤200 字 / ≤1 个 `in_progress` 校验 | **通过** | `plan.js:8-12` 常量；`plan.js:28-29` 数量 1–12；`plan.js:35-39` trim 后非空 + `charLength > 200` 拒绝；`plan.js:40-46` status 三值 + id ≤40 + 重复 id 拒绝（`plan.js:45`）；`plan.js:49` `inProgress > 1` 拒绝；`plan.js:50-54` explanation ≤500；`plan.js:23-24` 非对象/非数组直接 `invalid_arguments` 不抛异常。`registry.js:66` 未知键忽略，`registry.js:102` 注册为内置；schema（`plan.js:80-91`）与 arch §3.1 一致 |
| 3 | todo 是否真的不进控制流；`agent-todo`/`todo-updated` 只增不改 | **通过（1 条低风险备注）** | 仅成功时发事件/记录：`loop.js:798-815`（`result.ok === true && Array.isArray(result.items)`），items 二次限长（id 40/text 200/status 三值，`loop.js:799-803`）、explanation 500（`loop.js:804-805`）；`session.js:21` `RECORD_TYPES` 加 `todo-updated`，`session.js:97-112` `boundTodoSummary` ≤2KB 二次归一，`session.js:299-301` 取最后一条、`session.js:365` 进摘要；`agent.js:1099-1106` 渲染层再归一，`agent.js:1808` 摘要再裁剪；`agentUi.js:1102-1140` 全 `textContent`（`agentUi.js:104-108`），>8 项默认折叠；`agentUi.js:1628,2200` 不画普通工具卡；外部路径无 todo（`git grep todo_write src/js/main/agent/external` = 0）。不弹审批：`todo_write` 不在 `permission:'ask'` 集合，`approvalToolNames`（`loop.js:634-637`）只含 ask 工具，故其 schema 也不加 `purpose`。**备注**：`runToolCalls++`（`loop.js:1073`）对 `todo_write` 同样计数，计入 `MAX_TOOL_CALLS_PER_RUN=200`（`loop.js:24`）；属资源预算而非步骤/失败计数，见建议 G4 |
| 4 | 审批打磨：purpose 剥离、commandActions 纯展示、feedback ≤500、决定集合、权限提示 | **通过（1 条应修：feedback 未去控制字符）** | `takeToolPurpose`（`loop.js:66-73`）只取 string、去控制字符、≤120；调用点 `loop.js:1050-1052` 在 `registry.validate`（`loop.js:1060`）**之前**，只对 `source==='builtin'` 剥离，MCP 保留自身 `purpose` 参数；`purpose` 仅进展示字段 `reason`（`loop.js:1080,1173`），不进 `args`/`prepared`。`createCommandActions`（`shell.js:397-419`）纯正则分类、`slice(0,8)`，`commandActionsFor` 捕获异常返回 `[]`（`loop.js:75-82`），不参与 `permissions.checkPermission`。`approvals.js:8` `VALID_DECISIONS` 仍 `['allow_once','deny']`；`approvals.js:56-59` feedback 仅 `deny` 接受、string、trim、≤500，超限返回 `invalid_feedback` 且不消耗审批（校验在 `pending.delete` 之前）；`loop.js:1246-1248` 拼进 `permission_denied` 文案；`approvalBridge.js:133-140` 回写记录时同样只认 `deny` 的 feedback。权限差异提示 `agentUi.js:3483-3486`（externalNote）与 `index.html:647,655` 文案纯展示，不参与决定。**问题见 M3-S1** |
| 5 | 审批事件字段清洗/限长（reason/commandActions/feedbackPreview） | **部分通过 → M3-S1** | 外部：`approvalBridge.js:24-31` `cleanText` + `MAX_COMMAND=4000`/`MAX_PATH=1000`/`MAX_ID=200`/`MAX_REASON=300`，`normalizeCommandActions`（`:34-45`）逐项裁剪，`buildCommandView`/`buildFileChangeView`（`:154-212`）全部走 `cleanText`；`eventMap.js:22-25` `clip` + 常量（`:13-19`）。内置：`purpose` 已去控制字符；`agentUi.js:3395-3397` 渲染层对 `approval.reason` 再 `slice(0,300)`；`commandActions` 渲染层 `slice(0,20)`（`agentUi.js:3548-3555`）。**未做**：`approvals.js:58` feedback 未去控制字符/换行，`approvals.js:98` `feedbackPreview` 直接截 200 后下发；`eventMap.js:149` 外部 `commandActions` 原样进 `args`（最多 50 项、单项不限长） |
| 6 | 历史「收起全部」作用域 | **通过** | `agentUi.js:1025-1028`：`details.closest('.agent-timeline, .message-scroll')`；live 路径 `details` 在 `.agent-timeline` 内，历史路径 `appendHistoryTimeline` 把 `details` append 到本消息的 `.message-scroll`（`agentUi.js:2103-2105,2150,2210`），而 `.message-scroll` 是每条消息各自的容器（`chat.js:780` 在消息 wrapper 内）。因此 `closest` 命中的是本消息容器，只收起本消息内的 `details.agent-process`/`agent-tool-card`/`agent-todo-panel`，不会跨消息。回退到 `document` 仅在 `details` 脱离 DOM 时发生，此时无可收起节点，无实际影响 |

## 2. 阻断

**无。**

## 3. 应修（2 项，低危，均不改变执行结果）

### M3-S1 `deny` feedback 未剥离控制字符/换行，`feedbackPreview` 原样下发

- **证据**：`approvals.js:57-59` 只做 `typeof === 'string'`、`trim()`、`length > 500` 校验，未像 M3 其它字段那样去控制字符（对比 `approvalBridge.js:30-31`、`loop.js:72` 均替换 `[\u0000-\u001f\u007f\u2028\u2029]`）。`approvals.js:98` `feedbackPreview` 直接 `slice(0,200)`；`agent.js:1043` 渲染层再 `slice(0,200)` 后存 `call.feedbackPreview`；`loop.js:1246` 原文拼进 `permission_denied` 错误文案，经 `agentUi.js` `errorDisplay` → `textContent` 显示，并作为工具结果回喂模型。
- **影响**：无 XSS（全链路 `textContent`，无 `innerHTML`）、无越权；但用户可在「拒绝并说明」里粘贴含换行/控制字符的文本，使错误提示显示错行或被截断，也可能带入双向控制符（U+202A–U+202E、U+2066–U+2069）改变显示顺序。属于 M3 新增字段清洗的不一致，不是权限漏洞。
- **修复**：`approvals.js:58` 在 `trim()` 前统一 `payload.feedback.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ')`（保留 `\n` 可选，若保留则渲染层按 `white-space: pre-wrap` 约束）；`approvals.js:98` 用同一清洗后的文本做 `feedbackPreview`；补单测：含 `\u0000`/`\u202e`/多行的 feedback 不进入 `feedbackPreview` 原样字节，且 `permission_denied.message` 不含控制字符。

### M3-S2 外部引擎审批「预期影响」在工作区外路径上仍写「工作区文件/工作区内」

- **证据**：`approvalBridge.js:209` 无论 `location.outside` 与否都拼 `'将修改工作区文件「' + (target.relativePath || absolutePath) + '」'`，而 `relativePath` 在工作区外已按要求留空（`:189-196`），实际展示的是绝对路径却仍称「工作区文件」。渲染层同族：`agentUi.js:3365-3373` 对 `risk==='write'` 一律输出「将在工作区内新建文件「…」」/「将覆盖文件…」/「将修改工作区内的文件「…」」，`relativeDisplay` 取 `relativePath || absolutePath`（`agentUi.js:3362`），即使 `pathOutsideWorkspace` 为 true（`agentUi.js:3398`）也不改口；字段区虽已正确显示「工作区外路径」（`agentUi.js:3522-3526`）。
- **影响**：M2-S1 只修了字段标签（路径字段、cwd 字段），没修 `impact` 句子。外部引擎在 `standard` 开放后发来 `item/fileChange/requestApproval` 指向工作区外路径时，卡片首屏的「预期影响」会写「将在工作区内新建/修改文件」，与下方「工作区外路径」矛盾，可能诱导用户把工作区外写入当成工作区内修改。仅展示文案错误，不改变 `decline`/`allow_once` 的判定，当前 `readonly` 下该类审批全部自动 decline（`approvalBridge.js:260-263`），不可达。
- **修复**：`approvalBridge.js:209` 在 `location.outside` 时改为 `'将修改工作区外的文件「' + absolutePath + '」'`；`agentUi.js:3365-3373` 的 write 分支按 `pathOutsideWorkspace` 切换到「工作区外文件」措辞（或直接对 `outsideWorkspace` 视图统一用绝对路径 + 警示前缀）。补一条单测：外部 `fileChange` 工作区外路径的 `impact` 含「工作区外」且不含「工作区内」。与 M2-S1 同属「不得把工作区外说成工作区内」的关闭条件。

## 4. 建议（5 项，不阻断）

- **G1 `pendingCount` 无上限（M2 G2 遗留）**：`approvalBridge.js:92,111` 只自增、无 cap；`readonly` 下自动 decline 到不了，`standard` 开放后恶意/失控外部引擎可连续发 `item/commandExecution/requestApproval` 灌满 `broker.pending` 与弹窗队列。建议每 run 上限（如 16），超出回 `-32603` + notice。`getPendingCount`（`:276`）当前无调用方，M2-S2 修复后 `cancelRunApprovals` 经 promise reject 走 `:145-151` 分支递减，不会泄漏计数。
- **G2 `eventMap` 的 `callId` 未限长/未白名单（M2 G3 遗留）**：`eventMap.js:169,196,218,230,240,321` `callId: String(item.id || '')` 直接作为渲染层 `agent.toolCalls[data.callId]` 与 `agent.toolOrder` 的键（`agent.js:1009-1010,1057,1062`）。`item.id='__proto__'` 会污染该对象键（非全局原型），超长 id 放大事件体积。建议 `callId` 只接受 `[A-Za-z0-9_-]{1,64}`，否则本地生成（与 `approvalBridge.makeCallId` 的 id 语义区分）。
- **G3 `eventMap` 外部 `commandActions` 未归一（M2 G5 遗留）**：`eventMap.js:149` `args.commandActions = item.commandActions.slice(0, 50)` 逐项不限长、不去控制字符；审批卡走的是 `approvalBridge.normalizeCommandActions`（`:34-45`，已裁剪），但工具卡的 `args` 会进 `agent-tool-call` 事件与 `tool-call` 记录（`eventMap.js:166-182,287`）。建议复用同一归一函数并 `clip` 单项 ≤300。
- **G4 `todo_write` 计入 `runToolCalls`**：`loop.js:1073` 对每次工具调用统一计数，`todo_write` 也占 200 次预算。设计只要求不改步骤数/权限/失败计数，计入预算可接受；如希望模型频繁刷新 todo 不挤压真实工具预算，可在 `loop.js:1066` 前对 `todo_write` 单独豁免（需保留防死循环上限，建议单 run ≤50 次）。
- **G5 外部审批 `impact` 提到「沙箱策略见当前权限档」易被误读**：`approvalBridge.js:175` 的「外部引擎沙箱策略见当前权限档」与 `agentUi.js:3483` 的 externalNote（「其沙箱策略与自带 Agent 不同…不保证读取范围」）口径不一致，且 chat-in-one 并不控制 Codex 的沙箱；建议统一为「外部引擎的沙箱由其自身配置决定，chat-in-one 只控制是否允许本次调用」。

## 5. 复核方法、测试与 M1/M2 边界回归

- **静态核对（HEAD `9ffc75d`，行号以当前文件为准）**：逐项读 `plan.js`、`permissions.js:1-75`、`registry.js:52-102`、`loop.js:36-83,634-637,798-815,1046-1086,1212-1260,1290-1320`、`session.js:16-21,97-112,294-301,358-366`、`approvals.js` 全文、`approvalBridge.js` 全文、`eventMap.js` 相关段、`run.js:400-410,540-615`、`ipc.js:418-436`、`agent.js:1000-1110,1710-1815`、`agentUi.js:1000-1035,1100-1160,1600-1635,2100-2215,3280-3610`、`shell.js:397-421`、`index.html:647,655`。
- **M2 遗留修复逐项**：
  - M2-S1 成立：`approvalBridge.js:154-212` 全字段 `cleanText`/限长；`workspaceRelative`（`:58-62`）对工作区外返回 `{relative:'', outside:true}`，`buildCommandView`（`:161-168`）`cwdRelative` 留空 + `outsideWorkspace:true`；`buildFileChangeView`（`:189-196`）`relativePath` 不再回填绝对路径；`eventMap.js:86-104,153-164` 同步；渲染层 `agentUi.js:3294-3302,3398,3522-3526,3538-3544` 显示「工作区外路径」/「工作区外：…」。单测 `test/unit/agent-v2.2-m2-fixes.test.js` 覆盖。
  - M2-S2 成立：`run.js:601-608` `finally` 无条件（且仅 `requestId` 为非空 string 时）`cancelRunApprovals(requestId)`；`:552,558,590` 旧调用点也加了守卫。
  - M2-S3 成立：`ipc.js:421-431` `send-message-stream` 入口拒绝缺失/非 string/空的 `requestId` 并回 `stream-error`；`approvals.js:69-78` `cancelRun` 对非 string/空 `return 0`；`test/unit/agent-external-ipc.test.js:667`。
  - M2-S4 成立：`run.js:404` `isRunActive: () => !endEmitted && !controller.signal.aborted && !!run`；`approvalBridge.js:80-82,253-259` 不活跃时 `decline` + `external_approval_inactive` notice，不 `broker.open`。
  - M2-S5 成立：`eventMap.js:20` `KNOWN_TOOL_ITEM_TYPES` 白名单；`eventMap.js:409-418` `item/completed` 对 `userMessage`/`reasoning` 直接 `return true`，未注册且非白名单类型只 `noteUnknownItemType` 并返回；`eventMap.js:269-278` `registerItem` 与 `:380-386` `item/started` 同口径。
- **M1/M2 边界回归**：`git grep -nE 'acceptForSession|acceptWithExecpolicyAmendment|applyNetworkPolicyAmendment' HEAD -- src` = **0 条**；`backendRegistry.js:34` 仍 `permissionModes: Object.freeze(['readonly'])`；`export.js:56` `schemaVersion: 2` 不变；`approvalBridge.js:16-21` 不支持方法集合与 `-32601` fail-closed（`:267-271`）未变；`approvalBridge.js:133-144` 决策映射仍显式白名单 fail-closed；`run.js` 的 R1–R13 修复未动（M3 未改 `run.js` 的并发/降档/脱敏逻辑，仅 `cancelRunApprovals` 守卫）。
- **动态**：`npx jest --runInBand --ci` → **40 suites / 549 tests passed**（含 M3 后 `48122ec` 沙箱测试；M3 提交自身记录为 39/505）；`npm run test:external` → **13/13 passed**（含 `m3:approval-card-polish-and-feedback`）。
- **未执行**：真实 Codex `standard` 审批冒烟仍缺（`readonly` 未开放，与 M2 结论一致）；未做独立渗透测试。
- **工作区未提交改动备注**：`eventMap.js` 的 `parseUnifiedDiff` 重写（raw patch 兼容）与 `item/completed` 的 `terminalResultEmitted` 去重、`shell.js` 的 `2>&1` 处理均属展示/解析改进，未见新增权限或注入面；`parseUnifiedDiff` 仍受 `DIFF_MAX_LINES=200`/`DIFF_MAX_CHARS=16KB` 约束（`eventMap.js:15-16`），`terminalResultEmitted` 只去重重复的终态结果、不改变 `callId` 键控或审批路径。建议随该批修复一并回归 `agent-external-eventmap` 单测。

## 6. 关闭条件（发布前）

1. M3-S1：`approvals.js` 的 feedback 与 `feedbackPreview` 统一去控制字符/双向控制符，补单测。
2. M3-S2：外部 `fileChange` 与渲染层 write 分支的 `impact` 按 `outsideWorkspace` 改口，补单测（外部 `standard` 开放前必须完成）。
3. G1–G3 至少登记为 `standard` 开放前的 checklist（pending 上限、callId 白名单、commandActions 归一）。
4. 上述修复后复跑 `npm test -- --ci --runInBand` 与 `npm run test:external`。
