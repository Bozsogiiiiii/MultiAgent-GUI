#!/usr/bin/env python3

from __future__ import annotations

import importlib.util
import json
import os
import py_compile
import queue
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import tomllib
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
SERVER_PY = REPO_ROOT / "server.py"
HOOK_PY = REPO_ROOT / "hooks" / "mission_hook.py"
# The Agent Designer is an optional local clone; without its build the server shows a placeholder page.
DESIGNER_BUILT = (REPO_ROOT / "vendor" / "agent-architecture" / "dist" / "index.html").is_file()
DESIGNER_MARKER = "Agent Architecture" if DESIGNER_BUILT else "Agent Designer"

EXPECTED_POOL_KEYS = {
    "cliproxy",
    "ccr",
    "opencode_go",
    "nvidia",
    "github_models",
    "cerebras",
    "mistral",
    "groq",
    "ai_studio",
    "openrouter",
    "modal_vllm",
    "claude_cli",
}


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _http_request(
    url: str,
    method: str = "GET",
    json_body: dict[str, Any] | None = None,
    timeout: float = 10.0,
) -> tuple[int, dict[str, str], bytes]:
    data = None
    headers: dict[str, str] = {}
    if json_body is not None:
        data = json.dumps(json_body).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, resp_headers, resp.read()
    except urllib.error.HTTPError as exc:
        resp_headers = {k.lower(): v for k, v in exc.headers.items()}
        return exc.code, resp_headers, exc.read()


def _http_json(
    url: str,
    method: str = "GET",
    json_body: dict[str, Any] | None = None,
    timeout: float = 10.0,
) -> tuple[int, Any]:
    status, _headers, body = _http_request(url, method=method, json_body=json_body, timeout=timeout)
    return status, json.loads(body.decode("utf-8")) if body else None


class SSEReader:
    def __init__(self, url: str) -> None:
        self.url = url
        self.events: queue.Queue[tuple[str, Any]] = queue.Queue()
        self._stop = threading.Event()
        self._resp: Any = None
        self._thread = threading.Thread(target=self._run, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._resp is not None:
            try:
                self._resp.close()
            except Exception:
                pass
        self._thread.join(timeout=2.0)

    def _run(self) -> None:
        req = urllib.request.Request(self.url, headers={"Accept": "text/event-stream"})
        try:
            self._resp = urllib.request.urlopen(req, timeout=20.0)
            event_name = "message"
            data_lines: list[str] = []
            while not self._stop.is_set():
                raw = self._resp.readline()
                if not raw:
                    break
                line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
                if line.startswith(":"):
                    continue
                if line == "":
                    if data_lines:
                        raw_data = "\n".join(data_lines)
                        try:
                            parsed = json.loads(raw_data)
                        except json.JSONDecodeError:
                            parsed = raw_data
                        self.events.put((event_name, parsed))
                    event_name = "message"
                    data_lines = []
                elif line.startswith("event:"):
                    event_name = line[len("event:"):].strip()
                elif line.startswith("data:"):
                    data_lines.append(line[len("data:"):].strip())
        except Exception:
            pass

    def wait_for(
        self,
        expected_event: str,
        predicate: Any = None,
        timeout: float = 10.0,
    ) -> Any:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            remaining = max(0.05, deadline - time.monotonic())
            try:
                ev_name, payload = self.events.get(timeout=min(0.25, remaining))
            except queue.Empty:
                continue
            if ev_name == expected_event:
                if predicate is None or predicate(payload):
                    return payload
        raise AssertionError(f"Timed out waiting for SSE event '{expected_event}'")


class TestStaticAndConfigs(unittest.TestCase):
    def test_required_files_exist(self) -> None:
        required = [
            "configs/cliproxy-config.yaml",
            "configs/ccr-config.json",
            "configs/claude-hooks.json",
            "hooks/mission_hook.py",
            "modal_vllm.py",
            "server.py",
            "updater.py",
            "reporter.py",
            "applog.py",
            "errorcodes.py",
            "github_auth.py",
            "onboarding.py",
            "configs/github.json",
            "configs/report.json",
            "VERSION",
            "static/index.html",
            "static/styles.css",
            "static/app.js",
            "start.ps1",
            "static/office.html",
            "static/office.js",
            "scripts/install-hooks.ps1",
            "scripts/sync-ccr-config.py",
            "static/office3d.js",
            "static/office2d_embed.js",
            "static/vendor/three/three.module.js",
            "static/vendor/three/three.core.js",
            "static/vendor/three/OrbitControls.js",
        ]
        for rel in required:
            p = REPO_ROOT / rel
            self.assertTrue(p.exists(), f"Required file missing: {rel}")

    def test_json_configs_valid(self) -> None:
        ccr = json.loads((REPO_ROOT / "configs" / "ccr-config.json").read_text(encoding="utf-8"))
        self.assertEqual(ccr.get("HOST"), "127.0.0.1")
        self.assertEqual(ccr.get("PORT"), 3456)
        provider_names = {p["name"] for p in ccr.get("Providers", [])}
        self.assertTrue(
            {
                "cliproxy",
                "opencode_go",
                "nvidia",
                "github_models",
                "cerebras",
                "mistral",
                "groq",
                "gemini",
                "modal_vllm",
                "openrouter",
            }.issubset(provider_names)
        )
        self.assertIn("default", ccr.get("Router", {}))
        self.assertEqual(ccr.get("Router", {}).get("background"), "cerebras,qwen-3.8-27b")

        hooks_cfg = json.loads((REPO_ROOT / "configs" / "claude-hooks.json").read_text(encoding="utf-8"))
        hooks = hooks_cfg.get("hooks", {})
        for ev in (
            "SessionStart",
            "UserPromptSubmit",
            "SubagentStart",
            "SubagentStop",
            "PreToolUse",
            "PostToolUse",
            "PermissionRequest",
            "Stop",
        ):
            self.assertIn(ev, hooks, f"Missing hook event in claude-hooks.json: {ev}")

    def test_yaml_config_valid(self) -> None:
        yaml_path = REPO_ROOT / "configs" / "cliproxy-config.yaml"
        text = yaml_path.read_text(encoding="utf-8")
        self.assertIn("127.0.0.1", text)
        self.assertIn("8317", text)
        self.assertIn("round-robin", text)

        cliproxy_exe = REPO_ROOT / "bin" / "cliproxyapi.exe"
        if cliproxy_exe.is_file():
            proc = subprocess.run(
                [str(cliproxy_exe), "-config", str(yaml_path), "-check-config"],
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc.returncode, 0, f"cliproxyapi -check-config failed: {proc.stderr}")
            report = json.loads(proc.stdout)
            self.assertTrue(report.get("valid"), f"Invalid cliproxy config: {report}")
            self.assertEqual(report.get("errors"), [])

    def test_python_files_compile(self) -> None:
        files = ["server.py", "hooks/mission_hook.py", "modal_vllm.py", "scripts/sync-ccr-config.py"]
        if (REPO_ROOT / "desktop_app.py").is_file():
            files.append("desktop_app.py")
        for rel in files:
            py_compile.compile(str(REPO_ROOT / rel), doraise=True)

    def test_powershell_scripts_parse(self) -> None:
        if os.name != "nt":
            self.skipTest("PowerShell AST check is Windows-specific")
        for rel in ("start.ps1", "scripts/install-hooks.ps1"):
            full = str(REPO_ROOT / rel)
            ps_cmd = (
                f"$t=$null; $e=$null; "
                f"[void][System.Management.Automation.Language.Parser]::ParseFile('{full}', [ref]$t, [ref]$e); "
                f"if ($e.Count -gt 0) {{ $e | ForEach-Object {{ Write-Error $_.Message }}; exit 1 }}"
            )
            proc = subprocess.run(
                ["powershell", "-NoProfile", "-Command", ps_cmd],
                capture_output=True,
                text=True,
                timeout=15,
            )
            self.assertEqual(proc.returncode, 0, f"PS parse errors in {rel}: {proc.stderr}")


class TestMissionControlIntegration(unittest.TestCase):
    proc: subprocess.Popen[str]
    port: int
    base_url: str
    _state_backup: bytes | None = None
    _state_existed: bool = False

    @classmethod
    def setUpClass(cls) -> None:
        state_file = REPO_ROOT / "data" / "mission_state.json"
        if state_file.is_file():
            cls._state_existed = True
            cls._state_backup = state_file.read_bytes()
            state_file.unlink()
        else:
            cls._state_existed = False
            cls._state_backup = None

        cls.port = _find_free_port()
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        env = os.environ.copy()
        env["PORT"] = str(cls.port)
        env["HOST"] = "127.0.0.1"
        env["MISSION_CONTROL_NO_UPDATE"] = "1"
        cls.proc = subprocess.Popen(
            [sys.executable, str(SERVER_PY)],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.monotonic() + 10.0
        last_err: Exception | None = None
        while time.monotonic() < deadline:
            if cls.proc.poll() is not None:
                raise RuntimeError(f"server.py exited early ({cls.proc.returncode})")
            try:
                status, _data = _http_json(f"{cls.base_url}/api/state", timeout=1.5)
                if status == 200:
                    return
            except Exception as exc:
                last_err = exc
                time.sleep(0.15)
        cls.tearDownClass()
        raise RuntimeError(f"Timed out waiting for server.py on port {cls.port}: {last_err}")

    @classmethod
    def tearDownClass(cls) -> None:
        if getattr(cls, "proc", None) is not None:
            try:
                _http_request(f"{cls.base_url}/api/demo/stop", method="POST", json_body={}, timeout=2.0)
            except Exception:
                pass
            cls.proc.terminate()
            try:
                cls.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                cls.proc.kill()
                cls.proc.wait(timeout=3)
            for pipe in (cls.proc.stdout, cls.proc.stderr):
                if pipe:
                    try:
                        pipe.close()
                    except Exception:
                        pass
        state_file = REPO_ROOT / "data" / "mission_state.json"
        if cls._state_existed and cls._state_backup is not None:
            state_file.parent.mkdir(parents=True, exist_ok=True)
            state_file.write_bytes(cls._state_backup)
        elif state_file.is_file():
            try:
                state_file.unlink()
            except OSError:
                pass

    def _run_hook(
        self,
        payload: dict[str, Any],
        url: str | None = None,
        extra_args: list[str] | None = None,
        timeout: float = 15.0,
    ) -> subprocess.CompletedProcess[str]:
        env = os.environ.copy()
        env["MISSION_CONTROL_URL"] = url or self.base_url
        cmd = [sys.executable, str(HOOK_PY)] + (extra_args or [])
        return subprocess.run(
            cmd,
            input=json.dumps(payload),
            capture_output=True,
            text=True,
            env=env,
            timeout=timeout,
        )

    def test_01_static_and_html_routes(self) -> None:
        routes = [
            ("/", "text/html", "Agentorium"),
            ("/static/styles.css", "text/css", "--"),
            ("/static/app.js", "javascript", "EventSource"),
            ("/static/loom.js", "javascript", "mount"),
            ("/static/office3d.js", "javascript", "MissionOffice3D"),
            ("/static/office2d_embed.js", "javascript", "MissionOffice2D"),
            ("/static/vendor/three/three.module.js", "javascript", "three.core.js"),
            ("/static/vendor/three/three.core.js", "javascript", "REVISION"),
            ("/static/vendor/three/OrbitControls.js", "javascript", "./three.module.js"),
            ("/office", "text/html", "<canvas"),
            ("/static/office.js", "javascript", "EventSource"),
            ("/designer", "text/html", DESIGNER_MARKER),
            ("/designer/", "text/html", DESIGNER_MARKER),
        ]
        for path, mime_part, marker in routes:
            status, headers, body = _http_request(f"{self.base_url}{path}")
            self.assertEqual(status, 200, f"GET {path} returned {status}")
            self.assertIn(mime_part, headers.get("content-type", ""), f"Bad MIME on {path}: {headers}")
            text = body.decode("utf-8", errors="replace")
            self.assertIn(marker, text, f"Expected marker '{marker}' not found in {path}")

        _st, _hdr, designer_body = _http_request(f"{self.base_url}/designer")
        designer_html = designer_body.decode("utf-8", errors="replace")
        local_assets = re.findall(r'(?:src|href)=["\']((?:/designer/|\./)[^"\']+\.(?:js|css|svg|png))["\']', designer_html)
        for asset in set(local_assets):
            asset_path = asset if asset.startswith("/") else f"/designer/{asset.lstrip('./')}"
            st, _h, _b = _http_request(f"{self.base_url}{asset_path}")
            self.assertEqual(st, 200, f"Designer asset returned {st}: {asset_path}")

        st, _h, _b = _http_request(f"{self.base_url}/static/..%2Fserver.py")
        self.assertIn(st, (403, 404), f"Traversal should be blocked, got {st}")

    def test_02_api_contracts(self) -> None:
        st, state = _http_json(f"{self.base_url}/api/state")
        self.assertEqual(st, 200)
        for key in ("project_dir", "ui_prefs", "demo_running", "agents", "permissions", "activities", "worktrees", "pool"):
            self.assertIn(key, state, f"Missing key in /api/state: {key}")
        self.assertIsInstance(state["ui_prefs"], dict)
        self.assertIn(state["ui_prefs"].get("visual_mode"), ("loom", "normal", "office3d", "office2d"))
        self.assertIsInstance(state["agents"], list)
        self.assertIsInstance(state["permissions"], list)
        self.assertIsInstance(state["activities"], list)
        self.assertIsInstance(state["worktrees"], list)
        self.assertIsInstance(state["demo_running"], bool)

        st, pool = _http_json(f"{self.base_url}/api/pool")
        self.assertEqual(st, 200)
        self.assertEqual(set(pool.keys()), EXPECTED_POOL_KEYS)
        for k, entry in pool.items():
            self.assertIn("label", entry, f"Missing label in pool.{k}")
            self.assertIn(entry.get("status"), ("online", "offline", "configured", "unconfigured"))
            self.assertIn("detail", entry)

        st, worktrees_resp = _http_json(f"{self.base_url}/api/worktrees")
        self.assertEqual(st, 200)
        if isinstance(worktrees_resp, dict):
            self.assertIn("worktrees", worktrees_resp)
            self.assertIsInstance(worktrees_resp["worktrees"], list)
        else:
            self.assertIsInstance(worktrees_resp, list)

        st, claw_status = _http_json(f"{self.base_url}/api/claw3d/status")
        self.assertEqual(st, 200)
        for key in ("installed", "built", "running", "port", "url", "bridge_running", "bridge_port"):
            self.assertIn(key, claw_status, f"Missing key in /api/claw3d/status: {key}")
        self.assertIsInstance(claw_status["installed"], bool)
        self.assertIsInstance(claw_status["built"], bool)
        self.assertIsInstance(claw_status["running"], bool)
        self.assertIsInstance(claw_status["port"], int)
        self.assertIsInstance(claw_status["bridge_running"], bool)
        self.assertIsInstance(claw_status["bridge_port"], int)
        self.assertTrue(str(claw_status["url"]).startswith("http://127.0.0.1:"))

        st, health = _http_json(f"{self.base_url}/health")
        self.assertEqual(st, 200)
        self.assertTrue(health.get("ok"))
        self.assertEqual(health.get("status"), "ok")
        self.assertEqual(health.get("service"), "agentorium")
        self.assertIsInstance(health.get("agents"), int)

        st, rt_state = _http_json(f"{self.base_url}/state")
        self.assertEqual(st, 200)
        self.assertTrue(rt_state.get("ok"))
        self.assertEqual(rt_state.get("status"), "ok")
        for key in ("project_dir", "agents", "activeAgents", "active", "runtime", "permissions", "worktrees"):
            self.assertIn(key, rt_state, f"Missing key in /state: {key}")
        self.assertIsInstance(rt_state["agents"], list)
        self.assertIsInstance(rt_state["activeAgents"], list)
        self.assertIsInstance(rt_state["active"], dict)

        st, registry = _http_json(f"{self.base_url}/registry")
        self.assertEqual(st, 200)
        self.assertTrue(registry.get("ok"))
        self.assertIsInstance(registry.get("agents"), list)
        self.assertIsInstance(registry.get("models"), dict)

    def test_03_sse_and_two_way_hooks_allow_and_deny(self) -> None:
        sse = SSEReader(f"{self.base_url}/api/events")
        sse.start()
        try:
            snap = sse.wait_for("state_snapshot", timeout=5.0)
            self.assertIn("agents", snap)
            self.assertIn("pool", snap)

            res = self._run_hook({
                "hook_event_name": "SessionStart",
                "source": "startup",
                "cwd": str(REPO_ROOT),
            })
            self.assertEqual(res.returncode, 0, res.stderr)
            ev_sess = sse.wait_for("agent_update", lambda a: a.get("id") == "pm" and a.get("status") == "Waiting", timeout=5.0)
            self.assertEqual(ev_sess["status"], "Waiting")

            res = self._run_hook({
                "hook_event_name": "UserPromptSubmit",
                "prompt": "Hello from Claude CLI session hook test",
                "cwd": str(REPO_ROOT),
            })
            self.assertEqual(res.returncode, 0, res.stderr)
            ev_prompt_agent = sse.wait_for(
                "agent_update",
                lambda a: a.get("id") == "pm" and a.get("status") == "Running" and a.get("last_tool") == "Prompt",
                timeout=5.0,
            )
            self.assertEqual(ev_prompt_agent["last_tool"], "Prompt")
            sse.wait_for(
                "chat_message",
                lambda m: m.get("agent_id") == "pm" and "Hello from Claude CLI session hook test" in str(m.get("message", {}).get("text", "")),
                timeout=5.0,
            )

            agent_id = "hook-worker-1"
            res = self._run_hook({
                "hook_event_name": "SubagentStart",
                "agent_id": agent_id,
                "agent_name": "Hook Test Agent",
                "role": "Integration Tester",
                "parent_id": "pm",
                "model": "claude-sonnet-4-5",
                "provider": "CLIProxyAPI",
                "worktree": "feat/hook-test",
            })
            self.assertEqual(res.returncode, 0, res.stderr)
            ev_agent = sse.wait_for("agent_update", lambda a: a.get("id") == agent_id, timeout=5.0)
            self.assertEqual(ev_agent["status"], "Running")
            for field in ("id", "name", "role", "parent_id", "model", "provider", "status", "worktree", "last_tool", "messages"):
                self.assertIn(field, ev_agent)
            _st, st_after_hook = _http_json(f"{self.base_url}/api/state")
            pm = next((a for a in st_after_hook["agents"] if a["id"] == "pm"), None)
            self.assertIsNotNone(pm, "Root 'pm' agent should be auto-created on first hook")

            res = self._run_hook({
                "hook_event_name": "PreToolUse",
                "agent_id": agent_id,
                "tool_name": "Edit",
                "tool_input": {"file_path": "server.py"},
            })
            self.assertEqual(res.returncode, 0, res.stderr)
            ev_pre = sse.wait_for(
                "agent_update",
                lambda a: a.get("id") == agent_id and "Edit" in str(a.get("last_tool", "")),
                timeout=5.0,
            )
            self.assertEqual(ev_pre["status"], "Running")

            res = self._run_hook({
                "hook_event_name": "PostToolUse",
                "agent_id": agent_id,
                "tool_name": "Edit",
                "tool_response": "Updated successfully",
            })
            self.assertEqual(res.returncode, 0, res.stderr)
            sse.wait_for(
                "activity",
                lambda act: act.get("agent_id") == agent_id and "Edit" in str(act.get("message", "")),
                timeout=5.0,
            )

            allow_result: dict[str, Any] = {}

            def run_perm_hook(target_dict: dict[str, Any], cmd_str: str) -> None:
                proc = self._run_hook(
                    {
                        "hook_event_name": "PermissionRequest",
                        "agent_id": agent_id,
                        "tool_name": "Bash",
                        "tool_input": {"command": cmd_str},
                    },
                    extra_args=["--timeout", "15"],
                    timeout=20.0,
                )
                target_dict["returncode"] = proc.returncode
                target_dict["stdout"] = proc.stdout
                target_dict["stderr"] = proc.stderr

            t_allow = threading.Thread(target=run_perm_hook, args=(allow_result, "echo allow-test"))
            t_allow.start()
            perm_ev = sse.wait_for(
                "permission_request",
                lambda p: p.get("agent_id") == agent_id and p.get("status") == "pending",
                timeout=6.0,
            )
            req_id = perm_ev["request_id"]

            _st, cur_state = _http_json(f"{self.base_url}/api/state")
            cur_agent = next(a for a in cur_state["agents"] if a["id"] == agent_id)
            self.assertEqual(cur_agent["status"], "Blocked")

            st, resolved = _http_json(
                f"{self.base_url}/api/permission/{req_id}/resolve",
                method="POST",
                json_body={"decision": "allow", "reason": "Approved by test"},
            )
            self.assertEqual(st, 200)
            self.assertTrue(resolved["ok"])
            t_allow.join(timeout=10.0)
            self.assertFalse(t_allow.is_alive(), "mission_hook.py did not exit after ALLOW")
            self.assertEqual(allow_result["returncode"], 0)
            out_allow = json.loads(allow_result["stdout"].strip())
            self.assertEqual(out_allow["hookSpecificOutput"]["hookEventName"], "PermissionRequest")
            self.assertEqual(out_allow["hookSpecificOutput"]["decision"]["behavior"], "allow")
            self.assertIn("Approved by test", out_allow["hookSpecificOutput"]["decision"]["message"])

            sse.wait_for(
                "permission_resolved",
                lambda p: p.get("request_id") == req_id and p.get("status") == "allow",
                timeout=5.0,
            )

            deny_result: dict[str, Any] = {}
            t_deny = threading.Thread(target=run_perm_hook, args=(deny_result, "rm -rf /tmp/nope"))
            t_deny.start()
            perm_ev2 = sse.wait_for(
                "permission_request",
                lambda p: p.get("agent_id") == agent_id and p.get("request_id") != req_id and p.get("status") == "pending",
                timeout=6.0,
            )
            req_id2 = perm_ev2["request_id"]

            st, resolved2 = _http_json(
                f"{self.base_url}/api/permission/{req_id2}/resolve",
                method="POST",
                json_body={"decision": "deny", "reason": "Blocked by test policy"},
            )
            self.assertEqual(st, 200)
            self.assertTrue(resolved2["ok"])
            t_deny.join(timeout=10.0)
            self.assertFalse(t_deny.is_alive(), "mission_hook.py did not exit after DENY")
            self.assertEqual(deny_result["returncode"], 0)
            out_deny = json.loads(deny_result["stdout"].strip())
            self.assertEqual(out_deny["hookSpecificOutput"]["hookEventName"], "PermissionRequest")
            self.assertEqual(out_deny["hookSpecificOutput"]["decision"]["behavior"], "deny")
            self.assertIn("Blocked by test policy", out_deny["hookSpecificOutput"]["decision"]["message"])

            _st, cur_state2 = _http_json(f"{self.base_url}/api/state")
            cur_agent2 = next(a for a in cur_state2["agents"] if a["id"] == agent_id)
            self.assertEqual(cur_agent2["status"], "Waiting")
        finally:
            sse.stop()

    def test_04_hook_offline_fails_open(self) -> None:
        unused_port = _find_free_port()
        res = self._run_hook(
            {"hook_event_name": "PreToolUse", "agent_id": "pm", "tool_name": "Read"},
            url=f"http://127.0.0.1:{unused_port}",
            timeout=8.0,
        )
        self.assertEqual(res.returncode, 0)
        self.assertEqual(res.stdout.strip(), "")

    def test_05_prompt_and_create_agent(self) -> None:
        st, created = _http_json(
            f"{self.base_url}/api/agents",
            method="POST",
            json_body={
                "name": "Custom Verifier Agent",
                "role": "QA Specialist",
                "model": "llama-3.3-70b-versatile",
                "provider": "Groq Free",
                "parent_id": "pm",
                "worktree": "feat/qa-custom",
            },
        )
        self.assertEqual(st, 201)
        self.assertTrue(created["ok"])
        custom_id = created["agent"]["id"]

        st, prompt_resp = _http_json(
            f"{self.base_url}/api/prompt",
            method="POST",
            json_body={
                "agent_id": custom_id,
                "prompt": "Verify SSE and worktrees status",
                "mode": "simulated",
            },
        )
        self.assertEqual(st, 200)
        self.assertTrue(prompt_resp["ok"])

        deadline = time.monotonic() + 8.0
        saw_user = False
        saw_agent = False
        while time.monotonic() < deadline:
            _st, state = _http_json(f"{self.base_url}/api/state")
            ag = next((a for a in state["agents"] if a["id"] == custom_id), None)
            if ag:
                senders = [m["sender"] for m in ag["messages"]]
                texts = [m["text"] for m in ag["messages"]]
                saw_user = any("Verify SSE and worktrees status" in t for t in texts)
                saw_agent = "agent" in senders
                if saw_user and saw_agent:
                    break
            time.sleep(0.2)
        self.assertTrue(saw_user, "User prompt was not appended to agent messages")
        self.assertTrue(saw_agent, "Simulated agent response was not generated")

    def test_06_demo_swarm_start_permission_and_stop(self) -> None:
        st, started = _http_json(f"{self.base_url}/api/demo/start", method="POST", json_body={})
        self.assertEqual(st, 200)
        self.assertTrue(started["ok"])
        self.assertTrue(started["demo_running"])

        _st, state = _http_json(f"{self.base_url}/api/state")
        agent_ids = {a["id"] for a in state["agents"]}
        self.assertTrue({"pm", "arch", "backend", "researcher", "qa"}.issubset(agent_ids))

        deadline = time.monotonic() + 18.0
        pending_perm = None
        while time.monotonic() < deadline:
            _st, state = _http_json(f"{self.base_url}/api/state")
            pending = [p for p in state["permissions"] if p.get("status") == "pending"]
            if pending:
                pending_perm = pending[0]
                break
            time.sleep(0.3)
        self.assertIsNotNone(pending_perm, "Demo Swarm did not trigger a live PermissionRequest")

        st, stopped = _http_json(f"{self.base_url}/api/demo/stop", method="POST", json_body={})
        self.assertEqual(st, 200)
        self.assertTrue(stopped["ok"])
        self.assertFalse(stopped["demo_running"])

        _st, final_state = _http_json(f"{self.base_url}/api/state")
        self.assertFalse(final_state["demo_running"])

    def test_07_claw3d_message_sync(self) -> None:
        sse = SSEReader(f"{self.base_url}/api/events")
        sse.start()
        try:
            sse.wait_for("state_snapshot", timeout=5.0)

            agent_id = "claw3d-sync-agent"
            st, resp_user = _http_json(
                f"{self.base_url}/api/claw3d/message",
                method="POST",
                json_body={
                    "agent_id": agent_id,
                    "sender": "user",
                    "text": "Hello from Claw3D 3D Office",
                    "status": "Running",
                },
            )
            self.assertEqual(st, 200)
            self.assertTrue(resp_user.get("ok"))
            self.assertEqual(resp_user["message"]["sender"], "user")
            self.assertEqual(resp_user["message"]["text"], "Hello from Claw3D 3D Office")

            ev_user = sse.wait_for(
                "chat_message",
                lambda p: p.get("agent_id") == agent_id and p.get("message", {}).get("sender") == "user",
                timeout=5.0,
            )
            self.assertEqual(ev_user["message"]["text"], "Hello from Claw3D 3D Office")

            _st, st_after_user = _http_json(f"{self.base_url}/api/state")
            ag = next((a for a in st_after_user["agents"] if a["id"] == agent_id), None)
            self.assertIsNotNone(ag, "Claw3D message should auto-create agent if missing")
            self.assertEqual(ag["status"], "Running")

            st, resp_agent = _http_json(
                f"{self.base_url}/api/claw3d/message",
                method="POST",
                json_body={
                    "agent_id": agent_id,
                    "sender": "agent",
                    "text": "Live reply mirrored from bridge",
                    "status": "Waiting",
                },
            )
            self.assertEqual(st, 200)
            self.assertTrue(resp_agent.get("ok"))
            sse.wait_for(
                "chat_message",
                lambda p: p.get("agent_id") == agent_id and p.get("message", {}).get("sender") == "agent",
                timeout=5.0,
            )

            time.sleep(1.3)
            _st, st_final = _http_json(f"{self.base_url}/api/state")
            ag_final = next(a for a in st_final["agents"] if a["id"] == agent_id)
            self.assertEqual(ag_final["status"], "Waiting")
            self.assertEqual(len(ag_final["messages"]), 2, f"Expected exactly 2 mirrored messages, got {ag_final['messages']}")

            st_bad_sender, _ = _http_json(
                f"{self.base_url}/api/claw3d/message",
                method="POST",
                json_body={"agent_id": agent_id, "sender": "bogus", "text": "Nope"},
            )
            self.assertEqual(st_bad_sender, 400)
            st_empty_text, _ = _http_json(
                f"{self.base_url}/api/claw3d/message",
                method="POST",
                json_body={"agent_id": agent_id, "sender": "user", "text": "   "},
            )
            self.assertEqual(st_empty_text, 400)
        finally:
            sse.stop()

    def test_08_team_deploy_and_broadcast(self) -> None:
        st_reset, reset_resp = _http_json(f"{self.base_url}/api/state/reset", method="POST", json_body={})
        self.assertEqual(st_reset, 200)
        self.assertTrue(reset_resp.get("ok"))

        sse = SSEReader(f"{self.base_url}/api/events")
        sse.start()
        try:
            sse.wait_for("state_snapshot", timeout=5.0)

            team_payload = {
                "team_name": "Verification Squad",
                "agents": [
                    {
                        "name": "System Architect",
                        "role": "Architecture & Specs",
                        "model": "claude-opus-4-5",
                        "provider": "CLIProxyAPI",
                        "worktree": "feat/arch",
                    },
                    {
                        "name": "Backend Engineer",
                        "role": "API & Persistence",
                        "model": "deepseek-v4.1-flash",
                        "provider": "OpenCode Go",
                        "worktree": "feat/backend",
                    },
                    {
                        "name": "QA Automator",
                        "role": "Test Verification",
                        "model": "qwen-3.8-27b",
                        "provider": "Cerebras",
                        "worktree": "feat/qa",
                    },
                ],
            }
            st, resp = _http_json(
                f"{self.base_url}/api/team/deploy",
                method="POST",
                json_body=team_payload,
            )
            self.assertEqual(st, 200)
            self.assertTrue(resp.get("ok"))
            self.assertEqual(resp.get("team_name"), "Verification Squad")
            self.assertEqual(resp.get("count"), 3)
            self.assertEqual(len(resp.get("agents", [])), 3)

            snap = sse.wait_for(
                "state_snapshot",
                lambda s: any(a.get("name") == "QA Automator" for a in s.get("agents", [])),
                timeout=5.0,
            )
            names = {a.get("name") for a in snap.get("agents", [])}
            ids = {a.get("id") for a in snap.get("agents", [])}
            self.assertIn("pm", ids, "Root 'pm' should be auto-created by /api/team/deploy")
            self.assertTrue({"System Architect", "Backend Engineer", "QA Automator"}.issubset(names))

            st_bad, bad_resp = _http_json(
                f"{self.base_url}/api/team/deploy",
                method="POST",
                json_body={"team_name": "Empty", "agents": []},
            )
            self.assertEqual(st_bad, 400)
            self.assertFalse(bad_resp.get("ok"))
        finally:
            sse.stop()


class TestLocalPersistenceAndReset(unittest.TestCase):
    _state_file = REPO_ROOT / "data" / "mission_state.json"

    def setUp(self) -> None:
        self._procs: list[subprocess.Popen[str]] = []
        if self._state_file.is_file():
            self._existed = True
            self._backup = self._state_file.read_bytes()
            self._state_file.unlink()
        else:
            self._existed = False
            self._backup = None

    def tearDown(self) -> None:
        for proc in self._procs:
            self._stop_server(proc)
        if self._existed and self._backup is not None:
            self._state_file.parent.mkdir(parents=True, exist_ok=True)
            self._state_file.write_bytes(self._backup)
        elif self._state_file.is_file():
            try:
                self._state_file.unlink()
            except OSError:
                pass

    def _start_server(self) -> tuple[subprocess.Popen[str], str]:
        port = _find_free_port()
        base_url = f"http://127.0.0.1:{port}"
        env = os.environ.copy()
        env["PORT"] = str(port)
        env["HOST"] = "127.0.0.1"
        env["MISSION_CONTROL_NO_UPDATE"] = "1"
        proc = subprocess.Popen(
            [sys.executable, str(SERVER_PY)],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        self._procs.append(proc)
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                raise RuntimeError(f"server.py exited early ({proc.returncode})")
            try:
                st, _ = _http_json(f"{base_url}/api/state", timeout=1.5)
                if st == 200:
                    return proc, base_url
            except Exception:
                time.sleep(0.15)
        raise RuntimeError(f"Timed out waiting for persistence test server on {base_url}")

    @staticmethod
    def _stop_server(proc: subprocess.Popen[str]) -> None:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=3)

    def test_loom_default_and_saved_view(self) -> None:
        proc, url = self._start_server()
        self.assertEqual(_http_json(f"{url}/api/state")[1]["ui_prefs"]["visual_mode"], "loom")
        for mode in ("normal", "office2d", "loom"):
            status, response = _http_json(f"{url}/api/prefs", method="POST", json_body={"visual_mode": mode})
            self.assertEqual(status, 200)
            self.assertEqual(response["ui_prefs"]["visual_mode"], mode)
            self._stop_server(proc)
            proc, url = self._start_server()
            self.assertEqual(_http_json(f"{url}/api/state")[1]["ui_prefs"]["visual_mode"], mode)

    def test_persistence_across_restart_and_reset(self) -> None:
        proc1, url1 = self._start_server()
        sse = SSEReader(f"{url1}/api/events")
        sse.start()
        try:
            sse.wait_for("state_snapshot", timeout=5.0)

            st, prefs_resp = _http_json(
                f"{url1}/api/prefs",
                method="POST",
                json_body={"visual_mode": "office3d"},
            )
            self.assertEqual(st, 200)
            self.assertTrue(prefs_resp.get("ok"))
            self.assertEqual(prefs_resp["ui_prefs"]["visual_mode"], "office3d")

            prefs_ev = sse.wait_for("prefs_update", timeout=5.0)
            self.assertEqual(prefs_ev.get("visual_mode"), "office3d")

            st_bad, _ = _http_json(
                f"{url1}/api/prefs",
                method="POST",
                json_body={"visual_mode": "invalid-mode"},
            )
            self.assertEqual(st_bad, 400)

            st_ag, created = _http_json(
                f"{url1}/api/agents",
                method="POST",
                json_body={
                    "name": "Persistent Worker",
                    "role": "State Keeper",
                    "model": "qwen-3.8-27b",
                    "provider": "Cerebras",
                    "status": "Running",
                    "worktree": "feat/persist",
                },
            )
            self.assertEqual(st_ag, 201)
            ag_id = created["agent"]["id"]

            st_msg, _ = _http_json(
                f"{url1}/api/claw3d/message",
                method="POST",
                json_body={
                    "agent_id": ag_id,
                    "sender": "user",
                    "text": "Remember this message after restart",
                    "status": "Running",
                },
            )
            self.assertEqual(st_msg, 200)
        finally:
            sse.stop()

        self.assertTrue(self._state_file.is_file(), "data/mission_state.json was not written")
        disk_data = json.loads(self._state_file.read_text(encoding="utf-8"))
        self.assertEqual(disk_data.get("ui_prefs", {}).get("visual_mode"), "office3d")
        self.assertIn(ag_id, disk_data.get("agents", {}))

        self._stop_server(proc1)
        proc2, url2 = self._start_server()

        st2, restored = _http_json(f"{url2}/api/state")
        self.assertEqual(st2, 200)
        self.assertEqual(restored["ui_prefs"]["visual_mode"], "office3d")
        restored_ag = next((a for a in restored["agents"] if a["id"] == ag_id), None)
        self.assertIsNotNone(restored_ag, "Persisted agent was not restored after restart")
        self.assertEqual(restored_ag["name"], "Persistent Worker")
        self.assertEqual(restored_ag["status"], "Waiting")
        self.assertTrue(
            any("Remember this message after restart" in m.get("text", "") for m in restored_ag["messages"]),
            "Persisted chat messages were not restored",
        )

        st_rst, rst_resp = _http_json(f"{url2}/api/state/reset", method="POST", json_body={})
        self.assertEqual(st_rst, 200)
        self.assertTrue(rst_resp.get("ok"))

        _st, after_reset = _http_json(f"{url2}/api/state")
        self.assertEqual(after_reset["agents"], [])
        self.assertEqual(after_reset["permissions"], [])
        self.assertEqual(after_reset["activities"], [])
        self.assertEqual(after_reset["ui_prefs"]["visual_mode"], "office3d")

        self._stop_server(proc2)
        proc3, url3 = self._start_server()
        _st, after_restart3 = _http_json(f"{url3}/api/state")
        self.assertEqual(after_restart3["agents"], [])
        self.assertEqual(after_restart3["ui_prefs"]["visual_mode"], "office3d")
        self._stop_server(proc3)


class TestReporter(unittest.TestCase):
    def test_report_is_redacted(self) -> None:
        sys.path.insert(0, str(REPO_ROOT))
        import reporter

        error = (
            "401 Bearer abc.def-123 key=sk-ant-api03-AAAABBBBCCCC user@example.test "
            "at C:\\Users\\Someone\\app token: zzzzzzzz1234"
        )
        report = reporter.build_report(error, "model-x", "prov", "1.0.0")
        for leaked in ("abc.def", "AAAABBBB", "user@example", "Someone", "zzzzzzzz"):
            self.assertNotIn(leaked, report)
        self.assertIn("model-x", report)


class TestErrorCodes(unittest.TestCase):
    def test_classification(self) -> None:
        sys.path.insert(0, str(REPO_ROOT))
        from errorcodes import classify

        cases = {
            "You've hit your limit · resets 3pm": "MC-LIMIT",
            "API Error: 429 rate_limit_error": "HTTP 429",
            "API Error: 401 invalid x-api-key": "HTTP 401",
            "API Error: 529 overloaded_error": "HTTP 529",
            "API Error: 400 prompt is too long": "MC-CONTEXT",
            "connect ECONNREFUSED 127.0.0.1:3456": "MC-NETWORK",
            "something odd": "MC-UNKNOWN",
        }
        for text, code in cases.items():
            self.assertEqual(classify(text)["code"], code, text)


class TestOnboarding(unittest.TestCase):
    def test_status_and_whitelist(self) -> None:
        sys.path.insert(0, str(REPO_ROOT))
        import onboarding

        ids = [c["id"] for c in onboarding.status()["components"]]
        self.assertEqual(ids, ["python", "git", "node", "claude", "ccr", "cliproxy"])
        self.assertFalse(onboarding.install("calc.exe")["ok"])


class TestUpdater(unittest.TestCase):
    def setUp(self) -> None:
        import tempfile

        sys.path.insert(0, str(REPO_ROOT))
        import updater

        self.updater = updater
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_version_ordering(self) -> None:
        key = self.updater.version_key
        self.assertGreater(key("1.10.0"), key("1.9.9"))
        self.assertEqual(key("1.1"), key("1.1.0"))
        self.assertEqual(key("garbage"), (0, 0, 0, 0))

    def test_zip_traversal_is_rejected(self) -> None:
        import zipfile

        archive = self.root / "bad.zip"
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("repo-x/../../evil.txt", "x")
        with self.assertRaises(RuntimeError):
            self.updater._extract_zip(archive, self.root / "staging")

    def test_apply_keeps_user_data(self) -> None:
        app, staging = self.root / "app", self.root / "staging"
        files = {".env": "secret", "configs/cliproxy-config.yaml": "mine", "server.py": "old"}
        for base, suffix in ((app, ""), (staging, "-new")):
            for rel, text in files.items():
                path = base / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text + suffix, encoding="utf-8")
        original = self.updater.BASE_DIR
        self.updater.BASE_DIR = app
        try:
            self.updater._apply_staged(staging, self.root / "backup")
        finally:
            self.updater.BASE_DIR = original
        self.assertEqual((app / ".env").read_text(encoding="utf-8"), "secret")
        self.assertEqual((app / "configs/cliproxy-config.yaml").read_text(encoding="utf-8"), "mine")
        self.assertEqual((app / "server.py").read_text(encoding="utf-8"), "old-new")


class TestRequestAndStateHardening(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if str(REPO_ROOT) not in sys.path:
            sys.path.insert(0, str(REPO_ROOT))
        import server

        cls.server = server
        cls.httpd = server.MissionHTTPServer(("127.0.0.1", 0), server.MissionRequestHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def _exchange(self, request: bytes) -> bytes:
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as sock:
            sock.sendall(request)
            sock.shutdown(socket.SHUT_WR)
            chunks = []
            while True:
                chunk = sock.recv(65536)
                if not chunk:
                    return b"".join(chunks)
                chunks.append(chunk)

    def _request(self, method: str, headers: list[str], body: bytes = b"") -> bytes:
        head = "\r\n".join([f"{method} /api/pool HTTP/1.1", *headers])
        return self._exchange(head.encode("ascii") + b"\r\n\r\n" + body)

    def test_host_and_origin_are_enforced(self) -> None:
        host = f"Host: 127.0.0.1:{self.port}"
        for good in (host, f"Host: localhost:{self.port}", f"Host: [::1]:{self.port}"):
            self.assertIn(b" 200 ", self._request("GET", [good, "Connection: close"]).split(b"\r\n")[0])
        for bad in (f"Host: evil.example:{self.port}", "Host: 127.0.0.1:1", "Host: 127.0.0.1"):
            self.assertIn(b" 403 ", self._request("GET", [bad]).split(b"\r\n")[0])
        for origin in ("http://evil.example", "http://localhost:1", "null"):
            self.assertIn(b" 403 ", self._request("GET", [host, f"Origin: {origin}"]).split(b"\r\n")[0])

    def test_rejected_body_is_never_parsed_as_a_request(self) -> None:
        host = f"Host: 127.0.0.1:{self.port}"
        smuggled = f"GET /api/state HTTP/1.1\r\n{host}\r\n\r\n".encode("ascii")
        cases = (
            (b" 413 ", "POST", [host, "Content-Type: application/json", "Content-Length: 6000000"]),
            (b" 415 ", "POST", [host, "Content-Type: text/plain", f"Content-Length: {len(smuggled)}"]),
            (b" 403 ", "POST", [f"Host: evil.example:{self.port}", f"Content-Length: {len(smuggled)}"]),
            (b" 400 ", "GET", [host, f"Content-Length: {len(smuggled)}"]),
            (b" 400 ", "POST", [host, "Transfer-Encoding: chunked"]),
        )
        for status, method, headers in cases:
            reply = self._request(method, headers, smuggled)
            self.assertIn(status, reply.split(b"\r\n")[0])
            self.assertEqual(reply.count(b"HTTP/1.1 "), 1, reply[:200])

    def test_unparsable_token_file_is_left_untouched(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            token = Path(tmp) / "claude-test.json"
            token.write_text('{"refresh_token": "x', encoding="utf-8")
            self.server._ensure_account_prefix(token, {})
            self.assertEqual(token.read_text(encoding="utf-8"), '{"refresh_token": "x')

    def test_native_mode_keeps_foreign_endpoints(self) -> None:
        data = {"env": {"ANTHROPIC_BASE_URL": "https://proxy.example", "NO_PROXY": "127.0.0.1,localhost,::1"}}
        cleaned, changed = self.server._strip_ccr_from_claude_settings_dict(json.loads(json.dumps(data)))
        self.assertFalse(changed)
        self.assertEqual(cleaned, data)

    def test_configure_keeps_omitted_fields(self) -> None:
        state = self.server.STATE
        state.upsert_agent("cfg-test", route_primary="a,b", route_fallback_1="c,d")
        ok, result = state.update_agent_config("cfg-test", {"name": "Renamed", "role": "Tester"})
        self.assertTrue(ok)
        agent = result["agent"]
        self.assertEqual((agent["name"], agent["role"]), ("Renamed", "Tester"))
        self.assertEqual((agent["route_primary"], agent["route_fallback_1"]), ("a,b", "c,d"))

    def _post(self, path: str, body: bytes, extra: tuple[str, ...] = ()) -> bytes:
        head = "\r\n".join([
            f"POST {path} HTTP/1.1",
            f"Host: 127.0.0.1:{self.port}",
            "Content-Type: application/json",
            f"Content-Length: {len(body)}",
            "Connection: close",
            *extra,
        ])
        return self._exchange(head.encode("ascii") + b"\r\n\r\n" + body)

    def test_invalid_content_length_closes_the_connection(self) -> None:
        for value in ("-1", "abc"):
            reply = self._request("POST", [f"Host: 127.0.0.1:{self.port}", f"Content-Length: {value}"], b"GET / HTTP/1.1\r\n\r\n")
            self.assertIn(b" 400 ", reply.split(b"\r\n")[0])
            self.assertEqual(reply.count(b"HTTP/1.1 "), 1)

    def test_malformed_input_gets_an_error_response(self) -> None:
        deep = b'{"a":' + b"[" * 200000 + b"]" * 200000 + b"}"
        cases = (
            (b" 400 ", self._post("/api/hook", deep)),
            (b" 403 ", self._post("/api/hook", b"{}", ("Origin: http://[x",))),
            (b" 400 ", self._post("/api/project", b'{"path": "a\\u0000b"}')),
            (b" 400 ", self._post("/api/update/settings", b'{"interval_hours": true}')),
            (b" 400 ", self._post("/api/settings/api-keys", b'{"keys": {"GROQ_API_KEY": "a\\u0000b"}, "sync": false}')),
        )
        for status, reply in cases:
            self.assertIn(status, reply.split(b"\r\n")[0], reply[:300])

    def test_lone_surrogate_does_not_break_state(self) -> None:
        reply = self._post("/api/hook", b'{"hook_event_name": "Notification", "message": "x \\ud83d"}')
        self.assertIn(b" 200 ", reply.split(b"\r\n")[0])
        status, _ = _http_json(f"http://127.0.0.1:{self.port}/api/state")
        self.assertEqual(status, 200)

    def test_nested_subagent_keeps_its_parent(self) -> None:
        state = self.server.STATE
        state.upsert_agent("nested-child", parent_id="nested-parent")
        state.ingest_hook({"hook_event_name": "PreToolUse", "agent_id": "nested-child", "tool_name": "Read"})
        self.assertEqual(state.agents["nested-child"]["parent_id"], "nested-parent")

    def test_bom_env_file_keeps_first_key(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / ".env"
            env_file.write_bytes(b"\xef\xbb\xbfMC_TEST_BOM=yes\nMC_TEST_NUL=a\x00b\n")
            saved = set(self.server._DOTENV_LOADED_KEYS)
            self.server._DOTENV_LOADED_KEYS.clear()
            try:
                self.server.load_dotenv(env_file)
                self.assertEqual(os.environ.get("MC_TEST_BOM"), "yes")
                self.assertIsNone(os.environ.get("MC_TEST_NUL"))
            finally:
                os.environ.pop("MC_TEST_BOM", None)
                self.server._DOTENV_LOADED_KEYS.clear()
                self.server._DOTENV_LOADED_KEYS.update(saved)

    def test_large_roster_is_capped(self) -> None:
        state = self.server.STATE
        for index in range(300):
            state.upsert_agent(f"bulk-{index}", name="N" * 200, broadcast=False)
        try:
            context = state._build_mission_context_prompt("bulk-0", state.agents["bulk-0"])
            self.assertLess(len(context), 14000)
        finally:
            for index in range(300):
                state.agents.pop(f"bulk-{index}", None)


class TestCodexAppMode(unittest.TestCase):
    ROUTED = (
        "# BEGIN CCR managed profile\n"
        'model_provider = "claude-code-router"\n'
        'model = "gpt-test"\n'
        'model_catalog_json = "ccr-model-catalog.json"\n'
        "# END CCR managed profile\n"
        'service_tier = "priority"\n'
        "\n"
        "# BEGIN CCR managed Codex provider\n"
        "[model_providers.claude-code-router]\n"
        'base_url = "http://127.0.0.1:3456/v1"\n'
        "# END CCR managed Codex provider\n"
    )

    @classmethod
    def setUpClass(cls) -> None:
        if str(REPO_ROOT) not in sys.path:
            sys.path.insert(0, str(REPO_ROOT))
        import server

        cls.server = server
        spec = importlib.util.spec_from_file_location("ccr_sync", REPO_ROOT / "scripts" / "sync-ccr-config.py")
        cls.sync = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.sync)

    def test_strip_restores_native_config(self) -> None:
        for text in (self.ROUTED, self.ROUTED.replace("\n", "\r\n")):
            cleaned, changed = self.server._strip_ccr_from_codex_config(text, "gpt-fallback")
            self.assertTrue(changed)
            self.assertEqual(tomllib.loads(cleaned), {"model": "gpt-test", "service_tier": "priority"})

    def test_strip_replaces_router_model(self) -> None:
        routed = self.ROUTED.replace('"gpt-test"', '"cliproxy/acct-00000000/gpt-test"')
        cleaned, _ = self.server._strip_ccr_from_codex_config(routed, "gpt-fallback")
        self.assertEqual(tomllib.loads(cleaned)["model"], "gpt-fallback")
        cleaned, _ = self.server._strip_ccr_from_codex_config(routed, "")
        self.assertNotIn("model", tomllib.loads(cleaned))

    def test_strip_keeps_foreign_and_broken_configs(self) -> None:
        for text in (self.ROUTED.replace(":3456", ":9999"), 'model = "a"\n', "model = "):
            self.assertEqual(self.server._strip_ccr_from_codex_config(text, ""), (text, False))

    def test_native_switch_rewrites_file_and_keeps_backup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, {"CODEX_HOME": tmp}):
            config = Path(tmp) / "config.toml"
            config.write_bytes(self.ROUTED.encode("utf-8"))
            self.assertEqual(self.server.get_codex_app_mode_status(), {"mode": "ccr"})
            self.server._clean_codex_config_to_native()
            self.assertEqual(self.server.get_codex_app_mode_status(), {"mode": "native"})
            backup = Path(tmp) / "config.toml.agentorium.bak"
            self.assertEqual(backup.read_bytes(), self.ROUTED.encode("utf-8"))

    def test_sync_toggles_only_the_chosen_agent(self) -> None:
        prof = {
            "codex": {"enabled": True},
            "claudeCode": {"enabled": True},
            "profiles": [{"agent": "codex", "enabled": True}, {"agent": "claude-code", "enabled": True}],
        }
        self.sync.apply_app_modes(prof, "", "native")
        self.assertFalse(prof["codex"]["enabled"])
        self.assertEqual([p["enabled"] for p in prof["profiles"]], [False, True])
        self.assertTrue(prof["claudeCode"]["enabled"])
        self.sync.apply_app_modes(prof, "native", "ccr")
        self.assertEqual([p["enabled"] for p in prof["profiles"]], [True, False])

    def test_strip_keeps_user_settings_inside_the_managed_blocks(self) -> None:
        routed = self.ROUTED.replace(
            "# END CCR managed profile", 'show_all_sessions = true\n# END CCR managed profile'
        ).replace(
            "# END CCR managed Codex provider",
            "\n[projects.work]\ntrust_level = \"trusted\"\n# END CCR managed Codex provider",
        )
        cleaned, changed = self.server._strip_ccr_from_codex_config(routed, "")
        self.assertTrue(changed)
        self.assertEqual(tomllib.loads(cleaned), {
            "model": "gpt-test", "show_all_sessions": True, "service_tier": "priority",
            "projects": {"work": {"trust_level": "trusted"}},
        })

    def test_strip_without_markers_keeps_other_profiles(self) -> None:
        routed = "\n".join(line for line in self.ROUTED.splitlines() if not line.startswith("#"))
        routed = routed.replace('"gpt-test"', '"cliproxy/a/gpt"') + '\n[profiles.other]\nmodel_provider = "ollama"\n'
        cleaned, _ = self.server._strip_ccr_from_codex_config(routed, "gpt-fallback")
        self.assertEqual(tomllib.loads(cleaned), {
            "model": "gpt-fallback", "service_tier": "priority",
            "profiles": {"other": {"model_provider": "ollama"}},
        })

    def test_strip_accepts_an_explicit_parent_header(self) -> None:
        routed = self.ROUTED.replace("[model_providers.", "[model_providers]\n[model_providers.")
        cleaned, changed = self.server._strip_ccr_from_codex_config(routed, "")
        self.assertTrue(changed)
        self.assertEqual(tomllib.loads(cleaned)["model_providers"], {})

    def test_config_with_bom_is_restored(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, {"CODEX_HOME": tmp}):
            config = Path(tmp) / "config.toml"
            config.write_text(self.ROUTED, encoding="utf-8-sig")
            self.assertEqual(self.server.get_codex_app_mode_status(), {"mode": "ccr"})
            self.server._clean_codex_config_to_native()
            self.assertEqual(self.server.get_codex_app_mode_status(), {"mode": "native"})
            self.assertTrue(config.read_bytes().startswith(b"\xef\xbb\xbf"))

    def test_switch_reports_what_really_happened(self) -> None:
        server = self.server
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, {"CODEX_HOME": tmp}), \
                mock.patch.object(server, "ROUTING_CONFIG_FILE", Path(tmp) / "routing.json"), \
                mock.patch.object(server, "_CODEX_APPLY_TIMEOUT_S", 2.0):
            config = Path(tmp) / "config.toml"

            def router_writes_late() -> dict[str, Any]:
                threading.Timer(0.3, config.write_text, [self.ROUTED], {"encoding": "utf-8"}).start()
                return {"ok": True}

            with mock.patch.object(server, "_sync_and_reload_ccr", router_writes_late):
                result = server.set_codex_app_mode("ccr")
            self.assertEqual((result["ok"], result["codex_app_mode"]), (True, {"mode": "ccr"}))

            with mock.patch.object(server, "_sync_and_reload_ccr", lambda: {"ok": False, "error": "sync broke"}):
                result = server.set_codex_app_mode("native")
            self.assertEqual((result["ok"], result["error"]), (False, "sync broke"))

            config.write_text("model = ", encoding="utf-8")
            with mock.patch.object(server, "_sync_and_reload_ccr", lambda: {"ok": True}), \
                    mock.patch.object(server, "_CODEX_APPLY_TIMEOUT_S", 0.0):
                result = server.set_codex_app_mode("native")
            self.assertEqual((result["ok"], result["codex_app_mode"]), (False, {"mode": "unknown"}))

    def test_invalid_mode_is_rejected(self) -> None:
        self.assertFalse(self.server.set_codex_app_mode("other")["ok"])


class TestDocumentation(unittest.TestCase):
    def test_html_pages_match_the_markdown(self) -> None:
        result = subprocess.run(
            [sys.executable, str(REPO_ROOT / "scripts" / "build-docs.py"), "--check"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
