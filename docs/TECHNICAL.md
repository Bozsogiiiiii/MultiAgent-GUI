# Claude Mission Control — Technikai dokumentáció

Ez a dokumentum a **Claude Mission Control (Multi-AgentUI)** belső architektúráját, technológiai stackjét, megoldási mintáit, fő moduljait és Windows-specifikus buktatóit írja le. A felhasználói és üzemeltetési kézikönyv a [DOCUMENTATION.md](./DOCUMENTATION.md) fájlban, a projekt jelenlegi állapota a [PROGRESS.md](./PROGRESS.md)-ben, a következő lépések pedig a [PLAN.md](./PLAN.md)-ben találhatók.

---

## 1. Technológiai stack

| Réteg | Technológia | Megjegyzés |
|---|---|---|
| **Backend HTTP + Orchestrator** | Python 3.12+ (kizárólag stdlib) | `http.server.ThreadingHTTPServer`, `sqlite3`, `subprocess`, `threading`, `queue`, `concurrent.futures`, SSE. Nincs külső pip függőség a szerverhez. |
| **Frontend (Mission Control UI)** | Vanilla HTML5 / CSS3 / ES JavaScript | `static/index.html`, `static/styles.css`, `static/app.js`. Dinamikus DOM `document.createElement` / `textContent` alapon (nem bízunk megbízhatatlan `innerHTML`-ben). |
| **Office 3D & Office 2D** | Natív Three.js ES module + 2D Canvas | `static/office3d.js`, `static/office2d_embed.js`, `static/office.html`, `static/office.js`. Offline Three.js a `static/vendor/three/` alól. |
| **Agent Designer** | Beágyazott SPA (`/designer`) | `vendor/agent-architecture` (gitignored). |
| **Asztali alkalmazás** | `pywebview` + Edge WebView2 + PyInstaller | `desktop_app.py` → `scripts/build-desktop-exe.ps1` → onefile `ClaudeMissionControl.exe` (`--windowed`). |
| **AI Router (Gateway)** | `@musistudio/claude-code-router` (CCR) `v3.1.6` | Konfiguráció SQLite-ban: `%APPDATA%\claude-code-router\config.sqlite`. Portok: `3456` (gateway), `3457` (core), `3458` (web UI). |
| **OAuth Multi-Account Proxy** | `bin/cliproxyapi.exe` `v8.1.38` | `configs/cliproxy-config.yaml`, `.auth/cliproxy/*.json`, port `8317`. Per-fiók `prefix`, `request-retry: 6`, `force-model-prefix: false`. |
| **Agent CLI** | `@anthropic-ai/claude-code` | Natív `claude.exe` a `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe` útvonalon. |
| **Agent Koordináció (MCP)** | Python 3.12 stdlib stdio JSON-RPC 2.0 | `scripts/mission_mcp.py`, `MISSION_CONTROL_URL` és `MISSION_CONTROL_AGENT_ID` környezeti változókkal. |
| **Claude Code Hook Bridge** | Python 3.12 stdlib | `hooks/mission_hook.py`, `configs/claude-hooks.json` (8 esemény), fail-open működés. |
| **Claude Desktop** | MSIX csomag (`Claude_*`) | Natív Anthropic mód vs. `Claude-3p` gateway mód váltóval. |
| **Szerverless GPU fallback (opcionális)** | Modal (`modal_vllm.py`) | Külső HTTPS vLLM végpont (`MODAL_VLLM_URL`, `MODAL_VLLM_API_KEY`). |
| **Tesztelés** | `unittest` (stdlib) | `tests/test_mission_control.py` — 14 integrációs és szintaxisteszt. |

---

## 2. Architektúra áttekintés

```mermaid
flowchart LR
    UI["Böngésző / Edge WebView2 (ClaudeMissionControl.exe)"] -->|"HTTP REST + SSE :8787"| MC["Mission Control (server.py)"]
    MC -->|"claude.exe -p (stream-json)"| CLI["Claude Code CLI"]
    CLI -->|"stdio JSON-RPC 2.0 (UTF-8)"| MCP["mission_mcp.py (MCP)"]
    MCP -->|"REST :8787 (/api/agents, /api/prompt, ...)"| MC
    CLI -->|"stdin/stdout JSON (UTF-8)"| HOOK["mission_hook.py (8 hook)"]
    HOOK -->|"POST /api/hook, GET /api/permission/wait"| MC
    CLI -->|"ANTHROPIC_BASE_URL :3456"| CCR["CCR v3.1.6 (:3456)"]
    CCR -->|"OAuth pool / prefix :8317"| CP["CLIProxyAPI v8.1.38 (:8317)"]
    CCR -->|"HTTPS API"| APIS["Külső API-k (OpenRouter, Cerebras, Gemini, Groq, NVIDIA, OpenCode Go, GitHub Models, Mistral, Custom)"]
    DESK["Claude Desktop (MSIX)"] -.->|"Native mód: Anthropic API"| ANTH["Anthropic Cloud"]
    DESK -.->|"CCR 3P mód: :3456"| CCR
    MC -->|"Fájl alapú watcher"| DESK
    MC -->|"Atomi JSON"| DATA["data/*.json + .env"]
```

### Fő adat- és kérésfolyamatok

#### (a) Élő GUI prompt és többszintű fallback

```mermaid
sequenceDiagram
    participant User as Felhasználó (UI)
    participant MC as server.py
    participant CLI as claude.exe -p
    participant CCR as CCR :3456
    participant SSE as SSE Stream

    User->>MC: POST /api/prompt {agent_id, prompt}
    MC->>SSE: chat_message (sender="user") + agent_update (Running)
    MC->>MC: _build_mission_context_prompt() + _ensure_mission_mcp_config()
    loop Fallback lánc (Primary -> FB1 -> FB2 -> FB3)
        MC->>CLI: spawn claude.exe --model <route> --mcp-config ... --append-system-prompt ...
        CLI->>CCR: POST /v1/messages (x-api-key = local-gateway)
        CCR-->>CLI: stream válasz vagy 429/413/timeout
        CLI-->>MC: stream-json (assistant / tool_use / result)
        MC->>SSE: chat_message / agent_update / activity
        Note over MC,CLI: "result" után azonnali break + taskkill /T
    end
    MC->>SSE: agent_update (Waiting)
```

#### (b) Kétirányú `PermissionRequest` hook

```mermaid
sequenceDiagram
    participant CLI as Claude Code CLI
    participant Hook as mission_hook.py
    participant MC as server.py
    participant UI as Mission Control UI

    CLI->>Hook: PermissionRequest JSON (stdin UTF-8)
    Hook->>MC: POST /api/hook
    MC->>UI: SSE permission_request (piros sáv)
    Hook->>MC: GET /api/permission/wait/{id}?timeout=120 (long-poll)
    UI->>MC: POST /api/permission/{id}/resolve {decision}
    MC-->>Hook: {decision: "allow" | "deny", reason}
    Hook-->>CLI: hookSpecificOutput (stdout UTF-8)
```

#### (c) Agent-to-agent koordináció (MCP)

```mermaid
sequenceDiagram
    participant A1 as Agent A (pl. pm)
    participant MCP as mission_mcp.py
    participant MC as server.py
    participant A2 as Agent B (pl. dev-lead)

    A1->>MCP: tools/call send_message_to_agent(agent_id, prompt)
    MCP->>MC: POST /api/prompt {agent_id: "dev-lead", prompt}
    MC-->>MCP: {ok: true, message: {id: msg_id}}
    MC->>A2: Háttér worker elindítja A2-t
    MCP->>MC: GET /api/agents/dev-lead/wait?after_msg_id=msg_id
    A2-->>MC: Válasz elkészül (status != Running)
    MC-->>MCP: {new_messages, last_agent_message, status}
    MCP-->>A1: JSON-RPC tool result
```

---

## 3. Kulcsmodulok és függvények (`server.py`, `scripts/`, `hooks/`)

A `server.py` jelenleg **6327 soros**. A legfontosabb osztályok és függvények (mind ellenőrizve a kódban):

| Szimbólum | Hely | Felelősség |
|---|---|---|
| `MissionControlState` | `server.py` | Központi, `Lock`-kal védett állapotkezelő (agentek, üzenetek, jogosultságok, aktivitás, SSE kliensek, perzisztencia). |
| `upsert_agent`, `append_message` | `MissionControlState` | Agent kártya létrehozása/frissítése és chat-üzenet hozzáfűzése + SSE broadcast (`agent_update`, `chat_message`). |
| `ingest_hook` | `MissionControlState` | Bejövő Claude Code hook események feldolgozása (8 eseménytípus). |
| `_is_recent_duplicate_message` | `MissionControlState` | Utolsó 4 azonos `sender`-ű üzenet vizsgálata (teljes egyezés vagy első 180 karakter) a duplikátumok kiszűrésére. |
| `submit_prompt` | `MissionControlState` | GUI prompt fogadása, `live` / `simulated` mód választása és háttérszál indítása. |
| `_run_live_claude_prompt` | `MissionControlState` | CCR env beállítása, élő MCP kontextus injektálása, per-agent 3 szintű fallback lánc és per-attempt timeout kezelés. |
| `_stream_claude_once` | `MissionControlState` | Egyetlen `claude.exe -p --output-format stream-json --verbose` futás streamelése, `API Error:` felismerés, azonnali `break` `result` után. |
| `_build_mission_context_prompt` | `MissionControlState` | Dinamikus `# Claude Mission Control GUI Context` szöveg + élő agent roster (`<-- YOU` jelöléssel). |
| `list_agents_summary` | `MissionControlState` | `GET /api/agents` kompakt roster (`pm` legelöl, utolsó agent válasz részlettel). |
| `get_agent_messages` | `MissionControlState` | `GET /api/agents/<id>/messages?limit=` utolsó N üzenet lekérése. |
| `wait_for_agent_reply` | `MissionControlState` | `GET /api/agents/<id>/wait?after_msg_id=&timeout=` várakozás a cél agent befejezésére (`0.25s` polling). |
| `create_agent`, `deploy_team`, `update_agent_config` | `MissionControlState` | Új agent, több-agent csapat/harness telepítése és modell/fallback konfiguráció mentése. |
| `sync_claude_desktop_sessions`, `start_watchers`, `stop_watchers` | `MissionControlState` | Claude Desktop (`Claude-3p`, `Local/Claude`, `Roaming/Claude`, MSIX `Packages/Claude_*`) session-fájl figyelő. |
| `find_claude_cli`, `_resolve_native_claude_exe` | `server.py` | `.cmd` wrapper feloldása közvetlenül a natív `claude.exe` binárisra Windows-on. |
| `_ensure_mission_mcp_config` | `server.py` | Per-agent `data/mcp_config_<safe_id>.json` generálása `mission_control` MCP szerverhez. |
| `_terminate_proc` | `server.py` | Folyamatleállítás; Windows-on `taskkill /F /T /PID` a teljes gyerek-folyamatfára (`claude.exe`/`node.exe`). |
| `_sync_and_reload_ccr` | `server.py` | `scripts/sync-ccr-config.py` futtatása, CCR leállítása (PID fallbackkel), detached újraindítás WMI-n keresztül, `/health` polling. |
| `build_models_catalog` | `server.py` | Csoportosított modellkatalógus: per-account pinned (`cliproxy,acct-xxxx/model`), round-robin pool (`cliproxy,model`), API csoportok árazással. |
| `get_settings_providers_payload` | `server.py` | A Beállítások ablak teljes adata (OAuth fiókok, API katalógus, aktív API-k, maszkos kulcsok, `claude_app_mode`). |
| `get_settings_usage_payload` | `server.py` | Élő kvóta/használat lekérés `120s` cache-sel és `ThreadPoolExecutor(max_workers=8)` párhuzamosítással. |
| `_query_ccr_local_usage`, `_fetch_*_usage` | `server.py` | Szolgáltató-specifikus usage lekérők (Claude, Codex, OpenRouter, Cerebras, Groq, DeepSeek + helyi CCR `usage.sqlite`). |
| `API_PROVIDER_CATALOG`, `OAUTH_PROVIDERS` | `server.py` | 16 API szolgáltató (árazással) és 9 OAuth szolgáltató deklaratív definíciója. |
| `OAuthLoginManager` | `server.py` | Szálbiztos egyidejű CLIProxyAPI OAuth belépési folyamatkezelő (`browser`, `no_browser`, `device`). |
| `_ensure_account_prefix`, `_mask_secret`, `decode_ccr_model` | `server.py` | Per-fiók CLIProxyAPI prefix biztosítása, kulcsok maszkolása (`xxxx••••••yyyy`), CCR hex-kódolt modellnevek visszafejtése. |
| `_load_routing_config`, `_save_routing_config` | `server.py` | `data/routing_config.json` olvasása/atomi írása (a `claude_app_mode` mező megőrzésével). |
| `get_claude_app_mode_status`, `set_claude_app_mode` | `server.py` | Rendes Claude Desktop & CLI mód lekérdezése és váltása (`native` ↔ `ccr_3p`). |
| `_clean_claude_settings_to_native`, `_disable_claude_desktop_3p_files` | `server.py` | CCR átirányítások biztonságos eltávolítása a 8 `mission_hook.py` hook megőrzésével. |
| `_get_ccr_gateway_api_key` | `server.py` | A helyi `local-gateway` kulcs olvasása `%APPDATA%\claude-code-router\config.sqlite`-ból (logolás/kiszivárogtatás nélkül). |
| `create_server` | `server.py` | Ezt hívja dinamikusan a `ClaudeMissionControl.exe` (`desktop_app.py`) — **aláírása stabil kell maradjon!** |

---

## 4. Megoldott problémák és technikai döntések

### 4.1 Claude Desktop `Inference — No answer in time`
- **Probléma:** A Claude Desktop `http://127.0.0.1:3456/v1/messages` hívása időtúllépéssel elhasalt.
- **Ok:** A `sync-ccr-config.py` akkor is bekapcsolta a `cliproxy` szolgáltatót, ha nem volt OAuth token (HTTP 400), majd a fallback lánc hibás/lassú szolgáltatókra esett (`opencode_go` geo-block → `github_models` sima `"OK"` válasz → `nvidia/kimi-k3.1-pro` beragadás).
- **Megoldás:** A `cliproxy` engedélyezése csak valódi `.json` OAuth token vagy élő CLIProxyAPI modelllista esetén történik. Működő fallback sorrend (`retryCount: 1`), `cerebras,qwen-3.8-27b` az első helyen.
- **Érintett fájlok:** `scripts/sync-ccr-config.py`.

### 4.2 Cerebras `gpt-oss-120b` időszakos HTTP 429
- **Probléma:** 1,6–4,2s késleltetés a retry/fallback miatt.
- **Ok:** RPM rate limit a `gpt-oss-120b` modellen.
- **Megoldás:** A `cerebras,qwen-3.8-27b` került a `DEFAULT_CANDIDATES`, `THINK_CANDIDATES`, `BACKGROUND_CANDIDATES` és `FALLBACK_CANDIDATES` lista élére.
- **Érintett fájlok:** `scripts/sync-ccr-config.py`.

### 4.3 Több fiókos OAuth pool (`prefix` + round-robin)
- **Probléma:** Több Claude / Codex fiók párhuzamos használata és egyedi fiókhoz kötött (pinned) modellválasztás.
- **Ok:** Egyes kéréseknél round-robin pooling kell, máskor viszont egy konkrét előfizetés kvótáját kell használni.
- **Megoldás:** A `cliproxyapi.exe` v8.1.38 natívan támogatja a token JSON-ben lévő `"prefix"` mezőt (`force-model-prefix: false` mellett). A `_ensure_account_prefix()` minden fiókhoz `acct-<hash>` prefixet ad, így egyszerre működik a `cliproxy,acct-xxxx/model` (pinned) és a `cliproxy,model` (pool) útvonal. `routing.request-retry: 6`.
- **Érintett fájlok:** `configs/cliproxy-config.yaml`, `login-oauth.ps1`, `server.py`.

### 4.4 Régi, dátumozott Claude modellek `404/503` hibája
- **Probléma:** A betűrendben elöl lévő `claude-3-7-sonnet-20250219`, `claude-sonnet-4-5-20250929`, `claude-opus-4-5-20251101` modellek upstream 404/503 hibát adtak.
- **Ok:** Kivezetett dátumozott modell-azonosítók a CLIProxyAPI listájában.
- **Megoldás:** Ha létezik nem dátumozott Claude modell, a `^(?:[^/]+/)?claude-.*-202[45]\d{4}$` regexszel kiszűrjük a régi `2024*`/`2025*` ID-kat, és a `claude-sonnet-5-6` / `claude-opus-5-6` modelleket preferáljuk.
- **Érintett fájlok:** `scripts/sync-ccr-config.py`, `server.py`.

### 4.5 Beállítások (Settings) modál, élő kvótamérés és árazási jelvények
- **Probléma:** Kézi `.env` / CLI szerkesztés helyett GUI-ból kellett fiókokat, API kulcsokat, kvótákat és 3 szintű fallback láncot kezelni, látható **Ingyenes / Fizetős** jelöléssel.
- **Ok:** Két Claude + több Codex fiók és 16 API szolgáltató kezelése átláthatatlan volt felület nélkül.
- **Megoldás:** Háromfüles `#settings-modal` (`Accounts`, `API`, `Routing & Modellek`), almódálok (`#add-account-modal`, `#add-api-modal`, `#agent-model-modal`), `GET /api/settings/usage` 120s cache-sel és `ThreadPoolExecutor(max_workers=8)` párhuzamosítással, valamint `pricing` / `pricing_label` (`free`, `freemium`, `paid`, `custom`; `:free` végződésű modelleknél per-modell `Ingyenes` felülbírálás).
- **Érintett fájlok:** `server.py`, `static/index.html`, `static/styles.css`, `static/app.js`.

### 4.6 Claude alkalmazás mód váltó (`native` vs. `ccr_3p`)
- **Probléma:** A CCR globális átvétele elrejtette a beépített Anthropic Claude modelleket a rendes Claude Desktop / CLI alkalmazásban.
- **Ok:** A CCR a következő helyeket írta át: `%LOCALAPPDATA%\Claude-3p\claude_desktop_config.json` (`deploymentMode: "3p"`), `configLibrary\_meta.json` (`appliedId`), `~/.claude/settings.json` (`env`, `apiKeyHelper`), `config.sqlite` (`profile.claudeCode.enabled`). Emellett a `settings.json.ccr-original` csak 6 hookot tartalmazott a 8 helyett.
- **Megoldás:** `set_claude_app_mode("native" | "ccr_3p")` — `native` módban eltávolítja a 3P/CCR override-okat, szinkronban tartja a `.ccr-original` fájlt mind a 8 `mission_hook.py` hookkal, frissíti a `config.sqlite` `profile.claudeCode.enabled` mezőt, a CCR gateway (`127.0.0.1:3456`) pedig aktív marad a Mission Control számára (`_get_ccr_gateway_api_key()` segítségével).
- **Érintett fájlok:** `scripts/sync-ccr-config.py`, `server.py`, `static/index.html`, `static/styles.css`, `static/app.js`.

### 4.7 Magyar ékezetek (UTF-8 mojibake) és duplikált chat buborékok
- **Probléma:** `alĂˇbbi tĂ­pusĂş`, `â€"` hibás karakterek és megduplázott válaszok a GUI chatben.
- **Ok:** Windows-on a `hooks/mission_hook.py` `sys.stdin.read()` hívása ANSI (`cp1250`) kódolással olvasott UTF-8 bájtokat; a `Stop` hook pedig újra beszúrta a választ a `stream-json` után.
- **Megoldás:** Nyers UTF-8 bájt alapú olvasás/írás (`sys.stdin.buffer` / `sys.stdout.buffer`, `UnicodeDecodeError` esetén `locale.getpreferredencoding(False)` fallback), `encoding="utf-8", errors="replace"` a `subprocess.run(..., text=True)` hívásoknál, valamint `_is_recent_duplicate_message()` deduplikálás a `UserPromptSubmit`, `Stop`, `SubagentStop` hookokban.
- **Érintett fájlok:** `hooks/mission_hook.py`, `server.py`.

### 4.8 `429 / 413` hibák, `120s` beragadás és elakadt fallback lánc
- **Probléma:** Hiba esetén a chatben `API Error:` jelent meg válaszként, a prompt 120s-ig lógott, és nem lépett tovább a fallback modellre.
- **Ok:** A `_stream_claude_once()` nem állt meg a `result` eseménynél, az `API Error:` szöveget érvényes válasznak hitte, a `_terminate_proc()` Windows-on csak a `cmd.exe` szülőt ölte meg (a gyerek `node.exe` nyitva tartotta a pipe-ot), a `TimeoutExpired` kezelése pedig a fallback cikluson kívül volt.
- **Megoldás:** `taskkill /F /T /PID` folyamatfa-leállítás, azonnali `break` a `result` esemény után, külön `(exit_code, stderr, emitted_reply, is_api_error, error_summary)` visszatérés, köztes hibabuborék elrejtése (`suppress_error_bubble`), `TimeoutExpired` áthelyezése a fallback cikluson belülre (`90s` köztes, `180s` utolsó próba).
- **Érintett fájlok:** `server.py`.

### 4.9 Agentek kölcsönös láthatósága és élő MCP koordináció
- **Probléma:** A GUI-ból indított `pm` nem látta a többi GUI agentet (pl. `orchestrator`), és nem tudott valódi GUI agent kártyákat létrehozni.
- **Ok:** A `claude -p` külön folyamatként indult GUI-kontextus és MCP eszközök nélkül; a `.cmd` wrapper pedig Windows-on idézési és 8 KB-os limitbe ütközhet többsoros magyar UTF-8 system promptnál.
- **Megoldás:** `find_claude_cli()` feloldja a natív `claude.exe`-t; minden hívás megkapja a dinamikus `--append-system-prompt` rostert (`--system-prompt-snapshot off`), a per-agent `--mcp-config` fájlt (`scripts/mission_mcp.py`, 7 tool), `--allowedTools mcp__mission_control__*`-t és `MISSION_CONTROL_AGENT_ID`-t. A `mission_hook.py` is ebből tölti ki a hiányzó `agent_id`-t.
- **Érintett fájlok:** `scripts/mission_mcp.py`, `hooks/mission_hook.py`, `server.py`.

### 4.10 Claude Desktop élő session watcher
- **Probléma:** A Claude Desktopban (pl. Cowork / `Claude-3p`) futó beszélgetések nem jelentek meg a Mission Controlban.
- **Ok:** A Desktop nem a CLI hookjain keresztül dolgozott.
- **Megoldás:** Háttérszál figyeli a `Claude-3p`, `Local/Claude`, `Roaming/Claude` és MSIX `Packages/Claude_*` `local-agent-mode-sessions` mappákat; a `decode_ccr_model()` visszafejti a hex-kódolt CCR modellneveket; az offsetek a `mission_state.json`-ban tárolódnak.
- **Érintett fájlok:** `server.py`.

---

## 5. Windows- és fejlesztésspecifikus buktatók

- **Job object lelövi a gyerekfolyamatokat:** Shell-eszközökből (`run_command`) indított háttérfolyamatok a parancs végén leállnak. Tartós szolgáltatásokat (`ClaudeMissionControl.exe`, `ccr start`) mindig `Invoke-CimMethod -ClassName Win32_Process -MethodName Create` módon indíts.
- **`ccr restart` nem létezik** a CCR `v3.1.6`-ban (`Profile "restart" was not found`). Használj `ccr stop` + `ccr start` párost.
- **Nincs szükség EXE újrafordításra backend/UI módosításnál:** A `ClaudeMissionControl.exe` induláskor dinamikusan betölti a `server.py`-t és meghívja a `create_server(...)` függvényt. Elég a folyamat újraindítása (újrafordítás csak `desktop_app.py` módosításakor kell).
- **Tesztek előtt állítsd le az EXE-t:** A `tests/test_mission_control.py` menti és törli a `data/mission_state.json` fájlt teszt közben, majd visszaállítja. Várj, míg a `8787`-es porton nincs `Listen` socket (`TimeWait` nem gond).
- **PowerShell 5.1 szabályok:** Nincs `&&` / `||` operátor; használj `;` és `$LASTEXITCODE` ellenőrzést. Többsoros Python snippetekhez `@' ... '@ | python -` heredoc ajánlott.
- **UTF-8 mindenhol:** Minden `subprocess.run`/`Popen` `text=True` hívásnál add meg az `encoding="utf-8", errors="replace"` paramétereket.
- **Ne szerkeszd a `configs/ccr-config.json` fájlt:** Az egységtesztek ellenőrzik a szerkezetét.
- **`GET /api/pool` pontosan 12 kulcsot ad vissza:** `cliproxy`, `ccr`, `opencode_go`, `nvidia`, `github_models`, `cerebras`, `mistral`, `openrouter`, `groq`, `ai_studio`, `modal_vllm`, `claude_cli`.

---

## 6. Biztonsági modell

- **Hálózati kötés:** A Mission Control kizárólag `127.0.0.1`-re (loopback) köt. **Nincs hitelesítés** a REST végpontokon — ne tedd ki nyilvános hálózatra reverse proxy vagy auth nélkül.
- **Titkok tárolása:** API kulcsok kizárólag a `.env` fájlban, OAuth tokenek a `.auth/cliproxy/*.json` fájlokban, a CCR gateway kulcs pedig a `%APPDATA%\claude-code-router\config.sqlite` `api_keys` táblájában vannak. Mindegyik gitignored vagy repón kívül esik.
- **Maszkolás:** A `_mask_secret()` `xxxx••••••yyyy` formátumban adja vissza a kulcsokat az API válaszokban; nyers kulcs vagy token soha nem kerül logba vagy JSON válaszba.
- **MCP kockázat:** A `mission_control` MCP szerver minden helyi agentnek megengedi új agent indítását, konfigurálását és más agenteknek való üzenetküldést (`--allowedTools mcp__mission_control__*`). Megbízhatatlan repo/prompt esetén a `send_message_to_agent` / `spawn_agent` / `configure_agent` jogosultságokat érdemes szűkíteni (lásd [PLAN.md](./PLAN.md)).
