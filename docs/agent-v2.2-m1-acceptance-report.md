# chat-in-one v2.2 M1 独立验收报告（外部 Agent 后端骨架 L1）

- 日期：2026-12-17/18
- 验收人：测试工程师（独立验收）
- 项目：`D:\Program\Compiler\GitFile\chat-in-one`，HEAD `a802051`（v2.1.1 已发布基线 `86e6649`）
- 环境：Windows 11 10.0.26300 / Node v24.13.0 / Electron 43.2.0
- 依据：`docs/agent-v2.2-prd.md` §6.1–6.2（AC-1..AC-11）、§6.7（AC-26）、§2/§8；`docs/agent-v2.2-arch.md` §2/§5/§8；`docs/agent-v2.2-m1-handoff.md`；`docs/handoff/v2.2-测试工程师.md`
- 范围：**M1 的 L1 能力 + 配置/路由/安全边界**。M2（eventMap/审批桥）、M3（todo/审批打磨）不在本次范围。
- 只读验收：未改 `src/`、未 git commit；新增独立验收测试 `test/unit/agent-v2.2-m1-acceptance.test.js`（11 项）与本文档。

## 1. 结论

**有条件通过（不建议对外发布；M1 可内部试用 L1）。**

- 五条基线命令全绿（00:30:58 复跑）：`npm test` **34 套件 / 418 项**（客户端原 33/407 + 本次独立验收 11 项）；`test:electron` **60**；`test:agent` **main 48 + crash 1 + verify 3**；`test:stress` **7 + 1**；`test:agent-only` **27**。
- L1 主链路、配置独占、路由白名单、最小环境变量、cwd 主进程校验、full-auto 降级、只读拒绝审批、数据只增不改等**安全边界通过**。
- AC 逐条（AC-1..AC-11 + AC-26 共 12 条）：**通过 3 条、部分通过 7 条、未通过 1 条、未验证 1 条**。
- 缺陷：**阻断 1 项、应修 3 项、低优先 8 项**；另有覆盖缺口（无 Electron 级外部 E2E、真实 Codex 冒烟缺失等）。
- 最关键阻断：**真实 Codex 冒烟未完成，但「标准」权限档已开放**（PRD §2.3 发布门槛要求冒烟未过前只开放只读），且入口未带「实验性 · 仅文本」标识（PRD §2.4）。
- 验收收尾期间客户端并行落地 3 处小改（`sandboxPolicy` 改对象 `{type:'readOnly'}`、`startedWith` 回退修正、`turnId` 传给 `turn/interrupt`），已复跑 3 套外部单测（50 项）与五条基线（00:30:58，34/418 全绿）；`L4` 因此关闭，其余结论不变，详见 §11。

## 2. 全量测试基线（清除 `ELECTRON_RUN_AS_NODE` 后）

| 命令 | 结果（本次独立复跑） | 与 v2.1.1 基线（31/368）差异 |
|---|---|---|
| `npm test`（客户端代码 + 独立验收套件） | **34 suites / 418 tests passed**（exit 0；其中客户端两套外部单测 39 项） | 相对 v2.1.1 基线 +3 套件 / +50 项（客户端 +2/+39，独立验收 +1/+11） |
| `npm run test:electron` | **60 passed** | 0 |
| `npm run test:agent` | **main 48 + crash 1 + verify 3** | 0 |
| `npm run test:stress` | **7 + 1（agent-stress）** | 0 |
| `npm run test:agent-only` | **27 passed** | 0 |
| 仅客户端代码（不含独立验收套件） | 33 suites / 407 tests passed（客户端自报，与本次独立复跑一致） | +2 套件 / +39 项 |

- 外部两套单测单独复核：`agent-external-process.test.js` 26 项 + `agent-external-ipc.test.js` 13 项 = **39 项全过**（`npx jest test/unit/agent-external-process.test.js test/unit/agent-external-ipc.test.js --runInBand`）。
- 基线数字与客户端开发自报一致（33/407、60、48+3、7+1、27）。
- 仍存在 Jest 告警：`A worker process has failed to exit gracefully`（`npm test` 全量运行时出现；对两套外部单测加 `--detectOpenHandles` 未列出具体句柄，但告警仍在；见低优先 L6）。

## 3. 静态 grep 门禁

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 6 个外部 IPC 全部 `handleTrusted` | 通过 | `ipc.js:435`（list）、`:456`（probe）、`:478`（choose）、`:509`（clear）、`:523`（set-enabled）、`:535`（test）；preload 暴露 6 个 camelCase（`preload.js:67-73`） |
| 2 | 路径只主进程、`get-settings` 不泄露 | 通过 | `ipc.js:240-244` 只回 `publicExternalEngines` 投影 `{configured, enabled}`；`ipc.js:341-347` save 丢弃渲染层值并回填；`store.js:81-88` 投影无 path；独立测试断言 `get-settings`/`probe-external-backend`/`list-external-backends` 均无路径文本 |
| 3 | `send-message-stream` backend 白名单/fail-closed | 通过 | `ipc.js:416-427`：缺省/`builtin` → `loop.handleAgentRequest`；`codex-cli` 与未知 id → `external/run`；未知 id 返回 `external_backend_invalid`，不回落内置（独立测试 `路由白名单与 fail-closed`） |
| 4 | 外部 full-auto 强制降 `standard` + notice | 通过 | `backendRegistry.js:57-68`；`run.js:182-188` 发 `external_full_auto_unsupported`；实际发给引擎 `approvalPolicy:on-request` + `sandbox:read-only`（独立测试实测假引擎日志） |
| 5 | 外部输出不可信 | 通过 | `run.js:45-48` notice 去控制字符 + 截断 600；`run.js:219-224` 只把 delta 作为 `stream-chunk.content` 字符串；`run.js:238-241` 引擎通知走 notice 摘要 |
| 6 | 最小环境变量 | 通过 | `processHost.js:18-50` 白名单（不含 `CHAT_IN_ONE_*`/`OPENAI_API_KEY` 等）；独立测试用假引擎日志实测 env 键集合不含父进程密钥，argv 仅 `app-server --listen stdio://` |
| 7 | cwd 主进程校验 | 通过 | `run.js:161-171` 只用 `workspaces.resolveWorkspace(workspaceId)`（`workspaces.js` realpath）；渲染层传入 `cwd/executablePath/args/env/sandbox` 全部忽略（独立测试实测子进程 `process.cwd()` 与 `thread/start`/`turn/start` 的 `cwd` 均等于真实工作区路径） |
| 8 | `schemaVersion` 不变 | 通过 | `export.js:53-60` 导出仍 `schemaVersion: 2`；`session.js:524-540` run-header `v: 1`；无迁移脚本、无旧数据改写 |
| 9 | L1 无伪造步骤卡/审批事件 | 通过 | `run.js` 无 `agent-step-start`/`agent-tool-call`/`agent-approval-request` emit；`run.js:243-247` 服务端请求一律 `-32601` + `external_approval_unsupported` notice；独立测试断言事件集合无上述三类，run JSONL 无 tool/approval 记录 |
| 10 | `external_l1_notice` 明示 | 通过 | `run.js:299` 固定文案；独立测试与客户端单测均断言 `level:'warn'` 且出现 |
| 11 | 无持久授权决定 | 通过 | 全 `src/js` grep `acceptForSession` / `acceptWithExecpolicyAmendment` / `applyNetworkPolicyAmendment` = 0 命中（独立测试静态门禁） |

## 4. AC 逐条核对（四态）

| AC | 结论 | 证据与说明 |
|---|---|---|
| AC-1 全新安装默认自带、入口禁用+「未配置外部引擎，去设置」 | **部分通过** | 默认：`createNewChat`（`chat.js:53-80`）不写 `backend`，`getChatBackend` 缺省 `builtin`（`agent.js:823-825`），发送走内置；独立测试/代码确认。**不符**：入口 `#agent-backend-badge` 未禁用（`agent.js:313-324` 只设文本/隐藏；`events.js:298-305` 点击无条件切后端），全仓 grep 无「未配置外部引擎，去设置」文案（仅 `index.html:138` 是 MCP 空态） |
| AC-2 空对话切 Codex 无需确认、徽标「Codex · 实验性」 | **部分通过** | 空对话直接切、无确认：`externalEngines.js:215-216` + 独立 VM 测试通过；徽标实际文本 `Codex（L1）`（`agent.js:318`），不是「Codex · 实验性」；设置页页签有「外部引擎（实验性）」（`index.html:596`） |
| AC-3 有消息切换二次确认（指定文案）、取消不变 | **部分通过** | 有消息弹 `showConfirmDialog`，取消不变、确认生效（`externalEngines.js:215-224` + 独立 VM 测试）；文案为「已有消息会保留为历史；外部引擎从新会话开始，不接收本客户端的历史与工具配置…」（`:218`），**缺** PRD 指定原句「历史步骤保留可见」「Codex 不继承本对话之前的上下文」 |
| AC-4 运行中禁止切换、入口禁用并提示、请求不发 | **部分通过** | 运行中 `selectChatBackend` 返回 false + toast「任务运行中…」（`externalEngines.js:198-201`，独立 VM 测试）；主进程同对话单 run 由 `acquireChatController` 拦截（`run.js:176-180`）。**不符**：入口未置 `disabled`，仍可点击（`agent.js:313-324`） |
| AC-5 切回内置下一轮走内置、无残留；再切回 Codex thread 按规则重建/新建 | **部分通过** | 切回内置清 `externalThreads`（`externalEngines.js:205`），发送按 `chat.backend` 走内置（`chat.js:997-1033`），独立 VM 测试通过；thread 续用规则为查最近同 chat+同 workspace 的外部 run header（`run.js:52-67, 203-204, 266-274`），仅代码审查，**无二轮 resume/新建自动化或实机证据** |
| AC-6 重载还原消息/工具卡/审批/徽标/run-header.external | **部分通过** | run-header `external{backend,protocol,threadId,model,backendVersion,startedWith,level}` 已写入（`run.js:285-295`，独立测试与客户端单测断言）；消息含 `agent.backend/external` 摘要（`agent.js:1681-1687`）、徽标由 `chat.backend` 恢复（`agent.js:313-324`）。**未验证**：重载后还原无 Electron 级 E2E；工具卡/审批记录属 M2，L1 不产生 |
| AC-7 无工作区旧对话：外部选项禁用并提示「外部引擎需要工作区」 | **未通过** | `selectChatBackend`（`externalEngines.js:189-226`）只检查 legacy/busy/消息，**不检查工作区**；无工作区也能切到 `codex-cli`（徽标变 Codex），直到发送才由 `sendMessage`（`chat.js:975-981`）或主进程 `external_workspace_required`（`run.js:161-171`）拒绝；全仓无「外部引擎需要工作区」文案 |
| AC-8 cwd 为工作区真实路径、渲染层路径不被接受 | **通过** | 独立测试（真实假 Codex 子进程 + `FAKE_CODEX_LOG`）：子进程 `cwd`、`thread/start.cwd`、`turn/start.cwd` 均等于 `realpath` 后的工作区；渲染层伪造 `cwd/executablePath/args/env/sandbox` 被忽略；`run.js:161-171, 216, 262, 314` |
| AC-9 只读：审批请求自动拒绝并提示、无允许按钮 | **通过** | `codexPolicyFor('readonly')` → `approvalPolicy:'never'`+`sandbox:'read-only'`（`backendRegistry.js:73-82`；`turn/start` 用 `sandboxPolicy:{type:'readOnly'}`，验收后修正）；`run.js` 对所有服务端请求回 `-32601` + `external_approval_unsupported` notice；独立测试用会发 `item/commandExecution/requestApproval` 的假引擎验证：无 `agent-approval-request` 事件、响应为 error `-32601`、无 accept/allow 字段 |
| AC-10 标准档：写/命令弹审批卡，允许→accept、拒绝→decline，从不 acceptForSession | **未验证（M2 范围）** | M1 声明 L1、`approvalBridge:false`（`backendRegistry.js:24-31`）；L1 下标准档同样对服务端请求 `-32601` 拒绝（`run.js:243-247`），**不会弹审批卡**。审批桥、`accept/decline` 映射、文件变更 diff 属 M2，本次未实现、未验证；grep 无持久授权决定（见 §3 #11） |
| AC-11 全自动切外部自动降标准并提示、全自动项置灰、确认弹窗不可达 | **通过** | 主进程：`run.js:182-188` 降级 + notice，run-header 记 `standard`，实际策略为 standard（独立测试）；UI：`agentUi.js:625-645` 外部对话把已有 `full-auto` 回落 `standard`、`option[value="full-auto"]` 置灰并改文案「全自动（外部引擎不支持）」；选项禁用后无法进入全自动确认弹窗（代码审查，未做 UI E2E） |
| AC-26 旧数据兼容、字段只增不改、导出 schemaVersion=2、回滚可读 | **部分通过** | 独立 VM 测试：导出保留 `backend`/`externalThreads`、`schemaVersion:2`、剥离 `permissionMode`；导入保留 `backend`/`externalThreads`、剥离 `permissionMode/workspaceSkipped/mcpServerIds` 与未注册 `workspaceId`（`export.js:53-78`）；run-header `v:1`。**未验证**：装回 v2.1.1 打开 v2.2 数据的回滚实测未做 |

## 5. 单测复核（客户端两套 39 项是否真覆盖 AC）

- `agent-external-process.test.js`（26 项）覆盖：registry 目录/能力 L1/权限映射/full-auto 降级/策略/版本比较/选择校验；probe 版本解析/发现顺序/缓存/旧版本/缺失/非可执行；processHost 最小 env/CODEX_HOME/`.cmd` 包装/分帧/坏行/超限行/超时/stderr 环；jsonRpcClient 乱序关联/超时/错误/通知/服务端请求 fail-closed/坏消息/close。**均为真实 spawn 或纯函数**，质量高。
- `agent-external-ipc.test.js`（13 项）覆盖：`get-settings` 投影、`save-settings` 回填、path helpers、6 个 IPC（含原生对话框/非法路径/取消）、`send-message-stream` 路由（builtin/缺省/codex-cli/未知）、外部 run 拒绝链（未知/未配置/无工作区）、L1 文本流 + run-header `external` + 无步骤/工具/审批事件、full-auto 降级、崩溃终态、空消息拒绝。
- **缺口（本次独立验收补齐/指出）**：
  1. 没有断言 `cwd` 真传到子进程与 `thread/start`/`turn/start`（AC-8）——本次用 `FAKE_CODEX_LOG` 补齐；
  2. 没有断言只读档服务端审批请求被拒绝的**响应内容**与策略（AC-9）——本次用自定义假引擎补齐；
  3. 没有测试停止路径（`stop-stream` → `turn/interrupt` → cancelled）——本次补齐；
  4. 没有测试渲染层 `selectChatBackend`（空对话/确认/取消/运行中/切回清 thread）、`retryWithBuiltinAgent`、失败回退条（AC-2/3/4/5/18）——本次 VM 补齐；
  5. 没有测试导出/导入对 `backend`/`externalThreads` 的保留（AC-26）——本次补齐；
  6. 没有测试真实 env 键集合（仅断言 `buildMinimalEnvironment` 纯函数）——本次用假引擎日志补齐；
  7. 没有 Electron 真实 preload/IPC 外部 E2E，`test:external` 脚本不存在；单测 mock 了 electron/store，`send-message-stream` 路由测试也 mock 了 external handler（只验证调用目标，不验证完整 preload 链路）。
- 审核客户端对既有测试的改动：`test/unit/ipc.test.js` 仅 `save-settings` 期望增加 `externalEngines` 回填字段（契约变更）；无删除测试、无 `.skip`/`.only`、未放宽断言。

## 6. 独立验收新增测试（`test/unit/agent-v2.2-m1-acceptance.test.js`，11 项全过）

1. 静态门禁：6 个 IPC `handleTrusted`、preload 6 API、无持久授权决定、L1 能力声明、run.js 无伪造事件、`external_l1_notice`；
2. `externalEngines` 路径只主进程：`get-settings`/`probe` 无路径，`save-settings` 丢弃渲染层值；
3. 路由白名单与 fail-closed：未知 backend 不回落内置，未配置/未启用/无工作区不 spawn；
4. AC-8 + L1：cwd 三处一致、渲染层路径/参数/env 忽略、无步骤/工具/审批事件、`external_l1_notice`、env 白名单实测、run-header `external`；
5. AC-9：只读策略 `never`+`read-only`、服务端审批请求回 `-32601`、无审批事件、无 accept/allow；
6. AC-11：full-auto → standard + notice + 实际策略；
7. 版本过低 → `external_unavailable(version_too_old)` 且不启动 app-server；
8. 停止：`stop-stream` → `turn/interrupt` → `stream-end cancelled` → run-end cancelled；
9. AC-26：导出/导入保留 `backend`/`externalThreads`、`schemaVersion:2`、剥离会话字段；
10. AC-2/3/4/5 渲染层：空对话直切、有消息确认（取消不变/确认生效）、运行中拒绝、切回内置清 `externalThreads`、旧对比只读拒绝；
11. AC-18 雏形：`retryWithBuiltinAgent` 删最后用户消息+失败回复、切内置、回填输入框、不自动重发；回退条仅外部失败显示。

## 7. 真实 Codex 冒烟核对

- 检查 `docs/`：**不存在** `docs/agent-v2.2-m1-smoke-report.md` 或任何 v2.2 冒烟记录。
- `docs/agent-v2.2-m1-handoff.md` §3.2 明确「真实 Codex 冒烟未做：没有任何一次真实 `codex app-server` 进程跑通 initialize/thread/turn；standard 权限映射是否真能触发写/命令审批未验证」。
- 结论：**未验证**。按 PRD §2.3，冒烟未通过前外部引擎只应开放「只读」，当前代码已开放「标准」（见阻断 B1）。

## 8. 缺陷清单

### 阻断（发布前必须）

- **B1 真实 Codex 冒烟缺失，但「标准」档已开放** — `backendRegistry.js:32` `permissionModes:['readonly','standard']`；`codexPolicyFor('standard')` 返回 `read-only + on-request`（`:73-76`）；`chat.js:1008` 外部分支非只读一律发 `standard`；`agentUi.js:635-645` 只禁「全自动」，不禁「标准」。PRD §2.3 要求冒烟验证通过前「标准」置灰「待验证」、只开放只读；PRD §2.4 要求 M1 内部试用入口带「实验性 · 仅文本」标识。当前不满足，且无冒烟报告。
  - 建议：二选一——(a) 完成真实 Codex 冒烟并出报告，再开放 standard；(b) 收敛为只读（`permissionModes:['readonly']`、`chat.js` 强制 `readonly`、UI 对 standard 禁用并标「待验证」），同时把入口徽标改为「实验性 · 仅文本」。

### 应修

- **A1 引擎入口无禁用态与缺失提示（AC-1 / AC-7 / AC-17）** — `agent.js:313-324` 徽标只设文本与 hidden；`events.js:298-305` 点击无条件调用 `selectChatBackend`；`externalEngines.js:189-226` 不检查 configured/enabled/workspace。复现：未配置外部引擎（或未启用、或无工作区）的对话，点击顶部「内置 Agent」徽标 → 直接切到 Codex，直到发送才报 `external_not_configured` / `external_not_enabled` / `external_workspace_required`。缺少「未配置外部引擎，去设置」「外部引擎需要工作区」文案与禁用态。违反 AC-1、AC-7，并使 AC-17 的「对话内引擎选项禁用」不成立。
- **A2 AC-19 历史外部对话缺输入区降级提示** — 全仓 grep「当前引擎不可用」「可切回自带 Agent 继续」= 0；`index.html:212-215` 只有失败回退条，且仅在最后一条 assistant 为 error 时显示（`externalEngines.js:259-268`）。复现：卸载/清除 Codex 路径后打开一个已完成的外部对话 → 消息可读、可导出，但输入区无任何提示，用户直接发送才收到 `stream-error external_unavailable`。违反 AC-19 的「输入区提示」。
- **A3 外部模式未隐藏模型选择器、缺只读标签与输入区说明（PRD §2.1/§8）** — `ui.js:8` `renderSearchableModelSelect` 无 backend 判断，外部对话仍显示 chat-in-one 模型下拉；无「Codex · 当前模型」只读标签；无「由 Codex 执行，使用其自身登录与额度」输入区提示（grep 0）。当前外部请求确实不使用所选模型（`chat.js:1001-1009` 只发 providerId/modelName 字符串，run.js 不读 `model` 以外的模型能力），但 UI 会误导用户。

### 低优先

- **L1 AC-2 徽标文案**：`agent.js:318` 为「Codex（L1）」，PRD 要求「Codex · 实验性」（或「实验性 · 仅文本」）。
- **L2 AC-3 确认文案**：`externalEngines.js:218` 未包含 PRD 指定原句「历史步骤保留可见」「Codex 不继承本对话之前的上下文」。
- **L3 消息级引擎元信息未渲染**：`agent.js:1681-1687` 已存 `summary.backend/external`，但 `agentUi.js` 无渲染「由 Codex 执行 · thread 前缀 · 模型名」的代码（PRD §2.1/§8 要求每条 Agent 消息元信息）。
- **L4 `startedWith` 不精确**：~~`run.js:204` 在 resume 失败回退 `thread/start` 后，header 仍记 `thread/resume`~~ → **验收后已由并行改动修复**（`run.js` 在回退分支改 `startedWith = 'thread/start'`，见 §11）。
- **L5 initialize/thread 早期失败无 run 文件**：`createRun` 在 `thread/start|resume` 之后（`run.js:285`），initialize/thread 失败只有 `stream-error`（handoff P2-8）。
- **L6 Jest worker 未优雅退出告警**：`npm test` 仍打印 `A worker process has failed to exit gracefully`（外部两套真实子进程套件；`--detectOpenHandles` 未定位具体句柄）。
- **L7 打包版 env override 未按架构限制**：`probe.js:73-81` `CHAT_IN_ONE_CODEX_BIN` 无 `isPackaged` 判断（架构 §2.2 要求仅未打包/测试）；因 `configured=false` 时 `validateSelection` 拒绝运行，影响仅探测可用性显示。
- **L8 主进程未实现「以 store `chat.backend` 为准」**：`ipc.js:416-427` 只按请求 `backend` 路由；架构 §2.3 要求以 store 该 chat 的 backend 为准、不一致发 notice。渲染层本就可写 `chat.backend`，风险低，但属契约偏差。

## 9. 覆盖缺口

- **无 Electron 级外部 E2E**：`test:external` 脚本与 `test/electron/agent-external.cjs` 不存在；AC-6 重载还原、真实 preload/IPC 下的徽标/设置页/确认弹窗/回退条均未实机验证。
- **真实 Codex 冒烟未做**（见 §7），standard 权限映射（写/命令审批、工作区外读取、联网）未验证。
- 外部 run 的 `thread/resume` 二轮续用、resume 失败回退 `thread/start` + notice 无自动化测试。
- Windows 打包版 `codex.cmd`（真实 npm 安装）未实机验证（仅 `.cmd` 假包装单测）。
- 打包/安装（`npm run dist`）未做，新增文件是否随包未验证。
- 人工 UI 走查未做：外部引擎设置页、徽标、失败回退条无截图/DOM 断言（UI 工程师未出 v2.2 走查报告）。
- v2.1.1 遗留缺口仍在（V21-WS-2/6/7、V21-UI-6/10/13、UI 走查 M-07~M-12 等），与 M1 无关，仅记录。

## 10. 验收结论与建议

- M1 的**安全边界与 L1 主链路成立**：配置/路径不出主进程、路由 fail-closed、最小环境变量、cwd 主进程校验、full-auto 降级、只读拒绝审批、无伪造步骤/审批、数据只增不改、导出 `schemaVersion:2` 均经独立测试与 grep 验证。
- 但 AC 未全部达成：**AC-7 未通过**（无工作区仍可切外部），AC-1/2/3/4/5/6/17/19/26 部分通过，AC-10 属 M2 未验证；加上 **B1 阻断（standard 发布门槛 + 冒烟缺失）**，当前版本**不应对外发布**，可作 M1 内部试用（L1）但建议先修 A1–A3 与 B1。
- 建议顺序：① 按 PRD §2.3 收敛只读或补真实冒烟报告；② 补引擎入口禁用态/提示（AC-1/7/17）与 AC-19 提示；③ 隐藏模型选择器/补只读标签与输入区说明；④ 补 `test:external` E2E 与二轮 resume 测试；⑤ 修低优先项并收口 AGENTS/README 数字。

---

## 11. 验收收尾期间的并行改动（00:24–00:30，已复验）

验收结论落盘后、交接前，客户端开发在未提交工作区并行改了 3 处（未改我新增的验收测试；我复跑确认全部通过）：

1. **backendRegistry.codexPolicyFor 增加 `sandboxPolicy: { type: 'readOnly' }`**（`backendRegistry.js`）：注释称真实 codex-cli 0.147.0 的 `turn/start` 只接受对象形式、字符串形式会 `-32600`；`thread/start` 仍用字符串 `sandbox:'read-only'`。对应 `test/unit/agent-external-process.test.js` 期望同步更新；我的独立验收测试断言也由客户端同步为对象形式（`test/unit/agent-v2.2-m1-acceptance.test.js`），复跑通过。
2. **startedWith 回退修正**（`run.js`）：`thread/resume` 失败回退 `thread/start` 时 header 改为记 `thread/start`，关闭原 L4。
3. **turnId 传递**（`run.js`）：从 `turn/started`/`turn/completed`/`turn/start` 取 `turnId`，取消时 `turn/interrupt` 带 `{ threadId, turnId }`；无 `turnId` 则不发中断、直接关进程。

复验结果（00:30:58）：`npm test` **34 套件 / 418 项**；`test:electron` 60；`test:agent` 48+3；`test:stress` 7+1；`test:agent-only` 27；外部三套（含独立验收）50 项全过。上述改动仍属未提交工作区，由 Chief 统一提交。

注意：以上第 1 条说明真实 Codex 至少被拿来验证过 `sandboxPolicy` 帧形状，但**仍没有完整的真实 Codex 冒烟报告**（`docs/agent-v2.2-m1-smoke-report.md` 不存在）；PRD §2.3 的「standard 开放前置」仍未满足，B1 结论不变。

---

## 12. 与安全评审（`docs/reviews/security-review-v2.2-m1.md`，00:33 落盘）的交叉引用

- 安全评审结论为 **No-Go**：2 阻断（B1 退出时不等待/不终止外部子进程；B2 `turn/start` 的 `sandboxPolicy` 类型不符真实 Codex 0.147.0）+ 12 应修。
- 与我的验收交叉点：
  - 安全评审 **B2 已被验收收尾期并行改动修复**（`backendRegistry.codexPolicyFor` 现返回 `sandboxPolicy:{type:'readOnly'}`，`run.js` 传 `policy.sandboxPolicy`；我已复跑外部 50 项与五条基线全绿）。安全评审正文仍按 `a802051` 描述，未含此修复，需复评确认；注意其建议含 `networkAccess:false`，当前对象为 `{type:'readOnly'}`，复评时请确认是否需补。
  - 安全评审 **B1 经我核对仍成立**：`loop.js:1327-1346` `shutdownAgentRuns` 只等待内置 `activeRuns` 的 `done`，外部钩子仅 `controller.abort()`（`run.js:258`），`finally` 的 `close(3000)/killTree` 不会被 `before-quit`（`main.js:78-109`，`boundedStep(shutdownAgentRuns(1500),1600)`）等到。我的独立验收只验证了「运行中 `stop-stream` 中断」，未覆盖「应用退出时外部子进程清理」，此项应并入 M1 修复清单。
  - 安全评审 R2（主进程未以 store `chat.backend` 为权威）、R4（`CHAT_IN_ONE_CODEX_BIN` 打包版仍生效）、R5（probe/test/list 可 spawn 未配置/未启用 codex）、R9（外部 run 未登记工作区占用）与我的低优先 L7/L8 及 AC-4 相关观察一致；R11（AC-11 降档无原因提示）与我的 AC-11 结论（主进程 notice 存在、UI 提示未逐项验证）相互补充。
- 结论：M1 的**最终发布判定应以安全评审 No-Go 为准**；本报告「有条件通过」仅指 L1 功能/配置/路由/安全边界的独立验收结果。
