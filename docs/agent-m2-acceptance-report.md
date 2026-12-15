# Agent M2 真实链路验收测试报告

- 报告时间：2026-12-14 22:41（Asia/Shanghai）
- 测试对象：chat-in-one v1.2.5 工作区（M1 + M2 实现快照，含 write/edit/command 工具、审批弹窗与完整卡片 UI）
- 依据：`docs/agent-decisions-v1.md`、`docs/ui-agent-mode-spec.md`（稳定选择器与 M2 DOM）、`docs/reviews/security-review.md`、`docs/reviews/agent-review.md` M2 相关项、`docs/agent-upgrade-plan.md` §8 M2
- 约束：未修改 `src/` 源码；未修改 `package.json`；未修改客户端开发负责的 `test/unit/agent-*.test.js`；未 git commit。

## 1. 本次变更的测试文件

| 文件 | 变更 |
|---|---|
| `test/electron/agent-loop.cjs` | 扩展 M1 断言（串行工具、最终回答与旁白分离、无工作区、needs_user、tool_call_id 配对、Agent 请求不含搜索提示/mcpServerIds）；新增 9 组 M2 真实链路场景；crash/verify 阶段增加“审批挂起时崩溃重启”验证；实现未落地或失败时输出 `[NOT_IMPLEMENTED]` / `[FAIL]` 分类并继续执行后续场景。若继承 `ELECTRON_RUN_AS_NODE=1` 会自动清除并重启自身。 |
| `test/unit/agent-m1-acceptance.test.js` | AC2 断言改为精确校验 `error.code === 'workspace_required'`（含事件与工具消息）。 |
| `test/unit/agent-m2-acceptance.test.js`（新增） | 独立验收：`save-settings` 只能改 `maxSteps`（1–50 夹取），渲染层不能改写 Agent 安全/上限字段或主进程独占 key；审批响应 IPC 受信任守卫、只接受 `allow_once|deny`，无挂起/非法/缺失标识/过期响应均失败。 |

## 2. 最终运行结果（22:41 快照，含 22:40 最新 UI 更新）

环境：Windows 11 10.0.26300 x64，Node v24.13.0，Electron 43.2.0，Jest 30.3.0；全部回环本地夹具，无外网。

| 命令 | 退出码 | 结果 | 耗时（墙钟） |
|---|---|---|---|
| `npm run test:agent` | 0 | main 阶段 24 项检查全通过；crash 阶段两个 run（流式中 + 待审批）强制退出；verify 阶段 3 项检查通过（interrupted + 旧审批失效 + 未自动执行） | 16.45s |
| `npm test -- --ci` | 0 | 20 suites / 213 tests 全通过（含本任务 9 个验收用例及客户端开发新增单测） | 9.38s（Jest 7.192s） |
| `npm run test:electron` | 0 | 原 smoke 61 项检查全通过（无回归） | 4.65s |
| `npm run test:stress` | 0 | 8/8 通过，最大输入/输出 5,000,000 字符（无回归） | 23.54s |
| `npx jest test/unit/agent-m1-acceptance.test.js test/unit/agent-m2-acceptance.test.js --runInBand` | 0 | 9/9 通过（M1 7 + M2 2） | 2.78s |

**最终分类：通过 100%；`notImplemented` 0；`failures` 0。** 客户端开发与 UI 工程师的 M2 实现与本次测试编写并行落地；最终快照（含 22:40 最新的 `filesystem.js`/`agent.js`/`agentUi.js`/`index.html`）复跑全绿。

## 3. 覆盖对照

### 3.1 M1 裁决更新与补充覆盖

- **工具串行（裁决 §3）**：夹具仍为 `[read_file → list_dir + grep → 最终文本]` 3 次模型请求；断言事件严格为 `start(list_dir) → result(list_dir) → start(grep) → result(grep)`，无并行重叠，结果按原 `tool_calls` 顺序回填。
- **未选工作区（裁决 §4 / PRD AC2）**：无工作区仍可发送并完成 2 次模型请求；工具消息与事件错误码均为 `workspace_required`，run 最终 `completed`，不触发审批。
- **连续失败暂停（裁决 §6 / PRD AC7）**：`read_file` 对同一缺失文件连续失败 3 次（第 3 步还带第 4 个调用）→ 终态 `needs_user`、`agent-paused{tool:'read_file',count:3}`、仅 3 次模型请求、第 4 个调用 `skipped/not_executed` 且无 `agent-tool-start`、JSONL `run-end=needs_user`。
- **tool_call_id 配对（裁决 §3）**：对多步完成、max_steps、取消工具、暂停、审批各场景，用真实 `RunStore.buildTranscript()` 校验每个 assistant `tool_calls[].id` 有且仅有 1 条 `role:'tool'` 结果（缺失结果由 `skipped_max_steps` / `not_executed` 等合成）；完成场景同时在下一轮模型请求体中校验。
- **Agent 模式请求体（裁决 §9）**：真实 UI 发送路径（`enableSearch=true` 且设置假 MCP 服务器/勾选）下，渲染层 IPC 载荷不含 `mcpServerIds` 字段；模型 system 消息不含 `Web Search is ENABLED` / `[System Nudge`。
- **旁白与最终回答分离（裁决 §7）**：中间步骤模型文本保留在 assistant tool_calls 消息、run JSONL 与流式展示中；`stream-end.finalText`、聊天消息 `content.content`（以及 `.agent-answer` 文本）只包含最终回答，不含步骤旁白；JSONL assistant 记录同时保留旁白与最终回答。

### 3.2 M2 场景（`test/electron/agent-loop.cjs`）

| 检查名 | 覆盖内容 |
|---|---|
| `m2:approval-allow-once` | 通过真实弹窗点击 `.agent-approval-allow`：弹窗字段（工具/操作类型/路径/绝对路径/预期影响/diff 统计/待确认计数/无“本对话允许”按钮）、点击遮罩与 Esc 不可关闭；允许后文件内容精确正确、`m2/` 新增项只有目标文件且无 `.chat-in-one-*.tmp` 残留；审批事件与工具结果 diff 均为 `additions=2,deletions=0`；JSONL 含唯一 `approval-decision=allow_once` 与 1 次 `tool-start`；tool_call_id 配对；卡片状态 `ok` 且展示 `purpose`。 |
| `m2:approval-deny` | 点击 `.agent-approval-deny`：无文件副作用；下一轮请求回填 `permission_denied` 工具消息；事件 `approval-resolved deny` + `tool-result denied`；无 `tool-start`；模型继续并完成；JSONL 记录 deny；卡片 `denied` 仍保留 purpose。 |
| `m2:approval-stop` | 审批挂起时点击 `#agent-approval-stop-btn`：`approval-resolved cancelled{by:'run'}`、`approval-decision cancelled`、无 `tool-start`、无文件产生、无后续模型请求、`stream-end{cancelled:true}`、JSONL `run-end=cancelled`、弹窗关闭、activeRequests 清空、5 秒内结束无死锁。 |
| `m2:approval-response-idempotency` | 通过真实 preload IPC 调 `respondAgentApproval`：错 requestId、`allow_session`、用户发 `cancelled`、未知 approvalId 全部失败且不放行；首次 deny 成功；重复 deny、随后 allow_once、run 结束后的过期 allow_once 均返回 `{ok:false,error}`；仅一条 decision；无 tool-start；模型继续完成。 |
| `m2:approval-stale-recheck` | 审批弹窗出现后由测试从主进程外部改目标文件，再点允许：返回 `stale_approval`（事件/工具消息/JSONL 一致），文件保持外部修改后的内容、不被旧快照覆盖，run 继续完成。 |
| `m2:protected-path-policy` | 渲染层不可绕过；模型对 `../outside/evil.txt`、工作区外绝对路径、`.git/hooks/pre-commit`、`.git/config`、`.env.local`（写）、`.env`（读）、`../outside/secret.txt`（读）、`edit_file .git/config`、`run_command cwd=../outside` 的调用全部在 prepare 阶段拒绝（`outside_workspace`/`protected_path`/`sensitive_file_blocked`）；**0 个审批请求、0 个 tool-start**；无文件被创建/修改；`.env` 内容未泄漏到模型消息、事件或 run 记录。 |
| `m2:command-timeout-tree-kill` | 真实审批允许 `node hang.js`（timeout_ms=2500）；夹具记录父进程与孙进程 PID；超时结果事件/JSONL 为 `timeout`/`timedOut:true`；停止后轮询确认父、孙进程均已退出（进程树终止）；模型继续完成。 |
| `m2:command-output-truncation` | `node big-output.js` 输出约 400KB：事件 `truncated:true`、`outputChars>150000`；run 记录中 stdout 保留 `HEAD-MARK`+`TAIL-MARK` 且长度在 256KB 级别截断并带标记；进入模型的工具消息受 24,000 字符上限约束。 |
| `m2:command-cwd-exit-env` | 审批弹窗展示完整命令与 `m2/cmd` 工作目录；命令以 cwd=`工作区/m2/cmd` 运行并 `exit 7`：事件/JSONL `exitCode=7`、`command_failed`、stderr 标记独立于 stdout；子进程输出 `secret:null`（不继承主进程注入的 `CHAT_IN_ONE_AGENT_TEST_SECRET`）；全链路无测试密钥泄漏；工具卡片状态 error（有退出码节点时校验显示 7）。 |
| crash/verify 重启 | crash 阶段同时保活一个流式 run 与一个待审批 `write_file` run（approval-request 已落盘）后 `app.exit(0)`；新进程 `initStore + markInterruptedRuns` 后：两个 run 均为 `interrupted`、index/JSONL 同步、旧审批目标文件不存在、无 `tool-start`/`tool-result`、旧审批 `respondAgentApproval` 返回失败、重启后无自动审批弹窗、响应失败后仍无文件产生。 |

### 3.3 独立 Jest 验收（`agent-m2-acceptance.test.js`）

- `save-settings` 白名单：恶意载荷把 `agent.allowPrivateNetworkFetch=true`、`commandTimeoutMs=1`、`toolResultMaxChars=1`、`maxToolCallsPerStep=99`、`mcpToolPolicy:'auto-in-chat'` 及未知字段写入 → 仅 `maxSteps` 按 1–50 夹取（999→50、0→1、非数字→20），其余字段保持主进程原值，未知字段丢弃，主进程独占 `agentWorkspaces/agentModelSupport` 不变，provider API key 掩码恢复。
- 审批响应 IPC：非主框架 sender 抛 `Blocked IPC`；无挂起项/缺失标识/错误类型/`allow_session`/`cancelled`/任意非法 decision 均返回 `ok:false` 且不抛未受控异常；嵌套 frame 同样拒绝。

## 4. 缺陷清单与修复状态

**未发现未修复的产品级缺陷**（最终快照全部验收场景通过）。

过程中发现并已由客户端开发修复、本轮最终回归确认关闭的缺陷：

1. **`write_file` 未对敏感文件（`.env.local` 等）执行硬拒绝**
   - 复现（修复前 22:32 快照）：工作区根存在 `.env.local`/目标路径；Agent 模型调用 `write_file {path: ".env.local", content: "AGENT_WRITE=1"}`。期望按安全评审 B-3/裁决 §11 返回 `sensitive_file_blocked` 且不弹审批；实际进入 `ask` 流程并发出 `agent-approval-request`（risk=write）。
   - 当前状态：`src/js/main/agent/tools/filesystem.js` 已在 prepare/execute 阶段补充 `isSensitivePath` 检查（22:37:06 更新）；`m2:protected-path-policy` 复跑通过，缺陷关闭。

2. **（实现过程中的接口/UI 进度，非最终缺陷）** 22:35 快照时审批弹窗 UI 尚未加载，相关场景按超时/未就绪失败；UI 在 22:37 落地后全部通过。测试脚本已用 `[NOT_IMPLEMENTED]` 分类保证后续并行开发未完成时可区分。

## 5. 未覆盖与残余风险

- M3/M4：恢复续跑/历史重建/上下文预算、降级矩阵、`AGENTS.md` 注入等不在本次验收范围；重启场景覆盖了中断标记与待审批失效，未覆盖“继续执行”语义。
- 视觉/手工项：深浅主题、焦点陷阱完整遍历、真实服务商手工矩阵、命令 shell 引号语义全矩阵、多分辨率/DPI 未自动化。
- 命令环境白名单用 7 号退出码与单一注入变量验证；未穷举全部 Windows 保留环境变量。
- `needs_user` 的主进程终态/事件/JSONL 已断言；`needs_user` 后 UI “继续执行”入口与按钮交互（M3 能力）未覆盖。
- 审批期间窗口刷新/销毁导致 run 取消（security-review A-1）未在本次 UI 场景中覆盖。

## 6. 运行说明

```powershell
Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
# 本机 DS Bot 环境继承 ELECTRON_RUN_AS_NODE=1；test:agent 会自动清除并重启用 Electron 模式
npm run test:agent
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npm test -- --ci
npm run test:electron
npm run test:stress
```
