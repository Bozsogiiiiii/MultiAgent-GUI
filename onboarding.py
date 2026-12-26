#!/usr/bin/env python3

from __future__ import annotations

import functools
import hashlib
import io
import json
import os
import shutil
import subprocess
import threading
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Callable

import applog

BASE_DIR = Path(__file__).resolve().parent
STATE_FILE = BASE_DIR / "data" / "onboarding.json"
PROXY_EXE = BASE_DIR / "bin" / "cliproxyapi.exe"
PROXY_VERSION = "8.1.38"
PROXY_RELEASE_BASE = f"https://github.com/router-for-me/CLIProxyAPI/releases/download/v{PROXY_VERSION}"
PROXY_SHA256 = {
    "amd64": "0567b44f3f78d4b64ffbe5cd764a1a4af10e99065fedbb9f1ac5c29a3bc312a3",
    "aarch64": "83e52c5847803cfd06a87b484daff85c9d8b72c72854649e079101b75bdb2a4c",
}
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
_WINGET = ("winget", "install", "-e", "--accept-source-agreements", "--accept-package-agreements", "--id")

COMPONENTS: tuple[dict[str, Any], ...] = (
    {"id": "python", "name": "Python 3.12", "why": "Needed to configure the router and let agents work together.",
     "command": (*_WINGET, "Python.Python.3.12")},
    {"id": "git", "name": "Git", "why": "Gives agents separate working folders (worktrees).",
     "command": (*_WINGET, "Git.Git")},
    {"id": "node", "name": "Node.js", "why": "Claude Code and the router run on it.",
     "command": (*_WINGET, "OpenJS.NodeJS.LTS")},
    {"id": "claude", "name": "Claude Code", "why": "Runs the agents.",
     "command": ("npm", "install", "-g", "@anthropic-ai/claude-code")},
    {"id": "ccr", "name": "Claude Code Router", "why": "Routes requests to the selected model.",
     "command": ("npm", "install", "-g", "@musistudio/claude-code-router@3.1.6")},
    {"id": "cliproxy", "name": "CLIProxyAPI", "why": "Needed to sign in with subscription accounts (Claude, ChatGPT, Google).",
     "command": None},
)

_lock = threading.Lock()
_job: dict[str, Any] = {"running": "", "error": "", "done": ""}


def refresh_path() -> None:
    if os.name != "nt":
        return
    import winreg

    parts = os.environ.get("PATH", "").split(os.pathsep)
    for hive, key in (
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        (winreg.HKEY_CURRENT_USER, "Environment"),
    ):
        try:
            with winreg.OpenKey(hive, key) as handle:
                value = os.path.expandvars(str(winreg.QueryValueEx(handle, "Path")[0]))
        except OSError:
            continue
        parts += [p for p in value.split(os.pathsep) if p and p not in parts]
    npm_dir = str(Path(os.environ.get("APPDATA", "")) / "npm")
    if npm_dir not in parts:
        parts.append(npm_dir)
    os.environ["PATH"] = os.pathsep.join(parts)


def python_exe() -> str | None:
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        for name in ("python", "python3"):
            found = shutil.which(name, path=folder) if folder else None
            if found and _runs(found):
                return found
    return None


@functools.lru_cache(maxsize=32)
def _runs(exe: str) -> bool:
    if "windowsapps" not in exe.lower():
        return True
    try:
        return subprocess.run([exe, "-c", ""], capture_output=True, timeout=10, creationflags=NO_WINDOW).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def _installed(component: str) -> bool:
    if component == "python":
        return python_exe() is not None
    if component == "cliproxy":
        return PROXY_EXE.is_file()
    return shutil.which(component) is not None


def is_completed() -> bool:
    try:
        return bool(json.loads(STATE_FILE.read_text(encoding="utf-8")).get("completed"))
    except (OSError, ValueError, AttributeError):
        return False


def set_completed(completed: bool) -> None:
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps({"completed": completed}), encoding="utf-8")


def status() -> dict[str, Any]:
    refresh_path()
    with _lock:
        job = dict(_job)
    return {
        "ok": True,
        "completed": is_completed(),
        "components": [
            {"id": c["id"], "name": c["name"], "why": c["why"], "installed": _installed(c["id"])}
            for c in COMPONENTS
        ],
        "job": job,
    }


def _download(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Agentorium-Setup"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read(200 * 1024 * 1024)


def _install_cliproxy() -> None:
    arch = "aarch64" if os.environ.get("PROCESSOR_ARCHITECTURE", "").upper() == "ARM64" else "amd64"
    data = _download(f"{PROXY_RELEASE_BASE}/CLIProxyAPI_{PROXY_VERSION}_windows_{arch}.zip")
    if hashlib.sha256(data).hexdigest() != PROXY_SHA256[arch]:
        raise RuntimeError("The checksum of the downloaded CLIProxyAPI does not match.")
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        name = next((n for n in archive.namelist() if n.lower().endswith(".exe")), None)
        if name is None:
            raise RuntimeError("The CLIProxyAPI package contains no executable.")
        PROXY_EXE.parent.mkdir(parents=True, exist_ok=True)
        partial = PROXY_EXE.with_suffix(".part")
        partial.write_bytes(archive.read(name))
        os.replace(partial, PROXY_EXE)


def _run_install(component: dict[str, Any]) -> None:
    refresh_path()
    if component["command"] is None:
        _install_cliproxy()
        return
    program, *args = component["command"]
    exe = shutil.which(program)
    if not exe:
        hint = "Install Node.js first." if program == "npm" else "winget is missing: update \"App Installer\" in the Microsoft Store."
        raise RuntimeError(hint)
    proc = subprocess.run(
        [exe, *args],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=900,
        creationflags=NO_WINDOW,
    )
    applog.info("setup", f"{component['id']} exit={proc.returncode}\n{(proc.stdout + proc.stderr)[-3000:]}")
    refresh_path()
    if not _installed(component["id"]):
        raise RuntimeError(f"The installer exited with code {proc.returncode}. See the log for details.")


def _worker(component: dict[str, Any], after: Callable[[], None] | None) -> None:
    error = f"{component['name']}: the installation was interrupted."
    try:
        _run_install(component)
        error = ""
    except Exception as exc:
        applog.exception("setup", exc)
        error = f"{component['name']}: {exc}"
    finally:
        with _lock:
            _job.update(running="", error=error, done="" if error else component["id"])
    if not error and after:
        after()


def install(component_id: str, after: Callable[[], None] | None = None) -> dict[str, Any]:
    component = next((c for c in COMPONENTS if c["id"] == component_id), None)
    if component is None:
        return {"ok": False, "error": "Unknown component."}
    with _lock:
        if _job["running"]:
            return {"ok": False, "error": "An installation is already running."}
        _job.update(running=component_id, error="", done="")
    applog.info("setup", f"Installing {component_id}")
    threading.Thread(target=_worker, args=(component, after), name="setup-install", daemon=True).start()
    return {"ok": True}
