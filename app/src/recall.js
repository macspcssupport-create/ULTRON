// Total recall: search every past conversation with sir.
// Matching is Unicode-aware and ranks useful quotes above weak repeats: exact
// phrases and title matches first, then nearby words, assistant answers, and
// finally the newest match. A message still matches only when it has every
// query word, so a query with a stray word stays focused.
import { localDate } from './usage.js';

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const SNIPPET_BEFORE = 120;
const SNIPPET_AFTER = 240;
const SNIPPET_MAX = 460;

const fold = (s) => String(s ?? '').normalize('NFKD').toLowerCase().replace(/\p{M}+/gu, '');

// Words with their original offsets. Punctuation and marks separate words;
// accents are folded for matching ("café" finds "cafe"), but offsets point
// into the original text for a faithful quote.
function tokensOf(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(WORD)) {
    const t = fold(m[0]);
    if (t) out.push({ t, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// 3: whole word, 2: word prefix, 1: inside a longer word (old substring behavior).
function matchKind(token, queryToken) {
  if (token === queryToken) return 3;
  if (token.startsWith(queryToken)) return 2;
  if (token.includes(queryToken)) return 1;
  return 0;
}

const KIND_SCORE = { 3: 12, 2: 8, 1: 4 };

function countPhrase(tokens, phrase) {
  if (!phrase.length || phrase.length > tokens.length) return { count: 0, first: -1 };
  let count = 0;
  let first = -1;
  outer: for (let i = 0; i <= tokens.length - phrase.length; i += 1) {
    for (let j = 0; j < phrase.length; j += 1) {
      if (tokens[i + j] !== phrase[j]) continue outer;
    }
    if (first < 0) first = i;
    count += 1;
  }
  return { count, first };
}

function titleScore(titleTokens, queryTokens, uniqueQuery) {
  if (!titleTokens.length) return 0;
  let found = 0;
  for (const q of uniqueQuery) {
    if (titleTokens.some((t) => matchKind(t, q) > 0)) found += 1;
  }
  if (!found) return 0;
  let score = found * 2;
  if (found === uniqueQuery.length) score += 10;
  if (queryTokens.length > 1) {
    const phrase = countPhrase(titleTokens, queryTokens);
    if (phrase.count) score += 8 + Math.min(6, (phrase.count - 1) * 3);
  }
  return score;
}

// The smallest run of message words that still covers every query word.
function closestWindow(tokens, uniqueQuery) {
  if (uniqueQuery.length < 2 || tokens.length < uniqueQuery.length) return null;
  const have = new Map(uniqueQuery.map((q) => [q, 0]));
  let covered = 0;
  let left = 0;
  let best = null;
  for (let right = 0; right < tokens.length; right += 1) {
    for (const q of uniqueQuery) {
      if (matchKind(tokens[right].t, q) > 0) {
        const n = have.get(q) + 1;
        have.set(q, n);
        if (n === 1) covered += 1;
      }
    }
    while (covered === uniqueQuery.length) {
      if (!best || right - left < best[1] - best[0]) best = [left, right];
      for (const q of uniqueQuery) {
        if (matchKind(tokens[left].t, q) > 0) {
          const n = have.get(q) - 1;
          have.set(q, n);
          if (n === 0) covered -= 1;
        }
      }
      left += 1;
    }
  }
  return best;
}

function scoreMessage(text, queryTokens, uniqueQuery, role) {
  const tokens = tokensOf(text);
  if (!tokens.length) return null;
  const matched = [];
  for (const q of uniqueQuery) {
    let kind = 0;
    let count = 0;
    let firstIndex = -1;
    for (let i = 0; i < tokens.length; i += 1) {
      const k = matchKind(tokens[i].t, q);
      if (!k) continue;
      count += 1;
      if (firstIndex < 0) firstIndex = i;
      if (k > kind) kind = k;
    }
    if (!kind) return null; // all query words must appear in this message
    matched.push({ kind, count, firstIndex });
  }

  let score = 0;
  for (const m of matched) score += KIND_SCORE[m.kind] + Math.min(4, Math.max(0, m.count - 1) * 0.75);

  const tokenWords = tokens.map((t) => t.t);
  let phrase = { count: 0, first: -1 };
  if (queryTokens.length > 1) {
    phrase = countPhrase(tokenWords, queryTokens);
    if (phrase.count) score += 35 + Math.min(10, (phrase.count - 1) * 5);
  } else if (matched[0].kind === 3) {
    score += 6;
  }

  const window = phrase.first >= 0
    ? [phrase.first, phrase.first + queryTokens.length - 1]
    : closestWindow(tokens, uniqueQuery);
  if (window && phrase.first < 0) {
    const span = window[1] - window[0];
    score += Math.max(0, 18 - span * 1.4);
  }
  if (role === 'assistant') score += 3;
  else if (role === 'user') score += 1;

  // Center the quote on the strongest run: the exact phrase, else the closest
  // group of query words, else the first whole/prefix match.
  let anchorIndex = phrase.first >= 0 ? phrase.first : window ? window[0] : -1;
  if (anchorIndex < 0) {
    anchorIndex = matched[0].firstIndex;
    for (let i = 1; i < matched.length; i += 1) {
      if (matched[i].kind > matched[0].kind && matched[i].firstIndex >= 0) anchorIndex = matched[i].firstIndex;
    }
  }
  const anchorToken = tokens[anchorIndex] ?? tokens[0];
  const spanStart = window ? tokens[window[0]].start : anchorToken.start;
  const spanEnd = window ? tokens[window[1]].end : anchorToken.end;
  return { score, anchor: anchorToken.start, spanStart, spanEnd };
}

function makeSnippet(text, anchor, spanStart, spanEnd) {
  let start = Math.max(0, anchor - SNIPPET_BEFORE);
  let end = Math.min(text.length, anchor + SNIPPET_AFTER);
  // Keep both ends of a nearby match group in the quote, without letting a
  // far-apart pair blow the quote up.
  if (spanStart < start && end - spanStart <= SNIPPET_MAX) start = Math.max(0, spanStart - 60);
  if (spanEnd > end && spanEnd - start <= SNIPPET_MAX) end = Math.min(text.length, spanEnd + 80);
  if (end - start > SNIPPET_MAX) end = Math.min(text.length, start + SNIPPET_MAX);
  const body = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`;
}

// Text of one saved message. Damaged entries (a missing segments list, a null
// segment, a non-text block) are skipped, so one bad message never breaks recall.
function messageText(m) {
  if (!m || typeof m !== 'object') return '';
  if (m.role === 'user') return String(m.text ?? '');
  if (!Array.isArray(m.segments)) return '';
  return m.segments
    .filter((s) => s && typeof s === 'object' && s.type === 'text')
    .map((s) => String(s.text ?? ''))
    .join('\n');
}

export function searchChats(store, query, { limit = 10, exclude } = {}) {
  const queryTokens = tokensOf(query).map((t) => t.t);
  if (!queryTokens.length) return [];
  const cap = Number.isFinite(Number(limit)) ? Math.max(0, Math.min(100, Math.floor(Number(limit)))) : 10;
  if (!cap) return [];
  const uniqueQuery = [...new Set(queryTokens)];
  const hits = [];
  for (const meta of store.list()) {
    if (exclude && meta.id === exclude) continue;
    const chat = store.get(meta.id);
    if (!chat || (exclude && chat.id === exclude)) continue;
    const titleTokens = tokensOf(chat.title).map((t) => t.t);
    const titleBonus = titleScore(titleTokens, queryTokens, uniqueQuery);
    for (const m of Array.isArray(chat.messages) ? chat.messages : []) {
      if (!m || typeof m !== 'object') continue;
      const text = messageText(m);
      if (!text) continue;
      const scored = scoreMessage(text, queryTokens, uniqueQuery, m.role);
      if (!scored) continue;
      const ts = Number(m.ts) || Number(chat.updatedAt) || 0;
      hits.push({
        chatId: chat.id,
        title: chat.title,
        date: localDate(new Date(ts)),
        role: m.role,
        snippet: makeSnippet(text, scored.anchor, scored.spanStart, scored.spanEnd),
        ts,
        score: scored.score + titleBonus,
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || b.ts - a.ts || String(a.chatId).localeCompare(String(b.chatId)));
  const seen = new Set();
  const out = [];
  for (const h of hits) {
    const key = `${h.chatId}|${h.role}|${h.ts}|${h.snippet}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ chatId: h.chatId, title: h.title, date: h.date, role: h.role, snippet: h.snippet });
    if (out.length >= cap) break;
  }
  return out;
}
