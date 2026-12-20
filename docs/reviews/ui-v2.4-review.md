# chat-in-one v2.4 UI 走查报告（子智能体：嵌套卡片 · 审批归属 · 运行记录 · 设置开关）

- 日期：2026-12-20 · 走查人：UI 工程师 · HEAD `2010ecf`（v2.4 A–D 已提交到 master）
- 依据：`docs/ui-v2.4-spec.md`（§1 卡片 DOM、§2 状态矩阵/文案/状态行、§3 记录查看器与历史还原、§4 审批归属、§5 设置页、§6 CSS、§7 无障碍、§9 验收对照）、`docs/agent-v2.4-prd.md` AC-12..AC-16、`docs/agent-v2.4-c-notes.md`
- 方法：读 `src/js/agentUi.js`、`src/js/agent.js`、`src/js/settings.js`、`index.html`、`src/assets/css/agent.css` 后，用临时 Electron 隐藏窗口（真实 `index.html` + `preload.js` + 主进程 `setupIpcHandlers()`，隔离 `userData`，另用真实 `RunStore` 种子父/子 run 记录）做 DOM 断言 + 计算样式断言 + 1280×800 截图（深色 10 张、浅色 1 张）；另跑 `npx jest --ci --runInBand`、`npm run test:subagent`、`npm run test:electron`。

**结论**：v2.4 的 6 块界面（子 Agent 卡片 9 态、父状态行、审批归属与启动审批、run 记录查看器、历史还原、设置页开关）均已按规格落地，DOM 契约字段与类名齐全；发现 **3 个低优先 UI 缺陷**（0 高、0 中、3 低），**均已修复并复测**；另有 2 条观察/口径偏差。修复后走查脚本 17/17 全过、无 renderer console error；`npx jest --ci --runInBand` 68 套件 / 954 项全过、`npm run test:subagent` 通过（main 9 + crash + verify）、`npm run test:electron` 通过。

## 1. 逐块走查结果

### 1.1 子 Agent 卡片

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 1 | `details.agent-subagent-card` 契约字段：`data-subagent-id/name/status/stop-reason/depth/child-run-id/permission-mode/permission-tightened/history` | 通过 | 实测 running 卡片：`subagentId=sa-1`、`subagentName=reviewer`、`status=running`、`stopReason=''`、`depth=1`、`childRunId=child-run-live-1`、`permissionMode=standard`、`permissionTightened=false`、`history=false` |
| 2 | 类名按规格 §1.3（`head/kind/name/depth/task/status/status-text/duration/tokens/body/progress/task-text/badges/permission/workspace/actions/open-record/record-host`） | 通过 | 18 个类名全部命中；`kind`「子 Agent」、`name`、`depth`「第 1 层」、`status-text`、`duration`「4.2s」、`tokens`「1,234 tokens」、`step`「第 3/12 步」、`last-tool`「最近工具：read_file」 |
| 3 | 9 态 `data-status` 展示与文案（含 `failed` 别名、未知状态） | 通过 | 10 张卡片实测：`pending`→等待启动 `ph-clock`；`running`→运行中 `ph-spinner`+`agent-spin`；`awaiting_approval`→等待审批 `ph-hand`；`completed`→已完成 `ph-check-circle`；`error`→执行出错 `ph-x-circle`；`cancelled`→已停止 `ph-stop-circle`；`interrupted`→已中断 `ph-warning`；`max_steps`→已达步数上限；`budget_exceeded`→超出预算；`failed`→`error` 且 `data-raw-status=failed`；`bogus`→`error` 且 `data-raw-status=bogus` |
| 4 | 权限徽标「只读/标准/已收紧」与父 full-auto 收紧提示 | 通过 | `readonly`→「只读」；`standard`+`permissionTightened`→「标准」+「已收紧」+`.agent-subagent-tighten-note`「父任务为全自动，子 Agent 已收紧为标准（写操作仍需确认）」 |
| 5 | 展开完整任务 / 结果摘要（≤2000 字 + 截断说明）/ diagnostic / 查看完整记录 | 通过 | `task-text` 完整任务；`output` 2000 字（`scrollW=920=clientW` 无溢出）；`output-note`「结果较长，仅显示前 2000 字（共 2,000 字符）。完整内容见运行记录。」；`error` 卡 `diag`「停止原因：执行出错（模型请求失败）」；`max_steps`/`budget_exceeded` 诊断行 |
| 6 | 实时更新状态/步数/最近工具/耗时/token，且不重置用户展开状态 | 通过 | 用户展开后发 `agent-subagent-update`：`open=true` 保持，step「第 2/12 步」、tokens「500 tokens」已更新 |
| 7 | 按启动顺序排列、与 `.agent-step` 同级、todo 面板首位、无子 Agent 不渲染空卡片 | 通过 | 过程块直接子元素顺序 `agent-todo-panel → agent-subagent-card → agent-step`；stats「1 步 · 1 次工具调用 · 1 个子 Agent」；无委派 run 历史/实时均 0 张卡片、stats 无后缀 |
| 8 | 「收起全部」覆盖子卡片 | 通过 | 点击 `.agent-process-collapse-all` 后两张子卡片 `open=false` |
| 9 | 结果截断提示样式 | **不符 → 已修（U-02）** | 修前 `.agent-subagent-output-note` 无样式：14px 主文字色 `rgb(248,250,252)`，比 12px 结果正文更醒目；修后 11.5px、`var(--text-muted)` `rgb(100,116,139)` |
| 10 | 父步骤 `subagent` 工具卡目标列 | **不符 → 已修（U-01）** | 修前 `formatTarget` 未处理委派工具：`subagent`/`send_message`/`interrupt_agent` 卡片 `target` 为空；修后分别显示 `reviewer`/`reviewer`/`reviewer`（`read_file` 等既有工具不受影响） |
| 11 | 摘要 `aria-label` 含「已收紧」 | **不符 → 已修（U-03）** | 修前 tightened 卡片 `aria-label` 无「已收紧」；修后 `子 Agent reviewer：已完成，耗时 4.2 秒，8,123 tokens，已收紧`，非 tightened 卡片不变 |
| 12 | 不可信文本无 innerHTML 注入 | 通过 | 名称/task/diagnostic 传 `<img src=x onerror=...>`：`imgCount=0`、`window.__xss` 未触发，文本原样显示 |
| 13 | 重复 start / 未知 update / 子 `agent-limit` 不污染父提示 | 通过 | 重复 `agent-subagent-start` 不新建卡片（仍 1 张、保留原名）；未知 id update 忽略；`agent-limit{scope:'subagent'}` 不产生父「任务已停止」notice |

### 1.2 父状态行

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 14 | 运行中「正在等待子 Agent（r/max 运行中）」 | 通过 | `.request-status-phase` 与 `Agent.statusText` 均为 `步骤 1/20 · 正在等待子 Agent（1/2 运行中）`（max 取自 `agent-run-start.subagents.maxConcurrent`） |
| 15 | 等待审批「等待审批（子 Agent「name」）」 | 通过 | `步骤 1/20 · 等待审批（子 Agent「reviewer」）`；多个时 `等待审批（子 Agent「a」 等 2 个）` |
| 16 | 优先级（父暂停/父工具审批 > 子等待审批 > 子运行中 > 工具/模型等待） | 通过（代码核对 + 实测） | `renderAgentStatus` L493-510 与 `Agent.statusText` L952-977 同序；实测子等待审批优先于父工具运行态 |

### 1.3 审批卡归属

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 17 | 子 run 审批来源行 `.agent-approval-subagent[data-field="subagentSource"]` | 通过 | `data-subagent-id=sa-1`、`data-subagent-name=reviewer`、`data-depth=1`，文本「来源：子 Agent「reviewer」（第 1 层）」 |
| 18 | 摘要前缀「子 Agent「name」（第 N 层）请求执行：」 | 通过 | 写文件卡：`子 Agent「reviewer」（第 1 层）请求执行：将新建文件 src/fix.js（24 字）`；命令卡：`…请求执行：将执行命令：npm test` |
| 19 | 与 v2.2/v2.3 字段共存 | 通过 | 同一张子命令审批卡同时有 `subagentSource` + `reason`（「为什么需要这一步：…」）+ `sandbox`（「工作区写入沙箱（仅限制工作区写入） · enforcement: partial · 未强制：network、read」）+ `commandActions`（「动作摘要：运行测试」）+ `riskTags`（「风险提示（启发式，未拦截）：recursive_delete」）+ impact |
| 20 | `subagent` 启动审批卡字段 | 通过 | 工作区 / 操作类型「启动子 Agent」/ 子 Agent 名称「reviewer」/ 任务摘要（≤500 字、pre-wrap）/ 请求档位「标准（已收紧为标准）」/ 预计预算「步数 ≤12 · 工具调用 ≤60 · token ≤ 父剩余 50%」；impact 与 summary 正常 |
| 21 | 决定仍只有「允许一次/拒绝」 | 通过 | 两类卡片按钮均为 `["拒绝","允许一次"]`；点击提交 payload `decision: 'allow_once'`，无会话级授权字段 |
| 22 | 子审批不弹外部差异提示、不误显示沙箱字段 | 通过 | 子写文件卡无 `externalNote`/`engineBadge`；子命令卡 `sandbox` 正确 |

### 1.4 run 记录查看器

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 23 | 子卡片「查看完整记录」加载子 run 记录 | 通过 | 点击后 `.agent-subagent-record-host` 内出现 `details.agent-run-record[data-scope="subagent"]`，`data-loaded=true`，走真实 `window.api.getAgentRun(childRunId)` |
| 24 | 子 run 记录概览含子 Agent 身份/父 run/根 run | 通过 | `subagentIdentity=子 Agent：reviewer（第 1 层）`、`parentRun=父 run：run-8446ceaaf7ef1317`、`usage=用量：5,200 tokens`；`rootRun` 仅在根≠父时出现 |
| 25 | 父 run 记录子 Agent 区块 + 概览计数 | 通过 | 概览 `子 Agent：2 个（1 完成 / 1 停止）`；区块标题「子 Agent」；两行 `reviewer（第 1 层）已完成 4.2s 8,123 tokens 查看子 run 记录`、`worker（第 1 层）已达步数上限 900ms 20 tokens 查看子 run 记录` |
| 26 | 默认运行列表不列子 run | 通过 | `listAgentRuns({})` 1 条（仅父）、`listAgentRuns({includeSubagents:true})` 2 条（含子） |
| 27 | 恢复横幅不匹配子记录 | 通过 | `openRecoveryRunRecord(parentRunId)` 在子卡片内已有子记录的情况下仍选中父级 `message-scroll` 直属记录（`scope=''`），`agent-recovery-record-host` 未被占用 |

### 1.5 历史还原

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 28 | `message.agent.subagents` 还原卡片 | 通过 | 两张历史卡片：`data-history="true"`、`open=false`、无 `.agent-spin`、`.agent-subagent-progress` hidden |
| 29 | 顺序 todo → 子卡片 → 步骤 | 通过 | body 子元素 `["agent-todo-panel","agent-subagent-card","agent-subagent-card","agent-step","agent-step"]`；答案在过程块前 |
| 30 | 历史卡片结果/诊断/按钮 | 通过 | 已完成卡片显示 `outputPreview`；已停止卡片显示 `diagnostic`「停止原因：已停止（子 Agent 已停止）」；有 `runId` 的按钮可用、无 `runId` 的禁用并提示「子运行记录不可用」 |
| 31 | 无 `agent.subagents` 的旧消息 | 通过 | 不渲染子卡片、不报错 |

### 1.6 设置页与外部引擎说明

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 32 | 5 个字段存在、默认值/范围正确 | 通过 | 默认 `enabled=false`、并发 2（1–4）、深度 1（1–2）、步数 12（1–50）、工具 60（1–200）；label `for` 正确 |
| 33 | 关闭时数字输入禁用、开启恢复 | 通过 | 关闭时 4 个输入 `disabled=true`；勾选后 `false` |
| 34 | token 说明「父剩余 50%」与 `aria-describedby` | 通过 | `#agent-subagents-token-note`「子 Agent 的 token 预算默认取父剩余预算的 50%…」；开关 `aria-describedby="agent-subagents-hint"` |
| 35 | 保存校验与回填 | 通过 | 深度=3 保存被拦截（`state.settings.agent.subagents` 不变）；合法值 3/2/10/40 保存后重开设置回填一致；随后恢复默认 |
| 36 | 外部引擎页说明 | 通过 | `#tab-external` 含「外部引擎使用自身的 multi-agent 能力，本客户端不为其注入子 Agent，也不显示子 Agent 卡片。」 |

### 1.7 主题与无障碍

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 37 | 深色：卡片/徽标/状态色 | 通过 | 运行中左线/徽标 `rgb(96,165,250)`（info）；等待审批 `rgb(251,191,36)`（warn）；出错 `rgb(248,113,113)`（error）；已完成 `rgb(52,211,153)`（ok） |
| 38 | 浅色：卡片/徽标/文字可读 | 通过 | `light-theme` 下卡片背景 `rgb(241,245,249)`、已完成左线 `rgb(4,120,87)`、名称 `rgb(15,23,42)`、状态色/底色 `rgb(4,120,87)`/`rgb(236,253,245)` |
| 39 | 键盘：Tab 可达 summary、Enter/Space 展开、焦点环 | 通过 | `summary` 聚焦 `activeElement` 命中、`:focus-visible` 匹配、`boxShadow = 0 0 0 2px rgba(37,99,235,0.35)`；`click()` 后 `open=false→true`；折叠态内按钮不进 Tab 环 |
| 40 | `aria-label` 随状态/步数更新 | 通过 | 运行中 `子 Agent reviewer：运行中，第 3/12 步`；终态含耗时与 tokens；tightened 追加「已收紧」（U-03） |
| 41 | 不可信文本仅 `textContent` | 通过 | 见 §1.1-12 |
| 42 | 长名称/长任务无溢出 | 通过 | 名称 `max-width:180px` 省略（`scrollW 250 > clientW 180` 被裁切为省略号）、`head.scrollWidth == head.clientWidth`；`task.title` 200 字；2000 字结果无横向溢出 |

## 2. 缺陷清单

### 已修（3 项，均低优先；改动 `src/js/agentUi.js`、`src/assets/css/agent.css`）

| ID | 等级 | 位置 | 复现 | 修复 |
|---|---|---|---|---|
| **U-01** | 低 | `src/js/agentUi.js` `formatTarget()`（L999 附近） | 父步骤里发 `agent-tool-call{tool:'subagent', target:{name:'reviewer'}}` → 工具卡「启动子 Agent」目标列为空（规格 §4.2 要求取 `args.name` 摘要） | 新增 `subagent`/`interrupt_agent` 取 `target.name || args.name`、`send_message` 取 `target.to || args.to`（截 80 字） |
| **U-02** | 低 | `src/assets/css/agent.css` L1537 后 | 子卡片 `outputPreview` 截断时 `.agent-subagent-output-note` 无样式 → 14px 主文字色，比结果正文更醒目 | 新增 `.agent-subagent-output-note { margin:0; font-size:11.5px; line-height:1.5; color:var(--text-muted); overflow-wrap:anywhere; }` |
| **U-03** | 低（无障碍） | `src/js/agentUi.js` `buildSubagentAriaLabel()`（L1605 起） | 父 full-auto 收紧的已完成卡片 `summary` 的 `aria-label` 为「子 Agent reviewer：已完成，耗时 4.2 秒，8,123 tokens」，缺规格 §2.2 的「已收紧」 | `updateSubagentCard()` 传入 `tightened`，`buildSubagentAriaLabel()` 在 `info.tightened === true` 时追加「已收紧」 |

### 未修（低优先/观察，仅记录）

| ID | 等级 | 位置 | 问题 | 建议 |
|---|---|---|---|---|
| L-01 | 低（文案） | `src/js/agentUi.js` `createProcessShell()` 收起全部按钮 `title` | 仍为「收起本消息内的全部步骤和工具卡片」，未提子 Agent 卡片（选择器已覆盖） | 改成「…步骤、工具卡片和子 Agent 卡片」 |
| L-02 | 低（口径） | 规格 §1.3 vs 实现 | 规格写截断提示「仅显示前 200 字」，实现显示实际截断长度（如「仅显示前 2000 字（共 2,000 字符）」）——实现更准确，且 `output` 事件上限 2000 字 | 建议回写 `docs/ui-v2.4-spec.md` §1.3/§2.5 为「按实际显示长度」 |
| L-03 | 低（口径） | 规格 §2.5 vs 实现 | 规格写「名称按 24 字截断显示」，实现为 80 字截断 + CSS 180px 省略号（后端硬上限 24 字，正常数据不受影响） | 保持实现即可，建议规格改为「按后端 24 字上限，UI 再截 80 字 + 省略」 |

### 观察项（不记缺陷）

- `list_agents` 工具卡目标列为空（该工具无目标对象，正常）。
- 子卡片 `data-raw-status` 在 `failed`/未知状态时保留原值，符合规格 §2.1。
- `subagent` 启动审批卡在「已收紧」时请求档位显示「标准（已收紧为标准）」，当父档位为 full-auto 且请求标准时语义正确；若父为 standard、请求 standard 且 `permissionTightened=false` 则显示「标准」。
- 历史卡片的「查看完整记录」在有 `runId` 时可用（规格 §3.3），已验证真实 `get-agent-run` 链路；无 `runId` 时禁用。

## 3. 改动文件

- `src/js/agentUi.js`：U-01（`formatTarget` 委派工具目标）、U-03（`buildSubagentAriaLabel` 已收紧）
- `src/assets/css/agent.css`：U-02（`.agent-subagent-output-note` 样式）
- `docs/reviews/ui-v2.4-review.md`：本报告

未改 `docs/ui-v2.4-spec.md`、未改 `test/`、未改 `package.json` version、未动 `release-notes-v1.2.5.md`、未 git commit。工作树里 `test/unit/agent-v2.4-acceptance.test.js` 为其他 Bot 新增（未跟踪），不是我改的。

## 4. 测试与验证

- `npx jest --ci --runInBand`：修前 67 套件 / 932 项；**修后 68 套件 / 954 项全过**（期间其他 Bot 新增 acceptance 套件，数字有浮动）
- `npm run test:subagent`：通过（main 9 项 + crash + verify 全部 exit 0）
- `npm run test:electron`：通过（exit 0）
- 临时 Electron 走查脚本 `%TEMP%\v24-ui-walkthrough.cjs`：**17 项断言全过**、无 renderer console error；结果 JSON `%TEMP%\v24-ui-shots\walkthrough-results.json`
- 辅助探针：`%TEMP%\v24-ui-probe.cjs`（展开保持/收起全部/状态色/无 childRunId 禁用/长文本）、`%TEMP%\v24-ui-probe2.cjs`（工具卡目标/重复 start/未知 update/子 limit/截断提示样式）、`%TEMP%\v24-ui-probe3.cjs`（父记录与嵌套子记录隔离）、`%TEMP%\v24-ui-probe4.cjs`（aria-label/formatTarget）、`%TEMP%\v24-ui-probe5.cjs`（父记录子 Agent 区块截图）、`%TEMP%\v24-ui-probe7.cjs`（真实 Tab 焦点环）、`%TEMP%\v24-ui-probe8.cjs`（子命令审批卡干净截图）
- 覆盖：设置页 5 字段/开关/校验/回填、卡片 DOM 契约与 9 态、实时更新、权限徽标与收紧、父状态行、子审批来源与字段共存、启动审批卡、决定词表、子 run 记录、父记录子区块、默认列表过滤、恢复横幅隔离、历史还原顺序、空卡片、XSS、深浅主题、键盘焦点

## 5. 走查用截图（临时目录，未入库）

`%TEMP%\v24-ui-shots\`（1280×800）：

| 文件 | 场景 |
|---|---|
| `01-dark-settings-subagents-off.png` | 深色：设置页「子智能体」5 字段默认关闭、数字输入禁用 |
| `02-dark-subagent-running.png` | 深色：子 Agent 卡片运行中（展开：进度行/任务/权限徽标）+ 父 `subagent` 工具卡目标列 |
| `03-dark-approval-subagent-source.png` | 深色：子 run 写文件审批卡（来源行 + 摘要前缀 + reason/riskTags + 拒绝/允许一次） |
| `03b-dark-approval-subagent-command.png` | 深色：子 run 命令审批卡（来源行 + 沙箱字段 + 动作摘要 + 风险提示共存） |
| `04-dark-approval-subagent-launch.png` | 深色：`subagent` 启动审批卡（名称/任务摘要/请求档位「标准（已收紧为标准）」/预计预算） |
| `05-dark-subagent-states.png` | 深色：多子 Agent 卡片状态（等待启动/已完成展开+截断说明/执行出错/已停止/已中断/已达步数上限/超出预算） |
| `06-dark-subagent-tightened.png` | 深色：父 full-auto 收紧卡片（标准 + 已收紧 + 收紧提示） |
| `07-dark-subagent-child-record.png` | 深色：子卡片「查看完整记录」内嵌子 run 记录（子 Agent 身份/父 run/用量） |
| `08-dark-subagent-history.png` | 深色：历史还原（答案 → 过程块 todo → 子卡片 → 步骤 → 运行记录） |
| `09-light-subagent-card.png` | 浅色：子 Agent 卡片与徽标可读 |
| `10-dark-parent-record-subagents.png` | 深色：父 run 记录查看器「子 Agent」区块（2 个子 Agent 行 + 查看子 run 记录按钮） |
