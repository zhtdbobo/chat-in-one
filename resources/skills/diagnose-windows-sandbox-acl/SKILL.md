---
name: diagnose-windows-sandbox-acl
description: 在 Windows 上出现非预期的文件权限拒绝（工作区内写入/创建失败、沙箱 ACL 报错、权限不足）时使用；先区分策略拒绝与真实 ACL 问题，经用户批准后备份并定点修复文件权限。
---

# Windows 沙箱与文件权限排查（LightPilot 适配版）

本技能用于区分「安全策略故意拦截」与「Windows 文件权限（ACL）确实缺失」两类问题。**预期策略拦截不需要也不能通过改 ACL 解决。**

## 1. 先判断是不是策略拦截（不要改 ACL）

以下属于 LightPilot 自身安全策略，不是文件权限故障：
- 写入/修改路径超出当前工作区（`resolveInside` 边界拒绝）；
- 权限档位为「只读」（readonly）拒绝写文件/执行写命令，或「标准」档位等待用户批准；
- `.git/config`、`.git/hooks` 等受保护元数据路径、`isProtectedPath` 拒绝，或 `.env`/私钥等敏感文件读取被拦截；
- 命令沙箱为 `read-only` 档；
- 沙箱本身报 `SANDBOX_UNAVAILABLE` / `SANDBOX_PREPARATION_FAILED`：这是沙箱后端或辅助程序不可用，**先走普通命令排查或让用户在弹窗中批准单次无沙箱执行**，不要去改 ACL。

只有「目标位于允许写入的工作区内、权限档位允许，但系统返回 `Access is denied` / `拒绝访问` / `EPERM` / `EACCES` / Win32 错误 5」时，才继续排查 ACL。

## 2. 只读检查（不改任何权限）

先在普通沙箱内查看目标属性与当前登录用户 SID：

```powershell
$id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
Write-Host "User: $($id.Name) SID: $($id.User.Value)"
$target = '<工作区相对或绝对路径>'
(Get-Acl -LiteralPath $target).Owner
(Get-Acl -LiteralPath $target).Access | Format-Table IdentityReference, FileSystemRights, AccessControlType, IsInherited -AutoSize
```

也可以逐层检查目标及其祖先目录（LightPilot Windows 沙箱使用受限令牌 + Low IL，目录需要允许当前用户的写入权限以及低完整性标签不被阻断）。**只读查询无需改 ACL，也不需要提权。**

## 3. 需要修复时：先备份、一次审批、定点授权

修改文件 ACL 必须由沙箱外执行，并且**永远使用单次提权参数请求用户批准**（LightPilot 规则）：
- 调用 `run_command` 时传入 `sandbox_permissions: "danger-full-access"`，并附带清晰的 `justification`（≤500 字）。
- `justification` 面向用户用大白话写：改的是哪个具体目录、会做什么（先备份 ACL 到工作区文件，再给当前登录用户补上该目录的修改权限，不删除已有拒绝项、不夺取所有权、不碰其他盘目录、文件内容不变、给出还原方式）。不要在 `justification` 里堆砌英文开关名。
- 范围限制：只允许修改当前工作区根目录或其内部路径（或用户在指令里明确点名的那一个目录）。绝不扩大到 `C:\`、用户根目录或整个系统盘。绝不使用 `runas` 或 UAC 提权，绝不手动删 Deny ACE 或递归重置整棵子树权限（`/reset /T`）。

将下面的自包含脚本写到工作区临时文件（如 `.acl-repair.ps1`）再执行（替换尖括号参数；`-WorkspaceRoot` 固定为当前工作区绝对路径）：

```powershell
param([string]$Target, [string]$WorkspaceRoot)
$ErrorActionPreference = 'Stop'
$fullT = [IO.Path]::GetFullPath($Target).TrimEnd('\')
$fullW = [IO.Path]::GetFullPath($WorkspaceRoot).TrimEnd('\')
if ($fullT -ne $fullW -and -not $fullT.StartsWith($fullW + '\', [StringComparison]::OrdinalIgnoreCase)) {
  Write-Error "目标超出允许的工作区范围，已拒绝执行"; exit 2
}
$bakDir = Join-Path $fullW 'acl-backups'
New-Item -ItemType Directory -Force -Path $bakDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$acl = Get-Acl -LiteralPath $fullT
$sddl = $acl.Sddl
Set-Content -LiteralPath (Join-Path $bakDir "sddl-$stamp.sddl.txt") -Value $sddl -Encoding UTF8
$restore = Join-Path $bakDir "restore-$stamp.ps1"
@("Set-Acl -LiteralPath '$($fullT.Replace("'","''"))' -SecurityDescriptorSddl '$($sddl.Replace("'","''"))'") | Set-Content -LiteralPath $restore -Encoding UTF8
$id = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($id.User, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.SetAccessRule($rule)
Set-Acl -LiteralPath $fullT -AclObject $acl
$after = Get-Acl -LiteralPath $fullT
$ok = ($after.Access | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -eq $id.Name -and ($_.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::Modify) }).Count -gt 0
Write-Output "BACKUP=$(Join-Path $bakDir "sddl-$stamp.sddl.txt")"
Write-Output "RESTORE_SCRIPT=$restore"
Write-Output "VERIFIED=$ok"
```

## 4. 修复后验证与收尾

1. 只有输出 `VERIFIED=True` 才算这次权限补写被系统确认；随后**在沙箱内重试原来的失败操作一次**（恢复正常沙箱 `run_command`，不带提权）。
2. 若原操作仍失败：
   - 若仍报权限 5 错误，报告新的具体报错文件路径，必要时对那一个更深的目录单独再走一次「一次调用、一次审批」；
   - 若是其它错误（文件不存在、占用锁定、代码语法、策略拒绝），按新错误处理，不要反复重跑 ACL 脚本。
3. 若修改被拒绝、命令失败或 `VERIFIED=False`：停止，不重复重试，不手动清 Deny 项；告知用户备份文件位置与还原脚本（`acl-backups/restore-*.ps1`），并建议用户在确认可信后临时把该对话权限切到「完全权限」或由用户手动排查。明确标注刚才是经用户批准的「单次无沙箱执行」，不是沙箱内部自动修复。
