# chat-in-one v2.2 界面规格：todo 只读清单 · 审批交互打磨 · 权限档说明

- 日期：2026-12-16 · 作者：UI 工程师 · 状态：v2.2 界面规格（只写 docs/，不改 src，不 git commit）
- 依据：`docs/agent-v2.2-borrowed-designs.md` §2 阶段 A（L114-146）、§5（L252-311）、§6 v2.2 最小项（L338-340、L366-369）；`docs/agent-v2.2-external-harness-arch.md` §3.5（L289-320）、§3.6（L322-339）；`docs/ui-v2.1-workspace-sidebar-spec.md`（文档结构参考）
- 基线：v2.1.1（`src/js/agentUi.js` 3754 行 / `index.html` 719 行 / `src/assets/css/agent.css` 1476 行）；行号均按该基线核对，实现时如再改行号以函数名为准

---

## 0. 口径与范围

### 0.1 本文覆盖的三块界面

1. **todo 只读清单面板** — 模型通过 `todo_write` 自报的进度清单（3–8 条为宜，校验 1–12），纯展示、不阻塞、不新增控制流；`pending | in_progress | completed`、可折叠、随 `todo_write` 实时更新、历史消息还原最终清单。
2. **审批交互打磨** — `#agent-approval-modal` 的 `.agent-approval-item` 新增：**「为什么询问」行**、**命令「动作摘要」**、**「拒绝并说明」反馈输入**、固定提示 **「此操作每次都会单独询问；不会记住为会话/永久授权」**、**全自动 / 外部后端差异提示**、**信息不全的 notice 兜底**。
3. **权限档一句话说明** — 权限档选择器、状态行、审批卡片展示每档实际允许什么（只读/标准/全自动），与全自动确认弹窗文案同源；外部后端禁用全自动并说明原因。

### 0.2 明确不做（范围外）

- **外部引擎选择 / 设置页 UI**（等架构文档定稿）；本文只在「外部后端」的前提下规定 UI 的提示行与权限档禁用文案。
- **完整 Plan 模式**（`exit_plan_mode`、计划审批、planMode）→ v2.3；**子 Agent**；**Skills**（结构化技能）。
- 不改审批决定的词表：仍只有 `allow_once | deny`（`src/js/main/agent/approvals.js` L8-9），不引入会话/永久授权。
- 不重写旧数据；不改 `todo_write` 的工具调度、权限、审批、失败计数（`agent-v2.2-borrowed-designs.md` §2 阶段 A：「不新增控制流」）。
- 不做 todo 的用户编辑/勾选（只读）、不把 todo 传给外部后端。
- 不新造消息类型；只增 `agent-todo` 事件与 `agent.todos` 摘要字段。

### 0.3 现有基线（v2.1.1）与差距（均先读源码）

| 现行事实 | 位置 |
|---|---|
| 审批弹窗静态 DOM：`#agent-approval-modal` → `.agent-approval-panel` → `.agent-approval-header`（`#agent-approval-title`、`#agent-approval-desc`、`#agent-approval-count`、`#agent-approval-stop-btn`）→ `.agent-approval-body#agent-approval-list` → `.agent-approval-footer` | `index.html` L611-630 |
| 审批 item 构建顺序：`.agent-approval-summary` → `.agent-approval-seq` → `.agent-approval-item-head`（`.agent-risk-badge`+`.agent-approval-tool`）→ `.agent-approval-purpose` → `.agent-approval-fields` → `.agent-approval-preview` → `.agent-approval-impact` → `.agent-approval-consent-note` → `.agent-approval-invalid`/`.agent-approval-error` → `.agent-approval-actions`（`.agent-approval-deny` 在前、`.agent-approval-allow` 在后）| `src/js/agentUi.js` `createApprovalItem()` L3307-3428 |
| 审批视图：`buildApprovalSummary()` L3093-3125；`collectApprovalView()` L3127-3280（读 `risk/tool/source/target/args/diff/operation/impact/purpose`，`valid` L3203-3214）| `agentUi.js` |
| 审批弹窗键盘：`handleModalKeydown()` L3529-3557（Esc 被 preventDefault 后直接 return，**不关闭**；Tab 焦点陷阱）、`getModalFocusable()` L3522-3527、`focusFirstApprovalControl()` L3513-3520、`focusAfterApprovalClose()` L3564、`submitApproval()` L3654-3714 | `agentUi.js` |
| 权限档：`#agent-permission-control` / `#agent-permission-mode`（option 只读 / 标准（默认）/ 全自动）L118-126；`#agent-permission-hint` 静态一句「读文件和搜索自动执行，写文件、执行命令必先问你」L201；`syncPermissionUi()` L603-636；`applyProcessPermission()` L1013-1025（`.agent-process-permission` 徽标）| `index.html` / `agentUi.js` |
| 全自动确认：`#agent-full-auto-modal` L633-651；`FULL_AUTO_CONFIRMATION_FACTS`（5 条）`src/js/main/ipc.js` L66-72；`fullAutoConfirmationPayload()` L74-83；UI 侧抄写 `applyFullAutoConfirmationCopy()` L701、`openFullAutoModal()` L680 | `ipc.js` / `agentUi.js` |
| 时间线：`ensureActiveStructure()` 建 `.agent-timeline`（`live` → `thinkingHost` → `notices` → `outputWrap(.agent-answer)` → `pauseHost`）L921-945；`.agent-process` 由 `ensureProcess()` 插在 `outputWrap` 之前 L1027-1046 | `agentUi.js` |
| 历史：`appendHistoryTimeline()` L1982-2100（`.agent-answer` 最先，然后 process，再 `.agent-run-record`）| `agentUi.js` |
| 事件：`Agent.handleEvent(data)` L913 起；`agent-approval-request` L962-980；`agent-approval-resolved` L981-992；`agent-notice` L1040-1042；`createRequestState()` L873-883（尚无 `todos` 字段）| `src/js/agent.js` |
| **缺口**：全仓无任何 `todo` 相关 UI/字段；无 `approval.reason` / `commandActions` / `feedback`；无 `sandboxMode` / `backend` 字段 | 全文搜索确认 |

> 三块均为**新增**；不改现有审批弹窗结构、步骤卡片结构（`agent-*.` 之外不新开样式文件，新样式并入 `src/assets/css/agent.css`）。

### 0.4 命名约定（速查）

- 新 class 一律 `agent-` 前缀、kebab-case，沿用现有 `.agent-approval-*` / `.agent-todo-*` 家族；不使用 camelCase 类名。
- 新 id 只用于**唯一静态元素**（`#agent-permission-hint` 等已有）；列表内元素用 class + `data-*`，不造多份 id。
- 状态放 `data-*`：`data-status`（todo 项）、`data-source`（reason 来源）、`data-mode`（差异提示类型）、`data-submitting`（已有）。
- 动态文本只用 `textContent`/`agentUiEl`，绝不 `innerHTML`；不可信文本（todo.text、reason、commandActions）全走 `textContent`。

---

## 1. 总体布局与插入位置

### 1.1 时间线：todo 清单位置

活动请求时 `.agent-timeline`（`ensureActiveStructure` L921-945）现有顺序：
`.sr-only.agent-status-live` → `.agent-thinking-host` → `.agent-notices` → `.agent-timeline-output`（`.agent-answer`）→ `.agent-pause-host`。
`ensureProcess()` L1027-1046 把 `.agent-process` 插到 `outputWrap` 之前。

**新增 `.agent-todo-host`，位置：`.agent-notices` 之后、`.agent-process` 之前**（`ensureActiveStructure` L945 的 `root.append(...)` 中，在 `notices` 后加 `todoHost`）。最终：

```
.agent-timeline
├ .agent-thinking-host
├ .agent-notices
├ .agent-todo-host             ← 新（hidden 直到有 todo）
├ details.agent-process       ← 原
├ .agent-timeline-output
│   └ .agent-answer
└ .agent-pause-host
```

历史消息（`appendHistoryTimeline` L1982）：在 `.agent-answer` 之后、`createProcessShell()` 之前（约 L2020 的 `if (visibleSteps.length)` 前）插入 `this.renderTodoPanel(agent.todos)`，视觉顺序为 **答案 → 任务清单 → 执行过程 → 运行记录**（与 L1991-1992 注释的「final answer first … ahead of the process block」一致）。

- 不改 `.agent-step` / `.agent-tool-card` / `.agent-process` / `#agent-approval-modal` 的结构。
- `.agent-todo-host` 无 todo 时保持 `hidden`（不占高度、不显示空框，见 §2.5）。

### 1.2 审批卡片：新增块的位置与顺序

`.agent-approval-item` 最终 DOM 顺序（**粗体为新增**）：

1. `.agent-approval-summary`
2. `.agent-approval-seq`（seq>0 时）
3. `.agent-approval-item-head`（风险徽标 + 工具名）
4. **`.agent-approval-reason`** ← 新（「为什么询问」行；原 `.agent-approval-purpose` 文案合并于此，同时保留 `agent-approval-purpose` 作为副 class）
5. `.agent-approval-fields`
   - 「操作类型」之后、「完整命令」字段之前 → **「动作摘要」**（`div.agent-approval-field` + `.agent-approval-command-actions`，仅 command 且 commandActions 非空）
6. `.agent-approval-preview`
7. `.agent-approval-impact`
8. `.agent-approval-consent-note`（原文案不变）
9. **`.agent-approval-retention-note`** ← 新（固定提示）
10. **`.agent-approval-mode-note`** ← 新（全自动/外部后端差异；仅非默认时出现）
11. `.agent-approval-invalid` / `.agent-approval-error`
12. `.agent-approval-actions`（`拒绝` 在左，`允许一次` 在右）
13. **`.agent-approval-feedback`** ← 新（「拒绝并说明」展开区，初始 `hidden`，在 actions 之后、属于同一 `.agent-approval-item`）

### 1.3 权限档说明的位置

- **选择器旁**：原 `#agent-permission-hint`（`index.html` L201）由静态文案改为按 `#agent-permission-mode` 当前值动态的一句话（三档三句见 §4.1）；id/位置不变，加 `data-permission-mode="readonly|standard|full-auto"`、`aria-live="polite"`；`#agent-permission-control` 加 `aria-describedby="agent-permission-hint"`。
- **状态行**：`.request-status .request-status-phase`（`renderAgentStatus()` L411-480，`phaseText` L459）末尾追加 ` · 权限：<档名>`；`.agent-process-permission` 徽标（L982-1025）保留，其 `title` 用 §4.1 一句话；`chat-area[data-permission-mode]`（`syncPermissionUi` L635）已有，继续作 hook。
- **审批卡片**：见 §4.2 的 `.agent-approval-permission-note`（新，常显）。

---

## 2. todo 只读清单面板

### 2.1 数据契约（UI 侧读取）

- 事件：`agent-todo`（`Agent.handleEvent` 新增 `case 'agent-todo'`）：`{ type:'agent-todo', requestId, chatId, todoId?, todos: [{ id?, text, status }], explanation? }`。
- 转存：`createRequestState()`（`agent.js` L873-883）新增 `todos: []`；`handleEvent` 收到 `agent-todo` → `agent.todos = normalizeTodoList(data.todos)`；可选 `agent.todoExplanation = data.explanation || ''`。
- 历史消息：`message.agent.todos`（≤2KB，`agent-v2.2-borrowed-designs.md` §2 阶段 A）；无该字段的旧记录忽略（不显示）。
- 单条：`{ id: string, text: string, status: 'pending'|'in_progress'|'completed' }`；`id` 可缺省（缺省用 `todo-<index>`）。

### 2.2 DOM 结构与类名（建议）

```html
<div class="agent-todo-host">                          <!-- 时间线固定宿主，无 todo 时 hidden -->
  <details class="agent-todo-panel" data-todo-count="5" open>
    <summary class="agent-todo-head">
      <i class="ph ph-caret-right agent-todo-caret" aria-hidden="true"></i>
      <i class="ph ph-list-checks agent-todo-icon" aria-hidden="true"></i>
      <span class="agent-todo-title">任务清单</span>
      <span class="agent-todo-stats">2 / 5 已完成</span>
    </summary>
    <ol class="agent-todo-list" id="agent-todo-list-<runId 或序号>">
      <li class="agent-todo-item" data-status="completed" data-todo-id="1">
        <i class="ph ph-check-circle agent-todo-status-icon" aria-hidden="true"></i>
        <span class="agent-todo-text">…</span>
        <span class="sr-only">（已完成）</span>
      </li>
      <li class="agent-todo-item" data-status="in_progress" data-todo-id="2">…</li>
      <li class="agent-todo-item" data-status="pending" data-todo-id="3">…</li>
    </ol>
  </details>
</div>
```

| 元素 | 说明 |
|---|---|
| `.agent-todo-host` | `div`，`ensureActiveStructure` 新字段 `ui.todoHost`；无 todo 时 `hidden=true`（不创建/隐藏 panel） |
| `details.agent-todo-panel` | 根；默认 `open`（活动/历史同）。`data-todo-count` = 条目数（可选统计用） |
| `summary.agent-todo-head` | 可点击折叠（原生 details）；同时显示标题、统计、图标、箭头 |
| `.agent-todo-caret` | `ph-caret-right`，`details[open] > summary .agent-todo-caret { transform: rotate(90deg); }`（与 `.agent-process` 同款） |
| `.agent-todo-icon` | `ph-list-checks`（装饰，`aria-hidden`）|
| `.agent-todo-title` | 文案固定「任务清单」 |
| `.agent-todo-stats` | `已完成数 / 总数 已完成`，如 `2 / 5 已完成`；空格按此写法 |
| `ol.agent-todo-list` | 有语义的有序列表（**不要用 div**）；`id="agent-todo-list-<runId|n>"` 供 `aria-controls`（`details` 无需，原生 summary 自带） |
| `.agent-todo-item[data-status]` | `data-status` ∈ `pending` / `in_progress` / `completed`；`data-todo-id` 放模型 id（不能进 innerHTML）|
| `.agent-todo-status-icon` | 见 §2.3 |
| `.agent-todo-text` | 模型给的 text，`textContent`；≤200 字（超过用 `…` 截断展示） |
| `.sr-only` | 现有类（agent.css L75）；每条附状态文案让读屏可读：已完成 / 进行中 / 待办 |

### 2.3 状态与图标（三态）

| status | 图标 class | 文本样式 | sr-only 状态词 |
|---|---|---|---|
| `pending` | `ph-circle`（空心） | 正常色 `--text-primary` | `待办` |
| `in_progress` | `ph-circle-half`；可选 `ph-spinner` 旋转（若用 spinner 需 `aria-hidden`） | 加粗 `font-weight:600` + 左侧 2px `--agent-info` 竖条（可选） | `进行中` |
| `completed` | `ph-check-circle` 颜色 `--agent-ok` | **`text-decoration: line-through; color: var(--text-muted)`** | `已完成` |

- 状态颜色只用现有 token：`--agent-ok`（完成）、`--agent-info`（进行中）、`--text-muted`（待办/弱化）。
- 状态可回退（模型可改回）：UI 按 `todo_write` 的整表覆盖，不做历史合并。
- 未知 status（脏数据）→ 按 `pending` 展示（`normalizeTodoList` 兜底），不抛错。

### 2.4 交互与状态流转

- **整表替换**：每次 `todo_write` 推一份完整 `todos`；`syncTodoPanel` 用新数组整体重渲染 `.agent-todo-list`（字段变化逐项对账即可，不要求 diff）。
- **实时更新**：`updateSteps()` 末尾调用 `this.syncTodoPanel(ui, request, agent)`；已有 `updateSteps` 在每条 `agent-event` 后都会由 `AgentUi.updateSteps(request)` 触发（`agent.js` L1051-1054 兜底）。
- **折叠**：原生 `<details>`，默认 `open`；用户手动关闭后，后续更新**必须保持其折叠状态**（只更新 `.agent-todo-list` 内容与 `.agent-todo-stats`，不要重置 `details.open`）。折叠状态不持久化（每条消息独立）。
- **历史还原**：`appendHistoryTimeline` 读 `agent.todos` 渲染同一 `renderTodoPanel`；历史里默认 open；已删除/空数组不显示。历史记录旧数据无 `todos` → 无面板（不报错）。
- **不改审批/步骤**：todo 面板不进入 `.agent-process-body`，不在 `.agent-step` 内；不产生 `agent-approval-request`、不调用审批。
- **切换对话/重新渲染**：`renderChatList` 不影响；`renderMessages` 重绘后从 `message.agent.todos` 重建（与普通历史渲染同路径）。

### 2.5 空态与上限

| 情况 | 主进程（`todo_write` 校验） | UI（渲染层防御） |
|---|---|---|
| `todos` 为空 / 未定义 | 视为「清空清单」→ 返回空列表 | 隐藏 `.agent-todo-host`（`hidden=true`），**不渲染空面板、不显示占位** |
| 1–12 项（建议 3–8） | 接受；>12 拒绝，`error.code='invalid_arguments'`（消息示例：「todo 清单最多 12 项」） | `normalizeTodoList`：切片前 12 项；`data-todo-count` 取实际 |
| 最多 1 个 `in_progress` | >1 → 拒绝整次更新（`invalid_arguments`），保留上一版 | 若仍收到脏数据：只保留第一个 `in_progress`，其余降 `pending`（不改模型数据，仅视图） |
| 每项 text ≤200 字符 | >200 → 拒绝该次更新 | 超过 200 → 显示前 200 + `…`（`agentUiTrim` 风格） |
| 无 `id` | 主进程按索引补 | 用 `todo-<index>` 作 `data-todo-id` |
| 非法 status | 拒绝该次更新 | 按 `pending` 显示 |

- 主进程拒绝时：`todo_write` 工具调用以 `invalid_arguments` 的 tool-result 返回模型（`AGENT_ERROR_COPY.invalid_arguments` 已存在 L76），**不产生 `agent-todo` 事件** → UI 保持上一版清单，不做闪烁。
- 空态**没有**「暂无 todo」文案 —— 无 todo 就不出现面板（避免噪音）；如需排查可写 console.debug。
- 上限文案不硬编码到 DOM（走工具错误）；本文不新增 toast。

---

## 3. 审批交互打磨

所有新增元素仍由 `createApprovalItem()`（`agentUi.js` L3307-3428）在 `.agent-approval-item` 内构建；数据来自 `collectApprovalView()` 新增字段（§3.0）。

### 3.0 `collectApprovalView()` 新增读取的字段

| 字段 | 来源 | 缺省/容错 |
|---|---|---|
| `reason` | `approval.reason`（字符串，主进程给的「为什么询问」；外部后端同） | 非字符串/空白 → `''`；`trim()` 后 ≤500 字符（超长截断+`…`） |
| `commandActions` | `approval.commandActions`（数组，主进程解析） | 非数组 → `[]`；空数组 → 不渲染动作摘要（不伪造） |
| `permissionMode` | `approval.permissionMode` → 否则 `this.getChatPermissionMode(this.currentChat())` | 只认 `readonly|standard|full-auto`，否则 `standard` |
| `backend` | `approval.backend` → 否则 `state.currentChat.backend || 'builtin'` | 非 `'builtin'` 即视为外部后端 |

### 3.1 「为什么询问」行（`.agent-approval-reason`）

- **位置**：`.agent-approval-item-head` 之下、`.agent-approval-fields` 之上（即原 `.agent-approval-purpose` 的位置）。
- **结构**：

```html
<p class="agent-approval-reason" data-field="reason" data-source="reason">
  <i class="ph ph-question agent-approval-reason-icon" aria-hidden="true"></i>
  <span class="agent-approval-reason-label">为什么询问：</span>
  <span class="agent-approval-reason-text">…主进程给的 reason…</span>
</p>

<!-- 无 reason 的降级形态 -->
<p class="agent-approval-reason agent-approval-purpose" data-field="reason" data-source="derived">
  … <span class="agent-approval-reason-text">编辑文件：src/login.js</span>
      <span class="agent-approval-reason-origin">来自工具与目标</span>
</p>
```

- **规则**：
  1. `view.reason` 非空 → 用 reason，`data-source="reason"`，**不显示**「来自工具与目标」标签；
  2. `view.reason` 为空 → 用当前 `view.purpose`（原派生文案：`displayName + '：' + targetSummary`，见 `collectApprovalView` L3243-3247）作降级文案，`data-source="derived"`，**必须**显示 `agent-approval-reason-origin` 文案「来自工具与目标」；
  3. 两者都空 → 仍显示该行？**不显示**（省掉空行）；但 `data-field="reason"` 缺失不参与 `valid` 判定（valid 仍按原规则 §3203-3214）。
  4. 旧 class `agent-approval-purpose` 作为副 class 保留（CSS 旧规则 `L820-826` 继续可用），并新增 `agent-approval-reason` 样式。
  5. 文本 `textContent`；最多 500 字符（超长由 UI 截断 `…`，title 放全文）。
- **顺序**：summary → seq → head → **reason** → fields …（见 §1.2）。

### 3.2 命令「动作摘要」（`.agent-approval-command-actions`）

- **位置**：在 `.agent-approval-fields` 的「操作类型」之后、「完整命令」字段之前；仅 `risk === 'command' || tool === 'run_command'` 且 `commandActions.length > 0` 时渲染。**没有就不渲染（不伪造、不显示占位）。**
- **结构**：

```html
<div class="agent-approval-field">
  <dt>动作摘要</dt>
  <dd class="agent-approval-command-actions" data-field="commandActions">
    <ul class="agent-approval-command-action-list">
      <li class="agent-approval-command-action">读取 package.json</li>
      <li class="agent-approval-command-action">搜索 /src</li>
      <li class="agent-approval-command-action">执行构建</li>
    </ul>
  </dd>
</div>
```

- **数据归一**（`normalizeCommandActions(raw)`）：接受数组 `string | {label?:string; text?:string; title?:string}`；取第一个非空字符串，`trim()`；丢弃空/非字符串；每项 ≤120 字符（超出 `…`）；最多显示 6 条，其余折叠为一项 `还有 N 项`（纯文本，`aria-hidden` 无必要）；全数组为 0 → 返回 `null` → **整块不出现**。
- **样式**：列表 inline-flex 换行 chips（`--bg-surface-elevated` + `--border-subtle`，12px）；不要与 `.agent-approval-command`（完整命令 pre）混用。完整命令仍在原「完整命令」字段中可滚动展示。
- 解析失败/空 → 不显示：**不得**用 `args` 生成假动作、不把 command 拆词充当摘要。

### 3.3 「拒绝并说明」反馈输入（`.agent-approval-feedback`）

- **触发**：点 `.agent-approval-deny` 的**第一次**不会立刻提交：展开同 item 的 `.agent-approval-feedback`（`hidden`→false），焦点进 textarea。`aria-expanded`、`aria-controls` 在拒绝按钮上；按钮文案不变「拒绝」。
- **结构**（放在 `.agent-approval-actions` 之后、同一 `.agent-approval-item` 内）：

```html
<div class="agent-approval-feedback" id="agent-approval-feedback-<approvalId>" hidden>
  <label class="agent-approval-feedback-label" for="agent-approval-feedback-input-<approvalId>">拒绝并说明（可选）</label>
  <textarea class="agent-approval-feedback-input" id="agent-approval-feedback-input-<approvalId>"
            maxlength="500" rows="2" aria-label="拒绝说明（可选，最多 500 字）"
            aria-describedby="agent-approval-feedback-hint-<approvalId>"></textarea>
  <div class="agent-approval-feedback-meta">
    <span class="agent-approval-feedback-hint" id="agent-approval-feedback-hint-<approvalId>">留空表示普通拒绝；最多 500 字。</span>
    <span class="agent-approval-feedback-count" aria-live="polite">0 / 500</span>
  </div>
  <div class="agent-approval-feedback-actions">
    <button type="button" class="btn btn-ghost btn-sm agent-approval-feedback-cancel">取消</button>
    <button type="button" class="btn btn-primary btn-sm agent-approval-feedback-submit">拒绝并提交</button>
  </div>
</div>
```

- **提交**：`window.api.respondAgentApproval({ requestId, approvalId, decision: 'deny', feedback: text.trim() || undefined })`（`submitApproval(approvalId, 'deny', button, { feedback })` 扩展；**decision 仍是 `deny`**，不新增决定类型）；`feedback` ≤500 字符，空白 → 不传（=普通拒绝）。
- **取消**：`.agent-approval-feedback-cancel` 收起反馈区并把焦点还给 `.agent-approval-deny`（不提交）。
- **空白 = 普通拒绝**：直接点「拒绝并提交」且 textarea 为空 → 等同原「拒绝」。
- **状态**：提交中 `data-submitting="true"` → 禁用 textarea + 两个 feedback 按钮 + `aria-busy="true"`（沿用 `submitApproval` L3667-3673 的 `item.submitting` 机制）；成功后 item 移除（现有逻辑）；失败 error 显示在 `.agent-approval-error`，恢复按钮并留在原处。
- **次数**：`feedback` 只对 deny 生效；`allow_once` 无意见输入。

### 3.4 固定提示与模式差异提示

1. **固定提示 `.agent-approval-retention-note`**（每条 approval item 常显，放在 `.agent-approval-consent-note` 之后、`.agent-approval-mode-note` 之前）：
   - 文案（逐字，含分号）：`此操作每次都会单独询问；不会记住为会话/永久授权`
   - `<p class="agent-approval-retention-note">此操作每次都会单独询问；不会记住为会话/永久授权</p>`；`role="note"`。12px `--text-muted`。**每次**都显示（不因模式隐藏）。
   - 与现有 `.agent-approval-consent-note`（「此操作无法自动撤销。允许后仅执行这一次；拒绝则不会执行该操作，任务会继续。」）**并存，不替代**。
2. **全自动差异提示 `.agent-approval-mode-note[data-mode="full-auto"]`**（仅 `view.permissionMode === 'full-auto'`）：
   - 文案：`当前权限档为「全自动」：内置写文件、编辑文件与执行命令已自动放行（不再逐次确认，仍非沙箱，可访问工作区外与网络）；MCP 工具与其他工具仍需每次确认。`
   - `<p class="agent-approval-mode-note" data-mode="full-auto">…</p>`，warn 色（`--agent-warn` 文字/`--agent-warn-bg`）。
   - 触发理由：全自动只对内置 `write_file/edit_file/run_command` 生效（`permissions.evaluatePermissionMode`），审查卡片出来说明这张卡不受全自动影响（MCP/未知）。
3. **外部后端差异提示 `.agent-approval-mode-note[data-mode="external"]`**（`view.backend !== 'builtin'`）：
   - 文案（按权限档二选一，来自 `agent-v2.2-external-harness-arch.md` §3.6）：`外部引擎（{backendName}）使用自身的沙箱与审批策略：部分只读/安全命令可能自动执行；所有写/命令/额外权限请求都会走审批卡片；沙箱不保证读取边界。`
   - 只读档追加：`只读沙箱只限制写入/执行副作用，不保证限制读取范围；工作区外文件可能被读取，仅用于可信仓库。`
   - 外部后端 + full-auto：见 §4.4（选择器处禁用；不会出现全自动审批卡）。
4. **`data-mode` 取值**：`full-auto` | `external`；两者同时命中时显示 external 一条（外部为主）。默认（builtin+standard）**不显示**该 `<p>`（不占位）。
5. 位置：`.agent-approval-consent-note` → `.agent-approval-retention-note` → `.agent-approval-mode-note` →（invalid/error）→ actions。

### 3.5 信息不全的兜底 notice

- **判据**：`collectApprovalView().valid === false`（`agentUi.js` L3203-3214）或外部审批缺必填字段（`external_approval_incomplete`）。
- **行为**：**不弹审批卡片**、不调 `addApprovalItem`、不显示 `.agent-approval-invalid`；主进程 fail-closed 自动回 `decline`（外部见 §3.5 arch 312）。UI 在时间线 `.agent-notices` 里追一条 warning 级 notice：
  - DOM：`div.agent-notice.agent-notice-warn[data-code="approval_incomplete"]`，文本逐字：`无法展示完整信息，已拒绝该操作`
  - `agent-notice` 走既有 `syncNotices()` L1597-1616（`data-code` 已在 L1604 设 `notice.code`）。
- **实现位置**：`addApprovalItem()`（L3430-3447）开头调 `collectApprovalView` 前先判 `valid`——或 `syncApprovals`（L3456）在 `addApprovalItem` 前判；跳过 add + `Agent.pushNotice` 等效追加 `agent.notices.push({level:'warn',code:'approval_incomplete',message:'无法展示完整信息，已拒绝该操作'})` 后 `syncNotices`。
- 若既有 `.agent-approval-invalid` 已渲染（极端：数据中途变坏）→ 保留原状（原文案「审批信息不完整，无法确认。你可以拒绝此操作或停止运行。」）不删；但新流程优先「不弹卡 + notice」。
- 只发生一次：同一 `approvalId` 不重复 append（用 `agent.notices` 的 code+message 去重或 Set）。

---

## 4. 权限档一句话说明

### 4.1 三档一句话（唯一文案表，实现时逐字）

| 档位（`value`） | 选择器下拉文字 | 一句话说明（`#agent-permission-hint` 动态值） |
|---|---|---|
| `readonly` | 只读 | `只读：只读工具（读文件、列目录、搜索、抓网页）自动执行；写文件、执行命令直接拒绝，不弹审批。` |
| `standard` | 标准（默认） | `标准：读文件、搜索自动执行；写文件、执行命令、MCP 工具每次都会先问你。` |
| `full-auto` | 全自动 | `全自动：本会话内写文件、改文件、执行命令不再逐次确认；非沙箱，可访问工作区外与网络，无回滚；仅本会话有效。` |

- **同源**：full-auto 一句是 `FULL_AUTO_CONFIRMATION_FACTS`（`ipc.js` L66-72）的摘要，必须覆盖其要点：① 本会话内写文件/改文件/执行命令不再逐次确认 ② 提示注入风险/无人工拦截 ③ 非沙箱、可访问工作区外与网络 ④ 无回滚 ⑤ 仅本会话有效。**不得新增/改写承诺**（不写「安全」「受沙箱保护」等）。可选实现：`applyFullAutoConfirmationCopy(info)` L701 的 facts 生成，禁另写死一份。
- 摘要形式另加一句在 `#agent-permission-hint` 的 `title`（悬浮）全文可含「详见开启全自动确认弹窗」。
- 三句为**状态感知**：`syncPermissionUi()`（L603-636）里设置 `hint.textContent = AGENT_PERMISSION_DESCRIPTIONS[mode]`，`hint.dataset.permissionMode = mode`。`#agent-permission-hint` 的显示条件（`syncAgentEntryUi` L562-577：`!guideVisible`）不变。
- 状态行（`.request-status-phase`）追加 ` · 权限：只读|标准|全自动`；`applyProcessPermission`（L1013-1025）`title` 用上面同句。
- 审批卡片：`<p class="agent-approval-permission-note" data-permission-mode="...">当前权限档：{档名} —— {上表一句}</p>`；每条 item 常显、在 retention-note 之前（见 §1.2 的插入）。
- 不要改写 v2.1.1 现有 toast 文案 / 下拉 option 文本；`#agent-permission-control` 的 `aria-label` 由「Agent 权限档位：标准（默认）」保持（`syncPermissionUi` L631）。

### 4.2 外部后端禁用全自动

- 数据源：`chat.backend`（缺省 `'builtin'`，见 `agent-v2.2-external-harness-arch.md` §3.1 L153）；`isExternalBackend(chat)` = `!!chat && chat.backend && chat.backend !== 'builtin'`。
- **选择器**：`#agent-permission-mode option[value="full-auto"]` 置 `disabled`，文字改 `全自动（外部后端不可用）`；**不选**（若当前 `full-auto` 值 → 强制 `standard`，并 `syncPermissionUi`）；在 `#agent-permission-hint` 前/内显示原因行：`外部后端暂不支持全自动：如需无人值守请使用内置 Agent 的全自动，或切换权限档。`
- **`#agent-permission-hint` 的 external 一句话替代**：`外部后端：权限档只映射只读/标准；全自动不可用。只读不保证限制读取范围（工作区外文件可能被读取）；标准下所有写/命令/额外权限请求都会走审批卡片。`
- **审批卡片**：`data-mode="external"` 差异行（§3.4-3）已说明；` `.agent-approval-permission-note` 用 external 映射句。
- **不出现** full-auto 确认弹窗（无法到达）；若旧状态 `chat.permissionMode==='full-auto'` 且 chat.backend 改外 → 自动降 standard + 现有 toast「已切换为标准…」可复用。
- 文案逐字表：`全自动（外部后端不可用）`、`外部后端暂不支持全自动：如需无人值守请使用内置 Agent 的全自动，或切换权限档。`

---

## 5. 现有 DOM / id 清单与新增建议

### 5.1 现有可复用的（v2.1.1，不改）

- **审批**：`#agent-approval-modal`、`#agent-approval-title`、`#agent-approval-desc`、`#agent-approval-count`、`#agent-approval-stop-btn`、`#agent-approval-list`、`.agent-approval-item[data-approval-id][data-call-id][data-risk][data-submitting]`、`.agent-approval-summary[data-field="summary"]`、`.agent-approval-seq[data-field="confirmSeq"]`、`.agent-approval-item-head`、`.agent-risk-badge[data-risk]`、`.agent-approval-tool`、`.agent-approval-purpose`、`.agent-approval-fields/.agent-approval-field[data-field]`、`.agent-approval-path/-path-small/.agent-approval-relpath/.agent-approval-command/.agent-approval-cwd/.agent-approval-url/.agent-approval-server/.agent-approval-mcp-tool`、`.agent-approval-preview[data-kind]`、`.agent-approval-snippet(-title/-pre/-note) .agent-approval-impact .agent-approval-consent-note .agent-approval-invalid .agent-approval-error`、`.agent-approval-actions .agent-approval-deny .agent-approval-allow`、`.agent-approval-footer .agent-approval-footnote`
- **权限**：`#agent-permission-control`、`#agent-permission-mode`、`.agent-permission-select`、`.agent-permission-label`、`#agent-permission-hint`、`.agent-process-permission[data-permission-mode]`、`#agent-full-auto-banner`/`-text`/`-revert`、`#agent-full-auto-modal`/`-title`/`-desc`/`-facts`/`-cancel`/`-confirm`、`.chat-area[data-permission-mode]`
- **时间线**：`.agent-timeline`、`.agent-notices`、`.agent-notice[data-level][data-code]`、`.agent-process`、`.agent-process-head/...`、`.agent-step*`、`.agent-tool-card*`、`.agent-run-record`、`.agent-pause-*`、`.request-status*`、`.sr-only`

### 5.2 新增命名建议（v2.2）

| 新元素 | 位置 | class / id / data |
|---|---|---|
| todo 宿主 | `.agent-timeline` 的 notices 后 | `.agent-todo-host`（`hidden`） |
| todo 面板 | host 内 | `details.agent-todo-panel[data-todo-count]`、`summary.agent-todo-head`、`.agent-todo-caret`、`.agent-todo-icon`、`.agent-todo-title`、`.agent-todo-stats`、`ol.agent-todo-list#agent-todo-list-<runid>`、`li.agent-todo-item[data-status][data-todo-id]`、`.agent-todo-status-icon`、`.agent-todo-text` |
| 为什么询问 | item-head 之后 | `p.agent-approval-reason[data-field="reason"][data-source="reason|derived"]`（沿用 `agent-approval-purpose` 副 class）、`.agent-approval-reason-icon/-label/-text/-origin` |
| 动作摘要 | fields 中，完整命令前 | `.agent-approval-command-actions[data-field="commandActions"]`、`.agent-approval-command-action-list`、`.agent-approval-command-action` |
| 拒绝反馈 | actions 之后 | `.agent-approval-feedback#agent-approval-feedback-<approvalId>`（hidden）、`.agent-approval-feedback-label`、`textarea.agent-approval-feedback-input#agent-approval-feedback-input-<id>[maxlength=500]`、`.agent-approval-feedback-hint`、`.agent-approval-feedback-count[aria-live]`、`.agent-approval-feedback-actions`、`.agent-approval-feedback-cancel`、`.agent-approval-feedback-submit` |
| 固定提示 | consent-note 之后 | `.agent-approval-retention-note` |
| 模式提示 | retention-note 之后 | `.agent-approval-mode-note[data-mode="full-auto|external"]`、`.agent-approval-permission-note[data-permission-mode]` |
| 权限一句话 | 原 `#agent-permission-hint`（id 不变） | `data-permission-mode`、`aria-live="polite"` |

---

## 6. 深浅主题与 CSS 变量约定

- **新样式并入 `src/assets/css/agent.css` 的 v2.2 区块**（不新建样式文件；不改 `variables.css` / `agent.css` 原有 token）。全量走现有变量（`agent.css` L3-37 的 `--agent-ok/-warn/-error/-info/-neutral` 及 `-bg/-border` 变体、`--agent-code-bg`、`--agent-focus-ring`、`--agent-modal-backdrop`、`--agent-modal-shadow`、`--agent-popover-shadow`、`--text-primary/secondary/muted`、`--bg-surface(-elevated)`、`--border-subtle`、`--radius-sm`）。**不新增 hex**；`body.light-theme` 的覆盖（agent.css L39-73）自动生效，深浅主题逐图/逐值验收。
- 建议 CSS 提纲（核心规则，类名同上）：

```css
.agent-todo-host[hidden] { display: none !important; }
.agent-todo-panel { border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--bg-surface); }
.agent-todo-head { display: flex; align-items: center; gap: 6px; padding: 8px 12px; font-size: 12px; cursor: pointer; list-style: none; }
.agent-todo-head::-webkit-details-marker { display: none; }
.agent-todo-panel[open] > .agent-todo-head .agent-todo-caret { transform: rotate(90deg); }
.agent-todo-caret { transition: transform .15s ease; color: var(--text-muted); }
.agent-todo-stats { margin-left: auto; color: var(--text-muted); font-size: 11px; }
.agent-todo-list { list-style: none; margin: 0; padding: 4px 12px 10px; display: flex; flex-direction: column; gap: 2px; }
.agent-todo-item { display: flex; align-items: flex-start; gap: 8px; font-size: 12.5px; line-height: 1.55; }
.agent-todo-status-icon { flex-shrink: 0; margin-top: 2px; }
.agent-todo-item[data-status="completed"] .agent-todo-text { text-decoration: line-through; color: var(--text-muted); }
.agent-todo-item[data-status="completed"] .agent-todo-status-icon { color: var(--agent-ok); }
.agent-todo-item[data-status="in_progress"] .agent-todo-status-icon { color: var(--agent-info); }
.agent-approval-reason { margin: 6px 0 0; display: flex; gap: 5px; font-size: 13px; line-height: 1.55; color: var(--text-primary); }
.agent-approval-reason-label { font-weight: 600; flex-shrink: 0; }
.agent-approval-reason-origin { color: var(--text-muted); font-size: 11px; margin-left: 4px; }
.agent-approval-command-actions { margin: 0; } .agent-approval-command-action-list { list-style: none; display: flex; flex-wrap: wrap; gap: 4px; margin: 0; padding: 0; }
.agent-approval-command-action { padding: 1px 6px; border: 1px solid var(--border-subtle); border-radius: 999px; background: var(--bg-surface-elevated); font-size: 11.5px; }
.agent-approval-retention-note { margin: 8px 0 0; font-size: 12px; line-height: 1.5; color: var(--text-muted); }
.agent-approval-mode-note { margin: 8px 0 0; padding: 7px 9px; border: 1px solid var(--agent-warn-border); border-radius: var(--radius-sm); background: var(--agent-warn-bg); font-size: 12px; line-height: 1.55; }
.agent-approval-mode-note[data-mode="external"] { border-color: var(--agent-info-border); background: var(--agent-info-bg); }
.agent-approval-feedback { margin-top: 10px; padding: 8px 10px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--bg-base); }
.agent-approval-feedback-input { width: 100%; min-height: 44px; resize: vertical; font: inherit; font-size: 12.5px; padding: 6px 8px; color: var(--text-primary); background: var(--bg-surface); border: 1px solid var(--border-subtle); border-radius: 4px; }
.agent-approval-feedback-count { color: var(--text-muted); font-size: 11px; }
.agent-approval-permission-note { margin: 8px 0 0; font-size: 12px; color: var(--text-secondary); }
```

- 现有 `.agent-approval-purpose` CSS（`agent.css` L820-826）保持兼容：新类可落同样 margin/字号；若改写则保持 `data-source="derived"` 的 origin 小字。
- 局部强调：full-auto 的 `.agent-process-permission[data-permission-mode="full-auto"]` 仍用 fallback neutral（L1444-1448），v2.2 不改。

---

## 7. 键盘、焦点与无障碍

### 7.1 既有（保持，不回归）

- 审批弹窗打开：`openApprovalModal()` L3495-3511 加 document capture `keydown`/`focusin` 监听（L3508-3510）；`focusFirstApprovalControl()` L3513-3520 先聚焦 `.agent-approval-deny`；`getModalFocusable()` L3522-3527 的 Tab 循环由 `handleModalKeydown()` L3529-3557 处理；`focusAfterApprovalClose()` L3564 恢复原焦点。
- **Esc 语义**：`handleModalKeydown()` L3531-3536 对 `Escape` 只 `preventDefault + stopPropagation + stopImmediatePropagation` 后 `return` —— **不关闭、不决定**（避免误触）；此语义保持不变。底部 footnote（`index.html` L626）已有「按 Esc 或点击空白处不会关闭本窗口」。
- `getModalFocusable()` 的 selector 已包含 `textarea:not([disabled])`、`input:not([disabled])`、`button:not([disabled])` → 新增 textarea/button 自然进入 Tab 环（无需改）。

### 7.2 新增交互的键盘约定

| 控件 | 行为 |
|---|---|
| `.agent-todo-head`（`summary`） | 原生 details：Enter/Space 折叠/展开；Tab 可达；无需自写 keydown |
| `.agent-approval-reason` | 纯文本，不抢焦点（`aria-hidden` 的图标） |
| `.agent-approval-deny` 展开反馈 | 首次 Enter/Space 只展开（不提交）→ 焦点移到 textarea；`aria-expanded` 同步；`aria-controls` 指 feedback id |
| 反馈 textarea | Enter 换行；**Ctrl/Cmd+Enter 提交**（可加，按工程便利）；Esc 若反馈展开 → 收起反馈、焦点回 `.agent-approval-deny`、不提交（第一次），未展开 → 无动作（由既有 Esc 语义兜底）；`maxlength=500` 原生限长 + counter `aria-live="polite"` |
| `.agent-approval-feedback-cancel` | 收起反馈并还焦点 `.agent-approval-deny` |
| `.agent-approval-feedback-submit` | 提交 `deny` + feedback；空白→普通拒绝；提交期间 disabled（`data-submitting=true` + `aria-busy`） |
| Tab 顺序 | summary → 原有 fields 内可聚焦（复制按钮）→ actions deny →（若 feedback 展开）textarea → 取消 → 提交 → allow；由既有 `handleModalKeydown` 环收口 |
| 关闭后焦点 | 仍由 `focusAfterApprovalClose()` L3564 还原 |

### 7.3 aria / 语义

- 审批弹窗：`#agent-approval-modal` `role=dialog aria-modal=true aria-labelledby=agent-approval-title aria-describedby=agent-approval-desc`（index.html L611-613 已）。新增 feedback 的 textarea `aria-label="拒绝说明（可选，最多 500 字）"`，`aria-describedby` 指 hint。
- `.agent-approval-reason` 用 `<p data-field="reason">`（无需 role）；`.agent-approval-reason-origin` 小字可 `title="此说明由工具名与目标派生，不是模型说明"`。
- `.agent-approval-command-actions`：`<ul aria-label="动作摘要">`；chips 为 `<li>`。
- `.agent-approval-retention-note` `role="note"`；`.agent-approval-mode-note` `role="note"`。
- todo：`details/summary` 原生语义；`ol` 列表；每条 `li` 内的 `.sr-only` 状态词（§2.2）；`.agent-todo-status-icon` 一律 `aria-hidden="true"`；`aria-live` 不用于整列表（避免每次更新全读）——可只在 `.agent-todo-stats` 放 `aria-live="polite"`（可选）。
- `#agent-permission-hint` `aria-live="polite"`（值随 select 变更读出）；`#agent-permission-control aria-describedby="agent-permission-hint"`。
- 错误 `.agent-approval-error` 已 `role=alert`（L3406-3408）；新 notice 走 `.agent-notice`（父 `.agent-notices` 有 `aria-live=polite` L937-938）。

---

## 8. 状态矩阵

### 8.1 todo 清单

| 状态 | 触发 / 判据 | UI 表现 |
|---|---|---|
| 空 | 无 `todos`（undefined / [] / not field） | `.agent-todo-host hidden`，**不显示面板**（不显示「暂无」） |
| 正常（1–12 项） | `agent-todo` 事件 / `agent.todos` | `details.agent-todo-panel[open]`，stats `x / N 已完成`，3 态图标 + 完成划线 |
| 超限（>12 项） | `todo_write` 校验失败：主进程 `invalid_arguments` → 不发 `agent-todo` | 不更新：**保留上一版清单**；不显示错误 toast（错误在 tool-result 返模型，`AGENT_ERROR_COPY.invalid_arguments`） |
| 多 `in_progress`（>1） | 同上（主进程拒绝整次更新） | 同上；若脏数据抵达，视图只把第一个当 in_progress，其余降 pending |
| 单条 >200 字 | 同上 | 不更新；若脏到达 → 文本截 200 + `…` |
| 实时 | `todo_write` → `agent-todo` → `updateSteps` | 同一条消息内面板就地更新（不重置折叠状态） |
| 历史还原 | `message.agent.todos` | `appendHistoryTimeline` 渲染（答案后、过程前），默认展开 |
| 运行中 | 任意 active request | 面板随更新重绘；只有 summary 折叠可点（只读，无 checkbox/按钮） |
| 外部后端 | `chat.backend !== 'builtin'` | 无 todo（内置工具独有；外部引擎自己的 plan 不映射） |

### 8.2 审批卡片 / 权限档

| 状态 | 触发 / 判据 | UI 表现 |
|---|---|---|
| 默认 standard（builtin） | `permissionMode=standard`、`backend=builtin` | 无 mode-note；permission-note 用 standard 一句；retention-note 常显 |
| 全自动（builtin） | `permissionMode=full-auto` | `.agent-approval-mode-note[data-mode=full-auto]`（见 §3.4-2）；permission-note full-auto 一句 |
| 外部后端 | `backend!=='builtin'` | mode-note external + 权限档选择器 full-auto disabled `全自动（外部后端不可用）` + 原因行（§4.2）；无 full-auto 确认窗 |
| 外部后端 + 只读 | `backend!=='builtin'`、`permissionMode=readonly` | 追加「只读沙箱只限制写入/执行副作用，不保证限制读取范围…」句 |
| 有 reason | `approval.reason` 非空 | `.agent-approval-reason[data-source=reason]`，不显示 origin |
| 无 reason | 空 | `.agent-approval-reason[data-source=derived]` 显示 `view.purpose` + `来自工具与目标` |
| 有 commandActions | 非空数组 | fields 中「动作摘要」chips（≤6 + 还有 N 项） |
| 无 commandActions | 空/解析失败 | 不渲染 field（不伪造） |
| 拒绝反馈展开 | 点 `.agent-approval-deny` | `.agent-approval-feedback` 显示、textarea focus、aria-expanded=true |
| 反馈提交中 | `data-submitting=true` | 全部按钮/textarea disabled；`aria-busy=true`；文案「正在提交…」 |
| 反馈留空 | textarea.trim()='' | 普通 deny（不带 feedback） |
| 信息不全 | `view.valid===false` | 不弹卡 → `.agent-notice-warn[data-code=approval_incomplete]`「无法展示完整信息，已拒绝该操作」 |
| 无工作区 | `hasWorkspace=false` | 选择器 `full-auto` option disabled `全自动（需先选工作区）`（现有 L629） |
| 允许后 | 既有 `submitApproval` 后 item 移除 | 同 v2.1.1；无新状态 |

---

## 9. Mockup 计划

沿用 `docs/mockups/v2.1/` 的渲染方式（Electron 隐藏窗口 `capturePage`，1280×800 深色，场景 `mockup.html?scene=NN`）：

```
docs/mockups/v2.2/
├── README.md                  场景说明与复现命令
├── 01-todo-panel-live.png …   8 张 1280×800
└── src/
    ├── mockup.html            场景数据 + 模板，?scene=01…08
    ├── mockup.css             v2.2 展示性调整（复用 v2.1 的）
    ├── render-mockups.cjs     copy docs/mockups/v2.1/src/render-mockups.cjs（SCENES 列表改）
    └── css/ fonts/ vendor/    从 docs/mockups/v2.1/src 复制（含新增的 v2.2 样式块）
```

**要画的状态（建议 8 张，全部 1280×800）**：

| 文件 | 场景 | 必须出现的元素 |
|---|---|---|
| `01-todo-panel-live.png` | 活跃运行中的时间线：todo 面板展开（上方）+ `.agent-process`（下方） | 5 条 todo：2 completed（划线）/1 in_progress（高亮 icon）/2 pending；stats「2 / 5 已完成」；`.agent-todo-caret` 展开态 |
| `02-todo-panel-history-collapsed.png` | 历史消息还原：`.agent-answer` → 折叠的 todo 面板 → 折叠的执行过程 → 运行记录 | 折叠态 `details` 无 list；stats 可见；答案在上 |
| `03-approval-reason-command-actions.png` | 命令审批卡（标准档） | 「为什么询问」reason（非派生，无 origin）；「动作摘要」chips（读取 package.json / 搜索 src / 执行构建）；完整命令；cwd；impact；consent；retention note；actions |
| `04-approval-deny-feedback.png` | 同一卡点「拒绝」后展开反馈 | textarea 已填示例（如「不要改测试文件，先看 src/auth/login.js」）、`24 / 500` 计数、取消/拒绝并提交、aria-expanded |
| `05-approval-reason-derived.png` | 无 reason 的降级行 | `data-source="derived"` 的 `.agent-approval-reason` + `来自工具与目标` 小字；其它结构同上 |
| `06-approval-mode-fullauto-note.png` | 全自动档下的审批卡（MCP 审批示例） | `.agent-approval-mode-note[data-mode=full-auto]` 全句 + `agent-approval-permission-note` 全自动一句 |
| `07-approval-mode-external-and-readonly.png`（或拆两张） | 外部后端 + readonly 差异提示 + 权限档选择器 full-auto 禁用 | mode-note external；`全自动（外部后端不可用）` option 禁用；原因行 `#agent-permission-hint` external |
| `08-permission-modes-and-incomplete-notice.png`（或拆 `08a/08b`） | 权限档三态选择器+一句话（3 组）；信息不全 notice | 三档 `#agent-permission-hint` 文本；`.agent-notice.agent-notice-warn[data-code=approval_incomplete]`「无法展示完整信息，已拒绝该操作」时间线；无审批卡 |
| `09-todo-limits-empty.png`（可选） | 空态（无面板）与超限（不更新保留上一版）的对照说明图 | 只有注释/标注，不必强制 |

- 每张逐张 `read_image` 检查文字清晰无溢出；`render-mockups.cjs` 断言 size 1280×800 并打印各容器 scrollHeight。
- 样图是「设计示意」：示例数据（todo 文本、reason、commandActions）为虚构；不改真实 src。
- 若实现先于样图：先按本规格实现，待 UI 走查时补拍；本文只列计划（本轮只写文档，不出图）。

---

## 10. 验收对照（UI 部分）与待确认

| 来源 | 验收点 | 本文落点 |
|---|---|---|
| borrowed §2 阶段 A | todo 3–8 条、pending/in_progress/completed、可折叠、实时、历史还原 | §2.2-2.5 |
| borrowed §2 阶段 A | 不改审批弹窗/步骤卡片；不阻塞不审批 | §1.1、§2.4 |
| borrowed §5 | 审批卡片始终展示工具名/操作类型/目标/关键参数/影响/原因/diff | §1.2、§3.1-3.4 |
| borrowed §5 | 缺必填信息不弹窗、不执行 | §3.5 |
| borrowed §5 | 拒绝反馈可被模型看到、仍只有 allow_once/deny | §3.3 |
| borrowed §5 | 不引入会话/永久授权，固定提示 | §3.4-1 |
| borrowed §6 v2.2 | 每档 UI 文案与行为一致；外部后端全自动禁用并说明 | §4.1-4.2 |
| borrowed §6 v2.2 | readonly 强校验/工作区绑定/重置不回归 | §4.2（保持现有 `syncPermissionUi` L617-623 的 full-auto 无工作区回退） |

**待确认/实现约定（不阻塞文档）**：
1. `approval.reason` 的字段名沿用 `docs/agent-v2.2-external-harness-arch.md` §3.5-4（`reason`），内置工具由模型 `purpose` → 主进程 `purpose`/`reason` 的接线由后端定；UI 同时兼容 `approval.reason` 与旧 `purpose`。
2. `commandActions` 的元素形状（string 还是 `{label/text}`）以主进程定稿为准；本文的 `normalizeCommandActions` 兼容两种。
3. `chat.backend` 字段按 external-harness-arch §3.1（`'builtin' | 'codex-cli'`）；在外部后端选择 UI 未上线前该字段恒为 `builtin`，所有 external 文案不会出现。
4. `todo_write` 上限的 exact 错误文案以主进程为准；UI 只兜底不显示。
5. `todo.explanation` 本轮**不展示**（只存）——避免额外设计；如产品要展示，放 `.agent-todo-explanation` 于列表下方，下个迭代再定。
6. `sandboxMode` 本轮不单独做 UI（v2.3 预设重构才引入）；v2.2 最小项只用 `permissionMode` + `backend` 两字段。
