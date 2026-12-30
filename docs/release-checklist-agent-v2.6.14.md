# LightPilot v2.6.14 发布清单

- 目标版本：`2.6.14`（前序线上版本 `2.6.13`）
- 产物：`LightPilot-Setup-2.6.14.exe`、`LightPilot-Setup-2.6.14.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.14`（严格大于线上 `2.6.13`）。
2. [x] 微信专用工作区默认权限改为工作区属性 `defaultPermissionMode: 'full-auto'`，主进程 `permissionState` 与桌面权限下拉框/胶囊、旧会话、新建会话、切换工作区共用同一默认；显式手动降级保持生效。
3. [x] 普通工作区仍默认 `standard`，`addWorkspace` 忽略外部传入的 `defaultPermissionMode` 参数。
4. [x] 发布说明不含第三方工具品牌字样（README 与发布说明均无禁用字样）。
5. [x] 全量 Jest（97 套件 / 1195 项）与 7 个 Electron E2E 套件全部通过。
6. [x] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.14`）与 SHA512、SHA256。
7. [ ] 推送 `master` 与 tag `v2.6.14`，创建正式 Release（非 Draft）并上传三件产物设为 latest。
8. [ ] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.14` 且 tag 同步 Gitee 成功（Gitee 同步 Action conclusion=success）。
9. [x] 本机安装 `v2.6.14` 并核对版本、`app.asar` 新代码与微信工作区默认标记持久化后重新启动。
