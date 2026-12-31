# LightPilot v2.6.19 发布清单

- 目标版本：`2.6.19`（前序线上版本 `2.6.18`）
- 产物：`LightPilot-Setup-2.6.19.exe`、`LightPilot-Setup-2.6.19.exe.blockmap`、`latest.yml`。
- 用户要求：**只发布推送，不升级本机**（本机保持已安装的 v2.6.18 运行）。

## 核对项

1. [x] `package.json` 与 `package-lock.json` 版本号 `2.6.19`；`name: lightpilot`、`appId: com.lightpilot.app`。
2. [x] `full-auto` 放行 MCP 工具（沙箱提权与子智能体仍询问）；专家角色移入设置 `tab-agency` 并移除侧栏独立按钮与独立弹窗。
3. [x] 全量 Jest（109 套件 / 1257 项）与全部 16 个 Electron E2E 套件通过；`latest.yml` 与安装包 SHA512/大小一致，`app.asar` 内为 `lightpilot@2.6.19`。
4. [x] 发布说明不含第三方工具品牌字样与旧软件名称。
5. [x] 推送 `master` 与 tag `v2.6.19`，创建正式 Release（非 Draft、Latest）并上传三件产物。
6. [x] 官方与 `gh-proxy.com` `latest.yml` 均返回 `2.6.19` 且 Gitee 同步 Action 成功。
7. [x] 核对本机已安装版本仍为 `2.6.18` 且正常运行（未升级）。
