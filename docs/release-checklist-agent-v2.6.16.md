# LightPilot v2.6.16 发布清单

- 目标版本：`2.6.16`（前序线上版本 `2.6.15`）
- 产物：`LightPilot-Setup-2.6.16.exe`、`LightPilot-Setup-2.6.16.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.16`（严格大于线上 `2.6.15`）。
2. [x] 图片附件首行显示并落工作区 `attachments/`、多选修复；7 个自包含内置技能；MCP 传统 JSON 导入加密凭据与应用内样式确认弹窗。
3. [x] 对话置顶独立区域、分叉保留并克隆执行过程、归档移至设置标签页、侧栏搜索含归档标志、安全删除确认、复制与跨会话引用 Session ID、运行轨迹导出、窗口位置记忆、启动自动检查更新与更新按钮/内容弹窗。
4. [x] 发布说明不含第三方工具品牌字样（README 与发布说明均无禁用字样）。
5. [x] 全量 Jest（106 套件 / 1240 项）与 15 个 Electron E2E 套件全部通过。
6. [x] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.16`）与 SHA512、SHA256。
7. [ ] 推送 `master` 与 tag `v2.6.16`，创建正式 Release（非 Draft）并上传三件产物设为 latest。
8. [ ] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.16` 且 tag 同步 Gitee 成功（Gitee 同步 Action conclusion=success）。
9. [x] 本机安装最终发布的 `v2.6.16` 并核对版本、`app.asar` 内容后重新启动运行。
