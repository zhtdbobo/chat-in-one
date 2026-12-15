# chat-in-one v1.2.5 改造前测试基线报告

- 报告日期：2026-12-14（Asia/Shanghai）
- 测试对象：`D:\Program\Compiler\GitFile\chat-in-one`（Electron 桌面 AI 聊天客户端 v1.2.5）
- 测试目的：在 Agent 级改造（多轮工具循环、内置本地工具、权限审批、过程持久化）开始前，记录可复现的测试基线，并盘点现有测试对 Agent 能力的覆盖缺口。
- 本次执行约束：只读测试，不修改源码、测试断言、测试数据；未执行 `git clean` / `git checkout` / `git stash`；未触碰用户未提交文件。

## 1. 运行环境

| 项目 | 值 |
|---|---|
| 操作系统 | Microsoft Windows 11 Home China，版本 10.0.26300，64 位 |
| Shell | PowerShell（DS Bot 托管命令） |
| Node.js | v24.13.0 |
| npm | 11.21.2 |
| Electron | 43.2.0（`node_modules/electron/package.json` 与 `electron.exe --version` 均为 43.2.0；内嵌 Node 运行时 v24.18.0） |
| Jest | 30.3.0 |
| 网络 | 测试全部使用本地 mock / 回环 HTTP（127.0.0.1），未调用真实服务商 API |
| 显示环境 | Electron 测试使用隐藏窗口（`show:false`），未做人工界面走查、截图比对或安装包测试 |

## 2. Git 基线

| 项目 | 值 |
|---|---|
| 分支 | `master`（跟踪 `origin/master`） |
| 基线提交 | `0f6c5da3a7f972518cbf473fc0480ecae972c5be` — `release: v1.2.5`（2026-10-12 00:08:29 +0800） |
| 测试前 `git status` | 仅 `?? release-notes-v1.2.5.md`（用户既有未跟踪文件，只报告，未改动或删除） |
| 测试前已跟踪文件改动 | 无（`git diff` 为空） |
| 测试期间并行出现 | `?? docs/agent-mode-prd-v1.md`（创建于 22:04:37，由团队其他成员写入，非测试产生，未改动） |
| 测试后已跟踪文件改动 | 无（`git diff` 仍为空）；新增本报告 `docs/baseline-test-report.md`；`npm run build:assets` 重新生成 highlight 资源但内容无 diff |

结论：没有覆盖、清理或修改任何用户未提交的改动。

## 3. 测试结果总览

| 命令 | 退出码 | 结果 | 耗时（墙钟） | 备注 |
|---|---|---|---|---|
| `npm test`（实际执行 `npm test -- --ci`，即 `jest --ci`） | 0 | 12 个套件全部通过，131/131 用例通过，0 失败，0 快照 | Jest 自报 2.274s；含 npm 启动共 6.99s | 有预期内的 `console.warn` / `console.error` 日志（见 4.2），非失败 |
| `npm run test:electron` | 0（修正环境变量后） | 61/61 项检查通过 | 5.21s（含 pretest `build:assets`） | 首次运行因环境变量 `ELECTRON_RUN_AS_NODE=1` 失败，详见 4.1 |
| `npm run test:stress` | 0（修正环境变量后） | 8/8 用例通过 | 24.35s（含 pretest `build:assets`） | 最大输入/输出各 5,000,000 字符；详见 3.3 |

### 3.1 Jest 套件明细

全部通过：`test/unit/updater.test.js`、`test/unit/network.test.js`、`test/unit/long-text.test.js`、`test/unit/window.test.js`、`test/unit/model-parameters.test.js`、`test/unit/store.test.js`、`test/unit/stream.test.js`、`test/unit/ipc.test.js`、`test/unit/stream-regressions.test.js`、`test/unit/renderer-regressions.test.js`、`test/integration/app.test.js`、`test/integration/main-lifecycle.test.js`。

需要说明的是，AGENTS.md 写的是 131 tests / 12 suites，与本次实测一致。

### 3.2 Electron 渲染进程冒烟（`test/electron/renderer-smoke.cjs`）

输出 JSON：`{"passed":61,...}`，61 项 `checks` 全部为 `true`，退出码 0，含 `assert.deepEqual(errors, [])`（无渲染进程 JS/资源加载错误）。覆盖：

- 浏览器端 highlight.js 加载、可信代码按钮保留、不可信控件/事件被清除、思考控件 ID 唯一
- 模型列表获取对话框（全选/反选、已加入目录默认勾选、取消/确认、仅勾选项入目录、保留原始元数据、显示名与请求 ID 分离）
- 模型详情折叠、只读展示、未发布默认值保持未知、固定参数不可覆盖
- 会话级温度/Top P 覆盖保存/恢复默认/切换模型隔离/公共字段保持；旧输出与历史条数字段被忽略
- 发送锁定、重复发送拦截、停止忽略迟到片段、对比模式多列生命周期、错误状态保留、同名服务商隔离
- 预览沙箱内 JS/完整 HTML 执行且无法访问应用 bridge

### 3.3 Electron 长文本/流式压力（`test/electron/long-text-stress.cjs`）

真实 renderer + preload + IPC + 网络解析 + 本地磁盘存储，全部 HTTP 走 127.0.0.1 回环。8 个用例全部通过（`{"passed":8,"largestInputChars":5000000,"largestOutputChars":5000000}`）：

| mode | 输入字符 | 输出字符 | 首片段 ms | 总耗时 ms | 最大事件循环间隔 ms | 消息状态 |
|---|---:|---:|---:|---:|---:|---|
| million | 1,000,000 | 1,000,000 | 324 | 1159 | 162 | truncated |
| five-million | 5,000,000 | 5,000,000 | 576 | 5533 | 315 | truncated |
| json | 1,000,000 | 1,000,000 | 288 | 291 | 72 | complete |
| terminal-only | 1,000 | 10,000 | 114 | 1126 | 29 | complete |
| eof | 1,000 | 8 | 109 | 109 | 22 | interrupted |
| idle | 1,000 | 8 | 114 | 3119 | 37 | error |
| cancel | 1,000 | 40,960 | 115 | 263 | 22 | cancelled |
| comparison | 10,000 | 1,000,000 ×2 | 104 | 549 | 74 | truncated ×2 |

说明：`truncated` 是预期状态，夹具对需截断用例发送 `finish_reason: "length"`，验证输出上限终止被正确标记；`idle` 使用 `CHAT_IN_ONE_STREAM_IDLE_TIMEOUT_MS=3000`；长输出 >30,000 字符进入纯文本分页且不把全文写入 DOM `data-raw`；复制/持久化/重载后全文逐字符校验（SHA-256），且每次运行后通过真实 `get-chats` IPC 重载渲染。

## 4. 失败与异常明细

### 4.1 `npm run test:electron` 首次运行失败（环境问题，非产品缺陷）

- 失败现象：命令退出码 1，耗时 1.61s，无任何用例执行。
- 错误摘要：

  ```
  D:\Program\Compiler\GitFile\chat-in-one\test\electron\renderer-smoke.cjs:8
  app.setPath('userData', fs.mkdtempSync(...));
  TypeError: Cannot read properties of undefined (reading 'setPath')
      at Object.<anonymous> (...\renderer-smoke.cjs:8:5)
      ...
      at node:electron/js2c/node_init:2:18095
  Node.js v24.18.0
  ```

- 根因：当前 Shell 环境预置了 `ELECTRON_RUN_AS_NODE=1`。该变量使 `electron.exe` 以纯 Node 模式运行，`require('electron')` 不再返回 Electron API（`app` 为 `undefined`）。当时 `electron.exe --version` 输出 `v24.18.0` 即为此现象。
- 处理与验证：仅对子进程移除该变量（`Remove-Item Env:ELECTRON_RUN_AS_NODE`）后重跑，`electron.exe --version` 恢复为 `v43.2.0`，测试 61/61 通过。未修改仓库内任何文件。
- 影响与建议：DS Bot 等自动化环境默认继承 `ELECTRON_RUN_AS_NODE=1`；CI/团队执行 `test:electron`、`test:stress` 前必须确保该变量未设置，否则会被误报为产品失败。建议在测试脚本/CI 说明中显式清除该变量（本次未改代码）。

### 4.2 Jest 日志中的非失败输出（已知且预期）

- `test/unit/window.test.js`：`console.warn Could not update native titlebar: Titlebar overlay is not enabled`（window.js:143），是 mock 环境下的预期分支。
- `test/unit/store.test.js`：`console.error Error parsing settings file, using defaults: SyntaxError ... "invalid json"`（store.js:106），用于验证损坏 JSON 回退默认值的容错用例。

无其它失败、跳过或 flaky 重试。

## 5. 现有测试覆盖面盘点（与 Agent 改造相关）

| 领域 | 已有覆盖 | 证据/位置 |
|---|---|---|
| 流式解析与错误 | SSE/JSON 自动识别、分片 UTF-8、仅 `[DONE]`、`finish_reason` 宽限期、HTTP 200 错误帧、提前 EOF、空闲超时、错误上报与部分输出保留 | `stream-regressions.test.js`、`stream.test.js`、`long-text-stress.cjs` |
| MCP（普通聊天两轮） | 仅一轮工具调用：工具列表注入 → `callTool` → 第二次请求；工具参数碎片解析；等待工具时停止会取消并关闭 transport；连接中停止；只取消指定 requestId；服务器关闭清理 | `stream-regressions.test.js`、`stream.test.js` |
| 取消与超时 | 渲染进程停止保存 `cancelled` 并忽略迟到 chunk/completion/error；主进程按 requestId abort；流空闲超时（默认 180s，env 可覆盖） | `renderer-regressions.test.js`、`stream-regressions.test.js` |
| 请求生命周期/并发 | 发送前锁定、重复发送拦截、对比模式多列全部结束才解锁、错误与部分内容保留、同名服务商隔离 | `renderer-regressions.test.js`、`renderer-smoke.cjs` |
| 长文本/上下文 | 100 万/500 万字符输入输出、Unicode 分片、分页 >30,000 字符、复制/落盘全文一致、上下文估算提示但不截断、高频 chunk 批处理 | `long-text.test.js`、`renderer-regressions.test.js`、`renderer-smoke.cjs`、`long-text-stress.cjs` |
| 持久化 | `electron-store` 兼容层/损坏 JSON 回退/迁移/API key 保护；消息落盘后经真实 `get-chats` 重载；分页/滚动渲染 | `store.test.js`、`long-text-stress.cjs` |
| 其他回归 | 模型参数覆盖校验/隔离/撤销、模型目录元数据、服务商请求回退、IPC 注册、托盘/窗口清理、更新器安装安全、预览沙箱隔离 | 各单测/集成/冒烟 |

## 6. Agent 改造覆盖缺口与建议

当前仓库 `src/` 中尚无 Agent 模式、内置本地工具、审批、步骤持久化相关实现（全仓搜索 `agent/approval/workspace/审批/步骤` 无对应业务代码），因此以下能力目前为**零自动化覆盖**或仅有局部基础能力测试。结合 `docs/agent-mode-prd-v1.md` 的验收标准（编号 AC1–AC12）给出缺口：

| 能力 | 现有覆盖 | 缺口 | 建议测试类型 | 优先级 |
|---|---|---|---|---|
| 多轮工具循环（≥N 轮、多工具并行、步数上限 25/50、工具报错继续、同一工具连续失败 3 次暂停、usage 汇总） | 仅 MCP 固定一轮工具+第二轮回复（`stream-regressions.test.js`） | 没有循环状态机、没有多轮/多工具、没有步数上限、没有失败计数与暂停、没有每轮 usage/计时汇总测试；循环终止条件与消息拼装未覆盖 | Jest 单测：mock fetch + 工具，覆盖 0/1/N 轮、多工具调用、混合文本+工具、上限停止提示、错误回传继续、连续 3 次失败暂停、非法 JSON 参数、未知工具；集成测试用回环 HTTP 跑 ≥5 轮；Electron E2E 跑完整 5 步任务 | P0 |
| 取消/超时（生成中、工具执行中、等待审批、轮次之间） | 停止渲染态、停止进行中的工具/连接、流空闲超时 | 未覆盖等待审批期间取消、本地工具执行中超时/取消、轮次间隔超时、取消后不得再发起任何请求、未完成步骤标“已取消”、进程/子进程清理、取消与批准竞态、计时器泄漏 | Jest 单测按阶段驱动 AbortSignal/超时并断言后续 fetch/工具调用次数为 0；Electron E2E 在每阶段点停止并检查 UI 恢复与步骤状态；子进程清理断言 | P0 |
| 权限审批与工作区边界（AC2/3/4/11/12 安全红线） | 无 | 只读自动执行 vs 写/命令需审批的策略矩阵；未批准绝不执行；允许一次仅执行一次；拒绝回传模型；审批卡片字段完整性校验；工作区越界（`..`、绝对路径、盘符/大小写、符号链接/junction、UNC、长路径）；重启后待审批失效；模型重试绕过防护 | 单测：策略函数与审批门控（含“任何路径变体”参数化表）；集成：桌面端审批 IPC 流程；Electron E2E：卡片字段缺失不弹窗、允许/拒绝流程、退出重启后失效；安全负向测试独立成组 | P0 |
| 内置本地工具（查看/列目录/读/grep/写/编辑/终端/网页抓取） | 无 | 各工具正常/边界/错误路径；只读工具不写盘；编辑的替换语义与冲突；终端 Windows 引号/编码/非零退出/超时/输出截断；抓取超时/404/重定向/超大响应；输出超长截断与步骤摘要；工作区外拒绝 | Jest 单测（临时目录、临时 HTTP 服务）逐工具参数化；集成/Electron 压测：大文件、大量 grep 结果、长命令输出、并发步骤 | P0（安全/正确性）、P1（体验细节） |
| 过程持久化与恢复（AC8/9/12） | 仅最终消息落盘重载；导出/导入对话逻辑存在但**无自动化测试** | 步骤级数据（工具名、参数/结果摘要、状态、耗时、审批结果）落盘与重启还原；退出时执行中步骤标“因退出而中断”；“继续”从断点重发与已写文件不回滚提示；待审批重启失效且不自动执行；导出/导入往返一致；旧版无步骤数据导入兼容；写入原子性/崩溃半写恢复 | 单测：store schema 迁移与回退；集成：模拟退出（销毁进程/重建 store）后重新加载断言；Electron E2E：真实落盘+重启窗口；导入旧版 fixture 与导出再导入往返；写盘故障注入 | P0 |
| 长文本/上下文（Agent 场景） | 单轮 500 万字符、分页、上下文提示不截断、模型参数省略 | 没有多轮累计上下文估算、工具大输出截断后回传模型、步骤卡片内超长参数/输出渲染与折叠、步骤数量多时渲染性能/内存、上下文压力提示；长文本与步骤卡片组合 | 单测：多轮 token 估算累加、截断边界；Electron 压测扩展：50 步任务 + 每步大输出、DOM 节点/事件循环间隔阈值 | P1 |
| MCP 会话 | 普通聊天两轮、取消/关闭、清理 | Agent v1 明确不接入 MCP 循环（PRD 第 4 节），但需守住普通聊天 MCP 两轮零退化；工具名冲突、服务端崩溃/中途断开、schema 校验仍缺 | 保留现有回归；新增工具名冲突与服务中途崩溃用例；Agent 改造后重跑现有 MCP 回归作为门禁 | P1（回归）/ P2（扩展） |
| 模式互斥与兼容（AC1/10） | 现有普通聊天/对比模式基线（131+61 项） | Agent 与对比模式互斥及原因提示；会话级模式切换保留历史；旧对话默认普通聊天；全局设置新增项（步数上限、最近工作区）持久化与旧数据兼容；Agent 会话不显示联网/ MCP 工具盒 | 渲染进程 VM 单测 + Electron 冒烟新增用例；旧版本 settings/chats fixture 兼容测试 | P1 |
| 步骤展示与导出 UI（AC5/6/7） | 现有消息渲染/对比/长文本 UI 测试 | 步骤卡片各状态（执行中/成功/失败/已取消/待审批）、折叠展开、实时刷新、最终结论优先展示、失败/取消/上限醒目状态、总步数与 token 展示 | Electron 冒烟新增 DOM 断言（可复用现有 `renderer-smoke.cjs` 结构）；截图仅作辅助 | P1 |
| 性能/安装升级（PRD 成功指标） | 无 Agent 相关性能测试；NSIS 安装/升级未测 | 多步骤长任务下的内存/事件循环响应；升级安装后旧数据可读；`npm run pack/dist` 产物启动冒烟 | 扩展 `long-text-stress.cjs` 为 Agent 压力脚本；打包产物冒烟脚本（手工/CI 可选） | P2 |

## 7. 建议新增测试的优先顺序（改造期门禁）

**P0（每个合入必须跑，安全红线 + 核心闭环）**
1. 审批与工作区边界安全测试（策略矩阵、越界路径参数化、未批准零副作用、重启待审批失效、审批与取消竞态）。
2. 多轮工具循环状态机单测（≥5 轮、多工具、步数上限、工具失败继续与连续 3 次暂停、usage/耗时汇总）。
3. 取消/超时全阶段测试（生成/工具/审批/轮次间；取消后无新请求、无泄漏子进程、步骤状态正确）。
4. 过程持久化与恢复测试（步骤落盘、重启还原、退出中断标记、继续/放弃、导出导入往返、旧数据兼容）。
5. 回归门禁：现有 `npm test`、`npm run test:electron`、`npm run test:stress` 全部保持通过（注意清除 `ELECTRON_RUN_AS_NODE`）。

**P1（功能验收必需）**
6. 内置本地工具逐项单测与集成（含 Windows 路径/引号/编码/超时/输出截断）。
7. 步骤卡片 UI 与模式互斥/切换的 Electron 冒烟用例。
8. MCP 普通聊天两轮回归 + 工具名冲突/服务中断用例；Agent 模式下 MCP 入口隐藏断言。
9. Agent 长文本/多步上下文的压力扩展用例。

**P2（后续加固）**
10. 崩溃/断电恢复、写盘故障注入、并发/竞态模糊测试。
11. NSIS 安装/升级冒烟与打包产物启动验证。
12. 性能基线与长时间运行（多步骤任务内存/事件循环/磁盘增长）。

## 8. 结论与风险

- 改造前基线**全部通过**：Jest 131/131（12 套件）、Electron 冒烟 61/61 检查、Electron 压力 8/8 用例，退出码均为 0；未发现产品失败用例。
- 唯一失败是首次 `test:electron` 的运行环境问题（`ELECTRON_RUN_AS_NODE=1`），清除后通过；见 4.1。
- Agent 改造所需的权限审批、多轮本地工具循环、步骤持久化/恢复、工作区边界等能力目前**没有实现，也没有任何自动化测试覆盖**；现有测试只能保护普通聊天、对比模式、MCP 两轮、长文本与基础存储的既有行为。
- 最大风险：安全红线（未经审批的写/命令执行、工作区越界）与重启恢复（待审批误执行、步骤丢失）在改造后缺少自动化门禁；其次是停止/超时在各新阶段（尤其是审批等待、工具执行中）的竞态与资源泄漏。建议按第 7 节 P0 清单先建测试骨架，再进入功能开发。

## 9. 复现命令

```powershell
Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
git status --porcelain=v1 -b
git log -1 --format="%H %ad %s" --date=iso

# Jest
npm test -- --ci

# Electron 测试前需清除继承的环境变量（本机 DS Bot 环境默认设置）
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& .\node_modules\electron\dist\electron.exe --version   # 应为 v43.2.0
npm run test:electron
npm run test:stress
```

本次运行日志（临时目录，不在仓库内）：`%TEMP%\chat-in-one-jest.log`、`%TEMP%\chat-in-one-electron2.log`、`%TEMP%\chat-in-one-stress.log`。

## 10. 本次未执行的验证（明确声明）

- 未运行 `npm run pack` / `npm run dist`（安装包构建、NSIS 安装/升级兼容未验证）。
- 未做真实服务商 API 联调、真实 MCP 服务器进程联调（仅 mock 与回环 HTTP）。
- 未做人工界面走查、深浅主题截图比对、多分辨率/DPI 兼容测试。
- 未修改任何源码、测试断言或测试夹具；未运行任何会清理工作区的 git 命令。
