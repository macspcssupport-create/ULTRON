/* ULTRON - window logic. Talks only to Ultron's core on 127.0.0.1 using the launch token. */
'use strict';
(() => {
  const TOKEN = document.querySelector('meta[name="ultron-token"]').content;
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  // tiny element builder: h('div', {class:'x', onclick: fn}, child, 'text')
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const svg = (paths, cls = '') => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    if (cls) s.setAttribute('class', cls);
    s.innerHTML = paths;
    return s;
  };
  const ICON = {
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    warn: '<path d="M12 3l10 18H2L12 3z"/><path d="M12 10v5M12 18.5v.01"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/><path d="M12 9v4M12 16v.01"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    speak: '<path d="M11 5L6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/>',
    terminal: '<path d="M4 6l6 6-6 6M12 18h8"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    chart: '<path d="M4 19V5M4 19h16M8 15l3-4 3 2 5-6"/>',
    brain: '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 3 3h1V4z"/><path d="M15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-3 3h-1V4z"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    gauge: '<path d="M12 14l4-4"/><path d="M3.3 17a10 10 0 1 1 17.4 0"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    pin: '<path d="M9 4h6l-1 6 3 3v2H7v-2l3-3-1-6z"/><path d="M12 15v6"/>',
    edit: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="M13.5 6.5l3 3"/>',
    agent: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    thumbDown: '<path d="M17 3h3v11h-3z"/><path d="M17 14l-4 7c-1.2 0-2-1-1.8-2.2L12 15H6a2 2 0 0 1-2-2.3l1.2-7A2 2 0 0 1 7.2 4H17"/>',
    mouse: '<rect x="6" y="3" width="12" height="18" rx="6"/><path d="M12 7v4"/>',
    upgrade: '<path d="M12 20V9M7 13l5-5 5 5"/><path d="M5 4h14"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z"/>',
    star: '<path d="M12 3l2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.8 1-6.1L3.2 9.4l6.1-.9z"/>',
  };

  const state = {
    data: null,
    chatId: null,
    attachments: [],
    attaching: 0, // images still being shrunk before they attach
    live: new Map(), // chatId -> { userEl, el }
    busy: new Set(),
    begunAt: new Map(), // chatId -> when this window saw its own reply begin, and end
    endedAt: new Map(),
    confirms: new Map(), // pending OK cards from the core: id -> confirm (so a reload can show them again)
    confirmSettled: new Map(), // confirm ids settled in this window -> when, so a stale state reply cannot bring one back
    taskRunning: new Set(),
    watcherRunning: new Set(),
    pictures: { list: [], total: 0, loaded: false, loading: false, stale: false, seq: 0, urls: new Map(), timer: null, query: '', favoritesOnly: false, searchTimer: null },
    auth: null,
    away: false, // the core did not answer the last time this window asked for its state or the sign-in
    recognition: null,
    usage: { turn: null, chat: null },
    improve: false, // the composer's self-improve switch
    rebooting: false, // the core is restarting into a new version; this window reloads
  };
  // How Ultron addresses sir (the "Ultron calls you" setting).
  const addr = () => state.data?.settings?.address || 'sir';
  // The minimize strip: the layout stays the same page underneath; this only tracks
  // whether the window is in strip mode and which OK card the strip is showing.
  const mini = {
    on: false, pending: false, confirmId: null,
    chrome: null, dpr: 1, answerOpen: false, hasAnswer: false, lastError: '',
    answerHeight: 56, seq: 0, resizing: false,
  };

  // ---------------- API ----------------
  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(path, {
      method,
      headers: { 'X-Ultron-Token': TOKEN, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
    if (res.status === 401) coreRestarted(); // a new launch token: the core restarted since this page loaded
    if (!res.ok) throw Object.assign(new Error((data && data.error) || `HTTP ${res.status}`), { status: res.status });
    return data;
  }

  // sessionStorage can be switched off; none of this may throw.
  const session = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* not kept */ } },
    take(k) {
      const v = session.get(k);
      try { sessionStorage.removeItem(k); } catch { /* gone anyway */ }
      return v;
    },
  };

  function toast(msg, ms = 2600, kind = 'error') {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, ms);
    if (mini.on) miniStatus(msg, kind); // the strip has no room for the toast
  }

  const money = (n, { sign = false } = {}) => {
    const v = Number(n) || 0;
    const s = `$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: Number.isInteger(v) ? 0 : 2, minimumFractionDigits: Number.isInteger(v) ? 0 : 2 })}`;
    if (v < 0) return `−${s}`;
    return sign && v > 0 ? `+${s}` : s;
  };

  // ---------------- token usage ----------------
  const fmtTok = (n) => {
    const v = Math.max(0, Math.round(Number(n) || 0));
    if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}K`;
    return String(v);
  };
  // $ per million tokens: [input, output, cache read, cache write]; used only for the live estimate.
  const PRICES = {
    'claude-opus-5-5': [4, 20, 0.2, 5],
    'claude-fable-5-2': [8, 40, 0.2, 10],
    'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
    'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
  };
  function estimateCost(u) {
    if (u.local) return 0; // the local brain on this PC is free
    const p = PRICES[state.data?.settings.model] || PRICES['claude-opus-5-5'];
    return (u.input * p[0] + (u.output + u.live + u.thinking) * p[1] + u.cacheRead * p[2] + u.cacheWrite * p[3]) / 1e6;
  }
  const blankUsage = () => ({ input: 0, output: 0, live: 0, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, context: 0, contextWindow: 1000000, exact: false });
  const usageOf = (t) => ({ ...blankUsage(), ...(t || {}), live: 0, exact: true });

  function onUsage(ev, u) {
    if (ev.phase === 'request') {
      u.input += ev.input; u.cacheRead += ev.cacheRead; u.cacheWrite += ev.cacheWrite;
      if (!ev.sub) { u.context = ev.input + ev.cacheRead + ev.cacheWrite; u.live = 0; }
    } else if (ev.phase === 'output') {
      u.output += ev.output;
      if (!ev.sub) u.live = 0;
    } else if (ev.phase === 'thinking') {
      u.thinking = ev.estimate;
    } else if (ev.phase === 'final') {
      Object.assign(u, usageOf(ev.totals), { thinking: ev.totals.thinking || 0 });
    }
    if (!u.exact) u.costUsd = estimateCost(u);
    renderUsage();
  }

  function renderUsage() {
    const live = state.usage.turn && !state.usage.turn.exact;
    const u = live ? state.usage.turn : state.usage.chat;
    const chip = $('#usageChip');
    chip.classList.toggle('live', Boolean(live));
    if (!u) $('#usageLine').textContent = '0 tokens';
    else {
      const out = u.output + (u.live || 0);
      const cost = u.local ? 'free' : `${live ? '~' : ''}$${(u.costUsd || 0).toFixed(u.costUsd >= 1 ? 2 : 3)}`;
      $('#usageLine').textContent = `${fmtTok(u.input + u.cacheRead + u.cacheWrite)} in · ${fmtTok(out)} out · ${cost}`;
    }
    if (!$('#usagePop').hidden) renderUsagePop();
    renderUsageToday();
  }

  function usageTable(u, label) {
    if (!u) return '';
    const row = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
    return `<h4>${label}</h4><table>${[
      row('Input (new)', fmtTok(u.input)),
      row('Input from cache', fmtTok(u.cacheRead)),
      row('Written to cache', fmtTok(u.cacheWrite)),
      row('Output', fmtTok(u.output + (u.live || 0)) + (u.live ? ' (live)' : '')),
      u.thinking ? row('Thinking', `${u.exact ? '' : '~'}${fmtTok(u.thinking)}`) : '',
      row('Cost', u.local ? 'Free (local brain)' : `${u.exact ? '' : '~'}$${(u.costUsd || 0).toFixed(4)}`),
    ].join('')}</table>`;
  }

  function renderUsagePop() {
    const { turn, chat } = state.usage;
    const ctxSrc = turn || chat;
    const ctx = ctxSrc?.context || 0;
    const win = ctxSrc?.contextWindow || 1000000;
    const pct = Math.min(100, (ctx / win) * 100);
    $('#usagePop').innerHTML = [
      turn ? usageTable(turn, turn.exact ? 'Last reply' : 'This reply (live)') : '',
      chat ? usageTable(chat, 'This chat') : '<h4>This chat</h4><p class="note">Nothing yet.</p>',
      `<h4>Context window</h4><div class="meter-label"><span>${fmtTok(ctx)} of ${fmtTok(win)}</span><span>${pct.toFixed(1)}%</span></div><div class="meter ctx"><div></div></div>`,
      '<p class="note">Live numbers are estimates; each reply settles to Anthropic\'s exact count when it finishes.</p>',
    ].join('');
    $('#usagePop .meter.ctx div').style.width = `${pct}%`;
  }

  function renderUsageToday() {
    const t = state.data?.usageToday;
    if (!t) return;
    const cell = (label, v) => `<div><span>${label}</span><b>${v}</b></div>`;
    $('#usageToday').innerHTML = cell('In', fmtTok(t.input + t.cacheRead + t.cacheWrite)) + cell('Out', fmtTok(t.output)) + cell('Thinking', fmtTok(t.thinking));
    $('#usageTodayCost').textContent = `$${(t.costUsd || 0).toFixed(2)}`;
    const limit = state.data.settings?.dailyBudgetUsd || 0;
    $('#budgetBlock').hidden = !limit;
    if (limit) {
      const spent = t.costUsd || 0;
      const pct = Math.min(100, (spent / limit) * 100);
      $('#budgetLabel').textContent = `$${spent.toFixed(2)} of today's $${limit.toFixed(2)} limit`;
      $('#budgetPct').textContent = spent >= limit ? 'Used up' : `${pct.toFixed(0)}%`;
      $('#budgetBar').style.width = `${pct}%`;
      $('#budgetBar').classList.toggle('over', spent >= limit * 0.9);
    }
  }

  const emptyItem = (icon, text) => h('li', { class: 'empty' }, svg(ICON[icon]), h('span', {}, text));

  function renderSkills() {
    const list = state.data.skills || [];
    for (const ul of [$('#skillList'), $('#hudSkillList')]) {
      ul.replaceChildren(...list.map((k) => h('li', {}, h('span', {}, h('strong', {}, k.name), ` · ${k.description}`),
        h('button', { type: 'button', title: `Remove ${k.name}`, 'aria-label': `Remove ${k.name}`, onclick: async () => {
          try { state.data.skills = (await api('/api/skills/forget', { method: 'POST', body: { name: k.name } })).skills; } catch (e) { toast(e.message); }
          renderSkills();
        } }, '×'))));
      if (!list.length) ul.append(emptyItem('bolt', 'None yet. Ultron writes one when it works out something worth reusing.'));
    }
    $('#skillsCount').textContent = list.length ? String(list.length) : '';
  }

  // ---------------- markdown ----------------
  // Pictures in an answer may only be inline data pictures. Remote ones are blocked before
  // the cleaned HTML reaches the page (so nothing is fetched), then shown as plain links.
  const MD_SAFE_IMG = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i;
  if (window.DOMPurify && !window.DOMPurify.__ultronSafeImg) {
    window.DOMPurify.__ultronSafeImg = true;
    window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (!node || node.nodeType !== 1) return;
      if (node.tagName === 'IMG') {
        const src = node.getAttribute('src') || '';
        if (MD_SAFE_IMG.test(src)) {
          node.removeAttribute('srcset');
        } else {
          if (src) node.setAttribute('data-ultron-src', src);
          node.removeAttribute('src');
          node.removeAttribute('srcset');
        }
      } else {
        node.removeAttribute('srcset');
        node.removeAttribute('poster');
      }
    });
  }
  function renderMarkdown(el, text) {
    const raw = window.marked ? window.marked.parse(text || '', { gfm: true, breaks: false }) : (text || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    el.innerHTML = window.DOMPurify
      ? window.DOMPurify.sanitize(raw, { FORBID_ATTR: ['style', 'srcset', 'poster', 'background'], FORBID_TAGS: ['style', 'iframe', 'form', 'input', 'button', 'textarea', 'select', 'object', 'embed', 'picture', 'source', 'video', 'audio', 'track'] })
      : '';
    for (const a of $$('a[href]', el)) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    // A reply never loads a picture from the internet by itself: an outside image becomes
    // a link, so reading an answer cannot ping a stranger's server.
    for (const img of $$('img', el)) {
      const src = img.getAttribute('src') || '';
      if (MD_SAFE_IMG.test(src)) continue;
      const blocked = img.getAttribute('data-ultron-src') || '';
      const label = img.getAttribute('alt') || 'image';
      if (/^https?:\/\//i.test(blocked)) img.replaceWith(h('a', { href: blocked, target: '_blank', rel: 'noopener noreferrer' }, label));
      else img.remove();
    }
    for (const pre of $$('pre', el)) {
      const code = $('code', pre) || pre;
      pre.append(h('button', { class: 'copy', type: 'button', onclick: () => copyText(code.textContent, 'Code copied') }, 'Copy'));
    }
  }

  async function copyText(text, msg = 'Copied') {
    try { await navigator.clipboard.writeText(text); toast(msg, 2600, 'done'); } catch { toast('Copy failed'); }
  }

  // The visible chat as clean Markdown, ready to paste into notes or another chat.
  function chatMarkdown() {
    const title = ($('#chatTitle')?.textContent || 'Chat').trim() || 'Chat';
    const lines = [`# ${title}`, '', `_Exported ${new Date().toLocaleString()}_`, ''];
    for (const el of $$('#messages .msg')) {
      if (el.classList.contains('user')) {
        const text = $('.bubble', el)?.innerText.trim();
        if (text) lines.push(`**${addr()}:**`, '', text, '');
      } else {
        const text = $$(':scope > .reply-panel > .body > .md', el).map((d) => d.innerText.trim()).filter(Boolean).join('\n\n');
        if (text) lines.push('**ULTRON:**', '', text, '');
      }
    }
    return `${lines.join('\n').trim()}\n`;
  }

  async function exportChat() {
    if (!$('#messages .msg')) return toast('Open a chat first.');
    await copyText(chatMarkdown(), 'Chat copied as Markdown');
    return undefined;
  }

  // A safe file name for the chat: the title as shown, without characters Windows
  // does not allow in file names, ending in .md.
  function chatFileName() {
    const title = chatShownTitle(($('#chatTitle')?.textContent || '').trim());
    const clean = title.replace(/[\x00-\x1f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '');
    let base = (clean || 'chat').slice(0, 80).trim() || 'chat';
    if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base)) base = `chat-${base}`; // names Windows reserves
    return `${base}.md`;
  }

  // Save the same Markdown that Copy chat makes as a real file (in Downloads).
  function downloadChat() {
    if (!$('#messages .msg')) { toast('Open a chat first.'); return false; }
    const name = chatFileName();
    const url = URL.createObjectURL(new Blob([chatMarkdown()], { type: 'text/markdown;charset=utf-8' }));
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* already gone */ } }, 10000);
    toast(`Saving ${name}…`);
    return true;
  }

  function openShortcuts() {
    const modal = $('#shortcutsModal');
    if (!modal || modal.open || $('#settingsModal').open || $('#lightboxModal')?.open) return;
    modal.showModal();
  }

  // ---------------- minimize strip ----------------
  // The strip is a quiet obsidian slip fused to the top edge of the screen (56px tall). Requests
  // sent from it carry watch: 'auto': the core looks at the screen only when the request needs
  // it and sends {type:'watch', on}. A reply drops down as a readable sheet; the chevron in the
  // action row folds it back up and opens it again.
  const MINI_COMPACT = 56, MINI_ANSWER_MIN = 150, MINI_ANSWER_MAX = 360;
  const MINI_IDLE = 'Ready · screen only when needed';
  let miniResizeChain = Promise.resolve();
  const miniWait = (ms) => new Promise((r) => setTimeout(r, ms));
  const miniReducedMotion = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };

  function measureMiniChrome() {
    const dpr = window.devicePixelRatio || 1;
    return {
      chrome: {
        w: Math.max(0, Math.round((window.outerWidth - window.innerWidth) * dpr)),
        h: Math.max(0, Math.round((window.outerHeight - window.innerHeight) * dpr)),
      },
      dpr,
    };
  }

  // Reloaded in the strip: reuse the browser chrome and scale measured before the window shrank.
  function rememberMiniChrome() {
    const saved = session.get('ultron.miniChrome');
    if (saved) {
      try {
        const v = JSON.parse(saved);
        if (v && v.chrome && Number.isFinite(Number(v.chrome.w)) && Number.isFinite(Number(v.chrome.h))) {
          mini.chrome = { w: Math.max(0, Math.round(Number(v.chrome.w))), h: Math.max(0, Math.round(Number(v.chrome.h))) };
          const d = Number(v.dpr);
          mini.dpr = Number.isFinite(d) && d > 0 ? d : (window.devicePixelRatio || 1);
        }
      } catch { /* measure below */ }
    }
    if (!mini.chrome) {
      const m = measureMiniChrome();
      mini.chrome = m.chrome;
      mini.dpr = m.dpr;
    }
  }

  function saveMiniChrome(chrome, dpr) {
    mini.chrome = chrome;
    mini.dpr = dpr;
    session.set('ultron.miniChrome', JSON.stringify({ chrome, dpr }));
  }

  // The tuck chevron in the action row: up puts the reply away, down reopens it, and it is
  // hidden (CSS) while there is no stored reply. The id stays #miniTuck.
  function updateMiniTuck() {
    const tuck = $('#miniTuck');
    if (!tuck) return;
    const open = mini.answerOpen === true;
    const has = mini.hasAnswer === true;
    tuck.disabled = !has;
    tuck.setAttribute('aria-expanded', String(open));
    const label = open ? 'Put answer away' : has ? 'Open answer' : 'No answer to open';
    tuck.title = label;
    tuck.setAttribute('aria-label', label);
  }

  function clearMiniAnswerClasses() {
    const strip = $('#miniStrip');
    if (!strip) return;
    strip.classList.remove('mini-open', 'mini-closing', 'mini-has-answer', 'mini-answer-error', 'mini-measuring');
  }

  function miniStatus(text, kind = '') {
    const strip = $('#miniStrip');
    const el = $('#miniStatus');
    if (!strip || !el) return;
    const line = String(text ?? '').replace(/\s+/g, ' ').trim() || 'Ready';
    if (el.textContent !== line) el.textContent = line;
    el.title = line;
    strip.classList.toggle('mini-busy', kind === 'busy' || kind === 'watch');
    strip.classList.toggle('mini-error', kind === 'error');
    strip.classList.toggle('mini-done', kind === 'done');
    strip.classList.toggle('mini-watch', kind === 'watch');
    strip.classList.toggle('mini-confirm-on', kind === 'confirm');
  }

  function updateMiniComposer() {
    const btn = $('#miniSend');
    const input = $('#miniInput');
    if (!btn || !input) return;
    const busy = Boolean(state.chatId && state.busy.has(state.chatId));
    btn.classList.toggle('busy', busy);
    btn.title = busy ? 'Stop (Esc)' : 'Send';
    btn.setAttribute('aria-label', busy ? 'Stop' : 'Send');
    btn.disabled = !busy && !input.value.trim();
  }

  function setMiniUi(on) {
    mini.on = on === true;
    mini.seq += 1;
    mini.resizing = false;
    session.set('ultron.mini', mini.on ? '1' : ''); // a reload in the strip paints the strip at once
    document.documentElement.classList.toggle('mini', mini.on);
    const strip = $('#miniStrip');
    if (strip) strip.hidden = !mini.on;
    mini.answerOpen = false;
    mini.hasAnswer = false;
    mini.lastError = '';
    mini.answerHeight = MINI_COMPACT;
    clearMiniAnswerClasses();
    const body = $('#miniAnswerBody');
    if (body) body.innerHTML = '';
    const picsEl = $('#miniAnswerPics');
    if (picsEl) { picsEl.replaceChildren(); picsEl.hidden = true; }
    const noteEl = $('#miniAnswerNote');
    if (noteEl) noteEl.textContent = '';
    const answer = $('#miniAnswer');
    if (answer) answer.scrollTop = 0;
    if (mini.on) {
      rememberMiniChrome();
      updateMiniTuck();
      miniStatus(MINI_IDLE);
      updateMiniComposer();
      setTimeout(() => { try { $('#miniInput')?.focus(); } catch { /* not ready */ } }, 30);
    } else {
      mini.confirmId = null;
      mini.chrome = null;
      mini.dpr = 1;
      session.set('ultron.miniChrome', '');
      const cf = $('#miniConfirm');
      if (cf) cf.hidden = true;
      updateMiniTuck();
    }
  }

  // Resizes the sheet; calls run one at a time in the page and in the core, so a tuck and a
  // drop can never overtake each other.
  function miniResize(height) {
    const h = Math.max(MINI_COMPACT, Math.min(560, Math.round(Number(height) || MINI_COMPACT)));
    const body = { on: true, height: h, chrome: mini.chrome || undefined, dpr: mini.dpr || undefined };
    const run = miniResizeChain.then(async () => {
      const r = await api('/api/mini', { method: 'POST', body });
      if (!r || r.applied === false) throw new Error(r?.error || 'Could not resize the top strip.');
      mini.answerHeight = h;
      return r;
    });
    miniResizeChain = run.then(() => {}, () => {});
    return run;
  }

  async function enterMini() {
    if (mini.on || mini.pending) return;
    mini.pending = true;
    setMiniUi(true);
    miniStatus('Shrinking to the top strip…', 'busy');
    try {
      // The core needs the browser frame (title bar, borders) and display scale so the slip
      // lands at the top edge with nothing but page visible.
      const m = measureMiniChrome();
      saveMiniChrome(m.chrome, m.dpr);
      let r = await api('/api/mini', { method: 'POST', body: { on: true, height: MINI_COMPACT, chrome: m.chrome, dpr: m.dpr } });
      if (r && r.remeasure) {
        // The window was maximized or minimized: its frame there differs from the restored one.
        // The helper restored it first, so measure the normal browser frame now and call again.
        await miniWait(90);
        const m2 = measureMiniChrome();
        saveMiniChrome(m2.chrome, m2.dpr);
        r = await api('/api/mini', { method: 'POST', body: { on: true, height: MINI_COMPACT, chrome: m2.chrome, dpr: m2.dpr } });
      }
      if (r && r.remeasure) {
        // The window still was not normal after the restore step; do not pretend the strip is on.
        setMiniUi(false);
        toast('Could not shrink the window to the top strip. Try again.');
        return;
      }
      if (!r || r.applied === false) {
        setMiniUi(false);
        toast(r?.error || 'Could not shrink the window to the top strip.');
        return;
      }
      if (state.data) state.data.mini = true;
      mini.answerHeight = MINI_COMPACT;
      miniStatus(MINI_IDLE);
      syncMiniConfirm();
    } catch (e) {
      setMiniUi(false);
      toast(e.message || 'Could not shrink the window to the top strip.');
    } finally {
      mini.pending = false;
      updateMiniComposer();
    }
  }

  async function exitMini() {
    if (!mini.on || mini.pending) return;
    mini.pending = true;
    mini.seq += 1;
    try {
      await miniResizeChain.catch(() => {}); // let an in-flight drop or tuck settle before restoring
      const r = await api('/api/mini', { method: 'POST', body: { on: false } });
      if (r && r.applied === false) {
        // The window may still be clipped: stay in strip mode so the user can try again.
        toast(r.error || 'Could not put the window back.');
        return;
      }
      if (state.data) state.data.mini = false;
      mini.pending = false;
      setMiniUi(false);
      updateComposer();
      setTimeout(() => { try { $('#input')?.focus(); } catch { /* not ready */ } }, 40);
    } catch (e) {
      toast(e.message || 'Could not put the window back.');
    } finally {
      mini.pending = false;
    }
  }

  function toggleMini() {
    if (mini.pending) return;
    if (mini.on) exitMini();
    else enterMini();
  }

  function miniStart(watch) {
    if (!mini.on) return;
    const mode = watch === true ? true : watch === 'auto' ? 'auto' : false;
    mini.seq += 1;
    mini.resizing = false;
    mini.confirmId = null;
    const cf = $('#miniConfirm');
    if (cf) cf.hidden = true;
    const had = mini.answerOpen || mini.hasAnswer || (mini.answerHeight || MINI_COMPACT) > MINI_COMPACT;
    mini.answerOpen = false;
    mini.hasAnswer = false;
    mini.lastError = '';
    clearMiniAnswerClasses();
    updateMiniTuck();
    if (had) {
      mini.answerHeight = MINI_COMPACT;
      miniResize(MINI_COMPACT).catch((e) => console.warn('mini tuck:', e.message));
    }
    if (mode === true) miniStatus('Looking at your screen…', 'watch');
    else if (mode === 'auto') miniStatus('Reading your request…', 'busy');
    else miniStatus('Thinking…', 'busy');
    updateMiniComposer();
  }

  function miniWatch(on) {
    if (!mini.on) return;
    if (on) miniStatus('Looking at your screen…', 'watch');
    else miniStatus('Thinking…', 'busy');
    updateMiniComposer();
  }

  function miniActivity(name, input) {
    if (!mini.on) return;
    const [title, detail] = toolLabel(name, input);
    miniStatus(detail ? `Using tools · ${title} · ${String(detail).split('\n')[0].slice(0, 60)}` : `Using tools · ${title}`, 'busy');
  }

  function miniMeasureAnswerHeight() {
    const strip = $('#miniStrip');
    const answer = $('#miniAnswer');
    if (!strip || !answer) return MINI_COMPACT + MINI_ANSWER_MIN;
    strip.classList.add('mini-measuring');
    let content = 0;
    try { content = answer.scrollHeight || 0; } catch { content = 0; }
    strip.classList.remove('mini-measuring');
    const view = Math.max(MINI_ANSWER_MIN, Math.min(MINI_ANSWER_MAX, Math.round(content || MINI_ANSWER_MIN)));
    return MINI_COMPACT + view;
  }

  async function miniOpenAnswer() {
    if (!mini.on || mini.answerOpen || !mini.hasAnswer || mini.resizing) return;
    const strip = $('#miniStrip');
    const turn = mini.seq;
    const wantH = miniMeasureAnswerHeight();
    mini.resizing = true;
    try {
      await miniResize(wantH);
    } catch (e) {
      mini.resizing = false;
      if (mini.on && mini.seq === turn) miniStatus(e.message || 'Could not open the reply.', 'error');
      return;
    }
    mini.resizing = false;
    if (!mini.on || mini.seq !== turn) return;
    mini.answerOpen = true;
    strip?.classList.remove('mini-closing', 'mini-measuring');
    strip?.classList.add('mini-open', 'mini-has-answer');
    const answer = $('#miniAnswer');
    if (answer) answer.scrollTop = 0;
    if (mini.lastError) miniStatus(`Stopped · ${plainText(mini.lastError).slice(0, 72)}`, 'error');
    else miniStatus('Reply ready · ↑ to tuck', 'done');
    updateMiniTuck();
    updateMiniComposer();
  }

  async function miniTuckAnswer() {
    if (!mini.on || !mini.answerOpen || mini.resizing) return;
    const strip = $('#miniStrip');
    const turn = ++mini.seq;
    mini.resizing = true;
    strip?.classList.add('mini-closing');
    if (!miniReducedMotion()) await miniWait(150);
    if (!mini.on || mini.seq !== turn) { mini.resizing = false; return; }
    mini.answerOpen = false;
    strip?.classList.remove('mini-open', 'mini-closing');
    strip?.classList.add('mini-has-answer');
    updateMiniTuck();
    try {
      await miniResize(MINI_COMPACT);
    } catch (e) {
      mini.resizing = false;
      if (mini.on && mini.seq === turn) miniStatus(e.message || 'Could not tuck the answer.', 'error');
      return;
    }
    mini.resizing = false;
    if (!mini.on || mini.seq !== turn) return;
    miniStatus(mini.lastError ? 'Stopped · ↓ to reopen' : 'Ready · ↓ to reopen', mini.lastError ? 'error' : 'done');
    updateMiniTuck();
    updateMiniComposer();
  }

  function miniToggleAnswer() {
    if (!mini.on || mini.resizing) return;
    if (mini.answerOpen) miniTuckAnswer();
    else if (mini.hasAnswer) miniOpenAnswer();
  }

  async function miniReply(text, error, pictures = []) {
    if (!mini.on) return;
    const full = String(text || '').trim();
    const err = error ? String(error) : '';
    const body = full || err || 'Done.';
    const strip = $('#miniStrip');
    const turn = mini.seq;
    mini.hasAnswer = true;
    mini.lastError = err;
    mini.answerOpen = false;
    const bodyEl = $('#miniAnswerBody');
    if (bodyEl) renderMarkdown(bodyEl, body);
    // A picture made or found in the strip shows with the reply, not only in the big window.
    const picsEl = $('#miniAnswerPics');
    if (picsEl) {
      const srcs = toolPictures(pictures);
      picsEl.replaceChildren(...srcs.map((src) => h('img', { src, alt: 'Picture from Ultron' })));
      picsEl.hidden = !srcs.length;
    }
    const note = $('#miniAnswerNote');
    if (note) note.textContent = err ? 'ULTRON · STOPPED EARLY' : 'ULTRON · REPLY';
    clearMiniAnswerClasses();
    strip?.classList.toggle('mini-answer-error', Boolean(err));
    strip?.classList.add('mini-has-answer');
    updateMiniTuck();
    const wantH = miniMeasureAnswerHeight();
    mini.resizing = true;
    try {
      await miniResize(wantH);
    } catch (e) {
      mini.resizing = false;
      if (!mini.on || mini.seq !== turn) return;
      miniStatus(err ? `Stopped · ${plainText(err).slice(0, 70)}` : 'Reply ready · ↓ to open', err ? 'error' : 'done');
      updateMiniComposer();
      return;
    }
    mini.resizing = false;
    if (!mini.on || mini.seq !== turn) return;
    mini.answerOpen = true;
    strip?.classList.remove('mini-closing', 'mini-measuring');
    strip?.classList.add('mini-open', 'mini-has-answer');
    const answer = $('#miniAnswer');
    if (answer) answer.scrollTop = 0;
    miniStatus(err ? `Stopped · ${plainText(err).slice(0, 70)}` : 'Reply ready · ↑ to tuck', err ? 'error' : 'done');
    updateMiniTuck();
    updateMiniComposer();
  }

  function miniConfirm(ev, chatId) {
    if (!mini.on) return;
    if (chatId && state.chatId && chatId !== state.chatId) return;
    mini.confirmId = ev.id;
    const cf = $('#miniConfirm');
    if (cf) cf.hidden = false;
    miniStatus(`Needs your OK · ${plainText(ev.command).slice(0, 80)}`, 'confirm');
  }

  function miniConfirmResult(id, allowed) {
    if (!mini.on || mini.confirmId !== id) return;
    mini.confirmId = null;
    const cf = $('#miniConfirm');
    if (cf) cf.hidden = true;
    miniStatus(allowed ? 'Allowed. Running it now…' : 'Declined. It did not run.', allowed ? 'busy' : '');
  }

  // Shows Allow/Deny again when a pending OK comes back into the strip (reload, or shrinking
  // again while a command still waits), and hides them if it was answered or stopped elsewhere.
  function syncMiniConfirm() {
    if (!mini.on) return;
    const pending = [...state.confirms.values()].filter((c) => c && c.id);
    const mine = pending.find((c) => !c.chatId || !state.chatId || c.chatId === state.chatId) || null;
    const cf = $('#miniConfirm');
    if (mine) {
      if (mini.confirmId !== mine.id) miniConfirm(mine, mine.chatId);
      return;
    }
    if (mini.confirmId) {
      mini.confirmId = null;
      if (cf) cf.hidden = true;
      const el = $('#miniStatus');
      if (el && /^Needs your OK/.test(el.textContent)) miniStatus(MINI_IDLE);
    }
  }

  async function answerMiniConfirm(allow) {
    const id = mini.confirmId;
    if (!id) return;
    const cf = $('#miniConfirm');
    const buttons = [$('#miniAllow'), $('#miniDeny')].filter(Boolean);
    for (const b of buttons) b.disabled = true;
    try {
      const r = await api('/api/confirm', { method: 'POST', body: { id, allow } });
      if (r && r.ok === false) {
        mini.confirmId = null;
        if (cf) cf.hidden = true;
        settleConfirmById(id, allow);
        miniStatus('That request was already answered.');
        refreshState();
      } else {
        mini.confirmId = null;
        if (cf) cf.hidden = true;
        settleConfirmById(id, allow);
        miniStatus(allow ? 'Allowed. Running it now…' : 'Declined. It did not run.', allow ? 'busy' : '');
      }
    } catch (e) {
      // Keep the Allow/Deny buttons and the pending id so the user can try again.
      if (cf) cf.hidden = false;
      miniStatus(e.message || 'Could not send your answer. Try again.', 'error');
      refreshState();
    } finally {
      for (const b of buttons) b.disabled = false;
    }
  }

  function miniSubmit() {
    const box = $('#miniInput');
    if (!box) return;
    if (state.chatId && state.busy.has(state.chatId)) { stopTurn(); return; }
    const text = box.value.trim();
    if (!text) return;
    box.value = '';
    updateMiniComposer();
    send(text, { watch: 'auto' });
  }

  function plainText(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, ' (code) ')
      .replace(/^\|.*\|$/gm, '')
      .replace(/[#*_>`~]/g, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ---------------- voice ----------------
  function pickVoice() {
    const voices = window.speechSynthesis ? speechSynthesis.getVoices() : [];
    const wanted = [/Guy/i, /Davis/i, /Christopher/i, /Ryan/i, /David/i, /Daniel/i, /UK English Male/i, /Alex/i];
    for (const re of wanted) {
      const v = voices.find((x) => re.test(x.name) && /^en/i.test(x.lang));
      if (v) return v;
    }
    return voices.find((v) => /^en/i.test(v.lang)) || null;
  }
  // force: read it even with voice replies off (a wake-word request is answered aloud).
  function speak(md, { force = false } = {}) {
    if ((!state.data?.settings.voiceReplies && !force) || !window.speechSynthesis) return;
    const text = plainText(md).slice(0, 1200);
    if (!text) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = 1.02;
    u.pitch = 0.82;
    // Stop listening for the wake word while speaking, so Ultron never hears itself.
    wake.speaking = u;
    pauseWake();
    const done = () => {
      if (wake.speaking !== u) return;
      wake.speaking = null;
      resumeWake();
    };
    const end = () => { done(); updateCore(); };
    u.onend = u.onerror = end;
    u.onboundary = beatCore;
    setTimeout(end, Math.max(8000, text.length * 90)); // in case the browser never reports the end
    speechSynthesis.speak(u);
    updateCore();
  }

  // ---------------- wake word ----------------
  const wake = { on: false, rec: null, armedUntil: 0, paused: false, failures: 0, timer: null, speaking: null };
  const SpeechRec = () => window.SpeechRecognition || window.webkitSpeechRecognition;

  function setWakeUi() {
    const armed = wake.on && Date.now() < wake.armedUntil;
    $('#wakeChip').hidden = !wake.on;
    $('#wakeChip').classList.toggle('armed', armed);
    $('#wakeText').textContent = armed ? `Yes, ${state.data?.settings.address || 'sir'}?` : 'Listening';
    $('#setWake').checked = wake.on;
    updateCore();
  }

  function wakeListen() {
    if (!wake.on || wake.paused || wake.rec) return;
    const rec = new (SpeechRec())();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = false;
    rec.onresult = (e) => {
      wake.failures = 0;
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        if (!e.results[i].isFinal) continue;
        const r = window.UltronWake.parseWake(e.results[i][0].transcript, Date.now() < wake.armedUntil);
        if (r.arm) {
          wake.armedUntil = Date.now() + 8000;
          setTimeout(setWakeUi, 8100);
        } else if (r.command) {
          wake.armedUntil = 0;
          wakeCommand(r.command);
        }
        setWakeUi();
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        setWake(false);
        toast('The wake word needs the microphone. Allow it for this window, then switch the wake word on again in Settings.');
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        wake.failures += 1;
      }
    };
    rec.onend = () => {
      if (wake.rec === rec) wake.rec = null;
      if (!wake.on || wake.paused) return;
      clearTimeout(wake.timer);
      // Listening restarts whenever the browser ends it; back off if the speech service keeps failing.
      wake.timer = setTimeout(wakeListen, Math.min(30000, 300 * 2 ** Math.min(wake.failures, 7)));
    };
    wake.rec = rec;
    try { rec.start(); } catch { wake.rec = null; }
  }

  function setWake(on) {
    if (on && !SpeechRec()) {
      toast('The wake word needs Microsoft Edge or Google Chrome.');
      on = false;
    }
    wake.on = on;
    localStorage.setItem('ultron.wake', on ? 'on' : 'off');
    if (on) {
      wakeListen();
    } else {
      clearTimeout(wake.timer);
      const rec = wake.rec;
      wake.rec = null;
      rec?.abort();
    }
    setWakeUi();
  }

  function pauseWake() {
    wake.paused = true;
    clearTimeout(wake.timer);
    const rec = wake.rec;
    wake.rec = null;
    rec?.abort();
  }

  function resumeWake() {
    wake.paused = false;
    if (wake.on && !wake.speaking && !state.recognition) wakeListen();
  }

  function wakeCommand(text) {
    if (state.recognition) return;
    if (state.chatId && state.busy.has(state.chatId)) {
      toast('Ultron is still working on this chat.');
      return;
    }
    state.wakeTurn = true;
    send(text, mini.on ? { watch: 'auto' } : {});
  }
  if (window.speechSynthesis) speechSynthesis.onvoiceschanged = () => {};

  function toggleMic() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return toast('Voice input is not available in this window.');
    if (state.recognition) { state.recognition.stop(); return undefined; }
    pauseWake(); // push-to-talk takes the microphone
    const rec = new SR();
    setTimeout(updateCore, 0);
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    let finalText = '';
    const forMini = mini.on; // the strip has its own box; the turn starts from where the mic was pressed
    const box = forMini ? $('#miniInput') : $('#input');
    const base = box.value ? `${box.value.trim()} ` : '';
    rec.onresult = (e) => {
      let interim = '';
      for (const r of e.results) (r.isFinal ? (finalText += r[0].transcript) : (interim += r[0].transcript));
      box.value = base + finalText + interim;
      if (forMini) updateMiniComposer();
      else autoSize();
    };
    rec.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') toast(`Mic: ${e.error}`); };
    rec.onend = () => {
      state.recognition = null;
      $('#micBtn').classList.remove('listening');
      $('#miniMic')?.classList.remove('listening');
      updateCore();
      resumeWake();
      if (finalText.trim()) { if (mini.on) miniSubmit(); else sendFromComposer(); }
    };
    state.recognition = rec;
    $('#micBtn').classList.add('listening');
    $('#miniMic')?.classList.add('listening');
    if (window.speechSynthesis) speechSynthesis.cancel();
    rec.start();
    return undefined;
  }

    // ---------------- chats ----------------
  function groupLabel(ts) {
    const d = new Date(ts);
    const today = new Date();
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    if (ts >= start) return 'Today';
    if (ts >= start - 86400000) return 'Yesterday';
    if (ts >= start - 7 * 86400000) return 'Previous 7 days';
    return d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  }

  // Chats Ultron started on its own get a tag; a fresh start shows where it came from.
  function chatBadge(title) {
    if (/^Scheduled · /.test(title)) return h('span', { class: 'chat-badge' }, 'Auto');
    if (/^Watcher · /.test(title)) return h('span', { class: 'chat-badge watch' }, 'Watcher');
    if (/^Upgrade: /.test(title)) return h('span', { class: 'chat-badge upgrade' }, 'Upgrade');
    if (/ · continued$/.test(title)) return h('span', { class: 'chat-badge fresh' }, 'Fresh');
    return null;
  }
  const chatShownTitle = (title) => title.replace(/^(?:(?:Scheduled|Watcher) · |Upgrade: )/, '').replace(/ · continued$/, '');

  // Chat search: title matches come from the list in memory; message matches come
  // from the core. `seq` drops a late answer after the search box changed.
  const chatHits = { query: '', hits: [], terms: [], total: 0, more: false, loading: false, error: '', timer: null, seq: 0 };

  function resetChatHits() {
    clearTimeout(chatHits.timer);
    chatHits.seq += 1;
    chatHits.query = '';
    chatHits.hits = [];
    chatHits.terms = [];
    chatHits.total = 0;
    chatHits.more = false;
    chatHits.loading = false;
    chatHits.error = '';
  }

  function clearChatSearch(focus = true) {
    const input = $('#chatSearch');
    const had = Boolean(input.value);
    input.value = '';
    resetChatHits();
    renderChatList();
    if (focus && had) input.focus();
  }

  // Look inside every chat's messages. A short wait collects fast typing; the
  // title filter stays instant while this runs.
  function runChatSearch({ immediate = false, openFirst = false } = {}) {
    const q = $('#chatSearch').value.trim();
    clearTimeout(chatHits.timer);
    if (!q) { resetChatHits(); renderChatList(); return; }
    const seq = (chatHits.seq += 1);
    chatHits.query = q.toLowerCase(); // the list compares it with the lowercased search box
    chatHits.hits = [];
    chatHits.terms = [];
    chatHits.total = 0;
    chatHits.more = false;
    chatHits.loading = true;
    chatHits.error = '';
    renderChatList();
    const go = async () => {
      let r = null;
      let error = '';
      try {
        r = await api(`/api/search?q=${encodeURIComponent(q)}&limit=30`);
      } catch (e) {
        error = e?.message || 'Search failed';
      }
      if (seq !== chatHits.seq) return; // the search box changed meanwhile
      chatHits.hits = Array.isArray(r?.hits) ? r.hits : [];
      chatHits.terms = Array.isArray(r?.terms) ? r.terms : [];
      chatHits.total = Number.isFinite(Number(r?.total)) ? Number(r.total) : chatHits.hits.length;
      chatHits.more = r?.more === true;
      chatHits.error = error;
      chatHits.loading = false;
      renderChatList();
      // Enter pressed while the search was on its way: open the first hit now that it is here,
      // unless sir has already clicked somewhere else on the way.
      const first = openFirst && chatHits.hits[0];
      if (first && typeof first.chatId === 'string' && first.chatId && document.activeElement === $('#chatSearch')) {
        openChat(first.chatId, { at: Number(first.index) });
      }
    };
    if (immediate) go(); else chatHits.timer = setTimeout(go, 180);
  }

  // Mark the words matched by the core inside a snippet (text nodes only, so safe).
  function highlightTerms(text, terms = []) {
    const frag = document.createDocumentFragment();
    const s = String(text ?? '');
    const list = (Array.isArray(terms) ? terms : [])
      .map((t) => String(t ?? '').trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    if (!list.length) { frag.append(s); return frag; }
    const pattern = list.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const re = new RegExp(pattern, 'gi');
    let last = 0;
    for (const m of s.matchAll(re)) {
      if (!m[0]) continue;
      if (m.index > last) frag.append(s.slice(last, m.index));
      frag.append(h('mark', {}, m[0]));
      last = m.index + m[0].length;
    }
    if (last < s.length) frag.append(s.slice(last));
    return frag;
  }

  // Pinned chats first, then the most recent ones: the same order the core sends.
  const byPinnedThenRecent = (a, b) => (Number(b.pinned === true) - Number(a.pinned === true)) || ((Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  let renaming = null; // { id, value } while a chat name is being edited in the sidebar

  // Put an entry returned by the core (pin, rename) into the sidebar state.
  function applyChatEntry(entry, fallbackId) {
    const id = (entry && entry.id) || fallbackId;
    if (!id || !state.data) return;
    const chats = Array.isArray(state.data.chats) ? state.data.chats : (state.data.chats = []);
    const i = chats.findIndex((x) => x.id === id);
    if (i >= 0) chats[i] = { ...chats[i], ...(entry || {}), pinned: (entry?.pinned ?? chats[i].pinned) === true };
    else if (entry) chats.push({ ...entry, pinned: entry.pinned === true });
    chats.sort(byPinnedThenRecent);
  }

  async function toggleChatPin(c) {
    try {
      const r = await api(`/api/chats/${encodeURIComponent(c.id)}/pin`, { method: 'POST', body: { pinned: !(c.pinned === true) } });
      applyChatEntry(r?.chat, c.id);
      renderChatList();
      toast(r?.chat?.pinned === true ? 'Chat pinned to the top.' : 'Chat unpinned.');
    } catch (e) { toast(e.message); }
  }

  function startRename(c) {
    if (renaming && renaming.id === c.id) return;
    renaming = { id: c.id, value: chatShownTitle(c.title) };
    renderChatList();
  }

  // A chat row while its name is edited: Enter or leaving the field saves, Esc cancels.
  function chatRenameRow(c) {
    const input = h('input', {
      class: 'chat-rename', type: 'text', value: renaming.value ?? c.title, maxlength: '80',
      'aria-label': 'Chat name', spellcheck: 'false', autocomplete: 'off',
    });
    let done = false;
    const keepEditing = () => {
      done = false;
      requestAnimationFrame(() => { if (renaming && renaming.id === c.id) { const el = $('.chat-rename'); if (el) { el.focus(); el.select(); } } });
    };
    const cancel = () => {
      if (done) return;
      done = true;
      renaming = null;
      renderChatList();
      requestAnimationFrame(() => $(`.chat-item[data-chat-id="${c.id}"]`)?.focus());
    };
    const save = async () => {
      if (done) return;
      done = true;
      const clean = input.value.replace(/\s+/g, ' ').trim();
      if (!clean) { toast('A chat name cannot be empty.'); keepEditing(); return; }
      if (clean.length > 80) { toast('Keep the chat name under 80 characters.'); keepEditing(); return; }
      if (clean === chatShownTitle(c.title)) { renaming = null; renderChatList(); return; }
      try {
        const r = await api(`/api/chats/${encodeURIComponent(c.id)}/rename`, { method: 'POST', body: { title: clean } });
        renaming = null;
        applyChatEntry(r?.chat, c.id);
        if (state.chatId === c.id) $('#chatTitle').textContent = r?.chat?.title || clean;
        renderChatList();
        toast('Chat renamed.');
      } catch (e) {
        toast(e.message);
        renaming = null;
        renderChatList();
      }
    };
    input.addEventListener('input', () => { if (renaming && renaming.id === c.id) renaming.value = input.value; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.ultronHandled = true; save(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.ultronHandled = true; cancel(); }
    });
    // A list re-render replaces this field with a fresh one; that blur is not sir leaving it.
    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (done || document.querySelector('.chat-rename') !== input) return;
        if (input._ultronKeep) return; // the list put the same field back: sir is still typing
        save();
      }, 0);
    });
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    requestAnimationFrame(() => { input.focus(); input.select(); });
    return h('div', { class: 'chat-item renaming', 'data-chat-id': c.id }, h('span', { class: 't' }, input));
  }

  function chatRow(c) {
    if (renaming && renaming.id === c.id) return chatRenameRow(c);
    const pinned = c.pinned === true;
    return h('div', {
      class: `chat-item${c.id === state.chatId ? ' active' : ''}${pinned ? ' pinned' : ''}`,
      title: c.title, 'data-chat-id': c.id, role: 'button', tabindex: '0',
      onclick: (e) => { if (e.detail > 1) return; openChat(c.id); },
      onkeydown: (e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChat(c.id); }
      },
    },
      chatBadge(c.title),
      // Double-click (or two quick clicks, which the first click's re-render can split) starts a rename.
      h('span', {
        class: 't',
        onclick: (e) => { if (e.detail === 2) { e.stopPropagation(); e.preventDefault(); startRename(c); } },
        ondblclick: (e) => { e.stopPropagation(); e.preventDefault(); startRename(c); },
      }, chatShownTitle(c.title)),
      state.busy.has(c.id) ? h('span', { class: 'busy', title: 'Working' }) : null,
      h('span', {
        class: `icon-btn pin${pinned ? ' on' : ''}`, title: pinned ? 'Unpin chat' : 'Pin chat', role: 'button', tabindex: '0',
        'aria-label': pinned ? 'Unpin chat' : 'Pin chat', 'aria-pressed': String(pinned),
        onclick: (e) => { e.stopPropagation(); e.preventDefault(); toggleChatPin(c); },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); toggleChatPin(c); } },
      }, svg(ICON.pin)),
      h('span', {
        class: 'icon-btn ren', title: 'Rename chat', role: 'button', tabindex: '0', 'aria-label': 'Rename chat',
        onclick: (e) => { e.stopPropagation(); e.preventDefault(); startRename(c); },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); startRename(c); } },
      }, svg(ICON.edit)),
      h('span', {
        class: 'icon-btn del', title: 'Delete chat', role: 'button', tabindex: '0', 'aria-label': 'Delete chat',
        onclick: (e) => { e.stopPropagation(); deleteChat(c); },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); deleteChat(c); } },
      }, svg(ICON.trash)));
  }

  function renderChatList() {
    const list = $('#chatList');
    const input = $('#chatSearch');
    const raw = input.value.trim();
    const q = raw.toLowerCase();
    const chats = [...(state.data?.chats || [])].sort(byPinnedThenRecent);
    // A name being edited keeps its same field across list refreshes (the 60 s state
    // poll must not steal focus or select the text again).
    const renamingRow = renaming ? list.querySelector('.chat-item.renaming') : null;
    const keepRename = renamingRow && renamingRow.dataset.chatId === renaming.id ? renamingRow : null;
    const keepInput = keepRename?.querySelector('.chat-rename') || null;
    const keepFocus = Boolean(keepInput && document.activeElement === keepInput);
    if (keepInput) keepInput._ultronKeep = true;
    list.replaceChildren();
    let group = null;
    let titleShown = 0;
    const matched = new Set();
    for (const c of chats) {
      if (q && !c.title.toLowerCase().includes(q)) continue;
      titleShown += 1;
      matched.add(c.id);
      const g = c.pinned === true ? 'Pinned' : groupLabel(c.updatedAt);
      if (g !== group) { group = g; list.append(h('div', { class: 'chat-group' }, g)); }
      list.append(renaming && keepRename && renaming.id === c.id ? keepRename : chatRow(c));
    }
    if (keepInput) {
      if (keepFocus && keepInput.isConnected && document.activeElement !== keepInput) keepInput.focus({ preventScroll: true });
      setTimeout(() => { keepInput._ultronKeep = false; }, 0);
    }
    const ready = Boolean(q) && chatHits.query === q && !chatHits.loading;
    const hits = ready ? chatHits.hits.filter((x) => x && typeof x.chatId === 'string' && x.chatId && typeof x.snippet === 'string') : [];
    if (q) {
      for (const hit of hits) matched.add(hit.chatId);
      if (hits.length) {
        list.append(h('div', { class: 'chat-group search-group' }, 'In messages'));
        for (const hit of hits) {
          const title = chatShownTitle(String(hit.title || '')) || 'Chat';
          const who = hit.role === 'user' ? 'You' : 'Ultron';
          list.append(h('button', {
            type: 'button', class: 'search-hit', title: `Open ${title} at this message`,
            onclick: () => { openChat(hit.chatId, { at: Number(hit.index) }); },
          },
            h('span', { class: 'search-hit-title' }, `${title} · ${who}`),
            h('span', { class: 'search-hit-snippet' }, highlightTerms(hit.snippet, chatHits.terms)),
          ));
        }
        if (chatHits.more) list.append(h('div', { class: 'search-status' }, `Showing the first ${hits.length} of ${chatHits.total} message matches.`));
      } else if (!ready) {
        list.append(h('div', { class: 'search-status' }, 'Searching messages…'));
      } else if (chatHits.error) {
        list.append(h('div', { class: 'search-status' }, `Message search failed: ${chatHits.error}`));
      }
    }
    const count = $('#chatSearchCount');
    if (count) { count.hidden = !q; count.textContent = q ? `${matched.size}/${chats.length}` : ''; }
    const clear = $('#chatSearchClear');
    if (clear) clear.hidden = !q;
    if (!titleShown && !hits.length) {
      if (q) {
        // While the first message search is on its way, do not say "nothing found" yet.
        if (ready) {
          list.append(h('div', { class: 'chat-empty' }, svg(ICON.search), h('strong', {}, 'No chats match'), h('span', {}, `Nothing found for “${raw}”.`),
            h('button', { class: 'btn ghost', type: 'button', onclick: () => clearChatSearch() }, 'Clear search')));
        }
      } else {
        list.append(h('div', { class: 'chat-empty' }, svg(ICON.chat), h('strong', {}, 'No chats yet'), h('span', {}, 'Start a new chat and it will show up here.')));
      }
    }
  }

  async function deleteChat(c) {
    if (!window.confirm(`Delete "${c.title}"?`)) return;
    try {
      await api(`/api/chats/${c.id}`, { method: 'DELETE' });
      if (state.chatId === c.id) newChat();
      await refreshState();
    } catch (e) { toast(e.message); }
  }

  function newChat() {
    opening += 1; // a chat still loading stays closed
    desiredChat = null;
    state.chatId = null;
    state.usage = { turn: null, chat: null };
    renderUsage();
    $('#messages').replaceChildren();
    $('#welcome').hidden = false;
    $('#chatTitle').textContent = 'New chat';
    $('#freshBanner').hidden = true;
    renderChatList();
    updateComposer();
    updateJumpLatest();
    $('#input').focus();
  }

  // A long chat makes every message reread it all; Fresh start begins a new chat from its digest.
  const LONG_CHAT = 120000;
  const freshNo = () => new Set(JSON.parse(session.get('ultron.freshNo') || '[]')); // chats sir said "Not now" to
  function updateFresh(context) {
    const id = state.chatId;
    const show = Boolean(id) && Number(context) >= LONG_CHAT && !freshNo().has(id) && !state.busy.has(id);
    if (show) $('#freshText').textContent = `This chat is long: each message rereads about ${Math.round(context / 1000)}k tokens. Fresh start opens a new chat that begins from a short digest of this one (Ultron can still open its parts).`;
    $('#freshBanner').hidden = !show;
  }
  const lastContext = (chat) => [...(chat.messages || [])].reverse().find((m) => m.role === 'assistant')?.usage?.context || 0;

  async function freshStart() {
    const from = state.chatId;
    if (!from) return;
    $('#freshGo').disabled = true;
    toast('Writing a digest of this chat…', 6000);
    try {
      const r = await api('/api/chats/fresh', { method: 'POST', body: { chatId: from } });
      await refreshState();
      await openChat(r.chatId);
      toast(`Fresh start: Ultron carries a ${r.by === 'claude' ? 'Haiku' : r.by === 'local' ? 'local' : 'free'} digest of "${state.data.chats.find((c) => c.id === from)?.title || 'the old chat'}".`, 6000);
    } catch (e) {
      toast(e.message);
    } finally {
      $('#freshGo').disabled = false;
    }
  }

  // Bring a message into view and light it for a moment (from the Mind view).
  function showMessage(index) {
    const el = $(`#messages [data-idx="${Number(index)}"]`);
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('found');
    setTimeout(() => el.classList.remove('found'), 2400);
    return true;
  }

  let opening = 0;
  let desiredChat = null; // the chat last asked for, even while another load is still in flight
  async function openChat(id, { at, again = false } = {}) {
    const pending = desiredChat;
    desiredChat = id;
    if (id === state.chatId && !again && pending === id) {
      if (at === undefined || showMessage(at)) return;
      if (state.live.has(id)) { scrollDown(true); return; } // still being written: it is at the end
    }
    const mine = opening += 1;
    try {
      const chat = await api(`/api/chats/${id}`);
      if (mine !== opening) return; // another chat was picked meanwhile
      state.chatId = id;
      state.usage = { turn: null, chat: chat.usage ? usageOf(chat.usage) : null };
      renderUsage();
      $('#chatTitle').textContent = chat.title;
      $('#welcome').hidden = true;
      const box = $('#messages');
      box.replaceChildren();
      const live = state.live.get(id);
      const msgs = live ? chat.messages.slice(0, -1) : chat.messages;
      msgs.forEach((m, i) => {
        const el = m.role === 'user' ? userMessage(m.text, m.attachments) : savedAssistant(m);
        el.dataset.idx = String(i);
        box.append(el);
      });
      if (live) box.append(live.userEl, live.el);
      else if (/^Upgrade: /.test(chat.title)) showUpgrade(id);
      restoreConfirms(id, box);
      markLast();
      renderChatList();
      updateComposer();
      updateFresh(chat.long ? lastContext(chat) : 0);
      scrollDown(true);
      if (at !== undefined) showMessage(at);
    } catch (e) { toast(e.message); }
  }

  const reloadChat = () => openChat(state.chatId, { again: true });

  function markLast() {
    $$('.msg.assistant').forEach((m) => m.classList.remove('last'));
    const all = $$('.msg.assistant');
    if (all.length) all[all.length - 1].classList.add('last');
  }

  // ---------------- messages ----------------
  function userMessage(text, attachments = []) {
    const names = (attachments || []).map((a) => (typeof a === 'string' ? a.split(/[\\/]/).pop().replace(/^[0-9a-f]{8}-/, '') : a.name));
    return h('div', { class: 'msg user' },
      names.length ? h('div', { class: 'att-row' }, names.map((n) => h('span', { class: 'chip' }, svg(ICON.file), h('span', {}, n)))) : null,
      text ? h('div', { class: 'bubble' }, text) : null);
  }

  // Ultron's reasoning summaries: short ✦ lines, grouped, click to read a long one in full.
  function thoughtLine(body, text) {
    let box = body.lastElementChild;
    if (box && box.classList.contains('thinking')) box = box.previousElementSibling;
    if (!box || !box.classList.contains('thoughts')) {
      box = h('div', { class: 'thoughts' });
      const panel = body.querySelector(':scope > .thinking');
      body.insertBefore(box, panel || null);
    }
    const line = h('div', { class: 'thought-line', title: 'Click to read it all' }, String(text || '').trim());
    line.addEventListener('click', () => line.classList.toggle('open'));
    box.append(line);
    return line;
  }

  // While Ultron works: a small live brain, the time, and what it is thinking right now.
  function thinkingPanel() {
    const time = h('span', { class: 'th-time' }, '00:00');
    const now = h('div', { class: 'th-now' }, 'Working');
    const canvas = h('canvas');
    const el = h('div', { class: 'thinking' }, h('div', {}, h('div', { class: 'th-head' }, h('span', { class: 'dot' }), 'Thinking', time), now), h('div', { class: 'th-brain' }, canvas));
    const started = Date.now();
    const tick = setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      time.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }, 1000);
    const brain = () => {
      if (!window.UltronBrain || !el.isConnected) return null;
      const b = canvas.__brain || UltronBrain.mount(canvas, { kind: 'mini' });
      b.setState('thinking');
      return b;
    };
    return {
      el,
      shown() { brain(); },
      say(text) { now.textContent = String(text || '').replace(/\s+/g, ' ').trim().slice(-220) || 'Working'; },
      fire(region) { brain()?.fire(region); },
      stop() { clearInterval(tick); canvas.__brain?.destroy(); },
    };
  }

  // ---------------- the Mind ----------------
  let mind = null;
  const mindStream = (ev) => {
    if (!mind) return;
    const last = mind.stream.at(-1);
    if (ev.append && last && last.kind === 'thought') { last.text += ev.text; if (mind.isOpen) mind.renderStream(); return; }
    mind.push(ev);
  };
  const mindLive = (on, line) => mind?.setLive(on, line);
  // The first line of a reply as plain words (for the Mind's input line).
  const plainLine = (md) => String(md || '').split('\n').map((l) => l.replace(/[*_`#>]+/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^\s*(?:[-+]|\d+\.)\s+/, '').trim()).find(Boolean) || '';

  // What each part of Ultron is doing, for the Mind's Systems panel.
  function systemsRows() {
    const d = state.data || {};
    const s = d.settings || {};
    const a = state.auth || {};
    const ready = a.loggedIn || a.hasApiKey;
    const brainName = s.brain === 'auto' ? 'auto' : s.brain === 'local' ? 'local' : (modelLabel(s.model) || '').toLowerCase();
    const tasks = (d.tasks || []).filter((t) => !t.done).length;
    const watching = (d.watchers || []).length;
    const rows = [
      { name: 'core', status: 'Live', tone: 'live' },
      { name: `engine · ${brainName}`, status: !a.engine ? 'Missing' : ready ? 'Live' : 'Sign in', tone: !a.engine ? 'off' : ready ? 'live' : 'warm' },
      { name: 'wake word', status: wake.on ? 'Live' : 'Off', tone: wake.on ? 'live' : 'off' },
      { name: 'voice out', status: s.voiceReplies ? 'Live' : 'Off', tone: s.voiceReplies ? 'live' : 'off' },
      { name: "ultron's browser", status: browser.open ? 'Open' : 'Closed', tone: browser.open ? 'live' : 'off' },
      { name: 'scheduler', status: tasks ? `${tasks} task${tasks === 1 ? '' : 's'}` : 'Idle', tone: tasks ? 'live' : 'off' },
      { name: 'watchers', status: watching ? `Watching ${watching}` : 'Off', tone: watching ? 'live' : 'off' },
      { name: `local brain${s.localModel ? ` · ${s.localModel.split(':')[0].split('/').pop()}` : ''}`, status: s.localModel ? (s.brain === 'local' ? 'Live' : 'Standby') : 'Off', tone: s.localModel ? (s.brain === 'local' ? 'live' : 'warm') : 'off' },
      { name: `digests · ${s.digests === 'off' ? 'off' : s.digests === 'local' ? 'local only' : 'local, haiku'}`, status: mind?.graph ? `${mind.graph.counts.digests || 0} written` : (s.digests === 'off' ? 'Off' : 'On'), tone: s.digests === 'off' ? 'off' : 'live' },
    ];
    return rows;
  }

  // A dot was clicked: open the chat at that exchange, or show the item in its panel.
  function openDot(n) {
    if (n.kind === 'chat') return openChat(n.chatId);
    if (n.kind === 'exchange') return openChat(n.chatId, { at: n.msgIndex });
    const where = { memory: ['ultron', '#memoryList'], skill: ['ultron', '#skillsCard'], project: ['ultron', '#projectCard'], task: ['ultron', '#taskCard'], watcher: ['ultron', '#watcherCard'], question: ['ultron', '#inboxCard'] }[n.kind];
    if (!where) return undefined;
    if (localStorage.getItem('ultron.hud') === 'off') { localStorage.setItem('ultron.hud', 'on'); applyPanels(); }
    showTab(where[0]);
    const el = $(where[1])?.closest('.card') || $(where[1]);
    if (el) { el.scrollIntoView({ block: 'nearest' }); el.classList.add('found'); setTimeout(() => el.classList.remove('found'), 2400); }
    return undefined;
  }

  function setupMind() {
    if (!window.UltronMind) return;
    mind = UltronMind.create({
      api,
      openDot,
      send: (text) => { // the chat updates behind; the brain shows the work
        if (state.chatId && state.busy.has(state.chatId)) { toast(`Still working, ${addr()}. Stop it first, or wait a moment: your words stay here.`, 4200); return false; }
        send(text);
        return true;
      },
      systems: systemsRows,
      state: () => state.coreState || 'idle',
      busy: () => Boolean(state.chatId && state.busy.has(state.chatId)),
      stop: () => stopTurn(),
    });
    $('#mindBtn').onclick = () => mind.toggle();
    $('#welcomeCore').addEventListener('click', () => mind.open());
    document.addEventListener('keydown', (e) => {
      if (bootRun.active || state.rebooting) return; // the start-up screen is in front
      const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]') || e.target.id === 'bView';
      if (mind.isOpen) {
        if (e.key === 'Escape') { e.preventDefault(); e.ultronHandled = true; mind.close(); $('#input').focus(); return; }
        if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === '/') { e.preventDefault(); $('#mindInput').focus(); }
        else if (e.key.toLowerCase() === 'c') { e.preventDefault(); mind.close(); $('#input').focus(); }
        else if (e.key.toLowerCase() === 'm') { e.preventDefault(); mind.close(); }
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || $('#settingsModal').open || $('#shortcutsModal').open || $('#lightboxModal')?.open) return;
      if (e.key.toLowerCase() === 'm') { e.preventDefault(); mind.open(); }
    }, true);
  }

  // Ultron touched dots (live channel): strands in the Mind and in the small brains.
  function onMindTouch(ev) {
    if (!mind) return;
    mind.touch(ev.touch);
    const regions = new Set((ev.touch || []).map((id) => mind.graph?.nodes.find((n) => n.id === id)?.region).filter(Boolean));
    for (const r of regions) fireCores(r);
  }

  // A strand in every brain on screen to the part Ultron is using.
  function fireCores(region) {
    for (const c of $$('.ucore canvas')) c.__brain?.fire(region);
  }

  function assistantShell() {
    const body = h('div', { class: 'body' });
    const meta = h('div', { class: 'meta' });
    const face = window.UltronBrain ? UltronBrain.avatarURL(34) : 'ultron.svg';
    const el = h('div', { class: 'msg assistant' }, h('div', { class: 'avatar' }, h('img', { class: 'face', src: face, alt: '' })), h('div', { class: 'reply-panel' }, body, meta));
    return { el, body, meta };
  }

  // The computer tool: what one screen action did, as [title, detail].
  const SCREEN_VERBS = {
    screenshot: 'Looked at your screen', observe: "Read the window's controls", zoom: 'Zoomed in on the screen', read_text: 'Read the text on screen',
    windows: 'Listed the open windows', left_click: 'Clicked', right_click: 'Right-clicked', double_click: 'Double-clicked', triple_click: 'Triple-clicked',
    middle_click: 'Middle-clicked', click_element: 'Clicked', mouse_move: 'Moved the mouse', left_click_drag: 'Dragged', left_mouse_down: 'Pressed the mouse button',
    left_mouse_up: 'Let go of the mouse button', scroll: 'Scrolled', type: 'Typed', key: 'Pressed', wait: 'Waited', cursor_position: 'Checked the cursor',
  };
  // Actions that only look; anything else moves the mouse or types.
  const LOOK_ONLY = new Set(['screenshot', 'zoom', 'observe', 'read_text', 'windows', 'cursor_position', 'wait']);
  const CLICK_ACTIONS = new Set(['left_click', 'right_click', 'double_click', 'triple_click', 'middle_click', 'click_element']);
  function screenStep(i = {}) {
    const a = i.action;
    if (a === 'click_text') return ['Clicked', `"${i.text || ''}"`];
    if (a === 'focus_window') return ['Switched to', i.window || 'a window'];
    if (a === 'observe') return [SCREEN_VERBS.observe, i.all ? 'all of them' : ''];
    if (a === 'zoom' || a === 'read_text') return [SCREEN_VERBS[a], Array.isArray(i.region) ? `region ${i.region.join(', ')}` : ''];
    const where = Number.isInteger(i.element) ? `element ${i.element}` : Array.isArray(i.coordinate) ? `at ${i.coordinate.join(', ')}` : '';
    if (CLICK_ACTIONS.has(a)) return [SCREEN_VERBS[a], [where, i.text ? `holding ${i.text}` : ''].filter(Boolean).join(' ')];
    if (a === 'scroll') return [SCREEN_VERBS.scroll, [i.scroll_direction, where].filter(Boolean).join(' ')];
    if (a === 'wait') return [SCREEN_VERBS.wait, Number.isFinite(i.duration) ? `${i.duration} s` : ''];
    return [SCREEN_VERBS[a] || 'Used the mouse', i.text || where];
  }
  // A batch ("actions") runs several steps under one look at the end.
  function screenLabel(i = {}) {
    if (!Array.isArray(i.actions) || !i.actions.length) return screenStep(i);
    const steps = i.actions.map((s) => screenStep(s || {}).filter(Boolean).join(' '));
    return [`Did ${i.actions.length} step${i.actions.length === 1 ? '' : 's'} on screen`, steps.join(' → ')];
  }
  const actsOnScreen = (i = {}) => (Array.isArray(i.actions) && i.actions.length
    ? i.actions.some((s) => s && !LOOK_ONLY.has(s.action))
    : Boolean(i.action) && !LOOK_ONLY.has(i.action));

  const TOOL_LABELS = {
    Bash: (i) => ['Ran a command', i.description || i.command],
    PowerShell: (i) => ['Ran PowerShell', i.description || i.command],
    Read: (i) => ['Read a file', i.file_path],
    Write: (i) => ['Wrote a file', i.file_path],
    Edit: (i) => ['Edited a file', i.file_path],
    NotebookEdit: (i) => ['Edited a notebook', i.notebook_path],
    Glob: (i) => ['Looked for files', i.pattern],
    Grep: (i) => ['Searched inside files', i.pattern],
    WebSearch: (i) => ['Searched the web', i.query],
    WebFetch: (i) => ['Read a web page', i.url],
    Task: (i) => ['Sent a helper agent', i.description],
    Agent: (i) => ['Sent a helper agent', i.description],
    Skill: (i) => ['Loaded a skill', (i.skill || i.name || '').replace(/^ultron:/, '')],
    TodoWrite: () => ['Updated the plan', ''],
    mcp__ultron__screenshot: () => ['Looked at your screen', ''],
    mcp__ultron__browser_open: (i) => ['Opened in its browser', i.url],
    mcp__ultron__browser_read: (i) => [i.mode === 'text' ? 'Read the page text' : 'Read the page', ''],
    mcp__ultron__browser_screenshot: () => ['Looked at its browser', ''],
    mcp__ultron__browser_click: (i) => ['Clicked', i.ref ? `ref ${i.ref}` : i.selector || (Number.isFinite(i.x) ? `at ${i.x}, ${i.y}` : '')],
    mcp__ultron__browser_type: (i) => ['Typed', i.text],
    mcp__ultron__browser_press: (i) => ['Pressed', i.keys],
    mcp__ultron__browser_scroll: () => ['Scrolled', ''],
    mcp__ultron__browser_eval: (i) => ['Ran code in the page', i.expression],
    mcp__ultron__browser_console: () => ['Checked the console', ''],
    mcp__ultron__browser_nav: (i) => ['Browser', i.action],
    mcp__ultron__browser_select: (i) => ['Selected an option', i.ref ? `ref ${i.ref}` : i.selector || i.label || i.value || ''],
    mcp__ultron__browser_hover: (i) => ['Hovered on the page', i.ref ? `ref ${i.ref}` : i.selector || ''],
    mcp__ultron__browser_wait: (i) => ['Waited on the page', i.selector || i.text || (Number.isFinite(Number(i.ms)) && i.ms ? `${i.ms} ms` : '')],
    mcp__ultron__web_search: (i) => ['Searched the web', i.query],
    mcp__ultron__generate_image: (i) => ['Generated a picture', i.prompt],
    mcp__ultron__find_image: (i) => ['Found a picture', i.query],
    mcp__ultron__computer: (i) => screenLabel(i),
    mcp__ultron__open: (i) => ['Opened on your PC', i.target || ''],
    mcp__ultron__watch_folder: (i) => ['Started watching a folder', i.folder],
    mcp__ultron__list_watchers: () => ['Checked its watchers', ''],
    mcp__ultron__stop_watcher: (i) => ['Stopped a watcher', i.title],
    mcp__ultron__ask_sir: (i) => [`Asked ${addr()}`, i.question],
    mcp__ultron__project_list: () => ['Checked its projects', ''],
    mcp__ultron__project_open: (i) => ['Opened a project notebook', i.name],
    mcp__ultron__project_save: (i) => ['Updated a project notebook', i.name],
    mcp__ultron__cost_guide: () => ['Checked what replies cost', ''],
    mcp__ultron__sandbox_start: () => ['Opened its sandbox', ''],
    mcp__ultron__sandbox_run: (i) => ['Ran in the sandbox', i.command],
    mcp__ultron__sandbox_stop: () => ['Closed its sandbox', ''],
    mcp__ultron__remember: (i) => ['Saved to memory', i.fact],
    mcp__ultron__forget: (i) => ['Removed from memory', i.words],
    mcp__ultron__recall: (i) => ['Searched past chats', i.query],
    mcp__ultron__context_map: (i) => ['Read its mind map', i.query || ''],
    mcp__ultron__open_dot: (i) => ['Opened a dot in its mind', i.id],
    mcp__ultron__save_skill: (i) => ['Taught itself a skill', i.name],
    mcp__ultron__forget_skill: (i) => ['Dropped a skill', i.name],
    mcp__ultron__schedule_task: (i) => ['Scheduled a task', i.title],
    mcp__ultron__list_tasks: () => ['Checked its schedule', ''],
    mcp__ultron__cancel_task: (i) => ['Cancelled a task', i.task],
  };
  const TOOL_ICONS = { Bash: 'terminal', PowerShell: 'terminal', Read: 'file', Write: 'file', Edit: 'file', Glob: 'search', Grep: 'search', WebSearch: 'globe', WebFetch: 'globe', Task: 'agent', Agent: 'agent', Skill: 'bolt', mcp__ultron__screenshot: 'eye', mcp__ultron__recall: 'search', mcp__ultron__context_map: 'brain', mcp__ultron__open_dot: 'brain', mcp__ultron__save_skill: 'bolt', mcp__ultron__forget_skill: 'bolt', mcp__ultron__schedule_task: 'clock', mcp__ultron__list_tasks: 'clock', mcp__ultron__cancel_task: 'clock', mcp__ultron__watch_folder: 'eye', mcp__ultron__list_watchers: 'eye', mcp__ultron__stop_watcher: 'eye', mcp__ultron__ask_sir: 'agent', mcp__ultron__remember: 'brain', mcp__ultron__forget: 'brain', mcp__ultron__project_list: 'file', mcp__ultron__project_open: 'file', mcp__ultron__project_save: 'file', mcp__ultron__cost_guide: 'gauge', mcp__ultron__sandbox_start: 'shield', mcp__ultron__sandbox_run: 'terminal', mcp__ultron__sandbox_stop: 'shield', mcp__ultron__generate_image: 'eye', mcp__ultron__find_image: 'eye', mcp__ultron__web_search: 'search', mcp__ultron__open: 'globe' };
  function toolIcon(name, input = {}) {
    if (name === 'mcp__ultron__computer') return actsOnScreen(input || {}) ? 'mouse' : 'eye';
    return TOOL_ICONS[name] || (name.startsWith('mcp__ultron__browser_') ? 'globe' : name.startsWith('mcp__ultron__') ? 'chart' : 'bolt');
  }

  // The part of Ultron's brain each tool uses: the colored tag on a step, and the strand in the brain.
  const TOOL_TAGS = {
    Bash: ['code', 'Terminal'], PowerShell: ['code', 'Terminal'], Read: ['code', 'Files'], Write: ['code', 'Files'], Edit: ['code', 'Files'], NotebookEdit: ['code', 'Files'], Glob: ['code', 'Files'], Grep: ['code', 'Search'],
    WebSearch: ['web', 'Web'], WebFetch: ['web', 'Web'], Task: ['memory', 'Team'], Agent: ['memory', 'Team'], Skill: ['memory', 'Skill'], TodoWrite: ['projects', 'Plan'],
    mcp__ultron__screenshot: ['web', 'Screen'], mcp__ultron__cost_guide: ['memory', 'Cost'],
    mcp__ultron__remember: ['memory', 'Memory'], mcp__ultron__forget: ['memory', 'Memory'], mcp__ultron__recall: ['memory', 'Recall'], mcp__ultron__context_map: ['memory', 'Mind'], mcp__ultron__open_dot: ['memory', 'Mind'], mcp__ultron__save_skill: ['memory', 'Skill'], mcp__ultron__forget_skill: ['memory', 'Skill'],
    mcp__ultron__schedule_task: ['schedule', 'Schedule'], mcp__ultron__list_tasks: ['schedule', 'Schedule'], mcp__ultron__cancel_task: ['schedule', 'Schedule'], mcp__ultron__watch_folder: ['schedule', 'Watch'], mcp__ultron__list_watchers: ['schedule', 'Watch'], mcp__ultron__stop_watcher: ['schedule', 'Watch'],
    mcp__ultron__ask_sir: ['inbox', 'Ask'], mcp__ultron__project_list: ['projects', 'Project'], mcp__ultron__project_open: ['projects', 'Project'], mcp__ultron__project_save: ['projects', 'Project'],
    mcp__ultron__sandbox_start: ['code', 'Sandbox'], mcp__ultron__sandbox_run: ['code', 'Sandbox'], mcp__ultron__sandbox_stop: ['code', 'Sandbox'],
    mcp__ultron__generate_image: ['web', 'Image'], mcp__ultron__find_image: ['web', 'Image'], mcp__ultron__web_search: ['web', 'Web'], mcp__ultron__open: ['web', 'Open'],
  };
  function toolTag(name, input = {}) {
    if ((name === 'Bash' || name === 'PowerShell') && /\b(ffmpeg|ffprobe|yt-dlp)\b/i.test(String(input?.command || ''))) return ['video', 'Video'];
    if (name === 'mcp__ultron__computer') return actsOnScreen(input || {}) ? ['code', 'Mouse'] : ['web', 'Screen'];
    if (TOOL_TAGS[name]) return TOOL_TAGS[name];
    if (name.startsWith('mcp__ultron__browser_')) return ['web', 'Browser'];
    return ['code', 'Tool'];
  }

  function toolLabel(name, input = {}) {
    const f = TOOL_LABELS[name];
    if (f) { const [a, b] = f(input || {}); return [a, b || '']; }
    if (name.startsWith('mcp__ultron__')) return [name.slice(13).replace(/_/g, ' '), ''];
    return [name, ''];
  }

  // Whole files written by a tool can be huge: the card shows the start of them.
  const INPUT_SHOWN = 4000;
  function inputPreview(input) {
    const text = input ? String(input.command || JSON.stringify(input, null, 2)) : '';
    return text.length > INPUT_SHOWN ? `${text.slice(0, INPUT_SHOWN)}\n… (${(text.length - INPUT_SHOWN).toLocaleString('en-US')} more characters)` : text;
  }

  const PICTURE_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);
  // A tool picture as a data URL. Only real picture types and valid base64 get through.
  function pictureSrc(img) {
    if (!img || typeof img !== 'object') return '';
    const rawMime = String(img.mimeType || img.media_type || img.mime || '').trim().toLowerCase();
    if (!PICTURE_MIME.has(rawMime)) return '';
    const data = typeof img.data === 'string' ? img.data.replace(/\s+/g, '') : '';
    if (data.length < 4 || data.length > 4 * 1024 * 1024 || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return '';
    const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    return `data:${mime};base64,${data}`;
  }
  function toolPictures(images) {
    const out = [];
    for (const img of Array.isArray(images) ? images.slice(0, 4) : []) {
      const src = pictureSrc(img);
      if (src) out.push(src);
      if (out.length >= 2) break;
    }
    return out;
  }

  function toolCard(seg) {
    const [title, detail] = toolLabel(seg.name, seg.input);
    const [region, tag] = toolTag(seg.name, seg.input);
    const icon = toolIcon(seg.name, seg.input);
    const stateBox = h('span', { class: 'state' }, h('span', { class: 'spin' }));
    const outPre = h('pre', {}, '');
    const outBlock = h('div', { hidden: true }, h('div', { class: 'k' }, 'Result'), outPre);
    const picsBox = h('div', { class: 'pics', hidden: true });
    const inputText = inputPreview(seg.input);
    const labelEl = h('span', { class: 'label' }, title, detail ? ' ' : '', detail ? h('code', {}, String(detail).split('\n')[0].slice(0, 140)) : null);
    const card = h('details', { class: `tool${seg.sub ? ' sub' : ''}` },
      h('summary', {}, stateBox, svg(ICON[icon]), h('span', { class: `tag-k k-${region}` }, tag), labelEl),
      h('div', { class: 'detail' }, h('div', { class: 'k' }, 'Input'), h('pre', {}, inputText), picsBox, outBlock));
    const finish = (output, isError, images = seg.images || []) => {
      card.classList.remove('ok', 'err');
      card.classList.add(isError ? 'err' : 'ok');
      stateBox.replaceChildren(svg(isError ? ICON.x : ICON.check));
      if (output) { outPre.textContent = output; outBlock.hidden = false; }
      // When the image service is busy, generate_image shows a real photo instead: say so on the card.
      if (!isError && seg.name === 'mcp__ultron__generate_image' && /^The image generator did not answer/i.test(String(output || '')) && labelEl.firstChild) {
        labelEl.firstChild.nodeValue = 'Found a matching photo';
      }
      const pics = toolPictures(images);
      if (pics.length) {
        picsBox.replaceChildren(...pics.map((src) => h('img', {
          class: 'tool-pic', src, alt: 'Picture', title: 'Click to view larger', role: 'button', tabindex: '0',
          onclick: () => openLightbox(src),
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLightbox(src); } },
        })));
        picsBox.hidden = false;
        card.open = true; // a picture is the result: show it without a click
      }
    };
    if (seg.output !== null && seg.output !== undefined) finish(seg.output, seg.isError);
    return { card, finish, region };
  }

  // Out of credits or over the spending limit: offer the free local brain when Ollama has a model.
  const LOCAL_FALLBACK = new Set(['billing_error', 'spending_limit', 'error_max_budget_usd']);
  function errorCard(message, { code, retry } = {}) {
    const needsSignIn = /sign in|api key|not signed in|credit|spending limit/i.test(message || '');
    const msg = h('div', {}, message || 'Something went wrong.');
    const card = h('div', { class: 'err-card' }, svg(ICON.warn), msg,
      needsSignIn ? h('button', { class: 'btn', type: 'button', onclick: () => openSettings() }, 'Open Settings') : null);
    if (retry && LOCAL_FALLBACK.has(code) && state.data && state.data.settings.brain !== 'local') offerLocal(card, msg, retry);
    return card;
  }

  async function offerLocal(card, msg, retry) {
    let st;
    try {
      st = await api('/api/local/status');
    } catch {
      return;
    }
    const model = bestLocalModel(st);
    if (!model) return;
    const acts = state.data?.settings.localTools !== false;
    const btn = h('button', { class: 'btn primary use-local', type: 'button', title: `Answer with the free local brain on this PC${acts ? '. It can use tools too: commands, files, the screen and the browser.' : ' (its tools are switched off: it only talks)'}` }, `Use local brain (${model}, free)`);
    btn.onclick = async () => {
      btn.disabled = true;
      if (await saveSetting({ brain: 'local', localModel: model }, `Brain: Local (${model})`)) retry();
      else btn.disabled = false;
    };
    const hw = st.hardware;
    if (hw) {
      const rec = st.recommended?.name || '';
      msg.append(h('p', { class: 'muted small' }, `This PC: ${scanSpecsText(hw)}.${rec ? ` Recommended for this PC: ${rec}.` : ''}`));
    }
    card.append(btn);
  }

  // The chosen model if it's installed, else the one recommended for this PC, else the biggest on the card, else the smallest.
  function bestLocalModel(st) {
    if (!st?.running || !st.models?.length) return '';
    if (st.models.some((m) => m.name === st.chosen)) return st.chosen;
    const rec = st.recommended?.name;
    if (rec && st.models.some((m) => m.name === rec)) return rec;
    const onCard = st.models.filter((m) => m.where === 'gpu').sort((a, b) => b.sizeGB - a.sizeGB);
    if (onCard.length) return onCard[0].name;
    return [...st.models].sort((a, b) => a.sizeGB - b.sizeGB)[0].name;
  }

  const RUNS_SHORT = { gpu: 'graphics card', mixed: 'card + processor', cpu: 'processor' };
  // The scanned specs of the PC that runs Ultron, in one line.
  function scanSpecsText(hw) {
    return `${Math.round(hw.ramGB)} GB memory · ${hw.cpuCores} processor threads · ${hw.gpu ? `${hw.gpu.name} (${hw.gpu.vramGB} GB)` : 'no graphics card Ollama can use'}`;
  }
  function scanModelText(m) {
    return `${m.label || m.name} · ${m.sizeGB} GB${m.where ? ` · ${RUNS_SHORT[m.where]}` : ''}${m.installed === true ? ' · installed' : m.installed === false ? ' · not installed yet' : ''}`;
  }
  let localSt = null;
  async function loadLocal(quiet = false) {
    if (quiet !== true) $('#localStatus').textContent = 'Checking Ollama…';
    try {
      localSt = await api('/api/local/status');
    } catch (e) {
      $('#localStatus').textContent = e.message;
      return;
    }
    renderLocal();
  }

  function renderLocal() {
    const st = localSt;
    if (!st) return;
    const n = st.models.length;
    $('#localStatus').textContent = !st.running
      ? "Ollama isn't running. Install it from ollama.com and start it, then get a model, for example: ollama pull qwen2.5:7b"
      : n ? `Ollama${st.version ? ` ${st.version}` : ''} is running · ${n} model${n === 1 ? '' : 's'} installed`
        : 'Ollama is running but has no models yet. Pick one below and click Install.';
    const sel = $('#localModel');
    sel.replaceChildren(h('option', { value: '' }, n ? 'Choose a model' : 'No models'));
    for (const m of st.models) sel.append(h('option', { value: m.name }, `${m.name} · ${m.sizeGB} GB${m.where ? ` · ${RUNS_SHORT[m.where]}` : ''}`));
    const suggested = st.running ? (st.suggested || []) : [];
    const rec = st.recommended?.name || '';
    if (suggested.length) {
      const group = h('optgroup', { label: 'Get a model (click Install)' });
      for (const s of suggested) group.append(h('option', { value: s.name }, `${s.label} · ${s.sizeGB} GB${s.where ? ` · ${RUNS_SHORT[s.where]}` : ''}${s.name === rec ? ' · recommended' : ''}`));
      sel.append(group);
    }
    const known = (name) => st.models.some((m) => m.name === name) || suggested.some((s) => s.name === name);
    if (st.chosen && !known(st.chosen)) sel.append(h('option', { value: st.chosen }, `${st.chosen} (not installed)`));
    sel.value = st.chosen || '';
    sel.disabled = !n && !st.chosen && !suggested.length;
    renderInstall();
    const hw = st.hardware;
    const fit = st.fit?.on === 'gpu' ? `Models up to ${st.fit.gb} GB run fully on the graphics card.` : 'On the processor, smaller is faster: 3B or 4B models reply quickest.';
    $('#localPc').textContent = hw
      ? `This PC: ${scanSpecsText(hw)}. ${fit}`
      : 'Checking this PC…';
    $('#localRec').textContent = st.recommended ? `Recommended for this PC: ${scanModelText(st.recommended)}.` : '';
    const t = st.tune;
    const mins = t ? parseInt(t.keepAlive, 10) || 30 : 0;
    $('#localTune').textContent = t ? `${t.note} Tuned for this PC: ${t.numCtx.toLocaleString('en-US')} tokens of chat history, kept loaded ${mins} minutes between messages.` : '';
    $('#localWarn').textContent = t?.warn || '';
    $('#localWarn').hidden = !t?.warn;
    $('#localTest').disabled = !(st.running && st.models.some((m) => m.name === sel.value));
  }

  // Shows Install when the picked model isn't installed yet, and the progress of a running install.
  let pullTimer = null;
  function renderInstall() {
    const st = localSt;
    const row = $('#localInstallRow');
    const pick = $('#localModel').value;
    const p = st?.pulling;
    const busy = p && !p.done && !p.error;
    const missing = st?.running && pick && !st.models.some((m) => m.name === pick);
    row.hidden = !busy && !missing && !(p?.error);
    $('#localInstall').disabled = Boolean(busy) || !missing;
    $('#localInstall').textContent = busy ? 'Installing…' : `Install ${pick || ''}`.trim();
    $('#localInstallStatus').textContent = busy
      ? `${p.model}: ${p.pct}%${p.status ? ` · ${p.status}` : ''}`
      : p?.error ? p.error : missing ? 'Downloads it into Ollama on this PC.' : '';
    clearTimeout(pullTimer);
    if (busy) pullTimer = setTimeout(() => loadLocal(true), 1500);
  }

  // ---------------- Local brain: scan this PC before the switch ----------------
  // The core names the model recommended for this PC (recommendedModel in src/local.js);
  // the window only shows it, so the rule lives in one place.
  let localScan = null;
  let localScanTimer = null;
  let localScanSeq = 0; // only the newest scan may draw
  let localScanAfter = 0; // polls after an install reports done, while Ollama's list catches up

  // Choosing Local in a Brain menu lands here first: a fresh scan of this PC, the
  // scanned specs and the model recommended for them, then the switch.
  async function openLocalScan() {
    const dlg = $('#localModal');
    clearTimeout(localScanTimer);
    localScanTimer = null;
    localScan = null;
    localScanSeq += 1;
    localScanAfter = 0;
    $('#brainPop').hidden = true;
    $('#brainBtn').setAttribute('aria-expanded', 'false');
    $('#localScanStatus').textContent = 'Scanning this PC…';
    $('#localScanPc').textContent = '';
    $('#localScanFit').textContent = '';
    $('#localScanRec').textContent = '';
    $('#localScanOllama').textContent = 'Checking Ollama…';
    $('#localScanModel').replaceChildren();
    $('#localScanModel').disabled = true;
    $('#localScanInstallRow').hidden = true;
    $('#localScanInstallStatus').textContent = '';
    $('#localScanWarn').hidden = true;
    $('#localScanFoot').textContent = '';
    $('#localScanGo').disabled = true;
    if (!dlg.open) dlg.showModal();
    await refreshLocalScan(true);
  }

  async function refreshLocalScan(fresh = false) {
    const seq = (localScanSeq += 1);
    if (fresh) {
      $('#localScanStatus').textContent = 'Scanning this PC…';
      $('#localScanRefresh').disabled = true;
      $('#localScanGo').disabled = true;
    }
    try {
      const next = fresh
        ? await api('/api/local/scan', { method: 'POST', body: {} })
        : { ...localScan, ...(await api('/api/local/status')) };
      if (seq !== localScanSeq) return;
      localScan = next;
    } catch (e) {
      if (seq !== localScanSeq) return;
      $('#localScanStatus').textContent = e.message;
      $('#localScanOllama').textContent = '';
    } finally {
      if (seq === localScanSeq) $('#localScanRefresh').disabled = false;
    }
    if (localScan) renderLocalScan();
  }

  function renderLocalScan() {
    const st = localScan;
    if (!st) return;
    const hw = st.hardware;
    $('#localScanStatus').textContent = hw ? 'Scan complete. This PC:' : 'The scan did not finish. Click Check again.';
    $('#localScanPc').textContent = hw ? scanSpecsText(hw) : '';
    const fit = st.fit?.on === 'gpu' ? `Models up to ${st.fit.gb} GB run fully on the graphics card.` : 'On the processor, smaller is faster: 3B or 4B models reply quickest.';
    $('#localScanFit').textContent = hw ? fit : '';
    const rec = st.recommended || null;
    $('#localScanRec').textContent = rec ? `Recommended for this PC: ${scanModelText(rec)}.` : '';
    const models = st.models || [];
    const suggested = st.suggested || [];
    const n = models.length;
    $('#localScanOllama').textContent = !st.running
      ? "Ollama isn't running. Install it from ollama.com and start it first, then click Check again."
      : n ? `Ollama${st.version ? ` ${st.version}` : ''} is running · ${n} model${n === 1 ? '' : 's'} installed.`
        : 'Ollama is running but has no models yet. Install the recommended one below.';
    const sel = $('#localScanModel');
    const prev = sel.value;
    sel.replaceChildren();
    if (!st.running) {
      sel.append(h('option', { value: '' }, 'Ollama is not running'));
      sel.disabled = true;
    } else {
      const option = (m, missing) => h('option', { value: m.name }, `${m.label || m.name} · ${m.sizeGB} GB${m.where ? ` · ${RUNS_SHORT[m.where]}` : ''}${m.name === rec?.name ? ' · recommended' : ''}${missing ? ' · not installed' : ''}`);
      if (models.length) {
        const group = h('optgroup', { label: 'Installed' });
        for (const m of models) group.append(option(m, false));
        sel.append(group);
      }
      if (suggested.length) {
        const group = h('optgroup', { label: 'Get a model (click Install)' });
        for (const s of suggested) group.append(option(s, true));
        sel.append(group);
      }
      const known = models.some((m) => m.name === st.chosen) || suggested.some((s) => s.name === st.chosen);
      if (st.chosen && !known) sel.append(h('option', { value: st.chosen }, `${st.chosen} (not installed)`));
      sel.disabled = !sel.options.length;
      const installed = new Set(models.map((m) => m.name));
      const keep = prev && [...sel.options].some((o) => o.value === prev);
      const pickReady = [st.chosen, rec?.name].filter(Boolean).find((name) => installed.has(name));
      sel.value = keep ? prev : pickReady || models[0]?.name || rec?.name || sel.options[0]?.value || '';
    }
    renderScanInstall();
  }

  // The install row and the switch button follow the picked model and the scan.
  function renderScanInstall() {
    const st = localScan;
    if (!st) return;
    const sel = $('#localScanModel');
    const pick = sel.value;
    const p = st.pulling;
    const busy = Boolean(p && !p.done && !p.error);
    const installed = (st.models || []).some((m) => m.name === pick);
    const missing = Boolean(st.running && pick && !installed);
    $('#localScanInstallRow').hidden = !(busy || missing || p?.error);
    const install = $('#localScanInstall');
    install.disabled = busy || !missing;
    install.textContent = busy ? 'Installing…' : `Install ${pick}`.trim();
    $('#localScanInstallStatus').textContent = busy
      ? `${p.model}: ${p.pct}%${p.status ? ` · ${p.status}` : ''}`
      : p?.error ? p.error : missing ? 'Downloads it into Ollama on this PC.' : '';
    const ready = Boolean(st.running && pick && installed);
    $('#localScanGo').disabled = !ready;
    $('#localScanFoot').textContent = !st.running ? 'Start Ollama first, then click Check again.'
      : !ready ? (missing ? 'Install the model first, or pick one that is installed.' : 'Pick a model first.')
        : 'Free replies that stay on this PC.';
    const t = st.tune;
    const warn = ready && pick === st.chosen && t?.warn ? t.warn : '';
    $('#localScanWarn').textContent = warn;
    $('#localScanWarn').hidden = !warn;
    clearTimeout(localScanTimer);
    localScanTimer = null;
    if (!missing) localScanAfter = 0;
    if (busy || (p?.done && missing && localScanAfter < 6)) {
      if (p?.done && missing) localScanAfter += 1;
      localScanTimer = setTimeout(() => { refreshLocalScan(false); }, 1500);
    }
  }

  // One wording for undo results, used by the reply button and the Activity list.
  function undoToast(r) {
    if (r.partial) return `Partly undone: ${r.restored.length} restored, ${r.removed.length} removed. Some files were locked; press Undo again to retry.`;
    const skipped = Array.isArray(r.skipped) ? r.skipped : [];
    let extra = '';
    if (skipped.length) {
      const names = skipped.slice(0, 2).map((p) => String(p).split(/[\\/]/).pop());
      extra = `, ${skipped.length} not restored (${names.join(', ')}${skipped.length > 2 ? ', …' : ''})`;
    }
    return `Undone: ${r.restored.length} restored, ${r.removed.length} removed${extra}.`;
  }

  function undoControl(msg, chatId) {
    if (!msg || !msg.changes || !msg.id) return null;
    if (/^Upgrade: /.test($('#chatTitle')?.textContent || '')) return null; // upgrades use Settings > Roll back
    if (msg.undone) return h('span', { class: 'undone' }, 'File changes undone');
    const n = msg.changes;
    const label = `Undo ${n} file change${n === 1 ? '' : 's'}`;
    const btn = h('button', { class: 'undo-btn', type: 'button', title: 'Put back every file this reply changed or created' }, svg(ICON.undo), label);
    btn.addEventListener('click', async () => {
      if (!window.confirm(`${label} from this reply?`)) return;
      try {
        const r = await api('/api/undo', { method: 'POST', body: { chatId, replyId: msg.id } });
        if (r.partial) {
          toast(undoToast(r), 6000);
          return;
        }
        msg.undone = true;
        btn.replaceWith(h('span', { class: 'undone' }, 'File changes undone'));
        toast(undoToast(r), 5000);
      } catch (e) { toast(e.message); }
    });
    return btn;
  }

  // Thumbs-down: sir says what to do differently, and it becomes a lasting preference.
  function feedbackButton(meta, msg, chatId) {
    if (!msg || !msg.id || !chatId) return '';
    const given = msg.feedback?.down;
    const btn = h('button', { class: `icon-btn${given ? ' pressed' : ''}`, type: 'button', title: given ? `You said: ${msg.feedback.note}` : 'Not what you wanted? Tell Ultron', 'aria-label': 'Thumbs down' }, svg(ICON.thumbDown));
    btn.addEventListener('click', () => {
      const shell = meta.closest('.msg');
      if (shell.querySelector('.feedback-form')) return;
      const input = h('textarea', { rows: '2', maxlength: '500', placeholder: 'What should Ultron do differently? It will remember.' });
      const save = h('button', { class: 'btn primary', type: 'button' }, 'Remember this');
      const cancel = h('button', { class: 'btn ghost', type: 'button' }, 'Cancel');
      const form = h('div', { class: 'feedback-form' }, input, h('div', { class: 'row-end' }, cancel, save));
      if (given) input.value = msg.feedback.note;
      cancel.onclick = () => form.remove();
      save.onclick = async () => {
        const note = input.value.trim();
        if (!note) return input.focus();
        save.disabled = true;
        try {
          const r = await api('/api/feedback', { method: 'POST', body: { chatId, replyId: msg.id, note } });
          msg.feedback = { down: true, note };
          state.data.memory = r.memory;
          renderHud();
          form.replaceWith(h('div', { class: 'feedback-done' }, `Noted, ${state.data.settings.address || 'sir'}. From now on: ${note}`));
          btn.classList.add('pressed');
          btn.title = `You said: ${note}`;
        } catch (e) {
          save.disabled = false;
          toast(e.message);
        }
      };
      meta.after(form);
      input.focus();
    });
    return btn;
  }

  function brainChip(msg, chatId) {
    const b = msg?.brain;
    if (!b) return [];
    const label = state.data?.models.find((m) => m.id === b.model)?.label || b.model;
    const text = b.kind === 'local' ? `Local · ${b.model} · free` : b.auto ? `${b.saver ? 'Saver' : 'Auto'} · ${label}` : label;
    const chip = h('span', { class: `brain-chip${b.kind === 'local' ? ' local' : ''}`, title: b.kind === 'local' ? 'Answered by the local brain on your PC' : 'The brain that answered' }, text);
    if (!b.auto || b.tier === 'heavy' || !chatId) return [chip];
    const harder = h('button', { class: 'think-harder', type: 'button', title: 'Redo this with a stronger brain' }, 'Think harder');
    harder.onclick = () => {
      if (state.chatId === chatId) send('Think harder', { thinkHarder: true });
    };
    return [chip, harder];
  }

  // "$0.012 · 9s" for Claude; the local brain on this PC is free, so it shows no dollars.
  function costLine(msg) {
    if (!msg || msg.costUsd === undefined) return '';
    const secs = `${Math.max(1, Math.round((msg.durationMs || 0) / 1000))}s`;
    if (msg.brain?.kind === 'local') return `free · ${secs}`;
    return `${msg.costUsd ? `$${msg.costUsd.toFixed(msg.costUsd < 0.1 ? 3 : 2)}` : '$0'} · ${secs}`;
  }

  function metaBar(meta, text, msg, chatId = state.chatId) {
    const cost = costLine(msg);
    meta.replaceChildren(
      undoControl(msg, chatId) || '',
      ...brainChip(msg, chatId),
      h('button', { class: 'icon-btn', title: 'Copy reply', onclick: () => copyText(text, 'Reply copied') }, svg(ICON.copy)),
      h('button', { class: 'icon-btn', title: 'Read aloud', onclick: () => { const v = state.data.settings.voiceReplies; state.data.settings.voiceReplies = true; speak(text); state.data.settings.voiceReplies = v; } }, svg(ICON.speak)),
      feedbackButton(meta, msg, chatId),
      cost ? h('span', {}, cost) : '',
    );
  }

  function savedAssistant(m) {
    const { el, body, meta } = assistantShell();
    let text = '';
    for (const s of m.segments || []) {
      if (s.type === 'text') { const d = h('div', { class: 'md' }); renderMarkdown(d, s.text); body.append(d); text += `${s.text}\n`; }
      if (s.type === 'tool') body.append(toolCard(s).card);
      if (s.type === 'thought' && s.text) thoughtLine(body, s.text).closest('.thoughts').classList.add('done');
    }
    if (m.error) body.append(errorCard(m.error));
    metaBar(meta, text.trim(), m);
    return el;
  }

  // ---------------- sending ----------------
  // Ultron's core: idle, thinking, listening or speaking.
  function updateCore() {
    const listening = Boolean(state.recognition) || (wake.on && Date.now() < wake.armedUntil);
    const thinking = state.live.size > 0 || Boolean(state.chatId && state.busy.has(state.chatId));
    const st = wake.speaking ? 'speaking' : listening ? 'listening' : thinking ? 'thinking' : 'idle';
    state.coreState = st;
    for (const el of $$('.ucore')) if (el.dataset.state !== st) el.dataset.state = st;
    const words = { idle: wake.on ? 'Idle · listening' : 'Idle', thinking: 'Thinking', listening: 'Listening', speaking: 'Speaking' };
    const brand = $('#brandState');
    if (brand && brand.dataset.state !== st) brand.dataset.state = st;
    if ($('#brandStateText') && $('#brandStateText').textContent !== words[st]) $('#brandStateText').textContent = words[st];
  }

  function beatCore() {
    for (const el of $$('.ucore')) {
      el.classList.remove('beat');
      void el.offsetWidth; // restart the animation
      el.classList.add('beat');
    }
  }

  function updateComposer() {
    updateCore();
    const busy = state.chatId && state.busy.has(state.chatId);
    $('#composer').classList.toggle('busy', Boolean(busy));
    $('#sendBtn').title = busy ? 'Stop (Esc)' : 'Send';
    $('#sendBtn').disabled = !busy && !$('#input').value.trim() && !state.attachments.length;
    const exportBtn = $('#exportChatBtn');
    if (exportBtn) exportBtn.disabled = !$('#messages .msg');
    const downloadBtn = $('#downloadChatBtn');
    if (downloadBtn) downloadBtn.disabled = !$('#messages .msg');
    updateMiniComposer();
    updateJumpLatest();
  }

  function autoSize() {
    const t = $('#input');
    t.style.height = 'auto';
    t.style.height = `${Math.min(t.scrollHeight, 260)}px`;
    updateComposer();
  }

  let jumpLock = false;
  const nearBottom = (t) => t.scrollHeight - t.scrollTop - t.clientHeight < 160;

  // Show a way back when sir scrolls up to read something while Ultron is writing.
  function updateJumpLatest() {
    const btn = $('#jumpLatest');
    const t = $('#thread');
    if (!btn || !t || jumpLock) return;
    const gap = t.scrollHeight - t.scrollTop - t.clientHeight;
    const show = Boolean($('#messages .msg')) && gap > 220;
    btn.hidden = !show;
    if (!show) return;
    const live = Boolean(state.chatId && state.busy.has(state.chatId));
    const label = $('#jumpLatestText');
    if (label) label.textContent = live ? 'New reply below' : 'Jump to latest';
    btn.classList.toggle('live', live);
  }

  function scrollDown(force = false) {
    const t = $('#thread');
    if (force || nearBottom(t)) {
      const wasFar = force && !nearBottom(t);
      jumpLock = wasFar;
      t.scrollTop = t.scrollHeight;
      if (wasFar) setTimeout(() => { jumpLock = false; updateJumpLatest(); }, reducedMotion() ? 0 : 420);
      else updateJumpLatest();
    }
  }

  function jumpToLatest() {
    const t = $('#thread');
    if (!t) return;
    const btn = $('#jumpLatest');
    if (btn) btn.hidden = true;
    jumpLock = true;
    t.scrollTo({ top: t.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    setTimeout(() => { jumpLock = false; updateJumpLatest(); }, reducedMotion() ? 0 : 520);
  }

  async function stopTurn() {
    const id = state.chatId;
    if (!id) return;
    try { await api('/api/stop', { method: 'POST', body: { chatId: id } }); toast('Stopping…'); } catch (e) { toast(e.message); }
  }

  // What the composer sends: a self-upgrade request while the upgrade switch is on.
  const sendFromComposer = () => send(undefined, state.improve ? { improve: true } : {});

  async function send(textOverride, extra = {}) {
    if (state.chatId && state.busy.has(state.chatId)) return stopTurn();
    if (state.rebooting) return toast(`Ultron is restarting, ${addr()}. One moment.`);
    if (state.attaching) return toast('Still attaching. One moment.');
    const fromMini = mini.on; // a request from the top strip: it watches the screen and uses no attachments
    const text = (textOverride ?? (fromMini ? $('#miniInput').value : $('#input').value)).trim();
    const attachments = fromMini ? [] : state.attachments.slice();
    const byVoice = Boolean(state.wakeTurn);
    state.wakeTurn = false;
    if (!text && !attachments.length) return undefined;
    const improve = extra.improve === true;
    if (improve) {
      if (!text) return toast('Say what ULTRON should change about itself.');
      if (attachments.length) return toast('An upgrade request is words only. Remove the attachments first.');
      setImprove(false);
      if (state.chatId) newChat(); // the upgrade runs in its own new chat
    }
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    if (fromMini) {
      $('#miniInput').value = '';
      miniStart(extra.watch === true ? true : extra.watch === 'auto' ? 'auto' : false);
    } else {
      $('#input').value = '';
      state.attachments = [];
      renderAttachments();
      autoSize();
    }
    if (window.speechSynthesis) speechSynthesis.cancel();

    $('#welcome').hidden = true;
    const userEl = userMessage(text, attachments);
    const shell = assistantShell();
    shell.el.classList.add('working');
    const thinkingUi = thinkingPanel();
    const thinking = thinkingUi.el;
    mindLive(true, `Working on it, ${addr()}…`);
    shell.body.append(thinking);
    $('#messages').append(userEl, shell.el);
    thinkingUi.shown();
    markLast();
    scrollDown(true);

    let chatId = state.chatId;
    let curText = null;
    let curTextValue = '';
    let fullText = '';
    let turnPics = [];
    let rafPending = false;
    const tools = new Map();
    const reply = {};
    const turnUsage = blankUsage();
    turnUsage.local = state.data?.settings.brain === 'local'; // free: no dollar estimate
    const chatBefore = state.usage.chat;
    state.usage = { turn: turnUsage, chat: chatBefore };
    renderUsage();

    let ended = false;
    let lastTurnContext = 0;
    let curThought = null;
    let curThoughtText = '';
    const flushText = () => {
      rafPending = false;
      if (curText && !ended) { renderMarkdown(curText, curTextValue); curText.classList.add('cursor'); scrollDown(); }
    };
    const ensureThinkingGone = () => { if (thinking.isConnected) thinking.remove(); };

    const handle = (ev) => {
      switch (ev.type) {
        case 'chat':
          chatId = ev.chatId;
          state.live.set(chatId, { userEl, el: shell.el });
          state.busy.add(chatId);
          state.begunAt.set(chatId, Date.now());
          if (!state.chatId) { state.chatId = chatId; $('#chatTitle').textContent = ev.title; }
          updateComposer();
          refreshState();
          break;
        case 'watch':
          if (mini.on) miniWatch(ev.on === true);
          break;
        case 'text':
          ensureThinkingGone();
          curThought = null;
          if (!curText) { curText = h('div', { class: 'md' }); curTextValue = ''; shell.body.append(curText); }
          curTextValue += ev.delta;
          fullText += ev.delta;
          turnUsage.live += ev.delta.length / 4;
          if (!turnUsage.exact) turnUsage.costUsd = estimateCost(turnUsage);
          if (state.chatId === chatId) renderUsage();
          if (mini.on) miniStatus(fullText.length > 110 ? `…${fullText.slice(-110)}` : fullText, 'busy');
          if (!rafPending) { rafPending = true; requestAnimationFrame(flushText); }
          break;
        case 'thinking':
          curThought = null;
          break;
        case 'thought': {
          if (!curThought) mindStream({ kind: 'thought', text: ev.delta });
          else mindStream({ kind: 'thought', text: ev.delta, append: true });
          if (!curThought) {
            if (curText) { renderMarkdown(curText, curTextValue); curText.classList.remove('cursor'); curText = null; }
            curThought = thoughtLine(shell.body, '');
            curThoughtText = '';
          }
          curThoughtText += ev.delta;
          curThought.textContent = curThoughtText.trim();
          thinkingUi.say(curThoughtText);
          scrollDown();
          break;
        }
        case 'tool_start': {
          ensureThinkingGone();
          if (curText) { renderMarkdown(curText, curTextValue); curText.classList.remove('cursor'); }
          curText = null;
          curThought = null;
          const t = toolCard({ ...ev, output: null });
          tools.set(ev.id, t);
          if (!ev.sub) {
            thinkingUi.fire(t.region);
            fireCores(t.region);
            const [title, detail] = toolLabel(ev.name, ev.input);
            if (mini.on) miniActivity(ev.name, ev.input);
            mindStream({ kind: 'step', text: `${title}${detail ? ` · ${String(detail).split('\n')[0].slice(0, 80)}` : ''}`, region: t.region, tag: toolTag(ev.name, ev.input)[1] });
          }
          if (ev.name.startsWith('mcp__ultron__browser_') && ev.name !== 'mcp__ultron__browser_nav') browserDriving(ev.id, true);
          if (ev.name === 'mcp__ultron__computer' && actsOnScreen(ev.input || {})) showControls();
          shell.body.append(t.card);
          shell.body.append(thinking);
          thinkingUi.shown();
          scrollDown();
          break;
        }
        case 'tool_end':
          tools.get(ev.id)?.finish(ev.output, ev.isError, ev.images);
          browserDriving(ev.id, false);
          if (PICTURE_TOOL_RE.test(String(ev.name || ''))) {
            picturesChanged();
            if (mini.on && Array.isArray(ev.images)) turnPics.push(...ev.images);
          }
          break;
        case 'confirm': {
          if (mini.on) miniConfirm(ev, chatId);
          ensureThinkingGone();
          let card = confirmCards.get(ev.id);
          if (!card || !card.isConnected) {
            card = confirmCard(ev, chatId);
            shell.body.append(card);
          }
          scrollDown(true);
          if (state.chatId !== chatId) toast('Ultron needs your OK in another chat', 6000);
          else if (mind?.isOpen) toast('Ultron needs your OK. Press C for the chat.', 9000);
          else if (document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('ULTRON needs your OK', { body: ev.command.slice(0, 120) });
          break;
        }
        case 'confirm_result': {
          miniConfirmResult(ev.id, ev.allowed);
          settleConfirmById(ev.id, ev.allowed);
          shell.body.append(thinking);
          thinkingUi.shown();
          break;
        }
        case 'status':
          toast(ev.text, 2600, '');
          break;
        case 'usage':
          onUsage(ev, turnUsage);
          if (ev.phase === 'final' && state.chatId === chatId) lastTurnContext = ev.totals.context || 0;
          if (ev.phase === 'final' && state.chatId === chatId) {
            const prev = chatBefore || blankUsage();
            state.usage.chat = usageOf({
              ...ev.totals,
              input: prev.input + ev.totals.input,
              output: prev.output + ev.totals.output,
              thinking: (prev.thinking || 0) + (ev.totals.thinking || 0),
              cacheRead: prev.cacheRead + ev.totals.cacheRead,
              cacheWrite: prev.cacheWrite + ev.totals.cacheWrite,
              costUsd: prev.costUsd + ev.totals.costUsd,
            });
            renderUsage();
          }
          break;
        case 'error':
          ensureThinkingGone();
          shell.body.append(errorCard(ev.message, { code: ev.code, retry: extra.thinkHarder ? null : () => send(text, improve ? { improve: true } : {}) }));
          reply.error = ev.message;
          if (mini.on) miniStatus(ev.message, 'error');
          if (ev.code === 'authentication_failed') { state.auth = { ...(state.auth || {}), loggedIn: false }; renderStatus(); }
          break;
        case 'done':
          Object.assign(reply, { costUsd: ev.costUsd, durationMs: ev.durationMs });
          break;
        case 'reply':
          Object.assign(reply, { id: ev.id, changes: ev.changes, brain: ev.brain });
          break;
        case 'improve': {
          // The upgrade's progress card stays below what the brain has written so far.
          ensureThinkingGone();
          if (curText) { renderMarkdown(curText, curTextValue); curText.classList.remove('cursor'); }
          curText = null;
          const job = improveEvent(ev);
          if (job) { job.chatId = chatId; shell.body.append(job.el); }
          if (!IMPROVE_DONE.has(ev.phase)) { shell.body.append(thinking); thinkingUi.shown(); }
          scrollDown();
          break;
        }
        default:
          break;
      }
    };

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'X-Ultron-Token': TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId: state.chatId, text, attachments: attachments.map(({ name, type, data }) => ({ name, type, data })), ...extra }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw Object.assign(new Error(err.error || `HTTP ${res.status}`), { fromCore: true, code: res.status === 402 ? 'spending_limit' : undefined });
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) { try { handle(JSON.parse(line)); } catch (e) { console.error(e); } }
        }
      }
    } catch (e) {
      // A restart into a new version cuts the stream on purpose: no error card for that.
      if (!state.rebooting) handle({ type: 'error', code: e.code, message: e.fromCore ? e.message : `Lost contact with Ultron's core: ${e.message}` });
    } finally {
      ended = true;
      ensureThinkingGone();
      thinkingUi.stop();
      for (const box of shell.body.querySelectorAll('.thoughts')) box.classList.add('done');
      if (curText) { renderMarkdown(curText, curTextValue); curText.classList.remove('cursor'); }
      shell.el.classList.remove('working');
      if (!turnUsage.exact) { turnUsage.output += turnUsage.live; turnUsage.live = 0; turnUsage.exact = true; }
      if (state.chatId === chatId) renderUsage();
      metaBar(shell.meta, fullText.trim(), reply, chatId);
      if (chatId) { state.busy.delete(chatId); state.live.delete(chatId); state.endedAt.set(chatId, Date.now()); }
      if (mini.on) miniReply(fullText, reply.error, turnPics);
      updateComposer();
      mindLive(false, plainLine(fullText) || undefined);
      if (state.chatId === chatId) updateFresh(lastTurnContext);
      markLast();
      if (fullText.trim() && state.chatId === chatId) speak(fullText, { force: byVoice });
      refreshState();
    }
    return undefined;
  }

  const confirmCards = new Map(); // confirm id -> the card on screen

  function confirmCard(ev, chatId) {
    const allow = h('button', { class: 'btn primary', type: 'button' }, 'Allow once');
    const deny = h('button', { class: 'btn', type: 'button' }, "Don't run it");
    const card = h('div', { class: 'confirm' },
      h('h4', {}, svg(ICON.shield), "Ultron wants to run something that can't be undone"),
      h('pre', {}, ev.command),
      h('ul', {}, (ev.reasons || []).map((r) => h('li', {}, r.text))),
      h('div', { class: 'row' }, allow, deny));
    const answer = async (yes) => {
      allow.disabled = true; deny.disabled = true;
      try {
        const r = await api('/api/confirm', { method: 'POST', body: { id: ev.id, allow: yes } });
        if (r && r.ok === false) {
          // Another window answered it, or the run stopped: settle the card instead of dead-ending.
          settleConfirmById(ev.id, false, 'This request was already answered.');
          refreshState();
        }
      } catch (e) { toast(e.message); allow.disabled = false; deny.disabled = false; }
    };
    allow.addEventListener('click', () => answer(true));
    deny.addEventListener('click', () => answer(false));
    card.dataset.chat = chatId || '';
    card.dataset.id = ev.id;
    confirmCards.set(ev.id, card);
    return card;
  }

  function settleConfirm(card, allowed, text = '') {
    if (!card || card.classList.contains('done')) return;
    card.classList.add('done');
    const row = $('.row', card);
    if (row) row.replaceChildren(h('span', { class: 'verdict' }, text || (allowed ? 'Allowed by you. Running it now.' : 'Declined. It did not run.')));
  }

  function settleConfirmById(id, allowed, text = '') {
    const card = confirmCards.get(id);
    if (card) settleConfirm(card, allowed, text);
    confirmCards.delete(id);
    state.confirms.delete(id);
    state.confirmSettled.set(id, Date.now());
    if (state.confirmSettled.size > 50) state.confirmSettled.delete(state.confirmSettled.keys().next().value);
  }

  // The core still waits for an OK after a reload: put its card back in the open chat.
  function restoreConfirms(chatId, box) {
    const pending = [...state.confirms.values()].filter((c) => c && c.chatId === chatId);
    if (!pending.length) return;
    let body = null;
    for (const c of pending) {
      if (confirmCards.get(c.id)?.isConnected) continue;
      if (!body) {
        const live = state.live.get(chatId);
        if (live) body = live.el.querySelector('.reply-panel > .body');
        else {
          const shell = assistantShell();
          shell.el.classList.add('working');
          box.append(shell.el);
          body = shell.body;
        }
      }
      if (body) body.append(confirmCard(c, chatId));
    }
  }

  // ---------------- self-improve ----------------
  // The composer's upgrade switch: the next message asks ULTRON to change its own code.
  function setImprove(on) {
    state.improve = Boolean(on);
    $('#improveBtn').setAttribute('aria-pressed', String(state.improve));
    $('#composer').classList.toggle('improve', state.improve);
    $('#input').placeholder = state.improve ? 'Tell ULTRON how to upgrade itself...' : 'Message Ultron…';
    $('#footnote').textContent = footnote(state.data?.settings || {});
  }

  function toggleImprove() {
    setImprove(!state.improve);
    if (state.improve) toast('Self-improve: your next message upgrades ULTRON itself', 3600);
    $('#input').focus();
  }

  // Phases after which the upgrade's chat stream has nothing more to say.
  const IMPROVE_DONE = new Set(['ready', 'failed', 'discarded', 'restarting']);
  const IMP_STEPS = [['staging', 'Copy'], ['editing', 'Edit'], ['syntax', 'Syntax'], ['tests', 'Tests'], ['boot', 'Test boot'], ['hands', 'Hands'], ['live', 'Go live']];
  const CHECK_SAYS = {
    syntax: 'Checking the syntax of every file…',
    tests: 'Running the whole test suite. This can take a few minutes…',
    boot: 'Test-booting the new version on a spare port…',
    hands: 'Testing the mouse-and-keyboard helper…',
  };
  const improveJobs = new Map(); // job id -> { id, el, phase, from, version, steps, ... }

  // Marks every step before `key` done and `key` itself as the one running now.
  function impAdvance(job, key) {
    for (const [k] of IMP_STEPS) {
      if (k === key) { job.steps[k] = 'doing'; break; }
      if (k === 'hands' && !job.steps.hands) continue; // only when hands.ps1 changed
      if (job.steps[k] !== 'bad') job.steps[k] = 'done';
    }
  }
  const impDoing = (job) => IMP_STEPS.map(([k]) => k).find((k) => job.steps[k] === 'doing');
  const IMP_ORDER = ['staging', 'editing', 'checking', 'checked', 'ready', 'applying', 'restarting', 'failed'];
  const impRank = (ev) => {
    if (ev.phase === 'discarded') return 1000;
    const i = IMP_ORDER.indexOf(ev.phase);
    return (i < 0 ? 0 : i * 10) + (ev.phase === 'checking' ? Math.max(0, Object.keys(CHECK_SAYS).indexOf(ev.step)) : 0);
  };

  function impSteps(job) {
    return h('ul', { class: 'imp-steps' }, IMP_STEPS
      .filter(([k]) => k !== 'hands' || job.steps.hands)
      .map(([k, label]) => h('li', { class: job.steps[k] || null }, label)));
  }

  function impDetail(job) {
    const c = job.checked;
    if (!c) return [];
    const out = [];
    if (c.tests) {
      const t = c.tests;
      const fresh = Array.isArray(t.failures) ? t.failures : [];
      const old = Array.isArray(t.baselineFailures) ? t.baselineFailures.length : 0;
      out.push(h('div', { class: `imp-tests${fresh.length ? ' bad' : ''}` },
        `Tests: ${Number(t.pass) || 0} passed, ${Number(t.fail) || 0} failed`,
        old ? ` (${old} already failed before this upgrade)` : ''));
      if (fresh.length) out.push(h('div', { class: 'imp-k' }, 'Newly failing'), h('ul', { class: 'imp-fails' }, fresh.map((f) => h('li', {}, String(f)))));
    } else if (c.ok === false) {
      out.push(h('div', { class: 'imp-tests' }, 'Tests: not reached'));
    }
    const files = Array.isArray(c.files) ? c.files : [];
    if (files.length) {
      out.push(h('div', { class: 'imp-k' }, `${files.length} file${files.length === 1 ? '' : 's'} changed`),
        h('ul', { class: 'imp-files' }, files.map((f) => h('li', {},
          h('span', { title: f.path }, f.path),
          h('span', { class: 'add' }, `+${Number(f.added) || 0}`),
          h('span', { class: 'del' }, `−${Number(f.removed) || 0}`)))));
    } else if (c.ok !== false) {
      out.push(h('div', { class: 'imp-k' }, 'No files changed'));
    }
    const tc = Array.isArray(c.testsChanged) ? c.testsChanged : [];
    if (tc.length) out.push(h('div', { class: 'imp-warn' }, `It changed tests too: ${tc.join(', ')}. Look at those before you trust the green.`));
    return out;
  }

  // The unified diff, coloured line by line (as text: nothing in it is ever run or parsed as HTML).
  function diffBlock(text) {
    const pre = h('pre', { class: 'imp-diff' });
    for (const line of String(text || '').split('\n')) {
      const cls = /^(\+\+\+|---|diff |index )/.test(line) ? 'f' : line.startsWith('@@') ? 'h' : line.startsWith('+') ? 'a' : line.startsWith('-') ? 'd' : null;
      pre.append(cls ? h('span', { class: cls }, line) : line, '\n');
    }
    return pre;
  }

  async function showDiff(job, btn) {
    if (job.diffEl) { job.diffEl.open = !job.diffEl.open; return; }
    btn.disabled = true;
    try {
      const r = await api(`/api/improve/diff?id=${encodeURIComponent(job.id)}`);
      job.diffEl = h('details', { open: true },
        h('summary', {}, `Changes${r.truncated ? ' (cut short: it is long)' : ''}`),
        diffBlock(r.text || '(no differences)'));
      $('.imp-detail', job.el).append(job.diffEl);
    } catch (e) {
      toast(e.status === 404 ? "That upgrade's changes are gone." : e.message);
    } finally {
      btn.disabled = false;
    }
  }

  async function applyJob(job, btns) {
    btns.forEach((b) => { b.disabled = true; });
    try {
      const r = await api('/api/improve/apply', { method: 'POST', body: { id: job.id } });
      coreRestarted(r?.version || job.version);
    } catch (e) {
      if (state.rebooting) return; // the core went down mid-answer, as it should
      if (!e.status) { coreRestarted(job.version); return; } // no answer at all: it is restarting
      btns.forEach((b) => { b.disabled = false; });
      toast(e.status === 404 ? 'This core cannot apply upgrades yet.' : e.message, 6000);
    }
  }

  async function discardJob(job, btns) {
    btns.forEach((b) => { b.disabled = true; });
    try {
      await api('/api/improve/discard', { method: 'POST', body: { id: job.id } });
      improveEvent({ type: 'improve', id: job.id, phase: 'discarded' });
    } catch (e) {
      btns.forEach((b) => { b.disabled = false; });
      toast(e.message);
    }
  }

  function impActions(job) {
    const out = [];
    if (job.phase === 'ready') {
      const apply = h('button', { type: 'button', class: 'btn primary' }, 'Apply & restart');
      const discard = h('button', { type: 'button', class: 'btn' }, 'Discard');
      apply.addEventListener('click', () => applyJob(job, [apply, discard]));
      discard.addEventListener('click', () => discardJob(job, [apply, discard]));
      out.push(apply, discard);
    }
    if (job.checked && Array.isArray(job.checked.files) && job.checked.files.length && !['discarded', 'restarting'].includes(job.phase)) {
      const see = h('button', { type: 'button', class: 'btn' }, 'See changes');
      see.addEventListener('click', () => showDiff(job, see));
      out.push(see);
    }
    return out;
  }

  function impStatus(job, ev) {
    const v = job.version ? `v${job.version}` : 'the new version';
    switch (job.phase) {
      case 'staging': return `Copying ULTRON's code to a staging folder${job.from ? ` (from v${job.from})` : ''}. The running version is never touched.`;
      case 'editing': return 'Editing the copy…';
      case 'checking': return CHECK_SAYS[ev.step] || 'Checking the copy…';
      case 'checked': return ev.ok ? 'Every check passed.' : `A check failed${ev.reason ? `: ${ev.reason}` : '.'}`;
      case 'ready': return `${v} is ready. Nothing changes until you click Apply.`;
      case 'applying': return `Applying ${v}: saving the current version first…`;
      case 'restarting': return `Restarting into ${v}…`;
      case 'failed': return `It didn't go through: ${ev.reason || job.reason || 'something went wrong.'}`;
      case 'discarded': return 'Discarded. Nothing was changed.';
      case 'applied': return `${v} went live.`;
      case 'rolled-back': return `${v} was rolled back${job.reason ? `: ${job.reason}` : '.'}`;
      default: return job.statusText || '';
    }
  }

  function renderImproveCard(job, ev) {
    job.el.dataset.phase = job.phase;
    job.el.classList.toggle('failed', job.phase === 'failed');
    job.el.classList.toggle('discarded', job.phase === 'discarded');
    job.statusText = impStatus(job, ev);
    const head = h('div', { class: 'imp-head' }, svg(ICON.upgrade), h('strong', {}, 'Self-upgrade'),
      h('span', { class: 'imp-ver' }, job.from ? `v${job.from}${job.version ? ` → v${job.version}` : ''}` : job.version ? `v${job.version}` : ''));
    const detail = h('div', { class: 'imp-detail' }, impDetail(job), job.diffEl || null);
    job.el.replaceChildren(head, impSteps(job), h('div', { class: 'imp-status' }, job.statusText), detail, h('div', { class: 'imp-actions' }, impActions(job)));
  }

  // One event of an upgrade ({type:'improve', id, phase, ...}). Updates (or makes) that
  // job's card and returns the job (send() places job.el). Events from the live channel
  // for a job whose card isn't on screen only toast.
  function improveEvent(ev, { live = false } = {}) {
    if (!ev || !ev.id) return null;
    let job = improveJobs.get(ev.id);
    if (ev.phase === 'restarting') coreRestarted(ev.version || job?.version); // every window reloads
    if (!job && live) {
      improveToast(ev);
      return null;
    }
    if (!job) {
      job = { id: ev.id, el: h('div', { class: 'improve-card', role: 'status' }), phase: '', rank: -1, from: null, version: null, steps: {}, checked: null, diffEl: null };
      improveJobs.set(ev.id, job);
    }
    // Its chat isn't open: a word now, and the card stays current for when it is. (The chat's own
    // stream and the live channel both bring each event: whichever is first says it.)
    if (job.rank >= 0 && !job.el.isConnected && impRank(ev) > job.rank) improveToast(ev);
    // The chat stream and the live channel both carry each event, in either order:
    // an event older than what the card already shows changes nothing.
    const rank = impRank(ev);
    if (rank < job.rank) return job;
    job.rank = rank;
    if (ev.from) job.from = ev.from;
    if (ev.version) job.version = ev.version;
    job.phase = ev.phase;
    switch (ev.phase) {
      case 'staging': impAdvance(job, 'staging'); break;
      case 'editing': impAdvance(job, 'editing'); break;
      case 'checking': impAdvance(job, ev.step in CHECK_SAYS ? ev.step : 'syntax'); break;
      case 'checked':
        job.checked = ev;
        if (ev.ok) {
          impAdvance(job, 'live');
          job.steps.live = undefined;
        } else if (!Object.values(job.steps).includes('bad')) {
          job.steps[impDoing(job) || 'syntax'] = 'bad';
        }
        break;
      case 'ready': impAdvance(job, 'live'); job.steps.live = undefined; break;
      case 'applying': case 'restarting': impAdvance(job, 'live'); break;
      case 'applied': impAdvance(job, 'live'); job.steps.live = 'done'; break;
      case 'rolled-back': job.reason = ev.reason; impAdvance(job, 'live'); job.steps.live = 'bad'; break;
      case 'failed': {
        job.reason = ev.reason;
        const k = impDoing(job);
        if (k) job.steps[k] = 'bad';
        break;
      }
      default: break;
    }
    renderImproveCard(job, ev);
    return job;
  }

  // The card is not among a chat's saved words: opening the chat of an upgrade brings it back, from
  // this window's own copy or from the core's history (with Apply, when it still waits for that).
  async function showUpgrade(chatId) {
    let job = [...improveJobs.values()].find((j) => j.chatId === chatId);
    if (!job) {
      let past;
      try { past = (await api('/api/improve')).jobs.find((j) => j.chatId === chatId); } catch { return; }
      if (!past) return;
      job = improveJobs.get(past.id);
      if (!job) {
        const checked = past.tests || past.files?.length ? { ok: past.status !== 'failed', tests: past.tests, files: past.files, testsChanged: past.testsChanged } : null;
        job = { id: past.id, chatId, el: h('div', { class: 'improve-card', role: 'status' }), phase: '', rank: -1, from: past.from, version: past.version, steps: {}, checked, diffEl: null };
        improveJobs.set(past.id, job);
        improveEvent({ id: past.id, phase: { new: 'staging', checked: 'checking', restarting: 'applying' }[past.status] || past.status, reason: past.reason });
      }
      job.chatId = chatId;
    }
    const body = $$('#messages .msg.assistant').pop()?.querySelector('.reply-panel > div');
    if (state.chatId === chatId && body && !job.el.isConnected) { body.append(job.el); scrollDown(true); }
  }

  // A short word about an upgrade whose card isn't on screen.
  function improveToast(ev) {
    const v = ev.version ? `v${ev.version}` : 'The upgrade';
    const say = {
      ready: `${v} is ready for your review, ${addr()}. Open its chat to apply it.`,
      failed: `An upgrade failed: ${ev.reason || 'see its chat.'}`,
      applying: `Applying ${v}…`,
      discarded: 'An upgrade was discarded.',
    }[ev.phase];
    if (say) toast(say, 6000);
  }

  // Settings > Self-improve: recent upgrades and the saved versions to roll back to.
  async function loadImprove() {
    const lastEl = $('#improveLast');
    const jobsEl = $('#improveJobs');
    const backupsEl = $('#improveBackups');
    lastEl.textContent = 'Checking…';
    let r;
    try {
      r = await api('/api/improve');
    } catch (e) {
      lastEl.textContent = e.status === 404 ? 'This core has no self-improve yet. Restart ULTRON after updating.' : `Couldn't load the upgrade history: ${e.message}`;
      jobsEl.replaceChildren();
      backupsEl.replaceChildren();
      return;
    }
    const when = (at) => {
      const d = new Date(at);
      return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    };
    const last = r.last;
    const lastSay = last && last.version ? ({
      applied: `Last change: v${last.version} went live${last.at ? ` ${when(last.at)}` : ''}.`,
      'rolled-back': `Last change: v${last.version} was rolled back${last.reason ? `: ${last.reason}` : '.'}`,
      failed: `Last change: v${last.version} failed${last.reason ? `: ${last.reason}` : '.'}`,
    }[last.status] || '') : '';
    lastEl.textContent = [`Running v${r.version || state.data?.version || '?'}.`, r.busy ? 'An upgrade is in progress.' : '', lastSay].filter(Boolean).join(' ');

    const jobs = (Array.isArray(r.jobs) ? r.jobs : []).slice(0, 8);
    jobsEl.replaceChildren(...(jobs.length ? jobs.map((j) => {
      const row = h('div', { class: 'imp-row' },
        h('span', { class: `imp-tag ${j.status}` }, j.status === 'ready' ? 'review' : j.status),
        h('span', { class: 'grow', title: j.prompt || '' }, j.kind === 'rollback' ? (j.prompt || 'Roll back') : (j.prompt || 'Upgrade')),
        h('small', { class: 'muted' }, `${j.from ? `v${j.from}` : ''}${j.version ? ` → v${j.version}` : ''}`));
      if (j.status === 'ready') {
        const job = improveJobs.get(j.id) || { id: j.id, version: j.version };
        const apply = h('button', { type: 'button', class: 'btn primary' }, 'Apply');
        const discard = h('button', { type: 'button', class: 'btn' }, 'Discard');
        apply.addEventListener('click', () => applyJob(job, [apply, discard]));
        discard.addEventListener('click', async () => { await discardJob(job, [apply, discard]); loadImprove(); });
        row.append(apply, discard);
      }
      return h('li', {}, row,
        h('small', { class: 'muted' }, when(j.updatedAt || j.createdAt)),
        j.reason && ['failed', 'rolled-back'].includes(j.status) ? h('small', { class: 'imp-reason' }, j.reason) : null);
    }) : [emptyItem('upgrade', 'No upgrades yet.')]));

    const backups = Array.isArray(r.backups) ? r.backups : [];
    backupsEl.replaceChildren(...(backups.length ? backups.map((b) => {
      const btn = h('button', { type: 'button', class: 'btn' }, 'Roll back');
      btn.addEventListener('click', () => rollbackTo(b, btn));
      return h('li', {}, h('div', { class: 'imp-row' },
        h('span', { class: 'grow' }, `v${b.version}`, h('small', { class: 'muted' }, ` · saved ${when(b.at)}${b.before ? ` before v${b.before}` : ''}`)),
        btn));
    }) : [emptyItem('clock', 'No saved versions yet. One is kept each time an upgrade goes live.')]));
  }

  async function rollbackTo(b, btn) {
    if (!window.confirm(`Roll ULTRON back to v${b.version}?\n\nULTRON restarts into that version. Your chats, memory and settings stay as they are.`)) return;
    btn.disabled = true;
    try {
      const r = await api('/api/improve/rollback', { method: 'POST', body: { backup: b.name } });
      coreRestarted(r?.version || b.version);
    } catch (e) {
      if (state.rebooting) return;
      if (!e.status) { coreRestarted(b.version); return; }
      btn.disabled = false;
      toast(e.status === 404 ? 'This core cannot roll back yet.' : e.message, 6000);
    }
  }

  // ---------------- attachments ----------------
  function renderAttachments() {
    const box = $('#attachments');
    box.replaceChildren(...state.attachments.map((a, i) => h('span', { class: 'chip' },
      a.type.startsWith('image/') ? h('img', { src: `data:${a.type};base64,${a.data}`, alt: '' }) : svg(ICON.file),
      h('span', {}, a.name),
      h('button', { type: 'button', title: 'Remove', onclick: () => { state.attachments.splice(i, 1); renderAttachments(); updateComposer(); } }, '×'))));
  }

  // Big pictures cost tokens for nothing: anything over 1568 px on its long edge is
  // shrunk to 1568 px and sent as JPEG. null when the file can stay as it is.
  const IMAGE_EDGE = 1568;
  async function shrinkImage(f) {
    if (!/^image\/(png|jpeg|webp|bmp)$/i.test(f.type || '') || typeof createImageBitmap !== 'function') return null;
    let bmp;
    try {
      bmp = await createImageBitmap(f);
    } catch {
      return null; // not a picture the browser can read: send it as it is
    }
    const long = Math.max(bmp.width, bmp.height);
    if (long <= IMAGE_EDGE) { bmp.close?.(); return null; }
    const k = IMAGE_EDGE / long;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * k));
    canvas.height = Math.max(1, Math.round(bmp.height * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // JPEG has no transparency
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const data = canvas.toDataURL('image/jpeg', 0.85).split(',')[1] || '';
    if (!data) return null;
    return { name: `${(f.name || 'pasted-image').replace(/\.[^.]+$/, '')}.jpg`, type: 'image/jpeg', data };
  }

  const readBase64 = (f) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error(`Couldn't read ${f.name}`));
    reader.readAsDataURL(f);
  });

  // In order, one at a time, so the chips keep the order sir picked.
  async function addFiles(files) {
    state.attaching += 1;
    updateComposer();
    try {
      for (const f of files) {
        if (f.size > 20 * 1024 * 1024) { toast(`${f.name} is over 20 MB`); continue; }
        try {
          const small = await shrinkImage(f);
          state.attachments.push(small || { name: f.name || 'pasted-image.png', type: f.type || 'application/octet-stream', data: await readBase64(f) });
        } catch (e) {
          toast(e.message);
        }
        renderAttachments();
      }
    } finally {
      state.attaching -= 1;
      updateComposer();
    }
  }

  // ---------------- state, status, HUD ----------------
  // The core says which chats it is working on; what this window streams itself it knows better.
  // An answer asked for before a reply ended here must not mark that chat busy again.
  function syncBusy(ids, asked) {
    for (const id of ids) if (!(state.endedAt.get(id) >= asked)) state.busy.add(id);
    for (const id of [...state.busy]) if (!ids.includes(id) && !state.live.has(id) && !(state.begunAt.get(id) >= asked)) endedElsewhere(id);
  }
  function endedElsewhere(id) {
    state.busy.delete(id);
    if (state.chatId === id) reloadChat();
  }
  function onConfirmEvent(ev) {
    if (!ev?.id || !ev.chatId) return;
    state.confirms.set(ev.id, { ...ev, liveAt: Date.now() });
    if (mini.on) miniConfirm(ev, ev.chatId);
    if (state.chatId === ev.chatId) {
      if (confirmCards.get(ev.id)?.isConnected) return;
      restoreConfirms(ev.chatId, $('#messages'));
      scrollDown(true);
    } else if (!state.live.has(ev.chatId)) {
      toast('Ultron needs your OK in another chat', 6000);
    }
  }
  function onConfirmResult(ev) {
    miniConfirmResult(ev.id, ev.allowed);
    settleConfirmById(ev.id, ev.allowed);
  }
  // Another window's reply, or one that was running when this window was reloaded.
  function onTurnEvent(ev) {
    if (!ev.chatId || state.live.has(ev.chatId)) return;
    if (ev.phase === 'start') {
      if (state.endedAt.get(ev.chatId) > Date.now() - 3000 || state.begunAt.get(ev.chatId) > Date.now() - 3000) return; // this window's own, told late
      state.busy.add(ev.chatId);
    } else if (state.busy.has(ev.chatId)) endedElsewhere(ev.chatId);
    updateComposer();
    refreshState();
  }
  async function refreshState() {
    try {
      const asked = Date.now();
      state.data = await api('/api/state');
      // The core's pending OKs, plus any that reached this window while the state was in flight.
      // One answered here meanwhile stays settled.
      const pending = new Map();
      for (const c of Array.isArray(state.data.confirms) ? state.data.confirms : []) {
        if (c?.id && !state.confirmSettled.has(c.id)) pending.set(c.id, c);
      }
      for (const [id, c] of state.confirms) if (!pending.has(id) && (c.liveAt || 0) >= asked) pending.set(id, c);
      state.confirms = pending;
      syncBusy(state.data.busy, asked);
      // The core keeps whether the window is in the top strip (true after a reload in the strip).
      if (!mini.pending) {
        if (state.data.mini === true && !mini.on) setMiniUi(true);
        else if (state.data.mini !== true && mini.on) setMiniUi(false);
      }
      if (mini.on) syncMiniConfirm(); // a pending OK comes back after a reload in the strip
      $('#brandVer').textContent = `v${String(state.data.version || '').replace(/^(\d+\.\d+)\.0$/, '$1')}`; // 10.14, then 10.14.1 after a self-upgrade
      applySettings(); // also renders the status line
      Promise.resolve(bootRun.closed).then(sizeWelcomeBrain); // it reads every chat: after the start-up screen
      renderChatList();
      renderHud();
      renderUsageToday();
    } catch (e) {
      state.away = true;
      setStatus('err', 'Core offline');
    }
  }

  // The core answers again: read what init() could not. The sign-in too, which nothing else asks
  // for again, or the status line would stay at "Connecting…".
  async function catchUp() {
    state.away = false;
    await refreshState();
    if (state.away) return; // not yet: the next hello, or the next minute, tries again
    checkAuth();
    if (!startupCheck.done) startupCheck();
  }

  // The welcome brain's clusters grow with sir's real chats and notes.
  let welcomeSizes = '';
  async function sizeWelcomeBrain() {
    try {
      const g = await api('/api/mind?lite=1');
      const sizes = Object.fromEntries(g.regions.map((r) => [r.key, r.count]));
      const key = JSON.stringify(sizes);
      const brain = $('#welcomeCore canvas')?.__brain;
      if (brain && key !== welcomeSizes) { welcomeSizes = key; brain.setSizes(sizes); }
    } catch { /* the brain keeps its last shape */ }
  }

  function setStatus(kind, text) {
    $('#statusLine').className = `status ${kind}`;
    $('#statusText').textContent = text;
  }

  function modelLabel(id) {
    return state.data?.models.find((m) => m.id === id)?.label || id;
  }

  function renderStatus() {
    const a = state.auth;
    const s = state.data?.settings;
    if (!s) return;
    const hack = s.hackMode === true;
    if (!a) { // still asking the engine whether sir is signed in
      setStatus(hack ? 'hack' : '', hack ? 'HACK MODE · Connecting…' : 'Connecting…');
      return;
    }
    const ready = a.loggedIn || a.hasApiKey;
    const brainName = s.brain === 'auto' ? 'Auto' : s.brain === 'local' ? 'Local brain' : modelLabel(s.model);
    let [kind, text] = ['warn', 'Not signed in'];
    if (!a.engine) [kind, text] = ['err', 'Engine missing: run INSTALL ULTRON'];
    else if (ready) [kind, text] = ['ok', `Online · ${brainName}`];
    else if (s.brain === 'local') [kind, text] = ['ok', 'Local brain · not signed in to Claude'];
    if (hack) setStatus(kind === 'err' ? 'err' : 'hack', `HACK MODE · ${text}`);
    else setStatus(kind, text);
    $('#setupBanner').hidden = Boolean(ready) || !a.engine;
    $('#welcomeSub').textContent = !a.engine ? "My engine isn't installed yet. Run INSTALL ULTRON." : ready ? 'All systems online. What do you need?' : 'Almost online. Sign in and I am ready.';
    $('#authStatus').textContent = !a.engine ? "Ultron's engine is not installed. Run INSTALL ULTRON."
      : a.hasApiKey ? 'Using your saved API key.'
        : a.loggedIn ? `Signed in${a.method ? ` (${a.method.replace(/_/g, ' ')})` : ''}.`
          : 'Not signed in yet.';
  }

  async function checkAuth() {
    try {
      state.auth = await api('/api/auth');
      state.authChecked = true;
      renderStatus();
    } catch {
      state.away = true;
      setStatus('err', 'Core offline');
    }
  }

  // Both brain menus (top bar and Settings) offer Auto, the Claude models and Local.
  function fillBrainOptions(select) {
    if (select.options.length) return;
    select.append(h('option', { value: 'auto' }, 'Auto: saves credits'));
    for (const m of state.data.models) select.append(h('option', { value: m.id }, m.label));
    select.append(h('option', { value: 'local' }, 'Local (Ollama)'));
  }
  const brainValue = (s) => (s.brain === 'pinned' ? s.model : s.brain);
  const brainPatch = (v) => (v === 'auto' || v === 'local' ? { brain: v } : { brain: 'pinned', model: v });
  function brainNote(s) {
    if (s.brain === 'auto') return 'Picks the cheapest brain that fits each message: Haiku for errands, Sonnet for most things, Opus for real jobs.';
    if (s.brain === 'local') {
      return s.localTools === false
        ? 'Free and on your PC. Its tools are switched off in Settings, so it only talks.'
        : 'Free and on your PC. It takes over your PC like Claude: the screen, mouse and keyboard, commands, files and the browser. Slower, and smaller models slip more.';
    }
    return state.data.models.find((m) => m.id === s.model)?.note || '';
  }

  // Settings > Local brain: what it can do right now.
  function renderLocalAbout(s) {
    const net = s.hackMode === true ? 'in HACK MODE with no safety net' : 'with the same safety check';
    $('#localAbout').textContent = s.localTools !== false
      ? `A free brain on this PC, through Ollama, for when credits run out. It can take over your PC like Claude: the real screen, mouse and keyboard, commands, files and the browser, ${net}. It also works in the top strip (Ctrl+M). Qwen3 8B or larger gives the best answers and tool use; smaller or older models are quicker but slip more.`
      : 'A free brain on this PC, through Ollama, for when credits run out. Its tools are switched off, so it only talks: no commands, files, mouse or browser.';
  }

  // The line under the message box always says how much rope Ultron has (or, with the
  // upgrade switch on, what happens to an upgrade request).
  function footnote(s) {
    if (state.improve) {
      return s.improveReview === true
        ? 'Self-improve: ULTRON edits a copy of its own code and checks it (syntax, every test, a test boot), then waits for your Apply.'
        : 'Self-improve: ULTRON edits a copy of its own code and checks it (syntax, every test, a test boot). If it all passes, it goes live and ULTRON restarts.';
    }
    if (s.hackMode === true) return 'HACK MODE: total control, no safety net. Nothing asks first, nothing is backed up or logged. Stop, or the top-left mouse corner, halts it.';
    const keys = 'Enter sends · Esc stops · M mind · ? shortcuts · full PC access, ';
    if (s.guard === false) return `${keys}safety check off: nothing asks first`;
    return `${keys}can't-undo commands ask first`;
  }

  // HACK MODE everywhere it shows: the page theme, the top-bar switch, Settings, the footnote.
  function applyHack(s) {
    const hack = s.hackMode === true;
    document.documentElement.dataset.hack = hack ? 'on' : 'off';
    const btn = $('#hackBtn');
    btn.setAttribute('aria-pressed', String(hack));
    btn.title = hack ? 'HACK MODE is on: no safety net. Click to switch it off.' : 'HACK MODE: total control for every brain, with no safety net';
    $('#setHack').checked = hack;
    $('#setGuard').disabled = hack;
    $('#guardRow').classList.toggle('overridden', hack);
    $('#footnote').textContent = footnote(s);
  }

  function applySettings() {
    const s = state.data.settings;
    document.documentElement.dataset.theme = s.theme;
    applyHack(s);
    const ms = $('#modelSelect');
    const es = $('#effortSelect');
    fillBrainOptions(ms);
    if (!es.options.length) for (const e of state.data.efforts) es.append(h('option', { value: e }, `${e[0].toUpperCase()}${e.slice(1)}`));
    ms.value = brainValue(s);
    es.value = s.effort;
    $('#effortField').hidden = s.brain !== 'pinned';
    const model = state.data.models.find((m) => m.id === s.model);
    $('#brainLabel').textContent = s.brain === 'auto' ? 'Auto'
      : s.brain === 'local' ? `Local${s.localModel ? ` · ${s.localModel}` : ''}`
        : `${model ? model.label : s.model} · ${s.effort[0].toUpperCase()}${s.effort.slice(1)}`;
    $('#brainNote').textContent = brainNote(s);
    const cg = state.data.costGuide || {};
    const usd = (m) => (cg[m] === undefined ? '' : `$${cg[m] < 0.01 ? cg[m].toFixed(3) : cg[m].toFixed(2)}`);
    $('#brainCosts').textContent = cg['claude-opus-5-5'] === undefined ? '' : `A typical reply: Opus ~${usd('claude-opus-5-5')} · Sonnet ~${usd('claude-sonnet-5-5')} · Haiku ~${usd('claude-haiku-5-5')}`;
    $('#toggleVoice').setAttribute('aria-pressed', String(Boolean(s.voiceReplies)));
    updateGreeting();
    renderStatus();
  }

  const HACK_ON_SAY = () => `HACK MODE on. No safety net, ${addr()}. Stop and the top-left mouse corner still work.`;
  const HACK_OFF_SAY = 'HACK MODE off. The safety net is back.';

  // The top-bar switch and the Settings mirror both come here. Turning it on asks once.
  async function setHackMode(on) {
    const s = state.data?.settings;
    if (!s) { toast('Still connecting to the core. One moment.'); $('#setHack').checked = false; return; }
    on = on === true;
    if (on === (s.hackMode === true)) { applyHack(s); return; }
    if (on && !window.confirm('Switch on HACK MODE?\n\nEvery brain, Claude and the local models alike, gets total control of this PC with no safety net: nothing asks first, nothing is backed up, nothing can be undone, nothing is logged, and there are no limits when it works alone.\n\nYour Stop button and the top-left mouse corner still stop it.')) {
      applyHack(s); // put the switches back
      return;
    }
    const btn = $('#hackBtn');
    btn.disabled = true;
    setHackMode.pending = on;
    try {
      const r = await api('/api/hack', { method: 'POST', body: { on } });
      s.hackMode = (r && typeof r.hackMode === 'boolean') ? r.hackMode : on;
      applySettings();
      toast(s.hackMode ? HACK_ON_SAY() : HACK_OFF_SAY, 4200);
    } catch (e) {
      applyHack(s);
      toast(e.status === 404 ? 'This core has no HACK MODE yet. Restart ULTRON after updating.' : e.message, 5000);
    } finally {
      btn.disabled = false;
      setHackMode.pending = null;
    }
  }

  // Another window (or the core) switched it: follow along, no questions.
  function onHackEvent(ev) {
    const s = state.data?.settings;
    if (!s) return;
    const on = ev.on === true;
    if ((s.hackMode === true) === on) return;
    if (setHackMode.pending === on) return; // this window's own switch: it says so itself
    s.hackMode = on;
    applySettings();
    toast(on ? HACK_ON_SAY() : HACK_OFF_SAY, 4200);
  }

  // ---------------- initiative: scheduled tasks and notifications ----------------
  function renderTasks() {
    const tasks = state.data.tasks || [];
    const active = tasks.filter((t) => !t.done).length;
    $('#taskCount').textContent = active ? `${active} active` : '';
    $('#taskHint').hidden = tasks.length > 0;
    $('#taskList').replaceChildren(...tasks.map((t) => {
      const running = Boolean(t.running || state.taskRunning.has(t.id));
      const lr = t.lastRun;
      const lastLabel = lr ? (lr.missed ? 'Missed' : lr.ok ? 'Last run' : 'Failed') : '';
      return h('li', { class: `task${t.done ? ' done' : ''}${running ? ' running' : ''}` },
        h('div', { class: 'task-head' },
          h('strong', {}, t.title),
          h('span', { class: 'task-actions' },
            t.chatId ? h('button', { type: 'button', class: 'link-btn', onclick: () => openChat(t.chatId) }, 'Open') : null,
            t.done ? null : h('button', { type: 'button', class: 'link-btn', disabled: running, onclick: () => runTaskNow(t) }, running ? 'Running…' : 'Run now'),
            h('button', { type: 'button', class: 'task-x', title: `Cancel ${t.title}`, 'aria-label': `Cancel ${t.title}`, onclick: () => cancelTask(t) }, '×'))),
        h('div', { class: 'task-when' }, t.done ? `${t.when} · done` : `${t.when}${t.next ? ` · next ${t.next}` : ''}`),
        lr ? h('div', { class: `task-last${lr.ok ? '' : ' bad'}` }, `${lastLabel} ${t.lastAt}: ${lr.summary}`) : null);
    }));
  }

  // Questions Ultron left while working on its own. Typed answers survive a refresh.
  function renderInbox() {
    const items = state.data.inbox || [];
    const n = items.length;
    $('#inboxCard').hidden = !n;
    $('#inboxCount').textContent = n ? `${n} waiting` : '';
    $('#ultronBadge').hidden = !n;
    $('#ultronBadge').textContent = n ? `${n}` : '';
    $('#tabUltron').title = n ? `${n} question${n === 1 ? '' : 's'} waiting for you` : '';
    const typed = new Map([...document.querySelectorAll('#inboxList .inbox-item')].map((li) => [li.dataset.id, li.querySelector('.inbox-reply')]));
    const focusedId = document.activeElement?.closest?.('.inbox-item')?.dataset.id;
    $('#inboxList').replaceChildren(...items.map((q) => {
      const input = h('input', { type: 'text', class: 'inbox-reply', maxlength: '2000', placeholder: q.options.length ? 'Or type an answer' : 'Type your answer', 'aria-label': `Answer: ${q.question}` });
      const sendBtn = h('button', { type: 'button', class: 'btn' }, 'Send');
      const optBtns = q.options.map((o) => h('button', { type: 'button', class: 'btn ghost inbox-opt' }, o));
      const controls = [...optBtns, input, sendBtn];
      const answer = async (text) => {
        controls.forEach((c) => { c.disabled = true; });
        try {
          state.data.inbox = (await api('/api/inbox/answer', { method: 'POST', body: { id: q.id, answer: text } })).inbox;
          renderInbox();
          toast(`Answered: ${q.source?.title || 'Ultron'} is carrying on`);
        } catch (e) {
          toast(e.message);
          controls.forEach((c) => { c.disabled = false; });
          refreshState();
        }
      };
      optBtns.forEach((b, i) => { b.onclick = () => answer(q.options[i]); });
      const submit = () => {
        const v = input.value.trim();
        if (v) answer(v);
      };
      sendBtn.onclick = submit;
      input.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      };
      const old = typed.get(q.id);
      if (old) input.value = old.value;
      const when = new Date(q.askedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const li = h('li', { class: 'inbox-item', 'data-id': q.id },
        h('div', { class: 'inbox-from' }, h('span', {}, `${q.source?.title || 'Ultron'} · ${when}`),
          q.chatId ? h('button', { type: 'button', class: 'link-btn', onclick: () => openChat(q.chatId) }, 'Open chat') : null),
        h('p', { class: 'inbox-q' }, q.question),
        optBtns.length ? h('div', { class: 'inbox-opts' }, ...optBtns) : null,
        h('div', { class: 'inbox-answer' }, input, sendBtn));
      if (focusedId === q.id) queueMicrotask(() => input.focus());
      return li;
    }));
  }

  // What Ultron did today, newest first. Undo sits on the newest entry of each reply that changed files.
  async function loadActivity() {
    if ($('#ultronPane').hidden) return;
    try {
      state.activity = (await api('/api/activity')).entries;
    } catch {
      return;
    }
    renderActivity();
  }

  function renderActivity() {
    const all = state.activity || [];
    $('#activityCount').textContent = all.length ? `${all.length}` : '';
    $('#activityHint').hidden = all.length > 0;
    const offered = new Set();
    $('#activityList').replaceChildren(...all.slice(0, 50).map((e) => {
      const time = new Date(e.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      const first = e.replyId && !offered.has(e.replyId);
      if (first) offered.add(e.replyId);
      let fix = null;
      if (first && e.changes > 0 && !/^Upgrade: /.test(e.chatTitle || '')) {
        fix = e.undone
          ? h('span', { class: 'act-undone' }, 'Undone')
          : h('button', { type: 'button', class: 'link-btn', title: `Put back the ${e.changes} file change${e.changes === 1 ? '' : 's'} this reply made`, onclick: () => undoFromActivity(e) }, 'Undo');
      }
      const state_ = e.ok === false ? ' bad' : e.ok === null ? ' running' : '';
      return h('li', { class: `act${state_}${e.sub ? ' sub' : ''}` },
        h('span', { class: 'act-time' }, time),
        h('span', { class: 'act-what', title: e.chatTitle ? `${e.summary}\nIn: ${e.chatTitle}` : e.summary }, e.summary.replace(/^(Wrote|Edited|Read) .*[\\/]([^\\/]+)$/, '$1 $2')),
        h('span', { class: 'act-actions' },
          e.chatId ? h('button', { type: 'button', class: 'link-btn', title: e.chatTitle ? `Open "${e.chatTitle}"` : 'Open the chat', onclick: () => openChat(e.chatId) }, 'Chat') : null,
          fix));
    }));
  }

  async function undoFromActivity(e) {
    if (state.busy.has(e.chatId)) return toast('Wait until Ultron finishes in that chat');
    const n = e.changes;
    if (!window.confirm(`Undo ${n} file change${n === 1 ? '' : 's'} from that reply?`)) return undefined;
    try {
      const r = await api('/api/undo', { method: 'POST', body: { chatId: e.chatId, replyId: e.replyId } });
      toast(undoToast(r), 6000);
      if (state.chatId === e.chatId) {
        state.chatId = null; // reload the open chat so its reply shows the undo
        openChat(e.chatId);
      }
    } catch (err) {
      toast(err.message);
    }
    return loadActivity();
  }

  function renderWatchers() {
    const list = state.data.watchers || [];
    $('#watcherCount').textContent = list.length ? `${list.length}` : '';
    $('#watcherHint').hidden = list.length > 0;
    const when = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    $('#watcherList').replaceChildren(...list.map((w) => {
      const running = state.watcherRunning.has(w.id);
      const lr = w.lastRun;
      let status;
      if (w.error) status = h('div', { class: 'task-last bad' }, w.error);
      else if (lr) status = h('div', { class: `task-last${lr.ok ? '' : ' bad'}` }, `Last run ${when(lr.at)}: ${lr.summary}`);
      else status = h('div', { class: 'task-last' }, 'Waiting for a new file');
      return h('li', { class: `task${running ? ' running' : ''}` },
        h('div', { class: 'task-head' },
          h('strong', {}, w.title),
          h('span', { class: 'task-actions' },
            w.chatId ? h('button', { type: 'button', class: 'link-btn', onclick: () => openChat(w.chatId) }, 'Open') : null,
            h('button', { type: 'button', class: 'task-x', title: `Stop the ${w.title} watcher`, 'aria-label': `Stop the ${w.title} watcher`, onclick: () => stopWatcher(w) }, '×'))),
        h('div', { class: 'task-when' }, `${w.folder} · ${w.pattern}${running ? ' · running…' : ''}`),
        status);
    }));
  }

  async function stopWatcher(w) {
    if (!window.confirm(`Stop watching ${w.folder} for "${w.title}"?`)) return;
    try {
      state.data.watchers = (await api('/api/watchers/remove', { method: 'POST', body: { id: w.id } })).watchers;
      renderWatchers();
    } catch (e) {
      toast(e.message);
    }
  }

  // A watcher run or an inbox follow-up started or ended in the core.
  function onRunEvent(ev) {
    if (ev.phase === 'start') {
      if (ev.chatId) state.busy.add(ev.chatId);
      if (ev.type === 'watcher') state.watcherRunning.add(ev.id);
    } else {
      if (ev.chatId) state.busy.delete(ev.chatId);
      if (ev.type === 'watcher') state.watcherRunning.delete(ev.id);
    }
    updateComposer();
    refreshState().then(() => {
      if (ev.phase === 'end' && ev.chatId && state.chatId === ev.chatId) {
        state.chatId = null; // reload the open chat to show the new run
        openChat(ev.chatId);
      }
    });
  }

  function renderProjects() {
    const list = state.data.projects || [];
    $('#projectCount').textContent = list.length ? `${list.length}` : '';
    $('#projectHint').hidden = list.length > 0;
    $('#projectList').replaceChildren(...list.map((p) => {
      const next = String(p.nextSteps || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
      const updated = new Date(p.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      return h('li', { class: 'task project' },
        h('div', { class: 'task-head' },
          h('strong', {}, p.name),
          h('span', { class: 'task-actions' },
            h('button', { type: 'button', class: 'link-btn', title: `Pick up ${p.name} in a new chat`, onclick: () => continueProject(p) }, 'Continue'),
            h('button', { type: 'button', class: 'task-x', title: `Delete the ${p.name} notebook`, 'aria-label': `Delete the ${p.name} notebook`, onclick: () => deleteProject(p) }, '×'))),
        h('div', { class: 'task-when' }, next ? `Next: ${next}` : (p.goal || 'No next step yet')),
        h('div', { class: 'task-last' }, `Updated ${updated}`));
    }));
  }

  function continueProject(p) {
    if (state.chatId && state.busy.has(state.chatId)) return toast('Ultron is still working on this chat');
    newChat();
    return send(`Continue the ${p.name} project.`);
  }

  async function deleteProject(p) {
    if (!window.confirm(`Delete the notebook for "${p.name}"? Its files stay where they are.`)) return;
    try {
      state.data.projects = (await api('/api/projects/delete', { method: 'POST', body: { id: p.id } })).projects;
      renderProjects();
    } catch (e) {
      toast(e.message);
    }
  }

  async function runTaskNow(t) {
    try {
      await api('/api/schedule/run', { method: 'POST', body: { id: t.id } });
      state.taskRunning.add(t.id);
      renderTasks();
      toast(`Running "${t.title}" now`);
    } catch (e) {
      toast(e.message);
    }
  }

  async function cancelTask(t) {
    if (!window.confirm(`Cancel the scheduled task "${t.title}"?`)) return;
    try {
      state.data.tasks = (await api('/api/schedule/cancel', { method: 'POST', body: { id: t.id } })).tasks;
      renderTasks();
    } catch (e) {
      toast(e.message);
    }
  }

  function onTaskEvent(ev) {
    if (ev.phase === 'start') {
      state.busy.add(ev.chatId);
      state.taskRunning.add(ev.taskId);
    } else {
      state.busy.delete(ev.chatId);
      state.taskRunning.delete(ev.taskId);
    }
    updateComposer();
    refreshState().then(() => {
      if (ev.phase === 'end' && state.chatId === ev.chatId) {
        state.chatId = null; // reload the open chat to show the new run
        openChat(ev.chatId);
      }
    });
  }

  function showNote(ev) {
    const box = $('#notes');
    const note = h('div', { class: `note-card${ev.ok === false ? ' bad' : ''}`, role: 'status' });
    note.append(
      h('div', { class: 'note-head' }, svg(ICON.clock), h('strong', {}, ev.title || 'Ultron'),
        h('button', { type: 'button', class: 'task-x', 'aria-label': 'Dismiss', onclick: () => note.remove() }, '×')),
      h('p', {}, ev.text || ''),
      ev.chatId ? h('button', { type: 'button', class: 'btn ghost', onclick: () => { note.remove(); openChat(ev.chatId); } }, 'Open') : null);
    box.prepend(note);
    while (box.children.length > 3) box.lastElementChild.remove();
    setTimeout(() => note.remove(), 60_000);
  }

  function renderHud() {
    renderTasks();
    renderProjects();
    renderInbox();
    renderWatchers();
    loadActivity();
    renderSkills();
    const { memory } = state.data;

    const sbx = state.data.sandbox || {};
    $('#sandboxStatus').textContent = !sbx.available ? 'Not on this PC' : sbx.running ? 'Running' : 'Off';
    $('#sandboxStatus').className = `small ${sbx.running ? 'pos' : 'muted'}`;
    $('#sandboxNote').textContent = sbx.available ? 'A throwaway Windows where Ultron has total control. Everything inside is wiped when it closes.' : (sbx.reason || 'Needs Windows Sandbox.');
    $('#sandboxStart').hidden = !sbx.available || sbx.running;
    $('#sandboxStop').hidden = !sbx.running;

    const ml = $('#memoryList');
    ml.replaceChildren(...(memory.length ? memory : []).map((m) => h('li', {}, h('span', {}, m.fact),
      h('button', { title: 'Forget', onclick: async () => { state.data.memory = await api('/api/memory/forget', { method: 'POST', body: { words: m.fact } }); renderHud(); } }, '×'))));
    if (!memory.length) ml.append(emptyItem('brain', 'Nothing yet. Ultron saves what matters as you talk.'));
  }

  // ---------------- clock & greeting ----------------
  const clockFmt = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  function tick() {
    updateCore();
    const parts = Object.fromEntries(clockFmt.formatToParts(new Date()).map((p) => [p.type, p.value]));
    $('#clock').textContent = `${parts.hour}:${parts.minute}:${parts.second}`;
  }

  function updateGreeting() {
    const hr = new Date().getHours();
    const part = hr < 5 ? 'Working late' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    const who = state.data?.settings.address || 'sir';
    $('#greeting').textContent = `${part}, ${who}.`;
  }

  // Says what sir wants, not how: the brain picks the cheapest way to look (text first).
  const SCREEN_ASK = "Look at my screen and tell me what's on it.";
  const QUICK = [
    { icon: 'sun', title: 'Morning brief', sub: 'News and a plan for the day', prompt: 'Give me my morning brief: today\'s top news and a plan for the day. If this isn\'t scheduled yet, offer to run it on its own every weekday at 8:45 AM ET.' },
    { icon: 'eye', title: 'Look at my screen', sub: 'Errors, anything', prompt: SCREEN_ASK },
    { icon: 'film', title: 'Edit a video', sub: 'Clip, crop, caption, compress', prompt: 'I want to edit a video. Ask me which file and what to do with it.' },
    { icon: 'globe', title: 'Research', sub: 'Sources checked and cited', fill: 'Research this for me and cite your sources: ' },
  ];
  function renderQuickActions() {
    $('#quickActions').replaceChildren(...QUICK.map((q) => h('button', {
      type: 'button',
      onclick: () => {
        if (q.fill) { $('#input').value = q.fill; autoSize(); $('#input').focus(); } else send(q.prompt);
      },
    }, h('b', {}, svg(ICON[q.icon]), q.title), h('span', {}, q.sub))));
  }

  // The quick-action tiles tilt toward the pointer and catch the light where it is.
  function wireTilt() {
    const box = $('#quickActions');
    const level = (b) => { b.classList.remove('tilting'); b.style.setProperty('--rx', '0deg'); b.style.setProperty('--ry', '0deg'); b.style.setProperty('--gy', '0%'); };
    box.addEventListener('pointermove', (e) => {
      const b = e.target.closest?.('button');
      if (!b || e.pointerType === 'touch' || window.UltronBrain?.effects() !== 'full') return;
      const r = b.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width; const y = (e.clientY - r.top) / r.height;
      b.classList.add('tilting');
      b.style.setProperty('--ry', `${((x - 0.5) * 13).toFixed(2)}deg`);
      b.style.setProperty('--rx', `${((0.5 - y) * 11).toFixed(2)}deg`);
      b.style.setProperty('--gx', `${(x * 100).toFixed(0)}%`);
      b.style.setProperty('--gy', `${(y * 100).toFixed(0)}%`);
    });
    box.addEventListener('pointerout', (e) => { const b = e.target.closest?.('button'); if (b && !b.contains(e.relatedTarget)) level(b); });
  }

  // ---------------- Ultron has the controls ----------------
  let controlsTimer = null;
  function showControls() {
    const show = (on) => { for (const id of ['#controlsBanner', '#mindControls']) $(id).hidden = !on; };
    show(true);
    clearTimeout(controlsTimer);
    controlsTimer = setTimeout(() => show(false), 5000);
  }

  // ---------------- Pictures gallery (command panel tab) ----------------
  const PICTURE_SOURCES = { generated: 'Generated', search: 'Photo', file: 'File' };
  const PICTURE_TOOL_RE = /^mcp__ultron__(?:generate_image|find_image)$/;

  // A picture opens large in the modal; Esc, the close button or a click outside closes it.
  // From the gallery it also carries prev/next navigation, the prompt and a star.
  const lightboxState = { picture: null, index: -1, list: [] };
  let lightboxSeq = 0; // a late on-demand load is dropped after the preview moved on

  function openLightbox(src, { picture = null, index = -1, list = [] } = {}) {
    const modal = $('#lightboxModal');
    const img = $('#lightboxImg');
    if (!modal || !img || !src) return;
    lightboxSeq += 1;
    lightboxState.picture = picture || null;
    lightboxState.index = Number.isInteger(index) ? index : -1;
    lightboxState.list = Array.isArray(list) ? list : [];
    img.src = src;
    img.alt = lightboxState.picture?.prompt || 'Picture preview';
    renderLightbox();
    if (!modal.open) modal.showModal();
  }

  // Fill the footer and the arrow buttons for the picture now in the preview.
  function renderLightbox() {
    const p = lightboxState.picture;
    const modal = $('#lightboxModal');
    const bar = $('#lightboxBar');
    const gallery = Boolean(p);
    if (modal) modal.classList.toggle('gallery', gallery);
    if (bar) bar.hidden = !gallery;
    const prev = $('#lightboxPrev');
    const next = $('#lightboxNext');
    if (prev) prev.hidden = !gallery || lightboxState.index <= 0;
    if (next) next.hidden = !gallery || lightboxState.index >= lightboxState.list.length - 1;
    if (!gallery) return;
    const promptEl = $('#lightboxPrompt');
    promptEl.textContent = p.prompt || 'No prompt saved';
    promptEl.title = p.prompt || ''; // the full prompt on hover when the box scrolls
    const parts = [PICTURE_SOURCES[p.source] || 'File', pictureDate(p.createdAt)];
    if (Number(p.width) > 0 && Number(p.height) > 0) parts.push(`${p.width}×${p.height}`);
    if (lightboxState.list.length > 1) parts.push(`${lightboxState.index + 1} of ${lightboxState.list.length}`);
    $('#lightboxMeta').textContent = parts.filter(Boolean).join(' · ');
    const fav = p.favorite === true;
    const fb = $('#lightboxFav');
    fb.classList.toggle('on', fav);
    fb.setAttribute('aria-pressed', String(fav));
    fb.title = fav ? 'Remove from favorites' : 'Add to favorites';
    fb.setAttribute('aria-label', fb.title);
  }

  // Show a picture from the gallery by its place in the list. Its bytes come from
  // the thumbnail cache when ready, else they are loaded now.
  async function showGalleryPicture(index) {
    const list = state.pictures.list;
    if (!Number.isInteger(index) || index < 0 || index >= list.length) return;
    const p = list[index];
    const my = (lightboxSeq += 1);
    let url = state.pictures.urls.get(p.file);
    if (!url) {
      try {
        const res = await fetch(`/api/pictures/${encodeURIComponent(p.file)}`, { headers: { 'X-Ultron-Token': TOKEN } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const type = String(res.headers.get('content-type') || '').toLowerCase();
        if (!type.startsWith('image/')) throw new Error('Not a picture');
        const fresh = URL.createObjectURL(await res.blob());
        if (my !== lightboxSeq) { URL.revokeObjectURL(fresh); return; } // the preview moved on meanwhile
        url = state.pictures.urls.get(p.file) || fresh;
        if (url !== fresh) URL.revokeObjectURL(fresh);
        else state.pictures.urls.set(p.file, url);
        const card = $$('#pictureGrid .pic-card').find((el) => el.dataset.file === p.file);
        setCardThumb(card, p, url);
      } catch (e) {
        if (my === lightboxSeq) toast(e.message || 'Could not load this picture.');
        return;
      }
    }
    if (my !== lightboxSeq) return;
    openLightbox(url, { picture: p, index, list });
  }

  function savePictureCopy() {
    const p = lightboxState.picture;
    const url = p && state.pictures.urls.get(p.file);
    if (!p || !url) return;
    const a = h('a', { href: url, download: p.file });
    document.body.append(a);
    a.click();
    a.remove();
    toast(`Saving ${p.file}…`);
  }

  function revokePictureUrls() {
    const showing = $('#lightboxImg')?.getAttribute('src') || ''; // a picture still open in the lightbox
    for (const url of state.pictures.urls.values()) {
      if (url === showing) continue; // it is revoked when the lightbox closes instead
      try { URL.revokeObjectURL(url); } catch { /* already gone */ }
    }
    state.pictures.urls.clear();
  }

  // A picture was just made or found: refresh the gallery now if it is on screen, else next time.
  function picturesChanged() {
    if ($('#picturesPane')?.hidden) { state.pictures.stale = true; return; }
    // Even while the first load is still running: a newer load wins and the older reply is dropped.
    clearTimeout(state.pictures.timer);
    state.pictures.timer = setTimeout(() => { loadPictures(); }, 300);
  }

  async function loadPictures() {
    const pane = $('#picturesPane');
    if (!pane || pane.hidden) { state.pictures.stale = true; return; }
    const seq = (state.pictures.seq += 1);
    state.pictures.loading = true;
    state.pictures.stale = false; // a change during this load sets it again or starts a newer load
    let r;
    try {
      const q = state.pictures.query.trim();
      const params = new URLSearchParams({ limit: '60' });
      if (q) params.set('q', q);
      if (state.pictures.favoritesOnly) params.set('favorite', '1');
      r = await api(`/api/pictures?${params.toString()}`);
    } catch (e) {
      if (seq === state.pictures.seq) { state.pictures.loading = false; toast(e.message || "Couldn't load the pictures."); }
      return;
    }
    if (seq !== state.pictures.seq) return; // a newer refresh won the race
    state.pictures.loading = false;
    state.pictures.loaded = true;
    state.pictures.stale = false;
    const list = (Array.isArray(r?.pictures) ? r.pictures : [])
      .filter((p) => p && typeof p.file === 'string' && p.file)
      .slice(0, 60);
    state.pictures.list = list;
    state.pictures.total = Math.max(list.length, Number(r?.total) || 0);
    revokePictureUrls();
    renderPictures();
    fillPictureThumbs(seq);
  }

  function pictureDate(at) {
    const d = new Date(Number(at) || 0);
    return Number.isNaN(d.getTime()) || !at ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function setCardThumb(card, p, url) {
    if (!card || !url) return;
    const wait = $('.pic-wait', card);
    if (wait) wait.replaceWith(h('img', { src: url, alt: p.prompt || 'Picture', loading: 'lazy' }));
    card.classList.add('ready');
  }

  function renderPictures() {
    const list = state.pictures.list;
    const shown = list.length;
    const total = Math.max(shown, Number(state.pictures.total) || 0);
    const word = state.pictures.query.trim();
    const filtered = Boolean(word || state.pictures.favoritesOnly);
    $('#picturesCount').textContent = shown
      ? (total > shown ? `${shown} of ${total} pictures` : `${shown} picture${shown === 1 ? '' : 's'}`)
      : (filtered ? 'No matching pictures' : 'No pictures yet');
    const empty = $('#picturesEmpty');
    empty.hidden = list.length > 0;
    empty.textContent = !filtered
      ? 'Pictures you make or find will show here.'
      : (state.pictures.favoritesOnly && !word ? 'No favorite pictures yet. Click the star on a picture to keep it here.' : 'No pictures match your search.');
    $('#pictureGrid').replaceChildren(...list.map((p, index) => {
      const cached = state.pictures.urls.get(p.file);
      const thumb = h('button', { type: 'button', class: 'pic-thumb', title: 'View this picture', 'data-file': p.file },
        cached ? h('img', { src: cached, alt: p.prompt || 'Picture', loading: 'lazy' }) : h('span', { class: 'pic-wait' }, 'Loading…'));
      thumb.onclick = () => showGalleryPicture(index);
      const fav = p.favorite === true;
      const favLabel = fav ? 'Remove from favorites' : 'Add to favorites';
      return h('article', { class: `pic-card${cached ? ' ready' : ''}`, 'data-file': p.file },
        h('div', { class: 'pic-thumb-wrap' },
          thumb,
          h('button', {
            type: 'button', class: `pic-fav${fav ? ' on' : ''}`, 'aria-pressed': String(fav), 'aria-label': favLabel, title: favLabel,
            onclick: (e) => { e.stopPropagation(); togglePictureFavorite(p); },
          }, svg(ICON.star))),
        h('div', { class: 'pic-body' },
          h('div', { class: 'pic-prompt', title: p.prompt || '' }, p.prompt || 'No prompt saved'),
          h('div', { class: 'pic-meta' }, [PICTURE_SOURCES[p.source] || 'File', pictureDate(p.createdAt)].filter(Boolean).join(' · ')),
          h('div', { class: 'pic-actions' },
            h('button', { type: 'button', class: 'btn ghost pic-btn pic-open', onclick: () => openPicture(p) }, 'Open'),
            h('button', { type: 'button', class: 'btn ghost pic-btn pic-remove', onclick: () => removePicture(p) }, 'Remove'))));
    }));
  }

  // Thumbnails come through the same token-protected API as everything else, four at a time.
  async function fillPictureThumbs(seq) {
    const queue = [...state.pictures.list];
    const cardFor = (file) => $$('#pictureGrid .pic-card').find((el) => el.dataset.file === file) || null;
    const worker = async () => {
      while (queue.length) {
        if (seq !== state.pictures.seq) return;
        const p = queue.shift();
        const card = cardFor(p.file);
        if (!card) continue;
        const cached = state.pictures.urls.get(p.file);
        if (cached) { setCardThumb(card, p, cached); continue; }
        try {
          const res = await fetch(`/api/pictures/${encodeURIComponent(p.file)}`, { headers: { 'X-Ultron-Token': TOKEN } });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const type = String(res.headers.get('content-type') || '').toLowerCase();
          if (!type.startsWith('image/')) throw new Error('Not a picture');
          const blob = await res.blob();
          if (seq !== state.pictures.seq) return;
          const url = URL.createObjectURL(blob);
          const existing = state.pictures.urls.get(p.file);
          if (existing) {
            URL.revokeObjectURL(url);
            setCardThumb(card, p, existing);
            continue;
          }
          state.pictures.urls.set(p.file, url);
          setCardThumb(card, p, url);
        } catch {
          const wait = $('.pic-wait', card);
          if (wait) { wait.textContent = 'No preview'; wait.classList.add('pic-failed'); }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));
  }

  async function openPicture(p) {
    try {
      await api('/api/pictures/open', { method: 'POST', body: { file: p.file } });
      showTab('browser');
    } catch (e) { toast(e.message); }
  }

  async function removePicture(p) {
    if (!window.confirm('Remove this picture? It is deleted from the pictures folder.')) return;
    try {
      await api('/api/pictures/remove', { method: 'POST', body: { file: p.file } });
      toast('Picture removed');
      await loadPictures();
    } catch (e) { toast(e.message); }
  }

  async function togglePictureFavorite(p) {
    const want = !(p.favorite === true);
    try {
      const r = await api('/api/pictures/favorite', { method: 'POST', body: { file: p.file, favorite: want } });
      p.favorite = r?.favorite === true;
    } catch (e) { toast(e.message); return; }
    const wasOpen = lightboxState.picture === p && $('#lightboxModal').open;
    if (state.pictures.favoritesOnly && !p.favorite) {
      // The starred-only view no longer holds this picture: let the preview go too.
      if (wasOpen) $('#lightboxModal').close();
      await loadPictures();
    } else {
      renderPictures();
      fillPictureThumbs(state.pictures.seq);
      if (wasOpen) renderLightbox();
    }
    toast(p.favorite ? 'Added to favorites.' : 'Removed from favorites.');
  }

  async function openPicturesFolder() {
    try {
      await api('/api/open-folder', { method: 'POST', body: { which: 'images' } });
      toast('Opened the pictures folder');
    } catch (e) { toast(e.message); }
  }

  // ---------------- Ultron's browser panel ----------------
  const browser = { open: false, url: '', title: '', frameW: 1280, frameH: 800, driving: new Set(), typed: '', typeTimer: null };

  const TABS = [['ultron', '#tabUltron', '#ultronPane'], ['pictures', '#tabPictures', '#picturesPane'], ['browser', '#tabBrowser', '#browserPane']];
  function showTab(which) {
    if (!TABS.some(([name]) => name === which)) which = 'ultron';
    for (const [name, tab, pane] of TABS) {
      $(tab).setAttribute('aria-selected', String(name === which));
      $(pane).hidden = name !== which;
    }
    $('#app').classList.toggle('browser-open', which === 'browser');
    if (which === 'browser' && localStorage.getItem('ultron.hud') === 'off') { localStorage.setItem('ultron.hud', 'on'); applyPanels(); }
    localStorage.setItem('ultron.tab', which);
    if (which === 'ultron') loadActivity();
    if (which === 'pictures' && (!state.pictures.loaded || state.pictures.stale)) loadPictures();
  }

  function browserDriving(toolId, on) {
    if (on) {
      browser.driving.add(toolId);
      showTab('browser');
    } else browser.driving.delete(toolId);
    $('#bDriving').hidden = !browser.driving.size;
    $('#browserDot').className = `live-dot${browser.driving.size ? ' busy' : browser.open ? ' on' : ''}`;
  }

  function setBrowserState(st) {
    browser.open = Boolean(st.open);
    browser.url = st.url || '';
    browser.title = st.title || '';
    $('#bEmpty').hidden = browser.open;
    $('#bFrame').hidden = !browser.open;
    if (document.activeElement !== $('#bUrl')) $('#bUrl').value = browser.open ? browser.url : '';
    $('#bView').title = browser.title;
    $('#browserDot').className = `live-dot${browser.driving.size ? ' busy' : browser.open ? ' on' : ''}`;
  }

  function onFrame(f) {
    browser.frameW = f.w || 1280;
    browser.frameH = f.h || 800;
    const img = $('#bFrame');
    img.src = `data:image/jpeg;base64,${f.data}`;
    if (!browser.open) setBrowserState({ open: true, url: browser.url, title: browser.title });
  }

  // Sent strictly in order, so a click lands before the typing that follows it.
  let inputChain = Promise.resolve();
  function browserInput(body) {
    inputChain = inputChain.then(() => api('/api/browser/input', { method: 'POST', body })).catch((e) => toast(e.message));
    return inputChain;
  }

  function framePoint(e) {
    const img = $('#bFrame');
    const r = img.getBoundingClientRect();
    const scale = Math.min(r.width / browser.frameW, r.height / browser.frameH);
    const w = browser.frameW * scale;
    const h = browser.frameH * scale;
    const x = (e.clientX - r.left - (r.width - w) / 2) / scale;
    const y = (e.clientY - r.top - (r.height - h) / 2) / scale;
    if (x < 0 || y < 0 || x > browser.frameW || y > browser.frameH) return null;
    return { x: Math.round(x), y: Math.round(y) };
  }

  const SPECIAL_KEYS = new Set(['Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
  function flushTyped() {
    clearTimeout(browser.typeTimer);
    if (!browser.typed) return;
    const text = browser.typed;
    browser.typed = '';
    browserInput({ kind: 'text', text });
  }

  function wireBrowser() {
    $('#tabBrowser').onclick = () => showTab('browser');
    $('#tabPictures').onclick = () => showTab('pictures');
    $('#picturesFolder').onclick = openPicturesFolder;
    const picsSearch = $('#picturesSearch');
    picsSearch.addEventListener('input', () => {
      state.pictures.query = picsSearch.value;
      clearTimeout(state.pictures.searchTimer);
      state.pictures.searchTimer = setTimeout(() => { loadPictures(); }, 180);
    });
    picsSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && picsSearch.value) {
        e.preventDefault();
        e.stopPropagation();
        picsSearch.value = '';
        state.pictures.query = '';
        clearTimeout(state.pictures.searchTimer);
        loadPictures();
      }
    });
    const favFilter = $('#picturesFavFilter');
    favFilter.onclick = () => {
      state.pictures.favoritesOnly = !state.pictures.favoritesOnly;
      favFilter.setAttribute('aria-pressed', String(state.pictures.favoritesOnly));
      loadPictures();
    };
    const lightbox = $('#lightboxModal');
    lightbox.addEventListener('click', (e) => { if (e.target === lightbox) lightbox.close(); });
    $('#lightboxClose').onclick = () => lightbox.close();
    $('#lightboxPrev').onclick = () => showGalleryPicture(lightboxState.index - 1);
    $('#lightboxNext').onclick = () => showGalleryPicture(lightboxState.index + 1);
    $('#lightboxFav').onclick = () => { if (lightboxState.picture) togglePictureFavorite(lightboxState.picture); };
    $('#lightboxSave').onclick = savePictureCopy;
    $('#lightboxOpen').onclick = () => { const p = lightboxState.picture; if (!p) return; lightbox.close(); openPicture(p); };
    // On the window, not just the dialog: a hidden arrow drops focus, and the keys must still work.
    document.addEventListener('keydown', (e) => {
      if (!lightbox.open || !lightboxState.picture || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); showGalleryPicture(lightboxState.index - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); showGalleryPicture(lightboxState.index + 1); }
    });
    lightbox.addEventListener('close', () => {
      const img = $('#lightboxImg');
      const src = img.getAttribute('src') || '';
      img.removeAttribute('src');
      img.alt = 'Picture preview';
      lightboxSeq += 1;
      lightboxState.picture = null;
      lightboxState.index = -1;
      lightboxState.list = [];
      lightbox.classList.remove('gallery');
      $('#lightboxBar').hidden = true;
      // A gallery picture kept alive while it was open is not in the map any more: free it now.
      if (src.startsWith('blob:') && ![...state.pictures.urls.values()].includes(src)) {
        try { URL.revokeObjectURL(src); } catch { /* already gone */ }
      }
    });
    const brainOpen = (open) => {
      $('#brainPop').hidden = !open;
      $('#brainBtn').setAttribute('aria-expanded', String(open));
    };
    $('#brainBtn').onclick = (e) => { e.stopPropagation(); brainOpen($('#brainPop').hidden); };
    $('#brainPop').addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => brainOpen(false));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#brainPop').hidden) {
        e.ultronHandled = true; // closing the popover is all this Esc does
        brainOpen(false);
      }
    });
    $('#tabUltron').onclick = () => showTab('ultron');
    $('#bBack').onclick = () => browserInput({ kind: 'back' });
    $('#bFwd').onclick = () => browserInput({ kind: 'forward' });
    $('#bReload').onclick = () => browserInput({ kind: 'reload' });
    $('#bUrlForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const url = $('#bUrl').value.trim();
      if (url) { browserInput({ kind: 'navigate', url }); $('#bView').focus(); }
    });
    const view = $('#bView');
    view.addEventListener('mousedown', (e) => {
      if (!browser.open) return;
      const pt = framePoint(e);
      if (!pt) return;
      e.preventDefault();
      view.focus();
      flushTyped();
      browserInput({ kind: 'click', ...pt, button: e.button === 2 ? 'right' : 'left' });
    });
    view.addEventListener('contextmenu', (e) => e.preventDefault());
    let wheelAcc = { dx: 0, dy: 0 };
    let wheelTimer = null;
    view.addEventListener('wheel', (e) => {
      if (!browser.open) return;
      e.preventDefault();
      wheelAcc.dx += e.deltaX;
      wheelAcc.dy += e.deltaY;
      if (!wheelTimer) wheelTimer = setTimeout(() => { browserInput({ kind: 'wheel', ...wheelAcc }); wheelAcc = { dx: 0, dy: 0 }; wheelTimer = null; }, 80);
    }, { passive: false });
    view.addEventListener('keydown', (e) => {
      if (!browser.open || e.isComposing) return;
      const mods = [e.ctrlKey && 'Control', e.metaKey && 'Meta', e.altKey && 'Alt'].filter(Boolean);
      if (mods.length && e.key.length === 1) {
        e.preventDefault();
        flushTyped();
        browserInput({ kind: 'key', key: `${mods.join('+')}+${e.key}` });
      } else if (e.key.length === 1) {
        e.preventDefault();
        browser.typed += e.key;
        clearTimeout(browser.typeTimer);
        browser.typeTimer = setTimeout(flushTyped, 90);
      } else if (SPECIAL_KEYS.has(e.key)) {
        e.preventDefault();
        flushTyped();
        browserInput({ kind: 'key', key: e.shiftKey && e.key === 'Tab' ? 'Shift+Tab' : e.key });
      }
    });
  }

  async function connectLive() {
    if (state.rebooting) return; // this window reloads once the core is back
    try {
      const res = await fetch('/api/live', { headers: { 'X-Ultron-Token': TOKEN } });
      if (res.status === 401) { // a different launch token: the core restarted, so this page is stale
        coreRestarted();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          if (!line.trim()) continue;
          let ev;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === 'hello') { setBrowserState(ev.browser || {}); if (state.away) catchUp(); }
          else if (ev.type === 'browser') setBrowserState(ev);
          else if (ev.type === 'frame') onFrame(ev);
          else if (ev.type === 'computer') { if (!LOOK_ONLY.has(ev.action)) showControls(); }
          else if (ev.type === 'notify') showNote(ev);
          else if (ev.type === 'task') onTaskEvent(ev);
          else if (ev.type === 'inbox') refreshState();
          else if (ev.type === 'watcher' || ev.type === 'followup') onRunEvent(ev);
          else if (ev.type === 'hack') onHackEvent(ev);
          else if (ev.type === 'improve') improveEvent(ev, { live: true });
          else if (ev.type === 'mind') onMindTouch(ev);
          else if (ev.type === 'turn') onTurnEvent(ev);
          else if (ev.type === 'confirm') onConfirmEvent(ev);
          else if (ev.type === 'confirm_result') onConfirmResult(ev);
        }
      }
    } catch {
      /* the core restarted or went away; try again shortly */
    }
    setTimeout(connectLive, 2000);
  }

  // ---------------- settings ----------------
  async function saveSetting(patch, msg = 'Saved') {
    try {
      state.data.settings = await api('/api/settings', { method: 'POST', body: patch });
      applySettings();
      renderStatus();
      $('#settingsSaved').textContent = msg;
      setTimeout(() => { $('#settingsSaved').textContent = ''; }, 1800);
      return true;
    } catch (e) {
      toast(e.message);
      return false;
    }
  }

  function openSettings() {
    if (!state.data) return toast('Still connecting to the core. One moment.');
    const s = state.data.settings;
    const ms = $('#setModel');
    const es = $('#setEffort');
    fillBrainOptions(ms);
    if (!es.options.length) for (const e of state.data.efforts) es.append(h('option', { value: e }, e));
    ms.value = brainValue(s);
    es.value = s.effort;
    es.disabled = s.brain !== 'pinned';
    $('#modelNote').textContent = brainNote(s);
    $('#setScreenDetail').value = s.screenDetail || 'medium';
    $('#setGuard').checked = s.guard;
    applyHack(s); // the HACK MODE mirror and the guard row it overrides
    $('#setLocalTools').checked = s.localTools !== false;
    renderLocalAbout(s);
    $('#setImproveReview').checked = s.improveReview === true;
    loadImprove();
    $('#setVoice').checked = s.voiceReplies;
    $('#setAddress').value = s.address;
    $('#setTheme').value = s.theme;
    $('#setWorkDir').value = s.workDir;
    $('#setBoot').value = bootPref();
    $('#setEffects').value = savedEffects();
    $('#setDigests').value = s.digests || 'auto';
    $('#setBudget').value = s.dailyBudgetUsd || 0;
    $('#setSaver').value = s.saverAfterUsd || 0;
    $('#localTestResult').textContent = '';
    loadLocal();
    renderSkills();
    renderDoctor();
    api('/api/autostart').then((r) => {
      $('#autostartRow').hidden = !r.supported;
      $('#setAutostart').checked = r.on;
    }).catch(() => { $('#autostartRow').hidden = true; });
    $('#apiKey').value = '';
    $('#apiKey').placeholder = s.hasApiKey ? 'A key is saved (hidden)' : 'sk-ant-…';
    $('#aboutLine').textContent = `ULTRON v${state.data.version} · data: ${state.data.dataDir}`;
    $('#settingsModal').showModal();
    checkAuth();
  }

  function pollSignIn() {
    let tries = 0;
    clearInterval(pollSignIn.timer);
    pollSignIn.timer = setInterval(async () => {
      tries += 1;
      await checkAuth();
      if (state.auth?.loggedIn || tries > 60) {
        clearInterval(pollSignIn.timer);
        if (state.auth?.loggedIn) toast('Signed in. Ultron is fully online.');
      }
    }, 3000);
  }

  // ---------------- wiring ----------------
  let applyPanels = () => {};
  function wire() {
    const app = $('#app');
    const setPanels = applyPanels = () => {
      app.classList.toggle('no-sidebar', localStorage.getItem('ultron.sidebar') === 'off');
      const hudOff = localStorage.getItem('ultron.hud') === 'off';
      app.classList.toggle('no-hud', hudOff);
      app.classList.toggle('hud-open', !hudOff && localStorage.getItem('ultron.hud') === 'on');
      $('#showSidebar').hidden = localStorage.getItem('ultron.sidebar') !== 'off';
      $('#toggleHud').setAttribute('aria-pressed', String(!hudOff));
    };
    const toggle = (key) => { localStorage.setItem(key, localStorage.getItem(key) === 'off' ? 'on' : 'off'); setPanels(); };
    setPanels();
    $('#collapseSidebar').onclick = () => toggle('ultron.sidebar');
    $('#showSidebar').onclick = () => toggle('ultron.sidebar');
    $('#toggleHud').onclick = () => toggle('ultron.hud');
    // Minimize strip: the top-bar button, the strip's own controls and its keyboard key.
    $('#miniBtn').onclick = toggleMini;
    $('#miniRestore').onclick = exitMini;
    $('#miniForm').addEventListener('submit', (e) => { e.preventDefault(); miniSubmit(); });
    $('#miniInput').addEventListener('input', updateMiniComposer);
    $('#miniMic').onclick = toggleMic;
    $('#miniAllow').onclick = () => answerMiniConfirm(true);
    $('#miniDeny').onclick = () => answerMiniConfirm(false);
    $('#miniTuck').onclick = miniToggleAnswer;
    $('#toggleVoice').onclick = () => {
      if (!state.data) return;
      saveSetting({ voiceReplies: !state.data.settings.voiceReplies }).then(() => toast(state.data.settings.voiceReplies ? 'Ultron will read replies aloud' : 'Voice replies off'));
    };
    $('#hackBtn').onclick = () => setHackMode(state.data?.settings.hackMode !== true);
    $('#newChat').onclick = newChat;
    $('#usageChip').onclick = (e) => {
      e.stopPropagation();
      const pop = $('#usagePop');
      pop.hidden = !pop.hidden;
      $('#usageChip').setAttribute('aria-expanded', String(!pop.hidden));
      if (!pop.hidden) renderUsagePop();
    };
    document.addEventListener('click', (e) => { if (!e.target.closest('.usage-wrap')) $('#usagePop').hidden = true; });
    const search = $('#chatSearch');
    search.oninput = () => runChatSearch();
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); clearChatSearch(); }
      else if (e.key === 'Enter' && search.value.trim()) {
        e.preventDefault();
        const first = $('#chatList .search-hit');
        if (first) first.click(); // already found: open the first matching message at once
        else runChatSearch({ immediate: true, openFirst: true }); // found on the way: open it when it lands
      }
    });
    $('#chatSearchClear').onclick = () => clearChatSearch();
    $('#shortcutsBtn').onclick = openShortcuts;
    $('#exportChatBtn').onclick = exportChat;
    $('#downloadChatBtn').onclick = downloadChat;
    $('#jumpLatest').onclick = jumpToLatest;
    const shortcutsModal = $('#shortcutsModal');
    shortcutsModal.addEventListener('click', (e) => { if (e.target === shortcutsModal) shortcutsModal.close(); });
    const threadEl = $('#thread');
    let jumpRaf = 0;
    threadEl.addEventListener('scroll', () => {
      if (jumpRaf) return;
      jumpRaf = requestAnimationFrame(() => { jumpRaf = 0; updateJumpLatest(); });
    }, { passive: true });
    $('#openSettings').onclick = openSettings;
    $('#bannerSignIn').onclick = openSettings;
    $('#modelSelect').onchange = (e) => {
      const v = e.target.value;
      if (v === 'local' && state.data?.settings.brain !== 'local') {
        e.target.value = brainValue(state.data.settings); // the switch waits for the scan
        openLocalScan();
        return;
      }
      saveSetting(brainPatch(v)).then(() => toast(v === 'auto' ? 'Brain: Auto' : v === 'local' ? 'Brain: Local (Ollama)' : `Brain: ${modelLabel(v)}`));
    };
    $('#effortSelect').onchange = (e) => saveSetting({ effort: e.target.value });

    const input = $('#input');
    input.addEventListener('input', autoSize);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendFromComposer(); }
    });
    input.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) { e.preventDefault(); addFiles(files); }
    });
    $('#composer').addEventListener('submit', (e) => { e.preventDefault(); sendFromComposer(); });
    $('#improveBtn').onclick = toggleImprove;
    $('#attachBtn').onclick = () => $('#fileInput').click();
    $('#fileInput').onchange = (e) => { addFiles([...e.target.files]); e.target.value = ''; };
    $('#screenBtn').onclick = () => {
      const t = input.value.trim();
      send(t ? `${t}\n\n(Look at my screen first.)` : SCREEN_ASK);
    };
    $('#micBtn').onclick = toggleMic;

    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragDepth += 1; $('#dropHint').hidden = false; } });
    window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropHint').hidden = true; });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; $('#dropHint').hidden = true; if (e.dataTransfer?.files?.length) addFiles([...e.dataTransfer.files]); });

    document.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      // The picture preview is a dialog too: Esc closes it natively and must not stop a reply,
      // and shortcuts stay behind it.
      const dialogOpen = $('#settingsModal').open || $('#shortcutsModal').open || Boolean($('#lightboxModal')?.open) || Boolean($('#localModal')?.open);
      if (e.key === 'Escape' && !e.ultronHandled && $('#brainPop').hidden && state.chatId && state.busy.has(state.chatId) && !dialogOpen) { e.preventDefault(); stopTurn(); }
      // Minimize/restore the top strip from anywhere in the window (even while the Mind is open).
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') { e.preventDefault(); toggleMini(); return; }
      if (dialogOpen || mind?.isOpen) return;
      const typing = e.target.closest?.('input, textarea, select, [contenteditable="true"]') || e.target.id === 'bView';
      if (!typing && !mod && !e.altKey && (e.key === '?' || (e.key === '/' && e.shiftKey))) { e.preventDefault(); openShortcuts(); return; }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (localStorage.getItem('ultron.sidebar') === 'off') toggle('ultron.sidebar');
        const box = $('#chatSearch');
        box.focus();
        box.select();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); exportChat(); return; }
      if (mod && e.key === 'End') { e.preventDefault(); jumpToLatest(); return; }
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); newChat(); }
      if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); toggle('ultron.sidebar'); }
      if (mod && e.key.toLowerCase() === 'j') { e.preventDefault(); toggle('ultron.hud'); }
      if (mod && e.key === ',') { e.preventDefault(); openSettings(); }
      if (mod && e.key === '/') { e.preventDefault(); input.focus(); }
    });

    // HUD
    $('#sandboxStart').onclick = async () => {
      $('#sandboxStart').disabled = true;
      toast('Starting the sandbox (about a minute)…', 5000);
      try { state.data.sandbox = await api('/api/sandbox/start', { method: 'POST', body: {} }); renderHud(); toast('Sandbox is up.'); } catch (e) { toast(e.message, 6000); }
      $('#sandboxStart').disabled = false;
    };
    $('#sandboxStop').onclick = async () => {
      try { state.data.sandbox = await api('/api/sandbox/stop', { method: 'POST', body: {} }); renderHud(); toast('Sandbox closed and wiped.'); } catch (e) { toast(e.message); }
    };
    $('#memoryForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fact = e.target.fact.value.trim();
      if (!fact) return;
      state.data.memory = await api('/api/memory/remember', { method: 'POST', body: { fact } });
      e.target.fact.value = '';
      renderHud();
    });

    // settings
    $('#setModel').onchange = (e) => {
      const v = e.target.value;
      if (v === 'local' && state.data?.settings.brain !== 'local') {
        e.target.value = brainValue(state.data.settings); // the switch waits for the scan
        openLocalScan();
        return;
      }
      saveSetting(brainPatch(v)).then(() => {
        $('#modelNote').textContent = brainNote(state.data.settings);
        $('#setEffort').disabled = state.data.settings.brain !== 'pinned';
      });
    };
    $('#setEffort').onchange = (e) => saveSetting({ effort: e.target.value });
    $('#setGuard').onchange = (e) => saveSetting({ guard: e.target.checked }, e.target.checked ? 'Safety check on' : 'Safety check off: Ultron will run everything without asking');
    $('#setHack').onchange = (e) => setHackMode(e.target.checked);
    $('#setScreenDetail').onchange = (e) => saveSetting({ screenDetail: e.target.value }, `Screen detail: ${(e.target.selectedOptions[0]?.textContent || e.target.value).split(' · ')[0]}`)
      .then(() => { $('#setScreenDetail').value = state.data.settings.screenDetail || 'medium'; });
    $('#setLocalTools').onchange = (e) => saveSetting({ localTools: e.target.checked }, e.target.checked ? 'The local brain can use tools' : 'The local brain only talks now')
      .then(() => { renderLocalAbout(state.data.settings); $('#setLocalTools').checked = state.data.settings.localTools !== false; });
    $('#setImproveReview').onchange = (e) => saveSetting({ improveReview: e.target.checked }, e.target.checked ? 'Upgrades wait for your review' : 'Upgrades that pass every check go live by themselves')
      .then(() => { $('#setImproveReview').checked = state.data.settings.improveReview === true; });
    $('#setBoot').onchange = (e) => {
      localStorage.setItem('ultron.boot', e.target.value);
      $('#settingsSaved').textContent = { full: 'Start-up: full sequence', short: 'Start-up: quick status', off: 'Start-up: no sequence' }[e.target.value];
    };
    $('#setVoice').onchange = (e) => saveSetting({ voiceReplies: e.target.checked });
    $('#setWake').onchange = (e) => setWake(e.target.checked);
    $('#wakeChip').onclick = () => { setWake(false); toast('Wake word off'); };
    if (localStorage.getItem('ultron.wake') === 'on') setWake(true);
    $('#setTheme').onchange = (e) => saveSetting({ theme: e.target.value });
    $('#setAddress').onchange = (e) => saveSetting({ address: e.target.value });
    $('#setWorkDir').onchange = (e) => saveSetting({ workDir: e.target.value });
    $('#setAutostart').onchange = async (e) => {
      try {
        const r = await api('/api/autostart', { method: 'POST', body: { on: e.target.checked } });
        e.target.checked = r.on;
        $('#settingsSaved').textContent = r.on ? 'Ultron will start with Windows' : 'Ultron will not start with Windows';
      } catch (err) {
        e.target.checked = !e.target.checked;
        toast(err.message);
      }
    };
    $('#setEffects').onchange = (e) => {
      localStorage.setItem('ultron.effects', e.target.value);
      window.UltronBrain?.setEffects(e.target.value);
      $('#settingsSaved').textContent = { full: 'Effects: full', calm: 'Effects: calm', off: 'Effects: off' }[e.target.value];
    };
    $('#setDigests').onchange = (e) => saveSetting({ digests: e.target.value }, { auto: 'Digests: local brain, then Haiku', local: 'Digests: local brain only', off: 'Digests: off' }[e.target.value]);
    $('#freshGo').onclick = () => freshStart();
    $('#freshNotNow').onclick = () => {
      const no = freshNo();
      if (state.chatId) no.add(state.chatId);
      session.set('ultron.freshNo', JSON.stringify([...no]));
      $('#freshBanner').hidden = true;
    };
    $('#localModel').onchange = (e) => saveSetting({ localModel: e.target.value }, e.target.value ? `Local brain: ${e.target.value}` : 'No local model chosen').then(loadLocal);
    $('#localRefresh').onclick = () => loadLocal();
    $('#localScanModel').onchange = () => renderScanInstall();
    $('#localScanRefresh').onclick = () => refreshLocalScan(true);
    $('#localScanCancel').onclick = () => $('#localModal').close();
    $('#localModalClose').onclick = () => $('#localModal').close();
    $('#localModal').addEventListener('close', () => { clearTimeout(localScanTimer); localScanTimer = null; localScanSeq += 1; });
    $('#localModal').addEventListener('click', (e) => { if (e.target === $('#localModal')) $('#localModal').close(); });
    $('#localScanInstall').onclick = async () => {
      const model = $('#localScanModel').value;
      if (!model) return;
      $('#localScanInstall').disabled = true;
      localScanAfter = 0;
      try {
        const r = await api('/api/local/pull', { method: 'POST', body: { model } });
        if (localScan) localScan.pulling = r.pulling;
      } catch (err) {
        $('#localScanInstallStatus').textContent = err.message;
      }
      renderScanInstall();
    };
    $('#localScanGo').onclick = async () => {
      const model = $('#localScanModel').value;
      if (!localScan || !(localScan.models || []).some((m) => m.name === model)) return;
      $('#localScanGo').disabled = true;
      const ok = await saveSetting({ brain: 'local', localModel: model }, `Brain: Local (${model})`);
      if (!ok) { $('#localScanGo').disabled = false; return; }
      $('#localModal').close();
      toast(`Brain: Local (${model})`);
      if ($('#settingsModal').open) {
        $('#setModel').value = brainValue(state.data.settings);
        $('#modelNote').textContent = brainNote(state.data.settings);
        $('#setEffort').disabled = state.data.settings.brain !== 'pinned';
        loadLocal(true);
      }
    };
    $('#localInstall').onclick = async () => {
      const model = $('#localModel').value;
      $('#localInstall').disabled = true;
      try {
        await api('/api/local/pull', { method: 'POST', body: { model } });
      } catch (err) {
        $('#localInstallStatus').textContent = err.message;
      }
      loadLocal();
    };
    $('#localTest').onclick = async () => {
      const btn = $('#localTest');
      const out = $('#localTestResult');
      btn.disabled = true;
      out.textContent = 'Asking the local brain… (the first answer can take a minute while the model loads)';
      try {
        const r = await api('/api/local/test', { method: 'POST', body: { model: $('#localModel').value } });
        out.textContent = `"${r.text}"${r.tokensPerSec ? ` · ${r.tokensPerSec} tokens a second` : ''}`;
      } catch (err) {
        out.textContent = err.message;
      }
      btn.disabled = false;
    };
    $('#setSaver').onchange = (e) => {
      const v = Math.max(0, Math.round((Number(e.target.value) || 0) * 100) / 100);
      e.target.value = v;
      saveSetting({ saverAfterUsd: v }, v ? `On Haiku after $${v.toFixed(2)} a day` : 'Saver off');
    };
    $('#setBudget').onchange = (e) => {
      const v = Math.max(0, Math.round((Number(e.target.value) || 0) * 100) / 100);
      e.target.value = v;
      saveSetting({ dailyBudgetUsd: v }, v ? `Daily limit: $${v.toFixed(2)}` : 'No daily limit').then(renderUsageToday);
    };
    $('#saveKey').onclick = async () => {
      const key = $('#apiKey').value.trim();
      if (!key) return toast('Paste a key first');
      if (await saveSetting({ apiKey: key }, 'Key saved')) { $('#apiKey').value = ''; $('#apiKey').placeholder = 'A key is saved (hidden)'; checkAuth(); }
      return undefined;
    };
    $('#clearKey').onclick = async () => { if (await saveSetting({ apiKey: '' }, 'Key removed')) { $('#apiKey').placeholder = 'sk-ant-…'; checkAuth(); } };
    $('#doctorRun').onclick = async () => {
      const btn = $('#doctorRun');
      btn.disabled = true;
      btn.textContent = 'Checking…';
      try {
        const checks = await runDoctor(true);
        if (!checks.some((c) => c.status === 'fail')) $('#doctorBanner').hidden = true;
      } catch (e) {
        toast(e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Run full check';
      }
    };
    $('#doctorCopy').onclick = () => copyText2(doctor.report).then(() => toast('Report copied: paste it to Claude'));
    $('#doctorOpen').onclick = () => {
      openSettings();
      $('#doctorSection').scrollIntoView({ block: 'start' });
    };
    $('#doctorDismiss').onclick = () => { $('#doctorBanner').hidden = true; };
    $('#consoleSignIn').onclick = async () => {
      try {
        await api('/api/login', { method: 'POST', body: {} });
        toast('A sign-in window opened. Approve in your browser.', 6000);
        pollSignIn();
      } catch (e) { toast(e.message, 5000); }
    };
    $$('[data-folder]').forEach((b) => { b.onclick = () => api('/api/open-folder', { method: 'POST', body: { which: b.dataset.folder } }).catch((e) => toast(e.message)); });
    $('#shutdown').onclick = async () => {
      if (!window.confirm('Shut down Ultron? Start it again with the ULTRON shortcut.')) return;
      try { await api('/api/shutdown', { method: 'POST', body: {} }); } catch { /* it is going down */ }
      document.body.replaceChildren(h('div', { class: 'welcome' }, h('h2', {}, 'ULTRON is offline.'), h('p', { class: 'sub' }, 'Start it again from the ULTRON shortcut.')));
    };
  }

  // ---------------- systems check ----------------
  const CHECK_MARK = { ok: '[OK]', fail: '[!!]', warn: '[ ?]', info: '[--]' };
  const doctor = { checks: [], report: '', ranAt: 0 };

  // What only this window can see: microphone permission, speech recognition, voice.
  async function windowChecks() {
    let mic = { id: 'mic', label: 'Microphone', status: 'info', detail: 'Ultron asks the first time you use the mic or the wake word' };
    try {
      const p = await navigator.permissions.query({ name: 'microphone' });
      if (p.state === 'granted') mic = { ...mic, status: 'ok', detail: 'Allowed' };
      else if (p.state === 'denied') mic = { ...mic, status: 'warn', detail: 'Blocked for this window', fix: "Allow the microphone in Edge's site permissions for Ultron, then reload" };
    } catch { /* no permission query here: keep the note */ }
    const speech = SpeechRec()
      ? { id: 'speech', label: 'Speech recognition', status: 'ok', detail: 'Available (needs internet)' }
      : { id: 'speech', label: 'Speech recognition', status: 'warn', detail: 'Not available in this window', fix: 'Open Ultron in Microsoft Edge' };
    let voice = { id: 'voice', label: 'Voice', status: 'warn', detail: 'No voice output in this window' };
    if (window.speechSynthesis) {
      if (!speechSynthesis.getVoices().length) {
        await new Promise((r) => {
          const t = setTimeout(r, 1500);
          speechSynthesis.addEventListener?.('voiceschanged', () => { clearTimeout(t); r(); }, { once: true });
        });
      }
      const v = pickVoice();
      voice = v
        ? { ...voice, status: 'ok', detail: `Using ${v.name}` }
        : { ...voice, detail: 'No English voice installed', fix: 'Windows Settings > Time & language > Speech > Add voices' };
    }
    return [mic, speech, voice];
  }

  async function runDoctor(full) {
    const [core, mine] = await Promise.all([api('/api/doctor', { method: 'POST', body: { full } }), windowChecks()]);
    doctor.checks = [...core.checks, ...mine];
    doctor.report = [core.report, ...mine.map((c) => `${CHECK_MARK[c.status]} ${c.label}: ${c.detail}${c.fix ? ` Fix: ${c.fix}` : ''}`)].join('\n');
    doctor.ranAt = core.ranAt || Date.now();
    renderDoctor();
    return doctor.checks;
  }

  function renderDoctor() {
    const list = $('#doctorList');
    list.replaceChildren(...doctor.checks.map((c) => {
      let action = null;
      if (c.action === 'signin') action = h('button', { type: 'button', class: 'btn', onclick: () => $('#consoleSignIn').click() }, 'Sign in');
      if (c.action === 'autostart') {
        action = h('button', { type: 'button', class: 'btn', onclick: async () => {
          try {
            await api('/api/autostart', { method: 'POST', body: { on: true } });
            $('#setAutostart').checked = true;
            await runDoctor(false);
          } catch (e) { toast(e.message); }
        } }, 'Turn on');
      }
      return h('li', { class: `check ${c.status}` },
        h('span', { class: 'dot' }),
        h('div', {}, h('strong', {}, c.label), ' ', h('span', { class: 'detail' }, c.detail), c.fix ? h('small', {}, `Fix: ${c.fix}`) : null),
        action);
    }));
    $('#doctorCopy').disabled = !doctor.report;
    $('#doctorWhen').textContent = doctor.ranAt ? `Checked ${new Date(doctor.ranAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : '';
  }

  async function copyText2(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = h('textarea', { class: 'offscreen' });
      ta.value = text;
      document.body.append(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
  }

  // Effects as sir set them; until then Full, or Calm when Windows is set to show fewer animations.
  function savedEffects() {
    let v = null;
    try { v = localStorage.getItem('ultron.effects'); } catch { /* storage off */ }
    return v || (reducedMotion() ? 'calm' : 'full');
  }

  // On start: a quick, quiet check. A banner only if something is red.
  async function startupCheck() {
    try {
      const checks = await runDoctor(false);
      startupCheck.done = true;
      const bad = checks.filter((c) => c.status === 'fail').length;
      if (!bad) return;
      $('#doctorBannerText').textContent = `Systems check: ${bad} thing${bad === 1 ? ' needs' : 's need'} attention.`;
      $('#doctorBanner').hidden = false;
    } catch { /* the core is starting or gone; the status line already says so */ }
  }

  // ---------------- boot sequence ----------------
  // localStorage 'ultron.boot': full | short | off (Settings > You).
  function bootPref() {
    let v = null;
    try { v = localStorage.getItem('ultron.boot'); } catch { /* storage off */ }
    return v === 'short' || v === 'off' ? v : 'full';
  }
  const reducedMotion = () => Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const bootRun = { active: false, timers: [], finish: null, closed: null, started: 0 };
  const bootLater = (fn, ms) => { bootRun.timers.push(setTimeout(fn, ms)); };

  // What the core says about this PC: the /api/boot facts, {} when it can't say in time
  // (or is too old to know the route), { offline: true } when nothing answers.
  async function bootFacts() {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    // The core may take up to about 1.8 s to finish reading this PC's specs before it answers.
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 3200) : null;
    try {
      const res = await fetch('/api/boot', { headers: { 'X-Ultron-Token': TOKEN }, signal: ctrl?.signal, cache: 'no-store' });
      if (res.status === 401) return { offline: true }; // a stale page: connectLive reloads it
      if (!res.ok) return pingFacts();
      return (await res.json()) || {};
    } catch (e) {
      return e && e.name === 'AbortError' ? pingFacts() : { offline: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // The core is there but slow (or too old for /api/boot): at least the version, from /api/ping.
  async function pingFacts() {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 400) : null;
    try {
      const r = await (await fetch('/api/ping', { signal: ctrl?.signal, cache: 'no-store' })).json();
      return r && r.version ? { version: r.version } : {};
    } catch {
      return {};
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function bootLine(line) {
    const t = ((performance.now() - bootRun.started) / 1000).toFixed(2);
    const x = h('span', { class: 'x' });
    const li = h('li', { class: `boot-line ${line.kind || 'sys'}` }, line.kind === 'say' ? null : h('span', { class: 't' }, `[${t.padStart(5, ' ')}]`), x);
    $('#bootLog').append(li);
    return x;
  }

  // The bar only moves forward during one boot: the first line is typed before the facts
  // arrive, and each typing pass counts against its own total.
  function bootBar(fraction) {
    const bar = $('#bootBar');
    bar.parentElement.classList.remove('busy');
    bootRun.bar = Math.max(bootRun.bar || 0, Math.max(0.06, Math.min(1, fraction)));
    bar.style.width = `${Math.round(bootRun.bar * 100)}%`;
  }

  // Lifts the overlay: a class for the fade, then [hidden] on a timer (no transitionend:
  // under reduced motion there may be no transition at all).
  function closeBoot() {
    if (!bootRun.active) return;
    bootRun.active = false;
    bootRun.timers.forEach(clearTimeout);
    bootRun.timers = [];
    window.removeEventListener('keydown', bootKey, true);
    const el = $('#boot');
    el.removeEventListener('click', closeBoot);
    el.classList.add('boot-done');
    setTimeout(() => { if (!state.rebooting) el.hidden = true; }, reducedMotion() ? 0 : 550);
    bootRun.finish?.();
    if (!$('#settingsModal').open) $('#input').focus();
  }

  function bootKey(e) {
    if (!bootRun.active || !['Escape', 'Enter', ' ', 'Spacebar'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    e.ultronHandled = true; // Esc here skips the boot; it must not also stop a reply
    closeBoot();
  }

  // Types the lines out over about `ms` milliseconds (all at once when ms is 0).
  function typeBoot(lines, ms) {
    const total = lines.reduce((n, l) => n + l.text.length, 0) || 1;
    if (!ms) {
      for (const l of lines) bootLine(l).textContent = l.text;
      bootBar(1);
      return Promise.resolve();
    }
    const STEP = 24; // ms per frame
    const perStep = Math.max(1, Math.ceil((total * STEP) / ms));
    const caret = h('span', { class: 'boot-caret' });
    let done = 0;
    return new Promise((resolve) => {
      let i = 0;
      let x = null;
      let pos = 0;
      const step = () => {
        if (!bootRun.active) return resolve();
        if (document.hidden) { // a background window's timers crawl: show the rest at once
          if (x) x.textContent = lines[i].text; else bootLine(lines[i]).textContent = lines[i].text;
          for (const l of lines.slice(i + 1)) bootLine(l).textContent = l.text;
          caret.remove();
          bootBar(1);
          return resolve();
        }
        if (!x) { x = bootLine(lines[i]); pos = 0; }
        const line = lines[i];
        pos = Math.min(line.text.length, pos + perStep);
        x.textContent = line.text.slice(0, pos);
        x.after(caret);
        bootBar((done + pos) / total);
        if (pos < line.text.length) return bootLater(step, STEP);
        done += line.text.length;
        i += 1;
        x = null;
        if (i >= lines.length) { caret.remove(); return resolve(); }
        return bootLater(step, line.kind === 'say' ? 200 : 50); // a beat between lines
      };
      step();
    });
  }

  // The start-up sequence. Runs first in init(), never waits for sign-in or the systems
  // check, and always ends, core or no core.
  async function runBoot() {
    const el = $('#boot');
    if (!el) return;
    const upgradedTo = session.take('ultron.upgraded');
    const upgradedFrom = session.take('ultron.upgradedFrom');
    const mode = upgradedTo ? 'short' : bootPref();
    const facts = bootFacts();
    facts.then((f) => noteUpgradeOutcome(f)); // shown even when the sequence is off or skipped
    bootRun.active = true;
    bootRun.started = performance.now();
    bootRun.bar = 0;
    bootRun.closed = new Promise((r) => { bootRun.finish = r; });
    if (mode === 'off') { closeBoot(); return; }

    el.hidden = false;
    el.classList.remove('boot-done', 'rebooting');
    el.addEventListener('click', closeBoot);
    window.addEventListener('keydown', bootKey, true);
    bootLater(closeBoot, 12000); // a hard stop, whatever happens below
    const instant = reducedMotion() || document.hidden;
    const Boot = window.UltronBoot;
    $('#bootSub').textContent = upgradedTo ? 'Restarted' : 'Initializing';
    $('#bootBar').parentElement.classList.add('busy');
    if (Boot) await typeBoot(Boot.INTRO, instant ? 0 : 450);

    const f = await facts;
    if (!bootRun.active) return;
    if (f.hackMode === true) el.classList.add('hack');
    let upgrade = null;
    if (upgradedTo) {
      const to = upgradedTo === '1' ? f.version : upgradedTo;
      if (to && (upgradedTo !== '1' || (upgradedFrom && upgradedFrom !== f.version))) upgrade = { from: upgradedFrom || '', to };
    }
    const lines = Boot
      ? Boot.lines(f, { mode, upgrade })
      : [{ text: f.offline ? "ULTRON interface loaded. The core isn't answering yet." : 'ULTRON online.', kind: 'sys' }];
    $('#bootSub').textContent = f.offline ? 'Core offline' : f.hackMode === true ? 'HACK MODE' : upgrade ? 'Upgraded' : 'Online';
    const say = lines.filter((l) => l.kind === 'say').pop();
    if (say) $('#bootSay').textContent = say.text;
    await typeBoot(lines, instant ? 0 : mode === 'full' ? 2800 : 1100);
    if (!bootRun.active) return;
    bootLater(closeBoot, instant ? (mode === 'full' ? 2200 : 1200) : mode === 'full' ? 900 : 600);
  }

  // The last self-upgrade's outcome, once: a toast after the boot, then the core is told.
  function noteUpgradeOutcome(f) {
    const last = f && f.improve && f.improve.last;
    if (!last || last.seen !== false) return;
    const v = last.version ? `v${last.version}` : 'the new version';
    const msg = {
      applied: `Self-upgrade done: now running ${v}, ${addr()}.`,
      'rolled-back': `The upgrade to ${v} didn't hold, so I rolled back${last.reason ? `: ${last.reason}` : '.'}`,
      failed: `The upgrade to ${v} failed${last.reason ? `: ${last.reason}` : '.'}`,
    }[last.status];
    if (!msg) return;
    (bootRun.closed || Promise.resolve()).then(() => toast(msg, 9000));
    api('/api/improve/seen', { method: 'POST', body: {} }).catch(() => { /* an older core: it asks again next time */ });
  }

  // ---------------- restart into a new version ----------------
  // The core is restarting (an upgrade or rollback went live, or the launch token changed):
  // cover the window, wait for /api/ping (no token: the new core has a new one), reload.
  function coreRestarted(version) {
    if (state.rebooting) return;
    state.rebooting = true;
    const from = state.data?.version || '';
    bootRun.active = false;
    bootRun.timers.forEach(clearTimeout);
    window.removeEventListener('keydown', bootKey, true);
    if ($('#settingsModal').open) $('#settingsModal').close(); // a dialog stays above everything, this screen too
    if ($('#shortcutsModal')?.open) $('#shortcutsModal').close();
    if (mind?.isOpen) mind.close();
    const el = $('#boot');
    el.removeEventListener('click', closeBoot);
    el.hidden = false;
    el.classList.remove('boot-done');
    el.classList.add('rebooting');
    el.classList.toggle('hack', state.data?.settings?.hackMode === true);
    $('#bootSub').textContent = 'Rebooting';
    $('#bootHint').textContent = 'This window reloads by itself.';
    $('#bootBar').style.width = '';
    $('#bootBar').parentElement.classList.add('busy');
    $('#bootLog').replaceChildren();
    bootRun.started = performance.now();
    const say = version ? `Rebooting into v${version}...` : 'ULTRON restarted. Reconnecting...';
    bootLine({ kind: 'say', text: '' }).textContent = say;
    $('#bootSay').textContent = say;
    const wait = bootLine({ kind: 'sys', text: '' });
    wait.textContent = 'Waiting for the core to come back.';

    const started = Date.now();
    let sawDown = false;
    const giveUp = (text) => {
      $('#bootBar').parentElement.classList.remove('busy');
      wait.textContent = text;
      wait.parentElement.className = 'boot-line warn';
      const reload = h('button', { type: 'button', class: 'btn primary' }, 'Reload');
      reload.addEventListener('click', () => location.reload());
      wait.after(reload);
      $('#bootHint').textContent = '';
    };
    // A refused key right after a reload that was meant to fix it: reloading again won't help.
    const lastReload = Number(session.get('ultron.reloadedAt')) || 0;
    if (!version && Date.now() - lastReload < 30000) {
      giveUp("This window's key to the core was refused again. Close it and start ULTRON from its shortcut.");
      return;
    }
    const poll = async () => {
      let ok = false;
      try {
        const res = await fetch('/api/ping', { cache: 'no-store' });
        const r = res.ok ? await res.json() : null;
        // Right after the restart signal the old core may still answer for a moment:
        // wait for the new version, or for any answer once the old one has gone down.
        ok = Boolean(r && r.app === 'ultron' && (!version || r.version === version || sawDown));
      } catch {
        sawDown = true;
      }
      if (ok) {
        session.set('ultron.upgraded', version || '1');
        if (from) session.set('ultron.upgradedFrom', from);
        session.set('ultron.reloadedAt', String(Date.now()));
        location.reload();
        return;
      }
      if (Date.now() - started < 120000) { setTimeout(poll, 1000); return; }
      giveUp("The core hasn't come back after two minutes. Start ULTRON again from its shortcut, then reload.");
    };
    setTimeout(poll, 1000);
  }

  async function init() {
    runBoot(); // first: the overlay is already painted by index.html
    const wasMini = session.get('ultron.mini') === '1';
    if (wasMini) setMiniUi(true); // reloaded in the strip: still no flash of the full window
    window.UltronBrain?.setEffects(savedEffects());
    wire();
    wireBrowser();
    setupMind();
    showTab(localStorage.getItem('ultron.tab') || 'ultron');
    connectLive();
    renderQuickActions();
    wireTilt();
    tick();
    setInterval(tick, 1000);
    await refreshState();
    if (wasMini && mini.on) {
      // A reload keeps the OS window at its old height: put the sheet back to the compact bar.
      try {
        await miniResize(MINI_COMPACT);
      } catch (e) {
        if (mini.on) miniStatus(e.message || 'Could not resize the top strip.', 'error');
      }
      updateMiniTuck();
    }
    checkAuth();
    startupCheck();
    (mini.on ? $('#miniInput') : $('#input')).focus();
    setInterval(() => (state.away ? catchUp() : refreshState()), 60000);
  }

  window.addEventListener('DOMContentLoaded', init);
})();
