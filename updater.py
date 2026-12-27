#!/usr/bin/env python3

from __future__ import annotations

import atexit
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

PROTECTED_TOP = {".git", ".env", ".auth", "data", "bin", "vendor", "build", "dist", "logs"}
KEEP_IF_EXISTS = {"configs/cliproxy-config.yaml"}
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
    def redirect_request(self, req, fp, code, msg, headers, newurl):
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
        if exc.code == 401 and token:
            del headers["Authorization"]
            try:
                with opener.open(urllib.request.Request(url, headers=headers), timeout=60) as resp:
                    return resp.read(MAX_ZIP_BYTES + 1)
            except (urllib.error.URLError, OSError):
                pass
        if exc.code in (401, 403, 404):
            raise RuntimeError(
                f"GitHub rejected the request (HTTP {exc.code}). For a private repository, "
                "add GITHUB_UPDATE_TOKEN to the .env file (read-only access)."
            ) from None
        raise RuntimeError(f"GitHub error: HTTP {exc.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise RuntimeError(f"GitHub is unreachable: {getattr(exc, 'reason', exc)}") from None
    if len(body) > MAX_ZIP_BYTES:
        raise RuntimeError("The downloaded package is too large.")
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
        raise RuntimeError(f"git {args[0]} failed: {lines[-1] if lines else res.returncode}")
    return res.stdout.strip()


def install_mode() -> str:
    return "git" if (BASE_DIR / ".git").exists() and shutil.which("git") else "zip"


def _validate_tree(root: Path) -> None:
    for rel in ("server.py", "updater.py", "VERSION", "static/index.html", "static/app.js"):
        if not (root / rel).is_file():
            raise RuntimeError(f"Invalid update: {rel} is missing")
    for rel in ("server.py", "updater.py", "agent_metrics.py", "reporter.py", "applog.py", "errorcodes.py", "github_auth.py", "onboarding.py", "desktop_app.py", "hooks/mission_hook.py", "scripts/mission_mcp.py"):
        path = root / rel
        if path.is_file():
            try:
                compile(path.read_bytes(), rel, "exec")
            except (SyntaxError, ValueError) as exc:
                raise RuntimeError(f"Invalid update: {rel} does not compile ({exc})") from None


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
        raise RuntimeError(f"The git checkout is not on the {BRANCH} branch — update manually.")
    if _git("status", "--porcelain", "--untracked-files=no"):
        raise RuntimeError("There are uncommitted local changes — the update will not overwrite them.")
    old_head = _git("rev-parse", "HEAD")
    _git("fetch", "--quiet", "origin", BRANCH)
    _git("merge", "--ff-only", f"origin/{BRANCH}")
    try:
        _validate_tree(BASE_DIR)
    except RuntimeError:
        _git("reset", "--hard", old_head)
        raise


def _extract_zip(archive: Path, staging: Path) -> None:
    with zipfile.ZipFile(archive) as zf:
        if sum(i.file_size for i in zf.infolist()) > MAX_ZIP_BYTES:
            raise RuntimeError("The extracted package is too large.")
        for info in zf.infolist():
            parts = PurePosixPath(info.filename.replace("\\", "/")).parts[1:]
            if info.is_dir() or not parts:
                continue
            if any(p == ".." or ":" in p or p.startswith("/") for p in parts):
                raise RuntimeError("Invalid update: unsafe path in the package.")
            target = staging.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(zf.read(info))


_APPLY_LOCK = threading.Lock()
STAGED_SUFFIX = ".update-new"
APPLY_LAST = ("updater.py", "server.py", "VERSION")


def _wait_for_apply() -> None:
    if _APPLY_LOCK.acquire(timeout=60):
        _APPLY_LOCK.release()


atexit.register(_wait_for_apply)


def _lock_file(folder: Path) -> Any:
    folder.mkdir(parents=True, exist_ok=True)
    handle = (folder / "apply.lock").open("a+b")
    if os.name == "nt":
        import msvcrt

        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            handle.close()
            raise
    return handle


def _rollback(journal: Path) -> None:
    plan = json.loads(journal.read_text(encoding="utf-8"))
    backup = Path(plan["backup"])
    for rel in plan["replaced"]:
        dest = BASE_DIR / rel
        staged = dest.with_name(dest.name + STAGED_SUFFIX)
        shutil.copyfile(backup / rel, staged)
        os.replace(staged, dest)
    for rel in plan["created"]:
        (BASE_DIR / rel).unlink(missing_ok=True)
    for rel in plan["created"]:
        (BASE_DIR / (rel + STAGED_SUFFIX)).unlink(missing_ok=True)
    journal.unlink()


def recover_interrupted_update(folder: Path | None = None) -> None:
    folder = folder or WORK_DIR
    journal = folder / "journal.json"
    if not journal.is_file():
        return
    try:
        handle = _lock_file(folder)
    except OSError:
        raise RuntimeError("Another instance is installing an update.") from None
    try:
        if journal.is_file():
            _rollback(journal)
            applog.warn("update", "An interrupted update was rolled back.")
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise RuntimeError(f"Restoring an interrupted update failed: {exc}") from None
    finally:
        handle.close()


def _apply_staged(staging: Path, backup: Path) -> None:
    changes: list[tuple[str, Path, Path, bool]] = []
    for src in sorted(p for p in staging.rglob("*") if p.is_file()):
        rel = src.relative_to(staging)
        top = rel.parts[0].lower()
        if top in PROTECTED_TOP or top.startswith(".env.") and top != ".env.example" or top.endswith(".exe"):
            continue
        dest = BASE_DIR / rel
        if rel.as_posix() in KEEP_IF_EXISTS and dest.exists():
            continue
        exists = dest.is_file()
        if exists and dest.read_bytes() == src.read_bytes():
            continue
        changes.append((rel.as_posix(), src, dest, exists))
    changes.sort(key=lambda c: APPLY_LAST.index(c[0]) + 1 if c[0] in APPLY_LAST else 0)

    folder = backup.parent
    journal = folder / "journal.json"
    with _APPLY_LOCK:
        staged: list[Path] = []
        try:
            handle = _lock_file(folder)
        except OSError as exc:
            raise RuntimeError(f"Another instance is installing an update: {exc}") from None
        try:
            for rel, src, dest, exists in changes:
                dest.parent.mkdir(parents=True, exist_ok=True)
                temp = dest.with_name(dest.name + STAGED_SUFFIX)
                staged.append(temp)
                shutil.copyfile(src, temp)
                if exists:
                    saved = backup / rel
                    saved.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(dest, saved)
            plan = {
                "backup": str(backup),
                "replaced": [c[0] for c in changes if c[3]],
                "created": [c[0] for c in changes if not c[3]],
            }
            pending = journal.with_suffix(".tmp")
            pending.write_text(json.dumps(plan), encoding="utf-8")
            os.replace(pending, journal)
            for temp, (_, _, dest, _) in zip(staged, changes):
                os.replace(temp, dest)
            journal.unlink()
        except OSError as exc:
            try:
                if journal.is_file():
                    _rollback(journal)
                for temp in staged:
                    temp.unlink(missing_ok=True)
            except (OSError, ValueError) as again:
                raise RuntimeError(f"Replacing the files failed and will be rolled back at the next start: {again}") from None
            raise RuntimeError(f"Replacing the files failed, changes rolled back: {exc}") from None
        finally:
            handle.close()


def _install_zip() -> None:
    recover_interrupted_update()
    shutil.rmtree(WORK_DIR, ignore_errors=True)
    staging = WORK_DIR / "staging"
    staging.mkdir(parents=True, exist_ok=True)
    archive = WORK_DIR / "update.zip"
    archive.write_bytes(_github_get(f"{API_ROOT}/zipball/{BRANCH}", "application/vnd.github+json"))
    try:
        _extract_zip(archive, staging)
    except zipfile.BadZipFile:
        raise RuntimeError("Corrupted download (invalid ZIP).") from None
    _validate_tree(staging)
    _apply_staged(staging, WORK_DIR / "backup")
    shutil.rmtree(staging, ignore_errors=True)
    archive.unlink(missing_ok=True)


def _ps_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def _spawn_restart_helper(rebuild_exe: bool) -> None:
    frozen = bool(getattr(sys, "frozen", False))
    argv = [sys.executable, *(sys.argv[1:] if frozen else sys.argv)]
    pids = [os.getpid()]
    if frozen:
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
    except OSError:
        subprocess.Popen(cmd, creationflags=NO_WINDOW, **kwargs)


class UpdateManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._work = threading.Lock()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._busy_check: Callable[[], bool] = lambda: False
        self._server_shutdown: Callable[[], None] | None = None
        self.exit_code = 0
        try:
            recover_interrupted_update()
        except RuntimeError as exc:
            applog.error("update", str(exc))
        self.current_version = read_local_version()
        self.status: dict[str, Any] = {
            "state": "idle",
            "latest_version": "",
            "update_available": False,
            "last_checked": "",
            "message": "",
        }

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

    def check(self) -> dict[str, Any]:
        if not self._work.acquire(blocking=False):
            return self.payload()
        try:
            self._check_locked()
        finally:
            self._work.release()
        return self.payload()

    def _check_locked(self) -> bool:
        self._set(state="checking", message="Checking for updates…")
        try:
            if install_mode() == "git":
                _git("fetch", "--quiet", "origin", BRANCH)
                latest = _git("show", f"origin/{BRANCH}:VERSION").strip()
            else:
                raw = _github_get(f"{API_ROOT}/contents/VERSION?ref={BRANCH}", "application/vnd.github.raw+json")
                latest = raw.decode("utf-8", errors="replace").strip()
            if not VERSION_RE.match(latest):
                raise RuntimeError("The remote VERSION file is invalid.")
        except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
            self._set(state="error", message=str(exc), last_checked=_now())
            return False
        newer = version_key(latest) > version_key(self.current_version)
        self._set(
            state="available" if newer else "idle",
            latest_version=latest,
            update_available=newer,
            last_checked=_now(),
            message=f"New version available: v{latest}" if newer else "You are using the latest version.",
        )
        return newer

    def install(self) -> dict[str, Any]:
        if not self._work.acquire(blocking=False):
            return self.payload()
        restarting = False
        try:
            if not self._check_locked():
                return self.payload()
            latest = self.status["latest_version"]
            self._set(state="installing", message=f"Downloading and installing v{latest}…")
            before = _exe_fingerprint()
            try:
                if install_mode() == "git":
                    _install_git()
                else:
                    _install_zip()
                if version_key(read_local_version()) < version_key(latest):
                    raise RuntimeError("The downloaded package is older than expected.")
            except (RuntimeError, OSError, subprocess.SubprocessError) as exc:
                self._set(state="error", message=str(exc))
                return self.payload()
            rebuild = before != _exe_fingerprint() and any((BASE_DIR / name).is_file() for name in ("Agentorium.exe", "Claude" "MissionControl.exe"))
            self._set(state="restarting", message=f"v{latest} installed, restarting…", update_available=False)
            restarting = True
            threading.Timer(1.5, self._restart, args=(rebuild,)).start()
            return self.payload()
        finally:
            if not restarting:
                self._work.release()

    def _restart(self, rebuild_exe: bool) -> None:
        try:
            webview = sys.modules.get("webview")
            windows = list(getattr(webview, "windows", None) or [])
            if windows:
                _spawn_restart_helper(rebuild_exe)
                for window in windows:
                    window.destroy()
                return
            self.exit_code = RESTART_EXIT_CODE
            if os.environ.get("MISSION_CONTROL_LAUNCHER") != "start.ps1":
                _spawn_restart_helper(rebuild_exe)
            if self._server_shutdown:
                self._server_shutdown()
        except Exception as exc:
            self.exit_code = 0
            self._set(state="error", message=f"Installed, but restart manually: {exc}")
            self._work.release()

    def start(self, busy_check: Callable[[], bool], server_shutdown: Callable[[], None]) -> None:
        self._busy_check = busy_check
        self._server_shutdown = server_shutdown
        if os.environ.get("MISSION_CONTROL_NO_UPDATE") or self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="updater", daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        time.sleep(4)
        last_run: float | None = None
        retry = False
        startup = True
        while True:
            delay = 600 if retry else self.settings()["interval_hours"] * 3600
            if last_run is None or time.monotonic() >= last_run + delay:
                try:
                    retry = not self._auto_cycle(startup)
                except Exception as exc:
                    retry = False
                    self._set(state="error", message=str(exc))
                startup = False
                last_run = time.monotonic()
            self._wake.wait(timeout=60)
            self._wake.clear()

    def _auto_cycle(self, startup: bool) -> bool:
        self.check()
        with self._lock:
            newer = self.status["update_available"]
            latest = self.status["latest_version"]
        cfg = self.settings()
        if not newer or not cfg["auto_update"]:
            return True
        if not startup and self._busy_check():
            self._set(message=f"v{latest} is available — installation is waiting while agents are working.")
            return False
        self.install()
        return True


UPDATER = UpdateManager()
