# v2.3 M4 沙箱 S4 收尾记录（G1–G6）

日期：2026-12-20 ｜ 基线：v2.3.0（a35a2b7 → 当前 HEAD b24bd28）｜ 实施：安全工程师（#W147）

依据 `docs/reviews/security-review-v2.3.md` §4 的 G1–G6 建议，本记录说明每项的实现位置、行为与测试证据。**未改 package.json version，未 git commit。**

## G1：probeHelperAvailable 不再「看到 csc 就报 partial」

- `src/js/main/agent/sandbox/winAcl.js` 新增 `helperAvailability()`，把「已准备」与「可编译」拆开：
  - `prepared`：存在显式 override 且文件存在，或 `verifyHelperIntegrity(exe, source).ok`（manifest 的 size/sha256/sourceSha256 全匹配）；
  - `compilable`：源码存在且 `findCsc()` 非空（**只表示能编，不是当前强制力**）；
  - `preparedHelperAvailable()` 只返回 `prepared`；`canCompileHelper()` 返回 `compilable`；旧名 `probeHelperAvailable()` 保留为 `prepared || compilable`（仅兼容，不再作为强制力声明）。
- `src/js/main/agent/sandbox.js`：`projectRunSandbox` 改用 `preparedHelperAvailable()`；未准备时返回 `enforcement:'none'`、`backend:'none'`、`error:'SANDBOX_UNAVAILABLE'`，并区分「尚未准备（首次执行命令时编译）」与「不可用」两种 `errorMessage`。
- 新增 `isSandboxPrepared()` 与 `prepareRunSandbox(policy)`：`loop.js` 在写 run header 前准备 helper（已准备则同步快路径 `projectRunSandbox`，否则 `await prepareRunSandbox` 先编译），因此 run header / permission-mode 记录 / summary 里写的是**真实** enforcement；编译失败记 `none` + `sandboxError`，`confine` 仍 fail-closed 抛 `SANDBOX_UNAVAILABLE` 不 spawn。
- `checkWorkspaceSandbox` / `cleanupWorkspaceSandbox` / `sweepWorkspaceSandboxes` 在 helper 未准备时直接返回（不为了巡检去触发编译）。

## G2：拒绝签名收紧（不再把命令自己的报错当 sandbox_denied）

- `src/js/main/agent/sandbox.js` 新增 `lineMatchesDenial(line, signature)`：ASCII 签名要求行首（允许前导空白与 `error:`）匹配且后接边界字符（空白、`:`、`.`、`,`、`;`、`(`、`[`）或行尾；GBK 字节模式（`拒绝访问` / `访问被拒绝`）保持按字节包含匹配。
- `classifySandboxOutcome` 改为**逐行**匹配 stderr（非零退出时也含 stdout），命中时返回 `evidence`（该行前 300 字符）并保留原始 stderr 于工具结果。
- 典型误判已消除：`Error: cannot open x: permission denied in code`（行中出现的 `permission denied`）不再命中；`Access is denied.`、`EPERM`、`EROFS: read-only file system`、GBK 拒绝消息仍命中。
- `127 + windows-acl-run:` 的 `runner_error` 判定不变。

## G3：S4 清理/健康检查接上线

- `workspaces.js` `removeWorkspace`：在 `beforeCommit` 之后，用被移除记录的 `path`（**不来自渲染层**）异步调用 `sandbox.cleanupWorkspaceSandbox(path)`；fire-and-forget，失败不影响移除结果、不阻塞。
- `main.js` `before-quit`：在已有 boundedStep 序列里追加 `sandbox.sweepWorkspaceSandboxes(roots)`（500ms 上限）；roots 取自主进程登记的 `workspaces.listWorkspaces()`。
- `sandbox.js` 新增 `sweepWorkspaceSandboxes(roots)`：逐工作区 `checkWorkspaceSandbox`，健康则保留常驻授权与 Low 标签，不健康才 `cleanupWorkspaceSandbox`；helper 未准备时直接 `skipped:true`（不触发编译）；返回 `{checked, healthy, cleaned, failed, results}`。
- 已知取舍：工作区 SID 常驻不撤销（沿用设计），仅移除/退出时做检查与失败清理；`FILE_DELETE_CHILD` 的 world 拒绝 ACE 保留为无害残留。

## G4：短凭据也脱敏

- `src/js/main/llm/providerSchema.js` `redactSecrets(text, secrets, options)` 新增 `options.minLength`（默认 4，保持旧行为与旧测试）；`Math.max(1, minLength)` 保底。
- `src/js/main/mcp/errors.js` `redactMcpSecrets` 传 `{ minLength: 1 }`：MCP 凭据无论多短都脱敏（通用 ≥4 过滤是为避免误伤普通单词，不适用于真实凭据）。

## G5：acpAdapter 的 entry.title 入库即截断

- `src/js/main/agent/external/acpAdapter.js` `ensureToolEntry` 新建时 `title: clip(update.title, MAX_TITLE)`；`tool_call_update` 与 `item/completed` 更新 `entry.title` 时同样 `clip(..., MAX_TITLE)`。记录与 UI 不再携带无界 ACP 字符串（仍保持 `clip` 为 200 字符）。

## G6：无 reject_once 时不再回退 reject_always

- `acpAdapter.js` `handlePermissionRequest`：`rejectOptionId = optionFor('reject_once')`（去掉 `|| optionFor('reject_always')`）。所有拒绝分支（无 allow_once、run 已结束、readonly、创建审批失败、用户 deny）在无 `reject_once` 时返回 `{ outcome: { outcome: 'cancelled' } }`，不再以「始终拒绝」语义答复。

## 改动文件

- `src/js/main/agent/sandbox/winAcl.js`
- `src/js/main/agent/sandbox.js`
- `src/js/main/agent/workspaces.js`
- `src/js/main/agent/loop.js`（仅 run header 前的 helper 准备，最小改动）
- `main.js`（before-quit 的 sweep，boundedStep 内）
- `src/js/main/llm/providerSchema.js`
- `src/js/main/mcp/errors.js`
- `src/js/main/agent/external/acpAdapter.js`

## 测试结果

- `npx jest --runInBand --ci`：**55 套件 / 774 项全部通过**（测试前清 `ELECTRON_RUN_AS_NODE`）。
- `agent-sandbox` / `agent-workspaces` / `agent-v2.3-security-fixes`：31 项全过。
- `agent-loop.test.js`：47/47 全过（此前 38 项失败的原因：在 run header 路径上额外 `await` 改变了取消/清理时序；改为「已准备则同步快路径」后恢复，未改测试）。
- `agent-v2.3-acceptance.test.js`：通过（含 `projectRunSandbox` partial 断言）。
- `npm run test:electron`：通过（renderer smoke 全项 true，含 mode switch/comparison/legacy 等）。
- `npm run test:agent`：通过（main 48 项、crash/verify 3 项，`failed:false`）。
- `npm run test:external`：通过（13/13）。

## 未验证 / 已知边界

- 未在真实打包版（NSIS）上验证 helper 编译与 Low 标签清理；单测与手工 csc 编译通过。
- `FILE_DELETE_CHILD` world 拒绝 ACE 与 Low 标签仍会残留；清理仅在移除工作区/退出巡检失败时触发。
- 未为 G1–G6 新增独立单测（现有测试通过即视为不回归）；若需回归覆盖，建议在 `agent-v2.3-security-fixes.test.js` 追加 6 条。
- 沙箱仍为 `partial`：读取与网络不受限，硬链接别名可绕过目录级判断。
