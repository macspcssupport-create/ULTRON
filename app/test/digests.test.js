import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DigestStore, needsDigest, digestInput, extractiveDigest, makeDigest, claudeAllowed, claudeSummarize, Digester, DIGEST_RULES, DIGEST_MODEL } from '../src/digests.js';

const MIN = 60 * 1000;
const user = (text, ts = 1) => ({ role: 'user', text, attachments: [], ts });
const reply = (text, tools = [], ts = 2) => ({ role: 'assistant', id: `r${ts}`, ts, segments: [...tools.map((name) => ({ type: 'tool', name, input: {} })), { type: 'text', text }] });
function talk(n, said = (i) => `question ${i}`, answered = (i) => `answer ${i}`) {
  const m = [];
  for (let i = 0; i < n; i += 1) m.push(user(said(i), i * 2), reply(answered(i), [], i * 2 + 1));
  return m;
}
const chat = (id, messages, updatedAt, title = `Chat ${id}`) => ({ id, title, messages, updatedAt, createdAt: 0 });

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-digests-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a chat is digested once it has a few exchanges and has gone quiet', () => {
  const now = 100 * MIN;
  assert.equal(needsDigest(chat('a', talk(1), 0), null, now), false, 'too short');
  assert.equal(needsDigest(chat('a', talk(2), now - 5 * MIN), null, now), false, 'still being talked in');
  assert.equal(needsDigest(chat('a', talk(2), now - 10 * MIN), null, now), true);
  assert.equal(needsDigest(chat('a', talk(3), now - 30 * MIN), { messages: 4 }, now), false, 'only two new messages');
  assert.equal(needsDigest(chat('a', talk(4), now - 30 * MIN), { messages: 4 }, now), true, 'four new messages');
  assert.equal(needsDigest({ id: 'x' }, null, now), false, 'a chat with no messages list');
  assert.deepEqual(DIGEST_RULES, { minMessages: 4, idleMs: 10 * MIN, minNew: 4, inputChars: 12000, maxPerDay: 40, minHeadroomUsd: 0.05 });
});

test('what the digester reads is short and keeps the start and the newest part', () => {
  const big = chat('a', talk(200, (i) => `question ${i} ${'x'.repeat(300)}`, (i) => `answer ${i} ${'y'.repeat(900)}`), 0, 'Launch plan');
  const input = digestInput(big);
  assert.ok(input.length <= 12000, `${input.length} chars`);
  assert.match(input, /Launch plan/);
  assert.match(input, /question 0 /, 'the first ask stays');
  assert.match(input, /question 199 /, 'the newest ask stays');
  assert.match(input, /earlier exchanges left out/);
  assert.doesNotMatch(input, /y{700}/, 'each answer is clipped');
});

test('the free digest needs no model', () => {
  const c = chat('a', [user('Is the draft ready to send?'), reply('Yes, at 9:33.', ['Bash']), user('Where is the file?'), reply('Saved in the notes folder.')], 0, 'Launch plan');
  const d = extractiveDigest(c);
  assert.match(d, /Launch plan/);
  assert.match(d, /draft ready to send/);
  assert.match(d, /Where is the file\?/);
  assert.match(d, /Saved in the notes folder/);
  assert.match(d, /Bash/);
  assert.ok(d.length <= 600);
  assert.equal(typeof extractiveDigest({ id: 'x', messages: [null, { role: 'user' }] }), 'string');
});

test('the free digest keeps the middle decisions, numbers and errors, and drops filler', () => {
  const c = chat('m', [
    user('Help me plan the launch post.'), reply('Sure, sir.'),
    user('What are you doing next?'), reply('Thanks.'),
    user('I think the draft is too long.'), reply('Changed the plan: set the limit at 1,050 words and cut 2 drafts per day. That keeps the cost under $180.'),
    user('Any problems with the script?'), reply('The script failed with a timeout error in fetch_quotes, so I added a retry.'),
    user('What is left?'), reply('Done, sir.'),
  ], 0, 'Launch plan');
  const d = extractiveDigest(c);
  assert.match(d, /Launch plan/);
  assert.match(d, /Key points:/);
  assert.match(d, /limit at 1,050/);
  assert.match(d, /timeout error in fetch_quotes/);
  assert.doesNotMatch(d, /Sure, sir\./);
  assert.doesNotMatch(d, /Thanks\./);
  assert.doesNotMatch(d, /Done, sir\./);
  assert.ok(d.length <= 600, `${d.length} chars`);
});

test('the free digest handles empty, tiny and long chats deterministically', () => {
  assert.equal(extractiveDigest({ id: 'e', title: '', messages: [] }), 'Untitled chat (0 exchanges).');
  const tiny = extractiveDigest({ id: 's', title: 'Quick note', messages: [user('Remember: I prefer short answers.')] });
  assert.match(tiny, /Quick note \(1 exchange\)\./);
  assert.match(tiny, /I prefer short answers/);
  assert.ok(tiny.length <= 600);
  const blank = extractiveDigest({ id: 'x', messages: [null, { role: 'user' }] });
  assert.ok(blank.length > 0 && blank.length <= 600);

  const messages = [];
  for (let i = 0; i < 30; i += 1) {
    messages.push(user(`Question ${i} about the long plan ${i}`));
    messages.push(reply(i % 3 === 0 ? `Decided step ${i}: set value ${i * 100} and save C:\\work\\file${i}.txt in the plan.` : 'Done, sir.'));
  }
  const c = chat('long', messages, 0, 'A very long chat about the plan');
  const a = extractiveDigest(c);
  const b = extractiveDigest(c);
  assert.equal(a, b, 'the same chat gives the same digest');
  assert.match(a, /A very long chat about the plan/);
  assert.match(a, /Key points: [\s\S]*Decided step/);
  assert.ok((a.match(/Decided step/g) || []).length <= 4, 'keeps only a few key points');
  assert.ok(a.length <= 600, `${a.length} chars`);
});

test('digests come from the local brain first, then Haiku if allowed, then the free digest', async () => {
  const c = chat('a', talk(3), 0);
  const calls = [];
  const local = (ok, text = 'Local digest of the chat about questions.') => ({ available: async () => ok, summarize: async () => { calls.push('local'); return text; } });
  const claude = (ok) => ({ allowed: () => ok, summarize: async () => { calls.push('claude'); return 'Haiku digest of the chat about questions.'; } });

  assert.deepEqual(await makeDigest({ chat: c, mode: 'auto', local: local(true), claude: claude(true) }), { text: 'Local digest of the chat about questions.', by: 'local' });
  assert.deepEqual(calls, ['local']);
  calls.length = 0;
  assert.equal((await makeDigest({ chat: c, mode: 'auto', local: local(false), claude: claude(true) })).by, 'claude');
  assert.equal((await makeDigest({ chat: c, mode: 'auto', local: local(true, ''), claude: claude(true) })).by, 'claude', 'an empty local answer falls through');
  calls.length = 0;
  assert.equal((await makeDigest({ chat: c, mode: 'local', local: local(false), claude: claude(true) })).by, 'extract');
  assert.deepEqual(calls, [], 'local only never asks Claude');
  assert.equal((await makeDigest({ chat: c, mode: 'auto', local: local(false), claude: claude(false) })).by, 'extract');
  assert.equal(await makeDigest({ chat: c, mode: 'auto', local: local(false), claude: claude(false), fallback: false }), null, 'background digests skip the free one');
  const broken = { available: async () => true, summarize: async () => { throw new Error('Ollama closed'); } };
  assert.equal((await makeDigest({ chat: c, mode: 'auto', local: broken, claude: claude(true) })).by, 'claude');
  const claudeDown = { allowed: () => true, summarize: async () => { throw new Error('not logged in'); } };
  assert.equal((await makeDigest({ chat: c, mode: 'auto', local: local(false), claude: claudeDown })).by, 'extract');
});

test('Haiku digests respect the spending limit and the daily cap', () => {
  assert.equal(claudeAllowed({ limitUsd: 0, spentUsd: 99, usedToday: 0 }), true, 'no limit set');
  assert.equal(claudeAllowed({ limitUsd: 5, spentUsd: 4.9, usedToday: 0 }), true);
  assert.equal(claudeAllowed({ limitUsd: 5, spentUsd: 4.96, usedToday: 0 }), false, 'under 5 cents left');
  assert.equal(claudeAllowed({ limitUsd: 5, spentUsd: 6, usedToday: 0 }), false, 'over the limit');
  assert.equal(claudeAllowed({ limitUsd: 0, spentUsd: 0, usedToday: 40 }), false, 'forty a day at most');
});

test('the digest store keeps digests and counts Haiku digests per day', () => withDir((dir) => {
  const file = join(dir, 'digests.json');
  const a = new DigestStore(file);
  a.set('c1', { text: 'About the launch.', by: 'local', at: 5, messages: 8, updatedAt: 4 });
  a.countClaude('2026-12-15');
  a.countClaude('2026-12-15');
  const b = new DigestStore(file);
  assert.equal(b.get('c1').text, 'About the launch.');
  assert.equal(b.get('nope'), null);
  assert.deepEqual(Object.keys(b.all()), ['c1']);
  assert.equal(b.claudeToday('2026-12-15'), 2);
  assert.equal(b.claudeToday('2026-12-16'), 0, 'a new day starts at zero');
}));

test('the digester does one quiet chat per tick and leaves busy chats alone', async () => withDir(async (dir) => {
  const now = 1000 * MIN;
  const all = [chat('busy', talk(3), now - 20 * MIN), chat('new', talk(1), now - 20 * MIN), chat('a', talk(3), now - 30 * MIN), chat('b', talk(3), now - 40 * MIN)];
  let reads = 0;
  const chats = { list: () => all.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })), get: (id) => { reads += 1; return all.find((c) => c.id === id); } };
  const store = new DigestStore(join(dir, 'digests.json'));
  const made = [];
  const d = new Digester({ chats, store, busy: (id) => id === 'busy', now: () => now, make: async (c) => { made.push(c.id); return { text: `Digest of ${c.id}`, by: 'local' }; } });
  await d.tick();
  assert.deepEqual(made, ['a']);
  assert.deepEqual(store.get('a'), { text: 'Digest of a', by: 'local', at: now, messages: 6, updatedAt: now - 30 * MIN });
  await d.tick();
  assert.deepEqual(made, ['a', 'b']);
  reads = 0;
  await d.tick();
  assert.deepEqual(made, ['a', 'b'], 'nothing left to do');
  assert.ok(reads <= 1, `an up-to-date digest needs no chat read (${reads} reads)`);
}));

test('the digester stores nothing when no brain can write a digest', async () => withDir(async (dir) => {
  const all = [chat('a', talk(3), 0)];
  const chats = { list: () => all, get: (id) => all.find((c) => c.id === id) };
  const store = new DigestStore(join(dir, 'digests.json'));
  const d = new Digester({ chats, store, busy: () => false, now: () => 60 * MIN, make: async () => null });
  await d.tick();
  assert.equal(store.get('a'), null);
}));

test('a Haiku digest is one short answer with no tools, and its cost is counted', async () => {
  const seen = [];
  const queryFn = ({ prompt, options }) => (async function* () {
    const first = await prompt[Symbol.asyncIterator]().next();
    seen.push({ text: first.value.message.content.map((c) => c.text).join(''), options });
    yield { type: 'system', subtype: 'init', session_id: 's', model: options.model, tools: [] };
    yield { type: 'assistant', parent_tool_use_id: null, session_id: 's', message: { id: 'm', content: [{ type: 'text', text: 'Sir planned the launch; the draft is ready.' }] } };
    yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.0004, num_turns: 1, session_id: 's', modelUsage: { [options.model]: { inputTokens: 3000, outputTokens: 80, costUSD: 0.0004, contextWindow: 200000 } } };
  })();
  const out = await claudeSummarize({ queryFn, text: 'Chat: Launch plan', cwd: '/work', env: { A: '1' } });
  assert.equal(out.text, 'Sir planned the launch; the draft is ready.');
  assert.equal(out.totals.costUsd, 0.0004);
  assert.equal(out.totals.input, 3000);
  const o = seen[0].options;
  assert.equal(seen[0].text, 'Chat: Launch plan');
  assert.equal(o.model, DIGEST_MODEL);
  assert.equal(DIGEST_MODEL, 'claude-haiku-5-5');
  assert.deepEqual(o.tools, [], 'no tools at all');
  assert.equal(o.maxTurns, 1);
  assert.equal(o.persistSession, false, 'digests leave no session files behind');
  assert.deepEqual(o.settingSources, []);
  assert.ok(o.maxBudgetUsd > 0 && o.maxBudgetUsd <= 0.05);
  assert.equal(o.mcpServers, undefined);
  assert.equal(o.cwd, '/work');
  const failing = () => (async function* () {
    yield { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Not logged in', num_turns: 0, session_id: 's' };
  })();
  await assert.rejects(claudeSummarize({ queryFn: failing, text: 'x' }), /Not logged in/);
});

test('an interactive digest can ask Haiku first', async () => {
  const c = chat('a', talk(3), 0);
  const calls = [];
  const local = { available: async () => true, summarize: async () => { calls.push('local'); return 'Local digest of the chat about questions.'; } };
  const claude = (ok) => ({ allowed: () => ok, summarize: async () => { calls.push('claude'); return 'Haiku digest of the chat about questions.'; } });
  assert.equal((await makeDigest({ chat: c, mode: 'auto', local, claude: claude(true), prefer: 'claude' })).by, 'claude');
  assert.deepEqual(calls, ['claude']);
  calls.length = 0;
  assert.equal((await makeDigest({ chat: c, mode: 'auto', local, claude: claude(false), prefer: 'claude' })).by, 'local', 'not allowed: the local brain');
  calls.length = 0;
  assert.equal((await makeDigest({ chat: c, mode: 'local', local, claude: claude(true), prefer: 'claude' })).by, 'local', 'Local only never asks Claude');
  assert.deepEqual(calls, ['local']);
});

test('a chat that went on from another is digested with what that one was about', () => {
  const c = { ...chat('b', talk(2, () => 'make the button green'), 0, 'Launch plan · continued'), carry: { fromChatId: 'a', title: 'Launch plan', digest: 'Max 3 drafts a day; publish at 9 AM.' } };
  assert.match(digestInput(c), /It went on from the chat "Launch plan", about: Max 3 drafts a day/);
  assert.match(extractiveDigest(c), /Went on from: Max 3 drafts a day/);
});

test('a scheduled task keeps only its newest messages, and its digest still moves on', () => {
  const now = 1000 * MIN;
  const capped = (from) => Array.from({ length: 62 }, (_, i) => (i % 2 ? reply(`report ${from + i}`, [], from + i) : user(`run ${from + i}`, from + i)));
  const have = { messages: 62, updatedAt: 500 };
  assert.equal(needsDigest(chat('t', capped(430), 501), have, now), false, 'nothing new was said');
  assert.equal(needsDigest(chat('t', capped(445), 506), have, now), true, 'six newer messages, the same number in all');
});

test('one chat no brain can sum up does not stop the others, nor cost a call every few minutes', () => withDir(async (dir) => {
  const now = 1000 * MIN;
  const all = [chat('odd', talk(3), 30), chat('two', talk(3), 20), chat('three', talk(3), 10)];
  const chats = { list: () => all.map(({ id, updatedAt }) => ({ id, updatedAt })), get: (id) => all.find((c) => c.id === id) || null };
  const asked = [];
  const digester = new Digester({ chats, store: new DigestStore(join(dir, 'digests.json')), now: () => now, make: (c) => makeDigest({ chat: c, fallback: false, claude: { allowed: () => true, summarize: async () => { asked.push(c.id); return c.id === 'odd' ? 'Ok.' : 'A digest with enough words in it.'; } } }) });
  for (let i = 0; i < 8; i += 1) await digester.tick();
  assert.deepEqual(asked, ['odd', 'odd', 'two', 'three'], 'two tries, then on to the next');
  assert.equal(digester.store.get('odd').by, 'extract', 'it got the free one');
  assert.equal(digester.store.get('two').by, 'claude');
  all[0].updatedAt = 40; all[0].messages.push(...talk(3).map((m) => ({ ...m, ts: 35 })));
  await digester.tick();
  assert.equal(asked.at(-1), 'odd', 'asked again once something new was said');
}));

test('no brain to ask is not the chat\'s fault: it is asked again later', () => withDir(async (dir) => {
  const c = chat('a', talk(3), 0);
  let signedIn = false;
  const digester = new Digester({ chats: { list: () => [{ id: 'a', updatedAt: 0 }], get: () => c }, store: new DigestStore(join(dir, 'digests.json')), now: () => 1000 * MIN, make: (x) => makeDigest({ chat: x, fallback: false, claude: { allowed: () => true, summarize: async () => { if (!signedIn) throw new Error('Not logged in'); return 'A digest with enough words in it.'; } } }) });
  for (let i = 0; i < 4; i += 1) assert.equal(await digester.tick(), null);
  signedIn = true;
  assert.equal((await digester.tick()).by, 'claude');
}));

test('a chat deleted while its digest is written leaves nothing behind, and a paid digest is kept while sir talks elsewhere', () => withDir(async (dir) => {
  const all = [chat('a', talk(3), 0)];
  let during = () => {};
  let busy = false;
  const digester = new Digester({ chats: { list: () => all.map(({ id, updatedAt }) => ({ id, updatedAt })), get: (id) => all.find((c) => c.id === id) || null }, store: new DigestStore(join(dir, 'digests.json')), busy: () => busy, now: () => 1000 * MIN, make: async () => { during(); return { text: 'A digest with enough words in it.', by: 'claude' }; } });
  during = () => { busy = true; };
  assert.equal((await digester.tick())?.chatId, 'a', 'it was paid for, and still true');
  busy = false;
  all[0] = chat('b', talk(3), 0);
  during = () => { all.length = 0; };
  assert.equal(await digester.tick(), null);
  assert.equal(digester.store.get('b'), null, 'nothing of a deleted chat is kept');
}));

test('a digest the local brain is writing makes way for sir, and is written later', () => withDir(async (dir) => {
  let n = 0;
  const digester = new Digester({ chats: { list: () => [{ id: 'a', updatedAt: 0 }], get: () => chat('a', talk(3), 0) }, store: new DigestStore(join(dir, 'digests.json')), now: () => 1000 * MIN,
    make: (c, { signal }) => makeDigest({ chat: c, fallback: false, local: { available: async () => true, summarize: () => new Promise((ok, bad) => { n += 1; if (n > 1) ok('A digest with enough words in it.'); signal.addEventListener('abort', () => bad(Object.assign(new Error('made way'), { name: 'AbortError' }))); }) } }) });
  const first = digester.tick();
  await new Promise((r) => setTimeout(r, 20));
  digester.giveWay();
  assert.equal(await first, null);
  assert.equal(digester.tries.size, 0, 'that does not count against the chat');
  assert.equal((await digester.tick()).by, 'local');
}));

test('a local brain that could not load (low memory) does not stamp the basic digest or block other chats', async () => withDir(async (dir) => {
  const now = 1000 * MIN;
  const all = [chat('a', talk(3, (i) => `question a${i}`), 30), chat('b', talk(3, (i) => `question b${i}`), 20)];
  const chats = { list: () => all.map(({ id, updatedAt }) => ({ id, updatedAt })), get: (id) => all.find((c) => c.id === id) || null };
  let tries = 0;
  const local = {
    available: async () => true,
    summarize: async (text) => {
      if (text.includes('Chat a')) {
        tries += 1;
        if (tries <= 3) throw new Error('model requires more system memory than is available');
        return 'Local digest of the chat about questions.';
      }
      return 'Local digest of the other chat too.';
    },
  };
  const store = new DigestStore(join(dir, 'digests.json'));
  const digester = new Digester({
    chats, store, now: () => now,
    make: (c) => makeDigest({ chat: c, fallback: false, local, claude: { allowed: () => false, summarize: async () => '' } }),
  });
  const first = await digester.tick();
  assert.equal(first.chatId, 'b', 'the chat behind it is digested in the same tick');
  assert.equal(first.by, 'local');
  assert.equal(store.get('a'), null, 'no basic digest was stamped on the one that could not load');
  assert.equal(store.get('b').by, 'local');
  // It rests a tick between tries, so a low-memory PC is not hit every tick and the log stays quiet.
  assert.equal(await digester.tick(), null);
  assert.equal(tries, 1, 'no retry on the very next tick');
  assert.equal(await digester.tick(), null);
  assert.equal(tries, 2);
  assert.equal(await digester.tick(), null);
  assert.equal(tries, 2, 'waits a tick again');
  assert.equal(await digester.tick(), null);
  assert.equal(tries, 3);
  assert.equal(await digester.tick(), null);
  assert.equal(tries, 3, 'waits a tick again');
  const d = await digester.tick();
  assert.equal(d.chatId, 'a');
  assert.equal(d.by, 'local');
  assert.equal(d.text, 'Local digest of the chat about questions.');
}));
