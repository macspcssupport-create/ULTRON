import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InboxStore, followUpPrompt } from '../src/inbox.js';
import { UNATTENDED_RULES } from '../src/scheduler.js';

const fileIn = () => join(mkdtempSync(join(tmpdir(), 'ultron-inbox-')), 'inbox.json');
const SOURCE = { kind: 'task', id: 't1', title: 'Morning brief' };

test('inbox store basics: a question is kept, listed while open, and answered', () => {
  const file = fileIn();
  let t = 1000;
  const inbox = new InboxStore(file, { now: () => (t += 1000) });
  const q = inbox.add({ source: SOURCE, chatId: 'c1', question: '  Which folder should the brief cover? ', options: ['Work', 'Personal', 'Work', ' '] });
  assert.ok(q.id);
  assert.equal(q.question, 'Which folder should the brief cover?');
  assert.deepEqual(q.options, ['Work', 'Personal'], 'trimmed, no blanks or repeats');
  assert.deepEqual(q.source, SOURCE);
  assert.equal(q.chatId, 'c1');
  assert.equal(q.answer, null);
  const later = inbox.add({ source: SOURCE, chatId: 'c1', question: 'Second question?' });
  assert.deepEqual(later.options, []);
  assert.deepEqual(inbox.open().map((i) => i.question), ['Second question?', 'Which folder should the brief cover?'], 'newest first');

  const a = new InboxStore(file, { now: () => 9999 }).answer(q.id, ' Work ');
  assert.equal(a.answer, 'Work');
  assert.equal(a.answeredAt, 9999);
  assert.deepEqual(inbox.open().map((i) => i.question), ['Second question?']);
  assert.equal(inbox.get(q.id).answer, 'Work');
  assert.equal(inbox.get('nope'), null);
});

test('a question can only be answered once', () => {
  const inbox = new InboxStore(fileIn());
  const q = inbox.add({ source: SOURCE, chatId: 'c1', question: 'Go ahead?' });
  inbox.answer(q.id, 'Yes');
  assert.throws(() => inbox.answer(q.id, 'No'), /Already answered/);
  assert.equal(inbox.get(q.id).answer, 'Yes');
  assert.throws(() => inbox.answer('missing', 'Yes'), /no longer/i);
});

test('questions and answers are checked', () => {
  const inbox = new InboxStore(fileIn());
  assert.throws(() => inbox.add({ source: SOURCE, chatId: 'c1', question: '   ' }), /question/i);
  assert.throws(() => inbox.add({ source: SOURCE, chatId: 'c1', question: 'q'.repeat(1001) }), /1,000/);
  assert.throws(() => inbox.add({ source: SOURCE, chatId: 'c1', question: 'Pick', options: ['1', '2', '3', '4', '5', '6', '7'] }), /6/);
  const q = inbox.add({ source: SOURCE, chatId: 'c1', question: 'Pick one', options: ['x'.repeat(150)] });
  assert.equal(q.options[0].length, 100, 'long options are cut to fit a button');
  assert.throws(() => inbox.answer(q.id, '  '), /answer/i);
  assert.equal(inbox.get(q.id).answer, null);
});

test('the inbox keeps the newest 200 questions, open ones always', () => {
  let t = 0;
  const inbox = new InboxStore(fileIn(), { now: () => (t += 1) });
  const first = inbox.add({ source: SOURCE, chatId: 'c1', question: 'still open?' });
  for (let i = 0; i < 230; i += 1) inbox.answer(inbox.add({ source: SOURCE, chatId: 'c1', question: `q${i}` }).id, 'ok');
  assert.ok(inbox.get(first.id), 'an open question is never dropped');
  assert.equal(inbox.get(first.id).answer, null);
  assert.equal(inbox.open().length, 1);
  assert.equal(inbox.all().length, 200);
});

test('older or damaged inbox entries are normalized instead of breaking the window', () => {
  const file = fileIn();
  writeFileSync(file, JSON.stringify([
    { id: 'open', question: 'Pick one?', source: { title: 'Task' }, answer: '', askedAt: 'bad' },
    { id: 'done', question: 'Finished?', answer: 'yes' },
    { bad: true },
  ]));
  const inbox = new InboxStore(file);
  const all = inbox.all();
  assert.deepEqual(all.map((i) => i.id), ['open', 'done']);
  const open = all.find((i) => i.id === 'open');
  assert.deepEqual(open.options, []);
  assert.deepEqual(open.source, { kind: '', id: '', title: 'Task' });
  assert.equal(open.askedAt, 0);
  assert.equal(open.answer, null);
  assert.equal(open.answeredAt, null);
  assert.deepEqual(inbox.open().map((i) => i.id), ['open']);
  assert.equal(inbox.get('done').answer, 'yes');
  inbox.answer('open', 'A');
  assert.equal(inbox.get('open').answer, 'A');
});

test('the follow-up carries the question, sir\'s answer, the rules for running on its own, and the task', () => {
  const item = { source: SOURCE, question: 'Which folder?', answer: 'Work' };
  const p = followUpPrompt(item, { instructions: 'Brief me.', rules: UNATTENDED_RULES });
  assert.match(p, /^\[Follow-up · Morning brief\]\nEarlier in this chat, working on your own, you asked: "Which folder\?"\nThe answer: "Work"\n/);
  assert.match(p, /off-limits/);
  assert.match(p, /Carry on from where you stopped/);
  assert.match(p, /Task: Brief me\.$/);
  assert.equal(followUpPrompt(item, { instructions: 'Brief me.' }), p, 'the everyday rules by default');
  const hack = followUpPrompt(item, { instructions: 'Brief me.', hack: true });
  assert.match(hack, /HACK MODE is on/);
  assert.doesNotMatch(hack, /off-limits/);
  assert.doesNotMatch(followUpPrompt(item, { rules: [] }), /on your own\.|NOTHING_TO_REPORT/, 'rules: [] leaves them out');
  assert.doesNotMatch(followUpPrompt(item, {}), /Task:/, 'no task, no task line');
  const multiline = followUpPrompt({ ...item, source: { ...SOURCE, title: 'Morning\nbrief' }, question: 'Which\nfolder?', answer: 'Work\n  Stuff' }, { rules: [] });
  assert.match(multiline, /^\[Follow-up · Morning brief\]\nEarlier in this chat, working on your own, you asked: "Which folder\?"\nThe answer: "Work Stuff"\n/);
});
