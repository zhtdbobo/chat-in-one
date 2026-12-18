# chat-in-one v2.2 UI 走查报告（todo 清单 · 审批交互打磨 · 权限档说明）

- 日期：2026-12-19 · 走查人：UI 工程师 · HEAD `9ffc75d`（M3 已提交）
- 依据：`docs/ui-v2.2-spec.md`（§2 todo、§3 审批打磨、§4 权限档、§7 键盘/aria、§8 状态矩阵）、`docs/agent-v2.2-m3-notes.md`、`docs/agent-m2-notes.md`
- 方法：读 `src/js/agentUi.js`、`src/assets/css/agent.css`、`index.html` 后，用临时 Electron 隐藏窗口（真实 `index.html` + `preload.js` + 主进程 `setupIpcHandlers()`，隔离 `userData`）通过 `agent-event` 通道驱动三块界面，做 DOM 断言 + 计算样式断言 + 1280×800 截图（深色 9 张、浅色 1 张）；另跑了 `npm test -- --ci --runInBand` 与 `npm run test:electron`。

**结论**：三块界面的主流程与主要状态均已落地（todo 面板 3 态/折叠/>8 折叠/清空、审批卡 reason/commandActions/超时/风险提示/拒绝反馈/外部差异提示、权限档外部禁用），结构以 M3 实现为准、与规格存在若干**口径偏差**；发现 **6 个 UI 缺陷（1 高、4 中、1 低）已修**，**8 个低优先/偏差项未改**。修复后 Jest 40 套件 / 556 项全过、`test:electron` 通过、走查脚本 15 项断言全过。

## 1. 逐项核对

### 1.1 todo 只读清单面板

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 位置：在 `.agent-process-body` 内、步骤之前（非规格的 `.agent-notices` 后 `.agent-process` 前独立宿主） | 符合实现（偏差 D-01） | 实测 `panelInProcessBody=true`、无 `.agent-todo-host`；历史消息答案在 process 前，面板在 process body 内 |
| 2 | 结构：`details.agent-todo-panel[data-field="todoPanel"][data-count]` → `summary.agent-todo-head`（`.agent-todo-title`「待办清单」+ `.agent-todo-count`「共 5 项」）→ `ul.agent-todo-list` → `li.agent-todo-item[data-status][data-todo-id]`（`.agent-todo-mark` ✓/◐/○ + `.agent-todo-text`，完成项 `<s>` + 划线） | 符合实现（偏差 D-02） | DOM 实测 5 项 statuses `completed,completed,in_progress,pending,pending`；marks `✓,✓,◐,○,○`；completed 计算样式含 `line-through` |
| 3 | 实时更新 + 保持折叠状态 | 符合 | 折叠后发第二次 `agent-todo`：`open=false` 保持，statuses 已更新为 3 completed |
| 4 | >8 条默认折叠、标题「共 N 项，展开」 | 符合 | 10 项实测 `open=false`、`data-count=10`、文案「共 10 项，展开」 |
| 5 | 空列表：隐藏/移除面板，无「暂无」占位 | 符合 | `agent-todo` 空 items → 面板移除，process 文本无「暂无」 |
| 6 | `todo_write` 不画普通工具卡 | 符合 | 无 `.agent-tool-card[data-tool="todo_write"]`；面板在 process body 首位 |
| 7 | explanation 展示 | 符合实现（偏差 D-03） | 规格 §10-5 写不展示，实现已展示（`.agent-todo-explanation[data-field="todoExplanation"]`），文案正确 |
| 8 | 历史还原 | 符合 | 构造 `message.agent.todos` 重渲染：答案 → process（含面板）→ 运行记录；`runRecord` 存在 |
| 9 | 视觉：面板边框、进行中标记颜色 | **不符 → 已修（U-01）** | 修复前实测 `.agent-todo-panel` border `0px none`（`var(--agent-border, var(--border-color))` 两个变量都未定义）；修复后 `1px solid rgba(51,65,85,0.25)`，进行中标记由 `rgb(248,250,252)` 变为 `rgb(96,165,250)` |
| 10 | 外部后端 | 符合 | 外部 run 不提供 `todo_write`（工具只在 builtin 注册表），UI 无 todo 面板 |

### 1.2 审批交互打磨

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 11 | 「为什么需要这一步」行（模型 reason） | 符合实现（偏差 D-04） | 实测 `p.agent-approval-reason`（无 `data-field`/`data-source`）文案「为什么需要这一步：运行测试确认修复没有回归」；降级时「编辑文件：src/login.js（根据工具与目标推断）」 |
| 12 | 原 purpose 行与 reason 行 | **不符 → 已修（U-03）** | 修复前卡片同时渲染 `.agent-approval-purpose`（「执行命令：…」）与 `.agent-approval-reason`，内容重复；修复后仅当无 reason 时回退显示 purpose（`agentUi.js` L3516） |
| 13 | 动作摘要 | 符合实现（偏差 D-05） | `.agent-approval-command-actions[data-field="commandActions"]` + `.agent-approval-command-action` chips（「运行测试」「递归删除」），放在 fields 末尾（完整命令/工作目录/超时之后，非规格的「完整命令前」） |
| 14 | 完整命令、cwd、超时、风险提示 | 符合 | 字段 `工作区/操作类型/完整命令/工作目录/超时(60000 ms)`；`.agent-approval-risk-tags[data-field="riskTags"]` 文案「风险提示（启发式，未拦截）：recursive_delete」 |
| 15 | 「每次都会单独询问」固定提示 | 符合实现（偏差 D-06） | 合并在 `.agent-approval-consent-note`（「此操作每次都会单独询问；不会记住为会话或永久授权。此操作无法自动撤销。…」）与底部 footnote；无独立的 `.agent-approval-retention-note` |
| 16 | 拒绝并说明 | 符合实现（偏差 D-07） | `<details class="agent-approval-feedback">` + `summary`「拒绝并说明原因（可选）」+ `textarea.agent-approval-feedback-input[data-field="feedback"][maxlength="500"]`；无规格的展开/取消/提交按钮、计数、`aria-expanded`；textarea 初始折叠（`details` 关闭） |
| 17 | 拒绝提交 | 符合 | 填说明后点 `.agent-approval-deny` → 捕获 payload `{decision:'deny', feedback:'不要改测试文件，先看 src/auth/login.js'}`；空值=普通拒绝 |
| 18 | 反馈输入框外观（深色） | **不符 → 已修（U-02）** | 修复前 textarea 无背景/颜色规则，深色主题实测 `color rgb(0,0,0)`、`background rgb(255,255,255)`（白底黑字）；修复后 `rgb(248,250,252)` / `rgb(30,31,38)` + 边框 + focus ring（`agent.css` L1495） |
| 19 | 外部引擎审批差异提示 | 符合实现（偏差 D-08） | 实测 `[data-field="engineBadge"]`=「Codex」、`[data-field="externalNote"]`=「外部引擎（Codex）审批：仅本次有效；其沙箱策略与自带 Agent 不同，部分操作可能不弹卡；不保证读取范围。」；无 `.agent-approval-mode-note` / `.agent-approval-permission-note` |
| 20 | 外部提示条/徽标视觉 | **不符 → 已修（U-01 同因）** | 修复前 `.agent-approval-engine-badge` 边框 `0px none`（未定义变量）；修复后 `1px solid` + info 色底/字；`.agent-approval-external-note` 无样式，已补 info 提示条（`agent.css` L1491） |
| 21 | 信息不全兜底 | 符合实现（偏差 D-09） | 缺必填字段的审批仍弹出卡片并显示 `.agent-approval-invalid`「审批信息不完整，无法确认。你可以拒绝此操作或停止运行。」，不显示「允许一次」，无 `.agent-notice[data-code="approval_incomplete"]`（主进程侧外部缺信息走 `external_approval_incomplete` notice 自动拒绝） |
| 22 | 失败重试文案 | 符合 | 代码核对 + 单测覆盖（`agent-todo.test.js`「提交失败不代表已拒绝…可重试或停止运行」） |
| 23 | Esc 不关闭审批弹窗 | 符合 | 实测 Esc 后 `modalOpen=true`、焦点仍在拒绝按钮 |
| 24 | Tab 焦点环 | **不符 → 已修（U-04）** | 修复前 `getModalFocusable()` 把折叠 `<details>` 内的 textarea 计入焦点环（实测 `focusWhenClosed=false` 但仍被列出）；修复后折叠时仅 `summary` 可聚焦、展开后 textarea 进入焦点环 |
| 25 | 审批弹窗 aria | 符合 | `role=dialog aria-modal=true aria-labelledby/aria-describedby`；textarea 有 placeholder/maxlength；无 `aria-label`（低优先 L-01） |

### 1.3 权限档一句话说明

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 26 | `#agent-permission-hint` 随档位动态一句话 | **不符 → 已修（U-05）** | 修复前静态文案「读文件和搜索自动执行，写文件、执行命令必先问你」永不变化，也无 `data-permission-mode`/`aria-live`；修复后 `syncPermissionUi()` 写入三档一句（标准/只读/全自动）与外部句，`index.html` 加 `aria-live="polite"`、`#agent-permission-control` 加 `aria-describedby="agent-permission-hint"`（`agentUi.js` L672-684） |
| 27 | 外部后端：标准/全自动禁用 + 说明 | 符合实现（偏差 D-10） | 实测选项：只读可用；`标准（外部引擎待验证）` disabled；`全自动（外部引擎不支持）` disabled；select 强制 `readonly`；提示句「外部引擎仅开放只读权限（标准/全自动不可用）；不保证限制读取范围（工作区外文件可能被读取）。」；MCP 选择器隐藏 |
| 28 | 全自动警示条 + 过程徽标 | 符合 | 实测切 full-auto：`bannerHidden=false`、select=full-auto、`.agent-process-permission[data-permission-mode="full-auto"]`=「全自动」；切 readonly 时徽标「只读」、banner 隐藏 |
| 29 | 无工作区禁用全自动 | 符合（代码核对） | `fullOption.disabled = !hasWorkspace || externalBackend`，文案「全自动（需先选工作区）」（agent-loop e2e 覆盖） |
| 30 | 深/浅主题 | 符合（修 U-01/U-02 后） | 深色截图 01–08/10、浅色截图 09；修复后 todo 边框、进行中标记、chip 边框、feedback 输入框在深浅主题均有正确 token |

## 2. 缺陷清单

### 已在本次修复（改 `src/assets/css/agent.css`、`src/js/agentUi.js`、`index.html`）

| ID | 严重级 | 位置 | 问题与复现 | 修复 |
|---|---|---|---|---|
| **U-01** | **中** | `src/assets/css/agent.css` L1479/1489/1490 | `.agent-todo-panel`、`.agent-approval-command-action`、`.agent-approval-engine-badge` 引用 `var(--agent-border, var(--border-color))`，两个变量全仓未定义 → 计算样式 `border: 0px none`，todo 面板与动作 chips 无边框、引擎徽标无边框；`--agent-accent` 同样未定义 → 进行中 todo 标记回退为白色 | 改用现有 `--border-subtle`；进行中标记用 `--agent-info`；chips 补 `--bg-surface-elevated` 底；引擎徽标改 info 边框/底色 |
| **U-02** | **高（深色不可读）** | `src/assets/css/agent.css` L1495 | `.agent-approval-feedback-input` 只有宽高，无颜色/背景/边框 → 深色主题下是浏览器原生白底黑字（实测 `color rgb(0,0,0)`、`bg rgb(255,255,255)`），与弹窗深色面板割裂 | 补 `color/background/border/font/min-height/padding/resize` 走主题 token，加 `:focus-visible` ring |
| **U-03** | **中** | `src/js/agentUi.js` `createApprovalItem()` | 同时渲染 `.agent-approval-purpose` 与 `.agent-approval-reason`，两行内容重复（purpose 是 reason 的前缀） | 仅 `view.purpose && !view.reason` 时渲染 purpose 行（reason 已含 purpose/模型说明） |
| **U-04** | **中（可访问性）** | `src/js/agentUi.js` `getModalFocusable()` | 折叠的 `<details class="agent-approval-feedback">` 内 textarea 仍被算进 Tab 焦点环（实测 `getClientRects().length>0`） | 过滤 `closest('details:not([open])')` 内非 `SUMMARY` 元素 |
| **U-05** | **中** | `src/js/agentUi.js` `syncPermissionUi()`、`index.html` L119/202 | 权限档一句话说明从未随档位更新（规格 §4.1/§4.2），`#agent-permission-hint` 无 `aria-live`/`data-permission-mode`、`#agent-permission-control` 无 `aria-describedby` | 在 `syncPermissionUi()` 写三档一句 + 外部句并设 `data-permission-mode`；index.html 加 `aria-live="polite"` 与 `aria-describedby` |
| **U-06** | **低** | `src/assets/css/agent.css` | `.agent-approval-risk-tags` 无样式（与 impact 同字号同色，未突出「风险提示」） | 补 `margin/font-size/line-height/color: var(--agent-warn)` |

### 未修（低优先 / 与规格口径偏差，建议后续处理）

| ID | 严重级 | 位置 | 问题 |
|---|---|---|---|
| L-01 | 低（可访问性） | `agentUi.js` feedback textarea | 无 `aria-label`（仅 placeholder）、无字数计数 live region；折叠 `<details>` 展开后焦点不自动进入 textarea |
| L-02 | 低 | `agentUi.js` `.agent-approval-reason` | 无 `data-field="reason"`/`data-source`，降级说明没有独立「来自工具与目标」小字（文案里是「（根据工具与目标推断）」） |
| L-03 | 低 | `agentUi.js` todo 面板 | 无 `aria-controls`/`sr-only` 状态词；折叠按钮是原生 `summary`（可键盘操作）；`data-todo-id` 使用模型 id（已 `textContent`，无注入风险） |
| L-04 | 低 | 规格 §3.3/§7.2 | 规格的「拒绝」首次点击展开反馈、`aria-expanded`、计数/取消/提交按钮未实现（实现是 `<details>` 自带展开） |
| L-05 | 低 | 规格 §3.5 | 信息不全兜底走卡片内 `.agent-approval-invalid` 而非「不弹卡 + `.agent-notice-warn[data-code=approval_incomplete]`」；外部侧另有 `external_approval_incomplete` notice |
| L-06 | 低 | 规格 §3.4 | 独立 `.agent-approval-retention-note` 与 `.agent-approval-mode-note` 未实现，文案合并在 consent-note / externalNote |
| L-07 | 低 | `agentUi.js` 状态行 | `.request-status-phase` 未追加「· 权限：X」（规格 §1.3） |
| L-08 | 低 | `docs/mockups/v2.2/` | 9 张 PNG 已产出但 README.md 未写（上一轮落盘时遗漏，`docs/mockups/v2.2/README.md` 不存在）；mockup.css 里补了 `--agent-border`/`--agent-accent` 展示用变量，修 U-01 后已与真实样式一致 |

## 3. 与规格的口径偏差（以实现/PRD 为准，建议回写规格 §2/§3）

| 编号 | 规格写法 | 实现现状（实测） |
|---|---|---|
| D-01 | `.agent-todo-host` 在 notices 后、process 前；`ol.agent-todo-list`；`id="agent-todo-list-<runId>"` | 无 `.agent-todo-host`，面板在 `.agent-process-body` 首位；`ul.agent-todo-list`，无 id |
| D-02 | 标题「任务清单」、stats「2 / 5 已完成」、图标 `ph-list-checks`/`ph-circle`/`ph-circle-half`/`ph-check-circle`、`.sr-only` 状态词 | 标题「待办清单」、`.agent-todo-count`「共 5 项」、字符标记 ✓/◐/○（`aria-hidden`）、无 sr-only 状态词 |
| D-03 | `todo.explanation` 本轮不展示 | 已展示 `.agent-todo-explanation`（「先读代码再改，最后跑测试验证。」） |
| D-04 | `p.agent-approval-reason[data-field="reason"][data-source="reason\|derived"]`，前缀「为什么询问：」，origin 小字「来自工具与目标」 | 无 data-field/data-source，文案「为什么需要这一步：…」/「…（根据工具与目标推断）」 |
| D-05 | 动作摘要放「操作类型」后、「完整命令」前，`<ul><li>` chips | 放 fields 末尾（完整命令/工作目录/超时之后），`<span>` chips，最多 20 条 |
| D-06 | 独立 `.agent-approval-retention-note`（文案「此操作每次都会单独询问；不会记住为会话/永久授权」） | 合并进 `.agent-approval-consent-note`（含「。此操作无法自动撤销。…」）与底部 footnote |
| D-07 | 拒绝按钮首次点击展开 `.agent-approval-feedback` + textarea/counter/cancel/submit + `aria-expanded/aria-controls` | `<details>` 折叠块 + summary「拒绝并说明原因（可选）」+ textarea（placeholder「拒绝并说明原因（可选，≤500 字）」），无按钮/计数/aria-expanded |
| D-08 | `.agent-approval-mode-note[data-mode="full-auto\|external"]`、`.agent-approval-permission-note[data-permission-mode]` | 仅外部卡有 `engineBadge` + `externalNote`；无 mode-note / permission-note |
| D-09 | 信息不全：不弹卡 + `.agent-notice-warn[data-code="approval_incomplete"]`「无法展示完整信息，已拒绝该操作」 | 弹卡 + `.agent-approval-invalid`「审批信息不完整，无法确认。你可以拒绝此操作或停止运行。」（无允许按钮）；外部侧 `external_approval_incomplete` notice 由主进程发出 |
| D-10 | 外部禁用文案「全自动（外部后端不可用）」「外部后端暂不支持全自动…」 | 实测「全自动（外部引擎不支持）」「标准（外部引擎待验证）」；提示句「外部引擎仅开放只读权限（标准/全自动不可用）；不保证限制读取范围（工作区外文件可能被读取）。」 |
| D-11 | 全自动审批卡显示 mode-note 全句 | 无 mode-note；全自动下内置写/命令不弹卡（符合设计），MCP 卡照常弹出 |
| D-12 | `.request-status-phase` 追加「· 权限：X」 | 未追加；过程徽标 `.agent-process-permission` 保留 |

## 4. 改动文件

- `src/assets/css/agent.css`：U-01（todo/chips/徽标变量）、U-02（feedback textarea 主题样式）、U-06（risk-tags 样式）、新增 `.agent-approval-external-note`、`.agent-approval-feedback-summary`
- `src/js/agentUi.js`：U-03（purpose 去重）、U-04（焦点环过滤折叠 details）、U-05（权限提示三档一句 + 外部句 + `data-permission-mode`）
- `index.html`：U-05（`aria-live="polite"`、`aria-describedby="agent-permission-hint"`）
- `docs/reviews/ui-v2.2-review.md`：本报告
- 未改 `docs/mockups/v2.2/`、未 git commit

## 5. 测试与验证

- `npm test -- --ci --runInBand`：**40 套件 / 556 项全部通过**（修后复跑；修前 40/556 也通过）
- `npm run test:electron`：通过（renderer smoke 全项 true，exit 0）
- 临时 Electron 走查脚本（`%TEMP%\v22-ui-walkthrough.cjs`，不入库）：**15 项断言全过**，无 renderer console error；覆盖 todo 实时/折叠/>8/清空/历史还原、审批卡 reason/commandActions/超时/风险提示/拒绝反馈提交/外部差异/信息不全/Esc/Tab 环、权限档三态与外部禁用、深浅主题、计算样式
- 工作树里 `src/js/main/agent/external/eventMap.js`、`tools/shell.js`、`test/unit/*`、`docs/agent-v2.2-m2-notes.md`、`m3-notes.md` 的改动不是本次 UI 走查产生的（走查期间其他 Bot 并行修改）

## 6. 走查用截图（临时目录，未入库）

`%TEMP%\v22-ui-shots\`（1280×800）：

| 文件 | 场景 |
|---|---|
| `01-dark-todo-live.png` | 深色：todo 面板实时展开（5 项，3 态）+ 执行过程 |
| `02-dark-todo-over8-collapsed.png` | 深色：10 项默认折叠「共 10 项，展开」 |
| `03-dark-approval-command.png` | 深色：命令审批卡（reason / 动作摘要 / 超时 / 风险提示 / 拒绝反馈折叠） |
| `04-dark-approval-feedback-open.png` | 深色：拒绝反馈展开并填写 |
| `05-dark-approval-write-derived.png` | 深色：编辑文件审批卡（降级 reason + diff，修复后无重复 purpose） |
| `06-dark-external-approval-readonly.png` | 深色：外部引擎审批卡（Codex 徽标 / externalNote / 选项禁用 / 提示句） |
| `07-dark-incomplete-approval-card.png` | 深色：信息不全审批卡（invalid 提示，无允许按钮） |
| `08-dark-todo-history.png` | 深色：历史消息还原（答案 → 执行过程含 todo → 运行记录） |
| `09-light-todo-history.png` | 浅色：历史 todo 面板（修 U-01/U-02 后边框/文字正常） |
| `10-dark-real-computed-styles.png` | 深色：修后计算样式对照（todo 边框 1px、chip 边框 1px、进行中标记蓝色、textarea 深色） |
