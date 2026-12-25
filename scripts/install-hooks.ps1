<#
.SYNOPSIS
    Safely merges Claude Mission Control hooks from configs\claude-hooks.json
    into $env:USERPROFILE\.claude\settings.json.

.PARAMETER HooksConfigPath
    Path to the source hooks JSON file. Defaults to configs\claude-hooks.json.

.PARAMETER SettingsPath
    Target Claude settings.json path. Defaults to $env:USERPROFILE\.claude\settings.json.

.PARAMETER DryRun
    Show what would change without modifying settings.json.

.PARAMETER Uninstall
    Remove hook entries that match those in configs\claude-hooks.json.
#>
[CmdletBinding()]
param(
    [string]$HooksConfigPath = "",
    [string]$SettingsPath = "",
    [switch]$DryRun,
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $HooksConfigPath) {
    $HooksConfigPath = Join-Path $RepoRoot "configs\claude-hooks.json"
}
if (-not $SettingsPath) {
    $SettingsPath = Join-Path $env:USERPROFILE ".claude\settings.json"
}

if (-not (Test-Path $HooksConfigPath)) {
    Write-Warning "Hooks config not found: $HooksConfigPath"
    Write-Host "Nothing to install. Create configs\claude-hooks.json and re-run." -ForegroundColor Yellow
    exit 0
}

$sourceRaw = Get-Content -Path $HooksConfigPath -Raw -Encoding UTF8
$sourceObj = $sourceRaw | ConvertFrom-Json
if (-not $sourceObj.hooks) {
    Write-Warning "No 'hooks' object found in $HooksConfigPath"
    exit 0
}

# Ensure target directory exists
$settingsDir = Split-Path -Parent $SettingsPath
if (-not (Test-Path $settingsDir)) {
    if (-not $DryRun) {
        New-Item -ItemType Directory -Force -Path $settingsDir | Out-Null
    }
}

# Load existing settings or initialize empty object
if (Test-Path $SettingsPath) {
    $existingRaw = Get-Content -Path $SettingsPath -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($existingRaw)) {
        $settings = [ordered]@{}
    } else {
        $parsed = $existingRaw | ConvertFrom-Json
        $settings = [ordered]@{}
        foreach ($prop in $parsed.PSObject.Properties) {
            $settings[$prop.Name] = $prop.Value
        }
    }
} else {
    $settings = [ordered]@{}
}

# Normalize hooks hashtable
$targetHooks = [ordered]@{}
if ($settings.Contains("hooks") -and $null -ne $settings["hooks"]) {
    foreach ($prop in $settings["hooks"].PSObject.Properties) {
        $arr = @()
        if ($prop.Value -is [System.Collections.IEnumerable] -and -not ($prop.Value -is [string])) {
            foreach ($item in $prop.Value) { $arr += $item }
        } elseif ($null -ne $prop.Value) {
            $arr += $prop.Value
        }
        $targetHooks[$prop.Name] = $arr
    }
}

function Get-EntryKey($entry) {
    return ($entry | ConvertTo-Json -Depth 20 -Compress)
}

$changed = $false
$summary = @()

foreach ($hookProp in $sourceObj.hooks.PSObject.Properties) {
    $eventName = $hookProp.Name
    $sourceEntries = @()
    if ($hookProp.Value -is [System.Collections.IEnumerable] -and -not ($hookProp.Value -is [string])) {
        foreach ($item in $hookProp.Value) { $sourceEntries += $item }
    } elseif ($null -ne $hookProp.Value) {
        $sourceEntries += $hookProp.Value
    }

    if (-not $targetHooks.Contains($eventName)) {
        $targetHooks[$eventName] = @()
    }

    if ($Uninstall) {
        $sourceKeys = @($sourceEntries | ForEach-Object { Get-EntryKey $_ })
        $before = $targetHooks[$eventName].Count
        $filtered = @($targetHooks[$eventName] | Where-Object { $sourceKeys -notcontains (Get-EntryKey $_) })
        $removed = $before - $filtered.Count
        if ($removed -gt 0) {
            $changed = $true
            $summary += "REMOVE $eventName ($removed entry/entries)"
            if ($filtered.Count -eq 0) {
                $targetHooks.Remove($eventName)
            } else {
                $targetHooks[$eventName] = $filtered
            }
        }
    } else {
        $existingKeys = @($targetHooks[$eventName] | ForEach-Object { Get-EntryKey $_ })
        $added = 0
        foreach ($entry in $sourceEntries) {
            $key = Get-EntryKey $entry
            if ($existingKeys -notcontains $key) {
                $targetHooks[$eventName] += $entry
                $existingKeys += $key
                $added++
            }
        }
        if ($added -gt 0) {
            $changed = $true
            $summary += "ADD    $eventName ($added entry/entries)"
        }
    }
}

if (-not $changed) {
    Write-Host "No changes needed in $SettingsPath." -ForegroundColor Green
    exit 0
}

Write-Host "Planned changes to ${SettingsPath}:" -ForegroundColor Cyan
foreach ($line in $summary) {
    Write-Host "  - $line"
}

if ($DryRun) {
    Write-Host "[DryRun] No files were modified." -ForegroundColor Yellow
    exit 0
}

# Backup existing settings.json with timestamp
if (Test-Path $SettingsPath) {
    $ts = Get-Date -Format "yyyyMMdd_HHmmss"
    $backupPath = "$SettingsPath.bak.$ts"
    Copy-Item -Path $SettingsPath -Destination $backupPath -Force
    Write-Host "Backup created: $backupPath" -ForegroundColor DarkGray
}

if ($targetHooks.Count -gt 0) {
    $settings["hooks"] = $targetHooks
} elseif ($settings.Contains("hooks")) {
    $settings.Remove("hooks")
}

$jsonOut = $settings | ConvertTo-Json -Depth 20
[System.IO.File]::WriteAllText($SettingsPath, $jsonOut + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Updated $SettingsPath successfully." -ForegroundColor Green
