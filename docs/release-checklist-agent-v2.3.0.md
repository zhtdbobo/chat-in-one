# chat-in-one v2.3.0 发布检查清单

- 日期：2026-12-20 · 状态：发布准备（版本号/文档已改；测试与打包见执行记录）
- 目标版本：v2.3.0（`package.json` 2.2.0 → 2.3.0；`package-lock.json` 顶层及根包同步 2.3.0）
- 前序：v2.2.0（`77672e8 chore(release): prepare v2.2.0` 已提交并发布）
- 当前 HEAD：`405b91a`（v2.3 安全/UI 修复 + 验收）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.3.0.md`、`docs/agent-v2.3-prd.md`、`docs/agent-v2.3-arch.md`、`docs/agent-v2.3-{m1,m2,m4,m5}-notes.md`、`docs/agent-v2.3-acceptance-report.md`、`docs/reviews/security-review-v2.3.md`、`docs/reviews/ui-v2.3-review.md`

## 当前进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ⏳ 本轮已改，发布前复核 | package.json / package-lock 2.3.0；README v2.3.0 小节；AGENTS 数字与 v2.3 模块表；发布说明/检查清单 |
| 2. 全量验证 | ✅ 已完成 | 六条命令全部 exit 0，见第 2 节与第 9 节 |
| 3. 打包 `npm run dist` | ✅ 已完成（EBUSY 后外部临时 config 绕过） | 三件产物 + 校验值，见第 3 节与第 9 节 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 见第 4 节 |
| 5. 发布后验证 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（本轮已改，发布前复核）

- [x] `package.json` → `"version": "2.3.0"`（严格大于线上 2.2.0）。
- [x] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` → 2.3.0。
- [x] `README.md` 顶部 → `当前版本：v2.3.0（Windows x64）`，链接 `docs/release-notes-agent-v2.3.0.md`；新增 `### v2.3.0 更新` 小节（M1 模型接入层、M2 MCP v2.2、M4 沙箱执行器、M5 ACP+DSH、安全/UI 修复、Gitee 说明）；测试数字 759 项 / 54 套件。
- [x] `AGENTS.md`：Commands 数字 → 759 tests / 54 suites；新增 v2.3 模块（`llm/*`、`mcp/*` v2 模块、`agent/sandbox*`、`external/acp*`）+ Key Patterns 段。
- [x] `docs/release-notes-agent-v2.3.0.md` 新建（结构同 v2.2.0：更新内容 / 移除的功能 / 兼容与旧数据 / 升级注意 / 回滚注意 / 已知限制 / 安全提示 / 验证命令与结果 / 安装说明）。
- [x] `docs/release-checklist-agent-v2.3.0.md` 新建（本文件）。
- [ ] 复核：`git diff -- package.json package-lock.json README.md AGENTS.md`；`git status --short` 确认不误提交无关文件（`release-notes-v1.2.5.md` 为用户既有未跟踪文件，**不要动**）；不改 `src/` 业务逻辑。
- 风险：README/AGENTS 里 v2.2 的「沙箱最小加固（`sandboxMode:'none'`）」描述已被 M4 取代，必须同步为真实 sandbox 值表述。

## 2. 全量验证（已完成）

> 清除 `ELECTRON_RUN_AS_NODE` 后执行：
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> $env:ELECTRON_RUN_AS_NODE = $null
> ```

| 命令 | 预期（v2.3 定稿） | 本次结果 |
| --- | --- | --- |
| `npm test -- --ci --runInBand` | 54 suites / 759 tests | ✅ 54 passed / 759 passed（exit 0） |
| `npm run test:electron` | 60 项（上报口径） | ✅ exit 0 |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | ✅ exit 0，`passed:true`、`notImplemented:false`、`failed:false` |
| `npm run test:stress` | 7 + 1 | ✅ 7 + 1 exit 0 |
| `npm run test:agent-only` | 27 项 | ✅ 27 checks passed，`failures:[]` |
| `npm run test:external` | 13 项 | ✅ 13 checks passed，`failures:[]` |

- [ ] 六条命令全部 exit 0；记录各实际计数并与发布说明/README/AGENTS 一致。
- [ ] `git status --short` 复核提交范围（不含 `dist/`、临时文件、token）。
- 风险：`test:agent`/`test:agent-only`/`test:external` 依赖真实 Electron 隐藏窗口；`test:stress` 约 25–30s，别跳过。
- 说明：v2.3 新增 `agent-v2.3-acceptance.test.js`（35 项）、`agent-sandbox.test.js`（21 项）、`llm-*.test.js`、`mcp-*.test.js`（v2.2 核心）等。

## 3. 打包（已完成）

- [ ] 打包前确认旧 `dist/` 状态；如被宿主进程锁住 `dist\win-unpacked\resources\app.asar` 导致 EBUSY，用第 8 节外部临时 config。
- [ ] 在项目根目录执行 `npm run dist`（`predist` 会 `npm run build:assets && npm run clean`，清空整个 `dist/`，旧包先备份）。
- [ ] 确认 `dist/` 三件（命名带 2.3.0）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.3.0.exe` | 安装包 | 115,829,855 字节（约 110.47 MB），2026-12-20 08:11:15 |
| `dist/chat-in-one-Setup-2.3.0.exe.blockmap` | 差量更新 | 121,028 字节（约 118.2 KB），2026-12-20 08:11:20 |
| `dist/latest.yml` | 自动更新清单 | 351 字节，2026-12-20 08:11:20 |

- [x] `latest.yml` 核对：`version: 2.3.0`、`path: chat-in-one-Setup-2.3.0.exe`、`size: 115829855`、`sha512: 8C4d7MLvMzDn5mYgMTuR9gslBOaEd7m7p1MsqaMrBGkQzpsG0qr64SgfZPN5rt+BggX1nI1Om34YrZAk6ci0kg==`，本地重算 SHA512 一致（MATCH）。
- [x] SHA256：exe `2C93264525864DB4B7DF6DC0D4921BFA0055E9B8BC537776BEB1432334E83805`；blockmap `D90AA88BBF2F42CA537A1CCF8EAC76978183CF12324808477A3F6114F3DB45C9`；latest.yml `A76B94D7418A24D6049F3F2D5968CBF6817BDEE7AD80A9CA7603AEBDEEAD130D`。
- [x] `win-unpacked/resources/app-update.yml`：provider github / owner zhtdbobo / repo chat-in-one / updaterCacheDirName chat-in-one-updater；`win-unpacked/resources/app.asar` 87,843,761 字节。

- [ ] `latest.yml` 核对：`version: 2.3.0`、`path: chat-in-one-Setup-2.3.0.exe`、size 与 sha512 与安装包一致（本地重算 SHA512）。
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
  git commit -m "release: v2.3.0"
  ```
- [ ] 打 tag 并推送：
  ```powershell
  git tag v2.3.0
  git push origin master --tags
  ```
- [ ] 发布 Release（推荐 draft → 上传三件 → Publish release，避免 release 事件附件竞态）：
  ```powershell
  gh release create v2.3.0 --draft --title "v2.3.0" --notes-file docs/release-notes-agent-v2.3.0.md
  gh release upload v2.3.0 "dist/chat-in-one-Setup-2.3.0.exe" "dist/chat-in-one-Setup-2.3.0.exe.blockmap" "dist/latest.yml"
  # 在 GitHub 网页点「Publish release」
  ```
- [ ] 方式 B（一条命令）：`gh release create v2.3.0 "dist/chat-in-one-Setup-2.3.0.exe" "dist/chat-in-one-Setup-2.3.0.exe.blockmap" "dist/latest.yml" --title "v2.3.0" --notes-file docs/release-notes-agent-v2.3.0.md`（注意附件竞态）。
- [ ] 方式 C：`$env:GH_TOKEN = "<token>"` → `npm run publish`（只认 `GH_TOKEN`/`GITHUB_TOKEN` 环境变量，不读 gh 登录态；创建 Draft Release，要再去 GitHub 点「Publish release」）。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.3.0`、三件资产齐全、`latest.yml` 可下载。
- [ ] **Gitee 只镜像代码与 tag**：`.github/workflows/sync-to-gitee.yml` mirror job 镜像代码与 tag（3 次重试）；release job 只推 tag，不建 Gitee Release、不传安装包。**客户端更新只走 gh-proxy.com 镜像的 GitHub feed 与 GitHub 官方源，不从 Gitee 下载**。验证口径：Gitee 有 tag、代码已同步即可。
- 风险：Draft Release 不触发 workflow、`releases/latest/download` 取不到产物；必须点「Publish release」。
- 风险：workflow 依赖 secrets `GITEE_SSH_KEY`/`GITEE_USER`（无法从仓库确认）；缺失只影响 Gitee 镜像。
- 风险：Release notes 写明沙箱 `enforcement:'partial'`（只限工作区写入、读取网络不受限）、standard 仍只读、M3 未开工等诚实限制。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v2.2.0 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.3.0 并下载、重启安装；装完确认版本为 2.3.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像 generic feed（读 `latest.yml`），失败回退 GitHub 官方源（`src/js/main/updater.js`）；仅打包版生效（`app.isPackaged`）；不依赖 Gitee。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 检查失败。
- [ ] 首启人工检查：
  - [ ] `run_command` 走沙箱：审批卡显示 sandbox 字段/影响；工作区外写入被拒（sandbox_denied）；无 helper → SANDBOX_UNAVAILABLE 不 spawn；`danger-full-access` 需显式确认。
  - [ ] 设置 → 模型元数据编辑入口、模型请求重试次数（0–5）；MCP 表单 v2（transport、URL、凭据引用 `${credential:NAME}`）。
  - [ ] 外部引擎列表含 Codex 与 DSH (ACP)；DSH 只读、standard/full-auto 置灰「待验证」；外部审批卡显示引擎徽标。
  - [ ] 旧对话/旧导出兼容；工作区化侧边栏、默认工作区、三档权限（内置）、todo 只读清单、审批打磨正常。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级人工走查。
- [ ] 确认 Gitee 有 tag `v2.3.0` 且代码已同步（不期待 Release/附件）。
- 风险：`latest.yml` 的 version 与安装包名不是 2.3.0 → 检查不到更新。

## 6. 回滚预案

- [ ] 发布前保留 v2.2.0 安装包与 `latest.yml` 备份（及校验值）。
- [ ] 若 v2.3.0 阻断：GitHub 处理 v2.3.0 Release（取消发布/删除/标 pre-release），必要时恢复旧版 latest.yml；已升级用户不会自动降级，提供 v2.2.0 安装包手动安装（先备份 userData）。
- [ ] 数据兼容：v2.3 新增 `llmRetryMax`、`mcpCredentials`、MCP schema v2 字段、`sandboxMode` 真实值、`sandboxBackend`/`sandboxUnenforced`、`dsh-acp` 后端、`retry` 记录/`diagnostics` 等，不删旧字段。回滚到 v2.2.0 时：`mcpCredentials`/`transport:'streamable-http'`/`dsh-acp` 等旧版不识别（MCP 远程/凭据配置与 DSH 对话可能不可用，先备份 userData）；`sandboxMode` 回 v2.2 语义；`llmRetryMax` 被忽略。
- [ ] 无 `CHAT_IN_ONE_AGENT_ONLY` 运行开关；回滚仅旧版安装包或回退代码重新打包。

## 7. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| 沙箱 `enforcement:'partial'`（只限工作区写入、读取网络不受限）被误读为完整沙箱 | 用户误以为全隔离 | 发布说明/README/UI 明说 partial、unenforced network/read |
| standard 档仍只读（Codex/DSH） | 用户误以为 standard 可用 | 发布说明写明、UI 置灰「待验证」 |
| M3 推理/compat/发现未开工；AC-7/8/12/22 未验证 | 用户误以为全量 AC 通过 | 发布说明诚实写明 24 通过/2 部分/4 未验证 |
| 安全建议 G1–G7 未修、UI L-01~L-03 未改 | 低优先遗留 | 发布说明已知限制列明 |
| `npm run dist` 的 `predist` 清空整个 `dist/` | 旧包丢失 | 打包前备份旧 dist |
| `npm run publish` 无 pre 钩子 | build:assets 未跑 | 先 `npm run build:assets` 或 `npm run dist` |
| `GH_TOKEN` 只用环境变量 | 未设失败；误提交泄密 | 只 `$env:GH_TOKEN=...` |
| `npm run publish` 默认 Draft | 客户端查不到更新 | 去 GitHub 点「Publish release」 |
| 漏传 `latest.yml` | 客户端检查不到更新 | 实列三件 + 发布后下载确认 |
| 安装包未签名 | SmartScreen | 预期，发布说明写明 |
| 无 CI 跑测试 | 漏回归 | 第 2 节六条手动全跑 |
| `app.asar` 被宿主占用 EBUSY | dist 构建失败 | 第 8 节外部临时 config 绕过 |
| Gitee 只镜像代码与 tag | 用户以为 Gitee 有安装包 | 验证口径改为 Gitee 有 tag 即可；GitHub Release 是唯一安装包来源；客户端不从 Gitee 更新 |

## 8. 打包踩坑备忘（EBUSY 绕过）

- 症状：`npm run dist` 在 clean 后打包阶段报 `EBUSY: resource busy or locked, unlink '...\dist\win-unpacked\resources\app.asar'`；宿主进程锁旧 `app.asar`，`clean` 删不掉、electron-builder 也覆盖不了（v2.0.0/v2.1.0/v2.1.1 三次撞过；v2.2.0 未触发）。
- 解法：用外部临时 config 输出到 `%TEMP%`，再把三件产物复制回 `dist/`：
  ```powershell
  $cfg = Join-Path $env:TEMP 'chat-in-one-v230-builder-config.json'
  $out = Join-Path $env:TEMP 'chat-in-one-v23-dist'
  node -e "const fs=require('fs'),p=require('./package.json');const b=JSON.parse(JSON.stringify(p.build));b.directories=b.directories||{};b.directories.output=process.argv[1];b.files=['**/*','!dist','!dist-release','!dist-release-v21','!dist-release-v220','!dist-release-v23'];fs.writeFileSync(process.argv[2],JSON.stringify(b,null,2))" "$out" "$cfg"
  npx electron-builder --win --config $cfg
  Copy-Item "$out\chat-in-one-Setup-2.3.0.exe","$out\chat-in-one-Setup-2.3.0.exe.blockmap","$out\latest.yml" dist -Force
  ```
- 关键点：临时 config 的 `files` 必须排除项目内所有 `dist-release*` 残留目录，否则会把旧构建打进 asar；`dist-release*/` 不要提交。
- 校验：复制后必须本地重算 exe 的 SHA512 与 `latest.yml` 的 `sha512` 比对，并记录 SHA256。

## 附：.github/workflows 与打包配置只读核对（2026-12-20，未改）

- `.github/workflows/` 只有 `sync-to-gitee.yml`：无测试/构建 CI；`mirror` job 对 push 镜像代码与 tag（3 次重试，每次 30s）；release job 只推 tag（3 次重试，失败 warning 不判红），不建 Gitee Release、不传附件；Draft Release 不触发 release job。
- `package.json` 的 `build` 配置未改：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github/zhtdbobo/chat-in-one`、`asar true`、`files ["**/*","!dist"]`。
- `scripts`：`test:external` 已存在（`electron test/electron/agent-external.cjs`），无 `pretest:external`；`test:stress` = long-text + agent-stress；`predist` = build:assets + clean。
- 无签名配置；无 `CHAT_IN_ONE_AGENT_ONLY` 回滚开关。

## 9. 发布准备执行记录（2026-12-20 08:05–08:12）

- **版本号与文档**：`package.json` 2.2.0 → 2.3.0；`package-lock.json` 顶层及根包 2.2.0 → 2.3.0；README 顶部 v2.3.0 + `### v2.3.0 更新` 小节 + MCP v2.2/沙箱/外部引擎/测试数字 759/54；AGENTS Commands 数字、模块表（llm/*、mcp/*、agent/sandbox*、external/acp*）、Key Patterns（Model access layer、MCP v2.2、Sandbox executor、External engines v2.3）更新；`docs/release-notes-agent-v2.3.0.md`、`docs/release-checklist-agent-v2.3.0.md` 新建定稿。
- **验证（清 `$env:ELECTRON_RUN_AS_NODE=$null` 后依次执行，全部 exit 0）**：`npm test -- --ci --runInBand` → 54 suites / 759 tests（33.0s）；`npm run test:electron` → 60 项上报口径；`npm run test:agent` → main 48 + crash 1 + verify 3；`npm run test:stress` → 7 + 1；`npm run test:agent-only` → 27 checks；`npm run test:external` → 13 checks。
- **打包**：`npm run dist` 因旧 `dist\win-unpacked\resources\app.asar` 被宿主锁定报 EBUSY；改用外部临时 config `%TEMP%\chat-in-one-v23-builder-config.json`（输出 `%TEMP%\chat-in-one-v23-dist`，files 排除 `dist`/`dist-release*`）构建成功（exit 0，app.asar 87,843,761 字节），把三件产物复制进 `dist/` 并复核 hash → 为第 3 节数字。`dist/win-unpacked` 为旧残留（不属于发布产物，别上传/别提交）。
- **未执行（留给 Chief）**：未 `git commit`、未 tag、未 push、未创建 GitHub Release、未上传。未改 `src/` 业务逻辑；未动 `release-notes-v1.2.5.md`；未改 Gitee 相关文件。
- **发布还差**：① Chief 提交并推送本轮改动；② 打/推 tag `v2.3.0`；③ 创建 GitHub Release（建议 draft → 上传三件 → Publish）；④ 确认 Gitee 有 tag 且代码已同步（不期待 Release/附件）；⑤ 发布后在已装 v2.2.0 机器验证自动更新（GitHub feed / gh-proxy 镜像，不从 Gitee）与首启人工检查（第 5 节）；⑥ 保留 v2.2.0 安装包与 userData 备份作回滚。
