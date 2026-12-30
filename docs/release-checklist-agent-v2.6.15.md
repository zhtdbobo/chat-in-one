# LightPilot v2.6.15 发布清单

- 目标版本：`2.6.15`（前序线上版本 `2.6.14`）
- 产物：`LightPilot-Setup-2.6.15.exe`、`LightPilot-Setup-2.6.15.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.15`（严格大于线上 `2.6.14`）。
2. [x] 内置 Agent 与子智能体系统提示注入 `[运行环境·当前调用模型]`（模型标识 + 服务商名称、auto/ 路由别名提示、不编造版本号），不含密钥，`noTools` 路径不变。
3. [x] `buildSystemContent` 未传 `modelIdentity` 时输出与旧版字节级一致；控制字符清理与长度上限生效。
4. [x] 发布说明不含第三方工具品牌字样（README 与发布说明均无禁用字样）。
5. [x] 全量 Jest（97 套件 / 1196 项）与 7 个 Electron E2E 套件全部通过。
6. [x] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.15`）与 SHA512、SHA256。
7. [ ] 推送 `master` 与 tag `v2.6.15`，创建正式 Release（非 Draft）并上传三件产物设为 latest。
8. [ ] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.15` 且 tag 同步 Gitee 成功（Gitee 同步 Action conclusion=success）。
9. [x] 本机安装 `v2.6.15` 并核对版本、`app.asar` 包含模型标识块代码后重新启动运行。
