# AGENTS.md — AI fejlesztői belépőpont

A **Claude Mission Control (Multi-AgentUI)** egy Windows 11-es, Python 3.12 stdlib alapú helyi több-agent vezérlőközpont (`http://127.0.0.1:8787`), amely a `claude-code-router` (CCR `:3456`), a `CLIProxyAPI` (`:8317`), a Claude Code CLI (`claude.exe`), 8 kétirányú hook, egy stdlib MCP koordinációs szerver (`scripts/mission_mcp.py`), valamint egy Edge WebView2 asztali alkalmazás (`ClaudeMissionControl.exe`) segítségével koordinál OAuth fiókokat és API szolgáltatókat.

## Olvasd el először

1. [docs/DOCUMENTATION.md](docs/DOCUMENTATION.md) — teljes felhasználói, üzemeltetési és REST API dokumentáció
2. [docs/TECHNICAL.md](docs/TECHNICAL.md) — architektúra, megoldások, kulcsfüggvények és Windows buktatók
3. [docs/PROGRESS.md](docs/PROGRESS.md) — mi készült el, jelenlegi futási állapot, ismert problémák
4. [docs/PLAN.md](docs/PLAN.md) — prioritásos roadmap (`P0 / P1 / P2`)

## Repó térkép

- `server.py` (6327 sor) — fő stdlib HTTP/SSE szerver, állapotkezelés, Beállítások, használatmérés, MCP kontextus, Claude alkalmazás mód váltó
- `desktop_app.py` (955 sor) — `pywebview` / Edge WebView2 wrapper (dinamikusan hívja `server.create_server(...)`-t)
- `static/` — `index.html`, `styles.css`, `app.js`, `office3d.js`, `office2d_embed.js`, `office.html/.js`, `icon.ico`
- `scripts/sync-ccr-config.py` — `.env` + `data/*` szinkronizálása a CCR `%APPDATA%\claude-code-router\config.sqlite`-ba
- `scripts/mission_mcp.py` — stdio JSON-RPC 2.0 MCP szerver (7 tool az élő GUI agentek koordinálására)
- `scripts/install-hooks.ps1`, `scripts/build-desktop-exe.ps1`, `scripts/claw3d_gateway_bridge.js` — segédszkriptek
- `hooks/mission_hook.py` — UTF-8 Claude Code hook bridge (fail-open, `MISSION_CONTROL_AGENT_ID` attribúció)
- `configs/` — `ccr-config.json` *(ne szerkeszd!)*, `claude-hooks.json`, `cliproxy-config.yaml`
- `tests/test_mission_control.py` — 14 integrációs és szintaxisteszt
- `start.ps1` / `start.bat`, `app.bat`, `login-oauth.ps1`, `modal_vllm.py` — indítók és kiegészítők
- Gitignored runtime: `.env`, `.auth/`, `bin/`, `data/`, `vendor/`, `build/`, `ClaudeMissionControl.exe`

## Hard szabályok

1. **Nincs titok és e-mail** kódban, logban, tesztben vagy dokumentációban (soha ne írj ki API kulcsot, OAuth tokent, `local-gateway` kulcsot vagy személyes címet; fiókokra csak prefixszel hivatkozz, pl. `acct-4d53c50b`).
2. **Ne szerkeszd a `configs/ccr-config.json` fájlt** (az egységtesztek ellenőrzik a szerkezetét).
3. **A `GET /api/pool` mindig pontosan a 12 kulcsot adja vissza** (`cliproxy`, `ccr`, `opencode_go`, `nvidia`, `github_models`, `cerebras`, `mistral`, `openrouter`, `groq`, `ai_studio`, `modal_vllm`, `claude_cli`).
4. **Szerver = kizárólag Python 3.12 stdlib.** Ne vegyél fel külső pip függőséget a `server.py`, `hooks/mission_hook.py` vagy `scripts/mission_mcp.py` fájlokba.
5. **UTF-8 mindenhol:** Minden `subprocess` `text=True` hívás kapjon `encoding="utf-8", errors="replace"` paramétert; stdio JSON-RPC / hook esetén `sys.stdin.buffer` / `sys.stdout.buffer`.
6. **Biztonságos DOM:** A `static/app.js`-ben minden dinamikus szöveget `document.createElement` / `textContent` segítségével állíts elő (ne használj nem megbízható `innerHTML`-t).
7. **Tartsd meg a `server.create_server(...)` aláírását** — a `ClaudeMissionControl.exe` dinamikusan betölti, így backend/UI módosítás után elég az újraindítás (nincs szükség PyInstaller rebuildre).
8. **Windows / PowerShell 5.1:** Nincs `&&` / `||` láncolás (használj `;` + `$LASTEXITCODE`). Tartós háttérfolyamatokat (`ClaudeMissionControl.exe`, `ccr start`) `Invoke-CimMethod -ClassName Win32_Process -MethodName Create` módon indíts, különben a shell job objectje leöli őket.
9. **CCR újraindítás:** A `ccr restart` nem létezik — mindig `ccr stop` majd `ccr start`.
10. **Tesztek előtt állítsd le a `ClaudeMissionControl.exe`-t**, mert a tesztkészlet ideiglenesen menti és törli a `data/mission_state.json` fájlt.

11. **Kiadás = verzióemelés:** az auto-frissítő (`updater.py`) a `main` ágon lévő `VERSION` fájlt figyeli. Felhasználóknak szánt változtatásnál emeld a verziót, különben nem terjed el. A `desktop_app.py` / ikon módosítása EXE újraépítést is jelent.

## Alapparancsok

```powershell
# Szintaxis ellenőrzés
python -m py_compile server.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py
node --check static\app.js

# Tesztelés (EXE leállítása után!)
python -m unittest tests/test_mission_control.py

# Tartós EXE indítás Windows-on
Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '"C:\Users\Bozsogany\Desktop\Multi-AgentUI\ClaudeMissionControl.exe"'; CurrentDirectory = 'C:\Users\Bozsogany\Desktop\Multi-AgentUI' }
```

## Feladat végén

Frissítsd a [docs/PROGRESS.md](docs/PROGRESS.md) fájlt (changelog + állapot) minden elvégzett módosítás után, hogy a következő AI eszköz pontosan tudja, hol tart a projekt.
