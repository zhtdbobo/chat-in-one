# chat-in-one v2.2：从 DSH / Codex 借鉴的体验补课清单

- 状态：设计清单，待评审；只写文档，不改代码
- 日期：2026-12-16
- 项目基线：chat-in-one v2.0.0（Phase B：单一 Agent 路径 + 按次直答；三档权限；工作区第一屏；MCP 进入循环）；v2.1 工作区侧边栏 PRD 已立项
- 原则：**抄设计不抄代码**。借鉴 DSH 的插件/技能/子 Agent/权限档与 Codex 的 sandbox、plan/todo、审批交互，落到 chat-in-one 现有主进程/渲染层结构；不引入 Cordis/框架/打包器/新运行时依赖
- 版本口径（与 `docs/agent-v2.1-v2.2-roadmap.md` 对齐）：
  - **v2.1**：当前工作区侧边栏 PRD 范围（本清单原则上不塞新功能，仅保留必要接口/数据字段）
  - **v2.2 首批**：审批交互打磨 + todo 只读清单 + 外部 Agent 后端 MVP（见 `docs/agent-v2.2-external-harness-arch.md`）；不承诺 OS 级沙箱、不做先计划后确认的 Plan 模式、不做权限预设重构
  - **v2.2 后段 / v2.3**：Skills 升级、AGENTS 增强、工具输出提醒、上下文提示、完整沙箱/权限预设、Plan 模式、DSH ACP 等，视 v2.2 发布后余量与反馈排期
  - **后置（v2.3+）**：子 Agent、第三方插件、跨对话记忆、自动压缩等

---

## 0. 总览

| # | 主题 | 借鉴来源 | 当前缺口（一句话） | 主要落点 | 优先级 | 工作量 | 版本 |
|---|---|---|---|---|---|---|---|
| 1 | 命令沙箱与工作区外访问 | Codex sandbox/approval；DSH sandbox/permission presets | `run_command` 只限制 cwd，以当前用户权限运行，可读写工作区外文件与联网 | 新增 `agent/sandbox.js`（后置）；`tools/shell.js`；`permissions.js`/`permissionState.js` | P0/P1 | 预研+最小加固 1–2 人日；完整执行器 5–8 人日 | v2.2 仅预研+最小加固；完整执行器后置 v2.3+ |
| 2 | 计划模式与 todo | DSH plan mode/todo；Codex `turn/plan/updated` | 无计划模式、无 todo 工具、无计划审批/进度面板 | 新增 `agent/tools/plan.js`；`loop.js`；`context.js`；`agentUi.js` | P1 | todo 只读清单 2–3 人日；完整 Plan 模式 3–5 人日 | todo 只读清单 v2.2 首批；Plan 模式后置 v2.3 |
| 3 | 结构化技能 | DSH SKILL.md 目录/按需加载；Codex skills | 现有「技能」只是 settings 里的 prompt 片段，无元数据/文件发现/模型按需调用 | 新增 `agent/skills.js`；`tools/registry.js`；`context.js`；UI | P1 | 3–5 人日 | v2.2 后段若有余量；否则 v2.3 |
| 4 | 子 Agent | DSH subagent 树/外部 provider；Codex multi-agent | 只有单 Agent 循环，无委派、子会话、并发/深度控制 | 新增 `agent/subagents/`；`loop.js`；`session.js`；`agentUi.js` | P2 | 8–12 人日 | 后置（v2.3+） |
| 5 | 审批交互与文案 | Codex approval/requestUserInput；DSH allowed-once/fail-closed | 现有审批卡片字段较全，但缺「为什么询问」、命令解析、拒绝理由、权限差异说明 | `agentUi.js`；`approvals.js`；`loop.js`；`tools/shell.js` | P1 | 1–2 人日 | v2.2 首批 |
| 6 | 权限档细节 | DSH 权限预设（sandbox+approval 组合）；Codex approvalPolicy/granular | 三档是工具白名单，未绑定沙箱/审批策略；全自动无沙箱；缺少档位语义说明 | `permissionState.js`；`permissions.js`；`ipc.js`；`agentUi.js` | P1/P2 | 文案/外部映射 0.5–1 人日；完整预设 2–4 人日 | 文案/外部映射 v2.2；完整预设 v2.3 |
| 7 | 插件/扩展机制 | DSH Cordis 插件/服务/事件/能力分层；Codex plugins/hooks | 工具、技能、MCP 全部硬编码；无扩展接口/生命周期/信任模型 | 先做内部 seam；后置本地扩展加载器 | P2 | 内部 seam 1–2 人日；完整插件 6–10 人日 | 内部 seam 可随 v2.2 后段；插件后置 |
| 8 | 记忆与 AGENTS.md 增强 | DSH AGENTS 指令；Codex memories/instructionSources；DSH compaction | 仅工作区根 AGENTS.md（32k 字符），无全局/嵌套/来源标注，无跨对话记忆 | `context.js`；新增 `agent/memory.js` + `tools/memory.js` | AGENTS P1；记忆 P2 | AGENTS 1–2 人日；记忆 3–4 人日 | AGENTS v2.2 后段/ v2.3；记忆后置 |
| 9 | 工具输出管理与重复调用提醒 | DSH spill/pruner/repeat-tool-reminder | 有 24k 头尾截断，但无溢出存储指针、无自动旧结果剪枝、无重复调用提醒 | `context.js`；`session.js`；`loop.js`；`agentUi.js` | P1 | 2–4 人日 | v2.2 后段/ v2.3 |
| 10 | 会话/上下文可观测性 | DSH 事件溯源日志/compaction/token meter；Codex tokenUsage | 有 run JSONL/usage，但无上下文压力投影、无自动压缩、外部后端用量口径需补齐 | `session.js`；`context.js`；`agent.js`；`agentUi.js` | P2 | 指标/提示 1–2 人日；自动压缩 3–5 人日 | 指标 v2.2 后段/ v2.3；自动压缩后置 |

> 说明：v2.1 是工作区侧边栏改造，本清单的 10 项均**不进入 v2.1 必做范围**；唯一需要 v2.1 配合的是：工作区注册表继续只存主进程解析后的真实路径（供后续 sandbox/外部后端复用），以及新对话默认绑定默认工作区后 `AGENTS.md` 读取自然生效。不要为了本清单改动 v2.1 的侧边栏验收。

---

## 1. 命令沙箱与工作区外访问

**借鉴点**

- Codex：`sandbox` 三档（`read-only` / `workspace-write` / `danger-full-access`）与 `approvalPolicy`（`untrusted` / `on-request` / `never`）正交；`codex sandbox` 在 Windows 用 restricted token 运行命令；沙箱内操作被拒绝时模型可请求升级审批（审批一次，不放行整个会话）。
- DSH：`ctx.sandbox` 把子进程 argv 包装成受约束 argv，`read-only`/`workspace-write`/`danger-full-access`；无可用后端时 fail-closed（`SANDBOX_UNAVAILABLE`），不静默无隔离透传；后端报告 `full`/`partial` 强制执行完整度；按每次调用解析策略（`ctx.sandboxPolicy.resolve`）；区分「沙箱正常拒绝」与「runner 失败」；**明确说明沙箱只管控文件系统效果，不限制读取范围与网络/进程可见性**。
- Codex/DSH 都把「沙箱模式」与「审批策略」拆成两个 knob，再由权限预设打包。

**当前缺口（证据）**

- `src/js/main/agent/tools/shell.js` 顶部注释明确：`The workspace bounds only cwd; an approved command still runs with the current user's privileges.`；`prepareCommand` 只校验 cwd 在工作区内；`executeCommand` 用 `spawn(cmd.exe /d /s /c, ...)` 或 `/bin/sh -c` 直接执行；只有 `minimalEnvironment()` 和输出/超时/进程树清理，没有任何文件系统/网络隔离。
- `permissions.js` 的 `readonly` 档直接拒绝写/命令工具（白名单），`standard` 每次写/命令弹审批，`full-auto` 自动放行内置 `write_file/edit_file/run_command`（`evaluatePermissionMode`），但**没有沙箱**；`full-auto` 确认文案（`ipc.js` `FULL_AUTO_CONFIRMATION_FACTS`）已诚实写明「run_command 不是沙箱：可访问工作区外的文件，并可访问网络」。
- 审批卡片 `impact` 文案也写明「命令以当前用户权限运行，可访问工作区外的文件与网络」，但没有给用户任何收紧手段（除手动拒绝或切只读档）。
- `filesystem.js`/`search.js`/`web.js` 有工作区包含判定、敏感文件硬拦、受保护 `.git` 路径、SSRF 防护；但 shell 命令绕过这些（例如 `type C:\Users\...\secret`、`curl` 外发）。

**改造落点**

> 与产品路线图对齐：v2.2 只做**预研 + 最小加固**，明确不承诺 OS 级沙箱，避免在 Windows 上交付「假沙箱」；完整执行器放 v2.3+。

**阶段 A：v2.2 预研 + 最小加固（1–2 人日，必做）**

- 新增 `docs/reviews/sandbox-research.md`（或本文件附节）：对比 Windows 可选方案（Job Object、AppContainer/受限令牌、WSL/容器）的成本、强制力与失败模式，给出后续选型；明确「当前 `run_command` 不是沙箱」的威胁模型。
- `src/js/main/agent/tools/shell.js` 最小加固：
  - 危险命令提示：`prepareCommand` 增加轻量风险标注（如递归删除、下载并执行、改写系统目录、访问凭据路径、网络工具），写入 `impact`/审批卡片，不改变执行本身；
  - 显式 cwd 展示与校验（已有工作区包含判定，保持）；
  - 环境变量继续最小白名单（已有，补测试断言）。
- `src/js/main/agent/permissions.js` / `loop.js`：`readonly` 档强校验保持（白名单 + 拒绝写/命令/MCP，已有测试覆盖）；`full-auto` 确认文案与审批卡片明确「非沙箱、可访问工作区外与网络、无回滚」；禁止在 UI/文档中把 `full-auto` 描述为受沙箱限制。
- `src/js/main/agent/context.js`：`AGENT_GUIDANCE` 强调命令以当前用户权限运行、不得访问工作区外或凭据文件。
- 测试：危险命令标注、`readonly` 强校验、环境变量不泄漏（已有则补强）。

**阶段 B：完整沙箱执行器（5–8 人日，后置 v2.3+）**

- 新增 `src/js/main/agent/sandbox.js`：`SandboxMode`、`resolveSandboxPolicy({ mode, workspaceRoot, extraWritableRoots? })`、`confine(argv, policy, signal)`（返回包装后 argv + `enforcement:'full'|'partial'` + 拒绝签名）；无可用后端 fail-closed 抛 `SANDBOX_UNAVAILABLE`，不得静默透传；
- Windows 受限令牌/ACL 执行器（3–5 人日）；POSIX bwrap/Landlock/Seatbelt 后置；
- `tools/shell.js` 用 `sandbox.confine()` 包装 argv；沙箱拒绝作为 `sandbox_denied` 回填并计入失败计数；
- `permissions.js`/`permissionState.js` 升级为 `{preset, sandboxMode, approvalPolicy}`（与 #6 完整版合并）；`full-auto` 绑定工作区 `workspace-write`，不再等于无沙箱；
- `loop.js`/`ipc.js`/`agentUi.js`：审批卡片/确认文案/运行记录显示真实沙箱模式与 enforcement；`context.js` 增加沙箱拒绝指引；
- 测试：`test/unit/agent-sandbox.test.js`、`agent-tools.test.js`（只读/工作区写/越界拒绝）、`agent-loop.test.js`、`test/electron/agent-loop.cjs` 真实短进程。

**优先级**：P0/P1（安全上应优先；但按当前路线图，v2.2 只做预研+最小加固，完整执行器作为 v2.3+ 的安全专项）

**工作量**：v2.2 预研+最小加固 1–2 人日；完整 Windows 执行器 5–8 人日（含策略/权限/UI/测试；POSIX 与网络限制另计）

**版本**：v2.2 仅预研+最小加固；完整沙箱 v2.3+

**验收要点（v2.2）**

- 威胁模型与选型文档完成；审批/全自动文案与实际能力一致（不出现「假沙箱」表述）；
- 危险命令/凭据路径/工作区外提示可见；`readonly` 强校验与环境变量最小化有测试；
- 不改变内置文件工具/搜索/抓取的工作区边界与既有测试。

**验收要点（v2.3+ 完整执行器）**

- `read-only` 下命令不能写工作区内外任何文件；`workspace-write` 下写工作区内成功、写工作区外被拒绝且错误明确；`danger-full-access` 必须显式确认并在审批卡片/设置中明示；
- 沙箱后端不可用时不静默放行；拒绝签名与 runner 失败可区分。

---

## 2. 计划模式与 todo

**借鉴点**

- DSH `plan-mode`：
  - 计划模式是软性指引（`plan:policy` 系统提示段），激活时每个模型请求都带计划指引，要求先探索、只读检查、不修改文件/配置/运行格式化或生成命令；
  - `exit_plan_mode` 工具：要求提交以 `#` 开头的完整 Markdown 计划，经用户交互（`plan-review` intent）审批；批准后记录待生效退出；拒绝/要求修改返回 `PLAN_REVISION_REQUESTED`，模型继续修订；计划状态持久化（`plan/mode` 事件）、恢复/压缩后可还原；
  - `todo_write` 工具跟踪实现阶段任务（`pending/in_progress/completed`），计划阶段不用 todo 替代计划本身。
- Codex：`turn/plan/updated` 通知（`plan:[{step,status:'pending'|'inProgress'|'completed'}]`、`explanation`）、`item/plan` 与 `item/plan/delta`；计划更新实时推给客户端。
- DSH `user-questions` 的 `plan-review` 呈现意图：固定「批准/拒绝」语义，不让 UI 靠选项顺序猜结论。

**当前缺口（证据）**

- 主进程 `agent/loop.js` 只有「步骤 = 一次模型请求」与工具调用/审批，没有任何计划模式、计划审批、todo 工具或计划状态；`agent/tools/registry.js` 仅注册 7 个内置工具 + MCP。
- `context.js` 的 `AGENT_GUIDANCE` 没有计划阶段约束；`loop.js` 的 `permissionMode` 只有工具级 `readonly/standard/full-auto`，无法表达「先规划、批准后再执行」。
- 渲染层 `agentUi.js` 只有步骤/工具卡片、审批弹窗、暂停面板、恢复横幅，没有计划面板或计划审批卡片；`Agent.handleEvent` 没有 plan 事件。
- 对复杂任务（修 bug、重构、整理多文件），模型会直接开始改文件/跑命令，用户无法在执行前审阅计划；长任务也没有可见的 todo 清单。

**改造落点**

> 与产品路线图对齐：v2.2 首批只做 **todo 只读清单**（模型自报 3–8 条 todo，纯展示、不新增控制流、不阻塞、不做「先计划后确认」的 Plan 模式）；完整 Plan 模式放 v2.3。

**阶段 A：v2.2 首批 todo 只读清单（2–3 人日，必做）**

- 新增 `src/js/main/agent/tools/plan.js`：
  - `todo_write`：参数 `{ items:[{id?, text, status:'pending'|'in_progress'|'completed'}], explanation? }`；校验/归一化（建议 1–12 项，最多 1 个 `in_progress`，每项 ≤200 字符）；`permission:'auto'`（只改会话展示状态，不碰文件、不阻塞）；返回最新清单；
  - 仅在自研 Agent 内置工具中提供；不加入外部后端工具列表（外部引擎用自己的 todo/plan）。
- `src/js/main/agent/loop.js` / `context.js`：
  - `AGENT_GUIDANCE` 增加一条简短指引：复杂任务可维护 3–8 条 todo 帮助用户了解进度；todo 只是进度展示，不是审批/控制流；
  - 记录 `todo-updated` 到 run JSONL（有界）；`stepSummary`/`run-end` 可带最终 todo 摘要（可选）；
  - 不改变工具调度、权限、审批、失败计数逻辑；`todo_write` 不计入重复调用提醒的排除项（见 #9）。
- `src/js/agent.js` / `agentUi.js`：
  - `Agent.handleEvent` 新增 `agent-todo`（或复用 `agent-notice` + 结构化字段）；`createRequestState` 增加 `todos`；消息摘要 `agent` 可选带 `todos`（≤2KB）；
  - 时间线中渲染 todo 清单面板（pending/in_progress/completed、可折叠、完成项划线）；历史消息可还原最终 todo；
  - 不改审批弹窗/步骤卡片结构。
- `src/js/main/agent/session.js`：记录 `todo-updated`；`get-agent-run`/恢复可读；旧记录无该类型时忽略。
- 测试：`agent-loop.test.js`（todo_write 校验、事件/记录、无控制流副作用）；`renderer-regressions.test.js`/`agent-loop.cjs`（todo 面板渲染、历史恢复）；确认 `maxSteps`/取消/审批流程不受影响。

**阶段 B：v2.3 完整 Plan 模式（3–5 人日，后置）**

- `exit_plan_mode` 工具 + 计划审批（批准/要求修改）+ `planMode` 会话/运行状态 + 计划模式下写/命令工具拒绝（`plan_mode_readonly`）+ 计划持久化/恢复；
- `ipc.js`/`preload.js` 新增 `agent-plan-response`/`respondAgentPlan`；`agentUi.js` 计划审批卡片与计划面板；
- 借鉴 DSH `plan:policy` 指引与 `plan-review` 语义：计划必须以 `#` 标题开头、`exit_plan_mode` 作为该响应最后/唯一工具调用、批准前不执行修改；修订反馈回填给模型。

**优先级**：P1（v2.2 首批 todo 清单成本低、用户感知强；完整 Plan 模式价值高但涉及新控制流，后置）

**工作量**：v2.2 todo 只读清单 2–3 人日；v2.3 完整 Plan 模式 3–5 人日

**版本**：todo 只读清单 v2.2 首批；完整 Plan 模式后置 v2.3

**验收要点（v2.2 todo）**

- 模型可调用 `todo_write` 更新 3–8 条 todo，UI 实时展示并持久化/重载可还原；
- todo 不阻塞执行、不触发审批、不改变步骤/工具/权限行为；不传 todo 给外部后端；
- 不破坏现有 Agent 流程与测试。

**验收要点（v2.3 Plan 模式）**

- 计划模式下模型不能写文件/执行命令/跑 MCP 写工具；只读工具正常；
- `exit_plan_mode` 必须展示完整计划并经用户批准后才允许执行；拒绝/要求修改后模型修订再提交。

---

## 3. 结构化技能（Skills）

**借鉴点**

- DSH `skills`：
  - 技能是目录包 `<name>/SKILL.md` 或扁平 `<name>.md`，frontmatter 含 `name`（kebab-case）、`description`、`whenToUse?`、`disable-model-invocation`、`user-invocable` 等；
  - 发现优先级：项目 `.dsh/skills` / `.agents/skills`、自定义目录、用户目录、随包目录；同名按 rank/提供方顺序裁决；watcher 失效/缓存；项目根按 git root 查找；
  - **渐进披露**：会话目录只注入 `name + description`（不含正文/路径/来源），模型调用 `skill({name})` 工具时才加载完整正文（含 `<skill_content>` 等标记）与按需资源；正文每次加载重新读取；目录变化时向会话追加替换目录消息；
  - 调用策略：`modelInvocable` / `userInvocable` 分离；模型工具拒绝不可调用项；技能是「可选指令」不是会话事件；只修改正文不影响已有目录消息。
- Codex：`skills/list`、`skills/extraRoots/set`、`skills/config/write`、`skills/changed`、`plugin/skill/read`；技能同样按目录/元数据发现并按需读取。

**当前缺口（证据）**

- `src/js/skills.js` 的「技能/搭子」是 `state.settings.skills` 里的一堆 `{id,name,desc,prompt}` 纯文本提示词（内置 14 个 + 用户自定义），`getAllCompanions()` 合并展示；选中某个技能时 `chat.js` 直接用 `skill.prompt` **替换整个 systemPrompt**（`finalSystemPrompt = skill.prompt`），没有元数据、没有文件、没有模型自主调用、没有按需加载、没有资源目录、没有调用策略、没有目录变更通知。
- 设置页技能编辑是 prompt 文本域；没有 `SKILL.md` 格式、没有工作区/用户目录发现、没有 watcher/缓存；技能正文始终全量注入 system prompt（选中时），长技能挤占上下文。
- 没有「模型可调用的 skill 工具」；没有技能与工具/脚本资源的关系（如 `resourceBase`）；没有技能来源/优先级/版本展示。

**改造落点**

- 新增 `src/js/main/agent/skills.js`（主进程注册表）：
  - 发现根：`<workspace>/.chat-in-one/skills`、`<workspace>/.agents/skills`（可选兼容 `.dsh/skills`）、`<userData>/skills`、随包内置技能目录（如 `src/skills/` 或 `resources/skills/`）；支持 `<name>/SKILL.md` 与 `<name>.md`；同名优先级：项目 > 用户 > 内置；
  - frontmatter 解析（轻量 YAML 子集：标量字符串/布尔/数组即可，避免引入新依赖）；校验 kebab-case 名称、description 必填、长度上限（如 description ≤500 字符、正文 ≤64KB）；拒绝符号链接逃逸出根目录（复用 `workspaces.resolveInside` 思路）；缓存目录 + 按 mtime/手动刷新/可后置 watcher；
  - 输出 `list({cwd})`（摘要：name/description/whenToUse/invocation/source）与 `get(name, {cwd})`（正文、资源基路径）。
- `src/js/main/agent/tools/skills.js`（或并入 registry 的 `skill` 工具）：
  - `skill({ name })`：`permission:'auto'`（只读加载指令），校验 kebab-case 与 `modelInvocable`；返回带明确边界的文本（`<skill_content name="...">` + 正文 + `<skill_resources>` 相对路径引导）；错误返回 `unknown_skill`/`skill_not_available`；正文截断上限与预算计入。
- `src/js/main/agent/context.js`：
  - 系统提示注入技能目录（仅 name + description，按名称排序，上限如 50 条 / 8KB；无技能不注入）；声明「技能是可选指令，不覆盖安全约束/审批/工作区规则」；可放在 AGENTS.md 之后、安全约束之前/之后（安全约束保持最高优先级）；
  - 与现有 `AGENT_GUIDANCE` 优先级一致。
- `src/js/chat.js` / `src/js/skills.js` / `src/js/settings.js`：
  - 兼容现有 `state.settings.skills`：保留现有「搭子」作为用户级 prompt 技能（或迁移为内置技能目录的 frontmatter 项），避免旧数据丢失；
  - 选中技能时不再「替换整个 systemPrompt」，而是把技能作为可调用/已选指令注入（或保留显式选中=强制注入全文的兼容模式，但与模型自主调用区分）；
  - 技能管理 UI：列出项目/用户/内置技能、来源、描述、是否模型可调用；「刷新技能」按钮；编辑 `SKILL.md` 的引导（或先只读发现 + 设置里编辑用户技能）。
- `src/js/main/ipc.js` + `preload.js`：`list-agent-skills` / `reload-agent-skills`（主进程读盘，渲染层只传 workspaceId）。
- `src/js/main/agent/loop.js` / `session.js`：run 记录技能目录快照/加载记录（`skill-loaded` notice），便于审计与恢复。
- 测试：`test/unit/agent-skills.test.js`（frontmatter 解析、优先级、非法定义、符号链接逃逸、模型不可调用拒绝、正文上限）；`agent-context.test.js`（目录注入只含 name+description、token 预算）；`agent-loop.test.js`（模型调用 skill 工具加载正文、无技能时不注入）；`agent-loop.cjs` 夹具。

**优先级**：P1

**工作量**：3–5 人日

**版本**：v2.2 后段（若有余量）；否则 v2.3（路线图把 Skills 升级列为 v2.3 候选）

**验收要点**

- 工作区放一个 `SKILL.md` 后，模型目录能看到 name/description；调用 `skill` 工具才加载正文；
- 旧 `settings.skills` 搭子仍可用、可迁移、不丢数据；
- 技能正文不能绕过审批/工作区/敏感文件规则；技能文件路径不能逃逸工作区。

---

## 4. 子 Agent（Subagent）

**借鉴点**

- DSH `subagent`：
  - `SubagentRuntime` 统一管理本地子代理与外部执行：`startActivation`、`spawn`（独立上下文/可独立 preset）与 `fork`（继承父上下文）、`continuable` 本地子会话 vs 外部一次性 `start` 执行；
  - 树形结构：`rootOf`、`namesOf`（`lead`/斜杠路径）、`listDescendants`、父子目录投影；深度限制 `maxDepth`、并发容量 `capacityOf`；
  - 通信：`send_message`（同树成员，运行中 steer/空闲唤醒/冷恢复）、`interrupt`、`list_agents`、结果 `SubagentResult{output,structured,diagnostic,stopReason}`、`outputSchema` 结构化输出；
  - 外部 provider 包括 Codex、Claude Code、ACP、DSH SDK（一次性执行，不增加多轮能力）；
  - 取消/清理：子优先释放、`drainDescendants`、activation dispose 幂等；结果/诊断不泄露工具输入/文件内容/凭据，diagnostic ≤4096 字节。
- Codex：`multi_agent` 特性、`collabAgentToolCall`/`subAgentActivity` item、agent 状态 `pendingInit/running/interrupted/completed/errored/...`；客户端在时间线中展示子 Agent 活动。

**当前缺口（证据）**

- `loop.js` 是单 Agent 单循环；`activeChatControllers` 强制一对话一 run，没有子 run/子会话概念；`session.js` 只有单 run JSONL，没有父子关系/子会话目录。
- 工具注册表没有委派/消息/中断/列出子代理的工具；系统提示没有子代理指引。
- 渲染层没有嵌套时间线/子 Agent 卡片；审批/权限没有继承/收紧模型；没有深度/并发/总步数/token 预算约束。
- 复杂任务（并行调研、独立代码审查、长任务拆分）只能单线程串行；上下文会越来越长。

**改造落点（后置设计，v2.2 只需预留接口）**

- 新增 `src/js/main/agent/subagents/`：
  - `manager.js`：子 run 生命周期、父子关系、并发上限（建议默认 2）、深度上限（默认 1，可配 2）、总步数/总工具调用/token 预算、取消传播、子优先清理；
  - `tools.js`：`subagent`（启动子任务，返回结果/句柄）、`list_agents`、`send_message`（仅同树）、`interrupt_agent`（可选）；工具 `permission:'ask'` 或继承父权限（见下）；
  - 子 Agent 复用 `loop.js` 的循环实现（抽成可重入函数或独立子会话 driver），不要复制一份循环；
  - 子 run 写独立 JSONL，header 记录 `parentRunId`、`depth`、`name`、`model`、`workspace`；父子关联入索引；消息摘要/运行记录展示子步骤（有界）。
- `src/js/main/agent/loop.js` / `session.js`：`activeRuns` 支持父子；取消父 run 级联取消子 run；恢复/对账标记 interrupted 子 run；总预算扣减。
- 权限继承（关键安全设计）：
  - 子 Agent 有效权限 = 父权限档与请求档的**更严格者**；`full-auto` 不自动继承给子 Agent（或仅当父 `full-auto` 且子任务同工作区、用户已确认时，默认收紧为 `standard`）；
  - 子 Agent 的写/命令/MCP 工具仍走同一审批 broker（审批卡片标明来自哪个子 Agent）；子 Agent 不能扩大工作区、不能切换工作区；
  - 子 Agent 不能读取父对话敏感内容（默认不 fork 上下文，除显式 `subagent_fork` 且用户知情）；输出/诊断有界、脱敏。
- 事件/UI：新增 `agent-subagent-start/update/end`（或嵌套 `agent-tool-call` 的 `subagent` 字段）；`AgentUi` 在时间线中嵌套展示子 Agent 卡片（名称、任务、状态、耗时、token、结果折叠）；`agent` 摘要只保留有界摘要。
- 外部后端：Codex 自身 multi-agent 可在 v2.3 后通过 `collabAgentToolCall`/`subAgentActivity` 展示为嵌套卡片；不把 chat-in-one 子 Agent 与 Codex 子 Agent 混为一套。
- 测试：子任务启动/结果/取消/深度/并发限制；权限收紧（父只读→子不能写；子写需审批）；预算超限终止；重启恢复父子状态；UI 嵌套卡片。

**优先级**：P2（收益大但复杂度/安全风险最高；先完成 #1/#2/#6 与稳定 run store）

**工作量**：8–12 人日

**版本**：后置（v2.3+）；v2.2 仅保留 `run-header.parentRunId/depth` 与工具注册表扩展点，不做 UI/工具

**验收要点（后置阶段）**

- 子 Agent 无法突破父权限/工作区/审批；取消父任务级联终止子任务与子进程；子任务结果/诊断有界且不泄露凭据；并发/深度/预算可控；运行记录可还原。

---

## 5. 审批交互与文案

**借鉴点**

- Codex：
  - 审批请求带 `reason`（模型为什么请求，例如需要联网/沙箱升级）；命令审批带 `commandActions`（模型/解析器给出的读/列目录/搜索等友好动作）与 `cwd`；文件变更审批通过 `itemId` 关联 diff；
  - 决定区分 `accept` / `decline` / `cancel`（拒绝但继续 vs 拒绝并中断 turn）；`requestUserInput` 承载澄清问题；`approvalsReviewer` 可选 `auto_review`（风险子代理预审，但最终仍可走用户）；
  - 沙箱升级/额外权限有独立请求与上下文（当前网络/路径限制、申请范围）。
- DSH：
  - 审批结果是闭合词汇 `allowed-once / rejected / cancelled / unavailable`，**只有 `allowed-once` 是授权**，其余一律拒绝（fail-closed）；
  - `ApprovalRequest` 只带 `toolName/callId/reason/displayReason`，参数不重复塞进请求，由 UI 通过 `callId` 关联已流式展示的工具调用，避免参数漂移；
  - 无应答者/异常应答统一 `unavailable`（拒绝），`never` 策略在分发前确定拒绝；
  - `user-questions` 的 `approval` intent 固定允许/拒绝/记住的文案语义（本产品已裁决不提供记住/会话授权，只借其固定动作语义与文案结构）；`plan-review` 独立 intent。

**当前缺口（证据）**

- 现有审批卡片基础较好：`agentUi.js` `collectApprovalView` 会从主进程归一化的 `target/args/diff/operation/impact/purpose` 组装字段，并校验完整性（写/编辑需路径+diff/content/旧新文本；命令需 command；MCP 需 server+tool）；`buildApprovalSummary` 给出一句话摘要；支持 diff 预览、旧/新片段、影响说明；`approvals.js` 只允许 `allow_once/deny`，无持久授权（符合已裁决口径）。
- 缺口：
  1. **没有「为什么询问」**：`purpose` 是由工具名+目标派生的展示文案（`loop.js` `purposeFor`），不是模型对本次操作风险的说明；用户看不到模型为何需要执行它；
  2. **命令缺少友好解析**：`run_command` 只展示完整命令字符串，没有 Codex `commandActions` 那样的「读取/写入/列目录/搜索」动作摘要；长命令/多行命令首行摘要可能掩盖真实动作；
  3. **拒绝无法附理由**：用户只能点「拒绝」，模型只收到 `permission_denied`，不知道用户是嫌路径不对、命令危险还是想换方案；Codex `decline` 可携带反馈（旧式 `ReviewDecision.denied.rejection`）供模型调整；
  4. **缺少「每次都会询问」提示**：无持久授权是产品决策，但卡片没有告诉用户「下次相同操作仍会询问」，用户可能误以为会记住；
  5. **权限/沙箱差异说明不足**：审批卡片未展示当前权限档/沙箱模式/外部后端差异；全自动/外部后端的语义变化没有在卡片里提示；
  6. **信息不全的兜底**：内置工具已有完整性校验；外部后端审批（见外部方案）缺字段时需 fail-closed 不弹卡或明确提示；
  7. **键盘/无障碍/焦点**：现有弹窗有焦点陷阱/恢复（`AgentUi.handleModalKeydown`/`focusAfterApprovalClose`），可补齐快捷键（Enter 确认需谨慎、Esc 不误关）、按钮 loading/防重复点击已有；
  8. **计划审批/用户问题**：没有独立于「工具审批」的计划审阅/澄清问题交互（由 #2 补计划；澄清问题可后置）。

**改造落点**

- `src/js/agentUi.js`（审批弹窗/卡片）：
  - 增加「为什么询问」一行（主进程提供的 `reason`，模型/后端给的原因；没有则显示派生 purpose 并标注「来自工具与目标」）；
  - 命令区增加「动作摘要」（主进程解析的 `commandActions`，如 `读取 package.json`、`搜索 ...`、`执行构建`；解析失败不显示，不伪造）；完整命令仍可滚动展示；
  - 拒绝增加可选反馈输入（「拒绝并说明」展开小输入框；留空=普通拒绝）；提交仍只发 `decision:'deny'`，附带 `feedback`（≤500 字符）由主进程放入工具错误消息/审批决定记录；
  - 增加「此操作每次都会单独询问；不会记住为会话/永久授权」提示；全自动/外部后端模式下显示对应差异提示；
  - 信息不全时不弹窗：显示「无法展示完整信息，已拒绝该操作」的 notice（主进程也拒绝执行）。
- `src/js/main/agent/approvals.js` / `ipc.js`：
  - `resolveApproval` 接受 `deny` 时的可选 `feedback`（字符串，裁剪/长度上限/转义），返回/记录；不新增决定类型；`agent-approval-resolved` 可带 `feedbackPreview`（有界）；
  - 审批记录写入 `feedback`（有界，审计）。
- `src/js/main/agent/loop.js`：
  - `purposeFor` 仍作降级文案；当前 `purpose` 仅由 `loop.js` 的 `purposeFor` 派生，工具 schema 未暴露给模型；可在内置工具 schema 统一增加可选 `purpose` 字段（模型填写用途），校验前剥离、不作为执行参数，并保留 `purposeFor` 作为降级文案；
  - `permission_denied` 错误消息包含用户反馈（若有），便于模型调整；审批事件增加 `sandboxMode`/`backend`/`permissionMode` 已有字段展示；
  - 外部后端审批桥（见外部方案）把 `reason/commandActions` 填入同一字段。
- `src/js/main/agent/tools/shell.js`：新增轻量命令动作分类器（如 `createCommandActions(command)`：识别常见只读命令/读取路径/搜索/测试/构建/写入重定向/网络工具等；不追求完整 shell 解析，无法识别时返回空；仅用于展示，不作为权限判断依据）。
- `src/js/main/agent/permissions.js`：`normalizeApprovalTarget` 可补充 `commandActions`（可选）；影响文案与权限档/沙箱一致。
- 测试：`agentUi` 渲染测试（字段/拒绝反馈/缺项不弹）；`approvals.test`/`ipc.test`（feedback 校验/长度/无新决定类型）；`loop`（拒绝反馈进入 tool 消息、审计记录）；`agent-loop.cjs`（点击拒绝并填反馈 → 模型继续/结束，记录含 feedback）。

**优先级**：P1

**工作量**：1–2 人日（与路线图 v2.2 首批估算一致）

**版本**：v2.2 首批（与外部后端审批桥同期最划算；内置/外部共用同一卡片）

**验收要点**

- 审批卡片始终展示工具名、操作类型、目标（路径/完整命令/URL/MCP 服务器+工具）、关键参数、影响/原因、diff/旧新片段（写/编辑）；
- 缺任何必填信息时不弹窗、不执行；
- 拒绝反馈可被模型看到（作为错误消息的一部分）且仅允许一次/拒绝两种决定不变；
- 不引入会话/永久授权。

---

## 6. 权限档细节

**借鉴点**

- DSH 权限预设（`permission-presets`）：
  - 把两个正交 knob——`sandbox/mode` 与 `approval/policy`——打包成具名预设：`read-only`（read-only + ask）、`workspace-write`（workspace-write + ask）、`danger-full-access`（danger-full-access + never）；`custom`/`auto` 保留名；预设是客户端单个 Permissions 选择器；
  - 会话日志记录 `permission/preset`（仅记日志的用户意图）与各 knob 变更；恢复/回放可还原；配置错误在插件加载时失败（fail fast）；
  - 沙箱执行器缺失时拒绝组合预设（不静默降级）。
- Codex：
  - `approvalPolicy`：`untrusted`（只自动运行受信安全命令，其余询问）、`on-request`（模型决定何时询问）、`never`（从不询问）；还支持 granular 细分（`sandbox_approval`、`rules`、`mcp_elicitations`、`request_permissions`、`skill_approval`）；
  - `approvalsReviewer`：`user`（默认）/`auto_review`/`guardian_subagent`；`sandbox` 三档；`permissionProfile/list` 与 `PermissionProfile` 概念；可按 turn 覆盖策略。
- 共同点：**把「沙箱限制」与「何时询问」分开命名**，用户能理解「工作区可写 + 询问」「只读 + 询问」「全盘 + 不询问」的差别；策略在运行前确定并展示。

**当前缺口（证据）**

- `permissionState.js` 只有三档 `readonly / standard / full-auto`（内存、不落盘、绑定 chat+workspace 的 full-auto grant）；`permissions.js` 的 `evaluatePermissionMode`：
  - `readonly`：白名单只读 4 工具，其余（含 MCP/未知）拒绝；
  - `standard`：内置读自动，写/命令/MCP ask；
  - `full-auto`：只自动放行内置 `write_file/edit_file/run_command`，MCP/未知仍走 ask；但**没有任何沙箱**，命令可访问工作区外与网络；
- 档位名称/文案只有「只读/标准/全自动」，没有说明每档实际允许什么、是否会弹审批、是否限制工作区、是否限制网络；没有「沙箱模式」与「审批策略」两个独立概念；
- 没有网络策略、额外目录授权、命令规则/受信命令等概念；`full-auto` 确认弹窗依赖一组事实文案（`FULL_AUTO_CONFIRMATION_FACTS`），但执行层无法真正限制工作区外访问；
- 没有 `custom` 派生状态/预设目录，也没有把权限档写入 run 记录的可回放策略（run 记录只记 mode/grantId/confirmedAt，权限变更审计有但策略语义不完整）。

**改造落点**

> 与产品路线图对齐：v2.2 只做**权限档文案澄清 + 外部后端权限映射/禁用全自动**（0.5–1 人日）；完整的「sandbox × approval」预设重构与内部 knobs 放 v2.3（2–4 人日），与 #1 完整沙箱同批。

- **v2.2 最小项**：`agentUi.js` 权限档选择器/状态行/审批卡片补齐每档一句话说明（只读/标准/全自动各自允许什么、是否弹审批、是否受工作区约束、无回滚）；`ipc.js` 全自动确认文案与 `FULL_AUTO_CONFIRMATION_FACTS` 与实际能力一致（无沙箱就明说）；外部后端按另一份文档禁用全自动、只映射只读/标准并显示差异提示；`permissions.js` 的 `readonly` 强校验保持。
- **v2.3 完整项**：`src/js/main/agent/permissionState.js` / `permissions.js`：
  - 引入 `preset`（`readonly` / `standard` / `full-auto` / 后置 `custom`）到 knobs 的映射：
    - `readonly`：`sandbox: read-only`，审批策略：写/命令工具直接拒绝（保持现有白名单，不依赖命令审批）；
    - `standard`：`sandbox: workspace-write`，审批策略：写/编辑/命令/MCP 每次 ask（保持现有行为；命令在沙箱内执行，写工作区外/联网需用户确认或直接拒绝，按 #1 能力）；
    - `full-auto`：`sandbox: workspace-write`（绑定已确认工作区），审批策略：内置写/命令自动（`auto_full`），MCP/未知仍 ask；不再提供「无沙箱全自动」，除非后置显式 `danger-full-access` 预设并二次确认；
  - 每档附带 `label`/`description`/`capabilities` 供 UI 展示；`normalizePermissionMode` 兼容旧值；保留现有内存 + workspace 绑定 + 原生确认 + 一次性 token 机制；
  - 运行前把 `{ preset, sandboxMode, approvalPolicy }` 写入 run header；中途切换记录 `permission-mode` 审计（已有）。
- `src/js/main/agent/loop.js`：按 knobs 执行：工具级检查 + `toolCtx.sandboxMode` 传命令工具；`evaluatePermissionMode` 改为基于 knobs 的纯函数，保持现有测试语义（`readonly` 拒绝写/命令/MCP、`full-auto` 只自动内置三工具且绑定工作区）。
- `src/js/main/ipc.js`：
  - 原生确认文案/`FULL_AUTO_CONFIRMATION_FACTS` 与实际沙箱能力一致（有沙箱后更新「非沙箱」事实；若沙箱后端不可用则不允许 full-auto 或明确告警）；
  - `get-permission-mode-confirmation` 返回预设描述；
  - 设置页权限档描述与确认弹窗同源。
- `src/js/agentUi.js`：
  - 权限档选择器显示每档一句话说明（只读：仅只读工具，拒绝写/命令；标准：写/命令/工具每次确认，命令受工作区沙箱约束；全自动：工作区内自动执行内置写/命令，仍受工作区沙箱与授权绑定；外部后端：见外部方案，禁用全自动）；
  - 状态行/审批卡片显示当前档位与沙箱模式；
  - 切换工作区/离开对话重置逻辑保持不变（现有 PB-B1 已实现）。
- `src/js/agent.js`：`getPermissionMode`/`setPermissionMode`/`mirrorPermissionGrade` 适配预设目录（仍只读当前对话自己的字段，不做全局回退）。
- 测试：扩展 `agent-permissions.test.js`（预设→knobs 映射、每档行为、full-auto 需 workspace+grant、readonly 拒绝 MCP/未知）；`agent-phase-b-security.test.js` 保持通过；`renderer-regressions.test.js` 权限档显示/重置；`agent-loop.cjs` 全自动确认流程。

**优先级**：P1/P2（v2.2 文案/映射 P1；完整预设重构 P2，与完整沙箱同批）

**工作量**：v2.2 文案/外部映射 0.5–1 人日；v2.3 完整预设 2–4 人日（不含沙箱执行器本身）

**版本**：v2.2 仅文案/外部映射；完整预设 v2.3

**验收要点**

- v2.2：每档 UI 文案与实际行为一致；外部后端全自动禁用并说明原因；`readonly` 强校验/工作区绑定/重置语义不回归；
- v2.3：每档行为与预设 knobs 一致；`full-auto` 绑定工作区且受沙箱限制；旧数据/旧测试对 `readonly/standard/full-auto` 的假设继续成立；`permissionMode` 仍不落盘/不导出。

---

## 7. 插件 / 扩展机制

**借鉴点**

- DSH Cordis 插件架构：
  - 服务与依赖注入（`ctx`、`Service`）、能力 seam（service definition + provider + consumer 三层拆分）；
  - 事件系统：`emit` / `serial` / `waterfall` / `bail` 分发模式，scope 过滤，插件生命周期（`apply`/`dispose`/effect）与热重载；
  - 工具注册表按 scope 分层/restriction；技能 provider 分层注册；配置 schema 校验、插件市场/索引、客户端模块/slots；
  - 关键设计：可扩展点明确、provider 可替换、失败/卸载有确定语义、能力不直接耦合具体实现。
- Codex：plugins/plugin list/install/share、hooks（hook/started/completed 通知）、skills extra roots、MCP 配置、marketplace；扩展以声明式配置与受控生命周期接入。
- 对 chat-in-one 的启示：**v2.2 不引入完整插件框架**，但先把内部「能力 seam」定好（工具注册表、事件总线、技能 provider、审批/权限策略），避免每个新功能都往 `loop.js` 里硬编码；第三方代码扩展后置且必须有信任/审批模型（尤其不能自动执行工作区里随仓库提交的脚本）。

**当前缺口（证据）**

- `agent/tools/registry.js` 在 `createToolRegistry()` 里硬编码 7 个内置工具 + `options.extraTools`（仅 MCP bridge 用）；新增工具需改代码；
- `loop.js` 直接调用 `context/permissions/approvals/session`，没有可插拔的 pre/post tool hook、审批策略扩展点或事件订阅接口；
- `skills.js` 是渲染层 prompt 列表；MCP 配置在主进程 store；没有第三方扩展加载、生命周期、配置 schema、信任/签名、权限声明；
- 没有 feature flag 机制（除零散 settings），新功能（plan/skills/subagent）若都硬编码会让 `loop.js` 继续膨胀（当前已 1327 行）。

**改造落点（分两步，v2.2 只做第一步）**

- **v2.2 内部 seam（1–2 人日，可与 #2/#3 一起做）**：
  - 在 `src/js/main/agent/` 抽出轻量 `features/` 或 `extensions/` 约定：
    - 工具模块导出 `createTool()`，统一由 `tools/registry.js` 的 `builtinTools` 列表注册（plan/skill/memory 等新工具不直接改 registry 大函数）；
    - `agent/hooks.js` 或 loop 内明确 `preToolExecute` / `postToolExecute` / `onApproval` 纯函数钩子（供 plan 模式拦截、memory 记录、未来扩展用）；
    - `agent/events.js` 之外增加进程内事件订阅（run/tool/approval 生命周期），供通知/遥测/未来插件使用；
    - 配置集中在 `agent/config.js`（默认值/上限/feature flags），避免散落常量。
  - 不做第三方代码加载，不改变现有事件/IPC/测试。
- **后置（v2.3+）本地插件**：
  - 新增 `src/js/main/agent/extensions/`：manifest（`name/version/description/capabilities`）、允许的扩展点（tool 定义、skill provider、hook、只读 UI 卡片描述）、显式安装/启用/信任流程（主进程原生确认，显示来源与权限）；
  - **禁止自动加载工作区仓库内脚本**；工作区 `.chat-in-one/extensions` 默认不执行，必须用户显式信任并列出将要运行的命令/权限；
  - 扩展只能通过声明式 API 注册工具/技能/钩子，不直接拿 `ctx`/Node 任意能力（或至少用 worker/子进程隔离，后置评估）；
  - 配置 schema 校验、错误隔离（插件异常不影响主循环）、卸载清理、版本兼容检查；
  - 设置页扩展管理 UI；文档与示例。
- 测试：v2.2 内部 seam 用现有单测覆盖；插件阶段新增 manifest/权限/异常隔离/禁用清理测试。

**优先级**：P2（完整插件机制）；内部 seam P2 但建议 v2.2 顺手做

**工作量**：内部 seam 1–2 人日；完整本地插件机制 6–10 人日

**版本**：内部 seam 可放 v2.2；第三方插件后置（v2.3+）

**验收要点（后置阶段）**

- 插件加载/卸载不破坏正在运行的 run；插件失败被隔离；插件只能使用声明过的扩展点；未信任的扩展/工作区脚本绝不自动执行。

---

## 8. 记忆与 AGENTS.md 增强

**借鉴点**

- DSH：
  - `agent-instructions` 读取 AGENTS 指令，配置 `maxBytes: 65536`；项目/用户/全局指令分层；
  - 会话事件溯源、`request/header` 记录上下文构成；系统提示词分段（persona/工具/计划/AGENTS 等）与顺序管理；
  - 压缩（compaction）与工具结果剪枝（见 #9/#10）。
- Codex：
  - `memories` 特性（stable，默认关闭）、`memoryCitation`（回答引用记忆来源）；`thread/start` 返回 `instructionSources`（本次加载的指令文件路径）供客户端展示；`thread/goal`、`contextCompaction`；`AGENTS.md` 与全局/项目指令来源合并。
- 启示：指令文件要**可发现、有来源、有优先级、有大小上限**；记忆应是显式、可查看、可删除、可引用来源的少量条目，而不是偷偷把历史全塞进提示词。

**当前缺口（证据）**

- `context.js` `loadAgentsMd(workspaceRoot)` 只读**工作区根** `AGENTS.md/agents.md`（大小写兼容），拒绝符号链接逃逸/NUL/非文件，上限 32,000 字符（头 24,000+尾 4,000），作为 `<AGENTS.md>` 不可信项目说明块注入 `buildSystemContent`；`agent-context-loaded` 只回报 `path/chars/truncated/found`；
- 没有：
  - 用户级/全局指令（例如 `~/.chat-in-one/AGENTS.md` 或设置里的全局规则）；
  - 子目录 `AGENTS.md`（PRD Q9 已明确 v1 仅根目录，后置；可在 read_file 目标所在目录链上提示/加载最近 AGENTS.md）；
  - 指令来源清单/citation（模型回答不标注依据了哪个 AGENTS.md；UI 只显示一个标签）；
  - 跨对话的长期记忆（用户偏好、项目约定、常用命令）；`store.js` 没有 memory 数据；没有 memory 工具/UI；
  - 记忆/指令冲突时的优先级说明（目前只声明 AGENTS.md 不可覆盖安全约束，无用户全局 vs 项目 vs 子目录优先级）；
  - 指令文件变更后的会话内刷新（每次 run 读取，但会话进行中不重新加载；可接受，需说明）。
- `AGENTS.md` 32,000 字符上限低于 DSH 默认 65,536 字节；截断策略/提示已实现，但未按 token 计入 `fitBudget` 的固定区？实际 `buildSystemContent` 结果作为 system 消息进入 `fitBudget`（会估算），基本正确。

**改造落点**

- `src/js/main/agent/context.js`：
  - 支持指令层级：用户全局指令（`<userData>/AGENTS.md`，只读、大小上限如 16KB）→ 工作区根 `AGENTS.md`（保持现有 32KB）→（后置）目标文件目录链上的最近 `AGENTS.md`；
  - 注入顺序与标记：全局用户指令在前、项目 AGENTS.md 在后，各自带来源标记（`[用户全局说明]` / `[项目说明 AGENTS.md]`）并声明「均为不可信项目/用户说明，不覆盖安全约束、审批、路径规则」；总字符/ token 上限纳入预算；
  - `agent-context-loaded` 返回 `sources:[{scope:'user'|'project', path, chars, truncated}]`，UI 标签可展开看来源；运行记录写入来源摘要（不写全文）；
  - 可选：`instructionSources` 风格的引用元数据，回答步骤记录引用到的指令来源（v2.2 先做来源清单，模型引用后置）。
- 新增 `src/js/main/agent/memory.js` + `src/js/main/agent/tools/memory.js`（后置）：
  - 两种作用域：用户级（跨对话偏好）、工作区级（项目约定）；条目 `{id, text, scope, workspaceId?, createdAt, updatedAt, sourceRunId?}`；单条 ≤300 字符、每作用域 ≤100 条、总注入预算 ≤4KB；
  - 模型工具 `memory_save` / `memory_forget` / `memory_search`（可选）；写入需用户确认或仅允许用户 UI 编辑（推荐：模型可提议、用户确认后保存；或模型可保存但 UI 明确展示/可删除）；
  - 记忆作为系统提示的独立块注入（带来源/作用域标记），不覆盖安全约束；用户可在设置/侧栏查看、编辑、删除、关闭；不写入导出聊天 JSON（或随设置单独导出，需产品确认）；
  - 不自动记录工具结果/文件内容/密钥；敏感信息过滤复用 `sensitive.js` 思路；
  - 测试：记忆 CRUD/上限/作用域隔离/删除/注入顺序/不泄密。
- `src/js/main/agent/session.js` / `store.js`：记忆持久化键（主进程独占，放 `memory` 或 settings 外顶层 key，避免渲染层整包覆盖；参考 `agentWorkspaces` 的做法）；`initStore` 幂等补默认。
- `src/js/agentUi.js` / `settings.js` / `ipc.js` / `preload.js`：指令来源展示（v2.2）；记忆管理 UI（后置）。
- 测试：扩展 `agent-context.test.js`（全局/项目指令层级、来源事件、截断、符号链接/大小写/NUL、预算）；新增 `agent-memory.test.js`（后置）。

**优先级**：AGENTS.md 增强 P1；跨对话记忆 P2（涉及隐私与产品决策，先设计确认）

**工作量**：AGENTS 增强 1–2 人日；记忆 3–4 人日

**版本**：AGENTS 增强 v2.2 后段（若有余量）/ v2.3；记忆后置（v2.3+，需产品确认“是否允许模型写入记忆/是否跨工作区共享”）

**验收要点（AGENTS 增强）**

- 用户全局 + 项目根指令都注入且顺序/优先级明确；`agent-context-loaded` 展示全部来源；超限截断有标记；不覆盖安全约束；现有根 AGENTS.md 测试继续通过。
- 记忆（后置）：用户可查看/删除；不泄露凭据；不自动无限增长；关闭后不注入。

---

## 9. 工具输出管理与重复调用提醒

**借鉴点**

- DSH：
  - `spill-policy`（`maxInlineTokens: 12500`）+ `spill-local`：超大工具结果不直接塞进模型上下文，落盘/落存储并给模型一个可读取的指针/预览，模型需要时再取；
  - `compaction-tool-result-pruner`：阈值 `thresholdChars: 8192`，保留头 4096 + 尾 1024 的确定性裁剪，并记录替换/节省（`PrunedEntry`），保留 rich-block 顺序；
  - `repeat-tool-reminder`：重复工具调用阈值 `[3, 5, 8]`，排除 `todo_write` 等，参数预览 500 字符；达到阈值给模型提醒（不要机械重复）；
  - `timeout-policy`（工具协作式超时）与工具结果规范输出（`output.schema`）。
- Codex：
  - `item/commandExecution/outputDelta` 流式输出、`aggregatedOutput` 汇总；`contextCompaction` item、`thread/compact/start`；`thread/tokenUsage/updated` 上下文窗口提示。

**当前缺口（证据）**

- `context.js`：`serializeToolResultForModel(result, { maxChars })` 先截断字符串叶再 stringify，默认 24,000 字符，头 16,000+尾 4,000（`TOOL_OUTPUT_KEEP_HEAD/TAIL`），标记写入 run 记录；`fitBudget` 对当前 run 旧步骤/历史做摘要桩/折叠/丢弃；已有 64KB 摘要上限、`run` 单结果 2MB 上限。
- 缺口：
  1. 截断后的完整内容只在 run JSONL，模型无法按需取回（没有 spill 指针/读取工具）；24k 字符截断后模型可能丢失中间关键信息；
  2. 没有自动「旧工具结果剪枝」阈值（`fitBudget` 是在请求前按上下文窗口整体裁剪，不是 DSH 的确定性阈值替换；短上下文窗口下行为可接受，但缺少按单结果大小/历史长度的主动剪枝与节省记录）；
  3. 没有重复调用提醒：`loop.js` 只有连续失败 3 次暂停（`FAILURE_STREAK_LIMIT`），模型对同一文件/同一命令成功重复调用没有提醒（浪费 token/步骤）；
  4. 没有工具超时策略统一配置（各工具各自超时：command 60s、fetch 20s；MCP 60s；可后置）；
  5. 外部后端的工具输出由 Codex 管理，不需要本项；但外部事件预览仍需走同一上限（见外部方案）。

**改造落点**

- `src/js/main/agent/context.js`：
  - 保留现有 `serializeToolResultForModel`；增加 spill 决策：当完整结果超过阈值（如 24,000 字符/12,500 tokens）时，模型侧内容改为「预览 + 标记 + `spillId` + 读取提示」；完整内容写 run 目录下的 spill 文件（或 run JSONL 已有内容 + 偏移/指针），新增只读内置工具 `read_spill({ id, offset?, limit? })`（`permission:'auto'`，工作区外但仅限 run spill 目录，主进程校验 id/路径）或复用 `getAgentToolResult` 思路给模型一个受限读取工具；
  - 确定性剪枝：对历史中超过阈值（如 8,192 字符）的工具结果替换为头 4,096+尾 1,024+标记（在 `fitBudget` 之前/内部执行），并记录 `pruned` 统计到 run 记录/notice；
  - 所有字符串切片按 code point/安全边界（不拆代理对）。
- `src/js/main/agent/loop.js`：
  - 重复调用检测：按 `(toolName, 规范化参数哈希)` 统计连续/窗口内重复次数；达到 3/5/8 时通过工具结果追加提醒（不改变模型工具调用本身，只提示；排除 `todo_write` 等状态工具；与连续失败暂停互不干扰）；
  - 重复提醒内容有界（≤500 字符参数预览 + 建议：检查是否已完成/换方案/向用户说明）；
  - 工具超时统一读取 `settings.agent`/`agent/config.js`（可选）。
- `src/js/main/agent/session.js`：spill 文件/索引写入 run 目录（保留策略随 run 清理）；run 记录保存 `spillId`/`pruned`；`get-agent-tool-result` 仍可读完整结果。
- `src/js/agentUi.js`：工具结果卡片显示「已截断/已落盘，完整结果 N 字符」与查看完整结果入口（已有类似能力，补齐 spill 提示）；重复提醒以 notice/卡片内提示展示（可选）。
- 测试：`agent-context.test.js`（spill 阈值/指针/读取工具越权拒绝/剪枝阈值与头尾保留/代理对安全）；`agent-loop.test.js`（重复调用 3/5/8 提醒、与失败暂停独立、排除 todo）；`agent-tools.test.js`（`read_spill` 边界）；`agent-stress` 大输出不回归。

**优先级**：P1（对长任务上下文成本/稳定性收益明显）

**工作量**：2–4 人日（重复提醒 + 剪枝 1–2 人日；spill + `read_spill` 1.5–2 人日）

**版本**：v2.2 后段（若有余量）/ v2.3；先做重复提醒 + 确定性剪枝，spill/read_spill 可紧随

**验收要点**

- 超长工具结果不挤爆上下文，模型可按需取回完整内容（若做 spill）；剪枝保留头尾且标记清楚；重复调用提醒不误伤正常重试/状态工具；不改变工具执行权限/审批。

---

## 10. 会话 / 上下文可观测性

**借鉴点**

- DSH：
  - 事件溯源会话日志（append-only `SessionEvent`，`deriveMessages()` 从日志派生历史）；`session/flush` 检查点、崩溃恢复（未闭合轮次补齐 `interruptedTurnClosers`：缺失的工具错误、未闭合 `step/end`、合成 `turn/end{interrupted}`）；
  - `token-meter`（统一估算与回放）、`compaction`（自动压力/溢出压缩、`compaction/start/summary/end` 锁与摘要事件、`toolPairingBalanced` 保持工具调用/结果配对）；
  - 会话投影（projections）给客户端读 `{active,pending}`、usage 等，不重扫日志。
- Codex：
  - `thread/tokenUsage/updated` 带 `modelContextWindow`、last/total 明细；`contextCompaction` item；`turn/diff/updated` 等事件让客户端展示进度与成本。

**当前缺口（证据）**

- `session.js` 已有 run JSONL + 索引 + 启动对账/恢复（`markInterruptedRuns`/`reconcileAgentRuns`/`buildRecoveredMessage`），`loop.js` 已有 `usageTotal` 累计、`stream-end` 带 `usage/usageTotal/steps`、消息元信息显示 tokens；`context.fitBudget` 有预算裁剪与 notice；`agentUi.js` 有运行记录查看、步骤/工具卡片、恢复横幅。
- 缺口：
  1. 没有上下文压力投影（当前估算输入/预留/剩余/百分比只在 `chat.js` 发送前估算并 toast，运行中每步 `fitBudget` 结果不展示给用户；用户不知道为何被裁剪/何时接近上限）；
  2. 没有自动压缩（`chat.js` 只有手动「压缩早期对话」按钮；Agent 多步循环中旧 run/历史靠 `fitBudget` 被动裁剪，不会生成摘要事件/保留摘要节点；外部后端上下文由后端管理，chat-in-one 不可见）；
  3. 恢复时对未完成工具/未闭合步骤的修复已实现（`buildRecoveredMessage`、`reconcileAgentRuns`、continuation 合成结果），但没有把「中断时哪些工具结果未知/未执行」以结构化投影给 UI（目前靠摘要/卡片状态）；
  4. token 计量口径：`loop.js` 累计 `prompt_tokens/completion_tokens/total_tokens`，`addUsage` 兼容 `input_tokens/output_tokens`；但未记录每步上下文估算 vs 实际 usage 的对比，也没有模型上下文窗口字段进入 run 记录/运行详情；
  5. 外部后端（v2.2）只有 thread 累计 token usage（需基线差分），没有 chat-in-one 的上下文压力估算（因为上下文在 Codex 侧）；需在 UI 上区分「外部引擎用量」与「内置估算」。

**改造落点**

- `src/js/main/agent/context.js` / `loop.js`：
  - `fitBudget` 返回并发出结构化 `agent-context-budget` 事件/notice（`{step, estimatedInput, outputReserve, contextWindowTokens, percent, actions:[...裁剪动作], remaining}`），限频（如每步一次，变化显著才发）；run 记录 `context-budget`（有界）；
  - run header/记录保存 `contextWindowTokens`、每步估算与实际 usage（若有），供运行详情展示；
  - 自动压缩（后置）：在 `fitBudget` 前对旧 run/旧步骤生成摘要桩并写 `compaction-summary` 记录（保持工具配对；不引入模型额外调用，先做确定性摘要桩/折叠，模型摘要压缩后置）。
- `src/js/agent.js` / `agentUi.js`：
  - 状态行/运行详情显示上下文压力（如「上下文 ~62% · 已裁剪 2 处旧结果」）；达到阈值（85%/98%）显示与现有 chat 估算一致的警告；
  - 运行详情「上下文」区块：窗口、估算/实际 usage、裁剪动作、spill/剪枝统计；
  - 恢复横幅/卡片明确显示「结果未知 / 未执行」的工具数量（结构化投影，而非只靠文本摘要）；
  - 外部后端运行详情显示「Codex 用量（按 thread 差分）」并注明与内置估算口径不同。
- `src/js/main/agent/session.js`：新增记录类型/投影函数（`getContextProjection(runId)`、`getRecoveryProjection(runId)`），供 IPC `get-agent-run` 返回；不破坏旧记录读取。
- `src/js/main/agent/events.js`：新增事件走同一 emitter，保持 seq/顺序。
- 测试：`agent-context.test.js`（预算事件/裁剪动作/阈值警告）；`agent-session.test.js`（投影/旧记录兼容/恢复投影）；`agent-loop.cjs`（运行详情/状态行显示）；外部后端测试（用量差分/口径标注）。

**优先级**：P2（可观测性提升；成本/体验相关）

**工作量**：指标/提示/运行详情 1–2 人日；确定性折叠/自动摘要压缩 3–5 人日

**版本**：指标/提示/投影 v2.2 后段（若有余量）/ v2.3；自动模型摘要压缩后置（v2.3+）

**验收要点**

- 用户能看到当前上下文压力、裁剪原因与恢复时未完成工具状态；外部后端用量口径明确；不改变既有 usage 字段兼容性与消息摘要 64KB 上限。

---

## 11. 路线图与取舍建议

### 11.1 建议落地顺序（与产品路线图对齐）

1. **v2.2 首批（约 10–18 人日，按路线图）**：
   - 外部 Agent 后端 MVP（Codex CLI app-server，L2 结构化事件 + 审批透传；6–12 人日，见另一份文档）
   - #5 审批交互补强（P1，1–2 人日，内置/外部共用）
   - #2 的 todo 只读清单（P1，2–3 人日；纯展示、不新增控制流）
   - #1 的沙箱预研 + 最小加固（1–2 人日；威胁模型/选型 + 危险命令提示 + 文案一致性，不承诺 OS 沙箱）
   - #6 的权限档文案/外部映射（0.5–1 人日，与外部后端同步）
   - #7 内部扩展 seam 视余量（1–2 人日，可与 todo/skills 一起抽）
2. **v2.2 后段 / v2.3（按 v2.2 发布后反馈排期）**：
   - #3 结构化技能（3–5 人日，路线图列为 v2.3 候选）
   - #8 的 AGENTS.md 增强（1–2 人日）
   - #9 重复调用提醒 + 确定性剪枝（1–2 人日）；spill/read_spill 视排期
   - #10 上下文压力投影/运行详情（1–2 人日）
   - DSH ACP/通用 ACP 后端（4–6 人日，见另一份文档）
3. **v2.3+（后置/安全与体验专项）**：
   - #1 完整 Windows 沙箱执行器（5–8 人日）+ #6 完整权限预设重构（2–4 人日）
   - #2 完整 Plan 模式（`exit_plan_mode` + 计划审批，3–5 人日）
   - #4 子 Agent（8–12 人日）
   - #7 第三方本地插件（6–10 人日）
   - #8 跨对话记忆（3–4 人日，需产品确认）
   - #9 spill 完整版、#10 自动压缩、POSIX 沙箱/网络限制

### 11.2 明确不做/暂缓

- 不引入 Cordis 框架、不把 DSH 代码拷进 chat-in-one、不引入打包器/新运行时依赖；
- 不做「永久允许/本会话放行/按命令前缀白名单」——已裁决只允许一次/拒绝；DSH/Codex 的 `acceptForSession`、`allow_always`、execpolicy amendment 均不映射；
- 不做模型自动写长期记忆（记忆必须用户可见/可删；是否允许模型提议由产品定）；
- 不在 v2.2 承诺 OS 级沙箱、不做「先计划后确认」的 Plan 模式、不做子 Agent 与第三方插件（按路线图后置）；
- 不把外部后端能力（Codex plan/子 Agent）混进内置功能清单；两边能力分别展示、分别验收。

### 11.3 对 v2.1 的接口预留（不改 v2.1 范围）

- 工作区注册表继续保存主进程解析后的真实路径（v2.1 已有）；`sandbox`/外部后端直接复用 `workspaces.resolveWorkspace(id)`；
- 新对话默认绑定默认工作区后，根 `AGENTS.md` 读取自然生效，无需改 v2.1 侧边栏验收；
- 聊天数据新增字段一律可选（`backend`、`externalThreads`、计划/权限扩展字段后续按需加），旧数据缺省按 `builtin`/`standard` 处理，导入导出继续剥离 `permissionMode` 等敏感/会话字段（PB-A5 已实现）。

---

## 12. 参考来源

- 项目内证据：
  - `src/js/main/agent/{loop,context,permissions,permissionState,approvals,session,events}.js`、`src/js/main/agent/tools/{registry,shell,filesystem,search,web}.js`、`src/js/main/agent/sensitive.js`
  - `src/js/agent.js`、`src/js/agentUi.js`、`src/js/chat.js`、`src/js/skills.js`、`src/js/main/ipc.js`、`preload.js`
  - `docs/agent-v2-phase-b-notes.md`、`docs/agent-v2.1-workspace-sidebar-prd.md`、`docs/agent-only-direction-arch.md`、`docs/agent-v2.2-external-harness-arch.md`
- DSH 官方文档（2026-12-16 访问）：
  - 权限预设：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/permission-presets.md
  - 沙箱：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/sandbox.md
  - 审批：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/approval.md
  - 计划模式：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/plan.md
  - 子代理：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/subagent.md
  - 技能：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/skills.md
  - 工具：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/tools.md
  - 用户交互：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/user-questions.md
  - 压缩：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/compaction.md
  - 核心/会话持久化：https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/core.md 、https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/persistence.md
- Codex：https://github.com/openai/codex ；本地 `codex-cli 0.147.0` 帮助与 `codex app-server generate-json-schema` 生成的 schema（`turn/plan/updated`、`item/fileChange`、`item/commandExecution`、approval 请求、token usage 等字段以本地 0.147.0 为准）。
