# chat-in-one v2.2 M2 独立验收报告（外部引擎结构化事件 eventMap + 审批桥 approvalBridge）

- 日期：2026-12-18
- 验收人：测试工程师（独立验收）
- 项目：`D:\Program\Compiler\GitFile\chat-in-one`，HEAD `88d0e63`（`feat(v2.2): M2 external engine structured events (eventMap) and approval bridge`）
- 环境：Windows 11 10.0.26300 / Node v24.13.0 / Electron 43.2.0
- 依据：`docs/agent-v2.2-prd.md` §6.3（AC-12..AC-16）、§6.1–6.2（M1 AC 不回归）；`docs/agent-v2.2-arch.md` §2.9、§8 M2 里程碑、§10 M2 验收检查点；`docs/agent-v2.2-m2-notes.md`；`docs/agent-v2.2-m1-acceptance-report.md` §13
- 范围：M2 的 L2 结构化事件（eventMap）+ 审批桥（approvalBridge）。M3（todo、审批交互打磨）不在范围。
- 只读验收：未改 `src/`、未 git commit；仅写本报告。

## 1. 结论

**通过（可进入 M3）**（附 4 条低优先缺陷与若干覆盖缺口，不阻断）。

- 六条命令全绿（23:25:05–23:26:28 快照，清 `ELECTRON_RUN_AS_NODE`）：`npm test -- --ci --runInBand` **37 套件 / 462 项**；`npm run test:external` **12 项**；`test:electron` 60；`test:agent` 48+3；`test:stress` 7+1；`test:agent-only` 27。
- AC-12..AC-16 四态：**通过 1 条（AC-12）、部分通过 4 条（AC-13/14/15/16）、未通过 0、未验证 0**。核心 L2 事件链路（command 工具卡、command 审批 allow/deny 的 Electron 真实 DOM 场景）有真实链路证据；fileChange 审批、并发计数、usage 显示等只有单测/代码证据，列覆盖缺口。
- 核实要点通过：eventMap 工具卡/步骤/usage 事件已接；审批桥 allow/deny/cancel、超时 fail-closed、未知 fail-closed、readonly auto-decline 均有单测；全 `src/js` 无 `acceptForSession`/`acceptWithExecpolicyAmendment`/`applyNetworkPolicyAmendment` 命中，无 raw JSON-RPC id 泄漏；审批响应只能走 broker 的 requestId+approvalId。
- **M1 AC 未回归**：M1 复验结论的 8 通过 / 3 部分（AC-4/6/26）/ 1 未验证（AC-10）保持不变；M1 的 `agent-v2.2-m1-acceptance.test.js` 13 项按 L2 合同更新后全过，M1 旧 9 项 `test:external` 也全过。
- standard 档未开放**符合 PRD §2.3**：`permissionModes=['readonly']`，`mapPermissionMode` 把 standard/full-auto 收为 readonly 并 notice，UI「标准（外部引擎待验证）」置灰；冒烟报告 §3 说明 standard 承诺未达门槛。

## 2. 复跑结果（23:25:05–23:26:28）

| 命令 | 结果 | 较 M1 复验（35/436） |
|---|---|---|
| `npm test -- --ci --runInBand` | **37 suites / 462 tests passed**（exit 0） | +2 套件 / +26 项：新增 `agent-external-eventmap.test.js` 13 项 + `agent-external-approval.test.js` 10 项 + `agent-external-ipc.test.js` +3 集成用例 |
| `npm run test:external` | **12 passed**（原 9 + `l2:tool-card-command`、`l2:approval-command-modal-allow`、`l2:approval-command-modal-deny`） | 9 → 12 |
| `npm run test:electron` | 60 | 0 |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | 0 |
| `npm run test:stress` | 7 + 1 | 0 |
| `npm run test:agent-only` | 27 | 0 |

- 新增/更新测试：`test/unit/agent-external-eventmap.test.js`（13）、`test/unit/agent-external-approval.test.js`（10）、`agent-external-ipc.test.js` 13→23 中 +3 M2 集成（allow/deny/readonly）、`agent-external-process.test.js` 更新 L2 能力声明、`test/electron/agent-external.cjs` +3 L2 场景。
- 客户端对 M1 断言的更新属契约变化（level l1→l2、`external_l1_notice` 移除、只读审批响应 `-32601`→`{decision:'decline'}`），无删除测试/无 `.skip`/`.only`，未放宽断言。
- 本轮 `--ci --runInBand` 未见 Jest worker 告警。

## 3. AC-12..AC-16 逐条四态

| AC | 结论 | 证据与说明 |
|---|---|---|
| AC-12 Codex 执行命令 → 工具卡（命令、相对 cwd、状态、退出码、输出预览；完整输出在运行记录） | **通过** | `eventMap.js` commandExecution → `agent-tool-call`（`codex:command`/source external/title 执行命令/target.command+cwdRelative）→ `agent-tool-result`（status/exitCode/durationMs/outputPreview≤4000）；`recordToolResult` 写 `tool-result.content`（output+exitCode，≤2MB，可用 get-agent-tool-result 读）。`agent-external-eventmap.test.js` 断言 target.cwdRelative='.'、exitCode=0、outputPreview、record content；`test:external` `l2:tool-card-command` 真实 DOM 断言卡片 source external、tool codex:command、含「执行命令」「退出码 0」。 |
| AC-13 文件变更审批：卡片展示路径/操作类型/diff 预览；2 秒内拿不到详情 → 不弹卡、自动拒绝并提示 | **部分通过** | 单测：`agent-external-eventmap.test.js` fileChange item → title/operation/diff，`parseUnifiedDiff` 统计；`agent-external-approval.test.js` fileChange 用 itemCache 得到 target.relativePath、operation、diff.additions/deletions，`incompleteWaitMs` 超时 → `{decision:'decline'}`+`external_approval_incomplete` 且无 `agent-approval-request`。**缺口**：无 Electron E2E 的 fileChange 审批卡场景（`test:external` 只做 command 审批），未验证真实 DOM 渲染；默认 2000ms 仅常量（测试用 30ms 覆盖）；standard 未开放→生产不可达（readonly 时自动 decline）。 |
| AC-14 连续多个审批请求 → 全部进入待确认列表（计数正确）、逐项独立应答、互不串号 | **部分通过** | `agent-external-approval.test.js`「concurrent approvals resolve independently by approvalId」：2 个并发 request 各自 approvalId 不同，乱序 resolve 互不影响（p2 deny→decline，p1 等）；broker 现有 `_approvalItems` 计数路径未改。**缺口**：无 E2E/UI 断言「待确认 N 项」计数（`agentUi.updateApprovalCount` 代码存在）；只有 bridge 级单测，无 run.js 级并发集成。 |
| AC-15 外部 run 结束：状态行「Codex · 已完成/已中断/失败」、不显示「步骤 N/20」；用量为本次 run 差分，取不到显示「—」 | **部分通过** | 有：`agentUi.renderAgentStatus` isExternal 用「Codex · <phase>」替代「步骤 N/20」（`agentUi.js:461`）、`syncLiveText` 外部走 Codex 文案（`:1619-1623`）、`agent.js:statusText` 返回「Codex」；eventMap usage baseline 单测（total−baseline / last 兜底）；`run.js` 传 usageBaseline 与 usageTotal→stream-end→message.usage→chat.js tokens 显示。**缺口/问题**：无测试断言「已完成/已中断/失败」终态状态行与「Codex ·」前缀（`applyProcessState` 只给「已完成」）；`chat.js:829` 的 `if (tokens !== '—' || fullMsgObj.usage)` 在无 usage 时不渲染「—」；多次 resume 后 usageBaseline 取值有 bug（见 §7 D3）。 |
| AC-16 未知类型事件 / 无法解析协议数据 → 只发 notice，不崩溃、不中断其他对话，run 明确错误码结束 | **部分通过** | 单测：未知 item（item/started）→ `external_unknown_item` notice 不崩（`agent-external-eventmap.test.js`）；R6 连续 20 条坏行 → `external_protocol_error` 终止、超长行/协议错误 failFatal（agent-external-ipc R6 测）。**问题**：item/completed 对未知类型仍发 `agent-tool-result`+tool-result 记录（见 §7 D1）；未知 notification method 被静默忽略、无 notice（D2）；reasoning item/completed 同样发 `codex:reasoning` tool-result（D1 同根）。 |

## 4. 核实要点（任务 #W104 第 3 条）

1. **eventMap 工具卡/步骤/usage**：`turn/started`→`agent-step-start{step:1,maxSteps:null,external:true}`+step-start 记录；`item/started`/`item/completed`（commandExecution）→ agent-tool-call/agent-tool-result + `tool-call`/`tool-result` 记录；fileChange `diff`（≤200 行/16KB）；mcpToolCall→`codex:mcp:<server>.<tool>`（risk mcp）；webSearch→`codex:web_search`（risk network）；`thread/tokenUsage/updated`→usageTotal（baseline 差分或 last）；`turn/plan/updated`→`external_plan` notice；`emitStepEnd` 幂等+`agent-step-end`。单测 13 项全过（见 §2）。
2. **审批桥 allow/deny/cancel/超时/未知/readonly**：command allow→`{decision:'accept'}`、deny→`decline`、cancelRun→`cancel` 并有 `approval-decision cancelled` 记录（`agent-external-approval.test.js`）；`incompleteWaitMs` 超时→decline+`external_approval_incomplete` 无卡；4 个不支持方法→JSON-RPC error -32601+`external_approval_unsupported`（不挂起）；`permissionMode='readonly'` 对 command/fileChange 审批→`{decision:'decline'}`+`external_approval_readonly_denied` 无卡。E2E：`l2:approval-command-modal-allow` 点击「允许一次」→日志 `approval-response.decision='accept'`；deny→`'decline'`；模态文本含命令。
3. **绝不回传会话级授权**：全 `src/js` grep `acceptForSession` / `acceptWithExecpolicyAmendment` / `applyNetworkPolicyAmendment` = 0 命中；`approvalBridge.js` 只返回 `accept`/`decline`/`cancel` 三值；测试断言序列化事件+记录不含那三个字面量。
4. **不能伪造错误字段**：审批请求不含 Codex JSON-RPC 原始 `id`（`agent-external-approval.test.js` 断言 request 无 `id`/`jsonRpcId`）；`broker.resolve` 校验 `requestId+approvalId` 且只有一个活跃项（`approvals.js`），`agent-approval-response` 仍旧 handleTrusted；审批视图字段（target/args/reason/commandActions）由主进程据 Codex 原文规范化，不采信渲染层；`approvalBridge.handleServerRequest` 对未知方法 fail-closed。
5. **审批桥接线**：run.js `onServerRequest` → `approvalBridge.handleServerRequest`（Promise 由 jsonRpcClient 等待）；`onDecision` → `eventMap.handleApprovalDecision` 发 `agent-tool-start`（允许后）；取消/异常 `cancelRunApprovals(requestId)` → cancel 决定；`externalNote` 在 `agentUi.createApprovalItem` 仅 `view.isExternal` 时显示（AC-23 前置）。

## 5. M1 AC 未回归（AC-1..AC-11）核对

- 上轮复验（`docs/agent-v2.2-m1-acceptance-report.md` §13）状态：通过 8（AC-1/2/3/5/7/8/9/11）、部分通过 3（AC-4/6/26）、未通过 0、未验证 1（AC-10）。本轮复跑全量 37/462 全绿；`test/unit/agent-v2.2-m1-acceptance.test.js` 13 项全过（仅按 M2 合同更新：level l1→l2、去掉 L1 步骤断言、AC-9 只读审批改 decline），无回归。
- 抽查：AC-1/7 readiness 门禁 `externalEngines.js:212-241` 未改；AC-8 cwd 断言（acceptance 测试）仍过；AC-9 只读 `approvalPolicy:'never'` + `{decision:'decline'}` 通过；AC-11 mode 映射未改（permissionModes 仍 readonly）；M1 旧 `test:external` 9 项仍在 12 项中全过。
- 已知的 M1 部分项（AC-4 badge 无 busy 禁用态、AC-6 无重载 E2E、AC-26 无回滚实测）保持原状；AC-10 仍「未验证」——
  M2 已实现审批桥（标准档模拟下 unit/E2E 通过），但 standard 未开放，M1 口径不变。

## 6. standard 档未开放核对（PRD §2.3）

**符合。** `backendRegistry.js` permissionModes 仍 `['readonly']`（M2 未放开）；`mapPermissionMode` 对 standard 降 `readonly` + `unsupportedMode`、完整 full-auto 降 readonly + `external_full_auto_unsupported`；`agentUi.syncPermissionUi` 标准/全自动置灰「待验证」；`docs/agent-v2.2-m1-smoke-report.md` §3 记录：read-only+on-request 下只读命令直接执行、写命令被沙箱拒绝不发审批、只有显式 `sandbox_permissions:'require_escalated'` 才发 `item/commandExecution/requestApproval` → 标准档「写/命令必弹卡」未达门槛，故只开放只读。M2 的审批桥通过屏蔽/模拟 standard（`registry.mapPermissionMode` 临时替换）的 E2E 场景验证，属测试手段，不是产品开放；待补齐真实 Codex 冒烟后再开放 standard。

## 7. 未修复缺陷（低优先，不阻断）

- **D1 eventMap 未知/忽略类型 item/completed 仍发 agent-tool-result**：`eventMap.js:370-398` 的 `item/completed` 分支对 `reasoning`/任意未知 `type` 不判断，`registerItem()` 返回 null 仍调用 `resultForItem(item)`→`callPayloadForItem` 的 genericPayload → emit `agent-tool-result`（tool `codex:reasoning`/`codex:<type>`）+ `tool-result` 记录。复现（node）：`createEventMap(...).handleNotification('item/completed',{item:{id:'rs1',type:'reasoning'}})` → events 出现 `agent-tool-result`、records 出现 `tool-result:codex:reasoning`；未知 type 同时有 `external_unknown_item` notice + `agent-tool-result`。另 `registerItem` 对未知 item 的 `item/started` 仍 `state.toolCallCount += 1`（`eventMap.js:258`）。违反 AC-16「未知类型事件只发 notice」；建议 `item/completed` 仅处理已登记（非早退）item。
- **D2 未知 notification method 静默忽略，无 notice**：`run.js:421-432` 的 `onNotification` 在 `eventMap.handleNotification` 返回 false 后只处理 thread/started、error/warning/configWarning，其余直接落空，无 `external_unknown_event` notice（全仓无该码）。AC-16「未知类型事件只发 notice」不完整。
- **D3 usage baseline 多次 resume 可能算错**：`run.js findPreviousUsageBaseline()` 取上一 run 的 `run-end.usageTotal`；该值是上一 run 的**差分**（eventMap state.usageTotal 减 baseline 后），第 3 次起把差分当 thread 累计基线再减（如 thread total 100→140→180，第 3 次会得 180−40=140 而非 40）。建议存 thread 绝对累计，或 baseline 用绝对 total。
- **D4 AC-15「取不到用量显示—」未实现**：`chat.js:809` 算 `tokens = ... ?? '—'`，但 `:829` `if (tokens !== '—' || fullMsgObj.usage)` 在不带 usage 时直接不 push，界面无「—」文本。另「Codex · 已完成/已中断/失败」终态状态行无直接测试（`applyProcessState` 的 AGENT_RUN_META 只输出「已完成」等，无 `Codex ·` 前缀）。

## 8. 覆盖缺口（非缺陷，建议后续）

- **fileChange 审批无 Electron E2E**：`test:external` 只有 command 审批（allow/deny）；fileChange 审批卡（路径/操作/diff）只有 unit 视图断言；`item/fileChange/requestApproval`、`approval-incomplete` 真机流未走 E2E。
- **并发审批「待确认计数」无 UI 断言**：只有 bridge 层并发单测；`agentUi.updateApprovalCount` 的计数无 E2E。
- **usage 差分无 run.js 级集成测试**（eventMap 单测 hand-fed baseline；findPreviousUsageBaseline 无测）。
- **AC-15 状态行/用量显示无 E2E**；**AC-16 未知事件无 E2E**。
- 未做：`item/commandExecution/outputDelta`/`fileChange/outputDelta` 流式聚合（只看 `aggregatedOutput`）；`item/permissions/requestApproval` 等无 UI 透传（按 §3.5 后置）；`turn/plan/updated` 仅 notice；`chat.externalThreads` chat 级缓存仍未写入；真实 Codex 的 L2（命令审批真实弹窗、fileChange 审批）未冒烟；打包版未验。
- `docs/test-change-log-v2.md` 未追加 M2 节（notes §5 自述）；本次报告已记，待台账收口。
- M1 仍存在的覆盖缺口（AC-4 badge busy 无禁用态、AC-6 无重载 E2E、AC-26 无回滚实测）不变。

## 9. 结论与建议

M2 的 L2 结构化事件 + 审批桥**通过独立验收，可进入 M3**：核心链路有单测（eventMap 13 + approval 10）与 Electron 真实链路（test:external 3 个 L2 场景）证据，安全底线（无会话级授权、fail-closed、readonly auto-decline、无原始 id 泄漏）通过；未发现阻断/应修缺陷。上述 D1–D4 与覆盖缺口不影响 M2 里程碑判定，建议 M3 期间顺手修 D1（未知 item/completed 多余 tool-result）与 D3（usage baseline）。standard 档按 PRD §2.3 继续不开放。
