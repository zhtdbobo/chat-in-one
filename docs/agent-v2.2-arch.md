# chat-in-one v2.2 架构方案：外部引擎后端、todo 只读清单与审批交互打磨

- 状态：架构定稿（实现前评审稿）
- 日期：2026-12-16
- 基线：v2.1.1（HEAD 86e6649，纯 Agent 客户端：单一 Agent 路径、工作区化侧边栏、三档权限）
- 依据：`docs/agent-v2.1-v2.2-roadmap.md` §3；`docs/agent-v2.2-external-harness-arch.md`（外部后端技术方案，已定稿）；`docs/agent-v2.2-borrowed-designs.md` §2/§5/§6；`docs/agent-v2.1-workspace-sidebar-arch.md`（结构参考）；`AGENTS.md`
- 范围：只写架构，不改 `src/`、不改 `package.json`、不 git commit

---

## 0. 结论摘要

1. **外部引擎只接一个后端：Codex CLI `codex app-server`**（本机 codex-cli 0.147.0，stdio JSONL JSON-RPC：`initialize` / `thread/start` / `turn/start` / `turn/interrupt`，experimental 需版本探测 + schema fixture）。`builtin` 永远是默认后端；外部后端是按对话可选、非默认的 L2 能力。DSH ACP / 通用 ACP 适配器 v2.3 后置。
2. **不进 `loop.js` 的内部循环**：`ipc.js` 的 `send-message-stream` 以 `requestData.backend` 白名单路由，`backend === 'codex-cli'` → 新增 `agent/external/run.js` 的 `handleExternalAgentRequest()`；其余（缺省）原样走 `agent/loop.handleAgentRequest`。外部 run 只复用外围设施：`createAgentEmitter`、`RunStore`、`ApprovalBroker`、`workspace.resolveWorkspace`、`permissionState`。
3. **引擎配置主进程独占**：`settings.externalEngines` 新段（主进程所有，`save-settings` 强制回填、`get-settings` 不下发路径）。渲染层请求只带 `backend: 'codex-cli'`，永远不能传 path / args / env / cwd。
4. **事件同形契约**：外部 run 走同一个 `agent-event` 通道（同一 `seq/ts` 信封 + `chatId/requestId`），`agent-run-start` 增 `backend` 与 `external` 字段；L2 结构化事件映射到现有时间线/审批弹窗/run JSONL，**L1 文本流式降级**只发 `stream-chunk` + 提示，不伪造步骤卡与审批。
5. **审批语义**：外部只映射「允许一次 / 拒绝」（→ `accept` / `decline`），永不回传 `acceptForSession` 等会话级或持久授权；**外部禁用 full-auto**（强制降级为 standard 并发 notice），只开放 `readonly` / `standard`（严格映射参照 external-harness 方案 §3.6）。
6. **todo 只读清单**：内置 `todo_write` 工具（1–12 项、最多 1 个 `in_progress`、每项 ≤200 字、`permission:'auto'`），纯展示、不进控制流；事件 `agent-todo`、run JSONL 记录 `todo-updated`、消息摘要 `agent.todos` 支持历史还原。**不传给外部后端**。
7. **审批交互打磨**：`approvals.js` 的 `deny` 加 ≤500 字 feedback；`agentUi.js` 加 `reason`（为什么询问）、`commandActions`（命令动作摘要）、每次单独询问/权限差异提示、失败重试说明；`agent-process-collapse-all` 已存在，补齐历史时间线覆盖。
8. **数据只增不改**：`chat.backend`、`chat.externalThreads`、`message.agent.backend/todos`、`run-header.external`；`schemaVersion:2` 不变、无迁移脚本、旧数据不重写、旧版可读；外部不可用只读降级。
9. **里程碑**：M1 外部后端骨架（配置/探测/进程/文本流）→ M2 结构化事件 + 审批桥 → M3 todo 只读清单 + 审批交互打磨 + 全量回归。

---

## 1. 依据与现状锚点

### 1.1 引用文档核对

| 文档 | 引用的章节（已核对） |
|---|---|
| `docs/agent-v2.1-v2.2-roadmap.md` | §3.1 外部 Agent 后端（产品规则、L1/L2、验收）；§3.2 借鉴设计清单（第 1、2 条为 v2.2 首批）；§4 版本节奏（M1/M2/M3 建议） |
| `docs/agent-v2.2-external-harness-arch.md` | §1.2 Codex CLI 事实；§3.1 模块划分；§3.2 后端选择与数据模型；§3.3 进程管理；§3.4 事件映射；§3.5 审批桥接；§3.6 权限档映射；§3.10 持久化；§3.11 测试；§3.12 分阶段；§3.13 风险 |
| `docs/agent-v2.2-borrowed-designs.md` | §2 计划模式与 todo（阶段 A todo 只读清单）；§5 审批交互与文案；§6 权限档细节 |
| `docs/agent-v2.1-workspace-sidebar-arch.md` | 全篇结构参考（章节编号、表格、验收编号风格） |
| `docs/agent-v2.2-model-integration-dsh.md` / `docs/agent-v2.2-mcp-external-dsh.md` | 仅作 v2.3 候选输入，不进本方案范围 |

### 1.2 现有代码锚点（v2.1.1）

- `src/js/main/ipc.js`：`onTrusted('send-message-stream')` 当前无条件 `require('./agent/loop').handleAgentRequest(event, requestData)`（约 401 行）；`handleTrusted('agent-approval-response')` 直接 `resolveApproval(payload)`；`save-settings` 逐段回填主进程独占区（`mcpServers`、`agent`）。
- `src/js/main/agent/loop.js`：`handleAgentRequest` 第 262 行起（约 1050 行的大函数）；`createAgentEmitter(reply, { chatId, requestId, providerId, modelName })`；`activeChatControllers` 一对话一 run 守卫；`global.activeStreamControllers` 取消注册表；`getApprovalBroker()` 审批 broker；`permissionState` 权威三档。
- `src/js/main/agent/events.js`：`createAgentEmitter(reply, base)` — `seq` 单调递增、文本 32ms/4096 字配合帧、`agent-*` 统一走 `agent-event`，`stream-*` 走原通道。
- `src/js/main/agent/session.js`：`RECORD_TYPES`（第 14–17 行，闭集）、`createRun`（约 510 行，`run-header`）、`buildRunSummary`（约 123 行）、`buildTranscript`（约 805 行）、`markInterruptedRuns` / `reconcileAgentRuns`。
- `src/js/main/agent/approvals.js`：`VALID_DECISIONS = new Set(['allow_once','deny'])`，`ALL_DECISIONS` 含 `cancelled`；`resolve(payload)` 只认 `requestId + approvalId + decision`；`cancelRun(requestId)` 拒绝全部挂起。
- `src/js/main/agent/permissions.js`：`BUILTIN_PERMISSIONS` 7 个内置工具；`READONLY_ALLOWED_TOOLS` 4 个（白名单硬拒绝）；`evaluatePermissionMode()`。
- `src/js/agent.js`：`buildRequestFields`（755 行）、`createRequestState`（873）、`handleEvent`（913，unknown type 忽略）、`buildSummary`（1589，`boundSummary` 64KB）。
- `src/js/agentUi.js`：`collectApprovalView`（3127）、`buildApprovalSummary`（3093）、`createApprovalItem`（3307，已带「本次任务第 N 次确认」3320）、`createProcessShell` 的 `agent-process-collapse-all`（984–997）、`submitApproval`（3654）、`appendHistoryTimeline`（1982）。
- `index.html`：#agent-approval-modal 在 611–630 行（`agent-approval-count`、`agent-approval-stop-btn`、`agent-approval-list`、footer footnote）。

---

## 2. 外部引擎后端架构

### 2.1 模块划分（全部新增在 `src/js/main/agent/external/`）

```
src/js/main/agent/external/
  backendRegistry.js  后端目录/能力声明/选择校验/权限档映射（codex-cli only in v2.2）
  probe.js            可执行文件发现 + `--version` 版本解析 + 结果缓存（60s）
  processHost.js      spawn、JSONL 逐行分帧、stdout/stderr 缓冲、超时、killTree、退出码
  jsonRpcClient.js    自增 id 请求-响应关联、通知分发、服务端请求回调、未知方法 fail-closed
  codexAppServer.js   Codex 协议适配：initialize/thread/start|resume/turn/start/turn/interrupt/close
  eventMap.js         Codex 通知/item → chat-in-one agent-* / stream-* 事件 + run JSONL 记录
  approvalBridge.js   Codex 服务端请求 → ApprovalBroker → 回传一次性决定；itemCache/itemId 关联
  run.js              handleExternalAgentRequest：生命周期编排、并发守卫、终态唯一、L1/L2 分支
```

复用（不改）：`agent/events.js` `createAgentEmitter`、`agent/session.js` `RunStore`、`agent/approvals.js` broker、`agent/permissionState.js`、`agent/workspaces.js`（`resolveWorkspace(id)` 返回主进程真实路径）、`agentUi.js` 现有 timeline/summary 渲染。

新增修改都在 §8 的里程碑表里逐文件列出。

### 2.2 `settings.externalEngines` 配置 schema 与存储

```jsonc
// settings.externalEngines —— 主进程独占新段（不是渲染层可写 settings）
{
  "version": 1,
  "codexCli": {
    "executablePath": "C:\\Users\\...\\npm\\codex.cmd", // 绝对路径；只在主进程 store 里
    "enabled": false,        // 设置页「启用外部引擎」开关，默认 false
    "selectedAt": 0          // 可选：路径选择时间（审计）
  }
}
```

约束：

- `get-settings` 必须**剥掉** `executablePath`，只返回投影 `{ version: 1, codexCli: { configured: boolean, enabled: boolean } }`（走 `publicExternalEngineSettings()`）。`executablePath` 永远不出主进程（日志、导出、事件一律没有）。不把 `externalEngines` 加进任何导出（`export-providers-to-file` 与之无关）。
- `save-settings` 到达时像 `mcpServers` 一样强制回填旧值：`newSettings.externalEngines = oldSettings?.externalEngines || defaultExternalEngines()`——渲染层的 `settings` payload 里的 `externalEngines` 字段一律忽略。
- **路径只能由主进程原生文件选择器写**：`choose-external-engine-path` → `dialog.showOpenDialog({ properties: ['openFile'], filters: [{name:'可执行文件', extensions:['exe','cmd','bat']}] })` → 校验绝对路径存在、是文件 → 原子写 `settings.externalEngines.codexCli.executablePath` → 返回 `{ ok:true, configured:true }`（不回传 path 文本）。
- 不提供全局「默认后端」设置：`builtin` 是唯一默认（roadmap §3.1「默认永远是自带 Agent」）。外部后端只能通过对话字段 `chat.backend = 'codex-cli'` 按对话启用。
- 候选发现兜底（仅探测用，不落盘）：已配置 path → `CHAT_IN_ONE_CODEX_BIN`（仅未打包/测试，打包版需显式测试开关）→ `PATH` 按 `PATHEXT` 解析 → 常见安装位置。探测只读；找到不自动启用。

### 2.3 对话侧字段与切换规则

```jsonc
// chats[i] 新增（全部可选，缺省即 builtin，旧数据零改动）
{
  "backend": "builtin",            // 'builtin' | 'codex-cli'，缺省按 builtin
  "externalThreads": {             // 可选（缓存，权威是 run header.external.threadId）
    "codex-cli": { "threadId": "thr_...", "workspaceId": "ws_...", "model": "gpt-5-codex", "updatedAt": 0 }
  }
}
```

- **请求字段**：`send-message-stream` 增 `backend: 'builtin' | 'codex-cli'`（白名单校验，非法值 → `stream-error code:external_backend_invalid`）。主进程以 store 该 chat 的 `backend` 为准：请求的 `backend` 只用于确认，不一致时以 chat 为准并发 `agent-notice`；渲染层永远不能传 path/args/env/cwd。
- **切换规则**：空对话（无消息、无 run）可直接切；有消息/步骤需确认（旧步骤保留，后续走新后端，不把内置 transcript 喂给 Codex）；运行中禁止切换（`isChatBusy` + 主进程 `activeChatControllers`）；切换工作区/删除工作区/清空对话/编辑重发 → 清 `externalThreads['codex-cli']`（防旧 thread 绑错 cwd/历史）。
- **thread 续用**：同一对话下一轮消息由主进程查最近一次 `backend:'codex-cli'` 且 `workspaceId` 相同的 run header 的 `external.threadId`：存在 → `thread/resume`（失败则 notice + `thread/start` 新 thread）；否则 `thread/start`。不把 chat-in-one 的 `messages`/`agentRunRefs`/`mcpServerIds` 发给 Codex。
- **外部模式 UI**：隐藏/禁用 chat-in-one 模型选择器，显示只读标签「Codex · <model>」；顶栏/输入区后端徽标（内置 Agent / Codex）。

### 2.4 引擎检测与版本探测

`probeExternalBackend(backendId)` 返回（只读）：

| 字段 | 说明 |
|---|---|
| `backendId` | `codex-cli` |
| `name` | 「Codex CLI」 |
| `configured` / `enabled` | 是否已选路径 / 是否已启用 |
| `available` | 是否可运行（探测通过） |
| `version` | 从 `codex --version` 解析的 `0.147.0` |
| `minVersion` | `0.147.0`（本方案 schema 基线） |
| `protocol` | `codex-app-server` |
| `reason` | 不可用码：`not_configured` / `not_found` / `version_too_old` / `probe_timeout` / `not_executable` / `probe_failed` |

- 探测命令只跑 `codex --version`（5s 超时）；`test-external-engine` 可再加一次 `initialize` 握手（15s）。结果缓存 60s（内存），设置页可手动刷新，运行前再快查一次。
- 版本策略：最低 0.147.0；同主/次版本允许；更高版本 `initialize` 成功后运行，主/次版本不同发 `agent-notice{code:'external_backend_version_unverified'}`；低版本不可用并提示升级。
- 参数固定：`['app-server', '--listen', 'stdio://']`；不传 `--analytics-default-enabled`；`-c` 覆盖仅主进程白名单（v2.2 不开放用户自定义）。
- Windows：`.cmd/.bat` 走 `cmd.exe /d /s /c "<path>" app-server --listen stdio://`（主进程拼装校验、无用户输入）；能解析到原生 .exe 优先直接 spawn；`windowsHide: true`。

### 2.5 子进程生命周期

**每次外部 run 一个 `codex app-server` 子进程**（不做常驻、不跨对话共享），顺序：

```
run start → spawn → initialize → thread/start 或 thread/resume → turn/start
  → 事件流（turn_running ⇄ awaiting_approval）→ turn/completed → 关闭 stdin → 等待退出 → finally 清理
```

| 阶段 | 超时 | 失败/退出处理 |
|---|---:|---|
| `initialize` | 15s | 超时 → `external_initialize_timeout` → `stream-error` → 杀树 |
| `thread/start` / `thread/resume` | 20s | resume 失败 → notice + `thread/start`；其它 → `stream-error` |
| `turn/start` ack | 20s | 超时 → `stream-error`；`turn/start` 返回 `turn` 后进入事件流 |
| `turn/interrupt` | 5s | 超时直接杀进程树 |
| 优雅退出等待 | 3s | 超时 → `taskkill /pid <pid> /T /F`（Windows）/ 进程组 kill |
| 运行期空闲看门狗 | 180s（`CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS` 覆盖） | 无 stdout 事件且进程存活 → interrupt + 杀树 → `stream-error code:external_timeout` |

- **state**：`starting → initializing → thread_ready → turn_running ⇄ awaiting_approval → completed | cancelling → cancelled | failed | error`。离开的终态只发一次（`endEmitted` 守卫）。
- **退出码**：`exit code 0` 且已 `turn/completed` → 正常收尾（不重复发终态）；非 0 / signal → 若已有 `stream-start` 发 `stream-error{code:'external_process_exited', exitCode, signal}` 并写 `run-end{status:'error'}`；在 `turn/completed` 后的退出 → 以 turn 终态为准。
- **崩溃清理**：`activeExternalRuns` Map（runId→child）；`shutdownAgentRuns` 扩展为同时终止外部子进程；`before-quit` / webContents 销毁 / 导航沿用现有钩子；所有 path 走 `finally { killTree(); }`。全局外部并发上限 2–3（`CHAT_IN_ONE_EXTERNAL_MAX_RUNS` 可调），超限直接提示，不排队。
- **并发**：复用 `activeChatControllers` 一对话一 run；`global.activeStreamControllers` 同现有取消注册表；`stop-stream` 原样命中外部 controller（`controller.abort()` → bridge 取消 → `turn/interrupt` → 杀树）。

### 2.6 与 `agent/loop.js` 的集成点

**路由（唯一入口改动）**：`ipc.js` 的 `onTrusted('send-message-stream')`：

```
if (requestData && requestData.backend === 'codex-cli') return require('./agent/external/run').handleExternalAgentRequest(event, requestData);
return require('./agent/loop').handleAgentRequest(event, requestData);  // 原样，零改动
```

**外部 run 复用 loop 的外围契约（不进入 loop 内部循环）**：

1. 同一 `reply = (channel,payload) => event.reply(channel, {chatId,requestId,providerId,modelName,...payload})` 与 `createAgentEmitter(reply, {...})` → 同一 `seq/ts` 顺序。
2. 同一个 `activeChatControllers`（chatId 占位）与 `global.activeStreamControllers`（stop 注册）；`shutdownAgentRuns` 加入外部终止。
3. 同一个 `RunStore`：`createRun({..., backend:'codex-cli', external:{...}})`，记录类型全复用（`step-start` / `assistant` / `tool-call` / `tool-start` / `approval-request` / `approval-decision` / `tool-result` / `step-end` / `notice` / `run-end`）。
4. 同一个 `ApprovalBroker` 单例与 `agent-approval-request` / `agent-approval-resolved` 事件；`agent-approval-response` IPC 零改动（`requestId + approvalId` 校验天然成立）。
5. `permissionState` 仍读主进程权威态：外部只接受 `readonly` / `standard`；`full-auto` → 强制 `standard` + `agent-notice{code:'external_full_auto_unsupported'}`（UI 也禁用该档）；见 §2.9。
6. `workspaces.resolveWorkspace(workspaceId)` 得真实路径作 `cwd`（`thread/start` 与 `turn/start` 都用）；无工作区 → `stream-error code:external_workspace_required`，不 spawn。
7. **不复用**：`context.js`（AGENT_GUIDANCE/AGENTS.md 不注入外部引擎）、`tools/*`、`mcpBridge`、`providerCompat`。`mcpServerIds`/`skills`/`agentRunRefs`/`noTools`/`systemPrompt` 不转发给 Codex。

**L2 事件映射契约**（`eventMap.js`，全部经 `createAgentEmitter`）：

| Codex 事件/方法 | chat-in-one 事件 → run JSONL | 规则 |
|---|---|---|
| run 校验通过 | `stream-start`、`agent-run-start`；run-header 写 `external` | `agent-run-start` 增 `{backend:'codex-cli', external:{level:'l2', protocol:'codex-app-server', threadId, model, version}}`、`maxSteps:null` |
| `turn/started` | `agent-step-start{step:1, maxSteps:null, external:true}`；`step-start` | 外部无模型步边界；统一 step 1，状态行显示「Codex · 正在执行」不显示「步骤 N/20」 |
| `item/agentMessage/delta` | `stream-chunk{content, step:1}` | 按 itemId 累计防重复；`item/completed` 只补缺失后缀 |
| `item/reasoning/summaryTextDelta` / `textDelta` | `stream-chunk{reasoning_content, step:1}` | 合并到现有思考流 |
| `item/started/completed` `commandExecution` | `agent-tool-call` → `agent-tool-start` → `agent-tool-result`；`tool-call`/`tool-start`/`tool-result` | `callId=item.id`；`tool:'codex:command'`、`source:'external'`、`title:'执行命令'`、`risk:'command'`、`target:{command,cwd,cwdRelative,operation:'command'}`、`exitCode/durationMs/输出预览≤4KB` |
| `fileChange` item + `item/fileChange/patchUpdated` | 同上，`tool:'codex:fileChange'`、`title:'修改文件'`、`risk:'write'`、`diff` | 多文件 target 首个 + 「等 N 个文件」；diff 预览 ≤200 行/16KB；审批用 `itemId` 关联 cached changes |
| `mcpToolCall` / `dynamicToolCall` / `webSearch` / 未知 item | `agent-tool-call`/`agent-tool-result`；`codex:mcp:<server>.<tool>`、`codex:web_search` | `mcpToolCall` risk:`mcp`；`webSearch` risk:`network`；未知 → `agent-notice`，不崩 |
| `thread/tokenUsage/updated` | usage 汇总（`usageTotal`） | `total` 是 thread 累计：run 起点记 baseline，`usage = end.total - baseline`；缺字段 → 用 `last` 或 null |
| `turn/completed` | `agent-step-end` → `stream-end` / `stream-error` | `completed→agentStatus:'completed'`；`interrupted→'cancelled'`；`failed→'error'`（`turn.error` 摘要）；`inProgress` 非终态 |
| 服务端请求 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval` | `agent-approval-request` / `agent-approval-resolved`；`approval-request` / `approval-decision` | 见 §2.9；只回 accept/decline/cancel |
| `item/permissions/requestApproval`、`item/tool/requestUserInput`、`mcpServer/elicitation/request`、`item/tool/call` | `agent-notice`(warn) + 立即 fail-closed 拒绝 | 不挂起、不自动允许 |
| `error`/`warning`/`configWarning` 通知 | `agent-notice` | 脱敏摘要，不外泄原始堆栈 |
| `turn/plan/updated` / `item/plan/delta` | v2.2 只发 `agent-notice{code:'external_plan', message:摘要}` | 不渲染计划面板（v2.3 计划卡片） |
| 退出/超时/取消 | `stream-error` 或 `stream-end{cancelled:true}`；`run-end` | 终态唯一；`run-end.status` ∈ `completed/cancelled/error` |

- 终态 `stream-end` 增 `backend:'codex-cli'` 与 `external:{threadId, model, turnId?}`（有界）；`steps` 仍为 `boundStepSummaries`（≤64KB）同形摘要。
- 渲染层 `Agent.handleEvent` 必读：`agent-run-start.maxSteps:null`、`backend/external`；`agent-tool-call.source:'external'` 与自定义 `title/risk`（`toolMeta` 优先事件 title）；`agent-notice` 的 external 码。

### 2.7 L1 文本流式降级

L1 是「最低可用、不假装完整」的降级档（roadmap §3.1）：

- **触发**：`backendRegistry` 对某后端声明 `capabilities:{structuredEvents:false}`（v2.2 只有 codex-cli，声明 L2；v2.3 的其它引擎可先 L1）；或 codex-cli `initialize` 握手发现协议不兼容但文本协议仍可用 → 降为 L1（发 `agent-notice{code:'external_l1_degraded'}`）。
- **事件**：只发 `stream-start` → `stream-chunk{content}`（无 `reasoning_content` 细分）→ `stream-end{backend:'codex-cli'}`；**不发** `agent-step-start`、`agent-tool-call`、`agent-approval-request`（无步骤卡、无审批透传）。
- **必须明示**：`agent-notice{code:'external_l1_notice', level:'warn', message:'外部引擎自行管理工具与权限，本客户端不展示其步骤与审批。'}` + 界面引擎徽标（「Codex（L1）」）。
- **存储**：`run-header.external.level:'l1'`；run JSONL 只写 `step-start(step:1)` / 单条 `assistant` / `run-end`。
- **停止**：同 L2（`turn/interrupt` + kill）；**错误**：`stream-error code:'external_error'`（带退出码摘要）。
- **审批**：L1 期间若引擎仍发审批服务端请求 → 一律 `decline` + notice（fail-closed）。
- L1 界面不得用「审批」「允许一次」等词；不把 L1 显示成 L2 的步骤列表。

### 2.8 IPC / preload API 与事件名清单

**新增 IPC（全部 `handleTrusted`，主进程校验 sender）**：

| channel | 参数 → 返回 |
|---|---|
| `list-external-backends` | → `{ok, backends:[{id:'codex-cli', name, configured, enabled, available, version, minVersion, protocol, reason}]}` |
| `probe-external-backend` | `{backendId}` → 同上一项单对象 |
| `choose-external-engine-path` | `{backendId}` → 原生目录选择器 → `{ok, configured:true}`（不回传 path） |
| `clear-external-engine-path` | `{backendId}` → `{ok}`（清路径、enabled=false） |
| `set-external-engine-enabled` | `{backendId, enabled}` → `{ok, enabled}` |
| `test-external-engine` | `{backendId}` → `{ok, available, version, stage:'initialize', message?}` |

**preload.js 对应 camelCase**：`listExternalBackends()`、`probeExternalBackend(payload)`、`chooseExternalEnginePath(payload)`、`clearExternalEnginePath(payload)`、`setExternalEngineEnabled(payload)`、`testExternalEngine(payload)`。

**既有渠道改动**：`send-message-stream` 请求体加 `backend`；`agent-approval-response` 不变（decision 仍 `allow_once|deny`，可选 `feedback` 见 §4）；`get-agent-run`/`list-agent-runs`/`get-agent-tool-result` 不改即可读外部 run。

**推送事件（无新 channel，全部走现有 `agent-event` / `stream-*`）**：新增 `agent-todo`（§3）；`agent-run-start` 增 `backend/external`；`agent-tool-call` 的 `source:'external'`/`title`/`risk` 复用；`agent-notice` 新码：`external_backend_ready`、`external_backend_version_unverified`、`external_l1_notice`、`external_l1_degraded`、`external_full_auto_unsupported`、`external_approval_incomplete`、`external_plan`、`external_unavailable`；`stream-end` 增 `backend/external`。

### 2.9 审批语义（外部桥 `approvalBridge.js`）

```
Codex 服务端请求 {id, method, params}
 → 校验 run 活跃 / method 白名单 / params 结构
 → itemCache 查 item（fileChange 用 itemId 关联，2s 未等到 → fail-closed decline + notice）
 → broker.open({...source:'external', ...}) → agent-approval-request → 渲染层现有弹窗
 → agent-approval-response → broker.resolve → 回写 Codex：
      allow_once → { decision: 'accept' }
      deny       → { decision: 'decline' }
      cancelled  → { decision: 'cancel' }
```

- **只允许一次/拒绝**：永不回 `acceptForSession`、`acceptWithExecpolicyAmendment`、`applyNetworkPolicyAmendment`；`grantRoot` 只展示不应用；卡片文案写明「仅本次有效，不会记住」。
- **禁用 full-auto**：外部模式权限档只开放 `readonly` / `standard`。`permissionState` 权威态为 full-auto 时外部请求强制降级为 standard 并发 `agent-notice{code:'external_full_auto_unsupported'}`；UI 权限选择器在外部对话禁用「全自动」并说明。权限映射按 external-harness §3.6（readonly→read-only+never；standard→read-only+on-request，需真实 Codex 验证后固化）。
- **不可伪造**：不把 Codex JSON-RPC 原始 `id` 暴露给渲染层；渲染层不能构造 Codex 服务端请求的响应（只能走 `agent-approval-response` 的 broker 校验）。
- **未知/不支持服务端请求**：一律 fail-closed（JSON-RPC error 或 decline）+ notice，不挂起。并发多个审批由 broker 现有 pending 机制逐项独立回写。
- **取消**：`broker.cancelRun(requestId)` → 所有挂起项 `cancelled` → bridge 回 `cancel` → `turn/interrupt` → 杀树。

---

## 3. todo 只读清单数据流

### 3.1 `todo_write` 工具 schema（新增 `src/js/main/agent/tools/plan.js`）

```json
{
  "name": "todo_write",
  "description": "维护当前任务的待办清单，仅用于向用户展示进度。复杂任务可随时更新；不是审批，也不控制执行。",
  "parameters": {
    "type": "object",
    "properties": {
      "items": {
        "type": "array", "minItems": 1, "maxItems": 12,
        "items": {
          "type": "object",
          "properties": {
            "id": { "type": "string", "maxLength": 40 },
            "text": { "type": "string", "maxLength": 200 },
            "status": { "type": "string", "enum": ["pending", "in_progress", "completed"] }
          },
          "required": ["text", "status"]
        }
      },
      "explanation": { "type": "string", "maxLength": 500 }
    },
    "required": ["items"]
  }
}
```

### 3.2 校验与运行语义

- `permission: 'auto'`、`mutating: false`（不碰文件）；**在 `permissions.js` 的 `READONLY_ALLOWED_TOOLS` 白名单加入 `todo_write`**（只读档也允许——纯展示无副作用）。
- `prepareTodoWrite(args)` 校验/归一化：items 1–12 项（trim 后非空 text ≤200 字）；最多 1 个 `in_progress`（多个 → `invalid_arguments` 错误，不改状态）；status 必须三值之一；id 缺省按序生成 `t1..t12`；`explanation` ≤500。非法 → 返回 `{ok:false,error:{code:'invalid_arguments',message}}`，不抛异常。
- 成功返回当前清单 `{ok:true, items:[...]}`（文本 ≤4KB）。
- **纯展示、不进控制流**：不参与权限判定/审批；不改变步骤数、`maxSteps`、失败计数、`activeRuns` 状态机；不阻塞下一步；不产生审批弹窗。仅 `agent-guidance`（`context.js`）加一句：「复杂任务可维护 3–8 条 todo 帮助用户了解进度；todo 只是进度展示，不是审批或控制流。」
- **只内置**：不进外部后端工具列表（Codex 自有的 `turn/plan/updated` 另走 `agent-notice`，不混用）。

### 3.3 事件、存储、时间线

| 层 | 结构 |
|---|---|
| 事件 | `agent-todo {type:'agent-todo', step, items:[{id,text,status}], explanation?, ts, seq}` — 每次 `todo_write` 成功发一次全量快照（无 delta） |
| run JSONL | 新记录类型 `todo-updated {type:'todo-updated', step, items, explanation?}`；`session.js` `RECORD_TYPES` 加该类型；`buildRunSummary` 保留**最后一条** `todo-updated` |
| 消息摘要 | `message.agent.todos`（可选，≤2KB，`boundSummary` 内裁剪）：`{items, explanation?}` 最终快照，供 `appendHistoryTimeline` 还原 |
| 请求态 | `agent.js createRequestState` 增 `todos:null`；`handleEvent('agent-todo')` 写 `agent.todos={...}` |
| 时间线 | `agentUi.js` 渲染 todo 清单面板（pending / in_progress / completed，完成划线、可折叠）；`todo_write` 走常规 `agent-tool-call`/`agent-tool-result` 通道但不画普通工具卡（`updateToolCard` 按 `tool==='todo_write'` 跳过）；状态行按现有 `toolOrder` 统计（含 1 次，不做特殊处理） |

- **历史还原**：`appendHistoryTimeline` 读 `agent.todos` → 渲染同一面板；`get-agent-run` 读 `todo-updated` 记录同样可还原；旧记录无该类型 → 忽略不崩。
- 不写进 `stepSummary` 的 `toolCalls` 数组额外字段；`todo-updated` 不参与 `buildTranscript`（不喂回模型）。

---

## 4. 审批交互打磨落点

### 4.1 已有基线（不要重做）

`agentUi.js` 已有：`buildApprovalSummary` 白话首行（3093）；`createApprovalItem` 的「本次任务第 N 次确认」`agent-approval-seq`（3320）；命令卡片「完整命令」+「工作目录」`cwdAbsolute/cwdRelative`（3357–3360）；`impact` 预期影响（3392）；consent note（3400）；`agent-process-collapse-all`「收起全部」（984–997）；`submitApproval` 的「提交失败：…请重试」（3697）。这些是基线，只做扩展。

### 4.2 改动面

| 项 | 文件/落点 | 改动 |
|---|---|---|
| `reason` 为什么询问 | `loop.js`（工具 schema 可选 `purpose` 字段 → 校验前剥离，`purposeFor` 降级）；`agent-approval-request` 增 `reason`（≤300 字）；`agentUi.collectApprovalView` 读 `approval.reason` 并渲染 `<p data-field="reason">为什么询问：…</p>`（无则显示派生 purpose） | 模型自报原因进审批卡第一屏，不再只有工具名派生文案 |
| `commandActions` 命令动作摘要 | `tools/shell.js` 新 `createCommandActions(command)`（纯展示分类：读文件/列目录/搜索/测试/构建/网络/写入重定向；识别不了返回 []，**不做权限判断**）；`loop.js` 把结果写入 `agent-approval-request`/`agent-tool-call` 的 `commandActions`；`agentUi.createApprovalItem` 在命令区渲染 `data-field="commandActions"` 小标签 | 与 Codex 命令审批的「动作摘要」对齐；完整 command 仍滚动显示 |
| `deny` feedback ≤500 字 | `approvals.js`：`resolve(payload)` 在 `decision==='deny'` 时接受可选 `feedback`（string，trim；≤500 字，超过 → `invalid_feedback`）；`open()` 存；`agent-approval-resolved` 带 `feedbackPreview`（有界）；`loop.js` 的 `permission_denied` 错误文案附「用户说明：…」；run JSONL `approval-decision.feedback`。**不新增 decision 类型** | `agentUi.js` 拒绝按钮旁可展开「拒绝并说明」小输入（留空=普通拒绝），`submitApproval(approvalId,'deny',btn, feedback)` 随现有 IPC 传 `feedback` |
| 「每次都会单独询问」提示 | `agentUi.createApprovalItem` consent note 文案改为含「此操作每次都会单独询问；不会记住为会话或永久授权」；`#agent-approval-modal` footer footnote 同句；`#agent-approval-desc` 加「允许前不会产生任何改动」 | 文案级，无逻辑 |
| 权限差异提示 | `agentUi.collectApprovalView` 返回 `backend`/`permissionMode`；外部审批（`approval.external` 存在）在卡片顶部加 `data-field="externalNote"`：「外部引擎（Codex）审批：仅本次有效；沙箱与权限策略由 Codex 管理，不保证读取范围」；内置 full-auto/readonly 文案沿用 `applyProcessPermission` | 只显示，不改变决定 |
| 失败重试说明 | `agentUi.submitApproval` 错误分支：区分 `stale`（已失效，不再显示）与暂时失败——文案「提交失败不代表已拒绝：操作尚未执行，可重试或停止运行」；按钮恢复可点（已有 `restoreApprovalItem`） | 文案 + 错误分类，无新状态 |
| 过程块「收起全部」 | 现状只在 `createProcessShell`（活动消息）。`appendHistoryTimeline` 历史条同样生成同一按钮（复用 `agent-process-collapse-all`），只作用 `closest('.agent-timeline, .message-scroll')` 范围；`rememberProcessOpen(runId,false)` 已做 | 历史时间线覆盖；不做全局一键 |

### 4.3 DOM / 字段清单（测试用）

- `#agent-approval-modal`：不改结构；`#agent-approval-desc` / footer footnote 文案改；新增各行由 `createApprovalItem` 动态生成：`data-field="reason"`、`data-field="commandActions"`、`data-field="feedback"`（`<textarea maxlength=500>`）、`data-field="externalNote"`。
- `agent-approval-request` 新增可选字段：`reason`、`commandActions`、`external:{itemId,threadId,turnId}`；`agent-approval-resolved` 新增 `feedbackPreview`。
- `approvals.js` 的 `VALID_DECISIONS` 仍只有 `allow_once`/`deny`（不得扩）。

---

## 5. 数据兼容与回滚

| 新增字段（可选，缺省=旧语义） | 位置 | 旧版本行为 |
|---|---|---|
| `backend: 'builtin'\|'codex-cli'` | `chats[i]` | 忽略未知字段 → 按 builtin 渲染 |
| `externalThreads: {codex-cli:{threadId,workspaceId,model,updatedAt}}` | `chats[i]` | 忽略；主进程以 run header 为权威 |
| `message.agent.backend`、`message.agent.todos`（≤2KB） | 消息 `agent` 摘要 | 忽略未知字段；旧摘要仍渲染 |
| `run-header.external {backend,protocol,threadId,model,backendVersion,startedWith,level}` | run JSONL | 旧读方忽略未知 key；无外部的 run 按 builtin |
| `todo-updated` 记录类型 | run JSONL | 旧 `buildRunSummary` default 忽略；旧 `RECORD_TYPES` 只影响写入，不影响读 |
| `settings.externalEngines`（主进程独占） | settings 新段 | 旧版看不到；重新配置即可 |

- **只增不改**：不删旧字段，不改旧字段语义，不重写用户数据，无迁移脚本（lazy 默认）。
- **`schemaVersion: 2` 保持**（v2.1 已是 2）：导出包含 `backend`/`externalThreads`/`agent.todos`，导入 `sanitizeImportedChat` 对白名单放行（`backend` 只允许白名单值，否则 `builtin`）；旧 v2.0/v2.1 导入仍接受。
- **外部不可用只读降级**：`chat.backend==='codex-cli'` 但引擎未配置/被删/版本过低 → 对话可打开、历史（`agent` 摘要+run 记录）只读可看；发送被禁止并显示 `agent-notice{code:'external_unavailable'}` + 「改用自带 Agent 重试」按钮（用户确认后才切 `backend:'builtin'` 并重发，**不静默切换**、不丢已输出文本）。
- **回滚**：降级到 v2.1.1 仍可读全部对话文本与旧时间线；未知字段被忽略，不崩。回滚后 `externalEngines` 不生效，重新配置即可。
- 不导出 `executablePath` 到任何对外文件；`get-settings` 看不到路径。

---

## 6. 安全约束（必须逐条有测试）

1. **子进程最小环境变量**：白名单 `PATH/Path, SystemRoot, windir, SystemDrive, ComSpec, PATHEXT, TEMP, TMP, HOME, USERPROFILE, APPDATA, LOCALAPPDATA, LANG, NUMBER_OF_PROCESSORS, NoDefaultCurrentDirectoryInExePath=1`，以及原进程存在时的 `CODEX_HOME`；**不继承** `CHAT_IN_ONE_*`、`OPENAI_API_KEY`、`DEEPSEEK_API_KEY` 及任意 chat-in-one 服务商密钥。日志只记键名不记值。
2. **不注入 chat-in-one API Key**：不传 `providerId` 解析出的 key/endpoint 给外部引擎；不加 Codex `-c` 凭据；外部模式隐藏模型选择器，显示「Codex 使用自身登录与配置」。
3. **工作区路径主进程校验**：只接受 `workspaceId` → `workspaces.resolveWorkspace(workspaceId)` 的真实路径做 `cwd`；渲染层传入的任何 path 一律忽略/拒绝；无工作区不 spawn；切换工作区清 `externalThreads`；不传 `--add-dir` 等附加目录。
4. **提示注入边界（外部输出是不可信数据）**：外部引擎的 item 文本、工具名、命令、路径、diff、错误全部当 untrusted；渲染层只用 `textContent` 转义 + 现有 `renderMarkdownSafe`（DOMPurify），不拼 `innerHTML`、不塞进 DOM 属性；主进程不把原文当指令执行；不读外部路径做本地文件操作。
5. **协议边界**：单行 ≤8MB（超限终止）；`params/result` 取白名单字段进事件；未知 item → notice；未知服务端请求 fail-closed；stderr 环形 32KB 脱敏；不把原始 JSON 整段回显。
6. **权限语义**：外部只 `readonly`/`standard`；full-auto 禁用；审批只 `allow_once`/`deny`；不自动 `acceptForSession`；`readonly` 档下任何意外审批自动 decline。
7. **不把外部引擎当沙箱**：UI 与文档明示「外部引擎是用户本机程序，拥有当前用户权限，沙箱只做文件效果策略，不保证读取范围」。
8. 日志：只记 runId/backend/threadId 前缀/版本/耗时/错误码/截断摘要，不记完整协议消息与模型输入输出。

---

## 7. 测试策略与夹具

### 7.1 分层

| 层 | 文件（建议） | 内容 |
|---|---|---|
| 单测（Jest，无 Electron/无真实 Codex） | `test/unit/agent-external-process.test.js`、`agent-external-eventmap.test.js`、`agent-external-approval.test.js`、`agent-todo.test.js`；扩 `agent-permissions.test.js` | processHost 分帧/半行/CRLF/超大行/坏 JSON/stdin 背压/stderr 环；jsonRpcClient id 关联/超时/未知方法 fail-closed；eventMap 每个 fixture → 预期 `agent-*`/`stream-*` 事件与 run 记录；approvalBridge accept/decline/cancel、itemId 关联、超时 fail-closed、并发；probe 版本解析与缓存；权限档映射（full-auto 拒绝）；todo 校验上限 |
| 协议契约 | `test/fixtures/codex-app-server-schema-0.147.0.json`（`codex app-server generate-json-schema` 导出）+ `codex-scenarios/*.json` | 用 schema fixture 断言方法/字段名存在；schema 变更即红 |
| Electron E2E（新 `npm run test:external` → `test/electron/agent-external.cjs`） | 仿 `agent-loop.cjs`：临时 userData、临时工作区、隐藏 BrowserWindow、真实 preload/IPC | 选 codex-cli → 流式文本/工具卡 → `agent.backend='codex-cli'`；命令审批允许/拒绝 → 后端收到 `accept/decline`（绝不 `acceptForSession`）；文件变更审批 itemId 关联/diff 缺失 fail-closed；取消 → `turn/interrupt` + 杀树 → cancelled；崩溃/超时 → stream-error；版本过低 → 禁用；env 隔离（假引擎回显 env 键名，断言无 chat-in-one 密钥）；full-auto 禁用；回退 builtin 正常；L1 降级文案 |
| 真实 Codex 冒烟（手动/夜间，`CHAT_IN_ONE_CODEX_SMOKE=1`） | `test/electron/codex-smoke.cjs`（默认跳过） | 真登录跑 initialize/thread/turn/审批/取消/usage/thread resume；**固化 §2.9 权限映射的前提** |
| 回归 | `npm test`、`test:electron`、`test:agent`、`test:stress`、`agent-only` | 全绿；既有断言不改；docs/test-change-log-v2.md 追加 §14 |

### 7.2 模拟引擎子进程（关键夹具）

`test/fixtures/fake-codex-app-server.cjs`（Node 脚本，被测试用 `CHAT_IN_ONE_CODEX_BIN` 指向）：

- 读 stdin 逐行 JSON-RPC：收到 `initialize` → 回 `{userAgent, platformOs}`；`thread/start|resume` → 回 `{thread:{id:'thr_fake_1'}}`；`turn/start` → 按 `FAKE_CODEX_SCENARIO`（`happy` / `approval-allow` / `approval-deny` / `filechange` / `cancel` / `crash` / `timeout` / `plan`）脚本发 `turn/started`、`item/agentMessage/delta`、`item/started/completed`、`item/commandExecution/requestApproval`（等待客户端回 decision 后再发下一帧）、`turn/completed`；收到 `turn/interrupt` → 回 `turn/completed{status:'interrupted'}`；收到未知名 → JSON-RPC error。
- 另外 `fake-codex.cmd`/`fake-codex.js`：`--version` 打印 `codex-cli 0.147.0`（场景可选 0.140.0 测 too old）；把收到的 method 与 env 键名写 `logPath` 供断言；`--hang` 模拟无响应。
- `eventMap` fixture：以 schema 构造的 `codex-notifications/*.jsonl`（录制/手写）直接喂 `eventMap.mapNotification` 断言输出。

---

## 8. 里程碑 M1 / M2 / M3 与依赖顺序

| 里程碑 | 范围（可独立验收） | 新增模块（主要） | 修改模块（主要） |
|---|---|---|---|
| **M1 外部后端骨架**（可内部试用，L1 可用） | settings 配置段/探测/选择 UI、`send-message-stream` 路由、进程宿主、initialize/thread/turn、文本流、停止、退出码/错误 | `agent/external/{backendRegistry,probe,processHost,jsonRpcClient,codexAppServer,run}.js`、`test/fixtures/fake-codex-app-server.cjs` | `ipc.js`（路由+6 个新 IPC）、`preload.js`（6 个新方法）、`store.js`（externalEngines 默认值）、`settings.js`（外部引擎设置页）、`chat.js`（chat.backend 选择/切换确认）、`agent.js`（buildRequestFields 带 backend、handleEvent 外部字段）、`agentUi.js`（外部徽标/状态行）、`session.js`（createRun external） |
| **M2 结构化事件 + 审批桥（L2）** | eventMap 全量：工具卡/usage/终态/`agent-notice`、approvalBridge 命令+文件变更审批、itemCache、外部权限映射（full-auto 禁用）、run JSONL 摘要、历史渲染 | `agent/external/{eventMap,approvalBridge}.js`（完整）；test 扩展 | `agent/external/run.js`（接 eventMap/approvalBridge）、`agentUi.js`（source:'external' 工具卡、`externalNote`、权限差异）、`agent.js`（state 外部字段）、`session.js`（buildRunSummary/外部摘要）、`ipc.js`（permission 校验）、`permissionState` 相关读取（不落盘） |
| **M3 todo 只读清单 + 审批交互打磨 + 回归** | `todo_write` 工具/schema/校验/事件/存储/时间线；审批 reason、commandActions、deny feedback、每次询问提示、失败重试说明、收起全部历史；全量回归+文档 | `agent/tools/plan.js`、`test/unit/agent-todo.test.js` | `agent/tools/registry.js`（注册 todo_write）、`loop.js`（todo 状态/事件、reason/commandActions 入审批）、`context.js`（AGENT_GUIDANCE 一句）、`permissions.js`（READONLY 白名单加 todo_write）、`tools/shell.js`（createCommandActions）、`approvals.js`（feedback）、`session.js`（RECORD_TYPES + todo-updated）、`agent.js`（todos 状态）、`agentUi.js`（todo 面板+审批字段）、`index.html` 文案 |

**依赖顺序**：M1 → M2 → M3（硬依赖：M2 的 eventMap/approvalBridge 依赖 M1 的 processHost/jsonRpcClient/run 骨架；M3 的 todo 依赖 M2 冻结的事件信封）。M3 内「todo」与「审批打磨」互不依赖，可并行；审批打磨的纯 UI 文案项可在 M1 后提前插入但不得改事件契约字段。文件归属建议：M1 主攻 `external/* + ipc/preload/settings`；M2 主攻 `eventMap/approvalBridge + agentUi`；M3 主攻 `tools/plan + approvals + agentUi`。每阶段结束按团队约定 git commit 并推 origin/master，跑 `npm test` 相关新增套件 + 既有四项回归。

**工作量**：M1 ≈ 3–4 人日；M2 ≈ 3–4 人日；M3 ≈ 4–6 人日（todo 2–3 + 审批打磨 1–2 + 回归/文档 1），合计 ≈ 10–14 人日（与 roadmap §3 的 10–18 人日量级一致）。

---

## 9. 风险与未决

| 风险 | 缓解 |
|---|---|
| Codex app-server 是 experimental，schema 逐版漂移 | 最低版本 0.147.0 + `initialize` 握手 + `codex-app-server-schema-0.147.0.json` fixture 回归；未知字段忽略、未知请求 fail-closed；版本不同发 notice |
| `standard` 权限映射（read-only 沙箱 + on-request）未在真实 Codex 验证 | 真实冒烟（§7.1）通过前不开放 standard，先只开放 readonly；验证清单照 external-harness §3.11 |
| 文件变更审批只给 itemId 无 diff | itemCache 关联 `item/started`/`patchUpdated`；2s 超时 fail-closed decline + `external_approval_incomplete` notice；不弹缺信息的卡 |
| 子进程泄漏/孤儿进程（Windows .cmd 派生） | 每次 run 一进程；取消 `turn/interrupt` → `taskkill /T /F`；`before-quit`/webContents 销毁钩子；超时杀树；E2E 断言无残留 |
| 用户误以为外部引擎仍是「工作区硬边界」 | UI 显式提示（`externalNote`/权限差异）；文档写清沙箱不限制读取；外部不可用只读降级 |
| todo 被模型忽略（纯自愿） | `AGENT_GUIDANCE` 一句引导；不做强保证；无强制步骤 |
| `agentUi.js` 3754 行大文件改动冲突 | 只加分支/字段读，不重构；`collectApprovalView` 保持签名兼容（新增可选返回字段） |

**未决**：外部模式是否 `standard` 默认开放（建议先 readonly 观察）；外部 thread 跨 workspace 清理时机与 `save-chats` 的字段清理归属（建议主进程在 `get-chats` 后的 `reconcile` 做）；是否把 `externalThreads` 只存 run header 不存 chat（本方案两者都存、header 权威）。这些问题按 external-harness §3.14 的确认项归口，不阻塞 M1。

---

## 10. 验收检查点（按里程碑命令）

| 里程碑 | 命令（新增套件） | 必须通过的关键点 |
|---|---|---|
| M1 | `npm test -- agent-external-process agent-external-probe agent-external-rpc`；`node test/electron/agent-external.cjs --scenario text` | 选 path 后 `list-external-backends.available=true`；`backend:'codex-cli'` 发送 → `stream-chunk` 文本 → `stream-end`；停止 → `turn/interrupt` → `cancelled`；未配置 → 入口禁用 + reason；`get-settings` 不含 path；`save-settings` 不能覆盖 externalEngines |
| M2 | `npm test -- agent-external-eventmap agent-external-approval`；`node test/electron/agent-external.cjs`（全场景） | 工具卡（command/fileChange）进入现有 timeline；审批弹窗允许/拒绝 → 反向 `accept/decline`；绝不出现 `acceptForSession`；取消挂起审批 → cancelled；usage baseline 差分；run JSONL run-header.external；外部 full-auto 被拒绝/降级提示；`agent-ui` 外部徽标/状态行 |
| M3 | `npm test -- agent-todo`；既有四项全量回归（`npm test`、`npm run test:electron`、`npm run test:agent`、`npm run test:stress`、`npm run test:agent-only`） | `todo_write` 1–12 项/1 个 in_progress/≤200 字校验；`agent-todo` 渲染+历史还原；`todo-updated` JSONL；审批 `reason`/`commandActions`/deny feedback ≤500/每次确认文案；全量用例无回归，旧数据可读 |

每阶段结束时跑一遍 `npm test` 与受影响 E2E；`docs/test-change-log-v2.md` 记录新增/改动（不删除既有断言）。

---

## 附录 A：关键接口示例（供实现/测试对照）

### A.1 `send-message-stream` 外部请求（仅 delta 字段）

```jsonc
{
  "chatId": "chat-1", "requestId": "req-1",
  "backend": "codex-cli",           // 'builtin' | 'codex-cli'（缺省 builtin）
  "workspaceId": "ws-default",      // 必填；主进程 resolve 后作 cwd
  "permissionMode": "standard"      // 外部只接受 readonly | standard
  // 其它字段（modelCapabilities/mcpServerIds/agentRunRefs/systemPrompt…）外部模式忽略
}
```

### A.2 `list-external-backends` 返回

```json
{ "ok": true, "backends": [{ "id": "codex-cli", "name": "Codex CLI", "configured": true, "enabled": true,
  "available": true, "version": "0.147.0", "minVersion": "0.147.0", "protocol": "codex-app-server", "reason": null }] }
```

### A.3 外部 run-start 事件（`agent-event`）

```json
{ "type": "agent-run-start", "chatId": "chat-1", "requestId": "req-1", "runId": "r-…",
  "backend": "codex-cli",
  "external": { "level": "l2", "protocol": "codex-app-server", "threadId": "thr_…", "model": "gpt-5-codex", "version": "0.147.0" },
  "maxSteps": null, "permissionMode": "standard" }
```

### A.4 `agent-todo` 事件

```json
{ "type": "agent-todo", "step": 2,
  "items": [ { "id": "t1", "text": "读 package.json", "status": "completed" },
             { "id": "t2", "text": "修 build 脚本", "status": "in_progress" } ],
  "explanation": "先定位构建入口" }
```

### A.5 外部审批请求（`agent-approval-request` 新增字段）

```json
{ "type": "agent-approval-request", "approvalId": "…", "callId": "item_1", "step": 1,
  "tool": "codex:command", "source": "external", "risk": "command", "title": "执行命令",
  "reason": "需要运行测试", "commandActions": [ { "type": "test", "label": "运行 npm test" } ],
  "target": { "command": "npm test", "cwd": "D:\\…\\workspace", "cwdRelative": ".", "operation": "command" },
  "external": { "itemId": "item_1", "threadId": "thr_…", "turnId": "turn_1" } }
```

### A.6 外部错误/notice 码（约定）

`stream-error.code`：`external_backend_invalid`、`external_workspace_required`、`external_initialize_timeout`、`external_process_exited`、`external_timeout`、`external_protocol_error`、`external_incompatible`、`external_unavailable`。
`agent-notice.code`：`external_backend_ready`、`external_backend_version_unverified`、`external_l1_notice`、`external_l1_degraded`、`external_full_auto_unsupported`、`external_approval_incomplete`、`external_plan`、`external_unavailable`。
