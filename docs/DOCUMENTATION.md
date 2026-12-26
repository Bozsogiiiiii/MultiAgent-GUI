# Agentorium — Application documentation

Complete user, operations and API reference for **Agentorium (Multi-AgentUI)**, a multi-agent orchestration application for Windows 11.

## Contents

1. [Overview](#1-overview)
2. [System requirements](#2-system-requirements)
3. [Installation and first start](#3-installation-and-first-start)
4. [User guide](#4-user-guide)
5. [Settings in detail](#5-settings-in-detail)
6. [Models, pricing and routing](#6-models-pricing-and-routing)
7. [Multi-agent coordination (MCP)](#7-multi-agent-coordination-mcp)
8. [Claude Code hooks](#8-claude-code-hooks)
9. [REST API and SSE reference](#9-rest-api-and-sse-reference)
10. [Configuration files and environment variables](#10-configuration-files-and-environment-variables)
11. [Troubleshooting](#11-troubleshooting)
12. [Testing](#12-testing)
13. [Security and privacy](#13-security-and-privacy)

---

## 1. Overview

**Agentorium** is a local multi-agent control center optimized for Windows 11 that brings together in a single interface:

- live **Claude Code CLI** sessions (two-way `stream-json` chat with tool approval),
- **multi-subscription OAuth pools** (e.g. several Claude Pro/Max and several Codex accounts, via `CLIProxyAPI`),
- **16 built-in and custom API providers** (with free and paid labels and live usage metering),
- **layered fallback routing** (`claude-code-router` + per-agent `FB1 / FB2 / FB3`),
- **3 instant visual modes** (`Normal Mode`, `Office 3D`, `Office 2D`) and an embedded **Agent Designer**,
- and **real agent-to-agent coordination** through MCP tools.

**Who is it for?** Developers who use several AI subscriptions and API keys at once and want to steer multiple specialized agents in parallel, transparently and cost-consciously.

The interface is available in English (default), Hungarian, German, Spanish and French, chosen with the selector in the header.

---

## 2. System requirements

| Component | Requirement |
|---|---|
| **Operating system** | Windows 11 (64-bit); PowerShell 5.1+ |
| **Python** | Python 3.12+ (on `PATH`; the server uses only the stdlib) |
| **Node.js + npm** | Node.js LTS (to run the `claude` CLI and `ccr`) |
| **Claude Code CLI** | `@anthropic-ai/claude-code` installed globally (`claude` command) |
| **Claude Code Router** | `@musistudio/claude-code-router` (`v3.1.6`, `ccr` command) |
| **Edge WebView2 Runtime** | To display the desktop window (default on Windows 11) |
| **CLIProxyAPI** | `bin/cliproxyapi.exe` — for the OAuth pool |
| **Optional** | `modal` Python package for the `modal_vllm.py` serverless GPU endpoint; `pywebview` for the desktop window from source; `PyInstaller` only to build the EXE |

---

## 3. Installation and first start

### 3.0 Setup wizard

On first start, dialogs guide you through: GitHub sign-in, installing missing programs with one button, a model account or API key, and the project folder. Installing programs needs internet access and `winget`. You can restart the wizard later from Settings → “Updates & GitHub”. The manual steps below are needed only if you set the app up without the wizard.

### 3.1 Basic setup

1. Copy `.env.example` to `.env` and fill in the API keys you have (empty keys are safe to leave).
2. Place the `bin/cliproxyapi.exe` binary if you also want to use OAuth accounts.
3. Start the application in one of these ways:

| Start mode | Command / file | Notes |
|---|---|---|
| **Desktop EXE** | `Agentorium.exe` | Native Edge WebView2 window; usable as a shortcut. Not in the repository — build it first (3.4). |
| **Python launcher** | `app.bat` or `python desktop_app.py` | Flags: `--port <N>`, `--no-router`, `--no-claw3d`, `--smoke-test`. |
| **Browser start** | `start.bat` or `.\start.ps1` | Starts CLIProxyAPI, CCR, the Agentorium server and opens the browser. |

### 3.2 `start.ps1` switches

```powershell
.\start.ps1                    # Full start (CLIProxyAPI + CCR + server + browser)
.\start.ps1 -NoBrowser         # Do not open the browser automatically
.\start.ps1 -NoRouter          # Skip CLIProxyAPI and CCR
.\start.ps1 -NoClaw3D          # Skip the Claw3D bridge (:18789) and 3D server (:3000)
.\start.ps1 -InstallHooks      # Merge configs\claude-hooks.json into ~/.claude/settings.json
.\start.ps1 -Port 8787         # Custom port
```

### 3.3 Installing the Claude Code hooks

`scripts/install-hooks.ps1` uses a case-sensitive Python JSON parser (avoiding the PowerShell 5.1 `NO_PROXY`/`no_proxy` error) and makes a timestamped backup of `$env:USERPROFILE\.claude\settings.json`:

```powershell
.\scripts\install-hooks.ps1 -DryRun      # Preview without changes
.\scripts\install-hooks.ps1              # Install
.\scripts\install-hooks.ps1 -Uninstall   # Remove the added hooks
```

### 3.4 Building the desktop EXE and smoke test

```powershell
.\scripts\build-desktop-exe.ps1
.\Agentorium.exe --smoke-test --no-router --port 8798
```

---

## 4. User guide

### 4.1 Main screen and top bar

- **Tab switcher:** `Dashboard` (`Ctrl+1`) and `Agent Designer` (`Ctrl+2`).
- **Visual modes:** `Normal Mode` (`Alt+1`), `Office 3D` (`Alt+2`), `Office 2D` (`Alt+3`). The choice is saved in `localStorage` (`mc:visual_mode`) and in `data/mission_state.json` (`POST /api/prefs`).
- **Language selector:** English, Magyar, Deutsch, Español, Français.
- **Project picker:** changing the working directory (`POST /api/project`) automatically rescans the Git worktrees.
- **Settings (`#btn-open-settings`):** opens the `Accounts`, `API` and `Routing & Models` window (the gear icon in the Pool bar leads there too).
- **Clear Session:** resets the session and state (`POST /api/state/reset`).
- **Demo swarm:** starts and stops a simulated multi-agent swarm (`/api/demo/start`, `/api/demo/stop`).
- **Provider Pool bar:** **12** provider status capsules (updated live from `GET /api/pool` and the SSE `pool_status` event).

### 4.2 Visual modes

1. **`Normal Mode` (`Alt+1`):** agent hierarchy tree connected with SVG. Each card shows status (`Running`, `Waiting`, `Blocked`, `Completed`), model/provider, last tool, a **`⚙ Model`** button and quick prompt input. While a prompt is running, **Stop** replaces **Send** on the card, in the chat panel and in the Office prompt bar.
2. **`Office 3D` (`Alt+2`):** offline Three.js isometric developer office with a live LED server rack, animated agent characters, floating tool/permission bubbles, a rotatable camera and a quick prompt bar at the bottom.
3. **`Office 2D` (`Alt+3`):** isometric pixel-art office (`560×324`) with animated desks, a 12-LED Pool rack and clickable agent selection.

### 4.3 Right-hand panel

- **Live Chat:** live streamed conversation with the selected agent (`user`, `agent`, `tool`, `system` messages). The header has a **`⚙ Model & Fallback`** button.
- **Activity Feed:** chronological log of every hook, fallback switch, permission and prompt event.
- **Git Worktrees:** worktree branches in the active project directory and their state (`dirty`/clean).

### 4.4 Permission Approval Required bar

When a Claude Code agent sends a `PermissionRequest` hook (e.g. running a command or writing a file), a red **Approve / Deny** bar appears with a summary of the operation. The decision goes straight back to the waiting CLI process (`GET /api/permission/wait/<id>`).

### 4.5 `+ New Agent` and `Agent Designer`

- **`+ New Agent`:** name, role, parent agent, Git worktree, and grouped **Primary model** and **Fallback #1 / #2 / #3** dropdowns (account-`pinned`, pool and priced API models).
- **`Agent Designer` (`Ctrl+2`):** embedded visual designer (`/designer`) plus **Deploy Team Preset** buttons (*Full-Stack Squad*, *Five Minds Protocol*, *Cascade Cost Team*), which create the team immediately via `POST /api/team/deploy`. The designer itself is an external component (`vendor/agent-architecture`, not in the repository); without its build a placeholder page is shown.

### 4.6 Keyboard shortcuts

| Keys | Action |
|---|---|
| `Ctrl+1` / `Ctrl+2` | Switch between the Dashboard and Agent Designer tabs |
| `Alt+1` / `Alt+2` / `Alt+3` | Switch between `Normal` / `Office 3D` / `Office 2D` |
| `Esc` | Close modal windows and menus |

---

## 5. Settings in detail

The window opened by the **Settings** button has tabs for accounts, API providers, routing, and updates & GitHub.

### 5.1 `Accounts` tab (OAuth accounts)

- **`+ New Account`** dialog: pick the provider type, give a custom name (stored in `data/account_labels.json`), then start the OAuth sign-in.
- **9 supported OAuth provider types:** `claude`, `codex`, `google_ultra`, `antigravity`, `xai`, `copilot`, `kimi`, `devin`, `meta`.
- **Sign-in modes:**
  - `browser`: opens the default browser (convenient for the first account).
  - `no_browser`: copy the authentication link into a **private window** — strongly recommended when adding a second Claude or another Google account, otherwise the browser overwrites the previous one!
  - `device`: Device Code sign-in — recommended for adding several Codex accounts.
- **Card actions:** Rename, Switch account, Sign out (deletes the token file and re-syncs CCR).
- **Console alternative:** `.\login-oauth.ps1` with an interactive menu (`1`, `1N`, `2`, `2D`, `2N`, `3`, `4`, `S`, `Q`).

### 5.2 `API` tab (16 providers + pricing badges)

In the **`+ Add`** dialog pick a provider and give a custom name and API key (and an endpoint URL and model list where needed). Keys go into `.env` and are synced to CCR automatically. Cards have Edit and Delete buttons and a colored **pricing badge**:

| Provider ID | Name | Environment variable | Pricing category | Badge |
|---|---|---|---|---|
| `cerebras` | Cerebras | `CEREBRAS_API_KEY` | `free` | **Free** |
| `gemini` | Google AI Studio (Gemini) | `GEMINI_API_KEY` | `free` | **Free** |
| `groq` | Groq | `GROQ_API_KEY` | `free` | **Free** |
| `nvidia` | NVIDIA NIM | `NVIDIA_API_KEY` | `free` | **Free** |
| `github_models` | GitHub Models | `GITHUB_MODELS_API_KEY` | `free` | **Free** |
| `openrouter` | OpenRouter | `OPENROUTER_API_KEY` | `freemium` | **Free (:free) / Paid** |
| `modal_vllm` | Modal vLLM | `MODAL_VLLM_API_KEY` + `MODAL_VLLM_URL` | `freemium` | **Self-hosted / Paid** |
| `opencode_go` | OpenCode Go | `OPENCODE_API_KEY` | `paid` | **Paid** |
| `mistral` | Mistral AI | `MISTRAL_API_KEY` | `paid` | **Paid** |
| `deepseek` | DeepSeek API | `DEEPSEEK_API_KEY` | `paid` | **Paid** |
| `openai` | OpenAI API (GPT) | `OPENAI_API_KEY` | `paid` | **Paid** |
| `anthropic` | Anthropic API (Claude) | `ANTHROPIC_API_KEY` | `paid` | **Paid** |
| `xai_api` | Grok / xAI API | `XAI_API_KEY` | `paid` | **Paid** |
| `together` | Together AI | `TOGETHER_API_KEY` | `paid` | **Paid** |
| `fireworks` | Fireworks AI | `FIREWORKS_API_KEY` | `paid` | **Paid** |
| `custom` | Custom (OpenAI-compatible) | `CUSTOM_*_API_KEY` | `custom` | **Custom** |

> **Per-model rule:** models ending in `:free` (e.g. OpenRouter `:free`) are always labeled **Free** in the dropdowns; non-`:free` models of `freemium` providers are labeled **Paid**.

### 5.3 Usage meters

Every Account and API card shows progress bars for the remaining allowance (`GET /api/settings/usage`, `120s` cache, **Refresh limits** button to force a query):

- **Claude OAuth:** remaining % for the 5-hour and 7-day windows
- **OpenRouter:** daily free request allowance / credit
- **Cerebras & Groq:** live rate-limit header data
- **DeepSeek / Codex:** available account/quota data
- **Local summary:** request/token statistics from CCR's `usage.sqlite`

### 5.4 `Routing & Models` tab + Claude app mode switch

- **Claude app mode (Desktop & CLI):** two buttons at the top of the tab:
  - **Original Claude (built-in models)**: your regular Claude Desktop and terminal `claude` CLI show their own built-in Anthropic models (`Opus / Sonnet / Haiku`), while Agentorium keeps using CCR and all OAuth accounts/APIs.
  - **CCR 3P Gateway (all models)**: Claude Desktop shows CCR's model list in `3p` mode.
  - *Important:* after switching, if `Claude Desktop` is running, quit it completely (from the tray too) and start it again.
- **Main agent (Project Manager / CCR default):** `Primary`, `Think`, `Background`, `Fallback #1`, `Fallback #2`, `Fallback #3`. Saving updates `data/routing_config.json` and reloads the `pm` agent and CCR.
- **Per-agent list:** a button next to each active agent opens the `#agent-model-modal` window.

---

## 6. Models, pricing and routing

### 6.1 Route format

The internal identifier is always `provider,model` (comma-separated):

- **Pinned OAuth:** `cliproxy,acct-xxxxxxxx/claude-sonnet-5-6` — sends requests only to that subscription.
- **Round-robin OAuth pool:** `cliproxy,claude-sonnet-5-6` — CLIProxyAPI spreads requests across all active Claude accounts.
- **API provider:** `cerebras,qwen-3.8-27b`, `openrouter,google/gemma-4-31b-it:free`, etc.

When Agentorium launches the `claude.exe` CLI, it replaces the first comma with `/` (`--model cliproxy/claude-sonnet-5-6`).

### 6.2 Two levels of fallback

1. **CCR level (`Router.fallback`):** if an API or OAuth call returns `429`/an error, CCR switches to the global fallback list after `retryCount: 1`.
2. **Agentorium agent level:** if `claude.exe` returns `API Error:`, exits non-zero or hits the timeout (`90s` while fallbacks remain, `180s` on the last attempt), the server automatically restarts the prompt with the next agent-level fallback (`FB1 → FB2 → FB3`).

### 6.3 Recommended stable chains vs. known problem models

Observations at the time of writing; provider behaviour changes.

| Recommended fallback candidates | Note |
|---|---|
| `cliproxy,acct-xxxx/claude-sonnet-5-6` / `claude-opus-5-6` | Best quality; a second Claude account makes an excellent FB1. |
| `cerebras,qwen-3.8-27b` | Fast, free, stable base fallback. |
| `gemini,gemini-3.5-flash-lite` | Free, large context window. |
| `nvidia,nvidia/nemotron-3.5-lightning-30b-a3b` | Fast, free backup. |

| Known problem models / providers | Symptom |
|---|---|
| `groq,openai/gpt-oss-120b` | **HTTP 413** on larger Claude Code tool prompts (smaller free-tier payload limit). |
| `openrouter,z-ai/glm-5.3:free` | Frequent **HTTP 429** rate limit. |
| `opencode_go,deepseek-v4-pro` | Geographic restriction (geo-block outside EU/US). |
| `github_models,*` | Can return an invalid plain-text `"OK"` instead of JSON. |
| `nvidia,moonshotai/kimi-k3.1-pro` | Sometimes hangs. |
| `mistral,*` | **HTTP 402** without an active paid subscription. |
| Dated `claude-*-2024*` / `2025*` | Upstream **404/503** — filtered out automatically. |

---

## 7. Multi-agent coordination (MCP)

Every live `claude.exe` call automatically receives:

1. the **live agent list** of the Agentorium GUI (`--append-system-prompt`, `--system-prompt-snapshot off`), so it immediately knows who else is there and their status;
2. the `mission_control` **stdio MCP server** (`scripts/mission_mcp.py`) with 7 tools:

| MCP tool | Parameters | Function |
|---|---|---|
| `list_agents` | *(none)* | Refreshes the list of all GUI agents (`id`, `name`, `role`, `parent_id`, `status`, `model`, `route_primary`, `last_agent_message`). |
| `read_agent_messages` | `agent_id` *(required)*, `limit` (default 20, max 100) | Read another GUI agent's messages. |
| `spawn_agent` | `name`, `role` *(required)*; optional: `id`, `parent_id`, `route_primary`, `route_fallback_1..3`, `worktree`, `initial_prompt`, `wait_for_reply` | Create a new agent card in the GUI, optionally sending a prompt right away. |
| `deploy_team` | `team_name`, `agents[]` *(required)* | Create a whole multi-agent harness / team in one call. |
| `send_message_to_agent` | `agent_id`, `prompt` *(required)*; optional: `wait_for_reply` (default `true`), `timeout_seconds` (max 150) | Send a task to another agent (not to itself). |
| `configure_agent` | `agent_id` *(required)*; optional: `name`, `role`, `route_primary`, `route_fallback_1..3` | Change an existing agent's model, fallback chain or name. |
| `list_available_models` | *(none)* | Available accounts, pools and API models with exact CCR routes and pricing. |

**Example prompts in the GUI:**
- *“Which agents are currently in the Agentorium GUI, and what is their status?”*
- *“Check `list_available_models` and create a 3-person subagent harness (Tech Lead, Frontend, QA) with suitable models and stable fallbacks.”*
- *“Ask the `dev-lead` agent what its latest plan was and summarize it.”*

---

## 8. Claude Code hooks

`configs/claude-hooks.json` binds all **8** events to `hooks/mission_hook.py`:

| Event | Effect in Agentorium |
|---|---|
| `SessionStart` | Agent status `Waiting`, system message about the session start. |
| `UserPromptSubmit` | Agent status `Running`, user message (deduplicated). |
| `SubagentStart` | Subagent created / `Running` status. |
| `SubagentStop` | `Completed` status, summary message (deduplicated, `API Error:` filtered). |
| `PreToolUse` | Active tool shown on the card and in chat (`▶ ...`). |
| `PostToolUse` | Tool result in chat and activity feed (`✓ ...`). |
| `PermissionRequest` | Agent `Blocked`, red approval bar; long-poll answer `allow`/`deny`. |
| `Stop` | Final answer (deduplicated, `API Error:` filtered) and `Waiting` status. |

- **Fail-open safety:** if the Agentorium server is unreachable, `mission_hook.py` always exits with code `0`, so it never blocks Claude Code.
- **Attribution:** if the `MISSION_CONTROL_AGENT_ID` environment variable is set and the payload has no `agent_id`, the hook books the event to that agent's card.

---

## 9. REST API and SSE reference

Default URL: `http://127.0.0.1:8787` (every response is JSON except the `/api/events` SSE stream and static files). Setup, sign-in, log, update and report endpoints are described in the sections after 9.3 and in section 13.

### 9.1 `GET` endpoints

| Endpoint | Description | Main response fields |
|---|---|---|
| `GET /api/state` | Full UI state snapshot | `agents`, `activities`, `permissions`, `worktrees`, `pool`, `project_dir`, `ui_prefs`, `demo_running` |
| `GET /api/agents` | Compact agent list (MCP/coordination) | `ok`, `project_dir`, `count`, `agents[]` (with `last_agent_message`) |
| `GET /api/agents/<id>/messages?limit=20` | An agent's last N messages (1–100) | `ok`, `agent_id`, `name`, `role`, `status`, `total_messages`, `messages[]` |
| `GET /api/agents/<id>/wait?after_msg_id=&timeout=120` | Wait for an agent's reply (1–180s) | `ok`, `agent_id`, `status`, `timed_out`, `new_messages[]`, `last_agent_message` |
| `GET /api/pool` | Provider Pool status (**always 12 keys**) | `cliproxy`, `ccr`, `opencode_go`, `nvidia`, `github_models`, `cerebras`, `mistral`, `openrouter`, `groq`, `ai_studio`, `modal_vllm`, `claude_cli` |
| `GET /api/worktrees` | Rescan Git worktrees | `project_dir`, `worktrees[]` |
| `GET /api/claw3d/status` | Claw3D office and bridge status | Bridge/server port and run status |
| `GET /api/events` | Server-Sent Events stream | `event: <name>\ndata: <json>\n\n` |
| `GET /api/settings/providers` | Full Settings state (secrets masked) | `oauth_providers`, `accounts`, `api_catalog`, `configured_apis`, `api_providers`, `oauth_job`, `live_cliproxy_models`, `claude_app_mode` |
| `GET /api/settings/usage?refresh=0\|1` | Live quota/usage data (120s cache) | Account and API allowance metrics |
| `GET /api/settings/models-catalog` | Grouped model list with pricing | `ok`, `groups[]`, `by_route{}`, `routing`, `claude_app_mode` |
| `GET /api/settings/oauth/status` | State of an in-progress OAuth sign-in | `ok`, `oauth_job`, `accounts`, `live_cliproxy_models` |
| `GET /api/permission/wait/<id>?timeout=120` | Two-way permission long-poll | `request_id`, `decision`, `reason` |
| `GET /api/onboarding/status` | Setup wizard component status | `completed`, `components[]`, `job` |
| `GET /api/github/status` | GitHub sign-in state | `required`, `logged_in`, `login`, `state`, `user_code` |
| `GET /api/update/status` | Updater state | `current_version`, `latest_version`, `auto_update`, `mode` |

### 9.2 `POST` endpoints

| Endpoint | Main request fields (JSON) | Function |
|---|---|---|
| `POST /api/hook` | `hook_event_name`, `agent_id?`, `tool_name?`, `tool_input?`, `session_id?`, `cwd?`, ... | Receive a Claude Code hook event. |
| `POST /api/permission/<id>/resolve` | `decision` (`allow`\|`deny`), `reason?` | Decide a pending permission. |
| `POST /api/prompt` | `agent_id?`, `prompt`, `mode?` (`live`\|`simulated`) | Send a prompt to an agent. |
| `POST /api/agents` | `name`, `role`, `id?`, `parent_id?`, `route_primary?`, `route_fallback_1..3?`, `worktree?` | Create an agent card (`201 Created`). |
| `POST /api/agents/config` | `agent_id`, `name?`, `role?`, `route_primary?`, `route_fallback_1..3?` | Change an agent's model/fallback/metadata. |
| `POST /api/team/deploy` | `team_name`, `agents[]` | Deploy a team / harness. |
| `POST /api/project` | `path` | Change the active project directory. |
| `POST /api/prefs` | `visual_mode` (`normal`\|`office3d`\|`office2d`) | Save the visual mode. |
| `POST /api/state/reset` | `{}` | Reset the state. |
| `POST /api/demo/start` / `POST /api/demo/stop` | `{}` | Start / stop the demo swarm. |
| `POST /api/claw3d/start` | `{}` | Start the Claw3D server. |
| `POST /api/claw3d/message` | `agent_id?`, `sender`, `text`, `status?`, `agent_name?` | Mirror a Claw3D message into Agentorium. |
| `POST /api/settings/api-keys` | `keys{}`, `clear[]`, `sync?` | Bulk-update `.env` keys + CCR sync. |
| `POST /api/settings/api-providers/add` | `provider_id`, `api_key?`, `label?`, `base_url?`, `models?`, `entry_id?` | Add or edit an API provider. |
| `POST /api/settings/api-providers/delete` | `provider_id?`, `entry_id?` | Remove an API provider and its key. |
| `POST /api/settings/oauth/start` | `provider`, `mode`, `account_name?` | Start a CLIProxyAPI OAuth sign-in. |
| `POST /api/settings/oauth/rename` | `filename`, `name` | Rename a saved account. |
| `POST /api/settings/oauth/cancel` | `{}` | Cancel the active OAuth sign-in. |
| `POST /api/settings/oauth/delete` | `filename` | Delete an OAuth account (sign out) + CCR sync. |
| `POST /api/settings/sync` | `{}` | Manual `sync-ccr-config.py` + CCR restart. |
| `POST /api/settings/claude-app-mode` | `mode` (`native`\|`ccr_3p`) | Switch the regular Claude Desktop & CLI mode. |
| `POST /api/settings/routing` | `primary`, `think`, `background`, `fallback1..3` | Save global routing + the `pm` base model and reload CCR. |
| `POST /api/onboarding/install` | `component` | Install one component from the fixed list. |
| `POST /api/onboarding/start-services` / `complete` | `{}` | Start local services / finish the wizard. |
| `POST /api/github/login` / `logout` | `{}` | Start device-flow sign-in / sign out. |
| `POST /api/report/preview` / `send` | error message reference, note | Preview / send an error report. |

### 9.3 SSE events (`GET /api/events`)

`state_snapshot`, `agent_update`, `chat_message`, `activity`, `permission_request`, `permission_resolved`, `pool_status`, `worktrees_update`, `project_changed`, `prefs_update`, `demo_status`.

---

## 10. Configuration files and environment variables

### 10.1 `.env` keys

| Key | Default / description |
|---|---|
| `MISSION_CONTROL_PORT` | `8787` — Agentorium HTTP server port |
| `CCR_PORT` | `3456` — `claude-code-router` gateway port |
| `CLIPROXY_PORT` | `8317` — `cliproxyapi.exe` port |
| `CLIPROXY_API_KEY` | `cliproxy-local-key` — local shared key between CCR and CLIProxyAPI |
| `GROQ_API_KEY` | Groq API key (free) |
| `GEMINI_API_KEY` | Google AI Studio / Gemini key (free) |
| `OPENROUTER_API_KEY` | OpenRouter key (freemium) |
| `OPENCODE_API_KEY` | OpenCode Go key (paid) |
| `CEREBRAS_API_KEY` | Cerebras key (free) |
| `MISTRAL_API_KEY` | Mistral AI key (paid) |
| `NVIDIA_API_KEY` | NVIDIA NIM key (free) |
| `GITHUB_MODELS_API_KEY` | GitHub Models key (free) |
| `MODAL_VLLM_URL`, `MODAL_VLLM_API_KEY` | Optional Modal vLLM endpoint and key |
| `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY` | Extra catalog API keys (added from the GUI) |
| `CUSTOM_<NAME>_<ID>_API_KEY` | Key for a custom OpenAI-compatible endpoint |
| `GITHUB_UPDATE_TOKEN` | Read-only token, needed only if the repository is private |

### 10.2 Runtime files in `data/` (all gitignored)

- `data/mission_state.json`: agents, messages, activity, `ui_prefs`, `project_dir`, watcher offsets.
- `data/account_labels.json`: `{ "<token-filename>.json": "Friendly name" }` mapping.
- `data/custom_api_providers.json`: `{ "builtin_labels": {...}, "entries": [{id, provider_id, name, label, env_key, api_base_url, models}] }`.
- `data/routing_config.json`: `{ "primary", "think", "background", "fallback1", "fallback2", "fallback3", "claude_app_mode" }`.
- `data/mcp_config_<agent_id>.json`: generated per-agent MCP configuration.
- `data/onboarding.json`: setup wizard state.
- `data/update_settings.json`, `data/updates/`: updater settings and work folder.
- `data/reports/`: saved error reports.

### 10.3 Versioned `configs/` and external configuration

- `configs/ccr-config.json`: CCR base template (**do not edit**, the tests check it).
- `configs/claude-hooks.json`: definition of the 8 Claude Code hooks.
- `configs/cliproxy-config.yaml`: CLIProxyAPI configuration (`request-retry: 6`, `force-model-prefix: false`).
- `configs/github.json`: GitHub OAuth App `client_id` and `scope`.
- `configs/report.json`: optional Discord webhook for reports.
- `.auth/cliproxy/*.json` (gitignored): OAuth token files (fields include `type`, `prefix`, auth token fields — **never share!**).
- `%APPDATA%\claude-code-router\config.sqlite`: CCR v3.1.6's actual active database (`app_config`, `api_keys` tables).

---

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Built-in models missing in the regular Claude Desktop | It is in `3p` (CCR) mode or was not restarted | Settings → Routing & Models → **Original Claude**, then quit Claude Desktop completely (tray too) and restart it. |
| `Inference — No answer in time` (`:3456/v1/messages`) | CCR stopped or a bad/slow fallback | Use the sync button in Settings, or `ccr stop` then `ccr start` (never `ccr restart`). Check the fallback chain. |
| `HTTP 429` / `HTTP 413` in the agent's answer | OpenRouter `:free` rate limit / tool prompt too large for Groq | Set the fallback chain to Cerebras `qwen-3.8-27b`, Gemini `gemini-3.5-flash-lite`, NVIDIA `nemotron-3.5-lightning` or a second Claude account. |
| Prompt timeout (`90s` / `180s`) | Slow or stuck upstream model | Choose a faster primary/fallback model (avoid `kimi-k3.1-pro`). |
| Garbled accented characters (`alĂˇbbi`) | Message saved by an older run | New messages arrive as UTF-8; remove old bubbles with `Clear Session` or a repair script. |
| Port `8787` busy / tests fail | `Agentorium.exe` is running | Stop the EXE before testing (`Get-Process Agentorium`). |
| `ccr restart` errors | Does not exist in CCR v3.1.6 | Use `ccr stop` then `ccr start`. |
| Second Claude OAuth sign-in overwrote the first | The browser was signed in to the same account | Use `no_browser` mode and open the link in a **private** window. |
| An agent does not see other GUI agents | Missing/stale MCP config or `python` not on `PATH` | Check `data/mcp_config_<id>.json`, `python --version` and that `scripts/mission_mcp.py` runs. |

---

## 12. Testing

Stop a running `Agentorium.exe`, wait for port `8787` to be released, then:

```powershell
python -m py_compile server.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py
node --check static\app.js
python -m unittest tests/test_mission_control.py tests/test_agent_stop.py
```

`tests/test_agent_stop.py` checks stopping a run with a fake Claude CLI. `tests/test_mission_control.py` covers the rest, including:

| Test | What it checks |
|---|---|
| `test_required_files_exist` | Required project files exist |
| `test_json_configs_valid` | `configs/*.json` validity and hook events |
| `test_yaml_config_valid` | `configs/cliproxy-config.yaml` validity |
| `test_python_files_compile` | Python syntax |
| `test_powershell_scripts_parse` | PowerShell script AST parsing |
| `test_01_static_and_html_routes` | `/`, `/office`, `/designer`, static assets |
| `test_02_api_contracts` | `/api/state`, `/api/pool` (12 keys), `/api/worktrees` contracts |
| `test_03_sse_and_two_way_hooks_allow_and_deny` | SSE + PermissionRequest `allow`/`deny` with a real `mission_hook.py` subprocess |
| `test_04_hook_offline_fails_open` | The hook exits `0` when the server is offline |
| `test_05_prompt_and_create_agent` | Creating an agent and sending a prompt |
| `test_06_demo_swarm_start_permission_and_stop` | Demo swarm start, permission and stop |
| `test_07_claw3d_message_sync` | `/api/claw3d/message` mirroring |
| `test_08_team_deploy_and_broadcast` | `/api/team/deploy` and SSE broadcast |
| `test_persistence_across_restart_and_reset` | `data/mission_state.json` persistence, `ui_prefs`, restart, reset |

---

## 13. Security and privacy

- The server listens only on `127.0.0.1` — it is not designed for external network access, and the REST API has no authentication.
- API keys, OAuth tokens, the CCR `local-gateway` key and personal data (e.g. e-mail addresses) must **never** end up in git commits, documentation or shared screenshots.
- `.gitignore` excludes: `.env`, `.env.*` (except `.env.example`), `.auth/`, `bin/`, `data/`, `logs/`, `vendor/`, `build/`, `dist/`, `Agentorium.exe`.
- The UI renders all external/dynamic text with `textContent` (XSS protection).

## Automatic updates

- **Version:** the `VERSION` file; shown as a badge in the header (desktop and web). Clicking it opens *Settings → Updates*.
- **When it checks:** at every start, then every 1/3/6/12/24 hours (default 6). Manually: *Check for updates*.
- **Auto-install** (on by default, can be turned off): downloads, installs, restarts. When off it only notifies, and you install with *Install and restart*. While running, if an agent is working or a permission request is pending, installation is postponed by 10 minutes (not at startup).
- **Git clone:** `git fetch` + fast-forward; with local changes or on another branch it touches nothing.
- **Without Git:** GitHub ZIP download, validation, backup, swap, restore on error. Does not overwrite: `.env`, `.auth/`, `data/`, `bin/`, `vendor/`, `*.exe`, an existing `configs/cliproxy-config.yaml`. Does not remove deleted files.
- **Private repository:** without Git it works only with `GITHUB_UPDATE_TOKEN` (`.env`, read-only token) or a signed-in GitHub token with access; a git clone needs git's own authentication.
- **EXE:** if `desktop_app.py` or the icon changes, it tries to rebuild on restart (needs Python + PyInstaller); without them the old EXE starts again.
- **Release:** bump `VERSION`, commit, push to `main`.
- **API:** `GET /api/update/status`, `POST /api/update/check|install|settings` (foreign `Origin` → 403). `MISSION_CONTROL_NO_UPDATE=1` disables background checking.

## GitHub sign-in, error codes, log

### Setting up mandatory sign-in (developer, once)
1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App; tick **Enable Device Flow**.
2. Put the public **Client ID** in the `client_id` field of `configs/github.json` (no client secret needed), bump `VERSION` and push.

This repository already ships a client id, so sign-in is required. With an empty `client_id` it is not. The gate is enforced in the UI; it does not lock the local API. The token is stored in `.auth/github.json`, DPAPI-encrypted on Windows. It is used to download updates and to file error reports as GitHub Issues.

- **Public repository:** the `public_repo` scope is enough; reports (Issues) are visible to everyone.
- **Private repository:** `scope: "repo"` is required, and every user must be added as a collaborator.

### Error codes
`errorcodes.py` assigns a code and a plain-language explanation to model errors (MC-LIMIT, HTTP 401/402/403/404/429/500/502/503/529, MC-CONTEXT, MC-TIMEOUT, MC-NETWORK, MC-CLI, HTTP 400, MC-UNKNOWN). Add new codes to the `_RULES` list.

### Log
`logs/agentorium.log` (rotated every 3 MB): activity, HTTP requests, model and CLI errors, updates, sign-in, UI (JS) errors, unhandled exceptions. Sidecar process logs: `logs/cliproxy.log`, `logs/claw3d.log`, `logs/claw3d-bridge.log` (these are not redacted and are produced only after the EXE is rebuilt). The main log redacts recognized keys, e-mail addresses and user names, but may contain fragments of prompts. Open it from Settings → Updates & GitHub → open log folder.

## Error reporting

- Under a system message reporting a model error there is a **Report error** button; before sending it shows the report contents (version, Windows, model, provider, error text, note, recent logged warnings and errors).
- Recognized keys, e-mail addresses and Windows user names are redacted. Pattern-based filtering is not perfect.
- **Delivery:** if you are signed in to GitHub, the report is filed as a GitHub Issue. Otherwise (or if that fails) it goes to the Discord webhook in the `discord_webhook_url` field of `configs/report.json` (or `MISSION_CONTROL_REPORT_WEBHOOK`). The address in the file reaches users with updates; anyone who sees it can post to the channel — if abused, delete and replace it.
- A copy is always stored in `data/reports/`; if delivery fails the text can be copied from the dialog.
- Covers only errors of prompts started from Agentorium.
