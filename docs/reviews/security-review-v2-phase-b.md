# chat-in-one v2「纯 Agent 化」Phase B 安全评审

- 评审日期：2026-12-16
- 评审对象：Phase B（B1+B2+B3，#W29）实现；参考 `docs/agent-only-direction-arch.md` §2.1–§2.8、§4.3、`docs/reviews/security-review-v2-phase-a.md`、`docs/agent-v2-phase-a-notes.md`
- 代码基线：v1.3.0 + Phase A/B 工作区改动（`git status`：29 个修改文件 + 新增 `src/js/main/agent/` 等）
- 范围：`send-message-stream` 统一路由、直答旁路、对比下线与旧记录只读、旧数据 normalize/导入导出、三档权限/工作区/全自动授权/孤立审批、设置白名单、审批幂等、路径与 SSRF 回归
- 只读评审，未修改 `src/`

## 结论

**当前状态不建议发布（No-Go）**：**阻断 1 项**（全自动授权的作用域与失效语义同确认内容不一致），**应修 6 项**，**建议 3 项**。

主进程的核心边界经代码核对仍然成立：Agent 是唯一默认路径、旧 `mode` 已忽略、`direct` 严格白名单且无工具/无 run 文件、权限档只能收紧不能放大、readonly 白名单、MCP 不受 full-auto 影响、路径/SSRF 防护未见削弱、reload/导航清授权生效。问题集中在「全自动授权的生命周期与绑定」以及「导入/设置通道的边角」。

## 审查点结论速览

| # | 审查点 | 结论 |
|---|---|---|
| 1 | 请求路径统一后的信任边界 | 旧 `mode` 已忽略；`direct` 严格分流；`permissionMode` 只收紧；`workspaceId` 经主进程注册表。**缺口**：授权只绑 `chatId` 不绑 `workspaceId`，切换/删除对话不清除（PB-B1） |
| 2 | 直答旁路 | **通过**：`resolveStoredProvider`、无 tools/MCP/run 文件、无旧 `handleStreamRequest` 残留 |
| 3 | 对比下线与 `legacyComparison` | 主进程无对比请求路径；渲染层禁止发送；只读仅渲染层约束、判定可放宽（PB-S1） |
| 4 | normalize 与导入导出 | `mcpServers`/`permissionMode` 不能提升主进程权限；但导入未剥离 `permissionMode`（UI 误显）且 `mcpServerIds` 可选中已配置 MCP 服务器（PB-A5）；`workspaceId` 必须命中注册表 |
| 5 | Phase A 控制在默认路径 | 主进程强制仍成立；reload/导航清授权有效；但全自动作用域/失效与文案不符（PB-B1、PB-A3），确认可被测试环境变量跳过（PB-A1），确认与 reload 存在竞态（PB-A2），noTools 续跑仍重跑只读工具（PB-A6） |
| 6 | 其他回归 | 审批幂等、workspace 路径、SSRF 未削弱；`save-settings` 省略 `mcpServers` 会清空配置并触发默认 MCP 恢复（PB-A4） |

---

## 一、阻断

### PB-B1 全自动授权的作用域/生命周期与确认内容不一致（grant 未绑定 workspace；切换/删除对话不清除；UI 跨对话误显）

**证据**

- `src/js/main/ipc.js:335-386`：`request-agent-permission-mode` 只校验 `payload.workspaceId` 存在于注册表（344），原生确认后直接 `grantFullAuto(chatId)`（374）并 mint token；grant 只记 `chatId`（`permissionState.js:62-68`），**不记 workspace**。
- `src/js/main/ipc.js:388-422`：`set-agent-permission-mode` 同样只按 `chatId` 写状态。
- `src/js/main/agent/loop.js:366-370`：`workspace` 来自请求的 `data.workspaceId`；`loop.js:376-388`：权限档只按 `chatId` 读主进程状态，再与请求 `permissionMode` 取更严者（`stricter`），**不校验请求的 workspace 是否与授权时一致**。
- `src/js/agent.js:49-54`：`getPermissionMode(chat)` 在 `chat.permissionMode` 缺失时回退到全局 `state.agentPermissionMode`；`agent.js:57-61`：`setPermissionMode` 同时写全局 `state.agentPermissionMode` 与 `chat.permissionMode`。
- `src/js/chat.js:70-165`：`switchChat` 不重置权限档；`src/js/main/ipc.js:247-264`：`save-chats` 删除对话时只删 run 记录，不清 `permissionState`。
- `src/js/main/ipc.js:352-358`：原生确认文案明确写「重启应用、**切换对话**或切换权限档后即失效」——与实现不符。

**攻击/复现路径**

1. **跨工作区复用**：用户在对话 A（工作区 W1）确认全自动后，被注入的渲染层脚本发送
   `sendMessageStream({ chatId:'A', workspaceId:'W2', permissionMode:'full-auto', ... })`（W2 为另一个已注册工作区）→ loop 取 A 的 grant（full-auto），workspace 用 W2 → 在用户从未确认过的 W2 上无审批写文件/执行命令。渲染层无法自己造 grant，但**一次用户确认即可被复用到任意已注册工作区**。
2. **切换对话不失效**：用户从 A 切到 B 再切回 A，A 的 grant 仍在内存 Map，chat A 的 `permissionMode` 仍为 `full-auto`，无需重新确认；删除 A 后该 `chatId` 的 grant 也仍在，可直接用旧 `chatId` 发起请求。
3. **UI 跨对话误显**：切到有工作区但从未授权的对话 B 时，`getPermissionMode(B)` 回退到 `state.agentPermissionMode='full-auto'`，界面显示全自动警示条并发送 `permissionMode:'full-auto'`；主进程按 `stricter(standard, full-auto)=standard` 执行并发 notice——用户看到的档位与实际执行不一致。
4. **授权对象可伪造**：`request-agent-permission-mode` 不校验 `chatId` 是否真实存在、是否与 `payload.workspaceId` 匹配；对话框标题取 store 中 `chat.title`（找不到回退为 `chatId`），确认的对话/工作区可与实际发起的请求不同。

**修复建议**

1. grant 绑定 `(chatId, workspaceId)`：`permissionState` 保存 `workspaceId`；loop 计算有效档位时若请求的 `workspaceId` ≠ `grant.workspaceId` 则降为 `standard` 并发 `permission_mode_unavailable`；`request-agent-permission-mode` 校验 chat 存在且其 workspace 与确认的 workspace 一致。
2. 切换对话即失效：渲染层在 `switchChat` 离开时对旧 chat 调 `set-agent-permission-mode(standard)`（或主进程提供 clear 通道），并去掉 `state.agentPermissionMode` 的全局回退（每对话只读自身视图/主进程状态）。
3. `save-chats` 删除对话时清理对应 `chatId` 的 `permissionState` 与 token。
4. 测试：授权 W1 后用 W2 请求 → 必须 `standard`/notice；切到 B 再回 A → 需重新确认；切到 B 时 UI 不显示全自动；删除 A 后旧 `chatId` 不再有效。

---

## 二、应修

### PB-A1 测试环境变量可在打包版跳过主进程原生确认

- **证据**：`ipc.js:89-93` `skipPermissionModeConfirmation()` 在 `CHAT_IN_ONE_AGENT_E2E_REEXEC || AGENT_E2E_USERDATA || CHAT_IN_ONE_AGENT_TEST` 为真时返回 true；`ipc.js:348` 据此跳过 `dialog.showMessageBox`。
- **场景**：任何带上述环境变量的启动器/脚本启动应用（测试残留、外部 harness、用户按文档设置）都会让 `request-agent-permission-mode` 直接 grant + token，任何渲染层脚本两次 IPC 即可开启全自动，无需用户点击。
- **修复**：同时要求 `!app.isPackaged`；或改为仅测试进程显式注入的模块级开关，不在打包版读取；跳过时输出警告；补专门单测并确认打包版不可达。

### PB-A2 确认对话框与渲染层 reload/导航的竞态：grant 在 request 阶段写入，确认后未校验 sender/epoch

- **证据**：`ipc.js:348-382` `await dialog.showMessageBox` 后直接 `grantFullAuto(chatId)` + `mintPermissionModeToken`；`ipc.js:107-128` 在导航/reload/`did-finish-load` 清空 `permissionState` 与 token。若 dialog 打开期间发生 reload，清空先执行，dialog 返回后 grant 又被写回；token 的 invoke 响应发给已销毁的 frame，但 grant 已生效。
- **场景**：渲染层在原生确认框打开时触发 reload/导航，用户随后点「确认开启」→ 新页面没有经过确认却可用该 `chatId` 跑全自动。
- **修复**：把 `grantFullAuto` 移到 `set-agent-permission-mode` 消费 token 时执行（token 已绑定 chatId 且一次性），`request-agent-permission-mode` 只做确认并返回 token；await 前后记录 sender 存活与权限状态 epoch（reload 递增），返回后若 sender 已销毁或 epoch 变化则拒绝发 token。

### PB-A3 全自动确认文案与警示仍缺关键事实（PA-A3 未完全落实）

- **证据**：`ipc.js:352-358` 原生对话框只列「对话/工作区/写文件、编辑文件与运行命令无需逐步确认/重启、切换对话或切换权限档后失效」；`index.html:628-634` 渲染层模态仅 3 条（本对话生效、读/搜/抓仍自动、不绕过工作区边界/非沙箱）；`index.html:130` 警示条「非沙箱，可写文件与执行命令」。
- **缺口**：未说明网页/文件内容中的提示注入可直接导致写文件/执行命令；未说明 `run_command` 可访问工作区外文件与网络；未说明无回滚；「切换对话后失效」与实现不符（见 PB-B1）。
- **修复**：原生对话框与渲染层模态使用同一份主进程下发的文案，逐条包含：不再逐次确认的三类操作、提示注入风险、命令非沙箱（工作区外/网络）、无回滚、仅本会话有效及真实失效条件；默认焦点保持「取消」（native 已 `defaultId:1`）。

### PB-A4 `save-settings` 在渲染层省略 `mcpServers` 时清空已存配置；设置页仍编辑 MCP 但主进程静默丢弃

- **证据**：`ipc.js:214-219` 仅当 `newSettings.mcpServers !== undefined` 才回填 `oldSettings.mcpServers`；若 renderer 省略该键，store 中 `mcpServers` 被删除。`store.js:234-237` 下次启动发现 `mcpServers` 为空/缺失即恢复默认 `[{ id:'everything', command:'npx', args:'-y, @modelcontextprotocol/server-everything' }]`（`store.js:187-189`）。`settings.js:1034-1069` 仍发送 `mcpServers: tempMCPServers` 并在本地 `state.settings = newSettings`，用户看到保存成功，但主进程已丢弃（下次读取还原）。
- **场景**：被注入或异常 renderer 调 `saveSettings`（不带 `mcpServers`）→ 用户已配置的 MCP 服务器全部丢失；重启后默认 `npx -y` 服务器被重新加入，之后配合导入/raw IPC 的 `mcpServerIds:['everything']` 可在无确认下 spawn。另：用户在设置页编辑 MCP 命令，UI 显示已保存，实际未生效。
- **修复**：`save-settings` 无条件保留旧 `mcpServers`（先 delete 再 `newSettings.mcpServers = oldSettings.mcpServers`，即使 key 缺失）；移除/禁用设置页 MCP 编辑入口（或改为主进程确认通道）并在保存后从主进程重新拉取设置；`initStore` 不应把空数组当作缺失并恢复默认服务器（区分「未配置过」与「用户清空」）。

### PB-A5 导入旧 JSON 未清理权限/MCP/工作区字段：UI 可误显全自动；导入对话可自动选中已配置 MCP 服务器并在发送时 spawn

- **证据**：`export.js:101-140` `importChats` 仅 `normalizeChatShape(chat)` 后 unshift；`chat.js:8-15` `normalizeChatShape` 只处理 `legacyComparison` 与 `messages`，不剥离 `permissionMode`、`workspaceId`、`workspaceSkipped`、`mcpServerIds`、`agentConfig`。`agent.js:49-53` `getPermissionMode` 读 `chat.permissionMode`；`agent.js:398-411` `buildRequestFields` 把 `chat.mcpServerIds` 发往主进程。`loop.js:487-510` 对已配置服务器 id 直接 `createMcpBridge` → `getMcpTools` → spawn。`ipc.js:214-219` 只阻止渲染层改 `settings.mcpServers`，不阻止选择已配置服务器。渲染层没有按对话选择 MCP 的 UI（grep 仅 `agent.js` 读取 `chat.mcpServerIds`），导入文件是主要来源。
- **场景**：攻击者给出一份聊天导出 JSON，内含 `permissionMode:"full-auto"` 与 `mcpServerIds:["everything"]`（或用户已配置的其他服务器 id）。用户导入后：
  1. 切换对话时 UI 显示全自动警示条并发送 `permissionMode=full-auto`（主进程实际按 `standard` 执行——不放大，但界面误导用户，导出/截图会让用户以为已授权）；
  2. 用户发第一条消息时，主进程在 run 启动阶段 spawn 选中的 MCP 服务器，无需任何审批/选择（默认 `npx -y` 会拉取 npm 最新包）。
  导入的 `workspaceId` 若命中已注册工作区会跳过首屏选择（路径本身不能被伪造，`workspaces.resolveWorkspace` 只查注册表）；chat 上的 `mcpServers` 字段不会被主进程读取；`isComparisonMode` 组合只会被标记只读（见 PB-S1）。
- **修复**：在 `importChats`/`normalizeChatShape` 中剥离/重置：`delete permissionMode`（或强制 `standard`）、`delete workspaceSkipped`、`mcpServerIds` 过滤为空（或仅保留主进程确认过的显式选择）、`workspaceId` 不在当前工作区列表时删除、`legacyComparison` 只由规则判定；`prepareChatsForExport` 不导出 `permissionMode`。更进一步：MCP 服务器选择由主进程持有（每 chat 显式选择），且在 spawn 前按 PA-B5 做主进程确认。

### PB-A6 `noTools`「仅对话」下 continuation 仍会重跑未完成的只读工具（含 `fetch_url`）

- **证据**：`loop.js:544-590` continuation 块在无 `noTools` 判断的情况下遍历 `getUnfinishedCalls`，对 `permissionForTool === 'auto'` 的工具（`list_dir`/`read_file`/`grep`/`fetch_url`）执行 prepare/execute；`noTools` 的检查只在 `loop.js:469/483/487/519/796-811/895` 等处。`Agent.skipWorkspace`（`agent.js:298-307`）会设置 `workspaceSkipped=true` 并删除 `workspaceId`。
- **场景**：某对话曾用工作区运行并在中断时留下未完成的 `read_file`/`fetch_url`；用户改为「仅对话（不用工具）」后点继续执行 → 新 run 带 `noTools:true`，但 continuation 仍重跑这些只读/网络工具，违背「不用工具」承诺（不会写文件/执行命令，因为只重跑 `auto` 类）。
- **修复**：continuation 块开头 `if (noTools) { /* 不重跑任何工具 */ }`，或复用 readonly 白名单；补单测断言 `noTools`+continuation 不执行任何工具。

---

## 三、建议

### PB-S1 旧对比只读仅渲染层约束；normalize 判定可放宽

- **证据**：`chat.js:8-12` 仅当 `isComparisonMode === true && comparisonModels.length >= 2` 才设 `legacyComparison`；`chat.js:738-741` `sendMessage` 拒绝，`chat.js:150-151` 隐藏输入区；主进程无 chat 状态、不校验 `legacyComparison`。对比请求路径本身已移除（`ipc.js:269-274` 只有 direct/agent；`stream.js` 无旧 `handleStreamRequest`）。
- **影响**：老对比对话若 `comparisonModels` 缺失/少于 2，不会被标只读，可当普通 Agent 对话发送（无对比路径，仍受工作区/权限约束）；被构造的 IPC 也可对 legacy chat 发起请求，只读承诺仅 UI 层。
- **建议**：把任何 `isComparisonMode === true` 或消息含 `comparisonModelId`/`comparisonModelName` 的 chat 标为 `legacyComparison`；文档注明只读为 UI 约束。

### PB-S2 MCP 审批完整性/结果上限/解析辅助

- **证据**：`loop.js:231-250` `validateApprovalCompleteness` 只处理 risk `write`/`command`/`network`，risk `mcp`（`mcpBridge.js:158`）不校验 server/tool 字段；`mcpBridge.js:51-66, 178-183` 无结果大小上限（大结果先完整进内存再在 `finalizeEntry` 截断）；`mcpBridge.js:45-49` `parseMcpToolName` 的 server 段正则不允许 `_`，而 `sanitizeNamePart` 保留 `_`（当前仅导出、未见调用）。
- **建议**：`validateApprovalCompleteness` 增加 `risk === 'mcp'` 分支要求 `target.server`/`tool`；`mcpBridge` 对 text 设上限（如 2MB）再返回；删除或修正 `parseMcpToolName`，改用显式 `name → {serverId, originalName}` 映射。

### PB-S3 死配置与落盘残留

- **证据**：`store.js:19/39` 仍保留 `mcpToolPolicy`（`'auto-in-chat'`）但主进程无任何读取；`save-chats`（`ipc.js:247-264`）把 renderer 传来的 `chat.permissionMode` 原样写入磁盘（`get-chats` 读取时剥离），导出时还会被 `export.js:48` 带出。
- **建议**：删除 `mcpToolPolicy` 字段及 normalize 分支，避免以后误接成自动放行；`save-chats` 落盘前剥离 `permissionMode`（或至少不导出），减少误导与敏感元数据残留。

---

## 四、已核实通过（未见回归）

- **路由统一**：`ipc.js:269-274` 仅 `direct===true` 走直答，其余一律 `handleAgentRequest`；旧 `mode` 字段不再被读取；`handleStreamRequest` 已从 `stream.js` 移除，`mcpClient.getMcpTools` 仅被 `mcpBridge` 使用。
- **直答**：`stream.js:29-74` 只解构白名单字段，凭据走 `resolveStoredProvider(providerId)`（`store.js:119-129` 只按 `providerId` 查 store，忽略 renderer endpoint/apiKey），请求体无 tools/tool_choice/MCP，不写 run 记录，无 agent-event；`stopStream` 仍可取消。
- **权限档主进程强制**：`loop.js:376-388` `stricter(authoritative, requested)` 只允许请求收紧；readonly 在 prepare 前用白名单（`permissions.js:33`、`loop.js:971-981`）；full-auto 只对 builtin 的 `write_file`/`edit_file`/`run_command` 生效，MCP `source:'mcp'` 仍走 ask（`permissions.js:53-77`）；无 grant 时请求 full-auto 被降为 standard 并发 notice（`loop.js:422-428`）。
- **reload/导航清授权**：`ipc.js:97-133` 在 `render-process-gone`、主帧 `did-start-navigation`、`did-finish-load` 清空 `permissionState` 与 token 并取消活跃 run；`setupIpcHandlers` 在 `createWindow` 之前调用（`main.js:42-43`）。
- **工作区与路径**：`workspaceId` 只能命中主进程注册表（`workspaces.js:42-54` `resolveWorkspace` 做 realpath）；无工作区时文件/命令工具返回 `workspace_required`；路径/敏感文件/受保护 `.git` 检查仍在（`filesystem.js:7-8, 40, 62, 142-166`；`workspaces.js:140-217`）；SSRF 钉住 DNS/重定向/私网段仍在（`web.js:2-4, 14-21, 131-183, 291-310`）；shell 最小环境与进程树终止仍在（`shell.js:69-121`）。
- **设置白名单**：`save-settings` 重建 `settings.agent` 仅允许 `maxSteps`（`ipc.js:197-210`）；`get-settings` 只回传 `{version,maxSteps}`（`ipc.js:164-167`）；`mcpServers` 的显式写入被丢弃并回填旧值（`ipc.js:211-219`，除 PB-A4 的省略键问题外）。
- **审批 IPC 幂等**：`approvals.js:50-60` 只接受 `allow_once`/`deny`，pending 一次性删除，`requestId`/`approvalId` 不匹配返回 stale；孤儿审批仅在 UI 展示待确认项，需用户决定（`agent.js:685-727`），无自动放行。

---

## 五、发布结论

**不可直接发布（No-Go）**。发布门槛：

1. **必须修复 PB-B1（阻断）**：grant 绑定 `(chatId, workspaceId)`、切对话/删对话清除、去掉跨对话全局回退、修正确认文案与真实失效语义。
2. **强烈建议同版修复**：PB-A1（测试后门）、PB-A2（reload 竞态）、PB-A3（文案）、PB-A4（`mcpServers` 省略清空 + 默认恢复）、PB-A5（导入清理与 MCP 选择确认）。
3. PB-A6 与建议项可同版或紧随补丁，但需登记。
