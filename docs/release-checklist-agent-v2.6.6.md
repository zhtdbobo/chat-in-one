# chat-in-one v2.6.6 发布检查清单

- 日期：2026-12-29 · 状态：发布前验证完成（版本号/文档/全量测试/打包产物已就绪）
- 目标版本：v2.6.6（`package.json` 2.6.0 → 2.6.6；`package-lock.json` 顶层与 `packages[""]` 同步 2.6.6；本版合并本地 2.6.1–2.6.5 迭代）
- 前序：v2.6.0（已发布，tag `v2.6.0`）
- 依据：`README.md`「发布新版本」、`AGENTS.md`「Commands」、`docs/release-notes-agent-v2.6.6.md`、`docs/release-checklist-agent-v2.6.0.md`（沿用同套发布流程）

## 进度总览

| 步骤 | 状态 | 说明 |
| --- | --- | --- |
| 1. 版本号与文档 | ✅ 已完成 | `package.json` / `package-lock.json` 2.6.6；README 顶部 v2.6.6 更新小节与测试计数；AGENTS 计数更新；发布说明、检查清单、测试变更总账 |
| 2. 全量验证 | ✅ 已完成 | Jest 串行（86/1131）+ 7 组 Electron 套件全部 exit 0（含 `test:stress` 7+1），计数见第 2 节 |
| 3. 打包 `npm run dist` | ✅ 已完成 | 三件产物齐备，`latest.yml` size/sha512 与安装包一致（见第 3 节） |
| 4. 提交 / tag / GitHub Release | 执行后记录 | 提交 → tag `v2.6.6` → 推 `origin master` 与 tag → `gh` Draft → 传三件 → Publish |
| 5. 发布后验证 | 执行后记录 | Release `isDraft:false`、三件齐全、`latest.yml` 官方与镜像均返回 `2.6.6`；Gitee 由 workflow 镜像代码与 tag |

## 1. 版本号与文档

- [x] `package.json` `"version": "2.6.6"`，`package-lock.json` 同步 2.6.6（严格大于线上 v2.6.0）。
- [x] 新增源码模块（均在 `package.json` `files` 常规 `src` 打包范围内）：`src/js/sessionStats.js`、`src/js/localPathChips.js`、`src/js/main/agent/approvalMemory.js`、`src/js/main/agent/external/acpModelSelect.js`。
- [x] 更新文档：`AGENTS.md`、`README.md`、`docs/test-change-log-v2.md`（追加 v2.6.3 审批调整、v2.6.6 不限步数变更台账）。
- [x] 未动用户既有未跟踪文件 `release-notes-v1.2.5.md`（保持未跟踪、不提交）；`dist/` 由 `.gitignore` 忽略。

## 2. 全量验证（全部 exit 0）

> 已清除 `ELECTRON_RUN_AS_NODE` 后执行；Jest 使用 `--ci --runInBand` 串行避免 Windows 下并发进程树时序抖动。全量套件均在 `2.6.6` 最终源码树上实跑通过。

| 命令 | 结果 |
| --- | --- |
| `npx jest --ci --runInBand --no-coverage` | ✅ 86 suites / 1131 tests（exit 0） |
| `npm run test:electron` | ✅ 73 passed（exit 0） |
| `npm run test:agency` | ✅ 10 checks passed（exit 0） |
| `npm run test:agent-only` | ✅ 27 checks，`failures: []`（exit 0） |
| `npm run test:agent` | ✅ `passed: true`（exit 0） |
| `npm run test:subagent` | ✅ `passed: true`（exit 0） |
| `npm run test:external` | ✅ 13 checks，`failures: []`（exit 0） |
| `npm run test:stress` | ✅ long-text 7 + agent-stress 1（50 步）（exit 0） |

## 3. 打包产物与哈希（本次构建一致）

| 文件 | 字节大小 | SHA256 |
| --- | --- | --- |
| `dist/chat-in-one-Setup-2.6.6.exe` | 117,350,012 | `dcad6575333cbdae34f21da8418786e1ed1ade105c95a09e9f14f39559f3bf2a` |
| `dist/chat-in-one-Setup-2.6.6.exe.blockmap` | 122,328 | `8a5655260f8337a1b74f34343149ed68205eb6a87a05007de134cd4968e1437a` |
| `dist/latest.yml` | 351 | `111ba9e3dac59314e4076d3d4e3dbfd5ddf73aa7ef66e5dbf5de953ed7e251af` |

- `latest.yml` 核对：`version: 2.6.6`、`path: chat-in-one-Setup-2.6.6.exe`、`size: 117350012`、`sha512: rfMJmac8AS5KwzSKPs/O8ubtlh1dkesjdYO9Y4jzbs3Kl4ub84UN5PRlZ9ptFLhMdnbvcoekbBsS2zJa0eexXw==`——本地重算 SHA512 与 `latest.yml` 完全一致（MATCH）。

## 4. 发布方式（与 v2.6.0 相同，本机执行）

```powershell
git tag v2.6.6
git push origin master
git push origin v2.6.6
gh release create v2.6.6 --draft --title "v2.6.6" --notes-file docs/release-notes-agent-v2.6.6.md
gh release upload v2.6.6 "dist/chat-in-one-Setup-2.6.6.exe" "dist/chat-in-one-Setup-2.6.6.exe.blockmap" "dist/latest.yml"
gh release edit v2.6.6 --draft=false
```

- 只上传三件产物；Draft 状态下不传 `release.published` 事件，确认三件齐全后再 `--draft=false` 正式发布（发布后为 GitHub latest release），触发 Gitee `release` job 只推 tag。
- `gh` 命令执行时设置 `HTTPS_PROXY`/`HTTP_PROXY` 指向本机代理（FlClash `127.0.0.1:7890`），确保 API 与 117MB 附件上传稳定；token 只使用本机 `gh` 登录态，绝不写入仓库。

## 5. 回滚与风险

- 若 v2.6.6 出现阻断问题：在 GitHub 将 Release 撤回或标记 pre-release（`latest.yml` 回指旧版）；已装旧版用户可继续使用 v2.6.0 安装包（回滚前备份 userData）。
- 回滚注意：本版会话审批记忆与切对话权限保留为内存行为，无破坏性磁盘迁移；`maxSteps: 0` 在旧版读取时会走 `clampNumber(...,1,50)` 回退为旧默认 20，不破坏旧版运行。Windows 沙箱仍仅限制工作区写入（`enforcement:'partial'`）。安装包未经商业 EV 代码签名，SmartScreen 可能提示。

## 6. 发布执行记录（2026-12-29 18:49–18:51，Asia/Shanghai）

- **提交与推送**：发布提交 `4ad73f41a0f325fa61f643cb6952cce9d59e46e6`（`chore(release): v2.6.6 unlimited default steps, fewer approval prompts, DSH session stats & subagent settings, DSH-like sidebar/settings layout, fast mirror update check`，46 个文件，未包含用户既有未跟踪文件 `release-notes-v1.2.5.md`）已推送 `origin master`（`a23d4b4..4ad73f4`）；tag `v2.6.6` 指向 `4ad73f4` 并已推送远端（`git ls-remote` 核对一致）。
- **GitHub Release**：`https://github.com/zhtdbobo/chat-in-one/releases/tag/v2.6.6` —— 采用 Draft 创建 → `gh release upload` 传三件 → `gh release edit --draft=false --latest` 正式发布并设为最新；复核 `isDraft:false`、`isPrerelease:false`、`targetCommitish: master`，三件资产 `state: uploaded`，GitHub 服务端 `digest`（SHA256）与本地构建 SHA256 完全一致（exe `dcad6575333cbdae34f21da8418786e1ed1ade105c95a09e9f14f39559f3bf2a`、blockmap `8a5655260f8337a1b74f34343149ed68205eb6a87a05007de134cd4968e1437a`、latest.yml `111ba9e3dac59314e4076d3d4e3dbfd5ddf73aa7ef66e5dbf5de953ed7e251af`）。
- **自动更新 feed 验证**：`https://github.com/zhtdbobo/chat-in-one/releases/latest/download/latest.yml`（HTTP 200，`version: 2.6.6`）与 `https://gh-proxy.com/https://github.com/zhtdbobo/chat-in-one/releases/latest/download/latest.yml`（HTTP 200，`version: 2.6.6`）均返回新版本清单；用新版 `runUpdateCheckWithFallback` 预检模拟 `currentVersion: '2.6.0'` 用户检查，约 **0.68 秒**在 `proxy` 镜像源检出 `version: '2.6.6'`、`upToDate: false`。
- **Gitee 镜像**：GitHub 工作流 `sync-to-gitee.yml` 已随 master push 与 release published 自动触发（代码与 tag 镜像由 Action 执行，不传安装包）。
