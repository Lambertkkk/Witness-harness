param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\Witness")
)

$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$resources = Join-Path $InstallDir "resources"
$exe = Join-Path $InstallDir "Witness.exe"
$original = Join-Path $src "app.asar.original"
if (-not (Test-Path -LiteralPath $original)) {
    throw "app.asar.original is missing from the package."
}

Get-Process -Name Witness -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
Copy-Item -LiteralPath $original -Destination (Join-Path $resources "app.asar") -Force
Write-Host "Restored the original Witness app.asar. Session history and settings were not touched."
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Process -FilePath $exe | Out-Null
Start-Sleep -Seconds 3
Write-Host "Remote bridge removed. You may also run: tailscale funnel reset"
