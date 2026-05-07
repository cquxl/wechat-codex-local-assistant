$ErrorActionPreference = 'Continue'

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$script:ProjectRoot = $ProjectRoot
. (Join-Path $PSScriptRoot 'env-utils.ps1')
Import-SystemCommandPath

$Port = [int](Read-DotEnvValue -Name 'PORT' -Default '3000')
$TunnelName = Read-DotEnvValue -Name 'CLOUDFLARED_TUNNEL_NAME' -Default 'codex-wechat'

$nodeConnections = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
foreach ($connection in $nodeConnections) {
  Stop-Process -Id $connection.OwningProcess -Force -ErrorAction SilentlyContinue
}

Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match [regex]::Escape($TunnelName) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Write-Host "Stopped WeChat Codex assistant background processes."
