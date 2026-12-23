param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\Witness"),
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$resources = Join-Path $InstallDir "resources"
$exe = Join-Path $InstallDir "Witness.exe"
$installedAsar = Join-Path $resources "app.asar"
$patchedAsar = Join-Path $src "app.asar.patched"
$expectedOriginal = Join-Path $src "app.asar.original"
$cleanBackup = Join-Path $resources "app.asar.witness-remote-original"

if (-not (Test-Path -LiteralPath $exe) -or -not (Test-Path -LiteralPath $installedAsar)) {
    throw "Witness 0.1.0 was not found at $InstallDir. Set -InstallDir if it is installed elsewhere."
}
if (-not (Test-Path -LiteralPath $patchedAsar) -or -not (Test-Path -LiteralPath $expectedOriginal)) {
    throw "The package is incomplete: app.asar.patched / app.asar.original is missing."
}

$running = Get-Process -Name Witness -ErrorAction SilentlyContinue
if ($running) {
    if (-not $Force) {
        throw "Witness 正在运行。请先保存编辑内容，并从托盘图标菜单完全退出 Witness 后再运行；或显式使用 -Force（会强制结束进程）。"
    }
    Write-Host "Force-closing Witness..."
    $running | Stop-Process -Force
    Start-Sleep -Seconds 2
}

$hashInstalled = (Get-FileHash -LiteralPath $installedAsar -Algorithm SHA256).Hash
$hashOriginal = (Get-FileHash -LiteralPath $expectedOriginal -Algorithm SHA256).Hash
$hashPatched = (Get-FileHash -LiteralPath $patchedAsar -Algorithm SHA256).Hash

if ($hashInstalled -eq $hashPatched) {
    Write-Host "Remote bridge is already up to date; no files changed."
} else {
    if ($hashInstalled -ne $hashOriginal) {
        throw "The installed app.asar does not match this package's Witness baseline (Witness may have been upgraded). Nothing was changed. Run restore-pc.cmd first if this is an older bridge build."
    }
    if (-not (Test-Path -LiteralPath $cleanBackup)) {
        Copy-Item -LiteralPath $installedAsar -Destination $cleanBackup -Force
        Write-Host "Saved the clean Witness ASAR once: $cleanBackup"
    }
    Copy-Item -LiteralPath $patchedAsar -Destination $installedAsar -Force
    Write-Host "Installed the remote bridge. Clean baseline kept at $cleanBackup"
}

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Process -FilePath $exe | Out-Null
Start-Sleep -Seconds 5
& (Join-Path $src "witness-remote.cmd") status
Write-Host ""
Write-Host "If Funnel is not configured yet, run: witness-remote.cmd setup"
