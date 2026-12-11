param(
  [switch]$DryRun,
  [switch]$Strict
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $RepoRoot

try {
  if (-not (Get-Command stitch -ErrorAction SilentlyContinue)) {
    Write-Warning "Stitch CLI ('stitch') is not installed. Run: npm install -g @google/stitch"
    if ($Strict) { exit 1 }
    exit 0
  }

  $hasEnvKey = -not [string]::IsNullOrWhiteSpace($env:STITCH_API_KEY)
  $statusJson = stitch status --json 2>$null | Out-String
  $isAuthenticated = $false
  if ($statusJson) {
    try {
      $status = $statusJson | ConvertFrom-Json
      $isAuthenticated = [bool]$status.authenticated
    } catch {
      $isAuthenticated = $false
    }
  }

  if (-not $DryRun -and -not $isAuthenticated -and -not $hasEnvKey) {
    Write-Warning "Stitch is not authenticated. Run 'stitch login' or 'stitch login --api-key <KEY>' (or set STITCH_API_KEY), then re-run 'npm run stitch:upload'."
    if ($Strict) { exit 1 }
    exit 0
  }

  if ($DryRun) {
    stitch upload code . --dry-run
  } else {
    stitch upload code .
  }
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
} finally {
  Pop-Location
}
