// Desktop notifications, so Ultron can reach sir with its window closed.
// The title and text are passed in environment variables, never on the
// command line, so nothing in a report can be run as a command.
import { spawn } from 'node:child_process';

const WINDOWS_BALLOON = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$n = New-Object System.Windows.Forms.NotifyIcon
try { $n.Icon = New-Object System.Drawing.Icon($env:ULTRON_NOTE_ICON) } catch { $n.Icon = [System.Drawing.SystemIcons]::Information }
$n.Text = 'Ultron'
$n.BalloonTipTitle = $env:ULTRON_NOTE_TITLE
$n.BalloonTipText = $env:ULTRON_NOTE_TEXT
$n.Visible = $true
$n.ShowBalloonTip(15000)
Start-Sleep -Seconds 10
$n.Dispose()
`;

function fit(text, max) {
  const t = String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

export function desktopNotifyCommand({ title, text }, platform = process.platform, { iconPath } = {}) {
  const env = {
    ULTRON_NOTE_TITLE: fit(`Ultron · ${String(title ?? '').trim() || 'Update'}`, 63), // Windows caps the title at 63
    ULTRON_NOTE_TEXT: fit(text, 240) || 'Done.',
    ...(iconPath ? { ULTRON_NOTE_ICON: iconPath } : {}),
  };
  if (platform === 'win32') {
    const encoded = Buffer.from(WINDOWS_BALLOON, 'utf16le').toString('base64');
    return { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], env };
  }
  if (platform === 'darwin') {
    return { command: 'osascript', args: ['-e', 'display notification (system attribute "ULTRON_NOTE_TEXT") with title (system attribute "ULTRON_NOTE_TITLE")'], env };
  }
  if (platform === 'linux') {
    return { command: 'notify-send', args: ['-a', 'Ultron', '--', env.ULTRON_NOTE_TITLE, env.ULTRON_NOTE_TEXT], env };
  }
  return null;
}

// Fire and forget: a missing notifier is logged, never thrown.
export function notifyDesktop(note, { platform = process.platform, spawnFn = spawn, iconPath, log = () => {} } = {}) {
  const c = desktopNotifyCommand(note, platform, { iconPath });
  if (!c) return false;
  try {
    const child = spawnFn(c.command, c.args, { env: { ...process.env, ...c.env }, stdio: 'ignore', windowsHide: true });
    if (!child) {
      log('notification failed: no process');
      return false;
    }
    child.on?.('error', (e) => log(`notification failed: ${e.message}`));
    child.unref?.();
    return true;
  } catch (e) {
    log(`notification failed: ${e.message}`);
    return false;
  }
}
