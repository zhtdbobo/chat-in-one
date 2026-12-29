<div align="center">
  <img src="docs/screenshots/logo.png" alt="LightPilot Logo" width="104" />
  <h1>LightPilot</h1>
  <p><strong>轻 · 快 · 本地优先的桌面 AI Agent 工作台</strong></p>
  <p>多模型接入 · 工作区工具执行 · 权限与审批控制 · 子智能体协作 · 专家角色 · MCP 扩展 · 外部引擎接入</p>

  <p>
    <a href="https://github.com/zhtdbobo/LightPilot/releases"><img src="https://img.shields.io/github/v/release/zhtdbobo/LightPilot?label=%E6%9C%80%E6%96%B0%E7%89%88&color=2563eb" alt="Latest Release" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-64748b" alt="Platform" />
    <img src="https://img.shields.io/badge/runtime-Electron%20%2B%20Node.js-10b981" alt="Runtime" />
    <img src="https://img.shields.io/badge/license-MIT-f59e0b" alt="License MIT" />
  </p>

  <p>
    <a href="https://github.com/zhtdbobo/LightPilot/releases/latest"><strong>下载最新安装包</strong></a>
    ·
    <a href="#快速开始">快速开始</a>
    ·
    <a href="#使用指南">使用指南</a>
    ·
    <a href="https://github.com/zhtdbobo/LightPilot/issues">问题反馈</a>
  </p>
</div>

---

## 目录

- [项目简介](#项目简介)
- [核心亮点](#核心亮点)
- [界面预览](#界面预览)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
- [安全边界与当前限制](#安全边界与当前限制)
- [项目架构](#项目架构)
- [开发与测试](#开发与测试)
- [发布新版本](#发布新版本)
- [数据存储与兼容性](#数据存储与兼容性)
- [许可证与致谢](#许可证与致谢)

## 项目简介

LightPilot 是一款基于 Electron 的本地桌面 AI Agent 工作台，属于 Light 家族桌面应用。它不只是把多个聊天窗口放在一起，而是让模型在你的**工作区文件夹**里完成真实任务：读写文件、执行命令、抓取网页、调用 MCP 工具，并按任务需要委派**子智能体**并行处理独立子任务。

- **多模型自由切换**：接入任意 OpenAI 兼容 `/v1/chat/completions` 服务商（DeepSeek、OpenAI、阿里云 DashScope、本地网关等），会话级切换模型。
- **透明可控的执行过程**：工具调用、子智能体状态、审批理由与结果以轻量时间线呈现；思考块默认折叠为一行摘要，完整过程随时可展开核对。
- **少打扰的权限体验**：参考 DSH / Codex 的「沙箱 + 风险分级」思路——纯只读命令在标准档直接执行，写操作与非只读命令才询问，并支持「本次对话不再询问」会话内记忆。
- **面向真实长任务**：主循环默认不限步数（跑到模型自己完成回答为止），支持子智能体分工、工具输出外溢（spill）与裁剪、重启恢复续跑和会话级性能/用量统计。
- **开放扩展**：269 个开箱可用的专家角色、渐进披露的技能（Skills）、全局生效的 MCP 工具，以及 Codex CLI / DSH (ACP) 外部引擎接入。

所有更新说明与历史版本变更记录统一放在 **[GitHub Releases](https://github.com/zhtdbobo/LightPilot/releases)**，README 只保留产品说明与使用/开发文档。

## 核心亮点

1. **工作区与对话一体化**：侧边栏按工作区（本地文件夹）分组对话，支持一个对话加入别的文件夹、组内新建/折叠/重命名/移除；输入框可直接拖入或粘贴文件、图片、文件夹和本地绝对路径，自动生成带图标的芯片并随消息传给模型。
2. **DSH / Codex 风格权限胶囊菜单**：输入框工具行的权限按钮是胶囊 + 向上弹出菜单（当前项右侧 ✓），三档清晰对应「仅可查看 / 工作区内修改 / 完全权限」。
3. **精细且不烦人的审批**：内置白名单纯只读 shell 命令（查日期、列目录、读文件、只读 git 等，且不含管道/重定向/命令拼接）自动执行并写审计记录；审批弹窗支持「本次对话不再询问」（按对话内存隔离，重启或删除对话清空）。
4. **子智能体并行协作**：内置子 Agent 委派与树形卡片，独立配置并发上限、累计创建数量上限、深度、步数与工具预算；子智能体权限只紧不松（子运行最高收紧到标准档）。
5. **会话统计一目了然**：输入框下方的胶囊统计条实时汇总轮数/步数、输出速度（TPS）、Token 量、缓存命中率与上下文占比；点击展开「会话统计」弹层查看模型用时、工具用时、首 Token 平均延迟（TTFT）等明细。
6. **专家角色 + 技能双层生态**：内置开源 `agency-agents` 269 个中文标注角色（18 个分类，支持提示词预览与在线更新角色库）；同时支持项目级 `SKILL.md` 渐进披露技能，模型按需加载正文而不执行脚本。
7. **内置 Agent 与外部引擎双通道**：默认使用内置 Agent；也可一键自动检测并接入本机 Codex CLI 或 DSH (ACP) 外部引擎（当前外部引擎仅开放只读档）。DSH ACP 自动选择 DSH 配置的默认模型或已登录账号模型。
8. **开箱即用、镜像友好的自动更新**：更新检查默认优先走 `gh-proxy.com` 镜像直连 `latest.yml`（普通无代理用户可用），失败自动回退 GitHub 发布页直链；镜像预检秒级返回结果。

## 界面预览

### 主工作台：工作区、执行过程、本地路径芯片与会话统计

![LightPilot 主工作台](docs/screenshots/01-main-workspace.png)

侧边栏管理本地工作区与对话；思考过程默认折叠成一行摘要；执行过程以轻量行展示工具与「子 Agent」调用，「运行详情」内嵌其中不重复占位；输入框上方是本地路径芯片，下方是权限胶囊按钮、子智能体快捷开关和会话统计条。

<table>
  <tr>
    <td align="center"><strong>权限胶囊菜单（向上弹出，当前项 ✓）</strong><br/><br/><img src="docs/screenshots/03-permission-menu.png" alt="权限菜单" width="360" /></td>
  </tr>
</table>

### 会话统计弹层

点击底部统计胶囊条查看详细指标（模型用时、工具调用用时、平均 TTFT、TPS、Token、缓存命中率、上下文占用与子智能体数）：

![会话统计弹层](docs/screenshots/02-session-stats.png)

### 专家角色库（269 个角色）

来自开源项目 `msitarzewski/agency-agents`（MIT License）的 18 个分类 269 个角色，支持搜索、分类筛选、提示词预览和一键用于当前对话：

![专家角色库](docs/screenshots/04-expert-roles.png)

### 子智能体设置与关于页面

- 「设置 → 子智能体」集中配置委派开关、并发数、累计数量与预算上限：

![子智能体设置](docs/screenshots/05-subagent-settings.png)

- 「设置 → 关于」查看版本号、检查更新与访问 GitHub：

![关于 LightPilot](docs/screenshots/06-about.png)

## 快速开始

### 1. 普通用户：下载安装

1. 前往 [GitHub Releases](https://github.com/zhtdbobo/LightPilot/releases/latest) 下载 `LightPilot-Setup-<版本>.exe`。
2. 双击运行安装（仅安装到当前用户，无需管理员权限；可自选安装目录）。安装包未使用商业 EV 证书签名，若 Windows SmartScreen 提示「未知发布者」，点「更多信息 → 仍要运行」即可。
3. 后续可在「设置 → 关于 → 检查更新」检查并自动下载更新（镜像源优先，无需本机代理）。

### 2. 开发者：本地运行

环境要求：Windows 10/11 x64、Node.js 20+（推荐 LTS 22/24）、npm。

```bash
git clone https://github.com/zhtdbobo/LightPilot.git
cd LightPilot
npm install
npm start
```

> `npm start` 前会自动执行 `build:assets` 生成 Highlight.js 浏览器资源。若 Electron 下载较慢，可在仓库 `.npmrc` 配置的国内镜像下安装依赖。

### 3. 配置第一个模型服务商

1. 打开左下角「设置 → 模型服务商」，点左侧「+」新增服务商。
2. 填写：
   - **名称**：例如 `DeepSeek`、`OpenAI` 或你自己的网关名。
   - **API Endpoint**：OpenAI 兼容服务的根地址，如 `https://api.deepseek.com/v1`、`https://api.openai.com/v1`。
   - **API Key**：对应密钥（保存后由系统 `safeStorage` 加密存储；之后切换到界面显示为掩码 `__MASKED__`）。更换服务商域名（Host）时需重新输入密钥以确认归属。
3. 维护模型目录：
   - 点「获取可用模型」调用 `{endpoint}/models` 拉取列表，在弹窗中勾选加入目录；
   - 或在「手动新增模型 ID」中手动输入模型 ID 添加；
   - 模型右侧可展开查看只读能力信息（上下文窗口、输入类型、工具/推理能力元数据），也可在设置里编辑上下文窗口等元数据。
4. 点「测试连接」选择模型做一次真实请求验证：结果会显示成功/失败、往返延迟、实际返回的模型名与 `usage`（若服务端返回）。若服务不是 OpenAI `/chat/completions` 兼容协议，测试失败属于预期行为，请通过兼容网关接入。
5. 保存后在输入框右下角模型选择器中选择模型即可开始对话。

## 使用指南

### 工作区与侧边栏

- 默认工作区 `ws-default`（目录默认为 `文档\chat-in-one\workspace`，不可移除）始终置顶，其他工作区按最近对话活动排序。
- 侧边栏顶部「工作区」右侧提供两个紧凑按钮：
  - **文件夹加号图标**：选择本地文件夹后立即在该工作区新建并打开对话；
  - **`▾` 下拉箭头**：
    - `添加本地文件夹（新建对话）`
    - `当前对话加入别的文件夹`（不新建对话，把当前对话绑定到新选择的文件夹）
    - `选择已有工作区…`（打开工作区列表弹窗切换）
    - `使用默认工作区`
- 每个工作区组头提供折叠箭头、组内 `+` 新对话和 `⋯` 菜单（重命名、打开文件夹、移除工作区）。`Ctrl+N` 在当前对话所属工作区新建对话。
- 移除工作区只解除对话归属（相关对话移入「未选择工作区」，权限档回标准），**不会删除磁盘上的文件**。未选择工作区的旧对话可在打开后绑定到默认或其他工作区；旧版双模型对比会话归入「旧对比记录（只读）」，可查看与导出但不能继续发送。

### 权限档位与审批（DSH / Codex 风格）

输入框工具栏左侧的权限胶囊按钮点击后向上弹出菜单，当前生效档位在右侧打 `✓`：

| 菜单显示 | 内部档位 | 行为说明 |
| --- | --- | --- |
| **仅可查看** | `readonly` | 只放行只读工具（列目录、读文件、搜索、抓网页、`todo_write`、`skill`、`read_spill`）；写文件、改文件、运行命令和 MCP 工具直接拒绝（不弹审批）。子 Agent 委派控制工具仍可发起只读子任务并弹一次确认。 |
| **工作区内修改** | `standard`（默认） | 只读工具自动执行；**白名单纯只读 shell 命令**（如 `Get-Date`、`dir`、`ls`、`Get-Content`、`git status/log/diff` 等，且不含 `\|`、`>`、`;`、`&`、`$` 等拼接/重定向/展开字符）也自动执行并写 `auto_readonly` 审计记录。写文件、非只读命令、MCP 工具执行前弹窗询问。 |
| **完全权限** | `full-auto` | 需先绑定有效工作区并通过确认弹窗 + 原生确认（绑定 `(chatId, workspaceId)` 一次性令牌）。本会话内自动放行内置 `write_file` / `edit_file` / `run_command`（写 `auto_full` 审计记录）；**MCP 工具默认仍会询问**。 |

审批弹窗与安全边界细节：

- **审批卡片三个按钮**（内置 Agent、非外部引擎）：`拒绝` / `本次对话不再询问` / `允许一次`。
  - 「本次对话不再询问」会放行本次，并在主进程内存中按对话记住该工具类型（包括某个 MCP 工具、`run_command`、`write_file`、`subagent`），此后本对话内同工具调用不再重复弹窗；外部引擎的 MCP/命令卡片不支持该按钮。
  - 该记忆**不跨对话共享、不落盘**，在窗口刷新/重载、重启应用、删除该对话或移除工作区时自动清空；只读档的拒绝永远优先于任何记忆。
  - 「拒绝并说明原因」支持填写 ≤500 字反馈，随工具错误信息返回给模型调整下一步。子 Agent 审批卡片额外标注来源子 Agent 名称与层级。
- **权限档保留规则**：切换对话时各对话保留各自的权限档（A 对话开了完全权限切走再切回仍是完全权限，B 对话不受影响）；手动切档、工作区变更/移除、窗口重载/重启后恢复标准。权限档不会写进 `save-chats` 持久化到对话 JSON，开启全自动后顶部显示常驻警示横幅，可一键切回标准。
- **可用性约束**：未选择有效工作区时菜单中「完全权限」项置灰不可选；外部引擎对话下自动限制为只读并禁用标准/完全权限选项。

### 步数、子智能体与上下文

- **主循环默认不限步数**：默认 `maxSteps = 0`（不限），任务一直运行到模型自己完成回答、手动停止或出错，不再在第 20 步强行中断。需要自设保护上限时可在「设置 → 常规设置 → 最大步数」填写 `0–500`（0 为不限）。
- **子智能体（Subagents）**：
  - 开关入口有两个：输入框权限旁的 **`子智能体 开/关`** 快捷按钮（一键开关），或「设置 → 子智能体」标签页详细配置。
  - 可配置：启用开关、同时运行并发上限（1–4，默认 2）、单次任务累计创建上限（1–8，默认 4）、深度上限（1–2）、子 Agent 步数上限（1–50，默认 12）、子 Agent 工具调用预算（1–200，默认 60）。
  - 子 Agent 使用独立上下文（看不到父对话历史，只看任务说明）、继承同一工作区，子权限取「父档位与请求档位中更严格者」且永不超过 `standard`。子卡片嵌套展示在父执行过程中，共享父运行的 token 预算池；停止父任务会级联取消全部子任务。
- **上下文预算与输出管理**：工具结果超过 24,000 字符自动外溢到 `spill` 文件，模型只看预览并用 `read_spill` 按需分页读取；历史长工具结果按阈值自动裁剪以节省上下文（run JSONL 始终保留完整原文）。输入框旁的压缩图标可手动压缩上下文，状态行显示上下文占用百分比与警告。
- **项目说明文件**：工作区根目录的 `AGENTS.md` 会作为项目说明注入（只读，有长度上限）；旧工具不支持的模型会自动降级为普通回答并在时间线提示。

### 专家角色与技能（Skills）

- **专家角色**：左侧底部「专家角色」打开 269 角色库（`msitarzewski/agency-agents` MIT License，中文化名称与简介，默认启用 5 个研发角色）。可开关启用角色、「预览提示词」查看/复制完整提示词、「启用并使用」一键绑定当前对话；顶部右侧角色下拉切换当前会话角色，「更新角色库」在线拉取上游最新库（官方源失败自动回退 `gh-proxy.com` 镜像，本地缓存跨重启保留，可一键恢复内置基线）。
- **技能（Skills）**：在「设置 → 技能」管理。按优先级从 `<工作区>/.chat-in-one/skills`、`<工作区>/.agents/skills`、`<用户目录>/skills`、应用内置目录发现 `<name>/SKILL.md` 或 `<name>.md`。采用渐进披露：系统提示只注入名称与一句话描述目录，模型需要时调用 `skill({name})` 加载正文（≤64KB），技能本身**不执行脚本**。支持全局开关与按技能启停；路径做了 realpath 包含校验、拒绝符号链接逃逸。

### MCP 服务器

- 「设置 → MCP 服务器」添加/编辑/删除/启用/停用/测试服务器，支持 `stdio`（本地命令）与 `streamable-http`（远程 URL）两种传输。
- **全局生效**：设置里已启用（`enabled !== false`）的 MCP 服务器自动对所有内置对话生效，无需逐个对话勾选（已移除旧的顶栏按对话 MCP 选择器）。
- **安全与凭据**：工具以 `mcp__<serverName>__<tool>` 命名空间进入循环，默认权限为 `ask`（`full-auto` 下也默认询问，可点「本次对话不再询问」在本对话内记忆）。保存/编辑、首次启用和每次探活都需要原生确认框展示完整命令/参数/工作目录（明确提示本地命令以你的用户权限运行、不经沙箱）。远程 `env`/`headers` 只接受 `${credential:NAME}` 引用，凭据在主进程用 `safeStorage` 加密、只写不读；HTTP 跨源重定向拒绝且不转发 `Authorization`。不同服务器的同名工具都会保留并隔离失败。

### 外部引擎（实验性：Codex CLI / DSH ACP）

- 「设置 → 外部引擎」可手动选择可执行文件或点「自动检测本机引擎」扫描 PATH 与常见安装目录（只跑 `--version` 校验，不自动启用；返回给界面的信息不含可执行文件路径），手动勾选「启用」后，可在对话顶栏后端徽章处切换引擎。
- 当前外部引擎（Codex、DSH ACP）仅开放**只读权限档**，不支持断点续跑；不注入本客户端的 MCP、技能或子智能体（由外部引擎自行管理）。
- **DSH (ACP)** 会话建立后会自动选择 DSH 配置的默认模型（读取 DSH profile 默认模型设置）或已登录账号通道模型，避免 ACP 默认的 API-Key 模型因未设环境 Key 报错；出错时透传真实 RPC 错误信息。外部引擎失败不会静默切回内置 Agent，可在提示条手动选择「改用自带 Agent 重试」。

### 会话统计与长消息

- **输入框下方统计胶囊条**：显示当前对话累计 `轮数 步数 · 输出速度 tok/s · Token 总量 · 缓存命中率 · 上下文占比`；点击展开「会话统计」弹层查看模型用时、工具调用用时、平均 TTFT、TPS、Token 明细、缓存命中率、上下文占用与子智能体调用数（缓存命中率在服务商返回缓存 Token 字段时显示）。
- **单条回复底部信息**：字数/词数、Token（服务端返回 `usage` 时显示，否则为 `—`）、首片段延迟、总耗时与时间。
- **长输入与长输出**：超过 30,000 字符的消息按约 20,000 字符分段纯文本显示（可翻段，复制/保存/导出保留全文）；流式生成显示已接收字符数和耗时，15 秒无新片段给出等待提示；连续 3 分钟无网络数据超时断开，手动停止保留已生成内容并标记状态。

### 导入、导出与参数设置

- **导入导出位置**：已移到「设置 → 常规设置 → 对话数据（导入与导出）」——`导出全部对话`、`选择对话导出…`（进入侧边栏勾选模式）、`导入对话文件…`。
- 导出的 JSON 带 `schemaVersion: 2`，不含明文 API Key 与权限档（`permissionMode` 不导出）；导入兼容旧版 JSON，剥离 `permissionMode`/`workspaceSkipped`/`mcpServerIds`，`workspaceId` 仅在匹配已注册工作区时保留。服务商配置导出同样不含明文密钥，导入忽略文件中的密钥。
- **对话参数**：对话设置弹窗提供温度、Top P 数值覆盖（按服务商+模型分别记忆，留空使用服务端默认；不发送 `max_tokens`/`stream` 等限制，服务端返回 SSE 流或完整 JSON 都能自动识别）。系统提示词属于当前对话独立设置。思考过程显示总开关在「设置 → 常规设置 → 显示模型的思考过程」。

## 安全边界与当前限制

- **沙箱是部分隔离（仅限制写入）**：`run_command` 走 Windows 受限令牌 + Low IL + ACL 后端，但固定 `enforcement: 'partial'`、`unenforced: ['network', 'read']`——只强制限制工作区写入，文件读取与网络访问不受隔离，不能把沙箱当作完整隔离环境。沙箱 helper 缺失时 fail-closed 拒绝执行。
- **提示注入无法靠提示词根除**：网页、文件内容或工具输出中的恶意指令仍可能诱导模型发起写文件或外发请求。请优先使用默认「工作区内修改（标准）」档，只在可信任务临时开启「完全权限」；写文件与命令执行无自动回滚。
- **只读命令白名单是静态保守过滤**：自动放行的只是常见无拼接的查询命令；复杂脚本或带重定向/管道的命令仍会走审批弹窗，请核对命令原文后再允许。
- **外部引擎仍属实验性**：只开放只读档，不支持续跑；ACP 通道无逐 token 增量（非逐字流式），无 plan/todo 面板。外部程序协议随版本演进可能出现兼容问题。
- **暂不支持的协议与能力**：主链路仅支持 OpenAI 兼容 `chat/completions`（不支持 Anthropic 原生、OpenAI Responses 原生协议，需要网关转换）；未做联网 `web_search` 内置工具、自动摘要压缩（提供手动上下文压缩）、技能脚本执行（技能只加载文本）。网络私网抓取有 SSRF 防护（fake-ip 解析自动回退系统代理），但抓取公网内容仍可能将非敏感上下文编码进 URL 外发。
- **运行记录与隐私边界**：模型请求发往你配置的服务商 Endpoint；工具参数/输出与运行 JSONL 保存在本机 userData（默认保留最近 200 个 run / 30 天），属本机明文文件，请妥善保护系统账户。

## 项目架构

进程模型：Electron 主进程 + Preload 桥（`contextIsolation: true`、`sandbox: true`）+ 原生 HTML/CSS/JS 渲染层（无前端框架、无打包器），全部通过 `<script>` 顺序加载并共享全局 `state`。

```text
LightPilot/                  # 克隆目录（npm 内部包名保留 chat-in-one）
├─ main.js                   # Electron 主进程入口：窗口/托盘、生命周期、模块装配
├─ preload.js                # contextBridge 暴露白名单 window.api 给渲染层
├─ index.html                # 主窗口 DOM 骨架与脚本加载顺序
├─ renderer.js               # 渲染层启动入口
├─ src/
│  ├─ js/                    # 渲染层模块（chat / requests / agent / agentUi / settings / mcp / sessionStats / localPathChips ...）
│  │  └─ main/               # 主进程模块：store、ipc、modelTransport、llm/、mcp/、agency/、updater、window、agent/
│  │     └─ agent/           # Agent 运行时：loop、session(JSONL)、permissions、permissionState、approvalMemory、approvals、sandbox、tools/、subagents/、external/
│  ├─ assets/                # CSS 样式（index / settings / agency 等）、图标
│  └─ data/                  # agency-agents 269 角色基线与中文标签 JSON
├─ scripts/                  # Highlight.js 构建、角色库同步、Electron 冒烟与压测脚本
├─ test/                     # unit（Jest）与 electron（真实窗口 E2E）测试及 fixtures
└─ docs/                     # 发布说明、架构文档、评审报告与 README 截图
```

核心数据流：发送消息统一走 Agent 路径（`chat.js` → `Agent.buildRequestFields` → `preload` → 主进程 `agent/loop.handleAgentRequest`），主进程解析模型元数据并发起模型请求；模型返回 `tool_calls` 时经权限档位与审批 broker 校验后执行内置/沙箱/MCP 工具，事件经 `agent-event` 推回渲染层时间线，同时完整记录写入 `userData/agent-runs/<runId>.jsonl` 供恢复与「运行详情」回放。

## 开发与测试

### 常用命令

所有命令在 Windows PowerShell / CMD 下运行；若当前环境设置了 `ELECTRON_RUN_AS_NODE`，运行 Electron 测试前请先清除该环境变量（`Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`）。

| 命令 | 作用 |
| --- | --- |
| `npm start` | 构建 Highlight.js 资源并以开发模式启动 Electron |
| `npm run build:assets` | 从已安装依赖生成浏览器可用的 Highlight.js |
| `npm run sync:agency-agents` | 同步上游 agency-agents 角色库基线与中文标签（支持 `--source <dir>` / `--zip <路径>`） |
| `npm run pack` | 只生成未打包安装器的目录版（`dist/win-unpacked`）用于快速检查 |
| `npm run dist` | 打包 Windows NSIS 安装包（生成 `.exe`、`.blockmap` 与 `latest.yml`） |
| `npm run clean` | 清理 `dist/` 构建输出目录 |
| `npm test` | 运行 Jest 测试（Windows 下建议加 `-- --runInBand` 串行执行避免进程树时序抖动） |

### 测试体系

| 命令 | 覆盖内容 |
| --- | --- |
| `npx jest --ci --runInBand --no-coverage` | Jest 全量单元与集成测试（86 个套件 / 1131 项） |
| `npm run test:electron` | 隐藏窗口渲染器冒烟（73 项：DOM/设置/代码块/沙箱与 Agent 停止语义等，模拟 IPC） |
| `npm run test:agency` | 专家角色库 + DSH 风格弹窗 + 提示词预览 + 全局 MCP + 权限/工作区入口（10 项真实 IPC 检查） |
| `npm run test:agent` | Agent 全链路 E2E（真实 preload/IPC + 本地回环模型服务：多步工具、审批、MCP、权限、恢复、崩溃对账） |
| `npm run test:agent-only` | 独立验收（27 项：工作区侧边栏、权限作用域与切换保留、导入导出、MCP CRUD/确认/探活、provider 契约与脱敏） |
| `npm run test:external` | 外部引擎 E2E（13 项，使用假 Codex app-server 夹具，验证审批/中断/回退与无路径泄露） |
| `npm run test:subagent` | 子智能体 E2E（委派审批/拒绝、预算/并发/深度闸门、父子取消与重启对账） |
| `npm run test:stress` | 长文本压力（7 项，最高 500 万字符输入/输出）+ Agent 50 步长任务压测（1 项；`test:agent-stress` 可单跑 Agent 部分） |

所有测试使用隔离的临时 userData 与本机回环夹具服务，不读取你的真实设置或调用真实模型接口。

## 发布新版本

版本更新内容统一发布在 **[GitHub Releases](https://github.com/zhtdbobo/LightPilot/releases)**（不在本 README 内维护版本变更列表）。每次正式发布遵循以下通用流程：

1. **递增版本号**：同步修改 `package.json` 的 `version` 与 `package-lock.json`（`version` 和 `packages[""].version`），确保大于线上最新版。
2. **跑通全量验证**：运行上表全部 Jest 与 Electron 测试套件，全部通过（exit 0）后再继续。若变更涉及测试契约，同步记录到 `docs/test-change-log-v2.md`。
3. **打包生成三件产物**：运行 `npm run dist`，确认 `dist/` 下同时存在：
   - `LightPilot-Setup-<版本>.exe`（安装包）
   - `LightPilot-Setup-<版本>.exe.blockmap`（差量更新块映射）
   - `latest.yml`（自动更新清单，核对其中 `version`、`size`、`sha512` 与刚打出的安装包一致）
4. **提交、打 tag 并推送**：提交发布 commit（如 `chore(release): vX.Y.Z ...`），打轻量 tag `vX.Y.Z`，推送 `master` 与 tag 到 `origin`（仓库地址 `https://github.com/zhtdbobo/LightPilot.git`）。
5. **创建 GitHub Release**（推荐先 Draft 后正式发布，避免半上传状态触发镜像或更新检查）：

   ```powershell
   # gh 需先 gh auth login 具备 repo 权限；必要时先设置 HTTPS_PROXY
   gh release create vX.Y.Z --draft --title "vX.Y.Z" --notes-file docs/release-notes-agent-vX.Y.Z.md
   gh release upload vX.Y.Z "dist/LightPilot-Setup-X.Y.Z.exe" "dist/LightPilot-Setup-X.Y.Z.exe.blockmap" "dist/latest.yml"
   gh release edit vX.Y.Z --draft=false --latest
   ```

   - 三个文件**缺一不可**：客户端自动更新依赖 `releases/latest/download/latest.yml`，Draft 状态下 `releases/latest` 取不到文件。
   - 正式发布后会触发仓库 `.github/workflows/sync-to-gitee.yml`：将代码与 tag 镜像到 Gitee（**只镜像代码与 tag，不建 Gitee Release、不上传安装包**；安装包体积超过 Gitee 附件上限）。
6. **发布后复核**：确认 Release 非 Draft、三件资产齐全且服务端 SHA256 与本地一致，并实测官方与 `gh-proxy.com` 镜像的 `latest.yml` 都返回新版本号。

## 数据存储与兼容性

- **用户数据目录**：Windows 下位于 `%APPDATA%\chat-in-one`（对话、设置、`agent-runs` 运行记录、凭据）。默认工作区目录为 `文档\chat-in-one\workspace`（缺失时回退到 userData 下 `workspace`）。
- **密钥与服务商安全**：API Key 经系统 `safeStorage` 加密落盘；密钥不通过界面明文回传，不使用环境变量后备（`apiKeyEnv` 被拒绝）；错误信息输出前统一脱敏。
- **更名与平滑升级说明**：软件已整体更名为 **LightPilot**——安装包 `LightPilot-Setup-*.exe`、可执行文件 `LightPilot.exe`、默认安装目录 `%LOCALAPPDATA%\Programs\LightPilot`、桌面/开始菜单快捷方式与托盘提示均为 LightPilot。为保证老用户无缝升级，**用户数据目录显式固定沿用 `%APPDATA%\chat-in-one`、默认工作区沿用 `文档\chat-in-one\workspace`**（`main.js` 启动首行固定 `userData`），对话、密钥、技能与运行记录原样继承；NSIS `appId` 保持 `com.chatinone.app` 不变，Windows 安装注册与升级识别连续。GitHub 自动把旧仓库 `zhtdbobo/chat-in-one` 链接重定向到新仓库，老客户端更新源仍可命中新 Release。
- **旧数据兼容**：`schemaVersion` 保持为 `2`；旧版对话、旧导出 JSON 与旧运行记录均可正常读取续聊（旧对比会话只读展示），缺失运行文件时自动退化为最终文本展示。

## 许可证与致谢

- 本项目基于 **[MIT License](LICENSE)** 开源。
- 专家角色库内容来自开源项目 [msitarzewski/agency-agents](https://github.com/msitarzewski/agency-agents)（MIT License，仓库内附带 `src/data/agency-agents-LICENSE.txt`）。
- 图标与部分交互风格参考了开源社区优秀的桌面 AI Agent 工作台设计。
