# chat-in-one v2.2 命令沙箱最小加固记录（W109）

- 日期：2026-12-19
- 基线：HEAD `8a778c2`（M3 已完成并提交）
- 依据：`docs/reviews/sandbox-research.md` §4（12 条最小加固清单）与 §4.1（验收勾选表）；`docs/agent-v2.2-borrowed-designs.md` §1 阶段 A（v2.2 只做预研 + 最小加固，不承诺 OS 级沙箱）
- 约束：未改 `package.json` version（2.1.1），未 git commit；测试前清 `ELECTRON_RUN_AS_NODE`；不改 `docs/` 其他既有结论（仅勾选 §4.1 清单并新增本文件）。

## 1. 12 条清单逐条状态

| # | 清单 | 状态 | 落点与说明 |
|---|---|---|---|
| 1 | 新增纯函数 `classifyCommandRisk(command)` → `{level:'attention'|'normal', tags:[]}`；命中不拦截；启发式非沙箱 | **已做** | `src/js/main/agent/tools/shell.js`：表驱动 `COMMAND_RISK_RULES`，大小写不敏感、命令段锚定 + 词边界；空串/非字符串/超长不抛错；未命中也写明「启发式，未拦截」 |
| 2 | 五类危险标签 | **已做** | `recursive_delete`（rm -rf / rd /s / del /s / Remove-Item -Recurse -Force）、`download_and_execute`（curl\|sh、wget\|bash、iwr\|iex、Invoke-Expression、certutil -urlcache/-decode）、`system_modify`（C:\Windows、%SystemRoot%、Program Files、reg add HKLM/HKCU、sc config、schtasks）、`credential_path`（%USERPROFILE%\.ssh、.aws、.git-credentials、.npmrc、.env、Login Data/Cookies、%APPDATA%）、`network_tool`（curl/wget/Invoke-WebRequest/iwr/nc/ssh/ftp…） |
| 3 | 标注进 `impact` 与审批卡片 | **已做** | `prepareCommand` 的 `impact` 追加「风险提示（启发式，未拦截）：<标签>」（无命中则原样）；`displayArgs` 增加 `riskTags`/`riskLevel`（仅展示）；`args`/`target`/`timeoutMs` 不变；`loop.js displayArgsFor` 给 `agent-tool-call` 也带 riskTags/riskLevel；`agentUi.collectApprovalView` 读 `approval.riskTags`/`args.riskTags`，审批卡新增 `data-field="riskTags"` 行并写进 `impact` 文案；审批卡命令区新增「超时」字段（`data-field="timeout"`） |
| 4 | 危险命令标注测试断言 | **已做** | `test/unit/agent-tools.test.js`：5 类各正例 + 近义反例（`echo rm -rf`、`echo remove-item -recurse`、`echo curl …`、`echo windows`、`echo ssh`、`echo environment`、`echo %APPDATA%` 属正例等）；`prepareCommand` 返回 `args`/`target`/`timeoutMs` 与改造前一致；不抛错（空串/超长/非字符串） |
| 5 | 显式 cwd 展示与校验保持 | **已做** | `resolveInside`/`revalidateInside` 原样；`displayArgs.cwd` 用 `resolved.relative`、`target.cwd` 用 `resolved.absolute`；新增测试断言 cwd 被规范化（`./src/nested/../` → `src`）、越界仍 `outside_workspace` |
| 6 | 环境变量最小白名单断言 | **已做** | `test/unit/agent-tools.test.js`：`minimalEnvironment()` 含 PATH/SystemRoot/SystemDrive/PATHEXT/ComSpec/TEMP/TMP/USERPROFILE/APPDATA/LOCALAPPDATA/NUMBER_OF_PROCESSORS；不含哨兵 `CHAT_IN_ONE_TEST_SECRET`/`OPENAI_API_KEY`/`AWS_SECRET_ACCESS_KEY`/`NODE_OPTIONS`/`ELECTRON_RUN_AS_NODE`；`NoDefaultCurrentDirectoryInExePath === '1'`；Windows PATH 前两项 System32/SystemRoot |
| 7 | `AGENT_GUIDANCE` 文案要点 | **已做** | `src/js/main/agent/context.js` 新增第 9 条：「run_command 以当前用户权限运行，不是沙箱：可访问工作区外文件与网络；不要用命令绕过工作区边界，不要读取工作区外或凭据文件（.env、私钥、.npmrc、.git-credentials 等）；用户要求访问工作区外时先说明并取得同意。」 |
| 8 | full-auto/审批文案与能力一致验收 | **已做** | `FULL_AUTO_CONFIRMATION_FACTS` 原文保留（含「不是沙箱」「可访问工作区外」「可访问网络」「无回滚」）；新增静态门禁：`agent-loop.test.js` 断言 facts 含 4 个关键词，并扫描 `src/**/*.{js,html,css}` + `index.html` 不得出现「full-auto/全自动 … 受沙箱保护/已启用沙箱/在沙箱内运行/安全沙箱」的正面表述（现有 `index.html` 的「非沙箱」等否定表述不受影响） |
| 9 | `readonly` 强校验保持 | **已做** | 未改 `permissions.js`；新增 `agent-loop.test.js` 回归：readonly 下 `run_command` 返回 `permission_mode_denied`、不发 `agent-approval-request`、不进 broker、`tool-start` 为 0。`READONLY_ALLOWED_TOOLS` 保持 M3 状态（`list_dir/read_file/grep/fetch_url/todo_write`，todo_write 为 M3 展示型只读工具）；`agent-permissions.test.js` 既有断言全绿 |
| 10 | 运行记录显式声明 `sandboxMode:'none'` / `enforcement:'none'` | **已做** | `session.js`：`createRun` header、index entry、`buildRunSummary` 的 `agent`、`listRuns` 都恒写 `none`；读取旧记录缺字段时 `_parseRunFile` 归一为 `none`（不回填 full/true）；`loop.js`：`agent-run-start`、`stream-end`、`run_start` 的 `permission-mode` 记录、`notePermissionModeChange` 的 `permission-mode` 记录都带 `sandboxMode:'none'`/`enforcement:'none'` |
| 11 | 不改变现有边界与不变量 | **已做** | 未动 `executeCommand` 的 spawn/timeout/取消/进程树/输出截断/`windowsVerbatimArguments`；未动 `resolveInside`/`revalidateInside`；未动 `workspaces.js`/`filesystem.js`/`search.js`/`web.js`；未增依赖；`run_command` 仍 `permission:'ask'`、`risk:'command'` |
| 12 | 交付物与验收门禁 | **已做** | `agent-tools.test.js`（+5 项）、`agent-loop.test.js`（+6 项）、`agent-todo.test.js`（+1 项审批卡风险/超时渲染）、`agent-session.test.js` 既有全绿；`docs/reviews/sandbox-research.md` §4.1 勾选表已逐条打勾；本文件记录改动 |

## 2. 改动文件

- `src/js/main/agent/tools/shell.js`：`COMMAND_RISK_RULES`、`classifyCommandRisk`、`commandSegments`；`prepareCommand` 的 `impact`/`displayArgs` 增加风险字段（`riskTags`/`riskLevel`），`args`/`target`/`timeoutMs` 不变。
- `src/js/main/agent/loop.js`：`displayArgsFor` 给 `run_command` 带 `riskTags`/`riskLevel`；run header、`agent-run-start`、`stream-end`、`permission-mode` 记录、`notePermissionModeChange` 写 `sandboxMode:'none'`/`enforcement:'none'`。
- `src/js/main/agent/session.js`：`createRun` header、index entry、`buildRunSummary`、`listRuns`、`_rebuildIndex` 恒写 `sandboxMode:'none'`/`enforcement:'none'`；`_parseRunFile` 读旧记录归一为 `none`。
- `src/js/main/agent/context.js`：`AGENT_GUIDANCE` 新增第 9 条（run_command 不是沙箱）。
- `src/js/agentUi.js`：审批卡命令区新增「超时」字段；`collectApprovalView` 读 `riskTags`；`createApprovalItem` 渲染 `data-field="riskTags"` 风险提示行；命令 `impact` 文案补「命令以当前用户权限运行，可访问工作区外的文件与网络」。
- `test/unit/agent-tools.test.js`：+5 项（5 类正负例、不抛错、prepare 不变、cwd 规范化、环境白名单）；既有 displayArgs 断言更新为 `toMatchObject`（含 risk 字段）。
- `test/unit/agent-loop.test.js`：+6 项（风险标注进审批、安全命令无风险行、GUIDANCE 文案、FULL_AUTO facts + 全仓静态门禁、readonly 强校验、run header/记录/summary 的 none 字段与旧记录归一）。
- `test/unit/agent-todo.test.js`：+1 项（审批卡显示超时与风险标签，安全命令无风险行）。
- `docs/reviews/sandbox-research.md`：§4.1 验收勾选表逐条打勾（仅此节改动）。
- `docs/agent-v2.2-sandbox-notes.md`（新增）：本文件。

## 3. 测试结果（清 `ELECTRON_RUN_AS_NODE`）

- `npm test -- --ci --runInBand`：**39 套件 / 517 项**全过（基线 39/505；+12 项：agent-tools +5、agent-loop +6、agent-todo +1）
- `npm run test:electron`：passed 60
- `npm run test:agent`：main 48 + crash 1 + verify 3
- `npm run test:stress`：7 + 1

## 4. 明确不做（v2.2 范围外）

- 不实现 OS 级沙箱（Windows 受限令牌/ACL 等留给 v2.3+）；`classifyCommandRisk` 是启发式标注，命中不拦截、未命中不代表安全。
- 不新增 `sandbox_denied` / `runner_error` / `SANDBOX_UNAVAILABLE` 错误码（v2.3 完整执行器范围）。
- 不改 `executeCommand` 的 spawn/timeout/输出/进程树行为，不改文件/搜索/抓取的工作区边界。
