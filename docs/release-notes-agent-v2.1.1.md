# chat-in-one v2.1.1 发布说明

发布日期：2026-12-16 · 适用平台：Windows 10/11 x64 · 版本：v2.1.1

v2.1.1 聚焦两件事：**凭据 / provider 配置契约加固**（字段白名单、`apiKeyEnv` 禁用、provider id 不可变、导出不含明文 apiKey、错误脱敏）与 **MCP 可用性**（设置页可编辑管理、原生确认框、探活、按对话 MCP 多选、跨服务器同名工具、按服务器失败隔离），同时修复安全评审 v2.1.1 的 2 阻断 / 4 应修、验收 3 个低优先缺陷与 UI 走查项。

## 更新内容

### 1. 凭据与 provider 配置契约加固

- 新增 `src/js/main/llm/providerSchema.js`：provider 字段白名单（`id`、`name`、`endpoint`、`apiKey`、`protocol`、`allModels`、`visibleModels`、`models`、`compat`、`defaults`），未知字段丢弃；`protocol` 仅接受 `openai-completions`（缺省保持无字段，等同兼容协议）；`name` 1–80 字且无控制字符；重复 id 拒绝。
- **`apiKeyEnv` 禁用**：v2.1.1 不接受渲染层传入的 `apiKeyEnv`（非空返回 `api_key_env_forbidden`）；`store.js` 移除环境变量后备；`get-settings` 不返回 `apiKeyEnv` 且 `hasKey` 只看已存 key；导入忽略/删除 `apiKeyEnv`。环境变量凭据留待 v2.2 凭据存储。
- **provider id 不可变**：已有 provider 不能改名；同一次保存中「删旧 id + 建同名同 endpoint 新 id」返回 `provider_id_immutable`（先保存删除、再新增允许；同单删除旧 provider 并新增无关 provider 允许）。
- **端点与密钥**：`endpoint` 继续 `normalizeHttpEndpoint` 并回写标准化值；已有 provider 有已存 key 时改 endpoint host 必须重新输入明文 key（`__MASKED__`、空串或省略 key 均不能绕过）；同源 `__MASKED__` 恢复 key 保持；同 host 清空 key 允许；新 key 重新加密存储。
- **导出不含明文 apiKey**：`export-providers-to-file` 默认按白名单输出 provider 配置，不含 `apiKey`、`apiKeyEnv`、`__MASKED__`、`hasKey` 与未知字段。
- **导入忽略密钥**：`settings.js` 导入服务商时忽略文件里的 `apiKey` 与 `apiKeyEnv`，需要用户重新填写密钥。
- **错误脱敏**：`redactSecrets` 覆盖明文、`encodeURIComponent`、URLSearchParams（`+` 空格）、JSON 转义变体，按长度优先替换；`test-provider-connection` / `summarize-chat` / `fetch-provider-models` 先对完整文本脱敏再截断（500/800）；`modelTransport`、Agent loop 的 `stream-error`、run JSONL `run-end.error`、`recordModelToolsUnsupported.message` 同样脱敏。
- `get-settings` 的 provider 字段走同一白名单（仅回 `hasKey`/`__MASKED__`，不返回 `apiKeyEnv`/历史未知字段）；`get-settings` 的 `mcpServers` 白名单脱敏（不含 env/headers 等未来字段）。

### 2. MCP 可用性

- 新增主进程 MCP 模块：`src/js/main/mcp/schema.js`（字段白名单、校验、旧 `args` 逗号字符串只读归一、`serverName` 生成/去重）、`manager.js`（list/save/delete/set-enabled，删除/禁用时清 `chat.mcpServerIds`）、`probe.js`。
- 新增全部 `handleTrusted` IPC：`list-mcp-servers`、`save-mcp-server`、`delete-mcp-server`、`set-mcp-server-enabled`、`probe-mcp-server`、`test-mcp-server`；`preload.js` 暴露对应 API。`save-settings` 忽略渲染层提交的 `mcpServers`，MCP 配置只走专用 IPC。
- **原生确认框**：保存/编辑、首次启用、**所有探活（草稿/已禁用/已启用）** 都必须先经 `dialog.showMessageBox` 原生确认：展示完整 `command`、`args`、`cwd`，明示「本地命令将以你的用户权限运行，不经沙箱」，默认按钮为取消（`defaultId/cancelId=1`），无跳过开关；取消返回 `confirm_cancelled` 且不落盘、不 spawn。
- **校验**：`serverName` `[A-Za-z0-9_-]{1,32}` 且唯一（留空自动生成；旧数据 32 字符同名去重已修复，保留尾部后缀仍 ≤32）；`command`/`cwd`/`args` 拒绝换行、U+2028/U+2029 等控制字符；`cwd` 必须为存在的绝对目录并真正传给 `StdioClientTransport`；新服务器空白 `id` 返回 `invalid_id`，非空 renderer id 忽略并由主进程生成 `mcp-<hex>`。
- **探活**：草稿/已保存配置均可测试；草稿仅内存不落盘、不更新已保存状态，仅返回 `{name}`（不返回 env/密钥）；12s 超时 / 5s 关闭预算，abort/异常路径同样受关闭预算约束；编辑态表单「测试连接」测当前未保存草稿（不再误测旧配置）；已保存服务器列表的「测试连接」测已保存配置并保留结果；运行时状态仅主进程内存（重启回 `unverified`）。
- **设置页 MCP 管理可编辑**：列表（名称/serverName/类型/command 摘要/启用开关/状态/编辑/删除/测试）、添加/编辑表单（名称、serverName、命令、参数每行一个、工作目录、启用）、测试连接；文案注明本地命令以用户权限运行、不经沙箱、保存/启用需确认。
- **按对话 MCP 多选选择器**：聊天头部 `#agent-mcp-control`（MCP 按钮 + 已选计数徽标 + 菜单），仅列出已启用服务器，默认不全选；勾选写 `chat.mcpServerIds` 并 `saveChats`；未知 id 过滤；无可用服务器显示空态提示；旧对比会话隐藏；删除/禁用服务器会清除所有对话里的引用；Esc 关闭菜单。
- **跨服务器同名工具修复**：`mcpClient.getMcpTools` 不再按原始工具名全局去重——不同服务器的同名工具都保留，命名空间 `mcp__<serverName>__<tool>` 区分；同服务器内重复保留首个并告警。
- **按服务器失败隔离**：单台 MCP 服务器连接失败不影响其余服务器；每个失败发 `agent-notice{code:'mcp_server_unavailable', serverName}`（事件 + run JSONL），不再整批 `mcp_unavailable`。
- **输出限长**：审批/事件/run 记录的 MCP `displayArgs` 限长 4000 字符（真实调用仍用完整参数）；`structuredContent` 2MB 上限（超大返回 `_truncated` 摘要，`boundedJsonStringify` 避免先完整序列化）；`mcpToolResultToText` 文本 2MB 上限。
- **死字段清理**：`mcpToolPolicy` 从 `store.js` 默认值/归一化/`initStore` 迁移及 `agent.js` 默认设置中移除（主进程不再读取）。

### 3. 安全评审 v2.1.1 修复（2 阻断 + 4 应修）

- **V211-B1（阻断）**：`probe-mcp-server` / `test-mcp-server` 对所有探活（草稿、禁用、已启用）先执行原生确认；取消不调用 probe、不 spawn。
- **V211-B2（阻断）**：取消渲染层 `apiKeyEnv` 能力；移除环境变量后备；`get-settings` 不返回 `apiKeyEnv`、`hasKey` 只看已存 key；导入删除 `apiKeyEnv`；已有 provider 改 endpoint host 时无论 key 为 `__MASKED__`/空串/省略，没有新明文 key 一律拒绝；`test-provider-connection`/`fetch-provider-models` 走已保存 endpoint 校验（草稿 key 仅本次请求）。
- **V211-A1**：MCP `command`/`cwd`/`args` 拒绝控制字符与 U+2028/U+2029；`cwd` 必须为存在绝对目录并传给 `StdioClientTransport`；确认框 command 用 `JSON.stringify` 转义展示。
- **V211-A2**：`getMcpTools` 的 catch/abort 路径与 probe 统一使用 `closeWithTimeout` 关闭预算；超时后移出 `activeMcpSessions`；失败服务器先从 session.clients 移除。
- **V211-A3**：`save-settings` 读取旧 provider id 集合；同单改名返回 `provider_id_immutable`（V211-R2 收紧为仅拒真正改名：旧 id 消失且新增 id 的 name 相同且 endpoint 相同/缺省）。
- **V211-A4**：`redactSecrets` 覆盖明文/URL 编码/URLSearchParams/JSON 转义，按长度优先替换；IPC 错误先脱敏后截断；`modelTransport` 与 Agent 主链路（`stream-error`、run JSONL、notice）统一脱敏。
- 建议项 V211-S1（displayArgs ≤4000）、V211-S2（structuredContent 2MB 上限）、V211-S3（get-settings provider 白名单）、V211-S4（导出白名单）、V211-R1（草稿 probe 不写 runtimeStatus）、V211-R2、V211-R3（`boundedJsonStringify`）均已处理。

### 4. 验收低优先缺陷与 UI 走查修复

- 旧数据 32 字符同名 `serverName` 去重失败：改为保留尾部后缀截断，仍唯一且 ≤32。
- 新服务器纯空白 `id` 被接受：trim 后为空返回 `invalid_id`；非空 renderer id 忽略，由主进程生成。
- 编辑态表单「测试连接」误测已保存配置：改为去掉 `id` 提交当前表单草稿（仅内存、仍原生确认）；主进程 `probe-mcp-server` 也支持 `{id + 草稿字段}` 合并探测草稿、不更新已保存状态。
- UI 走查 M-01~M-06 修复：徽标背景、已保存测试结果保留、删除确认换行、结果配色、Esc 关闭 MCP 菜单、表单 label `for` / `role=status` / `aria-live` / `focus-visible`。

### 5. 保留的 v2.1.0 能力

- 工作区化侧边栏、默认工作区 `ws-default`、对话必属工作区、直答入口退场（全面 Agent 化）、`continuation_workspace_changed` 防护、三档权限（工作区绑定）、MCP 进入 Agent 循环、旧对比只读、恢复续跑、上下文预算与 AGENTS.md、兼容降级、长文本分页、附件、技能、模型目录、自动更新、代码预览等均沿用。

## 移除的功能 / 变更

1. **provider `apiKeyEnv` 环境变量凭据后备**：v2.1.1 起不再支持（渲染层输入一律拒绝，遗留存储值不再参与解析/返回/导出/导入）；需要用户在设置页填写 API Key。
2. **`mcpToolPolicy` 配置字段**：死字段清理（默认值/归一化/迁移/默认设置删除，主进程不读取）。
3. **MCP 设置页只读限制**：改为可编辑管理（但保存/启用/探活必须原生确认）；`save-settings` 不再写入 `mcpServers`，只认专用 MCP IPC。
4. **按原始工具名全局去重**：不同服务器的同名 MCP 工具不再互相覆盖；同服务器重复仍保留首个并告警。
5. **旧版通过 `save-settings` 提交 `mcpServers` 的路径**：被忽略（防渲染层伪造），MCP 服务器只能经主进程 MCP IPC 修改。
6. **provider 导出不再含明文 `apiKey`**（默认行为）；导入文件中的 `apiKey`/`apiKeyEnv` 被忽略。
7. 已知遗留死样式：`agent.css` 中 v2.1 直答相关 7 行选择器残留（无 DOM/功能影响，低优先清理）。

## 兼容与旧数据

| 旧数据 / 行为 | v2.1.1 行为 |
|---|---|
| 旧 provider 含 `apiKeyEnv` | 存储字段保留但不解析/不返回/不导出；需在设置页重新填写 API Key（不再有环境变量后备） |
| 旧 provider 含未知/历史字段 | `get-settings` 按白名单过滤不返回；`save-settings` 丢弃未知字段，不阻塞旧设置保存 |
| 旧 provider id | 保留可用；不可改名（改名/同单删旧建新会被拒） |
| 已有 provider 的 API Key | 保留（`__MASKED__` 同源恢复）；改 endpoint host 必须重输 key |
| 旧 MCP 服务器（`args` 为逗号字符串） | 只读归一为数组（不丢服务器）；编辑保存时按新 schema 校验 |
| 旧 MCP 服务器无 `serverName` | 自动派生（`[A-Za-z0-9_-]{1,32}` 唯一），同名去重保留尾部后缀（≤32） |
| 旧 `mcpToolPolicy` 存储值 | `initStore` 迁移时删除；无读取点 |
| 旧对话 `chat.mcpServerIds` | 保留；选择器仅展示已启用服务器并过滤未知 id；删除/禁用服务器清引用 |
| 旧 MCP 服务器 `env`/`headers` 等 v2.2 字段 | 当前 schema 未支持，保存时按白名单丢弃；不实现 v2.2 HTTP transport/凭据存储 |
| 旧 `save-settings` 提交的 `mcpServers` | 忽略并保留主进程已有列表 |
| 旧导出 JSON / 旧对话数据 | 聊天数据兼容不变（`schemaVersion: 2`、导入剥离 `permissionMode`/`workspaceSkipped`/`mcpServerIds` 等沿用） |

## 升级注意

- **API Key 与 provider**：升级后已有 API Key 保留；曾依赖 `apiKeyEnv` 的 provider 需要到「设置 → 模型服务商」重新填写 API Key。改服务商 endpoint 的 host 时必须重新输入 key；provider id 不可再改名（需要新 id 请新增 provider，或先删除保存后再新增）。
- **MCP 服务器**：已有 `settings.mcpServers` 配置保留并出现在设置页 MCP 列表；首次保存/启用/测试连接都会弹原生确认（展示完整 command/args/cwd，本地命令以当前用户权限运行、不经沙箱，默认取消）。之前通过设置页只读展示的配置现在可编辑，但 `save-settings` 不再修改 MCP 列表。
- **按对话选择 MCP**：聊天头部新增 MCP 多选选择器，只列出已启用服务器；默认不勾选任何服务器；勾选后写入 `chat.mcpServerIds`，工具以 `mcp__<serverName>__<tool>` 进入 Agent 循环并默认逐次审批。
- **运行时状态**：MCP 服务器「未测试/可用/不可用」仅内存保存，重启后回到未测试；探活结果只在当前会话展示。
- **兼容**：旧对话、旧导出 JSON、旧对比只读、默认工作区、三档权限、Agent 运行记录均沿用；升级前建议备份 userData 目录。
- **错误信息**：涉及 API Key 的报错文本会先脱敏（含 URL 编码/JSON 转义变体）再截断，不再回显密钥。

## 回滚注意

- **数据层**：v2.1.1 只新增/规范化配置字段（provider 白名单字段、`mcpServers` 的 `serverName`/数组 `args`、移除 `mcpToolPolicy`），不删除对话与运行记录，不改 `chat` 结构。
- **回滚到 v2.1.0**：可安装 v2.1.0 安装包。注意：v2.1.0 的 MCP 设置页只读、无按对话选择器，且可能不识别 v2.1.1 规范化后的 `mcpServers` 字段（`args` 数组/`serverName`），建议回滚前备份 userData（含 `settings`、`chats`、`agent-runs`）；`apiKeyEnv` 后备在 v2.1.1 已移除，回滚旧包不会恢复已填 key，需要重新输入；provider 导出文件不含明文 key 属新行为。
- **无运行时开关**：本版没有 `CHAT_IN_ONE_AGENT_ONLY` 之类运行时回退开关，回滚只能安装旧版或回退代码重新打包。
- **自动更新不会自动降级**：GitHub Release 的 `latest.yml` 仍指向 v2.1.1 时，已升级用户不会自动退回；需要手动安装旧版安装包；如要停止扩散，需处理 v2.1.1 Release（取消发布/删除或按旧版重新提供 `latest.yml`）。
- 版本号要求：`latest.yml` 的 `version: 2.1.1` 必须严格大于 2.1.0，且 sha512/size 与安装包一致。

## 已知限制

- **MCP 安全注意（重要）**：MCP 服务器是**本地命令**——保存、首次启用、**所有探活（含草稿/禁用/已启用）** 都必须经原生确认框；确认框展示完整 command/args/cwd 并明示「本地命令将以你的用户权限运行，不经沙箱」，默认按钮为取消，无跳过开关；取消不会落盘或 spawn。配置 MCP 服务器等同于授权其本地命令以当前用户权限运行，MCP 工具调用仍逐次审批（`ask`）；`full-auto` 下 MCP 工具仍需审批。
- **MCP 出界项（v2.2）**：未实现 Streamable HTTP、MCP 凭据存储（env/headers）、schema v2 字段、跨 run manager；服务器运行状态不持久化（重启 `unverified`）；`probe.js` 为薄转发；旧 `args` 逗号字符串仅只读归一。
- **provider 遗留**：`save-settings` 顶层未做全量白名单（`providers`/`agent`/`mcpServers` 已白名单，其余键保留兼容）；旧 `apiKeyEnv` 字段未做迁移删除（解析/返回/导出/导入均已忽略）；`test-provider-connection`/`summarize-chat`/`fetch-provider-models` 仍接受「本次表单草稿 key + 任意 endpoint」（草稿 key 仅本次请求、不落盘），留待后续评审；删除旧 provider 与新增新 provider 同一保存会返回 `provider_id_immutable`（需分两次保存）。
- **UI 走查遗留（M-07~M-12，非阻断）**：`role=menu` 语义/键盘导航、空态提示不可点击、不可用状态点颜色、编辑表单滚动、取消提示文案、启用 checkbox aria-label。
- **继承自 v2.1.0 的边界**：仅 Windows x64、未签名（SmartScreen）；工具串行；非 OpenAI 兼容原生协议降级为普通回答；上下文估算启发式；AGENTS.md 仅工作区根目录；运行记录/聊天摘要本机明文保留 200 个 / 30 天；无 git 自动提交/一键回滚/完整 diff 编辑器；`agent.css` 7 行退场死样式。
- **未做**：todo/Plan 模式、子 Agent、`web_search`、对比 Agent 化、全自动默认/永久白名单、定时任务/后台执行、工作区拖拽排序/图标/多窗口/侧边栏搜索。
- **未验证**：打包版安装/升级验证、可见窗口人工走查（本轮 UI 证据来自走查截图，未入库）；自动化验收为隐藏窗口。

### 安全提示与接受风险（沿用 v2.1.0）

- `run_command` 与 MCP 本地服务器均不是沙箱：经批准/确认的命令或服务器进程以当前用户权限运行，可访问工作区外文件与网络；工作区只约束内置文件工具 cwd/路径。
- 全自动不是安全模式（只跳过内置写/改/命令的人审，MCP 仍审批，无回滚）；`fetch_url` 自动抓取残余外发、审批无超时与用户社会工程、运行记录/聊天摘要本机明文、Windows 进程树与终端语义残余、DNS/网络环境残余、过宽工作区、强制退出/崩溃不清理等 v2.0/v2.1 接受风险全部沿用。
- MCP 服务器配置（command/args/cwd）保存在本机 userData 的 `settings` 中（明文配置，不含 env/headers）；启用状态与运行时状态由主进程维护。

## 验证命令与结果（2026-12-16 定稿）

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm test -- --runInBand` | **31 suites / 368 tests 全通过** | Jest 全量（含 v2.1.1 验收 20 项、MCP 单测、安全契约测试） |
| `npm run test:electron` | **60 项（上报口径）全通过** | 渲染器 smoke |
| `npm run test:agent` | **main 48 + crash 1 + verify 3 全通过** | 真实 Electron/preload/IPC Agent 端到端 |
| `npm run test:stress` | **7 + 1 全通过** | 长文本压力 7 项 + Agent 50 步长任务 1 项 |
| `npm run test:agent-only` | **27 项全通过** | v2.1 + v2.1.1 独立验收（含 MCP CRUD/确认/探活/选择器、同名工具隔离、provider 契约/导出/脱敏） |
| `npm run dist` | **成功**：`chat-in-one-Setup-2.1.1.exe`（114,254,617 字节）、`.blockmap`（119,955 字节）、`latest.yml`（351 字节，version 2.1.1，sha512 一致） | Windows NSIS x64 安装包；详见检查清单「实际构建产物」 |

> 数据来源：`docs/agent-v2.1.1-notes.md`（最终 31 套件 / 368 项）、`docs/agent-v2.1.1-acceptance-report.md`（独立验收；验收后又修复 3 个低优先缺陷与复评项，最终数字以本次发布复跑为准）。

## 安装说明

- 下载 `chat-in-one-Setup-2.1.1.exe` 运行安装（Windows 10/11 x64）。
- 已安装 v2.1.0 的用户：打开「关于 → 检查更新」应能看到 v2.1.1 并下载、重启安装（仅打包版生效）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示；升级前建议备份 userData。
- 升级后如曾使用 `apiKeyEnv`，请到设置页重新填写对应服务商的 API Key；MCP 服务器在「设置 → MCP 服务器」中可编辑、启用、测试连接（保存/启用/探活均需原生确认）。
- 完整发布流程与校验见 `docs/release-checklist-agent-v2.1.1.md`。
