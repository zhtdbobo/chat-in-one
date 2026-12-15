# chat-in-one v2.1.0 发布说明

发布日期：2026-12-16 · 适用平台：Windows 10/11 x64 · 版本：v2.1.0

v2.1.0 的主题是「工作区化侧边栏 + 全面 Agent 化」：侧边栏按工作区分组（默认工作区置顶），新对话一律绑定工作区；按次「直答（不用工具）」入口与协议退场，所有发送一律走 Agent 循环；新增 `continuation_workspace_changed` 续跑防护并修复 V21-A1/A2/A3 等安全问题。

## 更新内容

### 1. 工作区化侧边栏

- 侧边栏从「顶部全局新对话 + 扁平列表」改为**按工作区分组**：默认工作区固定第一；其他工作区按最近对话活动排序（无对话按添加时间降序）；v2.1 不支持拖拽排序。
- 每个工作区分组标题栏包含折叠箭头、文件夹图标、工作区名称（路径 tooltip）、「+」组内新对话与「⋯」菜单（重命名 / 移除）；空组照常显示「暂无对话」+ 新对话入口。
- 删除侧边栏顶部全局「新对话」按钮（`#new-chat-btn`）；侧边栏顶部保留「+ 添加工作区」。
- 组内「+」：在该工作区创建一个空对话并立即切换过去；若该组已有空白新对话（无消息、无 run）则复用并切换，不重复创建；折叠状态下点击也会自动展开该组。
- 「+ 添加工作区」：走系统目录对话框（仅主进程接收路径），添加成功后立即在该工作区新建并打开对话；取消无变化；同目录已存在则不重复建组；不可访问时报错不建组。
- 重命名：1–40 字，trim，空名/控制字符（含 Unicode 双向控制符）拒绝；只改显示名，不重命名磁盘文件夹；默认工作区可重命名，仍保留「默认」徽标与置顶。
- 移除：仅非默认、非运行中工作区可移除；确认弹窗写清「仅从列表移除，不删磁盘文件，该工作区下 N 个对话归入未选择工作区」；确认后清除引用对话的 `workspaceId`/`workspaceSkipped`/`permissionMode`、复位权限档为标准并返回 `movedChatIds`；移除有对话的工作区不删除任何对话或 run 记录。
- 折叠：每个分组可折叠/展开，状态写入 `localStorage`（`agent-ui.collapsed-workspaces`，有 4KB/200 项/200 字符上限）并跨重启保留；切换到组内对话、组内新建、导入落组会自动展开；导出模式临时展开全部分组，退出恢复。
- 特殊分组（仅非空时显示、置底）：「未选择工作区」收录无 `workspaceId`、`workspaceId` 已失效或旧 `workspaceSkipped` 的旧对话，不可新建/重命名/移除；「旧对比记录（只读）」收录 `legacyComparison` 对话，只读分栏可看可导出、无输入区、无「+」。
- `Ctrl+N`：在当前对话所属工作区新建（旧对比或当前无对话时用默认工作区）；运行中不响应；阻止浏览器默认行为。

### 2. 默认工作区（ws-default）

- 主进程启动时幂等创建并注册固定 id 为 `ws-default` 的「默认工作区」（`DEFAULT_WORKSPACE_ID` 常量，无 `isDefault` 字段，身份即 id）；默认目录为 `文档\chat-in-one\workspace`（`app.getPath('documents')/chat-in-one/workspace`），Documents 不可用时回退 `userData\workspace`；目录不存在则创建，已有同路径工作区会合并复用，不产生重复分组。
- 默认工作区始终置顶、带「默认」徽标、**不可移除**（`default_workspace`），允许重命名；路径不可配置（v2.1 固定）；目录失效时显示警告并可一键「重新创建文件夹」。
- 测试/开发可用 `CHAT_IN_ONE_DEFAULT_WORKSPACE_DIR` 覆盖默认目录（仅非打包版生效；打包版忽略）。

### 3. 对话必属工作区

- 新对话一律绑定 `workspaceId`：默认工作区，或点击某个工作区组的「+」/「+ 添加工作区」后指定；`createNewChat()` 支持传入目标 `workspaceId`，未知 id 回退默认工作区。
- 删除「不选工作区 · 仅对话（不用工具）」新对话入口与 `#agent-workspace-firstrun` 第一屏；`workspaceSkipped` 不再由新流程写入（旧字段只读兼容；旧 `workspaceSkipped` 对话可继续「仅对话（不用工具）」，主进程 `noTools` 仅作遗留防御保留一版）。
- 旧对话（无 `workspaceId`、旧 `workspaceSkipped`、失效 `workspaceId`）归入「未选择工作区」分组，打开后有提示条：主按钮「使用默认工作区」、次按钮「选择其他工作区…」；选择后移入对应分组并清 `workspaceSkipped`。
- 工作区切换 chip 保留：显示当前对话所属工作区；无消息空对话直接切换，有消息/步骤时二次确认「后续消息将在新工作区执行，历史步骤与记录保留，权限档将重置为标准」；运行中不可切换。

### 4. 直答入口退场（全面 Agent 化）

- 删除按次「直答（不用工具）」入口与协议：发送按钮下拉（`#send-options-btn` / `#send-options-menu` / `#send-option-direct`）、`Alt+Enter` 直答快捷键、`message.direct` 与 `.agent-direct-badge` 徽标、`requests.js` 的直答完成分支、`chat.js` 的 direct 三元分支。
- 主进程 `send-message-stream` 删除 `direct:true` 分流；`stream.js` 删除 `handleDirectAnswerRequest` 及仅其使用的依赖，只保留并导出 `stopStream`、`buildModelRequestConfig`、`cleanupMcpClients`。`direct:true` 即使被伪造也按 Agent 执行（忽略）。
- 所有发送一律走 `handleAgentRequest`；旧 `message.direct === true` 消息按普通助手文本渲染（字段保留不删）。
- 模型不支持工具时仍由既有降级阶梯（去 thinking → 去 tool_choice → 去 tools 并扁平化）退化为普通回答并标记 `degraded`。

### 5. 续跑工作区防护（continuation_workspace_changed）

- 续跑（`continueFromRunId`）时比较旧 run 的完整工作区快照（id + 规范化 path，Windows 大小写不敏感）：不一致或旧 run 无工作区快照 → `workspaceChanged=true`。
- `workspaceChanged` 时跳过 `getUnfinishedCalls` 的全部未完成工具重跑（含只读/`fetch_url`），按 `not_executed` / `interrupted_result_unknown` 回填，并发出 `continuation_workspace_changed` 提示（warn），不重跑旧只读工具。

### 6. 安全与 UI 走查修复

- **V21-A1**：`request-agent-permission-mode` 不再用 `chats.length > 0` 早退跳过校验：始终要求 chat 存在且 `chat.workspaceId === 请求的 workspaceId`；空 chats → `chat_not_found`；无 workspaceId 的旧对话不能凭 ws-default 兜底拿 full-auto → `workspace_mismatch`。
- **V21-A2**：`continuation_workspace_changed` 改为比较完整 workspace 快照（id + 规范化 path，大小写不敏感）；旧 run 无 workspace 快照、同 id 换 path 均判 changed 并跳过所有未完成工具重跑。
- **V21-A3**：`removeWorkspace` 改为顺序安全：先清 permission grant（workspaces.js）与 token（ipc.js beforeCommit 钩子）再写 store；两次 `store.set` 任一次抛错都会把 `agentWorkspaces` / `chats` 两个快照恢复并返回 `store_error`；行为按已拍板：引用对话清 `workspaceId` 归「未选择工作区」。
- V21-S2：`renameWorkspace` 额外拒绝 Unicode 双向控制字符；V21-S3：`loadCollapsedWorkspaces` 增加上限（原始串 4KB、数组前 200 项、id 200 字符）。
- UI 走查 U-04~U-09 已修：组头标题行点击折叠、组菜单键盘导航、synthetic 默认组不可用警告、repair 弹窗路径、确认弹窗 Esc/焦点循环、`#agent-add-workspace-btn` 语义（添加并切换当前对话）。

### 7. 保留的 v2.0.0 能力

- 默认唯一 Agent 路径、三档权限（readonly / standard / full-auto，工作区绑定）、MCP 进入 Agent 循环、对比模式旧记录只读、多轮工具循环、内置 7 工具与审批、恢复续跑、上下文预算与 AGENTS.md、兼容降级、长文本分页、统计、附件、技能、模型目录、自动更新、代码预览等均沿用。
- 测试改动：v2.0 的直答相关用例删除并改写为 `modelTransport` 直测 10 项；`agent-only` 15→24 checks；新增 `agent-workspaces.test.js`、`agent-v2.1-acceptance.test.js`、`ui-v2.1-review-fixes.test.js` 等（逐条见 `docs/test-change-log-v2.md` §9–§11）。

## 移除的功能

1. **按次直答（不用工具）入口与协议**：发送按钮下拉、`Alt+Enter` 快捷、`direct:true` 分流、`stream.js` 的 `handleDirectAnswerRequest`、`message.direct` 徽标全部移除；所有发送走 Agent 循环（伪造 `direct:true` 仍按 Agent 执行）。旧直答消息按普通助手文本渲染。
2. **新对话的「不选工作区 · 仅对话（不用工具）」入口与工作区第一屏**：新对话一律绑定工作区；旧 `workspaceSkipped` 对话的「仅对话（不用工具）」兼容入口保留（旧数据）。
3. **侧边栏顶部全局「新对话」按钮**：改为每个工作区分组标题栏的「+」新对话与 `Ctrl+N`。
4. **旧 v2.0 的 `workspaceSkipped` 新流程**：不再由新对话写入。
5. **旧直答/首屏相关的死样式**：`agent.css` 残留 12 行（`.agent-workspace-firstrun*` / `.send-options-*` / `.agent-direct-badge`）无 DOM/功能影响，属低优先清理项。

## 兼容与旧数据

| 旧数据形态 | v2.1.0 行为 |
|---|---|
| 无 `workspaceId` 的旧聊天（v1.2.5 / v1.3.0） | 归入「未选择工作区」分组；打开显示提示条「使用默认工作区 / 选择其他工作区…」；选择后移入对应组并清 `workspaceSkipped` |
| 旧 `workspaceSkipped:true` 的「仅对话」聊天 | 仍在「未选择工作区」分组，标「仅对话」徽标；可继续「仅对话（不用工具）」（`noTools` 遗留一版）或选默认工作区 |
| `workspaceId` 已失效/已移除的聊天 | 归入「未选择工作区」分组（带警告图标），可重新选工作区 |
| 旧 `legacyComparison` 对比聊天 | 置底「旧对比记录（只读）」分组，只读分栏可看可导出、不能发送、无「+」 |
| 旧 `message.direct === true` 消息 | 字段保留，按普通助手文本渲染（无徽标） |
| 旧 `chat.mode` / `chat.mode:'chat'` | 仍只读忽略，不参与分发 |
| 旧导出 JSON（无 `schemaVersion`） | 可导入；`sanitizeImportedChat` 仍剥离 `permissionMode`/`workspaceSkipped`/`mcpServerIds`，`workspaceId` 仅在当前已注册工作区存在时保留 |
| 旧 `agent` 摘要 / run 文件缺失 | `buildAgentHistory` 仍 `run_ref_missing` 退化为最终文本 |
| 旧工作区列表 | 原样保留；首次启动由主进程幂等补 `ws-default` 默认工作区（若有同路径旧工作区则合并复用）；原工作区 id 与对话保留 |

## 升级注意

- **从 v2.0.0 升级**：首次启动先创建/注册默认工作区（`文档\chat-in-one\workspace`，若文档目录不可用回退 `userData\workspace`）。新对话将默认进入默认工作区；旧对话在「未选择工作区」分组，选「使用默认工作区」即可继续。升级前建议备份 userData 目录（含 `chats`、`agentWorkspaces`、`agent-runs`）。
- **直答消失**：原来的「直答（不用工具）」入口/`Alt+Enter`/消息「直答」徽标不再存在；所有发送走 Agent 循环。需要纯文本回答时由模型不支持工具时的降级（`degraded`）或等 v2.2 能力补课，不再有按次直答旁路。
- **工作区依赖**：新对话一律绑定工作区；未选工作区旧对话需要选「使用默认工作区」或其他工作区后才能发送。删除工作区不会删磁盘文件，但该工作区下对话会归入「未选择工作区」并需重新选择工作区。
- **权限档**：切换工作区/移除工作区/切换对话/重启/重载仍会重置为标准；full-auto 仍只本会话、绑定 (chatId, workspaceId)、需原生确认。
- **数据/设置**：服务商、模型目录、API Key、技能、温度/Top P、聊天记录沿用原存储，不需要重新配置。
- **旧导出**：新导出仍 `schemaVersion: 2`、不含 `permissionMode`；导入旧 JSON 照常接受。

## 回滚注意

- **数据层只增不删**：v2.1 新增 `agentWorkspaces` 的 `ws-default` 记录、对话的 `workspaceId` 绑定与 `workspaceSkipped` 清理（可回退）；不删除旧字段；不重写历史数据；无迁移脚本。
- **回滚到 v2.0.0**：可安装 v2.0.0 安装包；v2.0 的扁平侧边栏与工作区第一屏仍在，`ws-default` 会被当普通工作区列在 `agentWorkspaces` 中，v2.1 中已绑定默认工作区的对话仍可按 `workspaceId` 打开；被清除 `workspaceSkipped` 的旧对话在 v2.0 会回到未选工作区提示；直答功能只随 v2.0 包回来。原 `chat.mode` 等旧字段保持原样。建议回滚前备份 userData（`chats` / `agentWorkspaces` / `agent-runs`）。
- **无运行时开关**：本版没有 `CHAT_IN_ONE_AGENT_ONLY` 之类运行时回退开关，回滚只能安装旧版或回退代码重新打包。
- **自动更新不会自动降级**：GitHub Release 的 `latest.yml` 仍指向 v2.1.0 时，已升级用户不会自动退回；需要手动安装旧版安装包；如要停止扩散，需处理 v2.1.0 Release（取消发布/删除或按旧版重新提供 `latest.yml`）。
- 事实层面：v2.1.0 的 `latest.yml` 版本号 2.1.0 必须严格大于 2.0.0；安装前确认 `version: 2.1.0` 与 sha512 对应安装包。

## 已知限制

- **未做（v2.1 仍出界）**：todo/Plan 模式、子 Agent、`web_search` 搜索工具、对比 Agent 化、全自动默认/永久白名单、定时任务/后台执行、工作区拖拽排序、工作区图标/颜色、多窗口、侧边栏对话搜索。
- 默认工作区路径不可配置；默认工作区不能移除、可重命名（仅显示名）。
- 仅 Windows x64；安装包未做代码签名，Windows 可能提示「未知发布者」/ SmartScreen。
- 工具调用严格串行；MCP 工具在 `full-auto` 下仍需审批；按对话 MCP 选择 UI 仍未有入口（`chat.mcpServerIds` 仅数据字段）。
- 非 OpenAI 兼容原生协议不支持工具调用，按降级阶梯转普通回答并提示。
- 上下文预算为启发式估算（best-effort），无 `contextWindowTokens` 时只提示不裁剪；`AGENTS.md` 只读工作区根目录一份。
- 不自动 git 提交、无一键回滚、无完整 diff 编辑器；运行记录与本机聊天摘要为明文，保留 200 个 / 30 天。
- 已知遗留（非阻断）：`agent.css` 12 行退场死样式；V21-S1（默认工作区路径不查 reparse point、grant 无 path 快照）留待后续；部分覆盖缺口（V21-WS-2 两者全失败、V21-WS-6 伪造路径/重复目录、V21-UI-6 chip 菜单切换 E2E、V21-UI-10 跨组全选、V21-UI-13 导入归组）。
- 自动化验收为隐藏窗口；打包版原生确认弹窗外观/默认焦点、可见窗口人工走查、安装/升级流程需发布后人工验证。

### 安全提示与接受风险（沿用 v2.0.0）

- `run_command` 不是沙箱：经批准或全自动放行的命令以当前用户权限运行，可访问工作区外文件与网络；工作区只约束 cwd 与文件工具。
- 全自动不是安全模式：只跳过内置写/改/命令的逐次确认，提示注入仍可能诱导模型直接写文件或执行命令，且无回滚；审计记录为本机明文 JSONL。
- `fetch_url` 自动抓取的残余外发风险、审批无超时与用户社会工程、运行记录/聊天摘要本机明文、Windows 进程树与终端语义残余、DNS/网络环境残余、过宽工作区、MCP 服务器为受信任本地进程、强制退出/崩溃不清理等 v2.0.0 接受风险全部沿用，未降低。
- v1.3.0 的「普通聊天 MCP 零确认」缺口已在 v2.0.0 随旧两轮路径删除而关闭，v2.1.0 沿用。

## 验证命令与结果（2026-12-16 定稿）

| 命令 | 结果 | 说明 |
|---|---|---|
| `npm test -- --runInBand` | **29 suites / 325 tests 全通过** | Jest 全量（含 v2.1 验收与 UI 走查修复） |
| `npm run test:electron` | **60 项（上报口径）全通过** | 渲染器 smoke |
| `npm run test:agent` | **main 48 + crash 1 + verify 3 全通过** | 真实 Electron/preload/IPC Agent 端到端 |
| `npm run test:stress` | **7 + 1 全通过** | 长文本压力 7 项 + Agent 50 步长任务 1 项 |
| `npm run test:agent-only` | **24 项全通过** | v2.1 独立验收（默认工作区、侧边栏分组、Ctrl+N、直答退场、continuation_workspace_changed 等） |
| `npm run dist` | **成功**：`chat-in-one-Setup-2.1.0.exe`（114,192,012 字节）、`.blockmap`（119,636 字节）、`latest.yml`（351 字节，version 2.1.0，sha512 一致） | Windows NSIS x64 安装包；详见检查清单「实际构建产物」 |

> 数据来源：`docs/agent-v2.1-acceptance-report.md`（B4 独立验收，2026-12-16 02:15）与 `docs/test-change-log-v2.md` §10/§11（最终 29 套件 / 325 项）。v2.1 退场项 grep 0 残留（除 12 行死 CSS）。

## 安装说明

- 下载 `chat-in-one-Setup-2.1.0.exe` 运行安装（Windows 10/11 x64）。
- 已安装 v2.0.0 的用户：打开「关于 → 检查更新」应能看到 v2.1.0 并下载、重启安装（仅打包版生效）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示；升级前建议备份 userData。
- 首次启动自动创建默认工作区目录（`文档\chat-in-one\workspace`）；在旧对话「未选择工作区」分组中点「使用默认工作区」即可继续。
- 完整发布流程与校验见 `docs/release-checklist-agent-v2.1.0.md`。
