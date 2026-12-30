# LightPilot v2.6.9 发布清单

- 目标版本：`2.6.9`（前序线上版本 `2.6.8`）
- 产物：`LightPilot-Setup-2.6.9.exe`、`LightPilot-Setup-2.6.9.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.9`（严格大于线上 `2.6.8`）。
2. [x] 右侧工作面板支持多 Sheet 标签页（默认工作区 + Git，可通过 `+` 添加其余 Sheet，标签可关闭，偏好持久化）。
3. [x] 新对话重置后台任务（旧已结束历史任务不再出现），环境卡片贴右侧停靠，右侧面板默认折叠，面板展开时环境卡片隐藏、收起后恢复。
4. [x] 发布说明不含第三方工具品牌字样。
5. [ ] 全量 Jest 与 6 个 Electron E2E 套件全部通过。
6. [ ] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.9`）与 SHA512、SHA256。
7. [ ] 推送 `master` 与 tag `v2.6.9`，创建 Draft Release、上传三件产物并正式发布为 latest。
8. [ ] 官方与镜像 `latest.yml` 均返回 `2.6.9`，Gitee 同步成功。
