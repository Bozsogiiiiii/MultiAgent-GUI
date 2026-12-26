# Claude Mission Control — Haladás és jelenlegi állapot

**Utolsó frissítés:** 2026-12-26

Ez a fájl dokumentálja, mi készült el, hol tart a projekt jelenleg, milyen szolgáltatások futnak és milyen ismert problémák maradtak nyitva. A technikai részleteket lásd: [TECHNICAL.md](./TECHNICAL.md), a teljes kézikönyvet: [DOCUMENTATION.md](./DOCUMENTATION.md), a terveket: [PLAN.md](./PLAN.md).

---

## Átnevezés: Agentorium (v1.2.0)

- Az app neve Claude Mission Control helyett **Agentorium** (felület, ablakcím, EXE, jelentések, dokumentáció); a fő fül neve „Dashboard”.
- Változatlan belső azonosítók: `MISSION_CONTROL_*`, `mission_control` MCP szerver, `scripts/mission_mcp.py`, `hooks/mission_hook.py`, `data/mission_state.json`, repó neve.
- Az új `Agentorium.exe`-t a `scripts/build-desktop-exe.ps1` építi; a régi EXE törölhető, a parancsikont át kell állítani.

## Állapot-összefoglaló

| Komponens | Állapot | Megjegyzés |
|---|---|---|
| Core Mission Control UI (`Normal` / `Office 3D` / `Office 2D`) | ✅ Kész | 3 azonnali vizualizációs mód, `Alt+1/2/3`, perzisztens. |
| Agent Designer + Team Deploy | ✅ Kész | `/designer` + presetek + `POST /api/team/deploy`. |
| Perzisztencia (`data/mission_state.json`) | ✅ Kész | Atomi írás, `ui_prefs`, watcher offsetek, reset. |
| Asztali alkalmazás (`ClaudeMissionControl.exe`) | ✅ Kész | Edge WebView2, dinamikusan betölti a `server.py`-t. |
| CCR (`:3456`) + CLIProxyAPI (`:8317`) | ✅ Kész | Automatikus fallback, `request-retry: 6`, `cliproxy` gating. |
| OAuth Multi-Account Pool | ✅ Kész | 2 Claude fiók aktív (`acct-4d53c50b`, `acct-8fe3ff44`); 6 Codex fiók még nincs felvéve. |
| Beállítások modál (`Accounts` / `API` / `Routing & Modellek`) | ✅ Kész | 9 OAuth típus, 16 API szolgáltató, egyéni nevek, fiókcsere/kijelentkezés. |
| Használat / kvótamérők (`GET /api/settings/usage`) | ✅ Kész | Folyamatjelző sávok, 120s cache, `Keretek frissítése`. |
| Árazási jelvények (`Ingyenes` / `Fizetős`) | ✅ Kész | API kártyákon, `+ Hozzáadás` listában, minden modell legördülőben. |
| Claude alkalmazás mód váltó (`native` vs. `ccr_3p`) | ✅ Kész | Alapértelmezetten `native` — a rendes Claude Desktop/CLI a beépített modelleket látja. |
| Claude Desktop élő session watcher | ✅ Kész | `Claude-3p`, `Local/Claude`, `Roaming/Claude`, MSIX `Packages/Claude_*`. |
| UTF-8 hook & chat deduplikáció | ✅ Kész | `stdin.buffer`/`stdout.buffer`, `_is_recent_duplicate_message()`. |
| Fallback lánc & timeout javítás | ✅ Kész | `taskkill /T`, `break` `result` után, per-attempt timeout (`90s`/`180s`). |
| MCP Agent-to-Agent koordináció (`mission_mcp.py`) | ✅ Kész | 7 tool, élő roster a system promptban, `MISSION_CONTROL_AGENT_ID`. |
| Git verziókezelés | ✅ Kész | Helyi commitok + privát GitHub `origin` remote (`MultiAgent-GUI`). |
| `orchestrator` és globális fallback routing | ⚠️ Hangolásra vár | `openrouter/z-ai/glm-5.3:free` (429) és `groq/openai/gpt-oss-120b` (413). |
| Új funkciók egységtesztjei | ⚠️ Hiányzik | A meglévő 14 teszt zöld, de az új végpontokra/MCP-re nincs külön teszt. |
| `server.py` modularizálása | ❌ Hátra van | 6327 soros egyfájlos szerver. |

---

## Kész funkciók

### Core UI és perzisztencia
- [x] Egységes Mission Control UI (`Normal Mode`, `Office 3D`, `Office 2D`) + `Agent Designer` fül
- [x] SVG-kapcsolt Agent hierarchiafa, inline prompt bevitel, `⚙ Modell` gomb kártyánként
- [x] Live Chat, Activity Feed, Git Worktrees, piros kétirányú `PermissionRequest` sáv
- [x] Atomi JSON állapotmentés (`data/mission_state.json`), `Clear Session`, Demo raj

### CCR, CLIProxyAPI és Multi-Account OAuth
- [x] `scripts/sync-ccr-config.py`: `cliproxy` automatikus kapcsolása, működő fallback sorrend (`retryCount: 1`), dátumozott régi Claude modellek kiszűrése
- [x] `configs/cliproxy-config.yaml`: `routing.request-retry: 6`, per-fiók `prefix` (`acct-*`) + round-robin pool
- [x] `login-oauth.ps1`: interaktív multi-account beléptető (`1`, `1N`, `2`, `2D`, `2N`, `3`, `4`, `S`, `Q`)
- [x] **2 Claude Pro/Max OAuth fiók** csatlakoztatva (`acct-4d53c50b`, `acct-8fe3ff44`)

### Beállítások, árazás és kvótamérés
- [x] `Beállítások` modál a topbarban és a Pool sáv fogaskerék ikonján
- [x] `Accounts` fül: `+ New Account`, 9 OAuth típus, egyéni nevek, `Átnevezés`, `Fiókcsere`, `Kijelentkezés`
- [x] `API` fül: `+ Hozzáadás`, 16 szolgáltató (beleértve egyéni OpenAI-kompatibilis), `Szerkesztés`, `Törlés`, `.env` perzisztencia + CCR szinkron
- [x] Élő `GET /api/settings/usage` folyamatjelző sávok (`120s` cache, `Keretek frissítése`)
- [x] Színes **Ingyenes / Fizetős / Egyéni** jelvények minden API kártyán, felugró ablakban és modell/fallback választóban (`:free` per-modell felülbírálással)
- [x] `Routing & Modellek` fül + per-agent `#agent-model-modal` + `+ New Agent` 3 szintű fallback választóval (`FB1 / FB2 / FB3`)

### Claude integráció, stabilitás és MCP koordináció
- [x] **Claude alkalmazás mód** váltó (`Eredeti Claude` vs. `CCR 3P Gateway`), `POST /api/settings/claude-app-mode`, mind a **8** `mission_hook.py` hook megőrzése
- [x] Megbízható CCR újraindítás Windows-on (port várakozás + `service.json` PID fallback + WMI detached indítás)
- [x] Claude Desktop élő session watcher (`Claude-3p`, `Local/Claude`, `Roaming/Claude`, MSIX `Packages/Claude_*`)
- [x] UTF-8 bájt-alapú hook olvasás/írás (`hooks/mission_hook.py`) és `_is_recent_duplicate_message()` deduplikálás
- [x] `taskkill /F /T /PID`, `break` a `result` esemény után, `API Error:` felismerés, cikluson belüli `TimeoutExpired` fallback léptetés
- [x] `scripts/mission_mcp.py` stdlib MCP szerver 7 toollal (`list_agents`, `read_agent_messages`, `spawn_agent`, `deploy_team`, `send_message_to_agent`, `configure_agent`, `list_available_models`)
- [x] Élő GUI roster injektálás (`--append-system-prompt`, `--system-prompt-snapshot off`), natív `claude.exe` feloldás, `MISSION_CONTROL_AGENT_ID` hook attribúció

---

## Changelog (2026-12-26)

- **Hibajelentő gomb:** `reporter.py`, `configs/report.json`, `/api/report/preview|send`. **Teendő:** a Discord webhook URL még üres. A `static/vendor/three/` bekerült a repóba (`.gitignore`: `/vendor/`).

- **v1.1.0 — auto-update:** `updater.py`, `VERSION`, *Beállítások → Frissítés* fül, verziójelvény, `/api/update/*`; `start.ps1` 42-es kilépési kódra újraindít. Ellenőrizve: 17 teszt, zip-frissítés + újraindítás a meglévő EXE-vel (másolaton, hamis kiadással), git fast-forward. **Nem ellenőrzött:** valódi GitHub letöltés tokennel, EXE újraépítés frissítés közben, `start.ps1` újraindítási hurok.
- **Nyitott:** a GitHub repó hitelesítés nélkül 404 (privát).

1. **CCR timeout javítás:** Megszüntetve a Claude Desktop `Inference — No answer in time` (`127.0.0.1:3456/v1/messages`) hiba (`cliproxy` gating, működő fallback sorrend, `retryCount: 1`).
2. **Claude Desktop session watcher:** A Cowork / `Claude-3p` élő beszélgetései megjelentek a Mission Controlban.
3. **Multi-Account OAuth előkészítés:** `request-retry: 6`, `login-oauth.ps1` bővítve, 1. Claude fiók (`acct-4d53c50b`) csatlakoztatva és élőben ellenőrizve.
4. **Beállítások modál (`Accounts` + `API`):** 9 OAuth típus, 16 API szolgáltató, egyéni nevek, kijelentkezés/fiókcsere, `.env` mentés + CCR szinkron.
5. **Élő használat/kvótamérés:** `GET /api/settings/usage` 120s cache-sel és folyamatjelző sávokkal minden fiók- és API kártyán.
6. **Routing & 3 szintű fallback:** Per-account pinned (`cliproxy,acct-xxxx/model`), round-robin pool és `FB1/FB2/FB3` beállítás `pm`-re, minden agentre és új agentre. **2. Claude fiók** (`acct-8fe3ff44`) csatlakoztatva.
7. **Árazási jelvények:** `pricing` / `pricing_label` (`Ingyenes`, `Fizetős`, `Ingyenes (:free) / Fizetős`, `Saját / Fizetős`, `Egyéni`) a backendben és a teljes UI-ban. *Ellenőrizve: 14/14 teszt OK (`77.808s`), élő `/api/settings/providers` és `/api/settings/models-catalog` OK.*
8. **Eredeti Claude mód visszaállítása + váltókapcsoló:** `POST /api/settings/claude-app-mode`, `native` mód aktiválva (`deploymentMode: "3p"` és `appliedId` eltávolítva, 8 hook megőrizve, `.ccr-original` szinkronban, CCR `_sync_and_reload_ccr()` megjavítva). *Ellenőrizve: 14/14 teszt OK (`77.508s`), mind a 6 poszt-váltás invariáns OK, CCR `/v1/models` 87 modell (mindkét Claude fiók aktív), `/v1/messages` 200 OK.*
9. **UTF-8 ékezetek, duplikáció, `429/413` + `120s` timeout javítás:** `hooks/mission_hook.py` UTF-8 puffer alapú I/O, deduplikálás, `taskkill /T`, `result` utáni `break`, fallback ciklus javítása. *Ellenőrizve: UTF-8 alfolyamat-teszt OK, 14/14 teszt OK (`77.810s`).*
10. **MCP agent-to-agent koordináció:** Új `scripts/mission_mcp.py` (7 tool), `/api/agents`, `/api/agents/<id>/messages`, `/api/agents/<id>/wait`, natív `claude.exe` feloldás, élő GUI roster kontextus, `MISSION_CONTROL_AGENT_ID` attribúció. *Ellenőrizve: MCP handshake OK, 14/14 teszt OK (`78.055s`), élő `claude.exe` smoke teszt OK (`mcp__mission_control__list_agents`). Ezt követően a felhasználó sikeresen létrehozta a 6 fős fejlesztői csapatot (`dev-lead` és alagentjei) a GUI-ban.*

---

## Jelenlegi állapot / környezet (2026-12-26)

- **Futó szolgáltatások és portok:**
  - `ClaudeMissionControl.exe` → `http://127.0.0.1:8787` (WMI-vel indítva, fut)
  - `claude-code-router` (CCR `v3.1.6`) → `127.0.0.1:3456` (core `3457`, web UI `3458`)
  - `cliproxyapi.exe` (`v8.1.38`) → `127.0.0.1:8317`
  - Claw3D (opcionális, ha aktív): `3000` (UI), `18789` (WS bridge)
- **Csatlakoztatott OAuth fiókok (`.auth/cliproxy/`):**
  - **2× Claude** (`acct-4d53c50b`, `acct-8fe3ff44`)
  - **0× Codex** (még nem csatlakoztatva)
- **Aktuális `data/routing_config.json`:**
  - `primary`: `openrouter,z-ai/glm-5.3:free`
  - `think`: `cliproxy,claude-opus-5-6`
  - `background`: `cerebras,qwen-3.8-27b`
  - `fallback1`: `groq,openai/gpt-oss-120b`
  - `fallback2`: `openrouter,google/gemma-4-31b-it:free`
  - `fallback3`: *(üres)*
  - `claude_app_mode`: `native`
- **Aktuális GUI agentek (`GET /api/agents` — 8 agent):**
  - `pm` (`Project Manager`, `Lead Orchestrator`, `parent=None`) → `cliproxy,acct-8fe3ff44/claude-sonnet-5-6` (FB1: `groq,openai/gpt-oss-120b`, FB2: `openrouter,google/gemma-4-31b-it:free`)
  - `orchestrator` (`Orchestrator`, `parent=pm`) → `openrouter,z-ai/glm-5.3:free` (FB2: `nvidia,z-ai/glm-5.3-flash`)
  - `dev-lead` (`Tech Lead`, `parent=pm`) → `cliproxy,claude-opus-5-6` (FB1: `cliproxy,claude-sonnet-5-6`, FB2: `nvidia,moonshotai/kimi-k3.1-pro`)
  - `dev-backend` (`parent=dev-lead`) → `cliproxy,claude-sonnet-5-6`
  - `dev-frontend` (`parent=dev-lead`) → `cliproxy,claude-sonnet-5-6`
  - `dev-reviewer` (`parent=dev-lead`) → `cliproxy,claude-opus-5-6`
  - `dev-tester` (`parent=dev-lead`) → `cliproxy,claude-haiku-5-5`
  - `dev-devops` (`parent=dev-lead`) → `cliproxy,claude-haiku-5-5`

---

## Ismert problémák / nyitott kérdések

1. **Globális és agent fallback finomhangolása:**
   - A `routing_config.json` jelenleg `openrouter,z-ai/glm-5.3:free` primary-t és `groq,openai/gpt-oss-120b` FB1-et használ (gyakori `429` és `413`).
   - A `dev-lead`, `dev-backend`, `dev-frontend` fallback listájában szerepel a `nvidia,moonshotai/kimi-k3.1-pro`, amely időnként beragad (hang).
2. **Régi mojibake buborékok a `data/mission_state.json`-ban:** A UTF-8 javítás előtti eltorzult üzenetek még benne vannak az előzményben.
3. **6 Codex fiók csatlakoztatása:** Még nem történt meg a `Beállítások → Accounts` (`device` mód) felületen.
4. **Hiányzó automatikus tesztek az új funkciókra:** A Beállítások API-k, árazás, `claude-app-mode`, `_stream_claude_once` API error kezelés, MCP eszközök és deduplikálás még nem szerepelnek a `tests/test_mission_control.py`-ban.
5. **Agent futás megszakítása GUI-ból:** Jelenleg nincs „Stop” gomb egy aktívan futó agent prompt leállításához.
6. **Polling a `/api/agents/<id>/wait` végpontban:** `0.25s`-os `sleep` ciklus helyett `threading.Condition` szebb és gyorsabb lenne.
## Kötelező GitHub bejelentkezés, naplózás, hibakódok (v1.1.0)

- Új: `github_auth.py` (device flow, `configs/github.json`), `applog.py` (`logs/`), `errorcodes.py`; hibamagyarázat a chatben; a jelentés bejelentkezve GitHub Issue-ként megy.
- Ellenőrizve: 19/19 teszt másolaton; a meglévő EXE elindul az új kóddal; bejelentkezési kapu, magyarázat és jelentő ablak böngészőben.
- **Teendő:** OAuth App `client_id` a `configs/github.json`-ba (addig nincs kötelező bejelentkezés); valódi bejelentkezés és Issue-küldés nincs kipróbálva. A sidecar naplókhoz EXE újraépítés kell.

