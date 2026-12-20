import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyChat, summarizeChat, buildMindGraph, REGIONS, contextMap, openDot } from '../src/mind.js';

const user = (text, ts = 1) => ({ role: 'user', text, attachments: [], ts });
const reply = (text, tools = [], ts = 2) => ({ role: 'assistant', id: `r${ts}`, ts, segments: [...tools.map(([name, input]) => ({ type: 'tool', name, input, output: 'ok' })), { type: 'text', text }] });
const chat = (id, title, messages, updatedAt = 1000) => ({ id, title, messages, updatedAt, createdAt: 1 });
const store = (list) => ({ list: () => list.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })), get: (id) => list.find((c) => c.id === id) || null });

test('chats are sorted into the part of the brain they belong to', () => {
  assert.equal(classifyChat(chat('a', 'Recipe app roadmap', [user('update the project roadmap and next steps'), reply('Updated the roadmap.')])), 'projects');
  assert.equal(classifyChat(chat('b', 'Fix the backup script', [user('the script throws an error'), reply('Fixed it.', [['Bash', { command: 'node backup.js' }], ['Edit', { file_path: 'backup.js' }]])])), 'code');
  assert.equal(classifyChat(chat('c', 'Webcam', [user('research the best webcam under $100'), reply('Here are three.', [['WebSearch', { query: 'best webcam' }]])])), 'web');
  assert.equal(classifyChat(chat('d', 'Cut my clip', [user('trim the first 10 seconds of this clip'), reply('Done.', [['Bash', { command: 'ffmpeg -ss 10 -i in.mp4 out.mp4' }]])])), 'video');
  assert.equal(classifyChat(chat('e', 'Scheduled · Morning brief', [user('[Scheduled task]'), reply('Brief.')])), 'schedule');
  assert.equal(classifyChat(chat('f', 'Watcher · Invoice exports', [user('[Watcher]'), reply('Logged.')])), 'schedule');
  assert.equal(classifyChat(chat('g', 'hello', [user('hello, how are you?'), reply('Well, sir.')])), 'memory');
  assert.equal(classifyChat(chat('h', 'Inbox question', [user('question for you: which folder?'), reply('Downloads.')])), 'inbox');
  assert.equal(REGIONS.length, 7);
});

test('every chat is a constellation: a star and one dot per exchange', () => {
  const c = chat('a', 'Cut the launch clip', [user('Trim the first clip at 0:10?', 10), reply('Yes, at the beat.', [], 11), user('Keep the fade?', 20), reply('No, the fade is cut.', [], 21), user('Export?', 30), reply('Rendered as mp4.', [], 31)], 5000);
  const g = buildMindGraph({ chats: store([c]) });
  const star = g.nodes.find((n) => n.id === 'c:a');
  assert.equal(star.kind, 'chat');
  assert.equal(star.region, 'video');
  assert.equal(star.title, 'Cut the launch clip');
  const dots = g.nodes.filter((n) => n.kind === 'exchange');
  assert.deepEqual(dots.map((n) => n.msgIndex), [0, 2, 4]);
  assert.equal(dots[1].title, 'Keep the fade?');
  assert.match(dots[1].text, /fade is cut/);
  assert.ok(dots.every((n) => n.chatId === 'a' && n.region === 'video'));
  assert.deepEqual(g.links.filter(([a]) => a.startsWith('c:') || a.startsWith('x:')), [['c:a', 'x:a:0'], ['x:a:0', 'x:a:2'], ['x:a:2', 'x:a:4']]);
  assert.equal(g.counts.chats, 1);
  assert.equal(g.counts.exchanges, 3);
});

test('memories, skills, projects, tasks, watchers and questions are dots too', () => {
  const g = buildMindGraph({
    chats: store([chat('t1', 'Scheduled · Morning brief', [user('x'), reply('y')])]),
    memory: [{ date: '2026-12-13', fact: 'Back up photos every Friday' }],
    skills: [{ name: 'weekly-backup', description: 'How sir likes a backup report.' }],
    projects: [{ id: 'p1', name: 'Recipe notebook', goal: 'Save family recipes', nextSteps: 'Add search', updatedAt: 9 }],
    tasks: [{ id: 'k1', title: 'Morning brief', instructions: 'Brief me.', when: 'Weekdays at 8:45 AM ET', chatId: 't1' }],
    watchers: [{ id: 'w1', title: 'Invoice exports', folder: 'C:\\Downloads', pattern: '*.csv', instructions: 'Add the rows to my notes.', chatId: null }],
    inbox: [{ id: 'q1', question: 'Which folder?', source: { title: 'Morning brief' }, chatId: 't1', askedAt: 5 }],
  });
  const by = (id) => g.nodes.find((n) => n.id === id);
  const fact = g.nodes.find((n) => n.kind === 'memory');
  assert.deepEqual([fact.region, fact.title], ['memory', 'Back up photos every Friday']);
  assert.match(fact.id, /^m:[0-9a-f]{10}$/, 'a note keeps its id when other notes come and go');
  assert.deepEqual([by('s:weekly-backup').kind, by('s:weekly-backup').region], ['skill', 'memory']);
  assert.deepEqual([by('p:p1').kind, by('p:p1').region], ['project', 'projects']);
  assert.match(by('p:p1').text, /Add search/);
  assert.deepEqual([by('t:k1').kind, by('t:k1').region], ['task', 'schedule']);
  assert.deepEqual([by('w:w1').kind, by('w:w1').region], ['watcher', 'schedule']);
  assert.deepEqual([by('i:q1').kind, by('i:q1').region], ['question', 'inbox']);
  assert.ok(g.links.some(([a, b]) => a === 't:k1' && b === 'c:t1'), 'a task links to its chat');
  assert.ok(g.links.some(([a, b]) => a === 'i:q1' && b === 'c:t1'), 'a question links to its chat');
  assert.equal(g.regions.find((r) => r.key === 'memory').count, 2);
  assert.deepEqual(g.regions.map((r) => r.key).sort(), ['code', 'inbox', 'memory', 'projects', 'schedule', 'video', 'web'], 'only the seven regions exist');
});

test('a memory links to the chats it is about', () => {
  const g = buildMindGraph({
    chats: store([
      chat('a', 'Recipe notebook import v3', [user('the recipe importer shows nothing'), reply('Fixed the import.')], 30),
      chat('b', 'Garden plan', [user('when do I water the tomatoes?'), reply('Every morning.')], 20),
    ]),
    memory: [{ date: '2026-12-12', fact: 'Building a recipe importer for the notebook' }],
  });
  const fact = g.nodes.find((n) => n.kind === 'memory');
  const linked = g.links.filter(([a]) => a === fact.id).map(([, b]) => b);
  assert.deepEqual(linked, ['c:a']);
});

test('the mind reuses the smart free digest for chats without a written one', () => {
  const c = chat('m', 'Backup plan', [
    user('Help me plan the photo backup.', 1), reply('Sure, sir.', [], 2),
    user('What next?', 3), reply('Changed the plan: copy the photos to the external drive on Friday. That keeps two copies.', [], 4),
    user('What is left?', 5), reply('Done, sir.', [], 6),
  ], 7);
  const s = summarizeChat(c);
  assert.match(s.brief, /^Backup plan \(3 exchanges\)\./);
  assert.match(s.brief, /Key points:/);
  assert.match(s.brief, /external drive on Friday/);
  assert.doesNotMatch(s.brief, /Sure, sir\.|Done, sir\./);
  assert.ok(s.brief.length <= 600);
  const g = buildMindGraph({ chats: store([c]) });
  const star = g.nodes.find((n) => n.id === 'c:m');
  assert.match(star.text, /Key points:/);
  const opened = openDot({ id: 'c:m', graph: g, chats: store([c]) });
  assert.match(opened.text, /Digest \(from its words\):.*Key points:/);
});

test('every note links to at most three chats, strongest word overlap first', () => {
  const a = chat('a', 'Garden planner v3', [user('the garden planner for the balcony shows nothing'), reply('Fixed the planner.')], 40);
  const b = chat('b', 'Bread recipe', [user('when can I bake the bread?'), reply('Soon.')], 50);
  const c = chat('c', 'Garden planner notes', [user('notes on the planner'), reply('Noted.')], 30);
  const d = chat('d', 'Balcony garden', [user('key garden plants for the balcony'), reply('Done.')], 20);
  const g = buildMindGraph({
    chats: store([a, b, c, d]),
    memory: [{ date: '2026-12-12', fact: 'Building a garden planner for the balcony' }],
  });
  const fact = g.nodes.find((n) => n.kind === 'memory');
  const linked = g.links.filter(([from]) => from === fact.id).map(([, to]) => to);
  assert.deepEqual(linked, ['c:a', 'c:c', 'c:d'], 'strongest match first, then newer; one shared word is not enough');
  assert.equal(linked.includes('c:b'), false);
});

test('the graph stays within its limits', () => {
  const many = Array.from({ length: 200 }, (_, i) => {
    const msgs = [];
    for (let k = 0; k < 80; k += 1) msgs.push(user(`question ${k}`, k * 2), reply(`answer ${k}`, [], k * 2 + 1));
    return chat(`c${i}`, `Chat ${i}`, msgs, 10000 - i);
  });
  const g = buildMindGraph({ chats: store(many) });
  assert.equal(g.counts.chats, 150);
  assert.ok(g.nodes.length <= 3000, `${g.nodes.length} nodes`);
  const perChat = new Map();
  for (const n of g.nodes.filter((x) => x.kind === 'exchange')) perChat.set(n.chatId, (perChat.get(n.chatId) || 0) + 1);
  assert.ok(Math.max(...perChat.values()) <= 60);
  assert.ok(perChat.get('c0') >= perChat.get('c149'), 'the newest chats keep the most dots');
  const newest = g.nodes.filter((x) => x.chatId === 'c0' && x.kind === 'exchange');
  assert.equal(newest.at(-1).title, 'question 79', 'a chat keeps its newest exchanges');
});

test('odd chats never break it', () => {
  const g = buildMindGraph({
    chats: store([
      chat('empty', '', []),
      chat('tools', 'Only tools', [user(''), { role: 'assistant', segments: [{ type: 'tool', name: 'Bash', input: {} }] }]),
      chat('huge', 'Huge', [user('x'.repeat(100000)), reply('y'.repeat(100000))]),
      chat('weird', 'Weird', [{ role: 'user' }, { role: 'assistant' }, null, { role: 'system', text: 'hi' }]),
      chat('plain', 'Plain text reply', [user('save it'), { role: 'assistant', text: '**Done** with `note.md`' }]),
    ]),
    memory: [{ date: 'bad', fact: '' }, { fact: 'no date' }],
  });
  assert.ok(g.nodes.length >= 5);
  assert.match(g.nodes.find((n) => n.id === 'x:plain:0').text, /^Done with note\.md$/);
  for (const n of g.nodes) {
    assert.ok(n.title.length <= 90, n.id);
    assert.ok(n.text.length <= 240, n.id);
    assert.ok(Number.isFinite(n.at), n.id);
  }
  assert.equal(g.nodes.find((n) => n.id === 'c:empty').title, 'New chat');
});

function sample() {
  const clip = chat('clip', 'Cut the intro clip', [user('Trim the first 10 seconds of this clip?', 10), reply('Yes, ffmpeg cuts at 0:10 and keeps the rest.', [['Bash', { command: 'ffmpeg -ss 10 -i in.mp4 out.mp4' }]], 11), user('Where is the fade?', 20), reply('The fade lands at 0:12, on the beat.', [], 21)], 5000);
  const code = chat('code', 'Fix the backup script', [user('the backup script throws an error', 30), reply('Fixed the path in backup.js.', [['Edit', { file_path: 'backup.js' }]], 31)], 4000);
  const chats = store([clip, code]);
  const deps = {
    chats,
    memory: [{ date: '2026-12-12', fact: 'Backups run on Friday night' }],
    projects: [{ id: 'p1', name: 'Recipe notebook', goal: 'Save family recipes', nextSteps: 'Add search', updatedAt: 9 }],
    digests: { clip: { text: 'Sir cut the intro clip; the fade lands at 0:12.', by: 'local' } },
  };
  return { deps, graph: buildMindGraph(deps) };
}

test('the context map lists chats with their digests, newest first, leaving out this chat', () => {
  const { graph } = sample();
  const { text, touched } = contextMap({ graph, exclude: 'code' });
  assert.match(text, /^Mind map: 1 chat \(1 newest listed\), 1 note, 0 skills, 1 project,/, 'counts leave out the chat being answered');
  assert.match(text, /c:clip · video .*Cut the intro clip/);
  assert.match(text, /the fade lands at 0:12/, 'the digest is on the map');
  assert.doesNotMatch(text, /c:code/, 'the chat being answered is already in view');
  assert.match(text, /open_dot/);
  assert.match(text, /p:p1/);
  assert.doesNotMatch(text, /trade/i, 'no trade section on the map');
  assert.deepEqual(touched, ['c:clip']);
});

test('a question on the map finds the dots that match it', () => {
  const { graph } = sample();
  const { text, touched } = contextMap({ graph, query: 'where is the fade' });
  assert.match(text, /x:clip:2/);
  assert.ok(touched.includes('x:clip:2'));
  assert.doesNotMatch(text, /x:code:0/);
  const none = contextMap({ graph, query: 'zebra crossing' });
  assert.match(none.text, /Nothing on the map matches/);
  assert.deepEqual(none.touched, []);
});

test('opening a dot reads just that part', () => {
  const { graph, deps } = sample();
  const x = openDot({ id: 'x:clip:2', graph, ...deps });
  assert.match(x.text, /Where is the fade\?/);
  assert.match(x.text, /fade lands at 0:12, on the beat\./);
  assert.match(x.text, /x:clip:0/, 'the exchange before it');
  assert.deepEqual(x.touched, ['x:clip:2', 'c:clip']);
  const c = openDot({ id: 'c:clip', graph, ...deps });
  assert.match(c.text, /the fade lands at 0:12/);
  assert.match(c.text, /x:clip:0 .*Trim the first 10 seconds/);
  assert.equal(graph.counts.digests, 1, 'the map knows how many chats have a digest');
  const p = openDot({ id: 'p:p1', graph, ...deps });
  assert.match(p.text, /Add search/);
  const m = openDot({ id: graph.nodes.find((n) => n.kind === 'memory').id, graph, ...deps });
  assert.match(m.text, /Backups run on Friday night/);
  assert.match(openDot({ id: 'x:clip:99', graph, ...deps }).text, /No dot/);
  assert.match(openDot({ id: 'nonsense', graph, ...deps }).text, /No dot/);
});

test('dot texts are plain words, not markdown', () => {
  const g = buildMindGraph({ chats: store([chat('md', 'Notes', [user('save it'), reply('**Done**, I wrote `note.md` — see [the docs](http://example.com).\n\n- first\n- second\n## Next')])]) });
  const x = g.nodes.find((n) => n.id === 'x:md:0');
  assert.equal(x.text, 'Done, I wrote note.md — see the docs. first second Next');
});

test('work done with PowerShell, and upgrades of Ultron itself, land in the code forge', () => {
  const did = (name, input) => ({ title: 'this folder', messages: [{ role: 'user', text: 'sort this folder' }, { role: 'assistant', segments: [{ type: 'tool', name, input }, { type: 'text', text: 'Done, sir.' }] }] });
  assert.equal(classifyChat(did('PowerShell', { command: 'Get-ChildItem' })), 'code');
  assert.equal(classifyChat(did('PowerShell', { command: 'ffmpeg -i a.mp4 b.mp4' })), 'video');
  assert.equal(classifyChat(did('mcp__ultron__computer', { action: 'observe' })), 'code');
  assert.equal(classifyChat(did('mcp__ultron__read', { file_path: 'notes.txt' })), 'code');
  assert.equal(classifyChat(did('shell', { cmd: 'ffmpeg -i a.mp4 b.mp4' })), 'video');
  assert.equal(classifyChat(did('browser_read', {})), 'web');
  assert.equal(classifyChat({ title: 'Upgrade: show the news in the memory card', messages: [] }), 'code');
});

test('bad lists, a broken chat index and odd caches do not stop the map', () => {
  const broken = { list() { throw new Error('disk busy'); }, get() { throw new Error('disk busy'); } };
  const g = buildMindGraph({
    chats: broken,
    memory: { not: 'a list' },
    skills: 'nope',
    projects: null,
    tasks: 5,
    watchers: {},
    inbox: undefined,
    digests: [],
    cache: {},
  });
  assert.equal(g.nodes.length, 0);
  assert.equal(g.counts.chats, 0);
  assert.equal(g.regions.length, 7);
  const odd = buildMindGraph({ chats: store([chat('a', 'A', [user('hi'), reply('hello')])]), cache: { get: () => null, set: () => {} } });
  assert.equal(odd.counts.chats, 1);
});

test('cached chat summaries are reused and chats gone from the index leave the cache', () => {
  let reads = 0;
  const a = chat('a', 'Alpha', [user('first question'), reply('first answer')], 20);
  const b = chat('b', 'Beta', [user('second question'), reply('second answer')], 10);
  const list = [a, b];
  const chats = { list: () => list.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })), get: (id) => { reads += 1; return list.find((c) => c.id === id) || null; } };
  const cache = new Map([['gone', { updatedAt: 1, summary: { id: 'gone' } }]]);
  buildMindGraph({ chats, cache });
  assert.equal(reads, 2);
  assert.equal(cache.has('gone'), false, 'stale cache entries are evicted');
  cache.set('b', { updatedAt: 10, title: 'Beta', summary: { id: 'b', title: 'Beta', region: 'memory', at: 10, brief: 'cached', exchanges: [], words: new Set() } });
  const g = buildMindGraph({ chats, cache });
  assert.equal(reads, 2, 'an unchanged chat uses its cached summary');
  assert.equal(g.nodes.find((n) => n.id === 'c:b').text, 'cached');
  list[0] = { ...a, updatedAt: 30 };
  buildMindGraph({ chats, cache });
  assert.equal(reads, 3, 'a changed chat is read again');
});

test('a plain date is that day on this PC, whatever the time zone', () => {
  const g = buildMindGraph({ memory: [{ fact: 'Renew the domain', date: '2026-12-15' }] });
  assert.ok(g.nodes.length === 1 && g.nodes[0].kind === 'memory');
  for (const n of g.nodes) { const d = new Date(n.at); assert.deepEqual([d.getFullYear(), d.getMonth() + 1, d.getDate()], [2026, 12, 15], n.kind); }
  assert.match(contextMap({ graph: g }).text, /note · 2026-12-15/);
});

test('a runaway answer does not hold the core up', () => {
  for (const text of ['\n'.repeat(60000), '\n '.repeat(60000), '['.repeat(60000), ' '.repeat(60000), '1. '.repeat(40000)]) {
    const t0 = performance.now();
    summarizeChat({ id: 'a', title: 't', updatedAt: 1, messages: [{ role: 'user', text: 'q' }, { role: 'assistant', segments: [{ type: 'text', text }] }] });
    assert.ok(performance.now() - t0 < 1500, `${JSON.stringify(text.slice(0, 3))} took ${Math.round(performance.now() - t0)} ms`);
  }
});
