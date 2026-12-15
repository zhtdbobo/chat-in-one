# chat-in-one v2.1 工作区化侧边栏 UI 走查报告

- 日期：2026-12-16 · 走查人：UI 工程师
- 对象：客户端开发 #W45 的 v2.1 工作区化侧边栏实现（工作树未提交）
- 依据：`docs/ui-v2.1-workspace-sidebar-spec.md`、`docs/mockups/v2.1/`、`docs/agent-v2.1-workspace-sidebar-arch.md` §4
- 方法：源码逐项对照（`index.html`、`src/assets/css/sidebar-v21.css`、`src/js/chat.js`、`agent.js`、`agentUi.js`、`events.js`、`export.js`）+ Electron 隐藏窗口实拍（1280×800 深色/浅色；默认展开/折叠/菜单/内联重命名/未选择工作区/旧对比/空组/目录不可用/导出/确认弹窗等状态）+ DOM/行为断言（`aria-controls`、`aria-expanded`、折叠持久化、菜单开关、Ctrl+N 等）。

**结论**：整体与 UI 规格一致——侧边栏分组、默认工作区置顶、特殊分组、折叠持久化、chip、提示条、文案与深浅主题等主体项通过。走查发现 **1 个高严重度交互缺陷（已在本轮修复）**、2 个中低问题（已修：U-02 中、U-03 低）、6 个中低缺陷遗留（U-04～U-09，见 §2，建议客户端开发跟进）。修复后 `npm test` 28/28 套件 319/319 项、`npm run test:electron` 均通过（exit 0）。

---

## 1. 逐项走查（对照 UI 规格）

| # | 检查项 | 结果 | 证据 / 说明 |
|---|---|---|---|
| 1 | 侧边栏工具条：`工作区` + `#add-workspace-btn`；`#new-chat-btn` 已移除；导出/导入行原位 | 符合 | index.html L49-87；页面无 `#new-chat-btn`；隐藏的 `#sidebar-actions-export` 结构未动 |
| 2 | 分组 DOM / ID / 类名：`.workspace-chat-list`、`.workspace-group[data-kind][data-workspace-id]`、`data-default`、`.workspace-group-header/toggle/icon/name/badge/count/new/actions/more/menu`、`.workspace-group-chats` | 符合 | 实测 `aria-controls` 全部指向存在的 body id（`ariaBad=0`），无重复 id（`dupIds=0`）；`data-kind` = `workspace`/`unassigned`/`legacy-comparison` |
| 3 | 默认工作区置顶、`默认`徽标、不可移除 | 符合 | `getSidebarWorkspaces()` 默认第一；默认组菜单只有 重命名/打开文件夹 + `.workspace-group-menu-note`「默认工作区不可移除」，无 remove 项 |
| 4 | 分组排序（默认第一，其它按最近活动，无对话按 addedAt 降序）与对话归组 | 符合 | `getSidebarWorkspaces` 排序实测 `['ws-default','ws-b','ws-a','ws-c']`；`sidebarGroupOf` 四类归组通过（v2.1 验收用例） |
| 5 | 组头 `+` 新建 / 同组空白对话复用 / 仅该工作区绑定 | 符合 | `workspace-group-new[data-action="new-chat"]` → `createNewChat(workspaceId)`；空白复用与未知工作区回退默认均通过验收用例；default 组 title 带 `(Ctrl+N)` |
| 6 | 折叠：toggle 切换、`aria-expanded`、localStorage 持久化、当前组强制展开、自动展开、导出临时展开/恢复 | 部分符合 | toggle 点击后 `aria-expanded=false`、body hidden、`localStorage['agent-ui.collapsed-workspaces']=["ws-docs"]` 实测通过；`switchChat` 展开组、`enterExportMode` 清空并恢复快照已实现。**缺口 U-04**：只有 16px 的 `.workspace-group-toggle` 箭头可点，组头标题行（名称/空白）点击不折叠（PRD §2.5「可点击标题行折叠/展开」未做） |
| 7 | 组菜单：打开/关闭、`role=menu`/`menuitem`、项 = 重命名/打开文件夹/移除（danger）、默认组无移除 | **不符 → 已修（U-01）** | 修复前：点击 `⋯` 后 `menu.hidden` 仍 `true`、`aria-expanded=false`（同一次 click 里 `chat.js initChatMenuCloseHandler` 的 document 监听又把它关掉，`events.js` 的 `stopPropagation()` 对同节点的其它监听无效）→ 三个菜单项鼠标无法到达。修复后：`hidden=false`、`display=flex`、`aria-expanded=true`（截图 B-menu 正常展开） |
| 8 | 内联重命名：菜单/双击进入、`maxlength=40`、Enter/失焦保存、Esc 取消、无效名称 toast 原地提示 | 符合 | `workspace-group-rename-input` 渲染与聚焦（截图 C-rename）；空/超长/控制字符 toast「工作区名称需为 1–40 个字符，且不能包含控制字符」；成功后 `renameAgentWorkspace` → renderChatList。修复前菜单项进不去（U-01），双击 `.workspace-group-name` 入口一直可用 |
| 9 | 添加工作区入口（`#add-workspace-btn`、`#add-workspace-row`）→ 选目录 → 新分组 + 立即新对话打开；取消无变化 | 符合 | 两入口委托到 `Agent.createChatInNewWorkspace()` → `addAgentWorkspace` → `createNewChat(workspace.id)`；取消静默；busy toast。chip modal 的 `#agent-workspace-new-chat-btn` 同函数；`#agent-add-workspace-btn` 实际也走 createChatInNewWorkspace（见 §4-2 口径出入） |
| 10 | 未选择工作区分组：仅非空显示、无 `+`/`⋯`、计数、失效警告图标、`仅对话`徽标 | 符合 | 截图 D/N：`data-kind="unassigned"`；`chat-item-warn`（title 原工作区已失效…）、`chat-item-badge` 仅对话；`workspace-group-count` 2 |
| 11 | 未选择工作区旧对话提示条：`#agent-input-hint` 三按钮（使用默认工作区 / 选择其他工作区… / 继续仅对话仅 skipped）、三种文案、chip 显示「选择工作区」 | 符合 | 截图 D：hint 文案「此对话尚未选择工作区（旧「仅对话」记录）。」+ 3 按钮；截图 N：非 skipped 为「此对话尚未选择工作区。」+ 2 按钮（skip 隐藏）；`#agent-input-use-default-btn` 是 `.agent-input-hint-primary` 主按钮 |
| 12 | 旧对比只读分组置底、`只读`徽标、无 +/⋯、`.legacy-readonly`；打开后只读、隐藏输入区/chip/权限 | 符合 | 截图 L：输入区消失、chip/权限隐藏、分栏只读；侧栏组 `data-kind="legacy-comparison"`、badge `data-kind="readonly"` |
| 13 | 空状态：空工作区展开显示「暂无对话」+「新对话」入口 | 符合 | 截图 I：`.workspace-group-empty` = `暂无对话` + `.workspace-group-empty-new`；空组不自动移除 |
| 14 | 目录不可用警告：`.workspace-group.warning`、`.workspace-group-warning` 文案 + 重新创建/移除入口 | 部分符合 | 截图 J（`available:false`）正常显示「工作区目录不可访问。」+「移除工作区」链接；默认组修复确认弹窗存在。**U-07**：`#agent-workspace-repair-path` 打开时被清空（events.js:244-245）→ 弹窗路径为空；**U-06**：`getSidebarWorkspaces()` 的 `synthetic:true` 兜底默认组被 `!workspace.synthetic` 排除 → 不显示不可用警告 |
| 15 | 顶栏 chip：`selected/empty/invalid`、`data-workspace-state`、title 路径、missing class、busy disabled；`#agent-workspace-modal` 列表（当前 ✓、默认徽标、非默认移除） | 符合 | 截图 G（modal：默认徽标、当前 chat-in-one ✓、非默认垃圾桶）；空态「选择工作区」（D）；`syncHeader` 已设 `data-workspace-state`；`#agent-workspace-switch-confirm` 截图 E 文案正确（含「notes」） |
| 16 | Ctrl+N：当前对话工作区新建/复用；旧对比/未选择工作区→默认；弹窗存在/busy 不响应 | 符合 | 实测：在 chat-in-one 对话按 Ctrl+N → 新增 `workspaceId='ws-chat-in-one'` 的对话（2→3）；Esc 菜单关闭后焦点回到 `workspace-group-more`；标题提示 `在此工作区新建对话 (Ctrl+N)` 在默认组 |
| 17 | 文案总表 | 符合（1 处口径见 §4-1） | 与规格 §5 一致（工作区/添加工作区/暂无对话/仅对话/只读/使用默认工作区/…/工作区名称需为 1–40 个字符…）；移除确认按 PRD 用「移到『未选择工作区』」文案（与规格 §0.2 #4 的架构口径相反，见 §4-1） |
| 18 | 可访问性 | 部分符合 | `aria-controls`、`aria-expanded`、`aria-label`、`aria-haspopup`、`role=menu`、`:focus-visible` 规则齐全；**U-05** 组菜单无 ↑↓/Home/End 键盘导航；**U-08** 三个 `.agent-confirm-overlay` 无 Esc 关闭；**U-04** 组头标题行不可点折叠。**已修 U-02**：菜单原本无 Esc 关闭 → 本轮补上 |
| 19 | 深浅主题 | 符合 | 深色截图全通过；切 `body.light-theme` 实拍（M-light）核对：徽标/高亮/警告/空态颜色均走主题变量、对比清晰，无硬编码色例外 |
| 20 | 导出模式跨组多选 | 部分符合 → 已修小项 | 截图 H：全分组展开 + `.chat-item-checkbox` 可见、`全选/已选/确定导出/取消`、`#sidebar.export-mode` 隐藏 add 按钮与 `+`/`⋯`；`exitExportMode` 恢复折叠快照。**U-03（已修）**：空工作区的「新对话」`.workspace-group-empty-new` 未隐藏，导出态仍可点 → 已在 sidebar-v21.css 隐藏 |
| 21 | 权限档/全自动横幅位置 | 符合 | `#agent-permission-control` 仍在 header 右侧、`#agent-full-auto-banner` 仍在 header 下方（未随侧边栏改动）；legacyComparison 时 `syncPermissionUi` 隐藏控制；`syncHeader` 隐藏 chip |
| 22 | 回归：旧导出/导入/多选选择器、`.chat-item-checkbox[data-id]`、`.chat-item-title` 等 | 符合 | export.js `querySelectorAll('.chat-item-checkbox')` 跨组生效（截图 H）；`data-chat-id` / `data-workspace-id` 就位 |

---

## 2. 缺陷清单（含严重级）

### 已在本轮修复

| ID | 严重级 | 位置 | 问题与复现 | 修复 |
|---|---|---|---|---|
| **U-01** | **高（阻断交互）** | `src/js/chat.js` `initChatMenuCloseHandler`（约 L450） | 点任意 `.workspace-group-more` 打开失败：同一 click 事件里，`events.js` 的委托 handler 先打开（`menu.hidden=false`、`aria-expanded=true`），随后 `chat.js` 的 document click 监听（`initChatMenuCloseHandler`）把「未隐藏的 `.workspace-group-menu`」又置 `hidden=true` 并复位 `aria-expanded=false`。`events.js` 的 `event.stopPropagation()` 不能阻止同节点（document）上的其它监听器。实测：点击后 `menu.hidden:true`、`display:none`、`ariaExpanded:"false"`（`menu.style.top/left` 已被设置，说明 open 逻辑确实执行过）。后果：**重命名 / 打开文件夹 / 移除工作区 三个菜单项鼠标无法到达**（双机可用的只有双击名称内联重命名、chip modal 的垃圾桶移除）。 | 在 `initChatMenuCloseHandler` 的 document click 处理开头：`const origin = event.target; if (origin.closest('.workspace-group-more, .workspace-group-menu')) return;`（保留 chat-actions-menu 关闭逻辑）。修后实测：`hidden:false / display:flex / ariaExpanded:"true"`，截图 B-menu 正常展开菜单 |
| **U-02** | 中（可访问性） | `src/js/events.js` document keydown（约 L327） | 组菜单没有 Esc 关闭（spec §4 明确「Esc 关闭菜单并把焦点还给 more」）：打开菜单后按 Esc 无效（仅内联重命名输入框有 Esc）。 | 在既有 document keydown 监听开头加 Escape 分支：若 `.workspace-group-menu:not([hidden])` 存在 → `closeWorkspaceMenus()`、`preventDefault/stopPropagation`、焦点回 `.workspace-group-more`。实测：opened→true、escClosed→true、activeElement=`workspace-group-more` |
| **U-03** | 低（导出模式一致性） | `src/assets/css/sidebar-v21.css` export-mode 隐藏列表 | 导出模式下空工作区仍显示 `.workspace-group-empty-new`「新对话」按钮（截图 H 的 notes 组），可点会新建对话破坏导出态。 | 往 `.export-mode ... { display:none !important }` 选择器列表加 `.export-mode .workspace-group-empty-new`（1 行） |

### 未修（建议客户端开发跟进，均为中低）

| ID | 严重级 | 位置 | 问题 |
|---|---|---|---|
| **U-04** | 中（交互） | `src/js/events.js` L164 起 | 只有 `.workspace-group-toggle`（16px 箭头）能切换折叠；点击组头标题行/名称不折叠。PRD §2.5「每个分组可点击标题行折叠/展开」与规格 §3.3 未实现。建议给 `.workspace-group-header` 的空白区/名称增加点击（排除 button/input/menu）走同一 toggle 分支 |
| **U-05** | 中（可访问性） | 组菜单键盘 | 打开菜单只 focus 第一项；没有 ArrowUp/ArrowDown/Home/End 在 menuitem 间移动（spec §4）。Tab 能顺序走但不闭合。建议补菜单 role=menu 的 roving focus |
| **U-06** | 低 | `src/js/chat.js` L305 | `getSidebarWorkspaces()` 的合成兜底默认组带 `synthetic:true / unavailable:true`，但 `renderWorkspaceGroupElement` 的 `unavailable = !workspace.synthetic && ...` 把它排除了 → IPC 失败/无 workspace 列表时不显示「默认工作区目录不可用」警告（still 渲染默认组、可新对话）。建议 synthetic 且 unavailable 时也给 warning 文案 |
| **U-07** | 低 | `src/js/events.js` L244-245 | 点击默认组警示的「重新创建文件夹」时 `#agent-workspace-repair-path` 被显式 `textContent=''`，弹窗「目标路径」一行是空白（spec §3.10 说正文含路径）。建议填 `workspace.path` 或删掉该空行 |
| **U-08** | 低（可访问性） | `#agent-workspace-remove-confirm` / `-switch-confirm` / `-repair-confirm` | 三个 `.agent-confirm-overlay` 无 Esc 关闭、无焦点循环（打开时只聚焦取消按钮）；spec §4 要求 Esc 关闭。建议统一处理（Esc → 对应 cancel，焦点还触发元素） |
| **U-09** | 低（口径） | `events.js` `#agent-add-workspace-btn` 分支 | 该按钮文案「添加工作区…」在规格 §2.5/§7.2 中语义是「添加并把当前对话切到新工作区」，实际 `Agent.addWorkspace()` = `createChatInNewWorkspace()`（添加 + 新建对话，与右侧 `#agent-workspace-new-chat-btn` 相同）。两按钮行为重复。建议按原语义接线或统一文案（见 §4-2） |

---

## 3. 修改说明（本轮只做最小改动，未动测试）

| 文件 | 改动 | 对应缺陷 |
|---|---|---|
| `src/js/chat.js` | `initChatMenuCloseHandler` 的 document click 回调接收 `event`，若 `event.target.closest('.workspace-group-more, .workspace-group-menu')` 则提前 return（3 行，含注释） | U-01 |
| `src/js/events.js` | document keydown 监听开头加 `Escape` 分支：关闭打开的 `.workspace-group-menu`、`closeWorkspaceMenus()`、焦点回 `.workspace-group-more`（约 12 行） | U-02 |
| `src/assets/css/sidebar-v21.css` | export-mode 隐藏选择器追加 `.export-mode .workspace-group-empty-new`（1 行） | U-03 |

未改 `index.html`、未改测试与 mockups；其余缺陷只记录不改。改动均为局部、可回退。

### 测试结果

- `npm test -- --ci --runInBand`：改前基线 **28 suites / 314 tests 全通过**；改后复跑（最终工作树，客户端开发并行补了 v2.1 用例）**28 suites / 319 tests 全通过**。
- `npm run test:electron`：**exit 0**，全部 smoke 检查通过（改前/改后一致）。
- 走查附带的行为断言（临时 Electron 脚本，不入库）：修复前菜单点击 `hidden:true → ariaExpanded:"false"`；修复后 `hidden:false, display:flex, ariaExpanded:"true"`；Esc 关闭 → `escClosed:true`、焦点回 `workspace-group-more`；Ctrl+N → 同工作区新建 `workspaceId='ws-chat-in-one'`；折叠 `localStorage=["ws-docs"]`；`ariaBad=0`、`dupIds=0`。

---

## 4. 与规格/PRD 的口径出入（备注，不阻塞）

1. **移除工作区后的对话去向**：实现按 PRD §2.4（`removeWorkspace` 清 `workspaceId` → 归「未选择工作区」，确认文案「其下 N 个对话将移到『未选择工作区』…」）；规格 §0.2 #4 当时按架构 §3.6 选了「移入默认工作区（路径）」。实现与 PRD/主进程代码自洽，**以实现的 PRD 口径为准**；建议把 `docs/ui-v2.1-workspace-sidebar-spec.md` §0.2 #4 与 §2.6 的文案示例同步改过来（不阻塞）。
2. **`#agent-add-workspace-btn` 语义**：见 U-09（实际=添加+新建对话，与「选择文件夹并新建对话…」重复）；建议二选一后改文案/接线。
3. **`#agent-workspace-repair-path`**：见 U-07。
4. 规格里的 `workspace-group-empty-new` 在导出模式隐藏为走查补充项（U-03），规格 §3.8 未列、已按一致性补齐。
5. 另注意：`agent.css` 仍有 `send-options-*` / `agent-direct-badge` 的已删元素死样式（验收测试标注的已知低优先清理项，本轮未动）。

---

## 5. 走查用截图（临时目录，未入库）

`%TEMP%\v21-review-shots\`：`A-default.png`（默认展开全组）、`B-menu.png`（修复后菜单）、`C-rename.png`（内联重命名）、`D-unassigned.png`（未选择工作区+提示条）、`E-switch-confirm.png`、`F-remove-confirm.png`、`G-workspace-modal.png`、`H-export.png`、`I-empty-group.png`、`J-warning.png`、`K-collapsed.png`（折叠态）、`L-legacy.png`（旧对比只读）、`M-light.png`（浅色）、`N-unassigned-normal.png`（普通未选择工作区提示）。复现：加载 `index.html` 的隐藏 Electron 窗口注入 state 后用 `capturePage`（见本轮临时脚本 `v21-review-shot.cjs`）。
