# chat-in-one v2.1.1 发布检查清单（凭据契约加固 + MCP 可用性）

- 日期：2026-12-16 · 状态：发布准备（版本号/文档已改；测试与打包见执行记录）
- 目标版本：v2.1.1（`package.json` 2.1.0 → 2.1.1；`package-lock.json` 顶层及根包同步 2.1.1）
- 前序：v2.1.0（`c21db8f chore(release): v2.1.0` 已提交）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.1.1.md`、`docs/agent-v2.1.1-acceptance-report.md`、`docs/agent-v2.1.1-notes.md`、`docs/test-change-log-v2.md` §12–§13
- 承接：v2.1.0 发布文档保留为上一版记录；v1.3.0 草稿已历史化

## 当前进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ✅ 本轮已改，发布前复核 | package.json / package-lock 2.1.1；README v2.1.1 小节；AGENTS 数字与 MCP/凭据描述；v2.1.1 发布说明/检查清单 |
| 2. 全量验证 | ✅ 已完成 | 见第 2 节与第 8 节 |
| 3. 打包 `npm run dist` | ✅ 已完成（见第 3 节与第 8 节） | 三件产物 + 校验值 |
| 4. 提交 / tag / Release | ⏳ 待 Chief 执行 | 见第 4 节 |
| 5. 发布后验证 | ⏳ 发布后执行 | 见第 5 节 |

## 1. 版本号与文档（本轮已改，发布前复核）

- [x] `package.json` → `"version": "2.1.1"`（严格大于线上 2.1.0）。
- [x] `package-lock.json` 顶层 `"version"` 与 `packages[""].version` → 2.1.1。
- [x] `README.md` 顶部 → `当前版本：v2.1.1（Windows x64）`，链接 `docs/release-notes-agent-v2.1.1.md`；新增 `### v2.1.1 更新` 小节（凭据/provider 契约、MCP 可用性、安全修复、验收/UI 修复）；更新 MCP 段落（设置页可编辑、原生确认、探活、按对话多选选择器、`apiKeyEnv` 移除）；测试数字更新为 368 项 / 31 套件、agent-only 27。
- [x] `AGENTS.md`：Commands 数字 → 368 tests / 31 suites、60 checks / 63 assertions、main 48 + crash/verify 3、7+1、agent-only 27；Key Modules 新增 `main/llm/providerSchema.js`、`main/mcp/{schema,manager,probe}.js`、`src/js/mcp.js`；Key Patterns 更新 MCP（可编辑 CRUD、原生确认、探活、按对话选择器、per-server 失败隔离、displayArgs/structuredContent 限长、`mcpToolPolicy` 清理）与 provider 契约（白名单、`apiKeyEnv` 禁用、id 不可变、导出不含 key、错误脱敏）。
- [x] `docs/release-notes-agent-v2.1.1.md` 新建定稿（结构同 v2.1.0：更新内容 / 移除的功能 / 兼容与旧数据 / 升级注意 / 回滚注意 / 已知限制 / 安全提示与接受风险 / 验证命令与结果 / 安装说明）。
- [x] `docs/release-checklist-agent-v2.1.1.md` 新建（本文件）。
- [ ] 复核：`git diff -- package.json package-lock.json README.md AGENTS.md` 无遗漏；`git status --short` 确认不误提交无关文件；**不改 `src/` 业务逻辑**。
- 风险：README/AGENTS 旧的「MCP 设置页只读」「无按对话选择器」「325/29 套件」「agent-only 24」必须清零（已改）。

## 2. 全量验证（已完成）

> 清除 `ELECTRON_RUN_AS_NODE` 后执行：
> ```powershell
> Set-Location 'D:\Program\Compiler\GitFile\chat-in-one'
> Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
> ```

| 命令 | 目标结果（v2.1.1 定稿） | 本次结果 |
| --- | --- | --- |
| `npm test -- --runInBand` | 31 suites / 368 tests | ✅ 31 passed / 368 passed（exit 0） |
| `npm run test:electron` | 60 项（上报口径） | ✅ exit 0 |
| `npm run test:agent` | main 48 + crash 1 + verify 3 | ✅ exit 0，`passed:true`、`notImplemented:false`、`failed:false` |
| `npm run test:stress` | 7 + 1 | ✅ 7 + 1 exit 0 |
| `npm run test:agent-only` | 27 项 | ✅ 27 checks passed，`failures:[]` |

- [ ] 五条命令全部 exit 0；记录退出码与实际输出。
- [ ] `git status --short` 复核提交范围（不含 `dist/`、临时文件、token）。
- 风险：`test:agent`/`test:agent-only` 依赖真实 Electron 隐藏窗口；`test:stress` 约 25–30s，别跳过。
- 说明：v2.1.1 新增 `mcp-v2.1.1.test.js`、`agent-v2.1.1-acceptance.test.js`（20 项）、`agent-phase-b-security.test.js` 等；`test:electron`/`test:agent`/`test:stress` 数量不变，`test:agent-only` 24→27。

## 3. 打包（已完成）

- [ ] 打包前确认旧 `dist/` 状态；如被宿主进程锁住 `dist\win-unpacked\resources\app.asar` 导致 EBUSY，使用独立输出目录构建后再复制三件（见第 8 节）。
- [ ] 在项目根目录执行 `npm run dist`（`predist` 会 `npm run build:assets && npm run clean`，**清空整个 `dist/`**，旧包先备份）。
- [ ] 确认 `dist/` 三件（命名带 2.1.1）：

| 文件 | 用途 | 实际结果 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.1.1.exe` | 安装包 | 114,254,617 字节（约 108.97 MB），2026-12-16 03:33:27 |
| `dist/chat-in-one-Setup-2.1.1.exe.blockmap` | 差量更新 | 119,955 字节（约 117.1 KB），2026-12-16 03:33:32 |
| `dist/latest.yml` | 自动更新清单 | 351 字节，2026-12-16 03:33:32 |

- [x] `latest.yml` 核对：`version: 2.1.1`、`path: chat-in-one-Setup-2.1.1.exe`、`size: 114254617`、`sha512: sLGDAkY5y2Pv+HLVW0A4oMNOEGtfT67pws4LkIeIrKzk312JQfdeCzaLXHEoOVOiTd1srLVI940c60jDX0zKdg==`，本地重算 SHA512 一致（MATCH）。
- [x] SHA256：exe `6C128C782DA435C544432CFE6CF31634AA8B3DC98C8AFD8114BC5E706E99B9C9`；blockmap `6C7BCEB1AC9FF59278EA4530659CBE4F65B61FEAA1DB781503594EE722AA7AB3`；latest.yml `19841E360CD61BA47F5FB976DAE6CE9F09047101074D98BBA5E82369CB926CCD`。
- [x] `win-unpacked/resources/app-update.yml`：provider github / owner zhtdbobo / repo chat-in-one / updaterCacheDirName chat-in-one-updater；`win-unpacked/resources/app.asar` 84,373,529 字节；`chat-in-one.exe` 225,629,184 字节。

- [ ] 打开 `latest.yml` 核对：`version: 2.1.1`、`path: chat-in-one-Setup-2.1.1.exe`、size 与 sha512 与安装包一致（本地重算 SHA512）。
- [ ] 记录安装包 SHA256、blockmap SHA256、latest.yml SHA256 留档。
- [ ] 确认 `dist/win-unpacked/resources/app-update.yml` 为 provider: github / owner: zhtdbobo / repo: chat-in-one。
- [ ] **只上传三件**；不要上传 `win-unpacked/`、`builder-*.yml` 等中间产物。
- 风险：`latest.yml` 漏传 → 客户端检查不到更新；`blockmap` 漏传 → 差量更新失效；三件必须同一次构建。
- 风险：`npm run publish` 没有 pre 钩子；`npm run dist` 会清空 dist；若 app.asar 被宿主占用（EBUSY），用外部临时 config 输出到 `%TEMP%`（files 排除旧 `dist-release*` 残留，避免把旧构建打进 asar）后复制三件到 `dist/` 并复核 hash；临时输出目录不要放在项目内或需被 files 排除，`dist-release*/` 不要提交。

## 4. 提交、tag 与发布 Release（待 Chief 执行）

- [ ] 提交本轮改动：
  ```powershell
  git add -A
  git status --short
  git commit -m "release: v2.1.1"
  ```
- [ ] 打 tag 并推送：
  ```powershell
  git tag v2.1.1
  git push origin master --tags
  ```
- [ ] 发布 Release（推荐 draft → 上传三件 → Publish release，避免 release 事件附件竞态）：
  ```powershell
  gh release create v2.1.1 --draft --title "v2.1.1" --notes-file docs/release-notes-agent-v2.1.1.md
  gh release upload v2.1.1 "dist/chat-in-one-Setup-2.1.1.exe" "dist/chat-in-one-Setup-2.1.1.exe.blockmap" "dist/latest.yml"
  # 在 GitHub 网页点「Publish release」
  ```
- [ ] 方式 B（一条命令）：`gh release create v2.1.1 "dist/chat-in-one-Setup-2.1.1.exe" "dist/chat-in-one-Setup-2.1.1.exe.blockmap" "dist/latest.yml" --title "v2.1.1" --notes-file docs/release-notes-agent-v2.1.1.md`（注意附件竞态）。
- [ ] 方式 C：`$env:GH_TOKEN = "<token>"` → `npm run publish`（只认 `GH_TOKEN`/`GITHUB_TOKEN` 环境变量，不读 gh 登录态；创建 Draft Release，要再去 GitHub 点「Publish release」）。`GH_TOKEN` 只走环境变量，绝不写进仓库/文件。
- [ ] 方式 D：GitHub 网页手动建 Release，拖入三件，点「Publish release」。
- [ ] 发布后核对 GitHub Release：tag `v2.1.1`、三件资产齐全、`latest.yml` 可下载；等 `.github/workflows/sync-to-gitee.yml` 的 release job 跑完，核对 Gitee tag 与三件资产。
- 风险：Draft Release 不触发 workflow、`releases/latest/download` 取不到产物；必须点「Publish release」。
- 风险：`gh release create` 先建 release 再上传附件，release 事件 payload 的 assets 可能为空 → Gitee 镜像漏文件；推荐 draft → 上传 → Publish。
- 风险：workflow 依赖 secrets `GITEE_SSH_KEY`/`GITEE_USER`/`GITEE_TOKEN`（无法从仓库确认）；缺失只影响 Gitee 镜像。
- 风险：Release notes 写明 `apiKeyEnv` 移除、MCP 本地命令原生确认（非沙箱）、MCP 设置页从只读变为可编辑等变化。

## 5. 发布后验证更新与首启

- [ ] 在已装 **v2.1.0 打包版** 的机器上：打开「关于 → 检查更新」，应能查到 v2.1.1 并下载、重启安装；装完确认版本为 2.1.1。
- [ ] 更新链路：先走 `gh-proxy.com` 镜像 generic feed（读 `latest.yml`），失败回退 GitHub 官方源（`src/js/main/updater.js`）；仅打包版生效（`app.isPackaged`）。
- [ ] 若 Release 还是 Draft，`releases/latest/download` 取不到产物 → 检查失败。
- [ ] 首启人工检查：
  - [ ] 设置 → 模型服务商：已有配置/密钥保留；`apiKeyEnv` 不再显示/不再生效；改 endpoint host 必须重输 key；provider id 不可改名；导出服务商配置不含明文 apiKey；导入忽略 apiKey/apiKeyEnv。
  - [ ] 设置 → MCP 服务器：列表可编辑，添加/编辑保存、启用、测试连接均弹原生确认（展示完整 command/args/cwd，提示用户权限/不经沙箱，默认取消）；取消不落盘/不 spawn；测试连接返回工具名/延迟。
  - [ ] 聊天头部 MCP 选择器：仅列已启用服务器、默认不选、勾选写入 `chat.mcpServerIds` 并显示计数；无可用服务器显示空态；删除/禁用服务器清引用；旧对比会话隐藏。
  - [ ] 两台 MCP 服务器同名工具均出现在工具表且分别可调用；单台失败只提示该服务器并继续其余。
  - [ ] 旧 MCP 配置（逗号 args、无 serverName）可读、自动派生唯一 serverName；旧对话/导出导入兼容。
  - [ ] 工作区化侧边栏、默认工作区、三档权限、直答退场（无直答入口）、AGENTS.md 注入、恢复续跑正常。
  - [ ] 深浅主题、原生确认弹窗外观/默认焦点、安装/升级人工走查。
- [ ] 同时确认 Gitee 镜像 Release 也有三件资产。
- 风险：`latest.yml` 的 version 与安装包名不是 2.1.1 → 检查不到更新。

## 6. 回滚预案

- [ ] 发布前保留 v2.1.0 安装包与 `latest.yml` 备份（及校验值）。
- [ ] 若 v2.1.1 阻断：GitHub 处理 v2.1.1 Release（取消发布/删除/标 pre-release），必要时恢复旧版 latest.yml；已升级用户不会自动降级，提供 v2.1.0 安装包手动安装（先备份 userData）。
- [ ] 数据兼容：v2.1.1 只新增/规范化配置字段（provider 白名单、`mcpServers` 的 `serverName`/数组 `args`、移除 `mcpToolPolicy`），不删对话与运行记录；回滚到 v2.1.0 时其 MCP 设置页只读/无按对话选择器，且可能不识别规范化后的 MCP 字段，建议备份 userData；`apiKeyEnv` 已移除不会自动恢复；provider 导出不含 key 属新行为。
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
| `app.asar` 被宿主占用 EBUSY | dist 构建失败 | 用外部临时 config 输出到 `%TEMP%`（排除旧 dist-release*）再复制三件；见第 8 节 |
| MCP 本地命令确认框被误以为沙箱 | 用户误用全权限命令 | 确认框/设置页/发布说明明确「本地命令以用户权限运行、不经沙箱、默认取消」 |
| 打包版原生确认/安装升级未人工走查 | 观感/流程问题 | 第 5 节人工验证 |

## 附：.github/workflows 与打包配置只读核对（2026-12-16，未改）

- `.github/workflows/` 仍只有 `sync-to-gitee.yml`：无测试/构建 CI；`nicennnnnnnlee/action-gitee-release@master` 未固定 SHA；`release: types:[published]` 才触发 release job；Draft 不触发；release 事件 assets 竞态；`workflow_dispatch` 只跑 mirror 分支不能补跑；无 permissions/失败告警；secrets 无法确认。结论与 v2.0/v2.1 相同，沿用建议。
- `package.json` 的 `build` 配置可不改：`appId com.chatinone.app`、`productName chat-in-one`、`artifactName ${productName}-Setup-${version}.${ext}`、`win.target nsis x64`、`directories.output dist`、`publish: github/zhtdbobo/chat-in-one`、`asar true`、`files ["**/*","!dist"]`。
- `scripts`：`test:agent-only` 与 `pretest:agent-only` 仍在；`test:stress` = long-text + agent-stress；`predist` = build:assets + clean。
- `build.files` 未排除 `docs/`、`test/`、`scripts/` → 会打进 app.asar（体积偏大）；不阻塞，后续可收窄。
- 无签名配置；无 `CHAT_IN_ONE_AGENT_ONLY` 回滚开关。

## 8. 发布准备执行记录（2026-12-16 03:28–03:34）

- **版本号与文档**：`package.json` 2.1.0 → 2.1.1；`package-lock.json` 顶层及根包 2.1.0 → 2.1.1；README 顶部 v2.1.1 + `### v2.1.1 更新` 小节 + MCP 可编辑/原生确认/探活/按对话选择器/`apiKeyEnv` 移除 + 数字 368/31、agent-only 27；AGENTS 数字、模块表（providerSchema、mcp/schema/manager/probe、mcp.js）与 Key Patterns（provider 契约、MCP）更新；`docs/release-notes-agent-v2.1.1.md`、`docs/release-checklist-agent-v2.1.1.md` 新建定稿。
- **验证（清除 `ELECTRON_RUN_AS_NODE` 后依次执行，全部 exit 0）**：`npm test -- --runInBand --ci` → 31 suites / 368 tests（12.7s）；`npm run test:electron` → 60 项上报口径；`npm run test:agent` → main 48 + crash 1 + verify 3；`npm run test:stress` → 7 + 1；`npm run test:agent-only` → 27 checks。
- **打包**：`npm run dist` 在 clean 后因旧 `dist\win-unpacked\resources\app.asar` 被宿主进程锁定报 EBUSY；改用外部临时 config `%TEMP%\chat-in-one-v211-builder-config.json`（输出 `%TEMP%\chat-in-one-v211-dist`，files 排除 `dist`/`dist-release`/`dist-release-v21`，避免把旧构建打进 asar）构建成功（exit 0，app.asar 84,373,529 字节），将三件产物复制进 `dist/` 并复核 hash → 为本节第 3 节数字。`dist/win-unpacked`、`dist-release/`、`dist-release-v21/` 为被宿主锁定的旧残留（不属于发布产物，别上传/别提交；`dist-release/`、`dist-release-v21/` 已写入 `.git/info/exclude`）。
- **未执行（留给 Chief）**：未 `git commit`、未 tag、未 push、未创建 GitHub Release、未上传。未改 `src/` 业务逻辑；打包未发现必须改代码的问题。
- **发布还差**：① Chief 提交并推送本轮改动；② 打/推 tag `v2.1.1`；③ 创建 GitHub Release（建议 draft → 上传三件 → Publish）并确认 Gitee 镜像；④ 发布后在已装 v2.1.0 机器验证自动更新与首启人工检查（第 5 节）；⑤ 保留 v2.1.0 安装包与 userData 备份作回滚。
