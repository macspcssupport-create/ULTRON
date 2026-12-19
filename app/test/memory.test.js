import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Memory } from '../src/memory.js';

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-mem-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('remember stores dated facts and skips duplicates', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  assert.equal(m.remember('Sir edits video in the morning session', '2026-12-13'), true);
  assert.equal(m.remember('  sir edits video in the morning session ', '2026-12-14'), false);
  assert.deepEqual(m.list(), [{ date: '2026-12-13', fact: 'Sir edits video in the morning session' }]);
  assert.match(readFileSync(join(dir, 'memory.md'), 'utf8'), /- \[2026-12-13\] Sir edits video/);
}));

test('forget removes every fact containing the words, and says how many', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  m.remember('Favorite breakfast: morning toast', '2026-12-13');
  m.remember('Video exports go to D:\\Edits', '2026-12-13');
  m.remember('Morning session is 2-5 PM ET', '2026-12-13');
  assert.equal(m.forget('morning'), 2);
  assert.deepEqual(m.list().map((x) => x.fact), ['Video exports go to D:\\Edits']);
}));

test('forget matches whole words only, so short words never delete unrelated facts', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  m.remember('I care about my family', '2026-12-13');
  m.remember('My favorite car is a Lamborghini', '2026-12-13');
  m.remember('Has a scar on the left hand', '2026-12-13');
  m.remember('My car is red', '2026-12-13');
  assert.equal(m.forget('car'), 2);
  assert.deepEqual(m.list().map((x) => x.fact), [
    'I care about my family',
    'Has a scar on the left hand',
  ]);
}));

test('forget handles multi-word phrases and punctuation boundaries', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  m.remember('My favorite car is a Lamborghini', '2026-12-13');
  m.remember('Favorite color: green', '2026-12-13');
  m.remember('Car, truck, and bike', '2026-12-13');
  assert.equal(m.forget('favorite car'), 1);
  assert.equal(m.forget('car'), 1);
  assert.deepEqual(m.list().map((x) => x.fact), ['Favorite color: green']);
}));

test('empty facts are refused', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  assert.equal(m.remember('   '), false);
  assert.deepEqual(m.list(), []);
}));

test('a note without a date gets today, on this PC\'s calendar', async () => {
  const { localDate } = await import('../src/usage.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-memory-'));
  try {
    const m = new Memory(join(dir, 'memory.md'));
    m.remember('Skips the first five minutes');
    assert.equal(m.list()[0].date, localDate());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('near duplicates with punctuation or little words are not added twice', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  assert.equal(m.remember('Sir likes the dark theme', '2026-12-13'), true);
  assert.equal(m.remember('  sir likes dark theme!  ', '2026-12-14'), false);
  assert.equal(m.remember('Sir edits video in the morning session.', '2026-12-14'), true);
  assert.equal(m.remember('Sir edits video in the morning session', '2026-12-15'), false);
  assert.equal(m.list().length, 2);
}));

test('close facts that differ in a number, name, or place stay separate', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  assert.equal(m.remember('Morning session starts at 2:00 PM ET', '2026-12-13'), true);
  assert.equal(m.remember('Morning session starts at 3:00 PM ET', '2026-12-13'), true);
  assert.equal(m.remember('Video exports go to D:\\Edits', '2026-12-13'), true);
  assert.equal(m.remember('Video exports go to E:\\Edits', '2026-12-13'), true);
  assert.equal(m.list().length, 4);
}));

test('blank, punctuation-only, and symbol-only facts are refused; Unicode facts work', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  assert.equal(m.remember('   '), false);
  assert.equal(m.remember('...!!!'), false);
  assert.equal(m.remember('🚀🔥'), false);
  assert.equal(m.remember('Preferencia: respuestas cortas, por favor.'), true);
  assert.equal(m.forget('???'), 0);
  assert.deepEqual(m.list().map((x) => x.fact), ['Preferencia: respuestas cortas, por favor.']);
}));

test('forget ignores case and punctuation, and leaves the file alone when nothing matches', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  m.remember('Favorite breakfast: morning toast', '2026-12-13');
  m.remember('Morning session is 2-5 PM ET', '2026-12-13');
  const before = readFileSync(join(dir, 'memory.md'), 'utf8');
  assert.equal(m.forget('  MORNING  '), 2);
  assert.equal(m.forget('morning'), 0);
  assert.equal(m.list().length, 0);
  assert.notEqual(readFileSync(join(dir, 'memory.md'), 'utf8'), before);
}));

test('relevant and search rank by overlap, phrase, preference, and recency', () => withDir((dir) => {
  const m = new Memory(join(dir, 'memory.md'));
  m.remember('Preference: keep answers short', '2026-12-01');
  m.remember('Sir edits video in the morning session', '2026-12-13');
  m.remember('Video edits use the h264 codec', '2026-12-12');
  m.remember('Backups go to E:\\Archive', '2026-12-14');
  const hits = m.relevant('What do you remember about video edits?', 5);
  assert.deepEqual(hits.map((x) => x.fact), ['Video edits use the h264 codec', 'Sir edits video in the morning session']);
  assert.deepEqual(hits[0], { date: '2026-12-12', fact: 'Video edits use the h264 codec' });
  assert.deepEqual(m.search('short answers', 1).map((x) => x.fact), ['Preference: keep answers short']);
  assert.deepEqual(m.relevant('garden', 5), []);
  assert.deepEqual(m.relevant('   ', 5), []);
  assert.deepEqual(m.relevant('video', 0), []);
}));
