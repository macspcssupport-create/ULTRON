---
name: windows-power-user
description: Operate the user's Windows PC - PowerShell recipes (files, apps, processes, system info, startup, reminders, notifications, clipboard, winget, Recycle Bin deletes) and cheap screen, mouse and keyboard control. Use for any task on the PC itself.
---

# Operating the user's PC

Prefer the PowerShell tool on Windows. Quote every path. Check results instead of assuming.

## Safe by default
- Delete to the **Recycle Bin**, not permanently:
  ```powershell
  Add-Type -AssemblyName Microsoft.VisualBasic
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin')
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($dir, 'OnlyErrorDialogs', 'SendToRecycleBin')
  ```
- Before bulk moves or renames, show the user a count and a sample, then do it, then report what changed.
- Make a backup copy before editing config files or the hosts file.

## Common jobs
| Job | PowerShell |
|---|---|
| Open an app / file / URL | `Start-Process notepad` · `Start-Process "C:\path\file.pdf"` · `Start-Process "https://..."` |
| Find files | `Get-ChildItem -Path $env:USERPROFILE -Recurse -Filter *.mp4 -ErrorAction SilentlyContinue \| Sort-Object LastWriteTime -Descending \| Select-Object -First 20 FullName,Length,LastWriteTime` |
| Biggest folders | `Get-ChildItem C:\Users\$env:USERNAME -Directory \| ForEach-Object { [pscustomobject]@{Name=$_.Name; GB=[math]::Round((Get-ChildItem $_.FullName -Recurse -File -EA 0 \| Measure-Object Length -Sum).Sum/1GB,2)} } \| Sort-Object GB -Descending` |
| Disk space | `Get-PSDrive -PSProvider FileSystem` |
| What's using CPU/RAM | `Get-Process \| Sort-Object CPU -Descending \| Select-Object -First 15 Name,Id,CPU,@{n='MB';e={[int]($_.WS/1MB)}}` |
| Close an app | `Stop-Process -Name chrome` (ask first if unsaved work is likely) |
| System info | `Get-ComputerInfo \| Select-Object OsName,OsVersion,CsProcessors,CsTotalPhysicalMemory` |
| Network check | `Test-NetConnection google.com -Port 443` |
| Startup apps | `Get-CimInstance Win32_StartupCommand \| Select-Object Name,Command,Location` |
| Clipboard | `Get-Clipboard` · `Set-Clipboard -Value "text"` |
| Install software | `winget install -e --id <Id> --accept-source-agreements --accept-package-agreements` (search with `winget search <name>`) |
| Update everything | `winget upgrade --all --accept-source-agreements --accept-package-agreements` |

## Reminders and notifications
- Pop-up notification now:
  ```powershell
  Add-Type -AssemblyName System.Windows.Forms
  $n = New-Object System.Windows.Forms.NotifyIcon
  $n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true
  $n.ShowBalloonTip(10000, 'ULTRON', 'Reminder: your task is due.', 'Info'); Start-Sleep 11; $n.Dispose()
  ```
- Reminder at a time (runs even if Ultron is closed): create a scheduled task that runs `powershell -WindowStyle Hidden -Command "<the notification above>"` with `Register-ScheduledTask` and a `New-ScheduledTaskTrigger -Once -At "9:25AM"` (or `-Daily`). Name tasks `Ultron - <purpose>` so the user can find them in Task Scheduler, and tell the user how to remove them (`Unregister-ScheduledTask -TaskName ... -Confirm:$false`).

## The screen, mouse and keyboard (the computer tool)
Prefer commands and files; drive the real screen when the user asks you to work an app directly or there is no other way. Say what you are doing in one line first ("Opening Notepad and typing the note").
1. **Text first.** `observe` lists the front window's controls with ids (`12 button "Save"`, `13 edit "Search" = "foo"`): act with `click_element` {element: 12}, or `double_click` / `right_click` with `element`. `read_text` gives the words on screen and `click_text` {text: "Save"} clicks one. `windows` lists open apps; `focus_window` {window: "Spotify"} brings one forward.
2. **Batch.** Put several steps in `actions` (up to 12, each like one call) for one look at the end, e.g. focus_window, then key ctrl+a, type, key ctrl+s. A batch stops at the first error and says which step failed.
3. **Pictures only when they matter.** After acting, `look` "auto" (the default) sends a picture only if the screen changed. Use `look: "none"` for steps that need no check, `"text"` to learn which window is in front, `"image"` to force a picture.
4. `screenshot` when layout, charts or images matter; coordinate clicks are positions on your latest screenshot. `zoom` with `region` [x1, y1, x2, y2] reads small text.
5. Open apps from PowerShell (`Start-Process spotify:`) or `key` cmd, `type` the name, `key` Return. Shortcuts beat clicking: ctrl+s, alt+tab, ctrl+l (address bar), alt+F4.
6. A dialog, login or anything unexpected: stop and tell the user. The user can stop you any time by pushing the mouse into the top-left corner; you get an emergency-stop error. Stop and ask.
