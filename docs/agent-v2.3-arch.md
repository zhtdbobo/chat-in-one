# chat-in-one v2.3 架构方案：模型接入层、MCP 连接能力、沙箱执行器与通用 ACP

- 状态：架构设计稿（v2.2.0 已发布，HEAD `77672e8`）
- 日期：2026-12-19
- 基线：v2.2.0（可选 Codex 外部后端 L2、todo 只读清单、审批打磨、沙箱最小加固）；v2.3 不含子 Agent（子 Agent 排 v2.4，见路线图 §6）
- 依据：`docs/agent-v2.1-v2.2-roadmap.md` §4（v2.3 版本行：模型接入层核心 15–25 人日 + MCP v2.2 核心 7.5–12 人日 + 沙箱可选 + 通用 ACP/DSH 4–6 人日，合计约 22–37 人日）；`docs/agent-v2.2-model-integration-dsh.md` §3（3.1 目标架构、3.2 A–I、3.3 总表、3.4 落地顺序）；`docs/agent-v2.2-mcp-external-dsh.md` §3.3/§3.4/§6；`docs/reviews/sandbox-research.md` §3/§5；`docs/agent-v2.2-external-harness-arch.md` §1.3（DSH ACP 契约）；`docs/agent-v2.2-arch.md`（结构参考）；`AGENTS.md`
- 范围：只写文档，不改 `src/`、不改 `package.json`、不 git commit

---

## 0. 结论摘要

1. **三条主线 + 一条并行线**：模型接入层（`llm/` 薄适配层 + 主进程元数据 + 错误/重试 + 推理/compat）、MCP 连接能力（schema v2 + Streamable HTTP + 凭据 + 错误码）、沙箱执行器（`agent/sandbox.js` + Windows 受限令牌后端，可选/按评估）；通用 ACP + DSH 后端作为并行线，复用 v2.2 的 `agent/external/` 外围设施。
2. **模型接入先做行为等价的抽取**：`modelTransport.js` 的请求体构造/SSE 解析搬进 `llm/adapters/openaiCompletions.js`，`providerCompat.buildRequestBody` 保留兼容导出转调；先保「默认不发 thinking/输出上限/stream」不变量与全部既有回归，再谈新能力。
3. **模型能力元数据主进程化**：新增 `llm/capabilities.js`，`resolveModelInfo(providerId, modelName)` 从 store 的 `provider.allModels` 解析；请求不再信任渲染层传入的 `modelCapabilities`/`contextWindowTokens`（可保留为 UI 预检）。未声明字段按「欠声明优先」：默认 `[text]`、能力未知，不默认 `tools=true`。
4. **错误码与重试**：新增 `llm/errors.js`（`LlmError` + `failure{code,status,requestId,providerRetryAfterMs,retryable}`）与 `llm/retry.js`；只在本次尝试**尚未产生可见输出/工具调用**前重试，默认最多 2 次、退避 500ms→10s、尊重 `Retry-After`、可被 `AbortSignal` 中断；与现有降级阶梯共用尝试预算（单步总尝试 ≤ 5）。
5. **推理等级与 compat**：移除 `kimi-k2.6` 硬编码特例；模型条目 `reasoningEfforts`/`defaultEffort`/`compat.thinkingFormat` 决定思考参数；新增会话字段 `chat.reasoningEffort`（兼容 `enableThinking`）；`echoReasoning` 改为模型级开关。
6. **MCP schema v2**：`transport` 扩为 `stdio | streamable-http`；新增 `url/headers/env/timeoutMs/startupTimeoutMs/closeTimeoutMs/toolLoading`；`env`/`headers` 存 `${credential:NAME}` 引用不存明文；旧 `{args: "-y, pkg"}` 逗号串**只读兼容**（读取时拆分），写回新 schema 只在用户编辑/保存时发生。
7. **凭据边界**：`apiKeyEnv` 已在 v2.1.1 明确取消（`providerSchema.js` 拒绝 `apiKeyEnv` 并报 `api_key_env_forbidden`）；v2.3 模型密钥继续走 `store.js` 的 `protectApiKey`/safeStorage；MCP 新增主进程独占 `mcpCredentials`（safeStorage 加密、只写不读、渲染层只见「已配置/掩码」）。
8. **沙箱执行器按 S0→S5 阶段推进，且必须 fail-closed**：新增 `src/js/main/agent/sandbox.js`，seam 抄 DSH 的 `confine(argv, policy, {signal}) → {argv, enforcement, backend, denialSignatures, runnerFailureRules, unenforced?}`；Windows 后端为 WRITE_RESTRICTED 受限令牌 + Low IL + ACL（helper 进程 `CreateProcessAsUser`），**固定上报 `enforcement:'partial'` + `unenforced:['network','read']`**；无可用后端抛 `SANDBOX_UNAVAILABLE`，不 spawn。
9. **权限预设升级为 `sandboxMode × approvalPolicy` 双旋钮**：`preset`（readonly/standard/full-auto/danger-full-access）打包两个正交维度；`full-auto` 映射为 `workspace-write + never`（不再是「无沙箱」）；`danger-full-access` 才显式二次确认；与 v2.1.1 三档命名/现有测试兼容（`permissionState.js:10` 的 `MODES` 不改，新增 `sandboxMode/approvalPolicy` 投影）。
10. **通用 ACP + DSH**：`external/` 抽出后端适配器接口（`protocol → adapter`），`backendRegistry.js` 的 `BACKENDS` 表加 `dsh-acp`；DSH 走 `dsh --profile acp`（本机 0.3.0-rc.2），无 token delta、审批只给 `toolCallId` + `allow-once/reject-once`，按 L1/L2 能力声明如实降级。
11. **数据只增不改**：provider/模型条目新字段可选、旧配置缺字段走默认；MCP schema v2 保留旧字段读取；run header 的 `sandboxMode/enforcement` 从 v2.2 的 `none` 变为按策略真实值（旧记录仍读 `none`）；`schemaVersion:2` 不变。
12. **里程碑**：M1 模型接入层基础（适配器抽取 + 元数据 + 错误/重试）→ M2 MCP v2.2 核心（schema v2 + HTTP + 凭据 + 错误码）→ M3 模型接入进阶（推理/compat + 协议发现）→ M4 沙箱执行器（S0–S4）→ M5 通用 ACP + DSH（可并行）。合计约 26–43 人日。

---

## 1. 依据与现状锚点

### 1.1 引用文档核对

| 文档 | 引用章节（已核对） |
|---|---|
| `docs/agent-v2.1-v2.2-roadmap.md` | §4 版本表 v2.3 行（范围、风险、回滚）；§3.2 第 4/5/6 行（Skills、Sandbox、权限档细化）；§6（子 Agent 排 v2.4，不与 v2.3 并行） |
| `docs/agent-v2.2-model-integration-dsh.md` | §3.1 目标架构（`llm/` 模块清单）；§3.2 A 凭据/配置、B 元数据、C 推理/compat、D 错误/重试、E 协议适配、F 发现；§3.3 工作量表；§3.4 落地顺序；§4.1 抄设计清单 |
| `docs/agent-v2.2-mcp-external-dsh.md` | §3.3 v2.2 核心（schema v2、Streamable HTTP、凭据、错误码、超时）；§3.4 P1（连接复用/重连/工具刷新、指令、导入）；§3.6 安全边界；§5 测试 |
| `docs/reviews/sandbox-research.md` | §3 失败模式与假沙箱防范；§3.1 字段草案；§5.1 S0–S5 阶段；§5.2 Windows 落地难点 13 条；§5.3 验收标准 |
| `docs/agent-v2.2-external-harness-arch.md` | §1.3 DSH `dsh --profile acp` 契约与限制；§3.1 external 模块划分；§3.2 后端选择 |
| `docs/agent-v2.2-arch.md` | 全篇结构参考；§2.1 external 模块、§2.8 IPC 清单 |

### 1.2 现有代码锚点（v2.2.0）

| 位置 | 事实 | 对 v2.3 的意义 |
|---|---|---|
| `src/js/main/llm/` | 仅 `providerSchema.js`（字段白名单、`apiKeyEnv` 拒绝、`redactSecrets`）；无 `errors/retry/adapters/capabilities/discovery` | 模型接入层要从零建 `llm/` 其余模块 |
| `src/js/main/modelTransport.js` | 导出 `throwIfAborted`/`createStreamEmitter`/`consumeResponse`/`fetchRoundWithFallback`（约 212 行） | 传输原语保留；SSE/JSON 解析迁入适配器 |
| `src/js/main/agent/providerCompat.js` | `buildRequestBody`、工具调用归一化、降级阶梯、`classifyProviderError`（文本正则） | 保留兼容导出，内部转调适配器；错误分类改用 `llm/errors.js` |
| `src/js/main/agent/loop.js` | `handleAgentRequest` 318 行；`MAX_TOOL_CALLS_PER_RUN = 200`（24 行）、`MAX_STEPS_LIMIT = 50`（25 行）；`runStore.createRun` 467 行；`createToolRegistry({extraTools})` 630 行；`for (let step…)` 818 行；`permissionState` 权威三档 | 重试与元数据接入点；权限预设扩展点；请求构建改走适配器 |
| `src/js/main/agent/session.js` | `RECORD_TYPES` 14–22 行（含 `todo-updated`）；`sandboxMode:'none'`/`enforcement:'none'` 354–355、481 行；`createRun` 写 header | 新增 `retry` 记录类型；sandbox 字段改真实值 |
| `src/js/main/agent/permissionState.js` | `MODES = ['readonly','standard','full-auto']`（10 行）；权威内存态、不落盘 | v2.3 在其上投影 `sandboxMode/approvalPolicy`，不改 `MODES` 值 |
| `src/js/main/mcp/schema.js` | `MCP_TRANSPORTS = ['stdio']`（10 行）；公开字段 `id,name,serverName,transport,command,args,cwd,enabled`（12 行） | 扩为 v2 字段；`publicMcpServerList` 白名单同步扩 |
| `src/js/main/mcp/manager.js` / `probe.js` | CRUD/启停/探活；保存/启用/探活需原生确认 | 新增字段的确认展示（URL/headers 引用名） |
| `src/js/main/mcpClient.js` | 仅 `StdioClientTransport`（4 行）；每 run 现连现关 | 加 `StreamableHTTPClientTransport`；跨 run 复用留 M2/P1 |
| `src/js/main/agent/tools/shell.js` | `classifyCommandRisk` 103 行、`minimalEnvironment` 167 行、`prepareCommand` 231 行、`executeCommand` 299 行 | 沙箱 `confine()` 的调用点（`executeCommand` 内 spawn 前） |
| `src/js/main/agent/external/backendRegistry.js` | `BACKENDS` 表 13–36 行，仅 `codex-cli`，`permissionModes:['readonly']`（34 行） | 加 `dsh-acp` 条目；抽出适配器接口 |
| `src/js/main/agent/external/run.js` | `handleExternalAgentRequest`；L2 eventMap/approvalBridge 已接 | DSH ACP 复用其外围（emitter/broker/run store） |
| `src/js/main/agent/tools/plan.js` | v2.2 已有 `todo_write` | 不动；与 v2.3 无冲突 |
| `src/js/main/store.js` | `protectApiKey` 140 行（safeStorage）、`resolveStoredProvider` 212 行、`getAgentSettings` 43 行 | 模型密钥继续 safeStorage；MCP 凭据独立存储 |

---

## 2. 总体架构与模块划分

### 2.1 目标分层

```
渲染层（settings.js / mcp.js / agent.js / agentUi.js）
   │ 只传 providerId/模型名/会话选择；不传密钥、不传路径、不做能力事实推断
   ▼
ipc.js（白名单/校验/原生确认）
   ├─ llm/            模型接入层：配置、凭据、能力元数据、协议适配、错误、重试、发现
   ├─ mcp/            MCP 连接层：schema v2、凭据、transport、连接管理、错误
   ├─ agent/          Agent 运行时：loop.js（请求/重试/权限/审批）、sandbox.js（命令沙箱）、
   │                  external/（外部引擎：codex-cli、dsh-acp）
   └─ store.js        electron-store + safeStorage（模型 key、MCP 凭据、provider 配置）
```

### 2.2 新增 / 修改模块清单（按里程碑）

| 里程碑 | 新增 | 修改 |
|---|---|---|
| **M1 模型接入层基础** | `llm/errors.js`、`llm/capabilities.js`、`llm/retry.js`、`llm/adapters/registry.js`、`llm/adapters/openaiCompletions.js` | `modelTransport.js`（解析迁出、保留传输原语）、`agent/providerCompat.js`（转调适配器、错误分类）、`agent/loop.js`（`resolveModelInfo`、`LlmError`、重试、run 记录）、`store.js`（模型条目归一化）、`ipc.js`（`get-settings`/`save-settings` 模型字段白名单）、`settings.js`（模型元数据编辑入口）、`session.js`（`retry` 记录类型） |
| **M2 MCP v2.2 核心** | `mcp/credentials.js`、`mcp/transport.js`、`mcp/errors.js` | `mcp/schema.js`（v2 字段 + `streamable-http` + 旧 args 只读兼容）、`mcp/manager.js`（凭据保存/清除、确认展示 URL）、`mcp/probe.js`、`mcpClient.js`（HTTP transport、按服务器错误码）、`mcpBridge.js`（`MCP_*` 错误码、`serverName` 状态）、`ipc.js`（MCP 凭据 IPC、字段白名单）、`settings.js`/`mcp.js`（密码框、引用显示） |
| **M3 模型接入进阶** | `llm/discovery.js`；可选 `llm/adapters/openaiResponses.js`、`llm/adapters/anthropicMessages.js` | `agent/providerCompat.js`（compat 应用）、`llm/capabilities.js`（`reasoningEfforts`）、`agent/loop.js`（`reasoningEffort`、compat 重试）、`modelParameters.js`（去 kimi 特例）、`ipc.js`（`fetch-provider-models`/`test-provider-connection` 协议感知）、`settings.js`（协议选择、推理等级、compat 折叠区）、`agent.js`/`requests.js`（会话字段） |
| **M4 沙箱执行器** | `agent/sandbox.js`、`agent/sandbox/winAcl.js`、`agent/sandbox/helper`（Windows helper 源码/构建产物）、`test/unit/agent-sandbox.test.js` | `agent/tools/shell.js`（`executeCommand` 调 `confine`）、`agent/permissionState.js`（`sandboxMode/approvalPolicy` 投影）、`agent/permissions.js`（预设映射）、`agent/loop.js`（run 记录、错误码、指引）、`agent/context.js`（`sandbox_denied` 指引）、`ipc.js`（确认文案）、`agentUi.js`（审批卡 enforcement/unenforced、状态条） |
| **M5 通用 ACP + DSH** | `agent/external/acpClient.js`、`agent/external/acpAdapter.js`（或 `dshAcp.js`） | `agent/external/backendRegistry.js`（`dsh-acp` 条目、能力声明）、`agent/external/run.js`（按协议分派）、`agent/external/probe.js`（DSH 版本探测、`.cmd` 启动）、`ipc.js`（设置页显示 DSH 选项）、`settings.js`/`externalEngines.js`（引擎列表） |

### 2.3 里程碑依赖顺序

```
M1 模型接入基础 ──► M3 模型接入进阶
M2 MCP v2.2 核心  （与 M1 并行，互不依赖）
M4 沙箱执行器     （依赖 M1 的 errors.js 错误模型；S0 契约可提前）
M5 通用 ACP+DSH   （依赖 v2.2 external 设施；可与 M1–M3 并行，但需先冻结 backendRegistry 接口）
```

**串行约束**：路线图 §4 明确「v2.3 与 v2.4 不并行开发」——v2.3 期间不碰 `loop.js` 的循环结构（只改请求构建/重试/权限投影），子 Agent 的 `runAgentLoop` 抽取留到 v2.4。

---

## 3. 模型接入层

### 3.1 主进程模型元数据 schema（替代渲染层推断）

```jsonc
// settings.providers[i].allModels[j] —— 兼容旧字段，新增字段均可选
{
  "id": "deepseek-v4-pro",
  "name": "DeepSeek V4 Pro",
  "contextWindow": 1048576,
  "maxOutputTokens": 128000,
  "inputModalities": ["text"],               // 缺省 ["text"]；显式 [] 非法
  "reasoningEfforts": { "off": "", "low": "low", "high": "high", "max": "max" },
  "defaultEffort": "high",
  "capabilities": { "tools": true, "vision": false, "reasoning": true },
  "compat": { "thinkingFormat": "deepseek", "maxTokensField": "max_tokens" },
  "supportedParameters": ["temperature", "top_p", "max_tokens"]
}
```

- **解析入口** `llm/capabilities.js`：`resolveModelInfo(providerId, modelName)` → `{contextWindow?, maxOutputTokens?, inputModalities, reasoningEfforts, defaultEffort?, compat, capabilities}`。来源：store 的 `provider.allModels` 条目 → 旧字段归一化（`context_window`/`context_length`/`max_input_tokens`/`top_provider.max_completion_tokens`/`architecture.input_modalities`）→ 缺省值。
- **欠声明优先**：模型不在目录或字段未声明 → `inputModalities:['text']`、`capabilities` 未知（**不默认 `tools=true`**）；`loop.js` 请求前若主进程无该模型元数据而渲染层给了提示 → 发 `agent-notice{code:'model_metadata_missing'}`，继续按未知能力尝试（保留现有降级阶梯兜底）。
- **渲染层只做 UI 预检**：`requests.js`/`agent.js` 仍可发 `modelCapabilities`/`contextWindowTokens` 作为提示，但主进程以 `resolveModelInfo` 为准；两者冲突时主进程优先并发 notice。
- **模型编辑 UI**：`settings.js` 模型行详情可编辑上下文窗口、最大输出、输入类型（文本/图片）、推理等级（档位→发送值）、默认等级、工具支持开关；「获取可用模型」回填候选元数据。
- **125+ 名称库**：保留为 UI 建议（`capabilitiesSource:'inferred'`），不再作为主进程事实。

### 3.2 统一错误码与步骤级重试

```js
// llm/errors.js
class LlmError extends Error {
  constructor(message, code, failure = {}) { ... this.code = code; this.failure = { code, message, ...failure }; }
}
```

- **错误码**（DSH 子集）：`AUTH`、`QUOTA`、`RATE_LIMIT`、`INVALID_REQUEST`、`SERVER`、`CONTEXT_WINDOW_EXCEEDED`、`EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`MALFORMED_RESPONSE`、`STREAM_CLOSED`、`TIMEOUT`、`TRANSPORT`、`MISSING_CREDENTIAL`、`INVALID_CREDENTIAL`、`UNKNOWN_MODEL`、`UNSUPPORTED_OPTION`、`UNSUPPORTED_REASONING_EFFORT`、`UNSUPPORTED_CONTENT`、`CONTENT_REFUSED`、`DISCOVERY_FAILED`、`DISCOVERY_UNSUPPORTED`、`ABORTED`、`UNKNOWN`，其余 `HTTP_<status>`。
- **failure 字段**：`code`、`status`、`requestId`（读 `x-request-id`/`request-id`）、`providerRetryAfterMs`（读 `retry-after-ms`/`retry-after`）、`url`、`param`、`providerMessage`（截断）、`retryable`（由策略判定，不写死）。
- **捕获位置**：`adapters/openaiCompletions.js` 解析 HTTP 非 2xx 错误体 `error.code/type/param/message`；`modelTransport.js` 保留传输层分类（`TIMEOUT`/`TRANSPORT`）；SSE/JSON 解析失败 `MALFORMED_RESPONSE`；提前断开 `STREAM_CLOSED`；终止但无内容 `EMPTY_RESPONSE`；上下文溢出 `CONTEXT_WINDOW_EXCEEDED`。**工具参数非 JSON 仍回填模型继续**（保留 chat-in-one 现有行为）。
- **重试策略**（`llm/retry.js`，`loop.js` 单步请求处）：
  - 仅在**本次尝试尚未产生可见文本/推理/工具调用**且未发生工具副作用前重试；
  - 默认最多 2 次（`settings.agent.llmRetryMax` 0–5）；可重试：`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`、`EMPTY_RESPONSE`、`STREAM_CLOSED`；
  - 退避 500ms 起、指数、上限 10s、±10% 抖动；`providerRetryAfterMs` 在边界内优先；`AbortSignal` 可中断等待；
  - 每次重试写 run JSONL `retry` 记录 `{step, attempt, code, delayMs, providerRetryAfterMs}`（`RECORD_TYPES` 新增 `retry`），并发 `agent-notice{code:'provider_retry'}`（每步每 code 一次）；
  - 与降级阶梯顺序：先同请求重试 → 仍失败且属工具/思考/choice 兼容类 → 降级阶梯；**单步总尝试 ≤ 5**（重试 2 + 阶梯 3 共享预算）。
- **诊断展示**：`stream-error` 与 run 记录带 `{code,status,requestId,providerId,modelName,endpointHost,attempts,retryable}`；`AgentUi` 错误卡显示中文摘要 + 「复制诊断信息」（脱敏）。

### 3.3 推理等级与 compat 开关

- **移除硬编码**：`modelParameters.buildSamplingRequestConfig` 的 `kimi-k2.6 → thinking:{type:'enabled'}` 迁到适配器「思考参数构造」，按模型条目 `reasoningEfforts` + `compat.thinkingFormat` 生成：
  - `openai-completions` 默认不发推理字段；`thinkingFormat:'deepseek'` 时等级 ≠ off 发 `thinking:{type:'enabled'}`（若有 `reasoning_effort` 映射一并发），off 发 `thinking:{type:'disabled'}`；`qwen`/`zai`/`openrouter` 等按各自字段映射（先支持 `deepseek` + `reasoning_effort` 通用映射）。
  - 模型声明 `reasoningEfforts` 且所选等级有值 → 发 `reasoning_effort:<value>`；未声明则不发。
  - `off` 仅当模型声明支持才可选；主进程对非法值在网络 I/O 前返回 `UNSUPPORTED_REASONING_EFFORT`。
- **会话字段**：`chat.reasoningEffort`（新）；保留 `enableThinking` 兼容（`false` 且模型支持 off → off；不支持则不发/提示）；模型切换按 `modelParameterOverrides` 方式恢复默认。
- **工具续轮 reasoning 回传**：`ECHO_REASONING_MODELS` 空集合替换为模型级 `compat.requiresReasoningContentOnAssistantMessages`（默认关闭，逐模型配置）。
- **网关 compat 白名单**（provider/模型 `compat`）：`maxTokensField`（`max_tokens`|`max_completion_tokens`，**仅在用户显式设置输出上限时生效**，保持「默认不发输出上限」不变量）、`systemRole`（`system`|`developer`）、`requiresReasoningContentOnAssistantMessages`、`requiresToolResultName`、`requiresAssistantAfterToolResult`、`requiresNonNullAssistantContent`、`requiresThinkingAsText`、`supportsStrictTools`、`thinkingFormat`。不追求一次覆盖 DSH 30+ 项。
- **降级阶梯调整**：`hasThinking` 改为「本次请求实际带了任一思考参数」；阶梯仍保留 tools/thinking/tool_choice 三条；`classifyProviderError` 改读 `code/param`。

### 3.4 协议适配器抽取

```
src/js/main/llm/adapters/
  registry.js           protocol → adapter；默认 openai-completions
  openaiCompletions.js  URL 构造、headers、body（含 compat/思考参数）、SSE/JSON 解析、
                        tool_calls 归一化、usage 映射、错误分类
  openaiResponses.js    （M3 可选） /responses、input 结构、max_output_tokens、reasoning.effort
  anthropicMessages.js  （M3 可选）/v1/messages、x-api-key、system 顶层、content 块、SSE 事件
```

- **v2.3 M1 必须**：抽 `openai-completions`，产出与现有行为逐字节等价（除新增 compat/推理字段）；`modelTransport.js` 只留通用传输/超时/abort/合帧原语；现有流式回归测试（`stream*.test.js`、`agent-compat.test.js`、`agent-v2*`）有明确落点。
- **M3 可选**：Responses / Anthropic 原生适配按需，各自独立单测与回环夹具；**不要用 `messageFormatConverter` 冒充原生协议支持**（标注 legacy 或改造为附件预处理）。
- **协议字段**：`provider.protocol` 白名单扩为 `openai-completions`（默认）、`openai-responses`、`anthropic-messages`；切换协议时提示模型目录/兼容开关需重配。

### 3.5 协议感知模型发现

- `llm/discovery.js`：按 `provider.protocol` 生成 URL 与鉴权（OpenAI 兼容 `GET {baseURL}/models` + Bearer；Anthropic `x-api-key` + `anthropic-version` + `GET {root}/v1/models?limit=1000`；Gemini 后置）；响应体上限 4 MiB（先查 `content-length` 再累计读取）；归一化 `{id,name,contextWindow,maxOutputTokens}`；候选不落盘；缺凭据返回 `{ok:true, models:[], code:'MISSING_CREDENTIAL'}`，凭据格式错返回错误；草稿 key 仅本次请求可用。
- `test-provider-connection` 返回结构化 `{ok, code?, status?, requestId?, latencyMs, model, usage?}`。
- 缓存可选（内存 `{endpointHash+keyHash+protocol}` → 结果，TTL 10 分钟，不持久化 key）。

### 3.6 凭据边界

- **`apiKeyEnv` 已取消**：v2.1.1 的 `providerSchema.js` 拒绝任何非空 `apiKeyEnv`（`api_key_env_forbidden`），无 env 回退；v2.3 维持该边界，**不重新引入**。
- 模型密钥：`store.js` 的 `protectApiKey`（safeStorage 加密，`safe:v1:` 前缀）与 `resolveStoredProvider(providerId)`；主进程按 `providerId` 解析，渲染层只拿 `hasKey`/`__MASKED__`；导出默认不含密钥（`export-providers-to-file`）。
- 草稿 key：`test-provider-connection`/`fetch-provider-models` 仅用本次表单草稿 key（不落盘）或已保存 key（主进程按 providerId 取，要求 endpoint 同源/完全匹配）。
- 日志/错误脱敏：`providerSchema.redactSecrets` 覆盖明文、URL、URLSearchParams、JSON 转义形式。

---

## 4. MCP v2.2

### 4.1 schema v2 字段

```jsonc
{
  "id": "mcp-xxxx",
  "name": "GitHub",
  "serverName": "github",                 // [A-Za-z0-9_-]{1,32}，唯一，工具命名空间
  "enabled": true,
  "transport": "stdio",                   // "stdio" | "streamable-http"
  "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"],
  "cwd": "",
  "env": { "GITHUB_TOKEN": "${credential:GITHUB_TOKEN}" },   // 引用，不存明文
  "timeoutMs": 60000, "startupTimeoutMs": 30000, "closeTimeoutMs": 5000,
  "toolLoading": "eager",                 // v2.3 仅接受 eager
  "url": "https://mcp.example.com/mcp",   // streamable-http
  "headers": { "Authorization": "Bearer ${credential:MCP_EXAMPLE_TOKEN}" }
}
```

- `mcp/schema.js` 的 `MCP_TRANSPORTS` 扩为 `['stdio','streamable-http']`；公开字段白名单同步扩（`publicMcpServerList` 返回 `env`/`headers` 的**引用名**与 `hasValue`，不返回明文）。
- **旧数据只读兼容**：`{id,name,command,args:"-y, pkg"}` 读取时按逗号拆为数组（仅旧数据）、`serverName` 由 `name`/`id` 生成合法 slug 去重、`transport:'stdio'`、`enabled:true`；写回新 schema 只在用户编辑/保存时发生，不批量重写旧数据。

### 4.2 Streamable HTTP transport

- `mcp/transport.js` + `mcpClient.js`：用已安装 SDK 1.30 的 `StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })`；仅允许 `http:`/`https:`，拒绝 URL 内嵌用户名密码；不自动跟随跨源重定向（若 SDK 默认跟随，需限制不向重定向目标转发 Authorization——记录为待验证项）；旧式 SSE 不支持（后置）。
- `probe-mcp-server` 对远程 URL 同样适用（连接→`listTools`→关闭，不注册工具、不写配置）。
- 超时：每服务器 `timeoutMs`（默认 60s、上限 300s）、`startupTimeoutMs`（30s）、`closeTimeoutMs`（5s）；连接/列表/调用/关闭全受预算约束；取消时 `callTool` 传 signal + 竞速，关闭加超时与兜底终止（避免孤儿进程）。

### 4.3 凭据存储

- `mcp/credentials.js` + store 的 `mcpCredentials`（safeStorage 加密，主进程独占）：`{ "GITHUB_TOKEN": "safe:v1:..." }`；渲染层保存时只提交新输入密钥（写操作），保存后**永不回传明文**；列表只返回引用名与 `hasValue`/掩码。
- `expandTemplates`：连接时解析 `env`/`headers`/`args` 中的 `${credential:NAME}`；缺失 → 服务器状态 `waiting-credentials`（不崩溃，其余服务器继续），保存后下次连接生效。
- stdio 环境：沿用 SDK `getDefaultEnvironment()` 安全白名单 + 显式解析后的 `env`；不要 `...process.env`。
- 脱敏：错误、notice、run 记录、工具结果中的已解析密钥值（含 URL 编码形式）替换为 `[redacted]`；`get-settings`/MCP 列表永不返回密钥。

### 4.4 跨 run 连接复用 / 重连 / 工具刷新（P1，可与 M2 分阶段）

- `mcp/manager.js` 增加连接管理器：懒连接（服务器首次被对话选中时连接）、空闲回收（5–10 分钟无调用关闭）、配置变更/删除/禁用时重建或卸载。
- 重连退避（500ms→30s，最多 10 次，稳定后重置）；重连期间保留最后工具列表、调用失败；预算耗尽注销工具直到手动重启/重启应用。
- 工具列表变更通知 `notifications/tools/list_changed` → 重新 `listTools`，原子替换注册，失败保留旧代。
- **降级路径**：若评估成本高，可维持 run 级会话，只加 probe 与按服务器失败隔离（M2 已做）。

### 4.5 错误码与兼容

- `mcp/errors.js`：`MCP_TOOL_ERROR`（`isError`）、`MCP_TIMEOUT`、`MCP_CONNECTION_CLOSED`、`MCP_SERVER_UNAVAILABLE`、`MCP_INVALID_RESULT`、`MCP_REQUEST_FAILED`、`MCP_CREDENTIALS_UNAVAILABLE`、`MCP_TOOL_REGISTRATION_FAILED`、`ABORTED`。
- 单服务器失败隔离：`agent-notice{code:'mcp_server_unavailable', serverName, errorCode}`，其余服务器工具继续可用。
- run JSONL `tool-result` 保留 `error.code` 与截断后的 `providerMessage`；`probe` 返回状态 `未测试/可用/不可用/已禁用` + 最近错误（脱敏）+ 工具数。
- 与现有 `mcpClient.js` 兼容：命名空间 `mcp__<serverName>__<rawName>` 不变、跨服务器同名工具保留（v2.1.1 已修）、`permission:'ask'`、`risk:'mcp'`、`full-auto` 不覆盖 MCP、`readonly` 拒绝、2MB 文本上限、`displayArgs` 4000 字符上限全部保持。

---

## 5. 完整沙箱执行器（M4，按评估推进）

### 5.1 `confine(argv, policy)` seam（`agent/sandbox.js`）

```text
SandboxPolicy = { mode:'read-only'|'workspace-write'|'danger-full-access',
                  workspaceRoot, extraWritableRoots?: [], tempRoot?, network:'inherit' }
ConfineResult = { argv: string[],
                  enforcement:'full'|'partial'|'none',
                  backend:'windows-acl'|'appcontainer'|'none',
                  denialSignatures: [{ code:'EPERM'|'EACCES'|'EROFS', pattern }],
                  runnerFailureRules: [{ pattern, code:'runner_error' }],
                  unenforced?: ['network'|'read'] }
```

- `resolveSandboxPolicy({mode, workspaceRoot, extraWritableRoots?})`；`confine(argv, policy, {signal})`；每次调用独立解析（支持并发不同档）。
- `danger-full-access` 走同一 `confine` 但直接返回原 argv + `enforcement:'none'`（调用点只有一条路径，避免「忘了调沙箱」）。
- **fail-closed**：后端不可用/初始化失败 → 抛 `SANDBOX_UNAVAILABLE`（或 `SANDBOX_PREPARATION_FAILED`/`SANDBOX_INVALID_*`），`shell.executeCommand` **不得 spawn**；绝不允许「检测不到沙箱就当无沙箱跑」。

### 5.2 Windows 后端（WRITE_RESTRICTED 受限令牌 + Low IL + ACL）

- helper（仓库内编译，不引第三方 npm）：复制令牌为 `WRITE_RESTRICTED` + 双能力 SID（工作区 SID 常驻、临时目录 SID 可撤销）+ 降 Low IL → 写三样授权（能力 SID 允许 ACE、world 拒绝 `FILE_DELETE_CHILD`、目录打 Low 标签）→ 保留登录 SID/`Everyone` 保活 → `CreateProcessAsUser` 启动 `cmd.exe`；Job Object `KILL_ON_JOB_CLOSE` 补杀树；stdin/stdout/stderr 管道；`GetExitCodeProcess` 透传退出码。
- **固定上报 `enforcement:'partial'` + `unenforced:['network','read']`**：Windows 后端读取不受限、网络不受限；硬链接可绕过目录级判断；任何文档/UI 不得说成 `full`。
- 已知坑（sandbox-research §5.2）：保活 SID 不能去掉（否则 `0xC0000142`/`0xE0434352`）；`CREATE_NO_WINDOW` 不可用（只能 `windowsHide:true`）；Low 标签与 ACE 可能残留（工作区 SID 常驻 + 临时 SID 撤销 + 一键清理）。
- 与 `shell.js` 集成：`executeCommand` 在 spawn 前调 `confine()`；helper 以 `--policy-json -- <command>` 接收，`cmd /d /s /c` 的 exact command string 原样透传（`--command-base64` 或 `CommandLineToArgvW` 明确格式）；沿用 `createOutputCollector` 256KB 头尾截断与现有超时/取消语义。
- 错误区分：`sandbox_denied`（后端拒绝方言 `EPERM`/`EACCES`/`EROFS`，回填模型、计失败计数）vs `runner_error`（`windows-acl-run: <detail>` + 退出码 127，走 stream-error/run-end）。

### 5.3 权限预设（sandbox × approval 双旋钮）

- `permissionState.js` 在现有 `mode` 上投影 `{ sandboxMode, approvalPolicy }`，由 `preset` 打包（**不改 `MODES` 三个值**，保持 v2.1.1 兼容）：

| preset | sandboxMode | approvalPolicy | 说明 |
|---|---|---|---|
| `readonly` | `read-only` | `never`（写/命令直接拒绝） | 现有白名单强校验保持 |
| `standard` | `workspace-write` | `on-request` | 写/命令/MCP 仍逐次 ask |
| `full-auto` | `workspace-write` | `never` | 仅自动放行内置三工具；MCP 仍 ask；绑定工作区 |
| `danger-full-access` | `danger-full-access` | `never` | 需显式二次确认；**不调用沙箱**；UI 标「无沙箱」 |

- 审批卡/确认弹窗/run header/summary 显示 `sandboxMode`+`enforcement`+`unenforced`；`context.js` 增加 `sandbox_denied` 指引；旧记录无字段按 `none` 读（不回填为 true/full）。

### 5.4 阶段与验收（S0–S5）

| 阶段 | 内容 | 估时 |
|---|---|---:|
| S0 契约冻结 | `sandbox.js` 接口 + 纯函数单测（策略表/拒绝签名/无后端抛 `SANDBOX_UNAVAILABLE`） | 0.5–1 |
| S1 Windows 执行器 PoC | helper：令牌/Low IL/ACL/Job Object/管道/退出码；workspace-write 内写成功、外写被拒；read-only 全禁写 | 3–5 |
| S2 权限预设与 UI 接线 | `permissionState` 双旋钮 + 预设映射；审批卡/确认弹窗/run 记录显示 enforcement | 1–2 |
| S3 错误模型与观测 | `sandbox_denied` vs `runner_error`；拒绝回填、runner 故障走 stream-error；run JSONL/UI 状态条 | 0.5–1 |
| S4 边界验证与收尾 | 读/网络/硬链接边界如实上报；Low 标签/ACE 清理与健康检查 | 1–2 |
| S5 POSIX 参照（可选） | bwrap/Landlock/Seatbelt 接口对照，不随 Windows 发行 | 0.5–1 |
| **合计** | | **6.5–12 人日** |

---

## 6. 通用 ACP + DSH 后端（M5，可并行）

### 6.1 外部后端抽象

- `agent/external/backendRegistry.js` 的 `BACKENDS` 表加 `dsh-acp` 条目：

```js
'dsh-acp': {
  id: 'dsh-acp', name: 'DSH (ACP)', protocol: 'acp', transport: 'stdio-jsonrpc',
  minVersion: '0.3.0-rc.2', args: ['--profile', 'acp'],
  level: 'l1',                       // 无 token delta；工具卡/审批按 L2 能力部分映射
  capabilities: { structuredEvents: true, approvalBridge: true, reasoningStream: false,
                  threadResume: true, tools: true, tokenDelta: false },
  permissionModes: ['readonly']      // 与 codex-cli 一致，standard 验证后再开
}
```

- 抽适配器接口：`agent/external/acpClient.js`（JSON-RPC 请求/通知/服务端请求、`initialize`/`authenticate`/`session/new`/`session/prompt`/`session/cancel`/`session/close`）与 `acpAdapter.js`（ACP `session/update` → 现有 `agent-*`/`stream-*` 事件与 run JSONL）；`run.js` 按 `backend.protocol` 分派到 `codexAppServer` 或 `acpAdapter`。复用 `createAgentEmitter`、`RunStore`、`ApprovalBroker`、`workspaces.resolveWorkspace`、`permissionState`。

### 6.2 DSH ACP 接入方式（本机 dsh 0.3.0-rc.2）

- 启动：主进程探测 `dsh` 可执行文件（设置页原生选择器选路径；Windows 上 `dsh.cmd` 需 `cmd.exe /d /s /c` 且**不能清空 `ELECTRON_RUN_AS_NODE`**——DSH 启动器依赖该变量，这是与 Codex 最小环境白名单的差异点，必须在探测/启动时单独保留）。
- 协议：`initialize` → `authenticate`（立即成功）→ `session/new`（绝对工作区 + stdio/HTTP MCP 服务器；返回 `sessionId` 与 `configOptions`）→ `session/prompt`（文本/资源链接/图片）→ 等待 `session/update` 与 `turn/completed`；取消 `session/cancel` / `$/cancel_request`；关闭 `session/close`（停稳式取消、drain、flush）。
- **能力差异如实映射**：
  - 无 token delta：只有 `agent_message_chunk`（已提交消息按块）与 `agent_thought_chunk` → 映射为 `stream-chunk`，但 `agent-run-start.external.tokenDelta:false`，UI 不显示「打字机」预期；
  - 工具：`tool_call`（`toolCallId`/`title`/`kind:'other'`/`rawInput`/`status:'in_progress'`）与 `tool_call_update`（`status:'completed'|'failed'` + 文本 content）→ `agent-tool-call`/`agent-tool-result`，`tool:'acp:tool'`、`source:'external'`；无结构化 diff/exitCode；
  - 审批：`session/request_permission` 参数只有 `sessionId` + `toolCall:{toolCallId}` + `options:[{optionId:'allow-once'},{optionId:'reject-once'}]` → 用先前的 `tool_call` 更新补齐标题/参数；回 `{outcome:'selected', optionId:'allow-once'|'reject-once'}`；**只映射允许一次/拒绝**，不回传任何会话级授权；
  - 无 plan/todo（ACP 不暴露 DSH 的 plan/todo）→ 不显示计划面板；
  - `session/resume` 要求 cwd 与持久 header 一致（与 Codex `thread/resume` 同类校验）。
- **权限**：`permissionModes:['readonly']` 起步；DSH 的 `DSH_PERMISSION_MODE` 由子进程 env 传递（默认 `workspace-write` 时其 approval 为 `ask`），需在真实 DSH 上验证后再考虑 `standard`，未验证前只读。
- **UI**：设置页外部引擎列表显示 `Codex CLI` 与 `DSH (ACP)` 两项；未安装 DSH 时该项禁用并给原因；对话级切换与 v2.2 相同。

---

## 7. 数据兼容与回滚

| 新增/变更（只增不改） | 位置 | 旧版本行为 |
|---|---|---|
| provider 模型条目新字段（`contextWindow`/`maxOutputTokens`/`inputModalities`/`reasoningEfforts`/`compat`/`capabilities`） | `settings.providers[].allModels` | 旧字段归一化读取；缺字段走默认；不批量重写 |
| `provider.protocol` 新值 `openai-responses`/`anthropic-messages` | `settings.providers[]` | 旧版只认 `openai-completions`；未知值回落默认并提示 |
| `chat.reasoningEffort` | `chats[i]` | 旧版忽略未知字段 |
| `retry` 记录类型 | run JSONL | 旧 `RECORD_TYPES` 读时忽略；`appendRecord` 闭集需同步加（否则静默丢弃） |
| MCP schema v2 字段（`transport`/`url`/`headers`/`env`/`timeoutMs`/`startupTimeoutMs`/`closeTimeoutMs`/`toolLoading`） | `settings.mcpServers` | 旧版忽略未知字段；旧 `args` 逗号串只读兼容 |
| `mcpCredentials`（safeStorage 加密） | store 主进程独占 key | 旧版忽略；凭据重新录入 |
| run header `sandboxMode/enforcement` 真实值（v2.2 恒 `none`） | run JSONL | 旧记录按 `none` 读；不回填为 `true`/`full` |
| `dsh-acp` 后端条目 | `external/backendRegistry.js` | 旧版忽略未知 backend；对话 `backend` 缺省 `builtin` |

- **schemaVersion:2 不变**；无迁移脚本；旧数据不重写；导出/导入仍接受旧格式（`sanitizeImportedChat` 放行新字段白名单值）。
- **回滚**：按里程碑单独回退（先回 MCP 后回模型层）；数据不删。模型接入回退到 v2.2 时，新 provider 字段被忽略、旧请求路径仍可用；MCP schema v2 配置在旧版读取时 `transport` 未知 → 按 `stdio` 尝试（若 `command` 为空则禁用并提示）。
- **风险点**：`provider.allModels` 是 JSON 字符串，旧条目字段名不统一——读取归一化、写回新 schema 时保留旧字段直到确认无回滚需求。

---

## 8. 安全约束（逐条可测）

1. **不信任渲染层**：provider/MCP 字段白名单校验（`ipc.js:save-settings` 继续忽略 `mcpServers`）；MCP 新增/修改/启用本地命令与远程 URL 必须主进程原生确认并展示完整 command/args/URL/引用名；`save-settings` 不可写 `externalEngines`、`mcpCredentials`、`mcpServers`。
2. **凭据不入渲染层**：模型密钥继续 `protectApiKey`/safeStorage（`apiKeyEnv` 已取消，不重新引入）；MCP 密钥只写不读、safeStorage 加密、列表只返回 `hasValue`/掩码；`get-settings`/`export-providers-to-file` 永不返回明文；错误/日志/结果脱敏 `[redacted]`。
3. **审批不可绕过**：MCP 工具恒 `permission:'ask'`、`full-auto` 不覆盖 MCP、`readonly` 拒绝；外部引擎审批只 `allow_once`/`deny`；沙箱不改变审批语义。
4. **沙箱 fail-closed**：无可用后端抛 `SANDBOX_UNAVAILABLE`、不 spawn；`danger-full-access` 必须显式确认且不调用沙箱；`enforcement`/`unenforced` 如实上报，不把 `partial` 说成 `full`；Windows 后端固定 `partial`。
5. **工作区边界**：`resolveInside`/`revalidateInside` 工作区校验不变；沙箱只限制写，不声称限制读/网络；命令 cwd 仍由 `prepareCommand` 校验。
6. **协议边界**：模型发现响应 ≤4 MiB；MCP URL 仅 `http:`/`https:`、拒绝内嵌凭据、重定向不转发 Authorization（待验证）；外部引擎最小环境变量、不继承 chat-in-one API Key（DSH 例外：保留 `ELECTRON_RUN_AS_NODE`）。
7. **重试有界**：仅无可见输出前、默认 ≤2 次、可取消、记录审计；不把重试与降级阶梯叠加成 3×N 请求爆炸（单步总尝试 ≤5）。
8. **日志脱敏**：不打印 API Key、Authorization、完整请求头；错误 body 截断并脱敏。

---

## 9. 测试策略与夹具

### 9.1 分层

| 层 | 文件（建议） | 内容 |
|---|---|---|
| 模型层单测 | `test/unit/llm-adapters.test.js`、`llm-errors.test.js`、`llm-retry.test.js`、`llm-capabilities.test.js`、`llm-discovery.test.js` | 适配器请求体逐字段断言（默认不发 thinking/输出上限/stream 不变量）；错误码分类（HTTP/SSE/空响应/上下文溢出）；重试次数/退避/Retry-After/AbortSignal/总尝试预算；元数据解析与欠声明默认；发现 URL/鉴权/4 MiB/凭据门控 |
| MCP 单测 | `test/unit/mcp-v2-schema.test.js`、`mcp-credentials.test.js`、`mcp-http.test.js`、`mcp-errors.test.js` | schema v2 字段校验、旧 args 逗号串只读兼容、`${credential:}` 解析与缺失状态、脱敏、HTTP transport 回环夹具（SDK server 模块，127.0.0.1 随机端口）、错误码与单服务器隔离 |
| 沙箱单测 | `test/unit/agent-sandbox.test.js` | 策略表、`confine` 无后端抛 `SANDBOX_UNAVAILABLE`（mock spawn 未调用）、拒绝签名 vs runner 失败、`enforcement`/`unenforced` 上报、旧记录按 `none` 读 |
| ACP 单测 | `test/unit/agent-external-acp.test.js` | `acpClient` 请求/通知/服务端请求；`session/update` → 事件/run 记录；`request_permission` 只用 `allow-once/reject-once`；`session/resume` cwd 校验 |
| Electron E2E | `test/electron/agent-external.cjs`（扩展现有）、`test/electron/agent-loop.cjs`（模型/MCP 场景）、`test/electron/renderer-smoke.cjs`（设置页新字段） | 外部后端 DSH 夹具（假 ACP 子进程）；MCP HTTP 夹具；模型元数据/重试/推理等级 UI；沙箱仅在带 mock helper 的本机跑，CI 用 mock helper（不得为过测试把 enforcement 降为 `none`） |
| 回归 | `npm test`、`npm run test:electron`、`npm run test:agent`、`npm run test:stress`、`npm run test:agent-only`、`npm run test:external` | 全绿；既有断言不静默放宽；`docs/test-change-log-v2.3.md` 登记改动 |

### 9.2 关键夹具

- **模型回环夹具**：现有 loopback HTTP server（`test/electron/agent-loop.cjs`）扩为可返回 SSE 分片、带内错误、`Retry-After`、空响应、工具参数分片；按协议切换响应格式（OpenAI Completions / Anthropic SSE）。
- **MCP 夹具**：`test/fixtures/mcp-http-server.cjs`（用 SDK server 模块起 Streamable HTTP，127.0.0.1 随机端口，返回工具列表/调用/错误/`list_changed` 通知）；stdio 夹具沿用现有 Node 脚本。
- **DSH ACP 夹具**：`test/fixtures/fake-acp-agent.cjs`（读 stdin JSON-RPC，回 `initialize`/`session/new`/`session/prompt`/`session/update`/`session/request_permission`/`session/close`，按场景脚本）。
- **沙箱夹具**：`test/fixtures/fake-sandbox-helper.cjs`（mock helper，按 `--policy-json` 返回拒绝/成功/`windows-acl-run:` 故障）；真实 helper 仅本机冒烟。

---

## 10. 里程碑、工作量与风险

### 10.1 工作量

| 里程碑 | 内容 | 估时（人日） |
|---|---|---:|
| **M1 模型接入基础** | `llm/` 抽取（适配器 + errors + retry + capabilities + 元数据 UI + 既有回归迁移） | 9–13 |
| **M2 MCP v2.2 核心** | schema v2 + Streamable HTTP + 凭据 + 错误码 + 设置 UI + 探活 | 7.5–12 |
| **M3 模型接入进阶** | 推理等级/off/compat + 协议发现（5–7）；可选 Responses/Anthropic 另加 7–9 | 5–7（含协议 12–16） |
| **M4 沙箱执行器** | S0–S4（+ 可选 S5） | 6.5–12 |
| **M5 通用 ACP + DSH** | acpClient + acpAdapter + backendRegistry 扩展 + 夹具 | 4–6 |
| **合计** | | **33–55**（不含可选 P1 连接复用 3.5–7、原生协议 7–9） |

> 与路线图 §4 的 22–37 人日相比，本表含 M4 沙箱（6.5–12）与 M3 可选协议（7–9）；**若只做「核心必做」**（M1 + M2 + M5 + M3 的推理/compat，不含原生协议与沙箱）约 **20–34 人日**，与路线图口径一致。

### 10.2 依赖与顺序

1. **M1 先行**（错误模型是 M4 与 M3 的共同依赖）；M2 可与 M1 并行（不同文件集）。
2. **M3 在 M1 之后**（依赖适配器与 `capabilities`）。
3. **M4 在 M1 之后**（依赖 `errors.js` 错误模型）；S0 契约可与 M1 同期冻结。
4. **M5 可与 M1–M3 并行**，但需先冻结 `backendRegistry` 接口（避免与 Codex 适配器改动冲突）。
5. 每里程碑结束按团队约定 commit + push，并跑全量回归；**v2.3 期间不动 `loop.js` 循环结构**（子 Agent 留 v2.4）。

### 10.3 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 请求体不变量被破坏 | 现有 `stream*.test.js`、`agent-compat.test.js`、`agent-v2*` 回归红 | M1 先做行为等价抽取；逐条登记 `test-change-log-v2.3.md`；默认不发 `thinking`/输出上限/`stream` 不变量保留 |
| 重试重复计费 | 成本不可控 | 仅无可见输出前、默认 ≤2 次、可取消、run 记录审计；总尝试 ≤5 |
| MCP 凭据泄漏 | 密钥进渲染层/日志/错误 | safeStorage 加密、只写不读、白名单返回、脱敏 `[redacted]`、错误 body 截断 |
| Streamable HTTP 重定向/SSRF | Authorization 外泄 | 仅 http/https、拒绝内嵌凭据、重定向不转发 Authorization（待验证 SDK 行为）、用户显式添加 |
| 沙箱「假隔离」 | 用户误以为读/网络受限 | 固定 `partial` + `unenforced:['network','read']`；文档/UI 如实；fail-closed；不把 `danger-full-access` 叫沙箱 |
| Windows helper 残留 | Low 标签/ACE 残留、孤儿进程 | Job Object `KILL_ON_JOB_CLOSE`；临时 SID 撤销 + 一键清理 + 健康检查 |
| DSH `.cmd` 启动失败 | 子进程起不来 | 保留 `ELECTRON_RUN_AS_NODE`；`cmd.exe /d /s /c` 启动；探测阶段 `--version` 先行 |
| 模型元数据字段不统一 | 解析/展示错乱 | 读取归一化、旧字段保留、缺字段默认、`capabilitiesSource` 标注 |
| 与 v2.2 共用 `ipc.js`/`loop.js`/`agentUi.js` 回归面大 | 改坏现有对话 | 按里程碑独立提交/回退；M1/M2 文件集尽量不重叠 |

### 10.4 明确不做（v2.3）

- 子 Agent / 多 Agent 委派（v2.4）；Skills 升级（v2.3 后段/另评）；`web_search` 工具（后置）；OS 级沙箱的读侧隔离/AppContainer（v2.4+）；远程 MCP OAuth 2.1 + PKCE（4–8 人日，单独评估）；MCP 官方连接器/市场；插件框架/Cordis；`pi-ai` 等重型 SDK；`apiKeyEnv` 重新引入；`toolLoading:on-demand`；Gemini 原生协议。

---

## 11. 待确认问题

1. **M3 原生协议**是否进 v2.3，还是只做「适配器接口预留 + OpenAI Completions」？（建议先预留接口，Responses/Anthropic 按用户需求再排）
2. **M4 沙箱**是否进 v2.3 发布，还是只做 S0 契约 + S1 PoC、执行器延后？（路线图写「可选/按评估」；建议 v2.3 只到 S0–S2，S3–S4 视 PoC 结果）
3. **DSH ACP 的权限档**：与 Codex 一样先只 `readonly`，还是等 `standard` 在真实 DSH 上验证后再开？
4. **MCP 跨 run 连接复用**（P1，3.5–7 人日）是否进 M2，还是维持 run 级会话？
5. **`danger-full-access` 预设**是否 v2.3 引入（需要新的二次确认文案与 UI），还是 v2.4 与子 Agent 一起？
