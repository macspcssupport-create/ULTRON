// Ultron's space: the 3D math behind the core and the Mind. Everything sits in a ball of
// radius about 1 around the core. A view turns that ball and puts it on the screen with
// perspective, so near things are bigger and move faster than far ones.
// Plain numbers, no page needed: shared by the Ultron window and its tests.
(function (root) {
  'use strict';
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const DIST = 3.4; // how far the eye is from the core, in ball radiuses: closer = stronger perspective

  // x is right, y is up, z comes toward sir. yaw turns around the upright axis; a positive
  // pitch looks down from above. Column by column, the way the graphics card wants it.
  function turn(yaw, pitch) {
    const cy = Math.cos(yaw); const sy = Math.sin(yaw);
    const cp = Math.cos(pitch); const sp = Math.sin(pitch);
    return [cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy];
  }

  // a after b: what a part that spins on its own (b) looks like through the view (a).
  function combine(a, b) {
    const o = new Array(9);
    for (let c = 0; c < 3; c += 1) {
      for (let r = 0; r < 3; r += 1) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
    }
    return o;
  }

  // Turning by an angle around any axis.
  function around([x, y, z], angle) {
    const n = Math.hypot(x, y, z) || 1;
    const [a, b, c] = [x / n, y / n, z / n];
    const s = Math.sin(angle); const k = Math.cos(angle); const t = 1 - k;
    return [t * a * a + k, t * a * b + s * c, t * a * c - s * b, t * a * b - s * c, t * b * b + k, t * b * c + s * a, t * a * c + s * b, t * b * c - s * a, t * c * c + k];
  }

  // A view: the core at (cx, cy) on the canvas, the ball's radius drawn R pixels wide.
  function makeView({ cx, cy, R, yaw = 0, pitch = 0, dist = DIST }) {
    return { cx, cy, R, yaw, pitch, dist, m: turn(yaw, pitch) };
  }

  // Where a point lands: x and y on the canvas, k how much bigger (near) or smaller (far)
  // it looks, z how near it is (above 0 is on sir's side of the core).
  function project(view, x, y, z) {
    const { m } = view;
    const px = m[0] * x + m[3] * y + m[6] * z;
    const py = m[1] * x + m[4] * y + m[7] * z;
    const pz = m[2] * x + m[5] * y + m[8] * z;
    const k = view.dist / Math.max(0.05, view.dist - pz);
    return { x: view.cx + px * view.R * k, y: view.cy - py * view.R * k, k, z: pz };
  }

  // Is the point hidden behind the core (a ball of radius r in the middle)?
  function behindCore(view, p, r) {
    if (p.z >= 0) return false;
    const ux = (p.x - view.cx) / (view.R * view.dist);
    const uy = (p.y - view.cy) / (view.R * view.dist);
    const lean = ux * ux + uy * uy; // how far off-centre the line of sight runs
    return view.dist * view.dist * (lean / (1 + lean)) < r * r;
  }

  // Where each region sits: around the core at its own angle, every other one nearer or
  // farther, which spreads the eight of them evenly over the ball.
  function regionSpot(region, i, radius = 0.9) {
    const a = (region.angle * Math.PI) / 180;
    const z = i % 2 ? -0.5 : 0.5;
    return { x: Math.cos(a) * 0.87 * radius, y: -Math.sin(a) * 0.87 * radius, z: z * radius };
  }

  // Even points over a ball (a golden spiral): i of n.
  function spiral(i, n) {
    const y = 1 - (2 * (i + 0.5)) / Math.max(1, n);
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.399963229728653;
    return { x: Math.cos(a) * r, y, z: Math.sin(a) * r };
  }

  // The dot under the pointer: the closest one within reach, and of two that nearly tie, the
  // one in front. dots: [{ x, y, z, k }] on the canvas.
  function nearest(dots, x, y, reach = 11) {
    let best = null;
    let score = Infinity;
    for (const d of dots) {
      const far = Math.hypot(d.x - x, d.y - y);
      if (far > reach) continue;
      const s = far - d.z * 2.5;
      if (s < score) { score = s; best = d; }
    }
    return best;
  }

  // Keeps name tags apart and inside an area: boxes { x, y, w, h } (centres) are pushed off each
  // other, a little per pass.
  function spread(boxes, { gap = 6, passes = 12, left = -Infinity, top = -Infinity, right = Infinity, bottom = Infinity } = {}) {
    const out = boxes.map((b) => ({ ...b }));
    for (let n = 0; n < passes; n += 1) {
      let moved = false;
      for (let i = 0; i < out.length; i += 1) {
        for (let j = i + 1; j < out.length; j += 1) {
          const a = out[i]; const b = out[j];
          const ox = (a.w + b.w) / 2 + gap - Math.abs(a.x - b.x);
          const oy = (a.h + b.h) / 2 + gap - Math.abs(a.y - b.y);
          if (ox <= 0 || oy <= 0) continue;
          moved = true;
          if (ox < oy) { const d = (a.x <= b.x ? -ox : ox) / 2; a.x += d; b.x -= d; } else { const d = (a.y <= b.y ? -oy : oy) / 2; a.y += d; b.y -= d; }
        }
      }
      let held = false;
      for (const b of out) {
        const x = clamp(b.x, left + b.w / 2, Math.max(left + b.w / 2, right - b.w / 2));
        const y = clamp(b.y, top + b.h / 2, Math.max(top + b.h / 2, bottom - b.h / 2));
        if (x !== b.x || y !== b.y) { held = true; b.x = x; b.y = y; }
      }
      if (!moved && !held) break;
    }
    return out;
  }

  // The hand on the ball: turns slowly by itself, leans with the pointer, follows a drag and
  // glides on after it, and eases to a stop when it must hold still (reading a dot).
  class Orbit {
    constructor({ yaw = 0, pitch = 0.3, spin = 0.12, zoom = 1, minZoom = 0.6, maxZoom = 3 } = {}) {
      this.home = { yaw, pitch, zoom };
      this.yaw = yaw; this.pitch = pitch; this.zoom = zoom;
      this.spin = spin; // radians a second, on its own
      this.minZoom = minZoom; this.maxZoom = maxZoom;
      this.vy = 0; this.vp = 0; // what is left of a drag
      this.leanX = 0; this.leanY = 0; this.wantX = 0; this.wantY = 0;
      this.pace = 1; // 0 = holding still, 1 = turning at its own speed
      this.wantZoom = zoom;
      this.held = false;
    }

    // The pointer's place over the window, -1 to 1 each way.
    lean(x, y) {
      if (Number.isFinite(x)) this.wantX = clamp(x, -1, 1);
      if (Number.isFinite(y)) this.wantY = clamp(y, -1, 1);
    }

    grab() { this.held = true; this.vy = 0; this.vp = 0; }

    // A drag of dx, dy pixels over dt seconds on a ball R pixels wide.
    drag(dx, dy, R, dt = 1 / 60) {
      if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(R)) return;
      const a = dx / Math.max(40, R); const b = dy / Math.max(40, R);
      this.yaw += a;
      this.pitch = clamp(this.pitch + b, -1.35, 1.35);
      const t = Math.max(Number.isFinite(dt) ? dt : 1 / 60, 1 / 240);
      this.vy = clamp(a / t, -6, 6); this.vp = clamp(b / t, -4, 4);
    }

    drop() { this.held = false; }

    zoomBy(f) { if (Number.isFinite(f) && f > 0) this.wantZoom = clamp(this.wantZoom * f, this.minZoom, this.maxZoom); }

    reset() {
      const turns = Math.round((this.yaw - this.home.yaw) / TAU) * TAU;
      this.yaw = this.home.yaw + (this.yaw - this.home.yaw - turns); // the short way home
      this.vy = 0; this.vp = 0; this.wantZoom = this.home.zoom; this.homing = true;
    }

    // One moment later. speed scales its own turning; hold eases it to a stop.
    step(dt, { speed = 1, hold = false } = {}) {
      const t = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
      const ease4 = 1 - Math.exp(-4 * t);
      this.pace += ((hold || this.held ? 0 : 1) - this.pace) * ease4;
      if (!this.held) {
        this.yaw += this.vy * t; this.pitch = clamp(this.pitch + this.vp * t, -1.35, 1.35);
        const keep = Math.exp(-3.2 * t);
        this.vy *= keep; this.vp *= keep;
        if (this.homing) {
          const k = 1 - Math.exp(-5 * t);
          this.yaw += (this.home.yaw - this.yaw) * k; this.pitch += (this.home.pitch - this.pitch) * k;
          if (Math.abs(this.home.yaw - this.yaw) + Math.abs(this.home.pitch - this.pitch) < 0.01) this.homing = false;
        }
        if (!this.homing) this.yaw += this.spin * speed * this.pace * t;
      } else this.homing = false;
      const lean = 1 - Math.exp(-5 * t);
      this.leanX += (this.wantX - this.leanX) * lean;
      this.leanY += (this.wantY - this.leanY) * lean;
      this.zoom += (this.wantZoom - this.zoom) * (1 - Math.exp(-9 * t));
    }

    // Still settling, so worth drawing at full speed?
    get moving() {
      return this.held || this.homing || Math.abs(this.vy) + Math.abs(this.vp) > 0.02 || Math.abs(this.wantZoom - this.zoom) > 0.003
        || Math.abs(this.wantX - this.leanX) + Math.abs(this.wantY - this.leanY) > 0.02;
    }

    view({ cx, cy, R, leanBy = 0.16 }) {
      return makeView({ cx, cy, R: R * this.zoom, yaw: this.yaw + this.leanX * leanBy * 1.4, pitch: clamp(this.pitch + this.leanY * leanBy, -1.45, 1.45) });
    }
  }

  root.UltronSpace = { DIST, turn, combine, around, makeView, project, behindCore, regionSpot, spiral, nearest, spread, Orbit, clamp };
}(typeof window === 'undefined' ? globalThis : window));
