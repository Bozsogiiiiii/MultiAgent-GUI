# Claude Mission Control — Fejlesztési terv (Roadmap)

**Cél:** A **Claude Mission Control** stabil, moduláris, tesztelt és verziókezelt több-agent fejlesztői környezetté alakítása, amelyben több OAuth előfizetés és ingyenes/fizetős API szolgáltató megbízhatóan, költségtudatosan működik együtt — és más AI fejlesztőeszközökkel is zökkenőmentesen továbbfejleszthető.

A jelenlegi állapot a [PROGRESS.md](./PROGRESS.md)-ben, a technikai háttér a [TECHNICAL.md](./TECHNICAL.md)-ben található.

---

## Prioritásos Roadmap

| Prioritás | Feladat | Miért fontos | Érintett fájlok | Elfogadási feltétel |
|---|---|---|---|---|
| **P0** | **Összes eddigi munka git commitolása** | Csak 1 commit (`6a9da81`) van; adatvesztési kockázat és nehéz rollback. | Repó gyökere, `scripts/mission_mcp.py`, `docs/`, `AGENTS.md`, minden `M` / `??` fájl | `git status` tiszta (a `.gitignore`-olt titkok nélkül), értelmes commit üzenetekkel. |
| **P0** | **6 Codex fiók csatlakoztatása** | Több párhuzamos Codex kvóta és nagyobb pool. | `.auth/cliproxy/*` (runtime), `Beállítások → Accounts` | `device` móddal mind a 6 fiók megjelenik az `Accounts` listában és a `/api/settings/models-catalog`-ban. |
| **P0** | **Stabil alap/fallback routing beállítása** | Jelenleg `openrouter/z-ai/glm-5.3:free` (`429`), `groq/openai/gpt-oss-120b` (`413`) és `nvidia/moonshotai/kimi-k3.1-pro` (hang) szerepel aktív agenteknél. | `data/routing_config.json`, `Beállítások → Routing & Modellek`, agent `⚙ Modell` | Globális és `dev-*` fallbackek `cerebras,qwen-3.8-27b`, `gemini,gemini-3.5-flash-lite`, `nvidia,nvidia/nemotron-3.5-lightning-30b-a3b` vagy 2. Claude fiókra állítva; élő prompt hiba nélkül válaszol. |
| **P1** | **Egységtesztek az új funkciókra** | Jelenleg a 14 teszt csak a core funkciókat fedi le; refaktorálás előtt védőháló kell. | `tests/test_mission_control.py` (vagy új `tests/test_*.py`) | Tesztek: Beállítások API-k, `pricing`/`pricing_label`, `claude-app-mode` (temp könyvtárakkal), `_stream_claude_once` API error/`result` break (hamis CLI szkripttel), `mission_mcp.py` toolok, `/api/agents/*`, `_is_recent_duplicate_message`. |
| **P1** | **`server.py` (6327 sor) modularizálása** | Gyorsabb fejlesztés és könnyebb AI-asszisztált karbantartás. | `server.py` → `mc/state.py`, `mc/settings.py`, `mc/ccr.py`, `mc/usage.py`, `mc/claude_app_mode.py`, `mc/http_routes.py` | Viselkedés változatlan; a `create_server(...)` aláírás változatlan (`ClaudeMissionControl.exe` kompatibilitás); minden teszt zöld. |
| **P1** | **Régi mojibake üzenetek javítása** | A UTF-8 javítás előtti üzenetek `data/mission_state.json`-ban eltorzultak maradtak. | Egyedi egyszeri szkript (`scripts/repair_mojibake.py`) + `data/mission_state.json` mentéssel | `cp1250` → `utf-8` biztonságos visszakódolás, előtte `.bak` mentés, nincs dupla kódolás sérülés. |
| **P1** | **Agent-to-agent vizualizáció + `Stop` gomb** | Látszódjon a fában, ki kinek delegált MCP-vel, és egy futó prompt leállítható legyen. | `server.py`, `static/app.js`, `static/styles.css`, `static/index.html` | MCP delegálások élő élekkel/activity bejegyzéssel; `POST /api/agents/<id>/stop` és GUI gomb leállítja a `taskkill /T`-vel a futó CLI-t. |
| **P1** | **`/api/agents/<id>/wait` kiváltása `threading.Condition`-nel** | `0.25s`-os polling helyett azonnali ébredés és alacsonyabb CPU használat. | `server.py` | A `wait_for_agent_reply()` azonnal visszatér, amint az agent elhagyja a `Running` státuszt. |
| **P2** | **Opcionális helyi auth token REST/MCP-hez** | Védelem helyi folyamatok ellen, ha több eszköz/felhasználó fut. | `server.py`, `scripts/mission_mcp.py`, `hooks/mission_hook.py`, `static/app.js` | Opcionális bearer token `.env`-ből (`MISSION_CONTROL_TOKEN`). |
| **P2** | **Per-agent MCP tool allow-list** | Kisebb jogosultság elve: ne minden worker agent hívhassa a `deploy_team` vagy `configure_agent` toolt. | `server.py`, `scripts/mission_mcp.py` | Konfigurálható tool lista agentenként (`read-only` vs. `orchestrator`). |
| **P2** | **Codex / Gemini usage mérők pontossága** | Egységes és megbízható kvótabecslés minden OAuth szolgáltatóra. | `server.py` (`_fetch_*_usage`) | Pontos %-os vagy reset-idő kijelzés, ahol az upstream API támogatja. |
| **P2** | **Cross-platform (macOS / Linux) támogatás** | Ne csak Windows 11-en fusson. | `server.py`, `desktop_app.py`, `scripts/sync-ccr-config.py` | Útvonalak és folyamatkezelés platform-független absztrakcióval. |
| **P2** | **Teljes i18n (HU / EN) UI** | Jelenleg keveredik a magyar és angol felirat. | `static/app.js`, `static/index.html` | Nyelvválasztó a Beállításokban. |
| **P2** | **CI (GitHub Actions)** | Automatikus regresszió-ellenőrzés minden pushnál. | `.github/workflows/ci.yml` | `windows-latest` runner futtatja a `py_compile`, `node --check` és `python -m unittest tests/test_mission_control.py` teszteket. |

---

## Munkamódszer más AI fejlesztőeszközökhöz

1. **Induláskor mindig olvasd el** az [AGENTS.md](../AGENTS.md) és a [TECHNICAL.md](./TECHNICAL.md) fájlokat (rövid kontextus, hard szabályok, Windows buktatók).
2. **Kis, ellenőrzött lépések:** Egy feladatnál csak a szükséges fájlokat módosítsd; ne szerkeszd a `configs/ccr-config.json` fájlt, és tartsd meg a `/api/pool` 12 kulcsát.
3. **Tesztelés minden kódmódosítás után:**
   - `python -m py_compile server.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py`
   - `node --check static\app.js`
   - `ClaudeMissionControl.exe` leállítása → `python -m unittest tests/test_mission_control.py` → `ClaudeMissionControl.exe` újraindítása WMI-n keresztül.
4. **Titkok védelme:** Soha ne írj nyers API kulcsot, OAuth tokent vagy e-mail címet kódba, logba, tesztbe vagy markdown dokumentációba.
5. **Dokumentáció naprakészen tartása:** Minden lezárt feladat után frissítsd a [PROGRESS.md](./PROGRESS.md) changelogot és ha változott az architektúra/API, a [TECHNICAL.md](./TECHNICAL.md) / [DOCUMENTATION.md](./DOCUMENTATION.md) fájlokat is.
