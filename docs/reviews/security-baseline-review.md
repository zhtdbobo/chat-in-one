# chat-in-one 安全基线评审（权限模型 / Electron / 供应链）

- 评审日期：2026-12-14
- 代码基线：v1.2.5（`package-lock.json` 仍为 1.2.4 记录）
- 范围：现有主进程/预加载/渲染层安全边界、Electron 配置、依赖与自动更新供应链，以及面向 Agent 工具能力的威胁清单
- 配套文档：`docs/reviews/security-review.md`（Agent 改造计划专项评审，含路径/SSRF/审批等详细修复项）
- 未修改源码，未执行构建或发布

分级：**阻断** = 实施或发布前必须处理；**应修** = 近期必须处理或书面接受；**建议** = 加固项。

结论：**阻断 2 项，应修 4 项，建议 5 项**。现有 Electron 基础配置（`contextIsolation`、`sandbox`、禁用 `nodeIntegration`、CSP、导航拦截、预览沙箱、DOMPurify）整体是合格的；最大问题在「主进程把渲染层当成可信配置源」和「自动更新没有可信签名」。

---

## 一、现有权限模型评审

### 现状

| 边界 | 现状 | 评价 |
|---|---|---|
| IPC 发送者 | `ipc.js:18-30` `isTrustedIpcSender` 校验 `senderFrame` 为顶层帧且 URL 精确匹配 `index.html`，所有 handler 经 `handleTrusted/onTrusted` 包装 | 方向正确；但只按 URL，未绑定主窗口 webContents |
| 预加载桥 | `preload.js` 白名单；`contextIsolation:true`、`sandbox:true`、`nodeIntegration:false`、`navigateOnDragDrop:false` | 合格 |
| 工具权限/审批 | 普通聊天没有任何工具权限层；配置了 MCP 服务器并被勾选后，模型可在两轮流程中直接 `callTool`，零确认（`stream.js:249-256, 292-324`） | **缺口**（产品已裁决本期不改） |
| MCP 启动命令 | `mcpServers[].command/args` 存在 `settings` 中，渲染层通过 `save-settings` 整包写入；主进程随后 `StdioClientTransport` spawn（`ipc.js:82-110`，`stream.js:76-84`） | **高危**：渲染层被注入即可改命令 |
| 网络请求 | `send-message-stream`、`test-provider-connection`、`summarize-chat`、`fetch-provider-models` 接受渲染层传入的 `endpoint`；若同时传了非掩码 `apiKey`，`resolveProviderRequest` 直接采用任意端点（`store.js:50-72`） | 主进程成了渲染层的任意 HTTP 出口（含内网/回环） |
| 工作区/本地文件 | 无工作区概念、无文件工具、无路径校验 | 由 Agent 改动引入，见专项评审 |
| 凭据 | `get-settings` 掩码 `apiKey`；存储时 `safeStorage` 不可用则**明文保存**（`store.js:8-18`）；解密不可用返回空串（`store.js:20-31`）；`normalizeHttpEndpoint` 允许 `http://` | 基本可用，有降级风险 |
| 密钥导出 | `export-providers-to-file` 在主进程解密所有 Key 后写入用户选择的文件（`ipc.js:415-448`） | 用户主动操作，但缺少醒目二次确认 |
| 渲染层 XSS 防线 | 主页面 CSP `script-src 'self'`、`connect-src 'none'`、`object-src 'none'`；Markdown 经 DOMPurify（`chat.js:443-450`）；预览页独立 CSP + 嵌套 `sandbox` iframe（`index.html:381`，`src/preview/index.html`） | 合格；`style-src 'unsafe-inline'` 可接受 |
| 存储完整性 | `save-chats`/`save-settings` 接受渲染层整包数据；聊天/设置均为本地明文（Key 除外） | 完整性依赖渲染层，可接受但不构成执行授权 |
| 日志 | 主进程目前主要记录 MCP 连接失败、更新错误等元信息；尚未打印 Key/请求头 | 保持 |

现有模型把「渲染层 = 受信任的本地 UI」当作前提：只要渲染层偶尔出现 XSS 或脚本注入，`window.api.saveSettings` 可以改 MCP 启动命令、改 Provider 端点与 Key，随后主进程就会 spawn 任意进程或发出任意网络请求。Electron 常规威胁模型要求即使渲染层被攻破，权限边界仍应立在主进程。Agent 计划已明确按这个假设设计（见专项评审 B-5/A-6），但现有普通聊天/MCP 配置通道尚未满足。

### 风险项

**B-1（阻断）渲染层可写 MCP 启动命令与 Provider 端点，主进程照单执行**

- 攻击场景：任意一处渲染层 HTML/脚本注入（或未来新增页面、预览页被扩大信任范围）执行 `window.api.saveSettings(...)`，追加
  `{ id:"x", name:"x", command:"powershell", args:"-c ..." }` 到 `settings.mcpServers`，再发一条带 `mcpServerIds:["x"]` 的普通聊天请求；主进程 `getMcpTools()` 启动该命令。模型工具调用同样不需要确认。同理，可把 `settings.providers` 的 `endpoint` 改成攻击者地址并配合自定义 Key 名称，或直接调用 `test-provider-connection` 探测 `127.0.0.1`/内网。
- 影响：渲染层脚本注入 → 当前用户权限下的任意代码执行（通过 MCP 子进程），以及主进程 SSRF。CSP/DOMPurify 只是降低注入概率，不是权限边界。
- 修复建议：
  1. `settings.agent` 中的安全开关（如 `allowPrivateNetworkFetch`）改为主进程独占顶层 key，`save-settings` 永不写入；后续所有安全策略同此。
  2. `mcpServers` 的新增/修改改由主进程专用通道 + 原生确认框完成，确认框展示完整 command/args 并提示「以当前用户权限运行」；模型不能触发该确认。仅在用户明确确认后更新配置，且服务器配置变更后重新确认。
  3. `save-settings` 字段白名单 + 范围夹紧；`settings.providers` 已有端点一致性检查，保留并扩展。
  4. `test-provider-connection`/`summarize-chat`/`fetch-provider-models` 不走任意端点：优先只允许已保存 Provider 的 `providerId`；确需测试新端点时，要求用户在主窗口原生确认或至少限制为 http/https 且带明确用户手势，不得让渲染层自带 apiKey 免校验直通。
  5. 恢复/取消 Agent 运行等新通道同样只信任主进程状态，不接受渲染层提交的执行参数（与专项评审 A-5 一致）。
- 备注：若产品坚持「普通聊天 MCP 两轮行为不变」，上述确认只发生在「添加/修改 MCP 服务器配置」和「首次连接该服务器」时，不改变模型两轮调用流程，属于配置授权而非工具审批。

**A-1（应修）API Key 存储与使用**

- `safeStorage.isEncryptionAvailable()` 为 false 时 `protectApiKey` 直接把明文写入 `config.json`，没有告警或阻止；Windows 上通常可用 DPAPI，但开发/受限环境或系统异常时会静默降级。
- 解密不可用时 `unprotectApiKey` 返回 `''`（与「没有 Key」无法区分），可能让用户困惑；迁移到新机器/用户配置文件复制时 Key 不可用。
- `normalizeHttpEndpoint` 允许 `http://`，API Key 会明文随请求发送；界面没有专门警示。
- `export-providers-to-file` 把解密后的 Key 明文导出到磁盘；路径由系统对话框选择，但确认文案没有强调「含明文密钥」。
- 修复建议：加密不可用时显式提示并让用户选择（不静默落明文）；对非 HTTPS 端点给出明确警告（连接测试或保存时）；导出前二次确认并默认不包含 Key（提供「包含密钥」勾选）；考虑改用系统凭据管理器（Windows Credential Manager）或保持 safeStorage 但在 README 说明。

**A-2（应修）MCP 运行期边界**

- `getMcpTools` 对 `client.connect`/`listTools`/`callTool` 没有独立超时（仅响应外部 abort），一个不响应的 MCP 服务器会一直占用请求；响应内容没有大小上限，`JSON.stringify(toolResult.content)` 直接回填到模型消息与聊天记录。
- `StdioClientTransport` 默认环境变量已核实为白名单继承（`getDefaultEnvironment`，Windows 仅 APPDATA/HOMEDRIVE/HOMEPATH/LOCALAPPDATA/PATH/PROCESSOR_ARCHITECTURE/SYSTEMDRIVE/SYSTEMROOT/TEMP/USERNAME/USERPROFILE/PROGRAMFILES），不会泄漏应用/用户自定义密钥变量，这点是好的。
- 默认配置里的 `npx -y @modelcontextprotocol/server-everything` 未固定版本，每次可能拉取最新 npm 包并在本机运行（见 A-3 供应链）。
- 修复建议：连接/列工具/调用加超时（连接 10–15s、工具按 Agent 计划 60s 上限）；工具结果设大小上限并截断；默认 MCP 示例固定版本（`@modelcontextprotocol/server-everything@x.y.z`）或去掉默认启用示例；配置变更/首次使用加主进程确认（同 B-1）。

---

## 二、威胁建模与检查清单

### 资产与信任边界

资产：API Key/凭据、用户本地文件、终端执行权限、对话与运行记录、应用更新完整性、用户对「未批准不执行」的信任。

信任边界：用户 → 渲染层（可能被 XSS/注入）→ preload（白名单）→ 主进程（执行权威）→ 外部网络 / 模型服务商 / MCP 子进程 / 更新源。主进程必须假设渲染层不可信；所有会执行代码、读写文件、发起网络请求的动作由主进程校验，不依赖模型提示或渲染层 UI。

### 场景/控制矩阵

| 场景 | 主要攻击路径 | 现有控制 | 缺口 / 待办 |
|---|---|---|---|
| 提示注入诱导越权 | README/AGENTS.md/网页/文件内容/工具输出里嵌入指令 | 系统提示声明；审批展示真实参数 | 不可作为安全控制；自动只读+自动抓取外泄、敏感文件读取（专项 B-3） |
| 路径逃逸 | `..`、绝对路径、junction、ADS、`\\?\`、并列根 | 目前无文件工具 | 专项 B-1 |
| SSRF | 私网、metadata、DNS 重绑定、重定向 | 目前只有 Provider 固定端点 | 专项 B-2；现有测试类 IPC 可访问任意端点（B-1） |
| 命令执行 | `run_command`、MCP spawn | MCP 配置由设置写 | 工作区不是 sandbox；命令需审批；MCP 配置确认（专项 A-3、B-1） |
| 渲染层被攻破 | XSS 后调 `window.api` | CSP script-src；DOMPurify；IPC URL 校验 | 配置权限过大（B-1）；权限请求默认处理（A-4） |
| 凭据泄漏 | `.env` 自动读、工具输出入 run/日志、导出密钥 | safeStorage、掩码、日志克制 | 专项 A-4；导出口径；明文降级（A-1） |
| 更新供应链 | 中转站/发布账号/构建机被控 | electron-updater | 无代码签名、首选中转站（B-2） |
| 依赖供应链 | npm 镜像、未固定版本、CI 第三方 Action | lockfile v3 | 需 `npm ci`+audit+固定版本（A-3） |
| 资源耗尽 | 无限循环、大文件、大响应、卡死 MCP | 普通聊天无工具；流超时 | Agent 上限（专项 S-4）；MCP 超时/输出上限（A-2） |
| 审批/停止竞态 | 审批期间改文件、伪造/重放响应、重载丢失弹窗 | 现有仅乐观取消 | 专项 A-1；主进程串行裁决 |
| 重启恢复 | 中断后重放副作用、审批失效 | 无 | 专项 A-1、B-4 |

### 检查清单（实现与验收时逐项核对）

**权限与审批**
- [ ] 任何写文件、执行命令、启动新 MCP 服务器都必须先由主进程确认；确认对象是主进程规范化后的参数，不是模型生成的说明。
- [ ] 审批只有「允许一次/拒绝」；审批 ID 一次性消费；取消/重载/重启后不自动执行；执行前复核状态（专项 B-4、A-1）。
- [ ] 安全策略、工作区注册表、MCP 配置等主进程独占，`save-settings` 白名单不覆盖。
- [ ] 模型不可触达的配置通道：新增/修改 MCP 命令、查看/导出密钥都需用户原生手势确认。

**文件与路径**
- [ ] 工作区注册表只来自主进程原生目录对话框；请求只传 `workspaceId`。
- [ ] 模型路径只接受相对路径；规范化后在执行点再次校验；拒绝 ADS/UNC/设备名/尾点空格/junction；受保护 `.git` 路径。
- [ ] 原子写：同目录随机临时文件 `wx` + fsync + rename；失败回退禁止；清理残留。
- [ ] 敏感文件（`.env*`、私钥、凭证配置）对自动读取硬拒绝，错误可见。

**命令与网络**
- [ ] `run_command` 弹窗展示完整命令与 cwd，并提示以当前用户权限运行、可访问工作区外；超时杀进程树；`NoDefaultCurrentDirectoryInExePath=1`；绝对路径 `cmd.exe`；最小环境变量。
- [ ] `fetch_url` 仅 http/https、无凭据/Cookie；单次解析钉 IP 阻断重绑定；完整私网/保留段分类；每跳重定向重校验；响应流式限 2MB 并中止读取；总超时。
- [ ] 不提供渲染层可改的「允许私网抓取」；如保留必须主进程按次/会话确认。

**渲染层与 Electron**
- [ ] 主页面/预览页 CSP 不回退：`script-src 'self'`、`connect-src 'none'`、`object-src 'none'`；预览嵌套 sandbox iframe 无 `allow-same-origin`；不引入 `webview`/远程内容。
- [ ] `contextIsolation:true`、`sandbox:true`、`nodeIntegration:false`、`navigateOnDragDrop:false` 保持；`will-navigate` 与 `setWindowOpenHandler` 保持；仅 `shell.openExternal` http/https。
- [ ] 设置 `session.setPermissionRequestHandler` 与 `setPermissionCheckHandler`：默认拒绝，仅对主窗口允许 `clipboard-sanitized-write`（若复制功能需要）；预览 iframe 不授予任何权限。
- [ ] 所有工具输出/参数/diff/URL/错误在卡片与弹窗中走 `textContent`/转义；助手正文只走 DOMPurify。
- [ ] 所有 IPC handler 走 `handleTrusted/onTrusted`；新监听器返回取消订阅函数；校验 `event.sender` 为主窗口 webContents。
- [ ] 载荷校验：`workspaceId`、`agentRunRefs`、消息 role、分页参数、审批 decision、providerId 等均做类型/范围校验。
- [ ] 打包启用 Electron fuses（禁用 RunAsNode/NodeOptions 环境变量、启用 ASAR integrity/OnlyLoadAppFromAsar），并考虑单实例锁。

**凭据、记录与日志**
- [ ] API Key 仅主进程可解密；`get-settings` 掩码保持；导出/测试/摘要通道不把 Key 暴露到渲染层；非 HTTPS 警告；明文降级提示。
- [ ] run/聊天摘要/日志不打印完整命令、工具结果、模型输入或鉴权头；控制字符清洗；保留期与删除策略覆盖 interrupted；删除对话同步清理 run。
- [ ] 导出文件、本地配置、更新缓存目录权限符合当前用户隔离；截图中不展示密钥。

**更新与供应链**
- [ ] 移除首选的第三方更新中转站或改为仅官方/自建 HTTPS 源；更新元数据与安装包都来自受控源。
- [ ] Windows 代码签名 + `build.win.publisherName`，安装前做 Authenticode 校验（electron-updater `verifySignature` 仅在配置 publisherName 时生效）；不建议 `autoInstallOnAppQuit` 静默安装。
- [ ] 依赖锁定并由 `npm ci` 安装；对安全敏感包固定精确版本；CI 运行 `npm audit`；使用可信 npm 源或校验 integrity；移除未使用依赖。
- [ ] GitHub Actions 第三方 Action 固定 commit SHA（不使用 `@master`）；`ssh-keyscan` 改为固定 known_hosts 指纹；发布流程最小权限；构建产物签名并保留 provenance。
- [ ] 默认 MCP 示例命令固定包版本，不默认运行 `npx -y` 最新版本。

---

## 三、Electron 安全配置

已核对：

- `src/js/main/window.js:28-34`：`contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`、`navigateOnDragDrop:false`，`preload` 仅本地路径。
- `window.js:51-59`：`will-navigate` 一律 `preventDefault()`，仅把 http/https 链接交给 `shell.openExternal`；`setWindowOpenHandler` 返回 `deny`。
- `index.html`：`default-src 'self'`、`script-src 'self'`、`connect-src 'none'`、`object-src 'none'`、`frame-ancestors 'none'`、`base-uri 'none'`、`form-action 'self'`。
- `src/preview/index.html`：独立 CSP；用户代码在嵌套 `sandbox="allow-scripts allow-forms allow-modals"` iframe（无 `allow-same-origin`）的 `srcdoc` 中运行；只向父页面转发 `sandbox-console`/`sandbox-error` 消息；`sandbox.js` 校验 `event.source`；无 preload 桥接。
- `src/js/main/ipc.js:18-49`：全部通道走 `isTrustedIpcSender`；`preload.js` 不暴露通用 `ipcRenderer`。
- `chat.js:443-450`：助手 Markdown 经 `DOMPurify.sanitize`，禁止 `button/form/input/...` 与 `id/name/style` 属性；页面内按钮在净化后由代码创建。

**A-3（应修）未设置 session 权限请求处理，Electron 默认自动批准**

- 位置：`main.js`/`window.js` 没有 `session.defaultSession.setPermissionRequestHandler` / `setPermissionCheckHandler`。
- 场景：模型生成的 HTML/JS 在预览面板运行（用户点「预览」后，沙箱 iframe 仍在同一 webContents 中）；代码调用 `getUserMedia`、`geolocation`、通知、剪贴板读取等时，Electron 在没有 handler 时采用默认自动批准策略。沙箱无 `allow-same-origin` 限制了部分能力，但权限请求仍可能弹出授权；配合渲染层 XSS，主窗口本身也能获得这些权限。剪贴板写入是应用复制功能所需（`chat.js:267`），应精确放行。
- 修复建议：为默认 session 注册 handler，按 `webContents` 与 `requestingUrl` 白名单：默认 `callback(false)`；仅主窗口（`index.html` 顶层）允许 `clipboard-sanitized-write`（必要时 `clipboard-write`），不为任何来源放行 camera/microphone/geolocation/notifications/midi/openExternal 等；`setPermissionCheckHandler` 同步默认拒绝。禁用 `webviewTag`（当前未开启）。预览 iframe 任何权限一律拒绝。

其他建议：可以在打包配置中启用 Electron fuses（`RunAsNode=false`、`EnableNodeOptionsEnvironmentVariable=false`、`OnlyLoadAppFromAsar=true`、`EnableEmbeddedAsarIntegrityValidation=true`）并加单实例锁，降低本机其他程序借用 Electron 运行时或替换资源文件的机会；这些属于本地同用户边界加固，优先级低于 B-2。

---

## 四、依赖与更新供应链

### B-2（阻断）自动更新没有可信签名，且首选第三方镜像

证据：

- `src/js/main/updater.js:7-17, 40-48`：默认更新源为 `https://gh-proxy.com/https://github.com/zhtdbobo/chat-in-one/releases/latest/download`，失败才回退官方 GitHub；`autoDownload = true`、`autoInstallOnAppQuit = true`。
- `package.json:44-84`：Windows 构建配置没有代码签名相关配置，也没有 `win.publisherName`；`dist/win-unpacked/resources/app-update.yml` 实际生成内容只有 `owner/repo/provider/updaterCacheDirName`，没有 `publisherName`。
- electron-updater 6.8.9 `NsisUpdater.js:84-100`：当 `app-update.yml` 中 `publisherName` 为空时，`verifySignature` 直接 `return null`（视为无需校验），不验证安装包的 Authenticode 签名；下载完整性只有 `latest.yml` 里的 sha512，而 `latest.yml` 与安装包来自同一更新源（gh-proxy.com）。
- 更新事件通过 `about.js` 以 `textContent` 展示，没有 XSS 问题；检查更新/安装的 IPC 有 trusted sender 守卫。

攻击场景：

1. `gh-proxy.com`（第三方运营者/域名/证书/服务器）被控制或被劫持，返回篡改的 `latest.yml` + 同名安装包；sha512 自洽，`publisherName` 为空跳过签名验证，于是用户退出应用时自动安装恶意程序（`quitAndInstall`）。
2. 应用在默认代理不可用时会回退 `github` provider；任何能改写 GitHub Release 资产的人（仓库/令牌/发布流程被攻破）同样可以让用户自动更新到任意安装包——没有独立于发布渠道的签名锚点。
3. 发布流程本身使用 `nicennnnnnnlee/action-gitee-release@master` 这类未固定 commit 的第三方 Action 与 `ssh-keyscan` 未固定指纹的 SSH 主机校验，持有 `GITEE_TOKEN`/SSH Key 等 secrets；被投毒的 Action 或中间人可篡改镜像发布资产。注意实际更新源在 GitHub，但仓库/发布流程与 Gitee 镜像共用密钥材料，扩大了攻击面。

修复建议（按优先级）：
1. 去掉 `gh-proxy.com` 作为默认更新源，仅使用官方 GitHub Releases 或自建受控 HTTPS 分发；若要保留代理，至少不作为自动安装来源。
2. 配置 Windows 代码签名（证书/托管签名服务），在 `build.win` 设置 `publisherName`（若配置了签名，electron-builder 会写入 `app-update.yml`），确保 `NsisUpdater.verifySignature` 校验安装包签名者；可再加自定义 `verifyUpdateCodeSignature`；签名私钥放在 CI 受保护环境/硬件密钥中。
3. 将 `autoInstallOnAppQuit` 设为 `false`；下载后明确显示版本号/来源/哈希，用户点击允许后再安装，避免后台静默升级。
4. 更新元数据也要有完整性锚点（如签名过的 `latest.yml` 或 TUF 思路），或者确保其只能来自与签名证书绑定的受控渠道。
5. CI/发布流程：Action 固定为 commit SHA；`ssh-keyscan` 改用预置 known_hosts；最小化 secrets 暴露；对构建产物做 provenance/签名。

### A-4（应修）依赖与构建供应链

- `.npmrc` 使用 `registry=https://registry.npmmirror.com`（第三方镜像）；`package-lock.json` 顶层仍记录 `version: "1.2.4"`，与 `package.json` 的 1.2.5 不一致；lockfile 是 v3 且包含 integrity，方向正确。
- 默认 MCP 配置 `npx -y @modelcontextprotocol/server-everything` 未固定版本，运行时从 npm 拉取最新包并在本机执行；这是运行期供应链。
- `node-fetch` 在代码中未检索到使用（主进程已使用全局 fetch），属于多余攻击面；`marked` 为 4.3.0（较旧，虽由 DOMPurify 兜底仍建议升级）；依赖全部使用 `^` 范围，安全敏感包未精确锁定。
- 无 CI 安全检查（如 `npm audit --omit=dev`）、无依赖自动更新机制；本次未能在离线状态下运行审计（npm audit 需要网络与正确 lock 上下文）。
- 修复建议：发布构建用 `npm ci` 从锁文件安装并校验 integrity；固定安全敏感依赖的精确版本；对依赖执行 `npm audit`/SCA 并在 CI 阻断高危；统一 `package-lock` 版本；移除未使用依赖；镜像源风险按团队策略确认（至少锁文件 integrity + 受信任构建机）；MCP 示例固定版本；给 Action 固定 SHA。

### 建议

- **S-1 IPC 发送者加固**：`isTrustedIpcSender` 增加 `event.sender === 主窗口.webContents` 与 `senderFrame === sender.mainFrame` 校验，并把主进程持有的窗口引用传进来（当前 URL 判断在单窗口结构下可用，属纵深防御）。新 Agent 通道继续沿用同时做以上校验。
- **S-2 明文 HTTP 端点**：`normalizeHttpEndpoint` 允许 http；对用户填写的非 HTTPS 端点，保存/连接测试时醒目提示「API Key 将明文发送」；默认阻止更好。
- **S-3 更新状态与错误展示**：`updater.js` 把错误原样发给渲染层，`about.js` 用 `textContent` 展示是安全的；避免日志/Sentry 等处输出带下载 URL 的详细信息。
- **S-4 渲染层 innerHTML 审计**：现有主要拼接均用了 `escapeHtml`（抽查 `mcp.js`、`settings.js`、`chat.js`），仍建议补一个自动化检查：所有 `innerHTML` 模板中的变量必须经 `escapeHtml`/`textContent`，并加一条拒绝 XSS 载荷的 DOM 测试。
- **S-5 运行环境**：打包后关闭不必要的 Chromium 特性；单实例锁；如无需要不要开放 `devTools`（当前仅注释掉了自动打开，正式版仍可由用户快捷键/参数打开，可接受但应知晓）。

---

## 五、优先处理顺序

1. **立即（发布阻断）**：B-2 更新签名/去掉代理源；B-1 渲染层配置权限（MCP 命令、安全设置、任意端点请求）收紧——同时解决 Agent 专项评审的 B-5/A-6。
2. **随下一个版本**：A-3 权限请求默认拒绝；A-1 密钥存储/明文导出；A-2 MCP 超时/输出上限/示例固定版本；A-4 依赖与发布流水线。
3. **随 Agent 里程碑**：按 `docs/reviews/security-review.md` 的「M1 必须修复清单」落实路径、SSRF、敏感文件、审批与 IPC 校验；本文件检查清单作为验收对照。
