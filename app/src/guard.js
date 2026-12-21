// Ultron runs commands without asking - except the short list below, where a
// mistake (or a malicious web page talking Ultron into something) can't be undone.
// Those pause for one click from sir. This is a safety net, not a sandbox.

const HOME = '<home>';
const USER_FOLDERS = ['desktop', 'documents', 'downloads', 'pictures', 'videos', 'music', 'onedrive', 'appdata'];
const UNIX_SYSTEM_DIRS = [
  '/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/opt', '/root', '/sbin', '/usr', '/var',
  '/system', '/applications', '/library', '/users', '/home',
];
const WIN_PROTECTED_EXACT = ['c:\\program files', 'c:\\program files (x86)', 'c:\\programdata', 'c:\\users'];

const DELETE_VERB = /(^|[\s;&|(])(sudo\s+)?(rm|rmdir|rd|del|erase|ri|remove-item|shred|srm)(\.exe)?(?=\s|$)/i;
const FIND_DELETE = /\bfind\s+\S+[^|;&]*\s-delete\b/i;

function tokens(cmd) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|([^\s"']+)/g;
  let m;
  while ((m = re.exec(cmd))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function normalizePath(raw) {
  let p = raw.trim().replace(/[,;)]+$/, '').replace(/^[(]+/, '');
  if (!p) return null;
  const isRoot = p === '/' || p === '/*';
  p = p
    .replace(/^\$\{?home\}?/i, HOME)
    .replace(/^~(?=$|[\\/])/, HOME)
    .replace(/^\$(?:env:|\{env:)?userprofile\}?/i, HOME)
    .replace(/^%userprofile%/i, HOME)
    .replace(/^\$(?:env:|\{env:)?onedrive\}?/i, `${HOME}\\onedrive`)
    .replace(/^\$(?:env:|\{env:)?appdata\}?|^%appdata%/i, `${HOME}\\appdata`)
    .replace(/^\$(?:env:|\{env:)?localappdata\}?|^%localappdata%/i, `${HOME}\\appdata`)
    .replace(/^\$(?:env:|\{env:)?(systemroot|windir)\}?|^%(systemroot|windir)%/i, 'c:\\windows')
    .replace(/^\$(?:env:|\{env:)?programfiles\}?|^%programfiles%/i, 'c:\\program files')
    .replace(/^\/([a-z])(?=\/)/i, '$1:'); // Git Bash /c/Users -> c:/Users (bare /q is a cmd switch)
  const winLike = /^[a-z]:/i.test(p) || p.startsWith(HOME);
  if (winLike) p = p.replace(/\//g, '\\');
  p = p.toLowerCase();
  p = p.replace(/[\\/]\*(\.\*)?$/, '').replace(/\*$/, '');
  if (isRoot) return '/';
  if (p === HOME) return HOME;
  if (/^[a-z]:[\\/]?$/.test(p)) return p.slice(0, 2) + '\\';
  const collapse = (parts) => {
    const stack = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (stack.length) stack.pop();
        continue;
      }
      stack.push(part);
    }
    return stack;
  };
  if (winLike) {
    // Resolve . and .. so C:\Users\sam\Documents\..\.. cannot hide a protected folder.
    const bits = p.split('\\');
    const drive = bits.shift();
    const stack = collapse(bits);
    return stack.length ? `${drive}\\${stack.join('\\')}` : `${drive}\\`;
  }
  if (p.startsWith('/')) {
    const stack = collapse(p.split('/'));
    return stack.length ? `/${stack.join('/')}` : '/';
  }
  return p.replace(/[\\/]+$/, '');
}

function isProtectedTarget(p) {
  if (!p) return false;
  if (p === '/') return true;
  if (/^[a-z]:\\$/.test(p)) return true; // a whole drive
  if (p === HOME) return true;
  for (const f of USER_FOLDERS) if (p === `${HOME}\\${f}` || p === `${HOME}/${f}`) return true;
  if (p === 'c:\\windows' || (p.startsWith('c:\\windows\\') && !p.startsWith('c:\\windows\\temp'))) return true;
  if (WIN_PROTECTED_EXACT.includes(p)) return true;
  const winUser = p.match(/^c:\\users\\([^\\]+)(?:\\([^\\]+))?$/);
  if (winUser && (!winUser[2] || USER_FOLDERS.includes(winUser[2]))) return true;
  if (UNIX_SYSTEM_DIRS.includes(p)) return true;
  const unixUser = p.match(/^\/(?:users|home)\/([^/]+)(?:\/([^/]+))?$/);
  if (unixUser && (!unixUser[2] || USER_FOLDERS.includes(unixUser[2]))) return true;
  return false;
}

// ---- Wildcard / brace targets -------------------------------------------------
// normalizePath above strips trailing stars so exact comparisons stay simple. A
// pattern like Doc*, Desk* or {Documents,Desktop} still targets a protected folder,
// so patterns get their own check: normalize while keeping wildcards, expand simple
// braces, then ask whether the glob could match a protected folder (or wipe the
// contents of one).
const GLOB_CHARS = /[*?]|\[[^\]\[]+\]/;
const TRAILING_WILD = /[\\/]\*(?:\.\*)?$/;

function collapseParts(parts) {
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length) stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack;
}

function normalizePattern(raw) {
  let p = String(raw ?? '').trim().replace(/[,;)]+$/, '').replace(/^[(]+/, '');
  if (!p) return null;
  p = p
    .replace(/^\$\{?home\}?/i, HOME)
    .replace(/^~(?=$|[\\/])/, HOME)
    .replace(/^\$(?:env:|\{env:)?userprofile\}?/i, HOME)
    .replace(/^%userprofile%/i, HOME)
    .replace(/^\$(?:env:|\{env:)?onedrive\}?/i, `${HOME}\\onedrive`)
    .replace(/^\$(?:env:|\{env:)?appdata\}?|^%appdata%/i, `${HOME}\\appdata`)
    .replace(/^\$(?:env:|\{env:)?localappdata\}?|^%localappdata%/i, `${HOME}\\appdata`)
    .replace(/^\$(?:env:|\{env:)?(systemroot|windir)\}?|^%(systemroot|windir)%/i, 'c:\\windows')
    .replace(/^\$(?:env:|\{env:)?programfiles\}?|^%programfiles%/i, 'c:\\program files')
    .replace(/^\/([a-z])(?=\/)/i, '$1:');
  const winLike = /^[a-z]:/i.test(p) || p.startsWith(HOME);
  if (winLike) p = p.replace(/\//g, '\\');
  p = p.toLowerCase();
  if (winLike) {
    const bits = p.split('\\');
    const drive = bits.shift();
    const stack = collapseParts(bits);
    return stack.length ? `${drive}\\${stack.join('\\')}` : `${drive}\\`;
  }
  if (p.startsWith('/')) {
    const stack = collapseParts(p.split('/'));
    return stack.length ? `/${stack.join('/')}` : '/';
  }
  return p.replace(/[\\/]+$/, '');
}

// Simple shell brace expansion: ~/{Documents,Desktop} -> two paths. Bounded so a
// hostile token cannot explode into thousands of variants.
function expandBraces(s) {
  let out = [s];
  for (let round = 0; round < 4; round += 1) {
    let changed = false;
    const next = [];
    for (const cur of out) {
      const re = /\{([^{}]*)\}/g;
      let m;
      let expanded = false;
      while ((m = re.exec(cur))) {
        if (!m[1].includes(',')) continue;
        const pre = cur.slice(0, m.index);
        const post = cur.slice(m.index + m[0].length);
        for (const part of m[1].split(',')) next.push(pre + part + post);
        changed = true;
        expanded = true;
        break;
      }
      if (!expanded) next.push(cur);
    }
    out = next.slice(0, 32);
    if (!changed) break;
  }
  return out;
}

// A glob (*, ?, [abc]) as a whole-string regular expression (null if it is odd).
function globRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const c = pattern[i];
    if (c === '*') re += '.*';
    else if (c === '?') re += '.';
    else if (c === '[') {
      const close = pattern.indexOf(']', i + 1);
      if (close > i + 1) {
        let cls = pattern.slice(i + 1, close);
        if (cls.startsWith('!')) cls = `^${cls.slice(1)}`;
        re += `[${cls.replace(/\\/g, '\\\\').replace(/\[/g, '\\[')}]`;
        i = close;
      } else re += '\\[';
    } else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  try {
    return new RegExp(`^${re}$`, 'i');
  } catch {
    return null;
  }
}

// Protected paths a glob could match, including a one-letter placeholder for any
// user profile and the literal user name named in the pattern itself.
function protectedCandidates(variant) {
  const bases = ['/', '/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/opt', '/root', '/sbin', '/usr', '/var', '/system', '/applications', '/library', '/users', '/home',
    HOME, 'c:\\windows', 'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata', 'c:\\users'];
  for (const f of USER_FOLDERS) {
    bases.push(`${HOME}\\${f}`, `${HOME}/${f}`, `c:\\users\\u\\${f}`, `/users/u/${f}`, `/home/u/${f}`);
  }
  bases.push('c:\\users\\u', '/users/u', '/home/u');
  const win = variant.match(/^c:\\users\\([^\\]+)/);
  const winUser = win && !GLOB_CHARS.test(win[1]) ? win[1] : null;
  if (winUser) {
    bases.push(`c:\\users\\${winUser}`);
    for (const f of USER_FOLDERS) bases.push(`c:\\users\\${winUser}\\${f}`);
  }
  const unix = variant.match(/^\/(users|home)\/([^/]+)/);
  const unixUser = unix && !GLOB_CHARS.test(unix[2]) ? unix[2] : null;
  if (unixUser) {
    bases.push(`/${unix[1]}/${unixUser}`);
    for (const f of USER_FOLDERS) bases.push(`/${unix[1]}/${unixUser}/${f}`);
  }
  const out = [];
  for (const b of bases) {
    out.push(b);
    // A bare star inside a protected folder wipes its contents: treat it as a hit.
    if (b === '/') out.push('/x');
    else out.push(b.includes('/') && !b.includes('\\') ? `${b}/x` : `${b}\\x`);
  }
  return out;
}

// Does a delete target with wildcards or braces hit a protected folder?
function patternHitsProtected(raw) {
  const np = normalizePattern(raw);
  if (!np) return false;
  for (let variant of expandBraces(np)) {
    // A wildcard in the user-name slot can be any profile, so check the rest against
    // a placeholder profile instead of the actual letters typed.
    const winPat = variant.match(/^c:\\users\\([^\\]*[*?\[][^\\]*)(\\.*)?$/);
    if (winPat) variant = `c:\\users\\u${winPat[2] || ''}`;
    const unixPat = variant.match(/^\/((?:users|home))\/([^/]*[*?\[][^/]*)(\/.*)?$/);
    if (unixPat) variant = `/${unixPat[1]}/u${unixPat[3] || ''}`;
    for (let depth = 0; depth < 4; depth += 1) {
      if (isProtectedTarget(variant)) return true;
      if (!GLOB_CHARS.test(variant)) break;
      // A bare * or *.* directly inside a protected folder wipes its contents (not Temp).
      // A narrower glob like Documents\*.tmp or Documents\old* only removes matching files.
      const cut = Math.max(variant.lastIndexOf('\\'), variant.lastIndexOf('/'));
      const last = cut >= 0 ? variant.slice(cut + 1) : variant;
      if (cut > 0 && (last === '*' || last === '*.*') && isProtectedTarget(variant.slice(0, cut))) return true;
      // Only an absolute (or home-based) pattern can match an absolute protected path;
      // a bare relative glob such as `rm -rf *` only works in the current folder.
      const absolute = /[\\/]/.test(variant) || /^[a-z]:/i.test(variant);
      const re = globRegex(variant);
      if (re && absolute && protectedCandidates(variant).some((c) => re.test(c))) return true;
      if (!TRAILING_WILD.test(variant)) break;
      variant = variant.replace(TRAILING_WILD, '');
    }
  }
  return false;
}

const CHECKS = [
  // wiping disks, backups, the machine itself
  ['wipe', /\bformat(\.com)?\s+[a-z]:/i, 'Formats a drive'],
  ['wipe', /\b(format-volume|clear-disk|initialize-disk|remove-partition)\b/i, 'Erases or repartitions a disk'],
  ['wipe', /\bdiskpart\b/i, 'Runs the disk partition tool'],
  ['wipe', /\b(mkfs(\.\w+)?|wipefs)\b/i, 'Formats a disk'],
  ['wipe', /\bdd\b[^|;&]*\bof=\/dev\//i, 'Writes raw data over a disk'],
  ['wipe', /\b(vssadmin|wbadmin)\b[^|;&]*\bdelete\b/i, 'Deletes backups or restore points'],
  ['wipe', /\bcipher(\.exe)?\s+\/w/i, 'Wipes free space for good'],
  ['wipe', /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, 'Fork bomb (freezes the PC)'],
  // boot, registry, accounts, core processes
  ['system', /\bbcdedit\b/i, 'Changes how Windows boots'],
  ['system', /\breg(\.exe)?\s+delete\s+["']?hk(lm|ey_local_machine|cr|ey_classes_root|u|ey_users)\b/i, 'Deletes system registry keys'],
  ['system', /\bremove-item\b[^|;&]*\bhk(lm|cr|u):/i, 'Deletes system registry keys'],
  ['system', /\bnet\s+user\b[^|;&]*\/del(ete)?\b/i, 'Deletes a user account'],
  ['system', /\bremove-localuser\b/i, 'Deletes a user account'],
  ['system', /\b(stop-process|taskkill)\b[^|;&]*\b(csrss|wininit|lsass|smss|winlogon)\b/i, 'Kills a core Windows process (crashes the PC)'],
  ['system', /\bchmod\s+-R\s+\d+\s+\/(\s|$)/i, 'Changes permissions on the whole system'],
  // turning protection off
  ['security-off', /\b(?:set|add)-mppreference\b[^|;&]*-disable\w*(?:[:\s]+)(?:\$?true|1)\b/i, 'Turns off Windows Defender protection'],
  ['security-off', /\b(?:set|add)-mppreference\b[^|;&]*-exclusion/i, 'Hides files or folders from Windows Defender'],
  ['security-off', /\bnetsh\s+advfirewall\b[^|;&]*\bstate\s+off\b/i, 'Turns off the firewall'],
  ['security-off', /\bset-netfirewallprofile\b[^|;&]*-enabled(?:[:\s]+)(?:false|\$false|0)\b/i, 'Turns off the firewall'],
  ['security-off', /\b(sc(\.exe)?\s+(stop|delete|config)|stop-service|set-service)\s+["']?windefend\b/i, 'Stops Windows Defender'],
  // power
  ['power', /\bshutdown(\.exe)?\s+[/-](s|r|l|h|p|now)\b/i, 'Shuts down, restarts or logs off the PC'],
  ['power', /\b(stop-computer|restart-computer)\b/i, 'Shuts down or restarts the PC'],
  ['power', /(^|[;&|]\s*)(sudo\s+)?(reboot|poweroff|halt)\b/im, 'Shuts down or restarts the computer'],
  // download-and-run
  ['download-run', /\bmshta(\.exe)?\s+["']?(https?:|javascript:|vbscript:)/i, 'Runs a script straight from the internet'],
  ['download-run', /\bcertutil(\.exe)?\b[^|;&]*-urlcache\b/i, 'Downloads a file with a tool malware often uses'],
  ['download-run', /\bbitsadmin(\.exe)?\b[^|;&]*\/transfer\b/i, 'Downloads a file with a tool malware often uses'],
  ['download-run', /\bregsvr32(\.exe)?\b[^|;&]*\/i:\s*https?:/i, 'Runs code straight from the internet'],
  ['download-run', /\brundll32(\.exe)?\b[^|;&]*javascript:/i, 'Runs script code through rundll32'],
  // hidden commands
  ['obfuscated', /\b(powershell|pwsh)(\.exe)?\b[^|;&]*\s[-\/](e|ec|en|enc|enco|encod|encode|encoded|encodedcommand)(?:\s+|:)\s*[A-Za-z0-9+/=]{16,}/i, 'Runs a hidden (base64-encoded) PowerShell command'],
];

const FETCHER = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i;
const PIPE_TO_SHELL = /\|\s*(?:sudo\s+(?:-\S+\s+)*)?(sh|bash|zsh|dash|ksh|python3?|node|perl|ruby|php|bun|deno|cmd(\.exe)?|iex|invoke-expression|pwsh|powershell)\b/i;
const DOTNET_DELETE = /\[(?:system\.)?io\.(?:directory|file)\]\s*::\s*delete\b/i;
const SUBST_FETCH = /<\(\s*(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer)\b/i;
const EVAL_FETCH = /(?:^|[;&|\n]\s*)\beval\s+[^\n;|&]*(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring)\b/i;
const IEX = /\b(iex|invoke-expression)\b/i;
const REMOTE_SOURCE = /(downloadstring|downloadfile|net\.webclient|invoke-webrequest|invoke-restmethod|\biwr\b|\birm\b|https?:\/\/)/i;
const NETWORK_TOOL = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|scp|sftp|ftp|nc|ncat|netcat|rsync|send-mailmessage)\b/i;
const SECRET_FILE = /(\.ssh[\\/]+id_|\.aws[\\/]+credentials|\.claude[\\/]+\.credentials|login data|[\\/]cookies\b|logins\.json|key[34]\.db|wallet\.dat|\.gnupg|\.kube[\\/]+config|\.docker[\\/]+config\.json|\.netrc|\.git-credentials|ultron[\\/]+config\.json|anthropic[\\/]+credentials)/i;

// Ultron's own API: a command that switches Ultron's safety off, turns HACK MODE on,
// shuts it down or swaps its code. The core listens on loopback only (ports 7777-7796,
// or from ULTRON_PORT), and every call needs the token from Ultron's page.
// Every local route that can change something is covered; ping, state and the live
// stream are read-only and stay allowed.
const SELF_API = /\/api\/(?!(?:ping|live|state)(?=$|[\s'"?#]))[a-z0-9_/-]+/gi;
const SELF_TOKEN = /ultron-token/i;
const WEB_CALL = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer)\b|webclient|httpclient|fetch\s*\(|urlopen|requests\.\w+\s*\(|xmlhttprequest|https?:\/\/|\blocalhost\b|\b127\.\d+\.\d+\.\d+\b|\[::1\]/i;
const TARGET_END = /([^\s'"`(),;=]*)$/; // the last word before the /api/ path: "http://127.0.0.1:7777", "example.com/v1", "$base"
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const VARIABLE = /[$%{}]/;

function isUltronPort(port) {
  const base = Number(process.env.ULTRON_PORT) || 7777;
  return (port >= 7777 && port <= 7796) || (port >= base && port <= base + 19);
}

// A host written out that can't be this PC's loopback, where Ultron listens: a web name
// (example.com) or another machine's address. Numeric forms (127.1, 2130706433, 0x7f...)
// and bracketed IPv6 may still be loopback, so they don't count.
function isOtherHost(host) {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return !/^(127|0)\./.test(h);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(h)) return false;
  const last = h.split('.').pop();
  return /[a-z]/.test(last) && !/^0x[0-9a-f]+$/.test(last);
}

// Is the /api/... path that follows `before` aimed at Ultron's core? A website or another
// machine, or an explicit port that isn't Ultron's (sir's own app on localhost:3000), means
// another server. A host or port held in a variable, or no host at all, counts as Ultron.
function aimsAtUltron(before) {
  const target = before.match(TARGET_END)[1].replace(SCHEME, '');
  const authority = target.split('/')[0].split('@').pop();
  const [, host, port] = authority.match(/^(\[[^\]]*\]|[^:]*)(?::(.*))?$/) || [null, authority, undefined];
  if (!VARIABLE.test(host) && isOtherHost(host)) return false;
  if (VARIABLE.test(authority) || !port) return true;
  return /^\d{1,5}$/.test(port) ? isUltronPort(Number(port)) : true;
}

function callsUltronItself(cmd) {
  if (!WEB_CALL.test(cmd)) return false; // searching Ultron's code for a route is fine
  if (SELF_TOKEN.test(cmd)) return true;
  for (const m of cmd.matchAll(SELF_API)) if (aimsAtUltron(cmd.slice(0, m.index))) return true;
  return false;
}

// Shells that run a command given as text: bash -c "...", powershell -Command "...",
// cmd /c "...". The quoted body is checked as a command of its own.
function subCommands(cmd) {
  const out = [];
  const patterns = [
    /\b(?:bash|sh|zsh|dash|ksh)(?:\.exe)?\b[^|;&\n]*?\s-(?!-)[a-z]*c[a-z]*\s+(?:"([^"]+)"|'([^']+)'|([^\s|;&]+))/gi,
    /\b(?:pwsh|powershell)(?:\.exe)?\b[^|;&\n]*?\s[-\/](?:command|comman|comma|comm|com|c)\b\s+(?:"([^"]+)"|'([^']+)'|([^|;&\n]+))/gi,
    /\bcmd(?:\.exe)?\b[^|;&\n]*?\s\/c\s+(?:"([^"]+)"|'([^']+)'|([^|;&\n]+))/gi,
  ];
  for (const re of patterns) {
    for (const m of cmd.matchAll(re)) {
      const inner = String(m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (inner && inner !== cmd) out.push(inner);
    }
  }
  return out;
}

// Quoted command words and script bodies: & "Remove-Item" ..., & (Get-Command Remove-Item),
// $c = "Remove-Item ..."; iex $c, iex "...", and Start-Process strings. Their text is
// checked as a command too, so a quoted verb cannot hide a destructive call.
function unwrapCommandWords(cmd) {
  return String(cmd ?? '')
    .replace(/&\s*(?:"([^"]+)"|'([^']+)')/g, '$1$2')
    .replace(/&\s*\(\s*(?:Get-Command|gcm)\s+["']?([^)"']+)["']?\s*\)/gi, '$1')
    .replace(/\b(?:iex|invoke-expression)\s*\(\s*(?:"([^"]+)"|'([^']+)')\s*\)/gi, '$1$2');
}

function quotedBodies(cmd) {
  const out = [];
  const re = /"([^"]{2,})"|'([^']{2,})'/g;
  let m;
  while ((m = re.exec(String(cmd ?? '')))) {
    const inner = String(m[1] ?? m[2] ?? '').trim();
    if (inner && /\s/.test(inner) && /[a-z]/i.test(inner)) out.push(inner);
  }
  return out;
}

// A relative delete target (rm -rf ../Documents) is resolved against the folder the
// command runs in, so dot segments cannot hide a protected folder.
function resolveWithCwd(raw, cwd) {
  const t = String(raw ?? '').trim();
  if (!cwd || !t) return raw;
  const dotOnly = t === '.' || t === '..';
  if (!dotOnly && /^(?:[a-z]:[\\/]|[\\/]|~|\$|%|\.\.?[\\/])/i.test(t) === false && !/[\\/]/.test(t)) return raw; // a bare name stays relative
  if (/^(?:[a-z]:[\\/]|[\\/]|~|\$|%)/i.test(t)) return raw;
  const base = normalizePath(cwd);
  if (!base) return raw;
  const win = /^[a-z]:\\/i.test(base) || base.startsWith(HOME);
  const joined = win ? `${base}\\${t.replace(/\//g, '\\')}` : `${base}/${t.replace(/\\/g, '/')}`;
  return normalizePath(joined);
}

function reasonsOf(cmd, cwd, depth) {
  cmd = unwrapCommandWords(cmd);
  const reasons = [];
  const add = (code, text) => {
    if (!reasons.some((r) => r.code === code && r.text === text)) reasons.push({ code, text });
  };

  for (const [code, re, text] of CHECKS) if (re.test(cmd)) add(code, text);

  if (FETCHER.test(cmd) && PIPE_TO_SHELL.test(cmd)) add('download-run', 'Downloads code from the internet and runs it straight away');
  if (SUBST_FETCH.test(cmd) || EVAL_FETCH.test(cmd)) add('download-run', 'Downloads code from the internet and runs it straight away');
  if (IEX.test(cmd) && REMOTE_SOURCE.test(cmd)) add('download-run', 'Downloads code from the internet and runs it straight away');
  if (/frombase64string/i.test(cmd) && IEX.test(cmd)) add('obfuscated', 'Decodes hidden code and runs it');
  if (NETWORK_TOOL.test(cmd) && SECRET_FILE.test(cmd)) add('exfil', 'Sends a password, key or login file over the network');
  if (callsUltronItself(cmd)) add('self', "Changes Ultron's own settings or restarts it");

  if (DELETE_VERB.test(cmd) || FIND_DELETE.test(cmd) || DOTNET_DELETE.test(cmd)) {
    for (const t of tokens(cmd)) {
      if (/^-/.test(t)) continue; // a switch, not a path
      const p = resolveWithCwd(normalizePath(t), cwd);
      const pat = resolveWithCwd(t, cwd);
      if (isProtectedTarget(p) || patternHitsProtected(t) || (pat !== t && patternHitsProtected(pat))) {
        add('mass-delete', `Deletes ${t === '/' || t === '/*' ? 'the whole system' : t}`);
      }
    }
  }

  if (depth < 4) {
    for (const inner of [...subCommands(cmd), ...quotedBodies(cmd)]) {
      if (inner !== cmd) for (const r of reasonsOf(inner, cwd, depth + 1)) add(r.code, r.text);
    }
  }
  return reasons;
}

export function assessCommand(cmd, { cwd } = {}) {
  if (typeof cmd !== 'string' || !cmd.trim()) return { flagged: false, reasons: [] };
  const reasons = reasonsOf(cmd, cwd, 0);
  return { flagged: reasons.length > 0, reasons };
}
