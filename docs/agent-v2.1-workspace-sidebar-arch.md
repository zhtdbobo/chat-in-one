# chat-in-one v2.1 技术方案：工作区化侧边栏 + 全面 Agent 化

- 日期：2026-12-16 · 作者：架构师 · 性质：技术方案（只写方案，不改代码）
- 依据：用户新需求（左侧「新对话」不再是全局独立按钮、放在默认目录下；新增对话可指定工作空间文件夹；抛弃问答模式、全面 Agent 化）；代码现状为 v2 Phase B 落地后的工作区（含 `#W36` 安全评审修复）。
- 基线（据 `docs/agent-v2-phase-b-notes.md`）：`npm test` 26 套件 / 305 项；`npm run test:electron` 60 项；`npm run test:agent` main 48 + crash/verify 3；`npm run test:stress` 7 + 1；`test/electron/agent-only.cjs` 14/14。`AGENTS.md` 中的 288 / 24 为待 B4 收口的自报数字。
- 范围：v2.1 工作区化侧边栏、默认工作区、对话-工作区绑定、工作区管理 IPC、直答/「仅对话」问答入口退场、旧数据兼容与测试改造。不涉及 Agent 循环核心、工具实现、审批协议的大改。

---

## 0. 结论摘要

1. **核心 Agent 运行时不动**：`src/js/main/agent/loop.js`、`tools/*`、`permissions.js`/`permissionState.js`、`session.js`、`context.js`、`providerCompat.js` 保持；v2.1 是**入口、数据绑定与侧边栏形态**的改造。
2. **默认工作区**：主进程固定 id `ws-default`，启动时幂等创建并注册，默认目录为 `文档/chat-in-one/workspace`，创建失败回退 `userData/workspace`；**不可移除**；所有无工作区的旧对话、以及「仅对话」旧对话都归入默认工作区。
3. **侧边栏按工作区分组**：删除全局 `#new-chat-btn`；每个工作区组头部有折叠、组内 `+`（新对话）、`…` 菜单（重命名 / 打开文件夹 / 移除）；默认组固定置顶；侧边栏底部/头部提供「添加工作区…」。
4. **对话必属于一个工作区**：新对话创建时写入 `workspaceId`（组 `+` 写该组；Ctrl+N 写当前对话的工作区，否则默认）；旧对话不批量重写，按 `effectiveWorkspaceId` 归组并在首次发送/切换时懒绑定默认工作区；`workspaceSkipped` 不再读取/发送（旧数据字段保留不删；主进程 `noTools` 仅作遗留防御保留一版）。
5. **问答模式退场**：删除按次「直答」入口与协议（`#send-options-btn` / `#send-option-direct` / Alt+Enter / `message.direct` / `direct:true` 分流 / `stream.js` 的 `handleDirectAnswerRequest`），所有发送一律走 `handleAgentRequest`。模型不支持 tools 时仍由 Agent 循环既有的降级阶梯退化为普通回答（`degraded`），不会死路。
6. **工作区管理仍由主进程独占**：渲染层不能自报路径；新增 `ensure-default-workspace`、`rename-agent-workspace`，修改 `remove-agent-workspace`（默认拒绝、运行中拒绝、被对话引用时由主进程原子迁移到默认工作区并清权限状态，**不删除磁盘文件**）；添加仍只走系统目录对话框。默认目录路径不开放渲染层设置。
7. **安全边界不变**：`resolveInside`、敏感文件硬拒绝、`.git` 受保护路径、`fetch_url` SSRF、三档权限（`full-auto` 绑定 `(chatId, workspaceId)`）全部保留；额外补一条：续跑时若旧 run 的工作区与当前工作区不一致，不重跑未完成的只读工具。
8. **工作量**：约 10–14.75 人日（契约 0.5、后端 2–3.25、渲染层逻辑 3.5–5、UI/CSS 1.5–2.5、测试改造 2–3、文档 0.5），2 人并行约 5–8 个工作日；先冻结接口契约，再后端与 UI 并行，最后渲染层集成与测试改造。

---

## 1. 现状与目标差异

### 1.1 v2 Phase B 现状（证据）

| 主题 | 现状 | 位置 |
|---|---|---|
| 侧边栏 | 顶部全局 `#new-chat-btn`（新对话 Ctrl+N 仅 title，无快捷键实现），下方导出/导入，`#chat-list` 平铺全部对话；每项 checkbox + 图标 + 标题 + 更多（删除） | `index.html:47-101`、`src/js/chat.js:183-243`、`src/js/events.js:72-78`、`src/js/state.js:35` |
| 工作区注册表 | `agentWorkspaces` 存 store；只能经系统目录对话框添加；`listWorkspaces/getWorkspace/resolveWorkspace/addWorkspace/removeWorkspace/acquireWorkspace/releaseWorkspace/isWorkspaceActive`；`removeWorkspace` 只检查运行中占用；按路径去重；id `ws-<12hex>` | `src/js/main/agent/workspaces.js:29-109` |
| 工作区 IPC | `list-agent-workspaces`、`add-agent-workspace`（原生对话框）、`remove-agent-workspace`；无默认工作区、无重命名、无 ensure | `src/js/main/ipc.js:350-369`、`preload.js:46-48` |
| 对话绑定 | `chat.workspaceId` 可选；`chat.workspaceSkipped` 表示「不选工作区·仅对话（不用工具）」；未选时新对话显示第一屏 `#agent-workspace-firstrun` 并阻止发送；旧对话缺工作区显示「为本次对话选择工作区」 | `src/js/chat.js:758-761`、`src/js/agent.js:313-341,417-455`、`src/js/agentUi.js:860-919`、`index.html:134-146` |
| 顶栏 chip | `#agent-workspace-chip` 打开工作区选择 modal（选择=把当前对话切到该工作区；添加=添加并选中当前对话；移除=直接移除并清空引用对话的 `workspaceId`） | `index.html:110-124,578-593`、`src/js/agent.js:258-407`、`src/js/agentUi.js:350-364` |
| 问答/直答 | 按次「直答」：发送按钮下拉 `#send-options-btn` / `#send-option-direct`、Alt+Enter、消息 `direct:true` 与 `.agent-direct-badge`、`requests.js` 直答完成分支、主进程 `direct:true` → `handleDirectAnswerRequest` | `index.html:228-240`、`src/js/agentUi.js:376-427,934-963`、`src/js/events.js:179-190,861-921`、`src/js/requests.js:143-152`、`src/js/chat.js:550-552,752-800`、`src/js/main/ipc.js:332-337`、`src/js/main/stream.js:29-...` |
| 初始化 | `initApp()` 中 `Agent.init()` 异步刷新工作区，但 `renderChatList()` 先执行；无对话时 `createNewChat()` | `src/js/init.js`（`initApp` 尾部） |
| 启动 | `app.whenReady` → `initStore()` → `markInterruptedRuns/reconcile/cleanupRetention` → `setupIpcHandlers()` → `createWindow()` | `main.js:24-49` |
| 导出/导入 | 导出 `prepareChatsForExport`（`schemaVersion:2`、去 `permissionMode`）；导入 `sanitizeImportedChat` 剥离 `permissionMode/workspaceSkipped/mcpServerIds`、仅保留已注册 `workspaceId`、标旧对比只读 | `src/js/export.js:42-67,69-157` |
| 权限 | 三档 `readonly/standard/full-auto`；主进程 `permissionState` 权威；`full-auto` 需原生确认 + 一次性 token，绑定 `(chatId, workspaceId)`，切换对话/工作区/重载即失效；`request-agent-permission-mode` 校验 store 中 chat 的 `workspaceId` 与确认工作区一致 | `src/js/main/ipc.js:400-525`、`src/js/main/agent/permissionState.js`、`docs/agent-v2-phase-b-notes.md` |

### 1.2 目标变化对照

| 用户要求 | 技术含义 |
|---|---|
| 左侧「新对话」不再是全局独立按钮，应放在默认目录下 | 删除 `#new-chat-btn`；主进程提供默认工作区（固定 id、自动创建）；侧边栏按工作区分组，每组头部有 `+`（组内新对话），默认组置顶；Ctrl+N 绑定到当前/默认工作区 |
| 新增的对话可指定工作空间文件夹（参考 DSH / Codex） | 组内 `+` 直接在该工作区建对话；「添加工作区…」走系统目录对话框注册文件夹；提供「选择文件夹并新建对话…」一次完成添加+建对话；顶栏 chip 可把当前对话移到其他工作区 |
| 抛弃问答模式，全面拥抱 Agent 模式 | 删除直答入口/协议/主进程直答路径；删除「不选工作区·仅对话（不用工具）」入口与第一屏；所有对话绑定工作区、所有发送走 Agent 循环；旧数据懒兼容 |
| 保持既有安全与稳定性 | 渲染层不能自报路径；移除工作区不删磁盘文件；运行中工作区不可移除；权限绑定与清理；旧数据不批量重写；导出/导入/旧对比只读继续可用 |

### 1.3 不在本方案范围

- Agent 循环/工具/审批/上下文算法本身（`loop.js` 仅一处续跑防护与遗留 `noTools` 标记）。
- 子 Agent、Plan/todo、`web_search`、定时任务。
- 工作区排序拖拽、工作区图标/颜色、标签页、多窗口。
- 侧边栏对话搜索（现状**不存在**对话搜索功能；本方案只预留 DOM 与过滤钩子，见 §4.7）。
- 默认工作区路径的用户可配置化（v2.1 固定，见 §7 未决问题）。

---

## 2. 数据模型

### 2.1 默认工作区与默认目录

**默认工作区 id 固定为 `'ws-default'`**（常量 `DEFAULT_WORKSPACE_ID`），名称默认 `默认工作区`（`DEFAULT_WORKSPACE_NAME`），记录结构沿用现有：

```json
{ "id": "ws-default", "name": "默认工作区", "path": "C:\\Users\\<user>\\Documents\\chat-in-one\\workspace", "addedAt": 0 }
```

不新增 `isDefault` 字段：默认身份由 `id === 'ws-default'` 判定，避免迁移旧记录与多一份事实源。

**默认目录路径选型**

| 候选 | 优点 | 缺点 | 结论 |
|---|---|---|---|
| `app.getPath('userData')/workspace` | 每用户/每 profile 隔离；测试天然隔离（测试已 `app.setPath('userData', tmp)`）；不受 OneDrive/文档重定向影响；权限稳定 | 路径深且隐藏（`AppData\Roaming\chat-in-one\workspace`）；用户不易找到产物；卸载/清理可能被删 | 作为**回退**路径 |
| `app.getPath('documents')/chat-in-one/workspace` | 用户可见、易用资源管理器打开/备份；适合聊天产物 | 文档目录可能被重定向/只读/被 OneDrive 占用；测试必须覆盖默认目录否则污染真实文档 | **主选** |
| 用户主目录/盘符根 | 路径短 | 范围过大，违背工作区隔离的初衷 | 否决 |

**解析顺序（`workspaces.resolveDefaultWorkspacePath()`，主进程内部）**：

1. 非打包环境且设置了 `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR`（仅供测试/开发注入，打包版忽略）→ `path.resolve(env)`；
2. `path.join(app.getPath('documents'), 'chat-in-one', 'workspace')`，`fs.mkdirSync(recursive:true)` 并 `realpathSync.native` 成功 → 使用；
3. 失败则回退 `path.join(app.getPath('userData'), 'workspace')`，同样创建并 `realpath`；
4. 仍失败 → `ensureDefaultWorkspace()` 返回 `{ ok:false, error }`，不抛异常拖垮启动；侧边栏仍渲染默认组（不可用状态），新对话仍可创建（请求带 `ws-default`，主进程 `resolveWorkspace` 失败按现有 `workspace_required` 兜底）。

**`ensureDefaultWorkspace()` 幂等规则**（`workspaces.js`）：

- `agentWorkspaces` 中已有 `id === 'ws-default'`：
  - 路径存在且是目录 → 原样保留（不覆盖用户重命名后的 name；若路径与当前计算默认路径不同但有效，也保留，尊重已有数据）；
  - 路径不存在/不是目录 → 若该记录路径位于旧默认位置（例如文档被重定向或文件夹被误删），在计算出的默认路径上重建目录并更新记录 `path`（`repaired:true`）；若用户自定义过其他无效路径，同样回退到计算默认路径并重建（记录提示）。
- 不存在 → 在 `agentWorkspaces` **头部**插入默认记录（`addedAt: Date.now()`）。
- 返回 `{ ok:true, workspace, workspaces, created, repaired }`；不触碰 `chats`。
- 调用点：`main.js` 启动（`initStore()` 之后、`setupIpcHandlers()` 之前）；`ipc.js` 的 `list-agent-workspaces` 处理器内兜底调用（`try/catch` 忽略失败）；渲染层初始化 `Agent.initWorkspaces()` 调 `ensure-default-workspace`（幂等）。

**`listWorkspaces()` 排序**：默认工作区永远第一，其余按 `addedAt` 升序（原数组顺序）。返回副本，不暴露内部对象。

### 2.2 工作区记录约束

- `id`：`ws-default` 或 `ws-<12hex>`；不可由渲染层指定。
- `name`：1–40 字符（按 Unicode 码点或 `String.length` 均可，统一用 `.trim()` 后长度 1–40），禁止控制字符 `[\u0000-\u001f\u007f]`；允许重名（以 id 区分，UI tooltip 显示路径）。
- `path`：主进程通过原生对话框选择或默认路径生成后 `realpath` 的绝对路径；渲染层只读展示。
- 去重：`addWorkspace` 按 `normalizeForCompare(real)` 去重，已存在则返回已有记录（用户选到默认目录 → 返回 `ws-default`）。
- 默认工作区不可移除；可重命名（身份仍由 id 判定，侧边栏默认组仍显示「默认」小徽标）。
- 工作区被移除只删注册表记录，**绝不删除磁盘目录或其中文件**。

### 2.3 对话与工作区绑定规则

引入渲染层统一函数 `Agent.effectiveWorkspaceId(chat)`：

```
if (chat.workspaceId 是字符串 && 非空) {
    if (state.agentWorkspaces 中存在该 id) return chat.workspaceId;
    if (state.agentWorkspaces 为空（尚未加载/测试 mock）) return chat.workspaceId; // 兼容现有 smoke
    // 工作区已失效（被删/导入脏数据）→ 归入默认
}
return DEFAULT_WORKSPACE_ID; // 'ws-default'
```

> 注意区分：分组、chip、请求统一使用 `effectiveWorkspaceId`；`Agent.buildRequestFields` 发送的 `workspaceId` 也用它。这样 `renderer-smoke.cjs` 里 mock `list-agent-workspaces:()=>[]` 且 `chat.workspaceId='ws-smoke'` 的场景仍发送 `ws-smoke`（现有断言不变）；真实环境工作区列表已加载时，失效 id 自动落回默认工作区。

| 场景 | 规则 |
|---|---|
| 组内 `+` 新建对话 | `createNewChat(workspaceId)`：写入该组 `workspaceId`；对话出现在该组首位并激活；展开该组 |
| Ctrl+N | 取当前对话的 `effectiveWorkspaceId`（若当前无对话或为只读旧对比 → 默认）；调用 `createNewChat(wsId)` |
| 首次启动无对话 | `createNewChat()` 无参 → 默认工作区 `ws-default` |
| 「选择文件夹并新建对话…」 | 原生对话框选目录 → 主进程 `addWorkspace` → 用返回的 `workspace.id` 调 `createNewChat(id)` |
| 顶栏 chip 切换工作区 | 修改当前对话 `chat.workspaceId`；若发生变化：重置权限档为 `standard`（主进程 grant 也清除）；删除 `workspaceSkipped`；展开目标组；`renderChatList`；若对话有消息可给提示「后续工具将访问新工作区」。流式期间（`isChatBusy()`）禁止切换 |
| 旧对话无 `workspaceId`（v1.2.5 / v1.3.0 / v2 无工作区） | 不批量写；侧边栏归入默认组；`effectiveWorkspaceId` 返回 `ws-default`；首次发送或打开时懒绑定（见下） |
| 旧对话 `workspaceSkipped: true` | 同上归入默认组；**忽略** `workspaceSkipped`，请求不再带 `noTools`；懒绑定时删除该字段 |
| 旧对比 `legacyComparison: true` | 归入其 `effectiveWorkspaceId` 对应组（通常默认组），仍只读（输入隐藏、不能发送）；chip 禁用；不参与权限/全自动 |
| 对话引用了已移除/未注册的工作区 | 归入默认组，chat item 显示小警告（title：「原工作区已失效，使用默认工作区」）；请求用 `ws-default`；懒绑定修正 |
| 导出导入的对话 | 导入 `sanitizeImportedChat` 已剥离未注册 `workspaceId`；无 `workspaceId` 的归默认组；`ws-default` 总是已注册（ensure 成功时），导入记录若带 `ws-default` 保留 |

**懒绑定时机**：`switchChat(chatId)` 打开旧对话时、`sendMessage()` 发送前、chip 切换/权限请求前，调用 `Agent.ensureChatWorkspace(chat)`：若 `effectiveWorkspaceId(chat) !== chat.workspaceId` 或 `chat.workspaceSkipped` 为真，则写入 `chat.workspaceId = effective`、`delete chat.workspaceSkipped`，并在 `switchChat` 路径 `saveChats()` 落盘。这样旧对话首次被打开后主进程 store 中的 `chat.workspaceId` 也会与默认工作区一致，满足 PB-B1 对 `request-agent-permission-mode` 的 `chat.workspaceId === workspaceId` 校验。对未打开的旧对话，主进程做兼容兜底（§3.10）。

### 2.4 `workspaceSkipped` / `noTools` 去留

- **UI 与新建流程**：彻底移除「不选工作区 · 仅对话（不用工具）」入口、`#agent-workspace-firstrun` 第一屏、`#agent-input-skip-btn`、`workspaceFirstRunBlocking` 发送拦截。
- **渲染层数据/请求**：`Agent.buildRequestFields` 不再发送 `noTools`；`chat.workspaceSkipped` 不再读取（除懒绑定清理）。
- **旧数据**：字段保留在旧记录中不批量删除（遵守「不重写用户数据」）；`normalizeChatShape` 不改写；懒绑定时删除。导出保留旧字段以兼容旧版读取（`prepareChatsForExport` 维持现状，或按需在导出时省略——建议维持现状，旧版可读）。
- **主进程 `loop.js`**：`data.noTools` 分支保留一版作为遗留/伪造请求的防御（不构成提权，只减少工具），标记 deprecated，不在 v2.1 删除；其既有单测保留。E2E 中第一屏/`workspaceSkipped` 用例改写为 v2.1 语义（见 §5）。

### 2.5 权限档与工作区的交互

- 三档模型不变：`readonly` / `standard`（默认）/ `full-auto`。
- `full-auto` 仅在工作区可用，且主进程 `permissionState` 的 grant 绑定 `(chatId, workspaceId)`；请求工作区与 grant 工作区不一致时自动降为 `standard` 并提示。
- 以下操作必须把受影响对话的权限档重置为 `standard` 并清除主进程授权/待用 token：
  1. chip/侧边栏把对话移到另一个工作区（渲染层 `resetChatPermissionOnWorkspaceChange` 已有；主进程 `loop` 也会因 grant workspace 不匹配自动降级）；
  2. 移除工作区（主进程对 `movedChatIds` 逐个 `clearPermissionState(chatId)`，并清理 `workspaceId === 被移除 id` 的待用 token）；
  3. 切换对话（既有 `switchChat` 逻辑保持）。
- `AgentUi` 判断「是否可选全自动」：改用 `effectiveWorkspaceId` + 工作区是否在列表中，旧对话未显式写 `workspaceId` 但归属默认工作区时也可选全自动；主进程 `request-agent-permission-mode` 的 chat/workspace 校验允许「store 中 chat 无 workspaceId 且请求工作区为 `ws-default`」的旧对话兼容（仅默认工作区这一种兜底；若 store 中 chat 有 workspaceId 则必须完全一致）。若 store 中 chat 有旧 workspaceId 且与请求不一致仍返回 `workspace_mismatch`。
- 默认工作区与用户工作区适用同样的工具边界、敏感文件拒读、受保护路径、审批/全自动确认文案。

### 2.6 存储兼容与迁移

| 数据 | 处理 |
|---|---|
| `agentWorkspaces` | `ensureDefaultWorkspace()` 仅在缺失时插入 `ws-default`；已有记录不删不改（除路径失效修复）；顺序由 `listWorkspaces` 保证默认置顶 |
| `chats` | **不批量重写**；旧对话打开/首次发送时懒绑定 `workspaceId` 并删除 `workspaceSkipped`；`legacyComparison` 仍为加载时内存标记（既有）；不删除 `mode`、`comparisonModelId` 等旧字段 |
| `settings` | 无新增字段；默认目录路径不落 settings（由主进程计算）；`save-settings` 白名单不受影响 |
| `agentModelSupport` / run 记录 | 不变；run header 的 `workspace` 快照继续记录当时工作区；移除工作区不删 run 文件（历史可读） |
| 导入 | `sanitizeImportedChat` 保持剥离 `permissionMode/workspaceSkipped/mcpServerIds`、校验 `workspaceId`；无工作区/无效工作区的记录归默认组；旧 `direct:true` 消息作为普通助手文本渲染 |
| 导出 | 维持 `prepareChatsForExport`（`schemaVersion:2`、去 `permissionMode`）；旧字段保留；不要求升版本号（`workspaceId` 已是 schema v2 字段）；如需可升 `schemaVersion:3` 并在变更台账说明（建议不升，减少兼容分支） |
| 回滚 | v2.1 写出的对话带 `workspaceId`（`ws-default` 或用户工作区 id）；回滚到 v2 Phase B 可读；`ws-default` 在旧版未注册时，旧版 `buildRequestFields` 在列表非空且找不到 id 时发 `null` → 按无工作区处理，不会越权 |

---

## 3. 主进程改动

### 3.1 `src/js/main/agent/workspaces.js`

新增常量与函数（保持现有导出兼容，新增导出）：

```js
const DEFAULT_WORKSPACE_ID = 'ws-default';
const DEFAULT_WORKSPACE_NAME = '默认工作区';

function resolveDefaultWorkspacePath() // 见 §2.1；返回 { path, base: 'documents'|'userData'|'env' }
function ensureDefaultWorkspace()      // { ok, workspace, workspaces, created, repaired?, error? }
function getDefaultWorkspace()        // 从 listWorkspaces 取 id === DEFAULT_WORKSPACE_ID 或 null
function isDefaultWorkspace(id)       // id === DEFAULT_WORKSPACE_ID
function renameWorkspace(id, name)    // { ok, workspace, workspaces } | { ok:false, code:'not_found'|'invalid_name', error }
function removeWorkspace(id)          // 扩展：见下
```

- `listWorkspaces()`：默认工作区置顶，其余按 `addedAt` 升序；字段仍只返回 `{id,name,path,addedAt}`。
- `addWorkspace(dirPath, options)`：逻辑不变；若所选目录与默认路径相同，路径去重会返回已有 `ws-default`。
- `removeWorkspace(id)`：
  - `id === DEFAULT_WORKSPACE_ID` → `{ ok:false, code:'default_workspace', error:'默认工作区不能移除' }`；
  - `isWorkspaceActive(id)` → `{ ok:false, code:'in_use', error:'该工作区正在被运行中的任务使用，暂时无法移除' }`（现有）；
  - 不存在 → `{ ok:false, code:'not_found', error:'工作区不存在' }`；
  - 读取 `store.get('chats')`（数组），把 `chat.workspaceId === id` 的记录改为 `workspaceId: DEFAULT_WORKSPACE_ID`（同时 `delete chat.workspaceSkipped`、`delete chat.permissionMode`），`store.set('chats', chats)`（仅当有变动时）；返回 `{ ok:true, workspaces, movedChatIds, movedCount }`；
  - **不调用任何 fs 删除**。
- `resolveWorkspace(id)`、`resolveInside`、`revalidateInside`、`isProtectedPath` 等**不改**。
- 模块依赖：`workspaces.js` 新增 `const { app } = require('electron')`（仅在 `resolveDefaultWorkspacePath` 内使用，测试需 mock `app.getPath`；现有 `agent-m1..v2` 测试已 mock `getPath`，`ipc.test.js` 的 `app` mock 无 `getPath` → `resolveDefaultWorkspacePath` 用 try/catch 兜底，失败返回 error，不影响现有测试）。`removeWorkspace` 复用已引入的 `getStore`。

### 3.2 默认目录解析细节

- 仅测试/开发环境（`!app.isPackaged`）读取 `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR`；打包版忽略该环境变量（防止环境注入改变默认工作区位置）。
- 路径创建：`fs.mkdirSync(target, { recursive: true })`；随后 `fs.realpathSync.native(target)` 作为存储路径（Windows 下与 `resolveInside` 口径一致）。
- 若 `documents` 路径返回空/抛错/创建失败（权限、OneDrive 占用、只读），回退 `userData/workspace`；两者都失败返回 `{ ok:false, error }`。
- 不提供 `set-default-workspace-path` IPC；默认路径固定在主进程。

### 3.3 IPC 变更清单（均走 `handleTrusted` / `onTrusted` 与 `isTrustedIpcSender`）

| 通道 | 状态 | 请求 | 返回 | 规则 |
|---|---|---|---|---|
| `ensure-default-workspace` | 新增 | 无 | `{ok, workspace, workspaces, created, repaired?, error?}` | 幂等；不接受路径参数 |
| `list-agent-workspaces` | 保持 | 无 | `Workspace[]`（数组，保持现状） | 处理器内先 `ensureDefaultWorkspace()`（try/catch 忽略失败）再 `listWorkspaces()`；默认置顶 |
| `add-agent-workspace` | 保持 | `{}`（忽略任何路径字段） | `{ok, workspace, workspaces}` / `{ok:false, canceled:true, workspaces}` / `{ok:false, error, workspaces}` | 仅 `dialog.showOpenDialog({properties:['openDirectory','createDirectory']})`；不接受 renderer 传路径 |
| `remove-agent-workspace` | 修改 | `{id}` | `{ok:true, workspaces, movedChatIds, movedCount}` / `{ok:false, code, error}` | 规则见 §3.6；`ipc.js` 处理器在成功后清理 `permissionState` 与待用 token（见 §3.6） |
| `rename-agent-workspace` | 新增 | `{id, name}` | `{ok, workspace, workspaces}` / `{ok:false, code:'not_found'|'invalid_name', error}` | 只改 `name`；校验 trim 后 1–40 字符、无控制字符；不改路径 |
| `open-agent-workspace` | 可选新增 | `{id}` | `{ok}` / `{ok:false, code, error}` | `shell.openPath(resolveWorkspace(id).workspace.path)`；仅已注册 id；不传路径；失败返回错误；成本约 0.2 人日 |
| `send-message-stream` | 修改 | 请求体去掉 `direct` 分流；其他字段不变 | — | 删除 `requestData.direct === true` 分支，一律 `handleAgentRequest`；`direct:true` 即使被伪造也按 Agent 执行（忽略） |
| `get-chats` / `save-chats` | 保持 | — | — | 不改；`save-chats` 仍剥离 `permissionMode`、删除对话时清 run 与权限状态 |
| `request-agent-permission-mode` | 小改 | `{mode, chatId, workspaceId}` | 不变 | PB-B1 的 chat/workspace 校验增加旧对话兜底：store 中 chat 存在且 `chat.workspaceId` 缺失/空，仅当 `workspaceId === DEFAULT_WORKSPACE_ID` 时视为匹配；否则仍要求严格相等 |

不新增：`set-default-workspace-path`、`delete-workspace-files`、`move-chat-workspace`（移动对话由渲染层改 `chat.workspaceId` 后 `saveChats`，主进程 `loop` 以注册表校验；权限/全自动在主进程按工作区收紧）。

### 3.4 `preload.js`

新增白名单方法：

```js
ensureDefaultWorkspace: () => ipcRenderer.invoke('ensure-default-workspace'),
renameAgentWorkspace: (payload) => ipcRenderer.invoke('rename-agent-workspace', payload),
// 可选：
openAgentWorkspace: (payload) => ipcRenderer.invoke('open-agent-workspace', payload),
```

`listAgentWorkspaces`、`addAgentWorkspace`、`removeAgentWorkspace` 保持不变；不暴露任何设置工作区路径的 API。

### 3.5 `main.js` 启动顺序

```
app.whenReady:
  await initStore()
  try { require('./src/js/main/agent/workspaces').ensureDefaultWorkspace(); } catch (e) { console.error(...) }
  markInterruptedRuns(); reconcileAgentRuns(); cleanupRetention()
  initAutoUpdater(); setupIpcHandlers(); createWindow(); createTray()
```

`ensureDefaultWorkspace()` 为同步 fs/store 操作，失败不阻塞启动。`before-quit` 清理不变。

### 3.6 移除工作区流程

1. 渲染层在侧边栏 `…` 菜单或 chip modal 点击移除：
   - 默认工作区：不显示移除按钮（UI 层），主进程也会拒绝 `default_workspace`。
   - 非默认：统计该工作区下的对话数 `N`（`effectiveWorkspaceId === id`），若 `N > 0` 或存在引用，弹出确认：「移除工作区「X」？其下 N 个对话将移入默认工作区（路径）。不会删除磁盘上的文件夹或文件。」；用户确认后调用 `window.api.removeAgentWorkspace({ id })`。
2. 主进程 `remove-agent-workspace`：
   - 调 `workspaces.removeWorkspace(id)`（默认/占用/不存在校验；重写 store 中引用该工作区的 chat 为 `ws-default` 并返回 `movedChatIds`）；
   - 成功后遍历 `movedChatIds`：`permissionState.clearPermissionState(chatId)`；清理 `workspaceId === id` 的待用权限 token（`removePermissionModeTokensForWorkspace(id)`，在 `ipc.js` 现有 token map 上增加过滤函数）；同时 `permissionState` 中该工作区相关 grant 因绑定 workspaceId 已天然失效；
   - 返回 `{ok:true, workspaces, movedChatIds, movedCount}`；
   - **不触碰磁盘目录**；不删除 run 记录（历史仍可读）。
3. 渲染层收到成功后：`state.agentWorkspaces = result.workspaces`；对 `movedChatIds` 中在 `state.chats` 里的对话执行 `chat.workspaceId = 'ws-default'; delete chat.workspaceSkipped; chat.permissionMode = 'standard';`；若当前对话被移动，`Agent.syncHeader()`；展开默认组；`renderChatList()`；**不再调用 `saveChats()`**（store 已由主进程写入，避免覆盖并发状态；其余对话本就已保存）。若当前对话是 `legacyComparison`，只更新绑定，仍只读。
4. 失败：`code==='in_use'` 提示运行中；`default_workspace` 提示不可移除；其余提示错误。
5. 并发：移除进行中禁用重复点击；若移除前有活跃 run，主进程 `isWorkspaceActive` 拒绝；若移除后旧 run 记录存在，续跑按 §3.9 的工作区不一致规则处理。

### 3.7 添加 / 重命名 / 打开目录

- **添加**：`add-agent-workspace` 仍只走原生对话框；侧边栏「添加工作区…」调用后**只新增分组**，不改变当前对话；chip 菜单「添加工作区…」维持现有语义（添加并把当前对话切到新工作区）；「选择文件夹并新建对话…」添加后立即 `createNewChat(workspace.id)`。
- **重命名**：`rename-agent-workspace` 只改 name；成功后渲染层更新 `state.agentWorkspaces`、`renderChatList()`、`syncHeader()`；空名/超长/控制字符返回 `invalid_name`，UI 就地提示不关闭输入框。默认工作区可重命名（仍保留「默认」徽标与置顶）。
- **打开文件夹**（可选）：`open-agent-workspace` 用 `shell.openPath` 打开已注册工作区路径；渲染层不拼路径。

### 3.8 直答通道退场（问答模式）

- `src/js/main/ipc.js`：删除 `if (requestData && requestData.direct === true)` 分支；`send-message-stream` 一律 `handleAgentRequest`。
- `src/js/main/stream.js`：删除 `handleDirectAnswerRequest` 及仅为其使用的 require（`resolveStoredProvider`、`createStreamEmitter`、`consumeResponse`、`fetchRoundWithFallback`、`throwIfAborted`）；保留并继续导出 `stopStream`、`buildModelRequestConfig`、`cleanupMcpClients`（`main.js:10` 仍从 stream 引 `cleanupMcpClients`）。文件职责变为「共享流控制/兼容导出」，`modelTransport.js` 不变。
- `preload.js`：无直答专用 API，不变。
- 影响：`message.direct` 旧消息不再有徽标（按普通助手消息渲染）；`requests.js` 的直答完成分支删除；`renderer-regressions` / `stream*.test.js` 的直答测试迁移（§5）。
- 降级能力仍在：Agent 循环的 `providerCompat` 降级阶梯在模型不支持 tools 时去掉 `tools` 并扁平化 transcript，输出普通回答（`degraded`），无需独立问答通道。

### 3.9 `src/js/main/agent/loop.js` 调整（最小）

1. **续跑工作区不一致防护**：`continueFromRunId` 时取旧 run header 的 `workspace.id`；若旧 run 有工作区且当前请求解析出的 `workspace` 为空或 id 不同，则 `getUnfinishedCalls` 的重跑循环整体跳过（不重跑只读工具），未完成调用按 `buildTranscript` 既有的 `not_executed` / `interrupted_result_unknown` 合成结果回填，并写 `agent-notice{code:'continuation_workspace_changed'}`。防止对话被移到其他工作区/工作区被移除后，续跑把旧相对路径只读工具跑到新目录。
2. **`noTools` 遗留**：不改逻辑，仅在注释标注 deprecated（v2.1 渲染层不再发送；`noTools` 相关单测保留）。
3. 其余（权限档、审批、工具、预算、降级）不改。

### 3.10 安全边界核对

- 渲染层仍不能自报工作区路径：添加只经原生对话框；`ensure-default-workspace` 无路径入参；默认路径由主进程计算；`rename` 只改显示名；`remove` 只删注册表并迁移绑定；`open` 只接受已注册 id。
- `save-chats` 可携带任意 `chat.workspaceId`，但主进程 `loop`/`request-agent-permission-mode` 均以注册表校验；无效 id 不会解析为路径；`resolveWorkspace` 仍做 realpath 目录检查。
- 默认工作区不特殊化权限：`readonly/standard/full-auto`、敏感文件、受保护 `.git`、SSRF、输出上限、步数上限全部照旧；全自动仍需原生确认 + token + 绑定工作区；移除工作区清 grant/token。
- 测试注入开关（`CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR`）仅非打包生效，且仅主进程读取。
- 旧对话在 `request-agent-permission-mode` 的兜底仅限「store 中 chat 无 workspaceId → 默认工作区」，不能借此把旧对话授权到任意用户工作区。

---

## 4. 渲染层改动

### 4.1 侧边栏 DOM 结构（`index.html` + `sidebar.css`）

移除：`#new-chat-btn`（第 49-52 行）；`#agent-workspace-firstrun`（135-146 行）；`#send-options-btn` / `#send-options-menu`（228-240 行）；`#agent-input-skip-btn` 与 `#agent-input-hint` 中与第一屏相关的提示（保留通用输入提示容器可复用）。保留：`#export-chats-btn`、`#import-chats-btn`、`#sidebar-actions-export`、`#chat-list`、`.sidebar-footer`。

新增/调整结构示意：

```html
<div class="sidebar-header">
  <div class="sidebar-toolbar">
    <button id="add-workspace-btn" class="btn btn-ghost sidebar-tool-btn" title="添加工作区文件夹">
      <i class="ph ph-folder-plus"></i><span>添加工作区</span>
    </button>
    <div id="sidebar-actions-default">…导出 / 导入（原样）…</div>
  </div>
  <div id="sidebar-actions-export">…全选 / 已选 / 确定导出 / 取消（原样）…</div>
</div>

<div class="chat-list workspace-chat-list" id="chat-list">
  <!-- renderChatList() 注入 -->
  <section class="workspace-group" data-workspace-id="ws-default">
    <header class="workspace-group-header">
      <button type="button" class="workspace-group-toggle" aria-expanded="true" title="折叠/展开">
        <i class="ph ph-caret-down"></i>
      </button>
      <span class="workspace-group-icon"><i class="ph ph-folder"></i></span>
      <span class="workspace-group-name" title="C:\...\workspace">默认工作区</span>
      <span class="workspace-group-badge" title="主进程自动创建的默认工作区">默认</span>
      <span class="workspace-group-count">2</span>
      <button type="button" class="workspace-group-new" data-action="new-chat" title="在此工作区新建对话">
        <i class="ph ph-plus"></i>
      </button>
      <div class="workspace-group-actions">
        <button type="button" class="workspace-group-more" title="工作区操作"><i class="ph ph-dots-three-outline"></i></button>
        <div class="workspace-group-menu">
          <button type="button" data-action="rename-workspace">重命名</button>
          <button type="button" data-action="open-workspace">打开文件夹</button>
          <button type="button" data-action="remove-workspace" class="danger">移除工作区</button>
        </div>
      </div>
    </header>
    <div class="workspace-group-chats">
      <!-- 复用现有 .chat-item 结构，追加 data-chat-id / data-workspace-id -->
      <div class="chat-item active" data-chat-id="…" data-workspace-id="ws-default">…</div>
      <div class="workspace-group-empty">暂无对话，点 + 新建</div>
    </div>
  </section>
  <button type="button" id="add-workspace-row" class="workspace-add-row">
    <i class="ph ph-folder-plus"></i> 添加工作区…
  </button>
</div>
```

- 默认组：无 `remove-workspace` 菜单项；保留重命名/打开文件夹；显示「默认」徽标；永远第一个。
- 用户组：菜单含重命名 / 打开文件夹（可选）/ 移除工作区（danger）。
- 菜单定位：`.chat-list` 有滚动（`overflow-y:auto`），绝对定位菜单会被裁剪；用 `position: fixed` 由 JS 按按钮 `getBoundingClientRect()` 定位，或把菜单挂到 `body` 并在关闭时移除。CSS 方案二选一，需在实现时验证 220px 宽度下不溢出。
- 组头布局：`display:flex; align-items:center; gap:4px; min-width:0`；名称 `flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap`；220px 侧栏下可隐藏 count 或缩为小字。
- 新增确认/重命名 UI：重命名使用轻量内联输入（组头原地变输入框，Enter 提交 / Esc 取消）或小型 modal（`#agent-workspace-rename-modal`）；移除确认复用统一 confirm modal（`#agent-workspace-remove-confirm`，显示工作区名、将迁移对话数、默认工作区路径、不删磁盘文件说明）。禁止使用 `window.prompt/confirm`（Electron 沙箱/测试不便且样式不一致）。

### 4.2 `state.js`

- 删除 `const newChatBtn = document.getElementById('new-chat-btn')`（或置空并在 `events.js` 移除绑定）；`events.js:72` 的 `newChatBtn.addEventListener` 删除。
- 新增：`collapsedWorkspaces: new Set()`（会话内记忆折叠状态，不落盘；默认全部展开）。
- 保留 `agentWorkspaces`、`agentWorkspaceModalChatId` 等；第一屏相关状态不存在（`agentUi` 内部状态清理）。
- 导出模式仍用 `state.isExportMode`。

### 4.3 `renderChatList()` 分组算法

```js
function renderChatList() {
  const workspaces = Agent.getSidebarWorkspaces(); // 默认工作区补位/置顶 + state.agentWorkspaces
  const groups = new Map(workspaces.map(ws => [ws.id, []]));
  for (const chat of state.chats) {
    const wsId = Agent.effectiveWorkspaceId(chat);
    const target = groups.has(wsId) ? wsId : Agent.DEFAULT_WORKSPACE_ID;
    if (!groups.has(target)) { /* 理论上不会：getSidebarWorkspaces 始终含默认 */ }
    groups.get(target).push(chat);
  }
  chatListEl.innerHTML = '';
  for (const ws of workspaces) {
    const chats = groups.get(ws.id) || [];
    chatListEl.appendChild(renderWorkspaceGroup(ws, chats));
  }
  chatListEl.appendChild(renderAddWorkspaceRow());
}
```

- `Agent.getSidebarWorkspaces()`：返回排序后的工作区数组（默认第一）；若 `state.agentWorkspaces` 中没有 `ws-default`（IPC 失败/测试 mock 返回 `[]`），合成 `{id:'ws-default', name:'默认工作区', path:'', unavailable:true}` 作为兜底，保证旧测试与降级场景仍能渲染分组。
- `renderWorkspaceGroup(ws, chats)`：
  - `<section class="workspace-group" data-workspace-id=...>`；`collapsed = state.collapsedWorkspaces.has(ws.id) && !(activeChatInThisGroup)`；
  - header：toggle（`aria-expanded`）、folder icon、name（`textContent`）、默认徽标、count、`+`、more 菜单（按默认/用户区分菜单项）；
  - body：`hidden = collapsed`；遍历 chats 生成 chat item（抽取 `createChatItemElement(chat)` 复用现有渲染：checkbox、icon、title、more 菜单删除）；空组显示 `.workspace-group-empty`；
  - chat item 追加 `data-chat-id`、`data-workspace-id`；若 `chat.legacyComparison` 加 `.legacy-readonly` 类；若 `chat.workspaceId` 失效（`effectiveWorkspaceId !== chat.workspaceId` 且原 id 非空）显示小警告图标/title。
  - 当前激活对话所在组强制展开（`state.collapsedWorkspaces.delete(wsId)`）；渲染后可选 `activeEl.scrollIntoView({block:'nearest'})`。
- 事件绑定（委托或逐元素）：
  - `toggle`：切换 `state.collapsedWorkspaces`，直接切换 body `hidden` 与 `aria-expanded`、图标类（不整表重绘，保留滚动/焦点）；
  - `+`：`createNewChat(ws.id)`；
  - `more`：打开/关闭组菜单（关闭其他菜单）；
  - 菜单项：`rename-workspace` → 打开重命名输入；`remove-workspace` → 走移除流程（默认组不渲染该项）；`open-workspace` → 可选 IPC；
  - chat item：保持现有点击切换、checkbox（stopPropagation + `updateSelectedCount`）、more/删除逻辑；
  - `#add-workspace-btn` / `#add-workspace-row`：`Agent.addWorkspaceOnly()`；
  - 全局点击关闭菜单（扩展现有 `initChatMenuCloseHandler`，同时关闭 `.workspace-group-menu.show`）。
- `renderChatList` 是幂等全量重绘；保留现有调用点（`init.js`、`createNewChat`、`switchChat`、标题生成、删除、导入、工作区操作、导出模式切换）。不引入框架/虚拟列表（对话量级百级，Vanilla DOM 足够）。

### 4.4 `createNewChat` / `switchChat` / Ctrl+N

**`createNewChat(workspaceId)`**（`chat.js`）：

```js
function createNewChat(workspaceId) {
  if (typeof closeAllModals === 'function') closeAllModals();
  if (isChatBusy()) return;
  // 清理输入、附件、上传 input（现有逻辑保留）
  const targetWs = Agent.resolveNewChatWorkspace(workspaceId); // 已注册 id → 原样；否则 DEFAULT_WORKSPACE_ID
  const newChat = { id: generateId(), title: '新对话', model: defaultModel, workspaceId: targetWs, messages: [], skillId: null };
  state.activeSkillId = null;
  state.chats.unshift(newChat);
  state.collapsedWorkspaces.delete(targetWs);
  state.isNewFreshChat = true;
  state._newlyCreatedId = newChat.id;
  saveChats();
  renderChatList();
  switchChat(newChat.id);
}
```

- 无参调用（首次启动、测试、Ctrl+N 兜底）→ 默认工作区。
- 不写 `mode`、不写 `workspaceSkipped`。

**`switchChat(chatId)`**：

- 保留离开旧对话时重置权限档/清除 grant 的逻辑（PB-B1）。
- 找到 chat 后：`normalizeChatShape(chat)`；`Agent.ensureChatWorkspace(chat)`（懒绑定默认工作区、删 `workspaceSkipped`；若发生变化 `saveChats()`）；`state.collapsedWorkspaces.delete(Agent.effectiveWorkspaceId(chat))`；
- 移除第一屏相关同步（`AgentUi.syncWorkspaceFirstRunUi` 删除）；`Agent.syncHeader()` 保留（显示工作区 chip）；`renderMessages`、`renderChatList()`（更新激活项与展开组）保留；
- legacyComparison 仍隐藏 `#input-area`。

**Ctrl+N**（在 `events.js` 新增全局 keydown；注意避免与输入框/弹窗冲突）：

```js
document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey)) return;
  if (event.key.toLowerCase() !== 'n') return;
  if (event.isComposing) return;
  if (document.querySelector('.modal.show, .agent-workspace-modal[style*="flex"], #agent-approval-modal:not([hidden])')) return; // 有弹窗时不劫持
  if (typeof isChatBusy === 'function' && isChatBusy()) return;
  event.preventDefault();
  const current = state.chats.find(c => c.id === state.currentChatId);
  const wsId = current && !current.legacyComparison ? Agent.effectiveWorkspaceId(current) : Agent.DEFAULT_WORKSPACE_ID;
  createNewChat(wsId);
});
```

- 弹窗打开判定以实际 DOM 状态为准（实现时统一 helper，避免选择器脆弱）；输入框内也允许 Ctrl+N（与 VS Code/Codex 习惯一致，且阻止浏览器默认新建窗口）。
- 标题 tooltip 仍可保留「新对话 (Ctrl+N)」——可放在 `+` 按钮的 title 上。

### 4.5 工作区操作、chip 与第一屏移除

**`Agent`（`agent.js`）调整**：

- 常量 `DEFAULT_WORKSPACE_ID = 'ws-default'`、`DEFAULT_WORKSPACE_NAME = '默认工作区'`。
- `effectiveWorkspaceId(chat)`（§2.3）、`getSidebarWorkspaces()`（默认置顶 + 补位）、`resolveNewChatWorkspace(workspaceId)`、`ensureChatWorkspace(chat)`、`getDefaultWorkspace()`。
- `refreshWorkspaces()`：先 `window.api.ensureDefaultWorkspace?.()`（失败/不存在则跳过）→ `window.api.listAgentWorkspaces()` → normalize → `state.agentWorkspaces` → 更新 modal（若开）→ `syncHeader()` → `renderChatList()`（若 `typeof renderChatList === 'function'`，注意初始化阶段函数已定义：`chat.js` 在 `agent.js` 之前加载，见 index.html 脚本顺序）；不再调用第一屏 UI 同步。
- `initWorkspaces()`：供 `init.js` `await`，避免首次渲染分组时列表为空。
- `addWorkspaceOnly()`：调 `add-agent-workspace`；成功后更新 `state.agentWorkspaces`、展开新组、`renderChatList()`、`syncHeader()`（不改当前对话）；取消静默返回；失败通知。
- `chooseWorkspace()` / `addWorkspace()`（chip 入口）：保持现有「添加并选中当前对话」语义，更新分组与 chip。
- `createChatInNewWorkspace()`：调 `add-agent-workspace`；成功后更新列表，调 `createNewChat(workspace.id)`（一次完成选择文件夹+新对话）。
- `selectWorkspace(id)`：当前对话切换工作区（chip/modal 入口）：`isChatBusy()` 时阻止；`workspaceChanged` 时重置权限档并 `clearPermissionMode`；`delete chat.workspaceSkipped`；`saveChats()`；展开目标组；`renderChatList()`；`syncHeader()`；关闭 modal/popover；通知。
- `renameWorkspace(id, name)`：调 `rename-agent-workspace`；成功更新列表、`renderChatList()`、`syncHeader()`；失败返回错误供 UI 提示。
- `removeWorkspace(id)`：默认组直接拒绝提示；先查受影响对话数（用于确认文案，由 UI 层确认后再调用）；调 `remove-agent-workspace`；成功后按 §3.6 更新 `state.agentWorkspaces`、`state.chats`（`movedChatIds`）、当前对话权限档、`renderChatList()`、`syncHeader()`；失败按 code 提示。
- `buildRequestFields()`：删除 `workspaceSkipped`/`noTools` 分支；`workspaceId: this.effectiveWorkspaceId(chat)`；其余字段（`agent.maxSteps`、`modelCapabilities`、`contextWindowTokens`、`permissionMode`、`mcpServerIds`、`agentRunRefs`）不变；不再返回 `mode`/`direct`。
- `syncHeader()`：chip 常显（legacyComparison 时可隐藏或禁用）；名称取 `effectiveWorkspaceId` 对应工作区（找不到时显示「默认工作区」/「工作区已失效」）；移除 `agent-input-hint` 第一屏相关逻辑；`syncWorkspaceUi` 不再调用第一屏函数。

**`agentUi.js` 移除**：

- 第一屏：`bindPhaseAUi` 中 `agent-workspace-firstrun-choose/skip`、`agent-input-skip-btn` 绑定；`workspaceFirstRunBlocking()`、`notifyWorkspaceFirstRunRequired()`、`syncWorkspaceFirstRunUi()`、`skipWorkspaceForCurrentChat()`；`send-btn` 捕获拦截与 `message-input` Enter 的第一屏拦截（保留 Enter 发送与 Alt+Enter 退场后的普通发送行为——Alt+Enter 不再特判）；`syncInputHint()` 中第一屏提示简化或删除。
- 直答：`_directSendIntent`、`toggleSendOptionsMenu/closeSendOptionsMenu/consumeDirectSendIntent/startDirectSend/decorateDirectMessage`、`send-options` 事件绑定、Alt+Enter 分支、`wrapGlobals` 中 `renderMessageItem` 的 direct 装饰包装、`getDirectAnswerText` 中直答专属逻辑（若仅服务直答则删；否则改为普通回答文本提取）。
- 全自动可选判断：`getWorkspaceForChat(chat)` 改用 `Agent.effectiveWorkspaceId`；旧对话无显式 `workspaceId` 也视为有默认工作区，允许选全自动（主进程兼容兜底见 §3.3）。
- `syncWorkspaceUi()`：改为同步 chip/分组（或直接调用 `syncHeader`/`renderChatList`），不再有第一屏。

**顶栏 chip**：保留 `#agent-workspace-chip`；显示当前工作区名；点击打开现有 `#agent-workspace-modal`（调整为：列表高亮当前 effective 工作区；点击行=移动当前对话到该工作区；底部按钮：「添加工作区…」（添加并选中当前对话）、「选择文件夹并新建对话…」）；移除按钮仅非默认工作区显示，走统一移除流程。流式期间 chip 切换工作区禁用/提示。

**第一屏**：删除 `index.html` 的 `#agent-workspace-firstrun` 区块与 `agent.css` 对应样式（可保留样式类名不影响）；新对话因必有工作区，不再需要第一屏；旧对话打开即懒绑定默认工作区，也不阻塞发送。

### 4.6 直答 UI 退场

- `index.html`：删除 `#send-options-btn`、`#send-options-menu`、`#send-option-normal`、`#send-option-direct`。
- `events.js`：删除 `setupDirectAnswerEntry()` 定义与调用（861-921 行）、`messageInput` keydown 中 `e.altKey` 直答分支（181-185 行）；`sendMessage` 仅 `Enter`（非 Shift、非 composing）触发。
- `chat.js`：`sendMessage()` 去掉 `options.direct` / `AgentUi.consumeDirectSendIntent()`；去掉 `direct ? {direct:true} : Agent.buildRequestFields(...)` 三元，始终 `Agent.buildRequestFields`；删除 `renderMessageItem` 中 `fullMsgObj?.direct` 徽标分支（旧 `direct:true` 消息按普通消息渲染）；删除未选工作区的拦截（旧对话已懒绑定默认工作区；legacyComparison 拦截保留）。
- `requests.js`：删除 `finishChatRequest` 的 `isDirect` 分支（约 143-152 行）与 `data.direct` 相关处理；所有请求走 Agent 完成路径（`Agent.buildSummary` 等）。若旧直答消息 `agent` 摘要缺失，渲染走普通助手消息分支（已有）。
- `agent.js`/`agentUi.js`：`buildRequestFields` 不再含 `direct`；移除 direct 装饰。
- 旧数据：`message.direct === true` 的旧助手消息保留字段不删，渲染为普通文本；导出保留字段。

### 4.7 导出 / 导入 / 多选 / 搜索兼容

- **导出模式（`export.js` + 分组）**：
  - `enterExportMode()`：`state.isExportMode = true`；清空 `state.collapsedWorkspaces`（展开全部分组）并 `renderChatList()`，确保所有 `.chat-item-checkbox` 可见可点；`#sidebar-actions-default` / `#sidebar-actions-export` 切换逻辑保持；
  - `toggleSelectAll` / `updateSelectedCount`：仍查询 `.chat-item-checkbox`（现在分布在多个组，DOM 查询天然覆盖）；`confirmExport` 仍按 `.chat-item-checkbox:checked` 的 `data-id` 收集；导出顺序按 `state.chats` 顺序（`state.chats.filter` 不变）；
  - 折叠组在导出模式下强制展开（或 `exitExportMode` 不恢复原折叠状态，简单可预期）；导出结束后 `exitExportMode()` 重新渲染分组；
  - 分组不改变 checkbox 的 `data-id`、`.chat-item-checkbox` 类名，现有测试与导出逻辑兼容。
- **导入**：`importChats` 保持不变；`sanitizeImportedChat` 已剥离 `workspaceSkipped`、校验 `workspaceId`（不在注册表则删）；导入后无工作区的对话归默认组，下次打开懒绑定；`renderChatList()` 重绘分组；`switchChat` 首个导入对话。
- **单对话导出**：`exportSingleChat(chatId)` 不变。
- **搜索兼容**：当前版本**没有侧边栏对话搜索**（`ui.js` 中的搜索仅用于模型下拉）。为未来搜索预留：chat item 带 `data-chat-id` / `data-workspace-id`；`renderChatList(filterText)` 预留可选过滤参数（按标题/内容匹配，隐藏无命中的组并自动展开命中组）；`state.chatFilterText = ''` 预留。若产品要求在 v2.1 一并加侧边栏搜索，追加约 0.5–1 人日（输入框 + 过滤 + 空态），不阻塞本方案。
- **旧对比只读**：分组后仍按 `legacyComparison` 隐藏输入区；旧字段不动。

### 4.8 CSS / 可访问性 / 交互细节

- 新样式主要进 `src/assets/css/sidebar.css`（工作区组、组头、菜单、添加行），少量进 `agent.css`（chip/modal 调整、移除第一屏/直答菜单样式清理）。沿用 `variables.css` 主题变量，深/浅主题都要验证。
- 组头按钮键盘可达：`button` 原生；`toggle` 设 `aria-expanded` 与 `aria-controls`（body id）；组菜单 `role="menu"`/`menuitem`；Esc 关闭菜单/取消重命名。
- 侧栏宽度 220px（可拖拽调整）：组名 `title` 显示完整路径；重命名输入 `maxlength=40`；长路径在 chip/菜单中省略但 tooltip 完整。
- 渲染性能：分组重绘为 O(workspaces + chats)，百级对话无压力；折叠切换只改 `hidden` 不重绘。

---

## 5. 测试影响与验收

### 5.1 现有测试影响清单

> 原则：不改断言来掩盖回归；功能删除/语义变化逐条登记到 `docs/test-change-log-v2.1.md`（格式：`文件:用例 → 原断言 → 处置 → 替代`）。

| 测试资产 | 影响点 | 处置 |
|---|---|---|
| `test/electron/renderer-smoke.cjs`（60 项） | mock 无 `ensure-default-workspace`（可选调用，不崩）；`list-agent-workspaces` 返回 `[]`（合成默认组兜底）；`createNewChat()` 现在写 `workspaceId='ws-default'`；smoke 后续设 `chat.workspaceId='ws-smoke'` 且列表为空 → `effectiveWorkspaceId` 保留 `ws-smoke`，`sent[0].workspaceId==='ws-smoke'` 断言仍成立；不再有 `#new-chat-btn`、第一屏、直答菜单；`createNewChat` 在忙时仍被拦截 | 保留全部现有断言；新增 smoke 断言：无 `#new-chat-btn`、无 `#send-options-btn`、无 `#agent-workspace-firstrun`；默认组存在且置顶；分组渲染/折叠/组内 `+`；导出模式跨组多选；旧对比只读仍过 |
| `test/unit/renderer-regressions.test.js` | 直答请求用例（`sendMessage({direct:true})`）不再适用；`createNewChat`/`switchChat` 需 stub `Agent`/`renderChatList`；`Agent.buildRequestFields` 不再带 `noTools`/`direct`；导入/导出用例中 `workspaceSkipped` 仍剥离 | 直答用例改为「所有发送均为 Agent 形状，无 `direct`/`mode`」；补充分组函数/effectiveWorkspaceId/懒绑定单测；更新 VM stub 提供 `Agent` 辅助或直接加载 `agent.js`；保留 PB-A5 导入导出断言 |
| `test/unit/stream.test.js`、`stream-regressions.test.js` | `handleDirectAnswerRequest` 退场，相关用例（direct 凭据/单轮、以及借它测 `consumeResponse` 的 SSE/JSON/空闲超时/错误帧等约 15+ 条）失去入口 | `buildModelRequestConfig`/`stopStream` 用例保留；`consumeResponse`/`modelTransport` 回归测试改为直接调用 `modelTransport`（新建 `test/unit/model-transport.test.js` 或改造现有文件 require 目标），**覆盖不丢**；直答专属断言删除并登记 |
| `test/unit/ipc.test.js` | mock 的 `stream` 模块有 `handleDirectAnswerRequest`；`send-message-stream` 断言 direct 分流；`save-settings` 已更新 | 改为断言 `direct:true` 也被路由到 `handleAgentRequest`（或忽略）；移除 `handleDirectAnswerRequest` mock；新增 `ensure-default-workspace`、`rename-agent-workspace`、`remove-agent-workspace` 处理器测试（默认/占用/迁移/清权限） |
| `test/unit/agent-v2-acceptance.test.js` | A1 直答（静态/行为）、A3 第一屏/noTools（渲染层部分） | A1 用户可见直答与主进程直答路径删除（改为断言无 `direct` 路由/无直答入口）；A3 主进程 `noTools` 遗留单测保留，渲染层第一屏/skip 用例改为「新对话必有默认工作区、旧 `workspaceSkipped` 归默认并忽略」 |
| `test/unit/agent-v2-phase-b-acceptance.test.js` | 静态断言 `ipc.js` 含 `direct === true`/`handleDirectAnswerRequest`、`index.html` 含 `send-option-direct`、`chat.js`/`export.js` normalize | 更新为 v2.1 断言：`ipc.js` 无 `handleDirectAnswerRequest`/`direct === true` 分流；`index.html` 无直答/第一屏/全局新对话，含工作区分组容器；`chat.js` 无 `workspaceSkipped`/`direct` 分支；导入导出断言保留 |
| `test/unit/agent-phase-b-security.test.js` | `request-agent-permission-mode` 的 chat/workspace 校验、workspace 移除相关 | 新增用例：旧 chat 无 workspaceId + 请求默认工作区 → 允许（仅默认）；旧 chat 有 workspaceId 与请求不一致 → 仍 `workspace_mismatch`；移除工作区清 grant/token；默认工作区不可移除 |
| `test/electron/agent-loop.cjs`（main 48+3） | 大量 `createNewChat()` 后断言第一屏 `#agent-workspace-firstrun` / 点 skip / `workspaceSkipped` / `noTools`；直答场景（`v2-direct-ui`、`a1-direct-inject` 等）；`addAgentWorkspace` 返回列表现在默认工作区置顶；测试直接调 `setupIpcHandlers()` 且只隔离了 `userData`，默认目录会落到真实 Documents | 测试入口设置 `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR` 或 `app.setPath('documents', temp)`（必须在 `setupIpcHandlers`/`initStore` 前）；第一屏/skip 用例改为：新对话带 `ws-default`、旧 `workspaceSkipped` 对话归默认并发送 `workspaceId:'ws-default'`、不再有 `noTools`；直答用例删除/改为「`direct:true` 被忽略、按 Agent 执行」；工作区列表断言包含默认工作区；新增移除工作区迁移对话 E2E |
| `test/electron/agent-only.cjs`（14 项） | 明确检查 `sendOptions` 存在与直答流程、第一屏 skip、legacy 对话选工作区；默认工作区加入影响列表断言 | 删除直答/第一屏检查；新增侧边栏分组、组内新对话、Ctrl+N、添加/重命名/移除工作区、移除后对话归默认、默认工作区不可移除；测试同样设置默认目录隔离 |
| `test/electron/long-text-stress.cjs`、`agent-stress.cjs` | `createNewChat()` 后直接发消息；现在请求带 `workspaceId:'ws-default'`，测试需默认工作区可用且不写真实文档 | 入口设置默认目录 env / `app.setPath('documents', temp)`；其余断言（流式、5M 字符、取消、超时、usage）不变；若请求体断言需允许 `workspaceId` 字段（已由 Agent 路径产生，原本就有） |
| `test/unit/store.test.js`、`agent-tools.test.js` 等 | `agentWorkspaces` 默认仍 `[]`（ensure 不在 initStore 内自动调用，除非显式调用）；工具测试不涉及默认工作区 | 基本不变；新增 `test/unit/agent-workspaces.test.js` 覆盖 ensure/路径/rename/remove |
| `AGENTS.md` / `README.md` / `docs/test-change-log-v2.md` | 数字与架构描述 | 更新为 v2.1；新增 `docs/test-change-log-v2.1.md`；README 说明新侧边栏、默认工作区、直答下线 |

### 5.2 新增验收点（编号供测试工程师引用）

**默认工作区与后端**
- `V21-WS-1`：全新 profile 启动后 `agentWorkspaces` 含且仅含一个 `ws-default`，目录存在；再次启动不重复、`created:false`；`list-agent-workspaces` 默认置顶。
- `V21-WS-2`：`documents` 路径创建失败 → 回退 `userData/workspace`；两者均失败 → `ensureDefaultWorkspace` 返回 `ok:false` 且应用仍启动；打包版忽略 `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR`（单测 mock `app.isPackaged=true`）。
- `V21-WS-3`：默认工作区移除返回 `default_workspace`；运行中工作区移除返回 `in_use`；不存在返回 `not_found`。
- `V21-WS-4`：移除有 N 个对话的工作区：store 中这些对话 `workspaceId` 变为 `ws-default`、`workspaceSkipped`/`permissionMode` 移除；`movedChatIds` 正确；磁盘目录与文件仍存在；`permissionState` grant 与待用 token 被清理；返回 `workspaces` 不再含该 id。
- `V21-WS-5`：`rename-agent-workspace` 合法名更新；空/全空白/超 40 字符/控制字符返回 `invalid_name`；不存在返回 `not_found`；路径不变。
- `V21-WS-6`：`add-agent-workspace` 仍只经原生对话框；传入伪造路径字段被忽略；选到默认目录返回已有 `ws-default`（不重复）。
- `V21-WS-7`：`ensure-default-workspace` 忽略任何路径入参；旧默认目录被删时 ensure 重建并修复记录；已有有效 `ws-default` 自定义路径不被覆盖。
- `V21-WS-8`：续跑工作区不一致：旧 run 属于 W1、对话已移到默认 W2，继续执行不重跑旧只读工具，发 `continuation_workspace_changed` notice，未完成调用以 `not_executed`/`interrupted_result_unknown` 回填。
- `V21-WS-9`：`request-agent-permission-mode`：旧 chat 无 workspaceId + 默认工作区 → 允许并绑定 `(chatId, ws-default)`；旧 chat 有 workspaceId 与请求不同 → `workspace_mismatch`；移除工作区后旧 grant 不再生效。

**渲染层与 UI**
- `V21-UI-1`：DOM 无 `#new-chat-btn`、无 `#agent-workspace-firstrun`、无 `#send-options-btn`/`#send-option-direct`；`#chat-list` 含默认组（`data-workspace-id="ws-default"`）且排第一；组头有 toggle、名称、`+`、more；默认组无移除项。
- `V21-UI-2`：点击某组 `+` 创建新对话：`chat.workspaceId === 该组 id`、该组展开且新对话置顶激活；空组仍显示并可新建。
- `V21-UI-3`：折叠/展开组：body `hidden` 与 `aria-expanded` 同步；切换对话到折叠组时自动展开；激活组始终展开；折叠状态仅在当前会话内保持。
- `V21-UI-4`：Ctrl+N：当前对话在工作区 W → 新对话在 W；当前对话为只读旧对比/无对话 → 默认工作区；流式或弹窗打开时不触发；阻止浏览器默认行为。
- `V21-UI-5`：旧对话（无 workspaceId、`workspaceSkipped:true`、失效 workspaceId）显示在默认组；打开后懒绑定 `workspaceId='ws-default'` 且删除 `workspaceSkipped`；发送请求带 `workspaceId:'ws-default'`、无 `noTools`、无 `direct`；权限档默认 `standard`。
- `V21-UI-6`：顶栏 chip 显示当前 effective 工作区；通过 chip 切换工作区：对话移组、chip 更新、全自动/权限档重置 `standard` 且主进程 grant 清除、`saveChats` 后持久化；流式期间禁止；旧对比禁用。
- `V21-UI-7`：侧边栏「添加工作区…」：取消无变化；确认后新组出现并展开，当前对话不变；chip「添加工作区…」添加并移动当前对话；「选择文件夹并新建对话…」添加并创建新对话；重复选择同一目录不新增组。
- `V21-UI-8`：重命名：合法名生效并持久化；非法名不提交并提示；Esc 取消；默认组重命名后仍置顶且保留「默认」徽标。
- `V21-UI-9`：移除工作区：默认组无入口；有对话时确认框显示数量与「不删磁盘文件」；确认后组消失、对话出现在默认组且保持激活/可继续、权限档为 standard；取消则无变化；运行中工作区提示 `in_use`。
- `V21-UI-10`：导出模式：进入时所有组展开；全选跨组选中所有对话；确定导出包含各组选中项；退出恢复分组；折叠状态不影响全选（因展开/查询一致）。
- `V21-UI-11`：直答退场：Alt+Enter 不再发 `direct:true`（按 Enter 规则或忽略）；所有发送请求均为 Agent 字段（`workspaceId`/`permissionMode`/`agentRunRefs` 等），无 `direct`/`mode`/`noTools`；旧 `direct:true` 消息按普通助手文本渲染，无直答徽标。
- `V21-UI-12`：旧对比 `legacyComparison` 对话出现在其组中、只读、chip 禁用、输入区隐藏，不因分组被误改。
- `V21-UI-13`：多对话/多工作区下 `renderChatList` 幂等，激活项正确，导入后对话归组正确。

### 5.3 测试环境隔离（重要）

- 所有 Electron 测试（`renderer-smoke`、`agent-loop`、`agent-only`、`long-text-stress`、`agent-stress`）必须在创建窗口/`setupIpcHandlers()` 前设置 `process.env.CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR = path.join(tmpBase, 'default-workspace')`，或 `app.setPath('documents', path.join(tmpBase, 'Documents'))`；否则默认工作区会创建到真实用户文档目录。
- Jest 单测：`electron` mock 提供 `app.getPath`（现有 agent 验收测试已提供）；`ipc.test.js` 的 app mock 缺 `getPath` 时 `ensureDefaultWorkspace` 应安全返回失败，不抛错；`workspaces` 单测用临时目录。
- 断言基线：测试改动登记到 `docs/test-change-log-v2.1.md`；不允许用 skip/删除文件让测试变绿而不登记。

### 5.4 验收命令

```bash
npm test                      # Jest 全量（预期 26+ 套件，数量按实际更新）
npm run test:electron         # renderer-smoke
npm run test:agent            # agent-loop（main + crash/verify）
npm run test:stress           # long-text-stress + agent-stress
electron test/electron/agent-only.cjs   # 或新增 npm run test:agent-only 脚本
```

- 另建议把 `test:agent-only` 加入 `package.json` scripts（`electron test/electron/agent-only.cjs`，`pretest:agent-only: npm run build:assets`），便于 CI/验收统一执行。
- 阶段检查点（每阶段结束跑上述命令 + 手工冒烟：新建默认组对话、组内新对话、添加/切换/重命名/移除工作区、导出多选、旧对话继续、旧对比只读）。

---

## 6. 工作量估算与实施顺序

### 6.1 工作包（人日，单人净开发；含单测不含 E2E 重写）

| 编号 | 工作包 | 内容 | 人日 | 依赖 |
|---|---|---|---:|---|
| P0 | 契约冻结 | 本文 §2–§4 接口/错误码/DOM ID/分组规则定稿；测试环境默认目录注入约定 | 0.5 | — |
| B1 | 主进程：默认工作区 + 工作区管理 | `workspaces.js`（常量、默认路径、ensure、list 排序、rename、remove 迁移/校验）；`main.js` 启动；`ipc.js`（ensure/rename/remove 扩展/open 可选）；`preload.js`；`ipc.js` 权限兜底与 token 清理 | 1.5–2.5 | P0 |
| B2 | 主进程：直答退场 + 续跑防护 | `ipc.js` 路由；`stream.js` 删 `handleDirectAnswerRequest`；`loop.js` 续跑工作区不一致防护 | 0.5–0.75 | P0 |
| F1 | 渲染层：工作区数据层 + 侧边栏分组 | `state.js`；`agent.js`（effective/getSidebar/ensure/refresh/addOnly/createInNew/rename/remove/select/buildRequestFields）；`chat.js`（normalize/createNewChat/switchChat/renderChatList/sendMessage/renderMessageItem）；`init.js`；`events.js`（分组/菜单/Ctrl+N/移除直答绑定）；`export.js`（导出模式展开） | 2.5–3.5 | P0（与 B1 并行，依赖接口约定） |
| F2 | 渲染层：第一屏/直答 UI 清理 + chip/modal | `agentUi.js`（删第一屏/直答；chip/modal 调整；全自动工作区判断）；`requests.js`（直答完成分支）；`index.html`/CSS 配合 | 1–1.5 | F1 |
| U1 | UI 结构 + 样式 | `index.html` 侧边栏分组 DOM/模板、重命名/移除确认 modal、移除直答/第一屏元素；`sidebar.css`/`agent.css` 分组/菜单/chip/主题 | 1.5–2.5 | P0（与 B1/F1 并行） |
| T1 | 测试改造与新增 | `renderer-smoke`、`renderer-regressions`、`stream*`、`ipc.test`、`agent-v2-*`、`agent-loop.cjs`、`agent-only.cjs`、`long-text-stress`、`agent-stress`；新增 `agent-workspaces.test.js`、E2E 分组/移除/Ctrl+N；台账 | 2–3 | B1,B2,F1,F2,U1（可分阶段并行开始） |
| D1 | 文档/发布 | `AGENTS.md`、`README.md`、`docs/test-change-log-v2.1.md`、`release-notes-agent-v2.1.0.md`（如需） | 0.5 | T1 |
| | **合计** | | **10–14.75** | 2 人并行约 5–8 工作日 |

（不含可选的「侧边栏对话搜索」0.5–1 人日、「打开文件夹」0.2 人日；若加则总计约 10.5–16 人日。）

### 6.2 并行方式与文件归属

**先冻结契约（P0，0.5 天）**：IPC 名/入参/返回/错误码（§3.3）、工作区记录与默认 id、`effectiveWorkspaceId` 规则、DOM 结构/ID/class/data 属性（§4.1）、默认目录测试注入变量。契约冻结后三线并行：

| 角色 | 文件 | 说明 |
|---|---|---|
| 后端（主进程） | `src/js/main/agent/workspaces.js`、`src/js/main/ipc.js`、`preload.js`、`main.js`、`src/js/main/stream.js`、`src/js/main/agent/loop.js`（仅续跑防护） | B1/B2；不改渲染层；提供 mock 示例给测试 |
| 客户端开发（渲染层逻辑） | `src/js/state.js`、`src/js/agent.js`、`src/js/chat.js`、`src/js/init.js`、`src/js/events.js`、`src/js/export.js`、`src/js/agentUi.js`、`src/js/requests.js` | F1/F2；依赖 B1 的 IPC 形状，但可用假数据/旧 mock 先写分组与 UI 逻辑 |
| UI 工程师 | `index.html`、`src/assets/css/sidebar.css`、`src/assets/css/agent.css` | U1；只改结构与样式，不改 JS；ID/class 按契约；可先于 JS 完成静态页面，与 F1 通过 DOM 契约对接 |
| 测试工程师 | `test/unit/*.test.js`、`test/electron/*.cjs`、`docs/test-change-log-v2.1.md` | T1；按 §5 清单先行改写/新增失败用例（TDD），与实现并行；负责测试环境默认目录隔离 |
| 架构师/文档 | 本文件、`AGENTS.md`、`README.md` | 评审契约、风险跟踪、最终文档同步 |

**冲突规避**：`index.html`/CSS 归 UI；`agentUi.js` 归渲染层开发（UI 提供 DOM 与 CSS，不直接改 `agentUi.js`）；`ipc.js`/`preload.js`/`main.js` 归后端；`events.js` 归渲染层开发；测试文件归测试工程师；同一文件不双人并行编辑，接口变更先改本文件再通知。

### 6.3 里程碑与实施顺序

```
M0 契约冻结（0.5d）
  ├─ B1/B2 主进程（后端） ──┐
  ├─ U1 侧边栏/样式/静态 DOM（UI）─┤
  └─ F1 渲染层分组/数据层（客户端开发）─┤（先基于契约/假数据；B1 合入后联调）
        ↓
M1 主进程 + 侧边栏分组可运行（新建默认组对话、组内 +、折叠、Ctrl+N、旧对话归默认、直答入口移除）
  验收：npm test（workspaces/ipc 单测）+ test:agent（核心路径）+ 手工冒烟
  阶段末 git 提交并推送 origin/master（按团队约定，可多次小提交）
        ↓
M2 工作区管理闭环（添加/重命名/移除+对话迁移+权限清理+chip 切换+确认/重命名 UI+导出模式跨组）
  验收：npm run test:agent（含移除迁移/权限/全自动兜底）、test:electron、agent-only 相关新增
  阶段末 git 提交并推送
        ↓
M3 直答/第一屏彻底退场 + 旧数据兼容 + 全量测试改造（smoke/regressions/stream 迁移/agent-loop/agent-only/stress）
  验收：npm test、test:electron、test:agent、test:stress、agent-only 全绿；测试变更台账完成
  阶段末 git 提交并推送
        ↓
M4 文档/发布收口（AGENTS/README/release notes/版本号/验收清单）
  验收：全量命令 + 手工清单（浅/深主题、220px 侧栏、长路径、旧对话/旧对比/导入导出）
```

**每阶段检查点（DoD）**：

- M0：契约无歧义（IPC 表、DOM 表、绑定规则、测试注入变量）；评审通过。
- M1：全新 profile 出现默认组并可新建对话；组内 `+`、折叠、Ctrl+N、旧对话归默认可用；无直答入口；`npm test` + `test:agent` 核心场景通过。
- M2：添加/重命名/移除/切换工作区闭环；默认不可移除、运行中拒绝、移除迁移对话并清权限、不删磁盘；导出多选跨组；`test:agent` + `test:electron` 通过。
- M3：所有旧测试按台账处置，无未登记 skip/删除；`npm test`、`test:electron`、`test:agent`、`test:stress`、`agent-only` 全绿；旧 v1.2.5/v1.3.0/v2 数据可打开、继续、导出导入。
- M4：文档与版本号一致；发布说明列出移除项（直答/仅对话/全局新对话按钮）与数据兼容说明；按团队约定提交推送。

---

## 7. 风险与未决问题

### 7.1 风险与缓解

| 风险 | 说明 | 缓解 |
|---|---|---|
| 移除直答后快问快答成本/延迟上升 | 每条消息带 7 个工具 schema + Agent 提示 + AGENTS.md，简单问题可能多一轮或更多 token | 用户明确要求全面 Agent 化，接受该取舍；Agent 无工具调用时仍单步结束；模型不支持 tools 走既有降级；在发布说明说明变化 |
| 旧「仅对话」对话行为变化 | 原本承诺「不用工具」，v2.1 归默认工作区后可读写默认目录 | 默认工作区为应用专用子目录，范围可控；懒绑定并提示一次；发布说明告知；旧 `workspaceSkipped` 字段不删 |
| 默认目录在 Documents 的可用性 | OneDrive 同步/只读/重定向/权限导致创建失败 | 自动回退 `userData/workspace`；失败不阻塞启动；UI 显示工作区不可用；提供「打开文件夹」便于用户定位 |
| 测试污染真实 Documents | E2E 调 `ensureDefaultWorkspace` 会创建目录 | §5.3 强制测试环境设置 `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR` 或 `app.setPath('documents', temp)`；打包版忽略该环境变量 |
| 移除工作区迁移对话的意外 | 用户可能没意识到对话被移到默认工作区 | 确认框显示数量与目标路径、明示不删磁盘文件；主进程原子更新 store；渲染层不重复保存；权限档重置并提示 |
| 对话在工作区之间移动导致续跑错位 | 旧 run 未完成只读工具可能在新工作区重跑 | `loop.js` 续跑工作区不一致防护（§3.9）；切换/移除时重置权限档；`run` 历史保留旧工作区快照 |
| 主进程与渲染层 chats 状态竞争 | 移除工作区时主进程直接改 store chats，渲染层若随后 `saveChats` 可能覆盖 | 移除流程渲染层只镜像 `movedChatIds` 不调用 `saveChats`；移除前确认无并发写入（`isChatBusy` 阻断）；其他修改均即时 `saveChats` |
| 侧边栏 220px 拥挤/菜单被裁剪 | 组头信息多、滚动容器裁剪绝对定位菜单 | 契约固定紧凑布局；菜单 `position: fixed`；名称省略 + tooltip；实现后浅/深主题与窄宽截图检查 |
| 测试重写掩盖回归 | 删/改用例多（直答、第一屏、stream 入口） | `test-change-log-v2.1.md` 逐条登记；`consumeResponse`/SSE/JSON 测试迁到 `modelTransport` 保留覆盖；保留原断言语义 |
| `AGENTS.md` 与基线数字不一致（288/24 vs 305/26） | 文档失真 | M4 统一按实际测试输出更新 `AGENTS.md`/`README.md`；发布说明注明 |
| 回滚兼容 | v2.1 对话带 `workspaceId:'ws-default'`，回滚到 v2 Phase B 时旧版未注册该 id | 旧版在列表非空且找不到 id 时发 `null`（按无工作区处理，不越权）；回滚后旧版仍可读；建议保留默认目录数据不删 |

### 7.2 未决问题（需产品/用户确认；附推荐）

1. **默认目录位置**：推荐 `文档/chat-in-one/workspace`（回退 `userData/workspace`）；是否接受？若更看重隐藏/隔离，可改为 `userData/workspace` 为唯一默认（实现只需改 `resolveDefaultWorkspacePath` 首选顺序）。
2. **默认工作区是否允许重命名/移动路径**：推荐允许重命名（身份按 id），路径固定不可改；如需「更改默认位置」，建议作为后续版本的原生对话框流程（需清默认工作区对话的权限档，v2.1 不做）。
3. **默认工作区是否可移除**：推荐不可移除（避免新对话无家可归）；若产品希望可移除，则移除后需重新自动创建，容易困惑。
4. **移除工作区时被引用对话的处置**：推荐迁入默认工作区并确认；备选是禁止移除直到用户手动清空/移动对话（更繁琐）。
5. **「添加工作区」是否自动新建对话**：推荐侧边栏「添加工作区…」只加分组，`+` 新建对话；chip 菜单提供「选择文件夹并新建对话…」一次完成；如果产品希望添加即自动新建，改动仅在 `Agent.addWorkspaceOnly`（0.1 人日）。
6. **Ctrl+N 目标**：推荐当前对话所在工作区（无则默认）；备选永远默认工作区（更贴近「新对话在默认目录下」的字面，但多工作区下不便）。可两者兼顾：Ctrl+N 当前工作区，Ctrl+Shift+N 默认工作区（可选，0.1 人日）。
7. **旧 `direct:true` 消息是否清理**：推荐保留字段、按普通消息渲染；不重写数据。
8. **是否在本期加侧边栏对话搜索**：现状无此功能；推荐预留钩子，若需要可追加 0.5–1 人日，不阻塞 MVP。
9. **可选「打开文件夹」IPC**：推荐加上（0.2 人日），便于用户找到默认工作区/产物；若安全评审要求最小面可去掉（不影响主流程）。
10. **`noTools` 主进程遗留代码**：推荐保留一版并标注 deprecated，下个版本清理；若要求彻底删除，需同步删 loop.js 相关分支与 PB-A6 等单测（+0.5 人日）。

---

## 附录 A：关键接口示例

### A.1 `ensure-default-workspace`

```jsonc
// 响应
{
  "ok": true,
  "workspace": { "id": "ws-default", "name": "默认工作区", "path": "C:\\Users\\me\\Documents\\chat-in-one\\workspace", "addedAt": 1765000000000 },
  "workspaces": [ /* 默认置顶 */ ],
  "created": true,
  "repaired": false
}
```

### A.2 `rename-agent-workspace`

```jsonc
// 请求
{ "id": "ws-1a2b3c4d5e6f", "name": "项目 A" }
// 成功
{ "ok": true, "workspace": { "id": "ws-1a2b3c4d5e6f", "name": "项目 A", "path": "...", "addedAt": 0 }, "workspaces": [] }
// 失败
{ "ok": false, "code": "invalid_name", "error": "工作区名称需为 1–40 个字符，且不能包含控制字符" }
```

### A.3 `remove-agent-workspace`

```jsonc
// 请求
{ "id": "ws-1a2b3c4d5e6f" }
// 成功（2 个对话被移入默认工作区）
{ "ok": true, "workspaces": [ /* 默认置顶，不含被移除项 */ ], "movedChatIds": ["c1", "c2"], "movedCount": 2 }
// 失败
{ "ok": false, "code": "default_workspace", "error": "默认工作区不能移除" }
{ "ok": false, "code": "in_use", "error": "该工作区正在被运行中的任务使用，暂时无法移除" }
{ "ok": false, "code": "not_found", "error": "工作区不存在" }
```

### A.4 `send-message-stream`（v2.1 请求形状）

```jsonc
{
  "requestId": "...", "chatId": "...", "providerId": "...", "modelName": "...",
  "systemPrompt": "...", "messages": [ /* 同 v2 */ ],
  "enableThinking": true, "temperature": 0.5, "top_p": 0.9,
  "workspaceId": "ws-default",          // 必为 effectiveWorkspaceId（新对话必有；旧对话懒绑定）
  "permissionMode": "standard",
  "agent": { "maxSteps": 20 },          // 可选
  "modelCapabilities": { "tools": true, "reasoning": false, "vision": false },
  "contextWindowTokens": 131072,        // 可选
  "mcpServerIds": [],                   // 可选
  "agentRunRefs": []                    // 可选
  // 不再出现：direct、mode、noTools、workspaceSkipped、isComparisonStream
}
```

## 附录 B：错误码与文案约定

| 来源 | code | 含义 / 文案 |
|---|---|---|
| `ensureDefaultWorkspace` | `default_workspace_unavailable` | 默认工作区目录无法创建/访问（内部错误信息），启动不阻塞 |
| `removeWorkspace` / IPC | `default_workspace` | 默认工作区不能移除 |
| `removeWorkspace` | `in_use` | 该工作区正在被运行中的任务使用，暂时无法移除 |
| `removeWorkspace` / `renameWorkspace` | `not_found` | 工作区不存在 |
| `renameWorkspace` | `invalid_name` | 工作区名称需为 1–40 个字符，且不能包含控制字符 |
| `add-agent-workspace` | `canceled` | 用户取消目录选择（静默） |
| `request-agent-permission-mode` | `workspace_unavailable` / `workspace_mismatch` | 保持 v2 Phase B 语义 |
| 渲染层 | — | 旧对话归入默认工作区提示：「原工作区已失效，将使用默认工作区」；移除确认：「移除工作区「X」？其下 N 个对话将移入默认工作区（路径）。不会删除磁盘上的文件夹或文件。」 |
