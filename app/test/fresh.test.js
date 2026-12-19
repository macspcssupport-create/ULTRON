import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLongChat, carryNote, LONG_CHAT_TOKENS } from '../src/fresh.js';

const reply = (context) => ({ role: 'assistant', id: 'r', segments: [{ type: 'text', text: 'ok' }], usage: { input: 10, output: 5, context } });

test('a chat is long once its last reply carried 120k tokens of context', () => {
  assert.equal(LONG_CHAT_TOKENS, 120000);
  assert.equal(isLongChat({ messages: [reply(130000), { role: 'user', text: 'x' }] }), true, 'the last reply counts, even with a question after it');
  assert.equal(isLongChat({ messages: [reply(130000), reply(90000)] }), false, 'only the last reply');
  assert.equal(isLongChat({ messages: [reply(119999)] }), false);
  assert.equal(isLongChat({ messages: [{ role: 'assistant', segments: [] }] }), false, 'no usage');
  assert.equal(isLongChat({}), false);
  assert.equal(isLongChat({ messages: [{ role: 'assistant', usage: { context: '130000' } }] }), true, 'a numeric string counts');
  assert.equal(isLongChat({ messages: [{ role: 'assistant', usage: { input: 100000, cacheRead: 25000, output: 1000 } }] }), true, 'without context, the token fields are added');
  assert.equal(isLongChat({ messages: [{ role: 'assistant', usage: { input: 100, output: 10 } }] }), false);
  assert.equal(isLongChat({ messages: [{ role: 'assistant', usage: { context: 'bad', input: 'NaN' } }] }), false, 'bad numbers never count as long');
  assert.equal(isLongChat({ messages: [null, { role: 'user', text: 'x' }, { role: 'assistant', usage: null }] }), false);
});

test('the carry note names the old chat, its digest, and how to read more', () => {
  const note = carryNote({ fromChatId: 'abc', title: 'Launch plan', digest: 'Sir planned the launch; the draft is ready at 9.' }, 'sir');
  assert.match(note, /^\[Fresh start/);
  assert.match(note, /"Launch plan"/);
  assert.match(note, /the draft is ready at 9/);
  assert.match(note, /open_dot c:abc/);
  assert.match(note, /\]$/);
});

test('a fresh start of a fresh start still knows where it began', () => {
  const note = carryNote({ fromChatId: 'b', before: 'a', title: 'Launch plan · continued', digest: 'Max 3 drafts a day.' });
  assert.match(note, /open_dot c:b/);
  assert.match(note, /went on from c:a/);
  const talkOnly = carryNote({ fromChatId: 'b', before: 'a', title: 'x', digest: 'Max 3 drafts a day.' }, 'boss', { canOpen: false });
  assert.match(talkOnly, /boss moved here/);
  assert.doesNotMatch(talkOnly, /open_dot|c:a/, 'nothing it cannot use');
});

test('the carry note is safe with missing, odd, or huge fields', () => {
  const noId = carryNote({ title: '   ', digest: '  ', fromChatId: 'not a safe id' });
  assert.match(noId, /from the chat "an earlier chat"/);
  assert.match(noId, /Its digest: \(none\)/);
  assert.doesNotMatch(noId, /open_dot|c:not a safe id/, 'an unusable id is never offered as a tool call');
  const badBefore = carryNote({ fromChatId: 'b', before: 'bad id' });
  assert.match(badBefore, /open_dot c:b/);
  assert.doesNotMatch(badBefore, /went on from/);
  const same = carryNote({ fromChatId: 'b', before: 'b' });
  assert.doesNotMatch(same, /went on from c:b/);
  const odd = carryNote({ fromChatId: 'b', title: 'bad\u0000\nname [x]', digest: 'line1\nline2\tmore' }, '  ');
  assert.match(odd, /sir moved here/, 'an empty address falls back');
  assert.match(odd, /"bad name x"/);
  assert.match(odd, /line1 line2 more/);
  const huge = carryNote({ fromChatId: 'b', title: 'word '.repeat(100), digest: 'point '.repeat(500) });
  assert.ok(huge.length < 1800, `bounded note: ${huge.length}`);
  assert.match(huge, /…/);
  assert.match(huge, /word…" to keep things quick/, 'the title cut lands between words');
  assert.match(huge, /point… For the exact words/, 'the digest cut lands between words');
});
