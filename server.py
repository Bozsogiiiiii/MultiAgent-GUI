#!/usr/bin/env python3

from __future__ import annotations

import atexit
import concurrent.futures
import ipaddress
import json
import mimetypes
import os
import queue
import re
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, unquote, urlparse

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from updater import UPDATER
import agent_metrics
import applog
import errorcodes
import github_auth
import onboarding
import reporter

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = BASE_DIR / "data"
STATE_FILE = DATA_DIR / "mission_state.json"
VALID_VISUAL_MODES = ("loom", "normal", "office3d", "office2d", "views")
PERSIST_MAX_MESSAGES = 80
PERSIST_MAX_ACTIVITIES = 150
MAX_TRANSCRIPT_OFFSETS = 200
TOOL_IDLE_TIMEOUT_S = 1800.0
MISSION_ROSTER_MAX_CHARS = 10000
DESIGNER_DIST_DIR = BASE_DIR / "vendor" / "agent-architecture" / "dist"
DESIGNER_SRC_DIR = BASE_DIR / "vendor" / "agent-architecture"
CLAW3D_DIR = BASE_DIR / "vendor" / "claw3d"
CLAW3D_PORT = int(os.environ.get("CLAW3D_PORT", "3000") or "3000")
CLAW3D_BRIDGE_PORT = int(os.environ.get("CLAW3D_BRIDGE_PORT", "18789") or "18789")
CLAW3D_BRIDGE_SCRIPT = BASE_DIR / "scripts" / "claw3d_gateway_bridge.js"
CLAW3D_GATEWAY_TOKEN = os.environ.get("CLAW3D_GATEWAY_TOKEN", "mission-control-local") or "mission-control-local"
ENV_FILE = BASE_DIR / ".env"

_CLAW3D_LOCK = threading.Lock()
_CLAW3D_PROC: subprocess.Popen[bytes] | None = None
_CLAW3D_BRIDGE_PROC: subprocess.Popen[bytes] | None = None
_MC_SERVER_PORT: int | None = None

EXTRA_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".wasm": "application/wasm",
    ".map": "application/json; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}
for ext, mime in EXTRA_MIME_TYPES.items():
    mimetypes.add_type(mime.split(";")[0], ext)

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
MODEL_ERROR_RE = re.compile(
    r"Claude CLI (?:error|returned exit code|streaming error|prompt timed out)|Failed to launch Claude CLI|⚠ .+ (?:error|hiba) \("
)
DESIGNER_ROOT_ATTR_RE = re.compile(
    r'((?:src|href)=["\'])/(?!designer/|/|api/|static/|office|https?:|data:|#)([^"\']*)',
    re.IGNORECASE,
)
STATIC_EXTS = {
    ".js", ".mjs", ".css", ".png", ".jpg", ".jpeg", ".gif", ".webp",
    ".svg", ".ico", ".woff", ".woff2", ".ttf", ".otf", ".wasm", ".map", ".json",
}

_DOTENV_LOADED_KEYS: set[str] = set()
_ENV_LOCK = threading.Lock()
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x1f\x7f]")


def _clean_json(value: Any, depth: int = 0) -> Any:
    if depth > 100:
        raise ValueError("JSON is nested too deeply")
    if isinstance(value, str):
        return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    if isinstance(value, list):
        return [_clean_json(item, depth + 1) for item in value]
    if isinstance(value, dict):
        return {_clean_json(k, depth + 1): _clean_json(v, depth + 1) for k, v in value.items()}
    return value


def _has_control_chars(value: str) -> bool:
    return bool(_CONTROL_CHARS_RE.search(value))


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def short_id(length: int = 8) -> str:
    return uuid.uuid4().hex[:length]


def slugify(text: str, fallback: str = "agent") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", (text or "").strip().lower()).strip("-")
    return cleaned[:32] or fallback


def load_dotenv(path: Path = ENV_FILE) -> None:
    with _ENV_LOCK:
        if not path.is_file():
            return
        try:
            content = path.read_text(encoding="utf-8-sig", errors="replace")
        except OSError:
            return
        seen_keys: set[str] = set()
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
            val = val.strip()
            if not key or not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
                continue
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
                val = val[1:-1]
            if _has_control_chars(val.replace("\t", "")):
                applog.error("env", f"Skipped {key}: the value contains control characters.")
                continue
            seen_keys.add(key)
            if key not in os.environ or key in _DOTENV_LOADED_KEYS:
                os.environ[key] = val
                _DOTENV_LOADED_KEYS.add(key)
        for stale in list(_DOTENV_LOADED_KEYS - seen_keys):
            os.environ.pop(stale, None)
            _DOTENV_LOADED_KEYS.discard(stale)


def is_configured_value(value: str | None) -> bool:
    if not value:
        return False
    v = value.strip()
    if not v:
        return False
    low = v.lower()
    if low.startswith(("your_", "your-", "<", "replace", "changeme", "todo", "xxx")):
        return False
    return True


def check_tcp_port(host: str, port: int, timeout: float = 0.4) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _resolve_native_claude_exe(candidate: str) -> str:
    if os.name == "nt" and candidate.lower().endswith((".cmd", ".bat")):
        native = Path(candidate).parent / "node_modules" / "@anthropic-ai" / "claude-code" / "bin" / "claude.exe"
        if native.is_file():
            return str(native)
    return candidate


def _ensure_mission_mcp_config(agent_id: str) -> Path:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    safe_id = slugify(agent_id, fallback="pm")
    cfg_path = DATA_DIR / f"mcp_config_{safe_id}.json"
    py_bin = _python_bin()
    mcp_script = BASE_DIR / "scripts" / "mission_mcp.py"
    cfg = {
        "mcpServers": {
            "mission_control": {
                "command": py_bin,
                "args": [str(mcp_script)],
                "env": {
                    "MISSION_CONTROL_URL": f"http://127.0.0.1:{_MC_SERVER_PORT}",
                    "MISSION_CONTROL_AGENT_ID": agent_id,
                    "PYTHONUTF8": "1",
                },
            }
        }
    }
    _atomic_write_json(cfg_path, cfg)
    return cfg_path


def _python_bin() -> str:
    if not getattr(sys, "frozen", False) and sys.executable:
        return sys.executable
    return onboarding.python_exe() or "python"


def start_setup_services() -> None:
    proxy_cfg = BASE_DIR / "configs" / "cliproxy-config.yaml"
    proxy_port = int(os.environ.get("CLIPROXY_PORT", "8317") or "8317")
    if onboarding.PROXY_EXE.is_file() and proxy_cfg.is_file() and not check_tcp_port("127.0.0.1", proxy_port, timeout=0.25):
        (BASE_DIR / ".auth" / "cliproxy").mkdir(parents=True, exist_ok=True)
        try:
            subprocess.Popen(
                [str(onboarding.PROXY_EXE), "-config", str(proxy_cfg)],
                cwd=str(BASE_DIR),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=NO_WINDOW,
            )
        except OSError as exc:
            applog.error("setup", f"CLIProxyAPI start failed: {exc}")
    if _find_ccr_cmd() and onboarding.python_exe():
        ccr_config = Path.home() / ".claude-code-router" / "config.json"
        if not ccr_config.exists():
            ccr_config.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(BASE_DIR / "configs" / "ccr-config.json", ccr_config)
        result = _sync_and_reload_ccr()
        applog.info("setup", f"CCR sync: ok={result.get('ok')}")


def _claude_command_prefix(claude_bin: str) -> list[str] | None:
    if os.name != "nt" or claude_bin.lower().endswith(".exe"):
        return [claude_bin]
    cli_js = Path(claude_bin).parent / "node_modules" / "@anthropic-ai" / "claude-code" / "cli.js"
    node = shutil.which("node.exe")
    if node and cli_js.is_file():
        return [node, str(cli_js)]
    return None


def find_claude_cli() -> str | None:
    found = shutil.which("claude")
    if found:
        return _resolve_native_claude_exe(found)
    if os.name == "nt":
        candidates: list[Path] = []
        appdata = os.environ.get("APPDATA")
        localappdata = os.environ.get("LOCALAPPDATA")
        userprofile = os.environ.get("USERPROFILE")
        if appdata:
            npm_dir = Path(appdata) / "npm"
            candidates.extend([npm_dir / "claude.cmd", npm_dir / "claude.ps1", npm_dir / "claude"])
        if localappdata:
            candidates.extend([
                Path(localappdata) / "Programs" / "claude" / "claude.exe",
                Path(localappdata) / "Microsoft" / "WinGet" / "Links" / "claude.exe",
                Path(localappdata) / "nvm" / "current" / "claude.cmd",
            ])
        if userprofile:
            candidates.extend([
                Path(userprofile) / ".local" / "bin" / "claude.exe",
                Path(userprofile) / ".claude" / "local" / "claude.exe",
                Path(userprofile) / "AppData" / "Roaming" / "npm" / "claude.cmd",
            ])
        for candidate in candidates:
            if candidate.is_file():
                return _resolve_native_claude_exe(str(candidate))
    return None


def _get_refreshed_windows_path() -> str:
    current = os.environ.get("PATH", "")
    if os.name != "nt":
        return current
    parts: list[str] = []
    try:
        import winreg
        for hive, subkey in (
            (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"),
            (winreg.HKEY_CURRENT_USER, r"Environment"),
        ):
            try:
                with winreg.OpenKey(hive, subkey) as key:
                    val, _ = winreg.QueryValueEx(key, "Path")
                    if val:
                        parts.append(os.path.expandvars(str(val)))
            except OSError:
                continue
    except ImportError:
        pass
    if parts:
        combined = ";".join(parts)
        return f"{combined};{current}" if current else combined
    return current


def find_node_bin() -> str | None:
    found = shutil.which("node")
    if found:
        return found
    if os.name == "nt":
        refreshed = _get_refreshed_windows_path()
        found = shutil.which("node", path=refreshed)
        if found:
            return found
        candidates = [
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "nodejs" / "node.exe",
            Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")) / "nodejs" / "node.exe",
        ]
        localappdata = os.environ.get("LOCALAPPDATA")
        if localappdata:
            candidates.extend([
                Path(localappdata) / "Programs" / "nodejs" / "node.exe",
                Path(localappdata) / "nvm" / "current" / "node.exe",
            ])
        for candidate in candidates:
            if candidate.is_file():
                return str(candidate)
    return None


def _claw3d_port() -> int:
    load_dotenv()
    raw = os.environ.get("CLAW3D_PORT", str(CLAW3D_PORT)) or str(CLAW3D_PORT)
    try:
        return int(raw)
    except ValueError:
        return CLAW3D_PORT


def _claw3d_bridge_port() -> int:
    load_dotenv()
    raw = os.environ.get("CLAW3D_BRIDGE_PORT", str(CLAW3D_BRIDGE_PORT)) or str(CLAW3D_BRIDGE_PORT)
    try:
        return int(raw)
    except ValueError:
        return CLAW3D_BRIDGE_PORT


def _mission_control_port() -> int:
    if _MC_SERVER_PORT is not None:
        return _MC_SERVER_PORT
    raw = os.environ.get("PORT", os.environ.get("MISSION_CONTROL_PORT", "8787")) or "8787"
    try:
        return int(raw)
    except ValueError:
        return 8787


def get_claw3d_status() -> dict[str, Any]:
    port = _claw3d_port()
    bridge_port = _claw3d_bridge_port()
    installed = CLAW3D_DIR.is_dir() and (CLAW3D_DIR / "server" / "index.js").is_file()
    built = (CLAW3D_DIR / ".next").is_dir()
    running = check_tcp_port("127.0.0.1", port, timeout=0.35)
    bridge_running = check_tcp_port("127.0.0.1", bridge_port, timeout=0.3)
    return {
        "installed": installed,
        "built": built,
        "running": running,
        "port": port,
        "url": f"http://127.0.0.1:{port}",
        "bridge_running": bridge_running,
        "bridge_port": bridge_port,
    }


def _terminate_proc(proc: subprocess.Popen[Any] | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    if os.name == "nt":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5.0,
                creationflags=NO_WINDOW,
            )
        except (OSError, subprocess.SubprocessError):
            pass
        if proc.poll() is not None:
            return
    try:
        proc.terminate()
        proc.wait(timeout=4.0)
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
            proc.wait(timeout=2.0)
        except OSError:
            pass
    except OSError:
        pass


def stop_claw3d_bridge_process() -> None:
    global _CLAW3D_BRIDGE_PROC
    with _CLAW3D_LOCK:
        proc = _CLAW3D_BRIDGE_PROC
        _CLAW3D_BRIDGE_PROC = None
    _terminate_proc(proc)


def stop_claw3d_process() -> None:
    global _CLAW3D_PROC, _CLAW3D_BRIDGE_PROC
    with _CLAW3D_LOCK:
        proc = _CLAW3D_PROC
        _CLAW3D_PROC = None
        bridge_proc = _CLAW3D_BRIDGE_PROC
        _CLAW3D_BRIDGE_PROC = None
    _terminate_proc(proc)
    _terminate_proc(bridge_proc)


atexit.register(stop_claw3d_process)


def ensure_claw3d_bridge_running(wait_seconds: float = 3.0) -> tuple[bool, dict[str, Any]]:
    global _CLAW3D_BRIDGE_PROC
    bridge_port = _claw3d_bridge_port()
    if check_tcp_port("127.0.0.1", bridge_port, timeout=0.3):
        return True, {"ok": True, "already_running": True, "bridge_port": bridge_port}
    if not CLAW3D_BRIDGE_SCRIPT.is_file():
        return False, {
            "ok": False,
            "error": f"Claw3D gateway bridge not found at {CLAW3D_BRIDGE_SCRIPT}",
            "bridge_port": bridge_port,
        }
    node_bin = find_node_bin()
    if not node_bin:
        return False, {
            "ok": False,
            "error": "Node.js executable not found in PATH.",
            "bridge_port": bridge_port,
        }

    mc_port = _mission_control_port()
    with _CLAW3D_LOCK:
        if _CLAW3D_BRIDGE_PROC is not None and _CLAW3D_BRIDGE_PROC.poll() is None:
            pass
        else:
            env = os.environ.copy()
            env["CLAW3D_BRIDGE_PORT"] = str(bridge_port)
            env["MISSION_CONTROL_URL"] = f"http://127.0.0.1:{mc_port}"
            if os.name == "nt":
                env["PATH"] = _get_refreshed_windows_path()
            try:
                _CLAW3D_BRIDGE_PROC = subprocess.Popen(
                    [node_bin, str(CLAW3D_BRIDGE_SCRIPT)],
                    cwd=str(BASE_DIR),
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=NO_WINDOW,
                )
            except OSError as exc:
                return False, {
                    "ok": False,
                    "error": f"Failed to start Claw3D gateway bridge: {exc}",
                    "bridge_port": bridge_port,
                }

    deadline = time.monotonic() + max(0.5, float(wait_seconds))
    while time.monotonic() < deadline:
        if check_tcp_port("127.0.0.1", bridge_port, timeout=0.25):
            return True, {"ok": True, "bridge_port": bridge_port}
        with _CLAW3D_LOCK:
            if _CLAW3D_BRIDGE_PROC is not None and _CLAW3D_BRIDGE_PROC.poll() is not None:
                code = _CLAW3D_BRIDGE_PROC.returncode
                _CLAW3D_BRIDGE_PROC = None
                return False, {
                    "ok": False,
                    "error": f"Claw3D gateway bridge exited immediately (code {code}).",
                    "bridge_port": bridge_port,
                }
        time.sleep(0.15)

    return True, {"ok": True, "starting": True, "bridge_port": bridge_port}


def start_claw3d_server(wait_seconds: float = 4.0) -> tuple[bool, dict[str, Any]]:
    global _CLAW3D_PROC
    ensure_claw3d_bridge_running()
    status = get_claw3d_status()
    if status["running"]:
        return True, {"ok": True, "already_running": True, "status": status}
    if not status["installed"]:
        return False, {
            "ok": False,
            "error": "Claw3D is not installed at vendor/claw3d",
            "status": status,
        }
    if not status["built"]:
        return False, {
            "ok": False,
            "error": "Claw3D is not built (vendor/claw3d/.next missing). Run npm run build inside vendor/claw3d.",
            "status": status,
        }

    node_bin = find_node_bin()
    if not node_bin:
        return False, {
            "ok": False,
            "error": "Node.js executable not found in PATH.",
            "status": status,
        }

    port = int(status["port"])
    bridge_port = int(status["bridge_port"])
    with _CLAW3D_LOCK:
        if _CLAW3D_PROC is not None and _CLAW3D_PROC.poll() is None:
            pass
        else:
            env = os.environ.copy()
            env["NODE_ENV"] = "production"
            env["PORT"] = str(port)
            env["HOST"] = "127.0.0.1"
            env["UPSTREAM_ALLOWLIST"] = env.get("UPSTREAM_ALLOWLIST") or "127.0.0.1,localhost"
            env["CUSTOM_RUNTIME_ALLOWLIST"] = env.get("CUSTOM_RUNTIME_ALLOWLIST") or "127.0.0.1,localhost"
            env["CLAW3D_GATEWAY_URL"] = env.get("CLAW3D_GATEWAY_URL") or f"ws://127.0.0.1:{bridge_port}"
            env["CLAW3D_GATEWAY_TOKEN"] = env.get("CLAW3D_GATEWAY_TOKEN") or CLAW3D_GATEWAY_TOKEN
            env["CLAW3D_GATEWAY_ADAPTER_TYPE"] = env.get("CLAW3D_GATEWAY_ADAPTER_TYPE") or "openclaw"
            if os.name == "nt":
                env["PATH"] = _get_refreshed_windows_path()
            try:
                _CLAW3D_PROC = subprocess.Popen(
                    [node_bin, "server/index.js"],
                    cwd=str(CLAW3D_DIR),
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=NO_WINDOW,
                )
            except OSError as exc:
                return False, {
                    "ok": False,
                    "error": f"Failed to start Claw3D server: {exc}",
                    "status": get_claw3d_status(),
                }

    deadline = time.monotonic() + max(0.5, float(wait_seconds))
    while time.monotonic() < deadline:
        if check_tcp_port("127.0.0.1", port, timeout=0.3):
            return True, {"ok": True, "status": get_claw3d_status()}
        with _CLAW3D_LOCK:
            if _CLAW3D_PROC is not None and _CLAW3D_PROC.poll() is not None:
                code = _CLAW3D_PROC.returncode
                _CLAW3D_PROC = None
                return False, {
                    "ok": False,
                    "error": f"Claw3D server exited immediately (code {code}).",
                    "status": get_claw3d_status(),
                }
        time.sleep(0.2)

    return True, {"ok": True, "starting": True, "status": get_claw3d_status()}


start_claw3d_process = start_claw3d_server


def scan_pool() -> dict[str, dict[str, Any]]:
    load_dotenv()
    cliproxy_port = int(os.environ.get("CLIPROXY_PORT", "8317") or "8317")
    ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")

    cliproxy_up = check_tcp_port("127.0.0.1", cliproxy_port, timeout=0.4)
    ccr_up = check_tcp_port("127.0.0.1", ccr_port, timeout=0.4)

    groq_key = os.environ.get("GROQ_API_KEY", "")
    gemini_key = os.environ.get("GEMINI_API_KEY", "")
    opencode_key = os.environ.get("OPENCODE_API_KEY", "")
    nvidia_key = os.environ.get("NVIDIA_API_KEY", "")
    github_key = os.environ.get("GITHUB_MODELS_API_KEY", "")
    cerebras_key = os.environ.get("CEREBRAS_API_KEY", "")
    mistral_key = os.environ.get("MISTRAL_API_KEY", "")
    openrouter_key = os.environ.get("OPENROUTER_API_KEY", "")
    modal_url = os.environ.get("MODAL_VLLM_URL", "")
    claude_path = find_claude_cli()

    modal_detail = "MODAL_VLLM_URL not set"
    if is_configured_value(modal_url):
        parsed = urlparse(modal_url.strip())
        modal_detail = f"Endpoint: {parsed.netloc or modal_url.strip()[:48]}"

    return {
        "cliproxy": {
            "label": "CLIProxyAPI",
            "port": cliproxy_port,
            "status": "online" if cliproxy_up else "offline",
            "detail": (
                f"Listening on 127.0.0.1:{cliproxy_port}"
                if cliproxy_up
                else f"Port {cliproxy_port} unreachable (run cliproxyapi.exe)"
            ),
        },
        "ccr": {
            "label": "Claude Code Router",
            "port": ccr_port,
            "status": "online" if ccr_up else "offline",
            "detail": (
                f"Listening on 127.0.0.1:{ccr_port}"
                if ccr_up
                else f"Port {ccr_port} unreachable (run ccr start)"
            ),
        },
        "opencode_go": {
            "label": "OpenCode Go",
            "status": "configured" if is_configured_value(opencode_key) else "unconfigured",
            "detail": (
                "OPENCODE_API_KEY configured (opencode.ai/zen/go/v1)"
                if is_configured_value(opencode_key)
                else "OPENCODE_API_KEY not set in .env"
            ),
        },
        "nvidia": {
            "label": "NVIDIA NIM",
            "status": "configured" if is_configured_value(nvidia_key) else "unconfigured",
            "detail": (
                "NVIDIA_API_KEY configured"
                if is_configured_value(nvidia_key)
                else "NVIDIA_API_KEY not set in .env"
            ),
        },
        "github_models": {
            "label": "GitHub Models",
            "status": "configured" if is_configured_value(github_key) else "unconfigured",
            "detail": (
                "GITHUB_MODELS_API_KEY configured (models.github.ai)"
                if is_configured_value(github_key)
                else "GITHUB_MODELS_API_KEY not set in .env"
            ),
        },
        "cerebras": {
            "label": "Cerebras",
            "status": "configured" if is_configured_value(cerebras_key) else "unconfigured",
            "detail": (
                "CEREBRAS_API_KEY configured"
                if is_configured_value(cerebras_key)
                else "CEREBRAS_API_KEY not set in .env"
            ),
        },
        "mistral": {
            "label": "Mistral AI",
            "status": "configured" if is_configured_value(mistral_key) else "unconfigured",
            "detail": (
                "MISTRAL_API_KEY configured"
                if is_configured_value(mistral_key)
                else "MISTRAL_API_KEY not set in .env"
            ),
        },
        "openrouter": {
            "label": "OpenRouter",
            "status": "configured" if is_configured_value(openrouter_key) else "unconfigured",
            "detail": (
                "OPENROUTER_API_KEY configured"
                if is_configured_value(openrouter_key)
                else "OPENROUTER_API_KEY not set in .env"
            ),
        },
        "groq": {
            "label": "Groq Free",
            "status": "configured" if is_configured_value(groq_key) else "unconfigured",
            "detail": (
                "GROQ_API_KEY configured"
                if is_configured_value(groq_key)
                else "GROQ_API_KEY not set in .env"
            ),
        },
        "ai_studio": {
            "label": "Google AI Studio",
            "status": "configured" if is_configured_value(gemini_key) else "unconfigured",
            "detail": (
                "GEMINI_API_KEY configured"
                if is_configured_value(gemini_key)
                else "GEMINI_API_KEY not set in .env"
            ),
        },
        "modal_vllm": {
            "label": "Modal vLLM",
            "status": "configured" if is_configured_value(modal_url) else "unconfigured",
            "detail": modal_detail,
        },
        "claude_cli": {
            "label": "Claude Code CLI",
            "status": "online" if claude_path else "offline",
            "detail": f"Found: {claude_path}" if claude_path else "claude CLI not found in PATH",
        },
    }


def _check_worktree_dirty(wt_path: str) -> bool:
    if not wt_path or not os.path.isdir(wt_path):
        return False
    try:
        res = subprocess.run(
            ["git", "-C", wt_path, "status", "--porcelain"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.0,
            creationflags=NO_WINDOW,
        )
        return res.returncode == 0 and bool(res.stdout.strip())
    except (OSError, subprocess.SubprocessError):
        return False


def scan_worktrees(project_dir: str) -> list[dict[str, Any]]:
    if not project_dir or not os.path.isdir(project_dir):
        return []
    try:
        res = subprocess.run(
            ["git", "-C", project_dir, "worktree", "list", "--porcelain"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5.0,
            creationflags=NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    if res.returncode != 0 or not res.stdout.strip():
        return []

    worktrees: list[dict[str, Any]] = []
    current: dict[str, Any] = {}

    def flush() -> None:
        if "path" not in current:
            return
        wt_path = current["path"]
        branch = current.get("branch", "detached")
        if branch.startswith("refs/heads/"):
            branch = branch[len("refs/heads/"):]
        head = current.get("head", "")[:8]
        worktrees.append({
            "path": wt_path,
            "branch": branch or ("bare" if current.get("bare") else "detached"),
            "head": head,
            "is_main": len(worktrees) == 0,
            "dirty": False if current.get("bare") else _check_worktree_dirty(wt_path),
        })

    for raw_line in res.stdout.splitlines():
        line = raw_line.strip()
        if not line:
            flush()
            current = {}
            continue
        if line.startswith("worktree "):
            current["path"] = line[len("worktree "):].strip()
        elif line.startswith("HEAD "):
            current["head"] = line[len("HEAD "):].strip()
        elif line.startswith("branch "):
            current["branch"] = line[len("branch "):].strip()
        elif line == "bare":
            current["bare"] = True
        elif line == "detached":
            current.setdefault("branch", "detached")
    flush()
    return worktrees


def summarize_tool_input(tool_name: str, tool_input: Any) -> str:
    if isinstance(tool_input, dict):
        for key in ("command", "cmd", "file_path", "path", "pattern", "query", "url", "description"):
            val = tool_input.get(key)
            if isinstance(val, str) and val.strip():
                text = val.strip().replace("\n", " ")
                return f"{tool_name}: {text[:120]}" if tool_name else text[:120]
        try:
            dumped = json.dumps(tool_input, ensure_ascii=False)
            return f"{tool_name}: {dumped[:120]}" if tool_name else dumped[:120]
        except (TypeError, ValueError):
            pass
    elif isinstance(tool_input, str) and tool_input.strip():
        text = tool_input.strip().replace("\n", " ")
        return f"{tool_name}: {text[:120]}" if tool_name else text[:120]
    return tool_name or "tool call"


def safe_resolve_child(root: Path, rel_path: str) -> Path | None:
    try:
        root_resolved = root.resolve()
        candidate = (root_resolved / rel_path.lstrip("/\\")).resolve()
        if candidate.is_relative_to(root_resolved):
            return candidate
    except (OSError, ValueError):
        pass
    return None


def guess_mime_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in EXTRA_MIME_TYPES:
        return EXTRA_MIME_TYPES[ext]
    guessed, _ = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


DESIGNER_PLACEHOLDER_HTML = """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Agent Designer — Installing</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: radial-gradient(circle at top, #182235 0%, #0b1120 60%, #070b14 100%);
      color: #e2e8f0; padding: 24px;
    }
    .card {
      max-width: 560px; width: 100%; background: rgba(15, 23, 42, 0.88);
      border: 1px solid rgba(148, 163, 184, 0.22); border-radius: 16px;
      padding: 32px; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }
    .badge {
      display: inline-flex; align-items: center; gap: 8px; font-size: 12px;
      font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase;
      color: #38bdf8; background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 999px;
      padding: 5px 12px; margin-bottom: 16px;
    }
    .dot {
      width: 8px; height: 8px; border-radius: 50%; background: #38bdf8;
      box-shadow: 0 0 12px #38bdf8;
    }
    h1 { margin: 0 0 10px; font-size: 22px; }
    p { margin: 0 0 16px; color: #94a3b8; line-height: 1.6; font-size: 14px; }
    code {
      font-family: "JetBrains Mono", Consolas, monospace; font-size: 12px;
      color: #bae6fd; background: rgba(2, 6, 23, 0.75);
      padding: 2px 6px; border-radius: 6px; border: 1px solid rgba(148, 163, 184, 0.18);
    }
    pre {
      background: rgba(2, 6, 23, 0.82); border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 10px; padding: 14px; overflow-x: auto;
      font-family: "JetBrains Mono", Consolas, monospace; font-size: 12px; color: #cbd5e1;
      margin: 14px 0 20px;
    }
    button {
      background: #0ea5e9; color: #082f49; border: 0; border-radius: 10px;
      padding: 10px 16px; font-weight: 600; cursor: pointer; font-size: 13px;
    }
    button:hover { background: #38bdf8; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge"><span class="dot"></span> Agent Designer</div>
    <h1>Agent Designer is installing / building</h1>
    <p>
      No built frontend was found at <code>vendor/agent-architecture/dist</code> yet.
      Once <code>TheJacksonCode/Agent-Architecture</code> finishes cloning and building,
      refresh this view to open the interactive multi-agent graph designer.
    </p>
    <pre>cd vendor/agent-architecture
npm install
npx vite build --base=/designer/</pre>
    <button onclick="location.reload()">Reload Designer</button>
  </div>
</body>
</html>
"""


CCR_MODEL_HEX_RE = re.compile(r"(?:^|/)claude-ccr-h([0-9a-fA-F]+)$")
_CCR_PROVIDER_LABELS = {
    "openrouter": "OpenRouter",
    "cerebras": "Cerebras",
    "gemini": "Google AI Studio",
    "nvidia": "NVIDIA NIM",
    "opencode_go": "OpenCode Go",
    "github_models": "GitHub Models",
    "groq": "Groq",
    "mistral": "Mistral",
    "cliproxy": "CLIProxyAPI",
}


def decode_ccr_model(raw_model: str) -> tuple[str, str]:
    s = (raw_model or "").strip()
    if not s:
        return ("claude-sonnet-4-5", "Claude Desktop")
    match = CCR_MODEL_HEX_RE.search(s)
    if match:
        hex_part = match.group(1)
        if len(hex_part) % 2 == 0:
            try:
                decoded = bytes.fromhex(hex_part).decode("utf-8").strip()
            except (ValueError, UnicodeDecodeError):
                decoded = ""
            if decoded:
                if "/" in decoded:
                    slug, model_name = decoded.split("/", 1)
                    slug_key = slug.strip().lower()
                    provider_label = _CCR_PROVIDER_LABELS.get(
                        slug_key,
                        slug.strip().replace("_", " ").title() or "Claude Desktop",
                    )
                    return (model_name.strip() or decoded, provider_label)
                return (decoded, "Claude Desktop")
    return (s, "Claude Desktop")


def _claude_desktop_session_roots() -> list[Path]:
    override = (os.environ.get("CLAUDE_DESKTOP_SESSIONS_DIR") or "").strip()
    if override:
        p = Path(override).expanduser()
        return [p] if p.is_dir() else []
    candidates: list[Path] = []
    localappdata = os.environ.get("LOCALAPPDATA")
    appdata = os.environ.get("APPDATA")
    if localappdata:
        candidates.append(Path(localappdata) / "Claude-3p" / "local-agent-mode-sessions")
        candidates.append(Path(localappdata) / "Claude" / "local-agent-mode-sessions")
        pkg_dir = Path(localappdata) / "Packages"
        if pkg_dir.is_dir():
            try:
                for p in sorted(pkg_dir.glob("Claude_*")):
                    candidates.append(p / "LocalCache" / "Roaming" / "Claude" / "local-agent-mode-sessions")
            except OSError:
                pass
    if appdata:
        candidates.append(Path(appdata) / "Claude" / "local-agent-mode-sessions")
    seen: set[str] = set()
    roots: list[Path] = []
    for cand in candidates:
        try:
            if cand.is_dir():
                norm = str(cand.resolve())
                if norm not in seen:
                    seen.add(norm)
                    roots.append(cand)
        except OSError:
            continue
    return roots


ACCOUNT_LABELS_FILE = DATA_DIR / "account_labels.json"
CUSTOM_API_PROVIDERS_FILE = DATA_DIR / "custom_api_providers.json"
ROUTING_CONFIG_FILE = DATA_DIR / "routing_config.json"

API_KEY_PROVIDERS: list[dict[str, Any]] = [
    {
        "env_key": "OPENROUTER_API_KEY",
        "label": "OpenRouter",
        "hint": "openrouter.ai/api/v1",
        "secret": True,
    },
    {
        "env_key": "CEREBRAS_API_KEY",
        "label": "Cerebras",
        "hint": "api.cerebras.ai/v1",
        "secret": True,
    },
    {
        "env_key": "GEMINI_API_KEY",
        "label": "Google AI Studio (Gemini)",
        "hint": "generativelanguage.googleapis.com",
        "secret": True,
    },
    {
        "env_key": "GROQ_API_KEY",
        "label": "Groq",
        "hint": "api.groq.com/openai/v1",
        "secret": True,
    },
    {
        "env_key": "NVIDIA_API_KEY",
        "label": "NVIDIA NIM",
        "hint": "integrate.api.nvidia.com/v1",
        "secret": True,
    },
    {
        "env_key": "OPENCODE_API_KEY",
        "label": "OpenCode Go",
        "hint": "opencode.ai/zen/go/v1",
        "secret": True,
    },
    {
        "env_key": "GITHUB_MODELS_API_KEY",
        "label": "GitHub Models",
        "hint": "models.github.ai/inference",
        "secret": True,
    },
    {
        "env_key": "MISTRAL_API_KEY",
        "label": "Mistral AI",
        "hint": "api.mistral.ai/v1",
        "secret": True,
    },
    {
        "env_key": "MODAL_VLLM_URL",
        "label": "Modal vLLM Endpoint URL",
        "hint": "https://...modal.run/v1/chat/completions",
        "secret": False,
    },
    {
        "env_key": "MODAL_VLLM_API_KEY",
        "label": "Modal vLLM API Key",
        "hint": "Optional bearer token for Modal vLLM",
        "secret": True,
    },
]

API_PROVIDER_CATALOG: list[dict[str, Any]] = [
    {
        "id": "openrouter",
        "label": "OpenRouter",
        "env_key": "OPENROUTER_API_KEY",
        "base_url": "https://openrouter.ai/api/v1/chat/completions",
        "models": ["z-ai/glm-5.3:free", "nvidia/nemotron-3.5-lightning:free", "google/gemma-4-31b-it:free"],
        "builtin": True,
        "pricing": "freemium",
        "pricing_label": "Free (:free) / Paid",
    },
    {
        "id": "cerebras",
        "label": "Cerebras",
        "env_key": "CEREBRAS_API_KEY",
        "base_url": "https://api.cerebras.ai/v1/chat/completions",
        "models": ["qwen-3.8-27b", "gpt-oss-120b"],
        "builtin": True,
        "pricing": "free",
        "pricing_label": "Free",
    },
    {
        "id": "gemini",
        "label": "Google AI Studio (Gemini)",
        "env_key": "GEMINI_API_KEY",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        "models": ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"],
        "builtin": True,
        "pricing": "free",
        "pricing_label": "Free",
    },
    {
        "id": "groq",
        "label": "Groq",
        "env_key": "GROQ_API_KEY",
        "base_url": "https://api.groq.com/openai/v1/chat/completions",
        "models": ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"],
        "builtin": True,
        "pricing": "free",
        "pricing_label": "Free",
    },
    {
        "id": "nvidia",
        "label": "NVIDIA NIM",
        "env_key": "NVIDIA_API_KEY",
        "base_url": "https://integrate.api.nvidia.com/v1/chat/completions",
        "models": ["nvidia/nemotron-3.5-lightning-30b-a3b"],
        "builtin": True,
        "pricing": "free",
        "pricing_label": "Free",
    },
    {
        "id": "opencode_go",
        "label": "OpenCode Go",
        "env_key": "OPENCODE_API_KEY",
        "base_url": "https://opencode.ai/zen/go/v1/chat/completions",
        "models": ["deepseek-v4.1-flash", "qwen3.8-flash"],
        "builtin": True,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "github_models",
        "label": "GitHub Models",
        "env_key": "GITHUB_MODELS_API_KEY",
        "base_url": "https://models.github.ai/inference/chat/completions",
        "models": ["openai/gpt-4.1", "openai/gpt-5"],
        "builtin": True,
        "pricing": "free",
        "pricing_label": "Free",
    },
    {
        "id": "mistral",
        "label": "Mistral AI",
        "env_key": "MISTRAL_API_KEY",
        "base_url": "https://api.mistral.ai/v1/chat/completions",
        "models": ["codestral-latest", "mistral-small-latest"],
        "builtin": True,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "modal_vllm",
        "label": "Modal vLLM",
        "env_key": "MODAL_VLLM_API_KEY",
        "url_env_key": "MODAL_VLLM_URL",
        "base_url": "",
        "models": ["Qwen/Qwen3-Coder-30B-A3B-Instruct"],
        "builtin": True,
        "needs_url": True,
        "pricing": "freemium",
        "pricing_label": "Self-hosted / Paid",
    },
    {
        "id": "deepseek",
        "label": "DeepSeek API",
        "env_key": "DEEPSEEK_API_KEY",
        "base_url": "https://api.deepseek.com/v1/chat/completions",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        "builtin": False,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "openai",
        "label": "OpenAI API (GPT)",
        "env_key": "OPENAI_API_KEY",
        "base_url": "https://api.openai.com/v1/chat/completions",
        "models": ["gpt-5", "gpt-5-mini", "gpt-4.1", "o4-mini"],
        "builtin": False,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "anthropic",
        "label": "Anthropic API (Claude)",
        "env_key": "ANTHROPIC_API_KEY",
        "base_url": "https://api.anthropic.com/v1/messages",
        "models": ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5"],
        "builtin": False,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "xai_api",
        "label": "Grok / xAI API",
        "env_key": "XAI_API_KEY",
        "base_url": "https://api.x.ai/v1/chat/completions",
        "models": ["grok-3", "grok-3-mini"],
        "builtin": False,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "together",
        "label": "Together AI",
        "env_key": "TOGETHER_API_KEY",
        "base_url": "https://api.together.xyz/v1/chat/completions",
        "models": ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "deepseek-ai/DeepSeek-V3"],
        "builtin": False,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "fireworks",
        "label": "Fireworks AI",
        "env_key": "FIREWORKS_API_KEY",
        "base_url": "https://api.fireworks.ai/inference/v1/chat/completions",
        "models": ["accounts/fireworks/models/deepseek-v3"],
        "builtin": False,
        "pricing": "paid",
        "pricing_label": "Paid",
    },
    {
        "id": "custom",
        "label": "Custom (OpenAI-compatible)",
        "env_key": "",
        "base_url": "",
        "models": [],
        "builtin": False,
        "needs_url": True,
        "needs_models": True,
        "is_custom": True,
        "pricing": "custom",
        "pricing_label": "Custom",
    },
]
_API_CATALOG_MAP = {p["id"]: p for p in API_PROVIDER_CATALOG}
_ALLOWED_ENV_KEYS = (
    {p["env_key"] for p in API_KEY_PROVIDERS}
    | {p["env_key"] for p in API_PROVIDER_CATALOG if p.get("env_key")}
    | {p["url_env_key"] for p in API_PROVIDER_CATALOG if p.get("url_env_key")}
)
_CUSTOM_ENV_KEY_RE = re.compile(r"^CUSTOM_[A-Z0-9_]+_(?:API_KEY|URL)$")


def _is_allowed_env_key(key: str) -> bool:
    return key in _ALLOWED_ENV_KEYS or bool(_CUSTOM_ENV_KEY_RE.match(key))


OAUTH_PROVIDERS: list[dict[str, Any]] = [
    {
        "id": "claude",
        "label": "Claude (Anthropic Pro / Max)",
        "short_label": "Claude",
        "description": "Anthropic OAuth · multiple accounts in a round-robin pool",
        "modes": ["browser", "no_browser"],
        "switch_mode": "no_browser",
        "flag": "-claude-login",
    },
    {
        "id": "codex",
        "label": "ChatGPT / GPT / Codex (OpenAI)",
        "short_label": "ChatGPT / Codex",
        "description": "OpenAI OAuth · Device Code recommended for multiple accounts",
        "modes": ["device", "no_browser", "browser"],
        "switch_mode": "device",
        "flag": "-codex-login",
        "device_flag": "-codex-device-login",
    },
    {
        "id": "google_ultra",
        "label": "Google AI Ultra / Gemini",
        "short_label": "Google AI Ultra",
        "description": "Google AI Ultra / Gemini OAuth",
        "modes": ["browser", "no_browser"],
        "switch_mode": "no_browser",
        "flag": "-google-ultra-login",
    },
    {
        "id": "antigravity",
        "label": "Google Antigravity",
        "short_label": "Antigravity",
        "description": "Google Antigravity OAuth",
        "modes": ["browser", "no_browser"],
        "switch_mode": "no_browser",
        "flag": "-antigravity-login",
    },
    {
        "id": "xai",
        "label": "Grok / xAI",
        "short_label": "Grok / xAI",
        "description": "xAI Grok OAuth",
        "modes": ["browser", "no_browser"],
        "switch_mode": "no_browser",
        "flag": "-xai-login",
    },
    {
        "id": "copilot",
        "label": "GitHub Copilot",
        "short_label": "GitHub Copilot",
        "description": "GitHub Copilot Device OAuth",
        "modes": ["device"],
        "switch_mode": "device",
        "device_flag": "-copilot-login",
    },
    {
        "id": "kimi",
        "label": "Kimi (Moonshot)",
        "short_label": "Kimi",
        "description": "Kimi OAuth",
        "modes": ["browser", "no_browser"],
        "switch_mode": "no_browser",
        "flag": "-kimi-login",
    },
    {
        "id": "devin",
        "label": "Devin",
        "short_label": "Devin",
        "description": "Devin OAuth",
        "modes": ["browser", "no_browser"],
        "switch_mode": "no_browser",
        "flag": "-devin-login",
    },
    {
        "id": "meta",
        "label": "Meta AI",
        "short_label": "Meta AI",
        "description": "Meta AI OAuth",
        "modes": ["browser", "no_browser"],
        "switch_mode": "no_browser",
        "flag": "-meta-login",
    },
]
_OAUTH_PROVIDER_MAP = {p["id"]: p for p in OAUTH_PROVIDERS}

_SECRET_SANITIZE_RE = re.compile(r"(Bearer\s+)[^\s\"']+|(sk-[A-Za-z0-9_\-]{12,})", re.IGNORECASE)
_OAUTH_URL_RE = re.compile(r"https://[^\s<>\"']+")
_DEVICE_CODE_RE = re.compile(
    r"(?:user[\s_-]*code|enter(?:\s+the)?\s+code|verification[\s_-]*code|code)\s*[:=\-]?\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b",
    re.IGNORECASE,
)
_DEVICE_CODE_ALT_RE = re.compile(r"\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b")
_SAVED_FILE_RE = re.compile(r"(?:Authentication saved to|Saving credentials to)\s+(.+)$", re.IGNORECASE)


def _sanitize_log_line(line: str) -> str:
    def _repl(match: re.Match[str]) -> str:
        if match.group(1):
            return match.group(1) + "[REDACTED]"
        return "[REDACTED_KEY]"
    return _SECRET_SANITIZE_RE.sub(_repl, (line or "").strip())


def _mask_secret(val: str) -> str:
    s = (val or "").strip()
    if not s:
        return ""
    if len(s) <= 10:
        return "••••••"
    return f"{s[:4]}••••••{s[-4:]}"


def _default_agent_name(agent_id: str) -> str:
    if re.fullmatch(r"(?=.*\d)[0-9a-f]{8,}(-[0-9a-f]+)*", agent_id, re.IGNORECASE):
        return f"Subagent {agent_id[:4]}"
    return agent_id.replace("-", " ").title()


def _update_dotenv_file(
    updates: dict[str, str],
    clear_keys: list[str],
    path: Path = ENV_FILE,
) -> dict[str, Any]:
    clean_updates: dict[str, str] = {}
    for k, v in (updates or {}).items():
        key = str(k or "").strip()
        if not _is_allowed_env_key(key):
            continue
        val = str(v or "").strip()
        if val and len(val.splitlines()) == 1 and not _has_control_chars(val):
            clean_updates[key] = val

    clean_clears = {
        str(k or "").strip()
        for k in (clear_keys or [])
        if _is_allowed_env_key(str(k or "").strip())
    }
    clean_clears -= set(clean_updates.keys())

    if not clean_updates and not clean_clears:
        return {"updated": [], "cleared": []}

    with _ENV_LOCK:
        existing_lines: list[str] = []
        if path.is_file():
            try:
                existing_lines = path.read_text(encoding="utf-8-sig", errors="replace").splitlines()
            except OSError:
                existing_lines = []

        seen_updates: set[str] = set()
        new_lines: list[str] = []
        for raw_line in existing_lines:
            stripped = raw_line.strip()
            line_key: str | None = None
            if stripped and not stripped.startswith("#"):
                candidate = stripped[7:].strip() if stripped.startswith("export ") else stripped
                if "=" in candidate:
                    k_part = candidate.split("=", 1)[0].strip()
                    if re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", k_part):
                        line_key = k_part
            if line_key and line_key in clean_updates:
                new_lines.append(f"{line_key}={clean_updates[line_key]}")
                seen_updates.add(line_key)
            elif line_key and line_key in clean_clears:
                new_lines.append(f"{line_key}=")
            else:
                new_lines.append(raw_line)

        for key, val in clean_updates.items():
            if key not in seen_updates:
                new_lines.append(f"{key}={val}")

        content = "\n".join(new_lines).rstrip("\n") + "\n"
        tmp_path = path.parent / f"{path.name}.{os.getpid()}.tmp"
        tmp_path.write_text(content, encoding="utf-8", newline="\n")
        os.replace(tmp_path, path)

        for key, val in clean_updates.items():
            os.environ[key] = val
            _DOTENV_LOADED_KEYS.add(key)
        for key in clean_clears:
            os.environ.pop(key, None)
            _DOTENV_LOADED_KEYS.discard(key)

    load_dotenv(path)
    return {"updated": sorted(clean_updates.keys()), "cleared": sorted(clean_clears)}


def _infer_oauth_provider_from_meta(filename: str, data: dict[str, Any]) -> str:
    raw_type = str(data.get("type") or data.get("provider") or "").strip().lower()
    stem = Path(filename).stem.lower()
    combined = f"{raw_type} {stem}"
    if "claude" in combined or "anthropic" in combined:
        return "claude"
    if "codex" in combined or "openai" in combined or "chatgpt" in combined:
        return "codex"
    if "antigravity" in combined:
        return "antigravity"
    if "google" in combined or "ultra" in combined or "gemini" in combined:
        return "google_ultra"
    if "copilot" in combined or "github" in combined:
        return "copilot"
    if "kimi" in combined:
        return "kimi"
    if "xai" in combined or "grok" in combined:
        return "xai"
    if "devin" in combined:
        return "devin"
    if "meta" in combined:
        return "meta"
    return raw_type or "other"


_META_FILE_LOCK = threading.Lock()


def _atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
    try:
        tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", errors="replace")
        os.replace(tmp_path, path)
    finally:
        tmp_path.unlink(missing_ok=True)


def _load_account_labels() -> dict[str, str]:
    with _META_FILE_LOCK:
        if not ACCOUNT_LABELS_FILE.is_file():
            return {}
        try:
            raw = json.loads(ACCOUNT_LABELS_FILE.read_text(encoding="utf-8", errors="replace"))
            if isinstance(raw, dict):
                return {str(k): str(v).strip() for k, v in raw.items() if str(v).strip()}
        except (OSError, ValueError, json.JSONDecodeError):
            pass
    return {}


def _save_account_label(filename: str, label: str) -> None:
    clean_file = str(filename or "").strip()
    clean_label = str(label or "").strip()[:80]
    if not clean_file:
        return
    with _META_FILE_LOCK:
        data: dict[str, str] = {}
        if ACCOUNT_LABELS_FILE.is_file():
            try:
                raw = json.loads(ACCOUNT_LABELS_FILE.read_text(encoding="utf-8", errors="replace"))
                if isinstance(raw, dict):
                    data = {str(k): str(v).strip() for k, v in raw.items() if str(v).strip()}
            except (OSError, ValueError, json.JSONDecodeError):
                data = {}
        if clean_label:
            data[clean_file] = clean_label
        else:
            data.pop(clean_file, None)
        _atomic_write_json(ACCOUNT_LABELS_FILE, data)


def _delete_account_label(filename: str) -> None:
    _save_account_label(filename, "")


def _load_custom_api_providers() -> dict[str, Any]:
    with _META_FILE_LOCK:
        if not CUSTOM_API_PROVIDERS_FILE.is_file():
            return {"entries": [], "builtin_labels": {}}
        try:
            raw = json.loads(CUSTOM_API_PROVIDERS_FILE.read_text(encoding="utf-8", errors="replace"))
            if isinstance(raw, dict):
                entries = raw.get("entries") if isinstance(raw.get("entries"), list) else []
                bl = raw.get("builtin_labels") if isinstance(raw.get("builtin_labels"), dict) else {}
                return {"entries": entries, "builtin_labels": bl}
        except (OSError, ValueError, json.JSONDecodeError):
            pass
    return {"entries": [], "builtin_labels": {}}


def _save_custom_api_providers(data: dict[str, Any]) -> None:
    with _META_FILE_LOCK:
        _atomic_write_json(CUSTOM_API_PROVIDERS_FILE, {
            "entries": list(data.get("entries") or []),
            "builtin_labels": dict(data.get("builtin_labels") or {}),
        })


def _endpoint_changed(old_url: str, new_url: str) -> bool:
    old = urlparse(old_url)
    new = urlparse(new_url)
    if old.netloc.lower() != new.netloc.lower():
        return True
    return old.scheme.lower() == "https" and new.scheme.lower() != "https"


def _cliproxy_auth_dirs() -> list[Path]:
    return [
        BASE_DIR / ".auth" / "cliproxy",
        BASE_DIR / "configs" / ".auth" / "cliproxy",
    ]


_ACCOUNT_PREFIX_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,31}$")
_DATED_CLAUDE_RE = re.compile(r"^(?:[^/]+/)?claude-.*-202\d{5}$", re.IGNORECASE)


def _ensure_account_prefix(fpath: Path, meta: dict[str, Any]) -> str:
    import hashlib

    existing = str(meta.get("prefix") or "").strip().lower()
    if _ACCOUNT_PREFIX_RE.match(existing):
        return existing

    stem = fpath.stem.lower()
    m = re.match(r"^(?:claude|codex|antigravity|google|copilot|kimi|xai|devin|meta)-([0-9a-f]{6,12})\b", stem)
    if m:
        prefix = f"acct-{m.group(1)}"
    else:
        prefix = f"acct-{hashlib.sha1(fpath.name.encode('utf-8')).hexdigest()[:8]}"

    if not meta:
        return prefix
    updated = dict(meta)
    updated["prefix"] = prefix
    try:
        _atomic_write_json(fpath, updated)
    except OSError:
        pass
    return prefix


def _load_routing_config() -> dict[str, str]:
    defaults = {
        "primary": "",
        "think": "",
        "background": "",
        "fallback1": "",
        "fallback2": "",
        "fallback3": "",
        "claude_app_mode": "",
    }
    with _META_FILE_LOCK:
        if ROUTING_CONFIG_FILE.is_file():
            try:
                raw = json.loads(ROUTING_CONFIG_FILE.read_text(encoding="utf-8", errors="replace"))
                if isinstance(raw, dict):
                    for k in defaults:
                        v = raw.get(k)
                        if isinstance(v, str):
                            defaults[k] = v.strip()
                    return defaults
            except (OSError, ValueError, json.JSONDecodeError):
                pass
    appdata = os.environ.get("APPDATA", "")
    if appdata:
        db_path = Path(appdata) / "claude-code-router" / "config.sqlite"
        if db_path.is_file():
            try:
                con = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True, timeout=1.5)
                row = con.execute("SELECT value_json FROM app_config WHERE key = 'default'").fetchone()
                con.close()
                if row:
                    cfg = json.loads(row[0])
                    r = cfg.get("Router") or {}
                    defaults["primary"] = str(r.get("default") or "").strip()
                    defaults["think"] = str(r.get("think") or "").strip()
                    defaults["background"] = str(r.get("background") or "").strip()
                    fb = (r.get("fallback") or {}).get("models") or []
                    if isinstance(fb, list):
                        if len(fb) > 0:
                            defaults["fallback1"] = str(fb[0] or "").strip()
                        if len(fb) > 1:
                            defaults["fallback2"] = str(fb[1] or "").strip()
                        if len(fb) > 2:
                            defaults["fallback3"] = str(fb[2] or "").strip()
            except Exception:
                pass
    return defaults


def _save_routing_config(cfg: dict[str, Any]) -> dict[str, str]:
    keys = ("primary", "think", "background", "fallback1", "fallback2", "fallback3", "claude_app_mode")
    with _META_FILE_LOCK:
        existing: dict[str, Any] = {}
        if ROUTING_CONFIG_FILE.is_file():
            try:
                raw = json.loads(ROUTING_CONFIG_FILE.read_text(encoding="utf-8", errors="replace"))
                if isinstance(raw, dict):
                    existing = raw
            except (OSError, ValueError, json.JSONDecodeError):
                existing = {}
        cleaned: dict[str, str] = {}
        for k in keys:
            if k in cfg:
                cleaned[k] = str(cfg.get(k) or "").strip()
            else:
                cleaned[k] = str(existing.get(k) or "").strip()
        if cleaned["claude_app_mode"] not in ("", "native", "ccr_3p"):
            cleaned["claude_app_mode"] = ""
        _atomic_write_json(ROUTING_CONFIG_FILE, cleaned)
    return cleaned


_CCR_CLAUDE_APP_CONFIG_ID = "8f69f2f1-3275-4ad8-9317-4aa7e972f311"
_CCR_SETTINGS_ENV_KEYS = (
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_API_BASE_URL",
    "CLAUDE_AGENT_API_BASE_URL",
    "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY",
    "CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT",
)


def _get_ccr_gateway_api_key() -> str:
    appdata = os.environ.get("APPDATA", "")
    if appdata:
        db_path = Path(appdata) / "claude-code-router" / "config.sqlite"
        if db_path.is_file():
            try:
                con = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True, timeout=1.5)
                row = con.execute(
                    "SELECT encrypted_key FROM api_keys WHERE id = 'local-gateway' LIMIT 1"
                ).fetchone()
                if not row or not str(row[0] or "").strip():
                    row = con.execute(
                        "SELECT encrypted_key FROM api_keys WHERE encryption = 'plain' LIMIT 1"
                    ).fetchone()
                con.close()
                if row and str(row[0] or "").strip():
                    return str(row[0]).strip()
            except Exception:
                pass
    return os.environ.get("CCR_API_KEY", "").strip()


def _is_claude_desktop_running() -> bool:
    if os.name != "nt":
        return False
    try:
        proc = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq Claude.exe", "/NH"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=2.0,
            creationflags=NO_WINDOW,
        )
        return "claude.exe" in (proc.stdout or "").lower()
    except Exception:
        return False


def get_claude_app_mode_status() -> dict[str, Any]:
    ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")
    localappdata = os.environ.get("LOCALAPPDATA", "")
    claude_desktop_3p = False
    if localappdata:
        desk_cfg = Path(localappdata) / "Claude-3p" / "claude_desktop_config.json"
        if desk_cfg.is_file():
            try:
                data = json.loads(desk_cfg.read_text(encoding="utf-8", errors="replace"))
                if isinstance(data, dict) and data.get("deploymentMode") == "3p":
                    claude_desktop_3p = True
            except Exception:
                pass

    claude_cli_ccr = False
    settings_path = Path.home() / ".claude" / "settings.json"
    if settings_path.is_file():
        try:
            sdata = json.loads(settings_path.read_text(encoding="utf-8", errors="replace"))
            if isinstance(sdata, dict):
                env_map = sdata.get("env")
                if isinstance(env_map, dict):
                    base_url = str(env_map.get("ANTHROPIC_BASE_URL") or "").lower()
                    if f"127.0.0.1:{ccr_port}" in base_url or f"localhost:{ccr_port}" in base_url:
                        claude_cli_ccr = True
                helper = str(sdata.get("apiKeyHelper") or "").lower()
                if "claude-code-router" in helper or "ccr-claude-code-api-key" in helper:
                    claude_cli_ccr = True
        except Exception:
            pass

    return {
        "mode": "ccr_3p" if (claude_desktop_3p or claude_cli_ccr) else "native",
        "claude_desktop_3p": claude_desktop_3p,
        "claude_cli_ccr": claude_cli_ccr,
        "claude_desktop_running": _is_claude_desktop_running(),
    }


def _points_at_ccr(url: Any) -> bool:
    ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")
    try:
        parsed = urlparse(str(url or "").strip())
        return parsed.hostname in ("127.0.0.1", "localhost", "::1") and parsed.port == ccr_port
    except ValueError:
        return False


def _strip_ccr_from_claude_settings_dict(data: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    changed = False
    helper = data.get("apiKeyHelper")
    if isinstance(helper, str):
        hl = helper.lower()
        if "claude-code-router" in hl or "ccr-claude-code-api-key" in hl:
            data.pop("apiKeyHelper", None)
            changed = True
    env_map = data.get("env")
    if isinstance(env_map, dict):
        foreign_base = False
        for k in _CCR_SETTINGS_ENV_KEYS:
            if not k.endswith("_BASE_URL") or k not in env_map:
                continue
            if _points_at_ccr(env_map[k]):
                env_map.pop(k, None)
                changed = True
            else:
                foreign_base = True
        if changed and not foreign_base:
            for k in _CCR_SETTINGS_ENV_KEYS:
                if k.startswith("CLAUDE_CODE_") and k in env_map:
                    env_map.pop(k, None)
            for k in ("NO_PROXY", "no_proxy"):
                if str(env_map.get(k) or "").strip() == "127.0.0.1,localhost,::1":
                    env_map.pop(k, None)
        if changed and not env_map:
            data.pop("env", None)
    return data, changed


def _clean_claude_settings_to_native() -> None:
    settings_path = Path.home() / ".claude" / "settings.json"
    if not settings_path.is_file():
        return
    try:
        raw = json.loads(settings_path.read_text(encoding="utf-8", errors="replace"))
        if isinstance(raw, dict):
            cleaned_settings, changed = _strip_ccr_from_claude_settings_dict(dict(raw))
            if changed:
                _atomic_write_json(settings_path, cleaned_settings)
    except Exception:
        pass


def _disable_claude_desktop_3p_files() -> None:
    localappdata = os.environ.get("LOCALAPPDATA", "")
    if localappdata:
        desk_cfg = Path(localappdata) / "Claude-3p" / "claude_desktop_config.json"
        if desk_cfg.is_file():
            try:
                data = json.loads(desk_cfg.read_text(encoding="utf-8", errors="replace"))
                if isinstance(data, dict) and data.get("deploymentMode") == "3p":
                    data.pop("deploymentMode", None)
                    _atomic_write_json(desk_cfg, data)
            except Exception:
                pass

        meta_path = Path(localappdata) / "Claude-3p" / "configLibrary" / "_meta.json"
        if meta_path.is_file():
            try:
                mdata = json.loads(meta_path.read_text(encoding="utf-8", errors="replace"))
                if isinstance(mdata, dict) and mdata.get("appliedId") == _CCR_CLAUDE_APP_CONFIG_ID:
                    mdata.pop("appliedId", None)
                    _atomic_write_json(meta_path, mdata)
            except Exception:
                pass

    appdata = os.environ.get("APPDATA", "")
    if appdata:
        ccr_dir = Path(appdata) / "claude-code-router"
        backup_path = ccr_dir / "claude-app-gateway-backup.json"
        if backup_path.is_file():
            try:
                backup_path.unlink()
            except OSError:
                pass

        takeover_path = ccr_dir / "global-profile-takeover.json"
        if takeover_path.is_file():
            try:
                tdata = json.loads(takeover_path.read_text(encoding="utf-8", errors="replace"))
                if isinstance(tdata, dict) and isinstance(tdata.get("profiles"), list):
                    kept = [
                        p for p in tdata["profiles"]
                        if not (isinstance(p, dict) and p.get("agent") == "claude-code")
                    ]
                    if kept:
                        tdata["profiles"] = kept
                        _atomic_write_json(takeover_path, tdata)
                    else:
                        takeover_path.unlink()
            except Exception:
                pass


def set_claude_app_mode(mode: str) -> dict[str, Any]:
    norm = str(mode or "").strip().lower()
    if norm not in ("native", "ccr_3p"):
        return {"ok": False, "error": f"Invalid mode: {mode}"}

    cfg = _load_routing_config()
    cfg["claude_app_mode"] = norm
    _save_routing_config(cfg)

    if norm == "native":
        _clean_claude_settings_to_native()
        _disable_claude_desktop_3p_files()

    sync_res = _sync_and_reload_ccr()

    if norm == "native":
        _clean_claude_settings_to_native()
        _disable_claude_desktop_3p_files()

    return {
        "ok": True,
        "claude_app_mode": get_claude_app_mode_status(),
        "sync": sync_res,
        "catalog": build_models_catalog(),
    }


def _model_matches_oauth_provider(model_id: str, provider: str) -> bool:
    low = model_id.lower()
    if provider == "claude":
        return "claude" in low
    if provider == "codex":
        return any(tok in low for tok in ("gpt", "codex", "o1", "o3", "o4"))
    if provider in ("google_ultra", "antigravity"):
        return any(tok in low for tok in ("gemini", "gemma"))
    if provider == "xai":
        return "grok" in low
    if provider == "kimi":
        return "kimi" in low or "moonshot" in low
    return True


def build_models_catalog() -> dict[str, Any]:
    load_dotenv()
    accounts = _list_cliproxy_oauth_accounts()
    raw_live = _fetch_cliproxy_live_models()
    unprefixed_live = [m for m in raw_live if "/" not in m]

    has_nondated_claude = any(
        "claude" in m.lower() and not _DATED_CLAUDE_RE.match(m)
        for m in unprefixed_live
    )
    filtered_live = [
        m for m in unprefixed_live
        if not (has_nondated_claude and _DATED_CLAUDE_RE.match(m))
    ]

    groups: list[dict[str, Any]] = []
    by_route: dict[str, dict[str, Any]] = {}

    provider_counts: dict[str, int] = {}
    for acc in accounts:
        pid = str(acc.get("provider") or "").lower()
        provider_counts[pid] = provider_counts.get(pid, 0) + 1
        prefix = str(acc.get("prefix") or "").strip()
        if not prefix:
            continue
        display = str(acc.get("display_name") or acc.get("account_email") or acc.get("filename") or prefix)
        email = str(acc.get("account_email") or "").strip()
        p_label = str(acc.get("provider_label") or pid.title())
        extra = f" ({email})" if email and email != display else ""
        group_label = f"{p_label} · {display}{extra}"
        matched = [m for m in filtered_live if _model_matches_oauth_provider(m, pid)]
        if not matched:
            continue
        options = []
        for m in matched:
            route = f"cliproxy,{prefix}/{m}"
            opt = {
                "route": route,
                "model": m,
                "provider": group_label,
                "label": f"{m} ({group_label})",
                "account_filename": acc.get("filename", ""),
                "account_prefix": prefix,
            }
            options.append(opt)
            by_route[route] = opt
        groups.append({
            "group_id": f"acct:{prefix}",
            "label": group_label,
            "kind": "account",
            "options": options,
        })

    for spec in OAUTH_PROVIDERS:
        pid = spec["id"]
        cnt = provider_counts.get(pid, 0)
        if cnt == 0:
            continue
        matched = [m for m in filtered_live if _model_matches_oauth_provider(m, pid)]
        if not matched:
            continue
        short_lbl = spec.get("short_label", spec["label"])
        pool_label = f"{short_lbl} Pool (Round-Robin · {cnt} account{'' if cnt == 1 else 's'})"
        options = []
        for m in matched:
            route = f"cliproxy,{m}"
            opt = {
                "route": route,
                "model": m,
                "provider": f"{short_lbl} Pool",
                "label": f"{m} ({short_lbl} Pool)",
            }
            options.append(opt)
            by_route[route] = opt
        groups.append({
            "group_id": f"pool:{pid}",
            "label": pool_label,
            "kind": "pool",
            "options": options,
        })

    ccr_cfg_path = BASE_DIR / "configs" / "ccr-config.json"
    ccr_providers: list[dict[str, Any]] = []
    if ccr_cfg_path.is_file():
        try:
            ccr_providers = (json.loads(ccr_cfg_path.read_text(encoding="utf-8", errors="replace")) or {}).get("Providers") or []
        except Exception:
            ccr_providers = []
    ccr_models_by_name = {
        str(p.get("name") or "").strip(): list(p.get("models") or [])
        for p in ccr_providers
        if isinstance(p, dict)
    }

    settings_meta = get_settings_providers_payload()
    for api in (settings_meta.get("configured_apis") or []):
        pid = str(api.get("provider_id") or "").strip()
        if api.get("builtin"):
            ccr_name = pid
        else:
            store_entries = (_load_custom_api_providers().get("entries") or [])
            matched_entry = next((e for e in store_entries if isinstance(e, dict) and e.get("id") == api.get("entry_id")), None)
            ccr_name = str((matched_entry or {}).get("name") or pid).strip()
        models = list(api.get("models") or []) or ccr_models_by_name.get(ccr_name, [])
        if ccr_name in ccr_models_by_name and api.get("builtin"):
            seen_m = set(models)
            for cm in ccr_models_by_name[ccr_name]:
                if cm not in seen_m:
                    models.append(cm)
                    seen_m.add(cm)
        if not models:
            continue
        disp = str(api.get("custom_label") or api.get("label") or pid)
        api_pricing = str(api.get("pricing") or "custom")
        api_pricing_label = str(api.get("pricing_label") or "Custom")
        group_label = f"{disp} (API · {api_pricing_label})"
        options = []
        for m in models:
            route = f"{ccr_name},{m}"
            if str(m).endswith(":free"):
                m_pricing, m_pricing_label = "free", "Free"
            elif api_pricing == "freemium":
                m_pricing, m_pricing_label = "paid", "Paid"
            else:
                m_pricing, m_pricing_label = api_pricing, api_pricing_label
            opt = {
                "route": route,
                "model": m,
                "provider": disp,
                "label": f"{m} ({disp})",
                "pricing": m_pricing,
                "pricing_label": m_pricing_label,
            }
            options.append(opt)
            by_route[route] = opt
        groups.append({
            "group_id": f"api:{api.get('entry_id') or pid}",
            "label": group_label,
            "kind": "api",
            "pricing": api_pricing,
            "pricing_label": api_pricing_label,
            "options": options,
        })

    return {
        "ok": True,
        "groups": groups,
        "by_route": by_route,
        "routing": _load_routing_config(),
        "claude_app_mode": get_claude_app_mode_status(),
    }


def _list_cliproxy_oauth_accounts() -> list[dict[str, Any]]:
    labels = _load_account_labels()
    accounts: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for auth_dir in _cliproxy_auth_dirs():
        if not auth_dir.is_dir():
            continue
        try:
            files = sorted(auth_dir.glob("*.json"), key=lambda p: p.name.lower())
        except OSError:
            continue
        for fpath in files:
            if not fpath.is_file() or fpath.name in seen_names:
                continue
            seen_names.add(fpath.name)
            meta: dict[str, Any] = {}
            try:
                parsed = json.loads(fpath.read_text(encoding="utf-8-sig"))
                if isinstance(parsed, dict):
                    meta = parsed
            except (OSError, ValueError, json.JSONDecodeError):
                meta = {}
            prefix = _ensure_account_prefix(fpath, meta)
            provider = _infer_oauth_provider_from_meta(fpath.name, meta)
            account_email = ""
            for field in ("email", "account_email", "user", "account_id", "username", "login"):
                v = meta.get(field)
                if isinstance(v, str) and v.strip():
                    account_email = v.strip()
                    break
            custom_name = labels.get(fpath.name, "")
            display_name = custom_name or account_email or fpath.stem
            spec = _OAUTH_PROVIDER_MAP.get(provider)
            try:
                st = fpath.stat()
                modified_at = datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
                size = int(st.st_size)
            except OSError:
                modified_at = ""
                size = 0
            accounts.append({
                "filename": fpath.name,
                "provider": provider,
                "provider_label": spec["short_label"] if spec else provider.title(),
                "switch_mode": spec.get("switch_mode", "browser") if spec else "browser",
                "prefix": prefix,
                "custom_name": custom_name,
                "account_email": account_email,
                "display_name": display_name,
                "label": display_name,
                "modified_at": modified_at,
                "size": size,
            })
    return accounts


def _delete_cliproxy_oauth_account(filename: str) -> tuple[bool, str]:
    clean = str(filename or "").strip()
    if (
        not clean
        or "/" in clean
        or "\\" in clean
        or ".." in clean
        or not clean.lower().endswith(".json")
    ):
        return False, "Invalid account filename."
    removed = False
    for auth_dir in _cliproxy_auth_dirs():
        if not auth_dir.is_dir():
            continue
        try:
            root_resolved = auth_dir.resolve()
            candidate = (auth_dir / clean).resolve()
            if candidate.parent != root_resolved:
                return False, "Forbidden path."
            if candidate.is_file():
                candidate.unlink()
                removed = True
        except OSError as exc:
            return False, f"Failed to remove account file: {exc}"
    if not removed:
        return False, f"Account file not found: {clean}"
    _delete_account_label(clean)
    return True, f"Disconnected {clean}"


def _fetch_cliproxy_live_models() -> list[str]:
    import urllib.error
    import urllib.request

    load_dotenv()
    port = int(os.environ.get("CLIPROXY_PORT", "8317") or "8317")
    key = (os.environ.get("CLIPROXY_API_KEY") or "cliproxy-local-key").strip() or "cliproxy-local-key"
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/models",
        headers={"Authorization": f"Bearer {key}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
        data = payload.get("data") if isinstance(payload, dict) else None
        if isinstance(data, list):
            seen: set[str] = set()
            ids: list[str] = []
            for item in data:
                if isinstance(item, dict) and item.get("id"):
                    mid = str(item["id"]).strip()
                    if mid and mid not in seen:
                        seen.add(mid)
                        ids.append(mid)
            return ids
    except (OSError, ValueError, urllib.error.URLError):
        pass
    return []


def _find_ccr_cmd() -> str | None:
    found = shutil.which("ccr.cmd")
    if found:
        return found
    if os.name == "nt":
        appdata = os.environ.get("APPDATA")
        if appdata:
            cand = Path(appdata) / "npm" / "ccr.cmd"
            if cand.is_file():
                return str(cand)
    alt = shutil.which("ccr")
    return alt


def _ccr_db_path() -> Path | None:
    appdata = os.environ.get("APPDATA", "")
    return Path(appdata) / "claude-code-router" / "config.sqlite" if appdata else None


def _ps_quote(value: str) -> str:
    return "'" + re.sub("(['\u2018\u2019\u201a\u201b])", r"\1\1", value) + "'"


def _run_ccr_sync() -> tuple[bool, str]:
    sync_script = BASE_DIR / "scripts" / "sync-ccr-config.py"
    if not sync_script.is_file():
        return False, "CCR sync script is missing."
    try:
        proc = subprocess.run(
            [_python_bin(), str(sync_script)],
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
            creationflags=NO_WINDOW,
        )
    except Exception as exc:
        return False, f"sync error: {exc}"
    output = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()
    if proc.returncode != 0:
        return False, output or f"CCR sync exited with code {proc.returncode}."
    if "[ccr-sync] Synced" not in (proc.stdout or ""):
        return False, output or "CCR configuration database is not ready; nothing was synced."
    return True, output


def _stop_ccr(ccr_cmd: str, ccr_port: int) -> None:
    subprocess.run(
        ["cmd.exe", "/c", ccr_cmd, "stop"] if os.name == "nt" else [ccr_cmd, "stop"],
        cwd=str(BASE_DIR),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=10,
        creationflags=NO_WINDOW,
    )
    stop_deadline = time.monotonic() + 4.0
    while time.monotonic() < stop_deadline:
        if not check_tcp_port("127.0.0.1", ccr_port, timeout=0.25):
            return
        time.sleep(0.25)

    appdata = os.environ.get("APPDATA", "")
    svc_path = Path(appdata) / "claude-code-router" / "service.json" if appdata else None
    svc_pid = 0
    if svc_path and svc_path.is_file():
        try:
            svc = json.loads(svc_path.read_text(encoding="utf-8", errors="replace"))
            if isinstance(svc, dict) and isinstance(svc.get("pid"), int) and svc["pid"] > 0:
                svc_pid = svc["pid"]
        except Exception:
            svc_pid = 0
    if svc_pid <= 0:
        return
    try:
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(svc_pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=6,
                creationflags=NO_WINDOW,
            )
        else:
            os.kill(svc_pid, signal.SIGTERM)
    except Exception:
        pass
    kill_deadline = time.monotonic() + 3.0
    while time.monotonic() < kill_deadline:
        if not check_tcp_port("127.0.0.1", ccr_port, timeout=0.25):
            return
        time.sleep(0.25)


def _start_ccr(ccr_cmd: str, ccr_port: int) -> bool:
    import urllib.error
    import urllib.request

    launched_detached = False
    if os.name == "nt":
        command_line = f'cmd.exe /c "{ccr_cmd}" start'
        ps_cmd = (
            "Invoke-CimMethod -ClassName Win32_Process -MethodName Create "
            f"-Arguments @{{ CommandLine = {_ps_quote(command_line)}; "
            f"CurrentDirectory = {_ps_quote(str(BASE_DIR))} }} | Out-Null"
        )
        try:
            proc_ps = subprocess.run(
                ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd],
                cwd=str(BASE_DIR),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=8,
                creationflags=NO_WINDOW,
            )
            launched_detached = (proc_ps.returncode == 0)
        except Exception:
            launched_detached = False
    if not launched_detached:
        flags = NO_WINDOW | (getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) if os.name == "nt" else 0)
        subprocess.Popen(
            ["cmd.exe", "/c", ccr_cmd, "start"] if os.name == "nt" else [ccr_cmd, "start"],
            cwd=str(BASE_DIR),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
        )

    deadline = time.monotonic() + 12.0
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{ccr_port}/health", timeout=1.5) as resp:
                if resp.status == 200:
                    payload = json.loads(resp.read().decode("utf-8", errors="replace"))
                    if payload.get("status") == "running":
                        return True
        except (OSError, ValueError, urllib.error.URLError):
            pass
        time.sleep(0.35)
    return False


def _sync_and_reload_ccr() -> dict[str, Any]:
    ccr_cmd = _find_ccr_cmd()
    ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")
    db_path = _ccr_db_path()
    errors: list[str] = []
    sync_ok = False
    sync_output = ""
    ccr_restarted = False

    first_run = bool(ccr_cmd and db_path and not db_path.exists())
    if first_run:
        try:
            _start_ccr(ccr_cmd, ccr_port)
        except Exception as exc:
            errors.append(f"CCR first start failed: {exc}")

    attempts = 10 if first_run else 1
    for attempt in range(attempts):
        sync_ok, sync_output = _run_ccr_sync()
        if sync_ok or attempt == attempts - 1:
            break
        time.sleep(0.5)
    if not sync_ok:
        errors.append(sync_output[-300:])

    if ccr_cmd:
        try:
            _stop_ccr(ccr_cmd, ccr_port)
            ccr_restarted = _start_ccr(ccr_cmd, ccr_port)
            if not ccr_restarted:
                errors.append("CCR did not report a running state after restart.")
        except Exception as exc:
            errors.append(f"CCR restart failed: {exc}")
    else:
        errors.append("CCR command was not found.")

    try:
        STATE.refresh_pool()
    except Exception:
        pass
    _invalidate_usage_cache()

    result: dict[str, Any] = {
        "ok": not errors,
        "sync_output": sync_output[-600:],
        "ccr_restarted": ccr_restarted,
    }
    if errors:
        result["error"] = " ".join(errors)
        applog.error("ccr", result["error"])
    return result


class OAuthLoginManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None
        self._cancelled = False
        self._job: dict[str, Any] = {"status": "idle"}

    def _build_flags(self, provider: str, mode: str) -> tuple[bool, list[str] | str]:
        spec = _OAUTH_PROVIDER_MAP.get(provider)
        if not spec:
            return False, f"Unknown OAuth provider: {provider}"
        modes = spec.get("modes") or []
        if mode not in modes:
            return False, f"Unsupported login mode '{mode}' for provider '{provider}'"
        if mode == "device":
            return True, [str(spec["device_flag"])]
        flags = [str(spec["flag"])]
        if mode == "no_browser":
            flags.append("-no-browser")
        return True, flags

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                **self._job,
                "logs": list(self._job.get("logs", [])),
            }

    def cancel(self) -> dict[str, Any]:
        with self._lock:
            self._cancelled = True
            proc = self._proc
            self._proc = None
            if self._job.get("status") in ("starting", "waiting"):
                self._job["status"] = "cancelled"
                self._job["finished_at"] = utc_now_iso()
                self._job["error"] = "Cancelled by user."
            snap = {**self._job, "logs": list(self._job.get("logs", []))}
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except subprocess.TimeoutExpired:
                try:
                    proc.kill()
                except OSError:
                    pass
            except OSError:
                pass
        return snap

    def _snapshot_token_mtimes(self) -> dict[str, float]:
        snap: dict[str, float] = {}
        for auth_dir in _cliproxy_auth_dirs():
            if not auth_dir.is_dir():
                continue
            try:
                for p in auth_dir.glob("*.json"):
                    try:
                        snap[p.name] = p.stat().st_mtime
                    except OSError:
                        pass
            except OSError:
                pass
        return snap

    def start(self, provider: str, mode: str, account_name: str = "") -> tuple[bool, dict[str, Any]]:
        clean_provider = str(provider or "").strip().lower()
        clean_mode = str(mode or "").strip().lower()
        clean_name = str(account_name or "").strip()[:80]
        ok, flags_or_err = self._build_flags(clean_provider, clean_mode)
        if not ok:
            return False, {"ok": False, "error": str(flags_or_err)}
        flags = list(flags_or_err)

        proxy_exe = BASE_DIR / "bin" / "cliproxyapi.exe"
        proxy_cfg = BASE_DIR / "configs" / "cliproxy-config.yaml"
        if not proxy_exe.is_file() or not proxy_cfg.is_file():
            return False, {"ok": False, "error": "CLIProxyAPI binary or config missing."}

        self.cancel()
        before_mtimes = self._snapshot_token_mtimes()

        cmd = [str(proxy_exe), "-config", str(proxy_cfg), *flags]
        spec = _OAUTH_PROVIDER_MAP[clean_provider]
        job_id = f"oauth-{short_id(8)}"
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(BASE_DIR),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                creationflags=NO_WINDOW,
            )
        except OSError as exc:
            return False, {"ok": False, "error": f"Failed to launch CLIProxyAPI: {exc}"}

        with self._lock:
            self._proc = proc
            self._cancelled = False
            self._job = {
                "job_id": job_id,
                "provider": clean_provider,
                "provider_label": spec["label"],
                "account_name": clean_name,
                "mode": clean_mode,
                "status": "waiting",
                "auth_url": "",
                "device_code": "",
                "saved_file": "",
                "error": "",
                "logs": [],
                "started_at": utc_now_iso(),
                "finished_at": "",
            }

        reader = threading.Thread(
            target=self._watch_process,
            args=(job_id, proc, before_mtimes, clean_name),
            name=f"oauth-login-{job_id}",
            daemon=True,
        )
        reader.start()

        deadline = time.monotonic() + 1.8
        while time.monotonic() < deadline:
            with self._lock:
                if self._job.get("job_id") != job_id:
                    break
                if self._job.get("auth_url") or self._job.get("device_code") or self._job.get("status") not in ("starting", "waiting"):
                    break
            time.sleep(0.1)

        return True, {"ok": True, "oauth_job": self.status()}

    def _watch_process(
        self,
        job_id: str,
        proc: subprocess.Popen[str],
        before_mtimes: dict[str, float],
        account_name: str,
    ) -> None:
        assert proc.stdout is not None
        try:
            for raw_line in proc.stdout:
                sanitized = _sanitize_log_line(raw_line)
                if not sanitized:
                    continue
                with self._lock:
                    if self._job.get("job_id") != job_id:
                        continue
                    logs = self._job.setdefault("logs", [])
                    logs.append(sanitized[:260])
                    if len(logs) > 12:
                        del logs[:-12]

                    for match in _OAUTH_URL_RE.finditer(raw_line):
                        url = match.group(0).rstrip(".,);")
                        low = url.lower()
                        if any(k in low for k in ("oauth", "authorize", "login", "device", "activate")):
                            if "example.com" not in low and len(url) >= len(self._job.get("auth_url") or ""):
                                self._job["auth_url"] = url

                    if not self._job.get("device_code"):
                        dc = _DEVICE_CODE_RE.search(raw_line) or (
                            _DEVICE_CODE_ALT_RE.search(raw_line)
                            if "code" in raw_line.lower()
                            else None
                        )
                        if dc:
                            self._job["device_code"] = dc.group(1).upper()

                    sm = _SAVED_FILE_RE.search(raw_line)
                    if sm:
                        self._job["saved_file"] = Path(sm.group(1).strip()).name
        except Exception:
            pass
        finally:
            rc = proc.wait()
            with self._lock:
                is_current = self._job.get("job_id") == job_id
                was_cancelled = self._cancelled
                saved_file = str(self._job.get("saved_file") or "").strip()
                if is_current:
                    self._proc = None
            if not is_current:
                return
            if was_cancelled:
                with self._lock:
                    self._job["status"] = "cancelled"
                    self._job["finished_at"] = utc_now_iso()
                return
            if rc == 0:
                if account_name:
                    target_file = saved_file
                    if not target_file:
                        after_mtimes = self._snapshot_token_mtimes()
                        changed = [
                            (mt, fn)
                            for fn, mt in after_mtimes.items()
                            if fn not in before_mtimes or mt > before_mtimes[fn]
                        ]
                        if changed:
                            changed.sort(reverse=True)
                            target_file = changed[0][1]
                    if target_file:
                        _save_account_label(target_file, account_name)
                        with self._lock:
                            self._job["saved_file"] = target_file
                sync_res = _sync_and_reload_ccr()
                with self._lock:
                    self._job["status"] = "success"
                    self._job["finished_at"] = utc_now_iso()
                    self._job["sync"] = sync_res
            else:
                with self._lock:
                    logs = self._job.get("logs") or []
                    self._job["status"] = "error"
                    self._job["finished_at"] = utc_now_iso()
                    self._job["error"] = logs[-1] if logs else f"CLIProxyAPI exited with code {rc}"


OAUTH_MANAGER = OAuthLoginManager()
atexit.register(OAUTH_MANAGER.cancel)


def get_settings_providers_payload() -> dict[str, Any]:
    load_dotenv()
    accounts = _list_cliproxy_oauth_accounts()
    by_provider: dict[str, list[dict[str, Any]]] = {}
    for acc in accounts:
        by_provider.setdefault(acc["provider"], []).append(acc)

    oauth_providers = []
    for spec in OAUTH_PROVIDERS:
        pid = spec["id"]
        oauth_providers.append({
            "id": pid,
            "label": spec["label"],
            "short_label": spec.get("short_label", spec["label"]),
            "description": spec["description"],
            "modes": list(spec["modes"]),
            "switch_mode": spec.get("switch_mode", spec["modes"][0]),
            "accounts": by_provider.get(pid, []),
        })

    custom_store = _load_custom_api_providers()
    builtin_labels = custom_store.get("builtin_labels") or {}
    custom_entries = custom_store.get("entries") or []

    configured_apis: list[dict[str, Any]] = []
    for spec in API_PROVIDER_CATALOG:
        if not spec.get("builtin"):
            continue
        pid = spec["id"]
        env_key = spec.get("env_key", "")
        url_env_key = spec.get("url_env_key", "")
        raw_val = os.environ.get(env_key, "") if env_key else ""
        raw_url = os.environ.get(url_env_key, "") if url_env_key else ""
        has_key = is_configured_value(raw_val)
        has_url = is_configured_value(raw_url)
        if spec.get("needs_url"):
            if not (has_url or has_key):
                continue
        elif not has_key:
            continue
        configured_apis.append({
            "entry_id": f"builtin:{pid}",
            "provider_id": pid,
            "label": spec["label"],
            "custom_label": str(builtin_labels.get(pid) or "").strip(),
            "env_key": env_key,
            "masked": _mask_secret(raw_val) if has_key else "",
            "base_url": raw_url.strip() if spec.get("needs_url") else spec.get("base_url", ""),
            "models": list(spec.get("models") or []),
            "builtin": True,
            "pricing": spec.get("pricing", "custom"),
            "pricing_label": spec.get("pricing_label", "Custom"),
        })

    for entry in custom_entries:
        if not isinstance(entry, dict):
            continue
        env_key = str(entry.get("env_key") or "").strip()
        raw_val = os.environ.get(env_key, "") if env_key else ""
        has_key = is_configured_value(raw_val)
        pid = str(entry.get("provider_id") or "custom").strip()
        cat_spec = _API_CATALOG_MAP.get(pid)
        configured_apis.append({
            "entry_id": str(entry.get("id") or ""),
            "provider_id": pid,
            "label": cat_spec["label"] if cat_spec else str(entry.get("name") or "Custom"),
            "custom_label": str(entry.get("label") or "").strip(),
            "env_key": env_key,
            "masked": _mask_secret(raw_val) if has_key else "",
            "base_url": str(entry.get("api_base_url") or "").strip(),
            "models": list(entry.get("models") or []),
            "builtin": False,
            "pricing": cat_spec.get("pricing", "custom") if cat_spec else "custom",
            "pricing_label": cat_spec.get("pricing_label", "Custom") if cat_spec else "Custom",
        })

    api_providers = []
    for spec in API_KEY_PROVIDERS:
        env_key = spec["env_key"]
        raw_val = os.environ.get(env_key, "")
        configured = is_configured_value(raw_val)
        is_secret = bool(spec.get("secret", True))
        api_providers.append({
            "env_key": env_key,
            "label": spec["label"],
            "hint": spec["hint"],
            "secret": is_secret,
            "configured": configured,
            "masked": (_mask_secret(raw_val) if is_secret else raw_val.strip()) if configured else "",
            "value": ("" if is_secret else raw_val.strip()),
        })

    return {
        "ok": True,
        "oauth_providers": oauth_providers,
        "accounts": accounts,
        "total_accounts": len(accounts),
        "api_catalog": [
            {
                "id": p["id"],
                "label": p["label"],
                "env_key": p.get("env_key", ""),
                "base_url": p.get("base_url", ""),
                "models": list(p.get("models") or []),
                "builtin": bool(p.get("builtin")),
                "needs_url": bool(p.get("needs_url")),
                "needs_models": bool(p.get("needs_models")),
                "is_custom": bool(p.get("is_custom")),
                "pricing": p.get("pricing", "custom"),
                "pricing_label": p.get("pricing_label", "Custom"),
            }
            for p in API_PROVIDER_CATALOG
        ],
        "configured_apis": configured_apis,
        "api_providers": api_providers,
        "oauth_job": OAUTH_MANAGER.status(),
        "live_cliproxy_models": _fetch_cliproxy_live_models(),
        "claude_app_mode": get_claude_app_mode_status(),
    }


_USAGE_CACHE_LOCK = threading.Lock()
_USAGE_CACHE_TS: float = 0.0
_USAGE_CACHE_DATA: dict[str, Any] | None = None
_USAGE_CACHE_TTL_S = 120.0


def _invalidate_usage_cache() -> None:
    global _USAGE_CACHE_TS, _USAGE_CACHE_DATA
    with _USAGE_CACHE_LOCK:
        _USAGE_CACHE_TS = 0.0
        _USAGE_CACHE_DATA = None


def _safe_pct(remaining: float, limit: float) -> float:
    if limit <= 0:
        return 0.0
    return max(0.0, min(100.0, round((remaining / limit) * 100.0, 1)))


def _query_ccr_local_usage() -> dict[str, dict[str, Any]]:
    appdata = os.environ.get("APPDATA", "")
    if not appdata:
        return {}
    db_path = Path(appdata) / "claude-code-router" / "usage.sqlite"
    if not db_path.is_file():
        return {}
    today_prefix = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    out: dict[str, dict[str, Any]] = {}
    con: sqlite3.Connection | None = None
    try:
        con = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True, timeout=2.0)
        cur = con.cursor()
        rows = cur.execute(
            "SELECT provider, created_at, total_tokens, cost_usd FROM usage_events"
        ).fetchall()
        for provider, created_at, total_tokens, cost_usd in rows:
            pkey = str(provider or "").strip().lower()
            if not pkey:
                continue
            bucket = out.setdefault(
                pkey,
                {
                    "today_requests": 0,
                    "today_tokens": 0,
                    "today_cost_usd": 0.0,
                    "total_requests": 0,
                    "total_tokens": 0,
                    "total_cost_usd": 0.0,
                },
            )
            toks = int(total_tokens or 0)
            cost = float(cost_usd or 0.0)
            bucket["total_requests"] += 1
            bucket["total_tokens"] += toks
            bucket["total_cost_usd"] += cost
            if str(created_at or "").startswith(today_prefix):
                bucket["today_requests"] += 1
                bucket["today_tokens"] += toks
                bucket["today_cost_usd"] += cost
        for bucket in out.values():
            bucket["today_cost_usd"] = round(bucket["today_cost_usd"], 6)
            bucket["total_cost_usd"] = round(bucket["total_cost_usd"], 6)
    except Exception:
        return out
    finally:
        if con is not None:
            try:
                con.close()
            except Exception:
                pass
    return out


def _find_oauth_token_file(filename: str) -> Path | None:
    clean = str(filename or "").strip()
    if not clean or "/" in clean or "\\" in clean or ".." in clean or not clean.lower().endswith(".json"):
        return None
    for auth_dir in _cliproxy_auth_dirs():
        cand = auth_dir / clean
        try:
            if cand.is_file() and cand.resolve().parent == auth_dir.resolve():
                return cand
        except OSError:
            continue
    return None


def _fetch_claude_account_usage(meta: dict[str, Any]) -> dict[str, Any]:
    import urllib.error
    import urllib.request

    tok = str(meta.get("access_token") or "").strip()
    if not tok and isinstance(meta.get("token"), dict):
        tok = str(meta["token"].get("access_token") or "").strip()
    tier = str(meta.get("rate_limit_tier") or meta.get("organization_type") or "").strip()
    if not tok:
        return {"status": "error", "tier": tier, "error": "Missing access_token", "meters": []}
    req = urllib.request.Request(
        "https://api.anthropic.com/api/oauth/usage",
        headers={
            "Authorization": f"Bearer {tok}",
            "anthropic-beta": "oauth-2025-04-20",
            "User-Agent": "claude-cli/2.1.354 (external, cli)",
            "Accept": "application/json",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        return {"status": "error", "tier": tier, "error": f"HTTP {exc.code}", "meters": []}
    except Exception as exc:
        return {"status": "error", "tier": tier, "error": _sanitize_log_line(str(exc))[:120], "meters": []}

    meters: list[dict[str, Any]] = []
    for key, label in (("five_hour", "5-hour limit"), ("seven_day", "7-day limit")):
        win = data.get(key)
        if not isinstance(win, dict):
            continue
        util = win.get("utilization_precise")
        if not isinstance(util, (int, float)):
            util = win.get("utilization")
        if isinstance(util, (int, float)):
            used_pct = max(0.0, min(100.0, round(float(util), 1)))
            rem_pct = max(0.0, min(100.0, round(100.0 - used_pct, 1)))
            meters.append({
                "label": label,
                "used_pct": used_pct,
                "remaining_pct": rem_pct,
                "detail": f"{rem_pct:.0f}% left ({used_pct:.0f}% used)",
                "resets_at": str(win.get("resets_at") or ""),
            })
    return {
        "status": "ok" if meters else "unsupported",
        "tier": tier,
        "meters": meters,
        "note": "" if meters else "No quota data received.",
    }


def _fetch_codex_account_usage(meta: dict[str, Any]) -> dict[str, Any]:
    import urllib.error
    import urllib.request

    tokens_obj = meta.get("tokens") if isinstance(meta.get("tokens"), dict) else {}
    tok = str(meta.get("access_token") or tokens_obj.get("access_token") or "").strip()
    acc_id = str(meta.get("account_id") or tokens_obj.get("account_id") or "").strip()
    if not tok:
        return {"status": "error", "error": "Missing access_token", "meters": []}
    headers = {
        "Authorization": f"Bearer {tok}",
        "User-Agent": "codex-cli",
        "Accept": "application/json",
    }
    if acc_id:
        headers["ChatGPT-Account-Id"] = acc_id
    req = urllib.request.Request("https://chatgpt.com/backend-api/wham/usage", headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        return {"status": "error", "error": f"HTTP {exc.code}", "meters": []}
    except Exception as exc:
        return {"status": "error", "error": _sanitize_log_line(str(exc))[:120], "meters": []}

    rl = data.get("rate_limit") if isinstance(data.get("rate_limit"), dict) else {}
    rls = data.get("rate_limits") if isinstance(data.get("rate_limits"), dict) else {}
    meters: list[dict[str, Any]] = []
    for win_obj, label in (
        (rl.get("primary_window") or rls.get("primary"), "5-hour limit"),
        (rl.get("secondary_window") or rls.get("secondary"), "7-day limit"),
    ):
        if not isinstance(win_obj, dict):
            continue
        used = win_obj.get("used_percent")
        if isinstance(used, (int, float)):
            used_pct = max(0.0, min(100.0, round(float(used), 1)))
            rem_pct = max(0.0, min(100.0, round(100.0 - used_pct, 1)))
            reset_raw = win_obj.get("reset_at") or win_obj.get("resets_at") or ""
            meters.append({
                "label": label,
                "used_pct": used_pct,
                "remaining_pct": rem_pct,
                "detail": f"{rem_pct:.0f}% left ({used_pct:.0f}% used)",
                "resets_at": reset_raw,
            })
    tier = str(data.get("plan_type") or "").strip()
    credits_obj = data.get("credits") if isinstance(data.get("credits"), dict) else {}
    balance = credits_obj.get("balance")
    summary = f"Credit balance: {balance}" if balance not in (None, "", 0, "0") else ""
    return {
        "status": "ok" if meters or summary else "unsupported",
        "tier": tier,
        "summary": summary,
        "meters": meters,
        "note": "" if (meters or summary) else "No quota data received.",
    }


def _fetch_oauth_account_usage(acc: dict[str, Any]) -> dict[str, Any]:
    filename = str(acc.get("filename") or "")
    provider = str(acc.get("provider") or "").lower()
    fpath = _find_oauth_token_file(filename)
    if fpath is None:
        return {"status": "error", "error": "Token file not found", "meters": []}
    try:
        meta = json.loads(fpath.read_text(encoding="utf-8", errors="replace"))
        if not isinstance(meta, dict):
            meta = {}
    except (OSError, ValueError, json.JSONDecodeError):
        return {"status": "error", "error": "Token file is not readable", "meters": []}

    if provider == "claude":
        return _fetch_claude_account_usage(meta)
    if provider == "codex":
        return _fetch_codex_account_usage(meta)

    exp = str(meta.get("expired") or meta.get("expires_at") or "").strip()
    return {
        "status": "unsupported",
        "note": "This provider does not offer an external quota API.",
        "summary": f"Token expires: {exp}" if exp else "",
        "meters": [],
    }


def _fetch_openrouter_usage(api_key: str) -> dict[str, Any]:
    import urllib.error
    import urllib.request

    headers = {"Authorization": f"Bearer {api_key}"}
    meters: list[dict[str, Any]] = []
    summary_parts: list[str] = []
    try:
        req = urllib.request.Request("https://openrouter.ai/api/v1/key", headers=headers)
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            key_data = (json.loads(resp.read().decode("utf-8", errors="replace")) or {}).get("data") or {}
    except urllib.error.HTTPError as exc:
        return {"status": "error", "error": f"HTTP {exc.code}", "meters": []}
    except Exception as exc:
        return {"status": "error", "error": _sanitize_log_line(str(exc))[:120], "meters": []}

    free_daily = key_data.get("free_model_daily_requests")
    if isinstance(free_daily, dict):
        limit = float(free_daily.get("limit") or 0)
        rem = float(free_daily.get("remaining") or 0)
        used = float(free_daily.get("used") or 0)
        if limit > 0:
            rem_pct = _safe_pct(rem, limit)
            meters.append({
                "label": "Daily free limit",
                "used_pct": round(100.0 - rem_pct, 1),
                "remaining_pct": rem_pct,
                "detail": f"{int(rem)} / {int(limit)} requests left ({int(used)} used)",
                "resets_at": "",
            })

    lim = key_data.get("limit")
    lim_rem = key_data.get("limit_remaining")
    if isinstance(lim, (int, float)) and lim > 0 and isinstance(lim_rem, (int, float)):
        rem_pct = _safe_pct(float(lim_rem), float(lim))
        meters.append({
            "label": "Credit limit",
            "used_pct": round(100.0 - rem_pct, 1),
            "remaining_pct": rem_pct,
            "detail": f"${lim_rem:.2f} / ${lim:.2f} left",
            "resets_at": "",
        })

    try:
        req2 = urllib.request.Request("https://openrouter.ai/api/v1/credits", headers=headers)
        with urllib.request.urlopen(req2, timeout=4.0) as resp2:
            cred = (json.loads(resp2.read().decode("utf-8", errors="replace")) or {}).get("data") or {}
        total_c = float(cred.get("total_credits") or 0)
        total_u = float(cred.get("total_usage") or 0)
        if total_c > 0:
            summary_parts.append(f"Credits: ${max(0.0, total_c - total_u):.2f} / ${total_c:.2f}")
    except Exception:
        pass

    return {
        "status": "ok" if meters or summary_parts else "unsupported",
        "summary": " · ".join(summary_parts),
        "meters": meters,
    }


def _fetch_cerebras_usage(api_key: str) -> dict[str, Any]:
    import urllib.error
    import urllib.request

    req = urllib.request.Request(
        "https://api.cerebras.ai/v1/chat/completions",
        data=json.dumps({
            "model": "qwen-3.8-27b",
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "."}],
        }).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "curl/8.0",
        },
        method="POST",
    )
    rl: dict[str, str] = {}
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            rl = {k.lower(): v for k, v in resp.headers.items()}
    except urllib.error.HTTPError as exc:
        rl = {k.lower(): v for k, v in exc.headers.items()}
        if not rl.get("x-ratelimit-limit-requests-day"):
            return {"status": "error", "error": f"HTTP {exc.code}", "meters": []}
    except Exception as exc:
        return {"status": "error", "error": _sanitize_log_line(str(exc))[:120], "meters": []}

    meters: list[dict[str, Any]] = []
    for rem_k, lim_k, label, unit in (
        ("x-ratelimit-remaining-requests-day", "x-ratelimit-limit-requests-day", "Daily requests", "requests"),
        ("x-ratelimit-remaining-tokens-day", "x-ratelimit-limit-tokens-day", "Daily tokens", "tokens"),
        ("x-ratelimit-remaining-requests-minute", "x-ratelimit-limit-requests-minute", "Requests per minute", "requests"),
    ):
        try:
            rem = float(rl.get(rem_k, ""))
            lim = float(rl.get(lim_k, ""))
        except ValueError:
            continue
        if lim > 0:
            rem_pct = _safe_pct(rem, lim)
            meters.append({
                "label": label,
                "used_pct": round(100.0 - rem_pct, 1),
                "remaining_pct": rem_pct,
                "detail": f"{int(rem):,} / {int(lim):,} {unit} left".replace(",", " "),
                "resets_at": "",
            })
    return {"status": "ok" if meters else "unsupported", "meters": meters}


def _fetch_groq_usage(api_key: str) -> dict[str, Any]:
    import urllib.error
    import urllib.request

    req = urllib.request.Request(
        "https://api.groq.com/openai/v1/chat/completions",
        data=json.dumps({
            "model": "qwen/qwen3.8-27b",
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "."}],
        }).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "curl/8.0",
        },
        method="POST",
    )
    rl: dict[str, str] = {}
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            rl = {k.lower(): v for k, v in resp.headers.items()}
    except urllib.error.HTTPError as exc:
        rl = {k.lower(): v for k, v in exc.headers.items()}
        if not rl.get("x-ratelimit-limit-requests"):
            return {"status": "error", "error": f"HTTP {exc.code}", "meters": []}
    except Exception as exc:
        return {"status": "error", "error": _sanitize_log_line(str(exc))[:120], "meters": []}

    meters: list[dict[str, Any]] = []
    for rem_k, lim_k, rst_k, label, unit in (
        ("x-ratelimit-remaining-requests", "x-ratelimit-limit-requests", "x-ratelimit-reset-requests", "Requests", "requests"),
        ("x-ratelimit-remaining-tokens", "x-ratelimit-limit-tokens", "x-ratelimit-reset-tokens", "Tokens / minute", "tokens"),
    ):
        try:
            rem = float(rl.get(rem_k, ""))
            lim = float(rl.get(lim_k, ""))
        except ValueError:
            continue
        if lim > 0:
            rem_pct = _safe_pct(rem, lim)
            rst = rl.get(rst_k, "")
            extra = f" (reset: {rst})" if rst else ""
            meters.append({
                "label": label,
                "used_pct": round(100.0 - rem_pct, 1),
                "remaining_pct": rem_pct,
                "detail": f"{int(rem):,} / {int(lim):,} {unit} left{extra}".replace(",", " "),
                "resets_at": "",
            })
    return {"status": "ok" if meters else "unsupported", "meters": meters}


def _fetch_deepseek_usage(api_key: str) -> dict[str, Any]:
    import urllib.error
    import urllib.request

    req = urllib.request.Request(
        "https://api.deepseek.com/user/balance",
        headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=5.0) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as exc:
        return {"status": "error", "error": f"HTTP {exc.code}", "meters": []}
    except Exception as exc:
        return {"status": "error", "error": _sanitize_log_line(str(exc))[:120], "meters": []}

    infos = data.get("balance_infos") if isinstance(data.get("balance_infos"), list) else []
    parts = [
        f"{item.get('total_balance')} {item.get('currency', '')}".strip()
        for item in infos
        if isinstance(item, dict) and item.get("total_balance") is not None
    ]
    return {
        "status": "ok" if parts else "unsupported",
        "summary": f"Balance: {' · '.join(parts)}" if parts else "",
        "meters": [],
    }


def _fetch_api_provider_usage(api_entry: dict[str, Any]) -> dict[str, Any]:
    pid = str(api_entry.get("provider_id") or "").lower()
    env_key = str(api_entry.get("env_key") or "").strip()
    api_key = os.environ.get(env_key, "").strip() if env_key else ""
    if not api_key:
        return {"status": "unsupported", "meters": [], "note": "No API key set."}
    if pid == "openrouter":
        return _fetch_openrouter_usage(api_key)
    if pid == "cerebras":
        return _fetch_cerebras_usage(api_key)
    if pid == "groq":
        return _fetch_groq_usage(api_key)
    if pid == "deepseek":
        return _fetch_deepseek_usage(api_key)
    return {
        "status": "local_only",
        "note": "This provider has no external balance API (local CCR statistics below).",
        "meters": [],
    }


def get_settings_usage_payload(force_refresh: bool = False) -> dict[str, Any]:
    global _USAGE_CACHE_TS, _USAGE_CACHE_DATA
    now = time.monotonic()
    with _USAGE_CACHE_LOCK:
        if (
            not force_refresh
            and _USAGE_CACHE_DATA is not None
            and (now - _USAGE_CACHE_TS) < _USAGE_CACHE_TTL_S
        ):
            return {**_USAGE_CACHE_DATA, "cached": True}

    load_dotenv()
    settings_meta = get_settings_providers_payload()
    accounts = list(settings_meta.get("accounts") or [])
    configured_apis = list(settings_meta.get("configured_apis") or [])
    ccr_by_provider = _query_ccr_local_usage()

    accounts_usage: dict[str, dict[str, Any]] = {}
    apis_usage: dict[str, dict[str, Any]] = {}

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        acc_futs = {
            acc["filename"]: pool.submit(_fetch_oauth_account_usage, acc)
            for acc in accounts
            if acc.get("filename")
        }
        api_futs = {
            api["entry_id"]: pool.submit(_fetch_api_provider_usage, api)
            for api in configured_apis
            if api.get("entry_id")
        }

        for fn, fut in acc_futs.items():
            try:
                accounts_usage[fn] = fut.result(timeout=7.0)
            except Exception as exc:
                accounts_usage[fn] = {"status": "error", "error": _sanitize_log_line(str(exc))[:120], "meters": []}

        for api in configured_apis:
            eid = api.get("entry_id")
            if not eid:
                continue
            try:
                res = dict(api_futs[eid].result(timeout=7.0))
            except Exception as exc:
                res = {"status": "error", "error": _sanitize_log_line(str(exc))[:120], "meters": []}
            ccr_key = str(api.get("provider_id") or "").lower()
            ccr_stats = ccr_by_provider.get(ccr_key) or {}
            res["ccr_today_requests"] = int(ccr_stats.get("today_requests") or 0)
            res["ccr_today_tokens"] = int(ccr_stats.get("today_tokens") or 0)
            res["ccr_today_cost_usd"] = float(ccr_stats.get("today_cost_usd") or 0.0)
            res["ccr_total_requests"] = int(ccr_stats.get("total_requests") or 0)
            res["ccr_total_tokens"] = int(ccr_stats.get("total_tokens") or 0)
            apis_usage[eid] = res

    payload = {
        "ok": True,
        "fetched_at": utc_now_iso(),
        "cached": False,
        "accounts": accounts_usage,
        "apis": apis_usage,
        "ccr_by_provider": ccr_by_provider,
    }
    with _USAGE_CACHE_LOCK:
        _USAGE_CACHE_DATA = payload
        _USAGE_CACHE_TS = time.monotonic()
    return payload


class MissionControlState:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self._save_lock = threading.Lock()
        self._loading = True
        self._save_blocked = False
        # Agent id -> event that is set when the user asks to stop that run.
        self._active_runs: dict[str, threading.Event] = {}
        self.project_dir: str = str(BASE_DIR)
        self.ui_prefs: dict[str, Any] = {"visual_mode": "loom"}
        self.demo_running: bool = False
        self.agents: dict[str, dict[str, Any]] = {}
        self.simulated_agents: set[str] = set()
        self.permissions: dict[str, dict[str, Any]] = {}
        self.permission_events: dict[str, threading.Event] = {}
        self.permission_decisions: dict[str, dict[str, Any]] = {}
        self.activities: list[dict[str, Any]] = []
        self.worktrees: list[dict[str, Any]] = []
        self.pool: dict[str, dict[str, Any]] = {}
        self.sse_clients: list[queue.Queue[tuple[str, Any]]] = []
        self.demo_stop_event = threading.Event()
        self.demo_thread: threading.Thread | None = None
        self.demo_run_id: int = 0
        self._watcher_reset_epoch: float | None = None
        self._watcher_offsets: dict[str, int] = {}
        self._transcript_offsets: dict[str, int] = {}
        # Claude Desktop tool calls still waiting for their result.
        self._open_tool_calls: dict[str, tuple[str, str, Any]] = {}
        self._watcher_last_agent_text: dict[str, str] = {}
        self._watcher_stop_event = threading.Event()
        self._watcher_thread: threading.Thread | None = None
        self.max_messages_per_agent = 200
        self.max_activities = 300
        self.max_permissions = 100

        self._load_state()
        self._loading = False

        self.worktrees = scan_worktrees(self.project_dir)
        self.pool = scan_pool()
        if not self.activities:
            self.add_activity(
                "system",
                "Agentorium server initialized and listening for Claude Code hooks.",
                agent_id="system",
                agent_name="System",
                broadcast=False,
                persist=False,
            )

    def _serialize_agent_for_disk(self, agent: dict[str, Any]) -> dict[str, Any]:
        cleaned = {
            k: v
            for k, v in agent.items()
            if k != "_lock" and not str(k).startswith("_")
        }
        raw_msgs = agent.get("messages")
        if isinstance(raw_msgs, list):
            cleaned["messages"] = [dict(m) for m in raw_msgs[-PERSIST_MAX_MESSAGES:]]
        else:
            cleaned["messages"] = []
        return cleaned

    def _set_aside_state_file(self) -> None:
        backup = STATE_FILE.with_name(f"{STATE_FILE.name}.unreadable-{int(time.time())}-{short_id(4)}")
        try:
            os.replace(STATE_FILE, backup)
            applog.error("state", f"Unreadable state file was renamed to {backup.name}.")
        except OSError as exc:
            self._save_blocked = True
            applog.error("state", f"Unreadable state file could not be renamed; state will not be saved: {exc}")

    def _load_state(self) -> None:
        if not STATE_FILE.is_file():
            return
        try:
            raw = STATE_FILE.read_text(encoding="utf-8")
            data = _clean_json(json.loads(raw))
        except (OSError, ValueError, RecursionError):
            self._set_aside_state_file()
            return
        if not isinstance(data, dict):
            self._set_aside_state_file()
            return

        proj = data.get("project_dir")
        if isinstance(proj, str) and proj.strip() and os.path.isdir(proj.strip()):
            self.project_dir = str(Path(proj.strip()).resolve())

        prefs = data.get("ui_prefs")
        if isinstance(prefs, dict):
            mode = str(prefs.get("visual_mode") or "").strip().lower()
            if mode in VALID_VISUAL_MODES:
                self.ui_prefs["visual_mode"] = mode

        raw_agents = data.get("agents")
        agent_items: list[dict[str, Any]] = []
        if isinstance(raw_agents, dict):
            for aid, item in raw_agents.items():
                if isinstance(item, dict):
                    copied = dict(item)
                    copied.setdefault("id", str(aid))
                    agent_items.append(copied)
        elif isinstance(raw_agents, list):
            for item in raw_agents:
                if isinstance(item, dict) and item.get("id"):
                    agent_items.append(dict(item))

        for item in agent_items:
            aid = str(item.get("id") or "").strip()
            if not aid:
                continue
            status = str(item.get("status") or "Waiting").strip()
            if status in ("Running", "Blocked"):
                status = "Waiting"
            elif status not in ("Waiting", "Completed"):
                status = "Waiting"
            msgs_raw = item.get("messages")
            msgs: list[dict[str, Any]] = []
            if isinstance(msgs_raw, list):
                for m in msgs_raw[-PERSIST_MAX_MESSAGES:]:
                    if isinstance(m, dict):
                        entry = {
                            "id": str(m.get("id") or f"msg-{short_id(10)}"),
                            "sender": str(m.get("sender") or "system"),
                            "text": str(m.get("text") or ""),
                            "ts": str(m.get("ts") or utc_now_iso()),
                        }
                        for key in ("error", "explain", "model", "provider"):
                            if key in m:
                                entry[key] = m[key]
                        msgs.append(entry)
            self.agents[aid] = {
                "id": aid,
                "name": str(item.get("name") or aid.replace("-", " ").title()),
                "role": str(item.get("role") or "Subagent"),
                "parent_id": item.get("parent_id", None),
                "model": str(item.get("model") or "claude-sonnet-4-5"),
                "provider": str(item.get("provider") or "Claude Code"),
                "status": status,
                "worktree": str(item.get("worktree") or "main"),
                "worktree_path": str(item.get("worktree_path") or self.project_dir),
                "last_tool": str(item.get("last_tool") or ""),
                "session_id": item.get("session_id"),
                "route_primary": str(item.get("route_primary") or ""),
                "route_fallback_1": str(item.get("route_fallback_1") or ""),
                "route_fallback_2": str(item.get("route_fallback_2") or ""),
                "route_fallback_3": str(item.get("route_fallback_3") or ""),
                "route_primary_label": str(item.get("route_primary_label") or ""),
                "route_fallback_1_label": str(item.get("route_fallback_1_label") or ""),
                "route_fallback_2_label": str(item.get("route_fallback_2_label") or ""),
                "route_fallback_3_label": str(item.get("route_fallback_3_label") or ""),
                "updated_at": str(item.get("updated_at") or utc_now_iso()),
                "messages": msgs,
                "metrics": agent_metrics.restore(item.get("metrics")),
            }

        raw_acts = data.get("activities")
        if isinstance(raw_acts, list):
            for entry in raw_acts[:PERSIST_MAX_ACTIVITIES]:
                if isinstance(entry, dict) and "message" in entry:
                    self.activities.append(dict(entry))

        reset_epoch = data.get("watcher_reset_epoch")
        if isinstance(reset_epoch, (int, float)):
            self._watcher_reset_epoch = float(reset_epoch)

        raw_offsets = data.get("watcher_offsets")
        if isinstance(raw_offsets, dict):
            for k, v in raw_offsets.items():
                if isinstance(k, str) and isinstance(v, (int, float)) and not isinstance(v, bool):
                    self._watcher_offsets[k] = max(0, int(v))

        raw_offsets = data.get("transcript_offsets")
        if isinstance(raw_offsets, dict):
            for k, v in list(raw_offsets.items())[-MAX_TRANSCRIPT_OFFSETS:]:
                if isinstance(k, str) and isinstance(v, int) and not isinstance(v, bool):
                    self._transcript_offsets[k] = max(0, v)

    def _save_state(self) -> None:
        if self._loading or self._save_blocked:
            return
        with self.lock:
            payload = {
                "version": 1,
                "saved_at": utc_now_iso(),
                "project_dir": self.project_dir,
                "ui_prefs": dict(self.ui_prefs),
                "agents": {
                    aid: self._serialize_agent_for_disk(agent)
                    for aid, agent in self.agents.items()
                },
                "activities": [dict(a) for a in self.activities[:PERSIST_MAX_ACTIVITIES]],
                "watcher_reset_epoch": self._watcher_reset_epoch,
                "watcher_offsets": dict(self._watcher_offsets),
                "transcript_offsets": dict(self._transcript_offsets),
            }
        try:
            serialized = json.dumps(payload, ensure_ascii=False, indent=2)
        except (TypeError, ValueError):
            return
        with self._save_lock:
            try:
                STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
                tmp_path = STATE_FILE.parent / f"{STATE_FILE.name}.{os.getpid()}.{threading.get_ident()}.tmp"
                tmp_path.write_text(serialized, encoding="utf-8", errors="replace")
                os.replace(tmp_path, STATE_FILE)
            except (OSError, ValueError):
                try:
                    if 'tmp_path' in locals() and tmp_path.exists():
                        tmp_path.unlink()
                except OSError:
                    pass

    def _clone_agent(self, agent: dict[str, Any]) -> dict[str, Any]:
        return {
            **{k: v for k, v in agent.items() if k != "_lock"},
            "messages": [dict(m) for m in agent.get("messages", [])],
            "metrics": agent_metrics.public(agent.get("metrics")),
            "run_active": agent.get("id") in self._active_runs,
        }

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            agents_list = [self._clone_agent(a) for a in self.agents.values()]
            perms_list = [dict(p) for p in self.permissions.values()]
            perms_list.reverse()
            return {
                "project_dir": self.project_dir,
                "ui_prefs": dict(self.ui_prefs),
                "demo_running": self.demo_running,
                "agents": agents_list,
                "permissions": perms_list,
                "activities": [dict(a) for a in self.activities],
                "worktrees": [dict(w) for w in self.worktrees],
                "pool": {k: dict(v) for k, v in self.pool.items()},
            }

    def set_ui_prefs(self, visual_mode: str) -> tuple[bool, dict[str, Any]]:
        mode = (visual_mode or "").strip().lower()
        if mode not in VALID_VISUAL_MODES:
            return False, {
                "ok": False,
                "error": f"visual_mode must be one of {list(VALID_VISUAL_MODES)}",
            }
        with self.lock:
            self.ui_prefs["visual_mode"] = mode
            prefs_copy = dict(self.ui_prefs)
        self._save_state()
        self.broadcast("prefs_update", prefs_copy)
        return True, {"ok": True, "ui_prefs": prefs_copy}

    def reset_state(self) -> dict[str, Any]:
        self.stop_demo(silent=True)
        with self.lock:
            pending_events = list(self.permission_events.items())
            for rid, perm in self.permissions.items():
                if perm.get("status") == "pending":
                    perm["status"] = "timeout"
                    self.permission_decisions[rid] = {
                        "decision": "timeout",
                        "reason": "Session cleared by user",
                    }
            self.agents.clear()
            self.simulated_agents.clear()
            self.permissions.clear()
            self.permission_events.clear()
            self.permission_decisions.clear()
            self.activities.clear()
            self._watcher_reset_epoch = time.time()
            self._watcher_last_agent_text.clear()
        self._snapshot_current_claude_desktop_offsets()
        for _, ev in pending_events:
            ev.set()
        self._save_state()
        self.broadcast("state_snapshot", self.snapshot())
        return {"ok": True}

    def _snapshot_current_claude_desktop_offsets(self) -> None:
        updates: dict[str, int] = {}
        for root in _claude_desktop_session_roots():
            try:
                audit_files = list(root.glob("*/*/*/audit.jsonl"))
            except OSError:
                continue
            for audit_path in audit_files:
                try:
                    updates[str(audit_path)] = audit_path.stat().st_size
                except OSError:
                    continue
        if updates:
            with self.lock:
                self._watcher_offsets.update(updates)

    def _find_claude_desktop_meta(self, audit_path: Path) -> dict[str, Any]:
        short_id = audit_path.parent.name
        parent_dir = audit_path.parent.parent
        try:
            matches = sorted(parent_dir.glob(f"local_{short_id}*.json"))
        except OSError:
            return {}
        for meta_path in matches:
            try:
                parsed = json.loads(meta_path.read_text(encoding="utf-8", errors="replace"))
                if isinstance(parsed, dict):
                    return parsed
            except (OSError, ValueError, json.JSONDecodeError):
                continue
        return {}

    def _extract_user_message_text(self, content: Any) -> str:
        if isinstance(content, str):
            return content.strip()
        if isinstance(content, list):
            parts: list[str] = []
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    txt = str(block.get("text") or "").strip()
                    if txt:
                        parts.append(txt)
            return "\n".join(parts).strip()
        return ""

    def start_watchers(self) -> None:
        if os.environ.get("MISSION_CONTROL_DISABLE_WATCHERS") == "1":
            return
        with self.lock:
            if self._watcher_thread is not None and self._watcher_thread.is_alive():
                return
            self._watcher_stop_event.clear()
            thread = threading.Thread(
                target=self._claude_desktop_watcher_loop,
                name="claude-desktop-watcher",
                daemon=True,
            )
            self._watcher_thread = thread
            thread.start()

    def stop_watchers(self) -> None:
        self._watcher_stop_event.set()
        with self.lock:
            thread = self._watcher_thread
            self._watcher_thread = None
        if thread is not None and thread.is_alive():
            thread.join(timeout=2.0)

    def _claude_desktop_watcher_loop(self) -> None:
        while not self._watcher_stop_event.is_set():
            try:
                self.sync_claude_desktop_sessions()
            except Exception:
                pass
            if self._watcher_stop_event.wait(1.0):
                break

    def sync_claude_desktop_sessions(self) -> None:
        stale_cutoff = time.time() - (12 * 3600)
        offsets_dirty = False

        for root in _claude_desktop_session_roots():
            try:
                audit_files = sorted(root.glob("*/*/*/audit.jsonl"))
            except OSError:
                continue

            for audit_path in audit_files:
                try:
                    stat = audit_path.stat()
                except OSError:
                    continue

                meta = self._find_claude_desktop_meta(audit_path)
                if meta.get("isArchived") is True:
                    continue

                key = str(audit_path)
                short_sess_id = audit_path.parent.name
                agent_id = f"claude-desktop-{short_sess_id}"
                default_name = f"Claude Desktop ({short_sess_id})"
                title = str(meta.get("title") or "").strip()
                agent_name = f"Claude Desktop · {title}"[:48].rstrip() if title else default_name
                meta_cwd = str(meta.get("cwd") or "").strip() or None
                meta_cli_sid = str(meta.get("cliSessionId") or "").strip() or None
                meta_model_raw = str(meta.get("model") or "").strip()
                meta_model, meta_provider = (
                    decode_ccr_model(meta_model_raw) if meta_model_raw else (None, None)
                )

                with self.lock:
                    reset_epoch = self._watcher_reset_epoch
                    known = key in self._watcher_offsets
                    offset = self._watcher_offsets.get(key, 0)
                    existing_agent = self.agents.get(agent_id)

                if reset_epoch is not None and stat.st_mtime <= reset_epoch and offset >= stat.st_size and known:
                    continue

                if not known:
                    if reset_epoch is not None and stat.st_mtime <= reset_epoch:
                        with self.lock:
                            self._watcher_offsets[key] = stat.st_size
                        offsets_dirty = True
                        continue
                    if stat.st_mtime < stale_cutoff:
                        with self.lock:
                            self._watcher_offsets[key] = stat.st_size
                        offsets_dirty = True
                        continue
                    offset = 0

                if stat.st_size < offset:
                    offset = 0

                if stat.st_size == offset:
                    if existing_agent is not None and title and existing_agent.get("name") == default_name:
                        self.upsert_agent(agent_id, name=agent_name)
                    continue

                try:
                    with audit_path.open("rb") as f:
                        f.seek(offset)
                        raw_chunk = f.read()
                except OSError:
                    continue

                last_nl = raw_chunk.rfind(b"\n")
                if last_nl == -1:
                    continue
                complete_bytes = raw_chunk[: last_nl + 1]
                new_offset = offset + len(complete_bytes)

                for raw_line in complete_bytes.splitlines():
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    try:
                        event = _clean_json(json.loads(line))
                    except (ValueError, json.JSONDecodeError):
                        continue
                    if not isinstance(event, dict):
                        continue

                    ev_type = str(event.get("type") or "").strip()
                    ev_sub = str(event.get("subtype") or "").strip()
                    ev_sid = str(event.get("session_id") or "").strip() or meta_cli_sid
                    ev_msg = event.get("message") if isinstance(event.get("message"), dict) else {}

                    if ev_type == "system" and ev_sub == "init":
                        raw_m = str(event.get("model") or meta_model_raw or "").strip()
                        m_name, p_label = decode_ccr_model(raw_m) if raw_m else (meta_model, meta_provider)
                        self.upsert_agent(
                            agent_id,
                            name=agent_name,
                            role="Claude Desktop",
                            parent_id=None,
                            model=m_name,
                            provider=p_label,
                            worktree_path=meta_cwd or self.project_dir,
                            session_id=ev_sid,
                            simulated=False,
                        )
                    elif ev_type == "system" and ev_sub == "status":
                        if str(event.get("status") or "").strip() == "requesting":
                            self.upsert_agent(
                                agent_id,
                                name=agent_name,
                                role="Claude Desktop",
                                parent_id=None,
                                model=meta_model,
                                provider=meta_provider,
                                status="Running",
                                last_tool="Thinking",
                                worktree_path=meta_cwd or self.project_dir,
                                session_id=ev_sid,
                                simulated=False,
                            )
                    elif ev_type == "command_lifecycle":
                        state_val = str(event.get("state") or "").strip().lower()
                        if state_val in ("queued", "started"):
                            self.upsert_agent(
                                agent_id,
                                name=agent_name,
                                role="Claude Desktop",
                                parent_id=None,
                                model=meta_model,
                                provider=meta_provider,
                                status="Running",
                                worktree_path=meta_cwd or self.project_dir,
                                session_id=ev_sid,
                                simulated=False,
                            )
                        elif state_val == "completed":
                            self.upsert_agent(
                                agent_id,
                                name=agent_name,
                                role="Claude Desktop",
                                parent_id=None,
                                model=meta_model,
                                provider=meta_provider,
                                status="Waiting",
                                worktree_path=meta_cwd or self.project_dir,
                                session_id=ev_sid,
                                simulated=False,
                            )
                    elif ev_type == "user":
                        if event.get("isReplay"):
                            continue
                        self._measure_tool_results(ev_msg.get("content"), event.get("toolUseResult"))
                        user_text = self._extract_user_message_text(ev_msg.get("content"))
                        if not user_text:
                            continue
                        self.upsert_agent(
                            agent_id,
                            name=agent_name,
                            role="Claude Desktop",
                            parent_id=None,
                            model=meta_model,
                            provider=meta_provider,
                            status="Running",
                            last_tool="Prompt",
                            worktree_path=meta_cwd or self.project_dir,
                            session_id=ev_sid,
                            simulated=False,
                        )
                        self.append_message(agent_id, "user", user_text[:1500])
                        self.add_activity(
                            "prompt",
                            f"Prompt → {agent_name}: {user_text[:120]}",
                            agent_id=agent_id,
                            agent_name=agent_name,
                        )
                    elif ev_type == "assistant":
                        raw_m = str(ev_msg.get("model") or meta_model_raw or "").strip()
                        m_name, p_label = decode_ccr_model(raw_m) if raw_m else (meta_model, meta_provider)
                        content = ev_msg.get("content")
                        message_id = str(ev_msg.get("id") or "")
                        usage = ev_msg.get("usage")
                        if not event.get("parent_tool_use_id"):
                            self._measure(
                                agent_id, lambda m: agent_metrics.add_usage(m, message_id, usage, str(ev_msg.get("model") or ""))
                            )
                        if isinstance(content, list):
                            for block in content:
                                if not isinstance(block, dict):
                                    continue
                                btype = str(block.get("type") or "").strip()
                                if btype == "tool_use":
                                    t_name = str(block.get("name") or "").strip()
                                    summary = summarize_tool_input(t_name, block.get("input"))
                                    self.upsert_agent(
                                        agent_id,
                                        name=agent_name,
                                        role="Claude Desktop",
                                        parent_id=None,
                                        model=m_name,
                                        provider=p_label,
                                        status="Running",
                                        last_tool=t_name or summary[:48],
                                        worktree_path=meta_cwd or self.project_dir,
                                        session_id=ev_sid,
                                        simulated=False,
                                    )
                                    self._hold_tool_call(agent_id, block)
                                    self.append_message(agent_id, "tool", f"▶ {summary}")
                                    self.add_activity(
                                        "tool",
                                        f"Tool: {summary}",
                                        agent_id=agent_id,
                                        agent_name=agent_name,
                                    )
                                elif btype == "text":
                                    txt = str(block.get("text") or "").strip()
                                    if txt:
                                        clipped = txt[:1500]
                                        self.upsert_agent(
                                            agent_id,
                                            name=agent_name,
                                            role="Claude Desktop",
                                            parent_id=None,
                                            model=m_name,
                                            provider=p_label,
                                            worktree_path=meta_cwd or self.project_dir,
                                            session_id=ev_sid,
                                            simulated=False,
                                        )
                                        self.append_message(agent_id, "agent", clipped)
                                        with self.lock:
                                            self._watcher_last_agent_text[agent_id] = clipped
                        elif isinstance(content, str) and content.strip():
                            clipped = content.strip()[:1500]
                            self.upsert_agent(
                                agent_id,
                                name=agent_name,
                                role="Claude Desktop",
                                parent_id=None,
                                model=m_name,
                                provider=p_label,
                                worktree_path=meta_cwd or self.project_dir,
                                session_id=ev_sid,
                                simulated=False,
                            )
                            self.append_message(agent_id, "agent", clipped)
                            with self.lock:
                                self._watcher_last_agent_text[agent_id] = clipped
                    elif ev_type == "result":
                        res_text = str(event.get("result") or "").strip()
                        if res_text:
                            clipped = res_text[:1500]
                            with self.lock:
                                prev_txt = self._watcher_last_agent_text.get(agent_id)
                            if clipped != prev_txt:
                                self.upsert_agent(
                                    agent_id,
                                    name=agent_name,
                                    role="Claude Desktop",
                                    parent_id=None,
                                    model=meta_model,
                                    provider=meta_provider,
                                    worktree_path=meta_cwd or self.project_dir,
                                    session_id=ev_sid,
                                    simulated=False,
                                )
                                self.append_message(agent_id, "agent", clipped)
                                with self.lock:
                                    self._watcher_last_agent_text[agent_id] = clipped
                        self.upsert_agent(
                            agent_id,
                            name=agent_name,
                            role="Claude Desktop",
                            parent_id=None,
                            model=meta_model,
                            provider=meta_provider,
                            status="Waiting",
                            worktree_path=meta_cwd or self.project_dir,
                            session_id=ev_sid,
                            simulated=False,
                        )
                        self.add_activity(
                            "hook",
                            f"Turn completed — {agent_name}",
                            agent_id=agent_id,
                            agent_name=agent_name,
                        )

                with self.lock:
                    self._watcher_offsets[key] = new_offset
                offsets_dirty = True

        if offsets_dirty:
            self._save_state()

    def deploy_team(self, team_name: str, agents_spec: list[dict[str, Any]]) -> tuple[bool, dict[str, Any]]:
        if not isinstance(agents_spec, list) or not agents_spec:
            return False, {"ok": False, "error": "agents must be a non-empty list"}
        clean_team = (team_name or "Custom Team").strip() or "Custom Team"
        valid_specs = [s for s in agents_spec if isinstance(s, dict)]
        if not valid_specs:
            return False, {"ok": False, "error": "agents must contain valid agent objects"}

        has_root = any(
            str(s.get("id") or "").strip() == "pm"
            or (
                "parent_id" in s
                and s.get("parent_id") in (None, "")
            )
            for s in valid_specs
        )
        if not has_root:
            self.ensure_pm(broadcast=True)

        created: list[dict[str, Any]] = []
        for spec in valid_specs:
            spec_id = str(spec.get("id") or "").strip()
            if spec_id == "pm":
                pm_agent = self.upsert_agent(
                    "pm",
                    name=str(spec.get("name") or "Project Manager").strip(),
                    role=str(spec.get("role") or "Lead Orchestrator").strip(),
                    parent_id=None,
                    model=str(spec.get("model") or "claude-opus-4-5").strip(),
                    provider=str(spec.get("provider") or "CLIProxyAPI #1").strip(),
                    worktree=str(spec.get("worktree") or self._main_branch_name()).strip(),
                    status="Waiting",
                    broadcast=True,
                )
                created.append(pm_agent)
            else:
                agent = self.create_agent(spec)
                created.append(agent)

        self.add_activity(
            "system",
            f"Deployed team '{clean_team}' ({len(created)} agent(s))",
            agent_id="pm" if "pm" in self.agents else "system",
            agent_name="Project Manager" if "pm" in self.agents else "System",
            broadcast=True,
        )
        self._save_state()
        self.broadcast("state_snapshot", self.snapshot())
        return True, {
            "ok": True,
            "team_name": clean_team,
            "count": len(created),
            "agents": created,
        }

    def register_sse_client(self) -> queue.Queue[tuple[str, Any]]:
        q: queue.Queue[tuple[str, Any]] = queue.Queue(maxsize=256)
        with self.lock:
            self.sse_clients.append(q)
        return q

    def unregister_sse_client(self, q: queue.Queue[tuple[str, Any]]) -> None:
        with self.lock:
            if q in self.sse_clients:
                self.sse_clients.remove(q)

    def broadcast(self, event: str, data: Any) -> None:
        with self.lock:
            clients = list(self.sse_clients)
        dead: list[queue.Queue[tuple[str, Any]]] = []
        for q in clients:
            try:
                q.put_nowait((event, data))
            except queue.Full:
                dead.append(q)
        if dead:
            with self.lock:
                for q in dead:
                    if q in self.sse_clients:
                        self.sse_clients.remove(q)
            for q in dead:
                while True:
                    try:
                        q.get_nowait()
                    except queue.Empty:
                        break
                try:
                    q.put_nowait((None, None))
                except queue.Full:
                    pass

    def add_activity(
        self,
        act_type: str,
        message: str,
        agent_id: str = "pm",
        agent_name: str = "Project Manager",
        broadcast: bool = True,
        persist: bool = True,
    ) -> dict[str, Any]:
        entry = {
            "id": f"act-{short_id(10)}",
            "ts": utc_now_iso(),
            "type": act_type,
            "agent_id": agent_id,
            "agent_name": agent_name,
            "message": message,
        }
        applog.info("activity", f"{act_type} {agent_name}: {message}")
        with self.lock:
            self.activities.insert(0, entry)
            if len(self.activities) > self.max_activities:
                del self.activities[self.max_activities:]
        if persist:
            self._save_state()
        if broadcast:
            self.broadcast("activity", entry)
        return entry

    def append_message(
        self,
        agent_id: str,
        sender: str,
        text: str,
        broadcast: bool = True,
    ) -> dict[str, Any] | None:
        msg = {
            "id": f"msg-{short_id(10)}",
            "sender": sender,
            "text": str(text),
            "ts": utc_now_iso(),
        }
        with self.lock:
            agent = self.agents.get(agent_id)
            if not agent:
                return None
            if sender == "system" and MODEL_ERROR_RE.search(msg["text"]):
                msg["error"] = True
                msg["explain"] = errorcodes.classify(msg["text"])
                applog.error("model", f"{msg['explain']['code']} model={agent.get('model')} :: {msg['text']}")
                msg["model"] = str(agent.get("model") or "")
                msg["provider"] = str(agent.get("provider") or "")
            msgs = agent.setdefault("messages", [])
            msgs.append(msg)
            if len(msgs) > self.max_messages_per_agent:
                del msgs[:-self.max_messages_per_agent]
            agent["updated_at"] = msg["ts"]
            agent_name = agent["name"]
            agent_copy = self._clone_agent(agent)
        self._save_state()
        if broadcast:
            self.broadcast(
                "chat_message",
                {"agent_id": agent_id, "agent_name": agent_name, "message": msg},
            )
            self.broadcast("agent_update", agent_copy)
        return msg

    def ensure_pm(self, broadcast: bool = True) -> dict[str, Any]:
        created = False
        with self.lock:
            if "pm" not in self.agents:
                now = utc_now_iso()
                r_cfg = _load_routing_config()
                pm_model = "claude-sonnet-5-6"
                pm_provider = "CLIProxyAPI"
                rp = r_cfg.get("primary") or ""
                if "," in rp:
                    p_slug, m_part = rp.split(",", 1)
                    pm_model = m_part.split("/", 1)[-1]
                    pm_provider = p_slug
                self.agents["pm"] = {
                    "id": "pm",
                    "name": "Project Manager",
                    "role": "Lead Orchestrator",
                    "parent_id": None,
                    "model": pm_model,
                    "provider": pm_provider,
                    "route_primary": rp,
                    "route_fallback_1": r_cfg.get("fallback1") or "",
                    "route_fallback_2": r_cfg.get("fallback2") or "",
                    "route_fallback_3": r_cfg.get("fallback3") or "",
                    "route_primary_label": "",
                    "route_fallback_1_label": "",
                    "route_fallback_2_label": "",
                    "route_fallback_3_label": "",
                    "status": "Waiting",
                    "worktree": self._main_branch_name(),
                    "worktree_path": self.project_dir,
                    "last_tool": "",
                    "session_id": None,
                    "updated_at": now,
                    "messages": [
                        {
                            "id": f"msg-{short_id(10)}",
                            "sender": "system",
                            "text": "Project Manager initialized and ready to coordinate subagents.",
                            "ts": now,
                        }
                    ],
                }
                created = True
            pm_copy = self._clone_agent(self.agents["pm"])
        if created:
            self._save_state()
            if broadcast:
                self.broadcast("agent_update", pm_copy)
        return pm_copy

    def _main_branch_name(self) -> str:
        for wt in self.worktrees:
            if wt.get("is_main"):
                return str(wt.get("branch") or "main")
        return "main"

    def upsert_agent(
        self,
        agent_id: str,
        *,
        name: str | None = None,
        role: str | None = None,
        parent_id: str | None | object = ...,
        model: str | None = None,
        provider: str | None = None,
        status: str | None = None,
        worktree: str | None = None,
        worktree_path: str | None = None,
        last_tool: str | None = None,
        session_id: str | None = None,
        route_primary: str | None = None,
        route_fallback_1: str | None = None,
        route_fallback_2: str | None = None,
        route_fallback_3: str | None = None,
        route_primary_label: str | None = None,
        route_fallback_1_label: str | None = None,
        route_fallback_2_label: str | None = None,
        route_fallback_3_label: str | None = None,
        simulated: bool | None = None,
        broadcast: bool = True,
    ) -> dict[str, Any]:
        with self.lock:
            now = utc_now_iso()
            existing = self.agents.get(agent_id)
            previous_status = existing.get("status") if existing else None
            if existing and session_id and existing.get("session_id") not in (None, "", session_id):
                agent_metrics.clear_tasks(existing.setdefault("metrics", {}))
            if existing is None:
                resolved_parent = None if parent_id is ... else parent_id
                existing = {
                    "id": agent_id,
                    "name": name or _default_agent_name(agent_id),
                    "role": role or "Subagent",
                    "parent_id": resolved_parent,
                    "model": model or "claude-sonnet-4-5",
                    "provider": provider or "Claude Code",
                    "status": status or "Running",
                    "worktree": worktree or self._main_branch_name(),
                    "worktree_path": worktree_path or self.project_dir,
                    "last_tool": last_tool or "",
                    "session_id": session_id,
                    "route_primary": route_primary or "",
                    "route_fallback_1": route_fallback_1 or "",
                    "route_fallback_2": route_fallback_2 or "",
                    "route_fallback_3": route_fallback_3 or "",
                    "route_primary_label": route_primary_label or "",
                    "route_fallback_1_label": route_fallback_1_label or "",
                    "route_fallback_2_label": route_fallback_2_label or "",
                    "route_fallback_3_label": route_fallback_3_label or "",
                    "updated_at": now,
                    "messages": [],
                }
                self.agents[agent_id] = existing
            else:
                if name is not None:
                    existing["name"] = name
                if role is not None:
                    existing["role"] = role
                if parent_id is not ...:
                    existing["parent_id"] = parent_id
                if model is not None:
                    existing["model"] = model
                if provider is not None:
                    existing["provider"] = provider
                if status is not None:
                    existing["status"] = status
                if worktree is not None:
                    existing["worktree"] = worktree
                if worktree_path is not None:
                    existing["worktree_path"] = worktree_path
                if last_tool is not None:
                    existing["last_tool"] = last_tool
                if session_id is not None:
                    existing["session_id"] = session_id
                if route_primary is not None:
                    existing["route_primary"] = route_primary
                if route_fallback_1 is not None:
                    existing["route_fallback_1"] = route_fallback_1
                if route_fallback_2 is not None:
                    existing["route_fallback_2"] = route_fallback_2
                if route_fallback_3 is not None:
                    existing["route_fallback_3"] = route_fallback_3
                if route_primary_label is not None:
                    existing["route_primary_label"] = route_primary_label
                if route_fallback_1_label is not None:
                    existing["route_fallback_1_label"] = route_fallback_1_label
                if route_fallback_2_label is not None:
                    existing["route_fallback_2_label"] = route_fallback_2_label
                if route_fallback_3_label is not None:
                    existing["route_fallback_3_label"] = route_fallback_3_label
                existing["updated_at"] = now
            agent_metrics.mark_status(
                existing.setdefault("metrics", {}), existing["status"], now, previous_status
            )
            if simulated is True:
                self.simulated_agents.add(agent_id)
            elif simulated is False:
                self.simulated_agents.discard(agent_id)
            agent_copy = self._clone_agent(existing)
        self._save_state()
        if broadcast:
            self.broadcast("agent_update", agent_copy)
        return agent_copy

    def _measure(self, agent_id: str, change: Callable[[dict[str, Any]], Any]) -> None:
        """Apply a measurement to an agent and tell the clients when it changed."""
        with self.lock:
            agent = self.agents.get(agent_id)
            if agent is None:
                return
            metrics = agent.setdefault("metrics", {})
            before = agent_metrics.public(metrics)
            change(metrics)
            if agent_metrics.public(metrics) == before:
                return
            agent_copy = self._clone_agent(agent)
        self._save_state()
        self.broadcast("agent_update", agent_copy)

    def _measure_transcript(self, agent_id: str, event_name: str, payload: dict[str, Any]) -> None:
        # A subagent's events also carry the parent session's transcript, which is not its own.
        own = payload.get("agent_transcript_path")
        is_subagent = bool(payload.get("agent_id") or payload.get("subagent_id")) or event_name.startswith("Subagent")
        path = agent_metrics.transcript_file(own if own else (None if is_subagent else payload.get("transcript_path")))
        if path is None:
            return
        key = str(path)
        with self.lock:
            offset = self._transcript_offsets.get(key, 0)
        new_offset, found = agent_metrics.read_transcript(path, offset, sidechain=bool(own))

        def _add(metrics: dict[str, Any]) -> None:
            for message_id, usage in found:
                agent_metrics.add_usage(metrics, message_id, usage)

        self._measure(agent_id, _add)
        with self.lock:
            self._transcript_offsets.pop(key, None)
            self._transcript_offsets[key] = new_offset
            while len(self._transcript_offsets) > MAX_TRANSCRIPT_OFFSETS:
                del self._transcript_offsets[next(iter(self._transcript_offsets))]
        self._save_state()

    def _measure_tool(self, agent_id: str, tool: str, tool_input: Any, response: Any = None) -> None:
        self._measure(
            agent_id,
            lambda metrics: agent_metrics.apply_tool(metrics, tool, tool_input, response, utc_now_iso()),
        )

    def _hold_tool_call(self, agent_id: str, block: dict[str, Any]) -> None:
        with self.lock:
            self._open_tool_calls[str(block.get("id") or "")] = (
                agent_id,
                str(block.get("name") or "").strip(),
                block.get("input"),
            )
            while len(self._open_tool_calls) > 200:
                del self._open_tool_calls[next(iter(self._open_tool_calls))]

    def _measure_tool_results(self, content: Any, response: Any) -> None:
        for block in content if isinstance(content, list) else []:
            if not isinstance(block, dict) or block.get("type") != "tool_result":
                continue
            with self.lock:
                call = self._open_tool_calls.pop(str(block.get("tool_use_id") or ""), None)
            if call and not block.get("is_error"):
                self._measure_tool(*call, response)

    def update_agent_config(self, agent_id: str, payload: dict[str, Any]) -> tuple[bool, dict[str, Any]]:
        aid = str(agent_id or "").strip()
        if not aid:
            return False, {"ok": False, "error": "agent_id is required"}
        if aid == "pm":
            self.ensure_pm(broadcast=True)
        with self.lock:
            if aid not in self.agents:
                return False, {"ok": False, "error": f"Unknown agent_id: {aid}"}

        route_keys = ("route_primary", "route_fallback_1", "route_fallback_2", "route_fallback_3")
        routes = {
            key: str(payload[key] or "").strip()
            for key in route_keys
            if key in payload and payload[key] is not None
        }
        name = str(payload.get("name") or "").strip() or None
        role = str(payload.get("role") or "").strip() or None

        by_route = (build_models_catalog().get("by_route") or {}) if any(routes.values()) else {}

        def _resolve(route_str: str) -> tuple[str | None, str | None, str]:
            if not route_str:
                return None, None, ""
            info = by_route.get(route_str)
            if info:
                return str(info.get("model") or ""), str(info.get("provider") or ""), str(info.get("label") or route_str)
            if "," in route_str:
                ps, mp = route_str.split(",", 1)
                return mp.split("/", 1)[-1], ps, route_str
            return route_str, None, route_str

        changes: dict[str, Any] = {}
        for key, value in routes.items():
            m_name, p_label, label = _resolve(value)
            changes[key] = value
            changes[f"{key}_label"] = label
            if key == "route_primary":
                changes["model"] = m_name or None
                changes["provider"] = p_label or None

        updated = self.upsert_agent(aid, name=name, role=role, broadcast=True, **changes)

        sync_res = None
        if payload.get("sync_as_global_default") and routes:
            cur_r = _load_routing_config()
            if routes.get("route_primary"):
                cur_r["primary"] = routes["route_primary"]
            for key, cfg_key in zip(route_keys[1:], ("fallback1", "fallback2", "fallback3")):
                if key in routes:
                    cur_r[cfg_key] = routes[key]
            _save_routing_config(cur_r)
            sync_res = _sync_and_reload_ccr()

        return True, {"ok": True, "agent": updated, "sync": sync_res}

    def create_agent(self, payload: dict[str, Any]) -> dict[str, Any]:
        name = str(payload.get("name") or "").strip() or "New Agent"
        role = str(payload.get("role") or "").strip() or "Worker"
        route_primary = str(payload.get("route_primary") or "").strip()
        route_fb1 = str(payload.get("route_fallback_1") or "").strip()
        route_fb2 = str(payload.get("route_fallback_2") or "").strip()
        route_fb3 = str(payload.get("route_fallback_3") or "").strip()

        model = str(payload.get("model") or "").strip() or "claude-sonnet-4-5"
        provider = str(payload.get("provider") or "").strip() or "CLIProxyAPI"
        rp_lbl = fb1_lbl = fb2_lbl = fb3_lbl = ""
        if any((route_primary, route_fb1, route_fb2, route_fb3)):
            by_route = build_models_catalog().get("by_route") or {}
            if route_primary and route_primary in by_route:
                info = by_route[route_primary]
                model = str(info.get("model") or model)
                provider = str(info.get("provider") or provider)
                rp_lbl = str(info.get("label") or route_primary)
            elif route_primary and "," in route_primary:
                ps, mp = route_primary.split(",", 1)
                model = mp.split("/", 1)[-1]
                provider = ps
                rp_lbl = route_primary
            fb1_lbl = str((by_route.get(route_fb1) or {}).get("label") or route_fb1) if route_fb1 else ""
            fb2_lbl = str((by_route.get(route_fb2) or {}).get("label") or route_fb2) if route_fb2 else ""
            fb3_lbl = str((by_route.get(route_fb3) or {}).get("label") or route_fb3) if route_fb3 else ""

        worktree = str(payload.get("worktree") or "").strip() or self._main_branch_name()
        worktree_path = str(payload.get("worktree_path") or "").strip() or self.project_dir
        status = str(payload.get("status") or "").strip() or "Waiting"
        if status not in ("Running", "Waiting", "Blocked", "Completed"):
            status = "Waiting"

        raw_parent = payload.get("parent_id", ...)
        if raw_parent is ...:
            self.ensure_pm(broadcast=True)
            parent_id: str | None = "pm"
        elif raw_parent in (None, ""):
            parent_id = None
        else:
            parent_id = str(raw_parent)

        base_id = str(payload.get("id") or "").strip() or slugify(name)
        with self.lock:
            agent_id = base_id
            if agent_id in self.agents:
                agent_id = f"{base_id}-{short_id(4)}"
        agent = self.upsert_agent(
            agent_id,
            name=name,
            role=role,
            parent_id=parent_id,
            model=model,
            provider=provider,
            status=status,
            worktree=worktree,
            worktree_path=worktree_path,
            route_primary=route_primary,
            route_fallback_1=route_fb1,
            route_fallback_2=route_fb2,
            route_fallback_3=route_fb3,
            route_primary_label=rp_lbl,
            route_fallback_1_label=fb1_lbl,
            route_fallback_2_label=fb2_lbl,
            route_fallback_3_label=fb3_lbl,
            simulated=bool(payload.get("simulated", False)),
            broadcast=True,
        )
        self.append_message(
            agent_id,
            "system",
            f"Agent registered ({role} · {model} via {provider}) on worktree '{worktree}'.",
            broadcast=True,
        )
        self.add_activity(
            "system",
            f"Created agent {name} ({model} / {provider})",
            agent_id=agent_id,
            agent_name=name,
            broadcast=True,
        )
        return agent

    def _resolve_hook_agent_id(self, event_name: str, payload: dict[str, Any]) -> tuple[str, bool]:
        explicit_id = payload.get("agent_id") or payload.get("subagent_id")
        if isinstance(explicit_id, str) and explicit_id.strip():
            aid = explicit_id.strip()
            return aid, (aid != "pm")

        sub_type = payload.get("subagent_type") or payload.get("agent_type") or payload.get("role")
        if event_name in ("SubagentStart", "SubagentStop"):
            name_hint = payload.get("name") or sub_type or payload.get("description") or "subagent"
            aid = slugify(str(name_hint), fallback=f"sub-{short_id(4)}")
            if aid == "pm":
                aid = f"sub-{short_id(4)}"
            return aid, True

        session_id = payload.get("session_id")
        if isinstance(sub_type, str) and sub_type.strip():
            sub_slug = slugify(sub_type)
            with self.lock:
                for existing_id, existing in self.agents.items():
                    if existing_id == sub_slug or slugify(existing.get("role", "")) == sub_slug:
                        return existing_id, (existing_id != "pm")
            return sub_slug, True

        if isinstance(session_id, str) and session_id.strip():
            with self.lock:
                for existing_id, existing in self.agents.items():
                    if existing.get("session_id") == session_id:
                        return existing_id, (existing_id != "pm")

        return "pm", False

    def create_permission_request(
        self,
        agent_id: str,
        agent_name: str,
        tool_name: str,
        tool_input: Any,
        summary: str | None = None,
    ) -> dict[str, Any]:
        req_id = f"perm-{short_id(10)}"
        perm_summary = summary or summarize_tool_input(tool_name, tool_input)
        perm = {
            "request_id": req_id,
            "agent_id": agent_id,
            "agent_name": agent_name,
            "tool_name": tool_name or "Tool",
            "tool_input": tool_input if tool_input is not None else {},
            "summary": perm_summary,
            "status": "pending",
            "created_at": utc_now_iso(),
        }
        ev = threading.Event()
        with self.lock:
            self.permissions[req_id] = perm
            self.permission_events[req_id] = ev
            if len(self.permissions) > self.max_permissions:
                for old_id in list(self.permissions.keys()):
                    if self.permissions[old_id]["status"] != "pending":
                        self.permissions.pop(old_id, None)
                        self.permission_events.pop(old_id, None)
                        self.permission_decisions.pop(old_id, None)
                    if len(self.permissions) <= self.max_permissions:
                        break
        self.upsert_agent(agent_id, status="Blocked", last_tool=tool_name or "PermissionRequest")
        self.append_message(
            agent_id,
            "system",
            f"Permission required for {tool_name}: {perm_summary}",
        )
        self.add_activity(
            "permission",
            f"Permission requested ({tool_name}): {perm_summary}",
            agent_id=agent_id,
            agent_name=agent_name,
        )
        self.broadcast("permission_request", dict(perm))
        return dict(perm)

    def resolve_permission(
        self,
        request_id: str,
        decision: str,
        reason: str = "",
    ) -> dict[str, Any] | None:
        with self.lock:
            perm = self.permissions.get(request_id)
            if perm is None:
                return None
            if perm["status"] != "pending":
                result = dict(perm)
                saved = self.permission_decisions.get(request_id, {})
                result["decision"] = saved.get("decision", perm["status"])
                result["reason"] = saved.get("reason", reason)
                return result
            perm["status"] = decision
            self.permission_decisions[request_id] = {"decision": decision, "reason": reason}
            ev = self.permission_events.get(request_id)
            agent_id = perm["agent_id"]
            agent_name = perm["agent_name"]
            tool_name = perm["tool_name"]
            perm_copy = dict(perm)
            agent_exists = agent_id in self.agents

        if ev is not None:
            ev.set()

        if agent_exists:
            next_status = "Running" if decision == "allow" else "Waiting"
            self.upsert_agent(agent_id, status=next_status)
            verdict_word = "Approved" if decision == "allow" else ("Denied" if decision == "deny" else "Timed out")
            msg = f"Permission {verdict_word.lower()} for {tool_name}"
            if reason:
                msg += f" — {reason}"
            self.append_message(agent_id, "system", msg)

        self.add_activity(
            "permission",
            f"Permission {decision} for {tool_name}" + (f" ({reason})" if reason else ""),
            agent_id=agent_id,
            agent_name=agent_name,
        )
        payload = {**perm_copy, "decision": decision, "reason": reason}
        self.broadcast("permission_resolved", payload)
        return payload

    def wait_for_permission(self, request_id: str, timeout: float = 120.0) -> dict[str, Any] | None:
        with self.lock:
            if request_id not in self.permissions:
                return None
            perm = self.permissions[request_id]
            if perm["status"] != "pending":
                saved = self.permission_decisions.get(request_id, {})
                return {
                    "request_id": request_id,
                    "decision": saved.get("decision", perm["status"]),
                    "reason": saved.get("reason", ""),
                }
            ev = self.permission_events.get(request_id)

        if ev is not None:
            ev.wait(timeout=max(0.5, min(float(timeout), 600.0)))

        with self.lock:
            perm = self.permissions.get(request_id)
            if perm is None:
                return None
            if perm["status"] == "pending":
                needs_timeout_resolve = True
            else:
                needs_timeout_resolve = False
                saved = self.permission_decisions.get(request_id, {})
                return {
                    "request_id": request_id,
                    "decision": saved.get("decision", perm["status"]),
                    "reason": saved.get("reason", ""),
                }

        if needs_timeout_resolve:
            self.resolve_permission(
                request_id,
                "timeout",
                "Timed out waiting for Agentorium approval",
            )
        return {
            "request_id": request_id,
            "decision": "timeout",
            "reason": "Timed out waiting for Agentorium approval",
        }

    def ingest_hook(self, payload: dict[str, Any]) -> dict[str, Any]:
        event_name = str(
            payload.get("hook_event_name")
            or payload.get("event")
            or payload.get("hookEventName")
            or "Notification"
        ).strip()
        self.ensure_pm(broadcast=True)

        agent_id, is_subagent = self._resolve_hook_agent_id(event_name, payload)
        session_id = payload.get("session_id")
        session_id_str = str(session_id).strip() if isinstance(session_id, str) and session_id.strip() else None
        cwd = payload.get("cwd")
        cwd_str = str(cwd).strip() if isinstance(cwd, str) and cwd.strip() else None
        tool_name = str(payload.get("tool_name") or payload.get("tool") or "").strip()
        tool_input = payload.get("tool_input") if "tool_input" in payload else payload.get("input")

        name_override = payload.get("agent_name") or payload.get("name")
        role_override = payload.get("role") or payload.get("subagent_type") or payload.get("agent_type")
        model_override = payload.get("model")
        provider_override = payload.get("provider")
        parent_override: Any = ...
        if is_subagent:
            explicit_parent = payload.get("parent_id")
            if explicit_parent:
                parent_override = str(explicit_parent)
            else:
                with self.lock:
                    if agent_id not in self.agents:
                        parent_override = "pm"

        agent = self.upsert_agent(
            agent_id,
            name=str(name_override) if name_override else None,
            role=str(role_override) if role_override else None,
            parent_id=parent_override,
            model=str(model_override) if model_override else None,
            provider=str(provider_override) if provider_override else None,
            worktree_path=cwd_str,
            session_id=session_id_str,
            simulated=False if session_id_str else None,
        )
        agent_name = agent["name"]
        self._measure_transcript(agent_id, event_name, payload)

        if event_name == "SessionStart":
            source = str(payload.get("source") or "").strip()
            detail = f"Claude Code session started ({source})" if source else "Claude Code session started"
            if cwd_str:
                detail += f" in {cwd_str}"
            self.upsert_agent(agent_id, status="Waiting")
            self.append_message(agent_id, "system", detail[:500])
            self.add_activity("hook", f"SessionStart — {agent_name}", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "UserPromptSubmit":
            prompt_text = str(payload.get("prompt") or payload.get("user_prompt") or payload.get("message") or "").strip()
            self.upsert_agent(agent_id, status="Running", last_tool="Prompt")
            self._measure(agent_id, lambda m: agent_metrics.set_prompt(m, prompt_text))
            if prompt_text:
                clipped = prompt_text[:1500]
                if not self._is_recent_duplicate_message(agent_id, "user", clipped):
                    self.append_message(agent_id, "user", clipped)
                activity_msg = f"Prompt → {agent_name}: {prompt_text[:120]}"
            else:
                activity_msg = f"Prompt → {agent_name}"
            self.add_activity("prompt", activity_msg, agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "SubagentStart":
            desc = str(payload.get("description") or payload.get("prompt") or "").strip()
            self.upsert_agent(agent_id, status="Running")
            self._measure(agent_id, lambda m: agent_metrics.set_prompt(m, desc))
            text = f"Subagent started: {desc[:180]}" if desc else "Subagent started."
            self.append_message(agent_id, "system", text)
            self.add_activity("hook", f"SubagentStart — {agent_name}", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "SubagentStop":
            self.upsert_agent(agent_id, status="Completed")
            summary = str(payload.get("last_assistant_message") or payload.get("summary") or "").strip()
            if summary and not summary.lower().startswith("api error:"):
                clipped = summary[:1000]
                if not self._is_recent_duplicate_message(agent_id, "agent", clipped):
                    self.append_message(agent_id, "agent", clipped)
            self.append_message(agent_id, "system", "Subagent completed.")
            self.add_activity("hook", f"SubagentStop — {agent_name}", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "PreToolUse":
            summary = summarize_tool_input(tool_name, tool_input)
            self.upsert_agent(agent_id, status="Running", last_tool=tool_name or summary[:48])
            self.append_message(agent_id, "tool", f"▶ {summary}")
            self.add_activity("tool", f"PreToolUse: {summary}", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "PostToolUse":
            summary = summarize_tool_input(tool_name, tool_input)
            resp = payload.get("tool_response") or payload.get("tool_output")
            resp_note = ""
            if isinstance(resp, str) and resp.strip():
                resp_note = f" → {resp.strip().replace(chr(10), ' ')[:140]}"
            elif isinstance(resp, dict) and resp:
                if resp.get("error"):
                    resp_note = f" → error: {str(resp['error'])[:120]}"
                elif resp.get("exit_code") is not None:
                    resp_note = f" → exit {resp['exit_code']}"
            self.upsert_agent(agent_id, status="Running", last_tool=tool_name or summary[:48])
            self._measure_tool(agent_id, tool_name, tool_input, resp)
            self.append_message(agent_id, "tool", f"✓ {tool_name or 'Tool'}{resp_note}")
            self.add_activity("tool", f"PostToolUse: {tool_name or 'Tool'}{resp_note}", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "PermissionRequest":
            perm = self.create_permission_request(
                agent_id=agent_id,
                agent_name=agent_name,
                tool_name=tool_name or "Bash",
                tool_input=tool_input,
                summary=payload.get("summary") or payload.get("message"),
            )
            return {"ok": True, "event": event_name, "agent_id": agent_id, "request_id": perm["request_id"]}

        if event_name == "Notification":
            note = str(payload.get("message") or payload.get("title") or payload.get("notification") or "Notification received").strip()
            self.append_message(agent_id, "system", note)
            self.add_activity("hook", f"Notification: {note[:160]}", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "Stop":
            final_msg = str(payload.get("last_assistant_message") or payload.get("message") or "").strip()
            if final_msg and not final_msg.lower().startswith("api error:"):
                clipped = final_msg[:1500]
                if not self._is_recent_duplicate_message(agent_id, "agent", clipped):
                    self.append_message(agent_id, "agent", clipped)
            if final_msg.lower().startswith(("api error:", "claude usage limit reached", "you've hit your")):
                self.append_message(agent_id, "system", f"Claude CLI error: {final_msg[:600]}")
            self.upsert_agent(agent_id, status="Waiting")
            self.add_activity("hook", f"Stop — {agent_name} waiting for next prompt", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        self.add_activity("hook", f"{event_name} received", agent_id=agent_id, agent_name=agent_name)
        return {"ok": True, "event": event_name, "agent_id": agent_id}

    def set_project_dir(self, new_path: str) -> tuple[bool, str, list[dict[str, Any]]]:
        resolved = Path(new_path).expanduser().resolve()
        if not resolved.exists() or not resolved.is_dir():
            return False, f"Directory does not exist: {new_path}", []
        path_str = str(resolved)
        worktrees = scan_worktrees(path_str)
        with self.lock:
            self.project_dir = path_str
            self.worktrees = worktrees
        self._save_state()
        self.add_activity(
            "system",
            f"Project directory switched to {path_str} ({len(worktrees)} worktree(s))",
            agent_id="system",
            agent_name="System",
        )
        self.broadcast("project_changed", {"project_dir": path_str, "worktrees": worktrees})
        self.broadcast("worktrees_update", {"project_dir": path_str, "worktrees": worktrees})
        return True, path_str, worktrees

    def refresh_worktrees(self) -> dict[str, Any]:
        with self.lock:
            proj = self.project_dir
        worktrees = scan_worktrees(proj)
        with self.lock:
            self.worktrees = worktrees
        payload = {"project_dir": proj, "worktrees": worktrees}
        self.broadcast("worktrees_update", payload)
        return payload

    def refresh_pool(self) -> dict[str, dict[str, Any]]:
        pool = scan_pool()
        with self.lock:
            self.pool = pool
        self.broadcast("pool_status", pool)
        return pool

    def record_claw3d_message(
        self,
        agent_id: str | None,
        sender: str,
        text: str,
        status: str | None = None,
        agent_name: str | None = None,
    ) -> tuple[bool, dict[str, Any]]:
        clean_text = (text or "").strip()
        if not clean_text:
            return False, {"ok": False, "error": "text is required"}

        clean_sender = (sender or "").strip().lower()
        if clean_sender not in ("user", "agent", "tool", "system"):
            return False, {
                "ok": False,
                "error": "sender must be one of 'user', 'agent', 'tool', 'system'",
            }

        valid_status: str | None = None
        if status is not None and str(status).strip():
            cand = str(status).strip().title()
            if cand in ("Running", "Waiting", "Blocked", "Completed"):
                valid_status = cand

        raw_id = (agent_id or "").strip()
        if not raw_id or raw_id == "pm":
            self.ensure_pm(broadcast=True)
            target_id = "pm"
        else:
            target_id = raw_id
            with self.lock:
                exists = target_id in self.agents
            if not exists:
                self.ensure_pm(broadcast=True)
                self.upsert_agent(
                    target_id,
                    name=str(agent_name).strip() if agent_name else None,
                    parent_id="pm",
                    status=valid_status or "Waiting",
                    broadcast=True,
                )

        if valid_status is not None:
            self.upsert_agent(target_id, status=valid_status, broadcast=True)

        msg = self.append_message(target_id, clean_sender, clean_text, broadcast=True)
        if msg is None:
            return False, {"ok": False, "error": f"Failed to append message for agent {target_id}"}

        with self.lock:
            resolved_name = self.agents.get(target_id, {}).get("name", target_id)

        act_type = "tool" if clean_sender == "tool" else ("system" if clean_sender == "system" else "prompt")
        if clean_sender == "user":
            act_summary = f"[Claw3D] User → {resolved_name}: {clean_text[:120]}"
        elif clean_sender == "agent":
            act_summary = f"[Claw3D] {resolved_name}: {clean_text[:120]}"
        elif clean_sender == "tool":
            act_summary = f"[Claw3D] Tool ({resolved_name}): {clean_text[:120]}"
        else:
            act_summary = f"[Claw3D] {clean_text[:120]}"

        self.add_activity(act_type, act_summary, agent_id=target_id, agent_name=resolved_name, broadcast=True)
        return True, {"ok": True, "agent_id": target_id, "message": msg}

    def submit_prompt(self, agent_id: str | None, prompt: str, mode: str | None = None) -> tuple[bool, dict[str, Any]]:
        prompt_text = (prompt or "").strip()
        if not prompt_text:
            return False, {"error": "prompt is required"}

        if not agent_id:
            self.ensure_pm(broadcast=True)
            target_id = "pm"
        else:
            target_id = str(agent_id).strip()
            with self.lock:
                if target_id not in self.agents:
                    return False, {"error": f"Unknown agent_id: {target_id}"}

        with self.lock:
            if target_id in self._active_runs:
                return False, {"ok": False, "error": "This agent is already running a prompt. Wait for it to finish."}
            self._active_runs[target_id] = threading.Event()
            agent = self._clone_agent(self.agents[target_id])
            is_sim_agent = target_id in self.simulated_agents
            demo_active = self.demo_running
            proj_dir = self.project_dir

        user_msg = self.append_message(target_id, "user", prompt_text)
        self.upsert_agent(target_id, status="Running")
        self._measure(target_id, lambda m: agent_metrics.set_prompt(m, prompt_text))
        self.add_activity(
            "prompt",
            f"Prompt sent to {agent['name']}: {prompt_text[:120]}",
            agent_id=target_id,
            agent_name=agent["name"],
        )

        claude_bin = find_claude_cli()
        if mode == "simulated":
            use_live = False
        elif mode == "live":
            use_live = claude_bin is not None
        else:
            use_live = bool(claude_bin and not demo_active and not is_sim_agent)

        cwd = agent.get("worktree_path") or proj_dir
        if not cwd or not os.path.isdir(cwd):
            cwd = proj_dir

        worker = threading.Thread(
            target=self._run_prompt_guarded,
            args=(target_id, agent, prompt_text, use_live, claude_bin, cwd),
            daemon=True,
        )
        worker.start()

        return True, {
            "ok": True,
            "agent_id": target_id,
            "mode": "live" if use_live else "simulated",
            "message": user_msg,
        }

    def stop_agent(self, agent_id: str) -> dict[str, Any] | None:
        """Ask the agent's current run to stop; the run itself ends the CLI process tree."""
        with self.lock:
            if agent_id not in self.agents:
                return None
            stop_event = self._active_runs.get(agent_id)
            if stop_event is None:
                return {"ok": True, "agent_id": agent_id, "stopped": False}
            stop_event.set()
            pending_ids = [
                rid for rid, perm in self.permissions.items()
                if perm["status"] == "pending" and perm["agent_id"] == agent_id
            ]
        for rid in pending_ids:
            self.resolve_permission(rid, "deny", "The run was stopped by the user")
        return {"ok": True, "agent_id": agent_id, "stopped": True}

    def _report_stopped_run(self, agent_id: str, agent_name: str) -> None:
        self.append_message(agent_id, "system", "Stopped by the user.")
        self.add_activity("system", f"{agent_name} was stopped by the user.", agent_id=agent_id, agent_name=agent_name)

    def _run_prompt_guarded(self, agent_id: str, *args: Any) -> None:
        try:
            self._run_prompt_worker(agent_id, *args)
        except BaseException:
            with self.lock:
                self._active_runs.pop(agent_id, None)
            self.upsert_agent(agent_id, status="Waiting")
            raise

    def _run_prompt_worker(
        self,
        agent_id: str,
        agent_snapshot: dict[str, Any],
        prompt_text: str,
        use_live: bool,
        claude_bin: str | None,
        cwd: str,
    ) -> None:
        agent_name = agent_snapshot["name"]
        if use_live and claude_bin:
            self._run_live_claude_prompt(agent_id, agent_snapshot, prompt_text, claude_bin, cwd)
            return

        role = agent_snapshot.get("role", "Agent")
        model = agent_snapshot.get("model", "model")
        worktree = agent_snapshot.get("worktree", "main")
        low = prompt_text.lower()
        if any(k in low for k in ("test", "pytest", "qa", "verify")):
            tool_name = "Bash"
            tool_detail = "pytest -q tests/"
            reply = (
                f"[{role} · {model}] Checked test status on `{worktree}` for \"{prompt_text[:80]}\". "
                "All targeted unit checks are green; ready to run full integration verification on your command."
            )
        elif any(k in low for k in ("search", "find", "where", "repo", "scan")):
            tool_name = "Grep"
            tool_detail = "Grep pattern across workspace"
            reply = (
                f"[{role} · {model}] Scanned `{worktree}` regarding \"{prompt_text[:80]}\". "
                "Located the relevant handlers and configs — summarize or edit next?"
            )
        elif any(k in low for k in ("fix", "edit", "write", "implement", "add", "build")):
            tool_name = "Edit"
            tool_detail = f"Prepared diff on {worktree}"
            reply = (
                f"[{role} · {model}] Drafted changes on `{worktree}` for \"{prompt_text[:80]}\". "
                "Waiting for your review before pushing or running destructive commands."
            )
        else:
            tool_name = "Read"
            tool_detail = f"Inspecting context on {worktree}"
            reply = (
                f"[{role} · {model}] Received: \"{prompt_text[:100]}\". "
                f"Active on branch `{worktree}` ({agent_snapshot.get('provider', 'pool')}). "
                "Standing by with next action plan."
            )

        with self.lock:
            stop_event = self._active_runs.get(agent_id) or threading.Event()
        stopped = stop_event.wait(0.35)
        if not stopped:
            self.upsert_agent(agent_id, status="Running", last_tool=tool_name)
            self.append_message(agent_id, "tool", f"▶ {tool_name}: {tool_detail}")
            self.add_activity("tool", f"{agent_name} invoked {tool_name}: {tool_detail}", agent_id=agent_id, agent_name=agent_name)
            stopped = stop_event.wait(0.75)
        if stopped:
            self._report_stopped_run(agent_id, agent_name)
        else:
            self.append_message(agent_id, "agent", reply)
        with self.lock:
            self._active_runs.pop(agent_id, None)
        self.upsert_agent(agent_id, status="Waiting", last_tool=tool_name)
        if not stopped:
            self.add_activity("prompt", f"{agent_name} replied to prompt.", agent_id=agent_id, agent_name=agent_name)

    def _is_recent_duplicate_message(self, agent_id: str, sender: str, text: str) -> bool:
        norm = (text or "").strip()
        if not norm:
            return True
        prefix = norm[:180]
        with self.lock:
            agent = self.agents.get(agent_id)
            if not agent:
                return False
            msgs = agent.get("messages") or []
            checked = 0
            for m in reversed(msgs):
                if m.get("sender") != sender:
                    continue
                prev = str(m.get("text") or "").strip()
                if prev == norm:
                    return True
                if len(prefix) >= 180 and len(prev) >= 180 and prev[:180] == prefix:
                    return True
                checked += 1
                if checked >= 4:
                    break
        return False

    def _stream_claude_once(
        self,
        agent_id: str,
        agent_name: str,
        cmd: list[str],
        cwd: str,
        env: dict[str, str],
        timeout_seconds: float = 120.0,
        suppress_error_bubble: bool = False,
        prompt_text: str = "",
        activity: dict[str, bool] | None = None,
        stop_event: threading.Event | None = None,
    ) -> tuple[int, str, bool, bool, str]:
        stderr_chunks: list[str] = []
        streamed_texts: list[str] = []
        plain_lines: list[str] = []
        emitted_reply = False
        is_api_error = False
        error_summary = ""
        saw_result = False
        run_usage: dict[str, Any] = {}
        run_model = ""
        # Tool use id -> call; it is measured only once its result reports success.
        tool_calls: dict[str, tuple[str, Any]] = {}
        timed_out = threading.Event()
        finished = threading.Event()
        activity = {} if activity is None else activity
        pending_tools: set[str] = set()
        last_output = [time.monotonic()]

        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            cwd=cwd,
            env=env,
            creationflags=NO_WINDOW,
        )

        def _feed_stdin() -> None:
            if proc.stdin is None:
                return
            try:
                proc.stdin.reconfigure(newline="\n")
                proc.stdin.write(prompt_text)
                proc.stdin.close()
            except (OSError, ValueError):
                pass

        def _drain_stderr() -> None:
            if proc.stderr is None:
                return
            try:
                for chunk in proc.stderr:
                    stderr_chunks.append(chunk)
                    last_output[0] = time.monotonic()
            except (OSError, ValueError):
                pass

        def _watch_run() -> None:
            while not finished.wait(0.25):
                if stop_event is not None and stop_event.is_set():
                    _terminate_proc(proc)
                    return
                limit = max(timeout_seconds, TOOL_IDLE_TIMEOUT_S) if pending_tools else timeout_seconds
                if time.monotonic() - last_output[0] >= limit:
                    timed_out.set()
                    _terminate_proc(proc)
                    return

        stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
        stderr_thread.start()
        threading.Thread(target=_feed_stdin, daemon=True).start()
        threading.Thread(target=_watch_run, daemon=True).start()

        exit_code = -1
        try:
            if proc.stdout is not None:
                for raw_line in proc.stdout:
                    last_output[0] = time.monotonic()
                    line = raw_line.strip()
                    if not line:
                        continue
                    event: dict[str, Any] | None = None
                    if line.startswith("{"):
                        try:
                            parsed = _clean_json(json.loads(line))
                            if isinstance(parsed, dict):
                                event = parsed
                        except (ValueError, RecursionError):
                            event = None

                    if event is None:
                        if line.lower().startswith("api error:"):
                            is_api_error = True
                            error_summary = error_summary or line[:600]
                        else:
                            plain_lines.append(line)
                            self.append_message(agent_id, "agent", line[:4000])
                            emitted_reply = True
                        continue

                    sid = event.get("session_id")
                    if isinstance(sid, str) and sid.strip():
                        self.upsert_agent(agent_id, session_id=sid.strip())

                    etype = str(event.get("type") or "").strip().lower()
                    # A subagent's messages are measured under the subagent, not here.
                    from_subagent = bool(event.get("parent_tool_use_id"))
                    if etype == "user":
                        msg_obj = event.get("message")
                        blocks = msg_obj.get("content") if isinstance(msg_obj, dict) else None
                        for block in blocks if isinstance(blocks, list) else []:
                            if isinstance(block, dict) and block.get("type") == "tool_result":
                                call_id = str(block.get("tool_use_id") or "")
                                pending_tools.discard(call_id)
                                call = tool_calls.pop(call_id, None)
                                if call and not block.get("is_error"):
                                    self._measure_tool(agent_id, *call, event.get("tool_use_result"))
                    elif etype == "assistant":
                        ev_has_error = bool(event.get("error"))
                        msg_obj = event.get("message")
                        blocks = msg_obj.get("content") if isinstance(msg_obj, dict) else None
                        if isinstance(msg_obj, dict) and not from_subagent:
                            message_id = str(msg_obj.get("id") or "")
                            usage = msg_obj.get("usage")
                            run_model = str(msg_obj.get("model") or run_model)
                            if message_id and isinstance(usage, dict):
                                run_usage.pop(message_id, None)
                                run_usage[message_id] = usage
                            self._measure(
                                agent_id,
                                lambda m: agent_metrics.add_usage(m, message_id, usage, run_model),
                            )
                        if isinstance(blocks, list):
                            for block in blocks:
                                if not isinstance(block, dict):
                                    continue
                                btype = str(block.get("type") or "").strip().lower()
                                if btype == "tool_use":
                                    activity["tool_used"] = True
                                    pending_tools.add(str(block.get("id") or ""))
                                    tname = str(block.get("name") or "Tool").strip()
                                    tinput = block.get("input")
                                    summary = summarize_tool_input(tname, tinput)
                                    self.upsert_agent(agent_id, status="Running", last_tool=tname)
                                    if not from_subagent:
                                        tool_calls[str(block.get("id") or "")] = (tname, tinput)
                                    self.append_message(agent_id, "tool", f"▶ {summary}")
                                    self.add_activity(
                                        "tool",
                                        f"{agent_name} called {summary}",
                                        agent_id=agent_id,
                                        agent_name=agent_name,
                                    )
                                elif btype == "text":
                                    text_val = str(block.get("text") or "").strip()
                                    if not text_val:
                                        continue
                                    if ev_has_error or text_val.lower().startswith("api error:"):
                                        is_api_error = True
                                        error_summary = error_summary or text_val[:600]
                                    else:
                                        streamed_texts.append(text_val)
                                        self.append_message(agent_id, "agent", text_val[:4000])
                                        emitted_reply = True
                    elif etype == "result":
                        saw_result = True
                        self._measure(agent_id, lambda m: agent_metrics.apply_result(m, run_usage, event, run_model))
                        result_text = str(event.get("result") or "").strip()
                        if bool(event.get("is_error")) or result_text.lower().startswith("api error:"):
                            is_api_error = True
                            error_summary = (result_text or error_summary)[:600]
                            if not suppress_error_bubble and error_summary:
                                self.append_message(agent_id, "system", f"Claude CLI error: {error_summary}")
                        elif result_text:
                            joined_streamed = "\n".join(streamed_texts).strip()
                            if result_text != joined_streamed and result_text not in streamed_texts:
                                self.append_message(agent_id, "agent", result_text[:4000])
                                emitted_reply = True
                        break

            if saw_result:
                try:
                    exit_code = proc.wait(timeout=3.0)
                except subprocess.TimeoutExpired:
                    _terminate_proc(proc)
                    exit_code = 1 if is_api_error else 0
                if is_api_error and exit_code == 0:
                    exit_code = 1
            else:
                try:
                    exit_code = proc.wait(timeout=5.0)
                except subprocess.TimeoutExpired:
                    _terminate_proc(proc)
                    exit_code = -1
        finally:
            finished.set()
            if proc.poll() is None:
                _terminate_proc(proc)
            stderr_thread.join(timeout=1.5)

        if timed_out.is_set() and not saw_result:
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=timeout_seconds)

        return exit_code, "".join(stderr_chunks).strip(), emitted_reply, is_api_error, error_summary

    def list_agents_summary(self) -> dict[str, Any]:
        with self.lock:
            items = list(self.agents.values())
            proj = self.project_dir
        items.sort(key=lambda a: (0 if a.get("id") == "pm" else 1, str(a.get("id") or "").lower()))
        agents_out: list[dict[str, Any]] = []
        for a in items:
            msgs = a.get("messages") or []
            last_agent_msg = ""
            for m in reversed(msgs):
                if m.get("sender") == "agent":
                    txt = str(m.get("text") or "").strip()
                    if txt:
                        last_agent_msg = txt[:400]
                        break
            agents_out.append({
                "id": a.get("id", ""),
                "name": a.get("name", ""),
                "role": a.get("role", ""),
                "parent_id": a.get("parent_id"),
                "status": a.get("status", "Waiting"),
                "model": a.get("model", ""),
                "provider": a.get("provider", ""),
                "route_primary": a.get("route_primary", ""),
                "route_primary_label": a.get("route_primary_label", ""),
                "route_fallback_1": a.get("route_fallback_1", ""),
                "route_fallback_2": a.get("route_fallback_2", ""),
                "route_fallback_3": a.get("route_fallback_3", ""),
                "worktree": a.get("worktree", ""),
                "last_tool": a.get("last_tool", ""),
                "updated_at": a.get("updated_at", ""),
                "message_count": len(msgs),
                "last_agent_message": last_agent_msg,
            })
        return {
            "ok": True,
            "project_dir": proj,
            "count": len(agents_out),
            "agents": agents_out,
        }

    def get_agent_messages(self, agent_id: str, limit: int = 20) -> dict[str, Any] | None:
        clean_id = (agent_id or "").strip()
        lim = max(1, min(int(limit or 20), 100))
        with self.lock:
            a = self.agents.get(clean_id)
            if not a:
                return None
            msgs = [dict(m) for m in (a.get("messages") or [])[-lim:]]
            return {
                "ok": True,
                "agent_id": clean_id,
                "name": a.get("name", ""),
                "role": a.get("role", ""),
                "status": a.get("status", "Waiting"),
                "total_messages": len(a.get("messages") or []),
                "messages": msgs,
            }

    def wait_for_agent_reply(
        self,
        agent_id: str,
        after_msg_id: str = "",
        timeout: float = 120.0,
    ) -> dict[str, Any] | None:
        clean_id = (agent_id or "").strip()
        wait_s = max(1.0, min(float(timeout or 120.0), 180.0))
        with self.lock:
            if clean_id not in self.agents:
                return None
        start = time.monotonic()
        deadline = start + wait_s
        saw_running = False
        timed_out = False
        while True:
            with self.lock:
                a = self.agents.get(clean_id)
                if not a:
                    return None
                status = str(a.get("status") or "Waiting")
            if status == "Running":
                saw_running = True
            elapsed = time.monotonic() - start
            if saw_running and status != "Running":
                break
            if not saw_running and status != "Running" and elapsed >= (0.6 if after_msg_id else 0.25):
                break
            if time.monotonic() >= deadline:
                timed_out = True
                break
            time.sleep(0.25)

        with self.lock:
            a = self.agents.get(clean_id)
            if not a:
                return None
            msgs = list(a.get("messages") or [])
            status = str(a.get("status") or "Waiting")
        new_msgs: list[dict[str, Any]] = []
        if after_msg_id:
            found_idx = -1
            for i, m in enumerate(msgs):
                if m.get("id") == after_msg_id:
                    found_idx = i
                    break
            if found_idx >= 0:
                new_msgs = [dict(m) for m in msgs[found_idx + 1:]]
            else:
                new_msgs = [dict(m) for m in msgs[-10:]]
        else:
            new_msgs = [dict(m) for m in msgs[-10:]]
        last_agent_msg = ""
        for m in reversed(new_msgs):
            if m.get("sender") == "agent":
                txt = str(m.get("text") or "").strip()
                if txt:
                    last_agent_msg = txt
                    break
        return {
            "ok": True,
            "agent_id": clean_id,
            "status": status,
            "timed_out": timed_out,
            "new_messages": new_msgs,
            "last_agent_message": last_agent_msg,
        }

    def _build_mission_context_prompt(self, agent_id: str, agent_snapshot: dict[str, Any]) -> str:
        summary = self.list_agents_summary()
        proj = summary.get("project_dir") or self.project_dir
        def _clip(value: Any, limit: int = 80) -> str:
            return str(value or "").replace("\n", " ")[:limit]

        lines = [
            "# Agentorium GUI Context",
            f"You are running LIVE inside Agentorium GUI (http://127.0.0.1:{_MC_SERVER_PORT}).",
            f"Active project directory: {proj}",
            (
                f"Your identity: id='{_clip(agent_id)}', name='{_clip(agent_snapshot.get('name'))}', "
                f"role='{_clip(agent_snapshot.get('role'))}', parent_id={_clip(agent_snapshot.get('parent_id')) or None!r}, "
                f"model='{_clip(agent_snapshot.get('model'))}', provider='{_clip(agent_snapshot.get('provider'))}', "
                f"worktree='{_clip(agent_snapshot.get('worktree'))}'."
            ),
            "",
            "## Live GUI Agent Roster (all agents currently visible in Agentorium):",
        ]
        agents = summary.get("agents") or []
        used = sum(len(item) + 1 for item in lines)
        for index, a in enumerate(agents):
            mark = "  <-- YOU" if a.get("id") == agent_id else ""
            route = a.get("route_primary") or a.get("model") or ""
            line = (
                f"- id='{_clip(a.get('id'))}' | name='{_clip(a.get('name'))}' | role='{_clip(a.get('role'))}' | "
                f"parent={_clip(a.get('parent_id')) or None!r} | status={a.get('status')} | "
                f"model='{_clip(route)}' ({_clip(a.get('provider'))}){mark}"
            )
            snippet = str(a.get("last_agent_message") or "").replace("\n", " ").strip()
            if snippet and a.get("id") != agent_id:
                line += f" | last_reply='{snippet[:120]}'"
            used += len(line) + 1
            if used > MISSION_ROSTER_MAX_CHARS:
                lines.append(f"- ({len(agents) - index} more agents not listed; call list_agents to see them)")
                break
            lines.append(line)
        lines.extend([
            "",
            "## Agentorium Coordination Tools (MCP server: `mission_control`):",
            "Always use these MCP tools when the user asks about other GUI agents, asks to create a subagent harness/team in the GUI, change an agent's model/fallbacks, or delegate work to another GUI agent:",
            "- `mcp__mission_control__list_agents` — refresh the live roster of all GUI agents.",
            "- `mcp__mission_control__read_agent_messages` — read another GUI agent's chat history.",
            "- `mcp__mission_control__spawn_agent` — create a new agent card directly in the Agentorium GUI (with optional model route, fallbacks, and initial_prompt).",
            "- `mcp__mission_control__deploy_team` — deploy a full multi-agent harness/team in the Agentorium GUI.",
            "- `mcp__mission_control__send_message_to_agent` — send a task to another GUI agent and optionally wait for its reply.",
            "- `mcp__mission_control__configure_agent` — update an agent's model or Fallback #1/#2/#3 routes.",
            "- `mcp__mission_control__list_available_models` — list configured OAuth accounts, pools, and API providers with exact CCR routes and pricing (Free / Paid).",
        ])
        return "\n".join(lines)

    def _run_live_claude_prompt(
        self,
        agent_id: str,
        agent_snapshot: dict[str, Any],
        prompt_text: str,
        claude_bin: str,
        cwd: str,
    ) -> None:
        agent_name = agent_snapshot["name"]
        with self.lock:
            stop_event = self._active_runs.get(agent_id) or threading.Event()
        session_id = agent_snapshot.get("session_id")
        use_resume = isinstance(session_id, str) and bool(UUID_RE.match(session_id.strip()))

        env = os.environ.copy()
        env["MISSION_CONTROL_AGENT_ID"] = agent_id
        env["MISSION_CONTROL_URL"] = f"http://127.0.0.1:{_MC_SERVER_PORT}"
        ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")
        via_ccr = check_tcp_port("127.0.0.1", ccr_port, timeout=0.35)
        if via_ccr:
            env["ANTHROPIC_BASE_URL"] = f"http://127.0.0.1:{ccr_port}"
            env["ANTHROPIC_API_BASE_URL"] = f"http://127.0.0.1:{ccr_port}"
            env["NO_PROXY"] = "127.0.0.1,localhost,::1"
            env["no_proxy"] = "127.0.0.1,localhost,::1"
            env["CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT"] = "1"
            gw_key = _get_ccr_gateway_api_key()
            if gw_key:
                env["ANTHROPIC_API_KEY"] = gw_key
                env["ANTHROPIC_AUTH_TOKEN"] = gw_key

        mission_ctx = self._build_mission_context_prompt(agent_id, agent_snapshot)
        mcp_cfg_path = _ensure_mission_mcp_config(agent_id)

        cli_prefix = _claude_command_prefix(claude_bin)
        if cli_prefix is None:
            self.append_message(
                agent_id,
                "system",
                "Claude CLI was found only as a script shim, which cannot receive prompts safely. Install the native claude executable.",
            )
            with self.lock:
                self._active_runs.pop(agent_id, None)
            self.upsert_agent(agent_id, status="Waiting")
            return

        base_cmd = [
            *cli_prefix,
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--append-system-prompt",
            mission_ctx,
            "--system-prompt-snapshot",
            "off",
            "--mcp-config",
            str(mcp_cfg_path),
            "--allowedTools",
            "mcp__mission_control__*",
        ]

        route_note = f"via CCR :{ccr_port}" if via_ccr else "direct CLI"
        self.upsert_agent(agent_id, status="Running", last_tool="Claude CLI")
        self.append_message(agent_id, "tool", f"▶ Executing `claude -p ...` ({route_note}, stream-json)")
        self.add_activity("tool", f"Live Claude CLI prompt started ({route_note})", agent_id=agent_id, agent_name=agent_name)

        chain_raw = [
            (str(agent_snapshot.get("route_primary") or "").strip(), str(agent_snapshot.get("route_primary_label") or "").strip()),
            (str(agent_snapshot.get("route_fallback_1") or "").strip(), str(agent_snapshot.get("route_fallback_1_label") or "").strip()),
            (str(agent_snapshot.get("route_fallback_2") or "").strip(), str(agent_snapshot.get("route_fallback_2_label") or "").strip()),
            (str(agent_snapshot.get("route_fallback_3") or "").strip(), str(agent_snapshot.get("route_fallback_3_label") or "").strip()),
        ]
        chain = [(r, lbl or r) for r, lbl in chain_raw if r]
        if not chain or not via_ccr:
            chain = [("", "CCR Default")]

        try:
            exit_code = 1
            err = ""
            emitted_reply = False
            is_api_error = False
            error_summary = ""
            succeeded = False
            timed_out_final = False
            error_bubble_emitted = False
            stopped = False

            for idx, (ccr_route, route_label) in enumerate(chain):
                if stop_event.is_set():
                    stopped = True
                    break
                has_next = (idx + 1 < len(chain))
                attempt_timeout = 120.0 if has_next else 300.0
                activity: dict[str, bool] = {}
                if idx > 0:
                    self.append_message(agent_id, "system", f"⚠ Switching to fallback model #{idx}: {route_label}")
                    self.add_activity("system", f"Fallback #{idx} → {route_label}", agent_id=agent_id, agent_name=agent_name)
                attempt_base = list(base_cmd)
                if ccr_route and via_ccr:
                    cli_model = ccr_route.replace(",", "/", 1) if "," in ccr_route else ccr_route
                    attempt_base.extend(["--model", cli_model])
                attempt_cmd = list(attempt_base)
                if use_resume and idx == 0:
                    attempt_cmd.extend(["--resume", session_id.strip()])

                try:
                    exit_code, err, emitted_reply, is_api_error, error_summary = self._stream_claude_once(
                        agent_id,
                        agent_name,
                        attempt_cmd,
                        cwd,
                        env,
                        timeout_seconds=attempt_timeout,
                        suppress_error_bubble=has_next,
                        prompt_text=prompt_text,
                        activity=activity,
                        stop_event=stop_event,
                    )
                    if not has_next and is_api_error and error_summary:
                        error_bubble_emitted = True
                    if exit_code != 0 and use_resume and idx == 0 and not emitted_reply and not activity.get("tool_used") and not is_api_error and not stop_event.is_set() and "session" in err.lower():
                        self.append_message(agent_id, "system", "Previous session expired; retrying fresh session...")
                        exit_code, err, emitted_reply, is_api_error, error_summary = self._stream_claude_once(
                            agent_id,
                            agent_name,
                            attempt_base,
                            cwd,
                            env,
                            timeout_seconds=attempt_timeout,
                            suppress_error_bubble=has_next,
                            prompt_text=prompt_text,
                            activity=activity,
                            stop_event=stop_event,
                        )
                        if not has_next and is_api_error and error_summary:
                            error_bubble_emitted = True
                except subprocess.TimeoutExpired:
                    if stop_event.is_set():
                        stopped = True
                        break
                    is_api_error = False
                    error_summary = ""
                    if has_next and not activity.get("tool_used"):
                        self.append_message(
                            agent_id,
                            "system",
                            f"⚠ {route_label} timed out ({int(attempt_timeout)}s) — moving on to the next fallback...",
                        )
                        self.add_activity(
                            "system",
                            f"{route_label} timed out ({int(attempt_timeout)}s); trying next fallback.",
                            agent_id=agent_id,
                            agent_name=agent_name,
                        )
                        continue
                    self.append_message(agent_id, "system", "Claude CLI prompt timed out: no output from the CLI for too long.")
                    self.add_activity("system", f"{agent_name} prompt timed out.", agent_id=agent_id, agent_name=agent_name)
                    timed_out_final = True
                    break

                if stop_event.is_set() and not (exit_code == 0 and emitted_reply and not is_api_error):
                    stopped = True
                    break

                applog.log(
                    "INFO" if exit_code == 0 and not is_api_error else "WARN",
                    "cli",
                    f"{route_label} exit={exit_code} api_error={is_api_error} {error_summary or ''}\n{(err or '')[-2000:]}",
                )
                if exit_code == 0 and emitted_reply and not is_api_error:
                    succeeded = True
                    break

                if activity.get("tool_used"):
                    if has_next:
                        self.append_message(
                            agent_id,
                            "system",
                            "Not switching to a fallback model: tools already ran, so repeating the prompt could duplicate their effects.",
                        )
                    break

                if has_next:
                    if is_api_error and error_summary:
                        reason = error_summary[:160]
                        self.append_message(
                            agent_id,
                            "system",
                            f"⚠ {route_label} error ({reason}) — switching to the next fallback...",
                        )
                        self.add_activity(
                            "system",
                            f"{route_label} API error; trying next fallback.",
                            agent_id=agent_id,
                            agent_name=agent_name,
                        )
                    continue

            if succeeded:
                self.add_activity("prompt", f"{agent_name} live reply completed.", agent_id=agent_id, agent_name=agent_name)
            elif stopped:
                self._report_stopped_run(agent_id, agent_name)
            elif timed_out_final:
                pass
            elif is_api_error:
                if not error_bubble_emitted and error_summary:
                    self.append_message(agent_id, "system", f"Claude CLI error: {error_summary}")
                self.add_activity("system", f"Claude CLI API error on {agent_name}.", agent_id=agent_id, agent_name=agent_name)
            elif exit_code == 0 and not emitted_reply:
                self.append_message(agent_id, "system", "Claude CLI completed with no text output.")
                self.add_activity("system", f"{agent_name} returned empty output.", agent_id=agent_id, agent_name=agent_name)
            elif emitted_reply:
                self.add_activity("system", f"Claude CLI exited {exit_code}.", agent_id=agent_id, agent_name=agent_name)
            else:
                concise_err = (err.splitlines()[0] if err else "")[:600] or "no output"
                self.append_message(
                    agent_id,
                    "system",
                    f"Claude CLI returned exit code {exit_code}: {concise_err}",
                )
                self.add_activity("system", f"Claude CLI error (exit {exit_code}).", agent_id=agent_id, agent_name=agent_name)
        except OSError as exc:
            self.append_message(agent_id, "system", f"Failed to launch Claude CLI: {exc}")
            self.add_activity("system", f"Failed to launch Claude CLI: {exc}", agent_id=agent_id, agent_name=agent_name)
        except Exception as exc:
            self.append_message(agent_id, "system", f"Claude CLI streaming error: {exc}")
            self.add_activity("system", f"Claude CLI streaming error: {exc}", agent_id=agent_id, agent_name=agent_name)
        finally:
            with self.lock:
                self._active_runs.pop(agent_id, None)
            self.upsert_agent(agent_id, status="Waiting")

    def start_demo(self) -> dict[str, Any]:
        self.stop_demo(silent=True)

        with self.lock:
            self.demo_run_id += 1
            run_id = self.demo_run_id
            self.demo_stop_event = threading.Event()
            stop_ev = self.demo_stop_event
            self.demo_running = True
            proj = self.project_dir
            self.agents.clear()
            self.simulated_agents.clear()

        wt_root = proj.rstrip("/\\")
        sep = "\\" if "\\" in wt_root else "/"
        demo_specs = [
            {
                "id": "pm",
                "name": "Project Manager",
                "role": "Orchestrator & Planner",
                "parent_id": None,
                "model": "Claude Opus 4.5",
                "provider": "CLIProxyAPI #1",
                "status": "Running",
                "worktree": "main",
                "worktree_path": wt_root,
                "last_tool": "TaskCreate",
            },
            {
                "id": "arch",
                "name": "Architecture",
                "role": "System Design & Specs",
                "parent_id": "pm",
                "model": "Claude Sonnet",
                "provider": "CLIProxyAPI #2",
                "status": "Waiting",
                "worktree": "feat/arch-spec",
                "worktree_path": f"{wt_root}{sep}.worktrees{sep}arch",
                "last_tool": "",
            },
            {
                "id": "backend",
                "name": "Backend",
                "role": "API & Core Engineer",
                "parent_id": "pm",
                "model": "Qwen3-Coder-30B",
                "provider": "Modal vLLM",
                "status": "Waiting",
                "worktree": "feat/api-core",
                "worktree_path": f"{wt_root}{sep}.worktrees{sep}backend",
                "last_tool": "",
            },
            {
                "id": "researcher",
                "name": "Repo Researcher",
                "role": "Codebase Analysis",
                "parent_id": "pm",
                "model": "Gemini 2.5 Flash",
                "provider": "AI Studio",
                "status": "Waiting",
                "worktree": "feat/research",
                "worktree_path": f"{wt_root}{sep}.worktrees{sep}research",
                "last_tool": "",
            },
            {
                "id": "qa",
                "name": "QA & Test",
                "role": "Verification & Regression",
                "parent_id": "pm",
                "model": "Llama 3.3 70B",
                "provider": "Groq Free",
                "status": "Waiting",
                "worktree": "feat/qa-suite",
                "worktree_path": f"{wt_root}{sep}.worktrees{sep}qa",
                "last_tool": "",
            },
        ]

        for spec in demo_specs:
            self.upsert_agent(
                spec["id"],
                name=spec["name"],
                role=spec["role"],
                parent_id=spec["parent_id"],
                model=spec["model"],
                provider=spec["provider"],
                status=spec["status"],
                worktree=spec["worktree"],
                worktree_path=spec["worktree_path"],
                last_tool=spec["last_tool"],
                simulated=True,
                broadcast=True,
            )

        self.broadcast("demo_status", {"demo_running": True})
        self.broadcast("state_snapshot", self.snapshot())
        self.add_activity(
            "system",
            "Demo Swarm started: Project Manager + 4 specialized subagents spawned.",
            agent_id="pm",
            agent_name="Project Manager",
        )

        thread = threading.Thread(
            target=self._run_demo_swarm,
            args=(run_id, stop_ev),
            daemon=True,
        )
        with self.lock:
            self.demo_thread = thread
        thread.start()
        return {"ok": True, "demo_running": True, "agents_count": len(demo_specs)}

    def stop_demo(self, silent: bool = False) -> dict[str, Any]:
        with self.lock:
            was_running = self.demo_running
            self.demo_stop_event.set()
            self.demo_running = False
            pending_ids = [
                rid for rid, perm in self.permissions.items()
                if perm["status"] == "pending" and perm["agent_id"] in self.simulated_agents
            ]
        for rid in pending_ids:
            self.resolve_permission(rid, "timeout", "Demo swarm stopped by user")
        if not silent:
            self.broadcast("demo_status", {"demo_running": False})
            if was_running:
                self.add_activity(
                    "system",
                    "Demo Swarm stopped.",
                    agent_id="system",
                    agent_name="System",
                )
        return {"ok": True, "demo_running": False}

    def _sleep_cancelable(self, seconds: float, stop_ev: threading.Event) -> bool:
        return stop_ev.wait(timeout=seconds)

    def _run_demo_swarm(self, run_id: int, stop_ev: threading.Event) -> None:
        def active() -> bool:
            with self.lock:
                return self.demo_run_id == run_id and not stop_ev.is_set()

        def step_tool(agent_id: str, agent_name: str, tool: str, detail: str, delay: float) -> bool:
            if not active():
                return False
            self.upsert_agent(agent_id, status="Running", last_tool=tool)
            self.append_message(agent_id, "tool", f"▶ {tool}: {detail}")
            self.add_activity("tool", f"{tool}: {detail}", agent_id=agent_id, agent_name=agent_name)
            return not self._sleep_cancelable(delay, stop_ev)

        def step_msg(agent_id: str, text: str, status: str | None = None, delay: float = 0.8) -> bool:
            if not active():
                return False
            if status:
                self.upsert_agent(agent_id, status=status)
            self.append_message(agent_id, "agent", text)
            return not self._sleep_cancelable(delay, stop_ev)

        try:
            if not step_msg(
                "pm",
                "Sprint goal: ship the two-way webhook approval pipeline across 4 isolated Git worktrees.",
                status="Running",
                delay=1.2,
            ):
                return
            if not step_tool("pm", "Project Manager", "Dispatch", "Assigned tasks to Architecture, Backend, Researcher, QA", 1.2):
                return

            if not step_tool("researcher", "Repo Researcher", "Grep", "Scanning hooks/ & server.py for PermissionRequest flow", 1.1):
                return
            if not step_tool("arch", "Architecture", "Read", "Reviewing SSE event schema & state contracts", 1.1):
                return
            if not step_msg(
                "researcher",
                "Mapped 6 hook events and confirmed zero external dependencies in orchestrator core.",
                status="Running",
                delay=1.1,
            ):
                return
            if not step_tool("backend", "Backend", "Edit", "Implementing threading.Event wait/resolve bridge in server.py", 1.2):
                return
            if not step_msg(
                "arch",
                "Contract verified: PermissionRequest blocks hook subprocess cleanly until UI decision arrives.",
                status="Running",
                delay=1.2,
            ):
                return
            if not step_tool("qa", "QA & Test", "Read", "Designing end-to-end allow/deny/timeout hook scenarios", 1.1):
                return
            if not step_msg(
                "pm",
                "Good progress across all branches. Backend, request permission before running the integration test suite.",
                status="Waiting",
                delay=1.2,
            ):
                return

            if not active():
                return
            perm = self.create_permission_request(
                agent_id="backend",
                agent_name="Backend",
                tool_name="Bash",
                tool_input={
                    "command": "python -m pytest tests/test_mission_control.py -v --tb=short",
                    "cwd": "feat/api-core",
                    "description": "Execute two-way hook & SSE integration tests before merging",
                },
                summary="Bash: python -m pytest tests/test_mission_control.py -v --tb=short",
            )
            req_id = perm["request_id"]
            decision = "timeout"

            deadline = time.monotonic() + 120.0
            with self.lock:
                perm_ev = self.permission_events.get(req_id)

            while time.monotonic() < deadline:
                if stop_ev.is_set() or not active():
                    return
                if perm_ev is not None and perm_ev.wait(timeout=0.25):
                    with self.lock:
                        saved = self.permission_decisions.get(req_id, {})
                        decision = str(saved.get("decision") or "timeout")
                    break

            if not active():
                return

            if decision == "timeout":
                self.resolve_permission(req_id, "timeout", "Demo permission window timed out")

            if decision == "allow":
                if not step_tool("backend", "Backend", "Bash", "pytest tests/test_mission_control.py → 14 passed in 1.82s", 1.8):
                    return
                if not step_msg(
                    "backend",
                    "Permission approved! Integration suite passed (14/14). Ready to merge `feat/api-core`.",
                    status="Completed",
                    delay=1.3,
                ):
                    return
                if not step_tool("qa", "QA & Test", "Bash", "Running regression smoke check on SSE & /api/pool", 1.5):
                    return
                if not step_msg(
                    "qa",
                    "All regression checks green. Zero console errors or hanging threads detected.",
                    status="Completed",
                    delay=1.3,
                ):
                    return
                if not step_msg(
                    "researcher",
                    "Documentation & hook wiring index updated for final review.",
                    status="Completed",
                    delay=1.0,
                ):
                    return
                if not step_msg(
                    "arch",
                    "Architecture sign-off complete. Graph layout & contracts match spec.",
                    status="Completed",
                    delay=1.0,
                ):
                    return
                if not step_msg(
                    "pm",
                    "Demo Swarm finished! Every subagent completed its branch after live user approval.",
                    status="Completed",
                    delay=0.5,
                ):
                    return
            elif decision == "deny":
                if not step_tool("backend", "Backend", "Read", "Skipped shell execution per denial; inspecting diff statically", 1.5):
                    return
                if not step_msg(
                    "backend",
                    "Understood — command execution was denied. Static review completed with no syntax issues.",
                    status="Waiting",
                    delay=1.3,
                ):
                    return
                if not step_msg(
                    "qa",
                    "Flagged integration tests as pending manual approval.",
                    status="Waiting",
                    delay=1.1,
                ):
                    return
                if not step_msg(
                    "researcher",
                    "Repo scan summary attached for review.",
                    status="Completed",
                    delay=0.9,
                ):
                    return
                if not step_msg(
                    "arch",
                    "Spec review complete; awaiting test sign-off.",
                    status="Completed",
                    delay=0.9,
                ):
                    return
                if not step_msg(
                    "pm",
                    "Demo paused safely after permission denial. Use any agent card prompt to issue follow-up instructions.",
                    status="Waiting",
                    delay=0.5,
                ):
                    return
            else:
                if not step_msg(
                    "backend",
                    "Approval request timed out; pausing shell command safely.",
                    status="Waiting",
                    delay=0.8,
                ):
                    return
                if not step_msg(
                    "pm",
                    "Demo finished with pending approval timed out. Trigger Demo Swarm anytime to retry.",
                    status="Waiting",
                    delay=0.4,
                ):
                    return

            self.add_activity(
                "system",
                f"Demo Swarm completed (permission outcome: {decision}).",
                agent_id="pm",
                agent_name="Project Manager",
            )
        finally:
            with self.lock:
                if self.demo_run_id == run_id:
                    self.demo_running = False
                    should_broadcast = True
                else:
                    should_broadcast = False
            if should_broadcast:
                self.broadcast("demo_status", {"demo_running": False})


STATE = MissionControlState()
atexit.register(STATE.stop_watchers)


class MissionRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        if "/api/events" in (self.path or ""):
            return
        status = str(args[1]) if len(args) > 1 else ""
        polled = ("/api/state", "/api/pool", "/api/update/status", "/api/github/status", "/api/onboarding/status", "/static/")
        if not (status in ("200", "304") and any(p in (self.path or "") for p in polled)):
            level = "WARN" if status[:1] in ("4", "5") else "INFO"
            applog.log(level, "http", format % args)
        sys.stderr.write(f"[MC] {self.address_string()} - {format % args}\n")

    def _host_allowed(self, netloc: str) -> bool:
        match = re.fullmatch(r"(\[[^\]]*\]|[^:\[\]]*)(?::([0-9]{1,5}))?", netloc.strip().lower())
        if not match:
            return False
        name = match.group(1)
        port = int(match.group(2) or 80)
        if not name or port != int(self.server.server_address[1]):
            return False
        if name in ("127.0.0.1", "localhost", "[::1]"):
            return True
        bind = str(getattr(self.server, "bind_host", "") or "").strip().lower()
        if bind in ("", "0.0.0.0", "::"):
            try:
                ipaddress.ip_address(name.strip("[]"))
                return True
            except ValueError:
                return name == socket.gethostname().lower()
        return name in (bind, f"[{bind}]")

    def _origin_allowed(self) -> bool:
        origin = self.headers.get("Origin")
        if origin is None:
            return True
        try:
            parsed = urlparse(origin)
            hostname = parsed.hostname
        except ValueError:
            return False
        if parsed.scheme != "http" or origin.lower() != f"http://{parsed.netloc}".lower():
            return False
        if not self._host_allowed(parsed.netloc):
            return False
        bind = str(getattr(self.server, "bind_host", "") or "").strip().lower()
        if bind in ("", "0.0.0.0", "::") and hostname not in ("127.0.0.1", "localhost", "::1"):
            return parsed.netloc.lower() == (self.headers.get("Host") or "").strip().lower()
        return True

    def _reject(self, status: int, message: str) -> None:
        self.close_connection = True
        body = json.dumps({"ok": False, "error": message}).encode("utf-8")
        self._send_bytes(
            body,
            "application/json; charset=utf-8",
            status=status,
            cors=True,
            extra_headers={"Connection": "close"},
        )
        self._discard_input()

    def _discard_input(self) -> None:
        try:
            self.wfile.flush()
            self.connection.shutdown(socket.SHUT_WR)
            self.connection.settimeout(0.5)
            remaining = 16 * 1024 * 1024
            deadline = time.monotonic() + 3.0
            while remaining > 0 and time.monotonic() < deadline:
                chunk = self.rfile.read1(65536)
                if not chunk:
                    break
                remaining -= len(chunk)
        except (OSError, ValueError):
            pass

    def _accept_request(self) -> bool:
        hosts = self.headers.get_all("Host") or []
        if len(hosts) != 1 or not self._host_allowed(hosts[0]):
            self._reject(HTTPStatus.FORBIDDEN, "Forbidden host")
            return False
        if len(self.headers.get_all("Origin") or []) > 1 or not self._origin_allowed():
            self._reject(HTTPStatus.FORBIDDEN, "Forbidden origin")
            return False
        if self.headers.get("Transfer-Encoding") is not None:
            self._reject(HTTPStatus.BAD_REQUEST, "Transfer-Encoding is not supported")
            return False
        lengths = self.headers.get_all("Content-Length") or []
        if len(lengths) > 1 or (lengths and not re.fullmatch(r"[0-9]{1,18}", lengths[0].strip())):
            self._reject(HTTPStatus.BAD_REQUEST, "Invalid Content-Length")
            return False
        length = int(lengths[0]) if lengths else 0
        if length == 0:
            return True
        if self.command != "POST":
            self._reject(HTTPStatus.BAD_REQUEST, "Request body is not allowed")
            return False
        if length > 5 * 1024 * 1024:
            self._reject(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Payload too large")
            return False
        media_type = str(self.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
        if media_type != "application/json":
            self._reject(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, "Content-Type must be application/json")
            return False
        return True

    def _add_cors_headers(self) -> None:
        origin = self.headers.get("Origin")
        if origin and self._origin_allowed():
            self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def _send_bytes(
        self,
        body: bytes,
        content_type: str,
        status: int = HTTPStatus.OK,
        cors: bool = False,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store" if cors else "no-cache")
        if cors:
            self._add_cors_headers()
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass

    def _send_json(self, data: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8", "replace")
        self._send_bytes(body, "application/json; charset=utf-8", status=status, cors=True)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        if len(raw) != length:
            raise ValueError("Incomplete request body")
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except RecursionError:
            raise ValueError("JSON is nested too deeply")
        if not isinstance(parsed, dict):
            raise ValueError("Expected JSON object")
        return _clean_json(parsed)

    def _serve_file(self, path: Path, fallback_not_found: bool = True) -> None:
        if not path.is_file():
            if fallback_not_found:
                self._send_bytes(b"Not Found", "text/plain; charset=utf-8", status=HTTPStatus.NOT_FOUND)
            return
        try:
            body = path.read_bytes()
        except OSError:
            self._send_bytes(b"Read Error", "text/plain; charset=utf-8", status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return
        self._send_bytes(body, guess_mime_type(path), status=HTTPStatus.OK)

    def _serve_designer(self, subpath: str) -> None:
        designer_root: Path | None = None
        if (DESIGNER_DIST_DIR / "index.html").is_file():
            designer_root = DESIGNER_DIST_DIR
        elif (DESIGNER_SRC_DIR / "index.html").is_file():
            designer_root = DESIGNER_SRC_DIR

        if designer_root is None:
            self._send_bytes(
                DESIGNER_PLACEHOLDER_HTML.encode("utf-8"),
                "text/html; charset=utf-8",
                status=HTTPStatus.OK,
            )
            return

        clean_sub = subpath.lstrip("/")
        if clean_sub:
            target = safe_resolve_child(designer_root, clean_sub)
            if target is not None and target.is_file():
                self._serve_file(target)
                return
            ext = Path(clean_sub).suffix.lower()
            if ext in STATIC_EXTS:
                self._send_bytes(b"Not Found", "text/plain; charset=utf-8", status=HTTPStatus.NOT_FOUND)
                return

        index_path = designer_root / "index.html"
        try:
            html = index_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            self._send_bytes(
                DESIGNER_PLACEHOLDER_HTML.encode("utf-8"),
                "text/html; charset=utf-8",
                status=HTTPStatus.OK,
            )
            return

        html = DESIGNER_ROOT_ATTR_RE.sub(r'\1/designer/\2', html)
        self._send_bytes(html.encode("utf-8"), "text/html; charset=utf-8", status=HTTPStatus.OK)

    def _handle_sse(self) -> None:
        if self.command == "HEAD":
            self.close_connection = True
            self._send_bytes(b"", "text/event-stream; charset=utf-8", extra_headers={"Connection": "close"})
            return
        client_q = STATE.register_sse_client()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self._add_cors_headers()
        self.end_headers()

        def write_raw(chunk: bytes) -> bool:
            try:
                self.wfile.write(chunk)
                self.wfile.flush()
                return True
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                return False

        try:
            snap = json.dumps(STATE.snapshot(), ensure_ascii=False)
            if not write_raw(f"event: state_snapshot\ndata: {snap}\n\n".encode("utf-8", "replace")):
                return

            while True:
                try:
                    event_name, data = client_q.get(timeout=15.0)
                    if event_name is None:
                        return
                    payload = json.dumps(data, ensure_ascii=False)
                    frame = f"event: {event_name}\ndata: {payload}\n\n".encode("utf-8", "replace")
                    if not write_raw(frame):
                        return
                except queue.Empty:
                    if not write_raw(b": keepalive\n\n"):
                        return
        finally:
            self.close_connection = True
            STATE.unregister_sse_client(client_q)

    def send_response(self, code: int, message: str | None = None) -> None:
        self._response_started = True
        super().send_response(code, message)

    def _guarded(self, handler: Any) -> None:
        self._response_started = False
        try:
            handler()
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as exc:
            self.close_connection = True
            applog.exception("http")
            if self._response_started:
                return
            if isinstance(exc, (ValueError, RecursionError)):
                self._reject(HTTPStatus.BAD_REQUEST, "Bad request")
            else:
                self._reject(HTTPStatus.INTERNAL_SERVER_ERROR, "Internal server error")

    def do_OPTIONS(self) -> None:
        self._guarded(self._handle_options)

    def do_GET(self) -> None:
        self._guarded(self._handle_get)

    def do_POST(self) -> None:
        self._guarded(self._handle_post)

    def _handle_options(self) -> None:
        if not self._accept_request():
            return
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/") or parsed.path in ("/health", "/state", "/registry"):
            self.send_response(HTTPStatus.NO_CONTENT)
            self._add_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self._send_bytes(b"", "text/plain; charset=utf-8", status=HTTPStatus.NO_CONTENT)

    def do_HEAD(self) -> None:
        self.do_GET()

    def _handle_get(self) -> None:
        if not self._accept_request():
            return
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = parse_qs(parsed.query)

        if path == "/":
            target = STATIC_DIR / "index.html"
            if target.is_file():
                self._serve_file(target)
            else:
                self._send_bytes(b"<h1>Agentorium</h1><p>static/index.html missing</p>", "text/html; charset=utf-8")
            return

        if path in ("/office", "/office/"):
            target = STATIC_DIR / "office.html"
            if target.is_file():
                self._serve_file(target)
            else:
                self._send_bytes(b"<h1>Pixel Office</h1><p>static/office.html missing</p>", "text/html; charset=utf-8")
            return

        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            target = safe_resolve_child(STATIC_DIR, rel)
            if target is None:
                self._send_bytes(b"Forbidden", "text/plain; charset=utf-8", status=HTTPStatus.FORBIDDEN)
                return
            self._serve_file(target)
            return

        if path == "/designer" or path == "/designer/":
            self._serve_designer("")
            return
        if path.startswith("/designer/"):
            self._serve_designer(path[len("/designer/"):])
            return

        if path == "/favicon.ico":
            self._send_bytes(b"", "image/x-icon", status=HTTPStatus.NO_CONTENT)
            return

        if path == "/health":
            snap = STATE.snapshot()
            self._send_json({
                "ok": True,
                "status": "ok",
                "service": "agentorium",
                "agents": len(snap["agents"]),
            })
            return

        if path == "/state":
            snap = STATE.snapshot()
            agents_list = snap["agents"]
            active_agents = [
                a for a in agents_list
                if str(a.get("status", "")).lower() in ("running", "blocked", "active", "working")
            ]
            active_map: dict[str, str] = {
                str(a.get("id") or a.get("name") or f"agent-{idx}"): str(a.get("model") or "claude-sonnet-4-5")
                for idx, a in enumerate(active_agents or agents_list)
            }
            root_agent = next((a for a in agents_list if not a.get("parent_id")), agents_list[0] if agents_list else None)
            identity = (
                {
                    "name": root_agent.get("name") or root_agent.get("id") or "Project Manager",
                    "role": root_agent.get("role") or "Orchestrator",
                    "lane": root_agent.get("worktree") or "main",
                    "model_id": root_agent.get("model") or "claude-opus-4-5",
                }
                if root_agent
                else None
            )
            self._send_json({
                "ok": True,
                "status": "ok",
                "profileName": "Agentorium",
                "runtime": {
                    "name": "agentorium",
                    "version": UPDATER.current_version,
                    "vendor": "local",
                    "status": "ok",
                    "active_model": identity["model_id"] if identity else "claude-sonnet-4-5",
                },
                "identity": identity,
                "active": active_map,
                "project_dir": snap["project_dir"],
                "agents": agents_list,
                "activeAgents": active_agents,
                "permissions": snap["permissions"],
                "worktrees": snap["worktrees"],
            })
            return

        if path == "/registry":
            snap = STATE.snapshot()
            registry_agents = [
                {
                    "id": a.get("id"),
                    "name": a.get("name"),
                    "role": a.get("role"),
                    "model": a.get("model"),
                    "provider": a.get("provider"),
                    "status": a.get("status"),
                    "worktree": a.get("worktree"),
                }
                for a in snap["agents"]
            ]
            models_map: dict[str, dict[str, Any]] = {}
            for a in registry_agents:
                m = str(a.get("model") or "").strip()
                if m:
                    entry = models_map.setdefault(m, {"provider": a.get("provider") or "local", "agents": []})
                    entry["agents"].append(a.get("id"))
            if not models_map:
                models_map["claude-sonnet-4-5"] = {"provider": "CLIProxyAPI", "agents": []}
            self._send_json({
                "ok": True,
                "agents": registry_agents,
                "models": models_map,
            })
            return

        if path == "/api/state":
            self._send_json(STATE.snapshot())
            return

        if path == "/api/agents":
            self._send_json(STATE.list_agents_summary())
            return

        if path.startswith("/api/agents/") and path.endswith("/messages"):
            aid = path[len("/api/agents/"):-len("/messages")].strip("/")
            raw_limit = (query.get("limit") or ["20"])[0]
            try:
                lim = int(raw_limit)
            except ValueError:
                lim = 20
            res = STATE.get_agent_messages(aid, limit=lim)
            if res is None:
                self._send_json({"ok": False, "error": f"Unknown agent_id: {aid}"}, status=HTTPStatus.NOT_FOUND)
                return
            self._send_json(res)
            return

        if path.startswith("/api/agents/") and path.endswith("/wait"):
            aid = path[len("/api/agents/"):-len("/wait")].strip("/")
            after_id = str((query.get("after_msg_id") or [""])[0] or "").strip()
            raw_timeout = (query.get("timeout") or ["120"])[0]
            try:
                timeout_s = float(raw_timeout)
            except ValueError:
                timeout_s = 120.0
            res = STATE.wait_for_agent_reply(aid, after_msg_id=after_id, timeout=timeout_s)
            if res is None:
                self._send_json({"ok": False, "error": f"Unknown agent_id: {aid}"}, status=HTTPStatus.NOT_FOUND)
                return
            self._send_json(res)
            return

        if path == "/api/claw3d/status":
            self._send_json(get_claw3d_status())
            return

        if path == "/api/events":
            self._handle_sse()
            return

        if path == "/api/worktrees":
            self._send_json(STATE.refresh_worktrees())
            return

        if path == "/api/onboarding/status":
            self._send_json(onboarding.status())
            return

        if path == "/api/github/status":
            self._send_json(github_auth.status())
            return

        if path == "/api/update/status":
            self._send_json(UPDATER.payload())
            return

        if path == "/api/pool":
            self._send_json(STATE.refresh_pool())
            return

        if path == "/api/settings/providers":
            self._send_json(get_settings_providers_payload())
            return

        if path == "/api/settings/usage":
            force = (query.get("refresh") or ["0"])[0].lower() in ("1", "true", "yes")
            self._send_json(get_settings_usage_payload(force_refresh=force))
            return

        if path == "/api/settings/models-catalog":
            self._send_json(build_models_catalog())
            return

        if path == "/api/settings/oauth/status":
            self._send_json({
                "ok": True,
                "oauth_job": OAUTH_MANAGER.status(),
                "accounts": _list_cliproxy_oauth_accounts(),
                "live_cliproxy_models": _fetch_cliproxy_live_models(),
            })
            return

        if path.startswith("/api/permission/wait/"):
            req_id = path[len("/api/permission/wait/"):].strip("/")
            raw_timeout = (query.get("timeout") or ["120"])[0]
            try:
                timeout_s = float(raw_timeout)
            except ValueError:
                timeout_s = 120.0
            result = STATE.wait_for_permission(req_id, timeout=timeout_s)
            if result is None:
                self._send_json(
                    {
                        "request_id": req_id,
                        "decision": "timeout",
                        "reason": "Permission request not found",
                    },
                    status=HTTPStatus.NOT_FOUND,
                )
                return
            self._send_json(result)
            return

        self._send_json({"error": f"Not found: {path}"}, status=HTTPStatus.NOT_FOUND) if path.startswith("/api/") else self._send_bytes(
            b"Not Found", "text/plain; charset=utf-8", status=HTTPStatus.NOT_FOUND
        )

    def _handle_post(self) -> None:
        if not self._accept_request():
            return
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._reject(HTTPStatus.BAD_REQUEST, f"Invalid JSON body: {exc}")
            return

        if path.startswith(("/api/github/", "/api/log/", "/api/onboarding/")):
            if path == "/api/onboarding/install":
                self._send_json(onboarding.install(str(body.get("component") or "")))
                return
            if path == "/api/onboarding/start-services":
                start_setup_services()
                self._send_json({"ok": True})
                return
            if path == "/api/onboarding/complete":
                onboarding.set_completed(True)
                self._send_json({"ok": True})
                return
            if path == "/api/github/login":
                self._send_json(github_auth.start())
                return
            if path == "/api/github/logout":
                self._send_json(github_auth.logout())
                return
            if path == "/api/log/client":
                applog.error("ui", str(body.get("message") or "")[:2000])
                self._send_json({"ok": True})
                return
            if path == "/api/log/open":
                applog.LOG_DIR.mkdir(parents=True, exist_ok=True)
                if os.name == "nt":
                    os.startfile(applog.LOG_DIR)
                self._send_json({"ok": True})
                return

        if path.startswith("/api/update/"):
            if path == "/api/update/check":
                self._send_json(UPDATER.check())
                return
            if path == "/api/update/install":
                self._send_json(UPDATER.install())
                return
            if path == "/api/update/settings":
                interval = body.get("interval_hours")
                if interval is not None and (isinstance(interval, bool) or not isinstance(interval, (int, float))):
                    self._send_json({"ok": False, "error": "interval_hours must be a number."}, status=HTTPStatus.BAD_REQUEST)
                    return
                UPDATER.save_settings({k: body.get(k) for k in ("auto_update", "interval_hours")})
                self._send_json(UPDATER.payload())
                return

        if path in ("/api/report/preview", "/api/report/send"):
            report = _report_for_message(body)
            if report is None:
                self._send_json({"ok": False, "error": "The error message no longer exists."}, status=HTTPStatus.NOT_FOUND)
                return
            if path == "/api/report/preview":
                self._send_json({"ok": True, "report": report, "configured": reporter.configured()})
            else:
                self._send_json(reporter.submit(report))
            return

        if path == "/api/hook":
            result = STATE.ingest_hook(body)
            self._send_json(result)
            return

        if path.startswith("/api/permission/") and path.endswith("/resolve"):
            req_id = path[len("/api/permission/"):-len("/resolve")].strip("/")
            decision = str(body.get("decision") or "").strip().lower()
            if decision not in ("allow", "deny"):
                self._send_json(
                    {"ok": False, "error": "decision must be 'allow' or 'deny'"},
                    status=HTTPStatus.BAD_REQUEST,
                )
                return
            reason = str(body.get("reason") or "").strip()
            resolved = STATE.resolve_permission(req_id, decision, reason=reason)
            if resolved is None:
                self._send_json(
                    {"ok": False, "error": f"Permission request not found: {req_id}"},
                    status=HTTPStatus.NOT_FOUND,
                )
                return
            self._send_json({"ok": True, "permission": resolved})
            return

        if path == "/api/prompt":
            agent_id = body.get("agent_id")
            prompt = str(body.get("prompt") or "")
            mode = body.get("mode")
            ok, result = STATE.submit_prompt(
                str(agent_id) if agent_id is not None else None,
                prompt,
                mode=str(mode).strip().lower() if mode else None,
            )
            self._send_json(result, status=HTTPStatus.OK if ok else HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/agents":
            agent = STATE.create_agent(body)
            self._send_json({"ok": True, "agent": agent}, status=HTTPStatus.CREATED)
            return

        if path.startswith("/api/agents/") and path.endswith("/stop"):
            aid = path[len("/api/agents/"):-len("/stop")].strip("/")
            result = STATE.stop_agent(aid)
            if result is None:
                self._send_json({"ok": False, "error": f"Unknown agent_id: {aid}"}, status=HTTPStatus.NOT_FOUND)
                return
            self._send_json(result)
            return

        if path == "/api/project":
            proj_path = str(body.get("path") or "").strip()
            if not proj_path:
                self._send_json({"ok": False, "error": "path is required"}, status=HTTPStatus.BAD_REQUEST)
                return
            ok, info, worktrees = STATE.set_project_dir(proj_path)
            if not ok:
                self._send_json({"ok": False, "error": info}, status=HTTPStatus.BAD_REQUEST)
                return
            self._send_json({"ok": True, "project_dir": info, "worktrees": worktrees})
            return

        if path == "/api/prefs":
            visual_mode = str(body.get("visual_mode") or "").strip().lower()
            ok, payload = STATE.set_ui_prefs(visual_mode)
            self._send_json(payload, status=HTTPStatus.OK if ok else HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/state/reset":
            self._send_json(STATE.reset_state())
            return

        if path == "/api/team/deploy":
            team_name = str(body.get("team_name") or "Custom Team").strip()
            agents_spec = body.get("agents")
            ok, payload = STATE.deploy_team(team_name, agents_spec if isinstance(agents_spec, list) else [])
            self._send_json(payload, status=HTTPStatus.OK if ok else HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/demo/start":
            self._send_json(STATE.start_demo())
            return

        if path == "/api/demo/stop":
            self._send_json(STATE.stop_demo())
            return

        if path == "/api/claw3d/start":
            ok, payload = start_claw3d_server(wait_seconds=4.0)
            self._send_json(payload, status=HTTPStatus.OK if ok else HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/claw3d/message":
            raw_agent_id = body.get("agent_id")
            raw_sender = str(body.get("sender") or "")
            raw_text = str(body.get("text") or "")
            raw_status = body.get("status")
            raw_agent_name = body.get("agent_name")
            ok, payload = STATE.record_claw3d_message(
                str(raw_agent_id) if raw_agent_id is not None else None,
                raw_sender,
                raw_text,
                status=str(raw_status) if raw_status is not None else None,
                agent_name=str(raw_agent_name) if raw_agent_name is not None else None,
            )
            self._send_json(payload, status=HTTPStatus.OK if ok else HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/settings/api-keys":
            raw_updates = body.get("keys") if isinstance(body.get("keys"), dict) else {}
            raw_clears = body.get("clear") if isinstance(body.get("clear"), list) else []
            if any(_has_control_chars(str(v or "").strip()) for v in raw_updates.values()):
                self._send_json({"ok": False, "error": "API keys and URLs must not contain control characters."}, status=HTTPStatus.BAD_REQUEST)
                return
            changed = _update_dotenv_file(raw_updates, raw_clears)
            do_sync = body.get("sync", True)
            sync_res = _sync_and_reload_ccr() if do_sync else {"ok": True, "skipped": True}
            self._send_json({
                **get_settings_providers_payload(),
                "changed": changed,
                "sync": sync_res,
            })
            return

        if path == "/api/settings/oauth/start":
            provider = str(body.get("provider") or "").strip().lower()
            mode = str(body.get("mode") or "browser").strip().lower()
            account_name = str(body.get("account_name") or "").strip()
            ok, payload = OAUTH_MANAGER.start(provider, mode, account_name=account_name)
            self._send_json(payload, status=HTTPStatus.OK if ok else HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/settings/oauth/rename":
            filename = str(body.get("filename") or "").strip()
            new_name = str(body.get("name") or "").strip()[:80]
            if (
                not filename
                or "/" in filename
                or "\\" in filename
                or ".." in filename
                or not filename.lower().endswith(".json")
            ):
                self._send_json({"ok": False, "error": "Invalid account filename."}, status=HTTPStatus.BAD_REQUEST)
                return
            _save_account_label(filename, new_name)
            self._send_json(get_settings_providers_payload())
            return

        if path == "/api/settings/oauth/cancel":
            job = OAUTH_MANAGER.cancel()
            self._send_json({"ok": True, "oauth_job": job})
            return

        if path == "/api/settings/oauth/delete":
            filename = str(body.get("filename") or "").strip()
            ok, msg = _delete_cliproxy_oauth_account(filename)
            if not ok:
                self._send_json({"ok": False, "error": msg}, status=HTTPStatus.BAD_REQUEST)
                return
            sync_res = _sync_and_reload_ccr()
            self._send_json({
                **get_settings_providers_payload(),
                "message": msg,
                "sync": sync_res,
            })
            return

        if path == "/api/settings/api-providers/add":
            provider_id = str(body.get("provider_id") or "").strip().lower()
            api_key = str(body.get("api_key") or "").strip()
            custom_label = str(body.get("label") or "").strip()[:64]
            base_url = str(body.get("base_url") or "").strip()
            raw_models = body.get("models")
            entry_id = str(body.get("entry_id") or "").strip()

            if _has_control_chars(api_key) or _has_control_chars(base_url):
                self._send_json({"ok": False, "error": "API keys and URLs must not contain control characters."}, status=HTTPStatus.BAD_REQUEST)
                return

            spec = _API_CATALOG_MAP.get(provider_id)
            if not spec:
                self._send_json({"ok": False, "error": f"Unknown API provider: {provider_id}"}, status=HTTPStatus.BAD_REQUEST)
                return

            if isinstance(raw_models, list):
                models_list = [str(m).strip() for m in raw_models if str(m).strip()]
            elif isinstance(raw_models, str):
                models_list = [m.strip() for m in raw_models.split(",") if m.strip()]
            else:
                models_list = []

            store = _load_custom_api_providers()
            if spec.get("builtin"):
                updates: dict[str, str] = {}
                env_key = spec.get("env_key", "")
                url_env_key = spec.get("url_env_key", "")
                if spec.get("needs_url") and base_url and url_env_key and env_key and not api_key and os.environ.get(env_key):
                    current_url = os.environ.get(url_env_key, "") or str(spec.get("base_url") or "")
                    if current_url and _endpoint_changed(current_url, base_url):
                        self._send_json({"ok": False, "error": "Enter the API key again for the new endpoint host."}, status=HTTPStatus.BAD_REQUEST)
                        return
                if api_key and env_key:
                    updates[env_key] = api_key
                if spec.get("needs_url") and base_url and url_env_key:
                    updates[url_env_key] = base_url
                if updates:
                    _update_dotenv_file(updates, [])
                bl = store.setdefault("builtin_labels", {})
                if custom_label:
                    bl[provider_id] = custom_label
                elif "label" in body:
                    bl.pop(provider_id, None)
                _save_custom_api_providers(store)
            else:
                entries = list(store.get("entries") or [])
                existing = next(
                    (e for e in entries if isinstance(e, dict) and (
                        (entry_id and e.get("id") == entry_id)
                        or (not spec.get("is_custom") and e.get("provider_id") == provider_id)
                    )),
                    None,
                )
                if existing is None and not api_key:
                    self._send_json({"ok": False, "error": "Enter the API key."}, status=HTTPStatus.BAD_REQUEST)
                    return

                final_url = base_url or (existing.get("api_base_url", "") if existing else spec.get("base_url", ""))
                if not final_url.startswith(("http://", "https://")):
                    self._send_json({"ok": False, "error": "A valid http:// or https:// endpoint URL is required."}, status=HTTPStatus.BAD_REQUEST)
                    return

                if existing is not None and not api_key and _endpoint_changed(str(existing.get("api_base_url") or ""), final_url):
                    self._send_json({"ok": False, "error": "Enter the API key again for the new endpoint host."}, status=HTTPStatus.BAD_REQUEST)
                    return

                final_models = models_list or (existing.get("models") if existing else list(spec.get("models") or []))
                if not final_models:
                    self._send_json({"ok": False, "error": "Enter at least one model name."}, status=HTTPStatus.BAD_REQUEST)
                    return

                if existing is not None:
                    eid = str(existing["id"])
                    env_key = str(existing["env_key"])
                    if "label" in body:
                        existing["label"] = custom_label
                    existing["api_base_url"] = final_url
                    existing["models"] = final_models
                else:
                    if spec.get("is_custom"):
                        slug_raw = slugify(custom_label or "custom").replace("-", "_")
                        eid = f"custom-{short_id(6)}"
                        env_key = f"CUSTOM_{slug_raw.upper()}_{eid[-4:].upper()}_API_KEY"
                        ccr_name = f"custom_{slug_raw}_{eid[-4:]}"
                    else:
                        eid = f"preset:{provider_id}"
                        env_key = spec["env_key"]
                        ccr_name = provider_id
                    entries.append({
                        "id": eid,
                        "provider_id": provider_id,
                        "name": ccr_name,
                        "label": custom_label,
                        "env_key": env_key,
                        "api_base_url": final_url,
                        "models": final_models,
                    })
                if api_key:
                    _update_dotenv_file({env_key: api_key}, [])
                store["entries"] = entries
                _save_custom_api_providers(store)

            sync_res = _sync_and_reload_ccr()
            self._send_json({
                **get_settings_providers_payload(),
                "sync": sync_res,
            })
            return

        if path == "/api/settings/api-providers/delete":
            provider_id = str(body.get("provider_id") or "").strip().lower()
            entry_id = str(body.get("entry_id") or "").strip()
            spec = _API_CATALOG_MAP.get(provider_id)
            store = _load_custom_api_providers()
            clears: list[str] = []

            if spec and spec.get("builtin"):
                if spec.get("env_key"):
                    clears.append(spec["env_key"])
                if spec.get("url_env_key"):
                    clears.append(spec["url_env_key"])
                bl = store.setdefault("builtin_labels", {})
                bl.pop(provider_id, None)
            else:
                entries = list(store.get("entries") or [])
                kept = []
                for e in entries:
                    if isinstance(e, dict) and (
                        (entry_id and e.get("id") == entry_id)
                        or (not entry_id and provider_id and e.get("provider_id") == provider_id)
                    ):
                        ek = str(e.get("env_key") or "").strip()
                        if ek:
                            clears.append(ek)
                    else:
                        kept.append(e)
                store["entries"] = kept

            _save_custom_api_providers(store)
            if clears:
                _update_dotenv_file({}, clears)
            sync_res = _sync_and_reload_ccr()
            self._send_json({
                **get_settings_providers_payload(),
                "sync": sync_res,
            })
            return

        if path == "/api/settings/sync":
            sync_res = _sync_and_reload_ccr()
            self._send_json({
                **get_settings_providers_payload(),
                "sync": sync_res,
            })
            return

        if path == "/api/settings/claude-app-mode":
            mode = str(body.get("mode") or "").strip().lower()
            result = set_claude_app_mode(mode)
            self._send_json(result, status=HTTPStatus.OK if result.get("ok") else HTTPStatus.BAD_REQUEST)
            return

        if path == "/api/settings/routing":
            saved = _save_routing_config({
                "primary": body.get("primary") or "",
                "think": body.get("think") or "",
                "background": body.get("background") or "",
                "fallback1": body.get("fallback1") or "",
                "fallback2": body.get("fallback2") or "",
                "fallback3": body.get("fallback3") or "",
            })
            with STATE.lock:
                has_pm = "pm" in STATE.agents
            if has_pm and saved.get("primary"):
                STATE.update_agent_config("pm", {
                    "route_primary": saved["primary"],
                    "route_fallback_1": saved["fallback1"],
                    "route_fallback_2": saved["fallback2"],
                    "route_fallback_3": saved["fallback3"],
                    "sync_as_global_default": False,
                })
            sync_res = _sync_and_reload_ccr()
            self._send_json({
                **build_models_catalog(),
                "sync": sync_res,
            })
            return

        if path == "/api/agents/config":
            aid = str(body.get("agent_id") or "").strip()
            ok, payload = STATE.update_agent_config(aid, body)
            self._send_json(payload, status=HTTPStatus.OK if ok else HTTPStatus.BAD_REQUEST)
            return

        self._send_json({"ok": False, "error": f"Not found: {path}"}, status=HTTPStatus.NOT_FOUND)


class MissionHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = os.name != "nt"
    daemon_threads = True

    def __init__(self, server_address: tuple[str, int], handler_class: Any, bind_and_activate: bool = True) -> None:
        self.bind_host = str(server_address[0])
        super().__init__(server_address, handler_class, bind_and_activate)

    def handle_error(self, request: Any, client_address: Any) -> None:
        if not isinstance(sys.exc_info()[1], ConnectionError):
            applog.exception("http")


def create_server(host: str = "127.0.0.1", port: int = 8787) -> MissionHTTPServer:
    global _MC_SERVER_PORT
    applog.install()
    load_dotenv()
    applog.info("start", f"Agentorium v{UPDATER.current_version} on port {port} (python {sys.version.split()[0]})")
    _MC_SERVER_PORT = int(port)
    server = MissionHTTPServer((host, port), MissionRequestHandler)
    STATE.start_watchers()
    UPDATER.start(busy_check=_agents_busy, server_shutdown=server.shutdown)
    return server


def _report_for_message(body: dict[str, Any]) -> str | None:
    agent_id = str(body.get("agent_id") or "")
    message_id = str(body.get("message_id") or "")
    with STATE.lock:
        agent = STATE.agents.get(agent_id) or {}
        msg = next((m for m in agent.get("messages") or [] if m.get("id") == message_id and m.get("error")), None)
        if msg is None:
            return None
        return reporter.build_report(
            str(msg.get("text") or ""),
            str(msg.get("model") or ""),
            str(msg.get("provider") or ""),
            UPDATER.current_version,
            str(body.get("note") or ""),
        )


def _agents_busy() -> bool:
    snap = STATE.snapshot()
    if any(str(p.get("status", "")).lower() == "pending" for p in snap.get("permissions") or []):
        return True
    if any(str(a.get("status", "")).lower() in ("running", "working", "blocked") for a in snap.get("agents") or []):
        return True
    return OAUTH_MANAGER.status().get("status") in ("starting", "running", "pending", "waiting")


def main() -> None:
    load_dotenv()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", os.environ.get("MISSION_CONTROL_PORT", "8787")) or "8787")
    server = create_server(host=host, port=port)
    print(f"Agentorium running at http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Agentorium...", flush=True)
        STATE.stop_demo(silent=True)
    finally:
        STATE.stop_watchers()
        stop_claw3d_process()
        server.server_close()
    if UPDATER.exit_code:
        sys.exit(UPDATER.exit_code)


if __name__ == "__main__":
    main()
