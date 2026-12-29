# LightPilot v2.6.7 发布说明

发布日期：2026-12-29 · 适用平台：Windows 10/11 x64 · 版本：v2.6.7（前序 v2.6.6）· 新仓库地址：https://github.com/zhtdbobo/LightPilot

本版本正式将软件整体更名为 **LightPilot**（Light 家族桌面 AI Agent 工作台），并带来 DSH / Codex 风格的权限胶囊菜单与全新重写的项目 README 与实机截图。

## 1. 软件正式更名为 LightPilot（平滑升级、数据零丢失）

- **安装包与可执行文件更名**：安装包改为 **`LightPilot-Setup-2.6.7.exe`**，安装后的主程序为 **`LightPilot.exe`**，默认安装目录为 `%LOCALAPPDATA%\Programs\LightPilot`。
- **快捷方式与托盘更名**：桌面与开始菜单快捷方式均为 **`LightPilot`**，窗口标题、任务栏名称与系统托盘悬停提示统一为 **`LightPilot`**。
- **用户数据无缝继承**：启动入口（`main.js`）在最早阶段将 `userData` 显式固定到原有目录 **`%APPDATA%\chat-in-one`**，避免 `productName` 变更导致 Electron 默认数据目录切到新目录。因此**你的历史对话、API Key（safeStorage 加密存储）、技能、专家角色缓存与运行记录全部原样保留**，无需手动迁移。默认工作区路径仍沿用 `文档\chat-in-one\workspace`。
- **升级链路兼容**：NSIS `appId` 保持 `com.chatinone.app` 不变，Windows 安装注册表与卸载/升级识别连续。GitHub 仓库由 `zhtdbobo/chat-in-one` 更名为 `zhtdbobo/LightPilot` 后，GitHub 会自动将旧仓库及旧 Release 下载链接重定向到新仓库（已实测官方与 gh-proxy 镜像均返回新版本清单）。

## 2. DSH / Codex 风格权限胶囊菜单

- 输入框权限控件升级为**胶囊按钮 + 向上弹出菜单**：盾牌图标 + 当前档位文字 + 展开箭头（展开时朝上），菜单为三项：
  - **仅可查看**（只读档）
  - **工作区内修改**（标准档，默认）
  - **完全权限**（全自动档）
- 当前生效项在右侧打 **`✓`** 标记；点击外部或按 `Esc` 收起菜单；无可用工作区或外部引擎对话下不可用的档位自动在菜单里置灰。
- 完整保留原有权限逻辑：全自动仍需确认弹窗与原生确认、本会话内切换对话保留本对话档位、只读命令白名单免弹窗、审批「本次对话不再询问」会话内记忆等全部不变。

## 3. README 重构与实机截图

- README 改为现代开源模版（Logo、动态 Release 徽章、目录、简介、亮点、界面预览、快速开始、使用指南、架构、开发测试与通用发布流程）。
- **移除所有按版本堆叠的更新小节**，版本变更统一在 GitHub Releases 发布说明中维护。
- 更新仓库内 6 张真实渲染界面截图与 Logo，并清理了旧 README 中已过时的 MCP 选择器、侧边栏导入导出等描述；GitHub About 简介与主题标签同步更新。

## 兼容与说明

- `schemaVersion` 保持 2；npm 内部包名与 `appId` 保留 `chat-in-one` / `com.chatinone.app` 以保证安装与数据兼容，用户可见的软件名称全部为 LightPilot。
- Windows 沙箱仍为部分隔离（只限制工作区写入，读取与网络不受限）；MCP 工具默认仍需审批。

## 验证结果（本机实跑）

- `npx jest --ci --runInBand --no-coverage`：✅ 86 套件 / 1131 项通过（exit 0）
- `npm run test:electron`（73 项）、`npm run test:agency`（10 项）、`npm run test:agent-only`（27 项）：✅ 全部 exit 0
- 新权限菜单真实点击联动测试：打开菜单、切换只读/标准、胶囊文案与内部权限同步正确，零未捕获 JS 异常
- 本机干净升级实测：卸载旧 `chat-in-one`（保留数据）→ 安装 `LightPilot-Setup-2.6.7.exe` → 生成 `LightPilot.exe` 与 `LightPilot.lnk` 桌面/开始菜单快捷方式 → 运行进程名 `LightPilot`、窗口标题 `LightPilot`、数据目录仍读取 `%APPDATA%\chat-in-one`（对话数与密钥前后一致，未创建新空数据目录）。

## 安装包哈希

- `LightPilot-Setup-2.6.7.exe`（安装包，119,555,017 字节）SHA256：`f47320d3e468fd15e7940fe3383f1e8da56da641dcf9c940043bfb38c523e01c`
- `LightPilot-Setup-2.6.7.exe.blockmap`（差量块映射，125,161 字节）SHA256：`f434d26fe495d8aedef10bb5fc7ac9e91b6591150ee11b50da4e43d58e869b23`
- `latest.yml`（自动更新清单，349 字节）SHA256：`c6901baa3be688e8f239e2656b50a21ff4da0f7fcbf0b350601afe1de8530c40`

安装包 SHA512（已核对与 `latest.yml` 一致）：`kaSQ1BbbHr7O2oNhW0opSQDN+7rUWqd0yYWxAOKg3j2WcKX06L7CO2seofuFTusyf23XKFBvnEKU0FZnYimXdw==`
