import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore, titleFrom, cleanTitle, TITLE_MAX } from '../src/chats.js';

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-chats-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('chat title is the first line, squeezed, at most 60 characters', () => {
  assert.equal(titleFrom('  trim my intro clip\nkeep 3 shots'), 'trim my intro clip');
  assert.equal(titleFrom('a'.repeat(80)), `${'a'.repeat(59)}…`);
  assert.equal(titleFrom('   '), 'New chat');
});

test('create, save and reload a chat with its messages and session id', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const chat = store.create('make me a recipe app');
  assert.match(chat.id, /^[0-9a-f-]{36}$/);
  chat.sessionId = 'sess-1';
  chat.messages.push({ role: 'user', text: 'make me a recipe app' });
  store.save(chat);
  const loaded = new ChatStore(dir).get(chat.id);
  assert.equal(loaded.title, 'make me a recipe app');
  assert.equal(loaded.sessionId, 'sess-1');
  assert.equal(loaded.messages.length, 1);
}));

test('list shows the most recently updated chat first', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const a = store.create('first');
  const b = store.create('second');
  a.messages.push({ role: 'user', text: 'again' });
  store.save(a, Date.parse('2030-01-01'));
  store.save(b, Date.parse('2029-01-01'));
  assert.deepEqual(store.list().map((c) => c.title), ['first', 'second']);
}));

test('ids that are not ours cannot reach other files', () => withDir((dir) => {
  writeFileSync(join(dir, 'config.json'), '{"apiKey":"x"}');
  const store = new ChatStore(join(dir, 'chats'));
  assert.equal(store.get('../config'), null);
  assert.equal(store.get('..\\config'), null);
  assert.equal(store.delete('../config'), false);
}));

test('delete removes the chat and its list entry', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const c = store.create('temp');
  assert.equal(store.delete(c.id), true);
  assert.equal(store.get(c.id), null);
  assert.equal(store.list().length, 0);
}));

test('a damaged chat list file does not hide the chats that are still on disk', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const a = store.create('first chat');
  const b = store.create('second chat');
  writeFileSync(join(dir, 'index.json'), '{"truncated":');
  const reopened = new ChatStore(dir);
  assert.deepEqual(reopened.list().map((c) => c.title).sort(), ['first chat', 'second chat']);
  // Saving again keeps the recovered chats in the list.
  const c = reopened.create('third chat');
  assert.deepEqual(reopened.list().map((x) => x.title).sort(), ['first chat', 'second chat', 'third chat']);
  // An empty or partial list is repaired from the chat files too.
  writeFileSync(join(dir, 'index.json'), '[]');
  assert.deepEqual(new ChatStore(dir).list().map((x) => x.id).sort(), [a.id, b.id, c.id].sort());
  assert.equal(reopened.get(a.id).title, 'first chat');
}));

test('a chat list with malformed entries is rebuilt from the chat files', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const a = store.create('real chat');
  writeFileSync(join(dir, 'index.json'), JSON.stringify([{ id: a.id, updatedAt: 5 }])); // no title
  let listed = new ChatStore(dir).list();
  assert.deepEqual(listed.map((c) => c.title), ['real chat']);
  assert.ok(Number.isFinite(listed[0].updatedAt));
  writeFileSync(join(dir, 'index.json'), JSON.stringify([{ id: a.id, title: 'real chat', updatedAt: 'soon' }]));
  listed = new ChatStore(dir).list();
  assert.equal(listed[0].title, 'real chat');
  assert.ok(typeof listed[0].updatedAt === 'number' && Number.isFinite(listed[0].updatedAt));
}));

test('damaged chat files are skipped, not listed or returned', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const good = store.create('real chat');
  const badId = '11111111-2222-4333-8444-555555555555';
  writeFileSync(join(dir, `${badId}.json`), '{"messages":[]}');
  writeFileSync(join(dir, '22222222-2222-4333-8444-555555555555.json'), '[]');
  writeFileSync(join(dir, '33333333-2222-4333-8444-555555555555.json'), '5');
  const listed = new ChatStore(dir).list();
  assert.deepEqual(listed.map((c) => c.title), ['real chat']);
  assert.equal(new ChatStore(dir).get(badId), null);
  assert.equal(new ChatStore(dir).get(good.id).title, 'real chat');
}));

test('cached chats and list entries are detached copies', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const chat = store.create('original');
  chat.messages.push({ role: 'user', text: 'saved' });
  store.save(chat);
  const one = store.get(chat.id);
  assert.equal(one.messages.length, 1);
  one.title = 'dirty';
  one.messages.push({ role: 'user', text: 'unsaved' });
  const two = store.get(chat.id);
  assert.equal(two.title, 'original', 'unsaved changes do not leak through the cache');
  assert.equal(two.messages.length, 1);
  const listed = store.list();
  listed[0].title = 'changed in the sidebar';
  listed.push({ id: 'junk' });
  assert.deepEqual(store.list().map((c) => c.title), ['original'], 'list callers cannot change the cached index');
  chat.title = 'after save';
  assert.equal(store.get(chat.id).title, 'original', 'saving then editing the live object does not mutate the cache');
}));

test('a cached chat reloads after an external edit or delete, even with the same size', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const chat = store.create('first');
  const file = join(dir, `${chat.id}.json`);
  assert.equal(store.get(chat.id).title, 'first');
  // Same byte length and same updatedAt: only the file identity tells them apart.
  const changed = readFileSync(file, 'utf8').replace('"first"', '"other"');
  assert.notEqual(changed, readFileSync(file, 'utf8'));
  // Windows updates file times on the system clock tick (~16 ms): wait one tick so
  // the same-size edit gets a new mtimeNs/ctimeNs (this is what a later edit sees).
  const spin = Date.now();
  while (Date.now() - spin < 35) { /* wait one clock tick */ }
  writeFileSync(file, changed);
  assert.equal(store.get(chat.id).title, 'other');
  rmSync(file);
  assert.equal(store.get(chat.id), null, 'a deleted file is not served from the cache');
}));

test('pin a chat: it persists, stays in place in time, and unpin works', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const a = store.create('first');
  const b = store.create('second');
  a.messages.push({ role: 'user', text: 'keep me' });
  store.save(a, Date.parse('2030-01-01'));
  store.save(b, Date.parse('2029-01-01'));
  const before = store.get(b.id);
  const entry = store.setPinned(b.id, true);
  assert.equal(entry.id, b.id);
  assert.equal(entry.pinned, true);
  assert.equal(entry.updatedAt, before.updatedAt, 'pinning does not change updatedAt');
  assert.equal(entry.title, 'second');
  assert.deepEqual(store.get(b.id).messages, []);
  // A fresh store on the same folder sees the pin.
  const reopened = new ChatStore(dir);
  assert.equal(reopened.get(b.id).pinned, true);
  assert.equal(reopened.get(b.id).updatedAt, before.updatedAt);
  assert.equal(reopened.get(a.id).pinned, false);
  assert.deepEqual(reopened.get(a.id).messages, [{ role: 'user', text: 'keep me' }]);
  assert.deepEqual(reopened.list().map((c) => [c.title, c.pinned]), [['second', true], ['first', false]]);
  // Unpin: the newer chat is first again.
  const unpinned = reopened.setPinned(b.id, false);
  assert.equal(unpinned.pinned, false);
  assert.equal(new ChatStore(dir).get(b.id).pinned, false);
  assert.deepEqual(new ChatStore(dir).list().map((c) => c.title), ['first', 'second']);
  assert.equal(reopened.setPinned('00000000-0000-4000-8000-000000000000', true), null);
  assert.equal(reopened.setPinned('../config', true), null);
}));

test('pinned chats sort first, then the most recently updated first', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const old = store.create('old');
  const mid = store.create('mid');
  const recent = store.create('recent');
  store.save(old, Date.parse('2028-01-01'));
  store.save(mid, Date.parse('2029-01-01'));
  store.save(recent, Date.parse('2030-01-01'));
  store.setPinned(old.id, true);
  assert.deepEqual(store.list().map((c) => c.title), ['old', 'recent', 'mid']);
  store.setPinned(mid.id, true);
  assert.deepEqual(store.list().map((c) => c.title), ['mid', 'old', 'recent']);
  // Pinned chats stay first after a new reply moves another chat to the top.
  store.save(recent, Date.parse('2031-01-01'));
  assert.deepEqual(store.list().map((c) => c.title), ['mid', 'old', 'recent']);
  store.setPinned(mid.id, false);
  assert.deepEqual(store.list().map((c) => c.title), ['old', 'recent', 'mid']);
}));

test('rename a chat: whitespace is squeezed, updatedAt stays, and it persists', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const c = store.create('untitled');
  c.messages.push({ role: 'user', text: 'hello' });
  store.save(c, Date.parse('2030-06-01'));
  const before = store.get(c.id);
  const entry = store.rename(c.id, '  My   trade\n  plan  ');
  assert.equal(entry.title, 'My trade plan');
  assert.equal(entry.updatedAt, before.updatedAt, 'renaming does not change updatedAt');
  const reopened = new ChatStore(dir);
  assert.equal(reopened.get(c.id).title, 'My trade plan');
  assert.equal(reopened.get(c.id).updatedAt, before.updatedAt);
  assert.deepEqual(reopened.get(c.id).messages, [{ role: 'user', text: 'hello' }]);
  assert.equal(reopened.list()[0].title, 'My trade plan');
  // A pin and a rename work together.
  store.setPinned(c.id, true);
  store.rename(c.id, 'Pinned plan');
  const again = new ChatStore(dir).get(c.id);
  assert.equal(again.pinned, true);
  assert.equal(again.title, 'Pinned plan');
  // The longest allowed name is kept whole.
  const long = `x`.repeat(TITLE_MAX);
  assert.equal(store.rename(c.id, long).title.length, TITLE_MAX);
  assert.equal(store.rename('00000000-0000-4000-8000-000000000000', 'nobody'), null);
  assert.equal(store.rename('../config', 'nope'), null);
}));

test('renaming a system chat keeps its hidden prefix (Upgrade, Scheduled, Watcher)', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const up = store.create('Upgrade: Add a clock', { system: true });
  const sc = store.create('Scheduled · Morning brief', { system: true });
  const wa = store.create('Watcher · Downloads', { system: true });
  const normal = store.create('plain chat');
  assert.equal(store.rename(up.id, 'Add a big clock').title, 'Upgrade: Add a big clock');
  assert.equal(store.rename(sc.id, 'Evening brief').title, 'Scheduled · Evening brief');
  assert.equal(store.rename(wa.id, 'Inbox folder').title, 'Watcher · Inbox folder');
  assert.equal(store.rename(normal.id, 'Just a chat').title, 'Just a chat');
  const again = new ChatStore(dir);
  assert.equal(again.get(up.id).title, 'Upgrade: Add a big clock');
  assert.equal(again.get(sc.id).title, 'Scheduled · Evening brief');
  assert.equal(again.get(wa.id).title, 'Watcher · Inbox folder');
  assert.equal(again.list().find((c) => c.id === up.id).title, 'Upgrade: Add a big clock');
}));

test('user titles cannot spoof system chats or continuation suffixes', () => withDir((dir) => {
  const store = new ChatStore(dir);
  assert.equal(cleanTitle('Upgrade: my normal chat'), 'my normal chat');
  assert.equal(cleanTitle('Scheduled · Watcher · notes'), 'notes');
  assert.equal(cleanTitle('Watcher · notes · continued'), 'notes');
  assert.equal(cleanTitle('notes · continued · continued'), 'notes');
  assert.throws(() => cleanTitle('Upgrade: '), /cannot be empty/i);
  assert.equal(titleFrom('Upgrade: hello there'), 'hello there');
  assert.equal(titleFrom('Scheduled · daily plan'), 'daily plan');
  assert.equal(titleFrom('my notes · continued'), 'my notes');
  assert.equal(titleFrom('Upgrade: '), 'New chat');
  const normal = store.create('plain chat');
  assert.equal(store.rename(normal.id, 'Upgrade: my normal chat').title, 'my normal chat');
  assert.equal(store.rename(normal.id, 'Watcher · fake task').title, 'fake task');
  assert.equal(store.rename(normal.id, 'Scheduled · Watcher · notes · continued').title, 'notes');
  const up = store.create('Upgrade: Add a clock', { system: true });
  assert.equal(store.rename(up.id, 'Upgrade: Add a clock!').title, 'Upgrade: Add a clock!');
  assert.equal(store.rename(up.id, 'Upgrade: Upgrade: twice').title, 'Upgrade: twice');
  const reopened = new ChatStore(dir);
  assert.equal(reopened.get(normal.id).title, 'notes');
}));

test('rename rejects an empty, too long or non-text title and changes nothing', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const c = store.create('keep this name');
  assert.throws(() => store.rename(c.id, ''), /cannot be empty/i);
  assert.throws(() => store.rename(c.id, '   \n\t  '), /cannot be empty/i);
  assert.throws(() => store.rename(c.id, 'y'.repeat(TITLE_MAX + 1)), /80 characters or fewer/);
  assert.throws(() => store.rename(c.id, 42), /must be text/i);
  assert.throws(() => store.rename(c.id, null), /must be text/i);
  assert.throws(() => store.rename(c.id, { title: 'x' }), /must be text/i);
  assert.equal(cleanTitle('  a   b  '), 'a b');
  assert.equal(new ChatStore(dir).get(c.id).title, 'keep this name');
}));

test('an old index file without pinned still loads without a rebuild, and rebuilds keep pins', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const a = store.create('alpha');
  const b = store.create('beta');
  store.save(a, Date.parse('2028-01-01'));
  store.save(b, Date.parse('2029-01-01'));
  // An index as an older ULTRON wrote it: no pinned field, plus a marker field.
  const oldIndex = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')).map(({ pinned, ...rest }) => ({ ...rest, marker: 'kept' }));
  writeFileSync(join(dir, 'index.json'), JSON.stringify(oldIndex));
  const reopened = new ChatStore(dir);
  const listed = reopened.list();
  assert.deepEqual(listed.map((c) => [c.title, c.pinned]), [['beta', false], ['alpha', false]]);
  assert.equal(listed[0].marker, 'kept', 'the old index was used, not rebuilt');
  // Pin, then damage the index: a rebuild from the chat files keeps the pin and the order.
  reopened.setPinned(a.id, true);
  writeFileSync(join(dir, 'index.json'), '{broken');
  const rebuilt = new ChatStore(dir).list();
  assert.deepEqual(rebuilt.map((c) => [c.title, c.pinned]), [['alpha', true], ['beta', false]]);
  assert.equal(rebuilt.every((c) => typeof c.pinned === 'boolean'), true);
  // Malformed entries still force a rebuild, which includes pinned.
  writeFileSync(join(dir, 'index.json'), JSON.stringify([{ id: a.id, updatedAt: 5 }]));
  assert.deepEqual(new ChatStore(dir).list().map((c) => [c.title, c.pinned]), [['alpha', true], ['beta', false]]);
  // Deleting a pinned chat removes it and leaves the others in order.
  assert.equal(reopened.delete(a.id), true);
  assert.deepEqual(new ChatStore(dir).list().map((c) => c.title), ['beta']);
}));

test('a cached index reloads after external edits, new chat files or damage', () => withDir((dir) => {
  const store = new ChatStore(dir);
  const a = store.create('alpha');
  assert.deepEqual(store.list().map((c) => c.title), ['alpha']);
  // A valid external index edit is seen without making a new store.
  writeFileSync(join(dir, 'index.json'), JSON.stringify([{ id: a.id, title: 'alpha renamed', createdAt: a.createdAt, updatedAt: a.updatedAt, sessionId: null }]));
  assert.deepEqual(store.list().map((c) => c.title), ['alpha renamed']);
  // A chat file that appears outside the store is found and added to the index.
  const bId = '12345678-1234-1234-1234-123456789abc';
  writeFileSync(join(dir, `${bId}.json`), JSON.stringify({ id: bId, title: 'beta', createdAt: 1, updatedAt: a.updatedAt + 5000, messages: [] }));
  assert.deepEqual(store.list().map((c) => c.title), ['beta', 'alpha'], 'a new chat file rebuilds the list from the chat files');
  // Damage to the index is rebuilt from the chat files, even with a warm cache.
  writeFileSync(join(dir, 'index.json'), '{broken');
  assert.deepEqual(store.list().map((c) => c.title), ['beta', 'alpha']);
}));
