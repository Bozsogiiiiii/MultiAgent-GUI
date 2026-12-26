#!/usr/bin/env python3
"""GitHub sign-in with the OAuth device flow (Python 3.12 stdlib only).

The developer registers an OAuth App with "Device Flow" enabled and puts its
public client id in ``configs/github.json``. Sign-in is required only once that
id is set. The token is stored in ``.auth/github.json``, DPAPI-encrypted on
Windows.
"""

from __future__ import annotations

import base64
import ctypes
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import applog

BASE_DIR = Path(__file__).resolve().parent
CONFIG_FILE = BASE_DIR / "configs" / "github.json"
TOKEN_FILE = BASE_DIR / ".auth" / "github.json"
DEVICE_URL = "https://github.com/login/device/code"
TOKEN_URL = "https://github.com/login/oauth/access_token"
VERIFY_URL = "https://github.com/login/device"

_lock = threading.Lock()
_job: dict[str, Any] = {"state": "idle", "user_code": "", "message": ""}
_generation = 0


def config() -> dict[str, str]:
    try:
        raw = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raw = {}
    raw = raw if isinstance(raw, dict) else {}
    client_id = os.environ.get("MISSION_CONTROL_GITHUB_CLIENT_ID") or raw.get("client_id") or ""
    return {"client_id": str(client_id).strip(), "scope": str(raw.get("scope") or "public_repo")}


def _dpapi(data: bytes, protect: bool) -> bytes:
    """Encrypt or decrypt for the current Windows user."""
    if os.name != "nt":
        return data

    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_char))]

    buf = ctypes.create_string_buffer(data, len(data))
    source, result = Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), Blob()
    func = ctypes.windll.crypt32.CryptProtectData if protect else ctypes.windll.crypt32.CryptUnprotectData
    if not func(ctypes.byref(source), None, None, None, None, 0, ctypes.byref(result)):
        raise OSError("DPAPI failed")
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.windll.kernel32.LocalFree(result.data)


def _stored() -> dict[str, str]:
    try:
        raw = json.loads(TOKEN_FILE.read_text(encoding="utf-8"))
        token = _dpapi(base64.b64decode(raw["token"]), protect=False).decode("utf-8")
        return {"token": token, "login": str(raw.get("login") or "")}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def token() -> str:
    return _stored().get("token", "")


def _save(access_token: str, login: str) -> None:
    TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
    encrypted = base64.b64encode(_dpapi(access_token.encode("utf-8"), protect=True)).decode("ascii")
    TOKEN_FILE.write_text(json.dumps({"login": login, "token": encrypted}), encoding="utf-8")


def status() -> dict[str, Any]:
    stored = _stored()
    with _lock:
        job = dict(_job)
    return {
        "ok": True,
        "required": bool(config()["client_id"]),
        "logged_in": bool(stored),
        "login": stored.get("login", ""),
        "verify_url": VERIFY_URL,
        **job,
    }


def _request(url: str, form: dict[str, str] | None = None, access_token: str = "") -> dict[str, Any]:
    headers = {"Accept": "application/json", "User-Agent": "ClaudeMissionControl"}
    if access_token:
        headers["Authorization"] = f"Bearer {access_token}"
    data = urllib.parse.urlencode(form).encode("ascii") if form else None
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers), timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _set(**changes: Any) -> None:
    with _lock:
        _job.update(changes)


def start() -> dict[str, Any]:
    """Ask GitHub for a device code and wait for the user in the background."""
    global _generation
    cfg = config()
    if not cfg["client_id"]:
        _set(state="error", message="A fejlesztő még nem állította be a GitHub bejelentkezést.")
        return status()
    try:
        data = _request(DEVICE_URL, {"client_id": cfg["client_id"], "scope": cfg["scope"]})
        device_code, user_code = data["device_code"], data["user_code"]
    except (urllib.error.URLError, OSError, ValueError, KeyError) as exc:
        applog.error("github", f"Device code request failed: {exc}")
        _set(state="error", message="Nem sikerült elérni a GitHubot. Ellenőrizd az internetet.")
        return status()
    with _lock:
        _generation += 1
        generation = _generation
    _set(state="waiting", user_code=user_code, message="Írd be a kódot a GitHub oldalán.")
    threading.Thread(
        target=_poll,
        args=(generation, cfg["client_id"], device_code, int(data.get("interval") or 5), int(data.get("expires_in") or 900)),
        name="github-login",
        daemon=True,
    ).start()
    return status()


def _poll(generation: int, client_id: str, device_code: str, interval: int, expires_in: int) -> None:
    deadline = time.monotonic() + expires_in
    while time.monotonic() < deadline:
        time.sleep(interval)
        if generation != _generation:
            return  # a newer attempt replaced this one
        try:
            data = _request(TOKEN_URL, {
                "client_id": client_id,
                "device_code": device_code,
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            })
            if data.get("access_token"):
                login = str(_request("https://api.github.com/user", access_token=data["access_token"]).get("login") or "")
                _save(data["access_token"], login)
                applog.info("github", "Sign-in succeeded.")
                _set(state="idle", user_code="", message="Sikeres bejelentkezés.")
                return
        except (urllib.error.URLError, OSError, ValueError) as exc:
            applog.warn("github", f"Sign-in poll failed, retrying: {exc}")
            continue
        problem = str(data.get("error") or "")
        if problem == "slow_down":
            interval += 5
        elif problem and problem != "authorization_pending":
            applog.warn("github", f"Sign-in failed: {problem}")
            _set(state="error", user_code="", message=f"A bejelentkezés nem sikerült ({problem}).")
            return
    _set(state="error", user_code="", message="A kód lejárt, kezdd újra.")


def logout() -> dict[str, Any]:
    global _generation
    with _lock:
        _generation += 1
    TOKEN_FILE.unlink(missing_ok=True)
    _set(state="idle", user_code="", message="")
    applog.info("github", "Signed out.")
    return status()
