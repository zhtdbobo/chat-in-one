## chat-in-one 桌面客户端

一个以 Agent 为核心的本地桌面客户端：支持多家大模型服务商、OpenAI 兼容协议、内置本地工具、MCP 工具和技能系统，基于 Electron + 原生 JS 实现。

当前版本：`v2.6.6`（Windows x64）；变更说明见 [docs/release-notes-agent-v2.6.6.md](docs/release-notes-agent-v2.6.6.md)。

### v2.6.6 更新

- **主循环默认不限步数（对齐 DSH / Codex）**：默认 `maxSteps` 由 20 改为 `0`（不限步数，跑到模型自己完成回答为止），可配置 `0–500`；子 Agent 步数预算独立保留。
- **审批弹窗大幅减少**：纯只读命令（查日期、列目录、读文件、只读 git 等，拒绝管道/重定向/拼接）在标准档自动执行；审批卡片新增「本次对话不再询问」（按对话内存记住同类工具，含 MCP）；切换对话各自保留权限档不再退回标准；保留只读档拦截、工作区变更/重载清空授权等安全边界。
- **会话统计与子智能体设置**：输入框下方新增 DSH 风格统计胶囊条与「会话统计」弹层（模型/工具用时、TTFT、TPS、Token、缓存命中率、上下文占比、子 Agent 数）；设置新增「子智能体」独立标签页，输入框权限旁新增子智能体一键开关。
- **界面与输入框升级**：侧边栏改紧凑 `+ / ▾` 工作区菜单（支持当前对话加入别的文件夹），导出/导入与「关于」移入设置；输入框支持拖入/粘贴文件、图片、本地路径并自动配图标；执行过程改简洁行并内嵌「运行详情」，思考块默认折叠为一行摘要。
- **修复与提速**：修复模型误标 `tools:false` 导致的黄条误报；DSH ACP 外部引擎自动使用 DSH 配置或已登录账号模型；检查更新改 gh-proxy 镜像 `latest.yml` 秒级预检，修复超时回退拿到卡死旧 Promise 的缺陷；修复设置页标签嵌套导致的标签空白与「关于」版本号不显示问题。

### v2.6.0 更新

- **内置专家角色库（替换自定义搭档管理）**：内置开源 `msitarzewski/agency-agents`（MIT License）18 个分类共 269 个角色，全部配中文名与中文简介；左侧「专家角色」独立页面按卡片开关按需启用（默认启用 5 个常用研发角色），顶栏角色下拉只列出已启用角色并绑定当前对话；卡片「预览提示词」支持查看/复制完整提示词与一键启用使用；「更新角色库」在线拉上游最新版（官方源失败自动切 `gh-proxy.com` 加速源，本地缓存跨重启保留）。
- **DSH 风格弹窗与界面简化**：设置/专家角色/关于改为居中圆角弹窗 + 半透明遮罩（点遮罩或 Esc 可关）；权限选择移到输入框下方；删除冗余副标题、横排搭档胶囊与底部重复的「添加工作区」行；未配置外部引擎时顶栏「内置 Agent」徽章为纯状态标签（点击不误弹警告）。
- **MCP 全局生效**：右上角按对话 MCP 选择器移除，设置里已启用的 MCP 服务器自动对所有内置对话生效（MCP 工具每次调用仍弹审批，安全规则不变）。
- **外部引擎自动检测本机**：设置 → 外部引擎新增「自动检测本机引擎」，一键扫描 PATH 与常见安装目录找到 Codex CLI 和 DSH，校验 `--version` 后填入主进程路径（不自动启用、不向界面暴露路径）。
- **网络与沙箱修复**：`fetch_url` 遇到代理 fake-ip（`198.18.x.x`）自动回退走系统 HTTP 代理（回环与显式私网 IP 仍严格拒绝）；修复打包后沙箱 helper 因 `.cs` 在 `app.asar` 内导致的 `CS2001` 编译失败与中文 GBK 乱码。

### v2.5.0 更新

- **Skills 渐进披露（默认开启）**：按优先级发现技能目录 `<workspace>/.chat-in-one/skills` > `<workspace>/.agents/skills` > `<userData>/skills` > `<appPath>/resources/skills`；支持 `<name>/SKILL.md` 与 `<name>.md`，frontmatter 支持 `name`/`description`/`whenToUse`/`disable-model-invocation`/`user-invocable`。系统提示只注入技能目录（`- name: description`，≤50 条 / ≤8KB），模型调用 `skill({name})` 时才加载正文（≤64KB，`<skill_content>` 不可信数据边界）；不执行脚本；realpath 路径逃逸拒绝（`skill_path_escape`）；成功加载写 `skill-loaded` 记录；工作区技能发现时发 `project_skills_loaded` 提示。设置页新增「技能」页签（来源徽标/描述/模型可调用/启用开关/刷新/旧搭子只读区）；`settings.agent.skills={enabled:true,disabled:[]}`，旧 `settings.skills` 搭子原样保留。
- **工具输出管理**：工具结果 >24,000 字符落盘 `<runsDir>/spill/<runId>/sp-N.txt`（≤2MB），模型视图改为 `_spilled`/`spillId`/`preview`/`hint`；新增只读工具 `read_spill({id,offset?,limit?})`（只读当前 run，`limit` 默认 4000/上限 8000，跨 run 统一 `invalid_spill_id`）；旧工具结果 >8,192 字符在后续步骤被确定性剪枝为头 4,096 + 尾 1,024 + 标记（最新一步不剪、代理对安全、run 记录仍完整）；同工具同参数重复调用在 3/5/8 次各提醒一次（排除 `todo_write`/`list_agents`/`send_message`/`interrupt_agent`/`skill`，只提醒不拦截）；写 `spill`/`pruned` 记录，spill 随 run/对话清理；工具卡显示 spill/pruned/repeat 徽标与「查看完整结果」。
- **上下文压力可视化**：新增 `agent-context-budget` 事件（限频：首步 / percent 差 ≥2 / actions 变化 / 窗口变化 / unknownWindow 变化）与 `context-budget` 记录；状态行显示「上下文 ~N% · 已裁剪 M 处旧结果」/未知窗口；运行详情新增「上下文」区块；85%/98% 阈值每 run 各警告一次；外部引擎显示「Codex 用量（thread 差分）」口径；`fitBudget` 裁剪结果与 v2.4.0 完全一致（26/26 快照），不做自动摘要压缩。
- **v2.4 遗留清理**：新增 `settings.agent.subagents.maxSubagentsPerRun`（1–8，默认 4，设置页子智能体第 6 字段）；V24-4..V24-8 修复（预算池接入生产释放、`resolveNode` 去全局回退、`steerQueue` 上限 16 条/32KB + `releaseRoot`、`spawn` try/finally、子审批工作区缓存按 `${parentRequestId}|${subagentId}`）；UI L-01..L-03 修复；子 run `max_steps` 发 `agent-limit{scope:'subagent'}`。
- **安全评审 v2.5 修复**：Go（0 阻断 / 2 应修 / 5 建议）；V25-1..V25-7 全部已修（技能符号链接逃逸/发现失败提示、子 run `read_spill` schema 去重与 token 估算、代理对安全 `eof`、跨 run spill 错误码统一 `invalid_spill_id`、子审批工作区缓存跨对话串键、项目技能加载提示、spill 清理接入与技能缓存轻量校验）。
- **UI 走查**：通过；11 项 UI/UX 缺陷（0 高 / 2 中 / 9 低）已修 9 项，U-10（下载按钮无 IPC 时 disabled）、U-11（数字字段原生 min/max 校验先于自定义中文校验）低优先未修。
- **Gitee 与更新通道**：Gitee 仍只镜像代码与 tag（不建 Gitee Release、不传安装包）；客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载。

### v2.4.0 更新

- **子智能体（默认关闭）**：设置 → 通用 → 子智能体新增开关与 5 字段（开关、最大并发默认 2/可配 1–4、最大深度默认 1/可配 1–2、子步数上限默认 12/1–50、子工具调用上限默认 60/1–200）；关闭时无委派工具、无子 Agent 事件/UI，行为与 v2.3.0 一致。
- **4 个委派工具**：`subagent`（启动子 Agent）、`list_agents`、`send_message`、`interrupt_agent`；仅开关打开、内置引擎、非 `noTools` 且 `depth < maxDepth` 时注入；外部引擎（Codex/DSH）不注入。`subagent` 需审批（展示名称、任务摘要、请求档位、预计预算、工作区）；拒绝不建子 run。
- **权限收紧矩阵**：子有效档位 = `stricter(父, 请求)`，**full-auto 永不继承、子上限 standard**；父 full-auto 下子最高 standard 并带 `permissionTightened:true`；父 readonly 请求 standard 收紧为 readonly；子 run 内写/命令/MCP 仍受子档位约束。只读父下 `subagent`/`interrupt_agent` 仍弹一次启动/中断审批（V24-1 口径），子内 ask 工具仍拒绝。
- **工作区与边界**：子 run 继承父工作区（`fork:false`，渲染层/模型传入的路径被忽略），子路径工具仍受工作区包含校验；子不读父对话历史；子结果有界（`output` ≤8000 字、`diagnostic` ≤4096 字节脱敏、`outputSchema` 校验失败语义）。
- **嵌套 UI 卡片**：子 Agent 卡片 9 态（pending/running/awaiting_approval/completed/failed/cancelled/budget_exceeded/max_steps/error），运行中实时更新；父状态行「正在等待子 Agent（N/M 运行中）」；审批卡子 Agent 来源行；run 记录查看器子区块；历史还原（`message.agent.subagents`，无动画）；「收起全部」覆盖子卡片；子 run 不生成独立对话消息。
- **预算与观测**：父子共享预算池（步数/工具调用/token；子 token 默认父剩余 50%）；并发 2（1–4）、深度 1（1–2）、**单根累计子 Agent 上限 4（硬编码未配置化）**、子 12 步、60 工具调用；超限 `budget_exceeded`/`concurrency_limit`/`depth_limit`/`subagent_limit`；父子取消（父停止先取消全部子、挂起审批取消）；重启对账（父子 `interrupted`、子 `parent_interrupted`、`subagent_not_continuable`）；父 `usageTotal` 含子用量且不重复。
- **安全评审 v2.4**：Go（0 阻断 / 1 应修 / 7 建议）；V24-1 按口径/注释处理（保留只读档可委派只读子任务）；V24-2、V24-3 已修；V24-4..V24-8 未修（遗留）。
- **数据兼容**：`schemaVersion` 仍为 2；旧 chats / run 记录 / 导出可读、旧字段不删、新增字段只增不改；关闭开关回到 v2.3.0 行为；旧 run header 缺 `parentRunId`/`rootRunId`/`depth` 时读侧兜底。
- **Gitee 与更新通道**：Gitee 仍只镜像代码与 tag（不建 Gitee Release、不传安装包）；客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载。
- **同时带入的 v2.3 补充提交（v2.3.0 安装包之后完成，本版首次进入安装包）**：
  - **MCP 跨 run 连接复用**：新增 `src/js/main/mcp/pool.js` 连接池（按 `serverId` 跨 run 复用、空闲 TTL 5 分钟、配置变更关旧建新、断线重连指数退避 500ms→30s 最多 10 次、`tools/list_changed` 50ms 防抖后原子刷新工具列表）；`mcpClient.getMcpTools` 走池，`cleanupMcpClients` 退出时 `closeAll`。
  - **M3 模型接入进阶**：推理等级（`llm/reasoning.js`，按模型声明 `reasoningEfforts` 构造 `reasoning_effort`/deepseek `thinking`，非法等级网络 I/O 前 `UNSUPPORTED_REASONING_EFFORT`）、compat 开关（`maxTokensField`/`systemRole`/`requiresReasoningContentOnAssistantMessages`/`requiresToolResultName`/`requiresAssistantAfterToolResult`/`requiresNonNullAssistantContent`/`requiresThinkingAsText`/`supportsStrictTools`/`thinkingFormat`，provider 级与模型级合并）、协议感知发现（`llm/discovery.js`，4 MiB 上限、`MISSING_CREDENTIAL`、结构化 `test-provider-connection`）、错误卡片（中文摘要 + code + requestId +「复制诊断信息」）。
  - **沙箱 S4 收尾 + 安全建议 G1–G6**：`helperAvailability()` 区分 `prepared`/`compilable` 并如实上报 `enforcement:'none'`；拒绝签名行首锚定；`cleanupWorkspaceSandbox` 接到 `removeWorkspace`、`sweepWorkspaceSandboxes` 接到 `before-quit`；`redactSecrets` 支持 `minLength`；acpAdapter 标题截断；外部审批去掉 `reject_always` 回退。
  - **`[hidden]` CSS 修复**：`base.css` 增加 `[hidden] { display: none !important; }`，修复 4 个带 `hidden` 属性却因类选择器 `display:flex/inline-flex` 一直显示的提示条（外部引擎失败/不可用提示、后端徽标、MCP 控件）。

### v2.3.0 更新

- **模型接入层核心（M1）**：新增 `src/js/main/llm/`（`errors.js`、`retry.js`、`capabilities.js`、`adapters/registry.js`、`adapters/openaiCompletions.js`）——协议适配器从 `network.js`/`modelTransport.js`/`providerCompat.js` 抽出，行为与 v2.2.0 等价；主进程模型元数据（上下文窗口、最大输出、输入模态、推理等级、compat、能力）为权威，欠声明优先（缺省 `text`、不默认 tools）；统一错误码（AUTH/RATE_LIMIT/SERVER/TIMEOUT/CONTEXT_WINDOW_EXCEEDED 等）与诊断字段；步骤级重试（默认 2 次、0–5 可配 `llmRetryMax`，500ms 指数上限 10s、`Retry-After` 优先、可取消、与降级阶梯共享单步总尝试 ≤5，写 `retry` 记录 + `provider_retry` notice）；空响应不再当成功（`EMPTY_RESPONSE` 可重试）；设置页模型元数据可编辑、Agent 设置新增「模型请求重试次数」。
- **MCP v2.2 核心（M2）**：schema v2（`transport` stdio/streamable-http、`url`、`headers`、`env`、超时字段）；Streamable HTTP + `guardedFetch`（同源重定向 ≤5 跳、跨源重定向拒绝且不转发 Authorization）；`mcpCredentials` 主进程独占 + safeStorage 加密 + `${credential:NAME}` 引用解析（缺失 → `waiting-credentials` 不 spawn；凭据只写不读）；`env`/`headers` 只接受凭据引用（明文拒绝，旧明文丢弃）；结构化 `MCP_*` 错误码、超时 60s/30s/5s、单服务器失败隔离、状态五态（未测试/可用/不可用/已禁用/等待凭据）。
- **完整沙箱执行器（M4）**：新增 `src/js/main/agent/sandbox.js` 与 Windows 受限令牌 + Low IL + ACL 后端 `sandbox/winAcl.js` + helper `sandbox/helper/windows-acl-run.cs`；`run_command` 经 `confine()` 执行；权限预设 readonly→read-only+never、standard→workspace-write+on-request、full-auto→workspace-write+never、`danger-full-access` 需显式确认；`SANDBOX_UNAVAILABLE` fail-closed（无 helper 不 spawn）；`sandbox_denied` 与 `runner_error` 区分；run 记录带 `sandboxMode`/`enforcement`/`sandboxBackend`/`sandboxUnenforced`。**Windows 后端固定 `enforcement:'partial'` + `unenforced:['network','read']`：仅限制工作区写入，读取与网络不受限，不是完整沙箱**；S4 收尾与 G1–G6 已在 v2.4.0 带入（见上）。
- **通用 ACP + DSH 后端（M5）**：新增 `external/acpClient.js` 与 `acpAdapter.js`；外部引擎列表新增 **DSH (ACP)**（`dsh-acp`，L1、`permissionModes:['readonly']`、无 token delta）；`session/update` 映射文本/思考/工具卡/usage，`session/request_permission` 走现有审批弹窗（只回 allow-once/reject-once；readonly 自动拒绝；缺 allow_once 选项 fail-closed）；真实 `dsh 0.3.0-rc.2` 的 initialize/session/new/close 冒烟通过。
- **安全评审 v2.3 修复**：Go（0 阻断 / 4 应修 / 7 建议）；4 应修已修（V23-1 打包版 helper 环境变量门禁 + manifest sha256、V23-2 read-only 文案改「工作区写入被拒绝」、V23-3 inBand `providerMessage` 脱敏、V23-4 safeStorage 不可用时 MCP 凭据 fail-closed）；建议 G1–G6 已在 v2.4.0 带入修复，G7（protocol 白名单未扩）仅记录。
- **UI 走查修复**：7 个 UI 缺陷（0 高/3 中/4 低），U-01~U-04 已修（full-auto 文案、元数据默认等级下拉、外部审批 impact、model-meta 样式）；L-01~L-03 未改。
- **Gitee 与更新通道**：Gitee 仍只镜像代码与 tag（不建 Gitee Release、不传安装包）；客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载。

### v2.2.0 更新

- **可选外部 Agent 后端（Codex CLI，L2，实验性）**：对话头部引擎徽标可在「自带 Agent」与「Codex」间切换（默认自带 Agent，无全局默认开关）；空对话直接切，有消息时二次确认（历史步骤保留可见，Codex 不继承之前上下文）；运行中不可切。外部引擎由主进程解析工作区真实路径作为 cwd，渲染层不传路径；外部子进程用最小环境变量，不继承 API Key/MCP/技能/system prompt；不自动下载/安装引擎。设置页新增「外部引擎」配置区（可用性/版本探测、测试连接）。
- **外部引擎 L2 结构化事件与审批桥**：Codex 的命令/文件变更/MCP/搜索/动态工具事件映射到现有时间线与 run 记录（工具卡、输出预览、退出码、diff、usage 差分）；Codex 的命令与文件变更审批透传到现有审批弹窗（仍只有「允许一次 / 拒绝」，只回 `accept`/`decline`/`cancel`，无会话级/永久授权）；不支持的服务端请求 fail-closed（`-32601` + notice）；文件变更详情 2 秒内拿不到则不弹卡、自动拒绝并提示；外部失败不静默切回自带 Agent，用户可手动「改用自带 Agent 重试」（不自动重发）；外部 run 不支持恢复/继续执行（`external_continue_unsupported`）。
- **外部引擎权限：仅开放只读（standard 不开放）**：`permissionModes: ['readonly']`；请求 `standard`/`full-auto` 会被降为只读并发 `external_mode_downgraded`/`external_full_auto_unsupported` 提示，UI 置灰标「待验证」。原因：真实 Codex 0.147.0 冒烟（`docs/agent-v2.2-standard-smoke-report.md`）显示用户 `[windows] sandbox = "elevated"` 配置下普通写命令被沙箱直接拒绝且不弹审批、联网不触发审批，未达「写/命令必弹卡」的开放门槛；冒烟中模型输出由本机桩产生（中转站 403 无额度），真实模型质量未验证。外部引擎的沙箱不是读取隔离，工作区边界对外部引擎不是硬保证（UI 明示）。
- **todo 只读步骤清单（内置 Agent）**：新增内置工具 `todo_write`（`auto`/`read`/`mutating:false`，1–12 条，每项 ≤200 字，最多 1 条 `in_progress`，`explanation` ≤500 字）；时间线渲染为可折叠清单（完成项划线、>8 条默认折叠），同 run 实时更新、随消息落盘、重载可还原；纯展示，不阻塞、不触发审批、不改变步骤/权限/工具调度；外部引擎 run 不提供该工具。
- **审批交互打磨**：内置 ask 工具可带可选 `purpose`（≤120 字），审批卡显示「为什么需要这一步」（模型未给时标注「（根据工具与目标推断）」）；命令动作摘要标签（读取/搜索/构建/测试/写入/网络等，纯展示）；拒绝可附 `feedback`（≤500 字，清洗控制字符），进入工具错误文案与审批记录，决定类型仍只有「允许一次 / 拒绝」；「此操作每次都会单独询问、不会记住为会话或永久授权」提示；失败重试说明与 `retry_after_failure` notice；外部审批卡显示引擎徽标与差异说明；历史「收起全部」同时收起 todo 面板。
- **命令沙箱最小加固（W109）**：新增纯函数 `classifyCommandRisk` 对五类危险命令（递归删除、下载并执行、修改系统、凭据路径、网络工具）做启发式**风险标注**并写入审批卡 `riskTags`/`impact`（命中不拦截、未命中不代表安全，不是沙箱）；`run_command` 审批卡显示超时字段；`AGENT_GUIDANCE` 补充「run_command 不是沙箱」；run header/索引/摘要/事件恒写 `sandboxMode:'none'`、`enforcement:'none'`（旧记录归一为 `none`）；环境变量最小白名单与只读强校验保持。
- **UI 走查修复**：修复 6 个 UI 缺陷（todo 面板/徽标边框变量未定义、深色主题反馈输入框白底黑字、purpose/reason 重复、折叠 details 焦点环、权限档一句话说明随档位动态更新 + `aria-live`、风险标签样式）；8 个低优先/规格偏差项未改（记录在 `docs/reviews/ui-v2.2-review.md`）。
- **Gitee 与更新通道**：Gitee 只镜像代码与 tag（`mirror` job 对 push 镜像代码与 tag，3 次重试），release job 只推送 tag，**不创建 Gitee Release、不上传安装包**（Gitee 附件上限 100 MB）；**客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**。

### v2.1.1 更新

- **凭据与 provider 配置契约加固**：provider 保存/读取按字段白名单（`id`、`name`、`endpoint`、`apiKey`、`protocol`、`allModels`、`visibleModels`、`models`、`compat`、`defaults`），未知字段丢弃；`protocol` 仅接受 `openai-completions`；`name` 1–80 字无控制字符；重复 id 拒绝；已有 provider id 不可改名（`provider_id_immutable`）。
- **`apiKeyEnv` 移除**：渲染层提交 `apiKeyEnv` 一律拒绝（`api_key_env_forbidden`），主进程环境变量密钥后备已移除；`get-settings` 不返回 `apiKeyEnv` 且 `hasKey` 只看已存 key；导入忽略/删除 `apiKeyEnv`。曾用 `apiKeyEnv` 的服务商需在设置页重新填写 API Key。
- **端点与密钥**：改 endpoint host 必须重新输入明文 key（`__MASKED__`/空串/省略 key 不能绕过）；同源 `__MASKED__` 恢复 key 保持；导出服务商配置默认**不含明文 `apiKey`**（白名单输出）；导入忽略 `apiKey`/`apiKeyEnv`。
- **错误脱敏**：`test-provider-connection` / `summarize-chat` / `fetch-provider-models` / `modelTransport` / Agent `stream-error` 与 run JSONL 的报错先对明文、URL 编码、URLSearchParams、JSON 转义变体脱敏再截断，不再回显密钥。
- **MCP 可用性**：设置页「MCP 服务器」可编辑管理（列表、添加/编辑、删除、启用开关、测试连接）；主进程新增 `list/save/delete/set-enabled/probe/test-mcp-server` 受信任 IPC 与 `mcp/schema.js`、`mcp/manager.js`、`mcp/probe.js`。
- **MCP 本地命令原生确认（非沙箱）**：保存/编辑、首次启用、**所有探活（草稿/禁用/已启用）** 都必须先经原生确认框，展示完整 `command`/`args`/`cwd` 并明示「本地命令将以你的用户权限运行，不经沙箱」，默认按钮取消，无跳过开关；取消不落盘、不 spawn。MCP 服务器是本地命令，配置/启用等同于授权其以当前用户权限运行。
- **MCP 校验与探活**：`serverName` `[A-Za-z0-9_-]{1,32}` 唯一（旧数据同名去重修复）；`command`/`cwd`/`args` 拒绝控制字符与 U+2028/U+2029；`cwd` 必须为存在的绝对目录；草稿探活仅内存不落盘、12s 超时/5s 关闭预算、仅返回工具名；编辑态表单「测试连接」测当前未保存草稿；运行时状态仅内存（重启回未测试）。
- **按对话 MCP 多选选择器**：聊天头部新增 MCP 按钮/菜单（`#agent-mcp-control`、计数徽标），仅列出已启用服务器、默认不全选；勾选写 `chat.mcpServerIds`；无可用服务器显示空态；删除/禁用服务器会清除所有对话里的引用；旧对比会话隐藏。
- **MCP 稳定性与输出限长**：跨服务器同名工具保留（命名空间 `mcp__<serverName>__<tool>` 区分）；单服务器连接失败按服务器隔离并提示 `mcp_server_unavailable`，其余服务器继续；审批/事件/run 记录的 `displayArgs` 限长 4000 字符，`structuredContent` 2MB 上限；`mcpToolPolicy` 死字段清理；`save-settings` 忽略 `mcpServers`（只走专用 MCP IPC）。
- **安全评审 v2.1.1 修复**：2 阻断（V211-B1 探活全路径原生确认、V211-B2 apiKeyEnv 禁用与换 host 清 key 不可绕过）+ 4 应修（V211-A1 控制字符/cwd 校验与传递、A2 探活关闭预算、A3 provider id 不可变、A4 先脱敏后截断与 Agent 主链路脱敏）+ 建议项 S1–S4/R1–R3；验收 3 个低优先缺陷修复（32 字符同名 serverName 去重、空白新服务器 id、编辑态测试连接）；UI 走查 M-01~M-06 修复。

### v2.1.0 更新

- **工作区化侧边栏**：侧边栏按工作区分组（默认工作区置顶；其它工作区按最近对话活动排序），每组有折叠箭头、组内「+」新对话与「⋯」菜单（重命名、移除）；删除顶部全局「新对话」按钮；「+ 添加工作区」选择目录后立即在该工作区新建并打开对话；组内「+」在已有空白对话时复用，不重复创建。
- **默认工作区**：主进程启动时幂等创建固定 id 为 `ws-default` 的「默认工作区」（目录默认 `文档\chat-in-one\workspace`，失败回退 `userData\workspace`），置顶显示、不可移除、可重命名；新对话默认绑定默认工作区（`Ctrl+N` 同理）。
- **对话必属于一个工作区**：新对话不再出现「不选工作区 · 仅对话（不用工具）」第一屏入口，新建一律带 `workspaceId` 进入 Agent 循环；旧对话（无 workspaceId / 旧 workspaceSkipped / 失效 workspaceId）归入底部「未选择工作区」分组，打开可一键「使用默认工作区」或选择其他工作区；旧 workspaceSkipped 对话可继续「仅对话（不用工具）」。
- **旧对比记录（只读）**分组置底：只读分栏可看可导出，不能发送、无「+」。
- **直答入口退场**：按次「直答（不用工具）」入口与协议删除（发送按钮下拉、`Alt+Enter`、`direct:true` 分流、`message.direct` 徽标、`stream.js` 的 `handleDirectAnswerRequest`）；所有发送一律走 Agent 循环（伪造的 `direct:true` 也被忽略按 Agent 执行）。旧直答消息按普通助手文本渲染。
- **工作区管理**：新增「添加工作区」→ 立即新对话；工作区可重命名（1–40 字）与移除（仅从列表移除、不删磁盘；其对话归「未选择工作区」、权限档重置为标准；运行中/默认工作区不可移除）；`Ctrl+N` 在当前对话工作区新建（旧对比/无对话用默认工作区）。
- **续跑防护**：`continuation_workspace_changed` —— 旧 run 的工作区快照（id+规范化路径）与当前工作区不一致时，不重跑任何未完成的只读工具，以「未执行/结果未知」回填并提示。
- **安全修复**：V21-A1（无 chat/无工作区时 `request-agent-permission-mode` 不再跳过校验）、V21-A2（续跑工作区比较完整快照）、V21-A3（移除工作区先清权限、两次写 store 可回滚）；V21-S2/S3 及 UI 走查 U-04~U-09 修复。

### v2.0.0 更新

> 历史版本记录：其中「按次直答」「工作区第一屏」已在 v2.1.0 移除，以 v2.1.0 说明为准。

- **默认唯一 Agent 路径**：移除「聊天 / Agent」模式开关，新对话直接进入 Agent 模式（先选工作区，或选「不选工作区 · 仅对话（不用工具）」）；旧会话的 `chat.mode` 只读兼容、不再参与分发。
- **按次直答（不用工具）**：发送按钮下拉「直答（不用工具）」或 `Alt+Enter`，单轮请求、不带工具定义、不写运行记录、无步骤卡与审批，消息带「直答」徽标；不是常驻模式。
- **三档权限**：只读 / 标准（默认）/ 全自动（仅本会话）。只读档下写文件、编辑文件、运行命令与 MCP 工具直接拒绝（不弹审批）；标准档保持写/改/命令与 MCP 逐次审批；全自动需先选工作区、经主进程二次确认并显示顶部常驻警示条，授权与当前对话的工作区绑定，切换对话、更换/移除工作区、重启/重载后恢复标准，且只跳过内置写/改/命令的人审，MCP 工具仍需审批。
- **工作区第一屏**：新对话先选工作区目录，未选不能发送；可点「仅对话（不用工具）」跳过，此时请求不发送任何工具定义（`noTools`），模型只做文本回答。旧对话缺工作区会先提示选择。
- **MCP 进入 Agent 循环**：MCP 工具以 `mcp__<服务器>__<工具>` 命名空间加入 Agent 工具表，默认逐次审批（`ask`），按对话的 `chat.mcpServerIds` 选择服务器，同一 run 内复用会话并在结束时关闭。
- **对比模式入口下线**：不再提供新的多模型对比；旧对比会话自动标记为只读（`legacyComparison`），可查看、可导出，但不能继续发送。
- **旧数据兼容**：旧版聊天/Agent 会话、旧导出 JSON 继续可读可续聊，旧字段不删除；新导出附加 `schemaVersion: 2`，导入兼容旧格式。
- **移除**：普通聊天的旧两轮 MCP 零确认路径、联网搜索开关（联网由 `fetch_url` 承担）。

### v1.2.5 更新

- 服务商设置新增「模型目录」：一行一个模型，左侧是发送给接口的模型 ID，右侧是界面显示名称（留空显示 ID）；行尾「>」展开只读能力信息（上下文窗口、最大输出上限、输入类型），垃圾桶图标移除模型，「恢复默认模型」清空当前目录
- 「获取可用模型」拉取服务商列表后弹出「选择要添加的模型」：可搜索、可全选，点「添加所选」才写入目录，点「取消」不改动现有配置；目录里的模型就是主界面模型选择器与对比列表中可选的模型
- 渲染器核心拆分为独立模块（请求生命周期、长文本分块、模型参数覆盖）；流式回复改为按请求 ID 路由，对比模式与并发请求互不干扰，错误在收到响应头之前也能正确归属
- 停止按钮一次停止所有待处理与生成中的请求；生成过程中显示已接收字符数、首个回复片段耗时与总耗时，15 秒没有新片段时给出等待提示
- 对话设置改为温度与 Top P 数字输入：留空使用服务端默认，手填值按「服务商 + 模型」分别保存；移除历史条数与最大输出限制，改为发送全部历史、输出长度由服务端决定；也不再提供流式输出开关，客户端自动识别 SSE 流式与完整 JSON 回复
- 长文本：超过 30,000 字符的消息按约 20,000 字符分段显示，可翻段查看；复制、保存与导出仍保留全文。连续 3 分钟没有数据才结束生成，服务端报错、提前断流或手动停止时保留已收到内容与原因
- 代码块新增「预览」按钮：在独立沙箱页面中运行并回传控制台输出，支持 JavaScript、CSS、HTML 与完整 HTML，按代码块语言选择渲染方式
- 新增浏览器版 Highlight.js 构建脚本（`npm run build:assets`，生成 36 种常用语言），并接入启动与打包流程
- 新增渲染器冒烟测试与长文本压力测试（`npm run test:electron` / `npm run test:stress`），并补充渲染器回归、流式回归等单元测试

### 功能特性

- **多服务商 / 多模型**
  - 在「设置 → 模型服务商」中配置任意数量的 Provider（OpenAI、DeepSeek、阿里云 DashScope、MiniMax 等）
  - 支持 OpenAI 兼容的 `/v1/chat/completions` 接口
  - 支持从 `/models` 拉取模型列表并勾选加入「模型目录」，或手动录入模型 ID；目录里可改模型 ID 与显示名称、展开查看只读能力信息
  - 主界面右下角可搜索切换当前会话使用的模型

- **流式对话体验**
  - 采用 SSE 流式输出，边生成边显示
  - 支持「思考过程」展示（针对 R1 等 reasoning 模型）

- **Agent 模式（默认）**
  - 每条消息默认走多步工具循环：工作区内只读工具（列目录、读文件、grep、网页抓取）自动执行；写文件、编辑文件、运行命令按权限档审批或直接拒绝
  - 支持工作区化侧边栏（默认工作区）、三档权限（只读 / 标准 / 全自动）、MCP 工具进入 Agent 循环、重启恢复与继续执行
  - 详见下文「Agent 模式（v2 默认）」

- **响应统计信息**
  - 每条助手回复结尾会显示一行统计：
    - `word count`：本条消息的词数
    - `tokens used`：本次请求消耗的 token（来自接口返回的 `usage`）
    - `first token latency`：首个 token 延迟（请求发出到第一 token 抵达的毫秒数）
    - `model`：实际使用的模型名
    - `time`：回复完成的本地时间（HH:mm）

- **代码阅读友好**
  - Markdown 渲染 + Highlight.js 代码高亮
  - **每个代码块右上角有单独的复制按钮**，只复制该段代码
  - 整条消息右侧还有整体复制按钮，复制整条回复内容

- **对话管理**
  - 工作区化侧边栏：按工作区分组（默认工作区置顶）、组内新对话、折叠/重命名/移除、添加工作区即新对话；`Ctrl+N` 在当前工作区新建
  - 支持多会话、会话重命名（首条消息自动生成标题）
  - 支持对话导出 / 导入（JSON）

- **MCP & 技能系统**
  - MCP：「设置 → MCP 服务器」可添加/编辑/删除/启用/测试连接（保存、启用、探活均需原生确认，本地命令以用户权限运行、不经沙箱）；聊天头部可按对话多选已启用服务器；工具以 `mcp__<serverName>__<工具>` 命名空间进入 Agent 工具循环（默认逐次审批）
  - Skills：「设置 → 技能」可查看/启用/禁用技能（来源：项目 `.chat-in-one/skills`、`.agents/skills`、用户目录、内置）；模型通过 `skill({name})` 按需加载正文；主界面仍可快速切换旧「搭档」人格

---

### 环境与运行

#### 依赖

- Node.js（建议 20+）
- npm 或 pnpm
- Windows 10/11 x64

#### 安装依赖

在项目根目录（本 README 所在目录）执行：

```bash
npm install
```

#### 开发模式运行

```bash
npm start
```

将启动 Electron 应用并加载本地前端。

#### 打包

```bash
npm run pack
npm run dist
```

`npm run pack` 生成免安装目录，`npm run dist` 生成 Windows NSIS 安装包。

#### 发布新版本

自动更新靠 Release 里的 `latest.yml` 判断版本，所以「版本号 → 打包 → 建 Release」三件事都要做，产物一个都不能漏。

1. **改版本号和更新说明**
   - `package.json` 的 `version`：客户端比对这个值，必须比线上版本大。
   - 本文件顶部的「当前版本」和「### vX.Y.Z 更新」列表。

2. **提交并跑测试**

   ```bash
   npm test
   npm run test:electron
   npm run test:agent
   npm run test:stress
   npm run test:agent-only
   git add -A
   git commit -m "release: vX.Y.Z"
   ```

   以上命令都必须通过；`v2.6.6` 的完整发布检查清单见 [docs/release-checklist-agent-v2.6.6.md](docs/release-checklist-agent-v2.6.6.md)（`v2.6.0` 清单见 [docs/release-checklist-agent-v2.6.0.md](docs/release-checklist-agent-v2.6.0.md)）。

3. **打包**

   ```bash
   npm run dist
   ```

   `dist/` 里生成三个文件，`latest.yml` 是自动更新清单，**漏传客户端就检查不到更新**：

   | 文件 | 用途 |
   | --- | --- |
   | `chat-in-one-Setup-<version>.exe` | 安装包 |
   | `chat-in-one-Setup-<version>.exe.blockmap` | 差量更新 |
   | `latest.yml` | 自动更新清单 |

   `npm run dist` 会先执行 `npm run clean` 清空 `dist/`，需要留旧包就先拷贝出去。`npm run publish` 没有 pre 钩子，若刚升级过 Highlight.js 依赖，先跑一次 `npm run build:assets`。

4. **发布 Release**（三种方式任选）

   ```bash
   git tag vX.Y.Z
   git push origin master --tags
   gh release create vX.Y.Z "dist/chat-in-one-Setup-X.Y.Z.exe" "dist/chat-in-one-Setup-X.Y.Z.exe.blockmap" "dist/latest.yml" --title "vX.Y.Z" --notes "见 README 的 vX.Y.Z 更新"
   ```

   - `gh release create` 建出来的 Release 直接是已发布状态，会触发 `.github/workflows/sync-to-gitee.yml`，**只镜像代码与 tag 到 Gitee，不同步安装包、不建 Gitee Release**（Gitee 附件上限 100 MB，安装包约 109 MB 必失败）。
   - 客户端更新只走 `gh-proxy.com` 镜像的 GitHub feed 与 GitHub 官方源，**不从 Gitee 下载更新**。
   - 也可以 `GH_TOKEN=<有 repo 权限的 token> npm run publish`（即 `electron-builder --win --publish always`）。它只认 `GH_TOKEN` / `GITHUB_TOKEN` 环境变量，不读 `gh` 的登录态，而且创建的是 **Draft** Release，需要再去 GitHub 点一次「Publish release」。
   - 或者在 GitHub 网页手动建 Release、拖入那三个文件，最后点「Publish release」。

5. **验证更新**

   - 已安装的旧版本打开「关于 → 检查更新」，应能查到新版本并下载、重启安装。
   - 更新链路是先走 `gh-proxy.com` 镜像的 generic feed（读取 `latest.yml`），失败后回退 GitHub 官方源，见 `src/js/main/updater.js`。
   - 检查更新只在打包版生效（`app.isPackaged`），开发模式不会检查。
   - Release 停留在 Draft 时 `releases/latest/download` 取不到产物，客户端会检查失败。

> 安装包未做代码签名，Windows 可能提示「未知发布者」，要消除需要配置代码签名证书。`GH_TOKEN` 用环境变量传递，不要提交进仓库。

---

### 配置模型服务商

1. 打开应用右下角「设置」，进入 `模型服务商` 标签页。
2. 左侧点击「+」添加一个服务商，右侧填写：
   - **服务商名称**：自定义显示名，例如 `OpenAI`、`DeepSeek`、`阿里云 Coding Plan`
   - **API Key**：对应服务商的密钥
   - **API Endpoint**：
     - OpenAI：`https://api.openai.com/v1`
     - 阿里云 Coding Plan：`https://coding.dashscope.aliyuncs.com/v1`
     - 其他 OpenAI 兼容服务请填写它们的 `/v1` 根路径

3. 「模型目录」里一行一个模型，有三种维护方式：
   - **获取可用模型**：点击后调用 `{endpoint}/models` 拉取列表（仅对支持该协议的服务商有效），并在「选择要添加的模型」弹窗中勾选要添加的模型（可搜索、可全选），点「添加所选」后才会写入目录；点「取消」不改动现有目录。
   - **手动新增模型**：在「手动新增模型 ID」输入框中填入模型 ID（如 `MiniMax-M2.5`、`qwen2.5-coder` 等），点击「新增模型」。
   - **编辑与移除**：左侧输入框是发送给接口的模型 ID，右侧输入框是界面显示名称（留空时显示模型 ID）；点行尾「>」展开该模型的只读能力信息（上下文窗口、最大输出上限、输入类型），点垃圾桶图标把模型从目录移除。

4. 目录里的模型就是主界面模型选择器可选的模型。被移除的模型可以再次「获取可用模型」找回；「恢复默认模型」会清空当前目录与显示名称，需要重新获取或手动新增。

#### 测试连接（用于不确定是否真正兼容的服务）

在服务商配置中点击 **「测试连接」**：

- 会弹出一个**模型选择弹窗**，列出当前模型目录中的模型（以及你手动输入的模型 ID）
- 点击某个模型即发起一次测试请求：
  - `POST {endpoint}/chat/completions`
  - Body：`{ model, messages:[{role:"user",content:"ping"}], max_tokens:1, stream:false }`
- 结果会展示在表单下方，包括：
  - 成功或失败（OK / FAIL）
  - 往返延迟（latency）
  - 实际返回的 `model`
  - `usage`（如果服务端有返回）

> 如果服务商不是 OpenAI 兼容协议（路径、鉴权或字段完全不同），测试会失败，这属于预期情况，可以据此判断是否需要写单独的适配层。

---

### 聊天界面说明

- **模型选择**：主界面输入框下方右侧，可搜索所有可见模型；选择后仅影响当前会话。
- **对话设置**：只提供温度与 Top P 数字输入框，占位符提示服务端默认值；留空时不发送相应参数，使用服务端默认。
  - 删除历史消息数量和最大输出 Token 的手动设置。所有请求发送全部相关历史，不自动按条数裁剪；不指定输出长度，实际输出限制由服务端决定。旧对话保存的消息数量和输出限制会被忽略，不把模型输出上限作为默认请求参数。
  - 模型目录中每个模型可通过「>」展开只读能力信息（上下文窗口、最大输出上限、输入类型），默认收起。「未提供」表示未获取到信息，不代表输出无限制或模型不支持图片；实际限制由服务端决定。
  - 切换模型时同步更新参数范围和默认值；手动温度与 Top P 按服务商和模型分别保存，切换回来会恢复。系统提示词属于当前对话的公共设置。
  - 打开对话设置时自动读取服务商的模型列表信息，回显接口公开的默认值、参数范围和上下文窗口。未返回默认值时显示「未提供」，不会将模型建议值或输出上限当作默认值。
  - 默认值仅显示为提示，手填数字后才会覆盖。点击「恢复默认」后保存可清空已有覆盖。
  - 服务端明确标注不支持或固定的参数不可编辑；元数据读取失败时仍可留空使用服务端默认或手动输入。具体元数据以服务商接口为准，例如 [OpenRouter 模型列表字段](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties)。
- **回复格式**：由服务端默认行为决定，不再提供流式输出开关；Agent 请求不发送 `stream` / `stream_options`，旧对话保存的开关会被忽略。客户端自动识别 SSE 流式回复与完整 JSON 回复；服务端返回完整回复时，收到完整内容后显示。
- **思考过程开关**：
  - 输入框下方左侧「大脑」图标
  - 开启后，如果模型返回 `reasoning_content`，会以可折叠的「思考过程」区块显示。
- **发送**：所有发送都走 Agent 循环（可调用工具、写运行记录），没有「直答（不用工具）」入口或模式；`Alt+Enter` 不再发送直答，旧直答消息按普通助手文本显示。
- **权限档位**：会话顶部「权限」下拉提供三档：
  - **只读**：只允许列目录、读文件、grep、网页抓取；写文件、编辑文件、运行命令与 MCP 工具直接拒绝（不弹审批）。
  - **标准（默认）**：只读工具自动执行；写文件、编辑文件、运行命令与 MCP 工具执行前弹审批，只提供「允许一次」与「拒绝」。
- **全自动（仅本会话）**：必须先选工作区并二次确认；本会话内写文件、编辑文件、运行命令不再逐次确认，顶部常驻警示条，可随时「切回标准」。全自动只跳过内置写/改/命令的人审，MCP 工具仍需审批；授权与当前对话的工作区绑定，切换对话、更换/移除工作区、重启或重载页面都会恢复「标准」。
- **工作区**：侧边栏按工作区分组，默认工作区（`ws-default`，目录 `文档\chat-in-one\workspace`）置顶、不可移除；每组标题栏有折叠箭头、组名、`+` 新对话与 `⋯` 菜单（重命名、移除）；侧边栏顶部「+ 添加工作区」选目录后立即在该工作区新建并打开对话。新对话一律绑定当前组/默认工作区，不再有「先选择工作区」第一屏。旧对话（无 workspaceId / 旧 workspaceSkipped / 失效 workspaceId）在「未选择工作区」分组，打开可点「使用默认工作区」或选择其他工作区。顶部工作区芯片可切换工作区（有消息时二次确认，运行中不可切）。
- **统计信息**：
  - 每条助手消息底部会有一行：
    - 字数、Token 数量、首个回复片段耗时、总耗时、模型与时间
    - 「首个回复片段」从开始请求算到收到第一段可显示的回答或思考内容；「总耗时」算到生成结束、停止或发生错误。旧对话没有总耗时记录时不会补造数值。
  - 不参与复制代码块的内容，只是可视化信息。
- **长输入与长输出**：
  - 上下文估算仅作提醒，完整输入仍会发送，真实输入限制由服务端校验。
  - 超过 30,000 字符的消息按约 20,000 字符分段显示纯文本，可翻段、跳转或查看最新内容；复制、保存与导出保留全文。
  - 生成中显示已接收字符数与耗时，15 秒未收到新片段会显示等待提示。连续 3 分钟没有网络数据会结束连接并提示，持续返回数据的长生成没有总时长限制。
  - 服务端报告输出长度上限、连接提前关闭、超时或手动停止时，保留已收到内容并显示原因。服务端输出上限仍需通过分章节或发送「继续」处理。

---

### Agent 模式（v2 默认）

从 v2.0.0 起没有「聊天 / Agent」模式开关：每条消息默认都在当前工作区内走 Agent 多步工具循环。模型可调用内置工具：`list_dir`、`read_file`、`grep`、`fetch_url` 为只读自动；`write_file`、`edit_file`、`run_command` 默认在执行前弹出审批（只提供「允许一次」与「拒绝」，没有会话授权或永久授权），具体取决于权限档位：

- **只读**：只放行上述四个只读工具；写文件、编辑文件、运行命令与 MCP 工具直接拒绝（`permission_mode_denied`，不弹审批）。
- **标准（默认）**：只读自动；写/改/命令与 MCP 工具逐次审批。
- **全自动（仅本会话）**：需先选工作区并经主进程二次确认，顶部常驻警示条；只跳过内置 `write_file`/`edit_file`/`run_command` 的人审（写入 `auto_full` 审计记录），MCP 工具仍需审批。授权与当前对话的工作区绑定，切换对话、更换/移除工作区、重启或重载页面后恢复标准，不写全局默认、无永久白名单。

其他行为：

- **工作区化侧边栏**：默认工作区置顶（`ws-default`，`文档\chat-in-one\workspace`，不可移除）、其它工作区按最近对话活动排序；每组标题栏有折叠、组内 `+` 新对话与 `⋯` 菜单（重命名 / 移除）；「+ 添加工作区」走系统目录对话框，添加后立即在该工作区新建并打开对话。折叠状态写入 localStorage；切换/新建/导入自动展开该组，导出模式临时全展开。`Ctrl+N` 在当前对话的工作区新建（旧对比/无对话用默认工作区）。
- **对话-工作区绑定**：新对话一律绑定工作区（默认工作区或组内新建），不再有工作区第一屏或「不选工作区 · 仅对话」新入口；旧对话无 workspaceId 归「未选择工作区」分组，可「使用默认工作区」或选其他工作区；旧 workspaceSkipped 对话可继续「仅对话（不用工具）」。工作区只能通过系统目录对话框添加；文件工具路径限于工作区内（拒绝 `..`、绝对路径、符号链接逃逸与 `.git` 等受保护路径）；`.env*`、私钥、`.npmrc` 等敏感文件硬拒绝。移除工作区只清列表归属（对话归「未选择工作区」、权限档重置标准），不删磁盘文件；运行中/默认工作区不可移除。
- **旧对比记录（只读）**：旧对比会话在侧边栏底部单独分组，只读分栏可查看、可导出，无输入区、无「+」。
- **MCP 进入 Agent 循环**：MCP 工具以 `mcp__<服务器>__<工具>` 命名空间加入工具表，默认 `ask` 审批；按对话的 `chat.mcpServerIds` 选择服务器（未选不注入），同一 run 内复用会话并在结束时关闭；未知服务器 ID 会被忽略并提示。旧的全局 MCP 工具盒与普通聊天两轮零确认路径已移除。
- **步骤与上下文**：每步可查看步骤进度与工具卡片（参数、用途说明、返回值、diff）；上下文预算不足时依次压缩旧工具结果、旧运行与旧对话。工作区根目录的 `AGENTS.md` 会作为项目说明注入（只读，有长度上限）。
- **恢复续跑**：应用退出后重启会显示恢复横幅，可继续未完成的运行或查看运行记录；继续执行不会自动重放结果未知的写操作/命令，只读工具可自动重跑。历史 Agent 运行可按 `agentRunRefs` 重建完整工具消息。
- **兼容降级**：模型不支持工具调用时自动降级为普通回答（先去掉 thinking，再去掉 `tool_choice`，最后去掉 tools 并扁平化 transcript），并记住该模型的工具能力（可重置）；run 的最终状态显示 `degraded` 提示。
- **旧数据兼容**：旧版聊天/Agent 会话与旧导出 JSON 继续可读可续聊，旧字段不删除；旧对比会话只读展示（`legacyComparison`），不能继续发送；新导出附加 `schemaVersion: 2`。
- **终态语义**：Agent 消息 `status` 仅 `complete` / `error` / `cancelled`；输出长度上限、未提供完成标记等以 `warning` 呈现。

**安全提示 / 已知限制 / 接受风险**

- **沙箱不是完整隔离**：v2.3 起 `run_command` 走 Windows 沙箱执行器（受限令牌 + Low IL + ACL），但固定 `enforcement:'partial'`、`unenforced:['network','read']`——**仅限制工作区写入；读取与网络不受限，不是完整沙箱**；无 helper/后端时 fail-closed `SANDBOX_UNAVAILABLE`，不会无限制 spawn；`danger-full-access` 需显式二次确认。
- **全自动不是安全模式**：全自动只跳过内置写/改/命令的逐次确认，提示注入仍可能诱导模型直接写文件或执行命令，且无回滚；只在需要时对当前对话临时开启，用完切回标准。
- **`fetch_url` 自动抓取的残余外发风险**：已做 SSRF 防护、DNS 钉住与每跳重定向校验，但被提示注入的恶意内容仍可能诱导模型把非敏感数据编码进 URL 发往外网；本版不提供可改的「抓取需确认」开关（按裁决仅自动 + 防护）。
- **运行记录与聊天摘要为本机明文**：工具参数/结果、命令输出保存在 userData 的 `agent-runs` 与 chats 中，受系统账户与磁盘加密保护；保留策略默认 200 run / 30 天（interrupted 不自动删除）。
- **审批无超时、用户社交工程**：审批不会自动通过，仍依赖用户判断；提示注入的文字不能绕过审批（审批只能由主进程规范化后的操作与目标触发）。
- **Windows 进程树与终端语义残余**：`taskkill /T /F` 无法保证终止所有 detached/服务化子孙进程；命令引号/变量展开依赖 `cmd.exe`。
- **过宽工作区**：可选主目录或盘符根作为工作区，只读工具会自动读取该目录（敏感文件规则除外）；建议选择具体项目目录。
- 网络资源耗尽保护：工具输出/命令输出按上限截断，超时杀进程树；仅支持 OpenAI 兼容 `/chat/completions` 协议，非原生协议服务商按降级阶梯转普通回答。
- **已知未做（v2.5.0 仍出界）**：Plan 模式（先计划后确认）、`web_search` 搜索工具、对比 Agent 化、全自动默认/永久白名单、定时任务/后台执行、工作区拖拽排序、工作区图标/颜色、多窗口、侧边栏对话搜索；子智能体的用户手动创建、子 run 断点续跑/独立继续执行、跨对话子 Agent、子 Agent 独立模型配置、并行工具执行；自动摘要压缩；技能脚本执行（技能只加载文本）；MCP 资源工具/instructions 注入/导入导出、旧式 SSE transport 未做；Responses/Anthropic 适配器未做；沙箱网络限制未做（`enforcement:'partial'`，读取与网络不受限）；M3 遗留：真实服务商推理/compat 联调、发现缓存、`test-provider-connection` 仍走 chat-completions ping；外部引擎 Codex/DSH 的 standard 档仍只读；安全建议 G7（protocol 白名单未扩）未做。
- **v2.5 已知限制**：`agent-subagent-update` 节流事件未写 run JSONL（仅事件）；深度 2 孙 Agent 预算结算仅 loop 单测无 Electron E2E；v2.3.0 二进制回滚未实测；下载按钮在无 `exportAgentToolResult` IPC 时显示 disabled + title（U-10）；数字字段原生 `min/max` 校验先于自定义中文校验（U-11）；技能默认开启，工作区技能自动进入系统提示（与 `AGENTS.md` 同级提示注入面）；spill 为明文（与 run JSONL 同信任边界）；剪枝会丢失模型视图中的旧输出细节（run JSONL 仍完整，可用 `read_spill` 读取当前 run 的 spill）。
- **外部引擎已知限制**：Codex 与 DSH (ACP) 均只开放只读档（standard 待真实冒烟通过）；外部引擎为实验性，协议随版本演进可能失败；不支持恢复/继续执行；外部引擎模式下隐藏 MCP 选择器、禁用「标准」「全自动」权限档；ACP 无 token delta（非逐字流式）、无 plan/todo/终端/文件系统能力。

---

### MCP 与技能（可选）

- **MCP（Model Context Protocol）**
  - 「设置 → MCP 服务器」可添加/编辑/删除/启用/测试连接（名称、serverName、命令、参数每行一个、工作目录）；配置保存在主进程管理的 `settings.mcpServers`
  - **本地命令确认（非沙箱）**：保存/编辑、首次启用、所有探活（草稿/已禁用/已启用）都会弹出原生确认框，展示完整 command/args/cwd 并明示「本地命令将以你的用户权限运行，不经沙箱」，默认按钮为取消，无跳过开关；取消不落盘、不启动进程
  - **MCP v2.2（schema v2）**：支持 `stdio` 与 `streamable-http` 两种 transport；远程 URL 仅 `http:`/`https:`（拒绝内嵌用户名密码）；`env`/`headers` 只接受 `${credential:NAME}` 引用（明文拒绝，旧明文丢弃）；凭据在主进程用 safeStorage 加密保存、只写不读（只回 `hasValue`）；缺失凭据 → `waiting-credentials`，不启动进程
  - 校验：`serverName` 1–32 位字母数字/下划线/连字符且唯一（留空自动生成，保存后不可变）；command/cwd/args 拒绝控制字符；cwd 必须为存在的绝对目录；旧版逗号分隔 args 只读兼容；超时默认 60s / 启动 30s / 关闭 5s（上限 300s）
  - 探活：草稿仅内存不落盘、仅返回工具名；编辑态「测试连接」测当前表单草稿；列表「测试连接」测已保存配置；运行状态五态（未测试/可用/不可用/已禁用/等待凭据）+ 最近错误 + 工具数
  - 聊天头部 MCP 多选选择器：仅列出已启用服务器、默认不全选；勾选写入 `chat.mcpServerIds` 并显示计数徽标；删除/禁用服务器会清除所有对话引用
  - 工具以 `mcp__<serverName>__<工具>` 命名空间进入 Agent 循环，默认逐次审批（`ask`，`full-auto` 下仍需审批）；不同服务器同名工具都保留；单服务器失败按服务器隔离并带 `serverName`/`errorCode` notice（结构化 `MCP_*` 错误码），其余继续；`displayArgs` 限长 4000、`structuredContent` 2MB 上限；HTTP 跨源重定向直接拒绝且不转发 Authorization

- **技能（Skills）**
  - 技能来源（按优先级）：`<workspace>/.chat-in-one/skills` > `<workspace>/.agents/skills` > `<userData>/skills` > `<appPath>/resources/skills`；支持 `<name>/SKILL.md` 与 `<name>.md`
  - 渐进披露：系统提示只注入技能目录（`- name: description`，≤50 条 / ≤8KB）；模型调用 `skill({name})` 时才加载正文（≤64KB，`<skill_content>` 不可信数据边界）；不执行脚本；符号链接/路径逃逸拒绝
  - 「设置 → 技能」页签：来源徽标、描述、模型可调用、启用开关、刷新、无效定义提示；`settings.agent.skills={enabled:true,disabled:[]}`（默认开启）；旧 `settings.skills` 搭子原样保留（主界面「搭档」切换不变，页签内只读展示）
  - 工作区技能默认进入系统提示（与 `AGENTS.md` 同级提示注入面，发现时发 `project_skills_loaded` 提示）；关闭总开关后不注入技能目录、不注册 `skill` 工具

---

### 数据存储与导出

- 所有设置与对话记录存储在用户目录下（通过 `electron-store` 或内置 JSON 存储）。
- API Key 通过操作系统提供的 Electron `safeStorage` 加密后落盘；更换服务商域名时需要重新输入密钥。
- 服务商配置保存/读取按字段白名单（`id`、`name`、`endpoint`、`apiKey`、`protocol`、`allModels`、`visibleModels`、`models`、`compat`、`defaults`）；`protocol` 仅接受 `openai-completions`；已有 provider id 不可改名；`apiKeyEnv` 环境变量密钥后备已移除（提交会被拒绝，遗留值不参与解析）。
- 导出服务商配置默认不含明文 `apiKey`；导入时忽略文件里的 `apiKey`/`apiKeyEnv`，需要重新填写密钥。涉及密钥的错误信息先脱敏（明文/URL 编码/URLSearchParams/JSON 转义）再截断。
- 左侧侧边栏支持：
  - **导出对话**为 JSON
  - 从 JSON 文件 **导入对话**
- 旧版导出的对话（无 `schemaVersion`）可直接导入；新导出带 `schemaVersion: 2`，旧字段原样保留，不导出 `permissionMode`。
- 导入时会剥离 `permissionMode`、`workspaceSkipped`、`mcpServerIds`，`workspaceId` 仅在当前已注册工作区中存在时保留（导入的对话不会自带全自动授权或 MCP 服务器选择）。
- 旧对比模式对话标记为只读（`legacyComparison`）：按原分栏查看、可导出，但不能继续发送。
- 旧聊天与旧 Agent 会话可继续发送；没有 `agent` 摘要的历史消息按普通文本处理，旧运行记录缺失时只使用最终文本。
- 默认工作区为 `ws-default`（目录默认 `文档\chat-in-one\workspace`，回退 `userData\workspace`），由主进程启动时幂等创建，记录在 `agentWorkspaces`；重命名只改显示名，不移动目录。

---

### 常见问题

- **Q: 某个服务商测试连接失败怎么办？**  
  A: 首先确认 Endpoint、API Key、模型 ID 正确；如果是非 OpenAI 兼容协议，当前版本不会自动适配，需要你在网关层做协议转换。

- **Q: 为什么有的返回没有 `tokens used`？**  
  A: 只有在服务端支持并返回 `usage` 字段时，才能显示 token 统计；否则会显示为 `—`。

- **Q: 为什么中文回复的 `word count` 看起来不太准？**  
  A: 中文按汉字计数，其他内容按空白分词。这是界面字数统计，不是服务端 Token 数量。

---

### 开发提示

- 主要代码入口：
  - `main.js`：Electron 主进程，负责窗口、IPC、流式请求等
  - `preload.js`：向渲染进程暴露 `window.api`
  - `src/js/*.js`：渲染进程的 UI 与逻辑（聊天、设置、MCP、技能等）
- UI 通过纯 HTML + CSS（在 `src/assets/css`）+ 少量 JS 动画实现，方便你根据喜好改主题或布局。


### 回归测试与资源构建

- `npm test -- --runInBand`：Jest 全量测试（1131 项 / 86 套件，v2.6.6 定稿），覆盖主进程、请求状态、上下文压缩、附件格式、模型参数、长文本缓存、回复格式自动识别、Agent 运行时/工具/三档权限/恢复/上下文/兼容降级/MCP 桥、工作区侧边栏与默认工作区、provider 配置契约、MCP 管理与探活、外部引擎（registry/probe/processHost/jsonRpc/eventMap/approvalBridge/ACP）、todo 只读清单、审批交互打磨、模型接入层（适配器/元数据/错误码/重试）、MCP v2.2（schema v2/HTTP/凭据/错误码）、Windows 沙箱执行器、DSH (ACP) 后端、子智能体（manager/runtime/tools/budget/result、权限收紧矩阵、嵌套 UI 卡片、重启对账）、v2.5 Skills 渐进披露/工具输出管理（spill/剪枝/重复提醒）/上下文压力可视化、v2/v2.1/v2.1.1/v2.2/v2.3/v2.4/v2.5 验收与安全/旧数据兼容测试。
- `npm run test:electron`：在隐藏的 Electron 窗口中运行页面检查（73 项，v2.5.0 定稿），包括 DOM/设置/沙箱、模式开关与对比入口已移除、旧对比只读、Agent 停止等待权威终态、子 Agent 卡片与设置页开关、技能设置页/spill 徽标/上下文状态行等；使用临时用户目录和模拟 IPC，不读取真实设置，也不请求模型服务。
- `npm run test:agent`：Agent 端到端（真实 preload/IPC 与 loopback 模型服务，main 48 + crash 1 + verify 3，v2.5.0 定稿）：多步循环、审批允许/拒绝/停止、超时与截断、恢复续跑、上下文预算与 AGENTS.md、兼容降级、三档权限、工作区侧边栏/默认工作区、MCP 桥（含同名工具/displayArgs 限长）、todo 清单、审批打磨、沙箱字段、技能/工具输出管理/上下文压力、无 mode 默认路径等。
- `npm run test:stress`：客户端长文本压力场景（7 项：百万及 500 万字符输入/输出、非流式长回复、服务端完成后保持连接、提前断流、无数据超时、停止）加 1 个 Agent 50 步长任务场景（大工具输出 + 10 万字符最终文本，`npm run test:agent-stress` 可单独运行）；使用真实渲染器、preload、IPC 和本机 HTTP 模拟服务，并校验完整内容、文件保存、重新加载和页面响应。用户数据在隔离临时目录中，不调用真实模型接口；500 万字符是当前测试规模，不代表客户端绝对上限或模型可输出的字数。
- `npm run test:agent-only`：v2.1.1 独立验收（真实 preload/IPC，27 项：无 mode 默认路径、工作区化侧边栏、默认工作区、组内新对话/折叠、重命名/移除、Ctrl+N、直答退场、continuation_workspace_changed、readonly、full-auto 工作区绑定、旧数据兼容与导出导入，以及 MCP CRUD/确认/探活/选择器、同名工具隔离、provider 契约/导出/脱敏）。
- `npm run test:external`：外部引擎 Electron 端到端（真实 preload/IPC + 假 Codex app-server 夹具，13 项：引擎配置/选择/列表不泄漏路径、L1 文本流、外部 run header、L2 命令工具卡、命令审批 allow/deny、M3 审批卡打磨、停止中断、崩溃回退条、full-auto 降级提示、no-leaks）。
- `npm run test:subagent`：子智能体 Electron 端到端（真实 preload/IPC + loopback 模型服务，main 9 + crash 1 + verify 1：委派启动/审批/拒绝、子卡片与历史还原、预算/并发/深度闸门、父子取消、重启对账与 `subagent_not_continuable`）。
- `npm run build:assets`：从已安装的 Highlight.js 生成浏览器脚本和 36 种常用语言。启动与打包前会自动执行；生成文件位于 `src/js/vendor/`。

请求在发送前登记唯一 ID；所有发送都走 Agent 循环（`direct:true` 也被忽略并按 Agent 执行）。等待响应、等待审批或工具执行时都能停止；停止后等待主进程的权威 `stream-end`（2 秒兜底），不再乐观写入已取消状态。错误与停止状态会随对话保存。旧版记录没有服务商标识时，只能按已有模型名兼容匹配。

上下文压缩会合并已有摘要，保留最近六条消息及压缩期间追加的消息；失败或历史被修改时保留原记录。设置最大消息数时，摘要仍会随请求发送。

附件支持 PNG/JPEG/GIF/WebP、UTF-8 文本及 PDF。文本会解码后作为正文发送；图片和 PDF 会检查服务商保存的模型能力。PDF 使用 Chat Completions 的 `file` 输入字段，服务商还需支持此字段；其他二进制格式会在发送前提示转换。文件 token 数量只能粗略估算，实际以服务端统计为准。字段格式参考 [OpenAI 文件输入说明](https://developers.openai.com/api/docs/guides/file-inputs)。

代码预览支持内联 HTML、CSS 和 JavaScript，控制台消息会返回预览面板。预览使用独立页面与嵌套沙箱，无法访问应用 API，外部网络资源受 CSP 限制。
