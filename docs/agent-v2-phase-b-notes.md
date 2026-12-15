# Phase B 安全评审修复说明（客户端开发）

对应评审：`docs/reviews/security-review-v2-phase-b.md`（PB-B1 / PB-A1..A6 / PB-S1..S3）。

## 已修复

- **PB-B1（阻断）全自动授权作用域与生命周期**
  - `permissionState` 的授权状态增加 `workspaceId`；新增 `getEffectiveAuthoritativeState(chatId, workspaceId)`：full-auto 仅在请求工作区与授权工作区完全一致时生效，否则返回 `standard` 并带 `mismatch` 标记。
  - `loop.js` 使用该函数计算 run 起始档位与 mid-run 有效档位；工作区不一致/无工作区时发 `permission_mode_unavailable` notice，run header/审计不再记录 full-auto 的 grantId；`notePermissionModeChange` 的 full-auto 审计仅作用于同一工作区的活动 run。
  - `request-agent-permission-mode`：校验工作区已注册；store 中已有对话时校验 chat 存在且其 `workspaceId` 与确认工作区一致；返回只含 `(chatId, workspaceId)` 绑定的一次性 token，**不在 request 阶段写 grant**。
  - `set-agent-permission-mode`：消费 token 时才写入 full-auto grant（绑定 workspaceId）；切换到 `standard`/`readonly` 时清理该 chat 的待用 token。
  - `save-chats`：删除对话时清理其 `permissionState` 与待用 token；落盘前剥离 `permissionMode`。
  - 渲染层：去掉 `state.agentPermissionMode` 及全局回退；`Agent.getPermissionMode`/`AgentUi.getChatPermissionMode` 只读当前对话自身字段；`switchChat` 离开旧对话时把旧对话权限档重置为 `standard` 并调用主进程 `set-agent-permission-mode(standard)`；选择/更换/移除工作区时同样重置该对话权限档；新建对话经 `switchChat` 清理旧对话。
- **PB-A1**：`skipPermissionModeConfirmation()` 在 `app.isPackaged === true` 时恒为 false；仅非打包测试环境且存在显式测试环境变量时跳过，并输出一次警告。
- **PB-A2**：新增生命周期 epoch（reload/导航/崩溃递增）与 sender/frame 存活校验；原生确认返回后若 epoch 变化或 sender 已销毁则返回 `confirm_stale`，不铸造 token；grant 仅在 token 消费时写入。
- **PB-A3**：主进程定义唯一事实列表 `FULL_AUTO_CONFIRMATION_FACTS`（含提示注入、命令非沙箱/可访问工作区外与网络、无回滚、真实失效条件），原生对话框直接使用；新增 IPC `get-permission-mode-confirmation`（preload `getPermissionModeConfirmation`）供渲染层模态使用同一份文案；静态 HTML 文案同步更新，警示条补充“非沙箱、可访问工作区外与网络、无回滚”。
- **PB-A4**：`save-settings` 无条件保留主进程旧 `mcpServers`（省略或伪造均不生效）；`store.js` 默认 `mcpServers` 改为 `[]`，迁移不再把空数组当作缺失而恢复默认 npx 服务器；设置页 MCP 页签改为只读展示并说明由主进程管理，保存 payload 不再携带 `mcpServers`。
- **PB-A5**：`export.js` 新增 `sanitizeImportedChat`：导入时剥离 `permissionMode`、`workspaceSkipped`、`mcpServerIds`，`workspaceId` 仅在当前已注册工作区列表中存在时保留；`prepareChatsForExport` 不再输出 `permissionMode`；导入/导出仍保留旧对比等旧字段。
- **PB-A6**：`loop.js` continuation 在 `noTools` 下不重跑任何未完成工具（含只读/`fetch_url`），旧调用按 `interrupted_result_unknown` / `not_executed` 合成结果回填。
- **PB-S1**：`normalizeChatShape` 对任何 `isComparisonMode === true` 或消息含 `comparisonModelId`/`comparisonModelName` 的旧记录标 `legacyComparison`，不伪造旧字段；只读仍是 UI 约束（主进程无对比路径）。
- **PB-S2**：`validateApprovalCompleteness` 增加 `risk === 'mcp'` 分支（要求 `target.server`/`target.tool`）；`mcpBridge.mcpToolResultToText` 增加 2MB 文本上限；`parseMcpToolName` 改为非贪婪正则兼容下划线（运行时仍使用显式 `definition.mcp` 映射）。
- **PB-S3（部分）**：`save-chats` 落盘前剥离 `permissionMode`；导出不再携带 `permissionMode`。

## 未处理 / 说明

- `store.js` / `agent.js` 中的 `mcpToolPolicy` 字段未删除：当前主进程无任何读取（不会自动放行），删除会改动 M1 验收基线对默认 `settings.agent` 形状的断言；留待后续清理。

## 新增/更新测试

- 新增 `test/unit/agent-phase-b-security.test.js`：PB-A1 打包版不可跳过、PB-A2 reload 竞态丢弃确认、grant 仅在 token 消费时写入、PB-B1 chat/workspace 校验与工作区绑定、降级使 token 失效、删除对话清 grant/token + save-chats 剥离 permissionMode、PB-A4 省略/伪造 mcpServers 均保留旧值、PB-A3 共享文案事实。
- `test/unit/agent-loop.test.js`：新增 PB-B1 跨 workspace 收紧为 standard + notice、PB-A6 noTools continuation 不执行只读/网络工具；更新既有 full-auto 用例绑定 workspaceId。
- `test/unit/renderer-regressions.test.js`：新增每对话权限档无全局回退、切对话清除旧 grant、PB-A5 导入剥离与导出不含 permissionMode。
- `test/unit/ipc.test.js`：更新 save-settings 期望（保留 mcpServers: []）。
- `test/electron/agent-loop.cjs`：full-auto 授权前持久化带 workspaceId 的对话，匹配新的 chat/workspace 校验。

## 验证结果

- `npm test`：26 套件 / 305 项全过
- `npm run test:electron`：60 项全过
- `npm run test:agent`：main 48/48 + crash + verify 3/3 全过
- `npm run test:stress`：long-text 7/7 + agent-stress 1/1 全过
- 测试工程师新增的 `test/electron/agent-only.cjs`：15/15 通过（含 `permission:full-auto-workspace-scoped-and-switch-clears`）
