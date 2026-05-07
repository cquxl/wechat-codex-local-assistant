$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$script:ProjectRoot = $ProjectRoot
. (Join-Path $PSScriptRoot 'env-utils.ps1')
Import-SystemCommandPath

$Port = [int](Read-DotEnvValue -Name 'PORT' -Default '3000')
$WebAppToken = Read-DotEnvValue -Name 'WEB_APP_TOKEN' -Default ''
$TunnelName = Read-DotEnvValue -Name 'CLOUDFLARED_TUNNEL_NAME' -Default 'codex-wechat'
$TaskName = Read-DotEnvValue -Name 'STARTUP_TASK_NAME' -Default 'WechatCodexAssistant'
$StatusUrl = "http://localhost:$Port/api/status"
if ($WebAppToken) { $StatusUrl = "$StatusUrl`?key=$WebAppToken" }

$nodePort = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
$cloudflared = Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match [regex]::Escape($TunnelName) }
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue

Write-Host "WeChat Claude Code Assistant status"
Write-Host "Project: $ProjectRoot"
Write-Host ""
Write-Host ("Node server : " + ($(if ($nodePort) { "running on port $Port" } else { "stopped" })))
Write-Host ("Cloudflared : " + ($(if ($cloudflared) { "running tunnel $TunnelName (PID: " + (($cloudflared | Select-Object -ExpandProperty ProcessId) -join ', ') + ")" } else { "stopped" })))
Write-Host ("Startup task: " + ($(if ($task) { $task.State } else { "not installed" })))

if ($nodePort) {
  try {
    $status = Invoke-RestMethod -Uri $StatusUrl -TimeoutSec 3
    Write-Host ""
    Write-Host "Bridge API  : online"
    $engine = if ($status.engine) { $status.engine } else { 'cli' }
    Write-Host "Engine      : $engine"
    if ($engine -eq 'claude-cli') {
      Write-Host "Claude Code : $($status.claude)"
      Write-Host "Model       : $($status.model)"
      Write-Host "Workdir     : $($status.workdir)"
      Write-Host "Permission  : $($status.permissionLevel) (mode: $($status.permissionMode))"
    } else {
      Write-Host "Codex       : $($status.codex)"
      Write-Host "Model       : $($status.model)"
      Write-Host "Workdir     : $($status.workdir)"
      Write-Host "Permission  : $($status.permissionLevel)"
    }
  } catch {
    Write-Host ""
    Write-Host "Bridge API  : not responding"
  }
}
