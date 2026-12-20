# chat-in-one v2.3.0 发布说明

发布日期：2026-12-20 · 适用平台：Windows 10/11 x64 · 版本：v2.3.0

v2.3.0 的主题是「底层质量与连接能力」：模型接入层核心（协议适配器抽取、主进程模型元数据、统一错误码与步骤级重试）、MCP v2.2 核心（schema v2 / Streamable HTTP / 凭据存储 / 结构化错误码）、完整沙箱执行器（Windows 受限令牌 + Low IL + ACL）、通用 ACP + DSH 后端（`dsh-acp`）。四条线并行交付，安全评审 Go、独立验收通过。

## 更新内容

### 1. 模型接入层核心（M1）

- **协议适配器抽取**：新增 `src/js/main/llm/adapters/`（`registry.js`、`openaiCompletions.js`），把原 `network.js` / `modelTransport.js` / `providerCompat.js` 的 URL 构造、请求头、请求体不变量、SSE/JSON 解析、tool_calls 归一、usage 映射搬入适配器；行为与 v2.2.0 逐字节等价（请求体仍不发 `stream`/`stream_options`、默认不发输出上限、`tool_choice:'auto'`）。
- **主进程模型元数据权威**：新增 `src/js/main/llm/capabilities.js`（`resolveModelInfo`）：上下文窗口、最大输出、输入模态、推理等级、compat、能力等以主进程 `provider.allModels` 为权威；**欠声明优先**（缺省 `inputModalities:['text']`、`capabilities:{}` 不默认 tools）；缺失时发一次 `model_metadata_missing` notice 并回退渲染层提示；`normalizeAllModels`/`whitelistModelEntry` 去未知字段、去重、规范化。
- **统一错误码与诊断**：新增 `src/js/main/llm/errors.js`：`LlmError` + `ERROR_CODES`（23 个码 + `HTTP_<status>`），`classifyHttpStatus`（401→AUTH、429→RATE_LIMIT、5xx→SERVER、408→TIMEOUT、context→CONTEXT_WINDOW_EXCEEDED 等）、`classifyHttpError`（读 `x-request-id`/`Retry-After`，脱敏 + 截断）、`diagnosticsOf` 安全诊断字段；`stream-error` 带 `code/status/providerRequestId/providerId/modelName/endpointHost/attempts/retryable/diagnostics`，`run-end` 带 `diagnostics`。
- **步骤级重试**：新增 `src/js/main/llm/retry.js`：可重试码（RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT/EMPTY_RESPONSE/STREAM_CLOSED），默认最多 2 次（`settings.agent.llmRetryMax` 0–5 可配，默认 2），500ms 起指数退避上限 10s（±10% 抖动），`Retry-After` 优先且可被 `AbortSignal` 中断；可见输出后不重试；与降级阶梯共享单步总尝试预算 ≤5；写 `retry` 记录 + `provider_retry` notice。**空响应（EMPTY_RESPONSE）不再当成功**，可重试，耗尽走 `stream-error`。
- **设置页**：模型行详情新增「编辑元数据」入口（上下文窗口、最大输出、输入类型文本/图片、工具支持、推理等级档位、默认等级；未知字段丢弃、id 不可变）；Agent 设置新增「模型请求重试次数（0–5）」；`get-settings` 的 `settings.agent` 投影增 `llmRetryMax`。

### 2. MCP v2.2 核心（M2）

- **schema v2**：`src/js/main/mcp/schema.js` 新增 `transport`（`stdio` / `streamable-http`）、`url`、`headers`、`env`、`timeoutMs` / `startupTimeoutMs` / `closeTimeoutMs`、`toolLoading`；旧 `{args:"-y, pkg"}` 只读拆数组；`serverName` 保存后不可变（改显示名不换命名空间）；默认超时 60s / 30s / 5s（夹紧至 50ms–300s/60s）；未知 transport 回落 stdio。
- **Streamable HTTP**：新增 `src/js/main/mcp/transport.js`：`validateMcpUrl`（仅 `http:`/`https:`，拒绝内嵌用户名密码等）；`createGuardedFetch`（同源重定向最多 5 跳并保留请求头，**跨源重定向直接拒绝且不转发 Authorization**，303/301/302+POST 转 GET）；`createMcpTransport`（stdio 用 SDK 默认环境白名单 + 解析后的显式 env，绝不继承 `process.env`；HTTP 走 `StreamableHTTPClientTransport`）。
- **凭据存储**：新增 `src/js/main/mcp/credentials.js`：`mcpCredentials` 主进程独占、`safe:v1:` safeStorage 加密；`${credential:NAME}` 引用解析覆盖 command/cwd/url/args/env/headers；缺失 → `waiting-credentials` 状态与 `MCP_CREDENTIALS_UNAVAILABLE`，不 spawn；凭据只写不读（`get-settings`/列表/详情只回 `hasValue`，不返回明文）；`get-settings` / 公开视图只给 `envRefs`/`headerRefs`/`credentialRefs`。
- **env/headers 只接受凭据引用**：明文 `env`/`headers` 保存被拒（`invalid_env`/`invalid_headers`），不弹确认；旧数据里的明文 env/headers 读侧直接丢弃。
- **结构化 MCP 错误码**：新增 `src/js/main/mcp/errors.js`（`MCP_ERROR_CODES` 九类 + `normalizeMcpErrorCode` 旧码归一 + `classifyMcpError` + `sanitizeMcpMessage` 脱敏），单服务器失败只影响自身并带 `serverName`/`errorCode` notice；`MCP_TIMEOUT` / `MCP_CONNECTION_CLOSED` / `MCP_SERVER_UNAVAILABLE` / `MCP_CREDENTIALS_UNAVAILABLE` 等可见。
- **状态与探活**：`listMcpServers` 状态（未测试/可用/不可用/已禁用/等待凭据）+ 最近错误 + 工具数；远程 URL 探活；设置页 MCP 表单 v2、凭据只写表单（每行 `名称=值`，保存后清空）与状态 chips。

### 3. 完整沙箱执行器（M4）

- 新增 `src/js/main/agent/sandbox.js`（S0 契约：`SANDBOX_MODES`、`resolveSandboxPolicy`、`confine`、`SANDBOX_ERROR_CODES`、`projectRunSandbox`、`classifySandboxOutcome`、`WINDOWS_UNENFORCED=['network','read']`）与 Windows 受限令牌 + Low IL + ACL 后端 `src/js/main/agent/sandbox/winAcl.js` + `sandbox/helper/windows-acl-run.cs`（csc 编译到 `%TEMP%/chat-in-one-sandbox-helper/windows-acl-run.exe`）。
- **权限预设**（`permissions.SANDBOX_PRESETS`）：readonly → `read-only` + `never`；standard → `workspace-write` + `on-request`；full-auto → `workspace-write` + `never`；`danger-full-access` 单独结构、需显式二次确认（`permissionState.grantDangerFullAccess`，工作区限定）。`shell.js` 的 `executeCommand` 调 `confine()` 走沙箱；`agentUi` 审批卡新增 `data-field="sandbox"`。
- **诚实边界**：Windows 后端固定上报 `enforcement:'partial'` + `unenforced:['network','read']`——**仅限制工作区写入；读取与网络不受限，不是完整沙箱**；`SANDBOX_UNAVAILABLE` fail-closed（无 helper/后端不 spawn）；`sandbox_denied`（沙箱拒绝）与 `runner_error`（helper 坏）区分；run header / permission-mode 记录 / stream-end / summary 带 `sandboxMode` / `enforcement` / `sandboxBackend` / `sandboxUnenforced`。
- S0/S1/S2/S3 通过，**S4 部分通过**（`checkWorkspaceSandbox`/`cleanupWorkspaceSandbox` 无调用点，网络限制未做）。

### 4. 通用 ACP + DSH 后端（M5）

- 新增 `src/js/main/agent/external/acpClient.js`（ACP v1 over stdio JSONL：initialize → authenticate → session/new / session/resume → session/prompt → session/cancel → session/close）与 `acpAdapter.js`（`session/update` → 现有事件/记录：文本/思考 → stream-chunk、tool_call → 工具卡、usage → usageTotal/usageAbsolute、未知 update 只 notice）；`session/request_permission` → 现有审批弹窗（只回 allow-once/reject-once 的 optionId 或 cancelled；无 allow_once 选项 / run 非活跃 / readonly 档 → 自动拒绝；standard 档走 ApprovalBroker）。
- 后端注册表新增 **`dsh-acp`**（name「DSH (ACP)」、protocol `acp`、level L1、`permissionModes:['readonly']`、无 token delta）；设置页「外部引擎」与对话头部引擎徽标支持多后端（Codex / DSH 并列，仍实验性）；`dsh --profile acp` 启动；`chat.backend='dsh-acp'` 数据兼容，旧 codex 对话不受影响；真实 `dsh 0.3.0-rc.2` 的 initialize/session/new/session/close 冒烟通过。
- 遗留：无 token delta（已发 `external_no_token_delta` notice）、无 plan/todo/终端/文件系统能力、无 DSH 专属 Electron E2E。

### 5. 安全评审 v2.3 修复（Go：0 阻断 / 4 应修 / 7 建议）

- 安全评审 Go（0 阻断 / 4 应修 / 7 建议）；**4 应修已全部修复并复评**：
  - V23-1：打包版 `CHAT_IN_ONE_SANDBOX_HELPER_DIR` 无 env 门禁 → 已加 `envOverrideAllowed()`（打包版固定 `<userData>/sandbox-helper`）+ helper manifest sha256 完整性校验；
  - V23-2：read-only「所有写入都会被拒绝」文案失实 → 改「工作区写入被拒绝」；
  - V23-3：inBand `providerMessage` 漏脱敏 → 已修（`redactSecrets` + 单测）；
  - V23-4：safeStorage 不可用时 MCP 凭据静默明文落盘 → 已 fail-closed（`MCP_CREDENTIALS_UNAVAILABLE` 不写盘）。
- 7 条建议（G1–G7）未修，列为观察（不阻断）。

### 6. UI 走查修复与其他

- UI 走查：7 个 UI 缺陷（0 高 / 3 中 / 4 低），U-01~U-04 已修（full-auto 文案、元数据默认等级下拉、外部审批 impact、model-meta 样式）；L-01~L-03 低优先未改；3 条观察。
- Gitee：仍只镜像代码与 tag（`mirror` job 3 次重试；release job 只推 tag，不建 Gitee Release、不传安装包）；**客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**。
- 保留的 v2.2.0 能力：外部引擎 Codex L2（仍只读）、todo 只读清单、审批交互打磨、工作区化侧边栏、默认工作区、MCP 管理、三档权限、对比只读、恢复续跑等全部沿用。

## 移除的功能 / 变更

1. 无移除的既有功能。
2. **沙箱语义变更**：v2.2 的「命令沙箱最小加固」的 `sandboxMode:'none'` 改为真实值（如 `workspace-write` + `enforcement:'partial'`）；`run_command` 现在经 `confine()` 走 Windows 沙箱（readonly → read-only；standard/full-auto → workspace-write）。`danger-full-access` 需显式确认。
3. **MCP 配置 schema v2**：`transport` 默认 `stdio`；`env`/`headers` 只接受 `${credential:NAME}` 引用，旧明文 env/headers 读侧丢弃；`.args` 逗号串只读归一；`serverName` 保存后不可变。
4. **新增设置**：`settings.agent.llmRetryMax`（默认 2，0–5）；模型元数据编辑 UI；MCP 凭据管理、远程 URL 表单。
5. **新版错误码/诊断字段**：`LlmError` 的 `code`/`failure`/`diagnostics` 与 `stream-error` 新字段（保留旧 `status/body/url/inBand` 兼容）。
6. **外部引擎后端**：新增 `dsh-acp`（实验性、仅只读），Codex 行为不变。

## 兼容与旧数据

| 旧数据 / 行为 | v2.3.0 行为 |
|---|---|
| 旧 `provider.allModels` 旧字段 | `capabilities.normalizeAllModels` 归一（`context_window`/`context_length`/`max_input_tokens` 等旧字段可读）；只增不改，旧字段保留 |
| 旧 `settings.agent` 无 `llmRetryMax` | 默认 2（`initStore` 补默认，0–5 可配） |
| 旧 `settings.mcpServers`（`args` 逗号串、无 transport） | 只读归一（`args` 拆数组、transport 默认 stdio、enabled 默认 true）；旧明文 `env`/`headers` 读侧丢弃（不进入公开视图/子进程环境） |
| 旧 MCP 凭据（无 `mcpCredentials`） | 缺失即未配置；`${credential:NAME}` 引用未解析 → `waiting-credentials`，不 spawn |
| 旧 run 记录无 `sandboxMode`/`enforcement` | 读侧归一为 `none`；新 run 写入真实值（如 `workspace-write`/`partial`） |
| 旧 `chat.backend`（`builtin`/`codex-cli`） | 沿用；`dsh-acp` 新值；旧 codex 对话不受影响 |
| 旧 `settings.externalEngines`（无 dshAcp） | `normalizeExternalEngines` 补默认；`get-settings` 只投影 `configured/enabled`，不含路径 |
| 旧导出 JSON / 旧对话字段 | 沿用 v2.2 兼容；`schemaVersion: 2`、旧字段保留 |

## 升级注意

- 从 v2.2.0 升级：已有配置、对话、API Key、MCP 服务器、工作区、run 记录沿用；`settings.agent.llmRetryMax` 默认 2。
- **沙箱行为变化**：`run_command` 现在走 Windows 沙箱执行器（`enforcement:'partial'`，仅限制工作区写入；读取与网络不受限，不是完整沙箱）。如本机无 helper，会 fail-closed `SANDBOX_UNAVAILABLE`（不会无限制 spawn）；首次使用会编译 helper（`%TEMP%/chat-in-one-sandbox-helper`）。`danger-full-access` 需单独显式确认。
- **MCP v2.2**：现有服务器保留；旧 `args` 逗号串自动拆数组；旧的明文 `env`/`headers` 被丢弃，需要改用 `${credential:NAME}` 引用并在设置页重新录入凭据（只写、不回显）。远程 URL 仅 `http:`/`https:`。
- 外部引擎：Codex 仍只读；新增 DSH (ACP) 后端（实验性、只读）；standard 仍不开放（等真实冒烟）。
- 升级前建议备份 userData（`settings`/`chats`/`agent-runs`）。

## 回滚注意

- 数据层：v2.3 新增 `llmRetryMax`、`mcpCredentials`、MCP schema v2 字段（`transport`/`url`/`envRefs`/`headerRefs`/超时）、`sandboxMode`/`enforcement` 真实值、`sandboxBackend`/`sandboxUnenforced`、`dsh-acp` 后端字段、`retry` 记录/`diagnostics` 等；不删除旧字段、不重写历史数据。
- 回滚到 v2.2.0：可安装 v2.2.0 安装包；旧版不认识 `mcpCredentials`、`transport:'streamable-http'`、`dsh-acp` 后端等字段——MCP 远程/凭据配置与 DSH 对话可能不可用（请先备份 userData）；`sandboxMode` 回到 v2.2 的 `none` 语义；`llmRetryMax` 被忽略。建议回滚前备份。
- 无 `CHAT_IN_ONE_AGENT_ONLY` 之类运行时回滚开关；回滚只能安装旧版或回退代码重新打包。
- 自动更新不会自动降级：`latest.yml` 仍指向 v2.3.0 时已升级用户不会自动退回；如需停止扩散，需处理 v2.3.0 Release。
- 版本号要求：`latest.yml` 的 `version: 2.3.0` 必须严格大于 2.2.0，且 sha512/size 与安装包一致。

## 已知限制

- **独立验收结果**：PRD 30 条 AC — **通过 24 条、部分通过 2 条（AC-3 设置页元数据保存无自动化测试、AC-4 错误卡片中文摘要+code+requestId 未实现）、未通过 0、未验证 4 条（AC-7/8/12 属 M3 推理/compat/发现 未开工；AC-22 跨 run MCP 连接复用未做）**；M4 沙箱 S0–S3 通过、**S4 部分通过**（`checkWorkspaceSandbox`/`cleanupWorkspaceSandbox` 无调用点、网络限制未做、硬链接边界如实 unenforced）。
- **未开工 M3**：推理等级（reasoningEfforts）请求构造、compat 开关（maxTokensField/systemRole/requiresReasoningContentOnAssistantMessages）、协议感知模型发现（llm/discovery.js）、Responses/Anthropic 适配器。**未做**：MCP 跨 run 连接复用/重连/工具刷新（架构 §4.4 P1）、MCP 资源工具/instructions 注入/导入导出、旧式 SSE transport、MCP 远程 Electron E2E、DSH Electron E2E、M4 Electron 级 E2E。
- **安全建议未修（G1–G7，不阻断）**：probe 只看 csc 存在、reject 签名过宽、S4 清理无调用点、短 secret 不脱敏、acpAdapter title 未 clip、无 reject_once 回退 reject_always、provider protocol 白名单未扩。
- **UI 低优先未改（3 条）**：外部引擎说明仍写只支持 Codex CLI、编辑 MCP 时 serverName 输入框未禁用、元数据编辑可访问性（aria-controls/fieldset）。
- **standard 档仍只读**：Codex 与 DSH 外部引擎 `permissionModes:['readonly']`；`standard`/`full-auto` 请求降只读并 notice；standard 待真实冒烟后评估。
- **覆盖缺口（非缺陷）**：AC-3 元数据编辑无自动化测试；AC-4 诊断展示未做；无 M4 Electron E2E、无远程 MCP Electron E2E、无 DSH Electron E2E / 真实 UI 走查；真实 Codex/DSH standard 未验证；回滚未实测；`docs/test-change-log-v2.3.md` 未创建（登记在 `docs/test-change-log-v2.md` §18 与 notes）。
- **继承 v2.2.x 边界**：仅 Windows x64、未签名（SmartScreen）；工具串行；非 OpenAI 兼容原生协议降级；上下文估算启发式；AGENTS.md 仅工作区根目录；运行记录/聊天摘要本机明文保留 200 个 / 30 天；MCP 本地服务器需原生确认（非沙箱）；provider `apiKeyEnv` 已移除。
- **未做（v2.3 出界）**：子 Agent/多 Agent 委派、Plan 模式、`web_search`、对比 Agent 化、全自动默认/永久白名单、定时任务/后台执行、工作区拖拽排序、多窗口、侧边栏对话搜索、模型接入层 Responses/Anthropic 适配器。

### 安全提示与接受风险（沿用 v2.1.x/v2.2）

- 内置 `run_command`、MCP 本地服务器、外部引擎（Codex/DSH）均不是完整沙箱：Windows 沙箱执行器仅限制工作区写入（`enforcement:'partial'`，`unenforced:['network','read']`），读取与网络不受限；沙箱不可用时 fail-closed `SANDBOX_UNAVAILABLE`，不会无限制 spawn。
- 全自动不是安全模式；`fetch_url` 自动抓取残余外发、审批无超时与用户社会工程、运行记录/聊天摘要本机明文、Windows 进程树与终端语义残余、DNS/网络环境残余、过宽工作区、强制退出/崩溃不清理等既有接受风险沿用。
- 外部引擎由用户本机安装与登录，chat-in-one 不读取、不转发其 API Key；外部引擎自身的沙箱/权限策略由其管理；外部引擎仅只读。

## 验证命令与结果（2026-12-20 实测）

> 执行前 `$env:ELECTRON_RUN_AS_NODE = $null`。

| 命令 | 实测结果 | 说明 |
|---|---|---|
| `npm test -- --ci --runInBand` | **54 suites / 759 tests 全通过**（exit 0） | Jest 全量（含 v2.3 M1/M2/M4/M5、安全修复、UI 修复、独立验收 35 项） |
| `npm run test:electron` | **60 项（上报口径）全通过**（exit 0） | 渲染器 smoke |
| `npm run test:agent` | **main 48 + crash 1 + verify 3 全通过**（exit 0） | 内置 Agent 端到端 |
| `npm run test:stress` | **7 + 1 全通过**（exit 0） | 长文本压力 + Agent 50 步长任务 |
| `npm run test:agent-only` | **27 项全通过**（exit 0） | v2.1/v2.1.1 独立验收 |
| `npm run test:external` | **13 项全通过**（exit 0） | 外部引擎 Electron E2E |
| `npm run dist` | **成功**（EBUSY 后改用外部临时 config 输出到 `%TEMP%`）：`chat-in-one-Setup-2.3.0.exe`（115,829,855 字节）、`.blockmap`（121,028 字节）、`latest.yml`（351 字节，version 2.3.0，sha512 一致） | Windows NSIS x64 安装包；详见检查清单「实际构建产物」 |

- 数据来源：`docs/agent-v2.3-acceptance-report.md`（2026-12-20 08:03 最终快照）、`docs/reviews/security-review-v2.3.md` §7（复评）、`docs/reviews/ui-v2.3-review.md`、`docs/agent-v2.3-{m1,m2,m4,m5}-notes.md`。

## 安装说明

- 下载 `chat-in-one-Setup-2.3.0.exe` 运行安装（Windows 10/11 x64）。
- 已安装 v2.2.0 的用户：打开「关于 → 检查更新」应能看到 v2.3.0 并下载、重启安装（仅打包版生效；更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载）。
- 安装包未做 Authenticode 签名，Windows 可能显示 SmartScreen「未知发布者」提示；升级前建议备份 userData。
- 升级后请留意：`run_command` 现在走 Windows 沙箱（`enforcement:'partial'`，仅限制工作区写入）；MCP 旧的明文 env/headers 已丢弃，需改用 `${credential:NAME}` 引用重新录入凭据。
- 完整发布流程与校验见 `docs/release-checklist-agent-v2.3.0.md`。
