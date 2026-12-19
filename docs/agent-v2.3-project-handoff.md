# chat-in-one 续作说明（v2.3 进行中 · 2026-12-20 00:45 快照）

- 性质：**中断交接**。用户要求 00:34:32 开始收尾、然后停止所有 Bot。本文记录停止瞬间的准确状态。
- 基线：v2.2.0 已发布（tag `v2.2.0`，commit `77672e8`）
- 当前 HEAD：`43a1118 feat(v2.3): M1 model access layer (adapters, main-process model metadata, errors/retry) and M5 ACP/DSH backend`
- 远程：`origin/master` = `43a1118`（已同步）
- 工作区：**有大量未提交改动（M2 + M4）**，见 §2

---

## 1. 一句话状态

**v2.3 四条线：M1 模型接入层 + M5 ACP/DSH 已提交（`43a1118`）；M2 MCP v2.2 已实现（未提交）；M4 沙箱执行器实现但未写完测试（未提交）。** 全量 `npm test` 51 套件 / 696 项全过（Chief 修了 4 个旧断言之后）。

## 2. 未提交的工作（工作区）

### M2 MCP v2.2 核心（已完成，notes: `docs/agent-v2.3-m2-notes.md`）

新增：`src/js/main/mcp/credentials.js`、`errors.js`、`transport.js`、`test/fixtures/mcp-http-server.cjs`、`test/unit/mcp-{credentials,errors,http,v2-ipc,v2-schema}.test.js`
修改：`mcp/schema.js`（v2 字段 + streamable-http + 旧 args 逗号串只读兼容）、`mcp/manager.js`、`mcpClient.js`、`agent/tools/mcpBridge.js`、`loop.js`、`ipc.js`（MCP 凭据 IPC）、`store.js`（mcpCredentials 顶层 key）、`preload.js`、`src/js/mcp.js`、`index.html`、`sidebar-v21.css`、相关测试断言。

- 要点：`${credential:NAME}` 引用（env/headers 不存明文）、主进程独占 mcpCredentials（safeStorage，只写不读）、Streamable HTTP（`createGuardedFetch` 拒绝跨源重定向）、MCP_* 错误码、`serverName` 可编辑不变、超时三档
- **遗留（M2 notes 明说）**：跨 run 连接复用/重连/工具刷新（架构 §4.4 P1）未做

### M4 完整沙箱执行器（实现中，notes: `docs/agent-v2.3-m4-notes.md`）

新增：`src/js/main/agent/sandbox.js`、`sandbox/winAcl.js`、`sandbox/helper/windows-acl-run.cs`
修改：`permissions.js`（SANDBOX_PRESETS 双旋钮）、`permissionState.js`（danger-full-access 授权）、`tools/shell.js`（confine 接线）、`loop.js`（run 级 sandbox 投影）、`session.js`（真实 sandbox 字段）、`context.js`（AGENT_GUIDANCE 沙箱文案）、`agentUi.js`（审批卡 sandbox 字段）

- **最大缺口：没有 `test/unit/agent-sandbox.test.js`**（客户端开发被停时未写）——下次开工第一件事
- Chief 已更新 4 个 v2.2 旧断言（agent-loop.test.js ×3、agent-todo.test.js ×1）对齐 M4 新语义
- 未跑 `test:electron` / `test:agent` / `test:stress` / `test:agent-only` / `test:external`（停止窗口已到）

### 其他未提交

- `docs/handoff/v2.2-*.md`：8 个 Bot 的交接文档已更新到 v2.3 状态
- `docs/agent-v2.3-m2-notes.md`、`docs/agent-v2.3-m4-notes.md`
- 客户端开发留下的临时文件（tmp-*.txt、tmp-sbx-test*.js、tmp-sandbox-jest.test.js）已由 Chief 删除

## 3. 已提交 (43a1118)

- M1 模型接入层：`llm/adapters/{registry,openaiCompletions}.js`、`llm/{capabilities,errors,retry}.js`；`modelTransport.js` 瘦身；`providerCompat.js` 转调；`loop.js` 元数据/错误/重试；`session.js` retry 记录；`settings.js` 模型元数据编辑
- M5 ACP+DSH：`external/{acpClient,acpAdapter}.js`、`backendRegistry` 加 `dsh-acp`（L1 readonly）、`probe/run/store/ipc/externalEngines` 多后端；真实 dsh 0.3.0-rc.2 ACP 冒烟通过
- 测试：46 套件 / 656 项（当时）

## 4. 下次开工的精确顺序

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
cd D:\Program\Compiler\GitFile\chat-in-one
git log --oneline -1        # 43a1118
npm test -- --ci --runInBand   # 51 套件 / 696 项
npm run test:electron; npm run test:agent; npm run test:stress; npm run test:agent-only; npm run test:external
```

1. 先提交本轮未提交的 M2+M4（`git add -A -- src test docs ...`，可拆 M2 / M4 两个 commit）
2. 写 `test/unit/agent-sandbox.test.js`；修/补 M4 测试；跑全量
3. 派安全工程师做 v2.3 安全评审（M1 模型层 / M2 MCP / M4 沙箱 / M5 ACP）
4. 派测试工程师做 v2.3 独立验收（PRD 30 条 AC）
5. 通过后 v2.3.0 发布

## 5. 关键约束

- v2.3 四条线：M1 模型接入层 + M2 MCP v2.2 + M4 沙箱执行器 + M5 通用 ACP/DSH（用户拍板全部在 v2.3 内并行）
- 外部 Codex 的 standard 档保持只读（用户拍板）
- M4 固定 `enforcement:'partial'` + `unenforced:['network','read']`；fail-closed
- M2 凭据只写不读、env/headers 只存 `${credential:NAME}`
- `apiKeyEnv` 维持取消；导出不含密钥
- 代理：FlClash 只在需要 git push 时打开，用完立即关闭（当前未开）
