$ErrorActionPreference = 'Stop'

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$script:ProjectRoot = $ProjectRoot
. (Join-Path $PSScriptRoot 'env-utils.ps1')
Import-SystemCommandPath

$TaskName = Read-DotEnvValue -Name 'STARTUP_TASK_NAME' -Default 'WechatCodexAssistant'
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Host "Removed startup task: $TaskName"
