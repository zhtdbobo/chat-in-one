# chat-in-one v2.2 模型接入层优化方案：参考 DSH 的对比与建议

- 日期：2026-12-16 · 作者：架构师 · 性质：方案文档（只写文档，不改 `src/`，不提交）
- 依据：用户要求「接入模型的方式也可以参考 dsh」；DSH 官方文档（`https://deepseek-harness.github.io/deepseek-harness/llms.txt` 及 `guide/providers.md`、`reference/cookbook/adding-an-llm-adapter.md`、`reference/subsystems/llm-streaming.md`、`reference/subsystems/credentials.md`、`reference/subsystems/settings.md`）；本机只读核实的 DSH 安装包 `C:\Users\Lenovo\AppData\Local\Programs\DeepSeek Harness\resources\app.asar` 内源码/README（下文以 `app.asar:dsh/node_modules/@deepseek-ai/...` 标注）；chat-in-one 当前代码（v2 Phase B 后工作区，含 v2.1 工作区化方案尚未落地）。
- 约束：chat-in-one 为 Electron + Vanilla JS（无框架、无打包器，主进程 CommonJS，渲染层 classic `<script>`），不引入重型依赖；不照搬 DSH 的 Cordis/TypeScript 框架与代码，只借鉴其设计。

---

## 0. 结论摘要

1. **DSH 模型接入的核心不是「多写几个 URL 候选」，而是三层分离**：**配置/凭据引用**（profile 只存 `apiKeyEnv` 等引用，值归凭据服务按请求解析）→ **协议适配器**（每个协议一个 `LlmAdapter`，统一产出 `StreamChunk` 流）→ **运行时策略**（能力解析、工具更新、重试、错误码、token 计量）。chat-in-one 目前只有「一个 OpenAI Chat Completions 适配器 + 渲染层能力推断 + 正则降级」。
2. **chat-in-one 可直接复用/已有基础**：主进程持有 API Key 并用 `safeStorage` 加密（渲染层只见 `__MASKED__`）；`resolveStoredProvider(providerId)` 只按 providerId 取凭据；OpenAI 兼容 `chat/completions` + SSE/JSON 自动解析；tool_calls 归一化；M4 工具降级阶梯；模型目录/能力卡片 UI；`fetch-provider-models`/`test-provider-connection`；`agentModelSupport` 记忆。
3. **关键差距（按严重度）**：
   - 能力元数据由**渲染层**推断并通过请求体传给主进程（`modelCapabilities`、`contextWindowTokens`），主进程并不真正拥有模型能力/上下文/输出上限；新增模型靠 125+ 名称库 + 模糊规则，容易误判。
   - 协议只有 OpenAI Chat Completions；`messageFormatConverter.js` 是渲染层遗留转换（原生 Claude/Gemini 工具消息直接拒绝，且主进程仍按 OpenAI body 发请求），实际不支持原生协议。
   - 思考/推理只有 `kimi-k2.6 → thinking:{type:'enabled'}` 特例；无推理等级、无 `off` 语义、无各网关 `thinkingFormat`；`reasoning_content` 回传默认关闭（空集合）。
   - 错误只有字符串（`API Error: status - body (url)`）+ 工具/思考正则分类；无稳定错误码、无 `requestId`/`Retry-After` 捕获、无空响应检测、无步骤级重试与退避；UI 难以诊断。
   - 模型发现只按候选路径（`/v1/models`、`/models`）+ Bearer 解析 `data`/`models` 数组；无协议专属鉴权/路径/响应上限/缓存/凭据门控；`test-provider-connection` 固定发送 `stream:false, temperature:0, max_tokens:1`。
   - 凭据边界总体正确，但有可收敛点：`export-providers-to-file` 会把 `__MASKED__` 解析为明文写入导出文件；`save-settings` 接受渲染层提交的整个 providers 数组、未对 provider 字段做白名单；新增任何由主进程消费的字段前必须加 schema。
   - 多模态在渲染层把图片转 `image_url` data URL、PDF 转 `file` part；无主进程侧尺寸/字节预算、无输入模态的权威声明、无图片 token 估算。
4. **建议路线**：v2.1 先做 1–2 人日的凭据/配置契约加固（字段白名单、导出默认不含密钥、错误脱敏）；v2.2 主体做「主进程拥有模型元数据 + 统一错误码/重试 + 推理等级与网关 compat + 协议适配层（先抽 `openai-completions`，再评估 `openai-responses`/`anthropic-messages`）+ 协议感知模型发现」，核心约 16–26 人日；原生 Gemini、Files API/图片 offload、插件化等后置。
5. **明确「抄设计不抄代码」**：可直接落地的是 profile/凭据引用模型、模型元数据 schema 与能力解析、`reasoningEfforts` 映射、`compat` 开关表、稳定错误码 + 重试策略、模型发现归一化与边界、默认文本模态等；需要单独评估的是 Cordis 插件体系/适配器注册热替换、引入 `pi-ai` 等第三方 LLM SDK、4 种原生协议全量支持、OAuth/账号登录、Files API/图片 offload、回放签名（replayState）。

---

## 1. DSH 模型接入的关键设计（核实结果）

> 出处说明：文档结论来自官方中文页（下文给 URL）；实现细节来自本机 `app.asar` 内只读核实的文件（路径可复核）。DSH 安装包版本随桌面端发布，源码以包内 `src/` 为准。

### 1.1 总体分层与扩展点

- **LLM 服务（`LlmRuntime`，`dsh/node_modules/@deepseek-ai/dsh-llm/src/index.ts`）**：抽象出适配器注册表 + 流式调用 API，提供 `registerAdapter(providers, adapter)`、`listProviders()`、`registerConfigurableProviders()`、`registerModelDiscovery()`、`listModels()`、`isModelInCatalog()`、`resolveModelInfo()`、`resolveCallConfig()`、`prepareCall()`、`stream()`。`llm/stream` 是 waterfall 事件，可在查找适配器前短路/改写请求（重试、回放、路由）。
- **适配器（`LlmAdapter`）**：唯一必需方法是 `stream(options): AsyncIterable<StreamChunk>`；另有 `providerInfo`、`providerRetryPolicy`、`listModels`、`resolveModel`、`prepareCall`、`imageRequestPricing`、`imageRequestTarget` 等可选/可覆写方法。
- **两种适配器实现**：
  - `dsh-llm-deepseek`：直连 DeepSeek Messages 协议（SSE），配合 `dsh-llm-deepseek-api-key`（API key）或 `dsh-llm-deepseek-account`（账号）提供鉴权、模型发现与官方列表；还管理 Files API 图片上传。
  - `dsh-llm-pi-ai`：基于 `pi-ai` 库，支持多个已安装提供方目录 + 手工声明网关；支持 4 种协议（见 §1.3），提供 profile schema、目录合并、发现、登录、图片预算等。
- **配置与凭据分离**：provider profile 只存 `apiKeyEnv`（环境变量名/凭据引用），由 `ctx.credentials` 按操作解析；OAuth/登录凭据存 `records`（`llm-pi-ai/<providerId>`），带跨进程锁刷新。
- **运行时策略插件**：`dsh-llm-retry` 在持久 agent 步骤边界（`agent/request-error` waterfall）重试，而不是在适配器内部重试；`dsh-llm-deepseek-api-key` 负责官方列表缓存/门控；`dsh-credentials-local` 负责文件型凭据存储。
- **插件化**：Cordis 插件生命周期、配置 patch、HMR、`llm/adapters-updated`/`llm/models-updated` 事件；`llm-pi-ai` 还支持由 home patch / 其他配置层插入的 provider 行（`@deepseek-ai/dsh-llm-pi-ai/provider`）。

### 1.2 服务商 / 模型配置（profile）

出处：`guide/providers.md`；`app.asar:dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts`、`README.zh.md`；`dsh-llm-deepseek/README.zh.md`。

- **Provider ID（路由键）永久不可变**：请求、会话、模型默认值、凭据引用都使用它；要改名需新建 provider 并删旧的。
- **内置目录 vs 自定义模型 API**：
  - 已安装的 `pi-ai` 提供方（如 `anthropic`、`openai`、`moonshotai`、`zai` 等）从目录继承端点、协议、模型列表，只填凭据即可；`models` 显式列表会**整体替换**目录，`modelOverrides` 只重塑个别模型（两者不能混用于已安装目录路由）。
  - 自定义模型 API（中转站/公司网关/自建服务）必须声明 `api`（协议）、`baseURL` 和至少一个 `models` 条目（非目录路由需要）；一个 provider 只对应一种协议，同时提供两种协议时建两个 provider。
- **Profile 字段（pi-ai 核心）**：`apiKeyEnv`、`displayName`、`api`、`baseURL`、`models[]`、`modelOverrides`、`compat`、`defaultContextWindow`（默认 1,000,000）、`defaultMaxTokens`（默认 128,000）、`defaultInput`（默认 `[text]`）、`headers`、`reasoning`（默认等级）、`thinkingBudgets`、`cacheRetention`、`transport`、`timeoutMs`、`streamIdleTimeoutMs`、图片预算字段（`maxRequestImageBytes` 20 MiB、`maxRequestImages` 50、`requestImagePixelBudget`、`requestImageMaxDimension`、`requestImageMaxBytes`、`requestImageBudgetCount`、`imageOffloadCountQuantum`）、`retryPolicy`。
- **模型条目字段**（`models[]`/`modelOverrides`）：`id`、`name`、`contextWindow`、`maxTokens`、`input`（`[text, image]`）、`reasoningEfforts`、`compat` 等；未设置字段从同 id 已安装目录条目继承。
- **DeepSeek 直连路由**（`dsh-llm-deepseek-api-key`）：`apiKeyEnv`（默认 `DEEPSEEK_API_KEY`）、`baseURL`（默认 `https://api.deepseek.com/anthropic`）、`models`（默认内置 `deepseek-flash` 文本+图像、`deepseek-v4-pro` 文本，1,048,576 上下文）、`reasoningEffort`（`off|low|high|max`）、`maxTokens`（默认 256,000）、`streamIdleTimeoutMs`（默认 300,000）、Files/图片预算字段、`retryPolicy`。当 `models` 等于内置目录且端点为官方 origin 时，改为跟随官方 `GET https://api.deepseek.com/models` 列表（首次等待最长 5s，后台约每 10 分钟刷新，失败保留上一份/回退内置目录，缓存只在内存、按端点+API key 哈希区分）。
- **模型页可编辑项**：API 密钥、显示名称、API 地址、API 协议、模型 ID/显示名/上下文窗口/最大输出 token/输入类型（文本、图片）/推理等级；请求兼容性开关、请求头、超时、重试退避在 `cordis.patch.yml` 中编辑（`guide/providers.md`）。
- **部署方提供方**：home patch 可插入 provider 行，模型页只读展示，用户只能填自己的密钥；同 ID 时部署方优先。

### 1.3 协议 / 适配层

出处：`guide/providers.md`；`app.asar:dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/provider.ts`、`adapter.ts`、`stream.ts`、`context.ts`；`reference/cookbook/adding-an-llm-adapter.md`；`reference/subsystems/llm-streaming.md`。

- **手工路由支持的 4 种协议（协议表 `PROTOCOLS`）**：`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`。Azure/Bedrock/Vertex/Codex OAuth 不在此表（需要 provider 环境/签名/OAuth，配置形态表达不了；目录路由仍可走各自提供方）。
- **适配器契约（两个参考实现共同验证）**：
  - 统一输出**封闭联合** `StreamChunk`：`block-start`、`text-delta`、`reasoning-delta`、`tool-call-delta`（`id`/`name`/`argumentsDelta`）、`block-end`（完整组装块）、`usage`、`finish`（`reason` + 可选 `replayState`）。`index` 按首次出现顺序分配，同一块 delta 复用 index。
  - `usage` 必须在 `finish` **之前**发出；`finish` 之后不得再发任何内容；稳健做法是缓冲到提供方流结束标记后统一 flush（兼容尾部 usage-only 分片）。
  - 工具调用 `arguments` 全程保持**原始 JSON 字符串**；流式用 `argumentsDelta`；若提供方返回解析后的对象，在 `block-end` 重新 `JSON.stringify`。
  - 错误只有两条路径：`stream()` 抛出带稳定 code 的 `LlmError`，或以 `finish {kind:'error'|'aborted', failure}` 带内结束；由 `LlmRuntime.stream()` 统一规范化为 `LlmFailure`。
  - 必须遵守 `options.signal`；不支持的选项（如 `stop`）抛 `UNSUPPORTED_OPTION`，不静默丢弃。
  - 一次适配器调用 = **一次提供方尝试**；适配器内禁用库重试，重试在 agent loop 步骤边界做。
  - 流空闲看门狗：两个远程适配器默认 `streamIdleTimeoutMs = 300000`（5 分钟）；只在等待 iterator `next()` 时计时，到期映射 `TIMEOUT`，调用方中止保留 `ABORTED`。
  - 每个提供方请求带应用归属 `User-Agent`（`attributionHeaders`），不含 secret/路径/用户信息。
- **块组装**：`BlockAssembler` 是唯一共享 fold 实现；`max-tokens` 结束时丢弃每个工具调用（被截断的调用不能安全执行），并同步裁剪 `replayState` 逐块条目；中断时 `interruptedBlocks()` 只保留已关闭/开放的非空文本、推理块，丢弃工具调用。
- **回放元数据（`replayState`）**：`ReplayEnvelope { response, blocks? }`，适配器私有无损 JSON；仅当历史提供方与目标提供方由**同一个适配器实例**拥有时才传给目标适配器；持久化内容保持权威，无法使用的状态降级为提供方无关转换并给诊断，不使请求失败（用于思考签名、Responses response id 等）。

### 1.4 凭据存储与安全

出处：`guide/providers.md`；`reference/subsystems/credentials.md`；`reference/subsystems/settings.md`；`app.asar:dsh/node_modules/@deepseek-ai/dsh-credentials-local/README.zh.md`、`dsh-llm-pi-ai/src/auth.ts`。

- **配置只存引用**：settings/`cordis.yml` 里是 `apiKeyEnv` 之类引用，值在凭据服务；适配器**每次操作/每次请求重新解析**，轮换后的密钥下一次请求即生效，无需重启。
- **凭据引用解析优先级（本地提供方）**：受管存储文件 > 启动环境 > 项目 `.env` > harness home `.env`；空值视为不存在。
- **存储文件**：`<DSH_HOME>/.credentials.yaml`，带版本 YAML，分 `refs`（环境变量名→值）和 `records`（`<owner>/<id>`，`api-key` 或 `grant` 载荷）；只有 OS 用户可读（POSIX 还拒绝其他用户可读文件），支持热重载、注释保留、跨进程写锁；文档明确说明 agent 工具进程与用户同身份，文件权限无法对 agent 隔离密钥，产品也绝不把文件路径交给 agent。
- **配置界面只写不读**：`describe(ref)` 只返回 `configured/source/writable/masked`；脱敏预览保留首个 `-`/`_` 前的标识及前 5 后 4 个码点（中间至少隐藏 8 个码点），否则全遮；已保存密钥不可显示/复制/局部编辑；替换需重新输入；清除有明确确认与部分失败处理；`settingsController` 的所有远端读取都 `redactSecrets: true`，`role('secret')` 字段不会出现在响应里；设置写入的 `mutate` 路径可保留客户端未回传的秘密值。
- **凭据错误区分**：`MISSING_CREDENTIAL`（引用为空/未配置）与 `INVALID_CREDENTIAL`（已配置但格式不可用）；两者都不重试；错误消息点名 provider/引用但**绝不包含密钥任何部分**。
- **OAuth/登录**：pi-ai 提供登录的 provider 通过授权 seam 登录，grant 存 `records`，刷新在跨进程锁下进行；DeepSeek 账号路由与 API key 路由互不回退。
- **凭据门控的模型发现**：缺少必需凭据时发现返回空目录（设置入口仍保留），凭据格式错误继续上报；不探测推理端点。

### 1.5 流式事件、失败与重试

出处：`reference/subsystems/llm-streaming.md`；`app.asar:dsh/node_modules/@deepseek-ai/dsh-llm/src/error.ts`、`dsh-llm-pi-ai/src/stream.ts`、`dsh-llm-retry/README.zh.md`。

- **`LlmFailure`**：`{ message, code, status?, providerRetryAfterMs?, requestId?, offloadImages? }`，可序列化、提供方无关；`requestId` 是用于诊断的不透明字符串；`providerRetryAfterMs` 是提供方请求的延迟（来自 `retry-after-ms` / `retry-after`），不是重试决策。
- **稳定错误码集合**（`LLM_FAILURE_CODES`）：`ABORTED`、`AUTH`、`QUOTA`、`RATE_LIMIT`、`INVALID_REQUEST`、`SERVER`、`CONTEXT_WINDOW_EXCEEDED`、`EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`MALFORMED_RESPONSE`、`STREAM_CLOSED`、`TIMEOUT`、`TRANSPORT`、`MISSING_CREDENTIAL`、`INVALID_CREDENTIAL`、`UNKNOWN_MODEL`、`UNSUPPORTED_OPTION`、`UNSUPPORTED_REASONING_EFFORT`、`UNSUPPORTED_CONTENT`、`CONTENT_REFUSED`、`DISCOVERY_FAILED`、`DISCOVERY_UNSUPPORTED`、`IMAGE_OFFLOAD_REQUIRED`、`MODEL_UNSUPPORTED`、`CLIENT_UPGRADE_REQUIRED`、`INVALID_CONFIG`、`INVALID_CATALOG`、`INVALID_REPLAY_STATE`、`REQUEST_HEADERS`、`REQUEST_EXTENSION` 等（以及 `HTTP_<status>` 兜底）；标注 `retryChoice` 的码可作为重试策略候选（`EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`MALFORMED_RESPONSE`、`QUOTA`、`RATE_LIMIT`、`SERVER`、`STREAM_CLOSED`、`TIMEOUT`、`TRANSPORT`）。
- **失败分类**（pi-ai 适配器 `stream.ts`）：`401/403 → AUTH`、配额 → `QUOTA`、`429`/rate limit → `RATE_LIMIT`、`413`/payload too large → `INVALID_REQUEST`、`400` → `INVALID_REQUEST`、`5xx` → `SERVER`、超时 → `TIMEOUT`、网络/连接中断/流提前结束 → `TRANSPORT`、`EMPTY_RESPONSE`（终止 `stop` 但零内容块）、上下文溢出（`isContextOverflow` 或错误文本）→ `CONTEXT_WINDOW_EXCEEDED`、`refusal` → `CONTENT_REFUSED`；请求 ID 从 `request-id`/`x-request-id`/`x-amzn-requestid` 取。
- **空 completion 是错误**：终止 `stop` 但没有任何内容块 → `EMPTY_RESPONSE`（默认重试），不是静默成功。
- **重试策略**（`dsh-llm-retry`）：由适配器 profile 的 `retryPolicy` 定义；默认 `normal`：对 `EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT` 最多重试 5 次，退避 500ms–10s、10% 抖动；`always` 模式无上限直到成功/取消/释放。重试在持久 agent 步骤边界（`agent/request-error` waterfall）执行：**先写持久事件（`llm/retry`、`llm/retry-started`）再等待**，在同一个打开的轮次内重跑失败步骤；提供方 `Retry-After` 在边界内时替换本地退避；取消会中止退避与活跃恢复。
- **重试的前提**：只有尚未产生可见输出/工具副作用的失败步骤才可重试（loop 层判定）；重试事件/失败文本/部分输出不会进入模型可见消息。

### 1.6 工具调用

出处：`reference/subsystems/llm-streaming.md`、`reference/cookbook/adding-an-llm-adapter.md`；`dsh-llm-pi-ai/src/stream.ts`、`context.ts`；`dsh-llm-deepseek/README.zh.md`。

- 工具调用是内容块 `ToolCallBlock { id, name, arguments: string }`（原始 JSON 字符串）；流式增量 `tool-call-delta` 携带 `id`、可选 `name`、`argumentsDelta`。
- 工具结果是独立消息角色 `toolResult`（含 `toolCallId`、内容块、可选 `isError`），不是内容块。
- **工具参数非法**：适配器在**任何工具运行前**以 `INVALID_TOOL_ARGUMENTS` 失败（可重试采样新输出），而不是让模型/循环带错误执行；历史中的非法 JSON/非对象工具参数在序列化时用 `{}` 兜底保留调用 ID/工具名/结果。
- **工具列表变化**：支持 `toolUpdate: 'addition-only' | 'in-history'` 能力；developer 消息里的 `tool-addition`/`tool-removal` 块按路由能力投影；不支持的协议/网关通过 `compat.supportsMidConvoToolChanges` 等开关退回「每次请求发送完整当前工具列表」。
- **工具调用续轮与思考回传**：部分提供方要求 assistant 消息回传 `reasoning_content` 或思考签名；pi-ai 侧通过 `requiresReasoningContentOnAssistantMessages` 等 compat 开关与 `replayState` 处理；DeepSeek Messages 会原样回传此前 assistant 轮次的推理内容。

### 1.7 推理（reasoning / thinking）与协议兼容开关

出处：`guide/providers.md`；`app.asar:dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts`、`catalog.ts`、`adapter.ts`。

- **模型级推理等级**：`reasoningEfforts` 是「选择器档位 ID → 协议发送值」的映射（如 `off:`、`high: high`、`max: xhigh`）；`off` 可留空表示协议自己的关闭指令，只有支持关闭思考的模型才声明 `off`；未声明时，选择器无等级项，请求不带推理参数，由端点默认。
- **`off` 在各协议的行为**：`openai-responses` 发送 `reasoning.effort:"none"`；`anthropic-messages` 发送 `thinking:{type:"disabled"}`；`openai-completions` 默认不发任何内容（只能让按请求才思考的模型停下）；给 `off` 一个值则改为发送该值；`compat.thinkingFormat` 为 `deepseek` 时 `off` 发 `thinking:{type:"disabled"}`，其他等级发 `thinking:{type:"enabled"}` + effort；`zai`、`qwen`、`qwen-chat-template` 等格式即使未声明 `off` 也会发送各自的关闭字段/最低等级；Gemini 固定档位 `minimal|low|medium|high|xhigh`，无 `off`。
- **等级由适配器校验**：`resolveModel()` 返回有序、不透明的等级 ID 列表（含可选 `off`）与 `defaultEffort`；`prepareCall()` 校验具体等级，不支持的等级在网络 I/O 前以 `UNSUPPORTED_REASONING_EFFORT` 拒绝，不自动钳制/别名。
- **compat 开关**（`PiAiCompatProfile`，按路由设默认、模型可逐字段覆盖；未设置时沿用目录值，再落到 pi-ai 检测）：`supportsStore`、`supportsDeveloperRole`、`supportsReasoningEffort`、`supportsUsageInStreaming`、`supportsFinishReason`、`maxTokensField`（`max_tokens` / `max_completion_tokens` 等）、`requiresToolResultName`、`requiresAssistantAfterToolResult`、`requiresNonNullAssistantContent`、`requiresToolsWithToolHistory`、`requiresThinkingAsText`、`requiresReasoningContentOnAssistantMessages`、`thinkingFormat`（如 `deepseek`、`zai`、`qwen`、`qwen-chat-template`、`openrouter` 等）、`chatTemplateKwargs`/`chatTemplateArgs`、`supportsThinkingTokenBudget`、`thinkingTokenBudgetField`、`vllmPriority`、`supportsMaxOutputTokens`、`supportsStrictMode`、`supportsLongCacheRetention`、`supportsEagerToolInputStreaming`、`supportsCacheControlOnTools`、`supportsTemperature`、`supportsStrictTools`、`supportsMessageThreads`、`supportsMidConvoSystemMessages`、`supportsMidConvoToolChanges` 等。
- **兼容开关是「对端点的断言」，不是探测**：写错只是发出不同请求，由端点拒绝；配置校验会拒绝协议不接受的开关或空值。
- **推理流式输出**：`reasoning-delta` 与 `text-delta` 分开成块；`usage` 中 `reasoningTokens` 存在时已包含在 `outputTokens` 里，不得重复相加。
- **前缀绑定**（`prefix-binding.ts`）：Anthropic 历史前缀变化时省略旧 thinking（避免签名失效）；对话中工具变化时的 `tool_addition`/`tool_removal` 由兼容开关控制。

### 1.8 多模态（图片 / 文件）

出处：`guide/providers.md`；`reference/subsystems/llm-streaming.md`；`dsh-llm-pi-ai/README.zh.md`、`config.ts`、`context.ts`；`dsh-llm-deepseek/README.zh.md`。

- 持久内容块：`ImageBlock`（持久图片附件引用）、`FileBlock`（原样文件附件，请求时投影为 handle 文本）；图片访问由附件提供方 + 工具执行文件系统映射解析，请求序列化时解析确定性请求图片版本。
- **输入模态声明**：模型/路由的 `input`/`defaultInput` 只接受 `text`、`image`；显式非空选择优先，省略先继承目录，再回退 `defaultInput`（默认 `[text]`）；未知模态被拒绝；声明是「对端点的断言」，不做探测；**欠声明**会在附加图片前拒绝（命名模型），**过声明**会让请求在消息持久化后被提供方拒绝，因此默认取文本。
- **请求图片预算**：`requestImagePixelBudget`（默认 2048×2048 总像素）、`requestImageMaxDimension`、`requestImageMaxBytes`、`maxRequestImageBytes`（默认 20 MiB base64 总量）、`maxRequestImages`（默认 50 张）、`requestImageBudgetCount`（默认 20，用于分摊单图硬上限）；超限以 `IMAGE_OFFLOAD_REQUIRED` 报告需省略的最老图片数量，由图片 offload 插件/压缩流程记录并重试；DeepSeek 直连有 Files API 上传复用（按端点+凭据指纹）、inline base64 回退、超时降级与配额重试。
- 模型若纯文本：适配器把图片替换为稳定附件占位符文本，持久历史仍保留图片引用。

### 1.9 模型能力元数据与目录

出处：`reference/subsystems/llm-streaming.md`；`app.asar:dsh/node_modules/@deepseek-ai/dsh-llm/src/types.ts`、`dsh-llm-pi-ai/src/adapter.ts`。

- **描述符**：`LlmProviderInfo { id, name }`；`LlmConfigurableProvider` 声明可配置但尚未激活的 provider（settings 命名空间/路径、是否手工声明等）。
- **`LlmModelInfo`**：`{ provider, id, name, description?, inputModalities?, badge? }`；`inputModalities` 缺失表示未知，显式省略表示负能力；`badge` 只用于选择器，不进入请求/会话。
- **`LlmResolvedModelInfo`**：`{ context?: { contextWindow }, defaultMaxTokens?, reasoning?: { efforts: ordered ids, defaultEffort? }, systemPromptUpdate?, toolUpdate? }`；`resolveModel(provider, model, signal)` 异步查询，精确模型元数据与「是否在建议性目录中」解耦；核心路由接受未列出的模型 id，GUI 等目录驱动入口可要求成员关系。
- **`prepareCall`**：把「精确模型解析」与「最终请求分派」绑定到同一个适配器注册代（generation），防止并发配置变更/HMR 把一代的能力与另一代的端点拼在一起；`resolveCallConfig` 只在缺失时填适配器默认值（如 `maxTokens`），并校验推理等级。
- **ModelCatalog**：Host 生成的可路由模型目录，携带部署默认值、provider 分组、成功的 provider 与**相互隔离的 provider 失败**；不由某个 Session 派生。

### 1.10 模型发现（`GET /models`）

出处：`guide/providers.md`；`app.asar:dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/src/discovery.ts`、`adapter.ts`、`dsh-llm-deepseek-api-key/README.zh.md`。

- **内置目录路由不发网络请求**：由已安装目录回答，保留 `input` 为发现结果的 `inputModalities`；只有目录未描述的自定义网关才走网络探测。
- **按协议的请求形状**：
  - `openai-completions` / `openai-responses`：`GET {baseURL}/models`，`Authorization: Bearer <key>`；
  - `anthropic-messages`：`x-api-key` + `anthropic-version: 2023-06-01`，`GET {root}/v1/models?limit=1000`（base 末尾严格匹配 `/v1` 时归一化，模型请求本身不改 `baseURL`）；
  - `google-generative-ai`：`x-goog-api-key`，`GET {baseURL}/models?pageSize=1000`（base 已含 API 版本如 `/v1beta`）；
  - Azure（`api-key` + `api-version`）与 Codex OAuth 不在发现支持列表（报告不支持，由用户手填）。
- **响应解析**：接受标准 `data` 数组，或富信息 `models` 对象（属性键作为请求 id，对象内 `id` 仅作空键兜底；原始类型属性忽略）；归一化 `id`、`name`（缺省回退 id）、`contextWindow`、`maxTokens`（兼容 `context_window`/`context_length`/`max_input_tokens`/`limit.context`、`max_output_tokens`/`max_tokens`/`top_provider.max_completion_tokens` 等）；单条缺 id 跳过而非整体失败；Gemini `models[].name` 去 `models/` 前缀，按 `supportedGenerationMethods` 过滤。
- **边界与语义**：响应体超过 4 MiB 拒绝（先查 `content-length`，再按实际读取累计）；不存储任何结果，只返回候选元数据供界面勾选；已配置但端点未列出的模型保持不变；发现受凭据门控（缺少必需凭据返回空目录）；表单新输入的密钥优先于已存凭据，不写配置。
- **DeepSeek 官方列表**：仅当 `models` 等于内置目录且端点 origin 为官方时改用官方 `GET /models`；首次等待最长 5s，后台约每 10 分钟刷新（`modelsMaxAgeMs` 默认 600,000），失败/空列表保留上一份或回退内置目录；缓存仅内存、以端点+API key 的 SHA-256 为键；列表变化发 `llm/models-updated`；返回 401 只让该次加载失败；可被 `CLIENT_UPGRADE_REQUIRED`/`MODEL_UNSUPPORTED` 门控。

### 1.11 降级、错误处理与排错

- **错误可诊断性**：稳定 code + HTTP status + `requestId` + `providerRetryAfterMs` + 原始 message；错误消息不泄露密钥；`LlmError.failure` 保留结构化事实；`agent/request-error` 可据 code 决定重试/降级。
- **网关兼容排错**（`guide/providers.md`）：常见修复是先设 `compat.maxTokensField: max_tokens`（只认 `max_tokens` 的服务端）、`compat.supportsDeveloperRole: false`（拒绝 `developer` 角色的网关）、`compat.thinkingFormat: deepseek`（不显式关闭就思考的 DeepSeek 兼容网关）、`compat.requiresReasoningContentOnAssistantMessages`（要求回传 reasoning_content）、`compat.supportsMidConvoToolChanges`（工具变化时拒绝 `tool_addition` 的网关）等。
- **配置校验**：严格校验发生变化的 provider；目录故障保留为可编辑诊断，不阻塞其他 provider；`compat` 空值/不适用协议被拒绝并点名可用项。
- **降级策略**：DSH 更多依赖「错误码 + 重试策略 + compat 显式声明」；对无法服务的模型/能力在网络 I/O 前失败（`UNKNOWN_MODEL`、`UNSUPPORTED_REASONING_EFFORT`、`UNSUPPORTED_CONTENT`），而不是在运行时悄悄删字段。

### 1.12 插件扩展模型

- 适配器插件通过 `ctx.llm.registerAdapter(providers, adapter)` 注册路由；重复注册报 `DUPLICATE_ADAPTER`；返回的句柄带 `replace(providers)` 原子替换路由集合（用于由用户配置驱动的插件）。
- 可配置 provider 目录通过 `registerConfigurableProviders` 声明；模型发现通过 `registerModelDiscovery(settingsNs, discover)` 挂到 settings 命名空间；`llm/stream` waterfall 允许插件短路/路由请求；`llm/adapters-updated`/`llm/models-updated` 通知消费者刷新目录。
- 多配置层：home patch、profile patch、`--patch` overlay、provider 行插件（`@deepseek-ai/dsh-llm-pi-ai/provider`）；合并规则与配置校验在插件侧；Cordis 生命周期管理 disposer。

### 1.13 DSH 的已知边界（避免误抄）

- 配置的模型目录是元数据，不验证远端是否真的接受；声明了图片能力但端点不支持时仍会被提供方拒绝。
- 自定义模型目录不会自动收到列表新增的模型；官方列表缓存只在内存，离线启动一直用内置目录；只有列表提供的模型不出现在模型页编辑器（只在选择器）。
- `pi-ai` 不提供 `stop` 序列（`UNSUPPORTED_OPTION`）；手工声明路由若 ID 不符合记录文法（小写连字符）不能存 OAuth 记录，只能用 `apiKeyEnv`/ambient。
- 凭据文件权限无法隔离同 OS 用户的 agent 工具进程（DSH 文档明确承认）。
- 配置/请求体形状对网关是「断言」而非探测，首次接入非标准网关通常需要调 compat。

---

## 2. chat-in-one 现状与差距

### 2.1 现状清单（证据）

| 主题 | chat-in-one 现状 | 位置 |
|---|---|---|
| Provider 配置 | `settings.providers[]`：`{id,name,endpoint,apiKey,models,allModels,visibleModels}`；UI 只有名称、API Key、Endpoint、模型目录；**没有协议字段**，全部按 OpenAI 兼容 `chat/completions` 使用 | `src/js/settings.js:517-580`、`src/js/main/store.js:164-200` |
| 凭据存储 | API Key 用 Electron `safeStorage` 加密存 config（`safe:v1:` 前缀），`get-settings` 统一替换为 `__MASKED__`；`save-settings` 对 `__MASKED__` 要求同 host origin 才恢复旧 key，host 变更需重输；Agent 用 `resolveStoredProvider(providerId)` 只按 providerId 取 store 凭据；旧 `resolveProviderRequest` 支持 renderer 传 endpoint+key（需与保存的 endpoint 完全一致或传新 key） | `store.js:47-129`、`ipc.js:203-268`、`ipc.js:599-830` |
| 凭据缺口 | `export-providers-to-file` 把 `__MASKED__` 解析成明文 key 写入导出 JSON；`save-settings` 接收整个 providers 数组且不校验 provider 字段白名单（`allModels` 等任意字段可被渲染层写入）；`test-provider-connection`/`fetch-provider-models` 接受渲染层草稿 key（未保存前可用）；无环境变量/凭据引用后备 | `ipc.js:854-890`、`ipc.js:219-268` |
| 协议/格式 | 仅 OpenAI Chat Completions（`network.js` 生成 `/chat/completions` 等候选路径，`fetch` POST）；`messageFormatConverter.js` 在渲染层按 endpoint 推断 provider 类型转换图片/消息，但对 Anthropic/Gemini 原生协议遇到工具消息直接抛 `TOOLS_UNSUPPORTED_PROVIDER`，且主进程仍发送 OpenAI body——原生协议实际不可用 | `src/js/main/network.js:1-90`、`src/js/messageFormatConverter.js:12-114`、`requests.js:237-298` |
| Endpoint 处理 | 短 endpoint 自动拼 `/v1/chat/completions`、`/chat/completions`、`/completions` 等 6+ 候选，仅 404 或网络错误时尝试下一个；不区分 baseURL/完整路径；无请求头定制、无 proxy/超时配置（仅全局空闲超时） | `network.js:1-90`、`modelTransport.js:6-7,211-227` |
| 请求体 | `providerCompat.buildRequestBody`：`{model, messages, temperature?, top_p?, [max_tokens], tools?, tool_choice:'auto'}`；不发送 `stream`/`stream_options`；默认不发输出上限；采样由 `buildSamplingRequestConfig` 生成（仅 `kimi-k2.6` 注入 `thinking:{type:'enabled'}`）；无 `reasoning_effort`、无 `max_completion_tokens` 兼容切换、无 `parallel_tool_calls`/`strict`/`tool_choice` 变体 | `providerCompat.js:13-41`、`modelParameters.js:170-180`、`loop.js:689-770` |
| 流式解析 | `modelTransport.consumeResponse` 自动识别 SSE/JSON；增量文本/推理、tool_calls（Agent 模式做 index/重复名/旧 `function_call` 归一化）；`[DONE]`/`finish_reason` 提前结束（1s 收尾宽限）；180s 空闲超时；无 `block` 协议、无 usage 顺序约束、无 `replayState` | `modelTransport.js:68-207` |
| 工具调用 | loop 串行执行工具；`normalizeToolCalls` 保证唯一 id 与 JSON 字符串参数；参数非法由 loop 回填错误给模型继续（不是提供方错误重试）；`assistantToolCallsMessage` 支持 `reasoning_content` 回传但 `ECHO_REASONING_MODELS` 为空（默认关闭）；无 `requiresToolResultName` 等网关 compat | `providerCompat.js:52-107`、`loop.js:850-1010` |
| 思考/推理 | 全局 `enableThinking` + 会话级 `chat.enableThinking`；`buildSamplingRequestConfig` 仅对 `kimi-k2.6` 生成 `thinking` 参数；无模型推理等级/档位、无 `off` 显式关闭、无各协议/网关的 `thinkingFormat`；`reasoning_content` 仅流式展示并入库，默认不回传；降级阶梯的「去 thinking」只在 `body.thinking != null` 时生效 | `modelParameters.js:170-180`、`loop.js:699-770`、`providerCompat.js:105-107` |
| 多模态 | 渲染层附件转 OpenAI 风格：图片 → `image_url` data URL；PDF → `file` part（Responses 风格，Chat Completions 多数不认）；文本 → 文本 part；vision 由渲染层 `getStoredModelCapabilities` 判断；主进程不处理图片尺寸/字节预算/输入模态；无图片 token 估算 | `requests.js:212-298` |
| 模型能力元数据 | `detectModelCapabilities`（125+ 模型库 + 名称模糊规则，默认 tools=true 除非命中 noTools 模式）；`modelParameters.js`（UMD 共享）：`allModels`/`visibleModels` 目录、`getModelParameterInfo`（temperature/top_p/max_tokens 支持与上下文字段）、`getModelCapabilityInfo`（inputTypes）；渲染层发现后仅内存记住；**主进程不读模型能力**，Agent 请求由渲染层带 `modelCapabilities` 与 `contextWindowTokens`（仅预检/预算用） | `settings.js:14-438`、`modelParameters.js:7-118`、`agent.js:417-455`、`loop.js:257-270,478-480,689` |
| 模型列表获取 | `fetch-provider-models`：从 endpoint 推导 `/v1/models`、`/models`，只带 `Authorization: Bearer`，12s 超时；解析 `data` 数组/裸数组/`models` 数组；合并 provider 级默认字段；渲染层 `detectModelCapabilities` + 上下文候选，弹勾选面板；支持手动新增；无响应大小上限、无协议专属鉴权/路径、无分页、无缓存/刷新、无凭据门控 | `ipc.js:755-830`、`settings.js:706-882` |
| 测试连接 | `test-provider-connection` 固定 POST `{model, stream:false, temperature:0, max_tokens:1, messages:[ping]}`，12s 超时；渲染层展示延迟/usage/错误文本 | `ipc.js:599-672`、`settings.js:884-971` |
| 错误与降级 | `fetchRoundWithFallback` 非 2xx 抛 `Error('API Error: status - body (url)')` 附 `status/body/url`；`classifyProviderError` 用正则识别 400/422/501/in-band 的 tools/tool_choice/thinking/context-length；每步最多 3 次尝试的降级阶梯：去 thinking → 去 tool_choice → 去 tools 并扁平化 transcript；`agentModelSupport` 记住 `tools unsupported`（按 providerId+model，endpoint 变更失效）；无统一错误码/requestId/Retry-After/空响应检测/自动重试/退避 | `providerCompat.js:150-286`、`loop.js:689-770`、`modelTransport.js:211-227` |
| 推理/诊断信息 | `stream-end` 带 usage/model/finishReason/agentRunId/agentStatus；run JSONL 存步骤/工具/审批/notice，但没有结构化 provider 失败码/请求 ID/重试记录；UI 错误展示为字符串 | `loop.js:305-325`、`ipc.js`、`requests.js` |

### 2.2 能力对照与可借鉴性

| 维度 | DSH 做法 | chat-in-one 现状 | 判断 |
|---|---|---|---|
| Provider 配置模型 | profile 字典（id 永久）+ 协议/端点/模型/兼容/推理/图片预算；内置目录与自定义 API 分离 | 扁平 provider 数组（endpoint + 模型 JSON），无协议/兼容/推理/预算字段 | **可借鉴** profile 与模型条目 schema；不需要 Cordis 配置层 |
| 凭据 | 引用 `apiKeyEnv` + 凭据服务按请求解析；只写不读、脱敏、导出不含密钥、缺失/无效分开 | safeStorage 加密 + 掩码 + 主进程解析；导出明文；字段未白名单；无引用/env 后备 | **已有主体，可借鉴** 引用/env 后备、导出策略、字段白名单、错误码区分 |
| 协议适配 | `LlmAdapter` + 封闭 `StreamChunk` + `BlockAssembler`；4 协议 | 单协议硬编码 + 渲染层遗留 converter | **可借鉴** 适配层 seam 与事件/错误契约；协议实现按需分阶段，不一次上 4 种 |
| 流式与工具 | block 协议、usage 顺序、原始 JSON 参数、`INVALID_TOOL_ARGUMENTS`、replayState | SSE/JSON 自动、tool_calls 归一化、参数错误回填模型 | **已有主体**；可借鉴参数非法/空响应/usage 顺序/结构化的错误路径 |
| 推理/思考 | 模型级 `reasoningEfforts` + `off` 语义 + `thinkingFormat` + compat 表 + 前置校验 | 仅 `kimi-k2.6` 特例 + 全局开关；降级去 thinking 范围窄 | **高优先借鉴** |
| 多模态 | 持久附件 + 确定性请求图片投影 + 字节/像素/数量预算 + 模态声明 + offload/Files API | 渲染层转 data URL/PDF part，无预算/模态权威 | **部分借鉴**：模态声明、预算、尺寸目标、错误前置；Files API/offload 后置 |
| 模型能力元数据 | 适配器 `resolveModel`/`prepareCall`；`LlmResolvedModelInfo`；目录建议性；provider 失败隔离 | 渲染层推断（125+ 库 + 模糊）；主进程只看请求字段 | **高优先借鉴**：主进程拥有元数据 + 显式字段 + 默认文本；不必上异步 `resolveModel`/HMR 代际绑定 |
| 模型发现 | 按协议鉴权/路径；4 MiB 上限；`data`/`models` 解析；候选不存储；凭据门控；缓存 | 候选路径 + Bearer；无上限/缓存/门控；解析三种格式 | **可借鉴** 协议感知、边界、候选元数据归一化、缓存（可选） |
| 错误/重试 | 稳定 code + `LlmFailure`（status/requestId/retryAfter）+ 策略化重试（normal 5 次/退避/Retry-After）+ 空响应错误 + 上下文溢出规范码 | 字符串错误 + 正则分类 + 无重试；降级阶梯 3 次 | **高优先借鉴**：错误码、请求 ID、重试策略（步骤边界、有界）、空响应/上下文错误 |
| 扩展性 | Cordis 插件、适配器注册、配置层、HMR、waterfall | 无插件体系；单体 settings | **不照搬**；保留简单适配器注册表即可，插件化后置/单独评估 |
| 账号/OAuth/云厂商 | DeepSeek 账号、pi-ai 登录、Bedrock/Vertex/Azure | 仅 API Key | **不适用/后置**（个人桌面客户端以自定义 OpenAI 兼容端点为主） |

### 2.3 差距清单（按影响排序）

| # | 差距 | 影响 | 严重度 |
|---|---|---|---|
| G1 | 协议单一且「格式转换」在渲染层，原生协议实际不可用 | 无法直接接 Anthropic/Gemini/Responses 协议；现有 converter 有误导性 | 高 |
| G2 | 模型能力/上下文/输出上限由渲染层推断与传递，主进程无权威元数据 | 新模型误判（tools/vision/reasoning/context）；预算与请求参数不可靠；伪造/陈旧 renderer 值影响行为（安全边界虽不越权但功能错） | 高 |
| G3 | 思考参数硬编码（仅 kimi-k2.6），无推理等级/关闭语义/网关 `thinkingFormat` | 大量推理模型无法正确开启/关闭思考，或开关无效；降级「去 thinking」多数模型不触发 | 高 |
| G4 | 无结构化错误码/请求 ID/Retry-After；无空响应检测；无步骤级重试 | 用户只看到长串错误；限流/超时/5xx 直接失败；诊断与自动化重试困难 | 高 |
| G5 | 网关兼容开关缺失（`maxTokensField`、`developer` 角色、`requiresReasoningContentOnAssistantMessages`、`requiresToolResultName` 等） | 部分 OpenAI 兼容网关每个请求都 400，只能靠模糊降级 | 高 |
| G6 | 模型发现不区分协议、只 Bearer、无响应上限/缓存/凭据门控；测试连接请求固定 | 非 OpenAI 兼容或特殊网关获取列表失败；大响应风险；重复探测 | 中 |
| G7 | 凭据/配置契约：导出明文密钥、provider 字段无白名单、无环境引用后备 | 密钥可能被导出文件泄露；未来新字段可能被渲染层注入 | 中（v2.1 可先修） |
| G8 | 多模态无主进程投影/预算/权威模态 | 图片过大或模型不支持时请求失败，PDF part 兼容性差；token 估算偏差 | 中 |
| G9 | 无请求头/组织/项目/代理/单 provider 超时配置 | 企业网关/代理场景难接入 | 中 |
| G10 | 模型目录只有扁平 `allModels`，无模型级覆盖/默认输出/输入模态/推理等级 | UI 能力卡片与实际请求能力脱节 | 中 |
| G11 | 请求体不变量与兼容性冲突：固定 `system`、固定 `max_tokens` 字段名、固定不发送 `stream` | 部分网关要求 `developer` 或 `max_completion_tokens`；需 compat 开关而非改默认不变量 | 中 |
| G12 | 无插件/扩展点 | 新增协议/自定义端点需改核心代码 | 低（本期不需要插件化） |

---

## 3. 优化建议与落点

### 3.1 目标架构（在 chat-in-one 现有约束内）

不引入框架/打包器、不引入重型 LLM SDK（是否引入 `pi-ai` 见 §4「单独评估」）。在主进程新增薄层 `src/js/main/llm/`，沿用 CommonJS：

```
src/js/main/llm/
  errors.js          LlmError / LlmFailure / 稳定 code 常量 / HTTP/传输/带内错误分类
  providerSchema.js  provider profile 字段白名单、校验、协议默认值、compat 白名单、ID 不可变
  capabilities.js    从 store 的 provider.allModels（规范化模型条目）解析
                     resolveModelInfo(provider, model) → { contextWindow?, maxOutputTokens?,
                     inputModalities, reasoningEfforts, defaultEffort?, compat, defaults }
  credentials.js     resolveProviderCredentials(providerId) → { apiKey, source }；
                     stored safeStorage 或 apiKeyEnv（仅主进程读 env）；永不回传渲染层
  adapters/
    registry.js      protocol → adapter；默认 openai-completions
    openaiCompletions.js  buildBody + parseStream（复用/搬迁 modelTransport 的 SSE/JSON 解析）
    openaiResponses.js    （v2.2 P1 可选）
    anthropicMessages.js  （v2.2 P1 可选）
  discovery.js       协议感知的 listModels(profile, signal)：URL/鉴权/解析/4MiB 上限/候选归一化
  retry.js           策略解析与步骤级重试执行（normal/always 子集；退避 + Retry-After）
```

现有模块调整：

- `providerCompat.js`：保留工具调用归一化、`flattenTranscriptForPlainChat`、降级阶梯（改为调用 `llm/errors.js` 的 code 分类）、`agentModelSupport`；把请求体拼装迁移到 `adapters/openaiCompletions.js`（`buildRequestBody` 保留为兼容导出，内部转调）。
- `modelTransport.js`：保留 `withAbort`/`withReadTimeout`/`createStreamEmitter`/`fetchRoundWithFallback` 等传输原语；`consumeResponse` 的 OpenAI 解析逻辑迁入 `adapters/openaiCompletions.js`（或由适配器调用其导出的解析器），确保现有流式回归测试（`stream.test.js`/`stream-regressions.test.js` 等）有明确落点。
- `network.js`：保留兼容候选 URL 生成给 `openai-completions` 的「短 endpoint」用户；新适配器使用确定性 `baseURL + 协议路径`（参考 DSH 的 `listingUrl`/请求 URL 规则）；新增 URL 构造可单测。
- `loop.js`：请求构建改走 `llm/adapters` + `capabilities.resolveModelInfo` + `chat.reasoningEffort`；失败处理读 `LlmFailure`；重试调用 `llm/retry`（仅在未产生可见输出/工具调用前）；run JSONL 记录失败码/请求 ID/重试次数/usage 分桶。
- `ipc.js` / `preload.js`：`save-settings` 对 providers 做白名单/校验；`fetch-provider-models`/`test-provider-connection` 按 provider profile + 协议适配器；新增 `test-provider-connection` 返回结构化失败码；导出默认去密钥。
- `store.js`：`initStore` 规范化 provider 字段（保留旧字段，不重写历史数据）；凭据仍 `protectApiKey`；可新增可选 `apiKeyEnv`（主进程读环境变量，不落盘值）。
- 渲染层：`settings.js` 服务商详情加「协议（默认 OpenAI Chat Completions）」、模型行加「上下文/最大输出/输入类型/推理等级」、可选「高级兼容」折叠区；`modelParameters.js` 去除 `kimi-k2.6` 特例（由主进程适配器按模型配置生成），保留共享校验；`messageFormatConverter.js` 退居兼容/附件辅助或由主进程接管，不再作为主请求路径的格式层；`requests.js`/`agent.js` 不再由渲染层推断能力作为唯一来源（可继续作为 UI 预检提示，但主进程用 store 元数据）。

### 3.2 分主题建议（含落点、优先级、工作量、风险）

#### A. 凭据与 provider 配置契约（v2.1 可先做，1–2 人日）

- **字段白名单与规范化**（`ipc.js:save-settings`、新 `llm/providerSchema.js`）：只接受 `id,name,endpoint,apiKey,protocol,allModels,visibleModels,models,apiKeyEnv,compat,defaults` 等已声明字段；丢弃/拒绝未知字段；`protocol` 白名单（v2.1 仅 `openai-completions`，v2.2 扩展）；`id` 不可变（已存在 provider 的 id 不可改，改 id 视为新建）；`name` 长度/控制字符校验；`endpoint` 继续 `normalizeHttpEndpoint`；`allModels` 按模型 schema 校验（见 C）。
- **导出默认不含密钥**（`ipc.js:export-providers-to-file`、`settings.js:exportProviders`）：默认导出时移除 `apiKey`（或输出 `apiKeyEnv` 引用名/占位符）；如确需导出密钥，增加显式勾选 + 二次确认 + 文案警告（「导出文件将包含明文 API Key」），且不要把 `__MASKED__` 静默解析写入。
- **凭据引用/环境后备**（`llm/credentials.js`）：provider 可选 `apiKeyEnv`（如 `OPENAI_API_KEY`，主进程校验为合法环境变量名）；解析顺序：已保存加密 key > `apiKeyEnv` 指向的环境变量；两者皆无 → `MISSING_CREDENTIAL`；格式异常 → `INVALID_CREDENTIAL`。渲染层 `get-settings` 只返回 `hasKey`/掩码（保留现有 `__MASKED__` 兼容），永不返回明文/密文。
- **草稿 key 规则**：`test-provider-connection`/`fetch-provider-models` 仅允许使用本次表单输入的草稿 key（未保存不落盘）或已保存 key（由主进程按 providerId 取，要求 endpoint 同源/完全匹配）；保持现状语义，补测试。
- **风险**：低；注意兼容旧导出文件导入、旧 provider 缺字段默认值、现有测试对 `save-settings` 返回与字段的断言。

#### B. 模型能力声明与元数据主进程化（v2.2 P0，2–3 人日）

- **模型条目 schema**（存于 `provider.allModels` JSON，兼容旧条目；新增字段均可选）：
  ```jsonc
  {
    "id": "deepseek-v4-pro",
    "name": "DeepSeek V4 Pro",
    "contextWindow": 1048576,
    "maxOutputTokens": 128000,
    "inputModalities": ["text"],            // 缺省视为 ["text"]；显式 [] 非法
    "reasoningEfforts": { "off": "", "low": "low", "high": "high", "max": "max" }, // 缺省=未声明
    "compat": { "thinkingFormat": "deepseek", "maxTokensField": "max_tokens" },
    "defaultEffort": "high",
    "capabilities": { "tools": true, "vision": false, "reasoning": true }, // 可由 UI/探测写入，但主进程以此为准
    "supportedParameters": ["temperature", "top_p", "max_tokens"]
  }
  ```
  兼容旧字段：`context_window`/`context_length`/`max_input_tokens`/`top_provider.max_completion_tokens`/`architecture.input_modalities` 等读取时归一化（复用 `modelParameters.getModelParameterInfo` 的候选逻辑），写回统一新字段；旧 `visibleModels` 仍决定选择器目录。
- **主进程权威解析**（新 `llm/capabilities.js`）：`resolveModelInfo(providerId, modelName)` 从 store 的 provider 读取模型条目，输出 `{contextWindow?, maxOutputTokens?, inputModalities, reasoningEfforts, defaultEffort?, compat, capabilities}`；**模型不在目录/未声明字段时默认 `[text]`、能力未知（不默认 tools=true）**，与 DSH 的「欠声明优先」一致。请求不再信任渲染层传入的 `modelCapabilities`/`contextWindowTokens`（可保留为 UI 预检提示，但 loop 以主进程解析为准；若目录无该模型且渲染层有提示，可发 notice 提示用户补全模型元数据）。
- **渲染层模型编辑 UI**（`settings.js` 模型行详情）：在现有能力卡片（上下文/输出上限/输入类型只读）基础上改为可编辑：上下文窗口、最大输出 token、输入类型（文本/图片复选框）、推理等级（行编辑：档位→发送值、支持 off）、默认等级、工具支持开关；保留「获取可用模型」回填的候选元数据。
- **`modelParameters.js`**：继续作为共享参数校验器（temperature/top_p/max_tokens）；`getStoredModelCapabilities` 改为优先读模型条目的 `inputModalities`/`capabilities`，仅缺省时回退到 125+ 库（并标注 `capabilitiesSource:'inferred'`）；长期可把 125+ 库保留为 UI 建议，不作为主进程事实。
- **风险**：中；旧 `provider.allModels` 数据格式兼容；`modelParameters.js` 被主进程 `require`，修改需保证 UMD 与现有测试不变；能力默认值变化会影响 M4 降级阶梯与工具注入（需更新 `agentModelSupport`/降级测试）。

#### C. 推理 / 思考参数与网关兼容（v2.2 P0，3–4 人日）

- **移除硬编码特例**：`modelParameters.buildSamplingRequestConfig` 中的 `kimi-k2.6 → thinking:{type:'enabled'}` 迁出到主进程适配器的「思考参数构造」，按模型条目的 `reasoningEfforts` + `compat.thinkingFormat` 生成：
  - `openai-completions` 默认不发推理字段；`thinkingFormat:'deepseek'` 时，选择等级 ≠ off 发 `thinking:{type:'enabled'}`（及 `reasoning_effort` 若映射存在），off 发 `thinking:{type:'disabled'}`；`qwen`/`zai`/`qwen-chat-template`/`openrouter` 等按各自字段映射（参照 DSH 的 `compat` 语义，具体字段表在实现时对照 pi-ai/网关文档验证，先支持 `deepseek` 与 `reasoning_effort` 通用映射）。
  - 通用：若模型声明 `reasoningEfforts` 且所选等级有值，发 `reasoning_effort: <value>`（或适配器映射的字段）；未声明则不发推理参数，由端点默认。
  - `off`：仅当模型声明支持 `off` 才可选；`openai-completions` 无 `thinkingFormat` 时 off 不发送字段（与 DSH 一致）；模型不支持 off 时 UI 不提供 off，主进程对非法值返回 `UNSUPPORTED_REASONING_EFFORT`（网络 I/O 前）。
- **会话/请求字段**：保留 `enableThinking` 兼容（`false` 且模型支持 off → 选 off；不支持则不发/提示）；新增 `chat.reasoningEffort`（或 `chat.thinkingEffort`）存所选等级；模型切换时按 `modelParameterOverrides` 类似方式恢复默认；请求体传 `reasoningEffort` 给主进程，由主进程按模型元数据校验。
- **工具续轮 reasoning 回传**：把 `ECHO_REASONING_MODELS` 空集合替换为模型条目 `compat.requiresReasoningContentOnAssistantMessages`（或 `echoReasoning` 布尔）；默认关闭，逐模型配置；开启后 `assistantToolCallsMessage` 带 `reasoning_content`（已有逻辑）。
- **网关 compat 扩展**（`provider.compat` / 模型 `compat`，主进程白名单）：
  - `maxTokensField`：`max_tokens`（默认）或 `max_completion_tokens`；**仅在用户显式设置输出上限时生效**，保持「默认不发输出上限」不变量；若后续允许模型默认输出上限，另议。
  - `systemRole` / `supportsDeveloperRole`：默认 `system`；可选 `developer`（OpenAI 新模型/网关要求时）。
  - `requiresReasoningContentOnAssistantMessages`、`requiresToolResultName`、`requiresAssistantAfterToolResult`、`requiresNonNullAssistantContent`、`requiresThinkingAsText`、`supportsStrictTools`、`supportsParallelToolCalls`（若使用）等按需加入；不追求一次覆盖 DSH 全部 30+ 开关。
  - `thinkingFormat`（`deepseek`、`reasoning_effort` 通用、`qwen`、`zai` 等按实际需求）。
- **降级阶梯调整**（`loop.js:699-770`）：`hasThinking` 判断改为「本次请求实际带了任一思考参数」；新增对 `maxTokensField`/`systemRole` 的兼容重试是否纳入阶梯（建议：配置错误优先显式 compat 解决；降级阶梯仍保留 tools/thinking/tool_choice 三条，避免无限重试）。`classifyProviderError` 改用 `llm/errors.js` 的 `code/param` 结构，不再只靠整段文本正则；保留原有中文错误提示与降级 notice。
- **风险**：高；会影响现有请求体断言测试（`stream*.test.js`、`agent-compat.test.js`、`agent-v2*`、`renderer-regressions` 等）与 `buildSamplingRequestConfig` 测试；需保留「默认不发 thinking/输出上限/stream」不变量；各网关字段差异需按模型实测/兼容表管理。

#### D. 错误码、诊断信息与重试（v2.2 P0，2–3 人日）

- **统一错误类型**（新 `llm/errors.js`）：
  ```js
  class LlmError extends Error {
    constructor(message, code, failure = {}) { super(message); this.name = 'LlmError'; this.code = code; this.failure = { message, code, ...failure }; }
  }
  ```
  `failure` 字段：`code`（稳定码）、`status`、`requestId`、`providerRetryAfterMs`、`url`、`param`、`providerMessage`（截断）、`retryable`（由策略判断，不写死）。错误码采用 DSH 子集：`AUTH`、`QUOTA`、`RATE_LIMIT`、`INVALID_REQUEST`、`SERVER`、`CONTEXT_WINDOW_EXCEEDED`、`EMPTY_RESPONSE`、`INVALID_TOOL_ARGUMENTS`、`MALFORMED_RESPONSE`、`STREAM_CLOSED`、`TIMEOUT`、`TRANSPORT`、`MISSING_CREDENTIAL`、`INVALID_CREDENTIAL`、`UNKNOWN_MODEL`、`UNSUPPORTED_OPTION`、`UNSUPPORTED_REASONING_EFFORT`、`UNSUPPORTED_CONTENT`、`CONTENT_REFUSED`、`DISCOVERY_FAILED`、`DISCOVERY_UNSUPPORTED`、`ABORTED`、`UNKNOWN`，其余 `HTTP_<status>`。
- **捕获位置**（`modelTransport.js` / `adapters/openaiCompletions.js`）：HTTP 非 2xx 读 `x-request-id`/`request-id`、`retry-after-ms`/`retry-after`；解析错误 body 的 `error.code/type/param/message` 保留结构化字段；传输层错误分类 `TIMEOUT`/`TRANSPORT`；SSE/JSON 解析失败 `MALFORMED_RESPONSE`；提前断开 `STREAM_CLOSED`；终止 `stop` 但无内容块 → `EMPTY_RESPONSE`；上下文溢出识别（复用 `classifyProviderError` 的 context 正则 + code）→ `CONTEXT_WINDOW_EXCEEDED`；`invalid tool arguments`（如模型返回非 JSON 工具参数）保持 loop 回填模型继续，不升级为 provider 错误（与 DSH 不同，保留 chat-in-one 现有「回填模型自行修正」行为，作为可选改进）。
- **重试执行**（新 `llm/retry.js`，在 `loop.js` 单步请求处）：仅在**本次尝试尚未产生可见文本/推理/工具调用**且未发生工具副作用时重试；默认最多 2 次（可配置 0–5），可重试 code：`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`、`EMPTY_RESPONSE`、`STREAM_CLOSED`（`MALFORMED_RESPONSE` 视情况）；退避 500ms 起、指数增长、上限 10s、±10% 抖动；提供方 `providerRetryAfterMs` 在边界内优先；`AbortSignal` 可中断等待；每次重试写入 run JSONL `type:'retry'` 记录（`{step, attempt, code, delayMs, providerRetryAfterMs}`），并发出 `agent-notice{code:'provider_retry'}`（不刷屏，每步每 code 一次）；重试耗尽后抛 `LlmError` 进入 `stream-error`（带 `code/requestId/status/retryable` 给渲染层展示）。注意与 M4 降级阶梯的顺序：先做同请求重试，仍失败且属于工具/思考/choice 兼容类错误才走降级阶梯；降级阶梯每步最多 3 次尝试保持。
- **诊断展示**：`stream-error` 与 run 记录带 `{code, status, requestId, providerId, modelName, endpointHost, attempts, retryable}`；`AgentUi` 错误卡片展示中文摘要 + 「复制诊断信息」（脱敏，不含 key/完整 endpoint query）；`agentModelSupport`/run 索引可按 code 过滤。
- **风险**：中；重试可能重复计费，必须有界且仅在无可见输出前；与现有降级阶梯的尝试计数需合并管理；现有测试断言 `stream-error` 形状/错误字符串需更新并登记。

#### E. 协议适配层（v2.2 P0 抽取 + P1 扩展，3–4 人日基础 + 每协议 3–5 人日）

- **v2.2 P0：抽 `openai-completions` 适配器**：`adapters/registry.js` 按 `provider.protocol`（默认 `openai-completions`）分派；`openaiCompletions.js` 拥有 URL 构造、请求头、body 构造（含 compat）、SSE/JSON 解析、`tool_calls` 归一化、`usage` 映射、错误分类；`modelTransport.js` 只留通用传输/超时/abort/合帧原语。产出与现有行为逐字节等价（除新增 compat/推理字段），保证现有流式回归测试和 Agent E2E 全部原样通过。
- **P1：`openai-responses` 与 `anthropic-messages`**：
  - `openai-responses`：`/responses` 路径、`input` 消息结构、`developer` 角色（compat 控制）、`max_output_tokens`、`reasoning.effort`、`response.completed` 事件、`previous_response_id`/replayState（可选）；成本约 3–4 人日（不含 replay）。
  - `anthropic-messages`：`/v1/messages`、`x-api-key` + `anthropic-version`、`system` 顶层、`content` 块（text/thinking/tool_use/tool_result/image）、`max_tokens` 必填（默认值策略）、SSE 事件（`message_start`/`content_block_delta`/`message_delta`/`message_stop`）、`thinking` 配置、工具结果 role 映射；成本约 4–5 人日；注意 `max_tokens` 必填与 chat-in-one「默认不发输出上限」不变量的冲突——仅在协议要求时使用模型元数据 `maxOutputTokens`/默认值并在 UI/文档说明（或仅对 Anthropic 协议填必需字段）。
  - `google-generative-ai`：P2/后置（3–5 人日）；`generateContent`/`streamGenerateContent`、`systemInstruction`、`contents[].parts`（text/inlineData/functionCall/functionResponse）、`generationConfig`、`thinkingConfig`。
- **UI**：服务商详情加「API 协议」选择（默认 OpenAI Chat Completions；已启用协议才显示）；切换协议时提示模型目录/兼容开关需重配。
- **风险**：高；每种协议的流式/工具/图片/思考差异大，必须按协议写独立单测与回环夹具；不要用现有渲染层 `messageFormatConverter` 冒充原生协议支持（该文件应标注 legacy 或改造为协议无关的附件预处理）。

#### F. 模型发现与测试连接（v2.2 P1，2–3 人日）

- **协议感知发现**（新 `llm/discovery.js`，`ipc.js:fetch-provider-models` 调用）：按 `provider.protocol` 生成 URL 与鉴权头（OpenAI 两种：`GET {baseURL}/models` + Bearer；Anthropic：`x-api-key` + `anthropic-version` + `GET {root}/v1/models?limit=1000`；Gemini：`x-goog-api-key` + `GET {baseURL}/models?pageSize=1000`）；响应体上限 4 MiB（先查 content-length 再按累计读取）；解析 `data` 数组 / `models` 对象（含键名规则）/ Gemini `models` 数组；归一化 `{id,name,contextWindow,maxOutputTokens}`；候选不落盘；保持现有已配置模型；缺少必需凭据时返回 `{ok:true, models:[]}` 并附 `code:'MISSING_CREDENTIAL'`（设置入口仍可编辑），凭据格式错误返回错误；表单草稿 key 可用但仅本次请求。
- **缓存（可选）**：主进程内存缓存 `{endpointHash+keyHash+protocol}` → `{models, fetchedAt}`，TTL 10 分钟，仅对显式「刷新/获取」或后台刷新使用；不持久化 key；失败保留旧缓存并标记 stale（参考 DSH 官方列表）；v2.2 可先不做自动刷新，只做手动按钮 + 可选 TTL 缓存。
- **测试连接**：按协议构造最小有效请求（不再固定 `stream:false, temperature:0, max_tokens:1`；OpenAI 兼容可保持 `max_tokens:1` 但改用模型元数据/兼容字段，Anthropic 必须给 `max_tokens` 等）；返回结构化 `{ok, code?, status?, requestId?, latencyMs, model, usage?}`；渲染层显示 code + 可复制诊断。
- **风险**：中；端点 URL 归一化需防误拼；响应大小/超时；发现请求不应携带推理参数；避免把草稿 key 落盘或写日志。

#### G. 多模态与附件（v2.2 P1/P2，2–4 人日）

- **权威输入模态**：主进程按模型条目 `inputModalities` 判断是否接受图片/文件；渲染层仅做附件读取/预览与提前提示；主进程在构造请求前拒绝超模态附件并给 `UNSUPPORTED_CONTENT`/中文提示（与现有 `getStoredModelCapabilities` 预检重复但以主进程为准）。
- **图片投影（主进程）**：对 data URL 图片按模型/路由预算做尺寸/字节目标（可先实现简化版：最大边长/总像素/单图字节上限；不引入 sharp 等重依赖，可用 Electron `nativeImage` 或 canvas? 主进程无 canvas；`nativeImage.createFromDataURL(...).resize(...).toJPEG(...)` 可用且无新依赖）；超预算的旧图片替换为文本占位符（后续再做 offload 持久化）；图片 token 估算可按固定公式/保守估算纳入 `textBudget`。
- **PDF/文件**：当前 `{type:'file', file:{...}}` 只适用于 Responses/部分网关；OpenAI Chat Completions 多数不认 PDF。建议 v2.2 明确：文本附件保持文本内联；图片按模态投影；PDF 在 OpenAI 兼容协议下明确提示不支持或提取文本（若已有依赖可做）；Files API/上传复用/图片 offload 后置 P2。
- **风险**：中；`nativeImage` 编码耗时/尺寸差异需测试；保持附件原文不丢（只影响请求投影）。

#### H. 模型目录/目录化与预设（v2.2 P2，可选）

- 内置 provider 预设（DeepSeek、OpenAI、Anthropic、Gemini、通义千问、Moonshot/Kimi、智谱、OpenRouter 等）：仅作为「添加服务商」时的默认 `endpoint/protocol/默认模型/鉴权方式` 建议，可编辑；不内置任何密钥；避免维护 125+ 静态能力库作为事实（保留为建议）。
- 模型目录排序、复制、删除、搜索等沿用现有 UI；新增字段与兼容校验。

#### I. 可观测性与诊断（v2.2 P1，并入 D 包）

- run JSONL 增字段：`provider`（id/protocol/endpoint host）、`requestId`、`failure{code,status,message截断}`、`retry{attempt,code,delayMs}`、`usage` 分桶（input/output/cacheRead/cacheWrite/reasoning）；`stream-end` 带累计 usage 分桶；`get-agent-run`/`list-agent-runs` 可返回失败码。
- 日志脱敏：不打印 API Key、Authorization、完整请求头；错误 body 截断并脱敏；诊断信息可复制但默认不含敏感字段。

### 3.3 优先级与工作量总表

| 编号 | 工作包 | 优先级 | 人日 | 风险 |
|---|---|---|---:|---|
| S1 | 凭据/配置契约加固：save-settings 字段白名单、导出默认去密钥、provider ID 不可变、错误脱敏 | **v2.1**（可独立先上） | 1–2 | 低 |
| A1 | 抽 `llm/` 薄层 + `openai-completions` 适配器（行为等价） | v2.2 P0 | 3–4 | 中高 |
| C1 | 模型元数据 schema + 主进程能力解析 + UI 编辑（上下文/输出/模态/推理等级） | v2.2 P0 | 2–3 | 中 |
| C2 | 推理等级/`off`/`reasoningEffort` 会话字段 + 移除 kimi 硬编码 + `echoReasoning` 模型化 | v2.2 P0 | 2–3 | 中高 |
| C3 | 网关 compat 开关（maxTokensField/systemRole/requiresReasoningContent 等）+ 适配器应用 | v2.2 P0/P1 | 1–2 | 中 |
| D1 | 错误码/LlmFailure/requestId/Retry-After + 步骤级重试 + run 记录/UI 诊断 | v2.2 P0 | 2–3 | 中 |
| F1 | 协议感知模型发现（URL/鉴权/解析/4MiB/凭据门控）+ 测试连接结构化 | v2.2 P1 | 2–3 | 中 |
| A2 | `openai-responses` 适配器 | v2.2 P1 | 3–4 | 高 |
| A3 | `anthropic-messages` 适配器 | v2.2 P1 | 4–5 | 高 |
| G1 | 主进程图片投影（模态校验/尺寸字节预算/占位符）+ PDF 策略 | v2.2 P1/P2 | 2–4 | 中 |
| T1 | 单元/回归/回环 E2E 更新与新增（含现有流式回归迁移落点） | 贯穿 | 3–5 | 中 |
| **v2.2 核心合计**（S1+A1+C1+C2+C3+D1+T1） | | | **15–25** | |
| **含 P1**（+F1+A2+A3+G1） | | | **26–42** | |
| A4 | `google-generative-ai` 适配器 | 后置 P2 | 3–5 | 高 |
| G2 | Files API 上传/图片 offload/PDF 原生文件输入 | 后置 P2 | 5–8 | 高 |
| P2 | provider 预设、模型目录刷新/后台更新、回放签名/replayState、tool-update 兼容、插件化 | 后置 | 按需 | 中高 |

> 估算为单人净开发，含单测但不含完整 E2E 重写；若只做「自定义 OpenAI 兼容端点体验提升」，最小组合为 S1 + A1 + C1 + C2 + D1（约 10–15 人日）。

### 3.4 落地顺序建议

1. **v2.1 补丁（可与 v2.1 工作区化并行/随后）**：S1（凭据/字段白名单/导出密钥/错误脱敏）；不改请求路径，低风险。
2. **v2.2 M1（基础）**：A1（抽适配器 + openai-completions 等价）→ C1（元数据主进程化）→ D1（错误码/重试/诊断）。验收：现有 `npm test`、`test:electron`、`test:agent`、`test:stress` 全绿，新增元数据/错误/重试单测。
3. **v2.2 M2（推理与网关兼容）**：C2 + C3（reasoningEfforts、off、compat 开关、去 kimi 硬编码）；验收：各 thinking 格式与 compat 请求体单测、降级阶梯回归。
4. **v2.2 M3（发现与多模态基础）**：F1 + G1；验收：发现夹具（OpenAI/Anthropic/Gemini 响应格式、4MiB 上限、凭据门控）、图片投影单测。
5. **v2.2 M4（可选原生协议）**：A2（Responses）→ A3（Anthropic）；每种协议独立夹具与真实服务商手工矩阵；A4/G2 后置评估。

---

## 4. 「抄设计不抄代码」清单

### 4.1 可直接落地的设计（不引入 DSH 代码/依赖）

| 设计 | DSH 出处 | chat-in-one 落点 | 备注 |
|---|---|---|---|
| Provider profile 字段化 + 模型条目 schema（上下文/输出/输入模态/推理等级/compat） | `dsh-llm-pi-ai/src/config.ts`、`catalog.ts` | `store.js` + `llm/providerSchema.js` + `settings.js` 模型编辑 | 保留现有 provider 数组与 UI，不改成 Cordis 配置层 |
| 凭据引用 `apiKeyEnv` / 主进程按请求解析 / 渲染层只写不读 | `reference/subsystems/credentials.md`、`guide/providers.md` | `llm/credentials.js`、`store.js`、`ipc.js:save-settings/get-settings` | 继续用 safeStorage 存值；env 仅主进程读；可选 |
| 导出不泄密（导出配置不默认含密钥） | `guide/providers.md` 写只读/掩码语义 | `ipc.js:export-providers-to-file`、`settings.js` | 显式二次确认才导出 key，或永不导出 |
| 稳定错误码 + `LlmFailure{status,requestId,providerRetryAfterMs}` | `dsh-llm/src/error.ts`、`llm-streaming.md` | `llm/errors.js`、`modelTransport.js`、`ipc.js` | 捕获 `x-request-id`/`request-id`、`retry-after*` |
| 步骤级重试策略（有界、退避、抖动、Retry-After、仅无可见输出前） | `dsh-llm-retry/README.zh.md` | `llm/retry.js` + `loop.js` | 默认 2 次（比 DSH 5 次保守），不引入 always 无上限 |
| 空响应 = `EMPTY_RESPONSE` 可重试；上下文溢出 = `CONTEXT_WINDOW_EXCEEDED` | `dsh-llm-pi-ai/src/stream.ts`、`llm/src/error.ts` | 适配器/错误分类、loop | 避免空回答静默成功 |
| 模型级 `reasoningEfforts` 映射与 `off` 语义、前置校验 `UNSUPPORTED_REASONING_EFFORT` | `guide/providers.md`、`config.ts` | `llm/capabilities.js`、`openaiCompletions.js`、`settings.js` | 支持 `reasoning_effort` 通用 + `thinkingFormat:deepseek` 起步 |
| 网关 `compat` 开关（`maxTokensField`、`systemRole/developer`、`requiresReasoningContentOnAssistantMessages` 等） | `config.ts`、`guide/providers.md` | provider/模型 `compat` + 适配器 | 按实际网关需求逐步加，不全抄 30+ 项 |
| 模型能力/模态「默认文本、未声明即未知、欠声明优先」 | `config.ts` `DEFAULT_INPUT`、`guide/providers.md` | `llm/capabilities.js`、`requests.js` 预检 | 取代「名称库 + 默认 tools=true」作为主进程事实 |
| 协议感知发现 + 4MiB 响应上限 + 候选不存储 + 凭据门控 + 归一化 | `discovery.ts`、`adapter.ts` | `llm/discovery.js`、`ipc.js:fetch-provider-models` | 先 OpenAI 兼容 + Anthropic/Gemini 发现 |
| 官方列表缓存/失败回退/按端点+key 哈希 | `dsh-llm-deepseek-api-key/README.zh.md` | `llm/discovery.js`（可选） | 内存缓存、不持久化 key |
| Provider 失败隔离（一个 provider 目录失败不影响其他） | `llm-streaming.md` ModelCatalog | 设置/模型目录 | 可随 C1 一起做 |
| 流式事件顺序约束（usage 在 finish 前、finish 后无 chunk） | `llm-streaming.md` | `modelTransport.js`/适配器 | 现有解析基本满足，补边界测试 |
| 不把原生协议伪装成可用（不支持则显式报错/引导手填/降级） | `guide/providers.md` | `settings.js`、`llm/adapters` | 清理 `messageFormatConverter` 的误导性「原生转换」 |

### 4.2 需要单独评估的设计/能力

| 项目 | 评估点 |
|---|---|
| 引入 `pi-ai` 或其它 LLM SDK | DSH 的 4 协议/目录/兼容能力很大程度来自 `@earendil-works/pi-ai`；chat-in-one 约束「无重型依赖/无打包器」，引入 SDK 会增加体积、Node/ESM 兼容（当前 CommonJS）与升级维护成本；建议 v2.2 先自研薄适配器（OpenAI Completions + 可选 Responses/Anthropic），若后续要全协议再单独评估是否引入 pi-ai |
| Cordis 插件/适配器注册表/HMR/waterfall | 架构收益大但复杂度高；chat-in-one 可只做静态 `protocol → adapter` 映射；插件化扩展模型留 P2/单独项目 |
| 4 种原生协议全量支持 | 先做 OpenAI Completions 等价，再按用户需求选 Responses/Anthropic；Gemini/云厂商（Bedrock/Vertex/Azure）后置 |
| OAuth/账号登录（DeepSeek 账号、pi-ai 登录） | chat-in-one 目前只有 API Key；OAuth 涉及回调/刷新/跨进程锁/凭据记录，单独评估 |
| Files API/图片 offload/compaction 集成 | 依赖附件存储与上下文压缩改造；先做请求侧图片预算/占位符，Files API 后置 |
| `replayState`/思考签名/Responses previous_response_id | 需要持久消息带适配器私有元数据与跨轮校验；chat-in-one 现有消息模型无此字段；先做 `requiresReasoningContentOnAssistantMessages` 布尔回传，签名后置 |
| `toolUpdate` 中途工具变化 / Anthropic beta | 当前 chat-in-one 每步发送完整工具列表，无中途增删工具；不需要 |
| always 重试模式 / 无上限重试 | 成本不可控；不建议在桌面客户端提供，保留有界 normal 模式 |
| YAML 凭据文件 `.credentials.yaml` | chat-in-one 已有 safeStorage 加密 config.json；无需换 YAML；可借鉴「引用/env 后备/只写描述符」 |
| 应用归属 `User-Agent` / 请求扩展头 | 可加简单 `User-Agent: chat-in-one/<version>`；DeepSeek 专用扩展头/会话日志上传不适用 |

---

## 5. 风险与测试影响

- **请求体不变量**：现有测试（`test/unit/stream*.test.js`、`agent-compat.test.js`、`agent-v2-acceptance.test.js`、`agent-v2-phase-b-acceptance.test.js`、`test/electron/agent-loop.cjs` 等）钉住：不发送 `stream`/`stream_options`、默认不发送输出上限、`tool_choice` 降级、`kimi-k2.6` thinking 行为、降级阶梯尝试次数。改造时这些断言需按新契约更新并逐条登记 `docs/test-change-log-v2.2.md`，不能静默放宽。
- **兼容旧数据**：`settings.providers[].allModels` 是 JSON 字符串，旧条目字段名不统一；读取归一化、写回新 schema 时保留旧字段直到确认无回滚需求；不重写旧 provider 配置。
- **安全**：导出密钥是现存泄密面，S1 优先；新增 `apiKeyEnv` 只读主进程环境，不把值写入日志/导出/渲染层；新增 `headers`/`compat` 若开放给渲染层，需主进程白名单校验并禁止覆盖 `Authorization`/`Host`/`Cookie` 等敏感头（或 v2.2 不开放任意 headers）。
- **重试与计费**：重试可能重复计费；仅限无可见输出前、有界次数、可取消、记录审计；不要把降级阶梯和重试叠加成 3×N 次请求爆炸（统一 attempts 预算，建议单步总尝试 ≤ 4–5 次）。
- **原生协议**：各协议工具/图片/思考差异大，需按协议写回环夹具（SSE 分片、带内错误、usage 尾帧、工具参数分片）；不接入真实服务商自动测试，手工矩阵验收。
- **性能/依赖**：主进程图片投影避免引入新原生依赖（Electron `nativeImage` 足够做缩放/转码；若需要复杂格式再评估）；模型发现响应上限 4 MiB 防止内存峰值。
- **文档与界面**：`AGENTS.md`/`README.md` 需更新 provider 字段、协议、错误码与测试数量；设置页新增协议/兼容/推理等级后保持 220px 侧栏与现有深/浅主题。

---

## 6. 结论

DSH 值得 chat-in-one 借鉴的是**契约与边界**：配置只存凭据引用、模型能力由主进程/配置显式声明、协议适配器产出统一事件流、稳定错误码 + 步骤级重试、推理等级/`off`/网关 compat 显式化、模型发现按协议且带边界、默认文本模态与「欠声明优先」。不需要照搬 Cordis 插件框架、TypeScript/打包器、4 协议全量代码或 pi-ai 依赖。按 S1（v2.1 安全契约）→ v2.2 核心（适配器 seam + 元数据 + 错误/重试 + 推理/compat）→ 发现/多模态 → 可选原生协议的顺序推进，可在保持现有不变量与测试基线的前提下显著提升多服务商兼容性与可诊断性。
