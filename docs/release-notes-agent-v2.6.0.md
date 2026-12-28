# chat-in-one v2.6.0 发布说明

发布日期：2026-12-28 · 适用平台：Windows 10/11 x64 · 版本：v2.6.0（前序 v2.5.0）

v2.6.0 的主题是「内置专家角色与界面简洁化」：替换自定义「我的搭档」为开源 `agency-agents` 内置专家角色库（269 个角色、按需启用、提示词预览与一键在线更新）；设置/专家角色/关于改为 DSH 风格的居中弹窗并精简副标题；权限档位移到输入框下方；移除右上角按对话 MCP 选择器、MCP 改为对已启用服务器全局生效；外部引擎支持一键自动检测本机 Codex 与 DSH；同时修复了 fake-ip 网络下 `fetch_url` 不可用和打包版沙箱 helper `CS2001` 编译失败的问题。

## 更新内容

### 1. 内置专家角色库（`agency-agents`）

- **来源与许可**：角色提示词来自开源项目 [msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents)（MIT License，仓库内附带 LICENSE 文本 `src/data/agency-agents-LICENSE.txt`）。只收录 `divisions.json` 中 18 个正式分类下的 269 个角色（排除 `examples/`、`integrations/`、`strategy/` 等非角色文档）。
- **中文化标签**：269 个角色均内置中文角色名（`nameZh`）与中文一句话简介（`descZh`），同时保留英文原名与分类信息；角色 System Prompt 正文保持上游原文（英文为主，模型按用户语言回复）。
- **插件式「专家角色」页面**：左侧底部「我的搭档」入口替换为「专家角色」。卡片右上角为启用开关，支持关键词搜索、18 个中文分类筛选、全部/仅已启用/仅未启用筛选。初次使用默认启用 5 个常用研发角色（前端开发工程师、后端架构师、代码审查员、软件架构师、提示词工程师），其余 264 个未启用；启用状态存于主进程 store `agencyAgents.enabledIds`，重启保留，只增不改 `settings.agent` 字段。
- **角色选用与提示词链路**：顶栏右侧保留紧凑的角色下拉（只列出已启用角色 + 「默认对话」），切换后写入当前对话 `chat.skillId` 与 `state.activeSkillId` 并持久化；复用既有 `skill.prompt` System Prompt 发送链路。顶栏横排搭档胶囊栏不再显示。
- **提示词预览**：每张卡片「预览提示词」按钮打开只读预览弹窗（完整 System Prompt 等宽换行显示、标注字符数），支持「复制提示词」（剪贴板 API + fallback）、「启用并使用」（自动启用并应用到当前对话、关闭两层弹窗）。
- **一键在线更新与加速镜像**：页面右上「更新角色库」由主进程 Electron `net`（Chromium 网络栈，自动走系统代理）下载上游 zip，官方源 `codeload.github.com` 优先，失败自动回退加速镜像 `https://gh-proxy.com/https://github.com/msitarzewski/agency-agents/archive/refs/heads/main.zip`（与客户端自动更新同一镜像站）；走镜像成功时提示「经加速镜像拉取」。自研 ZIP 中央目录解压器支持 stored/deflate、拒绝 zip-slip 路径与超限 zip bomb；更新结果缓存于 `userData/agency-agents-catalog.json`（原子写入，重启/重装软件保留），失败保留当前可用库；在线更新态显示「恢复内置版本」按钮。上游已有角色按 ID 自动匹配中文标签，上游新增角色暂未映射中文时回退显示英文名称/简介。
- **移除自定义搭档管理**：删除旧「我的搭档」弹窗里的创建/编辑/删除 UI 与横排胶囊；旧本地 `settings.skills` 字段不删除、保留在存储中兼容；`getAllCompanions()` 等函数名保留兼容（现返回已启用的专家角色）。

### 2. DSH 风格弹窗与界面简洁化

- **配置页改为居中弹窗**：「设置」「专家角色」「关于」由全屏页改为居中圆角卡片（圆角、阴影、半透明模糊遮罩，不遮盖主侧边栏；「对话设置」原本即为居中弹窗）。支持点弹窗外部遮罩关闭、按 `Esc` 逐层关闭（预览 → 角色 → 设置，一次只关最上层）；保留 `aria-describedby` 等无障碍关联。
- **权限与 MCP 顶栏精简**：权限档位选择移入输入框底部工具行（`+` 右侧、模型选择器左侧）；顶栏不再显示权限下拉与 `MCP` 按钮。
- **删除重复与冗余副标题**：去掉「添加工作区」重复入口（只保留左侧「工作区」标题旁的顶部按钮，不再渲染底部 `add-workspace-row` 虚线行）；删除欢迎页「开启您的 AI 之旅…」副标题（未配置 API 时的设置引导保留）、输入框上方常驻权限灰条（元素保留 `hidden` 供 `aria-describedby` 读屏）、输入框 placeholder 括号内重复说明（现为「描述你要做的事…」）、底部 AI 免责声明行、选中角色后的大段提示词预览框。
- **顶栏后端徽章误触优化**：在未检测到任何已配置且可用的外部引擎时，`内置 Agent` 徽章为纯状态标签（鼠标不变手型 `cursor: default`，点击不再尝试切换或弹出「外部引擎未配置」提示）；存在已启用且可用的外部引擎后可点击切换，外部引擎状态下点击可切回内置 Agent。

### 3. MCP 全局生效（替代按对话勾选）

- **全局注入规则**：设置 → MCP 服务器 中已启用（`enabled !== false`）的服务器对所有内置对话自动生效——渲染层 `getEnabledMcpServerIds()` 在组装请求时自动携带这些服务器 ID（无启用项时不携带 `mcpServerIds` 字段），`chat.mcpServerIds` 旧字段不再决定界面发送的 MCP 范围。
- **安全属性不变**：MCP 工具权限仍为 `permission: 'ask'`，即使在 `full-auto`（全自动）档下每次调用也仍弹审批；stdio MCP 本地命令仍以用户权限运行（设置页保存/启用/测试均需原生确认，提示不经沙箱）；凭据仍走主进程 safeStorage + `${credential:NAME}` 引用。主进程 `mcpServerIds` IPC 契约未变（显式传入时仍做已配置子集校验与 `enabled` 过滤，`noTools` 时忽略，未传不接通）——直接 IPC 调用方行为不变。
- **外部引擎**：不注入本客户端的全局 MCP、技能或子 Agent（由外部引擎自行管理自身工具与权限）。

### 4. 外部引擎自动检测本机 Codex / DSH

- **一键自动检测**：设置 → 外部引擎 新增「自动检测本机引擎」按钮（IPC `detect-external-engines`，`handleTrusted` 校验发送者）。扫描系统 `PATH`（`PATHEXT`）与常见安装位置：Codex 支持 npm 全局目录（含自定义 `npm_config_prefix` / 环境 `PATH` 中的自定义 global 目录）、WinGet Links、`.local/bin`、`%LOCALAPPDATA%\Programs\OpenAI\Codex` 等；DSH 支持桌面版 `resources/runtime/cli/bin/dsh.cmd` 常见路径。
- **只读版本校验、不自动启用**：仅对用户点击触发检测到的候选可执行文件运行 `--version`（超时上限，不启会话），达到版本基线（Codex ≥ `0.147.0`，DSH ≥ `0.3.0-rc.2`）才写入主进程设置 `executablePath` 并清理探活缓存；**不会自动勾选启用**，需用户手动勾选「启用该外部引擎」（也可先点「测试连接」）。未配置或禁用的外部引擎路径永不自动 spawn（延续 R5 边界）。
- **路径不泄露**：返回渲染层的结果仅含白名单字段（`ok/backendId/id/name/found/source/configured/available/version/minVersion/enabled/reason`），**绝不包含可执行文件完整路径**（有单测断言序列化 JSON 不含临时目录路径）；界面只显示「来源：系统 PATH / 常见安装目录」。`findOnPath` 在 Windows 优先小写扩展名规范化返回路径。

### 5. `fetch_url` fake-ip 适配与拦截提示优化

- **fake-ip 自动回退系统代理**：当域名经本机 DNS 解析到 `198.18.0.0/15`（Clash/mihomo 等代理 fake-ip 网段）被 SSRF 拦截时，自动回退走系统 HTTP 代理（读取 `HTTPS_PROXY`/`https_proxy` 或 Windows HKCU `ProxyEnable`/`ProxyServer`，支持 `http=`/`https=` 分段格式，缓存 30s；可通过代码设置 `fetchProxyUrl` 覆盖或 `fetchSystemProxyFallback:false` 关闭）建立 HTTP `CONNECT` 隧道，域名由代理端解析，TLS 证书仍校验目标主机名；后续同次抓取的重定向继续沿用该代理通道。
- **严格安全边界**：回环解析（`127.*`/`::1`/`localhost`）与字面量私网/保留 IP URL **绝不回退走代理**，仍直接拒绝（防止代理绕过内网/本机 SSRF）。`web.js` 对回环（hosts 映射提示）与 `198.18.x`（fake-ip 过滤提示）分别返回带排查建议的错误文案，减少模型盲目重试。

### 6. Windows 沙箱 helper 打包与编码修复

- **打包后 `CS2001` 修复**：`package.json` 新增 `asarUnpack: ["src/js/main/agent/sandbox/helper/*.cs"]` 将 `.cs` 源码解包到真实磁盘；同时 `compileHelper()` 在编译前通过主进程 `fs` 读取源码字节、写入 `helperDir()` 下的临时 `.cs` 文件并传给 `csc.exe`（不再把 `app.asar` 内部路径交给外部 `csc.exe`），编译后清理临时源码文件。完整性清单仍记录规范源文件的 `sourceSha256` 与编译产物的 sha256/size，原有防篡改重编译测试全部通过。
- **GBK 乱码修复**：`csc` 参数加 `/utf8output`；子进程输出改为收集 `Buffer`（避免多字节字符跨 chunk 被截断），解码按 UTF-8（strict）→ GBK → UTF-8 兜底，中文编译报错不再显示乱码。沙箱仍为 Windows 受限令牌 + Low IL + ACL（`enforcement:'partial'`，仅限制工作区写入，读取与网络不受限）。

## 移除与废弃的功能

- 移除自定义搭档「创建 / 编辑 / 删除」管理界面、横排搭档胶囊栏与按对话右上角 MCP 选择器（DOM 节点 `#agent-mcp-control` 已移除）。
- 移除侧边栏底部重复的 `add-workspace-row` 按钮、`agent-mcp-menu` 等关联 DOM；相关死 CSS 类保留不影响运行。

## 兼容与旧数据

- `package.json` 版本 `2.5.0` → `2.6.0`（`package-lock.json` 同步 2.6.0）；`schemaVersion` 保持 2，不迁移、不删除旧字段。
- 旧聊天里的 `skillId`（如旧 `f-1`~`f-14`）在新 `getAllCompanions()` 中找不到匹配项时自动回退使用默认系统提示词，可重新从角色下拉选用新专家角色。
- 旧 `chat.mcpServerIds` 字段保留但不再影响 UI 发送；主进程删除/禁用 MCP 服务器时仍会清理这些旧引用。旧导出导入规则不变（导入剥离 `mcpServerIds`/`permissionMode`/`workspaceSkipped`）。
- 用户历史对话、API Key（safeStorage）、服务商配置、权限档确认机制均不变；本版包含此前的 `fetch_url` fake-ip 代理回退与沙箱 asar 修复（2.5.1–2.5.3 本地中间迭代已并入此正式版）。

## 已知限制与安全提示

- 角色 System Prompt 正文来自上游英文原文；上游后续新增的少量角色若尚无中文映射条目会暂时显示英文名称/简介（会随 `agency-agents-zh.json` 后续补译完善）。在线更新下载的是第三方/官方 zip 文本（不执行其中脚本），已做结构/ZIP 大小与路径校验，提示词仍属模型指令内容，请自行甄别来源。
- 外部引擎（Codex CLI / DSH ACP）当前仍只开放 `readonly` 只读档（权限下拉置灰），不支持断点续跑；自动检测通过 `--version` 的版本基线不代表所有外部工作流已全面兼容。
- Windows 命令沙箱仍只限制工作区写入（`enforcement:'partial'`），不隔离文件读取与网络；开启「全自动」前请阅读横幅说明。
- 安装包沿用 electron-builder 本地签名（非商业 EV 代码签名），Windows SmartScreen 可能提示未知发布者。
- Gitee 仍只镜像代码与 tag（不建 Gitee Release、不上传安装包）；客户端自动更新只走 `gh-proxy.com` 镜像的 GitHub feed 与 GitHub 官方源。

## 验证命令与结果（2026-12-28 实跑，均清除 `ELECTRON_RUN_AS_NODE`）

| 命令 | 结果 |
| --- | --- |
| `npx jest --ci --runInBand --no-coverage` | ✅ 80 suites / 1106 tests 全部通过（exit 0） |
| `npm run test:electron` | ✅ 73 checks passed（exit 0） |
| `npm run test:agency`（`test/electron/agency-agents-smoke.cjs`，新增） | ✅ 10 checks passed（exit 0） |
| `npm run test:agent-only` | ✅ 27 checks passed，`failures: []`（exit 0；其中按对话 MCP 选择器用例更新为全局 MCP 断言、添加工作区改断言单一顶部入口） |
| `npm run test:agent` | ✅ `passed: true`、`notImplemented: false`、`failed: false`（exit 0；`a4:mcp-chat-selection` 更新为全局 MCP 断言） |
| `npm run test:subagent` | ✅ `passed: true`（exit 0） |
| `npm run test:external` | ✅ 13 checks passed，`failures: []`（exit 0；外部模式下 MCP 选择器断言改为 DOM 不存在） |
| `npm run test:stress` | ✅ long-text 7 + agent-stress 1 通过（exit 0） |

另实跑本机真实外部引擎自动检测：Codex CLI `0.147.0`（source `path`）与 DSH `0.4.0-rc.1`（source `install`）均一次检出且返回字段无路径；本机真实 GitHub zip 在线更新返回 269 角色成功；`gh-proxy.com` 加速源 zip 亦验证可解析 269 角色。

## 安装说明

1. 下载 Release 中的 `chat-in-one-Setup-2.6.0.exe` 安装即可（也可在旧版「关于 → 检查更新」中通过自动更新升级）。
2. 安装包 SHA256（详见 Release 说明与 `latest.yml`）：
   - `chat-in-one-Setup-2.6.0.exe`：`b0425b45bd22155beff8e0bfa5c18bfe76e0c544abc1f27c270b0f5e67caa260`（117,320,882 字节）
   - `chat-in-one-Setup-2.6.0.exe.blockmap`：`c8c7d569ada8c1a042f9ad6c9d89c157030dbb2310b0a8387dab45db1fd97a0d`（122,622 字节）
   - `latest.yml`：`e9e8acfae3d168c8d38d56f6991e0ccd088b7337599452c4c898cacec4682b79`（351 字节）
