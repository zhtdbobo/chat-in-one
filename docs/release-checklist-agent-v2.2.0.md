# chat-in-one v2.2.0 发布检查清单（草稿）

- 日期：2026-12-19 · 状态：**草稿**（未改版本号、未跑测试、未打包、未 commit；待 Chief 通知后定稿执行）
- 当前 HEAD：`8a778c2`（v2.2 M3 代码已提交）；`package.json` 仍为 `2.1.1`
- 目标版本：v2.2.0（`package.json` 2.1.1 → 2.2.0；`package-lock.json` 顶层及根包同步 2.2.0）
- 前序：v2.1.1（`86e6649 chore(release): v2.1.1` 已提交并发布）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.2.0.md`（草稿）、`docs/agent-v2.2-prd.md`、`docs/agent-v2.2-arch.md`、`docs/agent-v2.2-m2-notes.md`、`docs/agent-v2.2-m3-notes.md`、`docs/agent-v2.2-m2-acceptance-report.md`、`docs/agent-v2.2-m1-smoke-report.md`、`docs/reviews/security-review-v2.2-m1.md` §7、`docs/reviews/security-review-v2.2-m2.md`

## 当前进度总览（草稿）

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 0. 等定稿 | ⏳ 进行中 | M3 安全评审、M3 独立验收、W109 沙箱最小加固、mockup 尚未落盘；定稿后回填本文与发布说明 |
| 1. 版本号与文档 | ⏳ 待定稿后执行 | package.json / package-lock → 2.2.0；README v2.2.0 小节；AGENTS 数字与外部引擎/todo/审批描述 |
| 2. 全量验证 | ⏳ 待定稿后执行 | 五条 + `test:external`，清 `ELECTRON_RUN_AS_NODE` |
| 3. 打包 `npm run dist` | ⏳ 待定稿后执行 | 三件产物 + 校验值；EBUSY 用外部目录绕过 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 见第 4 节 |
| 5. 发布后验证 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（待定稿后执行）

- [ ] `package.json` → `"version": "2.2.0"`（严格大于线上 2.1.1）。
- [ ] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` → 2.2.0。
- [ ] `README.md` 顶部 → `当前版本：v2.2.0（Windows x64）`，链接 `docs/release-notes-agent-v2.2.0.md`；新增 `### v2.2.0 更新` 小节（外部引擎 L2/只读限定、todo 只读清单、审批打磨、沙箱加固状态、Gitee 只镜像代码）；上一版小节加历史提示。
- [ ] `README.md` 更新点：
  - 外部引擎段落：设置 → 外部引擎、对话级切换、实验性、当前只读档（standard 待真实冒烟）、不继承凭据/配置、不支持恢复/继续、沙箱非读取隔离。
  - 审批段落：为什么询问、命令动作摘要、拒绝附理由、每次单独询问、外部引擎差异提示。
  - todo 段落：`todo_write` 只读清单、纯展示不阻塞不审批、仅内置 Agent。
  - 测试数字段落：`npm test` 39 套件/505 项（以定稿复跑为准）、新增 `test:external` 13 项。
  - 「发布新版本」检查清单链接换成 v2.2.0。
- [ ] `AGENTS.md` 更新点：
  - Commands：`npm test` 数字、新增 `npm run test:external`（外部引擎 E2E，假引擎）、各命令数字。
  - Key Modules：`src/js/main/agent/external/*`（backendRegistry/probe/processHost/jsonRpcClient/codexAppServer/run/eventMap/approvalBridge）、`src/js/main/agent/tools/plan.js`、`src/js/externalEngines.js`、`test/electron/agent-external.cjs`、`test/fixtures/fake-codex-app-server.cjs`。
  - Key Patterns：外部引擎默认 builtin、只读档限定、permission 降档 notice、审批桥 fail-closed、todo_write auto 只读展示、`chat.backend`/`externalThreads`/`external` run 字段、`todo-updated` 记录、审批 `reason`/`commandActions`/`feedback`。
  - 清除过时描述（若 v2.2 有变化）。
- [ ] `docs/release-notes-agent-v2.2.0.md` 定稿：删除全部「草稿 / 待定稿 / TODO」标记，回填 W109 沙箱结果、M3 安全评审/独立验收结论、最终测试数字、打包产物。
- [ ] `docs/release-checklist-agent-v2.2.0.md` 定稿（本文件）。
- [ ] 复核：`git diff -- package.json package-lock.json README.md AGENTS.md`；`git status --short` 确认不误提交无关文件；不改 `src/` 业务逻辑（发布阶段只改文档/版本号）。

## 2. 全量验证（待定稿后执行）

> 清除 `ELECTRON_RUN_AS_NODE` 后执行：
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
> ```

| 命令 | 当前自报（待定稿复跑） | 本次结果 |
| --- | --- | --- |
| `npm test -- --runInBand` | 39 suites / 505 tests | 待执行 |
| `npm run test:external` | 13 项 | 待执行 |
| `npm run test:electron` | 60 项（上报口径） | 待执行 |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | 待执行 |
| `npm run test:stress` | 7 + 1 | 待执行 |
| `npm run test:agent-only` | 27 项 | 待执行 |

- [ ] 全部命令 exit 0；记录退出码与实际输出；数字与发布说明、README、AGENTS 三处一致。
- [ ] `test:external` 目前无 `pretest:external` 钩子；若本次 `npm run build:assets` 未跑，先手动跑或补钩子（定稿时评估）。
- [ ] 真实 Codex 冒烟（`docs/agent-v2.2-m1-smoke-report.md`）已做 M1 只读路径；M3 若改了外部引擎/审批，定稿前评估是否需重跑冒烟。
- [ ] `git status --short` 复核提交范围（不含 `dist/`、临时文件、token）。
- 风险：`test:agent`/`test:agent-only`/`test:external` 依赖真实 Electron 隐藏窗口；`test:stress` 约 25–30s，别跳过。
- 说明：v2.2 新增测试（自报）`agent-external-eventmap`、`agent-external-approval`、`agent-external-ipc`、`agent-external-process`、`agent-todo`、`agent-v2.2-m1-acceptance`、`agent-v2.2-m2-fixes`、`agent-external.cjs` 等；具体数字以定稿复跑为准。

## 3. 打包（待定稿后执行）

- [ ] 打包前确认旧 `dist/` 状态；如被宿主进程锁住 `dist\win-unpacked\resources\app.asar` 导致 EBUSY，使用外部临时 config 输出到 `%TEMP%` 构建后再复制三件（见第 7 节）。
- [ ] 在项目根目录执行 `npm run dist`（`predist` 会 `npm run build:assets && npm run clean`，**清空整个 `dist/`**，旧包先备份）。
- [ ] 确认 `dist/` 三件（命名带 2.2.0）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.2.0.exe` | 安装包 | 待执行 |
| `dist/chat-in-one-Setup-2.2.0.exe.blockmap` | 差量更新 | 待执行 |
| `dist/latest.yml` | 自动更新清单 | 待执行 |

- [ ] 打开 `latest.yml` 核对：`version: 2.2.0`、`path: chat-in-one-Setup-2.2.0.exe`、size 与 sha512 与安装包一致（本地重算 SHA512）。
- [ ] 记录安装包 SHA256、blockmap SHA256、latest.yml SHA256 留档。
- [ ] 确认 `dist/win-unpacked/resources/app-update.yml` 为 provider: github / owner: zhtdbobo / repo: chat-in-one。
- [ ] **只上传三件**；不要上传 `win-unpacked/`、`builder-*.yml` 等中间产物。
- [ ] 打包后评估：外部引擎在打包版中能否发现本机 `codex`（`CHAT_IN_ONE_CODEX_BIN` 仅非打包测试环境生效；真实打包版未验，见发布说明已知限制）。
- 风险：`latest.yml` 漏传 → 客户端检查不到更新；`blockmap` 漏传 → 差量更新失效；三件必须同一次构建。
- 风险：`npm run publish` 没有 pre 钩子；`npm run dist` 会清空 dist；若 app.asar 被宿主占用（EBUSY），用外部临时 config 输出到 `%TEMP%`（files 排除项目内所有 `dist-release*` 残留，避免把旧构建打进 asar）后复制三件到 `dist/` 并复核 hash；临时输出目录不要放在项目内。

## 4. 提交、tag 与发布 Release（待 Chief 执行）

- [ ] 提交本轮改动（版本号、README/AGENTS、发布文档）：
  ```powershell
  git add -A
  git status --short
  git commit -m "release: v2.2.0"
  ```
- [ ] 打 tag 并推送：
  ```powershell
  git tag v2.2.0
  git push origin master --tags
  ```
- [ ] 发布 Release（推荐 draft → 上传三件 → Publish release，避免 release 事件附件竞态）：
  ```powershell
  gh release create v2.2.0 --draft --title "v2.2.0" --notes-file docs/release-notes-agent-v2.2.0.md
  gh release upload v2.2.0 "dist/chat-in-one-Setup-2.2.0.exe" "dist/chat-in-one-Setup-2.2.0.exe.blockmap" "dist/latest.yml"
  # 在 GitHub 网页点「Publish release」
  ```
- [ ] 方式 B（一条命令）：`gh release create v2.2.0 "dist/chat-in-one-Setup-2.2.0.exe" "dist/chat-in-one-Setup-2.2.0.exe.blockmap" "dist/latest.yml" --title "v2.2.0" --notes-file docs/release-notes-agent-v2.2.0.md`（注意附件竞态）。
- [ ] 方式 C：`$env:GH_TOKEN = "<token>"` → `npm run publish`（只认 `GH_TOKEN`/`GITHUB_TOKEN` 环境变量，不读 gh 登录态；创建 Draft Release，要再去 GitHub 点「Publish release」）。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.2.0`、三件资产齐全、`latest.yml` 可下载。
- [ ] **Gitee 镜像**：`.github/workflows/sync-to-gitee.yml` 的 release job 只推送 tag，**不创建 Gitee Release、不传安装包**（Gitee Release 附件上限 100 MB，安装包约 109 MB 必失败；用户已确认只同步代码）；`mirror` job 对 push 镜像代码与 tag（3 次重试）。验证口径：Gitee 有 tag、代码已同步即可，不要等 Gitee Release 或附件。
- 风险：Draft Release 不触发 workflow、`releases/latest/download` 取不到产物；必须点「Publish release」。
- 风险：Gitee 镜像 tag 推送失败 3 次后只 warning 不判红；需人工确认 Gitee 有 tag（mirror job 仍会在 push 时同步代码）。
- 风险：workflow 依赖 secrets `GITEE_SSH_KEY`/`GITEE_USER`；缺失只影响 Gitee 镜像。
- 风险：Release notes 写明外部引擎为实验性、当前仅只读档、standard 待真实冒烟、外部引擎非读取隔离沙箱等。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v2.1.1 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.2.0 并下载、重启安装；装完确认版本为 2.2.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像 generic feed（读 `latest.yml`），失败回退 GitHub 官方源（`src/js/main/updater.js`）；仅打包版生效（`app.isPackaged`）。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 检查失败。
- [ ] 首启人工检查：
  - [ ] 设置 → 外部引擎：可配置/测试连接，显示引擎可用性与版本、实验性标注；默认自带 Agent 不变。
  - [ ] 对话头部引擎徽标可切换（空对话直接切、有消息二次确认、运行中禁用）；未配置时禁用态引导。
  - [ ] 外部对话权限档：仅只读可选，「标准」「全自动」置灰标「待验证」；请求 standard/full-auto 被降只读并提示。
  - [ ] 外部引擎只读档发消息：文本流、取消、错误提示、回退条「改用自带 Agent 重试」（不自动重发）。
  - [ ] 内置 Agent：todo 清单（`todo_write`）展示、实时更新、重载还原、不阻塞不审批；审批卡显示为什么询问/命令动作摘要/拒绝附理由/每次单独询问提示；外部审批卡显示引擎徽标与差异说明（若可达）。
  - [ ] 旧对话/旧导出导入兼容；MCP 管理/选择器、工作区侧边栏、默认工作区、三档权限（内置）正常。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级人工走查。
- [ ] 确认 Gitee 有 tag `v2.2.0` 且代码已同步（不期待 Release 或附件）。
- 风险：`latest.yml` 的 version 与安装包名不是 2.2.0 → 检查不到更新。

## 6. 回滚预案

- [ ] 发布前保留 v2.1.1 安装包与 `latest.yml` 备份（及校验值）。
- [ ] 若 v2.2.0 阻断：GitHub 处理 v2.2.0 Release（取消发布/删除/标 pre-release），必要时恢复旧版 latest.yml；已升级用户不会自动降级，提供 v2.1.1 安装包手动安装（先备份 userData）。
- [ ] 数据兼容：v2.2 只新增 `settings.externalEngines`、`chat.backend`、run `backend`/`external` 字段、`todo-updated` 记录、消息 `agent.todos`、审批 `reason`/`commandActions`/`feedback` 等，不删旧字段；回滚到 v2.1.1 后外部对话按内置 Agent 执行、todo 面板与审批新字段不显示、`externalEngines` 设置被忽略；建议备份 userData。
- [ ] 无 `CHAT_IN_ONE_AGENT_ONLY` 运行开关；回滚仅旧版安装包或回退代码重新打包。

## 7. 打包踩坑备忘（EBUSY 绕过）

- 症状：`npm run dist` 在 clean 后打包阶段报 `EBUSY: resource busy or locked, unlink '...\dist\win-unpacked\resources\app.asar'`；宿主进程（DSH/WorkBuddy 一类 Electron 应用）锁住旧 `app.asar`，`clean` 删不掉、electron-builder 也覆盖不了。
- 解法：用外部临时 config 输出到 `%TEMP%`，再把三件产物复制回 `dist/`：
  ```powershell
  $cfg = Join-Path $env:TEMP 'chat-in-one-v220-builder-config.json'
  $out = Join-Path $env:TEMP 'chat-in-one-v220-dist'
  node -e "const fs=require('fs'),p=require('./package.json');const b=JSON.parse(JSON.stringify(p.build));b.directories=b.directories||{};b.directories.output=process.argv[1];b.files=['**/*','!dist','!dist-release','!dist-release-v21','!dist-release-v220'];fs.writeFileSync(process.argv[2],JSON.stringify(b,null,2))" "$out" "$cfg"
  npx electron-builder --win --config $cfg
  Copy-Item "$out\chat-in-one-Setup-2.2.0.exe","$out\chat-in-one-Setup-2.2.0.exe.blockmap","$out\latest.yml" dist -Force
  ```
- 关键点：临时 config 的 `files` 必须排除项目内所有 `dist-release*` 残留目录，否则会把旧构建打进 asar（v2.1.0 曾出现 app.asar 从 84MB 膨胀到 167MB）；`dist-release*/` 不要提交。
- 校验：复制后必须本地重算 exe 的 SHA512 与 `latest.yml` 的 `sha512` 比对，并记录 SHA256。

## 8. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| 定稿前改版本号/打包 | 数字或结论未定，发布错版本 | 第 0 步先等 M3 安全评审/独立验收/W109 定稿 |
| 外部引擎 standard 未开放被误写成已支持 | 用户误以为写/命令必弹卡 | 发布说明与 README 写明当前仅只读、standard 待真实冒烟 |
| 真实模型未验证（中转站 403，冒烟用本机桩） | 用户以为已真实验证 | 发布说明诚实写明冒烟范围 |
| 外部引擎沙箱非读取隔离 | 用户误以为工作区是硬边界 | UI/文档明示「工作区对外部引擎不是硬保证」 |
| `npm run dist` 的 `predist` 清空整个 `dist/` | 旧包丢失 | 打包前把旧 dist 拷到别处 |
| `npm run publish` 无 pre 钩子 | build:assets 未跑 | 先 `npm run build:assets` 或 `npm run dist` 路线 |
| `GH_TOKEN` 只用环境变量 | 未设失败；误提交泄密 | 只 `$env:GH_TOKEN=...`，不写文件 |
| `npm run publish` 默认 Draft | 客户端查不到更新 | 去 GitHub 点「Publish release」 |
| 漏传 `latest.yml` | 客户端检查不到更新 | 实列三件 + 发布后下载确认 |
| 安装包未签名 | SmartScreen | 预期，发布说明写明 |
| 无 CI 跑测试 | 漏回归 | 第 2 节手动全跑 |
| `app.asar` 被宿主占用 EBUSY | dist 构建失败 | 第 7 节外部临时 config 绕过 |
| Gitee 只镜像代码与 tag | 用户以为 Gitee 有安装包 | 验证口径改为 Gitee 有 tag 即可；GitHub Release 是唯一安装包来源 |
| 打包版原生确认/安装升级/真实 Codex 未人工走查 | 观感/流程问题 | 第 5 节人工验证 |

## 附：.github/workflows 与打包配置只读核对（2026-12-19，未改）

- `.github/workflows/` 只有 `sync-to-gitee.yml`：无测试/构建 CI；`nicennnnnnnlee/action-gitee-release@master` 已不再使用（release job 只推 tag）；`mirror` job 对 push 镜像代码与 tag，3 次重试（每次 30s）；release job 推 tag 3 次失败后 warning 不判红；Draft Release 不触发 release job。
- `package.json` 的 `build` 配置可不改：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github/zhtdbobo/chat-in-one`、`asar true`、`files ["**/*","!dist"]`。
- `scripts`：`test:external` 已存在（`electron test/electron/agent-external.cjs`），但无 `pretest:external` 钩子；`test:stress` = long-text + agent-stress；`predist` = build:assets + clean。
- `build.files` 未排除 `docs/`、`test/`、`scripts/` → 会打进 app.asar（体积偏大）；不阻塞，后续可收窄。
- 无签名配置；无 `CHAT_IN_ONE_AGENT_ONLY` 回滚开关。

## 9. 待定稿项清单（定稿前必须收口）

1. **W109 沙箱最小加固**：起草时尚未落盘；定稿时若已落地，补进发布说明「沙箱最小加固」节并更新风险/限制；若未落地，写明「本版未包含」。
2. **M3 安全评审**：结论与剩余项；若有应修/阻断，定稿前修复或如实列入已知限制。
3. **M3 独立验收**：结论与缺陷；最终测试数字以定稿复跑为准（当前自报 39 套件 / 505 项、`test:external` 13 项）。
4. **UI 走查 / mockup**：外部引擎与审批打磨的走查结果；未入库 mockup 的处理。
5. **README / AGENTS 更新**：等定稿后按第 1 节执行（本稿阶段未改）。
6. **版本号**：定稿后 `package.json` / `package-lock.json` → 2.2.0（本稿阶段未改）。
7. **`test:external` 的 `pretest:external` 钩子**：是否补（当前无，需要时在定稿时评估，不改测试逻辑）。
8. **真实 Codex standard 档冒烟**：若定稿前补测通过并开放 standard，需更新「外部引擎仅只读」的表述与 UI 行为；未通过则保持只读限定。

## 10. 发布准备执行记录

（定稿后回填：测试、打包、校验值、提交/Release 状态）
