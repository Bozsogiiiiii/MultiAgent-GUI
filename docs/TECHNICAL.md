# Agentorium — Technical documentation

This document describes the internal architecture, technology stack, solution patterns, main modules and Windows-specific pitfalls of **Agentorium (Multi-AgentUI)**. The user and operations manual is in [DOCUMENTATION.md](./DOCUMENTATION.md).

---

## 1. Technology stack

| Layer | Technology | Notes |
|---|---|---|
| **Backend HTTP + orchestrator** | Python 3.12+ (stdlib only) | `http.server.ThreadingHTTPServer`, `sqlite3`, `subprocess`, `threading`, `queue`, `concurrent.futures`, SSE. No external pip dependency for the server. |
| **Frontend (Agentorium UI)** | Vanilla HTML5 / CSS3 / ES JavaScript | `static/index.html`, `static/styles.css`, `static/app.js`; translations via `static/i18n.js` and `static/locales/`. Dynamic DOM via `document.createElement` / `textContent` (no untrusted `innerHTML`). |
| **Office 3D & Office 2D** | Native Three.js ES module + 2D Canvas | `static/office3d.js`, `static/office2d_embed.js`, `static/office.html`, `static/office.js`. Offline Three.js from `static/vendor/three/`. |
| **Agent Designer** | Embedded SPA (`/designer`) | `vendor/agent-architecture` (gitignored, optional). |
| **Desktop application** | `pywebview` + Edge WebView2 + PyInstaller | `desktop_app.py` → `scripts/build-desktop-exe.ps1` → onefile `Agentorium.exe` (`--windowed`). |
| **AI router (gateway)** | `@musistudio/claude-code-router` (CCR) `v3.1.6` | Configuration in SQLite: `%APPDATA%\claude-code-router\config.sqlite`. Ports: `3456` (gateway), `3457` (core), `3458` (web UI). |
| **OAuth multi-account proxy** | `bin/cliproxyapi.exe` | `configs/cliproxy-config.yaml`, `.auth/cliproxy/*.json`, port `8317`. Per-account `prefix`, `request-retry: 6`, `force-model-prefix: false`. |
| **Agent CLI** | `@anthropic-ai/claude-code` | Native `claude.exe` at `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`. |
| **Agent coordination (MCP)** | Python 3.12 stdlib stdio JSON-RPC 2.0 | `scripts/mission_mcp.py`, with the `MISSION_CONTROL_URL` and `MISSION_CONTROL_AGENT_ID` environment variables. |
| **Claude Code hook bridge** | Python 3.12 stdlib | `hooks/mission_hook.py`, `configs/claude-hooks.json` (8 events), fail-open. |
| **Claude Desktop** | MSIX package (`Claude_*`) | Switch between native Anthropic mode and `Claude-3p` gateway mode. |
| **Serverless GPU fallback (optional)** | Modal (`modal_vllm.py`) | External HTTPS vLLM endpoint (`MODAL_VLLM_URL`, `MODAL_VLLM_API_KEY`). |
| **Testing** | `unittest` (stdlib) | `tests/test_mission_control.py` — integration and syntax tests; `tests/test_agent_stop.py` — stopping a run. |

Supporting modules: `onboarding.py` (setup wizard), `updater.py` (auto-update), `github_auth.py` (device-flow sign-in), `reporter.py` (error reports), `applog.py` (redacting log), `errorcodes.py` (error classification).

---

## 2. Architecture overview

```mermaid
flowchart LR
    UI["Browser / Edge WebView2 (Agentorium.exe)"] -->|"HTTP REST + SSE :8787"| MC["Agentorium (server.py)"]
    MC -->|"claude.exe -p (stream-json)"| CLI["Claude Code CLI"]
    CLI -->|"stdio JSON-RPC 2.0 (UTF-8)"| MCP["mission_mcp.py (MCP)"]
    MCP -->|"REST :8787 (/api/agents, /api/prompt, ...)"| MC
    CLI -->|"stdin/stdout JSON (UTF-8)"| HOOK["mission_hook.py (8 hooks)"]
    HOOK -->|"POST /api/hook, GET /api/permission/wait"| MC
    CLI -->|"ANTHROPIC_BASE_URL :3456"| CCR["CCR v3.1.6 (:3456)"]
    CCR -->|"OAuth pool / prefix :8317"| CP["CLIProxyAPI (:8317)"]
    CCR -->|"HTTPS API"| APIS["External APIs (OpenRouter, Cerebras, Gemini, Groq, NVIDIA, OpenCode Go, GitHub Models, Mistral, Custom)"]
    DESK["Claude Desktop (MSIX)"] -.->|"Native mode: Anthropic API"| ANTH["Anthropic Cloud"]
    DESK -.->|"CCR 3P mode: :3456"| CCR
    MC -->|"File-based watcher"| DESK
    MC -->|"Atomic JSON"| DATA["data/*.json + .env"]
```

### Main data and request flows

#### (a) Live GUI prompt and multi-level fallback

```mermaid
sequenceDiagram
    participant User as User (UI)
    participant MC as server.py
    participant CLI as claude.exe -p
    participant CCR as CCR :3456
    participant SSE as SSE Stream

    User->>MC: POST /api/prompt {agent_id, prompt}
    MC->>SSE: chat_message (sender="user") + agent_update (Running)
    MC->>MC: _build_mission_context_prompt() + _ensure_mission_mcp_config()
    loop Fallback chain (Primary -> FB1 -> FB2 -> FB3)
        MC->>CLI: spawn claude.exe --model <route> --mcp-config ... --append-system-prompt ...
        CLI->>CCR: POST /v1/messages (x-api-key = local-gateway)
        CCR-->>CLI: streamed answer or 429/413/timeout
        CLI-->>MC: stream-json (assistant / tool_use / result)
        MC->>SSE: chat_message / agent_update / activity
        Note over MC,CLI: immediate break + taskkill /T after "result"
    end
    MC->>SSE: agent_update (Waiting)
```

#### (b) Two-way `PermissionRequest` hook

```mermaid
sequenceDiagram
    participant CLI as Claude Code CLI
    participant Hook as mission_hook.py
    participant MC as server.py
    participant UI as Agentorium UI

    CLI->>Hook: PermissionRequest JSON (stdin UTF-8)
    Hook->>MC: POST /api/hook
    MC->>UI: SSE permission_request (red bar)
    Hook->>MC: GET /api/permission/wait/{id}?timeout=120 (long-poll)
    UI->>MC: POST /api/permission/{id}/resolve {decision}
    MC-->>Hook: {decision: "allow" | "deny", reason}
    Hook-->>CLI: hookSpecificOutput (stdout UTF-8)
```

#### (c) Agent-to-agent coordination (MCP)

```mermaid
sequenceDiagram
    participant A1 as Agent A (e.g. pm)
    participant MCP as mission_mcp.py
    participant MC as server.py
    participant A2 as Agent B (e.g. dev-lead)

    A1->>MCP: tools/call send_message_to_agent(agent_id, prompt)
    MCP->>MC: POST /api/prompt {agent_id: "dev-lead", prompt}
    MC-->>MCP: {ok: true, message: {id: msg_id}}
    MC->>A2: Background worker starts A2
    MCP->>MC: GET /api/agents/dev-lead/wait?after_msg_id=msg_id
    A2-->>MC: Answer is ready (status != Running)
    MC-->>MCP: {new_messages, last_agent_message, status}
    MCP-->>A1: JSON-RPC tool result
```

---

## 3. Key modules and functions (`server.py`, `scripts/`, `hooks/`)

The most important classes and functions:

| Symbol | Location | Responsibility |
|---|---|---|
| `MissionControlState` | `server.py` | Central `Lock`-protected state manager (agents, messages, permissions, activity, SSE clients, persistence). |
| `upsert_agent`, `append_message` | `MissionControlState` | Create/update an agent card and append a chat message + SSE broadcast (`agent_update`, `chat_message`). |
| `ingest_hook` | `MissionControlState` | Process incoming Claude Code hook events (8 event types). |
| `_is_recent_duplicate_message` | `MissionControlState` | Check the last 4 messages of the same `sender` (full match or first 180 characters) to filter duplicates. |
| `submit_prompt` | `MissionControlState` | Accept a GUI prompt, choose `live` / `simulated` mode and start a background thread. |
| `stop_agent` | `MissionControlState` | Sets the stop event of the run in `_active_runs` and denies its pending permissions. `_stream_claude_once` sees the event within `0.25s` and kills the process tree; the fallback chain ends. `run_active` in agent payloads tells the UI when to show Stop. |
| `_run_live_claude_prompt` | `MissionControlState` | Set up the CCR env, inject live MCP context, per-agent 3-level fallback chain and per-attempt timeout handling. |
| `_stream_claude_once` | `MissionControlState` | Stream a single `claude.exe -p --output-format stream-json --verbose` run, detect `API Error:`, `break` immediately after `result`. |
| `_build_mission_context_prompt` | `MissionControlState` | Dynamic `# Agentorium GUI Context` text + live agent roster (with a `<-- YOU` marker). |
| `list_agents_summary` | `MissionControlState` | Compact roster for `GET /api/agents` (`pm` first, excerpt of each agent's last answer). |
| `get_agent_messages` | `MissionControlState` | Last N messages for `GET /api/agents/<id>/messages?limit=`. |
| `wait_for_agent_reply` | `MissionControlState` | Waits for the target agent to finish for `GET /api/agents/<id>/wait?after_msg_id=&timeout=` (`0.25s` polling). |
| `create_agent`, `deploy_team`, `update_agent_config` | `MissionControlState` | New agent, multi-agent team/harness deployment, and saving model/fallback configuration. |
| `sync_claude_desktop_sessions`, `start_watchers`, `stop_watchers` | `MissionControlState` | Claude Desktop session file watcher (`Claude-3p`, `Local/Claude`, `Roaming/Claude`, MSIX `Packages/Claude_*`). |
| `find_claude_cli`, `_resolve_native_claude_exe` | `server.py` | Resolve the `.cmd` wrapper directly to the native `claude.exe` binary on Windows. |
| `_ensure_mission_mcp_config` | `server.py` | Generate per-agent `data/mcp_config_<safe_id>.json` for the `mission_control` MCP server. |
| `_terminate_proc` | `server.py` | Process termination; on Windows `taskkill /F /T /PID` for the whole child tree (`claude.exe`/`node.exe`). |
| `_sync_and_reload_ccr` | `server.py` | Run `scripts/sync-ccr-config.py`, stop CCR (with PID fallback), restart it detached via WMI, poll `/health`. |
| `build_models_catalog` | `server.py` | Grouped model catalog: per-account pinned (`cliproxy,acct-xxxx/model`), round-robin pool (`cliproxy,model`), API groups with pricing. |
| `get_settings_providers_payload` | `server.py` | All data of the Settings window (OAuth accounts, API catalog, active APIs, masked keys, `claude_app_mode`). |
| `get_settings_usage_payload` | `server.py` | Live quota/usage with a `120s` cache and `ThreadPoolExecutor(max_workers=8)` parallelism. |
| `_query_ccr_local_usage`, `_fetch_*_usage` | `server.py` | Provider-specific usage fetchers (Claude, Codex, OpenRouter, Cerebras, Groq, DeepSeek + local CCR `usage.sqlite`). |
| `API_PROVIDER_CATALOG`, `OAUTH_PROVIDERS` | `server.py` | Declarative definitions of 16 API providers (with pricing) and 9 OAuth providers. |
| `OAuthLoginManager` | `server.py` | Thread-safe manager of concurrent CLIProxyAPI OAuth sign-ins (`browser`, `no_browser`, `device`). |
| `_ensure_account_prefix`, `_mask_secret`, `decode_ccr_model` | `server.py` | Ensure a per-account CLIProxyAPI prefix, mask keys (`xxxx••••••yyyy`), decode CCR hex-encoded model names. |
| `_load_routing_config`, `_save_routing_config` | `server.py` | Read/atomically write `data/routing_config.json` (preserving the `claude_app_mode` field). |
| `get_claude_app_mode_status`, `set_claude_app_mode` | `server.py` | Query and switch the regular Claude Desktop & CLI mode (`native` ↔ `ccr_3p`). |
| `_clean_claude_settings_to_native`, `_disable_claude_desktop_3p_files` | `server.py` | Safely remove CCR redirects while keeping the 8 `mission_hook.py` hooks. |
| `_get_ccr_gateway_api_key` | `server.py` | Read the local `local-gateway` key from `%APPDATA%\claude-code-router\config.sqlite` (without logging/leaking it). |
| `create_server` | `server.py` | Called dynamically by `Agentorium.exe` (`desktop_app.py`) — **the signature must stay stable!** |

---

## 4. Solved problems and technical decisions

### 4.1 Claude Desktop `Inference — No answer in time`
- **Problem:** Claude Desktop's call to `http://127.0.0.1:3456/v1/messages` failed with a timeout.
- **Cause:** `sync-ccr-config.py` enabled the `cliproxy` provider even without an OAuth token (HTTP 400), after which the fallback chain landed on faulty/slow providers (`opencode_go` geo-block → `github_models` plain `"OK"` answer → `nvidia/kimi-k3.1-pro` hang).
- **Solution:** `cliproxy` is enabled only with a real `.json` OAuth token or a live CLIProxyAPI model list. Working fallback order (`retryCount: 1`), `cerebras,qwen-3.8-27b` first.
- **Affected files:** `scripts/sync-ccr-config.py`.

### 4.2 Intermittent HTTP 429 on Cerebras `gpt-oss-120b`
- **Problem:** 1.6–4.2s latency due to retry/fallback.
- **Cause:** RPM rate limit on the `gpt-oss-120b` model.
- **Solution:** `cerebras,qwen-3.8-27b` moved to the top of the `DEFAULT_CANDIDATES`, `THINK_CANDIDATES`, `BACKGROUND_CANDIDATES` and `FALLBACK_CANDIDATES` lists.
- **Affected files:** `scripts/sync-ccr-config.py`.

### 4.3 Multi-account OAuth pool (`prefix` + round-robin)
- **Problem:** Using several Claude / Codex accounts in parallel, and pinning a model choice to one account.
- **Cause:** Some requests need round-robin pooling, others must use a specific subscription's quota.
- **Solution:** `cliproxyapi.exe` natively supports the `"prefix"` field in the token JSON (with `force-model-prefix: false`). `_ensure_account_prefix()` gives each account an `acct-<hash>` prefix, so both `cliproxy,acct-xxxx/model` (pinned) and `cliproxy,model` (pool) work. `routing.request-retry: 6`.
- **Affected files:** `configs/cliproxy-config.yaml`, `login-oauth.ps1`, `server.py`.

### 4.4 `404/503` errors on old dated Claude models
- **Problem:** The alphabetically first `claude-3-7-sonnet-20250219`, `claude-sonnet-4-5-20250929`, `claude-opus-4-5-20251101` models returned upstream 404/503.
- **Cause:** Retired dated model IDs in the CLIProxyAPI list.
- **Solution:** If a non-dated Claude model exists, old `2024*`/`2025*` IDs are filtered with the regex `^(?:[^/]+/)?claude-.*-202[45]\d{4}$`, preferring `claude-sonnet-5-6` / `claude-opus-5-6`.
- **Affected files:** `scripts/sync-ccr-config.py`, `server.py`.

### 4.5 Settings modal, live quota metering and pricing badges
- **Problem:** Accounts, API keys, quotas and the 3-level fallback chain had to be managed from the GUI instead of editing `.env` / CLI by hand, with a visible **Free / Paid** label.
- **Cause:** Managing two Claude + several Codex accounts and 16 API providers was opaque without a UI.
- **Solution:** Tabbed `#settings-modal` (`Accounts`, `API`, `Routing & Models`), sub-modals (`#add-account-modal`, `#add-api-modal`, `#agent-model-modal`), `GET /api/settings/usage` with 120s cache and `ThreadPoolExecutor(max_workers=8)`, plus `pricing` / `pricing_label` (`free`, `freemium`, `paid`, `custom`; per-model Free override for `:free` models).
- **Affected files:** `server.py`, `static/index.html`, `static/styles.css`, `static/app.js`.

### 4.6 Claude app mode switch (`native` vs. `ccr_3p`)
- **Problem:** CCR's global takeover hid the built-in Anthropic Claude models in the regular Claude Desktop / CLI.
- **Cause:** CCR rewrote: `%LOCALAPPDATA%\Claude-3p\claude_desktop_config.json` (`deploymentMode: "3p"`), `configLibrary\_meta.json` (`appliedId`), `~/.claude/settings.json` (`env`, `apiKeyHelper`), `config.sqlite` (`profile.claudeCode.enabled`). Also, `settings.json.ccr-original` contained only 6 hooks instead of 8.
- **Solution:** `set_claude_app_mode("native" | "ccr_3p")` — in `native` mode it removes the 3P/CCR overrides, keeps `.ccr-original` in sync with all 8 `mission_hook.py` hooks and updates `profile.claudeCode.enabled` in `config.sqlite`, while the CCR gateway (`127.0.0.1:3456`) stays active for Agentorium (via `_get_ccr_gateway_api_key()`).
- **Affected files:** `scripts/sync-ccr-config.py`, `server.py`, `static/index.html`, `static/styles.css`, `static/app.js`.

### 4.7 Hungarian accented characters (UTF-8 mojibake) and duplicated chat bubbles
- **Problem:** Broken characters such as `alĂˇbbi tĂ­pusĂş`, `â€"`, and doubled answers in the GUI chat.
- **Cause:** On Windows, `sys.stdin.read()` in `hooks/mission_hook.py` read UTF-8 bytes with the ANSI (`cp1250`) encoding, and the `Stop` hook inserted the answer again after `stream-json`.
- **Solution:** Raw UTF-8 byte I/O (`sys.stdin.buffer` / `sys.stdout.buffer`, with a `locale.getpreferredencoding(False)` fallback on `UnicodeDecodeError`), `encoding="utf-8", errors="replace"` on `subprocess.run(..., text=True)` calls, and `_is_recent_duplicate_message()` deduplication in the `UserPromptSubmit`, `Stop`, `SubagentStop` hooks.
- **Affected files:** `hooks/mission_hook.py`, `server.py`.

### 4.8 `429 / 413` errors, `120s` hang and stuck fallback chain
- **Problem:** On errors the chat showed `API Error:` as the answer, the prompt hung for 120s and did not move on to the fallback model.
- **Cause:** `_stream_claude_once()` did not stop at the `result` event, treated `API Error:` text as a valid answer, `_terminate_proc()` killed only the `cmd.exe` parent on Windows (the child `node.exe` kept the pipe open), and `TimeoutExpired` handling was outside the fallback loop.
- **Solution:** `taskkill /F /T /PID` tree kill, immediate `break` after `result`, separate `(exit_code, stderr, emitted_reply, is_api_error, error_summary)` return, hiding intermediate error bubbles (`suppress_error_bubble`), moving `TimeoutExpired` inside the fallback loop (`90s` intermediate, `180s` last attempt).
- **Affected files:** `server.py`.

### 4.9 Mutual visibility of agents and live MCP coordination
- **Problem:** A `pm` started from the GUI did not see the other GUI agents (e.g. `orchestrator`) and could not create real GUI agent cards.
- **Cause:** `claude -p` ran as a separate process without GUI context or MCP tools; on Windows the `.cmd` wrapper can also hit quoting and 8 KB limits with a multi-line UTF-8 system prompt.
- **Solution:** `find_claude_cli()` resolves the native `claude.exe`; every call gets the dynamic `--append-system-prompt` roster (`--system-prompt-snapshot off`), a per-agent `--mcp-config` file (`scripts/mission_mcp.py`, 7 tools), `--allowedTools mcp__mission_control__*` and `MISSION_CONTROL_AGENT_ID`. `mission_hook.py` also fills a missing `agent_id` from it.
- **Affected files:** `scripts/mission_mcp.py`, `hooks/mission_hook.py`, `server.py`.

### 4.10 Claude Desktop live session watcher
- **Problem:** Conversations running in Claude Desktop (e.g. Cowork / `Claude-3p`) did not appear in Agentorium.
- **Cause:** Desktop did not work through the CLI hooks.
- **Solution:** A background thread watches the `local-agent-mode-sessions` folders of `Claude-3p`, `Local/Claude`, `Roaming/Claude` and MSIX `Packages/Claude_*`; `decode_ccr_model()` decodes the hex-encoded CCR model names; offsets are stored in `mission_state.json`.
- **Affected files:** `server.py`.

---

## 5. Windows and development pitfalls

- **The job object kills child processes:** background processes started from shell tools (`run_command`) stop when the command ends. Always start long-lived services (`Agentorium.exe`, `ccr start`) with `Invoke-CimMethod -ClassName Win32_Process -MethodName Create`.
- **`ccr restart` does not exist** in CCR `v3.1.6` (`Profile "restart" was not found`). Use `ccr stop` + `ccr start`.
- **No EXE rebuild needed for backend/UI changes:** `Agentorium.exe` loads `server.py` dynamically at startup and calls `create_server(...)`. Restarting the process is enough (rebuild only when `desktop_app.py` changes).
- **Stop the EXE before testing:** `tests/test_mission_control.py` saves and deletes `data/mission_state.json` during the test, then restores it. Wait until there is no `Listen` socket on port `8787` (`TimeWait` is fine).
- **PowerShell 5.1 rules:** no `&&` / `||` operators; use `;` and check `$LASTEXITCODE`. For multi-line Python snippets use a `@' ... '@ | python -` heredoc.
- **UTF-8 everywhere:** pass `encoding="utf-8", errors="replace"` to every `subprocess.run`/`Popen` call with `text=True`.
- **Do not edit `configs/ccr-config.json`:** the unit tests check its structure.
- **`GET /api/pool` returns exactly 12 keys:** `cliproxy`, `ccr`, `opencode_go`, `nvidia`, `github_models`, `cerebras`, `mistral`, `openrouter`, `groq`, `ai_studio`, `modal_vllm`, `claude_cli`.

---

## 6. Security model

- **Network binding:** Agentorium binds only to `127.0.0.1` (loopback). The REST endpoints have **no authentication** — do not expose it to a public network without a reverse proxy or auth.
- **Secret storage:** API keys only in `.env`, OAuth tokens in `.auth/cliproxy/*.json`, the CCR gateway key in the `api_keys` table of `%APPDATA%\claude-code-router\config.sqlite`, and the GitHub sign-in token DPAPI-encrypted in `.auth/github.json`. All are gitignored or outside the repository.
- **Masking:** `_mask_secret()` returns keys as `xxxx••••••yyyy` in API responses; raw keys or tokens never go into logs or JSON responses.
- **MCP risk:** the `mission_control` MCP server lets every local agent start and configure agents and message other agents (`--allowedTools mcp__mission_control__*`). With untrusted repositories/prompts, consider restricting `send_message_to_agent` / `spawn_agent` / `configure_agent`.
