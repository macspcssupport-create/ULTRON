// Cost guide: roughly what a reply costs on each brain, from Anthropic's list
// prices (dollars per million tokens) and, once there is enough, sir's own history.

export const PRICES = {
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-fable-5-2': { in: 8, out: 40, cacheRead: 0.2, cacheWrite: 10 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};
const LABELS = { 'claude-opus-5-5': 'Opus 5.5', 'claude-fable-5-2': 'Fable 5.2', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5' };
const MIN_HISTORY = 5;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function nonNeg(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return 0;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

const money = (n) => {
  const v = nonNeg(n);
  return `$${v < 0.01 ? v.toFixed(4) : v.toFixed(2)}`;
};

// A typical Ultron reply: the first message of a chat writes Ultron's toolkit to
// the cache (about 20,000 tokens); later ones read it back.
export function listEstimate(model) {
  const p = typeof model === 'string' && Object.hasOwn(PRICES, model) ? PRICES[model] : null;
  if (!p) return null;
  return {
    firstUsd: r6((20000 * p.cacheWrite + 2000 * p.in + 1500 * p.out) / 1e6),
    followUsd: r6((25000 * p.cacheRead + 2000 * p.in + 1500 * p.out) / 1e6),
  };
}

// Average cost per reply on each Claude brain, from the newest chats.
export function typicalCosts(chats, options = {}) {
  const opts = isPlain(options) ? options : {};
  const recent = Math.max(1, Math.floor(Number(opts.recent)) || 40);
  const maxChats = Math.max(1, Math.floor(Number(opts.maxChats)) || 20);
  let metas = [];
  try {
    metas = typeof chats?.list === 'function' ? chats.list() : [];
  } catch {
    metas = [];
  }
  if (!Array.isArray(metas)) metas = [];
  // The newest chats, whatever order the store lists them in (pinned chats come first).
  const newest = [...metas].sort((a, b) => (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0));
  const per = new Map();
  for (const meta of newest.slice(0, maxChats)) {
    let chat;
    try {
      chat = typeof chats?.get === 'function' ? chats.get(meta?.id) : null;
    } catch {
      chat = null;
    }
    const messages = Array.isArray(chat?.messages) ? chat.messages : [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (!isPlain(m) || m.role !== 'assistant' || m.brain?.kind !== 'claude' || typeof m.brain?.model !== 'string' || !m.brain.model) continue;
      if (typeof m.costUsd !== 'number' || !Number.isFinite(m.costUsd) || m.costUsd < 0) continue;
      let list = per.get(m.brain.model);
      if (!list) {
        list = [];
        per.set(m.brain.model, list);
      }
      if (list.length < recent) list.push(m.costUsd);
    }
  }
  const entries = [];
  for (const [model, list] of per) {
    if (!list.length) continue;
    entries.push([model, { avgUsd: Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10000) / 10000, replies: list.length }]);
  }
  return Object.fromEntries(entries);
}

function typicalFor(model, typical) {
  const t = isPlain(typical) && Object.hasOwn(typical, model) ? typical[model] : null;
  const avg = isPlain(t) ? Number(t.avgUsd) : NaN;
  const replies = isPlain(t) ? Number(t.replies) : 0;
  if (Number.isFinite(avg) && avg >= 0 && Number.isFinite(replies) && replies >= MIN_HISTORY) {
    return { usd: avg, from: 'your recent replies' };
  }
  const est = listEstimate(model);
  return { usd: est ? est.followUsd : 0, from: 'list prices' };
}

// For the Brain menu: one number per brain.
export function costGuideState(typical) {
  return Object.fromEntries(Object.keys(PRICES).map((m) => [m, typicalFor(m, typical).usd]));
}

// For Ultron's cost_guide tool.
export function costGuideText(options = {}) {
  const opts = isPlain(options) ? options : {};
  const typical = opts.typical;
  const limits = isPlain(opts.limits) ? opts.limits : {};
  const spentTodayUsd = nonNeg(opts.spentTodayUsd);
  const daily = nonNeg(limits.dailyBudgetUsd);
  const saver = nonNeg(limits.saverAfterUsd);
  const lines = ['Roughly what a reply costs on each brain (a reply with many tool steps costs several times this):'];
  for (const m of Object.keys(PRICES)) {
    const t = typicalFor(m, typical);
    const first = listEstimate(m);
    lines.push(`- ${LABELS[m]}: about ${money(t.usd)} a reply (${t.from}); the first message of a new chat about ${money(first?.firstUsd)}`);
  }
  lines.push(`Spent today: ${money(spentTodayUsd)}; ${daily > 0 ? `daily limit ${money(daily)}` : 'no daily limit set'}${saver > 0 ? `; switches to Haiku after ${money(saver)}` : ''}.`);
  lines.push('The local brain is free: it runs on this PC.');
  return lines.join('\n');
}
