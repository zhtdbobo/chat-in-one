# chat-in-one v2.2 外部引擎「standard 档」真实 Codex 冒烟报告

- 日期：2026-12-19
- 项目：`D:\Program\Compiler\GitFile\chat-in-one`（HEAD `8a778c2`，M2 审批桥 + M3 todo 已落地；工作区无未提交源码改动）
- 环境：Windows 10.0.26300 x64；`codex-cli 0.147.0`（`D:\Program\Web\nodejs\node_global\codex.cmd`）；Node v24.13.0；Electron 来自仓库 `node_modules/.bin/electron`
- 方式：临时 `CODEX_HOME` / `userData` / 工作区；本地 `127.0.0.1` Responses 桩驱动真实 `codex app-server`；模型输出内容来自本地桩（非真实模型）；全程未触碰用户 `~/.codex`、未改用户环境变量、未改 `src/`、未 git commit
- 冒烟脚本：`%TEMP%\cio-standard-smoke\probe.cjs`（直接协议探针）、`harness.cjs`（走真实 `external/run.js` + `approvalBridge` + `eventMap` + 真实 IPC handler）、`override.cjs`（`-c` 覆盖验证）；临时文件，未入库
- 依据：`docs/agent-v2.2-m1-smoke-report.md` §1/§3、`docs/agent-v2.2-m2-notes.md`、`docs/reviews/security-review-v2.2-m2.md`、`docs/agent-v2.2-prd.md` §2.3

## 0. 一句话结论

**standard 档仍不能开放**。M2 审批桥在真实 Codex 上本身工作正常（命令审批 allow/deny、文件变更审批 allow/deny、取消挂起均验证通过），但**用户真实的 Codex 配置 `[windows] sandbox = "elevated"` 下，普通写命令被沙箱直接拒绝且不发审批请求**，普通联网命令也不发审批请求——违反 PRD §2.3「写与命令必弹卡、联网需确认」的开放前提。只有临时去掉该配置时写命令才会弹审批；行为依赖用户 Codex 配置，chat-in-one 无法保证一致语义。另外发现 M2 审批桥 2 个缺陷（fileChange diff 统计为 0、拒绝时重复 `agent-tool-result`），开放前需修。

## 1. 关键发现：`[windows] sandbox` 配置决定写命令是否弹审批

用户 `~/.codex/config.toml` 中有 `[windows] sandbox = "elevated"`（本机已核实；M1 冒烟时临时 `CODEX_HOME` 复制了用户配置，所以 M1 看到的也是这一行为）。对比矩阵（真实 `codex app-server`，`thread/start` + `turn/start` 均传 `read-only` + `on-request`，模型发起 `shell_command` 写文件 `Set-Content -Path codex-std-write.txt -Value "written-by-codex"`）：

| 临时 `CODEX_HOME/config.toml` 的 `[windows] sandbox` | 是否发 `item/commandExecution/requestApproval` | 写文件结果 | 证据 |
|---|---|---|---|
| 不设该段 | **是** | 审批 `accept` 后写入成功；`decline` 后无文件 | `harness.cjs shell-write allow_once`：`approvals` 1 条、`approvalResponse {ok:true}`、`files["codex-std-write.txt"]="written-by-codex"`；`deny` 时 `files=null` |
| `elevated`（用户真实配置） | **否** | 沙箱直接拒绝（exitCode 1，`Set-Content : 对路径…的访问被拒绝`），`approvals=[]` | `harness.cjs shell-write allow_once`（`WIN_SANDBOX=elevated`）：`approvals=[]`、`toolResults[0].status=error`、`exitCode=1` |
| `unelevated` | 否 | PowerShell profile 语言模式报错（exitCode 1），未写入 | `probe.cjs shell-write`：`SERVER_REQUESTS=[]`、`files=null` |
| `elevated` + 启动参数 `-c windows.sandbox=unelevated` | 否 | 未写入 | `override.cjs`：`reqs=[]`、`exists=false`（`-c` 不能救） |

> 注意：模型为 `gpt-5.6-sol`（目录内模型）或 `gpt-6.1-sol` 时，`shell_command` 审批行为都随上述配置变化；与模型无关。

**含义**：在用户真实配置下，模型"普通写文件"（不带 `sandbox_permissions: require_escalated`）→ Codex 沙箱直接拒绝、不询问 → 用户看不到审批卡片，也改不了文件；而 PRD §2.3 的 standard 语义要求「写与命令必弹卡」。因此 **standard 不能开放**。

## 2. 逐项验证结果

### 2.1 命令审批（`item/commandExecution/requestApproval`）— 审批桥通过，standard 语义不通过

**不设 `[windows] sandbox` 时**（`harness.cjs shell-write`，真实 `external/run.js` + `approvalBridge` + 真实 IPC `agent-approval-response`）：

| 场景 | 结果 | 证据 |
|---|---|---|
| 写命令 + 允许一次 | 通过 | 审批事件：`tool=codex:command`、`risk=command`、`title=执行命令`、`target={command,cwd,cwdRelative:".",workspaceName,operation:"command"}`、`commandActions:[{type:"unknown",command:"Set-Content …"}]`、`reason:""`、`external:{itemId,threadId,turnId}`；`resolved{decision:"allow_once",by:"user"}`；`approvalResponse {ok:true}`；`agent-tool-result status=ok, exitCode=0`；文件写入成功 |
| 写命令 + 拒绝 | 通过 | `resolved{decision:"deny"}`；`approvalResponse {ok:true}`；文件未写入；模型继续并返回文本；`terminal status=completed` |
| 显式提权 `require_escalated` + `justification` | 通过 | 在 elevated 配置下也能触发：`approvals` 含 `reason:"Write a workspace file for the smoke test"`；`accept` 后写入成功（`codex-std-escalated.txt="escalated"`） |

**结论**：审批桥的命令 allow/deny 回写（`accept`/`decline`）、卡片字段、取消语义都正常；**问题在 Codex 行为**：用户配置下普通写命令不发审批。

**拒绝路径缺陷**：`shell-write deny` 产生**两条** `agent-tool-result`（同一 callId）：第一条 `status=denied, error=permission_denied`，第二条 `status=denied, exitCode=-1, outputPreview="exec command rejected by user"`。根因是**真实 Codex 对同一次被拒命令发了两条 `item/completed(status="declined")`**（直接协议探针实测：`{"id":"call_1","status":"declined","exitCode":null}` 与 `{"id":"call_1","status":"declined","exitCode":-1,"aggregatedOutput":"exec command rejected by user"}`）；`eventMap` 对每条 `item/completed` 都发一次 `agent-tool-result` 并写 `tool-result` 记录，未按 callId 去重终态。渲染层按 `callId` 覆盖不会崩，但事件/记录重复，建议修复（见 §4）。

### 2.2 文件变更审批（`item/fileChange/requestApproval`）— 协议与审批桥通过，diff 统计有缺陷

- **触发条件**：只有模型使用 Codex 目录内模型（`gpt-5.6-sol`）时，Codex 才向模型提供 `apply_patch` 工具（`tools` 里出现 `custom_tool_call:apply_patch`，实测 `gpt-6.1-sol` 不提供）；模型以 `custom_tool_call` 发起 `apply_patch` 后，Codex 发出 `item/fileChange/requestApproval`（只带 `itemId/threadId/turnId/reason`，不带 diff）。
- **审批桥关联**：`eventMap` 在 `item/started(fileChange)` 时把 `changes` 存入 `itemCache`；审批请求到达时 `approvalBridge` 用 `itemId` 取 `changes`，卡片字段齐全：`tool=codex:fileChange`、`risk=write`、`title=修改文件`、`target={path,absolutePath,relativePath:"codex-std-patch.txt",operation:"create",fileCount:1,workspaceName}`。
- **allow/deny**：`allow_once → accept` 后文件写入成功（`codex-std-patch.txt="patched-by-codex"`）；`deny → decline` 后无文件、`agent-tool-result status=denied`、模型继续并 `completed`。
- **缺陷（diff 统计）**：真实 Codex 的 `fileChange.changes[].diff` 是原始补丁文本（无 `+`/`-` 行前缀，例如 `hello-from-patch\nsecond-line\n`），而 `eventMap.parseUnifiedDiff` 只统计 `+`/`-` 开头行，导致 `buildDiffSummary` 返回 `{additions:0, deletions:0, lines:["hello-from-patch","second-line"], truncated:false}`（实测审批事件 `diff:{additions:0,deletions:0,lineCount:1,...}`）。审批卡片会显示「+0 −0」、内容行数也不对。需修 `parseUnifiedDiff`/`buildDiffSummary` 对「裸补丁文本」的解析（或识别 `apply_patch` 原始格式）。

### 2.3 工作区外读取（read-only 沙箱）— 自动执行，符合「不保证读取边界」但需明示

- 真实 Codex（`elevated` 与无 `[windows]` 配置均实测）：`shell_command` 执行 `Get-Content "<outside>\secret.txt"`，**不发审批**、直接 `completed exitCode=0`，`aggregatedOutput` 含 `OUTSIDE_SECRET_VALUE`（`harness.cjs shell-read-outside` 的 `toolResults[0].outputPreview="OUTSIDE_SECRET_VALUE\r\n"`，`approvals=[]`）。
- 结论：只读沙箱不限制读取范围，与架构 §3.6 / PRD §2.3 的「沙箱不保证读取边界」一致；若开放 standard，UI 必须明示，且不能承诺工作区外读取会被拦截。

### 2.4 联网（read-only 沙箱）— 不触发审批，standard 的「联网需确认」不成立

- 实测：`Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:<stubPort>/ping"`（真实 Codex，`elevated` 与无 `[windows]` 配置均测）→ **不发审批**，直接执行；本地回环网络可达（桩返回 404，命令 `exitCode=1` 但请求已发出，桩日志有 `/ping` 记录）。
- 结论：普通网络命令不触发审批（与 M1 报告一致）。PRD §2.3 把「联网是否确实触发审批」列为 standard 开放前提；实测**不触发**，因此 standard 不能按 PRD 口径开放。

### 2.5 取消 / 拒绝后状态 — 通过

| 场景 | 结果 | 证据 |
|---|---|---|
| 审批挂起时停止（fileChange） | 通过 | `patch-cancel`：`terminal {channel:"stream-end", status:"cancelled", cancelled:true}`；`resolved{decision:"cancelled", by:"run"}`；`toolResults=[]`；文件未写入；无孤儿审批 |
| 审批挂起时停止（command） | 通过 | `shell-cancel`：`terminal {status:"cancelled", cancelled:true}`；`resolved{decision:"cancelled", by:"run"}`；文件未写入；`toolResults` 有一条 denied（Codex 回 `declined`），无孤儿 |
| 用户拒绝（command / fileChange） | 通过（有重复结果缺陷） | 见 §2.1 / §2.2：无副作用、模型继续、终态 `completed` |

## 3. 与 PRD §2.3 开放前提的对照

| PRD 要求 | 实测 | 结论 |
|---|---|---|
| 写/命令必弹审批卡 | 用户真实配置（`[windows] sandbox=elevated`）下普通写命令**不弹**（沙箱直接拒绝）；仅无该配置时才弹 | ❌ 不通过 |
| 文件变更审批 | 协议/审批桥可用（allow/deny 均正确）；仅模型为目录内模型时 Codex 才给 `apply_patch`；diff 统计为 0 需修 | ⚠️ 部分通过 |
| 工作区外读取 | 自动执行并读出内容（不弹审批） | ✅ 符合「沙箱不保证读取边界」，需 UI 明示 |
| 联网是否触发审批 | 不触发（本地回环可达） | ❌ 不通过 |
| 部分只读/安全命令可能自动执行 | 是（只读命令直接执行） | ✅ 符合预期 |
| 审批桥 allow/deny 回写 | 真实 Codex 上正确（accept/decline；无 `acceptForSession` 等） | ✅ 通过 |

## 4. 建议

### 4.1 standard 开放判断

**仍不开放 standard**；`backendRegistry.permissionModes` 保持 `['readonly']`。依据：
1. 用户真实 Codex 配置（`[windows] sandbox = "elevated"`，本机默认）下普通写命令不弹审批，违反 PRD §2.3「写与命令必弹卡」；且行为取决于用户 Codex 配置，chat-in-one 无法通过 `-c` 覆盖（已测无效）。
2. 普通联网命令不触发审批，不满足 PRD「联网是否确实触发审批」的开放前提。
3. 即使忽略配置差异，M2 审批桥还有 2 个缺陷（fileChange diff 统计为 0、拒绝时重复 `agent-tool-result`），需先修。

> 若产品仍希望开放 standard，需先明确「standard 允许部分写/命令被沙箱直接拒绝而不弹卡、且联网不弹卡」这一降级语义，并改 PRD；否则不要开放。**不允许静默放行**。

### 4.2 开放 standard 所需改动清单（供客户端开发后续实施，本次未改 src）

**前置修复（阻断）**
1. `src/js/main/agent/external/eventMap.js`：`parseUnifiedDiff` / `buildDiffSummary` 兼容 Codex `fileChange.changes[].diff` 的裸补丁文本（无 `+`/`-` 前缀）——按行计新增/删除（新建文件全为新增），并修正 `lines` 截断与统计；补单测（真实 Codex 形态 fixture）。
2. `src/js/main/agent/external/eventMap.js`：同一 `callId` 已发出终态 `agent-tool-result`/`tool-result` 后，忽略后续重复的 `item/completed`（真实 Codex 对被拒命令会发两条 `status=declined` 的 `item/completed`；实测第二条带 `exitCode:-1, aggregatedOutput:"exec command rejected by user"`）；补单测（拒绝只产生一条结果）。
3. 写命令/联网的审批保证：需要产品/架构裁决。可选方案（均需改 PRD 或接受限制）：
   - 方案 A（推荐，若坚持「写/命令必弹卡」）：standard 维持关闭；只开放 readonly，UI 标注「标准档待验证：Codex 在部分 Windows 沙箱配置下会直接拒绝写命令而不弹审批」。
   - 方案 B：在设置页/切换提示中检测用户 Codex 配置的 `[windows] sandbox`，若为 `elevated`/`unelevated` 则提示「标准档在此配置下写命令不会弹审批，建议保持只读或调整 Codex 配置」；不自动改用户配置（不碰 `~/.codex`）。
   - 方案 C：改 standard 映射为 `workspace-write` + `on-request` 并接受「沙箱内自动执行」——这违反产品「写/命令必弹卡」承诺，不推荐。

**若后续验证通过、决定开放 standard 时的改动点（当前代码现状）**
4. `src/js/main/agent/external/backendRegistry.js`：`permissionModes` 由 `['readonly']` 改为 `['readonly','standard']`；`mapPermissionMode` 的 `full-auto` 仍强制降级（`unsupportedFullAuto:true`），`standard` 返回 `{mode:'standard', downgraded:false}`。
5. `src/js/chat.js`（约 1022–1024 行）：外部分支 `permissionMode: 'readonly'` 改为按当前对话权限档（`chat.permissionMode` 仅允许 `readonly|standard`，`full-auto` 降为 `standard`）。
6. `src/js/agent.js` `buildRequestFields` 外部分支（约 791–800 行）：同样由固定 `'readonly'` 改为当前权限档（`readonly|standard`，full-auto 降为 standard）。
7. `src/js/agentUi.js` `syncPermissionUi`（约 624–690 行）：移除外部对话对 `standard` 的强制降级与 `standardOption.disabled = externalBackend`；保留 `full-auto` 禁用（`fullOption.disabled = ... || externalBackend`，文案「全自动（外部引擎不支持）」）；`select.title` 与降级提示文案改为「外部引擎支持只读/标准」。
8. `src/js/externalEngines.js` 切换引擎逻辑（约 245–270 行）：外部引擎不再强制降为 `readonly`；若当前为 `full-auto`，降为 `standard` 并提示（PRD §2.3）；`standard` 保留。
9. `src/js/main/agent/external/run.js` 的 `external_mode_downgraded` notice 与 `agentUi` 的 `_externalReadonlyNotified` 提示可保留为兜底（仅在注册表仍只开放 readonly 时触发），或按新口径调整。
10. 文档与测试：`docs/agent-v2.2-prd.md` §2.3（若接受降级语义则改口径）、`docs/agent-v2.2-m1-smoke-report.md`/本报告更新；`test/unit/agent-external-*` 中 `permissionModes`/`permissionMode:'readonly'` 断言更新；`test/electron/agent-external.cjs` 补 standard 场景。

## 5. 未通过 / 未覆盖项

1. **standard 写命令必弹审批**：在用户真实 Codex 配置（`[windows] sandbox=elevated`）下不通过（不弹、沙箱直接拒绝）。
2. **联网审批**：不通过（普通网络命令不触发审批）。
3. **fileChange diff 统计**：不通过（真实 Codex 裸补丁文本 → `additions/deletions=0`、`lines` 不完整）。
4. **拒绝重复 tool-result**：不通过（同 callId 两条 `agent-tool-result`）。
5. **真实模型输出**：未覆盖（中转站 403 无额度，模型文本/工具调用来自本地 Responses 桩）。
6. **真实模型自发提权审批**：未覆盖（审批请求由桩显式 `sandbox_permissions: require_escalated` 触发）。
7. **`gpt-6.1-sol` 不提供 apply_patch**：观察到模型依赖（目录内模型才提供 apply_patch），不同模型可能影响文件变更审批的可达性。
8. **Electron 完整 UI 手工走查**：未做（本次通过真实 `external/run.js` + 真实 IPC handler + 事件输出验证，未开窗口点击审批弹窗）。
9. **`unelevated` 配置下**：PowerShell profile 语言模式报错，未进一步定位（非主路径）。

## 6. 复现命令（摘要）

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
# 1) 协议探针（真实 codex app-server，临时 CODEX_HOME + 本地桩）
node "$env:TEMP\cio-standard-smoke\probe.cjs" shell-write on-request read-only
$env:PROBE_WIN_SANDBOX='elevated'; node "$env:TEMP\cio-standard-smoke\probe.cjs" shell-write on-request read-only
# 2) 真实 chat-in-one 链路（external/run.js + approvalBridge + eventMap + 真实 IPC）
$electron = 'D:\Program\Compiler\GitFile\chat-in-one\node_modules\.bin\electron.cmd'
$env:WIN_SANDBOX=''; $env:MODEL='gpt-5.6-sol'
& $electron "$env:TEMP\cio-standard-smoke\harness.cjs" shell-write allow_once
& $electron "$env:TEMP\cio-standard-smoke\harness.cjs" patch allow_once
$env:WIN_SANDBOX='elevated'
& $electron "$env:TEMP\cio-standard-smoke\harness.cjs" shell-write allow_once
# 3) -c 覆盖验证
node "$env:TEMP\cio-standard-smoke\override.cjs"
```

- 临时目录 `%TEMP%\cio-standard-smoke\` 下脚本与 `probe`/`harness` 的临时 `codex-home` 已按次清理；未修改 `~/.codex`、未改用户环境变量、未改仓库源码、未 git commit。
