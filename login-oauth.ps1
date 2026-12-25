<#
.SYNOPSIS
    Interactive OAuth account login helper for CLIProxyAPI (Claude, Codex, Antigravity, Google Ultra).
#>
$ErrorActionPreference = "Stop"
$RepoRoot = $PSScriptRoot
Set-Location $RepoRoot

$proxyExe = Join-Path $RepoRoot "bin\cliproxyapi.exe"
$proxyCfg = Join-Path $RepoRoot "configs\cliproxy-config.yaml"
$authDir  = Join-Path $RepoRoot ".auth\cliproxy"

if (-not (Test-Path $proxyExe)) {
    Write-Error "Missing bin\cliproxyapi.exe"
    exit 1
}
if (-not (Test-Path $authDir)) {
    New-Item -ItemType Directory -Force -Path $authDir | Out-Null
}

function Show-SavedTokens {
    Write-Host ""
    Write-Host "Saved OAuth tokens in .auth\cliproxy:" -ForegroundColor Cyan
    $files = Get-ChildItem -Path $authDir -File -ErrorAction SilentlyContinue
    if (-not $files -or $files.Count -eq 0) {
        Write-Host "  (none yet / meg nincs bejelentkezett fiok)" -ForegroundColor DarkGray
    } else {
        foreach ($f in $files) {
            Write-Host ("  - {0}  ({1:yyyy-MM-dd HH:mm})" -f $f.Name, $f.LastWriteTime) -ForegroundColor Green
        }
    }
    Write-Host ""
}

Write-Host "==============================================" -ForegroundColor Cyan
Write-Host "  CLIProxyAPI - OAuth Account Login Helper" -ForegroundColor Cyan
Write-Host "==============================================" -ForegroundColor Cyan

Show-SavedTokens

Write-Host "Choose provider / Valassz szolgaltatot:" -ForegroundColor White
Write-Host "  1: Claude Pro/Max      (-claude-login)"
Write-Host "  2: ChatGPT/Codex       (-codex-login)"
Write-Host "  3: Google Antigravity  (-antigravity-login)"
Write-Host "  4: Google Ultra        (-google-ultra-login)"
Write-Host "  Q: Quit / Kilepes"
Write-Host ""

$choice = (Read-Host "Enter choice (1-4 or Q)").Trim().ToUpperInvariant()

$flag = switch ($choice) {
    "1" { "-claude-login" }
    "2" { "-codex-login" }
    "3" { "-antigravity-login" }
    "4" { "-google-ultra-login" }
    "Q" { exit 0 }
    default {
        Write-Warning "Invalid choice: $choice"
        exit 1
    }
}

Write-Host ""
Write-Host "Running: .\bin\cliproxyapi.exe -config configs\cliproxy-config.yaml $flag" -ForegroundColor Yellow
Write-Host ""
& $proxyExe -config $proxyCfg $flag

Show-SavedTokens
