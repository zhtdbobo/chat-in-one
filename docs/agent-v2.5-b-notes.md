# chat-in-one v2.5 B 阶段（工具输出管理）实现记录

- 日期：2026-12-22
- 基线：HEAD `70b44ca`（v2.5 A 已提交；工作区干净，仅未跟踪 `release-notes-v1.2.5.md`）
- 依据：`docs/agent-v2.5-prd.md` §2.2/§3.2/AC-7..AC-13、`docs/agent-v2.5-arch.md` §3.1–3.6/§7.1/§8/§9、`docs/ui-v2.5-spec.md` §3
- 范围：只做 B 阶段（不做 C 上下文压力 / 不做 A 既有改动）；不改 `package.json` version；不 git commit/push

## 1. 改动文件

新增（生产）：
- `src/js/main/agent/spill.js` — spill 目录/文件写入、spillId 校验、分段读取、清理、代理对安全切片
- `src/js/main/agent/tools/spill.js` — `read_spill({id, offset?, limit?})` 工具（schema/prepare/execute）
- `src/js/main/agent/outputPolicy.js` — `pruneOldToolResults`、`RepeatCallTracker`、常量

修改（生产）：
- `src/js/main/agent/loop.js` — `finalizeEntry` spill 落盘/模型视图/spill 记录与事件字段/repeat 提醒；每步 fitBudget 前 `pruneOldToolResults` + `pruned` 记录；toolCtx `runId`/`spillDir`
- `src/js/main/agent/subagents/runtime.js` — childCtx.toolCtx 加 `runId: childRun.runId`、`spillDir`（子 run 各自 spill 目录）
- `src/js/main/agent/permissions.js` — `READONLY_ALLOWED_TOOLS` 加 `read_spill`；BUILTIN_PERMISSIONS/RISKS 加 read_spill
- `src/js/main/agent/session.js` — `RECORD_TYPES` 加 `spill`/`pruned`；`deleteRun` 新方法/`deleteRunsForChat`/`cleanupRetention` 清理 spill 目录；`reconcileAgentRuns` 调 `cleanupOrphanSpillDirs`
- `src/js/main/agent/tools/registry.js` — 内置工具列表加 `createReadSpillTool()`
- `src/js/agent.js` — `agent-tool-result` 读取 `spilled/spillId/spillChars`；`repeat_tool_call` notice 回填调用 `repeatCount/repeatMessage`
- `src/js/agentUi.js` — 工具卡 `.agent-tool-badges`（spill/pruned/repeat 徽标）、`.agent-tool-spill-info`/`-spill-id`、`.agent-tool-pruned-note`、`.agent-tool-repeat-note`、`.agent-tool-download-btn`；`AGENT_TOOL_META.read_spill`、`formatTarget` read_spill；`buildRunRecordData` spill/pruned 记录、`buildRunRecordView` outputStats
- `src/assets/css/agent.css` — v2.5 B 徽标/说明样式

修改（测试）：
- 新增 `test/unit/agent-spill.test.js`（8）、`test/unit/agent-output-policy.test.js`（10）、`test/unit/agent-output-loop.test.js`（3）、`test/unit/agent-output-ui.test.js`（4） —— 共 25 项
- `docs/test-change-log-v2.md` — 追加 §22

新增文档：`docs/agent-v2.5-b-notes.md`（本文件）

## 2. 实现摘要

### 2.1 spill.js
- 路径 `<runsDir>/spill/<runId>/sp-N.txt`：`runId` 经 `session.isValidRunId` 校验；`spillDirFor` 用 `path.relative` 包含校验防逃逸；`allocateSpillId` 扫已有 `sp-<n>.txt` 取 max+1（从 1 起）；`writeSpill` `mkdirSync(recursive)` 后写 UTF-8，文件超过 2MB 用 UTF-8 字节安全截断 + `…[spill 文件已截断：超过 2MB 上限]…`；返回 `{ok,id,path,chars,bytes,truncated}`。
- `isValidSpillId` `^sp-[1-9][0-9]{0,5}$`；`readSpill(runId,id,{offset,limit,runsDir|spillDir})`：含 `..`/`/`/`\`/NUL/绝对路径 → `outside_spill_dir`；合法 id 不在当前 run 的目录但别的 run 有 → `outside_spill_dir`；不存在 → `invalid_spill_id`；`offset` 非整数/负、`limit` 非整数/<1 → `invalid_arguments`；limit clamp 到 8000（默认 4000）、offset ≥0；按 Unicode 码点切片，`totalChars` 为码点数，`eof`；返回 `{ok,id,offset,limit,totalChars,eof,content}`。
- `cleanupSpillDir`（rmSync）；`cleanupOrphanSpillDirs`（无对应 .jsonl 的 spill 目录）；`sliceHeadSafe`/`sliceTailSafe` 代理对安全；`sliceUtf8Bytes`。

### 2.2 tools/spill.js
- `read_spill` 定义按 arch §3.3：`permission:'auto'`、`risk:'read'`、`mutating:false`、`source:'builtin'`、`parameters.required ['id']`。
- `prepareReadSpill`: 空/格式错 → `invalid_spill_id`；`..`/分隔符/绝对 → `outside_spill_dir`；offset/limit 非整数或负 → `invalid_arguments`（limit 夹到 8000）。
- `executeReadSpill(args, ctx)` 用 `ctx.runId` / `ctx.spillDir`，调 `spill.readSpill`；不读工作区。
- 注册：`tools/registry.js` 内置列表加入（`createReadSpillTool`，lookup/execute 始终可用）；**toolSchemas 初始不注入 read_spill**，首次 spill 成功后 `toolSchemas.push(readSpillSchema)`（`readSpillAvailable`）——否则新增 64 token schema 会把 8192 窗口的 `m2:protected-path-policy` 场景推过 `fitBudget` 触发 context_trimmed。`READONLY_ALLOWED_TOOLS` 加 `read_spill`，readonly 不弹审批。

### 2.3 outputPolicy.js
- `pruneOldToolResults(messages,{minChars:8192,headChars:4096,tailChars:1024})`：找最后一条 `role:'assistant'` 且有非空 `tool_calls` 的消息 L；`index < L` 的 `role:'tool'` 且字符串 content > minChars → `sliceHeadSafe(original,4096) + `\n…[已裁剪：旧工具结果原文 N 字符，保留头 4,096 + 尾 1,024；完整内容保存在运行记录中]…\n` + sliceTailSafe(original,1024)`；`index > L` 为最新一步受保护；不改 `tool_call_id`/配对/数组长度/入参对象；返回 `{messages,count,freedChars,prunedCallIds}`（新数组）。
- `RepeatCallTracker`: `REPEAT_THRESHOLDS [3,5,8]`；`REPEAT_MAX_KEYS 500` LRU（Map delete/re-set）；key = `tool + '\u0000' + sha1(stableStringify(normalizedArgs))`，args 序列化 ≤4KB（稳定键排序）；每档每键只返一次 `{count,threshold,message,tool}`，message ≤500；`REPEAT_REMINDER_EXCLUDED = todo_write, list_agents, send_message, interrupt_agent, skill`（`read_spill` 不排除）。

### 2.4 loop.js 接线
- `finalizeEntry`：`fullContent.length > (settings.toolResultMaxChars||24000)` → `spill.writeSpill(run.runId, fullContent, {runsDir: runStore.baseDir})` → 模型内容改 `JSON.stringify({ok: result.ok===true, _spilled:true, _modelTruncated:true, spillId, totalChars: fullContent.length, preview: sliceHeadSafe(4000)+'…'+sliceTailSafe(1000), hint:'完整结果已落盘，可调用 read_spill({id:"sp-1", offset:0, limit:4000}) 分段读取。', _untrusted, error?})`；失败结果也落盘；`entry.truncated=true`、`entry.spillId`、`entry.spillChars`；`agent-tool-result` 事件增 `spilled:true, spillId, spillChars`；`tool-result` 记录增 `spillId, spilled:true, modelChars`（content 仍 fullContent）；另写 `spill {step,callId,spillId,chars,truncated?}`。
- 每步 `fitBudget` 前：`outputPolicy.pruneOldToolResults(history)` → count>0 就替换 `history` 并写 `pruned {step,count,freedChars,callIds?}`（callIds 为附加界字段）；无变化不改。
- `RepeatCallTracker` 每个 `runAgentLoop` 调用新建（父子独立）；`finalizeEntry` 调 `record(entry.call.name, entry.parsed.args)`，命中时 `entry.modelContent += '\n'+message`，发 `agent-notice{level:'info',code:'repeat_tool_call',message,tool,count}` 并写 notice 记录（不改 content/status/error/decision/失败计数）。
- `toolCtx` 增 `runId: run.runId`、`spillDir: spill.spillDirFor(run.runId, runStore.baseDir)`。

### 2.5 子 run / session / UI
- `subagents/runtime.js`: childCtx.toolCtx 加 `runId`/`spillDir`（childRun.runId 自己的目录），子 run 可用 `read_spill` 仅读自己的 spill（全局 registry 已含 read_spill）。
- `session.js`: `RECORD_TYPES` 加 `spill`/`pruned`；`cleanupRetention`/`deleteRunsForChat`/`deleteRun` 删 run 文件时 `rmSync(<baseDir>/spill/<runId>,{recursive:true,force:true})`；`reconcileAgentRuns` 调 `cleanupOrphanSpillDirs()`。`resolveRunsDir` 已导出。
- UI：`agent.js` `agent-tool-result` 存 `spilled/spillId/spillChars`；`agentUi.updateToolCard` 渲染 `.agent-tool-badges`（spill/pruned/repeat 徽标，`data-badge`）、`dataset.spillId/pruned/repeatCount`、`.agent-tool-spill-info`（`.agent-tool-spill-id` 用 textContent）、`.agent-tool-pruned-note`、`.agent-tool-repeat-note`、`fullBtn` 条件扩为 truncated||spill||pruned、`downloadBtn` 仅 spill 显示且当前无 export IPC 时 disabled title「当前版本不支持下载」；`AGENT_TOOL_META.read_spill`、`formatTarget(read_spill)`；`buildRunRecordData` 收集 `spillRecords/prunedRecords`、`runRecordCardCall` 透传 spill/pruned、`buildRunRecordView` overview `data-field="outputStats"`「输出管理：已落盘 N 条 · 已裁剪 M 处」。所有新增文本走 `agentUiEl`/textContent，无 innerHTML。
- 额外：`repeat_tool_call` notice 在 `agent.js` 会回填最近同 tool 调用的 `repeatCount/repeatMessage`（UI 徽标/说明用）。UI 规格写 `duplicate_tool_call`，实现按 W172 任务文本用 `repeat_tool_call`（两者在 UI 都兼容）。

## 3. AC-7..AC-13 逐条对应

| AC | 状态 | 对应实现/测试 |
|---|---|---|
| AC-7 spill 触发 | 完成 | `loop.js finalizeEntry` 阈值（`toolResultMaxChars` 默认 24000）→ `spill.writeSpill` → 模型视图 `_spilled/_modelTruncated/spillId/totalChars/preview/hint` JSON；`spill` 记录 + tool-result 字段；`agent-spill.test.js` 写/截断/序号，`agent-output-loop.test.js` 端到端。 |
| AC-8 read_spill | 完成 | `tools/spill.js` + `spill.readSpill` 分段/offset/limit/eof/码点安全；`invalid_spill_id`/`outside_spill_dir`/`invalid_arguments`；`agent-spill.test.js`、`agent-output-loop.test.js`。 |
| AC-9 确定性剪枝 | 完成 | `outputPolicy.pruneOldToolResults` 头4096+尾1024+标记，最新一步保护，不删配对/不改 tool_call_id；loop 每步 fitBudget 前调用 + `pruned` 记录；`agent-output-policy.test.js`、`agent-output-loop.test.js`。 |
| AC-10 重复调用提醒 | 完成 | `RepeatCallTracker` 3/5/8 每档一次、稳定 args key、LRU 500、排除清单；loop append modelContent + `agent-notice{code:'repeat_tool_call',level:'info',message,tool,count}`；`agent-output-policy.test.js`、`agent-output-loop.test.js`。 |
| AC-11 不变量 | 完成 | 无改动执行/审批/2MB/超时/取消/失败计数路径；spill 只加字段/记录；`read_spill` auto/readonly 不弹审批；`agent-output-loop.test.js` 流程无 approval；全量回归全绿。 |
| AC-12 UI 提示 | 完成 | `agentUi.updateToolCard` 徽标/说明（spill/pruned/repeat）、`read_spill` 卡、run record `outputStats`；`agent-output-ui.test.js` 4 项；textContent only。 |
| AC-13 外部引擎与回归 | 完成 | 外部引擎不走 `loop.js` 该路径（只改 builtin loop）；全量 7 条回归通过；无 external 文件改动。 |

## 4. 测试

- `npx jest --ci --runInBand`：**75 套件 / 1021 项全部通过**（基线 71 / 996，+4 套件 +25 项：`agent-spill` 8、`agent-output-policy` 10、`agent-output-loop` 3、`agent-output-ui` 4）
- `npm run test:subagent`：main 9 + crash 1 + verify 1；`npm run test:electron`：73；`npm run test:agent`：48+1+3；`npm run test:stress`：7+1；`npm run test:agent-only`：27；`npm run test:external`：13 —— 全部 exit 0
- 既有 `test/unit/agent-loop.test.js` 工具名断言保持不变（read_spill schema 首次 spill 后才注入，因此初始工具列表与基线一致）。

## 5. 遗留 / 偏差

- UI 规格的 `export-agent-tool-result` 下载 IPC 未实现：`.agent-tool-download-btn` 已按规格创建（有 spillId 时显示），但未接 IPC 时 `disabled` + title「当前版本不支持下载」。属 UI 规格 §3.1 的「建议」项，非 B 阶段必选。
- UI 规格写 `duplicate_tool_call` notice code，W172 任务文本写 `repeat_tool_call`：主进程发 `repeat_tool_call`，`agent.js` 两个 code 都接受（notes 记录偏差）。
- `read_spill` 的 tool schema 采用「首次 spill 后才注入」的动态门控（registry 定义始终可 lookup）；如需「一开始就出现在 tools 列表」需接受既有 8192 窗口场景的 context_trimmed 回归（见 §2.2）。
- `stream-end.contextStats`（可选）未加；`context-budget` 等 C 阶段内容不在本阶段。
- 无专有 Electron E2E 新用例（以 `agent-output-loop` 单测 + 现有 test:electron/test:agent 回归覆盖）。
- 未实现旧 run 对 `spill`/`pruned` 记录未知类型读取的问题：`RECORD_TYPES` 只为新读取器，旧 run 无这些记录自然可读（现有 unknown type 忽略语义保持）。
