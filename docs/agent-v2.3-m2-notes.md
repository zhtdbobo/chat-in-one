# chat-in-one v2.3 M2 实现记录（MCP v2.2 核心）

- 日期：2026-12-20
- 基线：HEAD `e92aa64`（v2.2.0 已发布；v2.3 架构与 PRD 已提交）
- 范围：架构 §2.2 的 M2 行 —— schema v2 + Streamable HTTP + 凭据存储 + 结构化错误码 + 设置 UI/探活 + 测试。跨 run 连接复用/重连/工具刷新（架构 §4.4 P1）按 Work 单口径记为遗留。
- 约束：未改 `package.json` version（2.2.0），未 git commit；测试前清 `ELECTRON_RUN_AS_NODE`。

## 1. 新增模块

| 文件 | 内容 |
|---|---|
| `src/js/main/mcp/errors.js` | `MCP_ERROR_CODES`（`MCP_TOOL_ERROR`/`MCP_TIMEOUT`/`MCP_CONNECTION_CLOSED`/`MCP_SERVER_UNAVAILABLE`/`MCP_INVALID_RESULT`/`MCP_REQUEST_FAILED`/`MCP_CREDENTIALS_UNAVAILABLE`/`MCP_TOOL_REGISTRATION_FAILED`/`ABORTED`）；`normalizeMcpErrorCode`（旧小写码 `mcp_timeout`/`mcp_tool_error`/`mcp_server_unavailable`/`timeout` 等映射到规范码，兼容旧 run 记录/notice）；`mcpError`；`classifyHttpStatus`（401/403→凭据不可用、408/504→超时、5xx→服务器不可用、其余→请求失败）；`classifyMcpError`（SDK `McpTimeoutError`/AbortError、JSON-RPC `-32001`/`-32000`/其它、`StreamableHTTPError` 的数字 HTTP status、消息正则；`stage:'connect'` 时把 SDK 的 “Connection closed” 归类为 `MCP_SERVER_UNAVAILABLE`，会话建立后的关闭才是 `MCP_CONNECTION_CLOSED`）；`sanitizeMcpMessage`（用 `providerSchema.redactSecrets` 脱敏已解析密钥原值/URL 编码/JSON 转义/表单编码，去控制字符，截断 500）。 |
| `src/js/main/mcp/credentials.js` | 主进程独占 `mcpCredentials`（顶层 store key，`safe:v1:` safeStorage 加密，复用 `store.protectApiKey/unprotectApiKey`）；`saveCredential(s)`/`clearCredential`/`listCredentialNames`/`hasCredential`/`resolveCredential`（仅主进程解密）；`validateCredentialsMap`（名 `[A-Za-z_][A-Za-z0-9_]{0,63}`，值 1–8192 无控制字符）；`collectCredentialRefs`/`missingRefs`（覆盖 command/cwd/url/args/env/headers）；`expandTemplateString`/`expandServerTemplates`（连接时解析 `${credential:NAME}`，缺失返回 `{ok:false, code:'MCP_CREDENTIALS_UNAVAILABLE', missing:[...]}`，不 spawn）；`configuredNameSet`。 |
| `src/js/main/mcp/transport.js` | transport 工厂：`validateMcpUrl`（仅 `http:`/`https:`、拒绝内嵌用户名密码/空白/控制字符/超 2048、拒绝 `file:`/`ftp:`/`javascript:`）；`createGuardedFetch`（手动重定向：同源最多 5 跳并保留请求头；**跨源重定向直接拒绝且不向目标转发任何请求头/凭据**；303 与 301/302+POST 转 GET）；`createMcpTransport`（stdio：SDK `getDefaultEnvironment()` 安全白名单 + 解析后的显式 env，绝不 `...process.env`；http：`StreamableHTTPClientTransport(new URL(url), { requestInit: { headers }, fetch: guardedFetch })`；缺凭据/无效 URL 返回结构化错误）。 |
| `test/fixtures/mcp-http-server.cjs` | 回环 Streamable HTTP MCP 夹具（SDK server 模块，127.0.0.1 随机端口，按 `mcp-session-id` 维护会话）：`echo`/`boom`(isError)/`slow`/`authEcho`，可要求 Authorization（401），记录收到的请求头供凭据解析/脱敏断言。 |

## 2. 修改的模块

| 文件 | 改动 |
|---|---|
| `src/js/main/mcp/schema.js` | v2 字段白名单：`transport`（`stdio`/`streamable-http`）+ `url`/`headers`/`env`/`timeoutMs`/`startupTimeoutMs`/`closeTimeoutMs`/`toolLoading`。校验：streamable-http 必须有合法 URL、stdio 仍需 command；`env`/`headers` **只接受含 `${credential:NAME}` 引用的值**（明文 → `invalid_env`/`invalid_headers`，不弹确认）；键名/控制字符/长度/条数上限；超时默认 60s/30s/5s、clamp 到 50ms–300s/60s；`toolLoading` 仅 `eager`；`serverName` 保存后不可变（AC-14，编辑显示名不改命名空间）；切换传输清空另一传输的 env/headers。读侧归一：旧 `args` 逗号串只读拆分；旧数据里的明文 env/headers 直接丢弃（不进入公开视图/子进程环境）；未知 transport 回落 stdio；超时 clamp。公开视图 `toPublicMcpServer`：不再返回 `env`/`headers`，改为 `envRefs`/`headerRefs`（`${credential:NAME}` 模板）+ `credentialRefs:[{name, hasValue}]`，外加 `url`/超时字段。 |
| `src/js/main/mcp/manager.js` | `listMcpServers`：缺失凭据的服务器状态显示 `waiting-credentials` + `missingCredentials`；带 `errorCode`；保存凭据后状态回到 `unverified`。`deleteMcpServer`：删除后清理仅被该服务器引用的凭据（共享凭据保留）。新增 `listMcpCredentials`/`saveMcpCredentials`/`clearMcpCredential`/`hasMcpCredential`/`describeServerCredentials`。 |
| `src/js/main/mcpClient.js` | 走 `mcp/transport` 工厂（stdio + Streamable HTTP）；每服务器启动超时 `startupTimeoutMs`、列表/调用 `timeoutMs`、关闭 `closeTimeoutMs`；凭据缺失 → `errors[]` 带 `MCP_CREDENTIALS_UNAVAILABLE`/`missing` 且不连接；错误统一 `MCP_*` 码 + 脱敏；`probeMcpServer` 支持远程 URL、返回 `{ok:false, code:'MCP_TIMEOUT'|...}`（缺凭据时 `missing`）；`session.clients[].secrets` 记录已解析密钥供桥接层脱敏。 |
| `src/js/main/agent/tools/mcpBridge.js` | 工具错误码改为规范 `MCP_*`（`MCP_TOOL_ERROR`/`MCP_TIMEOUT`/`MCP_SERVER_UNAVAILABLE`/`MCP_INVALID_RESULT`/`MCP_REQUEST_FAILED`）；超时结果保留 `status:'timeout'`；`MCP_TIMEOUT` 的 `error.code` 由 `timeout` 改为 `MCP_TIMEOUT`；工具结果文本经 `redactMcpSecrets`（只替换已解析密钥为 `[redacted]`，**不截断**，保留完整结果/换行，仍受 2MB 与模型 24k 截断约束）；错误消息经 `sanitizeMcpMessage`（脱敏 + 去控制字符 + 截断 500）；每服务器 `timeoutMs` 生效（`CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS` 作为测试覆盖保留优先级）；`createMcpBridge` 透传 `fetch/credentialResolver/closeTimeoutMs`。 |
| `src/js/main/agent/loop.js` | MCP 单服务器失败 notice 增加 `errorCode`（`MCP_*`）与 `missingCredentials`；notice 码保持 `mcp_server_unavailable`（兼容 v2.1.1 静态门禁与既有测试）。 |
| `src/js/main/ipc.js` | 确认框按传输展示：stdio 显示完整 command+args+cwd+env 变量名；streamable-http 显示 URL、请求头名与引用模板（只含 `${credential:NAME}`）、env 名，绝不显示密钥值；标题区分「确认 MCP 本地命令」/「确认 MCP 远程连接」。`save-mcp-server`：校验 → 校验 `credentials`（写操作）→ 原生确认 → 保存服务器 → 加密保存凭据 → 返回重算后的公开视图（`hasValue` 反映新凭据）。`probe-mcp-server`：`DRAFT_FIELDS` 扩到全部 v2 字段；草稿可带内存态 `credentials`（`credentialResolver` 仅本次探活生效，不落盘）；失败状态按错误码映射（`MCP_CREDENTIALS_UNAVAILABLE` → `waiting-credentials`）；`errorCode` 入 runtimeStatus。新增 `handleTrusted`：`list-mcp-credentials`（仅名字+`hasValue`）、`save-mcp-credentials`（只写，返回 names，不回显值）、`clear-mcp-credential`。`get-settings` 删除可能的 `mcpCredentials` 副本并继续走 `publicMcpServerList`；`save-settings` 丢弃 renderer 的 `mcpCredentials`（顶层 `mcpCredentials` 本就不在 settings 里）。 |
| `src/js/main/store.js` | 新增主进程独占顶层 key `mcpCredentials`（electron-store 默认值 + `SimpleStore` 默认值 + `initStore` 缺失/非法时补 `{}`）。 |
| `preload.js` | 暴露 `listMcpCredentials`/`saveMcpCredentials`/`clearMcpCredential`。 |
| `src/js/mcp.js` + `index.html` + `src/assets/css/sidebar-v21.css` | 表单新增：传输类型 select（stdio/Streamable HTTP，切换显示对应字段）、URL、请求头引用（每行 `Name: 模板`）、环境变量引用（每行 `KEY=模板`）、凭据值（每行 `名称=值`，只写、不回显、保存后清空）、超时（可折叠）；已引用凭据状态 chips（已配置/未配置）+「清除」。列表新增：传输标签、远程 URL/命令摘要、凭据引用状态、`等待凭据` 状态。`mcpResultText`/`mcpStatusText` 同步。 |
| 既有测试断言更新 | `mcp-v2.1.1.test.js`、`agent-v2.1.1-acceptance.test.js`、`agent-mcp-bridge.test.js`、`agent-v2-acceptance.test.js`、`test/electron/agent-loop.cjs` 的 MCP 错误码改为 `MCP_*`；`agent-v2.1.1-acceptance.test.js` 的 streamable-http 断言改为 `invalid_url`、草稿 env 改为引用 + 内存凭据、保存载荷去掉明文 env、断言 v2 恒存 `env`/`headers`；`test/electron/agent-only.cjs` 保存载荷去掉明文 env、断言 `env`/`headers` 为 `{}`。 |
| `test/electron/agent-only.cjs`（MCP 循环场景） | 该场景发送 5000 字符的 MCP 工具调用并期望历史保留；v2.3 M1 起主进程模型元数据为权威（种子 `context_length: 8192` 会让上下文裁剪折叠工具步骤）。场景内临时把 `only-p1` 的 `only-model` 元数据设为 32768（与请求提示一致），`finally` 恢复 providers/mcpServers。 |

## 3. 安全边界（逐条）

- **凭据只写不读**：`mcpCredentials` 仅主进程可读；`get-settings`/`list-mcp-servers`/`list-mcp-credentials`/确认框/探活结果/错误/notice/run 记录/工具结果都不含明文（已解析密钥值含 URL 编码形式替换为 `[redacted]`）；`save-mcp-server` 的 `credentials` 仅在原生确认后加密落盘；`save-settings` 无法写入 `mcpCredentials`/`mcpServers`。
- **env/headers 不存明文**：保存校验只接受 `${credential:NAME}` 引用；读侧旧明文 env/headers 被丢弃；stdio 子进程环境 = SDK `getDefaultEnvironment()` + 解析后的显式 env，不继承 `process.env`。
- **URL/网络边界**：仅 `http:`/`https:`、拒绝内嵌用户名密码；`createGuardedFetch` 拒绝跨源重定向（真实回环测试验证目标源收到 0 个请求、Authorization 不泄露）；同源重定向保留请求头并限制 5 跳。
- **审批不可绕过（不变）**：MCP 工具仍 `permission:'ask'`、`risk:'mcp'`、`full-auto` 不覆盖、`readonly` 拒绝；本地 stdio 与远程 URL 的保存/修改/启用/探活都需主进程原生确认（默认焦点取消）。
- **单服务器失败隔离**：连接/凭据缺失/超时/401 只影响该服务器并产生带 `serverName`/`errorCode` 的 notice；其余服务器工具继续可用。
- **超时/关闭**：`startupTimeoutMs`（默认 30s）/`timeoutMs`（默认 60s，上限 300s）/`closeTimeoutMs`（默认 5s）受预算约束；取消/关闭沿用 `closeWithTimeout`/`closeEntryWithTimeout` 兜底，探活挂起端点按预算返回 `MCP_TIMEOUT`。

## 4. 测试结果（清 `ELECTRON_RUN_AS_NODE`）

- `npm test -- --ci --runInBand`：**51 套件 / 696 项**全过（基线 46 套件 / 656 项；新增 5 个 `mcp-*.test.js` 共 40 项）
- `npm run test:electron`：passed 60
- `npm run test:agent`：main 48 + crash 1 + verify 3
- `npm run test:agent-only`：passed 27（含 MCP 设置页 CRUD/确认/探活与 MCP 循环同名工具隔离/审批场景）
- `npm run test:external`：passed 13

新增测试文件：
- `test/unit/mcp-v2-schema.test.js`：旧 args 只读兼容、v2 字段归一/超时 clamp、明文 env/headers 丢弃、URL 校验、stdio/http 校验、引用强制、传输切换清空、serverName 稳定、公开视图引用名+`hasValue` 无明文。
- `test/unit/mcp-credentials.test.js`：safeStorage 加密/解密、只写、校验、清理、模板解析（env/headers/args/url）、缺失凭据、`resolve` 覆盖、`missingRefs`、safeStorage 不可用时 fail-closed、引用名正则。
- `test/unit/mcp-errors.test.js`：规范码与旧码归一、超时/连接关闭/RPC 码/HTTP 状态分类、`mcpError`、脱敏与截断。
- `test/unit/mcp-http.test.js`：URL 校验、stdio 环境白名单（哨兵不泄漏）、缺凭据不连接、guardedFetch 同源/跨源/303、真实回环 Streamable HTTP 连接/列工具/调用/审批默认 ask、工具结果脱敏、`MCP_TOOL_ERROR`、工具超时 `MCP_TIMEOUT`、单服务器失败隔离、401→`MCP_CREDENTIALS_UNAVAILABLE`、真实跨源重定向拒绝、挂起端点探活超时。
- `test/unit/mcp-v2-ipc.test.js`：凭据 IPC 只写/列表/清除/`handleTrusted`、远程保存原生确认展示 URL+引用名且不含密钥、保存后加密落盘+公开视图 `hasValue`、明文拒绝不弹确认、远程启用确认展示 URL、`waiting-credentials` 状态与探活、草稿内存凭据不落盘、删除清理未引用凭据（共享保留）。

## 5. 遗留 / 未做

- **跨 run 连接复用/重连/工具刷新（架构 §4.4 P1）未做**：当前仍为 run 级会话（每 run 连接、finally 关闭）；`notifications/tools/list_changed` 刷新、懒连接、空闲回收、重连退避均未实现。按 Work 单口径记为遗留。
- **MCP 资源工具 / 服务器 instructions 注入 / 导入导出**：架构 §4.4/§3.5 后置项，未做。
- **旧式 SSE transport**：未支持（按架构仅 stdio + streamable-http）。
- **UI 表单**：凭据值用多行文本域（每行 `名称=值`）而非独立密码输入框（仍为只写、不回显、保存后清空）；已引用凭据的「更换」通过重新输入同名的 `名称=值` 行完成；「清除」按钮直接调用 `clear-mcp-credential`；表单内新输入的引用要保存后才会出现在列表的凭据状态 chips 中。
- **Electron E2E**：未新增远程 MCP 回环场景（PRD 建议项；本次以单元测试覆盖真实回环 HTTP，并更新了既有 `agent-only.cjs` 的 v2 断言）。
- `docs/test-change-log-v2.3.md` 仍未创建（M1/M2 变更登记在各自 notes 文档）。
