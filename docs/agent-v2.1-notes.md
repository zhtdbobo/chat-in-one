# v2.1 安全评审修复备注（2026-12-16）

对应报告：`docs/reviews/security-review-v2.1.md`（应修 3 项，建议 4 项）。

## 应修项（已修复）

- **V21-A1**：`request-agent-permission-mode` 不再用 `chats.length > 0` 早退跳过校验。始终要求 chat 存在于 store 且 `chat.workspaceId === 请求的 workspaceId`；空 chats → `chat_not_found`；无 `workspaceId` 的旧对话（含移除工作区后的对话）不再能凭 ws-default 兜底拿 full-auto → `workspace_mismatch`。
- **V21-A2**：`continuation_workspace_changed` 改为比较完整 workspace 快照（id + 规范化 path，Windows 大小写不敏感）：旧 run 无 workspace 快照 → changed；同 id 换 path → changed。changed 时跳过 `getUnfinishedCalls` 的所有工具重跑并发 notice。
- **V21-A3**：`removeWorkspace` 按已拍板行为保持「引用对话清空 workspaceId 归未选择工作区，不迁默认」；流程改为顺序安全：先清 permission grant（workspaces.js 内）与 token（ipc.js beforeCommit 钩子），再写 store；两次 `store.set` 任一次抛错都会把 `agentWorkspaces` / `chats` 两个快照恢复并返回 `store_error`，不留半状态。

## 建议项处置

- **V21-S1**：未处理，留待后续。默认工作区路径 reparse point 检查、grant 绑定 path 快照属本地同用户低优先威胁，本轮无低成本安全做法。
- **V21-S2**：已处理。`renameWorkspace` 额外拒绝 Unicode 双向控制字符（U+202A–U+202E、U+2066–U+2069）。
- **V21-S3**：已处理。`loadCollapsedWorkspaces` 增加上限：原始串 4KB、数组前 200 项、id 200 字符。
- **V21-S4**：未处理，文档遗留。AGENTS.md 等与 v2.1 实际行为的残留不一致待文档收口（本轮不改测试工程师报告）。

## 测试

- 新增/更新：`test/unit/agent-phase-b-security.test.js`（V21-A1 2 项替换原兜底用例 1 项）、`test/unit/agent-loop.test.js`（V21-A2 +2）、`test/unit/agent-workspaces.test.js`（V21-A3 +1、S2 断言）、`test/unit/renderer-regressions.test.js`（V21-S3 +1）、`test/unit/agent-v2-acceptance.test.js`（grantFullAuto/取消确认用例补 chat 记录，适配 V21-A1）。
- 五条验收命令见 `docs/test-change-log-v2.md` §10：`npm test` 28 套件 / 319 项、`test:electron` 60、`test:agent` main 48+3、`test:stress` 7+1、`test:agent-only` 24。

## v2.1 UI 走查遗留项（#W50，2026-12-16，已修）

- U-04 已修：`.workspace-group-header` 标题行（非 button/input/.workspace-group-actions 区域）点击走同一 `.workspace-group-toggle` 折叠分支。
- U-05 已修：组菜单 ArrowUp/ArrowDown/Home/End 循环移动 menuitem 焦点。
- U-06 已修：`unavailable` 不再排除 `workspace.synthetic`，synthetic 兜底默认组也显示目录不可用警告。
- U-07 已修：打开 `#agent-workspace-repair-confirm` 时 `#agent-workspace-repair-path` 填 `workspace.path`。
- U-08 已修：三个 `.agent-confirm-overlay` 支持 Esc 关闭（对应 cancel + 焦点回触发元素）与 Tab 焦点循环。
- U-09 已修：`#agent-add-workspace-btn` 的 `Agent.addWorkspace()` 改回「添加并把当前对话切到新工作区」；`#agent-workspace-new-chat-btn` 仍是 `createChatInNewWorkspace()`。
- 未修：无（U-04~U-09 全部处理）。未改 `docs/mockups/`。
- 本轮测试：新增 `test/unit/ui-v2.1-review-fixes.test.js` 6 项；最终 29 套件 / 325 项。
