# chat-in-one 项目交接文档（独立版 · 不依赖 DS Bot）

- 编写日期：2026-12-28 · 用途：用户准备卸载 DS Bot，本文档提供**脱离 Bot 团队机制**后可由人、Claude Code、Codex、Cursor 或任意 AI 编程工具直接续作的完整交接。
- **卸载 DS Bot 不影响本项目代码**：仓库在本地磁盘 `D:\Program\Compiler\GitFile\chat-in-one`，远程在 GitHub `https://github.com/zhtdbobo/chat-in-one`（master）。DS Bot 的配置/记忆/群聊都在 `%USERPROFILE%\.dsh` 下，与项目代码完全分离。

---

## 1. 当前状态（一句话）

**v2.5.0 已发布**（`package.json` = `2.5.0`）；代码与文档已全部提交并推送到 `origin/master`；工作区干净，仅有一个用户自己的未跟踪文件 `release-notes-v1.2.5.md`（**不要删、不要提交**）。下一版（v2.6）尚未开始，没有未完成的代码分支或在途改动。

- 最新发布 tag：`v2.5.0`（指向 commit `9a750db`）
- GitHub Release：https://github.com/zhtdbobo/chat-in-one/releases/tag/v2.5.0
- 当前 HEAD（写本文档时）：`e2ffae8`（加上本文档后会有一个新的 docs commit，位于 `e2ffae8` 之后）
- 已发布版本线：`v2.1.1` → `v2.2.0` → `v2.3.0` → `v2.4.0` → `v2.5.0`

## 2. 接手后先读什么（顺序）

1. **`AGENTS.md`**（仓库根目录）——最权威的工程说明：七条测试命令、模块表、数据流、Key Patterns（权限、MCP、沙箱、模型层、子智能体、Skills、spill、上下文压力）、Windows 平台注意点。
2. **本文档**——发布流程、约束、环境配置、待办与版本历史。
3. `README.md`——面向使用者的功能与变更说明（含发布新版本步骤）。
4. 各版本的规划与验收材料（都在 `docs/` 下，按需查阅）：
   - v2.5（当前最新）：`agent-v2.5-prd.md`、`agent-v2.5-arch.md`、`ui-v2.5-spec.md`、`agent-v2.5-{a,b,c}-notes.md`、`agent-v2.5-fix-notes.md`、`agent-v2.5-acceptance-report.md`（§9 复验通过）、`reviews/security-review-v2.5.md`（§7 处理结果）、`reviews/ui-v2.5-review.md`、`agent-v2.5-project-handoff.md`
   - v2.5 的 v2.4 清理：`agent-v2.4.x-cleanup-notes.md`（commit `388d4dd`）
   - v2.4（子智能体）：`agent-v2.4-prd.md`、`agent-v2.4-arch.md`、`ui-v2.4-spec.md`、`agent-v2.4-{a,b,c,d}-notes.md`、`agent-v2.4-acceptance-report.md`、`reviews/security-review-v2.4.md`、`agent-v2.4-project-handoff.md`
   - v2.3：`agent-v2.3-prd.md`、`agent-v2.3-arch.md`、`agent-v2.3-m{1,2,3,4,5}-notes.md`、`agent-v2.3-m3-notes.md`、`agent-v2.3-m4-s4-notes.md`、`agent-v2.3-mcp-reuse-notes.md`、`agent-v2.3-acceptance-report.md`
   - 更早路线图：`agent-v2.1-v2.2-roadmap.md`（§3.2 借鉴设计清单，部分已交付，以代码为准）

## 3. 本机环境与测试命令

### 3.1 环境要点（Windows 11 x64）

- **仓库路径**：`D:\Program\Compiler\GitFile\chat-in-one`；Node 可用（默认 `C:\Program Files\nodejs`，另有 `D:\Program\Web\nodejs\node-v24.24.0-win-x64`）；npm 配的是国内镜像 `npmmirror.com`，且 npm config 里配了 `http://127.0.0.1:7890` 代理——**没开 FlClash 时 npm install 可能因代理失败**（已有 node_modules 跑测试不受影响）。
- **每次跑 Electron 测试前必须清环境变量**：`$env:ELECTRON_RUN_AS_NODE = $null`（否则 Electron 会退化成 Node 导致测试异常重启）。
- **代理工具 FlClash**：路径 `C:\Program Files\FlClash\FlClash.exe`，本地代理端口 `127.0.0.1:7890`。规则：**只在 git push / 联网提交或下载时需要时临时打开，用完立即关闭**（关闭 `FlClash`、`FlClashCore` 进程），不要常驻。

### 3.2 七条测试命令（v2.5.0 基线，全部应 exit 0）

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
cd D:\Program\Compiler\GitFile\chat-in-one

npx jest --ci --runInBand     # 78 suites / 1091 tests（即 npm test）
npm run test:subagent         # 子智能体 E2E：main 9 + crash 1 + verify 1
npm run test:electron         # 渲染层 smoke：73 项
npm run test:agent            # Agent E2E：main 48 + crash 1 + verify 3
npm run test:stress           # 长文本 7 + 50 步 Agent 压测 1
npm run test:agent-only       # v2.1.1 独立验收：27 项
npm run test:external         # 外部引擎 E2E：13 项（无 pretest 钩子）
```

- `test/electron/renderer-smoke.cjs` 等由 `pretest` 自动跑 `npm run build:assets`；改了 `src/js/vendor` 相关依赖时才需单独跑 `build:assets`。
- 测试台账：`docs/test-change-log-v2.md`（改测试断言要在这里记录原因，不随便删既有断言）。

## 4. 架构速览与目录

- **进程模型**：Electron 主进程（`main.js` + `src/js/main/`）+ preload（`preload.js`，`contextIsolation:true`、`sandbox:true`）+ 原生 JS 渲染层（`index.html` + `src/js/*.js`，无框架/打包器，全局 `state`）。
- **唯一发送路径**：所有发送都走 Agent 循环（`ipc.js` 的 `send-message-stream` → `agent/loop.js` 的 `handleAgentRequest`），`direct:true` / `mode` 参数被忽略。
- **核心目录/文件**：
  - `src/js/main/agent/loop.js`：多步循环 + 导出的可重入 `runAgentLoop(ctx)`（父/子 run 共用）
  - `src/js/main/agent/context.js`：`fitBudget` 预算裁剪、`buildSystemContent`
  - `src/js/main/agent/session.js`：run JSONL 存储、`RECORD_TYPES`、`listRuns`
  - `src/js/main/agent/permissions.js` + `permissionState.js` + `approvals.js`：三档权限（`readonly`/`standard`/`full-auto`）+ `danger-full-access` 显式授权
  - `src/js/main/agent/sandbox.js` + `sandbox/winAcl.js`：Windows 受限令牌 + Low IL + ACL 沙箱（C# helper 编译到 `%TEMP%\chat-in-one-sandbox-helper`）
  - `src/js/main/agent/subagents/{manager,runtime,tools,budget,result}.js`：子智能体（默认关闭）
  - `src/js/main/agent/skills.js` + `tools/skills.js` + `src/js/skillsSettings.js`：Skills 渐进披露（v2.5）
  - `src/js/main/agent/spill.js` + `tools/spill.js` + `outputPolicy.js`：工具输出落盘 / `read_spill` / 剪枝 / 重复提醒（v2.5）
  - `src/js/main/agent/contextBudget.js`：上下文压力事件与区块（v2.5）
  - `src/js/main/agent/external/`：外部引擎后端 `codex-cli`（L2）与 `dsh-acp`（ACP，L1），均**只开放 readonly**
  - `src/js/main/llm/`：模型接入层（适配器、元数据、错误码、重试、reasoning/compat、协议发现）
  - `src/js/main/mcp/`：MCP v2 schema、streamable-http 传输、safeStorage 凭据、`pool.js` 跨 run 连接池
  - 渲染层：`src/js/agent.js`、`agentUi.js`、`chat.js`、`settings.js`、`skillsSettings.js`、`externalEngines.js`、`mcp.js`

## 5. 不可违反的设计约束（历史拍板）

- **权限**：`full-auto` 需原生确认 + 绑定 `(chatId, workspaceId)` 的内存令牌，重启/切换即失效；`full-auto` 只自动放行内置 `write_file`/`edit_file`/`run_command`，MCP 仍弹审批；决定词表只有 `allow_once`/`deny`。子 Agent 权限 = `stricter(父, 请求)` 且 **full-auto 永不继承（子上限 standard）**，子 run 继承父工作区、`fork:false`、审批派生 requestId `${parent}#saN`。只读档允许 `skill` 和 `read_spill`（不弹审批），委派工具 `subagent`/`interrupt_agent` 在只读父下仍弹一次启动审批（V24-1 有意口径）。
- **沙箱**：Windows 后端固定如实上报 `enforcement:'partial'`、`unenforced:['network','read']`（只限工作区写入，读取与网络不隔离）；沙箱不可用 fail-closed `SANDBOX_UNAVAILABLE` 不裸跑；`sandbox_denied` ≠ `runner_error`。
- **凭据与配置**：`apiKeyEnv` 已禁用（拒绝 + 无环境变量回退）；provider 配置白名单、`protocol` 仅 `openai-completions`、已存在 id 不可改、改 endpoint host 必须重输明文 key、导出不含明文 key；MCP 凭据只存主进程 `mcpCredentials`（safeStorage `safe:v1:`）、只写不读、`${credential:NAME}` 引用、HTTP 跨源重定向拒绝且不转发 Authorization。MCP 本地服务器保存/启用/探活都需原生 `dialog.showMessageBox` 确认。
- **外部引擎**：`codex-cli` 与 `dsh-acp` 都只有 `permissionModes:['readonly']`（standard/full-auto 自动降级 + notice，UI 标「待验证」）；不静默切回内置 Agent；不自动下载/安装引擎；不支持外部 run 恢复续跑。
- **子智能体**：默认 `subagents.enabled=false`（严格 `=== true`）；外部引擎、`noTools` 不注入委派工具；结果有界（output ≤8000 字、diagnostic ≤4096 字节脱敏）；并发默认 2（1–4）、深度默认 1（1–2）、单根累计 `maxSubagentsPerRun` 默认 4（1–8）、子 12 步 / 60 工具调用 / token 父剩余 50%；父取消先 `drainDescendants` 子优先；子 run 不产生独立对话消息、不可续跑（`subagent_not_continuable`）。
- **Skills（v2.5）**：默认开启（`settings.agent.skills={enabled:true,disabled:[]}`）；目录只注入 name+description（≤50 条/8KB）；`skill({name})` 只读不执行脚本，正文 ≤64KB 带 `<skill_content>` 不可信边界；realpath 防逃逸；旧 `settings.skills` 搭子原样保留不迁移（选中替换 systemPrompt 的旧行为不变）。
- **工具输出与上下文（v2.5）**：>24,000 字符落盘 spill（只读当前 run，跨 run 与不存在统一 `invalid_spill_id`）；旧结果剪枝头 4096+尾 1024（最新一步不剪）；重复提醒只提醒不拦截；`fitBudget` 裁剪结果与 v2.4.0 完全一致，**不做自动摘要压缩**。
- **数据兼容**：导出 `schemaVersion` 始终为 2；新增字段/记录类型只增不改；旧 run header 缺子字段读侧兜底、不改写文件；导出不含 `permissionMode`、spill 文件或技能正文。

## 6. 发布流程（发新版本时照做）

项目仓库里有 skill 说明 `app-release-flow` 的固化流程，脱离 DS Bot 后按下面步骤手动/让 AI 执行即可：

1. **门禁**：本轮独立验收通过、涉及安全面有安全评审 Go（No-Go 必须修后复评）、涉及 UI 已走查。
2. **发布准备**：
   - `package.json` 与 `package-lock.json`（顶层 + `packages[""]`）版本号改为 `X.Y.Z`（严格大于当前线上版本）。
   - 新建 `docs/release-notes-agent-vX.Y.Z.md` 和 `docs/release-checklist-agent-vX.Y.Z.md`（参照 v2.5.0 同名文件结构）。
   - 更新 `README.md`（顶部版本、新增更新小节、实测测试数字）与 `AGENTS.md`（测试数字、模块表、Key Patterns）。
3. **跑全 3.2 节七条测试**，全部 exit 0，记录各自实际计数（文档写实测数字）。
4. **打包**：`npm run dist`。若报 `EBUSY`（旧 `dist\win-unpacked\resources\app.asar` 被进程锁住）：**不要原地反复重试**，用临时 config 把输出指到 `%TEMP%\chat-in-one-vXX-dist`（`files` 里排除 `dist` 与 `dist-release*`），再复制三件产物到 `dist/`。
   - 三件产物：`dist/chat-in-one-Setup-X.Y.Z.exe`、`chat-in-one-Setup-X.Y.Z.exe.blockmap`、`latest.yml`。
   - 本地复核：`latest.yml` 的 `version`、`size`、`sha512` 与安装包一致（重算 SHA512 base64 比对），记录三件 SHA256。
5. **提交与推送**：
   - 先启动 FlClash 并等 `127.0.0.1:7890` 可连通（约 10–12 秒），执行 `git push origin master`，**推完立即关闭 FlClash**。
   - 若代理仍不通，可试 `git -c http.proxy= -c https.proxy= push origin master`。
6. **打 tag 并推送**：`git tag vX.Y.Z`、`git push origin vX.Y.Z`。
7. **GitHub Release**（`gh` CLI 已登录账号 `zhtdbobo`）：
   ```powershell
   gh release create vX.Y.Z --draft --title "vX.Y.Z" --notes-file docs/release-notes-agent-vX.Y.Z.md
   gh release upload vX.Y.Z "dist/chat-in-one-Setup-X.Y.Z.exe" "dist/chat-in-one-Setup-X.Y.Z.exe.blockmap" "dist/latest.yml"
   gh release edit vX.Y.Z --draft=false
   gh release view vX.Y.Z --json isDraft,assets,url
   ```
8. **分发渠道红线**：
   - 安装包**只上传 GitHub Release**。
   - **Gitee 只镜像代码与 tag**：不建 Gitee Release、不传安装包（`.github/workflows/sync-to-gitee.yml` 自动镜像）。
   - 客户端自动更新只用 `src/js/main/updater.js` 里的 gh-proxy.com 镜像 GitHub feed 与 GitHub 官方源，**绝不从 Gitee 下载**。
9. **收尾**：工作区保留 `release-notes-v1.2.5.md` 不动；更新项目交接文档；建议用户在旧版机器验证自动更新与首启。

## 7. 剩余待办与下一版候选

### 7.1 近期可做的收尾（小任务）

- **发布后人工验证**（v2.4.0 / v2.5.0 都未做真机升级验证）：在已安装旧版的机器验证自动更新到 v2.5.0 与首启；确认 Gitee 已同步 tag 与代码；保留旧版安装包与 `%APPDATA%\chat-in-one`（userData）备份用于回滚。
- **v2.5 低优先遗留**：
  - 工具卡「下载完整结果」按钮未接 IPC（无 IPC 时 disabled 仅 title 提示）→ 可加 trusted IPC `export-agent-tool-result` 用 `dialog.showSaveDialog` 导出 spill/完整结果。
  - 深度 2（孙 Agent）预算结算只有单测，无 Electron E2E。
  - v2.3.0/v2.4.0 二进制打开新版数据（回滚互读）未实测。
  - `agent-subagent-update` 节流事件只发事件不写 run JSONL（已拍板不做）。
  - 数字设置项原生 `min/max` 校验先于自定义中文提示（既有模式，U-11）。
- **v2.4 遗留低优先**：UI 走查 L-01..L-03 已清；安全建议除已修项外无阻断遗留。

### 7.2 v2.6 候选主题（未排期，开新版本前先定主题）

1. `web_search` 工具（搜索服务接入 + 权限/外发策略）
2. AGENTS 增强（多目录/嵌套 AGENTS.md、导入规则）
3. 上下文自动摘要压缩（v2.5 只做了观测，未做模型摘要压缩）
4. 原生协议适配器（`openai-responses` / `anthropic-messages` / Gemini；当前 `PROVIDER_PROTOCOLS` 只有 `openai-completions`）
5. OAuth 登录、插件体系、跨对话记忆
6. 外部 Codex / DSH 的 `standard` 档开放（卡点：Codex 在 `[windows] sandbox="elevated"` 下写命令被沙箱直接拒绝不发审批，见 `docs/agent-v2.2-standard-smoke-report.md`）
7. 产品宣传视频（本机有 `video-shotcraft` 技能目录 `C:\Users\Lenovo\.dsh\bot\workspace\plugins\video-shotcraft`，若卸载 DS Bot 后该目录被删则不可用）

开新版本建议沿用本项目的节奏：PRD（产品/人）→ 架构方案 → UI 规格 → 分阶段 A→B→C→D 实施（每阶段跑七条测试、提交推送）→ 独立验收 + 安全评审 + UI 走查 → 按第 6 节发布。

## 8. 卸载 DS Bot 前后的注意事项

- **代码安全**：chat-in-one 代码已全部推送到 GitHub `zhtdbobo/chat-in-one`（含 tag `v2.5.0`）。卸载 DS Bot 不会删除 `D:\Program\Compiler\GitFile\chat-in-one`。
- **本地未跟踪文件**：`chat-in-one/release-notes-v1.2.5.md` 只存在于本地、未提交 git；DS Bot 卸载不会删它，但清理文件夹时注意不要误删。
- **DS Bot 的群聊与 Bot 记忆**：都存在 `%USERPROFILE%\.dsh\` 下，卸载若清理该目录会一并丢失。我已在卸载前把群聊记录导出到 `D:\Program\Compiler\GitFile\ds-bot-chat-backup\`（含 `state.json.bak`）。
- **「京智办公」项目文件**：全部在 `D:\Program\Compiler\GitFile\jingzhi-office\`，不在 DS Bot 目录内，卸载不受影响；该项目交接见 `jingzhi-office\项目交接说明-独立版.md`。
- **REA 工具链（rea 7.2.0）**：是全局 npm 包 + 用户环境变量，**不属于 DS Bot**，卸载 DS Bot 后仍可用：
  - 启动脚本 `D:\Program\Web\nodejs\node_global\rea.cmd` / `rea.ps1` 已固定调用 Node 24.24.0（`D:\Program\Web\nodejs\node-v24.24.0-win-x64\node.exe`）。
  - 用户环境变量：`REA_JADX_MCP_JAR=D:\Program\Tools\rea\jadx-headless-mcp-0.8.0-all.jar`、`REA_APKTOOL_COMMAND=D:\Program\Android\apktool.cmd`。
  - REA 在 DSH 里的 MCP 注册写在 `C:\Users\Lenovo\.dsh\cordis.patch.yml`；若卸载 DS Bot 删了 `.dsh`，重装其他 MCP 客户端时可用 `rea setup --client <客户端> --skill` 重新注册。注意：`.dsh` 若被删，DS Bot 的配置也没了（这正是卸载的预期效果）。
