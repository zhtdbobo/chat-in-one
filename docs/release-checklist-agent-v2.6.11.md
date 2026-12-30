# LightPilot v2.6.11 发布清单

- 目标版本：`2.6.11`（前序线上版本 `2.6.10`）
- 产物：`LightPilot-Setup-2.6.11.exe`、`LightPilot-Setup-2.6.11.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.11`（严格大于线上 `2.6.10`）。
2. [x] 微信官方 iLink 机器人远程控制（扫码登录、凭证加密、本人校验、审批 `y`/`n`、固定可配置工作目录）与 `test:wechat` 专用 E2E 落地。
3. [x] 沙箱目录权限 Win32 5 容错、DACL 预检与「完全权限下沙箱受限回退」显式开关；子智能体按会话独立开关与默认并发 8 / 深度 1 配额；任务运行中切换对话与跨会话并行；右侧开始页与环境卡片沟槽自适应布局完成。
4. [x] 发布说明不含第三方工具品牌字样（README 与发布说明均无禁用字样）。
5. [x] 全量 Jest（94 套件 / 1181 项）与 7 个 Electron E2E 套件全部通过。
6. [x] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.11`）与 SHA512、SHA256。
7. [ ] 推送 `master` 与 tag `v2.6.11`，创建正式 Release（非 Draft）并上传三件产物设为 latest。
8. [ ] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.11` 且 tag 同步 Gitee 成功（Gitee 同步 Action conclusion=success）。
