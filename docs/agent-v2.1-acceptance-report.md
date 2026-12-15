# Agent v2.1「工作区化侧边栏」独立验收报告

- 报告时间：2026-12-16 02:15（Asia/Shanghai）
- 报告人：测试工程师
- 依据：`docs/agent-v2.1-workspace-sidebar-prd.md`、`docs/agent-v2.1-workspace-sidebar-arch.md` §5、`docs/ui-v2.1-workspace-sidebar-spec.md`、`docs/test-change-log-v2.md` §9 / §9.1、`docs/reviews/security-review-v2.1.md`、`docs/agent-v2.1-notes.md`
- 运行环境：Windows 11 10.0.26300 x64，Node v24.13.0，Electron 43.2.0，Jest 30.x；Electron 系命令均先清除 `ELECTRON_RUN_AS_NODE`
- git 基线：`0f6c5da` + 未提交改动（v2.1 实现 + 后续安全评审修复）；未 commit
- 约束：本轮只改测试与文档（新增 `test/unit/agent-v2.1-acceptance.test.js`；扩展 `test/electron/agent-only.cjs`；更新 `docs/test-change-log-v2.md` §9.1、本报告），**未改 `src/`、未改 `package.json`、未 git commit**。
- 快照说明：验收窗口内客户端开发并行落地了 `docs/reviews/security-review-v2.1.md` 的 V21-A1/A2/A3/S2/S3 修复与测试（`docs/agent-v2.1-notes.md`）；本报告以 **02:12 最终快照** 为准。

## 1. 测试结果（最终快照）

| 命令 | 退出码 | 结果 | 耗时（墙钟） |
|---|---|---|---|
| `npm test -- --ci` | 0 | **28 suites / 319 tests 全通过** | 6.5s（Jest 5.14s） |
| `npm run test:electron` | 0 | **60 checks（上报口径）全通过** | 4.2s |
| `npm run test:agent` | 0 | **main 48 + crash 1 + verify 3 全通过**（`notImplemented:[]`, `failures:[]`） | 19.9s |
| `npm run test:stress` | 0 | **long-text 7 + agent-stress 1 全通过** | 25.5s |
| `npm run test:agent-only` | 0 | **24 checks 全通过**（原 15 + B4 新增 9） | 4.6s |

### 全仓 grep 验收（v2.1 退场项）

| 检查项 | 结果 |
|---|---:|
| `src/**` 中 `direct:true` 字面量 / `direct === true` 分流 | 0 / 0 |
| `handleDirectAnswerRequest`（src 全文件） | 0 |
| `send-option-direct` / `send-options-btn`（html/js） | 0 / 0 |
| `id="new-chat-btn"`（index.html） | 0（仅剩 `#agent-workspace-new-chat-btn` 工作区弹窗按钮，非全局新对话） |
| `id="agent-workspace-firstrun"`（index.html） | 0 |
| `startDirectSend` / `agent-direct-badge`（js/html） | 0 / 0 |
| `agent-workspace-firstrun` / `send-options-*` / `agent-direct-badge`（agent.css 残留死样式） | 12 行（无 DOM/功能，低优先清理，见 §4） |
| `workspaceSkipped` / `noTools` | 仅旧「仅对话」兼容路径保留（旧对话可继续 noTools:true）— 按已拍板决策 |
| 新增必须存在：`workspace-chat-list` / `add-workspace-btn` / `agent-input-use-default-btn` / `agent-input-skip-btn` | 均在 index.html / chat.js（`add-workspace-row` 由 renderChatList 生成） |

## 2. 本轮新增/定稿的测试资产

### 2.1 新增 `test/unit/agent-v2.1-acceptance.test.js`（B4 独立验收 · 6 项）

1. 静态门禁（v2.1）：js/html 无 `direct:true`/`direct === true`/`handleDirectAnswerRequest`/`send-option-direct`/`agent-direct-badge|startDirectSend`；index 无 send-options/send-option-direct/send-options-menu/new-chat-btn/agent-workspace-firstrun；有 add-workspace-btn/agent-input-use-default-btn/agent-input-skip-btn/workspace-chat-list；`stream.js` 无 handleDirectAnswerRequest、含 buildModelRequestConfig。
2. `getSidebarWorkspaces`：默认第一、其它按最近对话活动排序（无对话按 addedAt 降序）；`sidebarGroupOf` 四类（workspace / unassigned / legacy-comparison / 未知 workspaceId→unassigned）；缺默认组时合成默认组置顶。
3. `createNewChat`：绑定目标 workspaceId、同组空白对话复用、未知工作区回退默认、不写 workspaceSkipped。
4. 折叠状态：`agent-ui.collapsed-workspaces` localStorage 读写、坏 JSON 容错为空、`expandWorkspaceGroup` 清除并持久化。
5. `ensureDefaultWorkspace`：documents/chat-in-one/workspace 路径、ws-default、幂等（created:false）、列表置顶、默认不可移除（`default_workspace`）。
6. `renameWorkspace`（trim 1–40、空/控制字符 invalid_name、路径不变）+ `removeWorkspace`（清 workspaceId/workspaceSkipped/permissionMode、movedChatIds、不删磁盘、in_use 拒绝）。

### 2.2 扩展 `test/electron/agent-only.cjs`（15 → 24 checks，+9 项 v21:*，真实 preload/IPC + 隐藏 BrowserWindow）

| # | 检查名 | 覆盖点 |
|---|---|---|
| 1 | `v21:default-workspace-bootstrap` | ws-default 存在、默认目录 = CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR、ensure 幂等、list 置顶、`remove-agent-workspace('ws-default')`→`default_workspace`、listAgentWorkspaces IPC 置顶 |
| 2 | `v21:sidebar-grouping-and-order` | 默认组第一（data-default/默认徽标/无移除项/含「默认工作区不可移除」注记）；其它组按活动排序（B 先于 A）；未选择工作区/旧对比分组位置与只读徽标（无 +）；每组有 toggle/name/count/new/more；无 #new-chat-btn；add-workspace 行在最后 |
| 3 | `v21:sidebar-collapse-persist` | 点击 toggle → aria-expanded=false + hidden + localStorage 写入；reload 后仍折叠；切到组内对话自动展开；进入导出模式全展开、退出恢复折叠 |
| 4 | `v21:group-new-chat-and-reuse` | 组头 + → 新对话 workspaceId=组 id、组展开、active；再次 + 复用同一空白对话不新增 |
| 5 | `v21:add-workspace-creates-chat` | 点 #add-workspace-btn → 新工作区+新对话绑定、分组出现；取消对话框无变化 |
| 6 | `v21:rename-and-remove-workspace` | rename 更新组名；空名 invalid_name；remove → 分组消失、对话清 workspaceId 归 unassigned、磁盘不删、permissionState 重置 standard、movedChatIds 含该对话；默认组无移除入口（见 2） |
| 7 | `v21:ctrl-n` | Ctrl+N：当前对话工作区新建/绑定；旧对比→默认；未选择工作区→默认；默认被 preventDefault；运行中不响应 |
| 8 | `v21:direct-flag-ignored` | 发送带 `direct:true` 的原始 payload → 仍走 Agent（agentStatus completed、agentRunId、tools 存在、direct 字段无、run 文件 +1） |
| 9 | `v21:continuation-workspace-changed` | 旧 run（workspace=W1 的 interrupted，未完成 read_file cw_read_1）+ 当前 workspace=W2 续跑 → `continuation_workspace_changed` notice、无 continuation_readonly_rerun、无 agent-tool-start(cw_read_1)、tool 回填 interrupted_result_unknown/未执行、header continuationOf=oldRunId |

> 注：`agent-only.cjs` 原有 15 项（含 v2.1 改写项：`direct:entry-removed`、`workspace:default-workspace-and-legacy-hints` 等）由客户端开发在前一轮已改，本轮保留并验证通过。

### 2.3 文档定稿

- `docs/test-change-log-v2.md` §9.1（B4 独立验收补充与最终定稿）：最终数字、对 §9 初稿的计数更正、覆盖核对、B4 新增明细、缺陷观察。
- 本报告 `docs/agent-v2.1-acceptance-report.md`。
- （未改）`AGENTS.md` / `README.md` 仍是 v2.0 数字且含 v2.0 第一屏描述 — 属 security review V21-S4 文档遗留，见 §4，建议 B5 统一。

## 3. 覆盖矩阵（对照 arch §5.2 的 V21 验收点）

| 编号 | 验收点 | 状态 | 证据 |
|---|---|---|---|
| V21-WS-1 | 全新 profile：`agentWorkspaces` 含且仅含一个 ws-default，目录存在；再启不重复；list 默认置顶 | ✅ | `agent-workspaces.test.js`；`agent-only` v21:default-workspace-bootstrap |
| V21-WS-2 | documents 失败→userData 回退；两者失败→ok:false 仍可启动；打包版忽略 env | ⚠️ 部分 | `agent-workspaces.test.js`（回退、打包忽略）；两者全失败未覆盖（未单测） |
| V21-WS-3 | 默认移除 default_workspace；运行中 in_use；不存在 not_found | ✅ | `agent-workspaces.test.js`；`agent-v2.1-acceptance`（in_use）；`agent-only`（default） |
| V21-WS-4 | 移除有 N 对话的工作区：清 workspaceId、workspaceSkipped/permissionMode；movedChatIds；磁盘在；permission grant 清；返回列表不含 | ✅ | `agent-workspaces.test.js`；`agent-v2.1-acceptance`；`agent-only` v21:rename-and-remove-workspace |
| V21-WS-5 | rename 合法名；空/超40/控制字符 invalid_name；not_found；路径不变 | ✅ | `agent-workspaces.test.js`；`agent-v2.1-acceptance`；`agent-only` v21:rename-and-remove-workspace |
| V21-WS-6 | add-agent-workspace 只走原生对话框；伪造 path 被忽略；选默认目录返回已有 ws-default 不重复 | ⚠️ 部分 | 代码/既有契约（无独立新测） |
| V21-WS-7 | ensure 忽略路径入参；默认目录被删时修复；已有自定义 ws-default 不覆盖 | ⚠️ 部分 | `agent-workspaces.test.js`（幂等）；修复路径未独立验 |
| V21-WS-8 | 续跑工作区不一致：不重跑旧只读，`continuation_workspace_changed`，未完成回填 not_executed/interrupted_result_unknown | ✅ | `agent-only` v21:continuation-workspace-changed；`agent-loop.test.js` V21-A2 +2 |
| V21-WS-9 | request-agent-permission-mode：无 workspaceId 旧 chat 不能凭 ws-default 兜底；workspace_mismatch；移除后 grant 失效 | ✅ | `agent-phase-b-security.test.js` 10 项（V21-A1 2 项）；`agent-v2-acceptance` A2 grant 辅助（store chat） |
| V21-UI-1 | DOM 无 new-chat-btn/firstrun/send-options；chat-list 含默认组置顶；组头 toggle/name/+ /⋯；默认组无移除 | ✅ | `agent-only` v21:sidebar-grouping-and-order；`agent-v2.1-acceptance` 静态门禁 |
| V21-UI-2 | 点击组 + 创建新对话：workspaceId=该组；组展开；空组仍可新建 | ✅ | `agent-only` v21:group-new-chat-and-reuse；renderer-regressions v2.1 createNewChat |
| V21-UI-3 | 折叠/展开：aria-expanded 与 hidden 同步；切到组内对话自动展开；折叠状态保持 | ⚠️ 部分 | `agent-only` v21:sidebar-collapse-persist（含 reload localStorage、导出全展开/恢复）；“仅当前会话内保持”与 PRD localStorage 冲突（按拍板 localStorage） |
| V21-UI-4 | Ctrl+N：当前工作区；旧对比/无对话→默认；流式不触发；preventDefault | ✅ | `agent-only` v21:ctrl-n |
| V21-UI-5 | 旧对话（无 workspaceId/workspaceSkipped）在未选择工作区分组；提示条可用；旧 skip 可 noTools 继续 | ✅ | `agent-only` workspace:default-workspace-and-legacy-hints；legacy:plain-v125-continue |
| V21-UI-6 | chip 切换工作区：移组、权限重置 standard、grant 清、流式禁止 | ⚠️ 部分 | 既有 `permission:full-auto-workspace-scoped-and-switch-clears`（切对话清）；chip 菜单切换 E2E 未单独新增 |
| V21-UI-7 | 「添加工作区…」取消无变化；确认→新组+新对话；重复同目录不重复 | ✅ | `agent-only` v21:add-workspace-creates-chat（成功+取消）；重复目录未单测 |
| V21-UI-8 | 重命名合法名生效持久化；非法名拒绝；默认组可改名仍置顶 | ✅ | `agent-v2.1-acceptance`；`agent-only` v21:rename-and-remove-workspace（Agent.renameWorkspace 路径，非 inline UI 交互） |
| V21-UI-9 | 移除工作区：默认无入口；确认框数量/不删盘；确认后组消失→未选择工作区；取消无变化 | ✅ | `agent-only` v21:rename-and-remove-workspace；默认组无移除见 v21:sidebar-grouping |
| V21-UI-10 | 导出模式：进入全展开；全选跨组；退出恢复 | ⚠️ 部分 | `agent-only` v21:sidebar-collapse-persist（全展开/退出恢复）；跨组全选未独立新增（既有导出 60 项） |
| V21-UI-11 | 直答退场：Alt+Enter 不再发 direct:true；所有发送 Agent 形状无 direct/mode/noTools；旧 direct 消息普通渲染 | ✅ | `agent-only` v21:direct-flag-ignored + direct:entry-removed；静态门禁；renderer-regressions 改写 |
| V21-UI-12 | 旧对比 legacyComparison 在组中只读、chip 禁用、输入隐藏 | ✅ | `agent-only` legacy:comparison-readonly-no-send；v21:sidebar-grouping（组徽标/无+）；既有检查 |
| V21-UI-13 | 多对话/多工作区 renderChatList 幂等、激活项、导入归组 | ⚠️ 部分 | `agent-only` v21:sidebar-grouping（多次 renderChatList 后一致）；导入归属由 legacy:export-import-roundtrip |

## 4. 缺陷清单

### 4.1 未修复（遗留，非阻断）

| ID | 级别 | 描述 | 处置 / 依据 |
|---|---|---|---|
| V21-OBS-1 | 低 | `src/assets/css/agent.css` 残留已退场元素的死样式：`.agent-workspace-firstrun*`（8 行）、`.send-options-*`（3 行）、`.agent-direct-badge`（1 行）共 12 行，无 DOM/功能影响 | 清理项，登记在 §4.2；不阻断（无 element 使用这些类，页面可正常） |
| V21-S1（安全评审建议，未处理） | 低 | 默认工作区路径不检查 Windows reparse point；grant 不含 path 快照（repair 换 path 后旧 grant 仍同 id） | 安全评审建议项，`agent-v2.1-notes.md` 明示「未处理，留待后续，本地同用户低优先」 |
| V21-S4（安全评审建议，未处理） | 低 | 文档残留：`AGENTS.md` 仍写 v2.0 的 firstrun/workspaceSkipped/noTools 描述与 305/26 旧数字；README 仍是 305/26；`agent-v2.1-workspace-sidebar-arch §2.3` effectiveWorkspaceId 无调用等 | docs 收口待 B5/文档负责人；本轮只补本验收报告与 §9.1（未改 AGENTS/README） |
| V21-A3 与评审建议有差 | 说明 | 安全评审建议「remove 后移默认工作区」（按 arch §3.6），已拍板决策为「移除工作区清 workspaceId 归未选择工作区」；实现按已拍板（`agent-v2.1-notes.md` V21-A3 记「按已拍板行为保持」） | 按已拍板为准；建议同步更新 arch 文案（S4 文档收口） |
| 测试覆盖缺口 | 提示 | V21-WS-2 两者全失败路径、V21-WS-6 伪造路径/重复目录、V21-UI-6 chip 菜单切换 E2E、V21-UI-10 跨组全选、V21-UI-13 导入归组独立断言未新增 | 见 §3 ⚠️，列后续补充建议 |

### 4.2 已修复并验证（本轮验收窗口内）

| ID | 描述 | 状态 / 验证 |
|---|---|---|
| V21-A1（安全评审应修） | `request-agent-permission-mode` 在 chats 为空时跳过 chat 存在/workspace 匹配校验，可被 saveChats([]) 绕过 | 已修复（始终要求 chat 存在且 workspaceId 匹配；无 workspaceId 旧对话不能凭 ws-default 兜底）。`agent-phase-b-security.test.js` 10 项（V21-A1 2 项）+ `agent-v2-acceptance` 辅助修改通过 |
| V21-A2（安全评审应修） | continuation_workspace_changed 对旧 run 无 workspace / 同 id 换 path 漏判 | 已修复（比较 id + 规范化 path；无 workspace 也算 changed）。`agent-loop.test.js` V21-A2 +2 通过；B4 `agent-only` v21:continuation-workspace-changed 通过 |
| V21-A3（安全评审应修） | removeWorkspace 非原子；与方案/拍板文案差异 | 原子性修复（先清 grant 后写 store，两 key 快照回滚，store_error）；行为按已拍板清 workspaceId。`agent-workspaces.test.js` +1 通过；B4 通过 |
| V21-S2 / V21-S3（建议，已处理） | rename 未拒 Unicode bidi 控制符；localStorage 解析无上限 | 已修复；“`agent-workspaces.test.js` +1 / `renderer-regressions.test.js` +1” 通过 |
| Phase B 遗留 D1/D2 | （上一轮）reload 清授权、header grant 字段 | 上一轮已修复；本轮 test:agent 48 全通过（含 a2:reload-revokes-full-auto） |

**未发现新的未修复产品级缺陷。** 上述未修复项均为低优先清理/文档/建议项，不阻断 v2.1 验收。

## 5. 与 v2.0 基线的差异

| 指标 | v2.0 定稿（B4） | v2.1 客户端初稿 (1:50) | v2.1 最终（含 B4） | 差异说明 |
|---|---:|---:|---:|---|
| Jest suites / tests | 26 / 305 | 27 / 308 | **28 / 319** | v2.1 − stream 12→11（−1）、stream-regressions 14→10（−4）、renderer-regressions 25→28（+3）、agent-phase-b-security 8→10（+2）、agent-loop 35→37（+2）、agent-workspaces 0→6（+6）、agent-v2.1 验收 0→6（+6）等；净 +14 |
| `test:electron` | 60 | 60 | **60** | 无变化（只加默认目录 env；60 项断言保持） |
| `test:agent` | 48 + 3 | 48 + 3 | **48 + 3** | 名称不变（a1/a3 三项重写、a2 段删 workspace 特例） |
| `test:stress` | 7 + 1 | 7 + 1 | **7 + 1** | 无变化 |
| `test:agent-only` | 15 | 15 | **24** | B4 新增 9 项 v21:* checks |
| 删除并登记 | 22 (v2.0 台账) | + stream 直答 2 条 / stream-reg 10 / agent-permissions 1 等（见 §9） | 同 | 见 `docs/test-change-log-v2.md` §9/§9.1 |

**关键差异**：v2.1 删除直答前通道（`stream.js` 的 `handleDirectAnswerRequest` 与 `direct:true` 分流）与其 2+10 条旧测试 → 改写为 modelTransport 直测 10 条；`agent-v2-acceptance` A1 2 条方向反转为「direct:true 被忽略仍走 Agent」；`agent-only.cjs` 15→24 项（原 15 中 3 改名/重写 + 新增 9）；新增 `agent-workspaces.test.js` 6 与 `agent-v2.1-acceptance.test.js` 6。

## 6. 结论

- **v2.1 B4 独立验收结论：通过。** 五条验收命令全绿：`npm test` 28/319、`test:electron` 60、`test:agent` 48+3、`test:stress` 7+1、`test:agent-only` 24；v2.1 退场项 grep 0 残留（除 12 行死 CSS，已列低优先清理）。
- 覆盖：默认工作区 bootstrap/不可移除、侧边栏分组与排序、折叠持久化、组内新对话/空白复用、添加工作区→新对话、重命名/移除（清 workspaceId→未选择工作区）、旧无工作区与旧对比分组、Ctrl+N、直答退场、`continuation_workspace_changed` 均经独立测试通过。
- **未发现新的未修复产品级缺陷。** 遗留：CSS 死样式 12 行、AGENTS/README 文档残留（V21-S4）、V21-S1 建议未处理、若干 ⚠️ 覆盖缺口（§3）——均非阻断，列后续处理。
- 验收窗口内安全评审 V21-A1/A2/A3 与 S2/S3 的修复已由客户端测试 + B4 独立测试验证通过。
