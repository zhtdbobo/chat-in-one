# Agent v1 M4 实施说明

日期：2026-12-14 · 关联：`docs/agent-decisions-v1.md`、`docs/agent-upgrade-plan.md §3.10 / §8 M4`、`docs/reviews/agent-review.md` S8 / S18

## 完成内容

### 1. providerCompat 降级阶梯（S8）

- `providerCompat.classifyProviderError(error)`：只对 HTTP 400/422/501（或 `consumeResponse` 抛出的 `inBand` 错误帧）按文本/结构化 `error.code/param` 分类：`tool-choice-unsupported`（mention `tool_choice`）、`tools-unsupported`（mention `tools`/`function`/`function_call`）、`thinking-conflict`；鉴权/额度/限流与 `context length` 类明确归为 `other`/`context-length`，不触发降级；非工具 400 不重试。
- `loop.js` 每步最多 3 次尝试（`attemptsUsed <= 3`）：
  1. 请求已带 `thinking` 时，工具类错误先去掉 thinking（`enableThinking:false`）重试同一请求（保留 tools）；
  2. 错误专指 `tool_choice` 时只去掉 `tool_choice`（`buildRequestBody(includeToolChoice:false)`，保留 tools）；
  3. 仍失败 → 去掉 `tools` / `tool_choice` 并用 `providerCompat.flattenTranscriptForPlainChat(messages)` 扁平化 transcript（无 `role:'tool'`、无 `tool_calls`/`tool_call_id`）重试，成功则本次 run 终态 `degraded`、发出 `agent-notice{code:'model_degraded'}`；
  4. 仍失败 → 原错误走 `stream-error`。
- 只在本次尝试**没有输出任何文本/推理且没有收到 tool_calls** 时才允许重试（`attemptVisible`/`error.partialContent|partialReasoning|partialToolCalls`）；已流文本后报错直接 stream-error。
- `modelTransport.consumeResponse` 的 in-band `parsed.error` 现在附带 `inBand/body/errorCode/errorParam/partial*` 供分类；错误文案保持不变。
- `agentModelSupport`（主进程独占顶层 store key）：
  - 记录：`recordModelToolsUnsupported(store,{providerId,modelName,endpoint,reason,message})` → `{ '<providerId>|<modelName>': { tools:'unsupported', updatedAt, reason, message, endpoint } }`；
  - 读：`isModelToolsUnsupported(store,{...endpoint})`，端点（归一化）变更自动失效；
  - 清：`clearModelToolsSupport(store,{providerId?,modelName?}|{all:true})`，并新增 IPC `get-agent-model-support` / `reset-agent-model-support`（别名 `clear-agent-model-support`）与 preload `window.api.getAgentModelSupport()` / `resetAgentModelSupport(payload)`；`Agent.getModelSupport/resetModelSupport` 也可用；
  - 记忆命中时新 run 直接不带 tools（`degraded`，发 `model_degraded` notice）；`modelCapabilities.tools===false` 只发 `model_tools_maybe_unsupported` 警告，仍尝试一次（能力字段不作硬结论）。
- reasoning：`assistantToolCallsMessage(content,calls,{reasoning})` 可选带 `reasoning_content`；`ECHO_REASONING_MODELS`（默认空）经 `shouldEchoReasoning(model)` 开关，Agent 的 live 历史与 `buildTranscript(...,{echoReasoning:true})` 均支持；默认仍不回传。

### 2. messageFormatConverter / prepareMessagesForModel 工具消息透传

- `messageFormatConverter.js`：OpenAI 兼容格式（openai/azure/xai/perplexity/deepseek/qwen/ernie/hunyuan）的 `convertTo*Format` 都改为 `{ ...msg, content: contentArray }`，不再丢 `tool_calls/tool_call_id`；`assistant` 的 `content:null` 原样保留，`role:'tool'` 透传。原有图片 content 数组转换完全不变。
- 新增 `messagesHaveToolProtocol(messages)`、`providerSupportsToolMessages(providerId, endpoint)`；原生协议（anthropic/gemini/google）遇到工具协议消息抛 `Error`，`code='TOOLS_UNSUPPORTED_PROVIDER'`，普通消息仍正常转换（不误伤）。
- `requests.js` 的 `prepareMessagesForModel`（及 WithRefs）：`role:'tool'` 消息保留 `tool_call_id`/content 字符串，assistant `tool_calls` 保留数组并把 content 置 null/文本；其它消息路径不变。

### 3. test:stress Agent 长任务

- 新增 `test/electron/agent-stress.cjs`：真实 loopback HTTP，`handleAgentRequest` 50 步循环（第 5/15/25 步读大文件），第 50 步 SSE 流式 100,000 字符 + `STRESS-END`。
- 断言：50 次请求、50 步、steps JSON ≤64KB、run JSONL >100KB 且 <30MB、事件循环最大间隙 <2s、耗时 <100s；实测（2026-12-14）：`steps=50, requests=50, finalChars=100010, summaryBytes=56131, runFileChars=823737, elapsedMs≈1.3–1.5s, maxEventLoopGapMs≈41–45, heapMb≈16–19`。
- `package.json`：`test:stress` 改为依次运行 `long-text-stress.cjs` 与 `agent-stress.cjs`，另加 `test:agent-stress`。

### 4. 文档

- `AGENTS.md`：命令/测试数量（257 tests, 22 suites）、Agent 模块与数据流、agent 相关测试文件；
- `README.md`：新增「Agent 模式（v1）」说明、安全提示、已知限制与接受风险（run_command 非沙箱、普通聊天 MCP 零确认、fetch_url 外发残余、运行记录明文等），更新回归测试说明与数量。

## 测试结果

- `npm test`: 22 suites / 258 tests 全过（原 230 项无回归，含 M4 独立验收 10 项）
- `npm run test:electron`: 61 项通过
- `npm run test:agent`: main 33 项 + crash + verify 3 项，`{"passed":true}`
- `npm run test:stress`: long-text 8 项 + agent-stress 1 项通过
- `npm run pack`: 成功，生成 `dist/win-unpacked/`（electron-builder 26.15.3, electron 43.2.0 x64）

## 剩余风险 / 未完成

- 没有改动 `test/electron/agent-loop.cjs` / `test/unit/agent-m*-acceptance.test.js`（测试工程师文件）。
- `npm run pack` 以 electron-builder 实际运行结果为准；若环境缺 electron 下载缓存可能需要联网。
- 未实现「对话中重新尝试工具能力」的 UI 控件（已提供主进程 IPC + preload + `Agent.resetModelSupport` 入口供 UI 接线）。
- 其它 v1 接受风险沿用 `docs/agent-m2-notes.md`。
