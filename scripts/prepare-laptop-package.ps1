$ErrorActionPreference = 'Stop'

$ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$OutputRoot = Join-Path $ProjectRoot 'dist'
$StageRoot = Join-Path $OutputRoot 'wechat-codex-local-assistant-laptop'
$ZipPath = Join-Path $OutputRoot 'wechat-codex-local-assistant-laptop.zip'

if (Test-Path $StageRoot) {
  Remove-Item -LiteralPath $StageRoot -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $StageRoot | Out-Null

$excludedDirs = @(
  '\node_modules',
  '\logs',
  '\dist',
  '\.git'
)

$excludedFiles = @(
  '\.env',
  '\package-lock.json'
)

Get-ChildItem -LiteralPath $ProjectRoot -Force | ForEach-Object {
  $relative = $_.FullName.Substring($ProjectRoot.Path.Length)
  if ($excludedDirs | Where-Object { $relative -ieq $_ -or $relative.StartsWith($_ + '\', [StringComparison]::OrdinalIgnoreCase) }) {
    return
  }
  if ($excludedFiles | Where-Object { $relative -ieq $_ }) {
    return
  }
  Copy-Item -LiteralPath $_.FullName -Destination $StageRoot -Recurse -Force
}

Copy-Item -LiteralPath (Join-Path $ProjectRoot '.env.laptop.example') -Destination (Join-Path $StageRoot '.env.example') -Force

if (Test-Path $ZipPath) {
  Remove-Item -LiteralPath $ZipPath -Force
}
Compress-Archive -Path (Join-Path $StageRoot '*') -DestinationPath $ZipPath -Force

Write-Host "Laptop package created:"
Write-Host $ZipPath
Write-Host ""
Write-Host "On the laptop:"
Write-Host "1. Unzip it into the existing project folder or a new folder."
Write-Host "2. Copy .env.example to .env."
Write-Host "3. Fill WEB_APP_TOKEN, WECHAT_TOKEN, CODEX_WORKDIR, CLAUDE_WORKDIR."
Write-Host "4. Run npm install, then codex_wechat restart."

