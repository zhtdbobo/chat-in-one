# chat-in-one v1.3.0 发布检查清单（Agent 模式）

> **历史草稿提示（2026-12-16）**：v1.3.0 未实际发布；纯 Agent 化 v2.0.0 直接承接本清单，最新发布检查清单见 [`docs/release-checklist-agent-v2.0.0.md`](release-checklist-agent-v2.0.0.md)。本文件仅作历史记录保留，不再作为发布依据。

- 日期：2026-12-14 · 状态：草稿（本轮只写清单，未执行 dist/publish，未 git commit）
- 目标版本：v1.3.0（建议版本号；`package.json` 当前 `version` 仍是 `1.2.5`，未改）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/agent-decisions-v1.md`、`docs/release-notes-agent-v1.3.0.md`

## 流程总览

| 步骤 | 动作 | 出口条件 |
| --- | --- | --- |
| 1 | 改版本号 + README 更新说明 | `package.json` / `README.md` 均显示 1.3.0 |
| 2 | 跑四条测试并提交 | `npm test`、`npm run test:electron`、`npm run test:agent`、`npm run test:stress` 全 exit 0，提交完成 |
| 3 | `npm run dist` 打包 | `dist/` 里有 exe、blockmap、latest.yml 三个文件 |
| 4 | 打 tag 并发布 Release | Release 为已发布状态，三个资产齐全 |
| 5 | 验证更新 | 已装旧版能「关于 → 检查更新」到 v1.3.0 |

## 1. 改版本号（README 第 1 步）

- [ ] `package.json` → `"version": "1.2.5"` 改为 `"1.3.0"`（**必须严格大于线上 1.2.5**；客户端比对这个值和 `latest.yml` 的 version，不大就检查不到更新）。
- [ ] `README.md` 顶部 `当前版本：v1.2.5（Windows x64）` 改为 `当前版本：v1.3.0（Windows x64）`。
- [ ] `README.md` 的 `### v1.2.5 更新` 之前新增 `### v1.3.0 更新` 小节（内容取 `docs/release-notes-agent-v1.3.0.md`）。
- [ ] 改完用 `git diff -- package.json README.md` 复核只动了这些地方，并搜残留 `1\.2\.5`：README 的历史段落保留，顶部/版本号已更新。
- [ ] 可选清理：`package-lock.json` 顶层 `version` 仍是 `1.2.4`（历史遗留，与 1.2.5 已不一致），可用 `npm install --package-lock-only` 同步；不要手工改一堆嵌套版本。
- 风险：只改 README 没改 `package.json.version` → `latest.yml` 仍是旧版本，客户端不会更新；两者都改且必须 1.3.0。

## 2. 跑测试并提交（README 第 2 步）

- [ ] `npm test`（Jest 全量，含新增 agent 单测；应全绿）
- [ ] `npm run test:electron`（渲染器 smoke）
- [ ] `npm run test:agent`（真实 Electron/Preload/IPC agent-loop）
- [ ] `npm run test:stress`（长文本压力）
- [ ] （M4 验收另见 `npm run pack`，可加做一次确认目录可生成）
- [ ] 记录四条命令的退出码与实际输出；任何一条失败不得进入打包。
- [ ] `git status --short` 复核改动清单（当前工作区有整批未提交的 Agent 改动和 docs 新增，`git add -A` 会一并带上；确认无临时文件、无 `dist/`、无 token）。
- [ ] `git add -A` → `git commit -m "release: v1.3.0"`。
- 风险：`test:agent` 依赖真实 Electron；若环境有 `ELECTRON_RUN_AS_NODE=1`，该脚本会自行清掉并重启（见 M2 报告）。不要只跑 `npm test` 就宣布通过。
- 风险：不要为赶发布跳过 `test:stress`（长文本/大输入输出是既有基线）。

## 3. 打包（README 第 3 步）

- [ ] **先备份旧 dist**：`npm run dist` 的 `predist` 会 `npm run build:assets && npm run clean`，而 `clean` 是 `if exist dist rd /s /q dist` —— **整个 `dist/` 会被清空**。要留旧包（回滚/对照）请先拷到 `dist` 之外。
- [ ] 在项目根目录执行 `npm run dist`（Windows NSIS x64）。
- [ ] 确认 `dist/` 里三个必备文件（缺一不可，且命名带 1.3.0）：
  - [ ] `dist/chat-in-one-Setup-1.3.0.exe`（安装包）
  - [ ] `dist/chat-in-one-Setup-1.3.0.exe.blockmap`（差量更新）
  - [ ] `dist/latest.yml`（自动更新清单）
- [ ] 打开 `latest.yml` 核对：`version: 1.3.0`、`path: chat-in-one-Setup-1.3.0.exe`，有 sha512 等字段；缺失或不含 1.3.0 不能发布。
- [ ] `Get-FileHash dist/chat-in-one-Setup-1.3.0.exe -Algorithm SHA256` 留档，确认与 `latest.yml` 的 sha512 对应。
- [ ] `dist/win-unpacked/resources/app-update.yml` 应为 provider: github / owner: zhtdbobo / repo: chat-in-one。
- [ ] 注意 `dist/` 还会有 `win-unpacked/`、`chat-in-one-1.3.0-x64.nsis.7z`、`builder-*.yml` 等中间产物：**不要上传**，只传上面三个。
- 风险：**`latest.yml` 漏传** → 客户端检查不到更新（README 明说）。`blockmap` 漏传 → 差量更新失效。三件来自同一次构建，不能混用旧包。
- 风险：**当前 `dist/` 快照（2026-10-12）只有 `chat-in-one-Setup-1.2.5.exe` 和 `chat-in-one-1.2.5-x64.nsis.7z`，没有 `latest.yml`、没有 `.blockmap`** —— 上次的 dist 不完整，不能当模板；本次 `npm run dist` 后必须实列文件名确认三件齐全。
- 风险：`npm run publish` **没有 pre 钩子**（不会跑 build:assets / clean）；若刚升级过 Highlight.js 依赖，先 `npm run build:assets`。推荐走 `npm run dist` + `gh release create` 的路线。

## 4. 发布 Release（README 第 4 步）

- [ ] `git tag v1.3.0` → `git push origin master --tags`
- [ ] 方式 A（README 首选）：`gh release create v1.3.0 "dist/chat-in-one-Setup-1.3.0.exe" "dist/chat-in-one-Setup-1.3.0.exe.blockmap" "dist/latest.yml" --title "v1.3.0" --notes "见 README 的 v1.3.0 更新"`（也可 `--notes-file docs/release-notes-agent-v1.3.0.md`）。建出来是**已发布**状态，会触发 `.github/workflows/sync-to-gitee.yml` 的 release job 镜像到 Gitee。
- [ ] 方式 B：`$env:GH_TOKEN = "<token>"` → `npm run publish`（`electron-builder --win --publish always`）→ 只认 `GH_TOKEN` / `GITHUB_TOKEN` 环境变量，**不读 `gh` 的登录态**；它创建的是 **Draft Release**，必须再去 GitHub 点一次「Publish release」。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 C：GitHub 网页手动建 Release，拖入三个文件，最后点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag v1.3.0、三个资产都在、`latest.yml` 可下载；等 `sync-to-gitee` workflow 跑完，核对 Gitee 的 tag 和三个资产。
- 风险：**Draft Release** 不触发 workflow，且 `releases/latest/download` 取不到产物 → 客户端检查更新失败；必须手动「Publish release」。
- 风险：**Release 必须是 published**（`release: [published]` 事件）；草稿、pre-release 都要确认状态。
- 风险：**`gh release create` 是「先建 release 再上传资产」**，GitHub 的 release 事件在资产上传完成前可能已触发，`github.event.release.assets` 可能为空 → Gitee 镜像漏资产。更稳的做法：`gh release create --draft` → 上传三个文件 → 网页点 Publish。发布后立刻看该 workflow run 的日志/结果（该 release job 只在 release 事件上跑，`workflow_dispatch` 走的是 mirror 分支，不能补跑）。
- 风险：workflow 依赖仓库 secrets `GITEE_SSH_KEY` / `GITEE_USER` / `GITEE_TOKEN`（无法从仓库确认是否存在）；缺失只会让 Gitee 镜像失败，不影响 GitHub 发布。
- 风险：不要漏 tag：`git push origin master --tags` 后 `gh release create` 才能对到 v1.3.0。

## 5. 验证更新（README 第 5 步）

- [ ] 在一台已装 **v1.2.5 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v1.3.0 并下载、重启安装；装完确认版本为 1.3.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像的 generic feed（读取 `latest.yml`），失败后回退 GitHub 官方源（见 `src/js/main/updater.js`）。
- [ ] 检查更新只在打包版生效（`app.isPackaged`），开发模式不检查（别用 `npm start` 验证）。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 客户端检查失败；先确认已 Publish。
- [ ] 同时确认 Gitee 镜像的 Release 也有三件资产（sync-to-gitee 成功）。
- 风险：`latest.yml` 的 version 与安装包名不是 1.3.0（版本号没改）→ 检查不到更新，回到第 1 步。

## 6. 其他必须知晓的风险点

| 风险 | 后果 | 规避 |
| --- | --- | --- |
| `npm run dist` 的 `predist` 会 `npm run clean` 清空整个 `dist/` | 旧包丢失，无法回滚/对照 | 打包前把旧 dist 拷到别处；重新生成 hash 留档 |
| `npm run publish` 没有 pre 钩子 | build:assets 未跑，缺文件/旧资源 | 先 `npm run build:assets`，或改用 `npm run dist` + gh release create |
| `GH_TOKEN` 只用环境变量、不读 gh 登录态 | 未设就 publish 失败；误提交会泄密 | `$env:GH_TOKEN=...` 仅当前 shell，勿写文件 |
| `npm run publish` 默认是 Draft | 客户端查不到更新、不触发镜像 | 去 GitHub 点「Publish release」 |
| 漏传 `latest.yml` | 客户端检查不到更新 | 对照 `dist/` 实列三件；发布后下载确认 |
| 安装包未做代码签名 | SmartScreen「未知发布者」 | 已知预期，发布说明写明；要消除需配证书 |
| 没有任何 CI 跑测试 | 测试可能漏跑/漏回归 | 第 2 步四条手动跑全，存输出 |
| workspace 未提交的 Agent 改动多 | 漏提交导致发错版本 | `git status` 复核，`git add -A` 后 `git diff --cached --stat` |

## 附：当前 .github/workflows 与打包配置只读核对（2026-12-14，未改）

### 可继续使用

- `package.json` 的 `build` 配置仍适用于本版：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github owner zhtdbobo repo chat-in-one`、`asar true`、`files ["**/*","!dist"]`；与远端 `https://github.com/zhtdbobo/chat-in-one.git` 一致。`artifactName` 会自动生成 1.3.0 的 exe 名。
- `predist`（build:assets → clean）与 `predist` 的 `clean` 脚本存在、语义正常（仅 Windows）。
- 旧 `dist/win-unpacked/resources/app-update.yml`：provider github、owner zhtdbobo、repo chat-in-one、updaterCacheDirName chat-in-one-updater，与 `build.publish` 一致。
- `.github/workflows/sync-to-gitee.yml` 的 release job 会下载 `github.event.release.assets` 的全部资产并传到 Gitee（`nicennnnnnnlee/action-gitee-release@master`），三个文件都能镜像。
- 已装版本：electron 43.2.0、electron-builder 26.15.3、electron-updater 6.8.9、Node 24.13.0。

### 发现（只读，建议后续处理，本轮未改）

1. **没有 CI 工作流**：`.github/workflows/` 下只有 `sync-to-gitee.yml` 一个文件；没有任何 workflow 跑 `npm test` / 构建 / 发布。测试与打包全靠本地手工按本清单执行（不要把「有 GitHub Actions」当成有 CI）。
2. **第三方 Action 未固定 SHA**：`nicennnnnnnlee/action-gitee-release@master` 用可变分支（`actions/checkout@v4` 也未固定）；`docs/reviews/security-baseline-review.md` A-4 早就要求 Action 固定 SHA → 供应链风险仍在，建议 pin commit。
3. **`release: types: [published]` 才触发 release job**：Draft 不触发；`workflow_dispatch` 只跑 mirror 分支（`if: github.event_name != 'release'`），**无法手工重跑 release job**。发布后要立刻看它是否成功。
4. **release 事件 assets 竞态**：`gh release create` 先建 release（已 published）再上传附件，事件 payload 的 `github.event.release.assets` 可能没有附件 → Gitee 镜像漏文件。建议 `gh release create --draft` → 上传 → 点 Publish（事件带全资产）。
5. **workflow 每次 push（branches ["**"]）都跑 mirror job** 并 `git push gitee --all --force`：普通提交也会触发；需要 GITEE_SSH_KEY 等 secrets；噪声，不阻塞。
6. workflow 无 `permissions` 声明、无资产/版本校验，也没有失败告警；需要人工盯 run 结果。secrets（GITEE_SSH_KEY/GITEE_USER/GITEE_TOKEN）是否存在无法从仓库确认。
7. **当前 `dist/` 快照没有 `latest.yml` 和 `.blockmap`**：只剩 1.2.5 的 exe 与 nsis.7z（2026-10-12）。这是最实际的缺口：不能把旧 dist 当完整产物；`npm run dist` 后必须确认三件（见第 3 节）。
8. **版本号一致性**：`package-lock.json` 顶层 `version` 仍 1.2.4，和 `package.json` 1.2.5 不一致（历史遗留）；发版同步版本号时可 `npm install --package-lock-only` 清掉。
9. **文档滞后**：`AGENTS.md`「Commands」还没有 `npm run test:agent`，并写 131 tests / 12 suites（M3 快照已是 21 suites / 230 tests）；`README.md`「发布新版本」只列 `npm test` / `npm run test:electron`，缺 `npm run test:agent` / `npm run test:stress`。本清单按四条测试列全，M4 的文档更新要补。
10. `build.files ["**/*","!dist"]` 未排除 `docs/`、`test/`、`scripts/` → 这些会打进 app.asar（本轮新增的大量 docs/tests 也在内，体积会变大）；不阻塞发布，可考虑收窄（要改配置，另议）。
11. 无 `win.certificateFile` 等签名配置 → 安装包未签名，SmartScreen 预期（README 已注）；要消除需证书。
