---
name: dsh-upgrade-plugin
description: 当 DeepSeek Harness（DSH）升级后插件或 bundle 无法加载、因 engines.dsh 版本声明被拒、或 API 兼容性报错时，用于排查原因并修复本地 link/file 源码插件。加载本技能不代表用户授权修改。
---

# DSH 升级后插件兼容性排查（在 LightPilot 中使用）

本技能提供排查顺序。你当前通过 LightPilot 的文件/命令工具操作：**加载本技能不授权修改**，先查清并报告结论，只有用户明确要求修复时才动文件；绝不直接修改 `app.asar` 打包内的文件或 profile `node_modules` 里的 registry 安装副本。

## 1. 找到被拒的插件与准确原因

1. 向用户索要 DSH 启动窗口/日志中的拒绝行（LightPilot 会话通常不在 DSH 进程内，拿不到 DSH 的 `plugin_manager` 工具）：
   - `dsh: skipping profile bundle "<name>": <reason>` → 整个 bundle 因声明被拒；
   - `dsh: disabling profile plugin <row id 或模块名>: <reason>` → 某一行插件被禁用。
   - 注意：`enabled` 只代表用户保存的开关，不代表兼容；用户自己关掉的行在被拒行恢复前仍然是停用状态。
2. 读取 `$env:USERPROFILE\.dsh\profiles\<profile>\package.json` 中 `dependencies` 与 `dsh.profile.bundles`，确认被拒包在 profile 中解析到的版本和来源：
   - 看 `dependencies` 的版本说明符或本地 `link:` / `file:` 路径；
   - 用 PowerShell `Get-Content` 或 Node `fs.readFileSync`（普通 node 可读 `.dsh\profiles\...`）读取该包 `package.json` 中的 `engines.dsh`、`peerDependencies`（`@deepseek-ai/*` 依赖范围）。
3. 查正在运行的 DSH 实际版本（只读，借助 Electron `ELECTRON_RUN_AS_NODE=1` 读 asar，方法见同名知识：用 DSH 自带 `DeepSeek Harness.exe` 执行临时 Node 脚本）：
   - 读 `<安装>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh\package.json` 的 `version`。
   - 若拒绝日志里的版本号与你刚查的不同，说明 profile 里解析到了另一份缓存/旧副本，先把这一点报告用户。

## 2. 分类原因

- **声明过旧（Stale requirement）**：`engines.dsh`（或相关 peer 范围）写死了较窄的旧版本区间，把新版本排除在外；核对新版本的发布说明/升级指南（如包内 `docs/upgrade-guide/`）确认插件用到的宿主表面（Host exports、配置字段、工具/事件接口）没有被改名或移除。
- **接口真变更（Changed surface）**：插件用到的接口在新版本里改了名字、签名、默认行为或配置 schema。从安装目录对应包 `README.zh.md` 与 `lib/` 源码找到新写法，逐处对应修改；不要只改版本号蒙混过关。

## 3. 按来源决定能改哪里

- **`link:` 或 `file:` 指向用户本地源码目录**：
  - 先确认真实路径属于用户的插件工程（在工作区内可直接用 `read_file`/`edit_file`；在工作区外必须先向用户说明并取得同意，必要时用 `run_command` 提权审批）；
  - 声明过旧则谨慎放宽 `engines.dsh`（例如改为覆盖目标新版本的区间，保留合理下界），并在改前确认没有已知的破坏性变更；
  - 接口变更则改源码；若包发布/运行用的是编译产物（如 `lib/`，`package.json` 的 `main` 指向 `lib/index.js`），改完必须在插件目录运行其构建脚本（如 `npm run build` 或 `pnpm run build`）重新编译，并跑它自带的测试。
- **registry 安装的包（npm 版本号依赖）**：不直接改 `profiles\<profile>\node_modules` 下的副本（下次安装/更新会被覆盖且破坏包完整性）。报告用户需要升级该插件到支持当前 DSH 的版本（在 DSH 插件页/包管理器操作），或由用户决定是否暂时回退。
- **DSH 安装包自身（`app.asar` 内文件）**：只读查证，绝不修改安装包。

## 4. 重新启用与验证

1. 修改完成后报告：改了哪个文件、`engines.dsh` 前后对比、构建是否通过。
2. 如果插件之前因不兼容被用户手动关闭，提醒用户在 DSH 插件页重新启用；不要替用户静默改 `cordis.patch.yml` 或 profile 开关。
3. 请用户重启 DSH（或按对应 bundle 的生效方式重新加载）后，核对启动日志不再出现 `skipping profile bundle` / `disabling profile plugin`，并实际用一次该插件的核心功能确认可用。
4. 版本豁免（强行忽略版本声明）只是风险接受，**不等于修复**；只有用户明确了解风险并要求时才考虑，且优先改源码适配。
