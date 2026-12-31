---
name: computer-use
description: 需要通过脚本操作 Windows 桌面应用（查找窗口与控件、读取界面文字、按钮点击、输入文字、截图记录）时使用；本环境无原生 cua 工具，改用 run_command 执行 PowerShell UI Automation 脚本实现。
---

# Windows 桌面自动化（LightPilot 适配版）

本环境**没有** `cua_run_code` 或内置视觉鼠标键盘工具，请使用 `run_command` 运行 PowerShell（UI Automation .NET 接口）或用户明确同意后的 Python 库来完成桌面操作。

## 执行前提（重要）

- 跨进程控制其它 GUI 程序、设置前台窗口、截图，通常无法在被限制的沙箱令牌下完成。对这类脚本使用 `run_command` 并传 `sandbox_permissions: "danger-full-access"` 和简明中文 `justification`（向用户说明将操作哪个应用窗口、执行什么动作、不修改无关文件），**每次提权都会弹窗由用户决定是否允许**。
- 优先写小步脚本、每步打印可核对的文本结果（窗口标题、找到的控件名、动作返回值），不要一次性写一大段不可中断的盲操作。

## 1. 查找目标窗口（只读，先核对再操作）

```powershell
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object Id, ProcessName, MainWindowTitle | Format-Table -AutoSize
```

把目标窗口标题关键字与 PID 先打印出来给用户或供下一步核对，避免误控同名窗口。

## 2. 用 UI Automation 按「名称/自动化ID」找控件（优先于坐标点击）

把脚本保存为工作区 `.ps1` 再运行，或直接放 `run_command`（PowerShell 需兼容 5.1，勿用 `?.` 或三元运算符）：

```powershell
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$proc = Get-Process -Name '<进程名不带exe>' | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) { Write-Error '未找到目标窗口'; exit 1 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
Write-Output ("Window: " + $root.Current.Name)

# 列出主要可交互控件（只读探测，调试时先看有哪些控件名）
$cond = New-Object System.Windows.Automation.OrCondition(
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)),
  (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit))
)
$els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
$els | Select-Object -First 40 | ForEach-Object {
  Write-Output ("Type=" + $_.Current.ControlType.ProgrammaticName + " Name=" + $_.Current.Name + " Id=" + $_.Current.AutomationId)
}
```

执行一个动作时（点击按钮 / 输入文本）：

```powershell
# 按精确名称定位按钮并 Invoke（比鼠标坐标稳）
$nameCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '确定')
$btn = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $nameCond)
if ($btn) {
  $p = $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  if ($p) { $p.Invoke(); Write-Output 'INVOKE_OK' }
}
# 输入文本到 Edit 控件优先用 ValuePattern（不要用模拟击键打到错误窗口）
# $vp = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $vp.SetValue('文本')
```

- 优先使用 `InvokePattern`（按钮）、`ValuePattern`（输入框）、`TogglePattern`（复选框）、`SelectionItemPattern`（列表项/下拉项）。控件不支持对应 Pattern 时再考虑其它方案，并向用户说明原因。
- UIA 跨进程查询偶发 `ElementNotAvailableException`：用 `try { ... } catch { Write-Output "STALE_ELEMENT" }` 包裹并重新查找，不要对同一个缓存控件死循环重试。

## 3. 截图（只能保存到工作区供用户查看）

```powershell
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$out = Join-Path (Get-Location) 'screen-capture.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "SCREENSHOT=$out"
```

注意：LightPilot 的 `read_file` 只能读取文本文件，**你（模型）不能直接通过 `read_file` 看到刚截的 PNG 内容**。需要你看图判断时，请明确请用户把截图拖入输入框发给你；或者改用 UIA 读取控件文字/坐标属性做文本级验证。

## 安全红线

- **严禁盲发全局键盘输入**：`SendKeys.SendWait` 会打进当前前台任意窗口。除非已验证目标窗口确为前台且用户明确要求键盘操作，否则一律用控件 Pattern。
- 涉及发送消息、删除文件、提交订单/付款、修改系统密码或凭据的按钮点击前，必须先向用户确认一次。
- 不读取、不导出密码框内容（`IsPassword = true` 的控件绝不读取其 `ValuePattern`）。
- 每次操作后报告：操作了哪个窗口（进程名 + 标题）、点了/写了哪个控件、验证结果（文本证据）以及截图保存路径。
