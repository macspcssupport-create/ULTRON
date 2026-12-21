# ULTRON

> [!TIP]
> **Want to use ULTRON? [Download ULTRON-v10.14.1-github.zip](https://github.com/macspcssupport-create/ULTRON/releases/download/v10.14.1/ULTRON-v10.14.1-github.zip) (one click).**
>
> This link downloads the ready-to-use ZIP at once; you do not need a GitHub account. You can also open [Releases](https://github.com/macspcssupport-create/ULTRON/releases/latest) and click `ULTRON-v10.14.1-github.zip` under **Assets**. The files listed above this text are the source code; you do not need to download them one by one.

ULTRON is a personal AI assistant that runs on your own Windows PC. It has its own window, memory and tools, and it is powered by Claude through the Claude Agent SDK. You can talk to it, give it files or a task, and let it work with your files, the shell, the web, Ultron's own browser, and your mouse, keyboard and screen.

This repository is the clean public copy of **v10.14.1**. It contains no chat history, settings, API keys, cookies or personal files. The first run starts with an empty data folder.

> ULTRON can run commands and change files on your PC. Read [Safety](#safety) and [Data, privacy and uninstall](#data-privacy-and-uninstall) before you use it.

## Features

- **Chat and two brains:** talk to Claude (Auto picks Haiku, Sonnet or Opus by the job; or pin a model), or use a free local model through [Ollama](https://ollama.com). When you pick **Local (Ollama)** in the Brain menu, ULTRON first scans this PC and shows the model recommended for it. You can install that model with one click, pick a model, and then switch. The local brain can take over your mouse, keyboard and screen too when **Let the local brain use tools** is on (the default). Voice input, spoken replies and a wake word are built in.
- **Tools on your PC:** read, write and edit files; run PowerShell, Bash and Python; use Ultron's own private Edge browser; open websites in your own browser (default, Chrome, Edge and more) and open apps or files with the `open` tool; control the real mouse, keyboard and screen; use Windows Sandbox for risky jobs. The free local (Ollama) brain can take over the mouse, keyboard and screen in the same way when its tools are on (the default).
- **Minimize strip:** click the minimize-to-strip button in the top bar or press `Ctrl+M`. The ULTRON window becomes a small obsidian slip stuck to the top edge of the screen: 56px tall, flat on top, smooth rounded lower corners, no frame and no white outlines. Type a request in the strip (or use its mic). It looks at your screen only when the request needs it: screen questions and actions on your PC (like "what is on my screen?", "click the blue button", "where is the download button?") get a fresh screenshot, while writing, plain questions, chat-only requests, and opening an app or web address do not. The strip says when it is looking. When the reply is ready it drops down as a readable sheet with formatted text and code; click the small chevron in the strip (points up) to put the answer away, and click it again (points down) to bring it back without sending anything. **Allow** / **Deny** buttons appear in the strip when a command that cannot be undone needs your OK. Press `Ctrl+M` or the restore button to bring back the full window. The minimize strip needs Windows; on macOS and Linux the strip button says so and the window stays open.
- **Memory and search:** long-term memory, learned skills, a Mind map of chats and notes, full-text search inside past messages, and "Fresh start" for long chats.
- **Pictures and video:** make pictures or find photos, keep them in a Pictures tab with favorites and search, and edit video with ffmpeg.
- **Chat tools:** pin and rename chats, copy a chat as Markdown, or save it as a `.md` file.
- **Automation:** scheduled tasks, folder watchers, reminders, projects, and an inbox for questions.
- **Control of cost and access:** Auto brain, a daily spending limit, a Saver that switches to Haiku after a set amount, chat digests, and a safety check before commands that cannot be undone.
- **Self-upgrade:** ULTRON can edit a staging copy of its own app and run the checks. With **Let me review upgrades first** on in Settings, a finished upgrade waits for you to click Apply; with it off (the default), an upgrade that passes the checks goes live and ULTRON restarts.

## Requirements

- **Windows 10 or 11** (main platform).
- **Internet access** for Claude and web tools.
- **An Anthropic Console account with credits** (https://platform.claude.com). This is separate from a Claude app subscription; usage is billed to the Console account. You can also paste an API key in Settings.
- **Node.js 20 or newer** for a manual install. The Windows installer can install Node.js, Git and ffmpeg for you with `winget`.
- **Smart App Control off (Windows 11 only):** if Windows 11 Smart App Control blocks `INSTALL ULTRON.bat`, turn it off as shown in Step 2. Windows 10 does not have this feature.
- Optional: **Ollama** for the free local brain ([download](https://ollama.com/download)), **Microsoft Edge** for Ultron's browser, **ffmpeg** for video editing, and **Windows Sandbox** (Pro, Enterprise or Education with virtualization) for throwaway test runs.

macOS and Linux have start scripts for development and the demo. Windows-only features (screen and mouse control, the minimize strip, PowerShell helpers, Windows Sandbox, autostart) need Windows.

## Setup step by step (Windows)

Follow these steps in order. Steps 1 to 4 take about 5 to 10 minutes. Step 5 is optional.

### Step 1: Unzip the folder

1. Download the ready-to-use ZIP with one click: [ULTRON-v10.14.1-github.zip](https://github.com/macspcssupport-create/ULTRON/releases/download/v10.14.1/ULTRON-v10.14.1-github.zip). It is also on the [Releases](https://github.com/macspcssupport-create/ULTRON/releases/latest) page under **Assets**.
2. Right-click the downloaded `ULTRON-v10.14.1-github.zip` file and click **Extract All…**.
3. Pick a folder that can stay in place, for example `Documents`, and click **Extract**. The ZIP holds one folder, `ULTRON-v10.14.1-github`. Windows can put a second folder with the same name inside it; open folders until you see `INSTALL ULTRON.bat`.
4. Open the `ULTRON-v10.14.1-github` folder (the one that holds `INSTALL ULTRON.bat`) and check that it holds `INSTALL ULTRON.bat`, `START ULTRON.bat` and the `app` folder. Do not start ULTRON from inside the ZIP.

Keep the folder where it is after setup: the **ULTRON** shortcuts point to it. If you move the folder later, run `INSTALL ULTRON.bat` again.

If you prefer the source code, click **Code** → **Download ZIP**, or clone the repository. Setup is the same.

### Step 2: Turn off Smart App Control (Windows 11 only, if it blocks the installer)

**Smart App Control** is a Windows 11 security feature. It blocks apps and downloaded script files (such as `.bat` files) that Windows does not recognize or that have no trusted signature. It has no **Run anyway** button, so `INSTALL ULTRON.bat` cannot start while Smart App Control blocks it. ULTRON's scripts are not signed by a known publisher, so some PCs block them.

Turn it off for the install:

1. Open the Start menu, type `Windows Security`, and open the **Windows Security** app.
2. Click **App & browser control**.
3. Under **Smart App Control**, click **Smart App Control settings**.
4. Select **Off**, then confirm. Click **Yes** if Windows asks for administrator permission.
5. Run `INSTALL ULTRON.bat` (Step 3).

Notes:

- Windows 10 does not have Smart App Control. Skip this step on Windows 10.
- Smart App Control also checks program files that ULTRON starts, so ULTRON may need it to stay **Off** while it runs.
- After setup you can try to turn Smart App Control on again from the same page (newer Windows updates allow this). Some PCs can only get it back with a reset or a new Windows install. If it blocks ULTRON again, set it back to **Off**.
- Smart App Control is an extra check; it does not replace your antivirus. Keep Microsoft Defender or your antivirus on.
- With Smart App Control off, unsigned apps can run on your PC. Run ULTRON only from a copy you trust, and read [Safety](#safety) first.

### Step 3: Run the installer

1. Open the extracted folder and double-click **`INSTALL ULTRON.bat`**.
2. If Windows shows "Windows protected your PC" (a SmartScreen warning), click **More info**, then **Run anyway**. Click **Yes** if Windows asks to allow the app to make changes.
3. A window titled **ULTRON installer** opens and does the work:
   - It checks for **Node.js 20 or newer** and installs the Node.js LTS with `winget` (Windows' package installer) if Node.js is missing or older than 20.
   - It checks for **Git** (gives ULTRON a Bash shell) and **ffmpeg** (for video editing) and installs them with `winget` if they are missing and `winget` is available.
   - On Windows Pro, Enterprise or Education, if Windows Sandbox is not on yet, it asks `Turn on Windows Sandbox for Ultron? ... (y/N)`. Type `y` to turn it on (needs administrator permission and a restart) or press Enter to skip. Windows Home does not include Sandbox; everything else still works.
   - It downloads ULTRON's engine with `npm install` (about 300 MB, a few minutes) and clears the "from the internet" mark from the files.
   - It adds **ULTRON** shortcuts to your Desktop and Start menu, then starts ULTRON.
4. If the installer stops with a red message: read it, fix the cause it names, and double-click `INSTALL ULTRON.bat` again. Running it more than once is safe. If it opens the Node.js download page, install the LTS version from https://nodejs.org/en/download, then run the installer again.
5. Wait for the ULTRON window to open. The first start shows a short start-up screen with this PC's specs, then the chat window.

### Step 4: Sign in to Claude

1. In the ULTRON window, click **Sign in** (or open **Settings**).
2. Best: click **Sign in with Anthropic Console**. A browser tab opens; sign in (or create the account) and approve. Nothing to copy or paste.
3. Or: create an API key at https://platform.claude.com/keys/api-keys and paste it under **Settings > Or paste an API key**.
4. The Console account needs credits. This is separate from a Claude app subscription; ULTRON's usage is billed to the Console account.

Open ULTRON any time with the **ULTRON** icon on your Desktop or in the Start menu.

### Step 5 (optional): Free local brain with Ollama

Ollama runs AI models on your own PC. Replies from the local brain cost nothing and stay on this PC. Claude is still the main brain; this is a free extra, for when credits run out.

1. **Install Ollama.** Go to https://ollama.com/download, download the Windows installer, run it, and let it start. Ollama then sits in the system tray, by the clock. If Windows asks to allow it, click **Yes**.
2. **Open the Brain menu in ULTRON** (top bar) and choose **Local (Ollama)**.
3. **Read the scan.** Before ULTRON switches to Local, it scans this PC and opens a **Local brain** window. The window shows **This PC:** with your memory, processor threads and graphics card, and **Recommended for this PC:** with the best model for those specs (for example a Qwen3 model). Models that fit your graphics card run fastest.
4. **Install or pick a model.**
   - If the recommended model is not installed, leave it picked and click **Install** below the Model list. ULTRON downloads it into Ollama (usually 2 to 5 GB) and shows the progress.
   - Models you already have are in the **Installed** list; pick one you like (a model marked **graphics card** is fastest).
   - If the window says **Ollama isn't running**: start **Ollama** from the Start menu, then click **Check again**.
5. **Click Switch to Local.** The button turns on only when Ollama is running and the picked model is installed. ULTRON now answers with the free local brain.
6. **Go back to Claude any time:** open the **Brain** menu and pick **Auto** or a Claude model. **Settings > Local brain** also shows the scan (**This PC: ...**), the recommended model, **Install**, **Check again** and **Test**, which sends a test reply and shows the speed.

Tips: a 3B or 4B model is fastest on a PC without a graphics card. On a PC with a graphics card, a 7B or 8B model works better with tools. Ollama must run for the local brain to work. The local brain does not read attachments.

With **Let the local brain use tools** on (**Settings > Local brain**, on by default), the local brain can also take over this PC: it moves the real mouse, types on the keyboard, reads the screen and uses the minimize strip, like Claude. When the strip decides a request needs the screen, a model with vision gets the picture and a text-only model gets the words on screen; writing and plain questions get no screen look. With HACK MODE off, it follows the same safety check, backups and activity log as Claude.

### If setup fails

- **Smart App Control blocked `INSTALL ULTRON.bat` or a ULTRON file:** set Smart App Control to **Off** (Step 2), then try again.
- **"Engine missing" or ULTRON will not start:** run `INSTALL ULTRON.bat` again.
- **Nothing happens when you double-click the ULTRON icon:** open the ULTRON folder, run `START ULTRON.bat`, and read the log at `%APPDATA%\Ultron\logs\ultron.log`.
- **"Not signed in":** open **Settings** and click **Sign in with Anthropic Console**.
- **"Ollama isn't running":** start **Ollama** from the Start menu, then click **Check again** in the Local brain window or in **Settings > Local brain**.
- **Other problems:** open **Settings > Systems check** and click **Run full check**. It says what is wrong and how to fix it.

### Try the demo without an account

After installing, double-click **`START ULTRON DEMO.bat`**. The demo uses scripted replies and sample answers, needs no Anthropic account, and uses the same data folder as the normal app (demo chats and sample tasks stay there). You can also run:

```sh
cd app
node server.js --demo
```

### Manual install (Windows, macOS, Linux)

```sh
cd app
npm install
node server.js
```

Open the URL printed in the terminal. The default port is `7777`; set `ULTRON_PORT` to change it. `node server.js --no-open` starts the core without opening a window.

On macOS and Linux, the helper scripts are:

```sh
./install-mac-linux.sh
./start-mac-linux.sh          # add --demo for the scripted demo
```

## First run

- **Name:** ULTRON calls you "sir" by default. Change it in **Settings > You > Ultron calls you**.
- **Brain:** Auto is the default. It sends short errands to Haiku, everyday work to Sonnet, and larger jobs to Opus. Pick a fixed model or **Local (Ollama)** in the Brain menu. Picking Local does not switch at once: ULTRON scans this PC first, shows the scan (memory, processor threads, graphics card) and the recommended model in a **Local brain** dialog, and lets you install or pick a model before you switch.
- **Spending:** set a daily spending limit in **Settings > Spending**. The top bar shows token use and cost.
- **Work folder:** ULTRON builds projects in `Documents\Ultron Workspace` unless you set another folder in **Settings**.
- **Right panel:** the **Ultron** tab holds tasks, memory, learned skills and the sandbox; the other tabs are **Pictures** and **Browser**.
- **Local brain (optional):** install Ollama, then choose **Local (Ollama)** in the Brain menu. ULTRON scans this PC first and opens a **Local brain** dialog with the scan and the recommended model; install the recommended model or pick another, then switch. **Settings > Local brain** also shows the scan (**This PC: ...**), the recommended model and a **Test** button. See [Step 5](#step-5-optional-free-local-brain-with-ollama). Local replies cost nothing and stay on your PC. With its tools on (the default), the local brain can also take over the mouse, keyboard and screen like Claude.
- **Minimize strip:** press `Ctrl+M` (or click the minimize button in the top bar) to shrink ULTRON into a small obsidian slip stuck to the top of your screen, with smooth rounded bottom corners and no lip or outline. It looks at your screen only when your request needs it, and replies drop down in a readable sheet that the chevron in the strip folds away and reopens. Press `Ctrl+M` or click restore to bring the full window back.
- **Shortcuts:** click **Shortcuts** in the sidebar or press `?` in the window for the full list (`Ctrl+M` minimizes to the top strip).

## Data, privacy and uninstall

All of your data lives outside this repository, in the ULTRON data folder:

- **Windows:** `%APPDATA%\Ultron`
- **macOS and Linux:** `~/.ultron`
- **Override:** set `ULTRON_DATA_DIR` to use another folder (the tests do this too).

That folder holds your chats (one JSON file per chat plus `index.json` in `chats/`), settings (`config.json`), memory, scheduled tasks, projects and other app data, plus Ultron's browser profile (cookies and logins), file backups, logs and self-upgrade files.

- **API key:** if you paste one, it is saved in plain text in `config.json` in the data folder. Protect that folder and do not share it. Signing in through the Console flow avoids pasting a key.
- **Console sign-in:** sign-in session files from the Anthropic Console flow are kept by the Claude engine in the `engine/` folder inside the ULTRON data folder. Protect and clear that folder too if you sign out or share the PC.
- **What is sent to Anthropic:** your prompts, chat history needed for a reply, tool results, and attached files or screenshots go to Claude through the Claude Agent SDK. Anthropic bills your Console account for this use.
- **Other online services:** web search sends your query to DuckDuckGo, Bing and Wikipedia; picture search and generation contact their image services; the optional wake word uses Edge's online speech service; Ultron's browser loads the sites you open.
- **Local brain:** Ollama runs on your PC and does not send replies to Anthropic. When the local brain is active, any screen picture the minimize strip takes for a request that needs it stays on this PC and goes only to your local model.
- **This repository:** contains source code, tests and sample/demo text only. It has no chats, settings, API keys, cookies or personal data.

**Uninstall:** in Settings, switch off "Start Ultron's core when Windows starts" and click "Shut down Ultron". Then delete the ULTRON folder, the shortcuts, and the data folder (`%APPDATA%\Ultron` or `~/.ultron`). Delete the data folder only if you want to erase your chats, memory and settings too.

## Safety

- ULTRON has broad access to your PC and normally acts without asking. A short safety check pauses commands that cannot be undone (formatting drives, deleting whole system or user folders, turning off antivirus or the firewall, running code piped from the internet, sending password or key files online, changing ULTRON's own settings, shutting down). You can turn the check off in Settings, but it is there to protect you.
- **HACK MODE** gives the brain full control with no safety check, no backups, no undo and no activity log. Turn it on only when you accept that risk. HACK MODE applies in the minimize strip too.
- **Minimize strip:** the strip looks at your screen only when the request needs it (a screen question or an action on your PC). When it does, it takes a fresh screenshot and sends it to the active brain (Claude, or the local model running on this PC). Writing, plain questions and chat-only requests get no screen look. The strip stays fused to the top of other windows until you restore the window. With the safety check on, a command that cannot be undone shows **Allow** / **Deny** buttons in the strip.
- When ULTRON controls your mouse and keyboard, push the mouse into the top-left corner of the screen (or press `Esc` in the window, or click **Stop**, also in the strip) to stop it.
- During scheduled tasks and watcher runs nobody is there to approve a command, so flagged commands are refused.
- The safety check is a net, not a guarantee. Keep backups of important files, check what ULTRON did, and do not give it secrets it does not need.

## Cost

You pay Anthropic for Claude usage through your Console account. The Brain menu shows typical costs, and every reply shows its cost. Long chats cost more because the model rereads the conversation. ULTRON helps with that: Auto picks cheaper models for simple jobs, Saver switches to Haiku after a dollar amount you set, Fresh start moves a long chat to a new one with a short digest (offered at about 120,000 tokens), and chat digests summarize old chats in the background with your local brain first or a small Haiku call. Scheduled tasks and watchers cost the same as asking yourself, every time they run. Set a daily spending limit in Settings to cap spending.

The local brain and the demo cost nothing.

## Tests

```sh
cd app
npm install
npm test
```

The test suite uses temporary data folders and does not touch your real data folder. Tests that need a browser or Windows-only tools skip themselves when those tools are not available.

## Project layout

```
app/                 Node.js core, window UI, tools and tests
  public/            HTML, CSS and browser scripts (no build step)
  src/               Server, agent turn, tools, memory, browser, pictures, etc.
  plugin/            Built-in skills and the plugin manifest
  test/              Node test files and support helpers
scripts/             Windows install, start and self-update scripts
INSTALL ULTRON.bat   One-time Windows installer
START ULTRON.bat     Start the core and window
START ULTRON DEMO.bat  Start with the scripted demo engine
READ ME FIRST.txt    Full manual and version history
```

## License

No open-source license has been chosen for this repository yet. `package.json` uses `UNLICENSED`, so all rights are reserved by the author. If you want others to reuse or contribute to the code, add a license file (for example MIT) before publishing.

## Credits

- Claude and the Claude Agent SDK by Anthropic.
- [playwright-core](https://playwright.dev) (Apache-2.0) and [zod](https://zod.dev) (MIT) for the browser tools and tool input checks; their license files are installed under `app/node_modules/` after `npm install`.
- Markdown rendering with [marked](https://marked.js.org) and HTML cleaning with [DOMPurify](https://github.com/cure53/DOMPurify). Their license files are in `app/public/vendor/`.
- Fonts Inter, JetBrains Mono and Silkscreen under the SIL Open Font License; license files are in `app/public/vendor/fonts/`.
