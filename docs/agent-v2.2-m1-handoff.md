# chat-in-one v2.2 M1 交接文档（可续作）

- 日期：2026-12-17 00:35（用户定时停止前整理）
- 项目：`D:\Program\Compiler\GitFile\chat-in-one`（基线 v2.1.1，HEAD `78f0b19`，**未 git commit**）
- 范围：仅 v2.2 M1「外部 Agent 后端骨架（Codex CLI app-server）」。M2（eventMap/审批桥）与 M3（todo/审批打磨）未开始。
- 依据：`docs/agent-v2.2-arch.md` §2/§5/§8、`docs/agent-v2.2-external-harness-arch.md` §1.2/§3、`docs/agent-v2.2-prd.md` §14（已拍板）
- 实现记录：`docs/agent-v2.2-m1-notes.md`

---

## 1. 一句话状态

**M1 骨架、配置、IPC、渲染接线与单测全部写完并（在最后两处小改前）五条命令全绿；当前代码可读可编译，无半截语法错误；剩余为 M2/M3 范围与真实 Codex 冒烟，不是 M1 的缺口。**

具体完成度：

| 部分 | 状态 |
|---|---|
| 主进程骨架（`external/*` 六个模块） | ✅ 完成（L1 文本流） |
| `settings.externalEngines` 主进程独占 | ✅ 完成（save 回填 / get 只回投影） |
| 6 个新 IPC + preload | ✅ 完成 |
| `send-message-stream` 白名单路由 | ✅ 完成（未知 backend fail-closed） |
| 渲染层接线（chat.backend / 徽标 / 设置页 / 失败回退 / full-auto 禁用 / MCP 选择器隐藏） | ✅ 完成 |
| 单测（process/rpc/probe/registry + IPC/run 路由） | ✅ 完成，39 项新增 |
| 真实 Codex 冒烟 / Electron 外部 E2E | ❌ 未做（M1 后置，见 §4） |

---

## 2. 改动文件清单

### 2.1 新增（全部完成，无 TODO）

| 文件 | 做了什么 |
|---|---|
| `src/js/main/agent/external/backendRegistry.js` | 后端目录（仅 `codex-cli`）；`listBackends/getBackend/normalizeBackendId/isExternalBackend`；权限档映射 `mapPermissionMode`（`full-auto` → `{mode:'standard',downgraded:true,unsupportedFullAuto:true}`，只允许 `readonly/standard`）；`codexPolicyFor`（readonly→`read-only`+`never`，standard→`read-only`+`on-request`）；`compareVersions/isVersionSupported/isVersionUnverified`（最低 0.147.0）；`validateSelection`（backend/configured/enabled/workspaceId）；固定参数 `CODEX_APP_SERVER_ARGS=['app-server','--listen','stdio://']`；能力声明 `level:'l1'`、`capabilities.structuredEvents:false / approvalBridge:false` |
| `src/js/main/agent/external/probe.js` | `parseVersion`；`findOnPath`（PATHEXT）；`discoverExecutable`（已配置 path → `CHAT_IN_ONE_CODEX_BIN`（`allowEnv`）→ PATH（`searchPath`）→ 常见安装位置；显式配置但不可用 → `configuredPathInvalid` 不回落）；`readVersion`（5s，`extraEnv` 仅测试用）；`probeExternalBackend`（60s 缓存 `CACHE_TTL_MS`、`clearProbeCache`、`reason` 码、`versionUnverified`） |
| `src/js/main/agent/external/processHost.js` | `buildMinimalEnvironment`（白名单：PATH/SystemRoot/windir/SystemDrive/ComSpec/PATHEXT/TEMP/TMP/HOME/USERPROFILE/LANG/APPDATA/LOCALAPPDATA/NUMBER_OF_PROCESSORS + 父进程已有 CODEX_HOME + `NoDefaultCurrentDirectoryInExePath=1`；**不含** `CHAT_IN_ONE_*`/任何 API Key）；`buildSpawnSpec`（Windows `.cmd/.bat` → `cmd.exe /d /s /c "<内层引号包裹>"`，`windowsVerbatimArguments:true`）；`createProcessHost`（stdout 逐行 JSONL 分帧、8MB 单行上限、坏行回调、stderr 32KB 环、`writeLine`、`killTree`、`close(graceMs)`、`exited`）；`runCapture`（`--version`）；`stripAnsi` |
| `src/js/main/agent/external/jsonRpcClient.js` | 自增 id 请求/响应关联（乱序 OK）、`external_rpc_timeout`、`external_rpc_error`（带 rpcCode）、通知分发、服务端请求回调（`undefined/null` → `-32601` fail-closed）、坏消息 → `external_protocol_invalid_message`、`close()` 拒绝全部 pending |
| `src/js/main/agent/external/codexAppServer.js` | `initialize`(15s)/`startThread`(20s)/`resumeThread`(20s)/`startTurn`(20s)/`interruptTurn`(5s)/`close`/`killTree`；把 `processHost` 与 `jsonRpcClient` 接起来 |
| `src/js/main/agent/external/run.js` | `handleExternalAgentRequest()`：校验链（未知 backend → `external_backend_invalid`；未配置 → `external_not_configured`；未启用 → `external_not_enabled`；无工作区 → `external_workspace_required`；并发上限 `MAX_EXTERNAL_RUNS`；同对话单 run `acquireChatController`）→ 权限映射（full-auto 降级 + `external_full_auto_unsupported`）→ 探活（缓存，`external_unavailable` / `external_backend_version_unverified`）→ spawn → `stream-start` → `initialize` → `thread/resume`（失败 notice + `thread/start`）→ **此时才 createRun**（header 带 `backend:'codex-cli'` + `external{threadId,model,level,backendVersion,startedWith}`）→ `agent-run-start{maxSteps:null}` → `turn/start` → L1 文本流（`item/agentMessage/delta` → `stream-chunk`）→ 终态（`turn/completed` 三态 / 进程退出 / 取消 / 超时）→ `run-end`；`finally` 里 `server.close(3000)` 失败则 `killTree`，释放 controller 与 shutdown hook；`findPreviousThread`（按 run header + workspaceId 匹配） |
| `src/js/externalEngines.js` | 设置页「外部引擎」渲染（`renderExternalEngineSettings`：名称/状态/版本、选择可执行文件、测试连接、清除、启用开关、说明）；`refreshExternalBackends/initExternalEngineSettings`；`selectChatBackend`（空对话直接切；有消息 `showConfirmDialog`；运行中拒绝；切回内置清 `externalThreads`）；`retryWithBuiltinAgent`（删最后一条 user 消息 + 失败回复、切 builtin、回填输入框、不重放）；`syncExternalFallback`（最后一条 assistant 为 external error 时显示回退条） |
| `test/fixtures/fake-codex-app-server.cjs` | 模拟 app-server（见 §7） |
| `test/fixtures/fake-codex.cjs` | 模拟可执行文件：`--version` 打印 `codex-cli <version>`；`app-server` 转发到上面的脚本 |
| `test/unit/agent-external-process.test.js` | 26 项（registry/probe/processHost/jsonRpcClient），`jest.setTimeout(60000)` |
| `test/unit/agent-external-ipc.test.js` | 13 项（settings 独占/6 IPC/路由/run L1/降级/崩溃/空消息），`jest.setTimeout(60000)` |
| `docs/agent-v2.2-m1-notes.md` | M1 实现记录（含安全约束落地清单） |

### 2.2 修改（全部完成）

| 文件 | 改了什么 | 状态 |
|---|---|---|
| `src/js/main/ipc.js` | ① `send-message-stream` 按 `backend` 白名单路由（`builtin`/缺省 → loop；`codex-cli` 与未知 id → `external/run`）；② 6 个 `handleTrusted`：`list-external-backends`、`probe-external-backend`、`choose-external-engine-path`、`clear-external-engine-path`、`set-external-engine-enabled`、`test-external-engine`；③ `get-settings` 追加 `externalEngines` 投影（`publicExternalEngines(store)`）；④ `save-settings` 丢弃渲染层 `externalEngines` 并按 store 归一化回填（`normalizeExternalEngines`，带 `typeof === 'function'` 兜底以兼容 `ipc.test.js` 的 store mock） | ✅ |
| `src/js/main/store.js` | `DEFAULT_EXTERNAL_ENGINES`、`defaultExternalEngines`、`normalizeExternalEngines`、`getExternalEngines(storeOverride?)`、`publicExternalEngines(storeOverride?)`、`setExternalEnginePath/Enabled`、`clearExternalEnginePath`（后三个接受可选 `storeOverride` 供测试注入）；`initStore` 默认值与懒补齐；`module.exports` 追加 | ✅ |
| `src/js/main/agent/session.js` | `createRun` 支持 `backend`（非 builtin 才写）与 `external`（`cloneExternal` 只保留 `backend/protocol/threadId/model/backendVersion/startedWith/level`，每项 ≤200 字） | ✅ |
| `src/js/main/agent/loop.js` | 导出 `registerExternalRunShutdown`、`isChatControllerActive`、`acquireChatController`、`releaseChatController`；`shutdownAgentRuns` 先跑外部 shutdown hooks | ✅ |
| `src/js/chat.js` | `sendMessage` 增加 `chatBackend === 'codex-cli'` 分支：只发 `{requestId,chatId,backend:'codex-cli',providerId,modelName,messages:[当前用户消息],workspaceId,permissionMode(readonly|standard)}`，不构造内置 transcript、不要求 chat-in-one 服务商；`switchChat` 末尾调 `syncExternalFallback()` | ✅ |
| `src/js/agent.js` | `getChatBackend(chat)`；`buildRequestFields` 外部分支（只 `backend/workspaceId/permissionMode`）；`handleEvent('agent-run-start')` 读 `backend/external` 且 `maxSteps=null`；`buildSummary` 追加 `backend`/`external{threadId,model,level}`；`statusText` 外部显示「外部引擎 · L1」；`syncHeader` 维护 `#agent-backend-badge`（点击切换） | ✅ |
| `src/js/agentUi.js` | `syncPermissionUi`：外部对话禁用「全自动」选项（文案「全自动（外部引擎不支持）」）、`full-auto` 自动回落 standard；`wrapGlobals` 的 `Agent.syncHeader` 包装里追加 `syncExternalFallback()` | ✅ |
| `src/js/events.js` | 委托点击：`#agent-external-fallback-retry` → `retryWithBuiltinAgent()`；`#agent-backend-badge` → `selectChatBackend(切换)` | ✅ |
| `src/js/mcp.js` | `syncMcpSelector` 在 `chat.backend === 'codex-cli'` 时隐藏 `#agent-mcp-control`（PRD §14 第 3 条） | ✅（最后小改，未重跑测试） |
| `src/js/settings.js` | `openSettings` 里 `void initExternalEngineSettings()` | ✅ |
| `preload.js` | 6 个 camelCase API：`listExternalBackends/probeExternalBackend/chooseExternalEnginePath/clearExternalEnginePath/setExternalEngineEnabled/testExternalEngine` | ✅ |
| `index.html` | ① `#agent-backend-badge`（chat header）；② `#agent-external-fallback` + `#agent-external-fallback-retry`（输入区）；③ 设置页 `tab-external` 页签 + `#external-engine-list` + 三段说明（含「不支持继续执行」「MCP 选择器隐藏」）；④ `<script src="src/js/externalEngines.js">` | ✅（文案为最后小改，未重跑测试） |
| `src/assets/css/sidebar-v21.css` | `.agent-backend-badge`、`.external-engine-*`、`.agent-external-fallback` 样式 | ✅ |
| `test/unit/ipc.test.js` | `save-settings` 期望值增加 `externalEngines: {version:1,codexCli:{executablePath:'',enabled:false,selectedAt:0}}`（契约变更，非放宽） | ✅ |

### 2.3 半成品 / TODO

**无语法半截**。语义上的「未实现」全部属于 M2/M3（见 §4），代码里以能力声明（`level:'l1'`、`structuredEvents:false`）和 notice 显式表达，没有假装完成。

---

## 3. 已验证 / 未验证

### 3.1 已跑过且全绿（清 `ELECTRON_RUN_AS_NODE` 后）

| 命令 | 结果 | 跑的时间点 |
|---|---|---|
| `npm test` | **33 套件 / 407 项全过**（v2.1.1 基线 31/368，+2 套件 +39 项） | 最后两处小改**之前** |
| `npm run test:electron` | passed **60** | 同上 |
| `npm run test:agent` | main **48** + crash 1 + verify **3** | 同上 |
| `npm run test:stress` | long-text **7** + agent-stress **1** | 同上 |
| `npm run test:agent-only` | passed **27** | 同上 |

### 3.2 未验证（重要）

1. **最后两处小改后未重跑任何测试**：
   - `src/js/mcp.js` 的 `syncMcpSelector` 外部模式隐藏（纯渲染层，仅改 `control.hidden`）；
   - `index.html` 新增「不支持继续执行 / MCP 选择器隐藏」说明段。
   - 影响面判断：`renderer-smoke`/`renderer-regressions` 未断言外部对话下的 MCP 选择器；但仍应重跑 `npm test` + `npm run test:electron` 确认。
2. **真实 Codex 冒烟未做**：没有任何一次真实 `codex app-server` 进程跑通 `initialize/thread/turn`；`standard` 权限映射（`read-only` + `on-request`）是否真能触发写/命令审批**未验证**（架构 §9 风险项）。按 PRD §14，未验证前「标准」档不应对外宣称可用（当前代码已允许 standard，仅靠配置/文档提示，见 §4 P1）。
3. **Electron 真实链路 E2E 未写**：没有 `test/electron/agent-external.cjs`（架构 §7.1 建议）。M1 的真实子进程覆盖只在 Jest 单测里（会真的 spawn `node` 假引擎）。
4. **Windows `.cmd` 包装的实机验证**：单测在 Windows 下走过 `cmd.exe /d /s /c` 路径（假引擎是 `.cmd`），但未在打包版/真实 npm 安装的 `codex.cmd` 上验证。
5. **未做人工 UI 走查**：外部引擎设置页、后端徽标、失败回退条只有代码，没有截图/DOM 断言。
6. **未做打包**：`npm run dist`/`pack` 未跑，`electron-builder` 是否包含新增文件未验证（`src/` 下文件通常随包，但仍需确认）。

---

## 4. 已知缺陷与未完成项（按优先级）

### P0（发布前必须）

1. **真实 Codex 冒烟缺失** → 决定 `standard` 档是否开放。位置：`backendRegistry.js` `permissionModes:['readonly','standard']` 与 `codexPolicyFor('standard')`。若冒烟未过，应把 `permissionModes` 收成 `['readonly']`，并在 `agentUi.js syncPermissionUi` 里对「标准」也做禁用/提示（当前只禁「全自动」）。
2. **外部模式下的 `permissionMode` 收敛未在 UI 侧限制**：`chat.js` 外部分支把 `readonly` 之外的都发成 `standard`；若产品只开放只读，这里要改成强制 `readonly`（单点：`src/js/chat.js` `sendMessage` 的外部分支 `permissionMode` 表达式）。

### P1（M2 范围，M1 已显式降级）

3. **无结构化事件映射**：没有 `eventMap.js`。因此外部工具调用/步骤/usage 都不显示，只有文本流 + notice。UI 已用「Codex（L1）」徽标与 `external_l1_notice` 明示。
4. **无审批桥**：没有 `approvalBridge.js`。`run.js` 的 `onServerRequest` 对任何服务端请求返回 `-32601` + `external_approval_unsupported` notice（fail-closed）。真实 Codex 若频繁请求审批，用户会看到「已自动拒绝」，属预期行为。
5. **`chat.externalThreads` 只预留未写入**：`run.js` 用 run header 的 `external.threadId` 作权威来源（`findPreviousThread`），chat 级缓存未写入、UI 未展示。切换工作区时也未清 chat 级缓存（因为没写）。位置：`src/js/chat.js`/`externalEngines.js`（`delete chat.externalThreads` 已存在于切换/回退路径）。

### P2（小问题/收尾）

6. **`run.js` 的 `startedWith` 记录不精确**：header 在 `thread/start|resume` 之后才写，`startedWith` 取自「是否有 previousThreadId」；若 `resume` 失败回退到 `start`，header 里仍是 `thread/resume`。位置：`src/js/main/agent/external/run.js` 约 200–290 行（`startedWith` 常量与 createRun 调用）。修法：`createRun` 前按实际使用的分支计算。
7. **外部 run 无 usage**：`turn/tokenUsage/updated` 未映射，`stream-end` 无 `usage/usageTotal`。M2 处理。
8. **`agent-run-start` 在 createRun 之后才发**：正常；但若 `initialize`/`thread` 阶段失败，则**没有 run 文件**（只有 `stream-error`），与内置 loop「先建 run 再失败」略有差异。如需 run 记录覆盖早期失败，把 `createRun` 提前到 `initialize` 前，threadId 后续用 `appendRecord` 补 `notice`。
9. **`getActiveExternalRunCount` 只统计外部 run**，与内置 run 不共享总量；全局上限只约束外部（符合架构 §2.5）。
10. **`test/unit/agent-external-*.test.js` 有 Jest 未退出告警**（`A worker process has failed to exit gracefully`）：假引擎/子进程句柄在 `afterAll` 后仍存活一小段时间。不影响通过，但建议在 `afterAll` 里显式 `mcpClient.cleanupMcpClients()` 式的清理，或给 `processHost.close` 后 `child.unref()`。
11. **`docs/` 既有文档未改**（按要求）：`AGENTS.md`/`README.md` 的测试数字仍是 v2.1.1 基线（368 项 / 27 checks），本轮新增后应为 407 项，需在文档收口时统一更新。
12. **`package.json` version 未改**（按要求），未 git commit。

---

## 5. 下一步精确动作（按顺序）

```powershell
# 0) 进入项目并清环境变量
cd D:\Program\Compiler\GitFile\chat-in-one
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

# 1) 先确认最后两处小改没破测试（mcp.js 隐藏选择器 + index.html 文案）
npx jest

# 2) 渲染层冒烟
npm run test:electron

# 3) Agent E2E
npm run test:agent

# 4) 只看外部相关两套（快）
npx jest test/unit/agent-external-process.test.js test/unit/agent-external-ipc.test.js
```

5. 若 1–3 全绿：更新 `docs/agent-v2.2-m1-notes.md` 的测试数字（407 项）并补一句「最后小改已复验」。
6. 若产品要收只读：改 `backendRegistry.js` 的 `permissionModes` 为 `['readonly']`，`src/js/chat.js` 外部分支强制 `permissionMode:'readonly'`，`agentUi.js` 对「标准」加禁用提示，然后重跑第 1–4 步。
7. 真实 Codex 冒烟（手动，需本机已登录 Codex）：
   ```powershell
   # 在设置页「外部引擎」选 codex.cmd → 测试连接 → 启用
   # 新建对话 → 点顶部后端徽标切到 Codex → 发一条只读任务（例如「列出当前目录」）
   # 观察：文本流式、run 记录 <userData>/agent-runs/*.jsonl 的 header.external.threadId
   ```
   冒烟结论回填到 `docs/agent-v2.2-m1-notes.md` 的「遗留」段。
8. 补 `test/electron/agent-external.cjs`（架构 §7.1，M1/M2 阶段任务）：仿 `agent-loop.cjs`，用 `CHAT_IN_ONE_CODEX_BIN` 指向 `test/fixtures/fake-codex.cjs`，断言真实 preload/IPC 下的流式文本与终态。
9. 修 P2-6（`startedWith` 不精确）与 P2-10（Jest 句柄告警）。
10. 再进 M2：新增 `eventMap.js` + `approvalBridge.js`，把 `backendRegistry` 的 `level` 改 `l2`、`structuredEvents/approvalBridge` 改 `true`。

---

## 6. 关键设计约束备忘（接手人必读，别踩）

1. **外部禁用 full-auto**：`backendRegistry.mapPermissionMode` 把 `full-auto` 强制降为 `standard` 并带 `unsupportedFullAuto:true`，`run.js` 发 `agent-notice{code:'external_full_auto_unsupported'}`；`agentUi.syncPermissionUi` 对外部对话禁用该选项并把已有 `full-auto` 回落 standard。**full-auto grant 对外部 run 不生效**（run.js 从不读 `permissionState` 的 grant，只取 mode 再降级）。
2. **不支持「继续执行」**：外部 run 不接 `continueFromRunId`（`run.js` 完全不读该字段）；UI 说明已写在 `index.html` 外部引擎页签。续 thread 靠 run header 的 `external.threadId` + 同 workspaceId 匹配（`findPreviousThread`）。
3. **`settings.externalEngines` 主进程独占**：`executablePath` **永不**下发渲染层；`get-settings` 只回 `{version, codexCli:{configured, enabled}}`；`save-settings` 丢弃渲染层值并回填 store；路径只能由 `choose-external-engine-path` 的原生 `showOpenDialog` 写入（校验绝对路径 + `isFile()`）。
4. **外部模式隐藏按对话 MCP 选择器**：`src/js/mcp.js syncMcpSelector` 在 `chat.backend === 'codex-cli'` 时 `control.hidden = true`（PRD §14 第 3 条）；外部请求也不携带 `mcpServerIds`。
5. **子进程最小环境**：`processHost.buildMinimalEnvironment` 白名单，绝不继承 `CHAT_IN_ONE_*`/`OPENAI_API_KEY`/`DEEPSEEK_API_KEY`/任意自定义密钥；`CODEX_HOME` 仅父进程已有时透传；单测 `agent-external-process.test.js` 有断言。
6. **cwd 必须是已注册工作区**：`run.js` 只用 `workspaces.resolveWorkspace(workspaceId).workspace.path`；渲染层传的任何路径字段一律忽略；无工作区 → `external_workspace_required` 且**不 spawn**。
7. **数据只增不改**：`chat.backend`、`chat.externalThreads`、`message.agent.backend`、`run-header.backend/external`；`schemaVersion:2` 不变；无迁移脚本；旧数据零改写。
8. **未知 backend id fail-closed**：`ipc.js` 路由里未知 id 也送进 `external/run`（返回 `external_backend_invalid`），**不会**静默回落内置 loop。
9. **外部输出不可信**：只经字符串字段下发（`stream-chunk`/`agent-notice`），notice 去控制字符 + 截断 600 字；渲染层走既有 `textContent`/`renderMarkdownSafe`。
10. **每次外部 run 一个子进程**，不常驻、不跨对话共享；`finally` 里 `close(3000)` → 失败 `killTree`；`loop.registerExternalRunShutdown` 让 `shutdownAgentRuns`（webContents 销毁/导航/退出）也能杀外部进程。

---

## 7. 测试夹具说明

### `test/fixtures/fake-codex.cjs`
模拟「codex 可执行文件」：
- `--version` → 打印 `codex-cli <FAKE_CODEX_VERSION 或 0.147.0>`（测版本过低时传 `FAKE_CODEX_VERSION=0.140.0`）；
- `app-server ...` → `spawnSync(node, fake-codex-app-server.cjs, [FAKE_CODEX_SCENARIO])` 并把 stdio 透传。

### `test/fixtures/fake-codex-app-server.cjs`
模拟 app-server（stdio JSONL JSON-RPC，**没有** `jsonrpc` 字段，与真实协议一致）：
- 支持方法：`initialize`（回 `{userAgent, platformOs, codexHome}`）、`thread/start`、`thread/resume`、`turn/start`、`turn/interrupt`（回 `turn/completed{status:'interrupted'}`）、未知方法回 `-32601`；
- `turn/start` 后按场景发 `turn/started` → 4 个 `item/agentMessage/delta`（拼成 `Hello from fake Codex`）→ `turn/completed{status:'completed'}`；
- 场景（`process.argv[2]` 或 `FAKE_CODEX_SCENARIO`）：`happy`（默认）、`crash`（发完 `turn/started` 后 `exit(3)`）、`hang`（不回任何东西）、`no-turn-end`（只发 delta 不发 `turn/completed`）；
- `FAKE_CODEX_DELAY` 控制 delta 间隔；
- `FAKE_CODEX_LOG=<path>` 把收到的 `{kind:'request',method,params}` / `{kind:'env',keys,cwd,argv}` 追加写入，可用于断言「子进程 env 不含密钥」。

### 怎么用在测试里
单测不依赖真实 codex：在 `mkdtemp` 目录里写一个 `.cmd`（Windows）或 `#!/bin/sh` 包装脚本指向 `fake-codex.cjs`，把它的绝对路径塞进 `settings.externalEngines.codexCli.executablePath`，然后走 IPC/`handleExternalAgentRequest`。已有两个辅助函数可复制：`agent-external-process.test.js` 与 `agent-external-ipc.test.js` 里的 `makeFakeExecutable(name, {scenario})`。

### 怎么扩展
- 新场景：在 `fake-codex-app-server.cjs` 的 `turn/start` 分支加 `if (scenario === 'xxx') {...}`；
- 新断言（env 隔离）：传 `FAKE_CODEX_LOG`，读 JSONL 里 `kind:'env'` 的 `keys`；
- 未来 M2 的审批/工具卡场景：在同一 `turn/start` 分支里发 `item/started`（`commandExecution`/`fileChange`）+ 服务端请求 `item/commandExecution/requestApproval`（带 `id`），等待客户端回 `{decision}` 后再继续。

---

## 8. 快速自检清单（接手第一步照着做）

- [ ] `git status` 应看到 13 个 modified + 6 个 untracked（`src/js/main/agent/external/`、`src/js/externalEngines.js`、`test/fixtures/`、两个 `agent-external-*.test.js`、`docs/agent-v2.2-m1-notes.md`）。
- [ ] 所有改动文件 `node --check` 通过（已在本轮验证，`index.html` 除外）。
- [ ] `npx jest` → 期望 33 套件 / 407 项。
- [ ] 外部两套单测 → 39 项。
- [ ] 没有任何 `.skip`/`.only`。
