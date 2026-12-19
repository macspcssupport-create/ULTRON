// Full-text search across chats: looks for words in the messages of every chat.
// Pure and forgiving: bad input, damaged messages and odd stores never throw.
// A quoted phrase ("point stop") is matched as one phrase; separate words must
// all appear in the same message. Matching ignores case.
const MAX_QUERY = 200;
const MAX_LIMIT = 30;
const DEFAULT_LIMIT = 20;
const PER_CHAT = 3; // newest matching messages kept for a chat
const SNIPPET = 160; // characters around the match
const SIDE = 40; // text shown before the first match

// Trim, collapse spaces and cap a search query. A blank query becomes ''.
export function cleanQuery(query) {
  const s = String(query ?? '').replace(/\s+/g, ' ').trim();
  return s.length > MAX_QUERY ? s.slice(0, MAX_QUERY).trim() : s;
}

// The words to look for, lowercased and without repeats. Text in double quotes
// stays together as one phrase. Quote marks themselves are ignored.
export function searchTerms(query) {
  const q = cleanQuery(query);
  if (!q) return [];
  const out = [];
  const seen = new Set();
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(q))) {
    const raw = (m[1] || m[2] || '').replace(/"/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

// The words a message shows: what the user wrote, or the text of an answer.
// Thoughts, tool output and other internal parts are not searched.
export function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  if (message.role === 'user') return typeof message.text === 'string' ? message.text : '';
  const parts = [];
  if (Array.isArray(message.segments)) {
    for (const seg of message.segments) {
      if (seg && seg.type === 'text' && typeof seg.text === 'string' && seg.text.trim()) parts.push(seg.text);
    }
  }
  if (typeof message.error === 'string' && message.error.trim()) parts.push(message.error);
  return parts.join('\n');
}

// A short piece of the message around the matches, with … where text is cut.
function makeSnippet(text, terms) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const lower = flat.toLowerCase();
  const spans = [];
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0) spans.push([at, at + term.length]);
  }
  if (!spans.length) return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET - 1).trim()}…` : flat;
  const first = Math.min(...spans.map((s) => s[0]));
  const last = Math.max(...spans.map((s) => s[1]));
  let start;
  let end;
  if (last - first + 2 <= SNIPPET) {
    start = Math.max(0, first - SIDE);
    end = Math.min(flat.length, Math.max(last + SIDE, start + SNIPPET));
    start = Math.max(0, Math.min(start, end - SNIPPET));
  } else {
    start = Math.max(0, first - SIDE);
    end = Math.min(flat.length, start + SNIPPET);
  }
  let out = flat.slice(start, end).trim();
  if (start > 0) out = `…${out}`;
  if (end < flat.length) out = `${out}…`;
  return out;
}

const hasAll = (lower, terms) => terms.every((t) => lower.includes(t));

function toLimit(limit) {
  if (limit === undefined || limit === null || (typeof limit === 'string' && limit.trim() === '')) return DEFAULT_LIMIT;
  const n = Number(limit);
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(0, Math.floor(n)));
}

// Find messages that contain every word of the query. Chats come in the store's
// order (pinned first, then most recent); inside a chat the newest match is first.
// store needs list() (sidebar entries) and get(id) (a full chat).
// Returns { query, terms, hits, total, chats, more } where total counts every
// matching message, chats counts chats with a message match, and hits holds at
// most `limit` results (at most three per chat).
export function searchChats(store, query, { limit = DEFAULT_LIMIT } = {}) {
  const q = cleanQuery(query);
  const terms = searchTerms(q);
  const cap = toLimit(limit);
  const empty = { query: q, terms, hits: [], total: 0, chats: 0, more: false };
  if (!terms.length || cap === 0) return empty;
  if (!store || typeof store.list !== 'function' || typeof store.get !== 'function') return empty;

  const hits = [];
  let total = 0;
  let chats = 0;
  let entries;
  try {
    entries = store.list();
  } catch {
    return empty;
  }
  if (!Array.isArray(entries)) return empty;

  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || !entry.id) continue;
    let chat;
    try {
      chat = store.get(entry.id);
    } catch {
      continue;
    }
    if (!chat || typeof chat !== 'object' || !Array.isArray(chat.messages)) continue;
    const title = typeof chat.title === 'string' ? chat.title : (typeof entry.title === 'string' ? entry.title : '');
    const updatedAt = Number.isFinite(entry.updatedAt) ? entry.updatedAt : (Number.isFinite(chat.updatedAt) ? chat.updatedAt : 0);
    let kept = 0;
    let matched = 0;
    for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
      const msg = chat.messages[i];
      const text = messageText(msg);
      if (!text) continue;
      const lower = text.toLowerCase();
      if (!hasAll(lower, terms)) continue;
      matched += 1;
      total += 1;
      if (kept >= PER_CHAT || hits.length >= cap) continue;
      hits.push({
        chatId: entry.id,
        title,
        updatedAt,
        pinned: entry.pinned === true,
        index: i,
        role: msg.role === 'user' ? 'user' : 'assistant',
        snippet: makeSnippet(text, terms),
      });
      kept += 1;
    }
    if (matched) chats += 1;
  }
  return { query: q, terms, hits, total, chats, more: total > hits.length };
}
