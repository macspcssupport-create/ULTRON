// Ultron's cursor: sees sir's real screen and drives the real mouse and keyboard
// (Windows), through a small helper process (scripts/hands.ps1).
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

// Image limits (vision guide): Claude 4.7+ reads up to 2576 px / 4784 visual tokens.
// Smaller tiers cost fewer tokens per screenshot.
export const LOW = { maxEdge: 1036, maxTokens: 800 }; // 1920x1080 -> 1036x583
export const MEDIUM = { maxEdge: 1288, maxTokens: 1200 }; // 1920x1080 -> 1288x724 (the app's default)
export const STANDARD = { maxEdge: 1568, maxTokens: 1568 };
export const HIRES = { maxEdge: 2576, maxTokens: 4784 };
export const SCREEN_TIERS = { low: LOW, medium: MEDIUM, standard: STANDARD, high: HIRES };

// Python's round(): exact halves go to the even neighbor, as the API does.
function roundHalfEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

export function resizedSize(width, height, { maxEdge, maxTokens } = HIRES) {
  const fits = (w, h) => Math.ceil(w / 28) * 28 <= maxEdge && Math.ceil(h / 28) * 28 <= maxEdge && Math.ceil(w / 28) * Math.ceil(h / 28) <= maxTokens;
  if (fits(width, height)) return [width, height];
  if (height > width) {
    const [h, w] = resizedSize(height, width, { maxEdge, maxTokens });
    return [w, h];
  }
  const aspect = width / height;
  let lo = 1;
  let hi = width;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid, Math.max(roundHalfEven(mid / aspect), 1))) lo = mid;
    else hi = mid;
  }
  return [lo, Math.max(roundHalfEven(lo / aspect), 1)];
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function toScreen([x, y], geo) {
  const ix = clamp(x, 0, geo.imageW - 1);
  const iy = clamp(y, 0, geo.imageH - 1);
  return {
    x: clamp(geo.left + Math.round((ix * geo.screenW) / geo.imageW), geo.left, geo.left + geo.screenW - 1),
    y: clamp(geo.top + Math.round((iy * geo.screenH) / geo.imageH), geo.top, geo.top + geo.screenH - 1),
  };
}

// A region [x1, y1, x2, y2] on the latest screenshot, as real screen pixels.
export function regionToScreen(region, geo) {
  if (!Array.isArray(region) || region.length !== 4 || !region.every(Number.isFinite)) {
    throw new Error('Give region as [x1, y1, x2, y2] from your latest screenshot.');
  }
  const [ax, ay, bx, by] = region;
  const x1 = clamp(Math.min(ax, bx), 0, geo.imageW);
  const x2 = clamp(Math.max(ax, bx), 0, geo.imageW);
  const y1 = clamp(Math.min(ay, by), 0, geo.imageH);
  const y2 = clamp(Math.max(ay, by), 0, geo.imageH);
  if (x2 - x1 < 1 || y2 - y1 < 1) throw new Error('That region is empty: give [x1, y1, x2, y2] inside your latest screenshot, with x2 > x1 and y2 > y1.');
  const left = geo.left + Math.floor((x1 * geo.screenW) / geo.imageW);
  const top = geo.top + Math.floor((y1 * geo.screenH) / geo.imageH);
  const right = geo.left + Math.ceil((x2 * geo.screenW) / geo.imageW);
  const bottom = geo.top + Math.ceil((y2 * geo.screenH) / geo.imageH);
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top), region: [x1, y1, x2, y2] };
}

const VK = {
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12, option: 0x12,
  win: 0x5b, windows: 0x5b, super: 0x5b, cmd: 0x5b, command: 0x5b, meta: 0x5b,
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, space: 0x20,
  backspace: 0x08, back_space: 0x08, delete: 0x2e, del: 0x2e, insert: 0x2d, ins: 0x2d,
  home: 0x24, end: 0x23, pageup: 0x21, page_up: 0x21, prior: 0x21, pagedown: 0x22, page_down: 0x22, next: 0x22,
  up: 0x26, down: 0x28, left: 0x25, right: 0x27, arrowup: 0x26, arrowdown: 0x28, arrowleft: 0x25, arrowright: 0x27,
  capslock: 0x14, caps_lock: 0x14, printscreen: 0x2c, print: 0x2c, menu: 0x5d, apps: 0x5d,
  minus: 0xbd, '-': 0xbd, equal: 0xbb, '=': 0xbb, plus: 0xbb, comma: 0xbc, ',': 0xbc, period: 0xbe, '.': 0xbe,
  slash: 0xbf, '/': 0xbf, semicolon: 0xba, ';': 0xba, apostrophe: 0xde, quote: 0xde, "'": 0xde,
  bracketleft: 0xdb, '[': 0xdb, bracketright: 0xdd, ']': 0xdd, backslash: 0xdc, '\\': 0xdc, grave: 0xc0, '`': 0xc0,
  // Volume and media keys.
  volumeup: 0xaf, volume_up: 0xaf, vol_up: 0xaf, increasevolume: 0xaf,
  volumedown: 0xae, volume_down: 0xae, vol_down: 0xae, decreasevolume: 0xae,
  volumemute: 0xad, volume_mute: 0xad, mute: 0xad, unmute: 0xad,
  mediaplaypause: 0xb3, playpause: 0xb3, mediaplay: 0xb3, mediapause: 0xb3,
  medianext: 0xb0, nexttrack: 0xb0, medianexttrack: 0xb0,
  mediaprev: 0xb1, prevtrack: 0xb1, mediaprevioustrack: 0xb1,
  mediastop: 0xb2, stopmedia: 0xb2,
};

export function parseKeys(combo) {
  const rawText = String(combo ?? '').trim();
  if (!rawText) throw new Error('Unknown key: give keys like ctrl+s or Return');
  // A trailing ++ is the literal '+' key (ctrl++ means Ctrl plus '+').
  const trailingPlus = rawText === '+' || rawText.endsWith('++');
  const body = trailingPlus ? (rawText === '+' ? '' : rawText.slice(0, -2)) : rawText;
  const parts = body.split('+').map((p) => p.trim()).filter(Boolean);
  if (trailingPlus) parts.push('+');
  if (!parts.length) throw new Error('Unknown key: give keys like ctrl+s or Return');
  const out = [];
  let needsShiftForPlus = false;
  for (const raw of parts) {
    const k = raw.toLowerCase();
    if (k === '+' || k === 'plus') {
      out.push(VK.equal);
      needsShiftForPlus = true;
      continue;
    }
    if (Object.hasOwn(VK, k)) { out.push(VK[k]); continue; } // own keys only: 'constructor' is not a key
    if (/^[a-z]$/.test(k)) { out.push(k.toUpperCase().charCodeAt(0)); continue; }
    if (/^[0-9]$/.test(k)) { out.push(k.charCodeAt(0)); continue; }
    const f = k.match(/^f([1-9]|1[0-9]|2[0-4])$/);
    if (f) { out.push(0x6f + Number(f[1])); continue; }
    throw new Error(`Unknown key "${raw}"`);
  }
  if (needsShiftForPlus && !out.includes(VK.shift)) {
    // Shift down before the '=' key, without pressing Shift twice when it was named already.
    const at = out.indexOf(VK.equal);
    out.splice(at < 0 ? 0 : at, 0, VK.shift);
  }
  return out;
}

// ---- finding text that Windows OCR read on screen

const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const isWordChar = (c) => Boolean(c) && /[\p{L}\p{N}]/u.test(c);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function unionRect(rects) {
  const rs = rects.filter((r) => Array.isArray(r) && r.length === 4);
  if (!rs.length) return null;
  return [Math.min(...rs.map((r) => r[0])), Math.min(...rs.map((r) => r[1])), Math.max(...rs.map((r) => r[2])), Math.max(...rs.map((r) => r[3]))];
}

// Every place `want` appears in one OCR line, ranked: 0 the whole line, 1 whole words
// (both with the same case), 2 and 3 the same ignoring case, 4 inside a word.
function matchesInLine(line, index, want) {
  const words = (Array.isArray(line.words) && line.words.length ? line.words : [line])
    .map((w) => ({ text: oneLine(w.text), rect: w.rect }))
    .filter((w) => w.text);
  let text = '';
  const spans = words.map((w) => {
    const start = text ? text.length + 1 : 0;
    text = text ? `${text} ${w.text}` : w.text;
    return [start, start + w.text.length];
  });
  const hits = [];
  for (const m of text.matchAll(new RegExp(escapeRegex(want), 'giu'))) {
    const s = m.index;
    const e = s + m[0].length;
    const whole = s === 0 && e === text.length;
    const bounded = !isWordChar(text[s - 1]) && !isWordChar(text[e]);
    const sameCase = m[0] === want;
    const rank = whole && sameCase ? 0 : bounded && sameCase ? 1 : whole ? 2 : bounded ? 3 : 4;
    const covered = words.filter((w, i) => spans[i][0] < e && spans[i][1] > s);
    const rect = unionRect(covered.map((w) => w.rect)) || unionRect([line.rect]);
    if (rect) hits.push({ rank, line: index, at: s, text: covered.map((w) => w.text).join(' '), rect });
  }
  return hits;
}

// The best place to click for `want`: exact words or lines first, then any part of a line,
// ignoring case. With occurrence n, the nth match in reading order. -> { hit, count }
export function findText(lines, want, occurrence) {
  const q = oneLine(want);
  if (!q) return { hit: null, count: 0 };
  const hits = (lines || []).flatMap((line, i) => matchesInLine(line, i, q));
  const words = hits.filter((h) => h.rank < 4);
  const pool = words.length ? words : hits;
  const n = Math.round(Number(occurrence));
  if (Number.isFinite(n) && n >= 1) {
    pool.sort((a, b) => a.line - b.line || a.at - b.at);
    return { hit: pool[n - 1] || null, count: pool.length };
  }
  pool.sort((a, b) => a.rank - b.rank || a.line - b.line || a.at - b.at);
  return { hit: pool[0] || null, count: pool.length };
}

// ---- windows: the best match for a title or app name

// Everyday app names that differ from the window title or process name.
const WINDOW_ALIASES = {
  'file explorer': 'explorer', explorer: 'explorer', files: 'explorer',
  'vs code': 'visual studio code', vscode: 'visual studio code', code: 'visual studio code',
  'windows terminal': 'windowsterminal', terminal: 'windowsterminal',
  'command prompt': 'cmd', 'cmd prompt': 'cmd',
  'task manager': 'taskmgr', 'snipping tool': 'snippingtool',
  'google chrome': 'chrome', 'microsoft edge': 'msedge', edge: 'msedge',
};
const plainName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function scoreWindow(w, qRaw) {
  const q = qRaw.toLowerCase().replace(/\.exe$/, '');
  const qn = plainName(q);
  if (!qn) return 0;
  const title = String(w.title || '').toLowerCase();
  const proc = String(w.process || '').toLowerCase();
  const titleN = plainName(title);
  const procN = plainName(proc);
  if (title === q || titleN === qn) return 100;
  if (proc === q || procN === qn) return 90;
  if (title.startsWith(q) || titleN.startsWith(qn)) return 80;
  if (title.includes(q) || titleN.includes(qn)) return 70;
  if (proc.includes(q) || procN.includes(qn)) return 60;
  const parts = q.split(/\s+/).filter(Boolean);
  if (parts.length > 1 && parts.every((x) => title.includes(x) || proc.includes(x))) return 50;
  return 0;
}

function windowScore(w, want) {
  const q = String(want || '').toLowerCase().replace(/\.exe$/, '').trim();
  if (!q) return 0;
  const variants = Object.hasOwn(WINDOW_ALIASES, q) ? [q, WINDOW_ALIASES[q]] : [q];
  return Math.max(0, ...variants.map((v) => scoreWindow(w, v)));
}

// Windows come front first, so among equal matches the one sir used last wins.
export function bestWindow(windows, want) {
  let best = null;
  let bestScore = 0;
  for (const w of windows || []) {
    const s = windowScore(w, oneLine(want));
    if (s > bestScore) {
      best = w;
      bestScore = s;
    }
  }
  return best;
}

const publicWindow = (w) => ({
  title: w.title || '',
  process: w.process || '',
  pid: w.pid || 0,
  rect: w.rect || [0, 0, 0, 0],
  minimized: Boolean(w.minimized),
  focused: Boolean(w.focused),
});

const windowInfo = (w) => (w && w.hwnd !== 0 ? { title: w.title || '', process: w.process || '', pid: w.pid || 0, rect: w.rect || [0, 0, 0, 0] } : null);

function publicElement(e) {
  const out = { id: e.id, type: e.type, name: e.name || '' };
  if (e.value !== undefined && e.value !== null) out.value = e.value;
  out.rect = e.rect;
  if (e.enabled === false) out.enabled = false;
  if (e.focused === true) out.focused = true;
  return out;
}

// ---- the Computer

const CORNER = 2;
const STOPPED = 'Stopped: sir moved the mouse into the top-left corner (the emergency stop). Ask sir before using the mouse or keyboard again.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noop = () => {};
const CLICKS = { left_click: ['left', 1], right_click: ['right', 1], middle_click: ['middle', 1], double_click: ['left', 2], triple_click: ['left', 3] };
// Everything that moves the mouse, presses keys or changes the window in front. These go
// through sir's emergency corner stop; looking at the screen never does.
const ACTING = new Set([
  ...Object.keys(CLICKS), 'mouse_move', 'left_click_drag', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key',
  'click_element', 'click_text', 'focus_window',
]);
const THUMB_STEP = 12; // a thumbnail cell counts as changed when its brightness moved by more than this (of 255)
const MIME = { png: 'image/png', jpeg: 'image/jpeg' };
const EXT = { png: 'png', jpeg: 'jpg' };
const SHOT_FILE = /^(screen|zoom)-.+\.(png|jpe?g)$/i; // the pictures Ultron saves; prune() touches nothing else
const PRUNE_EVERY = 20; // captures between automatic clean-ups of the screenshots folder
const CACHE_MS = 600; // repeated looks within this window reuse the helper's expensive answer
const ZOOM_QUALITY = 85; // small text needs crisper JPEG than a whole-screen look
const UIA_MS = 10_000; // how long the helper gives UI Automation before giving up
const OBSERVE_MAX = 60;
const OBSERVE_ALL = 300;
const WINDOWS_MAX = 40;

const formatOf = (f) => (/^jpe?g$/i.test(String(f ?? '')) ? 'jpeg' : 'png');
const intIn = (v, fallback, lo, hi) => {
  const n = Math.round(Number(v));
  return v !== undefined && v !== null && v !== '' && Number.isFinite(n) ? clamp(n, lo, hi) : fallback;
};
const buttonOf = (b) => (b === 'right' || b === 'middle' ? b : 'left');
const hasElement = (p) => p.element !== undefined && p.element !== null && p.element !== '';
const centerOf = ([l, t, r, b]) => ({ x: Math.floor((l + r) / 2), y: Math.floor((t + b) / 2) });

function thumbBytes(t) {
  if (t instanceof Uint8Array) return t;
  if (typeof t === 'string' && t) return Buffer.from(t, 'base64');
  return null;
}

export class Computer {
  #queue = Promise.resolve();
  #seen = null; // the latest observe: { hwnd, byId: Map(id -> element) }
  #last = null; // the latest screenshot's area and thumbnail, for `changed`
  #captures = 0;
  #seq = 0;
  #version = 0; // bumped around acting steps so cached looks never outlive a change
  #observeCache = null; // { key, at, version, value, seen }
  #ocrCache = new Map(); // area key -> { at, version, value }
  #windowsCache = new Map(); // max -> { at, version, value }

  constructor({ helper, screenshotsDir, onActivity = () => {}, tier = HIRES, settleMs = 300, format = 'png', quality = 75, keepShots = 40, cacheMs = CACHE_MS }) {
    this.helper = helper;
    this.dir = screenshotsDir;
    this.tier = tier;
    this.onActivity = onActivity;
    this.settleMs = settleMs;
    this.format = formatOf(format);
    this.quality = intIn(quality, 75, 1, 100);
    this.keepShots = keepShots;
    this.cacheMs = intIn(cacheMs, CACHE_MS, 0, 60_000);
    this.geo = null;
    this.primary = null;
    this.lastSet = null;
    this.lastShown = null; // thumbnail of the screen the model last saw (kept by the computer tool)
    this.lastText = []; // the lines of the latest read_text
  }

  // Fraction (0..1) of thumbnail cells whose brightness differs by more than 12 of 255;
  // 1 when either thumbnail is missing.
  static diff(a, b) {
    const x = thumbBytes(a);
    const y = thumbBytes(b);
    if (!x || !y || !x.length || x.length !== y.length) return 1;
    let changed = 0;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > THUMB_STEP) changed++;
    return changed / x.length;
  }

  // Switches the screenshot size by name (low, medium, standard, high); unknown names keep it.
  setDetail(name) {
    const tier = SCREEN_TIERS[String(name ?? '').toLowerCase()];
    if (tier) this.tier = tier;
    return this.tier;
  }

  // Deletes all but the newest keepShots pictures in the screenshots folder. -> number deleted
  prune() {
    let names;
    try {
      names = readdirSync(this.dir).filter((n) => SHOT_FILE.test(n));
    } catch {
      return 0;
    }
    const shots = [];
    for (const name of names) {
      try {
        shots.push({ path: join(this.dir, name), name, t: statSync(join(this.dir, name)).mtimeMs });
      } catch { /* already gone */ }
    }
    shots.sort((a, b) => b.t - a.t || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    let removed = 0;
    for (const s of shots.slice(Math.max(0, Number(this.keepShots) || 0))) {
      try {
        unlinkSync(s.path);
        removed++;
      } catch { /* in use or gone: next time */ }
    }
    return removed;
  }

  screenshot(mode = 'primary', opts = {}) {
    return this.act('screenshot', { ...opts, screen: mode });
  }

  // One action at a time: the mouse is shared by every chat, so actions never interleave.
  // A wait holds nobody up, so it runs outside the line.
  act(action, p = {}, opts = {}) {
    const params = p && typeof p === 'object' ? p : {};
    const signal = opts?.signal || null;
    if (action === 'wait') return this.#wait(params, { signal });
    const run = this.#queue.then(() => this.#run(action, params, { signal }));
    this.#queue = run.then(noop, noop);
    return run;
  }

  #abortError() {
    return new Error('Stopped.');
  }

  async #naptime(ms, signal) {
    if (signal?.aborted) throw this.#abortError();
    await new Promise((done, bad) => {
      let timer = null;
      const onAbort = () => {
        clearTimeout(timer);
        bad(this.#abortError());
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        done();
      }, ms);
      timer.unref?.();
    });
  }

  async #wait(p, { signal } = {}) {
    const ms = clamp(Number(p.duration ?? p.seconds ?? p.ms / 1000) || 1, 0, 30) * 1000;
    await this.#naptime(ms, signal);
    return { done: 'wait' };
  }

  async #run(action, p, { signal } = {}) {
    const releasing = action === 'left_mouse_up'; // always allowed so Stop never leaves the button held
    if (signal?.aborted && !releasing) throw this.#abortError();
    switch (action) {
      case 'screenshot': return this.#screenshot(p);
      case 'zoom': return this.#zoom(p);
      case 'observe': return this.#observe(p);
      case 'read_text': return this.#readText(p);
      case 'windows': return this.#windows(p);
      case 'cursor_position': return this.#cursorPosition();
      default:
        if (!ACTING.has(action)) throw new Error(`Unknown action "${action}"`);
    }
    if (!releasing) await this.#emergencyStop();
    // A window named on any acting step comes to the front first, so type, key and
    // clicks land in the app the model meant instead of whatever had focus.
    let focused = null;
    if (!releasing && action !== 'focus_window' && typeof p.window === 'string' && p.window.trim()) {
      if (hasElement(p)) throw new Error('Use focus_window first, then observe, then click_element: focusing a window clears the element ids.');
      focused = (await this.#focusWindow({ window: p.window })).focused;
      this.#forgetLook();
    }
    if (focused && !releasing) await this.#emergencyStop(); // sir's corner still wins after a window switch
    this.#forgetLook();
    let result;
    try {
      result = await this.#perform(action, p);
    } finally {
      this.#forgetLook(); // the screen may have changed, even if the action failed part-way
    }
    if (signal?.aborted && !releasing) throw this.#abortError();
    this.onActivity(action);
    if (this.settleMs) await this.#naptime(this.settleMs, releasing ? null : signal);
    return { ...(result || { done: action }), ...(focused ? { focused } : {}) };
  }

  // A cached look is only trusted for a moment and only until the next acting step.
  #fresh(entry) {
    return Boolean(entry) && this.cacheMs > 0 && entry.version === this.#version && Date.now() - entry.at <= this.cacheMs;
  }

  #forgetLook() {
    this.#version += 1;
    this.#observeCache = null;
    this.#ocrCache.clear();
    this.#windowsCache.clear();
  }

  #copyLook(v) {
    return {
      window: v.window ? { ...v.window } : null,
      elements: v.elements.map((e) => ({ ...e, rect: Array.isArray(e.rect) ? [...e.rect] : e.rect })),
      total: v.total,
      truncated: v.truncated,
    };
  }

  #copyWindows(list) {
    return list.map((w) => ({ ...w, rect: Array.isArray(w.rect) ? [...w.rect] : w.rect }));
  }

  async #perform(action, p) {
    if (CLICKS[action]) {
      const [button, count] = CLICKS[action];
      await this.#aim(p, { required: false });
      await this.#click(button, count, p.text);
      return null;
    }
    switch (action) {
      case 'click_element': {
        if (!hasElement(p)) throw new Error('Give element: an id from observe.');
        const el = await this.#liveElement(p.element);
        if (el.enabled === false) throw new Error(`Element ${el.id} ${el.type || 'element'}${el.name ? ` "${el.name}"` : ''} is disabled, so it cannot be clicked.`);
        await this.#moveToPoint(centerOf(el.rect));
        await this.#click(buttonOf(p.button), intIn(p.count, 1, 1, 3), p.text);
        return { clicked: { id: el.id, type: el.type, name: el.name } };
      }
      case 'click_text':
        return this.#clickText(p);
      case 'focus_window':
        return this.#focusWindow(p);
      case 'mouse_move':
        await this.#aim(p, { required: true });
        return null;
      case 'left_mouse_down':
        await this.helper.call('down', { button: 'left' });
        return null;
      case 'left_mouse_up':
        await this.helper.call('up', { button: 'left' });
        return null;
      case 'left_click_drag':
        await this.#moveTo(p.start_coordinate);
        await this.helper.call('down', { button: 'left' });
        try {
          await this.#moveTo(p.coordinate);
        } finally {
          await this.helper.call('up', { button: 'left' }); // never leave the button held
        }
        return null;
      case 'scroll': {
        const d = String(p.scroll_direction ?? 'down').trim().toLowerCase();
        if (!['up', 'down', 'left', 'right'].includes(d)) throw new Error('scroll_direction must be up, down, left or right.');
        const rawAmount = p.scroll_amount === undefined || p.scroll_amount === null || p.scroll_amount === '' ? 3 : Number(p.scroll_amount);
        if (!Number.isFinite(rawAmount) || rawAmount <= 0) throw new Error('scroll_amount must be a whole number of notches from 1 to 50.');
        const n = clamp(Math.round(rawAmount), 1, 50);
        if (hasElement(p) || p.coordinate) await this.#aim(p, { required: true });
        else {
          // Aim at the focused window's center, so the wheel does not scroll whatever happens
          // to sit under an old cursor position.
          let f = null;
          try { f = await this.helper.call('focus'); } catch { /* no focus info: keep old aim */ }
          const r = Array.isArray(f?.rect) && f.rect.length === 4 ? f.rect : null;
          if (r && r[2] > r[0] && r[3] > r[1]) await this.#moveToPoint(centerOf(r));
        }
        await this.helper.call('wheel', { dx: d === 'right' ? n : d === 'left' ? -n : 0, dy: d === 'up' ? n : d === 'down' ? -n : 0 });
        return null;
      }
      case 'type': {
        const text = String(p.text ?? p.value ?? p.content ?? '');
        if (!text) throw new Error('Give text to type.');
        await this.helper.call('text', { text });
        return null;
      }
      case 'key':
        await this.helper.call('keys', { vks: parseKeys(p.text ?? p.key ?? p.keys) });
        return null;
      default:
        throw new Error(`Unknown action "${action}"`);
    }
  }

  // ---- looking

  async #screenshot(p) {
    const s = await this.helper.call('screen');
    this.primary = s.primary;
    const b = p.screen === 'all' ? s.virtual : s.primary;
    const [outW, outH] = resizedSize(b.width, b.height, this.tier);
    const format = formatOf(p.format ?? this.format);
    const quality = intIn(p.quality, this.quality, 1, 100);
    const path = this.#shotPath('screen', format);
    const r = await this.helper.call('capture', { path, left: b.left, top: b.top, width: b.width, height: b.height, outW, outH, format, quality });
    this.geo = { left: b.left, top: b.top, screenW: b.width, screenH: b.height, imageW: outW, imageH: outH };
    const thumb = typeof r?.thumb === 'string' && r.thumb ? r.thumb : null;
    const area = `${b.left},${b.top},${b.width},${b.height}`;
    const changed = this.#last && this.#last.area === area ? Computer.diff(this.#last.thumb, thumb) : 1;
    this.#last = { area, thumb };
    this.#captured();
    return { path, imageW: outW, imageH: outH, mime: MIME[format], thumb, changed };
  }

  // A closer look at part of the latest screenshot, at the screen's own detail (shrunk only
  // to fit STANDARD). Clicks keep using the screenshot's coordinates.
  async #zoom(p) {
    if (!this.geo) throw new Error('Take a screenshot first, so zoom knows where to look.');
    const r = regionToScreen(p.region, this.geo);
    const [outW, outH] = resizedSize(r.width, r.height, STANDARD);
    const format = formatOf(p.format ?? this.format);
    const quality = intIn(p.quality, Math.max(this.quality, ZOOM_QUALITY), 1, 100);
    const path = this.#shotPath('zoom', format);
    await this.helper.call('capture', { path, left: r.left, top: r.top, width: r.width, height: r.height, outW, outH, format, quality });
    this.#captured();
    return { path, imageW: outW, imageH: outH, mime: MIME[format], region: r.region };
  }

  // The window in front and its controls (UI Automation), numbered for click_element.
  // max 0 only names the window, which is cheap.
  async #observe(p) {
    const all = p.all === true;
    const max = intIn(p.max, all ? OBSERVE_ALL : OBSERVE_MAX, 0, OBSERVE_ALL);
    if (max === 0) {
      const w = await this.helper.call('focus');
      return { window: windowInfo(w), elements: [], total: 0, truncated: false };
    }
    const key = `${all ? 1 : 0}:${max}`;
    if (this.#observeCache && this.#observeCache.key === key && this.#fresh(this.#observeCache)) {
      this.#seen = this.#observeCache.seen;
      return this.#copyLook(this.#observeCache.value);
    }
    const r = await this.helper.call('uia', { max, all, timeoutMs: UIA_MS });
    const elements = (r.elements || []).map(publicElement);
    const seen = { hwnd: r.window?.hwnd ?? null, byId: new Map(elements.map((e) => [Number(e.id), e])) };
    this.#seen = seen;
    const value = { window: windowInfo(r.window), elements, total: Number(r.total) || elements.length, truncated: Boolean(r.truncated) };
    if (this.cacheMs > 0) this.#observeCache = { key, at: Date.now(), version: this.#version, value, seen };
    return this.#copyLook(value);
  }

  // Words on screen (Windows OCR): the window in front, the primary screen (all), or a
  // region of the latest screenshot. Rectangles are real screen pixels.
  async #readText(p) {
    const r = await this.#ocr(await this.#ocrArea(p, 'read_text'));
    return { lines: r.lines.map(({ text, rect }) => ({ text, rect: Array.isArray(rect) ? [...rect] : rect })), ms: r.ms };
  }

  async #windows(p) {
    const max = intIn(p.max, WINDOWS_MAX, 1, 100);
    const hit = this.#windowsCache.get(max);
    if (this.#fresh(hit)) return { windows: this.#copyWindows(hit.value) };
    const r = await this.helper.call('windows', { max });
    const windows = (r.windows || []).map(publicWindow);
    if (this.cacheMs > 0) this.#windowsCache.set(max, { at: Date.now(), version: this.#version, value: windows });
    return { windows: this.#copyWindows(windows) };
  }

  async #cursorPosition() {
    const pos = await this.helper.call('cursor');
    if (!this.geo) return pos;
    return { x: Math.round(((pos.x - this.geo.left) * this.geo.imageW) / this.geo.screenW), y: Math.round(((pos.y - this.geo.top) * this.geo.imageH) / this.geo.screenH) };
  }

  async #ocr(area, { cache = true } = {}) {
    const key = JSON.stringify(area);
    if (cache) {
      const hit = this.#ocrCache.get(key);
      if (this.#fresh(hit)) {
        this.lastText = hit.value.lines;
        return hit.value;
      }
    }
    const r = await this.helper.call('ocr', area);
    const lines = (r.lines || [])
      .map((l) => ({ text: oneLine(l.text), rect: l.rect, words: l.words }))
      .filter((l) => l.text); // OCR sometimes returns blank boxes: they are not useful text
    this.lastText = lines;
    const value = { lines, ms: r.ms, area: r.area };
    if (cache && this.cacheMs > 0) this.#ocrCache.set(key, { at: Date.now(), version: this.#version, value });
    return value;
  }

  async #ocrArea(p, what) {
    if (p.region !== undefined && p.region !== null) {
      if (!this.geo) throw new Error(`Take a screenshot first, so ${what} knows where to look.`);
      const r = regionToScreen(p.region, this.geo);
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    }
    if (p.screen === 'all') return this.#virtualArea();
    if (p.all === true) return this.#primaryArea();
    return {}; // the window in front
  }

  async #primaryArea() {
    if (!this.primary) this.primary = (await this.helper.call('screen')).primary;
    const s = this.primary;
    return { left: s.left, top: s.top, width: s.width, height: s.height };
  }

  async #virtualArea() {
    if (!this.virtual) {
      const s = await this.helper.call('screen');
      this.virtual = s.virtual || s.primary;
      if (!this.primary) this.primary = s.primary;
    }
    const s = this.virtual;
    return { left: s.left, top: s.top, width: s.width, height: s.height };
  }

  #captured() {
    this.#captures++;
    if (this.keepShots > 0 && this.#captures % PRUNE_EVERY === 0) this.prune();
  }

  #shotPath(kind, format) {
    mkdirSync(this.dir, { recursive: true });
    this.#seq = (this.#seq + 1) % 1000;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return join(this.dir, `${kind}-${stamp}-${String(this.#seq).padStart(3, '0')}.${EXT[format]}`);
  }

  // ---- acting

  async #emergencyStop() {
    const pos = await this.helper.call('cursor');
    const p = this.primary || { left: 0, top: 0 };
    const inCorner = pos.x <= p.left + CORNER && pos.y <= p.top + CORNER;
    // Only a move Ultron just made explains a corner cursor: a move from long ago does not
    // disarm the stop when sir pushes the mouse into the corner later.
    const recent = Number.isFinite(this.lastSetAt) && Date.now() - this.lastSetAt < 2000;
    const ultronPutItThere = recent && this.lastSet && Math.abs(this.lastSet.x - pos.x) <= 1 && Math.abs(this.lastSet.y - pos.y) <= 1;
    if (inCorner && !ultronPutItThere) throw new Error(STOPPED);
  }

  #point(coord) {
    if (!this.geo) throw new Error('Take a screenshot first, so clicks land where you looked.');
    if (!Array.isArray(coord) || coord.length !== 2 || !coord.every(Number.isFinite)) throw new Error('Give coordinate as [x, y] from your latest screenshot');
    return toScreen(coord, this.geo);
  }

  async #moveTo(coord) {
    await this.#moveToPoint(this.#point(coord));
  }

  async #moveToPoint(pt) {
    await this.helper.call('move', { x: pt.x, y: pt.y, smooth: true });
    this.lastSet = pt;
    this.lastSetAt = Date.now();
  }

  // Puts the cursor on the target: an element from observe, or a point on the latest
  // screenshot. A click with neither lands where the cursor is, after a fresh look.
  async #aim(p, { required }) {
    if (hasElement(p)) {
      const el = await this.#liveElement(p.element);
      await this.#moveToPoint(centerOf(el.rect));
      return el;
    }
    if (p.coordinate !== undefined && p.coordinate !== null) await this.#moveTo(p.coordinate);
    else if (required) this.#point(p.coordinate);
    else this.#point([0, 0]); // still require a fresh look before clicking blind
    return null;
  }

  // An element from the latest observe, if its window is still the one in front.
  async #liveElement(id) {
    const el = this.#seen?.byId.get(Number(id));
    if (!el) throw new Error(`No element ${id}: run observe again (the screen may have changed).`);
    if (!this.#seen.hwnd) return el;
    const front = await this.helper.call('focus');
    if (front?.hwnd !== this.#seen.hwnd) {
      this.#seen = null;
      throw new Error(`No element ${id}: the window in front changed, so run observe again.`);
    }
    return el;
  }

  async #click(button, count, keys) {
    const hold = keys ? parseKeys(keys) : [];
    await this.helper.call('click', hold.length ? { button, count, hold } : { button, count });
  }

  // Reads the screen afresh and clicks the best match: the window in front first, then
  // the whole primary screen.
  async #clickText(p) {
    const want = oneLine(p.text);
    if (!want) throw new Error('Give text: the words to click, as they appear on screen.');
    let read = await this.#ocr(await this.#ocrArea(p, 'click_text'), { cache: false }); // a click must use the screen as it is now
    let found = findText(read.lines, want, p.occurrence);
    if (!found.hit && p.region == null && p.all !== true) {
      const screen = await this.#primaryArea();
      const a = read.area;
      const coversScreen = Array.isArray(a) && a[0] <= screen.left && a[1] <= screen.top && a[2] >= screen.left + screen.width && a[3] >= screen.top + screen.height;
      if (!coversScreen) {
        read = await this.#ocr(screen, { cache: false });
        found = findText(read.lines, want, p.occurrence);
      }
    }
    if (!found.hit) {
      if (found.count) {
        const n = Math.round(Number(p.occurrence));
        const range = Number.isFinite(n) && n >= 1 ? `; occurrence ${n} is out of range` : '';
        throw new Error(`Found "${want}" only ${found.count} time${found.count === 1 ? '' : 's'} on screen${range}.`);
      }
      throw new Error(`Couldn't find "${want}" on screen.`);
    }
    await this.#emergencyStop(); // reading took a moment: check sir's corner again
    await this.#moveToPoint(centerOf(found.hit.rect));
    await this.#click(buttonOf(p.button), intIn(p.count, 1, 1, 3));
    return { clicked: { text: found.hit.text, rect: found.hit.rect } };
  }

  async #focusWindow(p) {
    const want = oneLine(p.window);
    if (!want) throw new Error('Give window: part of its title or its app name (see windows).');
    const list = (await this.helper.call('windows', { max: 100 })).windows || [];
    const w = bestWindow(list, want);
    if (!w) {
      const open = list.slice(0, 8).map((x) => `"${x.title}" (${x.process || '?'})`).join(', ');
      throw new Error(`No open window matches "${want}".${open ? ` Open: ${open}.` : ''}`);
    }
    const r = await this.helper.call('focus_window', { hwnd: w.hwnd });
    if (!r?.ok) throw new Error(`Windows wouldn't bring "${w.title}" to the front. Try clicking it on the taskbar.`);
    const now = r.window && r.window.hwnd ? r.window : w;
    return { focused: { title: now.title || '', process: now.process || '' } };
  }
}
