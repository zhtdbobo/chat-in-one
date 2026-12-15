# Agent v1 M3 实施说明

日期：2026-12-14 · 关联：`docs/agent-decisions-v1.md`、`docs/agent-upgrade-plan.md §6.5 / §8 M3`、`docs/reviews/agent-review.md`（S3/S5/S6/S10/S17）、`docs/reviews/security-review.md`（A-4）

## 已实现（后端与集成）

- **启动恢复**：`main.js` 在 `initStore()` 后调用 `markInterruptedRuns()`（running→interrupted，追加 `run-end{status:'interrupted'}`，未决审批追加 `approval-decision{cancelled,by:'run',reason:'app_exit'}` 并永不自动执行），随后 `reconcileAgentRuns()` 与 `cleanupRetention()`。`get-chats`（及 `getAgentRun` 后的渲染层 `Agent.syncRecovery`）也会对账：已终态但 `chats` 中无 `agent.runId===runId` 消息的 run 自动补建 `mode:'agent'` 的 assistant 消息（`content=最终文本`、`agent.status` 为原终态），已有消息则用 run JSONL 修复 status/steps（幂等，不重复）。对 interrupted run，`agent.steps` 保留 `awaiting_approval` 调用，UI 派生 `expired/已失效`；已 `tool-start` 未出结果的调用显示 `unknown`。
- **继续执行**：`send-message-stream` 新载荷 `continueFromRunId`（同时回传 `continuationOf`，兼容两者）；仅接受本 chat、已终态（interrupted/max_steps/cancelled/needs_user/error）、非活跃 run，拒绝跨 chat/活跃/不存在/已完成（`stream-error` 且不创建新 run）。新 run header 记录 `continuationOf`，`agent-run-start` 也带 `continuationOf`；发出 `continuation_warning` 通知（已写入文件不回滚）。
- **transcript 组成与去重（S10）**：`context.buildAgentHistory({messages, agentRunRefs, chatId, runStore, continueFromRunId, continuationTranscript})`：旧 chat 消息中该 run 的 assistant 占位消息被 `buildTranscript(oldRun)` 整体替换，`agentRunRefs` 不再二次展开；`continueFromRunId` 时同一 transcript 只插入一次（不额外 append 旧 assistant）。缺/已清理的 run → 退化回原最终文本；非本 chat/活跃/下标非法 ref → 忽略并 notice。
- **未完成工具语义（B8）**：`buildTranscript` 按 `tool-start` 有无区分：已开始→`interrupted_result_unknown`，未开始→`not_executed`，`skipped_max_steps`、`awaiting_approval`→`not_executed`（待审批已失效）。续跑时**只读 auto 工具**（read_file/list_dir/grep/fetch_url 等）重跑并替换其合成结果（≤16 个，发 `continuation_readonly_rerun` notice，不改旧 run）；写/编辑/命令从不自动重放，重发会走新的审批。
- **历史重建**：渲染层 `prepareMessagesForModelWithRefs` 返回 `{messages, runRefs}`（index 为过滤+转换后 messages 的下标）；`sendMessage` 将其放入 Agent 请求 `agentRunRefs`。主进程 `buildAgentHistory` 校验 index/role(assistant)/chatId/终态并把 `messages[index]` 替换为完整 transcript（每 assistant tool_calls 均有配对 tool）。run 被清理后退化最终文本。导出/导入沿用整对象 chats，agent 摘要/`mode`/`agentRunId` 自动保留（E2E 验证）。
- **上下文**：`context.loadAgentsMd` 改为走真实路径包含校验（root realpath；拒绝 symlink/junction 出根、拒绝 NUL 二进制、先 stat 限 128KB 头 + 64KB 尾读入，超出按 32,000 字符预算头 24k+尾 4k 截断并带标记，无文件静默跳过）。`agent-context-loaded` 仍每次发出（含 found/chars/truncated）。新 `src/js/textBudget.js`（UMD）承载 `utils.js` 的 `estimateConversationTokens` 逻辑并新增 `estimateAgentMessages`/`estimateToolSchemas`；`utils.js` 保留同名全局函数并转调，默认 outputReserve 仍为 2048（渲染层数值不变）；`index.html` 的 script 顺序（UI 工程师）加载 textBudget 后即生效。
- **预算裁剪（S3）**：`context.fitBudget(messages, {contextWindowTokens, outputReserve(默认4096), safetyRatio(0.1), toolSchemaTokens, currentRunStart, maxToolResultChars})`。顺序：当前 run 旧步骤工具结果→200 字符摘要桩 → 当前 run 旧步骤折叠为纯文本（不破配对）→ 旧 run 工具结果桩 → 旧 run 折叠 → 丢最旧历史对话（当前用户请求/系统/最近一步始终保留）→ 仍超限则压缩最近一步工具结果→折叠最后一步→`context_over_budget` notice 照常发送。无 contextWindowTokens 跳过并 `context_window_unknown` notice。`context_trimmed` 首次发出并写入 run 记录。
- **工具结果序列化**：`context.serializeToolResultForModel(payload, {maxChars: 24000})` 在 JSON.stringify 之前对最长的字符串叶节点做头尾截断并加 `_modelTruncated:true`（保持合法 JSON），超长数组还可截断数组；`context.modelContentFromStored` 用于历史重建时再压缩。run 记录仍保存完整 fullContent（`RunStore.appendRecord` 单条上限 2MB），`get-agent-tool-result` 分页读取（offset/limit 夹紧：limit≤262144，默认 65536）。
- **存储与 IPC**：新增 `RunStore.getRunInfo/summarizeRun/getUnfinishedCalls/reconcileChats/deleteRunsForChat(s)`，`buildRunSummary` 从 JSONL 重建消息摘要（steps 上限 64KB，`stepsTruncated`；`outputPreview`≤1000），`buildRecoveredMessage` 补建消息。`get-agent-run` 追加 `summary`；`list-agent-runs` 带 `continuationOf`。`save-chats` 对比前后 chatId 集合，删除对话后同步删其非活跃 run 文件；`get-chats` 前调用対账。`main.js` 启动时还运行一次保留策略。渲染层 `Agent.boundSummary` 再兜底 64KB。
- **S5 权威摘要**：`stopChatRequests()` 对 Agent 请求不再乐观 `finishChatRequest`，而是等主进程的 `stream-end{agentStatus:'cancelled',steps,usageTotal}`（2s 兜底才用本地状态），保证取消/停止的步骤摘要来自主进程；`stream-error` 已带 steps/usage（M1）。
- **渲染层接线**：`Agent.syncRecovery()/refreshRecoveryMap()/getRecoveryInfo(chatId)/continueRun(runId)/restoreRunAsMessage(runId)/openRunRecord(runId)/showRecoveryError`；`Agent.init()` 与 `switchChat` 后调用同步。`events.js` 用事件委托绑定恢复横幅按钮（与 UI 的实际 DOM 对齐）：`#agent-recovery-continue`（实际，另有 `#agent-recovery-continue-btn` 兼容）、`#agent-recovery-restore-btn`、`#agent-recovery-view-btn`；`#agent-recovery-dismiss` 由 AgentUi 自己绑定。查看记录优先 `AgentUi.openRunRecord(runId)`（已存在），否则退化到最小 `<details class="agent-run-record">`。错误文案写 `#agent-recovery-error`（`无法继续执行：…` / `无法恢复为消息：…`）。不建重复横幅/弹窗。

## 偏离 / 说明

1. 续跑只读工具重跑在**新 run 的第一个模型请求之前**完成，其结果显示在续跑请求的 `role:'tool'` 里；不在新 run JSONL 里写 tool-result（旧 run 不改写，E2E 已断言旧 run 字节不变）。
2. `context.fitBudget` 的当前 run 分割按「每次请求重新组装 history」推算：`currentRunStart = 1 + 历史长度`（system 起算），当前 run 的旧步骤在 history 尾部增长，正案 S3 要求覆盖。
3. 启动对账同时在 main 启动与 `get-chats` 调用时执行（幂等）；`run-end.finalText` 只在终态写入（截断 ≤32,000 字符）以支持「终态未落消息」恢复。
4. `buildRunSummary` 对 `interrupted` 的 awaiting_approval 调用保持 `awaiting_approval`（不改成 `not_executed`）以令 UI 派生 expired；写入 transcript 的合成结果仍为 `not_executed`。
5. 未做 M4（降级阶梯、格式转换、reasoning 回传、agentModelSupport 收口）。
6. 已知残余：`continueRun` 只从当前 chat 的 `state.agentRunList` 与 `Agent.getRecoveryInfo` 推断 runId；若 UI 直接传 runId 也支持。`Agent.syncRecovery` 每秒轮询未实现（依赖 switchChat 后同步、请求完成后的 syncRecovery）。

## 实际绑定的恢复选择器

- 恢复横幅容器：`#agent-recovery-banner`（`data-kind` / `data-run-id`），`#agent-recovery-title|detail|note|error` —— 由 `AgentUi.renderRecoveryBanner()` 渲染。
- 继续按钮：`#agent-recovery-continue`（实际 id，2026-12-14 22:56 UI 版），另兼容 `#agent-recovery-continue-btn`。
- 恢复为消息：`#agent-recovery-restore-btn`（另兼容 `#agent-recovery-restore`）。
- 查看记录：`#agent-recovery-view-btn` → `AgentUi.openRunRecord(runId)`。
- 放弃：`#agent-recovery-dismiss`（AgentUi 自绑，markRecoveryDismissed/Agent.recoverySet）。
