## Caveman mode (always on)

Respond terse like smart caveman. All technical substance stay. Only fluff die.

This applies to chat replies only. The full ruleset is in [.claude/skills/caveman/SKILL.md](.claude/skills/caveman/SKILL.md).

- Commands: `/caveman` (default voice), `/ultracave` (fragments, each fact once), `/megacave` (Classical Chinese). Stop with "stop caveman" or "normal mode".
- Keep the user's language. Keep code, commands, paths, numbers and error strings verbatim. Never drop "not", "never", "no" or "only".
- Always write these in normal, clear English, never in caveman style: code, code comments, commit messages, pull request text, documentation and UI text. Translations of UI text use normal, clear prose in their own language.
- Use normal, clear full sentences for security warnings, confirmations of irreversible actions, step-by-step instructions where order matters, questions to the user, and when the user is confused.

## Skills (always used in this project)

Start every development task with the `production-grade-app-development` skill ([canonical file](.agents/skills/production-grade-app-development/SKILL.md)). It routes to the others: `tdd`, `diagnosing-bugs`, `ui-ux-pro-max`, `impeccable`, `nvidia-skill-finder`, `skill-creator` and the rest of [skills-manifest.json](skills-manifest.json). Load only what the task needs. The full brief is [AI_DEVELOPMENT_PROMPT.md](AI_DEVELOPMENT_PROMPT.md).

Third-party skills are not in git. After a fresh clone, restore the pinned versions:

```powershell
npx skills install -a claude-code -a codex --copy --frozen-lockfile
```

# AGENTS.md — Entry point for AI developers

**Agentorium (Multi-AgentUI)** is a local multi-agent control center for Windows 11 built on the Python 3.12 standard library (`http://127.0.0.1:8787`). It coordinates OAuth accounts and API providers through `claude-code-router` (CCR `:3456`), `CLIProxyAPI` (`:8317`), the Claude Code CLI (`claude.exe`), 8 two-way hooks, a stdlib MCP coordination server (`scripts/mission_mcp.py`), and an Edge WebView2 desktop application (`Agentorium.exe`).

## Read first

1. [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md) — full user, operations and REST API documentation
2. [docs/TECHNICAL.md](docs/TECHNICAL.md) — architecture, solutions, key functions and Windows pitfalls
3. [docs/PROGRESS.md](docs/PROGRESS.md) (local only, not in git) — what is done, current runtime state, known issues
4. [docs/PLAN.md](docs/PLAN.md) (local only, not in git) — prioritized roadmap (`P0 / P1 / P2`)

## Repository map

- `server.py` — main stdlib HTTP/SSE server, state management, Settings, usage metering, MCP context, Claude app mode switch
- `desktop_app.py` — `pywebview` / Edge WebView2 wrapper (calls `server.create_server(...)` dynamically)
- `onboarding.py`, `updater.py`, `github_auth.py`, `reporter.py`, `applog.py`, `errorcodes.py` — setup wizard, auto-update, GitHub sign-in, error reports, logging, error codes
- `static/` — `index.html`, `styles.css`, `app.js`, `i18n.js`, `locales/`, `office3d.js`, `office2d_embed.js`, `office.html/.js`, `icon.ico`
- `scripts/sync-ccr-config.py` — syncs `.env` + `data/*` into CCR's `%APPDATA%\claude-code-router\config.sqlite`
- `scripts/mission_mcp.py` — stdio JSON-RPC 2.0 MCP server (7 tools for coordinating live GUI agents)
- `scripts/install-hooks.ps1`, `scripts/build-desktop-exe.ps1`, `scripts/claw3d_gateway_bridge.js` — helper scripts
- `hooks/mission_hook.py` — UTF-8 Claude Code hook bridge (fail-open, `MISSION_CONTROL_AGENT_ID` attribution)
- `configs/` — `ccr-config.json` *(do not edit!)*, `claude-hooks.json`, `cliproxy-config.yaml`, `github.json`, `report.json`
- `tests/test_mission_control.py` — integration and syntax tests; `tests/test_agent_stop.py` — stopping a run, with a fake CLI
- `start.ps1` / `start.bat`, `app.bat`, `login-oauth.ps1`, `modal_vllm.py` — launchers and extras
- Gitignored runtime: `.env`, `.auth/`, `bin/`, `data/`, `logs/`, `vendor/`, `build/`, `Agentorium.exe`

## Hard rules

1. **No secrets and no e-mail addresses** in code, logs, tests or documentation (never print an API key, OAuth token, `local-gateway` key or personal address; refer to accounts only by prefix, e.g. `acct-xxxxxxxx`).
2. **Do not edit `configs/ccr-config.json`** (the unit tests check its structure).
3. **`GET /api/pool` always returns exactly the 12 keys** (`cliproxy`, `ccr`, `opencode_go`, `nvidia`, `github_models`, `cerebras`, `mistral`, `openrouter`, `groq`, `ai_studio`, `modal_vllm`, `claude_cli`).
4. **Server = Python 3.12 stdlib only.** Do not add external pip dependencies to `server.py`, `hooks/mission_hook.py` or `scripts/mission_mcp.py`.
5. **UTF-8 everywhere:** every `subprocess` `text=True` call gets `encoding="utf-8", errors="replace"`; for stdio JSON-RPC / hooks use `sys.stdin.buffer` / `sys.stdout.buffer`.
6. **Safe DOM:** in `static/app.js`, produce all dynamic text with `document.createElement` / `textContent` (do not use untrusted `innerHTML`).
7. **Keep the signature of `server.create_server(...)`** — `Agentorium.exe` loads it dynamically, so a restart is enough after backend/UI changes (no PyInstaller rebuild needed).
8. **Windows / PowerShell 5.1:** no `&&` / `||` chaining (use `;` + `$LASTEXITCODE`). Start long-lived background processes (`Agentorium.exe`, `ccr start`) with `Invoke-CimMethod -ClassName Win32_Process -MethodName Create`, otherwise the shell's job object kills them.
9. **CCR restart:** `ccr restart` does not exist — always `ccr stop` then `ccr start`.
10. **Stop `Agentorium.exe` before testing**, because the test suite temporarily saves and deletes `data/mission_state.json`.
11. **Release = version bump:** the auto-updater (`updater.py`) watches the `VERSION` file on the `main` branch. Bump the version for changes meant for users, otherwise they do not spread. Changing `desktop_app.py` / the icon also means rebuilding the EXE.
12. **UI strings go through `static/i18n.js`,** and every key must be present in every `static/locales` file.
13. **Never commit directly to `main`, `development` or `feature/stablebuild`:** work on a separate branch and open a pull request into `feature/stablebuild`.

## Basic commands

```powershell
# Syntax check
python -m py_compile server.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py
node --check static\app.js

# Testing (after stopping the EXE!)
python -m unittest tests/test_mission_control.py tests/test_agent_stop.py

# Persistent EXE start on Windows (run from the repository folder)
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = "`"$PWD\Agentorium.exe`""; CurrentDirectory = "$PWD" }
```

## When you finish a task

Update [docs/PROGRESS.md](docs/PROGRESS.md) (local only, not in git) (changelog + status) after every change, so the next AI tool knows exactly where the project stands.
