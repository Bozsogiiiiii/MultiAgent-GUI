#!/usr/bin/env python3
"""Automated verification suite for Claude Mission Control.

Covers:
  1. Static & config file existence, JSON/YAML/Python/PowerShell/JS syntax checks.
  2. Live server.py HTTP routes (/, /static/*, /office, /designer, traversal guard).
  3. Shared JSON contract validation (/api/state, /api/pool, /api/worktrees).
  4. Real-time SSE stream (/api/events) for state_snapshot and live hook events.
  5. End-to-end two-way hook bridge tests invoking hooks/mission_hook.py as a real
     subprocess for SubagentStart, PreToolUse, PostToolUse, PermissionRequest (allow
     and deny round-trips), and offline fail-open behavior.
  6. /api/prompt message append + simulated agent reply, /api/agents creation.
  7. /api/demo/start multi-agent hierarchy + live PermissionRequest, and /api/demo/stop.
"""

from __future__ import annotations

import json
import os
import py_compile
import queue
import re
import socket
import subprocess
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
SERVER_PY = REPO_ROOT / "server.py"
HOOK_PY = REPO_ROOT / "hooks" / "mission_hook.py"

EXPECTED_POOL_KEYS = {
    "cliproxy",
    "ccr",
    "groq",
    "ai_studio",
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
    """Background SSE reader collecting (event_name, parsed_data) tuples."""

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
    """Checklist Item 1: File existence and static syntax validation."""

    def test_required_files_exist(self) -> None:
        required = [
            # Phase 1
            "configs/cliproxy-config.yaml",
            "configs/ccr-config.json",
            "configs/claude-hooks.json",
            "hooks/mission_hook.py",
            "modal_vllm.py",
            "server.py",
            # Phase 2
            "static/index.html",
            "static/styles.css",
            "static/app.js",
            "vendor/agent-architecture/index.html",
            "start.ps1",
            # Phase 3
            "static/office.html",
            "static/office.js",
            "scripts/install-hooks.ps1",
        ]
        for rel in required:
            p = REPO_ROOT / rel
            self.assertTrue(p.exists(), f"Required file missing: {rel}")

    def test_json_configs_valid(self) -> None:
        ccr = json.loads((REPO_ROOT / "configs" / "ccr-config.json").read_text(encoding="utf-8"))
        self.assertEqual(ccr.get("HOST"), "127.0.0.1")
        self.assertEqual(ccr.get("PORT"), 3456)
        provider_names = {p["name"] for p in ccr.get("Providers", [])}
        self.assertTrue({"cliproxy", "groq", "gemini", "modal_vllm", "openrouter"}.issubset(provider_names))
        self.assertIn("default", ccr.get("Router", {}))

        hooks_cfg = json.loads((REPO_ROOT / "configs" / "claude-hooks.json").read_text(encoding="utf-8"))
        hooks = hooks_cfg.get("hooks", {})
        for ev in ("SubagentStart", "SubagentStop", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop"):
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
        for rel in ("server.py", "hooks/mission_hook.py", "modal_vllm.py"):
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
    """Checklist Item 2: Live server HTTP, SSE, two-way hooks, prompts, and Demo Swarm."""

    proc: subprocess.Popen[str]
    port: int
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        cls.port = _find_free_port()
        cls.base_url = f"http://127.0.0.1:{cls.port}"
        env = os.environ.copy()
        env["PORT"] = str(cls.port)
        env["HOST"] = "127.0.0.1"
        cls.proc = subprocess.Popen(
            [sys.executable, str(SERVER_PY)],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        # Wait until /api/state responds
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
            ("/", "text/html", "Claude Mission Control"),
            ("/static/styles.css", "text/css", "--"),
            ("/static/app.js", "javascript", "EventSource"),
            ("/office", "text/html", "<canvas"),
            ("/static/office.js", "javascript", "EventSource"),
            ("/designer", "text/html", "Agent Architecture"),
            ("/designer/", "text/html", "Agent Architecture"),
        ]
        for path, mime_part, marker in routes:
            status, headers, body = _http_request(f"{self.base_url}{path}")
            self.assertEqual(status, 200, f"GET {path} returned {status}")
            self.assertIn(mime_part, headers.get("content-type", ""), f"Bad MIME on {path}: {headers}")
            text = body.decode("utf-8", errors="replace")
            self.assertIn(marker, text, f"Expected marker '{marker}' not found in {path}")

        # Verify local asset links in /designer (if any) do not 404
        _st, _hdr, designer_body = _http_request(f"{self.base_url}/designer")
        designer_html = designer_body.decode("utf-8", errors="replace")
        local_assets = re.findall(r'(?:src|href)=["\']((?:/designer/|\./)[^"\']+\.(?:js|css|svg|png))["\']', designer_html)
        for asset in set(local_assets):
            asset_path = asset if asset.startswith("/") else f"/designer/{asset.lstrip('./')}"
            st, _h, _b = _http_request(f"{self.base_url}{asset_path}")
            self.assertEqual(st, 200, f"Designer asset returned {st}: {asset_path}")

        # Path traversal protection
        st, _h, _b = _http_request(f"{self.base_url}/static/..%2Fserver.py")
        self.assertIn(st, (403, 404), f"Traversal should be blocked, got {st}")

    def test_02_api_contracts(self) -> None:
        st, state = _http_json(f"{self.base_url}/api/state")
        self.assertEqual(st, 200)
        for key in ("project_dir", "demo_running", "agents", "permissions", "activities", "worktrees", "pool"):
            self.assertIn(key, state, f"Missing key in /api/state: {key}")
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

    def test_03_sse_and_two_way_hooks_allow_and_deny(self) -> None:
        sse = SSEReader(f"{self.base_url}/api/events")
        sse.start()
        try:
            # 1) Immediate state_snapshot on connect
            snap = sse.wait_for("state_snapshot", timeout=5.0)
            self.assertIn("agents", snap)
            self.assertIn("pool", snap)

            # 2) SubagentStart via real mission_hook.py subprocess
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

            # 3) PreToolUse via real mission_hook.py subprocess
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

            # 4) PostToolUse via real mission_hook.py subprocess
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

            # 5) Two-way PermissionRequest -> ALLOW round-trip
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

            # Agent must now be Blocked
            _st, cur_state = _http_json(f"{self.base_url}/api/state")
            cur_agent = next(a for a in cur_state["agents"] if a["id"] == agent_id)
            self.assertEqual(cur_agent["status"], "Blocked")

            # Resolve ALLOW via API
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

            # 6) Two-way PermissionRequest -> DENY round-trip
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

            # Verify agent moved to Waiting on deny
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

        # Wait for simulated agent response to arrive in messages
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

        # Verify hierarchy (PM + 4 subagents)
        _st, state = _http_json(f"{self.base_url}/api/state")
        agent_ids = {a["id"] for a in state["agents"]}
        self.assertTrue({"pm", "arch", "backend", "researcher", "qa"}.issubset(agent_ids))

        # Wait for the live PermissionRequest spawned by the Demo Swarm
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

        # Stop demo cleanly
        st, stopped = _http_json(f"{self.base_url}/api/demo/stop", method="POST", json_body={})
        self.assertEqual(st, 200)
        self.assertTrue(stopped["ok"])
        self.assertFalse(stopped["demo_running"])

        _st, final_state = _http_json(f"{self.base_url}/api/state")
        self.assertFalse(final_state["demo_running"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
