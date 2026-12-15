# Agent M1 独立验收测试报告

- 报告时间：2026-12-14 22:20（Asia/Shanghai）
- 测试对象：chat-in-one v1.2.5 工作区（含并行落地的 Agent M1 实现）
- 依据：`docs/agent-mode-prd-v1.md`、`docs/agent-upgrade-plan.md` §8 M1、§9 测试策略、§10.2 裁决、附录 B
- 测试约束：未修改 `src/` 源码；未修改客户端开发负责的 `test/unit/agent-*.test.js`（截至快照仓库中仅存在本报告的 `agent-m1-acceptance.test.js`）；未修改 `package.json`；未 git commit。

## 1. 新增测试文件

| 文件 | 说明 |
|---|---|
| `test/electron/agent-loop.cjs` | 真实 Electron 链路验收：隐藏 BrowserWindow 加载真实 `index.html` + 真实 `preload.js` + `setupIpcHandlers()` + 临时 userData + 临时工作区 + 127.0.0.1 回环 HTTP 夹具。分三个独立 Electron 进程（`main` / `crash` / `verify`）模拟强制退出与重启。若继承 `ELECTRON_RUN_AS_NODE=1`，脚本自动清除该变量并以 Electron 模式重启自身。 |
| `test/unit/agent-m1-acceptance.test.js` | 独立验收（Jest）：真实 `initStore`(SimpleStore)+真实回环网络+真实主进程 IPC handler 注册；按 PRD 验收口径覆盖旧数据兼容、普通聊天不回归、未选/伪造工作区、只读工具自动执行与越界拒绝、≥5 步任务、IPC 安全。 |

失败分类约定：未实现模块/通道以 `[未实现]` 报错；计划接口不符以 `[接口不符]` 报错；行为违反验收点以断言失败 `[FAIL]` 输出。

## 2. 本次运行结果

环境：Windows 11 10.0.26300 x64，Node v24.13.0，Electron 43.2.0，Jest 30.3.0；全部本地回环夹具，无外网。

| 命令 | 退出码 | 结果 | 耗时（墙钟） |
|---|---|---|---|
| `npm run test:agent` | 0 | main 阶段 12 项检查全通过；crash 阶段强制退出成功；verify 阶段重启后 `listAgentRuns({status:'interrupted'})` 通过 | 6.12s |
| `npx jest test/unit/agent-m1-acceptance.test.js --runInBand` | 0 | 7/7 通过（0 失败） | 0.75s |
| `npm test -- --ci` | 0 | 13 suites / 138 tests 全通过（基线 131 + 新增验收 7） | 2.39s（Jest 1.386s） |
| `npm run test:electron` | 0 | 原 smoke 61 项检查全通过（无回归） | 3.36s |
| `npm run test:stress` | 0 | 8/8 通过，最大输入/输出 5,000,000 字符（无回归） | 26.04s |

`npm run test:agent` 的 12 项检查：`multi:terminal`、`multi:request-body`、`multi:events-text-seq`、`multi:run-jsonl`、`maxsteps`、`cancel-stream`、`paths`、`ssrf-blocked`、`fetch-allowed`、`cancel-tool`、`ui-real-renderer`、`no-leaks`。

分类结论：最终快照 **通过 100%，未实现 0，接口不符 0，违反设计/PRD 0**。过程记录：在客户端开发刚落地主进程模块前首次运行 Jest 验收时，5 项因缺少 `src/js/main/agent/loop.js` 以 `[未实现]` 失败；实现落地后复跑全部通过（另修正了 2 处测试自身选择器/找消息错误，非产品缺陷）。

## 3. 与 §8 M1 验收点/PRD 验收标准的映射

### 3.1 `test/electron/agent-loop.cjs`（真实链路）

- **多步脚本** `[read_file → list_dir+grep 并行 → 最终文本]`：断言恰好 3 次模型请求；每次请求体不含 `stream`/`stream_options` 和 `max_tokens`/`max_completion_tokens`/`max_output_tokens`；带 `tools`（含 `read_file/list_dir/grep/fetch_url`）且 `tool_choice='auto'`；第 2 次请求按 `tool_call_id=call_read_1` 回填工具消息；第 3 次请求按原顺序回填 `call_read_1/call_list_2/call_grep_2`；流式拼接文本与预期逐字符相等；返回事件 `seq` 严格递增；工具结果事件状态均为 `ok`。
- **持久化**：run JSONL 首行 `run-header`（runId/chatId/mode/workspace/maxSteps），含 step-start/assistant/tool-call/tool-result/step-end 记录；最终回答全文落盘；`run-end{status:'completed'}`；`index.json` 状态同步；run 文件不含 API Key。
- **步数上限**：`agent:{maxSteps:2}` 时仅 2 次模型请求；第 2 步工具调用状态 `skipped`、无 `agent-tool-start`、无 ok/error/cancelled 等执行结果；JSONL 亦记录 `skipped`；终态 `stream-end.agentStatus='max_steps'`；`run-end.status='max_steps'`。
- **取消**：模型流式过程中 `stopStream` → `stream-end{cancelled:true}`、无 `stream-error`、已生成部分文本保留、之后无新模型请求、run JSONL 终态 `cancelled`、服务端连接关闭；工具执行中（`fetch_url` 慢请求）`stopStream` → 3s 内终止、`agent-tool-result.status='cancelled'`、无后续模型请求、无泄漏连接；结束后 `activeStreamControllers` 为空。
- **路径边界**：`read_file` 对 `../outside/secret.txt`、工作区外绝对路径、workspace 内指向工作区外的目录 junction 均返回 `error` 且不泄漏外部内容；工作区内 `README.md` 正常返回；run 不被越界错误终止，最终 `completed`。
- **fetch_url SSRF**：`allowPrivateNetworkFetch=false` 时 `127.0.0.1`、`localhost`、`[::1]`（IPv6 回环）、`file://`、带用户名密码 URL 全部拒绝，夹具服务器 `/private-page` 命中数为 0；切到 `allowPrivateNetworkFetch=true` 后可抓取本地 `/public-page`，返回文本含 `PUBLIC-MARKER-42` 且去除 `<script>` 内容。
- **模拟重启**：`crash` 阶段在 run 进行中强制 `app.exit(0)`（未调用 stop）；`verify` 阶段新 Electron 进程执行 `initStore()` + `session.markInterruptedRuns()`（对应 `main.js` 启动顺序）后，`window.api.listAgentRuns({status:'interrupted'})` 返回该 run 且状态 `interrupted`；JSONL 追加 `run-end{status:'interrupted'}`，`index.json` 同步。
- **真实渲染层路径**（补充）：通过真实 `createNewChat()`/`sendMessage()` 发送 Agent 请求，验证 2 次模型请求、工具结果回填、`assistant.mode='agent'`、`assistant.agent` 摘要含 runId/状态/≥2 步/read_file 成功步骤、DOM 存在 `.agent-step` 与 `.agent-tool-card`（含标题“读取文件”）、最终文本与控件恢复，以及 `saveChats` 把摘要写入主进程 store。
- 其他：渲染进程无未捕获 JS 错误；`addAgentWorkspace` 经原生 dialog 桩添加并持久化到 `agentWorkspaces`。

### 3.2 `test/unit/agent-m1-acceptance.test.js`（PRD 独立验收）

1. **旧数据/默认值迁移**：`settings.agent` 缺失时补齐 `version:1/maxSteps:20/maxToolCallsPerStep:16/commandTimeoutMs:60000/fetchTimeoutMs:20000/toolResultMaxChars:24000/allowPrivateNetworkFetch:false/mcpToolPolicy:'ask'`；顶层 `agentWorkspaces/agentModelSupport` 补齐；已有值（theme/systemPrompt/provider/chats）不被改写；二次初始化保留用户 `agent` 值且只补缺失键。
2. **PRD AC1**：未带 `mode` 的请求仍走原聊天路径：1 次模型请求、无 `tools`/`tool_choice`、无任何 agent 事件、文本完整、无 `agentStatus`。
3. **PRD AC2**：未选工作区时模型调用 `read_file`：会话继续到 `completed`，工具结果回错给模型，越界/未选原因同时出现在 `agent-tool-result` 事件中。
4. **PRD AC3**：有工作区时只读 `grep` 自动执行且无审批事件；越界 `read_file` 被拒，原因同时出现在用户可见事件与下一轮模型 transcript；工作区内 grep 命中正常。
5. **PRD AC5**：需要 5 步工具的任务连续执行到最终回答（6 次模型请求），每轮按序回填累计工具结果，5 个工具结果均 `ok`，最终文本完整。
6. **信任边界**：渲染层额外传入 `workspacePath`/`workspace.path` 指向外部目录时，不能读取外部文件（无内容泄漏；工具报错）。
7. **IPC 安全**：`get-agent-run`/`get-agent-tool-result` 拒绝 `../../package.json`、`..\..\package.json`、`/etc/passwd`、空串等 runId，不泄漏 package.json 内容；非主框架 sender 调用被 `Blocked IPC` 拒绝。

## 4. 产品级缺陷清单

**未发现未修复的阻断性产品级缺陷。** 上述全部验收场景在最终实现上通过。

过程观察（非遗留缺陷，供后续回归注意）：

- 早期集成快照中 `agent/loop.js` 曾按事件名分通道发送、而 `preload.js` 的 `onAgentEvent` 只监听 `agent-event`，事件链路会断开；客户端开发随后在 `agent/events.js` 统一包装为 `agent-event` + `type` 后修复，本次最终回归通过。后续改动请保持该单通道约定。
- 测试环境噪声：Jest 中 `initStore()` 因无 `--experimental-vm-modules` 回退 SimpleStore 会打印两次 `console.warn`，属预期回退，不影响结果。

## 5. 未覆盖 / 后续建议

- 客户端开发负责的 `test/unit/agent-loop.test.js`、`agent-tools.test.js`、`agent-permissions.test.js`、`agent-session.test.js`、`agent-context.test.js`、`agent-compat.test.js` 截至本报告快照尚未出现在仓库（非本任务修改范围），建议与本次验收并行补齐；本报告的 7 项验收不重复其模块级单测口径。
- M1 之外（M2–M4）的审批允许/拒绝/会话授权、写工具/命令、MCP 进入 Agent、恢复续跑、AGENTS.md/预算裁剪、降级重试等不在本次自动化覆盖范围。
- 手工/视觉项未自动覆盖：工作区弹窗交互、Agent 与对比模式互斥 UI、深浅主题、步骤折叠浏览、真实服务商手工矩阵。
