# chat-in-one 纯 Agent 化方向技术评估

- 日期：2026-12-14 · 作者：架构师 · 性质：技术评估稿（只写评估，不改代码）
- 评估对象：放弃「聊天 / Agent 模式开关」，完全做成 Agent 客户端（Codex / DeepSeek Harness 风格），每条消息都走 Agent 循环
- 依据：`docs/agent-only-direction-product.md`（产品评估，并行）；v1.3.0 Agent 实现代码（工作区现存：`src/js/main/agent/*`、`src/js/agent.js`、`agentUi.js`、`requests.js`、`chat.js`、`stream.js`）；`docs/agent-decisions-v1.md`
- 基线数字：v1 后 `npm test` 22 suites / 258 tests、`npm run test:electron` 61 项、`npm run test:agent` main 33 + crash/verify 3、`npm run test:stress` 8 + 1；v1.2.5 基线 131 tests / 12 suites、61 项 smoke、8 个 stress。

---

## 0. 结论摘要

1. **技术可行度高，不是重写。** v1 的 Agent 运行时（`src/js/main/agent/` 16 个文件、约 281 KB，其中 `loop.js` 1103 行）基本不依赖「模式」：`handleAgentRequest` 从头到尾不读 `requestData.mode`，`mode === 'agent'` 只是 `ipc.js` 入口的一处分发。纯 Agent 化 = 换入口 + 删渲染层 mode 分支 + 给三个无家可归的旧入口（对比、联网搜索、MCP 工具盒）找到裁决，不是重做 loop。
2. **真正的成本在「删第二条请求路径的连带面」**：渲染层 6 个文件的 mode 分支、对比模式约 120 处引用与 25 条 CSS、以及 258 条测试的归属。按产品方案保留「按次直答」可让旧 `stream.js` 与其基线大部分原样存活；不留则另需 3–5 人日重写基线。
3. **顺序必须是「先上保险，再切默认」**：A 段（按次直答 / 三档权限 / 工作区开场 / MCP 进 Agent 循环）在双模式不变的前提下先上线；B 段（删 mode、对比入口下线、旧数据迁移、全量回归）一次性切默认。不要先删开关。
4. **v2 MVP 最小技术范围见 §5**；A + B 估算约 16–29 人日（含测试改写 3–5 人日），与产品评估 12–20 同阶（差额主要是计入了测试改写）。
5. 与产品稿的核对：产品稿称「8 个内置工具」，代码注册表实际 7 个（`list_dir`、`read_file`、`write_file`、`edit_file`、`grep`、`fetch_url`、`run_command`）——按 7 个对外；其余判断与本评估一致。

---

## 1. 现有 v1 架构对「纯 Agent 化」的支持度

### 1.1 总览

| 层 | v1 现状 | 纯 Agent 化要吃掉的改动 |
|---|---|---|
| 主进程 Agent 运行时 | `agent/` 16 文件 ~281KB：loop / tools / session / context / permissions / approvals / workspaces / providerCompat / events / diff / sensitive + `modelTransport.js`、`textBudget.js` | **绝大部分原样复用**；新增三档权限判定（小改 `permissions.js` + `loop.js`）与 MCP 桥（复用 `mcpClient.js`）；入口路由改 1 处 |
| 渲染层 Agent 数据/UI | `agent.js` 69KB + `agentUi.js` 186KB，共 ~255KB | ~80–85% 原样复用；删 mode 切换与 `isAgentChat` 门控相关小段，补权限档 UI |
| 渲染层普通聊天路径 | `stream.js` 两轮 MCP + `requests.js`/`chat.js` 里的 chat 分支 + `enableSearch` nudge + `mcp.js` 工具盒 | **要裁决**：见 §2.3–2.4、§4.2。这一层是成本大头 |
| 对比模式 | 6 个渲染层文件约 120 处引用、25 条 CSS、3 个测试文件 | **下线**（§2.3） |
| 测试 | 258 tests（22 suites）里约一半是 v1.2.5 普通聊天基线 | 保留直答通道即可把旧 `stream` 基线转为直答回归；其余逐条登记（§4.1） |

### 1.2 可直接复用（不用改逻辑）

| 模块 | 规模 | 复用度 | 说明 / 要改的点 |
|---|---:|---:|---|
| `src/js/main/agent/loop.js` | 1103 行 | 100% | 多步状态机、maxSteps 末步 skipped、失败连续 3 次暂停、continuation、降级阶梯全在。**不读 requestData.mode**（只有头部注释）。改：读 `request.permissionMode` 接三档权限；可选 `noTools` 过滤；`activeChatControllers` 按 chatId 的互斥保持即可 |
| `src/js/main/agent/tools/*` | 7 工具，~87KB + registry 6.7KB | 100% | registry 的 `createToolRegistry({extraTools})` 已给 MCP 桥留了挂载口（registry.js:97-102）。无需改工具实现 |
| `src/js/main/agent/context.js` | 35.7KB | 100% | `buildAgentHistory` / `fitBudget` / `loadAgentsMd` / `serializeToolResultForModel`；唯一约定是渲染层继续传 `agentRunRefs`（依赖 `message.agent.runId`，现状保留） |
| `src/js/main/agent/session.js` | 46KB | ~95% | RunStore（JSONL、索引、`buildTranscript`、`getUnfinishedCalls`、retention、`markInterruptedRuns`、`reconcileAgentRuns`）全复用；仅 add `permissionMode` 字段、`listRuns` 过滤 |
| `src/js/main/agent/permissions.js` + `approvals.js` | 5KB + 4.8KB | 核心复用 + 20% 新增 | v1 只有静态 auto/ask 与 allow_once/deny（无会话授权、无持久授权）。三档是新增，不改旧判定；`canUseAgentMode`（已无调用者）随对比模式删除 |
| `src/js/main/agent/workspaces.js` | 11.1KB | 100% | `resolveInside`（realpath + junction/symlink 判定）、受保护路径、`acquireWorkspace` 全在 |
| `src/js/main/agent/providerCompat.js` | 14KB | 100% | `buildRequestBody`、`normalizeToolCalls`、错误分类/降级/`agentModelSupport` |
| `src/js/main/agent/events.js` | 2.8KB | 100% + 新事件 | seq/ts 单调、文本 flush 顺序；只加 `agent-plan-updated`（如做 todo）等事件 |
| `agent/diff.js`、`agent/sensitive.js` | 7.6KB | 100% | — |
| `src/js/main/modelTransport.js`、`src/js/textBudget.js` | 229 行 / 12KB | 100% — 必须保留 | 共享底层（SSE/JSON 解析、空闲超时、abort、估算），与模式无关 |
| 渲染层 `agentUi.js` / `agent.js` | 255KB | ~80–85% | 时间线、步骤卡、审批弹窗、diff、恢复横幅、事件归并、summary 构造全部复用；只删 `setMode/modeDisabledReason/syncHeader` 的 mode 段与 `isAgentChat` 门控，加权限档 UI |
| `main.js` 启动恢复 | — | 100% | `markInterruptedRuns`、`reconcileAgentRuns`、`cleanupRetention` 不动；`shutdownAgentRuns` 的 before-quit 也不动 |

### 1.3 必须删改的 mode 耦合点（证据）

| # | 位置（v1 行号） | 现状 | 纯 Agent 化动作 |
|---|---|---|---|
| 1 | `chat.js:41` `mode: "chat"`；`chat.js:221` chat 列表 `chat.mode === 'agent'` 徽标 | 新对话默认 `chat`；列表按 mode 显示 Agent 徽标 | 新对话不再写 `mode`（或写 `'agent'` 作回滚兼容）；徽标常显或删 |
| 2 | `chat.js:754-796` `const comparison` / `const agentChat` / `agentChat ? Agent.buildRequestFields(...) : { mcpServerIds }` / `state.settings.enableSearch && !agentChat` nudge / `isComparisonStream` | `sendMessage` 的两个请求分支 + 搜索提示只给聊天 | 只留一个：always `Agent.buildRequestFields`；无 comparison、无 nudge |
| 3 | `src/js/main/ipc.js:194-199` `if (requestData.mode === 'agent') handleAgentRequest else handleStreamRequest` | 主进程入口的 mode 分发 | 默认 `handleAgentRequest`；只 `requestData.direct === true` 走直答（旧 stream 简化后） |
| 4 | `requests.js:20,23,26-28,50-90,123-139,146-210` `request.mode === 'agent'` 分支（mountActive / updateActiveRequestStatus / renderActiveRequest / handleStreamChunk / finishChatRequest / stopChatRequests 两套） | 两套 activeRequest 渲染、完结、取消语义 | 把 Agent 分支设为唯一路径，删约 100 行 legacy 分支；`mode` 字段不再存在 |
| 5 | `agent.js:24-26 isAgentChat`、`52-131 init/setMode/modeDisabledReason`、`134-189 syncHeader`（mode 分支）、`922-932` continuation 的 mode 判断 | 模式开关的全部逻辑 | 删 `setMode` 等；`isAgentChat` 恒 true；`syncHeader` 只留 workspace/权限等 |
| 6 | `index.html` `agent-mode-switch` 等 21 处 mode 引用；`events.js:231,773,873,907,924,931`（mode 开关与 visibility）；`agentUi.js:328,400,505,562` | 开关 DOM、事件、可见性 | 删开关及其事件；改为「权限档」选择器 |
| 7 | `state.js:17-18` `isComparisonMode` / `selectedComparisonModels` / `wasMaximizedBeforeComparison`；`chat.isComparisonMode` | 对比模式状态 | 随对比下线（§2.3） |
| 8 | `chat.js:151-190,310-430`；`ui.js:15-304` 约 28 处 comparison；`chat.css` 25 条 comparison 规则；`chat.js:53` 等 | 对比模式全部渲染/开关/布局 | 下线（§2.3） |
| 9 | `state.enabledMcpServerIds`（mcp.js 7 处）+ `chat.js:795` 的 `mcpServerIds`（只普通聊天发） | MCP 工具盒只存在于普通聊天 | MCP 接 Agent 循环（§2.4/§3）；选择改为按对话的 mcp server 选择 |
| 10 | `settings.enableSearch`（3 处）+ `chat.js:770` 的 System Nudge | 联网搜索开关只存在于普通聊天 | 删开关与 nudge；联网只靠 `fetch_url`；`web_search` 排 v2.1 |
| 11 | `stream.js` `handleStreamRequest`（126 行，2 轮 MCP，`tool_choice` 删除后第二轮） | 普通聊天老路径 | 裁成「直答通道」：单轮、无 tools、无 mcpServerIds（§4.2）；或整体删除（若无直答） |

**不能误删的共用件**：`prepareMessagesForModelWithRefs`（仍用于构造 `messages` + `agentRunRefs`，只把 `comparison` 参数恒 false）、`getStoredModelCapabilities`、`getContextWindowTokensFromProvider`、`buildSamplingRequestConfig`、`stopStream` / `global.activeStreamControllers`（Agent 与直答共用取消注册表）、`textBudget.estimateConversationTokens`。这些被两种路径共用，纯 Agent 化后仍被 loop 用。

### 1.4 支持度结论表

| 维度 | 判断 |
|---|---|
| 核心 Agent 运行时 | **可直接复用，95%+**（只换入口 + 权限档小改） |
| 渲染层 Agent 时间线 / 审批 / 恢复 UI | **80–85% 可复用**（主要删 mode 门控） |
| 普通聊天路径 | **要裁决**：作为按次「直答」保留则变成资产；硬删则 131 基线大半失去宿主 |
| 对比模式 | **没有 Agent 化宿主**，下线最便宜（§2.3） |
| 旧数据 | **可无损读**：无 `mode` 的旧 chat 只要不再读 mode 就自然按 Agent 跑（§2.8） |
| 测试基线 | 258 tests / 22 suites 全绿是 v1 的护城河，也是大规模改动的第一约束（§4.1） |

---

## 2. 改造要点与建议

### 2.1 请求路径统一（chat.js → handleAgentRequest）

**目标：一条默认 Agent 路径，加一条按次的「直答」旁路（不设模式）。**

```
sendMessage()
  → Agent.buildRequestFields(chat, provider, modelName, { agentRunRefs })
  → window.api.sendMessageStream(request)
  → ipc.js onTrusted('send-message-stream', (event, requestData) => {
        if (requestData.direct === true) return handleDirectAnswerRequest(event, requestData); // 按次直答，无工具
        return handleAgentRequest(event, requestData);
    })
```

要点：

1. **删 `requestData.mode` 的读取**（`ipc.js:195` 那行）；`send-message-stream` 渠道名与 preload API 保持不变（不制造无谓改名）。老的 `mode:'agent'` 字段在入参上被忽略即可。
2. `Agent.buildRequestFields()` 从「只有 agentChat 才调用」变成**每次调用**：它现输出 `mode:'agent'`（可删）、`workspaceId`、`agent.maxSteps`、`modelCapabilities`、`contextWindowTokens`、`agentRunRefs`。这些字段 loop 全都用得到（`modelCapabilities` 仅预检提示；`contextWindowTokens` 进 `fitBudget`）。`chat.js:781-783` 的 `prepareMessagesForModelWithRefs(...comparison)` 改 `comparison=false`。
3. **凭据口径统一**：`handleAgentRequest` 用 `resolveStoredProvider(providerId)`（只看 store 的 provider，不信 renderer 传的 endpoint/apiKey）；旧 `handleStreamRequest` 用的是 `resolveProviderRequest({providerId, endpoint, apiKey})`。纯 Agent 化后所有请求都走前者的口径——这是顺带的收口，注意更新相关测试。直答旁路建议也改成 `resolveStoredProvider`，少一个入口。
4. **`isComparisonStream` 字段、`mcpServerIds`（旧聊天工具盒）删去**；`state.enabledMcpServerIds` 的替代是 §2.4 的按对话 MCP 服务器选择（发送 `mcpServerIds` 给 Agent loop）。
5. `stopStream` 的 `global.activeStreamControllers` 已同时容纳两种 controller（loop 的 `controller.mode='agent'`）。统一后不再有「普通请求先乐观 finish、Agent 请求等真正终态」的 `stopChatRequests` 双分支（`requests.js:190-209`）——统一为 Agent 的等待语义（2s fallback 保留）。
6. `beginChatRequests` 全量走 `Agent.createRequestState` / `AgentUi.mountActive`（`requests.js:20-38`）；`actor.mode` 状态字段删掉。
7. `chat.js` 的 `estimateConversationTokens` 调用、上下文压缩 `compressCurrentChatContext` 不动（它们吃 `messages`，与模式无关）。

**验收点**：全仓库搜 `chat.mode` / `request.mode` / `isAgentChat` 只剩兼容读（0 个分支）；`sendMessage()` 只有一个请求对象 shape；`ipc.js` 不再 import `handleStreamRequest` 作默认路径。

### 2.2 消息体与消息模型

**建议：保留 v1 的 `chats` 消息结构与 `agent` 摘要，不另起新消息类型、不做数据重写。**

- 用户消息：不变 `{ role:'user', content:{ content, attachments? }, time }`。
- 助手消息（Agent 结果）：沿用 v1 `requests.js:164-171` 的 shape：`{ role:'assistant', content:{ content, reasoning_content }, requestId, providerId, model, agent:{...}, status, warning, error, usage, finishReason, firstTokenLatency, totalDurationMs, time }`。`agent` 摘要（runId、status、stepCount、toolCallCount、usageTotal、steps[≤64KB]）**原样保留**——history 重建依赖 `message.agent.runId`，`AgentUi.renderMessage` 也依赖它。新写消息可以不写 `mode:'agent'`（冗余）；旧消息里有则忽略。
- 新字段（optional）：`message.direct === true`（直答徽标）；`agent.permissionMode`（本 run 的权限档快照，仅展示/审计）；`chat.permissionMode`（见 §2.4）；`chat.workspaceSkipped`（见 §2.5）；`chat.schemaVersion` 可加 2（仅为导出辨识，不是必需）。
- **「是否保留普通消息结构」：是**。理由：`renderMessageItem` / `renderMessages` / export / 搜索 / 上下文估算全按 `content:{content}` 读；改形状要动全部渲染与导出（成本大、无收益）。旧聊天没有 `agent` 摘要的 assistant 消息照常显示文本——`buildAgentHistory` 已有「无 ref 走普通文本」路径（`context.js` 对 missing run 有 `run_ref_missing` 降级）。
- 不把完整 transcript 塞回消息（仍在 run JSONL，`agent` 摘要 ≤64KB 已有 `boundStepSummaries`）。不要新增第二种 step 表示。
- 兼容约定：`message.agent.steps[].toolCalls[]` 里已有 `permission`（tool 静态级别）字段，新增 `permissionMode` 只在 summary 顶层/每条一个即可，不新造结构。

### 2.3 对比模式：下线，不 Agent 化（推荐）

**现状成本测绘**：comparison 引用——`chat.js` 53、`ui.js` 28、`events.js` 14、`agent.js` 18、`requests.js` 14、`state.js` 5、`agentUi.js` 4、`index.html` 2、`chat.css` 25 条规则；测试 `renderer-smoke.cjs` 20 处、`renderer-regressions.test.js` 18 处、`long-text-stress.cjs` 4 处。相关函数包括 `renderMessages` 的对比分栏（约 120 行）、`sendMessage` 的 `comparison` 分支、`updateComparisonToggleState` / 对比选择 modal。

| 方案 | 做法 | 工作量 | 结论 |
|---|---|---:|---|
| **A. 入口下线，旧结果只读（推荐）** | 删对比开关/选择/分栏新渲染；旧 `isComparisonMode` 对话标 `legacyComparison`，用简化只读视图（按原序 + 模型徽标）；不可继续发送 | 2–3 人日（含测试）；纯删代码部分 1–2 | **v2.0 采用** |
| B. 彻底全删 + 旧数据丢弃 | 连旧对比对话的渲染都删 | 1–2 人日 | 否决：用户数据不可丢 |
| C. 对比 Agent 化（每列各跑一个 Agent） | 每列独立 run：审批/工作区/步骤冲突，多列并发审批爆炸 | 8–15 人日 + 体验不可控 | 否决；若复活只做「直答对比」（单轮、无工具）2–3 人日，排 v2.1 可选 |
| D. 为对比保留普通聊天 | 等于开关没删 | — | 否决 |

**实现提示**：只删 `state.isComparisonMode` 相关门控容易漏 `wasMaximizedBeforeComparison` 的窗口 restore（`chat.js:55-58`）；`permissions.canUseAgentMode` 属性已无调用者，删。旧对比记录的只读渲染可复用旧分栏函数改名 `renderLegacyComparison` 仅当 `chat.legacyComparison===true`，新对话不进入。**不进 v2 MVP 的对比「直答对比」不写**。

### 2.4 权限档位：三档，新增「全自动」

产品要的三档：**只读自动 / 需要批准（默认） / 全自动（仅本会话）**。落法：

| 档位 `chat.permissionMode` | 只读工具 `list_dir`/`read_file`/`grep`/`fetch_url` | `write_file`/`edit_file` | `run_command` | 审批弹窗 |
|---|---|---|---|---:|
| `readonly` 只读自动 | 自动 | **直接拒绝**（不是审批） | **直接拒绝** | 无 |
| `standard` 需要批准（默认） | 自动 | ask | ask | v1 原样 |
| `full-auto` 全自动（仅本会话） | 自动 | 自动（跳过） | 自动（跳过） | 无 |

**实现（改 `permissions.js` + `loop.js`，不改 `BUILTIN_PERMISSIONS` 静态表）**：

- 新增 `PERMISSION_MODES = ['readonly','standard','full-auto']` 与 `evaluatePermissionMode(mode, permissionInfo)`：`permissionInfo.requiresApproval`（即 `permission==='ask'`）时——
  - `readonly` → `{decision:'deny', code:'permission_mode_denied', message:'当前为只读权限档位，已拒绝写入或执行命令'}`：**不打开 broker**，按 `finalizeEntry(..., 'denied', 0, {decision:'denied'})` 回填，一样计入失败连续计数（3 次就 pause）。
  - `full-auto` → `{decision:'auto_full'}`：跳过 `broker.open(...)` 的整段（`loop.js:857-910`），直接进入 `agent-tool-start` → execute；不产生 `agent-approval-request` 事件。
  - `standard` → 走 v1 原路（`broker.open` → `allow_once|deny`）。
- **档位快照**：`data.permissionMode` 由渲染层随请求发（不是凭据，是用户自己的授权决定）；`loop` 在 run start 读一次存 `run.permissionMode`（写 run header），run 进行中改 UI 只影响下一次发送，不改当前 run。非法值默认 `standard`。
- **审计**（必须做，否则全自动没账可查）：
  - run header 多 `permissionMode`；`list-agent-runs` 返回该字段并支持 `permissionMode` 过滤（回看「哪些 run 是全自动」）。
  - 每条被全自动放过的 `tool-call`/`tool-result` 记录加 `permissionMode:'full-auto'` 与 `decision:'auto_full'`（或独立 `type:'policy-decision', by:'policy'` 记录）；`agent-tool-call` 事件带 `permissionMode`，卡片显示「全自动」徽标。
  - `agent` summary 顶层有 `permissionMode`；`get-agent-run` 可见；run 列表加「全自动」过滤/标签。
  - 所有记录仍走现有保留策略（200 个 / 30 天）；`get-agent-run` 只看不改。
- **安全边界不变（全自动也不得绕）**：`workspaces.resolveInside` 的路径包含判定、`sensitive.js` 的敏感文件拒读、`.git` 受保护路径、`fetch_url` 的 SSRF IP 钉住、输出大小/超时/步数都照旧。全自动只是**跳过人审**，不是沙箱。`run_command` 从来不是沙箱（`cwd` 约束 ≠ 访问限制），全自动的定性风险必须写明。
- **全自动的安全风险点**：① 网页/文件内容里的提示注入可诱导模型直接写文件/执行命令，全自动下无人拦截；② `run_command` 不是沙箱，可读写工作区外文件、访问网络；③ 审批疲劳会把「逐次确认」养成闭眼点，全自动等于常态化；④ 审计是本地明文 JSONL（同用户可改），只防误操作不防恶意；⑤ 无回滚。缓解：默认 `standard`、显式切换 + 二次确认弹窗、常驻警示条、可随时停止、`full-auto` 仅 workspace 内可选、每次自动放行都有审计记录。
- **产品约束（写进 UI 流程）**：① 默认 `standard`；② `full-auto` **只在有 workspace 的对话里可选**，需二次确认弹窗（写明「本对话内写文件、改文件、执行命令不再逐次确认；`run_command` 不是沙箱，可访问本机；随时可切回」）；③ 顶部常驻警示条「全自动 · 本会话 · 写操作不再确认」；④ 新对话/应用重启恢复 `standard`，不写 settings 全局默认、无永久白名单、无「记住」；⑤ 会话级存 `chat.permissionMode` 仅内存/随 chat 存，重新打开时需重新确认。
- **可选但建议**：`full-auto` 场景下 `maxSteps` 缩到 20 并沿用；不改。

**如果只做一半**：先做 `readonly` + `standard` 两档（不加全自动），等做过两轮用户测试再加。全自动是唯一会把「模型被网页内容注入 → 直接写文件/跑命令」放大的档，没审计/无警示条就不上。

### 2.5 工作区：第一屏选择，无工作区降级

- v1 现状已支持无工作区：`loop` 发 `no_workspace` notice、文件/命令工具回 `workspace_required`（不弹审批、不中断 run），`workspaces.acquireWorkspace` 已防「运行中移除」。
- 纯 Agent 化建议保持**主进程不强判**（v1 的无工作区处理仍是对的兜底），把「强制」放在**渲染层第一屏**：
  1. `createNewChat()` 不直接进聊天；先 `showWorkspacePicker()`（最近工作区置顶，`listAgentWorkspaces`），未选不能发消息（输入框禁用 + 提示）。
  2. 次级入口「不选工作区 · 仅对话（不用工具）」：写 `chat.workspaceSkipped = true`（`chat.workspaceId` 空），请求里带 `agent.noTools:true`。`loop` 收到 `noTools` 时 `toolSchemas=[]`（`createToolRegistry` 照建，只是不发工具），系统提示不带 Agent 指引——模型只能文本回答。**这才是「不用工具」**，否则无工作区时模型仍会看到 7 个工具、反复 `workspace_required`（浪费步数）。
  3. 老对话 `workspaceId` 为空：打开时提示「为本次对话选择工作区」，选完才发；跳过走 `workspaceSkipped`。
  4. 顶部常驻工作区路径（chip 已有，改成常显）；`workspaces` 注册表不变化。
- 工作量 1–2 人日。不加「默认工作区 = 用户主目录」这类默认（v1 安全评审的接受风险之一，不该扩大）。

### 2.6 计划 / todo 的能力落点

**建议：不做在 `loop.js` 的状态里，做在独立模块 + 一个普通工具；v2.0 不做，v2.1 可做「只读步骤清单」。**

- 新增 `src/js/main/agent/plan.js`（纯函数）：`normalizePlan(items)`（1–20 条，`{id, title, status:'pending'|'in_progress'|'completed'|'blocked'}`，唯一 id，最多 1 条 `in_progress`）→ 用它做工具 `update_plan` 的 `validate`。
- `agent/tools/registry.js` 加 builtin `update_plan`：`permission:'auto'`（无副作用，不入审批）、`mutating:false`；不需要文件；不要走 `workspace` 检查（无 path 参数）。
- `loop.js` 只在 `finalizeEntry` 之后加一句 `if (entry.call.name==='update_plan') { planState = plan.apply(...); emitter.emit('agent-plan-updated', {items}); runStore.appendRecord(runId,{type:'plan', step, items}) }`；**不新增控制流、不改状态机**。`agent` summary 可放 `plan`（≤8KB）；UI `AgentUi` 在时间线上方固定小清单即可。
- 「先出计划 → 用户确认 → 执行」的 **Plan 模式**不要做进 v2.0：需要新状态（`planning` / `awaiting_plan_approval`）与一条「无 tools 的 plan 首步 → 用户确认 → 带 tools 继续」分支，4–8 人日，P2。`loop` 的状态机是 for 循环，不适合硬塞，届时另起 `runAgentPlan()` 或状态字段 `run.planMode` 走同状态机新状态。
- v2.0 的「步骤卡片」已能回答「做到哪」，可以不做 todo；只做 `update_plan` 的 2–4 人日不算 MVP。

### 2.7 子 Agent 的可行性

**技术上可做，但 v2 不做；现在只留字段即可。**

- 现状约束：`loop.js` 用 `activeChatControllers`（chatId→controller）保证一 chat 一 run；`runStore.createRun` 可加 `parentRunId` 字段（JSONL header 自由对象）→ 复用 `runStore` / `buildTranscript` / `getUnfinishedCalls` 不需新存储。`toolRegistry` 的 `extraTools` 可挂 `delegate_task`。
- 若做：仿 ds-bot 的 delegate_work「**Call & Return**」：工具 `delegate_task({goal, allowedTools?, maxSteps?})` 同步调用一个**子 run**：`parentRunId=当前 runId`、`depth<=1`、`maxSteps<=10`、只接收 goal（不共享 chat 上下文）、返回 final text 作为 tool result；子 run 用同一 `runStore`、同一 workspace（只读边界）、权限继承父（不得升档）、审批挂到同一 `approvalBroker` 并在 UI 上标「子任务」+ 父 callId;取消：父子 AbortController 联动、`activeRuns` 池加入；并发上限 1–2，禁止嵌套超过 1 层；`list-agent-runs` 默认只列顶层（`parentRunId==null`），子 run 经 parent 展开。
- 代价：8–15 人日 + token 成本翻倍、审批 UI 复杂度上升；v1 连并行工具都没有（严格串行）。结论：**v2.0 明确不做**；在 v2 的 run header schema 里预留 `parentRunId?: string`（只字段，不下逻辑）、并在 `docs/agent-upgrade-plan` 留一节即可。

### 2.8 旧聊天记录、导入导出与迁移兼容

**原则：不重写用户数据，不做破坏性迁移；按读取路径做懒兼容。**

| 旧数据形态 | 纯 Agent 化后的读取 |
|---|---|
| v1.2.5 普通聊天（无 `chat.mode`、消息无 `agent`） | 正常打开；显示为普通文本消息；下次发送即走 `handleAgentRequest`（`buildAgentHistory` 接受无 `agent` 的普通消息为 ordinary）；首次发消息提示选工作区（§2.5） |
| v1.3.0 `chat.mode:'chat'` 的会话 | 同上：忽略 `chat.mode`；可直接继续 |
| v1.3.0 Agent 会话（有 `agent` summary、`workspaceId`） | 原样；`agentRunRefs` 继续重建 transcript |
| 旧对比会话（`isComparisonMode`、`comparisonModelId` 消息） | 标 `chat.legacyComparison=true`，只读（简化展示或旧分栏复用），**无发送入口**；导出原样 |
| 旧导出 JSON / 旧备份导入 | 按原格式全部接受（没有 `schemaVersion` 也接受）；`importChats` 后 normalize：缺省 `workspaceId` → 下次提示选；comparison 标记同上 |
| 有 `agent` 摘要但没有 run 文件（旧导出/换机导入） | `buildAgentHistory` 已有降级：`run_ref_missing` notice，仅用最终文本（`context.js:360`）——无需新代码 |

- 迁移实现：在 `getChats` 返回前或 `init.js` 的加载处加一次性 `normalizeChatShape(chat)`（幂等、纯内存）：`if (chat.isComparisonMode && chat.comparisonModels?.length) chat.legacyComparison = true`；其余不写回。**不删除旧字段**（`chat.mode`、`comparisonModelId` 都留原地）。
- 写：新对话不写 `chat.mode`；如为回滚到 v1.3.0，可仍写 `chat.mode='agent'`（v2 不读；v1.3 读到按 Agent 跑）。`chat.permissionMode` 仅会话内；缺省 `standard`。`schemaVersion` 可写 2。
- 导出：`export.js` 原样 `JSON.stringify(state.chats)`；`agent` 摘要（含 steps）随导出（v1 已这样）；`agent.permissionMode` 可随。**run JSONL 不在导出内**（导出后无完整 transcript，符合 v1 设计）。
- 导入：`importChats` 会接受任意字段；无需改；补一条 normalize 即可。
- 旧字段清理：不做。`chat.isComparisonMode` 不删除；等 v2 存一个版本后再考虑。
- 回滚：v1.3.0 读 v2 chat（无 mode）会当普通聊天——所以若发布期要可回滚，保留 `chat.mode='agent'` 写。建议：发布版开关 `CHAT_IN_ONE_AGENT_ONLY` 环境变量控制（启动级，不出现在 UI），连发两版后移除。

---

## 3. 代码改动清单、工作量量级与分阶段路径

### 3.1 新增文件（v2 全量）

| 文件 | 作用 |
|---|---|
| `src/js/main/agent/tools/mcpBridge.js` | 把 v1 `mcpClient.getMcpTools` 的 MCP tools 变成 `createToolRegistry({extraTools})` 能吃的 definition：名字 `mcp__<server>__<tool>`（≤64 字符；长名截断+稳定哈希后缀），`inputSchema`→`parameters`，`execute` 调 `client.callTool`（带 signal/超时/输出截断），默认 `permission:'ask'`、`source:'mcp'`；run 开始建会话/结束 `closeMcpSession`。~3–5 人日 |
| `src/js/main/agent/plan.js`（v2.1 可选） | `normalizePlan` / `applyUpdatePlan` 纯函数；`update_plan` 工具注册接 `registry.js` 内置区（或 extraTools 传） |
| `test/unit/agent-permission-modes.test.js`、`test/unit/agent-mcp-bridge.test.js`、`test/unit/agent-direct-answer.test.js`（新） | 三档权限、MCP 桥、直答回归 |
| `test/electron/agent-only.cjs`（新 `npm run test:agent-only`） | 真实 preload/IPC：纯 Agent 默认路径 + 直答 + 权限三档 + 工作区首屏 + 旧 chat 兼容的 e2e |
| `docs/test-change-log-v2.md`（新） | 逐条登记被删/改的旧测试与替代（§4.1） |

### 3.2 修改文件（v2 MVP）

| 文件 | 改动 | 量级 |
|---|---|---:|
| `src/js/main/ipc.js` | `send-message-stream`：`requestData.direct===true → handleStreamRequest`；否则 `handleAgentRequest`（删 mode 分支）；参数加 permissionMode 透传（由 loop 读，不新增 handler） | 小（~30 行） |
| `src/js/main/agent/loop.js` | 读 `data.permissionMode`（default standard）→ `evaluatePermissionMode`；`readonly` 拒绝分支（不 broker），`full-auto` 跳过 broker 分支 + 记录 `decision:'auto_full'`；run header/per summary 写 permissionMode；`noTools` 过滤 toolSchemas；MCP 会话创建/关闭（A4） | 中（~150 行） |
| `src/js/main/agent/permissions.js` | 加 `PERMISSION_MODES` / `evaluatePermissionMode`；删 `canUseAgentMode` | 小 |
| `src/js/main/agent/session.js` | header/permissionMode、listRuns 过滤、summary 字段（可选 parentRunId 预留） | 小 |
| `src/js/main/agent/tools/registry.js` | 无必改（`extraTools` 已有）；`noTools` 时由 loop 不取 schemas 即可 | 0 |
| `src/js/chat.js` | 删 comparison 布局与分支（~250 行）；`sendMessage` 单一 shape；新对话无 `mode:'chat'`；删 enableSearch nudge；加 permissionMode 默认、workspaceSkipped | 大 |
| `src/js/requests.js` | `request.mode` 分支全并到 Agent 单路径（删 legacy render 分支约 100 行）；`stopChatRequests` 只留 Agent 语义 | 中 |
| `src/js/agent.js` | 删 setMode/modeDisabledReason/syncHeader 的 mode 段与 isAgentChat 门控；`buildRequestFields` 无条件；新增 permissionMode 选择/确认/状态；`buildSummary` 加 permissionMode | 中 |
| `src/js/agentUi.js` | `syncModeUi` 等门控删；加权限档选择器、全自动横幅、徽标；`agent-plan` UI（v2.1） | 中 |
| `src/js/events.js` | 删 mode 开关/可见性事件（~50 行）；加 permissionMode UI 事件 | 中 |
| `src/js/state.js` | 删 comparison 3 个状态字段；加 permissionMode 状态 | 小 |
| `src/js/ui.js` | 删 comparison 开关、选择 modal、更新函数（~28 处） | 大 |
| `index.html` | 删 `agent-mode-switch`（21 处 mode）；加权限档选择、常驻横幅、工作区第一屏容器 | 中 |
| `src/assets/css/chat.css`（+`agent.css`） | 删 25 条 comparison 规则；加权限/首屏样式 | 中 |
| `src/js/settings.js` | 删 `enableSearch` 开关（3 处）；Agent 区说明 | 小 |
| `src/js/mcp.js` | 工具盒（`enabledMcpServerIds`）改为按对话 MCP 选择（A4） | 中 |
| `src/js/export.js` | 输出 `schemaVersion`/`permissionMode` 可选；import 后 normalize | 小 |
| `AGENTS.md` / `README.md` | 架构与测试数字更新 | 小 |

### 3.3 删除 / 下线

| 对象 | 处置 |
|---|---|
| `stream.js` 的 `handleStreamRequest` 两轮 MCP 段（52–97 行） | 若采用「直答」：裁掉 tools/MCP 段，改为 `handleDirectAnswerRequest`（单轮无 tools，`resolveStoredProvider`），仍放 `stream.js`（名字可以不改，内部注释改）；旧 `stream*.test.js` 保留为直答回归。若无直答：整文件删除，`stopStream` 迁到 `modelTransport.js`/新 `streamControl.js`，`buildModelRequestConfig` 保留导出（测试用） |
| `src/js/main/mcpClient.js` | **不删**：从 `stream.js` 的旧 MCP 两轮中解放出来，供 `mcpBridge` 复用——但需去掉它和 stream 的旧有依赖（只保留 getMcpTools/closeMcpSession/cleanup 的导出） |
| `src/js/main/stream.js` 的 `mcpServerIds` 参数 / `state.enabledMcpServerIds` / `mcp.js` 的旧工具盒 | 改造成按对话 MCP 服务器选择（A4） |
| comparison：`ui.js` 的函数、`chat.js` 的分栏/分支、`state.js` 3 字段、`chat.css` 25 条 | 下线（§2.3），旧记录只读 |
| `permissions.canUseAgentMode` | 删（无调用者） |
| 旧 `stream.js` MCP 专用单测 | 移入 agent MCP 桥的新单测（断言等价） |
| `settings.enableSearch` 的 checkbox | 删 |

### 3.4 工作量量级（人日）

| 编号 | 工作包 | 内容 | 人日 | 依赖 |
|---|---|---|---:|---|
| A1 | 按次直答 | `direct:true`→旧 stream 单轮；发送下拉/Alt+Enter；直答徽标；tests | 1–2 | — |
| A2 | 三档权限 | `permissions/loop` 判定、UI 选择、二次确认、常驻横幅、审计字段、tests | 3–5 | — |
| A3 | 工作区第一屏 | 新对话 workspace picker、`workspaceSkipped`、`noTools`、旧对话提示 | 1–2 | — |
| A4 | MCP 进 Agent 循环 | `mcpBridge`、run 内会话、名字空间、ask 审批、按对话服务器选择 | 3–5 | A2 |
| **A 合计** | | | **8–14** | |
| B1 | 请求路径统一 / 删 mode 分支 | `ipc.js` 路由 + `chat.js`/`requests.js`/`agent.js`/`agentUi.js`/`events.js`/`state.js`/`index.html` 全部去 mode | 2–4 | A1 完成 |
| B2 | 对比入口下线 + 旧记录只读 | 删 ~120 引用、25 CSS；legacy 只读 | 2–3 | — |
| B3 | 旧数据与导入导出 | 懒 normalize、legacy comparison、import、文档 | 1–2 | B1 |
| B4 | 测试重写与全量回归 | 旧 258 baseline 归属、新 agent-only 测试、`docs/test-change-log-v2.md` | 3–5 | B1,B2 |
| B5 | 文档/验收/发布 | AGENTS.md、README、release notes、验收清单 | 0.5–1 | 全部 |
| **B 合计** | | | **8–15** | |
| **总计** | | | **16–29** | 与产品 12–20 同阶；差额主要是计入了 3–5 人日测试改写 |

（不含 v2.1 体验补课、`update_plan` 2–4、`web_search` 3–5。）

### 3.5 分阶段路径（建议 v2 MVP）

```
Phase 0（0.5–1d，go/no-go）: 量 20–30 条真实样本的 input token/首字延迟/轮次（产品主导）
   ↓
Phase A — 保险（双模式不变，均可在 v1.3 上独立上线）
  A1 按次直答  →  A2 三档权限  →  A4 MCP 进 Agent 循环
  A3 工作区第一屏 （独立）
   ↓  （A1 是 B1 的前置；A2 是 A4 的前置）
Phase B — 切默认（v2.0）
  B1 请求路径统一/删 mode → B3 迁移 → B2 对比下线 → B4 测试/全量回归 → B5 文档
   ↓
Phase C — v2.1 体验补课（另行）：v1 的 P0/P1 体验、update_plan todo、web_search
```

**每阶段验收命令/检查点**（建议）：

- **A1**：`npm test`、`npm run test:electron` 全绿；新增直答单测（无 `tools` 字段、单轮、`resolveStoredProvider`、徽标文案）；手工：发送按钮下拉/Alt+Enter 只走一次普通回答、无步骤卡、无审批、无 run 文件。
- **A2**：新增 `agent-permission-modes.test.js`：readonly 写/命令不弹审批直接拒绝（`permission_mode_denied`）；standard 不变；full-auto 跳过 broker 并写 `auto_full` 记录；full-auto 无 workspace 不可选；切回 standard 立即生效；`get-agent-run`/`list-agent-runs` 能读到 permissionMode；审计记录无缺失；`npm run test:agent` 加场景。
- **A3**：新对话未选不能发；「仅对话」发出 `noTools` 后 `toolSchemas===[]`；旧对话无 workspace 弹窗；`workspace_required` 的 v1 行为不变。
- **A4**：MCP 服务器工具以 `mcp__<server>__<tool>` 出现并默认 `ask`；允许后 callTool 成功、run 结束 close；同一 run 多步复用同一会话（不重复 spawn）；拒绝后回填；超时/取消；`npm run test:agent` 加场景。
- **B1**：全仓 `chat.mode|request.mode|isAgentChat` 无分支（grep 检查）；`npm test` 通过（改用后基线）；`sendMessage` 只有一种 shape；`git diff` 增删有表。
- **B2**：`renderer-smoke` 的对比用例改为 legacy 只读渲染检查；旧对比 chat 打不开输入框；`comparison` 引用只剩 legacy；`npm run test:stress` 通过（去掉 1 条对比 case 并在 ledger）。
- **B3**：旧 v1.2.5 / v1.3.0 导出 JSON 导入可读、可续聊；旧对比只读；无 `agent` 摘要消息可继续；`buildAgentHistory` 的 `run_ref_missing` 仍工作。
- **B4/B5**：`npm test`（新总数）→ `npm run test:electron`、`npm run test:agent`、`npm run test:stress`、`npm run test:agent-stress` 全绿；文档数字更新；release notes 写明 removed features。

---

## 4. 风险与取舍

### 4.1 去掉普通聊天后，131 条基线 / 对比测试 / stress 测试怎么处理

**先说事实**：v1.2.5 的 131 tests/12 suites 是 v1.3.0 特意保留的回归基线（`agent-decisions-v1.md` #15），v1 后 258 tests/22 suites 中约一半仍钉在旧 `stream.js` 的普通聊天路径与 `comparison` 上。`renderer-smoke.cjs` 61 项里有 20 处 comparison/mode；`renderer-regressions.test.js` 18 处、`long-text-stress.cjs` 4 处。**纯 Agent 化 = 主动删掉这些测试的宿主**，必须正面处理，否则就是改坏基线。

**推荐做法：靠「直答通道」把旧 stream 基线整体转生为直答回归；只有对比与 MCP 两轮专用条目真正退出。**

| 测试资产 | 处置 | 结果 |
|---|---|---|
| `stream.test.js`（9）/ `stream-regressions.test.js`（16） | 原样保留，改名为「直答通道回归」：请求加 `direct:true` 走同一 `handleStreamRequest`（不传 `mcpServerIds` → 无 tools）。**一字不改断言**即可绿 | 0 重写成本，保住 25 条 |
| `renderer-regressions.test.js`（22） | 与 comparison 相关条目（约 5–6 条）随功能删，登记；其余请求状态/压缩/附件/上下文用例改 `mode` 字段后保留 | 重写 1–2 人日 |
| `renderer-smoke.cjs`（61） | 删 mode 开关/对比菜单检查；新增「默认 Agent 路径」「权限档」「工作区首屏」替代；重写清单放 ledger | 重写 1–2 人日 |
| `long-text-stress.cjs`（8） | 保留为直答通道压力回归；1 条 comparison case 删（ledger） | 0.5 |
| `agent-*` unit（127 tests） + `agent-loop.cjs`（33+3） + `agent-stress`（1） | 全留；`mode:'agent'` 入参字段的断言改到 no-mode 新契约 | 小 |
| `ipc.test.js` 等 | `send-message-stream` 分发断言去掉 `mode`；增加 default→agent 断言 | 小 |

**纪律**：建 `docs/test-change-log-v2.md`，逐条写 `文件:测试名 → 原断言 → 删/改原因 → 替代测试或「功能已删」`。禁止用 `test.skip`/删文件让 `npm test` 变绿而不登记。发布口径：v2 baseline 数字（估算 ~250–320 条，按实际填）在 AGENTS.md/README 同时更新。任何「减少」都要能被这一页解释。

### 4.2 是否保留一个轻量「问答」通道作为兼容

**建议：保留，但必须是「按次直答（不用工具）」，不是模式开关。** 三种方案的取舍：

| 方案 | 成本 | 代价 | 结论 |
|---|---|---|---|
| 不留（纯 Agent 无退路） | 删 `stream.js` + 重写 131 基线，另 3–5 人日 | 快问快答每条带 7 个 tool schema + Agent 提示 + AGENTS.md，固定多 token/可能多轮；不支持 tools 的模型每条先 400 再降级 | 仅当「每条必须同一循环」不可让步时 |
| 留「普通聊天」模式（换个名字的开关） | 0 | 方向没变，开关只是改名 | 否决 |
| **按次「直答」**（推荐） | 1–2 人日 | 需要用户知道有个入口（下拉/Alt+Enter） | **采用** |

技术口径：

- 请求带 `direct:true`；`ipc` 路由把它交给原 `handleStreamRequest`：`mcpServerIds` 不传 → `tools` 为空 → 单轮、无 tools、无 Agent 系统提示、**不写 run 记录、无步骤卡**。`chat.js` 里 `direct` 用一次性参数传，不写聊天状态（无「模式」）。
- 消息加 `direct:true` 字段供徽标；它仍是普通 `content:{content}` assistant 消息，后续 Agent 的 `buildAgentHistory` 能当普通历史读。
- 旧 `stream.test.js`/`stream-regressions.test.js` 的 25 条原样作为直答回归（§4.1）。给直答**也用 `resolveStoredProvider`**（不信任 renderer endpoint/apiKey）。
- 这条通道是 v2.0 的「第一条件」：它同时解决快问快答成本、token 走量、旧基线存续三件事——不实施它，重写量 +3–5 人日且用户损失最大。

### 4.3 其他风险与取舍

| 风险 | 说明 | 缓解 |
|---|---|---:|
| 旧核心测试被「重写」变成橡皮图章 | 重写时可能顺手放宽断言 | §4.1 ledger + 逐条 review；原始期望文字逐条保留；新增 e2e 走真实 IPC |
| 双重路径并存期漂移（A 段） | 一段内两套 path 同时活 | 共享原语已抽（modelTransport/textBudget）；A 段只加旁路不动默认；B1 一次删干净 |
| 全自动被当成「安全模式」 | 用户选了 full-auto 就以为无风险 | UI 用红色/警示条常驻；文案「不是沙箱」；二确认；审计可查；不设全局默认/不持久白名单 |
| 删对比后老用户不满 | 功能回退 | release notes 写明；旧记录只读；v2.1 可考虑「直答对比」（单轮，2–3 人日）|
| 每消息带工具 schema 的开销 | 上下文预算变紧，模型调用工具轮次 | 直答旁路；`fitBudget` 已计 `toolSchemaTokens`；上线前 §0 量三个数（input token、首字延迟、1 轮结束率）决定是否 go |
| MCP 进 Agent 循环把「零确认」旧洞带回来 | 必须默认 `ask`，不能沿用旧普通聊天零确认 | mcpBridge 定义 `permission:'ask'`；审批主体=server+tool；超时/取消同 v1；`mcpToolPolicy` 的 v1 决定已被本次推翻，写 memo |
| 旧数据没迁移好 | 旧对比/旧无 workspace chat | §2.8 阅读兼容；导入导出回归；不删除旧字段 |
| 回滚 | v2 属不可逆 | 发布级 env flag（不出 UI）保留一个版本；写 `chat.mode='agent'` 兼容 v1.3 读；数据层只加字段 |
| 无法用旧方式取证「这一步为什么失败」 | 重构中 log 少了 | 保留 run JSONL 全量；`get-agent-run`/`get-agent-tool-result` 未动 |

### 4.4 DeepSeek Harness 的参考点（简述）

可借鉴的只有「形态」，不是照抄实现：

- **没有模式开关**：打开就是一个工作目录的 Agent 会话，输入即触发 loop；「直答」是发送时一次性的选择（快捷键/下拉），不是会话状态。
- **工具是原语**：每个工具 schema 明确，调用有审批/权限档；权限是「档」不是「模式」。
- **todo / plan 是工具产生的状态**：`update_plan` 类工具更新一个可持久化的清单，不独立成「Plan 模式」；完整 plan-approve 流程后置。
- **子代理的 Call & Return**：`delegate_work` 的模型是传 goal、拿 result，子任务不共享主上下文——我们 §2.7 的 `delegate_task` 即此语义（v2 不做）。
- **长会话**：有 compaction/handoff 与可回查的 evidence archive（对应我们的 run JSONL + `buildTranscript`，已具备）。
- 不建议照搬的：无上限的自循环、无审批的工具默认、无工作区边界的命令——我们的安全评审结论仍然优先。

---

## 5. 如果做：v2 MVP 的最小技术范围

**一句话：删掉「聊天 / Agent 开关」，默认唯一 Agent 路径 + 按次直答 + 三档权限 + 工作区第一屏 + 对比入口下线 + MCP 进 Agent 循环 + 旧数据无痛；不碰 todo / 子 Agent。**

### 5.1 必做（缺一即不是可交付的 v2.0）

1. **默认唯一 Agent 路径**：`chat.js → Agent.buildRequestFields → send-message-stream → handleAgentRequest` 无条件；删 `requestData.mode` 分发与渲染层全部 `chat.mode` 分支（`chat.mode` 只读兼容、不再分支）。
2. **按次直答（不用工具）**：`direct:true → 原 handleStreamRequest 单轮无 tools`，发送下拉/Alt+Enter，消息带徽标；不是常驻模式。
3. **三档权限**：`readonly` / `standard`（默认） / `full-auto`（仅本会话，二次确认 + 常驻警示条 + run 级审计字段）；`readonly` 的写/命令是直接拒绝不是审批。
4. **工作区第一屏**：新对话先选目录；「不选工作区 · 仅对话（不用工具）」次级入口（`noTools`，不发 tool schemas）；旧对话缺 workspace 时先提示选。
5. **对比入口下线**：旧对比会话只读可看可导出，不提供新对比；不做 Agent 化对比。
6. **MCP 接进 Agent 循环**：`mcpBridge` + 命名空间工具 + 默认 ask 审批 + 按对话选择服务器；run 内会话复用、结束关闭。
7. **旧数据、导入导出、全量回归**：§2.8 的读取兼容；`docs/test-change-log-v2.md` 登记；`npm test`/`test:electron`/`test:agent`/`test:stress` 全绿；AGENTS/README 更新。

### 5.2 不做（v2.0 明确出界）

- 子 Agent（留 `parentRunId` 字段即可）· `update_plan` todo 与 Plan 模式（v2.1 可选）· `web_search`（v2.1）· 对比 Agent 化 · 全自动默认/永久白名单 · 定时任务 / 后台执行 · 体验补课（v1 用户反馈的 P0/P1）另排 v2.1。
- 不做数据重写、不做迁移脚本；不新造消息类型。

### 5.3 给决策者的一句话

**如果只做一半：先做「按次直答 + 三档权限 + 工作区第一屏」；不要先删开关。** 先做 A 段（§3.5）在 v1 双模式下全可独立上线；只有 A 段交付后，B 段「删 mode」才值得做。

---

## 6. 未决问题（需本次评估后确认）

1. **直答入口的交互**：发送按钮下拉 vs Alt+Enter 快捷键（或两者）：不影响架构；建议两者都做（1 人日内）。
2. **全自动是否允许 `run_command`**：产品 D3 的三档按字面包含命令；本评估按「包含，但文案明示不是沙箱、强确认」。若只允许写文件不进命令，则第四档更复杂——建议不做四档。
3. **MCP 服务器的选择粒度**：沿用旧「全局工具盒勾选」还是存 `chat.mcpServerIds`（按对话）？建议按对话（旧 checkbox 改名），默认该 chat 未选 → 不注入。
4. **旧的 `chat.mode='chat'` 是否删除**：建议不删（只读忽略），一个版本后再清。
5. **是否需要 v2.0 的 `schemaVersion` 字段**：建议加 `chat.schemaVersion=2` 仅用于导出版本辨识；可省。
6. **`full-auto` 是否随 chat 持久化**：本评估建议不持久化（重启即回 standard，需重新确认）；若产品认为「会话」= 对话记录，则可写 chat 字段但每次恢复时强制确认。
7. **直答通道是否也走 `resolveStoredProvider`**：建议同 Agent 口径（否则留一个 legacy 凭据输入面）；确认没有依赖旧 `resolveProviderRequest` 的场景。

---

### 附：关键证据索引（v1 代码）

- 入口分流：`src/js/main/ipc.js:194-199`；`src/js/chat.js:754-796`
- Agent 循环入口：`src/js/main/agent/loop.js:248` `handleAgentRequest`
- 权限静态表：`src/js/main/agent/permissions.js:6-24`；approvals：`approvals.js:8-9`（仅 allow_once/deny）
- run 存储：`src/js/main/agent/session.js`（`createRun` 508、`buildTranscript` 796、`markInterruptedRuns` 936）
- 历史/预算：`src/js/main/agent/context.js`（`buildAgentHistory` 272、`fitBudget` 592、`loadAgentsMd` 108）
- 请求体：`src/js/main/agent/providerCompat.js:25` `buildRequestBody`
- 渲染分支：`src/js/requests.js:20-38/50-90/123-210`；`src/js/agent.js:24-131`；`src/js/agentUi.js:328/400/505/562`
- `stream.js` 老路径：`src/js/main/stream.js:17-114`（2 轮 `tool_calls` 在 65-97）
