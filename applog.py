#!/usr/bin/env python3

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
LOG_FILE = LOG_DIR / "agentorium.log"
ENV_FILE = Path(__file__).resolve().parent / ".env"
MAX_BYTES = 3 * 1024 * 1024
KEEP_FILES = 5

_lock = threading.Lock()
_installed = False

_REDACTIONS = (
    (re.compile(r"(?i)\bbearer\s+[\w.\-~+/=]+"), "Bearer [secret]"),
    (re.compile(r"\b(?:sk|rk|pk)-[\w\-]{8,}|\b(?:ghp|gho|ghu|ghs|ghr|github_pat|gsk|nvapi|csk|xai)[_\-][\w\-]{8,}|\bAIza[\w\-]{20,}"), "[secret]"),
    (re.compile(r"\bya29\.[\w\-.]+|\bGOCSPX-[\w\-]+|(?<![\w/:.])1//[\w\-]{20,}"), "[secret]"),
    (re.compile(r"\beyJ[\w\-]+\.[\w\-]+\.[\w\-]*"), "[secret]"),
    (re.compile(r"(?i)((?:api[_\-]?key|token|secret|password|passwd|[_\-]key|\bkey)(?:\\*[\"'])?\s*[=:]\s*(?:\\*[\"'])?)(?!\[secret\])[^\s\"'\\,&}]{6,}"), r"\1[secret]"),
    (re.compile(r"https://(?:discord|discordapp)\.com/api/webhooks/\S+"), "[webhook]"),
    (re.compile(r"[\w.+\-]+@[\w\-]+(?:\.[\w\-]+)+"), "[e-mail]"),
    (re.compile(r"(?i)([a-z]:[\\/]+users[\\/]+|/home/|/users/)(?:[^\\/\r\n\"'<>|:*?]+(?=[\\/])|[^\\/\s\"']+)"), r"\1[user]"),
)
_SECRET_NAME = re.compile(r"(?i)key|token|secret|passw|webhook|auth|cookie|credential|e?mail|url")
_env_cache: tuple[float, tuple[str, ...]] = (-1.0, ())


def _env_secrets() -> tuple[str, ...]:
    global _env_cache
    try:
        stamp = ENV_FILE.stat().st_mtime
        if stamp == _env_cache[0]:
            return _env_cache[1]
        lines = ENV_FILE.read_text(encoding="utf-8-sig", errors="replace").splitlines()
    except OSError:
        return _env_cache[1]
    values = set()
    for line in lines:
        name, sep, value = line.strip().partition("=")
        value = value.strip().strip("\"'")
        if not sep or name.startswith("#") or len(value) < 6 or not _SECRET_NAME.search(name):
            continue
        if re.match(r"(?i)https?://(?:127\.0\.0\.1|localhost)\b", value):
            continue
        values.add(value)
    _env_cache = (stamp, tuple(sorted(values, key=len, reverse=True)))
    return _env_cache[1]


def _redact_home(text: str) -> str:
    home = os.path.expanduser("~")
    parts = [p for p in re.split(r"[\\/]+", home) if p]
    if len(parts) < 2:
        return text
    pattern = r"[\\/]+".join(map(re.escape, parts))
    if home.startswith("/"):
        pattern = "/" + pattern
    return re.sub(pattern + r"(?![\w\-])", "[home]", text, flags=re.IGNORECASE)


def _redact_names(text: str, names: set[str]) -> str:
    for name in names:
        text = re.sub(rf"(?<![^\W_]){re.escape(name)}(?![^\W_])", "[user]", text, flags=re.IGNORECASE)
    return text


def redact(text: str) -> str:
    for value in _env_secrets():
        text = text.replace(value, "[secret]")
    text = _redact_home(text)
    names = {os.environ.get("USERNAME", ""), os.path.basename(os.path.expanduser("~"))}
    names = {n for n in names if len(n) >= 3}
    text = _redact_names(text, {n for n in names if " " in n})
    for pattern, replacement in _REDACTIONS:
        text = pattern.sub(replacement, text)
    return _redact_names(text, {n for n in names if " " not in n})


def _rotate() -> None:
    try:
        if LOG_FILE.stat().st_size < MAX_BYTES:
            return
        for i in range(KEEP_FILES - 1, 0, -1):
            src = LOG_FILE.with_suffix(f".log.{i}")
            if src.exists():
                os.replace(src, LOG_FILE.with_suffix(f".log.{i + 1}"))
        os.replace(LOG_FILE, LOG_FILE.with_suffix(".log.1"))
    except OSError:
        pass


def log(level: str, area: str, message: str) -> None:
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
    try:
        with LOG_FILE.open(encoding="utf-8", errors="replace") as fh:
            return list(deque((ln.rstrip()[:300] for ln in fh if " WARN " in ln or " ERROR " in ln), maxlen=limit))
    except OSError:
        return []


def install() -> None:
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
