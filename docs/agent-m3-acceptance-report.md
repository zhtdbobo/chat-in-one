# Agent M3 真实链路与独立验收报告

- 报告时间：2026-12-14 23:07（Asia/Shanghai）
- 测试对象：chat-in-one v1.2.5 工作区（M1–M3 实现快照，含恢复续跑、历史重建、上下文预算、AGENTS.md）
- 依据：`docs/agent-decisions-v1.md`、`docs/ui-agent-mode-spec.md`（M3 恢复横幅/运行记录选择器）、`docs/agent-upgrade-plan.md` §8 M3 与 §9、`docs/reviews/agent-review.md` M3 相关项
- 约束：未改 `src/`；未改 `package.json`；未改客户端开发维护的 `test/unit/agent-*.test.js`（新建 `test/unit/agent-m3-acceptance.test.js` 属独立验收）；未 git commit。

## 1. 新增/修改的测试文件与 M3 场景

### 1.1 `test/electron/agent-loop.cjs` 新增 8 个 M3 场景（main 阶段 32 项检查）

| 检查名 | 覆盖 |
|---|---|
| `m3:large-read-pagination-dom` | 约 1MB 文本 `read_file`：单次读取按上限截断（含头/中段标记、不含末尾标记），事件 `truncated:true`；`getAgentToolResult` 以 65536 分页逐页拼回与 run 存储内容逐字相等（totalChars 相等、页数≥2）；工具卡片/DOM 不含完整输出（文本长度<50000 且无尾部标记）。 |
| `m3:large-command-pagination-dom` | 1MB stdout 的 `run_command`（审批 allow_once 后）：stdout 256KB 头尾截断保留 HEAD-MARK/TAIL-MARK；`truncated:true`、`outputChars>150000`；`getAgentToolResult` 分页≥3 页拼回等于存储结果；卡片/DOM 无完整输出。 |
| `m3:agents-md-injection` | 工作区根 `AGENTS.md` 注入系统提示（含内容与「项目说明 AGENTS.md」来源/信任标记）、`agent-context-loaded` found=true；超长文件（约 35K 字符）头尾保留、中间标记被截、`truncated:true`；删除文件后不注入、事件 found=false；段后均验证无残留。 |
| `m3:export-import-agent-summary` | `exportSingleChat` 导出 JSON 保留 `mode:'agent'` 与完整 `agent` 步骤摘要；`importChats` 导入后 `mode/content/agent` 深度相等（含 callId/status/purpose/argsSummary）。 |
| `m3:history-second-turn-and-cleanup` | 第二个 Agent 回合：渲染层请求带 `agentRunRefs`；模型请求按「user→assistant tool_calls→role:tool→final→当前 user」顺序重建上一 run 完整 transcript（callId=`hist_ui_read_1`，工具结果含原输出，最终文本只出现 1 次）。删除 run 文件后下一回合退化为仅最终文本（无 tool_calls/role:tool，最终文本仍在）。 |
| `m3:context-budget-trimming` | 预置大旧 run + 旧对话 + `contextWindowTokens:1024`：旧对话被丢、旧 run 工具结果被折叠（无 marker）、无孤立 role:tool、无 tool_calls 断配；当前用户请求（最后一条 user）保留；发出 `context_trimmed` notice；run 正常完成。 |
| `m3:recovery-banner-expired-continue` | 预置 `running` run（2 步：1 步完成 read_file；2 步含 awaiting_approval write_file、started read_file、started run_command、started write_file）→ `markInterruptedRuns()`（模拟重启）→ reload 后：横幅 `data-kind=interrupted`/`data-run-id`、标题含「被中断」、继续按钮可用、恢复为消息隐藏；启动对账补 1 条 interrupted assistant 消息（步骤状态：read ok、write awaiting→卡片 `data-status=expired` 且显示「已失效」，不执行）；旧审批 `respondAgentApproval` 失败、目标文件不存在。点击「继续执行」→ 请求带 `continuationOf`（=旧 runId）→ 新 run header.continuationOf 记录、`agent-run-start` 带 continuationOf、`continuation_warning` notice；transcript 按原顺序含旧 run 4+1 个调用且不重复：已完成的 read 结果保留，awaiting 的 write 回填 `not_executed`，started read_file 被重跑（`continuation_readonly_rerun`），started run_command/write_file 回填 `interrupted_result_unknown` 且不自动重放；模型重新发起 `resume_write_1` 重新弹审批，allow_once 后文件内容 `RESUMED-AFTER-RECOVERY` 正确写入，旧 run 文件字节不变，最终 `RECOVERY-CONTINUE-DONE`，横幅消失、消息落盘。 |
| `m3:startup-reconciliation-unrecorded` | 已 completed 的 run 但 chats 无对应 agent 消息 → `get-chats` 的 `reconcileAgentRuns` 自动补建 1 条 mode:agent / agent.status completed / runId 正确 / 内容为最终文本的 assistant 消息并持久化；无重复；无恢复横幅。 |

（另在 `m3:recovery-banner-expired-continue` 内补充：旧 run 中「已开始但无结果」的 write_file 与 run_command → `interrupted_result_unknown`；awaiting_approval 的 write_file → `not_executed`；未完成的 read_file 在续跑时重跑注入新结果。）

### 1.2 新增 `test/unit/agent-m3-acceptance.test.js`（5 个独立验收用例）

1. **保留策略**：超 200 个按数量（保留最新）、超 30 天按时间删除；`interrupted` / `running` 永不自动删除；`cleanupRetention` 二次调用幂等返回 false。
2. **getAgentToolResult 分页夹紧**：offset/limit 边界（负 offset→0、limit 0→65536、limit 1 生效、超大 limit→≤262144、超界→空串 truncated:false）、`nextOffset` 单调并终止、跨页拼回 == 完整内容；无效 runId/callId 返回 `{ok:false}`。
3. **AGENTS.md 边界**：根目录正常读取并入 system；>32,000 字符头尾保留中间截断且 ≤32000；含 NUL 字节的二进制跳过（不泄漏标记）；无文件 found=false 且不注入。
4. **get-settings / save-settings**：get-settings 的 agent 仅 `{version:1,maxSteps}`（不暴露 allowPrivateNetworkFetch/commandTimeoutMs/toolResultMaxChars/maxToolCallsPerStep/mcpToolPolicy，不暴露 agentWorkspaces/agentModelSupport，provider key 掩码）；save-settings 只能改 maxSteps（500→50、0→1），安全字段保持主进程值。
5. **步骤摘要 ≤64KB**：真实 loop + 回环 HTTP + 真实 read_file：20 个工具调用的 steps 摘要 `stepsTruncated:true` 且 JSON 字节 ≤65536、每 outputPreview ≤1001 字符；每步请求不含 stream/stream_options/输出上限；每步消息 tool_call_id 配对不破。

## 2. 最终运行结果（23:07 快照）

环境：Windows 11 10.0.26300 x64，Node v24.13.0，Electron 43.2.0，Jest 30.3.0；全部回环本地夹具，无外网。

| 命令 | 退出码 | 结果 | 耗时（墙钟） |
|---|---|---|---|
| `npm run test:agent` | 0 | main 阶段 32 项检查全通过（M1/M2 24 项 + M3 8 项），`notImplemented:[]`，`failures:[]`；crash/verify 3 项通过 | 16.32s |
| `npm test -- --ci` | 0 | 21 suites / 230 tests 全通过（含本任务 `agent-m3-acceptance.test.js` 5 条） | 5.92s（Jest 自报 4.757s） |
| `npm run test:electron` | 0 | 原 smoke 61 项检查全通过（无回归） | 3.68s |
| `npm run test:stress` | 0 | 8/8 通过，最大输入/输出 5,000,000 字符（无回归） | 27.02s |

**最终分类：通过 100%；`notImplemented` 0；`failures` 0。**

过程记录：该轮 M3 实现与测试编写并行；最早（22:45–22:51）M3 模块尚缺时已按计划接口写好测试，随后 `textBudget.js`（22:51）、`context.js`/`session.js`/`ipc.js`（22:52）、`loop.js`（22:53）、`agent.js`/`chat.js`/`requests.js`（22:53–54）、`agentUi.js`/`index.html`（22:52–23:04）陆续落地。中间快照有 2 个测试失败经查为**测试自身问题**（`scenarioOf` 在多轮/续跑请求里取第一条 tag 而不是最新 tag），修正为逆序取最新后全部通过（测试侧修复，非产品缺陷）。

## 3. 缺陷清单

**未发现未修复的产品级缺陷。** 最终快照下 M3 新增场景与全部回归均通过。

已确认的具体验证（无缺陷）：
- 重启用预置 running run → 标记 interrupted、恢复横幅与 interrupted 消息/卡片派生 expired 全部正确，不重复。
- 续跑 transcript 无重复、continuationOf 显式记录、旧 run 文件不改写，未完成写命令不自动重放，只读可重跑，重新发起时再次审批。
- 历史重建（agentRunRefs）顺序/配对正确，run 清理后退化仅最终文本。
- 预算裁剪三档顺序生效且当前用户请求保留、配对不破；1MB 读取/命令的卡片/DOM 不出现完整输出而分页可取全量。

## 4. 未覆盖 / 残余

- 未做视觉手工：深浅主题、焦点、横幅单条策略（多 run 只显示最新一条）的观感、真实服务商手工矩阵。
- `getAgentRun` 运行记录面板的“查看记录”点击交互、`恢复为消息` 按钮的点击流程未在 E2E 中逐步点击（启动对账的自动补建已覆盖；按钮 DOM/状态见 `m3:recovery-banner-expired-continue` 断言）。
- 预算裁剪只验证了单次超限的终态；逐步多次裁剪的估计精度与 token 数字依赖启发式估算，不含模型服务端反馈。
- M4 兼容降级/格式转换不在本报告范围。
