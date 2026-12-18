# chat-in-one v2.2 M3 独立验收报告（todo 只读清单 + 审批交互打磨 + M2 遗留修复）

- 验收日期：2026-12-19（00:17–01:05）
- 验收对象：HEAD `8a778c2 feat(v2.2): M3 todo read-only list and approval polish; close M2 review items`（工单指定）；验收期间 00:52 并行提交 `48122ec feat(v2.2): sandbox minimal hardening, standard smoke report, release drafts`（W109），最终复跑与结论基于 `48122ec`（见 §10）
- 依据：`docs/agent-v2.2-prd.md` §6.5–6.6（AC-20..AC-25）、§6.1–6.3（M1/M2 AC 不回归）、§3.5；`docs/agent-v2.2-arch.md` §3、§4、§10 M3 检查点；`docs/agent-v2.2-m3-notes.md`、`docs/agent-v2.2-m2-notes.md` §6；`docs/reviews/security-review-v2.2-m2.md` §3；`docs/agent-v2.2-m2-acceptance-report.md` §7；`docs/agent-v2.2-standard-smoke-report.md`
- 约束：只新增测试与文档，未改 `src/`、未改既有测试、未 git commit
- 本轮新增：`test/unit/agent-v2.2-m3-acceptance.test.js`（32 项，独立验收套件）

## 1. 结论

**通过（M3 可交付；无阻断、无应修缺陷；1 条低优先缺陷 D5）。**

- AC-20..AC-25 四态：**通过 5 条（AC-20/22/23/24/25）、部分通过 1 条（AC-21，D5）、未通过 0、未验证 0**。
- M2 安全评审应修 **M2-S1..S5 全部关闭**；M2 验收低优先 **D1..D4 全部关闭**。
- M1/M2 AC 未回归（AC-1..AC-16 原结论保持；AC-15 的 D3/D4、AC-16 的 D1/D2 已修，AC-16 可由「部分通过」上调为「通过」，本次不重出 M2 报告）。
- standard 档仍未开放（`permissionModes:['readonly']`），`docs/agent-v2.2-standard-smoke-report.md` 记录真实 Codex 在用户 `[windows] sandbox=elevated` 配置下普通写命令不弹审批、联网不触发审批 → **符合 PRD §2.3「未过门槛只开放只读」**。
- 复跑（清 `ELECTRON_RUN_AS_NODE`）：`npm test` **40 套件 / 549 项**（含本轮独立验收 32 项；客户端自报 39/517），01:08:18–01:08:44 终快照（独立验收测试最终版）；`test:external` 13、`test:electron` 60、`test:agent` 48+3、`test:stress` 7+1、`test:agent-only` 27，01:02:21–01:03:49 快照，**全部 exit 0**。

## 2. 复跑结果

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm test -- --ci --runInBand` | **40 套件 / 549 项通过**（24.1s，01:08:44 终快照） | 客户端基线 39/517 + 本轮独立验收 `agent-v2.2-m3-acceptance.test.js` 32 项 |
| `npm run test:external` | **13 项通过** | 含 M2 三场景 + `m3:approval-card-polish-and-feedback` |
| `npm run test:electron` | **60 项通过**（上报口径） | 渲染冒烟无回归 |
| `npm run test:agent` | **main 48 + crash 1 + verify 3** | `passed:true`，`notImplemented:false` |
| `npm run test:stress` | **7 + 1 通过** | 长文本 7 项 + agent-stress 1 项 |
| `npm run test:agent-only` | **27 项通过** | 无回归 |

- 更早快照：00:18–00:19 在 `8a778c2` 上 `npm test` 39/505、`test:external` 13，其余五项同数字，全部 exit 0（与客户端自报一致）。
- 00:50–00:52 在 `48122ec` 上 `npm test` 39/517（+12 项 W109 沙箱测试），全部 exit 0。

## 3. AC-20..AC-25 逐条四态

| AC | 结论 | 证据 |
|---|---|---|
| **AC-20** 写文件审批卡同时展示：白话摘要、为什么需要这一步（模型提供或标注推断）、影响说明、diff 预览、「每次都会单独询问」、第 N 次确认计数 | **通过** | 独立验收 `agent-v2.2-m3-acceptance.test.js`「AC-20: write approval card shows summary, reason, impact, diff preview, per-request note and confirm sequence」：`createApprovalItem` 渲染「将修改 a.txt 1 处（+1 −1 行）」「为什么需要这一步：修复拼写」「预期影响：」「每次都会单独询问」「不会记住为会话或永久授权」「本次任务第 2 次确认」、diff 预览块非空。推断标记：`collectApprovalView` 无 reason 时输出「…（根据工具与目标推断）」（单测 + 渲染）。模型 purpose：`loop.__test.takeToolPurpose` 剥离并限 120 字，仅 builtin ask 工具（write_file/edit_file/run_command）注入 schema（`loop.js:42-79,620`，独立测试断言 read_file/grep/todo_write 无 purpose）；`agent-loop.test.js` 3 项 M3 用例覆盖 purpose→reason、commandActions。卡片固定文案 `agentUi.js:3606`、`index.html:655`。 |
| **AC-21** 长命令或含重定向命令卡片显示动作摘要；无法识别不显示；完整命令可见可滚动 | **部分通过** | 通过部分：`createCommandActions`（`shell.js:397-419`）识别 test/build/read/search/list/network/write；`npm test`→运行测试、`cat README.md > out.txt`→写入文件+读取文件、`cat a.txt \| tee b.txt`→写入文件、未知命令→`[]`；审批卡 `data-field="commandActions"` 仅在非空时渲染，完整命令在 `data-field="command"` 的 `<pre>`（CSS `max-height:220px; overflow:auto`）。E2E `m3:approval-card-polish-and-feedback` 断言外部审批卡有 commandActions 与动作摘要文本。**缺陷 D5**：`shell.js:407` 对命令段内含 `2>&1` 时整体抑制重定向识别，`echo hi > out.txt 2>&1` → `[]`（应为「写入文件」）；`npm test > log.txt 2>&1` 只剩「运行测试」丢「写入文件」。独立验收用例「AC-21 (defect probe)」固化现状。 |
| **AC-22** 拒绝并说明原因：模型后续工具错误含理由、run 记录含反馈、决定类型仍为拒绝 | **通过** | `approvals.js:56-60` feedback 仅 deny 时接受、trim、≤500，超限/非字符串返回 `invalid_feedback` 且不消耗审批（独立测试）；`loop.js` 把反馈写入 `permission_denied` 错误文案「用户说明：…」、`approval-decision` 记录 `feedback`；`agent-approval-resolved.feedbackPreview`（≤200）→ 渲染层 `call.feedbackPreview`；`VALID_DECISIONS` 仍只有 `allow_once`/`deny`（独立测试 + `agent-todo.test.js`）。独立验收「AC-22: feedback is in the tool error…」还断言第二次模型请求的 `tool` 消息内容包含「路径不对，换一个」，文件未写入。UI：`<textarea data-field="feedback" maxlength=500>`，`submitApproval` 仅 deny 随 IPC 传 feedback，失败文案「提交失败不代表已拒绝：操作尚未执行，可重试或停止运行」（独立 VM 测试 + `agent-todo.test.js`）。外部审批 feedback 记录到 `approval-decision`（`approvalBridge.js:135-140`），回写 Codex 仍 `accept/decline/cancel`。 |
| **AC-23** 外部引擎审批卡显示引擎徽标与「沙箱策略与自带 Agent 不同」差异提示；内置不显示 | **通过** | `agentUi.js:3480-3485`：`view.isExternal` 时渲染 `data-field="engineBadge"`（Codex）与 `data-field="externalNote"`（「外部引擎（Codex）审批：仅本次有效；其沙箱策略与自带 Agent 不同，部分操作可能不弹卡；不保证读取范围。」）；内置卡片不渲染。独立验收「AC-23」VM 测试；E2E `m3:approval-card-polish-and-feedback` 断言 `hasExternalNote=true`。 |
| **AC-24** 模型长任务调用 `todo_write`（3–8 条）：时间线显示并实时更新、完成项划线；重载后最终清单可还原；>8 条默认折叠；13 条或 2 个 in_progress 被校验拒绝并返回明确错误 | **通过** | 校验：`plan.js:23-65` 1–12 项、text≤200、id≤40、status 三值、≤1 个 in_progress、重复 id 拒绝、explanation≤500；非法返回 `{ok:false,error:{code:'invalid_arguments'}}` 不抛异常（独立测试覆盖 13 条/空/超长/双 in_progress/重复 id/坏 status/非对象）。事件与记录：`loop.js:798-817` 成功时发 `agent-todo` 全量快照 + 追加 `todo-updated`（`session.js:19` RECORD_TYPES）；`buildRunSummary` 保留最后一条（`session.js:299,365`）→ `agent.todos`；`agent.js:1099-1110` 写 `agent.todos`，`buildSummary` 带 `todos`（`agent.js:1716,1723`，≤2KB）。渲染：`createTodoPanel`（pending ○/in_progress ◐/completed ✓+`<s>` 划线；>8 默认折叠「共 N 项，展开」；explanation）；`syncTodoPanel` 实时替换/移除；`appendHistoryTimeline` 读 `agent.todos` 还原（无步骤也渲染过程块）；`todo_write` 不画普通工具卡（`updateToolCard` 跳过 + 两处循环跳过）。独立验收：实时插入/更新/移除、历史还原、折叠文案、划线、无空清单；run JSONL→`buildRunSummary`→`buildRecoveredMessage` 还原最终清单；loop 集成（2 次 todo_write 发 2 个 `agent-todo`、2 条 `todo-updated`、摘要为最终快照）；非法 13 条被拒且不发 `agent-todo`、run 继续完成。 |
| **AC-25** todo 存在时不阻塞执行、不触发审批、不改变步骤上限与权限行为；外部 run 不出现 todo 清单；无 todo 的 run 不显示空清单 | **通过** | `todo_write` `permission:'auto'`、`mutating:false`、`risk:'read'`、`READONLY_ALLOWED_TOOLS` 含 `todo_write`（`permissions.js`）；loop 中 `todo_write` 走常规 tool-call/tool-start/tool-result，无 `agent-approval-request`、无 broker pending（独立测试）；只读档下 `todo_write` 仍 `ok` 并更新清单，同轮 `write_file` 被 `permission_mode_denied` 拒绝（独立测试）；非法 todo 被拒后 run 仍以 `completed` 结束。外部：`src/js/main/agent/external/*.js` 全目录无 `todo_write`/`agent-todo` 引用（独立测试）；外部历史 `backend:'codex-cli'` 渲染无 todo 面板、状态行「Codex · 已完成」、无「步骤 N/20」（独立测试）。无 todo 的 run 摘要无 `todos` 字段、历史不渲染空面板（独立测试）。 |

## 4. 核实要点（工单第 4 条）

1. **todo_write 校验（1–12 / ≤200 / 1 个 in_progress）**：见 AC-24；`plan.js` 严格校验，非法不落盘、不发事件；成功返回 `{ok:true,items}`，id 缺省 `t1..tN`。
2. **agent-todo 事件与 todo-updated 记录**：每次成功发一次全量快照 `{step, items, explanation?}`，并写 `todo-updated` 记录；`RECORD_TYPES` 已加该类型；`buildRunSummary` 只保留最后一条；`buildRecoveredMessage` 带 `agent.todos`。
3. **历史还原**：消息摘要 `message.agent.todos`（≤2KB，`boundTodoSummary` 裁剪）→ `appendHistoryTimeline` 渲染同一面板；无步骤仅有 todo 时也渲染过程块；外部历史无 todo。独立 VM 测试 + run JSONL 还原测试。
4. **todo 不进控制流**：不触发审批（auto）、不改变权限（只读档允许）、不阻塞（同轮后续工具与下一轮模型请求正常）；步骤/工具调用仍走常规通道（计数含 1 次，与 arch §3.3 一致）；`AGENT_GUIDANCE` 第 8 条明示「不是审批或控制流」（`context.js:30-31`）。
5. **审批 reason**：模型 `purpose` 字段仅注入 builtin `permission:'ask'` 工具（write_file/edit_file/run_command），在 `registry.validate` 前剥离并 trim/限 120 字；`agent-tool-call` 与 `agent-approval-request` 均带 `reason`（模型值或 `purposeFor + '（根据工具与目标推断）'`）；渲染为「为什么需要这一步：…」（`agentUi.js:3504-3509`）。
6. **commandActions**：`createCommandActions` 纯展示分类（test/build/read/search/list/network/write，最多 8 项，识别不了返回 `[]`）；写入 `agent-tool-call`/`agent-approval-request`/`tool-call` 记录；卡片渲染「动作摘要：…」小标签；不参与权限判定（`loop.js` 仅在展示字段使用）。
7. **deny feedback**：≤500、仅 deny、超限/非字符串 `invalid_feedback` 且审批仍 pending；进 `permission_denied` 文案、`approval-decision.feedback`、`agent-approval-resolved.feedbackPreview`（≤200）与渲染层 `call.feedbackPreview`；决定类型仍 `allow_once`/`deny`。
8. **每次询问文案**：卡片 consent note「此操作每次都会单独询问；不会记住为会话或永久授权。…」（`agentUi.js:3606`）；`index.html:655` footer footnote 同句；`#agent-approval-desc` 改「允许前不会产生任何改动。」
9. **权限差异提示**：外部卡片 `engineBadge` + `externalNote`；内置无（AC-23）。
10. **失败重试说明**：`submitApproval` 失败文案区分 stale（已失效移除）与暂时失败（「提交失败不代表已拒绝：操作尚未执行，可重试或停止运行」并恢复按钮）；`loop.js:1307` 同一工具同一错误码连续失败 ≥2 发 `retry_after_failure` notice「上一次操作被拒绝，Agent 正在换方案（第 N 次尝试）」并写 notice 记录（独立测试：两次拒绝 write_file → 第 2 次出现「第 2 次尝试」，文件均未写入）。
11. **历史「收起全部」**：`appendHistoryTimeline` 复用 `createProcessShell()`（含 `agent-process-collapse-all`），作用范围 `closest('.agent-timeline, .message-scroll')`，同时收起 `details.agent-todo-panel` 并 `rememberProcessOpen(runId,false)`；历史过程块默认折叠、失败工具卡自动展开（独立 VM 测试：`ok` 卡 `open=false`、`error` 卡 `open=true`）。

## 5. M2 应修 M2-S1..S5 与低优先 D1..D4 关闭核对

| 项 | 结论 | 证据 |
|---|---|---|
| M2-S1 审批字段清洗/限长 + 工作区外显式标注 | **已关闭** | `approvalBridge.js:26-28,154-215`：command≤4000、path≤1000、id/reason 等 cleanText+上限；`workspaceRelative` 工作区外返回 `outsideWorkspace:true` 且 `cwdRelative=''`/`relativePath=''`；`eventMap.commandTarget`/`fileChangeTarget` 同步；`agentUi.collectApprovalView` 输出 `cwdOutside`/`pathOutsideWorkspace`，卡片显示「工作区外：…」「工作区外路径」+ 提示（独立测试 + `agent-v2.2-m2-fixes.test.js` 4 项 + `agent-todo.test.js`）。 |
| M2-S2 所有终态取消挂起审批 | **已关闭** | `run.js:601-608` `finally` 无条件（`requestId` 非空 string 守卫）`cancelRunApprovals(requestId)`；completed/interrupted/failed/exit/timeout/catch 全覆盖；`agent-external-ipc.test.js`「M2-S2: a terminal run cancels its pending approval」使用 `approval-orphan` 夹具断言 `listPending` 归零、之后 resolve 为 `stale`（全量运行通过）。独立测试静态核对 finally 与各调用点守卫。 |
| M2-S3 空 requestId 不再全局取消 | **已关闭** | `ipc.js:418-431` `send-message-stream` 入口校验非空 string，否则 `stream-error{code:'invalid_request'}`；`approvals.cancelRun` 对非字符串/空直接 `return 0`；`run.js` 所有调用点加守卫；`agent-external-ipc.test.js`「M2-S3」+ 独立测试（`cancelRun(undefined/' '/123)` no-op，按 requestId 只取消自身）。 |
| M2-S4 审批桥 run 活跃校验 | **已关闭** | `approvalBridge.js:82,256-260` `isRunActive`，不活跃时 command/fileChange 回 `{decision:'decline'}` + `external_approval_inactive` notice、不开 broker；`run.js:404` 传 `!endEmitted && !aborted && !!run`；独立测试（inactive → decline/无卡/无 pending；active → 正常弹卡并 accept）。 |
| M2-S5 / D1 item/completed 类型门控 | **已关闭** | `eventMap.js:20,262-288,388-424`：仅白名单工具类型（commandExecution/fileChange/mcpToolCall/webSearch/dynamicToolCall）注册与发 `agent-tool-result`；`reasoning`/`userMessage`/未知类型只 notice（每类型一次）且 `toolCallCount` 不增；`dynamicToolCall` 独立命名 `codex:dynamicToolCall`。独立测试（reasoning/userMessage/mysteryThing → 0 个 tool-result、toolCallCount=0、有 `external_unknown_item`）。 |
| D2 未知 notification 发 notice | **已关闭** | `run.js:440-445` 按 method 去重发 `external_unknown_event`；夹具 `unknown-notification` + `agent-external-ipc.test.js`「D2」通过。独立测试静态核对 + eventMap 返回 false 落空路径。 |
| D3 usage baseline 用 thread 绝对累计 | **已关闭** | `eventMap.js:442-447` 记 `usageAbsolute`；`run.js:120` 优先 `usageAbsolute` 再退 `usageTotal`；`run-end` 写 `usageAbsolute`（`run.js:629`、`session.js:674`）；独立测试（total 140/50/190、baseline 100/40/140 → 差分 40/10/50 且 usageAbsolute 为绝对值；`findPreviousUsageBaseline` 优先绝对值）。 |
| D4 无 usage 显示「—」+ 外部终态状态行 | **已关闭** | `chat.js:829-830` 始终 push `${tokens} tokens`；`agentUi.applyProcessState(shell,state,external)` 外部显示「Codex · 已完成/已停止/失败/已中断」（`agentUi.js:1039-1049`）；独立测试断言 4 种状态标签与内置标签不变。 |

## 6. M1/M2 AC 未回归（AC-1..AC-16）与 standard 档

- 全量复跑：40 套件/549 项（含 M1 独立验收 13 项、M2 修复套件 12 项、M3 套件 32 项）、`test:external` 13 项（M1 6 场景 + M2 3 场景 + M3 1 场景 + 停止/回退/full-auto/no-leaks）、`test:electron` 60、`test:agent` 48+3、`test:stress` 7+1、`test:agent-only` 27，**全部通过**。
- 抽查无回归：AC-8 cwd 断言、AC-9 只读自动拒绝、AC-11 full-auto 降级、AC-2/3/4/5 渲染层切换、AC-26 导出/导入（`agent-v2.2-m1-acceptance.test.js` 13 项全过）；AC-12 工具卡、AC-13 fileChange 视图、AC-14 并发、AC-15 usage 差分（`agent-external-eventmap.test.js` 13 项、`agent-external-approval.test.js` 10 项全过）。
- 状态变化（记录，不重出 M2 报告）：AC-16 的 D1/D2 已关闭，原「部分通过」可上调为「通过」；AC-15 的 D3/D4 已关闭，状态行/用量缺口消除，仍保留「无 Electron E2E」覆盖缺口；AC-13/14 的覆盖缺口（fileChange E2E、并发计数 UI 断言）仍在。
- **standard 档**：`backendRegistry.js:34` 仍 `permissionModes: Object.freeze(['readonly'])`；`docs/agent-v2.2-standard-smoke-report.md` §0/§3 记录真实 Codex（用户 `[windows] sandbox=elevated`）普通写命令不弹审批、联网不触发审批、fileChange 裸补丁 diff 统计为 0、拒绝时同 callId 重复 `agent-tool-result` 两缺陷 → 未达 PRD §2.3 门槛，**保持只读符合要求**。
- 外部引擎本轮新增的 2 个真实冒烟缺陷（diff 统计 0、拒绝重复 tool-result）仍存在于 `eventMap.js`（`parseUnifiedDiff` 只统计 `+`/`-` 前缀；同 callId 重复 `item/completed` 未去重）——**不是 M3 范围**，但 standard 开放前需修，见 §7 观察项。

## 7. 未修复缺陷与观察项

- **D5【低】动作摘要分类器对 `2>&1` 过度抑制**：`src/js/main/agent/tools/shell.js:407` `if ((/(?:^|[^0-9])>>?\s*\S/.test(part) && !/2>&1/.test(part)) || /\btee\b/i.test(part)) add('write', '写入文件');`。复现：`createCommandActions('echo hi > out.txt 2>&1')` → `[]`；`createCommandActions('npm test > log.txt 2>&1')` → `[{type:'test'}]`（丢「写入文件」）。应为：仅忽略 `2>&1` 本身，不抑制同一命令段里的 `>`/`>>` 重定向。影响：AC-21 部分通过；纯展示，不涉权限/执行。独立验收用例「AC-21 (defect probe)」固化。
- **观察 O1（低）**：`docs/agent-v2.2-m3-notes.md` §4 记「`agent-v2.2-m2-fixes.test.js` 10 项」，实际文件 12 项（`agent-todo.test.js` 25 项与 notes 一致；`39 套件/505 项` 与 `8a778c2` 实跑一致）。仅文档数字小差异。
- **观察 O2（低，M2 遗留）**：外部取消时状态行显示「Codex · 已停止」（`AGENT_RUN_META.cancelled`），PRD AC-15 字面为「已完成/已中断/失败」；「已中断」用于 `interrupted`。语义可接受，M2 已记录，本次不改判。
- **观察 O3（中，M2 遗留，standard 开放前必修）**：真实 Codex 冒烟报告（`docs/agent-v2.2-standard-smoke-report.md` §2.1/§2.2）发现的 `eventMap` 两缺陷仍在：① `parseUnifiedDiff` 对 Codex 裸补丁文本统计 `+0 −0`（`eventMap.js:51-69`）；② 同 callId 重复 `item/completed` 发两条 `agent-tool-result`/`tool-result`（`eventMap.js:388-424`，复现：declined 两次 → 2 条结果）。当前 standard 未开放，不阻断 M3 与 readonly 发布。
- **观察 O4（低）**：M2 阶段 `docs/test-change-log-v2.md` 未追加 M2 节，本轮在 §17 一并补登 M2/M3 测试变更。

## 8. 覆盖缺口（非缺陷，建议后续）

- **todo 无 Electron 级 E2E**：`agent-todo` 的实时渲染/历史还原由独立验收 VM + 真实 loop/RunStore 覆盖，但没有走真实 preload/IPC 的隐藏窗口场景；真实模型调用 `todo_write` 未验证（模型自愿行为）。
- **内置审批卡的 reason/commandActions/deny feedback 无 Electron E2E**：E2E `m3:approval-card-polish-and-feedback` 只覆盖外部审批卡；内置路径由 loop 单测 + VM 渲染测试覆盖。
- **历史「收起全部」与失败项自动展开无 Electron E2E**：仅 VM 测试。
- **`todo_write` 与 MCP 工具同名/额外参数边界**：`purpose` 剥离只对 builtin；MCP 工具自带 `purpose` 参数保留，未做交互测试。
- **并发多个内置审批的第 N 次确认序号**：`nextApprovalSequence` 按 requestId 递增，未测并发弹窗计数 UI。
- **external 历史 `interrupted` 状态行**：`appendHistoryTimeline` 对 `interrupted` 显示「Codex · 已中断」有代码路径，但无外部 interrupted 历史夹具。
- **沙箱最小加固（`48122ec`）**：`riskTags` 启发式标签与 `sandboxMode:'none'` 字段不在 M3 工单范围，本轮只做回归（`npm test` 517 项通过），未单独验收。

## 9. 结论与建议

- M3 验收**通过**：todo 只读清单（校验、事件、记录、实时渲染、历史还原、折叠、纯展示）与审批打磨（reason、commandActions、deny feedback、每次询问文案、外部权限差异、失败重试说明、历史收起全部）均落地并有可复核证据；M2-S1..S5 与 D1..D4 全部关闭；M1/M2 无回归。
- 唯一未修缺陷 D5（低优先、纯展示）建议在 v2.2.0 发布前顺手修（一行正则范围调整），不阻断 M3 验收。
- standard 档继续保持只读，符合 PRD §2.3；开放前需处理观察 O3 两缺陷并重跑真实冒烟。
- 本轮未改 `src/`、未改既有测试、未 commit；新增仅 `test/unit/agent-v2.2-m3-acceptance.test.js` 与本报告，测试台账见 `docs/test-change-log-v2.md` §17。

## 10. 验收期间并行改动说明

- 00:17 验收开始时 HEAD=`8a778c2`（工单指定），工作区仅有 `release-notes-v1.2.5.md` 未跟踪文件。
- 00:32 客户端并行改动 src（W109 沙箱最小加固）：`shell.js` `classifyCommandRisk`/`COMMAND_RISK_RULES`、`agentUi.js` 审批卡 `riskTags`/`timeout` 字段、`loop.js`/`session.js` 写 `sandboxMode:'none'`/`enforcement:'none'`、`context.js` 第 9 条 guidance、对应测试 +12。
- 00:52 上述改动提交为 `48122ec`（含 standard 冒烟报告与发布草稿）。本轮在 `48122ec` 上重跑全部六条命令并复核 M3 相关行为（517+32=549 项全过），**M3 各 AC 结论不受影响**；该提交不在 M3 工单范围，未做独立验收。
