# chat-in-one v2.0.0 发布检查清单（纯 Agent 化）

- 日期：2026-12-16 · 状态：发布准备草稿（本轮只写清单，未执行 dist/publish，未 git commit；测试数字待 B4 定稿后回填）
- 目标版本：v2.0.0（建议版本号；`package.json` 当前 `version` 仍是 `1.2.5`，未改）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.0.0.md`、`docs/agent-only-direction-arch.md` §3.5/§5.1/§5.2、`docs/test-change-log-v2.md`
- 承接：v1.3.0 未发布；本清单取代 `docs/release-checklist-agent-v1.3.0.md`（旧文件仅作历史保留）

## 流程总览

| 步骤 | 动作 | 出口条件 |
| --- | --- | --- |
| 0 | 等 B4 独立验收定稿 | 测试数字与缺陷结论确定，回填本文与 README/AGENTS.md 的「待 B4 定稿后回填」 |
| 1 | 改版本号 + README 更新说明 | `package.json` / `README.md` 均显示 2.0.0 |
| 2 | 跑测试并提交 | `npm test`、`npm run test:electron`、`npm run test:agent`、`npm run test:stress` 全 exit 0，提交完成 |
| 3 | `npm run dist` 打包 | `dist/` 里有 exe、blockmap、latest.yml 三件，且 version 为 2.0.0 |
| 4 | 打 tag 并发布 Release | Release 为已发布状态，三件资产齐全，Gitee 镜像成功 |
| 5 | 验证更新与首启 | 已装 v1.2.5 能检查更新到 v2.0.0；首启工作区第一屏、旧数据兼容、直答、三档权限、MCP 审批验证通过 |

## 0. 等 B4 独立验收定稿（前置）

- [ ] 等待测试工程师 B4 报告：确认当前自报数字是否需要修正（`npm test` 288 / 24 suites、`test:electron` 60、`test:agent` main 48 + crash/verify 3、`test:stress` 7 + 1）。
- [ ] 把 B4 定稿数字回填到：`README.md`「回归测试与资源构建」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.0.0.md` 验证表、本清单第 2 节。
- [ ] 确认 B4 未发现阻断缺陷；若有，先由客户端开发修复并复跑四条命令。
- 风险：B4 仍在进行时直接打包/发布，可能带上未定稿测试数字或未关闭缺陷。

## 1. 改版本号（README 第 1 步）

- [ ] `package.json` → `"version": "1.2.5"` 改为 `"2.0.0"`（**必须严格大于线上 1.2.5**；客户端比对这个值和 `latest.yml` 的 version，不大就检查不到更新）。
- [ ] `README.md` 顶部 `当前版本：v1.2.5（Windows x64）；下一版本 v2.0.0 发布准备中...` 改为 `当前版本：v2.0.0（Windows x64）`。
- [ ] `README.md` 的 `### v2.0.0 更新（待发布）` 去掉「（待发布）」。
- [ ] 可选清理：`package-lock.json` 顶层 `version` 仍是 `1.2.4`（历史遗留），可用 `npm install --package-lock-only` 同步；不要手工改嵌套版本。
- [ ] 复核 `git diff -- package.json README.md`，确认只改版本与说明；搜残留 `1\.2\.5`（历史段落保留，顶部/版本号已更新）。
- 风险：只改 README 没改 `package.json.version` → `latest.yml` 仍是旧版本，客户端不会更新；两者都改且必须 2.0.0。
- 风险：主版本从 1.2.5 直接跳到 2.0.0；不要发布成 1.3.0（v1.3.0 草稿已标注历史文档，避免混淆）。

## 2. 跑测试并提交（README 第 2 步）

- [ ] `npm test -- --runInBand`（Jest 全量；当前自报 288 tests / 24 suites，待 B4 定稿后回填）
- [ ] `npm run test:electron`（渲染器 smoke；当前自报 60 项，待 B4 定稿后回填）
- [ ] `npm run test:agent`（真实 Electron/preload/IPC Agent 端到端；当前自报 main 48 + crash/verify 3，待 B4 定稿后回填）
- [ ] `npm run test:stress`（长文本压力 7 + Agent 50 步长任务 1；当前自报 7 + 1，待 B4 定稿后回填）
- [ ] 可选加跑 `npm run test:agent-stress`（单独确认 Agent 长任务压力）与 `npm run pack`（确认免安装目录可生成）。
- [ ] 记录四条命令的退出码与实际输出；任何一条失败不得进入打包。
- [ ] `git status --short` 复核改动清单（当前工作区含整批未提交的 v1/v2 改动、docs 与测试；确认无临时文件、无 `dist/`、无 token、无 `CHAT_IN_ONE_*` 临时夹具）。
- [ ] `git add -A` → `git commit -m "release: v2.0.0"`；`git show --stat HEAD` 复核提交内容。
- 风险：`test:agent` 依赖真实 Electron；若环境继承 `ELECTRON_RUN_AS_NODE=1`，脚本会自行清除并重启用 Electron 模式（见 M2 报告）。
- 风险：不要为赶发布跳过 `test:stress` / `test:agent`；v2 删改了对比与 MCP 两轮测试，`docs/test-change-log-v2.md` 是唯一「减少」的解释来源，发布前确认台账与最终数字一致。

## 3. 打包（README 第 3 步）

- [ ] **先备份旧 dist**：`npm run dist` 的 `predist` 会执行 `npm run build:assets && npm run clean`，`clean` 是 `if exist dist rd /s /q dist` —— **整个 `dist/` 会被清空**。要留旧包（回滚/对照）请先拷到 `dist` 之外。
- [ ] 在项目根目录执行 `npm run dist`（Windows NSIS x64）。
- [ ] 确认 `dist/` 里三个必备文件（缺一不可，命名带 2.0.0）：
  - [ ] `dist/chat-in-one-Setup-2.0.0.exe`（安装包）
  - [ ] `dist/chat-in-one-Setup-2.0.0.exe.blockmap`（差量更新）
  - [ ] `dist/latest.yml`（自动更新清单）
- [ ] 打开 `latest.yml` 核对：`version: 2.0.0`、`path: chat-in-one-Setup-2.0.0.exe`，有 sha512 等字段；缺失或版本不对不能发布。
- [ ] `Get-FileHash dist/chat-in-one-Setup-2.0.0.exe -Algorithm SHA256` 留档，确认与 `latest.yml` 的 sha512 对应。
- [ ] `dist/win-unpacked/resources/app-update.yml` 应为 provider: github / owner: zhtdbobo / repo: chat-in-one。
- [ ] 只上传三件；不要上传 `win-unpacked/`、`chat-in-one-2.0.0-x64.nsis.7z`、`builder-*.yml` 等中间产物。
- 风险：**`latest.yml` 漏传** → 客户端检查不到更新；`blockmap` 漏传 → 差量更新失效；三件必须来自同一次构建，不能混用旧包。
- 风险：**当前 `dist/` 快照只有 `win-unpacked/` 与 `builder-debug.yml`（2026-12-14），没有 exe / latest.yml / .blockmap** —— 不能当完整产物或模板；`npm run dist` 后必须实列文件名确认三件齐全。
- 风险：`npm run publish` **没有 pre 钩子**（不会跑 build:assets / clean）；若刚升级过 Highlight.js 依赖，先 `npm run build:assets`。推荐 `npm run dist` + `gh release create` 路线。
- 风险：`build.files ["**/*","!dist"]` 未排除 `docs/`、`test/`、`scripts/`，这些会打进 app.asar（体积增大）；不阻塞发布，但打包后如发现体积异常可对照 `win-unpacked/resources/app.asar` 大小。

## 4. 发布 Release（README 第 4 步）

- [ ] `git tag v2.0.0` → `git push origin master --tags`
- [ ] 方式 A（推荐稳妥版）：`gh release create v2.0.0 --draft --title "v2.0.0" --notes-file docs/release-notes-agent-v2.0.0.md` → 上传 `dist/chat-in-one-Setup-2.0.0.exe`、`dist/chat-in-one-Setup-2.0.0.exe.blockmap`、`dist/latest.yml` → 在 GitHub 网页点「Publish release」。这样 release 事件携带完整资产，触发 `.github/workflows/sync-to-gitee.yml` 的 release job 镜像到 Gitee。
- [ ] 方式 B（README 首选一条命令）：`gh release create v2.0.0 "dist/chat-in-one-Setup-2.0.0.exe" "dist/chat-in-one-Setup-2.0.0.exe.blockmap" "dist/latest.yml" --title "v2.0.0" --notes-file docs/release-notes-agent-v2.0.0.md`（或 `--notes "见 README 的 v2.0.0 更新"`）。注意：先建 release（已 published）再上传附件，存在 release 事件附件竞态，见下方风险。
- [ ] 方式 C：`$env:GH_TOKEN = "<token>"` → `npm run publish`（`electron-builder --win --publish always`）→ 只认 `GH_TOKEN` / `GITHUB_TOKEN` 环境变量，**不读 `gh` 的登录态**；创建的是 **Draft Release**，必须再去 GitHub 点一次「Publish release」。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三个文件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.0.0`、三件资产都在、`latest.yml` 可下载；等 `sync-to-gitee` workflow 跑完，核对 Gitee 的 tag 与三件资产。
- 风险：**Draft Release** 不触发 workflow，且 `releases/latest/download` 取不到产物 → 客户端检查更新失败；必须点「Publish release」。
- 风险：**`gh release create` 先建 release 再上传资产**，GitHub release 事件可能在附件上传完成前已触发，`github.event.release.assets` 可能为空 → Gitee 镜像漏资产；推荐方式 A（draft → 上传 → publish）。该 release job 只在 release 事件上跑，`workflow_dispatch` 走的是 mirror 分支，**不能补跑**。
- 风险：workflow 依赖仓库 secrets `GITEE_SSH_KEY` / `GITEE_USER` / `GITEE_TOKEN`（无法从仓库确认是否存在）；缺失只影响 Gitee 镜像，不影响 GitHub 发布。
- 风险：不要漏 tag；`git push origin master --tags` 后再建 Release。
- 风险：Release notes 写明移除功能（对比模式新入口、模式开关、旧两轮 MCP 零确认、联网搜索开关）与回滚注意，避免老用户误以为功能故障。

## 5. 验证更新与首启（README 第 5 步）

- [ ] 在已装 **v1.2.5 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.0.0 并下载、重启安装；装完确认版本为 2.0.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像的 generic feed（读取 `latest.yml`），失败后回退 GitHub 官方源（见 `src/js/main/updater.js`）。
- [ ] 检查更新只在打包版生效（`app.isPackaged`），开发模式不检查（别用 `npm start` 验证）。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 客户端检查失败；先确认已 Publish。
- [ ] 首启检查：
  - [ ] 新对话显示「先选择工作区」首屏；不选不能发送；「不选工作区 · 仅对话（不用工具）」可发送且无工具调用。
  - [ ] 发送下拉「直答（不用工具）」与 `Alt+Enter` 只发一次无工具单轮请求，消息带「直答」徽标，无步骤卡、无审批、无 run 文件。
  - [ ] 三档权限：只读下写/命令/MCP 直接拒绝不弹审批；标准下写/命令/MCP 弹审批；全自动需选工作区 + 二次确认 + 顶部警示条，重启/重载回标准，MCP 仍弹审批。
  - [ ] 旧 v1.2.5 普通聊天可打开、可继续发送（先提示选工作区）；旧 Agent 会话可续跑；旧对比会话只读展示、输入区隐藏、不能发送、可导出。
  - [ ] 旧导出 JSON 可导入；新导出带 `schemaVersion: 2`，旧字段未丢失。
  - [ ] MCP：设置中已配置服务器且对话设置 `chat.mcpServerIds` 后，工具以 `mcp__...` 出现并弹审批；未设置时不注入；旧全局勾选不生效。
  - [ ] 模型不支持工具时降级为普通回答并显示 `degraded` 提示；工作区根 `AGENTS.md` 注入正常。
- [ ] 同时确认 Gitee 镜像 Release 也有三件资产。
- 风险：`latest.yml` 的 version 与安装包名不是 2.0.0 → 检查不到更新，回到第 1 步。
- 风险：从 1.2.5 升级跨大版本，`latest.yml` 的 `version` 必须为 `2.0.0` 且 `path`/`sha512` 对应新 exe；升级后用户数据（userData）应保留，建议升级前备份 userData。

## 6. 回滚预案

- [ ] 发布前保留 v1.2.5 安装包与 `latest.yml` 备份（以及校验值）。
- [ ] 若 v2.0.0 出现阻断问题需要回滚：
  - 立即在 GitHub 处理 v2.0.0 Release（取消发布/删除或标注 pre-release），避免 `releases/latest/download` 继续指向 v2.0.0；必要时把旧版本 `latest.yml` 与三件产物重新挂到 latest 通道。
  - 已升级用户不会自动降级，需提供 v1.2.5 安装包手动安装；安装前备份 userData。
  - 说明数据兼容：v2 新对话不写 `chat.mode`，回滚到 v1.3.0 后这些对话会按普通聊天打开（可读可续聊但不是 Agent）；回滚到 v1.2.5 同样可读；旧字段未删除；`direct`/`legacyComparison`/`permissionMode`/`schemaVersion` 会被旧版忽略。全自动不落盘，回滚后自然回到标准。
  - 本快照没有 `CHAT_IN_ONE_AGENT_ONLY` 运行时开关，无法通过环境变量切回双模式；回滚只能安装旧版或回退代码重新打包。
- 风险：只改 GitHub Release 但未验证 `releases/latest/download/latest.yml` 已回到旧版，客户端仍可能检查到 v2.0.0。

## 7. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| `npm run dist` 的 `predist` 会 `npm run clean` 清空整个 `dist/` | 旧包丢失，无法回滚/对照 | 打包前把旧 dist 拷到别处；重新生成 hash 留档 |
| `npm run publish` 没有 pre 钩子 | build:assets 未跑，缺文件/旧资源 | 先 `npm run build:assets`，或改用 `npm run dist` + gh release create |
| `GH_TOKEN` 只用环境变量、不读 gh 登录态 | 未设就 publish 失败；误提交会泄密 | `$env:GH_TOKEN=...` 仅当前 shell，勿写文件 |
| `npm run publish` 默认是 Draft | 客户端查不到更新、不触发镜像 | 去 GitHub 点「Publish release」 |
| 漏传 `latest.yml` | 客户端检查不到更新 | 对照 `dist/` 实列三件；发布后下载确认 |
| 安装包未做代码签名 | SmartScreen「未知发布者」 | 已知预期，发布说明写明；要消除需配证书 |
| 没有任何 CI 跑测试 | 测试可能漏跑/漏回归 | 第 2 步四条手动跑全，存输出 |
| B4 数字未定稿 | 文档数字与最终验收不一致 | 第 0 步先等 B4 定稿再回填 |
| 按对话 MCP 选择 UI 缺失 | 用户无法在界面勾选 MCP 服务器 | 在发布说明/README 如实写明 `chat.mcpServerIds` 限制；后续 UI 补入口 |
| workspace 未提交的 v1/v2 改动多 | 漏提交导致发错版本 | `git status` 复核，`git add -A` 后 `git diff --cached --stat` |
| 跨大版本升级 | 旧对比会话只读、旧 MCP 全局勾选失效、无模式开关 | 发布说明写明移除/兼容行为；首启手工验证清单 |

## 附：当前 .github/workflows 与打包配置只读核对（2026-12-16，未改）

### 可继续使用

- `package.json` 的 `build` 配置仍适用：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github owner zhtdbobo repo chat-in-one`、`asar true`、`files ["**/*","!dist"]`；与远端 `https://github.com/zhtdbobo/chat-in-one.git` 一致。
- `predist`（build:assets → clean）、`clean`、`pack`、`publish` 脚本存在，语义正常（仅 Windows）。
- `scripts` 已含 `test:agent`、`test:agent-stress`、`test:stress`（`long-text-stress.cjs && agent-stress.cjs`）。
- `.github/workflows/sync-to-gitee.yml` 的 release job 会下载 `github.event.release.assets` 全部资产并传到 Gitee，三件都能镜像。
- 已装版本：electron 43.2.0、electron-builder 26.15.3、electron-updater 6.8.9、Node 24.13.0。

### 发现（只读，建议后续处理，本轮未改）

1. **没有 CI 工作流**：`.github/workflows/` 下仍只有 `sync-to-gitee.yml`；没有任何 workflow 跑 `npm test` / 构建 / 发布。测试与打包全靠本地手工按本清单执行。
2. **第三方 Action 未固定 SHA**：`nicennnnnnnlee/action-gitee-release@master` 用可变分支（`actions/checkout@v4` 也未固定）；`docs/reviews/security-baseline-review.md` A-4 要求 Action 固定 SHA，供应链风险仍在。
3. **`release: types: [published]` 才触发 release job**：Draft 不触发；`workflow_dispatch` 只跑 mirror 分支，**无法手工重跑 release job**；发布后要立刻看 run 结果。
4. **release 事件 assets 竞态**：`gh release create` 先建 release（已 published）再上传附件，`github.event.release.assets` 可能为空 → Gitee 镜像漏文件。建议 `gh release create --draft` → 上传 → 点 Publish。
5. **workflow 每次 push（branches ["**"]）都跑 mirror job** 并 `git push gitee --all --force`：普通提交也触发，需要 GITEE_SSH_KEY 等 secrets；噪声，不阻塞。
6. workflow 无 `permissions` 声明、无资产/版本校验、无失败告警；secrets 是否存在无法从仓库确认。
7. **当前 `dist/` 快照不完整**：只有 `win-unpacked/` 与 `builder-debug.yml`（2026-12-14），没有 exe、`latest.yml`、`.blockmap`；必须重新 `npm run dist` 并实列三件确认。
8. **版本号一致性**：`package.json` 仍 1.2.5、`package-lock.json` 顶层仍 1.2.4（历史遗留）；发版时同步 `package.json` 到 2.0.0，可选同步 lockfile。
9. **文档状态**：README/AGENTS.md 已按 v2 更新，测试数字标注「待 B4 定稿后回填」；`docs/release-notes-agent-v1.3.0.md` 与 `docs/release-checklist-agent-v1.3.0.md` 顶部已加「历史草稿，被 v2.0.0 取代」提示，未删除。
10. **打包内容未排除 docs/test/scripts**：`build.files ["**/*","!dist"]` 会把新增的 docs（含多份评审/测试报告）与 tests 打进 app.asar，体积会明显变大；不阻塞发布，可考虑另开任务收窄。
11. **无签名配置**：无 `win.certificateFile` 等，SmartScreen 预期（README 已注）。
12. **回滚开关缺失**：架构建议的 `CHAT_IN_ONE_AGENT_ONLY` 启动级环境变量未实现；回滚只能靠旧安装包/回退代码，发布前务必保留 v1.2.5 产物与备份 userData。
13. **MCP 按对话选择 UI 未接线**：渲染层只有 `chat.mcpServerIds` 字段读取，没有勾选入口；发布说明已列为已知限制。
