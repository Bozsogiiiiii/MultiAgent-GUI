#!/usr/bin/env python3

from __future__ import annotations

import argparse
import atexit
import ctypes
import datetime
import http.server
import importlib.util
import io
import json
import mimetypes
import os
import queue
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

if os.name == "nt":
    import winreg
else:
    winreg = None

APP_USER_MODEL_ID = "Agentorium.Desktop.1"
WINDOW_TITLE = "Agentorium"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
DEFAULT_PORT = 8787
DEFAULT_CLIPROXY_PORT = 8317
DEFAULT_CCR_PORT = 3456
DEFAULT_CLAW3D_PORT = 3000
DEFAULT_CLAW3D_BRIDGE_PORT = 18789
DEFAULT_CLAW3D_GATEWAY_TOKEN = "mission-control-local"

if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

_BUNDLED_STDLIB = (
    datetime,
    http.server,
    io,
    mimetypes,
    queue,
    sqlite3,
    urllib.error,
    urllib.parse,
    urllib.request,
    uuid,
)

SPLASH_HTML = r"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Agentorium</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b1120;
      --surface: #0f172a;
      --cyan: #22d3ee;
      --cyan-soft: rgba(34, 211, 238, 0.16);
      --emerald: #10b981;
      --amber: #f59e0b;
      --rose: #f43f5e;
      --text: #f1f5f9;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background:
        radial-gradient(circle at 50% 42%, rgba(34, 211, 238, 0.12), transparent 46%),
        radial-gradient(circle at 80% 15%, rgba(56, 189, 248, 0.06), transparent 36%),
        var(--bg);
      color: var(--text);
      font-family: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      user-select: none;
    }
    .card {
      text-align: center;
      padding: 44px 52px;
      border-radius: 20px;
      background: rgba(15, 23, 42, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.16);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(34, 211, 238, 0.08) inset;
      backdrop-filter: blur(14px);
      max-width: 560px;
      width: 90%;
    }
    .radar {
      width: 84px;
      height: 84px;
      margin: 0 auto 22px;
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .radar svg {
      width: 84px;
      height: 84px;
      filter: drop-shadow(0 0 18px rgba(34, 211, 238, 0.35));
    }
    .sweep {
      transform-origin: 42px 42px;
      animation: spin 2.4s linear infinite;
    }
    .pulse {
      transform-origin: 42px 42px;
      animation: pulse 2s ease-in-out infinite;
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    @keyframes pulse {
      0%, 100% { transform: scale(1); opacity: 0.9; }
      50% { transform: scale(1.22); opacity: 1; }
    }
    h1 {
      margin: 0 0 8px;
      font-size: 24px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    .subtitle {
      margin: 0 0 24px;
      font-size: 13.5px;
      color: var(--muted);
      min-height: 20px;
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 8px;
      margin-bottom: 22px;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 500;
      background: rgba(15, 23, 42, 0.9);
      border: 1px solid rgba(148, 163, 184, 0.2);
      color: var(--muted);
      transition: all 0.2s ease;
    }
    .pill .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--cyan);
      box-shadow: 0 0 8px rgba(34, 211, 238, 0.65);
    }
    .pill.ready {
      color: #d1fae5;
      border-color: rgba(16, 185, 129, 0.45);
      background: rgba(16, 185, 129, 0.12);
    }
    .pill.ready .dot {
      background: var(--emerald);
      box-shadow: 0 0 8px rgba(16, 185, 129, 0.75);
    }
    .pill.skipped {
      opacity: 0.6;
    }
    .pill.skipped .dot {
      background: #64748b;
      box-shadow: none;
    }
    .bar {
      height: 3px;
      border-radius: 999px;
      background: rgba(148, 163, 184, 0.15);
      overflow: hidden;
    }
    .bar-inner {
      height: 100%;
      width: 40%;
      border-radius: 999px;
      background: linear-gradient(90deg, transparent, var(--cyan), #67e8f9, transparent);
      animation: slide 1.5s ease-in-out infinite;
    }
    @keyframes slide {
      0% { transform: translateX(-110%); }
      100% { transform: translateX(300%); }
    }
    .error {
      margin-top: 16px;
      font-size: 12.5px;
      color: #fda4af;
      display: none;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="radar" aria-hidden="true">
      <svg viewBox="0 0 84 84" fill="none">
        <circle cx="42" cy="42" r="34" stroke="rgba(34,211,238,0.28)" stroke-width="2" />
        <circle cx="42" cy="42" r="19" stroke="rgba(34,211,238,0.58)" stroke-width="2" />
        <g class="sweep">
          <path d="M42 8 A34 34 0 0 1 68 20" stroke="#67e8f9" stroke-width="3.2" stroke-linecap="round" />
        </g>
        <path d="M42 4v8M42 72v8M4 42h8M72 42h8" stroke="rgba(125,211,252,0.75)" stroke-width="2.2" stroke-linecap="round" />
        <circle class="pulse" cx="42" cy="42" r="6" fill="#22d3ee" />
        <circle cx="42" cy="42" r="2.5" fill="#ecfeff" />
      </svg>
    </div>
    <h1>Agentorium</h1>
    <p class="subtitle" id="status-text">Starting Agentorium, Claw3D 3D, CLIProxyAPI &amp; CCR Router...</p>
    <div class="pills">
      <span class="pill" id="pill-mc"><span class="dot"></span>Agentorium</span>
      <span class="pill" id="pill-claw3d"><span class="dot"></span>Claw3D 3D</span>
      <span class="pill" id="pill-cliproxy"><span class="dot"></span>CLIProxyAPI</span>
      <span class="pill" id="pill-ccr"><span class="dot"></span>CCR Router</span>
    </div>
    <div class="bar"><div class="bar-inner"></div></div>
    <div class="error" id="error-text"></div>
  </div>
  <script>
    window.__setStatus = function(msg, states) {
      var el = document.getElementById('status-text');
      if (el && msg) el.textContent = msg;
      if (states) {
        Object.keys(states).forEach(function(k) {
          var p = document.getElementById('pill-' + k);
          if (!p) return;
          p.className = 'pill ' + states[k];
        });
      }
    };
    window.__setError = function(msg) {
      var err = document.getElementById('error-text');
      if (err) {
        err.textContent = msg;
        err.style.display = 'block';
      }
    };
  </script>
</body>
</html>
"""


def set_windows_app_id() -> None:
    if os.name != "nt":
        return
    try:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_USER_MODEL_ID)
    except Exception:
        pass


def resolve_repo_root() -> Path:
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        if (exe_dir / "server.py").is_file():
            return exe_dir
        if (exe_dir.parent / "server.py").is_file():
            return exe_dir.parent
        return exe_dir
    return Path(__file__).resolve().parent


def refresh_windows_path() -> None:
    if os.name != "nt" or winreg is None:
        return
    parts: list[str] = []
    reg_locations = [
        (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
        (winreg.HKEY_CURRENT_USER, r"Environment"),
    ]
    for hive, subkey in reg_locations:
        try:
            with winreg.OpenKey(hive, subkey) as key:
                val, _ = winreg.QueryValueEx(key, "Path")
                if isinstance(val, str) and val.strip():
                    expanded = os.path.expandvars(val)
                    parts.extend(p.strip() for p in expanded.split(";") if p.strip())
        except OSError:
            continue

    existing = os.environ.get("PATH", "")
    parts.extend(p.strip() for p in existing.split(";") if p.strip())

    appdata = os.environ.get("APPDATA", "")
    if appdata:
        parts.append(os.path.join(appdata, "npm"))
    program_files = os.environ.get("ProgramFiles", r"C:\Program Files")
    parts.append(os.path.join(program_files, "nodejs"))

    seen: set[str] = set()
    merged: list[str] = []
    for p in parts:
        norm = os.path.normcase(os.path.normpath(p))
        if norm not in seen:
            seen.add(norm)
            merged.append(p)
    if merged:
        os.environ["PATH"] = ";".join(merged)


def load_dotenv(env_path: Path) -> None:
    if not env_path.is_file():
        return
    try:
        content = env_path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        if not key or not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
            continue
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
            val = val[1:-1]
        if "\0" not in val and key not in os.environ:
            os.environ[key] = val


def env_port(name: str, default: int) -> int:
    try:
        port = int(os.environ.get(name, "").strip() or default)
    except ValueError:
        return default
    return port if 0 < port < 65536 else default


def is_port_open(port: int, host: str = "127.0.0.1", timeout: float = 0.35) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def find_ccr_cmd() -> str | None:
    found = shutil.which("ccr.cmd")
    if found:
        return found
    appdata = os.environ.get("APPDATA", "")
    if appdata:
        candidate = Path(appdata) / "npm" / "ccr.cmd"
        if candidate.is_file():
            return str(candidate)
    alt = shutil.which("ccr")
    if alt and alt.lower().endswith((".cmd", ".bat", ".exe")):
        return alt
    return None


def find_node_exe() -> str | None:
    found = shutil.which("node.exe") or shutil.which("node")
    if found:
        return found
    for env_key in ("ProgramFiles", "ProgramFiles(x86)"):
        base = os.environ.get(env_key, "")
        if base:
            candidate = Path(base) / "nodejs" / "node.exe"
            if candidate.is_file():
                return str(candidate)
    return None


def http_get_json(url: str, timeout: float = 1.5) -> tuple[int, Any]:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with opener.open(req, timeout=timeout) as resp:
        data = resp.read().decode("utf-8", errors="replace")
        return resp.status, json.loads(data)


def is_agentorium(port: int, attempts: int = 3) -> bool:
    for attempt in range(attempts):
        try:
            status, data = http_get_json(f"http://127.0.0.1:{port}/api/update/status", timeout=3.0)
            return (
                status == 200
                and isinstance(data, dict)
                and "current_version" in data
                and str(data.get("repo", "")).endswith("/MultiAgent-GUI")
            )
        except (urllib.error.HTTPError, ValueError):
            return False
        except Exception:
            if attempt + 1 < attempts:
                time.sleep(0.5)
    return False


def kill_spawned_processes(names: tuple[str, ...] = ("claude.exe", "node.exe", "cmd.exe", "cliproxyapi.exe")) -> None:
    if os.name != "nt":
        return
    from ctypes import wintypes

    class Entry(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", ctypes.c_wchar * 260),
        ]

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(Entry)]
    kernel.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(Entry)]
    kernel.GetProcessTimes.argtypes = [wintypes.HANDLE, *([ctypes.POINTER(wintypes.FILETIME)] * 4)]

    def created(pid: int) -> int:
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return 0
        try:
            times = [wintypes.FILETIME() for _ in range(4)]
            if not kernel.GetProcessTimes(handle, *(ctypes.byref(t) for t in times)):
                return 0
            return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
        finally:
            kernel.CloseHandle(handle)

    snapshot = kernel.CreateToolhelp32Snapshot(0x2, 0)
    if snapshot == wintypes.HANDLE(-1).value:
        return
    found: list[int] = []
    try:
        entry = Entry()
        entry.dwSize = ctypes.sizeof(Entry)
        more = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
        while more:
            if entry.th32ParentProcessID == os.getpid() and entry.szExeFile.lower() in names:
                found.append(entry.th32ProcessID)
            more = kernel.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        kernel.CloseHandle(snapshot)

    own = created(os.getpid())
    for pid in found:
        if own and created(pid) >= own:
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=NO_WINDOW,
                    timeout=5,
                    check=False,
                )
            except (OSError, subprocess.SubprocessError):
                pass


class DesktopServiceManager:
    def __init__(
        self,
        repo_root: Path,
        port: int = DEFAULT_PORT,
        no_router: bool = False,
        no_claw3d: bool = False,
    ) -> None:
        self.repo_root = repo_root
        self.port = port
        self.no_router = no_router
        self.no_claw3d = no_claw3d

        self.cliproxy_port = env_port("CLIPROXY_PORT", DEFAULT_CLIPROXY_PORT)
        self.ccr_port = env_port("CCR_PORT", DEFAULT_CCR_PORT)
        self.claw3d_port = env_port("CLAW3D_PORT", DEFAULT_CLAW3D_PORT)
        self.claw3d_bridge_port = env_port("CLAW3D_BRIDGE_PORT", DEFAULT_CLAW3D_BRIDGE_PORT)
        self.claw3d_gateway_token = (
            os.environ.get("CLAW3D_GATEWAY_TOKEN", DEFAULT_CLAW3D_GATEWAY_TOKEN) or DEFAULT_CLAW3D_GATEWAY_TOKEN
        )

        self.children: list[tuple[str, subprocess.Popen[Any]]] = []
        self.ccr_started_by_us = False
        self.ccr_cmd: str | None = None
        self.server_module: Any = None
        self.http_server: Any = None
        self.server_thread: threading.Thread | None = None

        self._lock = threading.Lock()
        self._shutdown_done = False
        self.statuses: dict[str, str] = {
            "mc": "",
            "claw3d": "skipped" if no_claw3d else "",
            "cliproxy": "skipped" if no_router else "",
            "ccr": "skipped" if no_router else "",
        }
        self._log_lines: list[str] = []

    def _log_stream(self, name: str) -> Any:
        try:
            log_dir = self.repo_root / "logs"
            log_dir.mkdir(parents=True, exist_ok=True)
            target = log_dir / f"{name}.log"
            if target.is_file():
                os.replace(target, log_dir / f"{name}.previous.log")
            return target.open("ab")
        except OSError:
            return subprocess.DEVNULL

    def _log(self, msg: str) -> None:
        try:
            import applog

            applog.info("desktop", msg)
        except Exception:
            pass
        line = f"[desktop] {msg}"
        self._log_lines.append(line)
        try:
            if not getattr(sys, "frozen", False):
                print(line, flush=True)
        except Exception:
            pass

    def run_ccr_sync(self) -> None:
        sync_script = self.repo_root / "scripts" / "sync-ccr-config.py"
        if not sync_script.is_file():
            return
        try:
            spec = importlib.util.spec_from_file_location("sync_ccr_config", str(sync_script))
            if spec and spec.loader:
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                if hasattr(mod, "main"):
                    mod.main()
                self._log("CCR SQLite config synced in-process.")
                return
        except Exception as exc:
            self._log(f"In-process CCR sync failed ({exc}); falling back to python.")

        if not getattr(sys, "frozen", False):
            py_exe = shutil.which("python") or sys.executable
            try:
                subprocess.run(
                    [py_exe, str(sync_script)],
                    cwd=str(self.repo_root),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=NO_WINDOW,
                    timeout=10,
                    check=False,
                )
            except Exception as exc:
                self._log(f"Subprocess CCR sync failed: {exc}")

    def start_cliproxy(self) -> None:
        if self.no_router:
            self.statuses["cliproxy"] = "skipped"
            return
        if is_port_open(self.cliproxy_port):
            self.statuses["cliproxy"] = "ready"
            self._log(f"CLIProxyAPI already running on port {self.cliproxy_port}.")
            return
        proxy_exe = self.repo_root / "bin" / "cliproxyapi.exe"
        proxy_cfg = self.repo_root / "configs" / "cliproxy-config.yaml"
        if not proxy_exe.is_file() or not proxy_cfg.is_file():
            self.statuses["cliproxy"] = "skipped"
            self._log("CLIProxyAPI binary or config missing; skipped.")
            return
        auth_dir = self.repo_root / ".auth" / "cliproxy"
        auth_dir.mkdir(parents=True, exist_ok=True)
        try:
            proc = subprocess.Popen(
                [str(proxy_exe), "-config", str(proxy_cfg)],
                cwd=str(self.repo_root),
                stdin=subprocess.DEVNULL,
                stdout=self._log_stream("cliproxy"),
                stderr=subprocess.STDOUT,
                creationflags=NO_WINDOW,
            )
            with self._lock:
                self.children.append(("cliproxyapi", proc))
            for _ in range(10):
                if is_port_open(self.cliproxy_port, timeout=0.2):
                    break
                time.sleep(0.15)
            self.statuses["cliproxy"] = "ready"
            self._log(f"CLIProxyAPI started (PID {proc.pid}, port {self.cliproxy_port}).")
        except Exception as exc:
            self.statuses["cliproxy"] = "skipped"
            self._log(f"Failed to start CLIProxyAPI: {exc}")

    def start_ccr(self) -> None:
        if self.no_router:
            self.statuses["ccr"] = "skipped"
            return
        if is_port_open(self.ccr_port):
            self.statuses["ccr"] = "ready"
            self._log(f"CCR already running on port {self.ccr_port}.")
            return
        ccr_cmd = find_ccr_cmd()
        ccr_cfg = self.repo_root / "configs" / "ccr-config.json"
        if not ccr_cmd or not ccr_cfg.is_file():
            self.statuses["ccr"] = "skipped"
            self._log("CCR command or config missing; skipped.")
            return
        self.ccr_cmd = ccr_cmd

        user_profile = os.environ.get("USERPROFILE", "")
        if user_profile:
            ccr_dir = Path(user_profile) / ".claude-code-router"
            ccr_dir.mkdir(parents=True, exist_ok=True)
            target_cfg = ccr_dir / "config.json"
            if not target_cfg.exists():
                try:
                    shutil.copy2(ccr_cfg, target_cfg)
                except OSError:
                    pass

        self.run_ccr_sync()

        try:
            cmd_line = f'cmd.exe /c ""{ccr_cmd}" start"'
            subprocess.Popen(
                cmd_line,
                cwd=str(self.repo_root),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=NO_WINDOW,
            )
            self.ccr_started_by_us = True
            for _ in range(16):
                if is_port_open(self.ccr_port, timeout=0.25):
                    break
                time.sleep(0.2)
            self.statuses["ccr"] = "ready" if is_port_open(self.ccr_port, timeout=0.2) else ""
            self._log(f"CCR start invoked (port {self.ccr_port}, status={self.statuses['ccr'] or 'starting'}).")
        except Exception as exc:
            self.statuses["ccr"] = "skipped"
            self._log(f"Failed to start CCR: {exc}")

    def start_claw3d_bridge(self) -> bool:
        if self.no_claw3d:
            return False
        if is_port_open(self.claw3d_bridge_port):
            self._log(f"Claw3D WS bridge already running on port {self.claw3d_bridge_port}.")
            return True
        node_exe = find_node_exe()
        bridge_script = self.repo_root / "scripts" / "claw3d_gateway_bridge.js"
        if not node_exe or not bridge_script.is_file():
            self._log("Claw3D WS bridge skipped (node or script missing).")
            return False
        env = os.environ.copy()
        env["CLAW3D_BRIDGE_PORT"] = str(self.claw3d_bridge_port)
        env["MISSION_CONTROL_URL"] = f"http://127.0.0.1:{self.port}"
        try:
            proc = subprocess.Popen(
                [node_exe, str(bridge_script)],
                cwd=str(self.repo_root),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=self._log_stream("claw3d-bridge"),
                stderr=subprocess.STDOUT,
                creationflags=NO_WINDOW,
            )
            with self._lock:
                self.children.append(("claw3d-bridge", proc))
            for _ in range(12):
                if is_port_open(self.claw3d_bridge_port, timeout=0.2):
                    break
                time.sleep(0.15)
            self._log(f"Claw3D WS bridge started (PID {proc.pid}, port {self.claw3d_bridge_port}).")
            return True
        except Exception as exc:
            self._log(f"Failed to start Claw3D WS bridge: {exc}")
            return False

    def start_claw3d(self) -> None:
        if self.no_claw3d:
            self.statuses["claw3d"] = "skipped"
            return
        self.start_claw3d_bridge()
        if is_port_open(self.claw3d_port):
            self.statuses["claw3d"] = "ready"
            self._log(f"Claw3D already running on port {self.claw3d_port}.")
            return
        node_exe = find_node_exe()
        claw3d_dir = self.repo_root / "vendor" / "claw3d"
        claw3d_entry = claw3d_dir / "server" / "index.js"
        claw3d_next = claw3d_dir / ".next"
        if not node_exe or not claw3d_entry.is_file() or not claw3d_next.is_dir():
            self.statuses["claw3d"] = "skipped"
            self._log("Claw3D skipped (node, vendor/claw3d/server/index.js, or .next missing).")
            return
        env = os.environ.copy()
        env["NODE_ENV"] = "production"
        env["PORT"] = str(self.claw3d_port)
        env["HOST"] = "127.0.0.1"
        env["UPSTREAM_ALLOWLIST"] = env.get("UPSTREAM_ALLOWLIST") or "127.0.0.1,localhost"
        env["CUSTOM_RUNTIME_ALLOWLIST"] = env.get("CUSTOM_RUNTIME_ALLOWLIST") or "127.0.0.1,localhost"
        env["CLAW3D_GATEWAY_URL"] = env.get("CLAW3D_GATEWAY_URL") or f"ws://127.0.0.1:{self.claw3d_bridge_port}"
        env["CLAW3D_GATEWAY_TOKEN"] = env.get("CLAW3D_GATEWAY_TOKEN") or self.claw3d_gateway_token
        env["CLAW3D_GATEWAY_ADAPTER_TYPE"] = env.get("CLAW3D_GATEWAY_ADAPTER_TYPE") or "openclaw"
        try:
            proc = subprocess.Popen(
                [node_exe, "server/index.js"],
                cwd=str(claw3d_dir),
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=self._log_stream("claw3d"),
                stderr=subprocess.STDOUT,
                creationflags=NO_WINDOW,
            )
            with self._lock:
                self.children.append(("claw3d", proc))
            for _ in range(25):
                if is_port_open(self.claw3d_port, timeout=0.25):
                    break
                if proc.poll() is not None:
                    break
                time.sleep(0.2)
            self.statuses["claw3d"] = "ready" if is_port_open(self.claw3d_port, timeout=0.2) else ""
            self._log(
                f"Claw3D started (PID {proc.pid}, port {self.claw3d_port}, status={self.statuses['claw3d'] or 'starting'})."
            )
        except Exception as exc:
            self.statuses["claw3d"] = "skipped"
            self._log(f"Failed to start Claw3D: {exc}")

    def start_mission_control(self) -> None:
        if is_port_open(self.port):
            if not is_agentorium(self.port):
                raise RuntimeError(
                    f"Port {self.port} is used by another program, not Agentorium. "
                    "Close that program or start with --port <number>."
                )
            self.statuses["mc"] = "ready"
            self._log(f"Agentorium already listening on port {self.port}.")
            return
        server_path = self.repo_root / "server.py"
        if not server_path.is_file():
            raise FileNotFoundError(f"server.py not found in {self.repo_root}")

        os.environ["PORT"] = str(self.port)
        os.environ.setdefault("HOST", "127.0.0.1")

        spec = importlib.util.spec_from_file_location("mc_server", str(server_path))
        if spec is None or spec.loader is None:
            raise RuntimeError(f"Could not create module spec for {server_path}")
        server_mod = importlib.util.module_from_spec(spec)
        sys.modules.setdefault("server", server_mod)
        spec.loader.exec_module(server_mod)
        self.server_module = server_mod

        if hasattr(server_mod, "load_dotenv"):
            server_mod.load_dotenv()

        if hasattr(server_mod, "create_server"):
            httpd = server_mod.create_server(host="127.0.0.1", port=self.port)
        else:
            httpd = server_mod.MissionHTTPServer(("127.0.0.1", self.port), server_mod.MissionRequestHandler)
        self.http_server = httpd

        thread = threading.Thread(
            target=httpd.serve_forever,
            name="mission-control-http",
            daemon=True,
        )
        thread.start()
        self.server_thread = thread
        self.statuses["mc"] = "ready"
        self._log(f"Agentorium HTTP server started in-process on 127.0.0.1:{self.port}.")

    def wait_for_api(self, timeout: float = 10.0) -> bool:
        url = f"http://127.0.0.1:{self.port}/api/state"
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                status, data = http_get_json(url, timeout=1.0)
                if status == 200 and isinstance(data, dict):
                    return True
            except Exception:
                pass
            time.sleep(0.15)
        return False

    def start_all(self, status_callback: Any = None) -> bool:
        def notify(msg: str) -> None:
            if status_callback:
                try:
                    status_callback(msg, dict(self.statuses))
                except Exception:
                    pass

        notify("Starting Agentorium server...")
        self.start_mission_control()
        notify("Starting Claw3D 3D Office, CLIProxyAPI & CCR Router...")

        threads: list[threading.Thread] = []
        if not self.no_claw3d:
            threads.append(threading.Thread(target=self.start_claw3d, name="start-claw3d", daemon=True))
        if not self.no_router:
            threads.append(threading.Thread(target=self.start_cliproxy, name="start-cliproxy", daemon=True))
            threads.append(threading.Thread(target=self.start_ccr, name="start-ccr", daemon=True))

        for t in threads:
            t.start()

        ready = self.wait_for_api(timeout=10.0)

        join_deadline = time.monotonic() + 5.0
        for t in threads:
            remaining = max(0.0, join_deadline - time.monotonic())
            if remaining > 0:
                t.join(timeout=remaining)

        notify("Opening Agentorium workspace...")
        return ready

    def shutdown(self) -> None:
        with self._lock:
            if self._shutdown_done:
                return
            self._shutdown_done = True
            children = list(self.children)
            self.children.clear()
            ccr_started = self.ccr_started_by_us
            ccr_cmd = self.ccr_cmd
            httpd = self.http_server
            server_mod = self.server_module

        if server_mod is not None and hasattr(server_mod, "STATE"):
            try:
                server_mod.STATE.stop_demo(silent=True)
            except Exception:
                pass
        if server_mod is not None and hasattr(server_mod, "stop_claw3d_process"):
            try:
                server_mod.stop_claw3d_process()
            except Exception:
                pass
        if httpd is not None:
            try:
                httpd.shutdown()
            except Exception:
                pass
            try:
                httpd.server_close()
            except Exception:
                pass

        if ccr_started and ccr_cmd:
            try:
                cmd_line = f'cmd.exe /c ""{ccr_cmd}" stop"'
                subprocess.run(
                    cmd_line,
                    cwd=str(self.repo_root),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=NO_WINDOW,
                    timeout=6,
                    check=False,
                )
            except Exception:
                pass

        try:
            kill_spawned_processes()
        except Exception as exc:
            self._log(f"Stopping spawned processes failed: {exc}")

        for name, proc in children:
            if proc.poll() is not None:
                continue
            try:
                self._log(f"Stopping {name} (PID {proc.pid})...")
                proc.terminate()
                try:
                    proc.wait(timeout=2.5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=1.5)
            except Exception:
                pass


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    default_port = env_port("PORT", env_port("MISSION_CONTROL_PORT", DEFAULT_PORT))
    parser = argparse.ArgumentParser(description="Agentorium Native Desktop App")
    parser.add_argument("--port", type=int, default=default_port, help="Agentorium server port (default: 8787)")
    parser.add_argument("--no-router", action="store_true", help="Skip starting CLIProxyAPI and CCR")
    parser.add_argument("--no-claw3d", action="store_true", help="Skip starting Claw3D WS bridge and 3D Office server")
    parser.add_argument(
        "--smoke-test",
        action="store_true",
        help="Start services, verify /api/state returns HTTP 200, shut down cleanly, and exit",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    set_windows_app_id()
    refresh_windows_path()

    repo_root = resolve_repo_root()
    if str(repo_root) not in sys.path:
        sys.path.insert(0, str(repo_root))

    load_dotenv(repo_root / ".env")
    args = parse_args(argv)

    manager = DesktopServiceManager(
        repo_root=repo_root,
        port=args.port,
        no_router=args.no_router,
        no_claw3d=args.no_claw3d,
    )
    atexit.register(manager.shutdown)

    if args.smoke_test:
        try:
            ok = manager.start_all()
            if not ok:
                try:
                    print(f"[smoke-test] FAIL: /api/state did not respond 200 on port {args.port}", flush=True)
                except Exception:
                    pass
                return 1
            status, payload = http_get_json(f"http://127.0.0.1:{args.port}/api/state", timeout=2.0)
            if status == 200 and isinstance(payload, dict) and "agents" in payload:
                try:
                    print(
                        f"[smoke-test] OK: http://127.0.0.1:{args.port}/api/state returned 200 "
                        f"(agents={len(payload.get('agents', []))})",
                        flush=True,
                    )
                except Exception:
                    pass
                return 0
            return 1
        except Exception as exc:
            try:
                print(f"[smoke-test] ERROR: {exc}", flush=True)
            except Exception:
                pass
            return 1
        finally:
            manager.shutdown()

    try:
        import webview
    except ImportError:
        message = "pywebview is not installed. Run: python -m pip install pywebview"
        print(message, file=sys.stderr, flush=True)
        if os.name == "nt":
            ctypes.windll.user32.MessageBoxW(None, message, WINDOW_TITLE, 0x10)
        return 1

    icon_path = repo_root / "static" / "icon.ico"
    local_app_data = os.environ.get("LOCALAPPDATA") or str(repo_root / ".auth")
    storage_dir = Path(local_app_data) / "Agentorium" / "webview2"
    old_dir = Path(local_app_data) / ("Claude" + "MissionControl")
    if old_dir.is_dir() and not storage_dir.parent.exists():
        try:
            old_dir.rename(storage_dir.parent)
        except OSError:
            pass
    try:
        storage_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        storage_dir = None

    window = webview.create_window(
        WINDOW_TITLE,
        html=SPLASH_HTML,
        width=1440,
        height=920,
        min_size=(1024, 680),
        background_color="#0b1120",
        resizable=True,
    )

    def on_closed() -> None:
        manager.shutdown()

    window.events.closed += on_closed

    def bootstrap() -> None:
        def push_status(msg: str, states: dict[str, str]) -> None:
            try:
                js = f"window.__setStatus && window.__setStatus({json.dumps(msg)}, {json.dumps(states)});"
                window.evaluate_js(js)
            except Exception:
                pass

        try:
            ready = manager.start_all(status_callback=push_status)
            if ready:
                target_url = f"http://127.0.0.1:{args.port}"
                window.load_url(target_url)
            else:
                err_msg = f"Agentorium did not respond on http://127.0.0.1:{args.port}/api/state within 10s."
                try:
                    window.evaluate_js(f"window.__setError && window.__setError({json.dumps(err_msg)});")
                except Exception:
                    pass
        except Exception as exc:
            try:
                window.evaluate_js(f"window.__setError && window.__setError({json.dumps(str(exc))});")
            except Exception:
                pass

    start_kwargs: dict[str, Any] = {
        "func": bootstrap,
        "gui": "edgechromium",
        "icon": str(icon_path) if icon_path.is_file() else None,
    }
    if storage_dir is not None:
        start_kwargs["private_mode"] = False
        start_kwargs["storage_path"] = str(storage_dir)

    try:
        webview.start(**start_kwargs)
    finally:
        manager.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
