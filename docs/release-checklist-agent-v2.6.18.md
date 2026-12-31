# LightPilot v2.6.18 发布清单

- 目标版本：`2.6.18`（前序线上版本 `2.6.17`）
- 产物：`LightPilot-Setup-2.6.18.exe`、`LightPilot-Setup-2.6.18.exe.blockmap`、`latest.yml`。
- 用户方案 A：推送发布 `v2.6.18`，并**用同一正式安装包把本机升级到 `v2.6.18`**，实测品牌数据目录迁移与更新弹窗体验。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号 `2.6.18`；`name: lightpilot`、`appId: com.lightpilot.app`、NSIS `guid` 固定沿用历史卸载注册表 GUID。
2. [x] `autoDownload=false` + `autoInstallOnAppQuit=false` + 弹窗「确认下载更新」按钮与进度流程、日志非空缓存与自动重拉修复、横向滚动条样式修复。
3. [x] 全量 Jest（109 套件 / 1257 项）与更新弹窗 Electron E2E 全部通过；`latest.yml` SHA512/大小与安装包一致。
4. [x] 发布说明品牌词与旧名称检查为 0。
5. [ ] 推送 `master` 与 tag `v2.6.18`，创建正式 Release（非 Draft、Latest）并上传三件产物。
6. [ ] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.18` 且 Gitee 同步 Action 成功。
7. [ ] 本机用最终发布安装包覆盖安装为 `2.6.18`，只有一个卸载项，运行正常；原用户数据（对话/凭据/运行记录/微信状态）完整迁移到 `%APPDATA%\LightPilot` 并清理旧目录。
