// The local brain's hands: a few compact tools for a local (Ollama) model. Each call
// is reported under the name Claude's own tools use (PowerShell or Bash, Read, Write,
// Edit, mcp__ultron__*), so the safety check, undo, the activity log and the window
// treat both brains alike. In HACK MODE sir switched that net off: no safety check,
// no backups, no activity log.
import { spawn as nodeSpawn } from 'node:child_process';
import * as nodeFs from 'node:fs';
import os from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { describeTool } from './activity.js';

const SHELL_CAP = 3000; // characters of command output the model sees (head and tail)
const SHELL_TIMEOUT_S = 120;
const SHELL_MAX_S = 600;
const READ_LINES = 200;
const READ_CHARS = 6000;
const READ_MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const LIST_MAX = 200;
const DESCRIPTION_MAX = 80; // longer parameter descriptions cost tokens on every request
const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;
const BROWSER_ACTIONS = ['open', 'read', 'click', 'type', 'select', 'hover', 'wait', 'press', 'scroll', 'back', 'forward', 'reload', 'close', 'eval', 'screenshot', 'console', 'new_tab', 'tabs', 'close_tab', 'switch_tab'];
const NAV = new Set(['back', 'forward', 'reload', 'close', 'new_tab', 'tabs', 'close_tab', 'switch_tab']);

// Names small models reach for out of habit, mapped to ours. The canonical names
// are matched without regard to case below, so "Read" and "PowerShell" both work.
const BUILTINS = new Set(['shell', 'read', 'write', 'edit', 'computer', 'browser', 'open', 'ultron']);
const LIST_ALIASES = new Set(['ls', 'list', 'dir', 'list_dir', 'list_files', 'list_directory', 'list_folder', 'get_files']);
const TOOL_ALIASES = {
  powershell: 'shell', bash: 'shell', cmd: 'shell', terminal: 'shell', run_command: 'shell', execute: 'shell',
  run: 'shell', exec: 'shell', execute_command: 'shell', run_shell: 'shell', shell_command: 'shell', shell_exec: 'shell', terminal_command: 'shell',
  run_powershell: 'shell', run_bash: 'shell', execute_shell: 'shell',
  read_file: 'read', readfile: 'read', view_file: 'read', get_file: 'read', show_file: 'read', inspect_file: 'read', load_file: 'read', cat: 'read',
  ls: 'read', list: 'read', dir: 'read', list_dir: 'read', list_files: 'read', list_directory: 'read', list_folder: 'read', get_files: 'read',
  write_file: 'write', writefile: 'write', create_file: 'write', save_file: 'write', write_to_file: 'write', new_file: 'write',
  edit_file: 'edit', str_replace: 'edit', replace_in_file: 'edit', replace_text: 'edit', update_file: 'edit', modify_file: 'edit', patch_file: 'edit', change_file: 'edit',
  make_image: 'generate_image', create_image: 'generate_image', draw: 'generate_image', generate_pic: 'generate_image', image_gen: 'generate_image', gen_image: 'generate_image',
  generateimage: 'generate_image', makeimage: 'generate_image', createimage: 'generate_image', drawimage: 'generate_image', genimage: 'generate_image',
  make_pic: 'generate_image', create_pic: 'generate_image', draw_pic: 'generate_image', draw_picture: 'generate_image', make_picture: 'generate_image',
  create_picture: 'generate_image', generate_picture: 'generate_image', render_image: 'generate_image', paint: 'generate_image', paint_image: 'generate_image',
  sketch: 'generate_image', illustrate: 'generate_image', image_generation: 'generate_image', generate_art: 'generate_image', make_art: 'generate_image', create_art: 'generate_image',
  text_to_image: 'generate_image', txt2img: 'generate_image', text2img: 'generate_image',
  image_search: 'find_image', search_images: 'find_image', find_photo: 'find_image', show_image: 'find_image', find_picture: 'find_image',
  findimage: 'find_image', search_image: 'find_image', find_pictures: 'find_image', get_image: 'find_image', show_photo: 'find_image', photo_search: 'find_image',
  search_web: 'web_search', websearch: 'web_search', web_lookup: 'web_search', internet_search: 'web_search', online_search: 'web_search', search_internet: 'web_search',
  internet_lookup: 'web_search', google: 'web_search', google_search: 'web_search', look_up: 'web_search', lookup: 'web_search', find_online: 'web_search', search_online: 'web_search',
  open_url: 'open', open_website: 'open', open_site: 'open', open_link: 'open', open_page: 'open', open_web: 'open', open_in_browser: 'open', open_browser: 'open',
  open_app: 'open', launch_app: 'open', start_app: 'open', open_program: 'open', start_program: 'open', run_app: 'open', launch: 'open', visit: 'open', goto: 'open', browse_to: 'open',
  open_file: 'open', open_path: 'open', open_folder: 'open',
};
const IMAGE_TOOLS = new Set(['generate_image', 'find_image']);
// Top-level tools small models call directly, outside the ultron wrapper.
const DIRECT_TOOLS = new Set([...IMAGE_TOOLS, 'web_search', 'open']);

// Tool names in other styles: "generate-image", "generateImage", "Generate Image".
const toolKey = (name) => String(name ?? '').trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[\s-]+/g, '_');

// Strips the namespaces models wrap tool names in: mcp__ultron__, functions., tools.
function stripToolPrefixes(name) {
  let n = String(name ?? '').trim();
  for (let i = 0; i < 4; i += 1) {
    const next = n.replace(/^(?:functions|tools?)\./i, '').replace(/^mcp__ultron__/i, '');
    if (next === n) break;
    n = next;
  }
  return n;
}

const isTrue = (v) => v === true || v === 1 || /^(?:true|yes|1)$/i.test(String(v ?? '').trim());

// Every PowerShell command runs from a temp .ps1 (UTF-8 with a BOM, so Windows
// PowerShell 5.1 reads it as UTF-8) that writes UTF-8 and hands back the exit code of
// the last program it ran.
const PS_HEAD = [
  "$ProgressPreference = 'SilentlyContinue'",
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
  '$OutputEncoding = [Console]::OutputEncoding',
].join('\r\n');
// A script that ends on a failed command (a cmdlet error, not a program) exits 1, so the
// model is told "exit 1" instead of "exit 0" above an error message.
const PS_TAIL = '$ultronOk = $?\r\nif ((Test-Path variable:LASTEXITCODE) -and $LASTEXITCODE) { exit $LASTEXITCODE }\r\nif (-not $ultronOk) { exit 1 }';

const clampInt = (v, lo, hi, dflt) => {
  // "30s", "30 seconds" and "200 lines" are common from small models.
  const raw = typeof v === 'string' ? v.trim().replace(/\s*(?:s|sec|secs|seconds?|lines?)$/i, '') : v;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && raw !== null && raw !== '' ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const tryJson = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const sizeText = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

// Long output keeps its start and its end, which is where the answer usually is.
const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;
// Move a cut point off the middle of a surrogate pair, so an emoji never becomes two broken units.
function cutBefore(s, i) {
  return i > 0 && i < s.length && isHigh(s.charCodeAt(i - 1)) && isLow(s.charCodeAt(i)) ? i - 1 : i;
}
function cutAfter(s, i) {
  return i > 0 && i < s.length && isHigh(s.charCodeAt(i - 1)) && isLow(s.charCodeAt(i)) ? i + 1 : i;
}

export function headTail(text, cap = SHELL_CAP) {
  const s = String(text ?? '');
  if (s.length <= cap) return s;
  const half = Math.floor((cap - 40) / 2);
  const headEnd = cutBefore(s, half);
  const tailStart = cutAfter(s, s.length - half);
  const cut = s.length - headEnd - (s.length - tailStart);
  return `${s.slice(0, headEnd)}\n…(${Math.max(0, cut)} characters cut)…\n${s.slice(tailStart)}`;
}

// Collects a command's output without ever holding more than its start and end.
function outputKeeper(cap) {
  let head = '';
  let tail = '';
  let total = 0;
  const trimTail = (s) => {
    if (s.length <= cap) return s;
    return s.slice(cutAfter(s, s.length - cap));
  };
  return {
    add(s) {
      if (!s) return;
      total += s.length;
      let rest = s;
      if (head.length < cap) {
        let take = Math.min(cap - head.length, rest.length);
        if (take < rest.length) take = cutBefore(rest, take);
        head += rest.slice(0, take);
        rest = rest.slice(take);
      }
      if (rest) tail = trimTail(tail + rest);
    },
    text() {
      const gap = total - head.length - tail.length;
      return gap > 0 ? `${head}\n…(${gap} characters cut)…\n${tail}` : head + tail;
    },
  };
}

// Windows PowerShell pads each error with where it happened in the temp script and
// two category lines. The message is what matters, so the padding is dropped.
export function tidyPowerShell(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^At (line:\d+ char:\d+|.*u-[0-9a-f]+\.ps1:\d+ char:\d+)\s*$/.test(l)) {
      while (i + 1 < lines.length && /^\+ /.test(lines[i + 1])) i += 1; // the echoed code and its ~~~ line
      continue;
    }
    if (/^\s+\+ (CategoryInfo|FullyQualifiedErrorId)\s*:/.test(l)) {
      while (i + 1 < lines.length && /^ {3,}\S/.test(lines[i + 1]) && !/^\s+\+ /.test(lines[i + 1])) i += 1; // its wrapped end
      continue;
    }
    out.push(l.replace(/^\S.*u-[0-9a-f]+\.ps1 : /, ''));
  }
  return out.join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
}

// Stops a command and everything it started.
function defaultKillTree(platform) {
  if (platform === 'win32') {
    return (pid) => new Promise((done) => {
      if (!pid) return done();
      try {
        const k = nodeSpawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        k.on('error', () => done());
        k.on('exit', () => done());
      } catch {
        done();
      }
    });
  }
  return (pid, child) => {
    try {
      process.kill(-pid, 'SIGKILL'); // the whole process group (spawned detached)
    } catch {
      try {
        child?.kill('SIGKILL');
      } catch {
        // already gone
      }
    }
  };
}

// Runs one process to the end, a time limit or a stop; returns its code and output.
function runProcess({ cmd, argv, cwd, platform, spawnFn, killTree, signal, limitMs }) {
  return new Promise((done) => {
    const keep = outputKeeper(SHELL_CAP);
    const decOut = new TextDecoder();
    const decErr = new TextDecoder();
    const started = Date.now();
    let child = null;
    let ended = false;
    let why = null; // 'timeout' or 'stopped'
    let timer = null;
    let grace = null;
    const onAbort = () => kill('stopped');
    const finish = (code, error = null) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal?.removeEventListener?.('abort', onAbort);
      keep.add(decOut.decode());
      keep.add(decErr.decode());
      try {
        // A program it left running may still hold the pipes; stop listening to them.
        child?.stdout?.destroy();
        child?.stderr?.destroy();
      } catch {
        // nothing left to release
      }
      done({ code, error, why, text: keep.text(), ms: Date.now() - started });
    };
    const kill = (reason) => {
      if (ended || why) return;
      why = reason;
      Promise.resolve().then(() => killTree(child?.pid, child)).catch(() => {});
      grace = setTimeout(() => finish(null), 3000); // pipes a stray process keeps open must not hang the turn
    };
    try {
      child = spawnFn(cmd, argv, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: platform !== 'win32' });
    } catch (e) {
      finish(null, e);
      return;
    }
    child.stdout?.on('data', (c) => keep.add(decOut.decode(c, { stream: true })));
    child.stderr?.on('data', (c) => keep.add(decErr.decode(c, { stream: true })));
    child.on('error', (e) => finish(null, e));
    child.on('exit', (code) => {
      clearTimeout(grace);
      grace = setTimeout(() => finish(code), 1000); // a background child may hold the pipes open
    });
    child.on('close', (code) => finish(code));
    timer = setTimeout(() => kill('timeout'), limitMs);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

// Plain JSON Schema for a zod raw shape, without the parts that only cost tokens.
function tidySchema(node, depth = 0) {
  if (Array.isArray(node)) return node.map((n) => tidySchema(n, depth));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === '$schema' || k === 'additionalProperties') continue;
    if ((k === 'minimum' || k === 'maximum') && Math.abs(v) >= Number.MAX_SAFE_INTEGER) continue;
    if (k === 'description' && depth > 0 && String(v).length > DESCRIPTION_MAX) continue;
    if (k === 'items' && v && v.type === 'object') {
      out.items = { type: 'object' }; // batch steps: their fields are the tool's own
      continue;
    }
    out[k] = k === 'properties'
      ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, tidySchema(pv, depth + 1)]))
      : tidySchema(v, depth + 1);
  }
  return out;
}

function schemaOf(shape) {
  try {
    return tidySchema(z.toJSONSchema(z.object(shape || {}), { unrepresentable: 'any' }));
  } catch {
    return { type: 'object', properties: {} };
  }
}

// "query, limit?" for a tool's parameters.
function signature(schema, { enums = false } = {}) {
  const req = new Set(schema.required || []);
  return Object.entries(schema.properties || {}).map(([k, p]) => {
    const vals = enums && Array.isArray(p.enum) ? `: ${p.enum.join('|')}` : '';
    return `${k}${req.has(k) ? '' : '?'}${vals}`;
  }).join(', ');
}

// Models send numbers as strings, booleans as "True"/1, arrays and objects as JSON
// text, and null for "not given". Nested objects (batch actions) are coerced too.
function coerceValue(v, p) {
  if (!p) return v;
  const type = p.type;
  if ((type === 'number' || type === 'integer') && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  if (type === 'boolean') {
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === 'true' || s === '1' || s === 'yes') return true;
      if (s === 'false' || s === '0' || s === 'no') return false;
    }
    if (typeof v === 'number') return v !== 0;
  }
  if ((type === 'array' || type === 'object') && typeof v === 'string') {
    const j = tryJson(v);
    if (j && typeof j === 'object') return type === 'array' && p.items ? (Array.isArray(j) ? j.map((x) => coerceValue(x, p.items)) : j) : coerceValue(j, { ...p, type: 'object' });
  }
  if (type === 'array' && Array.isArray(v)) return p.items ? v.map((x) => coerceValue(x, p.items)) : v;
  if (type === 'object' && v && typeof v === 'object' && !Array.isArray(v) && p.properties) {
    const out = {};
    for (const [k, val] of Object.entries(v)) if (val !== null && val !== undefined) out[k] = coerceValue(val, p.properties[k]);
    return out;
  }
  if (type === 'string' && (typeof v === 'number' || typeof v === 'boolean')) return String(v);
  return v;
}

function coerceArgs(args, schema) {
  const props = schema?.properties || {};
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (v === null || v === undefined) continue;
    out[k] = coerceValue(v, props[k]);
  }
  return out;
}

// Tool arguments as an object, whether they came as one or as JSON text.
function asArgs(raw) {
  let a = raw;
  if (typeof a === 'string') a = tryJson(a);
  return a && typeof a === 'object' && !Array.isArray(a) ? a : {};
}

// A bare string argument: {"command": "..."} for shell, {"path": "..."} for read.
function argsFor(name, raw) {
  if (typeof raw !== 'string') return asArgs(raw);
  const j = tryJson(raw);
  if (j && typeof j === 'object') return asArgs(j);
  const base = stripToolPrefixes(name) ?? '';
  const lower = String(base).toLowerCase();
  const key = { shell: 'command', read: 'path' }[TOOL_ALIASES[lower] || TOOL_ALIASES[toolKey(base)] || toolKey(base)];
  return key ? { [key]: raw } : {};
}

const pick = (obj, ...keys) => {
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  return undefined;
};

// "16:9", "wide" or "vertical" as one of the image sizes the tool takes.
function imageSize(v) {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim().toLowerCase().replace(/[\s_]+/g, '');
  if (!s) return undefined;
  if (/(?:square|1:1|1x1|512x512|1024x1024)/.test(s)) return 'square';
  if (/(?:landscape|horizontal|wide|16:9|16x9|4:3|4x3|3:2|3x2|21:9|panorama)/.test(s)) return 'landscape';
  if (/(?:portrait|vertical|tall|9:16|9x16|3:4|3x4|2:3|2x3)/.test(s)) return 'portrait';
  return undefined;
}

// What a registry tool's handler returned, as text plus any pictures. Pictures ride
// along for the window even when the model cannot see them (a text-only local model).
function flatten(result, vision) {
  const texts = [];
  const pictures = [];
  for (const b of Array.isArray(result?.content) ? result.content : []) {
    if (b?.type === 'text') texts.push(String(b.text ?? ''));
    else if (b?.type === 'image' && b.data) pictures.push({ data: String(b.data), mimeType: String(b.mimeType || b.mediaType || 'image/jpeg') });
  }
  if (pictures.length && !vision) texts.push('(The picture is shown to the user in the chat; this model reads text only.)');
  return { output: texts.join('\n').trim() || '(no output)', isError: Boolean(result?.isError), images: vision ? pictures.map((p) => p.data) : [], pictures };
}

function computerDescription(actions, vision) {
  const base = "Take over this PC: its real screen, mouse and keyboard. Look first, then act. To open a website or app for sir, use open instead.";
  if (!actions.includes('observe')) {
    return `${base} Take a screenshot first, then left_click with coordinate [x, y] from it (right_click and double_click too). key: ctrl+s, alt+tab, Return, win, win+Left, volumeup, space. type sends text to the focused window; window {name} focuses that window first.`;
  }
  const look = vision
    ? 'observe (UI elements with ids), read_text (words on screen), screenshot (the picture), windows, zoom {region} (small text; after a screenshot)'
    : 'observe (UI elements with ids), read_text (words on screen), windows, zoom {region} (small text; after a screenshot)';
  return `${base} Look: ${look}. Act: click_element {element}, click_text {text}, left_click with coordinate [x, y] (right_click, double_click too), left_click_drag {start_coordinate, coordinate}, type {text}, key {text: "ctrl+s", "win+Left", "volumeup", "space"}, scroll {scroll_direction, scroll_amount}, focus_window {window}. type and key go to the focused window; window {name} focuses it first. actions: several steps in order, one look at the end. look: "none" skips the look after acting.`;
}

const fn = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const str = (description) => (description ? { type: 'string', description } : { type: 'string' });
const int = (description) => ({ type: 'integer', description });
const bool = (description) => ({ type: 'boolean', description });

// Adapts Ultron's PreToolUse guard hook (confirms.js makeGuardHook) to the toolkit's
// guard: a deny becomes { allowed: false, reason }.
export function guardFromHook(hook, { cwd } = {}) {
  return async ({ tool, input, signal, toolUseId }) => {
    const out = await hook({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: toolUseId, cwd }, toolUseId, { signal });
    const d = out?.hookSpecificOutput;
    if (d?.permissionDecision === 'deny') return { allowed: false, reason: d.permissionDecisionReason || 'Blocked by the safety check.' };
    return { allowed: true };
  };
}

export function createLocalToolkit({
  defs = [],
  cwd,
  platform = process.platform,
  hack = false,
  guard = null,
  backups = null,
  activity = null,
  chatId = null,
  vision = false,
  spawnFn = nodeSpawn,
  killTreeFn,
  fsImpl = nodeFs,
} = {}) {
  // hack: true, false, or a function read at every step (sir can flip HACK MODE while a reply runs).
  const hackNow = typeof hack === 'function' ? () => hack() === true : () => hack === true;
  const fs = fsImpl;
  const home = os.homedir();
  const workDir = cwd || home;
  const win = platform === 'win32';
  const shellName = win ? 'PowerShell' : 'Bash';
  const killTree = killTreeFn || defaultKillTree(platform);
  const byName = new Map((defs || []).filter((d) => d && typeof d.name === 'string' && typeof d.handler === 'function').map((d) => [d.name, d]));
  const browserTarget = (a) => (NAV.has(a) ? 'browser_nav' : `browser_${a}`);
  const browserActions = BROWSER_ACTIONS.filter((a) => byName.has(browserTarget(a)) && (vision || a !== 'screenshot'));
  const otherDefs = [...byName.values()].filter((d) => d.name !== 'computer' && !d.name.startsWith('browser_') && !DIRECT_TOOLS.has(d.name));
  const jsonCache = new Map();
  const jsonOf = (def) => {
    if (!jsonCache.has(def.name)) jsonCache.set(def.name, schemaOf(def.inputSchema));
    return jsonCache.get(def.name);
  };
  const rawCache = new Map();
  const rawJsonOf = (def) => {
    if (!rawCache.has(def.name)) {
      try {
        rawCache.set(def.name, z.toJSONSchema(z.object(def.inputSchema || {}), { unrepresentable: 'any' }));
      } catch {
        rawCache.set(def.name, jsonOf(def));
      }
    }
    return rawCache.get(def.name);
  };
  const byLower = new Map([...byName.values()].map((d) => [d.name.toLowerCase(), d]));
  const findDef = (n) => byName.get(n) || byLower.get(String(n ?? '').toLowerCase());
  let ultronListCache = null;
  const ultronList = () => (ultronListCache ??= otherDefs.map((d) => `${d.name}(${signature(jsonOf(d))})`).join('; '));

  // --- what the model sees --------------------------------------------------
  const schemas = [
    fn('shell', `Run a ${win ? 'PowerShell (Windows PowerShell 5.1)' : 'Bash'} command on this PC. Returns the output and exit code.${win ? ' Use full paths; in a pipeline pass $_.FullName (a bare $_ is only the file name).' : ''}`, { command: str(), timeout_s: int('default 120, max 600') }, ['command']),
    fn('read', 'Read a text file (200 lines at a time) or list a folder.', { path: str(), offset: int('first line, from 1'), limit: int('number of lines') }, ['path']),
    fn('write', 'Create or overwrite a text file. Missing folders are created.', { path: str(), content: str() }, ['path', 'content']),
    fn('edit', 'Replace exact text in a file. old must match exactly once, unless all is true.', { path: str(), old: str('exact text now in the file'), new: str('replacement text'), all: bool('replace every match') }, ['path', 'old', 'new']),
  ];
  const computerDef = byName.get('computer');
  if (computerDef) {
    const params = jsonOf(computerDef);
    const actions = params.properties?.action?.enum || [];
    schemas.push({ type: 'function', function: { name: 'computer', description: computerDescription(actions, vision), parameters: { type: 'object', properties: params.properties || {}, required: params.required || [] } } });
  }
  if (browserActions.length) {
    schemas.push(fn('browser', "Ultron's OWN private browser (headless; not sir's browser and without their logins; sir only sees it in the Browser panel). read gives the page with [ref=eN] marks; click, select and hover take ref or selector. select: value, label or index. wait: selector, text or ms. Always read before click or type.", {
      action: { type: 'string', enum: browserActions },
      url: str(), ref: str('like e12, from read'), selector: str(), text: str(), keys: str('like Enter or Control+A'), dy: { type: 'number', description: 'scroll pixels, 600 is about a screen' }, dx: { type: 'number', description: 'scroll sideways pixels' }, mode: { type: 'string', enum: ['ai', 'text'], description: 'read: snapshot with refs (ai) or plain text' }, all: bool('console: every message type'), expression: str('JavaScript, for eval'), submit: bool('press Enter after typing'), clear: bool('clear the field first'),
      value: str('select: option value'), label: str('select: visible option text'), index: { type: 'number', description: 'select: option number from 0; or tab index' }, x: { type: 'number', description: 'click: x from a screenshot' }, y: { type: 'number', description: 'click: y from a screenshot' }, double: bool('click twice'), right: bool('right click'), ms: { type: 'number', description: 'wait: milliseconds' }, timeout: { type: 'number', description: 'wait: max milliseconds' }, new_tab: bool('open: keep the current page in another tab'),
    }, ['action']));
  }
  if (byName.has('generate_image')) {
    schemas.push(fn('generate_image', 'Generate a new picture from a text prompt and save it on this PC. Use when asked to generate, draw, make or create a picture, image, pic or art. It is shown in the chat and browser panel.', {
      prompt: str('describe the picture in English'),
      size: { type: 'string', enum: ['landscape', 'square', 'portrait'], description: 'picture shape: landscape (default), square or portrait' },
    }, ['prompt']));
  }
  if (byName.has('find_image')) {
    schemas.push(fn('find_image', 'Find a real photo or picture on the web and save it on this PC. Use when asked to find or show a photo/image of something. It is shown in the chat and browser panel.', {
      query: str('what the picture should show'),
    }, ['query']));
  }
  if (byName.has('web_search')) {
    schemas.push(fn('web_search', 'Search the web for quick facts, news, docs, prices or anything current. Returns top results with title, link and snippet. Use this before opening the browser.', {
      query: str('what to search for'),
    }, ['query']));
  }
  if (byName.has('open')) {
    schemas.push(fn('open', "Open a website, app or file on sir's REAL PC (in front of them, not your private browser): target is a URL or site name like 'youtube.com', an app like 'notepad', or a file path. app: browser or program to use, like 'chrome' or 'edge' (default: the default browser). Use for 'open YouTube', 'open Chrome', 'open Discord', 'open Notepad'.", {
      target: str('URL, site name, app or file path'),
      app: str('optional browser or program, like chrome or edge'),
    }, ['target']));
  }
  if (otherDefs.length) {
    schemas.push(fn('ultron', `Ultron's own tools. Call one by name with its args: ${ultronList()}.`, { tool: str(), args: { type: 'object' } }, ['tool']));
  }
  const names = schemas.map((s) => s.function.name);
  const promptSpec = schemas.map((s) => `${s.function.name}(${signature(s.function.parameters, { enums: s.function.name !== 'ultron' })}): ${s.function.description}`).join('\n');

  // --- paths and files --------------------------------------------------------
  const resolvePath = (p) => {
    let s = String(p ?? '').trim().replace(/^(["'])(.*)\1$/, '$2');
    s = s.replace(/%([A-Za-z_][\w]*)%/g, (m, k) => process.env[k] ?? m).replace(/\$env:([A-Za-z_]\w*)/gi, (m, k) => process.env[k] ?? m);
    if (s === '~' || /^~[\\/]/.test(s)) s = join(home, s.slice(1));
    else if (/^\$HOME(?=$|[\\/])/i.test(s)) s = join(home, s.slice(5));
    return resolve(workDir, s);
  };
  // Text keeps its encoding. Bytes that are not valid UTF-8 (Windows-1252, Latin-1) are
  // read and written back as latin1, so an edit never damages the other characters.
  const decode = (buf) => {
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString('utf16le'), enc: 'utf16le' };
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return { text: buf.subarray(3).toString('utf8'), enc: 'utf8bom' };
    const text = buf.toString('utf8');
    if (Buffer.from(text, 'utf8').equals(buf)) return { text, enc: 'utf8' };
    return { text: buf.toString('latin1'), enc: 'latin1' };
  };
  const encode = (text, enc) => {
    if (enc === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
    if (enc === 'utf8bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
    if (enc === 'latin1') return Buffer.from(text, 'latin1');
    return Buffer.from(text, 'utf8');
  };
  // A file is copied aside before its first change in a reply, so sir can undo it.
  const backUp = (replyId, abs) => {
    if (hackNow() || !backups || !replyId) return null;
    try {
      backups.before(replyId, abs);
      return null;
    } catch (e) {
      return `Couldn't back up ${abs} first, so it was left unchanged: ${e.message}`;
    }
  };

  function listFolder(abs) {
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    entries.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
    const shown = entries.slice(0, LIST_MAX).map((e) => {
      if (e.isDirectory()) return `${e.name}\\`;
      try {
        return `${e.name}  ${sizeText(fs.statSync(join(abs, e.name)).size)}`;
      } catch {
        return e.name;
      }
    });
    const more = entries.length > LIST_MAX ? `\n…(${entries.length - LIST_MAX} more)` : '';
    return `Folder ${abs} (${plural(entries.length, 'item')}):\n${shown.join('\n') || '(empty)'}${more}`;
  }

  function readFile(abs, offset, limit) {
    if (!fs.existsSync(abs)) return { output: `No such file or folder: ${abs}`, isError: true };
    const st = fs.statSync(abs);
    if (st.isDirectory()) return { output: listFolder(abs) };
    if (vision && IMAGE_FILE.test(abs) && st.size <= IMAGE_MAX_BYTES) {
      return { output: `Picture ${abs} (${sizeText(st.size)}).`, images: [fs.readFileSync(abs).toString('base64')] };
    }
    if (st.size > READ_MAX_BYTES) return { output: `${abs} is ${sizeText(st.size)}, too big to read whole. Use shell (Select-String or Get-Content -TotalCount) to look inside.`, isError: true };
    const buf = fs.readFileSync(abs);
    const { text, enc } = decode(buf);
    if ((enc === 'utf8' || enc === 'latin1') && buf.subarray(0, 8000).includes(0)) return { output: `${abs} is a binary file (${sizeText(st.size)}); read shows text only.`, isError: true };
    const lines = text.split(/\r?\n/);
    if (lines.length > 1 && lines.at(-1) === '') lines.pop();
    const total = lines.length;
    const start = clampInt(offset, 1, Number.MAX_SAFE_INTEGER, 1);
    const count = clampInt(limit, 1, 2000, READ_LINES);
    if (total === 0 || (total === 1 && lines[0] === '')) return { output: `${abs} is empty.` };
    if (start > total) return { output: `${abs} has ${plural(total, 'line')}; line ${start} is past the end.`, isError: true };
    const out = [];
    let chars = 0;
    for (let i = start - 1; i < Math.min(total, start - 1 + count); i += 1) {
      const line = lines[i];
      if (out.length && chars + line.length + 1 > READ_CHARS) break;
      out.push(line.length > READ_CHARS ? `${line.slice(0, READ_CHARS)}…(line cut)` : line);
      chars += line.length + 1;
    }
    const end = start + out.length - 1;
    const more = end < total ? ` (next: offset ${end + 1})` : '';
    return { output: `${abs} · lines ${start}-${end} of ${total}${more}\n${out.join('\n')}` };
  }

  function writeFile(abs, content, replyId) {
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return { output: `${abs} is a folder, not a file.`, isError: true };
    const refused = backUp(replyId, abs);
    if (refused) return { output: refused, isError: true };
    const existed = fs.existsSync(abs);
    fs.mkdirSync(dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    const lines = content ? content.split(/\r?\n/).length : 0;
    return { output: `${existed ? 'Overwrote' : 'Created'} ${abs} (${plural(lines, 'line')}, ${sizeText(Buffer.byteLength(content))}).` };
  }

  function editFile(abs, oldText, newText, all, replyId) {
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) return { output: `No file ${abs}. Use write to create it.`, isError: true };
    if (!oldText) return { output: 'edit needs old: the exact text to replace.', isError: true };
    if (oldText === newText) return { output: 'old and new are the same, so there is nothing to change.', isError: true };
    const { text, enc } = decode(fs.readFileSync(abs));
    const count = (needle) => (needle ? text.split(needle).length - 1 : 0);
    let o = oldText;
    let n = newText;
    let found = count(o);
    if (!found && text.includes('\r\n') && /(^|[^\r])\n/.test(o)) {
      // The file has Windows line ends and the model wrote plain ones.
      o = o.replace(/\r?\n/g, '\r\n');
      n = n.replace(/\r?\n/g, '\r\n');
      found = count(o);
    }
    if (!found && !text.includes('\r\n') && /\r\n/.test(oldText)) {
      // The model wrote Windows line ends for a file that has plain ones.
      o = oldText.replace(/\r\n/g, '\n');
      n = newText.replace(/\r\n/g, '\n');
      found = count(o);
    }
    if (!found) return { output: `old text not found in ${abs}. Read the file and copy the exact text (spaces and line breaks count).`, isError: true };
    if (found > 1 && !all) return { output: `old text appears ${found} times in ${abs}. Add nearby lines to make it unique, or set all: true.`, isError: true };
    const refused = backUp(replyId, abs);
    if (refused) return { output: refused, isError: true };
    const next = all ? text.split(o).join(n) : text.replace(o, () => n);
    fs.writeFileSync(abs, encode(next, enc));
    return { output: `Edited ${abs}: replaced ${plural(all ? found : 1, 'match', 'matches')}.` };
  }

  // --- shell ------------------------------------------------------------------
  async function shell(command, timeoutS, signal) {
    const limitS = clampInt(timeoutS, 1, SHELL_MAX_S, SHELL_TIMEOUT_S);
    let file = null;
    let cmd = 'bash';
    let argv = ['-c', command];
    if (win) {
      const dir = join(os.tmpdir(), 'ultron-shell');
      fs.mkdirSync(dir, { recursive: true });
      file = join(dir, `u-${randomUUID().replace(/-/g, '').slice(0, 12)}.ps1`);
      fs.writeFileSync(file, `﻿${PS_HEAD}\r\n${command}\r\n${PS_TAIL}\r\n`, 'utf8');
      cmd = 'powershell.exe';
      argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file];
    }
    try {
      try {
        fs.mkdirSync(workDir, { recursive: true });
      } catch {
        // the process start reports a missing folder plainly enough
      }
      const r = await runProcess({ cmd, argv, cwd: workDir, platform, spawnFn, killTree, signal, limitMs: limitS * 1000 });
      if (r.error) return { output: `Couldn't run the command: ${r.error.message}`, isError: true };
      const body = headTail((win ? tidyPowerShell(r.text) : r.text).trim()) || '(no output)';
      if (r.why === 'timeout') return { output: `Timed out after ${limitS}s, so it was stopped.\n${body}`, isError: true };
      if (r.why === 'stopped') return { output: `Stopped.\n${body}`, isError: true };
      return { output: `exit ${r.code ?? '?'} (${(r.ms / 1000).toFixed(1)}s)\n${body}`, isError: r.code !== 0 };
    } finally {
      if (file) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          // a leftover temp script is harmless
        }
      }
    }
  }

  // --- registry tools (computer, browser, ultron) --------------------------------
  function badArgs(def, error) {
    const issues = (error?.issues || []).slice(0, 4).map((i) => `${i.path?.length ? i.path.join('.') : 'args'}: ${i.message}`).join('; ');
    return `${def.name} got bad arguments (${issues}). It takes: ${signature(jsonOf(def), { enums: true }) || 'no arguments'}.`;
  }

  function registryCall(def, args, canonical = `mcp__ultron__${def.name}`) {
    const input = coerceArgs(args, rawJsonOf(def));
    const parsed = z.object(def.inputSchema || {}).safeParse(input);
    if (!parsed.success) return { canonical, input, known: true, error: badArgs(def, parsed.error) };
    return {
      canonical,
      input: parsed.data,
      known: true,
      exec: async ({ signal }) => flatten(await def.handler(parsed.data, { signal }), vision),
    };
  }

  function ultronCall(toolName, args) {
    let n = stripToolPrefixes(toolName);
    const lower = String(n ?? '').toLowerCase();
    const norm = n ? toolKey(n) : '';
    const alias = TOOL_ALIASES[lower] || TOOL_ALIASES[norm] || (!findDef(n) && findDef(norm) ? norm : null);
    if (alias && findDef(alias)) n = alias;
    const def = findDef(n);
    if (!def) {
      return { canonical: `mcp__ultron__${n || 'unknown'}`, input: args, known: false, error: `There is no Ultron tool "${n}". Tools: ${ultronList() || 'none'}.` };
    }
    if (def.name.startsWith('browser_') && !browserActions.includes(def.name.slice('browser_'.length))) {
      return { canonical: `mcp__ultron__${def.name}`, input: args, known: true, error: `${def.name} is not available for this model.` };
    }
    if (def.name === 'computer') return computerCall(args);
    if (IMAGE_TOOLS.has(def.name)) return imageCall(def, args);
    return registryCall(def, args);
  }

  // Image tools get forgiving arguments: small models send the prompt under many names
  // and the picture shape as "16:9", "wide" or "vertical".
  function imageCall(def, args) {
    const wanted = { ...args };
    if (def.name === 'generate_image') {
      if (wanted.prompt === undefined || wanted.prompt === null || !String(wanted.prompt).trim()) {
        const alt = pick(args, 'text', 'description', 'desc', 'image', 'picture', 'query', 'q', 'what', 'subject', 'topic', 'idea', 'content', 'input', 'message', 'request', 'prompt_text', 'promptText');
        if (alt !== undefined) wanted.prompt = alt;
      }
      const size = imageSize(pick(args, 'size', 'aspect', 'aspect_ratio', 'aspectRatio', 'orientation', 'ratio', 'shape', 'dimensions', 'dimension'));
      if (size) wanted.size = size;
      else delete wanted.size; // a shape the generator does not know: use the default
    } else if (def.name === 'find_image') {
      if (wanted.query === undefined || wanted.query === null || !String(wanted.query).trim()) {
        const alt = pick(args, 'q', 'search', 'text', 'prompt', 'description', 'desc', 'what', 'keywords', 'photo', 'picture', 'image', 'subject', 'topic', 'term', 'query_text', 'queryText');
        if (alt !== undefined) wanted.query = alt;
      }
    }
    return registryCall(def, wanted);
  }

  // Forgiving computer arguments: small models send other action and field names. A name
  // already accepted by a different computer schema (tests) is kept as it is.
  const pointOf = (v) => {
    if (Array.isArray(v)) return v.map(Number);
    if (typeof v === 'string') {
      const parts = v.trim().replace(/^[[(]|[\])]$/g, '').split(/[\s,]+/).filter(Boolean).map(Number);
      if (parts.length && parts.every(Number.isFinite)) return parts;
    }
    return v;
  };

  function normalizeComputerStep(def, step) {
    const src = step && typeof step === 'object' && !Array.isArray(step) ? step : {};
    const props = def.inputSchema && typeof def.inputSchema === 'object' ? def.inputSchema : {};
    let schemaJson = {};
    try { schemaJson = rawJsonOf(def); } catch { schemaJson = {}; }
    const allowed = Array.isArray(schemaJson.properties?.action?.enum) ? schemaJson.properties.action.enum : null;
    const rawNorm = String(pick(src, 'action', 'operation', 'op') ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const volumeKey = {
      volume_up: 'volumeup', volumeup: 'volumeup', increase_volume: 'volumeup', vol_up: 'volumeup', turn_up_volume: 'volumeup', louder: 'volumeup',
      volume_down: 'volumedown', volumedown: 'volumedown', decrease_volume: 'volumedown', vol_down: 'volumedown', lower_volume: 'volumedown', quieter: 'volumedown',
      mute: 'mute', unmute: 'mute', toggle_mute: 'mute', volume_mute: 'volumemute', volumemute: 'volumemute',
      play_pause: 'mediaplaypause', media_play_pause: 'mediaplaypause', mediaplaypause: 'mediaplaypause', media_next: 'medianext', next_track: 'medianext',
      media_prev: 'mediaprev', previous_track: 'mediaprev', media_stop: 'mediastop',
    }[rawNorm] || '';
    const alias = {
      leftclick: 'left_click', rightclick: 'right_click', context_click: 'right_click', middleclick: 'middle_click',
      doubleclick: 'double_click', tripleclick: 'triple_click',
      drag: 'left_click_drag', drag_and_drop: 'left_click_drag', mouse_drag: 'left_click_drag',
      press_key: 'key', key_press: 'key', hotkey: 'key', type_text: 'type', write_text: 'type', write: 'type', input_text: 'type',
      focus: 'focus_window', switch_window: 'focus_window', activate_window: 'focus_window',
      move: 'mouse_move', move_mouse: 'mouse_move', wait_for: 'wait', sleep: 'wait', pause: 'wait',
      scroll_up: 'scroll', scroll_down: 'scroll', scroll_left: 'scroll', scroll_right: 'scroll', page_up: 'scroll', page_down: 'scroll',
    }[rawNorm] || rawNorm;
    let act = volumeKey ? 'key' : alias;
    if (rawNorm === 'click') {
      const hasTarget = pick(src, 'coordinate', 'coordinates', 'point', 'position', 'x', 'y', 'element', 'element_id', 'elementId', 'ref', 'id') !== undefined;
      act = !hasTarget && pick(src, 'text', 'label', 'target') !== undefined ? 'click_text' : 'left_click';
    }
    if (allowed && !allowed.includes(act) && allowed.includes(rawNorm)) act = rawNorm;
    const wanted = {};
    for (const k of Object.keys(props)) if (src[k] !== undefined && src[k] !== null) wanted[k] = src[k];
    if (act) wanted.action = act;
    // window name fields
    if (wanted.window === undefined) {
      const w = pick(src, 'window', 'window_title', 'windowTitle', 'window_name', 'windowName', 'app', 'title', 'program', 'application', 'name');
      if (w !== undefined && w !== '') wanted.window = w;
    }
    // element ids and refs
    if (wanted.element === undefined) {
      const e = pick(src, 'element', 'element_id', 'elementId', 'element_number', 'elementNumber', 'ref', 'id');
      if (e !== undefined && e !== '') wanted.element = e;
    }
    // coordinates: coordinate / coordinates / point / x,y
    if (wanted.coordinate === undefined) {
      let c = pick(src, 'coordinate', 'coordinates', 'point', 'position');
      if (c === undefined) {
        const x = pick(src, 'x');
        const y = pick(src, 'y');
        if (x !== undefined && y !== undefined && x !== '' && y !== '' && Number.isFinite(Number(x)) && Number.isFinite(Number(y))) c = [Number(x), Number(y)];
      }
      if (c !== undefined) wanted.coordinate = pointOf(c);
    }
    if (act === 'left_click_drag') {
      if (wanted.start_coordinate === undefined) {
        const s = pick(src, 'start_coordinate', 'start', 'start_point', 'startPoint', 'from', 'from_coordinate');
        if (s !== undefined) wanted.start_coordinate = pointOf(s);
      }
      if (wanted.coordinate === undefined) {
        const e = pick(src, 'end', 'to', 'end_point', 'endPoint', 'target');
        if (e !== undefined) wanted.coordinate = pointOf(e);
      }
    }
    if (wanted.region === undefined) {
      const r = pick(src, 'region', 'area', 'rect', 'bounds');
      if (r !== undefined) wanted.region = pointOf(r);
    }
    // keyboard and text
    if (act === 'key') {
      const combo = volumeKey || pick(src, 'text', 'key', 'keys', 'combo', 'shortcut', 'shortcut_key');
      if (combo !== undefined) wanted.text = Array.isArray(combo) ? combo.join('+') : String(combo);
    }
    if (act === 'type' && (wanted.text === undefined || wanted.text === '')) {
      const t = pick(src, 'text', 'value', 'content', 'message', 'input', 'body');
      if (t !== undefined) wanted.text = typeof t === 'string' ? t : String(t);
    }
    if (act === 'click_text' && (wanted.text === undefined || wanted.text === '')) {
      const t = pick(src, 'text', 'label', 'target', 'query');
      if (t !== undefined) wanted.text = String(t);
    }
    // scroll fields
    if (act === 'scroll') {
      const dirFromAlias = rawNorm === 'scroll_up' || rawNorm === 'page_up' ? 'up' : rawNorm === 'scroll_down' || rawNorm === 'page_down' ? 'down' : rawNorm === 'scroll_left' ? 'left' : rawNorm === 'scroll_right' ? 'right' : '';
      const dir = pick(src, 'scroll_direction', 'direction', 'dir', 'orientation') ?? (dirFromAlias || undefined);
      if (dir !== undefined) wanted.scroll_direction = String(dir).trim().toLowerCase();
      const amt = pick(src, 'scroll_amount', 'amount', 'pixels', 'steps', 'notches', 'delta', 'distance');
      if (amt !== undefined && wanted.scroll_amount === undefined) wanted.scroll_amount = amt;
    }
    // wait: seconds or ms become duration seconds
    if (act === 'wait') {
      if (wanted.duration === undefined) {
        const secs = pick(src, 'duration', 'seconds', 'second', 'time', 'wait_seconds', 'waitSeconds');
        const ms = pick(src, 'ms', 'milliseconds');
        if (secs !== undefined) wanted.duration = secs;
        else if (ms !== undefined && Number.isFinite(Number(ms))) wanted.duration = Number(ms) / 1000;
      }
    }
    if (typeof wanted.button === 'string') wanted.button = wanted.button.trim().toLowerCase();
    if (typeof wanted.scroll_direction === 'string') wanted.scroll_direction = wanted.scroll_direction.trim().toLowerCase();
    if (typeof wanted.all === 'string') wanted.all = isTrue(wanted.all);
    // A click can hold modifier keys.
    if ((act === 'click_element' || act === 'click_text' || act === 'left_click' || act === 'right_click') && (wanted.text === undefined || wanted.text === '')) {
      const mods = pick(src, 'modifiers', 'modifier', 'hold', 'keys');
      if (mods !== undefined) wanted.text = Array.isArray(mods) ? mods.join('+') : String(mods);
    }
    // actions batch: normalize every step the same way
    if (wanted.actions !== undefined) {
      let list = wanted.actions;
      if (typeof list === 'string') { const j = tryJson(list); if (Array.isArray(j)) list = j; }
      if (Array.isArray(list)) wanted.actions = list.map((st) => normalizeComputerStep(def, st));
    }
    return wanted;
  }

  function computerCall(args) {
    const raw = asArgs(args);
    const wanted = normalizeComputerStep(computerDef, raw);
    return registryCall(computerDef, wanted);
  }

  function browserCall(args) {
    const rawAction = pick(args, 'action', 'operation', 'op') ?? '';
    const rawLower = String(rawAction).trim().toLowerCase().replace(/[\s-]+/g, '_');
    const isRefLike = (v) => /^\[?\s*(?:ref=)?(?:f\d+)?e\d+\s*\]?$/i.test(String(v ?? '').trim());
    const selectorLike = (v) => /^(?:text=|role=|css=|xpath=|id=|data-testid=|[#.\[])/i.test(String(v ?? '').trim());
    const urlArg = pick(args, 'url', 'href', 'link', 'address', 'site', 'website', 'webpage', 'page', 'query', 'q', 'search');
    // open_tab with a URL is an open in a new tab; without one it is a blank new tab.
    let alias = {
      goto: 'open', navigate: 'open', visit: 'open', open_url: 'open', open_page: 'open', load: 'open', search: 'open',
      fill: 'type', enter_text: 'type', write: 'type', input: 'type',
      key: 'press', keys: 'press', press_key: 'press', keyboard: 'press', send_keys: 'press',
      get_text: 'read', content: 'read', snapshot: 'read', page_text: 'read',
      js: 'eval', javascript: 'eval', script: 'eval',
      shot: 'screenshot', refresh: 'reload', reload_page: 'reload',
      go_back: 'back', back_page: 'back', prev_page: 'back',
      go_forward: 'forward', page_forward: 'forward', forward_page: 'forward', next_page: 'forward',
      close_page: 'close', close_browser: 'close', close_tab: 'close_tab', tab_close: 'close_tab',
      switch_tab: 'switch_tab', select_tab: 'switch_tab', tab_switch: 'switch_tab',
      tabs: 'tabs', list_tabs: 'tabs', tab_list: 'tabs', get_tabs: 'tabs',
      new_tab: 'new_tab', open_tab: 'new_tab', tab_new: 'new_tab',
      double_click: 'click', right_click: 'click', context_click: 'click',
      wait_for: 'wait', get_console: 'console', logs: 'console',
    }[rawLower] || rawLower;
    let forceNewTab = ['new_tab', 'open_tab', 'tab_new'].includes(rawLower);
    if (forceNewTab && urlArg !== undefined && String(urlArg).trim() !== '') alias = 'open';
    const action = alias;
    if (!browserActions.includes(action)) {
      return { canonical: 'mcp__ultron__browser_read', input: args, known: false, error: `browser needs action, one of: ${browserActions.join(', ')}.` };
    }
    const def = byName.get(browserTarget(action));
    const wanted = {};
    for (const k of Object.keys(def.inputSchema || {})) if (args[k] !== undefined && args[k] !== null) wanted[k] = args[k];
    // Small models use common synonyms for a few browser fields.
    if (action === 'open') {
      if (wanted.url === undefined) {
        const alt = pick(args, 'href', 'link', 'address', 'target', 'site', 'website', 'webpage', 'page', 'query', 'q', 'search', 'text');
        if (alt !== undefined && 'url' in (def.inputSchema || {})) wanted.url = alt;
      }
      if ('new_tab' in (def.inputSchema || {}) && wanted.new_tab === undefined) {
        const nt = pick(args, 'new_tab', 'newTab', 'open_in_new_tab', 'openInNewTab', 'in_new_tab');
        if (nt !== undefined) wanted.new_tab = isTrue(nt);
        else if (forceNewTab) wanted.new_tab = true;
      }
    }
    if (action === 'click') {
      const forceRight = ['right_click', 'context_click'].includes(rawLower) || String(args.button ?? '').trim().toLowerCase() === 'right';
      const forceDouble = rawLower === 'double_click' || [2, '2', 'double'].includes(args.click_count ?? args.clickCount ?? args.count ?? args.clicks);
      if ('right' in (def.inputSchema || {}) && wanted.right === undefined) { if (forceRight) wanted.right = true; else if (args.button !== undefined) wanted.right = false; }
      if ('double' in (def.inputSchema || {}) && wanted.double === undefined) { if (forceDouble) wanted.double = true; else if (args.click_count !== undefined || args.count !== undefined) wanted.double = false; }
      if (wanted.ref === undefined && wanted.selector === undefined) {
        const refAlt = pick(args, 'ref', 'ref_id', 'refId', 'target_ref', 'targetRef');
        if (refAlt !== undefined && 'ref' in (def.inputSchema || {})) wanted.ref = String(refAlt);
        if (wanted.ref === undefined) {
          const el = pick(args, 'element', 'element_id', 'elementId', 'label', 'text', 'target');
          if (el !== undefined) {
            const s = String(el).trim();
            if (isRefLike(s) && 'ref' in (def.inputSchema || {})) wanted.ref = s;
            else if (selectorLike(s) && 'selector' in (def.inputSchema || {})) wanted.selector = s;
            else if ('selector' in (def.inputSchema || {})) wanted.selector = `text=${s}`;
            else if ('ref' in (def.inputSchema || {})) wanted.ref = s;
          }
        }
      }
    }
    // select and hover: a target under another name is a ref (e7) or a CSS selector.
    if ((action === 'select' || action === 'hover') && wanted.ref === undefined && wanted.selector === undefined) {
      const alt = pick(args, 'target', 'element', 'element_id', 'elementId');
      if (alt !== undefined) {
        const s = String(alt).trim();
        if (isRefLike(s) && 'ref' in (def.inputSchema || {})) wanted.ref = s;
        else if ('selector' in (def.inputSchema || {})) wanted.selector = s;
      }
    }
    // select: the chosen option can come as option, option_text, choice or text.
    if (action === 'select') {
      const idxAlias = pick(args, 'option_index', 'optionIndex', 'option_number', 'optionNumber');
      if (wanted.index === undefined && idxAlias !== undefined && 'index' in (def.inputSchema || {})) wanted.index = idxAlias;
      if (wanted.label === undefined && wanted.value === undefined && wanted.index === undefined) {
        const opt = pick(args, 'option', 'option_text', 'optionText', 'choice', 'choose');
        if (opt !== undefined) {
          if (typeof opt === 'number' && Number.isFinite(opt) && 'index' in (def.inputSchema || {})) wanted.index = opt;
          else if (/^\d+$/.test(String(opt).trim()) && 'index' in (def.inputSchema || {})) wanted.index = String(opt).trim();
          else if ('label' in (def.inputSchema || {})) wanted.label = String(opt);
        } else if (typeof args.text === 'string' && args.text.trim() !== '' && 'label' in (def.inputSchema || {})) {
          wanted.label = args.text;
        }
      }
    }
    // read: mode is lowercase; format/plain/text_only mean plain text.
    if (action === 'read' && 'mode' in (def.inputSchema || {})) {
      let mode = pick(args, 'mode', 'format', 'kind');
      if (mode === undefined) {
        const plain = pick(args, 'plain', 'plain_text', 'plainText', 'text_only', 'textOnly');
        if (plain !== undefined) mode = isTrue(plain) ? 'text' : 'ai';
      }
      if (mode !== undefined) {
        const m = String(mode).trim().toLowerCase().replace(/[\s-]+/g, '_');
        wanted.mode = ['text', 'plain', 'plain_text', 'text_only', 'raw'].includes(m) ? 'text' : 'ai';
      }
    }
    // wait: selector, text or ms under common other names.
    if (action === 'wait') {
      if (wanted.selector === undefined) {
        const alt = pick(args, 'for_selector', 'forSelector', 'wait_for_selector', 'waitForSelector', 'target');
        if (alt !== undefined && 'selector' in (def.inputSchema || {})) wanted.selector = alt;
      }
      if (wanted.text === undefined) {
        const alt = pick(args, 'for_text', 'forText', 'wait_for_text', 'waitForText', 'contains');
        if (alt !== undefined && 'text' in (def.inputSchema || {})) wanted.text = alt;
      }
      if (wanted.ms === undefined) {
        const alt = pick(args, 'duration', 'duration_ms', 'durationMs', 'milliseconds', 'wait_ms', 'waitMs');
        if (alt !== undefined && 'ms' in (def.inputSchema || {})) wanted.ms = alt;
      }
      if (wanted.timeout === undefined) {
        const alt = pick(args, 'timeout_ms', 'timeoutMs', 'max_ms', 'maxMs', 'max_wait');
        if (alt !== undefined && 'timeout' in (def.inputSchema || {})) wanted.timeout = alt;
      }
    }
    if (action === 'type') {
      if (wanted.text === undefined) {
        const alt = pick(args, 'value', 'query', 'input', 'content');
        if (alt !== undefined && 'text' in (def.inputSchema || {})) wanted.text = alt;
      }
      if (wanted.ref === undefined) {
        const refAlt = pick(args, 'ref_id', 'refId', 'element', 'element_id', 'elementId', 'target_ref', 'targetRef');
        if (refAlt !== undefined && 'ref' in (def.inputSchema || {})) {
          const s = String(refAlt).trim();
          if (isRefLike(s) || args.element === refAlt) wanted.ref = s;
          else if ('selector' in (def.inputSchema || {}) && wanted.selector === undefined) wanted.selector = s;
        }
      }
      if (wanted.selector === undefined) {
        const selAlt = pick(args, 'field', 'target', 'css', 'input_selector');
        if (selAlt !== undefined && typeof selAlt === 'string' && 'selector' in (def.inputSchema || {})) wanted.selector = selAlt;
        else if (args.input !== undefined && typeof args.input === 'string' && wanted.text === undefined && 'selector' in (def.inputSchema || {})) wanted.selector = args.input;
      }
      if (wanted.clear === undefined) {
        const clr = pick(args, 'clear_first', 'clearFirst', 'replace', 'overwrite');
        if (clr !== undefined && 'clear' in (def.inputSchema || {})) wanted.clear = isTrue(clr);
      }
      if (wanted.submit === undefined) {
        const enter = pick(args, 'enter', 'press_enter', 'pressEnter');
        if (enter !== undefined && 'submit' in (def.inputSchema || {})) wanted.submit = enter;
      }
    }
    if (action === 'press' && wanted.keys === undefined && 'keys' in (def.inputSchema || {})) {
      const alt = pick(args, 'key', 'keys', 'combo', 'shortcut', 'text', 'value');
      if (alt !== undefined) wanted.keys = Array.isArray(alt) ? alt.join('+') : String(alt);
    }
    if (action === 'scroll') {
      const rawDir = pick(args, 'direction', 'dir', 'scroll_direction', 'orientation');
      const dir = (rawDir !== undefined ? String(rawDir).trim().toLowerCase() : '') || (rawLower === 'scroll_up' || rawLower === 'page_up' ? 'up' : rawLower === 'scroll_down' || rawLower === 'page_down' ? 'down' : rawLower === 'scroll_left' ? 'left' : rawLower === 'scroll_right' ? 'right' : '');
      const magRaw = pick(args, 'amount', 'pixels', 'steps', 'delta', 'distance', 'scroll_amount');
      const mag = magRaw !== undefined && Number.isFinite(Number(magRaw)) ? Math.abs(Number(magRaw)) : 600;
      if (dir && ['up', 'down', 'left', 'right'].includes(dir)) {
        if (dir === 'up' || dir === 'down') { wanted.dy = dir === 'up' ? -mag : mag; delete wanted.dx; }
        else { wanted.dx = dir === 'left' ? -mag : mag; delete wanted.dy; }
      }
      if (wanted.dy === undefined && args.deltaY !== undefined) wanted.dy = Number(args.deltaY);
      if (wanted.dx === undefined && args.deltaX !== undefined) wanted.dx = Number(args.deltaX);
      if (wanted.x === undefined || wanted.y === undefined) {
        const pt = pointOf(pick(args, 'coordinates', 'coordinate', 'point'));
        if (Array.isArray(pt) && pt.length === 2) { if (wanted.x === undefined) wanted.x = pt[0]; if (wanted.y === undefined) wanted.y = pt[1]; }
      }
      if (wanted.x === undefined && args.scroll_x !== undefined && Number.isFinite(Number(args.scroll_x))) wanted.x = Number(args.scroll_x);
      if (wanted.y === undefined && args.scroll_y !== undefined && Number.isFinite(Number(args.scroll_y))) wanted.y = Number(args.scroll_y);
    }
    if (action === 'eval' && wanted.expression === undefined && 'expression' in (def.inputSchema || {})) {
      const alt = pick(args, 'code', 'script', 'js', 'javascript', 'source', 'statement', 'expression');
      if (alt !== undefined) wanted.expression = String(alt);
    }
    if (action === 'console' && wanted.all === undefined && 'all' in (def.inputSchema || {})) {
      const alt = pick(args, 'include_all', 'includeAll', 'all_logs', 'allLogs', 'everything');
      if (alt !== undefined) wanted.all = isTrue(alt);
    }
    if ((action === 'close_tab' || action === 'switch_tab' || action === 'new_tab') && wanted.index === undefined && 'index' in (def.inputSchema || {})) {
      const idx = pick(args, 'index', 'tab', 'tab_index', 'tabIndex', 'number', 'id');
      if (idx !== undefined) wanted.index = idx;
    }
    if (def.name === 'browser_nav') wanted.action = action;
    return registryCall(def, wanted);
  }

  // Works out which tool a call means, and its canonical name and input.
  function plan(name, args) {
    let n = stripToolPrefixes(name);
    const lower = n.toLowerCase();
    const norm = toolKey(n);
    const listAlias = LIST_ALIASES.has(lower) || LIST_ALIASES.has(norm);
    const alias = TOOL_ALIASES[lower] || TOOL_ALIASES[norm];
    if (alias) n = alias;
    else if (BUILTINS.has(lower) || BUILTINS.has(norm)) n = BUILTINS.has(lower) ? lower : norm;
    else if (byLower.has(lower)) n = byLower.get(lower).name; // direct tools in any case
    else if (byLower.has(norm)) n = byLower.get(norm).name;
    switch (n) {
      case 'shell': {
        const rawCommand = pick(args, 'command', 'cmd', 'command_line', 'commandLine', 'script', 'code');
        const command = Array.isArray(rawCommand) ? rawCommand.map(String).join('\n') : String(rawCommand ?? '');
        const timeout = pick(args, 'timeout_s', 'timeout', 'timeout_sec', 'timeout_seconds', 'timeoutSec');
        return {
          canonical: shellName,
          input: { command },
          known: true,
          guarded: true,
          error: command.trim() ? null : 'shell needs a command.',
          exec: ({ signal }) => shell(command, timeout, signal),
        };
      }
      case 'read': {
        let given = pick(args, 'path', 'file_path', 'filepath', 'filePath', 'file', 'filename', 'file_name', 'full_path', 'fullPath', 'absolute_path', 'absolutePath', 'directory', 'dir', 'folder', 'target');
        if (typeof given === 'string' && !given.trim()) given = undefined; // an empty path is not "the working folder"
        if (given === undefined && listAlias) given = '.';
        const abs = resolvePath(given);
        const offset = pick(args, 'offset', 'start', 'start_line', 'startLine', 'line', 'line_number', 'lineNumber', 'from');
        let limit = pick(args, 'limit', 'lines', 'count', 'max_lines', 'maxLines', 'num_lines', 'numLines');
        if (limit === undefined) {
          const end = pick(args, 'end_line', 'endLine', 'end');
          if (end !== undefined) {
            const s = clampInt(offset, 1, Number.MAX_SAFE_INTEGER, 1);
            const e = clampInt(end, 1, Number.MAX_SAFE_INTEGER, s);
            if (e >= s) limit = e - s + 1;
          }
        }
        return {
          canonical: 'Read',
          input: { file_path: abs, ...(offset !== undefined ? { offset } : {}), ...(limit !== undefined ? { limit } : {}) },
          known: true,
          error: given === undefined ? 'read needs a path.' : null,
          exec: () => readFile(abs, offset, limit),
        };
      }
      case 'write': {
        const given = pick(args, 'path', 'file_path', 'filepath', 'filePath', 'file', 'filename', 'file_name', 'full_path', 'fullPath', 'absolute_path', 'absolutePath', 'target');
        const abs = resolvePath(given);
        let content = pick(args, 'content', 'contents', 'text', 'data', 'body', 'value', 'source', 'file_content', 'fileContent', 'file_text', 'fileText');
        if (content !== undefined && typeof content !== 'string') content = typeof content === 'object' ? JSON.stringify(content, null, 2) : String(content);
        return {
          canonical: 'Write',
          input: { file_path: abs, content: content ?? '' },
          known: true,
          error: given === undefined ? 'write needs a path.' : content === undefined ? 'write needs content.' : null,
          exec: ({ replyId }) => writeFile(abs, content, replyId),
        };
      }
      case 'edit': {
        const given = pick(args, 'path', 'file_path', 'filepath', 'filePath', 'file', 'filename', 'file_name', 'full_path', 'fullPath', 'absolute_path', 'absolutePath', 'target');
        const abs = resolvePath(given);
        const oldGiven = pick(args, 'old', 'old_string', 'oldString', 'old_text', 'oldText', 'search', 'find', 'before', 'target_text', 'targetText', 'match');
        const newGiven = pick(args, 'new', 'new_string', 'newString', 'new_text', 'newText', 'replace', 'replacement', 'after', 'with');
        const oldText = String(oldGiven ?? '');
        const newText = String(newGiven ?? '');
        const all = isTrue(pick(args, 'all', 'replace_all', 'replaceAll', 'global'));
        let error = null;
        if (given === undefined) error = 'edit needs a path.';
        else if (newGiven === undefined) error = 'edit needs new: the replacement text ("" deletes the old text).';
        return {
          canonical: 'Edit',
          input: { file_path: abs, old_string: oldText, new_string: newText, ...(all ? { replace_all: true } : {}) },
          known: true,
          error,
          exec: ({ replyId }) => editFile(abs, oldText, newText, all, replyId),
        };
      }
      case 'computer':
        if (!computerDef) break;
        return computerCall(args);
      case 'browser':
        if (!browserActions.length) break;
        return browserCall(args);
      case 'open': {
        const def = findDef(n);
        if (!def) break;
        let target = pick(args, 'target', 'url', 'uri', 'link', 'href', 'site', 'website', 'webpage', 'page', 'address', 'path', 'file', 'folder', 'what', 'query', 'q', 'text');
        let app = pick(args, 'app', 'browser', 'program', 'application', 'with', 'using', 'in');
        if (target === undefined) {
          target = pick(args, 'name', 'app_name', 'appName', 'program_name', 'programName', 'title') ?? app;
          if (target === app) app = undefined; // {app: "chrome"} means open Chrome itself
        }
        const wanted = { target, ...(app !== undefined && String(app).trim() !== '' ? { app } : {}) };
        return registryCall(def, wanted);
      }
      case 'generate_image':
      case 'find_image': {
        const def = findDef(n);
        if (!def) break;
        return imageCall(def, args);
      }
      case 'web_search': {
        const def = findDef(n);
        if (!def) break;
        const q = pick(args, 'query', 'q', 'text', 'term', 'terms', 'keywords', 'search', 'question', 'prompt');
        const cnt = pick(args, 'count', 'limit', 'num', 'n', 'max', 'results', 'max_results');
        const wanted = { ...args };
        if (q !== undefined) wanted.query = q;
        if (cnt !== undefined) wanted.count = cnt;
        return registryCall(def, wanted);
      }
      case 'ultron': {
        if (!otherDefs.length) break;
        const { tool, args: inner, ...rest } = args;
        let toolName = tool;
        let flat = rest;
        if (toolName === undefined && rest.name !== undefined) {
          // {"name": "remember", "args": {...}}: the tool's name came as name.
          const { name: given, ...others } = rest;
          toolName = given;
          flat = others;
        }
        if (toolName === undefined) {
          return { canonical: 'mcp__ultron__unknown', input: flat, known: false, error: `ultron needs tool: one of ${ultronList() || 'none'}.` };
        }
        // Flat fields and an args object can arrive together; the explicit args win.
        const merged = inner !== undefined ? { ...flat, ...asArgs(inner) } : flat;
        return ultronCall(toolName, merged);
      }
      default: {
        const direct = findDef(n);
        if (direct) {
          // A direct browser tool name is offered only when the model may use that action
          // (a text-only model has no browser_screenshot).
          if (direct.name.startsWith('browser_') && !browserActions.includes(direct.name.slice('browser_'.length))) break;
          return direct.name.startsWith('browser_') || direct.name === 'computer' ? registryCall(direct, args) : ultronCall(direct.name, args);
        }
        break;
      }
    }
    return { canonical: String(name ?? ''), input: args, known: false, error: `There is no tool "${name}". Use one of: ${names.join(', ')}.` };
  }

  // Is this a tool name the model may call (ours, an alias, or a registry tool)?
  // browser and ultron need fields, so they are checked here instead of by planning
  // an empty call.
  const knows = (name) => {
    const lower = String(stripToolPrefixes(name) ?? '').toLowerCase();
    const alias = TOOL_ALIASES[lower] || TOOL_ALIASES[toolKey(name)] || lower;
    if (alias === 'browser') return browserActions.length > 0;
    if (alias === 'ultron') return otherDefs.length > 0;
    return plan(name, {}).known;
  };

  async function askGuard(p, signal, toolUseId) {
    try {
      const v = await guard({ tool: p.canonical, input: p.input, signal, toolUseId });
      return v?.allowed ? null : (v?.reason || 'Blocked by the safety check.');
    } catch (e) {
      return `The safety check failed, so the command did not run: ${e.message}`;
    }
  }

  // Runs one tool call. onStart (optional) hears the canonical name and input before
  // anything runs, so the window can show the step before a confirmation appears.
  async function run(name, rawArgs, { replyId = null, signal, toolUseId = randomUUID(), onStart } = {}) {
    const p = plan(name, argsFor(name, rawArgs));
    try {
      onStart?.({ canonical: p.canonical, input: p.input });
    } catch {
      // the window missing a card must not stop the tool
    }
    let entry = null;
    if (!hackNow() && activity && p.known) {
      try {
        entry = activity.add({ chatId, replyId, tool: p.canonical, summary: describeTool(p.canonical, p.input), sub: false });
      } catch {
        entry = null;
      }
    }
    let result;
    try {
      if (p.error) result = { output: p.error, isError: true };
      else if (signal?.aborted) result = { output: 'Stopped.', isError: true };
      else {
        const denied = p.guarded && !hackNow() && guard ? await askGuard(p, signal, toolUseId) : null;
        result = denied ? { output: denied, isError: true } : await p.exec({ replyId, signal });
      }
    } catch (e) {
      result = { output: `${name} failed: ${e?.message || e}`, isError: true };
    }
    if (entry) {
      try {
        activity.finish(entry, { ok: !result.isError });
      } catch {
        // the log is a record, not a gate
      }
    }
    const out = { canonical: p.canonical, input: p.input, output: String(result.output ?? ''), isError: Boolean(result.isError) };
    const pictures = Array.isArray(result.pictures) ? result.pictures.filter((x) => x && typeof x.data === 'string' && x.data) : [];
    if (pictures.length) out.pictures = pictures;
    if (vision && result.images?.length) out.images = result.images;
    return out;
  }

  // Files this reply changed (backed up first); none in HACK MODE, which keeps no backups.
  const changes = (replyId) => (backups && replyId ? backups.list(replyId).length : 0); // with HACK MODE on there are none

  return { schemas, promptSpec, names, vision, get hack() { return hackNow(); }, knows, changes, run };
}
