# chat-in-one v2.4 独立验收报告（子智能体 A–D）

- 验收日期：2026-12-20（23:23–23:50）
- 验收对象：HEAD `2010ecf feat(v2.4): D stage budget and observability …`（A `f027874` / B `52a5024` / C `f3a2cea` / D `2010ecf`）＋工作区未提交改动（见 §8）
- 依据：`docs/agent-v2.4-prd.md`（23 条 AC，§3 权限继承规则、§5 数据兼容）、`docs/agent-v2.4-arch.md` §3–§10、`docs/ui-v2.4-spec.md`、`docs/agent-v2.4-{a,b,c,d}-notes.md`
- 约束：只新增测试与文档，未改 `src/`、未改既有测试、未 git commit、未动 `release-notes-v1.2.5.md`、未改 `package.json` version（仍 2.3.0）
- 本轮新增：`test/unit/agent-v2.4-acceptance.test.js`（**22 项**，独立验收套件）

## 1. 结论

**通过（v2.4 子智能体 A–D 可交付；无阻断、无应修级产品缺陷；低优先观察 3 条）。**

- PRD 23 条 AC 四态：**通过 22 条、部分通过 1 条（AC-19，见下）、未通过 0 条、未验证 0 条**。
  - AC-19 部分通过的原因：步数/工具调用/token 预算、`budget_exceeded` 终止、`subagent_limit`、`concurrency_limit`、`depth_limit` 均验证通过；但**设置页「并发/深度/步数/工具上限」的可调项不包含单根累计子 Agent 上限**（`DEFAULT_MAX_SUBAGENTS_PER_ROOT=4` 为硬编码，PRD AC-19 只要求「上限 4」，不要求可配；`arch §5.1` 写默认 4、范围 1–8，`d-notes` §5 明示未配置化）。此差异仅影响「上限可配」这一 PRD 未强制的能力，判**部分通过**并列为观察项，不阻断。
- 复跑（清 `ELECTRON_RUN_AS_NODE`，最终快照 23:43:48–23:45:40，HEAD `2010ecf` + 工作区）：
  - `npx jest --ci --runInBand` **68 套件 / 954 项全部通过**（基线 67/932 + 本轮独立验收 22 项）
  - `npm run test:subagent` main 9 + crash 1 + verify 1；`test:electron` 73；`test:agent` 48+1+3；`test:stress` 7+1；`test:agent-only` 27；`test:external` 13 —— **全部 exit 0**
- 重点独立核验全部成立（不依赖 notes 自述）：开关关闭等价 v2.3.0；权限 3×4 矩阵与「子永不为 full-auto / 父 readonly 无 ask 成功」；工作区继承与越界拒绝；子不读父对话；审批派生 requestId 与 `subagent` 元数据、父子/多子独立应答；结果有界与 `outputSchema` 失败语义；并发/深度/单根/步数/工具/token 闸门与错误码；父子取消与挂起审批取消、无残留；重启对账（父子 interrupted、`parent_interrupted`、子无独立消息、`subagent_not_continuable`）；父 `usageTotal` 含子用量且不重复（含孙级嵌套）；历史还原与 9 态卡片、状态行、收起全部、记录查看器、设置页 5 字段、外部引擎不注入；`schemaVersion` 仍为 2、旧数据可读。
- 未修复缺陷：**无阻断 / 无应修**；低优先/观察 3 条（§7）。覆盖缺口见 §9。

## 2. 复跑结果与时间线

| 时间 | 状态 | `npx jest` | 其它六条 |
|---|---|---|---|
| 23:23:24–23:24:08 | 初始快照：HEAD `2010ecf` 干净工作区（仅 `release-notes-v1.2.5.md`） | **67 套件 / 932 项** | 后续六条全 exit 0（subagent 9+1+1、electron 73、agent 48+1+3、stress 7+1、agent-only 27、external 13） |
| 23:40:56–23:42:51 | + 本轮独立验收 `agent-v2.4-acceptance.test.js` 22 项；期间 UI 走查修复并行落地 | **68 套件 / 954 项** | 全 exit 0 |
| 23:43:48–23:45:40 | 最终快照（工作区含 UI 修复 `agentUi.js`/`agent.css` 未提交改动） | **68 套件 / 954 项** | subagent main 9 + crash 1 + verify 1；electron 73；agent 48+1+3；stress 7+1；agent-only 27；external 13 —— 全部 exit 0 |

- 基线核对：客户端 notes 声称 D 阶段 67/932，与磁盘一致（独立复跑 67 套件 / 932 项，`npx jest --ci --runInBand` 23:24:08）。
- 独立验收 22 项（`test/unit/agent-v2.4-acceptance.test.js`）单独跑 `22 passed / 22 total`。
- 测试改动审核：v2.4 提交内无删测试、无 `.skip`/`.only`；删除/修改行均为契约更新（v2.4 新增测试文件 + 既有断言按新行为调整），既有断言未被放宽（独立验收已对关键不变量重新断言）。

## 3. AC-1..AC-23 逐条四态

### 3.1 A 阶段（AC-1..AC-4）

| AC | 结论 | 证据 |
|---|---|---|
| **AC-1** 等价重构：可重入 driver 后行为与 v2.3.0 一致；`npm test` 54/759 基线只增不减、五条全量回归通过 | **通过** | 全量 **68 套件 / 954 项** ≥ 54/759 基线；`test:electron` 73、`test:agent` 48+1+3、`test:stress` 7+1、`test:agent-only` 27、`test:external` 13 全部 exit 0；`loop.js` `runAgentLoop(ctx)` 外层保留凭据/工作区/权限/run 创建/终态；既有 `agent-loop`/`agent-v2*`/`stream*` 等回归全过；`test/unit/agent-subagents-a.test.js` 18 项通过。 |
| **AC-2** run-header 字段：子 run 含 `parentRunId/rootRunId/depth/name`（可选 `outputSchema`/`task`）；父 `depth:0`、`rootRunId=runId`；旧 run 读取兜底不报错 | **通过** | 独立验收「AC-6/AC-10」：子 header `{parentRunId, rootRunId, depth:1, name:'reviewer'}`、父 `{parentRunId:null, depth:0}` 且 `rootRunId===runId`；「AC-23」旧 header 无字段读取为 `{depth:0,parentRunId:null,rootRunId:runId}` 且文件不被改写（`raw` 不含 `"depth"`）。 |
| **AC-3** 父子索引与过滤：`listRuns` 支持 `parentRunId/rootRunId/depth`、默认 `includeSubagents:false`；列表不列子 run；`deleteRunsForChats` 连带删除子 run | **通过** | 独立验收「AC-6/AC-10」：默认 `listRuns({chatId})` 1 条、`includeSubagents:true` 2 条、`parentRunId` 过滤只回子 run；`agent-subagents-a.test.js`「default listRuns hides subagent runs…」「listRuns filters by parentRunId/rootRunId/depth」「deleteRunsForChats removes child runs together with the parent」。 |
| **AC-4** 开关默认关闭：`subagents.enabled=false`；关闭时无委派工具、无子 Agent 事件、无子 Agent UI、行为等同 v2.3.0；旧 settings 缺字段走默认；保存走白名单与范围校验 | **通过** | 独立验收「disabled: tools unchanged…」：工具列表无 4 个委派工具、system 无 `subagent` 指引、无 `agent-subagent-*` 事件、无 `subagent-start/end` 记录、`agent-run-start` 无 `subagents` 投影；「AC-4: legacy settings…」默认值与 clamp（并发 1–4、深度 1–2、步数 1–50、工具 1–200）；`ipc.js` 投影/保存白名单（`agent-m3-acceptance.test.js` 断言 `exposed.agent` 含 `subagents` 默认 5 字段）。 |

### 3.2 B 阶段（AC-5..AC-11）

| AC | 结论 | 证据 |
|---|---|---|
| **AC-5** 委派工具注入：开关打开且 `depth<maxDepth` 时含 `subagent/list_agents/send_message/interrupt_agent`；`depth===maxDepth` 子不含 `subagent`；外部引擎不注入；`noTools` 不注入 | **通过** | 独立验收「AC-5: enabled parent gets the 4 tools…」：父 tools 含 4 个、子（maxDepth 1）不含 4 个、子 system 无 SUBAGENT_GUIDANCE；「noTools 对话与外部后端不注入」：`noTools:true` 时 tools 为空、`backend:'codex-cli'` 时无委派工具且无指引；`agent-subagent-manager.test.js` 注入静态门禁 + `agent-subagent-loop.test.js` depth 2 用例（父/子有、孙无）。 |
| **AC-6** 委派需审批：审批卡展示名称、任务摘要（≤500 字）、请求档位、预计预算、工作区；允许才建子 run；拒绝不建子 run，模型收 `permission_denied` 后继续 | **通过** | 独立验收「AC-6/AC-10」：`agent-approval-request` 工具 `subagent`，`target` 含 `name/operation/task/workspaceName/budget:{maxSteps:12,maxToolCalls:60}/mode`，`subagent` 元数据未设（父审批）；`agent-subagent-loop.test.js`「deny: no child run…」：拒绝后无子 run、无 `subagent-start` 记录、模型收 `permission_denied` 并继续；`agent-subagent-renderer.test.js` 启动卡字段。 |
| **AC-7** 权限收紧矩阵 3×4：子有效档位与表格一致；父 readonly 请求 standard 收紧 readonly；父 full-auto 子最高 standard 且 `permissionTightened:true`；父非全自动请求 full-auto 返回 `invalid_arguments`；子 `permissionMode` 永不为 full-auto | **通过** | 独立验收「3x4 matrix invariants」：10 组有效组合全部命中、`mode !== 'full-auto'`、rank ≤ 父、readonly/standard 父请求 full-auto → `invalid_arguments`、full-auto 父请求 full-auto → standard+tightened、readonly 对 ask 工具 `permission_mode_denied`；「readonly parent: child write is denied…」：仅启动审批 1 次，子 write `denied/permission_mode_denied`，文件未创建；`agent-subagent-loop.test.js` full-auto/readonly/invalid mode 用例。 |
| **AC-8** 工作区边界：子 workspace 与父一致；模型/渲染层路径不被接受；子路径工具仍受工作区包含校验，越界被拒 | **通过** | 独立验收「AC-8」：模型在 `subagent` 参数里塞 `workspaceId/workspace/path` 被忽略，子 header/事件 workspace 均为父 `{id:'ws-1', path:workspaceDir}`；子 `write_file ../outside-evil.txt` 被拒（`outside_workspace/invalid_path`）、文件未创建、无子审批；子 `chatId`=父（header 可见）。 |
| **AC-9** 审批归属：子写/命令/MCP 走同一 `#agent-approval-modal`，卡片显示名称与层级；决定只有允许一次/拒绝；子 `requestId` 与父不串号；父与多子并发审批独立应答 | **通过** | 独立验收「derived child requestIds are distinct…」：`req-multi#sa1`/`#sa2` 互异，三笔审批（子1/子2/父）按逆序独立 resolve，跨 requestId 的 resolve 返回 `stale`；「child approval event carries subagent metadata…」：启动审批 `requestId:'req-appr'` 无 `subagent`，子写审批 `requestId:'req-appr#sa1'` 带 `subagent:{subagentId:'sa-1',name:'writer',depth:1}`，子文本不进父 stream-chunk；`agent-subagent-renderer.test.js` 来源行与摘要前缀。 |
| **AC-10** 子结果有界：`output` ≤8000 字截断标 `truncated`、`diagnostic` ≤4096 字节脱敏、`stopReason`/`usage`；`outputSchema` 失败返回 `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`，不把原始文本塞进 `structured` | **通过** | 独立验收「AC-10: outputSchema mismatch…」：真实 loop 下非 JSON 输出 → `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'` 且无 `structured`；合法 JSON → `ok:true, structured:{answer:'yes'}`；「AC-10: output is bounded…」：9000 字 → `output.length===8000` 且 `truncated:true`；`diagnostic` ≤4096 字节、脱敏密钥、去控制字符；独立验收「AC-6/AC-10」断言父 tool-result JSON 含 `ok/stopReason/name/subagentId/runId/output/usage`。 |
| **AC-11** 子失败不阻塞父：子失败/超步/被拒，父收到明确 `stopReason` 与 `diagnostic`，父继续收尾给出最终回答 | **通过** | 独立验收 token 预算与 outputSchema 失败用例中父均 `completed` 并输出最终回答；`agent-subagent-loop.test.js`「child max_steps…」：子 `stopReason:'max_steps'`、diagnostic 含「步数上限」、父 `agentStatus:'completed'` + 最终回答；`agent-subagent-budget.test.js` 工具调用超限子 `budget_exceeded`、父继续。 |

### 3.3 C 阶段（AC-12..AC-16）

| AC | 结论 | 证据 |
|---|---|---|
| **AC-12** 子 Agent 卡片：时间线过程块内嵌套子卡片（名称、任务摘要、状态徽标、耗时、token），运行中实时更新（状态/步数/最近工具/用量），按启动顺序 | **通过** | 独立验收「AC-12」：`createSubagentCard` 输出 `details.agent-subagent-card`，`dataset.subagentId`、名称/任务/状态「运行中」/tokens「1,234 tokens」/耗时「1.5s」；9 态标签逐一断言、`failed` 归 `error`、未知状态归 `error` 并保留 `rawStatus`；`agent-subagent-ui.test.js` 实时更新（保留展开状态、更新状态/步数/工具/token）；`agent-subagent-loop.test.js` C 用例（`agent-subagent-update` 节流 ≥200ms、终态前停止）；E2E `delegate:card-complete-and-history-restore`。 |
| **AC-13** 历史还原：重载后从 `message.agent.subagents` 还原（不显示实时动画）；`outputPreview` 超限先截断、总摘要 ≤64KB | **通过** | 独立验收「AC-13」：`appendHistoryTimeline` 从 `agent.subagents` 渲染卡片、`data-history==='true'`、无 `agent-spin`；无 `subagents` 不渲染卡片；`agent-subagent-ui.test.js` 历史顺序（todo → 子卡片 → 步骤）、`boundSubagentSummary` 4KB 截断；`agent.js` `boundSummary` 64KB 内优先保留紧凑字段（C notes §2.4）；E2E 重载断言 `data-history="true"`、`open=false`、无 `.agent-spin`。 |
| **AC-14** 归属与状态行：子等待审批时卡片/状态行显示「等待审批（子 Agent「name」）」；父状态行显示运行中子 Agent 数「正在等待子 Agent（1/2 运行中）」 | **通过** | 独立验收「AC-14/AC-15」：`Agent.statusText` 对 `awaiting_approval` 子输出含「等待审批（子 Agent「reviewer」）」；运行中子 + `subagentMaxConcurrent:2` 输出「正在等待子 Agent（1/2 运行中）」；`agent-subagent-ui.test.js`「statusText…」「renderAgentStatus…」同断言；卡片状态徽标「等待审批」。 |
| **AC-15** 收起全部与共存：「收起全部」同时收起子卡片；无子 Agent 的 run 不出现空卡片；子 run 的 todo 不渲染到父时间线（与父 todo 面板不冲突） | **通过** | 独立验收「AC-14/AC-15」：`syncSubagentCards` 空列表清空卡片节点（无空卡片）；`agentUi.js` 收起选择器含 `details.agent-subagent-card`（静态断言 + `agent-subagent-ui.test.js` 收起全部用例）；`agent-subagent-ui.test.js`「subagent card has no nested todo/tool cards; todo panel stays first」；`agent-subagent-loop.test.js`「child text/tool events stay out of the parent timeline」。 |
| **AC-16** 运行记录查看器：子卡片「查看完整记录」可打开子 run 完整记录（`get-agent-run(childRunId)`）；默认运行记录列表不列子 run，可按需展开 | **通过** | 独立验收「AC-6/AC-10」断言默认 `listRuns` 不列子 run、`includeSubagents` 可列；`agent-subagent-ui.test.js`「openSubagentRecord loads the child run record…」「buildRunRecordData…」「child run record view shows subagent identity…」「parent record view has no subagent section when no delegation」；`agentUi.js` 子卡片「查看完整记录」→ `createRunRecordElement(childRunId,{scope:'subagent'})`（C notes §2.2）；`openRecoveryRunRecord` 排除子记录。 |

### 3.4 D 阶段（AC-17..AC-23）

| AC | 结论 | 证据 |
|---|---|---|
| **AC-17** 并发上限：默认 2（可配 1–4），第 3 个同时运行返回 `concurrency_limit`（明确错误、不排队挂起），父可继续；同一 root 内名称唯一，重名返回 `duplicate_subagent_name` | **通过** | 独立验收「AC-17: configurable maxConcurrent=1…」：第 2 个并发被 `concurrency_limit` 拒绝、第 1 个结束后允许；「subagent_limit…」：重名（含已结束的同名子）返回 `duplicate_subagent_name`；`agent-subagent-recovery.test.js` 第 3 个并发/重名/单根闸门；`agent-subagent-loop.test.js`「D: a third concurrent spawn returns concurrency_limit…」+ E2E `concurrency:third-spawn-rejected`。 |
| **AC-18** 深度上限：默认 1（可配 1–2），`depth===maxDepth` 子 run 不再有委派工具；超过深度上限请求被拒绝并说明 | **通过** | 独立验收「AC-5」子（maxDepth 1）无委派工具；`agent-subagent-loop.test.js`「D: at depth === maxDepth…」：maxDepth 2 时父/子有、孙无委派工具，`runtime.checkSpawn` 返回 `depth_limit`；`agent-subagent-recovery.test.js`「depth === maxDepth -> depth_limit; maxDepth 2 allows one nested level」；`agent-subagent-manager.test.js` 深度闸门。 |
| **AC-19** 预算与终止：子步数上限默认 12（1–50）、工具调用上限 60（1–200）、token 预算默认父剩余 50%；超限子终止并显示原因；父可继续；单根累计子 Agent 上限 4，超出返回 `subagent_limit`；不静默截断 | **部分通过** | 通过部分：独立验收「token budget…」：子 token 超出预留 → `stopReason/status:'budget_exceeded'`、`diagnostic` 含「token 预算」、`agent-limit{kind:'budget_exceeded',scope:'subagent',subagentId:'sa-1'}`、父继续 `completed`；「subagent_limit…」：第 5 个子在审批前被拒（`subagent_limit`）；`agent-subagent-budget.test.js` 工具调用超限 `budget_exceeded` + 父继续、`reserveChild` 预留/结算/回滚、步数 `max_steps`；`agent-subagent-loop.test.js` 子 `max_steps`。**差异**：单根上限 4 为硬编码 `DEFAULT_MAX_SUBAGENTS_PER_ROOT`，未在设置页提供可调项（arch §5.1 写范围 1–8；d-notes §5 明示未配置化；PRD AC-19 仅要求「上限 4」）。因此判部分通过，列观察项，不阻断。 |
| **AC-20** 父子取消：父运行中点停止或关闭窗口 → 先取消全部子 run（子终态 `cancelled`）再收尾父；无残留 controller/进程；取消子时挂起审批被取消，子不再执行 | **通过** | 独立验收「AC-20」：`shutdownAgentRuns(500)` 在子挂起写审批时 → 子 `agent-subagent-end{stopReason:'cancelled',status:'cancelled'}`、文件未创建、`getActiveAgentRunCount()===0`、`getActiveSubagentCount()===0`、`broker.pending.size===0`；`agent-subagent-loop.test.js` 父 abort 用例（子 `cancelled`、挂起审批取消、不写文件、activeRuns 归零）；E2E `cancel:parent-stop-cancels-child`（真实 `stopChatRequests()`）；`drainDescendants` 子优先 + 2s 预算（`agent-subagents-a.test.js`）。 |
| **AC-21** 用量观测：父 `stream-end.usageTotal` 含子 run 用量；子卡片显示 token；运行记录含子 run 用量汇总；子用量不重复计入父 | **通过** | 独立验收「AC-21」两层嵌套（孙级）：父自身 10+5=15、子自身 20+5+30=55、父总计 70，子 `agent-subagent-end.usage.total_tokens===55`、孙 `30`，父 run-end `usageTotal.total_tokens===70`，父 assistant 记录用量仅 `[10,5]`（不重复计）；`agent-subagent-budget.test.js` 10+40+20=70 用例；卡片 token 由 `agent-subagent-update/end.usage` 显示（独立验收 AC-12）；记录查看器子区块 usage（`agent-subagent-ui.test.js`）。 |
| **AC-22** 重启对账：子 run 运行中杀应用，重启后父子 run 均标 `interrupted`，父消息卡片显示「已中断」；子 run 不生成独立对话消息；`continueFromRunId` 传子 runId 返回 `subagent_not_continuable` | **通过** | 独立验收「AC-22」：`RunStore` 父子均 running → `markInterruptedRuns()` 返回 2，父子均 `interrupted`，子 `run-end{reason:'parent_interrupted'}`、父无 reason；`reconcileChats` 只生成父消息（子无独立消息）且父消息 `agent.subagents` 含子卡片 `status:'interrupted'`；`summarizeRun` 子状态 interrupted；`handleAgentRequest({continueFromRunId: childRunId})` → `stream-error` code `subagent_not_continuable`、无模型请求、不新建 run；`agent-subagent-recovery.test.js` 12 项 + E2E crash/verify 两阶段（真实崩溃后新进程对账，`marked:2`）。 |
| **AC-23** 数据兼容与回滚：v2.3.0 的 chats/run 记录/导出可读、旧字段不删；新增字段只增不改；`schemaVersion` 仍为 2；关闭开关后行为回 v2.3.0；回滚到 v2.3.0 未知字段被忽略、父子 run 记录仍可只读查看、不崩溃 | **通过** | 独立验收「AC-23」：`export.js` `schemaVersion: 2`；旧 header 无子字段读取为 `depth:0/parentRunId:null/rootRunId:runId` 且文件不改写、`summary.agent.subagents` 无；「disabled」用例覆盖关闭开关无委派工具/事件/记录/投影（回 v2.3.0 行为）；`agent-subagent-recovery.test.js`「unknown future fields in a run header/records are ignored on read (rollback safety)」「legacy run readable」；全量 68/954 无回归。 |

## 4. 重点独立核验清单（工单第 4 条，逐项结论）

1. **开关默认关闭等价 v2.3.0**：通过。独立测试「disabled」断言无委派工具、无 `agent-subagent-*` 事件、无 `subagent-start/end` 记录、`agent-run-start` 无 `subagents` 投影、无子 run 文件；system prompt 无 subagent 指引；既有 v2.3 全量测试通过。
2. **权限收紧矩阵 3×4 + 不变量**：通过。10 组有效组合逐项命中；`full-auto` 永不继承；父 readonly 时子 ask 工具全部 `permission_mode_denied` 且不弹审批（独立真实 loop 验证）；子 rank ≤ 父。
3. **工作区边界**：通过。子 workspace 同 id/path；模型传入 `workspaceId/workspace/path` 被忽略；子 `write_file ../` 被拒且不弹审批、不落盘。
4. **子不读父对话**：通过。子请求仅 systemContent + 一条 user(task)；独立测试断言子请求无父任务文本；`agent-subagent-loop.test.js` 同断言。
5. **审批归属**：通过。子 `requestId` 派生 `#sa1/#sa2` 不串号；`subagent:{subagentId,name,depth}` 元数据；父子/多子审批独立应答（独立 ApprovalBroker 逆序 resolve + 真实 loop）；跨 requestId resolve 为 `stale`；子文本不进父 stream-chunk。
6. **结果有界**：通过。`output` 8000 字截断 + `truncated`；`diagnostic` 4096 字节、脱敏、去控制符；`outputSchema` 失败语义（真实 loop 非 JSON/合法 JSON 两例）与「不塞 structured」。
7. **闸门与错误码**：通过。`concurrency_limit`（可配 1–4，独立验证 maxConcurrent=1）、`depth_limit`、`subagent_limit`（第 5 个，审批前拒绝）、`budget_exhausted`（token 与工具调用、审批前 `checkSpawn`）、`duplicate_subagent_name`；全部显式错误不排队、不静默截断。
8. **父子取消与重启对账**：通过。父停止/`shutdownAgentRuns` → 子 `cancelled`、挂起审批取消、无文件、无残留 controller；父子同批 running → 都 `interrupted`（子 `parent_interrupted`）、子无独立消息、父消息卡片「已中断」、`continueFromRunId(child)` → `subagent_not_continuable` 不建 run。
9. **用量**：通过。父 `usageTotal` 含子（含孙）用量且仅加一次（独立两层嵌套 15+55=70）；父 assistant 记录仅自身；子卡片/记录含子用量。
10. **历史还原与 UI**：通过。9 态卡片（独立断言 9 个状态标签）、`failed`→`error`、未知→`error`+raw；历史 `data-history="true"` 无 spin；状态行「等待审批（子 Agent「name」）」「正在等待子 Agent（r/max 运行中）」；收起全部含 `details.agent-subagent-card`；记录查看器子区块；设置页 5 字段；无空卡片；子 todo/工具卡不进父时间线。
11. **外部引擎不注入**：通过。独立测试 `backend:'codex-cli'` 无委派工具、无 subagent 指引；`delegationAllowed` 条件含内置判断。
12. **数据兼容与回滚**：通过。`schemaVersion: 2`；旧 header/summary 可读且不改写；关闭开关回 v2.3.0；未来字段忽略。

## 5. 缺陷与观察

**未修复缺陷**：
- 无阻断、无应修级产品缺陷。

**低优先 / 观察（3 条）**：
- **O1（低）AC-19 单根上限未配置化**：`DEFAULT_MAX_SUBAGENTS_PER_ROOT=4` 硬编码（`runtime.js:25`），设置页 5 字段不含单根上限（arch §5.1 写默认 4、范围 1–8）。PRD AC-19 只要求「上限 4」，故不阻断；AC-19 记部分通过。
- **O2（低）子 run 的 `agent-limit{scope:'subagent'}` 不覆盖 `max_steps`**：`max_steps` 仅通过 `agent-subagent-end.stopReason`/`data-status=max_steps` 表达，未另发 `agent-limit`（d-notes §5 自认）。
- **O3（低）`subagents.enabled` 关闭时旧数据/回滚的「v2.3.0 二进制打开 v2.4 数据」未实测**：独立验证了旧数据读取兜底与 schemaVersion=2、关闭开关行为；但未实际安装 v2.3.0 程序打开 v2.4 产生的 chats/run 文件（需打包版，当前环境未做）。
- 另：`docs/test-change-log-v2.md` §19 由客户端已登记 A–D 测试变更（本轮独立验收的 22 项追加登记，见 §10）。
- UI 走查（`docs/reviews/ui-v2.4-review.md`，参考）：3 个低优先 UI 缺陷 U-01..U-03 均已修并复测（委派工具卡目标列、结果截断提示样式、aria-label「已收紧」）；L-01..L-03 低优先/口径偏差未修（收起全部按钮 title 未提子卡片、规格与实现两处口径差异）。

## 6. 覆盖缺口（非缺陷）

- E2E `test:subagent` 的并发场景用「预注册 2 个活跃子节点」触发闸门（loop 内工具调用串行，真实并发子 run 在单父模型流里天然串行）；真实多子并发只由独立 ApprovalBroker/manager 单测覆盖。
- E2E 未覆盖深度 2 的孙 Agent 预算结算（loop 单测 + 本轮独立两层嵌套用量测试覆盖）。
- 无打包版安装/升级/回滚实测（v2.3.0 ↔ v2.4 数据互读）；无真实模型委派体验走查（UI 规格中的手工矩阵未做）。
- 真实 Codex/DSH 外部引擎与子 Agent 的交互未冒烟（外部不注入，设计上隔离）。
- `agent-subagent-update` 节流事件未写 run JSONL（仅事件，d-notes 明示）。

## 7. 验收期间并行改动说明

- 23:23 开始时工作区干净（仅 `release-notes-v1.2.5.md` 未跟踪）；初始快照 67/932。
- 23:40–23:41 并行 UI 走查修复落地（未提交）：`src/js/agentUi.js`（委派工具目标显示 `subagent`/`send_message`/`interrupt_agent` 名称、子卡片 aria-label 增加「已收紧」）、`src/assets/css/agent.css`（`.agent-subagent-output-note` 样式）。
- 我在 23:40:43 新增 `test/unit/agent-v2.4-acceptance.test.js`（22 项）。
- 最终快照 23:43:48–23:45:40 在含上述 UI 改动的状态下重跑七条命令全部 exit 0（68/954）；这些改动为展示层增强，不改变 AC 判定。
- 未改 `src/`、未改既有测试、未 commit；工作区未跟踪：`release-notes-v1.2.5.md`（用户原文件，勿动）、`test/unit/agent-v2.4-acceptance.test.js`（本轮新增）；已修改未提交：`src/js/agentUi.js`、`src/assets/css/agent.css`（并行 UI 修复）。

## 8. 遗留风险

- 单根上限 4 不可配（O1）若后续产品要求 1–8 可配，需扩设置字段并同步 `ipc.js` 白名单与 `agent-m3-acceptance` 的 `exposed.agent` 精确断言。
- 子 Agent 真实并发（多个子同时运行）在单父串行工具循环下不可达，并发闸门只在 manager/runtime 单测与预注册场景验证；若未来改为并行工具执行，需补真实并发 E2E。
- v2.3.0 二进制回滚打开 v2.4 数据未实测（O3）。
- 打包版（`npm run dist`）未验证；`package.json` version 仍 2.3.0（发布阶段处理）。

## 9. 最终结论

**v2.4 子智能体 A–D 独立验收通过**：23 条 AC 中 22 通过、1 部分通过（AC-19，仅「单根上限可配」差异，PRD 未强制）、0 未通过、0 未验证；无阻断/应修缺陷；七条全量命令全绿（68 套件 / 954 项，含本轮独立验收 22 项）。建议发布前确认 O1 是否需要在发布说明中标注「单根上限固定 4」。
