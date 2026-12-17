# chat-in-one v2.2 M1 真实 Codex 冒烟报告

- 日期：2026-12-18
- 项目：`D:\Program\Compiler\GitFile\chat-in-one`（基线 HEAD `be67975`，工作区未提交）
- 环境：Windows 10.0.26300 x64；`codex-cli 0.147.0`（`D:\Program\Web\nodejs\node_global\codex.cmd` → `node_modules\@openai\codex\bin\codex.js` → 平台原生 `codex.exe`）；Node v24.13.0；Electron 由仓库 `node_modules/.bin/electron` 提供
- 方式：Electron 主进程冒烟脚本（临时 `userData` / 工作区 / `CODEX_HOME`，不触碰用户 `~/.codex` 与用户数据），走真实 `src/js/main/agent/external/*` 与真实 IPC handler（`probe-external-backend` / `test-external-engine` / `list-external-backends` / `get-settings`）
- 结果文档：本文件（`docs/agent-v2.2-m1-smoke-report.md`）

## 0. 一句话结论

真实 `codex app-server 0.147.0` 的进程、JSONL 协议、`initialize` / `thread/start` / `thread/resume` / `turn/start` / `turn/interrupt` / 文本 delta 流 / 取消 / 崩溃 / 审批请求全部跑通；期间修掉 2 个真实协议 bug（`turn/start` 的 `sandboxPolicy` 形状、`turn/interrupt` 缺 `turnId`），并按 PRD §2.3/§14 把外部权限**收成只读**。**`standard` 档暂不开放**：真实 Codex 在 `read-only + on-request` 下只读命令直接执行、写操作被沙箱拒绝、只有显式提权（`sandbox_permissions=require_escalated`）才会发 `item/commandExecution/requestApproval`，而 M1（L1）没有审批桥只能 fail-closed 拒绝——开放标准档等于让用户看到「已自动拒绝」而没有任何可用审批。等 M2 审批桥落地并复测后再开放。

## 1. 环境与认证说明（重要）

1. `codex login status` 返回 **Not logged in**，`~/.codex/auth.json` 不存在；本机认证来自用户级环境变量 `OPENAI_API_KEY` / `CODEX_API_KEY`（值未打印）与 `OPENAI_BASE_URL=https://new.sharedchat.cc/codex`。
2. 按架构安全约束，外部子进程**不继承** `OPENAI_API_KEY` / `CODEX_API_KEY`（`processHost.buildMinimalEnvironment` 白名单），所以默认环境下真实 codex 处于未登录态。
3. 为完成冒烟，使用**临时 `CODEX_HOME`**（`%TEMP%\cio-smoke\codex-home`）：
   - `codex login --with-api-key`（从用户级 env 读 key，不落盘到聊天/日志，只写入临时 `auth.json`）；
   - `config.toml` 复制用户配置并去掉 `notify` 行（避免触发用户的通知脚本），其余不变；
   - 用户 `~/.codex` 全程未改动；冒烟结束可删除临时目录。
4. 真实中转站对 `turn/start` 返回 **403「您当前没有可用的 Codex 订阅额度或余额」**（`wss://new.sharedchat.cc/codex/responses` 先 200/61 再 403），所以**模型文本无法由真实服务产出**。为验证 codex 的协议/流式/中断/审批路径，在临时 `CODEX_HOME` 的 `config.toml` 里配置了一个**本机 `127.0.0.1` Responses 桩**作为 `model_provider`（`wire_api=responses`、`supports_websockets=false`、`requires_openai_auth=true`），由真实 `codex app-server` 进程发请求、解析 SSE、生成 `item/agentMessage/delta` 与 `turn/completed`。
   - **这意味着**：codex 进程、协议、线程、取消、审批请求、沙箱行为都是真实的；**模型输出内容**来自本机桩（不是真实模型），真实模型质量/真实审批弹窗文案未验证。
5. 冒烟脚本位置：`%TEMP%\cio-smoke\smoke-real.cjs`（临时脚本，未入库），桩：`%TEMP%\cio-smoke\stub-responses.cjs`。

## 2. 逐项验证结论

| # | 验证项 | 结论 | 证据 |
|---|---|---|---|
| 1 | `probe-external-backend` 发现真实 codex 并解析版本 | ✅ 通过 | `probeExternalBackend('codex-cli')` → `{available:true, version:'0.147.0', minVersion:'0.147.0', reason:null, level:'l1'}`；`discoverExecutable` 从 `PATH` 找到 `codex.CMD`；`list-external-backends` / `probe-external-backend` / `get-settings` 返回值均不含可执行路径 |
| 2 | `test-external-engine` 通过（`initialize` 握手） | ✅ 通过 | 真实 IPC handler → `{ok:true, available:true, version:'0.147.0', stage:'initialize'}`；`initialize` 返回 `userAgent:'chat-in-one/0.147.0 (Windows 10.0.26300; x86_64) unknown (chat-in-one; 2.2.0)'`、`codexHome`、`platformOs:'windows'` |
| 3 | 只读档发消息：文本流式输出正常 | ✅ 通过（模型为本地桩） | 真实 `codex app-server`：`thread/start` → `turn/start` → `item/started(agentMessage)` → 5 个 `item/agentMessage/delta` → `item/completed` → `turn/completed{status:'completed'}`；chat-in-one 侧 `stream-chunk` 拼出 `SMOKE_OK from local stub.`，终态 `stream-end{agentStatus:'completed', backend:'codex-cli'}`，run header `external.threadId` 已写 |
| 4 | 可停止 | ✅ 通过 | 慢任务（250ms/delta）输出首个 `stream-chunk` 后调用 `stopStream` → `turn/interrupt{threadId,turnId}` 被真实 codex 接受（`{}`）→ `stream-end{cancelled:true, agentStatus:'cancelled'}`；`turn/interrupt` 后 codex 发 `turn/completed{status:'interrupted'}` |
| 5 | 退出码 / 终态正确 | ✅ 通过 | 正常结束 `stream-end{completed}`；崩溃（假引擎 `crash` 场景）`stream-error{external_process_exited}` + 回退条；坏路径 `stream-error{external_unavailable}`（`外部引擎不可用：not_found`）；真实 codex 进程在正常/取消后 `exitInfo.code=0` |
| 6 | 外部模式禁用 full-auto | ✅ 通过 | 请求 `permissionMode:'full-auto'` → 主进程强制收成 `readonly` + `external_full_auto_unsupported` notice；`agent-run-start.permissionMode='readonly'`；`thread/start` 收到 `approvalPolicy:'never', sandbox:'read-only'` |
| 7 | 失败回退（坏路径） | ✅ 通过 | 把 `executablePath` 改到不存在的路径 → `probe` 报 `not_found`，run 以 `stream-error{code:'external_unavailable', error:'外部引擎不可用：not_found'}` 结束，不 spawn 任何进程；渲染层「改用自带 Agent 重试」在 Electron E2E 中验证（删失败用户+助手消息、切回 builtin、回填输入框、不自动重发） |
| 8 | `standard` 权限映射能否真实触发审批 | ⚠️ 部分通过 → **暂不开放** | 见 §3 |
| 9 | 线程恢复（`thread/resume`） | ✅ 通过 | 同一对话第二个 run（新进程）`findPreviousThread` 取到 run header 的 `external.threadId`，真实 codex `thread/resume` 成功，`startedWith:'thread/resume'`，threadId 不变 |
| 10 | 并发 / 退出清理（B1 修复） | ✅ 通过（单测） | `shutdownAgentRuns` 现在等待外部 shutdown hook（直接 `killTree` 进程树，受 1.5s 预算约束）；`test/unit/agent-v2.2-m1-acceptance.test.js` 新增「B1 退出」用例通过 |

## 3. `standard` 档实测细节（结论：暂不开放）

真实 codex 0.147.0，`thread/start` + `turn/start` 均传 `sandbox:'read-only'` / `sandboxPolicy:{type:'readOnly'}`、`approvalPolicy:'on-request'`：

1. **只读命令**（`echo stub-cmd`）：codex 在只读沙箱内**直接执行**（`item/completed status:'completed' exitCode:0`），**没有**发审批请求。→ 符合架构 §3.6 的预期（部分只读命令自动执行），但说明「标准」档并不等于「每条命令都先问」。
2. **写文件命令**（`Set-Content -Path codex-smoke-write.txt ...`）：codex 在只读沙箱内**直接失败**（`exitCode:1`，PowerShell 报「对路径的访问被拒绝」），**没有**发审批请求（模型没有请求提权）。→ 写操作被沙箱挡住，但用户看到的是失败而不是审批。
3. **显式提权命令**（模型调用 `shell_command` 时带 `sandbox_permissions:'require_escalated'` + `justification`）：codex 发出 **`item/commandExecution/requestApproval`**（含 `threadId/turnId/itemId/command/cwd/reason/commandActions`）；L1 的 `onServerRequest` 按设计返回 JSON-RPC `-32601` fail-closed → codex 将该项标为 `declined`（`approval request failed`），turn 继续并完成。→ **审批请求协议在真实 Codex 上是通的**（字段与架构 §3.5 描述一致，`availableDecisions` 等字段存在），但 M1 没有审批桥，用户无法点「允许一次」。

**结论**：`standard` 档的「写/命令必弹审批卡」承诺在 M1 无法兑现（没有审批桥，请求只能被自动拒绝）。按 PRD §2.3/§14「冒烟未通过前只开放只读」，本次把 `backendRegistry.permissionModes` 收成 `['readonly']`，`run.js` 把 `standard` 请求降为 `readonly` 并发 `external_mode_downgraded` notice；渲染层 `chat.js` / `agent.js` 外部分支固定发 `permissionMode:'readonly'`，`agentUi.js` 在外部对话禁用「标准」与「全自动」两项并标「待验证」。M2 落地审批桥并复测上述 3 条后，再把 `permissionModes` 恢复为 `['readonly','standard']`。

## 4. 冒烟期间发现并修复的缺陷

1. **`turn/start` 的 `sandboxPolicy` 形状错误**（真实 codex 每次 run 都会 `-32600`）：原代码传字符串 `'read-only'`；codex 0.147.0 schema 要求内部标签对象 `{type:'readOnly'}`。修复：`backendRegistry.codexPolicyFor()` 同时返回 `sandbox`（字符串，给 `thread/start`）与 `sandboxPolicy:{type:'readOnly'}`（给 `turn/start`）；`run.js` 改传 `policy.sandboxPolicy`。
2. **`turn/interrupt` 缺 `turnId`**：codex 要求 `{threadId, turnId}`，原代码只传 `threadId`。修复：`run.js` 记录 `turn/start` 响应与 `turn/started` 通知里的 `turn.id`，取消时传 `{threadId, turnId}`；无 `turnId` 时不再调用 interrupt（直接走关闭进程）。
3. **`startedWith` 不精确**（handoff P2-6）：`resume` 失败回退 `thread/start` 后 header 仍记 `thread/resume`。修复：回退时改为 `thread/start`。
4. **退出时不等待外部子进程**（安全评审 B1）：`shutdownAgentRuns` 只等内置 runs，外部 hook 仅 `abort()`。修复：外部 shutdown hook 直接关闭协议客户端并 `killTree` 进程树并返回 Promise；`shutdownAgentRuns` 将其纳入同一超时预算等待。
5. **`standard` 档已开放但审批桥未做**（验收 B1 / PRD §2.3）：修复为只收只读（见 §3）。

## 5. 未验证 / 未覆盖

1. **真实模型输出**：中转站 403 无额度，文本来自本机 Responses 桩；真实模型质量、真实 Codex 的 reasoning/delta 形态未验证。
2. **真实模型自发提权审批**：审批请求是用桩让模型显式 `require_escalated` 触发的；真实模型在什么情况下会请求提权、是否每次写/命令都会请求，未验证。
3. **文件变更审批（`item/fileChange/requestApproval`）**：未触发（真实 codex 写文件被沙箱拒绝，没有走审批）；M2 审批桥时需要另测。
4. **`chat.externalThreads` 的 chat 级缓存**：仍只预留，未写入/未展示（以 run header 为权威）。
5. **打包版**：未在 `electron-builder` 产物中跑真实 codex（`CHAT_IN_ONE_CODEX_BIN` 打包版限制、`codex.exe` 原生可执行文件优先策略未在包内验证）。
6. **Windows 沙箱提权**：本机 `~/.codex/config.toml` 有 `[windows] sandbox = "elevated"`；临时 `CODEX_HOME` 复制了该配置，但未单独验证不同沙箱配置下的行为差异。
7. **Electron 真实链路 E2E**（`test/electron/agent-external.cjs`）用的是假引擎，不依赖真实 codex；真实 codex 的完整 UI 链路（设置页点击、徽标切换）未在真实窗口里手工走查。

## 6. 复现步骤（摘要）

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:CODEX_HOME = "$env:TEMP\cio-smoke\codex-home"   # 临时 CODEX_HOME（已登录 + 指向本机桩）
cd D:\Program\Compiler\GitFile\chat-in-one
# 启动本机 Responses 桩（text 模式）后：
.\node_modules\.bin\electron.cmd "$env:TEMP\cio-smoke\smoke-real.cjs" "D:\Program\Web\nodejs\node_global\codex.cmd" readonly
```

- `smoke-real.cjs` 依次跑：`probe-real-codex`、`test-external-engine-initialize`（真实 IPC handler）、`run-<mode>`。
- 模式：`readonly`、`standard`（应降为只读 + `external_mode_downgraded`）、`full-auto`（应降为只读 + `external_full_auto_unsupported`）、`stop`、`fallback`（坏路径）、`resume`（第二轮 `thread/resume`）。
- 本机桩 `stub-responses.cjs` 支持 `STUB_MODE=text|shell`、`STUB_ESCALATE=1`（发 `require_escalated`）、`STUB_TEXT`、`STUB_COMMAND`、`STUB_LOG`。
