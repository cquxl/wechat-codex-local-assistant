$ErrorActionPreference = 'Stop'

$StopScript = Join-Path $PSScriptRoot 'stop-background.ps1'
$StartScript = Join-Path $PSScriptRoot 'start-background.ps1'

powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript
Start-Sleep -Seconds 2
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StartScript
Start-Sleep -Seconds 2
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'status.ps1')
