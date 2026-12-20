import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HandsHelper, asciiJson, callTimeout } from '../src/hands.js';

const FAKE = fileURLToPath(new URL('./support/fake-hands.mjs', import.meta.url));
const helper = (opts = {}, extra = []) => new HandsHelper({ command: process.execPath, args: [FAKE, ...extra], ...opts });

test('messages to the helper are plain ASCII, so any language survives Windows consoles', () => {
  const s = asciiJson({ text: 'Café → ✓ 日本' });
  assert.match(s, /^[\x20-\x7e]*$/);
  assert.equal(JSON.parse(s).text, 'Café → ✓ 日本');
});

test('calls get answers; errors come back as rejections', async () => {
  const h = helper();
  try {
    assert.deepEqual(await h.call('cursor'), { x: 1, y: 2 });
    await assert.rejects(h.call('boom'), /boom failed/);
    const r = await h.call('echo', { text: 'Café ✓' });
    assert.equal(r.text, 'Café ✓');
    assert.match(r.raw, /^[\x20-\x7e]*$/);
  } finally {
    h.stop();
  }
});

test('if the helper dies, the waiting call fails and the next call restarts it', async () => {
  const h = helper();
  try {
    await assert.rejects(h.call('crash'), /stopped/i);
    assert.deepEqual(await h.call('cursor'), { x: 1, y: 2 });
  } finally {
    h.stop();
  }
});

test('a call that takes too long times out', async () => {
  const h = helper();
  try {
    await assert.rejects(h.call('slow', {}, 300), /timed out/i);
  } finally {
    h.stop();
  }
});

test('the helper only starts when something needs it, and says whether it is running', async () => {
  const h = helper();
  try {
    assert.equal(h.isRunning(), false);
    await h.call('cursor');
    assert.equal(h.isRunning(), true);
  } finally {
    h.stop();
  }
  assert.equal(h.isRunning(), false);
});

test('a stuck call puts the helper down and a fresh one takes over (its loop is serial)', async () => {
  const h = helper();
  try {
    const before = (await h.call('pid')).pid;
    const stuck = h.call('slow', { ms: 5000 }, 300);
    const behind = h.call('cursor');
    await assert.rejects(stuck, /timed out on "slow"/);
    await assert.rejects(behind, /stopped/i, 'the call queued behind the stuck one fails at once');
    const after = (await h.call('pid')).pid;
    assert.notEqual(after, before, 'a new helper answered');
  } finally {
    h.stop();
  }
});

test('a short call does not time out while the helper finishes a long one', async () => {
  const h = helper();
  try {
    await h.call('cursor');
    const long = h.call('slow', { ms: 600 }, 5000);
    const short = h.call('cursor', {}, 300); // the clock starts when the helper gets to it
    assert.deepEqual(await short, { x: 1, y: 2 });
    assert.deepEqual(await long, {});
  } finally {
    h.stop();
  }
});

test('a helper that never says it is ready fails instead of hanging', async () => {
  const h = helper({ readyTimeoutMs: 300 }, ['--mute']);
  const t0 = Date.now();
  await assert.rejects(h.call('cursor'), /didn't start.*300 ms/i);
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(h.isRunning(), false);
});

test('stopping the helper fails waiting calls at once', async () => {
  const h = helper();
  await h.call('cursor');
  const waiting = h.call('slow', { ms: 5000 });
  await new Promise((r) => setTimeout(r, 50));
  const t0 = Date.now();
  h.stop();
  await assert.rejects(waiting, /stopped/i);
  assert.ok(Date.now() - t0 < 1000);
});

test('a broken pipe never crashes the core: the call fails and the next one restarts the helper', async () => {
  const h = helper({ log: () => {} });
  try {
    await h.call('cursor');
    // without a listener, an EPIPE on stdin would be an uncaught 'error' event
    h.child.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    h.child.stdin.destroy();
    await assert.rejects(h.call('cursor'), /stopped/i);
    assert.deepEqual(await h.call('cursor'), { x: 1, y: 2 });
  } finally {
    h.stop();
  }
});

test('time limits: typing grows with the text; reading the screen and listing controls get longer', () => {
  const short = callTimeout('text', { text: 'hello' });
  const long = callTimeout('text', { text: 'x'.repeat(2000) });
  assert.ok(long - short >= 2000 * 16, 'at least the time it takes to type');
  assert.ok(long > 30_000, 'longer than the old flat 30 s');
  assert.ok(callTimeout('ocr') >= 30_000);
  assert.ok(callTimeout('uia', { timeoutMs: 20_000 }) > 20_000, 'more than the helper\'s own UI Automation limit');
  assert.equal(callTimeout('window_frame', { mode: 'mini' }), 20_000, 'the strip resize waits for the window to move');
  assert.ok(callTimeout('cursor') <= 15_000);
});

test('time limits: bad or huge values fall back or clamp instead of firing at once', () => {
  assert.equal(callTimeout('uia', { timeoutMs: Infinity }), 22_000);
  assert.equal(callTimeout('uia', { timeoutMs: 1e15 }), 2_147_483_647);
  assert.equal(callTimeout('uia', { timeoutMs: -5 }), 22_000);
  assert.equal(callTimeout('ocr', null), 45_000);
  assert.equal(callTimeout('cursor', { text: 4 }), 15_000);
});

test('asciiJson keeps emoji, Unicode separators and control characters plain ASCII', () => {
  const value = { text: '🚀 café \u2028 \u2029 \u007f \u0000 ✓' };
  const s = asciiJson(value);
  assert.match(s, /^[\x20-\x7e]*$/);
  assert.deepEqual(JSON.parse(s), value);
});

test('missing commands and missing helper programs fail cleanly', async () => {
  const h = new HandsHelper({ command: join(tmpdir(), `ultron-no-hands-${process.pid}`), log: () => {} });
  await assert.rejects(h.call(''), /command is missing/i);
  assert.equal(h.isRunning(), false);
  await assert.rejects(h.call('cursor'), /didn't start|couldn't start|ENOENT/i);
  assert.equal(h.isRunning(), false);
  const idle = helper();
  idle.stop(); // stopping before start is safe
  assert.equal(idle.isRunning(), false);
});
