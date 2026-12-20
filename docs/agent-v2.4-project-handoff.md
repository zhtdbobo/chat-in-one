# chat-in-one 续作说明（v2.4 子智能体收尾 · 2026-12-21 00:30 快照）

- 性质：**中断交接**。用户要求 00:26 起「30 分钟后停止」（00:57 停止所有 Bot）。本文记录停止瞬间的准确状态。
- 基线：v2.3.0 已发布（tag `v2.3.0`，commit `a35a2b7`）
- 当前 HEAD：`331fdca test(v2.4): independent acceptance (AC-1..AC-23), UI review fixes U-01..U-03, acceptance and UI review reports`
- 远程：`origin/master` = `331fdca`（已同步）
- 工作区：干净，仅用户原有未跟踪文件 `release-notes-v1.2.5.md`（始终不要动）
- 版本号：`package.json` 仍为 `2.3.0`（v2.4 尚未进入发布流程）

---

## 1. 一句话状态

**v2.4 子智能体 A–D 四个阶段全部实现并提交推送（HEAD `331fdca`），独立验收通过（23 条 AC：22 通过 / 1 部分 / 0 未通过 / 0 未验证），UI 走查通过（3 个低优先缺陷已修）；安全评审（#W155）在停止前仍在进行，报告 `docs/reviews/security-review-v2.4.md` 未落盘；v2.4.0 尚未发布。** 全量 `npx jest --ci --runInBand` **68 套件 / 954 项全过**。

## 2. v2.4 已提交的 commit

| commit | 内容 |
|---|---|
| `f027874` | A 阶段：可重入 `runAgentLoop(ctx)`、run-header 新字段、`RECORD_TYPES` 加 `subagent-start/end`、`listRuns` 子 run 过滤（`includeSubagents` 默认 false）、`subagents/{manager,result}.js` 骨架、`subagents` 设置默认 false |
| `52a5024` | B 阶段：4 个委派工具（`subagent` ask、`list_agents`、`send_message`、`interrupt_agent` ask 幂等）、权限收紧矩阵（full-auto 永不继承）、审批归属（`subagent:{subagentId,name,depth}`、派生 requestId）、`SubagentResult` 有界 |
| `f3a2cea` | C 阶段（发布门槛）：`agent-subagent-start/update/end` 事件、时间线子卡片 9 态、权限徽标/已收紧、历史还原、父状态行、收起全部、run 记录查看器子区块、设置页 5 字段、CSS、`npm run test:subagent` E2E |
| `2010ecf` | D 阶段：`subagents/budget.js` 父子共享预算池、并发 2/深度 1/单根 4/子 12 步/60 工具调用/token 父剩余 50%、`concurrency_limit`/`depth_limit`/`subagent_limit`/`budget_exhausted`、父子取消、父 `usageTotal` 含子用量、重启对账（父子 interrupted、`subagent_not_continuable`） |
| `331fdca` | 独立验收（`test/unit/agent-v2.4-acceptance.test.js` 22 项）、UI 走查修复 U-01..U-03、验收报告与 UI 走查报告 |

## 3. 验证快照（停止前，清 `ELECTRON_RUN_AS_NODE=$null`）

- `npx jest --ci --runInBand`：**68 套件 / 954 项全部通过**
- `npm run test:subagent`：main **9** + crash 1 + verify 1，exit 0
- `npm run test:electron`：**73**
- `npm run test:agent`：main **48** + crash 1 + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：**27**
- `npm run test:external`：**13**

## 4. 文档清单

- PRD：`docs/agent-v2.4-prd.md`（23 条 AC，A–D 四阶段）
- 架构：`docs/agent-v2.4-arch.md`（490 行）
- UI 规格：`docs/ui-v2.4-spec.md`（399 行）
- 各阶段实现记录：`docs/agent-v2.4-{a,b,c,d}-notes.md`
- 独立验收：`docs/agent-v2.4-acceptance-report.md`（结论：通过；AC 22 通过 / 1 部分（AC-19 单根上限固定 4 未配置化）/ 0 未通过 / 0 未验证）
- UI 走查：`docs/reviews/ui-v2.4-review.md`（3 个低优先缺陷 U-01..U-03 已修，L-01..L-03 未修）
- 安全评审：`docs/reviews/security-review-v2.4.md` —— **未落盘（安全工程师 #W155 停止前仍在运行）**
- 交接：`docs/handoff/v2.2-<角色>.md` 九份（已更新到 v2.4 状态）

## 5. 未完成 / 下一步（精确顺序）

1. **补 v2.4 安全评审**：检查 `docs/reviews/security-review-v2.4.md` 是否已落盘；若没有，重新派安全工程师做 v2.4 安全评审（范围见 §6 安全约束），评审通过后再进发布。
2. **v2.4.0 发布准备**（发布工程师）：
   - 改 `package.json` / `package-lock.json` 版本号 2.3.0 → 2.4.0
   - 写 `docs/release-notes-agent-v2.4.0.md` 与 `docs/release-checklist-agent-v2.4.0.md`
   - 更新 `README.md` / `AGENTS.md`（版本号、测试数字 68 套件 / 954 项、v2.4 子智能体说明、新增 `npm run test:subagent` 命令）
   - 跑七条测试（`npx jest --ci --runInBand`、`test:subagent`、`test:electron`、`test:agent`、`test:stress`、`test:agent-only`、`test:external`）
   - `npm run dist`（遇 EBUSY 用临时 config 输出 `%TEMP%\chat-in-one-v24-dist` 再复制三件产物到 `dist/`）
3. **发布**（Chief）：提交 → 打 tag `v2.4.0` → 推送 → `gh release create`（三件产物：Setup exe、blockmap、latest.yml）→ Gitee 只镜像代码与 tag（不建 Release、不传安装包）→ 发布后验证自动更新与首启。
4. **遗留低优先**：`docs/agent-v2.4-d-notes.md` §5（token 预算硬上限取 contextWindowTokens、子 `max_steps` 不发 `agent-limit{scope:'subagent'}`、`maxSubagentsPerRun` 固定 4 未配置化、E2E 未覆盖深度 2 孙 Agent 预算结算）；UI 走查 L-01..L-03；`docs/test-change-log-v2.md` 已加 v2.4 章节。

## 6. 不可违反的约束

- 权限收紧矩阵：`子有效权限 = stricter(父, 请求)`，**`full-auto` 永不继承**（子上限 `standard`）；父非全自动请求 `full-auto` 返回 `invalid_arguments`
- 子 run 工作区直接继承父快照（同 id/path），不接受模型/渲染层 path；默认 `fork:false`（子只有 systemContent + task）
- 子 run 审批走同一 `ApprovalBroker`，`requestId` 派生（`${parentRequestId}#saN`）不串号，决定词表仍只有 `allow_once`/`deny`
- `SubagentResult`：`output` ≤8000 字、`diagnostic` ≤4096 字节脱敏、`outputSchema` 失败 → `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`
- 预算/闸门：并发 2（1–4）、深度 1（1–2）、单根 4、子 12 步 / 60 工具调用、token 父剩余 50%；超限明确拒绝不排队、不静默截断
- 外部引擎（`codex-cli`/`dsh-acp`）不注入委派工具；`noTools` 不注入；`subagents.enabled` 默认 `false` 且严格 `=== true`
- 数据兼容：`schemaVersion` 保持 2；旧 run header 读取兜底不改写文件；子 run 不产生独立对话消息；导出不含子 run
- 发布约束：安装包只发 GitHub Release；客户端更新只走 GitHub 官方源与 gh-proxy.com 镜像 feed，不从 Gitee 下载；Gitee 只镜像代码与 tag
- 代理：FlClash 只在需要 git push 时临时打开，推完立即关闭（当前未开）
- 用户原有未跟踪文件 `release-notes-v1.2.5.md` 始终不要动

## 7. 下次开工命令顺序

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
cd D:\Program\Compiler\GitFile\chat-in-one
git log --oneline -6        # 331fdca
git status --short          # 应仅 ?? release-notes-v1.2.5.md
npx jest --ci --runInBand   # 68 套件 / 954 项
npm run test:subagent; npm run test:electron; npm run test:agent; npm run test:stress; npm run test:agent-only; npm run test:external
```
