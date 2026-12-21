// Open websites, apps and files on sir's real desktop (not Ultron's private browser).
// One small tool the brains can trust: "open YouTube", "open Chrome", "open Discord".
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { win32, posix, join, resolve } from 'node:path';

// Bare names people say for well-known sites ("open youtube").
const SITE_ALIASES = {
  youtube: 'https://www.youtube.com/',
  google: 'https://www.google.com/',
  gmail: 'https://mail.google.com/',
  reddit: 'https://www.reddit.com/',
  github: 'https://github.com/',
  twitch: 'https://www.twitch.tv/',
  netflix: 'https://www.netflix.com/',
  instagram: 'https://www.instagram.com/',
  facebook: 'https://www.facebook.com/',
  amazon: 'https://www.amazon.com/',
  twitter: 'https://x.com/',
  x: 'https://x.com/',
  whatsapp: 'https://web.whatsapp.com/',
  chatgpt: 'https://chatgpt.com/',
  claude: 'https://claude.ai/',
  linkedin: 'https://www.linkedin.com/',
  tiktok: 'https://www.tiktok.com/',
  maps: 'https://www.google.com/maps/',
  translate: 'https://translate.google.com/',
  wikipedia: 'https://www.wikipedia.org/',
  'youtube music': 'https://music.youtube.com/',
  'yt music': 'https://music.youtube.com/',
};

// App links that only start an installed app or open a system page. Everything
// else (javascript:, file:, ms-msdt: ...) is refused.
const APP_SCHEMES = new Set(['spotify:', 'steam:', 'ms-settings:', 'mailto:', 'tel:', 'msteams:']);

// Downloaded programs and scripts are not opened by a link or file path; the user
// can start those themselves, or ask Ultron by app name after checking them.
const PROGRAM_FILE = /\.(exe|bat|cmd|com|msi|msp|ps1|psm1|psd1|ps2|vbs|vbe|js|jse|wsf|wsh|scr|pif|hta|reg|cpl|dll|lnk|url|inf|scf|appref-ms|py|pyw|jar|msc|application|xbap|gadget)$/i;
// File names that look like domains ("notes.txt") are files, not websites.
const FILE_EXT = /\.(txt|pdf|docx?|xlsx?|pptx?|csv|json|xml|md|py|pyw|js|jse|ts|html?|css|png|jpe?g|gif|webp|svg|mp3|mp4|mov|avi|mkv|zip|rar|7z|tar|gz|log|ini|msi|msp|bat|cmd|exe|lnk|url|inf|scf|ps1|psm1|psd1|ps2|vbs|vbe|wsf|wsh|scr|pif|hta|reg|cpl|dll|jar|msc|appref-ms|application|xbap|gadget)$/i;
// Extensions that are also real top-level domains: "example.md" or "example.zip" is a
// website unless a file of that name exists on this PC.
const DOMAIN_EXTRA_TLDS = new Set(['md', 'zip', 'mov', 'py', 'sh', 'rs', 'pl', 'so', 'ai', 'gg', 'me', 'tv', 'cc', 'io', 'co', 'app', 'dev']);
// Friendly Windows app names mapped to the program or system page that starts them.
const WINDOWS_APP_ALIASES = {
  calculator: 'calc.exe', calc: 'calc.exe', 'task manager': 'taskmgr.exe', taskmgr: 'taskmgr.exe',
  'file explorer': 'explorer.exe', files: 'explorer.exe', 'windows terminal': 'wt.exe', terminal: 'wt.exe',
  'snipping tool': 'snippingtool.exe', 'control panel': 'control.exe',
  settings: 'ms-settings:', 'windows settings': 'ms-settings:',
  camera: 'microsoft.windows.camera:', 'microsoft store': 'ms-windows-store:', store: 'ms-windows-store:',
  'device manager': 'devmgmt.msc', 'disk cleanup': 'cleanmgr.exe',
  word: 'winword.exe', excel: 'excel.exe', powerpoint: 'powerpnt.exe', outlook: 'outlook.exe',
  vscode: 'code', 'vs code': 'code', 'visual studio code': 'code',
};
// Names of apps the shell may start, and characters a safe app link may hold.
const SAFE_APP = /^[A-Za-z0-9][A-Za-z0-9 ._+()\-]{0,80}$/;
const SAFE_LINK = /^[A-Za-z0-9._~:/?#\[\]@!$'()*+,;=-]+$/;

const BROWSERS = [
  {
    id: 'chrome', label: 'Google Chrome', names: ['chrome', 'google chrome', 'google-chrome'],
    win: [['ProgramFiles', 'Google', 'Chrome', 'Application', 'chrome.exe'], ['ProgramFiles(x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'], ['LOCALAPPDATA', 'Google', 'Chrome', 'Application', 'chrome.exe']],
    mac: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', 'google-chrome'],
  },
  {
    id: 'edge', label: 'Microsoft Edge', names: ['edge', 'msedge', 'microsoft edge'],
    win: [['ProgramFiles(x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'], ['ProgramFiles', 'Microsoft', 'Edge', 'Application', 'msedge.exe'], ['LOCALAPPDATA', 'Microsoft', 'Edge', 'Application', 'msedge.exe']],
    mac: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    linux: ['/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', 'microsoft-edge'],
  },
  {
    id: 'brave', label: 'Brave', names: ['brave', 'brave browser'],
    win: [['ProgramFiles', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'], ['ProgramFiles(x86)', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'], ['LOCALAPPDATA', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe']],
    mac: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
    linux: ['/usr/bin/brave-browser', '/usr/bin/brave', 'brave-browser'],
  },
  {
    id: 'firefox', label: 'Firefox', names: ['firefox', 'mozilla firefox'],
    win: [['ProgramFiles', 'Mozilla Firefox', 'firefox.exe'], ['ProgramFiles(x86)', 'Mozilla Firefox', 'firefox.exe']],
    mac: ['/Applications/Firefox.app/Contents/MacOS/firefox'],
    linux: ['/usr/bin/firefox', 'firefox'],
  },
  {
    id: 'opera', label: 'Opera', names: ['opera'],
    win: [['LOCALAPPDATA', 'Programs', 'Opera', 'opera.exe'], ['ProgramFiles', 'Opera', 'opera.exe']],
    mac: ['/Applications/Opera.app/Contents/MacOS/Opera'],
    linux: ['/usr/bin/opera', 'opera'],
  },
  {
    id: 'vivaldi', label: 'Vivaldi', names: ['vivaldi'],
    win: [['LOCALAPPDATA', 'Vivaldi', 'Application', 'vivaldi.exe'], ['ProgramFiles', 'Vivaldi', 'Application', 'vivaldi.exe']],
    mac: ['/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
    linux: ['/usr/bin/vivaldi', '/usr/bin/vivaldi-stable', 'vivaldi'],
  },
];
const DEFAULT_NAMES = new Set(['', 'default', 'browser', 'default browser', 'web browser', 'my browser']);
// A dotted host with a port (example.com:8080) is a web address, not a scheme.
const HOST_PORT = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+:\d+(?:[/?#]|$)/i;
const isKnownBrowser = (name) => {
  const want = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return BROWSERS.some((b) => b.id === want || b.names.includes(want));
};

// Candidate paths or command names for a browser on this system.
function browserCandidates(b, platform, env) {
  if (platform === 'win32') {
    return (b.win || []).map((parts) => {
      const root = env[parts[0]];
      return root ? win32.join(root, ...parts.slice(1)) : '';
    }).filter(Boolean);
  }
  if (platform === 'darwin') return b.mac || [];
  return b.linux || [];
}

// The browser program to start, or null when this PC doesn't have it.
export function findBrowser(name, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const want = String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (DEFAULT_NAMES.has(want)) return { id: 'default', label: 'the default browser', exe: null, kind: 'default' };
  const b = BROWSERS.find((x) => x.names.includes(want) || x.id === want);
  if (!b) return null;
  const found = browserCandidates(b, platform, env).find((p) => exists(p));
  // On Linux a bare command name is left to PATH.
  const exe = found || (platform === 'linux' ? browserCandidates(b, platform, env).find((p) => !p.includes('/')) : null) || null;
  if (!exe) return null;
  return { id: b.id, label: b.label, exe, kind: 'browser' };
}

export function availableBrowsers({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  return BROWSERS.map((b) => findBrowser(b.id, { platform, env, exists })).filter(Boolean);
}

// A web address from what somebody typed: "youtube", "youtube.com", "https://..." .
// Returns null for files, apps and unsafe schemes. Only http and https come back.
export function toWebUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 2000) return null;
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).href;
    } catch {
      return null;
    }
  }
  const bare = s.toLowerCase().replace(/^www\./, '').replace(/\/+$/, '');
  if (Object.hasOwn(SITE_ALIASES, bare)) return SITE_ALIASES[bare];
  // Another scheme (file:, javascript:, C:\...) is not a web address; host:port is.
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^(localhost|127\.0\.0\.1|\[::1\]):\d+/i.test(s) && !HOST_PORT.test(s)) return null;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.test(s)) return `http://${s}`;
  if (FILE_EXT.test(s)) {
    const domainLike = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s) && DOMAIN_EXTRA_TLDS.has(s.toLowerCase().split('.').pop());
    if (!domainLike) return null;
  }
  // Spaces in the path or query of a bare address (youtube.com/results?search_query=lofi hip hop)
  // are encoded; an address host itself still cannot hold spaces.
  const spaced = /[\r\n\t]/.test(s) ? null : s.replace(/ +/g, '%20');
  if (spaced && /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#].*)?$/i.test(spaced)) {
    try {
      return new URL(`https://${spaced}`).href;
    } catch {
      return null;
    }
  }
  return null;
}

const cleanTarget = (raw) => String(raw ?? '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
const safeExists = (exists, path) => {
  try {
    return Boolean(exists(path));
  } catch {
    return false;
  }
};

// Starts a program without waiting for the app to close. A missing program comes back
// as an error; a program that keeps running is left alone.
function launch(spawnFn, cmd, args, { check = 'spawn', timeoutMs = 1500, timeoutFails = false, onStdout = null } = {}) {
  return new Promise((done, bad) => {
    let child;
    try {
      const stdio = check === 'exit' ? [onStdout ? 'pipe' : 'ignore', onStdout ? 'pipe' : 'ignore', 'pipe'] : 'ignore';
      child = spawnFn(cmd, args, { detached: true, stdio, windowsHide: true });
    } catch (e) {
      bad(e);
      return;
    }
    let over = false;
    let errText = '';
    let outText = '';
    let timer = null;
    const finish = (err) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      try { child?.unref?.(); } catch { /* already gone */ }
      if (err) bad(err);
      else done(outText);
    };
    try { child?.stdout?.on?.('data', (d) => { outText = `${outText}${d}`.slice(-2000); }); } catch { /* no stdout pipe */ }
    try { child?.stderr?.on?.('data', (d) => { errText = `${errText}${d}`.slice(-600); }); } catch { /* no stderr pipe */ }
    child?.on?.('error', (e) => finish(new Error(`Could not start ${cmd}: ${e.message}`)));
    if (check === 'exit') {
      child?.on?.('exit', (code) => {
        if (code === 0 || code === null) finish();
        else {
          const why = errText.replace(/\s+/g, ' ').trim().slice(0, 200);
          finish(new Error(why || `the system refused it (exit ${code})`));
        }
      });
    } else {
      child?.on?.('spawn', () => finish());
    }
    timer = setTimeout(() => finish(timeoutFails ? new Error('it took too long') : undefined), timeoutMs);
    timer.unref?.();
  });
}

function startDefault(spawnFn, target, platform) {
  if (platform === 'win32') return launch(spawnFn, 'explorer.exe', [target]);
  if (platform === 'darwin') return launch(spawnFn, 'open', [target]);
  return launch(spawnFn, 'xdg-open', [target]);
}

function startApp(spawnFn, app, platform) {
  if (!SAFE_APP.test(app)) return Promise.reject(new Error(`"${app}" is not a safe app name.`));
  if (platform === 'win32') return launch(spawnFn, 'cmd.exe', ['/c', 'start', '', app], { check: 'exit' });
  if (platform === 'darwin') return launch(spawnFn, 'open', ['-a', app], { check: 'exit' });
  return launch(spawnFn, app, []);
}

// Open a file with a named program. No shell is used, so "&" in a file name is safe.
// Did a short system command succeed (exit 0)? Used to check that an app exists.
async function exitsOk(spawnFn, cmd, args) {
  try {
    await launch(spawnFn, cmd, args, { check: 'exit', timeoutMs: 3000, timeoutFails: true });
    return true;
  } catch {
    return false;
  }
}

// Runs a short system command for its text output (where.exe / reg.exe).
async function captureOk(spawnFn, cmd, args) {
  try {
    const out = await launch(spawnFn, cmd, args, { check: 'exit', timeoutMs: 3000, timeoutFails: true, onStdout: true });
    return { ok: true, out: String(out || '') };
  } catch {
    return { ok: false, out: '' };
  }
}

// The executable to start for a Windows app name: an alias (word -> winword.exe), then
// the full path from where.exe or the App Paths registry (the same list Win+R uses).
async function resolveWindowsProgram(spawnFn, app) {
  const lower = app.toLowerCase();
  const alias = Object.hasOwn(WINDOWS_APP_ALIASES, lower) ? WINDOWS_APP_ALIASES[lower] : '';
  const name = alias && !alias.endsWith(':') ? alias : app;
  const where = await captureOk(spawnFn, 'where.exe', [name]);
  if (where.ok) {
    const line = where.out.split(/\r?\n/).map((x) => x.trim()).find((x) => x && /\.exe$/i.test(x));
    if (line) return line;
  }
  const exe = /\.exe$/i.test(name) ? name : `${name}.exe`;
  const key = 'Microsoft\\Windows\\CurrentVersion\\App Paths';
  for (const root of [`HKCU\\SOFTWARE\\${key}`, `HKLM\\SOFTWARE\\${key}`, `HKLM\\SOFTWARE\\WOW6432Node\\${key}`]) {
    const reg = await captureOk(spawnFn, 'reg.exe', ['query', `${root}\\${exe}`, '/ve']);
    if (!reg.ok) continue;
    for (const line of reg.out.split(/\r?\n/)) {
      const m = /\bREG_(?:EXPAND_)?SZ\s+(.+)$/i.exec(line);
      if (m) {
        const path = m[1].trim().replace(/^"|"$/g, '');
        if (path) return path;
      }
    }
  }
  if (where.ok) return name;
  return '';
}

// Windows starts a bare app name through PATH (where.exe) or the App Paths registry
// (the same list Win+R uses). Anything else would show a "cannot find" box, so check first.
async function hasWindowsApp(spawnFn, name) {
  if (await exitsOk(spawnFn, 'where.exe', [name])) return true;
  const exe = /\.exe$/i.test(name) ? name : `${name}.exe`;
  const key = 'Microsoft\\Windows\\CurrentVersion\\App Paths';
  for (const root of [`HKCU\\SOFTWARE\\${key}`, `HKLM\\SOFTWARE\\${key}`, `HKLM\\SOFTWARE\\WOW6432Node\\${key}`]) {
    if (await exitsOk(spawnFn, 'reg.exe', ['query', `${root}\\${exe}`, '/ve'])) return true;
  }
  return false;
}

async function startWithProgram(spawnFn, app, file, platform) {
  if (!SAFE_APP.test(app)) throw new Error(`"${app}" is not a safe app name.`);
  if (platform === 'darwin') return launch(spawnFn, 'open', ['-a', app, file], { check: 'exit' });
  if (platform === 'win32') {
    const exe = await resolveWindowsProgram(spawnFn, app);
    if (!exe) throw new Error(`couldn't find an app called "${app}" on this PC.`);
    return launch(spawnFn, exe, [file]);
  }
  return launch(spawnFn, app, [file]);
}

// An app link such as spotify: or ms-settings:display.
function startLink(spawnFn, link, platform) {
  if (platform === 'win32') return launch(spawnFn, 'cmd.exe', ['/c', 'start', '', link], { check: 'exit' });
  if (platform === 'darwin') return launch(spawnFn, 'open', [link]);
  return launch(spawnFn, 'xdg-open', [link]);
}

// Open a website, an app or a file in front of sir. Returns what was opened and where.
export async function openTarget({
  target,
  app,
  platform = process.platform,
  env = process.env,
  cwd = process.cwd(),
  home = homedir(),
  exists = existsSync,
  isDir = (p) => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  },
  spawnFn = spawn,
  waitMs = 1500,
} = {}) {
  const raw = cleanTarget(target);
  if (!raw) throw new Error('Give a website, app or file to open.');
  if (raw.length > 2000) throw new Error('That is too long to open.');
  const appName = app === undefined || app === null ? '' : String(app).trim();

  // App links (spotify:, ms-settings: ...), checked against a short allowlist.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(raw);
  const isPath = /^[a-z]:[\\/]/i.test(raw);
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(raw);
  const isHostPort = HOST_PORT.test(raw);
  if (scheme && !/^https?$/i.test(scheme[1]) && !isPath && !isLocal && !isHostPort) {
    const proto = `${scheme[1].toLowerCase()}:`;
    if (!APP_SCHEMES.has(proto)) throw new Error(`can't launch "${raw}": that kind of link is not safe to open.`);
    // Spaces in a mailto: subject or body are encoded instead of refused.
    const link = proto === 'mailto:' ? raw.replace(/\s/g, '%20') : raw;
    // The encoded spaces are the only place % may show up, so a mailto subject can hold
    // spaces without letting in %VARIABLE% or cmd.exe signs.
    const checked = proto === 'mailto:' ? link.replace(/%20/g, '') : link;
    if (!SAFE_LINK.test(checked)) throw new Error(`can't launch "${raw}": it has characters that are not safe in a link.`);
    await startLink(spawnFn, link, platform);
    const label = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : 'the system';
    return { kind: 'link', target: link, where: label };
  }

  // A file or folder on this PC. Paths are checked before web addresses, so an
  // existing "report.pdf" is a file, not a website.
  const pathLike = isPath || raw.startsWith('/') || raw.startsWith('\\\\') || raw.startsWith('./') || raw.startsWith('../') || raw === '.' || raw === '..' || raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\');
  // %VAR% and $env:VAR are expanded, and bare well-known folder names (Desktop,
  // Documents, Downloads ...) point at sir's real folders.
  const envText = raw
    .replace(/%([A-Za-z_][\w]*)%/g, (m, k) => env[k] ?? env[k.toUpperCase()] ?? m)
    .replace(/\$env:([A-Za-z_]\w*)/gi, (m, k) => env[k] ?? env[k.toUpperCase()] ?? m);
  const expanded = envText === '~' || envText.startsWith('~/') || envText.startsWith('~\\') ? join(home, envText.slice(1)) : envText;
  const KNOWN_FOLDERS = { desktop: 'Desktop', documents: 'Documents', downloads: 'Downloads', pictures: 'Pictures', music: 'Music', videos: 'Videos' };
  // Bare folder names and known-folder paths (Desktop\\notes.txt) point at sir's real folders.
  const folderMatch = !pathLike ? /^(desktop|documents|downloads|pictures|music|videos)(?:[\\/](.*))?$/i.exec(expanded) : null;
  const named = folderMatch ? KNOWN_FOLDERS[folderMatch[1].toLowerCase()] : '';
  // A bare program name like chrome.exe or notepad.exe is an app, not a missing file.
  const bareExe = platform === 'win32' && !/[\\/]/.test(raw) && /^[A-Za-z0-9][A-Za-z0-9_.+-]*\.exe$/i.test(raw);
  const cwdFile = resolve(cwd, expanded);
  const folderFile = folderMatch ? resolve(home, named, folderMatch[2] || '') : '';
  const file = bareExe ? '' : folderMatch ? (folderMatch[2] !== undefined && safeExists(exists, cwdFile) ? cwdFile : folderFile) : cwdFile;
  const onDisk = file ? safeExists(exists, file) : false;
  const url = onDisk ? null : toWebUrl(raw);
  // A path or a file name that is not there gets a clear error, not an app launch.
  const pathHint = pathLike || named || FILE_EXT.test(raw) || /[\\/]/.test(raw) || envText !== raw;
  if (file && !onDisk && !url && pathHint) throw new Error(`couldn't find a file at ${file}.`);
  if (onDisk) {
    if (PROGRAM_FILE.test(file) && !isDir(file)) throw new Error(`"${raw}" is a program or script file. Ask sir before running it, or give the app name (like notepad).`);
    if (appName && !DEFAULT_NAMES.has(appName.toLowerCase())) {
      const chosen = findBrowser(appName, { platform, env, exists });
      if (chosen && chosen.kind === 'browser') {
        await launch(spawnFn, chosen.exe, [file]);
        return { kind: 'file', target: file, where: chosen.label };
      }
      if (!chosen) {
        if (isKnownBrowser(appName)) {
          const have = availableBrowsers({ platform, env, exists }).map((b) => b.label);
          throw new Error(`no browser called "${appName}" on this PC.${have.length ? ` Browsers found: ${have.join(', ')}.` : ''}`);
        }
        // Open the file with a named program (notepad, mspaint ...).
        await startWithProgram(spawnFn, appName, file, platform);
        return { kind: 'file', target: file, where: appName };
      }
    }
    await startDefault(spawnFn, file, platform);
    return { kind: 'file', target: file, where: platform === 'win32' ? 'its default app' : 'the default app' };
  }

  if (url) {
    const chosen = appName ? findBrowser(appName, { platform, env, exists }) : { id: 'default', label: 'the default browser', exe: null, kind: 'default' };
    if (!chosen) {
      const have = availableBrowsers({ platform, env, exists }).map((b) => b.label);
      throw new Error(`no browser called "${appName}" on this PC.${have.length ? ` Browsers found: ${have.join(', ')}.` : ''}`);
    }
    if (chosen.kind === 'default') {
      await startDefault(spawnFn, url, platform);
      return { kind: 'url', target: url, where: chosen.label };
    }
    await launch(spawnFn, chosen.exe, [url]);
    return { kind: 'url', target: url, where: chosen.label };
  }

  // An app by name: "notepad", "chrome", "spotify".
  const wantedApp = appName && !DEFAULT_NAMES.has(appName.toLowerCase()) ? appName : '';
  const browser = findBrowser(raw, { platform, env, exists });
  if (browser) {
    if (browser.kind === 'default') {
      throw new Error('give the browser name, like chrome or edge.');
    }
    if (wantedApp && wantedApp.toLowerCase() !== raw.toLowerCase()) {
      throw new Error(`"${raw}" is an app name, so app "${appName}" was not used. To open a website or file in ${appName}, put the address or file in target, or open ${appName} by itself.`);
    }
    await launch(spawnFn, browser.exe, []);
    return { kind: 'app', target: raw, where: browser.label };
  }
  if (!SAFE_APP.test(raw)) {
    throw new Error(`"${raw}" is not a web address, an app name, or a file on this PC.`);
  }
  if (wantedApp && wantedApp.toLowerCase() !== raw.toLowerCase()) {
    throw new Error(`"${raw}" is an app name, so app "${appName}" was not used. To open a website or file in ${appName}, put the address or file in target.`);
  }
  let launchName = raw;
  if (platform === 'win32') {
    // "the calculator", "calculator app" and "File Explorer window" mean the same app.
    const appWords = raw.replace(/^the\s+/i, '').replace(/\s+(?:app|application|window)$/i, '').trim();
    const aliasKey = Object.hasOwn(WINDOWS_APP_ALIASES, raw.toLowerCase())
      ? raw.toLowerCase()
      : Object.hasOwn(WINDOWS_APP_ALIASES, appWords.toLowerCase()) ? appWords.toLowerCase() : '';
    const alias = aliasKey ? WINDOWS_APP_ALIASES[aliasKey] : '';
    if (alias && alias.endsWith(':')) {
      await startLink(spawnFn, alias, platform);
      return { kind: 'app', target: raw, where: 'Windows' };
    }
    if (alias) launchName = alias;
    if (!(await hasWindowsApp(spawnFn, launchName))) {
      throw new Error(`couldn't find an app called "${raw}" on this PC.`);
    }
  }
  await startApp(spawnFn, launchName, platform);
  const label = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : 'the system';
  return { kind: 'app', target: raw, where: label };
}
