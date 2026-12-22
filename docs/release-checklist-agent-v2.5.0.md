# chat-in-one v2.5.0 发布检查清单

- 日期：2026-12-22 · 状态：发布准备（版本号/文档已改；测试与打包见执行记录）
- 目标版本：v2.5.0（`package.json` 2.4.0 → 2.5.0；`package-lock.json` 顶层及根包同步 2.5.0）
- 前序：v2.4.0（已发布，tag `v2.4.0`）
- 当前 HEAD：`aa616b1`（v2.5 修复 V25-4 统一跨 run spill 错误码 + 复验记录）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.5.0.md`、`docs/agent-v2.5-prd.md`、`docs/agent-v2.5-arch.md`、`docs/agent-v2.5-{a,b,c}-notes.md`、`docs/agent-v2.5-fix-notes.md`、`docs/agent-v2.5-acceptance-report.md`、`docs/reviews/security-review-v2.5.md`、`docs/reviews/ui-v2.5-review.md`、`docs/agent-v2.4.x-cleanup-notes.md`

## 当前进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ⏳ 本轮已改，发布前复核 | package.json / package-lock 2.5.0；README v2.5.0 小节；AGENTS 数字与 v2.5 模块表；发布说明/检查清单 |
| 2. 全量验证 | ✅ 已完成 | 七条命令全部 exit 0，见第 2 节与第 9 节 |
| 3. 打包 `npm run dist` | ✅ 已完成（本次直接成功） | 三件产物 + 校验值，见第 3 节与第 9 节 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 见第 4 节 |
| 5. 发布后验证 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（本轮已改，发布前复核）

- [x] `package.json` → `"version": "2.5.0"`（严格大于线上 2.4.0）。
- [x] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` → 2.5.0。
- [x] `README.md` 顶部 → `当前版本：v2.5.0（Windows x64）`，链接 `docs/release-notes-agent-v2.5.0.md`；新增 `### v2.5.0 更新` 小节（A Skills 渐进披露、B 工具输出管理、C 上下文压力、D v2.4 遗留清理、安全/UI 修复、Gitee 说明）；测试数字 1091 项 / 78 套件；补技能/`read_spill`/上下文压力说明与设置页入口。
- [x] `AGENTS.md`：Commands 数字 → 1091 tests / 78 suites；模块表新增 `src/js/main/agent/skills.js`、`agent/tools/skills.js`、`agent/spill.js`、`agent/tools/spill.js`、`agent/outputPolicy.js`、`agent/contextBudget.js`、`src/js/skillsSettings.js`；Key Patterns 新增 Skills 渐进披露、工具输出管理（spill/剪枝/重复提醒）、上下文压力可视化、`maxSubagentsPerRun`。
- [x] `docs/release-notes-agent-v2.5.0.md` 新建（结构同 v2.4.0：概述 / 更新内容 / 移除的功能 / 兼容与旧数据 / 升级注意 / 回滚注意 / 已知限制 / 安全提示 / 验证命令与结果 / 安装说明）。
- [x] `docs/release-checklist-agent-v2.5.0.md` 新建（本文件）。
- [ ] 复核：`git diff -- package.json package-lock.json README.md AGENTS.md`；`git status --short` 确认不误提交无关文件（`release-notes-v1.2.5.md` 为用户既有未跟踪文件，**不要动**）；不改 `src/` 业务逻辑。
- 风险：README/AGENTS 里「已知未做」仍写「单根累计子 Agent 上限固定 4 未配置化」必须更新（v2.5 已可配）；过时的「镜像三件产物到 Gitee」「从 Gitee 更新」描述必须清零（Gitee 只镜像代码与 tag）。

## 2. 全量验证（已完成）

> 清除 `ELECTRON_RUN_AS_NODE` 后执行：
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> $env:ELECTRON_RUN_AS_NODE = $null
> ```

| 命令 | 预期（v2.5 定稿） | 本次结果 |
| --- | --- | --- |
| `npx jest --ci --runInBand` | 78 suites / 1091 tests | ✅ 78 passed / 1091 passed（exit 0） |
| `npm run test:subagent` | main 9 + crash 1 + verify 1 | ✅ main 9 + crash 1 + verify 1（exit 0） |
| `npm run test:electron` | 73 项 | ✅ 73 passed（exit 0） |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | ✅ exit 0，`passed:true`、`notImplemented:false`、`failed:false` |
| `npm run test:stress` | 7 + 1 | ✅ 7 + 1 exit 0 |
| `npm run test:agent-only` | 27 项 | ✅ 27 checks passed，`failures:[]` |
| `npm run test:external` | 13 项 | ✅ 13 checks passed，`failures:[]` |

- [ ] 七条命令全部 exit 0；记录各实际计数并与发布说明/README/AGENTS 一致。
- [ ] `git status --short` 复核提交范围（不含 `dist/`、临时文件、token）。
- 风险：`test:agent`/`test:agent-only`/`test:external`/`test:subagent` 依赖真实 Electron 隐藏窗口；`test:stress` 约 25–30s，别跳过。
- 说明：v2.5 新增 `agent-skills*`、`agent-spill`、`agent-output-*`、`agent-context-budget`、`agent-v2.5-acceptance`、`agent-v2.5-ipc-acceptance` 等测试。

## 3. 打包（已完成）

- [ ] 打包前确认旧 `dist/` 状态；如被宿主进程锁住 `dist\win-unpacked\resources\app.asar` 导致 EBUSY，用第 8 节外部临时 config。
- [ ] 在项目根目录执行 `npm run dist`（`predist` 会 `npm run build:assets && npm run clean`，清空整个 `dist/`，旧包先备份）。
- [ ] 确认 `dist/` 三件（命名带 2.5.0）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.5.0.exe` | 安装包 | 116,148,197 字节（约 110.77 MB），2026-12-22 09:27:22 |
| `dist/chat-in-one-Setup-2.5.0.exe.blockmap` | 差量更新 | 121,528 字节（约 118.7 KB），2026-12-22 09:27:25 |
| `dist/latest.yml` | 自动更新清单 | 351 字节，2026-12-22 09:27:25 |

- [x] `latest.yml` 核对：`version: 2.5.0`、`path: chat-in-one-Setup-2.5.0.exe`、`size: 116148197`、`sha512: F9yGDIbvuf4BLny551s55Uj5qPtZqOGc3atqWll3GG0lkrMIfx0xXX5EaJTHy46ajdA27cvAhLkuyKrG1T+eXA==`，本地重算 SHA512 一致（MATCH）。
- [x] SHA256：exe `3E960BD4D2A3B14DA276A9D9889F2C66D877E55F1EFBE8AC65D3F11334AE6363`；blockmap `2A3B1160B6AB3F1FB04607100F522BEA8F4B7A0057ED1EC4F3FE041DB08FEE15`；latest.yml `357B211690BE0B8364477BE81A1DA3D3B7FC844080E503181EDCDFFBE908D47E`。
- [x] `win-unpacked/resources/app-update.yml`：provider github / owner zhtdbobo / repo chat-in-one / updaterCacheDirName chat-in-one-updater；`win-unpacked/resources/app.asar` 89,677,875 字节。

- [ ] `latest.yml` 核对：`version: 2.5.0`、`path: chat-in-one-Setup-2.5.0.exe`、size 与 sha512 与安装包一致（本地重算 SHA512）。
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
  git commit -m "release: v2.5.0"
  ```
- [ ] 打 tag 并推送（FlClash 只在 push 时临时打开，推完立即关闭）：
  ```powershell
  git tag v2.5.0
  git push origin master --tags
  ```
- [ ] 发布 Release（推荐 draft → 上传三件 → Publish release，避免 release 事件附件竞态）：
  ```powershell
  gh release create v2.5.0 --draft --title "v2.5.0" --notes-file docs/release-notes-agent-v2.5.0.md
  gh release upload v2.5.0 "dist/chat-in-one-Setup-2.5.0.exe" "dist/chat-in-one-Setup-2.5.0.exe.blockmap" "dist/latest.yml"
  # 在 GitHub 网页点「Publish release」
  ```
- [ ] 方式 B（一条命令）：`gh release create v2.5.0 "dist/chat-in-one-Setup-2.5.0.exe" "dist/chat-in-one-Setup-2.5.0.exe.blockmap" "dist/latest.yml" --title "v2.5.0" --notes-file docs/release-notes-agent-v2.5.0.md`（注意附件竞态）。
- [ ] 方式 C：`$env:GH_TOKEN = "<token>"` → `npm run publish`（只认 `GH_TOKEN`/`GITHUB_TOKEN` 环境变量，不读 gh 登录态；创建 Draft Release，要再去 GitHub 点「Publish release」）。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.5.0`、三件资产齐全、`latest.yml` 可下载。
- [ ] **Gitee 只镜像代码与 tag**：`.github/workflows/sync-to-gitee.yml` mirror job 镜像代码与 tag（3 次重试）；release job 只推 tag，不建 Gitee Release、不传安装包。**客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**。验证口径：Gitee 有 tag、代码已同步即可。
- 风险：Draft Release 不触发 workflow、`releases/latest/download` 取不到产物；必须点「Publish release」。
- 风险：workflow 依赖 secrets `GITEE_SSH_KEY`/`GITEE_USER`（无法从仓库确认）；缺失只影响 Gitee 镜像。
- 风险：Release notes 写明技能默认开启（工作区技能与 AGENTS.md 同级提示注入面）、spill 明文、剪枝丢失模型视图旧输出细节、AC-21/AC-22 部分通过、U-10/U-11 未修等诚实限制。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v2.4.0 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.5.0 并下载、重启安装；装完确认版本为 2.5.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像 generic feed（读 `latest.yml`），失败回退 GitHub 官方源（`src/js/main/updater.js`）；仅打包版生效（`app.isPackaged`）；不依赖 Gitee。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 检查失败。
- [ ] 首启人工检查：
  - [ ] 设置 → 技能页签：来源徽标/描述/模型可调用/启用开关/刷新/旧搭子只读区；工作区 `.chat-in-one/skills` 技能自动进入目录；关闭总开关后无技能目录与 `skill` 工具。
  - [ ] `skill({name})` 加载正文带 `<skill_content>` 边界；`skill-loaded` 记录；无脚本执行。
  - [ ] 工具输出 >24,000 字符时卡片有 spill 徽标与「查看完整结果」；`read_spill` 可分段读取当前 run 的 spill；跨 run 返回 `invalid_spill_id`；旧结果剪枝徽标。
  - [ ] 重复调用同工具 3/5/8 次出现提醒（`todo_write` 等排除项不提醒）。
  - [ ] 上下文状态行「上下文 ~N% · 已裁剪 M 处旧结果」/未知窗口；运行详情「上下文」区块；85%/98% 警告；外部引擎显示 thread 差分口径。
  - [ ] 子智能体设置页 6 字段（含单次任务累计子 Agent 上限 1–8）；旧对话/旧导出兼容；v2.4 的子 Agent 卡片/审批归属/恢复对账正常。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级人工走查。
- [ ] 确认 Gitee 有 tag `v2.5.0` 且代码已同步（不期待 Release/附件）。
- 风险：`latest.yml` 的 version 与安装包名不是 2.5.0 → 检查不到更新。

## 6. 回滚预案

- [ ] 发布前保留 v2.4.0 安装包与 `latest.yml` 备份（及校验值）。
- [ ] 若 v2.5.0 阻断：GitHub 处理 v2.5.0 Release（取消发布/删除/标 pre-release），必要时恢复旧版 latest.yml；已升级用户不会自动降级，提供 v2.4.0 安装包手动安装（先备份 userData）。
- [ ] 数据兼容：v2.5 新增 `settings.agent.skills`、`settings.agent.subagents.maxSubagentsPerRun`、run 记录 `skill-loaded`/`spill`/`pruned`/`context-budget`、事件 `agent-context-budget`、`project_skills_loaded`/`skill_discovery_failed`/`repeat_tool_call` notice、spill 目录等，不删旧字段，`schemaVersion` 仍为 2。回滚到 v2.4.0 时旧版忽略新字段/记录/目录，技能页与上下文区块不显示，spill 目录为孤儿目录；未实测二进制回滚（AC-22），回滚前请备份 userData。
- [ ] 无 `CHAT_IN_ONE_AGENT_ONLY` 运行开关；回滚仅旧版安装包或回退代码重新打包。

## 7. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| 技能默认开启，工作区技能自动进入系统提示 | 克隆不可信仓库即影响模型可见内容 | 发布说明/README 明示与 AGENTS.md 同级提示注入面；设置页可关闭/禁用；`project_skills_loaded` 提示 |
| spill 文件明文 | 与 run JSONL 同信任边界 | 发布说明写明；随 run/对话清理 |
| 剪枝丢失模型视图旧输出细节 | 模型看不到完整旧输出 | 完整内容仍在 run JSONL；`read_spill` 读当前 run spill |
| AC-21/AC-22 部分通过；U-10/U-11 未修 | 用户误以为全量完成 | 发布说明已知限制列明 |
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

- 症状：`npm run dist` 在 clean 后打包阶段报 `EBUSY: resource busy or locked, unlink '...\dist\win-unpacked\resources\app.asar'`；宿主进程锁旧 `app.asar`，`clean` 删不掉、electron-builder 也覆盖不了（v2.0.0/v2.1.0/v2.1.1/v2.3.0/v2.4.0 撞过）。
- 解法：用外部临时 config 输出到 `%TEMP%`，再把三件产物复制回 `dist/`：
  ```powershell
  $cfg = Join-Path $env:TEMP 'chat-in-one-v250-builder-config.json'
  $out = Join-Path $env:TEMP 'chat-in-one-v25-dist'
  node -e "const fs=require('fs'),p=require('./package.json');const b=JSON.parse(JSON.stringify(p.build));b.directories=b.directories||{};b.directories.output=process.argv[1];b.files=['**/*','!dist','!dist-release','!dist-release-v21','!dist-release-v220','!dist-release-v23','!dist-release-v24','!dist-release-v25'];fs.writeFileSync(process.argv[2],JSON.stringify(b,null,2))" "$out" "$cfg"
  npx electron-builder --win --config $cfg
  Copy-Item "$out\chat-in-one-Setup-2.5.0.exe","$out\chat-in-one-Setup-2.5.0.exe.blockmap","$out\latest.yml" dist -Force
  ```
- 关键点：临时 config 的 `files` 必须排除项目内所有 `dist-release*` 残留目录，否则会把旧构建打进 asar；`dist-release*/` 不要提交。
- 校验：复制后必须本地重算 exe 的 SHA512 与 `latest.yml` 的 `sha512` 比对，并记录 SHA256。

## 附：.github/workflows 与打包配置只读核对（2026-12-22，未改）

- `.github/workflows/` 只有 `sync-to-gitee.yml`：无测试/构建 CI；`mirror` job 对 push 镜像代码与 tag（3 次重试，每次 30s）；release job 只推 tag（3 次重试，失败 warning 不判红），不建 Gitee Release、不传附件；Draft Release 不触发 release job。
- `package.json` 的 `build` 配置未改：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github/zhtdbobo/chat-in-one`、`asar true`、`files ["**/*","!dist"]`。
- `scripts`：`test:subagent` 与 `pretest:subagent` 已存在；`test:external` 无 `pretest:external`；`test:stress` = long-text + agent-stress；`predist` = build:assets + clean。
- `src/js/main/updater.js` 只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，无 Gitee 更新通道。
- 无签名配置；无 `CHAT_IN_ONE_AGENT_ONLY` 回滚开关。

## 9. 发布准备执行记录（2026-12-22 09:20–09:28）

- **版本号与文档**：`package.json` 2.4.0 → 2.5.0；`package-lock.json` 顶层及根包 2.4.0 → 2.5.0；README 顶部 v2.5.0 + `### v2.5.0 更新` 小节 + 测试数字 1091/78 + 技能/`read_spill`/上下文压力说明与设置页入口；AGENTS Commands 数字、模块表（`agent/skills.js`、`tools/skills.js`、`agent/spill.js`、`tools/spill.js`、`outputPolicy.js`、`contextBudget.js`、`skillsSettings.js`）、Key Patterns（Skills 渐进披露、工具输出管理、上下文压力、`maxSubagentsPerRun`）更新；`docs/release-notes-agent-v2.5.0.md`、`docs/release-checklist-agent-v2.5.0.md` 新建定稿。
- **验证（清 `$env:ELECTRON_RUN_AS_NODE=$null` 后依次执行，全部 exit 0）**：`npx jest --ci --runInBand` → 78 suites / 1091 tests（42.4s；注：验收测试 `test/unit/agent-v2.5-acceptance.test.js` 原有一条「尚无 v2.5.0 发布说明」的观察缺口断言，随发布说明创建改为 `true`，仅此 1 行测试改动，未动 `src/`）；`npm run test:subagent` → main 9 + crash 1 + verify 1；`npm run test:electron` → 73 passed；`npm run test:agent` → main 48 + crash 1 + verify 3；`npm run test:stress` → 7 + 1；`npm run test:agent-only` → 27 checks；`npm run test:external` → 13 checks。
- **打包**：`npm run dist` 本次直接成功（exit 0，未触发 EBUSY；electron-builder 26.15.3 / Electron 43.2.0 / NSIS x64）；产物见第 3 节；`latest.yml` 的 version/sha512/size 与安装包一致。
- **Gitee 口径核对**：`src/js/main/updater.js` 只有 gh-proxy.com 镜像的 GitHub generic feed 与 GitHub 官方 provider，无 Gitee 更新通道；README 与 v2.5 发布文档均为「Gitee 只镜像代码与 tag、不建 Release、不传安装包；客户端不从 Gitee 更新」；`.github/workflows/sync-to-gitee.yml` 未改（mirror 镜像代码与 tag，release 只推 tag）。
- **Chief 发布执行（2026-12-22 09:28–09:33）**：
  - 提交 `9a750db chore(release): v2.5.0 version bump, release notes/checklist, README and AGENTS updates` 并推送 `origin/master`（`aa616b1..9a750db`）；FlClash 推完已关。
  - tag `v2.5.0` 指向 `9a750db`，已推送 origin（`git ls-remote --tags origin v2.5.0` 确认）。
  - GitHub Release 已发布：`https://github.com/zhtdbobo/chat-in-one/releases/tag/v2.5.0`（draft 创建 → `gh release upload` 三件 → `--draft=false`；`gh release view` 确认 `isDraft:false`、三件资产齐全：exe 116,148,197 B、blockmap 121,528 B、latest.yml 351 B）。
  - 本地复核 SHA256：exe `3E960BD4…AE6363`、blockmap `2A3B1160…08FEE15`、latest.yml `357B2116…908D47E`；exe 的 SHA512 与 `latest.yml` 的 sha512 一致。
  - 工作区干净，仅保留用户原有未跟踪文件 `release-notes-v1.2.5.md`。
- **发布后待人工验证**：在已装 v2.4.0 的机器验证自动更新（GitHub feed / gh-proxy 镜像，不从 Gitee）与首启；确认 Gitee 已镜像代码与 tag（不期待 Release/附件）；保留 v2.4.0 安装包与 userData 备份作回滚。
