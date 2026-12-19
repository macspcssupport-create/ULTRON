import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Confirms, makeGuardHook } from '../src/confirms.js';

test('a pending confirmation resolves with sir\'s answer', async () => {
  const c = new Confirms();
  const p = c.wait('id-1', 'chat-a');
  assert.equal(c.answer('id-1', true), true);
  assert.equal(await p, true);
  assert.equal(c.answer('id-1', true), false, 'second answer is ignored');
  assert.equal(c.answer('nope', true), false);
});

test('stopping a chat declines only that chat\'s pending confirmations', async () => {
  const c = new Confirms();
  const a = c.wait('a1', 'chat-a');
  const b = c.wait('b1', 'chat-b');
  c.cancelChat('chat-a');
  assert.equal(await a, false);
  c.answer('b1', true);
  assert.equal(await b, true);
});

test('an aborted turn declines its confirmation', async () => {
  const c = new Confirms();
  const ac = new AbortController();
  const p = c.wait('x', 'chat', ac.signal);
  ac.abort();
  assert.equal(await p, false);
});

test('waiting confirmations can be listed, with what is needed to show the card again', async () => {
  const c = new Confirms();
  const reasons = [{ code: 'shutdown', text: 'Shuts the PC down.' }];
  const p = c.wait('id-2', 'chat-b', undefined, { tool: 'Bash', command: 'shutdown /s /t 0', reasons });
  const listed = c.list();
  assert.deepEqual(listed, [{ id: 'id-2', chatId: 'chat-b', tool: 'Bash', command: 'shutdown /s /t 0', reasons }]);
  listed[0].reasons.push({ code: 'fake', text: 'mutated' });
  assert.equal(c.list()[0].reasons.length, 1, 'listing does not expose the internal reasons array');
  c.answer('id-2', false);
  await p;
  assert.deepEqual(c.list(), []);
});

test('an already aborted signal declines at once, and a reused id releases the old waiter', async () => {
  const c = new Confirms();
  const ac = new AbortController();
  ac.abort();
  assert.equal(await c.wait('early', 'chat', ac.signal), false);
  assert.deepEqual(c.list(), [], 'an aborted confirmation is never shown as pending');

  const first = c.wait('same-id', 'chat');
  const second = c.wait('same-id', 'chat');
  assert.equal(await first, false, 'the old waiter is declined, not left hanging');
  assert.equal(c.answer('same-id', true), true);
  assert.equal(await second, true);
  assert.equal(c.answer('same-id', false), false);
});

test('answering removes the abort listener', async () => {
  const c = new Confirms();
  const ac = new AbortController();
  let added = 0;
  let removed = 0;
  const signal = {
    aborted: false,
    addEventListener: (type, fn) => { if (type === 'abort') added += 1; },
    removeEventListener: (type, fn) => { if (type === 'abort') removed += 1; },
  };
  const p = c.wait('clean', 'chat', signal);
  c.answer('clean', true);
  await p;
  assert.equal(added, 1);
  assert.equal(removed, 1);
  assert.equal(ac.signal.aborted, false);
});

const pre = (tool_name, tool_input) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: 't1', session_id: 's', transcript_path: '', cwd: '' });

test('guard hook lets everyday commands through without asking', async () => {
  const events = [];
  const hook = makeGuardHook({ isOn: () => true, emit: (e) => events.push(e), confirms: new Confirms(), chatId: 'c' });
  assert.deepEqual(await hook(pre('Bash', { command: 'git status' }), 't1', { signal: new AbortController().signal }), {});
  assert.deepEqual(await hook(pre('Read', { file_path: 'C:\\x.txt' }), 't1', { signal: new AbortController().signal }), {});
  assert.equal(events.length, 0);
});

test('guard hook asks sir about a flagged command and follows the answer', async () => {
  const events = [];
  const confirms = new Confirms();
  const hook = makeGuardHook({ isOn: () => true, emit: (e) => events.push(e), confirms, chatId: 'c' });

  const pending = hook(pre('PowerShell', { command: 'Format-Volume -DriveLetter D' }), 't1', { signal: new AbortController().signal });
  await new Promise((r) => setImmediate(r));
  assert.equal(events[0].type, 'confirm');
  assert.equal(events[0].command, 'Format-Volume -DriveLetter D');
  assert.equal(events[0].reasons[0].code, 'wipe');
  confirms.answer(events[0].id, false);
  const denied = await pending;
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(denied.hookSpecificOutput.hookEventName, 'PreToolUse');

  const pending2 = hook(pre('Bash', { command: 'shutdown /r /t 0' }), 't2', { signal: new AbortController().signal });
  await new Promise((r) => setImmediate(r));
  confirms.answer(events.find((e) => e.type === 'confirm' && e.command.startsWith('shutdown')).id, true);
  assert.equal((await pending2).hookSpecificOutput.permissionDecision, 'allow');
});

test('with the guard switched off, flagged commands run without asking', async () => {
  const events = [];
  const hook = makeGuardHook({ isOn: () => false, emit: (e) => events.push(e), confirms: new Confirms(), chatId: 'c' });
  assert.deepEqual(await hook(pre('Bash', { command: 'rm -rf ~' }), 't1', { signal: new AbortController().signal }), {});
  assert.equal(events.length, 0);
});

test('inside the sandbox Ultron has absolute control: no confirmation even for wipes', async () => {
  const events = [];
  const hook = makeGuardHook({ isOn: () => true, emit: (e) => events.push(e), confirms: new Confirms(), chatId: 'c' });
  const r = await hook(pre('mcp__ultron__sandbox_run', { command: 'Format-Volume -DriveLetter C' }), 't1', { signal: new AbortController().signal });
  assert.deepEqual(r, {});
  assert.equal(events.length, 0);
});

test('when nobody is watching (a scheduled run), a flagged command is refused at once instead of waiting', async () => {
  const events = [];
  const hook = makeGuardHook({ isOn: () => true, emit: (e) => events.push(e), confirms: new Confirms(), chatId: 'c', interactive: false });
  const out = await Promise.race([
    hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'format D: /q' } }, 't1', {}),
    new Promise((r) => setTimeout(() => r('still waiting'), 500)),
  ]);
  assert.notEqual(out, 'still waiting');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /on your own|scheduled/i);
  assert.ok(events.every((e) => e.type !== 'confirm'), 'no confirmation card for a window nobody is looking at');
  const fine = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git status' } }, 't2', {});
  assert.deepEqual(fine, {});
});
