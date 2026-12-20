// Ultron's mind: every chat, memory, skill, project, task, watcher and question as a dot.
// The window draws it as a particle brain; the context tools let Ultron trace a dot instead of
// rereading a whole chat. Everything here is read from sir's own data on this PC.
import { createHash } from 'node:crypto';
import { extractiveDigest as wordsDigest } from './digests.js';

export const REGIONS = [
  { key: 'memory', title: 'Memory cortex', sub: 'notes · skills', color: '#ff4f8b' },
  { key: 'video', title: 'Video lab', sub: 'clips · ffmpeg', color: '#ff4fd8' },
  { key: 'inbox', title: 'Inbox', sub: 'questions · alerts', color: '#ff7a59' },
  { key: 'schedule', title: 'Schedule', sub: 'tasks · watchers', color: '#ff9a2e' },
  { key: 'projects', title: 'Projects', sub: 'notebooks · next steps', color: '#ff5d5d' },
  { key: 'code', title: 'Code forge', sub: 'terminal · files', color: '#ff2d3f' },
  { key: 'web', title: 'Web', sub: 'browser · search', color: '#b26bff' },
];

export const MIND_LIMITS = { chats: 150, perChat: 60, nodes: 3000, memories: 400, skills: 100, projects: 100, tasks: 100, watchers: 50, questions: 100 };

const WORDS = {
  code: ['code', 'script', 'bug', 'error', 'function', 'python', 'javascript', 'node', 'npm', 'git', 'compile', 'build', 'install', 'debug', 'stack trace', 'powershell', 'terminal', 'json', 'api', 'pine script', 'program'],
  web: ['research', 'search', 'website', 'google', 'browse', 'browser', 'look up', 'news', 'best', 'review', 'compare', 'link', 'url', 'site'],
  video: ['video', 'videos', 'clip', 'clips', 'ffmpeg', 'trim', 'mp4', 'mov', 'obs', 'render', 'youtube', 'tiktok', 'reel', 'reels', 'frames', 'subtitles', 'captions', 'audio', 'edit the video', 'thumbnail'],
  memory: ['remember', 'memory', 'forget', 'note this', 'skill'],
  projects: ['project', 'projects', 'notebook', 'next steps', 'roadmap', 'milestone'],
  schedule: ['schedule', 'scheduled', 'every day', 'every morning', 'weekdays', 'remind', 'reminder', 'watcher', 'watch the folder', 'watch folder'],
  inbox: ['inbox', 'question for you'],
};
const MATCHERS = Object.fromEntries(Object.entries(WORDS).map(([k, list]) => [k, list.map((w) => new RegExp(`(^|[^a-z0-9&])${w.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}(?=$|[^a-z0-9&])`, 'g'))]));

const TOOL_REGION = {
  remember: 'memory', forget: 'memory', recall: 'memory', save_skill: 'memory', forget_skill: 'memory', context_map: 'memory', open_dot: 'memory',
  watch_folder: 'schedule', list_watchers: 'schedule', stop_watcher: 'schedule', schedule_task: 'schedule', list_tasks: 'schedule', cancel_task: 'schedule',
  ask_sir: 'inbox', project_list: 'projects', project_open: 'projects', project_save: 'projects',
  WebSearch: 'web', WebFetch: 'web', open: 'web', web_search: 'web', generate_image: 'web', find_image: 'web', browser_open: 'web', browser_read: 'web', browser_search: 'web',
  Bash: 'code', PowerShell: 'code', bash: 'code', powershell: 'code', shell: 'code', computer: 'code', screenshot: 'web',
  Edit: 'code', Write: 'code', Read: 'code', edit: 'code', write: 'code', read: 'code', Glob: 'code', Grep: 'code', NotebookEdit: 'code',
  sandbox_start: 'code', sandbox_run: 'code', sandbox_stop: 'code',
};
const TOOL_REGION_LOWER = Object.fromEntries(Object.entries(TOOL_REGION).map(([k, v]) => [k.toLowerCase(), v]));
const VIDEO_COMMAND = /\b(ffmpeg|ffprobe|yt-dlp|youtube-dl|handbrake|handbrakecli|mkvmerge|obs64)\b/i;
const STOP = new Set('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its just me my no not of on or our out so than that the their them then there these they this to too up us was we were what when where which who why will with would you your yes sir please thanks thank okay ok also make like want need get got one two new more some any all about know think good really much very still well'.split(' '));

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const toolName = (name) => String(name || '').replace(/^mcp__[a-z0-9_-]+__/i, '');
// Markdown symbols out, words kept (for dots, digests and the map). Nobody reads past the first
// pages of one answer here, and each pattern stays on its line: a runaway answer of 60,000 blank
// lines must not hold the core up.
const TEXT_MAX = 24000;
export function plainText(s) {
  return String(s ?? '')
    .slice(0, TEXT_MAX)
    .replace(/```[\w-]*\n?/g, '')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/\[([^[\]\n]{1,400})\]\([^)\s]{1,2000}\)/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,40}(?:[-*+]|\d{1,9}\.)[ \t]+/gm, '');
}
const textOf = (m) => (Array.isArray(m?.segments) ? m.segments.filter((s) => s && s.type === 'text').map((s) => plainText(s.text)).join(' ') : plainText(m?.text));
const toolsOf = (m) => (Array.isArray(m?.segments) ? m.segments.filter((s) => s && s.type === 'tool') : []);
const asList = (v) => (Array.isArray(v) ? v : []);
const stamp = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? '')); // a plain date is that day here, not midnight in London
  if (d) return new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), 12).getTime();
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : 0;
};

// Distinct words worth matching on: no filler, plurals folded, short codes like GPU kept.
export function keyWords(text, max = 400) {
  const out = new Set();
  for (const raw of String(text || '').match(/[A-Za-z0-9$&][A-Za-z0-9$&'-]*/g) || []) {
    let word = raw.toLowerCase().replace(/'s$/, '').replace(/^'+|'+$/g, '');
    const ticker = raw.length === 2 && /^[A-Z]{2}$/.test(raw);
    if ((word.length < 3 && !ticker) || STOP.has(word) || /^\d+$/.test(word)) continue;
    if (word.length > 4 && word.endsWith('s') && !word.endsWith('ss')) word = word.slice(0, -1);
    out.add(word);
    if (out.size >= max) break;
  }
  return out;
}

function count(text, matchers) {
  let n = 0;
  for (const re of matchers) n += (text.match(re) || []).length;
  return n;
}

// Which part of the brain a chat lives in: its title, sir's words and the tools Ultron used.
export function classifyChat(chat) {
  const title = String(chat?.title || '');
  if (/^(Scheduled|Watcher) · /.test(title)) return 'schedule';
  if (/^Upgrade: /.test(title)) return 'code'; // Ultron working on itself
  const messages = Array.isArray(chat?.messages) ? chat.messages.filter(Boolean) : [];
  const said = clip(messages.filter((m) => m.role === 'user').map((m) => m.text || '').join(' '), 6000).toLowerCase();
  const replied = clip(messages.filter((m) => m.role === 'assistant').map(textOf).join(' '), 6000).toLowerCase();
  const head = title.toLowerCase();
  const score = Object.fromEntries(REGIONS.map((r) => [r.key, 0]));
  for (const [key, matchers] of Object.entries(MATCHERS)) {
    score[key] += 3 * count(head, matchers) + 2 * count(said, matchers) + count(replied, matchers) * 0.5;
  }
  for (const m of messages) {
    for (const seg of toolsOf(m)) {
      const name = toolName(seg.name).toLowerCase();
      const command = seg.input?.command ?? seg.input?.cmd ?? seg.input?.script ?? '';
      if ((name === 'bash' || name === 'powershell' || name === 'shell') && VIDEO_COMMAND.test(String(command))) { score.video += 3; continue; }
      if (name.startsWith('browser_')) { score.web += 2; continue; }
      const region = TOOL_REGION_LOWER[name];
      if (region) score[region] += 2;
    }
  }
  let best = 'memory';
  let top = 0;
  for (const r of REGIONS) if (score[r.key] > top) { best = r.key; top = score[r.key]; }
  return best;
}

// One exchange = sir's message and Ultron's answer to it. Returns them oldest first.
export function exchangesOf(chat, { max = 2000 } = {}) {
  const messages = Array.isArray(chat?.messages) ? chat.messages : [];
  const out = [];
  let cur = null;
  messages.forEach((m, i) => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return;
    if (m.role === 'user' || !cur) {
      cur = { msgIndex: i, ask: m.role === 'user' ? m : null, replies: [], at: stamp(m.ts) };
      out.push(cur);
      if (m.role === 'user') return;
    }
    cur.replies.push(m);
    if (!cur.at) cur.at = stamp(m.ts);
  });
  return out.map((x) => {
    const files = Array.isArray(x.ask?.attachments) ? x.ask.attachments.map((a) => a?.name).filter(Boolean) : [];
    const said = clip(x.ask?.text, max) || (files.length ? `📎 ${files.join(', ')}` : '');
    const answer = clip(x.replies.map(textOf).join(' '), max);
    const tools = [...new Set(x.replies.flatMap(toolsOf).map((s) => toolName(s.name)).filter(Boolean))];
    return {
      msgIndex: x.msgIndex,
      at: x.at,
      said,
      answer,
      tools,
      title: clip(said || (x.ask ? '(empty message)' : '(Ultron on its own)'), 90),
      text: clip(answer || (tools.length ? `Used ${tools.join(', ')}` : ''), 240),
    };
  });
}

// A free digest from the chat's own words: no model, nothing leaves the PC.
// The digester owns the smart extractive summary; the Mind reuses those same words.
export function extractiveDigest(chat) {
  return wordsDigest(chat);
}

// What a chat contributes to the brain; cached by the server until the chat changes.
export function summarizeChat(chat) {
  const exchanges = exchangesOf(chat);
  const asks = exchanges.map((x) => x.said).join(' ');
  return {
    id: chat.id,
    title: clip(chat.title, 90) || 'New chat',
    region: classifyChat(chat),
    at: stamp(chat.updatedAt) || exchanges.at(-1)?.at || 0,
    brief: extractiveDigest(chat),
    exchanges: exchanges.map(({ msgIndex, at, title, text, tools }) => ({ msgIndex, at, title, text, tools })),
    words: keyWords(`${chat.title || ''} ${asks.slice(0, 4000)}`),
  };
}

const factId = (fact) => `m:${createHash('sha1').update(String(fact)).digest('hex').slice(0, 10)}`;

// Largest per-chat share k with sum(min(n, k)) <= budget, so every chat keeps its newest k.
function fairShare(sizes, budget, cap) {
  let lo = 0;
  let hi = cap;
  while (lo < hi) {
    const k = Math.ceil((lo + hi) / 2);
    const used = sizes.reduce((a, n) => a + Math.min(n, k), 0);
    if (used <= budget) lo = k; else hi = k - 1;
  }
  return lo;
}

export function buildMindGraph({ chats, memory = [], skills = [], projects = [], tasks = [], watchers = [], inbox = [], digests = {}, cache = new Map(), limits = {} } = {}) {
  const L = { ...MIND_LIMITS, ...limits };
  const nodes = [];
  const links = [];
  const add = (n) => {
    nodes.push({ weight: 1, ...n, title: clip(n.title, 90) || '(untitled)', text: clip(n.text, 240), at: stamp(n.at) });
  };
  const digestMap = digests && typeof digests === 'object' && !Array.isArray(digests) ? digests : {};
  const memo = cache && typeof cache.get === 'function' && typeof cache.set === 'function' ? cache : new Map();

  // Sir's notes, skills, projects, schedules and questions: newest first, each capped.
  const facts = asList(memory).filter((m) => m && clip(m.fact, 1)).slice(-L.memories);
  for (const m of facts) add({ id: factId(m.fact), kind: 'memory', region: 'memory', title: m.fact, text: m.fact, at: m.date });
  for (const s of asList(skills).filter((x) => x && x.name).slice(0, L.skills)) add({ id: `s:${s.name}`, kind: 'skill', region: 'memory', title: s.name, text: s.description });
  for (const p of asList(projects).filter((x) => x && x.id).slice(0, L.projects)) add({ id: `p:${p.id}`, kind: 'project', region: 'projects', title: p.name, text: [p.goal, p.nextSteps ? `Next: ${p.nextSteps}` : ''].filter(Boolean).join(' · '), at: p.updatedAt });
  for (const t of asList(tasks).filter((x) => x && x.id).slice(0, L.tasks)) add({ id: `t:${t.id}`, kind: 'task', region: 'schedule', title: t.title, text: [t.when, t.instructions].filter(Boolean).join(' · '), at: t.createdAt, chatId: t.chatId || undefined });
  for (const w of asList(watchers).filter((x) => x && x.id).slice(0, L.watchers)) add({ id: `w:${w.id}`, kind: 'watcher', region: 'schedule', title: w.title, text: [`${w.folder || ''} ${w.pattern || ''}`.trim(), w.instructions].filter(Boolean).join(' · '), at: w.createdAt, chatId: w.chatId || undefined });
  for (const q of asList(inbox).filter((x) => x && x.id).slice(0, L.questions)) add({ id: `i:${q.id}`, kind: 'question', region: 'inbox', title: q.question, text: q.source?.title ? `Asked during ${q.source.title}` : 'Asked while working', at: q.askedAt, chatId: q.chatId || undefined });

  // Chats: newest first; a star each, then the newest exchanges that fit.
  let rawIndex = [];
  try { rawIndex = typeof chats?.list === 'function' ? chats.list() : []; } catch { rawIndex = []; }
  const index = asList(rawIndex).filter((c) => c && c.id).sort((a, b) => num(b.updatedAt) - num(a.updatedAt));
  const indexIds = new Set(index.map((c) => c.id));
  if (typeof memo.keys === 'function' && typeof memo.delete === 'function') {
    for (const key of memo.keys()) if (!indexIds.has(key)) memo.delete(key);
  }
  const shown = [];
  for (const entry of index.slice(0, L.chats)) {
    const hit = memo.get(entry.id);
    if (hit && hit.updatedAt === entry.updatedAt && hit.title === entry.title) { shown.push(hit.summary); continue; }
    let chat = null;
    try { chat = chats.get(entry.id); } catch { chat = null; }
    if (!chat) continue;
    const summary = summarizeChat({ ...chat, id: entry.id });
    memo.set(entry.id, { updatedAt: entry.updatedAt, title: entry.title, summary });
    shown.push(summary);
  }
  const budget = Math.max(0, L.nodes - nodes.length - shown.length);
  const k = fairShare(shown.map((c) => c.exchanges.length), budget, L.perChat);
  let exchanges = 0;
  for (const c of shown) {
    const d = digestMap[c.id];
    add({ id: `c:${c.id}`, kind: 'chat', region: c.region, title: c.title, text: d?.text || c.brief, at: c.at, chatId: c.id, size: c.exchanges.length, weight: Math.min(3, 1 + Math.log10(1 + c.exchanges.length)) });
    let prev = `c:${c.id}`;
    for (const x of k > 0 ? c.exchanges.slice(-k) : []) {
      const id = `x:${c.id}:${x.msgIndex}`;
      add({ id, kind: 'exchange', region: c.region, title: x.title, text: x.text, at: x.at, chatId: c.id, msgIndex: x.msgIndex, weight: Math.min(2, 1 + x.tools.length * 0.15) });
      links.push([prev, id]);
      prev = id;
      exchanges += 1;
    }
  }

  // Threads: tasks, watchers and questions to their chats; each note to the chats it is about.
  const has = new Set(nodes.map((n) => n.id));
  for (const n of nodes) if ((n.kind === 'task' || n.kind === 'watcher' || n.kind === 'question') && n.chatId && has.has(`c:${n.chatId}`)) links.push([n.id, `c:${n.chatId}`]);
  // An inverted word index keeps note linking fast on a full graph (400 notes x 150 chats).
  const byWord = new Map();
  for (const c of shown) for (const w of c.words) { const list = byWord.get(w); if (list) list.push(c); else byWord.set(w, [c]); }
  const order = new Map(shown.map((c, i) => [c.id, i]));
  for (const m of facts) {
    const words = keyWords(m.fact);
    if (words.size === 0) continue;
    const sharedWith = new Map();
    for (const w of words) for (const c of byWord.get(w) || []) sharedWith.set(c, (sharedWith.get(c) || 0) + 1);
    const scored = [];
    for (const [c, shared] of sharedWith) if (shared >= 2) scored.push([shared, c.at, c.id]);
    scored.sort((a, b) => b[0] - a[0] || b[1] - a[1] || order.get(a[2]) - order.get(b[2]));
    for (const [, , id] of scored.slice(0, 3)) links.push([factId(m.fact), `c:${id}`]);
  }

  const regionCount = Object.fromEntries(REGIONS.map((r) => [r.key, 0]));
  const kindCount = {};
  for (const n of nodes) {
    if (n.region in regionCount) regionCount[n.region] += 1;
    kindCount[n.kind] = (kindCount[n.kind] || 0) + 1;
  }
  const regions = REGIONS.map((r) => ({ ...r, count: regionCount[r.key] || 0 }));
  const kinds = (kind) => kindCount[kind] || 0;
  return {
    regions,
    nodes,
    links,
    counts: { nodes: nodes.length, links: links.length, chats: shown.length, chatsTotal: index.length, exchanges, digests: shown.filter((c) => digestMap[c.id]?.text).length, memories: kinds('memory'), skills: kinds('skill'), projects: kinds('project'), tasks: kinds('task'), watchers: kinds('watcher'), questions: kinds('question') },
  };
}

// ---- What the context tools say: the map, and one dot opened.
const day = (at) => {
  if (!at) return 'undated';
  const d = new Date(at);
  return Number.isFinite(d.getTime()) ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : 'undated';
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const KIND_WORD = { memory: 'note', skill: 'skill', project: 'project', task: 'task', watcher: 'watcher', question: 'question', chat: 'chat', exchange: 'exchange' };

function line(n, byId) {
  if (n.kind === 'chat') return `- ${n.id} · ${n.region} · ${day(n.at)} · "${n.title}" (${plural(n.size ?? 0, 'exchange')}) — ${n.text}`;
  if (n.kind === 'exchange') return `- ${n.id} · ${n.region} · ${day(n.at)} · in "${byId.get(`c:${n.chatId}`)?.title || 'a chat'}" · sir: "${n.title}"${n.text ? ` → ${n.text}` : ''}`;
  return `- ${n.id} · ${KIND_WORD[n.kind]} · ${day(n.at)} · ${n.title}${n.text && n.text !== n.title ? ` — ${n.text}` : ''}`;
}

export function contextMap({ graph, query = '', exclude = null, limit = 25 }) {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const nodes = graph.nodes.filter((n) => !(exclude && n.chatId === exclude && (n.kind === 'chat' || n.kind === 'exchange')));
  const words = [...keyWords(query)];
  const c = graph.counts;
  if (words.length) {
    const scored = [];
    for (const n of nodes) {
      const head = keyWords(n.title);
      const body = keyWords(n.text);
      let score = 0;
      for (const w of words) score += head.has(w) ? 2 : body.has(w) ? 1 : 0;
      if (score > 0) scored.push([score, n.at, n]);
    }
    scored.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
    const top = scored.slice(0, Math.min(limit, 15)).map((x) => x[2]);
    if (!top.length) return { text: `Nothing on the map matches "${clip(query, 80)}". Try other words, or recall for exact quotes.`, touched: [] };
    return {
      text: [`Best matches for "${clip(query, 80)}" (${top.length}). open_dot an id to read it; digests are summaries, so open the exchange before quoting.`, '', ...top.map((n) => line(n, byId))].join('\n'),
      touched: top.map((n) => n.id),
    };
  }
  const stars = nodes.filter((n) => n.kind === 'chat').slice(0, limit);
  const some = (kind, n) => nodes.filter((x) => x.kind === kind).sort((a, b) => b.at - a.at).slice(0, n);
  const section = (title, list) => (list.length ? ['', `${title}:`, ...list.map((n) => line(n, byId))] : []);
  const shownChats = c.chatsTotal - (exclude && byId.has(`c:${exclude}`) ? 1 : 0);
  const text = [
    `Mind map: ${plural(shownChats, 'chat')} (${stars.length} newest listed), ${plural(c.memories, 'note')}, ${plural(c.skills, 'skill')}, ${plural(c.projects, 'project')}, ${plural(c.tasks, 'task')}, ${plural(c.watchers, 'watcher')}, ${plural(c.questions, 'open question')}.`,
    'open_dot(id) reads one dot: a chat gives its digest and its exchanges, an exchange gives the exact words. Ask context_map with a query (2-4 words) to search every dot.',
    ...section('Chats', stars),
    ...section('Notes (newest)', some('memory', 12)),
    ...section('Projects', some('project', 8)),
    ...section('Tasks and watchers', [...some('task', 6), ...some('watcher', 4)]),
    ...section('Open questions', some('question', 5)),
  ].join('\n');
  return { text, touched: stars.map((n) => n.id) };
}

export function openDot({ id, graph, chats, digests = {}, memory = [], skills = [], projects = [], tasks = [], watchers = [], inbox = [] }) {
  const key = String(id || '').trim();
  const missing = { text: `No dot "${clip(key, 80)}" on the map. Call context_map for the ids.`, touched: [] };
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const node = byId.get(key);
  const threads = (nid) => graph.links.filter(([a, b]) => a === nid || b === nid).map(([a, b]) => (a === nid ? b : a)).filter((x) => byId.get(x)?.kind === 'chat');
  let m;
  if ((m = /^x:(.+):(\d+)$/.exec(key))) {
    const [, chatId, at] = m;
    let chat = null;
    try { chat = chats?.get?.(chatId); } catch { chat = null; }
    const xs = chat ? exchangesOf(chat, { max: 6000 }) : [];
    const i = xs.findIndex((x) => x.msgIndex === Number(at));
    if (i < 0) return missing;
    const x = xs[i];
    const near = [xs[i - 1] && `before: x:${chatId}:${xs[i - 1].msgIndex} "${clip(xs[i - 1].said, 80)}"`, xs[i + 1] && `after: x:${chatId}:${xs[i + 1].msgIndex} "${clip(xs[i + 1].said, 80)}"`].filter(Boolean);
    return {
      text: [`In "${clip(chat.title, 90)}" · ${day(x.at)} · exchange ${i + 1} of ${xs.length}`, `Sir: ${x.said || '(no words)'}`, `Ultron: ${x.answer || '(no text)'}${x.tools.length ? `\n[used ${x.tools.join(', ')}]` : ''}`, near.length ? near.join(' · ') : ''].filter(Boolean).join('\n'),
      touched: [key, `c:${chatId}`],
    };
  }
  if ((m = /^c:(.+)$/.exec(key))) {
    let chat = null;
    try { chat = chats?.get?.(m[1]); } catch { chat = null; }
    if (!chat) return missing;
    const xs = exchangesOf(chat, { max: 120 });
    const d = digests?.[m[1]];
    const listed = xs.slice(-60);
    return {
      text: [
        `"${clip(chat.title, 90) || 'New chat'}" · ${xs.length} exchanges · last ${day(Number(chat.updatedAt) || xs.at(-1)?.at)}`,
        `Digest${d?.by ? ` (${d.by === 'claude' ? 'Haiku' : d.by === 'local' ? 'local brain' : 'from its words'})` : ' (from its words)'}: ${d?.text || extractiveDigest(chat)}`,
        '',
        `Exchanges${xs.length > listed.length ? ` (newest ${listed.length})` : ''}:`,
        ...listed.map((x) => `- x:${m[1]}:${x.msgIndex} · ${day(x.at)} · "${clip(x.said, 100) || '(no words)'}"`),
      ].join('\n'),
      touched: [key],
    };
  }
  if (!node) return missing;
  const linked = threads(key);
  const about = linked.length ? `\nAbout: ${linked.map((c) => `${c} "${byId.get(c).title}"`).join(', ')}` : '';
  if (node.kind === 'memory') {
    const f = (memory || []).find((x) => x && factId(x.fact) === key);
    return { text: `Note (${f?.date || 'undated'}): ${f?.fact || node.title}${about}`, touched: [key, ...linked] };
  }
  if (node.kind === 'skill') {
    const sk = (skills || []).find((x) => `s:${x.name}` === key);
    return { text: `Skill ${sk?.name || node.title}: ${sk?.description || node.text}\nIts full how-to loads as my-skills:${sk?.name || node.title}.`, touched: [key] };
  }
  if (node.kind === 'project') {
    const p = (projects || []).find((x) => `p:${x.id}` === key) || {};
    return { text: [`Project ${p.name || node.title}`, p.goal && `Goal: ${p.goal}`, p.nextSteps && `Next steps: ${p.nextSteps}`, 'project_open gives the whole notebook.'].filter(Boolean).join('\n'), touched: [key] };
  }
  if (node.kind === 'task') {
    const t = (tasks || []).find((x) => `t:${x.id}` === key) || {};
    return { text: [`Scheduled task "${t.title || node.title}" · ${t.when || ''}`, t.instructions && `Instructions: ${t.instructions}`, t.lastRun?.summary && `Last run: ${t.lastRun.summary}`].filter(Boolean).join('\n') + about, touched: [key, ...linked] };
  }
  if (node.kind === 'watcher') {
    const w = (watchers || []).find((x) => `w:${x.id}` === key) || {};
    return { text: [`Watcher "${w.title || node.title}" on ${w.folder || '?'} (${w.pattern || '*'})`, w.instructions && `Instructions: ${w.instructions}`].filter(Boolean).join('\n') + about, touched: [key, ...linked] };
  }
  if (node.kind === 'question') {
    const q = (inbox || []).find((x) => `i:${x.id}` === key) || {};
    return { text: `Open question for sir: ${q.question || node.title}${q.source?.title ? ` (asked during ${q.source.title})` : ''}${about}`, touched: [key, ...linked] };
  }
  return { text: `${node.title}\n${node.text}`, touched: [key] };
}
