# Agentorium user guide

Agentorium is a control center for running a team of Claude Code agents on your own Windows 11 PC. You connect your subscriptions and API keys once, then create agents, give them tasks, watch them work, and approve or deny what they want to do.

This guide is for people who use the app. If you want to know how it works inside, call its API or change the code, read the [technical documentation](TECHNICAL.md).

![The dashboard: agent tree on the left, live chat and activity on the right](screenshots/dashboard.png)

## 1. Before you start

You need:

| Requirement | Why |
|---|---|
| Windows 11, 64-bit | The app is built and tested for it. |
| Python 3.12 or newer, on `PATH` | Runs the app from source. |
| An internet connection | Agents talk to AI models online. |
| At least one AI account or API key | A Claude, ChatGPT or Google subscription, or a key from a provider such as Groq or OpenRouter. |

Everything else (Git, Node.js, Claude Code, the model router and the account proxy) can be installed by the setup wizard. The wizard uses `winget`, which is part of Windows 11.

> **Cost:** Agentorium itself is free, but the models may not be. Requests to a paid API key are billed by that provider, and subscription accounts have their own limits.

## 2. Install and start

Download the project and start it:

```powershell
git clone https://github.com/Bozsogiiiiii/MultiAgent-GUI.git
cd MultiAgent-GUI
.\start.bat
```

Your browser opens at `http://127.0.0.1:8787`. The address works only on your own computer.

There are three ways to start the app:

| Start with | What you get |
|---|---|
| `start.bat` | The app in your browser. The simplest choice. |
| `app.bat` | The app in its own window. Needs `pip install pywebview` once. |
| `Agentorium.exe` | The app in its own window, as one file. You [build it yourself](TECHNICAL.md#102-building-the-desktop-app); it is not part of the download. |

### 2.1 The setup wizard

On the first start, a six-step wizard opens:

1. **Welcome.** Choose your language.
2. **GitHub sign-in.** Needed for updates and error reports. The app shows a code; enter it on the GitHub page.
3. **Required programs.** Programs you already have are ticked. Press **Install missing programs** for the rest. Windows may ask for permission.
4. **Connect a model account.** Sign in with a subscription or enter an API key. You need at least one.
5. **Project folder.** The folder your agents will work in.
6. **Done.**

![Step 3 of the setup wizard lists the required programs](screenshots/setup-wizard.png)

You can run the wizard again at any time from **Settings → Updates & GitHub → Setup wizard**.

## 3. Your first task

1. Check the folder in the top left corner. If it is not the project you want, type the path and press **Set project**.
2. Find the **Project Manager** card. This agent always exists.
3. Write a task in the field on the card, for example *“Read the README and tell me what this project does.”*
4. Press **Send**. The status changes to **Running**, and the answer appears in the chat on the right.
5. If a red bar appears, the agent is asking for permission. Read what it wants to do, then press **Approve** or **Deny**.

To end a task early, press **Stop**, which replaces **Send** while an agent is working. Changes the agent has already made to your files stay.

> **Tip:** **Start demo swarm** shows simulated agents at work. It uses no account and costs nothing.

## 4. The dashboard

### 4.1 Top bar

| Item | What it does |
|---|---|
| **Dashboard / Agent Designer** | Switches between the two main tabs. |
| Language | English, Magyar, Deutsch, Español or Français. |
| **Settings** | Accounts, API keys, models and updates. |
| **Set project** | Changes the folder the agents work in. |
| **New agent** | Creates an agent. |
| **Clear session** | Removes all agents, permission requests and activity, after asking you. |
| Provider pool | Shows which services are ready. Press **+9 more** to see all of them. |

> **Before you press Clear session,** stop agents that are still running. Clearing the list does not reliably end their work in the background.

### 4.2 Agent status

| Status | Meaning |
|---|---|
| **Waiting** | Ready for a task. |
| **Running** | Working on a task. |
| **Blocked** | Waiting for your permission. |
| **Completed** | A subagent has finished. |

### 4.3 Views

- **Loom** is the default for new installations. Your saved view takes precedence. Select an agent by name or from the list to follow its route and open chat. **Filter activity** limits the log to that agent. Use **Reduce motion**, **Low detail**, or **Reset camera** (Escape) as needed. If WebGL fails, the dashboard shows Normal without changing your preference.
- The permission strip shows one request at a time. Both decisions pause for 600 ms after a change. Scroll to the end of long commands before approving. Bracketed Unicode codes flag hidden characters.

- **Normal** shows the agents as a tree, with a message field on every card.
- **Office 3D** shows them in a 3D office. Drag to turn the camera, scroll to zoom.
- **Office 2D** shows a pixel-art office. Click a desk to talk to that agent.
- **Views** holds five more ways to watch the same agents. Pick one at the top; the app remembers it.
  - **Bridge** is an overview with a card for every agent and the latest activity.
  - **Radial** places the agents on rings around the project.
  - **Designer** shows the team as a layered graph. It also has team templates and drafts that you can save, import and export. A draft creates real agents only after you press **Create team** and confirm.
  - **Hierarchy** shows who started whom, with chat, files and model in side panels.
  - **Office** draws a desk for every agent.

In **Views** you can choose one of six themes and open **Settings** to change sizes, layout and colours. These choices affect only the views. Approving and denying still happens in the permission strip.

The views show only what was measured. Tokens, context, cost, progress and changed files come from what Claude Code reports. Where nothing was reported you see **—**.

![Office 2D: each agent has a desk](screenshots/office-2d.png)

### 4.4 Right-hand panel

The upper part is the chat with the selected agent. The lower part shows **Live activity** (everything that has happened, newest first), **Git worktrees** (separate working copies of your project), or both.

### 4.5 Keyboard shortcuts

| Keys | Action |
|---|---|
| `Ctrl+1` / `Ctrl+2` | Dashboard / Agent Designer |
| `Alt+1` / `Alt+2` / `Alt+3` / `Alt+4` / `Alt+5` | Normal / Office 3D / Office 2D / Loom / Views |
| `Enter` | Send the message |
| `Esc` | Close the open window |

## 5. Working with several agents

### 5.1 Create an agent

Press **New agent** and fill in:

- **Name and role**, for example “Tester” and “Writes and runs tests”. The role tells the agent what it is responsible for.
- **Parent agent**, which decides where it appears in the tree.
- **Primary model** and up to three **fallback models**. See [Models and fallbacks](#7-models-and-fallbacks).

### 5.2 Create a whole team

The **Agent Designer** tab has team presets that create several agents at once. The visual designer on the same tab is an optional extra; without it, you see a placeholder page and the presets still work.

You can also just ask the Project Manager: *“Create a team of three: a tech lead, a frontend developer and a tester. Choose suitable models.”*

### 5.3 Let agents work together

Agents can see each other, read each other's messages and hand over tasks. For example:

- *“Which agents are here, and what are they doing?”*
- *“Ask the Backend Engineer for its plan and summarize it.”*
- *“Send the finished code to the Tester and wait for the result.”*

Stopping an agent does not stop other agents it has given work to. Stop those on their own cards.

### 5.4 Permissions

When an agent wants to do something that needs approval, such as running a command or changing a file, it waits and the red bar shows the details. If you do not recognize the command, deny it and ask the agent to explain.

Permission requests reach the app through Claude Code hooks. If they never appear, install the hooks once:

```powershell
.\scripts\install-hooks.ps1
```

This makes a backup of your Claude Code settings first. Add `-DryRun` to see the changes without making them, or `-Uninstall` to remove the hooks.

## 6. Accounts and API keys

### 6.1 Subscription accounts

Open **Settings → Accounts** and press **+ New account**. You can connect Claude, Codex (ChatGPT), Google Ultra, Antigravity, xAI, Copilot, Kimi, Devin and Meta accounts, and more than one of each.

![The Accounts tab with usage meters for each account](screenshots/settings-accounts.png)

Choose how to sign in:

| Method | When to use it |
|---|---|
| Browser | Your first account of a kind. |
| No browser (link) | A second account of the same kind. Open the link in a **private window**; otherwise the browser signs in to the first account again. |
| Device code | Several Codex accounts. |

The bars show how much of each limit is left. Press **Refresh quotas** to update them; otherwise they can be up to two minutes old.

> **Check the terms:** whether you may use a subscription through other tools, or use several accounts together, is up to each provider.

### 6.2 API keys

Open **Settings → API** and press **+ Add**. Choose a provider, paste the key and save.

![The API tab with price labels and usage](screenshots/settings-api.png)

| Label | Providers |
|---|---|
| **Free** | Cerebras, Google AI Studio (Gemini), Groq, NVIDIA NIM, GitHub Models |
| **Free / paid** | OpenRouter (models ending in `:free` are free), Modal vLLM (your own server) |
| **Paid** | OpenCode Go, Mistral AI, DeepSeek, OpenAI, Anthropic, xAI, Together AI, Fireworks AI |
| **Custom** | Any other service that is compatible with the OpenAI API |

The labels are a guide, not a price list. Providers can change their prices and free limits at any time.

Keys are stored in the `.env` file on your computer. The app shows them only in masked form. If you change a provider's address to a different host, you must enter the key again.

## 7. Models and fallbacks

Every agent has a **primary model** and up to three **fallbacks**. If the primary model fails before the agent has done anything, the app tries the next one automatically and tells you in the chat.

If the agent has already used a tool, the app does **not** switch. Repeating the task could, for example, run the same command twice. In that case, check what was done and send a new message.

Set models in two places:

- **For one agent:** press **Model** on its card.
- **For the Project Manager and as the general default:** **Settings → Routing & models**, then **Save & apply to CCR**.

![Routing and models: primary, thinking, background and fallback models](screenshots/settings-routing.png)

**How to choose:** use your strongest model as primary, and put a different *provider* or a second *account* in the first fallback. A fallback from the same account hits the same limit.

### 7.1 Claude app mode

The same tab decides which models your normal Claude Desktop app and `claude` command show:

- **Original Claude**: Anthropic's built-in models. Agentorium still uses all your accounts.
- **CCR 3P Gateway**: all models connected in Agentorium.

After changing it, close Claude Desktop completely, including the tray icon, and open it again.

## 8. Updates

The app looks for a new version at every start and then every 6 hours. By default it downloads, installs and restarts by itself, but waits while an agent is working. Change this in **Settings → Updates & GitHub**.

![Update settings](screenshots/settings-updates.png)

Your keys, accounts, agents and settings are kept. If you use a Git clone and have changed files in it, the app does not update; it leaves your changes alone.

## 9. Privacy and safety

- **Everything runs on your computer.** The app cannot be opened from other devices.
- **Your prompts go to the model provider you choose.** So do the files that an agent reads for the task.
- **GitHub sign-in** asks for the `public_repo` permission, which allows writing to your public repositories. The app uses it to get updates and send error reports. The sign-in is stored encrypted on your computer.
- **Error reports are never sent automatically.** You press **Report error**, read the text, and send it. With GitHub sign-in the report becomes a **public issue under your GitHub name**. Keys, e-mail addresses and user names are removed automatically, but not always perfectly, so read it first.
- **Be careful with projects you do not trust.** Text in their files can try to give instructions to your agents.

Never share the `.env` file or the `.auth` folder. They hold your keys and sign-ins.

## 10. Troubleshooting

| Problem | What to do |
|---|---|
| The page does not open | Check that the `start.bat` window is still open. If port `8787` is in use, close the other copy of the app. |
| `app.bat` closes immediately | Run `pip install pywebview`, or use `start.bat`. |
| An agent does not answer | Look at the last chat message. Press **Stop**, choose another model and try again. |
| Error `429` | The model's limit has been reached. Wait, or add a fallback from another provider. |
| Error `413` | The request is too large for this model, which is common with free Groq models. Choose a model with a larger limit. |
| Error `401` or `403` | The key or sign-in is not valid. Enter it again in Settings. |
| Error `402` | The provider needs a payment or credit. |
| “No answer in time” | Press **Sync CCR** in Settings. If that does not help, run `ccr stop`, then `ccr start`. |
| A second account replaced the first | Sign in again with the link method, in a private window. |
| Claude Desktop does not show its own models | **Settings → Routing & models → Original Claude**, then restart Claude Desktop completely. |
| Permission requests do not appear | Install the hooks, see [Permissions](#54-permissions). |
| The desktop icon still says “Claude Mission Control” | That was the app's old name. Delete the old shortcut and `ClaudeMissionControl.exe`, then make a shortcut to `Agentorium.exe`. |

If nothing helps, open **Settings → Updates & GitHub → Open log folder**. The file `agentorium.log` shows what happened. You can also press **Report error** next to an error message.

## 11. Glossary

| Term | Meaning |
|---|---|
| Agent | One Claude Code session with its own name, role, model and chat. |
| CCR | Claude Code Router, the local program that sends each request to the chosen model. |
| CLIProxyAPI | The local program that lets the router use your subscription accounts. |
| Fallback | A model that is tried when the one before it fails. |
| Hook | A Claude Code feature that tells Agentorium what an agent is doing. |
| MCP | The protocol agents use to reach Agentorium's tools and each other. |
| Pool | Several accounts of the same kind used in turn. |
| Worktree | A separate working copy of a Git project, so agents do not overwrite each other's files. |
