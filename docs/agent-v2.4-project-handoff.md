# chat-in-one 项目续作说明（v2.4.0 已发布 · 2026-12-21 07:35 快照）

- 性质：**里程碑交接**。v2.4 子智能体已全部完成并发布 v2.4.0。
- 已发布：v2.4.0（tag `v2.4.0` → commit `2655241`；Release `https://github.com/zhtdbobo/chat-in-one/releases/tag/v2.4.0`）
- 当前 HEAD：`95cc02a docs(release): record v2.4.0 publication execution (commit, tag, GitHub release)`
- 远程：`origin/master` = `95cc02a`（已同步）
- 工作区：干净，仅用户原有未跟踪文件 `release-notes-v1.2.5.md`（始终不要动）
- 版本号：`package.json` / `package-lock.json` = `2.4.0`

---

## 1. 一句话状态

**v2.4.0 已发布**：v2.4 子智能体 A–D 全部实现并提交；独立验收通过（23 条 AC：22 通过 / 1 部分（AC-19 单根上限固定 4 未配置化）/ 0 未通过 / 0 未验证）；UI 走查通过（U-01..U-03 已修，L-01..L-03 未修）；安全评审 **Go**（0 阻断 / 1 应修 V24-1 已按口径处理 / 7 建议中 V24-2、V24-3 已修，V24-4..V24-8 遗留）；v2.3 发布后的补充提交（MCP 跨 run 复用、`[hidden]` CSS、沙箱 S4 + G1–G6、M3 模型进阶）已首次进入安装包。

## 2. 发布产物（GitHub Release v2.4.0，三件齐全）

| 文件 | 字节数 | SHA256 |
|---|---:|---|
| `chat-in-one-Setup-2.4.0.exe` | 116,013,342 | `F4FF6DA8CF59251743B59E23A80783E2BD41E12C6F6B1D650DF6B9BB63D5349F` |
| `chat-in-one-Setup-2.4.0.exe.blockmap` | 121,305 | `AD1E97CE612615E4296CB8578068EA9E227A2787023E2AC0079B8116D1C4DE48` |
| `latest.yml` | 351 | `E65B0AB9F4C096C3AB4C4CC306B8F385D26341ECA7CDAD9D7855C8DFA8DBB3CD` |

- `latest.yml`：`version: 2.4.0`、`size: 116013342`、sha512 与安装包本地重算一致。
- 安装包只发 GitHub Release；Gitee 只镜像代码与 tag（不建 Release、不传安装包）；客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源。

## 3. v2.4 提交链

| commit | 内容 |
|---|---|
| `f027874` | A 阶段：可重入 `runAgentLoop(ctx)`、run-header 新字段、`RECORD_TYPES` 加 `subagent-start/end`、`listRuns` 子 run 过滤、`subagents/{manager,result}.js` 骨架、设置默认 false |
| `52a5024` | B 阶段：4 个委派工具、权限收紧矩阵（full-auto 永不继承）、审批归属（`subagent:{subagentId,name,depth}`、派生 requestId）、`SubagentResult` 有界 |
| `f3a2cea` | C 阶段（发布门槛）：`agent-subagent-start/update/end` 事件、时间线子卡片 9 态、历史还原、父状态行、收起全部、run 记录查看器子区块、设置页 5 字段、CSS、`npm run test:subagent` E2E |
| `2010ecf` | D 阶段：`subagents/budget.js` 预算池、并发/深度/单根/步数/工具调用/token 闸门、父子取消、父 `usageTotal` 含子用量、重启对账 |
| `331fdca` | 独立验收（`test/unit/agent-v2.4-acceptance.test.js` 22 项）、UI 走查修复 U-01..U-03、验收与 UI 走查报告 |
| `842bde6` / `a31df54` | 九份 Bot 交接与项目级交接 |
| `4017c9b` | 安全评审报告 + V24-1..V24-3 处理（只读档委派口径/注释、`buildSubagentResult` 传 secrets、`outputSchema` 按 UTF-8 字节） |
| `2655241` | v2.4.0 版本号、发布说明/检查清单、README/AGENTS 更新 |
| `95cc02a` | 发布执行记录（checklist 更新） |

## 4. 验证快照（v2.4.0 发布前实测，清 `ELECTRON_RUN_AS_NODE=$null`）

- `npx jest --ci --runInBand`：**68 套件 / 956 项全部通过**
- `npm run test:subagent`：main **9** + crash 1 + verify 1
- `npm run test:electron`：**73**
- `npm run test:agent`：main **48** + crash 1 + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：**27**
- `npm run test:external`：**13**

## 5. 文档清单

- PRD / 架构 / UI 规格：`docs/agent-v2.4-prd.md`、`docs/agent-v2.4-arch.md`、`docs/ui-v2.4-spec.md`
- 各阶段实现记录：`docs/agent-v2.4-{a,b,c,d}-notes.md`
- 独立验收：`docs/agent-v2.4-acceptance-report.md`
- UI 走查：`docs/reviews/ui-v2.4-review.md`
- 安全评审：`docs/reviews/security-review-v2.4.md`（含 §8 处理结果）
- 发布：`docs/release-notes-agent-v2.4.0.md`、`docs/release-checklist-agent-v2.4.0.md`
- 交接：`docs/handoff/v2.2-<角色>.md` 九份（v2.4 状态）

## 6. 遗留 / 下一步候选

- **发布后人工验证**：在已装 v2.3.0 的机器验证自动更新（GitHub feed / gh-proxy 镜像）与首启；确认 Gitee 已镜像代码与 tag；保留 v2.3.0 安装包与 userData 备份作回滚。
- **v2.4 遗留低优先**：单根累计子 Agent 上限固定 4 未配置化（AC-19 部分通过）；V24-4..V24-8 建议未修（`getBudgetPool/releaseBudgetPool` 死代码、`resolveNode` 全局回退、`steerQueue` 无条数上限与 `nodes/trees` 不随 root 清理、`spawn` 无外层 try/finally、子审批 orphan 兜底缺 workspace 上下文）；UI 走查 L-01..L-03 未修；子 `max_steps` 不另发 `agent-limit`；`agent-subagent-update` 节流事件未写 run JSONL；E2E 未覆盖深度 2 孙 Agent 预算结算；v2.3.0 二进制打开 v2.4 数据未实测。
- **后续大项（未排期）**：Skills 升级、权限档细化、`web_search`、AGENTS 增强、工具输出管理（spill/剪枝/重复调用提醒）、上下文可观测性/自动压缩、原生 Responses/Anthropic/Gemini 适配器、OAuth、插件体系、跨对话记忆、外部 Codex/DSH standard 档、发布后自动更新人工验证、宣传视频（video-shotcraft）。

## 7. 不可违反的约束

- 权限收紧矩阵：`子有效权限 = stricter(父, 请求)`，**`full-auto` 永不继承**（子上限 `standard`）；父非全自动请求 `full-auto` 返回 `invalid_arguments`；只读档委派控制工具仍弹一次审批（V24-1 口径）
- 子 run 工作区直接继承父快照（同 id/path），不接受模型/渲染层 path；默认 `fork:false`（子只有 systemContent + task）
- 子 run 审批走同一 `ApprovalBroker`，`requestId` 派生（`${parentRequestId}#saN`）不串号，决定词表仍只有 `allow_once`/`deny`
- `SubagentResult`：`output` ≤8000 字、`diagnostic` ≤4096 字节脱敏、`outputSchema` 失败 → `ok:false, stopReason:'error', diagnostic:'output_schema_mismatch'`
- 预算/闸门：并发 2（1–4）、深度 1（1–2）、单根 4、子 12 步 / 60 工具调用、token 父剩余 50%；超限明确拒绝不排队、不静默截断
- 外部引擎（`codex-cli`/`dsh-acp`）不注入委派工具；`noTools` 不注入；`subagents.enabled` 默认 `false` 且严格 `=== true`
- 数据兼容：`schemaVersion` 保持 2；旧 run header 读取兜底不改写文件；子 run 不产生独立对话消息；导出不含子 run
- 发布约束：安装包只发 GitHub Release；客户端更新只走 GitHub 官方源与 gh-proxy.com 镜像 feed，不从 Gitee 下载；Gitee 只镜像代码与 tag
- 代理：FlClash 只在需要 git push 时临时打开，推完立即关闭（当前未开）
- 用户原有未跟踪文件 `release-notes-v1.2.5.md` 始终不要动

## 8. 下次开工命令顺序

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
cd D:\Program\Compiler\GitFile\chat-in-one
git log --oneline -3        # 95cc02a
git status --short          # 应仅 ?? release-notes-v1.2.5.md
npx jest --ci --runInBand   # 68 套件 / 956 项
npm run test:subagent; npm run test:electron; npm run test:agent; npm run test:stress; npm run test:agent-only; npm run test:external
```
