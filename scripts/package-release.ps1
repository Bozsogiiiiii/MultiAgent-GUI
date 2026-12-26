[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

if (-not (Test-Path "Agentorium.exe")) {
    throw "Agentorium.exe is missing. Run scripts\build-desktop-exe.ps1 first."
}

$version = (Get-Content "VERSION" -Raw).Trim()
$name = "Agentorium-$version-windows.zip"
New-Item -ItemType Directory -Force -Path "dist" | Out-Null

# Only committed files plus the EXE, so local settings and secrets cannot get in.
& git -c core.autocrlf=false -c core.eol=lf archive --format=zip --prefix=Agentorium/ --add-file=Agentorium.exe --output "dist/$name" HEAD
if ($LASTEXITCODE -ne 0) {
    throw "git archive exited with code $LASTEXITCODE"
}

$hash = (Get-FileHash "dist/$name" -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText((Join-Path $RepoRoot "dist\SHA256SUMS.txt"), "$hash  $name`n")
Write-Host "[package] OK: dist\$name"
