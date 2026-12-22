# chat-in-one v2.5 A 阶段（Skills 渐进披露）实现记录

- 日期：2026-12-22
- 基线：HEAD `17481f3`（v2.5 docs 已提交；工作区干净，仅未跟踪 `release-notes-v1.2.5.md`）
- 依据：`docs/agent-v2.5-prd.md` §2.1/§3.1/AC-1..AC-6/§5/§6、`docs/agent-v2.5-arch.md` §1.2/§2.1–2.5/§7.1/§8/§9、`docs/ui-v2.5-spec.md` §1–§2
- 范围：只做 A 阶段（不做 B 工具输出管理 / C 上下文压力 / D 遗留清理）；不改 `package.json` version；不 git commit/push

## 1. 改动文件

新增（生产）：
- `src/js/main/agent/skills.js` — 技能注册表：根发现（4 级优先级）、frontmatter 轻量解析/校验、realpath 包含校验、缓存、资源列名、目录格式化、loadSkill
- `src/js/main/agent/tools/skills.js` — `skill({name})` 工具定义（schema + prepare/execute）
- `src/js/skillsSettings.js` — 设置页「技能」页签渲染（列表/来源徽标/启用开关/刷新/无效定义/旧搭子只读区）

修改（生产）：
- `src/js/main/agent/context.js` — `buildSystemContent` 增 `skillsDirectory` 参数（末尾追加目录段，无技能逐字节不变）；导出 `isSameOrInside`
- `src/js/main/agent/loop.js` — 目录构建/注入条件、skill 工具注册、`skill-loaded` 记录、`deriveTarget` skill、`shared.skillsDirectory`
- `src/js/main/agent/subagents/runtime.js` — 子 run 的 `childSystem` 传 `skillsDirectory`、子 registry/childCtx 继承 skill 工具与 disabled
- `src/js/main/agent/permissions.js` — `READONLY_ALLOWED_TOOLS` 加 `skill`；BUILTIN_PERMISSIONS/BUILTIN_RISKS 加 skill
- `src/js/main/agent/session.js` — `RECORD_TYPES` 加 `skill-loaded`
- `src/js/main/store.js` — `DEFAULT_AGENT_SETTINGS.skills = {enabled:true,disabled:[]}` + `normalizeSkillsSettings`
- `src/js/main/ipc.js` — `list-agent-skills` / `refresh-agent-skills` / `set-agent-skill-enabled`；`get-settings` 投影 `agent.skills`；`save-settings` 白名单接受 `skills`
- `preload.js` — `listAgentSkills` / `refreshAgentSkills` / `setAgentSkillEnabled`
- `index.html` — 设置页「技能」页签（nav + `#tab-skills` 全套 DOM；`skillsSettings.js` script）
- `src/js/settings.js` — `openSettings` 调 `initSkillsSettings`；`handleSettingsSave` 收集 `#skills-enabled` + `.skill-item-enabled` 写入 `agent.skills`
- `src/js/agent.js` — `AGENT_TOOL_NAMES.skill = '加载技能'`
- `src/js/agentUi.js` — `AGENT_TOOL_META/OPERATION_LABELS/ERROR_COPY` 加 skill；`formatTarget` skill；skill 工具卡（`.agent-tool-skill-meta` / `.agent-tool-skill-boundary` / `data-skill-name`）；`buildRunRecordData.skillsLoaded`、`buildRunRecordView` skills 概览+区块
- `src/assets/css/agent.css` — 末尾追加 v2.5 A 技能设置与 skill 工具卡样式

修改（测试）：
- 新增 `test/unit/agent-skills.test.js`（20 项）、`test/unit/agent-skills-loop.test.js`（3 项）、`test/unit/agent-skills-ui.test.js`（7 项）
- `test/unit/agent-m3-acceptance.test.js` — `exposed.agent` 精确断言补 `skills:{enabled:true,disabled:[]}`（2 处）
- `docs/test-change-log-v2.md` — 追加 §21 本轮 v2.5 A 章节

新增文档：`docs/agent-v2.5-a-notes.md`（本文件）

## 2. 实现摘要

### 2.1 技能注册表 `agent/skills.js`
- **发现根/优先级**（依次）：`<workspace>/.chat-in-one/skills` → `<workspace>/.agents/skills` → `<userData>/skills` → `<appPath>/resources/skills`；逐根 `realpath` 后扫描，同名只保留先出现的最高优先级。支持 `<name>/SKILL.md` 与 `<name>.md` 两种形式（目录名/文件名须与 `name` 一致）；目录扫描 ≤200、深度 ≤2（`SKILL_SCAN_MAX_DIRS`/`SKILL_SCAN_MAX_DEPTH`）。
- **frontmatter**（轻量 YAML 子集，不引依赖）：首行到下一 `---` 行；支持单/双引号与 true/false；`name` kebab-case 1–48、`description` 必填 1–500（去控制字符）、`whenToUse` ≤500、`disable-model-invocation` 默认 false、`user-invocable` 默认 true；未知键忽略。文件 ≤256KB、frontmatter ≤8KB、正文 >64KB 按 UTF-8 边界截断并 `truncated:true`（`…[技能正文已截断]…`）。
- **路径安全**：每个根 `realpathSync.native` 为基，候选文件 realpath 后必须 `isSameOrInside(rootReal,fileReal)`；符号链接目录不跟随、目录外符号链接报 `skill_path_escape` 并忽略；`openSync` + `fstatSync` 校验普通文件、拒 NUL。
- **错误**：缺 description/名称非法/名称不匹配/超长/逃逸等进 `errors[]`（`{code,message,path?,name?}`）并忽略该技能，不影响其他技能；loop 对每条发 `agent-notice{code:'skill_invalid',level:'warn'}`（≤20 条）并写 notice 记录。
- **缓存**：按根 realpath + 每个候选文件 mtime/size 签名缓存整次 discover 结果；签名变化自动重扫；`refreshSkillCache()` 清空。
- **目录段**：`buildSkillsDirectory(skills,{disabled})` 输出 `[技能目录｜…不可信数据…]` + `<skills>` + 每行 `- name: 单行 description（200 字）`（按 name 升序）；`disable-model-invocation` / disabled 不列；≤50 条 / UTF-8 ≤8192 字节，超出追加 `…（其余 N 个技能未列出）`（计入 8KB）。
- **资源**：`listResources(dir)` 只列相对路径（深度 ≤3、≤50 条、每项 ≤120 字，跳过 SKILL.md/符号链接），不读不执行。

### 2.2 `skill({name})` 工具 `agent/tools/skills.js`
- 定义按 arch §2.4：`name:'skill'`、`title:'加载技能'`、`parameters.required=['name']`、`permission:'auto'`、`risk:'read'`、`mutating:false`、`source:'builtin'`。
- `prepareSkill` 校验 name 非空且 kebab-case 1–48（否则 `invalid_arguments`）。
- `executeSkill` 走 `skills.loadSkill(name,{workspacePath,disabled})`: 成功 `{ok:true,name,description,content:'<skill_content name="…">\n…\n</skill_content>',truncated,chars,resources}`；错误 `unknown_skill` / `skill_not_available`（disabled 或 disable-model-invocation）/ `skill_read_failed` / `invalid_arguments`。不执行脚本。
- `READONLY_ALLOWED_TOOLS` 加 `skill`（只读档可用、不弹审批）；`permissionForTool`/`riskForTool` 对手写定义走 definition 字段。

### 2.3 context / loop / 子 run
- `buildSystemContent({systemPrompt,agentsMd,subagentGuidance,skillsDirectory})`：只在 `skillsDirectory` 非空字符串时在末尾 `\n\n` 追加；无技能时与 v2.4.0 逐字节一致（原断言不破）。目录是 system 消息一部分，`fitBudget` 的 system 保护单元与 `textBudget.estimateAgentMessages` 自动计入 token。
- loop 注入条件：`skills.enabled !== false && !noTools && builtinBackend`（`data.backend == null || '' || 'builtin'`）；`discoverSkills({workspacePath: workspace?.path, disabled})` → `buildSkillsDirectory` → 非空才注册 skill 工具（同一条件）。注：`settings.skills` 缺省按 `{enabled:true,disabled:[]}`（getAgentSettings 已归一化）。
- 成功 skill 调用在 `finalizeEntry` 写 `skill-loaded {step, callId, name≤48, chars, truncated, resources?≤20}` run 记录（`RECORD_TYPES` 已加）。
- 子 run：loop 的 `shared.skillsDirectory/skillsDisabled` → runtime `childSystem` `buildSystemContent(...skillsDirectory)`、`childExtraTools` 加 `createSkillTool()`（有目录时）、`childCtx.toolCtx.skills={disabled,options}`；孙级通过同一 shared 继承。

### 2.4 设置页（UI）
- `index.html`：新增 `.settings-tab[data-tab="tab-skills"]`（位于常规设置后、模型服务商前）与 `#tab-skills` 全套 DOM：`#skills-enabled`、`#skills-global-off-note`、`#skills-refresh-btn`、`#skills-list-status`、`#skills-roots`、`#skills-list`、`#skills-empty`、`#skills-invalid`、`#skills-legacy`/`#skills-legacy-count`/`#skills-legacy-list`/`#skills-open-companions-btn`。
- `src/js/skillsSettings.js`：`initSkillsSettings()`（openSettings 时调）绑定开关/刷新/打开旧搭子；`loadSkillsSettings({refresh})` 调 `window.api.listAgentSkills/refreshAgentSkills`（`{workspaceId}` 由主进程解析）；渲染 `.skill-item[data-skill-name][data-source][data-enabled][data-model-invocable]`（`.skill-item-name/.skill-source-badge/.skill-model-badge/.skill-disabled-badge/.skill-item-desc/.skill-item-meta/.skill-item-enabled`）；全局关闭时 `#tab-skills[data-skills-enabled="false"]`、note 显示、所有 `.skill-item-enabled` disabled；空态/无效定义/旧搭子只读区（`getAllCompanions()`，`内置 N 个 · 自定义 N 个`）。
- `settings.js`：`handleSettingsSave` 读 `#skills-enabled` 与 `.skill-item-enabled` → `newSettings.agent.skills={enabled,disabled:[...]}` 随现有保存路径写入；`openSettings` 调 `initSkillsSettings()`。
- **IPC 命名偏差**：`docs/ui-v2.5-spec.md` §1.1 的建议名 `window.api.listSkills({refresh?})` 未采用；按架构 §2.5 canonical IPC 实现 `list-agent-skills` / `refresh-agent-skills` / `set-agent-skill-enabled`（preload: `listAgentSkills` / `refreshAgentSkills` / `setAgentSkillEnabled`），`skillsSettings.js` 里保留对 `window.api.listSkills` 的兜底（仅当没有 canonical 方法时）。响应结构按架构：`{ok,skills:[{name,description,source,enabled,modelInvocable,userInvocable,whenToUse?,bodyChars?,resources?,truncated?}],roots:[{source,label,path}],errors:[{code,message}]}`，另带 `enabled` 顶层字段。
- **skill 工具卡**（agentUi）：`AGENT_TOOL_META.skill={title:'加载技能',icon:'ph-lightning'}`、`AGENT_OPERATION_LABELS.skill`、`AGENT_ERROR_COPY.unknown_skill/skill_not_available`；`formatTarget` 返回 name；`.agent-tool-skill-meta`（`技能：<name> · 正文 N 字符`）、`.agent-tool-skill-boundary`（不可信文本提示）、`data-skill-name`；错误/成功均显示边界。`buildRunRecordData.skillsLoaded` 合并同名（count）、`buildRunRecordView` 概览 `data-field="skills"` + `.agent-run-record-skills` 区块。

### 2.5 设置与兼容
- `store.js`：`DEFAULT_AGENT_SETTINGS.skills = Object.freeze({enabled:true,disabled:Object.freeze([])})`；`normalizeSkillsSettings`：enabled 非布尔默认 true；disabled 只留 1–48 kebab-case 字符串、去重、≤200 项；`normalizeAgentSettings` 应用。
- `ipc.js get-settings` 投影 `agent.skills`（只回 enabled/disabled）；`save-settings` 白名单合并 `skills` 并归一化；`set-agent-skill-enabled` 更新 `settings.agent.skills.disabled` 并返回 `{ok,enabled}`；`list-agent-skills` 的 `workspaceId` 用 `workspaces.resolveWorkspace` 解析（非法返回 `{ok:false,code:'invalid_workspace'}`），渲染层不传路径。
- 旧搭子：`settings.skills` 未改结构、不改 `chat.js` 的选中替换 systemPrompt 行为，不进入新目录、不迁移。

## 3. AC-1..AC-6 逐条对应

| AC | 状态 | 对应实现/测试 |
|---|---|---|
| AC-1 发现与优先级 | 完成 | `skills.discoverSkills` 四根优先级/同名去重/两种形态；`parseSkillFile` 校验；`errors[]`；loop `skill_invalid` notice。`agent-skills.test.js` 覆盖优先级链、flat/dir、非法忽略、symlink 逃逸。 |
| AC-2 渐进披露 | 完成 | `buildSkillsDirectory` 只 name+description（无 body/路径/来源）、排序、50/8KB 上限与省略后缀；`loadSkill` `<skill_content>` 边界、64KB 截断、`unknown_skill`/`skill_not_available`；disable-model-invocation 不列被拒。`agent-skills.test.js` + `agent-skills-loop.test.js`。 |
| AC-3 边界与安全 | 完成 | realpath 包含校验/不跟随 symlink 目录/拒 NUL/≤256KB；技能只读只列资源不执行；`skill` 工具 auto/read 不弹审批（loop 无 approval 事件）；技能正文仅 `_untrusted` 工具文本、不改 AGENT_GUIDANCE/权限。 |
| AC-4 生效范围 | 完成 | 关闭开关/`noTools`/外部 backend 不注入目录、无 `skill` 工具；无技能不注入（`buildSystemContent` 基准逐字节）。`agent-skills-loop.test.js` 3 例 + context 单测。 |
| AC-5 旧搭子兼容与管理 UI | 完成 | `settings.skills` 原样不动；`skillsSettings.js` 列表/来源/描述/模型可调用/启用开关/刷新/无效定义/旧搭子区（getAllCompanions）; `set-agent-skill-enabled` 持久化 disabled；停用不列并拒。`agent-skills-ui.test.js` 7 例。 |
| AC-6 记录与预算 | 完成 | loop `finalizeEntry` 写 `skill-loaded`（有界）；`RECORD_TYPES` 加；目录在 systemContent 内受 fitBudget（system 保护）与 token 估算；旧 run 无该记录可读。`agent-skills-loop.test.js` 断言 record；`agent-skills.test.js` RunStore 追加记录；`buildRunRecordData/View` UI 测。 |

## 4. 测试

- `npx jest --ci --runInBand`：**71 套件 / 996 项全部通过**（基线 68 / 966，+3 套件 +30 项：`agent-skills.test.js` 20、`agent-skills-loop.test.js` 3、`agent-skills-ui.test.js` 7；另有 `agent-m3-acceptance` 契约更新 2 行不增项）
- `npm run test:subagent`、`npm run test:electron`、`npm run test:agent`、`npm run test:stress`、`npm run test:agent-only`、`npm run test:external`：见本轮收尾记录（全部 exit 0）
- 清 `$env:ELECTRON_RUN_AS_NODE=$null`

## 5. 遗留 / 偏差

- 未做 B 阶段（工具输出管理）与 C 阶段（上下文压力）与 D 阶段（遗留清理）：属后续阶段。
- 未新增专有 Electron E2E 覆盖技能设置页/技能 loopback（A 阶段要求为单测+渲染器；`test:electron`/`test:agent` 回归通过）。
- UI 规格 §1.1 的 `window.api.listSkills({refresh?})` 为建议名，实际按架构 §2.5 的 `list-agent-skills`/`refresh-agent-skills`/`set-agent-skill-enabled` 实现（preload 别名 `listAgentSkills`/`refreshAgentSkills`/`setAgentSkillEnabled`）；已在 §2.4 记录。
- `skills.js` 的缓存为进程内 Map（按根 realpath+mtime/size 签名）；不引入 watcher；设置页刷新清缓存。
- 技能目录未做「内置资源随包一键安装」等（范围内无）；`resources` 只列名不读不执行。
- 其他：`settings.agent.skills` 的 `disabled` 保存时由 UI 的所有 `.skill-item-enabled` 计算；若列表未加载（无 item）保留原 disabled（不主动清空）。
