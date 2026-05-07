function Import-SystemCommandPath {
  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $processPath = [Environment]::GetEnvironmentVariable('Path', 'Process')

  $paths = @()
  foreach ($group in @($machinePath, $userPath, $processPath)) {
    foreach ($item in ($group -split ';')) {
      $clean = $item.Trim()
      if (-not $clean) { continue }
      if ($paths -contains $clean) { continue }
      $paths += $clean
    }
  }

  $env:Path = ($paths -join ';')
}

function Read-DotEnvValue {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [string]$Default = ''
  )

  if (-not $script:ProjectRoot) {
    $script:ProjectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
  }

  $envPath = Join-Path $script:ProjectRoot '.env'
  if (-not (Test-Path $envPath)) { return $Default }
  $line = Get-Content -LiteralPath $envPath -Encoding UTF8 | Where-Object { $_ -match "^\s*$([regex]::Escape($Name))=" } | Select-Object -Last 1
  if (-not $line) { return $Default }
  return ($line -replace "^\s*$([regex]::Escape($Name))=", '').Trim().Trim('"').Trim("'")
}
