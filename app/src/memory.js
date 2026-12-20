// Long-term memory: a plain Markdown list sir can read and edit by hand.
import { readFileSync, existsSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { localDate } from './usage.js';

const LINE_RE = /^- \[(\d{4}-\d{2}-\d{2})\] (.+)$/;
const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'to', 'of', 'in', 'on', 'at', 'for', 'with', 'as', 'by', 'from', 'that', 'this', 'these', 'those', 'it', 'its', 'my', 'me', 'i', 'sir']);
// Extra words that carry no topic in a question. They are ignored only when ranking
// search results, never when deciding whether two facts are duplicates.
const QUESTION_STOP = new Set([...STOP, 'what', 'who', 'when', 'where', 'why', 'how', 'which', 'do', 'does', 'did', 'you', 'your', 'remember', 'about', 'know', 'tell', 'can', 'could', 'would', 'should', 'please', 'any', 'anything', 'something', 'have', 'has', 'had', 'there', 'here', 'all', 'just', 'also', 'if', 'then', 'so', 'very', 'much', 'more', 'most', 'some']);
const isPreference = (fact) => /^preference\s*:/i.test(String(fact || ''));

// Lowercase, unify Unicode forms, treat punctuation as spacing, and squeeze spaces.
// Keeps letters and numbers from every language, so facts in any language compare cleanly.
const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]+/gu, ' ').replace(/\s+/g, ' ').trim();
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// The comparison key ignores the little words that do not change a fact's meaning.
// Example: "Sir likes the dark theme" and "sir likes dark theme!" are the same fact.
function keyOf(fact) {
  const tokens = norm(fact).split(' ').filter(Boolean);
  const kept = tokens.filter((t) => !STOP.has(t));
  return (kept.length ? kept : tokens).join(' ');
}

function tokensOf(fact) {
  return new Set(keyOf(fact).split(' ').filter(Boolean));
}

// Two facts are close duplicates when their meaningful words are almost the same set.
// Short facts must match exactly; longer facts need 9 of 10 words in common, so a
// changed number, name, or place is never merged.
function isDuplicate(a, b) {
  const ka = keyOf(a);
  const kb = keyOf(b);
  if (!ka || !kb) return ka === kb; // punctuation-only text matches only itself, never every fact
  if (ka === kb || norm(a) === norm(b)) return true;
  const ta = tokensOf(a);
  const tb = tokensOf(b);
  if (ta.size < 4 || tb.size < 4) return false;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common += 1;
  const union = ta.size + tb.size - common;
  return union > 0 && common / union >= 0.9;
}

function queryTokens(query) {
  const all = norm(query).split(' ').filter(Boolean);
  const kept = all.filter((t) => !QUESTION_STOP.has(t));
  return kept.length ? kept : all;
}

function tokenMatches(factToken, queryToken) {
  if (factToken === queryToken) return true;
  if (queryToken.length >= 4 && factToken.startsWith(queryToken)) return true;
  if (factToken.length >= 4 && queryToken.startsWith(factToken)) return true;
  return false;
}

export class Memory {
  constructor(file) {
    this.file = file;
  }

  list() {
    try {
      if (!existsSync(this.file)) return [];
      return readFileSync(this.file, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.match(LINE_RE))
        .filter(Boolean)
        .map((m) => ({ date: m[1], fact: m[2] }));
    } catch {
      return []; // an unreadable memory file acts as empty memory, never breaks a reply
    }
  }

  #write(items) {
    mkdirSync(dirname(this.file), { recursive: true });
    const body = items.map((i) => `- [${i.date}] ${i.fact}`).join('\n');
    // Written to a temp file, then renamed: a crash never leaves half a memory file.
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, `# What Ultron remembers about sir\n\n${body}\n`);
      renameSync(tmp, this.file);
    } catch (e) {
      try { rmSync(tmp, { force: true }); } catch { /* already gone */ }
      throw e;
    }
  }

  remember(fact, date = localDate()) {
    const text = clean(fact);
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return false; // blank or punctuation only
    const items = this.list();
    if (items.some((i) => isDuplicate(i.fact, text))) return false;
    items.push({ date, fact: text });
    this.#write(items);
    return true;
  }

  forget(words) {
    const needle = norm(words);
    if (!needle || !/[\p{L}\p{N}]/u.test(needle)) return 0;
    const items = this.list();
    if (!items.length) return 0;
    // Whole words only: "car" must not remove "I care about my family" or "a scar".
    // norm() already turned punctuation into spaces, so a fact matches when the
    // normalized words appear in order with a space (or a fact end) around them.
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^| )${escaped}(?= |$)`, 'u');
    const keep = items.filter((i) => !re.test(norm(i.fact)));
    const removed = items.length - keep.length;
    if (removed) this.#write(keep); // no need to rewrite the file when nothing matched
    return removed;
  }

  // Facts most clearly related to a question. Ranking: matching phrase first, then
  // word overlap, then a small preference boost and the newest date. Returned facts
  // keep the same { date, fact } shape as list().
  relevant(query, limit = 5) {
    const max = Math.max(0, Math.floor(Number(limit) || 0));
    const q = queryTokens(query);
    if (!max || !q.length) return [];
    const phrase = q.join(' ');
    const items = this.list();
    const dates = items.map((i) => Number(String(i.date).replace(/-/g, '')) || 0).filter(Boolean);
    const minDate = dates.length ? Math.min(...dates) : 0;
    const maxDate = dates.length ? Math.max(...dates) : 0;
    const scored = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const factNorm = norm(item.fact);
      const factTokens = [...tokensOf(item.fact)];
      if (!factTokens.length) continue;
      let matched = 0;
      for (const qt of q) if (factTokens.some((ft) => tokenMatches(ft, qt))) matched += 1;
      if (!matched) continue;
      const overlap = matched / q.length;
      const phraseHit = phrase && factNorm.includes(phrase) ? 1 : 0;
      const dateNum = Number(String(item.date).replace(/-/g, '')) || 0;
      const recency = dateNum > 0 && maxDate > minDate ? Math.max(0, Math.min(1, (dateNum - minDate) / (maxDate - minDate))) : 1;
      const score = (phraseHit ? 8 : 0) + overlap * 10 + Math.min(q.length, matched) * 0.05 + (isPreference(item.fact) ? 0.4 : 0) + recency * 0.25;
      scored.push({ item, score, index });
    }
    scored.sort((a, b) => b.score - a.score || String(b.item.date).localeCompare(String(a.item.date)) || a.index - b.index);
    return scored.slice(0, max).map((s) => ({ date: s.item.date, fact: s.item.fact }));
  }

  // Alias for callers that think in terms of search.
  search(query, limit = 5) {
    return this.relevant(query, limit);
  }
}
