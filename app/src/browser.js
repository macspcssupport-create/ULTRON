// Ultron's own browser: a private, headless Edge/Chrome that Ultron drives and
// sir watches live in the Browser panel (and can click into, too).
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { resolve, win32 } from 'node:path';

export const VIEWPORT = { width: 1280, height: 800 };
const MAX_TEXT = 8000; // characters of page text one read returns
const MAX_SNAPSHOT = 8000; // characters of the accessibility snapshot one read returns
const MAX_CONSOLE = 200; // console messages kept
const PROBLEMS = new Set(['error', 'warning', 'pageerror', 'assert']);
const MAX_WAIT_MS = 15000; // longest a browser wait may ask for
const DEFAULT_CONDITION_WAIT_MS = 8000; // wait for selector or text when no timeout is given
const isTimeoutError = (e) => e?.name === 'TimeoutError' || /timeout|timed out/i.test(String(e?.message || ''));

// "e12", "[ref=e12]" or "ref=e12" -> "e12" (frames give refs like "f1e3").
const refId = (ref) => String(ref ?? '').trim().replace(/^\[?\s*(ref\s*=\s*)?/i, '').replace(/\s*\]$/, '');

// At most cap characters, ending on a whole line when one fits.
export function cutAtLine(text, cap) {
  const s = String(text ?? '');
  if (s.length <= cap) return s;
  const end = s.lastIndexOf('\n', cap);
  return s.slice(0, end > 0 ? end : cap);
}

export function toFileUrl(p) {
  const s = String(p).replace(/\\/g, '/');
  const withRoot = /^[a-z]:\//i.test(s) ? `/${s}` : s;
  // Encode each part, so a literal % or # in a file name is not read as an escape.
  const encoded = withRoot
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
    .replace(/^\/([A-Za-z])%3A(?=\/|$)/, '/$1:');
  return `file://${encoded}`;
}

export function normalizeUrl(input, { cwd = process.cwd(), exists = existsSync } = {}) {
  const s = String(input ?? '').trim();
  if (!s) throw new Error('Give a URL or a file path');
  if (/^(https?|file|about|data|chrome|edge):/i.test(s)) return s;
  if (/^[a-z]:[\\/]/i.test(s) || s.startsWith('/')) return toFileUrl(s);
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(s)) return `http://${s}`;
  // A relative file path that exists in the working folder (index.html, ./page.html,
  // pages/about.html) is a local file, not a web search for its name.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    try {
      const full = resolve(cwd, s);
      if (exists(full)) return toFileUrl(full);
    } catch {
      // a path the OS rejects is not a local file
    }
  }
  return `https://${s}`;
}

export function browserLaunchOptions(platform = process.platform, env = process.env) {
  if (env.ULTRON_BROWSER_PATH) return { executablePath: env.ULTRON_BROWSER_PATH };
  if (platform === 'win32') return { channel: 'msedge' };
  return { channel: 'chrome' };
}

const isRoot = () => typeof process.getuid === 'function' && process.getuid() === 0;

// Where the browser Ultron drives should be: Edge on Windows, Chrome elsewhere.
export function browserExecutable({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  if (env.ULTRON_BROWSER_PATH) return exists(env.ULTRON_BROWSER_PATH) ? env.ULTRON_BROWSER_PATH : null;
  const candidates = platform === 'win32'
    ? [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean).map((d) => win32.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
    : platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
  return candidates.find((p) => exists(p)) || null;
}

// Systems check: start a throwaway browser and close it again (never Ultron's own profile).
export async function probeBrowser({ env = process.env, platform = process.platform } = {}) {
  const browser = await chromium.launch({
    headless: true,
    chromiumSandbox: !isRoot(),
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    ...browserLaunchOptions(platform, env),
  });
  try {
    return { ok: true, version: browser.version() };
  } finally {
    await browser.close();
  }
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const settle = (page) => page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {}).then(() => delay(250));

// Heavy sites (YouTube and other script-built apps) finish DOMContentLoaded while the
// body is still an empty shell: their words arrive a moment later. After a navigation,
// wait until the page has text and has stopped changing, or, for a page with no words,
// until it has loaded plus a short grace. Every wait is bounded, so a slow or endless
// page never holds open() for long.
const CONTENT_WAIT_MS = 3500; // longest wait for a page's first words
const CONTENT_QUIET_MS = 200; // text and element count must stay the same this long
const CONTENT_POLL_MS = 80;
const EMPTY_PAGE_GRACE_MS = 700; // a page with no words gets this long after load to draw some

const LOADING_TEXT = /^(?:loading|please wait|just a moment|one moment|redirecting|connecting|initializing|starting)\b[\s.…!-]*$/i;

async function settleContent(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
  const started = Date.now();
  let last = null;
  let stableSince = started;
  let loadedSince = 0;
  while (Date.now() - started < CONTENT_WAIT_MS) {
    let p;
    try {
      p = await page.evaluate(() => {
        const body = document.body;
        const text = body ? String(body.innerText || '').trim() : '';
        return { text, count: text.length + (body ? body.getElementsByTagName('*').length : 0), loaded: document.readyState === 'complete' };
      });
    } catch {
      break; // the page closed or started another navigation
    }
    // A "Loading…" placeholder is not the page's words: wait for the real content.
    const placeholder = LOADING_TEXT.test(p.text) || (!p.loaded && p.text.length < 60 && /loading|please wait/i.test(p.text));
    const words = p.text.length > 0 && !placeholder;
    const sig = `${words}|${p.count}|${p.loaded}`;
    if (sig !== last) {
      last = sig;
      stableSince = Date.now();
    }
    if (p.loaded && !loadedSince) loadedSince = Date.now();
    const quiet = Date.now() - stableSince >= CONTENT_QUIET_MS;
    if (quiet && words) break;
    if (quiet && loadedSince && Date.now() - loadedSince >= EMPTY_PAGE_GRACE_MS) break;
    await delay(CONTENT_POLL_MS);
  }
  await delay(80);
}

export class UltronBrowser {
  constructor({ profileDir, launchOptions = browserLaunchOptions(), onState, log } = {}) {
    this.profileDir = profileDir;
    this.launchOptions = launchOptions;
    this.onState = onState || (() => {});
    this.log = log || (() => {});
    this.context = null;
    this.page = null;
    this.starting = null;
    this.console = [];
    this.consoleSeq = 0; // number of the newest console message
    this.seenProblems = 0; // errors and warnings up to this number were already handed to Ultron
    this.seenAll = 0; // every message up to this number was already handed to Ultron
    this.viewers = new Set();
    this.cdp = null;
    this.queue = Promise.resolve();
    this.rev = 0;
    this.cache = { snap: null, text: new Map(), shot: null };
  }

  #invalidate() {
    this.rev += 1;
    this.cache.snap = null;
    this.cache.text.clear();
    this.cache.shot = null;
  }

  // A cheap page fingerprint: URL plus DOM mutations since the last read. A small
  // MutationObserver is installed once per document, so the expensive snapshot or
  // text read is reused only while nothing on the page has changed.
  async #pageStamp() {
    if (!this.isOpen) return '';
    try {
      return await this.page.evaluate(() => {
        if (!window.__ultronWatch) {
          const watch = { rev: 0 };
          try {
            new MutationObserver((list) => { watch.rev += list.length; }).observe(document.documentElement || document, { subtree: true, childList: true, characterData: true, attributes: true });
          } catch { /* a page without DOM mutation support still gets action invalidations */ }
          window.__ultronWatch = watch;
        }
        return `${location.href}|${window.__ultronWatch.rev}`;
      });
    } catch {
      return '';
    }
  }

  #cacheKey(stamp) {
    return `${this.rev}|${stamp}`;
  }

  // Ultron's actions and sir's panel input share one page: run them one at a time, in order.
  #serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  get isOpen() {
    return Boolean(this.page && !this.page.isClosed());
  }

  async ensure() {
    if (this.isOpen) return;
    if (this.starting) return this.starting;
    this.starting = (async () => {
      this.context = await chromium.launchPersistentContext(this.profileDir, {
        headless: true,
        viewport: VIEWPORT,
        deviceScaleFactor: 1,
        chromiumSandbox: !isRoot(),
        // Ultron's core decides when to shut down (and closes this browser itself).
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
        args: ['--no-first-run', '--no-default-browser-check'],
        ...this.launchOptions,
      });
      this.context.on('page', (p) => { this.#adopt(p).catch((e) => this.log(`browser adopt: ${e.message}`)); });
      this.context.on('close', () => {
        this.context = null;
        this.page = null;
        this.cdp = null;
        this.onState({ open: false });
      });
      await this.#adopt(this.context.pages()[0] || (await this.context.newPage()));
    })();
    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  async #adopt(page) {
    this.page = page;
    this.#invalidate();
    page.on('console', (m) => this.#note(m.type(), m.text()));
    page.on('pageerror', (e) => this.#note('pageerror', e.message));
    page.on('framenavigated', (f) => { if (f === page.mainFrame()) { this.#invalidate(); this.#emitState(); } });
    page.on('domcontentloaded', () => this.#invalidate());
    page.on('load', () => this.#invalidate());
    page.on('close', () => { if (this.page === page) { this.page = this.context?.pages().at(-1) || null; this.#invalidate(); this.#emitState(); } });
    if (this.viewers.size) await this.#startScreencast();
    this.#emitState();
  }

  #note(type, text) {
    this.consoleSeq += 1;
    this.console.push({ type, text: String(text).slice(0, 2000), at: Date.now(), seq: this.consoleSeq });
    if (this.console.length > MAX_CONSOLE) this.console.splice(0, this.console.length - MAX_CONSOLE);
  }

  async #emitState() {
    if (!this.isOpen) return this.onState({ open: false });
    const title = await this.page.title().catch(() => '');
    return this.onState({ open: true, url: this.page.url(), title });
  }

  async state() {
    if (!this.isOpen) return { open: false };
    return { open: true, url: this.page.url(), title: await this.page.title().catch(() => '') };
  }

  open(url) {
    return this.#serial(() => this.#openNow(url));
  }

  async #openNow(url) {
    await this.ensure();
    const target = normalizeUrl(url);
    this.#invalidate();
    try {
      await this.page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });
    } catch (e) {
      throw new Error(`Could not open ${target}: ${String(e?.message || e).split('\n')[0]}`);
    }
    await settleContent(this.page);
    this.#invalidate();
    return this.state();
  }

  click(args) {
    return this.#serial(() => this.#clickNow(args));
  }

  // The element a ref (from the latest read) or a Playwright selector points at, or null.
  // A ref the page no longer has fails at once instead of waiting out the timeout.
  async #target({ ref, selector }) {
    if (ref) {
      const id = refId(ref);
      const loc = typeof this.page.getByRef === 'function' ? this.page.getByRef(id) : this.page.locator(`aria-ref=${id}`);
      if (!(await loc.count())) throw new Error(`No element [ref=${id}] on the page now: read the page again for fresh refs`);
      return loc;
    }
    if (!selector) return null;
    let loc;
    try {
      loc = this.page.locator(selector).first();
      if (!(await loc.count())) throw new Error(`No element matches selector "${selector}" on the page now`);
    } catch (e) {
      if (/^No element matches selector/.test(e?.message || '')) throw e;
      throw new Error(`Bad selector "${selector}": ${String(e?.message || e).split('\n')[0]}`);
    }
    return loc;
  }

  async #clickNow({ ref, selector, x, y, button = 'left', clickCount = 1 } = {}) {
    await this.ensure();
    const loc = await this.#target({ ref, selector });
    this.#invalidate();
    if (loc) await loc.click({ button, clickCount, timeout: 15000 });
    else if (Number.isFinite(x) && Number.isFinite(y)) await this.page.mouse.click(x, y, { button, clickCount });
    else throw new Error('Give a ref or selector, or x and y from the latest browser screenshot');
    await settle(this.page);
    this.#invalidate();
    return this.state();
  }

  type(args) {
    return this.#serial(() => this.#typeNow(args));
  }

  async #firstVisible(selector, limit = 25) {
    const all = this.page.locator(selector);
    const n = Math.min(await all.count().catch(() => 0), limit);
    for (let i = 0; i < n; i += 1) {
      const loc = all.nth(i);
      if (await loc.isVisible().catch(() => false)) return loc;
    }
    return null;
  }

  // The first visible text field on the page, preferring search boxes. Used when a
  // small model forgets the target or passes an old selector.
  async #findEditable() {
    const search = [
      'input[type="search"]',
      'input[name="q"]',
      'textarea[name="q"]',
      '[role="searchbox"]',
      '[role="combobox"]',
    ];
    for (const sel of search) {
      const loc = await this.#firstVisible(sel, 10);
      if (loc) return loc;
    }
    const generic = 'textarea, input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="image"]):not([type="range"]):not([type="color"])';
    const field = await this.#firstVisible(generic, 30);
    if (field) return field;
    return this.#firstVisible('[contenteditable="true"], [contenteditable=""]', 10);
  }

  async #activeEditable() {
    try {
      return await this.page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body || el === document.documentElement) return false;
        if (el.isContentEditable) return true;
        const tag = el.tagName;
        if (tag === 'TEXTAREA') return !el.readOnly && !el.disabled;
        if (tag !== 'INPUT') return false;
        const type = String(el.getAttribute('type') || 'text').toLowerCase();
        const bad = ['hidden', 'button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'];
        return !bad.includes(type) && !el.readOnly && !el.disabled;
      });
    } catch {
      return false;
    }
  }

  async #isEditable(loc) {
    return await loc.evaluate((el) => {
      if (!el) return false;
      if (el.isContentEditable) return true;
      const tag = el.tagName;
      if (tag === 'TEXTAREA') return !el.readOnly && !el.disabled;
      if (tag !== 'INPUT') return false;
      const type = String(el.getAttribute('type') || 'text').toLowerCase();
      const bad = ['hidden', 'button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color'];
      return !bad.includes(type) && !el.readOnly && !el.disabled;
    }).catch(() => false);
  }

  // The field browser type should use. Refs stay strict (a stale one fails at once);
  // a bad selector, a selector that is not a text field, or missing focus falls back to
  // the page's visible text field.
  async #typeTarget({ ref, selector }) {
    if (ref) return this.#target({ ref });
    if (selector) {
      let found = false;
      try {
        const loc = this.page.locator(selector).first();
        await loc.waitFor({ state: 'visible', timeout: 1200 });
        found = true;
        if (await this.#isEditable(loc)) return loc;
      } catch {
        // selector was not found: fall through to the page text field below
      }
      const field = await this.#findEditable();
      if (field) {
        this.log(`browser type: selector "${selector}" ${found ? 'is not a text field' : 'not found'}; used the page text field instead`);
        return field;
      }
      if (found) throw new Error(`Selector "${selector}" is not a text field, and the page has no text field to type into`);
      throw new Error(`No element matches selector "${selector}" on the page now, and the page has no text field to type into`);
    }
    if (await this.#activeEditable()) return null;
    const field = await this.#findEditable();
    if (field) {
      this.log('browser type: focused the page text field');
      return field;
    }
    throw new Error('No text field is focused. Read the page and pass ref or selector.');
  }

  async #typeNow({ text, ref, selector, submit = false, clear = false } = {}) {
    await this.ensure();
    const value = String(text ?? '');
    const loc = await this.#typeTarget({ ref, selector });
    this.#invalidate();
    if (loc) {
      const editable = await this.#isEditable(loc);
      if (!editable) {
        // Not a text field: keep the old click-and-type behavior rather than filling it.
        await loc.click({ timeout: 15000 });
        await this.page.keyboard.type(value, { delay: 8 });
      } else {
        let filled = false;
        try {
          const tag = await loc.evaluate((el) => (el.isContentEditable ? 'contenteditable' : el.tagName)).catch(() => '');
          if (tag === 'contenteditable') {
            if (clear) await loc.fill('', { timeout: 15000 });
            await loc.click({ timeout: 15000 });
            if (clear) await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
            await this.page.keyboard.type(value, { delay: 8 });
          } else {
            // fill sets the value in one go (good for React and Google inputs). With
            // clear:false, text adds to what is already in the field, as typing did.
            const current = clear ? '' : await loc.inputValue({ timeout: 2000 }).catch(() => '');
            if (clear) await loc.fill('', { timeout: 15000 });
            await loc.fill(current + value, { timeout: 15000 });
          }
          filled = true;
        } catch {
          filled = false;
        }
        if (!filled) {
          await loc.click({ timeout: 15000 });
          if (clear) await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
          await this.page.keyboard.type(value, { delay: 8 });
        }
      }
    } else {
      // Focus is already in a text field: keep the old behavior (typing at the caret).
      if (clear) await this.page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await this.page.keyboard.type(value, { delay: 8 });
    }
    if (submit) {
      const before = this.page.url();
      if (loc) await loc.press('Enter', { timeout: 5000 }).catch(() => this.page.keyboard.press('Enter'));
      else await this.page.keyboard.press('Enter');
      // A search box usually navigates; a form may update the page in place. Wait a
      // moment for a URL change, then let the page settle either way.
      await Promise.race([
        this.page.waitForURL((u) => String(u) !== before, { timeout: 4000 }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 600)),
      ]);
    }
    await settle(this.page);
    this.#invalidate();
    return this.state();
  }

  select(args) {
    return this.#serial(() => this.#selectNow(args));
  }

  // Choose an option in a <select> dropdown by value, visible label, or 0-based index.
  async #selectNow({ ref, selector, value, label, index } = {}) {
    await this.ensure();
    const loc = await this.#target({ ref, selector });
    if (!loc) throw new Error('Give a ref (from browser read) or selector for the dropdown');
    const info = await loc.evaluate((el) => ({
      tag: String(el.tagName || '').toLowerCase(),
      options: Array.from(el.options || []).map((o, i) => ({
        index: i,
        value: o.value,
        label: String(o.label || o.textContent || '').replace(/\s+/g, ' ').trim(),
        disabled: Boolean(o.disabled),
      })),
    })).catch(() => null);
    if (!info) throw new Error('That element could not be read as a dropdown');
    if (info.tag !== 'select') throw new Error(`That element is not a dropdown (<select>); it is <${info.tag || 'unknown'}>`);
    const hasValue = value !== undefined && value !== null;
    const hasLabel = label !== undefined && label !== null && String(label).trim() !== '';
    const hasIndex = index !== undefined && index !== null && index !== '';
    if (!hasValue && !hasLabel && !hasIndex) throw new Error('Say which option to choose: value, label or index');
    const opts = info.options;
    const listOpts = () => {
      if (!opts.length) return 'it has no options';
      const shown = opts.slice(0, 6).map((o) => `${o.index}: "${o.label}" (value "${o.value}")${o.disabled ? ' [disabled]' : ''}`).join(', ');
      return `Options: ${shown}${opts.length > 6 ? `, …(${opts.length - 6} more)` : ''}`;
    };
    let chosen = null;
    if (hasValue) {
      chosen = opts.find((o) => o.value === String(value)) || null;
    } else if (hasLabel) {
      const want = String(label).replace(/\s+/g, ' ').trim().toLowerCase();
      chosen = opts.find((o) => o.label.toLowerCase() === want || o.value.toLowerCase() === want) || null;
      if (!chosen) {
        const loose = opts.filter((o) => o.label.toLowerCase().includes(want));
        if (loose.length === 1) chosen = loose[0];
      }
    } else {
      const n = Number(index);
      if (!Number.isInteger(n)) throw new Error(`Index must be a whole number from 0; got "${index}"`);
      chosen = opts.find((o) => o.index === n) || null;
    }
    if (!chosen) {
      const what = hasValue ? `value "${value}"` : hasLabel ? `label "${label}"` : `index ${index}`;
      throw new Error(`No option with ${what} in this dropdown. ${listOpts()}`);
    }
    if (chosen.disabled) throw new Error(`Option "${chosen.label}" (index ${chosen.index}) is disabled. ${listOpts()}`);
    await loc.selectOption({ index: chosen.index }, { timeout: MAX_WAIT_MS });
    await settle(this.page);
    this.#invalidate();
    return { ...(await this.state()), chosen: { index: chosen.index, value: chosen.value, label: chosen.label } };
  }

  hover(args) {
    return this.#serial(() => this.#hoverNow(args));
  }

  // Move the mouse over a ref or selector, to open menus and tooltips.
  async #hoverNow({ ref, selector } = {}) {
    await this.ensure();
    const loc = await this.#target({ ref, selector });
    if (!loc) throw new Error('Give a ref (from browser read) or selector to hover over');
    this.#invalidate();
    await loc.hover({ timeout: MAX_WAIT_MS });
    await settle(this.page);
    this.#invalidate();
    return this.state();
  }

  wait(args) {
    return this.#serial(() => this.#waitNow(args));
  }

  // Wait for a selector to be visible, for text to show on the page, or a plain time in ms.
  // Every wait is capped at MAX_WAIT_MS so a missing element never hangs a reply.
  async #waitNow({ selector, text, ms, timeout } = {}) {
    await this.ensure();
    const sel = selector === undefined || selector === null ? '' : String(selector).trim();
    const words = text === undefined || text === null ? '' : String(text).trim();
    const hasMs = ms !== undefined && ms !== null && ms !== '';
    const msNum = hasMs ? Number(ms) : NaN;
    if (!sel && !words) {
      if (!hasMs) throw new Error('Say what to wait for: a selector, text, or ms (milliseconds)');
      if (!Number.isFinite(msNum) || msNum <= 0) throw new Error(`ms must be a number of milliseconds greater than 0; got "${ms}"`);
      const plain = Math.min(MAX_WAIT_MS, Math.round(msNum));
      const t0 = Date.now();
      await new Promise((r) => setTimeout(r, plain));
      return { ...(await this.state()), waited: 'ms', elapsedMs: Date.now() - t0 };
    }
    const asked = timeout !== undefined && timeout !== null && timeout !== '' ? Number(timeout) : (hasMs && Number.isFinite(msNum) ? msNum : DEFAULT_CONDITION_WAIT_MS);
    if (!Number.isFinite(asked) || asked <= 0) throw new Error(`timeout must be a number of milliseconds greater than 0; got "${timeout ?? ms}"`);
    const limit = Math.min(MAX_WAIT_MS, Math.round(asked));
    const t0 = Date.now();
    try {
      if (sel) {
        try {
          await this.page.locator(sel).first().waitFor({ state: 'visible', timeout: limit });
        } catch (e) {
          if (isTimeoutError(e)) throw new Error(`Timed out after ${limit}ms waiting for selector "${sel}" to be visible`);
          throw new Error(`Bad selector "${sel}": ${String(e?.message || e).split('\n')[0]}`);
        }
      }
      if (words) {
        const needle = words.toLowerCase();
        const left = Math.max(1, limit - (Date.now() - t0)); // one deadline for both waits
        try {
          await this.page.waitForFunction(
            (n) => (document.body ? String(document.body.innerText || '') : '').toLowerCase().includes(n),
            needle,
            { timeout: left, polling: 150 },
          );
        } catch (e) {
          if (isTimeoutError(e)) throw new Error(`Timed out after ${limit}ms waiting for text "${words}" to appear on the page`);
          throw new Error(`Could not wait for text: ${String(e?.message || e).split('\n')[0]}`);
        }
      }
    } finally {
      this.#invalidate();
    }
    return { ...(await this.state()), waited: sel && words ? 'selector and text' : sel ? 'selector' : 'text', elapsedMs: Date.now() - t0 };
  }

  press(keys) {
    return this.#serial(() => this.#pressNow(keys));
  }

  async #pressNow(keys) {
    await this.ensure();
    this.#invalidate();
    await this.page.keyboard.press(String(keys));
    await settle(this.page);
    this.#invalidate();
    return this.state();
  }

  scroll(args) {
    return this.#serial(() => this.#scrollNow(args));
  }

  async #scrollNow({ dx = 0, dy = 600, x, y } = {}) {
    await this.ensure();
    this.#invalidate();
    if (Number.isFinite(x) && Number.isFinite(y)) await this.page.mouse.move(x, y);
    await this.page.mouse.wheel(dx, dy);
    await new Promise((r) => setTimeout(r, 250));
    this.#invalidate();
    return this.state();
  }

  screenshot() {
    return this.#serial(() => this.#screenshotNow());
  }

  async #screenshotNow() {
    await this.ensure();
    const before = this.#cacheKey(await this.#pageStamp());
    if (this.cache.shot?.key === before) return { ...this.cache.shot.value };
    const buf = await this.page.screenshot({ type: 'png' });
    const value = { data: buf.toString('base64'), width: VIEWPORT.width, height: VIEWPORT.height };
    // A screenshot itself can touch a style or scrollbar attribute in the page;
    // key the cache on the state after it, so the next unchanged call still hits.
    const after = this.#cacheKey(await this.#pageStamp());
    this.cache.shot = { key: after, value };
    return { ...value };
  }

  // The page for Ultron to read. mode 'ai' (default): the accessibility snapshot with
  // [ref=eN] marks that click and type accept. mode 'text': the visible text, at most max
  // characters. cut says something was left off the end. If a page is too big or busy for
  // a snapshot, its text comes back instead, with failed saying why.
  read(opts) {
    return this.#serial(() => this.#readNow(opts));
  }

  async #readNow({ mode = 'ai', max } = {}) {
    await this.ensure();
    const st = await this.state();
    const key = this.#cacheKey(await this.#pageStamp());
    if (mode === 'text') return { ...st, ...(await this.#textRead(key, max)) };
    if (this.cache.snap?.key === key) return { ...st, ...this.cache.snap.result };
    let result;
    try {
      const snap = await this.page.ariaSnapshot({ mode: 'ai', timeout: 10000 });
      const snapshot = cutAtLine(snap, MAX_SNAPSHOT);
      result = { snapshot, cut: snapshot.length < snap.length };
    } catch (e) {
      result = { ...(await this.#textRead(key, max)), failed: String(e?.message || e).split('\n')[0] };
    }
    this.cache.snap = { key, result };
    return { ...st, ...result };
  }

  async #textRead(key, max) {
    const cap = Math.max(1, Math.min(Math.floor(Number(max)) || MAX_TEXT, MAX_TEXT));
    const ck = `${key}|${cap}`;
    const hit = this.cache.text.get(ck);
    if (hit) return hit;
    const result = await this.#textNow(cap);
    if (this.cache.text.size >= 8) this.cache.text.clear();
    this.cache.text.set(ck, result);
    return result;
  }

  async #textNow(max) {
    const cap = Math.max(1, Math.min(Math.floor(Number(max)) || MAX_TEXT, MAX_TEXT));
    const text = await this.page.evaluate((n) => {
      const raw = document.body ? document.body.innerText : '';
      const clean = raw.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
      return clean.slice(0, n + 1);
    }, cap).catch(() => '');
    return { text: text.slice(0, cap), cut: text.length > cap };
  }

  evaluate(expression) {
    return this.#serial(() => this.#evaluateNow(expression));
  }

  async #evaluateNow(expression) {
    await this.ensure();
    this.#invalidate();
    try {
      return await this.page.evaluate(String(expression));
    } finally {
      this.#invalidate();
    }
  }

  consoleLog(limit = 60) {
    return this.console.slice(-limit);
  }

  // Console messages Ultron has not been handed yet: errors and warnings, or with all
  // every kind. hidden counts the other new messages left out.
  consoleNew({ all = false } = {}) {
    const isProblem = (m) => PROBLEMS.has(m.type);
    const fresh = this.console.filter((m) => m.seq > this.seenAll && !(isProblem(m) && m.seq <= this.seenProblems));
    const problems = fresh.filter(isProblem);
    this.seenProblems = this.consoleSeq;
    if (all) this.seenAll = this.consoleSeq;
    return { messages: all ? fresh : problems, hidden: all ? 0 : fresh.length - problems.length };
  }

  back() {
    return this.#serial(() => this.#backNow());
  }

  async #backNow() { await this.ensure(); this.#invalidate(); await this.page.goBack({ timeout: 15000 }).catch(() => {}); await settleContent(this.page); this.#invalidate(); return this.state(); }

  forward() {
    return this.#serial(() => this.#forwardNow());
  }

  async #forwardNow() { await this.ensure(); this.#invalidate(); await this.page.goForward({ timeout: 15000 }).catch(() => {}); await settleContent(this.page); this.#invalidate(); return this.state(); }

  reload() {
    return this.#serial(() => this.#reloadNow());
  }

  async #reloadNow() { await this.ensure(); this.#invalidate(); await this.page.reload({ timeout: 45000 }); await settleContent(this.page); this.#invalidate(); return this.state(); }

  // Input sir gives through the live panel.
  userInput(ev) {
    return this.#serial(() => this.#userInputNow(ev));
  }

  async #userInputNow(ev) {
    switch (ev.kind) {
      case 'navigate': return this.#openNow(ev.url);
      case 'back': return this.#backNow();
      case 'forward': return this.#forwardNow();
      case 'reload': return this.#reloadNow();
      default: break;
    }
    if (!this.isOpen) return { open: false };
    this.#invalidate();
    try {
      if (ev.kind === 'click') await this.page.mouse.click(Number(ev.x), Number(ev.y), { button: ev.button === 'right' ? 'right' : 'left' });
      else if (ev.kind === 'wheel') await this.page.mouse.wheel(Number(ev.dx) || 0, Number(ev.dy) || 0);
      else if (ev.kind === 'key') await this.page.keyboard.press(String(ev.key));
      else if (ev.kind === 'text') await this.page.keyboard.type(String(ev.text));
    } finally {
      this.#invalidate();
    }
    return this.state();
  }

  // ---- live view (Chrome DevTools screencast)
  async addViewer(fn) {
    this.viewers.add(fn);
    if (this.isOpen && !this.cdp) await this.#startScreencast();
    if (this.lastFrame) fn(this.lastFrame);
  }

  removeViewer(fn) {
    this.viewers.delete(fn);
    if (!this.viewers.size && this.cdp) {
      const cdp = this.cdp;
      this.cdp = null;
      cdp.send('Page.stopScreencast').catch(() => {});
      cdp.detach().catch(() => {});
    }
  }

  async #startScreencast() {
    if (this.cdp) {
      const old = this.cdp;
      this.cdp = null;
      old.detach().catch(() => {});
    }
    const cdp = await this.context.newCDPSession(this.page);
    // Every window may have closed while the session was being made: leave nothing running.
    if (!this.viewers.size) { cdp.detach().catch(() => {}); return; }
    this.cdp = cdp;
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const frame = { data, w: Math.round(metadata.deviceWidth), h: Math.round(metadata.deviceHeight) };
      this.lastFrame = frame;
      for (const v of this.viewers) {
        try { v(frame); } catch { /* a viewer that fails is dropped by its owner */ }
      }
      cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: VIEWPORT.width, maxHeight: VIEWPORT.height, everyNthFrame: 1 });
  }

  close() {
    return this.#serial(() => this.#closeNow());
  }

  async #closeNow() {
    const ctx = this.context;
    this.#invalidate();
    this.context = null;
    this.page = null;
    this.cdp = null;
    this.lastFrame = null;
    if (ctx) await ctx.close().catch(() => {});
    this.onState({ open: false });
  }
}
