$ErrorActionPreference = 'Stop'

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$script:ProjectRoot = $ProjectRoot
. (Join-Path $PSScriptRoot 'env-utils.ps1')
Import-SystemCommandPath

$LogRoot = Join-Path $ProjectRoot 'logs\startup'
New-Item -ItemType Directory -Force -Path $LogRoot | Out-Null

$Port = [int](Read-DotEnvValue -Name 'PORT' -Default '3000')
$TunnelName = Read-DotEnvValue -Name 'CLOUDFLARED_TUNNEL_NAME' -Default 'codex-wechat'
$CloudflaredConfig = Read-DotEnvValue -Name 'CLOUDFLARED_CONFIG' -Default (Join-Path $env:USERPROFILE '.cloudflared\config.yml')

$TunnelOutLog = Join-Path $LogRoot 'cloudflared.out.log'
$TunnelErrLog = Join-Path $LogRoot 'cloudflared.err.log'
$AppOutLog = Join-Path $LogRoot 'node-app.out.log'
$AppErrLog = Join-Path $LogRoot 'node-app.err.log'

function Start-ManagedProcess {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [Parameter(Mandatory = $true)][string[]]$ArgumentList,
    [Parameter(Mandatory = $true)][string]$WorkingDirectory,
    [Parameter(Mandatory = $true)][string]$OutLogPath,
    [Parameter(Mandatory = $true)][string]$ErrLogPath
  )

  Start-Process `
    -FilePath $FilePath `
    -ArgumentList $ArgumentList `
    -WorkingDirectory $WorkingDirectory `
    -RedirectStandardOutput $OutLogPath `
    -RedirectStandardError $ErrLogPath `
    -WindowStyle Hidden
}

$existingTunnel = Get-CimInstance Win32_Process -Filter "Name = 'cloudflared.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match [regex]::Escape($TunnelName) }
if (-not $existingTunnel) {
  Start-ManagedProcess `
    -FilePath 'cloudflared.exe' `
    -ArgumentList @('--config', $CloudflaredConfig, 'tunnel', 'run', $TunnelName) `
    -WorkingDirectory $ProjectRoot `
    -OutLogPath $TunnelOutLog `
    -ErrLogPath $TunnelErrLog
}

$portInUse = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $portInUse) {
  Start-ManagedProcess `
    -FilePath 'npm.cmd' `
    -ArgumentList @('start') `
    -WorkingDirectory $ProjectRoot `
    -OutLogPath $AppOutLog `
    -ErrLogPath $AppErrLog
}
