# chat-in-one v2.5 验收/安全评审缺陷修复记录

- 日期：2026-12-22
- 基线：HEAD `4144db4` + 工作区已有并行产物（UI 走查修复 `index.html`/`skillsSettings.js`/`agentUi.js`/`skills.js`/`agent.css` + 两个独立验收测试与三份报告；本任务未回退/未改独立验收测试断言）
- 依据：`docs/reviews/security-review-v2.5.md`（V25-1..V25-7）、`docs/agent-v2.5-acceptance-report.md`（D1/D2/D3、O4/O6/O10）、`docs/reviews/ui-v2.5-review.md`（§4 规格偏差）
- 约束：不 git commit/push、不改 `package.json` version、不动 `release-notes-v1.2.5.md`、不删/改独立验收测试断言（`agent-v2.5-acceptance.test.js`、`agent-v2.5-ipc-acceptance.test.js` 未改）

## 1. 改动文件

生产：
- `src/js/main/agent/skills.js` — V25-1：`isSameOrInside(rootReal, real)`；`walk` 每个条目处理包 try/catch → `errors.push({code:'skill_entry_error', ...})`；根 walk 兜底 try/catch。V25-7：`discoverSkills` 缓存命中前仅 stat 缓存根/已访问目录/候选文件，命中时不再重新枚举；缓存条目保存 `candidates/dirs/rootSig/dirsSignature`。
- `src/js/main/agent/loop.js` — V25-1：技能发现异常不再静默，发 `agent-notice{code:'skill_discovery_failed', level:'warn'}` 并写 notice 记录；V25-2：`read_spill` schema push 前检查是否已存在，追加后 `effectiveToolSchemaTokens += estimateToolSchemas([schema])` 并用于 `fitBudget` 与 `context-budget`；V25-6：发现可用项目（workspace）技能时每 run 发一次 `agent-notice{code:'project_skills_loaded', level:'info'}` 并写 notice 记录（无技能不发）。
- `src/js/main/agent/subagents/runtime.js` — V25-2：子 run `childSchemas` 过滤 `read_spill`（与父 run 相同的首次 spill 后注入门控）。
- `src/js/main/agent/spill.js` — V25-3/D3：新增 `sliceCodePoints`（单次码元扫描 + 代理对判断，不分配整文件 `Array.from`），`eof` 按已消费码点数 `offset + consumed >= totalChars` 计算。
- `src/js/main/agent/session.js` — V25-7：`cleanupRetention`/`deleteRunsForChat`/`deleteRun` 改调 `spill.cleanupSpillDir(runId, this.baseDir)`（生产接入，不再死代码）；`deleteRun` 保留（独立验收 AC-11 直接调用，作为单 run 删除 API）。
- `src/js/agent.js` — V25-5：`subagentWorkspaceCache` 键改为 `${parentRequestId}|${subagentId}`（`normalizeSubagentParentRequestId` 去除尾部 `#saN` 链）；`agent-subagent-start`（正常/ orphan 路径）按父/根 requestId 写入；orphan 子审批按 scoped key 取缓存。
- `src/js/agentUi.js` — V25-5：`collectApprovalView` 用审批 `requestId` 前缀（去 `#saN`）+ `subagentId` 查 scoped key（保留 `subagentWorkspaces.get(id)` 源码契约与裸 key 兼容回退，兼容旧测试夹具）。
- `index.html` — V25-6：技能页说明补充「项目技能自动进入模型可见技能目录，运行时提示已加载 N 个项目技能」。

文档：
- `docs/ui-v2.5-spec.md` — `duplicate_tool_call`→`repeat_tool_call`（3 处）；来源标签「工作区」→「项目」；技能页 intro 同步；`agent-context-budget` actions 形状改为实际 `{kind,count}`（`stub_current/.../prune_old`）+ 扩展字段；`M=oldResultsTrimmed+prunedCount`；剩余/实际 usage 单位、`prunedStats`「释放 X 字符」、动作行示例与实现对齐。
- `docs/agent-v2.5-a-notes.md` — `agent-skills.test.js`「22 项」→「20 项」（A 阶段原始口径）。
- `docs/agent-v2.5-c-notes.md` — 「24 组」→「26 组」（3 处，与 fixture 实际 2+16+8=26 一致）。
- `docs/test-change-log-v2.md` — §23「24 组」→「26 组」；追加 §25 本轮修复章节。
- 新增本文件 `docs/agent-v2.5-fix-notes.md`。

测试：
- `test/unit/agent-skills.test.js` — 修正符号链接逃逸用例（先 `mkdirSync` 父目录、断言 junction 真正创建、断言 `errors` 含 `skill_path_escape` 且合法技能 `good` 仍列出）；新增「根内文件符号链接允许」（无文件符号链接权限时用 lstat mock 覆盖同分支）、「条目异常记 `skill_entry_error` 不中断发现」、「缓存命中不重枚举但仍发现新技能」。
- `test/unit/agent-skills-loop.test.js` — 新增「项目技能一次 `project_skills_loaded` info notice + 记录；无技能不发」「`discoverSkills` 抛错发 `skill_discovery_failed` warn notice + 记录且 run 继续」。
- `test/unit/agent-spill.test.js` — 新增 `a😀b😀c` 的 `eof` 断言（`offset=0,limit=4` → `eof:false`、`offset=4` → `c`/`eof:true`、整段 `eof:true`）。
- `test/unit/agent-output-loop.test.js` — 新增「子 run 首次 spill 后下一步 tools 中 `read_spill` 只出现一次且工具名唯一」。
- `test/unit/agent-subagent-ui.test.js` — V24-8 断言更新为 scoped key `req-parent|sa-1`；新增「两个对话同名 `sa-1` 工作区不串」。
- `test/unit/agent-subagent-renderer.test.js` — 新增「scoped 缓存按 approval requestId 前缀查找、嵌套 `#saN` 链、未知 scope 回退父工作区不取其他对话」。

## 2. V25-1..V25-7 / D1..D3 逐项结果

| 编号 | 结果 | 说明 / 证据 |
|---|---|---|
| V25-1 / D1 | 已修 | `skills.js:245` 改 `isSameOrInside(rootReal, real)`；条目级 try/catch 记 `skill_entry_error`；根 walk 兜底；`loop.js` catch 发 `skill_discovery_failed` warn notice + 记录。`agent-v2.5-acceptance.test.js` 的 junction 逃逸用例已转绿；开发单测改为真实创建 junction 并断言 `skill_path_escape` + 合法技能仍在；新增根内符号链接允许与条目错误用例。 |
| V25-2 / D2 | 已修 | 子 `childSchemas` 过滤 `read_spill`；`loop.js` push 前检查已存在，追加后增量更新 `effectiveToolSchemaTokens`（`fitBudget`/`context-budget` 使用）。独立验收「子 run 首次 spill 后 tools 工具名唯一」已转绿；新增 loop 单测。 |
| V25-3 / D3 | 已修 | `spill.js` 用 `sliceCodePoints`（单次扫描、代理对安全、不整文件 `Array.from`）；`eof` 按已消费码点数判断。`agent-spill.test.js` 新增 emoji `eof` 用例。 |
| V25-4 | 已修（Chief，复验后） | 按复验建议统一错误码：`spill.js` 移除兄弟目录扫描，跨 run 的 spillId 与不存在统一返回 `invalid_spill_id`（`outside_spill_dir` 仅保留给路径穿越/绝对路径/NUL、`spillDir` 归属失败、realpath 越界）；同步更新 `agent-spill.test.js` 与独立验收 `agent-v2.5-acceptance.test.js` 两处断言。全量 78 套件 / 1091 项通过。 |
| V25-5 | 已修 | 缓存键 `${parentRequestId}|${subagentId}`（嵌套 requestId 去尾部 `#saN` 链）；UI 用 approval requestId 前缀 + `subagentId` 查 scoped key，并保留裸 key 兼容回退；新增跨对话同名 `sa-1` 渲染器/状态测试。 |
| V25-6 | 已修 | loop 发现可用项目技能时每 run 发一次 `project_skills_loaded` info notice + notice 记录（无技能不发，systemContent 逐字节一致断言不受影响）；设置页 intro 文案补充说明。README 留到发布准备（按任务允许）。 |
| V25-7 | 已修 | `cleanupSpillDir` 接入 `session.js` 三个清理路径（生产调用）；`deleteRun` 保留并说明（独立验收 AC-11 直接调用）；`discoverSkills` 缓存命中仅做根/目录/候选文件 stat，避免每 run 完整遍历（新增测试）。 |
| 文档对齐 | 已修 | UI 规格 `repeat_tool_call`、来源标签「项目」、context actions 形状说明；a-notes 20 项；c-notes 26 组；test-change-log §25。 |

## 3. 测试

- 定向独立验收（未改测试文件）：`npx jest --ci --runInBand test/unit/agent-v2.5-acceptance.test.js test/unit/agent-v2.5-ipc-acceptance.test.js` → **2 套件 / 33 项全部通过**（D1、D2 用例转绿）。
- 全量 Jest（清 `ELECTRON_RUN_AS_NODE`）：`npx jest --ci --runInBand` → **78 套件 / 1085 项全部通过**（基线：客户端 76/1044 + 独立验收 2 套件/33 项 = 78/1077；本轮 +8 项：agent-skills +3、agent-skills-loop +2、agent-output-loop +1、agent-subagent-ui +1、agent-subagent-renderer +1；agent-spill 在既有用例内补断言）。
- `npm run test:subagent`：main 9 + crash 1 + verify 1；`npm run test:electron`：73；`npm run test:agent`：48+1+3；`npm run test:stress`：7+1；`npm run test:agent-only`：27；`npm run test:external`：13 —— 全部 exit 0。

## 4. 未做项与理由

- **V25-4 跨 run 错误码统一**：独立验收测试断言跨 run 为 `outside_spill_dir`，本轮不得修改该测试；保持兼容，侧信道风险（仅 1-bit 存在性）登记待下一轮同步测试后修复。
- **U-10 下载 IPC / U-11 原生校验**：UI 走查已登记为可接受回退/既有模式，不在本轮评审缺陷清单。
- **README/AGENTS 测试数字、v2.5 发布说明、v2.3.0 回滚实测**：属发布准备/验收 O2/O3，本轮范围外。
- 未新增 Electron E2E 专有 v2.5 用例；以 loop/渲染器单测 + 六条 E2E 全量回归覆盖。
