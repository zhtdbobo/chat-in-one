# LightPilot v2.6.21 发布清单

- 目标版本：`2.6.21`（前序线上版本 `2.6.20`）
- 产物：`LightPilot-Setup-2.6.21.exe`、`LightPilot-Setup-2.6.21.exe.blockmap`、`latest.yml`。
- 用户要求：正式发版（推送代码、tag，并发布 GitHub 正式 Release）。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号 `2.6.21`；`name: lightpilot`、`appId: com.lightpilot.app`。
2. [x] 微信实时插话（实时打断当前模型流、工具步骤后插入、收尾自动续跑、桌面端任务互通插话与 `/stop`、累计编号提示）；多微信号白名单（扫码添加、多槽位独立 token/会话/回复、共用工作区、防重复、重启恢复）；微信回传终态与提示修复；`web_browse` 隐藏窗口不再触发全局取消。
3. [x] 全量 Jest（112 套件 / 1280 项，零重试）与全部 19 个 Electron E2E 文件通过；`latest.yml` 与安装包 SHA512/大小一致，`app.asar` 内为 `lightpilot@2.6.21`。
4. [x] 发布说明不含第三方工具品牌字样与旧软件名称。
5. [x] 推送 `master` 与带注释 tag `v2.6.21`，创建正式 Release（非 Draft、Latest）并上传三件产物。
6. [x] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.21` 且 Gitee 同步 Action 成功。
