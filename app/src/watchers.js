// Folder watchers: when a new file lands in a folder (a photo export in Downloads,
// a clip to cut), Ultron runs a task on it on its own, like a scheduled task.
import { randomUUID } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJson } from './store.js';
import { rulesFor, summarize, formatEt } from './scheduler.js';

const MAX_WATCHERS = 10;
const MAX_TITLE = 60;
const MAX_INSTRUCTIONS = 4000;
const MAX_PATTERN = 200;
const FILES_PER_RUN = 20;
const HOUR = 60 * 60 * 1000;
// Half-downloaded, lock and hidden files never start a run.
const TEMPORARY = /\.(crdownload|part|partial|tmp|download|opdownload)$/i;

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const lower = (s) => String(s).toLowerCase();
const isTemporary = (name) => TEMPORARY.test(name) || name.startsWith('~$') || name.startsWith('.');
const listFiles = (folder) => readdirSync(folder, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => d.name);

// File-name patterns: * and ?, any case; several separated by commas or semicolons.
// Compiled patterns are cached because every poll checks every file in the folder.
const globCache = new Map();
function compiledGlob(pattern) {
  const key = String(pattern || '*');
  let regs = globCache.get(key);
  if (!regs) {
    const parts = key.split(/[;,]/).map((p) => p.trim()).filter(Boolean);
    regs = (parts.length ? parts : ['*']).map((p) => {
      const re = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
      return new RegExp(`^${re}$`, 'i');
    });
    if (globCache.size > 200) globCache.clear();
    globCache.set(key, regs);
  }
  return regs;
}
export function globMatch(pattern, name) {
  return compiledGlob(pattern).some((re) => re.test(name));
}

// The rules come from `rules` (lines) or `hack` (HACK MODE's set), like taskPrompt.
export function watcherPrompt(w, files, { rules, hack = false } = {}) {
  const head = files.length === 1 ? `A new file arrived: ${files[0]}` : `New files arrived:\n${files.map((f) => `- ${f}`).join('\n')}`;
  const lines = [`[Watcher "${w.title}"] ${head}`, ...rulesFor({ rules, hack })];
  if (w.lastRun?.summary) lines.push(`Last run (${formatEt(w.lastRun.at)}): ${w.lastRun.summary}`);
  lines.push('', `Task: ${w.instructions}`);
  return lines.join('\n');
}

export class Watchers {
  #busy = false;
  #timer = null;

  constructor({ file, listFn = listFiles, statFn = statSync, now = Date.now, run, notify = () => {}, log = () => {}, maxPerHour = 12 }) {
    Object.assign(this, { file, listFn, statFn, now, run, notify, log, maxPerHour });
  }

  #load() {
    const v = readJson(this.file, []);
    if (!Array.isArray(v)) return [];
    return v.filter((w) => w && typeof w.id === 'string' && w.id && typeof w.folder === 'string' && w.folder && typeof w.title === 'string' && w.title).map((w) => {
      const pending = {};
      if (w.pending && typeof w.pending === 'object' && !Array.isArray(w.pending)) {
        for (const [k, p] of Object.entries(w.pending)) {
          if (p && typeof p.name === 'string' && Number.isFinite(Number(p.size))) pending[k] = { name: p.name, size: Number(p.size) };
        }
      }
      return {
        ...w,
        pattern: typeof w.pattern === 'string' && w.pattern.trim() ? w.pattern : '*',
        instructions: typeof w.instructions === 'string' ? w.instructions : '',
        seen: Array.isArray(w.seen) ? w.seen.filter((x) => typeof x === 'string') : [],
        pending,
        runTimes: Array.isArray(w.runTimes) ? w.runTimes.filter((x) => Number.isFinite(x)) : [],
        lastRun: w.lastRun && typeof w.lastRun === 'object' ? w.lastRun : null,
        chatId: typeof w.chatId === 'string' ? w.chatId : null,
        error: typeof w.error === 'string' ? w.error : null,
        capNotedAt: Number.isFinite(w.capNotedAt) ? w.capNotedAt : null,
      };
    });
  }

  #save(all) {
    writeJson(this.file, all);
  }

  // What sir and Ultron see: never the seen-file list.
  view(w) {
    const t = this.now();
    return {
      id: w.id, title: w.title, folder: w.folder, pattern: w.pattern, instructions: w.instructions, createdAt: w.createdAt,
      lastRun: w.lastRun, chatId: w.chatId, error: w.error, runsThisHour: (w.runTimes || []).filter((x) => t - x < HOUR).length,
    };
  }

  list() {
    return this.#load().map((w) => this.view(w));
  }

  #find(all, idOrTitle) {
    const q = String(idOrTitle ?? '').trim();
    if (!q) return null;
    return all.find((w) => w.id === q) || all.find((w) => lower(clean(w.title)) === lower(clean(q))) || null;
  }

  get(idOrTitle) {
    const w = this.#find(this.#load(), idOrTitle);
    return w ? this.view(w) : null;
  }

  add({ title, folder, pattern = '*', instructions }) {
    const t = clean(title);
    if (!t) throw new Error('A watcher needs a name.');
    if (t.length > MAX_TITLE) throw new Error(`A watcher name can be at most ${MAX_TITLE} characters.`);
    const ins = String(instructions ?? '').trim();
    if (!ins) throw new Error('A watcher needs instructions: what to do with each new file.');
    if (ins.length > MAX_INSTRUCTIONS) throw new Error(`Watcher instructions can be at most ${MAX_INSTRUCTIONS.toLocaleString('en-US')} characters.`);
    const pat = clean(pattern) || '*';
    if (pat.length > MAX_PATTERN) throw new Error(`A pattern can be at most ${MAX_PATTERN} characters.`);
    const dir = String(folder ?? '').trim();
    let names;
    try {
      names = this.listFn(dir);
      if (!Array.isArray(names)) throw new Error('the folder list was not a list');
    } catch (e) {
      throw new Error(`Can't watch that folder: ${e.code === 'ENOENT' ? "it doesn't exist" : e.message}`);
    }
    const all = this.#load();
    if (all.some((w) => lower(w.title) === lower(t))) throw new Error(`A watcher called "${t}" already exists.`);
    if (all.length >= MAX_WATCHERS) throw new Error(`Ultron keeps at most ${MAX_WATCHERS} folder watchers. Stop one first.`);
    const w = { id: randomUUID(), title: t, folder: dir, pattern: pat, instructions: ins, createdAt: this.now(), seen: names.map(lower), pending: {}, runTimes: [], lastRun: null, chatId: null, error: null, capNotedAt: null };
    all.push(w);
    this.#save(all);
    return this.view(w);
  }

  remove(idOrTitle) {
    const all = this.#load();
    const w = this.#find(all, idOrTitle);
    if (!w) return false;
    this.#save(all.filter((x) => x !== w));
    return true;
  }

  // One poll of every folder. A new file starts a run once its size is the same on
  // two polls; one run at a time; after a run, every file then in the folder counts as
  // seen (so what the run wrote never triggers it), except files already arriving before.
  async tick() {
    if (this.#busy) return { ran: false };
    const all = this.#load();
    const unchanged = JSON.stringify(all);
    const t = this.now();
    let job = null;
    for (const w of all) {
      let names;
      try {
        names = this.listFn(w.folder);
        if (!Array.isArray(names)) throw new Error('the folder list was not a list');
        w.error = null;
      } catch (e) {
        w.error = `Can't read the folder: ${e.code === 'ENOENT' ? "it doesn't exist any more" : e.message}`;
        continue;
      }
      const present = new Set(names.map(lower));
      w.seen = w.seen.filter((k) => present.has(k)); // a name that comes back later is new again
      for (const k of Object.keys(w.pending)) if (!present.has(k)) delete w.pending[k];
      const seen = new Set(w.seen);
      const stable = [];
      for (const name of names) {
        const k = lower(name);
        if (seen.has(k) || isTemporary(name) || !globMatch(w.pattern, name)) continue;
        let size;
        try {
          size = Number(this.statFn(join(w.folder, name)).size) || 0;
        } catch {
          continue; // gone again
        }
        const prev = w.pending[k];
        if (!prev || prev.size !== size) w.pending[k] = { name, size };
        else stable.push(name);
      }
      if (!stable.length || job) continue;
      w.runTimes = (w.runTimes || []).filter((x) => t - x < HOUR);
      if (w.runTimes.length >= this.maxPerHour) {
        for (const name of stable) {
          w.seen.push(lower(name));
          delete w.pending[lower(name)];
        }
        this.log(`watcher "${w.title}": over ${this.maxPerHour} runs this hour, skipped ${stable.join(', ')}`);
        if (!w.capNotedAt || t - w.capNotedAt >= HOUR) {
          w.capNotedAt = t;
          this.#tell({ title: w.title, text: `Paused: more than ${this.maxPerHour} new files this hour. Skipped ${stable.join(', ')}; new files after the hour are handled again.`, ok: false, chatId: w.chatId });
        }
        continue;
      }
      job = { w, files: stable.slice(0, FILES_PER_RUN) };
    }
    if (!job) {
      if (JSON.stringify(all) !== unchanged) this.#save(all); // an idle poll writes nothing
      return { ran: false };
    }
    const { w, files } = job;
    // Mark the chosen files as seen before running (at most once, like a scheduled task),
    // so a crash mid-run never runs the same file twice. A clean shutdown puts them back.
    for (const name of files) {
      const k = lower(name);
      delete w.pending[k];
      if (!w.seen.includes(k)) w.seen.push(k);
    }
    const arriving = new Set(Object.keys(w.pending));
    this.#save(all);

    this.#busy = true;
    let result;
    try {
      result = (await this.run(this.view(w), files.map((n) => join(w.folder, n)))) || {};
    } catch (e) {
      result = { error: e?.message || String(e) };
    } finally {
      this.#busy = false;
    }

    if (result.interrupted) {
      // Shutdown cut the run short: let the next start pick the files up again.
      const fresh = this.#load();
      const cur = fresh.find((x) => x.id === w.id);
      if (cur) {
        if (result.chatId) cur.chatId = result.chatId;
        const seen = new Set(cur.seen);
        for (const name of files) {
          const k = lower(name);
          seen.delete(k);
          delete cur.pending[k];
        }
        cur.seen = [...seen];
        this.#save(fresh);
      }
      return { ran: false, interrupted: true };
    }

    const text = String(result.text || '').trim();
    const quiet = !result.error && /NOTHING_TO_REPORT/.test(text);
    const summary = result.error ? `Couldn't finish: ${result.error}` : quiet ? 'Nothing to report.' : summarize(text) || 'Done.';
    const fresh = this.#load();
    const cur = fresh.find((x) => x.id === w.id); // it may have been stopped during the run
    const repeatBudget = Boolean(result.budget && cur?.lastRun?.budget);
    if (cur) {
      let after = [];
      try {
        after = this.listFn(cur.folder);
      } catch {
        /* the folder went away; the next poll reports it */
      }
      const seen = new Set(cur.seen);
      for (const name of after) {
        const k = lower(name);
        if (arriving.has(k)) continue;
        seen.add(k);
        delete cur.pending[k];
      }
      for (const name of files) seen.add(lower(name));
      cur.seen = [...seen];
      cur.runTimes = [...(cur.runTimes || []).filter((x) => t - x < HOUR), t];
      cur.lastRun = { at: this.now(), files, ok: !result.error, summary, ...(result.budget ? { budget: true } : {}) };
      if (result.chatId) cur.chatId = result.chatId;
      this.#save(fresh);
    }
    if (result.error ? !repeatBudget : !quiet) this.#tell({ title: w.title, text: summary, ok: !result.error, chatId: result.chatId || w.chatId });
    return { ran: true };
  }

  #tell(note) {
    try {
      this.notify(note);
    } catch (e) {
      this.log(`watcher notify failed: ${e.message}`);
    }
  }

  start(everyMs = 10_000) {
    this.stop();
    const tick = () => this.tick().catch((e) => this.log(`watchers: ${e?.stack || e}`));
    this.#timer = setInterval(tick, everyMs);
    this.#timer.unref?.();
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
