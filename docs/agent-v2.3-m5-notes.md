# chat-in-one v2.3 M5 实施记录（通用 ACP + DSH 后端）

- 日期：2026-12-19
- 基线：HEAD `ce72ce4`（v2.2.0 已发布；v2.3 架构 `docs/agent-v2.3-arch.md`、PRD `docs/agent-v2.3-prd.md` 已提交）
- 范围：架构 §2.2 / §6（M5）——外部后端抽象（protocol → adapter）、`acpClient` + `acpAdapter`、`dsh-acp` 后端条目、`run.js` 按协议分派、probe/store/IPC/渲染层多引擎支持、夹具与测试
- 约束：未改 `package.json` version（仍 2.2.0）；未 git commit；测试前已清 `ELECTRON_RUN_AS_NODE`；未碰 M1/M2 正在改的 `llm/*`、`modelTransport.js`、`providerCompat.js`、`loop.js` 内部逻辑
- 本机核实：`dsh 0.3.0-rc.2` 位于 `C:\Users\Lenovo\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd`；`dsh --profile acp` 为 ACP stdio；真实 `initialize`/`session/new`/`session/close` 已通过 `acpClient` 跑通（见 §5）

## 1. 新增模块

| 文件 | 内容 |
|---|---|
| `src/js/main/agent/external/acpClient.js` | ACP v1 over stdio JSONL：复用 `processHost` 分帧与 `jsonRpcClient`；`withJsonRpcField` 自动补 `jsonrpc:'2.0'`（Codex 帧不带该字段，ACP 带）；`initialize(protocolVersion:1, clientCapabilities)` → `authenticate`（DSH `authMethods:[]` 时跳过，避免 `Invalid params`；有方法才发 `{methodId}`）→ `session/new` / `session/resume`（`cwd` + `mcpServers`）→ `session/prompt`（30 分钟安全网；长任务由 run 空闲计时器管）→ `session/cancel`（notification）→ `session/close`（best-effort，随后关进程/杀树）；进程退出时 `client.close('acp-exit')` 立即拒绝 pending，不挂到超时 |
| `src/js/main/agent/external/acpAdapter.js` | `createAcpAdapter()`：`session/update` → 现有事件/记录：`agent_message_chunk`/`agent_thought_chunk` → `stream-chunk`（已提交块，非逐字）；`tool_call`/`tool_call_update` → `agent-tool-call`/`agent-tool-result`（`tool:'acp:tool'`、`source:'external'`、risk 按 kind/title/rawInput 启发式、无结构化 diff/exitCode）；`usage_update` → `usageTotal/usageAbsolute`；未知 `sessionUpdate` 只发一次 `external_unknown_update`。`session/request_permission`：用先前 `tool_call` 的 title/rawInput 补全审批卡；只回 `{outcome:{outcome:'selected',optionId}}`（allow-once/reject-once）或 `{outcome:{outcome:'cancelled'}}`；无 `allow_once` 选项 / run 非活跃 / readonly 档 → 自动拒绝不发卡；standard 档走 `ApprovalBroker` + 现有 `agent-approval-request/resolved` |
| `test/fixtures/fake-acp-agent.cjs` | 假 ACP 子进程（stdio JSON-RPC）：`--version` 返回 `FAKE_ACP_VERSION`/`0.3.0-rc.2`；场景 `happy`/`permission`/`permission-no-allow`/`crash`/`hang`；`FAKE_ACP_LOG` 记录收到的帧/审批响应/env 键 |
| `test/unit/agent-external-acp.test.js` | 18 项：注册表 dsh-acp 能力/权限映射/版本支持；acpClient initialize/newSession/prompt/jsonrpc 2.0 帧/crash 拒绝 pending/cancel；adapter 文本/思考/工具/usage/未知更新/prompt 结果/permission readonly 拒绝、缺 allow_once fail-closed、standard allow/deny、run 结束后拒绝；辅助函数 |

## 2. 修改模块

| 文件 | 改动 |
|---|---|
| `external/backendRegistry.js` | 新增 `DSH_ACP='dsh-acp'` 条目：`name:'DSH (ACP)'`、`protocol:'acp'`、`transport:'stdio-jsonrpc'`、`minVersion:'0.3.0-rc.2'`、`args:['--profile','acp']`、`level:'l1'`、`capabilities:{structuredEvents:true,approvalBridge:true,reasoningStream:false,threadResume:true,tools:true,tokenDelta:false}`、`permissionModes:['readonly']`；新增 `minVersionFor`/`isVersionSupportedFor`/`isVersionUnverifiedFor`/`acpArgsFor`（旧 `isVersionSupported` 保持 codex 语义以兼容旧测试）；导出 `DSH_ACP`/`MIN_DSH_VERSION`/`DSH_ACP_ARGS` |
| `external/probe.js` | 按 backend 选设置键（`codexCli`/`dshAcp`）、可执行名（`codex`/`dsh`）、env 覆盖（`CHAT_IN_ONE_CODEX_BIN`/`CHAT_IN_ONE_DSH_BIN`）、常见安装位置（DSH 桌面 `resources/runtime/cli/bin/dsh.cmd`）；`isConfiguredEngine(settings, backendId)`、`discoverExecutable(backendId, ...)`、`probeExternalBackend` 用 backend 版本基线 |
| `external/run.js` | 按 `backend.protocol` 分派：`acp` → `createAcpClient` + `createAcpAdapter`（`session/new` 或 `session/resume`，`session/prompt` 等待、取消 `session/cancel`、`session/close`）；`codex-app-server` → 原 `createCodexAppServer` + `eventMap` + `approvalBridge` 路径不变；`readExternalEngineSettings` 增加 `dshAcp`、`engineEntryFor`；`findPreviousThread`/`findPreviousUsageBaseline` 按 `backendId` 过滤（避免 dsh 复用 codex thread）；`emitTerminalError/End`、run header、`agent-run-start` 用真实 `backendId`（不再硬编码 codex-cli）；ACP 增加 `external_no_token_delta` notice；ACP 提前退出/无 promptResult 时给出 `external_process_exited`/`external_timeout` |
| `main/store.js` | `externalEngines` 增加 `dshAcp:{executablePath,enabled,selectedAt}`；`normalizeExternalEngines`/`publicExternalEngines`/`setExternalEnginePath`/`setExternalEngineEnabled`/`clearExternalEnginePath` 按 `'codex-cli'|'dsh-acp'`（及旧 key `'codexCli'`）路由；导出 `externalEngineKey` |
| `main/ipc.js` | `choose/clear/set-enabled` 透传 `payload.backendId`（不再写死 codexCli）；`test-external-engine` 按协议做 initialize 握手（ACP 用 `acpClient`）；full-auto 外部检查改为 `isExternalBackend(chat.backend)`；`get-settings` 兜底投影含 `dshAcp`；引擎不一致提示用 `stored.backend !== 'builtin'` |
| `src/js/externalEngines.js` | `KNOWN_EXTERNAL_BACKENDS=['codex-cli','dsh-acp']`、`isExternalBackendId`、`externalBackendName`、`preferredExternalBackend`；设置项文案按 backend 名称；`currentChatBackend`/`selectChatBackend`/降级提示/确认弹窗/不可用横幅支持多后端 |
| `src/js/agent.js` | 徽标/`buildRequestFields`/`getChatBackend`/`continueRun` 用 `isExternalBackendId` 与 `externalBackendName`；外部模式仍固定 `permissionMode:'readonly'` |
| `src/js/chat.js` | 外部请求用 `chatBackend` 实际值（不再写死 `codex-cli`）；消息引擎行按 `externalBackendName` 显示（Codex CLI 保持「由 Codex 执行」以兼容既有断言） |
| `src/js/agentUi.js` | 外部权限档判断用 `isExternalBackendId`；阶段/状态/审批卡引擎徽标与提示按 `externalBackendName`；`applyProcessState` 支持 `{backend}` 对象 |
| `src/js/ui.js` / `mcp.js` / `events.js` | 模型选择器只读标签/外部 MCP 隐藏/徽标点击切换按 `isExternalBackendId`；点击外部引擎切换时用 `preferredExternalBackend()` |
| 测试 | `agent-external-ipc.test.js` 更新投影断言并新增 7 项 ACP run 分派测试（未配置/无工作区不 spawn、happy 路径、readonly 自动拒绝、standard allow/deny 映射、crash、full-auto 降级、后端不匹配）；`agent-external-process.test.js` 更新后端列表断言 + dsh probe 测试；`agent-v2.2-m1-acceptance.test.js` 更新后端列表/投影断言；`agent-external-acp.test.js` 新增 |

## 3. 安全约束核对

- 子进程最小环境：ACP 路径用 `buildMinimalEnvironment()`，白名单不含 `OPENAI_API_KEY`/`CODEX_API_KEY`/`CHAT_IN_ONE_*`；单测断言 fake ACP 收到的 env 键不含这些。DSH 的 `dsh.cmd` 自己 `set ELECTRON_RUN_AS_NODE=1`，无需在 chat-in-one 白名单开例外（实测最小 env 下 `initialize` 成功）。
- `cwd`：`session/new` 只传 `workspaces.resolveWorkspace(workspaceId)` 的真实路径；无工作区在 spawn 前拒绝。
- 审批：只映射 `allow_once`/`reject_once`（响应为 `selected` + optionId 或 `cancelled`）；`acceptForSession` 等字样不在 `src/js` 出现（沿用静态门禁）；readonly 档自动拒绝并发 notice，不弹卡。
- 全自动：外部一律降级（`mapPermissionMode` 保持只读）。
- 外部输出：`agent-notice` 截断 600 字符并去控制字符；ACP 文本/工具输出经 emitter 字符串下发；渲染层走既有 `textContent`/`renderMarkdownSafe`。

## 4. 数据兼容

- `chat.backend` 可为 `dsh-acp`（缺省 `builtin`）；旧 codex 对话不受影响。
- run header `backend`/`external.backend` 记 `dsh-acp`、`protocol:'acp'`、`level:'l1'`、`threadId`（sessionId）、`startedWith:'session/new'|'session/resume'`；仅增不改。
- `settings.externalEngines.dshAcp` 为新字段，旧数据缺失时 `normalizeExternalEngines` 补默认；`get-settings` 投影只含 `configured/enabled`，不含路径。

## 5. 验证结果

| 项 | 结果 |
|---|---|
| `npx jest test/unit/agent-external-acp.test.js` | 18/18 通过 |
| 外部 5 套件（acp/ipc/process/approval/eventmap） | 110/110 通过（`--runInBand`） |
| `npx jest test/unit/agent-v2.2-m1-acceptance.test.js` 等受影响套件 | 通过（36/36 组合） |
| `npx electron test/electron/agent-external.cjs` | 13/13 通过 |
| 真实 `dsh 0.3.0-rc.2` ACP 冒烟（`%TEMP%\cio-dsh-acp-smoke.cjs`） | `initialize`（protocolVersion 1，`deepseek-harness-acp 0.0.1`）→ `authenticate` 跳过 → `session/new`（返回 sessionId 与 `model`/`reasoning_effort` 配置项）→ `session/close` 全部成功 |
| 全量 `npx jest --ci --runInBand` | 41 套件/578 项中 2 个既有并行测试失败（`agent-m3-acceptance` 的 `get-settings` 多出 `llmRetryMax` 来自 M1 在途改动；`agent-m4-acceptance` 非工具类 400 等待超时，同样属 M1/M4 在途）——非 M5 引入，待 M1 合并后复跑 |
| `npm run test:external` | 未单独跑（`package.json` 该脚本指向 electron E2E，已直接跑通过）；未跑 `test:electron`/`test:agent`/`test:stress`（并行 M1/M2 在途） |

## 6. 遗留与说明

1. ACP 无 token delta：只按已提交 `agent_message_chunk` 输出（已发 `external_no_token_delta` notice）；UI 不显示打字机预期。
2. 无 plan/todo/终端/文件系统能力（ACP 不暴露），未做计划面板。
3. `dsh-acp` 只开放 `readonly`；`standard` 需真实 DSH 冒烟后再评估（与 codex 一致）。
4. `external_unknown_event` 会对 ACP 的 `session/update` 之外通知做一次提示；ACP 的 `session/cancel` 后 `session/prompt` 可能以 `cancelled` stopReason 或关闭结束，run 已按取消处理。
5. 全量测试的两个失败项来自 M1/M4 并行改动（`llmRetryMax` 投影、非工具类 400），建议 M1 完成后复跑确认。
6. 未在真实 UI 窗口手工走查 DSH 卡片；E2E 仍用假 codex 引擎。
