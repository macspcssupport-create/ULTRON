// Captures sir's screen to a PNG (long edge at most 1568 px, the size Claude reads best).
import { execFile } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Values reach PowerShell through environment variables, never by pasting them into the script.
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace UltronShot -Name Dpi -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][UltronShot.Dpi]::SetProcessDPIAware()
if ($env:ULTRON_SHOT_MODE -eq 'all') { $b = [System.Windows.Forms.SystemInformation]::VirtualScreen } else { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds }
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
$scale = [Math]::Min(1.0, 1568.0 / [Math]::Max($b.Width, $b.Height))
$w = [int]($b.Width * $scale); $h = [int]($b.Height * $scale)
$out = New-Object System.Drawing.Bitmap $w, $h
$g2 = [System.Drawing.Graphics]::FromImage($out)
$g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g2.DrawImage($bmp, 0, 0, $w, $h)
$out.Save($env:ULTRON_SHOT_PATH, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $g2.Dispose(); $bmp.Dispose(); $out.Dispose()
`;

export async function captureScreen(dir, mode = 'primary') {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(dir, `screen-${stamp}.png`);
  if (process.platform === 'win32') {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_SCRIPT], {
      env: { ...process.env, ULTRON_SHOT_PATH: file, ULTRON_SHOT_MODE: mode },
      windowsHide: true,
      timeout: 30000,
    });
  } else if (process.platform === 'darwin') {
    await run('screencapture', ['-x', ...(mode === 'all' ? [] : ['-m']), '-t', 'png', file], { timeout: 30000 });
    await run('sips', ['-Z', '1568', file], { timeout: 30000 }).catch(() => {});
  } else {
    const tries = [
      ['gnome-screenshot', ['-f', file]],
      ['grim', [file]],
      ['scrot', ['-o', file]],
      ['import', ['-window', 'root', file]],
    ];
    let lastErr;
    for (const [cmd, args] of tries) {
      try {
        await run(cmd, args, { timeout: 30000 });
        if (existsSync(file)) break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!existsSync(file)) throw new Error(`No screenshot tool worked (${lastErr?.message || 'none found'})`);
  }
  if (!existsSync(file)) throw new Error('The screenshot was not saved');
  return file;
}
