# LightPilot v2.6.13 发布清单

- 目标版本：`2.6.13`（前序线上版本 `2.6.12`）
- 产物：`LightPilot-Setup-2.6.13.exe`、`LightPilot-Setup-2.6.13.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.13`（严格大于线上 `2.6.12`）。
2. [x] 上下文裁剪/压缩对齐参考工作台逻辑：日常步骤只测量不静默剪/折，压力仅摘要压缩，超限先裁超长工具结果再压缩重试，裁剪与压缩检查点跨轮持久化回放。
3. [x] 微信专用工作区默认 `full-auto`（绑定工作区、尊重显式降级、不落盘）；移除静默沙箱回退勾选与直跑代码，实现 `sandbox_permissions: danger-full-access` + `justification` 单次逐次审批提权及失败提权提示。
4. [x] 发布说明不含第三方工具品牌字样（README 与发布说明均无禁用字样）。
5. [x] 全量 Jest（96 套件 / 1192 项）与 7 个 Electron E2E 套件全部通过。
6. [x] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.13`）与 SHA512、SHA256。
7. [x] 推送 `master` 与 tag `v2.6.13`，创建正式 Release（非 Draft）并上传三件产物设为 latest。
8. [x] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.13` 且 tag 同步 Gitee 成功（Gitee 同步 Action conclusion=success）。
9. [x] 本机安装 `v2.6.13` 并核对注册表版本、安装目录程序与 `app.asar` 新代码特征后重新启动。
