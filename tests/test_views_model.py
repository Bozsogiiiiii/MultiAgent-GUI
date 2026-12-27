"""Tests for the pure snapshot mapping behind the views (static/views/model.js)."""

from __future__ import annotations

import base64
import json
import shutil
import subprocess
import unittest
from pathlib import Path

MODEL = Path(__file__).resolve().parents[1] / "static" / "views" / "model.js"


def to_view(snapshot: dict, now: int = 0) -> dict:
    """Run toView() in Node and return its result."""
    url = "data:text/javascript;base64," + base64.b64encode(MODEL.read_bytes()).decode(
        "ascii"
    )
    script = (
        f"const m = await import({json.dumps(url)});"
        "let raw = ''; for await (const c of process.stdin) raw += c;"
        "const { snapshot, now } = JSON.parse(raw);"
        "process.stdout.write(JSON.stringify(m.toView(snapshot, now)));"
    )
    done = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        input=json.dumps({"snapshot": snapshot, "now": now}),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
        check=True,
    )
    return json.loads(done.stdout)


def agent(agent_id: str, **fields) -> dict:
    return {
        "id": agent_id,
        "name": agent_id.upper(),
        "status": "Waiting",
        "messages": [],
        "metrics": {},
        **fields,
    }


@unittest.skipUnless(shutil.which("node"), "Node.js is required")
class TestViewModel(unittest.TestCase):
    def test_statuses(self):
        view = to_view(
            {
                "agents": [
                    agent("pm", status="Running"),
                    agent("a", parent_id="pm", status="Running"),
                    agent("b", parent_id="pm", status="Blocked"),
                    agent("c", parent_id="pm", status="Completed"),
                    agent("d", parent_id="pm"),
                    agent(
                        "e",
                        parent_id="pm",
                        messages=[{"sender": "system", "text": "boom", "error": True}],
                    ),
                    agent(
                        "f",
                        parent_id="pm",
                        messages=[
                            {"sender": "system", "text": "boom", "error": True},
                            {"sender": "agent", "text": "recovered"},
                        ],
                    ),
                ],
                "permissions": [
                    {
                        "request_id": "r1",
                        "agent_id": "a",
                        "status": "pending",
                        "summary": "npm test",
                    }
                ],
            }
        )
        self.assertEqual(
            {a["id"]: a["status"] for a in view["agents"]},
            {
                "pm": "run",
                "a": "wait",
                "b": "wait",
                "c": "done",
                "d": "idle",
                "e": "err",
                "f": "idle",
            },
        )

    def test_unmeasured_values_are_null(self):
        (only,) = to_view({"agents": [agent("pm", role="Planner")]})["agents"]
        for field in ("ctx", "ctxTokens", "progress", "tokens", "cost", "elapsed"):
            self.assertIsNone(only[field], field)
        self.assertEqual(only["task"], "Planner")

    def test_measured_values(self):
        metrics = {
            "tokens": {
                "input": 100,
                "output": 50,
                "cache_read": 800,
                "cache_write": 50,
            },
            "context_tokens": 50000,
            "context_window": 200000,
            "cost_usd": 0.25,
            "todos": {"done": 1, "total": 4, "current": "Write the parser"},
            "prompt": "Build it",
            "files": [
                {
                    "path": "C:\\p\\src\\a.py",
                    "tool": "Edit",
                    "at": "2026-01-01T00:00:00Z",
                }
            ],
            "started_at": "2026-01-01T00:00:00Z",
            "ended_at": "2026-01-01T00:02:00Z",
        }
        view = to_view(
            {"agents": [agent("pm", status="Completed", metrics=metrics)]},
            now=1_900_000_000_000,
        )
        (only,) = view["agents"]
        self.assertEqual(
            (
                only["ctx"],
                only["progress"],
                only["tokens"],
                only["cost"],
                only["elapsed"],
                only["task"],
            ),
            (25, 25, 1000, 0.25, 120000, "Write the parser"),
        )
        self.assertEqual(
            view["files"],
            [
                {
                    "path": "C:\\p\\src\\a.py",
                    "name": "a.py",
                    "type": "PY",
                    "agent": "pm",
                    "tool": "Edit",
                    "at": "2026-01-01T00:00:00Z",
                }
            ],
        )

    def test_hierarchy_has_one_lead(self):
        view = to_view(
            {
                "agents": [
                    agent("x", parent_id="gone"),
                    agent("pm"),
                    agent("y"),
                    agent("z", parent_id="x"),
                ]
            }
        )
        self.assertEqual(view["lead"], "pm")
        self.assertEqual(
            {a["id"]: a["parent"] for a in view["agents"]},
            {"pm": None, "x": "pm", "y": "pm", "z": "x"},
        )
        self.assertEqual(view["agents"][0]["id"], "pm")

    def test_attached_agents_are_marked(self):
        view = to_view({"agents": [agent("pm"), agent("y"), agent("z", parent_id="pm")]})
        self.assertEqual(
            {a["id"]: a["attached"] for a in view["agents"]},
            {"pm": False, "y": True, "z": False},
        )


if __name__ == "__main__":
    unittest.main()
