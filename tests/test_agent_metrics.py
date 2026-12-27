"""Per-agent measurements, observed through POST /api/hook and GET /api/state."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))
sys.path.insert(0, str(REPO_ROOT / "tests"))

import agent_metrics
from test_mission_control import SERVER_PY, _find_free_port, _http_json


def _assistant(message_id: str, *, sidechain: bool = False, **usage: int) -> str:
    return json.dumps(
        {
            "type": "assistant",
            "isSidechain": sidechain,
            "message": {"id": message_id, "model": "claude-sonnet-4-5", "usage": usage},
        }
    )


class TestMeasurementThroughHooks(unittest.TestCase):
    _state_file = REPO_ROOT / "data" / "mission_state.json"

    def setUp(self) -> None:
        self._backup = (
            self._state_file.read_bytes() if self._state_file.is_file() else None
        )
        self._state_file.unlink(missing_ok=True)
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        (self.root / "projects" / "demo").mkdir(parents=True)
        (self.root / "desktop").mkdir()
        self._proc: subprocess.Popen[str] | None = None
        self.url = ""
        self._start()

    def tearDown(self) -> None:
        self._stop()
        self._tmp.cleanup()
        if self._backup is not None:
            self._state_file.parent.mkdir(parents=True, exist_ok=True)
            self._state_file.write_bytes(self._backup)
        else:
            self._state_file.unlink(missing_ok=True)

    def _start(self) -> None:
        port = _find_free_port()
        self.url = f"http://127.0.0.1:{port}"
        env = dict(
            os.environ,
            PORT=str(port),
            HOST="127.0.0.1",
            MISSION_CONTROL_NO_UPDATE="1",
            CLAUDE_CONFIG_DIR=str(self.root),
            CLAUDE_DESKTOP_SESSIONS_DIR=str(self.root / "desktop"),
        )
        self._proc = subprocess.Popen(
            [sys.executable, str(SERVER_PY)],
            cwd=str(REPO_ROOT),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            try:
                if _http_json(f"{self.url}/api/state", timeout=1.5)[0] == 200:
                    return
            except Exception:
                time.sleep(0.15)
        raise RuntimeError("Timed out waiting for server.py")

    def _stop(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            self._proc.terminate()
            try:
                self._proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait(timeout=3)

    def _hook(self, event: str, **fields: object) -> None:
        status, body = _http_json(
            f"{self.url}/api/hook",
            method="POST",
            json_body={"hook_event_name": event, "session_id": "s-1", **fields},
        )
        self.assertEqual(status, 200, body)

    def _metrics(self, agent_id: str = "pm") -> dict:
        agents = _http_json(f"{self.url}/api/state")[1]["agents"]
        by_id = agents if isinstance(agents, dict) else {a["id"]: a for a in agents}
        return by_id[agent_id].get("metrics") or {}

    def _transcript(self, name: str, *lines: str) -> str:
        path = self.root / "projects" / "demo" / name
        with path.open("a", encoding="utf-8") as handle:
            handle.writelines(line + "\n" for line in lines)
        return str(path)

    def test_tokens_are_counted_once_per_message(self) -> None:
        first = _assistant(
            "m1", input_tokens=10, cache_read_input_tokens=100, output_tokens=2
        )
        grown = _assistant(
            "m1", input_tokens=10, cache_read_input_tokens=100, output_tokens=5
        )
        path = self._transcript(
            "a.jsonl",
            first,
            grown,
            _assistant("side", sidechain=True, input_tokens=999),
        )
        self._hook("Stop", transcript_path=path)
        self._hook("Stop", transcript_path=path)
        self._transcript(
            "a.jsonl",
            _assistant(
                "m2", input_tokens=20, cache_creation_input_tokens=3, output_tokens=7
            ),
        )
        self._hook("Stop", transcript_path=path)
        metrics = self._metrics()
        self.assertEqual(
            metrics["tokens"],
            {"input": 30, "output": 12, "cache_read": 100, "cache_write": 3},
        )
        self.assertEqual(metrics["context_tokens"], 30)
        self.assertNotIn("cost_usd", metrics)
        self.assertNotIn("context_window", metrics)
        self.assertFalse([key for key in metrics if key.startswith("_")])

    def test_transcript_outside_claude_projects_is_ignored(self) -> None:
        outside = self.root / "outside.jsonl"
        outside.write_text(_assistant("m1", input_tokens=50) + "\n", encoding="utf-8")
        self._hook("Stop", transcript_path=str(outside))
        self._hook(
            "Stop",
            transcript_path=str(
                self.root / "projects" / "demo" / ".." / ".." / "outside.jsonl"
            ),
        )
        self.assertNotIn("tokens", self._metrics())

    def test_subagent_uses_only_its_own_transcript(self) -> None:
        parent = self._transcript("main.jsonl", _assistant("p1", input_tokens=500))
        own = self._transcript(
            "sub.jsonl",
            _assistant("c1", sidechain=True, input_tokens=4, output_tokens=1),
        )
        self._hook(
            "PreToolUse", agent_id="kid", tool_name="Read", transcript_path=parent
        )
        self.assertNotIn("tokens", self._metrics("kid"))
        self._hook(
            "SubagentStop",
            agent_id="kid",
            transcript_path=parent,
            agent_transcript_path=own,
        )
        self.assertEqual(self._metrics("kid")["tokens"]["input"], 4)
        self.assertIsNotNone(self._metrics("kid").get("ended_at"))

    def test_progress_task_files_and_start_time(self) -> None:
        self._hook("UserPromptSubmit", prompt="Build the login page")
        self.assertEqual(self._metrics()["prompt"], "Build the login page")
        self.assertIn("started_at", self._metrics())
        todos = [
            {"content": "one", "status": "completed"},
            {"content": "two", "activeForm": "Doing two", "status": "in_progress"},
        ]
        self._hook("PostToolUse", tool_name="TodoWrite", tool_input={"todos": todos})
        self.assertEqual(
            self._metrics()["todos"], {"done": 1, "total": 2, "current": "Doing two"}
        )
        for _ in range(2):
            self._hook(
                "PostToolUse",
                tool_name="Edit",
                tool_input={"file_path": "C:/demo/app.py"},
            )
        self.assertEqual(
            [f["path"] for f in self._metrics()["files"]], ["C:/demo/app.py"]
        )

    def test_task_tools_drive_progress(self) -> None:
        for number in ("1", "2"):
            self._hook(
                "PostToolUse",
                tool_name="TaskCreate",
                tool_input={"subject": f"task {number}"},
                tool_response={"task": {"id": number}},
            )
        self._hook(
            "PostToolUse",
            tool_name="TaskUpdate",
            tool_input={"taskId": "1", "status": "completed"},
        )
        self.assertEqual(self._metrics()["todos"]["done"], 1)
        self.assertEqual(self._metrics()["todos"]["total"], 2)

    def test_measurements_survive_a_restart(self) -> None:
        path = self._transcript(
            "a.jsonl", _assistant("m1", input_tokens=10, output_tokens=2)
        )
        self._hook("Stop", transcript_path=path)
        self._stop()
        self._start()
        self._hook("Stop", transcript_path=path)
        self.assertEqual(self._metrics()["tokens"]["input"], 10)


class TestRunResult(unittest.TestCase):
    """Cost and context window come only from what the CLI reports."""

    def test_result_adds_cost_window_and_the_uncounted_tokens(self) -> None:
        metrics: dict = {}
        agent_metrics.add_usage(metrics, "m1", {"input_tokens": 10, "output_tokens": 1})
        agent_metrics.apply_result(
            metrics,
            {"m1": {"input_tokens": 10, "output_tokens": 1}},
            {
                "total_cost_usd": 0.25,
                "usage": {"input_tokens": 10, "output_tokens": 40},
                "modelUsage": {"claude-sonnet-4-5": {"contextWindow": 200000}},
            },
        )
        agent_metrics.add_usage(
            metrics, "m1", {"input_tokens": 10, "output_tokens": 40}
        )
        public = agent_metrics.public(metrics)
        self.assertEqual(public["tokens"]["output"], 40)
        self.assertEqual(public["cost_usd"], 0.25)
        self.assertEqual(public["context_window"], 200000)

    def test_long_run_is_not_counted_twice(self) -> None:
        metrics: dict = {}
        run = {f"m{n}": {"input_tokens": 10, "output_tokens": 5} for n in range(150)}
        for message_id, usage in run.items():
            agent_metrics.add_usage(metrics, message_id, usage)
        agent_metrics.apply_result(
            metrics, run, {"usage": {"input_tokens": 1500, "output_tokens": 750}}
        )
        self.assertEqual(metrics["tokens"]["input"], 1500)
        self.assertEqual(metrics["tokens"]["output"], 750)

    def test_window_follows_the_model_of_the_last_message(self) -> None:
        metrics: dict = {"context_window": 1000000}
        both = {"modelUsage": {"big": {"contextWindow": 1000000}, "small": {"contextWindow": 200000}}}
        agent_metrics.apply_result(metrics, {}, both, "small")
        self.assertEqual(metrics["context_window"], 200000)
        agent_metrics.apply_result(metrics, {}, both, "unknown")
        self.assertNotIn("context_window", metrics)

    def test_window_is_dropped_when_the_model_changes(self) -> None:
        metrics: dict = {}
        agent_metrics.apply_result(
            metrics, {}, {"modelUsage": {"big": {"contextWindow": 1000000}}}, "big"
        )
        agent_metrics.add_usage(metrics, "m1", {"input_tokens": 1}, "small")
        self.assertNotIn("context_window", metrics)


class TestCurrentWork(unittest.TestCase):
    def test_new_prompt_hides_the_old_task_list_until_it_is_updated(self) -> None:
        metrics: dict = {}
        agent_metrics.apply_tool(
            metrics, "TaskCreate", {"subject": "old"}, {"task": {"id": "1"}}, "t"
        )
        agent_metrics.set_prompt(metrics, "Something else")
        self.assertNotIn("todos", metrics)
        self.assertNotIn("todos", agent_metrics.restore(metrics))
        agent_metrics.apply_tool(
            metrics, "TaskUpdate", {"taskId": "1", "status": "in_progress"}, None, "t"
        )
        self.assertEqual(metrics["todos"]["total"], 1)

    def test_elapsed_time_restarts_with_a_new_run(self) -> None:
        metrics: dict = {}
        agent_metrics.mark_status(metrics, "Running", "t1", None)
        agent_metrics.mark_status(metrics, "Blocked", "t2", "Running")
        agent_metrics.mark_status(metrics, "Running", "t3", "Blocked")
        self.assertEqual(metrics["started_at"], "t1")
        agent_metrics.mark_status(metrics, "Waiting", "t4", "Running")
        agent_metrics.mark_status(metrics, "Running", "t5", "Waiting")
        self.assertEqual(metrics["started_at"], "t5")


if __name__ == "__main__":
    unittest.main()
