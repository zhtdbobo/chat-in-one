# chat-in-one v2.1 工作区化侧边栏 · 界面样图

2026-12-16 · 深色主题（`body.dark-theme`）· 1280×800 PNG × 7

对应规格：`docs/ui-v2.1-workspace-sidebar-spec.md`。样图用自包含 HTML/CSS（`src/mockup.html`）还原 `index.html` + `src/assets/css` 的聊天区结构与样式，并叠加 v2.1 侧边栏新样式（`src/sidebar-v21.css`，即规格 §6 的完整规则）；由 Electron 隐藏窗口 `capturePage()` 输出 1280×800 PNG。示例数据（工作区名/路径、对话、时间、token）为虚构，仅用于展示。

## 图片清单

| 文件 | 场景 | 展示要点 |
|---|---|---|
| `01-sidebar-workspaces.png` | 侧边栏工作区分组：默认工作区展开 + 其它工作区折叠 | 顶部「工作区 / + 添加工作区」工具条（无全局「新对话」按钮）；`默认工作区 [默认] 2 + ⋯` 展开，组内「新对话」（当前，高亮）、「修复登录 404 跳转」；`chat-in-one`、`docs` 折叠（计数 + `+` + `⋯`）；列表底部「添加工作区…」；顶栏 chip「默认工作区」、权限「标准（默认）」、空新对话欢迎屏（无工作区第一屏） |
| `02-add-workspace-new-chat.png` | 添加工作区 / 选择文件夹后的状态（新对话已打开） | 新分组 `project-alpha` 出现在默认组之后并展开，组内「新对话」为当前对话；顶栏 chip 切到 `project-alpha`；其余分组保持折叠；输入区可直接输入 |
| `03-group-menu-empty-workspace.png` | 组菜单（重命名/移除）与空工作区 | `chat-in-one` 组头 `⋯` 菜单展开：`重命名` / `打开文件夹` / `移除工作区`（danger）；`docs` 组展开为空：`暂无对话` + `+ 新对话`；主区为当前对话 |
| `04-unassigned-legacy-readonly.png` | 未选择工作区 / 旧对比只读分组 + 顶栏工作区 chip | 底部特殊分组 `未选择工作区`（旧对话；失效工作区项带警告图标；旧「仅对话」项带 `仅对话` 徽标并当前打开）；`旧对比记录 [只读] 1` 折叠置底；顶栏 chip 显示 `选择工作区`、全自动选项禁用；输入区提示条：`使用默认工作区`（主按钮）/ `选择其他工作区…` / `继续仅对话（不用工具）` |
| `05-remove-workspace-confirm.png` | 移除工作区确认弹窗 | `#agent-workspace-remove-confirm`：标题「移除工作区『chat-in-one』？」、`其下 2 个对话将移入默认工作区，不会删除磁盘上的文件夹或文件。`、目标工作区路径（等宽小字）、`对话历史与运行记录保留；权限档将重置为标准。`、`取消` / `移除工作区`（danger） |
| `06-export-mode-groups.png` | 导出模式跨组多选 | 头部切换为 `全选 / 1 已选 / 确定导出 / 取消`；全部分组（含 `未选择工作区`、`旧对比记录（只读）`）展开并显示复选框（一项已勾选）；组头 `+`/`⋯`、`添加工作区` 入口隐藏；顶部工具条的「添加工作区」也隐藏 |
| `07-rename-inline-default-menu.png` | 默认组菜单 + 组头内联重命名 | 默认工作区 `⋯` 菜单：`重命名` / `打开文件夹` + 只读说明 `默认工作区不可移除`（无可点击移除项）；`notes` 组头处于内联重命名（输入框聚焦，`maxlength=40`）；主区为当前对话 |

## 复现

```powershell
# 项目根目录；Electron 系命令前需清除 ELECTRON_RUN_AS_NODE
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npx electron docs/mockups/v2.1/src/render-mockups.cjs            # 全部 7 张
npx electron docs/mockups/v2.1/src/render-mockups.cjs 03 05      # 只渲染指定场景
```

脚本逐张断言输出尺寸为 1280×800，并打印侧边栏 `#chat-list` 与消息容器的 `clientHeight / scrollHeight`（用于确认无溢出/裁切）。

## 文件结构

```
docs/mockups/v2.1/
├── 01…07-*.png                 七张样图（1280×800）
├── README.md                   本文件
└── src/
    ├── mockup.html             7 个场景（?scene=01…07），场景数据 + 模板在页面内
    ├── sidebar-v21.css         v2.1 侧边栏新样式（= 规格 §6，可并入 src/assets/css/sidebar.css）
    ├── mockup.css              仅样图需要的展示性调整
    ├── render-mockups.cjs      Electron 隐藏窗口渲染脚本
    ├── css/                    src/assets/css 的逐字复制（2026-12-16 快照）
    ├── fonts/inter.css         src/assets/fonts/inter.css
    └── vendor/phosphor/        @phosphor-icons/web regular/fill style.css + woff2
```

## 还原方式与一致性

- **样式**：聊天区、侧边栏框架、输入区、消息与 Agent 卡片沿用 `src/assets/css` 的逐字副本（`variables.css` / `sidebar.css` / `chat.css` / `input.css` / `markdown.css` / `components.css` / `agent.css` 等）；新增的侧边栏规则全部放在 `sidebar-v21.css`，颜色只用现有主题变量（深浅主题自动适配）。
- **结构/文案**：侧边栏 DOM 按 `docs/ui-v2.1-workspace-sidebar-spec.md` §2（与架构 §4.1 的 ID/类名对齐并补充特殊分组、内联重命名、确认弹窗）；聊天区复用 v2.0 现有结构（`chat-header` 标题 + `#agent-workspace-chip` + `#agent-permission-control`、`#agent-full-auto-banner`、`.message-container`、`#input-area`）。v2.1 已移除的 `#new-chat-btn`、`#agent-workspace-firstrun`、`#send-options-btn` / `#send-options-menu` 在样图中均不出现（按架构 §4.1/§4.6 直答入口退场）。
- **图标**：Phosphor regular/fill（`ph-folder-plus`、`ph-folder-dashed`、`ph-columns`、`ph-pencil-simple`、`ph-folder-open`、`ph-trash`、`ph-check`、`ph-warning` 等），与 `index.html` 同一套字体文件。

## 样图专属调整（`src/mockup.css`）

1. 补齐 `--brand-alpha` / `--brand-color` / `--brand-primary`（旧样式引用但未定义；新侧边栏高亮已改用 `--agent-info-bg`，不依赖它们）。
2. 关闭入场动画、隐藏滚动条、隐藏 hover 才出现的 `.message-actions`，保证静态图稳定。
3. 组菜单为 `position: fixed`：页面脚本按 `⋯` 按钮的 `getBoundingClientRect()` 定位（与真实实现一致），样图中打开菜单时会浮在下方内容之上（03 / 07）。
4. 示例数据：默认工作区路径 `C:\Users\Lenovo\Documents\chat-in-one\workspace`（架构 §2.1 的主选路径），用户工作区 `chat-in-one` / `docs` / `project-alpha` / `notes`；对话与消息为虚构。
5. 样图未包含：添加成功 toast、浅色主题、`#agent-workspace-switch-confirm`、`#agent-workspace-repair-confirm`（规格里有 DOM/文案，未出图）；`#agent-workspace-modal`（chip 切换列表）未单独出图。

## 校验

- 7 张 PNG 均为 1280×800（渲染脚本断言并输出 `size:[1280,800]`）。
- 逐张人工查看：文字清晰、侧边栏 220px 内无溢出/截断（长名称省略由 CSS 处理）、图标字体已加载（`document.fonts.status === 'loaded'`）；侧边栏与消息容器均无意外滚动（`scrollHeight == clientHeight`，欢迎屏的空新对话除外）。
