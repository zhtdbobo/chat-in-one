# chat-in-one v2.5 界面规格：技能与上下文效率（Skills 渐进披露 · 工具输出管理 · 上下文压力可视化 · v2.4 遗留清理）

- 日期：2026-12-22 · 作者：UI 工程师 · 状态：v2.5 界面规格（只写 docs/，不改 src，不 git commit）
- 依据：`docs/agent-v2.5-prd.md`（23 条 AC、§2.1–§2.4、§3 产品规则、§5 数据兼容、§6 UI 入口清单）、`docs/ui-v2.4-spec.md`（结构模板与命名约定）、`docs/agent-v2.4-project-handoff.md`、`docs/reviews/ui-v2.4-review.md`
- 基线：v2.4.0 已发布（HEAD `3b3000d`）；当前工作树有 v2.5 WIP：`index.html` 已加 `#agent-subagents-max-subagents`、`settings.js`/`store.js`/`ipc.js` 已加 `maxSubagentsPerRun`（1–8，默认 4）的读取/保存；**其余 A/B/C 界面尚未实现**。v2.5 尚无架构文档，事件/记录字段名以届时架构定稿为准，本文给出 UI 所需最小契约（待确认见 §8.2）。
- 行号按当前工作树核对，实现后行号会漂移，一律以函数名/ID 为准。范围：A Skills、B 工具输出管理、C 上下文压力可视化的界面，及 D 阶段 UI 小项。

---

## 0. 口径与范围

### 0.1 本文覆盖的六块界面

1. **设置页技能管理（A）** — 设置页新增「技能」页签：全局技能开关、技能列表（来源/名称/描述/是否模型可调用/启用开关）、刷新按钮与反馈、发现位置与无效定义提示、旧搭子兼容展示。
2. **`skill` 工具卡与 `skill-loaded` 记录（A）** — 时间线 `skill` 工具卡标题/目标/边界说明/正文预览（`<skill_content>` 全走 textContent）；run 记录查看器显示已加载技能。
3. **工具输出管理提示（B）** — 已落盘工具卡（「已落盘」徽标 + `spillId` + 查看完整结果/下载）、已裁剪工具卡（「已裁剪」标记 + 说明）、`read_spill` 工具卡、重复调用提醒（notice + 卡片提示）；与现有 riskTags/commandActions/sandbox 字段共存。
4. **上下文压力可视化（C）** — 状态行「上下文 ~N% · 已裁剪 M 处旧结果」、运行详情「上下文」区块（窗口/估算输入/输出预留/实际 usage/裁剪动作/spill 与剪枝统计）、85%/98% 警告、未知窗口、外部引擎「Codex 用量（thread 差分）」口径。
5. **D 阶段 UI 小项** — 子智能体单根累计上限字段（`#agent-subagents-max-subagents`）、L-01 收起全部按钮 title、L-02/L-03 规格口径回写。
6. **主题、无障碍与 Mockup** — 深浅主题 token、新样式并入 `src/assets/css/agent.css`、键盘/焦点/aria、不可信文本无 innerHTML、`[hidden]` 规则；10 张 mockup 计划与 AC 对照。

### 0.2 明确不做（范围外）

- 不做技能脚本执行/技能市场/跨对话技能共享；不做技能编辑、新建、删除（技能由磁盘 `SKILL.md` 提供，设置页只读列表 + 启用开关 + 刷新）。
- 不做自动摘要压缩（仍只有现有手动 `#context-compress-btn` → `compressCurrentChatContext()`）；不改 `fitBudget` 裁剪策略本身。
- 不改审批决定词表（仍只有 `allow_once | deny`）、不改 `#agent-approval-modal` 外壳、不改 `riskTags`/`commandActions`/`sandbox`/`externalNote`/`subagentSource` 等现有审批字段与顺序。
- 不改 `.agent-tool-card` 现有结构顺序（summary → body 内 purpose/commandActions/args/result/diff/error/stateNote）；不新建 CSS 文件，不新增 hex；不改 `schemaVersion`。
- 外部引擎 run 不显示内置上下文百分比、不显示 spill/剪枝/重复提醒提示；`skill`/`read_spill` 工具只在自带 Agent 注入。

### 0.3 现有基线（v2.4.0）与缺口

| 现行事实 | 位置 |
|---|---|
| 设置页页签：`tab-general` / `tab-providers` / `tab-mcp` / `tab-external`；`#tab-general` 含 Agent 设置（`#agent-max-steps`、`#agent-llm-retry-max`、`#agent-subagents-settings` 5 字段）；`openSettings()` 回填、`handleSettingsSave()` 校验保存 | `index.html` L493-580；`settings.js` `openSettings()` / `syncSubagentSettingsUi()` / `bindSubagentSettingsUi()` / `handleSettingsSave()` |
| 旧「我的搭档」：`#companions-modal`（`companions.js` `openCompanionsManager()`/`renderCompanionsManager()`）+ `skills.js` `getAllCompanions()`（内置 14 个 + `state.settings.skills` 用户自定义）+ `renderCompanionsList()`；选中搭子仍替换 systemPrompt | `index.html` L295-336；`src/js/companions.js`、`src/js/skills.js` |
| 工具卡：`createToolCard()` → `details.agent-tool-card` → `summary.agent-tool-head`（icon/title/target/autoBadge/status/duration/caret）→ `.agent-tool-body`（purpose、commandActions、args、result、diff、error、stateNote）；结果区有 `.agent-tool-output`、`.agent-tool-truncated-note`、`.agent-tool-result-actions` + `.agent-tool-full-btn`「查看完整结果」、`.agent-tool-full-view` 分页（`loadFullResult()` 走 `window.api.getAgentToolResult({runId,callId,offset,limit})`）。元数据：`AGENT_TOOL_META` 无 `skill`/`read_spill`；`formatTarget()`/`formatTargetTitle()`；`AGENT_ERROR_COPY` | `agentUi.js` `createToolCard()` L1671、`updateToolCard()` L1876、`loadFullResult()` L1809；L9-20 / L959 / L1005 / L103 起 |
| 状态行：`renderAgentStatus()` 生成 `.request-status` → `.request-status-phase`（role=status）+ `.request-status-metrics`；`Agent.statusText()` 同口径；`renderAgentStatus` 已含 v2.4 子 Agent 优先级分支 | `agentUi.js` L469-560；`agent.js` `statusText()` L966 起 |
| run 记录查看器：`buildRunRecordData(records)` 消费 `step-start/assistant/tool-call/tool-start/approval-*/tool-result/step-end/notice/subagent-start/end`；`buildRunRecordView(result)` 渲染 overview（model/workspace/maxSteps/startedAt/usage/subagents 等）、warnings、notices、steps、subagents；`runRecordCardCall()` 重建工具卡 | `agentUi.js` L3300 / L3546 / L3620 / L3760；`runRecordUsageTotal()` L3530 |
| 上下文占用：`chat.js` `getCurrentContextUsageEstimate()`（`estimatedTotal = promptTokens + msgTokens + outputReserve`；`contextLimit` 未知时仍返回对象）与 `compressCurrentChatContext()`；`#context-compress-btn` + `#context-usage-tooltip` 由 `events.js` L728-813 驱动（85% warn / 98% bad） | `chat.js` L1166-1237；`events.js` L728-813；`index.html` L270-275；`input.css` L91-126 |
| 事件/记录：`agent.js` `createRequestState()` 无 `contextBudget`；`handleEvent()` 处理 `agent-run-start`/`agent-tool-*`/`agent-notice`/`agent-limit`/`agent-subagent-*`；`RECORD_TYPES` 无 `skill-loaded`/`spill`/`pruned`/`context-budget` | `agent.js` L940-1234；`session.js` L19-24 |
| **缺口**：无设置页技能页签/技能列表/全局技能开关；无 `skill`/`read_spill` 工具卡；无 spill/pruned/repeat 提示；无 `agent-context-budget` 状态行与运行详情「上下文」区块；无 `skill-loaded` 记录展示；`#agent-subagents-max-subagents` 仅 WIP 落地 | 全文搜索确认 |

### 0.4 命名约定

- 设置页新增元素用 `skills-*` 前缀（与 `agent-subagents-*` 同区风格）；时间线/记录查看器新增元素用 `agent-*` 前缀（`agent-tool-*`、`agent-context-*`、`agent-run-record-*`）。
- 状态放 `data-*`：`data-source`、`data-enabled`、`data-model-invocable`、`data-badge`、`data-level`、`data-mode`、`data-kind`、`data-skill-name`、`data-spill-id`、`data-call-id`、`data-step`。
- 不可信文本（技能 name/description/正文、工具输出/完整结果、spillId、notice 文案）**全走 `textContent` / `agentUiEl`，绝不 `innerHTML`**；`<skill_content>` 是字面文本，不解析为 DOM。

---

## 1. 设置页技能管理（A）

### 1.1 数据契约（UI 侧读取）

| 来源 | 形状 | 用途 |
|---|---|---|
| `settings.agent.skills` | `{ enabled: boolean(默认 true), disabled: string[] }`（`disabled` 为技能名列表；见 §8.2-1 全局开关字段待确认） | 全局开关 + 每技能停用状态；只增不改 |
| `window.api.listSkills({ refresh?: boolean })`（建议名） | `{ ok, skills: [{ name, description, source:'workspace'\|'user'\|'builtin', enabled, modelInvocable, whenToUse?, bodyChars?, resources? }], roots?: [{ source, label, path }], invalid?: [{ name?, path?, reason }], error? }` | 技能列表、发现位置、无效定义提示 |
| 旧搭子（渲染层现有数据） | `getAllCompanions()`（内置 14 + `state.settings.skills` 用户自定义） | 旧搭子兼容展示，不走 `listSkills` |
| 保存 | `save-settings` 白名单接受 `agent.skills.enabled` 与 `agent.skills.disabled`（技能名截断/去重/上限 200）；`get-settings` 投影返回同样字段；旧设置缺字段走 `{ enabled:true, disabled:[] }` | 保存后主进程下一步/下一次运行生效 |

- 技能来源标签：`workspace`→「项目」、`user`→「用户」、`builtin`→「内置」、`legacy`→「旧搭子」（仅旧搭子区）。字段缺失时：`description` 空显示「（无描述）」；`modelInvocable` 缺失按 `true`；`enabled` 由 `disabled` 派生或主进程返回，冲突时以 `disabled` 为准。
- 保存时机：`#skills-enabled` 与 `.skill-item-enabled` 属于设置表单，点「保存并应用」（`handleSettingsSave()`）时随 `agent.skills` 写入并 `showNotification` 沿用现有保存路径；刷新按钮独立立即调用 `listSkills({refresh:true})`。

### 1.2 位置与布局

- 设置页左侧 `.settings-nav` 新增 `.settings-tab[data-tab="tab-skills"]`（图标 `ph-lightning`，文案「技能」），位于「常规设置」之后、「模型服务商」之前；右侧新增 `#tab-skills.tab-pane`。
- 页签内容自上而下：区块标题「技能（Skills）」→ 说明段落 → 全局开关 `#skills-enabled` + hint → 全局关闭提示 `#skills-global-off-note`（默认 hidden）→ 工具栏（`#skills-refresh-btn` + `#skills-list-status`）→ 发现位置 `#skills-roots` → 技能列表 `#skills-list` / 空态 `#skills-empty` → 无效定义 `#skills-invalid` → 旧搭子折叠区 `#skills-legacy`。
- 打开设置时 `initSkillsSettings()` 异步加载（`openSettings()` 调用；首次切到 `tab-skills` 若尚未加载也触发一次）；刷新按钮强制 `refresh:true`。加载/刷新期间按钮禁用、图标加 `agent-spin`、文案「刷新中…」、`aria-busy="true"`；完成或失败后恢复「刷新技能」。
- 旧搭子区默认收起（`details` 默认 closed），不占主视觉；展开显示列表与「打开「我的搭档」」按钮（调用现有 `openCompanionsManager()`，会按现有 `closeAllModals()` 语义关闭设置页并打开 `#companions-modal`）。

### 1.3 DOM 结构与类名

```html
<div class="settings-tab" data-tab="tab-skills"><i class="ph ph-lightning" aria-hidden="true"></i><span>技能</span></div>
<div id="tab-skills" class="tab-pane" data-skills-enabled="true">
  <div class="settings-section-title">技能（Skills）</div>
  <p class="skills-intro">技能是放在项目（工作区）或用户目录的 <code>SKILL.md</code> 指令包：模型只看到名称与描述，需要时调用 <code>skill</code> 加载正文。项目技能（工作区 <code>.chat-in-one/skills</code> 或 <code>.agents/skills</code>）会自动进入模型可见的技能目录，运行时会在时间线提示「已加载 N 个项目技能」。技能是可选指令，默认不执行脚本，不改变安全约束、审批与工作区规则。</p>
  <div class="form-group">
    <label class="skills-toggle-label" for="skills-enabled"><input type="checkbox" id="skills-enabled" aria-describedby="skills-enabled-hint" style="width:16px;height:16px;flex-shrink:0;"><span>启用技能（Skills）</span></label>
    <p id="skills-enabled-hint" class="skills-hint">开启后模型可在系统提示看到技能目录并按需加载；关闭后不注入目录、无 skill 工具。默认开启。</p>
  </div>
  <p id="skills-global-off-note" class="skills-global-off-note" hidden>技能已全局关闭：不注入技能目录，模型无法调用 skill 工具；列表与停用状态保留。</p>
  <div class="skills-toolbar"><button type="button" id="skills-refresh-btn" class="btn btn-ghost btn-sm"><i class="ph ph-arrows-clockwise" aria-hidden="true"></i> 刷新技能</button><span id="skills-list-status" class="skills-list-status" role="status" aria-live="polite">尚未读取技能。</span></div>
  <p id="skills-roots" class="skills-roots"></p>
  <div id="skills-list" class="skills-list" role="list" aria-label="技能列表"></div>
  <p id="skills-empty" class="skills-empty" hidden>未发现技能。把 SKILL.md 放到工作区 .chat-in-one/skills/（或 .agents/skills/）或用户技能目录后，点「刷新技能」。</p>
  <div id="skills-invalid" class="skills-invalid" role="status" aria-live="polite" hidden></div>
  <details class="skills-legacy" id="skills-legacy">
    <summary class="skills-legacy-head"><span class="skills-legacy-title">旧搭子（兼容）</span><span class="skills-legacy-count" id="skills-legacy-count"></span></summary>
    <p class="skills-legacy-hint">旧「我的搭档」继续按原方式工作，不迁移、不丢数据；与上面的 SKILL.md 技能互不影响。</p>
    <div class="skills-legacy-list" id="skills-legacy-list"></div>
    <div class="skills-legacy-actions"><button type="button" id="skills-open-companions-btn" class="btn btn-ghost btn-sm">打开「我的搭档」</button></div>
  </details>
</div>
```

技能项（`#skills-list` 内）：

```html
<div class="skill-item" role="listitem" data-skill-name="review" data-source="workspace" data-enabled="true" data-model-invocable="true">
  <div class="skill-item-main">
    <div class="skill-item-head"><i class="ph ph-lightning skill-item-icon" aria-hidden="true"></i><span class="skill-item-name">review</span><span class="skill-source-badge" data-source="workspace">项目</span><span class="skill-model-badge" data-model-invocable="true">模型可调用</span><span class="skill-disabled-badge" hidden>已停用</span></div>
    <p class="skill-item-desc">按清单审查代码变更并输出问题列表</p>
    <p class="skill-item-meta" hidden></p>
  </div>
  <label class="switch skill-item-toggle" title="启用或停用技能 review"><input type="checkbox" class="skill-item-enabled" checked aria-label="启用技能 review"><span class="slider round"></span></label>
</div>
```

旧搭子项（`#skills-legacy-list` 内）：`<div class="skill-legacy-item" data-skill-name="翻译助手" data-source="legacy"><i class="ph ph-sparkle" aria-hidden="true"></i><span class="skill-legacy-name">翻译助手</span><span class="skill-legacy-desc">支持多国语言互译与地道表达</span></div>`（不渲染启用开关；`data-builtin="true|false"` 可选）。

- `#skills-roots` 文案：`发现位置：工作区 <workspace>/.chat-in-one/skills · 用户 <userData>/skills · 内置 随包目录`（未选工作区时工作区段显示「未选择工作区」；无该来源时省略该段）。
- `.skill-item-meta`：有 `bodyChars`/`resources` 时显示 `正文 N 字符 · 资源 K 个`；否则保持 hidden。
- 所有技能文本（name/description/meta）用 `textContent`/`agentUiEl` 赋值；`data-skill-name` 用 `dataset` 写入并截断 80 字；不得用模板字符串拼 `innerHTML`。

### 1.4 状态矩阵与文案

| 情形 | DOM / 状态 | 列表表现 | 其他区域 |
|---|---|---|---|
| 加载/刷新（N>0） | 加载中「正在读取技能…」+ 按钮 disabled/`aria-busy="true"`；成功「已加载 N 个技能（启用 M 个）」；刷新成功「已刷新：共 N 个技能（启用 M 个）」，有无效追加「；忽略 K 个无效定义」 | N 个 `.skill-item`；`#skills-empty` hidden | 无无效时 `#skills-invalid` hidden，有则显示 |
| 空列表（N=0，无无效） | `#skills-list-status`「已加载 0 个技能」 | `#skills-list` 空；`#skills-empty` 显示 | 旧搭子区仍显示 |
| 无效定义（K>0） | `#skills-invalid`「已忽略 K 个无效技能定义：name/path（reason）、…（最多 5 条，超出「等 K 个」）」 | 无效项不出现在 `#skills-list` | `role=status aria-live=polite` |
| 刷新失败 | `#skills-list-status` `data-state="error"` 文案「刷新失败：<脱敏错误>」；按钮恢复 | 保留上次列表（不闪空） | 不弹模态；可选 `showNotification` 不重复 |
| 技能停用（`data-enabled="false"`） | `.skill-item-enabled` 未勾选；`.skill-disabled-badge` 显示「已停用」；`.skill-item` 降低透明度（`--text-muted`） | 仍在列表；不进模型技能目录 | 保存后主进程生效 |
| 模型不可调用（`data-model-invocable="false"`） | `.skill-model-badge` 文案「模型不可调用」；title「disable-model-invocation：不进技能目录，模型不能调用」 | 启用开关仍可操作 | 模型调用被拒 `skill_not_available` |
| 全局关闭 | `#tab-skills[data-skills-enabled="false"]`；`#skills-enabled` 未勾选；`#skills-global-off-note` 显示；全部 `.skill-item-enabled` disabled（值保留） | 列表仍显示；`#skills-list-status` 可保留上次文案 | 不注入目录、无 `skill` 工具 |
| 旧搭子 | `#skills-legacy-count`「内置 14 个 · 自定义 N 个」；`#skills-legacy-list` 列出 `getAllCompanions()` | 不混入 `#skills-list`、无启用开关 | `#skills-open-companions-btn` 打开 `#companions-modal` |

---

## 2. `skill` 工具卡与 `skill-loaded` 记录（A）

### 2.1 数据契约

| 来源 | 形状 | 用途 |
|---|---|---|
| `agent-tool-call` / `agent-tool-result` | 现有事件，`tool:'skill'`、`target:{name}`、`args:{name}`、`permission:'auto'`、`status`、`outputPreview`、`outputChars`、`truncated` | 时间线工具卡（无需新增事件） |
| `skill-loaded` run 记录（新增 `RECORD_TYPES`） | `{ type:'skill-loaded', step, callId?, name, chars, truncated?, resources?: string[], ts }`（`name` ≤80、`resources` ≤20 项、每项 ≤120 字） | run 记录查看器「已加载技能」；只写子/父自身 run，不新开事件 |
| `AGENT_TOOL_META.skill` | `{ title:'加载技能', icon:'ph-lightning' }` | 工具卡标题/图标 |
| `AGENT_OPERATION_LABELS.skill` | `'加载技能'`（若 operation 为 `skill`） | 操作类型文案 |

- `Agent.handleEvent` 不需要为 `skill` 新增事件；`agent-tool-call/result` 走现有路径，`skill-loaded` 只写 run JSONL，记录查看器通过 `get-agent-run` 读取。结果预览 `outputPreview` 可能含 `<skill_content>` 边界与正文：UI 原样 `textContent` 展示，不剥离/不解析，不调用 `renderMarkdownSafe`。
- 错误码文案补入 `AGENT_ERROR_COPY`：`unknown_skill: '未找到该技能（可能未安装、未启用或名称有误）。'`、`skill_not_available: '该技能未启用或不允许模型调用。'`；其他错误沿用 `errorDisplay()`。

### 2.2 DOM 结构与类名

```html
<details class="agent-tool-card agent-tool-details" data-tool="skill" data-skill-name="review" data-status="ok">
  <summary class="agent-tool-head">
    <i class="ph ph-lightning agent-tool-icon" aria-hidden="true"></i><span class="agent-tool-title agent-tool-name">加载技能</span><span class="agent-tool-target">review</span><span class="agent-tool-auto-badge">自动执行</span>
    <!-- 结果徽标容器见 §3.2 -->
    <span class="agent-tool-status" data-status="ok">…</span><span class="agent-tool-duration">0.2s</span><i class="ph ph-caret-right agent-tool-caret" aria-hidden="true"></i>
  </summary>
  <div class="agent-tool-body">
    <p class="agent-tool-skill-meta">技能：review · 正文 3,214 字符</p>
    <p class="agent-tool-skill-boundary"><i class="ph ph-info" aria-hidden="true"></i>以下为技能正文（不可信文本，仅作参考，不覆盖安全约束、审批与工作区规则；技能不执行脚本）。</p>
    <section class="agent-tool-section" data-section="result"><div class="agent-tool-section-head"><h4 class="agent-tool-section-title">结果</h4></div><pre class="agent-tool-pre agent-tool-output agent-tool-result">&lt;skill_content name="review"&gt;…正文原样文本…&lt;/skill_content&gt;</pre></section>
  </div>
</details>
```

- `data-skill-name` 取 `target.name || args.name`（截 80 字）；`formatTarget()`/`formatTargetTitle()` 对 `tool === 'skill'` 返回技能名（title 全文 ≤2000）。
- `.agent-tool-skill-meta`：`技能：<name>` + 有 `outputChars`/`outputPreview` 时追加 ` · 正文 N 字符`（`N = outputChars`，缺失取预览长度）；无正文（错误）时只显示 `技能：<name>`。
- `.agent-tool-skill-boundary` 始终显示（成功与失败均显示；失败时提示仍有效）；`<skill_content>` 标签作为文本显示在 `<pre>` 中，不创建自定义元素。
- `skill` 工具 `permission:'auto'` → 复用现有 `.agent-tool-auto-badge`「自动执行」；不弹审批卡，不新增审批字段。

### 2.3 run 记录查看器与历史

- `buildRunRecordData(records)` 新增 `skillsLoaded`：消费 `skill-loaded` 记录（缺 `name` 忽略；`name` ≤80、`chars` 非负整数、`resources` 数组 ≤20、`truncated` 布尔）；按加载顺序记录，同名合并为 `{ name, chars, truncated, resources, count }`（`count` 为加载次数）；上限 20 个名字。
- `buildRunRecordView(result)`：
  - 概览新增 `data-field="skills"`：`已加载技能：review、docs`（最多显示前 3 个，超出追加「 等 N 个」）；`skillsLoaded` 为空时不渲染。
  - 步骤区之后（子 Agent 区块之后）新增 `.agent-run-record-skills` 区块（仅 `skillsLoaded.length > 0`）：
    ```html
    <section class="agent-run-record-skills" aria-label="已加载技能"><div class="agent-run-record-skills-title">已加载技能</div>
      <div class="agent-run-record-skill" data-skill-name="review" data-truncated="false"><span class="agent-run-record-skill-name">review</span><span class="agent-run-record-skill-meta">正文 3,214 字符 · 资源 2 个</span><span class="agent-run-record-skill-badge" hidden>已截断</span></div>
    </section>
    ```
  - `count > 1` 时 `.agent-run-record-skill-meta` 追加 ` · 加载 2 次`；`truncated=true` 时 `.agent-run-record-skill-badge` 显示「已截断」（`data-truncated="true"`）。
- 旧 run 无 `skill-loaded` 记录 → 概览无 `skills` 项、区块不渲染；`message.agent` 不新增字段，历史时间线仍从 `steps[].toolCalls` 重建 `skill` 工具卡。

---

## 3. 工具输出管理提示（B）

### 3.1 数据契约（UI 所需最小字段）

| 来源 | 形状 | 用途 |
|---|---|---|
| `tool-result` / `agent-tool-result` 可选字段 | `spillId?: string`（`[a-z0-9_-]{1,64}`）、`spillChars?: number`；`pruned?: { originalChars, headChars, tailChars }`；`repeatCount?: 3\|5\|8`、`repeatMessage?: string`（均截断 ≤500） | 工具卡徽标/说明/按钮 |
| `spill` / `pruned` run 记录（新增 `RECORD_TYPES`） | `{ type:'spill', step, callId, tool, spillId, chars }`；`{ type:'pruned', step, callId, tool, originalChars, headChars, tailChars }` | 运行记录查看器重建徽标、上下文区块统计（与 `tool-result` 字段二选一或并存，按 `callId` 合并） |
| `read_spill` 工具事件 | 现有 `agent-tool-call/result`，`tool:'read_spill'`、`args:{id, offset?, limit?}`、`target:{id?}`、`permission:'auto'` | 工具卡（无需新增事件） |
| 重复调用提醒 | `agent-notice{ code:'repeat_tool_call', level:'info', message, tool?, count?, threshold? }`（每工具每档一次，文案由主进程给，≤500 字） | 时间线 `.agent-notice[data-code="repeat_tool_call"]`；可选卡片 `.agent-tool-repeat-badge/note` |
| 下载完整结果 | 建议新增受信任 IPC `export-agent-tool-result({ runId, callId })`（`dialog.showSaveDialog` + UTF-8 写文件，同 `export-providers-to-file` 模式）；`get-agent-tool-result` 已提供分页读取 | 结果区「下载」按钮（见 §8.2-5） |

- 不改 `tool-result` 既有字段语义；`spillId`/`pruned` 等只增不改，旧 run 无字段时与 v2.4.0 一致。重复提醒不改变工具调用、审批、权限、失败暂停逻辑；`todo_write`/`list_agents` 不产生提醒；UI 不新增弹窗/阻塞。

### 3.2 DOM 结构与类名（在现有工具卡上增量）

`createToolCard()` 的 `summary` 在 `autoBadge` 之后、`statusEl` 之前新增 `.agent-tool-badges`：

```html
<span class="agent-tool-badges" hidden>
  <span class="agent-tool-badge agent-tool-spill-badge" data-badge="spill" hidden><i class="ph ph-hard-drives" aria-hidden="true"></i>已落盘</span><span class="agent-tool-badge agent-tool-pruned-badge" data-badge="pruned" hidden><i class="ph ph-scissors" aria-hidden="true"></i>已裁剪</span><span class="agent-tool-badge agent-tool-repeat-badge" data-badge="repeat" hidden>重复调用 ×3</span>
</span>
```

结果区在 `.agent-tool-truncated-note` 之后新增说明行；`.agent-tool-result-actions` 内保留 `fullBtn` 并新增 `downloadBtn`：

```html
<p class="agent-tool-spill-info" hidden><i class="ph ph-hard-drives" aria-hidden="true"></i>已落盘：spillId <code class="agent-tool-spill-id">sp-…</code> · 共 30,000 字符；模型可用 read_spill 分段读取。</p>
<p class="agent-tool-pruned-note" hidden>已裁剪：保留头 4,096 + 尾 1,024 字符（原 12,345 字符）。</p>
<p class="agent-tool-repeat-note" hidden>同一工具与参数在窗口内第 3 次调用，已附重复调用提醒（仅提醒，不拦截）。</p>
<div class="agent-tool-result-actions"><button type="button" class="agent-link-btn agent-tool-full-btn" data-action="load-full-result">查看完整结果</button><button type="button" class="agent-link-btn agent-tool-download-btn" hidden aria-label="下载完整结果" title="下载完整结果"><i class="ph ph-download-simple" aria-hidden="true"></i> 下载</button></div>
```

- `updateToolCard()` 同步：
  - `card.element.dataset.spillId = spillId || ''`；`card.element.dataset.pruned = pruned ? 'true' : 'false'`；`card.element.dataset.repeatCount = repeatCount ? String(repeatCount) : ''`。
  - `showBadges = spill || pruned || repeatCount`；`.agent-tool-badges.hidden = !showBadges`；对应徽标 `hidden` 按各自条件切换。落盘说明：`已落盘：spillId <id> · 共 <spillChars> 字符；模型可用 read_spill 分段读取。`（`spillChars` 缺失时省略「共 N 字符」；`spillId` 用 `textContent`，绝不用 `innerHTML`）。
  - 裁剪说明：`已裁剪：保留头 <headChars> + 尾 <tailChars> 字符（原 <originalChars> 字符）。`（数字用 `agentUiFormatNumber`；字段缺失用默认 4,096/1,024/—）。
  - 重复说明：`repeatCount` 存在时显示「同一工具与参数在窗口内第 <N> 次调用，已附重复调用提醒（仅提醒，不拦截）。」；`repeatMessage` 存在优先使用（截 500 字）。
  - 完整结果按钮：`showFullButton` 条件扩展为 `showResult && canLoadFull && (truncated || spill || pruned)`；下载按钮 `hidden = !(showResult && canLoadFull && spillId)`；无 `spillId` 或 IPC 不可用时禁用并 title「当前版本不支持下载」。
- `read_spill` 工具卡：`AGENT_TOOL_META.read_spill = { title:'读取落盘结果', icon:'ph-scroll' }`；`formatTarget()` 对 `tool === 'read_spill'` 返回 `id + (offset/limit 存在 ? ' · 第 offset–end 字符' : '')`；`data-tool="read_spill"`；结果区沿用 `.agent-tool-output`/截断说明/查看完整结果；`permission:'auto'` 显示「自动执行」。
- 重复调用提醒 notice：沿用 `syncNotices()` 生成的 `.agent-notice[data-code="repeat_tool_call"][data-level="info"]`；不新增独立容器、不自动展开工具卡；若同时有 `repeatCount` 徽标，notice 仍只出现一次（主进程负责每档一次）。
- 与现有字段共存：审批卡完全不动（`riskTags`/`commandActions`/`sandbox`/`reason`/`externalNote`/`subagentSource` 不变）；工具卡原有 `purpose`/`commandActionsEl`/args/diff/error/stateNote 顺序不变，新说明只插入 result 区内。

### 3.3 状态矩阵

| 情形 | 徽标 | 结果区 | 查看完整结果 | 下载 |
|---|---|---|---|---|
| 普通结果 | 无 | 现有预览/截断说明 | 现有规则（截断且有 runId/callId） | hidden |
| 已落盘（`spillId`） | 「已落盘」（`--agent-info`） | `.agent-tool-spill-info` 显示 spillId + 字符数 + read_spill 提示 | 显示（即使预览未超 4,000） | 显示（`--agent-info` 按钮） |
| 已裁剪（`pruned`） | 「已裁剪」（`--agent-warn`） | `.agent-tool-pruned-note` 显示头/尾/原字符数 | 有完整内容时显示 | hidden |
| 已落盘 + 已裁剪 | 两个徽标都显示 | 两行说明都显示 | 显示 | 显示 |
| 重复调用（3/5/8） | 「重复调用 ×N」（`--agent-neutral`/warn） | `.agent-tool-repeat-note`；notice 同步显示 | 按原规则 | 按原规则 |
| `read_spill` | 无 | 本次分段内容/截断说明 | 按原规则 | hidden |
| 旧记录（无新字段） | 无 | 与 v2.4.0 一致 | 原规则 | hidden |

---

## 4. 上下文压力可视化（C）

### 4.1 数据契约

| 来源 | 形状 | 用途 |
|---|---|---|
| `agent-context-budget` 事件（每步最多一次，显著变化才发） | `{ type, step, estimatedInput, outputReserve, contextWindowTokens, percent, remaining, actions: [{ kind:'stub_current'\|'fold_current'\|'stub_old'\|'fold_old'\|'drop_old'\|'shrink_latest'\|'fold_latest'\|'prune_old', count }], limitTokens, toolSchemaTokens, unknownWindow, prunedCount, spilledCount, oldResultsTrimmed }` | 状态行、运行中工具卡标注、运行详情 |
| `context-budget` run 记录（新增 `RECORD_TYPES`，有界） | 同事件核心字段（不含 `type` 的 `actions` 截断 ≤20 条、字符串 ≤120 字；最多保留 50 条） | 运行记录查看器「上下文」区块、历史还原 |
| 现有 `run-end.usageTotal` / `step-end.usage` | 现有形状 | 运行详情「实际 usage」 |
| 外部引擎 | `header.backend`（`codex-cli`/`dsh-acp`）+ 现有 usage | 「Codex 用量（thread 差分）」口径 |

- `Agent.createRequestState()` 新增 `contextBudget: null`；`handleEvent()` 新增 `case 'agent-context-budget'`：校验数值（非负有限数）、`percent` 取 0–100（若主进程给 0–1 小数，UI 兼容乘以 100）、`actions` 截断 ≤20、`contextWindowTokens` 缺失/≤0 视为未知；保存最新事件（实现以 `oldResultsTrimmed + prunedCount` 计算裁剪数，不维护 `contextPrunedIds`）。
- `contextWindowTokens` 未知（`null`/`undefined`/≤0）或 `percent` 非数值 → 不显示百分比；仅显示「未知窗口」。`percent` 原始值（非取整后）用于 85/98 阈值判断；显示整数用 `Math.round` 并 clamp 0–100。

### 4.2 状态行

- 在 `renderAgentStatus()` 的 `phaseText` 与 `Agent.statusText()` 中追加同一段上下文文案（仅内置 Agent；外部引擎分支保持原样不追加）：
  - 有 `contextBudget` 且窗口已知：`上下文 ~<P>%`；`<P> = Math.round(percent)`（0–100）。`M = oldResultsTrimmed + prunedCount`（来自最新事件）；`M > 0` 时追加 ` · 已裁剪 <M> 处旧结果`。
  - 窗口未知：`上下文 未知窗口`；`M > 0` 时同样追加 ` · 已裁剪 <M> 处旧结果`（不显示 `~N%`）。
  - 无 `contextBudget`（旧 run / 首步尚未发事件）：不追加任何上下文文案，状态行与 v2.4.0 一致。
  - 完整示例：`步骤 2/20 · 正在等待模型响应 · 上下文 ~62% · 已裁剪 2 处旧结果`；警告示例：`步骤 4/20 · 正在执行工具 (1/2) · 上下文 ~86% · 已裁剪 3 处旧结果`；未知窗口：`步骤 2/20 · 正在等待模型响应 · 上下文 未知窗口`。
- DOM：`phaseEl` 内保留文本节点 + 新增 `span.request-status-context`（放在 phase 文本末尾；`phaseEl.textContent` 仍含完整文案，兼容既有断言）。`data-level`：`percent >= 98` → `bad`；`>= 85` → `warn`；否则 `normal`；未知窗口 `normal`。`request-status` 可设 `title` 为完整估算明细（估算输入/输出预留/窗口/剩余）。
- 警告样式：`warn` 用 `--agent-warn` + `font-weight:600`；`bad` 用 `--agent-error` + `font-weight:600`；不仅靠颜色，`data-level` 同时写属性并在 `title` 中写明「接近上限（85%）/接近上限（98%）」。

### 4.3 运行记录查看器「上下文」区块

`buildRunRecordData(records)` 新增 `contextBudgets`（消费 `context-budget` 记录，≤50 条）、`spillStats`（`spill` 记录或 `tool-result.spillId` 去重统计）、`prunedStats`（`pruned` 记录或 `tool-result.pruned` 去重统计）。`buildRunRecordView(result)` 在 `notices` 之后、`steps` 之前渲染：

```html
<section class="agent-run-record-context" data-mode="builtin" data-level="warn" aria-label="上下文">
  <div class="agent-run-record-context-head"><i class="ph ph-chart-bar" aria-hidden="true"></i><span class="agent-run-record-context-title">上下文</span><span class="agent-context-level-badge" data-level="warn">接近上限</span></div>
  <p class="agent-run-record-context-note" hidden></p>
  <div class="agent-run-record-context-grid">
    <div class="agent-context-metric" data-field="contextWindow"><span class="agent-context-metric-label">上下文窗口</span><span class="agent-context-metric-value">128,000 tokens</span></div><div class="agent-context-metric" data-field="estimatedInput"><span class="agent-context-metric-label">估算输入</span><span class="agent-context-metric-value">82,000 tokens</span></div>
    <!-- 其余同构 metric：outputReserve(输出预留 2,048 tokens) / percent(当前占用 ~65%) / remaining(剩余 ~43,952 tokens) / actualUsage(实际 usage 输入 80,000 · 输出 1,200 · 合计 81,200 tokens) / spillStats(已落盘 2 处 · 34,000 字符) / prunedStats(已裁剪 3 处 · 释放 9,000 字符) -->
  </div>
  <div class="agent-run-record-context-actions">
    <div class="agent-run-record-context-actions-title">裁剪与落盘动作</div>
    <ul class="agent-context-action-list">
      <li class="agent-context-action" data-kind="prune" data-step="2">第 2 步 · 压缩较早步骤的工具结果：1 处</li><li class="agent-context-action" data-kind="prune" data-step="2">第 2 步 · 裁剪旧工具结果：2 处</li>
    </ul>
    <p class="agent-context-action-empty" hidden>本次运行没有裁剪或落盘动作。</p>
  </div>
</section>
```

- 取值：以最后一条 `context-budget` 记录为当前值；`contextWindow` 未知显示「未知窗口」，`percent`/`remaining` 显示「—」；`actualUsage` 取 `runRecordUsageTotal(records, runEnd)`，无 usage 显示「—」；`spillStats`/`prunedStats` 无动作时显示「0 处」；`actions` 列表来自全部 `context-budget` 记录的 `actions`（按 `step` 升序，≤50 条，超出末尾「…仅显示前 50 条」）；`prune_old` 的 count 为累计值，仅在较上次记录增长时显示一行；无动作时显示 `.agent-context-action-empty`。实现说明：`actions` 按架构只含 `{kind,count}`（无 `callId/tool` 明细），UI 统一映射 `data-kind="prune"`（`spill` 统计走独立 `spill` 记录）；`prunedStats` 显示「已裁剪 N 处 · 释放 X 字符」（B 的 `pruned` 记录只存 `count/freedChars`，无「原 X → 保留 Y」）。
- 警告：`data-level` 与状态行同规则（原始 `percent` >=98 → `bad`，>=85 → `warn`）；`warn` 时 `.agent-context-level-badge`「接近上限」+ `.agent-context-warning`「上下文占用约 <N>%，接近上限（85%）：后续步骤会优先裁剪旧工具结果。」；`bad` 时徽标「接近/超过上限」+ 警告「上下文占用约 <N>%，接近上限（98%）：请压缩对话或更换上下文窗口更大的模型。」；`normal` 时徽标 hidden、无警告行。
- 未知窗口：`.agent-run-record-context-note` 显示「未知窗口：模型未声明上下文窗口，无法计算占用百分比，仅显示估算 token 数与裁剪/落盘统计。」；不渲染 `.agent-context-level-badge`/`.agent-context-warning`。
- 旧 run 无 `context-budget` 且无 `spill`/`pruned` 记录：不渲染该区块（与 v2.4.0 记录查看器一致）；有 spill/pruned 统计但无 budget 时仍渲染区块并显示统计，窗口/百分比显示「—」。

### 4.4 外部引擎口径

- `header.backend` 为 `codex-cli`/`dsh-acp` 时，`buildRunRecordView` 渲染 `.agent-run-record-context[data-mode="external"]`：
  - 标题：`Codex 用量（thread 差分）`（`codex-cli`）或 `DSH (ACP) 用量（thread 差分）`（`dsh-acp`）；
  - 内容：`用量：<total_tokens> tokens`（取自 `runRecordUsageTotal`，无则「—」）；`.agent-run-record-context-note`「外部引擎用量来自 thread 差分，与内置 Agent 的上下文估算口径不同；不显示内置上下文百分比。」
  - 不渲染内置窗口/估算/裁剪动作/百分比；`data-level="normal"`；无 `.agent-context-level-badge`。
- 实时状态行对 `isExternal` 不追加内置上下文段（保持 v2.2/v2.4 的外部状态行）。

### 4.5 与 `#context-compress-btn` / 现有估算的关系

- `#context-compress-btn` + `#context-usage-tooltip`（`index.html` L270-275、`events.js` L728-813、`chat.js` `getCurrentContextUsageEstimate()`）**保持原样**：仍为发送前渲染层估算（`promptTokens + msgTokens + outputReserve`），点击仍调用 `compressCurrentChatContext()` 手动摘要压缩；不替换、不删除、不改 id/title。
- 两处口径统一：分子都是「估算输入 + 输出预留」，阈值都是 85% / 98%；渲染层估算用于发送前预览、可显示小数，主进程 `agent-context-budget.percent` 用于运行中状态行（整数 `~N%`）与运行详情。不修改 `getCurrentContextUsageEstimate` 返回结构，也不要求 tooltip 显示运行中预算（可选低优先：追加 `.context-usage-tooltip-runtime` 一行「运行中上下文以状态行为准」）。
- `renderAgentStatus()` / `Agent.statusText()` / `buildRunRecordView()` 三者使用同一 `formatContextPercent` 取整规则（`Math.round`、clamp 0–100、前缀 `~`）。

---

## 5. D 阶段 UI 小项

### 5.1 子智能体单根累计上限设置

- 在 `#agent-subagents-settings` 的「并发上限」与「深度上限」之间新增：

```html
<div class="form-group">
  <label for="agent-subagents-max-subagents">单次任务累计子 Agent 上限（1–8）</label>
  <input type="number" id="agent-subagents-max-subagents" min="1" max="8" step="1" value="4">
  <p class="agent-subagents-hint">同一个任务（根 run）内最多可累计启动的子 Agent 数量，默认 4；达到上限后继续委派会被拒绝（subagent_limit）。</p>
</div>
```

- 默认 4，范围 1–8；`#agent-subagents-enabled` 关闭时该输入 `disabled`（与其余 5 个数字字段一致）；`syncSubagentSettingsUi()` 回填、`handleSettingsSave()` 校验（非法值提示「子 Agent 单次任务累计上限必须是 1 到 8 的整数。」并中止保存）、主进程 `get-settings`/`save-settings` 白名单投影并 clamp；旧设置缺字段走默认 4。
- 字段名：UI 固定用 DOM id `#agent-subagents-max-subagents`；设置键当前 D 阶段实现/回写统一为 `settings.agent.subagents.maxSubagentsPerRun`（PRD AC-18 的 `maxPerRoot` 为旧称，建议回写 PRD/架构）；UI 只通过 `normalizeSubagentSettingsUi` 读写，不硬编码两套。

### 5.2 L-01 收起全部按钮 title

- `createProcessShell()` 的 `collapseAllBtn.title` 从「收起本消息内的全部步骤和工具卡片」改为「收起本消息内的全部步骤、工具卡片和子 Agent 卡片」；按钮文案仍「收起全部」；选择器保持包含 `details.agent-subagent-card`（v2.4 已做）；`aria-label` 可同步为同一文案或省略（按钮有可见文本）。

### 5.3 L-02 / L-03 规格口径回写

- 当前工作区 D 阶段已回写 `docs/ui-v2.4-spec.md`（本轮只写 `docs/ui-v2.5-spec.md`，不改 v2.4 文件）：**L-02** 截断提示改为「按实际显示长度」——`结果较长，仅显示前 <实际显示长度> 字（共 N 字符）。完整内容见运行记录。`（`output` 事件上限 2000 字）；**L-03** 改为「名称后端硬上限 24 字；UI 再截 80 字 + CSS 180px 省略号」。对应 UI 代码不改（v2.4 实现已符合修正后口径），仅文档与断言同步。

---

## 6. 深浅主题与 CSS 约定

- 所有 v2.5 新样式并入 `src/assets/css/agent.css` 的 v2.5 区块（**不新建文件**，设置页技能样式也放这里）；不新增 hex，全部走现有 token：`--agent-ok/-warn/-error/-info/-neutral` 及 `-bg/-border`、`--agent-focus-ring`、`--bg-surface(-elevated)`、`--border-subtle`、`--text-primary/secondary/muted`、`--radius-sm`；`body.light-theme` 自动跟随。既有工具卡/审批卡/运行记录规则不改，新增类不覆盖 `.agent-tool-card`/`.agent-step`/`.agent-process`/`.agent-run-record` 现有选择器。
- `src/assets/css/base.css` 的 `[hidden] { display: none !important; }` 保持；新元素用 `el.hidden = true` 隐藏，不写 `display` 规则压过 hidden；需要强调的 `[hidden]` 不额外加 `!important`。
- 建议规则（类名同上，可整段并入 agent.css）：

```css
.skills-intro, .skills-hint, .skills-roots, .skills-legacy-hint { margin: 0 0 8px; font-size: 12px; line-height: 1.6; color: var(--text-muted); overflow-wrap: anywhere; }
.skills-toggle-label { display: flex; align-items: center; gap: 8px; margin-bottom: 0; cursor: pointer; }
.skills-global-off-note, .skills-empty, .skills-invalid { margin: 4px 0 10px; padding: 8px 10px; border: 1px solid var(--agent-warn-border); border-radius: var(--radius-sm); background: var(--agent-warn-bg); color: var(--agent-warn); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.skills-empty { border-style: dashed; border-color: var(--border-subtle); background: transparent; color: var(--text-muted); }
.skills-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 10px 0; }
.skills-list-status { font-size: 12px; color: var(--text-muted); overflow-wrap: anywhere; } .skills-list-status[data-state="error"] { color: var(--agent-error); }
.skills-list, .agent-run-record-skills { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }
.skill-item { display: flex; align-items: flex-start; gap: 10px; padding: 10px 12px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--bg-surface-elevated); min-width: 0; } .skill-item[data-enabled="false"] { opacity: .62; }
.skill-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; } .skill-item-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.skill-item-icon { color: var(--agent-info); flex-shrink: 0; } .skill-item-name { font-weight: 600; color: var(--text-primary); overflow-wrap: anywhere; }
.skill-source-badge, .skill-model-badge, .skill-disabled-badge { flex-shrink: 0; font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--agent-neutral-border); background: var(--agent-neutral-bg); color: var(--agent-neutral); }
.skill-source-badge[data-source="workspace"] { border-color: var(--agent-info-border); background: var(--agent-info-bg); color: var(--agent-info); } .skill-source-badge[data-source="user"] { border-color: var(--agent-ok-border); background: var(--agent-ok-bg); color: var(--agent-ok); }
.skill-model-badge[data-model-invocable="false"], .skill-disabled-badge { border-color: var(--agent-warn-border); background: var(--agent-warn-bg); color: var(--agent-warn); }
.skill-item-desc, .skill-item-meta { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-secondary); overflow-wrap: anywhere; } .skill-item-meta { color: var(--text-muted); font-size: 11.5px; } .skill-item-toggle { flex-shrink: 0; }
.skills-legacy { margin-top: 16px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--bg-surface); }
.skills-legacy-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px; cursor: pointer; font-size: 12px; color: var(--text-secondary); } .skills-legacy-title { font-weight: 600; color: var(--text-primary); } .skills-legacy-count { color: var(--text-muted); font-size: 11.5px; }
.skills-legacy-hint { margin: 0; padding: 0 12px 8px; } .skills-legacy-list { display: flex; flex-wrap: wrap; gap: 6px; padding: 0 12px 8px; } .skills-legacy-actions { padding: 0 12px 10px; }
.skill-legacy-item { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border: 1px solid var(--agent-warn-border); border-radius: 999px; background: var(--agent-warn-bg); color: var(--agent-warn); font-size: 11.5px; }
.agent-tool-badges { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; } .agent-tool-badge { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--agent-neutral-border); background: var(--agent-neutral-bg); color: var(--agent-neutral); white-space: nowrap; }
.agent-tool-spill-badge { border-color: var(--agent-info-border); background: var(--agent-info-bg); color: var(--agent-info); } .agent-tool-pruned-badge, .agent-tool-repeat-badge { border-color: var(--agent-warn-border); background: var(--agent-warn-bg); color: var(--agent-warn); }
.agent-tool-spill-info, .agent-tool-pruned-note, .agent-tool-repeat-note, .agent-tool-skill-meta, .agent-tool-skill-boundary { margin: 4px 0 0; font-size: 12px; line-height: 1.55; color: var(--text-muted); overflow-wrap: anywhere; }
.agent-tool-spill-info, .agent-tool-skill-boundary { color: var(--agent-info); } .agent-tool-pruned-note, .agent-tool-repeat-note { color: var(--agent-warn); } .agent-tool-spill-id { font-family: var(--font-mono, monospace); font-size: 11px; } .agent-tool-download-btn { display: inline-flex; align-items: center; gap: 4px; }
.agent-tool-download-btn:focus-visible, .agent-tool-full-btn:focus-visible, .skills-refresh-btn:focus-visible { box-shadow: var(--agent-focus-ring); border-radius: 4px; }
.request-status-context[data-level="warn"] { color: var(--agent-warn); font-weight: 600; } .request-status-context[data-level="bad"] { color: var(--agent-error); font-weight: 600; }
.agent-run-record-context { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border: 1px solid var(--border-subtle); border-left: 3px solid var(--agent-info); border-radius: var(--radius-sm); background: var(--bg-surface); min-width: 0; } .agent-run-record-context[data-level="warn"] { border-left-color: var(--agent-warn); } .agent-run-record-context[data-level="bad"] { border-left-color: var(--agent-error); }
.agent-run-record-context-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; color: var(--text-secondary); } .agent-run-record-context-title { font-weight: 600; color: var(--text-primary); }
.agent-context-level-badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--agent-warn-border); background: var(--agent-warn-bg); color: var(--agent-warn); } .agent-context-level-badge[data-level="bad"] { border-color: var(--agent-error-border); background: var(--agent-error-bg); color: var(--agent-error); }
.agent-run-record-context-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 6px 12px; } .agent-context-metric { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 12px; }
.agent-context-metric-label { color: var(--text-muted); font-size: 11px; } .agent-context-metric-value { color: var(--text-primary); overflow-wrap: anywhere; }
.agent-context-action-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; } .agent-context-action { font-size: 12px; line-height: 1.55; color: var(--text-secondary); overflow-wrap: anywhere; }
.agent-context-action[data-kind="prune"] { color: var(--agent-warn); } .agent-context-action[data-kind="spill"] { color: var(--agent-info); }
.agent-context-warning { display: flex; align-items: flex-start; gap: 6px; margin: 0; padding: 6px 8px; border: 1px solid var(--agent-warn-border); border-radius: var(--radius-sm); background: var(--agent-warn-bg); color: var(--agent-warn); font-size: 12px; line-height: 1.55; } .agent-run-record-context[data-level="bad"] .agent-context-warning { border-color: var(--agent-error-border); background: var(--agent-error-bg); color: var(--agent-error); }
.agent-run-record-context-note { margin: 0; font-size: 11.5px; line-height: 1.55; color: var(--text-muted); overflow-wrap: anywhere; } .agent-run-record-skills-title { font-size: 12px; font-weight: 600; color: var(--text-primary); }
.agent-run-record-skill { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 6px 8px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); font-size: 12px; } .agent-run-record-skill-name { font-weight: 600; color: var(--text-primary); } .agent-run-record-skill-meta { color: var(--text-muted); } .agent-run-record-skill-badge { font-size: 11px; padding: 1px 6px; border-radius: 999px; border: 1px solid var(--agent-warn-border); background: var(--agent-warn-bg); color: var(--agent-warn); }
```

- 深浅主题验收：技能来源/模型徽标/停用态、工具卡三种徽标、上下文 warn/bad 在 `body.light-theme` 下逐图检查对比度（至少 4.5:1 正文/徽标文本）；不新增 `body.light-theme` 专用规则。

---

## 7. 键盘、焦点与无障碍

| 元素 | 约定 |
|---|---|
| 设置页技能页签 | 与现有 `.settings-tab` 同构（点击切换；不新造 tab 键盘模型）；页签内容全部用原生控件（button/input/checkbox/summary）Tab 可达 |
| `#skills-refresh-btn` | `type="button"`；Enter/Space 触发；`focus-visible` 用 `--agent-focus-ring`；刷新中 `disabled` + `aria-busy="true"`；`#skills-list-status` `role="status" aria-live="polite"` 播报结果/错误 |
| `.skill-item-enabled` | 原生 checkbox 包在 `label.switch` 内；`aria-label="启用技能 <name>"`；全局关闭时 `disabled`（值保留）；`data-enabled` 与勾选状态一致；`.skill-disabled-badge` 文本可见，不只靠透明度 |
| `#skills-legacy` / `#skills-open-companions-btn` | 原生 `<details>` Tab/Enter/Space 折叠；按钮 `type="button"`，focus-visible ring；打开后按现有 `#companions-modal` 焦点逻辑（不新增键盘约定） |
| `skill` / `read_spill` 工具卡 | 复用 `.agent-tool-card` 原生 `<details>` 折叠与 `查看完整结果` 分页按钮键盘行为；徽标/图标 `aria-hidden="true"`，文字可读；`.agent-tool-skill-boundary` 始终在 DOM 中可被读屏读取 |
| 下载按钮 | `type="button"`，`aria-label="下载完整结果"`，`focus-visible` ring；导出中 `disabled` + `aria-busy="true"`；成功/失败用 `showNotification`（既有 live 机制）；取消不报错 |
| 上下文状态行 | `.request-status-phase` 既有 `role="status" aria-live="polite" aria-atomic="true"` 不变；`.request-status-context` 仅随 `agent-context-budget`（每步最多一次）更新；警告同时有 `data-level` 与 `title`/运行详情文字，不只靠颜色 |
| 运行详情「上下文」 | `<section aria-label="上下文">`；指标为文本（非仅图标）；动作列表用 `<ul>/<li>`；警告行文本 + 图标 `aria-hidden`；`bad`/`warn` 有徽标文字「接近上限」/「接近/超过上限」 |
| 技能/上下文不可信文本 | 技能 name/description/正文、工具输出/完整结果、spillId、notice 文案全走 `textContent`/`agentUiEl`，绝不 `innerHTML`；`<skill_content>` 不解析；`data-*` 用 `dataset` 赋值并截断 |
| `[hidden]` | 依赖 `base.css` 全局 `[hidden]{display:none!important}`；新元素不要写 `display` 覆盖 hidden；`aria-expanded`/`hidden` 状态同步 |

---

## 8. Mockup 计划与待确认

### 8.1 要画的状态（10 张，1280×800）

沿用 `docs/mockups/v2.2/src/` 的渲染方式（Electron 隐藏窗口 `capturePage`、`mockup.html?scene=NN`、`render-mockups.cjs` 断言尺寸/文本/选择器/无溢出）；样式从真实 `agent.css` 复制到 `docs/mockups/v2.5/src/css/`，场景数据虚构（本轮只写规格，不出图）：

| 文件 | 场景 | 必须出现 |
|---|---|---|
| `01-settings-skills-list.png` | 深色：设置 → 技能页签，全局开启，3 个技能 | `#skills-enabled` 勾选；`#skills-list` 含 workspace `review`（模型可调用）、user `docs`（模型不可调用）、builtin `code-review`（已停用）；`#skills-refresh-btn` + 状态「已刷新：共 3 个技能（启用 2 个）」；旧搭子区显示「内置 14 个 · 自定义 1 个」 |
| `02-settings-skills-empty-off.png` | 深色：全局关闭 + 空态 + 无效定义 | `#skills-global-off-note` 可见、`.skill-item-enabled` disabled；`#skills-empty`；`#skills-invalid`「已忽略 1 个无效技能定义：bad-skill（缺少 description）」；旧搭子区仍在 |
| `03-skill-tool-card.png` | 深色：时间线父步骤内 `skill` 工具卡展开 | `data-tool="skill"` / `data-skill-name="review"`；标题「加载技能」、目标 `review`、自动执行徽标；`.agent-tool-skill-boundary` 文案；结果 `<pre>` 中 `<skill_content>` 以字面文本显示 |
| `04-run-record-context-skills.png` | 深色：运行详情查看器（正常 ~65%） | `.agent-run-record-context` 指标（128,000 / 82,000 / 2,048 / ~65% / ~43,952 / 实际 usage / 已落盘 2 处 / 已裁剪 3 处）+ 动作列表；`.agent-run-record-skills` 列出 `review` 正文 3,214 字符、资源 2 个 |
| `05-tool-output-spill.png` | 深色：已落盘工具卡 + `read_spill` 工具卡 | 「已落盘」徽标 + `spillId sp-7f3a` + 「共 30,000 字符」+ 查看完整结果/下载按钮；`read_spill` 卡片标题「读取落盘结果」目标 `sp-7f3a · 第 1–4000 字符` |
| `06-tool-output-pruned-repeat.png` | 深色：已裁剪工具卡 + 重复调用提醒 | 「已裁剪」徽标 + 说明「保留头 4,096 + 尾 1,024 字符（原 12,345 字符）」+ 查看完整结果；`.agent-tool-repeat-badge`「重复调用 ×3」+ `.agent-notice[data-code="repeat_tool_call"]` |
| `07-context-status-warnings.png` | 深色：状态行 85% / 98% 对照 | 两条状态行：`步骤 4/20 · … · 上下文 ~86% · 已裁剪 3 处旧结果`（warn 色）与 `步骤 6/20 · … · 上下文 ~99% · 已裁剪 4 处旧结果`（bad 色）；另附未知窗口示例 `上下文 未知窗口`（无 `~N%`） |
| `08-external-context-usage.png` | 深色：外部引擎运行详情 | `.agent-run-record-context[data-mode="external"]` 标题「Codex 用量（thread 差分）」+ 用量 + 口径说明；不显示内置百分比/裁剪动作 |
| `09-settings-subagents-max.png` | 深色：设置 → 常规 → 子智能体 | 6 个字段：启用/并发 2/单次任务累计上限 4（1–8）/深度 1/步数 12/工具 60；关闭时全部数字输入 disabled |
| `10-light-theme-v25.png` | 浅色：技能列表 + 已落盘/已裁剪工具卡 + 上下文区块 | `body.light-theme` 下来源/模型徽标、工具徽标、上下文 warn 徽标与文字可读，与深色同构 |

- 每张逐张 `read_image` 检查无溢出/截断；`render-mockups.cjs` 断言 1280×800 并打印 `scrollHeight`；`docs/mockups/v2.5/README.md` 写场景清单与复现命令。

### 8.2 待确认（不阻塞文档，实现前与架构/产品对齐）

1. **全局技能开关字段**：PRD §11 推荐「有技能目录即生效，默认开启；按技能可停用」，§5 数据表只列 `settings.agent.skills.disabled`；本文按任务要求增加 `#skills-enabled` 并约定 `settings.agent.skills.enabled`（默认 true）。需架构/后端确认是否新增该字段；若不加，UI 应改为只读展示（由 `disabled` 是否覆盖全部技能派生）或按产品决定移除全局开关。
2. **单根上限 canonical 字段名**：当前 D 阶段实现与回写的 v2.4 规格统一采用 `settings.agent.subagents.maxSubagentsPerRun`（1–8，默认 4）；PRD AC-18 写 `maxPerRoot` 为旧称，建议回写 PRD/架构统一。DOM id/文案固定为 `#agent-subagents-max-subagents`/「单次任务累计子 Agent 上限（1–8）」。
3. **`listSkills` IPC 名称与返回字段**：建议 `list-skills`（`refresh:true` 强制刷新），字段 `skills[].{name,description,source,enabled,modelInvocable,whenToUse?,bodyChars?,resources?}`、`roots`、`invalid`、`error`；若后端命名不同，UI 做适配，DOM 契约不变。旧搭子数据由渲染层 `getAllCompanions()` 提供，不经 IPC。
4. **spill/pruned 字段归属**：`tool-result`/`agent-tool-result` 上直接带 `spillId`/`spillChars`/`pruned`/`repeatCount`，还是只写独立 `spill`/`pruned` run 记录？本文 UI 同时兼容两者（按 `callId` 合并）；需主进程确认事件侧最小字段，避免运行中卡片无徽标。
5. **下载完整结果 IPC**：建议新增 `export-agent-tool-result({runId, callId})`（主进程 `showSaveDialog` + UTF-8 写文件，同 `export-providers-to-file`）；若后端不新增 IPC，则 `#agent-tool-download-btn` 隐藏/禁用，仅保留「查看完整结果」。
6. **`agent-context-budget.percent` 量纲与 `M` 口径**：本文约定 `percent` 为 0–100 数值（兼容 0–1 小数自动 ×100）；`M` 为本次运行累计裁剪处数（UI 按 `callId` 去重累计 `actions.kind==='prune'`，若主进程提供 `prunedTotal` 以其为准）。需架构确认事件字段与是否带 `prunedTotal`。
7. **`context-budget`/`spill`/`pruned`/`skill-loaded` 记录字段与上限**：本文按 PRD §5 的 4 个 `RECORD_TYPES` 设计，具体字段名与截断上限以 `session.js`/架构定稿为准；旧 run 无记录时区块/徽标不渲染。
8. **技能工具卡正文展示**：本文约定结果区原样 `textContent` 显示 `<skill_content>` 文本、不做 Markdown 渲染；若产品要求折叠边界标签或仅显示正文，需确认（安全上两者均可，关键是 `textContent`）。

### 8.3 文案总表（索引）
技能设置/状态与旧搭子：§1.4；`skill`/`read_spill` 与错误码：§2.1–§2.2；工具输出徽标/说明/notice：§3.1–§3.3；状态行/上下文/警告/外部口径：§4.2–§4.4；D 阶段字段与校验：§5.1。

---

## 9. 验收对照（UI 部分）

| AC | 验收点 | 本文落点 |
|---|---|---|
| AC-1/AC-2/AC-3/AC-4 | 技能目录/优先级/非法定义由主进程；UI 显示来源/描述/模型可调用/无效定义；外部/noTools 无 skill 工具与目录（UI 不出现 skill 卡片） | §1.1–§1.4、§2.1、§2.3 |
| AC-5 | 设置页技能列表来源/描述/模型可调用/启用开关/刷新；旧搭子兼容展示；停用后不进目录 | §1.2–§1.4、§5.3 |
| AC-6 | `skill-loaded` 记录与运行记录查看器「已加载技能」；旧 run 无记录可读 | §2.1、§2.3 |
| AC-7/AC-8 | 已落盘工具卡徽标/spillId/查看完整结果/下载；`read_spill` 工具卡；旧记录无徽标 | §3.1–§3.3 |
| AC-9/AC-10/AC-11/AC-12 | 已裁剪徽标/说明；重复提醒 notice/徽标；不改变审批卡与既有字段；运行详情与工具卡提示 | §3.1–§3.3、§0.2 |
| AC-13 | 外部引擎 run 不显示 spill/剪枝/重复提醒（与 v2.4.0 一致） | §0.2、§4.4 |
| AC-14/AC-15 | 状态行「上下文 ~N% · 已裁剪 M 处旧结果」、未知窗口、运行详情「上下文」区块、85%/98% 警告 | §4.1–§4.3 |
| AC-16 | 外部引擎运行详情「Codex 用量（thread 差分）」+ 口径说明，不显示内置百分比 | §4.4 |
| AC-17 | 不改 `fitBudget`/自动压缩；`#context-compress-btn` 与手动压缩保持 | §4.5、§0.2 |
| AC-18 | 设置页单根上限字段（`#agent-subagents-max-subagents`，1–8，默认 4），保存校验/回填 | §5.1、§8.2-2 |
| AC-20 | L-01 收起全部 title 提到子 Agent 卡片；L-02/L-03 规格口径回写 | §5.2、§5.3 |
| AC-21/AC-22/AC-23 | 子 `max_steps` 的 `agent-limit{scope:'subagent'}` 沿用子卡片 9 态（不新增父 notice）；深度 2 子卡片显示「第 2 层」（v2.4 已支持）；旧数据/回滚不渲染新徽标/区块、不报错 | §2.3、§3.3、§4.3、§5.1 |
