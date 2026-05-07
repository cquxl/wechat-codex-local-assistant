$ErrorActionPreference = 'Stop'

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$script:ProjectRoot = $ProjectRoot
. (Join-Path $PSScriptRoot 'env-utils.ps1')
Import-SystemCommandPath

$StartScript = Join-Path $ProjectRoot 'scripts\start-background.ps1'

$TaskName = Read-DotEnvValue -Name 'STARTUP_TASK_NAME' -Default 'WechatCodexAssistant'

$Action = New-ScheduledTaskAction `
  -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$StartScript`""

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 0)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description 'Start WeChat Codex assistant and Cloudflare Tunnel at user logon.' `
  -Force | Out-Null

Write-Host "Installed startup task: $TaskName"
Write-Host "Run now: powershell -ExecutionPolicy Bypass -File `"$StartScript`""
