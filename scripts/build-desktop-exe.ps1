<#
.SYNOPSIS
    Builds standalone ClaudeMissionControl.exe using PyInstaller.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

$iconPath = Join-Path $RepoRoot "static\icon.ico"
if (-not (Test-Path $iconPath)) {
    throw "Missing icon file: $iconPath"
}

$workDir = Join-Path $RepoRoot "build\pyinstaller"
New-Item -ItemType Directory -Force -Path $workDir | Out-Null

Write-Host "[build] Building ClaudeMissionControl.exe via PyInstaller..." -ForegroundColor Cyan

& python -m PyInstaller `
    --noconfirm `
    --onefile `
    --windowed `
    --name ClaudeMissionControl `
    --icon "$iconPath" `
    --distpath . `
    --workpath "build\pyinstaller" `
    --specpath "build\pyinstaller" `
    --collect-all webview `
    --hidden-import sqlite3 `
    --hidden-import zipfile `
    --hidden-import http.server `
    --hidden-import mimetypes `
    --hidden-import queue `
    --hidden-import urllib.request `
    --hidden-import urllib.error `
    --hidden-import urllib.parse `
    desktop_app.py

if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller exited with code $LASTEXITCODE"
}

$exePath = Join-Path $RepoRoot "ClaudeMissionControl.exe"
if (-not (Test-Path $exePath)) {
    throw "Expected output not found: $exePath"
}

$sizeMb = [Math]::Round(((Get-Item $exePath).Length / 1MB), 2)
Write-Host "[build] OK: $exePath ($sizeMb MB)" -ForegroundColor Green
