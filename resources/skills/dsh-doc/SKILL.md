---
name: dsh-doc
description: 查询或开发 DeepSeek Harness（DSH）本身、编写/调试 DSH 插件、组合包（bundle）、agent preset 或技能文件，需要查阅本机 DSH 安装源码与文档结构时使用。强调从磁盘真实文件查证，不凭记忆编造接口。
---

# DeepSeek Harness（DSH）事实查证指南（在 LightPilot 中使用）

当任务涉及 DSH 的功能、插件、bundle、preset、工具或配置格式时，**从用户机器上已安装的 DSH 文件读事实，不要凭训练记忆编造包名、配置字段或 API**。你当前在 LightPilot 中运行：用 `run_command`（PowerShell）、`read_file`、`grep`（在工作区内）和 `fetch_url` 查证。

本技能只授权只读查询，不授权修改 DSH 安装目录、profile 配置或卸载/安装插件；只有用户明确要求修改时才进入修改流程。

## 1. 本机 DSH 的典型位置（Windows Desktop）

- 安装根目录默认：`$env:LOCALAPPDATA\Programs\DeepSeek Harness\`（若用户改过安装路径，以实际路径为准）。
- ASAR 内 CLI 包：`resources\app.asar\dsh\node_modules\@deepseek-ai\dsh`（`package.json` 的 `name` 为 `@deepseek-ai/dsh`，`version` 是当前运行的 DSH 版本）。
- Agent 预设与内置文档技能包：`resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-agent-preset`。
- 用户配置与 profile 目录（普通文件系统，Node/PowerShell 可直接读写）：`$env:USERPROFILE\.dsh\`（或环境变量 `DSH_HOME` 指定目录）：
  - `profiles\<profile>\package.json`：`dsh.profile.bundles` 数组列出该 profile 挂载的 bundle（桌面版常见为 `dsh-base`、`dsh-web-app`、`dsh-desktop-host` 等）。
  - `profiles\<profile>\cordis.patch.yml`：用户补丁层（插件配置覆盖、禁用/启用行）；修改它会影响整个 profile。
  - `profiles\<profile>\node_modules`：profile 额外安装的插件包（如市场安装的插件）。

## 2. 读取 `app.asar` 内部目录/文件的正确方法

**普通 `node` 进程、PowerShell `Get-ChildItem` 或资源管理器路径无法直接遍历 `app.asar` 里的虚拟目录**（普通 Node 的 `fs` 没打 asar 补丁）。在本机已安装 DSH 时，可用它自带的 Electron 可执行文件并设置 `ELECTRON_RUN_AS_NODE=1` 来跑一段只读查询脚本（Electron 的 fs 支持 asar）：

```powershell
$env:ELECTRON_RUN_AS_NODE = '1'
$electronExe = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
$code = @'
const fs = require('node:fs');
const dir = process.argv[1];
console.log(fs.readdirSync(dir).slice(0, 200).join('\n'));
'@
# 用临时脚本文件传入目录参数，避免命令行引号转义问题
$tmpScript = Join-Path $env:TEMP 'dsh-asar-list.cjs'
$code | Set-Content -Path $tmpScript -Encoding ASCII
& $electronExe $tmpScript 'C:\Users\Lenovo\AppData\Local\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh'
Remove-Item Env:ELECTRON_RUN_AS_NODE
Remove-Item $tmpScript -ErrorAction SilentlyContinue
```

把脚本路径/目标目录换成用户实际的安装路径；脚本只做 `readdirSync` / `readFileSync` 只读操作。用完删除临时脚本并清理 `ELECTRON_RUN_AS_NODE` 环境变量，避免后续 Electron 程序异常。

## 3. 查官方文档与包 README 的顺序

1. 在对应包的 `README.zh.md`（没有则 `README.md`）和 `package.json`（`exports`、`main`）确认公开入口与配置 schema。
2. 查看 `docs/user/index.md` 或 `docs/config-catalog.zh.md`（位于 CLI 包目录内）确认用户侧配置字段；需要实现细节时读该包 `lib/index.js` 或 `src/`（`.ts` 源若随包附带）。
3. 涉及跨包版本兼容时，以**正在运行的版本**（ASAR 内 `dsh/package.json` 的 `version`）为准，而不是用户 profile `node_modules` 里缓存的同名旧包。
4. 如果某项能力需要当前会话在线 API 而你既无运行查询工具又读不到对应源码，如实标注「未在运行实例中验证」，不要为了测试去改用户 profile。

## 4. 开发/编写 DSH 技能（SKILL.md）要点

- 目录形式 `<name>/SKILL.md` 或平铺 `<name>.md`，frontmatter 必填 `name`（kebab-case）与 `description`；可选 `whenToUse`、`disable-model-invocation`、`user-invocable`。
- DSH 本地文件系统扫描根（优先级从高到低）：`<项目>/.dsh/skills` → `<项目>/.agents/skills` → `customSkillDirs` → `~/.dsh/skills`（跳过 `.system`）→ `~/.agents/skills` → 随包 `bundledSkillDir`。
- 写插件/bundle 前先从目标包 README 确认：插件包 manifest、加载器补丁（`cordis.patch.yml`）条目格式、`engines.dsh` 版本声明要求。只读搜索时限制在已知窄目录和合理大小（如单文件 <1MB）内，不全盘扫整个 `node_modules`。
