# chat-in-one 项目续作说明（v2.5.0 已发布 · 2026-12-22 09:35 快照）

- 性质：**里程碑交接**。v2.5 技能与上下文效率已全部完成并发布 v2.5.0。
- 已发布：v2.5.0（tag `v2.5.0` → commit `9a750db`；Release `https://github.com/zhtdbobo/chat-in-one/releases/tag/v2.5.0`）
- 当前 HEAD：`54bc719 docs(release): record v2.5.0 publication execution (commit, tag, GitHub release)`
- 远程：`origin/master` = `54bc719`（已同步）
- 工作区：干净，仅用户原有未跟踪文件 `release-notes-v1.2.5.md`（始终不要动）
- 版本号：`package.json` / `package-lock.json` = `2.5.0`

---

## 1. 一句话状态

**v2.5.0 已发布**：A Skills 渐进披露、B 工具输出管理、C 上下文压力可视化、D v2.4 遗留清理全部落地；独立验收复验通过（AC 21 通过 / 2 部分（AC-21、AC-22）/ 0 未通过 / 0 未验证）；安全评审 Go 且 V25-1..V25-7 全部已修；UI 走查通过（9/11 已修，U-10/U-11 低优先未修）。

## 2. 发布产物（GitHub Release v2.5.0，三件齐全）

| 文件 | 字节数 | SHA256 |
|---|---:|---|
| `chat-in-one-Setup-2.5.0.exe` | 116,148,197 | `3E960BD4D2A3B14DA276A9D9889F2C66D877E55F1EFBE8AC65D3F11334AE6363` |
| `chat-in-one-Setup-2.5.0.exe.blockmap` | 121,528 | `2A3B1160B6AB3F1FB04607100F522BEA8F4B7A0057ED1EC4F3FE041DB08FEE15` |
| `latest.yml` | 351 | `357B211690BE0B8364477BE81A1DA3D3B7FC844080E503181EDCDFFBE908D47E` |

- `latest.yml`：`version: 2.5.0`、`size: 116148197`、sha512 与安装包本地重算一致。
- 安装包只发 GitHub Release；Gitee 只镜像代码与 tag（不建 Release、不传安装包）；客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源。

## 3. v2.5 提交链

| commit | 内容 |
|---|---|
| `fff56ca` | v2.5 PRD + 架构 |
| `388d4dd` | v2.4 遗留清理（`maxSubagentsPerRun` 可配、V24-4..V24-8、L-01..L-03、子 `max_steps` agent-limit、深度 2 单测） |
| `17481f3` | v2.5 UI 规格 + PRD 字段名对齐 |
| `70b44ca` | A 阶段：Skills 渐进披露（skills.js、tools/skills.js、skillsSettings.js、目录注入、`skill` 工具、设置页技能页签） |
| `932d953` | B 阶段：工具输出管理（spill.js、tools/spill.js、outputPolicy.js、`read_spill`、剪枝、重复提醒、UI 徽标） |
| `4144db4` | C 阶段：上下文压力可视化（contextBudget.js、fitBudget 只加统计、`agent-context-budget` 事件、状态行/运行详情/外部口径） |
| `c2b769b` | 修复验收/安全评审缺陷（V25-1..V25-3、V25-5..V25-7、UI 修复）+ 三份报告 |
| `aa616b1` | 复验通过 + V25-4 跨 run 错误码统一 |
| `9a750db` | v2.5.0 版本号、发布说明/检查清单、README/AGENTS 更新 |
| `54bc719` | 发布执行记录 |

## 4. 验证快照（v2.5.0 发布前实测，清 `ELECTRON_RUN_AS_NODE=$null`）

- `npx jest --ci --runInBand`：**78 套件 / 1091 项全部通过**
- `npm run test:subagent`：main **9** + crash 1 + verify 1
- `npm run test:electron`：**73**
- `npm run test:agent`：main **48** + crash 1 + verify **3**
- `npm run test:stress`：long-text **7** + agent-stress **1**
- `npm run test:agent-only`：**27**
- `npm run test:external`：**13**

## 5. 文档清单

- PRD / 架构 / UI 规格：`docs/agent-v2.5-prd.md`、`docs/agent-v2.5-arch.md`、`docs/ui-v2.5-spec.md`
- 阶段记录：`docs/agent-v2.5-{a,b,c}-notes.md`、`docs/agent-v2.5-fix-notes.md`、`docs/agent-v2.4.x-cleanup-notes.md`
- 独立验收：`docs/agent-v2.5-acceptance-report.md`（§9 复验通过）
- 安全评审：`docs/reviews/security-review-v2.5.md`（§7 处理结果）
- UI 走查：`docs/reviews/ui-v2.5-review.md`
- 发布：`docs/release-notes-agent-v2.5.0.md`、`docs/release-checklist-agent-v2.5.0.md`
- 交接：`docs/handoff/v2.2-<角色>.md` 九份（安全工程师已更新到 v2.5；其余为 v2.4 状态）

## 6. 遗留 / 下一步候选

- **发布后人工验证**：在已装 v2.4.0 的机器验证自动更新（GitHub feed / gh-proxy 镜像）与首启；确认 Gitee 已镜像代码与 tag；保留 v2.4.0 安装包与 userData 备份作回滚。
- **v2.5 遗留低优先**：AC-21 `agent-subagent-update` 未写 run JSONL（仅事件，已定不做）；AC-22 深度 2 仅 loop 单测无 Electron E2E、v2.3.0 二进制回滚未实测；U-10 下载 IPC 未接（无 IPC 时按钮 disabled）；U-11 数字字段原生 min/max 校验先于自定义中文校验；技能默认开启（工作区技能自动进入系统提示，与 AGENTS.md 同级提示注入面）；spill 明文与 run JSONL 同信任边界；剪枝丢失旧输出细节（run 记录仍完整）。
- **后续大项（未排期）**：权限档细化（剩余读侧/网络隔离与自定义规则，Windows 后端做不到前者、后者已定不做）、`web_search`、AGENTS 增强、自动摘要压缩、原生 Responses/Anthropic/Gemini 适配器、OAuth、插件体系、跨对话记忆、外部 Codex/DSH standard 档、宣传视频（video-shotcraft）。

## 7. 不可违反的约束

- 技能：目录只注入 name+description（≤50 条/8KB）；正文按需 `skill({name})` 加载（≤64KB + `<skill_content>` 边界）；不执行脚本；realpath 包含校验拒绝逃逸；旧 `settings.skills` 搭子原样保留不迁移
- 工具输出：spill >24,000 字符落盘（≤2MB）；`read_spill` 只读当前 run，跨 run 统一 `invalid_spill_id`；剪枝只剪旧结果（头 4096 + 尾 1024，最新一步不剪，配对不变）；重复提醒只提醒不拦截
- 上下文：`fitBudget` 裁剪结果与 v2.4.0 完全一致（只加 actions/oldResultsTrimmed 统计）；不做自动摘要压缩
- 子智能体：full-auto 永不继承（子上限 standard）；子 workspace 继承父快照；`fork:false`；审批派生 requestId；`maxSubagentsPerRun` 默认 4（1–8）；默认关闭
- 数据兼容：`schemaVersion` 保持 2；新增记录类型（`skill-loaded`/`spill`/`pruned`/`context-budget`）只增不改；旧 run 可读；导出不含 spill 文件与技能正文
- 发布约束：安装包只发 GitHub Release；客户端更新只走 GitHub 官方源与 gh-proxy.com 镜像 feed，不从 Gitee 下载；Gitee 只镜像代码与 tag
- 代理：FlClash 只在需要 git push 时临时打开，推完立即关闭（当前未开）
- 用户原有未跟踪文件 `release-notes-v1.2.5.md` 始终不要动

## 8. 下次开工命令顺序

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
cd D:\Program\Compiler\GitFile\chat-in-one
git log --oneline -3        # 54bc719
git status --short          # 应仅 ?? release-notes-v1.2.5.md
npx jest --ci --runInBand   # 78 套件 / 1091 项
npm run test:subagent; npm run test:electron; npm run test:agent; npm run test:stress; npm run test:agent-only; npm run test:external
```
