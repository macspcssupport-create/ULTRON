// Runs the REAL scripts/hands.ps1 (Windows only) through HandsHelper, with observation
// commands only: nothing here moves the mouse, clicks, types or changes the window in front.
// Its main job is to catch a C# compile error in the helper's Add-Type block.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HandsHelper } from '../src/hands.js';

const SCRIPT = fileURLToPath(new URL('../scripts/hands.ps1', import.meta.url));
const skip = process.platform !== 'win32' ? 'Windows only' : false;

let helper = null;
const dir = skip ? null : mkdtempSync(join(tmpdir(), 'ultron-hands-real-'));
const real = () => {
  helper ||= new HandsHelper({
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
    readyTimeoutMs: 60_000,
  });
  return helper;
};

after(() => {
  helper?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('real helper: starts (the C# compiles) and reports the screen and the cursor', { skip, timeout: 90_000 }, async () => {
  const s = await real().call('screen');
  assert.ok(s.primary.width > 0 && s.primary.height > 0);
  assert.ok(s.virtual.width >= s.primary.width);
  const c = await real().call('cursor');
  assert.ok(Number.isFinite(c.x) && Number.isFinite(c.y));
});

test('real helper: capture writes a png and a jpeg with a 32x18 grayscale thumbnail', { skip, timeout: 60_000 }, async () => {
  const s = await real().call('screen');
  const b = s.primary;
  const outW = Math.min(b.width, 640);
  const outH = Math.max(1, Math.round((b.height * outW) / b.width));
  const common = { left: b.left, top: b.top, width: b.width, height: b.height, outW, outH };
  const png = join(dir, 'a.png');
  const jpg = join(dir, 'b.jpg');
  const rp = await real().call('capture', { ...common, path: png, format: 'png' });
  const rj = await real().call('capture', { ...common, path: jpg, format: 'jpeg', quality: 60 });
  assert.deepEqual([...readFileSync(png).subarray(1, 4)], [0x50, 0x4e, 0x47], 'png signature');
  assert.deepEqual([...readFileSync(jpg).subarray(0, 2)], [0xff, 0xd8], 'jpeg signature');
  assert.ok(statSync(png).size > 100 && statSync(jpg).size > 100);
  for (const r of [rp, rj]) {
    assert.equal(typeof r.thumb, 'string');
    assert.equal(Buffer.from(r.thumb, 'base64').length, 32 * 18);
  }
});

test('real helper: windows lists visible windows', { skip, timeout: 30_000 }, async () => {
  const r = await real().call('windows', { max: 40 });
  assert.ok(Array.isArray(r.windows));
  assert.ok(r.windows.length <= 40);
  for (const w of r.windows) {
    assert.equal(typeof w.title, 'string');
    assert.ok(Array.isArray(w.rect) && w.rect.length === 4);
  }
});

test('real helper: uia lists controls of the window in front', { skip, timeout: 60_000 }, async () => {
  const r = await real().call('uia', { max: 5 });
  assert.ok(Array.isArray(r.elements));
  assert.ok(r.elements.length <= 5);
  for (const e of r.elements) assert.ok(Array.isArray(e.rect) && e.rect.length === 4);
  assert.equal(typeof r.total, 'number');
});

test('real helper: ocr reads text, or says OCR is not available', { skip, timeout: 60_000 }, async () => {
  try {
    const r = await real().call('ocr', {});
    assert.ok(Array.isArray(r.lines));
    for (const l of r.lines) {
      assert.equal(typeof l.text, 'string');
      assert.ok(Array.isArray(l.rect) && l.rect.length === 4);
    }
  } catch (e) {
    assert.match(e.message, /OCR isn't available|OCR/i);
  }
});
