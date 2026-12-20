// Digests: a few lines per chat, so Ultron can trace an old chat without rereading it.
// Written by the local brain when there is one (free, stays on this PC), else by Haiku
// when sir allows it (a fraction of a cent, capped per day and under his spending limit),
// else a free digest made from the chat's own words.
import { readJson, writeJson } from './store.js';
import { exchangesOf } from './mind.js';
import { resultTotals } from './events.js';

export const DIGEST_MODEL = 'claude-haiku-5-5';
export const DIGEST_RULES = { minMessages: 4, idleMs: 10 * 60 * 1000, minNew: 4, inputChars: 12000, maxPerDay: 40, minHeadroomUsd: 0.05 };

export const DIGEST_PROMPT = [
  'You write the digest of a conversation between sir and Ultron, his PC assistant, so Ultron can pick it up later without rereading it.',
  'Write 3 to 6 short lines: what it is about; what was decided or done (files, numbers, settings, results); preferences and corrections sir gave; what is still open.',
  'Keep exact names, paths and numbers. Plain text, no preamble, no headings, under 120 words. Facts only, from the conversation.',
].join(' ');

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const messagesOf = (chat) => (Array.isArray(chat?.messages) ? chat.messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant')) : []);

// A free digest from the chat's own words: no model, nothing leaves the PC.
// It keeps the start and the newest exchange, then fills the gap with the most
// useful middle sentences: decisions, numbers, errors, preferences and open items.
const EXTRACT_MAX = 600;
const FILLER_RE = /^(?:ok(?:ay)?|sure|certainly|alright|all right|yes|no|yep|nope|done|got it|thanks?(?: you)?|you(?:'re| are) welcome|sounds good|great|perfect|understood|noted|no problem|happy to help|anything else\??|let me know if.{0,40})(?:,?\s+(?:sir|daddy))?[.!]*$/i;
const DECISION_RE = /\b(?:decid(?:e|ed|ing)|decision|plan(?:ned|ning)?|choose|chose|chosen|agreed?|set (?:up|to|the)|switched?|changed?|updated?|fixed?|created?|built?|wrote|written|saved?|added?|removed?|installed?|deleted?|moved?|renamed?|booked?|bought|sold|will|going to|should|must|need(?:s)? to|next step|todo|to-do|remember|prefer(?:s|red|ence)?|never|always)\b/i;
const FACT_RE = /(?:\$|€|£)\s?\d|\b\d+(?:[.,:]\d+)*\b|%/i;
const ERROR_RE = /\b(?:error|failed|failure|bug|crash|issue|problem|warning|blocked|missing|cannot|can't|does not work|doesn't work)\b/i;
const PREF_RE = /\b(?:i (?:like|want|need|prefer|hate|use|always|never)|my |call me|remember|preference)\b/i;
const OPEN_RE = /\?|\b(?:open question|not sure|unclear|pending|remaining|still need|left to|waiting|todo)\b/i;

const normWords = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const wordSet = (s) => new Set(normWords(s).split(' ').filter((w) => w.length > 2));
const similarText = (a, b) => {
  const na = normWords(a);
  const nb = normWords(b);
  if (!na || !nb) return false;
  if (na === nb || (na.length >= 12 && (na.includes(nb) || nb.includes(na)))) return true;
  const A = wordSet(na);
  const B = wordSet(nb);
  if (!A.size || !B.size) return false;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  return shared / (A.size + B.size - shared) >= 0.72;
};
const sentencesOf = (s) => String(s || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
const isFiller = (s) => {
  const t = s.trim();
  return t.length <= 48 && !/\d/.test(t) && FILLER_RE.test(t);
};
const keyScore = (sentence, { index, count, role }) => {
  const t = sentence.trim();
  let score = 0.7;
  if (DECISION_RE.test(t)) score += 2.4;
  if (FACT_RE.test(t)) score += 1.4;
  if (ERROR_RE.test(t)) score += 1.5;
  if (PREF_RE.test(t)) score += 1.5;
  if (OPEN_RE.test(t)) score += 0.8;
  if (t.length >= 24 && t.length <= 220) score += 0.7;
  else if (t.length < 12) score -= 0.8;
  else if (t.length > 300) score -= 0.5;
  if (role === 'assistant') score += 0.2;
  if (count > 1) score += (index / (count - 1)) * 0.9; // newer middle points matter more
  return score;
};

export function extractiveDigest(chat) {
  const xs = exchangesOf(chat);
  const title = clip(chat?.title, 70) || 'Untitled chat';
  const n = xs.length;
  const head = `${title} (${n} exchange${n === 1 ? '' : 's'}).`;
  const carry = chat?.carry?.digest ? `Went on from: ${clip(chat.carry.digest, 100)}` : '';
  if (!n) return clip([head, carry].filter(Boolean).join(' '), EXTRACT_MAX);

  const first = xs[0];
  const last = n > 1 ? xs[n - 1] : null;
  // Pull the most useful lines out of the middle exchanges. The old summary only kept
  // the first and last exchange, so decisions and numbers from the middle were lost.
  const picks = [];
  if (n > 2) {
    for (let i = 1; i < n - 1; i += 1) {
      const x = xs[i];
      for (const [role, text] of [['assistant', x.answer], ['user', x.said]]) {
        for (const s of sentencesOf(text)) {
          if (s.length < 8 || isFiller(s)) continue;
          const score = keyScore(s, { index: i, count: n, role });
          if (score >= 2) picks.push({ s: clip(s, 150), score, i });
        }
      }
    }
  }
  picks.sort((a, b) => b.score - a.score || a.i - b.i || a.s.localeCompare(b.s));
  const keys = [];
  for (const p of picks) {
    if (keys.length >= 3) break;
    if (keys.some((k) => similarText(k, p.s))) continue;
    keys.push(p.s);
  }

  const tools = [...new Set(xs.flatMap((x) => x.tools))].slice(0, 6);
  const said = (x, max) => (x?.said ? `"${clip(x.said, max)}"` : '(no words)');
  const answer = (x, max) => {
    const useful = x?.answer && !isFiller(x.answer) ? clip(x.answer, max) : '';
    if (useful) return ` → ${useful}`;
    return x?.tools?.length ? ` → used ${x.tools.join(', ')}` : '';
  };
  const latest = last ? `Latest: ${said(last, 80)}${answer(last, 85)}` : '';
  const began = `Began with: ${said(first, 70)}${answer(first, 65)}`;

  const keyReserve = keys.length ? Math.min(210, keys.reduce((sum, k) => sum + k.length + 3, 0) + 14) : 0;
  const parts = [];
  let left = EXTRACT_MAX - keyReserve;
  const add = (text, max) => {
    const room = left - (parts.length ? 1 : 0);
    if (!text || room <= 2) return;
    const t = clip(text, Math.min(max, room));
    parts.push(t);
    left -= t.length + (parts.length > 1 ? 1 : 0);
  };
  add(head, 95);
  add(carry, 120);
  add(latest, 190);
  add(tools.length ? `Tools used: ${clip(tools.join(', '), 55)}.` : '', 75);
  add(began, 170);

  if (keys.length) {
    let room = EXTRACT_MAX - parts.join(' ').length - 1 - 'Key points: '.length;
    let text = '';
    for (const k of keys) {
      const t = clip(k, 150);
      const next = text ? `${text} · ${t}` : t;
      if (next.length <= room) text = next;
    }
    if (text) parts.push(`Key points: ${text}`);
  }
  return clip(parts.join(' '), EXTRACT_MAX);
}

export class DigestStore {
  constructor(file) {
    this.file = file;
  }

  #read() {
    const v = readJson(this.file, {});
    const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {}); // a damaged section is an empty one
    const root = obj(v);
    return { chats: obj(root.chats), claude: obj(root.claude) };
  }

  get(chatId) {
    const d = this.#read().chats[chatId];
    return d && typeof d.text === 'string' ? d : null;
  }

  all() {
    return this.#read().chats;
  }

  set(chatId, digest) {
    const v = this.#read();
    v.chats[chatId] = digest;
    writeJson(this.file, v);
  }

  claudeToday(day) {
    return Math.max(0, Number(this.#read().claude[day]) || 0);
  }

  remove(chatId) {
    const v = this.#read();
    if (!(chatId in v.chats)) return false;
    delete v.chats[chatId];
    writeJson(this.file, v);
    return true;
  }

  countClaude(day) {
    const v = this.#read();
    v.claude = { [day]: Math.max(0, Number(v.claude[day]) || 0) + 1 }; // only today is kept
    writeJson(this.file, v);
  }
}

export function needsDigest(chat, digest, now, rules = DIGEST_RULES) {
  const messages = messagesOf(chat);
  const n = messages.length;
  if (n < rules.minMessages) return false;
  if (now - (Number(chat.updatedAt) || 0) < rules.idleMs) return false;
  if (!digest) return true;
  // New messages since: by count, or by time in a scheduled task's chat, which keeps only its newest.
  const since = messages.filter((m) => Number(m.ts) > (Number(digest.updatedAt) || 0)).length;
  return Math.max(n - (Number(digest.messages) || 0), digest.updatedAt ? since : 0) >= rules.minNew;
}

// The chat as the digester reads it: title, the first exchange and as many of the newest as fit.
export function digestInput(chat, max = DIGEST_RULES.inputChars) {
  const parts = exchangesOf(chat).map((x) => [
    `Sir: ${clip(x.said, 500) || '(no words)'}`,
    `Ultron: ${clip(x.answer, 700) || (x.tools.length ? `(used ${x.tools.join(', ')})` : '(no answer)')}${x.answer && x.tools.length ? ` [used ${x.tools.join(', ')}]` : ''}`,
  ].join('\n'));
  const from = chat?.carry?.digest ? `It went on from the chat "${clip(chat.carry.title, 120)}", about: ${clip(chat.carry.digest, 900)}\n\n` : '';
  const head = `Chat: ${clip(chat?.title, 120) || 'Untitled'}\n\n${from}`;
  if (!parts.length) return head.trim();
  const first = parts[0];
  let room = max - head.length - first.length - 80;
  const tail = [];
  for (let i = parts.length - 1; i > 0; i -= 1) {
    if (parts[i].length + 2 > room) break;
    tail.unshift(parts[i]);
    room -= parts[i].length + 2;
  }
  const skipped = parts.length - 1 - tail.length;
  const gap = skipped > 0 ? [`[… ${skipped} earlier exchanges left out …]`] : [];
  const out = `${head}${[first, ...gap, ...tail].join('\n\n')}`;
  return out.length > max ? out.slice(0, max) : out;
}

// Haiku may write a digest only with 5 cents left under today's limit and under 40 a day.
export function claudeAllowed({ limitUsd = 0, spentUsd = 0, usedToday = 0 }, rules = DIGEST_RULES) {
  if (usedToday >= rules.maxPerDay) return false;
  if (limitUsd > 0 && limitUsd - spentUsd < rules.minHeadroomUsd) return false;
  return true;
}

// One short Haiku answer: no tools, no plugins, no session file, at most 5 cents.
export async function claudeSummarize({ queryFn, text, cwd, env, system = DIGEST_PROMPT }) {
  async function* prompt() {
    yield { type: 'user', message: { role: 'user', content: [{ type: 'text', text: String(text || '') }] }, parent_tool_use_id: null };
  }
  const q = queryFn({
    prompt: prompt(),
    options: { model: DIGEST_MODEL, effort: 'low', systemPrompt: system, tools: [], allowedTools: [], maxTurns: 1, settingSources: [], persistSession: false, maxBudgetUsd: 0.05, cwd, env },
  });
  let out = '';
  let totals = null;
  for await (const msg of q) {
    if (msg.type === 'assistant' && !msg.parent_tool_use_id) {
      out += (msg.message?.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    } else if (msg.type === 'result') {
      totals = resultTotals(msg);
      if (msg.is_error || msg.subtype !== 'success') {
        throw Object.assign(new Error((msg.errors && msg.errors.join(' ')) || (typeof msg.result === 'string' && msg.result) || msg.subtype), { totals });
      }
    }
  }
  return { text: out.trim(), totals };
}

const usable = (t) => (typeof t === 'string' && t.trim().length >= 20 ? clip(t, 900) : '');

// mode 'auto' = local, then Haiku; 'local' = local only. prefer 'claude' asks Haiku first (sir is
// waiting, e.g. Fresh start). fallback: the free digest when neither writes one. Without it: null
// when no brain could be asked, { failed: true, transient: true } when one could not run (try
// later), { failed: true } when one was and had nothing usable to say.
export async function makeDigest({ chat, mode = 'auto', local, claude, fallback = true, prefer = 'local', log = () => {} }) {
  const input = digestInput(chat);
  let asked = false;
  let transient = false;
  const byLocal = async () => {
    try {
      if (local && (await local.available())) {
        // Only a model that actually answered counts against the chat. A model that could
        // not load (for example, the PC is low on memory) leaves the chat for a later try.
        const answer = await local.summarize(input);
        asked = true;
        const text = usable(answer);
        if (text) return { text, by: 'local' };
      }
    } catch (e) {
      if (e.name === 'AbortError') throw e; // sir needs the local brain now
      transient = true;
      log(`digest (local brain): ${e.message}`);
    }
    return null;
  };
  const byClaude = async () => {
    try {
      if (mode === 'auto' && claude && claude.allowed()) {
        const answer = await claude.summarize(input);
        asked = true;
        const text = usable(answer);
        if (text) return { text, by: 'claude' };
      }
    } catch (e) {
      transient = true;
      log(`digest (Haiku): ${e.message}`); // not signed in, offline: no fault of this chat
    }
    return null;
  };
  for (const step of prefer === 'claude' ? [byClaude, byLocal] : [byLocal, byClaude]) {
    const d = await step();
    if (d) return d;
  }
  if (fallback) return { text: extractiveDigest(chat), by: 'extract' };
  if (transient) return { failed: true, transient: true };
  return asked ? { failed: true } : null;
}

// The background digester: every few minutes, one quiet chat that needs a digest.
export class Digester {
  constructor({ chats, store, make, busy = () => false, now = () => Date.now(), every = 5 * 60 * 1000, log = () => {}, rules = DIGEST_RULES }) {
    Object.assign(this, { chats, store, make, busy, now, every, log, rules });
    this.running = false;
    this.timer = null;
    this.tries = new Map(); // chats no brain could digest: id -> { updatedAt, n }
    this.retry = new Map(); // chats whose brain could not run: id -> { updatedAt, skip }
  }

  // Sir wants the local brain now: the digest it is writing stops, and is written later.
  giveWay() {
    this.ac?.abort();
  }

  async tick() {
    if (this.running) return null;
    this.running = true;
    try {
      const now = this.now();
      const digests = this.store.all();
      for (const entry of this.chats.list()) {
        if (!entry?.id || this.busy(entry.id)) continue;
        const have = digests[entry.id] || null;
        if (have && have.updatedAt === entry.updatedAt) { // nothing new since the digest
          this.retry.delete(entry.id);
          continue;
        }
        if (now - (Number(entry.updatedAt) || 0) < this.rules.idleMs) continue;
        const back = this.retry.get(entry.id);
        if (back) {
          if (back.updatedAt !== entry.updatedAt) this.retry.delete(entry.id);
          else if (back.skip > 0) {
            back.skip -= 1;
            continue; // this chat's brain could not run last time: let it rest a tick
          }
        }
        const chat = this.chats.get(entry.id);
        if (!chat || !needsDigest(chat, have, now, this.rules)) continue;
        this.ac = new AbortController();
        let d = await this.make(chat, { signal: this.ac.signal });
        if (!d) return null; // no brain can write one right now; try again next tick
        if (!this.chats.get(entry.id)) return null; // sir deleted it meanwhile: nothing of it is kept
        if (d.transient) {
          // The brain could not run for this chat (for example low memory): leave it for a
          // later tick without counting it as a chat no brain can sum up, and try the rest.
          this.retry.set(entry.id, { updatedAt: entry.updatedAt, skip: 1 });
          continue;
        }
        this.retry.delete(entry.id);
        if (d.failed) {
          // One chat nobody can sum up must not stop the rest (or cost a Haiku call every few
          // minutes): after two tries it gets the free digest, until something new is said in it.
          const t = this.tries.get(entry.id);
          const n = t?.updatedAt === entry.updatedAt ? t.n + 1 : 1;
          this.tries.set(entry.id, { updatedAt: entry.updatedAt, n });
          if (n < 2) return null;
          this.tries.delete(entry.id);
          d = { text: extractiveDigest(chat), by: 'extract' };
        }
        // Sir may be talking again by now: what was written still holds for what it covers.
        const saved = { text: d.text, by: d.by, at: now, messages: messagesOf(chat).length, updatedAt: entry.updatedAt };
        this.store.set(entry.id, saved);
        return { chatId: entry.id, ...saved };
      }
      return null;
    } catch (e) {
      if (e.name !== 'AbortError') this.log(`digests: ${e.message}`);
      return null;
    } finally {
      this.running = false;
      this.ac = null;
    }
  }

  start(firstAfterMs = 60 * 1000) {
    if (this.timer) return;
    const run = () => { this.tick().catch(() => {}); };
    this.first = setTimeout(run, firstAfterMs);
    this.first.unref?.();
    this.timer = setInterval(run, this.every);
    this.timer.unref?.();
  }

  stop() {
    clearTimeout(this.first);
    clearInterval(this.timer);
    this.timer = null;
    this.giveWay();
  }
}
