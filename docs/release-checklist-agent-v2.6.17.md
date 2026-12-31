# LightPilot v2.6.17 发布清单

- 目标版本：`2.6.17`（前序线上版本 `2.6.16`）
- 产物：`LightPilot-Setup-2.6.17.exe`、`LightPilot-Setup-2.6.17.exe.blockmap`、`latest.yml`。
- 用户特别要求：发布推送完成后，**本机保持已安装的 v2.6.16 不覆盖升级**，以便在本地客户端查看「可用更新」按钮与更新内容弹窗。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.17`，内部包名为 `lightpilot`，`appId` 为 `com.lightpilot.app`，NSIS `guid` 固定沿用历史卸载注册表 GUID 保证原位升级。
2. [x] 品牌标识统一 LightPilot（用户数据目录与默认工作区自动迁移且不丢旧数据）+ `!` 悬浮说明精简 + 运行中权限切换实时生效 + 微信 `/` 菜单与前缀筛选 + 主进程剪贴板写入。
3. [x] 全量 Jest（109 套件 / 1255 项）与 16 个 Electron E2E 套件全部通过。
4. [x] `npm run dist` 打包生成 `version: 2.6.17` 的 `latest.yml`，SHA512/大小与安装包一致，安装包内 `app.asar/package.json` 为 `lightpilot@2.6.17`。
5. [x] 发布说明不含第三方工具品牌字样与旧软件名称。
6. [x] 推送 `master` 与 tag `v2.6.17`，创建正式 Release（非 Draft、Latest）并上传三件产物。
7. [x] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.17` 且 Gitee 同步 Action 成功。
8. [x] 核对本机已安装版本仍为 `2.6.16`（未覆盖升级），保持运行供用户查看更新提示。
