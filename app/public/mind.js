// The Mind view: Ultron's brain with every chat, note, skill, project, task, watcher, question
// and trade as a real dot (from /api/mind). Hover reads a dot, click opens it, search lights the
// dots that match, a region's tag hides or shows it, and strands show what Ultron touches now.
// With a graphics card it is a space to move in: drag to turn it, scroll to zoom, arrow keys work
// too. Each dot is a little sphere lit by the core, and near ones are bigger and brighter.
// Only the faint backdrop (folds, rays, orbit, stage) is decoration; it is dimmer and never answers a hover.
(function () {
  'use strict';
  const B = window.UltronBrain;
  const S = window.UltronSpace;
  const GL = window.UltronGL;
  const TAU = Math.PI * 2;
  const KIND = { chat: 'Chat', exchange: 'Exchange', memory: 'Note', skill: 'Skill', project: 'Project', task: 'Task', watcher: 'Watcher', question: 'Question', trade: 'Trade' };
  const OPENS = new Set(['chat', 'exchange']);

  function hash(s) {
    let x = 2166136261;
    for (let i = 0; i < s.length; i += 1) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); }
    return x >>> 0;
  }
  const words = (s) => String(s || '').toLowerCase().match(/[a-z0-9$&][a-z0-9$&.'-]*/g) || [];
  const fmtDay = (at) => (at ? new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '');

  // Where every dot goes: regions around the core, chats as little constellations.
  function layout(graph, W, H, hidden) {
    const R = Math.max(120, Math.min(W * 0.27, H * 0.37));
    const cx = W * 0.43;
    const cy = H * 0.53;
    const regions = B.placeRegions(cx, cy, R, 0.8);
    const byRegion = new Map(regions.map((r) => [r.key, r]));
    const pos = new Map();
    const stars = new Map();
    const count = Object.fromEntries(regions.map((r) => [r.key, 0]));
    for (const n of graph.nodes) count[n.region] = (count[n.region] || 0) + 1;
    for (const reg of regions) reg.spread = Math.max(R * 0.12, Math.min(R * 0.3, R * 0.1 * Math.sqrt(Math.max(1, count[reg.key]) / 12)));
    const place = (n, spreadScale = 1) => {
      const reg = byRegion.get(n.region) || regions[0];
      const rnd = B.mulberry32(hash(n.id));
      return { x: reg.x + B.gauss(rnd) * reg.spread * 1.15 * spreadScale, y: reg.y + B.gauss(rnd) * reg.spread * 0.85 * spreadScale };
    };
    for (const n of graph.nodes) {
      if (n.kind === 'chat') { const p = place(n); stars.set(n.chatId, p); pos.set(n.id, p); }
    }
    const k = new Map();
    for (const n of graph.nodes) {
      if (n.kind === 'chat') continue;
      if (n.kind === 'exchange' && stars.has(n.chatId)) {
        const s = stars.get(n.chatId);
        const i = k.get(n.chatId) || 0;
        k.set(n.chatId, i + 1);
        const a = i * 2.39996 + (hash(n.chatId) % 628) / 100;
        const r = 5 + 2.4 * Math.sqrt(i);
        pos.set(n.id, { x: s.x + Math.cos(a) * r, y: s.y + Math.sin(a) * r * 0.85 });
      } else {
        pos.set(n.id, place(n, n.kind === 'skill' ? 1.25 : 1));
      }
    }
    const shown = graph.nodes.filter((n) => !hidden.has(n.region)).map((n) => ({ ...n, ...pos.get(n.id) }));
    return { cx, cy, R, regions, nodes: shown, byId: new Map(shown.map((n) => [n.id, n])) };
  }

  const radius = (n) => ({ chat: 2.1 + n.weight * 0.6, exchange: 0.9 + (n.weight - 1) * 0.8, memory: 1.7, skill: 1.9, project: 2.4, task: 2, watcher: 2, question: 2.3, trade: 1.4 + n.weight * 0.5 }[n.kind] || 1.5);
  const colorOf = (n, regions) => (regions.find((r) => r.key === n.region) || regions[0]).color;

  function paintStatic(ctx, L, graph, W, H) {
    const rnd = B.mulberry32(17);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    B.paintBackdrop(ctx, L.cx, L.cy, L.R, rnd, { rays: 700, longRays: 120, ring: true, dim: 0.7 });
    for (const reg of L.regions) {
      const hz = ctx.createRadialGradient(reg.x, reg.y, 0, reg.x, reg.y, reg.spread * 2.8);
      hz.addColorStop(0, B.rgba(reg.color, 0.11)); hz.addColorStop(1, B.rgba(reg.color, 0));
      ctx.fillStyle = hz; ctx.beginPath(); ctx.arc(reg.x, reg.y, reg.spread * 2.8, 0, TAU); ctx.fill();
    }
    // ambient dust: tiny, dim, not a dot of data (never hovered); it keeps the brain's shape when it is empty
    for (const reg of L.regions) {
      const pts = [];
      const sp = Math.max(reg.spread, L.R * 0.15);
      for (let i = 0; i < 42; i += 1) pts.push({ x: reg.x + B.gauss(rnd) * sp * 1.15, y: reg.y + B.gauss(rnd) * sp * 0.85 });
      ctx.lineWidth = 0.5;
      for (const p of pts) {
        let best = null; let bd = Infinity;
        for (const q of pts) { const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2; if (q !== p && d < bd) { bd = d; best = q; } }
        if (best && bd < (sp * 0.9) ** 2) { ctx.strokeStyle = B.rgba(reg.color, 0.13); ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(best.x, best.y); ctx.stroke(); }
        B.dot(ctx, p.x, p.y, 0.85, B.rgba(reg.color, 0.32));
      }
    }
    for (let i = 0; i < 260; i += 1) {
      const a = rnd() * TAU; const d = L.R * (0.2 + rnd() * 1.25);
      B.dot(ctx, L.cx + Math.cos(a) * d * 1.2, L.cy + Math.sin(a) * d * 0.8, 0.5, B.rgba('#ff9aa8', 0.08 + rnd() * 0.08));
    }
    // threads: chains inside each chat, notes to the chats they are about
    ctx.lineWidth = 0.7;
    for (const [a, b] of graph.links) {
      const p = L.byId.get(a); const q = L.byId.get(b);
      if (!p || !q) continue;
      const thread = p.kind === 'memory' || p.kind === 'task' || p.kind === 'watcher' || p.kind === 'question';
      ctx.strokeStyle = thread ? B.rgba('#ffd9de', 0.09) : B.rgba(colorOf(p, L.regions), 0.32);
      ctx.beginPath(); ctx.moveTo(p.x, p.y);
      if (thread) ctx.quadraticCurveTo((p.x + q.x) / 2 + (L.cx - (p.x + q.x) / 2) * 0.25, (p.y + q.y) / 2 + (L.cy - (p.y + q.y) / 2) * 0.25, q.x, q.y);
      else ctx.lineTo(q.x, q.y);
      ctx.stroke();
    }
    // spokes from the core to a few stars per region
    for (const reg of L.regions) {
      const mine = L.nodes.filter((n) => n.region === reg.key && n.kind !== 'exchange');
      for (let i = 0; i < Math.min(12, mine.length); i += 1) {
        const p = mine[Math.floor(rnd() * mine.length)];
        ctx.strokeStyle = B.rgba(reg.color, 0.06); ctx.lineWidth = 0.6;
        ctx.beginPath(); ctx.moveTo(L.cx, L.cy); ctx.quadraticCurveTo((L.cx + p.x) / 2 + (rnd() - 0.5) * 50, (L.cy + p.y) / 2 + (rnd() - 0.5) * 50, p.x, p.y); ctx.stroke();
      }
    }
    for (const n of L.nodes) {
      const c = colorOf(n, L.regions);
      const r = radius(n);
      if (n.kind === 'chat' || n.kind === 'project' || n.kind === 'question') {
        B.dot(ctx, n.x, n.y, r * 3.2, B.rgba(c, 0.16));
        B.dot(ctx, n.x, n.y, r, B.rgba('#ffffff', 0.9));
      } else {
        B.dot(ctx, n.x, n.y, r, B.rgba(c, n.kind === 'exchange' ? 0.75 : 0.9));
      }
    }
    B.paintCore(ctx, L.cx, L.cy, L.R * 0.8, { dim: 1 });
    ctx.globalCompositeOperation = 'source-over';
  }

  // Where every dot goes in space: regions around the core, each chat a small ball of its exchanges.
  function layout3(graph, hidden) {
    const regions = B.REGIONS.map((r, i) => ({ ...r, ...S.regionSpot(r, i, 1.02), spread: 0.12 }));
    const byRegion = new Map(regions.map((r) => [r.key, r]));
    const count = {};
    for (const n of graph.nodes) count[n.region] = (count[n.region] || 0) + 1;
    for (const r of regions) r.spread = S.clamp(0.085 * Math.sqrt(Math.max(1, count[r.key] || 0) / 10), 0.11, 0.25);
    const place = (n, by = 1) => {
      const r = byRegion.get(n.region) || regions[0];
      const rnd = B.mulberry32(hash(n.id));
      const g = () => S.clamp(B.gauss(rnd), -2.4, 2.4) * r.spread * by;
      return { x: r.x + g(), y: r.y + g(), z: r.z + g() };
    };
    const pos = new Map();
    const stars = new Map();
    const size = new Map();
    for (const n of graph.nodes) {
      if (n.kind === 'chat') { const at = place(n); stars.set(n.chatId, at); pos.set(n.id, at); }
      if (n.kind === 'exchange') size.set(n.chatId, (size.get(n.chatId) || 0) + 1);
    }
    const k = new Map();
    for (const n of graph.nodes) {
      if (n.kind === 'chat') continue;
      if (n.kind === 'exchange' && stars.has(n.chatId)) {
        const at = stars.get(n.chatId);
        const i = k.get(n.chatId) || 0;
        k.set(n.chatId, i + 1);
        const u = S.spiral(i, size.get(n.chatId));
        const r = 0.034 + 0.008 * Math.sqrt(size.get(n.chatId));
        pos.set(n.id, { x: at.x + u.x * r, y: at.y + u.y * r, z: at.z + u.z * r });
      } else {
        pos.set(n.id, place(n, n.kind === 'skill' ? 1.25 : 1));
      }
    }
    const nodes = graph.nodes.filter((n) => !hidden.has(n.region)).map((n) => ({ ...n, ...pos.get(n.id) }));
    return { regions, nodes, byId: new Map(nodes.map((n) => [n.id, n])) };
  }

  // What the graphics card draws: the dots and their threads, over a faint brain.
  function scene3(L, graph) {
    const back = B.sculpt({ seed: 17, sizes: {}, minDust: 0, shell: 5200, glow: 0.16, grain: 0.9, folds: 0.12, burst: 170, beads: 150, stars: 520, spokes: 0 }).parts;
    const orbs = []; const lines = [];
    const rgb = Object.fromEntries(L.regions.map((r) => [r.key, GL.color(r.color)]));
    const colorAt = (n) => rgb[n.region] || rgb.memory;
    for (const n of L.nodes) {
      const star = n.kind === 'chat' || n.kind === 'project' || n.kind === 'question';
      orbs.push(n.x, n.y, n.z, ...colorAt(n), radius(n) * (star ? 1.55 : 1.15), star ? 0.75 : n.kind === 'exchange' ? 0 : 0.28, (hash(n.id) % 1000) / 1000, star ? 0.35 : 0);
    }
    const rnd = B.mulberry32(17);
    const bent = (p, q, pull, c, a) => {
      const m = { x: ((p.x + q.x) / 2) * pull, y: ((p.y + q.y) / 2) * pull, z: ((p.z + q.z) / 2) * pull };
      let from = p;
      for (let i = 1; i <= 8; i += 1) {
        const t = i / 8; const u = 1 - t;
        const to = { x: u * u * p.x + 2 * u * t * m.x + t * t * q.x, y: u * u * p.y + 2 * u * t * m.y + t * t * q.y, z: u * u * p.z + 2 * u * t * m.z + t * t * q.z };
        lines.push(from.x, from.y, from.z, ...c, a, to.x, to.y, to.z, ...c, a);
        from = to;
      }
    };
    // chains inside each chat, notes to the chats they are about
    for (const [a, b] of graph.links) {
      const p = L.byId.get(a); const q = L.byId.get(b);
      if (!p || !q) continue;
      const c = colorAt(p);
      if (p.kind === 'memory' || p.kind === 'task' || p.kind === 'watcher' || p.kind === 'question') bent(p, q, 0.72, GL.color('#ffd9de'), 0.07);
      else lines.push(p.x, p.y, p.z, ...c, 0.34, q.x, q.y, q.z, ...c, 0.34);
    }
    // spokes from the core to a few stars per region
    const core = { x: 0, y: 0, z: 0 };
    for (const r of L.regions) {
      const mine = L.nodes.filter((n) => n.region === r.key && n.kind !== 'exchange');
      for (let i = 0; i < Math.min(10, mine.length); i += 1) bent(core, mine[Math.floor(rnd() * mine.length)], 1 + (rnd() - 0.5) * 0.5, rgb[r.key], 0.1);
    }
    const join = (x, y) => { const o = new Float32Array(x.length + y.length); o.set(x, 0); o.set(y, x.length); return o; };
    // the data first, so a search can light orbs by their place in the list
    return GL.scene({ dust: back.dust, orbs: join(orbs, back.orbs), lines: join(lines, back.lines) });
  }

  class Mind {
    constructor(deps) {
      this.deps = deps; // { api, openDot(node), send(text), systems(), state(), busy(), stop() }
      this.el = document.getElementById('mind');
      this.canvas = document.getElementById('mindCanvas');
      this.card = document.getElementById('mindCard');
      this.graph = null;
      this.L = null;
      this.hidden = new Set();
      this.query = '';
      this.matches = null;
      this.hover = null;
      this.strands = [];
      this.flash = new Map();
      this.paused = false;
      this.raf = 0;
      this.last = 0;
      this.stream = [];
      this.liveTurn = false;
      this.orbit = new S.Orbit({ yaw: 0.25, pitch: 0.26, spin: 0.075, minZoom: 0.7, maxZoom: 4.5 });
      this.scene = null;
      this.busyAt = -1e9; // when the pointer last moved over the dots
      this.run = 0; this.heat = 0; this.hear = 0; this.rage = 0; this.time = 17;
      this.wire();
    }

    // Real 3D, or the flat drawing when there is no graphics card.
    get deep() { return Boolean(this.scene); }

    get isOpen() { return !this.el.hidden; }

    wire() {
      const $ = (id) => document.getElementById(id);
      $('mindClose').onclick = () => this.close();
      $('mindChat').onclick = () => { this.close(); document.getElementById('input').focus(); };
      $('mindStop').onclick = () => { this.deps.stop(); $('mindStop').hidden = true; };
      $('mindPause').onclick = () => {
        this.paused = !this.paused;
        $('mindPause').setAttribute('aria-pressed', String(this.paused));
        $('mindPause').textContent = this.paused ? 'Resume' : 'Pause';
        this.draw(performance.now());
        this.kick();
      };
      $('mindSearch').addEventListener('input', () => this.search($('mindSearch').value));
      $('mindForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const t = $('mindInput').value.trim();
        if (!t) return;
        if (this.deps.send(t) !== false) $('mindInput').value = '';
      });
      // Dots win over the region tags drawn near them: a tag toggles only where no dot is close.
      const onDots = (e) => e.target === this.canvas || Boolean(e.target.closest?.('.mind-tag'));
      this.el.addEventListener('mousemove', (e) => {
        if (onDots(e)) this.onMove(e);
        else if (this.hover) this.clearHover();
      });
      this.el.addEventListener('mouseleave', () => this.clearHover());
      this.el.addEventListener('click', (e) => {
        if (!onDots(e) || this.turned?.()) return;
        const n = this.nodeAt(e);
        if (!n) return;
        e.preventDefault();
        e.stopPropagation();
        this.close();
        this.deps.openDot(n);
      }, true);
      this.wireSpace(onDots);
      window.addEventListener('resize', () => { if (this.isOpen) this.relayout(); });
      document.addEventListener('visibilitychange', () => this.kick());
      // Held still (paused, or Effects Off) it draws only when told to: HACK MODE turns it red all the same.
      new MutationObserver(() => { if (this.isOpen) this.kick(true); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-hack'] });
      GL.onChange(() => { this.scene?.destroy(); this.scene = null; this.strands = []; if (this.isOpen) this.relayout(); });
    }

    // Turning and zooming. A press that barely moves stays a click.
    wireSpace(onDots) {
      let from = null;
      let turned = false;
      this.canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !this.deep) return;
        from = { x: e.clientX, y: e.clientY, at: e.timeStamp };
        turned = false;
      });
      this.canvas.addEventListener('pointermove', (e) => {
        this.busyAt = performance.now();
        if (!from) return;
        const dx = e.clientX - from.x; const dy = e.clientY - from.y;
        if (!turned) {
          if (Math.hypot(dx, dy) < 5) return;
          turned = true;
          this.canvas.setPointerCapture?.(e.pointerId);
          this.orbit.grab();
          this.clearHover();
        }
        this.orbit.drag(dx, dy, this.view.R, (e.timeStamp - from.at) / 1000);
        from = { x: e.clientX, y: e.clientY, at: e.timeStamp };
        this.canvas.style.cursor = 'grabbing';
        this.kick(true);
      });
      const end = () => {
        if (from && turned) { this.orbit.drop(); this.canvas.style.cursor = ''; this.kick(true); }
        from = null;
      };
      this.canvas.addEventListener('pointerup', end);
      this.canvas.addEventListener('pointercancel', end);
      this.dragging = () => Boolean(from && turned);
      this.turned = () => { const was = turned; turned = false; return was; }; // was this click the end of a drag?
      this.el.addEventListener('wheel', (e) => {
        if (!this.deep || !onDots(e)) return;
        e.preventDefault();
        this.busyAt = performance.now();
        this.orbit.zoomBy(Math.exp(-S.clamp(e.deltaY, -240, 240) * 0.0016));
        this.kick(true);
      }, { passive: false });
      this.canvas.addEventListener('dblclick', () => { if (this.deep && !this.hover) { this.orbit.reset(); this.kick(true); } });
      document.addEventListener('keydown', (e) => {
        if (!this.isOpen || !this.deep || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select')) return;
        const step = { ArrowLeft: [-0.16, 0], ArrowRight: [0.16, 0], ArrowUp: [0, -0.12], ArrowDown: [0, 0.12] }[e.key];
        if (step) this.orbit.drag(step[0] * this.view.R, step[1] * this.view.R, this.view.R, 0.25);
        else if (e.key === '+' || e.key === '=') this.orbit.zoomBy(1.2);
        else if (e.key === '-') this.orbit.zoomBy(1 / 1.2);
        else if (e.key === '0') this.orbit.reset();
        else return;
        e.preventDefault();
        this.busyAt = performance.now();
        this.kick(true);
      });
    }

    async open() {
      if (this.isOpen) return;
      this.el.hidden = false;
      document.documentElement.classList.add('mind-open');
      this.renderSystems();
      this.renderStream();
      this.tick();
      this.clock = setInterval(() => this.tick(), 1000);
      await this.load();
      this.kick();
    }

    close() {
      if (!this.isOpen) return;
      this.el.hidden = true;
      document.documentElement.classList.remove('mind-open');
      clearInterval(this.clock);
      this.card.hidden = true;
      this.hover = null;
      GL.trim?.(); // gives back the memory of a window-sized picture
    }

    toggle() { return this.isOpen ? this.close() : this.open(); }

    async load() {
      try {
        this.graph = await this.deps.api('/api/mind');
        this.loaded = (this.loaded || 0) + 1;
        this.renderSystems();
      } catch (e) {
        document.getElementById('mindFound').textContent = `Could not read the mind: ${e.message}`;
        return;
      }
      this.relayout();
      this.tick();
    }

    relayout() {
      if (!this.graph) return;
      const W = this.canvas.clientWidth;
      const H = this.canvas.clientHeight;
      if (!W || !H) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.dpr = dpr;
      this.canvas.width = Math.round(W * dpr);
      this.canvas.height = Math.round(H * dpr);
      if (GL.ready()) {
        this.W = W; this.H = H;
        const key = `${this.graph.counts.nodes}|${[...this.hidden].sort()}|${this.loaded}`;
        if (!this.scene || key !== this.shape) {
          this.scene?.destroy();
          this.L = layout3(this.graph, this.hidden);
          this.scene = scene3(this.L, this.graph);
          this.shape = key;
        }
        this.turnView();
        this.renderTags();
        this.search(this.query);
        return;
      }
      this.L = layout(this.graph, W, H, this.hidden);
      const bm = document.createElement('canvas');
      bm.width = this.canvas.width; bm.height = this.canvas.height;
      const bctx = bm.getContext('2d');
      bctx.scale(dpr, dpr);
      paintStatic(bctx, this.L, this.graph, W, H);
      this.bitmap = bm;
      this.grid = new Map();
      for (const n of this.L.nodes) {
        const key = `${Math.floor(n.x / 14)},${Math.floor(n.y / 14)}`;
        if (!this.grid.has(key)) this.grid.set(key, []);
        this.grid.get(key).push(n);
      }
      this.renderTags();
      this.search(this.query);
      this.draw(performance.now());
    }

    renderTags() {
      const box = document.getElementById('mindTags');
      box.replaceChildren();
      const L = this.L;
      const counts = Object.fromEntries(this.graph.regions.map((r) => [r.key, r.count]));
      for (const reg of L.regions) {
        const tag = document.createElement('button');
        tag.type = 'button';
        tag.className = `mind-tag k-${reg.key}${this.hidden.has(reg.key) ? ' off' : ''}`;
        tag.title = this.hidden.has(reg.key) ? `Show ${reg.title}` : `Hide ${reg.title}`;
        const t = document.createElement('span'); t.className = 't'; t.textContent = reg.title;
        const s = document.createElement('span'); s.className = 's'; s.textContent = `${reg.sub} · ${(counts[reg.key] || 0).toLocaleString()}`;
        tag.append(t, s);
        if (!this.deep) {
          const a = Math.atan2(reg.y - L.cy, reg.x - L.cx);
          tag.style.left = `${reg.x + Math.cos(a) * reg.spread * 1.9}px`;
          tag.style.top = `${reg.y + Math.sin(a) * reg.spread * 1.5}px`;
        }
        reg.tag = tag;
        tag.onclick = () => {
          if (this.hidden.has(reg.key)) this.hidden.delete(reg.key); else this.hidden.add(reg.key);
          this.relayout();
        };
        box.append(tag);
      }
      if (this.deep) {
        for (const reg of L.regions) { reg.w = reg.tag.offsetWidth; reg.h = reg.tag.offsetHeight; }
        this.moveTags();
      }
    }

    // The tags follow their regions: in front of the core they are clear, behind it they fade.
    moveTags() {
      const boxes = S.spread(this.L.regions.map((r) => {
        const out = 1 + (r.spread * 1.75) / Math.hypot(r.x, r.y, r.z);
        const p = S.project(this.view, r.x * out, r.y * out, r.z * out);
        return { x: p.x, y: p.y, w: r.w, h: r.h, z: p.z };
      }), { gap: 8, left: 8, right: this.W - 8, top: 82, bottom: this.H - 124 }); // clear of the status pill and the input
      this.L.regions.forEach((r, i) => {
        const b = boxes[i];
        // ease toward the place, so two tags that push each other never jitter
        r.tx = r.tx === undefined ? b.x : r.tx + (b.x - r.tx) * 0.35;
        r.ty = r.ty === undefined ? b.y : r.ty + (b.y - r.ty) * 0.35;
        const st = r.tag.style;
        st.transform = `translate3d(${r.tx.toFixed(1)}px, ${r.ty.toFixed(1)}px, 0) translate(-50%, -50%)`;
        st.opacity = this.hidden.has(r.key) ? '' : (0.42 + 0.58 * S.clamp((b.z + 0.9) / 1.3, 0, 1)).toFixed(2);
        st.zIndex = String(10 + Math.round(b.z * 8));
      });
    }

    // The view for this moment: the core a little left of the middle, under the panels' feet.
    turnView() {
      this.view = this.orbit.view({ cx: this.W * 0.43, cy: this.H * 0.485, R: Math.max(110, Math.min(this.W * 0.225, this.H * 0.275)), leanBy: 0.05 });
      return this.view;
    }

    // Where a dot is on the screen now (undefined places stay where they are in the flat drawing).
    spot(n) {
      if (!this.deep) return { x: n.x, y: n.y, k: 1, z: 0 };
      return S.project(this.view, n.x, n.y, n.z);
    }

    search(q) {
      this.query = q;
      const ws = words(q).filter((w) => w.length > 1);
      const found = document.getElementById('mindFound');
      if (!ws.length || !this.L) {
        this.matches = null;
        if (found) found.textContent = this.graph ? `${this.graph.counts.nodes.toLocaleString()} dots · ${this.graph.counts.chatsTotal.toLocaleString()} chats` : '';
      } else {
        this.matches = new Set(this.L.nodes.filter((n) => {
          const hay = `${n.title} ${n.text}`.toLowerCase();
          return ws.every((w) => hay.includes(w));
        }).map((n) => n.id));
        found.textContent = `${this.matches.size.toLocaleString()} match${this.matches.size === 1 ? '' : 'es'}`;
      }
      if (this.deep) {
        const state = new Float32Array(this.scene.orbs.count); // the orbit's beads come after the data
        if (this.matches) { state.fill(-1); this.L.nodes.forEach((n, i) => { if (this.matches.has(n.id)) state[i] = 1; }); }
        this.scene.light(state);
      }
      this.draw(performance.now());
    }

    nodeAt(e) {
      if (!this.L) return null;
      const r = this.canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      if (this.deep) {
        const near = [];
        for (const n of this.L.nodes) {
          if (this.matches && !this.matches.has(n.id)) continue;
          const p = this.spot(n);
          if (Math.abs(p.x - x) > 14 || Math.abs(p.y - y) > 14 || S.behindCore(this.view, p, 0.2)) continue;
          near.push({ ...p, n });
        }
        return S.nearest(near, x, y)?.n || null;
      }
      let best = null;
      let bd = 10 * 10;
      const gx = Math.floor(x / 14); const gy = Math.floor(y / 14);
      for (let i = -1; i <= 1; i += 1) {
        for (let j = -1; j <= 1; j += 1) {
          for (const n of this.grid.get(`${gx + i},${gy + j}`) || []) {
            if (this.matches && !this.matches.has(n.id)) continue;
            const d = (n.x - x) ** 2 + (n.y - y) ** 2;
            if (d < bd) { bd = d; best = n; }
          }
        }
      }
      return best;
    }

    onMove(e) {
      if (this.dragging?.()) return;
      const n = this.nodeAt(e);
      if (n === this.hover) { if (n) this.placeCard(e); return; }
      this.hover = n;
      this.canvas.style.cursor = n ? 'pointer' : '';
      if (!n) { this.clearHover(); return; }
      const chat = n.chatId ? this.L.byId.get(`c:${n.chatId}`) : null;
      const reg = this.L.regions.find((r) => r.key === n.region);
      this.card.replaceChildren();
      const head = document.createElement('div'); head.className = 'mc-head';
      const k = document.createElement('span'); k.className = `mc-kind k-${n.region}`; k.textContent = KIND[n.kind] || n.kind;
      const when = document.createElement('span'); when.className = 'mc-when'; when.textContent = [reg?.title, fmtDay(n.at)].filter(Boolean).join(' · ');
      head.append(k, when);
      const title = document.createElement('div'); title.className = 'mc-title'; title.textContent = n.title;
      const text = document.createElement('div'); text.className = 'mc-text'; text.textContent = n.kind === 'exchange' && n.text ? `Ultron: ${n.text}` : (n.text && n.text !== n.title ? n.text : '');
      const foot = document.createElement('div'); foot.className = 'mc-foot';
      foot.textContent = n.kind === 'exchange' ? `in "${chat?.title || 'a chat'}" · click to open it there`
        : n.kind === 'chat' ? `${n.size || 0} exchange${n.size === 1 ? '' : 's'} · click to open`
          : 'click to see it in its panel';
      this.card.append(head, title, text, foot);
      this.card.hidden = false;
      this.placeCard(e);
      this.draw(performance.now());
    }

    placeCard(e) {
      const pad = 16;
      const w = this.card.offsetWidth; const h = this.card.offsetHeight;
      let x = e.clientX + pad; let y = e.clientY + pad;
      if (x + w > window.innerWidth - 8) x = e.clientX - w - pad;
      if (y + h > window.innerHeight - 8) y = e.clientY - h - pad;
      this.card.style.left = `${Math.max(8, x)}px`;
      this.card.style.top = `${Math.max(8, y)}px`;
    }

    clearHover() {
      if (!this.hover && this.card.hidden) return;
      this.hover = null;
      this.card.hidden = true;
      this.canvas.style.cursor = '';
      this.draw(performance.now());
    }

    // Ultron touched these dots (its turn's chat, a map, a dot it opened, a recall).
    touch(ids, again = false) {
      if (!this.L) return;
      const t = performance.now();
      let missing = false;
      for (const id of ids || []) {
        const n = this.L.byId.get(id);
        if (!n) { if (!this.graph.nodes.some((x) => x.id === id)) missing = true; continue; } // a hidden region's dot is not a new one
        const b = () => (Math.random() - 0.5) * 0.5;
        this.strands.push(this.deep
          ? { p: n, mid: { x: n.x / 2 + b(), y: n.y / 2 + b(), z: n.z / 2 + b() }, at: t }
          : { x: n.x, y: n.y, at: t, bend: (Math.random() - 0.5) * this.L.R * 0.5 });
        this.flash.set(id, t);
      }
      while (this.strands.length > 10) this.strands.shift();
      if (missing && !again && this.isOpen) { clearTimeout(this.reloadT); this.reloadT = setTimeout(() => this.load().then(() => this.touch(ids, true)), 600); } // once: the map never holds the oldest ones
      this.kick(true);
    }

    // The thought stream: Ultron's reasoning and steps, newest last.
    push(ev) {
      this.stream.push({ ...ev, at: Date.now() });
      if (this.stream.length > 40) this.stream.splice(0, this.stream.length - 40);
      if (this.isOpen) this.renderStream();
    }

    setLive(on, line) {
      this.liveTurn = on;
      if (line !== undefined) document.getElementById('mindInput').placeholder = String(line || 'Online and listening.').replace(/\s+/g, ' ').slice(0, 140);
      if (this.isOpen) { this.renderStream(); this.tick(); }
    }

    renderStream() {
      const box = document.getElementById('mindStream');
      box.replaceChildren();
      const recent = this.stream.slice(-6);
      if (!recent.length) {
        const e = document.createElement('div'); e.className = 'ev empty'; e.textContent = "Ultron's reasoning shows here while it works.";
        box.append(e);
      }
      recent.forEach((ev, i) => {
        const row = document.createElement('div');
        row.className = `ev${i === recent.length - 1 && this.liveTurn ? ' now' : ''}`;
        const tm = document.createElement('span'); tm.className = 'tm';
        tm.textContent = new Date(ev.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
        const what = document.createElement('span');
        what.textContent = `${ev.kind === 'thought' ? '✦' : '›'} ${String(ev.text || '').replace(/\s+/g, ' ').slice(0, 160)}`;
        if (ev.region) { const to = document.createElement('span'); to.className = `to k-${ev.region}`; to.textContent = ev.tag || ev.region; what.append(to); }
        row.append(tm, what);
        box.append(row);
      });
      const live = document.getElementById('mindLive');
      live.className = this.liveTurn ? 'on' : '';
      live.textContent = this.liveTurn ? 'Live' : 'Idle';
    }

    renderSystems() {
      const box = document.getElementById('mindSystems');
      const rows = this.deps.systems();
      box.replaceChildren();
      const head = document.createElement('div'); head.className = 'head';
      const a = document.createElement('span'); a.textContent = 'Systems';
      const b = document.createElement('span'); b.className = 'n'; b.textContent = `${rows.filter((r) => r.tone === 'live').length} linked`;
      head.append(a, b);
      box.append(head);
      for (const r of rows) {
        const row = document.createElement('div'); row.className = 'row';
        const name = document.createElement('span'); name.textContent = r.name;
        const st = document.createElement('span'); st.className = r.tone;
        const dot = document.createElement('i'); dot.className = 'dot';
        st.append(dot, document.createTextNode(r.status));
        row.append(name, st);
        box.append(row);
      }
    }

    tick() {
      const st = this.deps.state();
      const words2 = { idle: 'Idle', thinking: 'Thinking', listening: 'Listening', speaking: 'Speaking' };
      document.getElementById('mindState').textContent = words2[st] || 'Idle';
      const now = new Date();
      const et = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(now);
      const part = (t) => et.find((p) => p.type === t)?.value || '';
      document.getElementById('mindWhen').textContent = `${part('weekday')} ${part('day')} ${part('month')} · ${part('hour')}:${part('minute')}:${part('second')} ET`.toUpperCase();
      document.getElementById('mindStatus').textContent = st === 'thinking' ? `Thinking · live ${part('hour')}:${part('minute')}` : `${words2[st] || 'Idle'} · ${this.graph ? this.graph.counts.nodes.toLocaleString() : '…'} dots`;
      if (B.hacked()) document.getElementById('mindStatus').prepend('HACK MODE · ');
      document.getElementById('mindStop').hidden = !this.deps.busy(); // the chat's own Stop button is behind the Mind
      this.el.dataset.state = st;
    }

    // One frame in depth: the card draws the space, then strands, flashes and the hovered dot go on top.
    drawDeep(t) {
      const { L } = this;
      const still = this.paused || B.effects() === 'off';
      const calm = B.effects() === 'calm';
      const dt = this.at ? Math.min(0.1, (t - this.at) / 1000) : 0;
      this.at = t;
      const st = this.deps.state();
      const ease = (v, to) => (still ? to : v + (to - v) * (1 - Math.exp(-3 * dt)));
      this.heat = ease(this.heat, st === 'thinking' ? 1 : st === 'speaking' ? 0.45 : 0);
      this.hear = ease(this.hear, st === 'listening' ? 1 : 0);
      this.rage = ease(this.rage, B.hacked() ? 0.45 : 0); // HACK MODE, with enough color left to tell the regions apart
      // it holds still while a dot is read, a search is on, or the pointer is moving over it
      const hold = still || Boolean(this.hover) || Boolean(this.matches) || t - this.busyAt < 3500;
      this.orbit.step(dt, { hold, speed: calm ? 0.4 : 1 + this.heat * 0.8 });
      if (!still) { this.time += dt * (calm ? 0.6 : 1); this.run += dt * (calm ? 0.4 : 1) * (0.5 + this.heat * 2.4); }
      const view = this.turnView();
      const breath = still ? 0.5 : 0.5 + 0.5 * Math.sin(this.time * (1.4 + this.heat * 4));
      const ctx = this.canvas.getContext('2d');
      const zoom = this.orbit.zoom;
      const ok = GL.paint(ctx, this.scene, view, this.W, this.H, this.dpr, {
        time: this.time, heat: this.heat, listen: this.hear, core: 0.2, size: Math.max(0.8, this.view.R / zoom / 260) * zoom ** 0.75,
        power: (this.matches ? 0.5 : 0.95) + 0.12 * breath + 0.3 * this.heat,
        rage: this.rage,
        bands: B.ringsAt(this.run, 0.78),
        stage: { floor: -1.36, reach: 1.9, gain: this.matches ? 0.12 : 0.34 },
        lines: this.matches ? 0.3 : 1,
      });
      if (!ok) return;
      this.moveTags();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (const [id, at] of this.flash) {
        const age = t - at;
        if (age > 2600) { this.flash.delete(id); continue; }
        const n = L.byId.get(id);
        if (!n) continue;
        const p = this.spot(n); const k = 1 - age / 2600;
        B.dot(ctx, p.x, p.y, (4 + 10 * (1 - k)) * p.k, B.rgba('#ffffff', 0.35 * k));
      }
      const life = 1900;
      this.strands = this.strands.filter((x) => t - x.at < life);
      for (const x of this.strands) {
        const age = t - x.at;
        B.paintStrand3(ctx, view, x, { alpha: still ? 0.85 : 1 - age / life, k: still ? 1 : Math.min(1, age / 560) });
      }
      if (this.hover) {
        const n = this.hover;
        const p = this.spot(n);
        const r = (m, q) => radius(m) * 1.4 * q.k * zoom ** 0.75;
        ctx.strokeStyle = B.rgba('#ffffff', 0.95); ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(p.x, p.y, r(n, p) + 5, 0, TAU); ctx.stroke();
        if (n.chatId) {
          for (const m of L.nodes) {
            if (m.chatId !== n.chatId || m === n) continue;
            const q = this.spot(m);
            B.dot(ctx, q.x, q.y, r(m, q) + 0.6, B.rgba('#ffffff', 0.5));
          }
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    draw(t) {
      const L = this.L;
      if (L && this.deep) { this.drawDeep(t); return; }
      if (!L || !this.bitmap) return;
      const ctx = this.canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.drawImage(this.bitmap, 0, 0);
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      const still = this.paused || B.effects() === 'off';
      const sec = t / 1000;
      if (this.matches) {
        ctx.fillStyle = 'rgba(7, 3, 10, 0.66)';
        ctx.fillRect(0, 0, this.canvas.clientWidth, this.canvas.clientHeight);
      }
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      const st = this.deps.state();
      const breath = still ? 0.5 : 0.5 + 0.5 * Math.sin(sec * (st === 'thinking' ? 2.4 : 0.45) * Math.PI);
      const g = ctx.createRadialGradient(L.cx, L.cy, 0, L.cx, L.cy, L.R * 0.34);
      g.addColorStop(0, B.rgba('#ffffff', 0.18 + 0.22 * breath)); g.addColorStop(1, B.rgba('#ff2d45', 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(L.cx, L.cy, L.R * 0.34, 0, TAU); ctx.fill();
      B.paintOrbit(ctx, L.cx, L.cy, L.R, { phase: still ? 0 : sec * 0.04, dim: 0.8 });
      if (this.matches) {
        for (const id of this.matches) {
          const n = L.byId.get(id);
          if (!n) continue;
          B.dot(ctx, n.x, n.y, radius(n) * 4, B.rgba(colorOf(n, L.regions), 0.25));
          B.dot(ctx, n.x, n.y, radius(n) + 0.6, B.rgba('#ffffff', 0.95));
        }
      }
      for (const [id, at] of this.flash) {
        const age = t - at;
        if (age > 2600) { this.flash.delete(id); continue; }
        const n = L.byId.get(id);
        if (!n) continue;
        const k = 1 - age / 2600;
        B.dot(ctx, n.x, n.y, 4 + 10 * (1 - k), B.rgba('#ffffff', 0.35 * k));
      }
      const life = 1900;
      this.strands = this.strands.filter((x) => t - x.at < life);
      for (const x of this.strands) {
        const age = t - x.at;
        B.paintStrand(ctx, L.cx, L.cy, x.x, x.y, { bend: x.bend, alpha: still ? 0.85 : 1 - age / life, k: still ? 1 : Math.min(1, age / 560) });
      }
      if (this.hover) {
        const n = this.hover;
        ctx.strokeStyle = B.rgba('#ffffff', 0.9); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(n.x, n.y, radius(n) + 4, 0, TAU); ctx.stroke();
        if (n.chatId) {
          for (const m of L.nodes) {
            if (m.chatId !== n.chatId || m === n) continue;
            B.dot(ctx, m.x, m.y, radius(m) + 0.8, B.rgba('#ffffff', 0.55));
          }
        }
      }
      ctx.globalCompositeOperation = 'source-over';
    }

    loop(t) {
      this.raf = 0;
      if (!this.isOpen || document.hidden) { this.at = 0; return; }
      const still = this.paused || B.effects() === 'off';
      const moving = this.deep && this.orbit.moving; // a hand on it, or gliding after one
      if (still && !moving && !this.strands.length && !this.flash.size) { this.at = 0; return; }
      const gap = moving ? 0 : B.effects() === 'calm' ? 100 : this.deep ? 15 : 33;
      if (t - this.last >= gap) { this.last = t; this.draw(t); }
      this.raf = requestAnimationFrame((x) => this.loop(x));
    }

    kick(force = false) {
      if (force && (this.paused || B.effects() === 'off')) this.draw(performance.now());
      if (!this.raf && this.isOpen) this.raf = requestAnimationFrame((x) => this.loop(x));
    }
  }

  window.UltronMind = { create: (deps) => new Mind(deps), layout, layout3 };
}());
