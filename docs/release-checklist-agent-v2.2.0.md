# chat-in-one v2.2.0 发布检查清单

- 日期：2026-12-19 · 状态：发布准备完成（版本号/文档/验证/打包已执行；提交、tag、Release 待 Chief）
- 目标版本：v2.2.0（`package.json` 2.1.1 → 2.2.0；`package-lock.json` 顶层及根包同步 2.2.0）
- 前序：v2.1.1（`86e6649 chore(release): v2.1.1` 已提交并发布）
- 当前 HEAD：`1b39319`（v2.2 M3 安全评审应修修复）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.2.0.md`、`docs/agent-v2.2-prd.md`、`docs/agent-v2.2-m2-notes.md`、`docs/agent-v2.2-m3-notes.md`、`docs/agent-v2.2-sandbox-notes.md`、`docs/agent-v2.2-m1-acceptance-report.md` §13、`docs/agent-v2.2-m2-acceptance-report.md`、`docs/agent-v2.2-m3-acceptance-report.md`、`docs/reviews/security-review-v2.2-m1.md` §7、`docs/reviews/security-review-v2.2-m2.md`、`docs/reviews/security-review-v2.2-m3.md`、`docs/reviews/ui-v2.2-review.md`、`docs/agent-v2.2-standard-smoke-report.md`

## 当前进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ✅ 已完成，发布前复核 | package.json / package-lock 2.2.0；README v2.2.0 小节；AGENTS 数字与外部引擎/todo/审批/沙箱描述；发布说明与检查清单定稿 |
| 2. 全量验证 | ✅ 已完成 | 六条命令全部 exit 0，见第 2 节与第 9 节 |
| 3. 打包 `npm run dist` | ✅ 已完成（本次直接成功，未触发 EBUSY） | 三件产物 + 校验值，见第 3 节 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 见第 4 节 |
| 5. 发布后验证 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（已完成）

- [x] `package.json` → `"version": "2.2.0"`（严格大于线上 2.1.1）。
- [x] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` → 2.2.0。
- [x] `README.md` 顶部 → `当前版本：v2.2.0（Windows x64）`，链接 `docs/release-notes-agent-v2.2.0.md`；新增 `### v2.2.0 更新` 小节（外部引擎 L2/只读限定、todo 只读清单、审批打磨、沙箱最小加固、UI 修复、Gitee 只镜像代码/不从 Gitee 更新）；测试数字 560 项 / 40 套件、`test:external` 13 项；「已知未做」更新为 v2.2.0。
- [x] `AGENTS.md`：Commands → 560 tests / 40 suites、60 checks、main 48 + crash/verify 3、7+1、agent-only 27、新增 `npm run test:external` 13 项；Key Modules 新增 `agent/external/*`（8 个文件：backendRegistry/probe/processHost/jsonRpcClient/codexAppServer/run/eventMap/approvalBridge）、`tools/plan.js`、`externalEngines.js`、`agent-external.cjs` 与 fake fixture；Key Patterns 新增 External engine / Todo read-only list / Approval polish / Sandbox minimal hardening / Gitee & update channel。
- [x] `docs/release-notes-agent-v2.2.0.md` 定稿（无未定稿占位，全部结论已回填）：更新内容 / 移除的功能 / 兼容与旧数据 / 升级注意 / 回滚注意 / 已知限制 / 安全提示与接受风险 / 验证命令与结果 / 安装说明。
- [x] `docs/release-checklist-agent-v2.2.0.md` 定稿（本文件）。
- [ ] 发布前复核：`git diff -- package.json package-lock.json README.md AGENTS.md` 无遗漏；`git status --short` 确认不误提交无关文件（`release-notes-v1.2.5.md` 是用户既有未跟踪文件，**不要动**）；不改 `src/` 业务逻辑。
- 说明：`test:external` 仍无 `pretest:external` 钩子（本轮未补，避免改动 scripts 行为）。

## 2. 全量验证（已完成，2026-12-19 实测）

> 清除 `ELECTRON_RUN_AS_NODE` 后执行：
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> $env:ELECTRON_RUN_AS_NODE = $null
> ```

| 命令 | 实测结果 | 说明 |
| --- | --- | --- |
| `npm test -- --ci --runInBand` | ✅ 40 suites / 560 tests（exit 0） | Jest 全量（含 v2.2 外部引擎、todo、审批打磨、沙箱最小加固、UI 修复、独立验收） |
| `npm run test:electron` | ✅ 60 项（上报口径，exit 0） | 渲染器 smoke |
| `npm run test:agent` | ✅ main 48 + crash 1 + verify 3（exit 0） | 内置 Agent 端到端 |
| `npm run test:stress` | ✅ 7 + 1（exit 0） | 长文本压力 + Agent 50 步长任务 |
| `npm run test:agent-only` | ✅ 27 项（exit 0） | v2.1/v2.1.1 独立验收 |
| `npm run test:external` | ✅ 13 项（exit 0） | 外部引擎 Electron E2E（假 Codex app-server 夹具） |

- [x] 六条命令全部 exit 0，实际计数已回填发布说明与 README/AGENTS。
- [ ] 提交前 `git status --short` 复核提交范围（不含 `dist/`、临时文件、token）。
- 风险：`test:agent`/`test:agent-only`/`test:external` 依赖真实 Electron 隐藏窗口；`test:stress` 约 25–30s，别跳过。
- 说明：本次 Jest 560 项含 W109 沙箱测试（+12）、M3 独立验收 32 项、UI 修复与安全评审修复测试；`test:external` 13 项含 M1 6 + M2 3 + M3 1 + 停止/回退/full-auto/no-leaks。

## 3. 打包（已完成，本次 `npm run dist` 直接成功）

- [x] 打包前旧 `dist/` 仅含 v2.1.1 三件产物；`npm run dist` 的 `predist` 自动执行 `build:assets` + `clean`（清空整个 `dist/`）。
- [x] `npm run dist` exit 0（electron-builder 26.15.3 / Electron 43.2.0 / NSIS x64，未触发 EBUSY）。
- [x] 确认 `dist/` 三件（命名带 2.2.0）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.2.0.exe` | 安装包 | 115,711,911 字节（约 110.35 MB），2026-12-19 12:36:38 |
| `dist/chat-in-one-Setup-2.2.0.exe.blockmap` | 差量更新 | 121,063 字节（约 118.2 KB），2026-12-19 12:36:42 |
| `dist/latest.yml` | 自动更新清单 | 351 字节，2026-12-19 12:36:42 |

- [x] `latest.yml` 核对：`version: 2.2.0`、`path: chat-in-one-Setup-2.2.0.exe`、`size: 115711911`、`sha512: Jf1rZQ0D99tviNnqKs1ncPFl/kE3iWWEh5w9TfuUzw6VVbghfNgAvNqLuwoGVsqoFqOdleTmiiKJo7V+2vXZpw==`，本地重算 SHA512 一致（MATCH）。
- [x] SHA256：exe `930E28A3357EB0A439FA743B752D1A69E73BD7C13A50F93300BAA757B20EA75C`；blockmap `CEAA6A63ABD5AF9E3F1ACDA367320913206AC3894161E1CAC416A71B742E791A`；latest.yml `2DF7186A348D49BFBF1133AD6ED0525B34CACB1EECB378FB966449742E374F44`。
- [x] `dist/win-unpacked/resources/app-update.yml`：provider github / owner zhtdbobo / repo chat-in-one / updaterCacheDirName chat-in-one-updater；`win-unpacked/resources/app.asar` 87,146,077 字节。
- [ ] **只上传三件**；不要上传 `win-unpacked/`、`builder-*.yml` 等中间产物。
- 风险：`latest.yml` 漏传 → 客户端检查不到更新；`blockmap` 漏传 → 差量更新失效；三件必须同一次构建。
- 风险：本次 `npm run dist` 成功属运气（宿主未锁旧 `app.asar`）；若下次被锁报 EBUSY，用第 8 节外部临时 config 输出到 `%TEMP%` 再复制三件。
- 风险：`build.files` 未排除 `docs/`、`test/`、`scripts/`，会打进 app.asar（本次 asar 87MB，比 v2.1.1 的 84MB 更大）；不阻塞发布，后续可收窄。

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
- [ ] **Gitee 镜像（只同步代码与 tag）**：`.github/workflows/sync-to-gitee.yml` 的 release job 只推送 tag，**不创建 Gitee Release、不上传安装包**；`mirror` job 对 push 镜像代码与 tag（3 次重试）。验证口径：Gitee 有 tag、代码已同步即可；**安装包只发布在 GitHub Release，客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**。
- 风险：Draft Release 不触发 workflow、`releases/latest/download` 取不到产物；必须点「Publish release」。
- 风险：Gitee 镜像 tag 推送失败 3 次后只 warning 不判红；需人工确认 Gitee 有 tag。
- 风险：workflow 依赖 secrets `GITEE_SSH_KEY`/`GITEE_USER`；缺失只影响 Gitee 镜像。
- 风险：Release notes 写明外部引擎为实验性、当前仅只读档、standard 待真实冒烟、外部引擎非读取隔离沙箱、命令沙箱只是风险标注不是沙箱。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v2.1.1 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.2.0 并下载、重启安装；装完确认版本为 2.2.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像 generic feed（读 `latest.yml`），失败回退 GitHub 官方源（`src/js/main/updater.js`）；仅打包版生效（`app.isPackaged`）；确认不依赖 Gitee。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 检查失败。
- [ ] 首启人工检查：
  - [ ] 设置 → 外部引擎：可配置/测试连接，显示引擎可用性与版本、实验性标注；默认自带 Agent 不变。
  - [ ] 对话头部引擎徽标可切换（空对话直接切、有消息二次确认、运行中禁用）；未配置时禁用态引导。
  - [ ] 外部对话权限档：仅只读可选，「标准」「全自动」置灰标「待验证」；请求 standard/full-auto 被降只读并提示。
  - [ ] 外部引擎只读档发消息：文本流、取消、错误提示、回退条「改用自带 Agent 重试」（不自动重发）。
  - [ ] 内置 Agent：todo 清单（`todo_write`）展示、实时更新、重载还原、不阻塞不审批；审批卡显示为什么询问/命令动作摘要/拒绝附理由/每次单独询问提示/风险标注/超时；外部审批卡显示引擎徽标与差异说明（若可达）。
  - [ ] 旧对话/旧导出导入兼容；MCP 管理/选择器、工作区侧边栏、默认工作区、三档权限（内置）正常。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级人工走查。
- [ ] 确认 Gitee 有 tag `v2.2.0` 且代码已同步（不期待 Release 或附件）。
- 风险：`latest.yml` 的 version 与安装包名不是 2.2.0 → 检查不到更新。

## 6. 回滚预案

- [ ] 发布前保留 v2.1.1 安装包与 `latest.yml` 备份（及校验值）。
- [ ] 若 v2.2.0 阻断：GitHub 处理 v2.2.0 Release（取消发布/删除/标 pre-release），必要时恢复旧版 latest.yml；已升级用户不会自动降级，提供 v2.1.1 安装包手动安装（先备份 userData）。
- [ ] 数据兼容：v2.2 只新增 `settings.externalEngines`、`chat.backend`、run `backend`/`external`/`sandboxMode`/`enforcement`、`todo-updated` 记录、消息 `agent.todos`、审批 `reason`/`commandActions`/`feedback`/`riskTags` 等，不删旧字段；回滚到 v2.1.1 后外部对话按内置 Agent 执行、todo 面板与审批新字段不显示、`externalEngines` 设置被忽略；建议备份 userData。
- [ ] 无 `CHAT_IN_ONE_AGENT_ONLY` 运行开关；回滚仅旧版安装包或回退代码重新打包。

## 7. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| 外部引擎 standard 未开放被误写成已支持 | 用户误以为写/命令必弹卡 | 发布说明与 README 写明当前仅只读、standard 待真实冒烟；UI 置灰标「待验证」 |
| 真实模型未验证（中转站 403，冒烟用本机桩） | 用户以为已真实验证 | 发布说明诚实写明冒烟范围 |
| 外部引擎沙箱非读取隔离 | 用户误以为工作区是硬边界 | UI/文档明示「工作区对外部引擎不是硬保证」 |
| 命令沙箱只是风险标注 | 用户误以为有 OS 沙箱 | 发布说明/README/AGENTS 写明启发式、不拦截、不是沙箱；run 记录 `sandboxMode:'none'` |
| `npm run dist` 的 `predist` 清空整个 `dist/` | 旧包丢失 | 打包前把旧 dist 拷到别处 |
| `npm run publish` 无 pre 钩子 | build:assets 未跑 | 先 `npm run build:assets` 或 `npm run dist` 路线 |
| `GH_TOKEN` 只用环境变量 | 未设失败；误提交泄密 | 只 `$env:GH_TOKEN=...`，不写文件 |
| `npm run publish` 默认 Draft | 客户端查不到更新 | 去 GitHub 点「Publish release」 |
| 漏传 `latest.yml` | 客户端检查不到更新 | 实列三件 + 发布后下载确认 |
| 安装包未签名 | SmartScreen | 预期，发布说明写明 |
| 无 CI 跑测试 | 漏回归 | 第 2 节手动全跑 |
| `app.asar` 被宿主占用 EBUSY | dist 构建失败 | 第 8 节外部临时 config 绕过（本次未触发） |
| Gitee 只镜像代码与 tag | 用户以为 Gitee 有安装包 | 验证口径改为 Gitee 有 tag 即可；GitHub Release 是唯一安装包来源；客户端不从 Gitee 更新 |
| 打包版原生确认/安装升级/真实 Codex 未人工走查 | 观感/流程问题 | 第 5 节人工验证 |

## 8. 打包踩坑备忘（EBUSY 绕过）

- 症状：`npm run dist` 在 clean 后打包阶段报 `EBUSY: resource busy or locked, unlink '...\dist\win-unpacked\resources\app.asar'`；宿主进程（DSH/WorkBuddy 一类 Electron 应用）锁住旧 `app.asar`，`clean` 删不掉、electron-builder 也覆盖不了。v2.0.0、v2.1.0、v2.1.1 曾三次撞到，v2.2.0 本次未触发。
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

## 附：.github/workflows 与打包配置只读核对（2026-12-19，未改）

- `.github/workflows/` 只有 `sync-to-gitee.yml`：无测试/构建 CI；`mirror` job 对 push 镜像代码与 tag（3 次重试，每次 30s）；release job 只推 tag（3 次重试，失败 warning 不判红），不建 Gitee Release、不传附件；Draft Release 不触发 release job；不再使用 `action-gitee-release`。
- `package.json` 的 `build` 配置未改：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github/zhtdbobo/chat-in-one`、`asar true`、`files ["**/*","!dist"]`。
- `scripts`：`test:external` 已存在（`electron test/electron/agent-external.cjs`），无 `pretest:external` 钩子；`test:stress` = long-text + agent-stress；`predist` = build:assets + clean。
- 无签名配置；无 `CHAT_IN_ONE_AGENT_ONLY` 回滚开关；Gitee 只镜像代码与 tag，安装包只走 GitHub Release。

## 9. 发布准备执行记录（2026-12-19）

- **版本号与文档**：`package.json` 2.1.1 → 2.2.0；`package-lock.json` 顶层及根包 2.1.1 → 2.2.0；README 顶部 v2.2.0 + `### v2.2.0 更新` 小节 + 测试数字 560/40 + `test:external` 13 + Gitee/更新通道说明；AGENTS 数字、模块表（external/* 8 文件、plan.js、externalEngines.js、agent-external.cjs）、Key Patterns（外部引擎、todo、审批打磨、沙箱 none、Gitee）更新；`docs/release-notes-agent-v2.2.0.md` 与 `docs/release-checklist-agent-v2.2.0.md` 定稿（全部结论与数字已回填）。
- **验证（清 `$env:ELECTRON_RUN_AS_NODE=$null` 后依次执行，全部 exit 0）**：`npm test -- --ci --runInBand` → 40 suites / 560 tests（23.0s）；`npm run test:electron` → 60 项上报口径；`npm run test:agent` → main 48 + crash 1 + verify 3；`npm run test:stress` → 7 + 1；`npm run test:agent-only` → 27 checks；`npm run test:external` → 13 checks。
- **打包**：`npm run dist` exit 0（本次未触发 EBUSY；electron-builder 26.15.3 / Electron 43.2.0 / NSIS x64）；产物见第 3 节；`latest.yml` 的 version/sha512/size 与安装包一致。
- **未执行（留给 Chief）**：未 `git commit`、未 tag、未 push、未创建 GitHub Release、未上传。未改 `src/` 业务逻辑；未动 `release-notes-v1.2.5.md`；未改 Gitee 相关文件。
- **发布还差**：① Chief 提交并推送本轮版本/文档改动；② 打/推 tag `v2.2.0`；③ 创建 GitHub Release（建议 draft → 上传三件 → Publish）；④ 确认 Gitee 有 tag 且代码已同步（不期待 Release/附件）；⑤ 发布后在已装 v2.1.1 机器验证自动更新（GitHub feed / gh-proxy 镜像，不从 Gitee）与首启人工检查（第 5 节）；⑥ 保留 v2.1.1 安装包与 userData 备份作回滚。
