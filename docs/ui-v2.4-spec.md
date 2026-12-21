# chat-in-one v2.4 界面规格：子智能体（嵌套卡片 · 审批归属 · 运行记录 · 设置开关）

- 日期：2026-12-20 · 作者：UI 工程师 · 状态：v2.4 界面规格（只写 docs/，不改 src，不 git commit）
- 依据：`docs/agent-v2.4-prd.md`（23 条 AC、§2.3 C 阶段、§3 权限规则、§6 UI 入口清单、AC-12..AC-16）、`docs/agent-v2.3-subagent-arch.md` §7–§8（数据模型、事件与 UI）、`docs/ui-v2.2-spec.md`（结构参考）
- 基线：v2.3.0（HEAD `8ac968c` 的父提交 `a35a2b7` + PRD 提交）。行号按当前工作树核对：`src/js/agentUi.js` 4039 行 / `src/js/agent.js` 1869 行 / `index.html` 780 行 / `src/assets/css/agent.css` 1510 行 / `src/js/settings.js` 1271 行 / `src/js/main/ipc.js` 1520 行；实现后行号会漂移，一律以函数名为准。
- 范围：v2.4 阶段 C（发布门槛）与阶段 D 的界面部分；A/B 阶段无用户可见界面。

---

## 0. 口径与范围

### 0.1 本文覆盖的六块界面

1. **时间线嵌套子 Agent 卡片** — 父 run 过程块内、与步骤/工具卡同级的 `details.agent-subagent-card`：名称、任务摘要、状态徽标、耗时、token、步数；展开见完整任务、权限徽标（含「已收紧」）、结果摘要与「查看完整记录」。
2. **父/子归属区分** — 父步骤「第 N 步」与子卡片「子 Agent」在视觉、图标、文案上的区分；父状态行「正在等待子 Agent（1/2 运行中）」「等待审批（子 Agent「name」）」。
3. **审批卡归属** — 子 run 发起的写/命令/MCP 审批卡显示来源子 Agent 名称与层级；`subagent` 启动审批卡显示名称/任务摘要/请求档位/预计预算/工作区；与 v2.2/v2.3 的 reason / commandActions / riskTags / sandbox / externalNote 字段共存。
4. **run 记录查看器** — 子卡片内展开子 run 完整记录（`get-agent-run(childRunId)`）；父记录查看器列出子 Agent 摘要；默认运行列表不列子 run；历史消息重载后嵌套结构与结果还原。
5. **设置页开关** — `subagents.enabled`（默认关）、并发上限（1–4，默认 2）、单次任务累计子 Agent 上限（1–8，默认 4）、深度上限（1–2，默认 1）、子步数上限（12）、工具调用上限（60）、token 预算说明（父剩余 50%）。
6. **外部引擎说明** — 外部引擎不提供本客户端子 Agent，外部引擎页加一句说明。

### 0.2 明确不做（范围外）

- 用户手动创建子 Agent（PRD §9 Q2）、子卡片实时子输出流（只给摘要）、子 run 独立对话消息、子 run「继续执行」、子卡片内嵌子 run 的 todo/步骤/工具卡、跨对话子 Agent、外部引擎 multi-agent 映射。
- 不改现有审批决定词表（仍只有 `allow_once | deny`）、不改 `.agent-step` / `.agent-tool-card` / `.agent-process` / `#agent-approval-modal` 外壳结构；不新建样式文件，新样式并入 `src/assets/css/agent.css`。
- 不新增「运行记录」独立页面/侧栏；默认运行列表（`list-agent-runs` 默认 `includeSubagents:false`）保持不变，子 run 只从子卡片或父记录进入。

### 0.3 现有基线（v2.3.0）与缺口

| 现行事实 | 位置 |
|---|---|
| 时间线：`.agent-timeline` → `live` / `thinkingHost` / `notices` / `outputWrap(.agent-answer)` / `pauseHost`；`.agent-process` 插在 `outputWrap` 前；过程块 `details.agent-process` → `summary.agent-process-head`（caret / 「执行过程」/ stats / `.agent-process-permission` / `.agent-process-state` / 「收起全部」）→ `.agent-process-body`；「收起全部」选择器仅 `details.agent-process, details.agent-tool-card, details.agent-todo-panel` | `agentUi.js` `ensureActiveStructure()` L971、`ensureProcess()` L1083、`createProcessShell()` L1018（收起全部 L1034-1047） |
| 步骤：`div.agent-step[data-step]` → `.agent-step-head`（「第 N 步」+ meta）→ `.agent-step-text` → `.agent-step-cards`（工具卡） | `agentUi.js` `createStepShell()` L1105、`ensureStepNode()` L1178、`updateSteps()` L1609 |
| todo：`details.agent-todo-panel` 插在 `.agent-process-body` 首位（实时）或 append（历史）；无 `.agent-todo-host` | `agentUi.js` `createTodoPanel()` L1120、`syncTodoPanel()` L1160、`appendHistoryTimeline()` L2192-2195 |
| 历史：`appendHistoryTimeline(wrapper, agent)` 在答案后渲染过程块，条件 `visibleSteps.length \|\| hasTodos`（L2167） | `agentUi.js` L2122；入口 `chat.js` L799-800 |
| 运行记录查看器：`createRunRecordElement(runId)` → `details.agent-run-record` → `summary.agent-run-record-head` → `.agent-run-record-body`（loading / error / content）；首次展开 `ensureRunRecordLoaded()` 调 `window.api.getAgentRun({ runId })`，`buildRunRecordView(result)` 渲染概览/步骤/工具卡 | `agentUi.js` L2668 / L2695 / L2759 / L2802 / L2807 / L3056；IPC `get-agent-run` `ipc.js` L975 |
| 运行列表：`list-agent-runs` 仅按 `chatId/status/permissionMode` 过滤；恢复横幅 `collectRecoveryItem()` 从 `state.agentRunList` 取 | `ipc.js` L1152-1164；`agentUi.js` L2366-2545 |
| 审批：`agent-approval-request` → `Agent.handleEvent()` 按 `state.activeRequests[data.requestId]` 路由；`createApprovalItem()` 顺序：summary →（外部徽标/提示）→ seq → item-head →（purpose）→ reason → fields → preview → impact → consent-note → invalid/error → actions → feedback | `agent.js` `handleEvent()` L1018；`agentUi.js` `collectApprovalView()` L3275、`createApprovalItem()` L3505（fields L3550） |
| 状态行：`renderAgentStatus()` 拼 `步骤 N/M · phaseCore`（外部为引擎名）；`Agent.statusText()` 同口径 | `agentUi.js` L413-486；`agent.js` L933-958 |
| 设置页 Agent 区：`#agent-max-steps`（L530-531）、`#agent-llm-retry-max`（L535-536）在 `#tab-general`；保存 `handleSettingsSave()` L1209-1255；主进程白名单只放行 `maxSteps`/`llmRetryMax` | `index.html` L528-538；`settings.js` L449 / L1209；`ipc.js` L262-270 / L352-369 |
| 摘要：`createRequestState()` 无 `subagents`；`handleEvent()` `default: return`（未知事件忽略）；`buildSummary()`/`boundSummary()`（64KB）/`boundTodoSummary()`（≤2KB） | `agent.js` L913-923 / L1117-1118 / L1681 / L1753 / L1811 |
| **缺口**：全仓无 `agent-subagent-*` 事件、无 `subagent` 审批元数据、无 `message.agent.subagents`、无子卡片/子记录、无 `settings.agent.subagents`、`list-agent-runs` 无子 run 过滤 | 全文搜索确认 |

### 0.4 命名约定

- 新 class 一律 `agent-` 前缀 kebab-case，沿用 `agent-subagent-*` / `agent-approval-*` / `agent-run-record-*` 家族；不造新 id（唯一静态元素除外：设置页字段 id 见 §5）。
- 状态放 `data-*`：`data-status`、`data-stop-reason`、`data-subagent-id`、`data-subagent-name`、`data-depth`、`data-permission-mode`、`data-permission-tightened`、`data-history`。
- 不可信文本（子 Agent 名称、task、outputPreview、diagnostic）全走 `textContent` / `agentUiEl`，绝不 `innerHTML`；长度按 §2.5 上限截断。

---

## 1. 时间线：子 Agent 卡片

### 1.1 数据契约（UI 侧读取）

| 来源 | 形状 | 用途 |
|---|---|---|
| `agent-subagent-start` | `{ type, requestId, subagentId, parentRunId, rootRunId, name, depth, task(≤500), permissionMode, parentPermissionMode, permissionTightened, maxSteps, workspace }`（arch §8.1） | 建卡片、初始状态 `pending`→随即 `running` |
| `agent-subagent-update` | `{ subagentId, status('running'\|'awaiting_approval'\|'cancelled'), step, maxSteps, phase, lastToolTitle, usage, durationMs }`（节流 ≥200ms） | 就地更新状态/步数/最近工具/耗时/用量 |
| `agent-subagent-end` | `{ subagentId, stopReason, status, durationMs, usage, outputPreview(≤200), outputChars, truncated, diagnostic, errorCode? }` | 终态、结果摘要、诊断 |
| `agent-limit`（复用） | `{ kind:'budget_exceeded'\|'concurrency_limit'\|'depth_limit', scope:'subagent', subagentId? }` | 子卡片显示终止原因（映射见 §2.1） |
| `message.agent.subagents`（历史） | `[{ subagentId, name, depth, status, task, durationMs, usage:{total_tokens}, outputPreview, truncated }]`（arch §7.4，≤4KB；总摘要 ≤64KB） | 历史还原（`history:true`，无动画） |

- 转存：`Agent.createRequestState()` 新增 `subagents: []`；`handleEvent()` 新增三个 `case`（`agent-subagent-start/update/end`）维护 `agent.subagents` 数组（按 `subagentId` upsert，保持首次到达顺序）；`agent-limit{scope:'subagent'}` 写入对应子项的 `limitKind`。
- 渲染侧 `AgentUi.ensureActiveStructure()` 的 `ui` 增加 `subagentNodes: new Map()`、`subagentOrder: []`。
- `subagentId` 缺失或重复的脏事件：缺 id 忽略该事件；重复 id 只更新不新建。

### 1.2 插入位置与排列

- 子卡片是 `.agent-process-body` 的**直接子元素**，与 `.agent-step` 同级；**不**另建 host 容器，**不**放进 `.agent-step-cards`（避免被步骤折叠/被当成工具卡）。
- 实时：`agent-subagent-start` 到达时 `processBody.appendChild(card)`，即按启动到达顺序排列；`ensureStepNode()` 现有规则（插到第一个 `data-step` 更大的 `.agent-step` 之前，否则 append）保持不变 → 正常时序为 `step1 → 子卡片 → step2`，多个并行子 Agent 为连续多张卡片（**单列纵向排列，不做并排两列**：聊天列在 1280×800 下宽度约 760px，并排会挤压任务摘要与状态徽标；如未来要两列，另开规格）。
- 与 todo 共存：`.agent-todo-panel` 始终是 `.agent-process-body` 首位（`syncTodoPanel` 用 `insertBefore(firstChild)`），子卡片在其后，互不覆盖；**子 run 的 todo 不渲染到父时间线**（子 todo 只在子 run JSONL / 子记录里）。
- 历史：`appendHistoryTimeline()` 中过程块出现条件改为 `visibleSteps.length || hasTodos || hasSubagents`；body 内顺序固定为 **todo 面板（若有）→ 子卡片（按 `agent.subagents` 顺序）→ 步骤**；`history:true` 时不显示 `.agent-spin` 动画与 `.agent-subagent-progress` 实时行。
- 无子 Agent 的 run：不渲染任何 `.agent-subagent-card`，过程块/统计/状态行与 v2.3.0 完全一致（不出现空框、不出现「0 个子 Agent」）。

### 1.3 DOM 结构与类名

```html
<details class="agent-subagent-card" data-subagent-id="sa-1" data-subagent-name="reviewer"
         data-status="running" data-stop-reason="" data-depth="1" data-child-run-id="r-child-…"
         data-permission-mode="standard" data-permission-tightened="false" data-history="false">
  <summary class="agent-subagent-head" aria-label="子 Agent reviewer：运行中，第 3/12 步">
    <i class="ph ph-caret-right agent-subagent-caret" aria-hidden="true"></i>
    <i class="ph ph-users-three agent-subagent-icon" aria-hidden="true"></i>
    <span class="agent-subagent-kind">子 Agent</span>
    <span class="agent-subagent-name">reviewer</span>
    <span class="agent-subagent-depth" data-depth="1">第 1 层</span>
    <span class="agent-subagent-task">审查 src/js/agent.js 的错误处理</span>
    <span class="agent-subagent-status" data-status="running"><i class="ph ph-spinner agent-subagent-status-icon agent-spin" aria-hidden="true"></i><span class="agent-subagent-status-text">运行中</span></span>
    <span class="agent-subagent-duration">4.2s</span>
    <span class="agent-subagent-tokens">1,234 tokens</span>
  </summary>
  <div class="agent-subagent-body">
    <div class="agent-subagent-progress" hidden><span class="agent-subagent-step">第 3/12 步</span><span class="agent-subagent-last-tool">最近工具：read_file</span></div>
    <div class="agent-subagent-task-full"><div class="agent-subagent-section-title">任务</div><p class="agent-subagent-task-text">…完整 task（≤500 字）…</p></div>
    <div class="agent-subagent-badges"><span class="agent-subagent-permission" data-permission-mode="standard">标准</span><span class="agent-subagent-tightened" hidden>已收紧</span><span class="agent-subagent-workspace">工作区：默认工作区</span></div>
    <p class="agent-subagent-tighten-note" hidden>父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）</p>
    <div class="agent-subagent-result" hidden><div class="agent-subagent-section-title">结果摘要</div><p class="agent-subagent-output">…outputPreview（≤200 字）…</p><p class="agent-subagent-output-note" hidden>结果较长，仅显示前 N 字（共 M 字符）。完整内容见运行记录。</p></div>
    <p class="agent-subagent-diagnostic" hidden>…diagnostic（失败/终止原因，脱敏）…</p>
    <div class="agent-subagent-actions"><button type="button" class="btn btn-ghost btn-sm agent-subagent-open-record">查看完整记录</button></div>
    <div class="agent-subagent-record-host" hidden></div>
  </div>
</details>
```

- `.agent-subagent-kind` 固定文案「子 Agent」，与父步骤「第 N 步」区分；`.agent-subagent-icon` 用 `ph-users-three`（父步骤无图标）；`.agent-subagent-depth` 仅 `depth>0` 渲染「第 N 层」。
- `.agent-subagent-task` 单行省略，title 放完整摘要（≤500 字，先截 200 字）；完整任务在展开区 `.agent-subagent-task-text`（`white-space: pre-wrap; overflow-wrap: anywhere`）。
- 状态徽标 `.agent-subagent-status` 复用工具卡徽标形态（`--agent-*-border/-bg/-color`）；子卡片内**不嵌套**父层 todo、工具卡、步骤；子 run 明细只在「查看完整记录」里看（§3）。
- 父侧 `subagent` 工具卡保留在所属步骤的 `.agent-step-cards` 里（`.agent-tool-card[data-tool="subagent"]`，title「启动子 Agent」），不与子卡片合并；`todo_write` 的「不画工具卡」规则不套用到 `subagent`（它有审批与结果，必须可见）。

### 1.4 交互与状态流转

- 默认折叠（`details.open=false`）；用户手动展开/折叠后，后续 `agent-subagent-update/end` 只更新内容，**不重置 `open`**。
- 「收起全部」按钮选择器增加 `details.agent-subagent-card`，一并收起子卡片及其内嵌子记录；按钮 `title` 为「收起本消息内的全部步骤、工具卡片和子 Agent 卡片」。父过程块折叠时子卡片随父折叠（天然嵌套）。
- 运行中卡片实时更新：状态徽标、步数（`第 step/maxSteps 步`）、最近工具（`lastToolTitle`）、耗时（`formatDuration`，缺省「—」）、token（`usage.total_tokens`，缺失不显示）；历史卡片（`history:true`）无 `agent-spin`、无 `.agent-subagent-progress`，`data-history="true"`。
- 状态变化时更新 summary 的 `aria-label`（仅状态/步数变化，避免每 200ms 刷屏读屏）。

---

## 2. 状态矩阵与文案

### 2.1 子 Agent 卡片状态（`data-status`）

| `data-status` | 判据（事件/摘要） | 徽标文案 | 图标 | 展开区 | 历史还原 |
|---|---|---|---|---|---|
| `pending` | 仅收到 `agent-subagent-start`、尚未有 update | 等待启动 | `ph-clock` | 任务 + 权限徽标 + 「查看完整记录」 | 不出现（历史只存终态/运行态） |
| `running` | `update.status='running'` | 运行中 | `ph-spinner`（`.agent-spin`） | 进度行（步数/最近工具）+ 任务 + 权限 | 若重载时仍 running → 显示运行中（无动画） |
| `awaiting_approval` | `update.status='awaiting_approval'` | 等待审批 | `ph-hand` | 进度行 + 任务 + 权限；父状态行同步（§2.4） | 同上（无动画） |
| `completed` | `end.status='completed'`（`stopReason='completed'`） | 已完成 | `ph-check-circle` | 任务 + 权限 + 结果摘要 + 查看完整记录 | 是 |
| `error` | `end.status='error'` 或 `stopReason='error'` | 执行出错 | `ph-x-circle` | 任务 + 权限 + 诊断 `.agent-subagent-diagnostic` + 查看完整记录 | 是 |
| `cancelled` | `end.status='cancelled'`（用户停止/父取消/`interrupt_agent`） | 已停止 | `ph-stop-circle` | 任务 + 权限 + 诊断（若有） | 是 |
| `interrupted` | `end.status='interrupted'`（重启对账/父中断） | 已中断 | `ph-warning` | 任务 + 权限 + 诊断（若有） | 是 |
| `max_steps` | `stopReason='max_steps'`（`agent-limit{kind:'max_steps',scope:'subagent'}`） | 已达步数上限 | `ph-warning` | 诊断（「已达步数上限」） | 是 |
| `budget_exceeded` | `stopReason='budget_exceeded'`（`agent-limit{kind:'budget_exceeded',scope:'subagent'}`） | 超出预算 | `ph-warning` | 诊断（「超出预算」） | 是 |

- 归一化：`normalizeSubagentStatus(sub)` 先取 `sub.status`，再回退 `stopReason`；未知值落 `error` 并保留 `data-raw-status`；`failed` 视为 `error` 别名。
- `stopReason` 始终写入 `data-stop-reason`；`.agent-subagent-diagnostic` 文案 `停止原因：<中文>（<diagnostic>）`，`diagnostic` 为空只显示中文。
- 状态徽标颜色：`running` → info；`awaiting_approval`/`max_steps`/`budget_exceeded` → warn；`completed` → ok；`error` → error；`cancelled`/`interrupted`/`pending` → neutral（具体 `[data-status]` 映射见 §6 CSS）。

### 2.2 权限徽标与「已收紧」

| 字段 | 取值 | 显示 |
|---|---|---|
| `permissionMode` | `readonly` | `.agent-subagent-permission[data-permission-mode="readonly"]` 文案「只读」 |
| `permissionMode` | `standard` | 「标准」；`permissionTightened=true` 时追加 `.agent-subagent-tightened`「已收紧」 |
| `permissionMode` | 其他/缺失 | 不显示徽标（不猜） |
| `permissionTightened` + `parentPermissionMode='full-auto'` | — | 展开区 `.agent-subagent-tighten-note`：「父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）」；summary 的 `aria-label` 追加「已收紧」 |
| `workspace` | 对象/字符串 | `.agent-subagent-workspace`「工作区：<name>」；缺失不显示 |

- 子 Agent 永不为 `full-auto`（PRD §3）；若脏数据出现 `full-auto`，徽标仍按 `standard` 显示并在 `data-raw-permission` 保留原值（fail-closed 展示）。
- 权限徽标与父过程块 `.agent-process-permission` 不重复：子卡片只显示子 run 自己的档位。

### 2.3 父子归属与视觉区分

| 维度 | 父步骤 `.agent-step` | 子 Agent 卡片 `.agent-subagent-card` |
|---|---|---|
| 头部 | 「第 N 步」+ 耗时/token（`.agent-step-head`） | 「子 Agent」+ 名称 + 层级 + 任务摘要 + 状态徽标 + 耗时/token |
| 图标 | 无 | `ph-users-three`（`.agent-subagent-icon`） |
| 左边线/边框 | 2px 左边线（`--border-subtle`） | 左侧 3px 强调线（运行中 `--agent-info`、等待审批 `--agent-warn`、完成 `--agent-ok`、出错 `--agent-error`、其余 `--agent-neutral`）+ 1px 边框 |
| 背景 | 透明 | `var(--bg-surface-elevated)`（与工具卡同族但左边线更粗、圆角一致） |
| 展开内容 | 叙述文本 + 工具卡 | 完整任务 / 权限 / 结果摘要 / 查看完整记录；**无**工具卡、无 todo |
| 归属文案 | 工具卡 `data-tool` + `data-source` | `.agent-subagent-kind`「子 Agent」+ `.agent-subagent-name`；审批卡见 §4 |

- 父过程块 stats：`N 步 · M 次工具调用`，**有子 Agent 时**追加 ` · K 个子 Agent`（K=`agent.subagents.length`）；无子 Agent 时不追加（既有断言不受影响）。
- 子卡片内不出现「第 N 步」；父步骤内不出现子卡片。
- 子 Agent 名称按 `textContent` 渲染；同名按后端规则被拒绝（`duplicate_subagent_name`），UI 不做去重。

### 2.4 状态行（`renderAgentStatus()` / `Agent.statusText()`）

在现有 `phaseCore` 计算之后、`phaseText` 拼接之前插入子 Agent 分支，优先级从高到低：

1. 父已暂停 → 既有「任务已暂停，等待你的决定」。
2. 有父工具等待审批（现有 `awaiting.length`）→ 既有「等待确认：<工具>」。
3. 有子 Agent `awaiting_approval` → `等待审批（子 Agent「<name>」）`（多个取第一个，追加「等 N 个」）。
4. 有子 Agent `running`/`pending` → `正在等待子 Agent（<r>/<max> 运行中）`，`r` = 运行中（含等待审批）数量，`max` = 并发上限（取 `agent.subagentMaxConcurrent`，来自 `agent-run-start` 的可选 `subagents:{maxConcurrent,maxDepth}`；缺失时退化为 `正在等待子 Agent（<r> 个运行中）`）。
5. 否则走既有逻辑（工具执行/模型等待/步骤）。

- 最终 `phaseText`：内置仍为 `步骤 N/M · <phaseCore>`；外部引擎不受影响（不注入子 Agent）。
- `Agent.statusText()` 同步：在 `parts` 里用同一优先级拼 `正在等待子 Agent（…）` / `等待审批（子 Agent「…」）`，避免状态行与请求状态两处文案不一致。
- `.request-status-phase` 的 `aria-live="polite"` 已存在（`agentUi.js` L475），沿用；子状态变化频率受 `agent-subagent-update` 节流（≥200ms）约束，不再额外加 live region。

### 2.5 空态、上限与回滚

| 情形 | UI 表现 |
|---|---|
| 开关关闭（`subagents.enabled=false`） | 无委派工具、无 `agent-subagent-*` 事件、无任何子卡片/子记录/状态行分支，与 v2.3.0 逐项一致 |
| 开关打开但本次 run 未委派 | 无空卡片；stats 无「子 Agent」后缀；状态行走既有逻辑 |
| 子 Agent 启动审批被拒 | 不建子 run、无卡片；父时间线只有 `subagent` 工具卡（`denied`）；模型继续 |
| 超过并发/深度/单根上限 | 不建卡片；父 `subagent` 工具卡显示 `error`（`concurrency_limit`/`depth_limit`/`subagent_limit`），不另加 notice。单根累计上限可配（`maxSubagentsPerRun`，默认 4，范围 1–8） |
| 子 run 名称/任务超长 | 名称后端硬上限 24 字（`subagent` 工具参数校验），UI 再按 80 字截断 + CSS 单行省略号（正常数据不受影响）；摘要 ≤60 字 + `…`；完整 task ≤500 字（事件） |
| 结果摘要截断说明（L-02） | 按实际显示长度提示：`结果较长，仅显示前 <实际显示字数> 字（共 <outputChars> 字符）。完整内容见运行记录。`（`output` 事件上限 2000 字，故实际显示长度 ≤2000；`outputChars` 缺失时省略「（共 N 字符）」） |
| 旧消息无 `agent.subagents` / 外部引擎消息 | 不渲染子卡片、不报错（外部引擎不会产生子 Agent） |
| 回滚到 v2.3.0 | 旧渲染层 `default: return` 忽略未知事件；`message.agent.subagents` 未知字段被忽略；含子 Agent 的父消息按普通消息渲染，不崩溃 |
| 脏数据（缺 id/未知状态/空 task） | 缺 id 忽略；未知状态落 `error` 并保留 `data-raw-status`；空 task 显示「（未提供任务说明）」；单卡 `outputPreview` 先截 200 字 |

---

## 3. run 记录查看器与历史还原

### 3.1 子卡片 → 子 run 记录

- `.agent-subagent-open-record`（「查看完整记录」）点击：若 `.agent-subagent-record-host` 内尚无记录，则 `host.appendChild(createRunRecordElement(childRunId, { meta:'子 Agent「<name>」完整记录', scope:'subagent' }))` 并 `open=true`、调用 `ensureRunRecordLoaded(details)`（走 `window.api.getAgentRun({ runId: childRunId })`）；已有则只展开并滚动到可见。
- `childRunId` 取自 `agent-subagent-start` 的 `runId`（缺失则按 `subagentId` 反查 `agent.subagents[].runId`；均无则按钮禁用，title「子运行记录不可用」）。
- 内嵌记录根节点加 `data-scope="subagent"`、`data-subagent-id`；**不**参与父级 `openRecoveryRunRecord()` 的查找：实现时把该函数（`agentUi.js` L2767）的 `message.querySelector('.agent-run-record')` 改为只匹配父级直属记录（如 `.message-scroll > .agent-run-record[data-scope!="subagent"]`），避免取到子卡片内的记录。
- 子记录错误态复用现有文案：`运行记录已不可用（可能已被清理）。` / `读取运行记录失败：…`；加载态 `正在读取运行记录…`。
- 子 run 的步骤/工具卡/todo 只在子记录视图里出现；父时间线不渲染。

### 3.2 父 run 记录查看器（`buildRunRecordView()`）

- `buildRunRecordData(records)` 新增消费 `subagent-start` / `subagent-end` 记录，产出 `subagents: [{ subagentId, name, depth, task, permissionMode, stopReason, status, durationMs, usage, outputPreview, outputChars, truncated, diagnostic, childRunId? }]`（`childRunId` 优先取 `subagent-start` 记录里的 `runId`；没有则按 `subagentId` 在父消息摘要里找）。
- 概览行（`.agent-run-record-overview`）新增 `data-field="subagents"` 项：`子 Agent：2 个（1 完成 / 1 停止）`；仅 `subagents.length>0` 时出现。
- 步骤区之后新增 `.agent-run-record-subagents` 区块（仅 `subagents.length>0`）：标题 `.agent-run-record-subagents-title`「子 Agent」；每项 `.agent-run-record-subagent[data-subagent-id][data-status]`：`<name>（第 N 层）` + 状态徽标（复用 `.agent-subagent-status` 样式/文案）+ 耗时 + token + 「查看子 run 记录」按钮 `.agent-run-record-subagent-open`；点击在 `.agent-run-record-subagent-host` 内嵌 `createRunRecordElement(childRunId, { scope:'subagent' })` 并加载，无 `childRunId` 时禁用。
- 子 run 自己的记录视图（`header` 带 `parentRunId/rootRunId/depth/name`）：概览行追加 `子 Agent：<name>（第 N 层）`、`父 run：<parentRunId>`（title 全文）、`根 run：<rootRunId>`（仅当与父不同）、`停止原因：<stopReason>`；其余步骤/工具卡/用量沿用现有 `buildRunRecordView()`。
- 默认运行列表（`list-agent-runs` 不带 `includeSubagents`）不列子 run；恢复横幅 `collectRecoveryItem()` 只看根 run（子 run 不单独生成对话消息，重启对账由主进程把父子都标 `interrupted`，父消息卡片显示「已中断」）。

### 3.3 历史消息还原

- `appendHistoryTimeline(wrapper, agent)`：`agent.subagents` 为数组且非空时 `hasSubagents=true`；过程块出现条件改为 `visibleSteps.length || hasTodos || hasSubagents`；body 顺序：todo 面板（若有）→ 子卡片（按 `agent.subagents` 顺序，`history:true`）→ 步骤。
- 历史卡片字段映射：`subagentId → data-subagent-id`、`name → data-subagent-name`、`depth → data-depth`、`status → data-status`（经 `normalizeSubagentStatus`）、`durationMs`、`usage.total_tokens`、`task`（摘要 + 完整任务）、`outputPreview`、`truncated`、`stopReason/diagnostic` 有则显示；默认折叠、无 `.agent-spin`、`data-history="true"`；「查看完整记录」仍可用（`childRunId` 取 `message.agent.subagents[].runId`，缺失禁用）。
- `message.agent.subagents` 缺失/空数组/非数组 → 不渲染子卡片（与 v2.3.0 一致）。

---

## 4. 审批卡归属

### 4.1 子 run 发起的审批（写/命令/MCP）

- 事件契约：`agent-approval-request` 增 `subagent: { subagentId, name, depth }`（arch §4.4）；**事件 `requestId` 保持父请求 id**（渲染层 `state.activeRequests[data.requestId]` 路由不变；若后端带派生子 id `${parent}#sa${n}`，UI 在 `Agent.handleEvent()` 与 `handleOrphanApprovalEvent()` 按 `#sa` 前缀回退到父请求——待确认 §8-1）。
- `collectApprovalView()` 新增读取 `approval.subagent` → `view.subagent = { subagentId, name, depth }`（name 截 40 字、depth 取整数 1–2，非法则忽略整个 subagent）；`view.isSubagent = !!view.subagent`。
- `createApprovalItem()` 在 `.agent-approval-summary` 之后、外部引擎徽标/seq 之前新增：

```html
<p class="agent-approval-subagent" data-field="subagentSource"
   data-subagent-id="sa-1" data-subagent-name="reviewer" data-depth="1">
  <i class="ph ph-users-three" aria-hidden="true"></i>
  <span class="agent-approval-subagent-label">来源：</span>
  <span class="agent-approval-subagent-name">子 Agent「reviewer」（第 1 层）</span>
</p>
```

- 标题行：`buildApprovalSummary(view)` 在 `view.isSubagent` 时前缀 `子 Agent「<name>」（第 <depth> 层）请求执行：`，后接现有摘要（如「执行命令：npm test」）；**不改**现有摘要正文与 `data-field="summary"`。
- 与现有字段共存（顺序不变，仅新增）：summary → **subagent 来源行** → 外部徽标/externalNote → seq → item-head → reason → fields（工作区/操作类型/完整命令/工作目录/超时/沙箱/动作摘要）→ preview → impact → consent-note → invalid/error → actions → feedback。v2.2 的 `reason` / `commandActions` / `riskTags` / `sandbox` 与 v2.3 的 `externalNote` / `engineBadge` 字段名与文案一字不改。
- 决定仍只有 `.agent-approval-deny` / `.agent-approval-allow`；反馈区 `<details class="agent-approval-feedback">` 不变；父与多个子并发审批按到达顺序列出、各自独立应答；「停止运行」不新增按钮（主进程子优先 drain）。只读档下子 run 不应产生审批，若脏事件到达按现有卡片渲染（来源行照显）。

### 4.2 `subagent` 启动审批（委派工具本身）

`subagent` 工具 `permission:'ask'`、`risk:'command'`，走同一 `#agent-approval-modal`；在现有 fields 顺序（工作区 → 操作类型 → …）中新增以下字段（`data-field` 固定，便于断言）：

| 字段 | `data-field` | class | 文案/内容 |
|---|---|---|---|
| 子 Agent 名称 | `subagentName` | `agent-approval-subagent-name` | `<name>`（≤24 字） |
| 任务摘要 | `taskSummary` | `agent-approval-task` | `task` 前 500 字，超出 `…`（`white-space: pre-wrap`） |
| 请求档位 | `requestedPermission` | `agent-approval-requested-permission` | 「只读」/「标准」/「未指定（继承父档位）」；若父为全自动且子被收紧，追加「（已收紧为标准）」 |
| 预计预算 | `estimatedBudget` | `agent-approval-budget` | 「步数 ≤12 · 工具调用 ≤60 · token ≤ 父剩余 50%」（取事件/主进程给的值，缺省用默认常量） |

- 顺序：工作区 → 操作类型（「启动子 Agent」）→ 子 Agent 名称 → 任务摘要 → 请求档位 → 预计预算；`subagent` 没有命令/diff，不渲染 `完整命令` / `preview`；`impact` 用主进程给的一句（如「将启动子 Agent 执行独立任务；会消耗 token，子 Agent 的写操作与命令仍需逐次确认。」），缺省不显示。
- `collectApprovalView()` 对 `tool === 'subagent'` 不要求 `command` 非空即可 `valid=true`；缺 `name`/`task` 仍判 `valid=false` 走既有 invalid 卡。
- 工具名显示：`toolMeta()` 对 `subagent` 返回 title「启动子 Agent」、icon `ph-users-three`；`list_agents`「列出子 Agent」、`send_message`「向子 Agent 发送消息」、`interrupt_agent`「停止子 Agent」。四个工具在父步骤里的工具卡照常渲染；`subagent` 卡片的 `target` 用子 Agent 名称（`formatTarget` 取 `args.name` 摘要）。

---

## 5. 设置页开关

### 5.1 位置与 DOM（`index.html` `#tab-general` 的「Agent 设置」区，现 L528-538 之后）

```html
<div class="agent-subagents-settings" id="agent-subagents-settings">
  <div class="settings-section-title" style="margin-top: 24px;">子智能体</div>
  <div class="form-group">
    <label class="agent-subagents-toggle-label" for="agent-subagents-enabled">
      <input type="checkbox" id="agent-subagents-enabled" style="width: 16px; height: 16px; flex-shrink: 0;">
      <span>启用子智能体（子 Agent）</span>
    </label>
    <p id="agent-subagents-hint" class="agent-subagents-hint">开启后模型可把独立子任务委派给子 Agent，会额外消耗 token；默认关闭。关闭时完全等同 v2.3.0，无委派工具与子 Agent 界面。</p>
  </div>
  <div class="form-group"><label for="agent-subagents-max-concurrent">子 Agent 并发上限（1–4）</label><input type="number" id="agent-subagents-max-concurrent" min="1" max="4" step="1" value="2"><p class="agent-subagents-hint">同一任务内同时运行的子 Agent 数，默认 2；超限直接拒绝，不排队。</p></div>
  <div class="form-group"><label for="agent-subagents-max-subagents">单次任务累计子 Agent 上限（1–8）</label><input type="number" id="agent-subagents-max-subagents" min="1" max="8" step="1" value="4"><p class="agent-subagents-hint">同一个任务（根 run）内最多可累计启动的子 Agent 数量，默认 4；达到上限后继续委派会被拒绝（subagent_limit）。</p></div>
  <div class="form-group"><label for="agent-subagents-max-depth">子 Agent 深度上限（1–2）</label><input type="number" id="agent-subagents-max-depth" min="1" max="2" step="1" value="1"><p class="agent-subagents-hint">1 = 只允许一层子 Agent；2 = 允许子 Agent 再委派。默认 1。</p></div>
  <div class="form-group"><label for="agent-subagents-max-steps">子 Agent 步数上限（1–50）</label><input type="number" id="agent-subagents-max-steps" min="1" max="50" step="1" value="12"></div>
  <div class="form-group"><label for="agent-subagents-tool-budget">子 Agent 工具调用上限（1–200）</label><input type="number" id="agent-subagents-tool-budget" min="1" max="200" step="1" value="60"></div>
  <p class="agent-subagents-hint" id="agent-subagents-token-note">子 Agent 的 token 预算默认取父剩余预算的 50%；子 Agent 用量计入父 run 的用量汇总。</p>
</div>
```

- 开关关闭时 5 个数字输入 `disabled`（值保留，不重置）；开启时恢复可用。`#agent-subagents-enabled` 的 `aria-describedby="agent-subagents-hint"`。
- 保存（`handleSettingsSave()`）：读取 6 项，校验并提示后写入 `newSettings.agent = { ...currentAgent, subagents: { enabled, maxConcurrent, maxDepth, subagentMaxSteps, subagentToolCallBudget, maxSubagentsPerRun } }`；非法值不保存并 `showNotification`（沿用 maxSteps/llmRetryMax 风格）：`子 Agent 并发上限必须是 1 到 4 的整数。`、`子 Agent 深度上限必须是 1 到 2 的整数。`、`子 Agent 步数上限必须是 1 到 50 的整数。`、`子 Agent 工具调用上限必须是 1 到 200 的整数。`、`子 Agent 单次任务累计上限必须是 1 到 8 的整数。`
- 打开设置（`openSettings()`）：从 `state.settings.agent.subagents` 回填；缺失走默认 `{ enabled:false, maxConcurrent:2, maxDepth:1, subagentMaxSteps:12, subagentToolCallBudget:60, maxSubagentsPerRun:4 }`。
- 主进程（`ipc.js`）：`get-settings` 投影 `settings.agent` 增 `subagents`（只回这 6 个字段）；`save-settings` 白名单接受 `subagents` 段并 clamp 到同一范围，其余 Agent 字段仍主进程独占。`maxSubagentsPerRun` 由 v2.4.x 清理批次新增（O1 / AC-19）。
- 外部引擎页（`#tab-external`，现 L631-641）末尾加一条 `.external-engine-note`：「外部引擎使用自身的 multi-agent 能力，本客户端不为其注入子 Agent，也不显示子 Agent 卡片。」

---

## 6. 深浅主题与 CSS 约定

- 新样式并入 `src/assets/css/agent.css` 的 v2.4 区块；**不新增 hex**，全部走现有 token：`--agent-ok/-warn/-error/-info/-neutral` 及其 `-bg/-border`（L3-37，浅色覆盖 L39-73 自动生效）、`--agent-focus-ring`、`--bg-surface`、`--bg-surface-elevated`、`--border-subtle`、`--text-primary/secondary/muted`、`--radius-sm`。深浅主题逐图验收。
- 建议规则（类名同上；`[hidden]` 一律 `display:none !important`）：

```css
.agent-subagent-card { border: 1px solid var(--border-subtle); border-left: 3px solid var(--agent-neutral-border); border-radius: var(--radius-sm); background: var(--bg-surface-elevated); min-width: 0; }
.agent-subagent-card[data-status="running"] { border-left-color: var(--agent-info); }
.agent-subagent-card[data-status="awaiting_approval"] { border-left-color: var(--agent-warn); }
.agent-subagent-card[data-status="completed"] { border-left-color: var(--agent-ok); }
.agent-subagent-card[data-status="error"] { border-left-color: var(--agent-error); }
.agent-subagent-card[data-status="max_steps"], .agent-subagent-card[data-status="budget_exceeded"] { border-left-color: var(--agent-warn); }
.agent-subagent-head { display: flex; align-items: center; gap: 6px; padding: 7px 10px; font-size: 12px; color: var(--text-secondary); cursor: pointer; list-style: none; min-width: 0; }
.agent-subagent-head::-webkit-details-marker { display: none; }
.agent-subagent-card[open] > .agent-subagent-head .agent-subagent-caret { transform: rotate(90deg); }
.agent-subagent-caret { color: var(--text-muted); transition: transform .15s ease; flex-shrink: 0; }
.agent-subagent-icon { color: var(--agent-info); flex-shrink: 0; }
.agent-subagent-kind { flex-shrink: 0; font-size: 11px; padding: 1px 6px; border: 1px solid var(--agent-info-border); border-radius: 999px; background: var(--agent-info-bg); color: var(--agent-info); }
.agent-subagent-name { font-weight: 600; color: var(--text-primary); flex-shrink: 0; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-subagent-depth { flex-shrink: 0; font-size: 11px; color: var(--text-muted); }
.agent-subagent-task { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-muted); }
.agent-subagent-status { flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11px; border: 1px solid var(--agent-neutral-border); background: var(--agent-neutral-bg); color: var(--agent-neutral); white-space: nowrap; }
.agent-subagent-status[data-status="running"] { border-color: var(--agent-info-border); background: var(--agent-info-bg); color: var(--agent-info); }
.agent-subagent-status[data-status="awaiting_approval"], .agent-subagent-status[data-status="max_steps"], .agent-subagent-status[data-status="budget_exceeded"] { border-color: var(--agent-warn-border); background: var(--agent-warn-bg); color: var(--agent-warn); }
.agent-subagent-status[data-status="completed"] { border-color: var(--agent-ok-border); background: var(--agent-ok-bg); color: var(--agent-ok); }
.agent-subagent-status[data-status="error"] { border-color: var(--agent-error-border); background: var(--agent-error-bg); color: var(--agent-error); }
.agent-subagent-duration, .agent-subagent-tokens { flex-shrink: 0; font-size: 11px; color: var(--text-muted); white-space: nowrap; }
.agent-subagent-body { display: flex; flex-direction: column; gap: 8px; padding: 8px 10px 10px; border-top: 1px solid var(--border-subtle); min-width: 0; }
.agent-subagent-section-title { font-size: 11px; font-weight: 600; color: var(--text-muted); margin-bottom: 2px; }
.agent-subagent-task-text, .agent-subagent-output { margin: 0; font-size: 12px; line-height: 1.6; color: var(--text-secondary); white-space: pre-wrap; overflow-wrap: anywhere; }
.agent-subagent-diagnostic { margin: 0; padding: 6px 8px; border: 1px solid var(--agent-warn-border); border-radius: var(--radius-sm); background: var(--agent-warn-bg); color: var(--agent-warn); font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.agent-subagent-badges { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-muted); }
.agent-subagent-permission { padding: 1px 6px; border: 1px solid var(--border-subtle); border-radius: 999px; }
.agent-subagent-permission[data-permission-mode="readonly"] { border-color: var(--agent-info-border); background: var(--agent-info-bg); color: var(--agent-info); }
.agent-subagent-permission[data-permission-mode="standard"] { border-color: var(--agent-neutral-border); background: var(--agent-neutral-bg); color: var(--agent-neutral); }
.agent-subagent-tightened { padding: 1px 6px; border: 1px solid var(--agent-warn-border); border-radius: 999px; background: var(--agent-warn-bg); color: var(--agent-warn); }
.agent-subagent-tighten-note { margin: 0; font-size: 12px; line-height: 1.55; color: var(--agent-warn); }
.agent-subagent-progress { display: flex; gap: 10px; font-size: 11.5px; color: var(--text-muted); }
.agent-subagent-actions { display: flex; justify-content: flex-end; }
.agent-subagent-open-record:focus-visible, .agent-subagent-head:focus-visible { box-shadow: var(--agent-focus-ring); border-radius: var(--radius-sm); }
.agent-approval-subagent { display: flex; align-items: center; gap: 5px; margin: 6px 0 0; font-size: 12px; color: var(--agent-info); }
.agent-approval-subagent-label { color: var(--text-muted); }
.agent-approval-subagent-name { font-weight: 600; }
.agent-approval-task { white-space: pre-wrap; overflow-wrap: anywhere; }
.agent-run-record-subagents { display: flex; flex-direction: column; gap: 6px; }
.agent-run-record-subagent { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding: 6px 8px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); font-size: 12px; }
.agent-subagents-hint { color: var(--text-muted); font-size: 12px; margin-top: 4px; }
```

- 待审批态左线 `--agent-warn`、运行中 `--agent-info`；历史卡片沿用同一组 token，不新增 `body.light-theme` 专用规则（自动跟随）。工具卡/过程块/审批卡/运行记录现有规则不改；新增类不覆盖 `.agent-tool-card` / `.agent-step` / `.agent-process`。

---

## 7. 键盘、焦点与无障碍

| 元素 | 约定 |
|---|---|
| `details.agent-subagent-card` / `summary.agent-subagent-head` | 原生 details：Tab 可达、Enter/Space 折叠/展开、`aria-expanded` 由浏览器隐式维护；不另写 keydown。折叠态内按钮不进 Tab 环；审批弹窗 `getModalFocusable()` 已过滤折叠 `<details>`（v2.2 U-04），无需改 |
| `.agent-subagent-open-record` / `.agent-run-record-subagent-open` | `type="button"`，`aria-label="查看子 Agent「<name>」的完整记录"`；`focus-visible` 用 `--agent-focus-ring`；加载中 `disabled` + `aria-busy="true"`，失败后可重试 |
| 状态变化播报 | 不整卡 `aria-live`；仅 summary 的 `aria-label` 在状态/步数变化时更新（`子 Agent reviewer：运行中，第 3/12 步`），终态 `子 Agent reviewer：已完成，耗时 4.2 秒，1,234 tokens` |
| 卡片语义 | `.agent-subagent-kind`「子 Agent」+ `.agent-subagent-name` 供读屏区分父子；`.agent-subagent-status-icon` 一律 `aria-hidden="true"` |
| 审批卡 | `.agent-approval-subagent` 为普通 `<p>`（无 role），`data-field="subagentSource"`；启动审批字段沿用 `<dt>/<dd>`（`buildApprovalField`）；审批弹窗 Esc 不关闭/Tab 陷阱/回焦不变（`handleModalKeydown` L3805 / `focusAfterApprovalClose` L3840） |
| 设置页 / 运行记录 | 每个 label `for` 对应输入 id、开关 `aria-describedby` 指 hint；子记录为 `details.agent-run-record`（原生折叠），`role="status"` 加载态、`role="alert"` 错误态沿用现有节点（L2679-2683） |

---

## 8. Mockup 计划与待确认

### 8.1 要画的状态（建议 10 张，1280×800）

沿用 `docs/mockups/v2.2/src/` 的渲染方式（Electron 隐藏窗口 `capturePage`、`mockup.html?scene=NN`、`render-mockups.cjs` 断言尺寸/文本/选择器/无溢出）；样式从真实 `agent.css` 复制到 `docs/mockups/v2.4/src/css/`，场景数据虚构：

| 文件 | 场景 | 必须出现 |
|---|---|---|
| `01-subagent-running.png` | 父过程块：todo 面板 + 子 Agent 卡片（运行中）+ 父步骤 | 卡片：`子 Agent` / `reviewer` / 第 1 层 / 任务摘要 / 运行中徽标（spinner）/ `第 3/12 步` / 耗时 / token；父状态行「步骤 2/20 · 正在等待子 Agent（1/2 运行中）」；stats 含「1 个子 Agent」 |
| `02-subagent-awaiting-approval.png` | 子 Agent 等待审批 + 审批弹窗 | 卡片徽标「等待审批」；审批卡 `.agent-approval-subagent`「来源：子 Agent「reviewer」（第 1 层）」；标题前缀「子 Agent「reviewer」（第 1 层）请求执行：」；reason / 命令 / 沙箱字段 / 动作摘要 / 风险提示共存；父状态行「等待审批（子 Agent「reviewer」）」 |
| `03-subagent-delegation-approval.png` | `subagent` 启动审批卡 | 工作区 / 操作类型「启动子 Agent」/ 子 Agent 名称 / 任务摘要（≤500 字多行）/ 请求档位 / 预计预算（步数 ≤12 · 工具调用 ≤60 · token ≤ 父剩余 50%）；允许一次/拒绝 |
| `04-subagent-completed-expanded.png` | 已完成子卡片展开 | 已完成徽标、耗时、token、完整任务、权限「标准」+「已收紧」、「父任务为全自动…」提示、结果摘要（outputPreview + 截断说明）、「查看完整记录」按钮 |
| `05-subagent-multiple.png` | 两个子 Agent 顺序排列（一个运行中、一个已完成） | 卡片按启动顺序纵向排列；状态徽标不同；父状态行「正在等待子 Agent（1/2 运行中）」；不并排两列 |
| `06-subagent-stop-reasons.png` | 终态对照：`error`（执行出错 + diagnostic）、`cancelled`（已停止）、`max_steps`（已达步数上限）、`budget_exceeded`（超出预算） | 各卡片徽标/左边线颜色/诊断行；`data-status` 与 `data-stop-reason` 与 §2.1 一致 |
| `07-subagent-child-record.png` | 子卡片内展开子 run 记录 | 卡片内嵌 `details.agent-run-record[data-scope="subagent"]`：概览「子 Agent：reviewer（第 1 层）」「父 run：…」「用量：… tokens」，步骤/工具卡；父记录查看器里的「子 Agent」区块与「查看子 run 记录」按钮 |
| `08-subagent-history.png` | 历史消息还原 | 答案 → 过程块（todo 面板 → 折叠子卡片 → 步骤）→ 运行记录；卡片 `data-history="true"`，无 spinner |
| `09-settings-subagents.png` | 设置页 Agent 区「子智能体」 | 开关默认关闭 + hint 文案；并发 2 / 累计上限 4 / 深度 1 / 步数 12 / 工具 60 的输入与说明；关闭时数字输入 disabled；外部引擎页新增说明句（可同图注释） |
| `10-light-subagent-card.png` | 浅色主题：运行中卡片 + 审批来源行 | `body.light-theme` 下卡片左边线/徽标/文字可读，与深色同构 |

- 每张逐张 `read_image` 检查无溢出/截断；`render-mockups.cjs` 断言 1280×800 并打印 `scrollHeight`。本轮只写规格不出图；mockup 在 C 阶段实现时按此计划产出（README 写场景清单与复现命令）。

### 8.2 待确认（不阻塞文档，实现前与后端/产品对齐）

1. **审批事件路由**：`agent-approval-request` 的 `requestId` 用父请求 id 还是派生子 id（`${parent}#sa${n}`）？本文约定事件 `requestId`=父请求、`subagent` 元数据带子信息、决定仍走 `approvalId`；若后端用子 id，UI 按 `#sa` 前缀回退（需主进程确认）。
2. **状态行分母**：`agent-run-start` 是否带 `subagents:{ maxConcurrent, maxDepth }`？没有时状态行退化为「（N 个运行中）」，不带「/max」。
3. **`agent-subagent-end` 的结果字段**：是否带 `output`（≤2000 字预览）还是只有 `outputPreview`（≤200 字）？折叠态用 `outputPreview`，展开态 ≤2000 字预览需 `output` 或从子记录取。
4. **`agent.subagents` 是否含 `runId`/`step`**：含 `runId` 才能让历史卡片的「查看完整记录」直达；含 `step` 才可按步插入（本文历史按组前置，不依赖 `step`）。
5. **`subagent` 启动审批的预算/impact 文案由谁给**：本文按默认常量（12/60/50%）兜底，若主进程已在 `approval` 上带 `budget`/`impact` 则以主进程为准。
6. **子 run 的 todo**：子 run 的 `todo-updated` 记录是否要在子记录查看器显示？本文不做；如需显示，后续在 `buildRunRecordData()` 加 `todo-updated` 区块。

---

## 9. 验收对照（UI 部分）

| AC | 验收点 | 本文落点 |
|---|---|---|
| AC-4 | 开关默认关闭；关闭时无子 Agent 事件/UI，等同 v2.3.0 | §2.5、§5 |
| AC-12 | 子卡片：名称、任务摘要、状态徽标、耗时、token；运行中实时更新（状态、步数、最近工具、用量）；按启动顺序 | §1.2、§1.3、§1.4、§2.1 |
| AC-13 | 历史还原 `message.agent.subagents`，不显示实时动画；`outputPreview` 先截断 | §1.2、§3.3、§2.5 |
| AC-14 / AC-15 | 子等待审批显示「等待审批（子 Agent「name」）」；父状态行显示运行中子 Agent 数；「收起全部」覆盖子卡片；无子 Agent 不出现空卡片；子 run 的 todo 不进父时间线 | §2.4、§4.1、§1.2、§1.4、§2.5 |
| AC-16 | 「查看完整记录」打开子 run 完整记录（`get-agent-run(childRunId)`）；默认列表不列子 run | §3.1、§3.2 |
| AC-6/AC-9 | 委派启动审批卡字段；子审批卡来源标注与层级；仍只有允许一次/拒绝 | §4.1、§4.2 |
| AC-17..AC-22 | 并发/深度/预算/取消/用量/中断的界面呈现（终止原因、token 汇总、父卡片「已中断」） | §2.1、§2.3、§2.4、§3.2、§5 |
| AC-23 | 旧数据/回滚不崩溃 | §2.5、§3.3 |
