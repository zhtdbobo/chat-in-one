# chat-in-one v2.1.1 独立验收报告（凭据/配置契约 S1 + MCP 可用性 + 安全评审修复）

- 日期：2026-12-16
- 验收人：测试工程师（独立验收）
- 项目：`D:\Program\Compiler\GitFile\chat-in-one`
- 代码基线：`c21db8f`（v2.1.0）+ v2.1.1 未提交工作树（含 #W52 初版、安全评审 v2.1.1 修复 #W56、UI 走查修复 M-01~M-06）
- 环境：Windows 11 10.0.26300 / Node v24.13.0 / Electron 43.2.0
- 依据：`docs/agent-v2.2-mcp-external-dsh.md` §3.2、§3.6；`docs/agent-v2.2-model-integration-dsh.md` §3.2 A、§5 S1；`docs/agent-v2.1.1-notes.md`；`docs/reviews/security-review-v2.1.1.md`；`docs/reviews/ui-v2.1.1-review.md`；`docs/test-change-log-v2.md` §12/§13
- 范围说明：本轮验收对象是**当前未提交工作树**（含并行完成的安全评审修复与 UI 走查修复），非单一 #W52 快照；未做打包版安装/升级与人工走查。

## 1. 结论

**通过（有 3 项未修复的低优先问题，不阻断发布）。**

- 五条验收命令全部通过：`npm test` 31 套件 / 363 项；`test:electron` 60；`test:agent` main 48 + crash 1 + verify 3；`test:stress` 7 + 1；`test:agent-only` 27。
- 安全评审 v2.1.1 的 **2 阻断 + 4 应修**全部修复并经独立验收验证：V211-B1（探活原生确认）、V211-B2（apiKeyEnv 禁用）、V211-A1（cwd/控制字符）、V211-A2（探活关闭预算）、V211-A3（provider id 不可变）、V211-A4（先脱敏后截断 + 编码变体 + Agent 主链路脱敏）。
- 建议项 V211-S1（审批/事件/run 记录 displayArgs 限长）、V211-S2（structuredContent 2MB 上限）已修复并独立验证；V211-S3 的 `get-settings` provider 白名单、V211-S4 的导出白名单已验证（其余部分按 notes 决策保留为遗留）。
- 未发现未修复的阻断/应修级缺陷；发现 3 个低优先问题（§4.2），均已给出可复现步骤，建议后续修复。
- 客户端开发对既有测试的改动**合理**：无删除测试文件/用例、无 `test.skip`/`only`，删除行仅为 mock/期望随契约更新，断言总体变严，未发现放宽断言（§5）。

## 2. 验收命令结果（2026-12-16 03:18:31 最终快照，执行前清除 `ELECTRON_RUN_AS_NODE`）

| 命令 | 结果 | v2.1.0 定稿基线 | 差异 |
|---|---|---|---|
| `npm test` | **31 suites / 363 tests passed**（exit 0） | 28 / 319（UI 修复后 29 / 325） | +2 套件 / +44 项（见 §6 说明） |
| `npm run test:electron` | **60 passed**（exit 0） | 60 | 0 |
| `npm run test:agent` | **main 48 + crash 1 + verify 3**（exit 0） | 48 + 1 + 3 | 0 |
| `npm run test:stress` | **7 + 1（agent-stress）**（exit 0） | 7 + 1 | 0 |
| `npm run test:agent-only` | **27 passed**（exit 0；24 → 27，含本轮新增 3 项） | 24 | +3 |

363 项构成：v2.1 定稿 319 + UI 走查修复测试 6 + v2.1.1 初版 12 + 安全评审修复 6 + 独立验收 `agent-v2.1.1-acceptance.test.js` 20。agent-only 27 = v2.1 的 24 + 本轮独立验收 3（`v211:mcp-crud-confirm-probe-selector`、`v211:mcp-loop-same-name-isolation-approval`、`v211:provider-contract-export-and-error-redaction`）。

## 3. 关键 grep 验收

| 检查项 | 结果 |
|---|---|
| 新 MCP IPC 通道全部 `handleTrusted`（`list-mcp-servers` / `save-mcp-server` / `delete-mcp-server` / `set-mcp-server-enabled` / `probe-mcp-server` / `test-mcp-server`） | 6 个通道均以 `handleTrusted(...)` 注册；无裸 `handle(` 注册 |
| 原生确认调用点 | `confirmMcpLocalCommand` 3 处：保存/编辑（`ipc.js:519`）、启用（549）、探活（579）；无跳过开关 |
| `apiKeyEnv` | 仅存在于 `providerSchema.js` 拒绝分支（`api_key_env_forbidden`）与 `settings.js` 导入 `delete p.apiKeyEnv`；`store.js` 无环境变量后备；`PROVIDER_FIELDS` 不含 `apiKeyEnv` |
| `mcpToolPolicy` | 仅 `store.js` 默认值/归一化/迁移清理（无读取）；`agent.js` 无；主进程无读取点 |
| 导出 `export-providers-to-file` | 无 `resolveApiKey(` / `unprotectApiKey(` 调用；按 `PROVIDER_FIELDS` 白名单输出并 `delete r.apiKey` |
| `redactSecrets` 接入点 | `ipc.js` 7 处、`modelTransport.js` 3 处、`loop.js` 2 处、`providerSchema.js` 定义/导出；`test-provider-connection`/`summarize-chat` 先脱敏后截断 500/800 |
| `preload.js` 暴露 | `listMcpServers` / `saveMcpServer` / `deleteMcpServer` / `setMcpServerEnabled` / `probeMcpServer` / `testMcpServer` |
| v2.1 退场门禁未回归 | `src/`（不含 vendor）中 `direct:true` / `handleDirectAnswerRequest` / `send-option-direct` / `send-options-btn` / `startDirectSend` / `agent-direct-badge` 均 0 命中；旧 `id="new-chat-btn"` 0 命中（`new-chat-btn` 子串仅命中 `#agent-workspace-new-chat-btn`） |

## 4. 覆盖矩阵与缺陷清单

### 4.1 覆盖矩阵（独立验收用例均通过）

| # | 验收点 | 独立验收用例 | 结果 |
|---|---|---|---|
| 1 | provider 字段白名单/未知字段丢弃/端点规范化/密钥加密存储/get-settings 只回 `__MASKED__`+`hasKey` | unit `save-settings：白名单…`；E2E `v211:provider-contract-export-and-error-redaction` | 通过 |
| 2 | provider 校验边界（protocol/name/空 id/重复 id/apiKeyEnv/endpoint/类型） | unit `save-settings：非法 provider 字段…` | 通过 |
| 3 | `__MASKED__` 同源恢复；换 host 必须重输（`__MASKED__`、空串、省略 key 均不能绕过）；新 key 重新加密；同 host 清空 key 允许 | unit `save-settings：__MASKED__ 同源恢复…`；E2E provider | 通过 |
| 4 | V211-A3 provider id 不可变：改名/同单删旧建新拒绝，先删后增允许 | unit `V211-A3：已有 provider id 不可改…`；E2E provider | 通过 |
| 5 | V211-B2 apiKeyEnv 禁用：save 拒绝；遗留存储值不参与解析；get-settings 剥离；空串丢弃 | unit `V211-B2：apiKeyEnv 仅主进程禁用…`；E2E provider | 通过 |
| 6 | 导出默认不含明文 apiKey（白名单输出，不含 `__MASKED__`/`hasKey`/`apiKeyEnv`/未知字段；取消/空列表） | unit `导出默认不含明文 apiKey…`；E2E provider | 通过 |
| 7 | 错误脱敏：明文/URL 编码/URLSearchParams/JSON 转义；截断边界先脱敏后截断；test/summarize/fetch；Agent `stream-error` 与 run JSONL | unit `错误脱敏：…` + `redactSecrets` 断言；E2E provider（真实 Agent 401 回显 key） | 通过 |
| 8 | MCP schema：旧 args 逗号字符串只读归一、serverName 派生/去重、白名单公开视图、serverName/args/name/transport 校验、V211-A1 控制字符与 cwd 存在绝对目录校验 | unit `schema：…` | 通过 |
| 9 | MCP manager：保存/编辑/删除/禁用写回 store，删除与禁用清 `chat.mcpServerIds`，未知 id `not_found` | unit `manager：…` | 通过 |
| 10 | MCP IPC CRUD + 原生确认：保存/编辑/启用/探活均确认；默认取消（`defaultId/cancelId=1`）；展示完整 command+args+cwd+「用户权限/不经沙箱」；取消不落盘、不 spawn；未知字段/env 丢弃 | unit `list-mcp-servers / save-mcp-server…`、`set-mcp-server-enabled…`、`probe-mcp-server…`；E2E `v211:mcp-crud-confirm-probe-selector` | 通过 |
| 11 | V211-B1 探活全路径确认：草稿/已存/禁用 id 取消均返回 `confirm_cancelled` 且 `probeMcpServer` 未调用；校验失败不弹确认 | unit `probe-mcp-server…`；E2E crud | 通过 |
| 12 | 探活：真实 stdio spawn 返回工具名/延迟、草稿不落盘、已存 id 状态 available/unavailable、`test-mcp-server` 别名、V211-A2 挂起超时在预算内返回 | unit `probe-mcp-server…`；E2E crud | 通过 |
| 13 | V211-A1 cwd 真正传给 `StdioClientTransport`（子进程 `process.cwd()` 一致） | unit `V211-A1：cwd 真正传给…` | 通过 |
| 14 | 按对话选择器：仅启用服务器、默认不全选、勾选写 `chat.mcpServerIds` 并持久化、徽标计数、未知 id 过滤、旧对比隐藏、禁用清引用并显示空态、Esc 关闭（M-05） | E2E crud | 通过 |
| 15 | 设置页 MCP 列表渲染、已保存服务器「测试连接」结果保留（M-02）、表单 label `for` 与 `role=status/aria-live`（M-06） | E2E crud | 通过 |
| 16 | 跨服务器同名工具保留（两台服务器 `search` 均出现，命名空间 `mcp__ns_a__search`/`mcp__ns_b__search` 不同且分别可调用）；同服务器重复保留首个 + 告警 | unit `两台服务器同名 search…`（真实 stdio）；E2E `v211:mcp-loop-same-name-isolation-approval` | 通过 |
| 17 | per-server 失败隔离：单台失败不影响其余工具；`mcp_server_unavailable` 按服务器 notice（事件 + run JSONL） | unit `per-server 失败隔离…`；E2E loop | 通过 |
| 18 | MCP 进入真实 Agent 循环：审批事件 `source:'mcp'`/`risk:'mcp'`/`target.serverName`，run 记录 `permission:'ask'`、`allow_once`；工具结果来自真实 MCP 子进程 | E2E loop | 通过 |
| 19 | V211-S1：审批 `displayArgs` ≤4000 截断；超长参数（>4000）下 run `tool-call` 记录 args 截断但真实调用带完整参数 | unit `displayArgs` 断言；E2E loop（5000 字符参数） | 通过 |
| 20 | V211-S2：`structuredContent` 2MB 上限（超大返回 `_truncated` 摘要，小对象原样） | unit `V211-S2：structuredContent…` | 通过 |
| 21 | `mcpToolPolicy` 从默认值/归一化/initStore 迁移清理 | unit `mcpToolPolicy 死字段…` | 通过 |
| 22 | 新 IPC 仅接受受信任渲染器（`handleTrusted` 拒绝非 `index.html` 来源） | unit `新增 MCP IPC 只接受受信任渲染器…` | 通过 |
| 23 | 静态门禁：通道注册/预加载 API/导出不解析密钥/导入剥离 apiKey+apiKeyEnv/loop 脱敏与 notice 码 | unit `静态门禁…` | 通过 |
| 24 | `save-settings` 忽略 `mcpServers`；`get-settings` 的 `mcpServers` 白名单脱敏 | unit `save-settings 忽略 mcpServers…` | 通过 |
| 25 | UI 走查 M-01/M-03/M-04/M-05/M-06 | M-05/M-06 由本 E2E 断言独立复验；M-01/M-03/M-04 为样式/视觉修复，依据 UI 工程师走查截图与 DOM 断言（`ui-v2.1.1-review.md`），本轮未重复实拍 | 见 §5 |

### 4.2 缺陷清单

#### 已修复并独立验证（安全评审 v2.1.1 + UI 走查）

| ID | 级别 | 修复内容 | 独立验证 |
|---|---|---|---|
| V211-B1 | 阻断 | 探活（草稿/禁用/已启用）一律先经原生确认，取消不 spawn | unit 探活确认取消路径 + E2E crud（取消后状态仍 unverified） |
| V211-B2 | 阻断 | 渲染层 `apiKeyEnv` 拒绝；移除环境变量后备；get-settings 剥离；导入剥离；换 host 清空/省略 key 也拒绝 | unit V211-B2 + host 用例 + E2E provider |
| V211-A1 | 应修 | command/cwd/args 拒绝控制字符与 U+2028/U+2029；cwd 必须为存在的绝对目录并传给 `StdioClientTransport`；确认框 command 用 `JSON.stringify` | unit schema/cwd + E2E 确认框断言 |
| V211-A2 | 应修 | abort/异常路径关闭受 `closeTimeoutMs` 约束；探活在预算内返回 | unit 挂起超时用例（<3s 返回 `mcp_timeout`） |
| V211-A3 | 应修 | 已有 provider id 不可改名（同单删旧建新返回 `provider_id_immutable`） | unit + E2E provider |
| V211-A4 | 应修 | 先脱敏后截断；明文/URL/URLSearchParams/JSON 转义变体；Agent `stream-error`/run JSONL/modelTransport 脱敏 | unit 错误脱敏（截断边界 + 引号/空格 key）+ E2E provider（真实 Agent 401 回显） |
| V211-S1 | 建议 | MCP 工具审批/事件/run 记录 args ≤4000 截断 | unit + E2E loop（5000 字符参数） |
| V211-S2 | 建议 | `structuredContent` 2MB 上限 | unit V211-S2 |
| V211-S3 | 建议 | `get-settings` provider 字段白名单 | unit V211-B2/get-settings 断言 |
| V211-S4 | 建议 | 导出按 provider 白名单输出 | unit 导出 + E2E provider |
| M-01~M-06 | UI | 徽标背景、已保存测试结果保留、删除确认换行、结果配色、Esc 关闭菜单、label/live region/focus-visible | M-02/M-05/M-06 由本 E2E 独立复验；其余见 UI 走查报告 |

#### 未修复（本轮独立验收发现，低优先，不阻断发布）

1. **【低】旧数据 32 字符同名 `serverName` 去重失败** — `src/js/main/mcp/schema.js` `normalizeMcpServers()`：`(serverName + '_' + i).slice(0, 32)` 对 32 字符名截断后仍等于原名。
   - 复现：`require('./src/js/main/mcp/schema').normalizeMcpServers([{id:'1',name:'a'.repeat(32),command:'node'},{id:'2',name:'a'.repeat(32),command:'node'}])` → 两条 `serverName` 均为 32 个 `a`（应唯一）。
   - 影响：仅旧数据（无 `serverName` 字段）同名且名长接近 32 字符时触发；`mcpBridge.uniqueMcpToolName` 仍会加哈希后缀避免工具名冲突；用户编辑任一服务器需改 `serverName`。建议去重后缀改为保留尾部（如 `slice(0, 32 - suffix.length) + suffix`）。

2. **【低】`validateMcpServerInput` 接受纯空白新服务器 `id`** — `mcp/schema.js:167`：`typeof raw.id === 'string' && raw.id` 为真即采用 `raw.id`，未 trim/校验；而 `ipc.js` 以 `payload.id.trim() !== ''` 判编辑，空白 id 被当新建并原样保存。
   - 复现：`validateMcpServerInput({id:'  ',name:'X',command:'node',args:[]})` → `ok:true`，`server.id === '  '`；渲染层调用 `saveMcpServer({id:'  ', name:'X', command:'node', args:[]})` 经确认后可落盘异常 id。
   - 影响：渲染层被攻破时可写入异常 id 记录（仍需用户原生确认才能保存，不绕过命令执行边界）；正常 UI 不发送 id。建议新服务器忽略/校验 `id`（如 `id` 必须匹配 `^mcp-[0-9a-f]+$` 或仅在编辑时接受）。

3. **【低-中】编辑已保存 MCP 服务器时，表单「测试连接」测的是已保存配置而非表单草稿** — `src/js/mcp.js` `collectMcpServerForm()` 在编辑态附带 `payload.id`（146 行），`testMcpServerFromForm()` 把该 payload 交给 `probe-mcp-server`（180 行）；`src/js/main/ipc.js:564-573` 只要 payload 带 `id` 就取 `manager.getServerRecord(id)`，忽略同 payload 中的 `command/args/cwd` 修改。
   - 复现：保存服务器 A（`command:'node'`, `args:[script,'A']`）；点「编辑」把 command 改为 `node-changed`（不保存）→ 点「测试连接」→ 确认后实际 spawn 的是旧 `node` + 旧参数，测试结果会误导用户。
   - 影响：仅测试结果误导，不执行未确认命令（仍弹原生确认且展示的是已保存配置）。建议：编辑态测试去掉 `id` 走草稿探测（确认框展示草稿），或主进程对「带 id 且含未保存修改」按草稿校验+确认；或在表单明确标注「测试连接只测试已保存配置」。

### 4.3 遗留与观察（非本轮缺陷）

- UI 走查未修项 M-07~M-12（`role=menu` 语义/键盘导航、空态提示不可点击、不可用状态点颜色、编辑表单滚动、取消提示文案、启用 checkbox aria-label），见 `docs/reviews/ui-v2.1.1-review.md` §2。
- 安全评审 V211-S4 基线行为保留：`test-provider-connection` / `summarize-chat` / `fetch-provider-models` 仍接受「本次表单草稿 key + 任意 endpoint」（草稿 key 仅本次请求、不落盘，需用户显式输入）；建议后续评审收紧。
- `save-settings` 顶层字段未做全量白名单（`providers`/`agent`/`mcpServers` 已白名单，其余键按 notes 决策保留以兼容旧设置）；删除旧 provider 与新增新 provider 同一保存返回 `provider_id_immutable`，需先保存删除再新增（保守策略，notes 已记录）。
- 遗留存储中的 provider `apiKeyEnv` 字段未做迁移删除（解析/返回/导出/导入均已忽略）。
- MCP 服务器运行状态仅内存，重启回 `unverified`；`src/js/main/mcp/probe.js` 为薄转发，当前无调用方。
- 文档残留：`AGENTS.md` 仍写 29 套件/325 项与 agent-only 24、`README.md` 仍为 v2.1.0 说明；`src/assets/css/agent.css` 仍留 v2.1 直答死样式（7 行选择器命中）。
- 未做：打包版安装/升级验证、人工 UI 走查（本轮 UI 证据来自 UI 工程师走查截图 `%TEMP%\v211-mcp-shots\`，未入库）。

## 5. 测试改动审核（客户端开发）

- 修改文件：`test/unit/agent-phase-b-security.test.js`（+2 新用例，S1 期望随安全修复更新）、`test/unit/mcp-v2.1.1.test.js`（5 → 8 项）、`test/unit/agent-loop.test.js`（+1 项）、`test/unit/agent-m1-acceptance.test.js`（`mcpToolPolicy` 断言同步）、`test/unit/agent-mcp-bridge.test.js`（+1 项）。
- **无删除测试文件/用例**；无 `test.skip`/`describe.skip`/`it.only`；`git diff` 中删除行仅为 mock 与期望值随契约更新（`showSaveDialog` mock、`DEFAULT_AGENT_SETTINGS` 去 `mcpToolPolicy`、`getEndpointOrigin` 改真实解析等）。
- 断言总体变严：`apiKeyEnv` 由「格式校验」改为「一律拒绝」、provider id 不可变、换 host 清空/省略 key 均拒绝、探活必须确认、导出不含 `hasKey`/`apiKeyEnv`；未发现放宽断言。
- 本轮独立验收新增（已登记 `docs/test-change-log-v2.md` §13.1）：
  - 新增 `test/unit/agent-v2.1.1-acceptance.test.js`（**20 项**，真实 SimpleStore + 真实 `ipc.js` 注册 + 真实回环 HTTP + 真实 stdio MCP 子进程）。
  - 扩展 `test/electron/agent-only.cjs`（**24 → 27 项**）：`v211:mcp-crud-confirm-probe-selector`、`v211:mcp-loop-same-name-isolation-approval`、`v211:provider-contract-export-and-error-redaction`。

## 6. 与 v2.0 / v2.1 基线差异

| 指标 | v2.0 定稿 | v2.1 定稿（02:12） | v2.1 + UI 修复 | v2.1.1 最终 |
|---|---|---|---|---|
| Jest | 26 套件 / 305 项 | 28 / 319 | 29 / 325 | **31 / 363** |
| `test:electron` | 60 | 60 | 60 | **60** |
| `test:agent` | main 48 + 3 | main 48 + crash 1 + verify 3 | 同左 | **main 48 + crash 1 + verify 3** |
| `test:stress` | 7 + 1 | 7 + 1 | 7 + 1 | **7 + 1** |
| `test:agent-only` | 15 | 24 | 24 | **27** |

差异说明：v2.1 定稿 28/319 之后，UI 走查修复新增 `ui-v2.1-review-fixes.test.js`（+1 套件 6 项，29/325）；v2.1.1 初版新增 `mcp-v2.1.1.test.js`（+1 套件 5 项）并在安全/桥接/M1 测试新增 7 项（30/337）；安全评审修复新增 6 项（343）；独立验收新增 1 套件 20 项 + agent-only 3 项（31/363、27）。`test:electron` / `test:agent` / `test:stress` 数量不变（本轮无对应场景增删，agent-only 承担 v2.1.1 真实链路验收）。

## 7. 结论

v2.1.1（含安全评审 v2.1.1 修复与 UI 走查修复）**独立验收通过**：五条命令全绿，安全评审 2 阻断 + 4 应修全部清零并独立验证，未发现未修复的阻断/应修缺陷。§4.2 的 3 个低优先问题（旧数据 32 字符同名去重、空白 id 校验、编辑态测试连接语义）不阻断发布，建议在下一轮或发布前顺手修复；打包版与人工走查留待发布阶段。
