<#
.SYNOPSIS
    Interactive multi-account OAuth login helper for CLIProxyAPI (Claude, Codex, Antigravity, Google Ultra).
#>
$ErrorActionPreference = "Stop"
$RepoRoot = $PSScriptRoot
Set-Location $RepoRoot

$proxyExe = Join-Path $RepoRoot "bin\cliproxyapi.exe"
$proxyCfg = Join-Path $RepoRoot "configs\cliproxy-config.yaml"
$authDir  = Join-Path $RepoRoot ".auth\cliproxy"
$syncPy   = Join-Path $RepoRoot "scripts\sync-ccr-config.py"

if (-not (Test-Path $proxyExe)) {
    Write-Error "Missing bin\cliproxyapi.exe"
    exit 1
}
if (-not (Test-Path $authDir)) {
    New-Item -ItemType Directory -Force -Path $authDir | Out-Null
}

function Show-SavedTokens {
    Write-Host ""
    $files = Get-ChildItem -Path $authDir -Filter "*.json" -File -ErrorAction SilentlyContinue | Sort-Object Name
    $count = if ($files) { @($files).Count } else { 0 }
    Write-Host ("Saved OAuth tokens in .auth\cliproxy ({0}):" -f $count) -ForegroundColor Cyan
    if ($count -eq 0) {
        Write-Host "  (none yet / meg nincs bejelentkezett fiok)" -ForegroundColor DarkGray
    } else {
        foreach ($f in $files) {
            Write-Host ("  - {0}  ({1:yyyy-MM-dd HH:mm})" -f $f.Name, $f.LastWriteTime) -ForegroundColor Green
        }
    }
    Write-Host ""
}

function Sync-AndReloadCcr {
    Write-Host ""
    Write-Host "=== Syncing CLIProxyAPI models into CCR ===" -ForegroundColor Cyan

    if (Test-Path $syncPy) {
        & python $syncPy
    } else {
        Write-Warning "scripts\sync-ccr-config.py not found."
    }

    $ccrCmd = (Get-Command ccr.cmd -ErrorAction SilentlyContinue).Source
    if (-not $ccrCmd) {
        $fallback = Join-Path $env:APPDATA "npm\ccr.cmd"
        if (Test-Path $fallback) { $ccrCmd = $fallback }
    }
    if ($ccrCmd) {
        Write-Host "Restarting claude-code-router (ccr stop / ccr start)..." -ForegroundColor Yellow
        & cmd.exe /c "`"$ccrCmd`" stop" | Out-Null
        Start-Sleep -Seconds 1
        & cmd.exe /c "`"$ccrCmd`" start"
    } else {
        Write-Warning "ccr.cmd not found; restart claude-code-router manually."
    }

    $proxyPort = if ($env:CLIPROXY_PORT) { [int]$env:CLIPROXY_PORT } else { 8317 }
    $proxyKey = if ($env:CLIPROXY_API_KEY) { $env:CLIPROXY_API_KEY } else { "cliproxy-local-key" }
    try {
        $resp = Invoke-RestMethod -Uri ("http://127.0.0.1:{0}/v1/models" -f $proxyPort) -Headers @{ Authorization = "Bearer $proxyKey" } -TimeoutSec 3 -ErrorAction Stop
        $models = @($resp.data | ForEach-Object { $_.id } | Where-Object { $_ })
        Write-Host ("CLIProxyAPI live models ({0}):" -f $models.Count) -ForegroundColor Green
        if ($models.Count -gt 0) {
            foreach ($m in $models) {
                Write-Host ("  - {0}" -f $m) -ForegroundColor DarkGreen
            }
        } else {
            Write-Host "  (none yet)" -ForegroundColor DarkGray
        }
    } catch {
        Write-Warning ("Could not query http://127.0.0.1:{0}/v1/models ({1})" -f $proxyPort, $_.Exception.Message)
    }
    Write-Host ""
}

$didLogin = $false

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  CLIProxyAPI - Multi-Account OAuth Login Helper" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

while ($true) {
    Show-SavedTokens

    Write-Host "Choose provider / Valassz szolgaltatot:" -ForegroundColor White
    Write-Host "  1  : Claude Pro/Max            (-claude-login)"
    Write-Host "  1N : Claude Pro/Max No-Browser (-claude-login -no-browser, Incognito / 2. fiok)"
    Write-Host "  2  : ChatGPT/Codex             (-codex-login)"
    Write-Host "  2D : ChatGPT/Codex Device Code (-codex-device-login, ajanlott 6 fiokhoz)"
    Write-Host "  2N : ChatGPT/Codex No-Browser  (-codex-login -no-browser, Incognito)"
    Write-Host "  3  : Google Antigravity        (-antigravity-login)"
    Write-Host "  4  : Google AI Ultra           (-google-ultra-login)"
    Write-Host "  S  : Sync & Reload CCR         (modelllista frissitese es CCR ujrainditas)"
    Write-Host "  Q  : Quit / Kilepes            (ha volt bejelentkezes, automatikusan szinkronizal)"
    Write-Host ""

    $choice = (Read-Host "Enter choice (1, 1N, 2, 2D, 2N, 3, 4, S, Q)").Trim().ToUpperInvariant()

    if ($choice -eq "S") {
        Sync-AndReloadCcr
        continue
    }
    if ($choice -eq "Q") {
        if ($didLogin) {
            Sync-AndReloadCcr
        }
        break
    }

    $loginArgs = switch ($choice) {
        "1"  { @("-claude-login") }
        "1N" { @("-claude-login", "-no-browser") }
        "2"  { @("-codex-login") }
        "2D" { @("-codex-device-login") }
        "2N" { @("-codex-login", "-no-browser") }
        "3"  { @("-antigravity-login") }
        "4"  { @("-google-ultra-login") }
        default { $null }
    }

    if (-not $loginArgs) {
        Write-Warning "Invalid choice: $choice"
        continue
    }

    Write-Host ""
    Write-Host ("Running: .\bin\cliproxyapi.exe -config configs\cliproxy-config.yaml {0}" -f ($loginArgs -join " ")) -ForegroundColor Yellow
    Write-Host ""
    & $proxyExe -config $proxyCfg @loginArgs
    $didLogin = $true
}
