# chat-in-one v2.4.x 遗留清理记录（2026-12-22）

- 基线：HEAD `3b3000d`（v2.4.0 已发布；工作区干净，仅未跟踪 `release-notes-v1.2.5.md`）
- 性质：v2.5 之前的质量清理批次，不做新功能
- 依据：`docs/reviews/security-review-v2.4.md` §2–§3/§7、`docs/agent-v2.4-d-notes.md` §5、`docs/reviews/ui-v2.4-review.md` L-01..L-03、`docs/agent-v2.4-acceptance-report.md` §7（O1–O3）、`docs/agent-v2.4-project-handoff.md` §6
- 约束：只改 `src/`、测试与 `docs/` 下的 notes；未改 `package.json` version、未 git commit/push、未动 `release-notes-v1.2.5.md`

## 1. 改动文件

修改（生产代码）：
- `src/js/main/store.js` — `DEFAULT_AGENT_SETTINGS.subagents.maxSubagentsPerRun = 4`；`normalizeSubagentSettings` 增 `maxSubagentsPerRun`（clamp 1–8）
- `src/js/main/ipc.js` — get-settings/save-settings 的 subagents 兜底对象与 6 字段白名单（经 `normalizeSubagentSettings` 透传）
- `src/js/settings.js` — 设置页 `maxSubagentsPerRun` 回填/校验/保存（`#agent-subagents-max-subagents`，1–8）
- `index.html` — `#agent-subagents-max-subagents` 字段（`单次任务累计子 Agent 上限（1–8）`）
- `src/js/main/agent/subagents/runtime.js` — `maxSubagentsPerRun` 读取；`spawn` 外层 try/catch/finally（V24-7）；`sendMessage` 透传 `steer_queue_full`
- `src/js/main/agent/subagents/manager.js` — `resolveNode` 去掉裸 subagentId 全局回退（V24-5）；`steerQueue` 16 条 / 32KB 上限（V24-6）；`releaseRoot`（V24-6）
- `src/js/main/agent/loop.js` — 预算池改走 `getBudgetPool(run.runId, …)` + finally `releaseBudgetPool(run.runId)`（V24-4）；root finally `releaseRoot(run.runId)`（V24-6）；`maxSubagents` 取 `maxSubagentsPerRun`
- `src/js/agent.js` — `subagentWorkspaceCache`（`agent-subagent-start` 缓存，含 orphan 路径）；child 审批 orphan 兜底优先子 workspace / 回退父 run-start 上下文（V24-8）
- `src/js/agentUi.js` — 审批卡 `collectApprovalView` 在 `subagent` 存在时优先显示子 run workspace（V24-8）；「收起全部」`title` 提子卡片（L-01）
- `docs/ui-v2.4-spec.md` — L-02/L-03 口径对齐 + 新增 `maxSubagentsPerRun` 6 字段设置页/§5 文案（只改文档）

修改（测试）：
- `test/unit/agent-subagent-manager.test.js` — +5：V24-5 跨树单测、V24-6 steerQueue 上限、V24-6 releaseRoot、V24-7 spawn 异常、O1 maxSubagentsPerRun
- `test/unit/agent-subagent-loop.test.js` — +1（O1 真实 loop maxSubagentsPerRun:2）；max_steps 测试补 O2 `agent-limit` 断言与 V24-6 releaseRoot 断言
- `test/unit/agent-subagent-budget.test.js` — +2（深度 2 孙 Agent 用量结算；V24-4 getBudgetPool/releaseBudgetPool 接线）
- `test/unit/agent-subagent-ui.test.js` — 设置页 6 字段断言更新；+1（V24-8 orphan 审批工作区缓存）；+ L-01 title 断言与 max_steps limitKind
- `test/unit/agent-subagent-renderer.test.js` — +1（V24-8 审批卡优先子 workspace）
- `test/unit/agent-subagents-a.test.js` — 默认值/归一化加 `maxSubagentsPerRun`；manager 调用改 `node.key`
- `test/unit/agent-subagent-recovery.test.js` — manager 调用改 `node.key`；设置归一化断言改 6 字段（clamp 8）
- `test/unit/agent-m3-acceptance.test.js` — `exposed.agent` 精确断言补 `maxSubagentsPerRun: 4`（2 处）
- `test/unit/agent-v2.4-acceptance.test.js` — 设置默认/clamp 断言改 6 字段
- `test/electron/agent-subagent.cjs` — settings 检查改 6 字段（新增 `agent-subagents-max-subagents`，values `['2','4','1','12','60']`，deepEqual 加 `maxSubagentsPerRun`）；`manager.finishSubagent(node.key)` 适配
- `docs/test-change-log-v2.md` — 追加 §20 本轮清理章节

新增：`docs/agent-v2.4.x-cleanup-notes.md`（本文件）

## 2. 逐项处理结果

| # | 项 | 状态 | 处理 / 证据 |
|---|---|---|---|
| 1 | **O1 / AC-19 单根累计上限可配** | 完成 | `settings.agent.subagents.maxSubagentsPerRun`（默认 4，1–8）：`store.js` 默认+clamp → `ipc.js` 投影/save 白名单 → `settings.js` + `index.html` `#agent-subagents-max-subagents` → `runtime.js` 读取 → `loop.js` 预算池 `maxSubagents`。`agent-m3-acceptance` 的 `exposed.agent` 精确断言已同步（加 `maxSubagentsPerRun:4`）；设置页从 5 字段→6 字段（UI 测试 + E2E `settings:subagent-fields`）。`docs/ui-v2.4-spec.md` §5 更新。测试：manager O1（2/8/clamp 99→8）、loop O1 真实 handleAgentRequest（`maxSubagentsPerRun:2` → 第 3 个 `subagent_limit` 在审批前拒绝、无第 3 子 run、父继续）。 |
| 2 | **V24-4 `getBudgetPool`/`releaseBudgetPool` 死代码** | 完成（选「root finally 调 releaseBudgetPool」） | 选该方案的理由：删除会删掉既有 `agent-subagent-budget.test.js` 的 getBudgetPool 缓存断言（测试红线不删断言）并破坏公共 API；接线后两条 API 均成为生产代码：`loop.js` 根池改 `getBudgetPool(run.runId, {..., maxSubagents})`，finally `releaseBudgetPool(run.runId)`。测试：budget 新用例 spy `getBudgetPool` 收到 runId/maxSubagents 6、`releaseBudgetPool` 收到 runId、run 后重新 get 是新池（used=0）。 |
| 3 | **V24-5 `resolveNode` 全局回退** | 完成 | 去掉 `for (nodes.values())` 的裸 subagentId 全局回退：只认内部 key 或显式 `rootRunId`（`getSubagent(id, rootRunId)` 增可选参数）；所有测试调用改传 `node.key`。新增跨树单测：两树同名 `sa-1`，裸 id `getSubagent('sa-1')===null`、`finishSubagent('sa-1')===false`、只有 `a.key` 能结束 a 树、b 不动。 |
| 4 | **V24-6 steerQueue 上限 + root 结束清理** | 完成 | `steerQueue`：`MAX_STEER_QUEUE_LENGTH=16`、`MAX_STEER_QUEUE_BYTES=32KB`；超出返回 `{ok:false, code:'steer_queue_full', message}`（**拒绝**，不静默丢最旧；父模型拿到明确错误），`runtime.sendMessage` 透传 code/message。清理：新增 `manager.releaseRoot(rootRunId)`（删 tree/节点/controller，仍在 running 的先 abort 再 `finishSubagent(...,'cancelled')`），`loop.js` 根 finally 在 finishRun 之后调用；`drainDescendants` 语义不变（不负责清）。测试：manager steerQueue 16 条截断、5×2000 汉字 30000B 第 6 条被拒、消费后可再发；releaseRoot 只清该 tree、其他 tree 保留、activeControllers 递减；loop 测试断言 run 结束后 `listSubagents(runId)===[]` 且 active 0。 |
| 5 | **V24-7 `spawn` 外层 try/catch/finally** | 完成 | 把 `spawn` 主体包进 `runSpawn()` + 外层 `try{return await runSpawn()}catch{…}finally{…}`：catch 里 `budgetPool.cancelChild(reservation)`（`budgetSettled` 防重）、`finishSubagent(node.key,'error')`、`runStore.finishRun(childRun.runId,{status:'error'})`；finally 停 `updateTimer`、`updateEnded=true`、移除 child abort listener。异常返回 `{ok:false,error:{code:'subagent_run_failed', message}}`。单测模拟 `host.buildToolSchemas` 第 1 次抛错：node→error/finished、active 0、pool reserved 0、child run-end error、随后正常 spawn 不受阻。 |
| 6 | **V24-8 子审批 orphan 兜底缺 workspace** | 完成 | `agent.js` 增 `subagentWorkspaceCache`（`agent-subagent-start` 缓存 `{id,name,path}`，上限 32；`handleEvent` 与 `handleOrphanApprovalEvent` 两路都缓存）；child 审批（派生 requestId）orphan 路径：subagentId 命中缓存优先，其次父 requestId 的 run-start context，再回退 `data.chatId`；`syncApprovals` 传 `subagentWorkspaces`。`agentUi.collectApprovalView` 在 `subagent` 存在时按 `agent.subagentWorkspaces` → `agent.subagents[].workspace` → target → workspace 顺序取 `workspaceName`。测试：renderer 单测（live 子 workspace / 缓存 map / 回退父 / 父审批不受影响）；UI 测 orphan 流程（缓存命中=子工作区，未命中回退父 run-start 工作区，resolved 清 pending）。 |
| 7 | **UI 走查 L-01..L-03** | 完成 | L-01：`agentUi.js` collapse-all `title` 改「收起本消息内的全部步骤、工具卡片和子 Agent 卡片」+ UI 测试断言。L-02/L-03：只改 `docs/ui-v2.4-spec.md`（§1.3 output-note 文案按实际显示长度、§2.5 名称「后端硬上限 24 字，UI 再 80 字截断+CSS 省略」、§1.4 title、§5 6 字段与错误文案），未改实现。 |
| 8 | **O2 子 run `max_steps` 补发 `agent-limit{scope:'subagent'}`** | 完成（核对后发现 HEAD 已有实现，无需改代码） | `loop.js:795-798`（D 阶段 `2010ecf` 引入）在 `step===maxSteps` 已发 `agent-limit{kind:'max_steps',limit:maxSteps,scope:'subagent',subagentId}`，经 `createChildReply` 的 `agent-limit` 分支转发到根 requestId；`agent.js` 已有 `agent-limit{scope:'subagent'}` 处理且 `syncNotices` 不弹父「任务已停止」。补测试：loop 的 child max_steps 用例断言该事件 `{kind:'max_steps',scope:'subagent',subagentId:'sa-1',limit:1}`；UI 测 max_steps 的 `limitKind`。 |
| 9 | **E2E 深度 2 孙 Agent 预算结算** | 完成（单测） | `agent-subagent-budget.test.js` 新增：maxDepth 2 下 5 次模型用量 10/20/40/30/50 → grand 40、child 20+40+30=90、parent 10+90+50=150（只算一次）；三 run `run-end.usageTotal` 分别 150/90/40；parent assistant 记录只含自身 [10,50]；全部 completed。 |
| 10 | **`agent-subagent-update` 节流事件不写 run JSONL** | 保持仅事件（不做） | 理由：`agent-subagent-update` 是 ≥200ms 节流的显示态进度事件（step/phase/lastToolTitle/usage/duration），写 JSONL 会放大（一个子 run 数十条）且与 `subagent-end`/`run-end` 的终态审计重复；写入无审计价值。事件通路已覆盖 UI 实时卡片。 |
| 11 | **`docs/test-change-log-v2.md` 追加本轮** | 完成 | 见 §20（本轮 v2.4.x 遗留清理）。 |

## 3. 测试结果（2026-12-22，清 `$env:ELECTRON_RUN_AS_NODE=$null`）

- `npx jest --ci --runInBand`：**68 套件 / 966 项全部通过**（基线 68 / 956，+10：manager +5、budget +2、loop +1、ui +1、renderer +1）
- `npm run test:subagent`：main **9** + crash 1 + verify 1（`passed:true`）
- `npm run test:electron`：**73**
- `npm run test:agent`：main **48** + crash 1 + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：**27**
- `npm run test:external`：**13**

全部 exit 0。

## 4. 未做项与理由

- 除第 10 项（选择不做）与第 8 项（HEAD 已有实现，只补断言）外，无可做未做项。
- 没有新增单独的 Electron E2E 覆盖 `maxSubagentsPerRun` 的端到端委派（loop 单测已覆盖真实 handleAgentRequest 的 `subagent_limit`）；E2E `settings:subagent-fields` 已扩展验证第 6 字段的默认值/禁用/保存。
- 未改 `docs/agent-v2.4-acceptance-report.md` 的既有结论、`package.json` version、`release-notes-v1.2.5.md`；未 git commit/push。
