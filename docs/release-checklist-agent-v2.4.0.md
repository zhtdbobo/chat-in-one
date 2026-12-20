# chat-in-one v2.4.0 发布检查清单

- 日期：2026-12-21 · 状态：发布准备（版本号/文档已改；测试与打包见执行记录）
- 目标版本：v2.4.0（`package.json` 2.3.0 → 2.4.0；`package-lock.json` 顶层及根包同步 2.4.0）
- 前序：v2.3.0（已发布，tag `v2.3.0`）
- 当前 HEAD：`4017c9b`（v2.4 安全评审 V24-1..V24-3 修复 + 报告）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.4.0.md`、`docs/agent-v2.4-prd.md`、`docs/agent-v2.4-arch.md`、`docs/agent-v2.4-{a,b,c,d}-notes.md`、`docs/agent-v2.4-acceptance-report.md`、`docs/reviews/security-review-v2.4.md`、`docs/reviews/ui-v2.4-review.md`

## 当前进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ⏳ 本轮已改，发布前复核 | package.json / package-lock 2.4.0；README v2.4.0 小节；AGENTS 数字与子智能体模块表；发布说明/检查清单 |
| 2. 全量验证 | ✅ 已完成 | 七条命令全部 exit 0，见第 2 节与第 9 节 |
| 3. 打包 `npm run dist` | ✅ 已完成（EBUSY 后外部临时 config 绕过） | 三件产物 + 校验值，见第 3 节与第 9 节 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 见第 4 节 |
| 5. 发布后验证 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（本轮已改，发布前复核）

- [x] `package.json` → `"version": "2.4.0"`（严格大于线上 2.3.0）。
- [x] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` → 2.4.0。
- [x] `README.md` 顶部 → `当前版本：v2.4.0（Windows x64）`，链接 `docs/release-notes-agent-v2.4.0.md`；新增 `### v2.4.0 更新` 小节（子智能体 A–D、权限收紧、UI、预算、安全评审、数据兼容、Gitee 说明）；测试数字 956 项 / 68 套件；补 `npm run test:subagent` 说明与子智能体功能说明。
- [x] `AGENTS.md`：Commands 数字 → 956 tests / 68 suites、electron 73、agent 48+1+3、stress 7+1、agent-only 27、external 13、新增 `npm run test:subagent`（main 9 + crash 1 + verify 1）；模块表新增 `src/js/main/agent/subagents/{manager,runtime,tools,budget,result}.js`；Key Patterns 新增子智能体（权限收紧矩阵、默认关闭、预算、事件、UI 卡片、数据兼容）。
- [x] `docs/release-notes-agent-v2.4.0.md` 新建（结构同 v2.3.0：概述 / 更新内容 / 移除的功能 / 兼容与旧数据 / 升级注意 / 回滚注意 / 已知限制 / 安全提示 / 验证命令与结果 / 安装说明）。
- [x] `docs/release-checklist-agent-v2.4.0.md` 新建（本文件）。
- [ ] 复核：`git diff -- package.json package-lock.json README.md AGENTS.md`；`git status --short` 确认不误提交无关文件（`release-notes-v1.2.5.md` 为用户既有未跟踪文件，**不要动**）；不改 `src/` 业务逻辑。
- 风险：README/AGENTS 里「已知未做」仍写「子 Agent」必须改为 v2.4 已交付；过时的「镜像三件产物到 Gitee」「从 Gitee 更新」描述必须清零（Gitee 只镜像代码与 tag）。

## 2. 全量验证（已完成）

> 清除 `ELECTRON_RUN_AS_NODE` 后执行：
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> $env:ELECTRON_RUN_AS_NODE = $null
> ```

| 命令 | 预期（v2.4 定稿） | 本次结果 |
| --- | --- | --- |
| `npx jest --ci --runInBand` | 68 suites / 956 tests | ✅ 68 passed / 956 passed（exit 0） |
| `npm run test:subagent` | main 9 + crash 1 + verify 1 | ✅ main 9 + crash 1 + verify 1（exit 0） |
| `npm run test:electron` | 73 项 | ✅ 73 passed（exit 0） |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | ✅ exit 0，`passed:true`、`notImplemented:false`、`failed:false` |
| `npm run test:stress` | 7 + 1 | ✅ 7 + 1 exit 0 |
| `npm run test:agent-only` | 27 项 | ✅ 27 checks passed，`failures:[]` |
| `npm run test:external` | 13 项 | ✅ 13 checks passed，`failures:[]` |

- [ ] 七条命令全部 exit 0；记录各实际计数并与发布说明/README/AGENTS 一致。
- [ ] `git status --short` 复核提交范围（不含 `dist/`、临时文件、token）。
- 风险：`test:agent`/`test:agent-only`/`test:external`/`test:subagent` 依赖真实 Electron 隐藏窗口；`test:stress` 约 25–30s，别跳过。
- 说明：v2.4 新增 `agent-v2.4-acceptance.test.js`（22 项）、`agent-subagents-a.test.js`、`agent-subagent-permissions/manager/loop/renderer/ui/budget/recovery` 等测试与 `agent-subagent.cjs` E2E。

## 3. 打包（已完成）

- [ ] 打包前确认旧 `dist/` 状态；如被宿主进程锁住 `dist\win-unpacked\resources\app.asar` 导致 EBUSY，用第 8 节外部临时 config。
- [ ] 在项目根目录执行 `npm run dist`（`predist` 会 `npm run build:assets && npm run clean`，清空整个 `dist/`，旧包先备份）。
- [ ] 确认 `dist/` 三件（命名带 2.4.0）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.4.0.exe` | 安装包 | 116,013,342 字节（约 110.64 MB），2026-12-21 07:25:42 |
| `dist/chat-in-one-Setup-2.4.0.exe.blockmap` | 差量更新 | 121,305 字节（约 118.5 KB），2026-12-21 07:25:47 |
| `dist/latest.yml` | 自动更新清单 | 351 字节，2026-12-21 07:25:47 |

- [x] `latest.yml` 核对：`version: 2.4.0`、`path: chat-in-one-Setup-2.4.0.exe`、`size: 116013342`、`sha512: P85jfnThFRsvzLgVOBPXV4Co4opdY54XvFQ95WKQqpBdud9r/uNvibhhRDxTcwTGbBQjjFlZgQa20zoQWAhDsg==`，本地重算 SHA512 一致（MATCH）。
- [x] SHA256：exe `F4FF6DA8CF59251743B59E23A80783E2BD41E12C6F6B1D650DF6B9BB63D5349F`；blockmap `AD1E97CE612615E4296CB8578068EA9E227A2787023E2AC0079B8116D1C4DE48`；latest.yml `E65B0AB9F4C096C3AB4C4CC306B8F385D26341ECA7CDAD9D7855C8DFA8DBB3CD`。
- [x] `win-unpacked/resources/app-update.yml`：provider github / owner zhtdbobo / repo chat-in-one / updaterCacheDirName chat-in-one-updater；`win-unpacked/resources/app.asar` 88,857,151 字节。

- [ ] `latest.yml` 核对：`version: 2.4.0`、`path: chat-in-one-Setup-2.4.0.exe`、size 与 sha512 与安装包一致（本地重算 SHA512）。
- [ ] 记录安装包 SHA256、blockmap SHA256、latest.yml SHA256。
- [ ] 确认 `dist/win-unpacked/resources/app-update.yml` 为 provider: github / owner: zhtdbobo / repo: chat-in-one。
- [ ] **只上传三件**；不要上传 `win-unpacked/`、`builder-*.yml` 等中间产物。
- 风险：`latest.yml` 漏传 → 客户端检查不到更新；`blockmap` 漏传 → 差量更新失效；三件必须同一次构建。
- 风险：`npm run publish` 没有 pre 钩子；`npm run dist` 会清空 dist。

## 4. 提交、tag 与发布 Release（待 Chief 执行）

- [ ] 提交本轮改动：
  ```powershell
  git add -A
  git status --short
  git commit -m "release: v2.4.0"
  ```
- [ ] 打 tag 并推送（FlClash 只在 push 时临时打开，推完立即关闭）：
  ```powershell
  git tag v2.4.0
  git push origin master --tags
  ```
- [ ] 发布 Release（推荐 draft → 上传三件 → Publish release，避免 release 事件附件竞态）：
  ```powershell
  gh release create v2.4.0 --draft --title "v2.4.0" --notes-file docs/release-notes-agent-v2.4.0.md
  gh release upload v2.4.0 "dist/chat-in-one-Setup-2.4.0.exe" "dist/chat-in-one-Setup-2.4.0.exe.blockmap" "dist/latest.yml"
  # 在 GitHub 网页点「Publish release」
  ```
- [ ] 方式 B（一条命令）：`gh release create v2.4.0 "dist/chat-in-one-Setup-2.4.0.exe" "dist/chat-in-one-Setup-2.4.0.exe.blockmap" "dist/latest.yml" --title "v2.4.0" --notes-file docs/release-notes-agent-v2.4.0.md`（注意附件竞态）。
- [ ] 方式 C：`$env:GH_TOKEN = "<token>"` → `npm run publish`（只认 `GH_TOKEN`/`GITHUB_TOKEN` 环境变量，不读 gh 登录态；创建 Draft Release，要再去 GitHub 点「Publish release」）。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.4.0`、三件资产齐全、`latest.yml` 可下载。
- [ ] **Gitee 只镜像代码与 tag**：`.github/workflows/sync-to-gitee.yml` mirror job 镜像代码与 tag（3 次重试）；release job 只推 tag，不建 Gitee Release、不传安装包。**客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**。验证口径：Gitee 有 tag、代码已同步即可。
- 风险：Draft Release 不触发 workflow、`releases/latest/download` 取不到产物；必须点「Publish release」。
- 风险：workflow 依赖 secrets `GITEE_SSH_KEY`/`GITEE_USER`（无法从仓库确认）；缺失只影响 Gitee 镜像。
- 风险：Release notes 写明子智能体默认关闭、单根上限固定 4、V24-4..V24-8 与 UI L-01..L-03 未修、standard 仍只读等诚实限制。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v2.3.0 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.4.0 并下载、重启安装；装完确认版本为 2.4.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像 generic feed（读 `latest.yml`），失败回退 GitHub 官方源（`src/js/main/updater.js`）；仅打包版生效（`app.isPackaged`）；不依赖 Gitee。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 检查失败。
- [ ] 首启人工检查：
  - [ ] 设置 → 通用 → 子智能体：默认关闭；5 字段（开关/并发/深度/子步数/子工具调用）可保存并夹紧；关闭时工具列表无委派工具。
  - [ ] 打开后内置 Agent 工具含 `subagent`/`list_agents`/`send_message`/`interrupt_agent`；委派需审批（展示名称/任务摘要/请求档位/预计预算/工作区）；拒绝不建子 run。
  - [ ] 子卡片 9 态、父状态行、审批来源行、run 记录查看器子区块、历史还原、「收起全部」、外部引擎不注入子 Agent。
  - [ ] 权限收紧：full-auto 父下子最高 standard；readonly 父子写/命令被拒；子不读父对话、工作区继承父。
  - [ ] 旧对话/旧导出兼容；v2.3 的模型接入层、MCP v2.2、沙箱、外部引擎 Codex/DSH、工作区化侧边栏、todo、审批打磨正常。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级人工走查。
- [ ] 确认 Gitee 有 tag `v2.4.0` 且代码已同步（不期待 Release/附件）。
- 风险：`latest.yml` 的 version 与安装包名不是 2.4.0 → 检查不到更新。

## 6. 回滚预案

- [ ] 发布前保留 v2.3.0 安装包与 `latest.yml` 备份（及校验值）。
- [ ] 若 v2.4.0 阻断：GitHub 处理 v2.4.0 Release（取消发布/删除/标 pre-release），必要时恢复旧版 latest.yml；已升级用户不会自动降级，提供 v2.3.0 安装包手动安装（先备份 userData）。
- [ ] 数据兼容：v2.4 新增 `settings.agent.subagents`、run header 的 `parentRunId`/`rootRunId`/`depth`/`name`/`outputSchema`/`task`、`subagent-start`/`subagent-end` 记录、消息 `agent.subagents`、子 Agent 事件与 `agent-limit{scope:'subagent'}` 等，不删旧字段，`schemaVersion` 仍为 2。回滚到 v2.3.0 时旧版忽略未知字段、父子 run 记录仍可只读查看；v2.3.0 二进制打开 v2.4 数据未实测（O3），回滚前请备份 userData。
- [ ] 无 `CHAT_IN_ONE_AGENT_ONLY` 运行开关；回滚仅旧版安装包或回退代码重新打包。

## 7. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| 单根累计子 Agent 上限固定 4 未配置化（AC-19 部分通过） | 用户以为可调 1–8 | 发布说明写明固定 4；设置页只 5 字段 |
| V24-4..V24-8 建议未修、UI L-01~L-03 未改 | 低优先遗留 | 发布说明已知限制列明 |
| 子 Agent 不是独立信任边界（同用户/同工作区/同明文记录） | 用户误以为隔离 | 发布说明/安全提示写明 |
| readonly 父下委派控制工具仍弹审批（V24-1 口径） | 与 readonly 口径看似不一致 | 发布说明已写明是有意例外，子内 ask 工具仍拒绝 |
| standard 档仍只读（Codex/DSH） | 用户误以为 standard 可用 | 发布说明写明、UI 置灰「待验证」 |
| `npm run dist` 的 `predist` 清空整个 `dist/` | 旧包丢失 | 打包前备份旧 dist |
| `npm run publish` 无 pre 钩子 | build:assets 未跑 | 先 `npm run build:assets` 或 `npm run dist` |
| `GH_TOKEN` 只用环境变量 | 未设失败；误提交泄密 | 只 `$env:GH_TOKEN=...` |
| `npm run publish` 默认 Draft | 客户端查不到更新 | 去 GitHub 点「Publish release」 |
| 漏传 `latest.yml` | 客户端检查不到更新 | 实列三件 + 发布后下载确认 |
| 安装包未签名 | SmartScreen | 预期，发布说明写明 |
| 无 CI 跑测试 | 漏回归 | 第 2 节七条手动全跑 |
| `app.asar` 被宿主占用 EBUSY | dist 构建失败 | 第 8 节外部临时 config 绕过 |
| Gitee 只镜像代码与 tag | 用户以为 Gitee 有安装包 | 验证口径改为 Gitee 有 tag 即可；GitHub Release 是唯一安装包来源；客户端不从 Gitee 更新 |

## 8. 打包踩坑备忘（EBUSY 绕过）

- 症状：`npm run dist` 在 clean 后打包阶段报 `EBUSY: resource busy or locked, unlink '...\dist\win-unpacked\resources\app.asar'`；宿主进程锁旧 `app.asar`，`clean` 删不掉、electron-builder 也覆盖不了（v2.0.0/v2.1.0/v2.1.1/v2.3.0 撞过）。
- 解法：用外部临时 config 输出到 `%TEMP%`，再把三件产物复制回 `dist/`：
  ```powershell
  $cfg = Join-Path $env:TEMP 'chat-in-one-v240-builder-config.json'
  $out = Join-Path $env:TEMP 'chat-in-one-v24-dist'
  node -e "const fs=require('fs'),p=require('./package.json');const b=JSON.parse(JSON.stringify(p.build));b.directories=b.directories||{};b.directories.output=process.argv[1];b.files=['**/*','!dist','!dist-release','!dist-release-v21','!dist-release-v220','!dist-release-v23','!dist-release-v24'];fs.writeFileSync(process.argv[2],JSON.stringify(b,null,2))" "$out" "$cfg"
  npx electron-builder --win --config $cfg
  Copy-Item "$out\chat-in-one-Setup-2.4.0.exe","$out\chat-in-one-Setup-2.4.0.exe.blockmap","$out\latest.yml" dist -Force
  ```
- 关键点：临时 config 的 `files` 必须排除项目内所有 `dist-release*` 残留目录，否则会把旧构建打进 asar；`dist-release*/` 不要提交。
- 校验：复制后必须本地重算 exe 的 SHA512 与 `latest.yml` 的 `sha512` 比对，并记录 SHA256。

## 附：.github/workflows 与打包配置只读核对（2026-12-21，未改）

- `.github/workflows/` 只有 `sync-to-gitee.yml`：无测试/构建 CI；`mirror` job 对 push 镜像代码与 tag（3 次重试，每次 30s）；release job 只推 tag（3 次重试，失败 warning 不判红），不建 Gitee Release、不传附件；Draft Release 不触发 release job。
- `package.json` 的 `build` 配置未改：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github/zhtdbobo/chat-in-one`、`asar true`、`files ["**/*","!dist"]`。
- `scripts`：`test:subagent` 与 `pretest:subagent` 已存在；`test:external` 无 `pretest:external`；`test:stress` = long-text + agent-stress；`predist` = build:assets + clean。
- `src/js/main/updater.js` 只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，无 Gitee 更新通道。
- 无签名配置；无 `CHAT_IN_ONE_AGENT_ONLY` 回滚开关。

## 9. 发布准备执行记录（2026-12-21 07:20–07:27）

- **版本号与文档**：`package.json` 2.3.0 → 2.4.0；`package-lock.json` 顶层及根包 2.3.0 → 2.4.0；README 顶部 v2.4.0 + `### v2.4.0 更新` 小节 + 测试数字 956/68 + `test:subagent` 说明；AGENTS Commands 数字与 `test:subagent`、模块表 `agent/subagents/{manager,runtime,tools,budget,result}.js`、Key Patterns 子智能体段更新；`docs/release-notes-agent-v2.4.0.md`、`docs/release-checklist-agent-v2.4.0.md` 新建定稿。
- **验证（清 `$env:ELECTRON_RUN_AS_NODE=$null` 后依次执行，全部 exit 0）**：`npx jest --ci --runInBand` → 68 suites / 956 tests（40.0s）；`npm run test:subagent` → main 9 + crash 1 + verify 1；`npm run test:electron` → 73 passed；`npm run test:agent` → main 48 + crash 1 + verify 3；`npm run test:stress` → 7 + 1；`npm run test:agent-only` → 27 checks；`npm run test:external` → 13 checks。
- **打包**：`npm run dist` 因旧 `dist\win-unpacked\resources\app.asar` 被宿主锁定报 EBUSY；改用外部临时 config `%TEMP%\chat-in-one-v240-builder-config.json`（输出 `%TEMP%\chat-in-one-v24-dist`，files 排除 `dist`/`dist-release*`）构建成功（exit 0，app.asar 88,857,151 字节），把三件产物复制进 `dist/` 并复核 hash → 为第 3 节数字。`dist/win-unpacked` 为旧残留（不属于发布产物，别上传/别提交）。
- **Gitee 口径核对**：`src/js/main/updater.js` 只有 `gh-proxy.com` 镜像的 GitHub generic feed 与 GitHub 官方 provider，无 Gitee 更新通道；README 与 v2.4 发布文档均为「Gitee 只镜像代码与 tag、不建 Release、不传安装包；客户端不从 Gitee 更新」；`.github/workflows/sync-to-gitee.yml` 未改（mirror 镜像代码与 tag，release 只推 tag）。
- **Chief 发布执行（2026-12-21 07:30–07:34）**：
  - 提交 `2655241 chore(release): v2.4.0 version bump, release notes/checklist, README and AGENTS updates` 并推送 `origin/master`（`4017c9b..2655241`）；FlClash 推完已关。
  - tag `v2.4.0` 指向 `2655241`，已推送 `origin`（`git ls-remote --tags origin v2.4.0` 确认）。
  - GitHub Release 已发布：`https://github.com/zhtdbobo/chat-in-one/releases/tag/v2.4.0`（draft 创建 → `gh release upload` 三件 → `--draft=false` 发布；`gh release view` 确认 `isDraft:false`、三件资产齐全：exe 116,013,342 B、blockmap 121,305 B、latest.yml 351 B）。
  - 工作区干净，仅保留用户原有未跟踪文件 `release-notes-v1.2.5.md`。
- **发布后待人工验证**：在已装 v2.3.0 的机器验证自动更新（GitHub feed / gh-proxy 镜像，不从 Gitee）与首启；确认 Gitee 已镜像代码与 tag（不期待 Release/附件）；保留 v2.3.0 安装包与 userData 备份作回滚。
