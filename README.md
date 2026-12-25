# Claude Mission Control (Multi-AgentUI)

**HU / EN Quickstart** — Windows 11 local multi-agent orchestration UI combining Mission Control, **Agent Designer** (`TheJacksonCode/Agent-Architecture`), **claude-code-router (CCR)**, **CLIProxyAPI**, and optional **Modal vLLM**.

---

## Architecture / Architektúra

| Layer | Component | Port / Path |
|---|---|---|
| **UI** | Mission Control + Agent Designer (`/designer/`) | `http://127.0.0.1:8787` |
| **Orchestrator** | `python server.py` | `8787` |
| **Router (CCR)** | `@musistudio/claude-code-router` | `3456` (`configs/ccr-config.json`) |
| **Proxy (OAuth)** | `bin/cliproxyapi.exe` | `8317` (`configs/cliproxy-config.yaml`) |
| **GPU Fallback** | `modal_vllm.py` (Modal serverless vLLM) | Remote HTTPS |

---

## Installed Tooling / Telepített eszközök

- **Node.js LTS** (`v26.15.1`) & **npm** (`11.21.3`)
- **Claude Code CLI** (`@anthropic-ai/claude-code`, `2.1.358`)
- **claude-code-router** (`@musistudio/claude-code-router`, `ccr`)
- **Modal CLI** (`modal 1.7.1`, Python 3.12)
- **CLIProxyAPI** (`v8.1.38`, `bin/cliproxyapi.exe`)
- **Agent Designer** (`vendor/agent-architecture`, static HTML — no Vite build required)

---

## Quick Start / Gyorsindítás

Double-click **`start.bat`** (Windows), or run from PowerShell:

```powershell
# Basic launch (starts CLIProxyAPI, CCR, and server.py, opens browser)
.\start.ps1

# Options
.\start.ps1 -NoBrowser       # Don't open browser automatically
.\start.ps1 -NoRouter        # Only start Mission Control UI/server.py
.\start.ps1 -InstallHooks    # Merge configs\claude-hooks.json into ~/.claude/settings.json
.\start.ps1 -Port 8787       # Custom port
```

Press `Ctrl+C` to stop Mission Control and any child processes started by `start.ps1`.
`start.ps1` automatically syncs keys from `.env` into Claude Code Router (`%APPDATA%\claude-code-router\config.sqlite`) before starting CCR.

---

## Hooks Setup / Claude Hook-ok telepítése

`scripts/install-hooks.ps1` safely merges `configs\claude-hooks.json` into `$env:USERPROFILE\.claude\settings.json` (creating a timestamped backup `settings.json.bak.<timestamp>` and preserving existing settings):

```powershell
.\scripts\install-hooks.ps1 -DryRun      # Preview changes
.\scripts\install-hooks.ps1              # Apply changes
.\scripts\install-hooks.ps1 -Uninstall   # Remove added hook entries
```

---

## Environment Variables (`.env`) / Ingyenes API kulcsok

A pre-created `.env` file is already in the repo root (gitignored) with Hungarian/English guidance. Just fill in the keys you have and restart `start.bat`:

```env
GROQ_API_KEY=
GEMINI_API_KEY=
OPENROUTER_API_KEY=
MODAL_VLLM_URL=
MODAL_VLLM_API_KEY=
```

Empty keys are completely safe — nothing crashes before you fill them in.

---

## CLIProxyAPI OAuth Login

Run the interactive helper to connect or view pooled OAuth accounts (tokens saved in `.auth\cliproxy`):

```powershell
.\login-oauth.ps1
```

Or invoke `bin\cliproxyapi.exe` directly:

```powershell
.\bin\cliproxyapi.exe -config configs\cliproxy-config.yaml -claude-login
.\bin\cliproxyapi.exe -config configs\cliproxy-config.yaml -codex-login
.\bin\cliproxyapi.exe -config configs\cliproxy-config.yaml -antigravity-login
.\bin\cliproxyapi.exe -config configs\cliproxy-config.yaml -google-ultra-login
```

Follow the browser OAuth flow for each account you want pooled on `http://127.0.0.1:8317`.

---

## Modal vLLM Deploy (Optional)

```powershell
python -m modal token new
python -m modal deploy modal_vllm.py
```

Copy the deployed endpoint URL into `.env` (`MODAL_VLLM_URL=...`) or `configs/ccr-config.json`.
