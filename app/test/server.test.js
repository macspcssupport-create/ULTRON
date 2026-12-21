import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { startServer } from '../src/server.js';
import { notePicture } from '../src/pictures.js';
import { localDate } from '../src/usage.js';
import { fakeOllama, ndjson, part, last, send as sendJson, callStep, scripted } from './fake-ollama.js';

function fakeQuery() {
  return ({ prompt }) => {
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      await it.next();
      yield { type: 'system', subtype: 'init', session_id: 'sess-1', model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 'sess-1', message: { id: 'm1', content: [{ type: 'text', text: 'At your service, sir.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.001, duration_ms: 10, num_turns: 1, session_id: 'sess-1' };
      await it.next();
    })();
    gen.interrupt = async () => {};
    return gen;
  };
}

function call(port, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ host: '127.0.0.1', port, method, path, headers: { ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: buf }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function withServer(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), open: false, home: dir });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    await fn(s, auth);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the page carries the launch token and locks out framing', () => withServer(async (s) => {
  const r = await call(s.port, { path: '/', headers: { host: `127.0.0.1:${s.port}` } });
  assert.equal(r.status, 200);
  assert.ok(r.body.includes(s.token));
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
}));

test('any request under a foreign Host name is refused, even the page', () => withServer(async (s) => {
  const r = await call(s.port, { path: '/', headers: { host: `evil.example:${s.port}` } });
  assert.equal(r.status, 403);
  assert.equal(r.body.includes(s.token), false);
}));

test('API calls without the token are refused; with it they work', () => withServer(async (s, auth) => {
  const bad = await call(s.port, { path: '/api/state', headers: { host: auth.host } });
  assert.equal(bad.status, 401);
  const good = await call(s.port, { path: '/api/state', headers: auth });
  assert.equal(good.status, 200);
  const state = JSON.parse(good.body);
  assert.equal(state.settings.model, 'claude-opus-5-5');
  assert.equal('apiKey' in state.settings, false);
  assert.ok(Array.isArray(state.chats));
}));

test('an invalid attachment is refused before a chat or 200 response is made', () => withServer(async (s, auth) => {
  const chatsBefore = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body).chats.length;
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'look at this', attachments: [{ name: 'bad.png', type: 'image/png', data: 'not base64!!' }] } });
  assert.equal(r.status, 400);
  assert.match(JSON.parse(r.body).error, /not valid base64/i);
  const chatsAfter = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body).chats.length;
  assert.equal(chatsAfter, chatsBefore, 'no empty chat is left behind');
}));

test('settings changes are validated', () => withServer(async (s, auth) => {
  const ok = await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { voiceReplies: true } });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.body).voiceReplies, true);
  const bad = await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { model: 'gpt-5' } });
  assert.equal(bad.status, 400);
}));

test('a chat message streams events back and lands in the chat list', () => withServer(async (s, auth) => {
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'Status report' } });
  assert.equal(r.status, 200);
  const events = r.body.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(events[0].type, 'chat');
  assert.deepEqual(events.slice(1).map((e) => e.type), ['session', 'text', 'done', 'reply']);
  const state = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  assert.equal(state.chats[0].title, 'Status report');
  const chat = JSON.parse((await call(s.port, { path: `/api/chats/${events[0].chatId}`, headers: auth })).body);
  assert.equal(chat.messages[1].segments[0].text, 'At your service, sir.');
}));

test('the live channel needs the token and starts with a hello', () => withServer(async (s, auth) => {
  const bad = await call(s.port, { path: '/api/live', headers: { host: auth.host } });
  assert.equal(bad.status, 401);
  const first = await new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: s.port, path: '/api/live', headers: auth }, (res) => {
      res.once('data', (c) => { resolve(JSON.parse(String(c).split('\n')[0])); req.destroy(); });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.end();
  });
  assert.equal(first.type, 'hello');
  assert.equal(first.browser.open, false);
}));

test('sir\'s clicks in the browser panel reach Ultron\'s browser', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const got = [];
  const fake = { isOpen: true, async userInput(ev) { got.push(ev); return { open: true, url: 'u', title: 't' }; }, async state() { return { open: true, url: 'u', title: 't' }; }, async addViewer() {}, removeViewer() {}, async close() {} };
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), home: dir, makeBrowser: () => fake });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token };
  try {
    const r = await call(s.port, { method: 'POST', path: '/api/browser/input', headers: auth, body: { kind: 'click', x: 10, y: 20 } });
    assert.equal(r.status, 200);
    assert.deepEqual(got, [{ kind: 'click', x: 10, y: 20 }]);
    const bad = await call(s.port, { method: 'POST', path: '/api/browser/input', headers: auth, body: { kind: 'format-c' } });
    assert.equal(bad.status, 400);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the default work folder exists, so Ultron\'s commands have somewhere to start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const { existsSync } = await import('node:fs');
  const s = await startServer({ dataDir: join(dir, 'data'), port: 0, queryFn: fakeQuery(), home: dir });
  try {
    assert.equal(existsSync(join(dir, 'Documents', 'Ultron Workspace')), true);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('undo: a reply can be undone once and is marked; unknown replies are refused', () => withServer(async (s, auth) => {
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'make a file' } });
  const events = r.body.trim().split('\n').map((l) => JSON.parse(l));
  const chatId = events[0].chatId;
  const replyId = events.find((e) => e.type === 'reply').id;
  const u = await call(s.port, { method: 'POST', path: '/api/undo', headers: auth, body: { chatId, replyId } });
  assert.equal(u.status, 200);
  assert.deepEqual(JSON.parse(u.body).restored, []);
  const chat = JSON.parse((await call(s.port, { path: `/api/chats/${chatId}`, headers: auth })).body);
  assert.equal(chat.messages[1].undone, true);
  const bad = await call(s.port, { method: 'POST', path: '/api/undo', headers: auth, body: { chatId, replyId: 'nope' } });
  assert.equal(bad.status, 404);
}));

test('once today\'s spending limit is used up, new messages are refused politely', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const { UsageStore, localDate } = await import('../src/usage.js');
  new UsageStore(join(dir, 'usage.json')).add(localDate(), { input: 1, output: 1, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 5.01, contextWindow: 1, context: 1 });
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), home: dir });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { dailyBudgetUsd: 5 } });
    const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'hello' } });
    assert.equal(r.status, 402);
    assert.match(JSON.parse(r.body).error, /limit/i);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every turn gets recall (minus this chat) and the self-taught skills, loaded as a plugin', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const seen = [];
  const base = fakeQuery();
  const queryFn = (args) => { seen.push(args.options); return base(args); };
  const s = await startServer({ dataDir: dir, port: 0, queryFn, open: false, home: dir });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    const manifest = join(dir, 'my-skills', '.claude-plugin', 'plugin.json');
    assert.ok(existsSync(manifest), 'the my-skills plugin exists from the first start');
    assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).name, 'my-skills');

    const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'what did we decide about the buffer' } });
    assert.equal(r.status, 200);
    const opts = seen.at(-1);
    assert.ok(opts.plugins.some((p) => p.path === join(dir, 'my-skills')));
    const tools = opts.mcpServers.ultron.instance._registeredTools;
    for (const name of ['recall', 'save_skill', 'forget_skill']) assert.ok(tools[name], `${name} is offered`);

    const saved = await tools.save_skill.handler({ name: 'buffer-math', description: 'How to work out the buffer size.', instructions: 'Set the buffer to 52,600 bytes.' }, {});
    assert.notEqual(saved.isError, true);
    assert.ok(existsSync(join(dir, 'my-skills', 'skills', 'buffer-math', 'SKILL.md')));
    const found = await tools.recall.handler({ query: 'buffer' }, {});
    assert.match(found.content[0].text, /nothing/i, 'the question being asked is not its own answer');
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sir can see the skills Ultron taught itself and remove one', async () => {
  const { SkillBook } = await import('../src/skills.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  new SkillBook(join(dir, 'my-skills')).save({ name: 'trade-recap', description: 'How sir likes a trade recap.', instructions: 'One line each.' });
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), open: false, home: dir });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    const st = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
    assert.deepEqual(st.skills, [{ name: 'trade-recap', description: 'How sir likes a trade recap.' }]);
    const r = await call(s.port, { method: 'POST', path: '/api/skills/forget', headers: auth, body: { name: 'trade-recap' } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body).skills, []);
    const again = await call(s.port, { method: 'POST', path: '/api/skills/forget', headers: auth, body: { name: 'trade-recap' } });
    assert.equal(again.status, 404);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a scheduled task runs as Ultron on its own: its own chat, no confirmations, no mouse, a fresh session, and sir is notified', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const seen = [];
  const queryFn = ({ prompt, options }) => {
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      const first = await it.next();
      const call = { options, text: first.value.message.content.map((c) => c.text || '').join('\n') };
      seen.push(call);
      call.guard = await options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'format D: /q' } }, 't1', { signal: new AbortController().signal });
      yield { type: 'system', subtype: 'init', session_id: `sess-${seen.length}`, model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: `sess-${seen.length}`, message: { id: `m${seen.length}`, content: [{ type: 'text', text: 'Three notes today. Nothing breaking.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.01, duration_ms: 10, num_turns: 1, session_id: `sess-${seen.length}` };
      await it.next();
    })();
    gen.interrupt = async () => {};
    return gen;
  };
  const notes = [];
  const s = await startServer({ dataDir: dir, port: 0, queryFn, open: false, home: dir, notifyDesktopFn: (n) => notes.push(n) });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    const task = s.scheduler.add({ title: 'Morning brief', instructions: 'Brief me on the day ahead.', time: '08:45', days: ['mon', 'tue', 'wed', 'thu', 'fri'] });
    await s.scheduler.runNow(task.id);
    const run1 = seen.at(-1);
    assert.match(run1.text, /Scheduled task "Morning brief"/);
    assert.match(run1.text, /Task: Brief me on the day ahead\./);
    assert.ok(run1.options.disallowedTools.includes('mcp__ultron__computer'));
    assert.equal(run1.guard.hookSpecificOutput.permissionDecision, 'deny', 'no one is there to approve');
    assert.ok(run1.options.mcpServers.ultron.instance._registeredTools.schedule_task, 'tasks can schedule follow-ups');
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, 'Morning brief');
    assert.match(notes[0].text, /Three notes today/);

    const st = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
    assert.equal(st.tasks.length, 1);
    assert.equal(st.tasks[0].when, 'Weekdays at 8:45 AM ET');
    assert.equal(st.tasks[0].lastRun.ok, true);
    const chat = st.chats.find((c) => c.id === st.tasks[0].chatId);
    assert.equal(chat.title, 'Scheduled · Morning brief');
    const saved = JSON.parse((await call(s.port, { path: `/api/chats/${chat.id}`, headers: auth })).body);
    assert.equal(saved.messages[0].text, 'Scheduled run · Morning brief', 'the chat shows a short label, not the whole briefing');

    await s.scheduler.runNow(task.id);
    assert.equal(seen.at(-1).options.resume, undefined, 'each run starts a fresh engine session');
    const st2 = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
    assert.equal(st2.chats.filter((c) => c.title === 'Scheduled · Morning brief').length, 1, 'runs share the task\'s chat');
    assert.match(seen.at(-1).text, /Last run/);

    const run = await call(s.port, { method: 'POST', path: '/api/schedule/run', headers: auth, body: { id: task.id } });
    assert.equal(run.status, 202);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(seen.length, 3);
    const cancel = await call(s.port, { method: 'POST', path: '/api/schedule/cancel', headers: auth, body: { id: task.id } });
    assert.equal(cancel.status, 200);
    assert.deepEqual(JSON.parse(cancel.body).tasks, []);
    assert.equal((await call(s.port, { method: 'POST', path: '/api/schedule/cancel', headers: auth, body: { id: task.id } })).status, 404);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('start-with-Windows is offered only where it works', () => withServer(async (s, auth) => {
  const r = JSON.parse((await call(s.port, { path: '/api/autostart', headers: auth })).body);
  assert.deepEqual(r, { supported: process.platform === 'win32', on: false });
  if (process.platform !== 'win32') {
    const set = await call(s.port, { method: 'POST', path: '/api/autostart', headers: auth, body: { on: true } });
    assert.equal(set.status, 400);
  }
}));

test('a thumbs-down with a note becomes a lasting preference Ultron sees in every chat', () => withServer(async (s, auth) => {
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'size 150 risk 15 points' } });
  const chatId = r.body.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === 'chat').chatId;
  const chat = JSON.parse((await call(s.port, { path: `/api/chats/${chatId}`, headers: auth })).body);
  const replyId = chat.messages.find((m) => m.role === 'assistant').id;

  const empty = await call(s.port, { method: 'POST', path: '/api/feedback', headers: auth, body: { chatId, replyId, note: '  ' } });
  assert.equal(empty.status, 400);
  const nowhere = await call(s.port, { method: 'POST', path: '/api/feedback', headers: auth, body: { chatId, replyId: 'nope', note: 'x' } });
  assert.equal(nowhere.status, 404);

  const ok = await call(s.port, { method: 'POST', path: '/api/feedback', headers: auth, body: { chatId, replyId, note: 'Give the contract count first, then the table.' } });
  assert.equal(ok.status, 200);
  const st = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  assert.ok(st.memory.some((m) => m.fact === 'Preference: Give the contract count first, then the table.'));
  const after = JSON.parse((await call(s.port, { path: `/api/chats/${chatId}`, headers: auth })).body);
  assert.deepEqual(after.messages.find((m) => m.id === replyId).feedback, { down: true, note: 'Give the contract count first, then the table.' });
}));

test('the quick check at start-up sends no pop-up and opens no browser; the full check does both once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let notes = 0;
  let launches = 0;
  const s = await startServer({
    dataDir: dir, port: 0, queryFn: fakeQuery(), open: false, home: dir,
    notifyDesktopFn: () => { notes += 1; return true; },
    probeBrowserFn: async () => { launches += 1; return { ok: true, version: '131.0' }; },
    doctorDeps: { authStatusFn: async () => ({ loggedIn: false, hasApiKey: false }), fetchFn: async () => ({ status: 404 }) },
  });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    const quick = await call(s.port, { method: 'POST', path: '/api/doctor', headers: auth, body: {} });
    assert.equal(quick.status, 200);
    const q = JSON.parse(quick.body);
    assert.equal(notes, 0);
    assert.equal(launches, 0);
    assert.ok(q.checks.length >= 10);
    assert.equal(q.checks.find((c) => c.id === 'signin').status, 'fail');
    assert.match(q.report, /^ULTRON \d+\.\d+\.\d+ systems check/);
    const full = JSON.parse((await call(s.port, { method: 'POST', path: '/api/doctor', headers: auth, body: { full: true } })).body);
    assert.equal(notes, 1);
    assert.equal(launches, 1);
    assert.equal(full.checks.find((c) => c.id === 'browser').detail, 'Opened and closed (131.0)');
    assert.equal((await call(s.port, { method: 'POST', path: '/api/doctor', headers: { host: auth.host }, body: {} })).status, 401);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- v5: the Auto brain
function capturingServer(extra = {}) {
  return (async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
    const seen = [];
    const base = fakeQuery();
    const prompts = [];
    const queryFn = (args) => {
      seen.push(args.options);
      const it = args.prompt[Symbol.asyncIterator]();
      // Read the first message here, then hand the engine a prompt that replays it.
      const firstMsg = it.next().then((r) => {
        prompts.push(r.value.message.content.map((c) => c.text || '').join('\n'));
        return r;
      });
      const replay = (async function* () {
        const r = await firstMsg;
        yield r.value;
        for (;;) {
          const n = await it.next();
          if (n.done) return;
          yield n.value;
        }
      })();
      return base({ ...args, prompt: replay });
    };
    const s = await startServer({ dataDir: dir, port: 0, queryFn, home: dir, schedulerEveryMs: 0, ...extra });
    const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
    const chat = async (body) => {
      const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body });
      const events = r.status === 200 ? r.body.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      return { status: r.status, body: r.body, chatId: events.find((e) => e.type === 'chat')?.chatId };
    };
    const done = async () => { await s.close(); rmSync(dir, { recursive: true, force: true }); };
    return { dir, s, auth, seen, prompts, chat, done };
  })();
}

test('Auto sends errands to Haiku and real jobs to Opus', async () => {
  const t = await capturingServer();
  try {
    await t.chat({ text: 'move my files to the Desktop' });
    assert.equal(t.seen.at(-1).model, 'claude-haiku-5-5');
    await t.chat({ text: 'build me an app for my recipe box' });
    assert.equal(t.seen.at(-1).model, 'claude-opus-5-5');
    await t.chat({ text: 'research the best webcam under $100' });
    assert.equal(t.seen.at(-1).model, 'claude-sonnet-5-5');
  } finally {
    await t.done();
  }
});

test('a pinned brain is used as set', async () => {
  const t = await capturingServer();
  try {
    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { brain: 'pinned', model: 'claude-sonnet-5-5', effort: 'medium' } });
    await t.chat({ text: 'build me an app' });
    assert.equal(t.seen.at(-1).model, 'claude-sonnet-5-5');
    assert.equal(t.seen.at(-1).effort, 'medium');
  } finally {
    await t.done();
  }
});

test('saver after $X runs on Haiku; the hard limit still stops', async () => {
  const t = await capturingServer();
  const { UsageStore, localDate } = await import('../src/usage.js');
  try {
    new UsageStore(join(t.dir, 'usage.json')).add(localDate(), { input: 1, output: 1, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 3, contextWindow: 1, context: 1 });
    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { saverAfterUsd: 2, dailyBudgetUsd: 5 } });
    await t.chat({ text: 'build me an app' });
    assert.equal(t.seen.at(-1).model, 'claude-haiku-5-5');
    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { dailyBudgetUsd: 2.5 } });
    assert.equal((await t.chat({ text: 'build me an app' })).status, 402);
  } finally {
    await t.done();
  }
});

test('think harder redoes the last request one brain up', async () => {
  const t = await capturingServer();
  try {
    const first = await t.chat({ text: 'open Spotify' });
    assert.equal(t.seen.at(-1).model, 'claude-haiku-5-5');
    const again = await t.chat({ chatId: first.chatId, thinkHarder: true });
    assert.equal(again.status, 200);
    assert.equal(t.seen.at(-1).model, 'claude-sonnet-5-5');
    const saved = JSON.parse((await call(t.s.port, { path: `/api/chats/${first.chatId}`, headers: t.auth })).body);
    assert.equal(saved.messages.at(-2).text, 'Think harder (Sonnet 5.5)');
    assert.equal(saved.messages.at(-1).brain.model, 'claude-sonnet-5-5');
    await t.chat({ chatId: first.chatId, thinkHarder: true });
    assert.equal(t.seen.at(-1).model, 'claude-opus-5-5');
    const top = await t.chat({ chatId: first.chatId, thinkHarder: true });
    assert.equal(top.status, 400);
    assert.match(JSON.parse(top.body).error, /strongest/);
  } finally {
    await t.done();
  }
});

// The local brain, against a fake Ollama.
const HW = { ramGB: 32, cpuCores: 16, gpu: { name: 'NVIDIA GeForce RTX 3060', vramGB: 12 } };
const eventsOf = (r) => r.body.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const textOf = (r) => eventsOf(r).filter((e) => e.type === 'text').map((e) => e.delta).join('');

async function localServer(handlers = {}, extra = {}) {
  const o = await fakeOllama(handlers);
  const t = await capturingServer({ ollama: { base: o.base, detectHardwareFn: async () => HW }, ...extra });
  const set = (body) => call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body });
  const get = async (path) => {
    const r = await call(t.s.port, { path, headers: t.auth });
    return { status: r.status, body: JSON.parse(r.body) };
  };
  return { ...t, o, set, get, done: async () => { await t.done(); await o.close(); } };
}

test('a local turn never starts the engine, and the local brain gets its tools by default', async () => {
  const t = await localServer({ 'POST /api/chat': (req, res) => ndjson(res, [part('Local '), part('hello'), last]) });
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b' });
    const r = await t.chat({ text: 'hello there' });
    assert.equal(r.status, 200);
    assert.equal(t.seen.length, 0, 'the engine was never started');
    assert.equal(textOf(r), 'Local hello');
    assert.deepEqual(eventsOf(r).find((e) => e.type === 'reply').brain, { kind: 'local', model: 'qwen2.5:7b' });
    assert.ok(t.o.seen.some((x) => x.url === '/api/show' && x.body.model === 'qwen2.5:7b'), 'Ollama was asked what the model can do');
    const sent = t.o.seen.find((x) => x.url === '/api/chat').body;
    const names = sent.tools.map((x) => x.function.name);
    for (const n of ['shell', 'read', 'write', 'edit', 'browser', 'ultron']) assert.ok(names.includes(n), `${n} is offered`);
    assert.match(sent.messages[0].content, /LOCAL BRAIN/);
    assert.match(sent.messages[0].content, /shell/);
    assert.equal(sent.options.num_ctx, 16384, 'agent work gets the bigger context (tune.agentCtx)');
    assert.match(sent.messages.at(-1).content, /^hello there/);
    const chat = (await t.get(`/api/chats/${r.chatId}`)).body;
    assert.equal(chat.messages.at(-1).brain.kind, 'local');
  } finally {
    await t.done();
  }
});

test('with its tools off (or a model Ollama cannot describe) the local brain only talks, as before', async () => {
  let show = 200;
  const t = await localServer({
    'POST /api/chat': (req, res) => ndjson(res, [part('Just talk.'), last]),
    'POST /api/show': (req, res) => sendJson(res, show, show === 200 ? { capabilities: ['completion', 'tools'] } : { error: 'boom' }),
  });
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b', localTools: false });
    const r = await t.chat({ text: 'hello there' });
    assert.equal(textOf(r), 'Just talk.');
    const sent = t.o.chats().at(-1);
    assert.equal('tools' in sent, false);
    assert.match(sent.messages[0].content, /LOCAL BRAIN/);
    assert.match(sent.messages[0].content, /You have no tools/);
    assert.deepEqual(sent.options, { num_ctx: 8192, temperature: 0.6, top_p: 0.9 });
    assert.equal(t.o.seen.some((x) => x.url === '/api/show'), false, 'with tools off nothing asks what the model can do');

    await t.set({ localTools: true, localModel: 'llama3.2:3b' });
    show = 500;
    const r2 = await t.chat({ text: 'still there?' });
    assert.equal(r2.status, 200);
    assert.equal('tools' in t.o.chats().at(-1), false, "a model Ollama can't describe gets the talk-only brain");
  } finally {
    await t.done();
  }
});

test('the local agent writes files with backups and the activity log; in HACK MODE without either', async () => {
  const steps = [
    callStep(['write', { path: 'note.txt', content: 'one' }]), 'Wrote it, sir.',
    callStep(['write', { path: 'note.txt', content: 'two' }]), 'Wrote it again, sir.',
  ];
  let n = 0;
  const t = await localServer({ 'POST /api/chat': (req, res, body) => scripted([steps[n++]])(req, res, body) });
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b' });
    const r = await t.chat({ text: 'write a note' });
    const ev = eventsOf(r);
    assert.equal(ev.find((e) => e.type === 'tool_start').name, 'Write');
    assert.equal(ev.find((e) => e.type === 'tool_end').isError, false);
    assert.equal(ev.find((e) => e.type === 'reply').changes, 1, 'the file write was backed up for undo');
    const file = join(t.dir, 'Documents', 'Ultron Workspace', 'note.txt');
    assert.equal(readFileSync(file, 'utf8'), 'one');
    const logged = (await t.get('/api/activity')).body.entries;
    assert.equal(logged.length, 1);

    const hack = await call(t.s.port, { method: 'POST', path: '/api/hack', headers: t.auth, body: { on: true } });
    assert.deepEqual(JSON.parse(hack.body), { hackMode: true });
    const r2 = await t.chat({ text: 'again' });
    assert.equal(eventsOf(r2).find((e) => e.type === 'reply').changes, 0, 'HACK MODE keeps no backups');
    assert.equal(readFileSync(file, 'utf8'), 'two');
    assert.equal((await t.get('/api/activity')).body.entries.length, 1, 'HACK MODE keeps no activity log');
    assert.match(t.o.chats().at(-1).messages[0].content, /HACK MODE is on/);
  } finally {
    await t.done();
  }
});

test("local replies are free and don't count", async () => {
  const t = await localServer({ 'POST /api/chat': (req, res) => ndjson(res, [part('Free.'), last]) });
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b', dailyBudgetUsd: 1 });
    writeFileSync(join(t.dir, 'usage.json'), JSON.stringify({ [localDate()]: { input: 10, output: 10, costUsd: 2 } }));
    const before = readFileSync(join(t.dir, 'usage.json'), 'utf8');
    const r = await t.chat({ text: 'still there?' });
    assert.equal(r.status, 200, 'the spending limit never blocks the local brain');
    assert.equal(textOf(r), 'Free.');
    assert.equal(readFileSync(join(t.dir, 'usage.json'), 'utf8'), before);
    assert.equal((await t.get(`/api/chats/${r.chatId}`)).body.usage, undefined);
    await t.set({ brain: 'auto' });
    assert.equal((await t.chat({ text: 'move my files' })).status, 402, 'Claude is still held to the limit');
  } finally {
    await t.done();
  }
});

test('Stop ends a local reply and keeps what arrived', async () => {
  const t = await localServer({ 'POST /api/chat': (req, res) => ndjson(res, [part('Partial')], { end: false }) });
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b' });
    const pending = t.chat({ text: 'tell me a long story' });
    let busy = [];
    for (let i = 0; i < 100 && !busy.length; i += 1) {
      await new Promise((r) => setTimeout(r, 30));
      busy = t.o.seen.some((x) => x.url === '/api/chat') ? (await t.get('/api/state')).body.busy : [];
    }
    assert.equal(busy.length, 1);
    await new Promise((r) => setTimeout(r, 100)); // let the first words arrive
    const stopped = await call(t.s.port, { method: 'POST', path: '/api/stop', headers: t.auth, body: { chatId: busy[0] } });
    assert.equal(JSON.parse(stopped.body).stopped, true);
    const r = await pending;
    assert.equal(textOf(r), 'Partial');
    const errs = eventsOf(r).filter((e) => e.type === 'error');
    assert.equal(errs.length, 1, 'Stop shows as a stopped error, not a quiet end');
    assert.equal(errs[0].code, 'stopped');
    assert.equal(errs[0].message, 'Stopped, sir.');
    assert.deepEqual((await t.get('/api/state')).body.busy, []);
  } finally {
    await t.done();
  }
});

test('the local brain refuses attachments plainly', async () => {
  const t = await localServer();
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b' });
    const r = await t.chat({ text: 'look at this', attachments: [{ name: 'a.png', type: 'image/png', data: 'iVBORw0KGgo=' }] });
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.body).error, /can't read attachments/);
    assert.equal(t.o.seen.some((x) => x.url === '/api/chat'), false);
  } finally {
    await t.done();
  }
});

test('/api/local/status shows the models, where each runs, the PC and the tuning', async () => {
  const t = await localServer();
  try {
    await t.set({ localModel: 'qwen2.5:7b' });
    const { status, body: st } = await t.get('/api/local/status');
    assert.equal(status, 200);
    assert.equal(st.running, true);
    assert.equal(st.version, '0.12.6');
    assert.deepEqual(st.models.map((m) => [m.name, m.sizeGB, m.where]), [['qwen2.5:7b', 4.4, 'gpu'], ['llama3.2:3b', 1.9, 'gpu'], ['phi3:mini', 2, 'gpu']]);
    assert.deepEqual(st.hardware, HW);
    assert.equal(st.chosen, 'qwen2.5:7b');
    assert.equal(st.tune.where, 'gpu');
    assert.equal(st.tune.numCtx, 8192);
    assert.deepEqual(st.fit, { gb: 10.5, on: 'gpu' });
    assert.deepEqual(st.recommended, { name: 'huihui_ai/qwen3-abliterated:8b', label: 'Qwen3 8B · abliterated (uncensored)', sizeGB: 5, where: 'gpu', installed: false }, 'the best model for this PC, even before it is installed');

    await t.o.close(); // Ollama stops
    const down = (await t.get('/api/local/status')).body;
    assert.equal(down.running, false);
    assert.deepEqual(down.models, []);
    assert.equal(down.tune, null);
    assert.deepEqual(down.hardware, HW);
    assert.equal(down.recommended.name, 'huihui_ai/qwen3-abliterated:8b', 'the recommendation stays: only Ollama is down, not the PC');
    assert.equal(down.recommended.installed, false);
  } finally {
    await t.done();
  }
});

test('POST /api/local/scan reads this PC again and recommends the model that fits it', async () => {
  let hw = HW;
  const o = await fakeOllama();
  const t = await capturingServer({ ollama: { base: o.base, detectHardwareFn: async () => hw } });
  const scan = async () => {
    const r = await call(t.s.port, { method: 'POST', path: '/api/local/scan', headers: t.auth, body: {} });
    assert.equal(r.status, 200);
    return JSON.parse(r.body);
  };
  try {
    const first = await scan();
    assert.deepEqual(first.hardware, HW);
    assert.deepEqual(first.recommended, { name: 'huihui_ai/qwen3-abliterated:8b', label: 'Qwen3 8B · abliterated (uncensored)', sizeGB: 5, where: 'gpu', installed: false });
    assert.ok(first.suggested.filter((x) => ['huihui_ai/qwen3-abliterated:8b'].includes(x.name)).every((x) => x.where === 'gpu'));

    // The same PC, read again: a small laptop with no graphics card and 8 GB of memory.
    hw = { ramGB: 8, cpuCores: 4, gpu: null };
    const small = await scan();
    assert.deepEqual(small.hardware, hw, 'the scan was fresh, not the first answer');
    assert.deepEqual(small.fit, { gb: 5, on: 'cpu' });
    assert.equal(small.recommended.name, 'llama3.2:3b', 'on the processor, an installed small model beats a download');
    assert.deepEqual(small.recommended, { name: 'llama3.2:3b', label: 'llama3.2:3b', sizeGB: 1.9, where: 'cpu', installed: true });
    assert.ok(small.suggested.every((x) => x.where === 'cpu'));

    // A roomy card again: the recommendation follows the hardware back up.
    hw = HW;
    const again = await scan();
    assert.deepEqual(again.hardware, HW);
    assert.equal(again.recommended.name, 'huihui_ai/qwen3-abliterated:8b');
  } finally {
    await t.done();
    await o.close();
  }
});

test('/api/local/test answers with a line and its speed, and never sends tools', async () => {
  const t = await localServer({ 'POST /api/chat': (req, res, body) => sendJson(res, 200, { model: body.model, message: { role: 'assistant', content: 'Ready, sir.' }, done: true, eval_count: 20, eval_duration: 500000000 }) });
  try {
    const r = await call(t.s.port, { method: 'POST', path: '/api/local/test', headers: t.auth, body: { model: 'llama3.2:3b' } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { model: 'llama3.2:3b', text: 'Ready, sir.', tokensPerSec: 40 });
    const sent = t.o.seen.find((x) => x.url === '/api/chat').body;
    assert.equal(sent.model, 'llama3.2:3b');
    assert.equal(sent.stream, false);
    assert.equal('tools' in sent, false);
    const bad = await call(t.s.port, { method: 'POST', path: '/api/local/test', headers: t.auth, body: { model: 'bad name!' } });
    assert.equal(bad.status, 400);
  } finally {
    await t.done();
  }
});

test('projects show in the state and can be deleted', async () => {
  const t = await capturingServer();
  try {
    writeFileSync(join(t.dir, 'projects.json'), JSON.stringify([{ id: 'p1', name: 'Recipe box', goal: 'Save and search recipes', notes: 'long notes', nextSteps: 'Add alerts', files: [], createdAt: 1, updatedAt: 2 }]));
    const state = async () => JSON.parse((await call(t.s.port, { path: '/api/state', headers: t.auth })).body);
    const [p] = (await state()).projects;
    assert.equal(p.name, 'Recipe box');
    assert.equal(p.nextSteps, 'Add alerts');
    const r = await call(t.s.port, { method: 'POST', path: '/api/projects/delete', headers: t.auth, body: { id: 'p1' } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body).projects, []);
    assert.deepEqual((await state()).projects, []);
    const again = await call(t.s.port, { method: 'POST', path: '/api/projects/delete', headers: t.auth, body: { id: 'p1' } });
    assert.equal(again.status, 404);
  } finally {
    await t.done();
  }
});

// The inbox: unattended runs can leave sir a question; his answer restarts the run.
function askingQuery(seen, { ask } = {}) {
  return ({ prompt, options }) => {
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      const first = await it.next();
      const call = { options, text: first.value.message.content.map((c) => c.text || '').join('\n') };
      seen.push(call);
      const askTool = options.mcpServers?.ultron?.instance?._registeredTools?.ask_sir;
      if (ask && askTool && seen.length === 1) call.asked = await askTool.handler(ask, {});
      yield { type: 'system', subtype: 'init', session_id: `sess-${seen.length}`, model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: `sess-${seen.length}`, message: { id: `m${seen.length}`, content: [{ type: 'text', text: seen.length === 1 && ask ? 'Asked sir which folder to cover.' : 'Brief done for the Work folder.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.01, duration_ms: 10, num_turns: 1, session_id: `sess-${seen.length}` };
      await it.next();
    })();
    gen.interrupt = async () => {};
    return gen;
  };
}

test('ask_sir is only offered when nobody is watching', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const seen = [];
  const s = await startServer({ dataDir: dir, port: 0, queryFn: askingQuery(seen), home: dir, schedulerEveryMs: 0, notifyDesktopFn: () => {} });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'hello' } });
    assert.equal(seen.at(-1).options.mcpServers.ultron.instance._registeredTools.ask_sir, undefined, 'sir is right there: just ask in the chat');
    const task = s.scheduler.add({ title: 'Morning brief', instructions: 'Brief me on the day ahead.', time: '08:45', days: ['mon'] });
    await s.scheduler.runNow(task.id);
    assert.ok(seen.at(-1).options.mcpServers.ultron.instance._registeredTools.ask_sir, 'a scheduled run can leave a question');
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a question goes to the inbox and the answer restarts the run in the same chat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const seen = [];
  const notes = [];
  const s = await startServer({ dataDir: dir, port: 0, queryFn: askingQuery(seen, { ask: { question: 'Which folder should the brief cover?', options: ['Work', 'Personal'] } }), home: dir, schedulerEveryMs: 0, notifyDesktopFn: (n) => notes.push(n) });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  const state = async () => JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  try {
    const task = s.scheduler.add({ title: 'Morning brief', instructions: 'Brief me on the day ahead.', time: '08:45', days: ['mon'] });
    await s.scheduler.runNow(task.id);
    assert.match(seen[0].asked.content[0].text, /Saved in sir's inbox/);
    const [item] = (await state()).inbox;
    assert.equal(item.question, 'Which folder should the brief cover?');
    assert.deepEqual(item.options, ['Work', 'Personal']);
    assert.equal(item.source.title, 'Morning brief');
    assert.ok(notes.some((n) => n.title === 'Ultron needs your answer' && /Which folder/.test(n.text)), 'sir is told');

    const r = await call(s.port, { method: 'POST', path: '/api/inbox/answer', headers: auth, body: { id: item.id, answer: 'Work' } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body).inbox, []);
    for (let i = 0; i < 100 && seen.length < 2; i += 1) await new Promise((res) => setTimeout(res, 20));
    assert.equal(seen.length, 2, 'the follow-up run started');
    assert.match(seen[1].text, /Which folder should the brief cover\?/);
    assert.match(seen[1].text, /Work/);
    assert.match(seen[1].text, /Task: Brief me on the day ahead\./);
    assert.ok(seen[1].options.disallowedTools.includes('mcp__ultron__computer'), 'still unattended');
    for (let i = 0; i < 100 && (await state()).busy.length; i += 1) await new Promise((res) => setTimeout(res, 20));
    const chat = JSON.parse((await call(s.port, { path: `/api/chats/${item.chatId}`, headers: auth })).body);
    assert.ok(chat.messages.some((m) => m.role === 'user' && /Work/.test(m.text)), 'the answer shows in the same chat');
    assert.ok(notes.some((n) => /Brief done/.test(n.text)), 'the follow-up reports like a scheduled run');

    const again = await call(s.port, { method: 'POST', path: '/api/inbox/answer', headers: auth, body: { id: item.id, answer: 'Personal' } });
    assert.equal(again.status, 409);
    const missing = await call(s.port, { method: 'POST', path: '/api/inbox/answer', headers: auth, body: { id: 'nope', answer: 'x' } });
    assert.equal(missing.status, 404);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a watcher runs Ultron on its own when a file lands, and its questions come back with its task', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const folder = join(dir, 'Downloads');
  mkdirSync(folder);
  writeFileSync(join(folder, 'old.csv'), 'already here');
  const seen = [];
  const notes = [];
  const s = await startServer({ dataDir: join(dir, 'data'), port: 0, queryFn: askingQuery(seen, { ask: { question: 'Log both days or only today?' } }), home: dir, schedulerEveryMs: 0, watcherEveryMs: 0, notifyDesktopFn: (n) => notes.push(n) });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  const state = async () => JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  try {
    s.watchers.add({ title: 'Invoice exports', folder, pattern: '*.csv', instructions: 'Add the rows to my notes.' });
    writeFileSync(join(folder, 'invoices.csv'), 'date,amount');
    await s.watchers.tick();
    await s.watchers.tick();
    assert.equal(seen.length, 1);
    assert.match(seen[0].text, /^\[Watcher "Invoice exports"\] A new file arrived: .*invoices\.csv/);
    assert.match(seen[0].text, /Task: Add the rows to my notes\./);
    assert.ok(seen[0].options.disallowedTools.includes('mcp__ultron__computer'), 'nobody is watching');
    assert.ok(seen[0].options.mcpServers.ultron.instance._registeredTools.ask_sir);

    const st = await state();
    assert.equal(st.watchers[0].title, 'Invoice exports');
    assert.equal(st.watchers[0].lastRun.ok, true);
    assert.equal('seen' in st.watchers[0], false, 'internals stay in the core');
    const [item] = st.inbox;
    assert.equal(item.source.kind, 'watcher');
    await call(s.port, { method: 'POST', path: '/api/inbox/answer', headers: auth, body: { id: item.id, answer: 'Only today' } });
    for (let i = 0; i < 100 && seen.length < 2; i += 1) await new Promise((res) => setTimeout(res, 20));
    assert.match(seen[1].text, /Only today/);
    assert.match(seen[1].text, /Task: Add the rows to my notes\./, "the follow-up repeats the watcher's task");
    for (let i = 0; i < 100 && (await state()).busy.length; i += 1) await new Promise((res) => setTimeout(res, 20));

    const r = await call(s.port, { method: 'POST', path: '/api/watchers/remove', headers: auth, body: { id: st.watchers[0].id } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body).watchers, []);
    assert.equal((await call(s.port, { method: 'POST', path: '/api/watchers/remove', headers: auth, body: { id: st.watchers[0].id } })).status, 404);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("/api/activity lists today's tools, with undo for replies that changed files", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const target = join(dir, 'plan.txt');
  writeFileSync(target, 'original');
  const queryFn = ({ prompt, options }) => {
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      await it.next();
      yield { type: 'system', subtype: 'init', session_id: 's-a', model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's-a', message: { id: 'm1', content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: target, old_string: 'original', new_string: 'changed' } }] } };
      for (const h of options.hooks.PreToolUse[0].hooks) await h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: target }, tool_use_id: 'e1', cwd: dir }, 'e1', { signal: new AbortController().signal });
      writeFileSync(target, 'changed');
      yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'ok' }] } };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's-a', message: { id: 'm2', content: [{ type: 'text', text: 'Edited the plan.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.01, duration_ms: 10, num_turns: 1, session_id: 's-a' };
      await it.next();
    })();
    gen.interrupt = async () => {};
    return gen;
  };
  const s = await startServer({ dataDir: join(dir, 'data'), port: 0, queryFn, home: dir, schedulerEveryMs: 0, watcherEveryMs: 0 });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  const activity = async (q = '') => {
    const r = await call(s.port, { path: `/api/activity${q}`, headers: auth });
    return { status: r.status, body: JSON.parse(r.body) };
  };
  try {
    const chat = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'fix my plan' } });
    const chatId = chat.body.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === 'chat').chatId;
    let { status, body } = await activity();
    assert.equal(status, 200);
    assert.equal(body.date, localDate());
    assert.equal(body.entries.length, 1);
    const [e] = body.entries;
    assert.equal(e.summary, `Edited ${target}`);
    assert.equal(e.chatId, chatId);
    assert.equal(e.chatTitle, 'fix my plan');
    assert.equal(e.changes, 1);
    assert.equal(e.undone, false);
    await call(s.port, { method: 'POST', path: '/api/undo', headers: auth, body: { chatId, replyId: e.replyId } });
    assert.equal(readFileSync(target, 'utf8'), 'original');
    ({ body } = await activity(`?date=${localDate()}`));
    assert.equal(body.entries[0].undone, true);
    assert.equal((await activity('?date=../../secrets')).status, 400);
    assert.deepEqual((await activity('?date=2020-01-01')).body.entries, []);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('/api/activity offers no Undo for a reply in an upgrade chat, even a legacy one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const target = join(dir, 'plan.txt');
  writeFileSync(target, 'original');
  const queryFn = ({ prompt, options }) => {
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      await it.next();
      yield { type: 'system', subtype: 'init', session_id: 's-u', model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's-u', message: { id: 'm1', content: [{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: target, old_string: 'original', new_string: 'changed' } }] } };
      for (const h of options.hooks.PreToolUse[0].hooks) await h({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: target }, tool_use_id: 'e1', cwd: dir }, 'e1', { signal: new AbortController().signal });
      writeFileSync(target, 'changed');
      yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'e1', content: 'ok' }] } };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's-u', message: { id: 'm2', content: [{ type: 'text', text: 'Edited.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.01, duration_ms: 10, num_turns: 1, session_id: 's-u' };
      await it.next();
    })();
    gen.interrupt = async () => {};
    return gen;
  };
  const s = await startServer({ dataDir: join(dir, 'data'), port: 0, queryFn, home: dir, schedulerEveryMs: 0, watcherEveryMs: 0, digestEveryMs: 0 });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    // A user can no longer make an upgrade-looking title by typing "Upgrade: ...", so build
    // the legacy chat the way old versions stored it: title on disk with the hidden prefix.
    const chat = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'fix my plan' } });
    const chatId = chat.body.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === 'chat').chatId;
    const chatFile = join(dir, 'data', 'chats', `${chatId}.json`);
    const legacy = JSON.parse(readFileSync(chatFile, 'utf8'));
    legacy.title = 'Upgrade: fix my plan';
    writeFileSync(chatFile, JSON.stringify(legacy));
    const entries = JSON.parse((await call(s.port, { path: '/api/activity', headers: auth })).body).entries;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].chatTitle, 'Upgrade: fix my plan');
    assert.equal(entries[0].changes, 0, 'upgrade chats get no Undo in Activity');
    const undo = await call(s.port, { method: 'POST', path: '/api/undo', headers: auth, body: { chatId, replyId: entries[0].replyId } });
    assert.equal(undo.status, 400);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an answer given while the asking run is still finishing waits for it, then carries on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let release;
  const gate = new Promise((r) => { release = r; });
  const seen = [];
  const notes = [];
  const queryFn = ({ prompt, options }) => {
    const gen = (async function* () {
      const it = prompt[Symbol.asyncIterator]();
      const first = await it.next();
      seen.push(first.value.message.content.map((c) => c.text || '').join('\n'));
      if (seen.length === 1) {
        await options.mcpServers.ultron.instance._registeredTools.ask_sir.handler({ question: 'Go ahead with the big order?' }, {});
        await gate; // still writing its last line when sir answers
      }
      yield { type: 'system', subtype: 'init', session_id: `s-${seen.length}`, model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: `s-${seen.length}`, message: { id: `m${seen.length}`, content: [{ type: 'text', text: seen.length === 1 ? 'Asked sir.' : 'Carried on with the answer.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.01, duration_ms: 10, num_turns: 1, session_id: `s-${seen.length}` };
      await it.next();
    })();
    gen.interrupt = async () => {};
    return gen;
  };
  const s = await startServer({ dataDir: dir, port: 0, queryFn, home: dir, schedulerEveryMs: 0, watcherEveryMs: 0, notifyDesktopFn: (n) => notes.push(n) });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  const state = async () => JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  try {
    const task = s.scheduler.add({ title: 'Big order check', instructions: 'Check the order.', time: '08:45', days: ['mon'] });
    const run = s.scheduler.runNow(task.id);
    let item;
    for (let i = 0; i < 100 && !item; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      [item] = (await state()).inbox;
    }
    const r = await call(s.port, { method: 'POST', path: '/api/inbox/answer', headers: auth, body: { id: item.id, answer: 'Yes, go ahead' } });
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(seen.length, 1, 'the follow-up waits while the asking run finishes');
    release();
    await run;
    for (let i = 0; i < 150 && seen.length < 2; i += 1) await new Promise((res) => setTimeout(res, 20));
    assert.equal(seen.length, 2, 'then it carries on');
    assert.match(seen[1], /Yes, go ahead/);
    assert.equal(notes.some((n) => /busy/.test(n.text)), false);
  } finally {
    release();
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('back on Claude after the local brain, Claude hears what was said while it was away', async () => {
  const replies = ['Local one.', 'Local two.'];
  const t = await localServer({ 'POST /api/chat': (req, res) => ndjson(res, [part(replies.shift() || 'x'), last]) });
  const prompts = [];
  try {
    const first = await t.chat({ text: 'start my plan' });
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b' });
    await t.chat({ chatId: first.chatId, text: 'what about the open?' });
    await t.chat({ chatId: first.chatId, text: 'and the close?' });
    await t.set({ brain: 'auto' });
    const before = t.seen.length;
    await t.chat({ chatId: first.chatId, text: 'ok, write it up' });
    assert.equal(t.seen.length, before + 1);
    const chat = (await t.get(`/api/chats/${first.chatId}`)).body;
    const lastUser = chat.messages.filter((m) => m.role === 'user').at(-1);
    assert.equal(lastUser.text, 'ok, write it up', 'sir sees only what he typed');
    prompts.push(...t.prompts);
    const sent = t.prompts.at(-1);
    assert.match(sent, /local brain/i);
    assert.match(sent, /what about the open\?/);
    assert.match(sent, /Local one\./);
    assert.match(sent, /and the close\?/);
    assert.match(sent, /Local two\./);
    assert.match(sent, /ok, write it up/);
    assert.doesNotMatch(t.prompts[0], /local brain/i, 'nothing to catch up on the first time');
  } finally {
    await t.done();
  }
});

// ---- v5.1: HACK MODE, the boot screen, self-improve

// The first lines of the live channel after it opens (the hello, then what follows).
function liveLines(port, auth, count) {
  return new Promise((resolve, reject) => {
    const lines = [];
    let buf = '';
    const req = request({ host: '127.0.0.1', port, path: '/api/live', headers: auth }, (res) => {
      res.on('data', (c) => {
        buf += c;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = JSON.parse(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          if (line.type !== 'ping' && line.type !== 'browser') lines.push(line);
          if (lines.length >= count) {
            resolve(lines);
            req.destroy();
            return;
          }
        }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.end();
  });
}

test('HACK MODE: POST /api/hack switches it, tells every window, and the settings show it', () => withServer(async (s, auth) => {
  const live = liveLines(s.port, auth, 3);
  await new Promise((r) => setTimeout(r, 100));
  const on = await call(s.port, { method: 'POST', path: '/api/hack', headers: auth, body: { on: true } });
  assert.equal(on.status, 200);
  assert.deepEqual(JSON.parse(on.body), { hackMode: true });
  const st = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  assert.equal(st.settings.hackMode, true);
  const off = await call(s.port, { method: 'POST', path: '/api/hack', headers: auth, body: { on: false } });
  assert.deepEqual(JSON.parse(off.body), { hackMode: false });
  const [hello, ev1, ev2] = await live;
  assert.equal(hello.type, 'hello');
  assert.equal(hello.hack, false);
  assert.deepEqual(ev1, { type: 'hack', on: true });
  assert.deepEqual(ev2, { type: 'hack', on: false });
  const bad = await call(s.port, { method: 'POST', path: '/api/hack', headers: auth, body: { on: 'yes' } });
  assert.equal(bad.status, 400);
  const noToken = await call(s.port, { method: 'POST', path: '/api/hack', headers: { host: auth.host }, body: { on: true } });
  assert.equal(noToken.status, 401);
}));

test('a HACK MODE turn: the safety check is off live, nothing is backed up, and Claude is told', async () => {
  const t = await capturingServer();
  try {
    await call(t.s.port, { method: 'POST', path: '/api/hack', headers: t.auth, body: { on: true } });
    await t.chat({ text: 'open Spotify' });
    const opts = t.seen.at(-1);
    const guard = await opts.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'format D: /q' } }, 't1', { signal: new AbortController().signal });
    assert.deepEqual(guard, {}, 'nothing asks first');
    assert.equal(opts.hooks.PreToolUse[0].hooks.length, 1, 'no backup hook');
    assert.match(opts.systemPrompt.append, /HACK MODE is on/);
  } finally {
    await t.done();
  }
});

test('the screenshot detail setting reaches the computer at once', async () => {
  const calls = [];
  const fake = { setDetail: (n) => calls.push(['detail', n]), prune: () => calls.push(['prune']), helper: null };
  const t = await capturingServer({ makeComputer: () => fake });
  try {
    assert.deepEqual(calls, [['prune']], 'old screenshots are cleared at start');
    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { screenDetail: 'low' } });
    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { screenDetail: 'low', theme: 'light' } });
    assert.deepEqual(calls, [['prune'], ['detail', 'low']]);
    const bad = await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { screenDetail: 'ultra' } });
    assert.equal(bad.status, 400);
  } finally {
    await t.done();
  }
});

test('/api/boot answers fast with what the boot screen announces', async () => {
  const t = await localServer();
  try {
    await t.set({ localModel: 'qwen2.5:7b' });
    const started = Date.now();
    const { status, body: b } = await t.get('/api/boot');
    assert.equal(status, 200);
    assert.ok(Date.now() - started < 1500, `answered in ${Date.now() - started} ms`);
    const { VERSION } = await import('../src/version.js');
    assert.equal(b.version, VERSION);
    assert.equal(b.address, 'sir');
    assert.equal(b.hackMode, false);
    assert.equal(b.platform, process.platform);
    for (const k of ['osName', 'host', 'user']) assert.equal(typeof b[k], 'string');
    assert.ok(b.cpu.threads >= 1);
    assert.equal(typeof b.cpu.model, 'string');
    assert.ok(b.ramGB > 0);
    assert.deepEqual(b.gpu, HW.gpu);
    assert.ok(Array.isArray(b.drives));
    for (const d of b.drives) assert.ok(typeof d.name === 'string' && d.totalGB >= d.freeGB && d.freeGB >= 0);
    if (process.platform === 'win32') assert.ok(b.drives.some((d) => /^[A-Z]:$/.test(d.name)));
    assert.ok(b.tools > 20, `${b.tools} tools`);
    assert.equal(typeof b.hands, 'boolean');
    assert.equal(typeof b.browser, 'boolean');
    assert.equal(typeof b.sandbox.available, 'boolean');
    assert.deepEqual(b.brains, { brain: 'auto', model: 'claude-opus-5-5', local: { running: true, models: ['qwen2.5:7b', 'llama3.2:3b', 'phi3:mini'], chosen: 'qwen2.5:7b', tools: true } });
    assert.deepEqual(b.counts, { tasks: 0, watchers: 0, memory: 0, skills: 0, chats: 0 });
    assert.deepEqual(b.improve, { last: null });
  } finally {
    await t.done();
  }
});

test('/api/boot never waits long for a slow graphics check or a hung Ollama', async () => {
  const o = await fakeOllama({ 'GET /api/tags': () => {} }); // never answers
  const t = await capturingServer({ ollama: { base: o.base, detectHardwareFn: () => new Promise(() => {}) } });
  try {
    const started = Date.now();
    const r = await call(t.s.port, { path: '/api/boot', headers: t.auth });
    const ms = Date.now() - started;
    assert.equal(r.status, 200);
    // The slow parts get about 1.8 s; the margin is for a PC busy with other work.
    assert.ok(ms < 3200, `answered in ${ms} ms`);
    const b = JSON.parse(r.body);
    assert.equal('gpu' in b, false, 'an unknown graphics card is left out, not reported missing');
    assert.equal(b.brains.local.running, false);
  } finally {
    await t.done();
    await o.close();
  }
});

// A stand-in for SelfImprove: records what the server asks of it.
function fakeImprover(over = {}) {
  const calls = [];
  let opts = null;
  const imp = {
    list: () => ({ version: '5.1.0', busy: false, jobs: [{ id: 'j1' }], backups: [], last: null }),
    lastResult: () => null,
    markSeen: () => { calls.push(['seen']); return { status: 'applied', seen: true }; },
    apply: async (id) => {
      calls.push(['apply', id]);
      if (id === 'late') throw Object.assign(new Error('That upgrade is failed, so it can\'t be applied.'), { status: 409 });
      return { id, status: 'applying' };
    },
    discard: (id) => { calls.push(['discard', id]); return { id, status: 'discarded' }; },
    rollback: async (b) => { calls.push(['rollback', b]); return { kind: 'rollback', status: 'applying' }; },
    diff: async (id) => {
      calls.push(['diff', id]);
      if (!id) throw Object.assign(new Error('That upgrade was not found.'), { status: 404 });
      return { id, text: '--- a/x\n+++ b/x\n' };
    },
    run: async () => ({}),
    ...over,
  };
  return { make: (o) => { opts = o; return imp; }, calls, opts: () => opts, imp };
}

test('the self-improve routes reach the improver and keep its error codes', async () => {
  const f = fakeImprover();
  const t = await capturingServer({ makeImprover: f.make });
  try {
    const o = f.opts();
    assert.equal(o.port(), t.s.port, 'the updater restarts Ultron on the bound port');
    assert.equal(o.rootDir, join(o.appDir, '..'));
    assert.equal(typeof o.runBrain, 'function');
    assert.equal(o.busy(), false);
    assert.equal(o.address(), 'sir');
    const get = async (path) => {
      const r = await call(t.s.port, { path, headers: t.auth });
      return { status: r.status, body: JSON.parse(r.body) };
    };
    const post = async (path, body) => {
      const r = await call(t.s.port, { method: 'POST', path, headers: t.auth, body });
      return { status: r.status, body: JSON.parse(r.body) };
    };
    assert.deepEqual((await get('/api/improve')).body.jobs, [{ id: 'j1' }]);
    assert.deepEqual((await post('/api/improve/apply', { id: 'j1' })).body, { id: 'j1', status: 'applying' });
    const late = await post('/api/improve/apply', { id: 'late' });
    assert.equal(late.status, 409);
    assert.match(late.body.error, /can't be applied/);
    assert.deepEqual((await post('/api/improve/discard', { id: 'j2' })).body, { id: 'j2', status: 'discarded' });
    assert.equal((await post('/api/improve/rollback', { backup: '5.0.9-20261214-101010' })).status, 200);
    assert.deepEqual((await post('/api/improve/seen', {})).body, { last: { status: 'applied', seen: true } });
    assert.equal((await get('/api/improve/diff?id=j1')).body.text, '--- a/x\n+++ b/x\n');
    assert.equal((await get('/api/improve/diff')).status, 404);
    assert.deepEqual(f.calls, [['apply', 'j1'], ['apply', 'late'], ['discard', 'j2'], ['rollback', '5.0.9-20261214-101010'], ['seen'], ['diff', 'j1'], ['diff', '']]);
    assert.equal((await call(t.s.port, { path: '/api/improve', headers: { host: t.auth.host } })).status, 401);
  } finally {
    await t.done();
  }
});

test('"upgrade yourself": a new chat streams the improve events, and the brain works in staging on the heavy tier, fresh', async () => {
  const staging = mkdtempSync(join(tmpdir(), 'ultron-staging-'));
  const runs = [];
  const f = fakeImprover({
    run: async ({ prompt, chat, emit, signal, review }) => {
      runs.push({ prompt, chat, review, signal });
      emit({ type: 'improve', id: 'j1', phase: 'staging' });
      const reply = await f.opts().runBrain({ cwd: staging, prompt: `[Self-improve] Request: ${prompt}`, request: prompt, chat, emit, signal });
      emit({ type: 'improve', id: 'j1', phase: 'checked', ok: !reply.error });
      emit({ type: 'improve', id: 'j1', phase: 'ready', version: '5.1.1' });
      return { id: 'j1' };
    },
  });
  const t = await capturingServer({ makeImprover: f.make });
  try {
    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { improveReview: true } });
    const r = await t.chat({ text: 'rename the Stop button', improve: true });
    assert.equal(r.status, 200);
    const ev = r.body.split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(ev[0].type, 'chat');
    assert.equal(ev[0].title, 'Upgrade: rename the Stop button');
    assert.deepEqual(ev.filter((e) => e.type === 'improve').map((e) => e.phase), ['staging', 'checked', 'ready']);
    assert.ok(ev.some((e) => e.type === 'text' && /At your service/.test(e.delta)), "the brain's own words stream too");
    assert.equal(runs[0].review, true, 'review mode comes from the setting');
    assert.equal(runs[0].prompt, 'rename the Stop button');
    const opts = t.seen.at(-1);
    assert.equal(opts.cwd, staging);
    assert.equal(opts.model, 'claude-opus-5-5', 'an errand-sized request still gets the heavy tier');
    assert.equal(opts.resume, undefined);
    assert.match(opts.systemPrompt.append, /upgrading yourself/);
    assert.ok(opts.systemPrompt.append.includes(staging));
    assert.match(t.prompts.at(-1), /\[Self-improve\] Request: rename the Stop button/);
    const chat = JSON.parse((await call(t.s.port, { path: `/api/chats/${ev[0].chatId}`, headers: t.auth })).body);
    assert.equal(chat.messages[0].text, 'rename the Stop button', 'the chat shows the request, not the brief');
    assert.deepEqual(JSON.parse((await call(t.s.port, { path: '/api/state', headers: t.auth })).body).busy, []);

    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { brain: 'pinned', model: 'claude-sonnet-5-5' } });
    await t.chat({ text: 'build a new settings page', improve: true });
    assert.equal(t.seen.at(-1).model, 'claude-sonnet-5-5', 'a pinned model is used as set');

    assert.equal((await t.chat({ text: '  ', improve: true })).status, 400);
    f.imp.list = () => ({ busy: true });
    assert.equal((await t.chat({ text: 'another', improve: true })).status, 409);
  } finally {
    await t.done();
    rmSync(staging, { recursive: true, force: true });
  }
});

test('with the local brain, an upgrade is made by the local agent with its file tools, in staging', async () => {
  const staging = mkdtempSync(join(tmpdir(), 'ultron-staging-'));
  const f = fakeImprover({
    run: async ({ prompt, chat, emit, signal }) => {
      const reply = await f.opts().runBrain({ cwd: staging, prompt: `Brief: ${prompt}`, request: prompt, chat, emit, signal });
      emit({ type: 'improve', id: 'j1', phase: 'checked', ok: !reply.error });
      return {};
    },
  });
  let n = 0;
  const steps = [callStep(['write', { path: 'src/x.js', content: 'export const x = 1;\n' }]), 'Added src/x.js.'];
  const t = await localServer({ 'POST /api/chat': (req, res, body) => scripted([steps[Math.min(n++, 1)]])(req, res, body) }, { makeImprover: f.make });
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b' });
    const r = await t.chat({ text: 'add x', improve: true });
    assert.equal(r.status, 200);
    assert.equal(t.seen.length, 0, 'Claude was not used');
    assert.equal(readFileSync(join(staging, 'src', 'x.js'), 'utf8'), 'export const x = 1;\n');
    const sent = t.o.chats()[0];
    assert.deepEqual(sent.tools.map((x) => x.function.name), ['shell', 'read', 'write', 'edit'], 'file tools only');
    assert.match(sent.messages[0].content, /upgrading yourself/);
    assert.ok(sent.messages[0].content.includes(staging));
    assert.ok(eventsOf(r).some((e) => e.type === 'improve' && e.ok === true));
    const reply = eventsOf(r).find((e) => e.type === 'reply');
    assert.equal(reply.changes, 0, 'the staging copy is the safety net: no Undo is offered');
    const undo = await call(t.s.port, { method: 'POST', path: '/api/undo', headers: t.auth, body: { chatId: r.chatId, replyId: reply.id } });
    assert.equal(undo.status, 400, 'an upgrade chat can never be undone from the chat');
    assert.match(JSON.parse(undo.body).error, /Roll back/);
  } finally {
    await t.done();
    rmSync(staging, { recursive: true, force: true });
  }
});

test('back from a self-update, sir hears how it went once; the window marks it seen', async () => {
  const notes = [];
  let seen = false;
  const f = fakeImprover({ lastResult: () => ({ id: 'j1', kind: 'upgrade', status: 'rolled-back', version: '5.1.1', from: '5.1.0', at: new Date().toISOString(), prompt: 'x', reason: 'It did not answer.', seen }) });
  const t = await capturingServer({ makeImprover: f.make, notifyDesktopFn: (n) => notes.push(n), ollama: { base: 'http://127.0.0.1:9', detectHardwareFn: async () => HW } });
  try {
    assert.equal(notes.length, 1);
    assert.match(notes[0].text, /rolled back to v5\.1\.0/);
    assert.match(notes[0].text, /It did not answer\./);
    assert.deepEqual(f.calls, [], 'not marked seen by the core');
    const boot = JSON.parse((await call(t.s.port, { path: '/api/boot', headers: t.auth })).body);
    assert.equal(boot.improve.last.status, 'rolled-back');
    assert.equal(boot.improve.last.from, '5.1.0');
    seen = true;
  } finally {
    await t.done();
  }
});

test('in HACK MODE a scheduled run has no limits: the mouse, no safety check, the HACK MODE rules', async () => {
  const notes = [];
  const t = await capturingServer({ notifyDesktopFn: (n) => notes.push(n) });
  try {
    await call(t.s.port, { method: 'POST', path: '/api/hack', headers: t.auth, body: { on: true } });
    const task = t.s.scheduler.add({ title: 'Night shift', instructions: 'Tidy the desktop.', time: '23:00' });
    await t.s.scheduler.runNow(task.id);
    const opts = t.seen.at(-1);
    assert.equal(opts.disallowedTools.includes('mcp__ultron__computer'), false);
    const guard = await opts.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'format D: /q' } }, 't1', { signal: new AbortController().signal });
    assert.deepEqual(guard, {});
    assert.match(t.prompts.at(-1), /HACK MODE is on/);
    assert.doesNotMatch(t.prompts.at(-1), /off-limits/);
    assert.equal(notes.length, 1);
  } finally {
    await t.done();
  }
});

test('in HACK MODE with the local brain, a scheduled run is done by the local agent', async () => {
  const notes = [];
  let n = 0;
  const steps = [callStep(['write', { path: 'report.txt', content: 'all quiet' }]), 'Report written, sir.'];
  const t = await localServer({ 'POST /api/chat': (req, res, body) => scripted([steps[Math.min(n++, 1)]])(req, res, body) }, { notifyDesktopFn: (x) => notes.push(x) });
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b', hackMode: true });
    const task = t.s.scheduler.add({ title: 'Night report', instructions: 'Write a report.', time: '23:00' });
    await t.s.scheduler.runNow(task.id);
    assert.equal(t.seen.length, 0, 'Claude was not used');
    assert.equal(readFileSync(join(t.dir, 'Documents', 'Ultron Workspace', 'report.txt'), 'utf8'), 'all quiet');
    const sent = t.o.chats()[0];
    assert.ok(sent.tools.some((x) => x.function.name === 'computer' || x.function.name === 'shell'));
    assert.match(sent.messages.at(-1).content, /HACK MODE is on/);
    assert.equal(notes.length, 1);
    assert.match(notes[0].text, /Report written/);

    await t.set({ hackMode: false });
    await t.s.scheduler.runNow(task.id);
    assert.equal(t.seen.length, 1, 'with HACK MODE off, runs stay with Claude');
  } finally {
    await t.done();
  }
});

test('the mind lists every chat and note as dots', () => withServer(async (s, auth) => {
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'trim the intro clip please' } });
  const chatId = JSON.parse(r.body.trim().split('\n')[0]).chatId;
  await call(s.port, { method: 'POST', path: '/api/memory/remember', headers: auth, body: { fact: 'Trim the intro clip on Friday' } });
  const g = JSON.parse((await call(s.port, { path: '/api/mind', headers: auth })).body);
  assert.equal(g.regions.length, 7);
  const star = g.nodes.find((n) => n.id === `c:${chatId}`);
  assert.equal(star.region, 'video');
  assert.ok(g.nodes.some((n) => n.id === `x:${chatId}:0` && n.text.includes('At your service')));
  const fact = g.nodes.find((n) => n.kind === 'memory' && n.title.startsWith('Trim the intro'));
  assert.ok(g.links.some(([a, b]) => a === fact.id && b === `c:${chatId}`), 'the note is threaded to the chat about it');
  assert.equal((await call(s.port, { path: '/api/mind', headers: { host: auth.host } })).status, 401, 'the token is needed');
  const lite = JSON.parse((await call(s.port, { path: '/api/mind?lite=1', headers: auth })).body);
  assert.deepEqual(Object.keys(lite).sort(), ['counts', 'regions'], 'the light answer has just the region sizes');
  assert.equal(lite.regions.find((r) => r.key === 'video').count, g.regions.find((r) => r.key === 'video').count);
}));

async function withDigestServer({ ollamaReply, queryFn }, fn) {
  const o = await fakeOllama(ollamaReply ? { 'POST /api/chat': (req, res) => sendJson(res, 200, { message: { role: 'assistant', content: ollamaReply }, done: true }) } : {});
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let clock = Date.now();
  const s = await startServer({ dataDir: dir, port: 0, queryFn: queryFn || fakeQuery(), home: dir, ollama: { base: o.base, detectHardwareFn: () => ({ ramGB: 32, cpuCores: 8, gpu: null }) }, clock: () => clock });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    await fn(s, auth, { later: (ms) => { clock += ms; }, setClock: (ms) => { clock = ms; }, ollama: o });
  } finally {
    await s.close();
    await o.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function twoTurns(s, auth) {
  const first = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'Status report' } });
  const chatId = JSON.parse(first.body.trim().split('\n')[0]).chatId;
  await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { chatId, text: 'And the folder?' } });
  return chatId;
}

test('a quiet chat gets a digest from the local brain, shown on its dot', () => withDigestServer({ ollamaReply: 'Sir asked for a status report on the folder; all is well.' }, async (s, auth, { later, ollama }) => {
  await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { localModel: 'qwen2.5:7b' } });
  const chatId = await twoTurns(s, auth);
  assert.equal(await s.digester.tick(), null, 'not while the chat is fresh');
  later(11 * 60 * 1000);
  const d = await s.digester.tick();
  assert.equal(d.by, 'local');
  const g = JSON.parse((await call(s.port, { path: '/api/mind', headers: auth })).body);
  assert.equal(g.nodes.find((n) => n.id === `c:${chatId}`).text, 'Sir asked for a status report on the folder; all is well.');
  const req = ollama.seen.find((r) => r.url === '/api/chat' && r.body.stream === false);
  assert.equal('tools' in req.body, false);
  assert.match(req.body.messages[1].content, /Status report/);
}));

test('without a local brain, Haiku writes the digest and its cost counts toward today', () => {
  const calls = [];
  const queryFn = ({ prompt, options }) => {
    calls.push(options);
    if (options.model !== 'claude-haiku-5-5' || options.maxTurns !== 1) return fakeQuery()({ prompt, options });
    return (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 'd', message: { id: 'd1', content: [{ type: 'text', text: 'Sir asked for a status report and his notes.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.0005, num_turns: 1, session_id: 'd', modelUsage: { 'claude-haiku-5-5': { inputTokens: 900, outputTokens: 40, costUSD: 0.0005 } } };
    })();
  };
  return withDigestServer({ queryFn }, async (s, auth, { later }) => {
    await twoTurns(s, auth);
    later(11 * 60 * 1000);
    const d = await s.digester.tick();
    assert.equal(d.by, 'claude');
    const haiku = calls.find((o) => o.model === 'claude-haiku-5-5');
    assert.deepEqual(haiku.tools, []);
    const state = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
    assert.ok(state.usageToday.costUsd >= 0.0005, 'the digest is on today\'s bill');
  });
});

test('digests stop at the spending limit and when turned off', () => {
  let haiku = 0;
  const queryFn = ({ prompt, options }) => {
    if (options.model === 'claude-haiku-5-5' && options.maxTurns === 1) haiku += 1;
    return fakeQuery()({ prompt, options });
  };
  return withDigestServer({ queryFn }, async (s, auth, { later }) => {
    await twoTurns(s, auth);
    later(11 * 60 * 1000);
    await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { digests: 'off' } });
    assert.equal(await s.digester.tick(), null, 'off means off');
    await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { digests: 'auto', dailyBudgetUsd: 0.002 } });
    assert.equal(await s.digester.tick(), null, 'under 5 cents left: no Haiku, and no local brain');
    assert.equal(haiku, 0);
    const bad = await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { digests: 'sometimes' } });
    assert.equal(bad.status, 400);
  });
});

test('the brain lights a chat\'s dot when Ultron starts working in it', () => withServer(async (s, auth) => {
  const events = [];
  const req = request({ host: '127.0.0.1', port: s.port, path: '/api/live', headers: auth }, (res) => {
    let buf = '';
    res.on('data', (c) => {
      buf += c;
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) if (l) events.push(JSON.parse(l));
    });
  });
  req.on('error', () => {});
  req.end();
  while (!events.length) await new Promise((r) => setTimeout(r, 10));
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'Status report' } });
  const chatId = JSON.parse(r.body.trim().split('\n')[0]).chatId;
  await new Promise((r2) => setTimeout(r2, 50));
  req.destroy();
  const touch = events.find((e) => e.type === 'mind');
  assert.deepEqual(touch, { type: 'mind', chatId, touch: [`c:${chatId}`] });
}));

test('Ultron\'s tools can read the mind map and open a dot', () => withServer(async (s, auth) => {
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'Is my draft ready yet?' } });
  const chatId = JSON.parse(r.body.trim().split('\n')[0]).chatId;
  const tools = s.toolsFor({ chat: { id: 'another-chat' } });
  const defs = Object.fromEntries(tools.map((t) => [t.name, t]));
  const map = await defs.context_map.handler({}, {});
  assert.match(map.content[0].text, new RegExp(`c:${chatId}`));
  const dot = await defs.open_dot.handler({ id: `x:${chatId}:0` }, {});
  assert.match(dot.content[0].text, /Sir: Is my draft ready yet\?/);
  assert.match(dot.content[0].text, /Ultron: At your service, sir\./);
}));

test('Fresh start carries the old chat\'s digest: to Claude once, to the local brain each time', async () => {
  const t = await localServer({ 'POST /api/chat': (req, res) => ndjson(res, [part('Local hi'), last]) });
  try {
    const a = await t.chat({ text: 'Plan the launch' });
    await t.chat({ chatId: a.chatId, text: 'And the draft?' });
    const r = await call(t.s.port, { method: 'POST', path: '/api/chats/fresh', headers: t.auth, body: { chatId: a.chatId } });
    assert.equal(r.status, 200);
    const { chatId } = JSON.parse(r.body);
    assert.notEqual(chatId, a.chatId);
    const fresh = (await t.get(`/api/chats/${chatId}`)).body;
    assert.equal(fresh.carry.fromChatId, a.chatId);
    assert.match(fresh.title, /Plan the launch/);
    assert.ok(fresh.carry.digest.length >= 20);
    assert.equal(fresh.messages.length, 0);
    assert.equal(fresh.long, false);

    await t.set({ brain: 'local', localModel: 'qwen2.5:7b' });
    await t.chat({ chatId, text: 'hi local' });
    const localSent = t.o.seen.filter((x) => x.url === '/api/chat').at(-1).body;
    assert.equal(localSent.messages[0].role, 'system');
    assert.match(localSent.messages[0].content, /\[Fresh start: sir moved here from the chat "Plan the launch"/, 'the local brain has no session: the note rides with its orders');
    assert.match(localSent.messages[0].content, new RegExp(`open_dot c:${a.chatId}`), 'and it can open the old chat');
    assert.equal((await t.get(`/api/chats/${chatId}`)).body.carry.used, undefined, 'Claude still gets it later');
    await t.set({ localTools: false });
    await t.chat({ chatId, text: 'just talk' });
    const talk = t.o.seen.filter((x) => x.url === '/api/chat').at(-1).body.messages[0].content;
    assert.match(talk, /Its digest: At your service, sir\./);
    assert.doesNotMatch(talk, /open_dot/, 'a brain without tools is not told to use one');

    await t.set({ brain: 'pinned' });
    await t.chat({ chatId, text: 'where were we?' });
    assert.match(t.prompts.at(-1), /^\[Fresh start/);
    assert.match(t.prompts.at(-1), new RegExp(`open_dot c:${a.chatId}`));
    assert.match(t.prompts.at(-1), /\n\nwhere were we\?\n\(Current time/, 'then sir\'s own words');
    assert.match(t.prompts.at(-1), /Its digest: At your service, sir\./, 'the digest Haiku wrote');
    await t.chat({ chatId, text: 'and next?' });
    assert.doesNotMatch(t.prompts.at(-1), /Fresh start/, 'only once');
    const after = (await t.get(`/api/chats/${chatId}`)).body;
    assert.ok(after.messages.filter((m) => m.role === 'user').every((m) => !/Fresh start/.test(m.text)), 'sir sees his own words only');
    assert.equal(after.carry.used, true);

    const nf = await call(t.s.port, { method: 'POST', path: '/api/chats/fresh', headers: t.auth, body: { chatId: 'nope' } });
    assert.equal(nf.status, 404);
  } finally {
    await t.done();
  }
});

test('the bundled fonts are served as fonts', () => withServer(async (s, auth) => {
  const r = await call(s.port, { path: '/vendor/fonts/Silkscreen-400.woff2', headers: { host: auth.host } });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'font/woff2');
  const page = await call(s.port, { path: '/', headers: { host: auth.host } });
  assert.match(page.body, /<script src="brain\.js" defer><\/script>/, 'the brain renderer loads with the page');
}));

// Raw response bytes, for gzip, HEAD and 304 checks where the body may be binary or empty.
function rawCall(port, { method = 'GET', path, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('static assets are cached, compressed, revalidated, and stay fresh after edits', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-static-data-'));
  const appDir = mkdtempSync(join(tmpdir(), 'ultron-static-app-'));
  mkdirSync(join(appDir, 'public'), { recursive: true });
  mkdirSync(join(appDir, 'seed'), { recursive: true });
  const indexHtml = '<!doctype html><meta name="ultron-token" content="__ULTRON_TOKEN__"><script src="app.js"></script>';
  const firstJs = 'console.log("first version");\n'.repeat(80);
  writeFileSync(join(appDir, 'public', 'index.html'), indexHtml);
  writeFileSync(join(appDir, 'public', 'app.js'), firstJs);
  writeFileSync(join(appDir, 'public', 'ultron.woff2'), Buffer.from([0, 1, 2, 3, 4]));
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), home: dir, appDir });
  const host = `127.0.0.1:${s.port}`;
  try {
    const gz = await rawCall(s.port, { path: '/app.js', headers: { host, 'accept-encoding': 'gzip' } });
    assert.equal(gz.status, 200);
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.equal(gz.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.match(gz.headers.vary, /Accept-Encoding/i);
    assert.equal(gz.headers['cache-control'], 'no-cache');
    assert.match(gz.headers.etag, /^"[^"]+"$/);
    assert.equal(Number(gz.headers['content-length']), gz.body.length);
    const jsText = gunzipSync(gz.body).toString('utf8');
    assert.equal(jsText, firstJs);

    const plain = await rawCall(s.port, { path: '/app.js', headers: { host } });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(plain.headers.etag, gz.headers.etag, 'same file, same ETag in both encodings');
    assert.equal(plain.body.toString('utf8'), firstJs);

    const fresh = await rawCall(s.port, { path: '/app.js', headers: { host, 'accept-encoding': 'gzip', 'if-none-match': gz.headers.etag } });
    assert.equal(fresh.status, 304);
    assert.equal(fresh.body.length, 0);
    assert.equal(fresh.headers.etag, gz.headers.etag);

    const weak = await rawCall(s.port, { path: '/app.js', headers: { host, 'if-none-match': `W/${gz.headers.etag}` } });
    assert.equal(weak.status, 304, 'a weak ETag in If-None-Match also matches');

    const head = await rawCall(s.port, { path: '/app.js', method: 'HEAD', headers: { host, 'accept-encoding': 'gzip' } });
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-encoding'], 'gzip');
    assert.equal(head.body.length, 0);
    assert.equal(Number(head.headers['content-length']), gz.body.length);

    const font = await rawCall(s.port, { path: '/ultron.woff2', headers: { host, 'accept-encoding': 'gzip' } });
    assert.equal(font.status, 200);
    assert.equal(font.headers['content-type'], 'font/woff2');
    assert.equal(font.headers['content-encoding'], undefined, 'fonts are not gzipped');
    assert.deepEqual([...font.body], [0, 1, 2, 3, 4]);

    const page = await rawCall(s.port, { path: '/', headers: { host, 'accept-encoding': 'gzip' } });
    assert.equal(page.status, 200);
    assert.equal(page.headers['content-encoding'], 'gzip');
    assert.equal(page.headers['cache-control'], 'no-store', 'the page with the launch token is never cached');
    assert.match(page.headers.vary, /Accept-Encoding/i);
    const html = gunzipSync(page.body).toString('utf8');
    assert.ok(html.includes(s.token), 'the page carries this launch token');
    assert.equal(html.includes('__ULTRON_TOKEN__'), false);

    // A second core has a different token: its ETag differs and its page carries its own token.
    const s2 = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), home: dir, appDir });
    try {
      const page2 = await rawCall(s2.port, { path: '/', headers: { host: `127.0.0.1:${s2.port}`, 'if-none-match': page.headers.etag } });
      assert.equal(page2.status, 200, 'the tokenized page is never answered 304 from another launch');
      assert.notEqual(page2.headers.etag, page.headers.etag);
      assert.ok(page2.body.toString('utf8').includes(s2.token));
    } finally {
      await s2.close();
    }

    // Editing a file invalidates the in-memory copy (same-size content too).
    const secondJs = 'console.log("second version");\n'.repeat(80);
    writeFileSync(join(appDir, 'public', 'app.js'), secondJs);
    const later = new Date(Date.now() + 2000);
    utimesSync(join(appDir, 'public', 'app.js'), later, later);
    const changed = await rawCall(s.port, { path: '/app.js', headers: { host, 'if-none-match': gz.headers.etag } });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.etag, gz.headers.etag);
    assert.equal(changed.body.toString('utf8'), secondJs);

    const bad = await rawCall(s.port, { path: '/..%2f..%2fpackage.json', headers: { host } });
    assert.equal(bad.status, 404, 'path traversal is still refused');
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(appDir, { recursive: true, force: true });
  }
});

test('deleting a chat deletes its digest too', () => {
  const queryFn = ({ prompt, options }) => {
    if (options.model !== 'claude-haiku-5-5' || options.maxTurns !== 1) return fakeQuery()({ prompt, options });
    return (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 'd', message: { id: 'd1', content: [{ type: 'text', text: 'Sir asked for a status report and his notes.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.0005, num_turns: 1, session_id: 'd' };
    })();
  };
  return withDigestServer({ queryFn }, async (s, auth, { later }) => {
    const chatId = await twoTurns(s, auth);
    later(11 * 60 * 1000);
    assert.equal((await s.digester.tick()).chatId, chatId);
    const file = join(s.paths.data, 'digests.json');
    assert.match(readFileSync(file, 'utf8'), new RegExp(chatId));
    const del = await call(s.port, { method: 'DELETE', path: `/api/chats/${chatId}`, headers: auth });
    assert.equal(del.status, 200);
    assert.doesNotMatch(readFileSync(file, 'utf8'), new RegExp(chatId), 'no summary of a deleted chat is kept');
  });
});

test('Fresh start asks Haiku first when allowed, so sir is not kept waiting on a slow local brain', () => {
  const asked = [];
  const queryFn = ({ prompt, options }) => {
    if (options.model !== 'claude-haiku-5-5' || options.maxTurns !== 1) return fakeQuery()({ prompt, options });
    asked.push('haiku');
    return (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 'd', message: { id: 'd1', content: [{ type: 'text', text: 'Haiku: sir asked for a status report and his notes.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.0005, num_turns: 1, session_id: 'd' };
    })();
  };
  return withDigestServer({ ollamaReply: 'Local: sir asked for a status report and his notes.', queryFn }, async (s, auth) => {
    await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { localModel: 'qwen2.5:7b' } });
    const chatId = await twoTurns(s, auth);
    const r = JSON.parse((await call(s.port, { method: 'POST', path: '/api/chats/fresh', headers: auth, body: { chatId } })).body);
    assert.equal(r.by, 'claude');
    assert.deepEqual(asked, ['haiku']);
    await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { digests: 'local' } });
    await twoTurns(s, auth);
    const chats = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body).chats;
    const r2 = JSON.parse((await call(s.port, { method: 'POST', path: '/api/chats/fresh', headers: auth, body: { chatId: chats[0].id } })).body);
    assert.equal(r2.by, 'local', 'Local only still means local only');
  });
});

test('Fresh start does not wait long on a stuck local brain', async () => {
  const o = await fakeOllama({ 'POST /api/chat': (req, res, body) => { if (body.stream === false) setTimeout(() => sendJson(res, 200, { message: { content: 'too late' }, done: true }), 3000); else ndjson(res, [part('hi'), last]); } });
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), home: dir, ollama: { base: o.base, detectHardwareFn: () => ({ ramGB: 32, cpuCores: 8, gpu: null }) }, freshLocalTimeoutMs: 300 });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    await call(s.port, { method: 'POST', path: '/api/settings', headers: auth, body: { localModel: 'qwen2.5:7b', digests: 'local' } });
    const chatId = await twoTurns(s, auth);
    const t0 = Date.now();
    const r = JSON.parse((await call(s.port, { method: 'POST', path: '/api/chats/fresh', headers: auth, body: { chatId } })).body);
    assert.equal(r.by, 'extract', 'falls back to the free digest');
    assert.ok(Date.now() - t0 < 2500, `waited ${Date.now() - t0} ms`);
  } finally {
    await s.close();
    await o.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The local brain is writing a digest of the quiet chat in the background when sir wants it.
// Like the real Ollama, this one answers one request at a time, and a dropped request gives up its place.
async function whileDigesting(fn) {
  let line = Promise.resolve();
  let begun;
  const writing = new Promise((r) => { begun = r; });
  const seen = { slow: 0, dropped: 0 };
  const o = await fakeOllama({ 'POST /api/chat': (req, res, body) => {
    let gone = false;
    const closed = new Promise((r) => res.on('close', () => { gone = !res.writableFinished; r(); }));
    line = line.then(async () => {
      if (!gone && /^Chat: Status report/.test(body.messages[1]?.content || '') && !seen.slow) {
        seen.slow += 1;
        begun();
        await Promise.race([closed, new Promise((r) => setTimeout(r, 5000).unref())]);
      }
      if (gone) { seen.dropped += 1; return; }
      sendJson(res, 200, { message: { role: 'assistant', content: 'Sir asked for a status report on the folder; all is well.' }, eval_count: 20, eval_duration: 1e9, done: true });
    });
  } });
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let clock = Date.now();
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), home: dir, ollama: { base: o.base, detectHardwareFn: () => ({ ramGB: 32, cpuCores: 8, gpu: null }) }, clock: () => clock, freshLocalTimeoutMs: 2000 });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  const post = async (path, body) => JSON.parse((await call(s.port, { method: 'POST', path, headers: auth, body })).body.trim().split('\n')[0]);
  try {
    await post('/api/settings', { localModel: 'qwen2.5:7b', digests: 'local' });
    const long = (await post('/api/chat', { text: 'Plan the launch' })).chatId;
    await post('/api/chat', { chatId: long, text: 'And the draft?' });
    const quiet = await twoTurns(s, auth);
    clock += 11 * 60 * 1000;
    const background = s.digester.tick();
    await writing;
    await fn({ s, post, long, quiet, background, seen });
  } finally {
    await s.close();
    await o.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Fresh start goes ahead of a digest the local brain is writing in the background', () => whileDigesting(async ({ s, post, long, quiet, background }) => {
  const r = await post('/api/chats/fresh', { chatId: long });
  assert.equal(r.by, 'local', 'sir is served first');
  assert.equal(await background, null, 'the background digest gave way');
  const later = await s.digester.tick();
  assert.deepEqual([later?.chatId, later?.by], [quiet, 'local'], 'and it is written at the next chance');
}));

test('the speed test goes ahead of a background digest too', () => whileDigesting(async ({ post, seen }) => {
  const r = await post('/api/local/test', { model: 'qwen2.5:7b' });
  assert.equal(r.tokensPerSec, 20);
  assert.equal(seen.dropped, 1, 'it did not wait for the digest to be finished');
}));

test('the demo never writes digests: it shares the data folder, and its answers are scripted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let haiku = 0;
  const queryFn = ({ prompt, options }) => { if (options.maxTurns === 1) haiku += 1; return fakeQuery()({ prompt, options }); };
  let clock = Date.now();
  const s = await startServer({ dataDir: dir, port: 0, queryFn, home: dir, demo: true, ollama: { base: 'http://127.0.0.1:9', detectHardwareFn: async () => HW }, clock: () => clock });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    const chatId = await twoTurns(s, auth);
    clock += 11 * 60 * 1000;
    assert.equal(await s.digester.tick(), null);
    const r = JSON.parse((await call(s.port, { method: 'POST', path: '/api/chats/fresh', headers: auth, body: { chatId } })).body);
    assert.equal(r.by, 'extract', 'Fresh start uses the free digest');
    assert.equal(haiku, 0);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every window hears when a reply starts and ends', () => withServer(async (s, auth) => {
  const events = [];
  const req = request({ host: '127.0.0.1', port: s.port, path: '/api/live', headers: auth }, (res) => {
    let buf = '';
    res.on('data', (c) => { buf += c; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) if (l) events.push(JSON.parse(l)); });
  });
  req.on('error', () => {});
  req.end();
  while (!events.length) await new Promise((r) => setTimeout(r, 10));
  const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'Status report' } });
  const chatId = JSON.parse(r.body.trim().split('\n')[0]).chatId;
  for (let i = 0; i < 100 && events.filter((e) => e.type === 'turn').length < 2; i += 1) await new Promise((q) => setTimeout(q, 20));
  req.destroy();
  assert.deepEqual(events.filter((e) => e.type === 'turn'), [{ type: 'turn', phase: 'start', chatId }, { type: 'turn', phase: 'end', chatId }]);
}));

test('Fresh start again and again: the first chat is still within reach, and the title does not grow', () => withServer(async (s, auth) => {
  const fresh = async (chatId) => JSON.parse((await call(s.port, { method: 'POST', path: '/api/chats/fresh', headers: auth, body: { chatId } })).body);
  const a = await twoTurns(s, auth);
  const b = await fresh(a);
  await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { chatId: b.chatId, text: 'Make the button green' } });
  const c = await fresh(b.chatId);
  assert.equal(c.title, b.title);
  assert.equal(c.title.split('continued').length, 2);
  const chat = JSON.parse((await call(s.port, { path: `/api/chats/${c.chatId}`, headers: auth })).body);
  assert.equal(chat.carry.fromChatId, b.chatId);
  assert.equal(chat.carry.before, a);
}));

test('HACK MODE switched off in the middle of a local reply: the safety check is back for its next step', async () => {
  let n = 0;
  let reached;
  const second = new Promise((r) => { reached = r; });
  let go;
  const gate = new Promise((r) => { go = r; });
  const steps = [callStep(['write', { path: 'a.txt', content: 'one' }]), callStep(['write', { path: 'b.txt', content: 'two' }, 'c1'], ['shell', { command: 'shutdown /s /t 99999' }, 'c2']), 'Done, sir.'];
  const t = await localServer({ 'POST /api/chat': async (req, res, body) => { const step = steps[Math.min(n, 2)]; n += 1; if (n === 2) { reached(); await gate; } return scripted([step])(req, res, body); } });
  const events = [];
  try {
    await t.set({ brain: 'local', localModel: 'qwen2.5:7b', hackMode: true });
    const done = new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: t.s.port, method: 'POST', path: '/api/chat', headers: { ...t.auth, 'content-type': 'application/json' } }, (res) => {
        let buf = '';
        res.on('data', (c) => {
          buf += c;
          const lines = buf.split('\n');
          buf = lines.pop();
          for (const l of lines.filter(Boolean)) {
            const ev = JSON.parse(l);
            events.push(ev);
            if (ev.type === 'confirm') call(t.s.port, { method: 'POST', path: '/api/confirm', headers: t.auth, body: { id: ev.id, allow: false } });
          }
        });
        res.on('end', resolve);
      });
      req.on('error', reject);
      req.end(JSON.stringify({ text: 'do the job' }));
    });
    await second;
    await call(t.s.port, { method: 'POST', path: '/api/hack', headers: t.auth, body: { on: false } });
    go();
    await done;
    assert.equal(events.filter((e) => e.type === 'confirm').length, 1, 'it asks first again');
    assert.equal(events.filter((e) => e.type === 'tool_end').at(-1).isError, true, 'and the no counts');
    assert.equal(events.find((e) => e.type === 'reply').changes, 1, 'the file written after the switch can be undone');
  } finally {
    go();
    await t.done();
  }
});

test('shutting down in the middle of a reply saves what was said and done so far', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let said;
  const speaking = new Promise((r) => { said = r; });
  const queryFn = ({ prompt }) => {
    let end;
    const stopped = new Promise((r) => { end = r; });
    const gen = (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { id: 'm1', content: [{ type: 'text', text: 'First half of a long answer.' }] } };
      said();
      await stopped;
      yield { type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, duration_ms: 5, num_turns: 1, session_id: 's1' };
    }());
    gen.interrupt = async () => { end(); };
    return gen;
  };
  const s = await startServer({ dataDir: dir, port: 0, queryFn, home: dir });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'a long one' } }).catch(() => {});
    await speaking;
    await new Promise((r) => setTimeout(r, 50));
    await s.close();
    const files = readdirSync(join(dir, 'chats')).filter((f) => f !== 'index.json');
    const chat = JSON.parse(readFileSync(join(dir, 'chats', files[0]), 'utf8'));
    assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant']);
    assert.match(chat.messages[1].segments[0].text, /First half/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with less than half a cent left, the reply still runs under the remaining limit, not with none', async () => {
  const t = await capturingServer();
  const { UsageStore, localDate } = await import('../src/usage.js');
  try {
    new UsageStore(join(t.dir, 'usage.json')).add(localDate(), { input: 1, output: 1, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 4.996, contextWindow: 1, context: 1 });
    await call(t.s.port, { method: 'POST', path: '/api/settings', headers: t.auth, body: { dailyBudgetUsd: 5, brain: 'pinned', model: 'claude-sonnet-5-5' } });
    const r = await t.chat({ text: 'hello' });
    assert.equal(r.status, 200);
    const left = t.seen.at(-1).maxBudgetUsd;
    assert.ok(left > 0 && left <= 0.01, `the small limit is still passed to the engine: ${left}`);
  } finally {
    await t.done();
  }
});

test('a missing work folder is made again, so messages keep working without a restart', async () => {
  const t = await capturingServer();
  try {
    const work = join(t.dir, 'Documents', 'Ultron Workspace');
    rmSync(work, { recursive: true, force: true });
    assert.equal(existsSync(work), false);
    const r = await t.chat({ text: 'hello again' });
    assert.equal(r.status, 200);
    assert.equal(existsSync(work), true);
    assert.equal(t.seen.at(-1).cwd, work);
  } finally {
    await t.done();
  }
});

test('a reminder that comes due while ULTRON shuts down stays pending for the next start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let began;
  const started = new Promise((r) => { began = r; });
  const queryFn = ({ prompt }) => {
    let stopIt;
    const stopped = new Promise((r) => { stopIt = r; });
    const gen = (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', tools: [] };
      began();
      await stopped;
      yield { type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, duration_ms: 5, num_turns: 1, session_id: 's1' };
    })();
    gen.interrupt = async () => { stopIt(); };
    return gen;
  };
  const s = await startServer({ dataDir: dir, port: 0, queryFn, home: dir, schedulerEveryMs: 0, watcherEveryMs: 0, digestEveryMs: 0 });
  try {
    const task = s.scheduler.add({ title: 'Check the open', instructions: 'Remind me to check the open.', once_at: '2099-01-01 09:25' });
    const stored = s.scheduler.get(task.id);
    stored.nextRun = Date.now() - 1000; // it has just come due
    const ticking = s.scheduler.tick();
    await started;
    await s.close();
    await ticking;
    const saved = JSON.parse(readFileSync(join(dir, 'tasks.json'), 'utf8')).find((x) => x.id === task.id);
    assert.equal(saved.done, false, 'the reminder was not used up by the shutdown');
    assert.equal(saved.nextRun, stored.nextRun, 'it is still due at the same time');
    assert.equal(saved.lastRun, null);
    assert.equal(saved.runs, 0);
    assert.ok(saved.chatId, 'the chat started for the run is kept, so a retry does not leave it orphaned');
    assert.equal(JSON.parse(readFileSync(join(dir, 'chats', `${saved.chatId}.json`), 'utf8')).title, 'Scheduled · Check the open');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('while Ultron waits for an OK, the state names it so a reloaded window can bring the card back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  let answered;
  const answerP = new Promise((r) => { answered = r; });
  const queryFn = ({ prompt, options }) => {
    const gen = (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      const out = await options.hooks.PreToolUse[0].hooks[0](
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'shutdown /s /t 99999' } },
        't1',
        { signal: new AbortController().signal },
      );
      answered(out);
      yield { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', tools: [] };
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { id: 'm1', content: [{ type: 'text', text: 'OK, sir.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.001, duration_ms: 5, num_turns: 1, session_id: 's1' };
    })();
    gen.interrupt = async () => {};
    return gen;
  };
  const s = await startServer({ dataDir: dir, port: 0, queryFn, home: dir });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text: 'shutdown test' } }).catch(() => {});
    let st = null;
    for (let i = 0; i < 100; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      st = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
      if (st.confirms?.length) break;
    }
    assert.equal(st.confirms.length, 1);
    const [c] = st.confirms;
    assert.equal(c.command, 'shutdown /s /t 99999');
    assert.ok(Array.isArray(c.reasons) && c.reasons.length > 0);
    assert.ok(c.chatId);
    const answer = await call(s.port, { method: 'POST', path: '/api/confirm', headers: auth, body: { id: c.id, allow: false } });
    assert.equal(JSON.parse(answer.body).ok, true);
    const out = await answerP;
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('picture gallery routes: list, serve bytes, open in browser, remove, and open the images folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-server-'));
  const images = join(dir, 'images');
  mkdirSync(images, { recursive: true });
  const jpg = 'ultron-generated-abc123.jpg';
  const png = 'ultron-photo-def456.png';
  const jpgBytes = Buffer.from('fake-jpeg-bytes');
  const pngBytes = Buffer.from('fake-png-bytes');
  writeFileSync(join(images, jpg), jpgBytes);
  writeFileSync(join(images, png), pngBytes);
  notePicture(images, { file: jpg, prompt: 'a red Lamborghini Temerario', source: 'generated', width: 1024, height: 768, bytes: jpgBytes.length, createdAt: 2000 });
  notePicture(images, { file: png, prompt: 'lambo photo', source: 'search', width: 800, height: 600, bytes: pngBytes.length, createdAt: 1000 });
  const opened = [];
  const folders = [];
  const fake = {
    async open(p) { opened.push(p); return { open: true }; },
    async state() { return { open: false, url: '', title: '' }; },
    async addViewer() {},
    removeViewer() {},
    async userInput() { return {}; },
    async close() {},
  };
  const s = await startServer({ dataDir: dir, port: 0, queryFn: fakeQuery(), home: dir, makeBrowser: () => fake, openFolderFn: (p) => folders.push(p) });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  try {
    // Every gallery call needs the launch token, like the rest of the API.
    assert.equal((await call(s.port, { path: '/api/pictures', headers: { host: auth.host } })).status, 401);
    assert.equal((await call(s.port, { path: `/api/pictures/${jpg}`, headers: { host: auth.host } })).status, 401);

    const list = await call(s.port, { path: '/api/pictures', headers: auth });
    assert.equal(list.status, 200);
    const listBody = JSON.parse(list.body);
    assert.equal(listBody.total, 2, 'the gallery reports how many pictures exist in total');
    const pics = listBody.pictures;
    assert.equal(pics.length, 2);
    const first = pics.find((x) => x.file === jpg);
    assert.equal(first.prompt, 'a red Lamborghini Temerario');
    assert.equal(first.source, 'generated');
    assert.equal(first.favorite, false, 'pictures start without a star');
    assert.equal(pics.find((x) => x.file === png).source, 'search');
    const one = JSON.parse((await call(s.port, { path: '/api/pictures?limit=1', headers: auth })).body);
    assert.equal(one.pictures.length, 1);
    assert.equal(one.total, 2, 'total stays the full count when the list is limited');

    // Stars: the API sets and clears them, and filters search by words and favorites.
    assert.equal((await call(s.port, { method: 'POST', path: '/api/pictures/favorite', headers: { host: auth.host }, body: { file: jpg, favorite: true } })).status, 401);
    assert.equal((await call(s.port, { method: 'POST', path: '/api/pictures/open', headers: { host: auth.host }, body: { file: jpg } })).status, 401);
    const badFav = await call(s.port, { method: 'POST', path: '/api/pictures/favorite', headers: auth, body: { file: jpg, favorite: 'yes' } });
    assert.equal(badFav.status, 400);
    assert.match(JSON.parse(badFav.body).error, /favorite: true or false/i);
    const missingFav = await call(s.port, { method: 'POST', path: '/api/pictures/favorite', headers: auth, body: { file: '../secret.jpg', favorite: true } });
    assert.equal(missingFav.status, 404);
    const starred = await call(s.port, { method: 'POST', path: '/api/pictures/favorite', headers: auth, body: { file: jpg, favorite: true } });
    assert.equal(starred.status, 200);
    assert.deepEqual(JSON.parse(starred.body), { file: jpg, favorite: true });
    const favList = JSON.parse((await call(s.port, { path: '/api/pictures?favorite=1', headers: auth })).body);
    assert.deepEqual(favList.pictures.map((x) => x.file), [jpg]);
    assert.equal(favList.pictures[0].favorite, true);
    assert.equal(favList.total, 1);
    const wordList = JSON.parse((await call(s.port, { path: '/api/pictures?q=photo', headers: auth })).body);
    assert.deepEqual(wordList.pictures.map((x) => x.file), [png]);
    assert.equal(wordList.total, 1);
    const comboList = JSON.parse((await call(s.port, { path: '/api/pictures?q=lambo&favorite=1', headers: auth })).body);
    assert.deepEqual(comboList.pictures.map((x) => x.file), [jpg]);
    const noneList = JSON.parse((await call(s.port, { path: '/api/pictures?q=nothing-matches', headers: auth })).body);
    assert.deepEqual(noneList.pictures, []);
    assert.equal(noneList.total, 0);
    const unstarred = await call(s.port, { method: 'POST', path: '/api/pictures/favorite', headers: auth, body: { file: jpg, favorite: false } });
    assert.equal(unstarred.status, 200);
    assert.equal(JSON.parse((await call(s.port, { path: '/api/pictures?favorite=1', headers: auth })).body).total, 0);

    const got = await call(s.port, { path: `/api/pictures/${jpg}`, headers: auth });
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/jpeg');
    assert.equal(got.headers['cache-control'], 'private, max-age=3600');
    assert.equal(got.headers['x-content-type-options'], 'nosniff');
    assert.equal(got.body, jpgBytes.toString('utf8'));
    const gotPng = await call(s.port, { path: `/api/pictures/${png}`, headers: auth });
    assert.equal(gotPng.headers['content-type'], 'image/png');
    assert.equal(gotPng.body, pngBytes.toString('utf8'));

    // Unsafe or unknown names never resolve to a file.
    for (const bad of ['..%2Fconfig.json', '%2e%2e', 'pictures.json', 'nope.jpg', '..%5Cconfig.json']) {
      const r = await call(s.port, { path: `/api/pictures/${bad}`, headers: auth });
      assert.equal(r.status, 404, `${bad} is refused`);
    }

    const openedPic = await call(s.port, { method: 'POST', path: '/api/pictures/open', headers: auth, body: { file: jpg } });
    assert.equal(openedPic.status, 200);
    assert.deepEqual(JSON.parse(openedPic.body), { opened: true, file: jpg });
    assert.deepEqual(opened, [join(images, jpg)]);
    const openMissing = await call(s.port, { method: 'POST', path: '/api/pictures/open', headers: auth, body: { file: '../secret.jpg' } });
    assert.equal(openMissing.status, 404);
    assert.equal(opened.length, 1, 'a bad name never reaches the browser');

    const folder = await call(s.port, { method: 'POST', path: '/api/open-folder', headers: auth, body: { which: 'images' } });
    assert.equal(folder.status, 200);
    assert.equal(JSON.parse(folder.body).opened, images);
    assert.deepEqual(folders, [images]);

    const removed = await call(s.port, { method: 'POST', path: '/api/pictures/remove', headers: auth, body: { file: jpg } });
    assert.equal(removed.status, 200);
    assert.deepEqual(JSON.parse(removed.body), { removed: true });
    assert.equal(existsSync(join(images, jpg)), false);
    const again = await call(s.port, { method: 'POST', path: '/api/pictures/remove', headers: auth, body: { file: jpg } });
    assert.equal(again.status, 404);
    const left = JSON.parse((await call(s.port, { path: '/api/pictures', headers: auth })).body).pictures;
    assert.deepEqual(left.map((x) => x.file), [png]);
    assert.equal((await call(s.port, { path: `/api/pictures/${jpg}`, headers: auth })).status, 404);
  } finally {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chats can be pinned and renamed; other fields stay the same', () => withServer(async (s, auth) => {
  const open = async (text) => {
    const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text } });
    assert.equal(r.status, 200);
    return r.body.trim().split('\n').map((l) => JSON.parse(l))[0].chatId;
  };
  const first = await open('first chat');
  const second = await open('second chat');
  const before = JSON.parse((await call(s.port, { path: `/api/chats/${first}`, headers: auth })).body);
  assert.equal(before.pinned, false);

  const noToken = await call(s.port, { method: 'POST', path: `/api/chats/${first}/pin`, headers: { host: auth.host }, body: { pinned: true } });
  assert.equal(noToken.status, 401);
  const bad = await call(s.port, { method: 'POST', path: `/api/chats/${first}/pin`, headers: auth, body: { pinned: 'yes' } });
  assert.equal(bad.status, 400);
  assert.match(JSON.parse(bad.body).error, /pinned: true or false/i);
  const missing = await call(s.port, { method: 'POST', path: '/api/chats/00000000-0000-4000-8000-000000000000/pin', headers: auth, body: { pinned: true } });
  assert.equal(missing.status, 404);

  const pinned = await call(s.port, { method: 'POST', path: `/api/chats/${first}/pin`, headers: auth, body: { pinned: true } });
  assert.equal(pinned.status, 200);
  const pinEntry = JSON.parse(pinned.body).chat;
  assert.equal(pinEntry.id, first);
  assert.equal(pinEntry.pinned, true);
  assert.equal(pinEntry.updatedAt, before.updatedAt);
  const afterPin = JSON.parse((await call(s.port, { path: `/api/chats/${first}`, headers: auth })).body);
  assert.equal(afterPin.pinned, true);
  assert.equal(afterPin.updatedAt, before.updatedAt, 'pinning does not bump updatedAt');
  assert.deepEqual(afterPin.messages, before.messages);
  const statePinned = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  assert.equal(statePinned.chats[0].id, first, 'a pinned chat sits at the top');
  assert.equal(statePinned.chats[0].pinned, true);
  assert.ok(statePinned.chats.some((c) => c.id === second && c.pinned === false));

  const renamed = await call(s.port, { method: 'POST', path: `/api/chats/${first}/rename`, headers: auth, body: { title: '  My   pinned chat  ' } });
  assert.equal(renamed.status, 200);
  const renameEntry = JSON.parse(renamed.body).chat;
  assert.equal(renameEntry.title, 'My pinned chat');
  assert.equal(renameEntry.pinned, true);
  assert.equal(renameEntry.updatedAt, before.updatedAt, 'renaming does not bump updatedAt');
  const afterRename = JSON.parse((await call(s.port, { path: `/api/chats/${first}`, headers: auth })).body);
  assert.equal(afterRename.title, 'My pinned chat');
  assert.deepEqual(afterRename.messages, before.messages);
  const stateRenamed = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  assert.equal(stateRenamed.chats[0].title, 'My pinned chat');

  assert.equal((await call(s.port, { method: 'POST', path: `/api/chats/${first}/rename`, headers: auth, body: { title: '   ' } })).status, 400);
  assert.equal((await call(s.port, { method: 'POST', path: `/api/chats/${first}/rename`, headers: auth, body: { title: 'x'.repeat(81) } })).status, 400);
  assert.equal((await call(s.port, { method: 'POST', path: `/api/chats/${first}/rename`, headers: auth, body: { title: 42 } })).status, 400);
  const renameMissing = await call(s.port, { method: 'POST', path: '/api/chats/00000000-0000-4000-8000-000000000000/rename', headers: auth, body: { title: 'Nope' } });
  assert.equal(renameMissing.status, 404);

  const unpinned = await call(s.port, { method: 'POST', path: `/api/chats/${first}/pin`, headers: auth, body: { pinned: false } });
  assert.equal(unpinned.status, 200);
  assert.equal(JSON.parse(unpinned.body).chat.pinned, false);
  const finalChat = JSON.parse((await call(s.port, { path: `/api/chats/${first}`, headers: auth })).body);
  assert.equal(finalChat.pinned, false);
  assert.equal(finalChat.title, 'My pinned chat');
  const finalState = JSON.parse((await call(s.port, { path: '/api/state', headers: auth })).body);
  assert.equal(finalState.chats.length, 2);
  assert.ok(finalState.chats.every((c) => c.pinned === false));
}));

test('chat search route finds words in messages and answers safely', () => withServer(async (s, auth) => {
  const open = async (text) => {
    const r = await call(s.port, { method: 'POST', path: '/api/chat', headers: auth, body: { text } });
    assert.equal(r.status, 200);
    return r.body.trim().split('\n').map((l) => JSON.parse(l))[0].chatId;
  };
  const zebra = await open('zebra crossing plans');
  await open('another topic entirely');

  assert.equal((await call(s.port, { path: '/api/search?q=zebra', headers: { host: auth.host } })).status, 401);
  const found = await call(s.port, { path: '/api/search?q=ZEBRA', headers: auth });
  assert.equal(found.status, 200);
  const body = JSON.parse(found.body);
  assert.equal(body.query, 'ZEBRA');
  assert.deepEqual(body.terms, ['zebra']);
  assert.equal(body.hits.length, 1);
  assert.equal(body.hits[0].chatId, zebra);
  assert.equal(body.hits[0].role, 'user');
  assert.equal(body.hits[0].index, 0);
  assert.match(body.hits[0].snippet, /zebra/i);
  assert.equal(body.chats, 1);

  const none = JSON.parse((await call(s.port, { path: '/api/search?q=nothing-here', headers: auth })).body);
  assert.deepEqual(none.hits, []);
  assert.equal(none.total, 0);
  const blank = JSON.parse((await call(s.port, { path: '/api/search?q=', headers: auth })).body);
  assert.deepEqual(blank.hits, []);
  const limited = JSON.parse((await call(s.port, { path: '/api/search?q=zebra&limit=0', headers: auth })).body);
  assert.deepEqual(limited.hits, []);
}));
