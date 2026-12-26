# Claude Mission Control — Alkalmazásdokumentáció

Teljes körű felhasználói, üzemeltetési és API referencia a **Claude Mission Control (Multi-AgentUI)** Windows 11 több-agent orchestrációs alkalmazáshoz.

## Tartalomjegyzék

1. [Áttekintés](#1-áttekintés)
2. [Rendszerkövetelmények](#2-rendszerkövetelmények)
3. [Telepítés és első indítás](#3-telepítés-és-első-indítás)
4. [Felhasználói kézikönyv](#4-felhasználói-kézikönyv)
5. [Beállítások (Settings) részletesen](#5-beállítások-settings-részletesen)
6. [Modellek, árazás és routing](#6-modellek-árazás-és-routing)
7. [Multi-agent koordináció (MCP)](#7-multi-agent-koordináció-mcp)
8. [Claude Code hookok](#8-claude-code-hookok)
9. [REST API és SSE referencia](#9-rest-api-és-sse-referencia)
10. [Konfigurációs fájlok és környezeti változók](#10-konfigurációs-fájlok-és-környezeti-változók)
11. [Hibaelhárítás (GYIK)](#11-hibaelhárítás-gyik)
12. [Tesztelés](#12-tesztelés)
13. [Biztonság és adatvédelem](#13-biztonság-és-adatvédelem)

---

## 1. Áttekintés

A **Claude Mission Control** egy helyi, Windows 11-re optimalizált több-agent vezérlőközpont, amely egyetlen egységes felületen fogja össze:

- a **Claude Code CLI** élő munkameneteit (`stream-json` kétirányú chattel és eszköz-jóváhagyással),
- a **több előfizetéses OAuth poolokat** (pl. több Claude Pro/Max és több Codex fiók, `CLIProxyAPI` alapon),
- a **16 beépített és egyéni API szolgáltatót** (ingyenes és fizetős jelölésekkel, élő kvótaméréssel),
- a **szintenkénti fallback routingot** (`claude-code-router` + per-agent `FB1 / FB2 / FB3`),
- a **3 azonnali vizualizációs módot** (`Normal Mode`, `Office 3D`, `Office 2D`) és a beágyazott **Agent Designert**,
- valamint a **valódi agent-to-agent koordinációt** MCP eszközökön keresztül.

**Kinek szól?** Olyan fejlesztőknek, akik egyszerre több AI előfizetést és API kulcsot használnak, és átláthatóan, költségtudatosan szeretnének több specializált agentet párhuzamosan irányítani.

---

## 2. Rendszerkövetelmények

| Összetevő | Követelmény |
|---|---|
| **Operációs rendszer** | Windows 11 (64-bit); PowerShell 5.1+ |
| **Python** | Python 3.12+ (`PATH`-ban; a szerver csak stdlibet használ) |
| **Node.js + npm** | Node.js LTS (a `claude` CLI és `ccr` futtatásához) |
| **Claude Code CLI** | `@anthropic-ai/claude-code` globálisan telepítve (`claude` parancs) |
| **Claude Code Router** | `@musistudio/claude-code-router` (`v3.1.6`, `ccr` parancs) |
| **Edge WebView2 Runtime** | Az asztali `ClaudeMissionControl.exe` megjelenítéséhez (Win 11-en alapértelmezett) |
| **CLIProxyAPI** | `bin/cliproxyapi.exe` (`v8.1.38`) — OAuth poolhoz |
| **Opcionális** | `modal` Python csomag a `modal_vllm.py` szerverless GPU végponthoz; `PyInstaller` + `pywebview` csak az EXE újrafordításához |

---

## 3. Telepítés és első indítás

### 3.1 Alapbeállítás

1. Másold a `.env.example` fájlt `.env` névre, és töltsd ki a meglévő API kulcsokat (üres kulcsok is biztonságosan hagyhatók).
2. Helyezd el a `bin/cliproxyapi.exe` binárist, ha OAuth fiókokat is szeretnél használni.
3. Indítsd el az alkalmazást valamelyik módon:

| Indítási mód | Parancs / fájl | Megjegyzés |
|---|---|---|
| **Asztali EXE** | `ClaudeMissionControl.exe` | Natív Edge WebView2 ablak, parancsikonként is használható. |
| **Python launcher** | `app.bat` vagy `python desktop_app.py` | Támogatott kapcsolók: `--port <N>`, `--no-router`, `--no-claw3d`, `--smoke-test`. |
| **Böngészős indítás** | `start.bat` vagy `.\start.ps1` | Elindítja a CLIProxyAPI-t, CCR-t, Mission Control szervert és megnyitja a böngészőt. |

### 3.2 A `start.ps1` kapcsolói

```powershell
.\start.ps1                    # Teljes indítás (CLIProxyAPI + CCR + szerver + böngésző)
.\start.ps1 -NoBrowser         # Böngésző automatikus megnyitása nélkül
.\start.ps1 -NoRouter          # CLIProxyAPI és CCR kihagyása
.\start.ps1 -NoClaw3D          # Claw3D bridge (:18789) és 3D szerver (:3000) kihagyása
.\start.ps1 -InstallHooks      # configs\claude-hooks.json bemásolása ~/.claude/settings.json-ba
.\start.ps1 -Port 8787         # Egyéni port
```

### 3.3 Claude Code hookok telepítése

A `scripts/install-hooks.ps1` kis- és nagybetű-érzékeny Python JSON parserrel dolgozik (elkerülve a PowerShell 5.1 `NO_PROXY`/`no_proxy` hibát), és időbélyeges biztonsági mentést készít a `$env:USERPROFILE\.claude\settings.json` fájlról:

```powershell
.\scripts\install-hooks.ps1 -DryRun      # Előnézet módosítás nélkül
.\scripts\install-hooks.ps1              # Telepítés
.\scripts\install-hooks.ps1 -Uninstall   # Hozzáadott hookok eltávolítása
```

### 3.4 Asztali EXE újrafordítása és smoke teszt

```powershell
.\scripts\build-desktop-exe.ps1
.\ClaudeMissionControl.exe --smoke-test --no-router --port 8798
```

---

## 4. Felhasználói kézikönyv

### 4.1 Fő felület és felső sáv (Topbar)

- **Tabváltó:** `Mission Control` (`Ctrl+1`) és `Agent Designer` (`Ctrl+2`).
- **Vizualizációs módok:** `Normal Mode` (`Alt+1`), `Office 3D` (`Alt+2`), `Office 2D` (`Alt+3`). A választás `localStorage`-ban (`mc:visual_mode`) és a `data/mission_state.json`-ban is mentődik (`POST /api/prefs`).
- **Projekt választó:** A munkakönyvtár váltása (`POST /api/project`) automatikusan újraszkenneli a Git worktree-ket.
- **Beállítások (`#btn-open-settings`):** Megnyitja az `Accounts`, `API` és `Routing & Modellek` ablakot (a Pool sávban lévő fogaskerék ikon is ide vezet).
- **Clear Session:** Munkamenet és állapot visszaállítása (`POST /api/state/reset`).
- **Demo Raj Indítása:** Szimulált több-agent raj indítása és leállítása (`/api/demo/start`, `/api/demo/stop`).
- **Provider Pool sáv:** **12** szolgáltató állapotjelző kapszula (valós időben frissülve a `GET /api/pool` és SSE `pool_status` esemény alapján).

### 4.2 Vizualizációs módok

1. **`Normal Mode` (`Alt+1`):** SVG-vel összekötött agent hierarchiafa. Minden kártyán közvetlen státusz (`Running`, `Waiting`, `Blocked`, `Completed`), modell/szolgáltató, utolsó eszköz, **`⚙ Modell`** beállító gomb és gyors prompt bevitel található.
2. **`Office 3D` (`Alt+2`):** Offline Three.js izometrikus fejlesztői iroda élő LED szerverállvánnyal, animált agent karakterekkel, lebegő eszköz/jogosultság buborékokkal, forgatható kamerával és alsó gyors prompt sávval.
3. **`Office 2D` (`Alt+3`):** Izometrikus pixel-art iroda (`560×324`) animált asztalokkal, 12 LED-es Pool állvánnyal és kattintható agent kiválasztással.

### 4.3 Jobb oldali panel

- **Live Chat:** Élő streamelt beszélgetés a kiválasztott agenttel (`user`, `agent`, `tool`, `system` üzenetek). A fejlécben **`⚙ Modell & Fallback`** gomb található.
- **Activity Feed:** Időrendi eseménynapló minden hookról, fallback-váltásról, jogosultságról és prompt eseményről.
- **Git Worktrees:** Az aktív projekt könyvtárában található worktree ágak és állapotuk (`dirty`/tiszta).

### 4.4 Permission Approval Required sáv

Ha egy Claude Code agent `PermissionRequest` hookot küld (pl. parancs futtatás vagy fájlírás), megjelenik a piros **Approve / Deny** sáv a művelet összefoglalójával. A döntés azonnal visszajut a várakozó CLI folyamathoz (`GET /api/permission/wait/<id>`).

### 4.5 `+ New Agent` és `Agent Designer`

- **`+ New Agent`:** Név, szerep, szülő agent, Git worktree, valamint csoportosított **Elsődleges modell** és **Fallback #1 / #2 / #3** legördülők (fiókhoz kötött `pinned`, pool és árazással jelölt API modellek).
- **`Agent Designer` (`Ctrl+2`):** Beágyazott vizuális tervező (`/designer`) + **Deploy Team Preset** gombok (*Full-Stack Squad*, *Five Minds Protocol*, *Cascade Cost Team*), amelyek a `POST /api/team/deploy` végponttal azonnal létrehozzák a csapatot a Mission Controlban.

### 4.6 Billentyűparancsok

| Kombináció | Művelet |
|---|---|
| `Ctrl+1` / `Ctrl+2` | Váltás Mission Control / Agent Designer fül között |
| `Alt+1` / `Alt+2` / `Alt+3` | Váltás `Normal` / `Office 3D` / `Office 2D` mód között |
| `Esc` | Modális ablakok és menük bezárása |

---

## 5. Beállítások (Settings) részletesen

A felső sáv **Beállítások** gombjával megnyíló ablak 3 fület tartalmaz:

### 5.1 `Accounts` fül (OAuth fiókok)

- **`+ New Account`** felugró ablak: kiválasztható a szolgáltató típusa, megadható egyéni név (a `data/account_labels.json`-ban tárolva), majd elindítható az OAuth belépés.
- **9 támogatott OAuth szolgáltatótípus:** `claude`, `codex`, `google_ultra`, `antigravity`, `xai`, `copilot`, `kimi`, `devin`, `meta`.
- **Bejelentkezési módok:**
  - `browser`: alapértelmezett böngésző megnyitása (első fiókhoz kényelmes).
  - `no_browser`: hitelesítési link kimásolása **inkognitó ablakba** — erősen ajánlott 2. Claude vagy további Google fiók felvételekor, különben a böngésző felülírja az előző fiókot!
  - `device`: Device Code belépés — ajánlott több Codex fiók felvételéhez.
- **Kártyaműveletek:** `Átnevezés`, `Fiókcsere`, `Kijelentkezés` (törli a token fájlt és újraszinkronizálja a CCR-t).
- **Konzolos alternatíva:** `.\login-oauth.ps1` interaktív menüvel (`1`, `1N`, `2`, `2D`, `2N`, `3`, `4`, `S`, `Q`).

### 5.2 `API` fül (16 szolgáltató + árazási jelvények)

A **`+ Hozzáadás`** felugró ablakban kiválasztható a szolgáltató, megadható egyéni név és API kulcs (szükség esetén Endpoint URL és modelllista). A kulcsok a `.env` fájlba kerülnek és automatikusan szinkronizálódnak a CCR-be. A kártyákon `Szerkesztés` és `Törlés` gomb, valamint színes **árazási jelvény** látható:

| Szolgáltató ID | Megnevezés | Környezeti változó | Árazás kategória | Jelvény |
|---|---|---|---|---|
| `cerebras` | Cerebras | `CEREBRAS_API_KEY` | `free` | **Ingyenes** |
| `gemini` | Google AI Studio (Gemini) | `GEMINI_API_KEY` | `free` | **Ingyenes** |
| `groq` | Groq | `GROQ_API_KEY` | `free` | **Ingyenes** |
| `nvidia` | NVIDIA NIM | `NVIDIA_API_KEY` | `free` | **Ingyenes** |
| `github_models` | GitHub Models | `GITHUB_MODELS_API_KEY` | `free` | **Ingyenes** |
| `openrouter` | OpenRouter | `OPENROUTER_API_KEY` | `freemium` | **Ingyenes (:free) / Fizetős** |
| `modal_vllm` | Modal vLLM | `MODAL_VLLM_API_KEY` + `MODAL_VLLM_URL` | `freemium` | **Saját / Fizetős** |
| `opencode_go` | OpenCode Go | `OPENCODE_API_KEY` | `paid` | **Fizetős** |
| `mistral` | Mistral AI | `MISTRAL_API_KEY` | `paid` | **Fizetős** |
| `deepseek` | DeepSeek API | `DEEPSEEK_API_KEY` | `paid` | **Fizetős** |
| `openai` | OpenAI API (GPT) | `OPENAI_API_KEY` | `paid` | **Fizetős** |
| `anthropic` | Anthropic API (Claude) | `ANTHROPIC_API_KEY` | `paid` | **Fizetős** |
| `xai_api` | Grok / xAI API | `XAI_API_KEY` | `paid` | **Fizetős** |
| `together` | Together AI | `TOGETHER_API_KEY` | `paid` | **Fizetős** |
| `fireworks` | Fireworks AI | `FIREWORKS_API_KEY` | `paid` | **Fizetős** |
| `custom` | Egyéni (OpenAI-kompatibilis) | `CUSTOM_*_API_KEY` | `custom` | **Egyéni** |

> **Per-modell szabály:** A `:free` végződésű modellek (pl. OpenRouter `:free`) mindig **Ingyenes** jelölést kapnak a legördülőkben; a `freemium` szolgáltatók nem-`:free` modelljei **Fizetős** jelölést kapnak.

### 5.3 Használat és kvótamérők (Usage)

Minden Account és API kártyán folyamatjelző sávok mutatják a hátralévő keretet (`GET /api/settings/usage`, `120s` cache, **`Keretek frissítése`** gomb a kényszerített lekéréshez):

- **Claude OAuth:** 5 órás és 7 napos hátralévő %
- **OpenRouter:** napi ingyenes kéréskeret / kredit
- **Cerebras & Groq:** élő rate-limit header adatok
- **DeepSeek / Codex:** elérhető fiók/kvóta adatok
- **Helyi összesítés:** CCR `usage.sqlite` alapú kérés/token statisztikák

### 5.4 `Routing & Modellek` fül + Claude alkalmazás mód váltó

- **Claude alkalmazás mód (Desktop & CLI):** Két gomb a fül tetején:
  - **`Eredeti Claude (Beépített modellek)`**: A rendes Claude Desktop és a terminálos `claude` CLI a saját beépített Anthropic modelljeit mutatja (`Opus / Sonnet / Haiku`), miközben a Mission Control továbbra is a CCR-t és az összes OAuth fiókot/API-t használja.
  - **`CCR 3P Gateway (Összes modell)`**: A Claude Desktop a CCR modelllistáját jeleníti meg `3p` módban.
  - *Fontos:* Módváltás után ha fut a `Claude Desktop`, zárd be teljesen (a tálcáról is), majd indítsd újra!
- **Fő Agent (Project Manager / CCR alapértelmezett):** `Primary`, `Think`, `Background`, `Fallback #1`, `Fallback #2`, `Fallback #3`. Mentéskor a `data/routing_config.json` frissül, a `pm` agent és a CCR újratöltődik.
- **Per-agent lista:** Minden aktív agent mellett `Beállítás` gomb nyitja meg az `#agent-model-modal` ablakot.

---

## 6. Modellek, árazás és routing

### 6.1 Route formátum

A belső azonosító mindig `szolgaltato,modell` alakú (vesszővel elválasztva):

- **Fiókhoz kötött (Pinned OAuth):** `cliproxy,acct-4d53c50b/claude-sonnet-5-6` — kizárólag a megadott előfizetésre küld kérést.
- **Round-Robin Pool (OAuth):** `cliproxy,claude-sonnet-5-6` — a CLIProxyAPI automatikusan szétosztja az összes aktív Claude fiók között.
- **API szolgáltató:** `cerebras,qwen-3.8-27b`, `openrouter,google/gemma-4-31b-it:free`, stb.

Amikor a Mission Control elindítja a `claude.exe` CLI-t, az első vesszőt `/`-re cseréli (`--model cliproxy/claude-sonnet-5-6`).

### 6.2 Kétszintű fallback

1. **CCR szintű (`Router.fallback`):** Ha egy API vagy OAuth hívás `429`/hibát ad, a CCR `retryCount: 1` után átvált a globális fallback listára.
2. **Mission Control agent szintű:** Ha a `claude.exe` `API Error:`-t ad vissza, nem 0-val lép ki, vagy eléri a timeoutot (`90s` ha van még fallback, `180s` az utolsó próbánál), a szerver automatikusan a következő agent-szintű fallbackkel (`FB1 → FB2 → FB3`) indítja újra a promptot.

### 6.3 Ajánlott stabil láncok vs. ismert problémás modellek

| Ajánlott fallback jelöltek | Megjegyzés |
|---|---|
| `cliproxy,acct-xxxx/claude-sonnet-5-6` / `claude-opus-5-6` | Legjobb minőség; 2. Claude fiók kiváló FB1. |
| `cerebras,qwen-3.8-27b` | Gyors, ingyenes, stabil alap fallback. |
| `gemini,gemini-3.5-flash-lite` | Ingyenes, nagy kontextusablak. |
| `nvidia,nvidia/nemotron-3.5-lightning-30b-a3b` | Gyors, ingyenes tartalék. |

| Ismert problémás modellek / szolgáltatók | Tünet |
|---|---|
| `groq,openai/gpt-oss-120b` | **HTTP 413** nagyobb Claude Code tool promptoknál (kisebb free tier payload limit). |
| `openrouter,z-ai/glm-5.3:free` | Gyakori **HTTP 429** rate limit. |
| `opencode_go,deepseek-v4-pro` | Földrajzi korlátozás (EU/US-n kívüli geo-block). |
| `github_models,*` | Érvénytelen sima szöveges `"OK"` választ tud visszaadni JSON helyett. |
| `nvidia,moonshotai/kimi-k3.1-pro` | Időnként beragad (hang). |
| `mistral,*` | **HTTP 402**, ha nincs aktív fizetős előfizetés. |
| Dátumozott `claude-*-2024*` / `2025*` | Upstream **404/503** — a rendszer automatikusan kiszűri őket. |

---

## 7. Multi-agent koordináció (MCP)

Minden élő `claude.exe` hívás automatikusan megkapja:

1. a Mission Control GUI **élő agent listáját** (`--append-system-prompt`, `--system-prompt-snapshot off`), hogy azonnal tudja, kik vannak még bent és mi a státuszuk;
2. a `mission_control` **stdio MCP szervert** (`scripts/mission_mcp.py`), amivel 7 toolt hívhat meg:

| MCP Tool | Paraméterek | Funkció |
|---|---|---|
| `list_agents` | *(nincs)* | Frissíti a GUI összes agentjének listáját (`id`, `name`, `role`, `parent_id`, `status`, `model`, `route_primary`, `last_agent_message`). |
| `read_agent_messages` | `agent_id` *(kötelező)*, `limit` (alap: 20, max: 100) | Másik GUI agent üzeneteinek elolvasása. |
| `spawn_agent` | `name`, `role` *(kötelező)*; opcionális: `id`, `parent_id`, `route_primary`, `route_fallback_1..3`, `worktree`, `initial_prompt`, `wait_for_reply` | Új agent kártya létrehozása a GUI-ban; opcionálisan azonnali prompt küldéssel. |
| `deploy_team` | `team_name`, `agents[]` *(kötelező)* | Teljes több-agent harness / csapat létrehozása egyetlen hívással. |
| `send_message_to_agent` | `agent_id`, `prompt` *(kötelező)*; opcionális: `wait_for_reply` (alap: `true`), `timeout_seconds` (max: 150) | Feladat küldése másik agentnek (önmagának tiltott). |
| `configure_agent` | `agent_id` *(kötelező)*; opcionális: `name`, `role`, `route_primary`, `route_fallback_1..3` | Létező agent modelljének, fallback láncának vagy nevének átállítása. |
| `list_available_models` | *(nincs)* | Elérhető fiókok, poolok és API modellek listája pontos CCR útvonalakkal és árazással. |

**Példa magyar promptok a GUI-ban:**
- *„Milyen agentek vannak jelenleg a Mission Control GUI-ban, és mi a státuszuk?”*
- *„Nézd meg a `list_available_models`-t, és hozz létre egy 3 fős subagent harnesst (Tech Lead, Frontend, QA) a megfelelő modellekkel és stabil fallbackekkel.”*
- *„Kérdezd meg a `dev-lead` agentet, mi volt a legutóbbi terve, és foglald össze.”*

---

## 8. Claude Code hookok

A `configs/claude-hooks.json` mind a **8** eseményt a `hooks/mission_hook.py`-ra köti:

| Esemény | Hatás a Mission Controlban |
|---|---|
| `SessionStart` | Agent státusz `Waiting`, rendszerüzenet a munkamenet kezdetéről. |
| `UserPromptSubmit` | Agent státusz `Running`, user üzenet (deduplikálva). |
| `SubagentStart` | Alagent létrehozása / `Running` státusz. |
| `SubagentStop` | `Completed` státusz, összefoglaló üzenet (deduplikálva, `API Error:` szűrve). |
| `PreToolUse` | Aktív eszköz jelzése a kártyán és chatben (`▶ ...`). |
| `PostToolUse` | Eszköz eredménye a chatben és activity feedben (`✓ ...`). |
| `PermissionRequest` | Agent `Blocked`, piros jóváhagyó sáv; long-poll válasz `allow`/`deny`. |
| `Stop` | Végső válasz (deduplikálva, `API Error:` szűrve) és `Waiting` státusz. |

- **Fail-open biztonság:** Ha a Mission Control szerver nem elérhető, a `mission_hook.py` mindig `0`-s kilépési kóddal tér vissza, így soha nem blokkolja a Claude Code-ot.
- **Attribúció:** Ha a `MISSION_CONTROL_AGENT_ID` környezeti változó ki van töltve és a payload nem tartalmaz `agent_id`-t, a hook automatikusan az adott agent kártyájához könyveli az eseményt.

---

## 9. REST API és SSE referencia

Alapértelmezett URL: `http://127.0.0.1:8787` (minden válasz JSON, kivéve `/api/events` SSE és statikus fájlok).

### 9.1 `GET` végpontok

| Végpont | Leírás | Fő válaszmezők |
|---|---|---|
| `GET /api/state` | Teljes UI állapot pillanatkép | `agents`, `activities`, `permissions`, `worktrees`, `pool`, `project_dir`, `ui_prefs`, `demo_running` |
| `GET /api/agents` | Kompakt agent lista (MCP/koordináció) | `ok`, `project_dir`, `count`, `agents[]` (`last_agent_message`-dzsel) |
| `GET /api/agents/<id>/messages?limit=20` | Agent utolsó N üzenete (1–100) | `ok`, `agent_id`, `name`, `role`, `status`, `total_messages`, `messages[]` |
| `GET /api/agents/<id>/wait?after_msg_id=&timeout=120` | Várakozás agent válaszra (1–180s) | `ok`, `agent_id`, `status`, `timed_out`, `new_messages[]`, `last_agent_message` |
| `GET /api/pool` | Provider Pool állapota (**mindig 12 kulcs**) | `cliproxy`, `ccr`, `opencode_go`, `nvidia`, `github_models`, `cerebras`, `mistral`, `openrouter`, `groq`, `ai_studio`, `modal_vllm`, `claude_cli` |
| `GET /api/worktrees` | Git worktree-k újraszkennelése | `project_dir`, `worktrees[]` |
| `GET /api/claw3d/status` | Claw3D 3D iroda & bridge állapot | Bridge/server port és futási státusz |
| `GET /api/events` | Server-Sent Events (SSE) adatfolyam | `event: <név>\ndata: <json>\n\n` |
| `GET /api/settings/providers` | Beállítások teljes állapota (titkok maszkolva) | `oauth_providers`, `accounts`, `api_catalog`, `configured_apis`, `api_providers`, `oauth_job`, `live_cliproxy_models`, `claude_app_mode` |
| `GET /api/settings/usage?refresh=0\|1` | Élő kvóta/használat adatok (120s cache) | Fiók és API keret metrikák |
| `GET /api/settings/models-catalog` | Csoportosított modelllista árazással | `ok`, `groups[]`, `by_route{}`, `routing`, `claude_app_mode` |
| `GET /api/settings/oauth/status` | Folyamatban lévő OAuth belépés állapota | `ok`, `oauth_job`, `accounts`, `live_cliproxy_models` |
| `GET /api/permission/wait/<id>?timeout=120` | Kétirányú permission long-poll | `request_id`, `decision`, `reason` |

### 9.2 `POST` végpontok

| Végpont | Fő kérés mezők (JSON) | Funkció |
|---|---|---|
| `POST /api/hook` | `hook_event_name`, `agent_id?`, `tool_name?`, `tool_input?`, `session_id?`, `cwd?`, ... | Claude Code hook esemény fogadása. |
| `POST /api/permission/<id>/resolve` | `decision` (`allow`\|`deny`), `reason?` | Függőben lévő jogosultság elbírálása. |
| `POST /api/prompt` | `agent_id?`, `prompt`, `mode?` (`live`\|`simulated`) | Prompt küldése agentnek. |
| `POST /api/agents` | `name`, `role`, `id?`, `parent_id?`, `route_primary?`, `route_fallback_1..3?`, `worktree?` | Új agent kártya létrehozása (`201 Created`). |
| `POST /api/agents/config` | `agent_id`, `name?`, `role?`, `route_primary?`, `route_fallback_1..3?` | Agent modell/fallback/metaadat módosítása. |
| `POST /api/team/deploy` | `team_name`, `agents[]` | Csapat / harness telepítése. |
| `POST /api/project` | `path` | Aktív projekt könyvtár váltása. |
| `POST /api/prefs` | `visual_mode` (`normal`\|`office3d`\|`office2d`) | Vizualizációs mód mentése. |
| `POST /api/state/reset` | `{}` | Állapot visszaállítása. |
| `POST /api/demo/start` / `POST /api/demo/stop` | `{}` | Demo raj indítása / leállítása. |
| `POST /api/claw3d/start` | `{}` | Claw3D szerver indítása. |
| `POST /api/claw3d/message` | `agent_id?`, `sender`, `text`, `status?`, `agent_name?` | Claw3D üzenet tükrözése a Mission Controlba. |
| `POST /api/settings/api-keys` | `keys{}`, `clear[]`, `sync?` | `.env` kulcsok tömeges frissítése + CCR szinkron. |
| `POST /api/settings/api-providers/add` | `provider_id`, `api_key?`, `label?`, `base_url?`, `models?`, `entry_id?` | API szolgáltató hozzáadása vagy szerkesztése. |
| `POST /api/settings/api-providers/delete` | `provider_id?`, `entry_id?` | API szolgáltató és kulcs eltávolítása. |
| `POST /api/settings/oauth/start` | `provider`, `mode`, `account_name?` | CLIProxyAPI OAuth belépés indítása. |
| `POST /api/settings/oauth/rename` | `filename`, `name` | Mentett fiók átnevezése. |
| `POST /api/settings/oauth/cancel` | `{}` | Aktív OAuth belépés megszakítása. |
| `POST /api/settings/oauth/delete` | `filename` | OAuth fiók törlése (kijelentkezés) + CCR szinkron. |
| `POST /api/settings/sync` | `{}` | Kézi `sync-ccr-config.py` + CCR újraindítás. |
| `POST /api/settings/claude-app-mode` | `mode` (`native`\|`ccr_3p`) | Rendes Claude Desktop & CLI módváltás. |
| `POST /api/settings/routing` | `primary`, `think`, `background`, `fallback1..3` | Globális routing + `pm` alapmodell mentése és CCR újratöltése. |

### 9.3 SSE események (`GET /api/events`)

`state_snapshot`, `agent_update`, `chat_message`, `activity`, `permission_request`, `permission_resolved`, `pool_status`, `worktrees_update`, `project_changed`, `prefs_update`, `demo_status`.

---

## 10. Konfigurációs fájlok és környezeti változók

### 10.1 `.env` kulcsok

| Kulcs | Alapérték / leírás |
|---|---|
| `MISSION_CONTROL_PORT` | `8787` — Mission Control HTTP szerver portja |
| `CCR_PORT` | `3456` — `claude-code-router` gateway port |
| `CLIPROXY_PORT` | `8317` — `cliproxyapi.exe` port |
| `CLIPROXY_API_KEY` | `cliproxy-local-key` — helyi megosztott kulcs a CCR ↔ CLIProxyAPI között |
| `GROQ_API_KEY` | Groq API kulcs (ingyenes) |
| `GEMINI_API_KEY` | Google AI Studio / Gemini kulcs (ingyenes) |
| `OPENROUTER_API_KEY` | OpenRouter kulcs (freemium) |
| `OPENCODE_API_KEY` | OpenCode Go kulcs (fizetős) |
| `CEREBRAS_API_KEY` | Cerebras kulcs (ingyenes) |
| `MISTRAL_API_KEY` | Mistral AI kulcs (fizetős) |
| `NVIDIA_API_KEY` | NVIDIA NIM kulcs (ingyenes) |
| `GITHUB_MODELS_API_KEY` | GitHub Models kulcs (ingyenes) |
| `MODAL_VLLM_URL`, `MODAL_VLLM_API_KEY` | Opcionális Modal vLLM végpont és kulcs |
| `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY` | Extra katalógus API kulcsok (GUI-ból felvéve) |
| `CUSTOM_<NAME>_<ID>_API_KEY` | Egyéni OpenAI-kompatibilis végpont kulcs |

### 10.2 `data/` futásidejű fájlok (mind gitignored)

- `data/mission_state.json`: agentek, üzenetek, aktivitás, `ui_prefs`, `project_dir`, watcher offsetek.
- `data/account_labels.json`: `{ "<token-filename>.json": "Barátságos név" }` leképezés.
- `data/custom_api_providers.json`: `{ "builtin_labels": {...}, "entries": [{id, provider_id, name, label, env_key, api_base_url, models}] }`.
- `data/routing_config.json`: `{ "primary", "think", "background", "fallback1", "fallback2", "fallback3", "claude_app_mode" }`.
- `data/mcp_config_<agent_id>.json`: automatikusan generált per-agent MCP konfiguráció.

### 10.3 `configs/` (verziókezelt) és külső konfigurációk

- `configs/ccr-config.json`: CCR alap sablon (**ne szerkeszd**, a tesztek ellenőrzik!).
- `configs/claude-hooks.json`: 8 Claude Code hook definíciója.
- `configs/cliproxy-config.yaml`: CLIProxyAPI konfiguráció (`request-retry: 6`, `force-model-prefix: false`).
- `.auth/cliproxy/*.json` (gitignored): OAuth token fájlok (mezők többek között: `type`, `prefix`, auth token mezők — **soha ne oszd meg!**).
- `%APPDATA%\claude-code-router\config.sqlite`: a CCR v3.1.6 tényleges aktív adatbázisa (`app_config`, `api_keys` táblák).

---

## 11. Hibaelhárítás (GYIK)

| Tünet | Valószínű ok | Megoldás |
|---|---|---|
| Rendes Claude Desktopban nincsenek a beépített modellek | `3p` (CCR) módban van vagy nem indult újra | Beállítások → Routing & Modellek → **`Eredeti Claude`**, majd a Claude Desktopot zárd be teljesen (tálcáról is) és indítsd újra. |
| `Inference — No answer in time` (`:3456/v1/messages`) | Leállt CCR vagy hibás/lassú fallback | Futtasd a `Beállítások → Szinkronizálás` gombot vagy `ccr stop` majd `ccr start` (soha nem `ccr restart`). Ellenőrizd a fallback láncot. |
| `HTTP 429` / `HTTP 413` az agent válaszában | OpenRouter `:free` rate limit / Groq túl nagy tool prompt | Állítsd a fallback láncot Cerebras `qwen-3.8-27b`, Gemini `gemini-3.5-flash-lite`, NVIDIA `nemotron-3.5-lightning` vagy a 2. Claude fiókra. |
| Prompt időtúllépés (`90s` / `180s`) | Lassú vagy beragadt upstream modell | Válassz gyorsabb elsődleges/fallback modellt (kerüld a `kimi-k3.1-pro`-t). |
| Magyar ékezetek eltorzulva (`alĂˇbbi`) | Régebbi futásból mentett üzenet | Az új üzenetek már UTF-8-ban érkeznek; a régi buborékokat `Clear Session` vagy egy javító szkript takarítja el (lásd [PLAN.md](./PLAN.md)). |
| `8787`-es port foglalt / tesztek elbuknak | Fut a `ClaudeMissionControl.exe` | Állítsd le az EXE-t tesztelés előtt (`Get-Process ClaudeMissionControl`). |
| `ccr restart` hibát ad | Nem létezik CCR v3.1.6-ban | Használj `ccr stop` majd `ccr start` parancsot. |
| 2. Claude OAuth belépés felülírta az 1. fiókot | Böngésző ugyanabba a fiókba volt bejelentkezve | Használj `no_browser` módot és nyisd meg a linket **inkognitó** ablakban. |
| Agent nem látja a többi GUI agentet | Hiányzik/elavult MCP config vagy `python` nincs `PATH`-ban | Ellenőrizd a `data/mcp_config_<id>.json` fájlt, a `python --version` elérhetőségét és a `scripts/mission_mcp.py` futtathatóságát. |

---

## 12. Tesztelés

Állítsd le a futó `ClaudeMissionControl.exe`-t, várd meg, míg a `8787`-es port felszabadul, majd:

```powershell
python -m py_compile server.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py
node --check static\app.js
python -m unittest tests/test_mission_control.py
```

A `tests/test_mission_control.py` **14 tesztből** áll (~78 mp):

| Teszt | Mit ellenőriz |
|---|---|
| `test_required_files_exist` | Kötelező projektfájlok megléte |
| `test_json_configs_valid` | `configs/*.json` érvényessége és hook események |
| `test_yaml_config_valid` | `configs/cliproxy-config.yaml` érvényessége |
| `test_python_files_compile` | Python fájlok szintaxis-ellenőrzése |
| `test_powershell_scripts_parse` | PowerShell szkriptek AST elemzése |
| `test_01_static_and_html_routes` | `/`, `/office`, `/designer`, statikus assetek |
| `test_02_api_contracts` | `/api/state`, `/api/pool` (12 kulcs), `/api/worktrees` szerződés |
| `test_03_sse_and_two_way_hooks_allow_and_deny` | Valós `mission_hook.py` alfolyamatos SSE + PermissionRequest `allow`/`deny` |
| `test_04_hook_offline_fails_open` | Offline szervernél a hook `0`-val tér vissza |
| `test_05_prompt_and_create_agent` | Új agent létrehozása és prompt küldése |
| `test_06_demo_swarm_start_permission_and_stop` | Demo raj indítása, permission és leállítás |
| `test_07_claw3d_message_sync` | `/api/claw3d/message` üzenet tükrözés |
| `test_08_team_deploy_and_broadcast` | `/api/team/deploy` és SSE broadcast |
| `test_persistence_across_restart_and_reset` | `data/mission_state.json` perzisztencia, `ui_prefs`, újraindítás, reset |

---

## 13. Biztonság és adatvédelem

- A szerver csak a `127.0.0.1` interfészen hallgat — nincs külső hálózati hozzáférésre tervezve.
- API kulcsok, OAuth tokenek, CCR `local-gateway` kulcs és személyes adatok (pl. e-mail címek) **soha** ne kerüljenek git commitba, dokumentációba vagy képernyőkép-megosztásba.
- A `.gitignore` kizárja: `.env`, `.env.*` (kivéve `.env.example`), `.auth/`, `bin/`, `data/`, `logs/`, `vendor/`, `build/`, `dist/`, `ClaudeMissionControl.exe`.
- A UI minden külső/dinamikus szöveget `textContent` segítségével jelenít meg (XSS védelem).

## Automatikus frissítés

- **Verzió:** a `VERSION` fájl; a fejlécben jelvényként látszik (asztali és web). Kattintásra a *Beállítások → Frissítés* fül nyílik.
- **Mikor keres:** minden induláskor, majd 1/3/6/12/24 óránként (alap: 6). Kézzel: *Frissítés keresése*.
- **Auto-telepítés** (alapból be, kikapcsolható): letölt, telepít, újraindít. Kikapcsolva csak jelez, a *Telepítés és újraindítás* gombbal telepíthető. Futás közben, ha agent dolgozik vagy engedélykérés vár, a telepítés 10 percenként halasztódik (induláskor nem).
- **Git klón:** `git fetch` + fast-forward; helyi módosításnál vagy más ágon nem nyúl semmihez.
- **Git nélkül:** GitHub ZIP letöltés, ellenőrzés, mentés, csere, hiba esetén visszaállítás. Nem írja felül: `.env`, `.auth/`, `data/`, `bin/`, `vendor/`, `*.exe`, meglévő `configs/cliproxy-config.yaml`. Törölt fájlokat nem távolít el.
- **Privát repó:** Git nélkül csak `GITHUB_UPDATE_TOKEN` (`.env`, csak olvasási jogú token) mellett működik; git klónnál a git saját hitelesítése kell.
- **EXE:** ha a `desktop_app.py` vagy az ikon változik, újraindításkor megpróbálja újraépíteni (Python + PyInstaller kell); ezek nélkül a régi EXE indul újra.
- **Kiadás:** emeld a `VERSION` számot, commit, push a `main` ágra.
- **API:** `GET /api/update/status`, `POST /api/update/check|install|settings` (idegen `Origin` → 403). `MISSION_CONTROL_NO_UPDATE=1` letiltja a háttérfigyelést.

## GitHub bejelentkezés, hibakódok, napló

### Kötelező bejelentkezés beállítása (fejlesztőnek, egyszer)
1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App; pipáld be az **Enable Device Flow** opciót.
2. A nyilvános **Client ID**-t írd a `configs/github.json` `client_id` mezőjébe (client secret nem kell), emeld a `VERSION`-t és pushold.

Üres `client_id` mellett a bejelentkezés nincs megkövetelve. A kapu a felületen érvényesül, a helyi API-t nem zárja le. A token a `.auth/github.json` fájlba kerül, Windows alatt DPAPI titkosítással. A token a frissítés letöltéséhez és a hibajelentés GitHub Issue-ként való beküldéséhez használódik.

- **Nyilvános repó:** a `public_repo` scope elég; a jelentések (Issues) mindenki számára láthatók.
- **Privát repó:** `scope: "repo"` kell, és minden felhasználót collaboratorként fel kell venni.

### Hibakódok
Az `errorcodes.py` a modellhibákhoz kódot és magyar magyarázatot rendel (MC-LIMIT, HTTP 401/402/403/404/429/500/502/503/529, MC-CONTEXT, MC-TIMEOUT, MC-NETWORK, MC-CLI, HTTP 400, MC-UNKNOWN). Új kódot a `_RULES` listába kell felvenni.

### Napló
`logs/mission-control.log` (3 MB-onként forgatva): tevékenységek, HTTP kérések, modell- és CLI-hibák, frissítés, bejelentkezés, felületi (JS) hibák, kezeletlen kivételek. A sidecar folyamatok: `logs/cliproxy.log`, `logs/claw3d.log`, `logs/claw3d-bridge.log` (ezek nincsenek kitakarva, és csak az EXE újraépítése után készülnek). A fő napló a felismert kulcsokat, e-mail címeket és felhasználóneveket kitakarja, de tartalmazhat prompt-részleteket. Megnyitás: Beállítások → Frissítés & GitHub → Naplómappa megnyitása.

## Hibajelentés

- A modellhibát jelző rendszerüzenet alatt **Hiba jelentése** gomb van; küldés előtt megmutatja a jelentés tartalmát (verzió, Windows, modell, szolgáltató, hibaszöveg, megjegyzés).
- A felismert kulcsok, e-mail címek és Windows felhasználónevek kitakarva. A mintaalapú szűrés nem tökéletes.
- **Fogadás:** Discord webhook a `configs/report.json` `discord_webhook_url` mezőjében (vagy `MISSION_CONTROL_REPORT_WEBHOOK`). A fájlban lévő cím a frissítéssel jut el a felhasználókhoz; aki látja, írhat a csatornába, visszaélésnél töröld és cseréld.
- Webhook nélkül vagy sikertelen küldésnél a jelentés a `data/reports/` mappába kerül, és kimásolható.
- Csak a Mission Controlból indított promptok hibáira vonatkozik.
