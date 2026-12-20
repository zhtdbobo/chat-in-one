# chat-in-one v2.3 M3 实现记录（模型接入进阶：推理等级 / compat / 协议感知发现 / AC-4 诊断卡片 / AC-3 元数据测试）

- 日期：2026-12-20
- 基线：HEAD `a35a2b7`（v2.3.0 已发布；M1/M2/M4/M5 已提交）
- 范围：架构 §2.2 M3 行 + §3.3（推理等级与 compat）+ §3.5（协议感知发现）+ §3.2（错误诊断展示）；PRD AC-3 / AC-4 / AC-7 / AC-8 / AC-12
- 约束：未改 `package.json` version（仍 2.3.0），未 git commit；测试前清 `ELECTRON_RUN_AS_NODE`。

## 1. 新增模块

| 文件 | 内容 |
|---|---|
| `src/js/main/llm/reasoning.js` | 纯函数模块：`resolveReasoningConfig({modelInfo, compat, reasoningEffort, enableThinking})` → `{ok, effort, fields, hasThinking, availableEfforts}` 或 `{ok:false, code:'UNSUPPORTED_REASONING_EFFORT'}`；`applyCompatToMessages(messages, compat)`（不修改输入）：`systemRole:'developer'`、`requiresNonNullAssistantContent`、`requiresThinkingAsText`、`requiresToolResultName`（从 tool_calls 配对取工具名）、`requiresAssistantAfterToolResult`（缺失时插入空 assistant）；`applyCompatToTools(tools, compat)`：`supportsStrictTools` 加 `strict:true`；`normalizeCompat`/`normalizeEfforts` 复用 `capabilities.js` 白名单。 |
| `src/js/main/llm/discovery.js` | `buildModelListUrls(endpoint, protocol)`（`GET {baseURL}/models`，v1 与裸域两个候选，去重）；`buildModelListHeaders(apiKey)`（Bearer）；`readBoundedBody(response, maxBytes)`（先查 `content-length` 再累计读取，上限 4 MiB，超限 `DISCOVERY_FAILED`）；`normalizeDiscoveredModel`（`{id,name,contextWindow?,maxOutputTokens?}` + 保留原始字段）；`extractDiscoveredModels`（`data` / `models` / 裸数组三种形态，合并 provider 级 `default_parameters`/`supported_parameters` 等）；`discoverProviderModels({endpoint, apiKey, protocol, fetchImpl, timeoutMs})`：缺凭据 `{ok:true, models:[], code:'MISSING_CREDENTIAL'}` 且不发请求；错误归类（`AUTH`/`TIMEOUT`/`TRANSPORT`/`DISCOVERY_FAILED`，`requestId` 取自 `x-request-id`，错误文本经 `redactSecrets` 脱敏截断 500）；`testProviderConnection({...})`：结构化 `{ok, code?, status?, requestId?, latencyMs, model, usage?, sample?, url?, error?}`。 |
| `test/unit/llm-reasoning-compat.test.js` | 推理/ compat 单测：等级→`reasoning_effort` + deepseek `thinking` 开关、`off` 语义、未声明等级拒绝、默认等级、`enableThinking` 兼容、kimi 硬编码移除断言、6 个 compat 开关对消息/工具的应用、白名单丢弃未知键、适配器 `buildRequestBody`（`maxTokensField` 仅在显式上限时生效、`suppressReasoning` 降级档）、provider 级 compat 合并、模型级 `shouldEchoReasoning`。 |
| `test/unit/llm-discovery.test.js` | 发现模块单测：URL/鉴权、缺凭据、归一化与三种响应形态、4 MiB（`content-length` 与流式累计两条路径）、HTTP 错误分类与脱敏、超时、连接测试成功/失败/缺参。 |
| `test/unit/llm-reasoning-loop.test.js` | loop 集成：声明等级发送、`off` 发送 disabled、非法等级**网络 I/O 前**返回 `UNSUPPORTED_REASONING_EFFORT`（无 fetch、无 run 文件、stream-error 带诊断）、默认等级与 `enableThinking:false`、thinking 冲突降级去掉全部推理字段、模型级 `requiresReasoningContentOnAssistantMessages` 回传 reasoning_content、`compat.systemRole:'developer'`。 |
| `test/unit/agent-v2.3-m3-renderer.test.js` | 渲染层：`buildDiagnosticsText` 只保留白名单字段并脱敏、`renderErrorCardHtml`/`createErrorCard` 中文摘要 + code + requestId + 复制按钮 + 转义、`LLM_ERROR_COPY` 覆盖 `ERROR_CODES` 全部码、`requests.js`/`chat.js`/`events.js` 接线、推理等级选择器与 `modelParameters` 按模型保存/恢复。 |

## 2. 修改的模块

| 文件 | 改动 |
|---|---|
| `src/js/modelParameters.js` | 移除 `buildSamplingRequestConfig` 的 `kimi-k2.6 → thinking:{type:'enabled'}` 硬编码；新增 `getConversationReasoningEffort(chat)`；`rememberConversationModelOverrides`/`changeConversationModel` 按模型保存与恢复 `reasoningEffort`（与 `temperature`/`top_p` 同机制）。 |
| `src/js/main/llm/capabilities.js` | `resolveModelInfo` 合并 provider 级 `compat`（模型级字段优先，仍走白名单）。 |
| `src/js/main/llm/adapters/openaiCompletions.js` | `buildRequestBody` 接收 `modelInfo/reasoningEffort/suppressReasoning/compat`：消息与工具经 compat 处理；推理字段由 `resolveReasoningConfig` 生成；`maxTokensField` 只在显式 `max_tokens > 0` 时覆盖输出字段；默认无 metadata 时请求体与 v2.2 逐字段等价。 |
| `src/js/main/agent/providerCompat.js` | `shouldEchoReasoning(modelName, modelInfo)` 优先读模型级 `compat.requiresReasoningContentOnAssistantMessages`（默认关）；旧的 `ECHO_REASONING_MODELS` 保留为兼容导出（模型未声明 compat 时的回退）。 |
| `src/js/main/agent/loop.js` | ① 请求前校验 `data.reasoningEffort` 是否在模型声明的 `reasoningEfforts` 中，非法则在网络 I/O 前发 `stream-error`（`code:'UNSUPPORTED_REASONING_EFFORT'`、`diagnostics`、无 run 文件）；② `modelEchoReasoning = shouldEchoReasoning(modelName, resolvedModelInfo)` 用于续轮/历史 transcript 与 `assistantToolCallsMessage`；③ `buildRequestBody` 传 `modelInfo/reasoningEffort/suppressReasoning/compat`；④ 降级阶梯 `hasThinking` 改为「请求实际带了 `thinking` 或 `reasoning_effort`」；`dropThinking` 档传 `suppressReasoning:true`。 |
| `src/js/main/ipc.js` | `test-provider-connection` 与 `fetch-provider-models` 转调 `llm/discovery.js`（协议取自 store 的 provider，默认 `openai-completions`）；缺凭据时 `fetch-provider-models` 返回 `{ok:true, models:[], code:'MISSING_CREDENTIAL'}`；`test-provider-connection` 保留 `error` 兼容字段并带 `code/status/requestId/latencyMs`。 |
| `src/js/settings.js` | 模型元数据编辑新增「兼容性（高级）」折叠区：`maxTokensField`/`systemRole`/`thinkingFormat` 下拉与 6 个布尔开关（白名单内）；获取模型列表遇 `MISSING_CREDENTIAL` 提示先填 API Key；测试连接失败行显示 `code` + `requestId` 并加「复制诊断信息」按钮。 |
| `src/js/events.js` | 会话设置：`getConversationReasoningInfo`/`syncConversationReasoningSelect` 按模型元数据生成「推理等级」下拉（未声明等级则隐藏）；`thinking-setting` 显示条件改为「声明了 reasoningEfforts 或 `thinkingFormat==='deepseek'`」（不再按 `kimi-k2.6` 名称）；保存时写 `chat.reasoningEffort`；`resetModelSettings` 清空下拉；点击 `.agent-error-copy` 复制卡片 `data-diagnostics`。 |
| `index.html` | 会话设置新增 `#reasoning-effort-setting` + `#conversation-reasoning-effort`。 |
| `src/js/chat.js` / `src/js/agent.js` | 请求体带 `reasoningEffort`（`getConversationReasoningEffort(chat)`）。 |
| `src/js/requests.js` | `finishChatRequest` 把 `data.code` 存为 `errorCode`、`data.diagnostics` 存为 `diagnostics`。 |
| `src/js/chat.js` | 错误渲染改为 `AgentUi.renderErrorCardHtml(...)`（中文摘要 + code + requestId + 复制诊断信息），无 AgentUi 时保留旧 `❌` 行。 |
| `src/js/agentUi.js` | 新增 `LLM_ERROR_COPY`（覆盖 `llm/errors.js` 全部错误码）、`buildDiagnosticsText`（白名单字段 + 对 `Bearer ...`/`sk-...`/`api_key=...` 二次脱敏）、`createErrorCard`、`renderErrorCardHtml`（全部转义，诊断 JSON 放 `data-diagnostics`）。 |
| `src/assets/css/chat.css` / `settings.css` | 错误卡片样式（`.agent-error-card` 等）、推理等级下拉、兼容性折叠区样式。 |
| `test/electron/renderer-smoke.cjs` | 新增 AC-3（编辑元数据保存上下文窗口/最大输出/输入模态/推理等级/默认等级/compat 并持久化到 `save-settings`）、AC-7（推理等级选择器按元数据显示/保存/恢复）、AC-4（错误卡片中文摘要 + code + requestId + 复制诊断信息 + 白名单诊断文本）真实渲染器断言；`kimi-k2.6` 测试模型补 `reasoningEfforts` 与 `compat.thinkingFormat`。 |
| `test/unit/stream.test.js` / `agent-compat.test.js` / `agent-loop.test.js` / `agent-m4-acceptance.test.js` | 更新因移除 kimi 硬编码而失效的断言：`buildSamplingRequestConfig('kimi-k2.6')` 不再带 `thinking`；`buildRequestBody` 需显式 `modelInfo.compat.thinkingFormat` 才发 `thinking`；loop 与 m4 降级测试在 store 中为模型声明 `compat:{thinkingFormat:'deepseek'}`。 |
| `test/unit/agent-v2.3-acceptance.test.js` | 原「未实现 M3」静态门禁（断言无 `discovery`、loop 无 `reasoning_effort`）更新为「M3 已实现」门禁（discovery/reasoning 模块存在、loop 前置校验、适配器应用 compat、`modelParameters.js` 无 `kimi-k2.6`）。 |

## 3. AC 对照

- **AC-7 推理等级**：模型声明 `reasoningEfforts` 时按所选等级构造（`reasoning_effort:<value>`；`thinkingFormat:'deepseek'` 时非 off 发 `thinking:{type:'enabled'}`、off 发 `{type:'disabled'}`）；未声明等级被主进程在网络 I/O 前拒绝（`UNSUPPORTED_REASONING_EFFORT`，`stream-error` 带诊断）；`kimi-k2.6` 特例已从 `modelParameters.js`/适配器/渲染层移除；`chat.reasoningEffort` 按模型保存恢复，`enableThinking` 兼容（false 且模型声明 off → off；deepseek 网关无声明 → disabled；其他 → 不发送）。
- **AC-8 compat 开关**：`maxTokensField`（仅显式输出上限时生效，保持「默认不发输出上限」）、`systemRole`（system/developer）、`requiresReasoningContentOnAssistantMessages`（模型级替代 `ECHO_REASONING_MODELS` 硬编码）、`requiresToolResultName`、`requiresAssistantAfterToolResult`、`requiresNonNullAssistantContent`、`requiresThinkingAsText`、`supportsStrictTools`、`thinkingFormat`；白名单在 `capabilities.js`，provider 级与模型级合并（模型优先）；未配置时请求体与 v2.2 等价（`agent-compat.test.js` / `llm-adapters.test.js` 原断言保留）。
- **AC-12 协议感知发现**：`llm/discovery.js` 按协议构造 `GET {baseURL}/models` + Bearer，响应体 4 MiB 上限（`content-length` 与流式累计），归一化 `{id,name,contextWindow,maxOutputTokens}`（保留原始字段供目录使用），缺凭据 `{ok:true, models:[], code:'MISSING_CREDENTIAL'}`，候选不落盘、不写日志 key；`fetch-provider-models` / `test-provider-connection` 结构化返回（保留旧 `error` 字段兼容）。
- **AC-4 错误卡片**：`chat.js` 用 `AgentUi.renderErrorCardHtml` 渲染：中文摘要（`LLM_ERROR_COPY`）+ 错误码 + 请求 ID + HTTP 状态/尝试次数 + 「复制诊断信息」（`data-diagnostics` 仅白名单字段、主进程已脱敏 + 前端二次脱敏；`events.js` 委托复制）；`requests.js` 把 `errorCode`/`diagnostics` 写入助手消息。
- **AC-3 元数据测试**：`renderer-smoke.cjs` 在真实 Electron 渲染器中打开「编辑元数据」，填写上下文窗口/最大输出/输入模态/推理等级/默认等级/兼容性开关，断言写入 `tempProviders` 并经 `handleSettingsSave` 持久化到 `state.settings`。

## 4. 安全边界

- 密钥仍只存主进程（safeStorage）；`apiKeyEnv` 维持取消；发现/连接测试的 API Key 只从主进程凭据解析，渲染层传 `__MASKED__` 或草稿 key，错误文本经 `redactSecrets` 脱敏并截断（500）；`fetch-provider-models` 的 URL 不带 key；诊断 JSON 只含白名单字段（`code/status/requestId/providerId/modelName/endpointHost/attempts/retryable/param/providerRequestId/error`），不含 key/Authorization/完整 endpoint query，前端再做一次 `Bearer`/`sk-`/`api_key=` 形态脱敏。
- 未改变工作区边界、沙箱、审批、MCP 凭据、外部引擎等既有安全不变量。

## 5. 测试结果

- `npx jest --ci --runInBand`：**59 套件 / 827 项全部通过**（基线 54 套件 / 759 项；新增 5 个测试文件：`llm-reasoning-compat`、`llm-discovery`、`llm-reasoning-loop`、`agent-v2.3-m3-renderer`，以及既有文件新增用例）。
- `npm run test:electron`：通过（73 项检查，含 AC-3/AC-4/AC-7 新断言）。
- `npm run test:external`：13 项通过。
- `npm run test:agent`：main 48 项 + verify 3 项通过。
- `npm run test:agent-only`：27 项通过。

## 6. 遗留项 / 说明

- 未实现 `openai-responses` / `anthropic-messages` 适配器（架构 §3.4 标注为 M3 可选）；`PROVIDER_PROTOCOLS` 仍只有 `openai-completions`，发现模块的 URL/鉴权按协议分派已留扩展点。
- `test-provider-connection` 的请求仍走 chat-completions POST（ping），未改为协议感知的专用探活端点。
- `compat` 降级重试（`maxTokensField`/`systemRole` 配置错误的自动重试）按架构建议未纳入降级阶梯（配置错误优先由显式 compat 解决）。
- 发现结果缓存（架构 §3.5「缓存可选」）未做（每次点击都请求）。
- 未做真实服务商（DeepSeek 等）的推理等级/兼容开关联调，仅单测与本地回环/模拟响应验证；真实 Codex/DSH 外部引擎行为不受本次改动影响。
- `docs/agent-v2.3-acceptance-report.md` 的 AC-3/AC-4「部分通过」结论未改（独立验收方复核后更新）；本记录仅说明实现与测试已补齐。
