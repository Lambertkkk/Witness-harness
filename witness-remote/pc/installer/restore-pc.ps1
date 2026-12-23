param(
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\Witness"),
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$src = $PSScriptRoot
$resources = Join-Path $InstallDir "resources"
$exe = Join-Path $InstallDir "Witness.exe"
$installedAsar = Join-Path $resources "app.asar"
$cleanBackup = Join-Path $resources "app.asar.witness-remote-original"
$packageBaseline = Join-Path $src "app.asar.original"

if (-not (Test-Path -LiteralPath $installedAsar)) {
    throw "Witness app.asar was not found at $resources. Check -InstallDir."
}
$original = if (Test-Path -LiteralPath $cleanBackup) {
    $cleanBackup
} elseif (Test-Path -LiteralPath $packageBaseline) {
    $packageBaseline
} else {
    throw "No clean Witness baseline was found. The package's app.asar.original is missing too."
}

$running = Get-Process -Name Witness -ErrorAction SilentlyContinue
if ($running) {
    if (-not $Force) {
        throw "Witness 正在运行。请先保存编辑内容，并从托盘图标菜单完全退出 Witness 后再运行；或显式使用 -Force。"
    }
    $running | Stop-Process -Force
    Start-Sleep -Seconds 2
}

Copy-Item -LiteralPath $original -Destination $installedAsar -Force
Write-Host "Restored the clean Witness app.asar. Session history and settings were not touched."

# A restored installation no longer has a listener on the old Funnel port.
# Remove the mapping so another local process cannot inherit public traffic.
$tailscale = $env:WITNESS_TAILSCALE_EXE
if (-not $tailscale) {
    $tailscale = @(
        "C:\Program Files\Tailscale\tailscale.exe",
        "C:\Program Files (x86)\Tailscale\tailscale.exe"
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if ($tailscale) {
    try {
        & $tailscale funnel reset 2>$null | Out-Null
        Write-Host "Tailscale Funnel mapping cleared."
    } catch {
        Write-Host "Could not clear Tailscale Funnel mapping; run: tailscale funnel reset"
    }
} else {
    Write-Host "If Funnel was configured, run: tailscale funnel reset"
}

Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Process -FilePath $exe | Out-Null
Start-Sleep -Seconds 3
Write-Host "Remote bridge removed."
