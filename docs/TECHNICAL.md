# Agentorium technical documentation

This document is for developers and advanced users. It covers the architecture, the request flows, the interfaces, the configuration, and how to test and release. For everyday use, read the [user guide](DOCUMENTATION.md).

## 1. Overview

Agentorium is a local web server written with the Python 3.12 standard library, a vanilla JavaScript interface, and an optional desktop window. It does not call AI models itself. It starts the Claude Code CLI, points it at a local router, and shows what the CLI reports back.

![Architecture: interface, server, Claude Code, hooks, MCP, router and providers](assets/architecture.svg)

| Layer | Technology | Files |
|---|---|---|
| Server | Python 3.12 stdlib, `ThreadingHTTPServer`, SSE | `server.py` |
| Interface | HTML, CSS, JavaScript without a framework or build step | `static/index.html`, `static/styles.css`, `static/app.js` |
| Translations | One file per language, English as the fallback | `static/i18n.js`, `static/locales/` |
| Loom | Lazy-loaded Three.js scene driven by mission snapshots and SSE | `static/loom.js`, `static/app.js` |
| Office views | Three.js (bundled) and 2D canvas | `static/office3d.js`, `static/office2d_embed.js`, `static/office.*` |
| Desktop window | pywebview and Edge WebView2 | `desktop_app.py` |
| Hook bridge | Python stdlib | `hooks/mission_hook.py` |
| Agent coordination | MCP over stdio, JSON-RPC 2.0 | `scripts/mission_mcp.py` |
| Router | `claude-code-router` (CCR) 3.1.6 | configured by `scripts/sync-ccr-config.py` |
| Account proxy | CLIProxyAPI, 8.1.38 when installed by the wizard | `configs/cliproxy-config.yaml` |

Supporting modules:

| Module | Responsibility |
|---|---|
| `onboarding.py` | Setup wizard: detects and installs a fixed list of programs |
| `updater.py` | Finds, installs and, if needed, rolls back updates |
| `github_auth.py` | GitHub sign-in with the OAuth device flow |
| `reporter.py` | Builds and sends error reports |
| `applog.py` | Rotating log with redaction |
| `errorcodes.py` | Turns model errors into a code and an explanation |

### 1.1 Ports

| Port | Service |
|---|---|
| `8787` | Agentorium |
| `3456` | CCR gateway (`3457` core, `3458` its web interface) |
| `8317` | CLIProxyAPI |
| `3000`, `18789` | Optional Claw3D office and its bridge |

### 1.2 Optional external parts

These are not in the repository: the Agent Designer (`vendor/agent-architecture`), Claw3D (`vendor/claw3d`), and a serverless GPU endpoint on Modal (`modal_vllm.py`). Without the designer's build, `/designer` shows a placeholder.

## 2. How a prompt runs

![Sequence of a prompt, from the interface to the model and back](assets/prompt-flow.svg)

1. `submit_prompt` accepts the prompt, marks the agent as running in `_active_runs`, and starts a worker thread. An agent runs one prompt at a time.
2. `_run_live_claude_prompt` prepares the environment: the router address, the local gateway key, the agent's identity (`MISSION_CONTROL_AGENT_ID`), a per-agent MCP configuration, and a system prompt with the current list of agents.
3. `_stream_claude_once` starts `claude -p --output-format stream-json`. The prompt goes through **stdin**, so its content never becomes part of a command line.
4. Each streamed event updates the agent and is broadcast to all open windows through SSE.
5. After the `result` event, the process and its children are ended.

If Claude Code is found only as a `.cmd` script, the server runs the CLI's JavaScript file with Node directly. If that is not possible, the run is refused, because a script shim cannot receive prompts safely.

### 2.1 Fallback rules

There are two independent levels. CCR has its own global fallback list for failed requests. On top of it, each agent has a chain: primary, then fallback 1, 2 and 3.

| Situation | What happens |
|---|---|
| Error or time limit, no tool used yet | The next route in the chain is tried. |
| Error or time limit after a tool was used | The run ends. Repeating it could duplicate the tool's effects. |
| Time limit, more routes left | 120 seconds without any output |
| Time limit, last route | 300 seconds without any output |
| A tool call is still open | 1800 seconds without any output (`TOOL_IDLE_TIMEOUT_S`) |
| The user presses Stop | The chain ends. |

The limits measure silence, not total running time. The agent chain is used only when CCR is reachable; otherwise the CLI runs with its own default model.

### 2.2 Stopping a run

`stop_agent` sets the run's stop event and denies its pending permission requests. A watcher thread sees the event within 0.25 seconds and ends the whole process tree (`taskkill /F /T` on Windows). Agents that the stopped agent delegated work to keep running.

**Known limitation:** `POST /api/state/reset` clears the state but does not reliably end CLI processes that are already running. Stop the agents first.

### 2.3 Routes

A route is always `provider,model`:

| Example | Meaning |
|---|---|
| `cliproxy,acct-xxxxxxxx/claude-sonnet-5-6` | One specific account |
| `cliproxy,claude-sonnet-5-6` | All accounts of that kind in turn |
| `cerebras,qwen-3.8-27b` | An API provider |

The server replaces the first comma with `/` when it passes the route to the CLI. Each account gets its `acct-…` prefix from `_ensure_account_prefix`.

## 3. Permission requests and hooks

![Sequence of a permission request](assets/permission-flow.svg)

`configs/claude-hooks.json` connects eight Claude Code events to `hooks/mission_hook.py`:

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

- **Fail-open:** if the server cannot be reached, the hook exits with `0` and Claude Code carries on with its own permission rules.
- **Time limit:** a request that nobody answers is closed as `timeout`. The default wait is 120 seconds.
- **Attribution:** if an event has no `agent_id`, the hook adds it from `MISSION_CONTROL_AGENT_ID`.

`scripts/install-hooks.ps1` merges the hooks into the user's Claude Code settings. The file in `configs/` is a template: `{{REPO_ROOT}}` is replaced with the real path during installation.

## 4. Agent coordination (MCP)

Every live run gets the `mission_control` MCP server with these tools:

| MCP tool | Parameters | Function |
|---|---|---|
| `list_agents` | *(none)* | Refreshes the list of all GUI agents (`id`, `name`, `role`, `parent_id`, `status`, `model`, `route_primary`, `last_agent_message`). |
| `read_agent_messages` | `agent_id` *(required)*, `limit` (default 20, max 100) | Read another GUI agent's messages. |
| `spawn_agent` | `name`, `role` *(required)*; optional: `id`, `parent_id`, `route_primary`, `route_fallback_1..3`, `worktree`, `initial_prompt`, `wait_for_reply` | Create a new agent card in the GUI, optionally sending a prompt right away. |
| `deploy_team` | `team_name`, `agents[]` *(required)* | Create a whole multi-agent harness / team in one call. |
| `send_message_to_agent` | `agent_id`, `prompt` *(required)*; optional: `wait_for_reply` (default `true`), `timeout_seconds` (max 150) | Send a task to another agent (not to itself). |
| `configure_agent` | `agent_id` *(required)*; optional: `name`, `role`, `route_primary`, `route_fallback_1..3` | Change an existing agent's model, fallback chain or name. |
| `list_available_models` | *(none)* | Available accounts, pools and API models with exact CCR routes and pricing. |

The server is a thin layer over the REST API. The tools are pre-approved with `--allowedTools mcp__mission_control__*`, so any agent can create, configure and message other agents without asking. Keep that in mind for untrusted projects.

## 5. State and events

`MissionControlState` in `server.py` holds all agents, messages, permissions and activity behind one lock. It is saved to `data/mission_state.json` through a temporary file and an atomic replace. If the saved file cannot be read safely, saving is blocked so that the original is not overwritten.

`GET /api/events` is a Server-Sent Events stream. It begins with a `state_snapshot` and sends a keep-alive comment every 15 seconds.

| Event | Sent when |
|---|---|
| `state_snapshot` | A client connects, or the whole state changes |
| `agent_update` | An agent is created or changes |
| `chat_message` | A message is added |
| `activity` | A line is added to the activity list |
| `permission_request`, `permission_resolved` | A permission request opens or closes |
| `pool_status` | A provider's status changes |
| `worktrees_update`, `project_changed` | The worktrees or the project folder change |
| `prefs_update`, `demo_status` | The view or the demo changes |

### 5.1 Agent measurements

Every agent in the state carries a `metrics` object, built by `agent_metrics.py`. Nothing is estimated: a key without a source is absent.

| Key | Source |
|---|---|
| `tokens`, `context_tokens` | `message.usage` from the hook's transcript file, the live run's stream-json output and the Claude Desktop watcher |
| `context_window`, `cost_usd` | The CLI's closing `result` event |
| `todos` | `TodoWrite`, `TaskCreate` and `TaskUpdate` calls |
| `files` | `Edit`, `Write`, `MultiEdit` and `NotebookEdit` calls |
| `prompt`, `started_at`, `ended_at` | The last prompt, and the start and completion of the current run |

A transcript path comes from a hook payload, so it is not trusted. Only a `.jsonl` file that resolves to a place inside the Claude `projects` folder is read, in limited chunks, and only the numbers are kept. Usage is counted once per message ID.

A subagent's messages in a live run are not booked on the parent agent. A tool call from a live run or the Claude Desktop watcher counts only after its result reports success. A new prompt hides the previous task list until the agent updates it.

The views in `static/views/` render these values inside a shadow root, so their styles do not reach the rest of the app.

## 6. REST API

The base address is `http://127.0.0.1:8787`. Requests and responses are JSON.

**Rules for every request:**

- `Host` must be this server's own address and port; otherwise the answer is `403`.
- If `Origin` is sent, it must be this server; otherwise the answer is `403`. This keeps other websites from using the API through your browser.
- `POST` bodies need `Content-Type: application/json` (`415` otherwise) and may be up to 5 MB (`413` otherwise).

There is no authentication: every program on the computer can use the API.

```powershell
$body = @{ agent_id = "pm"; prompt = "Summarize the README." } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:8787/api/prompt -Method Post -ContentType "application/json" -Body $body
```

### 6.1 GET endpoints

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

`GET /api/pool` always returns exactly the 12 keys listed above. `GET /health` is a simple status check.

### 6.2 POST endpoints

| Endpoint | Main request fields (JSON) | Function |
|---|---|---|
| `POST /api/hook` | `hook_event_name`, `agent_id?`, `tool_name?`, `tool_input?`, `session_id?`, `cwd?`, ... | Receive a Claude Code hook event. |
| `POST /api/permission/<id>/resolve` | `decision` (`allow`\|`deny`), `reason?` | Decide a pending permission. |
| `POST /api/prompt` | `agent_id?`, `prompt`, `mode?` (`live`\|`simulated`) | Send a prompt to an agent. |
| `POST /api/agents` | `name`, `role`, `id?`, `parent_id?`, `route_primary?`, `route_fallback_1..3?`, `worktree?` | Create an agent card (`201 Created`). |
| `POST /api/agents/<id>/stop` | `{}` | Stop the agent's current run and its child processes. Returns `stopped: false` if no run was started from Agentorium. Agents it delegated to keep running. |
| `POST /api/agents/config` | `agent_id`, `name?`, `role?`, `route_primary?`, `route_fallback_1..3?` | Change an agent's model/fallback/metadata. |
| `POST /api/team/deploy` | `team_name`, `agents[]` | Deploy a team / harness. |
| `POST /api/project` | `path` | Change the active project directory. |
| `POST /api/prefs` | `visual_mode` (`loom`\|`normal`\|`office3d`\|`office2d`) | Save the visual mode. |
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
| `POST /api/update/check` / `install` | `{}` | Check for an update / install it and restart. |
| `POST /api/update/settings` | `auto_update?`, `interval_hours?` | Save the update settings. |
| `POST /api/log/client` | error details | Write an interface error to the log. |
| `POST /api/log/open` | `{}` | Open the log folder in Explorer. |

## 7. Configuration

### 7.1 Environment and `.env`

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

These variables are read from the process environment:

| Variable | Effect |
|---|---|
| `MISSION_CONTROL_NO_UPDATE=1` | Turns off background update checks |
| `MISSION_CONTROL_DISABLE_WATCHERS` | Turns off the Claude Desktop session watcher |
| `MISSION_CONTROL_URL` | Server address used by the hook and the MCP server |
| `MISSION_CONTROL_AGENT_ID` | The agent a hook or MCP process belongs to |
| `MISSION_CONTROL_GITHUB_CLIENT_ID`, `MISSION_CONTROL_REPORT_WEBHOOK` | Override the values in `configs/` |

The prefix `MISSION_CONTROL_` comes from the project's earlier name. It is kept so that existing setups continue to work.

### 7.2 Files in `configs/`

| File | Contents |
|---|---|
| `ccr-config.json` | Base template for CCR. Do not edit; the tests check its structure. |
| `claude-hooks.json` | Template for the eight hooks |
| `cliproxy-config.yaml` | CLIProxyAPI settings: round-robin, `request-retry: 6` |
| `github.json` | Client ID (a public value) and scope of the GitHub OAuth app |
| `report.json` | Optional Discord webhook for error reports |

### 7.3 Local data, never in Git

- `data/mission_state.json`: agents, messages, activity, `ui_prefs`, `project_dir`, watcher offsets.
- `data/account_labels.json`: `{ "<token-filename>.json": "Friendly name" }` mapping.
- `data/custom_api_providers.json`: `{ "builtin_labels": {...}, "entries": [{id, provider_id, name, label, env_key, api_base_url, models}] }`.
- `data/routing_config.json`: `{ "primary", "think", "background", "fallback1", "fallback2", "fallback3", "claude_app_mode" }`.
- `data/mcp_config_<agent_id>.json`: generated per-agent MCP configuration.
- `data/onboarding.json`: setup wizard state.
- `data/update_settings.json`, `data/updates/`: updater settings and work folder.
- `data/reports/`: saved error reports.
- `.auth/cliproxy/*.json`: account sign-ins. `.auth/github.json`: the GitHub sign-in, encrypted with Windows DPAPI.
- `logs/agentorium.log`: the log. A new file starts at 3 MB, and five old ones are kept.

CCR keeps its active configuration outside the project, in `%APPDATA%\claude-code-router\config.sqlite`. `scripts/sync-ccr-config.py` writes the keys, accounts and routes into it. A sync is followed by `ccr stop` and `ccr start`; the command `ccr restart` does not exist.

### 7.4 API providers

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

Models whose name ends in `:free` are always labeled Free; other models of a `freemium` provider are labeled Paid.

### 7.5 Claude app mode

`set_claude_app_mode` switches the normal Claude Desktop and CLI between `native` and `ccr_3p`. In `native` mode it removes the router settings from Claude's files but keeps the eight hooks. The router stays active for Agentorium in both modes.

## 8. Updates and releases

The `VERSION` file on `main` is the release marker. The updater compares it with the local file at every start and then every 1, 3, 6, 12 or 24 hours (default 6).

| Installation | How it updates |
|---|---|
| Git clone | `git fetch` and fast-forward. It does nothing if there are local changes or another branch is checked out. |
| Copy without Git | Downloads the ZIP, checks it, and replaces files one by one. |

The ZIP update writes new files next to the old ones, backs up the old ones, and records its plan in a journal. If replacing fails, or the computer stops in the middle, the changes are rolled back, at the latest on the next start. `.env`, `.auth/`, `data/`, `bin/`, `vendor/`, `logs/`, `.exe` files and an existing `configs/cliproxy-config.yaml` are never replaced. Files that were removed from the project are not deleted.

While an agent is working or a permission request is open, installation is postponed, except at startup.

**To release a version:** raise `VERSION` and merge to `main`. Users with automatic updates receive it within their check interval, so test first.

## 9. Security model

| Topic | Design |
|---|---|
| Network | Listens on `127.0.0.1` only, no authentication. Do not expose it through a proxy or tunnel. |
| Websites | `Host` and `Origin` checks and the required JSON content type block cross-site requests and DNS rebinding. |
| Secrets | Stored only in `.env`, `.auth/` and CCR's database. API answers contain masked keys. Saved keys are not reused if a provider's address changes to another host. |
| Log and reports | Known secret patterns, values from `.env`, e-mail addresses and Windows user names are redacted. This is pattern-based and not guaranteed. |
| Interface | Dynamic text is written with `textContent`, never as HTML. |
| Installer | The wizard installs only a fixed list. CLIProxyAPI is pinned to a version and checked with SHA-256. |
| GitHub gate | Sign-in is enforced by the interface only. It is not a protection of the local API. |
| Agents | They run with your Windows user's rights. Permission requests are the main safeguard. |

## 10. Development

### 10.1 Tests

Close Agentorium first. The tests use its state file and put it back afterwards.

```powershell
python -m py_compile server.py updater.py onboarding.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py
node --check static\app.js
python -m unittest tests/test_mission_control.py tests/test_agent_stop.py
```

No test calls a real model. `tests/test_agent_stop.py` uses a fake CLI. The main integration tests:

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

### 10.2 Building the desktop app

```powershell
pip install pywebview pyinstaller
.\scripts\build-desktop-exe.ps1
.\Agentorium.exe --smoke-test --no-router --port 8798
```

`Agentorium.exe` loads `server.py` and `static/` from its folder at startup and calls `create_server(host, port)`. Changes to them need only a restart. Rebuild only after changing `desktop_app.py` or the icon, and keep the signature of `create_server`.

Options of `desktop_app.py` and the executable: `--port <N>`, `--no-router`, `--no-claw3d`, `--smoke-test`. Options of `start.ps1`: `-Port <N>`, `-NoBrowser`, `-NoRouter`, `-NoClaw3D`, `-InstallHooks`.

### 10.3 This documentation

The Markdown files are the source. After changing them, create the HTML pages again:

```powershell
python scripts\build-docs.py
```

Use `--check` to find out whether the pages are up to date without changing them.

### 10.4 Rules for changes

- The server, the hook and the MCP server use the Python standard library only.
- Every `subprocess` call with `text=True` sets `encoding="utf-8", errors="replace"`. Hooks and MCP use the binary streams. Otherwise Windows breaks accented characters.
- Every interface text has a key in **all** files in `static/locales/`.
- Never put keys, tokens or e-mail addresses into code, tests, logs or screenshots.
- Work on your own branch and open a pull request into `feature/stablebuild`.

## 11. Windows pitfalls

| Pitfall | Solution |
|---|---|
| Ending only the parent process leaves `node.exe` running and its pipe open | End the whole tree with `taskkill /F /T /PID`. |
| Background programs end with the shell that started them | Start them through `Win32_Process.Create`. |
| PowerShell 5.1 has no `&&` or `||` | Use `;` and check `$LASTEXITCODE`. |
| PowerShell 5.1 cannot read JSON with keys that differ only in case | `install-hooks.ps1` uses Python for this. |
| Old dated Claude model names return `404` or `503` | They are filtered out when a current model is available. |
| Claude Desktop does not use the CLI hooks | A watcher reads its local session files instead. |
