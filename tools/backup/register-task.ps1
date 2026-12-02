# Run ONCE from an elevated PowerShell (Run as administrator).
# Creates the Windows scheduled task "SDC Nightly DB Backup": daily at 19:00 server time
# (SERVER-APP1 is on Eastern time, so 7 PM Eastern, DST handled by Windows), running as SYSTEM.
$ErrorActionPreference = 'Stop'
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { throw 'Not elevated. Right-click PowerShell > Run as administrator, then run this again.' }

$name = 'SDC Nightly DB Backup'
if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw "Task '$name' already exists. Nothing changed." }

$action  = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -ExecutionPolicy Bypass -File "D:\Backups\run-backup.ps1"' -WorkingDirectory 'D:\Backups'
$trigger = New-ScheduledTaskTrigger -Daily -At '19:00'
$princ   = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$set     = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $princ -Settings $set `
  -Description 'Nightly dump of all MySQL databases and the PostgreSQL DataWarehouse to D:\Backups (7-day retention). Alerts to Teams on failure. See D:\Backups\run-backup.ps1.' | Out-Null

$t = Get-ScheduledTask -TaskName $name
$i = Get-ScheduledTaskInfo -TaskName $name
"Created. State=$($t.State)  RunAs=$($t.Principal.UserId)  NextRun=$($i.NextRunTime)"
