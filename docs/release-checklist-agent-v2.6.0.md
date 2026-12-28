# chat-in-one v2.6.0 发布检查清单

- 日期：2026-12-28 · 状态：发布验证完成（版本号/文档/测试/打包已就绪）
- 目标版本：v2.6.0（`package.json` 2.5.0 → 2.6.0；`package-lock.json` 顶层与 `packages[""]` 同步 2.6.0）
- 前序：v2.5.0（已发布，tag `v2.5.0`）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.6.0.md`、`docs/release-checklist-agent-v2.5.0.md`（沿用同套发布流程）

## 进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ✅ 已完成 | `package.json` / `package-lock.json` 2.6.0；README 顶部 v2.6.0 + 更新小节；AGENTS 命令/计数/模块与 Key Patterns 更新；发布说明、检查清单、测试变更总账 |
| 2. 全量验证 | ✅ 已完成 | Jest 串行 + 7 条 Electron 套件 + 新增 `test:agency` 全部 exit 0，计数见第 2 节 |
| 3. 打包 `npm run dist` | ✅ 已完成 | 三件产物齐备，`latest.yml` size/sha512 与安装包一致（见第 3 节） |
| 4. 提交 / tag / GitHub Release | 执行后记录 | 提交 → tag `v2.6.0` → 推 `origin master` 与 tag → `gh` Draft → 传三件 → Publish |
| 5. 发布后验证 | 执行后记录 | Release `isDraft:false`、三件齐全、`latest.yml` 可下载；Gitee 由 workflow 镜像代码与 tag |

## 1. 版本号与文档

- [x] `package.json` `"version": "2.6.0"`，`package-lock.json` 同步 2.6.0（严格大于线上 v2.5.0）。
- [x] 新增脚本：`npm run test:agency`（`test/electron/agency-agents-smoke.cjs`）、`npm run sync:agency-agents`（`scripts/sync-agency-agents.cjs`）。
- [x] 内置数据：`src/data/agency-agents-baseline.json`（269 角色 + 18 分类中文标签）、`src/data/agency-agents-zh.json`、`src/data/agency-agents-LICENSE.txt`（MIT LICENSE）随 `files` 打入 asar；`asarUnpack` 解包 `windows-acl-run.cs`。
- [x] 未动用户既有未跟踪文件 `release-notes-v1.2.5.md`（保持未跟踪、不提交）；`dist/` 由 `.gitignore` 忽略。

## 2. 全量验证（全部 exit 0）

> 已清除 `ELECTRON_RUN_AS_NODE` 后执行；Jest 使用 `--ci --runInBand` 串行避免 Windows 下并发时序测试（`agent-external-process` 进程树超时强杀）抖动。

| 命令 | 结果 |
| --- | --- |
| `npx jest --ci --runInBand --no-coverage` | ✅ 80 suites / 1106 tests（exit 0） |
| `npm run test:electron` | ✅ 73 passed（exit 0） |
| `npm run test:agency`（新增 E2E） | ✅ 10 checks passed（exit 0） |
| `npm run test:agent-only` | ✅ 27 checks，`failures: []`（exit 0） |
| `npm run test:agent` | ✅ `passed: true`（exit 0） |
| `npm run test:subagent` | ✅ `passed: true`（exit 0） |
| `npm run test:external` | ✅ 13 checks，`failures: []`（exit 0） |
| `npm run test:stress` | ✅ 7 + 1（exit 0） |

- 因本次产品需求变更（去重底部添加工作区行、去掉按对话 MCP 选择器改全局 MCP）而更新的测试断言已同步记入 `docs/test-change-log-v2.md` 第 14 节。

## 3. 打包产物与哈希（本次构建一致）

| 文件 | 字节大小 | SHA256 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.6.0.exe` | 117,320,882 | `b0425b45bd22155beff8e0bfa5c18bfe76e0c544abc1f27c270b0f5e67caa260` |
| `dist/chat-in-one-Setup-2.6.0.exe.blockmap` | 122,622 | `c8c7d569ada8c1a042f9ad6c9d89c157030dbb2310b0a8387dab45db1fd97a0d` |
| `dist/latest.yml` | 351 | `e9e8acfae3d168c8d38d56f6991e0ccd088b7337599452c4c898cacec4682b79` |

- `latest.yml` 核对：`version: 2.6.0`、`path: chat-in-one-Setup-2.6.0.exe`、`size: 117320882`、`sha512: dbDJFUkaxa7kYSHp5KjfQGA18wdpg3FT861N32BxJil+WdWqZ3jxtKrz4JsBNfcRd1YeQ7/KbPe16NKdtfIPXw==`——本地重算 SHA512 与 `latest.yml` 完全一致（MATCH）。

## 4. 发布方式（与 v2.5.0 相同，本机执行）

```powershell
git commit -m "chore(release): v2.6.0 ..."
git tag v2.6.0
git push origin master
git push origin v2.6.0
gh release create v2.6.0 --draft --title "v2.6.0" --notes-file docs/release-notes-agent-v2.6.0.md
gh release upload v2.6.0 "dist/chat-in-one-Setup-2.6.0.exe" "dist/chat-in-one-Setup-2.6.0.exe.blockmap" "dist/latest.yml"
gh release edit v2.6.0 --draft=false
```

- 只上传三件产物；Draft 状态下不传 `release.published` 事件，确认三件齐全后再 `--draft=false` 正式发布，触发 Gitee `release` job 只推 tag（mirror job 已随 master push 同步代码）。
- `gh` 命令执行时设置 `HTTPS_PROXY`/`HTTP_PROXY` 指向本机代理（FlClash `127.0.0.1:7890`），确保 API 与 117MB 附件上传稳定；token 只使用本机 `gh` 登录态，绝不写入仓库。

## 5. 回滚与风险

- 若 v2.6.0 出现阻断问题：在 GitHub 将 Release 标记回 draft/撤回或标 pre-release；已装 v2.5.x 用户可继续使用 v2.5.0 安装包（回滚前备份 userData）。
- 回滚注意：v2.6 新增 `store` 顶层键 `agencyAgents` 与用户目录 `agency-agents-catalog.json`，均为增量字段/文件，旧版本读取时忽略，不会破坏旧数据；旧自定义 `settings.skills` 未删。
- 安装包未经商业 EV 代码签名，SmartScreen 可能提示。

## 6. 发布执行记录（2026-12-28 22:08–22:10，Asia/Shanghai）

- **提交与推送**：发布提交 `a054a53`（`chore(release): v2.6.0 expert roles catalog, DSH-style dialogs, global MCP, engine auto-detect`，40 个文件，未包含用户既有未跟踪文件 `release-notes-v1.2.5.md`）已推送 `origin master`（`4423bf6..a054a53`）；tag `v2.6.0` 指向 `a054a53` 并已推送远端（`git ls-remote` 核对）。
- **GitHub Release**：`https://github.com/zhtdbobo/chat-in-one/releases/tag/v2.6.0` —— 采用 Draft 创建 → `gh release upload` 传三件 → `--draft=false` 正式发布；复核 `isDraft:false`、`isPrerelease:false`，`targetCommitish: master`，三件资产齐全，GitHub 服务端 `digest`（SHA256）与本地构建 SHA256 完全一致（exe `b0425b45…aa260`、blockmap `c8c7d569…97a0d`、latest.yml `e9e8acfa…2b79`）。
- **自动更新 feed 验证**：`https://github.com/zhtdbobo/chat-in-one/releases/latest/download/latest.yml`（HTTP 200，`version: 2.6.0`）与 `https://gh-proxy.com/https://github.com/zhtdbobo/chat-in-one/releases/latest/download/latest.yml`（HTTP 200，`version: 2.6.0`）均返回新版本清单。
- **Gitee 镜像**：GitHub 工作流 `sync-to-gitee.yml` 已随 master push 与 release published 自动触发（代码与 tag 镜像由 Action 执行，不传安装包）。
