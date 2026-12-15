# chat-in-one v2.1.0 发布检查清单（工作区化侧边栏 + 全面 Agent 化）

- 日期：2026-12-16 · 状态：发布准备（版本号/文档已改；测试与打包见执行记录）
- 目标版本：v2.1.0（`package.json` 由 2.0.0 升为 2.1.0；`package-lock.json` 顶层及根包同步 2.1.0）
- 前序：v2.0.0（`9c6d095 chore(release): prepare v2.0.0` 已提交）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.1.0.md`、`docs/agent-v2.1-acceptance-report.md`、`docs/test-change-log-v2.md` §9–§11
- 承接：v1.3.0 草稿已历史化；v2.0.0 发布文档保留为上一版记录

## 当前进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ✅ 本轮已改，发布前复核 | package.json / package-lock 2.1.0；README v2.1.0 小节；AGENTS 数字与描述；v2.1.0 发布说明/检查清单 |
| 2. 全量验证 | ✅ 已完成 | 见第 2 节与第 8 节：五条命令全绿 |
| 3. 打包 `npm run dist` | ✅ 已完成（见第 3 节与第 8 节） | 三件产物 + 校验值 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 见第 4 节 |
| 5. 发布后验证 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（本轮已改，发布前复核）

- [x] `package.json` → `"version": "2.1.0"`（严格大于线上 2.0.0）。
- [x] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` → 2.1.0。
- [x] `README.md` 顶部 → `当前版本：v2.1.0（Windows x64）`，链接 `docs/release-notes-agent-v2.1.0.md`；新增 `### v2.1.0 更新` 小节（工作区化侧边栏、默认工作区、对话必属工作区、直答入口退场、continuation_workspace_changed、安全修复）；v2.0.0 小节加历史提示；全篇过时的直答/第一屏/数字已改（见下）。
- [x] `README.md` 测试数字：`npm test` 325 项 / 29 套件；`test:agent-only` 24 项；`test:agent` 描述去掉「按次直答、工作区首屏」，改「工作区侧边栏/默认工作区」；`npm run test:agent-only` 描述改 v2.1。
- [x] `AGENTS.md`：Commands 数字改为 325 tests / 29 suites、60 checks / 63 assertions、main 48 + crash/verify 3、7+1、agent-only 24；`stream.js` 描述改为只共享 `stopStream`/`buildModelRequestConfig`/`cleanupMcpClients`（`handleDirectAnswerRequest` 已删）；`ipc.js` 路由改为 `send-message-stream` 全走 `handleAgentRequest`（无 direct 分流）+ 新增 workspace IPC；Data Flow 删除 Direct answer 段；Key Patterns 增加「Workspace sidebar & default workspace」「Continuation workspace guard」，删除 Direct answer / Workspace first run 段落。
- [x] `docs/release-notes-agent-v2.1.0.md` 新建（结构同 v2.0.0：更新内容 / 移除的功能 / 兼容与旧数据 / 升级注意 / 回滚注意 / 已知限制 / 验证命令与结果 / 安装说明）。
- [x] `docs/release-checklist-agent-v2.1.0.md` 新建（本文件）。
- [ ] 复核：`git diff -- package.json package-lock.json README.md AGENTS.md` 无遗漏；`git status --short` 确认不误提交无关文件（如 `release-notes-v1.2.5.md` 用户既有文件、v2.2 设计文档等）；**不改 `src/` 业务逻辑**。
- 风险：README/AGENTS 仍有 v2.0 的 `direct`/`直答` 文字需逐处核对（已改当前状态描述，v2.0.0 历史小节加「历史记录，v2.1 已移除」提示）。

## 2. 全量验证（已完成）

> 清除 `ELECTRON_RUN_AS_NODE` 后执行（Electron 系脚本会异常；也可由脚本自清）：
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
> ```

| 命令 | 目标结果（v2.1 定稿） | 本次结果 |
| --- | --- | --- |
| `npm test -- --runInBand` | 29 suites / 325 tests | ✅ 29 passed / 325 passed（exit 0） |
| `npm run test:electron` | 60 项（上报口径） | ✅ exit 0 |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | ✅ main 48 + crash 1 + verify 3，`notImplemented:[]`、`failures:[]` |
| `npm run test:stress` | 7 + 1 | ✅ 7 + 1 exit 0 |
| `npm run test:agent-only` | 24 项 | ✅ 24 checks passed，`failures:[]` |

- [ ] 五条命令全部 exit 0；记录退出码与实际输出。
- [ ] `git status --short` 复核提交范围（只含本轮版本/文档/脚本；不含 `dist/`、临时文件、token）。
- 风险：`test:agent`/`test:agent-only` 依赖真实 Electron 隐藏窗口，需可交互 Windows 会话；`test:stress` 约 25–30s，别跳过。
- 风险：`test:agent-only` 现依赖 `package.json` 的 `test:agent-only` 脚本（上一轮已加）；v2.1 新增 `agent-workspaces.test.js`（6 项）与 `agent-v2.1-acceptance.test.js`（6 项）、`ui-v2.1-review-fixes.test.js`（6 项）。

## 3. 打包（已完成）

- [x] 打包前确认旧 `dist/` 状态（应无常驻占用；若 `dist` 被宿主进程锁定按上次办法用 `--config.directories.output=dist-release` 再复制三件）。
- [ ] 在项目根目录执行 `npm run dist`（`predist` 会 `npm run build:assets && npm run clean`，**清空整个 `dist/`**，旧包先备份）。
- [ ] 确认 `dist/` 三件（命名带 2.1.0）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.1.0.exe` | 安装包 | 114,192,012 字节（约 108.9 MB），2026-12-16 02:25:59 |
| `dist/chat-in-one-Setup-2.1.0.exe.blockmap` | 差量更新 | 119,636 字节（约 116.8 KB），2026-12-16 02:26:04 |
| `dist/latest.yml` | 自动更新清单 | 351 字节，2026-12-16 02:26:04 |

- [x] `latest.yml` 核对：`version: 2.1.0`、`path: chat-in-one-Setup-2.1.0.exe`、`size: 114192012`、`sha512: 4/cfz8x0gzxdNvTkFPMT+F1i9NPgt5iZ8DSrlDG3Wgox3aRBttqIISqh4j8kF0Ljk8/ZLl0ONTBbxGRPV5xSdg==`，本地重算 SHA512 一致（MATCH）。
- [x] SHA256：exe `E94E41584B8409C3A403A32ACCDF6D9D7A519FFE986717AD4F8D115EDBCEF4A0`；blockmap `DB9BC29B4198A1275344181FA06AFA07CEADED5C03AE1A2A7D5EC4BD2BBDA6A5`；latest.yml `C8A5C3C02FE8ACE26D5BBD68CA8B66E6BBC42DE0D68D7F9550812C9C91E48677`。
- [x] `win-unpacked/resources/app-update.yml`：provider github / owner zhtdbobo / repo chat-in-one / updaterCacheDirName chat-in-one-updater；`win-unpacked/resources/app.asar` 84,048,871 字节；`chat-in-one.exe` 225,629,184 字节。

- [ ] 打开 `latest.yml` 核对：`version: 2.1.0`、`path: chat-in-one-Setup-2.1.0.exe`、size 与 sha512 与安装包一致（本地重算 SHA512）。
- [ ] 记录安装包 SHA256、blockmap SHA256、latest.yml SHA256 留档。
- [ ] 确认 `dist/win-unpacked/resources/app-update.yml` 为 provider: github / owner: zhtdbobo / repo: chat-in-one。
- [ ] **只上传三件**；不要上传 `win-unpacked/`、`builder-*.yml` 等中间产物。
- 风险：**`latest.yml` 漏传** → 客户端检查不到更新；`blockmap` 漏传 → 差量更新失效；三件必须同一次构建。
- 风险：`npm run publish` 没有 pre 钩子；`npm run dist` 会清空 dist；若 `app.asar` 被宿主进程占用（EBUSY），用 `npx electron-builder --win --config.directories.output=dist-release` 构建后把三件复制到 `dist/` 并复核 hash（v2.0.0 曾遇到）。`dist-release/` 不要提交（临时写 `.git/info/exclude`）。

## 4. 提交、tag 与发布 Release（待 Chief 执行）

- [ ] 提交本轮改动：
  ```powershell
  git add -A
  git status --short
  git commit -m "release: v2.1.0"
  ```
- [ ] 打 tag 并推送：
  ```powershell
  git tag v2.1.0
  git push origin master --tags
  ```
- [ ] 发布 Release（推荐 draft → 上传三件 → Publish release，避免 release 事件附件竞态）：
  ```powershell
  gh release create v2.1.0 --draft --title "v2.1.0" --notes-file docs/release-notes-agent-v2.1.0.md
  gh release upload v2.1.0 "dist/chat-in-one-Setup-2.1.0.exe" "dist/chat-in-one-Setup-2.1.0.exe.blockmap" "dist/latest.yml"
  # 在 GitHub 网页点「Publish release」
  ```
- [ ] 方式 B（一条命令）：`gh release create v2.1.0 "dist/chat-in-one-Setup-2.1.0.exe" "dist/chat-in-one-Setup-2.1.0.exe.blockmap" "dist/latest.yml" --title "v2.1.0" --notes-file docs/release-notes-agent-v2.1.0.md`（注意附件竞态）。
- [ ] 方式 C：`$env:GH_TOKEN = "<token>"` → `npm run publish`（只认 `GH_TOKEN`/`GITHUB_TOKEN` 环境变量，不读 gh 登录态；创建 Draft Release，要再去 GitHub 点「Publish release」）。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.1.0`、三件资产齐全、`latest.yml` 可下载；等 `.github/workflows/sync-to-gitee.yml` 的 release job 跑完，核对 Gitee tag 与三件资产。
- 风险：**Draft Release** 不触发 workflow、`releases/latest/download` 取不到产物；必须点「Publish release」。
- 风险：**release 事件 assets 竞态**：`gh release create` 先建 release 再上传附件，`github.event.release.assets` 可能为空 → Gitee 镜像漏文件；推荐 draft → 上传 → Publish。
- 风险：workflow 依赖 secrets `GITEE_SSH_KEY`/`GITEE_USER`/`GITEE_TOKEN`（无法从仓库确认）；缺失只影响 Gitee 镜像。
- 风险：Release notes 写明移除功能（直答入口）与升级/回滚注意。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v2.0.0 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.1.0 并下载、重启安装；装完确认版本为 2.1.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像 generic feed（读 `latest.yml`），失败回退 GitHub 官方源（`src/js/main/updater.js`）；仅打包版生效（`app.isPackaged`）。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 检查失败。
- [ ] 首启人工检查：
  - [ ] 侧边栏出现「默认工作区」置顶分组（`ws-default`、默认徽标、无移除入口），`文档\chat-in-one\workspace` 目录已创建（或回退 `userData\workspace`）。
  - [ ] 无全局「新对话」按钮；组头有折叠/`+`/`⋯`；组内 `+` 新建并绑定该组工作区，空白对话复用；`Ctrl+N` 在当前工作区新建。
  - [ ] 「+ 添加工作区」选目录 → 立即在该工作区新建并打开对话；取消无变化；重命名/移除确认框文案与行为正确（移除不删磁盘、对话归「未选择工作区」）。
  - [ ] 旧对话在「未选择工作区」分组，点「使用默认工作区」可继续；旧对比在「旧对比记录（只读）」置底可看可导出不能发送。
  - [ ] 无直答入口/Alt+Enter 直答；所有发送走 Agent；旧直答消息普通文本显示。
  - [ ] 三档权限、MCP 验收（设置页只读）、AGENTS.md 注入、恢复续跑正常；全自动工作区绑定、切换对话/工作区/重载后回标准。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级人工走查。
- [ ] 同时确认 Gitee 镜像 Release 也有三件资产。
- 风险：`latest.yml` 的 version 与安装包名不是 2.1.0 → 检查不到更新。

## 6. 回滚预案

- [ ] 发布前保留 v2.0.0 安装包与 `latest.yml` 备份（及校验值）。
- [ ] 若 v2.1.0 阻断：GitHub 处理 v2.1.0 Release（取消发布/删除/标 pre-release），必要时恢复旧版 latest.yml；已升级用户不会自动降级，提供 v2.0.0 安装包手动安装（先备份 userData）。
- [ ] 数据兼容：v2.1 只新增 `agentWorkspaces` 的 `ws-default` 记录与 chat.workspaceId 绑定；不删旧字段；v2.0 能读 `workspaceId`；被清 `workspaceSkipped` 的旧对话回 v2.0 会回到未选工作区提示；直答只随 v2.0 包回来；`chat.mode` 等旧字段保持。
- [ ] 无 `CHAT_IN_ONE_AGENT_ONLY` 运行开关；回滚仅旧版安装包或回退代码重新打包。

## 7. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| `npm run dist` 的 `predist` 清空整个 `dist/` | 旧包丢失 | 打包前把旧 dist 拷到别处 |
| `npm run publish` 无 pre 钩子 | build:assets 未跑 | 先 `npm run build:assets` 或 `npm run dist` 路线 |
| `GH_TOKEN` 只用环境变量 | 未设失败；误提交泄密 | 只 `$env:GH_TOKEN=...`，不写文件 |
| `npm run publish` 默认 Draft | 客户端查不到更新 | 去 GitHub 点「Publish release」 |
| 漏传 `latest.yml` | 客户端检查不到更新 | 实列三件 + 发布后下载确认 |
| 安装包未签名 | SmartScreen | 预期，发布说明写明 |
| 无 CI 跑测试 | 漏回归 | 第 2 节五条手动全跑 |
| `app.asar` 被宿主占用 EBUSY | dist 构建失败 | 用 `--config.directories.output=dist-release` 再复制（见第 3 节） |
| 打包版原生确认/安装升级未人工走查 | 观感/流程问题 | 第 5 节人工验证 |
| 跨小版本升级（2.0.0→2.1.0） | 直答消失、工作区分组行为变化 | 发布说明写明移除/升级注意；首启人工验证 |

## 附：.github/workflows 与打包配置只读核对（2026-12-16，未改）

- `.github/workflows/` 仍只有 `sync-to-gitee.yml`：无测试/构建 CI；`nicennnnnnnlee/action-gitee-release@master` 未固定 SHA；`release: types:[published]` 才触发 release job；Draft 不触发；release 事件 assets 竞态；`workflow_dispatch` 只跑 mirror 分支不能补跑；无 permissions/失败告警；secrets 无法确认。结论与 v2.0.0 相同，沿用建议。
- `package.json` 的 `build` 配置可不改：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github/zhtdbobo/chat-in-one`、`asar true`、`files ["**/*","!dist"]`。
- `scripts`：`test:agent-only` 与 `pretest:agent-only` 仍在（v2.0.0 加）；`test:stress` = long-text + agent-stress；`predist` = build:assets + clean。
- `build.files` 未排除 `docs/`、`test/`、`scripts/` → 会打进 app.asar（含 docs 的很多报告/设计稿，体积偏大）；不阻塞，后续可收窄。
- 无签名配置；无 `CHAT_IN_ONE_AGENT_ONLY` 回滚开关；MCP 设置页只读、无 per-chat picker（沿用）。

## 8. 发布准备执行记录（2026-12-16 02:18–02:26）

- **版本号与文档**：`package.json` 2.0.0 → 2.1.0；`package-lock.json` 顶层及根包 2.0.0 → 2.1.0；README 顶部 v2.1.0 + `### v2.1.0 更新` 小节 + 全篇直答/第一屏/数字更新；AGENTS 数字与架构描述更新（stream.js 已无 handleDirectAnswerRequest）；`docs/release-notes-agent-v2.1.0.md`、`docs/release-checklist-agent-v2.1.0.md` 新建定稿。
- **验证（清除 `ELECTRON_RUN_AS_NODE` 后依次执行，全部 exit 0）**：`npm test -- --runInBand --ci` → 29 suites / 325 tests（10.2s）；`npm run test:electron` → 60 项上报口径通过；`npm run test:agent` → main 48 + crash 1 + verify 3；`npm run test:stress` → 7 + 1；`npm run test:agent-only` → 24 checks。
- **打包**：`npm run dist` 在 clean 后因旧的 `dist\win-unpacked\resources\app.asar` 被宿主进程锁定报 EBUSY（延续上轮遗留锁）。按备用方案以 electron-builder 输出到独立目录构建成功（先 `dist-release-v21` 因旧 dist-release 残留在 files glob 中导致 app.asar 167MB，弃用；改用临时 config `%TEMP%\chat-in-one-v21-builder-config.json`：输出 `%TEMP%\chat-in-one-v21-dist2`，files 排除 `dist-release`/`dist-release-v21`；exit 0，app.asar 84,048,871 字节），把三件产物复制进 `dist/` 并复核 hash → 为本节第 3 节数字。`dist/win-unpacked`、`dist-release/`、`dist-release-v21/` 为被宿主锁定的旧残留（不属于发布产物，别上传/别提交；`dist-release/`、`dist-release-v21/` 已写入 `.git/info/exclude`）。
- **未执行（留给 Chief）**：未 `git commit`、未 tag、未 push、未创建 GitHub Release、未上传。未改 `src/` 业务逻辑；打包未发现必须改代码的问题。
- **发布还差**：① Chief 提交并推送本轮改动；② 打/推 tag `v2.1.0`；③ 创建 GitHub Release（建议 draft → 上传三件 → Publish）并确认 Gitee 镜像；④ 发布后在已装 v2.0.0 机器验证自动更新与首启人工检查（第 5 节）；⑤ 保留 v2.0.0 安装包与 userData 备份作回滚。
