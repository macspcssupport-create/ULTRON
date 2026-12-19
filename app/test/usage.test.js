import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addUsage, localDate, UsageStore } from '../src/usage.js';

const A = { input: 100, output: 50, thinking: 10, cacheRead: 1000, cacheWrite: 20, costUsd: 0.01, contextWindow: 1000000, context: 1120 };
const B = { input: 5, output: 7, thinking: 0, cacheRead: 3000, cacheWrite: 0, costUsd: 0.002, contextWindow: 1000000, context: 3005 };

test('usage adds field by field; the latest context wins', () => {
  assert.deepEqual(addUsage(A, B), { input: 105, output: 57, thinking: 10, cacheRead: 4000, cacheWrite: 20, costUsd: 0.012, contextWindow: 1000000, context: 3005 });
  assert.deepEqual(addUsage(undefined, A), A);
});

test('daily usage is kept per date and survives a reload', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-usage-'));
  try {
    const f = join(dir, 'usage.json');
    const s = new UsageStore(f);
    s.add('2026-12-14', A);
    s.add('2026-12-14', B);
    s.add('2026-12-15', B);
    const again = new UsageStore(f);
    assert.equal(again.day('2026-12-14').output, 57);
    assert.equal(again.day('2026-12-15').output, 7);
    assert.equal(again.day('2026-12-16').output, 0, 'an empty day is zeros');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('usage ignores bad numbers and keeps the latest valid context', () => {
  const out = addUsage(
    { input: -5, output: NaN, costUsd: Infinity, cacheRead: '10', contextWindow: 1000, context: 12 },
    { input: '7', thinking: 3, costUsd: 0.002, contextWindow: 0, context: 0 },
  );
  assert.deepEqual(out, { input: 7, output: 0, thinking: 3, cacheRead: 10, cacheWrite: 0, costUsd: 0.002, contextWindow: 1000, context: 0 });
  assert.deepEqual(addUsage(undefined, { output: -3, costUsd: 'oops', input: '4' }), { input: 4, output: 0, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextWindow: 0, context: 0 });
  assert.deepEqual(addUsage(null, undefined), { input: 0, output: 0, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextWindow: 0, context: 0 });
});

test('localDate uses the PC day and tolerates invalid input', () => {
  assert.equal(localDate(new Date(2026, 11, 14, 12)), '2026-12-14');
  assert.equal(localDate('2026-12-14T12:00:00'), '2026-12-14');
  assert.match(localDate(new Date('not a date')), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(localDate(null), /^\d{4}-\d{2}-\d{2}$/);
});

test('daily usage survives damaged files, bad fields and invalid dates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-usage-'));
  try {
    const f = join(dir, 'usage.json');
    writeFileSync(f, '{not json');
    let s = new UsageStore(f);
    assert.equal(s.day('2026-12-14').output, 0, 'corrupt JSON reads as zero');
    s.add('2026-12-14', { output: 5, costUsd: 0.01 });
    assert.equal(s.day('2026-12-14').output, 5);

    writeFileSync(f, JSON.stringify({ '2026-12-13': { output: -4, costUsd: 'oops', input: 2 } }));
    s = new UsageStore(f);
    const cleaned = s.day('2026-12-13');
    assert.equal(cleaned.output, 0);
    assert.equal(cleaned.costUsd, 0);
    assert.equal(cleaned.input, 2, 'valid fields in an old file still count');
    assert.equal(s.day('2026-02-30').output, 0, 'an impossible date is not looked up');

    const before = JSON.parse(readFileSync(f, 'utf8'));
    s.add('not-a-date', { output: 2 });
    const after = JSON.parse(readFileSync(f, 'utf8'));
    assert.notDeepEqual(after, before);
    assert.equal(s.day(localDate()).output, 2, 'an invalid date falls back to today');

    writeFileSync(f, '[]');
    s = new UsageStore(f);
    assert.equal(s.day('2026-12-14').output, 0, 'a non-object file reads as zero');
    s.add('2026-12-14', { output: 1 });
    assert.equal(s.day('2026-12-14').output, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
