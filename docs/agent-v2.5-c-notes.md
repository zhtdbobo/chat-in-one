# chat-in-one v2.5 C 阶段（上下文压力可视化）实现记录

- 日期：2026-12-22
- 基线：HEAD `932d953`（v2.5 B 已提交；工作区干净，仅未跟踪 `release-notes-v1.2.5.md`）
- 依据：`docs/agent-v2.5-prd.md` §2.3/§3.3/AC-14..AC-17、`docs/agent-v2.5-arch.md` §4.1–4.3/§7.1/§8/§9、`docs/ui-v2.5-spec.md` §4
- 范围：只做 C 阶段（不改 `fitBudget` 裁剪策略/输出消息；不做自动摘要压缩；不改 `package.json` version；不 git commit/push）

## 1. 改动文件

新增（生产）：
- `src/js/main/agent/contextBudget.js` — `buildContextBudget` 纯构建器 + 阈值常量（85/98）

修改（生产）：
- `src/js/main/agent/context.js` — `fitBudget` 只增观测：`actions`（7 种动作 kind + count）与 `oldResultsTrimmed`；所有返回路径（未超限/未知窗口/裁剪后）都带这两个字段
- `src/js/main/agent/loop.js` — 每步 `fitBudget` 后构建预算 payload、限频发 `agent-context-budget`、写 `context-budget` run 记录；85%/98% 警告每 run 一次；累计 `prunedCount`/`spilledCount`
- `src/js/main/agent/session.js` — `RECORD_TYPES` 加 `context-budget`
- `src/js/main/agent/external/run.js` — `stream-end.external` 增可选 `usageAccounting: 'thread-delta'`（只增字段）
- `src/js/agent.js` — `createRequestState().contextBudget`、`handleEvent('agent-context-budget')`、`statusText` 追加上下文段
- `src/js/agentUi.js` — `renderAgentStatus` 追加 `.request-status-context`；`buildRunRecordData` 收集 `contextBudgets`（≤50）/`spillStats`/`prunedStats`；`buildRunRecordView` 渲染「上下文」区块（内置 + 外部口径）
- `src/assets/css/agent.css` — v2.5 C 状态行/上下文区块/指标/动作/警告样式（仅用既有 token）

新增（测试）：
- `test/unit/agent-context-budget.test.js`（23 项：builder 4 + AC-17 快照 3 + loop 5 + statusText/handleEvent 2 + renderAgentStatus 2 + run-record 7）
- `test/fixtures/agent-fitbudget-scenarios.js`、`test/fixtures/agent-fitbudget-v2.4.0.json` — 从 v2.4.0 代码路径捕获的 `fitBudget` 输出快照（24 组输入：未超限、未知窗口、16 档裁剪网格、8 档当前 run 网格）

新增文档：`docs/agent-v2.5-c-notes.md`（本文件）；`docs/test-change-log-v2.md` 追加 §23

## 2. 实现摘要

### 2.1 contextBudget.js
- `buildContextBudget({step, fitted, outputReserve, toolSchemaTokens, contextWindowTokens, prunedCount, spilledCount})` 返回：
  `{step, estimatedInput, outputReserve, toolSchemaTokens, contextWindowTokens, limitTokens, remaining, percent, actions, prunedCount, spilledCount, oldResultsTrimmed, unknownWindow}`。
- `estimatedInput = fitted.estimatedTokens`；`unknownWindow = !(contextWindowTokens > 0)`，未知时 `percent/remaining/limitTokens = null`；
  `percent = Math.min(100, Math.round((estimatedInput + outputReserve + toolSchemaTokens) / contextWindowTokens * 100))`；
  `remaining = Math.max(0, contextWindowTokens - estimatedInput - outputReserve - toolSchemaTokens)`；
  `limitTokens` 取 `fitted.limitTokens`（未知窗口为 null）。
- `actions`：取 `fitted.actions` 中 `count>0` 的项（≤20），若 `prunedCount>0` 追加 `{kind:'prune_old', count: prunedCount}`。
- 额外输出 `oldResultsTrimmed = fitted.oldResultsTrimmed`（状态行 `M = oldResultsTrimmed + prunedCount` 需要）。
- 防御：负值/NaN/非数字归 0，step 至少 1，字符串 kind 截 40 字。

### 2.2 context.js fitBudget 统计（不改裁剪）
- 新增动作统计（按执行阶段顺序，count 为受影响工具消息/单元数）：
  `stub_current`、`fold_current`、`stub_old`、`fold_old`、`drop_old`、`shrink_latest`、`fold_latest`。
- `oldResultsTrimmed`：当前 run 旧步骤与历史 run 旧步骤中被 stub 或整步折叠的工具结果数（同一单元按折叠后的工具消息数只计一次）。
- 裁剪顺序、`messages` 输出、`trimmed/estimatedTokens/limitTokens/notices` 与 v2.4.0 逐字节一致；AC-17 用 24 组输入的 sha256 + 字段快照锁定（快照取自修改前的 HEAD `932d953` 代码路径）。

### 2.3 loop.js
- 每个 `runAgentLoop`（父/子独立）持有 `contextBudgetState = { prunedCount, spilledCount, lastEmitted }`：
  - `prunedCount`：B 阶段 `pruneOldToolResults` 每步 `count` 的累计（run 级）；
  - `spilledCount`：本 run `spill` 成功次数累计；
  - `oldResultsTrimmed`：本步 `fitBudget` 返回。
- 每步 `fitBudget` + `emitContextNotices(fitted.notices)` 之后构建 payload：
  - **限频**：首步必发；之后仅当 `percent` 与上次相差 ≥2 / `actions` 变化 / `contextWindowTokens` 变化 / `unknownWindow` 变化才发；每步最多 1 次。
  - 发送时：`emitter.emit('agent-context-budget', payload)`（经 `agent-event`，`type:'agent-context-budget'`）+ `runStore.appendRecord(run.runId, { type:'context-budget', ...payload })`；记录只含数字/动作摘要，无消息正文。
  - 警告：未知窗口不警告；`percent >= 85` 每 run 一次 `agent-notice{level:'warn', code:'context_pressure_high', percent, message}`；`>= 98` 每 run 一次 `context_pressure_critical`（同样写 notice 记录；与 `emittedNoticeCodes` 去重一致）。
- 子 run 同样走该路径：记录写入子 run JSONL；事件不会转发到根时间线（`runtime.createChildReply` 仅转发 approval/limit/subagent-*），父状态行不受子预算影响。

### 2.4 渲染层
- `agent.js`：
  - `createRequestState` 新增 `contextBudget: null`；
  - `handleEvent` 新 case `agent-context-budget`：校验非负有限数、`percent` clamp 0–100（0–1 小数自动 ×100 兼容）、`actions` 截 20 条、窗口 ≤0/percent 缺失视为 `unknownWindow`，保存为有界 `agent.contextBudget`；
  - `statusText`（仅内置 Agent，外部引擎提前返回）：有 `contextBudget` 时追加 `上下文 ~N%`（`Math.round` + clamp 0–100）或 `上下文 未知窗口`；`M = oldResultsTrimmed + prunedCount`，`M > 0` 追加 ` · 已裁剪 M 处旧结果`；无事件不追加。
- `agentUi.js`：
  - `renderAgentStatus`：同一文案规则；`phaseEl` 保留文本节点 + `span.request-status-context[data-level=normal|warn|bad]`，`phaseEl.textContent` 仍含完整文案；`request-status.title` 写估算明细与「接近上限（85%/98%）」；
  - `buildRunRecordData`：新增 `contextBudgets`（最多保留最后 50 条）、`spillStats`（spill 记录或 `tool-result.spillId` 去重）、`prunedStats`（pruned 记录 count/freedChars 汇总）；
  - `buildRunRecordView`：在 notices 之后、steps 之前渲染 `.agent-run-record-context[data-mode][data-level]`：
    - 内置：`.agent-context-metric[data-field=contextWindow|estimatedInput|outputReserve|percent|remaining|actualUsage|spillStats|prunedStats]`；`actualUsage` 与 `run-end.usageTotal` 并列展示「估算 vs 实际 usage」；`data-level` 85/98 徽标与 `.agent-context-warning`；未知窗口 `.agent-run-record-context-note` + `—`；actions 列表来自全部 `context-budget` 记录（≤50 条，超出追加「…仅显示前 50 条」；`prune_old` 累计值未变化时不重复显示）；
    - 外部（`header.backend` 非 builtin 或 `header.external`）：`data-mode="external"`，标题 `Codex 用量（thread 差分）` / `DSH (ACP) 用量（thread 差分）`，显示 `用量：N tokens` + 口径说明，不渲染内置窗口/百分比/动作；
    - 旧 run 无 `context-budget` 且无 spill/pruned：不渲染区块；仅有 spill/pruned 时渲染区块并显示 `—` 与统计；
    - 所有文本走 `agentUiEl`/`textContent`。
- CSS：按 UI 规格类名新增（`request-status-context`、`agent-run-record-context*`、`agent-context-metric*`、`agent-context-action*`、`agent-context-level-badge`、`agent-context-warning`），只使用既有颜色 token。

## 3. AC-14..AC-17 逐条对应

| AC | 状态 | 对应实现/测试 |
|---|---|---|
| AC-14 预算事件与记录 | 完成 | `contextBudget.buildContextBudget` + `loop.js` 每步限频发 `agent-context-budget`（字段 `step/estimatedInput/outputReserve/contextWindowTokens/percent/actions/remaining` + `limitTokens/toolSchemaTokens/unknownWindow/prunedCount/spilledCount/oldResultsTrimmed`）与 `context-budget` 记录；`RECORD_TYPES` 新增；`agent-context-budget.test.js` builder 4 项 + loop 5 项（首步/≥2% 变化才发、记录、prune/spill 统计）；旧 run 无记录可读（`buildRunRecordView` 不渲染区块用例）。 |
| AC-15 展示与警告 | 完成 | `agent.js statusText` + `agentUi.renderAgentStatus` 的 `上下文 ~N% · 已裁剪 M 处旧结果` / `上下文 未知窗口`；运行详情上下文区块（窗口/估算/输出预留/剩余/percent/实际 usage/spill/pruned 统计/actions）；85%/98% notice 每 run 一次 + 区块 warn/bad 徽标与警告文案；未知窗口不显示百分比、不警告；渲染器测试 11 项。 |
| AC-16 外部引擎口径 | 完成 | `buildRunRecordView` 按 `header.backend`/`header.external` 渲染 `data-mode="external"` 区块：`Codex 用量（thread 差分）`（`dsh-acp` 为 `DSH (ACP) 用量（thread 差分）`）+ 口径说明 + 用量，不显示内置百分比/动作；`external/run.js` `stream-end.external.usageAccounting:'thread-delta'`；渲染器测试 1 项（含 codex-cli/dsh-acp）。 |
| AC-17 不改裁剪策略 | 完成 | `fitBudget` 仅新增 `actions`/`oldResultsTrimmed`；24 组输入 `messages` sha256、长度、角色、trimmed/skipped/estimatedTokens/limitTokens/notices 与 v2.4.0 快照完全一致（`agent-fitbudget-v2.4.0.json`）；输入不被修改；未加自动摘要压缩，`#context-compress-btn`/`compressCurrentChatContext` 未改。 |

## 4. 测试

- `npx jest --ci --runInBand`：**76 套件 / 1044 项全部通过**（基线 75 / 1021，+1 套件 +23 项：`agent-context-budget.test.js` 23）
- `npm run test:subagent`：main 9 + crash 1 + verify 1；`npm run test:electron`：73；`npm run test:agent`：48+1+3；`npm run test:stress`：7+1；`npm run test:agent-only`：27；`npm run test:external`：13 —— 全部 exit 0
- 既有断言未删减/未放宽、无 `.skip`/`.only`；未修改既有测试文件。

## 5. 遗留 / 偏差

- `buildContextBudget`/事件/记录额外带 `oldResultsTrimmed`（W173 字段清单未列出，但状态行 `M = oldResultsTrimmed + prunedCount` 需要）；`context-budget` 记录与事件同形。
- `prunedCount`/`spilledCount` 采用 **run 内累计**（状态行与运行详情统计稳定；避免下一步无新剪枝时「已裁剪 M 处」消失）；`oldResultsTrimmed` 为当前步 `fitBudget` 裁剪数。`prune_old` 动作的 count 因此是累计值，运行详情动作列表只在累计值增长时显示该行，避免每步重复。
- `actions` 的 `kind` 按 W173/架构用 `stub_current/fold_current/stub_old/fold_old/drop_old/shrink_latest/fold_latest/prune_old`；UI 规格示例的 `prune|spill` 带 `callId/tool` 明细未实现（架构 §4.1 明确 `context-budget` 只含数字/动作摘要；B 的 `pruned`/`spill` 记录仍单独提供统计）。动作行用 `data-kind="prune"` 映射。
- `prunedStats` 显示「已裁剪 N 处 · 释放 X 字符」；B 的 `pruned` 记录只有 `count/freedChars`，没有每条原文/保留字符数，故未显示 UI 规格示例的「原 X → 保留 Y」。
- `limitTokens` 直接取 `fitBudget.limitTokens`（当 `outputReserve` 大于窗口时可能为负数，与 fitBudget 内部一致；UI 不展示该字段）。
- `external/run.js` 的 `usageAccounting:'thread-delta'` 只加在 `stream-end.external`（未改 run header 白名单 `cloneExternal`，避免改动 session 头字段契约）。
- 未新增 C 阶段专有 Electron E2E 用例（以 `agent-context-budget.test.js` 的 loop + 渲染器测试与既有 `test:agent`/`test:electron`/`test:external` 全量回归覆盖）。
- 未做 D 阶段内容（不在本任务范围）；未改 `fitBudget` 裁剪顺序、自动摘要压缩、`#context-compress-btn`。
