# chat-in-one v2.2 M1 安全评审（外部 Agent 后端骨架）

> 复评更新（2026-12-18，HEAD `5a2d7fe`）：见 §7；复评结论 **Go**（§0 的 No-Go 只针对原 HEAD `a802051`）。

- 评审日期：2026-12-18
- 评审对象：HEAD `a802051`（M1 实现提交 `a180fe5` + 测试修复 `a802051`）。**行号均指 HEAD `a802051`**；评审期间工作区另有未提交改动（`backendRegistry.js`/`run.js`/`test/unit/agent-external-process.test.js` 等，见 §2 B2 末尾「评审期间进展」），不影响本报告对 HEAD 的结论。
- 评审范围：`src/js/main/agent/external/{backendRegistry,probe,processHost,jsonRpcClient,codexAppServer,run}.js`、`src/js/main/ipc.js`、`src/js/main/store.js`、`src/js/main/agent/loop.js`、`src/js/main/agent/session.js`、`src/js/externalEngines.js`、`src/js/agent.js`、`src/js/agentUi.js`、`src/js/mcp.js`、`src/js/chat.js`、`src/js/export.js`、`preload.js`、`index.html`
- 依据：`docs/handoff/v2.2-安全工程师.md`（10 项检查点）、`docs/agent-v2.2-arch.md` §2、`docs/agent-v2.2-prd.md` §6.1–6.2（AC-1..AC-11）、`docs/agent-v2.2-external-harness-arch.md` §1.2/§3.3/§3.5/§3.6、`docs/agent-v2.2-m1-notes.md`
- 说明：本次只评审、只写文档，未改 `src/`、未提交。为核实协议字段，用本机 `codex-cli 0.147.0` 做了最小 app-server 探测（见 §5），未运行完整业务。

## 0. 结论

**No-Go。**

M1 的安全设计主体方向正确（配置主进程独占、最小环境变量、cwd 取主进程真实路径、L1 不造假、外部禁用 full-auto、未知 backend fail-closed、输出按不可信处理），但有 **2 项阻断**：

1. **B1（安全/生命周期）退出时不等待、不终止外部子进程**：`shutdownAgentRuns` 只对内置 run 等待，外部 run 只被 `abort()` 后立即返回；`before-quit` 有 1.6s 上限，之后 `app.quit()`，外部子进程（以及它派生的命令树）可能残留。
2. **B2（真实协议不可用）`turn/start` 的 `sandboxPolicy` 类型错误**：代码传字符串 `'read-only'`，Codex 0.147.0 schema 与实测均要求对象；真实引擎下**每次外部 run 都会在 `turn/start` 被拒**（`-32600`），M1 从未在真实 Codex 上跑通，单测夹具不校验字段类型所以没暴露。修法必须保留 `thread/start` 的 `sandbox:'read-only'` 或在 `turn/start` 传对象，**不得**为了“跑通”删掉沙箱字段。

另有 **13 项应修**（R1 并发上限 TOCTOU、R2 主进程未以 `chat.backend` 为权威、R3 permissionMode 未取更严、R4 `CHAT_IN_ONE_CODEX_BIN` 打包版仍生效、R5 probe/test 可 spawn 未配置二进制、R6 坏行/超长行未接入 run、R7 取消后仍 spawn 并起 turn、R8 `runCapture` 超时只杀直接子进程、R9 外部 run 未登记工作区占用、R10 恢复/继续执行对外部 run 误用、R11 AC-11 降档无原因提示、R12 `request-agent-permission-mode` 可为外部对话授予 full-auto、R13 进程/协议错误 notice 可能泄露可执行文件路径）和 10 项建议（S1–S10）。

## 1. 10 项检查点逐条结论

| # | 检查点 | 结论 | 关键证据 |
|---|---|---|---|
| 1 | 外部引擎配置主进程独占 | **通过** | `ipc.js:240-245` get-settings 用 `store.publicExternalEngines`（`store.js:81-91` 只给 `configured/enabled`，无 path）；`ipc.js:341-347` save-settings 丢弃渲染层 `externalEngines` 并回填归一化旧值；`ipc.js:478-507` 路径仅经原生 `showOpenDialog` + 绝对路径/`isFile` 校验写入；`store.js:58-68` 归一化只保留 `executablePath/enabled/selectedAt`。渲染层无 path/args/env/cwd 入口。 |
| 2 | 子进程 spawn / env / cwd / 可执行路径 | **部分通过** | env 白名单 `processHost.js:18-21,23-50`（无 `CHAT_IN_ONE_*`/API Key；`NoDefaultCurrentDirectoryInExePath=1` 在 48）；cwd 来自 `workspaces.resolveWorkspace`（`run.js:167-171`，`run.js:216`）；参数固定 `backendRegistry.js:11`、`codexAppServer.js:18-27`；`.cmd` 走 `cmd.exe /d /s /c` 加引号（`processHost.js:57-72`，`windowsHide:true` 在 87）。**问题**：`CHAT_IN_ONE_CODEX_BIN` 打包版仍生效（`probe.js:73-82`，无 `app.isPackaged` 检查）；probe/test 会 spawn 未配置/未启用二进制（`probe.js:84-89`、`ipc.js:442,463,541`）。见 R4/R5。 |
| 3 | JSONL 解析与协议 | **部分通过** | 单行 8MB 上限（`processHost.js:11,109-114`）；stderr 32KB 环（`processHost.js:12,136-142`）；坏行容错（`processHost.js:124-129`）；未知服务端请求回 `-32601`（`jsonRpcClient.js:53-65`）；`close` 拒绝 pending（`jsonRpcClient.js:113-118`）；所有服务端请求在 L1 一律拒绝（`run.js:243-247`）。**问题**：`run.js` 未传 `onBadLine`，坏行静默丢弃（`codexAppServer.js:26` 透传，但 `run.js:214-250` 未给）；带换行的超长行只 `fail()` 不终止（`processHost.js:120-123`）；`fail` 只发 notice 不终止 run（`run.js:248-249`）。见 R6。 |
| 4 | 外部输出不可信 | **通过** | 仅 `item/agentMessage/delta` 的 `delta` 字符串进 `stream-chunk`（`run.js:217-226`）；notice 经 `truncateNotice` 去 C0 并截 600（`run.js:45-48,107-111`）；渲染层 notices 用 `textContent`（`agentUi.js:1623`），助手文本走既有 `renderMarkdownSafe`；`externalEngines.js` 全 `textContent`（`:43-109`）。未把 Codex 原始对象直传渲染层。 |
| 5 | 外部禁用 full-auto | **部分通过** | 主进程强制映射 `backendRegistry.js:55-68`，`run.js:182-188` 发 `external_full_auto_unsupported` notice；`codexPolicyFor` `70-76`（readonly=read-only+never，standard=read-only+on-request）；渲染层降级并禁用全自动（`agentUi.js:625-645`）；请求侧只发 readonly/standard（`agent.js:793-800`、`chat.js:1001-1009`）。**问题**：run.js 信任渲染层 `data.permissionMode` 而非权威态取更严（`run.js:183`）；`request-agent-permission-mode` 可为外部对话授予 full-auto（`ipc.js:815-892`）；渲染层降档无原因提示（AC-11）。见 R3/R12。 |
| 6 | 并发与生命周期 | **不通过** | 同对话单 run 有守卫（`run.js:176-180` + `loop.js:1358-1371`）；并发上限 3（`run.js:18-20,172-175`）但检查在 `await probe` 之前、登记在 `run.js:251`，存在 TOCTOU；`finally` 里 `close(3000)`→`killTree`（`run.js:361-367`），`killTree` 用 `taskkill /T /F`（`processHost.js:153-181`），空闲看门狗 180s（`run.js:22-25,139-148`）。**阻断**：退出不等待外部 run（`loop.js:1327-1336`，`main.js:78-110`）。见 B1/R1/R7/R8。 |
| 7 | 数据边界 | **通过** | run header 只增 `backend/external`（`session.js:539-540`），`external` 走白名单并截 200（`session.js:50-58`）；`message.agent.backend/external` 只增（`agent.js:1682-1689`）；`schemaVersion` 仍为 2（`export.js:56`）；旧数据不重写。`chat.externalThreads` 仅渲染层字段，主进程以 run header 为准（`run.js:52-67`）。 |
| 8 | 路由白名单 | **通过** | `ipc.js:416-427`：缺省/空/`builtin` → 内置；`codex-cli` → 外部；未知 id 也进外部 handler，由 `run.js:152-156` 返回 `external_backend_invalid`，不回落内置、不 spawn。**但**主进程不校验 store 里 `chat.backend`（见 R2）。 |
| 9 | MCP 外部隐藏 | **部分通过** | UI 隐藏 `mcp.js:271`（`if (chat.backend === 'codex-cli') { control.hidden = true; return; }`，紧邻 268 的 legacyComparison 分支）；主进程外部路径根本不读 `mcpServerIds`（`run.js` 全文件无该字段），只取最后一条用户文本（`run.js:69-79`）。**但**若渲染层对 `chat.backend==='codex-cli'` 的对话发 `backend:'builtin'`，会走内置 loop 并可使用 MCP/full-auto（见 R2）。 |
| 10 | 不造假 L1 | **通过** | `backendRegistry.js:21-31` 声明 `level:'l1'`、`structuredEvents:false`、`approvalBridge:false`；`run.js` 只发 `stream-start`(257)、`stream-chunk`(223)、`stream-end`(130)/`stream-error`(118)、`agent-run-start`(300-307, `maxSteps:null`)、`agent-notice`；无 step/tool/approval 事件；`run.js:299` 明示「外部引擎自行管理工具与权限，本客户端不展示其步骤与审批」；`agent.js:315-322` 徽标「Codex（L1）」。run JSONL 的 `step-start/step-end` 属存储记录，不上屏为步骤卡。 |

## 2. 阻断（必须修复后才能发布）

### B1 退出时不等待、不终止外部子进程

- **证据**：`loop.js:1327-1340` `shutdownAgentRuns` 先对内置 runs `abort()`，再调用 `externalShutdownHooks`（`run.js:252-255` 注册的钩子只做 `controller.abort()`），随后 `if (!runs.length) return;`（`loop.js:1336`）——**只等待内置 `activeRuns` 的 `done`**。`main.js:78-110` `before-quit` 用 `boundedStep(shutdownAgentRuns(1500), 1600)`（`main.js:97`），超时或返回后 `app.quit()`（`main.js:109`）。外部 run 真正清理在 `run.js:361-367` 的 `finally`（`close(3000)` → 超时 `killTree`），取消分支还要先 `await interruptTurn`（最长 5s，`run.js:331-333`），这些都不会被 `before-quit` 等到。
- **攻击/故障场景**：用户在外部 run 执行命令（Codex 的 command runner 孙进程）期间退出应用，或外部引擎在 `turn/interrupt` 阶段卡住。`shutdownAgentRuns` 立即返回，Electron 进程退出；`codex` 子进程可能靠 stdin EOF 退出，但它派生的命令（编译、测试、脚本）**不随父进程 stdin 关闭而死**，继续以当前用户权限在后台运行。对「提示注入让外部引擎执行长任务/持久化命令」的场景，这是退出兜底失效。
- **修复建议**：
  1. `shutdownAgentRuns` 必须等待外部 run 的清理：给 `registerExternalRunShutdown` 的钩子返回一个 Promise（`abort` + `close`/`killTree`），`shutdownAgentRuns` 把所有外部钩子的 Promise 与内置 `runs` 一起 `Promise.race`/`Promise.all` 并纳入同一个 `timeoutMs` 预算；
  2. `activeExternalRuns` 目前只计数，应改为可等待的登记表（`Map<controller, {done}>`），`finally` 里 resolve `done`；
  3. 退出预算内若未完成，直接 `killTree()`（`taskkill /T /F`）同步兜底，再让 `app.quit()` 继续；
  4. 增加测试：伪造一个挂起的 app-server（`test/fixtures/fake-codex-app-server.cjs` 已有 hang 模式），断言 `shutdownAgentRuns` 返回前已调用 `taskkill`/子进程已退出。

### B2 `turn/start` 的 `sandboxPolicy` 类型与 Codex 0.147.0 不符（真实引擎每次 run 都失败）

- **证据（HEAD `a802051`）**：`run.js:316` `sandboxPolicy: policy.sandbox`，`policy.sandbox` 是字符串 `'read-only'`（`backendRegistry.js:73-76`）。`run.js:262` 的 `thread/start` 传 `sandbox: policy.sandbox`（字符串，与 schema 一致）。
- **实测（本机 `codex-cli 0.147.0`）**：
  - `codex app-server generate-json-schema` 显示：`ThreadStartParams.sandbox` 是 `SandboxMode` 字符串（`read-only`/`workspace-write`/`danger-full-access`）；`TurnStartParams.sandboxPolicy` 是 `SandboxPolicy`（`oneOf` 对象，如 `{type:'readOnly',networkAccess:false}`、`{type:'workspaceWrite',...}`、`{type:'dangerFullAccess'}`）。
  - 探针（`initialize` → `thread/start` → `turn/start`）：`thread/start` 带 `sandbox:'read-only'` 成功；`turn/start` 带 `sandboxPolicy:'read-only'` 被拒：`{"code":-32600,"message":"Invalid request: invalid type: string \"read-only\", expected internally tagged enum SandboxPolicyDeserialize"}`；改为对象 `{type:'readOnly'}` 或 `{type:'readOnly',networkAccess:false}` 均成功（实测 `{type:'readOnly'}` 可接受，networkAccess 有默认 false）。
  - 另实测：`turn/interrupt` 必须带 `turnId`，否则 `-32600 missing field turnId`；HEAD 的 `run.js:333` 只传 `{threadId}`，即使 B2 修好，取消时 interrupt 也会被拒（随后靠 `close`/`killTree` 兜底，但会有 5s 等待）。
- **影响**：M1 外部 run 在真实 Codex 上**必然**在 `turn/start` 抛 `external_rpc_error` 并以 `stream-error` 结束（`run.js:352-360`），功能不可用；`test/unit/agent-external-ipc.test.js` 的夹具不校验字段类型，所以测试全绿。更危险的是修复时容易被“去掉 sandboxPolicy 让它跑通”带偏——必须保证 `thread/start` 的 `sandbox:'read-only'` 保留，或 `turn/start` 改传正确对象；**禁止**传 `dangerFullAccess` 或省略 thread 的 `sandbox`。
- **修复建议**：`codexPolicyFor` 同时返回 `{ sandbox: 'read-only', sandboxPolicy: { type: 'readOnly' }, approvalPolicy }`；`run.js:316` 传 `policy.sandboxPolicy`；取消时把 `turnId` 传给 `turn/interrupt`（`run.js:333`）；为 fake fixture 加最小 schema 校验（字符串 sandboxPolicy 应报错、interrupt 缺 turnId 应报错），并在真实 Codex 上补一条 `CHAT_IN_ONE_CODEX_SMOKE=1` 冒烟（`docs/agent-v2.2-m1-notes.md:91` 已列为遗留）。
- **评审期间进展（未提交，供复评核对）**：工作区已出现修复：`backendRegistry.js:76-81` 返回对象形 `sandboxPolicy`，`run.js` 改为 `sandboxPolicy: policy.sandboxPolicy` 并记录 `turnId` 传给 `turn/interrupt`（对应 `test/unit/agent-external-process.test.js:73-76` 的期望更新）。该修复方向正确，但**尚未提交、未在真实 Codex 上冒烟**；复评时需确认提交内容与上述实测一致，且没有删除 `thread/start` 的 `sandbox:'read-only'`。

## 3. 应修（发布前应修；至少 R1/R2/R3/R4/R5/R6/R7 建议同版）

### R1 并发上限 3 存在 TOCTOU

- **证据**：`run.js:172-175` 检查 `getActiveExternalRunCount() >= MAX_EXTERNAL_RUNS`，随后 `run.js:176` 占用对话控制器、`run.js:191` `await probe.probeExternalBackend`、`run.js:214` spawn、`run.js:251` 才 `activeExternalRuns.set`。窗口跨越 probe（缓存未命中/刷新时执行 `--version` 子进程）、`initialize`（15s）、`thread/start`（20s）。
- **场景**：渲染层并发发 4+ 个 `send-message-stream`（不同 chat、不同 `requestId`），在第一个请求完成 `initialize` 前，其余请求都读到计数 0/1/2 并通过检查，最终同时运行 4+ 个 codex 进程，突破「上限 3」的资源/风险约束。
- **修复**：在第一个 `await` 之前就做「预留」（`reserveExternalSlot()` 返回 release 函数，或把 `activeExternalRuns` 的登记前移到检查处并用 `try/finally` 释放）；计数包含 probe/test 触发的进程，或明确它们不计入但串行化。

### R2 主进程未以 store 的 `chat.backend` 为权威

- **证据**：`ipc.js:416-427` 只按 `requestData.backend` 路由；`run.js` 不读 `store.get('chats')` 校验 `chat.backend`；`loop.js` 无任何 `backend` 判断（`git grep backend src/js/main/agent/loop.js` 仅两处注释）。`arch §2.3`（`docs/agent-v2.2-arch.md:105`）要求「主进程以 store 该 chat 的 backend 为准：请求的 backend 只用于确认，不一致时以 chat 为准并发 notice」。
- **场景**：① 渲染层（被注入/篡改）对 `chat.backend==='codex-cli'` 的对话发 `backend:'builtin'`，走内置 loop：可携带 `mcpServerIds`、`noTools:false`、`permissionMode`（受主进程权威态约束，但外部对话可被授予 full-auto，见 R12）→ 外部对话获得内置工具/MCP 能力；② 反向：对 builtin 对话发 `backend:'codex-cli'`，会在用户未选择外部引擎的对话里 spawn 外部进程。
- **修复**：在 `send-message-stream` 入口读取 store 中该 `chatId` 的 `backend`：若请求与 store 不一致，以 store 为准（外部→外部、内置→内置）并发 `agent-notice{code:'external_backend_mismatch'}`；store 无该 chat（未保存的新对话）时，按渲染层请求走但仅允许 `builtin`/`codex-cli` 白名单；外部 handler 内再校验一次 `chat.backend`。

### R3 外部 run 信任渲染层 `permissionMode`，未与权威态取更严

- **证据**：`run.js:183` `const requestedMode = data.permissionMode ?? permissionState.getPermissionState(chatId).mode;`，未用 `getEffectiveAuthoritativeState(chatId, workspaceId)` 与 `stricterPermissionMode`（内置 loop 在 `loop.js:393-407` 有这套）。`backendRegistry.js:57-68` 只把 `full-auto` 降级，**不会**把渲染层请求的 `standard` 降回权威的 `readonly`。
- **场景**：主进程权威态为 `readonly`（用户选了只读），渲染层请求带 `permissionMode:'standard'`（伪造或缓存不同步）→ 外部 run 用 `standard`（`read-only` 沙箱 + `on-request`）而非 `readonly`（`read-only` + `never`）。M1 两者写都受限、审批都自动拒绝，差别小；但 M2 接入审批桥后 `standard` 会弹审批并允许一次，这就成了“渲染层把只读提成标准”的越权通道。
- **修复**：`run.js:183` 改为 `const authoritative = permissionState.getEffectiveAuthoritativeState(chatId, workspaceId); const stricter = permissionState.stricterPermissionMode(authoritative.mode, normalize(data.permissionMode));` 再 `mapPermissionMode(backendId, stricter)`；并在 `run-start`/`notice` 里记录被收紧的事实。

### R4 `CHAT_IN_ONE_CODEX_BIN` 在打包版仍生效

- **证据**：`probe.js:68-82` 默认 `process.env.CHAT_IN_ONE_CODEX_BIN`，`allowEnv = options.allowEnv !== false`；全仓 `git grep CHAT_IN_ONE_CODEX_BIN src/js/main` 只有 `probe.js`，无 `app.isPackaged` 判断（对比 `ipc.js:139`、`workspaces.js:172` 都有）。`arch §2.2`（`docs/agent-v2.2-arch.md:91`）明确「仅未打包/测试，打包版需显式测试开关」。
- **场景**：打包版用户环境里被设置了 `CHAT_IN_ONE_CODEX_BIN`（例如被其他工具/脚本写入用户环境变量），应用会静默使用该路径而非用户通过原生对话框选择的路径；结合 R5，渲染层可触发该二进制执行 `--version`/`initialize`。
- **修复**：`discoverExecutable` 增加 `options.allowEnv` 默认值由主进程传入 `!app.isPackaged || process.env.CHAT_IN_ONE_CODEX_TEST_SMOKE === '1'`；`ipc.js` 调用处统一传；加测试断言打包模式忽略该环境变量。

### R5 probe/test/list 可 spawn 未配置、未启用的 codex

- **证据**：`ipc.js:435-454` `list-external-backends` 打开设置页即对每个后端 `probeExternalBackend`；`ipc.js:456-476`、`ipc.js:535-563` 同样；`probe.js:84-89` 在无配置路径时回退 `PATH`/常见安装位置，`readEnv`/`discoverExecutable` 不要求 `configured`/`enabled`；`ipc.js:553` `test-external-engine` 直接 `createCodexAppServer` + `initialize`。渲染层只需传 `{backendId}`。
- **场景**：用户从未配置/启用外部引擎（AC-1 要求「一律走自带 Agent、入口禁用」），但渲染层（或恶意页面脚本经 preload 暴露的 `window.api.testExternalEngine`）可反复触发 `codex --version` / `codex app-server` 启动；结合 R4，spawn 的是环境变量指定的任意可执行文件。属于「渲染层可触发未授权子进程」。
- **修复**：`probeExternalBackend` 增加 `requireConfigured` 选项，`list/probe` 在未配置时只返回 `not_configured` 不 spawn；`test-external-engine` 要求 `configured === true`（未配置返回 `not_configured`）且 `enabled` 或显式「测试」意图确认；或至少 `probe` 的 PATH 回退只在用户点击「检测」时允许并限频。

### R6 坏行/超长行处理未接入 run

- **证据**：`processHost.js:124-129` 只有传 `onBadLine` 才回调；`codexAppServer.js:26` 透传 `options.onBadLine`，但 `run.js:214-250` 未传 → 坏行静默忽略（`arch §3.3.2` 要求坏行计数 + notice、连续 N 行失败）。`processHost.js:120-123` 对带换行的超长行只 `fail()` 后 `continue`，不终止进程（`109-113` 无换行时才 `killTree`）；`run.js:248-249` 的 `onProtocolError/onProcessError` 只发 notice，不终止 run。
- **场景**：引擎（被篡改/版本不兼容）持续输出无法解析的行或超长行，客户端只刷 notice 而 run 永不失败，直到空闲看门狗 180s；期间用户看到「正在执行」，资源与信任状态都不对。
- **修复**：`run.js` 传 `onBadLine` 计数，连续 N 行（如 20）或单次坏行超阈值 → `emitTerminalError('external_protocol_error')` + `killTree`；`processHost.js:120-123` 改为与 `109-113` 一致：`fail` + `killTree` + `return`；`onProcessError` 区分「协议超限」与「spawn 错误」，前者终止 run。

### R7 取消/停止后仍可能 spawn 并发送 `turn/start`

- **证据**：`run.js` 只在 `145`（空闲）、`254`（shutdown hook）、`321/325`（等待）、`331/355`（终态）检查 abort；`createCodexAppServer`（214）、`initialize`（260）、`thread/start`（274）、`turn/start`（311）之前均无检查。用户在 probe/initialize/thread 阶段点「停止」，`controller.abort()` 后流程继续 spawn 并发出 `turn/start`，随后才在 `321` 立即 resolve 进入取消分支。
- **场景**：用户在探测/初始化阶段取消，外部引擎仍收到一条真实 turn（read-only 沙箱 + `on-request`，L1 自动拒绝审批），会消耗 token、读取工作区文件、可能执行只读命令；用户以为已停止。
- **修复**：在 214/260/274/311 前加 `if (controller.signal.aborted) throw ...`；或在 `initialize`/`thread`/`turn` 各 await 后立刻检查；`run.js:176` 拿到 controller 后先检查；测试用 fake hang 模式断言停止后不会发出 `turn/start`。

### R8 `runCapture` 超时只杀直接子进程

- **证据**：`processHost.js:259-262` 超时只 `child.kill('SIGKILL')`；`runCapture` 用于 `--version`（`probe.js:103`），`.cmd` 走 `cmd.exe`（`processHost.js:57-72`）→ 杀的是 `cmd.exe`，其下的 node/codex 可能残留（probe 5s 超时场景）。
- **修复**：`runCapture` 复用 `killTree` 逻辑（Windows `taskkill /PID <pid> /T /F`，POSIX 进程组 kill）；把 `killTree` 抽成独立函数供两处调用。

### R9 外部 run 未登记工作区占用

- **证据**：全仓 `acquireWorkspace` 只在 `loop.js:418`（内置 run）调用；`workspaces.js:102` `removeWorkspace` 用 `isWorkspaceActive(id)`（`workspaces.js:285-300`，只跟踪内置 run）。外部 run 不调用，`run.js` 也不登记。
- **场景**：外部 run 运行中，用户/渲染层调用 `remove-agent-workspace` → 删除成功（不删盘），chat 的 `workspaceId` 被清、`permissionMode` 被清（`workspaces.js:99-125`），但外部子进程的 `cwd` 仍指向该目录继续运行，run header 的工作区快照与当前对话不一致；违反「运行中禁止删除工作区」。
- **修复**：`run.js` 在 `resolveWorkspace` 后 `workspaces.acquireWorkspace(workspaceId, run.runId)`，`finally` 里 `releaseWorkspace`；或 `isWorkspaceActive` 同时检查 `activeExternalRuns`。

### R10 恢复横幅/继续执行对外部 run 误用

- **证据**：`agent.js:1297-1344` `syncRecovery` 不过滤 `backend`；`refreshRecoveryMap`（`agent.js:1279-1296`）把任何 `status==='interrupted'` 的 run 都放进恢复表；`agent.js:1409-1478` `continueRun` 对外部 chat 构造带 `continueFromRunId` + `buildRequestFields`（`backend:'codex-cli'`）的请求；`run.js` 不读 `continueFromRunId`，会按 `extractUserText` 取最后一条用户消息**重新发起 turn**。`index.html:597` 文案已写明「外部引擎对话不支持继续执行」。
- **场景**：外部 run 被中断后，用户点恢复横幅「继续执行」→ 客户端把最后一条用户消息再发给 Codex，引擎可能**重复执行**同一任务（虽受沙箱/审批限制，但会重复读文件、消耗额度、产生重复副作用）。用户以为只是续跑，实际是重放。
- **修复**：`refreshRecoveryMap` 过滤 `run.backend && run.backend !== 'builtin'`；`continueRun` 对外部 run 直接返回 `{ok:false, code:'external_continue_unsupported', error:'外部引擎对话不支持继续执行，请直接发送新消息'}`；`syncExternalFallback` 之外的恢复入口也一致。

### R11 AC-11 降档无原因提示

- **证据**：PRD AC-11（`docs/agent-v2.2-prd.md:220`）要求「切到外部引擎时权限档自动降为标准并提示原因」；`agentUi.js:626-632` 在 `syncPermissionUi` 里静默 `setChatPermissionMode(chat,'standard')` + `clearPermissionMode`，无 `showNotification`；`externalEngines.js:202-214` 的 `selectChatBackend` 也没有降档提示。主进程 `external_full_auto_unsupported` notice 只在真正发起外部 run 时才发。
- **修复**：在 `selectChatBackend` 切到 `codex-cli` 且当前档为 `full-auto` 时先降档并 `showNotification('外部引擎不支持全自动，已降为标准权限','warning',5000)`；`syncPermissionUi` 的静默降档也补一次通知（防重复）。

### R12 `request-agent-permission-mode` 可为外部对话授予 full-auto

- **证据**：`ipc.js:815-892` 只校验 chat 存在、workspace 匹配、原生确认，不校验 `chat.backend`；确认后写入主进程权威态 `grantFullAuto`（`ipc.js:917`）。外部 run 会把 full-auto 映射回 standard（`backendRegistry.js:61-63`），所以不会直接漏进外部 run；但授权会留在主进程，若用户之后把对话切回内置，full-auto 授权立即生效（虽已确认过），且 UI 在外部模式下禁用了全自动，用户不会预期存在这个授权。
- **修复**：`request-agent-permission-mode` 读取 store 该 chat 的 `backend`，为 `codex-cli` 时返回 `{ok:false, code:'external_full_auto_unsupported', error:'外部引擎不支持全自动权限'}`；`set-agent-permission-mode` 同样拒绝（防 token 被重放）。

### R13 进程/协议错误 notice 可能泄露可执行文件路径

- **证据**：`run.js:249` `onProcessError: error => emitNotice('external_process_error', '外部引擎进程错误：' + (error?.message || error), 'warn')`；`run.js:248` `onProtocolError` 同理；`run.js:359` catch 分支直接 `emitTerminalError(error?.code || 'external_error', error?.message || String(error))`。`processHost.js:144-146` 透传 Node spawn 原始 error（`ENOENT` 消息含完整路径），`truncateNotice`（`run.js:45-48`）只去控制字符不脱敏路径。`arch §2.2` 要求 `executablePath` 永不出主进程（`docs/agent-v2.2-arch.md:87`）。
- **场景**：spawn 失败（路径被删/权限/杀软拦截）时，`agent-notice` 与 `stream-error` 的 `error` 文本被推给渲染层并写入 run JSONL 的 `notice`/`run-end.error`；渲染层被注入或用户导出 run 记录时，本机用户名/目录结构（如 `C:\Users\<name>\AppData\Roaming\npm\codex.cmd`）外泄。属于纵深问题（渲染层已可信边界内），但违反“路径不出主进程”的既定约束。
- **修复**：新增 `sanitizeErrorForRenderer(text)`：把已配置的 `executablePath`（及其父目录）替换为 `<external-engine>`，并剥离 `C:\Users\<user>` 类路径前缀；`onProcessError`/`onProtocolError`/`catch` 统一走它后再 `emitNotice`/`emitTerminalError`；测试断言 notice 文本不含 `executablePath`。

## 4. 建议（可后续版本处理）

- **S1** `run.js:309-310` 空用户文本校验在 `createCodexAppServer`/`createRun` 之后：仅附件/空文本请求会先 spawn 并建 run，再报 `external_invalid_request`。建议把 `extractUserText` 与校验前移到 `run.js:166` 附近（spawn 之前）。
- **S2** `export.js:66-78` 导入清洗未处理 `backend`/`externalThreads`：恶意或旧导出 JSON 可让导入对话直接成为 `codex-cli` 对话。建议 `sanitizeImportedChat` 删除 `backend`（或只保留 `builtin`/`codex-cli` 白名单）与 `externalThreads`；导出侧不导出 `backend` 或标注为可选。
- **S3** `processHost.js:109/120` 用 `.length`（UTF-16 码元）比较 8MB 而非字节；多字节字符下实际字节上限可达 24MB。建议按 `Buffer.byteLength` 或 `Buffer` 累计。
- **S4** `run.js:263` `data.model` 无长度/字符校验（渲染层可传任意串进 `thread/start`）；`run.js:235,275` `threadId` 来自引擎无上限（虽入 header 时截 200）。建议 `model` 限长 100、`threadId` 限长 200。
- **S5** `run.js:45-48` `truncateNotice` 未去 `U+2028/U+2029`；`processHost.js:74-76` `stripAnsi` 只去 CSI，未覆盖 OSC 等转义。建议一并清洗（虽渲染层走 `textContent`，仍属纵深）。
- **S6** `ipc.js:494-499` 选择可执行文件只校验绝对路径 + `isFile`，未校验扩展名（对话框 filter 只是建议）；`probe.js:40-55` `findOnPath` 返回 `path.join(dir,name+ext)` 未强制 `path.isAbsolute`（PATH 含相对项时可解析为相对路径）。建议补 `path.isAbsolute` 与扩展名白名单。
- **S7** `ipc.js:553` `test-external-engine` 的 `createCodexAppServer` 未传 `cwd`，会用应用进程 cwd；建议传一个固定安全目录或要求已选工作区（至少不落在应用安装目录）。
- **S8** L1 对审批类服务端请求回 JSON-RPC error `-32601`（`run.js:246`）；`arch §3.5` 期望「回 decline」。对 Codex 而言 error 可能被当作协议失败。建议按方法名回 `{ decision: 'decline' }`（在 L1 仍不弹 UI），并保留 notice。
- **S9** `probeExternalBackend` 的 `detail`（`probe.js:151`）在 IPC 中未下发（好）；但 `test-external-engine` 的 `message`（`ipc.js:561`）来自 `error.message`，spawn 失败时可能含路径。建议统一走脱敏函数。
- **S10** 顶层 `settings` 仍未全量白名单（既有风险，`docs/handoff/v2.2-安全工程师.md:61`）：`externalEngines` 本次已单独处理，但其余顶层键仍原样落盘；建议 v2.2 内一并收敛。

## 5. 实测证据（本机 `codex-cli 0.147.0`）

- 版本：`codex --version` → `codex-cli 0.147.0`（PATH 中为 `codex.ps1`/`codex.cmd`）。
- schema：`codex app-server generate-json-schema --out <temp>` 生成 `codex_app_server_protocol.schemas.json`：
  - `ThreadStartParams.sandbox` → `$ref v2/SandboxMode`（字符串枚举 `read-only`/`workspace-write`/`danger-full-access`）。
  - `TurnStartParams.sandboxPolicy` → `$ref v2/SandboxPolicy`（`oneOf` 对象：`{type:'readOnly',networkAccess?}`、`{type:'workspaceWrite',...}`、`{type:'dangerFullAccess'}`、`{type:'externalSandbox',...}`）。
- 探针（`initialize` → `thread/start {cwd:TEMP, approvalPolicy:'on-request', sandbox:'read-only'}` → `turn/start`）：
  - `thread/start` 成功，返回 `sandbox: { type: 'readOnly', networkAccess: false }`。
  - `turn/start` 带 `sandboxPolicy:'read-only'` → 错误 `{"code":-32600,"message":"Invalid request: invalid type: string \"read-only\", expected internally tagged enum SandboxPolicyDeserialize"}`。
  - `turn/start` 带 `sandboxPolicy:{type:'readOnly',networkAccess:false}` → 成功返回 `turn`；省略 `sandboxPolicy` → 成功（沿用 thread 的 read-only 沙箱）。
- 结论：M1 代码 `run.js:316` 在真实引擎下必失败；修复必须保留 `thread/start` 的 `sandbox:'read-only'`，不得以删除沙箱约束换取“跑通”。

## 6. 复评/关闭条件

1. B1：`shutdownAgentRuns` 等待外部 run 的 `done` 并在预算内 `killTree`，有「挂起引擎 + 退出」测试。
2. B2：`turn/start` 传对象形 `sandboxPolicy`（或保留 thread sandbox 并省略该字段），且 fake fixture 校验字段类型、真实 Codex 冒烟通过；`thread/start` 的 `sandbox` 仍为 `read-only`，`approvalPolicy` 仍为 `never`/`on-request`。
3. R1–R13 中至少 R1/R2/R3/R4/R5/R6/R7 已修并有单测；R8–R13 给出修复或明确的延期记录。
4. 复跑 `npm test`（33 套件/407 项基线）、`npm run test:agent`、`npm run test:electron` 全绿，新增测试覆盖上述攻击路径。

---

## 7. 复评（2026-12-18，HEAD `5a2d7fe`）

- 复评对象：`5a2d7fe`（R1–R13 修复）并复核 `2e58d30`（B1/B2 修复）；上轮评审基线 `a802051`。
- 复评方式：看 `git show 5a2d7fe` 的 16 个文件 diff 与最终源码（不只看 `docs/agent-v2.2-m1-notes.md` §9），并本地复跑：`npx jest --runInBand` = **35 套件 / 436 项全过**；`npm run test:external` = **9/9 通过**；`npm run test:electron` 退出码 0。
- **复评结论：Go**（M1 安全整改通过；§0 的 No-Go 只针对 `a802051`，由本节结论取代）。
- 计分：**原 2 阻断 → 0 剩余阻断**（B1/B2 已修复）；**R1–R13：13/13 已修复（已修复 13、部分修复 0、未修复 0）**；无新增阻断。

### 7.1 B1/B2 复核（已修复）

- **B1 已修复**：`loop.js:1336-1353` 现在收集 `externalShutdowns`（hook 返回 Promise 时 `Promise.resolve(...).catch`）并与内置 `runs.map(done)` 一起放入 `Promise.race` 的 `Promise.all`，同一 `timeoutMs` 预算内等待；`run.js:303-311` 的 hook 在 `server` 已存在时 `server.client.close('app-quit')` 并 `return Promise.resolve(server.killTree())`。`server` 未创建（probe 阶段）无子进程，`throwIfAborted` 会终止。验收测试 `test/unit/agent-v2.2-m1-acceptance.test.js:451-474`（hang 场景，断言 1.5s 预算内返回且 active 清零）。
- **B2 已修复**：`backendRegistry.js:84-86` 的 `codexPolicyFor` 返回 `sandbox:'read-only'` + `sandboxPolicy:{type:'readOnly'}`（对象形，schema 正确）；`run.js:502` 用 `policy.sandboxPolicy`；`run.js:442` 的 `thread/start` 仍传 `sandbox:'read-only'`；`run.js:391,395,505` 记录 `turnId`，`run.js:525` 的 `turn/interrupt` 传 `{threadId, turnId}`。真实 Codex 0.147.0 冒烟见 `docs/agent-v2.2-m1-smoke-report.md`（已修协议字段）。此前 `run.js:316` 字符串问题已不存在。
- 补充：`2e58d30` 将外部权限收窄为 **readonly-only**（`backendRegistry.js:36` `permissionModes:['readonly']`；`mapPermissionMode` 64-73 把 standard 降为 readonly + `unsupportedMode`；`chat.js:1023`/`agent.js:805` 固定发 `permissionMode:'readonly'`）。这比上轮要求的“取更严”更严，可接受，不是回归（`standard` 待 M2 审批桥）。

### 7.2 R1–R13 逐项复核

| 项 | 结论 | 复核证据（5a2d7fe） |
|---|---|---|
| R1 并发 TOCTOU | **已修复** | `run.js:290-299`：计数检查→`acquireChatController`→`activeExternalRuns.set(controller)` 全在同一同步块，首个 `await` 在 `run.js:339`；`finally` `run.js:565` delete。测试 `test/unit/agent-external-ipc.test.js:375`（并发 4 请求只剩 1 个 `external_too_many_runs`、计数 3）。 |
| R2 store `chat.backend` 权威 | **已修复** | `ipc.js:419-448`：`readStoredChatBackend(data.chatId)`，不一致以 store 为准并 `agent-notice{code:'external_backend_mismatch'}`（434-437），未知 id 仍 fail-closed；`run.js:51-62` 实现，`run.js:266-270` handler 内二次拒绝 builtin chat。测试 `agent-external-ipc.test.js:397`。 |
| R3 权限取更严 | **已修复** | `run.js:318-331`：`getEffectiveAuthoritativeState(chatId, workspaceId)` + `stricterPermissionMode(authoritative.mode, requestedRaw)` → `mapPermissionMode`；被收紧发 `external_permission_clamped`（330）。`backendRegistry.js:36` 起只允许 readonly。测试 `agent-external-ipc.test.js:421`。 |
| R4 打包版 env override | **已修复** | `probe.js:71-83` `envOverrideAllowed()`：`app.isPackaged===true` 时仅 `CHAT_IN_ONE_CODEX_TEST_SMOKE==='1'` 才允许；`resolveAllowEnv` 用于 `probe.js:99,106,163`。测试 `agent-external-ipc.test.js:439`（isPackaged true → env 被忽略）。 |
| R5 未配置不 spawn | **已修复** | `probe.js:157-159` 默认 `requireConfigured !== false` 且 `!configured` → 直接 `not_configured`，不 discover/不 spawn；`ipc.js:568-570` `test-external-engine` 先 `isConfiguredEngine` 拒绝；list/probe 默认走该分支。测试 `agent-external-ipc.test.js:459`。注：已配置但 enabled=false 仍可 probe/test 属设置页「测试连接」预期，用户已通过原生对话框选过 path。 |
| R6 坏行/超长行终止 | **已修复** | `processHost.js:156-162` 带换行超长行 `fail` + `killTree` + return（`145-150` 无换行同路）；`run.js:368-379` 传 `onBadLine` 计数（首行 notice、>=20 行 `failFatal('external_protocol_error')`），`onMessage` 清零（368）；`run.js:418-425` 协议/进程错误改 `failFatal`（`processHost` 146/159 的 `external_protocol_line_too_long` 分支）；`codexAppServer.js:23-30` 透传 `onMessage`。测试 `agent-external-ipc.test.js:477`。 |
| R7 取消后不 spawn/turn | **已修复** | `run.js:216-220` `throwIfAborted`；调用点 337/342/364/438/440/451/458/461/496（probe 前后、spawn 前、initialize 前后、thread 前后、startTurn 前）；abort 监听 `run.js:429-433` 在 `!turnStarted` 时 `server.client.close('cancelled')` 立即解除 pending RPC。测试 `agent-external-ipc.test.js:490`（hang-init 中止后日志无 `turn/start`）。 |
| R8 runCapture 杀进程树 | **已修复** | `processHost.js:85-106` 抽出 `killProcessTree(child)`（Windows `taskkill /T /F`）；`processHost.js:192-196` `killTree` 委托；`processHost.js:279-280` `runCapture` 超时改 `void killProcessTree(child)`。测试 `agent-external-process.test.js:257`。 |
| R9 工作区占用 | **已修复** | `run.js:313-314` `workspaces.acquireWorkspace(workspaceId, workspaceRunToken)`（在首个 await 前），`run.js:566-568` finally `releaseWorkspace`；`workspaces.js:102` `removeWorkspace` → `isWorkspaceActive` → `in_use`。测试 `agent-v2.2-m1-acceptance.test.js:476`。 |
| R10 不恢复/不 continue | **已修复** | `session.js:551,766` 索引 add `backend`；`agent.js:1307` `refreshRecoveryMap` 过滤非 builtin；`agent.js:1377` `getRecoveryInfo` 过滤；`agent.js:1442-1443` `continueRun` 返回 `external_continue_unsupported`；`agentUi.js:2263-2267` 过滤。测试 `agent-v2.2-m1-renderer-fixes.test.js:38,51`。 |
| R11 降档原因提示 | **已修复** | `agentUi.js:633-645` `_externalReadonlyNotified` 每 chat 一次 `showNotification('外部引擎仅开放只读权限，已自动切换为只读…')`；`externalEngines.js:243-268` 切到 codex 时降 readonly 并发 warning。测试 `agent-v2.2-m1-renderer-fixes.test.js:78`。 |
| R12 外部禁 full-auto | **已修复** | `ipc.js:880-883` `request-agent-permission-mode` 在原生确认前对 `chat.backend==='codex-cli'` 返回 `external_full_auto_unsupported`；`ipc.js:947-954` `set-agent-permission-mode` 在消费 token 前同样拒绝。测试 `agent-external-ipc.test.js:512`。 |
| R13 错误脱敏 | **已修复** | `run.js:72-96` `sanitizeErrorText(text, executablePath, workspacePath)`：executablePath 及父目录→`<external-engine>`、`C:\Users\<user>`→`%USERPROFILE%`；`emitNotice`（177）、`emitTerminalError`（186）、`failFatal`（210）统一走它；`ipc.js:578,597` 的 test-external-engine 消息也 sanitize。测试 `agent-external-ipc.test.js:521`。 |

### 7.3 剩余风险（均不阻断，建议后续）

1. **上轮建议项仍未做**（`docs/agent-v2.2-m1-notes.md:148` 承认）：S2 导入清洗未除 `backend`/`externalThreads`（`export.js:66-78`）；S8 L1 审批请求仍回 `-32601` 而非 `{decision:'decline'}`（`run.js:416`）；S10 顶层 settings 未全量白名单。均非本轮 R 项，不阻断。
2. **S3 只修了一半**：`processHost.js:158` 的完整行超限判定已用 `Buffer.byteLength`，但无换行流式缓冲 `processHost.js:145` 仍用 `buffer.length`（UTF-16 码元）与 8MB 比较，极端多字节输入可到 ~24MB 才被杀。低危。
3. **R9 token 可撞**：`run.js:313` `workspaceRunToken = 'external:' + String(requestId || chatId || controller.chatId || 'run')`，来自渲染层可重放的 `requestId`。恶意渲染层若对同一 workspace 的两个不同 chat 发同一 `requestId` 的两个外部 run，`activeWorkspaceRuns` 的 Set 只存一个 token，先结束者 `releaseWorkspace` 会把第二个 run 的占用一起清掉 → `removeWorkspace` 可成功。建议 token 用内部随机值/`controller`（非请求字段）。低危（需要渲染层已 compromised）。
4. **旧索引兼容**：`session.js:551` 只在新写入的 index 里有 `backend`；5a2d7fe 之前产生的旧 index 条目缺该字段，会被 `(!run.backend || run.backend==='builtin')` 当成内置。属迁移边角（M1 未发布）。建议 fallback 读 run header。
5. `killProcessTree` POSIX 分支依赖 `process.kill(-pid)`，但 `spawn` 未设 `detached:true` → POSIX 下进程组 kill 不生效（回退 child.kill 只杀直接子）。项目 Windows-only，不阻断；如未来跨平台需 `detached:true`。
6. B1 的 `run.js:306` 在 `server===null` 时 hook 返回 `undefined`：此时尚未 spawn，无子进程可杀，`throwIfAborted` 会中止；已知可接受（无子进程）。

### 7.4 复评条件对照

- §6-1 B1：等待外部 `done` + 预算内 `killTree` ✔ + `agent-v2.2-m1-acceptance.test.js:451` 挂起测试 ✔。
- §6-2 B2：对象形 `sandboxPolicy` + `thread/start sandbox:'read-only'` 保留 ✔ + 真实 Codex 冒烟（`agent-v2.2-m1-smoke-report.md`） ✔。
- §6-3 R1–R13：13/13 已修 + 对应单测 ✔（R1–R7、R12、R13 在 `agent-external-ipc.test.js:375-521`；R8 在 `agent-external-process.test.js:257`；R9 在 `agent-v2.2-m1-acceptance.test.js:476`；R10/R11 在 `agent-v2.2-m1-renderer-fixes.test.js:38-78`）。
- §6-4 测试：`npx jest --runInBand` 35 suites / 436 tests 全过（本地复跑）；`npm run test:external` 9/9；`npm run test:electron` exit 0；`npm run test:agent` exit 0（本地复跑）。

**最终结论：Go。** 无剩余阻断；未修复的安全应修为 0。上轮 No-Go 由本节复评关闭。
