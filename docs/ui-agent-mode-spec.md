# chat-in-one Agent 模式界面规格（v1）

| 项 | 内容 |
|---|---|
| 文档状态 | 可实施规格（客户端开发可直接按本文编码；本轮不修改 `src/`） |
| 基线版本 | chat-in-one v1.2.5（Electron / Windows x64 / Vanilla JS + classic script） |
| 关联文档 | `docs/agent-mode-prd-v1.md`、`docs/agent-upgrade-plan.md` §7 / §8 |
| 覆盖范围 | M1 最小界面、M2 完整界面；M3 恢复界面给出 DOM 与文案槽位 |
| 主题 | 默认深色（`:root`），浅色由 `body.light-theme` 覆盖；两种主题都必须验收 |
| 工程约束 | 无框架、无打包器、不新增依赖；新代码按现有 classic `<script>` 顺序加载；所有新增 class/id 使用 `agent-` 前缀 |

> 说明：本文中的 `{xxx}` 表示运行时数据占位，不进入最终文案；`…` 表示统一省略号。所有工具参数、路径、命令、URL、工具输出、模型文本与错误信息都属于不可信数据，只能用 `textContent` 或 `escapeHtml` 写入 DOM；助手最终回复继续走现有 `renderMarkdownSafe()`。

---

## 0. 口径、范围与里程碑

### 0.1 已裁决口径（硬约束，不得改设计）

1. **Agent 与模型对比互斥**：对比模式开启时 Agent 入口禁用并说明原因；Agent 会话不提供对比，对比开关禁用并说明原因。
2. **审批只有“允许一次 / 拒绝”**：v1 不提供“本对话允许此类操作”“始终允许”等任何会话/持久化放行。即使主进程协议保留 `allow_session`，UI 也不展示、不发送。
3. **Agent 模式隐藏联网搜索开关与 MCP 工具盒**：`#toggle-search-btn` 与 `.mcp-dropdown-wrapper` 在 Agent 模式下不显示；v1 的 Agent 不接入 MCP 工具。普通聊天保留原行为。
4. **最大步数默认 20**：全局可配置（1–50，整数）。
5. **工作区只能通过系统目录对话框选择**：UI 不提供直接编辑/粘贴路径的输入框；路径由主进程注册表返回。
6. **普通聊天界面与行为不退化**：非 Agent 路径的 DOM、事件、请求体、CSS 表现保持现状；仅会话标题栏增加一个紧凑的“聊天 | Agent”分段控件（聊天态默认选中“聊天”）。
7. **未选工作区可进入 Agent 对话并发送**：文件/命令类工具由主进程拒绝（`workspace_required`）并在卡片显示提示，会话不中断；发送按钮不得因此禁用；输入区显示 `#agent-input-hint`。
8. **工具调用严格串行显示**：按模型给出的调用顺序逐张卡片出现、逐个执行；同一步结果按原 `tool_calls` 顺序回填，不做并行工具（见 `docs/agent-decisions-v1.md` §3）。
9. **连续失败暂停**：同一工具在一个 run 内连续失败 3 次后进入 `needs_user` 状态并暂停；UI 显示暂停提示与“继续 / 停止”按钮。M2 的“继续”由用户重新发送消息（可在输入框预填“继续”），M3 再做一键继续。
10. **达到步数上限**：主进程生成固定汇总（步数、末步文本、未执行调用列表），不额外请求模型；末步工具标 `skipped`；UI 显示 `max_steps` 状态与汇总。
11. **旁白归属**：中间步骤的模型文本不进入最终消息正文，只在步骤记录/卡片旁白中显示（运行中实时流式显示照常）；最终正文只呈现最终回答或 max_steps/needs_user 的固定汇总。
12. **purpose 与审批说明**：每次工具调用的 `purpose` 是 v1 必需字段，由主进程在 `agent-tool-call`、`agent-approval-request` 与消息摘要中提供；审批事件同时提供 `operation`、`impact`、归一化 `target` 与 `diff`，UI 直接展示。

### 0.2 对升级计划 §7 的落地取舍

| 事项 | 升级计划写法 | 本规格决定 | 理由 |
|---|---|---|---|
| 模式开关位置 | 输入区、模型选择附近 | **放在 `.chat-header` 右侧**，与工作区芯片同组 | 会话级属性，位置稳定；不挤占输入工具行；普通聊天输入区零改动；与 PRD“会话顶部固定显示工作区”一致 |
| 未选工作区时发送 | §7.1“发送按钮禁用” | **允许发送**，只显示提示；工具调用由主进程拒绝并在卡片显示错误 | 已裁决口径 7（PRD §3.2 与验收项 2 明确“未选时可对话”） |
| 首次切到 Agent 自动弹目录对话框 | §7.1“自动打开工作区选择弹窗” | **不自动弹系统对话框**；chip 显示未选态、输入区显示提示与“选择工作区…”按钮 | 避免切换模式即被系统模态打断；用户可先聊天；如需也可在后续版本改为自动打开 |
| 每步“第 N 步” | §7.3 收到 `agent-step-start` 就插入分隔线 | **按需创建**：某步骤出现首个工具调用（含 `skipped`）时才在过程块中创建步骤分组 | 纯文本最终步不产生空的“第 N 步”分组；步骤耗时/用量仍在 `agent-step-end` 更新 |
| 审批按钮 | §7.4 含“本对话允许此类操作” | 只保留“拒绝 / 允许一次 / 停止运行” | 已裁决口径 2 |
| MCP 审批与风险类型 | §7.4 含 MCP | 卡片/审批保留 `mcp` 风险枚举的渲染能力，但 v1 Agent 不会产生 MCP 工具调用 | 已裁决口径 3；保留枚举方便未来兼容 |
| 恢复横幅与“继续执行” | §8 M3 | 本文给出 DOM、文案与落位；后端按 M3 接入，M1/M2 可先只显示状态、不启用继续按钮 | M1 清单要求落位；M3 才有续跑 IPC 能力 |
| 设置页 | §7.1 新建“Agent”分区含工作区、抓取开关、MCP 策略等 | 只新增“最大步数 + 权限说明”，工作区统一在顶部 chip 弹层管理；会话级最大步数覆盖放对话设置 | 抓取/命令超时等沿用默认值不暴露；避免两处维护工作区；减少普通用户认知负担 |
| 每工具一条“用途说明” | PRD §3.3 要求 | 主进程在工具调用/审批事件与消息摘要中提供 `purpose`；UI 显示 `用途：…`，缺失时隐藏（兼容旧数据） | 已裁决为 v1 必需；接口见 §8.9 |

> 写作时工作树中已存在一份并行的 Agent M1 实现（非本文档作者修改）。若继续基于现有代码开发，请先阅读**附录 A** 的选择器映射与增量合并建议；正文保留为完整目标规格。

### 0.3 里程碑边界

| 里程碑 | 本规格交付的界面范围 |
|---|---|
| **M1 最小界面** | 模式开关；工作区 chip + 弹层 + 未选提示；输入区隐藏/保留规则；侧栏 Agent 标识；步骤状态行；基础工具卡片（只读自动工具：`list_dir`/`read_file`/`grep`/`fetch_url`）；执行中/已停止/达到步数上限/中断的状态槽位；过程块基础折叠。不启用审批弹窗、diff、完整结果分页。 |
| **M2 完整界面** | 工具卡片完整状态与展开详情（含写/编辑/命令）；审批弹窗（不可误关、提交中、停止运行）；diff 预览（浅/深主题）；完整折叠规则；最终回复 + 统计信息共存；长内容截断与分页展开；`needs_user` 暂停面板（继续 / 停止）；设置页 Agent 分区与会话级最大步数；对比互斥的禁用说明。 |
| **M3（仅预留 DOM/文案）** | 启动恢复横幅、`继续执行`、`查看记录`、`恢复为消息`、`getAgentToolResult` 完整结果分页。M2 如主进程已提供 `getAgentToolResult` 可提前接上“查看完整结果”。 |

---

## 1. 现状锚点与总体布局

### 1.1 现有界面事实（做兼容改动的依据）

| 位置 | 现有实现 | 对 Agent UI 的含义 |
|---|---|---|
| 顶栏 | `.chat-header`（高 60px，含 `#current-chat-title` 且内联 `flex:1`） | 右侧新增 `#agent-header-actions`，放模式开关与工作区 chip；标题需补省略规则 |
| 输入区 | `.input-area > .input-wrapper`：`.input-row-main`（`#message-input`、`#send-btn`、`#stop-btn`）+ `.input-row-tools`（左：`#add-btn`、`#context-compress-btn`、`#toggle-search-btn`、`.mcp-dropdown-wrapper`、知识库按钮、`#conversation-settings-btn`；右：`.comparison-mode-wrapper` 内 `#comparison-toggle-btn`、`#multi-model-select-btn`、JS 注入的 `#model-searchable-select`） | Agent 下隐藏 `#toggle-search-btn` 和 `.mcp-dropdown-wrapper`；其余保留；新增提示行 `.agent-input-hint` 放在 `.input-wrapper` 顶部 |
| 对比模式 | `state.isComparisonMode`、`chat.isComparisonMode`、`#comparison-toggle-btn`、`updateComparisonToggleState()`；开启时按钮 `.active`，关闭时 `createNewChat()` | 与 Agent 互斥；Agent 下给对比按钮加 `aria-disabled="true"` 与原因，点击给 toast |
| 消息列表 | `#messages-list`，`.message {user,assistant}`，`.message-content > .message-scroll`、`.message-actions`、`.message-meta`；流式中 `.request-status`；思考过程 `.thinking-block` | Agent 消息复用 `.message.assistant` 外壳与复制按钮语义；新增 `.agent-message` 与内部时间线；普通消息结构不变 |
| 流式渲染 | `beginChatRequests()` → `renderActiveRequest()` 每次 `innerHTML` 重建 `.message-scroll`；`handleStreamChunk()` 累积 `MessageTextBuffer`；`updateActiveRequestStatus()` 每秒更新 `.request-status` | **Agent 活动请求绝不能走整块重建**；必须加 Agent 分支，按 `callId` 局部更新卡片、文本单独 100ms flush |
| 长文本 | `RICH_TEXT_LIMIT = 30000`、`LONG_TEXT_PAGE_SIZE = 20000`、`createLongTextView(buffer)`、`getMessageRawText(el)` 读取 `messageTextBuffer`/`rawText`/`dataset.raw` | 答案正文 >30,000 字符沿用分页纯文本；复制/导出只取最终文本；过程块与卡片不计入 `messageTextBuffer` |
| 消息落库 | `finishChatRequest()` 生成 assistant 消息并 `saveChats()`；`status` 取值 `error`、`cancelled`、`truncated`、`interrupted`、`complete`；`warning/error/usage` 走既有渲染 | Agent 消息增加 `mode:'agent'`、`agent` 摘要；既有 `status/error/usage` 保留；Agent 渲染以 `msg.agent.status` 为准 |
| 通知与弹窗 | `showNotification(message, type, duration)`；`#notification-container` z-index 10001；设置页 z-index 1000；`.conversation-settings-modal` z-index 1001，`top:35px` | 新弹窗复用 `showNotification`；审批弹窗 z-index 10000、`top:35px`，通知仍在其上可见 |
| 主题 | `variables.css` 定义 `--bg-base/--bg-surface/--bg-surface-elevated/--bg-primary/--text-*/--border-subtle/--border-focus/--radius-*/--transition`；`body.light-theme` 覆盖；默认 `:root` 为深色 | 新增 `agent.css` 只用已有变量 + 本文定义的 Agent 变量；`body.light-theme` 写浅色覆盖 |
| 未定义的现状变量 | 多处引用了未在 `variables.css` 定义的 `--brand-alpha`、`--brand-color`、`--border-default`、`--border-strong`、`--brand-primary`、`--font-mono` | Agent 样式**不要依赖**这些未定义变量；需要时用已定义变量或自带 fallback |
| 侧栏会话项 | `renderChatList()` 生成 `.chat-item`（checkbox、图标、`.chat-item-title`、操作按钮） | 在标题与操作按钮之间插入 `.chat-agent-badge`（仅 `chat.mode === 'agent'`） |
| 会话设置 | `.conversation-settings-modal`；`openConversationSettings()` / `saveConversationSettings()`；已有 `.specific-model-settings` 网格、`number` 输入校验、全量校验后再写入 | M2 新增会话级 Agent 最大步数输入（仅 Agent 会话显示），遵循“先全量校验再修改 chat” |
| 设置页 | `.settings-page`，`.settings-tab[data-tab]` 与 `.tab-pane`；`openSettings()` 默认激活第一个 tab；`handleSettingsSave()` 在 `save-settings` 前组 `newSettings` | 新增 `tab-agent`；保存时校验最大步数并合并进 `settings.agent`，不覆盖主进程补充的其他键 |

### 1.2 总体布局与层叠

```
┌ .chat-area[data-mode="chat|agent"] ─────────────────────────────────────────────┐
│ .chat-header (60px)                                                             │
│   #current-chat-title                 #agent-header-actions                    │
│      [聊天 | Agent]  [工作区 chip]  ← 仅 Agent 会话显示 chip                      │
├─────────────────────────────────────────────────────────────────────────────────┤
│ .message-container                                                              │
│   #messages-list                                                                │
│     .message.user …                                                             │
│     .message.assistant.agent-message                                            │
│       .message-content                                                          │
│         .message-scroll                                                         │
│           details.thinking-block（现有，有推理时）                                 │
│           .agent-notices（agent-notice，可选）                                    │
│           details.agent-process（有工具调用时）—— 步骤 + 工具卡片                   │
│           .agent-answer（最终回复 Markdown / 长文本分页；运行中实时追加）             │
│           .agent-run-status（非 completed 终态提示）                               │
│         .message-actions（复制最终回复）                                           │
│         .request-status（仅活动请求）                                              │
│         .message-meta（完成后：模型、tokens、字数、步数、工具次数、耗时、时间）        │
├─────────────────────────────────────────────────────────────────────────────────┤
│ #agent-recovery-banner（仅当前对话有 interrupted 或未落消息的 run；M3 接入）        │
│ .companions-panel（仅欢迎页，现有）                                                │
│ .input-area > .input-wrapper                                                    │
│   #agent-input-hint（Agent 且未选/失效工作区）                                     │
│   .input-row-main / .input-row-tools（Agent 隐藏联网搜索、MCP 工具盒）              │
└─────────────────────────────────────────────────────────────────────────────────┘

浮层（fixed，均在 35px 标题栏下方）：
  #agent-workspace-popover   z-index 1010（相对 header 定位，非模态）
  #agent-approval-modal      z-index 10000（全屏遮罩，模态，不可误关）
  #notification-container    z-index 10001（现有，toast 在审批弹窗之上仍可见）
```

- 审批弹窗 `position: fixed; top: 35px; left/right/bottom: 0`，与现有设置/对话设置弹窗同一坐标体系，避免遮挡系统标题栏窗口按钮。
- `.agent-workspace-popover` **不放在 `.chat-header` 的层叠上下文里**（header 的 `backdrop-filter`/`z-index` 会让弹层被 `.input-area` 的 z-index:100 或模态层压住）：作为 `.chat-area` 的直接子元素、紧跟 `.chat-header` 之后，绝对定位 `top: 60px; right: 24px; z-index: 1010;`，宽度 `min(420px, calc(100vw - 48px))`，最大高度不超过视口。chip 通过 `aria-controls="agent-workspace-popover"` 关联到它。
- 所有新增隐藏元素统一用 `hidden` 属性，并在 `agent.css` 补 `[hidden] { display: none !important; }` 的限定写法（例如 `.agent-workspace[hidden], .agent-input-hint[hidden], .agent-approval-overlay[hidden] { display:none !important; }`），避免类里的 `display:flex` 覆盖 `hidden`。

### 1.3 命名、作用域与主题约定

- 新 id 全部以 `agent-` 开头；CSS 类以 `agent-` 开头（消息外壳例外：保留 `.message.assistant` 并追加 `.agent-message`）。
- 不改已有 id 与已有 class 的语义；不覆盖 `.message-content`、`.request-status`、`.message-meta`、`.tool-status` 的全局样式，只写 `.agent-message ...` 后代规则或新类。
- 所有动态状态放在 `data-*` 上（见 §8.2），样式按属性选择器切换，JS 不直接拼内联样式颜色。
- 不引入外部字体/图标；图标用项目已安装的 Phosphor（`ph ph-xxx`，已确认 v2.1.2 中存在本文用到的全部图标）。纯装饰图标 `aria-hidden="true"`。
- 不使用 `innerHTML` 拼接不可信文本；静态骨架可以用模板字符串，动态字段统一 `textContent` 或 `escapeHtml`。

---

## 2. 设计令牌与状态字典

### 2.1 复用现有变量

| 用途 | 变量 |
|---|---|
| 页面/弹窗背景 | `--bg-base`（底）、`--bg-surface`（面板/卡片）、`--bg-surface-elevated`（次级块/代码底/表头） |
| 文本 | `--text-primary`、`--text-secondary`、`--text-muted` |
| 边框/焦点 | `--border-subtle`、`--border-focus` |
| 主操作/链接 | `--bg-primary`、`--bg-primary-hover` |
| 圆角/过渡 | `--radius-sm`（6px）、`--radius-md`（12px）、`--radius-lg`（16px）、`--transition` |
| 用户气泡 | `--bg-chat-user`（Agent 不新增气泡色） |

### 2.2 新增 Agent 令牌（写入 `agent.css`）

深色为默认（`:root`）。浅色只覆盖同名的颜色令牌，不改结构。**禁止**把 `--bg-blue-light` 等通知浅色变量用于深色主题下的卡片徽标。

```css
:root {
  /* 语义色（徽标/状态文字/边框，不直接用于大面积背景） */
  --agent-ok: #34d399;
  --agent-ok-bg: rgba(52, 211, 153, 0.12);
  --agent-ok-border: rgba(52, 211, 153, 0.35);
  --agent-warn: #fbbf24;
  --agent-warn-bg: rgba(251, 191, 36, 0.12);
  --agent-warn-border: rgba(251, 191, 36, 0.35);
  --agent-error: #f87171;
  --agent-error-bg: rgba(248, 113, 113, 0.12);
  --agent-error-border: rgba(248, 113, 113, 0.35);
  --agent-info: #60a5fa;
  --agent-info-bg: rgba(96, 165, 250, 0.12);
  --agent-info-border: rgba(96, 165, 250, 0.35);
  --agent-neutral: #94a3b8;
  --agent-neutral-bg: rgba(148, 163, 184, 0.12);
  --agent-neutral-border: rgba(148, 163, 184, 0.28);

  /* 代码/预格式块（卡片内不用 .markdown-body pre 的硬编码深色） */
  --agent-code-bg: #0d1117;
  --agent-code-fg: #e2e8f0;
  --agent-code-border: rgba(148, 163, 184, 0.22);

  /* Diff */
  --agent-diff-add-bg: rgba(46, 160, 67, 0.16);
  --agent-diff-add-gutter-bg: rgba(46, 160, 67, 0.28);
  --agent-diff-add-accent: #3fb950;
  --agent-diff-del-bg: rgba(248, 81, 73, 0.16);
  --agent-diff-del-gutter-bg: rgba(248, 81, 73, 0.28);
  --agent-diff-del-accent: #f85149;
  --agent-diff-context-bg: transparent;
  --agent-diff-num: #94a3b8;

  /* 浮层/焦点 */
  --agent-focus-ring: 0 0 0 2px rgba(59, 130, 246, 0.6);
  --agent-modal-backdrop: rgba(0, 0, 0, 0.58);
  --agent-modal-shadow: 0 24px 64px rgba(0, 0, 0, 0.5);
  --agent-popover-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
}

body.light-theme {
  --agent-ok: #047857;
  --agent-ok-bg: #ecfdf5;
  --agent-ok-border: #a7f3d0;
  --agent-warn: #b45309;
  --agent-warn-bg: #fffbeb;
  --agent-warn-border: #fde68a;
  --agent-error: #b91c1c;
  --agent-error-bg: #fef2f2;
  --agent-error-border: #fecaca;
  --agent-info: #1d4ed8;
  --agent-info-bg: #eff6ff;
  --agent-info-border: #bfdbfe;
  --agent-neutral: #475569;
  --agent-neutral-bg: #f1f5f9;
  --agent-neutral-border: #cbd5e1;

  --agent-code-bg: #f1f5f9;
  --agent-code-fg: #0f172a;
  --agent-code-border: #cbd5e1;

  --agent-diff-add-bg: #e6ffec;
  --agent-diff-add-gutter-bg: #ccffd8;
  --agent-diff-add-accent: #1a7f37;
  --agent-diff-del-bg: #ffebe9;
  --agent-diff-del-gutter-bg: #ffd7d5;
  --agent-diff-del-accent: #cf222e;
  --agent-diff-context-bg: transparent;
  --agent-diff-num: #64748b;

  --agent-focus-ring: 0 0 0 2px rgba(37, 99, 235, 0.35);
  --agent-modal-backdrop: rgba(15, 23, 42, 0.45);
  --agent-modal-shadow: 0 24px 64px rgba(15, 23, 42, 0.22);
  --agent-popover-shadow: 0 14px 36px rgba(15, 23, 42, 0.18);
}
```

使用规则：

- 徽标/卡片状态 = 图标 + 文本 + 语义色（三选一不单独依赖颜色）；正文与代码正文统一用 `--text-primary`，diff 行不通体染成浅绿/浅红文字，只染背景、行号语义与 +/− 号，保证浅/深主题对比度。
- 代码/参数/结果/命令/diff 的字体统一：`Consolas, "Cascadia Code", ui-monospace, monospace`，字号 12.5px，行高 1.55。
- 通用 `sr-only` 类放到 `agent.css`（项目当前没有）：`position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0;`。

### 2.3 状态字典

#### 2.3.1 Run 状态（`data-state` / `.agent-run-status[data-state]` / `.agent-process[data-state]`）

| 值 | 来源 | 徽标文案 | 图标 | 语义色 | 说明 |
|---|---|---|---|---|---|
| `running` | 活动请求本地态 | 运行中 | `ph-spinner`（旋转） | info | 过程块默认展开；状态行可见 |
| `completed` | `agentStatus` / `agent.status` | 已完成 | `ph-check-circle` | ok | 不显示 `.agent-run-status` 提示 |
| `max_steps` | `agentStatus` / `agent.status` | 已达步数上限 | `ph-warning` | warn | 显示终态提示；最后一步工具标 `skipped` |
| `cancelled` | `cancelled` / 用户停止 | 已停止 | `ph-stop-circle` | neutral | 显示终态提示；未完成工具标 `cancelled` |
| `interrupted` | 启动恢复 | 已中断 | `ph-warning` | warn | 显示终态提示；卡片有 `interrupted`/`expired` 派生状态 |
| `error` | `stream-error` / 不可恢复错误 | 执行出错 | `ph-x-circle` | error | 显示终态提示（含错误信息） |
| `degraded` | 模型不支持工具而降级 | 已降级 | `ph-arrow-counter-clockwise` | info | 显示提示（M4 后端接入） |
| `needs_user` | `agentStatus: 'needs_user'` / 连续失败暂停 | 已暂停 | `ph-hand` | warn | 终态；显示暂停面板（继续 / 停止），见 §3.6。旧数据中的 `paused` 归一化为 `needs_user` |

#### 2.3.2 工具卡片状态（`.agent-tool-card[data-status]`）

| 值 | 标签 | 图标 | 语义色 | 何时出现 / 说明 |
|---|---|---|---|---|
| `pending` | 等待中 | `ph-clock` | neutral | `agent-tool-call` 初始（auto 工具等待调度；同一步内排队） |
| `awaiting_approval` | 待审批 | `ph-hand` | warn | 调用需要确认、审批弹窗待处理（M2） |
| `running` | 执行中 | `ph-spinner` | info | `agent-tool-start` 之后 |
| `ok` | 成功 | `ph-check-circle` | ok | `agent-tool-result.status === 'ok'` |
| `error` | 失败 | `ph-x-circle` | error | 工具执行失败/非零退出/参数无效/未知工具 |
| `denied` | 已拒绝 | `ph-prohibit` | neutral | 用户点“拒绝” |
| `timeout` | 超时 | `ph-hourglass-medium` | error | 工具或命令超时 |
| `cancelled` | 已取消 | `ph-stop-circle` | neutral | 用户停止/run 取消；未完成工具调用 |
| `skipped` | 已跳过 | `ph-skip-forward` | neutral | 达到步数上限时最后一步工具不执行 |
| `unknown` | 结果未知 | `ph-warning-circle` | warn | 中断时写/命令已发出但无结果（`agent-tool-result.status === 'unknown'`） |
| `interrupted` | 因退出而中断 | `ph-warning` | warn | **渲染派生**：历史步骤中是 `pending`/`running` 且 run 被中断 |
| `expired` | 已失效 | `ph-prohibit` | warn | **渲染派生**：历史步骤中是 `awaiting_approval` 且 run 被中断（重启后待审批失效） |

> 派生规则见 §8.6。`skipped` 卡片的状态槽放文本“已跳过”，展开详情里显示说明“已达到步数上限，本步工具未执行。”，不显示“失败”。

#### 2.3.3 审批风险与操作类型

| `risk` | 风险徽标 | 图标 | 操作类型 `operation` → 展示 |
|---|---|---|---|
| `write` | 修改文件 | `ph-pencil-simple` | `create` → 新建文件；`overwrite` → 覆盖文件；`edit` → 编辑文件 |
| `command` | 执行命令 | `ph-terminal-window` | `command` → 执行命令 |
| `network` | 网络访问 | `ph-globe` | `fetch` → 抓取网页（v1 不弹审批，仅保留） |
| `mcp` | MCP 工具 | `ph-plugs` | `mcp` → 调用工具（v1 Agent 不产生） |
| 未知 | 需要确认 | `ph-warning` | 回退显示 `operation` 原始值或“未知操作” |

#### 2.3.4 工具显示名与图标

| `tool` | 显示名 | 图标 |
|---|---|---|
| `list_dir` | 列出目录 | `ph-folder-open` |
| `read_file` | 读取文件 | `ph-file-text` |
| `grep` | 搜索 | `ph-magnifying-glass` |
| `write_file` | 写入文件 | `ph-file-plus` |
| `edit_file` | 编辑文件 | `ph-pencil-simple` |
| `run_command` | 执行命令 | `ph-terminal-window` |
| `fetch_url` | 抓取网页 | `ph-globe` |
| `source === 'mcp'` | `MCP · {server}/{tool}` | `ph-plugs` |
| 其他 | `title`（若后端提供中文显示名）→ 否则原始 `tool` 名 | `ph-wrench` |

- 显示名优先级：上表本地映射 > `event.title`（仅当它非空且不是原始英文名时） > `tool`。不要直接信任模型返回的任何 `title/purpose` 作为目标信息；目标永远来自 `target`/`argsSummary`。
- 目标摘要（`.agent-tool-target`，单行省略，`title` 放全文，超过 2,000 字符的 `title` 截断）：
  - `list_dir`：`path`；缺省或 `.` 显示“工作区根目录”；
  - `read_file`：`path`，带行范围时 `path:{start}-{end}`；
  - `grep`：`{pattern}`（最多 40 字符）+ ` · ` + `path`（缺省 `.` 时用“工作区根目录”）；
  - `write_file`/`edit_file`：`path`；
  - `run_command`：完整命令的第一行（CSS 省略，最多显示一行；全文放卡片详情与 `title`）；
  - `fetch_url`：URL 的 host + pathname（去掉协议；解析失败则原样截断）；
  - MCP：`{server}/{originalTool}`；
  - 无可用信息：`tool` 原始名或“未知工具”。

### 2.4 通用可访问性规则（每个组件都适用）

1. 所有可见按钮必须是原生 `<button type="button">`，有可读名称（文本或 `aria-label`）；不使用可点击 `div`。
2. 图标仅装饰时 `aria-hidden="true"`；状态徽标读给屏幕阅读器时含文案，不只含图标。
3. 自定义折叠控件优先用原生 `<details>/<summary>`（自动获得 Enter/Space 展开与焦点）；自定义弹层自行实现键盘与焦点管理。
4. 所有需要“说明为什么不可用”的按钮使用 `aria-disabled="true"` + 可点击提示，**不用原生 `disabled`**（原生 disabled 不可聚焦且 tooltip 不稳定），并同步更新 `title` 与隐藏的说明文本。仅纯次要操作（例如执行中禁止更换工作区）可用原生 disabled + `title`。
5. 焦点可见：`:focus-visible { outline: none; box-shadow: var(--agent-focus-ring); }`；不要 `outline: none` 后不给替代样式。
6. 动效尊重 `prefers-reduced-motion: reduce`：关闭旋转/脉冲/过渡，保留状态文字。
7. 任何连续每秒跳动的计时文本不进入实时朗读区域（`.request-status-metrics` 用 `aria-hidden="true"`）；阶段变化由 `role="status"` 的短文本节点播报。
8. 错误提示用中文完整句子，包含“发生了什么 + 影响 + 下一步”；不要只显示错误码或英文堆栈（原始错误放 `title` 或详情，可按需保留）。

---

## 3. M1 最小界面

### 3.1 会话级 Agent 开关（M1）

**位置**：`.chat-header` 右侧第一组，位于标题与工作区 chip 之间。`.chat-area` 上同步 `data-mode="chat"|"agent"`。

**DOM 骨架**

```html
<header class="chat-header">
  <div class="chat-title" id="current-chat-title">…</div>

  <div class="chat-header-actions" id="agent-header-actions">
    <div class="agent-mode-switch" id="agent-mode-switch" role="group" aria-label="对话模式">
      <button type="button" class="agent-mode-option active" id="agent-mode-chat-btn"
              data-mode="chat" aria-pressed="true" aria-describedby="agent-mode-disabled-reason"
              title="普通聊天模式">聊天</button>
      <button type="button" class="agent-mode-option" id="agent-mode-agent-btn"
              data-mode="agent" aria-pressed="false" aria-describedby="agent-mode-disabled-reason"
              title="Agent 模式：可调用本地文件和命令工具">Agent</button>
      <span class="sr-only" id="agent-mode-disabled-reason"></span>
    </div>

    <div class="agent-workspace" id="agent-workspace" hidden>
      <!-- 工作区 chip 与弹层，见 3.2 -->
    </div>
  </div>
</header>
```

- `.chat-header .chat-title` 需在没有内联冲突的前提下增加：`min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`（不改 JS 内联 `flex:1`）。
- `.chat-header-actions { display:flex; align-items:center; gap:8px; flex-shrink:0; margin-left:12px; }`。
- 分段控件视觉：外层 `display:inline-flex; padding:2px; border:1px solid var(--border-subtle); border-radius:8px; background:var(--bg-surface-elevated);`；按钮 `height:26px; padding:0 10px; border:0; border-radius:6px; background:transparent; color:var(--text-secondary); font-size:12px;`；`.active { background:var(--bg-surface); color:var(--text-primary); font-weight:500; box-shadow:0 1px 2px rgba(0,0,0,.15); }`；浅色下 active 用白底即可。禁用外观：`[aria-disabled="true"] { opacity:.5; cursor:not-allowed; }` 仍可聚焦。

**状态 → 渲染映射**

| 条件 | `chat` 按钮 | `agent` 按钮 | `#agent-mode-disabled-reason` | 点击被禁用按钮 |
|---|---|---|---|---|
| 当前会话 `mode` 非 agent（含旧数据缺字段），非对比，不忙 | `.active`、`aria-pressed="true"` | 可点、`aria-pressed="false"` | 清空 | — |
| 当前会话 `mode === 'agent'`，不忙 | 可点、`aria-pressed="false"` | `.active`、`aria-pressed="true"` | 若对比被禁用则填对比原因 | — |
| 对比模式生效（`isComparisonActive()` 为真） | 正常（`aria-pressed="true"`） | `aria-disabled="true"`、`aria-pressed="false"`、`title=原因` | “对比模式开启时无法使用 Agent 模式，请先关闭模型对比。” | `showNotification(原因, 'warning', 4000)`，不切换 |
| `isChatBusy()`（生成/工具/审批/压缩中） | `aria-disabled="true"`（若当前不在聊天则也禁用） | `aria-disabled="true"`；若当前已是 Agent 保持 `.active` | “当前对话正在生成，请等待完成或先停止再切换模式。” | 同左 toast，不切换 |
| 其他禁用情形（无） | — | — | — | — |

- `isComparisonActive()` 定义（供 §3.1、`updateComparisonToggleState` 共用）：`state.isComparisonMode || !!当前 chat.isComparisonMode`。即只要对比开关处于开启意图（包括刚点开但尚未选满 2 个模型），就阻止进入 Agent 并禁用 Agent 入口；不要只按“已有 ≥2 个模型”判断。
- 点击禁用按钮只提示，不改变 `aria-pressed`、不保存、不关闭任何浮层。
- **切换行为**：
  - 切到 Agent：关闭已打开的下拉（`#add-dropdown`、`#mcp-selection-dropdown`、`.select-dropdown.show`）；`state.isComparisonMode` 必须为 false（若为真，拒绝切换并提示）；设置 `chat.mode='agent'`、`saveChats()`；同步 UI。若 `chat.messages.length > 0`，toast：“已切换到 Agent 模式。之前的聊天记录会保留，之后发送的消息按 Agent 执行。”；若未选工作区，显示输入提示（不自动弹系统对话框）。
  - 切回聊天：设置 `chat.mode='chat'`、`saveChats()`；同步 UI。若该会话含任意 `msg.agent` 消息，toast：“已切换回聊天模式。已有的 Agent 步骤仍会保留，可在消息中折叠查看。”。输入框、附件、搭档、模型、思考设置保持不变。
  - 切换只允许在 `!isChatBusy()` 时发生；旧数据没有 `mode` 一律按 `'chat'`。新对话默认 `'chat'`。
- **同步函数** `AgentUi.syncModeUi()` 负责：`.chat-area[data-mode]`、按钮 `.active/aria-pressed/aria-disabled/title`、`#agent-workspace` 显隐、`#agent-input-hint` 显隐、隐藏/恢复 `#toggle-search-btn` 与 `.mcp-dropdown-wrapper`、刷新 `#comparison-toggle-btn` 的 Agent 禁用态、关闭已打开的工作区弹层（切回聊天/切换会话时）、必要时调用 `renderChatList()`（徽标变化）。
- **对比按钮禁用（Agent 会话）**：`#comparison-toggle-btn` 加 `aria-disabled="true"`、`.is-disabled`，`title="Agent 模式不支持模型对比，请先切回聊天模式。"`；保留原生 `disabled = isChatBusy()` 的现有行为。若 `aria-disabled` 为真时被点击：`showNotification('Agent 模式不支持模型对比。请先切回聊天模式。','warning',4000)`，不进入对比逻辑。`updateComparisonToggleState()` 与 `AgentUi.syncModeUi()` 都要保持该状态，避免切换聊天后丢失。

**键盘/焦点/可访问性**

- 分段控件是两个按钮，不需要方向键漫游；Tab 顺序：聊天 → Agent → 工作区 chip。Enter/Space 激活。
- 禁用原因同时写入 `title` 与 `#agent-mode-disabled-reason`；两个按钮固定 `aria-describedby="agent-mode-disabled-reason"`。toast 不替代 `aria-live` 说明。
- 切换不抢焦点；焦点留在刚点击的按钮上。

### 3.2 工作区 chip、选择弹层与输入提示（M1）

**位置**：chip 位于 `.chat-header-actions` 内的 `.agent-workspace` 包装中，仅 Agent 会话显示；弹层 `#agent-workspace-popover` 是 `.chat-area` 的直接子元素（在 `.chat-header` 之后，不嵌套在 header 内），绝对定位在 header 下方右侧。输入提示 `#agent-input-hint` 位于 `.input-wrapper` 顶部、`.input-row-main` 之前，仅 Agent 且未选/失效工作区时显示。

**DOM 骨架**

```html
<div class="agent-workspace" id="agent-workspace" hidden>
  <button type="button" class="agent-workspace-chip" id="agent-workspace-chip"
          aria-haspopup="dialog" aria-expanded="false" aria-controls="agent-workspace-popover"
          data-workspace-state="empty">
    <i class="ph ph-folder agent-workspace-chip-icon" aria-hidden="true"></i>
    <span class="agent-workspace-chip-name" id="agent-workspace-chip-name">选择工作区</span>
    <i class="ph ph-caret-down agent-workspace-chip-caret" aria-hidden="true"></i>
  </button>
</div>

<!-- 以下弹层是 .chat-area 的直接子元素，放在 .chat-header 之后 -->
<div class="agent-workspace-popover" id="agent-workspace-popover"
     role="dialog" aria-modal="false" aria-labelledby="agent-workspace-title" hidden>
    <div class="agent-workspace-popover-head">
      <h2 class="agent-workspace-title" id="agent-workspace-title">工作区</h2>
      <button type="button" class="btn btn-icon btn-ghost btn-sm" id="agent-workspace-close-btn"
              aria-label="关闭工作区选择" title="关闭"><i class="ph ph-x" aria-hidden="true"></i></button>
    </div>

    <div class="agent-workspace-current" id="agent-workspace-current">
      <div class="agent-workspace-current-label">当前工作区</div>
      <div class="agent-workspace-current-path" id="agent-workspace-current-path"></div>
      <p class="agent-workspace-note">Agent 只能读写此文件夹内的文件，所有文件与命令操作仅限此目录。</p>
    </div>

    <p class="agent-workspace-loading" id="agent-workspace-loading" hidden>正在读取工作区…</p>
    <ul class="agent-workspace-list" id="agent-workspace-list" role="list"></ul>
    <p class="agent-workspace-empty" id="agent-workspace-empty" hidden>还没有工作区。点击“选择文件夹…”指定允许 Agent 读写的工作目录。</p>

    <div class="agent-workspace-popover-actions">
      <button type="button" class="btn btn-primary btn-sm" id="agent-workspace-choose-btn">
        <i class="ph ph-folder-open" aria-hidden="true"></i> 选择文件夹…
      </button>
    </div>
    <p class="agent-workspace-error" id="agent-workspace-error" role="alert" hidden></p>
</div>
```

列表项（动态生成）：

```html
<li class="agent-workspace-item-row">
  <button type="button" class="agent-workspace-item" data-workspace-id="ws_xxx" aria-current="true"
          title="D:\Program\Compiler\GitFile\chat-in-one">
    <span class="agent-workspace-item-mark"><i class="ph ph-check" aria-hidden="true"></i></span>
    <span class="agent-workspace-item-text">
      <span class="agent-workspace-item-name">chat-in-one</span>
      <span class="agent-workspace-item-path">D:\Program\Compiler\GitFile\chat-in-one</span>
    </span>
    <span class="agent-workspace-item-tag">当前</span>
  </button>
  <button type="button" class="agent-workspace-remove" data-workspace-id="ws_xxx"
          aria-label="从列表移除工作区 chat-in-one" title="仅从列表移除，不删除磁盘文件">
    <i class="ph ph-x" aria-hidden="true"></i>
  </button>
</li>
```

输入提示：

```html
<div class="agent-input-hint" id="agent-input-hint" hidden>
  <i class="ph ph-warning-circle agent-input-hint-icon" aria-hidden="true"></i>
  <span class="agent-input-hint-text" id="agent-input-hint-text" role="status" aria-live="polite"></span>
  <button type="button" class="agent-link-btn" id="agent-input-choose-btn">选择工作区…</button>
</div>
```

**chip 状态 → 渲染映射**

| `data-workspace-state` | 触发 | 文案 | 图标 | `title` / `aria-label` | 点击行为 |
|---|---|---|---|---|---|
| `loading` | 初始化尚未取回工作区列表 | 读取工作区… | `ph-folder` | “正在读取工作区列表” | 可打开弹层（显示加载态） |
| `empty` | Agent 会话没有 `workspaceId` | 选择工作区 | `ph-folder` | “选择工作区” | 打开弹层 |
| `selected` | `chat.workspaceId` 在列表中 | 工作区 `name` | `ph-folder` + 下拉箭头 | “工作区：{name}（{path}）。点击更换工作区” | 打开弹层 |
| `invalid` | `chat.workspaceId` 指向已移除项 | 工作区已移除 | `ph-warning-circle` | “原工作区不可用，点击重新选择工作区” | 打开弹层 |
| 任意 + busy（`isChatBusy()`） | 运行中 | 文案不变 | 不变 | 追加“Agent 正在执行，结束后才能更换工作区。” | 不打开；toast 同句（`warning`） |

- `data-workspace-state="empty"` 与 `invalid` 时 chip 使用 `--agent-warn` 色文字与虚线/警告边框区分（同时有图标与文本）。
- 工作区名称显示在 chip；**完整路径**在 `title`、弹层“当前工作区”以及每个候选项的路径行中完整显示（`word-break: break-all; user-select: text;`），不做首尾省略；弹层路径用等宽字体 12px。

**弹层状态与交互**

| 状态 | 表现 |
|---|---|
| 打开 | `hidden=false`，chip `aria-expanded="true"`，焦点移到：当前选中项（不存在时移到“选择文件夹…”按钮；空列表时也移到该按钮）。`role="dialog" aria-modal="false"`，不锁背景 Tab，但 Tab 离开 chip+弹层区域时自动关闭（系统对话框等待期间除外）。 |
| 关闭 | chip `aria-expanded="false"`；Esc 关闭并把焦点还给 `#agent-workspace-chip`；点击弹层外关闭；`#agent-workspace-close-btn` 关闭并还焦点。 |
| 加载 | 显示 `#agent-workspace-loading`，隐藏空态与列表；`#agent-workspace-popover` 可设 `aria-busy="true"`；失败时 `#agent-workspace-error` 显示“无法读取工作区列表：{message}。请稍后重试。”，列表保留上次数据。 |
| 有列表 | 每项是原生按钮 + 独立移除按钮；当前项 `aria-current="true"` + 勾选 + “当前”标签；选中项点击后：`chat.workspaceId = id`、`saveChats()`、关闭弹层、同步 chip/提示、toast“已选择工作区「{name}」。”、焦点回到 chip。 |
| 选择文件夹 | 点击 `#agent-workspace-choose-btn`，按钮进入原生 disabled、文字变“正在打开…”，调用 `window.api.addAgentWorkspace({ defaultPath: 当前工作区路径或 undefined })`（主进程弹系统目录对话框）。期间不关闭弹层（焦点会随系统对话框离开）。返回：取消（`canceled`/`cancelled` 为真）时恢复按钮文字与焦点；成功时把返回的 `workspace` 自动设为当前会话工作区、更新 `state.agentWorkspaces`、关闭弹层、toast 选择成功、焦点回 chip；失败时在 `#agent-workspace-error` 显示“无法添加该文件夹：{message}。”。 |
| 移除 | `title` 为说明；调用 `window.api.removeAgentWorkspace({id})`。如果主进程返回使用中拒绝，显示“Agent 正在使用该工作区，暂时不能移除。”；当前对话有活动请求时按钮直接不显示/禁用。移除成功后更新列表；若移除的是当前会话的工作区，**保留 `chat.workspaceId` 脏值**使 chip 进入 `invalid` 状态并显示失效提示，让用户明确知道原工作区没了；toast“已移除工作区「{name}」。磁盘上的文件不受影响。”。移除不弹确认框（不删除磁盘文件），但移除按钮有独立 `aria-label`。 |

- 弹层关闭时机补充：打开设置/关于/搭档/对话设置等全屏模态时、切换或新建会话时、切回聊天模式时，先关闭弹层并清空 `#agent-workspace-error`。

**输入提示状态**

- 仅在 `chat.mode === 'agent'` 且工作区状态为 `empty` 或 `invalid` 时显示；文案分别：
  - empty：“尚未选择工作区。可以先聊天，但文件与命令类工具不可用。”
  - invalid：“原工作区已移除或不可用，请重新选择。文件与命令类工具暂不可用。”
- 右侧按钮“选择工作区…”打开同一个弹层（点击后 focus 移入弹层），不是系统对话框直达，避免用户没看到已有列表。
- 运行中（`isChatBusy()`）该按钮原生 `disabled`，`title="Agent 正在执行，结束后才能更换工作区。"`；运行结束后恢复。
- **发送按钮不禁用**：未选工作区仍可发送消息（遵循 PRD；见 §0.2）。模型调用文件/命令工具时主进程拒绝，卡片显示错误“未选择工作区，无法使用文件或命令工具。”，会话不中断。

**API 契约（见 §8.3）**：`listAgentWorkspaces`、`addAgentWorkspace`、`removeAgentWorkspace`；错误需能区分“使用中/重复/取消/失效”（`code` 或明确中文 `error` 均可，UI 归一化）。UI 在 `Agent.initWorkspaces()` 中缓存到 `state.agentWorkspaces`；每次打开弹层可重新拉取一次（静默失败保留缓存）。

**键盘/焦点/可访问性**

- chip：`aria-haspopup="dialog"`、`aria-expanded`、`aria-controls`；打开后焦点进入弹层，关闭还回 chip。
- 弹层不是模态：不设置 `aria-modal="true"`；不使用焦点陷阱；Esc 与 Tab 离开均可关闭。
- 列表项按钮可被 Tab 依次聚焦；移除按钮有 `aria-label`，不依赖“×”图标表达。
- 错误区 `role="alert"`；加载区 `aria-busy`；chip 文本变化用正常可读文本（无需 live region，因为用户主动操作）。
- 原生目录对话框由主进程弹出，UI 不模拟。

### 3.3 输入区联动与侧栏标识（M1）

**Agent 会话中保留的控件**（不改变其现有行为）：`#add-btn`（附件）、`#context-compress-btn`、`#conversation-settings-btn`、搭档/技能区、模型选择 `#model-searchable-select`、`#comparison-toggle-btn`（禁用并解释）、`#message-input`、`#send-btn`/`#stop-btn`、会话设置、温度/Top P、思考过程设置、附件、技能/系统提示词。

**Agent 会话中隐藏的控件**：`#toggle-search-btn`、`.mcp-dropdown-wrapper`（含 `#mcp-dropdown-btn` 与 `#mcp-selection-dropdown`）。用 `.chat-area[data-mode="agent"]` 作用域下的 `display:none !important` 即可；隐藏后不可聚焦，也不改变全局 `state.settings.enableSearch` 的值。切回聊天恢复显示与既有状态。

**发送行为约束（渲染层）**：

- Agent 模式下发送消息：请求体必须带 `mode:'agent'`、`workspaceId`（仅当当前会话工作区 id 存在于 `state.agentWorkspaces`，否则传 `null`）、可选 `agent:{maxSteps?}`（来自 `chat.agentConfig.maxSteps`）；不进入对比请求分支；不把 `state.enabledMcpServerIds` 作为 `mcpServerIds` 发送；不追加 `[System Nudge: Web Search is ENABLED...]` 系统提示后缀（隐藏联网开关的语义是“Agent 由本地工具/网页抓取承担”，不是让隐藏设置继续生效）；其余字段与普通请求一致。
- 若当前会话是 Agent 而 `state.isComparisonMode` 意外为真，按互斥原则只走 Agent 单请求，并在发送前修正 UI 状态（正常流程不会出现）。
- 发送后 `chat.messages` 里的 user 消息格式不变；assistant 消息由 Agent 分支产生（见 §8.5）。

**侧栏 Agent 标识**

- `renderChatList()` 在 `.chat-item-title` 之后、`.chat-actions` 之前插入：
  ```html
  <span class="chat-agent-badge" title="Agent 模式对话">Agent</span>
  ```
  仅当 `chat.mode === 'agent'` 时渲染。样式：`flex-shrink:0; margin-left:4px; padding:1px 6px; border-radius:999px; border:1px solid var(--agent-info-border); background:var(--agent-info-bg); color:var(--agent-info); font-size:10px; line-height:1.6; font-weight:600;`。
- 徽标表示“会话当前处于 Agent 模式”；切回聊天后徽标消失，但 Agent 历史消息内的 `Agent` 消息仍保留自己的过程块标识。导出模式下 checkbox 显示逻辑不受影响；徽标仍在可见。

### 3.4 步骤状态行（M1）

**位置**：活动 assistant 消息 `.message-content` 底部、`.message-actions` 之后的 `.request-status`（沿用现有位置与 1s 更新计时器）。Agent 分支使用结构化子节点，不再把整行当一个 `textContent` 覆盖。

**DOM 骨架**

```html
<div class="request-status" data-agent-status>
  <span class="request-status-phase" role="status" aria-live="polite" aria-atomic="true">步骤 2/20 · 正在执行工具 (1/2)</span>
  <span class="request-status-metrics" aria-hidden="true"> · 首个回复片段 1.2s · 总耗时 12.3s · 已接收 1,234 字符</span>
</div>
```

（普通聊天消息继续用现有单一文本节点，不能改成上面的结构，避免回归。）

**阶段 → 文案映射**

| 本地阶段 | 条件 | `phase` 文案 |
|---|---|---|
| preparing | 请求已发出、尚未收到 `agent-run-start`/`agent-step-start` | `正在准备 Agent 任务…` |
| requesting | 已收到 `agent-step-start`，尚无文本/工具 | `步骤 {step}/{maxSteps} · 正在等待模型响应` |
| thinking | 收到 `stream-chunk.reasoning_content`，本阶段尚无 `content` | `步骤 {step}/{maxSteps} · 正在思考` |
| generating | 收到 `stream-chunk.content` | `步骤 {step}/{maxSteps} · 正在生成` |
| tools | 已收到工具调用且正在执行（含等待调度/执行） | `步骤 {step}/{maxSteps} · 正在执行工具 ({done}/{total})`；数量未知时省略括号，显示 `正在执行工具` |
| approval | 该请求存在待确认审批项 | `步骤 {step}/{maxSteps} · 等待确认：{toolDisplayName}` |
| idle-wait | 仅 `requesting/thinking/generating` 且距最近一次事件/片段 ≥15s | `步骤 {step}/{maxSteps} · 等待服务端继续回复（{seconds}s 未收到新片段，可停止）` |

- `phase` 节点文本更新仅在阶段、步骤或工具计数变化时写入；`metrics` 每秒更新，不触发朗读。
- `metrics` 格式沿用现有：` · {等待首个回复片段 | 首个回复片段 x.xs} · 总耗时 x.xs · 已接收 {N} 字符`（N 用 `toLocaleString()`；字符数=最终文本 buffer 长度 + 思考 buffer 长度）。首字延迟口径沿用 `data.firstTokenLatency`。
- 等待审批时状态行可加 `.request-status-phase.is-awaiting`（`color: var(--agent-warn)`）；超时等待沿用 `.request-status.waiting`（现有 `#b7791f`）或新 token；不再用旧文案“等待服务端继续回复”描述审批/工具阶段。
- 终态时 `.request-status` 随活动消息替换为最终消息而移除；终态提示见 §3.6。
- 活动消息的 `message-scroll` 下方区域在等待首个事件时不应显示“正在生成…”占位旧文案；统一由状态行表达。

**可访问性**：`role="status"` 只放在 `phase` 上，`aria-atomic="true"`；每秒变化的 metrics 用 `aria-hidden="true"`；阶段文本变化（含进入等待审批）会被朗读。`request.phase` 仍以中文短句存于 `state.activeRequests[requestId]` 供兼容，但 Agent 分支按上表生成。

### 3.5 基础工具卡片与消息时间线（M1）

M1 实现卡片外壳与可展开参数/结果预览，工具为 v1 只读自动类；DOM 与 M2 完整卡片统一，M2 只增加状态、diff、错误映射与完整体验，避免二次改结构。

**活动消息 DOM 骨架（运行中）**

```html
<div class="message assistant agent-message" data-run-id="run_xxx" data-run-status="running">
  <div class="avatar"><i class="ph ph-robot" aria-hidden="true"></i></div>
  <div class="message-content">
    <div class="message-scroll">
      <!-- 既有 .thinking-block 原样渲染（有 reasoning 且思考过程开启时） -->

      <div class="agent-notices" role="status" aria-live="polite" hidden></div>

      <details class="agent-process" data-state="running" open>
        <summary class="agent-process-head">
          <i class="ph ph-caret-right agent-process-caret" aria-hidden="true"></i>
          <span class="agent-process-title">执行过程</span>
          <span class="agent-process-stats">3 步 · 5 次工具调用</span>
          <span class="agent-process-state" data-state="running">
            <i class="ph ph-spinner" aria-hidden="true"></i><span>运行中</span>
          </span>
        </summary>
        <div class="agent-process-body">
          <!-- 步骤分组，按首个工具调用惰性创建 -->
          <section class="agent-step" data-step="1">
            <div class="agent-step-head">
              <span class="agent-step-label">第 1 步</span>
              <span class="agent-step-meta">耗时 1.2s</span>
            </div>
            <div class="agent-step-tools">
              <!-- article.agent-tool-card … -->
            </div>
          </section>
        </div>
      </details>

      <div class="agent-answer markdown-body"></div>
    </div>

    <div class="message-actions">
      <button type="button" class="message-action-btn copy-btn" title="复制内容" aria-label="复制最终回复">
        <i class="ph ph-copy" aria-hidden="true"></i>
      </button>
    </div>

    <!-- 仅活动请求存在 -->
    <div class="request-status" data-agent-status>…</div>

    <!-- 仅在完成后由 finishChatRequest 追加 -->
    <div class="message-meta">…</div>
  </div>
</div>
```

**最终消息 DOM 顺序（收尾后）**

PRD 要求“助手回复优先展示最终结论，执行过程放在可折叠步骤块中”：**最终消息里回答在前，过程块在后**；运行中的活动消息则保持“过程在前、流式答案在后”（进度紧跟状态、答案持续在底部出现）。收尾时 `finishChatRequest`/`AgentUi.renderMessage` 用最终消息替换活动消息，并把活动状态下用户手动设置的展开状态（`.agent-process` 与各卡片的 `open`/`data-user-toggled`）迁移到最终 DOM。

```html
<div class="message assistant agent-message" data-run-id="run_xxx" data-run-status="completed">
  <div class="avatar"><i class="ph ph-robot" aria-hidden="true"></i></div>
  <div class="message-content">
    <div class="message-scroll">
      <!-- 1. .thinking-block（如有） -->
      <!-- 2. .agent-notices（如有） -->
      <div class="agent-answer markdown-body">最终回答…</div>
      <!-- 4. 非 completed 终态时：.agent-run-status -->
      <details class="agent-process" data-state="completed">
        <summary class="agent-process-head">…执行过程 · N 步 · M 次工具调用 · 已完成…</summary>
        <div class="agent-process-body"><!-- 步骤与卡片 --></div>
      </details>
    </div>
    <div class="message-actions">…</div>
    <div class="message-meta">…</div>
  </div>
</div>
```

- 没有发生任何工具调用时（纯文本直接回答）：**不渲染 `.agent-process`**，只显示思考块（如有）、`.agent-answer`、meta。
- 过程块出现时机：第一个 `agent-tool-call` 到达时创建并默认 `open`；之前不显示空“执行过程”。
- 过程块标题与统计：`执行过程` + `{stepCount} 步 · {toolCallCount} 次工具调用`；`stepCount` 为已创建的步骤分组数（含 `skipped` 步骤），`toolCallCount` 为该 run 已收到的工具调用总数。运行中实时更新。
- 卡片位置：放在所属步骤的 `.agent-step-tools` 中，按 `agent-tool-call` 到达顺序排列。同一步多个只读工具并行执行时，卡片仍按调用顺序排列，状态各自独立更新（不按完成顺序重排）。
- 步骤分组按需创建：当某 step 的第一个 `agent-tool-call`（包括 `status:'skipped'`）到达时创建；`agent-step-end` 只更新该步骤的 `durationMs`/usage，不创建空分组。`maxSteps` 的终态提示与最后一步 `skipped` 卡片同属该步骤。
- 活动回答文本追加：`stream-chunk.content` 进入 `MessageTextBuffer`（`request.content`），由 `AgentUi.renderActiveAnswer()` 每 100ms 刷新 `.agent-answer`；只重建 `.agent-answer`/思考区的 Markdown 内容，**不得**重建 `.agent-process` 与卡片（保留用户展开状态、按钮和焦点）。
- 卡片“基础”与“完整”的差异：M1 渲染头部（图标、名称、目标、状态徽标、耗时）、可选用途、参数预览、结果预览/截断说明、状态说明；M2 增加退出码、错误映射、diff、完整结果分页、自动展开策略的全部细节。M1 的占位元素可先输出（隐藏），避免 M2 改 DOM 结构。

**工具卡片 DOM 骨架（M1 建好；M2 扩展数据）**

```html
<article class="agent-tool-card" data-call-id="call_1_0" data-tool="read_file"
         data-source="builtin" data-status="ok" data-permission="auto" data-user-toggled="false">
  <details class="agent-tool-details" open>
    <summary class="agent-tool-head">
      <i class="ph ph-file-text agent-tool-icon" aria-hidden="true"></i>
      <span class="agent-tool-name">读取文件</span>
      <span class="agent-tool-target" title="src/js/chat.js">src/js/chat.js</span>
      <span class="agent-tool-status" data-status="ok">
        <i class="ph ph-check-circle" aria-hidden="true"></i>
        <span class="agent-tool-status-text">成功</span>
      </span>
      <span class="agent-tool-duration">12ms</span>
      <i class="ph ph-caret-right agent-tool-caret" aria-hidden="true"></i>
    </summary>
    <div class="agent-tool-body">
      <p class="agent-tool-purpose" hidden><span class="agent-tool-purpose-label">用途：</span><span class="agent-tool-purpose-text"></span></p>

      <section class="agent-tool-section" data-section="args">
        <h4 class="agent-tool-section-title">参数</h4>
        <pre class="agent-tool-pre agent-tool-args"></pre>
        <p class="agent-tool-truncated-note" data-kind="args" hidden></p>
      </section>

      <section class="agent-tool-section" data-section="result">
        <div class="agent-tool-section-head">
          <h4 class="agent-tool-section-title">结果</h4>
          <span class="agent-tool-exit-code" hidden></span>
        </div>
        <pre class="agent-tool-pre agent-tool-result"></pre>
        <p class="agent-tool-truncated-note" data-kind="result" hidden></p>
        <div class="agent-tool-result-actions">
          <button type="button" class="agent-link-btn agent-tool-full-btn" data-action="load-full-result" hidden>查看完整结果</button>
        </div>
        <div class="agent-tool-full-view" hidden>
          <pre class="agent-tool-pre agent-tool-full-text"></pre>
          <div class="agent-tool-full-nav">
            <span class="agent-tool-full-meta"></span>
            <button type="button" class="btn btn-ghost btn-sm agent-tool-full-prev">上一段</button>
            <button type="button" class="btn btn-ghost btn-sm agent-tool-full-next">下一段</button>
            <button type="button" class="btn btn-ghost btn-sm agent-tool-full-close">收起</button>
          </div>
        </div>
      </section>

      <!-- M2：diff 区 -->
      <section class="agent-tool-section" data-section="diff" hidden>
        <!-- .agent-diff，见 4.3 -->
      </section>

      <div class="agent-tool-error" hidden>
        <i class="ph ph-warning-circle" aria-hidden="true"></i>
        <span class="agent-tool-error-text"></span>
      </div>

      <p class="agent-tool-state-note" hidden></p>
    </div>
  </details>
</article>
```

- `<summary>` 内只放文本与图标，不放按钮/链接（避免摘要点击冲突）；原生 Enter/Space 展开。点击 `summary` 时写 `data-user-toggled="true"`（用户已手动操作，后续自动策略不得改它的 `open`）。
- 卡片进入时根据事件/历史加载默认 `open`（§4.4）；程序设置 `open` 不得误触发“用户操作”标记。
- 列表较密：`.agent-step-tools` 内卡片间距 8px；步骤之间用 `1px dashed var(--border-subtle)` 分隔（除第一步外）。
- 历史消息渲染：`AgentUi.renderMessage(fullMsgObj)` 依据 `msg.agent.steps[].toolCalls[]` 建同一卡片 DOM；`argsSummary` 作为参数预览、`outputPreview` 作为结果预览；缺失详情时显示 `详细参数未保存在对话摘要中。`（若该字段缺失）而不是空白区块。

**中途状态说明（M1 基础）**：`pending` → 状态说明“等待执行…”；`running` → “执行中…”（结果区隐藏）；`skipped` → “已达到步数上限，本步工具未执行。”；`cancelled` → “已取消。”。`awaiting_approval` 的文字为“等待你的确认…”，M2 才真正出现。

### 3.6 执行状态落位与终态提示（M1；等待审批在 M2 生效）

**落位矩阵**

| 状态 | 步骤状态行 | 过程块 summary | 工具卡片 | 消息内 `.agent-run-status` | 底部恢复横幅 | 审批弹窗 |
|---|---|---|---|---|---|---|
| 运行中 | 显示阶段/步骤/工具进度/耗时 | “运行中” + 旋转图标 | 随事件流转 `pending→running→ok/error` | 不显示 | 不显示 | 不显示 |
| 等待审批 | `步骤 {step}/{maxSteps} · 等待确认：{toolName}` | 仍“运行中” | 目标任务卡片 `awaiting_approval`“待审批” | 不显示 | 不显示 | **显示（M2）**，列出所有待确认项 |
| 已停止 | 随活动消息移除 | “已停止” | 未完成 → `cancelled` | `data-state="cancelled"`，文案见下 | 不显示 | 关闭并清理 |
| 达到步数上限 | 随活动消息移除 | “已达步数上限” | 最后一步被跳过的调用 `skipped`，其余保留 | `data-state="max_steps"` | 不显示 | 不显示/清理 |
| 中断恢复（重启后） | — | “已中断” | 历史中未完成项派生 `interrupted` / `expired` | `data-state="interrupted"` | **显示**（M3 接入按钮） | 不显示 |
| 执行出错 | 随活动消息移除 | “执行出错” | 未完成 → `cancelled`；已完成的保留 | `data-state="error"` | 不显示 | 清理 |
| `needs_user` 暂停 | `步骤 {step}/{maxSteps} · 任务已暂停，等待你的决定` | “已暂停” | 失败/未执行项保留：失败卡原状态，后续调用 `skipped` | `data-state="needs_user"` + `.agent-pause-panel`（继续 / 停止） | 不显示 | 不显示 |

**终态提示文案（`.agent-run-status > .agent-run-status-text`）**

| 终态 | 图标 | 文案（逐字使用） |
|---|---|---|
| `cancelled` | `ph-stop-circle` | `已停止。未完成的步骤已取消；已写入的文件不会回滚，已生成的内容已保留。` |
| `max_steps` | `ph-warning` | `已达到最大步数（{maxSteps} 步），任务已停止。可以发送“继续”继续完成。` |
| `interrupted` | `ph-warning` | `上次执行在步骤 {N} 被中断，未完成的操作结果未知；已写入的文件不会回滚。`（N 取中断时的步骤号；未知时用“上次执行被中断，未完成的操作结果未知；已写入的文件不会回滚。”） |
| `error` | `ph-x-circle` | `执行出错：{message}。已保留已完成的步骤和已生成的内容。`（无 message 时：`执行出错，任务已停止。已保留已完成的步骤和已生成的内容。`） |
| `degraded` | `ph-arrow-counter-clockwise` | `当前模型未能调用工具，本次已按普通回答完成。`（M4 接入） |
| `needs_user` | `ph-hand` | `工具「{toolName}」连续失败 {count} 次，任务已暂停。等待你的决定。`；下方追加暂停面板（见下） |

- `.agent-run-status` 放在 `.agent-answer` 之后、`.message-scroll` 之内；`role="status"`；样式为一条浅色语义背景条（`data-state` 对应 `--agent-*-bg`/`--agent-*-border`/`--agent-*-text`），左侧图标 + 文本，不覆盖消息正文。
- `completed` 不渲染 `.agent-run-status`；`.agent-process` 的 summary 已显示“已完成”，最终回答与 meta 足够。
- 达到步数上限时**最后一步工具不执行**，卡片显示 `skipped` 与说明；不得把 `skipped` 画成“失败”。
- 错误提示的原始错误可放 `title`；终态提示与现有 `.message-error` 不重复：Agent 消息的致命错误只出现在 `.agent-run-status[data-state="error"]`；普通消息的 `.message-error` 保持原样。`msg.error` 仍写入消息对象，供旧客户端/导出使用。
- 活动请求被停止后（`stopChatRequests` 乐观调用 `finishChatRequest`）即生成终态消息并移除 `.request-status`；审批弹窗关闭；焦点规则见 §6.4。

**needs_user 暂停面板（M2）**

主进程在同一工具连续失败 3 次后发送 `agent-paused`、`agent-notice`（`code:'needs_user'`）并以 `agentStatus:'needs_user'` 结束；不再请求模型，后续工具标 `skipped`。活动阶段面板插入 `.agent-pause-host`；最终消息中由 `AgentUi.appendHistoryTimeline` 渲染在 `.agent-run-status` 之后、`.agent-process` 之前：

```html
<div class="agent-pause-panel" data-state="needs_user">
  <div class="agent-pause-content">
    <div class="agent-pause-title">任务已暂停，等待你的决定</div>
    <div class="agent-pause-desc">工具「{toolDisplayName}」连续失败 3 次，后续调用未执行。请检查原因后继续，或停止本次任务。</div>
    <!-- 可选：<div class="agent-pause-error">最后错误：…</div> -->
  </div>
  <div class="agent-pause-actions">
    <button type="button" class="btn btn-ghost btn-sm agent-pause-stop" data-action="stop" aria-label="停止本次任务">停止</button>
    <button type="button" class="btn btn-primary btn-sm agent-pause-continue" data-action="continue"
            aria-label="继续任务（在输入框发送“继续”）">继续</button>
  </div>
  <div class="agent-pause-feedback" hidden></div>
</div>
```

- `继续`：M2 不自动发起新 run；把 `继续` 填入 `#message-input`（输入框已有内容时不覆盖），聚焦并触发 `input` 事件让输入框自适应高度；面板底部显示“已填入“继续”，发送后将重新开始任务。”。失败计数由主进程在新 run 中自然重置。M3 改为调用续跑流程。
- `停止`：活动请求仍在运行时调用 `stopChatRequests()`；run 已终态时把面板标记为已停止、禁用两个按钮并显示“已停止本次任务。”。普通消息终态不变。
- 面板不持久化决定；历史消息重开后仍显示暂停提示，用户仍可重新发送“继续”。

### 3.7 中断恢复横幅（M1 提供 DOM/文案，M3 接入）

**位置**：`.chat-area` 内、`#message-container` 之后、`#companions-panel` / `.input-area` 之前；固定高度、随聊天区宽度居中。仅当前对话存在 `interrupted` run 或“已终态但消息未落库”的 run 时显示。

**DOM 骨架**

```html
<section class="agent-recovery" id="agent-recovery-banner" role="region" aria-label="Agent 任务恢复"
         data-kind="interrupted" hidden>
  <i class="ph ph-arrow-counter-clockwise agent-recovery-icon" aria-hidden="true"></i>
  <div class="agent-recovery-content">
    <p class="agent-recovery-title" id="agent-recovery-title"></p>
    <p class="agent-recovery-detail" id="agent-recovery-detail"></p>
    <p class="agent-recovery-error" id="agent-recovery-error" role="alert" hidden></p>
  </div>
  <div class="agent-recovery-actions">
    <button type="button" class="btn btn-ghost btn-sm" id="agent-recovery-view-btn">查看记录</button>
    <button type="button" class="btn btn-primary btn-sm" id="agent-recovery-continue-btn">继续执行</button>
    <button type="button" class="btn btn-primary btn-sm" id="agent-recovery-restore-btn" hidden>恢复为消息</button>
  </div>
</section>
```

**变体与文案**

| `data-kind` | 条件 | 标题 | 说明 | 按钮 |
|---|---|---|---|---|
| `interrupted` | 索引中有 `status:'interrupted'` 的 run 属于当前 chat | `上次 Agent 执行在步骤 {N} 被中断` | `写文件或命令的结果可能未知；已写入的文件不会回滚。` | `查看记录`、`继续执行` |
| `unrecorded` | run 已终态但 `chats` 中没有对应 `agentRunId` 的消息（启动对账） | `上次 Agent 执行已完成，但结果没有保存到对话中` | `可以将这次运行的结果恢复为一条消息。` | `查看记录`、`恢复为消息` |

- M1/M2 可以先只接入“状态派生与消息内提示”，横幅的 `继续执行`/`恢复为消息`/`查看记录` 待 M3 主进程 API 就绪后启用；未就绪时按钮不渲染或隐藏（不展示点了没反应的按钮）。
- 当前对话有活动请求时，“继续执行”按钮原生 disabled，`title="当前对话正在执行，结束后才能继续。"`。
- 点击“继续执行”：关闭横幅上的错误提示，调用与发送消息相同的 Agent 请求通道（新 run，`continuationOf: runId`，见 §8.5/§9）；期间按钮 disabled、文案“正在继续…”；失败时在 `#agent-recovery-error` 显示“无法继续执行：{message}”，按钮恢复。成功后隐藏横幅，并按需移除旧 interrupted 消息/更新其状态为“已中断”的样子（保留记录）。
- 点击“恢复为消息”：调用 `getAgentRun` 取摘要，生成一条 `mode:'agent'` 的 assistant 消息（内容取 run 中最终文本），保存并渲染；失败显示“无法恢复为消息：{message}”。
- “查看记录”打开只读运行记录面板（M3）：在对应消息下方或横幅下方插入 `<details class="agent-run-record" open>`，summary 文案“运行记录”，内部复用工具卡片只读渲染；加载文案“正在读取运行记录…”，失败文案“读取运行记录失败：{message}”，不存在/已清理文案“运行记录已不可用（可能已被清理）。”。

```html
<details class="agent-run-record" data-run-id="run_xxx" open>
  <summary class="agent-run-record-head">
    <i class="ph ph-caret-right agent-process-caret" aria-hidden="true"></i>
    <span>运行记录</span>
    <span class="agent-run-record-meta"></span>
  </summary>
  <div class="agent-run-record-body">
    <p class="agent-run-record-loading" role="status">正在读取运行记录…</p>
    <p class="agent-run-record-error" role="alert" hidden></p>
    <div class="agent-run-record-content"></div>
  </div>
</details>
```

- 运行记录内容按步骤分组复用 `.agent-step` / `.agent-tool-card`（只读：卡片里的“查看完整结果”仍可调用分页接口）；`.agent-run-record-meta` 显示 `{status} · {stepCount} 步 · {toolCallCount} 次工具调用`（有数据时）。失败或不可用文案填入 `.agent-run-record-error` 并隐藏 loading，不关闭面板。
- 一个对话存在多个未处理 run 时，只显示最新一条横幅；其对应消息仍各自显示状态。横幅不提供关闭按钮（处理后自然消失）。

---

## 4. M2 完整界面

### 4.1 工具卡片完整设计（M2）

在 §3.5 的 DOM 骨架上补齐数据与状态。**按 `callId` 原地更新**：找到 `[data-call-id="…"]`，更新属性、徽标、耗时、body 内容；不可替换整条消息或整张卡片，避免展开状态、滚动位置与审批按钮丢失。若卡片尚未存在则插入到所属 `.agent-step-tools`（步骤分组不存在则先建，见 §4.4）。

**事件 → 卡片状态**

| 事件 | 卡片变化 |
|---|---|
| `agent-tool-call` | 新建或 upsert：`data-tool/source/permission`、目标、`argsPreview`（或从 `args` 生成）、`purpose`；`status = event.status`（`pending` / `awaiting_approval` / `skipped`）。若已有卡片（重复事件）只更新不变状态。 |
| `agent-approval-request` | 卡片 `status → awaiting_approval`（若尚未是），确保审批弹窗入队（§4.2）。 |
| `agent-approval-resolved` | 清理弹窗项；`decision==='deny'` → 卡片 `denied`；`decision==='cancelled'` → 卡片 `cancelled`；`allow_once`/`allow_session` → 暂不改（等 `agent-tool-start`），若随后无 start 而 run 结束则按取消处理。 |
| `agent-tool-start` | 卡片 `status → running`，`data-status=running`；更新状态行。 |
| `agent-tool-result` | 卡片 `status = result.status`；写入 `durationMs`、`outputChars`、`truncated`、`outputPreview`、`error`、`exitCode`、`diff`；更新状态行。 |
| `stream-end` / `stream-error` / 本地停止 | 所有仍为 `pending`/`awaiting_approval`/`running` 的卡片改为 `cancelled`（如果 run 已中断则按 §8.6 派生）。 |
| 历史加载 | 由 `msg.agent.steps[].toolCalls[]` 重建；按 §8.6 归一化；直接终态，不显示 running 动画。 |

**状态说明与结果区可见性**

| 卡片状态 | 状态说明 `.agent-tool-state-note` | 参数区 | 结果区 | 错误区 |
|---|---|---|---|---|
| `pending` | `等待执行…` | 显示 | 隐藏 | 隐藏 |
| `awaiting_approval` | `等待你的确认…` | 显示 | 隐藏 | 隐藏 |
| `running` | `执行中…` | 显示 | 隐藏（可保留空壳） | 隐藏 |
| `skipped` | `已达到步数上限，本步工具未执行。` | 显示 | 隐藏 | 隐藏 |
| `cancelled` | `已取消。` | 显示 | 隐藏 | 隐藏 |
| `interrupted`（派生） | `应用退出时此步骤尚未完成。` | 显示（若有） | 隐藏 | 隐藏 |
| `expired`（派生） | `审批请求已失效，未执行。需要时请重新发起任务。` | 显示 | 隐藏 | 隐藏 |
| `ok` | 隐藏 | 显示 | 显示结果预览 | 隐藏 |
| `error` | 隐藏 | 显示 | 有输出时显示结果区 | 显示 `.agent-tool-error` |
| `denied` | 隐藏 | 显示 | 隐藏 | 显示错误区（`你拒绝了此操作，未执行。`） |
| `timeout` | 隐藏 | 显示 | 有输出也显示 | 显示错误区（`执行超时，已终止。`） |
| `unknown` | 显示“应用中断，此操作结果未知，请确认后重试。” | 显示 | 隐藏 | 可选显示错误区（同样文案） |

**头部细节**

- 工具名与图标按 §2.3.4 映射；`.agent-tool-target` 单行省略（`min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;`），位于名称之后 `flex:1`。
- 状态徽标结构固定为图标 + `.agent-tool-status-text`；`data-status` 用于配色。徽标 `font-size:11px; padding:2px 8px; border-radius:999px; border:1px solid var(--agent-*-border); background:var(--agent-*-bg); color:var(--agent-*-text/…); white-space:nowrap;`（`neutral` 用 `--agent-neutral*`）。
- 耗时 `.agent-tool-duration` 仅终态显示：`<1000ms` 显示 `{n}ms`，否则 `{x.x}s`；待审批/排队/执行中不显示（运行中的耗时由步骤状态行承担）。历史卡片的 `durationMs` 若缺失则不显示耗时，不显示“NaN”。
- 退出码：`result.exitCode !== null && !== undefined` 时在结果区标题右侧显示 `<span class="agent-tool-exit-code">退出码 {exitCode}</span>`；退出码 0 用中性色，非 0 用 `--agent-error`。命令失败（`error`）必须同时显示退出码。
- 用途：仅在 `purpose` 非空时显示 `<p class="agent-tool-purpose">`；文案前有“用途：”标签。缺失时不显示，不用工具名重复填充（依赖见 §9）。

**参数区**

- 优先用事件 `argsPreview`（已是字符串）或把 `args` 用 `JSON.stringify(args, null, 2)` 格式化；历史上用 `argsSummary`（pretty print）。写入 `<pre>` 用 `textContent`。
- 预览超过 4,000 字符：截断到前 4,000 字符并显示 `.agent-tool-truncated-note[data-kind="args"]`：`参数过大，仅显示前 4,000 字符（共 {n} 字符）。`；后续完整参数通过运行记录查看，不在卡片内加载。
- 空参数显示 `{}`（不是空白）。
- 超长单行不换行，`pre` 横向滚动；`white-space: pre-wrap` 与否：参数统一 `white-space: pre-wrap; overflow-wrap: anywhere;` 以便看路径/中文；命令行字符串在审批弹窗中同样要求完整可见。

**结果区**

- 预览取 `outputPreview`；若 `outputPreview` 缺失且 `error` 为空，则用“（无输出）”；输出中可能包含任意 HTML/脚本，只通过 `textContent` 写入。
- `truncated === true` 或 `outputChars > 预览字符数` 时显示截断说明：`结果已截断：显示前 4,000 字符，共 {n} 字符。`（若实际预览长度不是 4,000，就把“前 4,000 字符”替换为“前 {shown} 字符”）。
- 完整结果按钮：`查看完整结果`（`data-action="load-full-result"`）；点击行为与分页见 §4.6。若主进程 `getAgentToolResult` 尚不可用（M1/M2 早期），隐藏该按钮，仅保留截断说明。
- 命令类卡片：`exitCode` 在标题右侧；`stderr`/stdout 已在 `outputPreview` 内（主进程合并预览），UI 不自行拆分；超时状态用 `timeout` 徽标与错误文案。
- 写/编辑类卡片：终态时若 `diff` 存在，显示 diff 区块（优先于“结果”文本？两者都显示：先结果摘要，再“变更预览”）。结果区展示主进程返回的摘要文本（通常为字节数/行数）；diff 区展示最终变更（与审批时 diff 可能一致；以 `agent-tool-result.diff` 为准）。失败时无 diff 时隐藏 diff 区，错误区显示原因。

**错误区与错误映射**

- `error` 归一化为 `{ code?, message? }`。`.agent-tool-error-text` 选择文案：
  - 已知 `code` 用下表固定中文（不直接显示可能为英文的后端 message，原文放 `title` 或详情供排查）；
  - 未知 code：`执行失败：{message}`；无 message：`执行失败：未知错误`。
- 映射表：

| `code` | 显示文案 |
|---|---|
| `permission_denied` | `你拒绝了此操作，未执行。` |
| `invalid_arguments` | `工具参数无效，未执行。` |
| `unknown_tool` | `当前版本不支持该工具。` |
| `outside_workspace` | `路径超出工作区范围，已拒绝。` |
| `protected_path` | `该路径受保护，不能修改。` |
| `workspace_required` / `no_workspace` | `未选择工作区，无法使用文件或命令工具。` |
| `workspace_unavailable` / `invalid_workspace` | `工作区不可用，请重新选择工作区。` |
| `timeout` | `执行超时，已终止。` |
| `cancelled` | `已取消。` |
| `interrupted_before_completion` | `应用中断，此操作结果未知，请确认后重试。` |
| `command_failed` | `命令执行失败。`（非零退出码在右侧徽标展示） |

- 工具结果中的 stderr 属于不可信数据，只作为结果预览文本。
- `agent-tool-error` 默认不用 `role="alert"`（避免多工具并发时播报风暴）；错误可见即可，重要终态错误用 `.agent-run-status[role=status]`。

**卡片 DOM 内存约束**：历史渲染最多按 `agent` 摘要（≤64KB）内数据构建；不得把完整工具结果注入 DOM（只放预览）；全量结果走分页接口。

### 4.2 审批弹窗（M2）

**打开条件**：当前活动请求收到 `agent-approval-request` 且无对应审批项；一次可以有多项。弹窗固定定位，静态写在 `index.html` 的 `#modal-container` 内（与设置/对比弹窗同级，确保 id 稳定；不使用现有 `.modal-overlay` 类）。**任何路径都不能用 `closeAllModals()` 关闭它**。

**DOM 骨架**

```html
<div class="agent-approval-overlay" id="agent-approval-modal" hidden
     role="dialog" aria-modal="true" aria-labelledby="agent-approval-title"
     aria-describedby="agent-approval-desc">
  <div class="agent-approval-panel">
    <header class="agent-approval-header">
      <div class="agent-approval-heading">
        <h2 id="agent-approval-title">需要你的确认</h2>
        <p id="agent-approval-desc">Agent 请求执行以下操作。在你允许前，不会产生任何改动。</p>
      </div>
      <span class="agent-approval-count" id="agent-approval-count" aria-live="polite">待确认 1 项</span>
      <button type="button" class="btn btn-ghost btn-sm agent-approval-stop" id="agent-approval-stop-btn">停止运行</button>
    </header>

    <div class="agent-approval-body" id="agent-approval-list">
      <article class="agent-approval-item" data-approval-id="apr_xxx" data-call-id="call_1_0"
               data-risk="write" data-submitting="false">
        <div class="agent-approval-item-head">
          <span class="agent-risk-badge" data-risk="write">
            <i class="ph ph-pencil-simple" aria-hidden="true"></i><span>修改文件</span>
          </span>
          <span class="agent-approval-tool">编辑文件</span>
        </div>

        <dl class="agent-approval-fields">
          <div class="agent-approval-field">
            <dt>工作区</dt>
            <dd class="agent-approval-workspace">chat-in-one</dd>
          </div>
          <div class="agent-approval-field">
            <dt>操作类型</dt>
            <dd class="agent-approval-operation" data-field="operation">编辑文件</dd>
          </div>
          <div class="agent-approval-field">
            <dt>绝对路径</dt>
            <dd><code class="agent-approval-path" data-field="path">D:\Program\Compiler\GitFile\chat-in-one\src\a.js</code></dd>
          </div>
          <div class="agent-approval-field">
            <dt>工作区内路径</dt>
            <dd><code class="agent-approval-relpath" data-field="relativePath">src/a.js</code></dd>
          </div>
        </dl>

        <div class="agent-approval-preview" data-kind="diff">
          <!-- .agent-diff 或替换前/后预览，见下 -->
        </div>

        <p class="agent-approval-impact">
          <i class="ph ph-info" aria-hidden="true"></i>
          <span><strong>预期影响：</strong>将修改文件「src/a.js」中的指定内容（新增 3 行，删除 1 行），其余内容保持不变。</span>
        </p>

        <p class="agent-approval-consent-note">允许后仅执行这一次；拒绝后不会执行该操作。</p>

        <p class="agent-approval-invalid" role="alert" hidden>
          审批信息不完整，无法确认。你可以拒绝此操作或停止运行。
        </p>
        <p class="agent-approval-error" role="alert" hidden></p>

        <div class="agent-approval-actions">
          <button type="button" class="btn btn-ghost agent-approval-deny" data-decision="deny">拒绝</button>
          <button type="button" class="btn btn-primary agent-approval-allow" data-decision="allow_once">允许一次</button>
        </div>
      </article>
    </div>

    <footer class="agent-approval-footer">
      <p class="agent-approval-footnote">
        每次写入或命令都需要你单独确认。按 Esc 或点击空白处不会关闭本窗口。
      </p>
    </footer>
  </div>
</div>
```

**布局与样式要点**

- 遮罩：`position:fixed; top:35px; left:0; right:0; bottom:0; z-index:10000; background:var(--agent-modal-backdrop); display:flex; align-items:center; justify-content:center; padding:32px 24px;`，`-webkit-app-region:no-drag`。
- `.agent-approval-panel`：`width:min(720px, 100%); max-height:100%; display:flex; flex-direction:column; background:var(--bg-surface); border:1px solid var(--border-subtle); border-radius:var(--radius-lg); box-shadow:var(--agent-modal-shadow);`。
- header 固定不滚动（`flex-shrink:0`，`padding:18px 22px; border-bottom:1px solid var(--border-subtle)`）；`#agent-approval-list { flex:1; overflow-y:auto; padding:16px 22px; display:flex; flex-direction:column; gap:16px; }`；footer 固定（`flex-shrink:0; padding:12px 22px; border-top:1px solid var(--border-subtle);`）。
- 每项 `.agent-approval-item` 用 `--bg-base` 作底色（深色下形成层次；浅色下 `--bg-base` 为 `#f8fafc`，与 `--bg-surface` 白色面板区分），`border:1px solid var(--border-subtle); border-radius:var(--radius-md); padding:14px 16px;`；不要写死 `#fff`。多项时列表整体滚动。
- 字段 `<dl>` 用两列布局：`dt` 固定 110px、12px、`--text-secondary`；`dd` `min-width:0; overflow-wrap:anywhere; user-select:text;`。窄窗口（≤600px）改一列。
- 路径/命令/内容使用等宽字体，允许换行与选择：`word-break: break-word; overflow-wrap:anywhere;`；命令 `white-space: pre-wrap;`（保留换行，**不省略**），`max-height: 220px; overflow:auto;`，**不允许截断文本本身**。
- 按钮区右对齐：`display:flex; justify-content:flex-end; gap:10px; margin-top:14px;`。`拒绝` 为 ghost；`允许一次` 为 primary。窄窗口（≤600px）按钮 `flex:1;`。
- 头部 `.agent-approval-count` 使用中性小徽标；`#agent-approval-stop-btn` 文案 `停止运行`，样式偏危险：透明底、`color: var(--agent-error)`、hover 用 `--agent-error-bg`。

**每项内容模板（按风险）**

| 风险/工具 | 字段 | 预览区 | 预期影响文案 |
|---|---|---|---|
| `write` + `create` | 工具：写入文件；操作类型：新建文件；工作区；绝对路径；工作区内路径 | 有 `diff` 用 diff；否则“写入内容预览”`<pre>`（最大 4,000 字符 + 截断说明） | `将在工作区内新建文件「{relativePath}」，不会修改其他文件。` |
| `write` + `overwrite` | 同上，操作类型：覆盖文件 | 必须有 `diff`（主进程应提供）；否则回退 `args.content` 预览并标注 | `将覆盖文件「{relativePath}」的现有内容（新增 {a} 行，删除 {d} 行）。此操作无法自动撤销。`（无 diff 统计时省略括号） |
| `write` + `edit`（`edit_file`） | 工具：编辑文件；操作类型：编辑文件；工作区；绝对路径；工作区内路径 | `diff`（主）；否则并列两块“替换前”“替换后”`<pre>`（从 `args.old_string`/`args.new_string` 取，各最多 4,000 字符 + 截断说明）；`replace_all === true` 时操作类型仍为“编辑文件”，影响文案用“所有匹配内容” | `将修改文件「{relativePath}」中的指定内容（新增 {a} 行，删除 {d} 行），其余内容保持不变。`；`replace_all === true` 时：`将替换文件「{relativePath}」中所有匹配的文本（新增 {a} 行，删除 {d} 行），其余内容保持不变。`；无 diff 统计时去掉括号片段 |
| `command` | 工具：执行命令；操作类型：执行命令；字段“完整命令”+“工作目录”（绝对路径 + 工作区内相对路径，来自 `target.cwd` / `args.cwd`；默认 `.` → “工作区根目录”） | 无 diff；命令区域必须完整展示命令，不截断；下方可选 `purpose` | `将在工作区内执行上述命令。命令可能修改工作区文件，或在本机产生其他影响。` |
| `network`（保留） | 工具：抓取网页；操作类型：抓取网页；目标地址（完整 URL，可换行） | 无 diff | `将访问外部地址 {host}。`（v1 不会出现） |
| `mcp`（保留） | 工具：MCP 工具；服务器；工具名 | 无 diff | `将调用 MCP 服务器「{server}」的工具「{tool}」。`（v1 不会出现） |
| 未知 | 工具显示名；操作类型显示原文或“未知操作” | 有 diff 用 diff；有 args 用参数预览 | `该操作可能需要修改文件或执行命令，请仔细确认。`（并显示“信息不完整”校验若缺目标） |

字段顺序（有则显示，无则省略；目标类字段是**必填校验项**）：工具名放 item head（`.agent-approval-tool`）；dl 顺序为 工作区 → 操作类型 → 绝对路径 → 工作区内路径（或 工作区 → 操作类型 → 完整命令 → 工作目录）。操作类型同时在 head 与 dl 重复显示没有必要，**以 dl 内的 `<dt>操作类型</dt><dd>` 为唯一展示位置**。

**信息完整性校验（UI 最后防线）**

- 以下条件全部满足才渲染“允许一次”按钮；否则不显示允许按钮，显示 `.agent-approval-invalid`，只保留“拒绝”与头部“停止运行”：
  - `risk === 'write'`：`target.path` 非空（编辑文件还应有 diff，或 `args.old_string` 与 `args.new_string` 均存在；写入文件需有 diff 或 `args.content`）；
  - `risk === 'command'`：`target.command` 非空；
  - `risk === 'network'`：`target.url` 非空；
  - `risk === 'mcp'`：`target.server` 与工具名非空；
  - 未知风险：至少能显示目标信息，且 `risk` 字段缺失时仍可拒绝。
- 不允许按钮通过隐藏字段/模型 note 绕过校验；预期影响和预览只由 `target`/`args`/`diff` 归一化后生成。
- 审批请求字段缺项本不该由主进程发出（PRD 验收 11）；此校验只作为防御性兜底。

**队列、计数与提交**

- 同一请求的多个待审批项按事件到达顺序追加到 `#agent-approval-list`，不覆盖前一项；`#agent-approval-count` 文案 `待确认 {n} 项`（n 为当前列表项数，实时更新；0 时关闭弹窗）。`#agent-approval-title` 始终“需要你的确认”。
- 已有弹窗时新增项：保持当前焦点不抢焦点；仅更新计数。弹窗从关闭到打开时：记录 `document.activeElement`，显示后把焦点放到**第一项的“拒绝”按钮**（安全默认）。
- 点击“允许一次”或“拒绝”：
  1. 立即给该项 `data-submitting="true"`、`aria-busy="true"`，两个按钮原生 disabled，被点击的按钮文字改为 `正在提交…`，忽略后续点击；
  2. 调用 `window.api.respondAgentApproval({ requestId, approvalId, decision })`，decision 仅 `'allow_once' | 'deny'`；
  3. `{ok:true}` → 等待/同时由 `agent-approval-resolved` 移除该项（若事件先到，按事件清理，重复清理幂等）；不放行/不执行任何本地动作；
  4. `{ok:false, code:'stale'}`，或 `error` 为“审批请求不存在或已失效”等同义失效信息（现有主进程实现返回此形态）→ 移除该项并 toast `该审批已失效，操作未执行。`；若是最后一项则关闭弹窗并还焦点；
  5. 其他失败 → 保持该项，恢复 `data-submitting="false"` 与按钮文案，在 `.agent-approval-error` 显示 `提交失败：{message}。请重试。`（无 message：`提交失败，请重试。`），按钮重新可用；
  6. 成功后该项从列表移除，计数更新；若还有项，焦点移到下一项（或剩余第一项）的“拒绝”按钮；若没有项，关闭弹窗并按 §6.4 归还焦点。
- 头部“停止运行”：点击调用当前请求的停止流程。v1 Agent 只有一个活动请求，可直接复用 `stopChatRequests()` 的乐观收尾；若未来存在并发请求，改为仅针对该 `requestId` 的停止流程，不要误停其他请求。按钮点击后 disabled，文字改 `正在停止…`；弹窗随终态清理关闭。即使 IPC 停止失败，也按现有乐观停止逻辑关闭当前 UI 状态并让用户在消息中看到“已停止”；错误 toast 沿用 `showNotification`（可加前缀 `停止失败：{message}`，但不要改变普通聊天的停止行为）。
- `agent-approval-resolved` 事件：按 `approvalId` 从弹窗移除（若存在）；`decision==='deny'` 卡片立即 `denied`，`cancelled` 立即 `cancelled`；`allow_once` 只移除弹窗项不改卡片状态（等 `agent-tool-start`）。
- 请求终态（`stream-end`/`stream-error`/本地停止/切换前清理）到达：移除该 requestId 下所有项；只剩一个请求且无项时关闭弹窗、还焦点。之后迟到的审批事件因 `getActiveRequest` 不存在被丢弃。
- 弹窗打开中收到新 `agent-approval-request`：追加项、计数更新；不要重新设置焦点到第一项（用户可能正在阅读/操作）。
- 已在 submitting 的项在 `agent-approval-resolved` 后照常移除。

**不可误关规则（必须逐条实现）**

1. 没有关闭按钮、没有“稍后再说”。
2. 点击遮罩空白处（`e.target === #agent-approval-modal`）不做任何操作。
3. `Esc` 在该弹窗上被捕获并 `preventDefault()`；不关闭、不冒泡到其他全局 keydown 处理。
4. 不调用 `closeAllModals()`；不因切换聊天、新建对话、打开设置而关闭（`isChatBusy()` 本身会阻止切换会话/新建；若其他代码尝试调用，审批清理只认“请求已不存在/终态”）；
5. 只有以下之一会使弹窗关闭：所有项已解决；用户点“停止运行”后请求终态；当前请求以 error/cancelled/stream-error 结束；应用退出（重启后该项以“已失效”显示在历史中，不自动执行）。
6. 窗口失焦/重新聚焦不关闭；拖拽标题栏不影响。
7. `aria-modal="true"` 且实现焦点陷阱（§6.4）；不允许 Tab 移出到背景控件。
8. 弹窗打开时 z-index 10000 覆盖标题栏以下全部区域；通知 z-index 10001 仍可见。

**审批弹窗可访问性/焦点**

- `role="dialog"`、`aria-modal="true"`、`aria-labelledby="agent-approval-title"`、`aria-describedby="agent-approval-desc"`。
- 初始焦点：第一项的“拒绝”按钮；保存打开前的 `document.activeElement`。
- 焦点陷阱：收集弹窗内可聚焦元素（排除 `disabled`、`hidden` 的后代），Tab 从最后回到第一，Shift+Tab 从第一回到最后。项被移除导致焦点丢失时，焦点移到剩余项的“拒绝”按钮或（无剩余时）按关闭规则归还。
- 关闭后归还：若当前对话仍忙且有之前的焦点元素且仍在文档中 → 还给原元素；否则若输入框可见且不忙 → `#message-input`；否则若 `#stop-btn` 可见 → `#stop-btn`；否则 `#message-input`。
- 按钮的 submitting 文案变化可被屏幕阅读器读到：`aria-busy` 在 item 上；`.agent-approval-error` 用 `role="alert"`。
- 不要给“允许一次”绑定快捷键；Enter 只触发当前焦点按钮。

### 4.3 Diff 预览（M2，用于审批弹窗与写/编辑工具卡片）

**数据契约**（要求主进程输出；见 §8.9）：
```jsonc
"diff": {
  "additions": 3,
  "deletions": 1,
  "lines": [
    { "type": "context", "oldNumber": 11, "newNumber": 11, "text": "function foo() {" },
    { "type": "del", "oldNumber": 12, "newNumber": null, "text": "  return 1;" },
    { "type": "add", "oldNumber": null, "newNumber": 12, "text": "  return 2;" }
  ],
  "truncated": false
}
```
- UI 需容错：`lines` 元素也可能是带前缀的字符串（`+`/`-`/空格）；此时由 `Agent.normalizeDiff()` 转换为 `{type, text, oldNumber:null, newNumber:null}`，并给 `.agent-diff` 加 `data-no-numbers="true"`，只显示 +/- 栏而不显示伪行号。优先使用结构化行号（计划 §7.5 要求显示行号）。
- 主进程 `agent/diff.js` 当前输出 `type: 'equal' | 'add' | 'remove'` 与 `oldLine` / `newLine`；UI 同时兼容 `context` / `del` 与 `oldNumber` / `newNumber`（渲染时统一为 `context` / `add` / `del` 与 `oldNumber` / `newNumber`）。审批事件与运行记录都使用同一结构。
- `truncated === true` 显示截断说明：“仅显示前 200 行，变更过大。完整内容请打开目标文件查看。” 不提供“加载全部 diff”。
- 主进程裁剪规则仍为 ≤200 行 / 16KB（本次只定义展示契约）。

**DOM 骨架**

```html
<div class="agent-diff" data-truncated="false">
  <div class="agent-diff-head">
    <span class="agent-diff-title">变更预览</span>
    <span class="agent-diff-stats">新增 3 行 · 删除 1 行</span>
  </div>
  <div class="agent-diff-body" role="group" aria-label="变更预览：新增 3 行，删除 1 行" tabindex="0">
    <div class="agent-diff-line context">
      <span class="agent-diff-gutter" aria-hidden="true">
        <span class="agent-diff-num agent-diff-old">11</span>
        <span class="agent-diff-num agent-diff-new">11</span>
        <span class="agent-diff-sign"> </span>
      </span>
      <code class="agent-diff-code">function foo() {</code>
    </div>
    <div class="agent-diff-line del">
      <span class="agent-diff-gutter" aria-hidden="true">
        <span class="agent-diff-num agent-diff-old">12</span>
        <span class="agent-diff-num agent-diff-new"></span>
        <span class="agent-diff-sign">−</span>
      </span>
      <code class="agent-diff-code"><span class="sr-only">删除行：</span>  return 1;</code>
    </div>
    <div class="agent-diff-line add">
      <span class="agent-diff-gutter" aria-hidden="true">
        <span class="agent-diff-num agent-diff-old"></span>
        <span class="agent-diff-num agent-diff-new">12</span>
        <span class="agent-diff-sign">+</span>
      </span>
      <code class="agent-diff-code"><span class="sr-only">新增行：</span>  return 2;</code>
    </div>
  </div>
  <p class="agent-diff-truncated" hidden>仅显示前 200 行，变更过大。完整内容请打开目标文件查看。</p>
</div>
```

**样式规格（写入 `agent.css`）**

```css
.agent-diff {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--bg-surface-elevated);
  overflow: hidden;
  margin: 8px 0 0;
}
.agent-diff-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 8px 12px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
  font-size: 12px;
}
.agent-diff-title { color: var(--text-primary); font-weight: 600; }
.agent-diff-stats { color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.agent-diff-body {
  overflow: auto;
  max-height: 360px;                 /* 审批弹窗与卡片内都限制高度，内部滚动 */
  font-family: Consolas, "Cascadia Code", ui-monospace, monospace;
  font-size: 12.5px;
  line-height: 1.55;
  background: var(--bg-base);        /* 浅色主题为 #f8fafc，深色 #14151a */
}
.agent-diff-line {
  display: grid;
  grid-template-columns: 42px 42px 18px minmax(max-content, 1fr);
  align-items: start;
  min-width: max-content;
}
.agent-diff-line.add { background: var(--agent-diff-add-bg); }
.agent-diff-line.del { background: var(--agent-diff-del-bg); }
.agent-diff-line.context { background: var(--agent-diff-context-bg); }
.agent-diff-gutter {
  display: contents;                 /* 行号与 +/- 仍按 grid 列排布 */
}
.agent-diff-num {
  text-align: right;
  padding: 0 6px;
  color: var(--agent-diff-num);
  user-select: none;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.agent-diff-line.add .agent-diff-sign { color: var(--agent-diff-add-accent); }
.agent-diff-line.del .agent-diff-sign { color: var(--agent-diff-del-accent); }
.agent-diff-line.add .agent-diff-new { background: var(--agent-diff-add-gutter-bg); }
.agent-diff-line.del .agent-diff-old { background: var(--agent-diff-del-gutter-bg); }
.agent-diff-sign {
  text-align: center; padding: 0 2px; color: var(--text-muted);
  user-select: none; font-weight: 600;
}
.agent-diff-code {
  display: block;
  padding: 0 12px 0 4px;
  color: var(--text-primary);
  white-space: pre;
  tab-size: 4;
}
.agent-diff[data-no-numbers="true"] .agent-diff-num { display: none; }
.agent-diff[data-no-numbers="true"] .agent-diff-line { grid-template-columns: 18px minmax(max-content, 1fr); }
.agent-diff-truncated {
  margin: 0; padding: 8px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--agent-warn-bg);
  color: var(--agent-warn);
  font-size: 12px;
}
```
- `data-no-numbers="true"` 放在 `.agent-diff` 自身；深色/浅色值完全来自 §2.2 的 diff 令牌，预览高亮不得写死颜色。
- 代码文本中的 `<`、`&` 必须转义或 `textContent`；行内容里的 HTML 不解析。空行也得渲染出行高（`code` 内容为空字符串时仍占行）。
- 横向滚动使用 `.agent-diff-body` 的 `overflow:auto`；纵向最多 360px，避免撑爆弹窗与消息；超出时内部滚动。
- 长行不自动折行（`white-space: pre`）以保持 diff 对齐；用户可横向滚动或选中复制；不提供复制按钮（可选留待后续）。
- 浅色主题：`--bg-base` 为 `#f8fafc`、`--bg-surface-elevated` 为 `#f1f5f9`，add/del 背景分别为 `#e6ffec`/`#ffebe9`；深色主题为上面定义的 rgba 半透明叠在 `#14151a` 上。两套都必须截图验收。
- 审批弹窗与卡片共用 `.agent-diff`；在审批弹窗里它包在 `.agent-approval-preview` 内，不需要额外改色。

**可访问性**：`.agent-diff-body` `tabindex="0"` + `role="group"` + `aria-label`（含新增/删除行数），键盘可横向滚动；行号与 +/- 对视觉用户可见，读屏通过 `.sr-only` 行前缀（“新增行：/删除行：/未变更：”）获取语义；颜色不作为唯一区分（有 +/− 与文字前缀）。

### 4.4 步骤进度折叠规则（M2，汇总）

**创建与更新**

- 过程块 `details.agent-process` 在该 run 收到第一个 `agent-tool-call` 时创建；之后新工具卡片按 step 归组。
- 步骤分组 `.agent-step` 在对应 step 的首个 `agent-tool-call` 到达时创建；`agent-step-end` 只更新该组的 `.agent-step-meta`：
  - `durationMs` 存在 → `耗时 {x.x}s`（<1000ms 用 `耗时 {n}ms`）；
  - `usage.total_tokens`（或 `usage.prompt_tokens + completion_tokens`）存在 → 追加 ` · {N} tokens`（用 `toLocaleString()`）；
  - 两者都没有 → meta 为空（不显示占位）。
- 过程块 summary 统计实时更新：`{stepCount} 步 · {toolCallCount} 次工具调用`。`stepCount` 是已创建分组数；工具调用计数包含 `skipped`。
- 使用 `data-state` 更新 summary 的状态徽标；`completed`/`max_steps`/`cancelled`/`interrupted`/`error`/`degraded` 取 §2.3.1 的图标与文案。运行中 `ph-spinner` 旋转；`prefers-reduced-motion` 时用静态图标（可换 `ph-circle-notch`）或停用动画。
- 折叠箭头与原生 marker：`.agent-process-head, .agent-tool-head { list-style: none; }` 与 `summary::-webkit-details-marker { display: none; }`；展开时旋转 caret：`.agent-process[open] .agent-process-caret, .agent-tool-details[open] .agent-tool-caret { transform: rotate(90deg); }`（过渡 0.15s，在 `prefers-reduced-motion` 下取消）。

**默认展开/折叠矩阵**

| 对象 | 运行中（首次创建） | 运行终结时（未经用户操作） | 历史加载/重新渲染 | 用户手动操作后 |
|---|---|---|---|---|
| `.agent-process` | `open`（运行中可见进度） | `completed` 且存在最终文本 → 自动收起；`cancelled`/`max_steps`/`interrupted`/`error` → 保持展开 | 默认收起（但内部失败卡片仍按下面规则设置 `open`） | 保持用户选择（`data-user-toggled="true"`），后续任何事件/收尾都不得改 `open` |
| `.agent-tool-card` | `pending`/`awaiting_approval`/`running`/`error`/`timeout`/`denied`/`unknown` → `open`；`ok`/`cancelled`/`skipped` → 收起 | `ok` → 若无用户操作则收起；失败类（`error`/`timeout`/`denied`/`unknown`）保持展开；`cancelled`/`skipped` 收起 | `pending`/`awaiting_approval`/`running` 派生为 `interrupted`/`expired` 时保持收起；`error`/`timeout`/`denied`/`unknown` 展开；其余收起 | 保持用户选择；`data-user-toggled="true"` |
| `.agent-diff` | 无自动折叠；位于卡片/审批弹窗内 | — | 同上 | — |

- “用户手动操作”= 用户点击/键盘触发 `summary` 的 `click` 事件。`click` 时写入 `data-user-toggled="true"`；程序修改 `open` 前不得触发这个标记。
- 收起 `.agent-process` 后再有新卡片/状态变化，不自动重新展开；summary 上的状态徽标与统计保持更新，确保收起时仍能看进度与终态。
- 运行中 `completed` 但最终文本为空（例如模型只调工具后未返回文本）：过程块不自动收起？规则为“completed 且存在最终文本 → 自动收起”，无文本时展开，便于用户看到最后步骤；同时 `.agent-answer` 可显示“模型没有返回文本。”。
- 历史加载的失败卡片默认 `open`，但由于外层过程块收起，用户展开过程块后能直接看到失败详情。
- 任何 DOM 局部更新不得改动用户已设置的手动展开状态；更新前先读取 `open`，更新后保持；禁止 `innerHTML` 重建过程块或卡片。

**自动滚动（避免打断阅读）**

- Agent 活动请求进行时，仅当用户原本就在消息容器底部附近（`scrollHeight - scrollTop - clientHeight <= 120`）或本轮刚发送用户消息时，才随新文本/新卡片滚动到底；用户向上翻阅卡片/旧消息时**不强制滚动**。
- 用户主动发送新消息时仍滚动到底（沿用现有 `scrollToBottom()`）。
- 不需要“回到底部”悬浮按钮（后续可选）；不改变普通聊天的自动滚动行为。

### 4.5 最终回复、统计信息与思考块（M2）

**最终消息内部顺序（自 DOM 顶到底）**

1. `.thinking-block`（现有样式与开关，思考过程内容来自 `msg.content.reasoning_content`；>30,000 字符沿用 `createLongTextView` 分页）。
2. `.agent-notices`（可选，`agent-notice` 通知；空时隐藏）。
3. `.agent-answer`（最终回复正文，**优先展示最终结论**；Markdown 走 `renderMarkdownSafe()`；>30,000 字符用 `createLongTextView` 分页纯文本）。
4. `.agent-run-status`（仅非 `completed` 终态；见 §3.6）。
5. `.agent-process`（仅当至少有 1 个工具调用；历史默认收起，见 §4.4）。
6. `.message-actions`（复制最终回复；无编辑按钮）。
7. `.message-meta`（仅完成后追加）。

> 活动消息（运行中）顺序为“思考 → 通知 → 过程块 → 流式回答”，即 §3.5 的活动骨架；收尾替换为上述最终消息后顺序变为“回答 → 终态提示 → 过程块”。收尾实现必须把活动状态下用户手动设置的展开/收起迁移到最终消息，避免用户展开的步骤在完成瞬间被重置（现有并行实现若用 `renderMessageItem` 整体重绘历史消息，需要在替换前记录后恢复，见 §4.4）。

- 最终回答正文始终是 `msg.content.content`，与现有普通助手消息相同；`getMessageRawText(.message-content)` 必须只返回最终回答文本（设置 `contentDiv.rawText = finalText`；流式中沿用 `contentDiv.messageTextBuffer = request.content`）。复制按钮继续只复制最终文本，不含思考/步骤/统计。
- 助手消息若存在 `agent` 数据，`renderMessageItem()` 应直接委托 `AgentUi.renderMessage(fullMsgObj)`；不要再额外拼 `.message-error`/`.message-warning` 旧块（终态与错误由 `.agent-run-status` 显示）。旧客户端或没有 Agent 渲染器的版本仍能通过 `content.content` 看到最终文本。
- 历史消息若 `msg.agent` 缺失但 `msg.mode === 'agent'`：按普通 assistant 消息降级渲染最终文本（不显示过程块），不报错。
- 思考过程展示开关沿用 `state.settings.enableThinking` 与 `chat.enableThinking` 语义；Agent 不新增单独开关。

**统计信息（`.message-meta`）**

- 沿用现有 `.message-meta` 样式与位置（`.message-content` 末尾、`.request-status` 不存在时），只扩展内容。生成规则（顺序固定）：
  1. 服务商 + 模型：`{providerName} ({model})`；无 provider 信息时用 `{model}` 或 `—`（沿用现有 `find` 逻辑）；
  2. tokens：优先 `msg.agent.usageTotal.total_tokens`，其次 `msg.usage.total_tokens`/`completion_tokens`/`output_tokens`，否则 `—`；始终输出 `{tokens} tokens`（`toLocaleString()`），保证 PRD“每个任务至少可见总 token 用量”；
  3. 字数：`{wordCount} words`（`countMessageWords(finalText)`，沿用现有函数）；
  4. `{stepCount} 步`（`msg.agent.stepCount`，无则用 `steps.length`）；
  5. `{toolCallCount} 次工具调用`（`msg.agent.toolCallCount`，无则累加 steps 内 `toolCalls.length`）；
  6. `首个回复片段 {x.x}s`（存在 `firstTokenLatency` 时）；
  7. `总耗时 {x.x}s`（存在 `totalDurationMs` 时）；
  8. `{time}`（存在时）。
  各部分用 ` · ` 连接，作为单个 `.message-meta` 的纯文本节点（`textContent`）。示例：
  `DeepSeek (deepseek-chat) · 1,234 tokens · 89 words · 3 步 · 5 次工具调用 · 首个回复片段 1.2s · 总耗时 12.3s · 12-14 22:10`
- 不要重复显示：`agent.usageTotal` 与 `usage` 二选一；`.agent-process-stats` 里的步数/工具次数是过程概览，`.message-meta` 是整条消息统计，两者同时存在是预期行为（信息互补），不算重复脏数据。
- 消息内容被截断（`agent.stepsTruncated`）时，在 `.agent-process-body` 顶部显示 `.agent-process-truncated-note`：`步骤摘要过长，仅显示前 {shown} 次工具调用。完整记录请查看运行记录。`；若运行记录接口不可用，用：`步骤摘要过长，仅显示前 {shown} 次工具调用。`。`shown` 为实际渲染的 toolCalls 总数。
- 消息底部不再单独追加“Agent”说明；Agent 身份由会话模式与消息结构体现。

**长文本与流式**

- 活动期间，正文 `content` 与思考 `reasoning` 各自缓冲；Agent 分支的 100ms flush 只更新 `.agent-answer` 与思考内容。如果正文/思考合计 >30,000 字符，沿用 `MessageTextBuffer` 与 `createLongTextView(buffer, followLatest=true)`；**只替换答案/思考容器**，不得把 `.agent-process` 包进长文本视图（现有普通聊天 `renderActiveRequest` 的整块 `innerHTML` 清空逻辑不能复用于 Agent）。
- 完成后，长文本视图重新按字符串生成；确保 `messageContentEl.rawText` 保持完整文本，复制仍拿到全部字符（沿用现有 `rawText`/`messageTextBuffer` 机制）。
- `.agent-answer:empty { display:none; }`（没有文本时不占空白）；完成后若 `completed` 且无任何文本，渲染“模型没有返回文本。”的普通提示（不带错误色）。

### 4.6 长内容截断与展开（M2）

| 内容 | 阈值 | 默认表现 | 展开/获取 | 文案 |
|---|---|---|---|---|
| 卡片目标摘要 | 单行 | CSS 省略；`title` 放全文（>2,000 字符截断） | 详情区可看完整参数/命令 | — |
| 卡片参数预览 | 4,000 字符 | 截断 + 说明 | 不单独展开；完整参数在运行记录（M3） | `参数过大，仅显示前 4,000 字符（共 {n} 字符）。` |
| 卡片结果预览 | 4,000 字符（事件/摘要） | 截断 + 按钮“查看完整结果” | 分页 API（见下） | `结果已截断：显示前 4,000 字符，共 {n} 字符。` |
| Diff | 200 行 / 16KB | 截断 + 说明 | 无（打开目标文件） | `仅显示前 200 行，变更过大。完整内容请打开目标文件查看。` |
| 最终回答/思考 | 30,000 字符（`RICH_TEXT_LIMIT`） | 现有长文本分段（每段约 20,000 字符） | 上一段/下一段/最新内容 | 沿用现有 `createLongTextView` 的“长文本分段显示（共 N 字符）。复制、导出包含全部内容。” |
| 审批内容预览（无 diff 时） | 4,000 字符/块 | 截断 + 说明 | 无（审批聚焦关键片段；完整内容由主进程 diff 提供） | `内容过大，仅显示前 4,000 字符（共 {n} 字符）。` |
| 步骤摘要 | 消息摘要 ≤64KB（主进程/架构上限） | `stepsTruncated` 时只显示前 N 个 | 运行记录（M3） | 见 §4.5 |

**“查看完整结果”交互（需要 `getAgentToolResult`，按 M3 时间表）**

1. 按钮初始：`查看完整结果`；若卡片状态不是终态（`ok`/`error`/`timeout` 等）不显示该按钮；无完整结果接口时隐藏按钮。
2. 点击：按钮变 `正在加载…`、原生 disabled、`aria-busy="true"`；调用 `window.api.getAgentToolResult({ runId, callId, offset: 0, limit: 65536 })`。
3. 成功：显示 `.agent-tool-full-view`，把 `text` 写入 `.agent-tool-full-text`（`textContent`），显示 `.agent-tool-full-meta`：`第 {page}/{totalPages} 段 · 共 {n} 字符`；`page = floor(offset / limit) + 1`，`totalPages = max(1, ceil(totalChars / limit))`。`nextOffset === null` 时 `下一段` 原生 disabled；`offset === 0` 时 `上一段` disabled。`查看完整结果` 按钮隐藏或变 `收起`（推荐整块由 `.agent-tool-full-close` 收起，关闭时释放已加载文本，避免 DOM 积累）。
4. `上一段`/`下一段`：按 `offset ± limit` 再次调用；期间按钮禁用并显示“正在加载…”（或在当前段上显示 `aria-busy`），失败时在卡片内 `.agent-tool-full-error`（`role="alert"`）显示 `完整结果加载失败：{message}。`，恢复按钮状态。
5. `收起`：隐藏整块并清空已加载文本；再次点击“查看完整结果”从 offset 0 重新取。
6. 不可用（`{ok:false, code:'not_found'|'unavailable'}`）：在结果区内显示 `完整结果已不可用（运行记录可能已清理）。`，隐藏按钮。
7. 每页最多 65,536 字符；**禁止**一次拉取全部或把 >64KB 文本直接塞进 DOM；每页只渲染当前页，保证 DOM 体积有界。
8. `getAgentRun` 的只读运行记录面板可使用同样的卡片组件与“查看完整结果”按钮。

- 截断标记在 UI 上以 `--text-muted` 12px 文本 + 警告图标（可选）展示；不隐藏“内容被截断过”这一事实。
- 表单/按钮点击中的临时错误不覆盖已有内容；只追加错误条并恢复按钮。

### 4.7 通知、错误与降级提示（M2 / M4 预留）

- `.agent-notices` 放在 `.agent-answer` 之前的 `.message-scroll` 顶部；每条：
```html
<div class="agent-notice" data-level="warn">
  <i class="ph ph-warning" aria-hidden="true"></i>
  <span class="agent-notice-text">…</span>
</div>
```
- 文本来源：优先 `agent-notice.message`；若为空则按 `code` 映射；未知 code 用 `Agent 提示：{code}`。推荐已知文案：
  - `context_trimmed`：`已自动裁剪较早的步骤记录，以适配模型上下文窗口。`
  - `model_degraded`：`当前模型未能调用工具，本次已按普通回答完成。`
  - `mcp_connect_failed`：`部分 MCP 服务器连接失败，相关工具本次不可用。`（v1 Agent 不出现）
- `agent-limit` 的 `kind`：`max_tool_calls` → `已达到单次工具调用上限，任务已停止。`；`context` → `已达到上下文上限，任务已停止。`；`tokens` → `已达到 token 用量上限，任务已停止。`；`max_steps` 不额外提示（终态提示已覆盖）。作为 `.agent-notice[data-level="warn"]` 显示或由终态提示呈现，二选一避免重复（推荐仅终态没有对应 `agent.status` 时用 notice 显示）。
- 模型能力预检（M4）：若 `capabilities.tools === false` 或主进程提示可能降级，在切换 Agent/发送前的提示槽（可在 `#agent-input-hint` 上方临时 `.agent-notice` 或 toast）显示：`当前模型可能不支持工具调用，Agent 可能会自动降级为普通回答。`；不阻塞发送。降级结束后在消息中显示 `degraded` 终态/提示。
- 工具错误、运行错误、审批错误的中文文案按各组件表格；不得只显示 `Error: ...` 英文原始信息作为唯一反馈。
- 控制台可记录元信息；不得把完整工具输出/密钥写入日志（沿用架构约束）。

### 4.8 设置：全局 Agent 分区与会话覆盖（M2）

**设置页新增第 4 个 tab**（位于“MCP 服务器”之后）：

```html
<div class="settings-tab" data-tab="tab-agent">
  <i class="ph ph-robot" aria-hidden="true"></i>
  <span>Agent</span>
</div>
...
<div id="tab-agent" class="tab-pane">
  <div class="settings-section-title">Agent 设置</div>
  <p class="settings-section-desc">
    Agent 可读写工作区内的文件，并在你逐次确认后修改文件或执行命令。
  </p>

  <div class="form-group">
    <label for="agent-max-steps">最大步数</label>
    <input type="number" id="agent-max-steps" class="model-number-input"
           min="1" max="50" step="1" inputmode="numeric" placeholder="20" aria-describedby="agent-max-steps-hint">
    <p class="parameter-hint" id="agent-max-steps-hint">
      每次 Agent 任务最多请求模型的步数（1–50），默认 20。达到上限后会停止并保留已完成步骤。
    </p>
  </div>

  <div class="form-group">
    <label>权限说明</label>
    <ul class="agent-settings-list">
      <li>读取文件、列目录、搜索与网页抓取会自动执行。</li>
      <li>写入文件、编辑文件与执行命令每次都需要你确认。</li>
      <li>不支持“本会话允许”或永久允许。</li>
      <li>Agent 模式下不提供 MCP 工具箱与联网搜索开关。</li>
    </ul>
    <p class="parameter-hint">工作区在对话顶部的“工作区”按钮中选择与更换。</p>
  </div>
</div>
```

- 打开设置时 `#agent-max-steps` 填 `state.settings.agent?.maxSteps ?? 20`；`openSettings()` 重置 tab 的逻辑会自动把 Agent tab 设为非激活（现有按索引重置），无需改。
- 保存（`handleSettingsSave` 开头或校验阶段）：读取并校验整数 1–50；不合法则 `showNotification('最大步数必须是 1 到 50 之间的整数。','error',5000)`、`input.focus()`，直接 `return` 阻止整页保存（与现有输入校验风格一致）。合法则 `newSettings.agent = { ...(state.settings.agent || {}), version: state.settings.agent?.version ?? 1, maxSteps: n }`（保留主进程补充的其他键，如超时、工具结果上限等），之后继续现有保存流程。保存成功无需额外 toast（沿用现状）。
- 工作区管理不在此页重复；只显示提示文字。

**会话级覆盖（对话设置）**

在 `#conversation-settings-modal` 的 `.conversation-settings-body` 内、模型参数区块之前（或之后）加：

```html
<div class="form-group" id="conversation-agent-settings" hidden>
  <label for="conversation-agent-max-steps">Agent 最大步数（本对话）</label>
  <input type="number" class="model-number-input" id="conversation-agent-max-steps"
         min="1" max="50" step="1" inputmode="numeric" placeholder="使用全局设置（20 步）">
  <p class="parameter-hint" id="conversation-agent-max-steps-hint">
    仅对之后发起的新任务生效。留空使用全局设置。
  </p>
</div>
```

- `openConversationSettings()`：仅当 `chat.mode === 'agent'` 时显示 `#conversation-agent-settings`；填充 `chat.agentConfig?.maxSteps ?? ''`；placeholder 用 `使用全局设置（{globalMaxSteps} 步）`。非 Agent 会话保持 `hidden`，普通聊天界面不变。
- `saveConversationSettings()`：在现有“先校验、后写入 chat”的流程内校验该输入；非法显示 `showNotification('本对话的 Agent 最大步数必须是 1 到 50 之间的整数。','error',5000)` 并中止（不修改任何 chat 字段）。合法时：空值删除 `chat.agentConfig.maxSteps`（若对象空则删除 `chat.agentConfig`）；有值写入整数。保存请求时把 `chat.agentConfig?.maxSteps` 作为 `agent.maxSteps` 随请求发送；全局设置仍由 `settings.agent.maxSteps` 决定。

---

## 5. 文案总表（实现时逐字使用）

> 统一标点：中文冒号/句号/引号；数字用半角；占位符不显示给用户。`{message}` 来自错误对象时若以英文句号结尾也原样放入，避免再造语法。

### 5.1 模式、对比、工作区

| 场景 | 关键 | 文案 |
|---|---|---|
| 模式分段控件 | 组 | `对话模式`（aria-label） |
| 模式按钮 | chat / agent | `聊天` / `Agent` |
| 模式提示 | chat / agent（title） | `普通聊天模式` / `Agent 模式：可调用本地文件和命令工具` |
| Agent 不可用（对比开启） | title + 隐藏描述 + toast | `对比模式开启时无法使用 Agent 模式，请先关闭模型对比。` |
| 切换模式不可用（运行中） | title + 隐藏描述 + toast | `当前对话正在生成，请等待完成或先停止再切换模式。` |
| 对比不可用（Agent） | title + toast | `Agent 模式不支持模型对比，请先切回聊天模式。` / `Agent 模式不支持模型对比。请先切回聊天模式。` |
| 切到 Agent（有历史） | toast | `已切换到 Agent 模式。之前的聊天记录会保留，之后发送的消息按 Agent 执行。` |
| 切回聊天（有 Agent 消息） | toast | `已切换回聊天模式。已有的 Agent 步骤仍会保留，可在消息中折叠查看。` |
| 侧栏徽标 | 文本 + title | `Agent` / `Agent 模式对话` |
| 工作区 chip 未选 | 文本 | `选择工作区` |
| 工作区 chip 失效 | 文本 | `工作区已移除` |
| 工作区 chip 加载 | 文本 | `读取工作区…` |
| 工作区 chip title（选中） | title | `工作区：{name}（{path}）。点击更换工作区` |
| 工作区弹层标题 | h2 | `工作区` |
| 当前工作区标签 | label | `当前工作区` |
| 当前工作区路径下说明 | p | `Agent 只能读写此文件夹内的文件，所有文件与命令操作仅限此目录。` |
| 无工作区 | 列表空态 | `还没有工作区。点击“选择文件夹…”指定允许 Agent 读写的工作目录。` |
| 选择按钮 | 常态 / 选择中 | `选择文件夹…` / `正在打开…` |
| 工作区标记 | 当前项标签 | `当前` |
| 移除按钮 | aria-label / title | `从列表移除工作区 {name}` / `仅从列表移除，不删除磁盘文件` |
| 读取列表失败 | 错误 | `无法读取工作区列表：{message}。请稍后重试。` |
| 打开目录对话框失败 | 错误 | `无法打开文件夹选择窗口：{message}。` |
| 添加失败 | 错误 | `无法添加该文件夹：{message}。` |
| 移除失败 | 错误 | `无法移除工作区：{message}。请稍后重试。` |
| 移除被拒绝（使用中） | 错误 | `Agent 正在使用该工作区，暂时不能移除。` |
| 选择成功 | toast | `已选择工作区「{name}」。` |
| 移除成功 | toast | `已移除工作区「{name}」。磁盘上的文件不受影响。` |
| 未选工作区提示 | 输入提示 | `尚未选择工作区。可以先聊天，但文件与命令类工具不可用。` |
| 工作区失效提示 | 输入提示 | `原工作区已移除或不可用，请重新选择。文件与命令类工具暂不可用。` |
| 输入提示按钮 | 按钮 | `选择工作区…` |
| 运行中不可更换工作区 | toast / title | `Agent 正在执行，结束后才能更换工作区。` |

### 5.2 运行、步骤与终态

| 场景 | 文案 |
|---|---|
| 准备中 | `正在准备 Agent 任务…` |
| 等待模型 | `步骤 {step}/{maxSteps} · 正在等待模型响应` |
| 思考中 | `步骤 {step}/{maxSteps} · 正在思考` |
| 生成中 | `步骤 {step}/{maxSteps} · 正在生成` |
| 执行工具 | `步骤 {step}/{maxSteps} · 正在执行工具 ({done}/{total})`（计数未知：`步骤 {step}/{maxSteps} · 正在执行工具`） |
| 等待确认 | `步骤 {step}/{maxSteps} · 等待确认：{toolDisplayName}` |
| 15s 空闲提醒 | `步骤 {step}/{maxSteps} · 等待服务端继续回复（{seconds}s 未收到新片段，可停止）` |
| 首字/耗时/字符 | `等待首个回复片段` / `首个回复片段 {x.x}s` / `总耗时 {x.x}s` / `已接收 {n} 字符` |
| 过程标题 | `执行过程` |
| 过程统计 | `{steps} 步 · {toolCalls} 次工具调用` |
| 步骤标签 | `第 {step} 步` |
| 步骤耗时 | `耗时 {n}ms` / `耗时 {x.x}s`；含用量：`耗时 {x.x}s · {tokens} tokens` |
| 过程摘要截断 | `步骤摘要过长，仅显示前 {shown} 次工具调用。完整记录请查看运行记录。` |
| 运行结束但无文本 | `模型没有返回文本。` |
| 已停止 | `已停止。未完成的步骤已取消；已写入的文件不会回滚，已生成的内容已保留。` |
| 达到步数上限 | `已达到最大步数（{maxSteps} 步），任务已停止。可以发送“继续”继续完成。` |
| 中断 | `上次执行在步骤 {N} 被中断，未完成的操作结果未知；已写入的文件不会回滚。` |
| 执行出错 | `执行出错：{message}。已保留已完成的步骤和已生成的内容。` |
| 执行出错（无 message） | `执行出错，任务已停止。已保留已完成的步骤和已生成的内容。` |
| 降级 | `当前模型未能调用工具，本次已按普通回答完成。` |
| 连续失败暂停（`needs_user`） | 状态行 `工具「{toolName}」连续失败 3 次，任务已暂停。等待你的决定。`；暂停面板标题 `任务已暂停，等待你的决定`；说明 `工具「{toolDisplayName}」连续失败 3 次，后续调用未执行。请检查原因后继续，或停止本次任务。`；按钮 `继续` / `停止`；继续反馈 `已填入“继续”，发送后将重新开始任务。`；停止反馈 `已停止本次任务。` |
| 达到工具调用上限（notice） | `已达到单次工具调用上限，任务已停止。` |
| 达到上下文上限（notice） | `已达到上下文上限，任务已停止。` |
| 达到 token 上限（notice） | `已达到 token 用量上限，任务已停止。` |
| 上下文裁剪（notice） | `已自动裁剪较早的步骤记录，以适配模型上下文窗口。` |
| 未知 notice code | `Agent 提示：{code}`（message 为空时） |
| 模型可能不支持工具（M4） | `当前模型可能不支持工具调用，Agent 可能会自动降级为普通回答。` |

### 5.3 工具卡片

| 场景 | 文案 |
|---|---|
| 工具名 | 见 §2.3.4（`列出目录`/`读取文件`/`搜索`/`写入文件`/`编辑文件`/`执行命令`/`抓取网页`/`MCP · {server}/{tool}`） |
| 根目录目标 | `工作区根目录` |
| 卡片 section 标题 | `参数` / `结果` / `变更预览` |
| 用途标签 | `用途：` |
| 状态徽标 | 见 §2.3.2（`等待中`/`待审批`/`执行中`/`成功`/`失败`/`已拒绝`/`超时`/`已取消`/`已跳过`/`结果未知`/`因退出而中断`/`已失效`） |
| pending 说明 | `等待执行…` |
| awaiting 说明 | `等待你的确认…` |
| running 说明 | `执行中…` |
| skipped 说明 | `已达到步数上限，本步工具未执行。` |
| cancelled 说明 | `已取消。` |
| interrupted 说明 | `应用退出时此步骤尚未完成。` |
| expired 说明 | `审批请求已失效，未执行。需要时请重新发起任务。` |
| 空结果 | `（无输出）` |
| 空参数 | `{}` |
| 参数截断 | `参数过大，仅显示前 4,000 字符（共 {n} 字符）。` |
| 结果截断 | `结果已截断：显示前 4,000 字符，共 {n} 字符。`（一般化：`结果已截断：显示前 {shown} 字符，共 {n} 字符。`） |
| 查看完整结果 | `查看完整结果` / `正在加载…` / `上一段` / `下一段` / `收起` |
| 分页元信息 | `第 {page}/{totalPages} 段 · 共 {n} 字符` |
| 完整结果加载失败 | `完整结果加载失败：{message}。` |
| 完整结果不可用 | `完整结果已不可用（运行记录可能已清理）。` |
| 历史无输出预览（仅有字符数） | `完整结果未包含在对话摘要中，共 {outputChars} 字符。` |
| 退出码 | `退出码 {exitCode}` |
| 参数缺失详情（历史） | `详细参数未保存在对话摘要中。` |
| 未知错误（无 code） | `执行失败：{message}`；无 message：`执行失败：未知错误` |
| 审批信息不完整 | `审批信息不完整，无法确认。你可以拒绝此操作或停止运行。` |

工具错误 code 映射使用 §4.1 表格中的固定中文。

### 5.4 审批弹窗

| 场景 | 文案 |
|---|---|
| 标题 | `需要你的确认` |
| 说明 | `Agent 请求执行以下操作。在你允许前，不会产生任何改动。` |
| 计数 | `待确认 {n} 项` |
| 停止按钮 | `停止运行` / 提交中 `正在停止…` |
| 风险徽标 | `修改文件` / `执行命令` / `网络访问` / `MCP 工具` / `需要确认` |
| 操作类型 | `新建文件` / `覆盖文件` / `编辑文件` / `执行命令` / `抓取网页` / `调用工具` / `未知操作` |
| 字段名 | `工作区` / `绝对路径` / `工作区内路径` / `操作类型` / `完整命令` / `工作目录` / `目标地址` / `服务器` / `工具名称` |
| 工作区内根目录 | `工作区根目录` |
| 预览标题 | `变更预览` / `写入内容预览` / `替换前` / `替换后` |
| 预期影响标签 | `预期影响：` |
| 预期影响（新建） | `将在工作区内新建文件「{relativePath}」，不会修改其他文件。` |
| 预期影响（覆盖） | `将覆盖文件「{relativePath}」的现有内容（新增 {a} 行，删除 {d} 行）。此操作无法自动撤销。` |
| 预期影响（覆盖，无 diff） | `将覆盖文件「{relativePath}」的现有内容。此操作无法自动撤销。` |
| 预期影响（编辑） | `将修改文件「{relativePath}」中的指定内容（新增 {a} 行，删除 {d} 行），其余内容保持不变。` |
| 预期影响（全部替换） | `将替换文件「{relativePath}」中所有匹配的文本（新增 {a} 行，删除 {d} 行），其余内容保持不变。` |
| 预期影响（编辑，无 diff） | `将修改文件「{relativePath}」中的指定内容，其余内容保持不变。` |
| 预期影响（命令） | `将在工作区内执行上述命令。命令可能修改工作区文件，或在本机产生其他影响。` |
| 预期影响（网络） | `将访问外部地址 {host}。` |
| 预期影响（MCP） | `将调用 MCP 服务器「{server}」的工具「{tool}」。` |
| 预期影响（未知） | `该操作可能需要修改文件或执行命令，请仔细确认。` |
| 预览内容截断 | `内容过大，仅显示前 4,000 字符（共 {n} 字符）。` |
| 操作提示 | `允许后仅执行这一次；拒绝后不会执行该操作。` |
| 按钮 | `拒绝` / `允许一次` / 提交中 `正在提交…` |
| 底部说明 | `每次写入或命令都需要你单独确认。按 Esc 或点击空白处不会关闭本窗口。` |
| 提交失败（普通） | `提交失败：{message}。请重试。`；无 message：`提交失败，请重试。` |
| 审批失效 toast | `该审批已失效，操作未执行。` |

### 5.5 恢复与设置

| 场景 | 文案 |
|---|---|
| 恢复横幅标题（中断） | `上次 Agent 执行在步骤 {N} 被中断` |
| 恢复横幅说明（中断） | `写文件或命令的结果可能未知；已写入的文件不会回滚。` |
| 恢复横幅按钮 | `查看记录` / `继续执行`（继续中 `正在继续…`） |
| 恢复横幅标题（未落消息） | `上次 Agent 执行已完成，但结果没有保存到对话中` |
| 恢复横幅说明（未落消息） | `可以将这次运行的结果恢复为一条消息。` |
| 恢复按钮（未落消息） | `恢复为消息` |
| 继续被阻止（运行中） | `当前对话正在执行，结束后才能继续。` |
| 继续失败 | `无法继续执行：{message}` |
| 恢复消息失败 | `无法恢复为消息：{message}` |
| 运行记录摘要 | `运行记录` |
| 运行记录加载 | `正在读取运行记录…` |
| 运行记录读取失败 | `读取运行记录失败：{message}` |
| 运行记录不可用 | `运行记录已不可用（可能已被清理）` |
| 设置 tab / 标题 | `Agent` / `Agent 设置` |
| 设置说明 | `Agent 可读写工作区内的文件，并在你逐次确认后修改文件或执行命令。` |
| 最大步数 label / hint | `最大步数` / `每次 Agent 任务最多请求模型的步数（1–50），默认 20。达到上限后会停止并保留已完成步骤。` |
| 权限说明标题 | `权限说明` |
| 权限说明条目 | `读取文件、列目录、搜索与网页抓取会自动执行。` / `写入文件、编辑文件与执行命令每次都需要你确认。` / `不支持“本会话允许”或永久允许。` / `Agent 模式下不提供 MCP 工具箱与联网搜索开关。` |
| 工作区提示（设置） | `工作区在对话顶部的“工作区”按钮中选择与更换。` |
| 最大步数校验（全局） | `最大步数必须是 1 到 50 之间的整数。` |
| 会话级最大步数 label | `Agent 最大步数（本对话）` |
| 会话级 placeholder | `使用全局设置（{globalMaxSteps} 步）` |
| 会话级 hint | `仅对之后发起的新任务生效。留空使用全局设置。` |
| 会话级校验 | `本对话的 Agent 最大步数必须是 1 到 50 之间的整数。` |

---

## 6. 可访问性、键盘与焦点（汇总）

### 6.1 键盘操作

| 区域 | 按键 | 行为 |
|---|---|---|
| 模式分段控件 | Tab / Shift+Tab；Enter / Space | 聚焦并按原生按钮激活；Tab 顺序：聊天 → Agent → 工作区 chip（仅 Agent 会话显示/可聚焦） |
| 工作区 chip + 弹层 | Enter/Space 打开；Esc 关闭；Tab 在弹层内移动；Tab 出弹层自动关闭 | 关闭后焦点回 chip；原生系统对话框由主进程处理 |
| 过程块 / 工具卡片 / diff | Enter/Space 在 `<summary>` 上展开/收起 | 原生 `<details>`；diff body 可聚焦后方向键滚动 |
| 消息输入 | Enter 发送、Shift+Enter 换行（现有行为） | Agent 模式不变；未选工作区也可发送 |
| 审批弹窗 | Tab / Shift+Tab 焦点陷阱；Enter/Space 激活按钮；Esc **无动作** | 初始焦点第一项的“拒绝”；遮罩点击无动作 |
| 恢复横幅 | Tab 到按钮；Enter/Space 激活 | 继续按钮运行中 disabled |

- 不新增全局单键快捷键（避免与输入框冲突）；不把 Esc 注册成“关闭审批”。

### 6.2 焦点管理

1. 打开工作区弹层：记录 chip，焦点进入弹层（当前项 → 选择文件夹按钮）；关闭归还 chip。
2. 打开审批弹窗：记录 `document.activeElement`；初始焦点第一项“拒绝”；项移除后焦点移到下一项“拒绝”，无剩余则按 §4.2 归还。
3. 审批提交：不把焦点移到 toast；保持在 disabled 按钮（或移到 item 容器 `tabindex="-1"` 并同步 `aria-busy`，推荐留在按钮上直至移除）；错误时保持/恢复到该项按钮。
4. 停止运行后：终态消息替换活动消息、弹窗关闭，焦点归 `#message-input`（若可见且 `!isChatBusy()`）或记录的原焦点元素（若仍在 DOM）。
5. 切换模式：焦点留在被点击的分段按钮；不抢到工作区或输入框。
6. 关闭弹窗/提交后如原焦点元素已从 DOM 移除（如活动消息被替换），按优先级回退：`#message-input` → `#stop-btn` → `#send-btn` → `document.body`。

### 6.3 实时播报策略

- 步骤状态行：只播报 `phase` 节点变化（`role="status"` 的 span）。避免每 tick 播报耗时/字符数。
- 工具卡片：不逐秒播报；关键的终态可由状态行的阶段变化传达。卡片是普通可访问文本。
- 审批弹窗：计数用 `aria-live="polite"`（变化时简短播报“待确认 N 项”）；错误用 `role="alert"`；`aria-busy` 标识提交。
- `.agent-notices` 整体 `role="status" aria-live="polite"`；新 notice 追加后播报文本。
- `.agent-run-status` 使用 `role="status"`，终态替换/插入时读一遍。
- 不把 `.agent-approval-modal` 设为 `aria-hidden` 的背景；`aria-modal="true"` 足够。

### 6.4 动效与对比度

- `@media (prefers-reduced-motion: reduce)`：`ph-spinner` 旋转动画停止（改用静态图标或保留不旋转），折叠/弹窗过渡关闭，`scroll-behavior: auto`；所有状态文字仍保留。
- 所有状态徽标文本与背景对比度达到 WCAG AA（按 §2.2 配色在浅/深主题分别检查）；细边框不承担唯一信息。
- 不使用 `outline:none` 后不提供焦点样式；hover 与 focus 用同一套可见环。

---

## 7. 与现有界面的兼容注意点

### 7.1 普通聊天的硬性不变式

1. 非 Agent 消息的 DOM（`.message > .avatar + .message-content > .message-scroll`、`.message-actions`、`.request-status` 单文本、`.message-meta` 字符串）与交互保持原样。
2. 普通请求（未带 `mode:'agent'`）继续走 `stream.js` 两轮 MCP 逻辑；渲染层不改其请求字段；不追加/删除任何字段。
3. `#toggle-search-btn` 与 `.mcp-dropdown-wrapper` 仅在 `.chat-area[data-mode="agent"]` 下隐藏；全局设置与普通聊天按钮状态不受影响。切回聊天立即恢复原显示。
4. 对比模式按钮在非 Agent 会话仅受现有 `isChatBusy()` 控制；不要给非 Agent 会话加 Agent 禁用样式。
5. `#comparison-toggle-btn` 点击逻辑在 Agent 会话中被拦截；非 Agent 路径继续现有逻辑（关闭对比时新建对话等）。
6. 普通聊天的 `.request-status` 生成逻辑与 `updateActiveRequestStatus()` 的普通分支不得被改动（保留“正在等待响应”/“等待服务端继续回复”等既有文案与每秒整行更新）。
7. 普通聊天 `finishChatRequest` 的 `status` 映射、`message.error`/`message.warning`、`message-meta` 格式不变。
8. 侧栏项只在 `chat.mode === 'agent'` 时增加徽标；普通会话 DOM 与样式不变。
9. 新对话默认 `mode:'chat'`；旧数据缺 `mode` 按 `'chat'` 处理；不要给旧 chat 对象批量补字段。
10. `getMessageRawText()` 仍只取最终文本；Agent 过程/卡片不写入 `messageTextBuffer`/`rawText`，否则复制按钮会复制出过程内容。

### 7.2 渲染管线接入点（必须按 Agent 分支隔离）

| 现有函数 | 现状 | Agent 分支要求 |
|---|---|---|
| `beginChatRequests(requests)`（`requests.js`） | 用 `renderMessageItem('assistant','')` 创建活动消息；`contentDiv`、状态行等 | 当 `request.mode==='agent'` 时改用 `AgentUi.mountActive(request)` 返回的 `.message.assistant.agent-message`；仍设 `contentDiv.messageTextBuffer = active.content`、`active` 的通用字段与 `state.activeRequests[requestId]`；不要调用会重建结构的方法 |
| `handleStreamStart(data)` | 设 `phase='等待首个回复片段'` 并刷新状态行 | Agent 设阶段 `preparing`（若 `agent-run-start` 已到可设 `requesting`）；状态行走 Agent 分支 |
| `handleStreamChunk(data)` | 累积 content/reasoning、更新 `phase`、100ms flush | Agent 保留缓冲与 100ms flush，但 `phase` 使用 §3.4 的阶段语义；`flushActiveRequest` 对 Agent 调 `AgentUi.renderActiveAnswer(request)`；`stream-chunk.step` 记录到当前步骤，不得触发整块消息重建 |
| `renderActiveRequest(request)` | 每次 `innerHTML` 重建 `.message-scroll`；长文本整块切换 | 若 `request.mode==='agent'` 立即转交 Agent 分支：只更新 `.agent-answer` 与思考内容；不改 `.agent-process`/卡片；长文本只替换答案/思考容器；绝不能清空 `.message-scroll` |
| `updateActiveRequestStatus(request)` | 生成单行文本写入 `.request-status` | Agent：只更新 `.request-status-phase` 与 `.request-status-metrics` 两个 span；15s 空闲提示仅适用于 requesting/thinking/generating；审批/工具阶段不显示“等待服务端继续回复” |
| `finishChatRequest(data)` | 生成普通 assistant 消息并替换、保存、清 active、聚焦 | Agent：按 §8.5 生成带 `mode`/`agent` 的消息；`status` 兼容映射；替换前清理审批；`renderMessageItem` 委托 Agent 渲染；保存；清理 active；`isChatBusy()` 为假时聚焦输入框 |
| `stopChatRequests()` | 乐观 finish + `window.api.stopStream(ids)` | 在 finish 之前/同时调用 `AgentUi.cancelApprovalsForRequests(ids)`（关闭弹窗、清空项、必要时还焦点）；其余逻辑保持 |
| `renderMessageItem(role, content, fullMsgObj)` | 普通消息 DOM 构建 | 若 `role==='assistant' && fullMsgObj?.agent`（或 `fullMsgObj.mode==='agent'` 且有 agent 数据）→ `return AgentUi.renderMessage(fullMsgObj)`；其他角色/消息完全照旧 |
| `renderMessages(messages)` | 循环 `renderMessageItem`；对比列过滤 | 无需改循环；Agent 消息委托后自然渲染；确保对比列过滤不会误把 Agent 消息当普通对比响应渲染（它们无 `comparisonModelId`，已过滤） |
| `renderChatList()` | 会话项模板 | 增加 `chat.mode === 'agent'` 徽标；其余不变 |
| `sendMessage()` | 校验/构请求/写入 user 消息/begin/finish | Agent 分支见 §8.5；不进入 comparison 分支；不追加联网搜索 System Nudge；不发 `mcpServerIds`；其余保持 |
| `switchChat(chatId)` / `createNewChat()` | 切换/新建之后同步对比状态与消息 | 在同步模型/对比/消息之后调用 `AgentUi.syncModeUi()` 与 `AgentUi.syncRecoveryBanner()`；新建默认模式 chat；切到旧对话按缺省 chat 处理 |
| `openSettings()` / `handleSettingsSave()` | 设置页读写 | 新增 `tab-agent` 值读取/校验/合并（§4.8）；不改其他字段 |
| `openConversationSettings()` / `saveConversationSettings()` | 对话设置读写 | 仅 Agent 会话显示/校验/保存 `#conversation-agent-max-steps` → `chat.agentConfig.maxSteps`；先校验后写入 |
| `updateComparisonToggleState()` | 对比开关外观 | 增加 Agent 会话 `aria-disabled` + 原因 title；保留现有 `.active`/多模型按钮逻辑；确保切换聊天/切回聊天后正确刷新 |
| `closeAllModals()`（`ui.js`） | 关闭设置/关于/搭档 | **不要**把 `#agent-approval-modal` 加进清理列表；它不是普通 modal |

### 7.3 现有交互状态冲突

- `updateRequestControls()` 依据 `state.activeRequests` 维护 `#send-btn`/`#stop-btn` 与对比按钮 disabled。Agent 活动请求同样进入 `activeRequests`；`#stop-btn` 可见且可停止（包括审批等待期间）。不要另建一套计时器；沿用 `requestStatusTimer` 调用 Agent 分支状态更新。
- 切换会话/新建对话已被 `isChatBusy()` 阻止；Agent 审批期间也处于 busy，因此正常不会发生“弹窗打开时切走会话”。但 `AgentUi` 仍应按 `requestId` 清理审批，不依赖当前会话。
- 审批弹窗打开时，`closeAllModals()` 不应被触发关闭；新建/切换被 busy 阻止；打开设置若从侧栏点击，遮罩层（z-index 10000）在顶层会拦截点击。不要为了“保险”在 `closeAllModals()` 里调用审批清理。
- 重新渲染消息（如压缩上下文、切换会话、设置保存后调用 `renderMessages`）时若存在 Agent 消息，必须走 `AgentUi.renderMessage`；加载中的活动消息不会被 `renderMessages` 重建（busy 时禁止切换/压缩）。
- 上下文压缩 `compressCurrentChatContext()` 对 Agent 消息按最终文本+步骤摘要处理（主进程/后续）；UI 只读 `msg.content.content`，过程块在重建后仍能渲染；不要将过程块文本计入上下文估算（现有 `buildMessagesForModelPreview` 使用消息内容即可）。
- 用户“编辑并重新发送”只出现在 user 消息；其截断历史逻辑不变；被截断的 Agent 消息的 run 文件由主进程清理策略处理，UI 无需提示。
- `showConfirmDialog`（底部确认条）与审批弹窗不共用；审批确认不使用它。
- 导出/搜索：`export.js` 仍按消息内容导出；如需追加步骤摘要由后续任务处理（不在本规格强制范围）。侧栏搜索只匹配文本；Agent 卡片文本不参与搜索匹配（不改变现有搜索逻辑）。

### 7.4 CSS 与主题兼容

- `agent.css` 在 `src/assets/css/index.css` 末尾 `@import 'agent.css';`；新样式全部前缀 `agent-` 或作用域 `#agent-*`，不重写全局 `.message`、`.message-content`、`.request-status`、`.message-meta`、`.thinking-block`、`.tool-status`。
- 未定义变量（`--brand-alpha` 等）不要使用；需要高亮时用 §2.2 令牌或 `rgba(59,130,246,0.1)` 之类显式颜色并同时配浅色覆盖。不要用 `--bg-blue-light` 等仅适用于浅底通知的变量做深色徽标。
- 现有 `.markdown-body pre` 被强制深色 `#0d1117 !important`；Agent 卡片里的 `<pre>` 不使用 `.markdown-body` 类，改用 `.agent-tool-pre` 的 `--agent-code-bg/fg`，否则浅色主题会错乱。
- `.agent-message .message-content` 需可在宽度上容纳卡片：`.message.assistant.agent-message .message-content { width: 100%; max-width: 100%; padding: 8px 0 4px; }`（深/浅一致）；普通 `.assistant .message-content` 保持不变。为避免 100% 宽度时右侧复制按钮（现有 `.assistant .message-actions { right: -32px }`）被消息容器裁切，只对 Agent 消息追加 `.message.assistant.agent-message .message-actions { right: 4px; top: 4px; }`。消息容器有 24px 内边距，窗口变窄时卡片内部 pre/diff 自己横向滚动，不撑破 `.message-container`。
- `.chat-header` 右侧加入控件后，窄窗口下标题先省略；`.chat-header-actions` 不换行（`flex-shrink:0`），工作区 chip 最大宽度约 220px，名称省略但路径在 title/弹层完整显示。
- 隐藏节点统一 `hidden` 属性并配 `!important` 隐藏规则（见 §1.2）；不要只靠内联 `style.display='none'`（避免与类切换冲突）。
- 深/浅主题验收：模式开关 active 态、工作区 chip 空/选中/失效态、状态徽标全部状态、diff add/del/context、审批弹窗、恢复横幅、长文本分页按钮、设置页 Agent 表单。

### 7.5 测试与旧数据兼容

- 新 preload API（`listAgentWorkspaces`、`onAgentEvent` 等）在渲染层初始化时必须**能力检测**（`typeof window.api.listAgentWorkspaces === 'function'` 或 `window.api.onAgentEvent?.(...)`），缺失时进入降级：模式开关仍可显示但切换时提示不可用？至少不能抛错阻断应用启动；现有 `test:electron` 的 mock IPC 与旧版本 preload 不应因此失败。推荐：初始化时若缺少 `onAgentEvent`/工作区 API，Agent 入口 `aria-disabled` 并给出“当前版本不支持 Agent 模式。” toast，普通聊天不受影响。
- `AgentUi.handleAgentEvent` 注册时保存取消订阅函数（新 `onAgentEvent` 必须返回 unsubscribe，见 §8.3）；不要重复注册。
- 现有 smoke 测试选择器：`#enable-thinking`、`#conversation-enable-thinking`、设置页控件、`.message` 等保持唯一且不被新元素复用 id；新 id 全部 `agent-` 前缀。新增 `#conversation-agent-max-steps`（type=number）不要破坏现有对话设置测试对 `temperature`/`top-p` 与 `input[type=range]` 的断言。
- 旧对话（无 `mode`、无 `workspaceId`、无 `agent` 字段）打开/继续发送与普通聊天完全一致；旧 assistant 消息不被渲染成 Agent 消息。
- 旧导出的 JSON 导入：忽略缺少的新字段；新字段导出/导入由主进程/export 逻辑处理，UI 不做额外假设。
- 旧版本客户端遇到 Agent 消息时仍能看到 `content.content` 最终文本；不要移除 `content` 的常规结构。
- 新增测试（test:electron / test:agent）可用的稳定选择器见 §8.2；避免用文本做唯一断言（文案可能微调，选择器稳定）。

---

## 8. 给客户端开发的集成契约

### 8.1 文件改动与加载顺序

| 文件 | 变更 |
|---|---|
| `index.html` | `.chat-header` 内加 `#agent-header-actions`（模式分段控件 + 工作区 chip）；`#agent-workspace-popover` 放在 `.chat-area` 内 `.chat-header` 之后（不要放进 header）；`.input-wrapper` 顶部加 `#agent-input-hint`；`#message-container` 后加 `#agent-recovery-banner`；`#modal-container` 内加 `#agent-approval-modal`；设置页加 `tab-agent` 与 `#tab-agent`；对话设置加 `#conversation-agent-settings`；脚本在 `chat.js` 后、`events.js` 前加 `src/js/agent.js`、`src/js/agentUi.js`（若主进程/共享需要 `textBudget.js` 按其文档顺序另加） |
| `src/assets/css/index.css` | 末尾 `@import 'agent.css';` |
| `src/assets/css/agent.css` | 新增本文所有 Agent 样式、令牌、隐藏规则、focus-visible、reduced-motion、响应式 |
| `src/js/agent.js` | Agent 数据层：工作区缓存与 API 封装、审批队列与 IPC 封装、事件归一化辅助（`normalizeDiff`、`normalizeTarget`、`normalizeToolCall`、`getToolDisplayName` 等）、请求体 Agent 字段构造 |
| `src/js/agentUi.js` | 所有 Agent DOM 渲染/更新、弹窗、弹层、状态行、恢复横幅、滚动/焦点管理；对外暴露 `AgentUi`（或按项目风格的全局函数） |
| `src/js/state.js` | 新增 UI 状态（见 §8.8） |
| `src/js/init.js` | 初始化时加载工作区列表（能力检测）、加载 interrupted runs（M3）、`setupEvents()` 之后同步模式 UI |
| `src/js/requests.js` | Agent 分支接入（§7.2） |
| `src/js/chat.js` | Agent 消息渲染委托、侧栏徽标、发送请求 Agent 字段、切换会话同步 UI |
| `src/js/events.js` | 绑定模式开关、工作区 chip/弹层、审批弹窗、恢复横幅；注册 `window.api.onAgentEvent`；对比开关 Agent 拦截；对话设置 Agent 字段 |
| `src/js/ui.js` | `updateComparisonToggleState()` 增加 Agent 禁用态；`closeAllModals()` 不触碰审批弹窗 |
| `src/js/settings.js` | Agent 设置 tab 读取/校验/保存；不改变其他设置逻辑 |
| `preload.js` / 主进程 | 按升级计划新增 Agent IPC 与监听器（§8.3）；`onAgentEvent` 必须返回退订函数 |

### 8.2 稳定选择器清单（测试与开发依赖）

| 选择器 | 用途 |
|---|---|
| `#agent-mode-switch`、`#agent-mode-chat-btn`、`#agent-mode-agent-btn`、`[data-mode]` | 模式开关 |
| `#agent-mode-disabled-reason` | 隐藏禁用原因文本 |
| `#agent-workspace`、`#agent-workspace-chip`、`[data-workspace-state]`、`#agent-workspace-popover`、`#agent-workspace-list`、`.agent-workspace-item`、`.agent-workspace-remove`、`#agent-workspace-choose-btn`、`#agent-workspace-error`、`#agent-workspace-current-path` | 工作区 |
| `#agent-input-hint`、`#agent-input-hint-text`、`#agent-input-choose-btn` | 输入提示 |
| `.chat-area[data-mode="agent"]` | 隐藏/显示开关的 CSS/测试钩子 |
| `.chat-agent-badge` | 侧栏 Agent 徽标 |
| `.message.assistant.agent-message`、`[data-run-id]`、`[data-run-status]` | Agent 消息壳 |
| `.agent-process`、`.agent-process-head`、`.agent-process-stats`、`.agent-process-state[data-state]`、`.agent-step[data-step]`、`.agent-step-meta` | 过程块 |
| `.agent-tool-card`、`[data-call-id]`、`[data-tool]`、`[data-status]`、`[data-permission]`、`.agent-tool-head`、`.agent-tool-status-text`、`.agent-tool-target`、`.agent-tool-duration`、`.agent-tool-args`、`.agent-tool-result`、`.agent-tool-error`、`.agent-tool-state-note`、`.agent-tool-full-btn`、`.agent-tool-full-view` | 工具卡片 |
| `.agent-diff`、`[data-truncated]`、`.agent-diff-line.add/.del/.context`、`.agent-diff-body`、`.agent-diff-stats` | diff |
| `.agent-answer`、`.agent-run-status[data-state]`、`.agent-notices`、`.agent-notice[data-level]` | 回答/终态/通知 |
| `.agent-pause-panel[data-state="needs_user"]`、`.agent-pause-title`、`.agent-pause-desc`、`.agent-pause-continue`、`.agent-pause-stop`、`.agent-pause-feedback` | needs_user 暂停提示（M2） |
| `.request-status[data-agent-status]`、`.request-status-phase`、`.request-status-metrics` | 活动状态行 |
| `#agent-approval-modal`、`.agent-approval-item[data-approval-id][data-risk][data-submitting]`、`.agent-approval-allow`、`.agent-approval-deny`、`#agent-approval-stop-btn`、`#agent-approval-count`、`.agent-approval-error` | 审批弹窗 |
| `#agent-recovery-banner[data-kind]`、`#agent-recovery-view-btn`、`#agent-recovery-continue-btn`、`#agent-recovery-restore-btn`、`#agent-recovery-error` | 恢复横幅 |
| `#agent-max-steps`、`#tab-agent`、`[data-tab="tab-agent"]` | 设置页 |
| `#conversation-agent-settings`、`#conversation-agent-max-steps` | 对话设置覆盖 |
| `.agent-run-record` | 运行记录面板（M3） |

约定：`#agent-*` 与 `agent-` 类名为稳定接口；内部实现类可增但不要改名；`data-status`/`data-state`/`data-risk`/`data-kind`/`data-level` 的取值以本文表格为准。若复用工作树中已有的 M1 实现，先按附录 A 与现有选择器对齐并只保留一套命名（已实现部分可沿用现有 ID，正文列出的选择器视为等价映射）。

### 8.3 Preload / IPC 契约（渲染层期望的最小形状）

> 命名沿用升级计划 §3.5；若主进程实现采用其他字段名，请在 `preload`/`agent.js` 中归一化为以下形状，再交给 UI 组件。所有返回都可包含 `ok`。

| API | 载荷 | 渲染层期望返回 | 用途 |
|---|---|---|---|
| `window.api.onAgentEvent(cb)` | 回调 `(data) => void` | **返回取消订阅函数** | 监听 `agent-event`；启动时注册一次，保存退订 |
| `window.api.onStreamStart/Chunk/End/Error(cb)` | 现有监听器 | 保持现状（可不返回退订） | 文本流与终态仍走原通道；`stream-chunk` 可能带 `step`、`seq`；`stream-end` 追加 `agentRunId/agentStatus/steps/usageTotal/stepsTruncated` |
| `window.api.stopStream(requestIds)` | 现有 | 现有 | 停止运行（含审批挂起）；审批弹窗“停止运行”复用 |
| `window.api.respondAgentApproval({ requestId, approvalId, decision })` | `decision: 'allow_once'` 或 `'deny'`（UI 不发送 `allow_session`） | `{ok:true}`，或 `{ok:false, code?, error?}`；`code:'stale'` 或 `error` 含“不存在/已失效”时按失效处理（现有主进程返回 `{ok:false, error:'审批请求不存在或已失效'}`） | 审批选择；失效表示请求/审批项已不挂起 |
| `window.api.listAgentWorkspaces()` | — | 数组 `[{id,name,path,addedAt}]`，或 `{ok:true, workspaces:[…]}`；UI 两种都归一化（现有主进程返回数组） | 初始化/刷新工作区 |
| `window.api.addAgentWorkspace({ defaultPath? })` | 主进程弹 `dialog.showOpenDialog({properties:['openDirectory','createDirectory']})` | `{ok:true, workspace, workspaces}`，或 `{ok:false, canceled:true, workspaces}`（取消），或 `{ok:false, error, workspaces}`；取消标记 `canceled`/`cancelled` 都识别 | 选择文件夹 |
| `window.api.removeAgentWorkspace({ id })` | — | `{ok:true, workspaces}` 或 `{ok:false, code:'in_use' 或 'error', error}` | 移除列表项（不删除磁盘） |
| `window.api.getAgentRun({ runId })` | — | `{ok:true, header, records}` 或 `{ok:false, code:'not_found' 或 'error', error}` | M3 查看记录/恢复为消息 |
| `window.api.getAgentToolResult({ runId, callId, offset, limit })` | 默认 `limit: 65536` | `{ok:true, text, offset, totalChars, nextOffset}`（`nextOffset:null` 表示最后一段）或 `{ok:false, code:'not_found' 或 'error', error}` | 完整结果分页 |
| `window.api.listAgentRuns({ status?, chatId? })` | — | `{ok:true, runs:[{runId, chatId, status, startedAt, updatedAt, stepCount, toolCallCount, modelName}]}` | M3 启动恢复/对账 |
| 现有 `saveSettings(settings)` | — | 现有 | 保存 `settings.agent.maxSteps` |
| 现有 `saveChats(chats)` | — | 现有 | 保存 `chat.mode/workspaceId/agentConfig` 与 Agent 消息 |

- 所有 `agent-event`/IPC 必须沿用主进程 `isTrustedIpcSender` 守卫（主进程职责，不在 UI 规格展开）。
- UI 在初始化时做能力检测：`onAgentEvent` 不存在 → Agent 模式入口禁用并提示“当前版本不支持 Agent 模式。”；工作区 API 缺失 → 打开弹层时显示读取失败文案。
- 新一轮事件必须带 `requestId`（沿用统一信封）；UI 用 `getActiveRequest(data)` 过滤非活动请求，未知事件类型直接忽略（前向兼容）；`seq` 仅用于诊断/去重，不可假设跨请求单调。
- 同一 `approvalId` 重复事件、同一 `callId` 重复结果：幂等处理（upsert；不重复插入卡片；不重复弹审批）。

### 8.4 `agent-event` → UI 行为

| 事件 | UI 行为（均在找到活动请求后） |
|---|---|
| `agent-run-start` | 记录 `runId`、`maxSteps`、`workspace` 快照；初始化阶段 `preparing`→`requesting`；不创建过程块 |
| `agent-context-loaded` | 记录（可放运行记录/诊断）；不在主界面额外渲染 |
| `agent-step-start` | 记录当前 `step/maxSteps`；更新状态行 `requesting`；不创建空步骤组 |
| `stream-chunk`（含 step） | 累积文本/推理；更新阶段与 `.agent-answer`/思考块（100ms flush）；记录首字延迟；不触碰卡片 |
| `agent-tool-call` | 建/更新步骤组与卡片（§4.1）；更新过程统计；按默认策略设置 `open`；状态行切到 `tools` |
| `agent-approval-request` | 卡片 `awaiting_approval`；审批项入队；首次打开弹窗（含初始焦点）；更新状态行 `approval` |
| `agent-approval-resolved` | 移除对应弹窗项；按 decision 更新卡片；关闭/聚焦/计数处理 |
| `agent-tool-start` | 卡片 → `running`；状态行 `tools` |
| `agent-tool-result` | 卡片终态与详情（§4.1）；触发折叠策略；更新统计与状态行 |
| `agent-step-end` | 更新步骤 `meta`（耗时/usage）；不新建 DOM |
| `agent-notice` | 追加 `.agent-notice`（按 code 映射，见 §4.7） |
| `agent-limit` | 记录；仅在对应终态无专属提示时显示 notice 文案（§4.7） |
| `stream-start`（现有） | Agent 分支初始阶段改 `preparing`；初始化计时 |
| `stream-end`（现有 + agent 字段） | 完成收尾（§8.5）；清理审批弹窗；更新状态；替换活动消息；保存；释放 active |
| `stream-error`（现有） | 生成 `agent.status='error'` 消息；错误文案进 `.agent-run-status`；清理审批与活动态；保留已有文本与步骤 |

### 8.5 请求、会话与消息数据

**Agent 请求载荷（渲染层 → 主进程）**

```jsonc
{
  "requestId": "…", "endpoint": "…", "providerId": "…", "modelName": "…",
  "systemPrompt": "…", "messages": [ /* prepareMessagesForModel 结果，保持现状 */ ],
  "chatId": "…", "enableThinking": true,
  "temperature": 0.7, "top_p": 1,                    // 仅用户显式设置时带，同现状
  "mode": "agent",
  "workspaceId": "ws_xxx",                           // 当前会话工作区在注册表中存在时；否则 null
  "agent": { "maxSteps": 12 },                        // 仅会话覆盖存在时带；否则省略
  "modelCapabilities": { "vision": false, "reasoning": true, "tools": true },
  "contextWindowTokens": 131072,                      // 有元数据时带，同估算口径
  "agentRunRefs": [ /* 历史 Agent 消息引用；M3，按架构 §3.11 */ ]
  // 不发 mcpServerIds；不追加联网搜索 System Nudge；不进入对比分支
}
```

**会话字段**（可选，缺省兼容）：`chat.mode`（`'chat'|'agent'`，缺省 `'chat'`）、`chat.workspaceId`、`chat.agentConfig.maxSteps`（可选，1–50 整数）。切换模式只改 `chat.mode`（及本会话已选 `workspaceId` 保留），不重置模型/系统提示/技能/温度/附件。

**assistant 消息（Agent）**

```jsonc
{
  "role": "assistant",
  "content": { "content": "最终回答文本", "reasoning_content": "…" },
  "mode": "agent",
  "requestId": "…", "providerId": "…", "model": "…",
  "status": "complete",                 // 兼容既有：error → 'error'；cancelled → 'cancelled'；其余 'complete'
  "error": null, "usage": { /* 最后一步或累计，沿用现有 */ },
  "finishReason": "…", "firstTokenLatency": 1200, "totalDurationMs": 12345,
  "time": "12-14 22:10",
  "agent": {
    "runId": "run_xxx",
    "status": "completed",              // completed | max_steps | cancelled | error | degraded | interrupted（恢复时）
    "stepCount": 3,
    "toolCallCount": 5,
    "usageTotal": { "total_tokens": 1234 },
    "steps": [
      {
        "step": 1, "finishReason": "tool_calls", "usage": { }, "durationMs": 1200,
        "toolCalls": [
          {
            "callId": "call_1_0", "tool": "read_file", "source": "builtin",
            "title": "读取文件", "permission": "auto", "decision": "auto",
            "status": "ok", "argsSummary": { "path": "src/js/chat.js" },
            "durationMs": 12, "outputChars": 1234, "truncated": false,
            "outputPreview": "前 4KB…", "error": null, "exitCode": null,
            "diff": null,
            // 建议新增（见 §8.9，历史卡片用）：
            "purpose": "…", "target": { "path": "…", "relativePath": "…" }
          }
        ]
      }
    ],
    "stepsTruncated": false
  }
}
```

- `finishChatRequest()` 的 Agent 分支组装：`agent` 来源优先 `data.steps` 与 `data.usageTotal/agentRunId/agentStatus/stepsTruncated`；缺失时由 `request.agentState` 生成同形数据。`status` 按上面兼容映射（`agent.status` 单独保存真实状态）。`error` 保留字符串；`warning` 不用于承载 max_steps（由 `agent.status` 控制）。
- `msg.agent.status === 'interrupted'` 可在启动恢复时由主进程/渲染层更新；若消息原本没有 `agent` 但有 run 索引，按 M3 对账处理。
- 导出/导入：新字段作为附加数据保留；旧数据缺字段不报错。UI 渲染时始终对缺失字段做兜底。

### 8.6 视图模型归一化（live ↔ 历史）

所有卡片用同一 `ToolViewModel` 字段（由 `Agent.normalizeToolCall(eventOrStored, context)` 生成）：

```js
{
  callId, step, tool, source, title,
  displayName, icon,                 // §2.3.4 映射
  permission, status,                // 状态字典（含派生 interrupted/expired）
  statusLabel, statusIcon,
  target,                            // { path, relativePath, command, cwd, cwdRelative, url, server, tool, ... }
  targetSummary,                     // §2.3.4 目标规则
  purpose,                           // 可空
  argsPreview, argsTotalChars, argsTruncated,
  outputPreview, outputChars, outputTruncated, fullResultAvailable,
  error,                             // { code, message } 归一化
  exitCode, durationMs, diff,
  argsSummary,                       // 历史回退
}
```

**live 源**：`agent-tool-call` + `agent-approval-request` + `agent-tool-start` + `agent-tool-result` 事件，累积到 `request.agentState.toolCalls`。
**历史源**：`msg.agent.steps[].toolCalls[]`，字段可能只有 `argsSummary/outputPreview/outputChars/status/...`。

| 历史缺字段 | UI 兜底 |
|---|---|
| 无 `target` | 用 `argsSummary` 按 §2.3.4 规则生成目标摘要；`grep` 用 `pattern/path`；`run_command` 用 `command`/`cwd`；`fetch_url` 用 `url`（`argsSummary.url`） |
| 无 `argsPreview`/`args` | 用 `argsSummary` pretty print；若也没有显示 `详细参数未保存在对话摘要中。` |
| 无 `outputPreview` 且有 `outputChars` | 结果区显示占位：“完整结果未包含在对话摘要中，共 {outputChars} 字符。”，不显示“（无输出）” |
| 无 `diff` | 写/编辑卡片不显示 diff 区；若 `error` 为空，仅显示结果摘要/预览 |
| 无 `durationMs` | 不显示耗时 |
| 无 `purpose` | 不显示用途行（见 §9 依赖） |
| `status` 为 `running/pending` 且 run 状态为 interrupted | 派生 `interrupted`（`因退出而中断`） |
| `status` 为 `awaiting_approval` 且 run 状态为 interrupted | 派生 `expired`（`已失效`） |
| `status` 为 `unknown` | 原样显示 `结果未知` |
| `agent.stepsTruncated === true` | 顶部显示截断说明（§4.5）；渲染 `steps` 中已有的工具调用 |

- 派生状态只在 UI 展示层生效，不回写消息数据（除非启动恢复明确要更新 `agent.status = 'interrupted'`）。
- 后端事件里的 `target`/`diff` 字段若缺失，归一化层用 `args`/`argsSummary` 做保守回退；不可凭空猜测绝对路径或行号（缺行号时 diff 走 `data-no-numbers` 模式，不伪造行号）。

### 8.7 Agent 渲染 API 建议

实现可沿用项目全局函数风格，但建议至少提供以下职责边界（函数名可调整，职责与调用点不可省）：

| 职责 | 建议符号 | 说明 |
|---|---|---|
| 工作区数据层 | `Agent.initWorkspaces()`、`Agent.refreshWorkspaces()`、`Agent.chooseWorkspace()`、`Agent.removeWorkspace(id)` | 封装 API、更新 `state.agentWorkspaces`、归一化返回 |
| 请求与审批 | `Agent.buildAgentRequest(chat, baseRequest)`、`Agent.respondApproval(payload)`、`Agent.closeApprovalsForRequests(ids)` | 不与 DOM 混写 |
| 事件分发 | `AgentUi.handleAgentEvent(data)` | 注册到 `window.api.onAgentEvent`；过滤非活动请求；调用局部更新 |
| 活动消息 | `AgentUi.mountActive(request)`、`AgentUi.renderActiveAnswer(request)`、`AgentUi.applyAgentEvent(request, data)` | 只局部更新 |
| 最终消息 | `AgentUi.finishMessage(request, data)`（或由 requests.js 组装后调 `renderMessage`）、`AgentUi.renderMessage(fullMsgObj)` | 历史与刚完成消息共用同一渲染器 |
| 模式/工作区同步 | `AgentUi.syncModeUi()`、`AgentUi.syncWorkspaceUi()`、`AgentUi.syncRecoveryBanner()` | 在切换会话/模式/工作区后调用 |
| 弹窗/弹层 | `AgentUi.openWorkspacePopover()`、`AgentUi.closeWorkspacePopover()`、`AgentUi.openApproval(event)`、`AgentUi.closeApprovalModal()` | 焦点与不可误关规则集中在这些函数 |
| 归一化辅助 | `Agent.normalizeDiff()`、`Agent.normalizeTarget()`、`Agent.normalizeToolCall()`、`Agent.getToolDisplayName()`、`Agent.formatDuration()` | 纯函数，便于单测 |

### 8.8 `state.js` 新增（不落盘）

```js
// 追加到 state（或独立模块内部状态，但建议对测试可见）
state.agentWorkspaces = [];              // [{id,name,path,addedAt}]
state.agentApprovals = new Map();        // approvalId -> { requestId, approvalId, callId, risk, item }
state.agentApprovalReturnFocus = null;   // 打开审批弹窗前的 activeElement
state.agentInterruptedRuns = new Map();  // chatId -> [{runId, status, stepCount, ...}] (M3)
```

- 每个活动请求的 Agent 视图状态挂在 `state.activeRequests[requestId].agentState`（`runId`、`maxSteps`、`workspace`、`step`、`steps: Map`、`toolCalls: Map`、`notices`、`seq`、`processUserToggled`、`cards` 等），不写入 `chats`。
- 如需在消息 DOM 上保存临时状态，用 `data-*` 属性（如 `data-call-id`、`data-user-toggled`），不要把长文本写入属性。

### 8.9 主进程需补齐/确认的字段（依赖清单）

> 这些是 UI 已按“可容错”实现、但为满足 PRD/计划完整效果需要主进程配合的字段。缺省时 UI 走 §8.6 的降级路径，不会崩溃。

1. **`agent-approval-request.target` 需要包含展示所需字段**：
   - 路径类：`path`（绝对、已归一化）+ `relativePath`（相对工作区）+ `workspaceName`（可选，或用 `agent-run-start.workspace`）；
   - 命令类：`command`（完整原文）+ `cwd`（绝对）+ `cwdRelative`；
   - URL/MCP（保留）：`url` / `server` + `tool`；
   - 可选 `operation: 'create'|'overwrite'|'edit'|'command'|'fetch'|'mcp'`（缺失时 UI 按 §8.6 派生，`write_file` 的 `overwrite` 语义只能近似判断，建议主进程给准确值）。
2. **`diff.lines` 结构化**：`{type, oldNumber, newNumber, text}`，并带 `additions/deletions/truncated`（见 §4.3）；只有字符串时 UI 不显示行号。
3. **工具调用 `purpose`**：PRD §3.3 要求“每次工具调用带一句可读的用途说明”。建议在 `agent-tool-call`、`agent-approval-request`（可叫 `note`/`purpose`）与消息摘要 `toolCalls[].purpose` 中提供一句话；可由工具 schema 增加 `purpose` 参数或主进程根据 args 生成。**该项缺失时 UI 暂无内容可显示**。
4. **`stream-end`/`stream-error` 的 Agent 字段**：`agentRunId`、`agentStatus`、`steps`（与 `msg.agent.steps` 同形、有界）、`usageTotal`、`stepsTruncated`；`stream-chunk` 带 `step`。UI 在缺失时用本地状态兜底，但历史一致性与导出依赖主进程字段。
5. **`agent-tool-result`**：`status`、`durationMs`、`outputChars`、`truncated`、`outputPreview`、`error`（`{code,message}`）、`exitCode`、`diff`；`outputChars`/`truncated` 用于判断是否显示“查看完整结果”与截断文案。
6. **中断恢复（M3）**：`listAgentRuns`、`getAgentRun`、`getAgentToolResult` 与启动标记 `interrupted`；`继续执行` 的请求字段（建议 `mode:'agent'` 的发送载荷新增 `continuationOf: runId`，且不带新的用户消息或按主进程约定）、`Agent 消息的 status 更新`；若字段名不同需同步本文档与 `Agent` 适配层。
7. **连续失败暂停（PRD 3.3）**：当前运行状态机/事件没有 `paused` 或等价暂停语义。需主进程明确：第 3 次连续失败后如何停止继续请求、如何向 UI 发出终态或等待信号、用户发送“继续”如何恢复。否则 UI 的 `.agent-run-status[data-state="paused"]` 文案无法被触发（见 §9）。
8. **`allow_session`**：主进程若保留该协议值，UI 不暴露；审批缓存若要实现也只是后端语义，不得在界面上出现“本会话允许”。按已裁决口径，建议 v1 后端忽略/不实现会话放行，避免与产品口径不一致。

### 8.10 手工验收清单（交付前逐项自查）

**M1**

- [ ] 普通聊天首次发送、对比模式、MCP 工具盒、联网搜索按钮行为与改造前一致；普通消息 DOM 不变。
- [ ] 新对话默认“聊天”；切到 Agent 后，`.chat-area[data-mode="agent"]` 生效，联网搜索按钮与 MCP 工具盒不可见且不可聚焦；切回恢复。
- [ ] 对比模式开启时 Agent 按钮 `aria-disabled="true"`、有原因、点击只提示；Agent 会话中对比按钮同样禁用并提示。
- [ ] 运行中（生成/工具执行/等待审批）模式开关与工作区更换被禁用并说明；请求结束后恢复。
- [ ] 未选工作区可发送消息，输入提示可见、可点击打开弹层；模型发起文件/命令工具时错误卡片显示“未选择工作区，无法使用文件或命令工具。”，会话不中断。
- [ ] 系统目录对话框选择工作区后 chip 显示名称，title/弹层显示完整路径；移除当前工作区后 chip 进入“工作区已移除”，提示重新选择；移除不影响磁盘文件。
- [ ] 基础工具卡片按 `callId` 实时更新，展开/收起不丢失；历史消息重新打开后步骤/卡片完整还原。
- [ ] 步骤状态行在步骤推进、工具执行、15s 无人响应时文案正确；审批/工具阶段不误显示“等待服务端继续回复”。
- [ ] 停止（生成中/工具执行中/等待审批）后无新请求；未完成卡片“已取消”；消息保留已生成文本与终态提示；弹窗关闭。
- [ ] 步数上限：maxSteps 调小后运行停止、终态提示出现、最后一步工具为“已跳过”且未执行。
- [ ] 重启后 interrupted run 的消息显示“已中断”，未完成卡片“因退出而中断”/“已失效”；横幅按 §3.7 显示（若 M3 已接入，继续/查看记录可用）。
- [ ] 侧栏 Agent 徽标只出现在 Agent 会话；浅色/深色主题下模式开关、chip、卡片、状态行可读。

**M2**

- [ ] 写/编辑/命令工具触发审批弹窗；仅“允许一次/拒绝/停止运行”，无会话允许入口。
- [ ] 弹窗展示工具名、操作类型、工作区、绝对路径 + 工作区内相对路径（命令：完整命令 + 工作目录）、diff 或替换前后片段、预期影响；缺目标信息的请求不出现“允许一次”。
- [ ] 点击遮罩、按 Esc、切换按钮以外的任何操作都不关闭弹窗；只有解决全部项/停止/终态才关闭。
- [ ] 允许一次：点击后按钮立即禁用并显示“正在提交…”，无重复提交；工具执行且文件内容正确；拒绝：无副作用、卡片“已拒绝”、模型继续回复。
- [ ] 审批提交 stale 错误：该项移除、toast“该审批已失效，操作未执行。”；普通失败：行内错误、可重试；焦点不丢。
- [ ] 多个待审批项同时存在时依次列出、计数正确、焦点与关闭逻辑正确。
- [ ] diff 预览浅/深主题正确、增删颜色与 +/- 可读、>200 行显示截断提示、长行横向滚动、HTML 内容不执行。
- [ ] 过程块与卡片自动展开/收起：用户手动切换后不被后续事件改回；完成后过程块按规则收起；历史默认收起。
- [ ] 消息统计同时展示 tokens、步数、工具调用次数；复制仅复制最终回答；长回答 >30,000 字符分页且复制/导出完整。
- [ ] 工具结果 >4,000 字符显示截断说明与“查看完整结果”；分页上一段/下一段/收起正常，失败有行内错误。
- [ ] 设置页 Agent tab 可保存 1–50 的整数；非法输入阻止保存并提示；会话级覆盖仅 Agent 会话显示且校验生效。
- [ ] 普通聊天（无 Agent）界面/交互无可见回归；`npm test`、`npm run test:electron` 现有断言通过（mock IPC 需同步补新 API 或由能力检测兜底）。

---

## 9. 待拍板问题与风险

> **2026-12-14 裁决更新**：以下第 1、2、4 项已由 `docs/agent-decisions-v1.md` 裁决，第 3、5 项已由客户端开发补齐协议（`purpose`、`operation`、`impact`、`needs_user`、审批字段）；以裁决记录与 §8.9 当前接口为准。仅第 6 项（恢复横幅多 run 展示）留待 M3 前确认。

1. **未选工作区时是否允许发送？** 规格按 PRD §3.2/验收 2“可以先聊天、工具调用被拒并提示”实现，不禁用发送；升级计划 §7.1 写的是“发送按钮禁用”。二者冲突，请确认以 PRD 为准（当前规格即按 PRD）。
2. **M1 是否要求“继续执行/恢复为消息”可点击？** 升级计划把恢复续跑放在 M3，但本轮 M1 清单要求“中断恢复”落位。规格已给全 DOM/文案与状态渲染槽位；M1/M2 是否只做静态状态与横幅、按钮随 M3 开启，请明确（当前按“按钮不可用时不渲染”处理）。
3. **`purpose`（每次工具调用一句可读用途说明）的数据来源**：PRD §3.3 有硬要求，但现有事件协议与消息摘要均无该字段。规格预留了显示槽位；需要主进程/模型协议增加 `purpose`（或接受用“工具名 + 目标”兜底并相应调整 PRD）。
4. **连续失败 3 次后暂停询问用户的运行状态**：PRD §3.3 要求，但升级计划状态机无 `paused`、事件与终态无对应信号。需明确协议（建议 `agent-notice` + run 进入等待用户发送“继续”的状态，或新增 `paused` 终态），否则界面无法呈现。
5. **审批信息完整性字段**：`agent-approval-request` 需保证 `target` 含绝对路径 + 相对路径/工作目录、`operation` 准确（新建/覆盖/编辑）；`diff.lines` 建议结构化带新旧行号（见 §8.9）。这些是接口细节，客户端开发可直接按 §8.9 确认，不阻塞界面开工。
6. **恢复横幅多 run 策略**：一个对话有多个未处理 interrupted run 时当前规格只显示最新一条；若产品希望合并展示所有待处理项，请在 M3 前确认（建议保持“只显示最新一条 + 可在运行记录里查看全部”）。

> 风险提示：若工作区/审批/恢复 IPC 未按 §8.3 的返回形状归一化，UI 会出现无法打开弹层、审批永远“提交中”等问题；建议在 `agent.js` 中集中做一层适配并用 `test:electron/agent-loop.cjs` 覆盖。若 `onStreamEnd`/`onAgentEvent` 顺序错乱或重复，UI 以 `callId`/`approvalId`/`seq` 幂等处理，但主进程仍应保证事件顺序（见升级计划 §3.4）。

---

## 附录 A：与工作树中并行 M1 实现的对照（2026-12-14 22:20 观察）

> 本节记录写规格时工作区里已存在的并行改动（非本规格作者修改，集中在 `index.html`、`preload.js`、`src/js/agent.js`、`src/js/agentUi.js`、`src/assets/css/agent.css`、`src/js/main/agent/` 等）。正文仍是目标契约。**建议：已实现的 M1 部分保留现有选择器与结构（减少返工），在其上补齐本规格的状态、文案、可访问性与 M2 能力；未实现部分（审批弹窗、diff、恢复横幅、完整卡片详情、结果分页、未选工作区提示等）按正文新增。合并时只保留一套 ID，不要两套并存。**

| 组件 | 工作树现状（已有） | 正文目标 | 建议合并方式 |
|---|---|---|---|
| 脚本/全局 | `agentUi.js` 在 `agent.js` 之前加载；全局 `Agent`、`AgentUi`、`handleAgentEvent`；`Agent.handleEvent`、`syncHeader`、`buildSummary`、`statusText` 等已可用 | §8.1、§8.7 | 保留现有全局名与顺序；将 §8.4/§8.6 缺的事件字段和派生状态补入 `Agent.handleEvent`/`AgentUi.updateSteps`；`handleAgentEvent` 已可作渲染层入口 |
| 模式开关 | `#agent-header-controls` > `#agent-mode-toggle` > `#agent-mode-chat` / `#agent-mode-agent`（`.agent-mode-btn`）；位于 header 右侧；当前用原生 `disabled` + `title` | 位置一致；正文建议 `#agent-mode-switch` / `#agent-mode-chat-btn` / `#agent-mode-agent-btn`，`aria-disabled` + 原因 + toast | 保留现有 ID（把正文选择器视为等价）；补对比/busy 的可见原因、`aria-describedby` 与点击原因 toast、切换带历史时的提示；`isComparisonActive()` 需覆盖“开关已开但模型未选满”的情形 |
| 工作区 | 居中模态 `#agent-workspace-modal`（`#agent-workspace-list`、`#agent-add-workspace-btn`、`#agent-workspace-close-btn`、`#agent-workspace-chip`、`#agent-workspace-name`）；支持列表/选择/添加/移除；chip title 显示路径；移除当前工作区会 `delete chat.workspaceId` | 正文为 chip + 顶部弹层，可等价替换为模态；必须含完整路径、未选/失效态、更换、移除、`#agent-input-hint` | 建议保留模态容器（正文的 `#agent-workspace-popover` 映射为现有 modal）；补：当前工作区完整路径块、失效提示 `#agent-input-hint`、未选也可发送的说明、移除按钮 `aria-label`、移除当前工作区后“显示失效”与“清空”二选一并统一（正文要求保留脏值进入 invalid）、Esc/遮罩/焦点规则；系统目录对话框已由主进程 `add-agent-workspace` 提供 |
| 未选工作区 | 可发送；`Agent.setMode` 只在切模式时给一次 toast；无输入区常驻提示 | 可发送 + `#agent-input-hint`（empty/invalid 两种文案） | 保留可发送；按 §3.2 增加提示与“选择工作区…”按钮；`workspaceId` 失效时请求体传 `null`（正文要求） |
| 设置 | 常规设置 tab 内嵌 `#agent-max-steps`（默认 20）；保存时把非法值静默 clamp 到 1–50；`Agent.maxStepsForChat` 已支持 `chat.agentConfig.maxSteps`，但对话设置没有覆盖输入 | 正文建议独立 Agent tab；非法应阻止保存并提示；对话设置需有覆盖字段 | 保留 `#agent-max-steps` 与现有位置（可接受，不必新建 tab）；把静默 clamp 改为校验 + 错误 toast + 阻止保存（§4.8）；补 `#conversation-agent-settings` / `#conversation-agent-max-steps` 并在 `saveConversationSettings` 中写 `chat.agentConfig.maxSteps`；权限说明文案按 §4.8/§5.5 加入 |
| 运行/卡片结构 | 活动：`AgentUi.ensureActiveStructure` 生成 `.agent-timeline`（`.agent-timeline-steps` + `.agent-timeline-output`）；历史：`AgentUi.appendHistoryTimeline` 在消息末尾追加 `details.agent-steps-block` + `.agent-steps-summary`；卡片是 `<details class="agent-tool-card">`，含 `.agent-tool-summary`、`.agent-tool-title`、`.agent-tool-target`、`.agent-tool-status`、`.agent-tool-duration`、`.agent-tool-args`、`.agent-tool-output`、`.agent-tool-error` | 活动骨架与最终顺序（回答在前、过程在后）与现状一致；正文建议 `<article class="agent-tool-card"><details class="agent-tool-details">` 与 `.agent-process`/`.agent-answer` 新命名 | 建议保留现有 `<details class="agent-tool-card">` 与现有类名，把正文名称映射为：summary=head、title=name、output=result、`agent-steps-block`=process、`agent-timeline-output`=answer 区；按 §4.1/§4.3/§4.6 增加状态图标+文案、参数/结果截断说明、diff、退出码、错误中文映射、完整结果分页、折叠状态迁移与自动策略；历史消息改为最终顺序（当前已是回答在前、过程块在后） |
| 状态标签 | `STATUS_LABELS` 用“等待审批”“失败”（`unknown` 也映射为失败）等；`RUN_STATUS_LABELS` 用“完成”“达到步数上限”“已取消”“失败”“因退出而中断” | §2.3.1/§2.3.2（待审批、结果未知、已完成、已中断等） | 按正文统一文案；`unknown` 必须显示“结果未知”而不是“失败”；新增派生状态 `interrupted`/`expired` 的渲染分支 |
| 状态行 | `requests.js` 在旧格式前拼 `Agent.statusText(request)`；空闲 ≥15s 对审批/工具阶段也会替换为“等待服务端继续回复” | §3.4 结构化 phase + `aria-live`；空闲提示仅限 requesting/thinking/generating | 改 `updateActiveRequestStatus` 的 Agent 分支（保留普通聊天分支原样）；按阶段表给出“等待确认：…”/“正在执行工具 (d/t)”等；`statusText` 扩展到正文阶段语义 |
| 审批/diff/恢复 | 主进程已有 `agent-approval-response`（只接受 `allow_once`/`deny`）、工作区与运行记录 IPC；工作树尚无审批弹窗、diff 预览、恢复横幅、完整结果分页 DOM（`Agent.handleEvent` 只把审批项存入 `agent.approvals`） | §4.1–§4.6、§3.7 | 按正文新增，使用新的 `#agent-approval-modal` 等 ID（不与现有 ID 冲突）；施工时接入 `Agent.approvals` 与 `agent-approval-request/resolved`；diff 行结构按 §8.9 与主进程 `diff.js` 对齐 |
| 错误展示/状态派生 | `updateToolCard` 把 `error.code` 与 `error.message` 直接拼接显示；`buildSummary` 已把非终态工具转为 `cancelled`；消息摘要字段基本符合 §8.5 | §4.1 固定中文映射；§8.6 派生 `interrupted`/`expired` | 错误显示按映射表；`buildSummary` 增加 `purpose/target`（如后端提供）与 `stepsTruncated`；历史渲染在 run 为 interrupted 时派生未完成卡片状态 |

> 若团队决定以正文的命名为唯一标准：需同步改现有 `#agent-mode-*`、`#agent-workspace-*`、`.agent-tool-*`、`.agent-steps-block` 等选择器、样式与测试断言，工作量大于增量方案。建议采用增量方案，并在合并完成后把 §8.2 的稳定选择器清单替换为最终采用的一套（现有 ID + 新增审批/diff/恢复 ID）。

---

## 10. M3 恢复界面：选择器与集成契约清单（2026-12-14 实现记录）

> 目标口径见 §3.7（恢复横幅）、§8.2（稳定选择器）、§8.3（IPC）。本节记录 M3 落地后最终采用的 DOM 名称与调用约定；与 §3.7 文案一致，选择器以本节为准。

### 10.1 最终 DOM / 选择器

| 选择器 | 说明 |
|---|---|
| `#agent-recovery-banner` | 恢复横幅容器（`<section role="region" aria-label="Agent 任务恢复">`），位于 `#message-container` 与 `#companions-panel` 之间。属性：`data-kind="interrupted"\|"unrecorded"`、`data-run-id`、`data-status`、`data-has-error`、`hidden`。无恢复项时 `hidden`。 |
| `.agent-recovery-main`、`.agent-recovery-content`、`.agent-recovery-icon` | 横幅内部布局（不单独做测试断言）。 |
| `#agent-recovery-title`、`#agent-recovery-detail`、`#agent-recovery-note` | 标题（`上次 Agent 执行在步骤 {N} 被中断`）、状态明细行（状态 / 停止原因 / 步数 / 工具调用数 / `另有 N 条较早记录`）、不回滚提示（`写文件或命令的结果可能未知；已写入的文件不会回滚。…`）。 |
| `#agent-recovery-error` | `role="alert"` 行内错误；初始 `hidden`；`无法继续执行：{message}` / `无法恢复为消息：{message}`。 |
| `#agent-recovery-continue` | 「继续执行」主按钮（`data-action="continue"`、`data-run-id`）。**无 `-btn` 后缀**（Chief 指定的稳定选择器）。`disabled` / `aria-disabled` / `aria-busy` / 文案 `正在继续…`。 |
| `#agent-recovery-continue-btn` | 兼容别名（events.js 同时识别两种命名，不额外渲染）。 |
| `#agent-recovery-restore-btn` | 「恢复为消息」按钮（`data-action="restore"`、`data-run-id`），仅 `data-kind="unrecorded"` 时可见（其余 `hidden`）。 |
| `#agent-recovery-view-btn` | 「查看记录」按钮（`data-action="view"`、`data-run-id`）。 |
| `#agent-recovery-dismiss` | 「放弃」按钮（`data-action="dismiss"`、`data-run-id`）：仅本地隐藏/标记（`Agent.recoverySet()` + localStorage），不调用主进程、不删 run。 |
| `#agent-recovery-record-host` | 横幅下方的运行记录宿主 `<div hidden>`；无对应消息时「查看记录」把 `.agent-run-record` 挂在这里。 |
| `.agent-run-record` | 运行记录 `<details data-run-id data-loaded data-loading data-status>`；历史消息中由 `AgentUi.appendHistoryTimeline` 追加（默认折叠），或由 `AgentUi.openRunRecord(runId)` 打开。 |
| `.agent-run-record-head`、`.agent-run-record-title`、`.agent-run-record-meta`、`.agent-run-record-caret` | 记录 summary（`运行记录` + `已中断 · 1 步 · 3 次工具调用` 之类 meta）。 |
| `.agent-run-record-body`、`.agent-run-record-loading`、`.agent-run-record-error`、`.agent-run-record-content` | 内容区（`正在读取运行记录…` / `读取运行记录失败：{message}` / `运行记录已不可用（可能已被清理）。`）。 |
| `.agent-run-record-view`、`.agent-run-record-overview`、`.agent-run-record-status[data-status]`、`.agent-run-record-overview-item[data-field]` | 记录头部概览（状态 badge、模型、工作区、步数上限、开始时间、继续自、用量）。 |
| `.agent-run-record-warnings`、`.agent-run-record-warning` | 中断 / 失效 / 未知结果提示（逐条，含图标）。 |
| `.agent-run-record-notices`、`.agent-notice[data-level]` | 该 run 的 notice 记录（复用 `agent-notice` 样式）。 |
| `.agent-run-record-steps`、`.agent-step[data-step]`、`.agent-step-text`、`.agent-step-meta` | 按步骤分组，复用 `agent-step` 结构；卡片复用 `.agent-tool-card` 并加 `data-record="true"`。 |
| `.agent-run-record-note`、`.agent-run-record-empty` | 截断说明（步骤文本 > 4,000 字符）与空态。 |

最小测试选择器：`#agent-recovery-banner[data-kind][data-run-id]`、`#agent-recovery-title`、`#agent-recovery-detail`、`#agent-recovery-note`、`#agent-recovery-error`、`#agent-recovery-view-btn`、`#agent-recovery-continue`、`#agent-recovery-restore-btn`、`#agent-recovery-dismiss`、`#agent-recovery-record-host`、`.agent-run-record[data-run-id]`、`.agent-run-record-content`、`.agent-run-record-status[data-status]`。

### 10.2 状态字段与交互契约

- `state.agentRunList: array`（`Agent.syncRecovery()` 通过 `window.api.listAgentRuns({})` 写入）、`state.agentRuns: {runId -> summary}`、`state.agentInterruptedRuns: Map<chatId, run[]>`、`state.agentRecoveryDismissed: Set<runId>`、`state.agentContinuePending: Set<runId>`。
- `Agent.getRecoveryInfo(chatId) -> { kind: 'interrupted'|'unrecorded', runId, stepCount, status, run } | null`。`Agent.syncRecovery()` 还会自动补建“终态但消息未落库”的 assistant 消息（与主进程 `reconcileAgentRuns` 幂等）。
- 横幅数据源：若 `Agent.getRecoveryInfo` 存在（M3 集成），`AgentUi` 只从 `state.agentRunList` 派生当前 chat 的项，**不再额外请求** `listAgentRuns`；未集成（独立 AgentUi）才回退到自己的 `window.api.listAgentRuns({chatId})` 拉取（只显示 `interrupted` 与「未落消息」run）。
- 当前 chat 多条可恢复 run 时只显示最新一条（`startedAt` 倒序），detail 末尾标注 `另有 N 条较早记录`。
- 按钮绑定（`events.js` 委托，不在 `AgentUi` 内重复绑定）：`#agent-recovery-continue` → `Agent.continueRun(runId)`（读 `data-run-id`）→ 新 run 带 `continueFromRunId: oldRunId` + `continuationOf: oldRunId`，不新增 user 消息；`#agent-recovery-restore-btn` → `Agent.restoreRunAsMessage(runId)`；`#agent-recovery-view-btn` → `AgentUi.openRunRecord(runId)`（别名 `openRecoveryRunRecord`，优先于 `Agent.openRunRecord` 的最小回退）。
- `AgentUi` 对外提供：`syncRecoveryBanner(options?)`、`renderRecoveryBanner()`、`collectRecoveryItem(chat)`、`setRecoveryBusy(runId, busy)`（禁用 + `正在继续…` + aria-busy）、`showRecoveryError(...)`（支持 `(runId, message)` 与 `(message)` 两种调用；缺前缀时自动补 `无法继续执行：`）、`clearRecoveryError(runId)`、`hideRecovery(runId)`、`dismissRecoveryRun(runId)`、`openRunRecord(runId)`、`openRecoveryRunRecord(runId)`。
- 「放弃」只写 `Agent.recoverySet()` 与 localStorage（`AGENT_RECOVERY_STORAGE_KEY`），刷新后仍隐藏；不删 run 文件、不改 run 状态、不发 IPC。
- 继续 / 恢复失败：`Agent.showRecoveryError(message)` → `AgentUi.showRecoveryError(message)` → 写 `#agent-recovery-error` 并恢复按钮（`Agent.resetRecoveryButtons()` 清 `data-agent-recovery-submitting`）。
- 继续 / 恢复期间：按钮 `disabled`、`aria-busy="true"`、`data-agent-recovery-submitting="true"`、文案 `正在继续…` / `正在恢复…`；原生 `disabled` 是防重复点击的硬闸。
- 无 `window.api.listAgentRuns` / `getAgentRun` 时：横幅不显示；「查看记录」显示 `当前版本不支持查看运行记录。`；「恢复为消息」显示 `无法恢复为消息：当前版本不支持读取运行记录。`（不抛错）。

### 10.3 运行记录面板（`.agent-run-record`）

- 历史消息里 `AgentUi.appendHistoryTimeline` 为 `agent.runId` 追加折叠的 `.agent-run-record`（summary `运行记录` + meta `已中断 · 1 步 · 3 次工具调用`）；首次展开（`toggle`）才调用 `window.api.getAgentRun({runId})`，`data-loaded="true"` 后不重复拉取。
- 记录分组：`step-start` / `assistant` / `tool-call` / `tool-start` / `approval-request` / `approval-decision` / `tool-result` / `step-end` / `notice` / `run-end` → 按步骤复用 `.agent-step` + `.agent-tool-card[data-record="true"]`。
- 派生状态：`tool-result.status` 有则用之；否则 deny → `denied`；`approval-decision cancelled` 且 run `interrupted` → `expired`；`tool-start` 无结果 → `unknown`（`结果未知`）；未开始未审批 → `interrupted`（`因退出而中断`）；`skipped` → `skipped`；run 已终态仍 pending/running → `cancelled`。待审批（`awaiting_approval` 且 run `interrupted`）→ `expired`，文案 `审批请求已失效，未执行。需要时请重新发起任务。`。**运行记录里的卡片绝不渲染 `允许一次` 按钮。**
- 记录顶部 warnings：`应用退出或异常终止时此运行尚未完成…已写入的文件不会回滚。`、`应用退出时有 N 个待审批请求；这些请求已失效，未执行任何操作。`、`有 N 个工具调用在中断前已开始但未完成，结果未知，不会自动重放。`、`运行错误：{error}`、`运行记录中有 N 行无法解析，已跳过。`
- 完整结果仍走卡片上的「查看完整结果」→ `window.api.getAgentToolResult({runId, callId, offset, limit: 65536})` 分页（上一段 / 下一段 / 收起，`第 x/y 段 · 共 N 字符`），不一次拉全量、不把完整内容放 DOM。
- 记录内步骤 `assistant` 旁白文本 > 4,000 字符截断并提示；`getAgentRun` 的 `records[].content` 已按 `previewChars: 4000` 截断（`contentPreview:true` + `contentChars`）。
- 所有记录文本（步骤文本、工具参数、错误、notice）仅用 `textContent` 写入，无 `innerHTML`。

### 10.4 与 §3.7 的差异（以本节为准）

- §3.7 草案的 `#agent-recovery-continue-btn` 命名：实现采用 `#agent-recovery-continue`（Chief 指定的稳定选择器，无 `-btn`）；`#agent-recovery-view-btn` / `#agent-recovery-restore-btn` 带 `-btn`。`events.js` 对两种命名均兼容。
- 新增 `#agent-recovery-note`（不回滚提示独立一行，便于断言）与 `#agent-recovery-dismiss`（放弃按钮）——§3.7 未列；「放弃」为本地隐藏，不调用主进程。
- 新增 `#agent-recovery-record-host`：横幅下方挂运行记录的宿主（该 run 找不到对应消息时使用）。
- 历史消息自带折叠的 `.agent-run-record`（由 `appendHistoryTimeline` 追加），无需先点「查看记录」；点「查看记录」复用同一节点并展开 / 滚动聚焦。

### 10.5 实现文件与验证

- 实现文件：`src/js/agentUi.js`（M3 区块：recovery banner / run record 构建）、`src/assets/css/agent.css`（`.agent-recovery*` / `.agent-run-record*`）、`index.html`（`#agent-recovery-banner` 结构；`src/js/textBudget.js` 脚本置于 `utils.js` 前）。
- 已跑：`npm test -- --ci --runInBand`（21 suites / 230 tests）、`npm run test:agent`（main 32 项 + verify 3 项，含 `m3:recovery-banner-expired-continue`、`m3:startup-reconciliation-unrecorded`）、`npm run test:electron`（原 smoke 全过）、`npm run test:stress`（8/8）。
- 未验证：人工深/浅主题截图；系统级强杀后真正重启的完整 UI 走查（自动化已用 `markInterruptedRuns` + `reloadRenderer` 覆盖）。

---

## 11. 用户验收反馈 P0/P1 体验修复（2026-12-14）

对应 `docs/reviews/user-acceptance-feedback.md`。仅改 `src/js/agentUi.js`、`src/assets/css/agent.css`、`index.html`。

### 11.1 新增选择器

| 选择器 | 用途 |
|---|---|
| `#agent-entry-bar`、`#agent-entry-btn`、`#agent-entry-text` | 输入框上方常驻（聊天模式）的「Agent 模式」入口条；按钮点击切换到 Agent 模式，旁边一句权限说明。 |
| `#agent-first-guide`、`#agent-first-guide-title`、`#agent-first-guide-text`、`#agent-first-guide-dismiss` | 首次进入 Agent 时的一次性引导（怎么选工作区、只读自动执行、写文件和命令会先问你）；点「知道了」或首次发送后写 localStorage `agent-ui.first-guide-dismissed` 不再显示。 |
| `#agent-permission-hint` | Agent 模式下输入区的常驻提示「读文件和搜索自动执行，写文件、执行命令必先问你」；Agent 模式的 `#message-input` placeholder 同文案。 |
| `#agent-recovery-summary` | 恢复横幅首行白话摘要：`已改 1 个文件（不回滚） · 1 个写入未执行 · 1 个结果未知`（由 message.agent.steps 的 call 状态派生）。 |
| `.agent-approval-summary`、`.agent-approval-seq` | 审批项首行白话摘要（如 `将修改 src/login.js 1 处（+2 −1 行）`）与 `本次任务第 N 次确认`。 |
| `.agent-approval-path-small`、`.agent-approval-copy-btn` | 绝对路径小字样式与「复制」按钮（`.agent-approval-path` 类与 `data-field="path"` 保留）。 |
| `.agent-tool-auto-badge` | 自动执行的工具卡徽标（`自动执行`）。 |
| `.agent-process-collapse-all` | 过程块 summary 旁的「收起全部」按钮（收起该消息内全部过程块/卡片）。 |

### 11.2 文案与行为要点

- P0-2：审批项在 `.agent-approval-item-head` 前插入 `.agent-approval-summary`；`.agent-approval-consent-note` 改为 `此操作无法自动撤销。允许后仅执行这一次；拒绝则不会执行该操作，任务会继续。`；允许按钮 title 同步「此操作无法自动撤销」；绝对路径加 `.agent-approval-path-small` 并可一键复制（textContent 写入）。
- P0-3：`AgentUi.recoverySummaryForRun(chat, runId)` 从 `message.agent.steps[].toolCalls[].status` 计数：`write_file/edit_file` 的 `ok` 去重计 `已改 N 个文件（不回滚）`；`awaiting_approval/pending/cancelled/skipped/denied` 计 `N 个写入未执行`；`unknown/interrupted` 计 `N 个结果未知`；`error/timeout` 计 `N 个失败`。`#agent-recovery-note` 追加「已完成的保留，写操作会重新确认。」，继续按钮 title 同文案。
- P1：状态 `cancelled` 的 card stateNote 改「已取消，未执行。」；fetch_url 失败/超时卡片 stateNote 显示「访问失败，可让 Agent 换个来源重试。」；`.agent-tool-auto-badge` 显示于 permission=auto 的卡片。
- 全部动态文本仍走 `textContent`（`agentUiEl` / `agentUiSetText`），未引入 `innerHTML`。

---

## 12. v2 纯 Agent 化 Phase A 界面增量（2026-12-14）

依据 `docs/agent-only-direction-arch.md` §2.3–2.5 / §5.1 与 `docs/agent-only-direction-product.md`（D2/D3/D4）。本轮只加「按次直答 / 三档权限 / 工作区第一屏」界面，不删 `#agent-mode-toggle` 等 v1 选择器，不做 B 段。

### 12.1 新增选择器

| 选择器 | 说明 |
|---|---|
| `#send-options-btn`、`#send-options-menu`、`#send-option-normal`、`#send-option-direct` | 发送按钮下拉：`发送`（Enter）与 `直答（不用工具）`（Alt+Enter）。`#send-options-btn` 开合菜单，`#send-option-direct` 触发直答：`AgentUi.consumeDirectSendIntent()` 返回 true（一次性），随后用 `sendMessage()` 发出请求（应带 `direct:true`）；Alt+Enter 在 document capture 里走同一路径。 |
| `.agent-direct-message[data-direct="true"]`、`.agent-direct-badge` | 直答消息徽标（`直答 · 不用工具`）。`AgentUi.decorateDirectMessage(el, msg)` 由 `renderMessageItem` 包装器自动调用（`msg.direct === true`）。 |
| `#agent-permission-control`、`#agent-permission-mode` | 会话级权限档位选择（`readonly` / `standard` / `full-auto`，label 显示「只读 / 标准（默认）/ 全自动」）。仅 Agent 会话可见。写入 `chat.permissionMode` 并 `saveChats()`；无工作区时 `full-auto` option 被 disabled。 |
| `#agent-full-auto-modal`、`#agent-full-auto-confirm`、`#agent-full-auto-cancel` | 全自动二次确认弹窗（含「不是沙箱，可访问本机」「不再逐次确认」「随时可切回」）。确认后 `chat.permissionMode='full-auto'`；取消不改。 |
| `#agent-full-auto-banner`、`#agent-full-auto-banner-text`、`#agent-full-auto-banner-revert` | 全自动常驻警示条：`全自动 · 本会话 · 写操作不再确认（非沙箱，可写文件与执行命令）`；`切回标准` → `chat.permissionMode='standard'` 并隐藏。 |
| `#agent-workspace-firstrun`、`#agent-workspace-firstrun-title`、`#agent-workspace-firstrun-desc`、`#agent-workspace-firstrun-choose`、`#agent-workspace-firstrun-skip`、`#agent-workspace-firstrun-note` | 新对话工作区第一屏：`选择目录…` 打开现有工作区弹窗；`不选工作区 · 仅对话（不用工具）` 写 `chat.workspaceSkipped=true`。`data-state="new"|"old"`（旧对话缺工作区同卡提示）。 |
| `#agent-input-skip-btn` | 现有 `#agent-input-hint` 里的「仅对话（不用工具）」快捷入口（旧对话缺工作区时）。 |
| `chat.permissionMode`、`chat.workspaceSkipped` | 会话字段（UI 写，客户端开发读取并随请求发 `permissionMode` / `agent.noTools:true`）。 |

### 12.2 行为

- 新对话（`messages.length === 0` 且未选工作区且未 `workspaceSkipped`）时 `#agent-workspace-firstrun` 显示；此时通过 `#send-btn` 点击或 Enter 发送会被 UI 拦下并提示「请先选择工作区，或点「不选工作区 · 仅对话（不用工具）」。」。选目录后（`chat.workspaceId` 有值）或点跳过后隐藏。
- 权限默认值 `standard`（`chat.permissionMode` 缺省）。`readonly` 与 `standard` 选择即时生效；`full-auto` 必须先过 `#agent-full-auto-modal`（`#agent-full-auto-confirm`），取消保持原档。`#agent-full-auto-banner-revert` 或下拉切回即 `chat.permissionMode='standard'`、banner 隐藏。无工作区/工作区被移除时 full-auto option disabled，已为 full-auto 会自动降回 standard。
- 直答入口不设常驻模式：`#send-option-direct` 仅本次发送用 `AgentUi._directSendIntent`（`consumeDirectSendIntent()` 读后清零）；消息若为直答（`message.direct === true`）渲染 `.agent-direct-badge`，不改 `message.agent` 摘要路径。
- 界面仍保留 v1 的 `#agent-mode-toggle` / `#agent-mode-agent` 等开关（B 段再删）；v2 Phase A 的这些控件在 `chat.mode === 'agent'` 的会话上展示。
- 动态文本继续只用 `textContent`；新样式沿用 v1 的 `--agent-*` / 主题变量（浅/深主题可用）。

## 13. Phase A 与主进程授权的最终接线（2026-12-15 增补，覆盖 §12 相关条目）

安全评审 PA-B1 后，权限档位的权威状态在主进程（`src/js/main/agent/permissionState.js`）：请求字段 `permissionMode` 只能「收紧」，放宽到 `full-auto` 必须走主进程授权（原生确认 + 一次性 token）。UI 侧最终接线：

1. 任一档位切换（下拉 readonly/standard、确认弹窗 `#agent-full-auto-confirm`、警示条 `#agent-full-auto-banner-revert`）都调用 `Agent.mirrorPermissionGrade(mode, chat)`（agent.js 提供的完整往返：`window.api.requestPermissionMode` → 原生确认 → `window.api.setPermissionModeAuthoritative` 带 token）。授权成功后 UI 再写本地视图（`Agent.setPermissionMode`：`state.agentPermissionMode` + `chat.permissionMode` + 回叫 `AgentUi.syncPermissionModeUi`）；取消/被拒时本地回 standard 并 toast（`已取消开启全自动权限，权限档未改变。`），不显示 banner。
2. 无 IPC（无主进程环境，如单测）时降级为纯本地切换（`code === 'ipc_unavailable'` 不报错）。
3. UI 提供的别名钩子：`AgentUi.syncPermissionModeUi()` → `syncPermissionUi()`；`AgentUi.syncWorkspaceUi()` → `syncWorkspaceFirstRunUi()`。`#agent-workspace-firstrun-skip` 调用 `Agent.skipWorkspace(chat)`（写 `chat.workspaceSkipped` 并清 `workspaceId`）。
4. `getChatPermissionMode()` 在 `chat.permissionMode` 缺失时回退读 `state.agentPermissionMode`，保证新会话档位显示与会话状态一致。
5. 新增 `.agent-process-permission[data-permission-mode="full-auto|readonly"]`（执行过程 summary 内徽标，文案「全自动」/「只读」）：活动渲染取 `agentState.permissionMode`（主进程事件已带），历史渲染取 `message.agent.permissionMode`；`standard` 不显示。
6. 已知后端/测试契约差异（非 UI 侧，需客户端开发或测试对齐）：`test/unit/agent-v2-acceptance.test.js` A2 两个用例只用请求字段 `permissionMode:'full-auto'` 而未走 `request-agent-permission-mode` + `set-agent-permission-mode` 授权，在主进程「字段不能放宽」规则下会降为 standard——表现一是该用例 60s 超时（写操作挂起审批无人应答），二是无 workspace 用例等不到 `agent-notice{code:'permission_mode_unavailable'`（收紧发生在 `stricterPermissionMode`，未走 workspace 降级分支）。修法：测试先授权再开会话，或主进程在「字段请求 full-auto 被收紧」时也发同 code notice。
