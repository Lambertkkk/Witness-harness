param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\Witness")
)

$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$resources = Join-Path $InstallDir "resources"
$exe = Join-Path $InstallDir "Witness.exe"
if (-not (Test-Path -LiteralPath $exe) -or -not (Test-Path -LiteralPath (Join-Path $resources "app.asar"))) {
    throw "Witness 0.1.0 was not found at $InstallDir. Set -InstallDir if it is installed elsewhere."
}
if (-not (Test-Path -LiteralPath (Join-Path $src "app.asar.patched"))) {
    throw "app.asar.patched is missing from the package."
}

$running = Get-Process -Name Witness -ErrorAction SilentlyContinue
if ($running) {
    Write-Host "Closing Witness to apply the remote bridge..."
    $running | Stop-Process -Force
    Start-Sleep -Seconds 2
}

$original = Join-Path $resources "app.asar.original"
if (-not (Test-Path -LiteralPath $original)) {
    Copy-Item -LiteralPath (Join-Path $resources "app.asar") -Destination $original -Force
}
Copy-Item -LiteralPath (Join-Path $src "app.asar.original") -Destination $original -Force
Copy-Item -LiteralPath (Join-Path $src "app.asar.patched") -Destination (Join-Path $resources "app.asar") -Force
Write-Host "Installed remote bridge. Original app.asar is kept at $original"

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Process -FilePath $exe | Out-Null
Start-Sleep -Seconds 5
& (Join-Path $src "witness-remote.cmd") status
Write-Host ""
Write-Host "If Funnel is not configured yet, run: witness-remote.cmd setup"
