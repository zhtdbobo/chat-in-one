# chat-in-one 续作说明（v2.2 进行中 · 2026-12-18 00:44 快照）

- 性质：**中断交接**。用户于 00:53:36 定时停止全部 Bot（先收尾最小任务、写续作交接，再停止），本文记录停止瞬间的准确状态，供下次开工零猜测接手。
- 基线：v2.1.1 已发布（tag `v2.1.1`，Release 已上线）
- 当前 HEAD：`b3a4d17 docs(v2.2): finalize M1 security review (13 should-fix) and security handoff`
- 远程：**本地领先 origin 3 个 commit（`ddcaece`、`b105d95`、`b3a4d17` 未推送）**——停止时本机代理 7890 不通、直连 GitHub 也超时，下次开工先 `git push origin master` 补推

---

## 0. 2026-12-18 00:44 更新（本节最新，优先看）

**已提交（`ddcaece`，待推送）**：
- `docs/reviews/security-review-v2.2-m1.md` — M1 安全评审：**No-Go**，2 阻断（B1 退出不等外部子进程、B2 turn/start sandboxPolicy 类型）、13 应修（R1–R13）、10 建议
- `docs/agent-v2.2-m1-acceptance-report.md` — M1 独立验收：**有条件通过**（可内部试用，不建议对外发布）；AC 12 条 = 通过 3 / 部分 7 / 未通过 1（AC-7）/ 未验证 1（AC-10，M2 范围）；阻断 1（B1 冒烟缺失但 standard 已开放）、应修 3、低优先 8
- `test/unit/agent-v2.2-m1-acceptance.test.js` — 11 项独立验收测试，加入后 **34 套件 / 418 项**
- 各 Bot 交接文档刷新 + `docs/test-change-log-v2.md` §16

**工作区未提交（客户端开发 00:44 仍在收尾）**：
- `src/js/main/agent/external/backendRegistry.js` — B2 修复：`codexPolicyFor` 返回 `{ sandbox:'read-only', sandboxPolicy:{type:'readOnly'}, approvalPolicy }`（turn/start 要对象，thread/start 要字符串）
- `src/js/main/agent/external/run.js` — B2 配套 + `startedWith` 回退修正 + `turnId` 传给 `turn/interrupt`（真实 codex 要求 threadId+turnId）
- `test/unit/agent-external-process.test.js` — 同步断言
- `docs/reviews/security-review-v2.2-m1.md`、`docs/handoff/v2.2-安全工程师.md` — 安全工程师补充 R13（错误 notice 泄露可执行路径）与应修 12→13

**未落盘（客户端开发 00:44 仍未产出）**：
- `docs/agent-v2.2-m1-smoke-report.md`（真实 Codex 0.147.0 冒烟报告）
- `test/electron/agent-external.cjs`（Electron 外部链路 E2E）
- B1 修复（退出时等待并 killTree 外部子进程）尚未在工作区看到改动

**安全评审已定稿（`b3a4d17`）**：最终版 165 行，No-Go，阻断 2 / 应修 13（新增 R13 错误 notice 泄露可执行路径）/ 建议 10；安全工程师交接已同步（48 行）。

**其他已确认事实**：
- 本地已删除 `dist-release/`、`dist-release-v21/`、`dist/win-unpacked/` 残留；`dist/` 保留 v2.1.1 三件发布产物
- 用户尝试安装 v2.1.1 时遇到「不能打开要写入的文件 uninstallericon.ico」；排查显示目标目录不存在、无进程占用、权限/磁盘/Defender 均正常，判断为瞬时占用，重试即可（未最终确认安装成功）
- Gitee 镜像自 `1825f80` 起只同步代码与 tag（不建 Release、不传安装包），推送 3 次重试

---

## 1. 一句话状态

**v2.2 M1 已实现并提交（`a180fe5`）；安全评审 No-Go（B2 已在工作区修、B1 未修）、独立验收有条件通过；真实 Codex 冒烟与 Electron E2E 未落盘；HEAD `ddcaece` 待推送。**

---

## 2. 已完成并已提交

**规划文档（`3e1ac2f`）**：

| 文档 | 内容 | 状态 |
|---|---|---|
| `docs/agent-v2.2-prd.md` | 26 条验收标准 AC-1..AC-26、M1/M2/M3 里程碑、10–14 人日；§14 三项已拍板 | ✅ 定稿 |
| `docs/agent-v2.2-arch.md` | Codex app-server 外部后端架构、`agent/external/*` 模块划分、事件映射契约、todo 清单、审批打磨、数据兼容 | ✅ 定稿 |
| `docs/ui-v2.2-spec.md` | todo 面板 / 审批卡片 / 权限档文案的 DOM 与 id 契约、状态矩阵、8 张 mockup 计划 | ✅ 定稿 |
| `docs/reviews/sandbox-research.md` | 威胁模型、Windows 隔离方案对比（**受限令牌 + Low IL + ACL 首选**，AppContainer 降为读侧增强）、12 条最小加固、v2.3+ 执行器阶段 | ✅ 定稿 |
| `docs/agent-v2.3-subagent-arch.md` | 子智能体运行时、委派工具 schema、权限继承（更严格者胜、full-auto 永不继承）、预算并发、父子取消、数据模型、嵌套 UI、四阶段 10–14 人日 | ✅ 定稿 |
| `docs/agent-v2.1-v2.2-roadmap.md` | 子 Agent 排期 **v2.4**（9–15 人日）、新增 v2.3/v2.4 版本行、前置依赖、边界 | ✅ 定稿 |

**M1 实现（`a180fe5`）**：`agent/external/` 六模块（backendRegistry / probe / processHost / jsonRpcClient / codexAppServer / run）、6 个 `handleTrusted` IPC、设置页外部引擎区、按对话后端切换与失败回退、L1 文本流式；新增 `test/fixtures/` 两个模拟引擎夹具与 `agent-external-process.test.js`（26 项）、`agent-external-ipc.test.js`（13 项）；测试 33 套件 / 407 项。

**其他**：
- `a802051` 修复外部引擎测试 guard timer 泄漏，`--detectOpenHandles` 干净
- `1825f80 ci(gitee)`：Gitee 只同步代码与 tag，去掉 Gitee Release 创建，推送 3 次重试
- 本地已删 `dist-release/`、`dist-release-v21/`、`dist/win-unpacked/`；`dist/` 保留 v2.1.1 三件产物

---

## 3. M1 收尾中（停止前在跑，产物未提交）

| 线 | Bot | 产物 |
|---|---|---|
| 真实 Codex 0.147.0 冒烟 + `test/electron/agent-external.cjs` E2E | 客户端开发 | `docs/agent-v2.2-m1-smoke-report.md` |
| M1 安全评审 | 安全工程师 | `docs/reviews/security-review-v2.2-m1.md` |
| M1 独立验收（AC-1..AC-11 + AC-26） | 测试工程师 | `docs/agent-v2.2-m1-acceptance-report.md`、`test/unit/agent-v2.2-m1-acceptance.test.js` |

若上述产物在 00:53 停止前未落盘，按各 Bot 交接文档的「下次开工」继续。

**已知未验证/风险**：
1. 真实 `codex app-server` 是否跑通 `initialize/thread/turn` 未确认；`standard` 权限映射（read-only 沙箱 + on-request）需冒烟通过才开放，未过则只开放只读
2. M1 安全评审与独立验收结论未出
3. `test/electron/agent-external.cjs` 未写
4. `chat.externalThreads` 仅预留，未做 UI 展示
5. 外部 run 不支持「继续执行」（已拍板接受）

---

## 4. 下次开工的精确顺序

```powershell
# 0. 清环境变量，否则 Electron 按 Node 模式跑
$env:ELECTRON_RUN_AS_NODE = $null

# 1. 先确认工作区状态与 M1 改动仍在
cd D:\Program\Compiler\GitFile\chat-in-one
git status --short
git log --oneline -1        # 应为 a802051

# 2. 先看三份 M1 收尾产物是否已落盘
Test-Path docs/agent-v2.2-m1-smoke-report.md, docs/reviews/security-review-v2.2-m1.md, docs/agent-v2.2-m1-acceptance-report.md

# 3. 跑单测
npm test -- --ci --runInBand

# 4. 依次跑其余三条
npm run test:electron
npm run test:agent
npm run test:agent-only
```

然后按顺序：

1. 读 `docs/agent-v2.2-arch.md` §2（外部引擎后端架构全节）与 `docs/agent-v2.2-prd.md` §6.1–6.2（AC-1..AC-11）
2. 读 `docs/agent-v2.2-m1-handoff.md` 与 `docs/handoff/v2.2-客户端开发.md`（实现级交接）
3. 读三份收尾产物：冒烟报告、安全评审、独立验收报告；未落盘则重跑对应任务
4. 处理评审/验收发现的阻断与应修项
4. 补齐 PRD 中 M1 未覆盖的验收项
5. M1 完成 → 派测试工程师独立验收 + 安全工程师安全评审
6. M1 通过 → 开始 M2（结构化事件 + 审批桥）

---

## 5. 关键设计约束备忘（接手必读，别踩坑）

- **外部引擎禁用 full-auto**：请求 `backend:'codex-cli'` 时强制降为 `standard` 并发 notice；已确认的 full-auto 授权不生效。用户已拍板。
- **外部引擎不支持继续执行**：不实现 `continueFromRunId` 的外部分支，只能发新消息续 thread。用户已拍板。
- **`settings.externalEngines` 主进程独占**：`save-settings` 强制回填、`get-settings` 不下发路径；渲染层只传 `backend: 'codex-cli'`，永远不能传 path/args/env/cwd。
- **MCP 选择器在外部模式隐藏**：v2.2 只做这个 0.5 人日接缝；MCP v2.2 主体后置 v2.3。
- **子进程最小环境变量**：不注入 chat-in-one API Key、不传渲染层环境。
- **cwd 必须是已注册工作区真实路径**，主进程校验。
- **外部输出按不可信数据处理**。
- **数据只增不改**：`chat.backend`、`chat.externalThreads`、`message.agent.backend`、`run-header.backend/external`；`schemaVersion:2` 不变、无迁移、旧数据不重写。
- **审批语义**：外部只映射「允许一次 / 拒绝」，永不回传会话级授权。

---

## 6. 团队工作方式备忘

- 每个阶段/里程碑结束用 git 提交（可分多次：feat / test / docs / chore(release)）并推送 origin。
- 测试前必须 `$env:ELECTRON_RUN_AS_NODE = $null`。
- `npm run dist` 可能因宿主锁定 `dist\win-unpacked\resources\app.asar` 报 EBUSY，用独立输出目录构建后复制三件产物。
- 不要动用户原有的未跟踪文件 `release-notes-v1.2.5.md`。
- 代理 `127.0.0.1:7890` 时通时不通；git 推送若报代理连不上，用 `git -c http.proxy= -c https.proxy= push origin master` 直连。

---

## 7. 版本路线（已定稿）

| 版本 | 主题 | 估算 | 状态 |
|---|---|---|---|
| v2.2 | 外部 Agent 后端（Codex L2）+ 审批打磨 + todo 只读清单 | 10–14 人日 | **M1 实现已提交，验收/评审收尾中** |
| v2.3 | 模型接入层核心（15–25）+ MCP v2.2（7.5–12） | 22–37 人日 | 未开始，需拆内部里程碑 |
| v2.4 | 子智能体（Subagent） | 9–15 人日（PM）/ 10–14（架构师） | 未开始，4 阶段 |

**v2.3 与 v2.4 不并行**：v2.3 会重写 `loop.js`/`session.js`，而子 Agent 的前置正是「循环可重入 + 父子 run 索引」，在即将被重写的循环上搭子 run 等于保证返工。

**v2.2 收尾时的低成本前置项**：给 `run-header` 加可选 `parentRunId`/`depth`/`name` 字段（0.2 人日，纯增量，`schemaVersion` 不变），为 v2.4 铺路。

---

## 8. 待用户决策的小项（不阻塞）

1. v2.3 内部里程碑如何拆（模型接入层与 MCP 是否分两次发布）。
2. 子 Agent：A 阶段无 UI 的后端能否先合入主线默认关闭？
3. 子 Agent：是否允许用户手动创建（不只模型自主）？
4. 子 Agent：并发上限 1 还是 2（建议 2、深度 1）。
