# chat-in-one v2.5 独立验收报告

- 验收对象：**v2.5 技能与上下文效率**（A Skills 渐进披露 `70b44ca`、B 工具输出管理 `932d953`、C 上下文压力可视化 `4144db4`）+ **D v2.4 遗留清理** `388d4dd`；HEAD `4144db4`（工作区另有并行产物，见 §7）
- 验收人：测试工程师（独立验收；未改 `src/`、未改既有测试、未 git commit）
- 验收日期：2026-12-22
- 依据：`docs/agent-v2.5-prd.md`（AC-1..AC-23）、`docs/agent-v2.5-arch.md`、`docs/ui-v2.5-spec.md`、`docs/agent-v2.5-{a,b,c}-notes.md`、`docs/agent-v2.4.x-cleanup-notes.md`
- 新增独立验收测试（只新增，不改既有断言）：
  - `test/unit/agent-v2.5-acceptance.test.js`（29 项：A/B/C/D + 渲染器；**2 项失败 = 2 个缺陷复现**）
  - `test/unit/agent-v2.5-ipc-acceptance.test.js`（4 项：真实主进程 store + 真实 IPC handler）

> **复验状态（2026-12-22 09:15，HEAD `c2b769b`，修复后）**：**结论：通过**。
> D1、D2、D3 已由客户端开发在 `c2b769b` 修复并经本人独立复验确认；V25-5/V25-6/V25-7 已修并抽查无回归；
> 最终快照 `npx jest` **78 套件 / 1091 项全部通过**（09:15:11–09:17:01），其余六条命令全部 exit 0。
> 修复后 AC 四态：**通过 21 条 / 部分通过 2 条（AC-21、AC-22）/ 未通过 0 条 / 未验证 0 条**；遗留：V25-4 未修（建议本轮改，见 §9.4）、AC-21/AC-22 仍部分通过。
> 下方 §1–§8 为修复前（HEAD `4144db4`）的原始「不通过」记录，保留作历史；修复后详情见 **§9 复验**。

---

## 1. 结论

> 历史记录（修复前，HEAD `4144db4`）；最终结论以顶部「复验状态」与 §9 为准。

**不通过**（存在应修缺陷 2 条；其中 D1 直接导致 AC-1 未通过，且使开发单测的符号链接用例实际空跑）。

- AC 四态：**通过 20 条 / 部分通过 2 条（AC-21、AC-22）/ 未通过 1 条（AC-1）/ 未验证 0 条**。
- 缺陷：**阻断 0 / 应修 2（D1、D2）/ 低 1（D3）**。
- 客户端既有基线全绿：`npx jest` 76 套件 / 1044 项全部通过（我独立复跑）；含本轮独立验收后 78 套件 / 1077 项，其中 **2 项失败正是 D1、D2 的复现用例**；其余六条命令全部 exit 0。
- D1、D2 修复（D1 为 1 行拼写错误 + 测试夹具）并复跑后，预期 AC-1 通过、D1/D2 用例转绿；AC-21、AC-22 为范围裁剪/未做项（见 §5 观察），与 v2.4 对「部分通过」的处理口径一致。

---

## 2. 复跑结果与时间线

环境：Windows 11 10.0.26300 / Node v24.13.0 / Electron 43.2.0；每条命令前清 `$env:ELECTRON_RUN_AS_NODE=$null`。

**最终快照（2026-12-22 09:00:15–09:02:10，HEAD `4144db4` + 工作区并行 UI 修复，见 §7）**

| 命令 | 结果 | 说明 |
|---|---|---|
| `npx jest --ci --runInBand` | **78 套件（77 过 / 1 失败）/ 1077 项（1075 过 / 2 失败）**，exit 1 | 客户端既有 76 / 1044 全过；新增验收 2 套件 / 33 项：31 过 + 2 失败（D1、D2） |
| `npm run test:subagent` | main **9** + crash 1 + verify 1（`passed:true`） | exit 0 |
| `npm run test:electron` | **73** | exit 0 |
| `npm run test:agent` | main **48** + crash 1 + verify **3** | exit 0 |
| `npm run test:stress` | long-text **7** + agent-stress **1** | exit 0 |
| `npm run test:agent-only` | **27** | exit 0 |
| `npm run test:external` | **13** | exit 0 |

- 基线核对：各 notes 声称「76 套件 / 1044 项、`test:subagent` 9+1+1、`test:electron` 73、`test:agent` 48+1+3、`test:stress` 7+1、`test:agent-only` 27、`test:external` 13」与磁盘/实跑**一致**（08:47:08–08:48:21 首轮、08:56:58–08:58:55 第二轮与 09:00:15–09:02:10 终快照三次结果相同）。
- 说明：08:56:58–08:58:55 的第二轮快照期间并行 UI 修复落盘（08:56:50–08:57:29），故 09:00:15 重取终快照（工作区自 08:57:29 起未再变动）；并行 UI 修复使 `agent-context-budget.test.js`/`agent-skills-ui.test.js` 的 2 处文案断言随实现更新（合计/剩余加 `tokens`、spill/pruned 标签去重、来源徽标「工作区」→「项目」），均为精确值同步、未放宽断言。
- 客户端基线 76 / 1044 全绿，但其中 `test/unit/agent-skills.test.js:139` 的符号链接逃逸用例**实际被跳过**（见 D1），不能作为该分支已覆盖的证据。
- 独立 v2.4.0 对比（脚本，非 jest）：用 `git show v2.4.0:src/js/main/agent/context.js` + `src/js/textBudget.js` 在临时目录加载 v2.4.0 代码，对 26 组 `fitBudget` 输入逐一比较 `messages/trimmed/skipped/estimatedTokens/limitTokens/notices`：**26/26 完全一致**；`buildSystemContent` 5 组输入（无 `skillsDirectory`）**逐字节一致**。

---

## 3. AC-1..AC-23 逐条四态

| AC | 结论 | 证据 |
|---|---|---|
| **AC-1** 发现与优先级、非法定义忽略（含符号链接逃逸） | **未通过** | 优先级（`.chat-in-one` > `.agents`）、两种形态、缺 description/名称非法被忽略并 notice 均通过（`agent-skills.test.js`、独立验收 AC-1 用例）；但**符号链接/junction 逃逸分支抛错**（D1）：`skills.js:245` 用未定义的 `root.realPath` → `discoverSkills` 抛 `TypeError: The "paths[0]" argument must be of type string`，不返回 `errors[]`、无 `skill_path_escape`、loop 吞掉异常后**所有技能（含合法）静默消失**。独立用例「AC-1/AC-3 符号链接（junction）逃逸…」失败复现。 |
| **AC-2** 渐进披露（目录仅 name+description、50/8KB、64KB 截断、unknown/不可调用） | 通过 | 独立用例：目录只含 `- name: description`、不含正文/路径/来源；loop 中 `skill` 成功返回 `<skill_content>` 正文并写有界 `skill-loaded`（resources≤20）；`unknown_skill` / `skill_not_available`（disabled 与 `disable-model-invocation`）/ `invalid_arguments` 均返回正确错误码；64KB 截断标记由 `agent-skills.test.js` 覆盖；50 条/8KB 截断与省略后缀通过。 |
| **AC-3** 边界与安全（不可信正文、路径不逃逸、不执行脚本、auto 只读不弹审批） | 通过（附注 D1） | 独立用例：只读档真实 loop 调用 `skill` 与 `read_spill` 均 `ok`、`agent-tool-call.permission='auto'`、**全程无 `agent-approval-request`**；技能正文以 `_untrusted` 工具结果返回，不改 `AGENT_GUIDANCE`/权限；`READONLY_ALLOWED_TOOLS` 含 `skill`/`read_spill`；`readCandidate` 的 `realpath` 包含校验有效，路径逃逸 fail-closed（D1 导致逃逸条目在枚举阶段就抛错，未发生越界读取；但「拒绝并忽略」语义失效，记在 AC-1）。 |
| **AC-4** 生效范围（外部引擎/`noTools`/关闭开关不注入、无技能不注入） | 通过 | 独立 loop 用例：无技能时首条 system 消息 `=== context.buildSystemContent({systemPrompt:'SYS'})`（与 v2.4.0 逐字节一致）且无 `"name":"skill"`；`skills.enabled=false` 与 `backend:'codex-cli'` 均不注入目录、无 `skill` 工具；`noTools` 由 `agent-skills-loop.test.js` 覆盖。 |
| **AC-5** 旧搭子兼容与管理 UI | 通过 | 真实 IPC（独立验收）：`list-agent-skills` 只收 `workspaceId`（主进程解析）、返回 source/enabled/modelInvocable、**不泄露正文**；`set-agent-skill-enabled` 持久化 disabled 并影响列表；`refresh-agent-skills` 清缓存后可见新技能；非法名/非法 workspace 返回错误码。设置页技能列表/来源徽标/开关/刷新/空态/无效定义/旧搭子只读区由 `agent-skills-ui.test.js` 7 项覆盖；`src/js/chat.js`、`src/js/skills.js` 未改（旧搭子行为不变），`settings.skills` 默认列表未被 v2.5 改动。 |
| **AC-6** 记录与预算 | 通过 | 独立用例：成功加载写 `skill-loaded {step,callId,name≤48,chars,truncated,resources≤20}`，失败不写；`RunStore` 可追加 `skill-loaded`，旧 run 无该记录可读；目录段在 system 消息内受 `fitBudget` system 保护单元约束（`agent-context-budget.test.js` + 代码核对）。 |
| **AC-7** spill 触发（>24,000、模型视图、文件、记录） | 通过（附注 D2） | 独立用例：实测序列化结果长度 `L`，阈值 `=L` 不落盘、`=L-1` 落盘（严格大于）；模型视图为合法 JSON `{ok,_spilled,_modelTruncated,spillId,totalChars,preview,hint,_untrusted}`；spill 文件在 `<runsDir>/spill/<runId>/sp-1.txt` 且内容与 `tool-result.content` 一致；`spill` 记录与 `tool-result.spillId/spilled` 存在。2MB 文件截断、序号递增由 `agent-spill.test.js` 覆盖。**子 run 缺陷见 D2**。 |
| **AC-8** read_spill 分段与越权 | 通过 | 独立用例：`offset/limit/eof`、码点安全切片、`limit` clamp 8000、`invalid_spill_id`（`sp-0`/不存在）、`outside_spill_dir`（`..`/绝对路径/**跨 run**/错 run 的 spillDir）、`invalid_arguments`（负 offset/limit 0/小数）；工具定义 `auto/read/mutating:false`、只读白名单含 `read_spill`；真实只读档 loop 调用成功且无审批。`eof` 在代理对下提前为 true 见 D3。 |
| **AC-9** 确定性剪枝 | 通过 | 独立用例：头 4,096 + 尾 1,024 + 标记（含原文字符数）；最新一步不剪；数组长度/`tool_call_id`/tool 配对不变；原数组不被修改；代理对切点回退不产生孤立代理；loop 中第 3 步请求已剪、第 2 步未剪，run 记录 `tool-result.content` 仍为完整 12k 原文，`pruned{count:1,freedChars>0}` 落盘。 |
| **AC-10** 重复调用提醒 | 通过 | 独立用例：3/5/8 每档一次（10 次仅 [3,5,8]）、消息 ≤500 字且含「重复调用不会被拦截」；`todo_write/list_agents/send_message/interrupt_agent/skill` 不提醒；不同参数不合并；loop 中 3 次同调用只发 1 条 `repeat_tool_call` notice，3 次结果均 `ok`、无审批、run 完成、存盘 `tool-result.content` 无提醒文本。 |
| **AC-11** 不变量（执行/审批/2MB/超时/取消）与 spill 清理 | 通过 | 独立用例：`deleteRun`、`deleteRunsForChat`（先 finishRun）、`cleanupRetention` 均连带删除 `spill/<runId>` 目录；`tool-result` 2MB 存储上限与 `storedTruncated` 不变；`read_spill` 只读 auto 不弹审批；全量回归（`test:stress` 大输出 7+1、`test:agent` 48+1+3）全绿。spill/剪枝/提醒未改工具执行/审批/超时/取消/失败计数路径（diff 核对）。 |
| **AC-12** UI 提示（已落盘/已裁剪/查看完整结果/提醒可见） | 通过 | `agent-output-ui.test.js` 4 项（徽标、spillId、裁剪说明、重复说明、查看完整结果按钮、运行详情 `outputStats`）；独立渲染器用例核对 `buildRunRecordView` 概览「输出管理：已落盘 1 条 · 已裁剪 2 处」与 `spillStats/prunedStats`；所有新增文本走 `textContent`（`agentUi.js` 新增行无 innerHTML）。下载按钮未接 IPC 见 O5。 |
| **AC-13** 外部引擎与回归 | 通过 | `external/run.js` 仅新增 `usageAccounting:'thread-delta'` 一行（diff 核对；独立用例断言不引用 `spill`/`outputPolicy`/`pruneOldToolResults`）；`test:external` 13、`test:stress` 7+1、`test:agent` 48+1+3 全绿。 |
| **AC-14** 预算事件与记录 | 通过 | 独立 loop 用例：`agent-context-budget` 含 `step/estimatedInput/outputReserve/contextWindowTokens/percent/actions/remaining`（+`limitTokens/toolSchemaTokens/unknownWindow/prunedCount/spilledCount/oldResultsTrimmed`），`remaining` 公式正确，每步最多 1 次；`context-budget` 记录同形、无 `content/messages`、序列化 < 2000 字符；未知窗口 `unknownWindow:true, percent/remaining:null` 且无压力警告。限频（首步必发、percent 差 ≥2/actions 变化才发）由 `agent-context-budget.test.js` 5 项覆盖。 |
| **AC-15** 展示与警告 | 通过 | 独立 loop 用例：85%/98% 各只发 1 次且写 notice 记录（percent 达标、文案含 85%/98%）；渲染器用例：`Agent.statusText`「步骤 1/20 · 上下文 ~46% · 已裁剪 3 处旧结果」/「上下文 未知窗口」/无事件与外部引擎不追加；`AgentUi.renderAgentStatus` 独立 span `data-level=warn` + title 明细；运行详情上下文区块指标（窗口/估算输入/输出预留/当前占用/剩余/实际 usage/已落盘/已裁剪）与警告文案；旧 run 不渲染区块；未知窗口 `—` + 说明。 |
| **AC-16** 外部引擎口径 | 通过 | 独立渲染器用例：`header.backend='codex-cli'` 渲染 `data-mode="external"`、标题「Codex 用量（thread 差分）」、`用量：4,321 tokens`、口径说明含「口径不同」，无 `percent`/`contextWindow` 指标；`dsh-acp` 标题由 `agent-context-budget.test.js` 覆盖；状态行外部 run 不追加内置百分比。 |
| **AC-17** 不改裁剪策略 | 通过 | 独立 v2.4.0 对比脚本：26/26 场景 `fitBudget` 输出（messages/trimmed/skipped/estimatedTokens/limitTokens/notices）与 v2.4.0 代码**完全一致**，仅多 `actions`/`oldResultsTrimmed`；`agent-context-budget.test.js` 快照 26 组同结论；`context.js` diff 仅增统计；未新增自动压缩入口（`chat.js` 未改、无 `autoCompressContext`/`summarizeHistory`），`#context-compress-btn` 保留。 |
| **AC-18** 单根上限配置化（`maxSubagentsPerRun`） | 通过 | 真实 IPC 独立用例：`get-settings` 投影 6 字段（默认 4）；`save-settings` 99→8、0→1、2.7→3、缺字段默认 4；`store` 默认 4/clamp 1–8；`index.html` 第 6 字段（min 1 max 8 value 4）、`settings.js` 校验文案、`loop.js`/`runtime.js` 读取与 clamp；`agent-m3-acceptance` 断言已同步；loop `maxSubagentsPerRun:2` 第 3 个 `subagent_limit` 由 `agent-subagent-loop.test.js` 覆盖。 |
| **AC-19** V24-4..V24-8 | 通过 | V24-4：`loop.js` 改用 `getBudgetPool(run.runId, …)` 且 finally `releaseBudgetPool`（独立用例：缓存/释放/重建语义 + 源码接线）；V24-5：独立用例两树同名 `sa-1`，裸 id 为 null、`finishSubagent('sa-1')` false、`getSubagent('sa-1', root)` 正确；V24-6：独立用例 16 条/32KB `steer_queue_full`、消费后恢复、`releaseRoot` 只清本树并取消残留；V24-7：`runtime.js` 外层 try/catch/finally + `budgetSettled`（源码核对 + `agent-subagent-manager.test.js` V24-7 用例通过）；V24-8：`agent.js` `subagentWorkspaceCache` + `agentUi.js` 子 workspace 优先（源码核对 + `agent-subagent-renderer/ui.test.js` 用例通过）。 |
| **AC-20** UI 遗留 | 通过 | `agentUi.js` 收起全部 title 为「收起本消息内的全部步骤、工具卡片和子 Agent 卡片」（源码 + `agent-subagent-ui.test.js` 断言）；`docs/ui-v2.4-spec.md` 已回写 L-02（实际显示字数）、L-03（后端 24 字 / UI 80 字截断）及 6 字段设置页口径。 |
| **AC-21** 观测补齐（子 `max_steps` → `agent-limit`；`agent-subagent-update` 入 JSONL） | **部分通过** | 前半：`loop.js:943-946` 子 run `max_steps` 发 `agent-limit{kind:'max_steps',scope:'subagent',subagentId}`，`agent-subagent-loop.test.js` 断言通过。后半：`agent-subagent-update` **未写入 run JSONL**——`RECORD_TYPES` 无 `subagent-update`，`runtime.js:386` 仍仅发事件；`agent-v2.4.x-cleanup-notes.md` 第 10 项明确选择「保持仅事件（不做）」，与 PRD AC-21 原文不符（O1）。 |
| **AC-22** 测试与回滚补齐 | **部分通过** | 深度 2 孙 Agent 预算结算：`agent-subagent-budget.test.js` 用真实 `handleAgentRequest` + `maxDepth:2` 单测覆盖（用量 10/20/40/30/50 → grand 40 / child 90 / parent 150，只记一次），但 **`test/electron/agent-subagent.cjs` 未新增 E2E 用例**（PRD/arch 要求 E2E；cleanup notes 自称「完成（单测）」）。v2.3.0 二进制打开 v2.4 数据的回滚实测**未做、无记录**：仓库无 `docs/release-notes-agent-v2.5.0.md`，也无任何回滚实测结论（O2）。 |
| **AC-23** 数据兼容与回归 | 通过 | 独立用例：`export.js` 仍 `schemaVersion: 2`、不含 `spillId/skill-loaded/skills.disabled`；旧 run（无 v2.5 记录）可读；新记录类型 `skill-loaded/spill/pruned/context-budget` 可追加、未知类型被拒；关闭技能开关/外部后端无注入、子 Agent 仍默认关闭（回到 v2.4.0 行为）；客户端基线 76/1044 全绿（含本轮验收时仅 D1/D2 两个缺陷用例失败）。 |

**四态汇总**：通过 **20**（AC-2、3、4、5、6、7、8、9、10、11、12、13、14、15、16、17、18、19、20、23）/ 部分通过 **2**（AC-21、AC-22）/ 未通过 **1**（AC-1）/ 未验证 **0**。

---

## 4. 重点独立核验清单（工单第 4 条）

### A 阶段
- 发现优先级与同名裁决：`.chat-in-one` > `.agents`（loop 实测）、user > builtin（`agent-skills.test.js`）✔；非法定义忽略 + `skill_invalid` notice ✔。
- **符号链接/路径逃逸拒绝：✘ 缺陷 D1**（见 §5）。
- 目录只含 name+description、≤50 条/8KB、省略后缀 ✔；`skill` 工具成功/`unknown_skill`/`skill_not_available`/64KB 截断/`disable-model-invocation` ✔；`skill-loaded` 记录有界 ✔。
- 关闭开关/`noTools`/外部引擎不注入且无 `skill` 工具 ✔；无技能时 systemContent 与 v2.4.0 逐字节一致 ✔（独立 v2.4.0 对比脚本 + loop 断言）。
- 旧搭子 `settings.skills` 行为不变（`chat.js`/`src/js/skills.js` 未改）✔；设置页开关持久化（真实 IPC save/get）✔；只读档 `skill` 可调用且不弹审批 ✔。

### B 阶段
- >24,000 落盘（位置/序号/2MB 截断）✔、模型视图合法 JSON 含 spillId/preview/hint ✔。
- `read_spill` 分段与错误码（含跨 run、路径穿越、`invalid_arguments`）✔；代理对安全 ✔；**eof 代理对下提前 true：✘ 低优先缺陷 D3**。
- 剪枝头 4096 + 尾 1024 + 标记、最新一步不剪、tool_call/tool 配对不变 ✔；重复提醒 3/5/8 每档一次、排除项生效、只提醒不拦截 ✔。
- 工具执行/审批/2MB/超时/取消/失败计数不变 ✔（回归 + diff 核对）；删除 run 连带清 spill ✔；外部引擎不受影响 ✔。
- **子 run 首次 spill 后 `read_spill` schema 重复注入：✘ 缺陷 D2**（见 §5）。

### C 阶段
- `fitBudget` 的 `messages` 与 v2.4.0 完全一致（独立对比 26/26 + 快照）、仅新增 `actions`/`oldResultsTrimmed` ✔；`agent-context-budget` 限频规则 ✔；`context-budget` 记录 ✔；85%/98% 每 run 一次 ✔；未知窗口不警告不显示百分比 ✔；状态行文案 ✔；运行详情「上下文」区块 ✔；外部引擎「Codex 用量（thread 差分）」且不显示内置百分比 ✔；未触发自动摘要压缩 ✔；`#context-compress-btn` 行为不变（`chat.js` 未改）✔。

### D 阶段
- `maxSubagentsPerRun`（1–8，默认 4）全链路与 `subagent_limit` ✔；V24-4..V24-8 各自单测证据 ✔；L-01..L-03 ✔；子 `max_steps` 的 `agent-limit` ✔；深度 2 孙 Agent 预算结算（单测，非 E2E）⚠。

### 兼容/回滚
- `schemaVersion` 仍 2 ✔；旧 run/chats/导出可读 ✔；新增记录类型（`skill-loaded`/`spill`/`pruned`/`context-budget`）旧版本读取路径只按 `type` 过滤、不校验 `RECORD_TYPES`（`_parseRunFile` 全量读入），旧版本忽略不崩溃 ✔；新类型追加需在 `RECORD_TYPES` 内 ✔。

---

## 5. 缺陷与观察

### 缺陷

**D1（应修，中高）符号链接/junction 使技能发现整体抛错，全部技能静默消失；逃逸拒绝分支成死代码；开发单测空跑**
- 位置：`src/js/main/agent/skills.js:245`（`isSameOrInside(root.realPath, real)`；`root` 来自 `resolveSkillRoots`，只有 `source/label/path/priority`，无 `realPath`；同函数闭包内正确变量为 `rootReal`，见 `:214`）。
- 影响：
  1. 任意技能根（`.chat-in-one/skills`、`.agents/skills`、`<userData>/skills`、内置）下存在**任何**符号链接/junction → `enumerateCandidates` 在 `:245` 抛 `TypeError: The "paths[0]" argument must be of type string. Received undefined`；`discoverSkills()` 直接抛出（不返回 `errors[]`），`loadSkill()` 同样抛出。
  2. `loop.js:1770-1800` 的 `try/catch` 把 `skillDiscovery=null; skillsDirectoryText=''` → **用户/项目/内置全部技能都不注入、无 `skill` 工具、无任何 notice**（静默失效）；`list-agent-skills` IPC 返回 `{ok:false, error:...}`（设置页技能列表无法加载）。用户把技能目录 junction 到共享目录（常见用法）即触发。
  3. `skills.js:245-248` 本应记 `skill_path_escape` 并忽略，永远走不到；`agent-v2.5-a-notes.md` §2.1 的声明与实现不符。安全上为 fail-closed（未发生越界读取）。
  4. 开发单测 `test/unit/agent-skills.test.js:139-151` 的符号链接用例：`.chat-in-one/skills` 父目录未创建 → `fs.symlinkSync(...,'junction')` 抛 `ENOENT` 被 `catch` → `linked=false` 提前 `return`（静默跳过），故 76/1044 全绿不证明该分支可用。
- 独立复现：`test/unit/agent-v2.5-acceptance.test.js`「AC-1/AC-3 符号链接（junction）逃逸应被拒绝并忽略，且不影响其他合法技能」失败（`Received: [TypeError: The "paths[0]" argument must be of type string. Received undefined]`）；另在 loop 中实测含 junction 时首条请求无技能目录、无 `skill` 工具、无 notice。
- 建议修复：`:245` 改为 `isSameOrInside(rootReal, real)`；`walk` 内每个条目包一层 try/catch 记 `skill_entry_error` 到 `errors[]`；`loop.js` 的 `catch` 至少发一条 `agent-notice`（不静默）；修复 `agent-skills.test.js:139`（先 `mkdirSync` 父目录并断言 `linked===true`、`errors` 含 `skill_path_escape`、合法技能仍在）。
- 交叉印证：并行安全评审 `docs/reviews/security-review-v2.5.md` 的 **V25-1** 独立发现同一问题。

**D2（应修/低）子 run 首次 spill 后 `read_spill` 工具 schema 重复注入（tools 数组出现两个同名 `read_spill`）**
- 位置：`src/js/main/agent/subagents/runtime.js:472`（`childSchemas = buildToolSchemas(childRegistry)` 未过滤 `read_spill`，子 run 从第 1 步起 tools 就含 `read_spill`）；`src/js/main/agent/loop.js:473-478`（任意 run 首次 spill 时 `toolSchemas.push(readSpillSchema)`，未检查是否已存在）→ 子 run 下一步 `tools` 出现 2 个 `read_spill`。
- 影响：部分严格 OpenAI 兼容服务可能因重复函数名报 400 导致子 run 失败；宽松服务浪费 token；与 b-notes「`read_spill` schema 首次 spill 后才注入」的设计口径不一致。父 run 无此问题（初始已过滤）。
- 独立复现：`test/unit/agent-v2.5-acceptance.test.js`「AC-7/AC-11 子 run 首次 spill 后 tools 中的工具名应唯一」失败（`Received array: ["read_spill", "read_spill"]`）。
- 建议修复：`runtime.js:472` 同样过滤 `read_spill`（或在 `loop.js:477` push 前检查 `toolSchemas.some(s => s.function && s.function.name === 'read_spill')`）；补一条子 run spill 单测。
- 交叉印证：安全评审 V25-2。

**D3（低）`read_spill` 的 `eof` 在含代理对（emoji）内容下提前为 `true`**
- 位置：`src/js/main/agent/spill.js:143-146`：`totalChars = Array.from(text).length` 是码点数，`eof: offset + content.length >= totalChars` 中 `content.length` 是 UTF-16 码元数。
- 影响：`text='a😀b😀c'`、`offset:0, limit:4` 返回 `content:'a😀b😀'`、`totalChars:5` 却 `eof:true`，模型按 `eof` 停止会漏读末尾字符 `c`。
- 复现：临时脚本实测 `{"content":"a😀b😀","totalChars":5,"eof":true}`（与安全评审 V25-3 一致）。
- 建议修复：`eof` 改为 `offset + Array.from(content).length >= totalChars`。

### 观察（低优先 / 文档口径 / 范围裁剪，不阻断）

- **O1（AC-21 部分）** `agent-subagent-update` 节流事件未写 run JSONL：`RECORD_TYPES` 无 `subagent-update`、`runtime.js:386` 仅 `emit`；`agent-v2.4.x-cleanup-notes.md` 第 10 项明确选择不做，与 PRD AC-21 原文要求不符。
- **O2（AC-22 部分）** 深度 2 孙 Agent 预算结算只有 loop 单测（`agent-subagent-budget.test.js`），`test/electron/agent-subagent.cjs` 无 E2E 用例；v2.3.0 二进制打开 v2.4 数据的回滚实测未做、无 `docs/release-notes-agent-v2.5.0.md` 记录。
- **O3（低）** PRD §2.4 D 的「文档回写」未做：`README.md:393`、`AGENTS.md:8` 仍写 956 项 / 68 套件（v2.4.0）；`docs/agent-v2.4-prd.md` AC-19 未补说明；roadmap 未回写。
- **O4（低）** 文档数字口径偏差：`agent-v2.5-c-notes.md` 写「24 组输入」而 fixture/snapshot 实际 26 组（2 + 16 + 8）；`agent-v2.5-a-notes.md` §1 写 `agent-skills.test.js` 22 项，而 §4 与实测为 20 项。
- **O5（低）** `agent-tool-download-btn`（下载完整结果）未接 `export-agent-tool-result` IPC，始终 `disabled` + title「当前版本不支持下载」（b-notes 已登记为建议项）。
- **O6（低）** notice code 与 UI 规格不一致：规格写 `duplicate_tool_call`，实现发 `repeat_tool_call`（b-notes 已登记，`agent.js` 两者都接受）。
- **O7（低）** `read_spill` schema 首次 spill 后才进入 tools（为保 8192 窗口场景不触发 `context_trimmed`），模型在未 spill 前看不到该工具；子 run 反而一开始就带（见 D2）。
- **O8（信息）** `skillsSettings.js` 保留 `window.api.listSkills` 兜底，实际 IPC 名为 `list-agent-skills`（a-notes 已登记命名偏差）。
- **O9（信息）** v2.5 尚未发布：`package.json` version 仍 `2.4.0`（v2.4.0 tag 已打）；无 v2.5 发布说明/发布清单。
- **O10（信息）** 安全评审 V25-3..V25-7 建议项（eof/内存、跨 run 存在性侧信道、子审批缓存以裸 subagentId 为键、工作区技能自动进入系统提示的可见提示、死代码与缓存前扫描）未修，见 `docs/reviews/security-review-v2.5.md`。

---

## 6. 覆盖缺口（非缺陷）

- 无打包版（NSIS）安装/升级验证：`<userData>/skills`、`<appPath>/resources/skills` 的打包后真实路径行为未实测（单测以显式 `userDataDir/appPath` 覆盖）。
- 无真实模型端到端：技能正文是否被模型正确采用、`read_spill` 分段在真实模型上的多轮体验未走查；全部以真实 loop + mock 模型响应验证。
- 无 Electron E2E 新增 v2.5 场景（技能设置页、spill/剪枝提示、上下文状态行/运行详情）：由单测 + 渲染器 VM 测试 + 既有 `test:electron` 73 项回归覆盖。
- 真实 v2.3.0 / v2.4.0 二进制回滚实测未跑（与 O2 同）。
- 并发/多子 run 同时 spill 的端到端未覆盖（D2 单场景已由独立用例复现）。

---

## 7. 验收期间并行改动说明

验收期间工作区出现其他 Bot 的并行产物（非本轮验收产物，未修改、未提交）：
- `?? docs/reviews/security-review-v2.5.md`（安全评审，独立发现 V25-1 与 D1 相同、V25-2 与 D2 相同）；
- UI 走查修复（08:56:50–08:57:29 落盘，已在终快照中复跑）：`M src/js/skillsSettings.js`（全局开关草稿不写入 `state.settings`、来源徽标「工作区」→「项目」、刷新按钮保留图标/加载态）、`M index.html`（刷新按钮 label span）、`M src/assets/css/agent.css`（技能设置颜色 token/空态样式/禁用开关样式）、`M src/js/agentUi.js`（运行详情指标补 `tokens`、已落盘/已裁剪标签去重）、`M src/js/main/agent/skills.js`（仅 `listSkillsForIpc` 错误项增 `name/path` 字段；**D1 所在 `:245` 未改**）、`M test/unit/agent-context-budget.test.js`、`M test/unit/agent-skills-ui.test.js`（上述文案断言同步）；
- `M docs/handoff/v2.2-安全工程师.md`；`_v25_ui_review.cjs` 已被其所有者删除；
- 用户原有 `?? release-notes-v1.2.5.md`（**未动**）。
- 本人工件：`test/unit/agent-v2.5-acceptance.test.js`、`test/unit/agent-v2.5-ipc-acceptance.test.js`、`docs/agent-v2.5-acceptance-report.md`、`docs/test-change-log-v2.md` §24（均未 git commit）。未改 `src/`、未改既有测试与 `package.json`。

---

## 8. 遗留风险与建议

1. **发布前必修 D1、D2**（均为小改动）；修后复跑：`npx jest test/unit/agent-v2.5-acceptance.test.js --runInBand`（2 个失败用例转绿）+ 全量七条命令。
2. AC-21、AC-22 两条部分通过需发布决策：要么补做（`subagent-update` 有界记录、E2E 深度 2 用例、v2.3.0 回滚实测记录写入发布说明），要么在发布说明中明确登记为 v2.5.x 遗留。
3. 发布前同步文档：`README.md`/`AGENTS.md` 测试数字、v2.4 PRD AC-19 说明、roadmap、v2.5 发布说明与发布清单。
4. 低优先 D3（`eof`）建议随 v2.5.0 一并修复（1 行）；安全评审 V25-3..V25-7 可排 v2.5.x。
5. 未做打包版与真实模型走查，发布后按发布清单人工验证。

---

## 9. 复验（2026-12-22 09:15，修复后，HEAD `c2b769b`）

### 9.1 复验结论

**通过**。修复提交 `c2b769b`（`fix(v2.5): address acceptance and security review findings (V25-1..V25-3, V25-5..V25-7, UI review fixes) with v2.5 acceptance/security/UI reports`，工作区仅 `?? release-notes-v1.2.5.md`）。

- **D1（V25-1）已修**、**D2（V25-2）已修**、**D3（V25-3）已修**，均经独立复验（不只跑原失败用例，另加独立用例与源码核对，见 §9.2）。
- **V25-5 / V25-6 / V25-7 已修**，抽查无回归（§9.3）。
- **V25-4（跨 run 存在性侧信道）未修**：处置建议见 §9.4（建议改为统一 `invalid_spill_id`，需同步 2 处断言，由 Chief 决定是否本轮改）。
- 修复后 AC 四态：**通过 21 / 部分通过 2（AC-21、AC-22）/ 未通过 0 / 未验证 0**（原 AC-1 由「未通过」转「通过」；AC-3 原已通过，D1 附注解除；AC-21/AC-22 未变）。
- 缺陷状态：**阻断 0 / 应修 0（D1、D2 已修）/ 低 1 已修（D3）**；遗留观察 O1–O10 见 §5（其中 O4 文档口径、O6 notice code 已由 `c2b769b` 同步文档修复；O3 文档回写、O2 回滚记录与 AC-21/AC-22 未做项仍遗留）。
- 复验新增独立用例 6 项（`test/unit/agent-v2.5-acceptance.test.js` 29 → 35 项；另一文件 4 项不变，合计 39 项），未改既有断言。

### 9.2 D1/D2/D3 独立复验

| 缺陷 | 修复核对（源码） | 独立复验证据 | 结论 |
|---|---|---|---|
| **D1** `skills.js` 符号链接抛错导致技能全部静默失效 | `skills.js:251` 改 `isSameOrInside(rootReal, real)`（全文件已无 `root.realPath`）；`walk` 每个条目包 `try/catch` → `errors.push({code:'skill_entry_error',...})`；根 `walk` 兜底；`loop.js` 的 `catch` 发 `agent-notice{code:'skill_discovery_failed', level:'warn'}` 并写 notice 记录 | ① 原失败用例「AC-1/AC-3 符号链接（junction）逃逸…」转绿：`discoverSkills` 不抛错、`skills=['good']`、`errors` 含 `skill_path_escape`；② 新增 loop 级用例：含 junction 时 `good` 仍注入目录、`skill` 工具存在、`evil` 被 `skill_invalid` notice 忽略、无 `skill_discovery_failed`；③ 新增用例：mock `discoverSkills` 抛错 → `skill_discovery_failed` warn notice + 记录、run 继续完成、不注入目录；④ 开发单测已真实建 junction 并断言 `linked===true`（不再空跑），另新增「根内符号链接允许」「条目错误记 `skill_entry_error`」 | **已修** |
| **D2** 子 run 首次 spill 后 `read_spill` schema 重复注入 | `runtime.js:475-476` 子 `childSchemas` 过滤 `read_spill`；`loop.js:478-488` push 前检查 `alreadyPresent`，追加后 `effectiveToolSchemaTokens += estimateToolSchemas([readSpillSchema])` 并用于 `fitBudget`/`context-budget` | 原失败用例「AC-7/AC-11 子 run 首次 spill 后 tools 工具名唯一」转绿并加强：`[0]` 父 step1 无 `read_spill`、`[1]` 子 step1 无 `read_spill`、`[2]` 子 spill 后恰好 1 个且工具名唯一、`[3]` 父 step2（未 spill）仍无 `read_spill`；开发新增 `agent-output-loop.test.js` 子 run spill 用例通过 | **已修** |
| **D3** `read_spill` 的 `eof` 在 emoji 下提前为 true | `spill.js` 新增 `sliceCodePoints`（单次码元扫描 + 代理对判断，不整文件 `Array.from`）；`eof = offset + consumed >= totalChars`（`consumed` 为已消费码点数） | 新增独立用例：`a😀b😀c`（5 码点）`offset 0,limit 4` → `eof:false`、`content:'a😀b😀'`；`offset 4` → `content:'c'`、`eof:true`；`offset 0,limit 5` → 整段 `eof:true`；`offset 9` → `''`、`eof:true`；各切片无孤立代理。原 `agent-spill.test.js` 新增断言通过 | **已修** |

### 9.3 V25-5 / V25-6 / V25-7 与 UI 走查修复抽查

- **V25-5（子审批工作区缓存分键）**：`agent.js` 缓存键 `parentRequestId|subagentId`（`normalizeSubagentParentRequestId` 去尾部 `#saN` 链）；`agentUi.js` 用审批 `requestId` 前缀 + `subagentId` 查 scoped key 并保留裸 key 兼容回退（源码核对 + 独立静态断言）；`agent-subagent-renderer.test.js`（+1：scoped 前缀/嵌套 `#saN`/未知 scope 回退）与 `agent-subagent-ui.test.js`（+1：两对话同名 `sa-1` 不串）通过。
- **V25-6（项目技能可见提示）**：独立用例：工作区技能存在时 `project_skills_loaded` info notice 每 run 恰好 1 次（含「1 个项目技能」）且写 notice 记录；无技能时不发。`index.html` 技能页说明已同步。
- **V25-7（清理接入 + 缓存轻量校验）**：`session.js` 三处清理改调 `require('./spill').cleanupSpillDir(runId, this.baseDir)`（源码核对；AC-11 的 `deleteRun`/`deleteRunsForChat`/`cleanupRetention` 清 spill 用例仍通过）；`discoverSkills` 缓存命中只 stat 根/目录/候选文件——独立用例 spy `fs.readdirSync` 验证命中时对 `.chat-in-one` 的 readdir 调用为 0，新增技能目录并推进 mtime 后发现 `['one','two']`。
- **UI 走查修复未回归**：`test:electron` 73、`test:agent` 48+1+3、`test:agent-only` 27、`test:external` 13、`test:stress` 7+1、`test:subagent` 9+1+1 全部 exit 0；`agent-context-budget.test.js`/`agent-skills-ui.test.js` 的文案断言更新为精确值（合计/剩余加 `tokens`、spill/pruned 标签去重、来源徽标「项目」），未放宽。

### 9.4 V25-4（跨 run 存在性侧信道）处置建议

- **现状**：`spill.js:150-161` 在当前 run 的 spill 目录找不到 `sp-N.txt` 时，会 `readdirSync` 扫描 `spill/` 下其他 run 目录：别的 run 存在同名文件 → 返回 `outside_spill_dir`，否则 `invalid_spill_id`。只泄露 1 bit（「别的 run 是否存在 `sp-N`」），不读内容，低危；`agent-spill.test.js:85` 与我的 `agent-v2.5-acceptance.test.js`（提交版 L433 / 当前 L528）均断言跨 run 返回 `outside_spill_dir`。
- **建议：改为统一 `invalid_spill_id`（本轮改，小改动）**。理由：删除兄弟目录扫描（约 5 行）即消除跨 run 存在性 oracle；对正常路径零影响；`outside_spill_dir` 仍保留给真正的越界形态——`id` 含 `..`/`/`/`\`/NUL/绝对路径（`spill.js:136-138`、`tools/spill.js:21`）、`options.spillDir` 归属校验失败（`spill.js:143-145`）、`realpath` 后越界（`spill.js:164`）。
- **需同步修改的断言（仅 2 处）**：
  1. `test/unit/agent-spill.test.js:85`：`expect(spill.readSpill(RUN, 'sp-9', { runsDir })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } })` → 期望码改为 `'invalid_spill_id'`；
  2. `test/unit/agent-v2.5-acceptance.test.js`（提交版 L433 / 当前 L528）：`expect(spill.readSpill(runId, 'sp-2', { runsDir })).toMatchObject({ ok: false, error: { code: 'outside_spill_dir' } })` → 期望码改为 `'invalid_spill_id'`。
  - 其余跨 run 断言（`sp-2` 用别的 run 的 `spillDir` 调用 → `outside_spill_dir`）保持不变。
- **若 Chief 决定本轮不改**：保持现状可接受（低危 1-bit、需模型主动探测且需同机存在其他 run 的 spill 目录），建议登记 v2.5.x 遗留并在下一轮连同上述 2 处断言一起改。

### 9.5 复验复跑结果（最终快照）

环境同 §2（清 `$env:ELECTRON_RUN_AS_NODE=$null`）。时间：**2026-12-22 09:15:11–09:17:01**，HEAD `c2b769b` + 工作区（仅本人 `test/unit/agent-v2.5-acceptance.test.js` 新增 6 项复验用例 + 用户原有 `release-notes-v1.2.5.md`）。

| 命令 | 结果 |
|---|---|
| `npx jest --ci --runInBand` | **78 套件 / 1091 项全部通过**，exit 0（客户端 76 套件 / 1052 项 + 独立验收 2 套件 / 39 项；较 `c2b769b` 的 1085 项 +6 为本轮复验新增用例） |
| `npm run test:subagent` | main **9** + crash 1 + verify 1（`passed:true`） |
| `npm run test:electron` | **73** |
| `npm run test:agent` | main **48** + crash 1 + verify **3** |
| `npm run test:stress` | long-text **7** + agent-stress **1** |
| `npm run test:agent-only` | **27** |
| `npm run test:external` | **13** |

- 客户端开发修复新增 8 项（`c2b769b`）：`agent-skills.test.js` +3、`agent-skills-loop.test.js` +2、`agent-output-loop.test.js` +1、`agent-subagent-ui.test.js` +1、`agent-subagent-renderer.test.js` +1；`agent-spill.test.js` 在既有用例内补断言不增项。
- 复验新增 6 项：loop 级 junction 逃逸、发现失败 `skill_discovery_failed` notice、V25-6 `project_skills_loaded`、V25-7 缓存命中不重枚举、D3 emoji `eof`、V25-5/V25-7/V25-1 源码接线。

### 9.6 修复后 AC 四态与遗留

- **通过 21**：AC-1（修复后通过）、AC-2..AC-20、AC-23；**部分通过 2**：AC-21、AC-22；**未通过 0**；**未验证 0**。
- 仍遗留（不阻断发布，需发布决策/登记）：
  - AC-21：`agent-subagent-update` 仍未写 run JSONL（`RECORD_TYPES` 无 `subagent-update`；`agent-v2.4.x-cleanup-notes.md` 第 10 项选择不做）。
  - AC-22：深度 2 孙 Agent 预算结算为 loop 单测（无 Electron E2E）；v2.3.0 二进制回滚实测与 `docs/release-notes-agent-v2.5.0.md` 未做。
  - V25-4：跨 run 错误码未统一（见 §9.4 建议）。
  - O3：`README.md:393`、`AGENTS.md:8` 测试数字（仍 956/68）、`agent-v2.4-prd.md` AC-19 说明、roadmap 未回写（fix-notes 说明 README 留到发布准备）。
  - O5：`agent-tool-download-btn` 未接 IPC（UI 走查已登记为可接受回退）。
  - 未做打包版与真实模型走查；v2.5 尚未发布（`package.json` version 仍 `2.4.0`）。
