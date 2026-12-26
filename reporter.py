#!/usr/bin/env python3
"""Error reports from users to the developer (Python 3.12 stdlib only).

Reports are redacted, always stored in ``data/reports/`` and, when a Discord
webhook is configured (``configs/report.json`` or the
``MISSION_CONTROL_REPORT_WEBHOOK`` environment variable), posted there.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import applog
import errorcodes
import github_auth
from applog import redact
from updater import API_ROOT

BASE_DIR = Path(__file__).resolve().parent
REPORTS_DIR = BASE_DIR / "data" / "reports"
CONFIG_FILE = BASE_DIR / "configs" / "report.json"
WEBHOOK_PREFIXES = ("https://discord.com/api/webhooks/", "https://discordapp.com/api/webhooks/")
MIN_SECONDS_BETWEEN = 10.0

_lock = threading.Lock()
_last_sent = 0.0


def webhook_url() -> str:
    url = os.environ.get("MISSION_CONTROL_REPORT_WEBHOOK", "").strip()
    if not url:
        try:
            url = str(json.loads(CONFIG_FILE.read_text(encoding="utf-8")).get("discord_webhook_url") or "").strip()
        except (OSError, ValueError, AttributeError):
            url = ""
    return url if url.startswith(WEBHOOK_PREFIXES) else ""


def build_report(error: str, model: str, provider: str, version: str, note: str = "") -> str:
    lines = [
        f"Claude Mission Control v{version} — hibajelentés",
        f"Rendszer: {sys.platform} {'.'.join(map(str, sys.getwindowsversion()[:3])) if os.name == 'nt' else ''}",
        f"Modell: {model or 'ismeretlen'}",
        f"Szolgáltató: {provider or 'ismeretlen'}",
        "",
        "Hibakód: {code} — {title}".format(**errorcodes.classify(error)),
        "",
        "Hiba:",
        error.strip()[:1000],
    ]
    if note.strip():
        lines += ["", "Megjegyzés:", note.strip()[:500]]
    problems = applog.recent_problems(8)
    if problems:
        lines += ["", "Utolsó naplózott hibák:", *problems]
    return redact("\n".join(lines))


def configured() -> bool:
    return bool(github_auth.token() or webhook_url())


def _create_issue(token: str, report: str) -> str:
    code = next((ln.split(": ", 1)[1] for ln in report.splitlines() if ln.startswith("Hibakód: ")), "ismeretlen")
    payload = {"title": f"[hibajelentés] {code}"[:120], "body": "```\n" + report.replace("```", "'''") + "\n```"}
    req = urllib.request.Request(
        f"{API_ROOT}/issues",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "ClaudeMissionControl-Reporter",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return str(json.loads(resp.read().decode("utf-8")).get("html_url") or "")


def _post(url: str, report: str) -> None:
    content = report.replace("```", "'''")[:1900]
    payload = {"content": f"```\n{content}\n```", "allowed_mentions": {"parse": []}}
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "ClaudeMissionControl-Reporter"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        resp.read()


def submit(report: str) -> dict[str, Any]:
    """Store the report locally and try to deliver it."""
    global _last_sent
    with _lock:
        if time.monotonic() - _last_sent < MIN_SECONDS_BETWEEN and _last_sent:
            return {"ok": False, "error": "Várj pár másodpercet a következő jelentés előtt."}
        _last_sent = time.monotonic()

    report_id = f"{datetime.now(timezone.utc):%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:6]}"
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    (REPORTS_DIR / f"{report_id}.txt").write_text(report, encoding="utf-8")

    token = github_auth.token()
    if token:
        try:
            link = _create_issue(token, report)
            applog.info("report", f"Report {report_id} filed as a GitHub issue.")
            return {"ok": True, "delivered": True, "url": link,
                    "message": "Jelentés elküldve a fejlesztőnek. Köszönjük!"}
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            applog.warn("report", f"GitHub issue failed: {exc}")

    url = webhook_url()
    if url:
        try:
            _post(url, report)
            return {"ok": True, "delivered": True, "message": "Jelentés elküldve a fejlesztőnek. Köszönjük!"}
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            # The exception text may contain the webhook URL, so it is not logged.
            applog.warn("report", "Webhook delivery failed.")
    return {"ok": True, "delivered": False, "report": report,
            "message": "A küldés nem sikerült; a jelentés helyben mentve. Másold ki és küldd el a fejlesztőnek."}
