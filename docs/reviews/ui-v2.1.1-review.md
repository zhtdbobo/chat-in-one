# chat-in-one v2.1.1 MCP 管理 UI 与按对话选择器 UI 走查报告

- 日期：2026-12-16 · 走查人：UI 工程师
- 对象：客户端开发 #W52 的 v2.1.1 MCP 管理 UI + 按对话 MCP 选择器（工作树未提交）
- 依据：`docs/agent-v2.2-mcp-external-dsh.md` §3.2 第 2–3 条、`docs/agent-v2.1.1-notes.md`、`docs/ui-v2.1-workspace-sidebar-spec.md`、`docs/ui-agent-mode-spec.md`（现有 UI 规格）
- 方法：源码逐项对照（`index.html`、`src/js/mcp.js`、`settings.js`、`events.js`、`init.js`、`src/assets/css/sidebar-v21.css`、`src/js/main/ipc.js`/`mcp/*`）+ Electron 隐藏窗口实拍（1280×800；深色为主，另测浅色；设置页 MCP tab 列表/空态/添加表单/编辑表单/测试成功/测试失败/校验错误/删除确认；聊天头部 MCP 按钮/徽标/菜单/多选/空态/未知 id 过滤/旧对比隐藏）+ DOM 断言。

**结论**：两条主线的功能、结构、文案与主要状态均符合文档；发现并修复 6 个 UI 缺陷（2 个中、1 个低-中、3 个低，见 §2），另有 6 个低优先/建议项未改。修复后 `npm run test:electron` 通过（exit 0）；`npm test` 当前 31 套件中 29 通过、2 套件 9 项失败——失败全部在主进程 S1 / MCP schema / 静态门禁（`providerSchema.js`、`ipc.js`、`mcp/schema.js`、`mcpClient.js` 等在本轮运行期间仍被客户端开发改动，与本次 UI 改动文件无关，见 §4）。

---

## 1. 逐项走查（对照 §3.2 第 2–3 条）

### 1.1 设置页 MCP 管理 UI

| # | 检查项 | 结果 | 证据 / 说明 |
|---|---|---|---|
| 1 | 入口与页面结构：设置 →「MCP 服务器」tab；标题、说明、`#mcp-add-server-btn`、`#mcp-server-form`、`#mcp-servers-container` | 符合 | `openSettings()` 调 `initMCPSettings()`（settings.js L462-464）；截图 D/J（深/浅）；设置表单在 `#settings-form` 内、按钮均为 `type=button` |
| 2 | 列表字段：名称、serverName、类型「本地命令」、command+args 摘要、启用开关、状态/最近错误、编辑/删除/测试按钮 | 符合 | 截图 D：GitHub（绿点/可用（12 个工具））、Filesystem（灰点/不可用/工作目录/最近错误：spawn node ENOENT）、Search（已禁用、整项 0.65 透明）；command 用等宽字体 + `word-break` |
| 3 | 空列表 | 符合 | `renderMCPServers()` 空态 `.mcp-server-empty`：「暂无 MCP 服务器。点击「添加 MCP 服务器」配置本地命令。」（源码验证；无服务器时渲染） |
| 4 | 添加/编辑表单：名称、serverName（提示 1–32 位、留空自动生成）、命令、参数（每行一个）、工作目录（可选）、启用开关、保存/测试/取消 | 符合 | 截图 E/M：编辑预填 `{name:'GitHub', serverName:'github', command:'npx', args:'-y\n@modelcontextprotocol/server-github'}`；参数按行拆分；`#mcp-server-form-enabled` 默认勾选、文案「启用（保存后如启用会再次确认）」 |
| 5 | 表单校验错误展示 | 符合 | 保存返回 `{ok:false, code:'invalid_input', error:'serverName 只能包含…'}` → `#mcp-server-form-result` 显示「失败：serverName 只能包含字母、数字、下划线和短横线 [invalid_input]」（截图 N）；保存成功 → 列表刷新 + toast「已保存 MCP 服务器：Local Echo」 |
| 6 | 「测试连接」草稿（未保存） | 符合 | `#mcp-server-form-test` → `probeMcpServer(payload)`；成功显示「连接成功：2 个工具 · 140ms · echo、ping」（截图 O）；失败/超时显示「失败：… [code]」 |
| 7 | 「测试连接」已保存服务器 | **不符 → 已修（M-02）** | 修复前：结果文本写进旧节点后被 `initMCPSettings()` 的列表重绘清空（DOM 实测 `result:""`），工具数/名称/延迟/错误原因看不到；修复后 GitHub 行显示「连接成功：3 个工具 · 182ms · echo、search、read_file」（绿色），失败时同样保留错误文本（截图 I/P） |
| 8 | 启用开关（勾选→主进程确认；取消回滚；禁用清引用） | 符合（代码/交互） | `change` → `setMcpServerEnabled` → 成功/失败都重新 `initMCPSettings()` 同步 UI；失败 toast 并回滚；主进程 `confirm_cancelled` 时返回 ok:false；禁用由主进程清 `chat.mcpServerIds` |
| 9 | 删除确认 | 部分符合 → 已修（M-03） | `showConfirmDialog`（非 `window.confirm`）确认文案「确认删除 MCP 服务器「GitHub」？引用它的对话选择会被清除。」；修复前 `.simple-confirm-dialog` 的 `nowrap + max-width:450px` 把后半句截成「引…」；修后完整换行（截图 I） |
| 10 | 文案：本地命令以用户权限运行、不经沙箱、需用户确认 | 符合 | 设置页 note：「MCP 服务器由主进程统一管理。本地命令将以你的用户权限运行，不经沙箱，保存/启用前需用户确认。」（index.html L557）；表单启用项「保存后如启用会再次确认」；主进程原生确认 detail 含「本地命令将以你的用户权限运行，不经沙箱。」（ipc.js L455，未实拍原生弹窗） |
| 11 | 错误提示 | 部分符合 | 表单/列表结果与 toast 均展示 error + code；**M-04 已修**：`.mcp-server-result.ok/.fail` 原本没有颜色（全是 muted 灰），修后成功用 `--agent-ok`、失败用 `--agent-error` |
| 12 | 表单可访问性 | 部分符合 → 已修（M-06） | 5 个 `<label>` 原未关联 `for`（输入框已有 id）→ 已补 `for="mcp-server-form-*"`；`#mcp-server-form-result` 补 `role="status" aria-live="polite"`。未改：列表每行「启用」checkbox 无含服务器名的 `aria-label`（多行同名控件对读屏不友好） |

### 1.2 聊天头部按对话 MCP 选择器

| # | 检查项 | 结果 | 证据 / 说明 |
|---|---|---|---|
| 13 | 位置与结构：`#agent-mcp-control` 在 `#agent-header-controls`（chip / 权限之后）；`#agent-mcp-btn`（`aria-haspopup="menu"`、`aria-expanded`、title）、`#agent-mcp-count`、`#agent-mcp-menu[role=menu]`、`#agent-mcp-list`、`#agent-mcp-empty` | 符合 | index.html L127-139；截图 A/B；`syncMcpSelector` 设置 `aria-label="本对话 MCP 服务器（已选 N）"`；旧对比对话隐藏（实测 `hiddenForLegacy=true`） |
| 14 | 仅列出已启用服务器；多选；勾选写入 `chat.mcpServerIds` 并 `saveChats()` | 符合 | 实测选项：仅启用时 `["Alpha"]`，把 Beta 启用后 `["Alpha","Beta"]`；点选后 `chat.mcpServerIds=["mcp-a"]`；`setMcpServerForCurrentChat` 调 `saveChats()` |
| 15 | 已选数量徽标 `#agent-mcp-count` | **不符 → 已修（M-01）** | 修复前 `.agent-mcp-count` 背景用未定义的 `var(--brand-color)` → 透明；白字在浅色主题不可见（截图 K 修前只显示「MCP」没有数字），深色也只是裸数字；修复后 `background: var(--bg-primary)`，深/浅均显示蓝色计数（K 修后为「MCP 2」） |
| 16 | 无可用提示 | 符合（文案）/ 建议（可点性） | 全部禁用/未配置时菜单显示「暂无可用 MCP 服务器，去设置添加」（截图 L）；同时未知/失效 id 被过滤、计数隐藏。**M-08**：该提示是纯文本，「去设置添加」不可点击 |
| 17 | 默认不全选 | 符合 | 新对话 `mcpServerIds` 未定义、徽标隐藏（`countHiddenAtZero=true`）；不会自动写入任何 id |
| 18 | 未知 id 过滤 | 符合 | 把 `chat.mcpServerIds` 设为 `['mcp-github','mcp-ghost']` → `syncMcpSelector` 后为 `['mcp-github']` 并 `saveChats()`（实测返回 `["mcp-github"]`）；服务器禁用/删除后同理 |
| 19 | 交互：打开/关闭菜单、点外部关闭、点击 checkbox 更新 | 符合 | 打开后 `menu.hidden=false`、`aria-expanded=true`；点选项即时更新并重绘列表；点击菜单外关闭；`stopPropagation` 防重复触发 |
| 20 | 键盘 / Esc | **不符 → 已修（M-05）** | 修复前打开菜单后按 Esc 不关闭（实测 `closedByEsc:false`）；修复后在 `events.js` 的 document keydown Escape 分支中关闭 `#agent-mcp-menu` 并把焦点还给 `#agent-mcp-btn`（实测 `closedByEsc:true`、`aria-expanded=false`）。**M-07 未改**：`role="menu"` 里放的是 `<label>+checkbox`，没有 `menuitemcheckbox` 语义，也没有方向键导航 |
| 21 | 深/浅主题 | 符合（修 M-01 后） | 深色截图 A–I、L；浅色 J/K：设置页、菜单、徽标、禁用项、状态点、按钮对比正常；`--agent-ok/--agent-error` 在浅色下也有对应 token |
| 22 | 错误/空状态（无服务器 / 全部禁用 / 旧对比 / 新对话） | 符合 | 空态 L；旧对比隐藏（实测）；新对话无默认选择；`loadMcpServerList` IPC 失败回退 `state.settings.mcpServers` |

---

## 2. 缺陷清单（含严重级）

### 已在本轮修复

| ID | 严重级 | 位置 | 问题与复现 | 修复 |
|---|---|---|---|---|
| **M-01** | **中（浅色主题不可见）** | `src/assets/css/sidebar-v21.css` `.agent-mcp-count` | 计数徽标背景 `var(--brand-color)` 在应用样式里未定义 → 无底色 + 白字；浅色主题下数字完全看不见（K 修前「MCP」后无数字），深色也只是裸白字 | 改为 `background: var(--bg-primary)`；浅/深均显示为蓝色计数（K 修后「MCP 2」） |
| **M-02** | **中（功能反馈丢失）** | `src/js/mcp.js` `testSavedMcpServer()` | 已保存服务器点「测试连接」：结果文本写入旧 `.mcp-server-result` 后立刻 `await initMCPSettings()` 重绘列表 → 结果节点被替换，工具数/名称/延迟/错误原因全部看不到（DOM 实测 `result:""`）；仅剩状态列（且成功时看不到 latency/工具名） | 先记录 `text/ok`，`initMCPSettings()` 后按 `data-mcp-id` 找到新行重新写入结果与 `ok/fail` 类；修后实测显示「连接成功：3 个工具 · 182ms · echo、search、read_file」，失败时保留错误文本 |
| **M-03** | 低-中（关键信息被截断） | `src/assets/css/sidebar-v21.css`（`.simple-confirm-dialog`） | 删除 MCP 确认文案超过 450px 被 `white-space:nowrap; text-overflow:ellipsis` 截断为「…引…」，用户看不到「引用它的对话选择会被清除」 | 加 `.simple-confirm-dialog { max-width: min(560px, calc(100vw - 48px)); }` 与 `.confirm-dialog-message { white-space: normal; overflow: visible; text-overflow: clip; line-height: 1.5; }`；修后两行完整显示（截图 I） |
| **M-04** | 低（视觉反馈） | `src/assets/css/sidebar-v21.css` | `.mcp-server-result.ok/.fail` 类已由 JS 设置但无对应 CSS，成功/失败都是 muted 灰 | 新增 `.mcp-server-result.ok { color: var(--agent-ok); }`、`.fail { color: var(--agent-error); }`（O 成功绿色 / N 失败红色） |
| **M-05** | 低（可访问性） | `src/js/events.js` document keydown Escape 分支 | 按对话 MCP 菜单无 Esc 关闭（实测 `closedByEsc:false`） | 在 Escape 分支加 `#agent-mcp-menu` 处理：`closeMcpSelectorMenu()` + 焦点回 `#agent-mcp-btn`（实测通过） |
| **M-06** | 低（可访问性） | `index.html` MCP 表单；`sidebar-v21.css` | 5 个表单 label 未 `for` 关联（输入已有 id）；表单结果无 live region；`.agent-mcp-btn` 无 focus-visible 样式 | 补 `for="mcp-server-form-*"`；结果区加 `role="status" aria-live="polite"`；CSS 加 `.agent-mcp-btn:focus-visible { box-shadow: var(--agent-focus-ring) }` |

### 未修（低优先 / 建议，供客户端开发后续处理）

| ID | 严重级 | 位置 | 问题 |
|---|---|---|---|
| **M-07** | 低（可访问性） | `index.html` `#agent-mcp-menu` / `mcp.js` | 容器 `role="menu"`，子项是 `<label><input type=checkbox>`，没有 `menuitemcheckbox` 角色，也没有 ↑↓/Home/End 键盘导航；读屏/键盘体验不完整。建议改为 `role="group"`（带 `aria-label`）或实现 menuitemcheckbox 键盘模型 |
| **M-08** | 低（可发现性） | `#agent-mcp-empty` | 空态文案「暂无可用 MCP 服务器，去设置添加」是纯文本，不能点击跳转；建议做成按钮/链接（点击 `openSettings()` 并切到 `tab-mcp`） |
| **M-09** | 低（状态辨识） | `mcp.js` `renderMCPServers()` 状态点 | 不可用与未测试/已禁用都用灰色 `.status-offline`；`components.css` 已有 `.status-error`（红）未使用，建议 `unavailable` 用红点（仅文字区分较弱） |
| **M-10** | 低（交互） | `mcp.js` `openMcpServerForm()` | 列表滚动到下方后点「编辑」，表单在列表上方、可能落在视口外且不自动滚动；建议 `form.scrollIntoView({ block: 'nearest' })` |
| **M-11** | 低（文案） | `mcp.js` `mcpResultText()` | 用户取消原生确认（`confirm_cancelled`）会显示「失败：已取消保存 MCP 服务器 [confirm_cancelled]」，把主动取消说成失败；建议单独返回「已取消」 |
| **M-12** | 低（a11y） | `mcp.js` 列表每行启用开关 | 多个「启用」checkbox 没有包含服务器名的 `aria-label`（如「启用 GitHub」）；读屏无法区分是哪一行 |

---

## 3. 修改说明（最小改动，未改测试）

| 文件 | 改动 | 对应缺陷 |
|---|---|---|
| `src/assets/css/sidebar-v21.css` | `.agent-mcp-count` 背景改 `var(--bg-primary)`；补 `.agent-mcp-btn:focus-visible`；补 `.mcp-server-result.ok/.fail` 颜色；`.simple-confirm-dialog` 允许换行/加宽 | M-01、M-04、M-06、M-03 |
| `src/js/mcp.js` | `testSavedMcpServer()` 在 `initMCPSettings()` 重绘后按 `data-mcp-id` 把测试结果重新写回新节点（并带 ok/fail 类） | M-02 |
| `src/js/events.js` | document keydown Escape 分支新增关闭 `#agent-mcp-menu` 并回焦 `#agent-mcp-btn` | M-05 |
| `index.html` | MCP 表单 5 个 label 补 `for`；`#mcp-server-form-result` 加 `role="status" aria-live="polite"` | M-06 |

未改主进程、未改测试、未改 mockups；其余缺陷只记录不改。

---

## 4. 测试结果

- `npm run test:electron`：**exit 0**，全部 smoke 检查通过。
- `npm test -- --ci --runInBand`（最终工作树，31 套件 / 354 项）：**29 套件通过、2 套件失败（345 通过 / 9 失败）**。
  - 失败套件：`test/unit/agent-v2.1.1-acceptance.test.js`、`test/unit/agent-phase-b-security.test.js`。
  - 失败项全部位于**主进程 S1 provider 契约 / MCP schema / IPC 确认 / 静态门禁**（如 `save-settings` 返回 `api_key_env_forbidden`、`validateMcpServerInput` 编辑不带 name 期望 ok、`export-providers-to-file` 仍含 `__MASKED__`、`save-mcp-server` 原生确认断言），对应 `src/js/main/llm/providerSchema.js`、`store.js`、`ipc.js`、`mcp/schema.js`、`mcpClient.js` 在本轮运行期间（02:55–02:56）仍被并行改动，测试尚未同步。
  - 本轮改动文件（`sidebar-v21.css`、`mcp.js`、`events.js`、`index.html`）不被这些失败断言引用；UI 走查的 Electron 行为断言全部通过。建议客户端开发/测试在 S1 合入后重跑确认。
- 走查附带的行为断言（临时 Electron 脚本，不入库）：`unknown-id filter -> ["mcp-github"]`；`options: ["Alpha"] → ["Alpha","Beta"]`（启用 Beta 后）；`selectedAfterClick: ["mcp-a"]`、`countText: "1"`、`btnAria: "本对话 MCP 服务器（已选 1）"`、`hiddenForLegacy: true`、`newChatHasNoIds: true`、`countHiddenAtZero: true`；已保存测试结果修复前 `""` → 修复后「连接成功：3 个工具 · 182ms · echo、search、read_file」；菜单 Esc 修复前 `closedByEsc:false` → 修复后 `true`、`aria-expanded=false`。

---

## 5. 走查用截图（临时目录，未入库）

`%TEMP%\v211-mcp-shots\`：`A-chat-header-mcp.png`（头部 MCP 按钮+计数）、`B-mcp-menu-open.png`、`C-mcp-menu-two-selected.png`、`D-mcp-settings-list.png`（深色设置页 MCP 列表）、`E-mcp-add-form.png`、`F-mcp-form-test-ok.png`、`G-mcp-after-save.png`、`H-mcp-saved-test-result.png`（修复后已保存测试结果）、`I-mcp-delete-confirm.png`（修复后确认框完整换行）、`J-mcp-settings-light.png`（浅色设置页）、`K-mcp-menu-light.png`（修复后浅色计数徽标）、`L-mcp-menu-empty.png`（无可用提示）、`M-mcp-edit-form-bottom.png`（编辑表单底部）、`N-mcp-form-save-error.png`、`O-mcp-form-test-draft.png`、`P-mcp-saved-test-fail.png`。复现：Electron 隐藏窗口加载 `index.html` 注入 state 后 `capturePage`（见临时脚本 `v211-mcp-shot.cjs` / `v211-mcp-shot2.cjs`）。
