<#
.SYNOPSIS
    Safely merges Claude Mission Control hooks from configs\claude-hooks.json
    into $env:USERPROFILE\.claude\settings.json using Python stdlib json
    (case-sensitive, so duplicate-case env keys like NO_PROXY / no_proxy are preserved).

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

$pyExe = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $pyExe) {
    $pyExe = (Get-Command python3 -ErrorAction SilentlyContinue).Source
}
if (-not $pyExe) {
    throw "Python 3 is required by install-hooks.ps1 (case-sensitive JSON merge)."
}

$pyScript = @'
import datetime
import json
import os
import shutil
import sys
from pathlib import Path

def entry_key(entry) -> str:
    return json.dumps(entry, sort_keys=True, separators=(",", ":"), ensure_ascii=False)

def as_list(value) -> list:
    if isinstance(value, list):
        return list(value)
    if value is None:
        return []
    return [value]

def main() -> int:
    hooks_cfg_path = Path(sys.argv[1])
    settings_path = Path(sys.argv[2])
    dry_run = sys.argv[3] == "1"
    uninstall = sys.argv[4] == "1"

    if not hooks_cfg_path.is_file():
        print(f"WARNING: Hooks config not found: {hooks_cfg_path}")
        print("Nothing to install. Create configs\\claude-hooks.json and re-run.")
        return 0

    source_raw = hooks_cfg_path.read_text(encoding="utf-8-sig")
    source_obj = json.loads(source_raw)
    source_hooks = source_obj.get("hooks") if isinstance(source_obj, dict) else None
    if not isinstance(source_hooks, dict) or not source_hooks:
        print(f"WARNING: No 'hooks' object found in {hooks_cfg_path}")
        return 0

    if not dry_run:
        settings_path.parent.mkdir(parents=True, exist_ok=True)

    if settings_path.is_file():
        existing_raw = settings_path.read_text(encoding="utf-8-sig")
        if existing_raw.strip():
            settings = json.loads(existing_raw)
            if not isinstance(settings, dict):
                raise ValueError(f"Expected JSON object in {settings_path}")
        else:
            settings = {}
    else:
        settings = {}

    raw_target_hooks = settings.get("hooks")
    target_hooks: dict[str, list] = {}
    if isinstance(raw_target_hooks, dict):
        for k, v in raw_target_hooks.items():
            target_hooks[k] = as_list(v)

    changed = False
    summary: list[str] = []

    for event_name, raw_entries in source_hooks.items():
        source_entries = as_list(raw_entries)
        existing_entries = target_hooks.setdefault(event_name, [])

        if uninstall:
            source_keys = {entry_key(e) for e in source_entries}
            before = len(existing_entries)
            filtered = [e for e in existing_entries if entry_key(e) not in source_keys]
            removed = before - len(filtered)
            if removed > 0:
                changed = True
                summary.append(f"REMOVE {event_name} ({removed} entry/entries)")
                if not filtered:
                    target_hooks.pop(event_name, None)
                else:
                    target_hooks[event_name] = filtered
        else:
            existing_keys = {entry_key(e) for e in existing_entries}
            added = 0
            for entry in source_entries:
                key = entry_key(entry)
                if key not in existing_keys:
                    existing_entries.append(entry)
                    existing_keys.add(key)
                    added += 1
            if added > 0:
                changed = True
                summary.append(f"ADD    {event_name} ({added} entry/entries)")

    if not changed:
        print(f"No changes needed in {settings_path}.")
        return 0

    print(f"Planned changes to {settings_path}:")
    for line in summary:
        print(f"  - {line}")

    if dry_run:
        print("[DryRun] No files were modified.")
        return 0

    if settings_path.is_file():
        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_path = Path(f"{settings_path}.bak.{ts}")
        shutil.copy2(settings_path, backup_path)
        print(f"Backup created: {backup_path}")

    if target_hooks:
        settings["hooks"] = target_hooks
    elif "hooks" in settings:
        settings.pop("hooks", None)

    json_out = json.dumps(settings, indent=2, ensure_ascii=False) + "\n"
    settings_path.write_text(json_out, encoding="utf-8", newline="\n")
    print(f"Updated {settings_path} successfully.")
    return 0

if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
'@

$dryFlag = if ($DryRun) { "1" } else { "0" }
$uninstallFlag = if ($Uninstall) { "1" } else { "0" }

$pyScript | & $pyExe - $HooksConfigPath $SettingsPath $dryFlag $uninstallFlag
$exitCode = $LASTEXITCODE
if ($exitCode -ne 0) {
    exit $exitCode
}
