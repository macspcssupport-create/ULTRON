// Fresh start: a long chat makes every new message reread the whole conversation. A fresh
// chat that starts from the old one's digest costs a fraction of that, and Ultron can still
// open the old chat's dots when it needs the exact words.
export const LONG_CHAT_TOKENS = 120000;

// Tokens in one reply's context. Older or partial replies may not carry `context`,
// so fall back to the token counts they do carry.
function contextOf(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const direct = Number(usage.context);
  if (Number.isFinite(direct) && direct > 0) return direct;
  let total = 0;
  for (const key of ['input', 'cacheRead', 'cacheWrite', 'output', 'thinking']) {
    const n = Number(usage[key]);
    if (Number.isFinite(n) && n > 0) total += n;
  }
  return total;
}

export function isLongChat(chat) {
  const messages = Array.isArray(chat?.messages) ? chat.messages : [];
  // Only the newest assistant reply counts: old context is not the chat's size now.
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role !== 'assistant') continue;
    return contextOf(m.usage) >= LONG_CHAT_TOKENS;
  }
  return false;
}

// Clean one line of text for the carry note: no control characters, compact spaces,
// and cut at a word boundary with an ellipsis instead of mid-word.
function cleanText(value, max) {
  const s = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/[\[\]]/g, ' ');
  if (s.length <= max) return s.replace(/\s+/g, ' ').trim();
  const cut = s.slice(0, Math.max(0, max - 1));
  const space = cut.lastIndexOf(' ');
  const head = space > max * 0.6 ? cut.slice(0, space) : cut;
  return `${head.trimEnd()}…`;
}

// Chat ids go inside a tool call the model reads: keep them to safe id characters.
const SAFE_ID = /^[A-Za-z0-9][\w:-]{0,127}$/;
const idOf = (value) => (typeof value === 'string' && SAFE_ID.test(value) ? value : '');

// The note the first Claude turn of a fresh chat starts with (and every turn of the local brain,
// which has no session). Sir never sees it. canOpen: this brain has the open_dot tool.
export function carryNote(carry, address = 'sir', { canOpen = true } = {}) {
  const A = cleanText(address, 80) || 'sir';
  const title = cleanText(carry?.title, 120) || 'an earlier chat';
  const digest = cleanText(carry?.digest, 1500);
  const from = idOf(carry?.fromChatId);
  const before = idOf(carry?.before);
  const more = canOpen && from
    ? ` For the exact words, open_dot c:${from} lists its exchanges; open the ones you need instead of guessing.${before && before !== from ? ` That chat itself went on from c:${before}.` : ''}`
    : '';
  return `[Fresh start: ${A} moved here from the chat "${title}" to keep things quick. Its digest: ${digest || '(none)'}${more}]`;
}
