import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/chats.js';
import { searchChats } from '../src/recall.js';

function withChats(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-recall-'));
  try {
    const store = new ChatStore(dir);
    const a = store.create('camera plan');
    a.messages.push({ role: 'user', text: 'What lens should I use for the intro?', ts: Date.parse('2026-12-10T15:00:00Z') });
    a.messages.push({ role: 'assistant', segments: [{ type: 'text', text: 'Use a 35-mm lens for the intro so the framing stays clean.' }, { type: 'tool', name: 'Bash' }], ts: Date.parse('2026-12-10T15:00:05Z') });
    store.save(a, Date.parse('2026-12-10T15:00:05Z'));
    const b = store.create('video');
    b.messages.push({ role: 'user', text: 'Compress my clip for Discord', ts: Date.parse('2026-12-11T20:00:00Z') });
    store.save(b, Date.parse('2026-12-11T20:00:00Z'));
    return fn(store);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('recall finds past messages containing all the words, with a snippet and date', () => withChats((store) => {
  const r = searchChats(store, 'lens intro');
  assert.equal(r.length, 2);
  assert.equal(r[0].title, 'camera plan');
  assert.ok(r.every((x) => /lens/i.test(x.snippet) && /intro/i.test(x.snippet)));
  assert.ok(r.some((x) => x.role === 'assistant' && /35-mm lens/.test(x.snippet)));
  assert.equal(r[0].date, '2026-12-10');
}));

test('recall is case-insensitive, honours the limit, and returns nothing for no match', () => withChats((store) => {
  assert.equal(searchChats(store, 'DISCORD').length, 1);
  assert.equal(searchChats(store, 'lens', { limit: 1 }).length, 1);
  assert.deepEqual(searchChats(store, 'pelican'), []);
  assert.deepEqual(searchChats(store, '   '), []);
}));

test('recall can leave out the chat sir is in right now (its question would match itself)', () => withChats((store) => {
  const current = store.list().find((c) => c.title === 'camera plan').id;
  assert.equal(searchChats(store, 'lens intro', { exclude: current }).length, 0);
  assert.equal(searchChats(store, 'clip', { exclude: current }).length, 1);
}));

function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-recall-'));
  try {
    return fn(new ChatStore(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('recall ignores punctuation and case, and folds accents for matching', () => {
  withChats((store) => {
    assert.equal(searchChats(store, 'LENS, intro?').length, 2);
    assert.equal(searchChats(store, '35-mm').length, 1);
  });
  withStore((store) => {
    const c = store.create('Café notes');
    c.messages.push({ role: 'assistant', segments: [{ type: 'text', text: 'Meet at the café — bring the résumé.' }], ts: Date.now() });
    store.save(c);
    const r = searchChats(store, 'CAFE resume');
    assert.equal(r.length, 1);
    assert.match(r[0].snippet, /café/i);
  });
});

test('recall ranks an exact phrase above a newer scattered match', () => withStore((store) => {
  const old = store.create('Launch rules');
  old.messages.push({ role: 'assistant', segments: [{ type: 'text', text: 'The launch rule is simple: finish five quiet days first.' }], ts: Date.parse('2026-11-01T12:00:00Z') });
  store.save(old, Date.parse('2026-11-01T12:00:00Z'));
  const newer = store.create('Daily notes');
  newer.messages.push({ role: 'assistant', segments: [{ type: 'text', text: 'I kept the quiet day log open and counted days later.' }], ts: Date.parse('2026-12-15T12:00:00Z') });
  store.save(newer, Date.parse('2026-12-15T12:00:00Z'));
  const r = searchChats(store, 'quiet days');
  assert.equal(r.length, 2);
  assert.equal(r[0].title, 'Launch rules', 'the exact phrase in the older answer wins');
  assert.equal(r[1].title, 'Daily notes');
}));

test('recall boosts a title match and centers a long quote on the match', () => withStore((store) => {
  const filler = 'word '.repeat(180);
  const a = store.create('Review checklist');
  a.messages.push({ role: 'assistant', segments: [{ type: 'text', text: `${filler}review checklist confirmed ${filler}` }], ts: Date.parse('2026-12-01T12:00:00Z') });
  store.save(a);
  const b = store.create('Random chat');
  b.messages.push({ role: 'assistant', segments: [{ type: 'text', text: 'review checklist confirmed.' }], ts: Date.parse('2026-12-16T12:00:00Z') });
  store.save(b);
  const r = searchChats(store, 'review checklist');
  assert.equal(r[0].title, 'Review checklist', 'title match wins over a newer body match');
  assert.ok(r[0].snippet.length <= 520);
  assert.match(r[0].snippet, /review checklist confirmed/i);
  assert.equal(r[0].snippet.startsWith('…'), true, 'a long quote is centered on the match');
}));

test('recall prefers assistant answers for equal matches and drops exact duplicate quotes', () => withStore((store) => {
  const c = store.create('Buffer question');
  const ts = Date.parse('2026-12-12T12:00:00Z');
  const msg = { role: 'user', text: 'buffer size is five', ts };
  c.messages.push(msg, { ...msg }, { role: 'assistant', segments: [{ type: 'text', text: 'buffer size is five' }], ts });
  store.save(c, ts);
  const r = searchChats(store, 'buffer size');
  assert.equal(r.length, 2, 'the duplicate user quote is removed');
  assert.equal(r[0].role, 'assistant');
  assert.equal(r[1].role, 'user');
}));

test('recall skips damaged messages and segments instead of throwing', () => withStore((store) => {
  const c = store.create('Damaged chat');
  c.messages.push(
    null,
    'not a message',
    { role: 'assistant', segments: [null, { type: 'text', text: 'The pelican plan is ready.' }, 'x', { type: 'text', text: null }], ts: Date.parse('2026-12-12T12:00:00Z') },
    { role: 'assistant', segments: 'oops', ts: Date.parse('2026-12-12T12:01:00Z') },
    { role: 'assistant', segments: [{ type: 'tool', name: 'Bash' }, 42], ts: Date.parse('2026-12-12T12:02:00Z') },
  );
  store.save(c);
  const bad = store.create('Broken list');
  bad.messages = { broken: true };
  store.save(bad);
  const r = searchChats(store, 'pelican plan');
  assert.equal(r.length, 1);
  assert.equal(r[0].title, 'Damaged chat');
  assert.match(r[0].snippet, /pelican plan is ready/i);
  assert.deepEqual(searchChats(store, 'oops'), [], 'a non-array segments field is ignored, not searched');
}));

test('recall needs every word in one message and handles odd input safely', () => withChats((store) => {
  assert.deepEqual(searchChats(store, 'lens clip'), []);
  assert.deepEqual(searchChats(store, 'lens', { limit: 0 }), []);
  assert.equal(searchChats(store, 'lens', { limit: -3 }).length, 0);
  assert.deepEqual(searchChats(store, '???'), []);
}));
