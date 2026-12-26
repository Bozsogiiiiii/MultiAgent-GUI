#!/usr/bin/env python3
"""File logging with secret redaction (Python 3.12 stdlib only).

Everything goes to ``logs/mission-control.log`` (rotated by size). Text is
redacted before it reaches the disk, because log lines can end up in reports.
"""

from __future__ import annotations

import os
import re
import sys
import threading
import traceback
from collections import deque
from datetime import datetime
from pathlib import Path

LOG_DIR = Path(__file__).resolve().parent / "logs"
LOG_FILE = LOG_DIR / "mission-control.log"
MAX_BYTES = 3 * 1024 * 1024
KEEP_FILES = 5

_lock = threading.Lock()
_installed = False

_REDACTIONS = (
    (re.compile(r"(?i)\bbearer\s+[\w.\-~+/=]+"), "Bearer [titok]"),
    (re.compile(r"\b(?:sk|rk|pk)-[\w\-]{8,}|\b(?:ghp|gho|ghu|ghs|github_pat|gsk|nvapi|csk|xai)[_\-][\w\-]{8,}|\bAIza[\w\-]{20,}"), "[titok]"),
    (re.compile(r"\beyJ[\w\-]+\.[\w\-]+\.[\w\-]*"), "[titok]"),
    (re.compile(r"(?i)\b(api[_\-]?key|token|secret|password|key)([\"']?\s*[=:]\s*[\"']?)[^\s\"',&}]{6,}"), r"\1\2[titok]"),
    (re.compile(r"https://(?:discord|discordapp)\.com/api/webhooks/\S+"), "[webhook]"),
    (re.compile(r"[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+"), "[e-mail]"),
    (re.compile(r"(?i)([a-z]:[\\/]+users[\\/]+|/home/|/users/)[^\\/\s\"']+"), r"\1[felhasznalo]"),
)


def redact(text: str) -> str:
    for pattern, replacement in _REDACTIONS:
        text = pattern.sub(replacement, text)
    return text


def _rotate() -> None:
    try:
        if LOG_FILE.stat().st_size < MAX_BYTES:
            return
        for i in range(KEEP_FILES - 1, 0, -1):
            src = LOG_FILE.with_suffix(f".log.{i}")
            if src.exists():
                os.replace(src, LOG_FILE.with_suffix(f".log.{i + 1}"))
        os.replace(LOG_FILE, LOG_FILE.with_suffix(".log.1"))
    except OSError:  # missing file, or another process holds it
        pass


def log(level: str, area: str, message: str) -> None:
    """Append one entry. Logging must never break the app."""
    try:
        text = redact(str(message))[:8000].replace("\r", "").replace("\n", "\n    ")
        line = f"{datetime.now():%Y-%m-%d %H:%M:%S} {level:<5} [{area}] {text}\n"
        with _lock:
            LOG_DIR.mkdir(parents=True, exist_ok=True)
            _rotate()
            with LOG_FILE.open("a", encoding="utf-8", errors="replace") as fh:
                fh.write(line)
    except Exception:
        pass


def info(area: str, message: str) -> None:
    log("INFO", area, message)


def warn(area: str, message: str) -> None:
    log("WARN", area, message)


def error(area: str, message: str) -> None:
    log("ERROR", area, message)


def exception(area: str, exc: BaseException | None = None) -> None:
    exc = exc or sys.exc_info()[1]
    if exc is None:
        return
    log("ERROR", area, "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)))


def recent_problems(limit: int = 15) -> list[str]:
    """Last WARN/ERROR lines (without tracebacks' indented lines), for reports."""
    try:
        with LOG_FILE.open(encoding="utf-8", errors="replace") as fh:
            return list(deque((ln.rstrip()[:300] for ln in fh if " WARN " in ln or " ERROR " in ln), maxlen=limit))
    except OSError:
        return []


def install() -> None:
    """Record every unhandled exception, on the main thread and on workers."""
    global _installed
    if _installed:
        return
    _installed = True
    previous, previous_thread = sys.excepthook, threading.excepthook

    def hook(kind, value, tb):
        exception("crash", value.with_traceback(tb))
        previous(kind, value, tb)

    def thread_hook(args):
        if args.exc_value is not None:
            exception(f"crash:{args.thread.name if args.thread else '?'}", args.exc_value)
        previous_thread(args)

    sys.excepthook = hook
    threading.excepthook = thread_hook
