<#
.SYNOPSIS
    One-command launcher for Claude Mission Control (Windows 11).

.PARAMETER InstallHooks
    Merge configs\claude-hooks.json into ~/.claude/settings.json before starting.

.PARAMETER NoBrowser
    Do not automatically open the UI in the default browser.

.PARAMETER NoRouter
    Skip starting CLIProxyAPI (port 8317) and claude-code-router (port 3456).

.PARAMETER NoClaw3D
    Skip starting the Claw3D gateway bridge (port 18789) and Claw3D 3D Office server (port 3000).

.PARAMETER Port
    Port for the Mission Control server (default: 8787).
#>
[CmdletBinding()]
param(
    [switch]$InstallHooks,
    [switch]$NoBrowser,
    [switch]$NoRouter,
    [switch]$NoClaw3D,
    [int]$Port = 8787
)

$ErrorActionPreference = "Stop"
$RepoRoot = $PSScriptRoot
Set-Location $RepoRoot

# Refresh PATH with Machine + User so node, npm, claude, ccr, python are always found
$machinePath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
$userPath = [System.Environment]::GetEnvironmentVariable("Path", "User")
$env:Path = "$machinePath;$userPath"

# Load .env if present
$envFile = Join-Path $RepoRoot ".env"
if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        $line = $_.Trim()
        if ($line -and -not $line.StartsWith("#") -and $line.Contains("=")) {
            $idx = $line.IndexOf("=")
            $k = $line.Substring(0, $idx).Trim()
            $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
            [System.Environment]::SetEnvironmentVariable($k, $v, "Process")
        }
    }
    Write-Host "[env] Loaded .env" -ForegroundColor DarkGray
}

function Test-PortOpen([int]$p) {
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $ar = $tcp.BeginConnect("127.0.0.1", $p, $null, $null)
        $wait = $ar.AsyncWaitHandle.WaitOne(250, $false)
        if ($wait -and $tcp.Connected) {
            $tcp.Close()
            return $true
        }
        $tcp.Close()
        return $false
    } catch {
        return $false
    }
}

if ($InstallHooks) {
    $hookScript = Join-Path $RepoRoot "scripts\install-hooks.ps1"
    if (Test-Path $hookScript) {
        & $hookScript
    } else {
        Write-Warning "scripts\install-hooks.ps1 not found."
    }
}

$children = @()
$ccrStartedByUs = $false
$ccrCmdExe = $null

try {
    # 1. CLIProxyAPI (port 8317)
    $proxyStatus = "SKIPPED"
    $proxyExe = Join-Path $RepoRoot "bin\cliproxyapi.exe"
    $proxyCfg = Join-Path $RepoRoot "configs\cliproxy-config.yaml"
    $proxyPort = if ($env:CLIPROXY_PORT) { [int]$env:CLIPROXY_PORT } else { 8317 }
    if (-not $NoRouter) {
        if (Test-PortOpen $proxyPort) {
            $proxyStatus = "ALREADY RUNNING ($proxyPort)"
        } elseif ((Test-Path $proxyExe) -and (Test-Path $proxyCfg)) {
            $authDir = Join-Path $RepoRoot ".auth\cliproxy"
            if (-not (Test-Path $authDir)) { New-Item -ItemType Directory -Force -Path $authDir | Out-Null }
            $p = Start-Process -FilePath $proxyExe -ArgumentList "-config", "`"$proxyCfg`"" -PassThru -WindowStyle Hidden
            $children += $p
            Start-Sleep -Milliseconds 600
            $proxyStatus = "STARTED (PID $($p.Id), port $proxyPort)"
        } elseif (-not (Test-Path $proxyExe)) {
            $proxyStatus = "NOT INSTALLED (bin\cliproxyapi.exe)"
        } else {
            $proxyStatus = "NO CONFIG (configs\cliproxy-config.yaml)"
        }
    }

    # 2. claude-code-router (port 3456)
    $ccrStatus = "SKIPPED"
    $ccrCmdExe = (Get-Command ccr.cmd -ErrorAction SilentlyContinue).Source
    if (-not $ccrCmdExe) {
        $ccrAlt = Get-Command ccr -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($ccrAlt) { $ccrCmdExe = $ccrAlt.Source }
    }
    $ccrCfg = Join-Path $RepoRoot "configs\ccr-config.json"
    $ccrPort = if ($env:CCR_PORT) { [int]$env:CCR_PORT } else { 3456 }
    if (-not $NoRouter) {
        if (Test-PortOpen $ccrPort) {
            $ccrStatus = "ALREADY RUNNING ($ccrPort)"
        } elseif ($ccrCmdExe -and (Test-Path $ccrCfg)) {
            $ccrDir = Join-Path $env:USERPROFILE ".claude-code-router"
            if (-not (Test-Path $ccrDir)) { New-Item -ItemType Directory -Force -Path $ccrDir | Out-Null }
            $ccrTarget = Join-Path $ccrDir "config.json"
            if (-not (Test-Path $ccrTarget)) {
                Copy-Item -Path $ccrCfg -Destination $ccrTarget -Force
            }
            $syncScript = Join-Path $RepoRoot "scripts\sync-ccr-config.py"
            if (Test-Path $syncScript) {
                & python $syncScript
            }
            $p = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", "`"$ccrCmdExe`" start" -PassThru -WindowStyle Hidden
            $ccrStartedByUs = $true
            for ($i = 0; $i -lt 15; $i++) {
                Start-Sleep -Milliseconds 300
                if (Test-PortOpen $ccrPort) { break }
            }
            if (Test-PortOpen $ccrPort) {
                $ccrStatus = "STARTED (port $ccrPort)"
            } else {
                $ccrStatus = "STARTING (port $ccrPort)"
            }
        } elseif (-not $ccrCmdExe) {
            $ccrStatus = "NOT INSTALLED (npm i -g @musistudio/claude-code-router)"
        } else {
            $ccrStatus = "NO CONFIG (configs\ccr-config.json)"
        }
    }

    # 3. Claw3D WS Gateway Bridge (port 18789) & Claw3D 3D Office Server (port 3000)
    $bridgeStatus = "SKIPPED"
    $claw3dStatus = "SKIPPED"
    $claw3dPort = if ($env:CLAW3D_PORT) { [int]$env:CLAW3D_PORT } else { 3000 }
    $bridgePort = if ($env:CLAW3D_BRIDGE_PORT) { [int]$env:CLAW3D_BRIDGE_PORT } else { 18789 }
    $gatewayToken = if ($env:CLAW3D_GATEWAY_TOKEN) { $env:CLAW3D_GATEWAY_TOKEN } else { "mission-control-local" }
    $nodeExe = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (-not $nodeExe) {
        $nodeAlt = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($nodeAlt) { $nodeExe = $nodeAlt.Source }
    }
    if (-not $NoClaw3D) {
        $bridgeScript = Join-Path $RepoRoot "scripts\claw3d_gateway_bridge.js"
        if (Test-PortOpen $bridgePort) {
            $bridgeStatus = "ALREADY RUNNING ($bridgePort)"
        } elseif (-not $nodeExe) {
            $bridgeStatus = "NODE NOT FOUND"
        } elseif (Test-Path $bridgeScript) {
            $prevBridgePort = $env:CLAW3D_BRIDGE_PORT
            $prevMcUrl = $env:MISSION_CONTROL_URL
            try {
                $env:CLAW3D_BRIDGE_PORT = "$bridgePort"
                $env:MISSION_CONTROL_URL = "http://127.0.0.1:$Port"
                $bp = Start-Process -FilePath $nodeExe -ArgumentList "`"$bridgeScript`"" -WorkingDirectory $RepoRoot -PassThru -WindowStyle Hidden
                $children += $bp
                for ($i = 0; $i -lt 10; $i++) {
                    Start-Sleep -Milliseconds 150
                    if (Test-PortOpen $bridgePort) { break }
                }
                if (Test-PortOpen $bridgePort) {
                    $bridgeStatus = "STARTED (PID $($bp.Id), port $bridgePort)"
                } else {
                    $bridgeStatus = "STARTING (PID $($bp.Id), port $bridgePort)"
                }
            } finally {
                $env:CLAW3D_BRIDGE_PORT = $prevBridgePort
                $env:MISSION_CONTROL_URL = $prevMcUrl
            }
        } else {
            $bridgeStatus = "SCRIPT MISSING (scripts\claw3d_gateway_bridge.js)"
        }

        $claw3dDir = Join-Path $RepoRoot "vendor\claw3d"
        $claw3dEntry = Join-Path $claw3dDir "server\index.js"
        $claw3dNext = Join-Path $claw3dDir ".next"
        if (Test-PortOpen $claw3dPort) {
            $claw3dStatus = "ALREADY RUNNING ($claw3dPort)"
        } elseif (-not $nodeExe) {
            $claw3dStatus = "NODE NOT FOUND"
        } elseif (-not (Test-Path $claw3dEntry)) {
            $claw3dStatus = "NOT INSTALLED (vendor\claw3d)"
        } elseif (-not (Test-Path $claw3dNext)) {
            $claw3dStatus = "NOT BUILT (run npm run build in vendor\claw3d)"
        } else {
            $savedEnv = @{
                NODE_ENV = $env:NODE_ENV
                PORT = $env:PORT
                HOST = $env:HOST
                UPSTREAM_ALLOWLIST = $env:UPSTREAM_ALLOWLIST
                CUSTOM_RUNTIME_ALLOWLIST = $env:CUSTOM_RUNTIME_ALLOWLIST
                CLAW3D_GATEWAY_URL = $env:CLAW3D_GATEWAY_URL
                CLAW3D_GATEWAY_TOKEN = $env:CLAW3D_GATEWAY_TOKEN
                CLAW3D_GATEWAY_ADAPTER_TYPE = $env:CLAW3D_GATEWAY_ADAPTER_TYPE
            }
            try {
                $env:NODE_ENV = "production"
                $env:PORT = "$claw3dPort"
                $env:HOST = "127.0.0.1"
                $env:UPSTREAM_ALLOWLIST = "127.0.0.1,localhost"
                $env:CUSTOM_RUNTIME_ALLOWLIST = "127.0.0.1,localhost"
                $env:CLAW3D_GATEWAY_URL = "ws://127.0.0.1:$bridgePort"
                $env:CLAW3D_GATEWAY_TOKEN = $gatewayToken
                $env:CLAW3D_GATEWAY_ADAPTER_TYPE = "openclaw"
                $cp = Start-Process -FilePath $nodeExe -ArgumentList "server/index.js" -WorkingDirectory $claw3dDir -PassThru -WindowStyle Hidden
                $children += $cp
                for ($i = 0; $i -lt 15; $i++) {
                    Start-Sleep -Milliseconds 200
                    if (Test-PortOpen $claw3dPort) { break }
                }
                if (Test-PortOpen $claw3dPort) {
                    $claw3dStatus = "STARTED (PID $($cp.Id), port $claw3dPort)"
                } else {
                    $claw3dStatus = "STARTING (PID $($cp.Id), port $claw3dPort)"
                }
            } finally {
                foreach ($kv in $savedEnv.GetEnumerator()) {
                    [System.Environment]::SetEnvironmentVariable($kv.Key, $kv.Value, "Process")
                }
            }
        }
    }

    # 4. Mission Control Orchestrator / Unified UI (server.py)
    $url = "http://127.0.0.1:$Port"
    Write-Host ""
    Write-Host "========================================" -ForegroundColor Cyan
    Write-Host "  Claude Mission Control" -ForegroundColor Cyan
    Write-Host "========================================" -ForegroundColor Cyan
    Write-Host ("  Unified UI    : {0}  (Normal | Office 3D | Office 2D | /designer/)" -f $url) -ForegroundColor Green
    Write-Host ("  Orchestrator  : python server.py (port {0})" -f $Port) -ForegroundColor Green
    Write-Host ("  Claw3D 3D     : {0}" -f $claw3dStatus) -ForegroundColor $(if ($claw3dStatus -like "STARTED*" -or $claw3dStatus -like "ALREADY*" -or $claw3dStatus -like "STARTING*") { "Green" } else { "Yellow" })
    Write-Host ("  WS Bridge     : {0}" -f $bridgeStatus) -ForegroundColor $(if ($bridgeStatus -like "STARTED*" -or $bridgeStatus -like "ALREADY*" -or $bridgeStatus -like "STARTING*") { "Green" } else { "Yellow" })
    Write-Host ("  CCR Router    : {0}" -f $ccrStatus) -ForegroundColor $(if ($ccrStatus -like "STARTED*" -or $ccrStatus -like "ALREADY*") { "Green" } else { "Yellow" })
    Write-Host ("  CLIProxyAPI   : {0}" -f $proxyStatus) -ForegroundColor $(if ($proxyStatus -like "STARTED*" -or $proxyStatus -like "ALREADY*") { "Green" } else { "Yellow" })
    Write-Host "========================================" -ForegroundColor Cyan
    Write-Host "  Press Ctrl+C to stop." -ForegroundColor DarkGray
    Write-Host ""

    if (-not $NoBrowser) {
        Start-Job -ScriptBlock {
            param($u)
            Start-Sleep -Milliseconds 900
            Start-Process $u
        } -ArgumentList $url | Out-Null
    }

    $env:PORT = "$Port"
    # Exit code 42 = the auto-updater installed a new version and wants a restart.
    $env:MISSION_CONTROL_LAUNCHER = "start.ps1"
    do {
        & python (Join-Path $RepoRoot "server.py")
    } while ($LASTEXITCODE -eq 42)
} finally {
    if ($ccrStartedByUs -and $ccrCmdExe) {
        Write-Host "Stopping claude-code-router..." -ForegroundColor DarkGray
        & cmd.exe /c "`"$ccrCmdExe`" stop" | Out-Null
    }
    foreach ($proc in $children) {
        if ($proc -and -not $proc.HasExited) {
            Write-Host "Stopping child PID $($proc.Id)..." -ForegroundColor DarkGray
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        }
    }
}
