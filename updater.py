#!/usr/bin/env python3
"""Auto-updater for Agentorium (Python 3.12 stdlib only).

The VERSION file on the GitHub ``main`` branch is the release marker: a higher
number there means a new update.

Two install modes:
  * ``git``  - the app folder is a git clone: ``git fetch`` + fast-forward only.
              Refuses to touch a working tree with local modifications.
  * ``zip``  - otherwise: download the branch zipball over HTTPS and copy it over
              the app folder. User data and secrets are never overwritten.

A private repository needs ``GITHUB_UPDATE_TOKEN`` in ``.env`` (zip mode) or
working git credentials (git mode).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Callable

import applog
import github_auth

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
SETTINGS_FILE = DATA_DIR / "update_settings.json"
WORK_DIR = DATA_DIR / "updates"

REPO = "Bozsogiiiiii/MultiAgent-GUI"
BRANCH = "main"
API_ROOT = f"https://api.github.com/repos/{REPO}"

INTERVAL_CHOICES = (1, 3, 6, 12, 24)
DEFAULT_SETTINGS = {"auto_update": True, "interval_hours": 6}
RESTART_EXIT_CODE = 42
MAX_ZIP_BYTES = 200 * 1024 * 1024

# Never written by a zip update (user data, secrets, local binaries).
PROTECTED_TOP = {".git", ".env", ".auth", "data", "bin", "vendor", "build", "dist", "logs"}
KEEP_IF_EXISTS = {"configs/cliproxy-config.yaml"}
# Files frozen into Agentorium.exe: changing them requires a rebuild.
EXE_SOURCES = ("desktop_app.py", "static/icon.ico")

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
VERSION_RE = re.compile(r"^\d+(\.\d+){0,3}$")


def read_local_version() -> str:
    try:
        return (BASE_DIR / "VERSION").read_text(encoding="utf-8").strip() or "0.0.0"
    except OSError:
        return "0.0.0"


def version_key(value: str) -> tuple[int, ...]:
    if not VERSION_RE.match(value or ""):
        return (0, 0, 0, 0)
    parts = [int(p) for p in value.split(".")]
    return tuple(parts + [0] * (4 - len(parts)))


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class _StripAuthOnRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None and urllib.request.urlparse(newurl).netloc != urllib.request.urlparse(req.full_url).netloc:
            new.remove_header("Authorization")
        return new


def _github_get(url: str, accept: str) -> bytes:
    headers = {"Accept": accept, "User-Agent": "Agentorium-Updater"}
    token = os.environ.get("GITHUB_UPDATE_TOKEN", "").strip() or github_auth.token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    opener = urllib.request.build_opener(_StripAuthOnRedirect)
    try:
        with opener.open(urllib.request.Request(url, headers=headers), timeout=60) as resp:
            body = resp.read(MAX_ZIP_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if exc.code == 401 and token:  # stale token must not block a public repo
            del headers["Authorization"]
            try:
                with opener.open(urllib.request.Request(url, headers=headers), timeout=60) as resp:
                    return resp.read(MAX_ZIP_BYTES + 1)
            except (urllib.error.URLError, OSError):
                pass
        if exc.code in (401, 403, 404):
            raise RuntimeError(
                f"A GitHub elutasította a kérést (HTTP {exc.code}). Privát repó esetén "
                "GITHUB_UPDATE_TOKEN kell a .env fájlba (csak olvasási jog)."
            ) from None
        raise RuntimeError(f"GitHub hiba: HTTP {exc.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise RuntimeError(f"Nem érhető el a GitHub: {getattr(exc, 'reason', exc)}") from None
    if len(body) > MAX_ZIP_BYTES:
        raise RuntimeError("A letöltött csomag túl nagy.")
    return body


def _git(*args: str, timeout: float = 90) -> str:
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GCM_INTERACTIVE"] = "never"
    res = subprocess.run(
        ["git", *args],
        cwd=str(BASE_DIR),
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        creationflags=NO_WINDOW,
    )
    if res.returncode != 0:
        lines = (res.stderr or res.stdout or "").strip().splitlines()
        raise RuntimeError(f"git {args[0]} sikertelen: {lines[-1] if lines else res.returncode}")
    return res.stdout.strip()


def install_mode() -> str:
    return "git" if (BASE_DIR / ".git").exists() and shutil.which("git") else "zip"


def _validate_tree(root: Path) -> None:
    """Reject a release whose core files are missing or do not compile."""
    for rel in ("server.py", "updater.py", "VERSION", "static/index.html", "static/app.js"):
        if not (root / rel).is_file():
            raise RuntimeError(f"Hibás frissítés: hiányzik a(z) {rel}")
    for rel in ("server.py", "updater.py", "reporter.py", "applog.py", "errorcodes.py", "github_auth.py", "desktop_app.py", "hooks/mission_hook.py", "scripts/mission_mcp.py"):
        path = root / rel
        if path.is_file():
            try:
                compile(path.read_bytes(), rel, "exec")
            except (SyntaxError, ValueError) as exc:
                raise RuntimeError(f"Hibás frissítés: {rel} nem fordítható ({exc})") from None


def _exe_fingerprint() -> list[bytes]:
    out = []
    for rel in EXE_SOURCES:
        try:
            out.append((BASE_DIR / rel).read_bytes().replace(b"\r\n", b"\n"))
        except OSError:
            out.append(b"")
    return out


def _install_git() -> None:
    if _git("rev-parse", "--abbrev-ref", "HEAD") != BRANCH:
        raise RuntimeError(f"A git másolat nem a(z) {BRANCH} ágon van — frissíts kézzel.")
    if _git("status", "--porcelain", "--untracked-files=no"):
        raise RuntimeError("Helyi, nem commitolt módosítások vannak — a frissítés nem írja felül őket.")
    old_head = _git("rev-parse", "HEAD")
    _git("fetch", "--quiet", "origin", BRANCH)
    _git("merge", "--ff-only", f"origin/{BRANCH}")
    try:
        _validate_tree(BASE_DIR)
    except RuntimeError:
        _git("reset", "--hard", old_head)
        raise


def _extract_zip(archive: Path, staging: Path) -> None:
    """Extract a GitHub zipball, dropping its top-level folder and unsafe paths."""
    with zipfile.ZipFile(archive) as zf:
        if sum(i.file_size for i in zf.infolist()) > MAX_ZIP_BYTES:
            raise RuntimeError("A kicsomagolt csomag túl nagy.")
        for info in zf.infolist():
            parts = PurePosixPath(info.filename.replace("\\", "/")).parts[1:]
            if info.is_dir() or not parts:
                continue
            if any(p == ".." or ":" in p or p.startswith("/") for p in parts):
                raise RuntimeError("Hibás frissítés: nem biztonságos útvonal a csomagban.")
            target = staging.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(zf.read(info))


def _apply_staged(staging: Path, backup: Path) -> None:
    """Copy staged files over the app folder; restore everything on failure."""
    replaced: list[tuple[Path, Path]] = []
    created: list[Path] = []
    try:
        for src in sorted(p for p in staging.rglob("*") if p.is_file()):
            rel = src.relative_to(staging)
            top = rel.parts[0].lower()
            if top in PROTECTED_TOP or top.startswith(".env.") and top != ".env.example" or top.endswith(".exe"):
                continue
            dest = BASE_DIR / rel
            if rel.as_posix() in KEEP_IF_EXISTS and dest.exists():
                continue
            if dest.is_file():
                if dest.read_bytes() == src.read_bytes():
                    continue
                saved = backup / rel
                saved.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dest, saved)
                replaced.append((dest, saved))
            else:
                dest.parent.mkdir(parents=True, exist_ok=True)
                created.append(dest)
            shutil.copyfile(src, dest)
    except OSError as exc:
        for dest, saved in replaced:
            shutil.copyfile(saved, dest)
        for dest in created:
            dest.unlink(missing_ok=True)
        raise RuntimeError(f"A fájlok cseréje nem sikerült, visszaállítva: {exc}") from None


def _install_zip() -> None:
    shutil.rmtree(WORK_DIR, ignore_errors=True)
    staging = WORK_DIR / "staging"
    staging.mkdir(parents=True, exist_ok=True)
    archive = WORK_DIR / "update.zip"
    archive.write_bytes(_github_get(f"{API_ROOT}/zipball/{BRANCH}", "application/vnd.github+json"))
    try:
        _extract_zip(archive, staging)
    except zipfile.BadZipFile:
        raise RuntimeError("Sérült letöltés (hibás ZIP).") from None
    _validate_tree(staging)
    _apply_staged(staging, WORK_DIR / "backup")
    shutil.rmtree(staging, ignore_errors=True)
    archive.unlink(missing_ok=True)


def _ps_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _spawn_restart_helper(rebuild_exe: bool) -> None:
    """Start a detached PowerShell that waits for us to exit, then relaunches the app."""
    frozen = bool(getattr(sys, "frozen", False))
    argv = [sys.executable, *(sys.argv[1:] if frozen else sys.argv)]
    pids = [os.getpid()]
    if frozen:  # PyInstaller onefile: the bootloader parent keeps the EXE locked.
        pids.append(os.getppid())

    lines = [f"$ids = @({','.join(str(p) for p in pids)})"]
    lines += [
        "Wait-Process -Id $ids -Timeout 60 -ErrorAction SilentlyContinue",
        f"Stop-Process -Id {os.getpid()} -Force -ErrorAction SilentlyContinue",
        "Start-Sleep -Seconds 1",
    ]
    build_script = BASE_DIR / "scripts" / "build-desktop-exe.ps1"
    if rebuild_exe and build_script.is_file():
        lines.append(
            "Start-Process powershell.exe -Wait -WindowStyle Hidden -ArgumentList "
            + _ps_quote(f'-NoProfile -ExecutionPolicy Bypass -File "{build_script}"')
        )
    start = f"Start-Process -FilePath {_ps_quote(argv[0])} -WorkingDirectory {_ps_quote(str(BASE_DIR))}"
    if argv[1:]:
        start += " -ArgumentList " + _ps_quote(subprocess.list2cmdline(argv[1:]))
    lines.append(start)

    WORK_DIR.mkdir(parents=True, exist_ok=True)
    helper = WORK_DIR / "restart.ps1"
    helper.write_text("\r\n".join(lines) + "\r\n", encoding="utf-8-sig")

    # Do not leak this PyInstaller instance's temp-dir variables into the new EXE.
    env = {k: v for k, v in os.environ.items() if not k.startswith(("_PYI", "_MEI"))}
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    cmd = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(helper)]
    kwargs: dict[str, Any] = {
        "env": env,
        "cwd": str(BASE_DIR),
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    breakaway = getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0)
    try:
        subprocess.Popen(cmd, creationflags=NO_WINDOW | breakaway, **kwargs)
    except OSError:  # the surrounding job object forbids breakaway
        subprocess.Popen(cmd, creationflags=NO_WINDOW, **kwargs)


class UpdateManager:
    """Checks for, installs and schedules updates."""

    def __init__(self) -> None:
        self._lock = threading.Lock()  # guards status + settings
        self._work = threading.Lock()  # one check/install at a time
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._busy_check: Callable[[], bool] = lambda: False
        self._server_shutdown: Callable[[], None] | None = None
        self.exit_code = 0
        # The version this process is running; VERSION on disk may move ahead.
        self.current_version = read_local_version()
        self.status: dict[str, Any] = {
            "state": "idle",  # idle|checking|available|installing|restarting|error
            "latest_version": "",
            "update_available": False,
            "last_checked": "",
            "message": "",
        }

    # ---------- settings ----------
    def settings(self) -> dict[str, Any]:
        data = dict(DEFAULT_SETTINGS)
        try:
            raw = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            data.update({k: raw[k] for k in DEFAULT_SETTINGS if k in raw})
        except (OSError, ValueError, TypeError):
            pass
        return data

    def save_settings(self, changes: dict[str, Any]) -> None:
        with self._lock:
            data = self.settings()
            if isinstance(changes.get("auto_update"), bool):
                data["auto_update"] = changes["auto_update"]
            if changes.get("interval_hours") in INTERVAL_CHOICES:
                data["interval_hours"] = changes["interval_hours"]
            SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
            tmp = SETTINGS_FILE.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
            os.replace(tmp, SETTINGS_FILE)
        self._wake.set()

    def payload(self) -> dict[str, Any]:
        cfg = self.settings()
        with self._lock:
            status = dict(self.status)
        return {
            "ok": True,
            "current_version": self.current_version,
            "auto_update": cfg["auto_update"],
            "interval_hours": cfg["interval_hours"],
            "interval_choices": list(INTERVAL_CHOICES),
            "mode": install_mode(),
            "repo": REPO,
            **status,
        }

    def _set(self, **changes: Any) -> None:
        with self._lock:
            self.status.update(changes)
        if changes.get("message"):
            (applog.error if changes.get("state") == "error" else applog.info)("update", changes["message"])

    # ---------- check / install ----------
    def check(self) -> dict[str, Any]:
        if not self._work.acquire(blocking=False):
            return self.payload()
        try:
            self._check_locked()
        finally:
            self._work.release()
        return self.payload()

    def _check_locked(self) -> bool:
        self._set(state="checking", message="Frissítés keresése…")
        try:
            if install_mode() == "git":
                _git("fetch", "--quiet", "origin", BRANCH)
                latest = _git("show", f"origin/{BRANCH}:VERSION").strip()
            else:
                raw = _github_get(f"{API_ROOT}/contents/VERSION?ref={BRANCH}", "application/vnd.github.raw+json")
                latest = raw.decode("utf-8", errors="replace").strip()
            if not VERSION_RE.match(latest):
                raise RuntimeError("A távoli VERSION fájl hibás.")
        except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
            self._set(state="error", message=str(exc), last_checked=_now())
            return False
        newer = version_key(latest) > version_key(self.current_version)
        self._set(
            state="available" if newer else "idle",
            latest_version=latest,
            update_available=newer,
            last_checked=_now(),
            message=f"Új verzió érhető el: v{latest}" if newer else "A legfrissebb verziót használod.",
        )
        return newer

    def install(self) -> dict[str, Any]:
        """Check, install and restart. Safe to call from a request thread."""
        if not self._work.acquire(blocking=False):
            return self.payload()
        restarting = False
        try:
            if not self._check_locked():
                return self.payload()
            latest = self.status["latest_version"]
            self._set(state="installing", message=f"v{latest} letöltése és telepítése…")
            before = _exe_fingerprint()
            try:
                if install_mode() == "git":
                    _install_git()
                else:
                    _install_zip()
                if version_key(read_local_version()) < version_key(latest):
                    raise RuntimeError("A letöltött csomag régebbi a vártnál.")
            except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
                self._set(state="error", message=str(exc))
                return self.payload()
            rebuild = before != _exe_fingerprint() and any((BASE_DIR / name).is_file() for name in ("Agentorium.exe", "Claude" "MissionControl.exe"))
            self._set(state="restarting", message=f"v{latest} telepítve, újraindítás…", update_available=False)
            restarting = True
            threading.Timer(1.5, self._restart, args=(rebuild,)).start()
            return self.payload()
        finally:
            # Stay locked while a restart is pending.
            if not restarting:
                self._work.release()

    def _restart(self, rebuild_exe: bool) -> None:
        try:
            webview = sys.modules.get("webview")
            windows = list(getattr(webview, "windows", None) or [])
            if windows:
                # Desktop app: closing the window runs the normal service shutdown.
                _spawn_restart_helper(rebuild_exe)
                for window in windows:
                    window.destroy()
                return
            self.exit_code = RESTART_EXIT_CODE
            if os.environ.get("MISSION_CONTROL_LAUNCHER") != "start.ps1":
                _spawn_restart_helper(rebuild_exe)
            if self._server_shutdown:
                self._server_shutdown()
        except Exception as exc:  # keep the running app usable
            self.exit_code = 0
            self._set(state="error", message=f"Telepítve, de indítsd újra kézzel: {exc}")
            self._work.release()

    # ---------- background loop ----------
    def start(self, busy_check: Callable[[], bool], server_shutdown: Callable[[], None]) -> None:
        self._busy_check = busy_check
        self._server_shutdown = server_shutdown
        if os.environ.get("MISSION_CONTROL_NO_UPDATE") or self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="updater", daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        time.sleep(4)  # let the app finish booting
        next_run = 0.0
        startup = True
        while True:
            if time.monotonic() >= next_run:
                delay = self.settings()["interval_hours"] * 3600
                try:
                    if not self._auto_cycle(startup):
                        delay = 600  # deferred while agents work: retry soon
                except Exception as exc:
                    self._set(state="error", message=str(exc))
                startup = False
                next_run = time.monotonic() + delay
            self._wake.wait(timeout=60)
            self._wake.clear()

    def _auto_cycle(self, startup: bool) -> bool:
        """Return False when an install was postponed."""
        self.check()
        with self._lock:
            newer = self.status["update_available"]
            latest = self.status["latest_version"]
        cfg = self.settings()
        if not newer or not cfg["auto_update"]:
            return True
        if not startup and self._busy_check():
            self._set(message=f"v{latest} elérhető — a telepítés vár, amíg az agentek dolgoznak.")
            return False
        self.install()
        return True


UPDATER = UpdateManager()
