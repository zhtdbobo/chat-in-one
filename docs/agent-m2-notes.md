# Agent v1 M2 实施说明与接受风险

日期：2026-12-14 · 关联：`docs/agent-decisions-v1.md`、`docs/reviews/security-review.md`、`docs/agent-upgrade-plan.md §8 M2`

## 已完成的安全硬化

- 路径：模型路径仅接受相对路径；拒绝绝对/盘符相对/UNC/`\\?\`/`\\.\`/NUL/ADS(`:`)/控制字符/尾点尾空格/Windows 保留设备名；`realpath` 最近存在祖先 + 段边界判定；文件工具在 `prepare` 与 `execute` 均复核；`grep`/`list_dir` 跳过出根 symlink/junction。
- 敏感文件：`read_file`/`write_file`/`edit_file`/`grep` 对 `.env*`（`.env.example`/`.env.sample`/`.env.template` 除外）、`*.pem/*.key/*.p12`、`id_rsa*`、`.npmrc`、`.git-credentials`、`.ssh/**`、`.aws/**`、`.config/**` 等按规范化路径大小写不敏感硬拒绝（`sensitive_file_blocked`），不发起审批。
- 受保护写路径：`.git`、`.git/config`、`.git/hooks/**`、`.git/info/**` 规范化后拒绝（`protected_path`）。
- `fetch_url`：`node:http/https` 自定义 `lookup` 一次 DNS 解析并校验全部地址后钉住连接；完整 IPv4/IPv6 映射/保留段清单；手动重定向 ≤5 跳且每跳校验；仅 GET；不发 Cookie/Authorization；流式读取超过 2MB 即中止。`allowPrivateNetworkFetch` 仅作主进程测试注入字段，渲染层不可读/不可写。
- 审批：仅 `allow_once|deny`；`cancelled` 仅由 run 取消产生；待审批项仅驻留主进程内存；重复/过期/非法响应幂等失败；审批事件包含 `operation`/`target`/`diff`/`impact`/`purpose`；写/编辑在审批前生成内容哈希快照，执行前复核路径与文件状态，不一致返回 `stale_approval` 且不写入。
- 原子写入：同目录随机名 `wx` 临时文件 + fsync + rename；失败清理临时文件，不回退直接写；保留原换行风格；拒绝二进制/非 UTF-8。
- 命令：`cwd` 仅工作区内；Windows 使用绝对路径 `System32\cmd.exe`（`/d /s /c`，`windowsVerbatimArguments` 保持展示命令原文）；最小环境变量（含 `NoDefaultCurrentDirectoryInExePath=1`）；输出 256KB 头尾截断；超时/取消用 `taskkill /T /F` 终止进程树；非零退出码返回 `ok:false` 与 `exitCode`。
- 设置：`get-settings` 仅向渲染层暴露 `agent.version/maxSteps`；`save-settings` 仅接受并夹紧 `maxSteps`（1–50），其余 Agent 字段保持主进程已有值；未知/冲突字段不落入安全策略。旧 `settings.agent` 默认字段为兼容既有 M1 验收测试保留，但不再被渲染层写入，也不参与任何权限策略。
- 运行记录：`runId` 校验与路径包含；分页夹紧；退出时待审批追加 `approval-decision{cancelled, by:'run'}`；保留策略（200 个 / 30 天，interrupted 不自动删除）；`tool-start` 用于区分未执行与结果未知。
- 退出：`before-quit` 使用 `preventDefault` + 有界等待（取消 run/审批/命令进程树 ≤1.6s，清理 MCP ≤0.3s）后再真正退出；页面重载与渲染进程崩溃取消该窗口所有 run；强制退出由启动 `markInterruptedRuns` 补偿。

## 按裁决保留/接受的残余风险

1. **普通聊天 MCP 维持现状（A-6）**：本期 Agent 循环不接入 MCP，也不把 MCP 工具注册进 Agent 工具表；但普通聊天现有“两轮 MCP 调用零确认”的行为按裁决保持不变（`docs/agent-decisions-v1.md §2`）。该项为已知安全缺口，需在后续独立补丁版本中通过主进程确认/工具调用审批收口；测试仍保留 `test/unit/stream*.test.js` 的现有断言。
2. **`run_command` 不是沙箱**：仅约束 `cwd` 于工作区，命令经用户完整查看并批准后以当前用户权限运行，可访问工作区外文件与网络；审批弹窗展示完整命令、工作目录与影响说明。
3. **`fetch_url` 自动抓取的残余外带风险**：敏感文件已硬拒绝且 SSRF 防护/重定向校验/DNS 钉住已实现，但恶意仓库内容仍可能诱导模型把非敏感数据编码进 URL 发往外网；本版按裁决不提供渲染层可改的“抓取需确认”开关，仅在系统提示中要求不得把文件内容/密钥写入 URL，并在工具卡片中展示目标。
4. **运行记录与聊天摘要为本机明文**：工具参数/结果、文件内容与命令输出保存在 `userData/agent-runs` 与 `chats` 中，受系统账户与磁盘加密保护；保留策略限制数量与天数。
5. **窗口销毁取消的边界**：正常退出由 `before-quit` 有界清理；页面重载与渲染进程崩溃会取消 run；强制 `app.exit` 等无法执行清理的崩溃由下次启动标记 `interrupted` 处理（`destroyed` 事件不作为强制退出取消依据，以免破坏崩溃恢复语义）。
6. **上次验收测试兼容**：`test/unit/agent-m1-acceptance.test.js` 断言 `settings.agent` 默认值包含 `mcpToolPolicy`、`allowPrivateNetworkFetch` 等字段，为保持原 191 项不回归，这些键仍由 `initStore` 补齐并保存于主进程 store；但它们不对渲染层暴露、不可由 `save-settings` 修改，代码中也不存在 `allow_session`、`targetKey`、MCP Agent 策略或 `mcpBridge`。
