// Ultron's brain: the core in the sidebar, on the welcome screen and in the thinking panel.
// With a graphics card it is real 3D (space.js turns it, gl.js draws it): a molten ball in
// metal rings, inside a brain of light whose regions sit around it in depth. It turns by
// itself, leans with the pointer, and the welcome core can be grabbed and spun.
// Without one, the flat drawing below stands in: a still picture painted once into a bitmap,
// with a light layer (the core's breath, a few sparks, strands) on top. Either way it only
// moves while it can be seen. The Mind view (mind.js) uses the same pieces for the real data.
(function () {
  'use strict';
  const S = window.UltronSpace;
  const GL = window.UltronGL;

  const REGIONS = [
    { key: 'memory', title: 'Memory cortex', sub: 'notes · skills', color: '#ff4f8b', angle: -90, dist: 0.66 },
    { key: 'video', title: 'Video lab', sub: 'clips · ffmpeg', color: '#ff4fd8', angle: 4, dist: 0.74 },
    { key: 'inbox', title: 'Inbox', sub: 'questions · alerts', color: '#ff7a59', angle: 48, dist: 0.68 },
    { key: 'schedule', title: 'Schedule', sub: 'tasks · watchers', color: '#ff9a2e', angle: 92, dist: 0.7 },
    { key: 'projects', title: 'Projects', sub: 'notebooks · next steps', color: '#ff5d5d', angle: 136, dist: 0.66 },
    { key: 'code', title: 'Code forge', sub: 'terminal · files', color: '#ff2d3f', angle: 182, dist: 0.72 },
    { key: 'web', title: 'Web', sub: 'browser · search', color: '#b26bff', angle: 226, dist: 0.66 },
  ];
  const WARM = ['#ffffff', '#ffd9de', '#ff9aa8', '#ff4f66', '#ff2d45'];
  const TAU = Math.PI * 2;
  const MAX_CANVAS_PIXELS = 5000000; // huge high-DPI canvases use a slightly lower scale, never millions of extra pixels
  const REDUCED = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function mulberry32(a) {
    return function next() {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rnd) {
    let u = 0; let v = 0;
    while (!u) u = rnd();
    while (!v) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  }
  function rgba(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`;
  }
  function dot(ctx, x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
  }

  // Where each region sits around the core.
  function placeRegions(cx, cy, R, squash = 0.78, regions = REGIONS) {
    return regions.map((r) => {
      const a = (r.angle * Math.PI) / 180;
      return { ...r, x: cx + Math.cos(a) * R * r.dist, y: cy + Math.sin(a) * R * r.dist * squash };
    });
  }

  // The dotted ring, the long rays and the burst around the core.
  function paintBackdrop(ctx, cx, cy, R, rnd, { rays = 900, longRays = 150, ring = true, dim = 1 } = {}) {
    if (ring) {
      for (let i = 0; i < 300; i += 1) {
        const a = (i / 300) * TAU;
        dot(ctx, cx + R * 1.62 * Math.cos(a), cy + R * 1.5 * Math.sin(a), 0.9, rgba('#ff6b7d', (0.1 + 0.12 * Math.max(0, Math.sin(a + 1.2))) * dim));
      }
    }
    for (let i = 0; i < longRays; i += 1) {
      const a = rnd() * TAU;
      const len = R * (1.4 + rnd() * 2.2);
      const g = ctx.createLinearGradient(cx, cy, cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      g.addColorStop(0, rgba('#ffd9de', 0.16 * dim)); g.addColorStop(1, rgba('#ff2d45', 0));
      ctx.strokeStyle = g; ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len); ctx.stroke();
    }
    for (let i = 0; i < rays; i += 1) {
      const a = rnd() * TAU;
      const len = R * (0.04 + Math.pow(rnd(), 1.9) * 0.95);
      ctx.strokeStyle = rgba(WARM[Math.floor(rnd() * WARM.length)], (0.03 + rnd() * 0.07) * dim);
      ctx.lineWidth = 0.6 + rnd() * 0.5;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len * 0.92); ctx.stroke();
    }
  }

  // A region's points, linked to their nearest neighbours, with a haze and spokes to the core.
  function paintCluster(ctx, cx, cy, reg, pts, rnd, { dim = 1, glow = 1, spread = 20, spokes = 14, sizeOf = null } = {}) {
    ctx.lineWidth = 0.7;
    const reach = (spread * 1.3) ** 2;
    for (const p of pts) {
      const want = 2 + (rnd() < 0.3 ? 1 : 0);
      const near = []; // the nearest few, kept sorted without sorting the whole cloud
      for (const q of pts) {
        if (q === p) continue;
        const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
        if (d > reach) continue;
        if (near.length === want && d >= near[want - 1][0]) continue;
        let i = near.length;
        while (i > 0 && near[i - 1][0] > d) i -= 1;
        near.splice(i, 0, [d, q]);
        if (near.length > want) near.pop();
      }
      for (const [, q] of near) {
        ctx.strokeStyle = rgba(reg.color, (0.22 + rnd() * 0.18) * dim * glow);
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
      }
    }
    for (const p of pts) {
      const big = p.big ?? rnd() < 0.06;
      const r = sizeOf ? sizeOf(p) : big ? 1.8 : 0.6 + rnd() * 1.1;
      dot(ctx, p.x, p.y, r, rgba(big ? '#ffffff' : reg.color, (big ? 0.85 : 0.55 + rnd() * 0.35) * dim * (p.dim ?? 1)));
      if (big) dot(ctx, p.x, p.y, 6, rgba(reg.color, 0.18 * dim * glow));
    }
    const hz = ctx.createRadialGradient(reg.x, reg.y, 0, reg.x, reg.y, spread * 2.6);
    hz.addColorStop(0, rgba(reg.color, 0.1 * dim * glow)); hz.addColorStop(1, rgba(reg.color, 0));
    ctx.fillStyle = hz; ctx.beginPath(); ctx.arc(reg.x, reg.y, spread * 2.6, 0, TAU); ctx.fill();
    for (let k = 0; k < spokes && pts.length; k += 1) {
      const p = pts[Math.floor(rnd() * pts.length)];
      ctx.strokeStyle = rgba(reg.color, 0.07 * dim * glow); ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo((cx + p.x) / 2 + (rnd() - 0.5) * spread * 3, (cy + p.y) / 2 + (rnd() - 0.5) * spread * 3, p.x, p.y);
      ctx.stroke();
    }
  }

  // The tilted orbit of dots, brighter in front; phase turns it.
  function paintOrbit(ctx, cx, cy, R, { dim = 1, phase = 0 } = {}) {
    const count = Math.round(Math.min(210, R * 0.75));
    const size = Math.max(0.55, Math.min(1.7, R / 190));
    const small = R < 150;
    for (let i = 0; i < count; i += 1) {
      const a = (i / count) * TAU + phase;
      const front = Math.sin(a);
      const x = cx + R * 1.28 * Math.cos(a);
      const y = cy + R * 0.34 * Math.sin(a) + R * 0.12;
      const c = i % 7 === 0 ? '#ffd36b' : '#ff4f66';
      dot(ctx, x, y, front > 0 ? size : size * 0.6, rgba(c, (front > 0 ? 0.85 : 0.3) * dim * (small ? 0.6 : 1)));
      if (!small && front > 0.4 && i % 3 === 0) dot(ctx, x, y, 5, rgba(c, 0.15 * dim));
    }
  }

  // The white-hot core.
  function paintCore(ctx, cx, cy, R, { dim = 1, swell = 0 } = {}) {
    const r1 = R * (0.42 + swell * 0.1);
    const g1 = ctx.createRadialGradient(cx, cy, 0, cx, cy, r1);
    g1.addColorStop(0, rgba('#ffffff', dim)); g1.addColorStop(0.08, rgba('#fff1f3', 0.95 * dim)); g1.addColorStop(0.22, rgba('#ff9aa8', 0.55 * dim));
    g1.addColorStop(0.5, rgba('#ff2d45', 0.18 * dim)); g1.addColorStop(1, rgba('#ff2d45', 0));
    ctx.fillStyle = g1; ctx.beginPath(); ctx.arc(cx, cy, r1, 0, TAU); ctx.fill();
    const r2 = R * (0.09 + swell * 0.03);
    const g2 = ctx.createRadialGradient(cx, cy, 0, cx, cy, r2);
    g2.addColorStop(0, rgba('#ffffff', dim)); g2.addColorStop(1, rgba('#ffffff', 0));
    ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(cx, cy, r2, 0, TAU); ctx.fill();
  }

  // A bright strand from the core to a point; k (0..1) is how far its spark has travelled.
  function paintStrand(ctx, cx, cy, tx, ty, { bend = 40, alpha = 1, k = 1, width = 1 } = {}) {
    const mx = (cx + tx) / 2 + bend;
    const my = (cy + ty) / 2 - Math.abs(bend) * 0.4;
    for (const [w, al] of [[6, 0.08], [2.4, 0.35], [1.1, 0.95]]) {
      ctx.strokeStyle = rgba('#ffffff', al * alpha); ctx.lineWidth = w * width;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.quadraticCurveTo(mx, my, tx, ty); ctx.stroke();
    }
    const x = (1 - k) ** 2 * cx + 2 * (1 - k) * k * mx + k ** 2 * tx;
    const y = (1 - k) ** 2 * cy + 2 * (1 - k) * k * my + k ** 2 * ty;
    const pg = ctx.createRadialGradient(x, y, 0, x, y, 9 * width);
    pg.addColorStop(0, rgba('#ffffff', alpha)); pg.addColorStop(1, rgba('#ff4f66', 0));
    ctx.fillStyle = pg; ctx.beginPath(); ctx.arc(x, y, 9 * width, 0, TAU); ctx.fill();
  }

  // A whole decorative brain: sizes[key] (real counts) or n points per region.
  function paintBrain(ctx, W, H, o = {}) {
    const R = o.R || Math.min(W / 2.9, H / 2.15);
    const cx = o.cx ?? W / 2;
    const cy = o.cy ?? H / 2;
    const rnd = mulberry32(o.seed || 11);
    const dim = o.dim ?? 1;
    const density = o.density ?? 1;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    paintBackdrop(ctx, cx, cy, R, rnd, { rays: Math.round((o.rays ?? 900) * density), longRays: Math.round((o.longRays ?? 150) * density), ring: o.ring !== false, dim });
    const regions = placeRegions(cx, cy, R, o.squash ?? 0.78);
    const spread = R * 0.16;
    for (const reg of regions) {
      const want = o.sizes ? Math.min(o.cap || 160, o.sizes[reg.key] || 0) : Math.round((o.n || 160) * density);
      const n = Math.max(o.sizes ? (o.minDust ?? 6) : 0, want);
      const pts = [];
      for (let i = 0; i < n; i += 1) pts.push({ x: reg.x + gauss(rnd) * spread * 1.15, y: reg.y + gauss(rnd) * spread * 0.85, dim: i >= want ? 0.45 : 1 });
      reg.points = pts;
      paintCluster(ctx, cx, cy, reg, pts, rnd, { dim, glow: reg.key === o.active ? 1.35 : 1, spread, spokes: Math.round(14 * density) });
    }
    for (let i = 0; i < Math.round(70 * density); i += 1) {
      const A = regions[Math.floor(rnd() * regions.length)];
      const B = regions[Math.floor(rnd() * regions.length)];
      if (A === B || !A.points.length || !B.points.length) continue;
      const p = A.points[Math.floor(rnd() * A.points.length)];
      const q = B.points[Math.floor(rnd() * B.points.length)];
      ctx.strokeStyle = rgba('#ffb3bd', 0.045 * dim); ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
    }
    if (o.orbit !== false && !o.liveOrbit) paintOrbit(ctx, cx, cy, R, { dim });
    paintCore(ctx, cx, cy, R, { dim });
    ctx.globalCompositeOperation = 'source-over';
    return { cx, cy, R, regions };
  }

  // ---- The 3D brain.
  // Smooth noise over space, for the folds.
  function noise3(x, y, z) {
    const h = (i, j, k) => { const n = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453; return n - Math.floor(n); };
    const i = Math.floor(x); const j = Math.floor(y); const k = Math.floor(z);
    const f = (v) => v * v * (3 - 2 * v);
    const u = f(x - i); const v = f(y - j); const w = f(z - k);
    const mix = (a, b, t) => a + (b - a) * t;
    return mix(
      mix(mix(h(i, j, k), h(i + 1, j, k), u), mix(h(i, j + 1, k), h(i + 1, j + 1, k), u), v),
      mix(mix(h(i, j, k + 1), h(i + 1, j, k + 1), u), mix(h(i, j + 1, k + 1), h(i + 1, j + 1, k + 1), u), v), w);
  }

  // The brain's surface, seen from its side at rest: a direction (a point on a ball) becomes a
  // point on one of the two halves, which round in toward the gap between them, are flatter
  // below, narrower in front and have a lobe at the side.
  function surface(ux, uy, uz, side, lift = 1) {
    let x = ux * 0.98;
    let y = uy * 0.7;
    let z = side * (0.035 + Math.abs(uz) ** 0.8 * 0.6);
    if (y < -0.2) y = -0.2 + (y + 0.2) * 0.5;
    if (x > -0.25 && y < 0.05) {
      const lobe = Math.max(0, 1 - Math.hypot((x - 0.12) / 0.5, (y + 0.3) / 0.28));
      y -= lobe * 0.12; z += side * lobe * 0.07;
    }
    z *= 1 - 0.16 * Math.max(0, x);
    return { x: x * lift, y: y * lift + 0.06, z: z * lift };
  }

  // The folds: 0 along a fold's line, up to 1 either side of it.
  function foldAt(ux, uy, uz, side) {
    const q = 3.7;
    const wander = noise3(ux * 2.3 + 9, uy * 2.3, uz * 2.3 + side * 3) * 2.2;
    return 2 * noise3(ux * q + wander, uy * q * 1.2 + side * 5, uz * q - wander) - 1;
  }

  // One speck of the brain's body, most of them close to the fold lines.
  function speck(rnd) {
    for (;;) {
      const pick = rnd();
      const a = gauss(rnd); const b = gauss(rnd); const c = gauss(rnd);
      const n = Math.hypot(a, b, c) || 1;
      const [ux, uy, uz] = [a / n, b / n, c / n];
      if (pick < 0.07) { // the small brain at the back: fine level stripes
        const y = Math.round((uy * 0.2) / 0.034) * 0.034;
        const r = Math.sqrt(Math.max(0, 1 - (y / 0.2) ** 2)); const t = Math.atan2(uz, ux);
        return { x: -0.6 + Math.cos(t) * r * 0.27, y: y - 0.5, z: Math.sin(t) * r * 0.4, light: 0.8 };
      }
      if (pick < 0.09) { // the stem
        const t = rnd(); const r = 0.085 * (1 - t * 0.3);
        return { x: -0.27 - t * 0.1 + Math.cos(ux * 9) * r, y: -0.42 - t * 0.5, z: Math.sin(ux * 9) * r, light: 0.7 * (1 - t) };
      }
      const side = uz < 0 ? -1 : 1;
      const near = 1 - Math.min(1, Math.abs(foldAt(ux, uy, uz, side)) / 0.5);
      if (rnd() > 0.16 + near * 0.84) continue;
      return { ...surface(ux, uy, uz, side, 0.95 + 0.05 * near), light: 0.25 + 0.75 * near };
    }
  }

  // The fold lines themselves, traced over both halves (the curves where foldAt is 0).
  let traced = null;
  function foldLines() {
    if (traced) return traced;
    traced = [];
    const A = 132; const B = 56; // steps around and over each half
    for (const side of [-1, 1]) {
      const grid = [];
      for (let j = 0; j <= B; j += 1) {
        const row = [];
        const v = (j / B) * Math.PI * 0.5; // from the gap (0) out to the side
        for (let i = 0; i <= A; i += 1) {
          const w = (i / A) * TAU;
          const u = [Math.cos(w) * Math.cos(v), Math.sin(w) * Math.cos(v), side * Math.sin(v)];
          row.push({ u, f: foldAt(u[0], u[1], u[2], side) });
        }
        grid.push(row);
      }
      const cross = (p, q) => {
        const t = p.f / (p.f - q.f);
        const d = p.u.map((c, k) => c + (q.u[k] - c) * t); const n = Math.hypot(...d);
        return surface(d[0] / n, d[1] / n, d[2] / n, side);
      };
      for (let j = 0; j < B; j += 1) {
        for (let i = 0; i < A; i += 1) {
          const c = [grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]];
          const hits = [];
          for (let k = 0; k < 4; k += 1) { const p = c[k]; const q = c[(k + 1) % 4]; if ((p.f > 0) !== (q.f > 0)) hits.push(cross(p, q)); }
          for (let k = 0; k + 1 < hits.length; k += 2) traced.push([hits[k], hits[k + 1]]);
        }
      }
    }
    return traced;
  }

  // Everything the graphics card draws for one brain. Counts are real when sizes are given.
  function sculpt(o) {
    const rnd = mulberry32(o.seed || 11);
    const dust = []; const orbs = []; const lines = [];
    const spots = REGIONS.map((r, i) => ({ ...r, rgb: GL.color(r.color), ...S.regionSpot(r, i, o.reach ?? 0.98), points: [] }));
    const red = GL.color('#ff3b52');
    const near = (p) => {
      let best = spots[0]; let bd = Infinity;
      for (const s of spots) { const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2 + (s.z - p.z) ** 2; if (d < bd) { bd = d; best = s; } }
      return best;
    };
    // the folded shell
    const tint = (p, k = 0.68) => { const c = near(p).rgb; return red.map((v, i) => v * (1 - k) + c[i] * k); };
    for (let i = 0; i < (o.shell ?? 5200); i += 1) {
      const p = speck(rnd);
      dust.push(p.x, p.y, p.z, ...tint(p), (o.grain ?? 0.95) * (0.7 + rnd() * 0.6), p.light * (o.glow ?? 0.5), rnd(), 0.004);
    }
    const ink = o.folds ?? 0.46;
    if (ink) for (const [p, q] of foldLines()) lines.push(p.x, p.y, p.z, ...tint(p, 0.75), ink, q.x, q.y, q.z, ...tint(q, 0.75), ink);
    // the regions: clusters in depth, each point linked to its nearest neighbours
    const spreadBy = o.spread ?? 0.135;
    for (const s of spots) {
      const want = o.sizes ? Math.min(o.cap || 160, o.sizes[s.key] || 0) : o.n || 60;
      const n = Math.max(o.sizes ? o.minDust ?? 6 : 0, want);
      for (let i = 0; i < n; i += 1) {
        const p = { x: s.x + gauss(rnd) * spreadBy, y: s.y + gauss(rnd) * spreadBy, z: s.z + gauss(rnd) * spreadBy, real: i < want };
        s.points.push(p);
        const big = p.real && rnd() < 0.24;
        if (big) orbs.push(p.x, p.y, p.z, ...s.rgb, 1.2 + rnd() * 1.5, 0.42, rnd(), 0.06);
        else dust.push(p.x, p.y, p.z, ...s.rgb, 1.2 + rnd() * 0.9, p.real ? 1.5 : 0.5, rnd(), 0.008);
      }
      const reach = (spreadBy * 1.15) ** 2;
      for (const p of s.points) {
        const close = []; // two nearest, sorted, without sorting the whole cluster
        for (const q of s.points) {
          if (q === p) continue;
          const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 + (q.z - p.z) ** 2;
          if (d >= reach) continue;
          if (close.length === 2 && d >= close[1][0]) continue;
          let i = close.length;
          while (i > 0 && close[i - 1][0] > d) i -= 1;
          close.splice(i, 0, [d, q]);
          if (close.length > 2) close.pop();
        }
        for (const [, q] of close) lines.push(p.x, p.y, p.z, ...s.rgb, 0.3, q.x, q.y, q.z, ...s.rgb, 0.3);
      }
      // spokes from the core, bent through space
      for (let i = 0; i < (o.spokes ?? 7) && s.points.length; i += 1) {
        const p = s.points[Math.floor(rnd() * s.points.length)];
        const m = { x: p.x * 0.5 + gauss(rnd) * 0.13, y: p.y * 0.5 + gauss(rnd) * 0.13, z: p.z * 0.5 + gauss(rnd) * 0.13 };
        let a = { x: 0, y: 0, z: 0 };
        for (let k = 1; k <= 8; k += 1) {
          const t = k / 8;
          const b = { x: 2 * (1 - t) * t * m.x + t * t * p.x, y: 2 * (1 - t) * t * m.y + t * t * p.y, z: 2 * (1 - t) * t * m.z + t * t * p.z };
          lines.push(a.x, a.y, a.z, ...s.rgb, 0.16, b.x, b.y, b.z, ...s.rgb, 0.16);
          a = b;
        }
      }
    }
    // the burst: rays from the core in every direction
    const pale = GL.color('#ffb3bd');
    for (let i = 0; i < (o.burst ?? 240); i += 1) {
      const u = S.spiral(i, o.burst ?? 240);
      const from = 0.3; const to = from + 0.1 + (rnd() ** 2.4) * 0.85;
      lines.push(u.x * from, u.y * from, u.z * from, ...pale, 0.2, u.x * to, u.y * to, u.z * to, ...red, 0);
    }
    // the orbit: beads on a tilted circle, every seventh one gold
    const beads = o.beads ?? 120;
    const gold = GL.color('#ffd36b'); const coral = GL.color('#ff4f66');
    for (let i = 0; i < beads; i += 1) {
      const a = (i / beads) * TAU;
      const g = i % 7 === 0;
      const x = Math.cos(a) * 1.32; const z = Math.sin(a) * 1.32;
      orbs.push(x, z * 0.07 - 0.08, z, ...(g ? gold : coral), g ? 1.9 : 1.05, g ? 0.7 : 0.2, rnd(), g ? 0.12 : 0);
    }
    // far dust, for depth
    for (let i = 0; i < (o.stars ?? 260); i += 1) {
      const u = S.spiral(i, o.stars ?? 260); const r = 1.35 + rnd() * 0.9;
      dust.push(u.x * r, u.y * r * 0.8, u.z * r, ...pale, 0.8 + rnd() * 0.5, 0.22 + rnd() * 0.3, rnd(), 0.02);
    }
    return { spots, parts: { dust: new Float32Array(dust), orbs: new Float32Array(orbs), lines: new Float32Array(lines) } };
  }

  // The two metal rings, each on its own axis. turn: how far they have run.
  const ringsAt = (turn, k = 1) => [
    { a: 0.4 * k, t: 0.018 * k, h: 0.034 * k, marks: 30, turn: S.combine(S.around([1, 0.15, 0.35], 0.95 + turn * 0.6), S.around([0, 1, 0], turn * 1.1)) },
    { a: 0.505 * k, t: 0.02 * k, h: 0.026 * k, marks: 44, tint: [1, 0.3, 0.16], turn: S.combine(S.around([0.25, 0.1, 1], -0.75 - turn * 0.42), S.around([0, 1, 0], -turn * 0.8)) },
  ];

  // ---- Effects: Full, Calm (slower, no idle strands) or Off (still).
  let effects = 'full';
  const mode = () => effects;

  // ---- Mounted brains, one shared frame loop.
  const KINDS = {
    brand: { density: 0.55, n: 70, rays: 420, longRays: 60, seed: 7, deep: { n: 16, shell: 2600, folds: 0.2, burst: 60, spokes: 2, beads: 70, stars: 70, grain: 0.75, glow: 0.4, size: 0.75, fill: 0.36 } },
    welcome: { density: 1, n: 150, seed: 11, liveOrbit: true, minDust: 18, deep: { shell: 11000, grain: 0.9, glow: 0.55, stage: true, grab: true, fill: 0.31, high: 0.43 } },
    mini: { density: 0.6, n: 90, rays: 500, longRays: 70, seed: 23, deep: { n: 16, shell: 2400, folds: 0.2, burst: 60, spokes: 2, beads: 70, stars: 70, grain: 0.75, glow: 0.4, size: 0.75, fill: 0.37 } },
    avatar: { density: 0.35, n: 40, rays: 220, longRays: 20, ring: false, seed: 5 },
    boot: { density: 0.8, n: 60, seed: 3, deep: { n: 26, shell: 5200, folds: 0.3, burst: 170, spokes: 4, beads: 100, stars: 130, grain: 0.85, glow: 0.5, fill: 0.36 } },
  };
  const handles = new Set();
  let raf = 0;

  const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
    for (const e of entries) {
      const h = e.target.__brain;
      if (h) h.visible = e.isIntersecting;
    }
    kick();
  }) : null;
  const sized = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    for (const e of entries) e.target.__brain?.repaint();
    kick();
  }) : null;

  function mount(canvas, opts = {}) {
    if (canvas.__brain) return canvas.__brain;
    const kind = KINDS[opts.kind] ? opts.kind : 'brand';
    const h = {
      canvas,
      kind,
      opts: { ...KINDS[kind], ...opts },
      state: 'idle',
      visible: !seen,
      strands: [],
      sparks: [],
      beatAt: 0,
      lastAuto: 0,
      layout: null,
            bitmap: null,
      scene: null,
      ctx: null,
      detach: [],

      orbit: new S.Orbit({ yaw: 0.35, pitch: 0.33, spin: 0.2 }),
      heat: 0, // 0 resting, 1 working hard: eased, so the core warms up and cools down
      rage: 0, // 0 everyday, 1 HACK MODE: eased the same way
      born: 0, // when it was first drawn
      hear: 0,
      run: 0, // how far the rings have turned
      at: 0,
      setState(s) {
        if (s === h.state) return;
        h.state = s;
        if (s !== 'thinking') h.strands = h.strands.filter((x) => x.real);
        kick(true);
      },
      beat() { h.beatAt = performance.now(); kick(true); },
      // A strand to a region Ultron is using right now.
      fire(regionKey) {
        if (addStrand(h, regionKey, true)) kick(true);
      },
      setSizes(sizes) {
        h.opts.sizes = sizes;
        h.scene?.destroy();
        h.scene = null;
        if (h.opts.deep && covered(h)) makeSoon(h); else h.repaint();
        kick(true);
      },
      repaint() {
        const W = canvas.clientWidth;
        const H = canvas.clientHeight;
        if (!W || !H) { h.layout = null; return; }
        const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / (W * H))));
        h.dpr = dpr;
        h.W = W; h.H = H;
        if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
          canvas.width = Math.round(W * dpr);
          canvas.height = Math.round(H * dpr);
        }
        const deep = h.opts.deep && GL.ready();
        if (h.opts.deep && !deep && GL.pending()) { h.layout = null; h.bitmap = null; return; } // the card is nearly there: onChange calls again
        if (deep) {
          if (!h.scene) {
            const made = sculpt({ ...h.opts, ...h.opts.deep, n: h.opts.deep.n ?? 60 });
            h.scene = GL.scene(made.parts);
            h.spots = made.spots;
          }
          h.bitmap = null;
          h.layout = { deep: true, cx: W / 2, cy: H * (h.opts.deep.high ?? 0.5), R: Math.min(W / 3, H * h.opts.deep.fill), regions: h.spots };
        } else {
          const bm = document.createElement('canvas');
          bm.width = canvas.width; bm.height = canvas.height;
          const bctx = bm.getContext('2d');
          bctx.scale(dpr, dpr);
          h.layout = paintBrain(bctx, W, H, kind === 'welcome' ? { ...h.opts, cy: H * 0.4, R: Math.min(W / 3.6, H / 2.9) } : h.opts);
          h.bitmap = bm;
          const rnd = mulberry32((h.opts.seed || 1) + 99);
          const pool = h.layout.regions.flatMap((r) => r.points.filter((p) => p.dim === 1));
          h.sparks = [];
          for (let i = 0; i < Math.min(14, pool.length); i += 1) {
            const p = pool[Math.floor(rnd() * pool.length)];
            h.sparks.push({ x: p.x, y: p.y, f: 0.6 + rnd() * 1.6, p: rnd() * TAU });
          }
        }
        draw(h, performance.now());
      },
      destroy() {
        handles.delete(h);
        h.scene?.destroy();
        for (const stop of h.detach) stop();
        h.detach.length = 0;
        h.ctx = null;
        seen?.unobserve(canvas);
        sized?.unobserve(canvas);
        delete canvas.__brain;
      },
    };
    canvas.__brain = h;
    handles.add(h);
    seen?.observe(canvas);
    sized?.observe(canvas);
    if (h.opts.deep?.grab) h.detach.push(grabbable(h));
    h.repaint();
    kick();
    return h;
  }

  // Grab the core and spin it. A press that barely moves is still a click.
  function grabbable(h) {
    const { canvas } = h;
    let from = null;
    let moved = false;
    const down = (e) => {
      if (e.button !== 0 || !h.layout?.deep) return;
      from = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      moved = false;
    };
    const move = (e) => {
      if (!from) return;
      const dx = e.clientX - from.x; const dy = e.clientY - from.y;
      if (!moved) {
        if (Math.hypot(dx, dy) < 5) return;
        moved = true;
        canvas.setPointerCapture?.(e.pointerId);
        h.orbit.grab();
      }
      h.orbit.drag(dx, dy, h.layout.R, (e.timeStamp - from.at) / 1000);
      from = { x: e.clientX, y: e.clientY, at: e.timeStamp };
      kick(true);
    };
    const end = () => { if (from && moved) h.orbit.drop(); from = null; };
    const click = (e) => { if (moved) { e.stopPropagation(); moved = false; } };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('click', click);
    return () => {
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', end);
      canvas.removeEventListener('pointercancel', end);
      canvas.removeEventListener('click', click);
      from = null;
    };
  }

  function addStrand(h, regionKey, real) {
    const reg = h.layout?.regions.find((r) => r.key === regionKey);
    if (!reg || !reg.points?.length) return false;
    const p = reg.points[Math.floor(Math.random() * reg.points.length)];
    const bend = () => (Math.random() - 0.5) * 0.5;
    h.strands.push(h.layout.deep
      ? { p, mid: { x: p.x / 2 + bend(), y: p.y / 2 + bend(), z: p.z / 2 + bend() }, at: performance.now(), real }
      : { x: p.x, y: p.y, at: performance.now(), bend: (Math.random() - 0.5) * h.layout.R * 0.5, real });
    if (h.strands.length > 8) h.strands.shift();
    return true;
  }

  // A strand in depth: its ends and its bend are turned with the brain, then drawn over it.
  function paintStrand3(ctx, view, x, { alpha = 1, k = 1, width = 1 } = {}) {
    const a = S.project(view, 0, 0, 0);
    const m = S.project(view, x.mid.x, x.mid.y, x.mid.z);
    const b = S.project(view, x.p.x, x.p.y, x.p.z);
    const near = Math.max(0.45, Math.min(1.3, b.k));
    for (const [w, al] of [[6, 0.07], [2.4, 0.3], [1.1, 0.9]]) {
      ctx.strokeStyle = rgba('#ffffff', al * alpha * near); ctx.lineWidth = w * width * near;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(m.x, m.y, b.x, b.y); ctx.stroke();
    }
    const px = (1 - k) ** 2 * a.x + 2 * (1 - k) * k * m.x + k ** 2 * b.x;
    const py = (1 - k) ** 2 * a.y + 2 * (1 - k) * k * m.y + k ** 2 * b.y;
    const r = 9 * width * near;
    const pg = ctx.createRadialGradient(px, py, 0, px, py, r);
    pg.addColorStop(0, rgba('#ffffff', alpha)); pg.addColorStop(1, rgba('#ff4f66', 0));
    ctx.fillStyle = pg; ctx.beginPath(); ctx.arc(px, py, r, 0, TAU); ctx.fill();
  }

  const LIFE = 1700; // how long a strand shows
  const SPEED = { thinking: 2.6, speaking: 1.5, listening: 0.7, idle: 1 };

  // HACK MODE: the core burns red and its rings race, whatever else it is doing.
  const hacked = () => document.documentElement.dataset.hack === 'on';

  // The boot screen's core lights up the way an old lamp does: a flash, a dip, then steady.
  const IGNITE = [[0, 0], [0.32, 0.95], [0.46, 0.12], [0.66, 1.3], [1, 1]];
  function ignite(s) {
    for (let i = 1; i < IGNITE.length; i += 1) {
      const [b, to] = IGNITE[i]; const [a, from] = IGNITE[i - 1];
      if (s < b) return from + (to - from) * ((s - a) / (b - a));
    }
    return 1;
  }
  const steady = () => Boolean(REDUCED?.matches);
  const ctxOf = (h) => h.ctx || (h.ctx = h.canvas.getContext('2d'));

  function drawDeep(h, t) {
    const { layout: L, orbit } = h;
    const m = mode();
    const still = m === 'off';
    const dt = h.at ? Math.min(0.1, (t - h.at) / 1000) : 0;
    h.at = t;
    const st = h.state;
    const calm = m === 'calm' ? 0.4 : 1;
    const toward = (v, to) => (still ? to : v + (to - v) * (1 - Math.exp(-3 * dt)));
    const hack = h.hot ?? hacked();
    h.heat = toward(h.heat, st === 'thinking' ? 1 : st === 'speaking' ? 0.45 : hack ? 0.35 : 0);
    h.hear = toward(h.hear, st === 'listening' ? 1 : 0);
    h.rage = toward(h.rage, hack ? 1 : 0);
    if (!still) {
      orbit.step(dt, { speed: SPEED[st] * calm * (1 + h.rage * 0.5) });
      h.run += dt * calm * (0.55 + h.heat * 2.6 + h.rage * 1.2);
      h.clock = (h.clock || 0) + dt * (m === 'calm' ? 0.6 : 1);
    }
    const sec = (h.clock || 0) + (h.opts.seed || 0);
    const beat = h.beatAt ? Math.max(0, 1 - (t - h.beatAt) / 260) : 0;
    const breath = still ? 0.5 : 0.5 + 0.5 * Math.sin(sec * (1.4 + h.heat * 4));
    h.born ||= t;
    const on = still || steady() ? 1 : (t - h.born) / (h.kind === 'boot' ? 1300 : 500);
    const lit = on >= 1 ? 1 : h.kind === 'boot' ? ignite(on) : 1;
    const view = orbit.view(L);
    const ctx = ctxOf(h);
    if (!ctx) return;
    const { deep } = h.opts;
    const ok = GL.paint(ctx, h.scene, view, h.W, h.H, h.dpr, {
      time: sec,
      heat: h.heat,
      listen: h.hear,
      power: (0.92 + 0.12 * breath + 0.3 * h.heat + 0.55 * beat) * lit,
      rage: h.rage,
      fade: on >= 1 ? 1 : h.kind === 'boot' ? Math.min(1, 0.25 + lit * 0.75) : Math.max(0.02, on),
      core: 0.26 * (1 + 0.02 * breath + 0.07 * beat),
      size: deep.size ?? 1,
      bands: ringsAt(h.run),
      stage: deep.stage ? { floor: -0.98, reach: 1.5, gain: 0.75 } : null,
    });
    if (!ok) { h.repaint(); return; } // the graphics card went away: back to the flat drawing
    if (still) h.strands = h.strands.filter((x) => t - x.at < LIFE);
    else if (st === 'thinking' && m === 'full' && t - h.lastAuto > 700) {
      h.lastAuto = t;
      if (!h.strands.some((x) => x.real && t - x.at < 1200)) addStrand(h, L.regions[Math.floor(Math.random() * L.regions.length)].key, false);
    }
    h.strands = h.strands.filter((x) => t - x.at < LIFE);
    if (!h.strands.length) return;
    ctx.setTransform(h.dpr, 0, 0, h.dpr, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    for (const x of h.strands) {
      const age = t - x.at;
      paintStrand3(ctx, view, x, { alpha: still ? 0.8 : 1 - age / LIFE, k: still ? 1 : Math.min(1, age / 520), width: L.R < 60 ? 0.5 : 1 });
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function draw(h, t) {
    const { canvas, layout: L } = h;
    if (!L) return;
    if (L.deep) { drawDeep(h, t); return; }
    if (!h.bitmap) return;
    const ctx = ctxOf(h);
    if (!ctx) return;
    const m = mode();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(h.bitmap, 0, 0);
    ctx.setTransform(h.dpr, 0, 0, h.dpr, 0, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const still = m === 'off';
    const sec = t / 1000;
    const st = h.state;
    const speed = st === 'thinking' ? 2.4 : st === 'speaking' ? 1.4 : st === 'listening' ? 1 : 0.45;
    const breath = still ? 0.5 : 0.5 + 0.5 * Math.sin(sec * speed * Math.PI);
    const beat = h.beatAt ? Math.max(0, 1 - (t - h.beatAt) / 260) : 0;
    const lively = st === 'idle' ? 0.55 : 1;
    if (h.opts.liveOrbit && h.opts.orbit !== false) paintOrbit(ctx, L.cx, L.cy, L.R, { phase: still ? 0 : sec * 0.05 });
    const swell = 0.12 + 0.18 * breath * lively + 0.5 * beat;
    const g = ctx.createRadialGradient(L.cx, L.cy, 0, L.cx, L.cy, L.R * (0.3 + swell * 0.3));
    g.addColorStop(0, rgba('#ffffff', (0.25 + 0.35 * swell) * lively));
    g.addColorStop(0.35, rgba('#ff6b7d', 0.18 * swell * lively));
    g.addColorStop(1, rgba('#ff2d45', 0));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(L.cx, L.cy, L.R * (0.3 + swell * 0.3), 0, TAU); ctx.fill();
    if (!still) {
      for (const s of h.sparks) {
        const a = Math.max(0, Math.sin(sec * s.f + s.p));
        if (a < 0.2) continue;
        dot(ctx, s.x, s.y, 3.5, rgba('#ff9aa8', 0.12 * a * lively));
        dot(ctx, s.x, s.y, 1.1, rgba('#ffffff', 0.8 * a * lively));
      }
    }
    if (st === 'listening') {
      for (let k = 0; k < 3; k += 1) {
        const ph = still ? 0.4 + k * 0.2 : (sec / 1.3 + k / 3) % 1;
        ctx.strokeStyle = rgba('#ff6b7d', (1 - ph) * 0.55); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(L.cx, L.cy, L.R * (0.12 + 0.8 * ph), 0, TAU); ctx.stroke();
      }
    }
    if (st === 'thinking' && m === 'full' && t - h.lastAuto > 700) {
      h.lastAuto = t;
      const reg = L.regions[Math.floor(Math.random() * L.regions.length)];
      if (!h.strands.some((x) => x.real && t - x.at < 1200)) addStrand(h, reg.key, false);
    }
    h.strands = h.strands.filter((x) => t - x.at < LIFE);
    for (const x of h.strands) {
      const age = t - x.at;
      paintStrand(ctx, L.cx, L.cy, x.x, x.y, { bend: x.bend, alpha: still ? 0.8 : 1 - age / LIFE, k: still ? 1 : Math.min(1, age / 520), width: L.R < 60 ? 0.5 : 1 });
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function animating() {
    if (mode() === 'off' || document.hidden || steady()) return false;
    for (const h of handles) if (h.visible && h.layout && h.canvas.isConnected && !covered(h)) return true;
    return false;
  }

  // The Mind or the boot screen fills the window: the brains behind it rest until it lifts.
  const covered = (h) => h.kind !== 'boot' && (document.documentElement.classList.contains('mind-open') || booting());
  const bootScreen = () => document.getElementById('boot');
  const booting = () => { const b = bootScreen(); return Boolean(b) && !b.hidden && !b.classList.contains('boot-done'); };

  // The boot screen starts with a flat drawing (it has to show before any script runs). With a
  // graphics card the real core takes its place; without one the drawing stays.
  let bootCore = null;
  function syncBoot() {
    const b = bootScreen();
    const box = b?.querySelector('.boot-core');
    if (!box) return;
    if (bootCore && (b.hidden || !GL.ready())) {
      bootCore.destroy();
      bootCore.canvas.remove();
      bootCore = null;
      box.classList.remove('deep');
    }
    if (!bootCore && !b.hidden && GL.ready()) {
      const canvas = document.createElement('canvas');
      box.append(canvas);
      box.classList.add('deep'); // the place grows first, so the core is made at its real size
      bootCore = mount(canvas, { kind: 'boot' });
      bootCore.visible = true;
      bootCore.setState('thinking');
    }
    if (bootCore) bootCore.hot = b.classList.contains('hack');
    kick(true);
  }
  function wireBoot() {
    const b = bootScreen();
    if (!b) return;
    new MutationObserver(syncBoot).observe(b, { attributes: true, attributeFilter: ['class', 'hidden'] });
    syncBoot();
  }

  function loop(t) {
    raf = 0;
    if (!animating()) { for (const h of handles) h.at = 0; return; }
    const calm = mode() === 'calm';
    for (const h of handles) {
      if (!h.canvas.isConnected) { h.destroy(); continue; }
      if (!h.visible || covered(h)) { h.at = 0; continue; }
      // the big core runs smoothly (always while sir is turning it), the small ones at half that; Calm draws far less often
      const big = h.layout?.deep && (h.kind === 'welcome' || h.kind === 'boot');
      const gap = big && h.orbit.held ? 0 : calm ? 100 : big ? 15 : 32;
      if (t - (h.drawn || 0) < gap) continue;
      h.drawn = t;
      draw(h, t);
    }
    if (!raf) raf = requestAnimationFrame(loop);
  }

  // force: draw once now even when still (Effects off) so state changes show.
  function kick(force = false) {
    if (force && (mode() === 'off' || steady())) {
      const t = performance.now();
      for (const h of handles) if (h.visible) draw(h, t);
      return;
    }
    if (!raf && animating()) raf = requestAnimationFrame(loop);
  }

  // The brains lean a little with the pointer, the way a thing in a window would.
  // One update a frame is enough: high-rate mice can send hundreds of moves a second.
  let pointerAt = null;
  let pointerRaf = 0;
  const applyPointer = () => {
    pointerRaf = 0;
    if (!pointerAt || mode() !== 'full') return;
    const { x, y } = pointerAt;
    for (const h of handles) h.orbit.lean(x, y);
    const far = document.getElementById('sky');
    if (far) far.style.transform = `translate3d(${(-x * 5).toFixed(1)}px, ${(-y * 4).toFixed(1)}px, 0) scale(1.02)`;
    if (near) near.style.transform = `translate3d(${(-x * 15).toFixed(1)}px, ${(-y * 11).toFixed(1)}px, 0) scale(1.04)`;
  };
  window.addEventListener('pointermove', (e) => {
    if (mode() !== 'full') return;
    pointerAt = { x: (e.clientX / window.innerWidth) * 2 - 1, y: (e.clientY / window.innerHeight) * 2 - 1 };
    if (!pointerRaf) pointerRaf = requestAnimationFrame(applyPointer);
  }, { passive: true });
  // The graphics card went away (a driver restart) or came back: draw flat, or in 3D again.
  GL.onChange(() => {
    for (const h of handles) { h.scene?.destroy(); h.scene = null; h.strands = []; if (covered(h)) makeSoon(h); else h.repaint(); }
    syncBoot();
    kick();
    for (const img of document.querySelectorAll('img.face')) img.src = avatarURL(34);
  });

  // Making a brain takes a few hundredths of a second. Those nobody sees yet are made one at a
  // time, in the gaps, so what is on the screen never stutters.
  const waiting = [];
  let next = 0;
  const inAGap = (f) => (window.requestIdleCallback ? window.requestIdleCallback(f, { timeout: 500 }) : setTimeout(f, 60));
  function makeSoon(h) {
    if (!waiting.includes(h)) waiting.push(h);
    if (!next) next = inAGap(makeNext);
  }
  function makeNext() {
    const h = waiting.shift();
    if (h && handles.has(h)) h.repaint();
    next = waiting.length ? inAGap(makeNext) : 0;
  }

  function setEffects(v) {
    effects = ['full', 'calm', 'off'].includes(v) ? v : 'full';
    document.documentElement.dataset.effects = effects;
    const t = performance.now();
    for (const h of handles) draw(h, t);
    kick();
  }

  // A small still brain as an image, for reply avatars (painted once per size).
  const avatars = new Map();
  function avatarURL(size = 34) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const key = `${size}@${dpr}`;
    if (avatars.has(key)) return avatars.get(key);
    const soon = !GL.ready() && GL.pending(); // a flat one for now: onChange swaps it
    const c = document.createElement('canvas');
    c.width = Math.round(size * dpr); c.height = Math.round(size * dpr);
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);
    const bare = GL.ready() ? GL.scene({}) : null;
    const view = S.makeView({ cx: size / 2, cy: size / 2, R: size * 0.86, yaw: 0.4, pitch: 0.35 });
    const deep = bare && GL.paint(ctx, bare, view, size, size, dpr, { time: 21, power: 1.1, core: 0.29, bands: ringsAt(5.2).slice(0, 1), bloom: 0.14 });
    bare?.destroy();
    if (deep) {
      ctx.globalCompositeOperation = 'destination-over'; // the dark plate goes behind it
      ctx.fillStyle = '#0a0306';
      ctx.fillRect(0, 0, size * dpr, size * dpr);
    } else {
      ctx.fillStyle = '#0a0306';
      ctx.fillRect(0, 0, size, size);
      paintBrain(ctx, size, size, { ...KINDS.avatar, R: size * 0.36 });
    }
    const url = c.toDataURL('image/png');
    if (!soon) avatars.set(key, url);
    return url;
  }

  // Every .ucore in the page: a canvas brain that follows its data-state and beats.
  function wireCores(root = document) {
    for (const el of root.querySelectorAll('.ucore')) {
      if (el.__wired) continue;
      el.__wired = true;
      let canvas = el.querySelector('canvas');
      if (!canvas) { canvas = document.createElement('canvas'); el.append(canvas); }
      const h = mount(canvas, { kind: el.dataset.kind || (el.classList.contains('big') ? 'welcome' : 'brand') });
      h.setState(el.dataset.state || 'idle');
      const mo = new MutationObserver(() => {
        h.setState(el.dataset.state || 'idle');
        if (el.classList.contains('beat')) h.beat();
      });
      mo.observe(el, { attributes: true, attributeFilter: ['data-state', 'class'] });
      h.detach.push(() => mo.disconnect());
    }
  }

  // Deep space behind the whole window, in two layers: far stars with a little colored haze, and
  // a few near ones. Painted once, again only when the window resizes; the layers slide a little
  // with the pointer, the near one more, which is what makes the panels float in front of them.
  let skyTimer = 0;
  let near = null;
  function paintSky() {
    const far = document.getElementById('sky');
    if (!far) return;
    if (!near) {
      near = document.createElement('canvas');
      near.className = 'sky near';
      near.setAttribute('aria-hidden', 'true');
      far.after(near);
    }
    const W = window.innerWidth;
    const H = window.innerHeight;
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const rnd = mulberry32(31);
    const layer = (c) => {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
      const ctx = c.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.globalCompositeOperation = 'lighter';
      return ctx;
    };
    const haze = (ctx, x, y, r, color, a) => {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(color, a)); g.addColorStop(0.5, rgba(color, a * 0.35)); g.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    };
    const f = layer(far);
    for (const [x, y, r, c, al] of [[0.28, 0.24, 0.3, '#7a4bff', 0.045], [0.5, 0.36, 0.34, '#ff2d45', 0.06], [0.74, 0.72, 0.3, '#ff4fd8', 0.028], [0.24, 0.82, 0.28, '#ff2d3f', 0.04]]) haze(f, W * x, H * y, Math.max(W, H) * r, c, al);
    const many = Math.round((W * H) / 2600);
    for (let i = 0; i < many; i += 1) dot(f, rnd() * W, rnd() * H, 0.35 + rnd() ** 4 * 0.8, rgba(WARM[1 + Math.floor(rnd() * 3)], 0.1 + rnd() ** 2 * 0.5));
    const n = layer(near);
    for (let i = 0; i < Math.round(many / 14); i += 1) {
      const x = rnd() * W; const y = rnd() * H; const k = 0.4 + rnd() * 0.6;
      haze(n, x, y, 5 + k * 5, '#ff6b7d', 0.12 * k);
      dot(n, x, y, 0.7 + k * 0.6, rgba('#ffe3e7', 0.35 + 0.4 * k));
    }
    for (let i = 0; i < 9; i += 1) haze(n, rnd() * W, rnd() * H, 16 + rnd() * 34, REGIONS[i % REGIONS.length].color, 0.07); // out of focus, close by
  }
  window.addEventListener('resize', () => { clearTimeout(skyTimer); skyTimer = setTimeout(paintSky, 250); });

  document.addEventListener('visibilitychange', () => kick());
  new MutationObserver(() => kick(true)).observe(document.documentElement, { attributes: true, attributeFilter: ['data-hack', 'class'] });
  const start = () => {
    wireBoot();
    wireCores();
    GL.start(); // it compiles beside everything else; GL.onChange below takes it from there
    inAGap(paintSky);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.UltronBrain = {
    REGIONS, mulberry32, gauss, rgba, dot, placeRegions, paintBackdrop, paintCluster, paintOrbit, paintCore, paintStrand, paintBrain,
    sculpt, ringsAt, paintStrand3,
    mount, avatarURL, wireCores, setEffects, effects: () => mode(), hacked, handles,
  };
}());
