# LightPilot v2.6.12 发布清单

- 目标版本：`2.6.12`（前序线上版本 `2.6.11`）
- 产物：`LightPilot-Setup-2.6.12.exe`、`LightPilot-Setup-2.6.12.exe.blockmap`、`latest.yml`。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号为 `2.6.12`（严格大于线上 `2.6.11`）。
2. [x] 微信端 `/context`（`/ctx`）上下文占用查询、裸发 `/subagent`（`/agents`/`/subagents`）查看子智能体详情（`/subagent on|off` 切换）与回复末尾上下文摘要落地。
3. [x] 微信图片/文件/视频/无转写语音非文字输入、视觉模型图像直传与工作区 `wechat-inbox/` 落盘；模型产出文件自动回传原生图片/文件/视频附件与 `/send` 手动发送（含越界与敏感凭据拦截）。
4. [x] 发布说明不含第三方工具品牌字样（README 与发布说明均无禁用字样）。
5. [x] 全量 Jest（94 套件 / 1186 项）与 7 个 Electron E2E 套件全部通过。
6. [x] `npm run dist` 打包并核对 `latest.yml`（`version: 2.6.12`）与 SHA512、SHA256。
7. [x] 推送 `master` 与 tag `v2.6.12`，创建正式 Release（非 Draft）并上传三件产物设为 latest。
8. [x] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.12` 且 tag 同步 Gitee 成功（Gitee 同步 Action conclusion=success）。
