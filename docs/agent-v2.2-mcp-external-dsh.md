# chat-in-one v2.2 MCP 与外部连接优化方案：参考 DSH 的对比与建议

- 日期：2026-12-16 · 作者：架构师 · 性质：方案文档（只写文档，不改 `src/`，不提交）
- 依据：用户要求「还有 mcp 以及外部连接」（承接「接入模型的方式也可以参考 dsh」）；DSH 官方文档（`https://deepseek-harness.github.io/deepseek-harness/llms.txt` 及 `guide/mcp-memory.md`、`guide/computer-use-mcp.md`、`guide/plugin-market.md`）；本机只读核实的 DSH 安装包 `C:\Users\Lenovo\AppData\Local\Programs\DeepSeek Harness\resources\app.asar` 内源码/README（下文以 `app.asar:dsh/node_modules/@deepseek-ai/...` 标注）；chat-in-one 当前代码（v2 Phase B 后工作区，含 MCP bridge、MCP client、安全评审记录、Phase A 设计）。
- 约束：chat-in-one 为 Electron + Vanilla JS（无框架、无打包器，主进程 CommonJS，渲染层 classic `<script>`），不引入重型依赖；不照搬 DSH 的 Cordis/TypeScript 框架与代码，只借鉴其设计与边界。chat-in-one 已有 `@modelcontextprotocol/sdk`（^1.30.0，含 stdio/streamableHttp/sse 客户端 transport），无需新增 SDK 即可支持远程 MCP。

---

## 0. 结论摘要

1. **DSH 的 MCP 不是「一个 stdio 调用封装」，而是一套受管连接运行时**：`dsh-mcp-client`（单服务器桥：stdio / Streamable HTTP、命名、原子世代同步、重连、凭据模板、OAuth、错误码、结果规范化）+ `dsh-mcp-manager`（全局服务器管理：配置/插件/行注册、状态、restart、probe、OAuth 授权）+ `dsh-mcp-resources`（资源读取工具）+ `dsh-mcp-account`/`dsh-client-ui-connectors`（连接器与账号 UI、自定义服务器表单、从 Codex/Claude Code 导入、官方连接器 bundle）。
2. **chat-in-one 的 MCP 现状是「能跑的最小内核，但用户实际上无法配置与选择」**：
   - 已有且做得对：`mcp__<server>__<tool>` 命名空间、默认 `ask`、`risk:'mcp'`、`source:'mcp'`、审批完整性校验（server/tool）、run 内会话复用、60s 超时（上限 300s）、取消传播、2MB 文本上限、`isError` 处理、第三方描述标记不可信、按对话 `chat.mcpServerIds`、导入时剥离 `mcpServerIds`、`save-settings` 不覆盖主进程 `mcpServers`、全自动不绕过 MCP 审批、只读档拒绝 MCP。
   - 关键缺口：**没有主进程 MCP 服务器 CRUD IPC，也没有可编辑的设置 UI**（设置页只读，用户无法添加/编辑/删除/启停/测试服务器）；**没有按对话选择 MCP 服务器的 UI**（`chat.mcpServerIds` 无入口设置，新对话默认空，MCP 工具对普通用户几乎不可达）；只有 stdio（无 Streamable HTTP/远程、无 headers/env/cwd/独立超时配置）；每次 run 现连现关（无状态/探活/重连/工具列表刷新）；**同一原始工具名在不同服务器之间会被 `mcpClient` 全局去重丢弃**（与命名空间设计矛盾）；无凭据管理（env/headers 无安全存储与脱敏）；无 OAuth；无服务器指令/资源工具/按需加载；错误仅 `mcp_tool_error`/`timeout` 粗分类；无官方连接器/插件体系。
3. **优先级建议**：
   - **v2.1（3.5–5.5 人日，低风险，立刻可用）**：主进程 MCP 服务器 CRUD + 探活 IPC（渲染层字段白名单 + 原生确认框确认本地命令）+ 设置页可编辑/启停/测试；按对话 MCP 选择器 UI（写入 `chat.mcpServerIds`）；修复跨服务器同名工具被丢弃；移除/禁用无用的 `mcpToolPolicy`；保持现有审批/超时/取消/上限不变。
   - **v2.2 核心（7.5–12 人日）**：服务器 schema v2（`serverName`、`transport:'stdio'|'streamable-http'`、`args[]`、`cwd`、`env`、`url`、`headers`、独立超时/重连/启停）；接入已安装 SDK 的 `StreamableHTTPClientTransport`；凭据走主进程加密存储 + 引用/脱敏（渲染层永不读回明文）；探活与连接状态；结构化 MCP 错误码与 notice/run 记录；连接关闭超时与生命周期加固。
   - **v2.2 P1（3.5–7 人日）**：跨 run 连接管理（懒连接、空闲回收、重连退避、工具列表变更刷新、原子世代切换）；服务器指令（标注不可信 + 大小上限）；从 Codex/Claude Code 导入（仅名称/URL/命令，不带密钥）；MCP 资源工具（可选）。
   - **后置/单独评估**：远程 MCP 的 OAuth 2.1 + PKCE 授权（4–8 人日，需安全评审）；官方外部连接器（飞书/企业微信/钉钉/Notion/Linear 等）与连接器市场（依赖插件体系，不建议在 v2.2 做）；`web_search` 提供方抽象；`toolLoading: on-demand`；MCP 提示词模板/资源订阅/task-based 工具。
4. **安全边界必须保持并强化**：渲染层不能自报要执行的 stdio 命令/参数/URL 并静默生效——MCP 服务器配置由主进程独占，新增/修改/启用本地命令必须经主进程原生确认框展示完整命令/参数/URL；凭据只写不读（渲染层只拿掩码/引用，`get-settings` 不返回明文）；`save-settings` 继续忽略 `mcpServers`；MCP 工具默认 `ask`，`full-auto` 不适用，`readonly` 拒绝，审批不可绕过；stdio 子进程环境默认仅继承 SDK 安全白名单 + 显式配置，不泄漏宿主密钥；错误/日志/工具结果对解析后的凭据脱敏；保持输出上限、超时、取消与 2MB 上限。

---

## 1. DSH 的 MCP 与外部连接关键设计（核实结果）

> 出处说明：官方指南给 URL；实现细节来自本机 `app.asar` 内只读核实的 README/源码（路径可复核）。DSH 包版本随桌面端发布。

### 1.1 MCP 总体分层

| 包（`app.asar:dsh/node_modules/@deepseek-ai/...`） | 职责 |
|---|---|
| `dsh-mcp-client` | 单个 MCP 服务器桥：配置 schema（stdio / streamable-http / OAuth）、连接监督器、重连、工具发现/命名/注册/执行、凭据模板展开与脱敏、服务器指令、按需加载、资源提供方注册、OAuth 显式授权；导出 `McpClientHost` 给管理器 |
| `dsh-mcp-manager` | 全局 MCP 服务器管理器：合并配置条目 `config.servers`、插件 `register()`、服务器行 `@deepseek-ai/dsh-mcp-manager/server`；`list/restart/probe/watch/startAuthorization/cancelAuthorization/signOut`；状态事件 `mcp-manager/status`；通过 `McpClientHost` 挂载/卸载/探测实例 |
| `dsh-mcp-resources` | 共享资源工具 `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`；按需读取、显式 `server` 参数、二进制转说明文本、分页游标 |
| `dsh-mcp-account` + `dsh-client-ui-connector-account` | 把 OAuth 服务器在插件页/连接器页显示为账号区块（连接/取消/重新授权/退出登录/重试），操作全部经 Host 的 MCP 管理器执行 |
| `dsh-client-ui-connectors` | 插件页「连接器」标签：官方连接器列表（安装/启停/详情/账号）、自定义 MCP 服务器列表（添加/编辑/开关/删除/测试）、从 Codex 与 Claude Code 导入、OAuth 账号状态 |
| `dsh-cua-mcp` | DSH 自身也可作为 MCP **stdio 服务器**对外（`cua-mcp` profile，给 Codex/Claude Code 等客户端提供 `cua_get_api_reference`/`cua_run_code`/`cua_reset`） |
| 其他外部连接 | `dsh-web`（搜索/抓取提供方抽象）+ `dsh-tool-web`（`web_search`/`web_fetch`）+ `dsh-web-search-deepseek` / `dsh-web-deepseek-api` / `dsh-web-fetch-http`；`dsh-client-ui-sidebar-browser`（右侧浏览器 tab） |

### 1.2 传输（transport）

出处：`app.asar:dsh/node_modules/@deepseek-ai/dsh-mcp-client/README.zh.md`、`lib/types/config.js`、`guide/mcp-memory.md`、`guide/computer-use-mcp.md`。

- **仅两种 MCP 传输**：`stdio`（本地命令）与 `streamable-http`（远程 URL）。DSH 的 `dsh-mcp-client` 不提供旧式 SSE / WebSocket 传输；连接器导入也明确拒绝 Claude Code 的 `sse`/`ws` 类型。
- **协议版本**：使用官方 MCP SDK，优先选择可用的 `2026-07-28` 协议并回退到支持的旧版本。
- **stdio 协商**：启动实际服务进程前会先启动临时探测进程进行协商（README 明确），避免坏配置拖住正式实例。
- **Streamable HTTP**：`url` + 可选 `headers`；OAuth 条目只使用已提交授权，连接/探测不隐式打开浏览器或注册客户端。

### 1.3 服务器配置字段

出处：`dsh-mcp-client/README.zh.md`、`lib/types/config.js`；`dsh-mcp-manager/README.zh.md`。

`dsh-mcp-client`（单服务器）核心字段：

| 字段 | 默认 | 说明 |
|---|---|---|
| `transport` | 必填 | `stdio` 或 `streamable-http` |
| `serverName` | 必填 | 工具 namespace；`[A-Za-z0-9_-]{1,32}`；同一注册作用域内唯一 |
| `command` / `args` / `env` / `cwd` | — | stdio：可执行文件、参数数组、合并到清洗后环境的额外环境变量、工作目录 |
| `url` / `headers` | — | streamable-http：端点与额外请求头 |
| `toolCallTimeoutMs` | `60,000` | 每次 `tools/call` 或资源请求超时 |
| `startupTimeoutMs` | 未设置（管理器默认 `30,000`） | 模板解析、协商、连接与初次工具同步的可选预算 |
| `closeTimeoutMs` | `5,000` | 传输关闭与待处理本地工作完全结算的预算 |
| `expandTemplates` | `false` | 运行时解析 `${credential:REF}` 并在诊断中替换已解析值 |
| `maxInstructionBytes` | `32,768` | 服务器指令（含归属信息）UTF-8 字节上限，超出连接失败 |
| `failOnStartupError` | `false` | 初次连接/工具同步失败是否拒绝激活（宿主仍可启动） |
| `reconnect` | `{enabled:true, initialDelayMs:500, maxDelayMs:30000, maxAttempts:10}` | 断线重连：延迟指数翻倍、上限 30s；连续失败达 `maxAttempts` 后注销工具并停止；稳定连接超过 `maxDelayMs` 重置预算 |
| `toolLoading` | `eager` | `on-demand`：工具不进入请求工具列表，系统提示词只列目录（原始名 + 描述首行），模型用 `mcp__<serverName>__load_tools` 按需加载 |
| `catalogDescriptionMaxLength` | `160` | 按需目录中每个工具摘要最大字符数 |
| `oauth` | — | 仅 streamable-http：`credentialKey`（稳定 `mcp-client/<id>`）、`clientId`、`scope`、`requestTimeoutMs`（10,000）、`authorizationTimeoutMs`（600,000）等 |

`dsh-mcp-manager` 的 `servers.<name>` 条目额外有 `enabled`（默认 `true`；`false` 卸载实例但保留条目），并合并客户端默认值；管理器默认 `startupTimeoutMs` 为 30,000。服务器行（`@deepseek-ai/dsh-mcp-manager/server`）用 `serverName` + 与条目相同的字段（不接受 `enabled`，用 Loader 的 `disabled` 开关）。

### 1.4 工具命名、发现与原子同步

出处：`dsh-mcp-client/README.zh.md`「工具命名与共存」「启动、工具更新与重连」「理解实现」。

- **公开名称**：`mcp__<serverName>__<rawName>`（与 Claude Code/Codex 相同的命名形态），是 `(serverName, rawName)` 的纯函数；有损规范化追加 **12 位十六进制 SHA-256** 后缀，保证不同身份不会折叠。`serverName` 是本地配置，**绝不使用远端 `serverInfo.name`**（远端名称不可信、部署间不唯一、升级可能变化）。`tools/call` 始终发送原始工具名，公开名绝不发给服务器、也不被解析回原始名。名称稳定使会话历史与权限规则在重启/重载后继续有效。
- **共存与冲突**：两个服务器可各自提供 `search`，分别以 `mcp__github__search` 与 `mcp__web__search` 共存；同一作用域内重复 `serverName` 加载时失败；同一服务器工具列表内重复工具名 → 整份列表作为无效拒绝，保留上一代工具；工具更新与已有名称冲突 → **整个更新代回滚**，绝不产生部分工具集。
- **原子世代交换**：初始、通知驱动、重连触发的同步都串行进入同一队列；`listTools` 失败保留上一代注册；注册冲突回滚本次尝试并关闭连接、按重连策略处理。
- **发现时机**：在首个模型回合前完成初始连接与工具发现；工具列表变化通知（旧协议通知或现代协议订阅）会触发重新同步；SDK 负责分页与页数上限。
- **按需加载**：`toolLoading: on-demand` 时系统提示词给出工具目录，模型调用 `mcp__<serverName>__load_tools` 加载；已加载工具只属于当前 agent，子 agent/fork/恢复会话初始为空；每次重同步会重新注册仍提供的已加载工具；服务器自带的 `load_tools` 不进入目录并告警。
- **服务器指令**：每个成功连接返回的非空白 instructions 以带服务器归属的段落加入已记录系统提示词（字面文本，花括号保持字面）；指令变化/撤回追加系统通知（`The earlier instructions supplied by MCP server "<name>" no longer apply.`）；受 `maxInstructionBytes` 限制；MCP 提示词模板不支持。

### 1.5 工具调用、结果与输出上限

出处：`dsh-mcp-client/README.zh.md`「调用工具与读取结果」「工具执行内部细节」「已知限制」；`dsh-mcp-resources/README.zh.md`。

- 调用带原始名、完整定义、JSON 参数、取消信号、每次调用超时；SDK 负责协议校验与现代协议请求头；桥接器用 Ajv 校验结构化输出是否符合声明的输出 schema。
- 成功规范值 `{ content: JsonValue[], structuredContent? }`；结果按块顺序以文本呈现；资源链接以名称与 URI 文本保留。
- **错误码**（`McpToolError`/`McpLocalError`）：`MCP_TOOL_ERROR`（`isError:true`）、`MCP_CONNECTION_CLOSED`、`MCP_TIMEOUT`、`MCP_SERVER_UNAVAILABLE`（未执行或会话过期被拒）、`MCP_INVALID_RESULT`（违反 MCP 结果 schema/输出 schema）、`MCP_UNSUPPORTED_TASK_EXECUTION`、`MCP_REQUEST_FAILED`（携带 JSON-RPC/SDK code）、`MCP_CREDENTIALS_UNAVAILABLE`、`MCP_CREDENTIAL_NOT_FOUND`、`MCP_INSTRUCTIONS_TOO_LARGE`、`MCP_TOOL_REGISTRATION_FAILED`；调用方取消表现为工具注册表的 `ABORTED`。
- **结果内容**：文本块保留；图片块仅在当前模型接受图片且附件启用时持久化为附件引用（原始 base64 不进会话事件）；不支持图片/音频/嵌入资源/资源链接/未知块 → 有界诊断文本；`isError` 在图片持久化前拒绝调用。
- **上限**：指令 32KB；工具摘要 160 字符；启动/关闭/调用各有预算；`toolResultMaxChars`/上下文预算由工具管线与压缩处理；`dsh-mcp-resources` 不设额外文本大小限制但二进制以说明替代。
- **任务扩展**：要求 task-based execution 的工具被拒绝（未实现）。

### 1.6 连接生命周期、重连与关闭

出处：`dsh-mcp-client/README.zh.md`「启动、工具更新与重连」「理解实现」；`dsh-mcp-manager/README.zh.md`。

- **监督器**：管理客户端世代；同步串行；`dispose` 取消待执行重连、关闭协商中/已绑定传输、等待进行中尝试与排队同步完全停稳，再注销当前世代；同一 Fiber 重载后句柄保持。
- **断线处理**：stdio 子进程崩溃/连接断开/HTTP 会话过期（404 或响应体提示会话/未初始化 400）触发重连；中断期间最后已知工具仍列出，调用失败；服务器拒绝的调用未执行并在新连接上重发一次；重连开始时仍在等待应答的调用以 `MCP_CONNECTION_CLOSED` 失败且不重发；连续失败达上限后工具注销、停止重连直到重载/重启，`restart` 重置预算；`reconnect.enabled:false` 可禁用。
- **配置变更**：编辑条目原地重载连接，未变名称保持；管理器串行对账队列：新启用条目挂载、移除条目卸载、`enabled:false` 卸载但保留、其余字段变化只重建该实例（有短暂工具空窗）；清理未完成会阻止替换直到宿主重启。
- **启动与就绪**：`startupTimeoutMs` 覆盖模板解析/协商/连接/初始发现；管理器 `whenSettled(signal)` 等待首次连接尝试完成；`failOnStartupError:false` 时单台失败不拖垮宿主。
- **探活**：`probe(config, options)` 一次性连接、读取身份、列工具、关闭，不注册工具、不预留 namespace；管理器 `probe(name)` 不触碰活动实例，已停用条目也可探测；OAuth 条目探测可能刷新并持久化过期授权；结果单独报告关闭/清理是否确认（`closeConfirmed`）。

### 1.7 凭据、环境清洗与 OAuth

出处：`dsh-mcp-client/README.zh.md`「运行时模板与凭据」「OAuth」「环境清洗」；`dsh-mcp-manager/README.zh.md`「OAuth 授权」；`dsh-client-ui-connectors/README.zh.md`。

- **环境清洗（stdio）**：子进程环境基于 `scrubbedParentEnv()` —— 删除名称匹配 `/KEY|PASSWORD|SECRET|TOKEN/i` 的环境变量与所有 `DSH_*`，再合并配置的 `env`（显式覆盖得以保留）；不把密钥泄漏给无关子进程。
- **凭据模板**：`expandTemplates: true` 时 `command/args/env/cwd/url/headers` 支持 `${credential:REF}`；原始配置保留模板字符串，值保存在凭据服务（`dsh-credentials-local` 等）；缺失值进入 `waiting-credentials`（不消耗重连次数），凭据更新后自动重试；解析值变化才重建连接；诊断、工具调用失败与 `isError` 结果文本将解析过的值（含轮换前值与 URL 编码形式）替换为 `[redacted]`，成功工具结果保留原文。
- **OAuth（仅 Streamable HTTP）**：
  - `oauth.credentialKey` 稳定标识授权记录（`mcp-client/<id>`），**不能与 `Authorization` 请求头同时配置**；
  - 连接与探测只使用已提交授权，不隐式开浏览器/注册客户端；缺失/过期/绑定失效/被拒/缺 scope → `waiting-authorization`，原因为 `missing`/`expired`/`binding`/`rejected`/`scope`；
  - 显式授权经管理器 + Authorization/WebServer 服务：浏览器打开授权页，临时回调监听器只处理与 redirect URI authority+path 相同的请求，回调页不回显参数；要求 HTTPS（回环 HTTP 除外）并拒绝重定向；PKCE；动态客户端注册（未指定 `clientId` 时）；修改解析后的 `url`/`clientId`/`scope` 使旧授权以 `binding` 失效；
  - 刷新经凭据提供方串行执行，保留授权身份与注册时的 token 端点认证方式；诊断/失败/`isError` 对 access token 脱敏；`signOut` 排空授权/探测/连接后删除本地授权（保留兼容的客户端注册），不做远程令牌撤销；
  - 浏览器必须能直接访问 Host Web 服务器回调地址（代理/publicUrl 场景有限制）。

### 1.8 管理器、状态与 UI 配置

出处：`dsh-mcp-manager/README.zh.md`；`dsh-client-ui-connectors/README.zh.md`；`dsh-mcp-account/README.zh.md`。

- **配置来源**：管理器 `config.servers`（Settings 可编辑，以管理器条目 id 为命名空间）、插件 `ctx.mcpManager.register(name, entry)`（随插件生命周期存在/卸载）、服务器行 `@deepseek-ai/dsh-mcp-manager/server`（其他配置层可单独增删改/禁用，一行一台服务器，坏行只影响自己）。同名冲突在写入处/注册处拒绝；`serverName` 在作用域内唯一。
- **状态与事件**：`ctx.mcpManager.list()` 返回每台服务器的 `name/configured/实时 status`（含 `connecting`、`waiting-credentials`、`waiting-authorization`、错误、关闭/清理失败等）；`mcp-manager/status` 推送变化；`watch` 给浏览器 Remote 推完整列表；`restart(name)` 重置重连预算；`probe(name)`；`list()` 中无 `connecting && attempt:0` 时 `whenSettled` 完成。
- **Remote 边界**：浏览器经 `ctx.remote.mcpManager` 只能 `watch/restart/probe`；授权/取消/退出经 `dsh-mcp-account` 在 Host 上执行，**浏览器从不指定要授权的服务器**；配置写入仍走 Settings Remote，管理器不提供写方法；只有实验性「连接器」标签（仅限所有者的 Remote）写服务器行。
- **连接器标签（`dsh-client-ui-connectors`，默认关闭的实验性 bundle）**：
  - 列出官方连接器（bundle 安装/启用/关闭/详情/账号连接；资产包含飞书、企业微信、钉钉、Notion、Linear、腾讯文档、腾讯会议等品牌图标与预览），profile 未安装的可预览与安装；
  - 自定义 MCP 服务器区块：列出每个服务器行（名称、URL 或命令、开关、OAuth 账号状态、失败原因）；**添加/编辑/测试/删除**；表单支持远程（URL、无认证/Bearer/OAuth（可选 Client ID/Scope）、额外请求头）与本地（命令、每行一个参数、环境变量、可选 cwd）；
  - **本地命令安全确认**：本地命令以用户权限在本机运行、不经沙箱，因此保存/启用/导入选中本地命令前，UI 必须先请用户确认（列出命令）；
  - 凭据不落配置：Bearer 令牌与标为密钥的 header/env 保存在凭据服务，配置行写 `${credential:MCP_<名称>_<字段>}` 引用；编辑/删除时清理不再引用的密钥；保存/删除/开关由 Host 作为一次操作执行，遇到第一个拒绝即停止；
  - 导入 MCP 服务器：从 Codex（`CODEX_HOME` 或 `~/.codex/config.toml`）与 Claude Code（`CLAUDE_CONFIG_DIR` 或 `~/.claude.json`）读取服务器列表；只导入名称+URL 或名称+命令/参数/工作目录，**不导入 headers/令牌/OAuth/env**；本地作用域命令按项目目录；导入本地命令前需确认；不读取 `.mcp.json`/`.codex/config.toml` 等；
  - 账号区块（`dsh-mcp-account`）：按管理器状态显示检查中/连接中/已连接/未连接（原因）/不可用（可重试），按钮含连接/取消/重新授权/退出登录/重试；OAuth 授权需在运行 DSH 的这台电脑的浏览器中完成。
- **资源工具**（`dsh-mcp-resources`）：挂载即提供 `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource` 三个共享工具；必须显式传 `server`；未配置任何 MCP 服务器时不出现工具/提示词；资源文本进历史，二进制用说明替代；分页遵循 SDK 游标；不支持订阅/更新通知。

### 1.9 外部连接（非 MCP）：Web、浏览器、反向 MCP

出处：`app.asar:dsh/node_modules/@deepseek-ai/dsh-web/README.zh.md`、`dsh-tool-web/README.zh.md`、`dsh-web-fetch-http/README.zh.md`、`dsh-web-search-deepseek/README.zh.md`、`dsh-client-ui-sidebar-browser/README.zh.md`、`dsh-cua-mcp/README.zh.md`。

- **Web 服务（`ctx.web`）**：把「搜索/抓取」做成可互换后端，调用方不依赖厂商；统一取消、错误与结果上限；无可用提供方时结构化 `WebError`。搜索/抓取提供方分别注册、按配置或唯一可用自动选择。
- **`dsh-tool-web`**：模型工具 `web_search`（可配置结果数/查询数/摘要长度，如 10/10/800 字符）与 `web_fetch`（30s 超时、200,000 字符上限）；结果把提供方控制的文本标记为**外部不可信数据**；抓取 HTML 排除活动/隐藏内容；提供方缺失时工具仍可见并返回可行动的结构化错误；超时与大小上限是部署设置而非模型参数。
- **`dsh-web-fetch-http`**：匿名 HTTP(S) 抓取，不发送凭据；仅同源重定向（默认最多 5 跳）；`maxResponseBytes` 5,000,000、`maxBodyChars` 100,000、`timeoutMs` 30,000、显式 `User-Agent`；非 2xx 作为结果返回；拒绝二进制/不支持内容类型。**注意：它明确不限制目标地址（可访问 loopback 与内网主机）**——与 chat-in-one `fetch_url` 的 SSRF IP 钉住策略不同，不应照搬其「不限制」。
- **`dsh-web-search-deepseek`**：DeepSeek 原生搜索（Anthropic 兼容 Messages API，一次搜索消耗一个模型轮次的延迟与 token），凭据按请求从凭据服务/环境解析；无可用凭据时对请求撤下 `web_search`，仍到达的调用以结构化错误失败。`dsh-web-deepseek-api` 提供无需模型轮次的 Search/Fetch API（作为另一搜索/抓取后端）。
- **右侧浏览器 tab**：`dsh-client-ui-sidebar-browser` 在独立侧栏浏览 HTTP(S) 页面（含 loopback）；Web 用 iframe + 历史，Desktop 用 Electron `<webview>`；不向被访问内容注入 Electron/Node 能力；默认禁用（Web）/启用（Desktop）。
- **DSH 作为 MCP 服务器**：`dsh-cua-mcp` 以 `cua-mcp` profile 通过 stdio 对外提供电脑操作工具，`DSH_CUA_CONSENT=elicit|allow` 控制应用访问授权；说明 DSH 同时是 MCP 客户端与 MCP 服务器。

### 1.10 插件与连接器扩展

出处：`guide/plugin-market.md`；`dsh-client-ui-connectors/README.zh.md`；`dsh-mcp-manager/README.zh.md`。

- 官方连接器是独立 bundle，通过插件管理器安装/启停，内部向 MCP 管理器注册服务器与 OAuth 账号；「连接器」标签只负责展示与调用，本身不增加模型上下文。
- 第三方插件通过插件索引（JSON 清单，npm 或 Git 版本来源）安装；索引是第三方内容，DSH 校验格式但不验证声明；安装前确认来源。
- 插件可注册 MCP 服务器（`ctx.mcpManager.register`），生命周期随插件；Settings 不编辑注册条目；与配置行共用 `serverName` 命名空间。

---

## 2. chat-in-one 现状与差距

### 2.1 现状清单（证据）

| 主题 | chat-in-one 现状 | 位置 |
|---|---|---|
| MCP 配置存储 | `settings.mcpServers` 数组，默认 `[]`（PB-A4 移除了默认 npx 服务器）；条目 `{id,name,command,args}`，`args` 是逗号分隔字符串；主进程 `save-settings` 无条件保留旧 `mcpServers`，渲染层无法通过保存设置修改；**无独立 CRUD/启停/测试 IPC** | `store.js:189,237`、`ipc.js:219-268`、`mcp.js:9-59` |
| 设置 UI | 设置页 MCP 页签只读展示名称/command/args，带「只读」徽标；无添加/编辑/删除/开关/测试按钮；`mcp.js` 无编辑逻辑；旧全局工具盒 `state.enabledMcpServerIds` 已不再用于 Agent 请求 | `index.html:493-499,562-570`、`mcp.js:16-59`、`agent.js:437-450` |
| 按对话选择 | 请求可带 `chat.mcpServerIds`（`Agent.buildRequestFields` 读取），`loop.js` 过滤为已配置服务器子集，未知 id 发 `mcp_server_unknown` notice；**但渲染层没有任何 UI 设置 `chat.mcpServerIds`**；导入 `sanitizeImportedChat` 会删除该字段；旧 `enabledMcpServerIds` 不生效 → 普通用户无法启用 MCP | `agent.js:437-450`、`loop.js:500-533`、`export.js:55-67` |
| Transport | 仅 `StdioClientTransport`；`args` 逗号拆分；无 `env`/`cwd`/stderr 配置；无 Streamable HTTP / SSE；SDK 默认仅继承安全环境变量白名单（`getDefaultEnvironment()`）；安装的 `@modelcontextprotocol/sdk` ^1.30.0 已含 `StreamableHTTPClientTransport`/`SSEClientTransport` 可用 | `mcpClient.js:3-4,41-49`、`package.json` |
| 连接生命周期 | 每次 Agent run 调 `createMcpBridge` → `getMcpTools` 顺序连接所有选中服务器、`listTools`、跑完 run 在 `finally` 调 `closeMcpSession` 关闭；无跨 run 复用、无空闲回收、无重连、无工具列表变更刷新、无启动/关闭超时、无探活；连接失败只 console.error 并在 loop 发 `mcp_unavailable` notice 跳过全部 MCP 工具 | `mcpClient.js:28-74`、`mcpBridge.js:212-224`、`loop.js:522-532,1252-1256` |
| 工具命名与发现 | `mcp__<sanitized server name>__<sanitized tool>` ≤64 字符，超长用完整 `server\0tool` 的 SHA-1 前 8 位后缀，冲突再追加哈希；`serverName` 取 `server.name || serverId`；描述追加「第三方 MCP 描述，非受信内容」标记；**但 `getMcpTools` 用全局 `toolNameToServerMap` 按原始工具名去重，第二个服务器提供同名工具会被直接跳过**（与命名空间设计矛盾） | `mcpBridge.js:24-47,122-208`、`mcpClient.js:52-59` |
| 工具调用 | `buildMcpToolDefinitions`：`permission:'ask'`、`risk:'mcp'`、`source:'mcp'`、`mutating:true`、`mcp:{serverId,serverName,originalName,callName}`；`prepare` 返回目标 `{serverId,serverName,server,tool}` 与 `displayArgs`；`execute` 按 `session.clients` 找 serverId 调 `client.callTool({name: originalName, arguments}, undefined, {signal, timeout})`；手动 Promise 竞速超时/取消 | `mcpBridge.js:145-208` |
| 超时/取消/上限 | 默认 60s、上限 300s（`CHAT_IN_ONE_MCP_TOOL_TIMEOUT_MS` 可测试覆盖）；取消信号透传 `callTool` 并竞速；`isError` → `mcp_tool_error`；超时 → `status:'timeout'`；其他异常 → `mcp_tool_error`；结果文本 2MB 上限后截断；图片/音频 → 占位文本；resource/resource_link → `[资源: uri/name]`；structuredContent 仅在无文本时 JSON 化；随后 loop 按 `toolResultMaxChars`（默认 24k）截断进模型上下文 | `mcpBridge.js:8-22,57-120,182-203`、`loop.js` |
| 审批与权限 | MCP 工具一律 `ask`（allow_once/deny）；`validateApprovalCompleteness` 对 `risk==='mcp'` 要求 `target.server`/`target.tool`；`readonly` 档白名单不含 MCP → 直接 `permission_mode_denied`；`full-auto` 只自动放行 builtin 的 write/edit/run_command，**MCP 仍走审批**；无会话级/永久 MCP 授权；`mcpToolPolicy` 字段遗留但无读取 | `permissions.js:28-77`、`loop.js:223-257`、`agent-decisions-v1.md`、Phase B notes |
| 安全边界 | 渲染层不能改 `mcpServers`（save-settings 回填旧值）；导入剥离 `mcpServerIds`；工具描述/结果标记不可信；run 记录/审批展示 server/tool；`get-settings` 会返回 `mcpServers` 原样（当前仅 command/args，无密钥字段；未来若加 env/headers/token 将直接暴露给渲染层） | `ipc.js:203-268`、`export.js:55-67`、`loop.js:500-533` |
| 错误可诊断性 | 仅 `mcp_unavailable`（整批失败一条 notice）、`mcp_server_unknown`、`mcp_tool_error`、`timeout`、`permission_denied`；无稳定 MCP 错误码、无服务器状态/探活结果、无重连/连接关闭原因、无请求 ID；`console.error` 打印连接错误 | `mcpClient.js:60-66`、`loop.js:527-532`、`mcpBridge.js:186-202` |
| 外部连接 | 仅有内置 `fetch_url`（主进程 SSRF IP 钉住、拒绝私网/回环/重定向逐跳校验、2MB 响应上限、HTML 转文本、自动只读）与 MCP stdio；无 `web_search`、无侧栏浏览器、无外部服务连接器/OAuth、无插件体系 | `tools/web.js`、`src/js/main/agent/loop.js`、`package.json` |

### 2.2 能力对照与可借鉴性

| 维度 | DSH | chat-in-one 现状 | 判断 |
|---|---|---|---|
| Transport | stdio + Streamable HTTP；SDK 协议协商；临时探测进程 | 仅 stdio；无远程/headers/env/cwd | **高优先补齐**（SDK 已带 HTTP transport） |
| 服务器配置/管理 | 管理器 + Settings/行/插件注册；启停、状态、restart、probe、热重建 | 无 CRUD IPC、无 UI、无启停/测试；设置页只读 | **v2.1 必补** |
| 按对话选择 | 连接器/管理器中启停；按 agent 作用域可见 | `chat.mcpServerIds` 有字段无 UI | **v2.1 必补** |
| 工具命名 | `mcp__serverName__rawName`，稳定纯函数 + 12 hex hash；`serverName` 本地唯一；跨服务器同名共存 | 基本命名已有，但 `serverName` 取显示名/可被 sanitize，且 `mcpClient` 按原始工具名全局去重会丢工具 | **v2.1 修复 + v2.2 规范 serverName** |
| 发现/同步 | 初始+通知+重连串行；原子世代交换；失败保留旧代；冲突回滚 | 每次 run 现连现查；失败整批跳过；无通知/无世代 | **v2.2 借鉴**（至少失败不拖垮其他服务器、原子注册） |
| 调用/结果 | 原始名、JSON 参数、Ajv 输出 schema 校验、`isError`、规范化内容、图片持久化、错误码 | 原始名、超时/取消、文本拼接、占位、2MB 上限、粗错误码 | **已有主体；v2.2 补错误码/输出 schema/内容块顺序** |
| 超时/上限 | 每调用/启动/关闭预算、重连预算、指令 32KB、目录摘要 160 字符、结果/压缩上限 | 调用 60s/300s、2MB 文本、24k 进上下文；无启动/关闭预算/指令上限 | **可借鉴补齐** |
| 生命周期/重连 | 监督器、世代、重连退避（500ms→30s×10）、中断期工具保留、restart | run 级会话，结束即关；无重连/状态 | **v2.2 P1 评估**（桌面客户端是否需要常驻连接需权衡） |
| 凭据/环境 | `${credential:REF}` 模板、只存引用、按请求解析、脱敏 `[redacted]`、stdio 清洗 KEY/PASSWORD/SECRET/TOKEN/DSH_* | SDK 默认安全环境白名单；无 env/headers 配置；无凭据存储；无脱敏 | **v2.2 必补**（env/headers 加密 + 只写 + 脱敏） |
| OAuth | Streamable HTTP + PKCE + 动态注册 + 回调 + 刷新 + 绑定校验 + 账号 UI | 无 | **后置/单独评估**（4–8 人日 + 安全评审） |
| 资源/指令/按需加载 | 三个共享资源工具；instructions 段落+32KB；on-demand 加载 | 无 | **P1/P2 可选** |
| 连接器/插件 | 官方连接器 bundle、自定义服务器表单、Codex/Claude Code 导入、连接器市场/插件体系 | 无 | **导入可选；连接器市场不做**（无插件体系；单独评估） |
| 外部 Web | `ctx.web` 提供方抽象、`web_search`/`web_fetch`（可信标记、上限）、侧栏浏览器、CUA MCP | 内置 `fetch_url`（SSRF 更严格）、无 `web_search`/浏览器 | **保留 chat-in-one 更严格的 SSRF；`web_search`/浏览器后置** |
| 错误可诊断性 | 稳定错误码、连接/授权状态、探活结果、脱敏原因链 | 粗错误码 + notice | **v2.2 借鉴** |

### 2.3 差距清单（按影响排序）

| # | 差距 | 影响 | 严重度 |
|---|---|---|---|
| M1 | 无 MCP 服务器 CRUD/探活 IPC 与可编辑 UI（只读设置页） | 普通用户无法添加/修改/删除/测试 MCP 服务器；MCP 功能形同未上线 | **高（v2.1）** |
| M2 | 无按对话选择 MCP 的 UI（`chat.mcpServerIds` 无人写入） | 即使配置了服务器，对话也不会带 `mcpServerIds`，模型看不到 MCP 工具 | **高（v2.1）** |
| M3 | 跨服务器同名原始工具被全局去重丢弃 | 两个服务器都提供 `search` 时第二个静默消失，与 `mcp__server__tool` 命名空间承诺不符 | **高（v2.1）** |
| M4 | 仅 stdio，无 Streamable HTTP/远程、无 headers/env/cwd、args 逗号拆分 | 无法接入远程 MCP、SaaS 托管 MCP、需 token 的服务器；含逗号参数无法表达 | **高（v2.2）** |
| M5 | 无凭据管理（env/headers/OAuth 无安全存储/脱敏/只写） | 一旦支持 env/headers 就会把密钥写入 `settings.mcpServers` 并被 `get-settings` 返回渲染层；诊断/结果可能泄露 | **高（v2.2，须与 M4 同批）** |
| M6 | 每次 run 现连现关，无探活/状态/重连/工具刷新/原子注册 | 冷启动慢（npx 每次拉/启动）、单台失败整批跳过、无法看到服务器状态/原因、工具变更需重发消息 | 中（v2.2 P1） |
| M7 | 错误码粗（`mcp_tool_error`/`timeout`）、无关闭/连接/结果校验错误区分、无服务器状态 | 排错困难；工具失败与服务器故障混淆 | 中（v2.2） |
| M8 | 无 OAuth（Streamable HTTP 授权）、无账号 UI | 无法接入需 OAuth 的远程 MCP（Notion/Linear/飞书类） | 中（后置/单独评估） |
| M9 | 无服务器指令、无 MCP 资源工具、无按需加载 | 无法利用资源类 MCP；工具很多时 schema token 开销大；服务器 instructions 丢失 | 低（P1/P2） |
| M10 | 无 Codex/Claude Code 配置导入、无官方连接器/预设 | 迁移成本高、上手门槛高 | 低（P2/可选） |
| M11 | `mcpToolPolicy` 遗留死字段；`get-settings` 原样返回 `mcpServers`；审批 `displayArgs` 未限长 | 配置误导；未来字段泄露风险；大参数审批卡顿 | 低–中（v2.1 顺手清理/限长） |
| M12 | 外部连接只有 `fetch_url`，无 `web_search`/浏览器/外部服务连接器 | 联网检索能力弱于 DSH | 中（后置） |

---

## 3. 优化建议与落点

### 3.1 目标架构（不引入框架/打包器）

主进程新增/调整：

```
src/js/main/mcp/
  schema.js        服务器配置 schema、字段白名单、迁移（旧 {id,name,command,args字符串} → 新结构）
  credentials.js   主进程 MCP 凭据存储（safeStorage 加密，顶层 store key 如 mcpCredentials）；
                   get 返回引用/掩码，set/unset 只写；解析 ${credential:NAME}；脱敏工具
  manager.js       服务器生命周期/连接/探活/状态（v2.2 P1 跨 run 复用；v2.1 先做 CRUD+probe）
  probe.js         一次性连接 → 初始化 → listTools → 关闭，不注册工具（参考 DSH probe）
  errors.js        MCP 错误码与分类（MCP_TIMEOUT/MCP_CONNECTION_CLOSED/MCP_SERVER_UNAVAILABLE/...）
  transport.js     stdio（args[]/env/cwd，SDK 默认安全环境 + 显式 env）与 streamable-http（SDK StreamableHTTPClientTransport）
```

现有文件调整：

- `mcpClient.js`：保留 `getMcpTools/closeMcpSession/cleanupMcpClients` 兼容导出；内部改用 `mcp/transport.js`；去掉按原始工具名全局去重（改为按 `(serverId, toolName)`）；支持每服务器独立超时/取消/关闭；连接失败单台隔离并返回诊断而不是只 `console.error`。
- `mcpBridge.js`：保持命名空间/默认 `ask`/不可信描述/2MB 上限；`serverName` 改为服务器配置的稳定 `serverName`（缺省由 id/name 派生并持久化）；结果处理保留文本顺序、结构化内容与错误码；`displayArgs` 限长；可选服务器指令注入（P1）。
- `loop.js`：MCP 选择过滤与未知 id 逻辑保持（`chat.mcpServerIds` 必须是已配置服务器子集）；接入新错误码/notice/run 记录；每台服务器连接失败只跳过该台并保留其他服务器工具（v2.2）；跨 run 复用（P1）时由 manager 提供工具定义与关闭。
- `ipc.js` / `preload.js`：新增 MCP 管理 IPC（见 §3.2）；`get-settings` 对 `mcpServers` 脱敏（去掉密钥字段，仅返回 id/name/serverName/transport/enabled/command/args/url/headers 的键名或掩码）；`save-settings` 继续无条件保留主进程 `mcpServers`（PB-A4 不变量）。
- `store.js`：`settings.mcpServers` 规范化/迁移（读取时归一化，旧条目保留兼容）；新增主进程独占 `mcpCredentials`（加密存储，不随 `save-settings` 覆盖）；`initStore` 确保结构存在。
- 渲染层：`settings.js` MCP 页签改为可编辑（服务器列表/状态/添加/编辑/删除/启停/测试）；`agentUi.js`/`index.html` 增加按对话 MCP 选择器（聊天头部或输入工具区，多选已配置服务器）；`mcp.js` 重写为设置页 MCP 管理逻辑；`events.js` 绑定；`export.js` 继续剥离导入对话的 `mcpServerIds`（PB-A5 不变量）。

### 3.2 v2.1 可直接落地（3.5–5.5 人日，低风险）

> 目标：让 MCP 对用户真正可用，同时不改变现有安全边界与 Agent 循环协议。

1. **主进程 MCP 服务器 CRUD/探活 IPC**（`ipc.js`、`preload.js`、`mcp/schema.js`）：
   - 通道（全部 `handleTrusted`）：
     - `list-mcp-servers` → 返回脱敏后的服务器列表（含 `enabled`、状态/最近错误可选）；
     - `save-mcp-server` → `{id?, name, serverName?, transport:'stdio', command, args: string[] | string, cwd?, enabled?}`；主进程校验字段白名单、`serverName` 正则 `[A-Za-z0-9_-]{1,32}` 与唯一性、`command` 非空、`args` 数组（兼容旧逗号字符串时仅在读取旧数据时拆分，新保存一律数组）；**本地命令保存/启用前主进程弹出原生确认框**（`dialog.showMessageBox`，展示完整 command+args+cwd，文案「本地命令将以你的用户权限运行，不经沙箱」；默认焦点取消；测试环境可注入对话框 mock，但生产不可跳过）；返回保存后的脱敏服务器与列表；
     - `delete-mcp-server` → `{id}`；主进程删除配置并清理引用它的 `chat.mcpServerIds`（写回 chats）与相关凭据（v2.2）；
     - `set-mcp-server-enabled` → `{id, enabled}`；启用本地命令同样需原生确认；
     - `probe-mcp-server`（或 `test-mcp-server`）→ `{id}` 或草稿配置（草稿仅内存、不落盘）：一次性连接、`listTools`、关闭，返回 `{ok, toolCount, tools:[{name}], latencyMs}` 或 `{ok:false, code, error}`；草稿测试不注册工具、不写配置；主进程超时 12s、关闭超时 5s；不返回 env/密钥。
   - 为什么必须原生确认：渲染层即使被 XSS/异常脚本控制，也不能仅靠调用 IPC 静默新增/启用任意 stdio 命令（DSH 同样要求本地命令运行前用户确认）；`save-settings` 继续忽略 `mcpServers`，防止旧通道绕过。
2. **设置页 MCP 管理 UI**（`settings.js`/`mcp.js`/`index.html`/`events.js`）：
   - 列表显示：名称、`serverName`、类型（本地命令）、command+args 摘要、启用开关、状态/最近错误、编辑/删除/测试按钮；
   - 添加/编辑表单：名称、`serverName`（默认由名称生成并校验）、命令、参数（每行一个）、工作目录（可选）、启用开关；保存后调用主进程确认；删除需确认；
   - 「测试连接」显示工具数量/名称与延迟，或错误原因；取消/超时提示；
   - 文案注明本地命令以用户权限运行、不经沙箱、需用户确认。
3. **按对话 MCP 选择器 UI**（`agentUi.js`/`index.html`/`events.js`/`chat.js`/`agent.js`）：
   - 在聊天头部（`#agent-header-controls`）或输入区工具行增加「MCP」按钮/下拉：列出已启用（enabled）的服务器多选；勾选写入 `chat.mcpServerIds` 并 `saveChats()`；显示已选数量徽标；
   - 仅显示已启用服务器；未配置/全部禁用时显示「暂无可用 MCP 服务器，去设置添加」；
   - 删除/禁用服务器后：主进程清理对话引用；渲染层刷新时对未知 id 过滤；导入对话继续不带 `mcpServerIds`；
   - 默认不自动全选（保持用户显式选择；与 PB-A5 的导入不自动 spawn 一致）；如产品希望「新对话默认继承上次选择」可另议，不默认开启。
4. **修复跨服务器同名工具丢失**（`mcpClient.js`/`mcpBridge.js`）：
   - `getMcpTools` 不再用全局 `toolNameToServerMap` 按原始名去重；同一服务器内重复工具名仍拒绝该服务器该次列表（或保留首个并警告，按 DSH 建议整表拒绝更严格，v2.1 可先保留首个 + 告警），不同服务器同名工具都保留，由 `mcpBridge` 的 `mcp__<serverName>__<rawName>` 命名空间区分；
   - `toolNameToServerMap` 改为按 `serverId` 维护或移除；补单测：两个服务器均提供 `search` → 生成两个不同公开名且均可调用。
5. **安全与清理**：
   - 保持 `permission:'ask'`、`risk:'mcp'`、审批完整性校验、`full-auto` 不覆盖 MCP、`readonly` 拒绝、2MB 上限、60s/300s 超时、取消传播；
   - `mcpServers` 返回脱敏（即使当前无密钥字段，也先按白名单字段返回，避免未来新增 env/headers 时误泄）；
   - `mcpToolPolicy` 死字段清理（Phase B notes 留待清理；清理时同步更新测试基线）；
   - 审批事件中 MCP `displayArgs` 做摘要/长度上限（复用 `summarizeArgs`/`previewText`，避免超大参数塞满审批卡）；
   - 错误 notice 细化：单服务器连接失败不再整批 `mcp_unavailable`，改为按服务器报告（`mcp_server_unavailable` + serverName），其余服务器工具继续可用。

### 3.3 v2.2 核心（7.5–12 人日）：远程 transport、schema v2、凭据、错误与探活

1. **服务器 schema v2**（`mcp/schema.js`、`store.js` 迁移、设置 UI）：
   ```jsonc
   {
     "id": "mcp-xxxx",
     "name": "GitHub",
     "serverName": "github",              // [A-Za-z0-9_-]{1,32}，唯一，用于工具命名空间
     "enabled": true,
     "transport": "stdio",                // "stdio" | "streamable-http"
     "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"],
     "cwd": "",                            // 可选
     "env": { "GITHUB_TOKEN": "${credential:GITHUB_TOKEN}" },  // 引用，不存明文
     "timeoutMs": 60000,                   // toolCallTimeoutMs，上限 300000
     "startupTimeoutMs": 30000,
     "closeTimeoutMs": 5000,
     "toolLoading": "eager",               // v2.2 仅接受 eager，on-demand P2
     // streamable-http:
     "url": "https://mcp.example.com/mcp",
     "headers": { "Authorization": "Bearer ${credential:MCP_EXAMPLE_TOKEN}" }
   }
   ```
   旧条目 `{id,name,command,args:"-y, pkg"}` 读取时归一化：`args` 按逗号拆为数组（仅旧数据）、`serverName` 由 `name`/`id` 生成合法 slug 并去重、`transport:'stdio'`、`enabled:true`；写回新 schema 仅在用户编辑/迁移保存时发生，不批量重写旧数据（与 v2.1/v2.2 其他迁移口径一致）。
2. **Streamable HTTP transport**（`mcp/transport.js`、`mcpClient.js`）：
   - 使用已安装 SDK 的 `StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } })`；仅允许 `http:`/`https:`，拒绝 URL 内嵌用户名密码；不自动跟随跨源重定向（若 SDK 默认跟随，需评估/限制，至少不向重定向目标转发 Authorization；记录为待验证项）；
   - 仅支持 `stdio` + `streamable-http`（与 DSH 一致）；旧式 SSE 可后置或不支持（SDK 有 `SSEClientTransport`，但 MCP 规范已转向 Streamable HTTP）；
   - `probe-mcp-server` 对远程 URL 同样适用（连接→listTools→close，不注册）。
3. **凭据管理**（`mcp/credentials.js`、`store.js`、`ipc.js`）：
   - 主进程独占 `mcpCredentials`（safeStorage 加密，结构如 `{ "GITHUB_TOKEN": "safe:v1:..." }` 或按 `serverId`+字段命名空间；参考现有 `protectApiKey`）；渲染层保存服务器时只提交新输入的密钥（写操作），主进程保存后**永不回传明文**；列表/详情只返回引用名与是否已配置（`hasValue`/掩码）；
   - `expandTemplates`：连接时解析 `env`/`headers`/`args` 中 `${credential:NAME}`；缺失时服务器状态为 `waiting-credentials`（不崩溃，其余服务器继续），保存新密钥后下次连接生效；
   - stdio 环境：沿用 SDK `getDefaultEnvironment()` 安全白名单，只叠加显式解析后的 `env`；不要 `...process.env`；
   - 脱敏：错误消息、notice、run 记录、工具结果（`isError` 文本）对已解析的密钥值及 URL 编码形式替换为 `[redacted]`；`get-settings`/MCP 列表永不返回密钥；日志不打印 headers/env 值；`export-providers-to-file` 与 MCP 无关，但服务商导出密钥问题按模型接入方案另行修复。
   - UI：表单中密钥字段为密码框/只写；已保存显示「已配置（不可查看）」+「更换/清除」；不提供明文查看/复制。
4. **结构化错误码与状态**（`mcp/errors.js`、`mcpBridge.js`、`loop.js`、`mcpClient.js`）：
   - 错误码参考 DSH 子集：`MCP_TOOL_ERROR`（`isError`）、`MCP_TIMEOUT`、`MCP_CONNECTION_CLOSED`、`MCP_SERVER_UNAVAILABLE`（未连接/连接失败/服务器拒绝会话）、`MCP_INVALID_RESULT`（结果/输出 schema 不合法）、`MCP_REQUEST_FAILED`（JSON-RPC/SDK code）、`MCP_CREDENTIALS_UNAVAILABLE`、`MCP_INSTRUCTIONS_TOO_LARGE`（如做指令）、`MCP_TOOL_REGISTRATION_FAILED`、`ABORTED`；
   - 每个服务器连接/调用失败只影响自身：单台连接失败时发出 `agent-notice{code:'mcp_server_unavailable', serverName, errorCode}` 并保留其他服务器工具（修正现状整批跳过）；
   - run JSONL `tool-result` 记录保留 `error.code` 与截断后的 `providerMessage`；`mcp_server_status` 可选 notice；
   - `probe-mcp-server` 与列表返回状态：`未测试/可用/不可用/已禁用` + 最近错误（脱敏）+ 工具数；设置页显示。
5. **超时/关闭加固**（`mcpClient.js`、`mcpBridge.js`）：
   - 每服务器可配 `timeoutMs`（默认 60s，上限 300s）、`startupTimeoutMs`（默认 30s）、`closeTimeoutMs`（默认 5s）；连接/列表/调用/关闭全部受预算约束；
   - 取消时 `callTool` 传 signal + 竞速，关闭时 `transport.close()` 加超时与兜底终止（SDK close 会结束子进程；Windows 下必要时 `child.kill()`/进程树兜底，测试验证无残留）；
   - 结果：保持 2MB 文本上限；结构化内容序列化也设上限（如 2MB）；图片/音频继续占位诊断（图片持久化与附件投影后置）；输出顺序按 MCP content 块顺序。
6. **测试**（见 §5）。

### 3.4 v2.2 P1（3.5–7 人日）：连接管理、指令、导入、资源

1. **跨 run 连接管理/复用**（`mcp/manager.js`）：
   - 懒连接：服务器首次被对话选中时连接；保留空闲回收（如 5–10 分钟无调用关闭）；配置变更/删除/禁用时重建或卸载；
   - 重连退避（500ms→30s，最多 10 次，稳定连接后重置）；重连期间保留最后工具列表、调用失败；预算耗尽注销工具直到手动重启/重启应用；
   - 工具列表变更通知刷新（`notifications/tools/list_changed` → 重新 `listTools`，原子替换注册，失败保留旧代）；
   - 风险：常驻子进程/资源占用/生命周期复杂度；建议先做「按需连接 + 空闲回收 + 手动重启/测试」，重连与通知刷新作为 P1 子阶段；若评估成本高，可维持 run 级会话，只增加 probe 与按服务器失败隔离。
2. **服务器指令**（P1）：连接成功返回的非空白 `instructions` 以带服务器归属的段落注入系统提示词（`[MCP 服务器指令: <serverName>]`），标记为不可信参考、加 32KB 上限；变化/撤回追加 notice；不替换现有系统提示词。
3. **从 Codex / Claude Code 导入**（P1/P2，1–2 人日）：主进程只读固定路径（`CODEX_HOME` 或 `~/.codex/config.toml`、`CLAUDE_CONFIG_DIR` 或 `~/.claude.json`），解析服务器名称/URL 或命令+参数；不导入 headers/env/token/OAuth；本地命令逐条确认；导入后只启用 URL/命令，密钥需用户补填；拒绝名称冲突；对话框列出可导入项与不可导入原因（参考 DSH 导入 UI 语义）。
4. **MCP 资源工具**（P2 可选）：新增共享工具 `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource`（显式 `server` 参数），按需读取、二进制转说明、分页游标；无服务器时不注入；需要资源工具同样走审批/超时/上限/不可信标记（可默认 `ask` 或按只读策略评估）。
5. **按需加载（`toolLoading: on-demand`）**（P2）：工具很多时系统提示词只放目录 + `mcp__<serverName>__load_tools`；需要工具注册按 agent 作用域动态增删，chat-in-one 单 agent/单对话结构下实现较复杂，后置。
6. **每工具启停/权限**：可选按服务器配置「允许工具白名单/黑名单」；审批仍默认 ask；不做会话级自动放行（除非产品另行决策并保留审计）。

### 3.5 后置 / 单独评估

| 项目 | 评估点 | 量级 |
|---|---|---|
| 远程 MCP OAuth 2.1 + PKCE | Electron 主进程起 loopback 回调（127.0.0.1 随机端口）+ `shell.openExternal` 打开授权页；state/PKCE/CSRF；token 加密存储；刷新；绑定 `(url, clientId, scope)`；HTTPS（回环除外）与拒绝重定向；诊断脱敏；设置页连接/重新授权/退出/重试状态机。需安全评审 | 4–8 人日 |
| 官方外部连接器（飞书/企业微信/钉钉/Notion/Linear/腾讯文档/腾讯会议等） | DSH 以插件 bundle + MCP 服务器/OAuth 账号实现；chat-in-one 无插件体系、无 OAuth 框架；若做，需先定连接器架构（内置连接器代码 vs 配置模板）与密钥/权限/审计模型；建议先只提供 MCP 服务器模板/预设，不做市场 | 每连接器 2–5 人日 + 框架 5–10 人日 |
| 插件/连接器市场 | 依赖 Cordis/插件安装器/签名/版本兼容/权限模型；与 chat-in-one「无打包器、无插件框架」约束冲突，不建议照搬 | 单独立项 |
| `web_search` 工具 | 参考 DSH `ctx.web` 提供方抽象，但需接具体搜索 API 与密钥管理（主进程保存 key、按请求解析、上限/不可信标记）；chat-in-one 现有 `fetch_url` 的 SSRF 防护更严格应保留；DSH `web-fetch-http` 不限制目标地址，不能照搬其宽松策略 | 2–4 人日（不含 API 接入细节） |
| 侧栏浏览器（Electron `<webview>`） | 类似 DSH 右侧浏览器 tab；需 sandbox、导航限制、无 preload 注入、CSP/权限隔离；非 MCP 核心 | 3–6 人日 |
| MCP 服务器侧暴露（chat-in-one 作为 MCP server） | DSH `cua-mcp` 模式；chat-in-one 暂无此需求 | 后置 |
| MCP prompts / 资源订阅 / task-based execution / sampling | DSH 也不支持 prompts/tasks；后置 | — |

### 3.6 安全边界清单（必须保持）

| 边界 | 要求 | 落点 |
|---|---|---|
| 不信任渲染层 | 渲染层不能提交任意 stdio 命令/URL 并静默生效；新增/修改/启用本地命令必须主进程原生确认并展示完整命令/参数/URL；字段白名单/长度/正则校验；`save-settings` 继续忽略 `mcpServers`；导入对话剥离 `mcpServerIds`（PB-A5） | `ipc.js`、`mcp/schema.js`、`export.js` |
| 审批不可绕过 | MCP 工具一律 `permission:'ask'`（仅 allow_once/deny）；`full-auto` 不覆盖 MCP；`readonly` 直接拒绝；`validateApprovalCompleteness` 要求 `target.server`/`target.tool`；审批展示来自主进程归一化的 server/tool/args；工具描述/结果标不可信；审批 `displayArgs` 限长 | `mcpBridge.js`、`permissions.js`、`loop.js` |
| 凭据不入渲染层 | 密钥只写不读；`get-settings`/MCP 列表只返回掩码/引用；加密存储（safeStorage）放主进程独占 key；stdio 环境仅安全白名单 + 显式 env；错误/日志/结果脱敏 `[redacted]` | `mcp/credentials.js`、`store.js`、`ipc.js`、`mcpBridge.js` |
| 输出/资源上限 | 单次调用 60s（可配上限 300s）、启动/关闭预算；结果文本 2MB 上限；结构化内容同样限长；工具结果进模型上下文仍走 24k 截断；工具 schema 总量受 `textBudget` 与 `MAX_TOOL_SCHEMAS`/`MAX_TOOL_SCHEMA_BYTES` 限制 | `mcpBridge.js`、`mcpClient.js`、`registry.js`、`context.js` |
| 进程生命周期 | stdio 无 shell 拼接（`spawn` 直接命令+参数数组）；取消/关闭传播；应用退出 `cleanupMcpClients` 关闭全部会话；关闭超时与兜底终止，避免孤儿进程 | `mcpClient.js`/`mcp/transport.js`、`main.js` |
| 网络边界 | 远程 MCP URL 仅 http/https、拒绝内嵌凭据；不把宿主密钥发给非配置目标；重定向不转发 Authorization（待验证 SDK 行为）；远程服务器由用户显式添加（不是模型/渲染层自报）；`fetch_url` 的 SSRF IP 钉住策略保持不变 | `mcp/transport.js`、`tools/web.js` |
| 导入安全 | 导入只读固定路径文件、只导入名称/URL/命令参数（不带 headers/token/env/OAuth），本地命令逐条确认；拒绝名称冲突/非法 serverName | `mcp/import.js` |

---

## 4. 「抄设计不抄代码」清单

### 4.1 可直接在 v2.1 / v2.2 落地

| 设计 | DSH 出处 | chat-in-one 落点 | 版本 |
|---|---|---|---|
| 主进程管理 + 探活（`probe` 不注册工具）+ 状态列表 | `dsh-mcp-manager` / `dsh-mcp-client` probe | `mcp/probe.js`、`ipc.js`、设置页 | v2.1（stdio）/ v2.2（HTTP） |
| 本地命令运行前原生确认（完整命令、用户权限、非沙箱） | `dsh-client-ui-connectors` | `ipc.js` 保存/启用确认框 | v2.1 |
| 每对话选择 MCP（显式勾选，不自动从导入/全局继承） | `dsh-mcp-manager` 按作用域/agent 可见性思路 | `chat.mcpServerIds` + 选择器 UI | v2.1 |
| `mcp__<serverName>__<rawName>` 稳定命名 + 本地唯一 serverName；跨服务器同名共存；原始名只用于 `tools/call` | `dsh-mcp-client` | `mcpBridge.js`、`mcpClient.js` | v2.1（去重修复）/ v2.2（serverName 字段） |
| 连接失败单台隔离、原子注册/失败保留上一代工具、工具更新冲突整体回滚 | `dsh-mcp-client` | `mcpClient.js`/`loop.js`/`mcp/manager.js` | v2.2（隔离+注册）/ P1（世代） |
| stdio 环境清洗 + 显式 env；`${credential:REF}` 引用、只存引用、按操作解析、脱敏 `[redacted]` | `dsh-mcp-client`、`credentials` | `mcp/credentials.js`、`mcp/transport.js` | v2.2 |
| 结构化错误码与诊断（连接/超时/不可用/无效结果/请求失败/凭据缺失/注册失败/取消） | `dsh-mcp-client`「工具执行内部细节」 | `mcp/errors.js`、`mcpBridge.js`、run 记录/notice | v2.2 |
| 每服务器独立 `toolCallTimeoutMs`/`startupTimeoutMs`/`closeTimeoutMs`、`maxInstructionBytes`、结果/输出 schema 校验 | `dsh-mcp-client` config/执行 | `mcp/schema.js`、`mcpBridge.js`、`mcpClient.js` | v2.2 |
| Streamable HTTP 远程 MCP + headers | `dsh-mcp-client` | `mcp/transport.js`（用已有 SDK `StreamableHTTPClientTransport`） | v2.2 |
| 服务器指令带归属、字面文本、上限、变化/撤回通知 | `dsh-mcp-client` | `loop.js` 系统提示词 + `mcpClient` | P1 |
| 从 Codex/Claude Code 导入（仅名称/URL/命令，不带密钥） | `dsh-client-ui-connectors` | `mcp/import.js` + 设置页 | P1/P2 |
| 共享资源工具三件套 | `dsh-mcp-resources` | `tools/mcpResources.js` | P2 |
| 外部抓取把提供方文本标为不可信、部署级超时/大小上限 | `dsh-tool-web` | `tools/web.js`（已部分具备） | 已有/维持 |

### 4.2 需单独评估

| 项目 | 原因 |
|---|---|
| 远程 MCP OAuth 2.1（PKCE、动态注册、回调、刷新、账号 UI、绑定失效） | 涉及浏览器回调、token 存储、重定向/HTTPS 策略与大量安全边界，需单独设计与安全评审（4–8 人日） |
| 跨 run 常驻连接管理器（重连、空闲回收、工具变更订阅、世代切换） | 资源/孤儿进程/配置热更新复杂度高；桌面客户端可先做按需连接与手动重启/测试，再评估常驻收益 |
| 官方连接器与连接器市场（飞书/企业微信/钉钉/Notion/Linear 等） | 依赖插件体系/连接器框架/账号 OAuth/签名与版本管理；不建议照搬 Cordis；先做自定义 MCP + 模板 |
| 插件化扩展 MCP（第三方插件注册服务器、动态安装） | 与无打包器/无插件框架约束冲突；安全模型需重做 |
| `toolLoading: on-demand`、MCP prompts、资源订阅、task-based execution、sampling | chat-in-one 单 agent 结构与需求尚不匹配；DSH 亦未支持 prompts/tasks |
| 侧栏浏览器、CUA 反向 MCP、`web_search` 多提供方 | 非 MCP 核心，按产品需求另排期 |

---

## 5. 测试影响与验收

### 5.1 现有测试影响

- `test/unit/agent-mcp-bridge.test.js`（命名、不可信描述、定义/执行/isError/超时/取消）：命名与结果逻辑保持；新增跨服务器同名、`serverName` 规范化、错误码、输出 schema/结构化内容、args 上限测试；移除/更新与旧 `args` 字符串兼容相关断言。
- `test/unit/agent-v2-acceptance.test.js` / `agent-v2-phase-b-acceptance.test.js`：A4 MCP 用例（命名空间、默认 ask、run 内复用一次、close 一次、拒绝/超时/取消、未知 server id notice、full-auto 不覆盖 MCP、`mcpServers` 保留、导入剥离 `mcpServerIds`）保持；新增 v2.1 CRUD/确认/探活/选择器、v2.2 schema/凭据/HTTP/错误码用例。
- `test/unit/agent-phase-b-security.test.js`：PB-A4（save-settings 保留 `mcpServers`、省略不丢、空数组不复活默认）、PB-A5（导入剥离 `mcpServerIds`）、PB-S2（审批完整性、2MB 上限）保持；新增「渲染层伪造 MCP 配置/密钥不生效」「确认框取消不保存」「get-settings 不返回密钥」「错误/结果脱敏」。
- `test/electron/agent-loop.cjs` / `agent-only.cjs`：现有 MCP 场景（mock 服务器配置、`chat.mcpServerIds`、MCP 工具调用/审批/拒绝/超时/取消）保持；新增真实 IPC 下：设置页添加/编辑/启停/删除/测试（mock 原生确认）、按对话勾选后请求带 `mcpServerIds`、跨服务器同名工具均可用、删除服务器清理对话引用、stdio 夹具与 loopback Streamable HTTP MCP 夹具（可用 `@modelcontextprotocol/sdk` 的 server 模块搭最小测试服务器）。
- `test/unit/renderer-regressions.test.js`：导入剥离 `mcpServerIds` 保持；新增 MCP 选择器状态/请求字段、设置页脱敏/只写字段。
- `test/unit/ipc.test.js`：`save-settings` 保留 `mcpServers` 断言保持；新增 MCP IPC 校验/错误码/确认流程。
- 所有 Electron 测试使用隔离 `userData`；原生对话框（`dialog.showMessageBox`/`showOpenDialog`）需 mock；stdio 测试服务器用 Node 脚本（不依赖网络/npx），HTTP 测试服务器绑定 `127.0.0.1` 随机端口。
- 测试变更逐条登记 `docs/test-change-log-v2.1.md` / `docs/test-change-log-v2.2.md`，不静默放宽断言。

### 5.2 新增验收点（建议）

- `MCP-V21-1`：设置页可添加本地 MCP 服务器；保存/启用时主进程弹出原生确认框展示完整命令；取消则不保存/不启用；保存成功列表显示、可编辑、可删除；`save-settings` 仍无法改写 `mcpServers`。
- `MCP-V21-2`：探活/测试连接返回工具数与名称；坏命令/不存在命令/超时返回错误且不落盘、不注册工具、不残留进程；草稿测试不修改已保存配置。
- `MCP-V21-3`：按对话 MCP 选择器列出已启用服务器；勾选后 `chat.mcpServerIds` 持久化、下一次请求携带且主进程只接受已配置子集；取消勾选后工具消失；删除/禁用服务器后对话引用被清理。
- `MCP-V21-4`：两个服务器都提供 `search`：生成 `mcp__a__search` 与 `mcp__b__search`，两者均可调用；`tools/call` 收到各自原始名 `search`。
- `MCP-V21-5`：MCP 工具仍默认 `ask`；`full-auto` 下仍弹审批；`readonly` 下直接 `permission_mode_denied`；拒绝/超时/取消/2MB 上限行为不回归。
- `MCP-V21-6`：单台服务器连接失败时其余服务器工具仍可用，notice 按服务器报告（不再整批 `mcp_unavailable`）。
- `MCP-V22-1`：schema v2 保存/读取与旧 `{id,name,command,args}` 迁移；`args` 数组保留含逗号/空格参数；`serverName` 正则与唯一性校验；旧数据不批量重写。
- `MCP-V22-2`：Streamable HTTP MCP 服务器（loopback 夹具）可连接、列工具、调用、审批、超时、取消、关闭；非法 URL（非 http(s)/内嵌凭据）被拒；headers 中 `${credential:...}` 解析正确。
- `MCP-V22-3`：凭据只写：保存 env/header 密钥后 `get-settings`/列表不返回明文；已配置显示掩码/引用；重启后仍可用；连接失败/工具 `isError`/notice/run 记录不含密钥值（`[redacted]`）；缺失凭据进入 `waiting-credentials` 且其他服务器可用。
- `MCP-V22-4`：错误码：连接失败 `MCP_SERVER_UNAVAILABLE`、超时 `MCP_TIMEOUT`、取消 `ABORTED`、`isError` `MCP_TOOL_ERROR`、非法结果 `MCP_INVALID_RESULT`、JSON-RPC 错误 `MCP_REQUEST_FAILED`；run 记录与 UI 可读。
- `MCP-V22-5`：关闭超时/应用退出清理无残留子进程；探活关闭确认；取消工具调用后连接可关闭。
- `MCP-V22-6`：P1 时：服务器 instructions 注入并带不可信标记/上限；Codex/Claude Code 导入只含名称/URL/命令且本地命令需确认；跨 run 复用/重连/工具刷新按设计验收。

---

## 6. 工作量与优先级总表

| 编号 | 工作包 | 优先级 | 人日 | 风险 |
|---|---|---|---:|---|
| S1 | 主进程 MCP CRUD/启停/探活 IPC + 原生确认框 + 脱敏返回 + 字段校验 | **v2.1** | 1–1.5 | 中（确认框 mock/安全边界） |
| S2 | 设置页 MCP 可编辑 UI（列表/表单/测试/删除/状态）+ `mcp.js` 重写 | **v2.1** | 1–1.5 | 低 |
| S3 | 按对话 MCP 选择器 UI + 持久化 + 删除/禁用清理引用 | **v2.1** | 1–1.5 | 低 |
| S4 | 修复跨服务器同名工具丢失 + 单服务器失败隔离 + 审批 args 限长 + 清理 `mcpToolPolicy` | **v2.1** | 0.5–1 | 低 |
| C1 | schema v2 + 旧数据迁移 + `args[]`/`cwd`/`env`/`url`/`headers`/超时/启停 | v2.2 P0 | 1.5–2 | 中 |
| C2 | Streamable HTTP transport（SDK 已有）+ URL 校验 + 探活支持 | v2.2 P0 | 1.5–2.5 | 中高（网络/重定向/关闭） |
| C3 | MCP 凭据存储（safeStorage）+ 引用解析 + 只写 UI + 脱敏 | v2.2 P0 | 1.5–2.5 | 中高（安全） |
| C4 | 结构化 MCP 错误码 + 每服务器状态/notice/run 记录 + 关闭超时加固 | v2.2 P0 | 1–2 | 中 |
| C5 | 测试：stdio/HTTP 夹具、CRUD/确认/脱敏/错误码/回归更新 | 贯穿 | 2–3 | 中 |
| **v2.1 + v2.2 核心合计** | | | **11–17.5** | |
| P1-1 | 跨 run 连接管理（懒连接/空闲回收/重连退避/工具列表刷新/原子世代） | v2.2 P1 | 2–4 | 高 |
| P1-2 | 服务器 instructions 注入（不可信标记/32KB/变化通知） | v2.2 P1 | 0.5–1 | 低 |
| P1-3 | Codex/Claude Code 导入（只读固定路径、仅名称/URL/命令、确认） | v2.2 P1/P2 | 1–2 | 中 |
| P1-4 | MCP 资源工具三件套 | 后置 P2 | 1–2 | 中 |
| P1-5 | 按需加载 / 工具白名单 / 每工具权限 | 后置 P2 | 2–4 | 中高 |
| P2-1 | 远程 MCP OAuth 2.1 + PKCE + 账号 UI | 后置/单独评估 | 4–8 | 高（需安全评审） |
| P2-2 | 官方连接器/连接器市场/插件体系 | 单独评估 | 高 | 高 |
| P2-3 | `web_search` 提供方 / 侧栏浏览器 | 后置 | 2–6 | 中 |

> 估算为单人净开发，含单测但不含完整 E2E 重写。v2.1 的 S1–S4 可先独立交付，立刻解决「MCP 配置不了、选不了、同名工具丢失」三大阻断。

### 6.1 落地顺序建议

1. **v2.1（可与 v2.1 工作区侧边栏并行/随后）**：S1 → S2 → S3 → S4；验收：`npm test`、`test:electron`、`test:agent`、`test:stress` 全绿 + 新增 MCP 验收点 MCP-V21-*。
2. **v2.2 P0**：C1（schema）→ C3（凭据，先于暴露 env/headers 的 UI）→ C2（HTTP transport）→ C4（错误码/状态/关闭加固）→ C5（夹具与回归）；验收：MCP-V22-1..5 + 全量回归。
3. **v2.2 P1**：P1-1/P1-2/P1-3 按收益排序；跨 run 管理若评估风险高可拆为「手动测试/重启 + 空闲回收」先行。
4. **后置**：OAuth、资源工具、按需加载、连接器/插件市场、`web_search`/浏览器分别立项评估。

---

## 7. 风险与注意事项

- **渲染层配置通道被滥用**：新增 MCP 保存 IPC 后，渲染层成为「提交命令/URL 的入口」；必须保留主进程字段校验 + 原生确认框（生产不可跳过）+ 字段白名单，且不能恢复 `save-settings` 对 `mcpServers` 的写权限。测试环境跳过确认的逻辑必须仅在非打包测试且显式环境变量下生效（参考 PB-A1 教训）。
- **凭据泄露面**：`get-settings` 目前原样返回 `mcpServers`；一旦加入 env/headers 必须同步改为脱敏返回，并确保 `mcpServers` 内只存引用不存值；错误消息/notice/run JSONL/工具结果都要脱敏；不要打印 headers/env。
- **远程 URL 与 SSRF**：远程 MCP 是用户显式配置的服务器（不是模型生成 URL），可允许 loopback/内网以便本地开发（与 DSH 一致）；但需拒绝非 http(s)、URL 内嵌凭据，并确认 SDK 重定向行为不会把 Authorization 转发到其他源；不要把它与模型工具 `fetch_url` 的 SSRF 策略混淆（后者保持严格 IP 钉住/私网拒绝）。
- **跨 run 常驻进程**：子进程泄漏、配置热更新竞态、应用退出清理、Windows 进程树终止；若实现 P1 连接管理，必须有 `closeTimeoutMs`、活跃会话表、退出清理与测试；否则先维持 run 级会话 + probe。
- **stdio 参数与兼容**：旧数据 `args` 是逗号分隔字符串，直接迁移可能破坏含逗号的参数；读取兼容时仅对旧格式按原方式拆分并提示用户核对，新保存使用数组；`cwd` 为空时继承主进程工作目录（需在确认框显示）。
- **工具命名稳定性**：`serverName` 一旦保存不可随显示名变化（否则历史工具名/权限失效）；改名需新建服务器或保留旧 `serverName`；当前按显示名动态 sanitize 的做法需迁移为显式字段。
- **测试环境**：原生对话框确认会阻塞 E2E，需在测试注入 mock（`dialog.showMessageBox` 返回确认/取消）；MCP 夹具用本地 Node 脚本与 loopback HTTP 服务器，不访问外网；注意清理子进程与端口。
- **与 v2.1 工作区侧边栏并行**：MCP 选择器位置（聊天头部/输入工具区）与 v2.1 顶栏 chip/侧边栏改动可能冲突；建议先冻结 DOM 落点（例如放在输入区工具行或头部 `#agent-header-controls` 的独立按钮），两线共用 `events.js`/`agentUi.js` 时按文件归属串行合入。
- **DSH 设计差异提醒**：DSH `web-fetch-http` 不限制目标地址（含 loopback/私网），chat-in-one `fetch_url` 的 SSRF 限制更严格，不要因参考 DSH 而放宽；DSH 凭据文件权限无法隔离同用户 agent，chat-in-one 仍应把密钥放主进程加密存储且不交给工具进程；DSH 的 Cordis 插件/HMR/连接器市场不适用于当前无框架约束，只借鉴契约与边界。

---

## 8. 结论

DSH 在 MCP 与外部连接上值得 chat-in-one 借鉴的是**「受管连接 + 显式配置 + 稳定契约 + 安全边界」**：主进程独占服务器配置与生命周期，本地命令必须用户确认，`serverName` 稳定命名空间与跨服务器共存，工具/结果有结构化错误码与上限，凭据只存引用并按操作解析/脱敏，探活与状态可观测，远程用 Streamable HTTP（SDK 已具备），OAuth/连接器/插件体系按需后置。chat-in-one 的当务之急是 v2.1 补齐「可配置 + 可按对话选择 + 同名工具修复 + 单服务器失败隔离」，再在 v2.2 补 schema v2/HTTP/凭据/错误码，保持现有审批不可绕过、凭据不进渲染层、输出上限与取消语义不变。
