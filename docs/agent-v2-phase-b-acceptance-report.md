# Agent v2 Phase B（纯 Agent 化）B4 独立验收报告

- 报告时间：2026-12-16 01:12（Asia/Shanghai）
- 报告人：测试工程师
- 依据：`docs/agent-only-direction-arch.md` §3.5 / §4.1 / §5.1、`docs/test-change-log-v2.md`（定稿 v1.0）、`docs/reviews/security-review-v2-phase-b.md`
- 运行环境：Windows 11 10.0.26300 x64，Node v24.13.0，Electron 43.2.0，Jest 30.x；Electron 系命令均先清除 `ELECTRON_RUN_AS_NODE`
- git 基线：`0f6c5da` + 未提交改动（B1+B2+B3 与 Phase B 安全评审修复；未 commit）
- 约束：测试工程师本轮只改测试与文档（新增 `test/electron/agent-only.cjs`、`test/unit/agent-v2-phase-b-acceptance.test.js`，更新 `docs/test-change-log-v2.md`、本报告、`AGENTS.md`/`README.md` 的基线数字），**未改 `src/`、未改 `package.json`、未 git commit**。
- 说明：B4 验收期间客户端开发并行落地了 Phase B 安全评审修复（PB-B1 阻断项 + PB-A1..A6 + PB-S1..S3）及对应测试；本报告以 **2026-12-16 01:12 最终快照** 为准。

## 1. 测试结果

| 命令 | 退出码 | 结果 | 耗时（墙钟） |
|---|---|---|---|
| `npm test -- --ci` | 0 | **26 suites / 305 tests 全通过**（Jest 5.046s） | 6.60s |
| `npm run test:electron` | 0 | **60 checks（上报口径）全通过**；实际断言 63 条（53 内部 + 10 外部） | 3.87s |
| `npm run test:agent` | 0 | **main 48 + crash 1 + verify 3 全通过**；`notImplemented:[]`，`failures:[]` | 19.91s |
| `npm run test:stress` | 0 | **long-text 7 + agent-stress 1 全通过**（最大输入/输出各 500 万字符；agent-stress 50 步/50 请求/10 万字符） | 26.84s |
| `npx electron test/electron/agent-only.cjs`（B4 新增） | 0 | **15 checks 全通过** | 4.29s |

### 全仓 grep 验收（`src/` 全部 `.js/.html/.css`）

| 检查项 | 命中数 | 结论 |
|---|---:|---|
| `chat.mode` | 0 | 无分支残留 |
| `request.mode` / `requestData.mode` | 0 / 0 | 无 mode 分发 |
| `isAgentChat` | 0 | 无模式门控 |
| `handleStreamRequest` | 0 | 旧普通聊天入口已删 |
| `canUseAgentMode` | 0 | 旧互斥函数已删（功能已删） |
| `isComparisonStream` / `selectedComparisonModels` / `enabledMcpServerIds` | 0 / 0 / 0 | 旧对比/旧 MCP 工具盒状态已删 |

允许保留的兼容项（已核对）：`chat.js` 的 `isComparisonMode` / `comparisonModels` / `comparisonModelId` 仅用于旧对比只读渲染与 `normalizeChatShape`；`loop.js` / `session.js` / `agent.js` / `requests.js` 的 `mode:'agent'` 仅作 run header / 消息内部兼容标记（非请求分发分支）。B4 新增单测 `agent-v2-phase-b-acceptance.test.js` 对上述门禁做了自动化断言（扫描 `src/**/*.js|html|css` + 根 `index.html`）。

## 2. 本轮新增/修改的测试资产

### 2.1 新增 `test/electron/agent-only.cjs`（B4 独立验收 · 真实 preload/IPC + 隐藏 BrowserWindow + loopback HTTP 夹具 + 临时 userData/双工作区 · 15 checks）

| # | 检查名 | 覆盖点 |
|---|---|---|
| 1 | `ui:no-mode-switch-no-comparison-entry` | DOM 无模式开关/模式按钮/对比入口/对比模型弹窗；保留直答发送下拉 |
| 2 | `legacy:comparison-readonly-no-send` | 旧对比会话 normalize 为 `legacyComparison`、旧字段保留、2 列只读渲染、输入区隐藏、不可发送（无 IPC 载荷） |
| 3 | `legacy:plain-v125-continue` | v1.2.5 普通会话可读；未选工作区发送被拦截；`Agent.selectWorkspace` 后继续发送走 Agent 默认路径（无 mode、带 tools、新 run） |
| 4 | `legacy:chat-mode-v130-continue` | v1.3.0 `chat.mode:'chat'` 字段被忽略、继续走 Agent 默认路径；旧字段保留 |
| 5 | `default:ui-send-no-mode` | 新对话 UI 发送：请求无 `mode`、带 `workspaceId/permissionMode/modelCapabilities/agentRunRefs`；2 次模型请求、工具定义、role:tool 回填 README |
| 6 | `default:run-steps-and-no-mode-chat` | run JSONL（run-header 含 `permissionMode` 与 grant 字段、tool-call/result、run-end completed）；新对话不写 `chat.mode`；assistant 带 `agent.runId` 摘要；UI 步骤/工具卡片 |
| 7 | `legacy:agent-v130-history-continue` | 重载后旧 Agent 会话（`chat.mode:'agent'` + agent 摘要 + run 文件）重建步骤/卡片；续发请求带 `agentRunRefs`，请求体含上一 run 的 assistant `tool_calls` 与 `role:'tool'` 结果 |
| 8 | `direct:ui-entry-and-badge` | 发送下拉直答：`direct:true`、无 `mode`/`workspaceId`/`agentRunRefs`；单轮无 tools/tool_choice/stream 字段；无新增 run 文件、无 agent-event；直答徽标、无步骤卡/工具卡 |
| 9 | `default:legacy-mode-field-ignored` | 真实 IPC 发送 `mode:'chat'` 字段仍走 Agent 默认路径（带 tools/tool_choice、agent-run-start、run 文件 +1） |
| 10 | `workspace:first-screen-and-no-tools` | 未选工作区发送被拦截；「仅对话」→ `workspaceSkipped` → `noTools:true` → 模型请求无 tools/tool_choice、系统提示无 Agent 指引；`agent-run-start.noTools` |
| 11 | `permission:readonly-write-denied` | UI 切 readonly → 主进程生效；`write_file` 直接 `permission_mode_denied`（无审批事件/无 approval-request 记录、不落盘、回填模型、run 继续完成） |
| 12 | `permission:full-auto-workspace-scoped-and-switch-clears` | PB-B1：UI 确认授权 full-auto 绑定 workspace1；同一 chatId 换 workspace2 请求 full-auto → 收紧 standard + `permission_mode_unavailable`、写文件仍弹审批、deny 不落盘、无 auto_full；切换对话后旧对话 grant 清除（主进程 + 本地） |
| 13 | `legacy:export-import-roundtrip` | 导出 `schemaVersion:2`、不导出 `permissionMode`、保留旧对比字段；导入旧 JSON（含恶意字段）剥离 `permissionMode/workspaceSkipped/mcpServerIds` 与未注册 `workspaceId`、保留已注册 `workspaceId`、旧对比标只读、agent 摘要保留、持久化 store |
| 14 | `legacy:imported-agent-run-ref-missing` | 导入的 Agent 会话缺 run 文件 → `run_ref_missing` notice、退化为旧最终文本历史、仍可继续 |
| 15 | `no-leaks` | 无渲染器脚本错误、无残留 `activeStreamControllers` |

> 运行方式：`npx electron test/electron/agent-only.cjs`（脚本自动清除/重启 `ELECTRON_RUN_AS_NODE`）。**未加入 `package.json` scripts**（本轮约束不改 `package.json`）；建议 B5 补 `"test:agent-only": "electron test/electron/agent-only.cjs"`。

### 2.2 新增 `test/unit/agent-v2-phase-b-acceptance.test.js`（B4 独立验收 · 5 项）

1. 静态门禁：`src/` 无 `chat.mode` / `request.mode` / `requestData.mode` / `isAgentChat` / `handleStreamRequest` / `canUseAgentMode` / `isComparisonStream` / `enabledMcpServerIds` / `selectedComparisonModels` / `state.isComparisonMode` 残留；允许的兼容读与内部标记保留；DOM 无模式开关/对比入口、保留直答下拉。
2. `normalizeChatShape/normalizeChats`：旧对比幂等标 `legacyComparison`、旧字段不删；PB-S1（仅 `isComparisonMode:true` 或消息带 `comparisonModelId` 也标只读）；v1.2.5/v1.3.0 普通会话不误标、不写 mode；缺 `messages` 补空数组。
3. `prepareChatsForExport`：`schemaVersion:2`、保留旧对比/旧字段、不导出 `permissionMode`（PB-A5/S3）。
4. `sanitizeImportedChat`（PB-A5）：导入剥离 `permissionMode/workspaceSkipped/mcpServerIds`；仅保留已注册 `workspaceId`；旧对比标只读。
5. 权限模块：`canUseAgentMode` 已删（功能已删）；三档权限常量与 `evaluatePermissionMode`（readonly 白名单拒绝、full-auto 仅 3 个内置写工具、MCP 不自动放行）仍按设计工作。

### 2.3 对既有测试的补强（测试工程师本轮）

- `test/electron/agent-loop.cjs` → `a4:full-auto-still-asks-mcp`：新增 run header `permissionModeGrantId` / `permissionModeConfirmedAt` 非空断言（验证 Phase A 报告 D2 已修复）。
- `test/electron/long-text-stress.cjs`：7 个 case 改走 Agent 默认路径后，原「截断」状态断言被去掉；B4 补回 5 个输出上限 case 的 `message.warning` 含「输出长度上限」断言（修复审核发现的断言放宽）。
- `AGENTS.md` / `README.md`：按 B4 定稿回填测试基线数字（305/26、60 checks/63 断言、48+3、7+1）并登记 `agent-only.cjs` 运行方式。

### 2.4 客户端开发本轮测试改动（B4 审核通过，详见 `docs/test-change-log-v2.md` §3/§6）

- 改写 20 条（直答入口 / 单轮化 / Agent 终态语义 / no-mode 契约）；删除 11 条（stream-regressions MCP 两轮 7、renderer-regressions 对比 3、agent-permissions `canUseAgentMode` 1），均有原因与替代覆盖。
- 新增 16 条：stream-regressions 1、renderer-regressions 4、ipc 1、agent-loop 2（PB-B1/PB-A6）、`agent-phase-b-security.test.js` 8（PB-A1/A2/A3/A4/B1）。
- renderer-smoke：删 10 项对比检查、新增 9 项（去 mode/对比入口/旧对比只读/Agent stop）、适配 3 项；外部断言 7→10。
- long-text-stress：删 `comparison` case；7 项改走 Agent 默认路径（`workspaceSkipped`/noTools）。
- agent-loop.cjs：`ui-real-renderer`/`m3:recovery-banner-expired-continue` 去 mode 断言；`a4:full-auto-still-asks-mcp` 补 `saveChats()` 配合 PB-B1 校验。

## 3. 覆盖矩阵（按草案 §6 验收点）

| 编号 | 验收点 | 状态 | 证据 |
|---|---|---|---|
| A1 | 默认→Agent、`direct:true`→直答、旧 mode 字段忽略 | ✅ | `ipc.test.js` 新测试；`agent-only` #9；`agent-m1` AC1 改写 |
| A2 | 渲染层单一请求 shape（无 mode，带 workspaceId/permissionMode/modelCapabilities/agentRunRefs） | ✅ | `renderer-regressions` 新测试；`agent-only` #5 |
| A3 | 真实链路默认 Agent 多步循环、run/步骤/卡片、新对话不写 mode | ✅ | `agent-only` #5/#6；`agent-loop.cjs` 全量 48 项 |
| A4 | 静态门禁：旧 mode 分支/旧入口/旧互斥函数 0 残留 | ✅ | `agent-v2-phase-b-acceptance` 静态门禁 + grep |
| A5 | UI 无模式开关/对比入口；默认即 Agent；旧 `mode:'chat'` 可继续 | ✅ | `agent-only` #1/#4；`renderer-smoke` 新检查 |
| A6 | 直答凭据口径 `resolveStoredProvider`、忽略 endpoint/apiKey | ✅ | `stream.test.js` 改写；`agent-v2-acceptance` A1 |
| A7 | Agent 每步独立识别 SSE/JSON（两步间格式切换） | ⚠️ 未单独新增 | 旧两轮用例已删；单轮格式检测由 `stream-regressions` #13 覆盖（建议后续补 E2E） |
| B1 | 直答单轮无 tools/stream 字段、无 run/步骤/审批/agent-event、徽标 | ✅ | `stream.test.js`/`stream-regressions`/`agent-v2-acceptance` A1；`agent-only` #8；`agent-loop.cjs` a1 |
| B2 | 发送下拉/Alt+Enter 只发一次直答；直答消息可作普通历史 | ✅ | `agent-loop.cjs` a1；`agent-only` #8 |
| B3 | 旧 stream 回归改直答后全绿；long-text 7 项全绿 | ✅ | `stream.test.js` 12、`stream-regressions` 14、`long-text-stress` 7 |
| B4 | 直答输出参数名等价断言 | ✅ | `stream-regressions` #10–11 |
| B5 | 直答携带 mcpServerIds/tools/agent/permissionMode 被忽略 | ✅ | `stream.test.js`；`agent-loop.cjs` `a1:direct-ignores-mcp-and-endpoint` |
| B6 | 直答长文本/上下文提示 | ⚠️ 部分 | 直答单测覆盖长文本解析机制；E2E 长文本压力走 Agent 默认路径（观察项） |
| C1 | 默认 standard：写/命令弹审批、只读自动 | ✅ | `agent-v2-acceptance` A2；`agent-loop.cjs` M2/A2 |
| C2 | readonly：写/命令/MCP 直接 `permission_mode_denied`，白名单 | ✅ | `agent-v2-acceptance`；`agent-permissions`；`agent-only` #11 |
| C3 | full-auto：主进程授权、仅 3 内置写工具、MCP 仍 ask、无 workspace 不可选、切回 standard 立即生效、reload/重启回 standard、PB-B1 工作区绑定/切对话失效 | ✅ | `agent-v2-acceptance` A2；`agent-phase-b-security`；`agent-loop.cjs` a2/a4/`a2:reload-revokes-full-auto`；`agent-only` #12 |
| C4 | run header/permission-mode 记录/summary/get/list 可读 permissionMode + 过滤 + grant 字段（D2） | ✅ | `agent-v2-acceptance`；`agent-loop.cjs` a4 header 断言；`agent-only` #6 |
| C5 | 无 mode 请求仍携带 permissionMode | ✅ | `agent-only` #5（standard）、#12（full-auto 字段被收紧） |
| D1 | 新对话未选工作区不能发；第一屏选择/仅对话 | ✅ | `agent-loop.cjs` a3；`agent-only` #10；`renderer-smoke` |
| D2 | 「仅对话」→ noTools → 无 tools/无 Agent 指引；幻觉 tool_calls 硬 guard | ✅ | `agent-loop.cjs` `a3:no-tools-guard`；`agent-only` #10；`agent-v2-acceptance` A3 |
| D3 | 旧对话无 workspace 提示；`workspace_required` 不变 | ✅ | `agent-loop.cjs` a3；`agent-v2-acceptance` A3；`agent-only` #3 |
| D4 | 无工作区发送兜底路径 | ✅ | `agent-loop.cjs` `no-workspace` |
| E1 | MCP 命名空间/ask/allow/close/复用/拒绝/超时/取消 | ✅ | `agent-v2-acceptance` A4；`agent-loop.cjs` a4×6 |
| E2 | 按对话 mcpServerIds 选择；旧全局不生效；未知 id 不 spawn | ✅ | `agent-loop.cjs` `a4:mcp-chat-selection`；`agent-v2-acceptance` |
| E3 | save-settings 不可改 mcpServers；PB-A4 省略/伪造也保留 | ✅ | `agent-loop.cjs` `a2:save-settings-mcp-servers-ignored`；`agent-phase-b-security` PB-A4 |
| E4 | MCP 命名冲突/超长/描述与结果不可信（PA-A5/A6） | ✅ | `agent-mcp-bridge.test.js` |
| E5 | MCP 连接中取消、两步间格式切换 | ⚠️ 未新增 | 旧 stream 两轮用例已删；A4/`agent-mcp-bridge` 覆盖生命周期与取消（建议后续补） |
| E6 | full-auto 下 MCP 仍 ask、readonly 直接拒 | ✅ | `agent-loop.cjs` a4 full-auto；`agent-permissions` |
| F1 | v1.2.5 普通会话可读可续 | ✅ | `agent-only` #3；`agent-m1` initStore 兼容 |
| F2 | v1.3.0 `chat.mode:'chat'` 忽略 mode 可续 | ✅ | `agent-only` #4 |
| F3 | v1.3.0 Agent 会话历史重建、续发 transcript、缺 run 文件降级 | ✅ | `agent-only` #7/#14；`agent-loop.cjs` M3 用例 |
| F4 | 旧对比只读不可发送、旧字段保留、导出原样 | ✅ | `agent-only` #2/#13；`renderer-smoke` 新检查；`renderer-regressions` |
| F5 | 旧导出/导入（无 schemaVersion）接受 + normalize + PB-A5 剥离 | ✅ | `agent-only` #13；`agent-v2-phase-b-acceptance`；`renderer-regressions` 新测试 |
| F6 | 导入带 full-auto 只作展示、主进程无授权 → standard | ✅ | `agent-v2-acceptance`「重启/重新加载回 standard」；`agent-only` #13（permissionMode 被剥离） |
| G1 | 五条命令全绿 | ✅ | §1 |
| G2 | 基线数字回填并同步 AGENTS/README | ✅ | 本报告 + `AGENTS.md` / `README.md` 已更新（B4 定稿） |
| G3 | 无新增 test.skip；旧符号 0 分支；comparison 仅 legacy；canUseAgentMode 已删 | ✅ | 静态门禁单测；grep |
| G4 | 真实启动冒烟 | ⚠️ 部分 | `agent-only.cjs` 真实 preload/IPC 隐藏窗口链路；未做人工可见窗口/打包版走查 |

## 4. 缺陷清单

### 4.1 已修复并验证（Phase A 遗留 + Phase B 安全评审）

| 编号 | 问题 | 状态 | 验证 |
|---|---|---|---|
| D1（Phase A · 中） | 窗口 reload 后主进程 full-auto 授权未清空，自报 `permissionMode:'full-auto'` 可复用跳过审批 | **已修复**（`ipc.js` 在 `did-finish-load`/`did-start-navigation`/`render-process-gone` 调 `clearAllPermissionStates` + 清 token） | `agent-loop.cjs` `a2:reload-revokes-full-auto` 通过；`agent-only` #12 切换对话清除通过 |
| D2（Phase A · 低） | run-header JSONL 缺 `permissionModeGrantId`/`permissionModeConfirmedAt` | **已修复**（`session.js` `createRun` header 落两字段） | `agent-loop.cjs` a4 新增 header 断言通过；`agent-only` #6 通过 |
| PB-B1（Phase B 安全评审 · 阻断） | full-auto grant 只绑 chatId 不绑 workspace、切/删对话不清除、UI 跨对话全局回退 | **已修复**（`permissionState` 绑 `workspaceId` + `getEffectiveAuthoritativeState`；`request-agent-permission-mode` 校验 chat/workspace；token 消费时才 grant；`save-chats` 删除清 grant/token；`switchChat` 清旧对话授权；`getPermissionMode` 去掉全局回退） | 客户端 `agent-phase-b-security.test.js`（PB-B1 3 条）+ `agent-loop.test.js` PB-B1 + `renderer-regressions` PB-B1；**B4 独立**：`agent-only` #12 真实链路（跨工作区降级为 standard + notice + 仍需审批、切换对话清除）通过 |
| PB-A1/A2/A3/A4/A5/A6/S1/S3（Phase B 安全评审 · 应修/建议） | 测试后门、reload 竞态、确认文案、mcpServers 清空、导入未清理、noTools 续跑重跑只读工具、旧对比判定放宽、落盘残留 permissionMode | **已修复**（验收窗口内落地） | 客户端 `agent-phase-b-security.test.js` 8 条、`agent-loop.test.js` PB-A6、`renderer-regressions` PB-A5、`agent-loop.cjs` `a2:save-settings-mcp-servers-ignored`；**B4 独立**：`agent-v2-phase-b-acceptance`（PB-A5/S1/S3 静态+单测）、`agent-only` #13（导入剥离/导出不带 permissionMode）通过 |

> Phase B 安全评审的最终放行结论属安全工程师/Chief 复核范围；本报告仅确认上述修复在 B4 测试口径下通过。

### 4.2 未修复 / 遗留观察（非阻断，已登记 `docs/test-change-log-v2.md` §6）

1. **【低 · 测试口径】** `renderer-smoke.cjs` 外部断言由 7 条增至 10 条，但 `passed = checks + 7` 仍按 +7 上报（上报 60，实际断言 63）。断言本身未削弱；建议后续改为实际计数。
2. **【低 · 测试覆盖】** `long-text-stress.cjs` 7 个 case 按客户端开发方案改走 Agent 默认路径（`workspaceSkipped`/noTools），而非架构 §4.1 建议的「直答通道压力回归」；直答长文本 E2E 压力未单列（直答单测覆盖解析机制）。B4 已补回输出上限 warning 断言。
3. **【提示 · 覆盖缺口】** A7 / E5：旧两轮用例删除后，「Agent 两步间 SSE/JSON 格式切换」「MCP 连接中取消」暂无等价 Agent 用例；已登记待补。
4. **【提示 · 工程】** `test/electron/agent-only.cjs` 未加入 `package.json` scripts（本轮约束不改 `package.json`）；建议 B5 补 `"test:agent-only"`。
5. **【提示 · 未验证】** 打包版原生确认弹窗外观/默认焦点、可见窗口人工走查、深浅主题截图、安装包/升级未验证（自动化走隐藏窗口；PB-A1 单测确认打包版不可跳过原生确认）。
6. **【提示 · 行为变化】** v2 统一 Agent 终态后，Agent 消息 `status` 仅 `complete/error/cancelled`；输出长度上限与未提供完成标记由 `warning` 表达（直答通道仍保留 `truncated`/`interrupted`）。B5 发布说明应写明。
7. **【提示 · 清理】** `agent-stress.cjs`、`agent-m1-acceptance`、`agent-v2-acceptance` 等部分测试仍发送 `mode:'agent'` 字段（已被忽略、无断言依赖）；如追求完全 no-mode 契约可在后续清理。

**未发现未修复的产品级缺陷（B4 验收范围内）。**

## 5. 与 v1 / v2 基线差异说明

| 指标 | v1.2.5 基线 | v1.3 / Phase A 结束 | v2 Phase B 定稿 | 差异说明 |
|---|---:|---:|---:|---|
| Jest suites / tests | 12 / 131 | 24 / 295 | **26 / 305** | 原 295 = 264 未改 + 20 改写 + 11 删除；新增 21（客户端开发 16 + B4 独立验收 5） |
| `test:electron`（renderer-smoke） | 61 | 61 | **60 上报 / 63 断言** | 删 10 项对比检查、新增 9 项（去 mode/对比入口/旧对比只读/Agent stop）、适配 3 项；外部断言 7→10（上报口径仍 +7） |
| `test:agent`（agent-loop） | —（v1 后新增） | 48 + 3 | **48 + 3** | 检查名不变；3 处断言去 mode 适配 + 2 条 header grant 断言（B4）；`a2:reload-revokes-full-auto` 由失败转通过（D1 修复） |
| `test:stress`（long-text + agent-stress） | 8 | 8 + 1 | **7 + 1** | 删除 1 个 `comparison` case；7 项改走 Agent 默认路径并适配终态语义 |
| `test:agent-only`（新） | — | — | **15** | B4 新增真实链路独立验收（默认路径/直答/首屏/权限/旧数据/导出导入） |
| 删除并登记条目 | — | — | **22** | Jest 11（stream-regressions 7、renderer-regressions 3、agent-permissions 1）+ renderer-smoke 10 + long-text-stress 1；逐条见 `docs/test-change-log-v2.md` §3 |
| 静态门禁 | — | — | **0 残留** | `chat.mode`/`request.mode`/`isAgentChat`/`handleStreamRequest`/`canUseAgentMode` 等 9 类符号 0 命中 |

基线数字已按 B4 定稿写入 `AGENTS.md` 与 `README.md`；v2 测试总账见 `docs/test-change-log-v2.md`（定稿 v1.0）。

## 6. 结论

- **B4 独立验收结论：通过。** 四条既定命令（`npm test` / `test:electron` / `test:agent` / `test:stress`）全部通过；新增 `agent-only.cjs` 15 项真实链路独立验收通过；全仓静态门禁 0 残留；测试台账逐条登记且数字对平（295 → 305；删除 22 条均已登记）。
- **Phase A 遗留 D1/D2 已修复并回归验证**；验收窗口内落地的 **Phase B 安全评审修复（PB-B1 阻断项等）** 在 B4 独立测试与客户端测试下均通过。
- **未发现未修复的产品级缺陷。** 遗留项均为测试口径/覆盖建议/未验证项（§4.2），不阻断 B4；建议 B5 更新发布说明（含 Agent 终态语义变化）、补 `test:agent-only` npm script、并安排打包版人工走查。
