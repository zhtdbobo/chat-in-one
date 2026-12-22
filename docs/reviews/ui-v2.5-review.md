# chat-in-one v2.5 UI 走查报告（Skills · 工具输出管理 · 上下文压力 · v2.4 遗留清理）

- 日期：2026-12-22 · 走查：UI 工程师 · 基线：HEAD `4144db4`（v2.5 A/B/C 已提交；D 阶段已在工作区落地）
- 范围：`docs/ui-v2.5-spec.md`、`docs/agent-v2.5-prd.md` AC-1..AC-17、`docs/agent-v2.5-{a,b,c}-notes.md`、`docs/agent-v2.5-arch.md` 与现有 `index.html` / `settings.js` / `skillsSettings.js` / `agent.js` / `agentUi.js` / `agent.css`
- 方式：真实 Electron 隐藏窗口加载 `index.html`（隔离 `userData` + 临时工作区，真实 preload/IPC + 合成 run 记录/工具调用夹具），1280×800；临时走查脚本运行后已删除（未提交）；截图存 `%TEMP%\v25-ui-shots\`（18 张，全部 1280×800）。
- 说明：本轮只修 UI 缺陷与必要的 UI 数据投影，不改审批卡结构/决定词表、不改 `package.json` version、不 git commit、不动 `release-notes-v1.2.5.md`。

## 1. 结论

**UI 走查通过。** 六块界面均按规格落地，49 项 Electron DOM/交互/可访问性/对比度断言全部通过，0 条 console error，无横向溢出；共发现 **11 项 UI/UX 缺陷**（高 0 / 中 2 / 低 9），**已修复 9 项（含 2 项中等级）**，剩余 2 项低优先建议未修（理由见 §6）；另有 3 项规格/实现偏差与 2 项既有后端验收失败，均记录在 §6，不属于本轮 UI 改动引入。

回归结果：`npm run test:subagent`（9+1+1）与 `npm run test:electron`（73 项）全部通过；`npx jest --ci --runInBand` 当前工作区为 78 套件 / 1077 项，**77 套件 / 1075 项通过，1 套件 / 2 项失败**，失败项全部来自未跟踪的独立验收文件 `test/unit/agent-v2.5-acceptance.test.js`（预先存在的后端缺陷，详见 §6.3）。

## 2. 逐块走查结果

### 2.1 设置页「技能」页签 — 通过（修复 U-01/U-02/U-03/U-04/U-05/U-08/U-09）

- DOM 契约：`#tab-skills`、`#skills-enabled`、`#skills-refresh-btn`、`#skills-list-status`（`role=status aria-live=polite`）、`#skills-roots`、`#skills-list`（`role=list`）、`.skill-item[role=listitem][data-skill-name][data-source][data-enabled][data-model-invocable]`、`.skill-source-badge`、`.skill-model-badge`、`.skill-disabled-badge`、`.skill-item-enabled`、`#skills-empty`、`#skills-invalid`、`#skills-legacy-list`、`#skills-open-companions-btn` 均存在且属性正确。
- 来源徽标：项目 / 用户 / 内置三来源均实测显示（修复前为「工作区」，见 U-05）；描述、模型可调用/不可调用、已停用徽标、正文/资源元信息均正确。
- 状态：启用/停用切换更新 `data-enabled` 与徽标；全局关闭时列表保留、提示可见、全部 `.skill-item-enabled` disabled 且视觉变淡；空列表显示 `#skills-empty`（虚线框、可读文本）；无效定义显示 `已忽略 1 个无效技能定义：broken（缺少 description（必填））`；旧搭子只读区显示「内置 14 个 · 自定义 1 个」并列出 15 个条目，无启用开关，点击「打开『我的搭档』」成功打开 `#companions-modal`。
- 刷新反馈：点击后 `aria-busy=true`、按钮禁用、文案「刷新中…」、图标保留并旋转；完成后恢复「刷新技能」并显示「已刷新：共 4 个技能（启用 3 个）；忽略 1 个无效定义」。
- 保存：取消设置后不再污染 `state.settings.agent.skills.enabled`；技能项勾选 + 保存正确写入 `settings.agent.skills.disabled`（实测保存 `enabled:true, disabled:['alpha','builtin-helper']`）。
- 主题与对比度：浅色主题下技能描述/元信息/状态/根路径/说明/旧搭子描述/空态文本对比度均 ≥ 4.5:1（实测 4.8–7.24，修复前 2.45）；深色主题截图无不可读元素。无横向溢出。

### 2.2 `skill` 工具卡与 `skill-loaded` 记录 — 通过

- 工具卡 `data-tool="skill"`、`data-skill-name="review"`、标题「加载技能」、目标 `review`、自动执行徽标、`.agent-tool-skill-meta`「技能：review · 正文 3,214 字符」、`.agent-tool-skill-boundary` 均正确显示。
- 不可信文本：结果 `<pre>` 中原样显示 `<skill_content name="review">…` 文本；注入的 `<img src=x onerror="window.__xss=1">` 作为字面文本显示，DOM 中无 `<img>`、`window.__xss` 仍为 0，未发生 innerHTML 注入。
- 错误态：`unknown_skill` 显示「未找到该技能（可能未安装、未启用或名称有误）。」，边界提示仍显示；`skill_not_available` 文案在 `AGENT_ERROR_COPY` 中。
- run 记录查看器：概览 `data-field="skills"`「已加载技能：review」；步骤/子 Agent 区之后显示 `.agent-run-record-skills`，行 `.agent-run-record-skill[data-skill-name="review"]` 显示「正文 3,214 字符 · 资源 1 个」；旧 run 无该区块。

### 2.3 工具输出管理提示 — 通过（修复 U-06/U-07）

- 已落盘：摘要 `.agent-tool-badges` 显示「已落盘」（`data-badge="spill"`）；结果区 `.agent-tool-spill-info` 显示 `spillId sp-1 · 共 30,000 字符；模型可用 read_spill 分段读取。`；`查看完整结果` 与 `下载` 显示，点击「查看完整结果」经真实 `get-agent-tool-result` 成功加载 30,000 字符全文并显示分页信息。
- `read_spill` 工具卡：标题「读取落盘结果」，目标 `sp-1 · 第 0–4000 字符`，自动执行徽标、参数/结果/截断说明正常。
- 已裁剪：`.agent-tool-pruned-badge`「已裁剪」+ `.agent-tool-pruned-note`「已裁剪：保留头 4,096 + 尾 1,024 字符（原 12,345 字符）。」；`查看完整结果` 可用。
- 重复调用：`.agent-tool-repeat-badge`「重复调用 ×3」+ `.agent-tool-repeat-note`；`.agent-notice[data-code="repeat_tool_call"]` 文本正确显示；`Agent.handleEvent` 能把 notice 回填到最近同 tool 调用的 `repeatCount/repeatMessage`。
- 与既有字段共存：本轮未改动审批卡模板/字段/决定词表；`npx jest` 中既有审批与输出策略套件通过（未单独截图审批卡）。
- 下载按钮（无 `exportAgentToolResult` IPC）：有 `spillId` 时按钮显示为 `disabled`，`title="当前版本不支持下载"`；判断见 §4 U-10。

### 2.4 上下文压力可视化 — 通过（修复 U-06/U-07）

- 状态行：`61.6% → 上下文 ~62% · 已裁剪 2 处旧结果`；`85.4% → data-level="warn"`；`98.2% → data-level="bad"`；`0–100` clamp 与 `Math.round` 生效；未知窗口显示「上下文 未知窗口」且不含 `~N%`；无 `contextBudget` 与外部引擎均不追加内置上下文；`title` 含估算明细与 85%/98% 提示；`Agent.handleEvent` + `Agent.statusText` 与 `renderAgentStatus` 同口径。
- 运行详情「上下文」区块：`.agent-run-record-context[data-mode="builtin"]` 显示窗口 128,000 tokens、估算输入 80,000 tokens、输出预留 2,048 tokens、当前占用 ~65%、剩余 ~44,452 tokens、实际 usage（输入 79,000 · 输出 1,200 · 合计 80,200 tokens）、已落盘 1 处 · 30,010 字符、已裁剪 2 处 · 释放 9,000 字符；动作列表与统计正确；无重复标签前缀。
- 85% / 98%：warn 显示徽标「接近上限」+ 警告行；bad 显示「接近/超过上限」+ 红色警告行；`data-level` 与样式一致；未知窗口显示 `—` 与未知说明、无警告/等级徽标。
- 外部引擎：`data-mode="external"`，标题「Codex 用量（thread 差分）」，显示「用量：1,200 tokens」与口径说明，不显示内置百分比/窗口/裁剪动作；`dsh-acp` 路径有对应标题（单测/验收覆盖）。
- 旧 run：无 `context-budget`/spill/pruned 记录时不渲染上下文区块与技能区块，步骤正常显示。
- 浅色主题：warn/bad 状态行对比度 ≥ 4.5:1（实测通过）；深色主题 0 溢出。

### 2.5 D 阶段 UI 小项 — 通过（U-11 为既有原生校验观察）

- `#agent-subagents-max-subagents`：存在，默认 `4`、`min=1/max=8`、label 与 hint 正确；子智能体开关关闭时与其余 5 个数字字段一并 disabled；直接调用 `handleSettingsSave` 校验 9 时显示「子 Agent 单次任务累计上限必须是 1 到 8 的整数。」并阻止保存。
- L-01：`AgentUi.createProcessShell().collapseAllBtn.title` 为「收起本消息内的全部步骤、工具卡片和子 Agent 卡片」。
- L-02/L-03：`docs/ui-v2.4-spec.md` 已按实现回写（截断按实际显示长度；名称 24 字后端上限 + UI 80 字截断 + CSS 180px 省略号），`git diff` 核对通过。

### 2.6 主题、无障碍、布局与回归 — 通过

- 深/浅主题均截图；浅色主题关键文本对比度 4.8–7.24；禁用开关透明度 0.45、`cursor:not-allowed`；空态有虚线框与次级文本色。
- 无障碍属性：`#skills-enabled` 的 `aria-describedby` 指向存在的 hint；刷新按钮 `type=button`、`aria-busy` 正确切换；`.skill-item-enabled` 为原生 checkbox 且有 `aria-label="启用技能 <name>"`；列表 `role=list`、项 `role=listitem`；状态/无效区 `role=status`；旧搭子与工具卡复用原生 `<details>`；工具卡图标 `aria-hidden`；未做屏幕阅读器实测。
- 无 console error；所有关键卡片/设置/运行记录无横向溢出（`scrollWidth-clientWidth <= 1`）。

## 3. 缺陷清单

| 编号 | 等级 | 位置 | 复现/现象 | 修复状态 |
|---|---|---|---|---|
| U-01 | 低 | `src/js/skillsSettings.js` `skillsSetLoading` / `index.html` `#skills-refresh-btn` | 打开设置自动加载后，刷新按钮 `<i>` 图标被 `textContent` 清掉，只剩「刷新技能」文字 | **已修**：HTML 增加 `.skills-refresh-label`，JS 只更新 label 并切换图标 `agent-spin`；复测图标保留 |
| U-02 | 中 | `src/js/main/agent/skills.js` `listSkillsForIpc` / `skillsSettings.js` | 缺 description 的技能在 `#skills-invalid` 显示「未知（缺少 description（必填））」，无法知道哪个技能无效 | **已修**：IPC errors 投影补有界 `name`/`path`；复测显示 `broken（缺少 description（必填））` |
| U-03 | 中 | `src/js/skillsSettings.js` `initSkillsSettings` 全局开关 change | 切换全局开关后直接改 `state.settings.agent.skills.enabled`；点「取消」关闭设置后 state 仍为 false，重新打开显示已关闭而主进程仍启用 | **已修**：改为模块级未保存草稿 `skillsGlobalDraft`，不改 `state.settings`；复测取消后 state 保持 true |
| U-04 | 低 | `src/assets/css/agent.css` v2.5 A 区块 | 浅色主题下 `.skill-item-meta`、`.skills-list-status`、`.skills-roots` 等辅助文本使用 `--text-muted`，对比度仅 2.45:1 | **已修**：v2.5 信息文本改用 `--text-secondary`，复测对比度 7.24；旧搭子描述/说明同步 |
| U-05 | 低 | `src/js/skillsSettings.js` `skillsSourceLabel` | 来源徽标显示「工作区」，PRD §2.1/AC-5 与走查要求为「项目/用户/内置」 | **已修**：`workspace` 徽标改为「项目」；同步 `test/unit/agent-skills-ui.test.js` 断言；规格 §1.3 建议同步更新 |
| U-06 | 低 | `src/js/agentUi.js` `buildRunRecordView` 指标 | 运行详情 `remaining` 与 `actualUsage` 缺 `tokens` 单位，与其他指标不一致 | **已修**：`剩余 ~N tokens`、`合计 N tokens`；同步 `test/unit/agent-context-budget.test.js` 两处断言 |
| U-07 | 低 | `src/js/agentUi.js` `buildRunRecordView` `spillStats`/`prunedStats` | 标签与值重复：「已落盘 已落盘 1 处 · 30,010 字符」「已裁剪 已裁剪 2 处 · 释放…」 | **已修**：值不再重复前缀（标签保持「已落盘/已裁剪」）；同步单测断言 |
| U-08 | 低 | `src/assets/css/agent.css` / `#skills-empty` | 空态无样式，显示为默认亮白正文、无边界提示 | **已修**：补 `.skills-empty` 虚线框/间距/次级文字色 |
| U-09 | 低 | `src/assets/css/agent.css` | 全局关闭后开关 disabled，但滑块仍呈完全激活的蓝色，用户会以为可点 | **已修**：`.skill-item-enabled:disabled + .slider` 降透明度 + `not-allowed` |
| U-10 | 低 | `src/js/agentUi.js` `.agent-tool-download-btn` | 无 `exportAgentToolResult` IPC 时按钮显示但 disabled，仅 `title` 提示；视觉仍像可点击链接，键盘/触摸不可达 title | **未修（可接受回退）**：符合规格「无 IPC 时禁用」；建议下版提供可见提示或隐藏按钮，见 §6.1 |
| U-11 | 低 | `index.html` `#settings-form` / `settings.js` `handleSettingsSave` | 数字字段（含 `#agent-subagents-max-subagents`）带 `min/max`，真实点击提交时浏览器原生约束校验会先拦截，自定义中文错误文案只在直接调用 `handleSettingsSave` 时出现 | **未修**：既有所有数字字段同一模式；加 `novalidate` 会影响全部设置字段，超出本轮最小 UI 改动，记录供后续统一处理 |

## 4. 规格/实现偏差（非本轮缺陷，建议更新规格或后续统一）

1. **notice code**：`docs/ui-v2.5-spec.md` 写 `duplicate_tool_call`，实现为 `repeat_tool_call`（`agent.js` 两种 code 均接受）；实际渲染正常，建议以 `repeat_tool_call` 回写规格。
2. **context actions 形状**：规格示例为 `prune|spill` 带 `callId/tool` 明细；实现按架构只给数字动作（`stub_current`/`prune_old` 等）并映射为 `data-kind="prune"`，`spill` 统计走独立 `spill` 记录；运行详情正确显示但无逐条 callId/tool。`prunedStats` 只显示「N 处 · 释放 X 字符」，无规格示例的「原 X → 保留 Y」。
3. **来源标签**：U-05 已把 UI 徽标改为「项目」；`docs/ui-v2.5-spec.md` §1.3/§1.4 仍写「工作区」，建议同步更新为「项目」。

## 5. 截图清单（`%TEMP%\v25-ui-shots\`，全部 1280×800）

| 文件 | 场景 |
|---|---|
| `01-settings-skills-dark.png` | 深色：技能页签，项目/用户/内置三来源、停用/模型不可调用/无效定义/旧搭子区 |
| `02-settings-skills-legacy-dark.png` | 深色：滚动到旧搭子只读区与「打开我的搭档」 |
| `03-settings-skills-light.png` | 浅色：技能页签（对比度修复后） |
| `04-settings-skills-off-dark.png` | 深色：全局关闭，列表保留、开关禁用变淡、关闭提示 |
| `05-settings-skills-empty-dark.png` | 深色：空态（虚线框）+ 旧搭子区 |
| `06-settings-subagents-max-dark.png` | 深色：D 阶段「单次任务累计子 Agent 上限（1–8）」字段与禁用态 |
| `07-skill-tool-card-dark.png` | 深色：`skill` 工具卡展开，边界提示、`<skill_content>` 字面文本与注入测试 |
| `08-run-record-context-skills-dark.png` | 深色：运行记录上下文区块（正常 65%）+ 概览统计 + 步骤卡 |
| `09-run-record-skills-dark.png` | 深色：运行记录底部「已加载技能」区块与 spill/pruned 卡片徽标 |
| `10-tool-output-spill-dark.png` | 深色：已落盘工具卡（徽标/spillId/说明/查看完整结果/下载）+ 重复提醒 notice |
| `11-tool-output-read-spill-dark.png` | 深色：`read_spill` 工具卡与目标分段 |
| `12-tool-output-pruned-repeat-dark.png` | 深色：已裁剪卡片（说明/查看完整结果）与重复调用 ×3 卡片 |
| `13-context-status-dark.png` | 深色：状态行 normal / warn 85% / bad 98% / 未知窗口 / 无预算 / 外部引擎对照 |
| `14-run-record-context-warn-dark.png` | 深色：运行详情 warn 86% 徽标、警告与动作列表 |
| `15-run-record-context-bad-dark.png` | 深色：运行详情 bad 99% 徽标、红色警告 |
| `16-external-context-dark.png` | 深色：外部引擎「Codex 用量（thread 差分）」口径说明 |
| `17-light-theme-v25.png` | 浅色：工具卡徽标/说明/查看完整结果 |
| `18-light-context-status.png` | 浅色：warn/bad 状态行对比度 |

## 6. 未修项与理由

### 6.1 UI 未修/观察

- **U-10 下载按钮**：无 `exportAgentToolResult` IPC 时 disabled + title 是规格允许的降级；`title` 对键盘/触摸不可达，视觉仍接近可点击链接。建议后续实现 IPC 或改为隐藏/加可见说明；本轮保持最小改动。
- **U-11 原生校验**：`#settings-form` 数字输入自带 `min/max`，点击「保存并应用」时浏览器原生校验先于 `handleSettingsSave`；自定义中文文案已实现并可直接调用验证，但实际 UI 可能显示浏览器气泡。既有字段同模式，未在本次单独修改表单行为。
- 未做屏幕阅读器实测；键盘/aria 检查基于真实 Electron DOM 属性与原生控件语义。

### 6.2 与既有审批卡的关系

未修改 `createApprovalItem`、`#agent-approval-modal`、`riskTags`/`commandActions`/`sandbox`/`reason`/`externalNote`/`subagentSource` 或 `allow_once|deny` 决定词表；全量 Jest 中既有审批/子智能体/工具策略套件通过。

### 6.3 回归测试中的既有失败（非本轮引入）

- 当前工作区有未跟踪的独立验收文件 `test/unit/agent-v2.5-acceptance.test.js` 与 `agent-v2.5-ipc-acceptance.test.js`，全量 `npx jest --ci --runInBand` 因此为 **78 套件 / 1077 项**（基线 76/1044 之外的 2 套件为未跟踪验收测试）。
- 失败 2 项均在 `test/unit/agent-v2.5-acceptance.test.js`，且文件注释已标明为「缺陷（应修）」的后端问题，与本轮 UI 改动无关：
  1. `skills.js` 符号链接扫描使用未定义的 `root.realPath`（应为闭包 `rootReal`），junction 存在时 `discoverSkills` 抛 TypeError；
  2. 子 run 首次 spill 后 `read_spill` schema 重复注入（`runtime.js` 未过滤 + `loop.js` 再次 push）。
- 这两项属于主进程/安全修复范围，本轮 UI 走查未修改；其余 77 套件 / 1075 项全部通过。

## 7. 改动文件

- `src/js/skillsSettings.js`（U-01/U-03/U-05）
- `index.html`（U-01）
- `src/assets/css/agent.css`（U-04/U-08/U-09）
- `src/js/agentUi.js`（U-06/U-07）
- `src/js/main/agent/skills.js`（U-02，UI 数据投影最小配合）
- `test/unit/agent-skills-ui.test.js`（U-05 断言同步）
- `test/unit/agent-context-budget.test.js`（U-06/U-07 断言同步）
- 本报告 `docs/reviews/ui-v2.5-review.md`
- 未改 `package.json` version、未改 `release-notes-v1.2.5.md`、未 git commit；临时走查脚本与临时 `resources/` 目录已清理。

## 8. 测试结果

| 命令 | 结果 |
|---|---|
| 临时 Electron 走查脚本（49 项 DOM/交互/对比度/无溢出断言） | **49/49 通过**，0 console error，18 张 1280×800 截图 |
| `npm run test:subagent` | **通过**：main 9 + crash 1 + verify 1，exit 0 |
| `npm run test:electron` | **通过**：73 项，exit 0（harness 既有未注册 handler 日志噪声不影响结果） |
| `npx jest --ci --runInBand` | **77 套件 / 1075 项通过；1 套件 / 2 项失败**（均为未跟踪 `agent-v2.5-acceptance.test.js` 的既有后端缺陷，见 §6.3） |
