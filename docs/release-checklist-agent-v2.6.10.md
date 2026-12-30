# LightPilot v2.6.10 发布清单

- 目标版本：`2.6.10`（前序线上版本 `2.6.9`）
- 产物：`LightPilot-Setup-2.6.10.exe`、`LightPilot-Setup-2.6.10.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.10`（严格大于线上 `2.6.9`）。
2. [x] 权限确认单次应用风格确认窗、取消顶部黄横幅、执行过程默认全折叠、左侧刻度与图标精简、环境卡片停靠对齐。
3. [x] 右侧文件管理 Sheet、白底顶部起排命令行、统一卡片 `+` 菜单、移除重复的工作区/任务 Sheet；模型选择改为二级菜单并集成思考强度与唯一子智能体开关。
4. [x] 发布说明不含第三方工具品牌字样（README 与发布说明均无禁用字样）。
5. [x] 全量 Jest（91 套件 / 1160 项）与 6 个 Electron E2E 套件全部通过。
6. [x] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.10`）与 SHA512、SHA256。
7. [x] 推送 `master` 与 tag `v2.6.10`，创建正式 Release（非 Draft）并上传三件产物设为 latest。
8. [x] 官方 `latest.yml` 返回 `2.6.10` 且 tag 同步 Gitee 成功（官方与 gh-proxy 镜像 `latest.yml` 均已实测返回 `version: 2.6.10`，Gitee 同步 Action conclusion=success）。
