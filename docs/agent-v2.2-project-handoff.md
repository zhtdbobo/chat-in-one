# chat-in-one 续作说明（v2.2 进行中 · 2026-12-17 00:20 快照）

- 性质：**中断交接**。用户于 00:37 定时停止全部 Bot，本文记录停止瞬间的准确状态，供下次开工零猜测接手。
- 基线：v2.1.1 已发布（tag `v2.1.1`，Release 已上线）
- 当前 HEAD：`3e1ac2f docs(v2.2/v2.3): PRD, architecture, UI spec, sandbox research and subagent plan`
- 远程：`origin/master` 与 HEAD 一致

---

## 1. 一句话状态

**规划阶段全部完成并已推送；v2.2 M1（外部 Agent 后端骨架）代码完成约七成，未验证、未提交，留在工作区。**

---

## 2. 已完成并已提交（`3e1ac2f`）

六份规划文档，2316 行新增：

| 文档 | 内容 | 状态 |
|---|---|---|
| `docs/agent-v2.2-prd.md` | 26 条验收标准 AC-1..AC-26、M1/M2/M3 里程碑、10–14 人日；§14 三项已拍板 | ✅ 定稿 |
| `docs/agent-v2.2-arch.md` | Codex app-server 外部后端架构、`agent/external/*` 模块划分、事件映射契约、todo 清单、审批打磨、数据兼容 | ✅ 定稿 |
| `docs/ui-v2.2-spec.md` | todo 面板 / 审批卡片 / 权限档文案的 DOM 与 id 契约、状态矩阵、8 张 mockup 计划 | ✅ 定稿 |
| `docs/reviews/sandbox-research.md` | 威胁模型、Windows 隔离方案对比（**受限令牌 + Low IL + ACL 首选**，AppContainer 降为读侧增强）、12 条最小加固、v2.3+ 执行器阶段 | ✅ 定稿 |
| `docs/agent-v2.3-subagent-arch.md` | 子智能体运行时、委派工具 schema、权限继承（更严格者胜、full-auto 永不继承）、预算并发、父子取消、数据模型、嵌套 UI、四阶段 10–14 人日 | ✅ 定稿 |
| `docs/agent-v2.1-v2.2-roadmap.md` | 子 Agent 排期 **v2.4**（9–15 人日）、新增 v2.3/v2.4 版本行、前置依赖、边界 | ✅ 定稿 |

另有 `78f0b19 ci(gitee)`：Gitee 镜像改为 release 只同步 tag 与说明，不再上传安装包（Gitee 附件上限 100MB，安装包约 109MB 必失败）。

---

## 3. 未提交的在途工作：v2.2 M1 外部后端骨架

### 3.1 新增文件

```
src/js/main/agent/external/
  backendRegistry.js    5.1 KB  后端目录/能力声明/选择校验/权限档映射
  probe.js              7.6 KB  可执行文件发现 + --version 解析 + 缓存
  processHost.js       11.7 KB  spawn、JSONL 分帧、缓冲、超时、killTree、退出码
  jsonRpcClient.js      5.8 KB  自增 id 关联、通知分发、服务端请求、未知方法 fail-closed
  codexAppServer.js     3.7 KB  initialize / thread/start / turn/start / turn/interrupt
  run.js               19.4 KB  handleExternalAgentRequest()，L1 文本流式 + 停止 + 错误回退
src/js/externalEngines.js       渲染层外部引擎配置 UI 逻辑
test/fixtures/
  fake-codex-app-server.cjs     模拟 JSONL JSON-RPC 引擎（测试夹具）
  fake-codex.cjs                模拟可执行文件（--version 探测用）
test/unit/agent-external-process.test.js
test/unit/agent-external-ipc.test.js
```

### 3.2 修改文件（`git diff --stat`，+497/−18）

| 文件 | 改动 |
|---|---|
| `src/js/main/ipc.js` | +160：六个外部引擎 IPC（`list-external-backends` / `probe-external-backend` / `choose-external-engine-path` / `clear-external-engine-path` / `set-external-engine-enabled` / `test-external-engine`），`send-message-stream` 按 `requestData.backend` 白名单路由 |
| `src/js/main/store.js` | +120：`settings.externalEngines` 主进程独占段、默认值与规范化 |
| `src/js/agent.js` | +76：请求字段带 `backend`、外部引擎状态 |
| `src/js/main/agent/loop.js` | +35：外部相关的最小接线 |
| `src/assets/css/sidebar-v21.css` | +27：外部引擎设置区样式 |
| `index.html` | +23：设置页外部引擎配置区 DOM |
| `src/js/agentUi.js` | +19：引擎标识展示 |
| `src/js/chat.js` | +17：`chat.backend` 字段 |
| `src/js/main/agent/session.js` | +14：`run-header` 可选 `backend` / `external` 字段 |
| `src/js/events.js` | +13：外部引擎相关事件绑定 |
| `preload.js` | +8：六个新 API 暴露 |
| `src/js/settings.js` | +3：设置页入口 |

### 3.3 验证状态

- ⚠️ **未跑过任何完整测试**。`npm test` / `npm run test:electron` / `npm run test:agent` 的通过情况**未知**。
- 客户端开发在中断前正在跑单测，未回报结果。
- **接手第一件事就是跑测试**，不要假设它能过。

### 3.4 已知风险点（接手必查）

1. `ipc.js` 的 +160 行改动最大，路由白名单与六个 IPC 的 `handleTrusted` 校验需逐条核对。
2. `store.js` 的 +120 行涉及 `save-settings` 回填与 `get-settings` 不下发路径——这是安全边界，必须验证「渲染层拿不到引擎路径」。
3. 外部禁用 full-auto（强制降 standard + notice）是否真的实现，需 grep 确认。
4. 外部模式下隐藏 MCP 选择器（`#agent-mcp-control`）是否已做。
5. `run.js` 的 L1 是否**没有**伪造步骤卡与审批（M1 范围不含 M2 的结构化事件与审批桥）。

---

## 4. 下次开工的精确顺序

```powershell
# 0. 清环境变量，否则 Electron 按 Node 模式跑
$env:ELECTRON_RUN_AS_NODE = $null

# 1. 先确认工作区状态与 M1 改动仍在
cd D:\Program\Compiler\GitFile\chat-in-one
git status --short
git log --oneline -1        # 应为 3e1ac2f

# 2. 跑单测，看 M1 改动的真实影响面
npm test -- --ci --runInBand

# 3. 依次跑其余三条
npm run test:electron
npm run test:agent
npm run test:agent-only
```

然后按顺序：

1. 读 `docs/agent-v2.2-arch.md` §2（外部引擎后端架构全节）与 `docs/agent-v2.2-prd.md` §6.1–6.2（AC-1..AC-11）
2. 读 `docs/agent-v2.2-m1-handoff.md`（客户端开发写的实现级交接，若已生成）
3. 修复测试失败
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
| v2.2 | 外部 Agent 后端（Codex L2）+ 审批打磨 + todo 只读清单 | 10–14 人日 | **M1 进行中** |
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
