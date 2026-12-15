# chat-in-one v2.1.1 凭据与配置契约（S1）+ MCP 可用性 实施备注

日期：2026-12-16
依据：`docs/agent-v2.2-model-integration-dsh.md` §3.2 A / §5 S1；`docs/agent-v2.2-mcp-external-dsh.md` §3.2 1–5 / §3.6；`docs/reviews/security-review-v2.1.md`。

## 改动

### S1 凭据与 provider 配置契约

- 新增 `src/js/main/llm/providerSchema.js`：provider 字段白名单（`id,name,endpoint,apiKey,protocol,allModels,visibleModels,models,compat,defaults`）；未知字段丢弃；`protocol` 仅接受 `openai-completions`；`name` 1–80 字且无控制字符；重复 id 拒绝；`apiKeyEnv` 在 v2.1.1 不接受渲染层输入（返回 `api_key_env_forbidden`）；`redactSecrets` 工具（明文/URL/URLSearchParams/JSON 转义）。
- `ipc.js save-settings` 接入白名单/规范化；`endpoint` 继续 `normalizeHttpEndpoint` 并回写标准化值；已有 provider id 不可改名（删旧+建新同单返回 `provider_id_immutable`）；已有 provider 有已存 key 时改 endpoint host 必须重新输入 key（清空/省略 key 不能绕过）；`__MASKED__` 同 origin 恢复 keys 保持。
- `ipc.js export-providers-to-file` 默认导出不再含 `apiKey`（按白名单输出，不解析 `__MASKED__`）；`settings.js importProviders` 忽略导入文件里的 `apiKey`/`apiKeyEnv`。
- `get-settings` provider 字段走同一白名单（不含 `apiKeyEnv`/历史未知字段），仅回 `hasKey`/`__MASKED__`。
- `test-provider-connection` / `summarize-chat` / `fetch-provider-models` 错误文本先完整脱敏再截断（不回显 key / 编码变体）；`modelTransport` 与 Agent loop 的 `stream-error`/run JSONL 同样脱敏。

### MCP 可用性（v2.1 段）

- 新增 `src/js/main/mcp/schema.js`（字段白名单、旧 `args` 逗号字符串只读归一、`serverName` `[A-Za-z0-9_-]{1,32}` 唯一、保存校验）、`src/js/main/mcp/manager.js`（list/save/delete/set-enabled，删除/禁用清 `chat.mcpServerIds`，运行时状态内存表）、`src/js/main/mcp/probe.js`（探活薄转发）。
- `ipc.js` 新增全部 `handleTrusted`：`list-mcp-servers`（脱敏白名单）、`save-mcp-server`（字段白名单/校验 + `dialog.showMessageBox` 原生确认，展示 command+args+cwd、「本地命令将以你的用户权限运行，不经沙箱」，`defaultId/cancelId=1` 默认取消；无跳过开关）、`delete-mcp-server`、`set-mcp-server-enabled`（启用需确认）、`probe-mcp-server`（`{id}` 或草稿，**所有探活（草稿/禁用/已启用）都必须先经同一原生确认**，草稿仅内存不落盘，12s 超时 / 5s 关闭，仅返回 `{name}`，不返回 env/密钥）。`preload.js` 暴露对应 API。`command`/`cwd`/`args` 拒绝换行与 U+2028/U+2029 等控制字符，`cwd` 必须为存在的绝对目录并传给 `StdioClientTransport`。
- `index.html` + `src/js/mcp.js` 重写：设置页 MCP 管理（列表 名称/serverName/类型/command 摘要/启用开关/状态/编辑/删除/测试、添加编辑表单、测试连接、文案注明本地命令用户权限运行不经沙箱需确认）；聊天头部 `#agent-mcp-control` 按对话多选（仅启用服务器，写 `chat.mcpServerIds` + `saveChats`，已选数量 `#agent-mcp-count`，无可用提示，未知 id 过滤，不默认全选）。
- `mcpClient.getMcpTools`：不再按原始工具名全局去重（同服务器内重复保留首个+告警），返回 `errors`/`warnings` 按服务器诊断；单服务器连接失败继续其余服务器。`loop.js` 把每个失败发 `agent-notice{code:'mcp_server_unavailable', serverName}`，不再整批 `mcp_unavailable`；`mcpBridge` 用 `serverName` 命名空间并给 `displayArgs` 上加 `MAX_MCP_DISPLAY_ARGS_CHARS=4000` 限长。
- `mcpToolPolicy` 死字段清理：`store.js` DEFAULT/normalize 删除（旧存储值在 initStore 迁移时删）、`agent.js` AGENT_DEFAULT_SETTINGS 删除；`agent-m1-acceptance` 断言同步更新。
- `get-settings` 的 `mcpServers` 改为白名单脱敏（不含 env/headers 等未来字段）。

## 决策

- 未知 provider 字段选择「丢弃」而非整单拒绝（不阻塞旧设置保存）；非法已声明字段（protocol/name/endpoint 等）返回 `{ok:false, code}`；`apiKeyEnv` 一律拒绝（`api_key_env_forbidden`），环境变量后备留待 v2.2 凭据存储。
- 所有 MCP 探活一律原生确认（不区分草稿/已启用/已禁用），取消返回 `confirm_cancelled` 且不 spawn；`getMcpTools` 的 abort/异常路径关闭也受 `closeTimeoutMs` 预算约束，超时后移出 `activeMcpSessions`。
- `protocol` 缺省保持无字段（等同 openai-completions），仅接受显式 `openai-completions`。
- 本地命令原生确认对每次保存/首次启用都执行，无测试环境变量可跳过（测试直接 mock `dialog.showMessageBox`）；默认按钮为取消。
- 不实现 v2.2 的 Streamable HTTP、MCP 凭据存储、schema v2 字段（env/headers/timeout）等；仅 v2.1 §3.2 的 5 条。
- 状态（未测试/可用/不可用）仅主进程内存，重启后回到未测试。

## 测试

- 新增 `test/unit/mcp-v2.1.1.test.js`（5）；`test/unit/agent-phase-b-security.test.js` +6；`test/unit/agent-mcp-bridge.test.js` +1；`test/unit/agent-m1-acceptance.test.js` 更新 mcpToolPolicy 断言。
- 五条：`npm test` 30 套件 / 337 项；`npm run test:electron` passed 60；`npm run test:agent` main 48+3；`npm run test:stress` 7+1；`npm run test:agent-only` 24。

## 遗留

- 未新增 Electron 级 v2.1.1 新 E2E 用例（现有 24 项 agent-only 未扩；仅单测覆盖）。
- MCP 服务器状态不持久化（`list-mcp-servers` 返回的 status 重启变 unverified）。
- v2.2 项（HTTP transport、credentials env/headers、schema v2、跨 run manager）未做。
- UI 走查已修 U-04~U-09 与安全评审 V21 A1-A3 的改动保持。

## 安全评审 v2.1.1 修复（#W56）

对应报告：`docs/reviews/security-review-v2.1.1.md`（2 阻断 + 4 应修 + 4 建议）。

### 阻断
- **V211-B1**：`probe-mcp-server` / `test-mcp-server` 对所有探活（草稿、已禁用、已启用）先执行 `confirmMcpLocalCommand` 原生确认（展示完整 command/args/cwd、用户权限、不经沙箱、默认取消）；取消返回 `confirm_cancelled`，不调用 `probeMcpServer`、不 spawn。
- **V211-B2**：取消渲染层 `apiKeyEnv` 能力：`providerSchema` 拒绝任何非空 `apiKeyEnv`（`api_key_env_forbidden`）；`store.js` 移除环境变量后备；`get-settings` 不再返回 `apiKeyEnv` 且 `hasKey` 只看已存 key；`importProviders` 删除 `apiKeyEnv`；`save-settings` 对已有 provider 改 endpoint host 时，无论 `apiKey` 是 `__MASKED__`、空串还是省略，只要没有新明文 key 一律拒绝；`test-provider-connection`/`fetch-provider-models` 走 `resolveProviderRequest` 的已保存 endpoint 校验（草稿 key 仅本次请求）。

### 应修
- **V211-A1**：`mcp/schema.js` 拒绝 command/cwd/args 的 `[\u0000-\u001f\u007f\u2028\u2029]`；`cwd` 必须为存在的绝对目录；`mcpClient.js` 将 `cwd` 传给 `StdioClientTransport`；确认框对 command 用 `JSON.stringify` 转义展示。
- **V211-A2**：`getMcpTools` 的 catch/abort 路径改用 `closeWithTimeout(session, closeBudgetMs)`（probe 传入 `closeTimeoutMs`）；超时后从 `activeMcpSessions` 移除，探活在 12s + 关闭预算内返回。
- **V211-A3**：`save-settings` 读取旧 provider id 集合；同一保存中旧 id 消失且新 id 出现返回 `{ok:false, code:'provider_id_immutable'}`（先删后增允许）。
- **V211-A4**：`redactSecrets` 覆盖明文、`encodeURIComponent`、URLSearchParams（`+` 空格）、JSON 转义，按长度优先替换；`ipc.js` 改为先对完整文本脱敏再截断 500/800；`modelTransport.fetchRoundWithFallback` 对 `error.body/url/message` 脱敏；`loop.js` 的 `stream-error`、run JSONL `run-end.error`、`recordModelToolsUnsupported.message` 使用已解析 key 脱敏。

### 建议项（本轮顺手处理）
- **V211-S1**：`loop.displayArgsFor` 对 MCP 工具走 `boundMcpDisplayArgs`（≤4000），tool-call 事件与 run `tool-call` 记录的 args 使用截断版。
- **V211-S2**：`mcpBridge.boundMcpStructuredContent` 对 `structuredContent` 做 2MB 上限（超大返回 `_truncated` 摘要，不再原样透传）。
- **V211-S3**：`get-settings` 的 provider 字段按白名单过滤（不返回未知/历史字段）；`save-settings` 顶层仍保留既有设置键（未做全量顶层白名单，避免破坏 theme/skills 等旧键）。
- **V211-S4**：`export-providers-to-file` 已按 provider 白名单输出（不含 apiKey/apiKeyEnv/未知字段）；草稿 key 任意端点组合仍为既有基线行为，留待后续评审。
- 旧测试 mock 的 `mcpToolPolicy` 未全部清理（不影响运行）；`mcp/schema` 的 `normalizeMcpServers` 保留 `transport` 字段以兼容后续 schema v2。

### 测试
- 新增/更新：`agent-phase-b-security.test.js`（V211-A4 脱敏顺序、V211-B1 探活确认、apiKeyEnv 拒绝/id 不可变/换 host 清 key）、`mcp-v2.1.1.test.js`（cwd/控制字符、abort 关闭预算、redact 变体）、`agent-loop.test.js`（Agent stream-error/JSONL 脱敏）；测试工程师 `agent-v2.1.1-acceptance.test.js` 并行更新后全部通过。
- 五条：`npm test` 31 套件 / 363 项；`test:electron` 60；`test:agent` main 48+3；`test:stress` 7+1；`test:agent-only` 27。

## 独立验收低优先缺陷修复（#W58，2026-12-16）

对应报告：`docs/agent-v2.1.1-acceptance-report.md` §4.2。

- **旧数据 32 字符同名 serverName 去重**：`mcp/schema.js normalizeMcpServers` 去重改为 `base.slice(0, 32 - suffix.length) + suffix`（如 `a…_2`），保证截断后仍唯一且 ≤32；不丢服务器。
- **空白新服务器 id**：`validateMcpServerInput` 对新服务器收到 `id` 时，若 trim 后为空返回 `{ok:false, code:'invalid_id'}`；非空 renderer id 一律忽略，由主进程生成 `mcp-<hex>`；编辑仍使用 `existing.id`。
- **编辑态表单测试连接**：`src/js/mcp.js testMcpServerFromForm()` 去掉 `id` 后提交当前表单草稿（草稿仅内存、不落盘、仍经原生确认）；主进程 `probe-mcp-server` 也支持 `{id + 草稿字段}`：存在草稿字段时以已保存记录为缺省合并草稿并探测草稿（不更新已保存状态、不落盘），仅 `{id}` 时探测已保存配置；设置页列表行的「测试连接」仍保留为已保存配置测试。
- 测试：`test/unit/mcp-v2.1.1.test.js` +1、`test/unit/agent-phase-b-security.test.js` +1；五条最终 `npm test` 31 套件 / 365 项、`test:electron` 60、`test:agent` main 48+3、`test:stress` 7+1、`test:agent-only` 27。

## 安全复评剩余项修复（#W59，2026-12-16）

对应报告：`docs/reviews/security-review-v2.1.1.md` 第五节复评。

- **V211-A2-R（应修）**：`mcpClient.getMcpTools` 单服务器 connect/listTools 失败后的清理改为 `closeEntryWithTimeout(entry, closeBudgetMs)`（与 probe 的 `closeTimeoutMs` 共用预算），`transport.close()` 挂起也不会阻塞 probe/run；循环结束若无存活客户端则从 `activeMcpSessions` 移除空会话；失败服务器 entry 先从 `session.clients` 移除。
- **V211-R1（建议）**：草稿 probe 不再写 `runtimeStatus`（仅 `payload.id` 且无草稿字段的已保存服务器探测更新状态；W58 的 `savedRecordProbe` 已保证，本轮补测试断言）。
- **V211-R2（建议）**：`provider_id_immutable` 仅拒绝真正的改名（旧 id 消失且新增 id 的 `name` 相同且 endpoint 相同/缺省）；同单删除一个 provider 并新增无关 provider 允许。
- **V211-R3（建议）**：新增 `boundedJsonStringify`（`mcpBridge.js`），`mcpToolResultToText` 与 `boundMcpStructuredContent` 不再对超大 `structuredContent` 先完整 `JSON.stringify`；输出文本/摘要限制在 2MB 内并统计 `chars`。
- 测试：`test/unit/mcp-v2.1.1.test.js` +1（V211-A2-R）、`test/unit/agent-phase-b-security.test.js` +1（V211-R2；R1 断言加入草稿 probe 用例）、`test/unit/agent-mcp-bridge.test.js` +1（V211-R3）。五条最终：`npm test` 31 套件 / 368 项、`test:electron` 60、`test:agent` main 48+3、`test:stress` 7+1、`test:agent-only` 27。
