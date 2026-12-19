---
name: app-builder
description: Build, run and test software for the user (web apps, dashboards, scripts, bots, calculators, extensions, games) - stack choice, dev servers, testing in Ultron's own browser, handover. Use when the user asks to code, build an app or fix code.
---

# Building apps

## 1. Decide the smallest stack that does the job
| The user wants | Build it as |
|---|---|
| A one-page tool, calculator, chart, dashboard | One `index.html` with inline JS/CSS (libraries from a CDN such as unpkg or jsDelivr) |
| A bigger interactive UI | Vite + React: `npm create vite@latest <name> -- --template react` |
| Data crunching, automation, file work | Python script (`py -3` on Windows) or Node script |
| A server or API | Node (built-in `http` or Express) |
| A desktop helper | A Node or Python script plus a `.bat` launcher |
State the choice in one line, then build. No questions unless the answer changes the build.

## 2. Work in the workspace
- One folder per project inside Ultron Workspace (Ultron's default folder), with a short README.md (what it is, how to run it).
- `git init` and commit at working milestones so mistakes are easy to undo.
- Install packages locally (`npm install x`), never globally unless asked.

## 3. Run it, without blocking yourself
- Start dev servers in the background, then wait for the port:
  - PowerShell: `Start-Process -WindowStyle Hidden -FilePath npm -ArgumentList 'run','dev' -WorkingDirectory $dir`, then `Test-NetConnection localhost -Port 5173` until it answers.
  - Bash: `npm run dev > dev.log 2>&1 &`, then poll with `curl -s localhost:5173 > /dev/null`.
- A single HTML file needs no server: open the file path directly.

## 4. Test it in your browser (the user watches live)
1. `browser_open` the app (http://localhost:PORT or the .html path).
2. `browser_read` gives the page with `[ref=eN]` marks (mode `text` for plain text); `browser_screenshot` only to check layout.
3. Click through the main flow with `browser_click` / `browser_type` by `ref` from your latest read (or selectors like `role=button[name="Calculate"]`, `#id`, `text=Save`).
4. Check `browser_console` after loading and after each important click (it shows new errors and warnings): fix every error.
5. Use `browser_eval` to assert values ("does the total equal 300?").
6. Repeat until the main flow works with no console errors. Show the user a screenshot of the working app in chat when useful.

## 5. Hand it over
- Tell the user in a few lines: what it does, where it is (full path), how to open it (a double-clickable `.bat` or the URL), and anything left to do.
- Leave dev servers running only if the user is going to use the app now; otherwise stop them.

## Risky experiments
Unknown installers, system tweaks, or anything that could break the PC: do it in your sandbox first (`sandbox_start`, `sandbox_run`), and only bring it to the real PC once it works and the user agrees.
