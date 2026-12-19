import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/chats.js';
import { cleanQuery, searchTerms, messageText, searchChats } from '../src/search.js';

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-search-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
}

test('cleanQuery collapses spaces, trims and caps a query at 200 characters', () => {
  assert.equal(cleanQuery('  blue   sky  '), 'blue sky');
  assert.equal(cleanQuery(null), '');
  assert.equal(cleanQuery(undefined), '');
  assert.equal(cleanQuery(42), '42');
  assert.equal(cleanQuery('x'.repeat(500)).length, 200);
});

test('searchTerms keeps quoted phrases together and ignores case and repeats', () => {
  assert.deepEqual(searchTerms('BLUE  SKY blue'), ['blue', 'sky']);
  assert.deepEqual(searchTerms('"dark mode" target'), ['dark mode', 'target']);
  assert.deepEqual(searchTerms('"unfinished phrase'), ['unfinished', 'phrase']);
  assert.deepEqual(searchTerms('   '), []);
  assert.deepEqual(searchTerms('a a b'), ['a', 'b']);
});

test('messageText reads user text and answer text only, never thoughts or tool output', () => {
  assert.equal(messageText({ role: 'user', text: 'buy milk' }), 'buy milk');
  assert.equal(messageText({ role: 'user', text: 42 }), '');
  assert.equal(messageText(null), '');
  assert.equal(messageText({
    role: 'assistant',
    segments: [
      { type: 'thought', text: 'secret zebra thought' },
      { type: 'text', text: 'First answer.' },
      { type: 'tool', name: 'web_search', output: 'zebra tool output' },
      { type: 'text', text: 'Second answer.' },
      { type: 'text', text: 7 },
    ],
  }), 'First answer.\nSecond answer.');
  assert.equal(messageText({ role: 'assistant', error: 'Rate limited' }), 'Rate limited');
});

test('searchChats finds words in message bodies with snippets, roles and message indexes', () => withDir(async (dir) => {
  const store = new ChatStore(dir);
  const a = store.create('Trip photo plan');
  a.messages.push(
    { role: 'user', text: 'plan the blue photo for tomorrow' },
    { role: 'assistant', segments: [{ type: 'thought', text: 'zebra thought' }, { type: 'text', text: 'Use a 15 mm lens and a 30 second timer.' }] },
  );
  store.save(a, 1000);
  const b = store.create('Recipe notes');
  b.messages.push(
    { role: 'user', text: 'buy a Lamborghini poster' },
    { role: 'assistant', segments: [{ type: 'text', text: 'The Temerario costs about $386,649 in the USA.' }] },
  );
  store.save(b, 2000);

  const one = searchChats(store, 'temerario');
  assert.equal(one.query, 'temerario');
  assert.deepEqual(one.terms, ['temerario']);
  assert.equal(one.total, 1);
  assert.equal(one.chats, 1);
  assert.equal(one.more, false);
  assert.equal(one.hits.length, 1);
  assert.equal(one.hits[0].chatId, b.id);
  assert.equal(one.hits[0].title, 'Recipe notes');
  assert.equal(one.hits[0].index, 1);
  assert.equal(one.hits[0].role, 'assistant');
  assert.match(one.hits[0].snippet, /Temerario costs about/);

  // Case does not matter, and more than one chat can match.
  const many = searchChats(store, 'blue');
  assert.deepEqual(many.hits.map((h) => h.chatId), [a.id]);
  assert.equal(many.hits[0].role, 'user');
  assert.equal(many.hits[0].index, 0);

  // Every word must be in the same message; the thought and tool parts never match.
  const lens = searchChats(store, 'lens 15');
  assert.equal(lens.total, 1);
  assert.equal(lens.hits[0].role, 'assistant');
  assert.deepEqual(searchChats(store, 'lens 99').hits, []);
  assert.deepEqual(searchChats(store, 'zebra').hits, [], 'thoughts are not searched');
  assert.deepEqual(searchChats(store, 'lamborghini temerario').hits, [], 'words in different messages do not combine');
  assert.deepEqual(searchChats(store, '"mm lens"').hits.length, 1, 'a quoted phrase matches in order');
  assert.deepEqual(searchChats(store, '"lens mm"').hits, [], 'a quoted phrase keeps its order');
}));

test('searchChats lists the newest match first, caps results and still counts every match', () => withDir(async (dir) => {
  const store = new ChatStore(dir);
  const c = store.create('Long chat');
  for (let i = 0; i < 6; i += 1) c.messages.push({ role: i % 2 ? 'assistant' : 'user', ...(i % 2 ? { segments: [{ type: 'text', text: `alpha answer ${i}` }] } : { text: `alpha question ${i}` }) });
  c.messages.push({ role: 'user', text: 'unrelated' });
  store.save(c, 1000);

  const all = searchChats(store, 'alpha');
  assert.equal(all.total, 6);
  assert.equal(all.chats, 1);
  assert.equal(all.hits.length, 3, 'at most three messages per chat');
  assert.equal(all.more, true);
  assert.deepEqual(all.hits.map((h) => h.index), [5, 4, 3], 'newest first');
  assert.equal(all.hits.length <= 3, true);

  const two = searchChats(store, 'alpha', { limit: 2 });
  assert.equal(two.hits.length, 2);
  assert.equal(two.total, 6, 'total counts every match, not only the returned ones');
  assert.equal(two.more, true);

  const zero = searchChats(store, 'alpha', { limit: 0 });
  assert.deepEqual(zero.hits, []);
  assert.equal(zero.total, 0, 'a zero limit returns nothing');
  assert.equal(searchChats(store, 'alpha', { limit: 'nope' }).hits.length, 3, 'a bad limit uses the default');
  assert.equal(searchChats(store, 'alpha', { limit: 999 }).hits.length, 3, 'the per-chat cap still applies');
}));

test('searchChats keeps the store order: pinned chats first, then most recent', () => withDir(async (dir) => {
  const store = new ChatStore(dir);
  const old = store.create('Old');
  old.messages.push({ role: 'user', text: 'shared word old' });
  store.save(old, 1000);
  const fresh = store.create('Fresh');
  fresh.messages.push({ role: 'user', text: 'shared word fresh' });
  store.save(fresh, 3000);
  store.setPinned(old.id, true);
  const r = searchChats(store, 'shared');
  assert.deepEqual(r.hits.map((h) => h.title), ['Old', 'Fresh']);
  assert.equal(r.hits[0].pinned, true);
  assert.equal(r.hits[1].pinned, false);
  assert.equal(r.chats, 2);
}));

test('searchChats makes a short snippet around a match in the middle of a long message', () => withDir(async (dir) => {
  const store = new ChatStore(dir);
  const c = store.create('Long text');
  c.messages.push({ role: 'assistant', segments: [{ type: 'text', text: `${'before '.repeat(80)}needle here${' after'.repeat(80)}` }] });
  store.save(c, 1000);
  const r = searchChats(store, 'needle');
  assert.equal(r.hits.length, 1);
  const s = r.hits[0].snippet;
  assert.match(s, /needle here/);
  assert.ok(s.startsWith('…') && s.endsWith('…'));
  assert.ok(s.length <= 162, `snippet is short: ${s.length}`);
}));

test('queries with punctuation and regex characters are matched as plain text', () => withDir(async (dir) => {
  const store = new ChatStore(dir);
  const c = store.create('Code');
  c.messages.push({ role: 'user', text: 'Does C++ (draft) use a.b[0]?' });
  store.save(c, 1000);
  assert.equal(searchChats(store, 'C++').hits.length, 1);
  assert.equal(searchChats(store, '(draft)').hits.length, 1);
  assert.equal(searchChats(store, 'a.b[0]').hits.length, 1);
  assert.equal(searchChats(store, 'a+b').hits.length, 0);
  assert.doesNotThrow(() => searchChats(store, '([{'));
}));

test('searchChats tolerates empty, missing and damaged data', () => withDir(async (dir) => {
  const store = new ChatStore(dir);
  assert.deepEqual(searchChats(store, 'anything'), { query: 'anything', terms: ['anything'], hits: [], total: 0, chats: 0, more: false });
  assert.equal(searchChats(store, '   ').hits.length, 0);
  assert.equal(searchChats(null, 'x').hits.length, 0);
  assert.equal(searchChats({}, 'x').hits.length, 0);
  assert.equal(searchChats({ list: () => { throw new Error('broken'); }, get: () => null }, 'x').hits.length, 0);
  assert.equal(searchChats({ list: () => 'nope', get: () => null }, 'x').hits.length, 0);

  const stub = {
    list: () => [{ id: 'bad', title: 'Bad chat', updatedAt: 5 }, { id: 'missing' }, null, { title: 'no id' }],
    get: (id) => (id === 'bad' ? {
      id: 'bad', title: 'Bad chat',
      messages: [null, { role: 'user' }, { role: 'user', text: 123 }, { role: 'assistant', segments: 'nope' }, { role: 'user', text: 'Zebra crossing' }, { role: 'assistant', segments: [{ type: 'text', text: 'a zebra answer' }, null] }],
    } : null),
  };
  const r = searchChats(stub, 'zebra');
  assert.equal(r.total, 2);
  assert.deepEqual(r.hits.map((h) => h.index), [5, 4]);
}));
