# chat-in-one v2.3 独立验收报告（M1 模型接入层 / M2 MCP v2.2 / M4 沙箱执行器 / M5 ACP+DSH）

- 验收日期：2026-12-20（07:47–08:05）
- 验收对象：HEAD `62bb82e`（在 `43a1118` = M1 模型接入层 + M5 ACP/DSH、`b1a9c53` = M2 MCP v2.2 + M4 沙箱执行器 之上）＋工作区未提交改动（见 §8）
- 依据：`docs/agent-v2.3-prd.md`（30 条 AC，§11 已拍板四条并行线）、`docs/agent-v2.3-arch.md` §3–§6/§9/§10、`docs/agent-v2.3-{m1,m2,m4,m5}-notes.md`、`docs/reviews/security-review-v2.3.md`（含 §7 复评）
- 约束：只新增测试与文档，未改 `src/`、未改既有测试、未 git commit
- 本轮新增：`test/unit/agent-v2.3-acceptance.test.js`（35 项，独立验收套件）

## 1. 结论

**通过（v2.3 四条线可验收；无阻断，无未关闭的应修安全项）。**

- PRD 30 条 AC 四态：**通过 24 条、部分通过 2 条（AC-3、AC-4）、未通过 0 条、未验证 4 条（AC-7、AC-8、AC-12、AC-22）**。
  - 4 条未验证均为未开工项：AC-7/8/12 属「M3 推理/compat/发现」，PRD §11 的 v2.3 发布门槛四条线（M1/M2/M4/M5）不含它；AC-22 跨 run 连接复用（架构 §4.4 P1）notes 明示按 Work 单口径记遗留。均非代码缺陷。
  - 2 条部分通过：AC-3 设置页元数据编辑有实现但无自动化测试；AC-4 错误码/诊断字段完成，但「错误卡片展示中文摘要 + code + requestId」未实现（notes 自认「诊断展示未做」）。
- **M4 沙箱执行器**（PRD 无编号 AC，按 arch §5.4 S0–S4 评）：**S0/S1/S2/S3 通过，S4 部分通过**（S4 的 `checkWorkspaceSandbox`/`cleanupWorkspaceSandbox` 无调用点，G3）。
- **安全评审 v2.3：Go（0 阻断 / 4 应修 / 7 建议）→ 4 应修全部已修并复评（§7）**：V23-1 打包版 helper 环境变量门禁+sha256 完整性、V23-2 read-only 文案、V23-3 inBand providerMessage 脱敏、V23-4 safeStorage 不可用保存 fail-closed。7 条建议（G1–G7）未修，列为观察。
- 复跑（清 `ELECTRON_RUN_AS_NODE`，最终快照 08:01:43–08:03:14，HEAD `62bb82e` + 工作区）：
  - `npm test -- --ci --runInBand` **54 套件 / 759 项全部通过**（含本轮独立验收 35 项、客户端新加 `agent-sandbox.test.js` 21 项、`agent-v2.3-security-fixes.test.js` 等）
  - `npm run test:electron` 60；`npm run test:agent` main 48 + crash 1 + verify 3；`npm run test:stress` 7 + 1；`npm run test:agent-only` 27；`npm run test:external` 13 —— **全部 exit 0**
- 未修复缺陷：**无阻断 / 无应修级产品缺陷**；低优先/观察 7 条（安全评审 G1–G7）＋覆盖缺口若干（§9）。
- 验收期间发现并已修 1 个回归：M4 的 AGENT_GUIDANCE 第 9 条变长 81 字 → `test:agent` 的 `m2:protected-path-policy` 场景触发 `context_trimmed` 失败 → 客户端压回文案后 48/48 通过（§8）。

## 2. 复跑结果与时间线

| 时间 | 状态 | `npm test` | 其它五条 |
|---|---|---|---|
| 07:47:21–07:47:56 | 初始快照：HEAD `62bb82e` 工作区（M4 追加：agent-sandbox.test.js 尚未出现） | **51 套件 / 696 项** | `test:electron` 60 / `test:agent` **失败 1**（47/48，`m2:protected-path-policy`）/ stress 7+1 / agent-only 27 / external 13 |
| 07:51–07:55 | W138 并行收尾（agent-sandbox.test.js 21 项、context 文案修复、notes 更新） | **52 套件 / 717 项** | 六条全过（test:agent main 48） |
| 08:01:43–08:03:14 | 最终快照：+ 安全评审 V23-1..4 修复 + UI 走查 U-01..U-04 修复 + 我的 `agent-v2.3-acceptance.test.js` 35 项 | **54 套件 / 759 项** | 全部 exit 0（60 / 48+1+3 / 7+1 / 27 / 13） |

- 最终六条命令全部 exit 0（08:01:43–08:03:14，`$env:ELECTRON_RUN_AS_NODE=$null`）。
- 独立验收 35 项（`test/unit/agent-v2.3-acceptance.test.js`）单独跑 `35 passed / 35 total`。
- 原始 51/696 的 `test:agent` 失败复现两次（47/48，断言 `受保护/越界调用应按 tool_call_ids 回填错误`，`bodies[1].messages` 无 tool 消息）：根因 = M4 把 `AGENT_GUIDANCE` 第 9 条从 v2.2 文本改成 81 字的沙箱文案（system 内容多 6 token）→ 该场景 8192 上下文预算从 1739 涨到 1745、超过 limit 1741 → `context_trimmed` 把唯一 tool-step 折叠为 assistant。客户端压回第 9 条（126 字）后复跑通过。见 §8。

## 3. M1 模型接入层 AC-1..AC-12 逐条四态

| AC | 结论 | 证据 |
|---|---|---|
| **AC-1** 行为等价：旧 provider 配置请求体/流式/工具/降级与 v2.2.0 一致；五条全量回归通过 | **通过** | `llm-adapters.test.js` 11 项（body 不变量、SSE/JSON、tool_calls delta 逐字段）；既有 `stream.test.js`/`stream-regressions.test.js`/`agent-compat.test.js` 原样通过（全量 54 套件 759 项）；`llm/adapters/openaiCompletions.js` 为原 `network.js`/`modelTransport.js` 逻辑搬入，`providerCompat` 全量保留兼容导出。全量五条回归 exit 0。 |
| **AC-2** 元数据主进程权威：未声明时默认 `["text"]`、不发送输出上限 | **通过** | `loop.js:335-349` 先 `llmCapabilities.resolveModelInfo(providerId, modelName)`，`contextWindow` 有主进程值以它为准（`:340`）；`capabilities.js` 缺省 `inputModalities:['text']`、`capabilities:{}`（`llm-capabilities.test.js`「underspecified model…」）；`llm-loop-retry.test.js`「missing main metadata emits model_metadata_missing once…」「main tools:false overrides a renderer tools:true hint」。 |
| **AC-3** 设置页可编辑（上下文窗口/最大输出/输入模态/推理等级；未知字段丢弃；id 不可变） | **部分通过** | 实现有：`settings.js:684`「编辑元数据」入口、`:722-793` 四类字段、`saveModelDirectory` 保存（`whitelistModelEntry` 字段白名单、`normalizeAllModels` 去未知字段，`llm-capabilities.test.js` 覆盖）；但**无自动化测试**直接覆盖「填写→保存→重载仍在」路径（全仓 grep 无该 UI 测试）→ 只列部分通过。 |
| **AC-4** 稳定错误码（AUTH/RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT/EMPTY_RESPONSE/CONTEXT_WINDOW_EXCEEDED）+ 错误卡片展示 中文摘要+code+requestId | **部分通过** | 错误码：`llm/errors.js` `classifyHttpStatus`（401→AUTH、429→RATE_LIMIT、5xx→SERVER、408→TIMEOUT、context→CONTEXT_WINDOW_EXCEEDED）、`classifyGenericError`（TimeoutError→TIMEOUT、fetch failed→TRANSPORT、llmCode→EMPTY_RESPONSE）、`diagnosticsOf` 给 code/status/requestId/attempts 等（`llm-errors.test.js` 多例 + 本验收独立测试）。`stream-error` 已带诊断字段（`loop.js:1561-1588`）。**缺口**：`agentUi`/`requests.js` 无消费 code/requestId 的错误卡片实现（全仓 grep `diagnostic`/`stream-error` 渲染无命中；m1-notes §5 自认「诊断展示未做」）→ 部分通过。 |
| **AC-5** 步骤级重试：默认 2 次（0–5）、500ms 指数上限 10s、Retry-After 优先、可取消、retry 记录 + notice | **通过** | `llm/retry.js`：`DEFAULT_RETRY_MAX=2`、`clampRetryMax` 0–5、`computeRetryDelay` 500 起/10s 帽/±10% 抖动、`providerRetryAfterMs` 优先、`sleepWithSignal` 可中断（`llm-retry.test.js`）；`loop.js` `llmRetry.shouldRetry` 接在降级阶梯前（`:989-1000`），写 `retry` 记录 `{step,attempt,code,delayMs,providerRetryAfterMs}`（`:996-1000`）与 `provider_retry` notice；`llm-loop-retry.test.js` RATE_LIMIT→success、重试超限、llmRetryMax:0 等。`RECORD_TYPES` 含 `retry`。 |
| **AC-6** 尝试预算：同一步重试+降级阶梯总尝试 ≤5 | **通过** | `retry.js` `MAX_STEP_ATTEMPTS=5`、`shouldRetry` 达 `attemptsUsed>=5` 返回 false；`loop.js:933-936` 共享 `attemptsUsed`；`llm-loop-retry.test.js`「retry + degradation ladder share the per-step attempt budget (<= 5)」通过。 |
| **AC-7** 推理等级（reasoningEfforts 请求构造、UNSUPPORTED_REASONING_EFFORT、kimi 特例移除） | **未验证** | **未实现**：M1 notes §5 明示不做 M3；全仓 grep `reasoning_effort` 无请求构造、无 `UNSUPPORTED_REASONING_EFFORT`；`capabilities.js` 只解析元数据字段，不用于请求。PRD §11 的 v2.3 发布门槛四条线不含它。 |
| **AC-8** compat 开关（maxTokensField/systemRole/requiresReasoningContentOnAssistantMessages） | **未验证** | **未实现**（同 AC-7）；`loop.js` 无 maxTokensField/systemRole 构造；notes 自认 M3 未做。 |
| **AC-9** 空响应不是成功：EMPTY_RESPONSE 可重试、不写空助手消息 | **通过** | `loop.js:959-982` 空 completion → `LlmError('EMPTY_RESPONSE')` → `shouldRetry` 重试，耗尽→stream-error；`llm-loop-retry.test.js`「empty completion is EMPTY_RESPONSE: retried then succeeds; all-empty ends in stream-error」。 |
| **AC-10** 错误脱敏：消息/run 记录/诊断不含 API Key/Authorization/endpoint query | **通过（修复后）** | 安全评审 V23-3 发现 inBand 的 `providerMessage` 漏脱敏 → 已修（`llm/errors.js` inBand 分支 + `toLlmError` 统一对 `failure.providerMessage` 脱敏、新增单测 `llm-errors.test.js`）；`classifyHttpError` body/url/message `redactSecrets`；`diagnosticsOf` 只导出安全字段；本验收独立测试「AC-10」；§7 复评确认已修。 |
| **AC-11** 适配器抽取等价（请求体与 SSE 解析逐字段等价） | **通过** | `llm/adapters/openaiCompletions.js` 从 `network.js`/`modelTransport.js` 搬入；`llm-adapters.test.js` 11 项覆盖 URL/headers/body 不变量/parse SSE/tool_calls/usage；现有 stream 回归原样通过（未删断言）。 |
| **AC-12** 协议感知发现（URL/鉴权/4MiB/MISSING_CREDENTIAL、测试连接结构化） | **未验证** | **未实现**：无 `llm/discovery.js`（`ls` 无），无 `MISSING_CREDENTIAL` 发现路径（只在 ERROR_CODES 表中有该字符串）；settings 的「获取可用模型」是 v2.2 旧逻辑，无协议感知/4MiB 上限。notes 自认 M3 未做。 |

## 4. M2 MCP v2.2 AC-13..AC-24 逐条四态

| AC | 结论 | 证据 |
|---|---|---|
| **AC-13** schema v2：旧 `{args:"-y, pkg"}` 只读拆数组、serverName 去重、transport 默认 stdio、enabled 默认 true | **通过** | `mcp/schema.js` `normalizeMcpServers`（`mcp-v2-schema.test.js`「legacy {args:"-y, pkg"} is split read-only; defaults fill transport/timeouts/toolLoading」）；独立测试同断言（args→`['-y','pkg']`、serverName my_server、timeoutMs 60000）。 |
| **AC-14** serverName 稳定：改显示名不换命名空间、同名冲突拒绝 | **通过** | `mcp-v2-schema.test.js`「serverName is stable on edit (AC-14): display-name edits never change the namespace」；`validateMcpServerInput` serverName 唯一性。 |
| **AC-15** Streamable HTTP：URL 仅 http(s)、拒内嵌凭据、跨源重定向不转发 Authorization | **通过** | `mcp/transport.js` `validateMcpUrl`/`createGuardedFetch`；`mcp-http.test.js` 真回环 Streamable HTTP connect/listTools/callTool、guarded fetch 同源/跨源/303、跨源重定向 Authorization 不外泄、401→MCP_CREDENTIALS_UNAVAILABLE、探活超时。 |
| **AC-16** 凭据存储：主进程加密、get-settings/列表/详情只回 hasValue、渲染层读不回 | **通过（修复后）** | `mcp/credentials.js` safeStorage `safe:v1:` 加密（`mcp-credentials.test.js`）；`mcp-v2-ipc.test.js`「save/list/clear are write-only…」「credential IPC channels are handleTrusted only」「native confirmation…never secret values」；V23-4 safeStorage 不可用明文落盘 → 已修（saveCredentials `MCP_CREDENTIALS_UNAVAILABLE` 不写盘，单测补）。 |
| **AC-17** `${credential:NAME}` 引用解析；缺密钥→waiting-credentials 其余服务器继续；保存后下次生效 | **通过** | `mcp/credentials.js` `expandServerTemplates`（env/headers/args/url）；`mcp-v2-ipc.test.js`「missing credential → waiting-credentials status; probe returns MCP_CREDENTIALS_UNAVAILABLE; saving credential clears the state」；`mcp-http.test.js`「missing credential → MCP_CREDENTIALS_UNAVAILABLE without contacting the server」。 |
| **AC-18** 脱敏：已解析密钥及 URL 编码→[redacted]；日志无 headers/env 值 | **通过** | `mcp/errors.js` `redactMcpSecrets`/`sanitizeMcpMessage`；`mcp-errors.test.js` 脱敏+控制符+截断；`mcp-http.test.js` 工具结果脱敏；本验收独立测试。 |
| **AC-19** 结构化 MCP_* 错误码；单服务器失败只自身 + notice 带 serverName/errorCode | **通过** | `mcp/errors.js` `MCP_ERROR_CODES`（MCP_TIMEOUT/CONNECTION_CLOSED/SERVER_UNAVAILABLE/INVALID_RESULT/REQUEST_FAILED/CREDENTIALS_UNAVAILABLE…）`normalizeMcpErrorCode` 旧码归一；`mcp-http.test.js`「single-server failure is isolated…」「HTTP 401 is classified…」; `loop.js` notice 带`errorCode`。 |
| **AC-20** 超时与关闭：timeoutMs 60s(上限 300s)/startup 30s/close 5s、超时兜底、无残留 | **通过** | `mcp/schema.js` 默认值常量（60000/300000/30000/5000）；`mcp-http.test.js`「tool call timeout yields MCP_TIMEOUT status timeout; run continues」「probe timeout…returns MCP_TIMEOUT within budget」；close 预算沿 v2.1.1 tests（V211-A2）。 |
| **AC-21** 状态展示：状态（未测试/可用/不可用/已禁用/等待凭据）+最近错误+工具数；探活远程 | **通过** | `mcp/manager.js` `listMcpServers` 状态 + `mcp-v2-ipc.test.js`「missing credential → waiting-credentials status…」；`mcp.js` `mcpStatusText` 五态文案；`mcp-http.test.js`「probeMcpServer works for remote URL…」。无 Electron E2E（覆盖缺口）。 |
| **AC-22** 连接复用：懒连接/空闲回收/配置变更卸载/重连退避/工具列表刷新原子替换 | **未验证** | **未实现**：m2-notes §5 明示「跨 run 连接复用/重连/工具刷新（架构 §4.4 P1）未做」；全仓无 `list_changed`/reconnect 实现；当前每 run 连接、finally 关闭。 |
| **AC-23** 安全边界保持：stdio 本地命令/远程 URL 需原生确认（完整 command+args+URL 引用名）、MCP 工具 ask、全自动不绕、只读拒 | **通过** | `mcp-v2-ipc.test.js` native confirmation 展示 URL+引用名不含密钥、plaintext env/headers rejected before confirm；`mcp-http.test.js`「stdio env = SDK safe whitelist + resolved explicit env, never process.env」；`mcp-v2.1.1.test.js` 原有用例；权限 `ask` 沿用（agent-mcp-bridge tests）。 |
| **AC-24** 回归：v2.2.0 的 MCP 管理/按对话选择/审批/超时/输出上限不回归；五条全量通过 | **通过** | 最终快照六条命令全部 exit 0：npm test 54/759、electron 60、agent 48+3、stress 7+1、agent-only 27、external 13；原 `agent-mcp-bridge.test.js`/`agent-v2-acceptance.test.js` 等通过。 |

## 5. M5 通用 ACP + DSH AC-25..AC-30 逐条四态

| AC | 结论 | 证据 |
|---|---|---|
| **AC-25** 后端可扩展：dsh-acp 出现在引擎菜单；默认 builtin；Codex 行为不变 | **通过** | `backendRegistry.js` 新增 `DSH_ACP='dsh-acp'`（name DSH (ACP)、protocol acp、level l1、permissionModes ['readonly']、capabilities tokenDelta:false）；`agent-external-acp.test.js`『declares dsh-acp with ACP protocol, L1 capability facts and readonly only』；`agent-external-ipc.test.js` 后端列表 2 项；`externalEngines.js` 多后端 UI 支持。 |
| **AC-26** DSH 启动握手：`dsh --profile acp` → initialize/session/new/session/prompt；cwd=工作区真实路径；无工作区不启动 | **通过** | `acpClient.js`（initialize/authenticate/session/new/prompt）；`agent-external-ipc.test.js`「dsh-acp happy path…」「dsh-acp is not spawned when unconfigured or no workspace」；`run.js` 按 protocol 分派；m5-notes §5 记真实 dsh 0.3.0-rc.2 initialize/session/new/close 冒烟通过（本人未重跑）。 |
| **AC-27** ACP 事件映射：tool_call/tool_call_update/usage_update→工具卡与用量；无逐字 delta 明示「非逐字流式」 | **通过** | `agent-external-acp.test.js`『tool_call / tool_call_update map to tool card events and records』『usage_update maps to usageTotal/usageAbsolute』；`run.js:503-504` `external_no_token_delta` notice「…非逐字流式」。 |
| **AC-28** ACP 审批透传：`session/request_permission` → 弹 `#agent-approval-modal` 并用 tool_call 补全；只回 allow-once/reject；未知 fail-closed | **通过** | `acpAdapter.js:339-394`；`agent-external-acp.test.js`「request_permission in standard opens a card, maps allow_once and deny」「request_permission in readonly auto-rejects without opening a card」「request_permission without allow_once option fails closed」「request_permission after the run ended is auto-rejected」。 |
| **AC-29** 权限与能力边界：DSH 只读（standard 待冒烟）、全自动禁用；不暴露 plan/todo/终端/文件系统能力明示 | **通过** | `backendRegistry.js:62` `permissionModes:['readonly']`；`mapPermissionMode('dsh-acp','standard'|'full-auto')→readonly+downgraded`（agent-external-acp test）；`run.js` 全自动降级 notice；无 plan/todo 面板（notes §6）。 |
| **AC-30** 失败回退与只读降级：DSH 不可用/崩溃/协议错误 → 明确错误+「改用自带 Agent 重试」（不丢已输出）；历史只读可读可导出 | **通过** | `agent-external-ipc.test.js`「dsh-acp crash mid-prompt ends with stream-error and records the failure」；ACP 用统一 `external_*` 错误通道与 v2.2 回退条；历史外部对话只读路径沿用 v2.2（`agentUi` external readonly）无改动。无 DSH 专属 E2E（覆盖缺口）。 |

## 6. M4 沙箱执行器专项（无编号 AC，按 arch §5.4 S0–S4）

| 阶段 | 结论 | 证据 |
|---|---|---|
| S0 契约冻结 | **通过** | `sandbox.js`：`SANDBOX_MODES`/`SANDBOX_ERROR_CODES`/`WINDOWS_UNENFORCED=[network,read]`、`resolveSandboxPolicy`、`confine` 契约；`agent-sandbox.test.js` S0 11 项全过（含 SANDBOX_UNAVAILABLE fail-closed、danger-full-access enforcement none）；独立验收 S0 4 项。 |
| S1 Windows 执行器 | **通过** | `agent-sandbox.test.js`「S1 real Windows backend」3 项通过（workspace-write 工作区内写成功/工作区外 sandbox_denied/读外允许；read-only 写拒；exit code/stdout 透传；helper 实机）。 |
| S2 权限预设与 UI 接线 | **通过** | `permissions.SANDBOX_PRESETS`：readonly→read-only+never、standard→workspace-write+on-request、full-auto→workspace-write+never、danger-full-access 单独+requiresExplicitConfirmation；`permissionState.grantDangerFullAccess` 显式/工作区限定（`agent-sandbox.test.js` S2）；`agentUi` 审批卡 `data-field="sandbox"`。 |
| S3 错误模型与观测 | **通过** | `classifySandboxOutcome`：127+`windows-acl-run:`→runner_error；EACCES/EPERM/EROFS/GBK→sandbox_denied；`isSandboxFatalErrorCode`（agent-sandbox.test.js S3 4 项）；`loop.js` fatal 走 stream-error。 |
| S4 边界验证与收尾 | **部分通过** | `enforcement:'partial'`+`unenforced:['network','read']` 如实上报（projectRunSandbox 独立测试）；但 `checkWorkspaceSandbox`/`cleanupWorkspaceSandbox` 无调用点（安全评审 G3）、S4 网络限制未做（诚实标注 unenforced）；`checkWorkspaceSandbox` 仅在测试中被调。 |

- 安全底线：无 helper/后端 → `SANDBOX_UNAVAILABLE` 不 spawn（`sandbox.js:257-320`、`shell.js:364-375`）；`danger-full-access` 需独立显式确认 token（`ipc.js`）；`sandbox_denied`≠`runner_error`；Windows 固定 partial 不称 full。
- 安全评审 v2.3 综述：**Go（0 阻断 / 4 应修 / 7 建议）**；4 应修已在 §7 复评确认修复，7 建议未修（G1–G7，观察）。

## 7. 安全评审 v2.3 与复评（交叉引用）

- 原评审（`docs/reviews/security-review-v2.3.md` §0）：**Go：0 阻断 / 4 应修 / 7 建议**。
  - V23-1（M4）`CHAT_IN_ONE_SANDBOX_HELPER_DIR` 无打包版门禁、helper 可被替换 → **已修**（`winAcl.js` helperDir 走 `envOverrideAllowed()` + manifest sha256 完整性）；复评已确认。
  - V23-2（M4）read-only「所有写入都会被拒绝」文案失实 → **已修**（改「工作区写入被拒绝」，shell.js + agentUi.js）。
  - V23-3（M1）inBand `providerMessage` 漏脱敏 → **已修**（llm/errors.js + 单测）。
  - V23-4（M2）safeStorage 不可用 MCP 凭据明文落盘 → **已修**（saveCredentials fail-closed）。
  - §7 复评（2026-12-20）：V23-1..V23-4 全部「已修」；复评时 `npm test` 54 套件/759 项全过、test:external 13/13。
  - 7 条建议 G1–G7（未修，不阻断）：G1 probeHelperAvailable 只看 csc 存在即判 partial；G2 拒绝签名过宽；G3 S4 清理无调用点；G4 短 secret 不脱敏；G5 acpAdapter title 未 clip；G6 无 reject_once 时 fallback reject_always；G7 provider protocol 白名单未扩。
- 我另核实：`acceptForSession` 等三字面量 src 0 命中；两个外部后端 permissionModes 仍 ['readonly']；schemaVersion 2；apiKeyEnv 仍拒（独立验收静态门禁）。
- UI 走查（`docs/reviews/ui-v2.3-review.md`，参考）：7 个 UI 缺陷（0 高、3 中、4 低）——U-01..U-04 已修（full-auto 文案、元数据默认等级下拉、外部审批 impact、model-meta 样式），L-01..L-03 低优先未修；另有 3 条观察（danger-full-access 渲染层无入口等）。

## 8. 验收期间并行改动（W138 收尾 + 安全修复 + 我的独立测试）

- 07:47 开始验收时：HEAD `62bb82e`，工作区仅 `release-notes-v1.2.5.md`；`npm test` 51 套件/696 项，`test:agent` **失败**（47/48，`m2:protected-path-policy`）。
- 07:48–07:56 W138 收尾（客户端）：新增 `test/unit/agent-sandbox.test.js`（21 项）；`winAcl.js` 删 2 行 CIO_SBX_DEBUG 日志；`context.js` AGENT_GUIDANCE 第 9 条压短（修 `m2:protected-path-policy` 的 context_trimmed 回归）；`docs/agent-v2.3-m4-notes.md` §5 更新。→ 52 套件/717 项、六条全过。
- 07:53–07:58 安全评审 → V23-1..V23-4 修复（winAcl.js/llm-errors.js/mcp-credentials.js/shell.js/agentUi.js/index.html/settings.css/settings.js 等）+ `test/unit/agent-v2.3-security-fixes.test.js` + llm-errors/mcp-credentials 新增用例；security-review §7 复评。
- 07:56–07:59 UI 走查（`docs/reviews/ui-v2.3-review.md`）：U-01..U-04 已修（full-auto 文案、元数据默认等级下拉、外部审批 impact、model-meta 样式）、L-01..L-03 低优先未修＋3 条观察。
- 我（07:56）新增 `test/unit/agent-v2.3-acceptance.test.js` 35 项（独立验收）。
- 最终状态：`git status` 列出上述未提交改动；HEAD 仍 `62bb82e`。工作树未提交。
- 结论：以上并行改动不改变 AC 判定（修复只提高达标度）；本报告以 08:01–08:03 的最终快照为准。

## 9. 未修复缺陷 / 观察 / 覆盖缺口

**未修复缺陷（不阻断）**：
- 无阻断、无应修级产品缺陷。
- 低优先观察（安全评审 7 建议，未修）：G1–G7（见上）。
- UI 走查低优先未修 3 条（`ui-v2.3-review.md`）：L-01 外部引擎说明仍写只支持 Codex CLI、L-02 编辑 MCP 时 serverName 输入框未禁用（schema 会忽略）、L-03 元数据编辑可访问性（aria-controls/fieldset）。
- AC-4 的「错误卡片展示中文摘要 + code + requestId」未实现（notes 自认）；AC-3 的设置页元数据保存无自动化测试 → 两条 AC 记「部分通过」。
- 文档缺口：`docs/test-change-log-v2.3.md` 未创建（PRD §7 #3 要求同步更新 `docs/test-change-log-v2.md`；本轮我以独立验收节补记见下）；m4-notes 的「M4 独立安全评审未做」已由 security-review-v2.3 补上。

**覆盖缺口（非缺陷）**：
- 无 M4 的 Electron 级 E2E（沙箱仅在 `agent-sandbox.test.js` 真机单测）；
- 无远程 MCP 的 Electron E2E（`mcp-http.test.js` 回环 HTTP 只测单测；agent-only.cjs 只改了既有 MCP 断言）；
- 无 DSH 的 Electron E2E / 真实 UI 走查（`agent-external-ipc.test.js` 假 ACP 单测；真实 dsh 冒烟只在 m5-notes §5，本人未重跑）；
- 设置页模型元数据编辑（AC-3）无自动化测试；错误卡片诊断展示（AC-4）无实现；
- 真实 Codex standard 档、真实 DSH standard 档未验证（按 PRD §11 保持只读）；
- 真实 Windows 沙箱 helper 的 S1 3 项我本轮实跑通过（agent-sandbox.test.js）；S4 网络限制、硬链接边界如实列为 unenforced；
- 回滚（装回 v2.2.0 打开 v2.3 数据）未实测。

## 10. 最终结论与建议

- **v2.3 四条线（M1/M2/M4/M5）独立验收通过**：24/30 AC 通过、2 部分、4 未验证（均为未开工的 M3/AC-22 遗留）、0 未通过；六条全量回归全绿（54/759，含独立验收 35 项）。
- 发布前：剩余 7 条安全建议按需处理（不阻断）；AC-4 诊断展示与 AC-3 元数据测试列为后续；`docs/test-change-log-v2.3.md` 由我补记（附 `docs/test-change-log-v2.md` §18）。
- 未改 `src/`、未改既有测试、未 commit；新增/修改文件：`test/unit/agent-v2.3-acceptance.test.js`、本报告、`docs/test-change-log-v2.md` §18。
