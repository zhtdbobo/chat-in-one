# Agent v2 Phase A 界面样图

2026-12-16 · 深色主题（`body.dark-theme`）· 1280×800 PNG × 6

这组样图是 **Phase A（按次直答 / 三档权限 / 工作区第一屏 / MCP 工具卡）已交付界面**的设计示意：用自包含 HTML/CSS（`src/mockup.html`）还原 `index.html` + `src/assets/css` 的真实结构与样式，再由 Electron 隐藏窗口 `capturePage()` 输出 1280×800 PNG。示例数据（对话、文件、行号、时间、token 数）为虚构，仅用于展示。

## 图片清单

| 文件 | 场景 | 展示的 Phase A 要点 |
|---|---|---|
| `01-workspace-firstrun.png` | 新对话 · 工作区第一屏 | 顶栏「选择工作区」chip + 权限选择器（标准默认；无工作区时「全自动（需先选工作区）」禁用）；`#agent-workspace-firstrun` 卡片：`选择目录…`（主）与 `不选工作区 · 仅对话（不用工具）`（次）；下方说明「不选工作区时模型不会获得工具：文件与命令类工具不可用。」 |
| `02-agent-main-permission.png` | Agent 主界面 | 顶栏工作区 chip（`chat-in-one`）+ 权限档位选择器（只读 / 标准（默认）/ 全自动）；已完成 Agent 消息（正文在上、折叠的「执行过程」与「运行记录」在下）；输入区 `#send-options-btn` 下拉展开：`发送 Enter` / `直答（不用工具） Alt+Enter` |
| `03-direct-answer.png` | 按次直答消息 | 普通 assistant 消息带 `.agent-direct-message[data-direct="true"]` 与 `.agent-direct-badge`（文案「直答」）；**无**「执行过程」步骤块、**无**工具卡、**无**审批；输入区不设常驻模式 |
| `04-approval-modal.png` | 审批弹窗（编辑 `src/login.js`） | `#agent-approval-modal`：白话摘要「将修改 src/login.js 1 处（+2 −1 行）」、`本次任务第 2 次确认`、风险徽标「修改文件」+「编辑文件」、工作区/操作类型/绝对路径（小字 + 复制）/工作区内路径、变更预览 diff、`预期影响：`、`此操作无法自动撤销。…`、`拒绝` / `允许一次`、底部「每次写入或命令都需要你单独确认。…」 |
| `05-full-auto-confirm-banner.png` | 全自动二次确认 + 常驻警示条 | `#agent-full-auto-modal`：标题「确认开启全自动权限」+ 说明「确认开启全自动权限？」+ 5 条要点（写文件/改文件/运行命令不再确认、提示注入风险、run_command 不是沙箱、无回滚、仅本会话有效）+ `取消` / `确认开启`；背景为全自动状态：`#agent-full-auto-banner`（`全自动 · 本会话 · 写文件/改文件/执行命令不再确认（非沙箱，可访问工作区外与网络，无回滚）` + `切回标准`）、权限选择器「全自动」、执行过程 summary 里的 `全自动` 徽标（`.agent-process-permission[data-permission-mode="full-auto"]`） |
| `06-mcp-tool-cards.png` | Agent 时间线工具卡片 | 运行中的时间线（滚动到最新输出）：`edit_file` 卡的 `变更预览` diff（新增 2 行 · 删除 1 行）；自动只读卡「读取文件 · 自动执行 · 成功」；MCP 卡「MCP · Fake_MCP/echo / Fake_MCP / echo · 待审批」（`data-tool="mcp__Fake_MCP__echo"`，内部工具名与真实实现一致地放在 `title`/`data-tool` 属性里）；卡内「等待你的确认…」 |

## 重新生成

```powershell
# 项目根目录；Electron 系命令前需清除 ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npx electron docs/mockups/phase-a/src/render-mockups.cjs            # 全部 6 张
npx electron docs/mockups/phase-a/src/render-mockups.cjs 04 06      # 只渲染指定场景
$env:MOCKUP_SCROLL_06 = '548'; npx electron docs/mockups/phase-a/src/render-mockups.cjs 06   # 覆盖 06 的滚动位置
```

脚本会逐张校验输出尺寸必须为 1280×800，并打印每张图的容器高度/滚动高度等度量（`MOCKUP_SCROLL_06` 用于调整 06 的可见切片）。

## 文件结构

```
docs/mockups/phase-a/
├── 01…06-*.png                 六张样图（1280×800）
├── README.md                   本文件
└── src/
    ├── mockup.html             6 个场景（?scene=01…06），结构/文案/选择器按 index.html + agentUi.js
    ├── mockup.css              仅样图需要的展示性调整（见下）
    ├── render-mockups.cjs      Electron 隐藏窗口渲染脚本
    ├── css/                    src/assets/css 的逐字复制（variables/base/sidebar/chat/input/markdown/settings/components/sandbox/agent）
    ├── fonts/inter.css         src/assets/fonts/inter.css
    └── vendor/phosphor/        @phosphor-icons/web 的 regular/fill style.css + woff2
```

## 与真实应用的一致性

- **CSS 逐字复制**：`src/css/*.css` 即 `src/assets/css/*.css` 的副本（2026-12-16 快照），图标字体与 `inter.css` 同样取自仓库现有资产；页面为 `<body class="dark-theme">`，与 `init.js applyTheme('dark')` 一致。
- **DOM 结构、ID、类名、顺序**对齐 `index.html` 与 `agentUi.js` 的创建函数（`createProcessShell` / `createStepShell` / `createToolCard` / `createApprovalItem` / `renderDiff` / `decorateDirectMessage` 等）；控件位置由真实 CSS 决定。
- **文案**取自真实 DOM / JS 常量：首屏卡片、全自动弹窗与警示条、审批弹窗（`buildApprovalSummary` / `collectApprovalView` 生成的摘要、字段、预期影响、同意说明）、发送下拉、直答徽标（`chat.js` 为 `直答`）、执行过程/工具卡状态与「自动执行」等。
- 真实应用对照：用同一 Electron 环境打开 `index.html`（mock IPC、`theme:'dark'`、`chat.mode='agent'`、无工作区）截图，与 `01-workspace-firstrun.png` 的顶栏、权限控件、首屏卡片位置/尺寸/配色一致。

## 样图专属调整（全部在 `src/mockup.css`，不改 `src/`）

1. 补齐 `--brand-alpha` / `--brand-color` / `--brand-primary`：应用主样式引用了这三个变量但未定义（侧栏当前对话高亮等依赖它们）。
2. 关闭入场动画、隐藏滚动条、隐藏 hover 才出现的 `.message-actions`，保证静态图稳定。
3. **`#send-options-btn` 背景透明** —— 真实应用缺陷：`src/assets/css/agent.css` 的 `.send-options-btn` 未重置按钮背景，Chromium 在深色主题下画出系统浅色按钮底（实测 `rgb(240,240,240)`）。样图按设计意图（透明图标按钮）渲染；建议在 `agent.css` 的 `.send-options-btn` 补一行 `background: transparent;`（本轮要求不改 `src/`，未动）。
4. 场景 01 省略了 v1 的搭档横条与「首次使用 Agent」引导（展示点了「知道了」后的状态：输入区显示权限提示，欢迎屏用 `updateWelcomeScreen` 的已配置文案「准备就绪」）；侧栏/标题用 `新对话`（`chat.js` 实际标题）。
5. 场景 05 是**两个相邻状态的合成**：确认弹窗（确认前）+ 全自动警示条/已选全自动（确认后），便于一图看全；真实应用中二者不会同屏。
6. 场景 06 是长运行时间线的**滚动后视图**：1280×800 内放不下「全部展开」的三张卡（实测完整时间线内容高约 1000px），故消息容器滚到最新输出——可见 diff 预览、自动只读卡（读取文件 · 自动执行 · 成功）与 MCP 待审批卡（MCP · Fake_MCP/echo）；`请求状态行`与上半部分的 `参数`/结果标题在折叠线上方，未出现在画面里。
7. 示例数据：工作区 `chat-in-one`，绝对路径 `D:\Program\Compiler\GitFile\chat-in-one\src\login.js`，会话/时间/token 均为示意。

## 校验

- 6 张 PNG 均为 1280×800（`render-mockups.cjs` 逐张断言并打印 `size:[1280,800]`）。
- 逐张人工查看：文字清晰可读、无溢出/裁切错误（06 为预期滚动切片）、图标字体已加载（`document.fonts.status === 'loaded'`）。
- 文件大小：01 66,382 B · 02 72,389 B · 03 62,000 B · 04 102,068 B · 05 90,732 B · 06 65,700 B。
- 快照时间：2026-12-16 00:40–01:10（Asia/Shanghai）。`src/css` 复制自当时 `src/assets/css`；文案按当时 `index.html` / `agentUi.js` 核对（含全自动弹窗与警示条的最新 5 条要点文案）。期间仓库里 Phase B 改造在进行中（`chat.mode` 分支与模式开关被移除），不影响本目录的 Phase A 控件/选择器。
