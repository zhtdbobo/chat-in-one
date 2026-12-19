# chat-in-one v2.3 M1 实现记录（模型接入层基础）

- 日期：2026-12-19
- 基线：HEAD `e92aa64`（v2.2.0 已发布；v2.3 架构文档 `docs/agent-v2.3-arch.md` 已提交）
- 范围：架构 §2.2 的 M1 行 —— 协议适配器抽取 + 主进程模型元数据 + 统一错误码与步骤级重试（不做 M3 推理/compat/发现，不做 M2 MCP，不做 M4 沙箱，不做 M5 ACP）。
- 约束：未改 `package.json` version（2.2.0），未 git commit；测试前清 `ELECTRON_RUN_AS_NODE`。

## 1. 新增模块

| 文件 | 内容 |
|---|---|
| `src/js/main/llm/errors.js` | `LlmError(message, code, failure)`（`code` + `failure{code,status,requestId,providerRetryAfterMs,url,param,providerMessage,retryable}`，同时保留旧 `status/body/url/inBand/errorCode/errorParam` 供降级阶梯读取）；`ERROR_CODES` 全表（架构 §3.2 的 23 个码 + `HTTP_<status>`）；`classifyHttpStatus`（401→AUTH、402/403+quota→QUOTA、408→TIMEOUT、429→RATE_LIMIT、5xx→SERVER、context→CONTEXT_WINDOW_EXCEEDED、404 model_not_found→UNKNOWN_MODEL、400/404/409/413/422→INVALID_REQUEST、其余 HTTP_<n>）；`classifyHttpError`（读 `x-request-id`/`request-id`、`retry-after-ms`/`retry-after`，body/message/url 脱敏 + 截断 4000/1000）；`classifyGenericError`/`toLlmError`（TimeoutError→TIMEOUT、AbortError→ABORTED、inBand 帧、网络错误→TRANSPORT、解析错误→MALFORMED_RESPONSE）；`diagnosticsOf`（`{code,status,requestId,providerId,modelName,endpointHost,attempts,retryable}` + param/providerMessage/providerRetryAfterMs）。 |
| `src/js/main/llm/retry.js` | `RETRYABLE_CODES = {RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT, EMPTY_RESPONSE, STREAM_CLOSED}`；`clampRetryMax`（默认 2，0–5）；`isRetryableError`（AbortError / `retryable:false` 永不重试）；`shouldRetry`（可见输出后不重试、超 `retryMax` 不重试、达到 `MAX_STEP_ATTEMPTS=5` 不重试、aborted 不重试）；`computeRetryDelay`（500ms 起指数、上限 10s、±10% 抖动；`providerRetryAfterMs` 在边界内优先）；`sleepWithSignal`（AbortSignal 可中断）。 |
| `src/js/main/llm/capabilities.js` | `resolveModelInfo(providerId, modelName, {store|provider})` → `{providerId, modelName, found, source, id, contextWindow?, maxOutputTokens?, inputModalities, reasoningEfforts, defaultEffort?, compat, capabilities, supportedParameters?}`；来源仅 store `provider.allModels`；旧字段归一（`context_window`/`context_length`/`max_input_tokens`/`top_provider.max_completion_tokens`/`architecture.input_modalities`/`capabilities.vision`）；**欠声明优先**（缺省 `inputModalities:['text']`、`capabilities:{}` 不默认 `tools=true`、未知即缺省）；`MODEL_ENTRY_FIELDS` 白名单与 `whitelistModelEntry`/`normalizeAllModels`（去未知字段、去重、规范数字/模态/compat/推理等级）。 |
| `src/js/main/llm/adapters/registry.js` | `protocol → adapter` 映射，默认 `openai-completions`；未知协议回落默认；`getAdapter/hasAdapter/listProtocols`。 |
| `src/js/main/llm/adapters/openaiCompletions.js` | 从 `network.js`/`modelTransport.js`/`providerCompat.js` 搬入：`buildChatCompletionCandidates`（URL 构造）、`buildHeaders`、`buildRequestBody`（不变量：不发 `stream`/`stream_options`、默认不发输出上限、`tool_choice:'auto'`）、`normalizeToolCalls`、`mapUsage`、`parseResponse`（SSE/JSON 解析、`[DONE]`、tool_calls delta 累加、reasoning、usage、in-band 错误帧、`MALFORMED_RESPONSE`、提前断开 warning）、`classifyHttpFailure`。行为与 v2.2 逐字节等价。 |

## 2. 修改的模块

| 文件 | 改动 |
|---|---|
| `src/js/main/modelTransport.js` | 只保留通用传输/超时/abort/合帧原语（`throwIfAborted`、`withAbort`、`withReadTimeout`、`createStreamEmitter`）；`consumeResponse` 按 `options.protocol` 转调 `getAdapter(protocol).parseResponse`（传入 `withReadTimeout/throwIfAborted`）；`fetchRoundWithFallback` 用适配器 headers/URL，非 2xx 抛 `errors.classifyHttpError`（LlmError，保留 `status/url/body`）。 |
| `src/js/main/agent/providerCompat.js` | 保留全部兼容导出；`buildRequestBody`/`normalizeToolCalls`/`outputTokenKeyFor` 转调适配器；`classifyProviderError` 优先读 `LlmError.code`（`CONTEXT_WINDOW_EXCEEDED` → `context-length` 非工具类），其余保留旧文本解析。 |
| `src/js/main/agent/loop.js` | ① 请求前 `resolveModelInfo(providerId, modelName)`：上下文窗口以主进程为准，缺失时回退渲染层 `contextWindowTokens` 提示并发一次 `model_metadata_missing` notice；能力以主进程为准（渲染层 `modelCapabilities` 仅作提示/兜底）；② 模型请求失败统一转 `LlmError`；③ 步骤级重试：瞬态错误在降级阶梯之前按 `llmRetry.shouldRetry` 重试（默认最多 2 次，`settings.agent.llmRetryMax` 0–5），写 `retry` run 记录 `{step, attempt, code, delayMs, providerRetryAfterMs}` + `provider_retry` notice（每步每 code 一次），`AbortSignal` 可中断；④ 空响应（无文本/推理/工具调用）判 `EMPTY_RESPONSE` 并可重试，不再静默成功；⑤ 重试与降级阶梯共享单步总尝试预算（`MAX_STEP_ATTEMPTS=5`）；⑥ `stream-error` 带诊断字段（`code/status/providerRequestId/providerId/modelName/endpointHost/attempts/retryable/diagnostics`；注意 provider 的 `x-request-id` 以 `providerRequestId` 暴露，不覆盖外层聊天 `requestId`）；`run-end` 记录带 `diagnostics`。 |
| `src/js/main/agent/session.js` | `RECORD_TYPES` 加 `retry`；`finishRun` 的 `run-end` 支持 `diagnostics`。 |
| `src/js/main/store.js` | `DEFAULT_AGENT_SETTINGS` 加 `llmRetryMax: 2`（`normalizeAgentSettings` 0–5 clamp）；`initStore` 对 JSON 数组形态的 `provider.allModels` 做归一化（只增不改、保留旧字段）。 |
| `src/js/main/llm/providerSchema.js` | `allModels` 保存时走 `capabilities.normalizeAllModels`（数组或 JSON 字符串都归一为规范 JSON 字符串；保留旧字段、去未知字段、去重）。 |
| `src/js/main/ipc.js` | `get-settings` 的 `settings.agent` 投影增 `llmRetryMax`；`save-settings` 的 `agent` 允许改 `llmRetryMax`（0–5 clamp），其余仍主进程独占。 |
| `src/js/settings.js` + `index.html` | 模型行详情新增「编辑元数据」入口（默认折叠/隐藏，不影响既有只读卡片）：上下文窗口、最大输出、输入类型（文本/图片）、工具支持（未声明/支持/不支持）、推理等级（档位=发送值，每行一个）、默认等级；Agent 设置新增「模型请求重试次数（0–5）」。 |
| `test/unit/agent-m3-acceptance.test.js` | 更新 `get-settings`/`save-settings` 的 `agent` 契约断言（新增 `llmRetryMax: 2`，其余安全字段仍不暴露）。 |
| `test/electron/agent-loop.cjs` | `m3:context-budget-trimming` 场景改为在 store 里声明 `contextWindow: 1024`（主进程元数据为权威），场景结束恢复。 |

## 3. 安全边界

- `apiKeyEnv` 维持取消（`providerSchema` 仍拒绝任何非空 `apiKeyEnv`），未重新引入。
- 密钥继续 safeStorage（`protectApiKey`/`resolveStoredProvider`）；`get-settings` 只回 `__MASKED__`/`hasKey`；导出不含密钥。
- 错误脱敏：`classifyHttpError` 用 `redactSecrets` 处理 body/url/message；`loop` 的 `terminalError` 与 `stream-error` 诊断仍走脱敏；`retry` 记录只存 code/delay/attempt，不存原始 body。
- 重试有界：仅无可见输出前、默认 ≤2 次、0–5 可配、AbortSignal 可中断、单步总尝试 ≤5（与降级阶梯共享预算）。

## 4. 测试结果（清 `ELECTRON_RUN_AS_NODE`）

- `npm test -- --ci --runInBand`：**46 套件 / 656 项**全过（基线 40 套件 / 560 项；新增 `llm-errors.test.js`、`llm-retry.test.js`、`llm-capabilities.test.js`、`llm-adapters.test.js`、`llm-loop-retry.test.js`；工作区并行含其他 Bot 新增套件）
- `npm run test:electron`：passed 60
- `npm run test:agent`：main 48 + crash 1 + verify 3

新增测试文件（本 M1）：
- `test/unit/llm-errors.test.js`：LlmError 形状、HTTP 分类表、请求 ID/Retry-After 读取、脱敏与截断、generic 分类、诊断字段。
- `test/unit/llm-retry.test.js`：可重试码集合、可见输出/上限/步预算/abort 拦截、退避与抖动、Retry-After 优先、可中断 sleep。
- `test/unit/llm-capabilities.test.js`：canonical/旧字段解析、欠声明默认、缺失模型、array/comma/name 匹配、模态推导、条目白名单与归一。
- `test/unit/llm-adapters.test.js`：registry 默认/回落、URL 构造、headers、body 不变量、tool_calls 归一、usage 映射、SSE/JSON 解析、in-band 错误帧与 MALFORMED_RESPONSE、agent 模式 tool_calls delta。
- `test/unit/llm-loop-retry.test.js`：元数据主进程权威与 `model_metadata_missing`、主进程 tools:false 覆盖渲染层、RATE_LIMIT 重试成功、SERVER 超限诊断、llmRetryMax:0、不可重试错误、可见输出后不重试、空响应重试/失败、重试与阶梯共享预算。

## 5. 遗留 / 未做（后续里程碑）

- **M3**：`reasoningEfforts` 请求构造、`compat` 应用、去 kimi 硬编码、`chat.reasoningEffort` 会话字段、协议感知模型发现（`llm/discovery.js`）、Responses/Anthropic 适配器 —— 均未做。
- **M2**：MCP v2.2 核心未做（另一条并行线）。
- 诊断展示：`stream-error` 已带诊断字段，`AgentUi` 错误卡的「复制诊断信息」中文摘要未做（架构 §3.2 提及，属展示层后续）。
- 渲染层 125+ 名称库仍作为 UI 建议；主进程 `capabilities` 不默认 `tools=true`。
- 模型编辑 UI 只覆盖文本/图片两种输入类型（架构 §3.1 的输入类型即文本/图片）。
- `loop.js` 的循环结构未动（v2.3 约束）。
- 未追加 `docs/test-change-log-v2.3.md`（按 Work 单只写本 notes）。
