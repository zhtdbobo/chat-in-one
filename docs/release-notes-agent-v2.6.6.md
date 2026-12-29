# chat-in-one v2.6.6 发布说明

发布日期：2026-12-29 · 适用平台：Windows 10/11 x64 · 版本：v2.6.6（前序 v2.6.0）

v2.6.6 的主题是「对齐 DSH / Codex 的执行与审批体验」：默认取消主任务 20 步上限（0 = 不限步数），大幅减少审批弹窗（只读命令自动执行 + 本次对话不再询问 + 切对话保留权限档）；新增 DSH 风格会话统计栏与子智能体独立设置页和一键开关；工作区侧边栏、导入导出与「关于」按 DSH/Codex 习惯重新归位；输入框支持直接拖入/粘贴本地文件、图片与路径并自动配图标；执行过程瘦身、思考块默认折叠成一行摘要；修复模型元数据误报「不支持工具」黄条与 DSH ACP 外部引擎默认模型缺 Key 的问题；检查更新改为 gh-proxy 镜像 `latest.yml` 秒级预检，修掉超时回退失效的卡死问题。本地中间迭代（2.6.1–2.6.5）已一并合入本正式版。

## 更新内容

### 1. 主循环默认不限步数（对齐 DSH / Codex）

- **默认 `settings.agent.maxSteps` 由 `20` 改为 `0`（0 = 不限步数）**：主循环不再在第 20 步强制跳过工具并以 `max_steps` 叫停，而是一直执行到模型自己输出最终回答、手动点停止或出错为止（与 DSH、Codex 主循环行为一致）。
- **配置范围 `0–500`**：「设置 → 常规设置 → 最大步数」支持 `0–500`（标签与提示同步说明 `0 = 不限`），主进程 `save-settings` 与 `loop.js` 均接受 `0`；填正整数仍按固定上限在 `step === maxSteps` 处停止并给出「继续」引导。
- **状态与记录适配**：无上限时状态行显示 `步骤 N`（不再拼 `/20`），`run-header.maxSteps` 正确保留 `0`；旧配置里显式保存的 `20` 保持为显式上限（可通过设置改为 `0`）。

### 2. 审批体验优化：减少无谓弹窗（保留安全底线）

- **纯只读命令在标准档自动执行**：`run_command` 内置保守白名单（`Get-Date`、`dir`/`ls`、`Get-Content`/`cat`/`type`、`pwd`、`whoami`、`ipconfig [/all]`、`git status/log/diff/show/...` 等）且不含管道 `|`、重定向 `>`/`<`、串联 `;`/`&`、变量/子命令展开 `$` 等拼接字符时，在 `standard`/`full-auto` 档直接在工作区沙箱内执行，写 `approval-decision{decision:'auto_readonly', by:'policy'}` 审计记录，不弹窗。`git diff --output=`、`ipconfig /flushdns`、裸 `date` 等变体被排除。
- **审批卡片新增「本次对话不再询问」**：内置非外部引擎审批卡片提供「拒绝 / 本次对话不再询问 / 允许一次」三个按钮。点击中间按钮通过 `remember: true` 触发主进程按 `chatId` 隔离的内存 `approvalMemory`，本会话内本对话后续同类工具（含 MCP 工具、`run_command`、写文件、`subagent` 委派）不再重复弹窗；**不跨对话共享、不写磁盘、窗口重载/重启/删除对话/移除工作区后清空**；决策词汇仍严格为 `allow_once`/`deny`（`allow_session` 依然拒绝）。
- **切换对话不再悄悄退回标准档**：各对话在会话内各自保留自己的权限档（`full-auto` 切走再切回仍保留本对话档位，其它对话不受影响、互不串台）；手动降档、工作区变更/移除、窗口重载/重启仍清空 `full-auto` 授权并回 `standard`。`save-chats` 仍剥离 `permissionMode`，不把全自动权限落盘；开启 `full-auto` 仍需原生确认 + 工作区绑定一次性令牌。
- **保留的边界**：`readonly` 档白名单拒绝逻辑最优先，任何会话记忆都不能绕过；`full-auto` 自动放行仍只限 3 个内置变更工具（`auto_full` 语义与 MCP 默认询问不变）；`subagent` 在 `full-auto` 下仍不因 AC-7 自动放行（用户显式点「本次对话不再询问」才免重复委派弹窗）；子 Agent 子运行权限仍收紧至 `≤ standard`。

### 3. DSH 风格会话统计栏 + 详情弹层

- 输入框下方新增胶囊统计栏：`轮数 步数 · 输出速度 tok/s ｜ Token 总量  缓存命中率  上下文%`，点击（或 Enter）打开「会话统计」弹层。
- 弹层展示：模型用时、工具调用用时、首 token 平均延迟（TTFT）、输出速度（TPS）、Token 用量（总量/输出量）、缓存命中率、上下文占用与子智能体调用数；旧消息使用已有耗时/用量字段回填兼容。
- 数据链路：`loop.js` 记录每步 `modelDurationMs` 与 `firstTokenLatency`（写入 `assistant` JSONL 与 `stepSummary`），`session.js` 汇总为 `message.agent.stats` 并读取 `context-budget` 最近百分比，渲染端 `src/js/sessionStats.js`（纯计算 + 界面 UMD 模块）聚合多轮会话统计。

### 4. 子智能体独立设置页 + 输入框一键开关

- 设置左侧新增「子智能体」标签页（从常规设置迁移，6 个既有字段与 ID 全部保留）：启用开关、同时运行并发数（1–4）、单次任务累计创建上限（1–8）、深度上限、步数上限、工具调用预算。
- 输入框「权限」旁新增 `子智能体 开/关` 快捷按钮：一键开关并立即保存设置（外部引擎对话下置灰提示由外部引擎自行管理），悬停显示当前并发/累计数量上限。

### 5. 侧边栏 DSH 化 + 设置页归位与结构修复

- **工作区顶栏**：改为「工作区」标题旁紧凑的文件夹图标小按钮与 `▾` 下拉（`添加本地文件夹（新建对话）`、`当前对话加入别的文件夹`、`选择已有工作区…`、`使用默认工作区`）；修复下拉菜单左缘溢出窗口被裁切的问题。
- **精简侧边栏与顶栏**：移除侧边栏「导出 / 导入」按钮和底部「关于」按钮；隐藏右上角「默认工作区」chip（顶栏 `内置 Agent` 状态徽章保留）。
- **导入导出移入设置**：「设置 → 常规设置 → 对话数据（导入与导出）」提供带边框按钮：导出全部对话、选择对话导出（关闭设置进入勾选导出模式）、导入对话文件，复用原逻辑。
- **关于移入设置标签页**：左侧新增「关于」标签，含版本号、检查更新、安装更新按钮与 GitHub/反馈链接；启动与每次点标签时自动刷新真实版本号，`onUpdateStatus` 在启动时全局订阅一次（修复直接从标签页进「关于」不显示版本号、检查更新状态不刷新的问题）。
- **根治设置页嵌套 DOM 缺陷**：补齐 `#tab-general` 缺失的闭合 `</div>`——此前「技能 / 模型服务商 / MCP / 外部引擎 / 关于」全部嵌套在 `tab-general` 内部，切走常规设置会一并被隐藏；现在 7 个标签页平级独立显示，切换标签自动重置滚动位置。

### 6. 输入框本地文件 / 图片 / 路径芯片

- 支持把本地文件、文件夹、图片直接拖入输入框、剪贴板粘贴文件/图片/本地路径文本，或点输入框 `+` 菜单的「本地路径」输入路径。
- 主进程 `resolve-local-path-info`（`handleTrusted`，仅 stat 元数据）与 `webUtils.getPathForFile` 解析真实路径与类型，在输入框上方渲染带自动图标的芯片（文件夹黄、图片蓝、PDF 红、代码绿、压缩包/文档/通用文件各配色）；无真实路径的剪贴板图片回退为原 base64 附件。
- 发送时把芯片路径以「本地路径」列表附加进消息内容并清空芯片；切对话与发送后同步清理。

### 7. 执行过程瘦身、思考默认折叠与提示修复

- **执行过程轻量化**：去掉厚边框卡片，改为简洁无框工具行（隐藏「自动执行」徽标、弱化 token/状态胶囊字样）；重复的底部「运行记录」卡收进执行过程内部成为一行紧凑入口「运行详情」（完整记录与诊断仍保留）。
- **思考过程默认折叠成一行摘要**：`思考过程` 标题 + 单行预览文字，点击展开查看完整思考记录（实时与历史渲染一致，完整内容全部保留）。
- **误报黄条修复**：模型元数据 `capabilities.tools === false` 预检提示改为仅在「运行完成且全程 0 次工具调用」时才发 `model_tools_maybe_unsupported`，实际调用了工具绝不再弹误报（修复部分网关中模型误标 `tools:false` 每次运行都弹黄条的问题）。
- **错误卡片文本干净化**：错误卡增加 `data-error-message`，状态栏读取该字段而非整卡 `textContent`，不再出现 `external_rpc_errorexternal_rpc_error...` 粘连文本。

### 8. DSH ACP 外部引擎模型自动选择与更新检查大提速

- **DSH ACP 自动用已配置/已登录账号模型**：新增 `src/js/main/agent/external/acpModelSelect.js`，解析 ACP `model` config options 扁平列表、读取 DSH profile 配置默认模型（`~/.dsh/profiles/desktop/cordis.patch.yml` 的 `agent-default-model`）；`session/new` 后自动 `session/set_config_option`：优先 DSH 配置默认模型（若可用），否则在默认硬编码 `deepseek-official`（缺 API Key）时切到已登录账号通道 `deepseek-account`；遇到缺 API Key 错误时自动按候选账号模型重试，并透传 RPC 真实错误文本。实测本机真实 `dsh --profile acp` 自动切到 `DeepSeek-V4.1-Flash` 并返回正常结果。
- **检查更新改为镜像秒级预检**（`src/js/main/updater.js`）：
  - 默认 `gh-proxy.com` 镜像优先（无代理用户直接可用），先用原生 `fetch` 拉 `latest.yml`（带防缓存参数，单源 5 秒真实 `AbortSignal` 中止）；当前已最新时直接秒回「当前已是最新版本」，不走 `electron-updater` 网络路径。
  - 回退源改为 GitHub 发布页 `generic` 直链 `latest.yml`（不再用 `github` provider 拉 `releases.atom`/多次请求，避开 `api.github.com` 限流）。
  - 修复 `electron-updater` 的关键缺陷：`setFeedURL()` 不会清空卡住的 `checkForUpdatesPromise`、且 Electron `net.request` 不触发 `socket` 超时事件——原逻辑超时后回退源拿到的是同一个卡死 Promise，白等 15+15 秒并报超时。现在每次尝试前清掉 `checkForUpdatesPromise`、超时时清理并屏蔽过期事件，且不再 `await downloadPromise` 阻塞到安装包下完才结束检查（下载在后台继续，进度事件照常推送）；并发点击去重共用同一检查 Promise。实测镜像预检从卡死/30 秒降到约 1 秒出结果。

## 移除与废弃的功能

- 移除侧边栏顶部「导出 / 导入」两个按钮、底部「关于」按钮与顶栏 `#agent-workspace-chip` 的可见显示（DOM/逻辑兼容保留）。
- 不再使用 `electron-updater` 的 `github` provider 作为回退 feed（保留 `UPDATE_FEEDS.github` 键名，改为 `generic` 直链）。

## 兼容与旧数据

- `package.json` 版本 `2.6.0` → `2.6.6`（`package-lock.json` 顶层与 `packages[""]` 同步）；`schemaVersion` 保持 2，不删除旧字段。
- 权限档不落盘（`save-chats`/`get-chats` 继续剥离 `permissionMode`），会话审批记忆只在内存；重启后自动恢复为各对话默认 `standard`。
- 消息新增 `agent.stats` 为增量可选字段，旧消息无该字段时统计栏按 `steps`/`usage`/`totalDurationMs`/`firstTokenLatency` 自动回填；导出/导入规则不变。
- 新增 `get-app-version`、`resolve-local-path-info` 等既有 `handleTrusted` 通道内字段与 preload `getFilePath`/`resolveLocalPathInfo`，`contextIsolation`/`sandbox` 不变。

## 已知限制与安全提示

- Windows 命令沙箱仍只限制工作区写入（`enforcement:'partial'`，不隔离文件读取与网络）；只读命令免弹窗白名单为启发式静态过滤（已排除管道/重定向/拼接），请仍在可信对话与可信模型输出场景下使用。
- 「本次对话不再询问」与切对话保留权限档均为内存行为，窗口重载/重启后重置；MCP 工具在 `full-auto` 下默认仍弹窗（可用「本次对话不再询问」在本对话内免重复确认）。
- 主循环默认不限步数后，超长任务消耗 token 由模型调用与上下文预算决定，遇到上下文接近窗口上限请及时使用「上下文压缩」或「停止」（本版未引入自动摘要压缩）。子 Agent 仍受自身步数/并发/token 配额限制。
- DSH 外部引擎自动选模型依赖本机 DSH profile 配置与登录态；外部引擎模式仍只开放 `readonly` 权限，不支持断点续跑。
- 安装包为本地 electron-builder 签名（非商业 EV 证书），Windows SmartScreen 可能提示未知发布者。

## 验证命令与结果（2026-12-29 对 v2.6.6 源码实跑，均清除 `ELECTRON_RUN_AS_NODE`）

| 命令 | 结果 |
| --- | --- |
| `npx jest --ci --runInBand --no-coverage` | ✅ 86 suites / 1131 tests 全部通过（exit 0） |
| `npm run test:electron` | ✅ 73 checks passed（exit 0） |
| `npm run test:agency` | ✅ 10 checks passed（exit 0） |
| `npm run test:agent-only` | ✅ 27 checks passed，`failures: []`（exit 0） |
| `npm run test:agent` | ✅ `passed: true`（main + crash/verify 3，exit 0） |
| `npm run test:subagent` | ✅ `passed: true`（main + crash + verify，exit 0） |
| `npm run test:external` | ✅ 13 checks passed，`failures: []`（exit 0） |
| `npm run test:stress` | ✅ long-text 7 + agent-stress 1（50 步）通过（exit 0） |

另实跑验证：本机真实 `dsh --profile acp` 外部链路自动选 `DeepSeek-V4.1-Flash` 返回「正常」并 `completed`；`gh-proxy.com` 镜像预检在当前网络实测约 1.0 秒返回版本清单；设置 7 个标签页 DOM 平级与可见性核验通过。

## 安装说明

1. 下载 Release 中的 `chat-in-one-Setup-2.6.6.exe` 安装即可（v2.6.0 及之后用户也可在「设置 → 关于 → 检查更新」中通过自动更新升级；本次更新后检查更新只需约 1 秒响应）。
2. 安装包与更新文件哈希（详见 Release 说明与 `latest.yml`）：
   - `chat-in-one-Setup-2.6.6.exe`（117,350,012 字节）SHA256：`dcad6575333cbdae34f21da8418786e1ed1ade105c95a09e9f14f39559f3bf2a`；SHA512（`latest.yml`）：`rfMJmac8AS5KwzSKPs/O8ubtlh1dkesjdYO9Y4jzbs3Kl4ub84UN5PRlZ9ptFLhMdnbvcoekbBsS2zJa0eexXw==`
   - `chat-in-one-Setup-2.6.6.exe.blockmap`（122,328 字节）SHA256：`8a5655260f8337a1b74f34343149ed68205eb6a87a05007de134cd4968e1437a`
   - `latest.yml`（351 字节）SHA256：`111ba9e3dac59314e4076d3d4e3dbfd5ddf73aa7ef66e5dbf5de953ed7e251af`
