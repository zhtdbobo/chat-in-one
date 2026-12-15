# chat-in-one v2.1「工作区化侧边栏」安全评审

- 评审日期：2026-12-16
- 评审对象：v2.1 工作区化侧边栏（#W45，未提交工作区）；依据 `docs/agent-v2.1-workspace-sidebar-arch.md` §2.5、§3.10，`docs/reviews/security-review-v2-phase-b.md` 与 Phase B 安全修复
- 代码基线：v2.0.0（9c6d095）+ v2.1 工作区改动（未提交）
- 范围：新增工作区 IPC、默认工作区 bootstrap、三档权限与工作区切换、直答退场、`continuation_workspace_changed`、侧边栏渲染 XSS、Phase B 控制回归
- 只读评审，未修改 `src/`

## 结论

**可发布（Go）——无阻断项**。**应修 3 项、建议 4 项**：没有发现新的未授权执行路径（渲染层仍不能自报工作区路径，权限档仍由主进程 `permissionState` 权威判定并绑定 `(chatId, workspaceId)`，直答与 legacy `noTools` 无残留入口，路径/SSRF/审批/设置白名单未见削弱）。

应修项集中在两处边界条件（chats 为空时 `request-agent-permission-mode` 的 chat/workspace 校验被跳过；续跑防护对「旧 run 无 workspaceId」及「同 id 换 path」的漏判）和一处实现偏离方案（remove 不迁默认工作区、两 key 非原子）。建议在发布前修复应修 1/2。

## 审查点结论速览

| # | 审查点 | 结论 |
|---|---|---|
| 1 | 新增工作区 IPC（ensure/rename/remove/open） | 全部 `handleTrusted` + `isTrustedIpcSender`；无渲染层路径入参；默认工作区只拒 remove 允许 rename（符合 §2.2）；rename 校验 1–40/控制字符；open 只认注册 id；remove 先 `isWorkspaceActive`。**应修**：remove 未按 §3.6 迁默认工作区、两键写入非原子（V21-A3） |
| 2 | 默认工作区 bootstrap | 路径由主进程计算，env 注入仅非打包生效；documents→userData 回退；失败不抛；README/AGENTS 无本机路径。**建议**：默认路径不查 reparse point；repair 换 path 未纳入权限绑定（V21-S1） |
| 3 | 权限档 × 工作区 | `getEffectiveAuthoritativeState(chatId, workspaceId)`、切换/移除/切对话清 grant 与 token、全局 `agentPermissionMode` 回退已删除。**应修**：`request-agent-permission-mode` 在 `chats.length===0` 时跳过 chat 存在与 workspace 匹配校验（V21-A1） |
| 4 | 直答退场 | `handleDirectAnswerRequest` 与 `direct===true` 分流已从 `ipc.js`/`stream.js` 删除；`stream.js` 仅剩 stop/配置导出；旧 `message.direct` 无专用渲染分支（按普通消息）；无残留可调入口 |
| 5 | `continuation_workspace_changed` | 新增 `workspaceChanged` 跳过 `getUnfinishedCalls` 重跑并 notice；**漏判**：旧 run `header.workspace` 为空时不算 changed、只比 id 不比 path（V21-A2） |
| 6 | 新侧边栏 XSS | name/pathPath 经 `escapeHtml`，modal 用 `textContent`；`data-*` 走 dataset/escapeHtml；localStorage 解析有 try/catch 与字符串过滤。未见可注入点 |
| 7 | Phase B 回归 | settings 白名单、导入清洗、审批幂等、SSRF、路径包含、`save-chats` 剥离 permissionMode 未受影响（逐项已核，见 §四） |

---

## 一、应修

### V21-A1 `request-agent-permission-mode` 在 `chats` 为空时整段跳过 chat 存在与 workspace 匹配校验

- **证据**：`src/js/main/ipc.js:462-479`：
  ```
  const chats = Array.isArray(store.get('chats')) ? store.get('chats') : [];
  let chat = null;
  if (chats.length > 0) {
      chat = chats.find(...);
      if (!chat) return chat_not_found;
      const chatWorkspaceId = ...;
      const matches = chatWorkspaceId ? chatWorkspaceId === workspaceId
                                       : workspaceId === DEFAULT_WORKSPACE_ID;
      if (!matches) return workspace_mismatch;
  }
  ```
  `if (chats.length > 0)` 把「chat 存在 + chat.workspaceId 与确认工作区一致」的全部校验包进去；`chats` 为空（新装尚未保存、用户删光对话，或被 `window.api.saveChats([])` 清空）时不做任何校验。
- **复现/攻击路径**：
  1. 被注入的渲染层先 `window.api.saveChats([])`（`save-chats` 对空数组合法，会把 store chats 清空并删 runs；也可在空 profile 上直接走到）；
  2. `requestPermissionMode({chatId:'任意字符串(可伪造为“我的项目笔记”)', workspaceId:'任意已注册工作区'})` → 因 `chats.length===0` 跳过 `chat_not_found`/`workspace_mismatch`，直接弹原生确认框（detail 的「对话」行取 `chat?.title || chatId`，内容即调用者给的字符串）；
  3. 用户点「确认开启」→ 拿到绑定 `(chatId, workspaceId)` 的 token → `setPermissionModeAuthoritative({mode:'full-auto', chatId, confirmationToken})` → 写入 grant；
  4. `sendMessageStream({chatId: 该字符串, workspaceId, permissionMode:'full-auto'})` → `handleAgentRequest` 不校验 chat 在 store 中存在（只查 `activeChatControllers`）→ 以 full-auto 运行（loop 的 `getEffectiveAuthoritativeState(chatId, workspace.id)` 命中）。
  这是对 Phase B PB-B1 修复的回归：原先「chat 必须存在于 store 且其 workspaceId === 确认工作区」的校验可被 `chats.length===0` 完全绕过；并且 v2.1 的「旧对话无 workspaceId 的兜底」还让 **任何** 无 workspaceId 的 chat（含移除工作区后被删掉 workspaceId 的对话）都可以直接拿到 `ws-default` 的授权，而不是只限真正懒绑定到默认的旧对话。
- **修复建议**：
  1. 去掉 `if (chats.length > 0)`：始终 `const chat = chats.find(...); if (!chat) return {ok:false, code:'chat_not_found'}`（空数组 = 找不到 → 拒绝，不能当作「无法判断所以放行」）。
  2. `chatWorkspaceId` 缺失时的默认工作区兜底，先让渲染层完成懒绑定（把 `chat.workspaceId='ws-default'` 落 store）再走严格相等；或只在 `chat` 确实存在且 `chat.workspaceId === undefined`（从未绑定的旧数据）时允许 `ws-default`，不要把移除工作区后产生的无 workspaceId 对话也算进来（`removeWorkspace` 应真的改绑 `ws-default`，见 V21-A3）。
  3. 加测试：`chats=[]` 时 `request-agent-permission-mode` → `chat_not_found`（不得 mint token）；`chat.workspaceId` 缺失且 workspaceId≠ws-default → `workspace_mismatch`；移除工作区后的对话不能凭兜底获 grant。

### V21-A2 `continuation_workspace_changed` 对「旧 run 无 workspace」与「同 id 换 path」会漏判，仍会重跑旧只读工具

- **证据**：`src/js/main/agent/loop.js:366` `continuedRunWorkspaceId = info.header.workspace?.id || null;`；`loop.js:568` `const workspaceChanged = !!(continuedRunWorkspaceId && (!workspace || workspace.id !== continuedRunWorkspaceId));`；`loop.js:571` `const unfinished = (noTools || workspaceChanged) ? [] : runStore.getUnfinishedCalls(continueFromRunId);`
  两个缺口：
  1. 旧 run 的 `header.workspace` 为 `null`（v1/v2.0 时期无工作区运行的 run）→ `continuedRunWorkspaceId` 为 null → `workspaceChanged` 恒 false → `getUnfinishedCalls` 照常重跑；用户 v2.1 把该旧对话绑到 `ws-default`（或任何工作区）后点「继续执行」→ 旧 run 未完成的 `read_file`/`grep`/`fetch_url` 会在新工作区里按旧的相对路径重跑。
  2. 只比 `workspace.id`，不比 `path`：`ensureDefaultWorkspace` 的 repair 分支会保留 `ws-default` 的 id 但替换 `header.workspace.path`（`workspaces.js:188-194` 改 path）→ 旧 run 记录的是旧路径，当前同 id 新路径 → 判定 unchanged → 仍在**新目录**重跑旧相对路径工具。`header.workspace` 本是含 `{id,name,path}` 的完整快照（`loop.js:401-404`）。
- **攻击/复现**：某旧 run 中断时留下未完成的 `read_file{path:'config.json'}`（或 `fetch_url`）；用户把该对话換到另一工作区/默认修 path 后点「继续执行」→ 该只读工具在新目录执行，结果进 transcript 回给模型（可读取本工作区新目录中的文件/外发），违背 §3.9「旧 run 工作区与当前不一致不重跑」的初衷。
- **修复建议**：
  - 判定改为「旧 run 的 workspace 快照与当前 workspace 必须完全一致（id + path，Windows 大小写不敏感），否则 changed」；旧 run 无 workspace 而当前有 workspace → 也算 changed（`const same = !!continuedRun && !!workspace && continuedRun.id===workspace.id && samePath(continuedRun.path, workspace.path); const workspaceChanged = !!continueFromRunId && !same;`）。
  - 同一次 `workspaceChanged` 也发 `continuation_workspace_changed` notice（现只在 `continuedRunWorkspaceId` 非空时进）。
  - 测试：header.workspace=null + 当前 ws-default → 不重跑；同 id 且 path 不同 → 不重跑 + notice。

### V21-A3 `removeWorkspace` 未按方案迁入默认工作区（改 delete workspaceId），且 `agentWorkspaces` / `chats` 两次 `store.set` 非原子

- **证据**：`src/js/main/agent/workspaces.js:91-116`：`delete chat.workspaceId`（107）、`delete chat.workspaceSkipped`、`delete chat.permissionMode`，无设定 `DEFAULT_WORKSPACE_ID`；`workspaces.js:98` 先 `store.set('agentWorkspaces', next)`，`workspaces.js:113` 再 `store.set('chats', chats)`。
  - 与 `docs/agent-v2.1-workspace-sidebar-arch.md §3.6`「改为 workspaceId: DEFAULT_WORKSPACE_ID」及 §2.3「归入默认组」不符：实现后对话落进单独的「未选择工作区」组（`chat.js:386` 专门渲染），必须 user 点「使用默认工作区」（`agent.js:490-494`）才能继续，`sendMessage` 会直接 `return`（`chat.js:962-965`）。不是越权，但 **范围切换/权限重置** 语义不一致（且这些对话因 `workspaceId=''` 可命中 V21-A1 的 ws-default 兜底）。
  - 非原子：`store.set('agentWorkspaces', ...)` 成功、随后 `store.set('chats', ...)` 抛错时，工作区已消失但 chats 仍引用该 id；handler 的 `permissionState.clearPermissionState(movedChatIds)` 也执行不到（`ipc.js:385-392`）。此时 `resolveWorkspace(id)` 失败 → loop workspace=null → 工具不可用（fail-closed），不越权，但会留下不一致状态且 grant 留在内存（绑定 oldId，`getEffectiveAuthoritativeState` 的 mismatch 会降 standard）。
  - 反而的竞态：renderer 先 `state.chats` 旧值期间被其他 `saveChats` 写回旧 `workspaceId` → main 重新得到指向已删 id 的 chat → `resolveWorkspace` 仍失败，同 fail-closed（非越权）。
- **修复建议**：
  - 把 `moved` 对话设置为 `workspaceId: DEFAULT_WORKSPACE_ID` 并清 `workspaceSkipped`/`permissionMode`（按方案）；或明确产品改主意了就同步改 arch/doc 文案（现 `agent.js:622` 文案说「移到未选择工作区」与 arch 相反）。
  - 先计算 `nextWorkspaces` 与 `nextChats` 两个完整值，用一次 `store.store = {...}` 或 `store.set({agentWorkspaces:next, chats:nextChats})`（electron-store 支持对象写入）/单次落盘后，再做 permissionState/token 清理；失败要回滚并返回错误。`movedChatIds` 只有确实改动时才返回。
  - 加测试：移除后 store 中 chat.workspaceId === ws-default（按方案）；模拟第二次 set 抛错 → 两者都不变（或可重试幂等）；移除后 `request-agent-permission-mode` 兜底不给白送 grant。

---

## 二、建议

### V21-S1 默认工作区路径的可信度/绑定：不检查 reparse point，权限绑定不含 path 快照

- **证据**：`workspaces.js:138-169` `resolveDefaultWorkspacePath` 直接 `mkdirSync(p,{recursive:true})` + `realpathSync.native(p)`，若 `Documents/chat-in-one/workspace` 已是 junction/symlink 会以目标为 ws-default path（本机同用户可造）；`permissionState.getEffectiveAuthoritativeState(chatId, workspaceId)` 只比 `workspaceId`，不比 path（`permissionState.js:94-103`）；repair 后同 id path 变化 → 旧 grant 仍生效。
- **建议**：resolve 后 `lstatSync` 检查目标本身不是 reparse point（Windows）或明确比较是 documents/userData 的直属路径；把 workspace path 快照纳入 grant（grant 记录 path，loop 对比 path 也一致才满额）或 repair 时 clearPermissionState 对应 chat。属本地同用户威胁，优先级低。

### V21-S2 `renameWorkspace` 未过滤 Unicode 双向控制字符

- **证据**：`workspaces.js:236-242` 只拒 `[\u0000-\u001f\u007f]`。U+202A–U+202E / U+2066–U+2069 可让名称显示反转误导用户（如把 `ws` 名称伪装成另一个组）。
- **建议**：一并拒绝 `/[\u202A-\u202E\u2066-\u2069]/`，或做 Unicode 规范化；UI render 前可用 `String.normalize('NFC')`。

### V21-S3 侧边栏折叠状态 localStorage 解析无体量/形状上限

- **证据**：`chat.js:27-44` `JSON.parse(raw)` 后 `Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string' && id) : []`，未限制元素数/长度（5MB localStorage 可造很长数组导致 `new Set` 卡死 UI）；非安全边界（同源可控），但容易触发 UI DoS。
- **建议**：限制读取长度（如 4KB）与数组前 N 项（如 200），超长忽略；对 id 长度设上限。

### V21-S4 文档/实现与 v2.1 方案有残留不一致（非安全）

- `AGENTS.md:89` 仍写「workspace first run screen ... workspaceSkipped ... noTools:true」，与 v2.1 退场不符（docs 收口未做）；`docs/agent-v2.1-workspace-sidebar-arch.md §2.3` 的 `Agent.effectiveWorkspaceId` 在当前 renderer 无调用（只定义 `agent.js:81-87`）；`buildRequestFields` 仍传 `workspaceSkipped ? {noTools:true}`（`agent.js:755`），旧「仅对话」对话仍走 noTools 而不是懒绑默认（`chat.js:962` 会对无 workspace 的旧对话直接 return → 需点「使用默认工作区」）。无越权：noTools 只减权限。建议发布前统一文档与实际行为，二选一保留/清理 legacy。
- 另外 v2.1 没有实现方案里的「旧对话打开即懒绑定默认工作区」：`switchChat` 未调 `ensureChatWorkspace`（全仓无此函数），改为提示条 +「使用默认工作区」（`events.js:271-275`，`agent.js:490-494`）。安全上无问题（需用户点击、main 仍验证 registry），但与 §2.3 方案有差异，测试/发布说明需注明。

---

## 三、已核实通过（未见回归）

- **IPC 信任**：新增 `ensure-default-workspace`（`ipc.js:353-359`）、`rename-agent-workspace`（395-401）、`open-agent-workspace`（403-415）与改后的 `remove-agent-workspace`（381-393）全部 `handleTrusted` → `isTrustedIpcSender`；`ensure-default-workspace` 无入参；`add-agent-workspace` 仍只走 `dialog.showOpenDialog`（367-379），不读 renderer path 字段；`rename` 只改 name（`workspaces.js:236-249` 校验 trim 1–40 与 C0 控制符）；`open` 用 `resolveWorkspace(payload.id)` 仅注册 id 且 realpath+isDirectory（415）；`remove` 对 `ws-default` 返回 `default_workspace`（`workspaces.js:93`）、`isWorkspaceActive` 先拒 in_use（94）、不存在 `not_found`（97）；默认工作区可重命名（符合 §2.2）；`removeWorkspace` 无任何 fs 删除。
- **默认工作区 bootstrap**：`main.js:26-31` 在 `initStore()` 后、`setupIpcHandlers()` 前 `ensureDefaultWorkspace()`；`workspaces.js:138-169` 候选顺序 env（仅 `!app.isPackaged`）→ documents/chat-in-one/workspace → userData/workspace，`mkdirSync(recursive)`+`realpathSync.native`，全部失败返回 `ok:false` 不抛；`listWorkspaces` 默认置顶（34-45）；`list-agent-workspaces` 内兜底 ensure（`ipc.js:361-365`）；`ensureDefaultWorkspace` 幂等（`workspaces.js:171-234`）；README.md / AGENTS.md 无 `C:\Users\...` 等本机路径（全仓 grep 仅 docs 引用，且 `<user>` 占位）。`CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR` 在打包版被忽略（`workspaces.js:141`）。
- **权限档 × 工作区**：`permissionState.getEffectiveAuthoritativeState` 追 `workspaceId`（`permissionState.js:94-103`），loop 在 run 起始与 mid-run 都使用它（`loop.js:383-397`）；`request-agent-permission-mode` 校验 `resolveWorkspace(payload.workspaceId)` 已注册（`ipc.js:455-459`）并校验 chat/workspace 匹配（472-478，见 V21-A1 例外）；`set-agent-permission-mode` 消费绑定 `(chatId,workspaceId)` token 后才写 grant（543-553）；切换到 standard/readonly 清 token（554-558）；`switchChat` 清上一对话（`chat.js:120-127`）；`applyWorkspaceSwitch`（`agent.js:453-466`）与 `removeWorkspace` 清 permissionState/token（`ipc.js:385-392`）；`state.agentPermissionMode` 全局回退已删（grep 无此符号；`agentUi.js:580-584`），`Agent.getPermissionMode` 只看当前 chat（`agent.js:132-138`）；`clearPermissionGrantsForBoundary` epoch + sender 存活仍在（`ipc.js:148-188`、`506-514`）。
- **直答退场**：`ipc.js:336-340` send-message-stream 无条件 `handleAgentRequest`；`stream.js:1-21` 只 `stopStream/buildModelRequestConfig/cleanupMcpClients`，无 `handleDirectAnswerRequest`（全仓 grep src 无命中）；`preload.js` 无直答 API；`chat.js` sendMessage 无 `direct` 分支，`requests.js` 无 isDirect 分支（grep 无 `.direct`）；旧 `message.direct` 消息无专用渲染分支、按普通助手文本走既有 markdown 管线（无新风险）；`direct:true` 伪造请求 → `handleAgentRequest` 读取时忽略该字段，不会变特权或旧路径。
- **续跑防护**：`loop.js:568-571` 在 `workspaceChanged` 时 `unfinished=[]`，只走 `buildTranscript` 的 `not_executed`/`interrupted_result_unknown` 合成与 `616-620` notice（见 V21-A2 漏判）。
- **XSS**：`chat.js:316-339` name/pathTitle/aria-label 全 `escapeHtml`；`chat.js:253-264` `chat.id/title` escape；`createChatItemElement` 的 `data-chat-id` 用 `escapeHtml`；`agent.js` modal 的 name/path 用 `textContent`（379-391）；`events.js` rename 用 input.value/textContent、showNotification 是 textContent（ui.js:314-317）；`state.collapsedWorkspaces` 只 set strings；导出多选按 `.chat-item-checkbox` 的 `data-id`（escapeHtml 后由 dataset 取回），跨组遍历同一 query。未见新可注入点。
- **Phase B 回归**：`save-settings` 仍无条件保留旧 `mcpServers`（`ipc.js:266-273`）；`save-chats` 仍剥 `permissionMode` 并清被删 chat 的 permissionState/token（299-334）；`export.sanitizeImportedChat` 仍剥 `permissionMode/workspaceSkipped/mcpServerIds` 并校验 workspaceId（`export.js:63-78`）；`approvals` 未改（allow_once/deny、一次性）；`workspaces.resolveInside` / `sensitive` / `web.js` SSRF 未改（v2.1 diff 未触及）；`workspaces.listWorkspaces` 增 `available` 字段不改判定；`permissionState` 改动仅新增 `workspaceId` 与 `getEffectiveAuthoritativeState`（不放松）。
