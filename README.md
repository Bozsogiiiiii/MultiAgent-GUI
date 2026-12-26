<div align="center">

<h1>Claude Mission Control</h1>
<p><strong>Windows 11 Multi-Agent Orchestration Hub &amp; Native Desktop App</strong></p>
<p>Egyesített, helyi vezérlőközpont több OAuth előfizetés, 16 API szolgáltató, kétirányú Claude Code hookok,<br/>élő MCP agent-to-agent koordináció és 3 azonnali vizualizációs mód kezelésére.</p>

<p>
  <img src="https://img.shields.io/badge/Windows-11-0078D6?style=for-the-badge&logo=windows11&logoColor=white" alt="Windows 11" />
  <img src="https://img.shields.io/badge/Python-3.12%20Stdlib-3776AB?style=for-the-badge&logo=python&logoColor=white" alt="Python 3.12 Stdlib" />
  <img src="https://img.shields.io/badge/Desktop-Edge%20WebView2-0A7E8C?style=for-the-badge&logo=microsoftedge&logoColor=white" alt="Edge WebView2" />
  <img src="https://img.shields.io/badge/Office%203D-Three.js-000000?style=for-the-badge&logo=threedotjs&logoColor=white" alt="Three.js Office 3D" />
  <img src="https://img.shields.io/badge/MCP-Stdio%20JSON--RPC-7C3AED?style=for-the-badge" alt="MCP Stdio" />
  <img src="https://img.shields.io/badge/Router-CCR%20%2B%20CLIProxyAPI-0F766E?style=for-the-badge" alt="CCR and CLIProxyAPI" />
  <img src="https://img.shields.io/badge/Tests-14%2F14%20OK-10B981?style=for-the-badge" alt="Tests 14/14 OK" />
</p>

<p>
  <a href="#-előnézet">Előnézet</a> ·
  <a href="#-fő-funkciók">Fő funkciók</a> ·
  <a href="#-architektúra">Architektúra</a> ·
  <a href="#-gyorsindítás">Gyorsindítás</a> ·
  <a href="#-modellek-és-árazás">Modellek &amp; Árazás</a> ·
  <a href="#-mcp-koordináció">MCP</a> ·
  <a href="#-dokumentáció">Dokumentáció</a>
</p>

</div>

---

## 📸 Előnézet

<p align="center">
  <img src="docs/screenshots/mission-control-normal.png" alt="Claude Mission Control — Normal Mode (Agent Hierarchiafa, Provider Pool, Live Chat)" width="100%" />
  <br/>
  <sub><b>Normal Mode:</b> SVG hierarchiafa, 12-kapszulás Provider Pool, élő MCP <code>deploy_team</code> beszélgetés és Activity Feed</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/office-2d.png" alt="Office 2D — Izometrikus Pixel Office" width="100%" />
      <br/>
      <sub><b>Office 2D (Pixel Office)</b> — Animált izometrikus iroda &amp; 12-LED Pool állvány</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/settings-accounts.png" alt="Beállítások — OAuth Fiókok és Kvótamérők" width="100%" />
      <br/>
      <sub><b>Beállítások — Accounts</b> — Több Claude/Codex OAuth fiók, 5h/7d kvótamérőkkel</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/settings-api.png" alt="Beállítások — API Szolgáltatók és Árazási Jelvények" width="100%" />
      <br/>
      <sub><b>Beállítások — API &amp; Árazás</b> — <i>Ingyenes / Fizetős</i> jelvények &amp; élő keretek</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/screenshots/settings-routing.png" alt="Beállítások — Routing, Fallback és Claude Mód" width="100%" />
      <br/>
      <sub><b>Routing &amp; Modellek</b> — <i>Eredeti Claude ↔ CCR 3P</i> váltó &amp; 3 szintű fallback</sub>
    </td>
  </tr>
</table>

---

## ✨ Fő funkciók

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🖥️ 3 Azonnali Vizualizációs Mód</h3>
      Válts késleltetés nélkül a <b>Normal Mode</b> (SVG hierarchiafa), az offline <b>Office 3D</b> (Three.js fejlesztői HQ) és az <b>Office 2D</b> (izometrikus pixel-art iroda) között — plusz beágyazott <b>Agent Designer</b> és egykattintásos csapat-telepítő presetek.
    </td>
    <td width="50%" valign="top">
      <h3>🔐 Multi-Account OAuth Pool</h3>
      Kezelj tetszőleges számú OAuth fiókot (<b>9 szolgáltatótípus</b>: Claude, Codex, Google Ultra, Antigravity, xAI, Copilot, Kimi, Devin, Meta). Per-fiók <code>prefix</code> (pinned routing) és Round-Robin pool egyszerre támogatott, inkognitó és Device Code belépéssel.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>💰 16 API Szolgáltató + Árazási Jelvények</h3>
      Beépített és egyéni OpenAI-kompatibilis API szolgáltatók <code>.env</code> perzisztenciával, élő <b>kvótamérő folyamatjelző sávokkal</b> (<code>120s</code> cache) és színes <b>Ingyenes / Fizetős / Egyéni</b> jelölésekkel minden kártyán és modellválasztóban.
    </td>
    <td width="50%" valign="top">
      <h3>🔀 3 Szintű Fallback + Natív Claude Váltó</h3>
      Per-agent <b>Primary → FB1 → FB2 → FB3</b> fallback lánc automatikus timeout/hiba továbbítással. Egykattintásos <b>Eredeti Claude ↔ CCR 3P Gateway</b> módváltó, hogy a rendes Claude Desktop és CLI mindig visszakaphassa a beépített modelljeit.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🤖 Natív MCP Agent-to-Agent Koordináció</h3>
      A Mission Controlban futó összes élő agent látja a teljes GUI roster listát, és a stdlib <b><code>mission_control</code> MCP szerveren</b> (7 tool) keresztül képes új agentet/csapatot létrehozni, modellt állítani és feladatot delegálni.
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Kétirányú Claude Code Hookok</h3>
      Mind a <b>8 Claude Code esemény</b> UTF-8 fail-open hídon keresztül érkezik a felületre — élő <code>PermissionRequest</code> <b>Approve / Deny</b> jóváhagyó sávval, streamelt <code>stream-json</code> chattel és <code>MISSION_CONTROL_AGENT_ID</code> attribúcióval.
    </td>
  </tr>
</table>

---

## 🏗️ Architektúra

```mermaid
flowchart LR
    UI["Böngésző / Edge WebView2 (ClaudeMissionControl.exe)"] -->|"HTTP REST + SSE :8787"| MC["Mission Control (server.py)"]
    MC -->|"claude.exe -p (stream-json)"| CLI["Claude Code CLI"]
    CLI -->|"stdio JSON-RPC 2.0 (UTF-8)"| MCP["mission_mcp.py (MCP)"]
    MCP -->|"REST :8787"| MC
    CLI -->|"stdin/stdout JSON (UTF-8)"| HOOK["mission_hook.py (8 hook)"]
    HOOK -->|"POST /api/hook"| MC
    CLI -->|"ANTHROPIC_BASE_URL :3456"| CCR["CCR v3.1.6 (:3456)"]
    CCR -->|"OAuth pool / prefix :8317"| CP["CLIProxyAPI v8.1.38 (:8317)"]
    CCR -->|"HTTPS API"| APIS["16 API szolgáltató"]
    DESK["Claude Desktop (MSIX)"] -.->|"Native mód"| ANTH["Anthropic Cloud"]
    DESK -.->|"CCR 3P mód"| CCR
```

| Réteg | Komponens | Port / Fájl |
|---|---|---|
| **Asztali alkalmazás** | `ClaudeMissionControl.exe` (pywebview + Edge WebView2) | `desktop_app.py`, `app.bat` |
| **Fő szerver & UI** | Python 3.12 stdlib HTTP/SSE + Vanilla JS/HTML/CSS | `http://127.0.0.1:8787` (`server.py`, `static/`) |
| **Router (CCR)** | `@musistudio/claude-code-router` `v3.1.6` | `3456` (core `3457`, web UI `3458`) |
| **OAuth Proxy** | `bin/cliproxyapi.exe` `v8.1.38` | `8317` (`configs/cliproxy-config.yaml`) |
| **MCP Koordináció** | Stdlib stdio JSON-RPC 2.0 szerver (7 tool) | `scripts/mission_mcp.py` |
| **Hook Bridge** | 8 kétirányú Claude Code hook (fail-open UTF-8) | `hooks/mission_hook.py`, `configs/claude-hooks.json` |
| **GPU Fallback** | Opcionális Modal szerverless vLLM | `modal_vllm.py` |

---

## 🚀 Gyorsindítás

### 1. Környezeti változók (`.env`)

Másold a `.env.example` fájlt `.env` névre, és add meg a használt API kulcsaidat (üresen is hagyhatók — később a GUI **Beállítások → API** füléről is bármikor felvehetők):

```powershell
Copy-Item .env.example .env
```

### 2. Indítás

| Mód | Parancs / Fájl | Leírás |
|---|---|---|
| **Asztali EXE** | `ClaudeMissionControl.exe` | Natív Edge WebView2 ablak, automatikus szolgáltatáskezeléssel. |
| **Python launcher** | `app.bat` vagy `python desktop_app.py` | Kapcsolók: `--port <N>`, `--no-router`, `--no-claw3d`, `--smoke-test`. |
| **Böngészős indítás** | `start.bat` vagy `.\start.ps1` | CLIProxyAPI + CCR szinkron + Mission Control szerver + böngésző. |

```powershell
# Példa kapcsolók a PowerShell indítóhoz
.\start.ps1 -NoBrowser       # Böngésző automatikus megnyitása nélkül
.\start.ps1 -NoRouter        # CLIProxyAPI és CCR kihagyása
.\start.ps1 -InstallHooks    # Hookok telepítése ~/.claude/settings.json-ba
.\start.ps1 -Port 8787       # Egyéni port
```

### 3. Hookok telepítése és OAuth fiókok

```powershell
.\scripts\install-hooks.ps1 -DryRun   # Előnézet módosítás nélkül
.\scripts\install-hooks.ps1           # 8 kétirányú hook telepítése
.\login-oauth.ps1                     # Opcionális konzolos OAuth beléptető (vagy GUI -> Beállítások -> Accounts)
```

<details>
<summary><strong>🛠️ Asztali EXE újrafordítása, tesztelés és billentyűparancsok</strong></summary>

<br/>

**EXE build & smoke teszt:**
```powershell
.\scripts\build-desktop-exe.ps1
.\ClaudeMissionControl.exe --smoke-test --no-router --port 8798
```

**Szintaxis-ellenőrzés és tesztek** *(előtte állítsd le a futó `ClaudeMissionControl.exe`-t)*:
```powershell
python -m py_compile server.py hooks\mission_hook.py scripts\sync-ccr-config.py scripts\mission_mcp.py
node --check static\app.js
python -m unittest tests/test_mission_control.py
```

**Billentyűparancsok:**
- <kbd>Ctrl</kbd> + <kbd>1</kbd> / <kbd>Ctrl</kbd> + <kbd>2</kbd> — Váltás `Mission Control` és `Agent Designer` között
- <kbd>Alt</kbd> + <kbd>1</kbd> / <kbd>Alt</kbd> + <kbd>2</kbd> / <kbd>Alt</kbd> + <kbd>3</kbd> — `Normal Mode` / `Office 3D` / `Office 2D`
- <kbd>Esc</kbd> — Modális ablakok és menük bezárása

</details>

---

## 💎 Modellek és árazás

Minden API szolgáltató és modellválasztó egyértelmű árazási jelvénnyel jelenik meg (`:free` végződésű modellek automatikusan **Ingyenes** besorolást kapnak).

<details>
<summary><strong>📋 Mind a 16 támogatott API szolgáltató megtekintése</strong></summary>

<br/>

| Szolgáltató | Árazás | Szolgáltató | Árazás |
|---|---|---|---|
| **Cerebras** | 🟢 Ingyenes | **DeepSeek API** | 🟠 Fizetős |
| **Google AI Studio (Gemini)** | 🟢 Ingyenes | **OpenAI API (GPT)** | 🟠 Fizetős |
| **Groq** | 🟢 Ingyenes | **Anthropic API (Claude)** | 🟠 Fizetős |
| **NVIDIA NIM** | 🟢 Ingyenes | **Grok / xAI API** | 🟠 Fizetős |
| **GitHub Models** | 🟢 Ingyenes | **Together AI** | 🟠 Fizetős |
| **OpenRouter** | 🔵 Ingyenes (`:free`) / Fizetős | **Fireworks AI** | 🟠 Fizetős |
| **Modal vLLM** | 🔵 Saját / Fizetős | **OpenCode Go** | 🟠 Fizetős |
| **Egyéni (OpenAI-kompatibilis)** | ⚪ Egyéni | **Mistral AI** | 🟠 Fizetős |

</details>

---

## 🤖 MCP Koordináció

A `scripts/mission_mcp.py` (tiszta Python 3.12 stdlib) az alábbi **7 toolt** adja minden GUI-ból indított agent kezébe:

| Tool | Feladat |
|---|---|
| `list_agents` | A GUI összes aktív agentjének listázása (státusz, szerep, modell, utolsó válasz) |
| `read_agent_messages` | Másik GUI agent chat előzményeinek olvasása |
| `spawn_agent` | Új agent kártya létrehozása a GUI hierarchiafában (opcionális `initial_prompt`) |
| `deploy_team` | Teljes subagent harness / csapat telepítése egyetlen hívással |
| `send_message_to_agent` | Feladat küldése másik agentnek (opcionális válaszvárással) |
| `configure_agent` | Agent nevének, szerepének, elsődleges modelljének és 3 fallbackjének módosítása |
| `list_available_models` | Elérhető OAuth fiókok, poolok és API modellek listája árazással |

---

## 📚 Dokumentáció

| Fájl | Tartalom |
|---|---|
| **[AGENTS.md](AGENTS.md)** | Rövid belépőpont és kötelező szabályok AI fejlesztőeszközöknek |
| **[docs/DOCUMENTATION.md](docs/DOCUMENTATION.md)** | Teljes felhasználói, üzemeltetési és REST/SSE API referencia |
| **[docs/TECHNICAL.md](docs/TECHNICAL.md)** | Architektúra, megoldott problémák, kulcsfüggvények és Windows buktatók |
| **[docs/PROGRESS.md](docs/PROGRESS.md)** | Elkészült funkciók, changelog és jelenlegi futási állapot |
| **[docs/PLAN.md](docs/PLAN.md)** | Prioritásos fejlesztési roadmap (`P0 / P1 / P2`) |

---

<div align="center">
  <sub>Python 3.12 stdlib · Windows 11 · Privát fejlesztői projekt · Titkok és tokenek szigorúan <code>.gitignore</code>-ban</sub>
</div>
