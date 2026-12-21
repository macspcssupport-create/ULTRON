// Keyless web search: finds a few web pages for a query without any API key.
// Engines are tried in order and the first one with results wins:
//   1. DuckDuckGo Lite results page (clean, fast HTML; best result quality)
//   2. Bing web search (HTML results page) plus Wikipedia, merged and ranked by
//      how well each result matches the words of the query
//   3. DuckDuckGo HTML results page
//   4. DuckDuckGo Instant Answer API (abstract and related topics)
// Only fixed, known hosts are contacted. The module is pure: pass fetchFn to test it.
const MAX_QUERY = 200;
const MAX_BODY = 1.5 * 1024 * 1024; // 1.5 MB per page is plenty for a results page
const MAX_TITLE = 200;
const MAX_SNIPPET = 400;
const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;
const MAX_REDIRECTS = 4;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const UA = { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9' };
const HTML_ACCEPT = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';

// Trim, collapse spaces and cap a search query. Rejects empty text.
export function cleanSearchQuery(query) {
  const s = String(query ?? '').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('Say what to search for.');
  const chars = [...s]; // count code points, so an emoji is never cut in half
  return chars.length > MAX_QUERY ? chars.slice(0, MAX_QUERY).join('').trim() : s;
}

// Common named HTML entities (titles and snippets carry accents, dashes, quotes).
const NAMED = {
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', hellip: '…', mdash: '—', ndash: '–',
  lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', laquo: '«', raquo: '»', middot: '·', bull: '•',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×', divide: '÷', frac12: '½',
  sup2: '²', sup3: '³', euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', yacute: 'ý',
  agrave: 'à', egrave: 'è', igrave: 'ì', ograve: 'ò', ugrave: 'ù',
  acirc: 'â', ecirc: 'ê', icirc: 'î', ocirc: 'ô', ucirc: 'û',
  auml: 'ä', euml: 'ë', iuml: 'ï', ouml: 'ö', uuml: 'ü', yuml: 'ÿ',
  atilde: 'ã', ntilde: 'ñ', otilde: 'õ', ccedil: 'ç', szlig: 'ß', aelig: 'æ', oslash: 'ø', aring: 'å',
};

// Decode common HTML entities. A bad numeric entity is dropped, never thrown.
function decodeEntities(s) {
  const fromCode = (n) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '');
  const fromName = (name) => {
    const key = String(name).toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED, key) ? NAMED[key] : null;
  };
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => fromCode(Number(n)))
    .replace(/&([a-z][a-z0-9]{1,9});/gi, (whole, name) => {
      const ch = fromName(name);
      return ch === null ? whole : ch;
    });
}

// Tags out, entities decoded, spaces collapsed. Block tags become a space; inline tags
// (like Bing's <strong> highlights) vanish so words and punctuation stay joined.
function plainText(html) {
  const noScripts = String(html ?? '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ');
  const spaced = noScripts.replace(/<\/?(?:p|div|li|ul|ol|br|h[1-6]|tr|td|th|section|article|blockquote)\b[^>]*>/gi, ' ');
  const noTags = spaced.replace(/<[^>]*>/g, '');
  return decodeEntities(noTags).replace(/\s+/g, ' ').trim();
}

const clip = (s, max) => {
  const t = String(s ?? '').trim();
  const chars = [...t]; // code points: an emoji at the cut is kept whole, never a lone half
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trim()}…` : t;
};

// Only a link the user can open on the public web: http(s), no local files or scripts.
function webUrl(raw) {
  let u;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  return u;
}

function normalizeUrl(raw) {
  const u = webUrl(raw);
  if (!u) return null;
  u.hash = '';
  return u.href;
}

// Bing wraps some links in a click tracker: bing.com/ck/a?...&u=a1<base64url of the real URL>.
function realBingUrl(href) {
  let raw = String(href ?? '').trim();
  if (raw.startsWith('//')) raw = `https:${raw}`;
  else if (/^\/ck\/a(?:[/?]|$)/i.test(raw)) raw = `https://www.bing.com${raw}`;
  const u = webUrl(raw);
  if (!u) return null;
  if (/(^|\.)bing\.com$/i.test(u.hostname) && /^\/ck\/a/.test(u.pathname)) {
    const encoded = u.searchParams.get('u');
    if (encoded && /^a1/i.test(encoded)) {
      try {
        const decoded = Buffer.from(encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        const real = normalizeUrl(decoded);
        if (real) return real;
      } catch {
        // a broken tracker link is dropped
      }
    }
    return null;
  }
  return normalizeUrl(u.href);
}

// DuckDuckGo HTML results wrap links as //duckduckgo.com/l/?uddg=<encoded real URL>.
function realDuckUrl(href) {
  let raw = decodeEntities(String(href ?? '').trim());
  if (!raw) return null;
  if (raw.startsWith('//')) raw = `https:${raw}`;
  const u = webUrl(raw);
  if (!u) return null;
  if (/(^|\.)duckduckgo\.com$/i.test(u.hostname) && /^\/l\/?/.test(u.pathname)) {
    const target = u.searchParams.get('uddg');
    if (!target) return null;
    return normalizeUrl(target);
  }
  return normalizeUrl(u.href);
}

function addResult(list, seen, title, url, snippet) {
  const cleanUrl = normalizeUrl(url);
  const cleanTitle = clip(plainText(title), MAX_TITLE).trim();
  if (!cleanUrl || !cleanTitle) return false;
  const key = cleanUrl.toLowerCase();
  if (seen.has(key)) return false;
  seen.add(key);
  list.push({ title: cleanTitle, url: cleanUrl, snippet: clip(plainText(snippet), MAX_SNIPPET) });
  return true;
}

// Parse one attribute (href, class) out of an opening tag's attribute text.
function attr(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(String(attrs ?? ''));
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : '';
}

// Bing web results: each organic result sits in <li class="b_algo"> ... <h2><a href>..</a></h2> ... <p>snippet</p>.
export function parseBingResults(html) {
  const text = String(html ?? '');
  const out = [];
  const seen = new Set();
  const starts = [];
  const blockRe = /<li\b[^>]*\bclass\s*=\s*["'][^"']*\bb_algo\b[^"']*["'][^>]*>/gi;
  for (const m of text.matchAll(blockRe)) starts.push(m.index + m[0].length);
  for (let i = 0; i < starts.length && out.length < 40; i += 1) {
    const start = starts[i];
    const end = Math.min(text.length, i + 1 < starts.length ? starts[i + 1] : start + 30000);
    const block = text.slice(start, end);
    // The heading link comes first; fall back to the first web link in the block.
    const h2 = /<h2\b[^>]*>([\s\S]*?)<\/h2>/i.exec(block);
    let href = '';
    let title = '';
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    const scope = h2 ? h2[1] : block;
    for (const a of scope.matchAll(anchorRe)) {
      const h = attr(a[1], 'href');
      const real = realBingUrl(h);
      if (real) {
        href = real;
        title = a[2];
        break;
      }
    }
    if (!href) continue;
    let snippet = '';
    const p = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    if (p) snippet = p[1];
    else {
      const cap = /class\s*=\s*["'][^"']*b_caption[^"']*["'][^>]*>([\s\S]*?)(?:<\/div>|<\/li>)/i.exec(block);
      if (cap) snippet = cap[1];
    }
    addResult(out, seen, title, href, snippet);
  }
  return out;
}

// DuckDuckGo HTML results: <a class="result__a" href="...">Title</a> ... <a|div class="result__snippet">Snippet</a|div>.
export function parseDuckDuckGoResults(html) {
  const text = String(html ?? '');
  const out = [];
  const seen = new Set();
  const titles = [];
  for (const m of text.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const cls = attr(m[1], 'class');
    if (!/\bresult__a\b/.test(cls)) continue;
    titles.push({ attrs: m[1], inner: m[2], start: m.index, end: m.index + m[0].length });
  }
  const snippets = [];
  for (const m of text.matchAll(/<(a|div|span)\b([^>]*\bclass\s*=\s*["'][^"']*\bresult__snippet\b[^"']*["'][^>]*)>([\s\S]*?)<\/\1>/gi)) {
    snippets.push({ start: m.index, inner: m[3] });
  }
  for (let i = 0; i < titles.length && out.length < 40; i += 1) {
    const a = titles[i];
    const href = realDuckUrl(attr(a.attrs, 'href'));
    if (!href) continue;
    // The snippet is the first result__snippet after this title and before the next title.
    const nextStart = i + 1 < titles.length ? titles[i + 1].start : text.length;
    const snip = snippets.find((s) => s.start >= a.end && s.start < nextStart);
    addResult(out, seen, a.inner, href, snip ? snip.inner : '');
  }
  return out;
}

// DuckDuckGo Lite results: each result is <a class='result-link' href="...">Title</a>
// followed by <td class='result-snippet'>Snippet</td>.
export function parseDuckDuckGoLite(html) {
  const text = String(html ?? '');
  const out = [];
  const seen = new Set();
  const titles = [];
  for (const m of text.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const cls = attr(m[1], 'class');
    if (!/\bresult-link\b/.test(cls)) continue;
    titles.push({ attrs: m[1], inner: m[2], start: m.index, end: m.index + m[0].length });
  }
  const snippets = [];
  for (const m of text.matchAll(/<(td|div|span)\b([^>]*\bclass\s*=\s*["'][^"']*\bresult-snippet\b[^"']*["'][^>]*)>([\s\S]*?)<\/\1>/gi)) {
    snippets.push({ start: m.index, inner: m[3] });
  }
  for (let i = 0; i < titles.length && out.length < 40; i += 1) {
    const a = titles[i];
    const href = realDuckUrl(attr(a.attrs, 'href'));
    if (!href) continue;
    const nextStart = i + 1 < titles.length ? titles[i + 1].start : text.length;
    const snip = snippets.find((s) => s.start >= a.end && s.start < nextStart);
    addResult(out, seen, a.inner, href, snip ? snip.inner : '');
  }
  return out;
}

// Words that say little about the topic of a query, left out of result ranking.
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'in', 'on', 'at', 'to', 'for', 'from', 'by', 'with',
  'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did', 'i', 'me', 'my', 'we', 'our',
  'you', 'your', 'he', 'she', 'it', 'its', 'they', 'them', 'their', 'this', 'that', 'these', 'those',
  'what', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how', 'which', 'can', 'could', 'should',
  'would', 'will', 'about', 'into', 'over', 'after', 'before', 'than', 'then', 'there', 'here',
  'not', 'no', 'please', 'tell', 'show', 'give', 'find', 'get',
]);

// The topic words of a query, lowercased and deduplicated (at most 8).
export function queryTerms(query) {
  const out = [];
  for (const w of String(query ?? '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 2 || STOP_WORDS.has(w) || out.includes(w)) continue;
    out.push(w);
  }
  return out.slice(0, 8);
}

const FILLER_WORDS = new Set(['latest', 'new', 'newest', 'best', 'top', 'cheap', 'cheapest', 'current', 'today', 'recent', 'good', 'great', 'near', 'me', 'online', 'free', 'easy', 'quick', 'simple', 'popular', 'common', 'biggest', 'largest', 'smallest', 'fastest', 'most', 'more', 'much', 'many']);
const INTENT_WORDS = new Set(['price', 'cost', 'msrp', 'buy', 'review', 'reviews', 'specs', 'specifications', 'news', 'release', 'date', 'meaning', 'weather', 'recipe', 'vs', 'compare']);

// A short keyword form of a natural question, because search engines match it better:
// "price of the X in USA" -> "x price", "latest news on Y" -> "y news". Empty when the
// query is already short enough or nothing would change.
export function compactQuery(query) {
  const raw = String(query ?? '').replace(/\s+/g, ' ').trim();
  const norm = raw.toLowerCase();
  // Search operators (site:, inurl:) and quoted phrases are deliberate: keep them exactly.
  if (/(?:^|\s)(?:site|inurl|intitle|allintitle|allinurl|filetype|ext|related|cache):|"/i.test(raw)) return '';
  // Version numbers (3.13) and values ($1000) carry the point of a query; bare years do not.
  const version = (raw.match(/\b\d+(?:\.\d+)+\b/) || [''])[0];
  const value = ((raw.match(/\$\s*\d[\d,]*(?:\.\d+)?/) || [])[0] || '').replace(/[\s$,]/g, '');
  const bare = (raw.match(/\b\d{2,}\b/g) || []).find((n) => !/^(?:19|20)\d{2}$/.test(n)) || '';
  const number = value || bare;
  const terms = queryTerms(raw).filter((t) => !/^\d+$/.test(t));
  if (terms.length < 2) return '';
  const intent = terms.filter((t) => INTENT_WORDS.has(t)).slice(0, 1);
  const primary = terms.filter((t) => !INTENT_WORDS.has(t) && !FILLER_WORDS.has(t));
  let words;
  if (version && primary.length) words = [primary[0], version, ...intent];
  else {
    words = [...primary.slice(0, 2), ...intent];
    if (number && !words.includes(number)) words.push(number);
  }
  if (words.join(' ').toLowerCase() === norm) words = primary.slice(0, 3);
  if (words.length < 2) return '';
  const out = words.join(' ');
  return out.toLowerCase() === norm ? '' : out;
}

// Order results by how many query words they match: title counts most, then link, then snippet.
// Results with the same score keep their original order.
export function rankResults(results, query) {
  const list = Array.isArray(results) ? results : [];
  const terms = queryTerms(query);
  if (!terms.length || list.length < 2) return list.slice();
  const scored = list.map((r, i) => {
    const title = String(r.title || '').toLowerCase();
    const url = String(r.url || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    const snippet = String(r.snippet || '').toLowerCase();
    let score = 0;
    for (const t of terms) {
      // Filler words (best, top, latest) say little about the topic: a dictionary page for
      // "best" must not outrank a page about the laptop the query asks for.
      const w = FILLER_WORDS.has(t) ? 0.25 : 1;
      if (termIn(title, t)) score += 3 * w;
      if (termIn(url, t)) score += 2 * w;
      if (termIn(snippet, t)) score += 1 * w;
    }
    return { r, i, score };
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((x) => x.r);
}

// How many topic words of the query the top results share (2 or more means a good match).
function coverage(results, query) {
  const terms = queryTerms(query).filter((t) => !/^\d+$/.test(t));
  if (!terms.length) return 1;
  const covered = new Set();
  for (const r of (results || []).slice(0, 3)) {
    const hay = `${r.title || ''} ${String(r.url || '').replace(/[^a-z0-9]+/g, ' ')} ${r.snippet || ''}`.toLowerCase();
    for (const t of terms) if (termIn(hay, t)) covered.add(t);
  }
  return covered.size;
}

// Wikipedia search API: data.query.search = [{ title, snippet }].
export function parseWikipediaResults(json, limit = 4) {
  const out = [];
  const seen = new Set();
  const hits = json?.query?.search;
  if (!Array.isArray(hits)) return out;
  for (const h of hits) {
    if (out.length >= limit) break;
    const title = String(h?.title || '').trim();
    if (!title) continue;
    const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;
    addResult(out, seen, title, url, h?.snippet || '');
  }
  return out;
}

// Wikipedia extracts API: the plain text of the first page, or an empty string.
export function wikipediaExtract(json) {
  const pages = json?.query?.pages;
  if (!pages || typeof pages !== 'object') return '';
  for (const p of Object.values(pages)) {
    if (p && typeof p.extract === 'string' && p.extract.trim()) return p.extract.trim();
  }
  return '';
}

// A few everyday synonyms so a query word can match the wording of an article.
const SYNONYMS = {
  horsepower: ['hp', 'bhp', 'ps'], speed: ['mph', 'km/h', 'kph'], price: ['cost', 'msrp', 'price'],
  cost: ['price', 'msrp'], weight: ['kg', 'lb'], height: ['m', 'ft'], born: ['birth'], died: ['death'],
};

// Whole-word match (a plural ending is fine). So "speed" matches "maximum speed" but not "8-speed".
function hasWord(low, word) {
  const esc = String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9-])${esc}(?:s|es)?(?![a-z0-9])`).test(low);
}

function termIn(low, term) {
  if (hasWord(low, term)) return true;
  const syn = SYNONYMS[term];
  return syn ? syn.some((s) => hasWord(low, s)) : false;
}

// Pick up to three sentences of an article that share the most words with the query.
// Words that are already in the article title (and bare years) count for little, so the
// sentences chosen carry the details asked for (numbers, names) instead of a generic intro.
const EXCERPT_MAX = 520;
export function bestExcerpt(text, query, max = EXCERPT_MAX, title = '') {
  const titleLow = String(title || '').toLowerCase();
  const words = queryTerms(query).filter((t) => !/^\d+$/.test(t));
  const focused = words.filter((t) => !titleLow.includes(t));
  const terms = focused.length ? focused : words;
  const clean = String(text ?? '').replace(/={2,}[^=\n]*={2,}/g, '. ').replace(/\s+/g, ' ').trim();
  if (!clean || !terms.length) return '';
  const sentences = clean.split(/(?<=[.!?]["'”’)]?)\s+(?=["“A-Z0-9])/);
  const candidates = sentences
    .map((s, i) => {
      const low = s.toLowerCase();
      return { s, i, covers: terms.filter((t) => termIn(low, t)) };
    })
    .filter((x) => x.covers.length);
  // Greedy pick: take the sentence that covers the most new query words, up to three.
  const chosen = [];
  const covered = new Set();
  for (const c of [...candidates].sort((a, b) => b.covers.length - a.covers.length || a.i - b.i)) {
    if (c.covers.some((t) => !covered.has(t))) {
      chosen.push(c);
      for (const t of c.covers) covered.add(t);
      if (chosen.length >= 3) break;
    }
  }
  chosen.sort((a, b) => a.i - b.i);
  let out = '';
  for (const p of chosen) {
    const next = out ? `${out} ${p.s}` : p.s;
    if (next.length > max) {
      if (!out) out = clip(next, max);
      continue;
    }
    out = next;
  }
  return clip(out, max);
}

// DuckDuckGo Instant Answer API: an abstract plus related topics (some are grouped).
export function parseDuckDuckGoInstant(json) {
  const out = [];
  const seen = new Set();
  const data = json && typeof json === 'object' ? json : {};
  const heading = String(data.Heading || '').trim();
  if (data.AbstractText && data.AbstractURL) {
    addResult(out, seen, heading || data.AbstractText, data.AbstractURL, data.AbstractText);
  }
  const walk = (topics) => {
    if (!Array.isArray(topics)) return;
    for (const t of topics) {
      if (!t || typeof t !== 'object') continue;
      if (Array.isArray(t.Topics)) {
        walk(t.Topics);
        continue;
      }
      const url = t.FirstURL;
      const text = String(t.Text || '').trim();
      if (!url || !text) continue;
      const title = text.split(/\s+-\s+/)[0] || text;
      addResult(out, seen, title, url, text);
    }
  };
  walk(data.RelatedTopics);
  if (!out.length && data.AbstractText) {
    // An abstract without a link is still an answer worth keeping as one result.
    const url = webUrl(`https://duckduckgo.com/?q=${encodeURIComponent(heading || String(data.AbstractText).slice(0, 60))}`);
    if (url) addResult(out, seen, heading || 'DuckDuckGo answer', url.href, data.AbstractText);
  }
  return out;
}

function timedSignal(parent, ms) {
  const ctrl = new AbortController();
  const state = { timedOut: false, label: ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${ms}ms` };
  const onAbort = () => ctrl.abort(parent?.reason ?? new Error('Stopped.'));
  if (parent?.aborted) onAbort();
  else parent?.addEventListener?.('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    state.timedOut = true;
    ctrl.abort(new Error(`Timed out after ${state.label}`));
  }, Math.max(1, ms));
  return {
    signal: ctrl.signal,
    state,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener?.('abort', onAbort);
    },
  };
}

function shortReason(e, t, parent) {
  if (parent?.aborted) return 'Stopped.';
  if (t?.state?.timedOut) return `timed out after ${t.state.label}`;
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return 'request was stopped or timed out';
  const msg = String(e?.message || e || '').split('\n')[0].trim();
  return (msg || 'network error').slice(0, 120);
}

// These engines only ever talk to their own hosts over https; anything else is refused.
const BOT_CHECK = /(?:bots use DuckDuckGo|anomaly|not a robot|unusual traffic|captcha)/i;

function allowedSearchUrl(raw) {
  const u = webUrl(raw);
  if (!u || u.protocol !== 'https:') return null;
  if (!/^(?:[a-z0-9-]+\.)*(?:bing\.com|duckduckgo\.com|wikipedia\.org)$/i.test(u.hostname)) return null;
  return u;
}

// Read a response body with a hard byte cap, even when it arrives in chunks.
async function readBodyLimited(res, maxBytes) {
  const declared = Number(res?.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('the page was too large');
  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* already closed */ }
          throw new Error('the page was too large');
        }
        chunks.push(chunk);
      }
    } finally {
      try { reader.releaseLock?.(); } catch { /* nothing to release */ }
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('the page was too large');
  return buf.toString('utf8');
}

async function fetchText(fetchFn, rawUrl, { method = 'GET', body, headers, timeoutMs, signal }) {
  const t = timedSignal(signal, timeoutMs);
  try {
    let current = allowedSearchUrl(rawUrl);
    if (!current) throw new Error('unsafe or invalid link');
    for (let hop = 0; ; hop += 1) {
      const res = await fetchFn(current.href, {
        method,
        headers: { ...UA, ...headers },
        ...(body !== undefined ? { body } : {}),
        redirect: 'manual',
        signal: t.signal,
      });
      if (res?.status >= 300 && res.status < 400) {
        const loc = res.headers?.get?.('location');
        if (!loc) throw new Error('redirect without a target');
        if (hop >= MAX_REDIRECTS) throw new Error('too many redirects');
        let next;
        try {
          next = new URL(loc, current);
        } catch {
          throw new Error('unsafe redirect');
        }
        current = allowedSearchUrl(next.href);
        if (!current) throw new Error('unsafe redirect');
        try { await res?.body?.cancel?.(); } catch { /* already closed */ }
        continue;
      }
      if (!res?.ok) throw new Error(`HTTP ${res?.status ?? '?'}${res?.statusText ? ` ${res.statusText}` : ''}`);
      return await readBodyLimited(res, MAX_BODY);
    }
  } catch (e) {
    if (signal?.aborted) throw new Error('Stopped.');
    throw new Error(shortReason(e, t, signal));
  } finally {
    t.cleanup();
  }
}

// Find web pages for a query. Tries DuckDuckGo Lite, then Bing plus Wikipedia, then DuckDuckGo HTML,
// then DuckDuckGo Instant Answer. Returns { engine, query, results: [{ title, url, snippet }] } or throws.
export async function searchWeb({ query, fetchFn = fetch, signal, timeoutMs = DEFAULT_TIMEOUT_MS, limit = DEFAULT_LIMIT } = {}) {
  const clean = cleanSearchQuery(query);
  const max = Math.min(MAX_LIMIT, Math.max(1, Math.round(Number(limit) || DEFAULT_LIMIT)));
  const total = Math.max(1, Number(timeoutMs) || DEFAULT_TIMEOUT_MS);
  const deadline = Date.now() + total;
  const left = () => deadline - Date.now();
  const stop = () => signal?.aborted;
  const failed = { 'DuckDuckGo Lite': '', Bing: '', Wikipedia: '', DuckDuckGo: '', 'DuckDuckGo Instant': '' };

  let started = 0;
  const tryEngine = async (name, key, run) => {
    if (stop()) throw new Error('Stopped.');
    const remaining = left();
    // A later engine is not started with a few milliseconds left: it could only fail.
    if (remaining <= 0 || (started > 0 && remaining < 250)) {
      failed[key] = failed[key] || 'no time left';
      return null;
    }
    started += 1;
    try {
      const found = await run(Math.min(remaining, 9000));
      if (stop()) throw new Error('Stopped.');
      if (found.length) return found.slice(0, max);
      failed[key] = failed[key] || 'no results';
    } catch (e) {
      if (stop() || e?.message === 'Stopped.') throw new Error('Stopped.');
      failed[key] = failed[key] || String(e?.message || e || 'failed').split('\n')[0].slice(0, 100);
    }
    return null;
  };

  // 1. DuckDuckGo Lite results (POST form works without cookies or JavaScript).
  const lite = await tryEngine('duckduckgo-lite', 'DuckDuckGo Lite', async (ms) => {
    const html = await fetchText(fetchFn, 'https://lite.duckduckgo.com/lite/', {
      method: 'POST',
      body: `q=${encodeURIComponent(clean)}`,
      headers: { Accept: HTML_ACCEPT, 'Content-Type': 'application/x-www-form-urlencoded' },
      timeoutMs: ms,
      signal,
    });
    const results = parseDuckDuckGoLite(html);
    // Only an empty page with bot-check words is a refusal; a real result about captchas is not.
    if (!results.length && BOT_CHECK.test(html)) throw new Error('the engine refused the request (bot check)');
    return results;
  });
  if (lite) return { engine: 'duckduckgo-lite', query: clean, results: lite };

  // 2. Bing web search.
  const bingSearch = async (q, ms) => {
    const html = await fetchText(fetchFn, `https://www.bing.com/search?q=${encodeURIComponent(q)}&setlang=en&cc=US`, {
      headers: { Accept: HTML_ACCEPT },
      timeoutMs: ms,
      signal,
    });
    return parseBingResults(html);
  };
  const bing = await tryEngine('bing', 'Bing', (ms) => bingSearch(clean, ms));
  // Bing's plain page sometimes answers a natural question with generic pages that match
  // only one word. If the top results share fewer than two topic words with the question,
  // ask again in a short keyword form ("price of X in USA" -> "x price") and merge both.
  const compact = compactQuery(clean);
  let bingExtra = null;
  if (bing && compact && coverage(bing, clean) < Math.min(2, queryTerms(clean).length)) {
    bingExtra = await tryEngine('bing', 'Bing', (ms) => bingSearch(compact, ms));
  }
  const bingAll = [...(bing || []), ...(bingExtra || [])];
  // 3. Wikipedia search API. Its results join Bing's: Bing works well most places, but on some
  // networks it answers with generic pages that match only one word of the query. Ranking the
  // merged list by query words brings the truly relevant pages (and their facts) to the top.
  const wiki = await tryEngine('wikipedia', 'Wikipedia', async (ms) => {
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(clean)}&format=json&srlimit=${Math.min(5, Math.max(1, max))}&srprop=snippet&utf8=1`;
    const text = await fetchText(fetchFn, url, { headers: { Accept: 'application/json' }, timeoutMs: ms, signal });
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('the answer was not valid JSON');
    }
    const found = parseWikipediaResults(json, Math.min(3, max));
    // Add a short, query-focused excerpt from the top article so the answer carries real facts.
    if (found.length && left() > 1500 && !stop()) {
      try {
        const exUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&format=json&titles=${encodeURIComponent(found[0].title)}`;
        const exText = await fetchText(fetchFn, exUrl, { headers: { Accept: 'application/json' }, timeoutMs: Math.min(left(), 5000), signal });
        const excerpt = bestExcerpt(wikipediaExtract(JSON.parse(exText)), clean, EXCERPT_MAX, found[0].title);
        if (excerpt) found[0].snippet = clip(excerpt, EXCERPT_MAX);
      } catch {
        // keep the search snippet when the extract cannot be read
      }
    }
    return found;
  });

  if (bingAll.length || wiki) {
    const merged = [];
    const seen = new Set();
    for (const r of [...bingAll, ...(wiki || [])]) addResult(merged, seen, r.title, r.url, r.snippet);
    const results = rankResults(merged, clean).slice(0, max);
    const engine = [bingAll.length ? 'bing' : '', wiki ? 'wikipedia' : ''].filter(Boolean).join('+');
    return { engine, query: clean, results };
  }

  // 4. DuckDuckGo HTML results (POST form works without cookies or JavaScript).
  const ddg = await tryEngine('duckduckgo', 'DuckDuckGo', async (ms) => {
    const html = await fetchText(fetchFn, 'https://html.duckduckgo.com/html/', {
      method: 'POST',
      body: `q=${encodeURIComponent(clean)}&kl=us-en`,
      headers: { Accept: HTML_ACCEPT, 'Content-Type': 'application/x-www-form-urlencoded' },
      timeoutMs: ms,
      signal,
    });
    const results = parseDuckDuckGoResults(html);
    if (!results.length && BOT_CHECK.test(html)) throw new Error('the engine refused the request (bot check)');
    return results;
  });
  if (ddg) return { engine: 'duckduckgo', query: clean, results: ddg };

  // 5. DuckDuckGo Instant Answer API: good for facts, definitions and "who/what is" questions.
  const instant = await tryEngine('duckduckgo-instant', 'DuckDuckGo Instant', async (ms) => {
    const text = await fetchText(fetchFn, `https://api.duckduckgo.com/?q=${encodeURIComponent(clean)}&format=json&no_html=1&skip_disambig=1`, {
      headers: { Accept: 'application/json' },
      timeoutMs: ms,
      signal,
    });
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('the answer was not valid JSON');
    }
    return parseDuckDuckGoInstant(json);
  });
  if (instant) return { engine: 'duckduckgo-instant', query: clean, results: instant };

  if (stop()) throw new Error('Stopped.');
  const why = [
    `DuckDuckGo Lite: ${failed['DuckDuckGo Lite'] || 'no results'}`,
    `Bing: ${failed.Bing || 'no results'}`,
    `Wikipedia: ${failed.Wikipedia || 'no results'}`,
    `DuckDuckGo: ${failed.DuckDuckGo || 'no results'}`,
    `DuckDuckGo Instant: ${failed['DuckDuckGo Instant'] || 'no results'}`,
  ].join('; ');
  throw new Error(`Could not find web results for "${clean}" (${why}). Try simpler words.`);
}
