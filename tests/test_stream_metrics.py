"""Measurements taken from a live run's stream-json output, using a fake Claude CLI."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

import server

EVENTS = [
    {"type": "assistant", "message": {"id": "m1", "model": "main", "usage": {"input_tokens": 100},
        "content": [
            {"type": "tool_use", "id": "ok", "name": "Edit", "input": {"file_path": "C:/p/done.py"}},
            {"type": "tool_use", "id": "no", "name": "Write", "input": {"file_path": "C:/p/denied.py"}},
        ]}},
    {"type": "assistant", "parent_tool_use_id": "task-1", "message": {"id": "c1", "model": "sub",
        "usage": {"input_tokens": 3},
        "content": [{"type": "tool_use", "id": "kid", "name": "Edit", "input": {"file_path": "C:/p/child.py"}}]}},
    {"type": "user", "message": {"content": [
        {"type": "tool_result", "tool_use_id": "ok"},
        {"type": "tool_result", "tool_use_id": "no", "is_error": True},
        {"type": "tool_result", "tool_use_id": "kid"},
    ]}},
    {"type": "result", "result": "", "usage": {"input_tokens": 100}},
]


class TestStreamMeasurements(unittest.TestCase):
    def test_only_own_finished_work_is_counted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cli = Path(tmp) / "fake_cli.py"
            cli.write_text(
                "import sys\nsys.stdin.read()\n"
                f"for line in {[json.dumps(e) for e in EVENTS]!r}:\n    print(line, flush=True)\n",
                encoding="utf-8",
            )
            with mock.patch.object(server.MissionControlState, "_load_state"), mock.patch.object(
                server.MissionControlState, "_save_state"
            ):
                store = server.MissionControlState()
                store.upsert_agent("pm", status="Running")
                store._stream_claude_once(
                    "pm", "PM", [sys.executable, str(cli)], tmp, dict(os.environ), 30, prompt_text="go"
                )
                metrics = store.agents["pm"]["metrics"]
        self.assertEqual(metrics["tokens"]["input"], 100)
        self.assertEqual(metrics["context_tokens"], 100)
        self.assertEqual([f["path"] for f in metrics["files"]], ["C:/p/done.py"])


if __name__ == "__main__":
    unittest.main()
