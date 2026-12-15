# chat-in-one v2.0.0 发布说明

发布日期：2026-12-16 · 适用平台：Windows 10/11 x64 · 版本：v2.0.0

chat-in-one v2.0.0 是纯 Agent 化版本：移除「聊天 / Agent」模式开关，每条消息默认在工作区内走 Agent 多步工具循环；保留按次「直答（不用工具）」，新增三档权限、工作区第一屏、MCP 进入 Agent 循环，对比模式新入口下线（旧记录只读）。v2.0.0 直接承接未发布的 v1.3.0 Agent 能力（多轮工具循环、内置工具、审批、恢复续跑、上下文、兼容降级）。

## 更新内容

### 1. 默认唯一 Agent 路径（移除模式开关）

- 删除「聊天 / Agent」模式开关及相关分支：新对话不再写 `chat.mode`，所有会话只有一种形态——Agent。
- 主进程 `send-message-stream` 默认走 `agent/loop.handleAgentRequest`；请求上的旧 `mode` 字段一律忽略（`mode:'chat'` 也走 Agent）。
- 渲染层只有一种发送请求 shape（`workspaceId`、`permissionMode`、`mcpServerIds`、`agentRunRefs`、`modelCapabilities`、`contextWindowTokens`，以及 `workspaceSkipped` 时的 `noTools:true`）；删除对比分支与 `isComparisonStream`。
- 停止统一为 Agent 语义：等待主进程权威 `stream-end`（2 秒兜底），不再乐观写入已取消状态；`stopStream` 同时取消 Agent 与直答请求。
- 每条消息默认建 run、记步骤、可审批、落 run JSONL；助手消息保留 `mode:'agent'` 作为兼容字段。

### 2. 按次直答（不用工具，保留）

- 发送按钮下拉「直答（不用工具）」或 `Alt+Enter`，仅本次消息走单轮直答，不是常驻模式；下一条消息仍默认走 Agent。
- 请求带 `direct:true`，主进程路由到 `stream.js` 的 `handleDirectAnswerRequest`：单轮、不带 `tools`/`tool_choice`、不接 MCP、不写 run 记录、无步骤卡与审批、不注入 Agent 系统提示与 AGENTS.md；凭据只按 `providerId` 从已保存服务商解析（忽略渲染层传入的 endpoint/apiKey）。
- 消息带 `direct:true`，界面显示「直答」徽标；可像普通历史一样被后续 Agent 回合读取。

### 3. 三档权限

| 档位 | 只读工具（`list_dir`/`read_file`/`grep`/`fetch_url`） | `write_file`/`edit_file`/`run_command` | MCP 工具 | 审批弹窗 |
|---|---|---|---|---|
| `readonly` 只读 | 自动 | 直接拒绝（`permission_mode_denied`，不弹审批） | 直接拒绝 | 无 |
| `standard` 标准（默认） | 自动 | 逐次审批（允许一次 / 拒绝） | 逐次审批 | 有 |
| `full-auto` 全自动（仅本会话） | 自动 | 自动放行（`decision:'auto_full'`） | 仍逐次审批 | 仅 MCP |

- 权限档由主进程 `agent/permissionState.js` 独占并保存在内存中，是唯一可信来源；渲染层自报的 `permissionMode` 不能放宽权限（请求档位高于授权时会被收紧并发 `permission_mode_unavailable` 提示）。
- `full-auto` 必须已选工作区，并经主进程原生确认弹窗 + 一次性令牌授权；授权绑定 `(chatId, workspaceId)`，更换/移除工作区、切换对话、重启、重载/导航/渲染进程崩溃后即失效，回到「标准」；顶部显示常驻警示条，可随时「切回标准」。打包版不可跳过原生确认；`permissionMode` 不持久化（`get-chats`/`save-chats` 剥离），无全局默认、无永久白名单。
- 审计：run header / 索引 / 摘要记录 `permissionMode`（含 `permissionModeGrantId`/`permissionModeConfirmedAt`）；`agent-run-start`、`stream-end`、`agent-tool-call/result` 带 `permissionMode`；全自动放行写 `approval-decision{decision:'auto_full', by:'policy', permissionMode:'full-auto'}` 与 `permission-mode` 变更记录；`list-agent-runs` 支持按 `permissionMode` 过滤。
- 安全边界不变：工作区路径包含判定、敏感文件硬拒绝、`.git` 受保护路径、SSRF 防护、输出/超时/步数限制照旧；全自动只是跳过内置写/改/命令的人审，不是沙箱。

### 4. 工作区第一屏

- 新建对话先显示「先选择工作区」首屏：可选目录（最近工作区置顶），或选「不选工作区 · 仅对话（不用工具）」。
- 跳过工作区写 `chat.workspaceSkipped = true`，请求带 `noTools:true`：不发送任何工具 schema、不注入 Agent 系统提示与 AGENTS.md，仍走 Agent loop 并记 run，模型只做文本回答；`noTools` 下模型若幻觉出工具调用会被硬拒绝，续跑也不重跑任何未完成工具。
- 旧对话缺少工作区时提示「为本次对话选择工作区」，选择或跳过前不能发送；顶部工作区芯片常驻显示当前目录。主进程对未选/已移除工作区的 `workspace_required` 兜底行为保持不变。

### 5. MCP 进入 Agent 循环

- 新增 `src/js/main/agent/tools/mcpBridge.js`：MCP 工具以 `mcp__<服务器>__<工具>` 命名空间加入 Agent 工具表（名称清洗，超过 64 字符截断并追加稳定哈希后缀），默认 `permission:'ask'`、`risk:'mcp'`、`source:'mcp'`；文本结果上限 2MB。
- 按对话选择：渲染层只发送 `chat.mcpServerIds`（最多 32 个，必须是已配置服务器的子集；未知 ID 忽略并发出 `mcp_server_unknown` 提示；旧的全局 `state.enabledMcpServerIds` 不再生效）。未选择时不注入 MCP 工具、不 spawn 服务器。
- 同一 run 只创建一次 MCP 会话、多步复用、结束时关闭；MCP 工具调用走审批（`allow_once`/`deny`），拒绝回填 `permission_denied`；默认超时 60s（上限 300s），取消/超时按桥接错误回填；服务器连接失败发 `mcp_unavailable` 提示并跳过 MCP 工具，不中断 run。
- MCP 服务器配置由主进程管理（`settings.mcpServers`）；「设置 → MCP 服务器」页签改为只读展示，`save-settings` 无条件保留主进程的服务器列表（省略或伪造都不会改变）。
- 旧的普通聊天两轮 MCP 零确认路径与全局 MCP 工具盒已移除；MCP 工具进入 Agent 循环后必须走审批（`full-auto` 档位下 MCP 仍为 `ask`）。

### 6. 对比模式入口下线（旧记录只读）

- 移除对比开关、多模型选择弹窗、新对比分栏渲染与对比请求路径；不再提供新的多模型对比，也不做对比 Agent 化。
- 旧对比会话（`isComparisonMode:true` 或消息含 `comparisonModelId`/`comparisonModelName`）由 `normalizeChatShape` 懒标记 `legacyComparison:true`，以只读分栏展示，可查看、可导出，输入区隐藏且不能继续发送；旧字段不删除。

### 7. 旧数据兼容、导入导出

- 不重写用户数据、不做迁移脚本、不新造消息类型；`normalizeChatShape`/`normalizeChats` 幂等、仅内存、加载时执行。
- v1.2.5 普通聊天（无 `chat.mode`、消息无 `agent`）：正常打开，下次发送即走 Agent；无工作区时先提示选择。
- v1.3.0 `chat.mode:'chat'` 会话：忽略 `chat.mode`，可直接继续；v1.3.0 Agent 会话（有 `agent` 摘要与 `workspaceId`）：原样保留，`agentRunRefs` 继续重建 transcript。
- 有 `agent` 摘要但 run 文件缺失（旧导出/换机）：`buildAgentHistory` 退化为仅最终文本（`run_ref_missing` 提示）。
- 导出保持旧结构并附加 `schemaVersion: 2`，**不导出** `permissionMode`；导入兼容无 `schemaVersion` 的旧 JSON，并通过 `sanitizeImportedChat` 剥离 `permissionMode`、`workspaceSkipped`、`mcpServerIds`，`workspaceId` 仅在已注册工作区中存在时保留；旧字段原样保留。

### 8. 保留的 v1.3.0 Agent 能力

- 多轮工具循环与 7 个内置工具（`list_dir`/`read_file`/`grep`/`fetch_url` 只读自动，`write_file`/`edit_file`/`run_command` 需审批）；步数上限默认 20、范围 1–50（会话级可覆盖），末步工具调用标 `skipped` 并生成汇总；同一工具连续失败 3 次暂停（`needs_user`）。
- 审批只提供「允许一次 / 拒绝」，待审批仅驻留主进程内存、重启失效；写/编辑有 diff 预览、原子写入与执行前状态复核（`stale_approval`）；命令超时终止进程树、输出 256KB 头尾截断。
- 工作区路径限定（拒绝 `..`、绝对路径、UNC、ADS、尾点空格、符号链接/junction 逃逸）、`.git` 受保护路径、`.env*`/私钥/`.npmrc` 等敏感文件硬拒绝；`fetch_url` 一次 DNS 解析钉住 IP、重定向逐跳校验、2MB 响应截断。
- 恢复续跑：启动标记 interrupted、恢复横幅（继续执行/查看记录/恢复为消息）、续跑不自动重放结果未知的写/命令、只读工具可重跑、运行记录保留 200 个 / 30 天。
- 上下文：共享 `textBudget` 估算与预算裁剪、根目录 `AGENTS.md` 注入（≤32,000 字符）、工具结果序列化截断与分页读取。
- 兼容降级：400/422/501 且错误体指向 tools/function/tool_choice 时按阶梯重试（去 thinking → 去 tool_choice → 去 tools 并扁平化 transcript），run 标记 `degraded` 并记入 `agentModelSupport`；`messageFormatConverter` 透传工具消息。
- 长文本分页、统计信息、附件、技能、上下文压缩、模型目录、自动更新、代码预览等原有功能保留。

### 9. 行为变化提示

- Agent 消息的 `status` 统一为 `complete` / `error` / `cancelled`；输出长度上限、未提供完成标记等改为通过 `warning` 表达（直答通道仍保留 `truncated` / `interrupted`）。
- 导入的对话不再携带 `permissionMode`、`workspaceSkipped`、`mcpServerIds`；未注册工作区的 `workspaceId` 会被清除。

## 移除的功能

1. **对比模式新入口**：对比开关、多模型选择弹窗、新对比请求与分栏渲染全部移除；旧对比会话只读可看可导出，不能继续发送。
2. **旧「聊天 / Agent」模式开关**：`chat.mode` 不再分支（新对话不写 `chat.mode`，旧字段只读忽略）；`isAgentChat`、`canUseAgentMode`、模式切换 DOM/事件/可见性逻辑移除；助手消息保留 `mode:'agent'` 兼容字段。
3. **旧普通聊天路径与两轮 MCP 流程**：`stream.js` 的 `handleStreamRequest`（含两轮 MCP 零确认调用）删除；`stream.js` 只保留按次直答通道与共享的 `stopStream`/`cleanupMcpClients`/`buildModelRequestConfig`。旧 MCP 两轮专用测试条目已删除并在 `docs/test-change-log-v2.md` 登记。
4. **联网搜索开关**：`enableSearch` 系统提示 nudge 移除，联网能力仅由 `fetch_url` 提供（无 `web_search` 搜索工具）。
5. **全局 MCP 工具盒与设置页编辑**：`state.enabledMcpServerIds` 不再注入任何工具；设置页 MCP 页签改为只读展示，保存设置不会修改主进程的 MCP 服务器列表。
6. **测试调整**（详见 `docs/test-change-log-v2.md`）：`stream-regressions` 20→14 项、`renderer-regressions` 删 3 项对比用例并改写 5 项、`renderer-smoke` 61→60 项（上报口径）、`long-text-stress` 8→7 项；新增直答、权限档、工作区、MCP 桥、v2 验收与 Phase B 安全/兼容用例。所有删除条目均有原因与替代覆盖登记。

## 兼容与旧数据

| 旧数据形态 | v2.0.0 行为 |
|---|---|
| v1.2.5 普通聊天（无 `chat.mode`、消息无 `agent`） | 正常打开；下次发送走 Agent 默认路径；无工作区先提示选择；不补造步骤 |
| v1.3.0 `chat.mode:'chat'` 会话 | 忽略 `chat.mode`，可直接继续；旧字段保留 |
| v1.3.0 Agent 会话（有 `agent` 摘要与 run 文件） | 原样保留；`agentRunRefs` 重建完整 transcript；可续跑 |
| 有 `agent` 摘要但缺 run 文件（旧导出/换机） | 退化为仅最终文本（`run_ref_missing` 提示），仍可继续 |
| 旧对比会话（`isComparisonMode` 或 `comparisonModelId`） | 只读分栏展示，可查看/导出，输入区隐藏、不能发送；旧字段保留 |
| 旧导出 JSON（无 `schemaVersion`） | 可导入；导入剥离 `permissionMode`/`workspaceSkipped`/`mcpServerIds`，未注册 `workspaceId` 清除，旧对比标只读 |
| 旧全局 MCP 勾选 / 设置 | 不再生效；MCP 工具改为按对话 `chat.mcpServerIds` 进入 Agent 循环 |

## 升级注意

- **从 v1.2.5 升级**：版本跨度大（1.2.5 → 2.0.0），首次打开后新对话会先要求选工作区；旧对话没有工作区时会提示选择或「仅对话（不用工具）」。旧聊天记录、旧导出 JSON 可正常读取与续聊，不需要手动迁移。
- **从 v1.3.0 草稿/内部构建升级**：`chat.mode` 与请求里的 `mode` 字段被忽略；旧 Agent 会话保留 `agent` 摘要与 run 文件，继续可续跑；旧对比会话变为只读。
- **MCP 用户**：旧的普通聊天零确认 MCP 调用已不存在；MCP 工具进入 Agent 循环后默认每次都要审批，且需要对话数据中设置 `chat.mcpServerIds`（当前界面尚未提供按对话勾选 MCP 服务器的入口，见「已知限制」）。设置页 MCP 页签变为只读，已有 `settings.mcpServers` 配置保留。
- **权限默认值**：所有对话默认「标准」；升级后写/改/命令与 MCP 仍需逐次审批。「全自动」仅本会话、绑定当前对话与工作区，重启/重载/切换对话/切换工作区后必须重新确认。
- **联网搜索**：原「联网搜索」开关消失；需要联网时由模型调用 `fetch_url`（只能抓已知 URL，不能搜索）。
- **对话设置与导出**：对话设置不再有对比模式说明；导出 JSON 增加 `schemaVersion: 2`，旧版本导入器可能忽略该字段，但旧字段均保留。
- **配置与密钥**：服务商、模型目录、API Key（safeStorage 加密）、技能、温度/Top P 覆盖、聊天记录均沿用原存储，不需要重新配置。
- 升级前建议备份 userData 目录（含 `chats`、设置与 `agent-runs`）。

## 回滚注意

- **数据层只增不删**：旧字段（`chat.mode`、`isComparisonMode`、`comparisonModels`、`comparisonModelId` 等）保留原地；v2 只新增 `legacyComparison`（内存懒标记，不落盘）、`schemaVersion`（导出时）、`direct`（消息）、`permissionMode`（消息/运行记录，不持久化到 chat 存储）。回滚到 v1.3.0/v1.2.5 时旧版本会忽略不认识的字段，聊天与设置仍可读取。
- **`chat.mode` 兼容字段**：v2 新对话**不写** `chat.mode`。若回滚到 v1.3.0，v2 期间新建的对话会被 v1.3.0 当作「普通聊天」（可读、可续聊，但不是 Agent 模式）；v2 之前已有的 `chat.mode:'agent'` 会话回滚后仍是 Agent。助手消息上的 `mode:'agent'` 字段保留，可被旧版本读取。
- **回滚后可能的表现**：旧对比会话在 v1.3.0 中仍按对比数据展示（v1.3.0 认识 `isComparisonMode`）；直答消息的 `direct:true` 被忽略，显示为普通助手消息；全自动权限不落盘，回滚后自然回到标准；v2 运行记录 header 多了 `permissionMode`/`permissionModeGrantId`/`permissionModeConfirmedAt` 字段，旧版本应忽略未知字段（本版未做回滚 E2E 验证，回滚前请备份 userData）。
- **无运行时开关**：架构稿曾建议的启动级 `CHAT_IN_ONE_AGENT_ONLY` 环境变量**未实现**；本版没有双模式回退开关，回滚只能通过重新安装旧版本或回退代码重新打包。
- **自动更新不会自动降级**：GitHub Release 的 `latest.yml` 仍指向 v2.0.0 时，已升级用户不会自动退回；需要手动安装旧版安装包。若要停止扩散，需处理 v2.0.0 Release（取消发布/删除，或按旧版本重新提供 `latest.yml`），并保留旧版安装包与校验信息。

## 已知限制

- **未做（v2.0.0 出界）**：`update_plan`/todo 与完整 Plan 模式（v2.1 可选）、子 Agent（代码中未预留 `parentRunId` 字段）、`web_search` 搜索工具（v2.1；当前只有 `fetch_url`）、对比 Agent 化或「直答对比」、全自动默认/永久白名单、定时任务/后台执行、v1 用户反馈的 P0/P1 体验补课（另排 v2.1）。
- **不做**：数据重写与迁移脚本；新消息类型；对比模式恢复新入口。
- **已知缺口/限制**：
  - 按对话选择 MCP 服务器的界面入口尚未提供：渲染层只读取 `chat.mcpServerIds`；设置页 MCP 页签只读，不提供新增/编辑；需要在对话数据里设置该字段后 MCP 工具才会进入 Agent 循环（待后续 UI 补齐）。
  - 工具调用严格串行，不支持并行工具；MCP 工具在 `full-auto` 下仍需审批。
  - 仅 Windows x64；安装包未做代码签名，Windows 可能提示「未知发布者」/ SmartScreen。
  - 非 OpenAI 兼容原生协议不支持工具调用，会按降级阶梯转为普通回答并提示。
  - 上下文预算为启发式估算（best-effort），无 `contextWindowTokens` 时只提示不裁剪。
  - `AGENTS.md` 只自动读取工作区根目录一份，不读子目录。
  - 不自动 git 提交、无一键回滚、无完整 diff 编辑器。
  - 运行记录与聊天摘要为本机明文，保留 200 个 / 30 天。
  - 直答通道无工具、无 MCP、无运行记录；需要工具或步骤记录时请用默认 Agent 发送。
  - 本版自动化验收走隐藏窗口；打包版原生确认弹窗外观/默认焦点、可见窗口人工走查与安装/升级链路需发布后人工验证。

### 接受风险（产品/安全评审确认，需在用户可见处告知）

1. **`run_command` 不是沙箱**：经批准（标准档）或全自动放行的命令以当前用户权限运行，可访问工作区外文件、网络与用户配置；工作区只约束 `cwd` 与文件工具。
2. **全自动不是安全模式**：只跳过内置写/改/命令的逐次确认，提示注入仍可能诱导模型直接写文件或执行命令，且无回滚；审计记录是本机明文 JSONL，只防误操作不防恶意。
3. **自动抓取的外发残余**：敏感文件硬拒绝与 SSRF 防护之外，恶意工作区内容仍可通过提示注入诱导模型把非敏感数据编码进 URL 发往外网；本版不提供「抓取需确认」开关，仅在系统提示约束并在工具卡片展示目标。
4. **审批无超时与用户社会工程**：审批不会自动通过，但用户仍可能被模型说明或界面诱导点击允许；已用默认拒绝焦点、模型说明标注、禁止 Enter 快捷确认降低，无法根除。
5. **运行记录与聊天摘要是本机明文**：工具参数/结果、命令、文件内容保存在 userData 的 run JSONL 与 chats 中，依赖系统账户隔离与磁盘加密，保留期内任何同用户进程可读。
6. **Windows 进程树与终端语义残余**：`taskkill /T /F` 无法保证终止所有 detached/服务化子孙进程；命令引号/变量展开语义依赖 `cmd.exe`。
7. **DNS/网络环境残余**：IP 钉住解决重绑定后，仍可能受本机网络配置、VPN、代理、TLS 端点行为影响；HTTPS 证书校验依赖 Node 默认信任库。
8. **过宽工作区**：用户可选择主目录或盘符根作为工作区；只读自动工具会覆盖该目录（敏感文件规则除外），选择时提示。
9. **MCP 服务器是受信任的本地进程**：配置即授权执行本地命令；进入 Agent 循环后每次工具调用默认需审批，但服务器进程本身仍以当前用户权限运行。
10. **强制退出/崩溃**：无法执行清理，下次启动标 `interrupted`；窗口重载/渲染进程崩溃会取消该窗口所有 run；已写入文件不回滚。
11. **移除功能的影响**：对比模式、联网搜索开关、普通聊天两轮 MCP 路径不再提供；依赖这些入口的用户需改用直答、`fetch_url` 与 Agent 内 MCP。

> 说明：v1.3.0 草稿中「普通聊天 MCP 零确认」缺口在 v2.0.0 中随旧两轮路径删除而关闭；MCP 工具统一进入 Agent 循环并走 `ask` 审批。

## 验证命令与结果（2026-12-16 定稿）

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm test -- --runInBand` | **305 tests / 26 suites 全通过** | Jest 全量（含 agent-*、直答、权限档、MCP 桥、v2 验收、Phase B 安全与兼容测试） |
| `npm run test:electron` | **60 项（上报口径）全通过**（实际断言 63 条） | 渲染器 smoke（无模式/对比入口、旧对比只读、Agent stop 语义） |
| `npm run test:agent` | **main 48 + crash 1 + verify 3 全通过** | 真实 Electron/preload/IPC Agent 端到端 |
| `npm run test:stress` | **7 + 1 全通过** | 长文本压力 7 项 + Agent 50 步长任务 1 项 |
| `npm run test:agent-only` | **15 项全通过** | v2 Phase B 独立验收（默认路径、直答、首屏、权限、旧数据/导出导入） |
| `npm run dist` | **成功**：`chat-in-one-Setup-2.0.0.exe`（114,120,632 字节）、`chat-in-one-Setup-2.0.0.exe.blockmap`（119,856 字节）、`latest.yml`（351 字节，version 2.0.0，sha512 与安装包一致） | Windows NSIS x64 安装包；详见检查清单「实际构建产物」 |

> 数据来源：`docs/agent-v2-phase-b-acceptance-report.md`（B4 独立验收，2026-12-16 01:12）。静态门禁：`chat.mode`、`request.mode`、`isAgentChat`、`handleStreamRequest`、`canUseAgentMode`、`isComparisonStream`、`selectedComparisonModels`、`enabledMcpServerIds` 在 `src/` 中 0 残留（兼容读取与内部 `mode:'agent'` 标记除外）。

## 安装说明

- 下载 `chat-in-one-Setup-2.0.0.exe` 运行安装（Windows 10/11 x64）；NSIS 安装包支持选择安装目录、创建桌面与开始菜单快捷方式。
- 已安装 v1.2.5 的用户：打开「关于 → 检查更新」，应能看到 v2.0.0 并下载、重启安装（仅打包版生效）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示。
- 升级前建议备份 userData 目录；升级后首次打开新对话会显示工作区第一屏，旧会话可直接打开。
- 完整发布流程、产物校验与回滚步骤见 `docs/release-checklist-agent-v2.0.0.md`。
