# chat-in-one v2.3 P1 实施记录：MCP 跨 run 连接复用 / 重连 / 工具刷新

- 日期：2026-12-20
- 基线：HEAD `a35a2b7`（v2.3.0 已发布）；依据 `docs/agent-v2.3-arch.md` §4.4/§4.5、`docs/agent-v2.2-mcp-external-dsh.md` §3.4、`docs/agent-v2.3-m2-notes.md` §5、`docs/agent-v2.3-acceptance-report.md` AC-22
- 范围：架构 §4.4 P1 —— 跨 run 连接池、空闲回收、配置变更卸载、有界重连退避、`tools/list_changed` 原子刷新
- 约束：未改 `package.json` version（仍 2.3.0）；未 git commit；测试前已清 `ELECTRON_RUN_AS_NODE`

## 1. 新增 / 修改

| 文件 | 改动 |
|---|---|
| `src/js/main/mcp/pool.js`（新增） | 跨 run 连接池：`acquire(servers, signal, options)` 按 `serverId` 复用连接（懒连接，首次选中时连接）；`getClient(id)` / `closeServer(id)` / `closeAll()` / `refreshTools(id)` / `subscribe(ids, listener)` / `getStatus(id)`；`serverKey()` 比较 transport/command/args/cwd/env/url/headers/超时，配置变化时先关旧连接再新建；空闲回收默认 5 分钟（`CHAT_IN_ONE_MCP_IDLE_TTL_MS`）；重连指数退避 500ms→30s、最多 10 次（`CHAT_IN_ONE_MCP_RECONNECT_BASE_MS/MAX_MS`），稳定 30s 后重置计数（`CHAT_IN_ONE_MCP_STABLE_RESET_MS`），重连期间保留最后工具列表、调用失败，预算耗尽置 `exhausted` 并注销工具；`notifications/tools/list_changed` → 50ms 防抖后 `listTools`，原子替换（`toolsSignature` 比较），失败保留旧代；工具集变化通知订阅者；凭据模板只在连接时由 `mcpTransport` 在主进程解析，池按 `serverId` 隔离，不跨 server 共享 client/secrets |
| `src/js/main/mcpClient.js` | `getMcpTools` 改为走连接池（返回 `{tools, session, errors, warnings}`，`session.pooled=true`，`session.close()` 只释放订阅）；原 run 级逻辑保留为 `getMcpToolsOneShot` 供 `probeMcpServer` 与回退；`cleanupMcpClients` 额外 `mcpPool.closeAll()`（app 退出）；导出 `pool`、`getMcpToolsOneShot` |
| `src/js/main/agent/tools/mcpBridge.js` | `execute` 支持池化 session：每次调用用 `session.getClient(serverId)`/`getSecrets(serverId)` 取当前连接（重连后无需重建定义）；`createMcpBridge` 透传 `onToolsChanged`；`close()` 对池化 session 只释放订阅、不关连接；一次性 session 仍 `closeMcpSession` |
| `src/js/main/agent/loop.js` | `createMcpBridge` 传 `onToolsChanged`：每个 server 一次 `mcp_tools_changed` notice + run 记录（提示下一次任务生效）；MCP 相关改动仅此一处 |
| `src/js/main/mcp/manager.js` | `saveMcpServer`/`deleteMcpServer`/`setMcpServerEnabled(false)` 关闭对应池连接；`saveMcpCredentials`/`clearMcpCredential` 关闭引用该凭据的池连接（用池内最后连接配置判断引用，避免凭据改名后漏关）；`closePooledServer` best-effort 异步 |
| `test/unit/mcp-pool.test.js`（新增） | 15 项：跨 run 复用（connect/listTools 各 1 次）、池化 session 每次取当前 client、配置变化替换连接、不同 server 隔离、bridge.close 只释放订阅；断线重连恢复工具、重连失败退避并耗尽预算（工具注销）；空闲 TTL 回收、delete/disable/save/cleanup 关闭；`tools/list_changed` 原子替换与订阅通知、刷新失败保留旧代、关闭后不再通知 |
| `test/unit/agent-v2.3-acceptance.test.js` | AC-22 从「实现缺失」改为验证池已交付（`acquire/closeServer/closeAll/refreshTools`、`list_changed`/`reconnect` 源码、mcpClient 接入） |
| `test/electron/agent-loop.cjs` | `waitMcpProcessExit` 按新语义调整：跨 run 复用期间假 MCP 进程应保活（连接池），随后 `cleanupMcpClients()`（同 app 退出）再断言进程退出——原断言假设 run 结束即关闭 |

## 2. 行为变化（有意为之）

- MCP 服务器连接不再在每次 run 的 `finally` 关闭，而是保留到空闲 TTL（5 分钟）/配置变更/禁用/删除/凭据变更/应用退出；同一对话连续两次任务只 spawn/initialize 一次。
- `agent-loop.cjs` 的 `a4:*` 场景相应改为「run 结束进程仍存活 → 池关闭后退出」。
- 原有 `test/unit/agent-v2-acceptance.test.js` 的 MCP mock（mock `getMcpTools` + 假 session）保持不变：`createMcpBridge` 对非池化 session 仍调用 `closeMcpSession`，断言不回归。

## 3. 安全边界核对

- 凭据只在主进程 `mcp/transport` 解析（`${credential:NAME}`）；池只保存 `secrets` 用于结果脱敏，不写盘、不进渲染层。
- 连接按 `serverId` 隔离，`serverKey` 包含 env/headers/url 等，配置变化即关旧建新；不跨 server 共享 client。
- HTTP 跨源重定向仍由 `mcp/transport.createGuardedFetch` 拒绝（未改动）；stdio 环境仍为 SDK 安全白名单 + 显式 env。
- 重连失败/超时/隔离错误码沿用 `MCP_*`；`full-auto` 不覆盖 MCP、`readonly` 拒绝、2MB 结果上限、4000 字符 displayArgs 均未改动。

## 4. 测试结果

| 项 | 结果 |
|---|---|
| `npx jest test/unit/mcp-pool.test.js --runInBand` | 15/15 通过 |
| `npx jest --ci --runInBand`（全量） | **55 套件 / 774 项全部通过**（原 54/759，+1 套件 +15 项） |
| `npx electron test/electron/agent-external.cjs`（test:external） | 13/13 通过 |
| `npx electron test/electron/agent-loop.cjs`（test:agent） | main 41 + crash + verify 3 全过 |
| `npx electron test/electron/renderer-smoke.cjs`（test:electron） | 60 通过 |
| `npx electron test/electron/long-text-stress.cjs` | 7/7 通过 |
| `npx electron test/electron/agent-stress.cjs` | 1/1 通过 |
| `npx electron test/electron/agent-only.cjs` | 27/27 通过 |

## 5. 遗留 / 说明

1. **工具刷新对新定义生效时机**：池内工具列表已原子替换（`generation++`）并通知订阅者（run 内 `mcp_tools_changed` notice）；当前 run 已构建的 tool definitions 不重建，下一次任务使用新列表（架构 §4.4 未要求 mid-run 重建，按最小改动实现）。
2. **`test/electron/agent-loop.cjs` 的 a4 断言已按池语义调整**（run 结束不关进程，池关闭才关）；这是行为变化带来的必要测试更新，需在合并时知会测试工程师。
3. **重连期间工具列表保留**：池在 `reconnecting` 时仍返回最后工具列表，但 `session.getClient` 返回 null，调用会得到 `MCP_SERVER_UNAVAILABLE`（调用失败而非崩溃）；`exhausted` 后工具注销，需重启应用或重新启用服务器恢复（`setMcpServerEnabled` 关闭池条目后重新启用会重新懒连接）。
4. 未做：MCP resource/prompt 消费、服务器 instructions 注入、跨 run 连接复用的渲染层状态显示（架构 §4.4 后置项）。
5. 未改 `package.json` version；未 git commit；`docs/agent-v2.3-acceptance-report.md` 的 AC-22 行仍为「未验证」，需验收方更新为「通过」。
