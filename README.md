<div align="center">

<h1>Agentorium</h1>

<p><strong>A local control center for running a team of Claude Code agents on Windows 11.</strong></p>

<p>One window for your subscriptions, API keys, model routing and fallbacks,<br/>live agent-to-agent coordination and permission approvals.</p>

<p>
  <img src="https://img.shields.io/badge/platform-Windows%2011-0078D6?logo=windows11&logoColor=white" alt="Windows 11" />
  <img src="https://img.shields.io/badge/server-Python%203.12%20stdlib-3776AB?logo=python&logoColor=white" alt="Server: Python 3.12 standard library" />
  <img src="https://img.shields.io/badge/UI-English%20%7C%20Magyar%20%7C%20Deutsch%20%7C%20Espa%C3%B1ol%20%7C%20Fran%C3%A7ais-0A7E8C" alt="UI languages: English, Hungarian, German, Spanish, French" />
  <img src="https://img.shields.io/badge/MCP-stdio%20JSON--RPC-7C3AED" alt="MCP over stdio" />
</p>

<p>
  <a href="#what-it-is">What it is</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#error-reporting-and-privacy">Privacy</a> ·
  <a href="#troubleshooting">Troubleshooting</a>
</p>

</div>

---

## What it is

Agentorium is a small local web server (`http://127.0.0.1:8787`), with an optional native desktop window, that drives the [Claude Code](https://claude.com/claude-code) CLI. It puts these in front of you in one place:

- live agent sessions with streamed chat and Approve / Deny prompts,
- several OAuth subscription accounts (through CLIProxyAPI) and many API providers,
- routing through `claude-code-router` (CCR), with per-agent fallback chains,
- an MCP server that lets agents see, create and message each other.

It is meant for developers who juggle several AI subscriptions and API keys and want to run multiple specialized agents without losing track of models or cost.

## Screenshots

<p align="center">
  <img src="docs/screenshots/dashboard.png" alt="Normal mode: agent hierarchy, provider pool and live chat" width="100%" />
  <br/>
  <sub><b>Normal mode</b> — agent hierarchy, provider pool, live chat and activity feed</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/office-2d.png" alt="Office 2D view" width="100%" />
      <br/><sub><b>Office 2D</b> — isometric pixel office</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/settings-accounts.png" alt="Settings: OAuth accounts with usage meters" width="100%" />
      <br/><sub><b>Settings → Accounts</b> — OAuth accounts and usage meters</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/settings-api.png" alt="Settings: API providers with pricing badges" width="100%" />
      <br/><sub><b>Settings → API</b> — providers and pricing badges</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/settings-routing.png" alt="Settings: routing, fallbacks and Claude app mode" width="100%" />
      <br/><sub><b>Settings → Routing &amp; Models</b> — fallbacks and Claude app mode</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/setup-wizard.png" alt="Setup wizard: the list of required programs" width="100%" />
      <br/><sub><b>Setup wizard</b> — installs what is missing</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/settings-updates.png" alt="Settings: updates, GitHub account and log" width="100%" />
      <br/><sub><b>Settings → Updates &amp; GitHub</b> — updates, sign-in and log</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>The accounts, keys and usage figures in the screenshots are made-up examples.</sub></p>

## Features

| | |
|---|---|
| **Three views** | Normal (agent tree), Office 3D (Three.js, bundled for offline use) and Office 2D (pixel art). Switch with `Alt+1/2/3`. |
| **Live agents** | Streamed `claude -p` output, per-agent model choice, Git worktree list, activity feed. |
| **Permission approvals** | Claude Code `PermissionRequest` hooks appear as an Approve / Deny bar. |
| **OAuth account pool** | 9 sign-in types (Claude, Codex, Google Ultra, Antigravity, xAI, Copilot, Kimi, Devin, Meta); pin a request to one account or round-robin across them. |
| **API providers** | 16 catalog entries, including a custom OpenAI-compatible endpoint, with Free / Paid / Custom badges and usage meters where the provider exposes data. |
| **Fallback chains** | Primary → Fallback 1 → 2 → 3 per agent, plus CCR-level fallback. |
| **Agent-to-agent (MCP)** | 7 tools: `list_agents`, `read_agent_messages`, `spawn_agent`, `deploy_team`, `send_message_to_agent`, `configure_agent`, `list_available_models`. |
| **Team presets** | Deploy a whole team in one click. An embedded Agent Designer tab is available if you add its optional external build (see below). |
| **Claude app mode** | Switch your regular Claude Desktop / CLI between its built-in models and the CCR gateway. |
| **Setup wizard** | Checks and installs what is missing on first run. |
| **Auto-update and error reports** | Follows the `main` branch; reports are sent only when you press the button. |

## Quick start

### Requirements

| Component | Needed for |
|---|---|
| Windows 11 (64-bit), PowerShell 5.1+ | Everything |
| Python 3.12+ on `PATH` | Running from source |
| Node.js LTS, Claude Code CLI, `claude-code-router` 3.1.6 | Live agents and routing (the wizard can install them) |
| CLIProxyAPI (`bin/cliproxyapi.exe`) | OAuth accounts (the wizard can install it) |
| `pywebview` (`pip install pywebview`) and Edge WebView2 | Desktop window only (`app.bat`) |
| PyInstaller | Building `Agentorium.exe` only |

### Run it

```powershell
git clone https://github.com/Bozsogiiiiii/MultiAgent-GUI.git
cd MultiAgent-GUI
Copy-Item .env.example .env   # optional: keys can also be added in the UI
.\start.bat                   # starts the services and opens the browser
```

| Start with | What you get |
|---|---|
| `start.bat` or `.\start.ps1` | CLIProxyAPI, CCR and the server, then the UI in your browser. |
| `app.bat` or `python desktop_app.py` | The same in a native window. Flags: `--port <N>`, `--no-router`, `--no-claw3d`, `--smoke-test`. |
| `Agentorium.exe` | The desktop window as a single executable. It is **not** in the repository; build it yourself. |

`start.ps1` accepts `-NoBrowser`, `-NoRouter`, `-NoClaw3D`, `-InstallHooks` and `-Port <N>`.

Build the executable (needs PyInstaller and pywebview):

```powershell
.\scripts\build-desktop-exe.ps1
.\Agentorium.exe --smoke-test --no-router --port 8798
```

### Claude Code hooks

```powershell
.\scripts\install-hooks.ps1 -DryRun     # preview
.\scripts\install-hooks.ps1             # install the 8 hooks (backs up settings.json)
.\scripts\install-hooks.ps1 -Uninstall  # remove them
```

## Setup wizard

On first run a six-step wizard walks you through:

1. Welcome
2. GitHub sign-in (mandatory, see [below](#error-reporting-and-privacy))
3. Programs: Python, Git and Node.js via `winget`; Claude Code and CCR 3.1.6 via `npm`; CLIProxyAPI from its official GitHub release, checksum-verified
4. A model account or API key
5. Project folder
6. Done

Only that fixed list can be installed. Reopen the wizard from **Settings → Updates & GitHub**. You still need Python to launch from source in the first place, and `winget` for the program installs.

## Languages

The interface is available in **English** (default), **Magyar**, **Deutsch**, **Español** and **Français**. Pick a language with the selector in the header; the choice is remembered. UI strings live in `static/i18n.js` and `static/locales/`.

## Architecture

```mermaid
flowchart LR
    UI["Browser or desktop window"] -->|"REST + SSE :8787"| MC["server.py"]
    MC -->|"claude -p (stream-json)"| CLI["Claude Code CLI"]
    CLI -->|"stdio JSON-RPC"| MCP["mission_mcp.py"]
    MCP -->|"REST"| MC
    CLI -->|"hook JSON"| HOOK["mission_hook.py"]
    HOOK -->|"POST /api/hook"| MC
    CLI -->|":3456"| CCR["claude-code-router"]
    CCR -->|":8317"| CP["CLIProxyAPI (OAuth pool)"]
    CCR -->|"HTTPS"| APIS["API providers"]
```

| Path | Role |
|---|---|
| `server.py` | HTTP/SSE server, state, settings, usage meters (Python standard library only) |
| `static/` | Vanilla HTML / CSS / JavaScript UI and the two office views |
| `desktop_app.py` | pywebview / Edge WebView2 wrapper |
| `hooks/mission_hook.py` | Claude Code hook bridge (fail-open) |
| `scripts/mission_mcp.py` | MCP server |
| `scripts/sync-ccr-config.py` | Writes `.env` and `data/` settings into CCR's database |
| `onboarding.py`, `updater.py`, `github_auth.py`, `reporter.py`, `applog.py`, `errorcodes.py` | Wizard, updates, sign-in, reports, logging, error codes |

Ports: `8787` Agentorium, `3456` CCR gateway (`3457` core, `3458` web UI), `8317` CLIProxyAPI. If the optional Claw3D integration is installed: `3000` and `18789`.

**Optional external parts** (not in this repository): the Agent Designer (`vendor/agent-architecture`; without its build the tab shows a placeholder page) and Claw3D (`vendor/claw3d`). `modal_vllm.py` is an optional serverless GPU endpoint on Modal.

## Configuration

| Where | What |
|---|---|
| `.env` (from `.env.example`) | API keys and ports. Editable from **Settings → API**. |
| **Settings → Accounts** or `.\login-oauth.ps1` | OAuth accounts, stored in `.auth/` |
| **Settings → Routing & Models** | Global and per-agent models and fallbacks |
| `configs/cliproxy-config.yaml` | CLIProxyAPI |
| `configs/github.json` | GitHub OAuth App client id (public value) |
| `configs/report.json` | Optional Discord webhook for error reports |

`.env`, `.auth/`, `bin/`, `data/`, `logs/` and `vendor/` are gitignored. Full list: [technical documentation](docs/TECHNICAL.md#7-configuration).

## Updating

The `VERSION` file on `main` is the release marker. Agentorium checks at startup and then every 6 hours (1–24 h selectable), and **auto-install is on by default**. Turn it off under **Settings → Updates**.

- **Git clone:** fetch and fast-forward only; it does nothing if you have local changes or are on another branch.
- **ZIP copy:** downloads, validates and replaces files, restoring them on failure. `.env`, `.auth/`, `data/`, `bin/`, `vendor/` and executables are never overwritten.
- While agents are working, installation is postponed (except at startup).
- Set `MISSION_CONTROL_NO_UPDATE=1` to disable the background check.

## Error reporting and privacy

**Sign-in.** A GitHub sign-in (OAuth device flow) is mandatory in the UI whenever `configs/github.json` contains a client id, as this repository's does. It requests the `public_repo` scope, which grants write access to your public repositories. The token is stored only on your machine in `.auth/github.json`, encrypted with Windows DPAPI, and is used to fetch updates and file reports. The gate is a UI feature; it does not protect the local API.

**Error reports** are never sent automatically. When a model error appears you can press **Report error**, review the text, then send it. It contains:

- Agentorium and Windows version, model and provider
- error code and error text (up to 1000 characters), your optional note
- the last few warning / error lines from the log

When you are signed in, the report becomes a **GitHub Issue under your account in this public repository, so anyone can read it**. A Discord webhook is the fallback if one is configured; a copy is always saved in `data/reports/`. Recognized keys, e-mail addresses and Windows user names are redacted, but pattern-based redaction is not perfect — read the preview.

**Other network traffic:** your prompts go to the model providers you choose; the app talks to GitHub for sign-in and updates, to providers for usage meters, and to `winget`, `npm` and GitHub when the wizard installs programs.

**Local security.** The server binds to `127.0.0.1` and has no authentication. Do not expose it to a network. Any local agent can use the MCP tools to create and instruct other agents, so be careful with untrusted repositories.

## Troubleshooting

| Symptom | Try |
|---|---|
| Built-in models missing in Claude Desktop | **Settings → Routing & Models → Original Claude**, then quit Claude Desktop fully (tray too) and reopen. |
| `No answer in time` or router errors | `ccr stop`, then `ccr start` (there is no `ccr restart`). Check your fallback chain. |
| `429` / `413` from a model | Use a different model or account as fallback. |
| Port `8787` in use | Close the running app, or pass `-Port` / `--port`. |
| A second OAuth sign-in replaced the first account | Use the "no browser" mode and open the link in a private window. |
| `app.bat` does nothing | `pip install pywebview`, or use `start.bat`. |

Logs are in `logs/agentorium.log`. More in the [user guide](docs/DOCUMENTATION.md#10-troubleshooting).

## Development and testing

Close a running Agentorium first: the tests temporarily move `data/mission_state.json`.

```powershell
python -m py_compile server.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py
node --check static\app.js
python -m unittest tests/test_mission_control.py tests/test_agent_stop.py
```

| Document | For | HTML version |
|---|---|---|
| [User guide](docs/DOCUMENTATION.md) | Everyone who uses the app | `docs/html/user-guide.html` |
| [Technical documentation](docs/TECHNICAL.md) | Developers: architecture, API, configuration, releases | `docs/html/technical.html` |

GitHub shows HTML files as source code, so open the HTML versions from your local copy. They are created from the Markdown files with `python scripts\build-docs.py`.
