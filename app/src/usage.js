// Token usage totals: per reply, per chat and per day.
import { readJson, writeJson } from './store.js';

const FIELDS = ['input', 'output', 'thinking', 'cacheRead', 'cacheWrite', 'costUsd'];
const ZERO = { input: 0, output: 0, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextWindow: 0, context: 0 };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

// A saved or received numeric field: finite, not negative, and never NaN. Text
// numbers are accepted so older or hand-edited JSON still loads.
function num(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function dateKey(value) {
  const s = String(value ?? '');
  if (!DATE_RE.test(s)) return '';
  const [y, m, d] = s.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? s : '';
}

function cleanUsage(source) {
  const src = isPlain(source) ? source : {};
  const out = { ...ZERO };
  for (const k of FIELDS) out[k] = r6(num(src[k]) ?? 0);
  out.contextWindow = r6(num(src.contextWindow) ?? 0);
  out.context = r6(num(src.context) ?? 0);
  return out;
}

export function addUsage(a, b) {
  const left = isPlain(a) ? a : {};
  const right = isPlain(b) ? b : {};
  const out = { ...ZERO };
  for (const k of FIELDS) out[k] = r6((num(left[k]) ?? 0) + (num(right[k]) ?? 0));
  const win = num(right.contextWindow);
  out.contextWindow = win ? r6(win) : r6(num(left.contextWindow) ?? 0);
  const context = num(right.context);
  out.context = context ?? r6(num(left.context) ?? 0);
  return out;
}

export function localDate(d = new Date()) {
  let date = d;
  if (!(date instanceof Date)) date = date === null || date === undefined ? new Date() : new Date(date);
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) date = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

export class UsageStore {
  constructor(file) {
    this.file = file;
  }
  #all() {
    const raw = readJson(this.file, {});
    return isPlain(raw) ? raw : {};
  }
  // Best effort: a usage total that cannot be saved must never break the reply that earned it.
  add(date, totals) {
    try {
      const all = this.#all();
      const key = dateKey(date) || localDate();
      all[key] = addUsage(isPlain(all[key]) ? all[key] : undefined, totals);
      writeJson(this.file, all);
    } catch {
      // keep going: the reply matters more than the ledger
    }
  }
  day(date) {
    const key = dateKey(date);
    return cleanUsage(key ? this.#all()[key] : undefined);
  }
}
