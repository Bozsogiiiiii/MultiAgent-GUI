#!/usr/bin/env python3

from __future__ import annotations

import datetime
import json
import os
import re
import sqlite3
import sys
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
CCR_CONFIG_JSON = REPO_ROOT / "configs" / "ccr-config.json"
CLIPROXY_AUTH_DIR = REPO_ROOT / ".auth" / "cliproxy"

DEFAULT_CANDIDATES = [
    "cerebras,qwen-3.8-27b",
    "gemini,gemini-3.5-flash-lite",
    "nvidia,nvidia/nemotron-3.5-lightning-30b-a3b",
    "openrouter,nvidia/nemotron-3.5-lightning:free",
    "cerebras,gpt-oss-120b",
]

THINK_CANDIDATES = [
    "cerebras,qwen-3.8-27b",
    "gemini,gemini-3.5-flash-lite",
    "nvidia,nvidia/nemotron-3.5-lightning-30b-a3b",
    "cerebras,gpt-oss-120b",
]

BACKGROUND_CANDIDATES = [
    "cerebras,qwen-3.8-27b",
    "gemini,gemini-3.5-flash-lite",
    "nvidia,nvidia/nemotron-3.5-lightning-30b-a3b",
    "openrouter,nvidia/nemotron-3.5-lightning:free",
]

FALLBACK_CANDIDATES = [
    "cerebras,qwen-3.8-27b",
    "gemini,gemini-3.5-flash-lite",
    "nvidia,nvidia/nemotron-3.5-lightning-30b-a3b",
    "openrouter,nvidia/nemotron-3.5-lightning:free",
    "cerebras,gpt-oss-120b",
]


def _load_dotenv() -> None:
    env_path = REPO_ROOT / ".env"
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8-sig", errors="replace").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and "\0" not in line and key not in os.environ:
                os.environ[key] = val
    except OSError:
        pass


def _fetch_opencode_go_models(api_key: str) -> list[str]:
    req = urllib.request.Request(
        "https://opencode.ai/zen/go/v1/models",
        headers={"Authorization": f"Bearer {api_key}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        data = payload.get("data") if isinstance(payload, dict) else None
        if isinstance(data, list):
            ids = [str(item["id"]).strip() for item in data if isinstance(item, dict) and item.get("id")]
            return ids
    except (OSError, ValueError, urllib.error.URLError):
        pass
    return []


def _fetch_cliproxy_models(port: int, api_key: str) -> list[str]:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/models",
        headers={"Authorization": f"Bearer {api_key}"},
    )
    try:
        with urllib.request.urlopen(req, timeout=3.0) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        data = payload.get("data") if isinstance(payload, dict) else None
        if isinstance(data, list):
            seen: set[str] = set()
            ids: list[str] = []
            for item in data:
                if isinstance(item, dict) and item.get("id"):
                    mid = str(item["id"]).strip()
                    if mid and mid not in seen:
                        seen.add(mid)
                        ids.append(mid)
            return ids
    except (OSError, ValueError, urllib.error.URLError):
        pass
    return []


def _resolve_env_ref(val: str) -> str:
    s = (val or "").strip()
    if s.startswith("$") and len(s) > 1:
        return os.environ.get(s[1:], "").strip()
    return s


def _has_cliproxy_oauth_tokens(auth_dir: Path = CLIPROXY_AUTH_DIR) -> bool:
    dirs = [auth_dir]
    alt_dir = REPO_ROOT / "configs" / ".auth" / "cliproxy"
    if alt_dir != auth_dir:
        dirs.append(alt_dir)
    for d in dirs:
        if not d.is_dir():
            continue
        try:
            if any(p.is_file() and p.suffix.lower() == ".json" for p in d.iterdir()):
                return True
        except OSError:
            continue
    return False


def _env_port(name: str, default: int) -> int:
    try:
        port = int(os.environ.get(name, "").strip() or default)
    except ValueError:
        return default
    return port if 0 < port < 65536 else default


def _any_enabled_route(providers: list[dict], default: str) -> str:
    for p in providers:
        models = p.get("models")
        if p.get("enabled", True) and isinstance(models, list) and models:
            return f"{p.get('name', '')},{models[0]}"
    return default


def _pick_first_enabled(candidates: list[str], enabled_names: set[str], fallback: str) -> str:
    for entry in candidates:
        provider = entry.split(",", 1)[0].strip()
        if provider in enabled_names:
            return entry
    return fallback


def _read_json(path: Path) -> object:
    try:
        return json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return None


def _read_app_config(db_path: Path) -> dict | None:
    con = sqlite3.connect(str(db_path))
    try:
        row = con.execute("SELECT value_json FROM app_config WHERE key = 'default'").fetchone()
    finally:
        con.close()
    return json.loads(row[0]) if row else None


def _backup_db(db_path: Path) -> None:
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    source = sqlite3.connect(str(db_path))
    try:
        target = sqlite3.connect(str(db_path.with_name(f"{db_path.name}.agentorium-{stamp}.bak")))
        try:
            source.backup(target)
        finally:
            target.close()
    finally:
        source.close()
    for old in sorted(db_path.parent.glob(f"{db_path.name}.agentorium-*.bak"))[:-5]:
        old.unlink(missing_ok=True)


def _custom_provider_names() -> set[str]:
    data = _read_json(REPO_ROOT / "data" / "custom_api_providers.json")
    entries = data.get("entries") if isinstance(data, dict) else None
    return {
        str(e.get("name") or e.get("provider_id") or "").strip()
        for e in (entries if isinstance(entries, list) else [])
        if isinstance(e, dict)
    } - {""}


def _merge_providers(current: list[dict], managed: list[dict], owned: set[str]) -> list[dict]:
    by_name = {str(p.get("name", "")).strip(): p for p in current}
    merged = [{**by_name.get(str(p.get("name", "")).strip(), {}), **p} for p in managed]
    taken = {str(p.get("name", "")).strip() for p in managed}
    for name, provider in by_name.items():
        if name not in taken and name not in owned:
            merged.append(provider)
    return merged


def apply_app_modes(prof: dict, claude_app_mode: str, codex_app_mode: str) -> None:
    """Enable or disable CCR's global takeover per app; an empty mode leaves the profile as is."""
    for agent, block_key, mode, routed in (
        ("claude-code", "claudeCode", claude_app_mode, "ccr_3p"),
        ("codex", "codex", codex_app_mode, "ccr"),
    ):
        if not mode:
            continue
        wanted = mode == routed
        block = prof.get(block_key)
        if isinstance(block, dict):
            block["enabled"] = wanted
        entries = prof.get("profiles")
        if isinstance(entries, list):
            for entry in entries:
                if isinstance(entry, dict) and entry.get("agent") == agent:
                    entry["enabled"] = wanted


def main() -> int:
    _load_dotenv()
    appdata = os.environ.get("APPDATA", "")
    if not appdata:
        return 0
    db_path = Path(appdata) / "claude-code-router" / "config.sqlite"
    if not db_path.exists() or not CCR_CONFIG_JSON.exists():
        return 0

    with CCR_CONFIG_JSON.open("r", encoding="utf-8") as f:
        repo_cfg = json.load(f)

    cliproxy_port = _env_port("CLIPROXY_PORT", 8317)
    cliproxy_key = os.environ.get("CLIPROXY_API_KEY", "").strip() or "cliproxy-local-key"
    ccr_port = _env_port("CCR_PORT", 3456)
    modal_url = os.environ.get("MODAL_VLLM_URL", "").strip()
    modal_key = os.environ.get("MODAL_VLLM_API_KEY", "").strip()

    cliproxy_live_models = _fetch_cliproxy_models(cliproxy_port, cliproxy_key)
    if cliproxy_live_models:
        dated_claude_re = re.compile(r"^(?:[^/]+/)?claude-.*-202\d{5}$", re.IGNORECASE)
        has_nondated_claude = any(
            "claude" in m.lower() and not dated_claude_re.match(m)
            for m in cliproxy_live_models
        )
        if has_nondated_claude:
            cliproxy_live_models = [
                m for m in cliproxy_live_models
                if not dated_claude_re.match(m)
            ]
    has_oauth = _has_cliproxy_oauth_tokens() or bool(cliproxy_live_models)

    providers: list[dict] = []
    for p in repo_cfg.get("Providers", []):
        entry = dict(p)
        name = str(entry.get("name", "")).strip()
        if name == "cliproxy":
            entry["api_base_url"] = f"http://127.0.0.1:{cliproxy_port}/v1/chat/completions"
            entry["api_key"] = cliproxy_key
            entry["enabled"] = has_oauth
            if cliproxy_live_models:
                entry["models"] = cliproxy_live_models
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
            if name == "opencode_go" and resolved_key:
                live_models = _fetch_opencode_go_models(resolved_key)
                if live_models:
                    entry["models"] = live_models
        providers.append(entry)

    custom_providers_path = REPO_ROOT / "data" / "custom_api_providers.json"
    if custom_providers_path.is_file():
        existing_names = {str(p.get("name", "")).strip() for p in providers}
        try:
            custom_data = json.loads(custom_providers_path.read_text(encoding="utf-8", errors="replace"))
            custom_entries = custom_data.get("entries") if isinstance(custom_data, dict) else None
        except (OSError, ValueError, json.JSONDecodeError):
            custom_entries = None
        if isinstance(custom_entries, list):
            for ce in custom_entries:
                if not isinstance(ce, dict):
                    continue
                cname = str(ce.get("name") or ce.get("provider_id") or "").strip()
                c_url = str(ce.get("api_base_url") or "").strip()
                c_env = str(ce.get("env_key") or "").strip()
                raw_models = ce.get("models")
                c_models = [str(m).strip() for m in (raw_models if isinstance(raw_models, list) else []) if str(m).strip()]
                c_key = os.environ.get(c_env, "").strip() if c_env else ""
                if (
                    cname
                    and cname not in existing_names
                    and c_url.startswith(("http://", "https://"))
                    and c_models
                    and c_key
                ):
                    providers.append({
                        "name": cname,
                        "api_base_url": c_url,
                        "api_key": c_key,
                        "models": c_models,
                        "enabled": True,
                    })
                    existing_names.add(cname)

    cfg = _read_app_config(db_path)
    if cfg is None:
        return 0
    original = json.dumps(cfg, sort_keys=True)

    manifest_path = REPO_ROOT / "data" / "ccr_managed_providers.json"
    manifest = _read_json(manifest_path)
    previous = {str(n) for n in manifest} if isinstance(manifest, list) else None
    repo_names = {str(p.get("name", "")).strip() for p in repo_cfg.get("Providers", [])}
    custom_names = _custom_provider_names()
    managed_names = {str(p.get("name", "")).strip() for p in providers}
    current = [p for p in (cfg.get("Providers") or []) if isinstance(p, dict)]
    if previous is None:
        previous = {
            str(p.get("name", "")).strip()
            for p in current
            if re.match(r"^custom_.+_[0-9a-f]{4}$", str(p.get("name", "")).strip())
        }
    providers = _merge_providers(current, providers, previous | repo_names | custom_names)

    enabled_names = {str(p.get("name", "")).strip() for p in providers if p.get("enabled", True)}
    repo_router = repo_cfg.get("Router") if isinstance(repo_cfg.get("Router"), dict) else {}

    spare_route = _any_enabled_route(providers, "cliproxy,claude-sonnet-4-5")

    def _repo_route(key: str, other: str) -> str:
        route = str(repo_router.get(key) or "").strip()
        return route if route.split(",", 1)[0].strip() in enabled_names else other

    if has_oauth:
        cliproxy_models = next(
            (p.get("models") or [] for p in providers if p.get("name") == "cliproxy"),
            [],
        )
        claude_models = [str(m) for m in cliproxy_models if "claude" in str(m).lower()]
        if claude_models:
            sonnet_prefs = [
                "claude-sonnet-5-6",
                "claude-sonnet-5-5",
                "claude-sonnet-4-6",
                "claude-sonnet-5",
            ]
            opus_prefs = [
                "claude-opus-5-6",
                "claude-opus-5-5",
                "claude-opus-4-6",
                "claude-opus-5",
            ]
            sonnet = next((m for m in sonnet_prefs if m in claude_models), None)
            if not sonnet:
                sonnet_list = [m for m in claude_models if "sonnet" in m.lower()]
                sonnet = sonnet_list[-1] if sonnet_list else claude_models[-1]
            opus = next((m for m in opus_prefs if m in claude_models), None)
            if not opus:
                opus_list = [m for m in claude_models if "opus" in m.lower()]
                opus = opus_list[-1] if opus_list else sonnet
            default_route = f"cliproxy,{sonnet}"
            think_route = f"cliproxy,{opus}"
        else:
            default_route = _pick_first_enabled(
                DEFAULT_CANDIDATES,
                enabled_names,
                _repo_route("default", spare_route),
            )
            think_route = _pick_first_enabled(
                THINK_CANDIDATES,
                enabled_names,
                _repo_route("think", default_route),
            )
    else:
        default_route = _pick_first_enabled(
            DEFAULT_CANDIDATES,
            enabled_names,
            _repo_route("default", spare_route),
        )
        think_route = _pick_first_enabled(
            THINK_CANDIDATES,
            enabled_names,
            _repo_route("think", default_route),
        )

    repo_bg = str(repo_router.get("background") or "").strip()
    if repo_bg and repo_bg.split(",", 1)[0].strip() in enabled_names:
        bg_route = repo_bg
    else:
        bg_route = _pick_first_enabled(BACKGROUND_CANDIDATES, enabled_names, default_route)

    repo_long = str(repo_router.get("longContext") or "").strip()
    if repo_long and repo_long.split(",", 1)[0].strip() in enabled_names:
        long_route = repo_long
    else:
        long_route = default_route

    repo_web = str(repo_router.get("webSearch") or "").strip()
    if repo_web and repo_web.split(",", 1)[0].strip() in enabled_names:
        web_route = repo_web
    else:
        web_route = long_route

    fallback_models = [
        entry for entry in FALLBACK_CANDIDATES
        if entry.split(",", 1)[0].strip() in enabled_names
    ]

    claude_app_mode = ""
    codex_app_mode = ""
    routing_cfg_path = REPO_ROOT / "data" / "routing_config.json"
    if routing_cfg_path.is_file():
        try:
            rcfg = json.loads(routing_cfg_path.read_text(encoding="utf-8", errors="replace"))
        except (OSError, ValueError, json.JSONDecodeError):
            rcfg = {}
        if isinstance(rcfg, dict):
            raw_mode = str(rcfg.get("claude_app_mode") or "").strip().lower()
            if raw_mode in ("native", "ccr_3p"):
                claude_app_mode = raw_mode
            raw_codex_mode = str(rcfg.get("codex_app_mode") or "").strip().lower()
            if raw_codex_mode in ("native", "ccr"):
                codex_app_mode = raw_codex_mode

            def _valid_route(val: object) -> str:
                s = str(val or "").strip()
                if not s or "," not in s:
                    return ""
                prov = s.split(",", 1)[0].strip()
                return s if prov in enabled_names else ""

            rp = _valid_route(rcfg.get("primary"))
            rt = _valid_route(rcfg.get("think"))
            rb = _valid_route(rcfg.get("background"))
            if rp:
                default_route = rp
            if rt:
                think_route = rt
            if rb:
                bg_route = rb
            custom_fbs = [
                r for r in (
                    _valid_route(rcfg.get("fallback1")),
                    _valid_route(rcfg.get("fallback2")),
                    _valid_route(rcfg.get("fallback3")),
                )
                if r
            ]
            if custom_fbs:
                fallback_models = custom_fbs

    cfg["Providers"] = providers
    cfg["HOST"] = "127.0.0.1"
    cfg["PORT"] = ccr_port
    cfg["gateway"] = {"enabled": True, "host": "127.0.0.1", "port": ccr_port}
    cfg["routerEndpoint"] = f"http://127.0.0.1:{ccr_port}"

    prof = cfg.get("profile")
    if isinstance(prof, dict):
        apply_app_modes(prof, claude_app_mode, codex_app_mode)

    router = cfg.get("Router") or {}
    router["default"] = default_route
    router["think"] = think_route
    router["background"] = bg_route
    router["longContext"] = long_route
    router["longContextThreshold"] = int(repo_router.get("longContextThreshold") or 60000)
    router["webSearch"] = web_route
    router.setdefault("builtInRules", {"claude-code": {"enabled": True}, "codex": {"enabled": True}})
    router["fallback"] = {
        "mode": "on",
        "models": fallback_models,
        "retryCount": 1,
    }
    router.setdefault("rules", [])
    cfg["Router"] = router

    if json.dumps(cfg, sort_keys=True) != original:
        _backup_db(db_path)
        now = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
        con = sqlite3.connect(str(db_path))
        try:
            con.execute(
                "UPDATE app_config SET value_json = ?, updated_at = ? WHERE key = 'default'",
                (json.dumps(cfg), now),
            )
            con.commit()
        finally:
            con.close()

    try:
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(sorted(managed_names)), encoding="utf-8")
    except OSError:
        pass

    enabled = [str(p.get("name", "")) for p in providers if p.get("enabled", True)]
    print(
        f"[ccr-sync] Synced {len(providers)} providers into config.sqlite "
        f"(enabled: {', '.join(enabled)})"
    )
    print(
        f"[ccr-sync] OAuth tokens={has_oauth} | default={default_route} | think={think_route} "
        f"| background={bg_route} | fallback=on ({len(fallback_models)} models, retryCount=1)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
