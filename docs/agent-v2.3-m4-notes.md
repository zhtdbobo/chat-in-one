# chat-in-one v2.3 M4 实现记录（完整沙箱执行器 · 续作状态）

- 日期：2026-12-20 00:45
- 基线：HEAD `43a1118`（v2.3 M1+M5 已提交）
- 说明：本文件由 Chief 在定时停止（00:34:32 收尾窗口）时补写。客户端开发在写 M4 期间被停止，**M4 代码在工作区、未提交、未写 notes、未写独立测试**。
- 依据：docs/agent-v2.3-arch.md §5（S0–S4）、docs/reviews/sandbox-research.md §2.2/§5

## 1. 已落盘的内容（未提交）

- `src/js/main/agent/sandbox.js`（~21KB）：S0 契约 — `SANDBOX_MODES`、`resolveSandboxPolicy`、`confine(argv, policy, {signal,cwd})`、`SANDBOX_ERROR_CODES`（UNAVAILABLE / PREPARATION_FAILED / INVALID_ROOT / INVALID_TEMP_ROOT / INVALID_POLICY / sandbox_denied / runner_error）、`projectRunSandbox`、`classifySandboxOutcome`、`WINDOWS_UNENFORCED=['network','read']`、`WINDOWS_DENIAL_SIGNATURES`/`WINDOWS_RUNNER_FAILURE_RULES`、`deriveWorkspaceSid`/`deriveTempSid`
- `src/js/main/agent/sandbox/winAcl.js` + `sandbox/helper/windows-acl-run.cs`（38KB）：S1 Windows 受限令牌 + Low IL + ACL 后端（helper 由 csc 编译到 `%TEMP%/chat-in-one-sandbox-helper/windows-acl-run.exe`，本机已编译存在、`probeHelperAvailable()` 为 true）
- `src/js/main/agent/permissions.js`：`SANDBOX_PRESETS`（readonly→read-only+never；standard→workspace-write+on-request；full-auto→workspace-write+never；danger-full-access 单独结构）
- `src/js/main/agent/permissionState.js`：danger-full-access 显式授权字段（`grantDangerFullAccess`、`dangerFullAccess`）
- `src/js/main/agent/tools/shell.js`：`executeCommand` 调 `confine()`（S2 接线）
- `src/js/main/agent/loop.js`：run 级 sandbox 投影（`runSandbox`）→ run header / permission-mode 记录 / stream-end 带 `sandboxMode` / `enforcement`（现在真实值如 `workspace-write` + `partial`）/ `sandboxBackend` / `sandboxUnenforced`
- `src/js/main/agent/session.js`：header/summary/index 读回真实 sandbox 字段；旧记录缺字段仍按 `none`
- `src/js/main/agent/context.js`：AGENT_GUIDANCE 第 9 条改为「run_command 在沙箱中运行（仅限制工作区写入，enforcement=partial；读取与网络不受限制，不是完整沙箱）…若被沙箱拒绝（sandbox_denied）…」
- `src/js/agentUi.js`：审批卡新增 `data-field="sandbox"` 字段；impact 文案改为「将在沙箱中执行上述命令（…不是完整沙箱）」

## 2. 测试状态（Chief 复跑）

- `npm test -- --ci --runInBand`：**51 套件 / 696 项全过**（在 Chief 修了 4 个 v2.2 旧断言之后，见下）
- 旧的 v2.2 sandbox 断言已更新为 M4 语义（agent-loop.test.js ×3、agent-todo.test.js ×1）：
  - impact 文案改为「将在沙箱中执行上述命令 … 不是完整沙箱」
  - AGENT_GUIDANCE 断言改为「run_command 在沙箱中运行」
  - run header / permission-mode record / summary / stream-end 的 sandboxMode+enforcement 断言从 `none` 改为 `workspace-write` + `partial`
- **没有专门的 M4 单元测试文件**（客户端开发被停时未写 `test/unit/agent-sandbox.test.js`）— 这是最大的缺口
- 未跑 `test:electron` / `test:agent`（停止窗口已到）→ 下次开工先跑

## 3. 未验证 / 待办（下次开工）

1. **写 `test/unit/agent-sandbox.test.js`**：S0 纯函数（resolveSandboxPolicy / deny signature / SANDBOX_UNAVAILABLE）、S1 helper 真机（写工作区内成功、写工作区外被拒）、S2 权限预设、S3 sandbox_denied vs runner_error
2. 真机验证：sandbox 是否真的拦住工作区外写入（`workspace-write`）、read-only 行为、`danger-full-access` 需显式确认
3. 跑 `npm run test:electron` / `test:agent` / `test:stress` / `test:agent-only` / `test:external`
4. 安全评审（M4 沙箱是安全敏感改动，必须评审）
5. 清理：客户端开发留下的临时文件已删（tmp-*.txt / tmp-sbx-test*.js / tmp-sandbox-jest.test.js）

## 4. 不可违反的设计约束

- fail-closed：无后端/helper 失败 → `SANDBOX_UNAVAILABLE`，绝不无限制 spawn
- Windows 后端**固定上报 `enforcement:'partial'` + `unenforced:['network','read']`**（读与网络不受限）
- `danger-full-access` 是唯一不调沙箱的模式，需显式二次确认（不因 full-auto 隐含）
- `sandbox_denied`（沙箱拒绝）≠ `runner_error`（helper 坏：`windows-acl-run:` 签名 + 退出码 127）
- 不改 `resolveInside`/`revalidateInside` 工作区边界；不改 256KB 截断/超时/进程树终止
