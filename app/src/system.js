// Talking to the operating system: logs, opening windows and folders, engine sign-in.
import { appendFileSync, mkdirSync, statSync, renameSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { enginePath, engineEnv } from './engine.js';

export function makeLogger(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'ultron.log');
  return (line) => {
    try {
      if (existsSync(file) && statSync(file).size > 5 * 1024 * 1024) renameSync(file, `${file}.old`);
      appendFileSync(file, `[${new Date().toISOString()}] ${line}\n`);
    } catch {
      /* logging must never break Ultron */
    }
  };
}

function detached(cmd, args, opts = {}) {
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false, ...opts });
  child.on('error', () => {});
  child.unref();
}

function edgePath() {
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA];
  for (const r of roots.filter(Boolean)) {
    const p = join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    if (existsSync(p)) return p;
  }
  return null;
}

// Opens Ultron in its own app window (Edge app mode on Windows), else the default browser.
// --disable-direct-composition keeps Edge on the normal window surface, so the liquid
// silhouette (SetWindowRgn in hands.ps1) really clips the window instead of showing the
// browser's pale frame around it.
export function openWindow(url) {
  if (process.platform === 'win32') {
    const edge = edgePath();
    if (edge) return detached(edge, [`--app=${url}`, '--window-size=1400,900', '--disable-direct-composition']);
    return detached('cmd.exe', ['/c', 'start', '', url], { windowsHide: true });
  }
  if (process.platform === 'darwin') {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (existsSync(chrome)) return detached(chrome, [`--app=${url}`]);
    return detached('open', [url]);
  }
  return detached('xdg-open', [url]);
}

export function openFolder(path) {
  mkdirSync(path, { recursive: true });
  if (process.platform === 'win32') return detached('explorer.exe', [path]);
  if (process.platform === 'darwin') return detached('open', [path]);
  return detached('xdg-open', [path]);
}

// Opens a terminal window that runs the engine's own Console sign-in (browser approval).
export function launchConsoleLogin({ settings, paths }) {
  const exe = enginePath();
  if (!exe) throw new Error('The Claude engine is not installed yet. Run INSTALL ULTRON first.');
  mkdirSync(paths.data, { recursive: true });
  if (process.platform === 'win32') {
    const script = join(paths.data, 'sign-in.cmd');
    writeFileSync(
      script,
      [
        '@echo off',
        'title Ultron - sign in to Anthropic',
        `set "CLAUDE_CONFIG_DIR=${paths.engine}"`,
        'echo Your browser will open. Sign in to your Anthropic Console account and approve.',
        'echo.',
        `"${exe}" auth login --console`,
        'echo.',
        'echo All set. Close this window and go back to Ultron.',
        'pause',
        '',
      ].join('\r\n'),
    );
    return detached('cmd.exe', ['/c', 'start', '', script], { windowsHide: true });
  }
  const script = join(paths.data, process.platform === 'darwin' ? 'sign-in.command' : 'sign-in.sh');
  writeFileSync(
    script,
    `#!/bin/sh\nexport CLAUDE_CONFIG_DIR='${paths.engine.replace(/'/g, "'\\''")}'\n'${exe.replace(/'/g, "'\\''")}' auth login --console\necho\necho "All set. Close this window and go back to Ultron."\nread _\n`,
  );
  chmodSync(script, 0o755);
  if (process.platform === 'darwin') return detached('open', [script]);
  return detached('x-terminal-emulator', ['-e', script]);
}

export function engineAuthStatus({ settings, paths }) {
  return new Promise((resolve) => {
    const exe = enginePath();
    if (!exe) return resolve({ engine: false, loggedIn: false, hasApiKey: Boolean(settings.apiKey) });
    execFile(exe, ['auth', 'status', '--json'], { env: engineEnv({ settings, paths }), timeout: 20000, windowsHide: true }, (err, stdout) => {
      let s = {};
      try { s = JSON.parse(stdout); } catch { /* not signed in or old engine */ }
      resolve({ engine: true, loggedIn: Boolean(s.loggedIn), method: s.authMethod || null, hasApiKey: Boolean(settings.apiKey) });
    });
  });
}
