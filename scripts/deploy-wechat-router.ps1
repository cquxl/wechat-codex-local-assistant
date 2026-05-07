$ErrorActionPreference = 'Stop'

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$script:ProjectRoot = $ProjectRoot
. (Join-Path $PSScriptRoot 'env-utils.ps1')
Import-SystemCommandPath

$WorkerRoot = Join-Path $ProjectRoot 'worker\wechat-router'
if (-not (Test-Path $WorkerRoot)) {
  throw "Worker directory not found: $WorkerRoot"
}

Push-Location $WorkerRoot
try {
  npx wrangler deploy
} finally {
  Pop-Location
}
