#!/usr/bin/env python3
"""Sync Mission Control env vars and configs/ccr-config.json into CCR v3.1.6 SQLite."""

from __future__ import annotations

import datetime
import json
import os
import sqlite3
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CCR_CONFIG_JSON = REPO_ROOT / "configs" / "ccr-config.json"


def _resolve_env_ref(val: str) -> str:
    s = (val or "").strip()
    if s.startswith("$") and len(s) > 1:
        return os.environ.get(s[1:], "").strip()
    return s


def main() -> int:
    appdata = os.environ.get("APPDATA", "")
    if not appdata:
        return 0
    db_path = Path(appdata) / "claude-code-router" / "config.sqlite"
    if not db_path.exists() or not CCR_CONFIG_JSON.exists():
        return 0

    with CCR_CONFIG_JSON.open("r", encoding="utf-8") as f:
        repo_cfg = json.load(f)

    cliproxy_port = int(os.environ.get("CLIPROXY_PORT", "8317") or "8317")
    cliproxy_key = os.environ.get("CLIPROXY_API_KEY", "").strip() or "cliproxy-local-key"
    ccr_port = int(os.environ.get("CCR_PORT", "3456") or "3456")
    modal_url = os.environ.get("MODAL_VLLM_URL", "").strip()
    modal_key = os.environ.get("MODAL_VLLM_API_KEY", "").strip()

    providers: list[dict] = []
    for p in repo_cfg.get("Providers", []):
        entry = dict(p)
        name = str(entry.get("name", "")).strip()
        if name == "cliproxy":
            entry["api_base_url"] = f"http://127.0.0.1:{cliproxy_port}/v1/chat/completions"
            entry["api_key"] = cliproxy_key
            entry["enabled"] = True
        elif name == "modal_vllm":
            if modal_url.startswith(("http://", "https://")):
                entry["api_base_url"] = modal_url
                entry["api_key"] = modal_key
                entry["enabled"] = True
            else:
                entry["api_base_url"] = "http://127.0.0.1:8000/v1/chat/completions"
                entry["api_key"] = ""
                entry["enabled"] = False
        else:
            raw_key = str(entry.get("api_key", ""))
            resolved_key = _resolve_env_ref(raw_key)
            entry["api_key"] = resolved_key
            entry["enabled"] = bool(resolved_key)
        providers.append(entry)

    con = sqlite3.connect(str(db_path))
    try:
        cur = con.cursor()
        row = cur.execute("SELECT value_json FROM app_config WHERE key = 'default'").fetchone()
        if not row:
            return 0
        cfg = json.loads(row[0])
        cfg["Providers"] = providers
        cfg["HOST"] = "127.0.0.1"
        cfg["PORT"] = ccr_port
        cfg["gateway"] = {"enabled": True, "host": "127.0.0.1", "port": ccr_port}
        cfg["routerEndpoint"] = f"http://127.0.0.1:{ccr_port}"

        router = cfg.get("Router") or {}
        router.setdefault("builtInRules", {"claude-code": {"enabled": True}, "codex": {"enabled": True}})
        router.setdefault("fallback", {"mode": "off", "models": [], "retryCount": 1})
        router.setdefault("rules", [])
        cfg["Router"] = router

        now = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
        cur.execute(
            "UPDATE app_config SET value_json = ?, updated_at = ? WHERE key = 'default'",
            (json.dumps(cfg), now),
        )
        con.commit()
    finally:
        con.close()

    enabled = [p["name"] for p in providers if p.get("enabled")]
    print(f"[ccr-sync] Synced {len(providers)} providers into config.sqlite (enabled: {', '.join(enabled)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
