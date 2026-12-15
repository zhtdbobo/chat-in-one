# chat-in-one v2.1 工作区化侧边栏 UI 规格

- 日期：2026-12-16 · 作者：UI 工程师 · 状态：待评审（只改 docs/，代码冻结期不动 src/）
- 依据：`docs/agent-v2.1-workspace-sidebar-prd.md`、`docs/agent-v2.1-workspace-sidebar-arch.md` §2/§4、`docs/ui-agent-mode-spec.md`、现有 `index.html` / `src/assets/css/sidebar.css` / `agent.css` / `src/js/chat.js` / `agent.js` / `agentUi.js` / `export.js`
- 样图：`docs/mockups/v2.1/`（7 张 1280×800 深色样图，见该目录 README）；可并入 `sidebar.css` 的新样式全文见 `docs/mockups/v2.1/src/sidebar-v21.css`

---

## 0. 口径、范围与冲突裁决

### 0.1 范围

本轮只做**侧边栏工作区化 + 配套的顶栏 chip / 旧对话提示 / 导出模式兼容**的界面规格与样图：

- 侧边栏：默认工作区置顶分组、其它工作区分组、组头「+ 新对话」「⋯ 菜单」、折叠、空工作区、目录不可用警告、未选择工作区分组、旧对比记录（只读）分组、添加工作区、重命名/移除、导出模式跨组多选。
- 顶栏：工作区 chip（当前工作区指示 + 切换 modal）、权限档位控件位置不变；全自动警示条位置不变。
- 移除：全局 `#new-chat-btn`、`#agent-workspace-firstrun` 第一屏、`#send-options-btn` / `#send-options-menu`（按架构 §4.1/§4.6 直答入口退场）、`#agent-input-skip-btn` 在新对话中的入口（旧对话提示条保留）。
- 不做：侧边栏搜索/过滤（v2.2）、拖拽排序、自定义默认目录、归档/批量管理、多窗口（PRD §7）。

### 0.2 PRD ↔ 架构文档的冲突与本规格的取舍（实现前请拍板）

两份上游文档在若干点不一致；本规格按「任务清单 + PRD 信息架构 + 架构 §4 的 DOM/接口命名」取舍如下，并在 §9 汇总。**实现时以本表为准；若要改回架构口径，改动点均很小（已标注）。**

| # | 议题 | PRD | 架构 §4 | 本规格采用 | 改回另一口径的成本 |
|---|---|---|---|---|---|
| 1 | 直答入口 | D5/§4.5 保留发送下拉与 Alt+Enter | §3.8/§4.6 直答通道退场、删 `#send-options-btn`/`#send-options-menu`/徽标 | **按架构**：输入区无发送下拉、无 Alt+Enter、旧 `direct:true` 消息按普通消息渲染；样图无下拉 | 若保留直答：恢复 index.html 两按钮 + `events.js` 分支（约 0.5 人日） |
| 2 | 无 `workspaceId` / 旧 `workspaceSkipped` / 失效工作区对话 | D4/§2.6 归底部「未选择工作区」分组；打开时一键选默认/其它；`workspaceSkipped` 可继续仅对话 | §2.3/§4.3 `effectiveWorkspaceId` 归默认组 + 打开/发送时懒绑定；忽略 `workspaceSkipped`、不再发 `noTools` | **按 PRD**：归「未选择工作区」特殊分组、不自动改绑；chip 显示「选择工作区」；输入区提示条（使用默认工作区 / 选择其他工作区… / 继续仅对话）；旧 `workspaceSkipped` 继续 `noTools:true` | 若按架构：删特殊分组 `data-kind="unassigned"`、chip 回退默认工作区、`Agent.ensureChatWorkspace()` 懒绑定（§4.3 算法） |
| 3 | 旧对比记录 | §2.6 归底部「旧对比记录（只读）」分组，只读徽标 | §2.3 归 effective 工作区组（通常默认组），chip 禁用 | **按 PRD**：底部特殊分组 `data-kind="legacy-comparison"`、无 +/⋯、无输入区、chip/权限隐藏 | 若按架构：删该分组，chat item 加 `.legacy-readonly` 并归默认组 |
| 4 | 移除工作区后其下对话 | §2.4/§2.6 清除 `workspaceId` → 移入「未选择工作区」 | §3.6 主进程把 `movedChatIds` 改写为 `ws-default` → 移入默认工作区 | **按架构**：确认文案「移入默认工作区（路径）」；UI 镜像 `movedChatIds` | 若按 PRD：主进程不改写 `workspaceId`，确认文案改为「移到『未选择工作区』」并清 `workspaceId` |
| 5 | 「添加工作区」是否立即新建对话 | D7/§2.4 添加后立即在该工作区新建并打开对话 | §3.7/§7.2#5 侧边栏添加只加分组；chip 菜单另有「选择文件夹并新建对话…」 | **按 PRD**（任务清单 b）：`#add-workspace-btn` / `#add-workspace-row` 调 `Agent.createChatInNewWorkspace()` → 添加 + 新建 + 打开；chip modal 的 `#agent-add-workspace-btn` 保持「添加并切当前对话」 | 若按架构：两个入口改绑 `Agent.addWorkspaceOnly()`（0.1 人日） |
| 6 | 折叠状态持久化 | §2.5/验收 7 写 `localStorage`，重启保留 | §4.2 `state.collapsedWorkspaces` 会话内 Set，不落盘 | **按 PRD**：`localStorage['agent-ui.collapsed-workspaces']`（JSON 字符串数组）+ 运行时 Set 缓存；默认全部展开 | 若按架构：不写 localStorage（少 8 行） |
| 7 | 导出模式的折叠 | §2.5 进入时临时全展开、退出恢复 | §4.7 强制展开，退出可不恢复 | **按 PRD**：进入时快照并全展开，退出恢复 | 若按架构：删除快照恢复 |
| 8 | 默认目录 | §3 `文档\chat-in-one` | §2.1 `文档\chat-in-one\workspace`（主选） | **按架构**的路径做示例 `C:\Users\<用户>\Documents\chat-in-one\workspace`（仅展示；真实路径主进程定） | — |
| 9 | 非默认工作区排序 | §2.2 按最近对话活动降序，无对话按添加时间降序 | §2.1 `listWorkspaces` 按 `addedAt` 升序 | **按 PRD**：渲染层 `Agent.getSidebarWorkspaces()` 做排序（见 §3.2） | 若按架构：直接用 `state.agentWorkspaces` 顺序 |
| 10 | 组头「+」「⋯」可见性 | §2.2 悬停/聚焦可见 | §4.1 结构里常驻 | **常驻弱化显示**（悬停/聚焦/菜单打开时高亮）：220px 下可发现、键盘可达；不采用 `opacity:0` | 若要 hover-only：在 `.workspace-group-header` 上加 opacity 规则（3 行） |
| 11 | 默认组菜单 | §2.2 无移除项，改为禁用并说明「默认工作区不可移除」 | §4.1 无 `remove-workspace` 项 | **按架构**：不渲染可点击移除项；菜单底部加只读说明「默认工作区不可移除」 | — |
| 12 | 重命名 UI | §2.4 「更多→重命名」或双击标题内联编辑 | §4.1 内联输入或小 modal 二选一 | **内联输入**（组头原地变输入框，无新 modal） | 若要 modal：改用 `#agent-workspace-rename-modal` |
| 13 | 添加工作区入口 | §2.1 顶部 `[+ 添加工作区]` | §4.1 header `#add-workspace-btn` + 列表底部 `#add-workspace-row` | **两个都保留**（同一行为） | 可删其一（不影响 ID） |

> 与现有 v2.0 的已知小缺陷：`sidebar.css` 的 `.chat-item.active` 使用未定义的 `--brand-alpha/--brand-color`（实际无高亮）。本规格的新样式改为 `background: var(--agent-info-bg); color: var(--text-primary)`，不再依赖 `--brand-*`。

---

## 1. 总体布局与层级

侧边栏宽度仍为 220px（可拖拽，`--sidebar-width`）。自上而下：

```
┌ sidebar (220px) ─────────────────────────────┐
│ .sidebar-header                              │
│   .sidebar-toolbar  工作区      [+ 添加工作区] │  ← 新增（替换原全局「新对话」）
│   #sidebar-actions-default   [导出] [导入]    │  ← 原位保留
│   #sidebar-actions-export    全选/计数/导出/取消│  ← 导出模式（原位保留）
├ #chat-list.workspace-chat-list ──────────────┤  ← 可滚动
│   section.workspace-group[data-kind=workspace]│
│     header.workspace-group-header             │  ← 折叠箭头/文件夹/名称/默认徽标/计数/+ /⋯
│     .workspace-group-chats                    │  ← 对话项（.chat-item 复用）
│       … / .workspace-group-empty              │
│   section.workspace-group[data-kind=unassigned]      │  ← 仅非空
│   section.workspace-group[data-kind=legacy-comparison]│ ← 仅非空，置底
│   button#add-workspace-row.workspace-add-row  │  ← 「添加工作区…」
├ .sidebar-footer ─────────────────────────────┤
│   我的搭档 / 设置 / 关于                        │  ← 不变
└──────────────────────────────────────────────┘
```

聊天区（`main.chat-area`）结构与 v2.0 一致：`chat-header`（标题 + 工作区 chip + 权限选择器）→ `#agent-full-auto-banner`（全自动时显示，位置不变：header 正下方、消息区上方）→ `.message-container` → `#input-area`（权限提示 / 旧对话工作区提示条 / 输入行 / 工具行 / disclaimer）。

- 侧边栏不再有全局「新对话」按钮；**默认工作区组头的 `+`** 是事实上的主入口（`title="在此工作区新建对话 (Ctrl+N)"`）。
- 顶栏、全自动横幅、权限档、直答退场后的输入区布局均不因侧边栏改造移动。

---

## 2. 侧边栏 DOM / ID / 类名

### 2.1 头部工具条

```html
<aside class="sidebar" id="sidebar" style="width: 220px; min-width: 220px;">
  <div class="sidebar-header">
    <div class="sidebar-toolbar">
      <span class="sidebar-section-title">工作区</span>
      <button type="button" id="add-workspace-btn" class="btn btn-ghost sidebar-tool-btn"
              title="添加工作区文件夹（选择文件夹后在该工作区新建对话）">
        <i class="ph ph-folder-plus"></i><span>添加工作区</span>
      </button>
    </div>
    <div id="sidebar-actions-default" style="display: flex; gap: 8px;">…导出/导入原样…</div>
    <div id="sidebar-actions-export" style="display: none; flex-direction: column; gap: 8px;">…全选/已选/确定导出/取消原样…</div>
  </div>
  …
```

- `#export-chats-btn`、`#import-chats-btn`、`#import-file-input`、`#select-all-chats`、`#selected-count`、`#confirm-export-btn`、`#cancel-export-btn` 全部保留原 ID。
- `#add-workspace-btn` 导出模式下隐藏（`.sidebar.export-mode #add-workspace-btn { display:none }`）。

### 2.2 分组（普通工作区）

```html
<div class="chat-list workspace-chat-list" id="chat-list">
  <section class="workspace-group" data-workspace-id="ws-default" data-kind="workspace" data-default="true">
    <header class="workspace-group-header">
      <button type="button" class="workspace-group-toggle" aria-expanded="true"
              aria-controls="ws-chats-ws-default" aria-label="折叠/展开 默认工作区" title="折叠/展开">
        <i class="ph ph-caret-right"></i>
      </button>
      <span class="workspace-group-icon" aria-hidden="true"><i class="ph ph-folder"></i></span>
      <span class="workspace-group-name" title="C:\Users\…\Documents\chat-in-one\workspace">默认工作区</span>
      <span class="workspace-group-badge" title="主进程自动创建的默认工作区">默认</span>
      <span class="workspace-group-count" aria-label="2 个对话">2</span>
      <button type="button" class="workspace-group-new" data-action="new-chat"
              title="在此工作区新建对话 (Ctrl+N)" aria-label="在默认工作区新建对话"><i class="ph ph-plus"></i></button>
      <div class="workspace-group-actions">
        <button type="button" class="workspace-group-more" data-action="workspace-menu"
                title="工作区操作" aria-haspopup="menu" aria-expanded="false"
                aria-label="默认工作区 工作区操作"><i class="ph ph-dots-three-outline"></i></button>
        <div class="workspace-group-menu" role="menu" aria-label="默认工作区 工作区操作" hidden>
          <button type="button" role="menuitem" data-action="rename-workspace"><i class="ph ph-pencil-simple"></i>重命名</button>
          <button type="button" role="menuitem" data-action="open-workspace"><i class="ph ph-folder-open"></i>打开文件夹</button>
          <p class="workspace-group-menu-note" role="presentation">默认工作区不可移除</p>
        </div>
      </div>
    </header>
    <div class="workspace-group-chats" id="ws-chats-ws-default">
      <div class="chat-item active" data-chat-id="…" data-workspace-id="ws-default">
        <input type="checkbox" class="chat-item-checkbox" data-id="…">
        <i class="ph ph-chat-circle"></i>
        <span class="chat-item-title">新对话</span>
        <div class="chat-actions">
          <button class="more-btn" title="更多操作"><i class="ph ph-dots-three-outline"></i></button>
          <div class="chat-actions-menu"><button class="del-btn" title="删除"><i class="ph ph-trash"></i></button></div>
        </div>
      </div>
      …
    </div>
  </section>
  …
  <button type="button" id="add-workspace-row" class="workspace-add-row"><i class="ph ph-folder-plus"></i> 添加工作区…</button>
</div>
```

用户工作区组与默认组的差异：无 `.workspace-group-badge`；菜单第三项为
`<button type="button" role="menuitem" class="danger" data-action="remove-workspace"><i class="ph ph-trash"></i>移除工作区</button>`（无 note）。

字段规则：

| 元素 | 规则 |
|---|---|
| `section.workspace-group` | `data-workspace-id` = 工作区 id；`data-kind="workspace"`；默认组加 `data-default="true"`；目录不可用时加 `.warning` |
| `.workspace-group-toggle` | `aria-expanded="true|false"`、`aria-controls="ws-chats-<id>"`；图标固定 `ph-caret-right`，`[aria-expanded="true"]` 时 CSS 旋转 90° |
| `.workspace-group-name` | `textContent` = 工作区显示名；`title` = 完整路径（`workspace.path`），失效/无路径时给说明 |
| `.workspace-group-badge` | 仅默认组：文案 `默认`；只读分组用 `data-kind="readonly"` 样式 + 文案 `只读` |
| `.workspace-group-count` | 组内对话数（`aria-label="N 个对话"`）；折叠/展开都显示（220px 下已验证不截断组名） |
| `.workspace-group-new` | 仅普通工作区（含默认）有；`data-action="new-chat"`；默认组 `title` 带 `(Ctrl+N)` |
| `.workspace-group-more` | 仅普通工作区；`aria-haspopup="menu"`、`aria-expanded` 与菜单同步；菜单打开时 header 加 `.menu-open` |
| `.workspace-group-menu` | `role="menu"`；`position: fixed`，由 JS 按 `more` 按钮 `getBoundingClientRect()` 设置 `top/left`（右对齐按钮，限制在视口内）——`.chat-list` 有滚动，不能绝对定位在组内（架构 §4.1） |
| `.chat-item` | 复用现有结构；新增 `data-chat-id`、`data-workspace-id`；当前项 `.active`；旧对比项 `.legacy-readonly`；导出模式 checkbox 原样 |
| `.workspace-group-empty` | 空工作区：`<span>暂无对话</span>` + `<button class="workspace-group-empty-new" data-action="new-chat"><i class="ph ph-plus"></i>新对话</button>` |
| `.workspace-group-warning` | 目录不可用：警告图标 + 文案 + 操作链接（默认组：`重新创建文件夹`，`data-action="repair-workspace"`；用户组：`移除工作区` / `重新选择…`） |
| `#add-workspace-row` | 列表底部虚线按钮，`data-action` 同 `#add-workspace-btn`；导出模式隐藏 |

### 2.3 特殊分组

```html
<!-- 未选择工作区：仅非空时显示，排在普通工作区之后 -->
<section class="workspace-group" data-workspace-id="" data-kind="unassigned">
  <header class="workspace-group-header">
    <button type="button" class="workspace-group-toggle" aria-expanded="true" aria-controls="ws-chats-unassigned" aria-label="折叠/展开 未选择工作区"><i class="ph ph-caret-right"></i></button>
    <span class="workspace-group-icon" aria-hidden="true"><i class="ph ph-folder-dashed"></i></span>
    <span class="workspace-group-name" title="没有绑定工作区的旧对话（含旧「仅对话」与失效工作区）">未选择工作区</span>
    <span class="workspace-group-count">2</span>
  </header>
  <div class="workspace-group-chats" id="ws-chats-unassigned">
    <div class="chat-item" data-chat-id="…" data-workspace-id="">
      <input type="checkbox" class="chat-item-checkbox" data-id="…">
      <i class="ph ph-chat-circle"></i>
      <span class="chat-item-title">整理会议纪要</span>
      <span class="chat-item-warn" title="原工作区已失效，请重新选择工作区"><i class="ph ph-warning"></i></span>
      …
    </div>
    <div class="chat-item active" data-chat-id="…" data-workspace-id="">
      …
      <span class="chat-item-title">解释这段 SQL</span>
      <span class="chat-item-badge" title="旧「仅对话（不用工具）」对话">仅对话</span>
      …
    </div>
  </div>
</section>

<!-- 旧对比记录（只读）：仅非空时显示，置底 -->
<section class="workspace-group" data-workspace-id="" data-kind="legacy-comparison">
  <header class="workspace-group-header">
    <button type="button" class="workspace-group-toggle" aria-expanded="false" aria-controls="ws-chats-legacy"><i class="ph ph-caret-right"></i></button>
    <span class="workspace-group-icon" aria-hidden="true"><i class="ph ph-columns"></i></span>
    <span class="workspace-group-name" title="旧版多模型对比记录（只读）">旧对比记录</span>
    <span class="workspace-group-badge" data-kind="readonly">只读</span>
    <span class="workspace-group-count">1</span>
  </header>
  <div class="workspace-group-chats" id="ws-chats-legacy" hidden>
    <div class="chat-item legacy-readonly" data-chat-id="…" data-workspace-id="">
      <input type="checkbox" class="chat-item-checkbox" data-id="…">
      <i class="ph ph-chat-circle"></i><span class="chat-item-title">四模型对比：登录接口设计</span>…
    </div>
  </div>
</section>
```

- 特殊分组**没有** `.workspace-group-new`、`.workspace-group-actions`、菜单；`data-workspace-id=""`；固定 id：body `ws-chats-unassigned` / `ws-chats-legacy`（仅用于 `aria-controls`）。
- 归类规则（渲染层 `Agent.sidebarGroupOf(chat)` 新增，见 §7）：
  1. `chat.legacyComparison === true` → `legacy-comparison`；
  2. `chat.workspaceId` 非空且在 `state.agentWorkspaces` 中 → 该工作区分组；
  3. 其余（无 `workspaceId`、`workspaceId` 已失效/被移除、`workspaceSkipped`）→ `unassigned`。
- `.chat-item-badge`：`仅对话`（`workspaceSkipped` 旧对话）；`.chat-item-warn`：原工作区失效（`title="原工作区已失效，请重新选择工作区"`）。
- 打开「未选择工作区」对话时的输入区提示见 §3.7。

### 2.4 组头内联重命名

点击菜单「重命名」或双击 `.workspace-group-name` 进入：

```html
<header class="workspace-group-header">
  <button class="workspace-group-toggle" …>…</button>
  <span class="workspace-group-icon">…</span>
  <input type="text" class="workspace-group-rename-input" value="notes" maxlength="40" aria-label="工作区名称">
</header>
```

- 进入时隐藏 `.workspace-group-name`、`.workspace-group-count`、`.workspace-group-new`、`.workspace-group-actions`（默认组的「默认」徽标保留）；输入框自动聚焦并全选。
- Enter 或失焦 → 提交（`trim()` 后 1–40 字、无控制字符）；Esc → 取消并恢复原名；无效（空/超长/控制字符）→ 不提交、保留编辑态 + toast「工作区名称需为 1–40 个字符，且不能包含控制字符」。
- 提交调用 `window.api.renameAgentWorkspace({ id, name })`（架构 §A.2）；失败按 `code` 提示并保留编辑态。

### 2.5 顶栏工作区 chip 与切换 modal

```html
<!-- 保留现有 ID；v2.1 调整内容 -->
<button type="button" class="agent-workspace-chip" id="agent-workspace-chip"
        title="工作区：C:\Users\…\Documents\chat-in-one\workspace（点击切换）"
        data-workspace-state="selected">   <!-- selected | empty | invalid -->
  <i class="ph ph-folder"></i><span id="agent-workspace-name">默认工作区</span>
</button>

<div class="agent-workspace-modal" id="agent-workspace-modal" style="display: none;">
  <div class="agent-workspace-dialog">
    <div class="agent-workspace-header"><h2>切换工作区</h2>
      <button class="btn btn-icon btn-ghost" id="agent-workspace-close-btn" title="关闭"><i class="ph ph-x"></i></button></div>
    <p class="agent-workspace-hint">当前对话将移动到所选工作区；已有消息的对话会先确认。运行中不能切换。</p>
    <div id="agent-workspace-list" class="agent-workspace-list">
      <div class="agent-workspace-item active" data-workspace-id="ws-default" data-default="true">
        <button type="button" class="agent-workspace-pick">
          <span class="agent-workspace-item-name">默认工作区 <span class="workspace-group-badge">默认</span></span>
          <span class="agent-workspace-item-path">C:\Users\…\Documents\chat-in-one\workspace</span>
        </button>
        <span class="agent-workspace-check" aria-hidden="true"><i class="ph ph-check"></i></span>
      </div>
      <div class="agent-workspace-item" data-workspace-id="ws-…">
        <button type="button" class="agent-workspace-pick">…</button>
        <span class="agent-workspace-check" aria-hidden="true"><i class="ph ph-check"></i></span>
        <button type="button" class="btn btn-icon btn-ghost agent-workspace-remove" title="移除工作区"><i class="ph ph-trash"></i></button>
      </div>
    </div>
    <div class="agent-workspace-footer">
      <button type="button" id="agent-add-workspace-btn" class="btn btn-ghost"><i class="ph ph-folder-plus"></i> 添加工作区…</button>
      <button type="button" id="agent-workspace-new-chat-btn" class="btn btn-primary"><i class="ph ph-folder-open"></i> 选择文件夹并新建对话…</button>
    </div>
  </div>
</div>
```

- 状态与文案：有工作区 → 名称 + `data-workspace-state="selected"`，`title` 为完整路径；无工作区（旧对话）→ 文案 `选择工作区`、`data-workspace-state="empty"`、`title="选择工作区"`；`workspaceId` 失效 → 名称 `工作区已失效，请重选`、加 `.missing`、`data-workspace-state="invalid"`。
- 旧对比只读对话：chip 与权限控件隐藏（`display:none`），输入区隐藏（沿用现有只读分栏）。
- 运行中（`isChatBusy()`）：chip 加 `disabled`，`title="任务运行中，结束后才能切换工作区"`。
- 点击 chip → 打开 `#agent-workspace-modal`；列表当前项 `.active` + `.agent-workspace-check` 显示；默认项带「默认」徽标；**移除按钮仅非默认工作区显示**，点击走 §3.6 的移除确认弹窗（不再直接移除）。
- 点击某个工作区行 → 切换当前对话工作区（§3.5）；`#agent-add-workspace-btn` = 添加并把当前对话切到新工作区（原语义）；`#agent-workspace-new-chat-btn` = 添加后立即新建对话（`Agent.createChatInNewWorkspace()`）。

### 2.6 确认弹窗（新增，复用统一 `.agent-confirm-*` 样式，禁用 `window.confirm`）

**移除工作区** `#agent-workspace-remove-confirm`（overlay + dialog，`role="dialog" aria-modal="true"`）：

```html
<div class="agent-confirm-overlay" id="agent-workspace-remove-confirm" role="dialog" aria-modal="true"
     aria-labelledby="agent-workspace-remove-title">
  <div class="agent-confirm-dialog">
    <h2 id="agent-workspace-remove-title">移除工作区「chat-in-one」？</h2>
    <p>其下 2 个对话将移入默认工作区，不会删除磁盘上的文件夹或文件。</p>
    <p class="agent-confirm-note">目标工作区：<code class="agent-confirm-path">C:\Users\…\Documents\chat-in-one\workspace</code></p>
    <p class="agent-confirm-note">对话历史与运行记录保留；权限档将重置为标准。</p>
    <div class="agent-confirm-actions">
      <button type="button" class="btn btn-ghost" id="agent-workspace-remove-cancel">取消</button>
      <button type="button" class="btn btn-danger" id="agent-workspace-remove-confirm-btn">移除工作区</button>
    </div>
  </div>
</div>
```

> 文案按架构 §3.6（对话移入默认工作区）。若拍板采用 PRD §2.4 的「移到『未选择工作区』」，把第一段改为「其下 N 个对话将移到『未选择工作区』，历史保留但需重新选择工作区才能继续。」并删掉「目标工作区」一行。

**切换工作区（有消息的对话）** `#agent-workspace-switch-confirm`：

```html
<div class="agent-confirm-overlay" id="agent-workspace-switch-confirm" role="dialog" aria-modal="true"
     aria-labelledby="agent-workspace-switch-title">
  <div class="agent-confirm-dialog">
    <h2 id="agent-workspace-switch-title">切换工作区？</h2>
    <p>后续消息将在新工作区「project-alpha」执行，历史步骤与记录保留，权限档将重置为标准。</p>
    <div class="agent-confirm-actions">
      <button type="button" class="btn btn-ghost" id="agent-workspace-switch-cancel">取消</button>
      <button type="button" class="btn btn-primary" id="agent-workspace-switch-confirm-btn">切换</button>
    </div>
  </div>
</div>
```

空对话（无消息、无步骤）切换不弹确认，直接切换并移组。

---

## 3. 状态与交互

### 3.1 分组与排序

- 默认工作区（`id === 'ws-default'`）**永远第一**、默认展开、带「默认」徽标、不可移除；可重命名（身份仍按 id）。
- 其它工作区：按「最近有对话活动」降序——取组内对话在 `state.chats` 中的最小下标（`state.chats` 新建在最前，等价最近新建/活动）；无对话的工作区排在后面，按 `addedAt` 降序。
- 分组内对话沿用 `state.chats` 原顺序（新建在最前），复用现有 `.chat-item` 的标题、搭档图标、删除菜单、当前高亮。
- 空工作区照常显示，不自动移除；展开显示 `.workspace-group-empty`。
- 特殊分组：`未选择工作区` 在普通工作区之后、`旧对比记录` 置底；均仅非空时显示。

### 3.2 `Agent.getSidebarWorkspaces()`（渲染层）

返回排序后的工作区数组：默认工作区置顶；若 `state.agentWorkspaces` 中没有 `ws-default`（IPC 失败/测试 mock 返回 `[]`），合成 `{ id:'ws-default', name:'默认工作区', path:'', unavailable:true }` 兜底（保证始终渲染默认组）。非默认项按 §3.1 排序。

### 3.3 折叠

- 点击 `.workspace-group-toggle` 或标题行空白处切换折叠；只切 `.workspace-group-chats` 的 `hidden` 与 `aria-expanded`（不整表重绘）。
- 持久化：`localStorage['agent-ui.collapsed-workspaces']` = JSON 字符串数组（workspaceId / `unassigned` / `legacy-comparison`）；启动读取到 `state.collapsedWorkspaces`（Set）；默认全部展开。
- **当前对话所在组强制展开**（`switchChat` 时从 Set 删除并渲染）。
- 自动展开：点击组内对话、组内 `+` 新建、导入落入该组、进入导出模式。
- 折叠组头仍显示名称、计数、「+」「⋯」（+ 可直接新建并自动展开）。
- 导出模式：进入时快照当前 Set 并清空（全部展开）；退出时恢复快照（PRD §2.5；架构 §4.7 的简化版为不恢复）。

### 3.4 新建对话（组头 `+` / Ctrl+N）

- 点击某工作区组头 `+` → `createNewChat(workspaceId)`：
  - 若该工作区已存在**空白新对话**（`messages.length === 0` 且无 `agent` 摘要、非运行中）→ 复用并切换过去，不重复创建；
  - 否则新建 `{ id, title:'新对话', model, workspaceId, messages: [] }`（`unshift`），展开该组，切换过去；直接进入可输入状态（不再有工作区第一屏）。
- 运行中（`isChatBusy()`）不响应；`+` 加 `disabled` 且 `title="任务运行中，结束后才能新建对话"`。
- 新对话不写 `workspaceSkipped`、不再出现「不选工作区 · 仅对话」入口。
- 主区标题为 `新对话`，chip 显示目标工作区名；权限档默认 `standard`。

**Ctrl+N**：`document` 全局 keydown（`ctrlKey && !shiftKey && !altKey && !metaKey && key === 'n'`，`isComposing` 忽略；输入框内也生效）；有弹窗（`.agent-confirm-overlay:not([hidden])`、`#agent-full-auto-modal:not([hidden])`、`#agent-approval-modal:not([hidden])`、`#agent-workspace-modal[style*="flex"]`）或 `isChatBusy()` 时不劫持；目标工作区 = 当前对话所属工作区（`sidebarGroupOf` 为普通工作区时），当前为旧对比/未选择工作区或无对话时为默认工作区；`preventDefault()` 后 `createNewChat(wsId)`。只在渲染层绑定一次，主进程不重复注册 accelerator（架构 §4.4）。

### 3.5 添加工作区

- 入口：`#add-workspace-btn`（头部）、`#add-workspace-row`（列表底部）→ `Agent.createChatInNewWorkspace()`：`window.api.addAgentWorkspace()`（原生目录对话框）→ 成功：更新 `state.agentWorkspaces`、展开新组、`createNewChat(workspace.id)`（新对话立即打开，chip 指向新工作区）；所选目录已注册：复用现有分组，直接在该工作区新建/复用空白对话。
- 取消（`code === 'canceled'`）：静默，无任何变化。
- 失败：toast 显示错误，不创建分组。
- 运行中禁用两个入口。
- chip modal 的 `#agent-add-workspace-btn` 维持「添加并选中当前对话」；`#agent-workspace-new-chat-btn` 同 `createChatInNewWorkspace()`。

### 3.6 重命名 / 移除 / 打开文件夹

- **重命名**：见 §2.4；成功后 `renderChatList()` + `Agent.syncHeader()`；只改显示名，不动路径/对话/权限。
- **打开文件夹**（可选，架构 §7.2#9）：菜单项 `data-action="open-workspace"` → `window.api.openAgentWorkspace?.({ id })`；失败 toast。
- **移除**（仅非默认工作区）：
  1. 点击菜单 `移除工作区` 或 chip modal 的移除按钮 → 关闭菜单，统计受影响对话数 `N`（`sidebarGroupOf(chat) === id`）；
  2. 弹 `#agent-workspace-remove-confirm`（文案见 §2.6）；确认 → `window.api.removeAgentWorkspace({ id })`；
  3. 成功：`state.agentWorkspaces = result.workspaces`；对 `movedChatIds` 中对话：`workspaceId = 'ws-default'`（按架构；见 §0.2 #4）、`delete workspaceSkipped`、`permissionMode = 'standard'`；展开默认组；`renderChatList()`；当前对话受影响时 `Agent.syncHeader()`；不重复 `saveChats()`（store 已由主进程写入）；
  4. 失败：`in_use` → toast「该工作区正在被运行中的任务使用，暂时无法移除」；`default_workspace` →「默认工作区不能移除」；其余显示错误。运行中禁用重复点击。
- 默认工作区：菜单不含可点击移除项（显示说明「默认工作区不可移除」）；chip modal 中默认项无移除按钮；主进程仍兜底拒绝。

### 3.7 未选择工作区 / 旧对话提示 / 旧对比只读

- 打开「未选择工作区」中的对话：
  - chip 显示 `选择工作区`（`data-workspace-state="empty"`；失效工作区为 `工作区已失效，请重选` + `.missing`）；权限选择器显示 `standard`，`full-auto` 选项禁用并显示 `全自动（需先选工作区）`；
  - 输入区显示 `#agent-input-hint`（在 `.agent-permission-hint` 下方、输入行上方）：
    - `data-state="unassigned"`（无 workspaceId）文案：`此对话尚未选择工作区。`
    - `data-state="invalid"`（原工作区已失效）文案：`原工作区已失效，请重新选择工作区。`
    - `data-state="skipped"`（旧 `workspaceSkipped:true`）文案：`此对话尚未选择工作区（旧「仅对话」记录）。`，并显示「继续仅对话（不用工具）」
    - 按钮：`#agent-input-use-default-btn`（主按钮样式 `.agent-input-hint-primary`，文案 `使用默认工作区`）、`#agent-input-choose-btn`（`选择其他工作区…`，打开 `#agent-workspace-modal`）、`#agent-input-skip-btn`（`继续仅对话（不用工具）`，仅 skipped 显示）
  - 点击「使用默认工作区」→ 绑定 `ws-default`、删 `workspaceSkipped`、移入默认组、展开默认组、`renderChatList()`、`syncHeader()`、隐藏提示条、toast「已选择工作区：默认工作区」；
  - 点击「选择其他工作区…」→ 打开 workspace modal；选定后同 §3.5 切换流程（绑定目标工作区、移组、提示条消失）；
  - 「继续仅对话（不用工具）」→ 保持 `workspaceSkipped:true` 并以 `noTools:true` 发送（旧对话兼容，PRD §4.4；架构 §2.4 的差异见 §0.2 #2）；不阻断发送，直接发送时仍按无工作区处理（工具类调用返回 `workspace_required` 提示）。
  - 旧对话不批量改写；用户主动选工作区后才移动/改绑。
- 旧对比只读对话：打开后沿用现有只读分栏；`#input-area` 隐藏；chip/权限隐藏；无 `+`/`⋯`；可查看、可导出；导出模式中可勾选。
- 新对话流程**不再**出现 `#agent-workspace-firstrun` 与输入区「不选工作区 · 仅对话」按钮；`#agent-input-skip-btn` 仅在上面的旧对话提示条中出现。

### 3.8 导出模式（跨组多选）

- `enterExportMode()`：`state.isExportMode = true`；快照折叠 Set 并清空（全部展开）；`#sidebar-actions-default` 隐藏、`#sidebar-actions-export` 显示；`#chat-list` 加 `.export-mode`、`#sidebar` 加 `.export-mode`；`renderChatList()`。
- 导出模式下：所有分组（含特殊分组）展开且显示 `.chat-item-checkbox`；组头 `+`、`⋯`、`#add-workspace-btn`、`#add-workspace-row` 隐藏；分组标题仍显示（可折叠但默认全展开；建议禁用折叠点击以免勾选丢失——按架构可保留折叠，规格要求默认全展开即可）。
- 「全选」`#select-all-chats` 与 `#selected-count` 跨所有分组（`document.querySelectorAll('.chat-item-checkbox')` 天然覆盖）；`confirmExport` 仍按 `.chat-item-checkbox:checked` 的 `data-id` 收集，导出走 `prepareChatsForExport`（`schemaVersion:2`、保留 `workspaceId`）。
- 退出导出模式：恢复进入前折叠快照；恢复 `#sidebar-actions-default`；去掉 `.export-mode`；`renderChatList()`。
- 导入：`sanitizeImportedChat` 保持（`workspaceId` 不在列表则清除 → 归「未选择工作区」；在列表则归对应分组并自动展开该组）；导入后 `renderChatList()` 按分组渲染。

### 3.9 忙碌状态

- `isChatBusy()` 为真时：组头 `+`、`#add-workspace-btn`、`#add-workspace-row`、chip 切换、`⋯` 菜单中的移除均禁用/不响应（`disabled` + title 说明）；`Ctrl+N` 不响应；切换对话仍沿用现有阻止规则。
- 运行中工作区的移除由主进程 `in_use` 兜底拒绝并 toast。

### 3.10 目录不可用 / 默认目录缺失

- 分组 `data-kind="workspace"` 且 `workspace.unavailable` 或目录校验失败：`section.workspace-group.warning`；组头名称/图标用 `--agent-warn`；组内顶部 `.workspace-group-warning`：
  - 默认工作区：`默认工作区目录不可用。` + `重新创建文件夹`（`data-action="repair-workspace"`，调主进程 ensure/修复后刷新）——新建对话时如仍不可用，弹 `#agent-workspace-repair-confirm`（标题 `默认工作区目录不可用`、正文含路径、按钮 `取消` / `重新创建文件夹`）；
  - 用户工作区：`工作区目录不可访问。` + `移除工作区` 链接（走 §3.6）；新建对话 toast 报错。
- 历史消息与步骤仍可查看；发送按现有错误提示，不崩溃。
- 启动时不静默重建被用户删掉的默认目录（主进程语义），UI 仅展示警告态。

---

## 4. 键盘、焦点与 aria

| 控件 | 行为 |
|---|---|
| `.workspace-group-toggle` | 原生 `<button>`；Enter/Space 折叠/展开；`aria-expanded` 同步；`aria-controls` 指向 `ws-chats-<id>`；`aria-label="折叠/展开 <名称>"` |
| `.workspace-group-new` | 原生 button；Enter/Space 新建；`aria-label="在<名称>新建对话"`；`title` 默认组含 `(Ctrl+N)` |
| `.workspace-group-more` | `aria-haspopup="menu"`、`aria-expanded`；点击/Enter 打开菜单并把焦点移到第一个 `menuitem`；`Esc` 关闭并把焦点还给 `more`；`ArrowDown/ArrowUp` 在菜单项间移动、`Home/End` 首尾；点击菜单外关闭（扩展现有 `initChatMenuCloseHandler`，同时关闭 `.workspace-group-menu` 与 `.chat-actions-menu`） |
| `.workspace-group-menu button` | `role="menuitem"`；Enter 激活；`remove-workspace` 为 danger 色 |
| `.workspace-group-rename-input` | 进入时聚焦并全选；Enter/失焦提交、Esc 取消；`maxlength="40"`、`aria-label="工作区名称"`；无效时保持焦点并 toast |
| 确认弹窗 | 打开时焦点进入主按钮（移除确认聚焦「取消」更安全）；`Esc` 关闭；焦点循环在弹窗内；关闭后焦点回到触发元素（`more` 按钮或 chip） |
| chip | 原生 button；`aria-haspopup="dialog"`；运行中 `disabled` |
| `.chat-item` | 沿用现有点击切换与键盘可达（可加 `tabindex="0"`/Enter 切换，现有实现未做则不新增强制）；checkbox 在导出模式可 Tab 到 |
| 焦点样式 | 新控件统一 `:focus-visible { outline: none; box-shadow: var(--agent-focus-ring); }` |
| 实时播报 | 组内计数用 `aria-label="N 个对话"`；toast 继续用现有 `showNotification`；不新增 `aria-live` 区域 |

---

## 5. 文案总表（实现时逐字使用）

| 位置 | 文案 |
|---|---|
| 头部标题 | `工作区` |
| 添加按钮 | `添加工作区`（title：`添加工作区文件夹（选择文件夹后在该工作区新建对话）`）；底部行 `添加工作区…` |
| 默认徽标 | `默认`（title：`主进程自动创建的默认工作区`） |
| 组头 + | title：默认组 `在此工作区新建对话 (Ctrl+N)`，其它 `在此工作区新建对话` |
| 组菜单 | `重命名` / `打开文件夹` / `移除工作区`；默认组底部说明 `默认工作区不可移除` |
| 空工作区 | `暂无对话` + `新对话` |
| 特殊分组名 | `未选择工作区` / `旧对比记录`；只读徽标 `只读`；旧对话徽标 `仅对话` |
| 未选择工作区提示 | `此对话尚未选择工作区。` / `原工作区已失效，请重新选择工作区。` / `此对话尚未选择工作区（旧「仅对话」记录）。` |
| 提示条按钮 | `使用默认工作区` / `选择其他工作区…` / `继续仅对话（不用工具）` |
| 移除确认 | 标题 `移除工作区「{name}」？`；正文 `其下 {N} 个对话将移入默认工作区，不会删除磁盘上的文件夹或文件。`；`目标工作区：{path}`；`对话历史与运行记录保留；权限档将重置为标准。`；按钮 `取消` / `移除工作区` |
| 切换确认 | 标题 `切换工作区？`；正文 `后续消息将在新工作区「{name}」执行，历史步骤与记录保留，权限档将重置为标准。`；按钮 `取消` / `切换` |
| 重命名校验 | `工作区名称需为 1–40 个字符，且不能包含控制字符` |
| 移除失败 | `该工作区正在被运行中的任务使用，暂时无法移除` / `默认工作区不能移除` / `工作区不存在` |
| 添加成功 toast | `已添加工作区：{name}，并新建对话`（复用 `showNotification`，info） |
| 切换成功 toast | `已切换工作区：{name}`；旧对话绑定默认：`已选择工作区：默认工作区` |
| 目录不可用 | `默认工作区目录不可用。` / `工作区目录不可访问。`；操作 `重新创建文件夹` / `移除工作区` |
| chip | `选择工作区` / `工作区已失效，请重选`；运行中 title `任务运行中，结束后才能切换工作区` |
| 忙碌禁用 title | `任务运行中，结束后才能新建对话` |

---

## 6. CSS 规格（新增样式）

完整规则见 `docs/mockups/v2.1/src/sidebar-v21.css`（可直接并入 `src/assets/css/sidebar.css`；确认弹窗/按钮规则可并入 `agent.css`）。要点：

- **颜色全部走现有变量**：`--bg-surface-elevated`（hover/菜单底）、`--bg-surface`、`--border-subtle`、`--text-primary/secondary/muted`、`--agent-info*`（默认徽标、当前项高亮）、`--agent-neutral*`（只读/仅对话徽标）、`--agent-warn*`（目录警告）、`--agent-error*`（移除 danger）、`--agent-popover-shadow`、`--agent-focus-ring`；深浅主题自动适配（`body.light-theme` 下这些 token 已有对应值）。
- **当前对话高亮**：`.workspace-group-chats .chat-item.active { background: var(--agent-info-bg); color: var(--text-primary); font-weight: 500; }`，替代未定义的 `--brand-alpha/--brand-color`。
- **220px 紧凑布局**：组头 `display:flex; align-items:center; gap:3px; min-width:0`；名称 `flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`；折叠箭头 16px、图标 13px、`+`/`⋯` 18×18、徽标 10px、计数 10.5px；`+`/`⋯` 常驻弱化（`color: var(--text-muted)`），hover/焦点/菜单打开时高亮（`.workspace-group-more[aria-expanded="true"]`）。
- **组内对话缩进**：`.workspace-group-chats .chat-item { padding: 6px 8px 6px 22px; margin: 0; }`，对话图标与组头文件夹图标大致对齐；`.chat-item-title` 12.5px；徽标/警告图标 `flex-shrink:0`。
- **菜单**：`.workspace-group-menu { position: fixed; z-index: 1200; min-width: 132px; padding: 4px; background: var(--bg-surface-elevated); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); box-shadow: var(--agent-popover-shadow); }`；`position: fixed` 由 JS 设置 `top/left`（右对齐 `more` 按钮，`left = clamp(rect.right - width, 4, innerWidth - width - 4)`，`top = rect.bottom + 4`）。
- **折叠**：`.workspace-group-toggle i { transition: transform .15s ease; }`，`[aria-expanded="true"] i { transform: rotate(90deg); }`；`.workspace-group-chats[hidden] { display:none !important; }`。
- **导出模式**：`.export-mode .workspace-group-new, .export-mode .workspace-group-more, .sidebar.export-mode #add-workspace-btn, .sidebar.export-mode #add-workspace-row { display:none !important; }`；`.export-mode .workspace-group-chats .chat-item { padding-left: 10px; }`（现有 `.export-mode .chat-item i { display:none }` 生效后只剩 checkbox + 标题）。
- **确认弹窗**：`.agent-confirm-overlay`（`position:fixed; inset:0; z-index:10001; background: var(--agent-modal-backdrop)`）+ `.agent-confirm-dialog`（`width:min(520px,100%)`、`--bg-surface`、`--agent-modal-shadow`、标题 17px、正文 13px/1.6、`--agent-confirm-note` 12px muted、`.agent-confirm-path` 等宽 11.5px）；`.btn-danger { background:#dc2626; color:#fff; }`。
- **提示条主按钮**：`.agent-input-hint .agent-input-hint-primary { padding: 2px 9px; border-radius: 999px; background: var(--bg-primary); color:#fff; font-size: 11.5px; }`（旧对话提示条中「使用默认工作区」为主操作）。
- 移除：`.sidebar-header` 里全局新对话按钮相关样式不再使用；`#agent-workspace-firstrun`、`.send-options-*` 样式可保留不删（不影响）。

---

## 7. 与现有代码 / 接口的对接

### 7.1 保留 / 移除的现有选择器

- **保留**：`#sidebar`、`#chat-list`（追加 `.workspace-chat-list`）、`.chat-item` / `.chat-item-checkbox[data-id]` / `.chat-item-title` / `.chat-actions` / `.more-btn` / `.del-btn` / `.chat-actions-menu`、`#export-chats-btn`、`#import-chats-btn`、`#import-file-input`、`#sidebar-actions-default`、`#sidebar-actions-export`、`#select-all-chats`、`#selected-count`、`#confirm-export-btn`、`#cancel-export-btn`、`.sidebar-footer`、`#agent-workspace-chip`、`#agent-workspace-name`、`#agent-workspace-modal`、`#agent-workspace-close-btn`、`#agent-workspace-list`、`#agent-add-workspace-btn`、`#agent-permission-mode`、`#agent-full-auto-banner(-text/-revert)`、`#agent-full-auto-modal(-confirm/-cancel)`、`#agent-input-hint`、`#agent-input-choose-btn`、`#agent-input-skip-btn`、`#message-input`、`#send-btn`、`#stop-btn`、`.message-*`、`.agent-*`。
- **移除**：`#new-chat-btn`、`#agent-workspace-firstrun`（含 `-title/-desc/-choose/-skip/-note`）、`#send-options-btn`、`#send-options-menu`、`#send-option-normal`、`#send-option-direct`（直答退场，按架构 §4.1/§4.6）。
- **新增**：`#add-workspace-btn`、`#add-workspace-row`、`.workspace-group*`（见 §2）、`.workspace-group-rename-input`、`#agent-workspace-remove-confirm(-cancel/-confirm-btn)`、`#agent-workspace-switch-confirm(-cancel/-confirm-btn)`、`#agent-workspace-new-chat-btn`、`#agent-input-use-default-btn`、`.chat-item-badge`、`.chat-item-warn`、`.agent-confirm-*`、`.agent-workspace-check`、`.agent-workspace-repair-confirm`（可选）。

### 7.2 渲染层函数与状态（建议签名，供客户端开发对齐）

| 名称 | 说明 |
|---|---|
| `state.collapsedWorkspaces: Set<string>` | 折叠状态运行时缓存；`localStorage['agent-ui.collapsed-workspaces']` 持久化（PRD） |
| `Agent.DEFAULT_WORKSPACE_ID = 'ws-default'` | 默认工作区 id（架构 §2.1） |
| `Agent.getSidebarWorkspaces()` | 默认置顶 + 兜底补位 + 按 §3.1 排序（架构 §4.3 的扩展） |
| `Agent.sidebarGroupOf(chat)` | 返回 `{ kind:'workspace'|'unassigned'|'legacy-comparison', workspaceId }`（本规格新增；按 §2.3 规则） |
| `Agent.effectiveWorkspaceId(chat)` | 保留（架构 §2.3）：请求字段兜底；本规格的分组不走它（§0.2 #2） |
| `renderChatList()` | 按分组重绘（`chat.js`）；渲染后可选 `activeEl.scrollIntoView({block:'nearest'})` |
| `createNewChat(workspaceId)` | 绑定工作区；复用空白新对话；展开目标组（§3.4） |
| `Agent.createChatInNewWorkspace()` | 原生选目录 → 添加 → `createNewChat(id)`（PRD D7；§0.2 #5） |
| `Agent.addWorkspaceOnly()` | 仅添加分组（架构 §3.7 语义；chip modal 的 `#agent-add-workspace-btn` 用它 + 切换当前对话） |
| `Agent.renameWorkspace(id, name)` / `Agent.removeWorkspace(id)` | 走 §2.6 / §3.6 确认流程与 IPC |
| `Agent.selectWorkspace(id)` | 切换当前对话工作区（有消息先弹 `#agent-workspace-switch-confirm`；清 `workspaceSkipped`、重置权限档、移组、展开） |
| `enterExportMode()` / `exitExportMode()` | 快照/恢复折叠；`.export-mode` 加在 `#chat-list` 与 `#sidebar` |
| `Agent.syncHeader()` | chip 显示/隐藏/状态（§2.5）；legacyComparison 隐藏 chip 与权限控件 |

### 7.3 主进程 IPC（沿用架构 §3.3，不新增路径入参）

`ensure-default-workspace`、`list-agent-workspaces`、`add-agent-workspace`（原生对话框）、`rename-agent-workspace({id,name})`、`remove-agent-workspace({id})` → `{ok, workspaces, movedChatIds, movedCount}`、可选 `open-agent-workspace({id})`。错误码文案见 §5 / 架构附录 B。

---

## 8. 验收对照（UI 部分）

| PRD 验收 | 本规格落点 |
|---|---|
| 1 默认工作区置顶展开、含新对话入口、无全局新对话按钮 | §1、§2.2、§3.1–3.4；样图 01 |
| 2 每组有 `+`，点击创建并切换且 `workspaceId` 正确 | §3.4；样图 01/02 |
| 3 复用空白新对话 | §3.4 |
| 4 添加工作区后新增分组并立即新建打开；取消无变化；同目录复用 | §3.5；样图 02 |
| 5 重命名只改显示名，空名拒绝 | §2.4；样图 07 |
| 6 移除确认、不删磁盘、对话迁移、运行中拒绝、默认不可移除 | §3.6、§2.6；样图 03（用户菜单）/05（确认框） |
| 7 折叠持久化、自动展开、导出临时展开与恢复 | §3.3、§3.8；样图 06 |
| 8 未选择工作区分组、无 `+`、旧对话提示与选择后移组、`workspaceSkipped` 继续仅对话 | §2.3、§3.7；样图 04 |
| 9 旧对比只读分组、只读展示、无输入区 | §2.3、§3.7；样图 04（分组） |
| 10 chip 切换确认/空对话直接切/移组/重置权限/运行中禁用 | §2.5、§3.5、§7.2；样图 04（chip 空态） |
| 11 新对话无「仅对话」入口 | §3.4、§3.7；样图 01/02 |
| 12 直答（按架构退场） | §0.2 #1（如拍板保留直答需回退） |
| 13 Ctrl+N | §3.4 |
| 14 导出模式跨组多选、导入归组 | §3.8；样图 06 |
| 15 空工作区「暂无对话」+ 新对话 | §2.2、§3.1；样图 03 |
| 16–17 目录不可用 / 默认目录缺失 | §3.10 |
| 18 全自动随工作区切换/移除重置 | §3.5、§3.6、§3.7 |
| 19 旧数据只读兼容 | §2.3、§3.7（不批量改写旧字段） |

---

## 9. 偏差、待拍板与后置

1. **直答入口（PRD 保留 ↔ 架构退场）**：规格与样图按架构（无发送下拉/Alt+Enter/徽标）；PRD D5/§4.5 写保留。**需产品/架构拍板**。
2. **旧无工作区/旧 `workspaceSkipped`/旧对比的归属与 `noTools`**：规格按 PRD（「未选择工作区」「旧对比记录（只读）」特殊分组、不自动改绑、旧 `workspaceSkipped` 继续 `noTools`）；架构 §2.3/§4.3 为归默认组 + 懒绑定 + 不再发 `noTools`。两者不可同时成立，**需拍板**；改按架构时删两个特殊分组并让 chip 回退默认工作区即可。
3. **移除工作区后对话去向（PRD 未选择工作区 ↔ 架构默认工作区）**：规格按架构（移入默认工作区，确认文案含目标路径）；若按 PRD 改文案并让主进程清 `workspaceId`。
4. **添加工作区是否自动新建对话（PRD 自动新建 ↔ 架构只加分组）**：规格按 PRD/任务清单（样图 02 展示新对话已打开）；按架构只需改按钮绑定。
5. **折叠持久化（PRD localStorage ↔ 架构不落盘）与导出恢复**：规格按 PRD。
6. **默认目录路径**：PRD `文档\chat-in-one` ↔ 架构 `文档\chat-in-one\workspace`；规格用架构路径示例。
7. **非默认工作区排序**：规格按 PRD 的最近活动降序；架构 `listWorkspaces` 为 `addedAt` 升序，需在 `getSidebarWorkspaces()` 排序或改主进程。
8. **`+`/`⋯` 常驻弱化显示**（PRD 写「悬停/聚焦可见」）：为保证 220px 下的可发现性与键盘可达改为常驻弱化；如要严格 hover-only 可加 3 行 CSS。
9. **默认组菜单**：按架构不渲染 remove 项，底部加只读说明（PRD 的「禁用并说明」）。
10. **工作区「打开文件夹」**为可选 IPC（架构 §7.2#9）；规格按推荐保留菜单项，未实现时菜单不渲染该项即可。
11. **后置（v2.2）**：侧边栏搜索、拖拽排序、自定义默认目录位置、归档/批量管理、旧对比「转为新对话」、`web_search`。
12. **未做**：浅色主题样图（样式全部用主题变量，浅色由变量自动适配；如需浅色样图可复用 `mockup.html` 改 `body.light-theme` 生成）；`#agent-workspace-repair-confirm` 只给规格未出样图；侧边栏 220px 以下（拖拽收窄）未专门出图，规则为名称省略 + tooltip。
