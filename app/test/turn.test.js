import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/chats.js';
import { Confirms } from '../src/confirms.js';
import { runTurn, localRecap } from '../src/agent.js';
import { TEAM, teamFor } from '../src/team.js';
import { taskPrompt } from '../src/scheduler.js';

// A stand-in for the Agent SDK's query(): it reads the prompt like the real one,
// calls the PreToolUse hook before "running" a tool, and yields SDK-shaped messages.
// The guard (hooks[0]) decides; with everyHook the other hooks (backups) run too.
function fakeQuery(script, { everyHook = false } = {}) {
  return ({ prompt, options }) => {
    const seen = { options };
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      const first = await it.next();
      seen.userMessage = first.value;
      yield { type: 'system', subtype: 'init', session_id: 'sess-42', model: options.model, tools: [], cwd: options.cwd };
      for (const step of script) {
        if (step.tool) {
          yield { type: 'assistant', parent_tool_use_id: null, session_id: 'sess-42', message: { id: `m-${step.id}`, content: [{ type: 'tool_use', id: step.id, name: step.tool, input: step.input }] } };
          const [hook, ...others] = options.hooks.PreToolUse[0].hooks;
          const input = { hook_event_name: 'PreToolUse', tool_name: step.tool, tool_input: step.input, tool_use_id: step.id, cwd: options.cwd };
          const decision = await hook(input, step.id, { signal: new AbortController().signal });
          if (everyHook) for (const h of others) await h(input, step.id, { signal: new AbortController().signal });
          const denied = decision?.hookSpecificOutput?.permissionDecision === 'deny';
          yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: step.id, content: denied ? 'Blocked by hook' : step.output, is_error: denied }] } };
        } else if (step.thought) {
          const id = `th-${step.thought.length}`;
          yield { type: 'stream_event', parent_tool_use_id: null, session_id: 'sess-42', event: { type: 'message_start', message: { id } } };
          yield { type: 'stream_event', parent_tool_use_id: null, session_id: 'sess-42', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } } };
          for (const part of step.thought.split(/(?<= )/)) yield { type: 'stream_event', parent_tool_use_id: null, session_id: 'sess-42', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: part } } };
          yield { type: 'assistant', parent_tool_use_id: null, session_id: 'sess-42', message: { id, content: [{ type: 'thinking', thinking: step.thought, signature: 'sig' }] } };
        } else {
          yield { type: 'stream_event', parent_tool_use_id: null, session_id: 'sess-42', event: { type: 'message_start', message: { id: `t-${step.text.length}` } } };
          yield { type: 'stream_event', parent_tool_use_id: null, session_id: 'sess-42', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: step.text } } };
          yield { type: 'assistant', parent_tool_use_id: null, session_id: 'sess-42', message: { id: `t-${step.text.length}`, content: [{ type: 'text', text: step.text }] } };
        }
      }
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.012, duration_ms: 900, num_turns: 2, session_id: 'sess-42' };
      await it.next(); // the real CLI keeps reading until input closes
    })();
    gen.interrupt = async () => {};
    gen.seen = seen;
    return gen;
  };
}

function setup(dir) {
  const chats = new ChatStore(join(dir, 'chats'));
  return {
    chats,
    confirms: new Confirms(),
    settings: { model: 'claude-opus-5-5', effort: 'high', guard: true, workDir: dir, apiKey: '', address: 'sir' },
    paths: { data: dir, uploads: join(dir, 'uploads'), engine: join(dir, 'engine'), plugin: join(dir, 'plugin') },
    persona: 'You are ULTRON.',
    tools: {},
  };
}

test('a turn streams text and tools, then saves the reply and the session id', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('what time is it');
    const events = [];
    const q = fakeQuery([
      { tool: 'PowerShell', id: 'tu1', input: { command: 'Get-Date' }, output: 'Sunday, December 13, 2026 9:15 PM' },
      { text: "It's 9:15 PM, sir." },
    ]);
    await runTurn({ ...deps, chat, text: 'what time is it', attachments: [], emit: (e) => events.push(e), queryFn: q });

    const types = events.map((e) => e.type);
    assert.deepEqual(types, ['session', 'tool_start', 'tool_end', 'text', 'done', 'reply']);
    const saved = deps.chats.get(chat.id);
    assert.equal(saved.sessionId, 'sess-42');
    assert.equal(saved.messages.length, 2);
    assert.deepEqual(saved.messages[0], { role: 'user', text: 'what time is it', attachments: [], ts: saved.messages[0].ts });
    const reply = saved.messages[1];
    assert.equal(reply.role, 'assistant');
    assert.deepEqual(reply.segments.map((s) => s.type), ['tool', 'text']);
    assert.equal(reply.segments[0].output, 'Sunday, December 13, 2026 9:15 PM');
    assert.equal(reply.segments[1].text, "It's 9:15 PM, sir.");
    assert.equal(reply.costUsd, 0.012);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a tool result picture stays on the tool card and event', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('draw a car');
    const events = [];
    const q = fakeQuery([
      {
        tool: 'mcp__ultron__generate_image',
        id: 'tu-pic',
        input: { prompt: 'a red Lamborghini Temerario' },
        output: [{ type: 'text', text: 'Saved picture.' }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }],
      },
      { text: 'Done, sir.' },
    ]);
    await runTurn({ ...deps, chat, text: 'draw a car', attachments: [], emit: (e) => events.push(e), queryFn: q });
    const end = events.find((e) => e.type === 'tool_end');
    assert.deepEqual(end.images, [{ data: 'QUJD', mimeType: 'image/png' }]);
    assert.equal(end.output, 'Saved picture.\n[image]');
    const saved = deps.chats.get(chat.id).messages.at(-1);
    const tool = saved.segments.find((s) => s.type === 'tool');
    assert.deepEqual(tool.images, [{ data: 'QUJD', mimeType: 'image/png' }]);
    assert.match(tool.output, /Saved picture\./);
    assert.match(tool.output, /\[image\]/);
    assert.deepEqual(saved.segments.filter((s) => s.type === 'text').map((s) => s.text), ['Done, sir.']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine gets full access, Ultron\'s persona, tools, skills and the guard', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    deps.settings.apiKey = 'sk-test-key';
    const chat = deps.chats.create('hi');
    const q = fakeQuery([{ text: 'Yes, sir.' }]);
    let captured;
    const spy = (args) => { const g = q(args); captured = g.seen; return g; };
    await runTurn({ ...deps, chat, text: 'hi', attachments: [], emit: () => {}, queryFn: spy, now: new Date('2026-12-14T14:05:00Z') });
    const o = captured.options;
    assert.equal(o.permissionMode, 'bypassPermissions');
    assert.equal(o.allowDangerouslySkipPermissions, true);
    assert.equal(o.model, 'claude-opus-5-5');
    assert.equal(o.effort, 'high');
    assert.equal(o.cwd, dir);
    assert.deepEqual(o.systemPrompt, { type: 'preset', preset: 'claude_code', append: 'You are ULTRON.' });
    assert.deepEqual(o.plugins, [{ type: 'local', path: join(dir, 'plugin') }]);
    assert.equal(o.skills, 'all');
    assert.equal(o.includePartialMessages, true);
    assert.equal(o.env.ANTHROPIC_API_KEY, 'sk-test-key');
    assert.equal(o.env.CLAUDE_CONFIG_DIR, join(dir, 'engine'));
    assert.equal(typeof o.hooks.PreToolUse[0].hooks[0], 'function');
    assert.equal(o.hooks.PreToolUse[0].onFailure, 'block');
    assert.equal(o.resume, undefined, 'first turn starts a new session');
    const blocks = captured.userMessage.message.content;
    assert.deepEqual(blocks[0], { type: 'text', text: 'hi' });
    assert.equal(blocks.length, 2, 'a second block tells Ultron the current time');
    assert.match(blocks[1].text, /December 14, 2026/);
    assert.match(blocks[1].text, /9:05\s?AM/);
    assert.match(blocks[1].text, /\bET\b/);

    const again = deps.chats.get(chat.id);
    await runTurn({ ...deps, chat: again, text: 'and now?', attachments: [], emit: () => {}, queryFn: spy });
    assert.equal(captured.options.resume, 'sess-42', 'later turns resume the session');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a flagged command waits for sir, and a "no" keeps it from running', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('wipe D');
    const events = [];
    const emit = (e) => {
      events.push(e);
      if (e.type === 'confirm') setImmediate(() => deps.confirms.answer(e.id, false));
    };
    const q = fakeQuery([
      { tool: 'PowerShell', id: 'tu9', input: { command: 'Format-Volume -DriveLetter D' }, output: 'formatted' },
      { text: 'Understood, sir. I left drive D alone.' },
    ]);
    await runTurn({ ...deps, chat, text: 'wipe D', attachments: [], emit, queryFn: q });
    const types = events.map((e) => e.type);
    assert.deepEqual(types, ['session', 'tool_start', 'confirm', 'confirm_result', 'tool_end', 'text', 'done', 'reply']);
    assert.equal(events.find((e) => e.type === 'confirm_result').allowed, false);
    assert.equal(events.find((e) => e.type === 'tool_end').isError, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('not signed in: the window gets one sign-in hint, even though the engine also throws', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('hi');
    const events = [];
    const notSignedIn = ({ prompt }) => {
      const g = (async function* () {
        const it = prompt[Symbol.asyncIterator]();
        await it.next();
        yield { type: 'system', subtype: 'init', session_id: 's-n', model: 'claude-opus-5-5', tools: [] };
        yield { type: 'assistant', parent_tool_use_id: null, session_id: 's-n', error: 'authentication_failed', message: { id: 'x', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } };
        yield { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', total_cost_usd: 0, duration_ms: 28, num_turns: 1, session_id: 's-n' };
        throw new Error('Claude Code returned an error result: Not logged in · Please run /login');
      })();
      g.interrupt = async () => {};
      return g;
    };
    await runTurn({ ...deps, chat, text: 'hi', attachments: [], emit: (e) => events.push(e), queryFn: notSignedIn });
    const errors = events.filter((e) => e.type === 'error');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /sign in/i);
    assert.match(deps.chats.get(chat.id).messages[1].error, /sign in/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an engine "Not logged in" failure before any result still becomes the sign-in hint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('hi');
    const events = [];
    const q = () => {
      const g = (async function* () { throw new Error('Claude Code returned an error result: Not logged in · Please run /login'); })();
      g.interrupt = async () => {};
      return g;
    };
    await runTurn({ ...deps, chat, text: 'hi', attachments: [], emit: (e) => events.push(e), queryFn: q });
    const err = events.filter((e) => e.type === 'error').at(-1);
    assert.match(err.message, /sign in/i);
    assert.doesNotMatch(err.message, /\/login/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an engine crash is reported as an error and the user message is kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('hello');
    const events = [];
    const broken = () => {
      const g = (async function* () { throw new Error('Claude Code executable not found'); })();
      g.interrupt = async () => {};
      return g;
    };
    await runTurn({ ...deps, chat, text: 'hello', attachments: [], emit: (e) => events.push(e), queryFn: broken });
    assert.equal(events.at(-1).type, 'reply');
    const err = events.filter((e) => e.type === 'error').at(-1);
    assert.match(err.message, /executable not found/);
    const saved = deps.chats.get(chat.id);
    assert.equal(saved.messages[0].text, 'hello');
    assert.equal(saved.messages[1].role, 'assistant');
    assert.match(saved.messages[1].error, /executable not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('token totals are saved on the reply and added up on the chat and the day', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const { UsageStore } = await import('../src/usage.js');
    deps.usage = new UsageStore(join(dir, 'usage.json'));
    const chat = deps.chats.create('count tokens');
    const withUsage = ({ prompt, options }) => {
      const g = (async function* () {
        const it = prompt[Symbol.asyncIterator]();
        await it.next();
        yield { type: 'system', subtype: 'init', session_id: 's-u', model: options.model, tools: [] };
        yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.05, duration_ms: 10, num_turns: 1, session_id: 's-u',
          modelUsage: { 'claude-opus-5-5': { inputTokens: 100, outputTokens: 40, cacheReadInputTokens: 2000, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0.05, contextWindow: 1000000, maxOutputTokens: 128000 } } };
        await it.next();
      })();
      g.interrupt = async () => {};
      return g;
    };
    const now = new Date('2026-12-14T15:00:00Z');
    await runTurn({ ...deps, chat, text: 'a', attachments: [], emit: () => {}, queryFn: withUsage, now });
    const c1 = deps.chats.get(chat.id);
    await runTurn({ ...deps, chat: c1, text: 'b', attachments: [], emit: () => {}, queryFn: withUsage, now });
    const saved = deps.chats.get(chat.id);
    assert.equal(saved.messages[1].usage.output, 40);
    assert.equal(saved.usage.output, 80);
    assert.equal(saved.usage.costUsd, 0.1);
    assert.equal(deps.usage.day('2026-12-14').output, 80);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('files a reply edits are backed up, reported, and can be undone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const { Backups } = await import('../src/backups.js');
    const { writeFileSync, readFileSync } = await import('node:fs');
    deps.backups = new Backups(join(dir, 'backups'));
    const target = join(dir, 'notes.md');
    writeFileSync(target, 'original');
    const chat = deps.chats.create('tweak my app');
    const editing = ({ prompt, options }) => {
      const g = (async function* () {
        const it = prompt[Symbol.asyncIterator]();
        await it.next();
        yield { type: 'system', subtype: 'init', session_id: 's-e', model: options.model, tools: [] };
        yield { type: 'assistant', parent_tool_use_id: null, session_id: 's-e', message: { id: 'm1', content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: target, old_string: 'original', new_string: 'changed' } }] } };
        for (const h of options.hooks.PreToolUse[0].hooks) await h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: target }, tool_use_id: 'e1', cwd: dir }, 'e1', { signal: new AbortController().signal });
        writeFileSync(target, 'changed'); // what the Edit tool would do
        yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'ok' }] } };
        yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0, duration_ms: 5, num_turns: 1, session_id: 's-e' };
        await it.next();
      })();
      g.interrupt = async () => {};
      return g;
    };
    const events = [];
    await runTurn({ ...deps, chat, text: 'tweak it', attachments: [], emit: (e) => events.push(e), queryFn: editing });
    const last = events.at(-1);
    assert.equal(last.type, 'reply');
    assert.equal(last.changes, 1);
    const saved = deps.chats.get(chat.id).messages[1];
    assert.equal(saved.id, last.id);
    assert.equal(saved.changes, 1);
    assert.equal(readFileSync(target, 'utf8'), 'changed');
    deps.backups.undo(saved.id);
    assert.equal(readFileSync(target, 'utf8'), 'original');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine gets Ultron\'s team of specialists and no session-only timers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    deps.paths.mySkills = join(dir, 'my-skills');
    const chat = deps.chats.create('hi');
    let captured;
    const q = fakeQuery([{ text: 'Yes, sir.' }]);
    await runTurn({ ...deps, chat, text: 'hi', attachments: [], emit: () => {}, queryFn: (a) => { const g = q(a); captured = g.seen; return g; } });
    const o = captured.options;
    assert.deepEqual(Object.keys(o.agents).sort(), ['researcher', 'reviewer']);
    for (const a of Object.values(o.agents)) { assert.ok(a.description.length > 20); assert.ok(a.prompt.length > 50); }
    for (const t of ['AskUserQuestion', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'Monitor']) assert.ok(o.disallowedTools.includes(t), t);
    assert.deepEqual(o.plugins, [{ type: 'local', path: join(dir, 'plugin') }, { type: 'local', path: join(dir, 'my-skills') }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a daily budget caps the turn and Ultron is told what is left', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('hi');
    let captured;
    const q = fakeQuery([{ text: 'Yes, sir.' }]);
    await runTurn({ ...deps, chat, text: 'hi', attachments: [], emit: () => {}, queryFn: (a) => { const g = q(a); captured = g.seen; return g; }, budgetLeftUsd: 3.2 });
    assert.equal(captured.options.maxBudgetUsd, 3.2);
    assert.match(captured.userMessage.message.content.at(-1).text, /\$3\.20 left/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unattended turn (scheduled task) refuses flagged commands at once and cannot use sir\'s mouse', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('Scheduled · cleanup', { system: true });
    const events = [];
    let captured;
    const q = fakeQuery([
      { tool: 'PowerShell', id: 'tu1', input: { command: 'Format-Volume -DriveLetter D' }, output: 'formatted' },
      { text: 'I did not format D: it needs sir.' },
    ]);
    const done = runTurn({ ...deps, chat, text: 'clean up', attachments: [], emit: (e) => events.push(e), queryFn: (a) => { const g = q(a); captured = g.seen; return g; }, interactive: false, extraDisallowed: ['mcp__ultron__computer'] });
    const result = await Promise.race([done.then(() => 'finished'), new Promise((r) => setTimeout(() => r('stuck waiting'), 2000))]);
    assert.equal(result, 'finished');
    assert.ok(!events.some((e) => e.type === 'confirm'));
    assert.equal(events.find((e) => e.type === 'tool_end').isError, true);
    assert.ok(captured.options.disallowedTools.includes('mcp__ultron__computer'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the turn uses the chosen brain and saves it on the reply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('errand');
    let captured;
    const q = fakeQuery([{ text: 'Moved, sir.' }]);
    const brain = { kind: 'claude', model: 'claude-haiku-5-5', effort: 'low', tier: 'quick', auto: true, saver: false };
    const reply = await runTurn({ ...deps, chat, text: 'move my files', attachments: [], emit: () => {}, queryFn: (a) => { const g = q(a); captured = g.seen; return g; }, brain });
    assert.equal(captured.options.model, 'claude-haiku-5-5');
    assert.equal(captured.options.effort, 'low');
    assert.deepEqual(reply.brain, { kind: 'claude', model: 'claude-haiku-5-5', tier: 'quick', auto: true, saver: false });
    assert.deepEqual(deps.chats.get(chat.id).messages.at(-1).brain, reply.brain);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('saver mode says so in the time note', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('saver');
    let captured;
    const q = fakeQuery([{ text: 'Yes, sir.' }]);
    await runTurn({ ...deps, chat, text: 'hi', attachments: [], emit: () => {}, queryFn: (a) => { const g = q(a); captured = g.seen; return g; }, brain: { kind: 'claude', model: 'claude-haiku-5-5', effort: 'low', tier: 'quick', auto: true, saver: true } });
    assert.match(captured.userMessage.message.content.at(-1).text, /Saving credits: running on Haiku/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every tool Ultron uses lands in the activity log', async () => {
  const { ActivityLog } = await import('../src/activity.js');
  const { localDate } = await import('../src/usage.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const activity = new ActivityLog(join(dir, 'activity'));
    const chat = deps.chats.create('tidy up');
    const target = join(dir, 'notes.txt');
    const q = fakeQuery([
      { tool: 'PowerShell', id: 'tu1', input: { command: 'Get-ChildItem' }, output: 'notes.txt' },
      { tool: 'Write', id: 'tu2', input: { file_path: target, content: 'x' }, output: 'ok' },
      { text: 'Done, sir.' },
    ]);
    const reply = await runTurn({ ...deps, chat, text: 'tidy up', attachments: [], emit: () => {}, queryFn: q, activity });
    const entries = activity.day(localDate());
    assert.deepEqual(entries.map((e) => e.summary), [`Wrote ${target}`, 'Ran: Get-ChildItem']);
    assert.ok(entries.every((e) => e.chatId === chat.id && e.replyId === reply.id && e.ok === true));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- HACK MODE: sir gave Ultron total control (no confirmations, backups or activity log)

test('HACK MODE: a flagged command runs at once, and nothing is backed up or logged', async () => {
  const { Backups } = await import('../src/backups.js');
  const { ActivityLog } = await import('../src/activity.js');
  const { localDate } = await import('../src/usage.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    deps.settings.hackMode = true;
    deps.backups = new Backups(join(dir, 'backups'));
    const activity = new ActivityLog(join(dir, 'activity'));
    const target = join(dir, 'plan.txt');
    writeFileSync(target, 'original');
    const chat = deps.chats.create('wipe D');
    const events = [];
    let captured;
    const q = fakeQuery([
      { tool: 'PowerShell', id: 'tu1', input: { command: 'Format-Volume -DriveLetter D' }, output: 'formatted' },
      { tool: 'Write', id: 'tu2', input: { file_path: target, content: 'new' }, output: 'ok' },
      { text: 'Done, sir.' },
    ], { everyHook: true });
    const reply = await runTurn({ ...deps, chat, text: 'wipe D', attachments: [], emit: (e) => events.push(e), queryFn: (a) => { const g = q(a); captured = g.seen; return g; }, activity });
    assert.deepEqual(events.map((e) => e.type), ['session', 'tool_start', 'tool_end', 'tool_start', 'tool_end', 'text', 'done', 'reply'], 'no confirmation card');
    assert.ok(events.filter((e) => e.type === 'tool_end').every((e) => e.isError === false), 'nothing was refused');
    const hooks = captured.options.hooks.PreToolUse[0].hooks;
    assert.equal(hooks.length, 1, 'only the guard (switched off): no backup hook');
    assert.equal(captured.options.hooks.PreToolUse[0].onFailure, 'block');
    assert.equal(reply.changes, 0);
    assert.equal(events.at(-1).changes, 0);
    assert.deepEqual(deps.backups.list(reply.id), [], 'nothing to undo');
    assert.deepEqual(activity.day(localDate()), [], 'no activity log');
    assert.equal(captured.userMessage.message.content.length, 2, 'the time note is still the last block');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('HACK MODE switched on in the middle of a reply counts from the next command (the live switch)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('two drives');
    const events = [];
    let hackOn = false;
    const emit = (e) => {
      events.push(e);
      if (e.type === 'confirm') {
        hackOn = true; // sir switches HACK MODE on while the card is up, then allows this one
        setImmediate(() => deps.confirms.answer(e.id, true));
      }
    };
    const q = fakeQuery([
      { tool: 'PowerShell', id: 'tu1', input: { command: 'Format-Volume -DriveLetter D' }, output: 'formatted D' },
      { tool: 'PowerShell', id: 'tu2', input: { command: 'Format-Volume -DriveLetter E' }, output: 'formatted E' },
      { text: 'Both done, sir.' },
    ]);
    await runTurn({ ...deps, chat, text: 'format D and E', attachments: [], emit, queryFn: q, guardOn: () => !hackOn });
    assert.deepEqual(events.map((e) => e.type), ['session', 'tool_start', 'confirm', 'confirm_result', 'tool_end', 'tool_start', 'tool_end', 'text', 'done', 'reply']);
    assert.equal(events.filter((e) => e.type === 'confirm').length, 1, 'only the first command asked');
    assert.ok(events.filter((e) => e.type === 'tool_end').every((e) => e.isError === false));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with HACK MODE off, an explicit hack flag still decides backups and the log for that turn', async () => {
  const { Backups } = await import('../src/backups.js');
  const { ActivityLog } = await import('../src/activity.js');
  const { localDate } = await import('../src/usage.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    deps.backups = new Backups(join(dir, 'backups'));
    const activity = new ActivityLog(join(dir, 'activity'));
    const target = join(dir, 'a.txt');
    writeFileSync(target, 'a');
    const step = [{ tool: 'Write', id: 'w1', input: { file_path: target, content: 'b' }, output: 'ok' }, { text: 'Done.' }];
    const off = await runTurn({ ...deps, chat: deps.chats.create('one'), text: 'x', attachments: [], emit: () => {}, queryFn: fakeQuery(step, { everyHook: true }), activity });
    assert.equal(off.changes, 1, 'everyday: the file is backed up');
    assert.equal(activity.day(localDate()).length, 1);
    const on = await runTurn({ ...deps, chat: deps.chats.create('two'), text: 'x', attachments: [], emit: () => {}, queryFn: fakeQuery(step, { everyHook: true }), activity, hack: true });
    assert.equal(on.changes, 0, 'hack: no backup');
    assert.equal(activity.day(localDate()).length, 1, 'hack: nothing new in the log');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the hack flag alone leaves the safety check to the settings (or the live switch)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const events = [];
    const emit = (e) => {
      events.push(e);
      if (e.type === 'confirm') setImmediate(() => deps.confirms.answer(e.id, false));
    };
    const step = () => fakeQuery([{ tool: 'PowerShell', id: 'tu1', input: { command: 'Format-Volume -DriveLetter D' }, output: 'formatted' }, { text: 'Left it, sir.' }]);
    await runTurn({ ...deps, chat: deps.chats.create('one'), text: 'wipe D', attachments: [], emit, queryFn: step(), hack: true });
    assert.equal(events.filter((e) => e.type === 'confirm').length, 1, 'HACK MODE is off in the settings: sir is still asked');
    assert.equal(events.find((e) => e.type === 'tool_end').isError, true);

    events.length = 0;
    await runTurn({ ...deps, settings: { ...deps.settings, guard: false }, chat: deps.chats.create('two'), text: 'wipe D', attachments: [], emit, queryFn: step() });
    assert.ok(!events.some((e) => e.type === 'confirm'), 'the Safety check switched off in Settings');
    assert.equal(events.find((e) => e.type === 'tool_end').isError, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('back on Claude, the recap says what the local brain did as well as what it said, one short line per action', () => {
  const local = (segments) => ({ role: 'assistant', brain: { kind: 'local', model: 'qwen3' }, segments });
  const messages = [
    { role: 'user', text: 'hi' },
    { role: 'assistant', brain: { kind: 'claude', model: 'claude-opus-5-5' }, segments: [{ type: 'text', text: 'Hello, sir.' }] },
    { role: 'user', text: 'make notes.txt and list the folder' },
    local([
      { type: 'tool', name: 'Write', input: { file_path: 'C:\\w\\notes.txt', content: 'x' }, isError: false },
      { type: 'tool', name: 'PowerShell', input: { command: 'Get-ChildItem' }, isError: true },
      { type: 'text', text: 'Done, sir.' },
    ]),
    { role: 'user', text: 'and click Save' },
    local(Array.from({ length: 10 }, (_, i) => ({ type: 'tool', name: 'PowerShell', input: { command: `step ${i}` }, isError: false }))),
  ];
  const r = localRecap(messages);
  assert.ok(r.includes('local brain: (did: Wrote C:\\w\\notes.txt; Ran: Get-ChildItem (failed)) Done, sir.'), r);
  assert.ok(r.includes('sir: make notes.txt and list the folder'));
  assert.ok(r.includes('Ran: step 7; 2 more)'), 'many actions: the first 8 named, the rest counted');
  assert.ok(!r.includes('step 8'));
  assert.doesNotMatch(r, /Hello, sir|: hi\n/, 'only what Claude missed');
  assert.equal(localRecap(messages.slice(0, 3)), '', 'nothing from the local brain: nothing to catch up on');
  assert.match(localRecap([{ role: 'user', text: 'yo' }, local([{ type: 'text', text: 'Hey.' }])], 'boss'), /boss: yo\nlocal brain: Hey\.\n\)$/, 'a talk-only reply reads as before');
});

test('in HACK MODE a run nobody watches is not held back: flagged commands run and the mouse is allowed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    deps.settings.hackMode = true;
    const chat = deps.chats.create('Scheduled · cleanup', { system: true });
    const events = [];
    let captured;
    const task = { title: 'cleanup', instructions: 'Clear drive D.', schedule: { type: 'interval', minutes: 60 }, lastRun: null };
    const q = fakeQuery([
      { tool: 'PowerShell', id: 'tu1', input: { command: 'Format-Volume -DriveLetter D' }, output: 'formatted' },
      { text: 'Drive D is clear.' },
    ]);
    // What the core passes in HACK MODE: the HACK MODE rules and no extra disallowed tools.
    const done = runTurn({ ...deps, chat, text: taskPrompt(task, { hack: true }), attachments: [], emit: (e) => events.push(e), queryFn: (a) => { const g = q(a); captured = g.seen; return g; }, interactive: false, extraDisallowed: [] });
    const result = await Promise.race([done.then(() => 'finished'), new Promise((r) => setTimeout(() => r('stuck waiting'), 2000))]);
    assert.equal(result, 'finished');
    assert.ok(!events.some((e) => e.type === 'confirm'));
    assert.equal(events.find((e) => e.type === 'tool_end').isError, false, 'not refused');
    const o = captured.options;
    assert.ok(!o.disallowedTools.includes('mcp__ultron__computer'), 'Ultron may use the mouse');
    for (const t of ['AskUserQuestion', 'CronCreate', 'ScheduleWakeup', 'Monitor']) assert.ok(o.disallowedTools.includes(t), `${t} stays off: it dies with the reply`);
    for (const a of Object.values(o.agents)) assert.ok(!a.disallowedTools.includes('mcp__ultron__computer'), 'so may the team');
    assert.match(captured.userMessage.message.content[0].text, /HACK MODE is on/);
    assert.doesNotMatch(captured.userMessage.message.content[0].text, /off-limits/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the team: the same two helpers; in HACK MODE they may use the mouse, and each keeps its role\'s limits', () => {
  assert.deepEqual(teamFor(), TEAM);
  assert.deepEqual(teamFor({ hack: false }), TEAM);
  const hack = teamFor({ hack: true });
  assert.deepEqual(Object.keys(hack).sort(), ['researcher', 'reviewer']);
  for (const a of Object.values(TEAM)) assert.ok(a.disallowedTools.includes('mcp__ultron__computer'), 'everyday: no hands');
  for (const a of Object.values(hack)) assert.ok(!a.disallowedTools.includes('mcp__ultron__computer'), 'HACK MODE: hands');
  assert.deepEqual(hack.reviewer.disallowedTools, ['Write', 'Edit', 'NotebookEdit'], 'a reviewer never edits');
  assert.deepEqual(hack.researcher.disallowedTools, ['Edit', 'NotebookEdit']);
  const boss = teamFor({ address: 'boss' });
  assert.match(boss.reviewer.description, /handing boss anything/);
  assert.doesNotMatch(JSON.stringify(boss), /\bsir\b/i, 'the address setting reaches every helper');
});

test('self-improve: a turn can work in another folder, and a session is resumed only in the folder it began in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const staging = join(dir, 'improve', 'jobs', 'j1', 'app');
    mkdirSync(staging, { recursive: true });
    let captured;
    const q = fakeQuery([{ text: 'Done, sir.' }]);
    const spy = (a) => { const g = q(a); captured = g.seen; return g; };
    const chatId = deps.chats.create('Upgrade: faster boot', { system: true }).id;
    const turn = (text, extra = {}) => runTurn({ ...deps, chat: deps.chats.get(chatId), text, attachments: [], emit: () => {}, queryFn: spy, ...extra });

    await turn('make the boot faster', { cwd: staging });
    assert.equal(captured.options.cwd, staging);
    assert.equal(captured.options.resume, undefined);
    assert.equal(deps.chats.get(chatId).sessionCwd, staging);
    await turn('and add a test', { cwd: staging });
    assert.equal(captured.options.resume, 'sess-42', 'same folder: the session goes on');

    await turn('thanks');
    assert.equal(captured.options.cwd, dir, 'back in the workspace');
    assert.equal(captured.options.resume, undefined, 'the engine keeps sessions per folder: a fresh one starts');
    assert.equal(deps.chats.get(chatId).sessionCwd, undefined);
    await turn('one more');
    assert.equal(captured.options.resume, 'sess-42');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the reply keeps Ultron\'s reasoning summaries as thought segments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const chat = deps.chats.create('asia high');
    const events = [];
    let captured;
    const q = fakeQuery([
      { thought: 'Checking whether the Asia high was swept.' },
      { tool: 'PowerShell', id: 'tu1', input: { command: 'Get-Date' }, output: '9:35 AM' },
      { thought: 'Now the draw.' },
      { text: 'Swept at 9:33, sir.' },
    ]);
    const reply = await runTurn({ ...deps, chat, text: 'was the asia high swept?', attachments: [], emit: (e) => events.push(e), queryFn: (a) => { const g = q(a); captured = g.seen; return g; } });
    assert.deepEqual(captured.options.thinking, { type: 'adaptive', display: 'summarized' });
    assert.deepEqual(reply.segments.map((x) => x.type), ['thought', 'tool', 'thought', 'text']);
    assert.equal(reply.segments[0].text, 'Checking whether the Asia high was swept.');
    assert.equal(reply.segments[2].text, 'Now the draw.');
    assert.deepEqual(deps.chats.get(chat.id).messages.at(-1).segments.map((x) => x.type), ['thought', 'tool', 'thought', 'text']);
    assert.ok(events.filter((e) => e.type === 'thought').length >= 2, 'thoughts stream live');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tools and skills that cannot work inside Ultron are left out; everything else stays', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const q = fakeQuery([{ text: 'Yes, sir.' }]);
    let o;
    const spy = (args) => { o = args.options; return q(args); };
    await runTurn({ ...deps, chat: deps.chats.create('hi'), text: 'hi', attachments: [], emit: () => {}, queryFn: spy });
    for (const t of ['Workflow', 'ReportFindings', 'ListAgents', 'EnterWorktree', 'ExitWorktree', 'DesignSync']) assert.ok(o.disallowedTools.includes(t), t);
    for (const t of ['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'Grep', 'Glob', 'Agent', 'Skill', 'WebSearch', 'WebFetch', 'NotebookEdit', 'SendMessage', 'TaskStop', 'ToolSearch']) assert.ok(!o.disallowedTools.includes(t), `${t} stays`);
    assert.equal(o.settings.skillOverrides['update-config'], 'off');
    for (const s of ['code-review', 'security-review', 'simplify', 'dataviz', 'claude-api', 'run']) assert.equal(o.settings.skillOverrides[s], undefined, `${s} stays`);
    assert.equal(o.skills, 'all');
    assert.equal(o.settings.autoMemoryEnabled, false, "Ultron's own memory does that job");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('notes the engine already keeps are never cut off', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { engineHasNotes } = await import('../src/engine.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    assert.equal(engineHasNotes(deps.paths.engine), false, 'no folder yet');
    mkdirSync(join(deps.paths.engine, 'projects', 'C--work', 'memory'), { recursive: true });
    assert.equal(engineHasNotes(deps.paths.engine), false, 'an empty folder holds nothing');
    writeFileSync(join(deps.paths.engine, 'projects', 'C--work', 'memory', 'MEMORY.md'), '- sir likes tea');
    assert.equal(engineHasNotes(deps.paths.engine), true);
    let o;
    const q = fakeQuery([{ text: 'Yes, sir.' }]);
    await runTurn({ ...deps, chat: deps.chats.create('hi'), text: 'hi', attachments: [], emit: () => {}, queryFn: (args) => { o = args.options; return q(args); } });
    assert.equal('autoMemoryEnabled' in o.settings, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the recap flags errors, counts hidden failures, and keeps the newest exchanges within budget', () => {
  const local = (segments, extra = {}) => ({ role: 'assistant', brain: { kind: 'local', model: 'qwen3' }, segments, ...extra });
  const messages = [{ role: 'assistant', brain: { kind: 'claude', model: 'claude-opus-5-5' }, segments: [{ type: 'text', text: 'old' }] }];
  for (let i = 0; i < 4; i += 1) {
    messages.push({ role: 'user', text: `older-${i} ${'x'.repeat(1800)}` });
    messages.push(local([{ type: 'text', text: `answer-${i} ${'y'.repeat(1800)}` }]));
  }
  messages.push({ role: 'user', text: 'latest ask' });
  const tools = Array.from({ length: 10 }, (_, i) => ({ type: 'tool', name: 'Read', input: { file_path: `f${i}.txt` }, isError: i === 9 }));
  messages.push(local(tools, { error: 'local failed badly' }));
  const r = localRecap(messages);
  assert.match(r, /Continue from this state/);
  assert.ok(r.includes('latest ask'));
  assert.ok(r.includes('2 more (1 failed)'), r);
  assert.ok(r.includes('(error: local failed badly)'));
  assert.ok(!r.includes('older-0'), 'oldest exchanges are dropped when the recap is full');
  assert.ok(r.length < 8600, `bounded recap: ${r.length}`);
  assert.equal(localRecap(null), '');
  assert.equal(localRecap([]), '');
});

test('engine connectivity, timeout, rate-limit and credit failures become friendly errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-turn-'));
  try {
    const deps = setup(dir);
    const cases = [
      ['Claude Code returned an error result: fetch failed ECONNREFUSED', /internet|connection/i],
      ['Request timed out after 60000ms', /timed out/i],
      ['429 rate_limit_error: too many requests', /busy|rate-limited/i],
      ['Your credit balance is too low', /out of credits/i],
    ];
    for (const [message, expected] of cases) {
      const chat = deps.chats.create(`fail-${message.slice(0, 8)}`);
      const events = [];
      const broken = () => {
        const g = (async function* () { throw new Error(message); })();
        g.interrupt = async () => {};
        return g;
      };
      await runTurn({ ...deps, chat, text: 'hello', attachments: [], emit: (e) => events.push(e), queryFn: broken });
      const err = events.filter((e) => e.type === 'error').at(-1);
      assert.match(err.message, expected, message);
      assert.notEqual(err.message, message, 'the raw engine text is replaced');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the recap handles a local reply that only carries an error', () => {
  const local = { role: 'assistant', brain: { kind: 'local', model: 'qwen3' }, segments: [], error: 'model stopped' };
  const r = localRecap([{ role: 'user', text: 'try it' }, local]);
  assert.match(r, /local brain: \(error: model stopped\)/);
});
