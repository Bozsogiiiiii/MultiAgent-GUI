#!/usr/bin/env python3
"""Stopping a running agent prompt through the REST API, using a fake Claude CLI."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import server  # noqa: E402

# Records its start, launches a child that keeps writing a heartbeat, reports one
# message in stream-json format and then hangs until it is killed.
FAKE_CLI = """
import json, pathlib, subprocess, sys, time
work = pathlib.Path(__file__).parent
with open(work / "starts.txt", "a") as fh:
    fh.write("x")
beat = "import sys,time\\nfor _ in range(600):\\n    open(sys.argv[1],'a').write('.')\\n    time.sleep(0.05)"
subprocess.Popen([sys.executable, "-c", beat, str(work / "heartbeat.txt")])
event = {"type": "assistant", "message": {"content": [{"type": "text", "text": "working on it"}]}}
print(json.dumps(event), flush=True)
time.sleep(30)
"""


class TestStopAgent(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        cli = self.work / "fake_cli.py"
        cli.write_text(FAKE_CLI, encoding="utf-8")

        for target, value in (
            ("STATE_FILE", self.work / "mission_state.json"),
            ("find_claude_cli", lambda: str(cli)),
            ("_claude_command_prefix", lambda _bin: [sys.executable, str(cli)]),
            ("_ensure_mission_mcp_config", lambda _agent_id: self.work / "mcp.json"),
            ("_get_ccr_gateway_api_key", lambda: ""),
            ("check_tcp_port", lambda *_args, **_kwargs: True),
        ):
            patcher = mock.patch.object(server, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)

        self.httpd = server.MissionHTTPServer(("127.0.0.1", 0), server.MissionRequestHandler)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

        status, created = self._call(
            "/api/agents",
            {
                "name": "Stop Target",
                "role": "Worker",
                "route_primary": "fake,primary",
                "route_fallback_1": "fake,fallback",
            },
        )
        self.assertEqual(status, 201)
        self.agent_id = created["agent"]["id"]
        self.initial_messages = self._agent()["messages"]
        self.addCleanup(self._discard_agent)

    def _discard_agent(self) -> None:
        self._call(f"/api/agents/{self.agent_id}/stop", {})
        self._wait_until(lambda: not self._agent().get("run_active"), "the run to end")
        with server.STATE.lock:
            server.STATE.agents.pop(self.agent_id, None)

    def _call(self, path: str, body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=data, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b"{}")

    def _agent(self) -> dict[str, Any]:
        _status, state = self._call("/api/state")
        return next(a for a in state["agents"] if a["id"] == self.agent_id)

    def _texts(self, sender: str) -> list[str]:
        return [m["text"] for m in self._agent()["messages"] if m["sender"] == sender]

    def _wait_until(self, condition: Any, what: str, timeout: float = 10.0) -> None:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if condition():
                return
            time.sleep(0.05)
        self.fail(f"Timed out waiting for {what}")

    def _start_run(self) -> None:
        status, _ = self._call("/api/prompt", {"agent_id": self.agent_id, "prompt": "do it", "mode": "live"})
        self.assertEqual(status, 200)
        self._wait_until(lambda: "working on it" in self._texts("agent"), "the fake CLI to answer")
        self._wait_until((self.work / "heartbeat.txt").exists, "the child process to start")

    def _stop_and_wait(self) -> None:
        status, result = self._call(f"/api/agents/{self.agent_id}/stop", {})
        self.assertEqual((status, result.get("stopped")), (200, True))
        self._wait_until(lambda: not self._agent()["run_active"], "the run to end")

    def test_stop_ends_the_run_and_its_child_processes(self) -> None:
        self._start_run()
        self.assertTrue(self._agent()["run_active"])
        self._stop_and_wait()

        self.assertEqual(self._agent()["status"], "Waiting")
        initial = [m["text"] for m in self.initial_messages if m["sender"] == "system"]
        self.assertEqual(self._texts("system"), [*initial, "Stopped by the user."])
        heartbeat = self.work / "heartbeat.txt"
        size = heartbeat.stat().st_size
        time.sleep(0.4)
        self.assertEqual(heartbeat.stat().st_size, size, "a child process survived the stop")

    def test_stop_does_not_start_the_fallback_model(self) -> None:
        self._start_run()
        self._stop_and_wait()
        time.sleep(0.4)
        self.assertEqual((self.work / "starts.txt").read_text(), "x")

    def test_agent_accepts_a_new_prompt_after_a_stop(self) -> None:
        self._start_run()
        self._stop_and_wait()
        status, _ = self._call("/api/prompt", {"agent_id": self.agent_id, "prompt": "again", "mode": "live"})
        self.assertEqual(status, 200)
        self._wait_until(lambda: self._agent()["run_active"], "the second run to start")

    def test_stop_denies_the_pending_permission_of_the_run(self) -> None:
        self._start_run()
        hook = {
            "hook_event_name": "PermissionRequest",
            "agent_id": self.agent_id,
            "tool_name": "Bash",
            "tool_input": {"command": "echo hi"},
        }
        threading.Thread(target=self._call, args=("/api/hook", hook), daemon=True).start()

        def statuses() -> list[str]:
            _status, state = self._call("/api/state")
            return [p["status"] for p in state["permissions"] if p["agent_id"] == self.agent_id]

        self._wait_until(lambda: statuses() == ["pending"], "the permission request")
        self._stop_and_wait()
        self.assertEqual(statuses(), ["deny"])

    def test_stop_interrupts_a_simulated_run(self) -> None:
        self._call("/api/prompt", {"agent_id": self.agent_id, "prompt": "verify", "mode": "simulated"})
        self._stop_and_wait()
        time.sleep(1.2)
        self.assertEqual(self._texts("agent"), [])

    def test_stopping_an_idle_agent_changes_nothing(self) -> None:
        status, result = self._call(f"/api/agents/{self.agent_id}/stop", {})
        self.assertEqual((status, result["stopped"]), (200, False))
        self.assertEqual(self._agent()["messages"], self.initial_messages)

    def test_stopping_an_unknown_agent_is_not_found(self) -> None:
        status, _ = self._call("/api/agents/no-such-agent/stop", {})
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main()
