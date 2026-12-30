# LightPilot v2.6.8 发布清单

- 目标版本：`2.6.8`（前序线上版本 `2.6.7`）
- 发布渠道：GitHub Releases `zhtdbobo/LightPilot`（latest），自动更新源 `gh-proxy.com` 优先、GitHub 官方回退；Gitee 仅同步代码与 tag。
- 安装包产物：`LightPilot-Setup-2.6.8.exe`、`LightPilot-Setup-2.6.8.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号均为 `2.6.8`（严格大于线上 `2.6.7`）。
2. [x] 构建环境清理 `ELECTRON_RUN_AS_NODE`，补齐 `node_modules` 与 Electron 二进制，执行 `npm run build:assets`。
3. [x] 新增 UI 调整完成并实机验证：输入卡片 960px 加宽、会话统计居中且不遮挡卡片、紧凑单行执行摘要、左侧提问跳转刻度、输入框上方任务条、右上环境与后台任务卡片；工作区 TODO 字段兼容修复。
4. [x] 文档与发布说明不含第三方工具品牌字样（`README.md`、`docs/release-notes-agent-v2.6.8.md` 全文检索为 0）。
5. [ ] 全量 Jest 与 Electron E2E 通过（结果记录于发布说明）。
6. [ ] `npm run dist` 打包成功，核对 `latest.yml` 的 `version: 2.6.8` 与安装包大小、SHA512，计算三件产物 SHA256。
7. [ ] 提交发布变更（不含 vendor 构建副产物与未跟踪临时文件）、打 tag `v2.6.8` 并推送 `origin master` 与 tag。
8. [ ] `gh release create v2.6.8 --draft` → 上传三件产物 → `gh release edit --draft=false --latest`。
9. [ ] 验证 GitHub Release 为 latest、三件资产齐全，官方与 `gh-proxy.com` 镜像的 `latest.yml` 均返回 `2.6.8`。

## 发布命令

```powershell
git push origin master
git tag v2.6.8
git push origin v2.6.8
gh release create v2.6.8 --draft --title "LightPilot v2.6.8" --notes-file docs/release-notes-agent-v2.6.8.md
gh release upload v2.6.8 "dist/LightPilot-Setup-2.6.8.exe" "dist/LightPilot-Setup-2.6.8.exe.blockmap" "dist/latest.yml"
gh release edit v2.6.8 --draft=false --latest
```
