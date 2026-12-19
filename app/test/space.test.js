import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../public/space.js';

const S = globalThis.UltronSpace;
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e;

test('the core is where the view says, and a nearer point looks bigger than a far one', () => {
  const v = S.makeView({ cx: 300, cy: 200, R: 100 });
  const core = S.project(v, 0, 0, 0);
  assert.deepEqual([core.x, core.y, core.k], [300, 200, 1]);
  const front = S.project(v, 0.5, 0, 0.8);
  const back = S.project(v, 0.5, 0, -0.8);
  assert.ok(front.k > 1.2 && back.k < 0.85, `front ${front.k}, back ${back.k}`);
  assert.ok(front.x - 300 > back.x - 300, 'the same step sideways is wider up close');
  assert.ok(S.project(v, 0, 0.5, 0).y < 200, 'up is up on the screen');
});

test('half a turn swaps left and right, front and back; looking down lifts what is behind', () => {
  const half = S.makeView({ cx: 0, cy: 0, R: 100, yaw: Math.PI });
  const p = S.project(half, 0.5, 0, 0.3);
  assert.ok(p.x < 0 && near(p.z, -0.3));
  const down = S.makeView({ cx: 0, cy: 0, R: 100, pitch: 0.5 });
  assert.ok(S.project(down, 0, 0, -1).y < S.project(down, 0, 0, 1).y);
});

test('turning never stretches: a spun part stays the same size', () => {
  const m = S.combine(S.turn(0.7, -0.4), S.around([1, 2, 3], 1.9));
  for (let c = 0; c < 3; c += 1) assert.ok(near(Math.hypot(m[c * 3], m[c * 3 + 1], m[c * 3 + 2]), 1, 1e-9));
  const one = S.combine(S.turn(0.7, -0.4), S.turn(0, 0));
  S.turn(0.7, -0.4).forEach((x, i) => assert.ok(near(x, one[i])));
});

test('only what is behind the core is hidden by it', () => {
  const v = S.makeView({ cx: 0, cy: 0, R: 100 });
  assert.equal(S.behindCore(v, S.project(v, 0, 0, -0.9), 0.2), true);
  assert.equal(S.behindCore(v, S.project(v, 0, 0, 0.9), 0.2), false, 'in front');
  assert.equal(S.behindCore(v, S.project(v, 0.6, 0, -0.9), 0.2), false, 'beside it');
});

test('the eight regions are spread evenly in depth, none on top of another', () => {
  const spots = [-90, -42, 4, 48, 92, 136, 182, 226].map((angle, i) => S.regionSpot({ angle }, i, 1));
  for (let i = 0; i < 8; i += 1) {
    for (let j = i + 1; j < 8; j += 1) {
      const [a, b] = [spots[i], spots[j]];
      const dot = (a.x * b.x + a.y * b.y + a.z * b.z) / (Math.hypot(a.x, a.y, a.z) * Math.hypot(b.x, b.y, b.z));
      assert.ok(Math.acos(dot) > 1.1, `regions ${i} and ${j} are ${((Math.acos(dot) * 180) / Math.PI).toFixed(0)} degrees apart`);
    }
  }
  assert.ok(spots[0].y > 0.8, 'memory stays on top');
});

test('the pointer picks the closest dot, and the one in front when two nearly tie', () => {
  const dots = [{ id: 'far', x: 100, y: 100, z: -0.8 }, { id: 'near', x: 102, y: 100, z: 0.8 }, { id: 'other', x: 108, y: 100, z: 1 }];
  assert.equal(S.nearest(dots, 101, 100).id, 'near');
  assert.equal(S.nearest(dots, 108, 100).id, 'other');
  assert.equal(S.nearest(dots, 400, 400), null);
});

test('name tags never overlap and stay inside their area', () => {
  const boxes = Array.from({ length: 8 }, (_, i) => ({ x: 400 + (i % 3) * 20, y: 300 + i * 6, w: 150, h: 40 }));
  const out = S.spread(boxes, { gap: 6, passes: 200, left: 0, top: 80, right: 1000, bottom: 700 });
  for (let i = 0; i < out.length; i += 1) {
    const a = out[i];
    assert.ok(a.x - 75 >= -0.01 && a.x + 75 <= 1000.01 && a.y - 20 >= 79.99 && a.y + 20 <= 700.01);
    for (let j = i + 1; j < out.length; j += 1) {
      const b = out[j];
      assert.ok(Math.abs(a.x - b.x) >= 149.9 || Math.abs(a.y - b.y) >= 39.9, `${i} and ${j} overlap`);
    }
  }
  assert.equal(boxes[0].x, 400, 'the boxes given are not changed');
});

test('the ball turns by itself, stops while a dot is read, and goes on after', () => {
  const o = new S.Orbit({ spin: 0.5 });
  const run = (sec, opts) => { for (let i = 0; i < sec * 60; i += 1) o.step(1 / 60, opts); return o.yaw; };
  const a = run(1);
  assert.ok(a > 0.4);
  run(2, { hold: true });
  const held = o.yaw;
  assert.ok(near(run(2, { hold: true }), held, 0.002), 'holding still');
  assert.ok(run(2) > held + 0.5, 'turning again');
});

test('a drag turns it, it glides on and comes to rest, and 0 brings it home the short way', () => {
  const o = new S.Orbit({ yaw: 0.2, pitch: 0.3, spin: 0 });
  o.grab();
  for (let i = 0; i < 10; i += 1) o.drag(12, 4, 120, 1 / 60);
  o.drop();
  const let_go = o.yaw;
  assert.ok(near(let_go, 1.2, 0.01));
  for (let i = 0; i < 240; i += 1) o.step(1 / 60);
  assert.ok(o.yaw > let_go + 0.3, 'it glided');
  assert.equal(o.moving, false, 'and came to rest');
  o.yaw += Math.PI * 4;
  o.zoomBy(2);
  o.reset();
  for (let i = 0; i < 300; i += 1) o.step(1 / 60);
  assert.ok(near(o.yaw, 0.2, 0.02) && near(o.pitch, 0.3, 0.02) && near(o.zoom, 1, 0.02), `${o.yaw} ${o.pitch} ${o.zoom}`);
});

test('it never tips over and never zooms past its limits', () => {
  const o = new S.Orbit({ minZoom: 0.7, maxZoom: 4 });
  for (let i = 0; i < 200; i += 1) { o.drag(0, 50, 100); o.zoomBy(1.5); o.step(1 / 60); }
  assert.ok(o.pitch <= 1.35);
  assert.ok(o.zoom <= 4);
  assert.ok(Math.abs(o.view({ cx: 0, cy: 0, R: 100 }).pitch) < Math.PI / 2);
  for (let i = 0; i < 400; i += 1) { o.zoomBy(0.5); o.step(1 / 60); }
  assert.ok(o.zoom >= 0.7);
});
