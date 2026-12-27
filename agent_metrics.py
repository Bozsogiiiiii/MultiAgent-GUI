"""Per-agent measurements: tokens, context, cost, progress, files and run time.

Every value comes from data Claude Code reports. Nothing is estimated: a value
that has no source stays absent.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

MAX_READ_BYTES = 4 * 1024 * 1024
MAX_SEEN_MESSAGES = 100
MAX_FILES = 30
MAX_TASKS = 100
MAX_TEXT = 200
FILE_TOOLS = ("Edit", "Write", "MultiEdit", "NotebookEdit")

_USAGE_KEYS = {
    "input": "input_tokens",
    "output": "output_tokens",
    "cache_read": "cache_read_input_tokens",
    "cache_write": "cache_creation_input_tokens",
}


def _count(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return max(0, int(value)) if value == value and value != float("inf") else 0


def _usage(raw: Any) -> dict[str, int]:
    source = raw if isinstance(raw, dict) else {}
    return {name: _count(source.get(key)) for name, key in _USAGE_KEYS.items()}


def add_usage(
    metrics: dict[str, Any], message_id: str, raw_usage: Any, model: str = ""
) -> bool:
    """Add one message's usage. A repeated message only adds what has grown."""
    if model and metrics.get("_window_model") not in (None, model):
        # The reported window belongs to another model.
        metrics.pop("context_window", None)
        metrics.pop("_window_model", None)
    usage = _usage(raw_usage)
    if not message_id or not any(usage.values()):
        return False
    seen = metrics.setdefault("_usage", {})
    is_new = message_id not in seen
    previous = seen.get(message_id) or {}
    grown = {
        name: max(0, value - _count(previous.get(name)))
        for name, value in usage.items()
    }
    if not any(grown.values()):
        return False
    merged = {
        name: max(value, _count(previous.get(name))) for name, value in usage.items()
    }
    totals = metrics.setdefault("tokens", dict.fromkeys(_USAGE_KEYS, 0))
    for name, value in grown.items():
        totals[name] = _count(totals.get(name)) + value
    seen[message_id] = merged
    while len(seen) > MAX_SEEN_MESSAGES:
        del seen[next(iter(seen))]
    if is_new:
        metrics["_last"] = message_id
    if metrics.get("_last") == message_id:
        metrics["context_tokens"] = sum(merged.values())
    return True


def apply_result(
    metrics: dict[str, Any],
    run_usage: dict[str, Any],
    event: dict[str, Any],
    model: str = "",
) -> bool:
    """Apply the CLI's closing ``result`` event of one run.

    ``run_usage`` holds the usage of every message seen in that run, by message ID.
    """
    changed = False
    cost = event.get("total_cost_usd")
    if (
        isinstance(cost, (int, float))
        and not isinstance(cost, bool)
        and 0 <= cost < 1e6
    ):
        metrics["cost_usd"] = round(
            float(metrics.get("cost_usd") or 0.0) + float(cost), 6
        )
        changed = True
    models = event.get("modelUsage")
    if isinstance(models, dict) and models:
        used = model if model in models else (next(iter(models)) if len(models) == 1 else "")
        entry = models.get(used)
        window = _count(entry.get("contextWindow")) if isinstance(entry, dict) else 0
        if window:
            metrics["context_window"] = window
            if model:
                metrics["_window_model"] = model
            changed = True
        elif metrics.pop("context_window", None) is not None:
            changed = True
    run = [_usage(raw) for raw in run_usage.values()]
    if run and "tokens" in metrics:
        reported = _usage(event.get("usage"))
        last = (metrics.get("_usage") or {}).get(next(reversed(run_usage)))
        totals = metrics["tokens"]
        for name, value in reported.items():
            missing = value - sum(entry[name] for entry in run)
            if missing > 0:
                totals[name] += missing
                # Stored on the last message so a later transcript read does not add it again.
                if last is not None:
                    last[name] += missing
                changed = True
    return changed


def _short(value: Any) -> str:
    return " ".join(value.split())[:MAX_TEXT] if isinstance(value, str) else ""


def set_prompt(metrics: dict[str, Any], text: Any) -> bool:
    prompt = _short(text)
    if not prompt or metrics.get("prompt") == prompt:
        return False
    metrics["prompt"] = prompt
    # An older task list no longer says what the agent does; it returns when updated.
    metrics.pop("todos", None)
    return True


def clear_tasks(metrics: dict[str, Any]) -> None:
    """Forget the task list of an earlier session."""
    metrics.pop("_tasks", None)
    metrics.pop("todos", None)


def _summarize_tasks(metrics: dict[str, Any]) -> None:
    tasks = list((metrics.get("_tasks") or {}).values())
    if not tasks:
        metrics.pop("todos", None)
        return
    metrics["todos"] = {
        "done": sum(1 for t in tasks if t.get("status") == "completed"),
        "total": len(tasks),
        "current": next(
            (t.get("label", "") for t in tasks if t.get("status") == "in_progress"), ""
        ),
    }


def _task_entry(raw: dict[str, Any]) -> dict[str, str]:
    return {
        "status": str(raw.get("status") or "pending"),
        "label": _short(
            raw.get("activeForm") or raw.get("content") or raw.get("subject")
        ),
    }


def apply_tool(
    metrics: dict[str, Any], tool: str, tool_input: Any, response: Any, at: str
) -> bool:
    """Read task lists and changed files from a tool call."""
    if not isinstance(tool_input, dict):
        return False
    if tool == "TodoWrite":
        todos = tool_input.get("todos")
        if not isinstance(todos, list):
            return False
        metrics["_tasks"] = {
            str(index): _task_entry(item)
            for index, item in enumerate(todos[:MAX_TASKS])
            if isinstance(item, dict)
        }
        _summarize_tasks(metrics)
        return True
    if tool == "TaskCreate":
        task = response.get("task") if isinstance(response, dict) else None
        task_id = str(task.get("id") or "") if isinstance(task, dict) else ""
        tasks = metrics.setdefault("_tasks", {})
        if not task_id or len(tasks) >= MAX_TASKS:
            return False
        tasks[task_id] = _task_entry({**tool_input, "status": "pending"})
        _summarize_tasks(metrics)
        return True
    if tool == "TaskUpdate":
        task_id = str(tool_input.get("taskId") or "")
        tasks = metrics.get("_tasks") or {}
        if task_id not in tasks:
            return False
        if tool_input.get("status") == "deleted":
            del tasks[task_id]
        else:
            entry = tasks[task_id]
            entry["status"] = str(tool_input.get("status") or entry["status"])
            entry["label"] = (
                _short(tool_input.get("activeForm") or tool_input.get("subject"))
                or entry["label"]
            )
        _summarize_tasks(metrics)
        return True
    if tool in FILE_TOOLS:
        path = tool_input.get("file_path") or tool_input.get("notebook_path")
        if not isinstance(path, str) or not path.strip():
            return False
        path = path.strip()[:1000]
        files = [f for f in metrics.get("files", []) if f.get("path") != path]
        files.insert(0, {"path": path, "tool": tool, "at": at})
        metrics["files"] = files[:MAX_FILES]
        return True
    return False


def mark_status(
    metrics: dict[str, Any], status: str, at: str, previous: str | None = None
) -> None:
    """Keep the time the current run started and when it completed."""
    if status == "Running":
        if previous not in ("Running", "Blocked"):
            metrics["started_at"] = at
        metrics.setdefault("started_at", at)
        metrics.pop("ended_at", None)
    elif status == "Completed" and "started_at" in metrics:
        metrics.setdefault("ended_at", at)


def transcript_file(raw_path: Any, config_dir: str | None = None) -> Path | None:
    """Accept only a ``.jsonl`` file inside the Claude ``projects`` folder."""
    if not isinstance(raw_path, str) or not raw_path.strip() or "\0" in raw_path:
        return None
    base = (
        config_dir
        or os.environ.get("CLAUDE_CONFIG_DIR")
        or str(Path.home() / ".claude")
    )
    root = os.path.normcase(os.path.abspath(os.path.join(base, "projects")))
    lexical = os.path.abspath(raw_path.strip())
    # The first check is textual, so a network path is never opened.
    if not os.path.normcase(lexical).startswith(root + os.sep):
        return None
    try:
        resolved = Path(lexical).resolve(strict=True)
        real_root = os.path.normcase(str(Path(root).resolve(strict=True)))
    except (OSError, RuntimeError, ValueError):
        return None
    if resolved.suffix.lower() != ".jsonl" or not resolved.is_file():
        return None
    return (
        resolved
        if os.path.normcase(str(resolved)).startswith(real_root + os.sep)
        else None
    )


def read_transcript(
    path: Path, offset: int, *, sidechain: bool
) -> tuple[int, list[tuple[str, Any]]]:
    """Return the new offset and ``(message_id, usage)`` pairs of complete new lines."""
    try:
        size = path.stat().st_size
        if size < offset:
            offset = 0
        with path.open("rb") as handle:
            handle.seek(offset)
            chunk = handle.read(MAX_READ_BYTES)
    except OSError:
        return offset, []
    end = chunk.rfind(b"\n")
    if end == -1:
        # A single line longer than the read limit is skipped, or reading would stall.
        return (offset + len(chunk) if len(chunk) == MAX_READ_BYTES else offset), []
    found: list[tuple[str, Any]] = []
    for line in chunk[:end].split(b"\n"):
        if b'"usage"' not in line:
            continue
        try:
            entry = json.loads(line.decode("utf-8", errors="replace"))
        except (ValueError, RecursionError):
            continue
        if not isinstance(entry, dict) or entry.get("type") != "assistant":
            continue
        if entry.get("isSidechain") and not sidechain:
            continue
        message = entry.get("message")
        if isinstance(message, dict) and isinstance(message.get("id"), str):
            found.append((message["id"], message.get("usage")))
    return offset + end + 1, found


def public(metrics: Any) -> dict[str, Any]:
    """The part of the measurements that API clients receive."""
    if not isinstance(metrics, dict):
        return {}
    out = {k: v for k, v in metrics.items() if not k.startswith("_")}
    if "tokens" in out:
        out["tokens"] = dict(out["tokens"])
    if "todos" in out:
        out["todos"] = dict(out["todos"])
    if "files" in out:
        out["files"] = [dict(f) for f in out["files"]]
    return out


def restore(raw: Any) -> dict[str, Any]:
    """Rebuild saved measurements, dropping anything of the wrong shape."""
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    if isinstance(raw.get("tokens"), dict):
        out["tokens"] = {name: _count(raw["tokens"].get(name)) for name in _USAGE_KEYS}
    seen = raw.get("_usage")
    if isinstance(seen, dict) and "tokens" in out:
        out["_usage"] = {
            str(mid): {name: _count(entry.get(name)) for name in _USAGE_KEYS}
            for mid, entry in list(seen.items())[-MAX_SEEN_MESSAGES:]
            if isinstance(entry, dict)
        }
    for key in ("context_tokens", "context_window"):
        if _count(raw.get(key)):
            out[key] = _count(raw.get(key))
    cost = raw.get("cost_usd")
    if (
        isinstance(cost, (int, float))
        and not isinstance(cost, bool)
        and 0 <= cost < 1e9
    ):
        out["cost_usd"] = float(cost)
    for key in ("prompt", "started_at", "ended_at", "_last", "_window_model"):
        if isinstance(raw.get(key), str):
            out[key] = raw[key][:MAX_TEXT]
    if isinstance(raw.get("files"), list):
        out["files"] = [
            {k: str(f.get(k) or "") for k in ("path", "tool", "at")}
            for f in raw["files"][:MAX_FILES]
            if isinstance(f, dict) and isinstance(f.get("path"), str)
        ]
    if isinstance(raw.get("_tasks"), dict):
        out["_tasks"] = {
            str(tid): {
                "status": str(t.get("status") or "pending"),
                "label": _short(t.get("label")),
            }
            for tid, t in list(raw["_tasks"].items())[:MAX_TASKS]
            if isinstance(t, dict)
        }
        if raw.get("todos") is not None:
            _summarize_tasks(out)
    return out
