# Claude Mission Control (Multi-AgentUI)

**HU / EN Quickstart** — Windows 11 unified multi-agent orchestration UI (web & native desktop app) with **3 instant visual modes inside Mission Control**, **Agent Designer** (`TheJacksonCode/Agent-Architecture`), local disk persistence, streaming `claude -p`, **claude-code-router (CCR)** automatic fallback, **CLIProxyAPI**, and optional **Modal vLLM**.

## Dokumentáció

- [AGENTS.md](AGENTS.md) — Rövid belépőpont és kötelező szabályok AI fejlesztőeszközöknek
- [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md) — Részletes felhasználói, üzemeltetési és REST API dokumentáció
- [docs/TECHNICAL.md](docs/TECHNICAL.md) — Architektúra, megoldott problémák és Windows buktatók
- [docs/PROGRESS.md](docs/PROGRESS.md) — Haladás, changelog és jelenlegi futási állapot
- [docs/PLAN.md](docs/PLAN.md) — Prioritásos fejlesztési terv (`P0 / P1 / P2`)

---

## Unified Architecture / Egységesített architektúra

| Layer | Component | Port / Path |
|---|---|---|
| **Desktop App** | `ClaudeMissionControl.exe` (Edge WebView2) | Double-click / Desktop shortcut (`app.bat`, `desktop_app.py`) |
| **Main UI** | Unified **Mission Control** (`Normal Mode` / `Office 3D` / `Office 2D`) + **Agent Designer** (`/designer`) | `http://127.0.0.1:8787` |
| **Office 3D** | Built-in native **Three.js** ES module (`static/office3d.js`, local `static/vendor/three/`) | Zero separate server |
| **Office 2D** | Built-in isometric **2D Pixel Office** (`static/office2d_embed.js`) | Zero separate server |
| **Persistence** | Local atomic JSON state (`data/mission_state.json`, gitignored) | `GET /api/state`, `POST /api/prefs`, `POST /api/state/reset` |
| **Router (CCR)** | `@musistudio/claude-code-router` with automatic `429`/error fallback | `3456` (`configs/ccr-config.json`, `scripts/sync-ccr-config.py`) |
| **Proxy (OAuth)** | `bin/cliproxyapi.exe` | `8317` (`configs/cliproxy-config.yaml`) |
| **GPU Fallback** | `modal_vllm.py` (Modal serverless vLLM) | Remote HTTPS |

---

## Visual Modes & Controls / Vizualizációs módok

All controls stay identical across every visual mode — top status bar, Project picker, **Clear Session**, `Demo Raj Indítása`, **12-pill Provider Pool**, red **Permission Approval Required (Approve / Deny)** alert strip, Right Panel **Live Chat**, **Activity Feed**, and **Git Worktrees**:

- **`Normal Mode`** (`Alt+1`, default): SVG-connected Agent Hierarchy Tree with inline prompt inputs on every card.
- **`Office 3D`** (`Alt+2`): Native offline Three.js isometric developer HQ with live LED Pool server rack, animated agent characters, floating tool/permission bubbles, orbit camera, and docked quick-prompt bar.
- **`Office 2D`** (`Alt+3`): Crisp `560x324` isometric pixel-art office with animated desks, 12-LED Pool rack, click-to-chat selection, and docked quick-prompt bar.
- **Tab 2 — Agent Designer** (`Ctrl+2`): Embedded `/designer` canvas plus a **Deploy Team Preset** dropdown (*Full-Stack Squad*, *Five Minds Protocol*, *Cascade Cost Team*) calling `POST /api/team/deploy` and switching straight back to Mission Control.

Keyboard shortcuts: `Ctrl+1` / `Ctrl+2` (tabs), `Alt+1` / `Alt+2` / `Alt+3` (visual modes), `Esc` (close modals & menus). Visual mode persists in both `localStorage` (`mc:visual_mode`) and `data/mission_state.json` via `POST /api/prefs`.

---

## Windows Desktop App / Asztali alkalmazás

Fast native Windows 11 desktop window (Edge WebView2) that launches only the 3 lean layers (**Mission Control**, **CLIProxyAPI**, **CCR Router**) — zero Next.js / Claw3D background server required:

- **Desktop Shortcut**: `Claude Mission Control`
- **Standalone EXE**: Double-click `ClaudeMissionControl.exe`
- **Python launcher**: Double-click `app.bat` (or run `python desktop_app.py`)

Rebuild & smoke-test:

```powershell
.\scripts\build-desktop-exe.ps1
.\ClaudeMissionControl.exe --smoke-test --no-router --port 8798
```

---

## Quick Start / Gyorsindítás

Double-click **`start.bat`** (Windows), or run from PowerShell:

```powershell
# Basic launch (starts CLIProxyAPI, CCR, and server.py, opens browser)
.\start.ps1

# Options
.\start.ps1 -NoBrowser       # Don't open browser automatically
.\start.ps1 -NoRouter        # Skip CLIProxyAPI & CCR
.\start.ps1 -InstallHooks    # Merge configs\claude-hooks.json into ~/.claude/settings.json
.\start.ps1 -Port 8787       # Custom port
```

`start.ps1` syncs keys and smart fallback routing from `.env` into Claude Code Router (`%APPDATA%\claude-code-router\config.sqlite`) via `scripts/sync-ccr-config.py` before starting CCR:
- `Router.fallback.mode = "on"` with automatic failover across enabled providers.
- Active `default`/`background` routing works immediately even before OAuth login (using `cerebras,qwen-3.8-27b` for background tasks).

Live prompts run `claude -p ... --output-format stream-json --verbose`, streaming tool calls and text directly into the Right Panel Live Chat and SSE stream.

---

## Hooks Setup / Claude Hook-ok telepítése

`scripts/install-hooks.ps1` uses Python's case-sensitive JSON parser (avoiding PowerShell 5.1 duplicate-key errors such as `NO_PROXY`/`no_proxy`) and creates timestamped backups before merging `configs\claude-hooks.json` into `$env:USERPROFILE\.claude\settings.json`:

```powershell
.\scripts\install-hooks.ps1 -DryRun      # Preview changes
.\scripts\install-hooks.ps1              # Apply changes
.\scripts\install-hooks.ps1 -Uninstall   # Remove added hook entries
```

---

## Environment Variables (`.env`) & OAuth

Fill in any API keys you have inside `.env` (gitignored; empty keys are safe) and restart `start.bat`:

```env
GROQ_API_KEY=
GEMINI_API_KEY=
OPENROUTER_API_KEY=
MODAL_VLLM_URL=
MODAL_VLLM_API_KEY=
```

Connect optional pooled OAuth accounts (`bin\cliproxyapi.exe` on `http://127.0.0.1:8317`) with:

```powershell
.\login-oauth.ps1
```

Optional Modal serverless vLLM endpoint:

```powershell
python -m modal token new
python -m modal deploy modal_vllm.py
```
