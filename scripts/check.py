#!/usr/bin/env python3
"""Static checks that run locally and in CI. Uses only the standard library.

python scripts/check.py                       syntax, configs, version and translations
python scripts/check.py --newer-than REF      VERSION must be higher than in the git ref
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION_RE = re.compile(r"\d+(\.\d+){0,3}")

# Prints {"en": {"key": ["placeholder", ...]}, ...} for the given locale files.
LOCALE_READER = """
const fs = require("fs"), vm = require("vm");
const window = {};
for (const file of process.argv.slice(1)) vm.runInNewContext(fs.readFileSync(file, "utf8"), { window });
const out = {};
for (const [lang, table] of Object.entries(window.I18N_MESSAGES)) {
  out[lang] = {};
  for (const [key, text] of Object.entries(table)) {
    out[lang][key] = [...new Set(text.match(/\\{\\w+\\}/g) || [])].sort();
  }
}
process.stdout.write(JSON.stringify(out));
"""

POWERSHELL_PARSER = """
$failed = $false
foreach ($file in $env:CHECK_FILES -split '\\|') {
    $tokens = $null; $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$tokens, [ref]$errors)
    foreach ($item in $errors) {
        "$($file):$($item.Extent.StartLineNumber): $($item.Message)"
        $failed = $true
    }
}
if ($failed) { exit 1 }
"""


def run(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        args, cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60
    )


def tracked(*patterns: str) -> list[str]:
    result = run("git", "ls-files", "--cached", "--others", "--exclude-standard", "--", *patterns)
    if result.returncode != 0:
        raise SystemExit(f"git ls-files failed: {result.stderr.strip()}")
    return sorted(name for name in set(result.stdout.splitlines()) if (ROOT / name).is_file())


def parse_version(text: str) -> tuple[int, ...] | None:
    text = text.strip()
    if not VERSION_RE.fullmatch(text):
        return None
    parts = [int(part) for part in text.split(".")]
    return tuple(parts + [0] * (4 - len(parts)))


def check_python() -> list[str]:
    errors = []
    for name in tracked("*.py"):
        try:
            compile((ROOT / name).read_bytes(), name, "exec")
        except (SyntaxError, ValueError) as exc:
            errors.append(f"{name}: {exc}")
    return errors


def check_json() -> list[str]:
    errors = []
    for name in tracked("*.json"):
        try:
            json.loads((ROOT / name).read_text(encoding="utf-8"))
        except ValueError as exc:
            errors.append(f"{name}: {exc}")
    return errors


def check_javascript() -> list[str]:
    if not shutil.which("node"):
        return ["Node.js is required for this check."]
    errors = []
    for name in tracked("*.js"):
        if name.startswith("static/vendor/"):
            continue
        result = run("node", "--check", name)
        if result.returncode != 0:
            errors.append(f"{name}: {result.stderr.strip()}")
    return errors


def check_powershell() -> list[str]:
    if os.name != "nt":
        return []
    # Windows PowerShell 5.1 is the version that runs these scripts for users.
    files = "|".join(str(ROOT / name) for name in tracked("*.ps1"))
    result = run(
        "powershell", "-NoProfile", "-NonInteractive", "-Command", POWERSHELL_PARSER,
        env={**os.environ, "CHECK_FILES": files},
    )
    return [] if result.returncode == 0 else [(result.stdout + result.stderr).strip()]


def check_version() -> list[str]:
    text = (ROOT / "VERSION").read_text(encoding="utf-8")
    return [] if parse_version(text) else [f"VERSION is not a valid version number: {text.strip()!r}"]


def check_locales() -> list[str]:
    files = tracked("static/locales/*.js")
    if not files:
        return []
    if not shutil.which("node"):
        return ["Node.js is required for this check."]
    result = run("node", "-e", LOCALE_READER, *files)
    if result.returncode != 0:
        return [result.stderr.strip()]
    tables = json.loads(result.stdout)
    english = tables.pop("en", None)
    if english is None:
        return ["static/locales/en.js is missing."]
    errors = []
    for lang, table in tables.items():
        for key in sorted(english.keys() - table.keys()):
            errors.append(f"{lang}: missing key {key}")
        for key in sorted(table.keys() - english.keys()):
            errors.append(f"{lang}: key {key} does not exist in English")
        for key in sorted(english.keys() & table.keys()):
            if english[key] != table[key]:
                errors.append(f"{lang}: {key} uses {table[key]}, English uses {english[key]}")
    return errors


def check_newer_than(ref: str) -> list[str]:
    result = run("git", "show", f"{ref}:VERSION")
    if result.returncode != 0:
        return [result.stderr.strip()]
    current = (ROOT / "VERSION").read_text(encoding="utf-8").strip()
    new, old = parse_version(current), parse_version(result.stdout)
    if new is None or old is None:
        return ["VERSION is not a valid version number."]
    if new <= old:
        return [f"VERSION is {current}, but it must be higher than {result.stdout.strip()}."]
    return []


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the static checks.")
    parser.add_argument("--newer-than", metavar="REF", help="only check that VERSION is higher than in this git ref")
    args = parser.parse_args()

    if args.newer_than:
        results = {"version bump": check_newer_than(args.newer_than)}
    else:
        results = {
            "python": check_python(),
            "json": check_json(),
            "javascript": check_javascript(),
            "powershell": check_powershell(),
            "version": check_version(),
            "translations": check_locales(),
        }
    for name, errors in results.items():
        print(f"{'FAIL' if errors else 'ok':<5} {name}")
        for error in errors:
            print(f"      {error}")
    return 1 if any(results.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
