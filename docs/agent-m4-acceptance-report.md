# Agent M4 验收报告（兼容性降级 + 格式转换 + 回归加固）与 v1 最终验收汇总

- 报告时间：2026-12-14 23:20（Asia/Shanghai）
- 报告人：测试工程师
- 依据：`docs/agent-upgrade-plan.md` §8 M4 / §9、`docs/agent-decisions-v1.md`、`docs/reviews/agent-review.md` M4 条目、`docs/release-notes-agent-v1.3.0.md`
- 约束：未改 `src/`；未改 `package.json`；未改客户端开发维护的 `test/unit/agent-*.test.js`；未 git commit。

## 1. 本轮新增/调整的测试

### 1.1 新增 `test/unit/agent-m4-acceptance.test.js`（10 条）

| 用例 | 断言要点 |
|---|---|
| M4 降级：带 tools 的 400 → 去 tools 重试 → degraded + 记忆 + 二次直接降级 | 第一次请求带 tools；400（body 含 tools）→ 自动重试且不再带 tools/tool_choice → `stream-end.agentStatus='degraded'`、`finalText='DEGRADED-ANSWER'`、`agent-notice.code='model_degraded'`、JSONL `run-end.status='degraded'`；`agentModelSupport` 记录 `tools:'unsupported'` 并带端点；第二次同 provider|model 直接不发 tools、仍 degraded；`listModelSupport` 可见；`get-agent-model-support` / `reset-agent-model-support` IPC 可读可清（`removed≥1`），端點变化自动失效。 |
| M4 降级：thinking 冲突先去 thinking | `kimi-k2.6` + `enableThinking:true` 首个请求带 `thinking`；400 后第 2 个请求无 `thinking`、仍带 `tools` → 成功，`agentStatus='completed'`（不降级），2 次请求。 |
| M4 降级：tool_choice 冲突只去 tool_choice | 400 错误体含 `tool_choice` → 第 2 次请求无 `tool_choice`、仍带 `tools` → 成功 completed。 |
| M4 非工具类 400 不触发降级 | 400「context length exceeded」→ `stream-error`，仅 1 次请求，`agentModelSupport` 无记录。 |
| M4 降级：HTTP 200 的 SSE in-band 错误帧（含 tools）也降级 | 200 SSE `data: {"error":{"message":"tools are not supported..."}}` → 分类为工具错误 → 去 tools 重试成功 → degraded。 |
| M4 降级重试 transcript 必须扁平化 | 先有 `read_file` tool_calls + role:tool 的 transcript，400 后重试体无 `tools`/`tool_choice`，且 messages 无 `role:'tool'`、无 `tool_calls`、无 `tool_call_id` → `degraded` 成功。 |
| M4 格式转换：OpenAI 兼容透传 | `convertMessageForProvider('openai',…)`：assistant `tool_calls` 等同保留、`content:null`；`role:'tool'` 保留 `tool_call_id`/content；图片转 `image_url` 与旧格式完全一致（`data:image/png;base64,QUJD`, `detail:'auto'`）；直接 `convertToOpenAIFormat` 同。 |
| M4 格式转换：prepareMessagesForModel 保留 tool 角色 | VM 加载 renderer 脚本后：`role:'tool'` 的 `tool_call_id` 与 content 保留，assistant `tool_calls` 保留。 |
| M4 格式转换：原生协议 provider 明确不支持标记 | `providerSupportsToolMessages('anthropic'/'gemini',…)=false`、`messagesHaveToolProtocol` 判定；带 tool 协议的 anthropic endpoint → 抛 `code='TOOLS_UNSUPPORTED_PROVIDER'` 且 message 含「不支持」；无 tool 协议普通消息不误伤。 |
| M4 长任务压力（轻量） | 50 步循环（49 次 read_file：3 次 big 文件 ~200KB + 其余 tiny）+ 末步 100,000 字符文本：50 次请求、`completed`、最终文本 100,010 字符；steps JSON ≤64KB；run 文件 823 KB 级；总耗时 <100s；验证无卡死/无异常。 |

### 1.2 扩展 `test/electron/agent-loop.cjs`（真实链路，main 32 → 33 项）

- 新增 `m4:degrade-ladder-e2e`：通过真实 preload/IPC 走 `sendPayload`（agent 模式）→ 当前 32 项 M1–M3 检查全部保留并通过（含 no-leaks）。
  - 首次：模型 400（错误体 "Tools are not supported by this model"）→ 自动去 tools 重试 → `agentStatus='degraded'`、`finalText='M4-DEGRADE-DONE'`、请求体首个含 tools 末个不含（也不含 tool_choice）、`agent-notice.code='model_degraded'`、`agentModelSupport` 写入、JSONL run-end=degraded；
  - 第二次：`m4-degrade-2` 夹具 → 1 次请求即无 tools、`agentStatus='degraded'`（证明记忆生效）；
  - 测试后 `providerCompat.clearModelToolsSupport` 清理，避免污染后续。
- 顶部分派新增对应 `m4-degrade`/`m4-degrade-2` 模型夹具。
- 未改变既有 32 项检查的名称与断言。

（客户端开发另新增 `test/electron/agent-stress.cjs`，`npm run test:stress` 现串行跑 `long-text-stress.cjs && agent-stress.cjs`：`agent-stress` 1 项通过，`steps:50, requests:50, finalChars:100010, summaryBytes:56131, runFileChars:823737, elapsedMs:1316, maxEventLoopGapMs:40, heapMb:19`。另新增 `npm run test:agent-stress` 子集命令。）

## 2. 最终运行结果（23:20 快照）

环境：Windows 11 10.0.26300 x64，Node v24.13.0，Electron 43.2.0，Jest 30.3.0。

| 命令 | 退出码 | 结果 | 耗时（墙钟） |
|---|---|---|---|
| `npm run test:agent` | 0 | main 33 项检查全通过（32 项既有 + `m4:degrade-ladder-e2e`）；crash/verify 3 项通过；`notImplemented:[]`, `failures:[]` | 15.22s |
| `npm test -- --ci` | 0 | 22 suites / 258 tests 全通过（含本轮 `agent-m4-acceptance.test.js` 10 条） | 5.13s（Jest 4.261s） |
| `npm run test:electron` | 0 | 原 smoke 61 项检查全通过 | 3.42s |
| `npm run test:stress` | 0 | `long-text-stress` 8/8；`agent-stress` 1/1（50 步、50 请求、finalChars 100010、summaryBytes 56131、runFileChars 823737、elapsedMs 1316、maxEventLoopGapMs 40、heapMb 19） | 27.29s |

**分类：通过 100%；未实现 0；失败 0。**

过程中的中间态（非最终）：M4 实现落地前，本轮新写的 6 条降级/格式转换用例按计划接口先行失败（可归类「未实现」）；`providerCompat.js`（23:11）、`loop.js`（23:12/23:15）、`messageFormatConverter.js`/`requests.js`（23:13）、`agent.js`/`ipc.js`/`preload.js`（23:13）落地并修正测试自身 2 处期望（notice 文案正则、长度计算）后，全部转绿。最终快照无任何失败。

**未执行**：`npm run pack` / `npm run dist`（按 `docs/release-checklist-agent-v1.3.0.md`：prepack 的 `clean` 会清空 `dist/`；本轮只做测试验收，不打包；安装包生成未验证）。未做真实服务商手工矩阵与视觉走查。

## 3. 缺陷清单

**未发现未修复的产品级缺陷。** 最终快照下 M4 的降级阶梯、记忆/重置、格式转换、长任务压力均通过。

过程观察（非缺陷）：
- `providerCompat.classifyProviderError` 对 `context length` 错误单独归为 context-length（不触发 tools 降级）——已由 `M4 非工具类 400` 用例验证。
- 降级重试 transcript 的扁平化会保留 `[工具结果 …]`/`[已调用工具]` 文本，不会残留 `role:'tool'` / `tool_calls`——`m4:degrade-ladder-e2e` 与扁平化用例双重验证。

## 4. v1 最终验收汇总（M1–M4）

| 阶段 | test:agent main 检查数 | crash/verify 检查 | npm test（suite / tests） | test:electron | test:stress | 验收报告 |
|---|---:|---:|---|---:|---:|---|
| 改造前基线 | — | — | 12 / 131 | 61 | 8 | `docs/baseline-test-report.md` |
| M1 | 12 | 1 | 13 / 138 | 61 | 8 | `docs/agent-m1-acceptance-report.md` |
| M2 | 24 | 3 | 20 / 213 | 61 | 8 | `docs/agent-m2-acceptance-report.md` |
| M3 | 32 | 3 | 21 / 230 | 61 | 8 | `docs/agent-m3-acceptance-report.md` |
| M4（final） | **33** | **3** | **22 / 258** | **61** | **9**（8 long-text + 1 agent-stress） | 本报告 |

- 最终四条验收命令全绿：`npm test` 22 suites/258（含新增独立验收：M1 7 条 + M2 2 条 + M3 5 条 + M4 10 条 = 24 条）、`npm run test:electron` 61、`npm run test:agent` main 33 + crash/verify 3、`npm run test:stress` 8+1。基线 131 tests / 12 suites 全保留。
- 最终验收结论：**v1 自动化验收通过**（M1–M4 全部检查通过；无未实现、无失败、无未修复产品级缺陷）。
- 仍遗留 / 未覆盖：
  1. 未执行 `npm run pack`/`dist`（打包、NSIS 安装/升级未验证）；`package.json` 版本仍 1.2.5（`release-checklist-agent-v1.3.0.md` 列了升 1.3.0 的待办，不属本轮）。
  2. 未做真实服务商手工矩阵（工具模型、无工具模型、reasoning+工具冲突、SSE 代理提前断开）与 UI 视觉走查（深浅主题、焦点等）。
  3. 用户视角体验验收为「有条件通过」，遗留 P0/P1 体验改进建议（入口引导、审批白话文案、恢复说明明细等，见 `docs/reviews/user-acceptance-feedback.md`），非功能缺陷。
  4. Release checklist 列出：无 CI 工作流、Action 未固定 SHA、dist 快照缺 latest.yml/.blockmap、安装包未签名等发布流程项；本轮未改。
  5. 已知限制（`docs/release-notes-agent-v1.3.0.md`）：Agent 与对比互斥；v1 MCP 不接 Agent 循环；串行工具无并行；仅「允许一次/拒绝」；无步数上限；AGENTS.md 仅根目录；非 OpenAI 原生协议降级；上下文预算 best-effort。
- 已确认的接受风险（8 条，见 `docs/reviews/security-review.md` §五、release notes）：run_command 不是沙箱；自动抓取外发残余；普通聊天 MCP 零确认（现状保留）；审批无超时/社会工程；运行记录与聊天摘要本机明文；Windows 进程树/终端语义残余；DNS/网络环境残余；过宽工作区。另：强制退出后下次启动标记 interrupted、窗口重载/渲染崩溃取消该窗口 run、已写入文件不回滚（已写进 release notes）。
