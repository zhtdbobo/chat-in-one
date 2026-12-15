# chat-in-one v2.0.0 发布检查清单（纯 Agent 化）

- 日期：2026-12-16 · 状态：发布准备完成（版本号/文档/测试/打包已执行；提交、打 tag、发布 Release 待 Chief 执行）
- 目标版本：v2.0.0（`package.json` 已更新为 `2.0.0`；`package-lock.json` 顶层及根包已同步为 `2.0.0`）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.0.0.md`、`docs/agent-v2-phase-b-acceptance-report.md`、`docs/test-change-log-v2.md`
- 承接：v1.3.0 未发布；本清单取代 `docs/release-checklist-agent-v1.3.0.md`（旧文件仅作历史保留）

## 当前进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 改版本号 + README/AGENTS 更新 | ✅ 已完成 | `package.json` 2.0.0、`package-lock.json` 2.0.0、README 顶部 `v2.0.0` 与 `### v2.0.0 更新`、AGENTS 无版本号描述需改 |
| 2. 全量验证 | ✅ 已完成（见第 2 节与第 8 节） | `npm test`、`test:electron`、`test:agent`、`test:stress`、`test:agent-only` 全绿 |
| 3. 打包 `npm run dist` | ✅ 已完成（见第 3 节与第 8 节） | 三件产物与校验值已核对 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 不 git commit/tag/push；见第 4 节命令 |
| 5. 发布后验证更新与首启 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（已完成，发布前复核）

- [x] `package.json` → `"version": "2.0.0"`（严格大于线上 1.2.5；客户端比对 `latest.yml` 的 version）。
- [x] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` 由 1.2.4 同步为 `2.0.0`。
- [x] `package.json` scripts 新增 `"test:agent-only": "electron test/electron/agent-only.cjs"` 与 `"pretest:agent-only": "npm run build:assets"`（B4 建议项，不改变既有脚本与测试）。
- [x] `README.md` 顶部改为 `当前版本：v2.0.0（Windows x64）`；`### v2.0.0 更新（待发布）` 改为 `### v2.0.0 更新`；发布新版本步骤补 `npm run test:agent-only`；MCP 设置页只读、导入清理、全自动工作区绑定、终态语义等已同步。
- [x] `AGENTS.md` 同步 `npm run test:agent-only`、MCP 只读管理、权限档工作区绑定/失效条件、导入导出清理、终态语义；无残留「无 package.json script」描述。
- [x] `docs/release-notes-agent-v2.0.0.md` 定稿：已删除「待 B4 回填」占位，按「更新内容 / 移除的功能 / 兼容与旧数据 / 升级注意 / 回滚注意 / 已知限制 / 验证命令与结果 / 安装说明」组织，含最终测试数字。
- [x] `docs/release-checklist-agent-v2.0.0.md` 定稿（本文件）。
- [x] 旧 `docs/release-notes-agent-v1.3.0.md`、`docs/release-checklist-agent-v1.3.0.md` 顶部保留「历史草稿，被 v2.0.0 取代」提示，未删除。
- [ ] 发布前复核：`git diff -- package.json package-lock.json README.md AGENTS.md` 确认只含版本/脚本/文档改动；确认 `src/` 未被本轮发布准备修改。
- 风险：`package-lock.json` 历史上与 `package.json` 不同步，现已统一为 2.0.0；不要再用旧 lockfile 版本号误判。

## 2. 全量验证（已完成）

> 运行前清除 `ELECTRON_RUN_AS_NODE`（若环境继承该变量，Electron 系脚本会异常；`agent-loop.cjs`/`agent-only.cjs` 也会自行清除重启，但建议统一先清）。
>
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
> ```

| 命令 | 结果 | 说明 |
| --- | --- | --- |
| `npm test -- --runInBand` | ✅ 26 suites / 305 tests | Jest 全量（含 agent-*、直答、权限档、MCP 桥、v2 验收、Phase B 安全与兼容测试） |
| `npm run test:electron` | ✅ 60 项（上报口径；实际断言 63 条） | 渲染器 smoke（无模式/对比入口、旧对比只读、Agent stop 语义） |
| `npm run test:agent` | ✅ main 48 + crash 1 + verify 3 | 真实 Electron/preload/IPC Agent 端到端 |
| `npm run test:stress` | ✅ 7 + 1 | 长文本压力 7 项 + Agent 50 步长任务 1 项 |
| `npm run test:agent-only` | ✅ 15 项 | v2 Phase B 独立验收（默认路径、直答、首屏、权限、旧数据/导出导入） |

- [x] 五条命令全部 exit 0（B4 报告与本次发布前复跑一致；本次复跑详见第 8 节「发布准备执行记录」）。
- [ ] 提交前 `git status --short` 复核：只包含预期文件（版本号、README、AGENTS、docs 发布文档、package.json/package-lock）；不要误提交无关临时文件、`dist/`、token。
- 风险：`test:agent` / `test:agent-only` 依赖真实 Electron 隐藏窗口；若无桌面会话可能失败，需在可交互 Windows 会话执行。
- 风险：`test:stress` 耗时约 25–30s；不要为赶时间跳过。
- 说明：B4 报告登记了 3 个非阻断覆盖建议（Agent 两步间 SSE/JSON 切换、MCP 连接中取消、直答长文本 E2E 压力），不影响本次发布。

## 3. 打包（已完成）

- [x] 打包前旧 `dist/` 只有 `win-unpacked/` 与 `builder-debug.yml`（无完整安装包），已确认无需保留旧产物。
- [x] 在项目根目录执行 `npm run dist`（`predist` 自动执行 `npm run build:assets` 与 `npm run clean`，会清空整个 `dist/`）。
- [x] 确认 `dist/` 三件必备产物（命名带 2.0.0）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.0.0.exe` | 安装包 | 114,120,632 字节（约 108.84 MB），2026-12-16 01:27:26 |
| `dist/chat-in-one-Setup-2.0.0.exe.blockmap` | 差量更新 | 119,856 字节（约 117.0 KB），2026-12-16 01:27:30 |
| `dist/latest.yml` | 自动更新清单 | 351 字节，2026-12-16 01:27:30 |

- [x] 打开 `latest.yml` 核对：`version: 2.0.0`、`path: chat-in-one-Setup-2.0.0.exe`、`size: 114120632`、`sha512: LWASYeEZr5sAH8gtP8VXgcp3IlnbAc2uc5wU6rUdEZ1YmaO+8SsIdVEoYa6ZyQt/rJz45y3Vpsax+mPkuRrD/g==`；本地重新计算 SHA512 与 `latest.yml` 一致（MATCH=True）。
- [x] 安装包 SHA256 留档：`B3B6BBB1FE6F4C20A72B17F20BD55A0BA6F3CC7D4314991FC87CB12B61DE2C7B`；blockmap SHA256：`9EFD8756ADEC8CBFE9B0A2922E51B62827F64CE05128908285D4F02767CB0337`；latest.yml SHA256：`F61F420D8285B344EF62EC3562C56AAD899FF7AC500DE34E9CD55B15A8F993F8`。
- [x] `dist/win-unpacked/resources/app-update.yml`：provider: github / owner: zhtdbobo / repo: chat-in-one / updaterCacheDirName: chat-in-one-updater。
- [x] 最终构建的 `win-unpacked/`（在临时输出目录 `dist-release` 中核对）：`app.asar` 83,752,898 字节；`chat-in-one.exe` 225,629,184 字节；`resources/app-update.yml` 为 github / zhtdbobo / chat-in-one。**只上传三件**，不要上传 `win-unpacked/`、`builder-*.yml` 等中间产物。
- [x] 打包备注：首次 `npm run dist` 成功（产物 113,223,467 字节）；文档定稿后原地重建时 `dist\win-unpacked\resources\app.asar` 被宿主进程锁定（EBUSY），改用 `npx electron-builder --win --config.directories.output=dist-release` 重新构建成功（exit 0），再把三件最终产物复制到 `dist/` 并复核 hash 一致。`dist/win-unpacked/`（仅剩被锁的旧 `app.asar`）与 `dist-release/win-unpacked/`（仅剩被锁的 `app.asar`）是遗留目录，**不属于发布产物**；待宿主进程释放锁或重启后可删除，`dist-release/` 已临时写入 `.git/info/exclude` 避免误提交。
- 风险：**`latest.yml` 漏传** → 客户端检查不到更新；`blockmap` 漏传 → 差量更新失效；三件必须来自同一次构建，不能混用旧包。
- 风险：`npm run publish` 没有 pre 钩子（不跑 build:assets / clean）；若刚升级过 Highlight.js 依赖先跑 `npm run build:assets`。推荐 `npm run dist` + `gh release create` 路线。
- 风险：`build.files ["**/*","!dist"]` 未排除 `docs/`、`test/`、`scripts/`，这些会打进 app.asar（体积偏大，不阻塞发布）。

## 4. 提交、tag 与发布 Release（待 Chief 执行）

- [ ] 提交本轮改动（版本号、README/AGENTS、docs 发布文档、package.json scripts、package-lock）：
  ```powershell
  git add -A
  git status --short
  git commit -m "release: v2.0.0"
  ```
- [ ] 打 tag 并推送：
  ```powershell
  git tag v2.0.0
  git push origin master --tags
  ```
- [ ] 发布 Release（推荐方式 A：先 draft 再上传再 Publish，避免 release 事件附件竞态）：
  ```powershell
  gh release create v2.0.0 --draft --title "v2.0.0" --notes-file docs/release-notes-agent-v2.0.0.md
  gh release upload v2.0.0 "dist/chat-in-one-Setup-2.0.0.exe" "dist/chat-in-one-Setup-2.0.0.exe.blockmap" "dist/latest.yml"
  # 然后在 GitHub 网页打开该 Release 点「Publish release」
  ```
- [ ] 方式 B（一条命令，README 首选；注意附件竞态风险）：
  ```powershell
  gh release create v2.0.0 "dist/chat-in-one-Setup-2.0.0.exe" "dist/chat-in-one-Setup-2.0.0.exe.blockmap" "dist/latest.yml" --title "v2.0.0" --notes-file docs/release-notes-agent-v2.0.0.md
  ```
- [ ] 方式 C（`electron-builder` 上传）：`$env:GH_TOKEN = "<token>"` → `npm run publish`（只认 `GH_TOKEN`/`GITHUB_TOKEN` 环境变量，不读 `gh` 登录态；创建的是 **Draft** Release，需再去 GitHub 点「Publish release」）。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.0.0`、三件资产齐全、`latest.yml` 可下载；等 `.github/workflows/sync-to-gitee.yml` 的 release job 跑完，核对 Gitee 的 tag 与三件资产。
- 风险：**Draft Release** 不触发 workflow，且 `releases/latest/download` 取不到产物 → 客户端检查更新失败；必须点「Publish release」。
- 风险：**`gh release create` 先建 release 再上传资产**，GitHub release 事件可能在附件上传完成前已触发，`github.event.release.assets` 可能为空 → Gitee 镜像漏资产；推荐方式 A。该 release job 只在 release 事件上跑，`workflow_dispatch` 走的是 mirror 分支，**不能补跑**。
- 风险：workflow 依赖仓库 secrets `GITEE_SSH_KEY` / `GITEE_USER` / `GITEE_TOKEN`（无法从仓库确认是否存在）；缺失只影响 Gitee 镜像，不影响 GitHub 发布。
- 风险：Release notes 需写明移除功能（对比模式新入口、模式开关、旧两轮 MCP 零确认、联网搜索开关）与回滚注意，避免老用户误以为功能故障（已写入 `docs/release-notes-agent-v2.0.0.md`）。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v1.2.5 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.0.0 并下载、重启安装；装完确认版本为 2.0.0。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像的 generic feed（读取 `latest.yml`），失败后回退 GitHub 官方源（见 `src/js/main/updater.js`）。
- [ ] 检查更新只在打包版生效（`app.isPackaged`），开发模式不检查（别用 `npm start` 验证）。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 客户端检查失败；先确认已 Publish。
- [ ] 首启人工检查：
  - [ ] 新对话显示「先选择工作区」首屏；不选不能发送；「不选工作区 · 仅对话（不用工具）」可发送且无工具调用。
  - [ ] 发送下拉「直答（不用工具）」与 `Alt+Enter` 只发一次无工具单轮请求，消息带「直答」徽标，无步骤卡、无审批、无 run 文件。
  - [ ] 三档权限：只读下写/命令/MCP 直接拒绝不弹审批；标准下写/命令/MCP 弹审批；全自动需选工作区 + 原生二次确认（打包版不可跳过）+ 顶部警示条，切换对话/工作区/重载/重启后回标准，MCP 仍弹审批。
  - [ ] 旧 v1.2.5 普通聊天可打开、可继续发送（先提示选工作区）；旧 Agent 会话可续跑；旧对比会话只读展示、输入区隐藏、不能发送、可导出。
  - [ ] 旧导出 JSON 可导入（`permissionMode`/`workspaceSkipped`/`mcpServerIds` 被剥离）；新导出带 `schemaVersion: 2`、不含 `permissionMode`、旧字段未丢失。
  - [ ] 设置 → MCP 服务器页签只读；保存设置不会清空已配置的 MCP 服务器。
  - [ ] 模型不支持工具时降级为普通回答并显示 `degraded` 提示；工作区根 `AGENTS.md` 注入正常。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级流程人工走查（自动化未覆盖）。
- [ ] 同时确认 Gitee 镜像 Release 也有三件资产。
- 风险：`latest.yml` 的 version 与安装包名不是 2.0.0 → 检查不到更新，回到第 1 节。
- 风险：从 1.2.5 升级跨大版本，`latest.yml` 的 `version` 必须为 `2.0.0` 且 `path`/`sha512` 对应新 exe；升级后用户数据（userData）应保留，建议升级前备份 userData。

## 6. 回滚预案

- [ ] 发布前保留 v1.2.5 安装包与 `latest.yml` 备份（以及校验值）。
- [ ] 若 v2.0.0 出现阻断问题需要回滚：
  - 立即在 GitHub 处理 v2.0.0 Release（取消发布/删除或标注 pre-release），避免 `releases/latest/download` 继续指向 v2.0.0；必要时把旧版本 `latest.yml` 与三件产物重新挂到 latest 通道。
  - 已升级用户不会自动降级，需提供 v1.2.5 安装包手动安装；安装前备份 userData。
  - 数据兼容：v2 新对话不写 `chat.mode`，回滚到 v1.3.0 后这些对话会按普通聊天打开（可读可续聊但不是 Agent）；回滚到 v1.2.5 同样可读；旧字段未删除；`direct`/`legacyComparison`/`permissionMode`/`schemaVersion` 会被旧版忽略。全自动不落盘，回滚后自然回到标准。
  - 本版没有 `CHAT_IN_ONE_AGENT_ONLY` 运行时开关，无法通过环境变量切回双模式；回滚只能安装旧版或回退代码重新打包。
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
| 没有任何 CI 跑测试 | 测试可能漏跑/漏回归 | 第 2 节五条手动跑全，存输出 |
| 按对话 MCP 选择 UI 缺失 + 设置页只读 | 用户无法在界面勾选/新增 MCP 服务器 | 发布说明/README 如实写明 `chat.mcpServerIds` 与主进程管理限制；后续 UI 补入口 |
| 打包版原生确认弹窗/安装升级未人工走查 | 可能存在观感/流程问题 | 第 5 节发布后人工验证 |
| 跨大版本升级 | 旧对比会话只读、旧 MCP 全局勾选失效、无模式开关 | 发布说明写明移除/兼容行为；首启手工验证清单 |

## 附：当前 .github/workflows 与打包配置只读核对（2026-12-16，未改）

### 可继续使用

- `package.json` 的 `build` 配置仍适用：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github owner zhtdbobo repo chat-in-one`、`asar true`、`files ["**/*","!dist"]`；与远端 `https://github.com/zhtdbobo/chat-in-one.git` 一致。
- `scripts`：`build:assets`、`predist`（build:assets → clean）、`prepack`、`dist`、`publish`、`pack`、`clean` 语义正常；测试脚本 `test`、`test:electron`、`test:agent`、`test:agent-only`、`test:stress`、`test:agent-stress` 及对应 `pretest:*` 钩子齐全。
- `.github/workflows/sync-to-gitee.yml` 的 release job 会下载 `github.event.release.assets` 全部资产并传到 Gitee，三件都能镜像。
- 已装版本：electron 43.2.0、electron-builder 26.15.3、electron-updater 6.8.9、Node 24.13.0。

### 发现（只读，建议后续处理，本轮未改）

1. **没有 CI 工作流**：`.github/workflows/` 下仍只有 `sync-to-gitee.yml`；没有任何 workflow 跑测试 / 构建 / 发布。测试与打包全靠本地手工按本清单执行。
2. **第三方 Action 未固定 SHA**：`nicennnnnnnlee/action-gitee-release@master` 用可变分支（`actions/checkout@v4` 也未固定）；`docs/reviews/security-baseline-review.md` A-4 要求 Action 固定 SHA，供应链风险仍在。
3. **`release: types: [published]` 才触发 release job**：Draft 不触发；`workflow_dispatch` 只跑 mirror 分支，**无法手工重跑 release job**；发布后要立刻看 run 结果。
4. **release 事件 assets 竞态**：`gh release create` 先建 release（已 published）再上传附件，`github.event.release.assets` 可能为空 → Gitee 镜像漏文件。建议 draft → 上传 → Publish。
5. **workflow 每次 push（branches ["**"]）都跑 mirror job** 并 `git push gitee --all --force`：普通提交也触发，需要 GITEE_SSH_KEY 等 secrets；噪声，不阻塞。
6. workflow 无 `permissions` 声明、无资产/版本校验、无失败告警；secrets 是否存在无法从仓库确认。
7. **版本号一致性**：`package.json` 与 `package-lock.json` 已同步为 2.0.0；旧版遗留的 1.2.4 lock 版本已清掉。
8. **文档状态**：README/AGENTS.md、v2.0.0 发布说明与检查清单均已按 B4 定稿数字更新；v1.3.0 两份草稿顶部保留历史提示。
9. **打包内容未排除 docs/test/scripts**：`build.files ["**/*","!dist"]` 会把新增 docs（含评审/测试报告与 v2.1 设计稿）与 tests 打进 app.asar，体积偏大；不阻塞发布，可另开任务收窄。
10. **无签名配置**：无 `win.certificateFile` 等，SmartScreen 预期（README 已注）。
11. **回滚开关缺失**：`CHAT_IN_ONE_AGENT_ONLY` 启动级环境变量未实现；回滚只能靠旧安装包/回退代码，发布前务必保留 v1.2.5 产物与备份 userData。
12. **MCP 配置管理现状**：设置页 MCP 页签只读、`save-settings` 保留主进程 `mcpServers`；按对话选择 `chat.mcpServerIds` 无 UI 入口；旧 `mcpToolPolicy` 字段仍保留但主进程不读取（待后续清理）。

## 8. 发布准备执行记录（2026-12-16 01:16–01:21）

- **版本号与文档**：`package.json` 1.2.5 → 2.0.0；`package-lock.json` 顶层及根包 1.2.4 → 2.0.0；`package.json` scripts 新增 `test:agent-only` 与 `pretest:agent-only`；README/AGENTS.md 已同步（含 `test:agent-only`、MCP 设置页只读、权限档工作区绑定、导入导出清理、Agent 终态语义）；`docs/release-notes-agent-v2.0.0.md` 与 `docs/release-checklist-agent-v2.0.0.md` 定稿并删除全部「待 B4 回填」占位。
- **验证（清除 `ELECTRON_RUN_AS_NODE` 后依次执行，全部 exit 0）**：
  - `npm test -- --runInBand --ci`：26 suites / 305 tests passed（17.7s）。
  - `npm run test:electron`：exit 0，60 项上报口径全通过。
  - `npm run test:agent`：exit 0，main 48 + crash 1 + verify 3，`notImplemented:[]`、`failures:[]`。
  - `npm run test:stress`：exit 0，long-text 7 项（最大输入/输出 5,000,000 字符）+ agent-stress 1 项（50 步 / 50 请求 / 10 万字符）全通过。
  - `npm run test:agent-only`：exit 0，15 项全通过。
- **打包**：electron-builder 26.15.3 / Electron 43.2.0 / NSIS x64 构建成功；最终产物三件见第 3 节；`latest.yml` 的 version/sha512/size 与安装包一致。说明：首次 `npm run dist` exit 0；文档定稿后原地重建因 `dist\win-unpacked\resources\app.asar` 被宿主进程锁定报 EBUSY，改用 `npx electron-builder --win --config.directories.output=dist-release` exit 0 完成最终构建，并把三件复制到 `dist/`；`dist/win-unpacked/` 与 `dist-release/win-unpacked/` 为被锁残留目录，不参与发布、不要提交/上传。
- **未执行（按要求留给 Chief）**：未 `git commit`、未打 tag、未 push、未创建 GitHub Release、未上传产物。本轮未修改 `src/` 业务逻辑；打包过程未发现必须改代码的问题。
- **发布还差**：① Chief 提交并推送本轮文档/版本改动；② 打并推送 tag `v2.0.0`；③ 创建 GitHub Release（建议 draft → 上传三件 → Publish）并确认 Gitee 镜像成功；④ 发布后在已装 v1.2.5 的机器验证自动更新与首启人工检查（第 5 节）；⑤ 保留 v1.2.5 安装包与 userData 备份作为回滚预案。
