#!/usr/bin/env python3
"""Claude Code Hook Bridge for Claude Mission Control (Python 3.12 stdlib only).

Reads a Claude Code hook event JSON payload from stdin, posts it to the local
Mission Control server (default http://127.0.0.1:8787), and for
PermissionRequest events long-polls until the user clicks Approve or Deny in
the UI. Always exits 0 on server offline / timeout so Claude Code falls back
to its normal terminal behavior without interruption.
"""

from __future__ import annotations

import argparse
import json
import locale
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DEFAULT_URL = "http://127.0.0.1:8787"
POST_TIMEOUT_SECONDS = 3.0
DEFAULT_WAIT_TIMEOUT_SECONDS = 120


def _read_stdin_json() -> dict[str, Any]:
    if sys.stdin is None or sys.stdin.isatty():
        return {}
    raw = ""
    try:
        buf = getattr(sys.stdin, "buffer", None)
        if buf is not None:
            raw_bytes = buf.read()
            try:
                raw = raw_bytes.decode("utf-8")
            except UnicodeDecodeError:
                fallback_enc = locale.getpreferredencoding(False) or "utf-8"
                raw = raw_bytes.decode(fallback_enc, errors="replace")
        else:
            raw = sys.stdin.read()
    except OSError:
        return {}
    raw = raw.strip()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {"raw": parsed}
    except json.JSONDecodeError:
        return {"message": raw}


def _http_post_json(url: str, payload: dict[str, Any], timeout: float) -> dict[str, Any] | None:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={"Content-Type": "application/json; charset=utf-8"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            return json.loads(body) if body else {}
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, json.JSONDecodeError):
        return None


def _http_get_json(url: str, timeout: float) -> dict[str, Any] | None:
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            return json.loads(body) if body else {}
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, json.JSONDecodeError):
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Claude Mission Control hook bridge")
    parser.add_argument("--event", default="", help="Optional hook_event_name override")
    parser.add_argument(
        "--timeout",
        type=int,
        default=DEFAULT_WAIT_TIMEOUT_SECONDS,
        help="Wait timeout (seconds) for PermissionRequest decisions",
    )
    args, _unknown = parser.parse_known_args()

    base_url = (os.environ.get("MISSION_CONTROL_URL") or DEFAULT_URL).rstrip("/")
    payload = _read_stdin_json()
    env_agent_id = (os.environ.get("MISSION_CONTROL_AGENT_ID") or "").strip()
    if env_agent_id and not str(payload.get("agent_id") or "").strip():
        payload["agent_id"] = env_agent_id
    if args.event:
        payload["hook_event_name"] = args.event
        payload.setdefault("event", args.event)

    event_name = str(
        payload.get("hook_event_name")
        or payload.get("event")
        or payload.get("hookEventName")
        or ""
    ).strip()

    resp = _http_post_json(f"{base_url}/api/hook", payload, timeout=POST_TIMEOUT_SECONDS)
    if not resp:
        # Server offline or unreachable — never disrupt Claude Code
        return 0

    if event_name == "PermissionRequest":
        request_id = resp.get("request_id")
        if isinstance(request_id, str) and request_id:
            wait_timeout = max(1, min(int(args.timeout or DEFAULT_WAIT_TIMEOUT_SECONDS), 600))
            encoded_id = urllib.parse.quote(request_id, safe="")
            wait_url = f"{base_url}/api/permission/wait/{encoded_id}?timeout={wait_timeout}"
            wait_resp = _http_get_json(wait_url, timeout=wait_timeout + 5.0)
            if wait_resp:
                decision = str(wait_resp.get("decision") or "").strip().lower()
                reason = str(wait_resp.get("reason") or "").strip()
                if decision in ("allow", "deny"):
                    default_msg = (
                        "Approved via Claude Mission Control."
                        if decision == "allow"
                        else "Denied via Claude Mission Control."
                    )
                    output = {
                        "hookSpecificOutput": {
                            "hookEventName": "PermissionRequest",
                            "decision": {
                                "behavior": decision,
                                "message": reason or default_msg,
                            },
                        }
                    }
                    line = json.dumps(output, ensure_ascii=False) + "\n"
                    out_buf = getattr(sys.stdout, "buffer", None)
                    if out_buf is not None:
                        out_buf.write(line.encode("utf-8"))
                        out_buf.flush()
                    else:
                        sys.stdout.write(line)
                        sys.stdout.flush()

    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        # Fail-open safety: hook must never crash Claude Code
        raise SystemExit(0)
