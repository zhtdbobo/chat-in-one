# chat-in-one v2.2 M3 实现记录（todo 只读清单 + 审批交互打磨 + M2 遗留修复）

- 日期：2026-12-19
- 基线：HEAD `dae1a81`（M2 独立验收通过）
- 范围：M2 安全评审 M2-S1..S5 + 验收低优先 D1..D4 修复；M3 `todo_write` 只读清单；审批交互打磨（reason / commandActions / deny feedback / 每次确认文案 / 权限差异 / 失败重试 / 历史「收起全部」）
- 约束：未改 `package.json` version（2.1.1），未 git commit；测试前清 `ELECTRON_RUN_AS_NODE`。

## 1. M2 遗留修复（详见 `docs/agent-v2.2-m2-notes.md` §6）

- **M2-S1** 审批卡字段清洗/限长 + 工作区外显式标注：`approvalBridge.buildCommandView`/`buildFileChangeView` 对 `itemId/command/cwd/threadId/turnId/reason` 统一 `cleanText` + 上限（command 4000、path 1000、id 200）；`cwdRelative` 不再 `|| '.'`，工作区外留空 + `outsideWorkspace:true`；fileChange `relativePath` 不再回填绝对路径；`eventMap.commandTarget`/`fileChangeTarget` 同步。`agentUi.collectApprovalView` 输出 `cwdOutside`/`pathOutsideWorkspace`，卡片显示「工作区外：…」/「工作区外路径」。
- **M2-S2** 所有终态统一取消挂起审批：`run.js` 的 `finally` 无条件（且仅 `requestId` 为非空 string 时）`cancelRunApprovals(requestId)`；新增 `approval-orphan` 夹具场景与单测（`listPending` 归零、之后 resolve 为 `stale`）。
- **M2-S3** 空 `requestId` 不再全局取消：`ipc.js send-message-stream` 入口校验非空 string；`approvals.cancelRun` 对空/非 string 直接 `return 0`；`run.js` 所有调用点加守卫。
- **M2-S4** 审批桥 run 活跃校验：新增 `isRunActive` 选项（`!endEmitted && !aborted && !!run`）；不活跃时 command/fileChange 审批回 `{decision:'decline'}` + `external_approval_inactive` notice，不开 broker。
- **M2-S5 / D1** `item/completed` 按类型门控：只有白名单工具类型（commandExecution/fileChange/mcpToolCall/webSearch/dynamicToolCall）注册并发 `agent-tool-result`；`userMessage`/`reasoning`/未知类型只发一次 `external_unknown_item` notice；未知 item 不再 `toolCallCount += 1`；`dynamicToolCall` 独立命名 `codex:dynamicToolCall`。
- **D2** 未知 notification 发 `external_unknown_event` notice（按 method 去重，`run.js onNotification`）；夹具新增 `unknown-notification` 场景。
- **D3** usage baseline：`eventMap.state.usageAbsolute`（thread 绝对累计）→ `run-end.usageAbsolute`；`findPreviousUsageBaseline` 优先 `usageAbsolute`，`usageTotal`（差分）只作兜底。
- **D4** `chat.js` 无 usage 也渲染 `— tokens`；`agentUi.applyProcessState` 外部 run 状态行「Codex · 已完成/已中断/失败」。
- 顺带：G1 决策映射改显式白名单（未知值 fail-closed 为 cancelled）；`loop.js` 审批被拒/工具失败重试时发 `retry_after_failure` notice（PRD §3.5）。

## 2. M3 todo 只读清单

| 文件 | 改动 |
|---|---|
| `src/js/main/agent/tools/plan.js`（新增） | `createTodoWriteTool()`：schema 与架构 §3.1 一致（items 1–12、text ≤200、id ≤40、status 三值、explanation ≤500）；`prepareTodoWrite` 校验/归一化（id 缺省 `t1..t12`、最多 1 个 `in_progress`、重复 id 拒绝、trim 后非空），非法返回 `{ok:false,error:{code:'invalid_arguments'}}` 不抛异常；`permission:'auto'`、`mutating:false`、`risk:'read'` |
| `src/js/main/agent/tools/registry.js` | 注册 `todo_write`（内置） |
| `src/js/main/agent/permissions.js` | `BUILTIN_PERMISSIONS.todo_write='auto'`、`BUILTIN_RISKS.todo_write='read'`、`READONLY_ALLOWED_TOOLS` 加 `todo_write` |
| `src/js/main/agent/context.js` | `AGENT_GUIDANCE` 加一句「复杂任务可维护 3–8 条 todo 帮助用户了解进度；todo 只是进度展示，不是审批或控制流。」 |
| `src/js/main/agent/loop.js` | `todo_write` 成功（`ok:true` 且有 items）后发 `agent-todo {step, items, explanation?}` 全量快照 + `todo-updated` run 记录；仍走常规 tool-call/tool-result 通道，不改步骤数/权限/失败计数 |
| `src/js/main/agent/session.js` | `RECORD_TYPES` 加 `todo-updated`；`boundTodoSummary`（≤2KB）；`buildRunSummary` 保留最后一条 `todo-updated` → `agent.todos`；`tool-call` 记录保留 `commandActions` |
| `src/js/agent.js` | `createRequestState` 增 `todos:null`；`handleEvent('agent-todo')` 归一化并写 `agent.todos`；`buildSummary` 带 `todos`；`boundSummary` 增加 `boundTodoSummary`（≤2KB）；`agent-approval-request` 把 `reason`/`commandActions` 带到 call，`agent-approval-resolved` 带 `feedbackPreview` |
| `src/js/agentUi.js` | `createTodoPanel`（`details.agent-todo-panel`，`data-field="todoPanel"`；pending ○ / in_progress ◐ / completed ✓ + 删除线；>8 条默认折叠显示「共 N 项，展开」；explanation）；`syncTodoPanel` 活动时间线实时更新；`appendHistoryTimeline` 读 `agent.todos` 还原（有 todo 无步骤也渲染过程块）；`todo_write` 不画普通工具卡（`updateToolCard` 跳过 + 两处循环跳过）；「收起全部」同时收起 `details.agent-todo-panel` |
| `src/assets/css/agent.css` | todo 面板/审批新字段样式 |

外部引擎（codex-cli）不提供 `todo_write`；其 `turn/plan/updated` 仍只走 `external_plan` notice。

## 3. M3 审批交互打磨

| 项 | 改动 |
|---|---|
| 模型「为什么询问」 | `loop.js`：所有工具 schema 增加可选 `purpose` 字段（**仅对内置 `permission:'ask'` 工具添加**，避免 token 预算回归；MCP 工具保留自己的 `purpose` 参数）；`takeToolPurpose` 在 `registry.validate` 之前剥离并 trim/限 120 字（非 string 丢弃）；`agent-tool-call` 与 `agent-approval-request` 带 `reason` = 模型 purpose 或 `purposeFor + '（根据工具与目标推断）'` |
| 命令动作摘要 | `tools/shell.js` 新增 `createCommandActions(command)`（纯展示：test/build/read/search/list/network/write；识别不了返回 []）；`loop.js` 把结果写入 `agent-tool-call` 与 `agent-approval-request`；`agentUi` 工具卡 `agent-tool-command-actions` 与审批卡 `data-field="commandActions"` 小标签 |
| 拒绝附理由 | `approvals.js`：`resolve` 在 `decision==='deny'` 时接受 `feedback`（string、trim、≤500；超限/非 string → `{ok:false,code:'invalid_feedback'}` 且不消耗审批）；`open()` 返回 `getFeedback()`；`agent-approval-resolved` 带 `feedbackPreview`（≤200）；`VALID_DECISIONS` 仍只有 `allow_once`/`deny`。`loop.js`：`approval-decision` 记录带 `feedback`，`permission_denied` 文案附「用户说明：…」。`agentUi.createApprovalItem` 生成 `<details><textarea data-field="feedback" maxlength=500>`；`submitApproval(approvalId, decision, button, feedback)` 仅 deny 时随 IPC 传 `feedback` |
| 「每次都会单独询问」 | `createApprovalItem` consent note 改为「此操作每次都会单独询问；不会记住为会话或永久授权。此操作无法自动撤销。…」；`index.html` footer footnote 同句；`#agent-approval-desc` 改「允许前不会产生任何改动。」 |
| 权限差异提示 | 外部审批卡加 `data-field="engineBadge"`（Codex）与 `data-field="externalNote"`（「外部引擎（Codex）审批：仅本次有效；其沙箱策略与自带 Agent 不同，部分操作可能不弹卡；不保证读取范围。」）；内置不显示 |
| 失败重试说明 | `submitApproval` 失败（非 stale）文案：「提交失败不代表已拒绝：操作尚未执行，可重试或停止运行（…）。」并恢复按钮；stale 仍提示已失效并移除卡片 |
| 失败重试 notice | `loop.js`：同一工具同一错误码连续失败 ≥2 时发 `retry_after_failure` notice「上一次操作被拒绝/失败，Agent 正在换方案（第 N 次尝试）」 |
| 历史「收起全部」 | `appendHistoryTimeline` 复用 `createProcessShell()`（含 `agent-process-collapse-all`），作用范围 `closest('.agent-timeline, .message-scroll')`，`rememberProcessOpen(runId,false)` |
| 外部审批 feedback | `approvalBridge` 记录 `approval-decision.feedback`（若有）；回写 Codex 仍只有 `accept/decline/cancel` |

## 4. 测试结果（清 `ELECTRON_RUN_AS_NODE`）

- `npm test -- --ci --runInBand`：**39 套件 / 505 项**全过（M2 基线 37/462；+2 套件 `agent-v2.2-m2-fixes.test.js` 10 项、`agent-todo.test.js` 25 项；`agent-loop.test.js` +3；`agent-external-ipc.test.js` +3；`agent-loop.test.js` 工具列表断言加 `todo_write`）
- `npm run test:external`：**13 项**全过（+`m3:approval-card-polish-and-feedback`）
- `npm run test:electron`：passed 60
- `npm run test:agent`：main 48 + crash 1 + verify 3
- `npm run test:stress`：7 + 1
- `npm run test:agent-only`：27

## 5. 遗留 / 未做

- **standard 档仍未开放**（`permissionModes:['readonly']`），依据不变（`docs/agent-v2.2-m2-notes.md` §3）。
- 审批卡模型 `purpose` 只在带 `purpose` 字段的内置 ask 工具（write_file/edit_file/run_command）生效；MCP 工具不注入该字段（保留其原有 `purpose` 参数）。
- 「外部引擎 run 中不出现 todo 清单」天然成立：`todo_write` 只在 builtin 注册表，外部 run 不提供内置工具。
- `item/commandExecution/outputDelta` 流式聚合、permissions/requestUserInput 等 UI 透传、plan 面板仍为后置（同 M2 §5）。
- 历史「收起全部」仅覆盖历史消息内的 `.agent-timeline / .message-scroll` 范围，不做全局一键。
- 未追加 `docs/test-change-log-v2.md`（按 Work 单只写本 notes）。

## 6. M3 验收缺陷 D5 修复（W117，2026-12-19）

- **D5（低优先，已修）**：`createCommandActions` 对 `2>&1` 过度抑制。
  - 原因：`shell.js` 的写入重定向判断写成 `/(?:^|[^0-9])>>?\s*\S/.test(part) && !/2>&1/.test(part)`，整个命令段只要出现 `2>&1` 就把重定向判定压掉，`echo hi > out.txt 2>&1` 返回 `[]`、`npm test > log.txt 2>&1` 丢掉「写入文件」。
  - 修法：先剥离 fd 复制标记（`part.replace(/[0-9]*>&[0-9]+/g, ' ')`），再判断文件重定向；`tee` 判定不变。`2>&1` 单独出现（无文件重定向）仍不产生写入动作。
  - 测试：`test/unit/agent-todo.test.js` 新增「2>&1 does not suppress the write action; fd duplication alone is not a write」；`test/unit/agent-v2.2-m3-acceptance.test.js` 的 D5 缺陷探针改为修复后断言（`echo hi > out.txt 2>&1` → 写入文件；`npm test > log.txt 2>&1` → 写入文件+运行测试；`echo hi 2>&1` → `[]`）。

## 7. M3 安全评审应修项修复（W118，2026-12-19）

依据 `docs/reviews/security-review-v2.2-m3.md` §3（M3-S1、M3-S2，均低危、不改变执行结果）。

- **M3-S1（已修）**：`deny` feedback 未剥离控制字符/换行，`feedbackPreview` 原样下发。
  - 修法：`approvals.js` 新增 `sanitizeFeedback(value)`：去掉 C0 控制字符（`\u0000-\u001f`）、`\u007f`、`\u2028/\u2029` 与双向控制符（`\u202a-\u202e`、`\u2066-\u2069`），并把连续空白折叠为单个空格、`trim()`。`resolve()` 在 `trim` 前先用它清洗再判 `>500`；`_finish()` 的 `feedbackPreview` 也走同一清洗函数（≤200 截断）；导出 `sanitizeFeedback`。因此 `opened.getFeedback()`、`agent-approval-resolved.feedbackPreview`、`permission_denied.message` 里的「用户说明：…」与 run JSONL 的 `approval-decision.feedback` 都只含单行干净文本（纯控制字符的 feedback 清洗后为空，不再发 `feedbackPreview`）。
  - 测试：`test/unit/agent-v2.2-m2-fixes.test.js` 新增 3 项（`sanitizeFeedback` 去控制/双向/换行并折叠空白；`resolve` 存清洗后的 feedback 且 `feedbackPreview` 干净；纯控制字符 feedback → 空、无 `feedbackPreview`）。
- **M3-S2（已修）**：工作区外路径的 `impact` 仍写「工作区内/工作区文件」。
  - 修法：`approvalBridge.buildFileChangeView` 按 `location.outside` 把 `impact` 改为「将修改工作区外的文件「<绝对路径>」…」；`agentUi.collectApprovalView` 的 write 分支按 `pathOutsideWorkspace` 切换为「将在工作区外新建文件 / 将覆盖工作区外文件 / 将修改工作区外文件…」并使用绝对路径；工作区内路径的原有文案保持不变。字段区（「工作区外路径」）与 `cwdOutside`（「工作区外：…」）维持 M2-S1 的显示。
  - 测试：`test/unit/agent-v2.2-m2-fixes.test.js` 新增 1 项（外部 `fileChange` 工作区外路径 `impact` 含「工作区外」且不含「工作区内/工作区文件」，工作区内仍为「将修改工作区文件」）；`test/unit/agent-todo.test.js` 的 outside-workspace 用例补充 `impact` 断言（外部 `fileChange` 视图含「工作区外」不含「工作区内」；工作区内 `write_file` 仍含「工作区内」不含「工作区外」）。

测试结果（清 `ELECTRON_RUN_AS_NODE`）：`npm test -- --ci --runInBand` **40 套件 / 560 项**全过（基线 40/556，+4 项）。
