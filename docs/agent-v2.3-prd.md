# chat-in-one v2.3 产品需求文档：模型接入层核心 + MCP v2.2 核心（+ 可选 ACP/DSH）

> **2026-12-20 修订注（Chief）**：用户已拍板（见 §11 已拍板）——**沙箱执行器与 ACP/DSH 都在 v2.3 内并行实现，不后置**。本文档 §0–§3 里「两个发布门槛 / M3 可选后段 / 完整沙箱移出 v2.3 单列 v2.3.1」的表述是拍板前的原文，以 §11 为准：v2.3 四条并行线 = M1 模型接入层 + M2 MCP v2.2 + M4 完整沙箱执行器 + M5 通用 ACP 与 DSH。

- 日期：2026-12-19 · 作者：产品负责人 · 状态：需求评审稿
- 项目基线：**v2.2.0 已发布**（HEAD `77672e8`）。纯 Agent 客户端；对话级可选外部引擎 Codex（L2，**当前仅开放只读**）；内置 Agent 已含 todo 只读清单、审批打磨、命令沙箱最小加固（`sandboxMode:'none'` 如实标注）；MCP 可配置 + 按对话选择（仅 stdio）。
- 自动化基线：`npm test` 40 套件 / 560 项、`test:electron` 60、`test:agent` 48+1+3、`test:stress` 7+1、`agent-only` 27。
- 依据文档：`docs/agent-v2.1-v2.2-roadmap.md` §4/§5、`docs/agent-v2.2-model-integration-dsh.md` §0/§3.2/§3.3/§3.4、`docs/agent-v2.2-mcp-external-dsh.md` §0/§3.3/§3.4/§6、`docs/reviews/sandbox-research.md` §5、`docs/agent-v2.2-borrowed-designs.md` §0/§1/§3/§6/§8/§9/§10、`docs/agent-v2.2-prd.md`（结构参考）。
- 说明：本文只定需求、范围、验收与优先级；技术细节以 `agent-v2.2-model-integration-dsh.md`、`agent-v2.2-mcp-external-dsh.md` 与届时架构方案为准。

## 0. 结论与关键决策（先看这里）

| # | 决策 | 结论 |
|---|---|---|
| D1 | v2.3 主题 | **底层质量与连接能力**：模型接入层核心（模型元数据主进程化 / 稳定错误码 / 步骤级重试 / 推理等级与 compat / 协议感知发现）+ MCP v2.2 核心（schema v2 / Streamable HTTP / 凭据 / 错误码 / 连接复用） |
| D2 | 里程碑拆分 | **只设两个发布门槛**：M1 模型接入层核心、M2 MCP v2.2 核心。**M3（通用 ACP + DSH）降为可选后段**；**完整沙箱执行器移出 v2.3**，单列 v2.3.1（§3） |
| D3 | 是否做 ACP/DSH | 做，但**不占 v2.3 发布门槛**；M1+M2 按期完成且有余量才并入 v2.3，否则与沙箱一起作为 v2.3.1 |
| D4 | 原生协议 | **不做** Responses / Anthropic / Gemini 适配器（7–12 人日，风险高），留待有真实需求再评估 |
| D5 | 外部引擎 standard 档 | **v2.3 不碰**：保持只读，不修改 Codex 外部引擎路径；卡点在 Codex 自身配置而非 chat-in-one（§9.3） |
| D6 | Skills / 权限档细化 / `web_search` | **都不进 v2.3**（§9.1）；v2.3 已 25.5–42 人日，不塞新东西 |
| D7 | 与 v2.4 的关系 | v2.3 与 v2.4 **不并行**；v2.4 子 Agent 在 v2.3 发布后开工（路线图 §4 节奏 6） |
| D8 | 工作量 | v2.3 发布门槛（M1+M2）**25.5–42 人日**；含 M3（ACP+DSH 4–6）为 29.5–48；完整沙箱（6–11）另计 v2.3.1 |

**口径纠正（对照路线图与方案文档）**：

1. 路线图 v2.3 行写「完整沙箱**预研结论落地**（可选）」——预研与 12 条最小加固已在 v2.2 交付（`docs/reviews/sandbox-research.md`、`sandboxMode:'none'` 落盘），v2.3 若做就是**完整执行器**，不是预研。
2. 路线图 MCP「7.5–12 人日」是 C1–C5，**不含** P1-1 跨 run 连接复用（2–4）；本 PRD 把连接复用纳入 M2 并重算为 9.5–16。
3. 路线图模型「15–25 人日」含 S1（1–2，v2.1.1 已完成）；本 PRD 按方案 §3.3 的合计口径重算为 **M1 16–26**：核心合计 15–25 去掉已完成的 S1（1–2）得 14–23，再加 F1 发现（2–3）得 16–26。
4. 完整沙箱工作量：`borrowed-designs` §1 写 5–8 人日，`sandbox-research` §5 分阶段 S0–S4 逐项相加为 **6–11 人日**（0.5–1 + 3–5 + 1–2 + 0.5–1 + 1–2）；**采用较新的 6–11**。

---

## 1. 背景、目标与非目标

### 1.1 背景

v2.2.0 把「生态入口 + 体验补课」做完了，但底层还欠两块：

1. **模型接入层不透明**：模型能力（上下文窗口、最大输出、输入模态、推理等级）由渲染层按 125+ 名称库推断再传给主进程；协议只有 OpenAI Chat Completions；错误只有一句 `API Error: status - body`；没有步骤级重试；思考/推理只有 `kimi-k2.6` 特例。换一家网关或新模型，用户只能靠猜。
2. **MCP 只能跑本地 stdio**：没有远程连接、没有凭据存储（env/headers 无处可放）、没有结构化错误码、每次 run 现连现关；用户配置不了远程 MCP，连上了出问题也看不出原因。

### 1.2 目标（用户价值）

1. **模型更可靠、更可诊断**：模型能力以主进程与用户配置为准；失败有稳定错误码、可重试、可复制诊断；推理等级与网关兼容可配置。
2. **MCP 能连远程、能安全存凭据**：Streamable HTTP + 本地 stdio 两种传输；密钥只写不读、引用解析、全链路脱敏；出错能定位到服务器与错误码。
3. **行为等价优先**：所有改动对现有对话/服务商/工具是「默认行为不变」，只有用户显式配置了新字段才走新路径。

### 1.3 非目标（v2.3 明确不做）

| 不做 | 理由 |
|---|---|
| 子 Agent / 子智能体 | 已排 v2.4（路线图 §6），v2.3 与 v2.4 不并行 |
| 原生 Gemini / OpenAI Responses / Anthropic 适配器 | 7–12 人日且各协议差异大，需求未验证；v2.3 只做 openai-completions 等价抽取 |
| OAuth / 账号登录（MCP 或模型） | 需回调、PKCE、token 刷新、安全评审（4–8 人日），单列 |
| 插件 / 连接器体系、连接器市场 | 与「无打包器、无框架」约束冲突，单独立项 |
| 跨对话记忆 | 涉及隐私与产品决策（是否允许模型写入记忆），未拍板 |
| 自动模型摘要压缩 / 上下文自动压缩 | 3–5 人日且会改对话历史语义，后置 |
| 完整沙箱执行器 | 移出 v2.3，单列 v2.3.1（§3.3） |
| Skills 升级、权限档细化、`web_search`、AGENTS 增强 | 见 §9.1，均不进 v2.3 |
| 替换/默认化外部引擎 Codex | 默认永远自带 Agent（v2.2 已定） |
| 外部引擎 standard 档开放 | 见 §9.3，v2.3 不碰 |
| MCP 资源工具、按需加载、官方连接器、MCP 作为 server 对外 | 后置（方案 §3.5） |

---

## 2. 范围与产品规则

### 2.1 模型接入层核心（M1）

- **模型元数据主进程化**：上下文窗口、最大输出、输入模态、推理等级以 provider 配置为准；未声明时输入模态默认 `["text"]`、**不发送输出上限**（保持现有不变量）；渲染层推断降级为 UI 预检提示，不再是唯一事实来源。
- **设置页可编辑**：模型条目可填上下文窗口 / 最大输出 / 输入模态 / 推理等级；新增「兼容性」折叠区（`maxTokensField`、`systemRole`、`requiresReasoningContentOnAssistantMessages`）；未知字段丢弃、provider id 不可变保持。
- **稳定错误码**：`AUTH / QUOTA / RATE_LIMIT / INVALID_REQUEST / SERVER / CONTEXT_WINDOW_EXCEEDED / EMPTY_RESPONSE / MALFORMED_RESPONSE / STREAM_CLOSED / TIMEOUT / TRANSPORT / MISSING_CREDENTIAL / INVALID_CREDENTIAL / UNKNOWN_MODEL / UNSUPPORTED_OPTION / UNSUPPORTED_REASONING_EFFORT / UNSUPPORTED_CONTENT / CONTENT_REFUSED / ABORTED / HTTP_<status>`；错误卡片展示中文摘要 + code + requestId（脱敏）+「复制诊断」。
- **步骤级重试**：仅在本次尝试**尚未产生可见文本/推理/工具调用且无工具副作用**时重试；默认最多 2 次、可配 0–5；退避 500ms 起、指数增长、上限 10s、±10% 抖动；`Retry-After` 优先；可取消；每次重试写 run 记录 `retry` 并发一次 notice；**与降级阶梯统一尝试预算（单步 ≤5 次）**，避免 3×N 爆炸。
- **推理等级与 compat**：模型可声明 `reasoningEfforts` 与默认等级；会话可选 off/low/high/max；不支持的等级明确拒绝；`kimi-k2.6` 硬编码改为配置表达；compat 开关按 provider 配置生成请求体。
- **协议感知发现**：按协议构造 URL/鉴权；响应体 4MiB 上限；缺凭据返回空列表 + code；候选不落盘；测试连接返回结构化结果（code/status/requestId/latencyMs/model）。
- **行为等价**：`openai-completions` 适配器抽取后，请求体与 SSE 解析除新增可选字段外逐字段等价，现有流式回归原样通过。

### 2.2 MCP v2.2 核心（M2）

- **schema v2**：新增 `transport(stdio|streamable-http)`、`args[]`、`cwd`、`env`、`url`、`headers`、`timeoutMs/startupTimeoutMs/closeTimeoutMs`、`enabled`；旧条目读取兼容（`args` 逗号串只读拆分、`serverName` 生成并去重、`transport` 默认 stdio、`enabled` 默认 true）；**不批量重写旧数据**。
- **serverName 稳定**：保存后不随显示名/编辑变化；同名冲突拒绝；工具命名空间仍 `mcp__<serverName>__<rawName>`，历史工具名不失效。
- **Streamable HTTP**：仅 `http:`/`https:`，拒绝 URL 内嵌凭据；连接/列工具/调用/关闭/探活可用；**不向跨源重定向转发 Authorization**（SDK 若默认跟随则禁用或明确记录为限制）。
- **凭据**：主进程 `safeStorage` 加密存储；渲染层只写不读（密码框/「已配置，不可查看」/更换/清除）；`get-settings` 永不返回明文；`${credential:NAME}` 在连接时解析到 env/headers/args；缺失时服务器状态 `waiting-credentials`，不崩溃、其余服务器继续。
- **脱敏**：错误、notice、run 记录、工具结果对已解析密钥值及其 URL 编码形式替换 `[redacted]`；日志不打印 headers/env 值。
- **结构化错误码**：`MCP_TIMEOUT / MCP_CONNECTION_CLOSED / MCP_SERVER_UNAVAILABLE / MCP_INVALID_RESULT / MCP_REQUEST_FAILED / MCP_CREDENTIALS_UNAVAILABLE / MCP_TOOL_ERROR / ABORTED`；单服务器失败只影响自身并 notice 带 `serverName`/`errorCode`。
- **超时/关闭**：`timeoutMs` 默认 60s 上限 300s、startup 30s、close 5s；取消/关闭受预算约束、超时兜底终止、无残留子进程。
- **连接复用**：懒连接（首次被对话选中时连接）、空闲回收、配置变更/删除/禁用时重建或卸载、重连退避、工具列表变更刷新原子替换、失败保留旧代。
- **安全边界不变**：本地 stdio 命令保存/启用/探活仍需原生确认（展示完整 command+args+cwd）；渲染层不能自报命令静默生效；MCP 工具默认 `ask`、全自动不绕过、只读档拒绝。

### 2.3 通用 ACP + DSH 后端（M3，可选后段）

- 后端注册表支持第二个外部后端 `dsh-acp`；默认仍 `builtin`；Codex 现有行为不变。
- 主进程启动 `dsh --profile acp`，走 `initialize / session/new / session/prompt / session/cancel`；`cwd` 必须是已注册工作区。
- 事件映射：`tool_call`/`tool_call_update` → 工具卡；`usage_update` → 用量；ACP 只发已提交消息块、无逐字 delta，**UI 必须明示「非逐字流式」**。
- 审批：`session/request_permission` → 现有 `#agent-approval-modal`（用先前 `tool_call` 更新补标题/参数）；只回 `allow-once`/`reject`；未知请求 fail-closed。
- 权限：仅开放只读（按真实 DSH 冒烟结论再评估标准）；全自动禁用；ACP 不暴露的 plan/todo/终端/文件系统能力在 UI 明示不提供。
- 失败回退：不可用/崩溃/协议错误 → 明确错误 +「改用自带 Agent 重试」（不丢已输出）；历史外部对话只读可读、可导出。

### 2.4 完整沙箱执行器（**不属 v2.3，单列 v2.3.1**）

- v2.3 保持 v2.2 的 `sandboxMode:'none'` 如实标注与 12 条最小加固，**不引入执行器、不改权限档结构**。
- 完整执行器按 `sandbox-research.md` §5 的 S0–S4 落地（契约冻结 → Windows 受限令牌 PoC → 权限预设接线 → 错误模型 → 边界验证），6–11 人日，需真实 Windows helper 与独立安全评审。
- 验收沿用 `sandbox-research.md` §5.3；Windows 后端固定上报 `partial`，不得宣称 `full`。

---

## 3. 里程碑拆分与最终建议

### 3.1 建议：两个发布门槛 + 一个可选后段

| 里程碑 | 内容 | 发布门槛 | 估算 |
|---|---|---|---:|
| **M1 模型接入层核心** | A1 适配器抽取 + C1 元数据 + C2 推理等级 + C3 compat + D1 错误码/重试 + F1 发现 + 回归测试 | **是** | 16–26 人日 |
| **M2 MCP v2.2 核心** | C1 schema v2 + C2 HTTP + C3 凭据 + C4 错误码/状态/关闭 + C5 测试 + P1-1 连接复用 | **是** | 9.5–16 人日 |
| **M3 通用 ACP + DSH** | 后端注册表扩展、DSH 进程与协议、事件映射、审批桥、权限映射、回退 | 否（可选后段） | 4–6 人日 |
| **（v2.3.1）完整沙箱** | `sandbox-research.md` §5 S0–S4 | 另版 | 6–11 人日 |

**为什么这样拆**：

1. **两个门槛已经接近一版的上限**。M1 16–26 + M2 9.5–16 = **25.5–42 人日**（约 5–8 周），已超过路线图「3–4 周」的预期。再塞 ACP/DSH 与沙箱，周期会拉到 8–11 周，发布节奏失控。
2. **M1 与 M2 互不依赖，可并行**：模型接入改 `llm/` 与 `loop.js` 的请求/错误路径；MCP 改 `mcp/`、`mcpClient.js`、`ipc.js` 的 MCP 段。两者共用 `ipc.js`/`agentUi.js` 但改动点不重叠，适合两条线并行、各自独立验收与回滚。
3. **ACP/DSH 不属「底层质量」**，它是 v2.2 外部引擎的第二个后端；依赖真实 DSH 冒烟，和 M1/M2 无代码依赖。放成可选后段，M1+M2 完成即可发版，不被它拖住。
4. **完整沙箱是安全专项**，需要独立安全评审与 Windows helper 实机验证；且会改 `permissionState` 数据结构（沙箱×审批两维），与 v2.3 的模型/MCP 改动不在同一风险面。混批会让「出问题该回滚谁」无法判断。
5. **不把 ACP 放 M1/M2 并行**：ACP 需要改 `external/backendRegistry.js`、`agentUi.js` 的外部徽标与权限档，与 M1/M2 的 UI 改动有交叉；并行会放大 `agentUi.js` 冲突。

### 3.2 若用户坚持「M3 = 沙箱 + ACP/DSH」进 v2.3

可行但代价明确：周期从 5–8 周延到 8–11 周；且 M3 内两项互不依赖，建议至少拆成 M3a（ACP/DSH）与 M3b（沙箱）分别验收。**本 PRD 不推荐**。

### 3.3 M1 内部顺序（建议）

A1（抽适配器，行为等价）→ C1（元数据主进程化）→ D1（错误码/重试）→ C2（推理等级）→ C3（compat）→ F1（发现）→ T1（回归/测试迁移）。每步可独立提交与回滚；A1 是其余各项的前置。

### 3.4 M2 内部顺序（建议）

C1（schema v2）→ C3（凭据，先于暴露 env/headers 的 UI）→ C2（HTTP transport）→ C4（错误码/状态/关闭加固）→ P1-1（连接复用）→ C5（测试与回归）。C5 贯穿全程。

---

## 4. 验收标准（逐条可检查，共 30 条）

### 4.1 M1 模型接入层核心（AC-1..AC-12）

1. **AC-1 行为等价**：给定旧 provider 配置（缺新字段），当发送消息，则请求体/流式/工具/降级行为与 v2.2.0 一致；五条全量回归通过。
2. **AC-2 元数据主进程权威**：给定模型条目未声明上下文窗口/输入模态，当发送消息，则主进程按默认值处理（输入模态 `["text"]`、不发送输出上限）；渲染层传入的 `modelCapabilities` 不作为唯一事实。
3. **AC-3 设置页可编辑**：给定服务商详情，当填写上下文窗口/最大输出/输入模态/推理等级并保存，则保存成功且重载后仍在；未知字段被丢弃；provider id 不可变保持。
4. **AC-4 稳定错误码**：给定 401/403、429、5xx、超时、连接中断、空响应、上下文溢出，当请求失败，则分别得到 `AUTH`/`RATE_LIMIT`/`SERVER`/`TIMEOUT`/`TRANSPORT`/`EMPTY_RESPONSE`/`CONTEXT_WINDOW_EXCEEDED`；错误卡片展示中文摘要 + code + requestId。
5. **AC-5 步骤级重试**：给定请求在无可见输出/无工具副作用前失败且错误可重试，当重试策略生效，则默认最多 2 次（可配 0–5）、退避 500ms 起指数上限 10s、`Retry-After` 优先、可取消；每次重试写 run 记录 `retry` 并发一次 notice；耗尽后报错。
6. **AC-6 尝试预算**：给定同一步既触发重试又触发降级阶梯，当连续失败，则单步总尝试次数 ≤5，不出现 3×N 爆炸。
7. **AC-7 推理等级**：给定模型声明 `reasoningEfforts`，当会话选择 off/low/high/max，则请求按等级构造；选择未声明的等级时被拒绝并提示 `UNSUPPORTED_REASONING_EFFORT`；`kimi-k2.6` 特例已移除。
8. **AC-8 compat 开关**：给定配置 `maxTokensField`/`systemRole`/`requiresReasoningContentOnAssistantMessages`，当构造请求体，则按配置生效；未配置时与 v2.2.0 请求体逐字段等价。
9. **AC-9 空响应不是成功**：给定流以 `stop` 结束但无任何内容块，则得到 `EMPTY_RESPONSE`（可重试），不写入空助手消息。
10. **AC-10 错误脱敏**：给定错误消息/run 记录/诊断文本，则不含 API Key、Authorization、完整 endpoint query。
11. **AC-11 适配器抽取等价**：给定 `openai-completions` 适配器，则与旧路径的请求体与 SSE 解析逐字段等价（除新增可选字段），现有流式回归测试原样通过。
12. **AC-12 协议感知发现**：给定点击「获取模型列表」，则按协议构造 URL/鉴权、响应体 4MiB 上限；缺凭据返回 `{ok:true, models:[]}` + `MISSING_CREDENTIAL`；候选不落盘、不写日志 key；测试连接返回结构化 `{ok, code?, status?, requestId?, latencyMs, model}`。

### 4.2 M2 MCP v2.2 核心（AC-13..AC-24）

13. **AC-13 schema v2**：给定旧 MCP 条目 `{id,name,command,args:"-y, pkg"}`，当读取，则 `args` 只读拆为数组、`serverName` 生成并去重、`transport` 默认 stdio、`enabled` 默认 true；旧数据不被批量重写。
14. **AC-14 serverName 稳定**：给定已保存的 `serverName`，当修改显示名，则工具命名空间不变；同名冲突被拒绝；历史工具名不失效。
15. **AC-15 Streamable HTTP**：给定 `transport:'streamable-http'` 与合法 URL，当连接/列工具/调用/探活，则可用；非 http(s)、URL 内嵌凭据被拒绝；跨源重定向不转发 Authorization。
16. **AC-16 凭据存储**：给定保存 MCP 密钥，则主进程加密存储；`get-settings`/列表/详情只返回「是否已配置」，永不返回明文；渲染层无法读回。
17. **AC-17 引用解析**：给定 `env/headers/args` 含 `${credential:NAME}`，当连接，则解析为实际值；缺密钥时服务器状态为 `waiting-credentials`，其余服务器继续；保存密钥后下次连接生效。
18. **AC-18 脱敏**：给定错误/notice/run 记录/工具结果，则已解析密钥值及其 URL 编码形式被替换为 `[redacted]`；日志不含 headers/env 值。
19. **AC-19 结构化错误码**：给定超时、连接关闭、服务器不可用、结果不合法、请求失败、凭据缺失，则分别得到对应 `MCP_*` 错误码；单服务器失败只影响自身并发 notice 带 `serverName`/`errorCode`。
20. **AC-20 超时与关闭**：给定 `timeoutMs` 默认 60s（上限 300s）、startup 30s、close 5s，当调用/取消/关闭，则受预算约束、超时兜底终止、无残留子进程。
21. **AC-21 状态展示**：给定设置页 MCP 列表，则显示每服务器状态（未测试/可用/不可用/已禁用/等待凭据）+ 最近错误（脱敏）+ 工具数；探活支持远程。
22. **AC-22 连接复用**：给定服务器被多个 run 使用，则懒连接、空闲回收、配置变更/删除/禁用时重建或卸载、重连退避、工具列表变更刷新原子替换、失败保留旧代。
23. **AC-23 安全边界保持**：给定保存/启用/探活本地 stdio 命令，则仍需原生确认并展示完整 command+args+cwd；渲染层不能自报命令静默生效；MCP 工具默认 `ask`、全自动不绕过、只读档拒绝。
24. **AC-24 回归**：给定 v2.2.0 的 MCP 管理、按对话选择、审批、超时、输出上限，当升级到 v2.3，则行为不回归；五条全量回归通过。

### 4.3 M3 通用 ACP + DSH（AC-25..AC-30，可选后段）

25. **AC-25 后端可扩展**：给定新增 `dsh-acp`，当打开引擎菜单，则出现该后端；默认仍 `builtin`；Codex 现有行为不变。
26. **AC-26 DSH 启动与握手**：给定已配置并启用 DSH，当在已绑定工作区的对话选择 DSH，则主进程启动 `dsh --profile acp` 并完成 `initialize/session/new/session/prompt`；`cwd` 为工作区真实路径；无工作区不启动。
27. **AC-27 ACP 事件映射**：给定 DSH 返回 `tool_call`/`tool_call_update`/`usage_update`，则映射到工具卡与用量；无逐字 delta 时 UI 明示「非逐字流式」。
28. **AC-28 ACP 审批透传**：给定 `session/request_permission`，则弹出 `#agent-approval-modal` 并用先前 `tool_call` 更新补全标题/参数；只回 `allow-once`/`reject`；未知请求 fail-closed。
29. **AC-29 权限与能力边界**：给定 DSH 对话，则仅开放只读（标准按真实冒烟结论再评估）、全自动禁用；ACP 不暴露的 plan/todo/终端/文件系统能力在 UI 明示不提供。
30. **AC-30 失败回退与只读降级**：给定 DSH 不可用/崩溃/协议错误，则显示明确错误 +「改用自带 Agent 重试」（不丢已输出）；历史外部对话只读可读、可导出。

---

## 5. 数据兼容

| 数据 | v2.3 变化 | 兼容策略 |
|---|---|---|
| `settings.providers[]` | 模型条目新增可选字段（上下文窗口/最大输出/输入模态/推理等级/compat） | 只增不改；旧条目缺字段走默认值；`allModels` 仍为 JSON 字符串；未知字段丢弃；provider id 不可变 |
| `settings.mcpServers[]` | 新增 `transport/args[]/cwd/env/url/headers/timeout*` | 只增不改；旧 `args` 逗号串只读兼容；`serverName` 生成后稳定；不批量重写旧数据 |
| MCP 凭据 | 新增主进程独占 `mcpCredentials`（safeStorage） | 不进导出、不进 `settings` 载荷、渲染层不可读；回滚后旧版本忽略该键 |
| run 记录 | 新增 `failure`/`retry`/`usage` 分桶字段（可选） | 只增不改；旧 run 记录缺字段按旧语义读取；`sandboxMode:'none'` 保持 |
| 导出 / 导入 | `schemaVersion` **保持 2** | 导出不含凭据；导入忽略未知字段；旧 JSON 可导入 |
| 回滚 | 回滚到 v2.2.0 | 新字段被忽略；provider/MCP 旧字段仍可读；已保存的远程 MCP 条目在旧版本按 stdio 处理会失败但**不崩溃**，需在发布说明写明 |

**回滚要求**：回滚到 v2.2.0 后，现有对话、旧 provider、stdio MCP 服务器可用；远程 MCP 服务器条目保留但不可用（不崩溃）；不丢数据。

---

## 6. UI 入口清单

| 位置 | 元素 | 说明 |
|---|---|---|
| 设置页 → 服务商详情 | 模型条目：上下文窗口、最大输出、输入模态、推理等级 | 新增字段；留空用默认值 |
| 设置页 → 服务商详情 | 「兼容性」折叠区：`maxTokensField`、`systemRole`、`requiresReasoningContent` | 默认收起，不配则行为不变 |
| 设置页 → 服务商详情 | 「测试连接」结果：中文摘要 + code + requestId +「复制诊断」 | 复用现有按钮，改结果展示 |
| 设置页 → 服务商详情 | 「获取模型列表」按协议感知；缺凭据提示 | 复用现有按钮 |
| 对话页输入区 | 推理等级选择（off/low/high/max） | 替代/补充现有「深度思考」开关；模型未声明等级时不显示 |
| 设置页 → MCP 表单 | 传输类型（stdio / Streamable HTTP）、URL、Headers、Env（密钥引用，密码框只写）、超时 | 新增字段；密钥「已配置，不可查看」+ 更换/清除 |
| 设置页 → MCP 列表 | 状态列（未测试/可用/不可用/已禁用/等待凭据）+ 工具数 + 最近错误 | 新增展示 |
| 错误卡片 / 状态行 | code、requestId、「复制诊断」、「第 N 次重试」 | 复用现有错误区 |
| 设置页 → 外部引擎 | DSH 引擎卡片（若 M3 交付） | 与 Codex 卡片并列，标「实验性」 |
| 对话头部 | 引擎徽标支持 DSH（若 M3 交付） | 复用现有徽标 |

---

## 7. 测试要点

1. **单测**：适配器抽取（请求体/SSE 解析逐字段等价）、错误分类与错误码、重试策略（可重试码/退避/Retry-After/取消/预算上限）、能力解析与默认值、推理等级映射、compat 请求体、发现（协议 URL/4MiB/凭据门控）；MCP schema v2 归一化、凭据引用解析与脱敏、HTTP transport（回环夹具）、错误码、关闭预算。
2. **Electron 真实链路**：现有 `test:electron` 60 项不回归；新增远程 MCP 回环服务器用例；外部引擎 Codex 现有用例不回归。
3. **回归（发布门槛）**：`npm test`（40 套件 / 560 项基线只增不减）、`test:electron` 60、`test:agent` 48+1+3、`test:stress` 7+1、`agent-only` 27；同步更新 `docs/test-change-log-v2.md`。
4. **安全评审（独立）**：MCP 凭据存储与 HTTP transport、渲染层不可读密钥、脱敏完整性、stdio 命令确认不可绕过。
5. **回滚验证**：装回 v2.2.0 打开 v2.3 产生的数据，确认旧对话/旧 provider/stdio MCP 可用、不崩溃。
6. **手工矩阵**：真实服务商下测试连接/发现/推理等级（可选，环境变量开关控制）。

---

## 8. 人力估算与风险

**估算（单人净开发，含单测）**：

| 里程碑 | 内容 | 人日 |
|---|---|---:|
| M1 | 模型接入层核心（A1+C1+C2+C3+D1+F1+T1） | 16–26 |
| M2 | MCP v2.2 核心（C1–C5 + P1-1 连接复用） | 9.5–16 |
| **v2.3 发布门槛合计** | | **25.5–42** |
| M3（可选后段） | 通用 ACP + DSH | 4–6 |
| v2.3.1（另版） | 完整沙箱执行器 S0–S4 | 6–11 |

加独立验收、UI 走查、安全评审、发布约 2–3 人日。**M1 与 M2 可并行**，并行时日历周期约 4–6 周；串行约 6–9 周。

| 风险 | 影响 | 缓解 |
|---|---|---|
| 适配器抽取破坏现有流式行为 | 所有对话回归 | A1 先做行为等价、逐字段断言；现有回归测试原样通过为门槛 |
| 重试重复计费 | 用户账单超预期 | 仅无可见输出前重试；默认 2 次；统一尝试预算 ≤5；记录审计 |
| 重试与降级阶梯叠加 | 请求爆炸 | 单步总尝试 ≤5（AC-6） |
| MCP 凭据泄露 | 安全事故 | 主进程独占、只写不读、全链路脱敏、独立安全评审 |
| 远程 MCP 重定向转发 Authorization | 凭据外泄 | 禁止跨源重定向转发；无法保证则禁用自动重定向并记录限制 |
| MCP 连接复用引入常驻进程泄漏 | 资源占用 | 空闲回收、关闭预算、退出清理、测试断言无残留 |
| 模型元数据/推理等级与网关不匹配 | 请求失败 | 未声明走默认；compat 可配；错误码可诊断 |
| 旧 provider 配置字段不统一 | 读取崩溃 | 归一化读取、缺字段默认值、不批量重写 |
| v2.3 工作量超预期 | 周期拉长 | M3 降为可选后段；沙箱移出；按里程碑独立回滚 |

---

## 9. 回答路线图 §5 待确认项

> 路线图 §5 第 1/2/3/5 条已在 v2.2 期间解决（Codex 先接、默认工作区已实现、审批复用 `#agent-approval-modal`、子 Agent 排 v2.4）。只剩第 4 条「v2.3 范围」需本 PRD 给结论。

### 9.1 v2.3 范围：Skills / sandbox / 权限档细化 / `web_search`

| 项 | 建议 | 理由 |
|---|---|---|
| Skills 升级（3–5 人日） | **不进 v2.3**，后置 v2.3.2 或 v2.4 后 | 牵动提示词/工具/权限三处，与模型/MCP 无依赖；v2.3 已 25.5–42 人日 |
| 完整沙箱执行器（6–11） | **不进 v2.3**，单列 v2.3.1 安全专项 | 需真实 Windows helper 与独立安全评审；改 `permissionState` 数据结构，风险面不同 |
| 权限档细化（2–4） | **不进 v2.3**，与沙箱同批 v2.3.1 | 沙箱未落地就重构「sandbox×approval」预设是空转 |
| `web_search`（2–4） | **后置** | 需接搜索 API 与密钥管理、SSRF 策略；现有 `fetch_url` 已覆盖抓取 |
| AGENTS.md 增强 / 工具输出提醒（各 1–2） | **不进 v2.3**；若 M1+M2 提前完成且有余量，作为 v2.3 后段小项 | 低成本但不解决本版核心问题 |

### 9.2 为什么不在 v2.3 顺手做这些

v2.3 的本质是「把底层做扎实」：模型接入层要重写请求构建/错误/重试，MCP 要动传输与凭据。这两块已经让 `loop.js`、`ipc.js`、`agentUi.js` 处于高风险改动期；再塞 Skills/权限/沙箱会同时改同一批文件，回归面互相污染。**先让底层稳定一版，再在 v2.3.1/v2.4 做体验与安全专项。**

### 9.3 外部 Codex「standard 档」是否在 v2.3 处理

**建议：v2.3 不碰，保持只读；单列待办，不占 v2.3 排期。**

- 现状：v2.2.0 外部引擎 `permissionModes:['readonly']`，请求 standard 被降为 readonly 并发 notice。
- 卡点：真实 Codex 冒烟（`docs/agent-v2.2-standard-smoke-report.md`）显示，用户真实配置 `[windows] sandbox = "elevated"` 下，普通写命令被 Codex 沙箱直接拒绝且**不发审批请求**、普通联网命令也不发审批；这是 Codex 自身行为，不是 chat-in-one 能改的。
- 若要开放，必须先由产品决定二选一：① 接受「Codex 行为随其自身配置变化」并在 UI 如实标注（需再冒烟确认普通写命令的审批路径）；② 永久只读。两种都要改外部引擎 UI/文档并重新冒烟，属独立小任务（约 0.5–1 人日评估），不应塞进 v2.3 的模型/MCP 改造。
- v2.3 只需保证不回归：外部引擎保持只读、`standard` 继续降级并提示。

---

## 10. 与其他文档的对应关系

| 文档 | 职责 | 与本文关系 |
|---|---|---|
| `docs/agent-v2.3-prd.md`（本文） | 要什么、不做什么、验收与优先级 | — |
| `docs/agent-v2.2-model-integration-dsh.md` | 模型接入层技术方案 | 技术细节以它为准；本文只约束用户可见行为与验收 |
| `docs/agent-v2.2-mcp-external-dsh.md` | MCP 与外部连接技术方案 | 同上 |
| `docs/reviews/sandbox-research.md` | 沙箱预研与 v2.3+ 阶段划分 | 沙箱移出 v2.3，单列 v2.3.1，验收沿用 §5.3 |
| `docs/agent-v2.1-v2.2-roadmap.md` | 版本节奏 | 本 PRD 对 v2.3 范围做了裁剪与重算（§0 口径纠正） |
| `docs/agent-v2.2-borrowed-designs.md` | 借鉴清单 | §1/§3/§6/§8/§9/§10 的取舍见 §9.1 |

**冲突裁决**：技术细节以技术方案为准；用户可见行为与验收以本 PRD 为准。若实现中发现与 AC 冲突，以 AC 为准并回写技术方案。

---

## 11. 已拍板（2026-12-19，用户确认）

1. **沙箱执行器与 ACP/DSH 都在 v2.3 内并行实现，不后置**：用户明确要求「应该都是线实现」。v2.3 范围恢复为四条并行线：M1 模型接入层核心（16–26 人日）、M2 MCP v2.2 核心（9.5–16 人日）、M4 完整沙箱执行器（S0–S4，6–11 人日）、M5 通用 ACP + DSH 后端（4–6 人日）。各自独立验收，M1/M2 先出，M4/M5 并行推进；周期按 8–11 周预期。
2. **v2.3 不碰外部 Codex 的 standard 档（保持只读）**：✅ 同意。卡点是用户 Codex 配置 `[windows] sandbox="elevated"` 下写命令被沙箱直接拒绝不发审批（Codex 自身行为），单列小任务待产品二选一。
3. **M1/M2 并行开发**：✅ 同意。M1 模型接入层与 M2 MCP 核心并行，各自独立验收。

**对里程碑的影响**：v2.3 发布门槛 = M1 + M2 + M4 + M5 四条线（并行推进）；M3（推理/compat/发现）随 M1 之后；标准档仍只读。
