# LightPilot v2.6.20 发布清单

- 目标版本：`2.6.20`（前序线上版本 `2.6.19`）
- 产物：`LightPilot-Setup-2.6.20.exe`、`LightPilot-Setup-2.6.20.exe.blockmap`、`latest.yml`。
- 用户要求：**方案 B —— 只推送发布，不升级本机**（本机保持已安装的 v2.6.18 运行）。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号 `2.6.20`；`name: lightpilot`、`appId: com.lightpilot.app`。
2. [x] 新增内置浏览器工具 `web_browse`（JS 渲染、Shadow DOM 文本、actions 交互、视觉模型截图且 base64 不落 JSON/JSONL、安全隔离）；`shell.js` 准备阶段取消返回形状统一。
3. [x] 全量 Jest（111 套件 / 1264 项，零重试）与全部 17 个 Electron E2E 套件通过；`latest.yml` 与安装包 SHA512/大小一致，`app.asar` 内为 `lightpilot@2.6.20`。
4. [x] 发布说明不含第三方工具品牌字样与旧软件名称。
5. [x] 推送 `master` 与 tag `v2.6.20`，创建正式 Release（非 Draft、Latest）并上传三件产物。
6. [x] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.20` 且 Gitee 同步 Action 成功。
7. [x] 核对本次发布未对本机执行安装：本机当前为用户自行于 17:15 升级运行的 `v2.6.19`（非 `v2.6.20`，未被本次发布覆盖）。
