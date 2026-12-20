# chat-in-one v2.3 UI 走查报告（模型元数据编辑 · MCP 表单 v2 · DSH 引擎选项 · 沙箱审批卡）

- 日期：2026-12-20 · 走查人：UI 工程师 · HEAD `62bb82e`（v2.3 M1/M2/M4/M5 已实现）
- 依据：`docs/agent-v2.3-arch.md` §3–§6、`docs/agent-v2.3-prd.md` §6 UI 入口清单、`docs/agent-v2.3-m1-notes.md` / `m2-notes.md` / `m4-notes.md` / `m5-notes.md`、`docs/handoff/v2.2-UI工程师.md`
- 方法：读 `src/js/settings.js`、`src/js/mcp.js`、`src/js/externalEngines.js`、`src/js/agentUi.js`、`index.html`、`src/assets/css/settings.css` 后，用临时 Electron 隐藏窗口（真实 `index.html` + `preload.js` + 主进程 `setupIpcHandlers()`，隔离 `userData`）驱动设置页与 `agent-event` 通道，做 DOM 断言 + 计算样式断言 + 1280×800 截图（深色 11 张、浅色 2 张）；另跑 `npm test -- --ci --runInBand` 与 `npm run test:electron`。

**结论**：v2.3 的 5 块界面改动（模型元数据编辑、模型请求重试次数、MCP 表单 v2、DSH 引擎选项、沙箱审批卡/权限档）主流程与状态均已落地；发现 **7 个 UI 缺陷（0 高、3 中、4 低）**：已修 4 个（U-01…U-04），低优先未改 3 个（L-01…L-03）；另有 3 条观察项。修复后走查脚本 19/19 全过、无 renderer console error，`npm test -- --ci --runInBand` 54 套件 / 759 项全过、`npm run test:electron` 通过。

## 1. 逐项核对

### 1.1 设置页 → 模型元数据编辑

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 1 | 入口：服务商详情 → 模型行 caret 展开 → 「编辑元数据」按钮；默认折叠 | 符合 | `model-info-toggle` 展开后按钮可见、文案「编辑元数据」；展开前 `aria-expanded=false`、`.model-meta-edit` hidden=true；点击后 true/可见 |
| 2 | 六组字段：上下文窗口（Token）、最大输出上限（Token）、输入类型（文本/图片）、工具支持（未声明/支持/不支持）、推理等级（档位=发送值，每行一个）、默认等级 | 符合 | `model-meta-field` 六组齐全；种子值实测：128000 / 16000 / 文本+图片均勾 / 支持 / `low=low\nhigh=high` / `high` |
| 3 | 编辑保存：改上下文 128000→256000、取消图片、加 `max=max` 后保存，进 state.settings | 符合 | `handleSettingsSave()` 后 `state.settings.providers[0].allModels` 里 `contextWindow=256000`、`inputModalities=['text']`、`reasoningEfforts.max='max'`；重新打开设置仍在 |
| 4 | 推理等级改动后「默认等级」下拉同步 | **不符 → 已修（U-02）** | 修前新增 `max` 后选项仍是 `["（不指定）","low","high"]`；修后出现 `max`，失效的 `defaultEffort` 也会被清掉（`settings.js` L796-802） |
| 5 | 元数据编辑表单样式 | **不符 → 已修（U-04）** | 修前 `.model-meta-*` 无任何 CSS：checkbox `getBoundingClientRect().width=762px`（拉满整行），「文本」被挤成两行、字段无间距；补 `settings.css` L679-689 后布局正常（截图 02/02b/10） |
| 6 | 留空 = 默认、非法值提示、至少选一种输入类型 | 符合（代码核对） | `numberField` 清空即 delete 字段；≤0 提示「请输入大于 0 的整数」；两个复选框全取消时自动回选并提示「至少选择一种输入类型」 |
| 7 | 可访问性 | 低优先（L-03） | `model-meta-edit-toggle` 无 `aria-controls`；输入类型是散落 checkbox（无 fieldset/legend）；无 `aria-describedby` |
| 8 | 深/浅主题 | 符合 | 深色截图 02/02b；浅色截图 10（计算样式 `rgb(15,23,42)` on `rgb(241,245,249)`），字段可读 |

### 1.2 Agent 设置 → 模型请求重试次数

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 9 | 「模型请求重试次数（0–5）」字段存在且可保存 | 符合 | `#agent-llm-retry-max` type=number min=0 max=5 step=1 value=2；label for 正确；说明含「默认 2 次」；改为 4 保存后 `state.settings.agent.llmRetryMax=4`，重开设置回显 4 |
| 10 | 必填/越界校验 | 符合（代码核对） | 空值/非整数/越界提示「模型请求重试次数必须是 0 到 5 的整数。」并 return（`settings.js` L1231-1241） |

### 1.3 设置页 → MCP 表单 v2

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 11 | MCP 列表状态：未测试/可用/不可用/已禁用/等待凭据 + 工具数 + 最近错误 | 符合 | 6 个种子服务器实测状态文本 `未测试 / 可用（12 个工具） / 不可用 / 已禁用 / 等待凭据`；`最近错误：连接被拒绝`；`凭据引用：MCP_TOKEN（未配置）` |
| 12 | 列表新列：传输标签、远程 URL/命令摘要 | 符合 | `Streamable HTTP` / `本地命令`、`https://mcp.example.com/mcp`、`node mcp-server.js` |
| 13 | 表单字段：传输类型 select（本地命令 stdio / 远程 Streamable HTTP）、URL、请求头引用、环境变量引用、凭据值、超时 | 符合 | HTTP 编辑态：select=streamable-http；URL 回填；请求头 `Authorization: Bearer ${credential:MCP_TOKEN}`；超时 45000/30000/5000；stdio 字段 hidden、http 字段显示（两向切换均通过） |
| 14 | 凭据状态 chips（已配置/未配置）+ 清除按钮 | 符合 | 未配置：`MCP_TOKEN（未配置）` class `missing`；模拟已配置：`MCP_TOKEN（已配置，不可查看）` class `configured` + `mcp-credential-clear` 按钮 |
| 15 | 凭据值只写不回显 | 符合 | `openMcpServerForm` 后 `#mcp-server-form-credentials` value=''；`saveMcpCredentials` 后 `listMcpServers().credentialRefs[].hasValue=true` 且 JSON 无明文（`hasPlain=false`） |
| 16 | 超时设置折叠区 | 符合 | `.mcp-server-form-advanced` 默认 closed，设 `open=true` 后三个 number 字段显示；字段/标签 for 正确 |
| 17 | 表单凭据保存路径 | 符合 | 填 `MCP_TOKEN=...` 点保存 → dialog 确认 → `credentialRefs.hasValue=true`；重开表单凭据值为空 |
| 18 | 表单的 serverName 可编辑但保存后不变（AC-14） | 低优先（L-02） | 编辑已有服务器时 `#mcp-server-form-serverName` 未 disabled，用户可改但 schema 忽略（`existing.serverName` 优先）——建议置灰 |

### 1.4 外部引擎设置 / 引擎列表 → DSH 选项

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 19 | 设置 → 外部引擎：Codex CLI 与 DSH (ACP) 两张卡片并列 | 符合 | `#external-engine-list` 两张 `.external-engine-item`：data-backend-id `codex-cli`（Codex CLI，未配置）与 `dsh-acp`（DSH (ACP)，未配置）；标题「外部引擎（实验性）」 |
| 20 | DSH 引擎徽标/提示：对话头部「DSH (ACP) · 实验性」+「非逐字流式」notice | 符合 | 实测 `#agent-backend-badge` text=`DSH (ACP) · 实验性`、hidden=false；`agent-notice[data-code=external_no_token_delta]`=「外部引擎以已提交消息块输出，非逐字流式。」 |
| 21 | 外部引擎页说明文案提到 DSH | 低优先（L-01） | `index.html` L635 仍写「当前支持 Codex CLI app-server」，未提 DSH (ACP)；另 L639「不展示其步骤与审批」与现有外部审批卡/工具卡相悖（历史句） |

### 1.5 沙箱审批卡 / 权限档说明

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 22 | 审批卡 `data-field="sandbox"` 字段 | 符合 | `dd[data-field="sandbox"]`，文本 `工作区写入沙箱（仅限制工作区写入） · enforcement: partial · 未强制：network、read`；字段顺序在「超时」之后、动作摘要前 |
| 23 | 审批卡 impact 文案 | 符合 | `.agent-approval-impact` 含「将在沙箱中执行上述命令（仅限制工作区写入，读取与网络不受限制，不是完整沙箱）。」 |
| 24 | 沙箱字段仅内置 run_command 有、外部审批卡不显示 | 符合 | 外部命令审批 `hasSandbox=false`；无 `view.sandbox` 时字段不渲染 |
| 25 | 权限档说明（full-auto）与 M4 新语义一致 | **不符 → 已修（U-01）** | 修前 `#agent-permission-hint` 仍写「非沙箱，可访问工作区外与网络，无回滚」；`#agent-full-auto-banner-text`、`showNotification`、process title 同；修后均改「工作区写入沙箱，仅限制工作区写入；读取与网络不受限，不是完整沙箱」 |
| 26 | 全自动确认弹窗事实清单 | 符合（修后） | `#agent-full-auto-facts` 含 `enforcement=partial` 与「不是沙箱级隔离」；修前「不是沙箱」句自相矛盾（随 U-01 一并改） |
| 27 | 外部引擎命令审批 impact | **不符 → 已修（U-03）** | 修前 source=external 的卡也显示「将在沙箱中执行上述命令…不是完整沙箱」（`collectApprovalView` 无视 bridge 给的 impact）；修后显示外部桥原文「将执行上述命令；…外部引擎沙箱策略见当前权限档。」 |
| 28 | 只读/标准提示未回退；全自动 banner 显示 | 符合 | 只读/标准 `#agent-permission-hint` 文本正常；full-auto 时 `#agent-full-auto-banner-text` 新文案可见 |

### 1.6 深浅主题

| # | 检查项 | 结果 | 证据 |
|---|---|---|---|
| 29 | 深色：设置页/模型编辑/MCP 表单/外部引擎/审批卡 | 符合 | 截图 01–09、11 |
| 30 | 浅色：模型元数据编辑 + 沙箱审批卡可读 | 符合 | 截图 10（`light-theme`，色 `rgb(15,23,42)` / `rgb(241,245,249)`）、11 |

## 2. 缺陷清单

### 已修（改 `src/js/settings.js`、`src/js/agentUi.js`、`src/js/main/ipc.js`、`index.html`、`src/assets/css/settings.css`）

| ID | 严重级 | 位置 | 问题（修前） | 修复 |
|---|---|---|---|---|
| **U-01** | **中** | `src/js/agentUi.js` L682/817/825/1078；`index.html` L147/702；`src/js/main/ipc.js` L69 | M4 把 full-auto 映射为 workspace-write 后，权限档一句说明、全自动横幅、通知、过程 title 仍写「非沙箱，可访问工作区外与网络，无回滚」；确认弹窗 fact 也写「不是沙箱」——与实际 partial 沙箱事实矛盾，误导安全边界 | 全部改为「工作区写入沙箱，仅限制工作区写入；读取与网络不受限，不是完整沙箱」；fact 改「不是沙箱级隔离」 |
| **U-02** | **中** | `src/js/settings.js` L795-802 | 推理等级 textarea 修改后不刷新 `model-meta-default-effort` 下拉：新增 `max` 不在选项、删除档位后旧选项/`defaultEffort` 残留（实测选项缺 `max`） | 变更成功后调用 `refreshDefaultOptions()`，并清理失效的 `defaultEffort` |
| **U-03** | **中** | `src/js/agentUi.js` `collectApprovalView()` L3405-3412 | 外部引擎命令审批的 `impact` 被内置沙箱文案覆盖：「将在沙箱中执行上述命令（…不是完整沙箱）」；外部引擎沙箱策略不同，内部不掌握该事实 | `source === 'external'` 用 `approval.impact`（外部桥原句），内置分支保持新沙箱句 |
| **U-04** | **低** | `src/assets/css/settings.css` L679-689 | `.model-meta-*` 新类名全无样式：checkbox 宽 762px 拉满整行、文本被挤两行、字段无间距，编辑表单难用（视觉） | 新增 9 条 `.model-meta-*` 样式（field 纵向、checkbox inline、nowrap） |

### 未修（低优先，建议后续处理）

| ID | 严重级 | 位置 | 问题 |
|---|---|---|---|
| L-01 | 低 | `index.html` L635 | 外部引擎说明仍「当前支持 Codex CLI app-server」，未提 DSH (ACP)；L639「不展示其步骤与审批」与已有外部审批卡不一致 |
| L-02 | 低 | `src/js/mcp.js` / `index.html` | 编辑已有 MCP 服务器时 `serverName` 输入框未 disabled（schema 最终忽略改动）——用户以为可改 |
| L-03 | 低（可访问性） | `src/js/settings.js` L681-839 | `model-meta-edit-toggle` 无 `aria-controls`；输入类型 checkbox 无 fieldset/legend；无 `aria-describedby` |

### 观察项（不记缺陷）

- `danger-full-access` 只有主进程 `grantDangerFullAccess`/IPC 的显式确认文案，**渲染层无入口**（无法从 UI 触达该模式）——M4 notes 未列 UI，建议后续补。
- `syncPermissionUi` 的 standard 一句仍只说「写文件、执行命令、MCP 工具每次都会先问你」，未提 standard 也用 `workspace-write` 沙箱（只读/标准句子未随 M4 改，无错误但信息不全）。
- PRD §6 的 M3 项（「兼容性」折叠区、测试连接诊断、推理等级选择、协议感知发现）未实现——M3 未开工，不属本次范围。

## 3. 改动文件

- `src/js/settings.js`：U-02（`refreshDefaultOptions()` + 清 defaultEffort）
- `src/js/agentUi.js`：U-01（权限档/通知/过程 title 文案）、U-03（external impact 分支）
- `src/js/main/ipc.js`：U-01（FULL_AUTO_CONFIRMATION_FACTS 措辞「不是沙箱级隔离」）
- `index.html`：U-01（full-auto banner / 静态 facts 文案）
- `src/assets/css/settings.css`：U-04（model-meta-* 样式）
- `docs/reviews/ui-v2.3-review.md`：本报告

未改 `docs/mockups/`、未改 `test/`、未 git commit。工作树里 `src/js/main/agent/context.js`、`sandbox/winAcl.js`、`tools/shell.js`、`llm/errors.js`、`mcp/credentials.js`、`test/unit/*` 等改动是其他 Bot 并行产生（不是本轮 UI 走查改动）。

## 4. 测试与验证

- `npm test -- --ci --runInBand`：**修后 54 套件 / 759 项全过**（走查开始时 52 套件 / 717 项；期间其他 Bot 新增套件，数字有浮动）
- `npm run test:electron`：通过（exit 0）
- 临时 Electron 走查脚本 `%TEMP%\v23-ui-walkthrough.cjs`：**19 项断言全过**（修前 16 通过 / 3 失败，正对 U-01/U-02/U-03），无 renderer console error；结果 JSON `%TEMP%\v23-ui-shots\walkthrough-results.json`
- 覆盖：设置页 retry 字段/模型元数据编辑/MCP 列表 6 态与表单/外部引擎 DSH 卡/DSH 徽标+notice/沙箱审批卡字段与 impact/权限档说明/全自动确认弹窗/外部审批 impact/浅色主题

## 5. 走查用截图（临时目录，未入库）

`%TEMP%\v23-ui-shots\`（1280×800）：

| 文件 | 场景 |
|---|---|
| `01-dark-settings-retry.png` | 深色：常规设置 Agent 设置「模型请求重试次数（0–5）」 |
| `02-dark-model-meta-editor.png` | 深色：模型元数据编辑上半（上下文窗口/最大输出/输入类型/工具支持） |
| `02b-dark-model-meta-editor-lower.png` | 深色：模型元数据编辑下半（推理等级/默认等级） |
| `03-dark-mcp-list-states.png` | 深色：MCP 列表 6 种状态（等待凭据/可用/不可用/已禁用/未测试） |
| `04-dark-mcp-form-http.png` | 深色：MCP 表单 v2 HTTP 编辑态（传输类型/URL/请求头引用） |
| `05-dark-mcp-form-advanced.png` | 深色：MCP 表单超时 details + 已配置凭据 chip |
| `06-dark-external-engine-list.png` | 深色：外部引擎设置 Codex CLI + DSH (ACP) 卡片 |
| `07-dark-dsh-badge-notice.png` | 深色：DSH 引擎徽标 + 非逐字流式 notice |
| `08-dark-approval-sandbox-workspace-write.png` | 深色：沙箱审批卡（sandbox 字段 + impact） |
| `09-dark-permission-hint-fullauto.png` | 深色：全自动权限档说明（修后） |
| `09-dark-fullauto-confirm-modal.png` | 深色：全自动确认弹窗事实清单（修后） |
| `10-light-model-meta-editor.png` | 浅色：模型元数据编辑 |
| `11-light-approval-sandbox.png` | 浅色：沙箱审批卡 |
