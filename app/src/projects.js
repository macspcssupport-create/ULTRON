// Project notebooks: for work that spans sessions (an app, a website, a video,
// research), what it is for, where it stands, what comes next and the key files.
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { readJson, writeJson } from './store.js';

const LIMITS = { name: 60, goal: 500, notes: 8000, nextSteps: 2000, files: 50, file: 300 };
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const key = (s) => clean(s).toLowerCase();
const clone = (p) => ({ ...p, files: [...(p.files || [])] });

function bounded(value, label, max) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'object') throw new Error(`${label} must be text.`);
  const s = String(value).trim();
  if (s.length > max) throw new Error(`${label} can be at most ${max.toLocaleString('en-US')} characters; keep the notebook to what matters.`);
  return s;
}

function fileList(files) {
  if (files === undefined || files === null) return undefined;
  if (!Array.isArray(files)) throw new Error('files must be a list of file paths.');
  if (files.some((f) => typeof f !== 'string')) throw new Error('Every file path must be text.');
  const list = [...new Set(files.map((f) => f.trim()).filter(Boolean))];
  if (list.length > LIMITS.files) throw new Error(`A project can list at most ${LIMITS.files} key files.`);
  if (list.some((f) => f.length > LIMITS.file)) throw new Error(`A file path can be at most ${LIMITS.file} characters.`);
  return list;
}

const when = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// A damaged or hand-edited notebook should never break the list or the tools.
function normalizeProject(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const id = typeof p.id === 'string' ? p.id.trim() : '';
  const name = clean(typeof p.name === 'string' ? p.name : '');
  if (!id || !name) return null;
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const files = Array.isArray(p.files)
    ? [...new Set(p.files.filter((f) => typeof f === 'string').map((f) => f.trim()).filter(Boolean))]
      .slice(0, LIMITS.files)
      .map((f) => f.slice(0, LIMITS.file))
    : [];
  return {
    id,
    name: name.slice(0, LIMITS.name),
    goal: text(p.goal, LIMITS.goal),
    notes: text(p.notes, LIMITS.notes),
    nextSteps: text(p.nextSteps, LIMITS.nextSteps),
    files,
    createdAt: when(p.createdAt),
    updatedAt: when(p.updatedAt),
  };
}

// Keep one record per id and one per name (the newest when a file was duplicated).
function cleanAll(raw) {
  const byId = new Map();
  for (const p of raw.map(normalizeProject).filter(Boolean)) {
    const prev = byId.get(p.id);
    if (!prev || p.updatedAt >= prev.updatedAt) byId.set(p.id, p);
  }
  const byName = new Map();
  for (const p of byId.values()) {
    const k = key(p.name);
    const prev = byName.get(k);
    if (!prev || p.updatedAt > prev.updatedAt) byName.set(k, p);
  }
  return [...byName.values()];
}

export class ProjectStore {
  constructor(file, { now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.cache = null;
  }

  #signature() {
    try {
      const st = statSync(this.file, { bigint: true });
      return `${st.mtimeNs}:${st.ctimeNs}:${st.size}`;
    } catch {
      return null;
    }
  }

  #all() {
    const sig = this.#signature();
    if (sig && this.cache?.sig === sig) return this.cache.list.map(clone);
    const raw = sig ? readJson(this.file, []) : [];
    const list = Array.isArray(raw) ? cleanAll(raw) : [];
    if (sig) this.cache = { sig, list };
    return list.map(clone);
  }

  // Newest first.
  list() {
    return this.#all().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  // By id, by exact name (any case), or by the one name that contains the words.
  find(nameOrId) {
    const needle = key(nameOrId);
    if (!needle) return null;
    const all = this.#all();
    const id = String(nameOrId ?? '').trim();
    const exact = all.find((p) => p.id === id) || all.find((p) => key(p.name) === needle);
    if (exact) return exact;
    const partial = all.filter((p) => key(p.name).includes(needle));
    return partial.length === 1 ? partial[0] : null;
  }

  // Creates the project, or updates the one with that name (any case). Fields not sent are kept.
  save({ name, goal, notes, nextSteps, files } = {}) {
    if (typeof name !== 'string') throw new Error('A project needs a name.');
    const n = clean(name);
    if (!n) throw new Error('A project needs a name.');
    if (n.length > LIMITS.name) throw new Error(`A project name can be at most ${LIMITS.name} characters.`);
    const fields = {
      goal: bounded(goal, 'The goal', LIMITS.goal),
      notes: bounded(notes, 'Notes', LIMITS.notes),
      nextSteps: bounded(nextSteps, 'Next steps', LIMITS.nextSteps),
      files: fileList(files),
    };
    const all = this.#all();
    const t = this.now();
    let p = all.find((x) => key(x.name) === key(n));
    if (p) {
      for (const [k, v] of Object.entries(fields)) if (v !== undefined) p[k] = v;
      p.updatedAt = t;
    } else {
      p = { id: randomUUID(), name: n, goal: fields.goal || '', notes: fields.notes || '', nextSteps: fields.nextSteps || '', files: fields.files || [], createdAt: t, updatedAt: t };
      all.push(p);
    }
    writeJson(this.file, all);
    this.cache = null;
    return p;
  }

  // Only by id or exact name: a partial match never deletes.
  remove(nameOrId) {
    const id = String(nameOrId ?? '').trim();
    if (!id) return false;
    const all = this.#all();
    const keep = all.filter((p) => p.id !== id && key(p.name) !== key(id));
    if (keep.length === all.length) return false;
    writeJson(this.file, keep);
    this.cache = null;
    return true;
  }
}
