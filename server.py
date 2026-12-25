#!/usr/bin/env python3
"""Claude Mission Control — Two-Way Orchestrator Server (Python 3.12 stdlib only).

Serves:
  - Mission Control UI (/)
  - Pixel Office (/office)
  - Agent Designer (/designer)
  - Static assets (/static/<path>)
  - REST + SSE API (/api/*) for live hooks, two-way PermissionRequests,
    prompts, Git worktrees, provider pool status, and interactive Demo Swarm.
"""

from __future__ import annotations

import json
import mimetypes
import os
import queue
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DESIGNER_DIST_DIR = BASE_DIR / "vendor" / "agent-architecture" / "dist"
DESIGNER_SRC_DIR = BASE_DIR / "vendor" / "agent-architecture"
ENV_FILE = BASE_DIR / ".env"

# Ensure consistent MIME types across Windows/Linux registries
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


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def short_id(length: int = 8) -> str:
    return uuid.uuid4().hex[:length]


def slugify(text: str, fallback: str = "agent") -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", (text or "").strip().lower()).strip("-")
    return cleaned[:32] or fallback


def load_dotenv(path: Path = ENV_FILE) -> None:
    """Load key=value pairs from .env without overriding real process env vars."""
    with _ENV_LOCK:
        if not path.is_file():
            return
        try:
            content = path.read_text(encoding="utf-8", errors="replace")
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
            seen_keys.add(key)
            # Never override pre-existing real env vars; allow refreshing keys from .env
            if key not in os.environ or key in _DOTENV_LOADED_KEYS:
                os.environ[key] = val
                _DOTENV_LOADED_KEYS.add(key)
        # Clear keys that were removed from .env (only ones we loaded from .env)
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


def find_claude_cli() -> str | None:
    found = shutil.which("claude")
    if found:
        return found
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
                return str(candidate)
    return None


def scan_pool() -> dict[str, dict[str, Any]]:
    load_dotenv()
    cliproxy_port = int(os.environ.get("CLIPROXY_PORT", "8317") or "8317")
    ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")

    cliproxy_up = check_tcp_port("127.0.0.1", cliproxy_port, timeout=0.4)
    ccr_up = check_tcp_port("127.0.0.1", ccr_port, timeout=0.4)

    groq_key = os.environ.get("GROQ_API_KEY", "")
    gemini_key = os.environ.get("GEMINI_API_KEY", "")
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


class MissionControlState:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.project_dir: str = str(BASE_DIR)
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
        self.max_messages_per_agent = 200
        self.max_activities = 300
        self.max_permissions = 100

        self.worktrees = scan_worktrees(self.project_dir)
        self.pool = scan_pool()
        self.add_activity(
            "system",
            "Mission Control server initialized and listening for Claude Code hooks.",
            agent_id="system",
            agent_name="System",
            broadcast=False,
        )

    def _clone_agent(self, agent: dict[str, Any]) -> dict[str, Any]:
        return {
            **agent,
            "messages": [dict(m) for m in agent.get("messages", [])],
        }

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            agents_list = [self._clone_agent(a) for a in self.agents.values()]
            perms_list = [dict(p) for p in self.permissions.values()]
            perms_list.reverse()  # newest first
            return {
                "project_dir": self.project_dir,
                "demo_running": self.demo_running,
                "agents": agents_list,
                "permissions": perms_list,
                "activities": [dict(a) for a in self.activities],
                "worktrees": [dict(w) for w in self.worktrees],
                "pool": {k: dict(v) for k, v in self.pool.items()},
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

    def add_activity(
        self,
        act_type: str,
        message: str,
        agent_id: str = "pm",
        agent_name: str = "Project Manager",
        broadcast: bool = True,
    ) -> dict[str, Any]:
        entry = {
            "id": f"act-{short_id(10)}",
            "ts": utc_now_iso(),
            "type": act_type,
            "agent_id": agent_id,
            "agent_name": agent_name,
            "message": message,
        }
        with self.lock:
            self.activities.insert(0, entry)
            if len(self.activities) > self.max_activities:
                del self.activities[self.max_activities:]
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
            msgs = agent.setdefault("messages", [])
            msgs.append(msg)
            if len(msgs) > self.max_messages_per_agent:
                del msgs[:-self.max_messages_per_agent]
            agent["updated_at"] = msg["ts"]
            agent_name = agent["name"]
            agent_copy = self._clone_agent(agent)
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
                self.agents["pm"] = {
                    "id": "pm",
                    "name": "Project Manager",
                    "role": "Lead Orchestrator",
                    "parent_id": None,
                    "model": "claude-opus-4-5",
                    "provider": "CLIProxyAPI #1",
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
        if created and broadcast:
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
        simulated: bool | None = None,
        broadcast: bool = True,
    ) -> dict[str, Any]:
        with self.lock:
            now = utc_now_iso()
            existing = self.agents.get(agent_id)
            if existing is None:
                resolved_parent = None if parent_id is ... else parent_id
                existing = {
                    "id": agent_id,
                    "name": name or agent_id.replace("-", " ").title(),
                    "role": role or "Subagent",
                    "parent_id": resolved_parent,
                    "model": model or "claude-sonnet-4-5",
                    "provider": provider or "Claude Code",
                    "status": status or "Running",
                    "worktree": worktree or self._main_branch_name(),
                    "worktree_path": worktree_path or self.project_dir,
                    "last_tool": last_tool or "",
                    "session_id": session_id,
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
                existing["updated_at"] = now
            if simulated is True:
                self.simulated_agents.add(agent_id)
            elif simulated is False:
                self.simulated_agents.discard(agent_id)
            agent_copy = self._clone_agent(existing)
        if broadcast:
            self.broadcast("agent_update", agent_copy)
        return agent_copy

    def create_agent(self, payload: dict[str, Any]) -> dict[str, Any]:
        name = str(payload.get("name") or "").strip() or "New Agent"
        role = str(payload.get("role") or "").strip() or "Worker"
        model = str(payload.get("model") or "").strip() or "claude-sonnet-4-5"
        provider = str(payload.get("provider") or "").strip() or "CLIProxyAPI"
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
        """Return (agent_id, is_subagent)."""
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
            # Prune oldest resolved entries if table grows too large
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
                # Timed out waiting for user decision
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
                "Timed out waiting for Mission Control approval",
            )
        return {
            "request_id": request_id,
            "decision": "timeout",
            "reason": "Timed out waiting for Mission Control approval",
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
        parent_override = payload.get("parent_id") if is_subagent else ...
        if is_subagent and (parent_override is None or parent_override == ...):
            parent_override = "pm"

        agent = self.upsert_agent(
            agent_id,
            name=str(name_override) if name_override else None,
            role=str(role_override) if role_override else None,
            parent_id=parent_override if is_subagent else ...,
            model=str(model_override) if model_override else None,
            provider=str(provider_override) if provider_override else None,
            worktree_path=cwd_str,
            session_id=session_id_str,
            simulated=False if session_id_str else None,
        )
        agent_name = agent["name"]

        if event_name == "SubagentStart":
            desc = str(payload.get("description") or payload.get("prompt") or "").strip()
            self.upsert_agent(agent_id, status="Running")
            text = f"Subagent started: {desc[:180]}" if desc else "Subagent started."
            self.append_message(agent_id, "system", text)
            self.add_activity("hook", f"SubagentStart — {agent_name}", agent_id=agent_id, agent_name=agent_name)
            return {"ok": True, "event": event_name, "agent_id": agent_id}

        if event_name == "SubagentStop":
            self.upsert_agent(agent_id, status="Completed")
            summary = str(payload.get("last_assistant_message") or payload.get("summary") or "").strip()
            if summary:
                self.append_message(agent_id, "agent", summary[:1000])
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
            if final_msg:
                self.append_message(agent_id, "agent", final_msg[:1500])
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
            agent = self._clone_agent(self.agents[target_id])
            is_sim_agent = target_id in self.simulated_agents
            demo_active = self.demo_running
            proj_dir = self.project_dir

        user_msg = self.append_message(target_id, "user", prompt_text)
        self.upsert_agent(target_id, status="Running")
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
            target=self._run_prompt_worker,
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

        # Simulated realistic response with tool call + final reply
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

        time.sleep(0.35)
        self.upsert_agent(agent_id, status="Running", last_tool=tool_name)
        self.append_message(agent_id, "tool", f"▶ {tool_name}: {tool_detail}")
        self.add_activity("tool", f"{agent_name} invoked {tool_name}: {tool_detail}", agent_id=agent_id, agent_name=agent_name)
        time.sleep(0.75)
        self.append_message(agent_id, "agent", reply)
        self.upsert_agent(agent_id, status="Waiting", last_tool=tool_name)
        self.add_activity("prompt", f"{agent_name} replied to prompt.", agent_id=agent_id, agent_name=agent_name)

    def _run_live_claude_prompt(
        self,
        agent_id: str,
        agent_snapshot: dict[str, Any],
        prompt_text: str,
        claude_bin: str,
        cwd: str,
    ) -> None:
        agent_name = agent_snapshot["name"]
        session_id = agent_snapshot.get("session_id")
        use_resume = isinstance(session_id, str) and bool(UUID_RE.match(session_id.strip()))

        env = os.environ.copy()
        ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")
        via_ccr = check_tcp_port("127.0.0.1", ccr_port, timeout=0.35)
        if via_ccr:
            env["ANTHROPIC_BASE_URL"] = f"http://127.0.0.1:{ccr_port}"

        cmd = [claude_bin, "-p", prompt_text, "--output-format", "text"]
        if use_resume:
            cmd.extend(["--resume", session_id.strip()])

        route_note = f"via CCR :{ccr_port}" if via_ccr else "direct CLI"
        self.upsert_agent(agent_id, status="Running", last_tool="Claude CLI")
        self.append_message(agent_id, "tool", f"▶ Executing `claude -p ...` ({route_note})")
        self.add_activity("tool", f"Live Claude CLI prompt started ({route_note})", agent_id=agent_id, agent_name=agent_name)

        try:
            res = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=120.0,
                cwd=cwd,
                env=env,
                creationflags=NO_WINDOW,
            )
            if res.returncode != 0 and use_resume and "session" in (res.stderr or "").lower():
                fallback_cmd = [claude_bin, "-p", prompt_text, "--output-format", "text"]
                res = subprocess.run(
                    fallback_cmd,
                    capture_output=True,
                    text=True,
                    timeout=120.0,
                    cwd=cwd,
                    env=env,
                    creationflags=NO_WINDOW,
                )
            output = (res.stdout or "").strip()
            err = (res.stderr or "").strip()
            if res.returncode == 0 and output:
                self.append_message(agent_id, "agent", output[:4000])
                self.add_activity("prompt", f"{agent_name} live reply received.", agent_id=agent_id, agent_name=agent_name)
            elif output:
                self.append_message(agent_id, "agent", output[:4000])
                self.add_activity("system", f"Claude CLI exited {res.returncode}.", agent_id=agent_id, agent_name=agent_name)
            else:
                self.append_message(
                    agent_id,
                    "system",
                    f"Claude CLI returned exit code {res.returncode}: {err[:600] or 'no output'}",
                )
                self.add_activity("system", f"Claude CLI error (exit {res.returncode}).", agent_id=agent_id, agent_name=agent_name)
        except subprocess.TimeoutExpired:
            self.append_message(agent_id, "system", "Claude CLI prompt timed out after 120s.")
            self.add_activity("system", f"{agent_name} prompt timed out.", agent_id=agent_id, agent_name=agent_name)
        except OSError as exc:
            self.append_message(agent_id, "system", f"Failed to launch Claude CLI: {exc}")
            self.add_activity("system", f"Failed to launch Claude CLI: {exc}", agent_id=agent_id, agent_name=agent_name)
        finally:
            self.upsert_agent(agent_id, status="Waiting")

    def start_demo(self) -> dict[str, Any]:
        # Stop any active demo run cleanly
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
            "Demo Raj started: Project Manager + 4 specialized subagents spawned.",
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
                    "Demo Raj stopped.",
                    agent_id="system",
                    agent_name="System",
                )
        return {"ok": True, "demo_running": False}

    def _sleep_cancelable(self, seconds: float, stop_ev: threading.Event) -> bool:
        """Sleep up to `seconds`; return True if cancelled."""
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
            # Wave 1: PM dispatches tasks
            if not step_msg(
                "pm",
                "Sprint goal: ship the two-way webhook approval pipeline across 4 isolated Git worktrees.",
                status="Running",
                delay=1.2,
            ):
                return
            if not step_tool("pm", "Project Manager", "Dispatch", "Assigned tasks to Architecture, Backend, Researcher, QA", 1.2):
                return

            # Wave 2: Parallel kickoff updates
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

            # Wave 3: Real interactive PermissionRequest (genuinely waits for Approve/Deny!)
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

            # Wait up to 120s for user click OR demo stop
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

            # Wave 4: Continue based on real decision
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
                    "Demo finished with pending approval timed out. Trigger Demo Raj anytime to retry.",
                    status="Waiting",
                    delay=0.4,
                ):
                    return

            self.add_activity(
                "system",
                f"Demo Raj completed (permission outcome: {decision}).",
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


class MissionRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:
        if "/api/events" in (self.path or ""):
            return
        sys.stderr.write(f"[MC] {self.address_string()} - {format % args}\n")

    def _add_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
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
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._send_bytes(body, "application/json; charset=utf-8", status=status, cors=True)

    def _read_json_body(self) -> dict[str, Any]:
        length_str = self.headers.get("Content-Length")
        if not length_str:
            return {}
        try:
            length = int(length_str)
        except ValueError:
            raise ValueError("Invalid Content-Length")
        if length <= 0:
            return {}
        if length > 5 * 1024 * 1024:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length)
        if not raw:
            return {}
        parsed = json.loads(raw.decode("utf-8"))
        if not isinstance(parsed, dict):
            raise ValueError("Expected JSON object")
        return parsed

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

        # Ensure root-relative asset references (e.g. /assets/index.js) resolve under /designer/
        html = DESIGNER_ROOT_ATTR_RE.sub(r'\1/designer/\2', html)
        self._send_bytes(html.encode("utf-8"), "text/html; charset=utf-8", status=HTTPStatus.OK)

    def _handle_sse(self) -> None:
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
            if not write_raw(f"event: state_snapshot\ndata: {snap}\n\n".encode("utf-8")):
                return

            while True:
                try:
                    event_name, data = client_q.get(timeout=15.0)
                    payload = json.dumps(data, ensure_ascii=False)
                    frame = f"event: {event_name}\ndata: {payload}\n\n".encode("utf-8")
                    if not write_raw(frame):
                        return
                except queue.Empty:
                    if not write_raw(b": keepalive\n\n"):
                        return
        finally:
            STATE.unregister_sse_client(client_q)

    def do_OPTIONS(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path.startswith("/api/"):
            self.send_response(HTTPStatus.NO_CONTENT)
            self._add_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self._send_bytes(b"", "text/plain; charset=utf-8", status=HTTPStatus.NO_CONTENT)

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        query = parse_qs(parsed.query)

        # HTML & static routes
        if path == "/":
            target = STATIC_DIR / "index.html"
            if target.is_file():
                self._serve_file(target)
            else:
                self._send_bytes(b"<h1>Claude Mission Control</h1><p>static/index.html missing</p>", "text/html; charset=utf-8")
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

        # API GET routes
        if path == "/api/state":
            self._send_json(STATE.snapshot())
            return

        if path == "/api/events":
            self._handle_sse()
            return

        if path == "/api/worktrees":
            self._send_json(STATE.refresh_worktrees())
            return

        if path == "/api/pool":
            self._send_json(STATE.refresh_pool())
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

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        try:
            body = self._read_json_body()
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json({"ok": False, "error": f"Invalid JSON body: {exc}"}, status=HTTPStatus.BAD_REQUEST)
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

        if path == "/api/demo/start":
            self._send_json(STATE.start_demo())
            return

        if path == "/api/demo/stop":
            self._send_json(STATE.stop_demo())
            return

        self._send_json({"ok": False, "error": f"Not found: {path}"}, status=HTTPStatus.NOT_FOUND)


class MissionHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True


def main() -> None:
    load_dotenv()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", os.environ.get("MISSION_CONTROL_PORT", "8787")) or "8787")
    server = MissionHTTPServer((host, port), MissionRequestHandler)
    print(f"Claude Mission Control running at http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Claude Mission Control...", flush=True)
        STATE.stop_demo(silent=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
