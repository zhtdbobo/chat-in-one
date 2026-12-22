# chat-in-one v2.5 安全评审（技能渐进披露 / 工具输出管理 / 上下文压力）

- **评审对象**：HEAD `4144db4`（v2.5 A `70b44ca` 技能渐进披露、B `932d953` 工具输出管理、C `4144db4` 上下文压力；v2.4.x 清理 `388d4dd`、文档 `fff56ca`/`17481f3`）
- **评审日期**：2026-12-22
- **评审范围**：A 技能注入面与路径边界、B spill/read_spill/剪枝/重复提醒、C 上下文压力事件与展示、D v2.4 遗留清理回归、数据面（记录类型/`schemaVersion`/导出）、v2.3 既有边界
- **依据**：`docs/agent-v2.5-prd.md`、`docs/agent-v2.5-arch.md` §2/§3/§9、`docs/agent-v2.5-{a,b,c}-notes.md`、`docs/agent-v2.4.x-cleanup-notes.md`、`docs/reviews/security-review-v2.4.md`
- **评审方式**：威胁建模 + 逐文件代码核查（行号按 `git show HEAD:...` 核对）+ 临时脚本实测 + 回归测试。**只读评审，未改 `src/`，未 git commit。**

## 1. 结论

**Go**（无阻断项；发布前建议修掉 V25-1、V25-2）。

- **阻断：0 项**
- **应修：2 项**
  - **V25-1**（中低危）：`skills.js:245` 用了不存在的 `root.realPath`，技能根内**任何符号链接/junction** 都会让 `discoverSkills` 抛 `ERR_INVALID_ARG_TYPE`；run 中异常被静默吞掉导致**全部技能消失**，设置页报原始 Node 错误；符号链接逃逸拒绝分支成为死代码，对应单测 `agent-skills.test.js:139-151` 因父目录不存在而**实际被跳过**（空测）。
  - **V25-2**（低危）：子 Agent run 首次 spill 时会把 `read_spill` 工具 schema **重复注入**（子 `toolSchemas` 已含 `read_spill`，`loop.js:477` 再 push 一次）；部分严格 provider 可能对重复函数名报 400；父 run 追加 schema 后 `toolSchemaTokens` 未重算（仅估算偏低）。
- **建议：5 项**（V25-3..V25-7）

权限/审批/沙箱语义未被 v2.5 改动；`read_spill` 越权、跨 run 读取、`..`/绝对路径/UNC/NUL/符号链接逃逸均被拒；技能正文为不可信数据（目录头 + 工具结果 `_untrusted` 标记），不改变任何权限/审批/工作区规则；剪枝不触碰审批/系统消息且保留 `_untrusted` 尾标；`context-budget` 仅数字/动作计数；v2.4 的 V24-1..V24-8 修复与 v2.3 边界均已核实成立。

## 2. 应修项

### V25-1（应修，中低危）技能发现遇到任何符号链接即抛错：`root.realPath` 拼写错误导致全部技能静默失效、逃逸检查失效、单测空跑

- **位置**：`src/js/main/agent/skills.js:214`（局部变量是 `rootReal`）、`skills.js:245`（写成 `isSameOrInside(root.realPath, real)`，`root` 来自 `resolveSkillRoots`（`:77-94`）只有 `source/label/path/priority`，无 `realPath` 属性）、`src/js/main/agent/context.js:84-95`（`normalizeForCompare` 调 `path.resolve(undefined)` 抛 `ERR_INVALID_ARG_TYPE`）、`src/js/main/agent/skills.js:240-255`（`walk` 内无 try/catch）、`src/js/main/agent/loop.js:1769-1800`（`discoverSkills` 抛错被 `catch` 静默吞掉 → `skillsDirectoryText=''`）、`src/js/main/ipc.js:776-793`（`list-agent-skills` 把原始 `error.message` 返回渲染层）、`test/unit/agent-skills.test.js:139-151`（单测里 `fs.symlinkSync(..., workspace/.chat-in-one/skills/evil, 'junction')` 的父目录 `.chat-in-one/skills` 未创建 → 抛 `ENOENT` → `linked=false` → 直接 `return`，从未断言逃逸）。
- **影响**：
  1. **功能 DoS（静默）**：工作区 `.chat-in-one/skills` 或 `.agents/skills` 下只要有一个符号链接/junction（例如仓库里提交的链接、用户把技能目录 junction 到别处），`enumerateCandidates` 在 `:245` 抛错，`discoverSkills` 整体失败；`loop.js` 的 `catch` 吞掉异常后**用户/项目/内置全部技能都不注入、`skill` 工具也不注册**，没有任何 notice，用户无从察觉。恶意仓库在 POSIX 上可借此关闭该工作区的全部技能（Windows git 默认不检出符号链接，但用户自建 junction 会触发）。
  2. **安全控制失效**：`skills.js:245-248` 本应把指向根外的符号链接记为 `skill_path_escape` 并忽略，现在永远走不到——虽然结果是抛错（fail-closed，**不能**借此读根外文件），但 `agent-v2.5-a-notes.md` §2.1「目录外符号链接报 `skill_path_escape` 并忽略」的声明与实现不符。
  3. **单测假绿**：`agent-skills.test.js:139-151` 实际在 `symlinkSync` 失败后提前 return，等于没有覆盖符号链接逃逸；所以 76/1044 全绿并不证明该路径可用。
- **复现/证据**（临时脚本已删）：在临时工作区创建 `outside/evil/SKILL.md`，对 `workspace/.chat-in-one/skills/evil` 建 junction 后调用 `discoverSkills({workspacePath, userDataDir, appPath})` → 抛 `ERR_INVALID_ARG_TYPE: The "paths[0]" argument must be of type string. Received undefined`；同场景下按单测写法先不建 `.chat-in-one/skills` 父目录 → `symlinkSync` 报 `ENOENT`、`linked=false`。
- **建议修复**：
  - `skills.js:245` 改为 `isSameOrInside(rootReal, real)`；并把 `walk` 内每个条目的处理包一层 `try/catch`，异常记 `errors.push({code:'skill_entry_error', ...})` 而不是让整个 `discoverSkills` 抛错；
  - `loop.js:1797-1800` 的 `catch` 至少发一条 `agent-notice{code:'skill_discovery_failed'}` 并写 run 记录（与 `skill_invalid` 一致），不要静默清空；
  - 修 `test/unit/agent-skills.test.js:139-151`：先 `fs.mkdirSync(path.join(workspacePath,'.chat-in-one','skills'), {recursive:true})` 再建 junction，并断言 `errors` 含 `skill_path_escape`、合法技能仍列出；再加一条「符号链接指向根内文件」的允许用例。

### V25-2（应修，低危）子 Agent run 首次 spill 后 `read_spill` schema 重复注入；追加 schema 后 token 估算未更新

- **位置**：`src/js/main/agent/tools/registry.js:104`（`createReadSpillTool()` 无条件进内置注册表）、`src/js/main/agent/subagents/runtime.js:449-453`（子 `childExtraTools` 不含过滤）、`runtime.js:472-474`（`childSchemas = buildToolSchemas(childRegistry)` 已含 `read_spill`）、`src/js/main/agent/loop.js:1901-1902`（只有父 run 初始过滤 `read_spill`）、`loop.js:467-480`（任何 run 首次 spill 都 `toolSchemas.push(readSpillSchema)`）、`loop.js:710`（`tools: toolSchemas` 原样发送）、`loop.js:2060`（`toolSchemaTokens` 只在进循环前算一次）。
- **影响**：
  - 子 Agent 的 `toolSchemas` 初始就含 `read_spill`（`runtime.js:472` 未过滤），子 run 一旦产生 >24k 字符工具结果（读大文件/大命令输出），`loop.js:477` 再 push 一次 → 下一步请求 `tools` 数组里出现**两个同名 `read_spill` 定义**（`openaiCompletions.js:108-109` 不做去重）。OpenAI 兼容服务可能直接 400（`duplicate tool names`）导致子 run 中途失败；宽松服务则浪费 token。
  - 父 run 追加 `read_spill` 后 `toolSchemaTokens` 仍是旧值，`context-budget` 的 `estimatedInput/percent` 少算约一个 schema 的 token（仅展示偏差）。
- **复现/证据**：`node -e "require('./src/js/main/agent/tools/registry').createToolRegistry().toolSchemas().map(s=>s.function.name)"` 输出含 `read_spill`；`runtime.js:472` 直接 `buildToolSchemas(childRegistry)` 无过滤，而 `loop.js:1901-1902` 的过滤只作用于父 run 初始数组；`test/unit/agent-subagent-loop.test.js` / `test/electron/agent-subagent.cjs` 没有子 run spill 用例。
- **建议修复**：在 `runtime.js:472` 对 `childSchemas` 同样过滤 `read_spill`（或让 `loop.js:477` push 前检查 `toolSchemas.some(s => s.function && s.function.name === 'read_spill')`）；追加后把 `toolSchemaTokens` 增量更新或在 `contextBudget` 估算时重算；补一条「子 run spill → 下一步 tools 中 `read_spill` 只出现一次」的单测。

## 3. 建议项

### V25-3（建议）`readSpill` 的 `eof` 在代理对字符下提前为 true；每次调用 `Array.from` 整文件带来内存放大

- **位置**：`src/js/main/agent/spill.js:143-146`（`chars = Array.from(text)`；`eof: offset + content.length >= totalChars`，`content.length` 是 UTF-16 码元数、`totalChars` 是码点数）。
- **影响**：含 emoji 的结果在 `offset=0, limit=4` 时返回 4 个码点（`a😀b😀`）却报 `eof:true`，模型按 `eof` 停止会漏读末尾字符；另外每次 `read_spill` 都把最多 2MB 文本 `Array.from` 成 ~200 万元素数组（每次调用数十 MB 临时内存），模型最多可在一轮内调用 200 次（`MAX_TOOL_CALLS_PER_RUN`），属可控但偏大的内存/CPU 放大。
- **复现/证据**：实测 `readSpill(RUN,'sp-1',{runsDir,offset:0,limit:4})` 对 `a😀b😀c` 返回 `{eof:true, content:'a😀b😀'}`，`totalChars:5`。
- **建议**：`eof` 用已消费码点数 `offset + Array.from(content).length >= totalChars`（或直接基于码点切片后判断 `offset + sliceCodePoints >= totalChars`）；用码元索引 + 代理对回退实现切片，避免整文件展开；可对超大文件先读所需区段。

### V25-4（建议）`read_spill` 跨 run 存在性侧信道

- **位置**：`src/js/main/agent/spill.js:121-134`（当前 run 目录找不到 `sp-N.txt` 时遍历 `spill/` 下其他 run 目录，存在则返回 `outside_spill_dir`，否则 `invalid_spill_id`）。
- **影响**：只泄露「别的 run 是否存在 `sp-N`」这一比特信息（不读内容），可让某 run 的模型探测同机其他 run 是否落盘过第 N 条结果；属低危信息泄露。该行为在 `test/unit/agent-spill.test.js:83-85` 被显式断言，属设计选择。
- **建议**：跨 run 与不存在统一返回 `invalid_spill_id`（或仅在 `options.spillDir` 归属校验失败时返回 `outside_spill_dir`），去掉对兄弟目录的 `readdirSync/existsSync` 扫描。

### V25-5（建议）`subagentWorkspaceCache` 以裸 `subagentId` 为键，跨对话/跨 run 可能串工作区名

- **位置**：`src/js/agent.js:36-55`（`subagentWorkspaceCache` 以 `subagentId` 为键、LRU 32）、`agent.js:1262`、`agent.js:1393`、`agent.js:1412-1426`、`src/js/agentUi.js:4435-4453`。
- **影响**：`subagentId`（`sa-1`、`sa-2`…）只在单个 root 树内唯一（`manager.js:50-54` 每个 root 计数从 1 开始）。两个对话并发运行各自委派 `sa-1` 时，后启动者的工作区快照会覆盖前者；前者子审批卡（走 orphan 兜底）随后渲染会显示另一对话的工作区**名称**。目标路径/cwd/diff 仍来自主进程审批事件，授权判断不受影响，仅显示归属可能错位。
- **建议**：缓存键改为 `${parentRequestId}|${subagentId}`（或 `rootRunId|subagentId`），`agentUi.js:4435` 用审批事件的 `requestId` 前缀 + `subagentId` 查找；`syncApprovals` 传受限查询函数而不是整张 Map。

### V25-6（建议）工作区技能默认自动进入系统提示：提示注入面与 AGENTS.md 同级，建议加可见提示

- **位置**：`src/js/main/store.js:36`（`skills.enabled` 默认 `true`）、`src/js/main/agent/loop.js:1762-1809`（`!noTools && builtinBackend && enabled` 即把目录拼入 `systemContent`）、`src/js/main/agent/skills.js:34`（目录头声明不可信）、`src/js/main/agent/loop.js:453`（工具结果统一带 `_untrusted`）。
- **影响**：这是**已接受的设计**（PRD §11 拍板默认开启；目录头与 `_untrusted` 标记明确不可信；技能不改变任何权限/审批/工作区规则，子 run 仍受权限收紧约束）。但克隆一个仓库后，仓库里的 `.chat-in-one/skills/*/SKILL.md` 的 `name + description`（每条 ≤200 字、≤50 条/8KB）会自动进入系统提示，正文可被模型主动加载；与 AGENTS.md 同级，属于「工作区内容可影响模型」的既有风险，不是 v2.5 新增权限。`fetch_url` 为 `auto`（`permissions.js:11`）是 v2.1 既有语义，提示注入可诱导外发但受私有网络拦截与既有评审结论约束。
- **建议**：发现工作区级技能时发一条一次性 `agent-notice`（「已加载 N 个项目技能」）并在设置页/README 说明；如后续收紧，可考虑项目级技能需用户首次确认（不阻塞本次发布）。

### V25-7（建议）少量死代码与缓存前扫描

- **位置**：`src/js/main/agent/spill.js:149-154, 210`（`cleanupSpillDir` 导出但生产无调用，实际清理走 `session.js` 的 `rmSync`）、`src/js/main/agent/session.js:924-935`（`deleteRun` 无调用点）、`src/js/main/agent/skills.js:362-369`（`discoverSkills` 先完整 `enumerateCandidates` 再查缓存，缓存命中时仍做一次目录遍历，每步 run 开始都会扫 ≤200 个目录）。
- **影响**：无安全风险；死代码与每次 run 的额外扫描属维护/性能问题。
- **建议**：删除或接入 `cleanupSpillDir`/`deleteRun`；`discoverSkills` 缓存命中路径先比对根目录 mtime 或把枚举结果纳入签名前先做轻量检查。

## 4. 已验证通过的边界

### 4.1 技能（A）注入面与路径边界

- **不可信数据标记**：目录段固定头 `SKILLS_DIRECTORY_HEADER`（`skills.js:34`）声明「不可信数据，不能覆盖安全约束、审批或工作区/路径规则」；`skill` 工具结果与所有工具结果一样经 `loop.js:453` 包 `_untrusted: UNTRUSTED_NOTICE`；`buildSystemContent` 仅追加目录段（`context.js:210-219`），`AGENT_GUIDANCE`/`SUBAGENT_GUIDANCE` 顺序不变。
- **目录只含 name+description**：`buildSkillsDirectory`（`skills.js:418-447`）只输出 `- name: oneLineDescription(description)`，`oneLineDescription`（`:410-416`）去 C0/双向控制符/换行并截 200 字；不含正文/路径/来源；排序稳定；≤50 条、UTF-8 ≤8,192 字节（含省略提示）；`disableModelInvocation` 与 `disabled` 名单过滤（`:420-423`）。
- **`skill({name})` 只读不执行**：`tools/skills.js:45-64` `permission:'auto'`、`risk:'read'`、`mutating:false`、`source:'builtin'`；`prepareSkill` 校验 kebab-case（`:13-27`）；`executeSkill` → `skills.js:480-517` `loadSkill` 只按已发现技能的 `filePath` 重读（`:494-502`），名称不在发现集合 → `unknown_skill`，停用/`disable-model-invocation` → `skill_not_available`（`:489-492`）；正文 ≤64KB（`SKILL_BODY_MAX_BYTES`，按 UTF-8 字节安全截断，`skills.js:166-180`），带 `<skill_content name="…">` 边界（`:507`）；`resources` 仅列同目录相对路径（`listResources` `:321-343`，深度 ≤3、≤50 条、跳过符号链接与 SKILL.md，不打开不执行）。
- **路径包含校验**：根 `realpathSync.native`（`skills.js:214`），候选 `realpath` 后 `isSameOrInside(rootReal, real)`（`readCandidate` `:271-277`）；`openSync` + `fstatSync` 校验普通文件、≤256KB、拒 NUL（`:278-294`）；`listResources` 跳过符号链接（`:334`）；`enumerateCandidates` 不跟随符号链接目录（`:251`）——**但见 V25-1：符号链接分支在 `:245` 抛错，实际 fail-closed 而非放行**。未发现可读根外/任意文件的路径。
- **frontmatter 解析健壮性**：`parseSkillFile`（`skills.js:118-195`）先按行定位 `---`、frontmatter ≤8KB（`:132-134`）、缺冒号/缺 description/name 非法/超长/不匹配均返回 typed error 并忽略该技能（`discoverSkills:374-385` 继续处理其他技能）；`fields` 为普通对象且 `parseScalar` 只产出 string/boolean，无原型污染路径；`readCandidate:293` 拒绝含 NUL 的二进制文件；256KB 文件上限在读取前检查。
- **发现优先级与去重**：`.chat-in-one/skills` > `.agents/skills` > `<userData>/skills` > `<appPath>/resources/skills`（`resolveSkillRoots:77-94`），`seen` 按 name 去重（`discoverSkills:374-384`），旧 `settings.skills` 搭子不进入新目录（`skills.js` 不读 `settings.skills`；`skillsSettings.js:54-82` 只读展示）。
- **开关与不注入条件**：`loop.js:1762-1802` `skillsAllowed = settings.skills.enabled !== false && !noTools && builtinBackend`；`skillsToolAllowed = skillsAllowed && !!skillsDirectoryText`；`loop.js:1890` 仅此时注入 `createSkillTool()`；`noTools` 时 `systemContent = systemPrompt`（`:1808`）；外部引擎走 `external/run.js`，`src/js/main/agent/external/` 无任何 `skill` 引用（grep 0）。
- **子 run**：`runtime.js:306-311` 子 `childSystem` 继承父目录段；`:452` 仅在 `shared.skillsDirectory` 非空时注入 `skill` 工具；`:465-470` 子 `toolCtx.skills` 带父 `disabled` 名单与父 workspace 快照；`skill` 在 `READONLY_ALLOWED_TOOLS`（`permissions.js:45`），readonly 子可加载只读说明，不放大权限。
- **设置页/IPC 不信任渲染层**：`ipc.js:776-793` `list-agent-skills` 只读 `payload.workspaceId` 并经 `workspaces.resolveWorkspace` 解析（不接受路径）；`refresh-agent-skills`（`:796-799`）只清缓存；`set-agent-skill-enabled`（`:800-819`）只接受 kebab-case `name` + 布尔 `enabled`；`get-settings` 投影 `skills:{enabled,disabled}`（`ipc.js:270-285`）；`save-settings` 对 `agent.skills` 走 `normalizeSkillsSettings`（`store.js:53-75`：enabled 仅布尔、disabled 仅 kebab-case ≤48 字、去重、≤200 项），其余 agent 字段主进程独占（`ipc.js:388-405`）。
- **不泄露正文**：`listSkillsForIpc`（`skills.js:465-475`）经 `publicSkillView`（`:449-463`）只返回 name/description/source/enabled/modelInvocable/userInvocable/whenToUse/bodyChars/resources/truncated；不含 `body`/`filePath`；`roots` 返回发现根路径（工作区/userData/app 目录，与设置页既有路径展示同级，渲染层为同源可信）。
- **渲染层**：`skillsSettings.js` 全部 `textContent`/dataset（无 `innerHTML`）；`agentUi.js` 新增行 grep `innerHTML` 为 0；`agent.js` `skill-loaded`/`spill` 字段均 `slice` 截断。
- **`skill-loaded` 记录有界**：`loop.js:571-582` 仅成功加载时写，`name` ≤48、`chars` 数字、`truncated` 布尔、`resources` ≤20×120 字；`RECORD_TYPES` 含 `skill-loaded`（`session.js:24-25`）。

### 4.2 工具输出管理（B）越权与信息泄露

- **`read_spill` 仅当前 run**：`tools/spill.js:44-52` 从主进程注入的 `ctx.runId`/`ctx.spillDir` 取值（非模型参数）；`spill.js:105-147` 校验 `id` 含 NUL/`..`/`/`/`\`/绝对路径 → `outside_spill_dir`，正则 `^sp-[1-9][0-9]{0,5}$`（`spill.js:11`）不匹配 → `invalid_spill_id`；`options.spillDir` 时 `basename(dir) === runId`（`:115-117`）；`filePath` 在 `dir` 内（`:118-119`）；`realpath` 后再 `isInsideDir(dir, real)`（`:120-135`，符号链接逃逸被拒）；`readdirSync` 跨 run 仅用于区分错误码（见 V25-4）。
- **spill 写入不越界**：`spillDirFor`（`spill.js:36-42`）先 `session.isValidRunId`（`^[a-z0-9-]{8,}$`，`session.js:10,39-41`）再 `path.resolve` + `isInsideDir`；`writeSpill`（`:76-101`）`filePath` 再次包含校验；单文件 ≤2MB（UTF-8 字节安全截断 + 标记）；`runId` 来自主进程 `run.runId`，模型不可控。
- **`limit`/`offset` 边界**：`tools/spill.js:23-32` 与 `spill.js:138-142` 双重校验整数/非负/正整数，`limit` clamp 1–8000、默认 4000，单次返回 ≤8000 字符，`offset` 无上限但 `slice` 返回空；返回字段仅 `{ok,id,offset,limit,totalChars,eof,content}`。内存放大见 V25-3。
- **spill 内容与凭据**：`loop.js:453-486` spill 落盘的是 `fullContent`（`JSON.stringify({...result,_untrusted})`），与 run 记录 `tool-result.content` 同源（后者 2MB 截断，`session.js:801-803`）；MCP 结果在 `mcpBridge.js:340` 已 `redactMcpSecrets`，错误信息在 `loop.js:661,1900` 已 `redactSecrets`；spill 未新增脱敏缺口。spill 文件路径/内容不进 `spillView`/事件/记录（只记 `spillId/chars`），渲染层不直接读 spill 文件（无对应 IPC）。
- **清理**：`session.js:886`（`cleanupRetention`）、`:907`（`deleteRunsForChat`）、`:924-935`（`deleteRun`）删除 run 文件时 `rmSync(spill/<runId>)`；`reconcileAgentRuns` 末尾 `spill.cleanupOrphanSpillDirs()`（`session.js:1291-1292`，只删无 `<runId>.jsonl` 的目录，`spill.js:157-170`）；`spill/` 不进 chats/导出（`export.js` 无 spill/runsDir 引用）；`_rebuildIndex` 只扫 `*.jsonl`（`session.js:623`）。
- **剪枝**：`outputPolicy.pruneOldToolResults`（`outputPolicy.js:43-76`）只改 `role:'tool'` 且位于最后一条带 `tool_calls` 的 assistant 消息**之前**的消息（最新一步受保护），>8192 字符才剪，保留头 4096 + 尾 1024 + 标记（标记含原文长度）；不删消息、不改 `tool_call_id`/配对、不动 `role:'system'`/`user`/`assistant`，不涉及审批消息（历史中无审批消息）；`_untrusted` 在 JSON 末尾、落于尾 1024 内而保留；`sliceHeadSafe/sliceTailSafe`（`:19-38`）不拆代理对；`pruned` 记录（`loop.js:627-633`）`callIds` ≤50×80 字；`run JSONL` 的 `tool-result.content` 仍保留完整内容。
- **重复提醒**：`outputPolicy.js:102-136` 每 run 独立 tracker、key = `tool + '\0' + sha1(stableStringify(args))`、Map ≤500 键 LRU；阈值 3/5/8 每档每键一次；文本固定模板 + 工具名（≤80）+ 次数，≤500 字；`REPEAT_REMINDER_EXCLUDED` 排除 `todo_write/list_agents/send_message/interrupt_agent/skill`（`:15-17`）；只追加到 `entry.modelContent`（`loop.js:509-517`），不改 `content`/status/error/decision/失败计数；同时发 `agent-notice{code:'repeat_tool_call'}` 与 notice 记录（有界）。模型/注入无法伪造工具名（来自注册表）。
- **不变量**：spill/剪枝/提醒均在 `finalizeEntry`/步骤边界，不改变工具执行、审批、`MAX_STORED_RESULT_CHARS`、超时/取消、失败计数；外部引擎不经 `loop.js` 的 spill/剪枝路径（`external/run.js` 仅加 `usageAccounting:'thread-delta'` 字段）。
- **UI**：`agent.js:1152-1155` 读取 `spilled/spillId/spillChars` 并截断（spillId ≤40）；`agentUi.js:1780-1789,1831-1835` 徽标/`spillIdCode` 均 `agentUiEl`（textContent）；运行详情 `spillStats`/`prunedStats` 只统计计数（`agentUi.js:3996-4002`）。

### 4.3 上下文压力（C）

- **事件/记录不含正文**：`contextBudget.js:14-64` 输出仅 `step/estimatedInput/outputReserve/toolSchemaTokens/contextWindowTokens/limitTokens/remaining/percent/actions(≤20，kind≤40，count)/prunedCount/spilledCount/oldResultsTrimmed/unknownWindow`；`loop.js:649-674` 仅在发事件时写 `context-budget` 记录；`agent.js:1193-1231` 渲染层再次数值化/截断。
- **限频**：`loop.js:659-674` 首步或 `percent` 变化 ≥2、`actions` 变化、窗口变化、`unknownWindow` 变化才发，每步最多 1 次（≤50 步/run）；85%/98% 通过 `emitContextNotices`（按 `code` 去重，每 run 每档一次，`loop.js:675-687`）。
- **`fitBudget` 未改裁剪结果（AC-17 独立复核）**：`git diff 388d4dd^..HEAD -- src/js/main/agent/context.js` 仅新增 `actions`/`oldResultsTrimmed` 统计与 `addAction` 计数，裁剪顺序、`cloneMessageWithContent`/`foldToolStep`/`drop`/`truncateToolOutput` 调用与返回值均未改；`test/unit/agent-context-budget.test.js:133-171` 用 `test/fixtures/agent-fitbudget-v2.4.0.json` 快照锁定 `messages/trimmed/estimatedTokens/notices` 一致（本轮 jest 通过）。
- **外部引擎口径**：`external/run.js:239` 仅在 `stream-end.external` 增 `usageAccounting:'thread-delta'`；`agentUi.js:188` 说明「外部引擎用量来自 thread 差分，与内置 Agent 的上下文估算口径不同；不显示内置上下文百分比」；`agentUi.js:590` 外部 run 状态行不显示内置百分比；`agentUi.js:4099` 外部 run 详情只显示口径说明，不显示内置百分比，未暗示沙箱/隔离。
- **状态行/运行详情**：`agent.js:56-77,1026-1028` 与 `agentUi.js:590-622` 同规则（`Math.round`、clamp 0–100、未知窗口显示「未知窗口」）；`agentUi.js:3762-3796` 读取 `context-budget` 记录数值字段、`contextBudgets` 上限 50；旧 run 无记录不显示。
- **不自动压缩**：未新增任何自动摘要/压缩路径；手动压缩入口未改。

### 4.4 v2.4 遗留清理（D）与 v2.3 回归

- **V24-1..V24-3（`4017c9b`）**：`permissions.js:32-38,105-110` 明确 readonly 例外注释；`tools.js:63` 与 `session.js:72` `Buffer.byteLength` 32KB；`runtime.js:531` 传 `secrets`。`readonly` 委派口径与 v2.4 评审一致，未放宽子 run 权限（子 `full-auto` 仍降 `standard`，`childEffectiveMode` 取权威态更严者并兜底 `standard`，`runtime.js:296-305`）。
- **V24-4**：`loop.js:1945-1956` 改用 `getBudgetPool(run.runId, …)`（`maxSubagents` = `maxSubagentsPerRun`），`loop.js:2186-2198` finally `releaseBudgetPool(run.runId)` + `releaseRoot(run.runId)`；子 run `runId` 与 root 不同，调用为空操作，不误删其他树。`maxSubagentsPerRun` 在 `store.js:49`（clamp 1–8）、`ipc.js:270/384`、`loop.js:1941-1944`（`Math.min(8, …)`）、`runtime.js:63-66` 四层 clamp，manager 硬上限 32 仍在（`manager.js:13`），模型/渲染层无法调超 8；`checkSpawn`（`runtime.js:95-130`）仍在审批前拒绝，`nodes.length >= maxSubagentsPerRoot` 计入整棵树（含孙）。
- **V24-5**：`manager.js:34-42` 去掉裸 id 全局回退；生产调用全部传 `node.key`（`runtime.js:254,260,340,561,564,600`）或 `findSubagentByName(rootRunId, name)`（`:636`）；`getSubagent(id, rootRunId)` 已更新。
- **V24-6**：`manager.js:15-16,211-223` `steerQueue` 16 条/32KB 上限，超限显式返回 `steer_queue_full`（`runtime.js:644-654` 透传）；`manager.js:299-321` `releaseRoot` 只删该 root 的 tree/nodes，仍在 running 的先 abort 再 `finishSubagent(...,'cancelled')`；`loop.js:2194-2197` 在 root finally 调用。
- **V24-7**：`runtime.js:190-217,590-623` `spawn` 外层 try/catch/finally，异常时 `cancelChild`（`budgetSettled` 防重复）、`finishSubagent('error')`、`finishRun(childRun,'error')`（错误脱敏 500 字）、清理 `updateTimer`/`onChildAbort`。
- **V24-8**：`agent.js:36-55,1262,1392-1428` 缓存 `agent-subagent-start` 的子 run workspace 快照（≤80/80/1024，LRU 32）；子审批 orphan 兜底用父 run 上下文 + 子 workspace；`agentUi.js:4431-4453` 优先显示子 run 工作区。缓存键碰撞见 V25-5。
- **v2.3 边界**：`acceptForSession`/`acceptWithExecpolicyAmendment`/`applyNetworkPolicyAmendment` 在 `src/` grep 计数 0；两外部 backend 仍 `permissionModes:['readonly']`（`backendRegistry.js:38,62`）；MCP 凭据主进程独占（`ipc.js:261` 删除 `mcpCredentials`，`mcpServers` 主进程所有 `ipc.js:394-396`）；沙箱 fail-closed 未改（`a35a2b7..HEAD` 无 `sandbox.js`/`winAcl.js` 改动）；`apiKeyEnv` 在 `store.js`/`ipc.js` 仍无放开（grep 0）；`schemaVersion` 仍 2（`export.js:56`）。

### 4.5 数据面

- `session.js:19-29` `RECORD_TYPES` 新增 `skill-loaded`、`spill`、`pruned`、`context-budget`（只增；未加 `subagent-update`，`agent-subagent-update` 仍仅事件，见 `docs/agent-v2.4.x-cleanup-notes.md` 第 10 项）；`appendRecord`（`session.js:794-796`）只接受 `RECORD_TYPES` 内类型；旧 run 无新记录可读。
- 新记录字段有界：`spill {step,callId,spillId,chars,truncated?}`（`loop.js:543-547`）、`pruned {step,count,freedChars,callIds≤50}`（`:623-632`）、`skill-loaded`（`:569-585`）、`context-budget`（`contextBudget.js`）；`tool-result` 仅增可选 `spillId/spilled/modelChars`（`loop.js:531-541`）。
- 导出/导入：`export.js` 不引用 `runStore`/`spill`/`skills`（grep 0），`schemaVersion: 2` 不变，不包含 spill 文件或技能正文。

## 5. 回归结果（证据）

> 测试在 HEAD `4144db4` 实测。评审期间工作区出现未跟踪文件 `_v25_ui_review.cjs`、`test/unit/agent-v2.5-acceptance.test.js`（非本轮产物，未参与本次评审）；用户原有 `release-notes-v1.2.5.md` 未动。

| 命令 | 结果 |
|---|---|
| `npx jest --ci --runInBand`（清 `$env:ELECTRON_RUN_AS_NODE=$null`） | **76 套件 / 1044 项全部通过**（49s） |
| `npm run test:subagent` | main 9 项 PASS + crash 阶段 exit=0 + verify `passed:true`（marked 2 / reconciled 1 / requestCount 20） |

说明：`agent-skills.test.js` 的 20 项含符号链接用例，但该用例因 V25-1 所述夹具问题实际被跳过（见 §2 V25-1），不能作为符号链接逃逸已覆盖的证据。

## 6. 未验证 / 已接受风险

- **未跑**：`npm run test:electron`、`test:agent`、`test:stress`、`test:agent-only`、`test:external` 本轮未重跑（v2.4 评审时 `test:agent` 48+verify 3 通过；本轮 `src/` 有改动，严格说属未验证）。
- **未跑**：打包版（NSIS）下技能目录/userData 路径与 `resources/skills` 内置目录的真实行为；真实模型下技能正文注入与 `read_spill` 分页读取的端到端体验。
- **未跑**：子 Agent run 内触发 spill 的端到端路径（无对应单测/E2E，见 V25-2）。
- **已接受风险（非 v2.5 新增或设计内）**：
  - 工作区技能自动进入系统提示的提示注入面与 AGENTS.md 同级（V25-6），技能不改变权限/审批/沙箱；
  - `fetch_url` 为 `auto` 且 `read_file`/`grep` 可读工作区内任意文件（v2.1/v2.2 既有设计，工作区外路径仍拒绝，私有网络默认拒绝）；
  - spill 文件为明文（与 run JSONL 同级，位于 `runsDir/spill`），随 run 删除/保留策略清理；同机其他本地用户/进程若可读该目录可读 spill（与 run JSONL 同一信任边界）；
  - 剪枝把旧工具结果压到 5KB 左右会丢失部分旧输出，模型可读 run 记录/完整结果仅在「查看完整结果」UI（run 记录仍完整，除 2MB 截断），属设计内行为。
- **发布建议**：V25-1、V25-2 修复并复评后再发 v2.5.0；V25-3..V25-7 可排入 v2.5.x。

## 7. 处理结果（Chief 记录，2026-12-22）

- **V25-1（应修）已修**（`c2b769b`）：`skills.js` 改 `isSameOrInside(rootReal, real)`；`walk` 条目级 try/catch 记 `skill_entry_error`；`loop.js` catch 发 `skill_discovery_failed` warn notice + 记录；单测修正为先建父目录再建 junction 并断言 `skill_path_escape`，另补根内符号链接允许用例。
- **V25-2（应修）已修**：子 `childSchemas` 过滤 `read_spill`；`loop.js` push 前查重；追加后 `effectiveToolSchemaTokens` 增量更新；补子 run spill 后 tools 唯一性单测。
- **V25-3（建议）已修**：`spill.js` 新增 `sliceCodePoints`（单次扫描、代理对安全、不整文件 `Array.from`），`eof` 按已消费码点数判断。
- **V25-4（建议）已修**（Chief，复验后）：`spill.js` 移除跨 run 兄弟目录扫描，跨 run 与不存在统一返回 `invalid_spill_id`（`outside_spill_dir` 仅保留给路径穿越/绝对路径/NUL、`spillDir` 归属失败、realpath 越界）；同步更新两处断言。
- **V25-5（建议）已修**：`subagentWorkspaceCache` 键改为 `${parentRequestId}|${subagentId}`；UI 用审批 `requestId` 前缀 + `subagentId` 查询，跨对话同名 `sa-1` 不串。
- **V25-6（建议）已修**：项目技能发现时每 run 发一次 `project_skills_loaded` info notice + 记录；设置页说明补充（README 发布准备补）。
- **V25-7（建议）已修**：`cleanupSpillDir` 接入 `session.js` 清理路径；`discoverSkills` 缓存命中仅做轻量 stat 校验。
- **复验**：测试工程师独立复验通过（D1/D2/D3 确认修复，`agent-v2.5-acceptance.test.js` 39 项全绿）；全量 `npx jest --ci --runInBand` **78 套件 / 1091 项全过**；六条 E2E 全 exit 0。