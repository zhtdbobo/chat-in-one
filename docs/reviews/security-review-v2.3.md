# chat-in-one v2.3 安全评审（M1 模型接入层 / M2 MCP v2.2 / M4 沙箱执行器 / M5 ACP+DSH）

- 评审日期：2026-12-20
- 评审对象：HEAD `62bb82e`（`43a1118` = M1 模型接入层 + M5 ACP/DSH；`b1a9c53` = M2 MCP v2.2 + M4 沙箱执行器；`62bb82e` 仅 PRD 注记）
- 依据：`docs/agent-v2.3-arch.md` §3–§6、§8；`docs/agent-v2.3-prd.md` §11；`docs/agent-v2.3-{m1,m2,m4,m5}-notes.md`；`docs/reviews/sandbox-research.md`
- 全部行号按 `git show HEAD:<file>` 核对。评审期间工作区另有未提交改动（`context.js` 文案、`winAcl.js` 删 2 行 debug、新增 `test/unit/agent-sandbox.test.js`），不影响按 HEAD 的结论

## 0. 结论

**Go：0 阻断 / 4 应修 / 7 建议。**

四条线的主干安全边界成立：模型元数据以主进程为准且重试有界，`apiKeyEnv` 仍禁；MCP 凭据只写不读、env/headers 仅存 `${credential:NAME}` 引用、跨源重定向拒绝、原生确认覆盖新字段；M4 对 `run_command` 全部经过 `confine()`，无 helper/后端即 `SANDBOX_UNAVAILABLE` 不 spawn，`enforcement:'partial'` + `unenforced:['network','read']` 如实上报，`danger-full-access` 只能经独立确认 token 取得；M5 的 ACP 路径最小环境、cwd 主进程校验、审批只回 allow-once/reject-once、外部仍 readonly。v2.1.1/v2.2 的 R1–R13、审批决定集与 provider 契约未回退。

## 1. 评审重点逐条结论

### 1.1 模型接入层 — 通过（1 应修：V23-3）

- 主进程元数据权威：`loop.js:335-349` 先 `llmCapabilities.resolveModelInfo(providerId, modelName)`；
  `contextWindow` 有主进程值就以它为准（`loop.js:340`），无则回落渲染层 `contextWindowTokens` 并只作 hint；
  `capabilities` 以主进程值合并覆盖渲染层（`loop.js:345-349`）；
  无元数据时 `loop.js:620-627` 发 `model_metadata_missing` notice。
  `capabilities.js:282-301` 只读 store 的 `provider.allModels`，`normalizeModelInfo`（`137-169`）/`whitelistModelEntry`（`211-257`）字段白名单，未知字段丢弃。
- 错误脱敏：`errors.js:131-135,143` 对 HTTP 错误 body/url/providerMessage 用 `redactSecrets(apiKey)`；
  `loop.js:1560` 的 terminalError 也再脱敏；
  `diagnosticsOf` 只导出 code/status/requestId/providerId/modelName/endpointHost/attempts/retryable/providerMessage/param（`errors.js:214-230`）。
  **缺口见 V23-3（inBand 路径的 providerMessage 未脱敏）。**
- 重试边界：`retry.js:13-15` 默认 2 次、上限 5、单步总尝试 ≤5；
  `shouldRetry`（`retry.js:90-101`）的 `visibleOutput` 分支直接 `retry:false`（`:96`）；
  `loop.js:986-992` 用 `attemptVisible || partialContent/partialReasoning/partialToolCalls` 判 `sawOutput`；
  重试与降级阶梯共享 `attemptsUsed`（`loop.js:933-936,1028`），`retry` 记录 `{step,attempt,code,delayMs,providerRetryAfterMs}`（`loop.js:968-971,996-1000`）；
  `sleepWithSignal` 可被 abort（`retry.js:61-85`）；
  `AbortError`/`ABORTED` 不可重试（`retry.js:30-34`）。
- `apiKeyEnv` 仍禁：`providerSchema.js:38-40` 非空即 `api_key_env_forbidden`，`PROVIDER_FIELDS` 无该字段（`:6-9`）。
  凭据边界未退化：`loop.js:446-450` 仍只 `resolveStoredProvider(providerId)`；
  `get-settings` 的 provider 投影仍只 `hasKey`/`__MASKED__`。
- 适配器：`llm/adapters/registry.js` 协议 → adapter 映射；未知协议回落 `openai-completions`（与 arch §3.4「默认 openai-completions」一致）。

### 1.2 MCP v2.2 — 通过（1 应修：V23-4）

- `${credential:NAME}` 引用覆盖 command/cwd/url/args/env/headers（`mcp/credentials.js:40-57`），`expandServerTemplates` 在连接时解析、缺凭据返回 `MCP_CREDENTIALS_UNAVAILABLE` 不 spawn（`credentials.js:212-252`）。
  `schema.js:193-221` 的 `validateSecretMapInput` 拒绝明文 env/headers（非引用 → `invalid_env`/`invalid_headers`）；
  读侧 `normalizeSecretMap`（`schema.js:75-88`）把旧明文直接丢弃；
  `toPublicMcpServer`（`:152-183`）只回 `envRefs`/`headerRefs`/`credentialRefs[].hasValue`，无 null 值。
- 凭据只写不读：`credentials.js:59-77` 只主进程读 store；
  `validateCredentialValue` 限 8192/拒控制字符（`:114-125`）；
  IPC `list-mcp-credentials` 只回 name+hasValue（`ipc.js:941-944`）、`save-mcp-credentials` 不回显值（`:946-963`）；
  `get-settings` 删除 `mcpCredentials`（`ipc.js:261`）、`save-settings` 删除并恢复旧 `mcpServers`（`ipc.js:370-376`）。
- 传输：`transport.js:25-52` `validateMcpUrl` 仅 http/https、拒内嵌凭据/空白/控制字符/≤2048；
  `createGuardedFetch`（`:57-102`）手动 redirect，**跨源直接拒绝**（`:88-90`），同源最多 5 跳（`:77-100`）；
  stdio env 为 SDK `getDefaultEnvironment()` + 显式 env，不 `...process.env`（`transport.js:140-147`）。
- 原生确认：`ipc.js:739-784` 按 transport 展示（stdio 完整 command+args+cwd+env 名；
  http URL+header 引用名），`defaultId:1/cancelId:1`；
  `save-mcp-server` 在 `manager.saveMcpServer` 前确认（`:811-813`），`set-mcp-server-enabled` 启用时确认（`:848-852`），`probe-mcp-server` 每次确认（`:897-898`）。
  `save-settings` 依旧不能写 `mcpServers`/`mcpCredentials`（`:370-380`）。
- 错误脱敏：`mcp/errors.js:119-134` `redactMcpSecrets`（含 URL/JSON 转义形态）+ `sanitizeMcpMessage` 截 500；
  `mcpClient.js:167` 等传 `prepared.secrets`；
  `mcpBridge.js:334` 工具结果 redact。
  **缺口见 V23-4（safeStorage 不可用时保存走明文回落）。**

### 1.3 M4 沙箱执行器 — 通过（2 应修：V23-1、V23-2）

- fail-closed：`sandbox.js:257-320` `confine()` 非 win32 抛 `SANDBOX_UNAVAILABLE`（`:275-277`）、`winAcl.ensureHelper()` 失败抛（`:281-285`）、非法策略/根抛 `SANDBOX_INVALID_*`（`:126-190`）；
  `shell.js:364-375` catch 后直接返回错误（未走到 spawn），`loop.js:1438-1452` 将 `FATAL_SANDBOX_ERROR_CODES` 视为 run 级 fatal 并 `throw`，`loop.js:1563-1566` 走 stream-error。
  默认 `ctx.sandboxPolicy` 缺失时 `shell.js:351-362` 也默认 `workspace-write` 并重新 `resolveSandboxPolicy`（不「无沙箱」跑）。
- enforcement 如实：`sandbox.js:51` `WINDOWS_UNENFORCED=['network','read']`，`confine` 固定 `enforcement:'partial'`、`backend:'windows-acl'`（`:304-310`）；
  `projectRunSandbox`（`:326-360`）同；
  run header/stream-start/permission-mode record 均写 `sandboxMode/enforcement/sandboxUnenforced`（`loop.js:536-538,558-561,591-596`）；
  `shell.js:294-304` impact 文案写「enforcement=partial；
  读取与网络不受限制，不是完整沙箱」。
- `danger-full-access`：只在 `permissionMode==='full-auto' && permissionSnapshot.dangerFullAccess===true && !mismatch` 才取该 preset（`loop.js:502-505`）；
  `SANDBOX_PRESETS` 中 `full-auto` 是 `workspace-write`（`permissions.js:43-51`）；
  `request-agent-permission-mode` 用独立 `DANGER_FULL_ACCESS_CONFIRMATION_FACTS` 原生确认并 mint 一次性 token（`ipc.js:1004-1087`），`set-agent-permission-mode` 只消费 token 且校验 `consumed.mode===mode`（`:1111-1124`）；
  `grantDangerFullAccess`（`permissionState.js:82-96`）绑定 `(chatId, workspaceId)`，切换工作区 `getEffectiveAuthoritativeState` 返回标准（`:124-133`）。
- `sandbox_denied` vs `runner_error`：`sandbox.js:362-403`（`RUNNER_SIGNATURE='windows-acl-run:'`+exit 127 判 runner_error；
  EACCES/EPERM/EROFS/GBK「拒绝访问」判 sandbox_denied）；
  `shell.js:456-476` 分别 `ok:false, sandboxDenied:true, code:'sandbox_denied'` 与 `runner_error`（走 stream-error 的 fatal 处理）；
  `loop.js:1433` 把 sandbox_denied 计失败（status error → failureStreak）。
- helper Win32 失败 fail-closed：`windows-acl-run.cs:847-861` 顶层 catch 输出 `windows-acl-run: <detail>` 并 exit 127；
  `CreateRestrictedToken`（`:562-565`）、`SetTokenInformation`（`:510-513`）、`CreateProcessAsUserW`（`:623-627`）、`AssignProcessToJobObject`（`:629-637`）等失败即 throw 由 Main 兜住；
  `RunChild` 失败路径先 `TerminateProcess` 再抛（`:632-645`）。
- 真的限制写吗：`windows-acl-run.cs:402-431` GrantWrite 给 workspaceSid `GRANT_MASK`（FILE_GENERIC_WRITE|DELETE|FILE_DELETE_CHILD）并给 world 加 `FILE_DELETE_CHILD` DENY + Low 标签；
  `CreateRestrictedToken` 带 `WRITE_RESTRICTED`（`:562`）、`RestrictTokenIntegrity` Low IL（`:498-514`）。
  读/网络不限制由 `WINDOWS_UNENFORCED` 如实声明（见上）。
- `enforcement` 的来源为 `probeHelperAvailable()` 启发式（`winAcl.js:151-163`；
  `sandbox.js:344-350`）；
  **注意：csc 存在但编译失败时 run header 先写 `partial` 再由命令失败 `SANDBOX_UNAVAILABLE`，见 G1。**

### 1.4 M5 通用 ACP + DSH — 通过

- `acpClient.js:38-60` 复用 `createProcessHost` + `createJsonRpcClient`（同一 8MB 行限、超时/杀树）；
  `run.js:411-415` 用 `buildMinimalEnvironment()`（不含 API Key/CHAT_IN_ONE_*），`cwd: resolved.workspace.path`（`:414`）、`session/new cwd` 同一值（`:466`）；
  `clientCapabilities.fs/terminal:false`（`acpClient.js:74-77`）。
- 外部输出不可信：acpAdapter 的字段走 `cleanText`/`clip`（`acpAdapter.js:26-36`），事件走既有 agent-* → `agentUi` `textContent`（沿用 v2.2 的不可信处理，无 innerHTML）；
  `session/update` 未知类型只 notice（`:278-285`）。
- 审批：`acpAdapter.js:339-394` 只认 `optionFor('allow_once')` 与 `reject_once||reject_always`，无 allow_once 则 fail-closed 拒绝（`:349-353`）；
  `isRunActive()`/`getPermissionMode()==='readonly'` auto-decline（`:354-361`）；
  broker.open → 只回 `{outcome:'selected',optionId}` 的 allow-once 或 reject；
  未知服务端请求 `run.js:436-439` 回 -32601。
- 外部禁用 full-auto：`backendRegistry.js:62` `permissionModes:['readonly']`；
  `mapPermissionMode` 对 full-auto/standard 降 `readonly`（`:88-100`）并 notice。
  `dsh-acp` 也是 L1（`:51`），不造假。
- `acpClient.js:100-128` session/new、resume、prompt 的 `sessionId` 由主进程维护；`session/resume` cwd 校验由 run 复用既有 previousThread 逻辑。

### 1.5 v2.1.1 / v2.2 边界回归 — 通过

- `git grep -nE 'acceptForSession|acceptWithExecpolicyAmendment|applyNetworkPolicyAmendment' -- src` = **0**；
  `backendRegistry.js:38,62` 两个外部后端都仍 `permissionModes:['readonly']`；
  `export.js:56` `schemaVersion:2`；
  `providerSchema.js:38-40` apiKeyEnv 仍拒；
  `apiKeyEnv` grep 仅见该拒绝。
- M2/M4 未改 `external/run.js`/`approvalBridge.js`（`git diff --name-only 43a1118 b1a9c53` 无这两个文件），v2.2 R1–R13 修复（并发预留、store chat.backend 权威、更严权限、env 白名单、坏行终止、killTree 等）原样；
  M1 的 `loop.js` 改动均带 v2.3 注释。
- `approvals.js:8` `VALID_DECISIONS` 仍 `['allow_once','deny']`；`approvalBridge.js` 决策白名单（`133-144`）未变。

## 2. 阻断

**无。**

## 3. 应修（4 项）

### V23-1（M4）打包版 `CHAT_IN_ONE_SANDBOX_HELPER_DIR` 未受环境变量门禁，helper 可被替换

- **证据**：`winAcl.js:38-42` 的 `helperDir()` 无条件读 `process.env.CHAT_IN_ONE_SANDBOX_HELPER_DIR`（`helperExePath()` `:44-46` 随之）；
  而 `envOverrideAllowed()`（`:26-32`）只挡住了 `CHAT_IN_ONE_SANDBOX_HELPER`（`:48-53`）。
  `isFresh` 仅比 `mtimeMs >= source.mtimeMs` 和 size（`:139-147`）。
  `ensureHelper` 在 `isFresh(target, source)` 为真时直接返回该路径（`:177-180`）。
- **攻击场景**：打包版中若有进程能为 chat-in-one 设置环境变量（同一用户级攻击或继承的构建脚本），把 `CHAT_IN_ONE_SANDBOX_HELPER_DIR` 指到自备目录并放同名 `windows-acl-run.exe`（改 mtime 即可过 `isFresh`），之后所有 `confine()` 都走这个「helper」——沙箱形同虚设且以用户权限执行任意 exe。
  M1 R4 曾对 `CHAT_IN_ONE_CODEX_BIN` 做过同类打包版门禁，此为漏网。
- **修复**：`helperDir()`/`helperExePath()` 也走 `envOverrideAllowed()`（打包版固定 `path.join(userData,...)`），并对 helper 做 sha256/大小复核；
  不能只靠 mtime；
  单元测试 env override 在 `app.isPackaged===true` 下无效。

### V23-2（M4）read-only 档「所有写入都会被沙箱拒绝」文案失实：Everyone 仍在 restricting SID

- **证据**：`windows-acl-run.cs:774-777` 对 read-only 也把 `worldSid`（Everyone）加进 `restricting` 列表（只加 logonSid/worldSid，无 workspaceSid）；
  `shell.js:296-298` 与 `agentUi.js:3587-3589` 对 read-only 写「所有写入都会被沙箱拒绝」。
  WRITE_RESTRICTED 的访问检查对含 Everyone ACE 的目录（如默认允许 Everyone 写的公共目录）仍可通过。
- **影响**：read-only 被描述得比实际强（「所有」）；被提示注入的模型可能被误导以为 read-only 绝对安全。应把文案改为「工作区写入被拒绝（enforcement=partial，读取与网络不受限）」一类，不写「所有写入」。
- **修复**：改 `shell.js:297` 与 `agentUi.js:3588-3589` 的文案；若要真全禁写需去掉 world 的 restricting SID 或为 read-only 单独建无 Everyone 的清单（DSH 保活需要，可只做文案）。

### V23-3（M1）`inBand` 错误的 `providerMessage` 漏脱敏

- **证据**：`errors.js:164-178` 的 `classifyGenericError` inBand 分支写 `providerMessage: (info.message || '').slice(0, MAX_PROVIDER_MESSAGE)`，没走 `redactSecrets`；
  对比 HTTP 分支出 `errors.js:143` 已脱敏。
  `toLlmError(error,{apiKey})`（`:197-206`）只重写 `message`/`failure.message`，不碰 `failure.providerMessage`。
  该字段经 `diagnosticsOf`（`:227`）进 stream-error 与 run-end。
- **影响**：provider 在 200 响应体内回显 API Key 时（例如错误详情含 `Authorization`）会把未脱敏文本带进 UI/日志。低配 provider 也可能。
- **修复**：`errors.js:176` 用 `redactSecrets(info.message, apiKey ? [apiKey] : [])`（需在 context 传 apiKey，或 `toLlmError` 里统一对 `failure.providerMessage` 再做一次 `redactSecrets`）；
  补一条 inBand 回显 key 的单测。

### V23-4（M2）safeStorage 不可用时 MCP 凭据静默明文落盘

- **证据**：`mcp/credentials.js:79-86` `encryptValue` 直接 `store.protectApiKey(String(value))`；
  `store.js:169-176` 的 `protectApiKey` 在 `!safeStorage.isEncryptionAvailable()` 时 `return value`（未加 `safe:v1:` 前缀，原文返回）；
  `credentials.js:103-112` `resolveCredential` 对无前缀值原样返回。
  `test/unit/mcp-credentials.test.js:117-126` 只测了「解密时不可用返回空」，未测「保存时不可用」。
- **影响**：safeStorage 不可用（非 Windows 或 DPAPI 失效）时 `mcpCredentials` 的 `secret value` 原样写进 electron-store JSON，与「safeStorage 加密、只写不读」的承诺不符。
- **修复**：`saveCredentials` 前若 `safeStorage.isEncryptionAvailable() !== true` 返回 `{ok:false, code:'MCP_CREDENTIALS_UNAVAILABLE'}`（fail-closed），不要落盘；
  或 `credentials.encryptValue` 在无前缀时拒绝并报错；
  补「保存时不可用」单测。

## 4. 建议（7 项，不阻断）

- **G1（M4）`probeHelperAvailable()` 只看 csc 存在即判 `enforcement:'partial'`**：`winAcl.js:151-163`（`return !!findCsc()`）、`sandbox.js:344-350` → `loop.js:536-538` 的 run header 会先写 partial，但 `ensureHelper` 的编译可能失败（第一次执行 `SANDBOX_UNAVAILABLE`）。
  建议「projected」与「actual」分开记，或在 run start 前 `await ensureHelper()` 失败则写 `enforcement:'none'` + sandboxError。
- **G2（M4）`classifySandboxOutcome` 的拒绝签名过宽**：`sandbox.js:237-246,384-401` 只在 stderr/stdout 子串匹配 `access denied`/`perm denied`/`eperm`/`eacces`/`erofs`（exitCode !=0 也看 stdout）即判 sandbox_denied：普通命令自己的报错即可伪装。
  建议要求平台方言的固定前缀/末行，并保留原始 stderr；
  不要把它作为可信证据（现在已只用于提示/状态）。
- **G3（M4）S4 的 `checkWorkspaceSandbox` / `cleanupWorkspaceSandbox` 无调用点**：`sandbox.js:407-457` 定义+导出，`git grep` 0 调用 → 清理/健康检查（Low 标签、ACE 残留）未接线。
  建议加 IPC/设置页入口并在 `workspace remove` 时调用。
- **G4（M2）`redactSecrets` 忽略长度 <4 的 secret**：`llm/providerSchema.js:130` `.filter(secret => secret.length >= 4)` —— 短 MCP 凭据（如 `123`）被回显时不会脱敏。
  建议对 `redactMcpSecrets` 的 values 不做长度过滤或要求凭据最小长度。
- **G5（M5）acpAdapter 的 `entry.title` 未 clip**：`acpAdapter.js:196-199,236` 存原始 update.title 到 itemCache；
  `toolPayload` 才 clip（`:164`），但 `rec` 的 tool-call record 直接带 `entry.title`（`:194`）→ 一条 8MB 行可存入大 title。
  建议更新时即 `clip(update.title, MAX_TITLE)`，其余 rawInput 同法。
- **G6（M5）无 `reject_once` 时 fallback `reject_always`**：`acpAdapter.js:347,388` 返回 `optionFor('reject_always')` 的 optionId（语义是「始终拒绝」）。
  建议只有 reject_once 才选，否则回 `{outcome:{outcome:'cancelled'}}`，保持「仅一次性」语义。
- **G7（M1）跨协议白名单未随 arch §3.4 扩展**：`llm/providerSchema.js:5` `PROVIDER_PROTOCOLS` 仍只有 `['openai-completions']`（openai-responses/anthropic-messages 未做，属 M3 可选）。
  不是安全缺口，但评审「provider 契约是否合格」时记录下来：未知 protocol 仍拒绝为 `invalid_protocol`（安全 fail-closed）。

## 5. 验证与复核

- **动态**：`npx jest --runInBand --ci` → **52 suites / 717 tests passed**（评审时工作区含新增 `agent-sandbox.test.js`；
  M3 记录基线 51/696）；
  `npm run test:external` → **13/13 passed**。
  未跑：`test:electron` / `test:agent` / `test:stress` / `test:agent-only`（沿用 notes 的 51/696 与各报告；
  本轮只复跑以上两项）。
- **静态**：逐项读 `llm/{errors,retry,capabilities,providerSchema}.js`、`llm/adapters/*`、`mcp/{schema,manager,credentials,errors,transport}.js`、`mcpClient.js`、`agent/sandbox.js`、`sandbox/winAcl.js`、`windows-acl-run.cs` 关键段、`external/{acpClient,acpAdapter}.js`、`loop.js` 相关段、`permissions.js`、`permissionState.js`、`tools/{shell,mcpBridge}.js`、`ipc.js`、`store.js`、`session.js`、`context.js`、`agentUi.js`。
- **边界抽查**：`acceptForSession`/amendment 字面量 0；
  两外部后端 permissionModes 仍 readonly；
  schemaVersion 2；
  `apiKeyEnv` 仍拒（见 §1.5）。
  `43a1118..b1a9c53` 未改 `external/run.js`/`approvalBridge.js`。
- **未验证项（如实）**：真实 Windows 沙箱 helper 的实机写拦截/read-only 断言本轮未重跑（只读代码 + `agent-sandbox.test.js` 存在；
  notes §3 未列 S1 真机通过记录）；
  真实 DSH 0.3.0-rc.2 冒烟引用 M5 notes；
  未做独立渗透。
- **遗留（沿用 notes，不阻断）**：MCP 跨 run 连接复用/重连/工具刷新（arch §4.4 P1）未做；
  顶层 settings 未全量白名单与渲染层 endpoint+明文 apiKey 旧出口（v2.1.1 遗留）未动；
  v2.3 不碰外部 Codex standard 档（保持 readonly）。

## 6. 关闭条件（发布前）

1. V23-1：`CHAT_IN_ONE_SANDBOX_HELPER_DIR` 与 `CHAT_IN_ONE_SANDBOX_HELPER` 同一打包版门禁 + helper 完整性校验（sha256），补单测。
2. V23-2：read-only 文案改「工作区写入被拒绝」，不写「所有写入」；V23-3 inBand providerMessage 脱敏；V23-4 safeStorage 不可用保存 fail-closed，补各单测。
3. G1–G3 记入 `standard`/后续 checklist（probe 与 actual 分离、拒绝签名收窄、S4 清理接线）。
4. 修完复跑 `npm test -- --ci --runInBand` 与 `npm run test:external`。

---

## 7. 复评（2026-12-20，V23-1..V23-4 修复确认）

| 项 | 状态 | 修复与证据 |
|---|---|---|
| V23-1 | 已修 | `winAcl.js`：`helperDir()` 走 `envOverrideAllowed()`（打包版固定 `<userData>/sandbox-helper`，忽略 `CHAT_IN_ONE_SANDBOX_HELPER_DIR`）；`resolveOverride()` 对 `CHAT_IN_ONE_SANDBOX_HELPER` 同门禁。新增 `windows-acl-run.manifest.json` 完整性清单：`size` + exe `sha256` + source `sha256`，`isFresh` 改为 `verifyHelperIntegrity()`；篡改（size/sha）被拒并重新编译。单测：`test/unit/agent-v2.3-security-fixes.test.js`。 |
| V23-2 | 已修 | `tools/shell.js` read-only impact 改为「工作区写入被拒绝，enforcement=partial；读取与网络不受限制，不是完整沙箱」；`agentUi.js` 只读标签改为「只读沙箱（工作区写入被拒绝）」。不再出现「所有写入」表述。单测同上。 |
| V23-3 | 已修 | `llm/errors.js`：inBand 分支 `providerMessage` 走 `redactSecrets`（有 `error.apiKey` 时）；`toLlmError` 统一对 `failure.providerMessage` 再脱敏（并同步顶层 `providerMessage`）。单测 `test/unit/llm-errors.test.js`（inBand 回显 key）。 |
| V23-4 | 已修 | `mcp/credentials.js`：`saveCredentials` 在 `safeStorage.isEncryptionAvailable() !== true` 时返回 `{ ok:false, code:'MCP_CREDENTIALS_UNAVAILABLE' }` 且不落盘；加密结果无 `safe:v1:` 前缀也拒绝。单测 `test/unit/mcp-credentials.test.js`（保存时不可用）。 |

验证：`npm test -- --ci --runInBand` → **54 套件 / 759 项**全过（含并行验收方新增的 `agent-v2.3-acceptance.test.js` 等文件）；`npm run test:external` → **13/13 passed**。

