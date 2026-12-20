# chat-in-one v2.4 C 阶段（嵌套 UI 卡片 · 发布门槛）实施记录

- 日期：2026-12-20
- 基线：HEAD `52a5024`（B 阶段已提交；v2.3.0 已发布）
- 依据：`docs/ui-v2.4-spec.md`（§1 卡片 DOM、§2 状态矩阵与状态行、§3 记录查看器与历史还原、§4 审批归属、§5 设置页、§6 CSS、§7 无障碍）、`docs/agent-v2.4-arch.md` §7.4/§8/§9 C 行、`docs/agent-v2.4-prd.md` AC-12..AC-16、`docs/agent-v2.4-b-notes.md` §5 遗留
- 约束：只做 C（不做 D 的 `budget.js` / token 预算池 / 用量汇总 / 重启对账）；不改 `package.json` version；不 git commit；不动 `release-notes-v1.2.5.md`

## 1. 改动文件

新增：
- `test/unit/agent-subagent-ui.test.js` — C 渲染器单测（23 项：卡片 DOM/9 态/权限徽标/实时更新/终态/历史还原/收起全部/子记录加载/事件状态机/状态行/summary 4KB/设置页/记录查看器）
- `test/electron/agent-subagent.cjs` — `npm run test:subagent` E2E（6 项）
- `docs/agent-v2.4-c-notes.md`（本文）

修改：
- `src/js/main/agent/loop.js` — `agent-run-start` 在开关打开时带 `subagents:{maxConcurrent,maxDepth}`（关闭时与 v2.3.0 逐字节一致）；`shared.rootRequestId`
- `src/js/main/agent/subagents/runtime.js` — 新增 `agent-subagent-update`（节流 ≥200ms：step/maxSteps/phase/lastToolTitle/usage/durationMs/status）；`agent-subagent-end` 增 `output`（≤2000 字预览，`outputPreview` 仍 ≤200）；嵌套子委派事件转发到根 requestId
- `src/js/agent.js` — `createRequestState` 增 `subagents/subagentMaxConcurrent`；`handleEvent` 处理 `agent-subagent-start/update/end` 与 `agent-limit{scope:'subagent'}`；`statusText` 子 Agent 状态行；`buildSummary` 输出 `message.agent.subagents`；新增 `boundSubagentSummary`（≤4KB）
- `src/js/agentUi.js` — `AGENT_SUBAGENT_STATUS_META`/`AGENT_SUBAGENT_STOP_REASON_LABELS`；`normalizeSubagentStatus`、`createSubagentCard`、`updateSubagentCard`、`buildSubagentAriaLabel`、`openSubagentRecord`、`syncSubagentCards`；`updateSteps` 渲染子卡片与 stats 后缀；`appendHistoryTimeline` 历史还原（todo → 子卡片 → 步骤）；「收起全部」覆盖 `details.agent-subagent-card`；`renderAgentStatus` 状态行；`buildRunRecordData`/`buildRunRecordView` 子 Agent 区块与子 run 身份概览；`createRunRecordElement` 支持 `scope`/`subagentId`；`openRecoveryRunRecord` 只匹配父级记录
- `src/js/settings.js` — `normalizeSubagentSettingsUi`/`syncSubagentSettingsUi`/`bindSubagentSettingsUi`；`openSettings` 回填；`handleSettingsSave` 校验并写入 `agent.subagents`（5 字段）
- `index.html` — `#tab-general` 新增「子智能体」设置块（5 字段 + hint + token 说明）；`#tab-external` 新增外部引擎不提供子 Agent 的说明
- `src/assets/css/agent.css` — 末尾 v2.4 C 样式区块（子卡片/权限徽标/状态色/子记录区块/设置页开关，全部走既有 token）
- `test/unit/agent-subagent-loop.test.js` — 追加 2 项 C 用例（run-start 投影与 update/end 字段 + 节流；子/孙事件隔离与根 request 转发）
- `package.json` — 仅新增 `test:subagent` / `pretest:subagent` 脚本（version 未改）

## 2. 实现摘要

### 2.1 三个事件
- `agent-subagent-start`（B 已有，C 确认字段齐全）：`subagentId/parentRunId/rootRunId/runId/name/depth/task(≤500)/permissionMode/parentPermissionMode/permissionTightened/maxSteps/workspace`。
- `agent-subagent-update`（新增）：子 run 每步开始/工具调用/审批请求/审批解决/步骤结束时由 `runtime.js` 包装子 emitter 触发，字段 `subagentId,parentRunId,rootRunId,name,depth,status,step,maxSteps,phase,lastToolTitle,usage,durationMs`；节流 ≥200ms（尾沿 timer 合并）；终态前停止，保证不会在 `agent-subagent-end` 之后到达。
- `agent-subagent-end`：B 字段 + `output`（≤2000 字，`outputPreview` 仍 ≤200 字）；`diagnostic` 脱敏 ≤500。
- 全部走父 emitter 的 `agent-event`；子 run 的文本/步骤/工具卡/todo 不进父时间线（loopback 测试断言父 `stream-chunk` 不含子文本）。嵌套委派（maxDepth 2）的孙级 `agent-subagent-*` 事件经子 reply 转发，`requestId` 用根请求 id。

### 2.2 时间线子卡片（agentUi.js）
- `details.agent-subagent-card[data-subagent-id][data-subagent-name][data-status][data-stop-reason][data-depth][data-child-run-id][data-permission-mode][data-permission-tightened][data-history]`，类名按 UI 规格 §1.3（`head/kind/name/depth/task/status/duration/tokens/body/task-text/permission/tightened/workspace/tighten-note/result/output/output-note/diagnostic/actions/open-record/record-host`）。
- 位置：`.agent-process-body` 直接子元素，与 `.agent-step` 同级；按启动到达顺序 append；todo 面板始终首位（`syncTodoPanel` 用 `insertBefore(firstChild)`）；无子 Agent 不渲染空卡片；不嵌套 todo/工具卡。
- 9 态 `data-status`：`pending/running/awaiting_approval/completed/error/cancelled/interrupted/max_steps/budget_exceeded`；`failed` 为 `error` 别名；未知状态落 `error` 并保留 `data-raw-status`。
- 权限徽标：`readonly`「只读」/`standard`「标准」+「已收紧」；`full-auto` 脏数据按 `standard` 展示并保留 `data-raw-permission`（fail-closed）；父全自动收紧显示 `.agent-subagent-tighten-note`「父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）」。
- 实时更新：状态徽标、步数、最近工具、耗时、token；`summary` 的 `aria-label` 仅在状态/步数变化时更新；不重置用户展开状态。
- 展开：「查看完整记录」→ `.agent-subagent-record-host` 内 `createRunRecordElement(childRunId, {scope:'subagent'})` 并 `ensureRunRecordLoaded`（走现有 `get-agent-run`，无需新 IPC）；无 `childRunId` 按钮禁用并提示「子运行记录不可用」。
- 历史卡片：`data-history="true"`，无 `agent-spin`、无进度行。

### 2.3 父状态行
- `Agent.statusText()` 与 `AgentUi.renderAgentStatus()` 同优先级：父暂停 → 父工具等待审批 → 子 Agent `awaiting_approval`（`等待审批（子 Agent「name」）`，多个追加「等 N 个」）→ 子 `running/pending`（`正在等待子 Agent（r/max 运行中）`，`max` 取 `agent-run-start.subagents.maxConcurrent`，缺失退化为 `（r 运行中）`）→ 既有逻辑。
- 外部引擎不注入子 Agent，状态行不受影响。

### 2.4 摘要落盘
- `Agent.createRequestState()` 增 `subagents: []`、`subagentMaxConcurrent: null`；`handleEvent` 对三个事件按 `subagentId` upsert（保持首次到达顺序，缺 id 忽略，重复 start 不新建，未知 id 的 update 忽略）；`agent-limit{scope:'subagent'}` 写子项 `limitKind`。
- `buildSummary()` 输出 `message.agent.subagents`（`boundSubagentSummary` ≤4KB，字段 `subagentId,name,depth,status,task,durationMs,usage,outputPreview,truncated` + 紧凑的 `runId/stopReason/diagnostic/permissionMode/permissionTightened/parentPermissionMode`）；无子 Agent 时不输出该字段（旧消息/回滚行为不变）。
- 重载后 `appendHistoryTimeline` 从 `agent.subagents` 还原卡片。

### 2.5 run 记录查看器
- `buildRunRecordData` 消费 `subagent-start`/`subagent-end` 记录产出 `subagents[]`。
- 父记录概览新增 `data-field="subagents"`：`子 Agent：N 个（K 完成 / M 停止）`（仅存在时）；步骤区后新增 `.agent-run-record-subagents` 区块，每项含名称（第 N 层）、状态徽标、耗时、token、「查看子 run 记录」按钮（内嵌子 run 记录，无 `childRunId` 禁用）。
- 子 run 自己的记录概览追加 `子 Agent：<name>（第 N 层）`、`父 run：<id>`、`根 run：<id>`（仅与父不同时）。
- `openRecoveryRunRecord` 只匹配父级记录（排除 `data-scope="subagent"`）；默认运行列表不变（`list-agent-runs` 默认不列子 run）。

### 2.6 设置页
- `index.html` 新增 `#agent-subagents-enabled`、`#agent-subagents-max-concurrent`（1–4）、`#agent-subagents-max-depth`（1–2）、`#agent-subagents-max-steps`（1–50）、`#agent-subagents-tool-budget`（1–200），hint 与 token 预算说明「父剩余 50%」。
- `settings.js`：`openSettings` 回填（缺失走默认）；关闭时 4 个数字输入 `disabled`（值保留），开启恢复；`handleSettingsSave` 校验（非法值 `showNotification` 并中止保存），写入 `agent.subagents`（字段名沿用 A 阶段白名单 `enabled/maxConcurrent/maxDepth/subagentMaxSteps/subagentToolCallBudget`）。
- `ipc.js` 白名单与 clamp 已在 A 阶段完成，本轮未改字段名。
- 外部引擎页新增一句：「外部引擎使用自身的 multi-agent 能力，本客户端不为其注入子 Agent，也不显示子 Agent 卡片。」

### 2.7 CSS 与安全
- 新样式并入 `src/assets/css/agent.css` 末尾，全部走既有 `--agent-*` / `--bg-surface-elevated` / `--border-subtle` / `--radius-sm` / `--agent-focus-ring` token，深浅主题自动跟随；`[hidden]` 统一 `display:none !important`。
- 不可信文本（名称/task/outputPreview/diagnostic）全走 `textContent`/`agentUiEl`，无 `innerHTML`；长度按规格截断（name 80、task 500、output 2000、diagnostic 500、outputPreview 200、summary 200）。
- 审批决定词表未改（仍 `allow_once`/`deny`）；`#agent-approval-modal` 外壳未改。

## 3. AC-12..AC-16 逐条对应

| AC | 状态 | 对应实现/测试 |
|---|---|---|
| AC-12 子卡片与实时更新 | 完成 | `createSubagentCard`/`updateSubagentCard`/`syncSubagentCards`；`runtime.js` 节流 `agent-subagent-update`；UI 单测（DOM 字段、9 态、实时更新、按启动顺序）；E2E `delegate:card-complete-and-history-restore` 断言实时卡片与终态卡片字段 |
| AC-13 历史还原 | 完成 | `agent.subagents` 摘要 + `appendHistoryTimeline` 卡片（`data-history="true"`、无 spin/进度行、先截断 outputPreview）；UI 单测 history 用例；E2E 重载后断言 `data-history="true"`、`open=false`、无 `.agent-spin` |
| AC-14 子等待审批状态行 | 完成 | `Agent.statusText` 与 `renderAgentStatus` 的 `等待审批（子 Agent「name」）`；UI 单测 statusText 与 renderAgentStatus 用例 |
| AC-15 父状态行运行中数量 / 收起全部 / 无空卡片 / 子 todo 不进父时间线 | 完成 | `正在等待子 Agent（r/max 运行中）`（`run-start.subagents.maxConcurrent`）；「收起全部」选择器含 `details.agent-subagent-card`；无子 Agent 不渲染；UI 单测 4 项 + E2E `no-delegation:no-empty-card` |
| AC-16 查看完整记录 / 默认列表不列子 run | 完成 | 卡片「查看完整记录」→ 子 run 记录（`get-agent-run(childRunId)`）；父记录查看器子 Agent 区块；`openRecoveryRunRecord` 排除子记录；UI 单测 `openSubagentRecord` 与记录查看器 3 项；默认列表行为 A 阶段已有（`includeSubagents` 默认 false） |
| AC-4/AC-23 开关关闭与旧数据兼容 | 完成 | 关闭时 `agent-run-start` 无 `subagents` 投影、无委派工具、无子卡片；旧消息无 `agent.subagents` 不渲染不报错（UI 单测覆盖）；`schemaVersion` 未变 |

## 4. 测试

新增/扩展：
- `test/unit/agent-subagent-ui.test.js`：**23 项**（卡片 DOM、9 态、权限徽标/收紧、实时更新、终态/诊断/记录按钮、sync 顺序、无嵌套 todo/工具卡、历史还原与顺序、无子 Agent、收起全部、openSubagentRecord、三事件状态机、end-without-start/limitKind、statusText、summary ≤4KB、boundSubagentSummary 4KB、设置页 3 项、记录查看器 3 项、renderAgentStatus 1 项）
- `test/unit/agent-subagent-loop.test.js`：+2 项（C 事件字段/节流/关闭时无投影；子/孙事件隔离与根 request 转发），共 10 项
- `test/electron/agent-subagent.cjs`：**6 项**（delegate 卡片+落盘+历史还原、子写审批来源行与摘要前缀、full-auto 收紧卡片、无委派无空卡片、设置页字段、no-leaks）

结果（测试前清 `$env:ELECTRON_RUN_AS_NODE=$null`）：
- `npx jest --ci --runInBand`：**65 套件 / 910 项全部通过**（C 前基线 64 套件 / 885 项；新增 1 套件 23 项 + loop 2 项）
- `npm run test:subagent`：passed **6**（新增脚本）
- `npm run test:electron`：passed **73**
- `npm run test:agent`：main **48** + crash **1** + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：passed **27**
- `npm run test:external`：passed **13**

过程中修复的问题：
1. `Agent.statusText` 的子 Agent 状态行优先级低于「正在执行工具」→ 调整为子 Agent 分支优先于工具运行分支（与 `renderAgentStatus` 一致，符合规格 §2.4）。
2. `updateSubagentCard` 把 `pending` 也视为实时态导致进度行显示；改为仅 `running/awaiting_approval`。
3. `showResult` 原包含 `error/max_steps/budget_exceeded`，但规格只有 `completed` 显示结果摘要（其余显示诊断）；已收窄为 `completed`。
4. E2E 首次失败点：启动审批卡工具名期望「编辑文件」但 `write_file` 实际是「写入文件」；`data-history` 在消息保存后变成历史卡片；full-auto 授权必须在 run 启动前授予。均为测试夹具修正。

## 5. 遗留项（D 阶段）

- **预算与观测（D）**：`budget.js` 父子共享 token 预算池（父剩余 50%）、`budget_exceeded` 终止、`agent-limit{scope:'subagent'}` 由预算触发、子工具调用上限 `subagentToolCallBudget` 强制扣减、并发/单根上限可配。
- **用量汇总（D）**：父 `stream-end.usageTotal` 含子 run 用量且不重复计入；子卡片 token 汇总（当前来自子 run `usageTotal` 经 `agent-subagent-end/update` 展示）。
- **重启对账（D）**：父子都 running → 都标 `interrupted`；`continueFromRunId` 传子 runId 返回 `subagent_not_continuable`。
- **子 run 内 todo**：子 run 的 `todo-updated` 记录目前不在子记录查看器显示（规格 §8.2-6 已注明不做）。
- 子卡片 `agent-subagent-update` 的节流事件未写 run JSONL（仅事件；进度不进记录）。
- 未做 `docs/test-change-log-v2.md` 同步（留给统一收尾）。
