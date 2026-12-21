import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/chats.js';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fakeOllama, send, ndjson, part, last, finish, callPart, callStep, textCallStep, scripted } from './fake-ollama.js';
import { ollamaBase, ollamaFetch, ollamaStatus, detectHardware, tuneFor, recommendModel, localPersona, runLocalTurn, ollamaCaps, capsOf, localAgentPersona, parseToolCalls, toolsUsedLine, promptProtocol, localSummarize, localSpeedTest } from '../src/local.js';
import { createLocalToolkit } from '../src/localtools.js';

const GiB = 2 ** 30;
const TUNE = { where: 'gpu', numCtx: 8192, keepAlive: '30m' };

function newChat(first = 'hello') {
  const chats = new ChatStore(mkdtempSync(join(tmpdir(), 'ultron-local-')));
  return { chats, chat: chats.create(first) };
}

test('status lists models and where a loaded one runs', async () => {
  const o = await fakeOllama();
  try {
    const s = await ollamaStatus({ base: o.base });
    assert.equal(s.running, true);
    assert.equal(s.version, '0.12.6');
    assert.deepEqual(s.models, [
      { name: 'qwen2.5:7b', sizeGB: 4.4 },
      { name: 'llama3.2:3b', sizeGB: 1.9 },
      { name: 'phi3:mini', sizeGB: 2 },
    ]);
    assert.deepEqual(s.loaded, [
      { name: 'qwen2.5:7b', where: 'gpu' },
      { name: 'llama3.2:3b', where: 'mixed' },
      { name: 'phi3:mini', where: 'cpu' },
    ]);
  } finally {
    await o.close();
  }
});

test('a stopped Ollama gives a clear error', async () => {
  const o = await fakeOllama();
  const { base } = o;
  await o.close(); // nothing listens there now
  const s = await ollamaStatus({ base });
  assert.equal(s.running, false);
  assert.deepEqual(s.models, []);
  assert.deepEqual(s.loaded, []);

  const { chats, chat } = newChat();
  const events = [];
  const reply = await runLocalTurn({ chat, text: 'hello', settings: { localModel: 'qwen2.5:7b' }, base, tune: TUNE, persona: 'P', chats, emit: (e) => events.push(e) });
  const err = events.find((e) => e.type === 'error');
  assert.equal(err.code, 'local_unavailable');
  assert.match(err.message, /Ollama isn't running/);
  assert.equal(reply.error, err.message);
  assert.deepEqual(chats.get(chat.id).messages.map((m) => m.role), ['user', 'assistant']);
  assert.equal(events.at(-1).type, 'reply');
});

test('with no local model chosen it says where to pick one', async () => {
  const { chats, chat } = newChat();
  const events = [];
  let called = false;
  const reply = await runLocalTurn({ chat, text: 'hello', settings: { localModel: '' }, base: 'http://127.0.0.1:9', fetchFn: async () => { called = true; throw new Error('should not be called'); }, tune: TUNE, persona: 'P', chats, emit: (e) => events.push(e) });
  assert.equal(called, false);
  assert.equal(events.find((e) => e.type === 'error').code, 'local_unavailable');
  assert.match(reply.error, /Pick a local model in Settings > Local brain/);
  assert.equal(chats.get(chat.id).messages.length, 2);
});

test('a local turn streams text, sends tuning and no tools', async () => {
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, [part('Good '), part('evening'), part(', sir.'), last]) });
  try {
    const { chats, chat } = newChat('earlier question');
    chat.messages.push(
      { role: 'user', text: 'earlier question', ts: 1 },
      { role: 'assistant', id: 'r1', segments: [{ type: 'text', text: 'earlier ' }, { type: 'tool', name: 'Bash', input: {}, output: 'x' }, { type: 'text', text: 'answer' }], ts: 2 },
      { role: 'assistant', id: 'r2', segments: [{ type: 'tool', name: 'Bash', input: {}, output: 'only a tool' }], ts: 3 },
    );
    chats.save(chat);
    const events = [];
    const reply = await runLocalTurn({ chat, text: 'hello', shownText: 'hello', settings: { localModel: 'qwen2.5:7b' }, base: o.base, tune: TUNE, persona: 'You are ULTRON (local).', chats, emit: (e) => events.push(e) });

    const body = o.seen.find((r) => r.url === '/api/chat').body;
    assert.equal(body.model, 'qwen2.5:7b');
    assert.equal(body.stream, true);
    assert.equal('tools' in body, false);
    assert.deepEqual(body.options, { num_ctx: 8192, temperature: 0.6, top_p: 0.9 });
    assert.equal(body.keep_alive, '30m');
    assert.deepEqual(body.messages, [
      { role: 'system', content: 'You are ULTRON (local).' },
      { role: 'user', content: 'earlier question' },
      { role: 'assistant', content: 'earlier\n\nanswer' },
      { role: 'user', content: 'hello' },
    ]);

    assert.deepEqual(events.filter((e) => e.type === 'text').map((e) => e.delta), ['Good ', 'evening', ', sir.']);
    assert.deepEqual(reply.segments, [{ type: 'text', text: 'Good evening, sir.' }]);
    assert.deepEqual(reply.brain, { kind: 'local', model: 'qwen2.5:7b' });
    assert.deepEqual(reply.usage, { input: 42, output: 7, costUsd: 0, local: true });
    assert.equal(reply.error, undefined);
    const saved = chats.get(chat.id);
    assert.equal(saved.messages.at(-2).text, 'hello');
    assert.equal(saved.messages.at(-1).id, reply.id);
    assert.equal(saved.usage, undefined, 'local tokens are not added to the chat totals');
    assert.deepEqual(events.at(-1), { type: 'reply', id: reply.id, changes: 0, brain: { kind: 'local', model: 'qwen2.5:7b' } });
  } finally {
    await o.close();
  }
});

test('only the last 20 messages go to the local model', async () => {
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, [part('ok'), last]) });
  try {
    const { chats, chat } = newChat('m0');
    for (let i = 0; i < 30; i += 1) chat.messages.push(i % 2 ? { role: 'assistant', segments: [{ type: 'text', text: `m${i}` }] } : { role: 'user', text: `m${i}` });
    await runLocalTurn({ chat, text: 'now', settings: { localModel: 'qwen2.5:7b' }, base: o.base, tune: TUNE, persona: 'P', chats, emit: () => {} });
    const { messages } = o.seen.find((r) => r.url === '/api/chat').body;
    assert.equal(messages.length, 1 + 20);
    assert.equal(messages[1].content, 'm11');
    assert.equal(messages.at(-1).content, 'now');
  } finally {
    await o.close();
  }
});

test('thinking is kept out of the reply', async () => {
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, [part('<thi'), part('nk>Let me work'), part(' it out</th'), part('ink>\n\nThe answer'), part(' is 4.'), { ...part(''), message: { role: 'assistant', content: '', thinking: 'hidden' } }, last]) });
  try {
    const { chats, chat } = newChat();
    const events = [];
    const reply = await runLocalTurn({ chat, text: '2+2?', settings: { localModel: 'qwen2.5:7b' }, base: o.base, tune: TUNE, persona: 'P', chats, emit: (e) => events.push(e) });
    assert.equal(reply.segments[0].text, 'The answer is 4.');
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.delta).join(''), 'The answer is 4.');
  } finally {
    await o.close();
  }
});

test('a broken stream keeps what arrived and frees the chat', async () => {
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => {
    ndjson(res, [part('Half a')], { end: false });
    setTimeout(() => res.destroy(), 50);
  } });
  try {
    const { chats, chat } = newChat();
    const events = [];
    const reply = await runLocalTurn({ chat, text: 'hello', settings: { localModel: 'qwen2.5:7b' }, base: o.base, tune: TUNE, persona: 'P', chats, emit: (e) => events.push(e) });
    assert.deepEqual(reply.segments, [{ type: 'text', text: 'Half a' }]);
    const err = events.find((e) => e.type === 'error');
    assert.equal(err.code, 'local_failed');
    assert.match(reply.error, /stopped mid-reply/);
    assert.equal(chats.get(chat.id).messages.at(-1).segments[0].text, 'Half a');
    assert.equal(events.at(-1).type, 'reply');
  } finally {
    await o.close();
  }
});

test("Ollama's own errors are passed on plainly", async () => {
  const o = await fakeOllama({
    'POST /api/chat': (req, res, body) => (body.model === 'missing:1b'
      ? send(res, 404, { error: 'model "missing:1b" not found, try pulling it first' })
      : send(res, 500, { error: 'model requires more system memory (10.2 GiB) than is available (6.1 GiB)' })),
  });
  try {
    const { chats, chat } = newChat();
    const events = [];
    await runLocalTurn({ chat, text: 'a', settings: { localModel: 'missing:1b' }, base: o.base, tune: TUNE, persona: 'P', chats, emit: (e) => events.push(e) });
    const missing = events.find((e) => e.type === 'error');
    assert.equal(missing.code, 'local_unavailable');
    assert.match(missing.message, /missing:1b/);
    assert.match(missing.message, /ollama pull missing:1b/);

    events.length = 0;
    await runLocalTurn({ chat, text: 'b', settings: { localModel: 'qwen2.5:7b' }, base: o.base, tune: TUNE, persona: 'P', chats, emit: (e) => events.push(e) });
    const big = events.find((e) => e.type === 'error');
    assert.equal(big.code, 'local_failed');
    assert.match(big.message, /more system memory/);
  } finally {
    await o.close();
  }
});

test('stopping a local reply keeps what arrived without an error', async () => {
  const ac = new AbortController();
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => {
    ndjson(res, [part('Partial')], { end: false });
    setTimeout(() => ac.abort(), 50);
  } });
  try {
    const { chats, chat } = newChat();
    const events = [];
    const reply = await runLocalTurn({ chat, text: 'hello', settings: { localModel: 'qwen2.5:7b' }, base: o.base, tune: TUNE, persona: 'P', chats, emit: (e) => events.push(e), signal: ac.signal });
    assert.deepEqual(reply.segments, [{ type: 'text', text: 'Partial' }]);
    assert.equal(reply.error, undefined);
    assert.equal(events.some((e) => e.type === 'error'), false);
    assert.equal(chats.get(chat.id).messages.at(-1).id, reply.id);
  } finally {
    await o.close();
  }
});

test('hardware is read from the registry or nvidia-smi', async () => {
  const fakeExec = (outputs, calls) => (cmd, args, opts, cb) => {
    calls.push(cmd);
    const out = outputs[cmd];
    setImmediate(() => (out === undefined || out instanceof Error ? cb(out || new Error(`spawn ${cmd} ENOENT`), '', '') : cb(null, out, '')));
  };
  const base = { totalmem: () => 16 * GiB, cpus: () => new Array(12).fill({}) };

  let calls = [];
  const nvidia = await detectHardware({ ...base, platform: 'win32', execFileFn: fakeExec({ 'nvidia-smi': 'NVIDIA GeForce RTX 3060, 12288\n' }, calls) });
  assert.deepEqual(nvidia, { ramGB: 16, cpuCores: 12, gpu: { name: 'NVIDIA GeForce RTX 3060', vramGB: 12 } });
  assert.deepEqual(calls, ['nvidia-smi'], 'no PowerShell needed when nvidia-smi answers');

  calls = [];
  const amd = await detectHardware({ ...base, platform: 'win32', execFileFn: fakeExec({ 'powershell.exe': JSON.stringify([{ name: 'Intel(R) UHD Graphics 770', bytes: 134217728 }, { name: 'AMD Radeon RX 6700 XT', bytes: 12868124672 }]) }, calls) });
  assert.deepEqual(amd.gpu, { name: 'AMD Radeon RX 6700 XT', vramGB: 12 });
  assert.deepEqual(calls, ['nvidia-smi', 'powershell.exe']);

  const one = await detectHardware({ ...base, platform: 'win32', execFileFn: fakeExec({ 'powershell.exe': JSON.stringify({ name: 'AMD Radeon RX 7600', bytes: 8 * GiB }) }, []) });
  assert.deepEqual(one.gpu, { name: 'AMD Radeon RX 7600', vramGB: 8 });

  const intelOnly = await detectHardware({ ...base, platform: 'win32', execFileFn: fakeExec({ 'powershell.exe': JSON.stringify([{ name: 'Intel(R) Iris(R) Xe Graphics', bytes: 2 * GiB }, { name: 'Microsoft Basic Display Adapter', bytes: 0 }]) }, []) });
  assert.equal(intelOnly.gpu, null, 'Ollama does not use Intel graphics by default');

  const broken = await detectHardware({ ...base, platform: 'win32', execFileFn: fakeExec({ 'powershell.exe': 'not json' }, []) });
  assert.equal(broken.gpu, null);

  calls = [];
  const linux = await detectHardware({ ...base, platform: 'linux', execFileFn: fakeExec({}, calls) });
  assert.deepEqual(linux, { ramGB: 16, cpuCores: 12, gpu: null });
  assert.deepEqual(calls, ['nvidia-smi']);
});

test('tuning fits the PC', () => {
  const gpu = tuneFor({ ramGB: 32, cpuCores: 16, gpu: { name: 'RTX 3060', vramGB: 12 }, modelGB: 4.4 });
  assert.equal(gpu.where, 'gpu');
  assert.equal(gpu.numCtx, 8192);
  assert.equal(gpu.keepAlive, '30m');
  assert.equal(gpu.warn, null);
  assert.match(gpu.note, /RTX 3060/);

  const mixed = tuneFor({ ramGB: 32, cpuCores: 16, gpu: { name: 'GTX 1650', vramGB: 4 }, modelGB: 7.5 });
  assert.equal(mixed.where, 'mixed');
  assert.equal(mixed.numCtx, 4096);
  assert.equal(mixed.warn, null);
  assert.match(mixed.note, /slower/);

  const cpu = tuneFor({ ramGB: 16, cpuCores: 8, gpu: null, modelGB: 4.4 });
  assert.equal(cpu.where, 'cpu');
  assert.equal(cpu.numCtx, 4096);
  assert.equal(cpu.warn, null);
  assert.match(cpu.note, /processor/);

  const sixteen = tuneFor({ ramGB: 15.7, cpuCores: 4, gpu: null, modelGB: 4.4 });
  assert.equal(sixteen.numCtx, 4096, 'a 16 GB PC reports a little under 16 GB to Windows');

  const small = tuneFor({ ramGB: 8, cpuCores: 4, gpu: null, modelGB: 7.5 });
  assert.equal(small.numCtx, 2048);
  assert.match(small.warn, /8 GB/);

  const tinyCard = tuneFor({ ramGB: 16, cpuCores: 8, gpu: { name: 'GT 1030', vramGB: 2 }, modelGB: 4.4 });
  assert.equal(tinyCard.where, 'cpu');

  const fitsCard = tuneFor({ ramGB: 8, cpuCores: 4, gpu: { name: 'RTX 3060', vramGB: 12 }, modelGB: 7.5 });
  assert.equal(fitsCard.where, 'gpu');
  assert.equal(fitsCard.warn, null, 'a model that fits on the card needs no RAM warning');

  for (const t of [gpu, mixed, cpu, small, tinyCard, fitsCard]) assert.equal('numThread' in t, false, "threads are left to Ollama's own choice");
});

test('ollamaBase only accepts loopback', () => {
  assert.equal(ollamaBase({}), 'http://127.0.0.1:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: '127.0.0.1:11500' }), 'http://127.0.0.1:11500');
  assert.equal(ollamaBase({ OLLAMA_HOST: 'http://localhost:11600' }), 'http://127.0.0.1:11600');
  assert.equal(ollamaBase({ OLLAMA_HOST: '0.0.0.0' }), 'http://127.0.0.1:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: '0.0.0.0:8080' }), 'http://127.0.0.1:8080');
  assert.equal(ollamaBase({ OLLAMA_HOST: '[::1]:11434' }), 'http://[::1]:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: '192.168.1.20:11434' }), 'http://127.0.0.1:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: 'https://ollama.example.com' }), 'http://127.0.0.1:11434');
  assert.equal(ollamaBase({ OLLAMA_HOST: 'myserver:11434' }), 'http://127.0.0.1:11434');
});

test('the local persona says plainly it has no tools', () => {
  const p = localPersona({ address: 'sir', memory: [{ date: '2026-12-01', fact: 'Prefers tea over coffee' }], today: 'Monday, December 14, 2026' });
  assert.match(p, /ULTRON/);
  assert.match(p, /"sir"/);
  assert.match(p, /no tools/i);
  for (const w of [/files/i, /commands/i, /browser/i, /mouse/i, /schedul/i]) assert.match(p, w);
  assert.match(p, /switch.{0,60}Claude/i);
  assert.match(p, /never (say|claim)/i);
  assert.match(p, /Prefers tea over coffee/);
  assert.match(p, /December 14, 2026/);
  assert.match(p, /reason through/i, 'asks for careful reasoning on hard questions');
  assert.match(p, /re-read the question/i);
  assert.match(p, /Be concrete/i);
  assert.equal(/small model/i.test(p), false, 'it does not talk itself down');
  const many = Array.from({ length: 35 }, (_, i) => ({ date: '2026-12-01', fact: `fact ${i}` }));
  many.unshift({ date: '2026-11-01', fact: 'Preference: keep answers short' });
  const withPref = localPersona({ memory: many });
  assert.match(withPref, /Preference: keep answers short/, 'old preferences are never dropped');
  assert.match(withPref, /fact 34/);
  assert.equal(withPref.includes('fact 0'), false, 'only the newest facts ride along');
});

// ---- the local agent (a toolkit makes the local brain work with tools) -------------------

const SETTINGS = { localModel: 'qwen2.5:7b', address: 'sir' };
const CAPS = { tools: true, vision: false, thinking: false, contextLength: 32768 };
const AGENT_TUNE = { where: 'gpu', numCtx: 4096, agentCtx: 8192, keepAlive: '30m' };
const SHELL_NAME = process.platform === 'win32' ? 'PowerShell' : 'Bash';
const shellSchema = { type: 'function', function: { name: 'shell', description: 'Run a command.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } };

// A toolkit that answers from a function, so a test sees exactly what the loop asks it.
function fakeKit({ answer, changes = () => 0, extra = {} } = {}) {
  const calls = [];
  return {
    schemas: [shellSchema],
    promptSpec: 'shell(command): Run a command.',
    names: ['shell'],
    knows: (n) => n === 'shell',
    changes,
    calls,
    async run(name, args, opts) {
      calls.push({ name, args, opts });
      opts.onStart?.({ canonical: SHELL_NAME, input: { command: args.command } });
      const mine = answer ? await answer(name, args, opts, calls.length) : {};
      return { canonical: SHELL_NAME, input: { command: args.command }, output: `out:${args.command}`, isError: false, ...mine };
    },
    ...extra,
  };
}

async function agent(o, toolkit, { text = 'do it', caps = CAPS, tune = AGENT_TUNE, chat: given, ...rest } = {}) {
  const made = given || newChat(text);
  const events = [];
  const reply = await runLocalTurn({ chat: made.chat, text, shownText: text, settings: SETTINGS, base: o.base, tune, persona: 'P', chats: made.chats, emit: (e) => events.push(e), toolkit, caps, ...rest });
  return { reply, events, chats: made.chats, chat: made.chat };
}
const ofType = (events, type) => events.filter((e) => e.type === type);

test('agent: a native tool loop runs end to end with events, segments and tool messages', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    [part('Checking. '), callPart(['shell', { command: 'Get-Date' }, 'c1']), finish(100, 5)],
    [part('It is '), part('late, sir.'), finish(150, 9)],
  ]) });
  try {
    const kit = fakeKit({ changes: (id) => (id ? 2 : 0) });
    const { reply, events, chats, chat } = await agent(o, kit, { text: 'what time is it' });
    const bodies = o.chats();
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0].tools, kit.schemas);
    assert.equal('think' in bodies[0], false);
    assert.deepEqual(bodies[0].options, { num_ctx: 8192, num_predict: 4096, temperature: 0.3, top_p: 0.9 });
    assert.equal(bodies[0].keep_alive, '30m');
    assert.equal(bodies[0].messages[0].content, 'P');
    assert.match(bodies[0].messages.at(-1).content, /^what time is it\n\n\(Time now: .+ ET\.\)$/);

    const [asked, back] = bodies[1].messages.slice(-2);
    assert.deepEqual(asked, { role: 'assistant', content: 'Checking.', tool_calls: [{ id: 'c1', function: { index: 0, name: 'shell', arguments: { command: 'Get-Date' } } }] });
    assert.deepEqual(back, { role: 'tool', content: 'out:Get-Date', tool_name: 'shell', tool_call_id: 'c1' });

    const start = ofType(events, 'tool_start')[0];
    const end = ofType(events, 'tool_end')[0];
    assert.deepEqual({ ...start, id: 0 }, { type: 'tool_start', id: 0, name: SHELL_NAME, input: { command: 'Get-Date' }, sub: false });
    assert.equal(end.id, start.id);
    assert.deepEqual({ name: end.name, isError: end.isError, output: end.output }, { name: SHELL_NAME, isError: false, output: 'out:Get-Date' });
    assert.equal(kit.calls[0].opts.replyId, reply.id);
    assert.equal(kit.calls[0].opts.toolUseId, start.id);

    assert.deepEqual(ofType(events, 'text').map((e) => e.delta), ['Checking. ', 'It is ', 'late, sir.']);
    assert.deepEqual(reply.segments.map((s) => s.type), ['text', 'tool', 'text']);
    assert.equal(reply.segments[0].text, 'Checking. ');
    assert.deepEqual({ ...reply.segments[1], id: 0 }, { type: 'tool', id: 0, name: SHELL_NAME, input: { command: 'Get-Date' }, sub: false, output: 'out:Get-Date', isError: false });
    assert.equal(reply.segments[1].id, start.id);
    assert.equal(reply.segments[2].text, 'It is late, sir.');

    const usage = ofType(events, 'usage').find((e) => e.phase === 'final');
    assert.deepEqual(usage.totals, { input: 250, output: 14, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextWindow: 8192, context: 159, local: true });
    assert.deepEqual(reply.usage, usage.totals);
    assert.equal(ofType(events, 'done').length, 1);
    assert.equal(ofType(events, 'error').length, 0);
    assert.deepEqual(events.at(-1), { type: 'reply', id: reply.id, changes: 2, brain: { kind: 'local', model: 'qwen2.5:7b' } });
    assert.equal(reply.changes, 2);
    const saved = chats.get(chat.id).messages;
    assert.equal(saved.at(-1).id, reply.id);
    assert.equal(saved.at(-1).segments.length, 3);
  } finally {
    await o.close();
  }
});

test('agent: tool pictures go to the window and chat, but not to a text-only model', async () => {
  const pic = { data: 'QUJD', mimeType: 'image/png' };
  const pic2 = { data: 'REVG', mimeType: 'image/jpeg' };
  const pic3 = { data: 'R0hJ', mimeType: 'image/gif' };
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['generate_image', { prompt: 'a red supercar' }, 'c-pic']),
    'Your picture is ready, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({
      canonical: 'mcp__ultron__generate_image', input: { prompt: 'a red supercar' },
      output: 'Saved picture.', pictures: [pic, pic2, pic3],
    }) });
    const { reply, events, chats, chat } = await agent(o, kit);
    const seg = reply.segments.find((s) => s.type === 'tool');
    assert.deepEqual(seg.images, [pic, pic2], 'at most two pictures stay on the tool card');
    const end = ofType(events, 'tool_end')[0];
    assert.deepEqual(end.images, [pic, pic2]);
    assert.equal(end.output, 'Saved picture.\n[image]');
    assert.equal(end.isError, false);
    assert.equal(reply.segments.at(-1).text, 'Your picture is ready, sir.');

    const bodies = o.chats();
    const sent = bodies[1].messages;
    assert.equal(sent.some((m) => m.role === 'user' && m.content === 'The picture from that step.'), false, 'text-only model gets no picture message');
    assert.equal(sent.some((m) => Array.isArray(m.images)), false);
    assert.equal(sent.some((m) => String(m.content || '').includes('QUJD')), false);
    assert.deepEqual(chats.get(chat.id).messages.at(-1).segments.find((s) => s.type === 'tool').images, [pic, pic2], 'the saved chat keeps the pictures');
  } finally {
    await o.close();
  }
});

test('agent: screenshots and other tools do not save their pictures in chat', async () => {
  const pic = { data: 'QUJD', mimeType: 'image/png' };
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'look at screen' }, 'c-shot']),
    'The screen is open, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({
      canonical: 'mcp__ultron__computer', input: { action: 'screenshot' },
      output: '[image]\nScreen 1288x725.', pictures: [pic],
    }) });
    const { reply, events, chats, chat } = await agent(o, kit);
    const seg = reply.segments.find((s) => s.type === 'tool');
    assert.equal('images' in seg, false, 'a screenshot stays out of the saved tool segment');
    const end = ofType(events, 'tool_end')[0];
    assert.equal('images' in end, false, 'a screenshot stays out of the window event');
    assert.equal(end.output.includes('[image]'), true);
    assert.equal(chats.get(chat.id).messages.at(-1).segments.find((s) => s.type === 'tool').images, undefined);
  } finally {
    await o.close();
  }
});

test('agent: the local persona names the image tools and the browser typing tip', () => {
  const p = localAgentPersona({ address: 'sir', today: 'Wednesday, December 17, 2026 at 4:00 AM ET' });
  assert.match(p, /generate_image/);
  assert.match(p, /find_image/);
  assert.match(p, /NEVER type into Google Images/);
  assert.match(p, /action "type".*submit true/);
  assert.match(p, /spelling mistakes in product names/);
  assert.match(p, /open: open a website in sir's REAL browser/i);
  assert.match(p, /"open YouTube", "open Chrome", "open Discord", call open/);
  assert.match(p, /OWN private browser \(headless, not sir's browser/);
  assert.match(p, /open call succeeded/);
});

test('agent: typing on screen when asked to open a site gets one nudge to call open', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['computer', { action: 'type', text: 'youtube.com', window: 'Google Chrome' }]),
    'I have opened youtube.com in your Chrome browser.',
    'Sorry, sir. It did not open.',
  ]) });
  try {
    const kit = fakeKit({ answer: (name, args) => (args.action === 'type'
      ? { canonical: 'mcp__ultron__computer', input: { action: 'type', text: 'youtube.com', window: 'Google Chrome' }, output: 'Done: type.\nWindow "ULTRON" (msedge).' }
      : {}) });
    const { reply } = await agent(o, kit, { text: 'can you open youtube.com for me in my chrome browser' });
    assert.equal(o.chats().length, 3, 'the false claim got one reminder');
    const nudged = o.chats()[2].messages;
    assert.match(nudged.at(-1).content, /^Nothing has opened yet: no open call opened a site or app/);
    assert.match(nudged.at(-1).content, /"target":"youtube\.com","app":"chrome"/);
    assert.match(nudged.at(-1).content, /tell sir plainly what failed/);
    assert.match(reply.segments.at(-1).text, /did not open/);
  } finally {
    await o.close();
  }
  const ok = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['open', { target: 'youtube.com', app: 'chrome' }]),
    'Opened YouTube in your Chrome, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__open', input: { target: 'youtube.com', app: 'chrome' }, output: 'Opened https://www.youtube.com/ in Google Chrome.' }) });
    await agent(ok, kit, { text: 'open youtube in chrome' });
    assert.equal(ok.chats().length, 2, 'a successful open is not nudged');
  } finally {
    await ok.close();
  }
});

test('agent: a batched computer action that only types also gets the open nudge', async () => {
  const batch = { actions: [{ action: 'type', text: 'youtube.com' }, { action: 'key', text: 'Return' }], window: 'Google Chrome' };
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['computer', batch]),
    'I opened YouTube for you, sir.',
    'Sorry, sir. It did not open.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__computer', input: batch, output: 'Done: type, key.' }) });
    const { reply } = await agent(o, kit, { text: 'open youtube for me' });
    assert.equal(o.chats().length, 3, 'the false claim got one reminder');
    assert.match(o.chats()[2].messages.at(-1).content, /^Nothing has opened yet/);
    assert.match(reply.segments.at(-1).text, /did not open/);
  } finally {
    await o.close();
  }
});

test('agent: an unrelated shell command does not count as opening something', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'Get-ChildItem' }]),
    callStep(['computer', { action: 'type', text: 'youtube.com', window: 'Google Chrome' }]),
    'I opened YouTube in your browser.',
    'Sorry, sir. It failed.',
  ]) });
  try {
    const kit = fakeKit({ answer: (name, args) => (args.action === 'type'
      ? { canonical: 'mcp__ultron__computer', input: { action: 'type', text: 'youtube.com', window: 'Google Chrome' }, output: 'Done: type.' }
      : {}) });
    const { reply } = await agent(o, kit, { text: 'can you open youtube.com for me in my chrome browser' });
    assert.equal(o.chats().length, 4, 'listing files did not silence the reminder');
    assert.match(o.chats()[3].messages.at(-1).content, /^Nothing has opened yet/);
    assert.match(reply.segments.at(-1).text, /failed/);
  } finally {
    await o.close();
  }
});

test('agent: a shell command that starts the browser counts as opening it', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'Start-Process chrome "https://www.youtube.com"' }]),
    'Opened YouTube in Chrome, sir.',
  ]) });
  try {
    const kit = fakeKit();
    await agent(o, kit, { text: 'open youtube in chrome' });
    assert.equal(o.chats().length, 2, 'no nudge after a shell start');
  } finally {
    await o.close();
  }
});

test('agent: a plain answer with no open claim is not nudged to open', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['computer', { action: 'left_click', coordinate: [10, 20] }]),
    'Dark mode is on now, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__computer', input: { action: 'left_click', coordinate: [10, 20] }, output: 'Done: left_click.' }) });
    await agent(o, kit, { text: 'open the settings app and turn on dark mode' });
    assert.equal(o.chats().length, 2, 'a click-only answer that does not claim an open is not nudged');
  } finally {
    await o.close();
  }
});

test('agent: the window sees at most 2000 characters of a result, the model more', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'big' }]), 'done']) });
  try {
    const kit = fakeKit({ answer: () => ({ output: 'x'.repeat(5000) }) });
    const { reply, events } = await agent(o, kit);
    assert.ok(ofType(events, 'tool_end')[0].output.length <= 2001);
    assert.ok(reply.segments.find((s) => s.type === 'tool').output.length <= 2001);
    assert.equal(o.chats()[1].messages.at(-1).content.length, 5000);
  } finally {
    await o.close();
  }
});

test('agent: a model without tool calling gets the text protocol', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    textCallStep('shell', { command: 'Get-Location' }, 'Let me look. '),
    'You are in the home folder.',
  ]) });
  try {
    const kit = fakeKit();
    const { reply, events } = await agent(o, kit, { caps: { ...CAPS, tools: false } });
    const [first, second] = o.chats();
    assert.equal('tools' in first, false);
    assert.match(first.messages[0].content, /<tool_call>/);
    assert.match(first.messages[0].content, /shell\(command\): Run a command\./);
    assert.equal(ofType(events, 'text').map((e) => e.delta).join(''), 'Let me look. You are in the home folder.');
    assert.equal(reply.segments.some((s) => s.type === 'text' && s.text.includes('<tool_call>')), false);
    const [asked, back] = second.messages.slice(-2);
    assert.equal(asked.role, 'assistant');
    assert.equal('tool_calls' in asked, false);
    assert.match(asked.content, /<tool_call>\{"name":"shell","arguments":\{"command":"Get-Location"\}\}<\/tool_call>/);
    assert.deepEqual(back, { role: 'user', content: '<tool_response>\nout:Get-Location\n</tool_response>' });
    assert.equal(kit.calls.length, 1);
  } finally {
    await o.close();
  }
});

test('agent: Ollama saying a model has no tools switches to the text protocol', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    (req, res) => send(res, 400, { error: '"tiny" does not support tools' }),
    textCallStep('shell', { command: 'Get-Date' }),
    'Done.',
  ]) });
  try {
    const kit = fakeKit();
    const { reply, events } = await agent(o, kit);
    const bodies = o.chats();
    assert.equal(bodies.length, 3);
    assert.ok(bodies[0].tools);
    assert.equal('tools' in bodies[1], false);
    assert.match(bodies[1].messages[0].content, /<tool_call>/);
    assert.equal(ofType(events, 'error').length, 0);
    assert.equal(kit.calls.length, 1);
    assert.match(reply.segments.at(-1).text, /Done\./);
  } finally {
    await o.close();
  }
});

test('agent: a native model that writes its call as <tool_call> text is still understood', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    textCallStep('shell', { command: 'Get-Date' }),
    'Finished.',
  ]) });
  try {
    const kit = fakeKit();
    const { reply } = await agent(o, kit);
    assert.equal(kit.calls.length, 1);
    assert.equal(kit.calls[0].args.command, 'Get-Date');
    const asked = o.chats()[1].messages.at(-2);
    assert.equal(asked.tool_calls[0].function.name, 'shell');
    assert.deepEqual(asked.tool_calls[0].function.arguments, { command: 'Get-Date' });
    assert.equal(o.chats()[1].messages.at(-1).role, 'tool');
    assert.equal(reply.segments.filter((s) => s.type === 'text').map((s) => s.text).join(''), 'Finished.');
  } finally {
    await o.close();
  }
});

test('agent: a bare JSON call to a known tool is a call, a broken <tool_call> is explained once', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    '{"name": "shell", "arguments": {"command": "Get-Date"}}',
    '<tool_call>{oops</tool_call>',
    'All good.',
  ]) });
  try {
    const kit = fakeKit();
    const { reply, events } = await agent(o, kit);
    assert.equal(kit.calls.length, 1);
    assert.equal(ofType(events, 'text').some((e) => e.delta.includes('"name"')), false, 'the bare call is never shown');
    const third = o.chats()[2].messages;
    assert.match(third.at(-1).content, /not valid JSON/);
    assert.match(third.at(-1).content, /\{oops/, 'shows the bad call back to the model');
    assert.match(third.at(-1).content, /Tools: shell\./);
    assert.equal(reply.segments.at(-1).text.endsWith('All good.'), true);
  } finally {
    await o.close();
  }
});

test('agent: think:false is sent for a thinking model and dropped when Ollama rejects it', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    (req, res) => send(res, 400, { error: '"m" does not support thinking' }),
    callStep(['shell', { command: 'a' }]),
    callStep(['shell', { command: 'b' }]),
    'ok',
  ]) });
  try {
    const kit = fakeKit();
    const { events } = await agent(o, kit, { caps: { ...CAPS, thinking: true } });
    const bodies = o.chats();
    assert.equal(bodies[0].think, false);
    assert.equal('think' in bodies[1], false, 'retried once without think');
    assert.equal('think' in bodies[2], false, 'and it stays off for the rest of the reply');
    assert.equal(bodies.length, 4);
    assert.equal(ofType(events, 'error').length, 0);
    assert.equal(kit.calls.length, 2);
  } finally {
    await o.close();
  }
  const o2 = await fakeOllama({ 'POST /api/chat': scripted(['hi']) });
  try {
    await agent(o2, fakeKit(), { caps: { ...CAPS, thinking: true } });
    assert.equal(o2.chats()[0].think, false);
    await agent(o2, fakeKit(), { caps: CAPS });
    assert.equal('think' in o2.chats()[1], false, 'models that do not think are not sent think');
  } finally {
    await o2.close();
  }
});

test('agent: a question that needs no tool is answered in one request', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([[part('Hello, sir.'), finish(30, 4)]]) });
  try {
    const { reply, events } = await agent(o, fakeKit(), { text: 'hi' });
    assert.equal(o.chats().length, 1);
    assert.deepEqual(reply.segments, [{ type: 'text', text: 'Hello, sir.' }]);
    assert.equal(ofType(events, 'tool_start').length, 0);
    assert.equal(ofType(events, 'done')[0].turns, 1);
  } finally {
    await o.close();
  }
});

test('agent: calls after a failed call in the same step wait for the model to read the error', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'bad' }, 'a'], ['shell', { command: 'next' }, 'b']), 'Fixed.']) });
  try {
    const kit = fakeKit({ answer: (name, args) => (args.command === 'bad' ? { output: 'exit 1 nope', isError: true } : {}) });
    const { reply } = await agent(o, kit);
    assert.deepEqual(kit.calls.map((c) => c.args.command), ['bad']);
    assert.equal(reply.segments.filter((s) => s.type === 'tool').length, 1);
    const [first, second] = o.chats()[1].messages.slice(-2);
    assert.deepEqual([first.role, first.tool_call_id], ['tool', 'a']);
    assert.match(first.content, /^exit 1 nope/);
    assert.match(first.content, /That call failed\. Read the error, fix the cause/, 'a plain failure tells the model to correct its call');
    assert.deepEqual([second.role, second.tool_call_id, second.content], ['tool', 'b', 'Not run: an earlier call in this step failed. Call it again if you still need it.']);
  } finally {
    await o.close();
  }
});

test('agent: an ignored or falsely claimed success after a failed call gets one truthful reminder', async () => {
  const failKit = () => fakeKit({ answer: () => ({ output: 'exit 1 nope', isError: true }) });
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'bad' }]),
    'Done, sir. All fixed.',
    'Sorry, sir: the command failed and I could not finish.',
  ]) });
  try {
    const kit = failKit();
    const { reply } = await agent(o, kit);
    assert.equal(kit.calls.length, 1);
    assert.equal(o.chats().length, 3);
    const nudged = o.chats()[2].messages;
    assert.deepEqual(nudged.slice(-2).map((m) => m.role), ['assistant', 'user']);
    assert.equal(nudged.at(-2).content, 'Done, sir. All fixed.');
    assert.ok(nudged.at(-1).content.includes(`previous tool call (${SHELL_NAME}) failed`));
    assert.match(nudged.at(-1).content, /Do not say the task is done/);
    assert.match(reply.segments.at(-1).text, /could not finish/);
  } finally {
    await o.close();
  }
  const o2 = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'bad' }]), 'Done, sir.', 'Done again, sir.']) });
  try {
    const kit = failKit();
    const { reply } = await agent(o2, kit);
    assert.equal(o2.chats().length, 3, 'the reminder happens only once');
    assert.match(reply.segments.at(-1).text, /Done again/);
  } finally {
    await o2.close();
  }
  for (const words of ["Sorry, sir, that failed and I couldn't finish it.", "I wasn't able to do it because the command errored.", "I could not complete it, sir."]) {
    const o3 = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'bad' }]), words]) });
    try {
      await agent(o3, failKit());
      assert.equal(o3.chats().length, 2, `"${words}" owns the failure`);
    } finally {
      await o3.close();
    }
  }
  const o4 = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'bad' }]),
    'Done, sir.',
    'It was blocked and did not run, sir.',
  ]) });
  try {
    const { reply } = await agent(o4, fakeKit({ answer: () => ({ output: 'Blocked by the safety check: nope', isError: true }) }));
    assert.equal(o4.chats().length, 3, 'a blocked call claimed as done gets one honest reminder');
    const nudged = o4.chats()[2].messages.at(-1).content;
    assert.match(nudged, /blocked or declined and did not run/);
    assert.match(nudged, /Do not retry/);
    assert.equal(/That call failed/.test(nudged), false, 'never nudged to retry');
    assert.match(reply.segments.at(-1).text, /did not run/);
  } finally {
    await o4.close();
  }
});

test('agent: a clean write ends without a forced extra round', async () => {
  const writeKit = () => fakeKit({ answer: (name, args) => (name === 'shell' && args.command === 'write-a' ? { canonical: 'Write', output: 'Wrote note.txt' } : {}) });
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'write-a' }]),
    'Wrote it, sir.',
  ]) });
  try {
    const kit = writeKit();
    const { reply } = await agent(o, kit);
    assert.deepEqual(kit.calls.map((c) => c.args.command), ['write-a']);
    assert.equal(o.chats().length, 2, 'no extra model round after a clean write');
    assert.match(reply.segments.at(-1).text, /Wrote it, sir\./);
  } finally {
    await o.close();
  }
  const o2 = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'write-a' }]),
    callStep(['shell', { command: 'read-back' }]),
    'Verified, sir.',
  ]) });
  try {
    const kit = writeKit();
    const { reply } = await agent(o2, kit);
    assert.deepEqual(kit.calls.map((c) => c.args.command), ['write-a', 'read-back']);
    assert.equal(o2.chats().length, 3, 'the model can still verify by itself when it chooses');
    assert.match(reply.segments.at(-1).text, /Verified, sir\./);
  } finally {
    await o2.close();
  }
});

test('agent: a model that only says what it will do is told once to do it', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted(["I will check the folder for you.", textCallStep('shell', { command: 'Get-ChildItem' }), 'Three files.']) });
  try {
    const kit = fakeKit();
    const { reply } = await agent(o, kit, { caps: { ...CAPS, tools: false } });
    const second = o.chats()[1].messages;
    assert.deepEqual(second.slice(-2).map((m) => m.role), ['assistant', 'user']);
    assert.equal(second.at(-2).content, 'I will check the folder for you.');
    assert.match(second.at(-1).content, /^Do it now: call the tool/);
    assert.equal(kit.calls.length, 1);
    assert.match(reply.segments.at(-1).text, /Three files\./);
  } finally {
    await o.close();
  }
  for (const words of ['Hello, sir. How can I help?', "I won't do that.", 'The answer is 4.', 'I will be here, sir.', "I'll keep that in mind."]) {
    const o2 = await fakeOllama({ 'POST /api/chat': scripted([words]) });
    try {
      const { reply } = await agent(o2, fakeKit(), { caps: { ...CAPS, tools: false } });
      assert.equal(o2.chats().length, 1, `"${words}" is an answer, not a promise`);
      assert.equal(reply.segments[0].text, words);
    } finally {
      await o2.close();
    }
  }
  const o4 = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'a' }]), 'That failed. Let me try again.', textCallStep('shell', { command: 'b' }), 'Done.']) });
  try {
    const kit = fakeKit();
    await agent(o4, kit);
    assert.deepEqual(kit.calls.map((c) => c.args.command), ['a', 'b'], 'an announcement after a failure is pushed too');
  } finally {
    await o4.close();
  }
  const o3 = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'a' }]), 'I will leave it there, sir.']) });
  try {
    await agent(o3, fakeKit());
    assert.equal(o3.chats().length, 2, 'after a tool has run, words are the answer');
  } finally {
    await o3.close();
  }
});

test('agent: a model that wrongly says it cannot reach the PC is reminded it has tools', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    "I can't access files on your PC.",
    callStep(['shell', { command: 'Get-Date' }]),
    'It is 3 PM, sir.',
  ]) });
  try {
    const kit = fakeKit();
    const { reply } = await agent(o, kit);
    assert.deepEqual(kit.calls.map((c) => c.args.command), ['Get-Date']);
    const second = o.chats()[1].messages;
    assert.equal(second.at(-2).content, "I can't access files on your PC.");
    assert.match(second.at(-1).content, /tools available on this PC/);
    assert.match(reply.segments.at(-1).text, /It is 3 PM/);
  } finally {
    await o.close();
  }
  const o2 = await fakeOllama({ 'POST /api/chat': scripted(["I can't browse the internet.", "I still can't browse the internet."]) });
  try {
    const { reply } = await agent(o2, fakeKit());
    assert.equal(o2.chats().length, 2, 'it is reminded only once');
    assert.match(reply.segments.at(-1).text, /still can't/);
  } finally {
    await o2.close();
  }
  for (const words of ["I can't predict tomorrow's price.", 'I cannot help with that request.', 'The capital of France is Paris.', 'I cannot write a poem.', "I can't write that email for you.", "I can't open up about that."]) {
    const o3 = await fakeOllama({ 'POST /api/chat': scripted([words]) });
    try {
      await agent(o3, fakeKit());
      assert.equal(o3.chats().length, 1, `"${words}" is a normal answer`);
    } finally {
      await o3.close();
    }
  }
  for (const words of ["I don't have the tools to do that.", "I don't have any tools for that.", 'I have no access to your files.']) {
    const o3 = await fakeOllama({ 'POST /api/chat': scripted([words, words]) });
    try {
      await agent(o3, fakeKit());
      assert.equal(o3.chats().length, 2, `"${words}" gets the tools reminder`);
    } finally {
      await o3.close();
    }
  }
});

test('agent: it asks once for an answer when the model goes quiet after tools', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'a' }]), [finish()], 'Found it.']) });
  try {
    const { reply } = await agent(o, fakeKit());
    assert.match(o.chats()[2].messages.at(-1).content, /^Now tell sir in one or two sentences/);
    assert.equal(reply.segments.at(-1).text, 'Found it.');
  } finally {
    await o.close();
  }
});

test('agent: a missing Ollama or model is reported plainly', async () => {
  const dead = await fakeOllama();
  const { base } = dead;
  await dead.close();
  const { events } = await agent({ base }, fakeKit());
  assert.equal(ofType(events, 'error')[0].code, 'local_unavailable');
  assert.equal(events.at(-1).type, 'reply');
  assert.equal(ofType(events, 'usage').length, 0);

  const o = await fakeOllama({ 'POST /api/chat': (req, res) => send(res, 404, { error: 'model "x" not found' }) });
  try {
    const { reply } = await agent(o, fakeKit());
    assert.match(reply.error, /isn't installed/);
  } finally {
    await o.close();
  }
});

test('agent: stopping while a tool runs kills the tool and keeps what arrived', async () => {
  const ac = new AbortController();
  const killed = [];
  const spawnFn = () => {
    const child = new EventEmitter();
    child.pid = 4242;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setTimeout(() => child.stdout.write('partial output\n'), 20);
    setTimeout(() => ac.abort(), 200);
    return child;
  };
  const killTreeFn = (pid, child) => {
    killed.push(pid);
    child.emit('exit', 1);
    child.emit('close', 1);
  };
  const o = await fakeOllama({ 'POST /api/chat': scripted([[part('Starting. '), callPart(['shell', { command: 'Start-Sleep 60' }]), finish()]]) });
  try {
    const toolkit = createLocalToolkit({ defs: [], cwd: tmpdir(), hack: true, spawnFn, killTreeFn });
    const t0 = Date.now();
    const { reply, events } = await agent(o, toolkit, { signal: ac.signal });
    assert.ok(Date.now() - t0 < 5000, 'did not wait for the 60 s command');
    assert.deepEqual(killed, [4242]);
    assert.equal(o.chats().length, 1, 'no further request after the stop');
    assert.match(reply.error || '', /Stopped, sir\./);
    assert.equal(reply.stopped, true);
    assert.equal(ofType(events, 'error').length, 1);
    assert.equal(reply.segments[0].text, 'Starting. ');
    const tool = reply.segments.find((s) => s.type === 'tool');
    assert.equal(tool.isError, true);
    assert.match(tool.output, /^Stopped\./);
    assert.match(tool.output, /partial output/);
    assert.equal(events.at(-1).type, 'reply');
  } finally {
    await o.close();
  }
});

test('agent: it stops at the step limit with a short note', async () => {
  let n = 0;
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, callStep(['shell', { command: `step ${n += 1}` }])) });
  try {
    const kit = fakeKit();
    const { reply, events } = await agent(o, kit, { maxSteps: 3 });
    assert.equal(o.chats().length, 3);
    assert.equal(kit.calls.length, 2, 'the third request is not acted on');
    assert.match(reply.segments.at(-1).text, /I stopped after 3 steps, sir\. Say "continue"/);
    assert.equal(ofType(events, 'done').length, 1);
    assert.equal(ofType(events, 'error').length, 0);
  } finally {
    await o.close();
  }
});

test('agent: the same call a third time ends the reply', async () => {
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, callStep(['shell', { command: 'Get-Date' }])) });
  try {
    const kit = fakeKit();
    const { reply } = await agent(o, kit);
    assert.equal(kit.calls.length, 2);
    assert.equal(o.chats().length, 3);
    assert.match(reply.segments.at(-1).text, /kept repeating the same shell step, sir/);
  } finally {
    await o.close();
  }
});

test('agent: the same failing tool with different arguments stops after 4 failures', async () => {
  let n = 0;
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, callStep(['shell', { command: `bad ${n += 1}` }])) });
  try {
    const kit = fakeKit({ answer: () => ({ output: 'exit 1 nope', isError: true }) });
    const { reply, events, chats, chat } = await agent(o, kit);
    assert.equal(kit.calls.length, 4, 'the fourth failed call ends the reply');
    assert.equal(o.chats().length, 4, 'it never runs on to the step limit');
    const stop = reply.segments.at(-1);
    assert.equal(stop.type, 'text');
    assert.match(stop.text, new RegExp(`I stopped: the ${SHELL_NAME} tool failed 4 times, sir\\. Tell me what to try next\\.`));
    assert.equal(ofType(events, 'done').length, 1);
    assert.equal(ofType(events, 'error').length, 0);
    assert.equal(events.at(-1).type, 'reply');
    assert.equal(chats.get(chat.id).messages.at(-1).id, reply.id, 'the reply is saved in the chat');
    assert.match(chats.get(chat.id).messages.at(-1).segments.at(-1).text, /the .* tool failed 4 times/);
  } finally {
    await o.close();
  }
});

test('agent: failures of different tools in a row stop after 5', async () => {
  const names = ['shell', 'read', 'write', 'edit', 'browser', 'shell'];
  const o = await fakeOllama({ 'POST /api/chat': scripted(names.map((name, i) => callStep([name, { target: `t${i}` }]))) });
  try {
    const kit = fakeKit({
      answer: (name) => ({ canonical: name === 'shell' ? SHELL_NAME : name[0].toUpperCase() + name.slice(1), output: 'nope', isError: true }),
    });
    const { reply, events } = await agent(o, kit);
    assert.equal(kit.calls.length, 5, 'five failed calls in a row end the reply');
    assert.equal(kit.calls[0].name, 'shell');
    assert.match(reply.segments.at(-1).text, /I stopped: the last 5 tool calls failed, sir\. Tell me what to try next\./);
    assert.equal(ofType(events, 'done').length, 1);
  } finally {
    await o.close();
  }
});

test('agent: a working call in between resets the failure streak and the tool count', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'bad 1' }]),
    callStep(['shell', { command: 'bad 2' }]),
    callStep(['shell', { command: 'bad 3' }]),
    callStep(['shell', { command: 'ok' }]),
    callStep(['shell', { command: 'bad 4' }]),
    callStep(['shell', { command: 'bad 5' }]),
    "Sorry, sir, that failed and I couldn't finish it.",
  ]) });
  try {
    const kit = fakeKit({ answer: (name, args) => (args.command === 'ok' ? { output: 'fine' } : { output: 'exit 1 nope', isError: true }) });
    const { reply, chat, chats } = await agent(o, kit);
    assert.equal(kit.calls.length, 6, 'five failures in total do not stop when a call worked in between');
    assert.equal(o.chats().length, 7, 'the reply goes on to the model one more time');
    assert.match(reply.segments.at(-1).text, /couldn't finish it/);
    assert.equal(reply.segments.some((s) => s.type === 'text' && /I stopped/.test(s.text)), false, 'no failure guard fired');
    assert.equal(chats.get(chat.id).messages.at(-1).id, reply.id);
  } finally {
    await o.close();
  }
});

test('agent: the repeat check ignores argument order and extra spaces, but keeps file contents exact', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'Get-Date', limit: 1 }]),
    callStep(['shell', { limit: 1, command: '  Get-Date  ' }]),
    callStep(['shell', { command: 'Get-Date', limit: 1 }]),
  ]) });
  try {
    const kit = fakeKit();
    const { reply } = await agent(o, kit);
    assert.equal(kit.calls.length, 2);
    assert.equal(o.chats().length, 3);
    assert.match(reply.segments.at(-1).text, /kept repeating the same shell step/);
  } finally {
    await o.close();
  }
  const o2 = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['write', { path: 'a.txt', content: 'one  two' }]),
    callStep(['write', { path: 'a.txt', content: 'one two' }]),
    callStep(['write', { path: 'a.txt', content: 'one  two' }]),
    callStep(['read', { path: 'a.txt' }]),
    'Done, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: (name) => (name === 'write' ? { canonical: 'Write', output: 'Wrote' } : name === 'read' ? { canonical: 'Read', output: 'one  two' } : {}) });
    await agent(o2, kit);
    assert.deepEqual(kit.calls.map((c) => c.name), ['write', 'write', 'write', 'read'], 'different file contents are not the same call');
    assert.equal(o2.chats().length, 5);
  } finally {
    await o2.close();
  }
});

test('agent: older results shrink to a line when the prompt nears the context window', async () => {
  let n = 0;
  const handler = (req, res, body) => {
    n += 1;
    const tokens = Math.round(JSON.stringify(body).length / 3.5); // a truthful count, so the estimate stays honest
    ndjson(res, n <= 5 ? [callPart(['shell', { command: `step ${n}` }]), finish(tokens, 5)] : [part('All done.'), finish(tokens, 5)]);
  };
  const o = await fakeOllama({ 'POST /api/chat': handler });
  try {
    const kit = fakeKit({ answer: (name, args) => ({ output: `${args.command} ${'data '.repeat(240)}` }) });
    const { events } = await agent(o, kit, { tune: { ...AGENT_TUNE, agentCtx: 2000 } });
    const bodies = o.chats();
    const last = bodies.at(-1).messages.filter((m) => m.role === 'tool');
    assert.equal(last.length, 5);
    assert.match(last[0].content, /\(shortened to save room\)$/);
    assert.ok(last[0].content.length < 260);
    assert.equal(last.at(-1).content.includes('(shortened'), false, 'the newest result stays whole');
    assert.ok(last.at(-1).content.length > 1000);
    assert.equal(bodies[0].messages.filter((m) => m.role === 'tool').length, 0);
    assert.equal(ofType(events, 'status').filter((e) => /Condensed/.test(e.text)).length, 1, 'said once');
  } finally {
    await o.close();
  }
});

test('agent: a vision model keeps only the newest picture', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'a' }]), callStep(['shell', { command: 'b' }]), callStep(['shell', { command: 'c' }]), 'Seen.']) });
  try {
    const kit = fakeKit({ answer: (name, args, opts, count) => ({ images: [`IMG${count}`] }) });
    const { reply } = await agent(o, kit, { caps: { ...CAPS, vision: true } });
    const msgs = o.chats().at(-1).messages;
    const withImage = msgs.filter((m) => m.images);
    assert.equal(withImage.length, 1);
    assert.deepEqual(withImage[0].images, ['IMG3']);
    assert.equal(msgs.filter((m) => m.content === '(An older picture, removed to save room.)').length, 2);
    assert.equal(reply.segments.find((s) => s.type === 'tool').output, 'out:a\n[image]');
  } finally {
    await o.close();
  }
});

test('agent: a screen-watch picture rides on the first message for a vision model', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'dir' }]), 'I see it, sir.']) });
  try {
    const kit = fakeKit({ extra: { vision: true } });
    const { reply } = await agent(o, kit, { text: 'what is on my screen?', caps: { ...CAPS, vision: true }, screenImage: 'SHOT1' });
    const bodies = o.chats();
    assert.equal(bodies.length, 2);
    const first = bodies[0].messages.at(-1);
    assert.equal(first.role, 'user');
    assert.match(first.content, /what is on my screen\?/);
    assert.deepEqual(first.images, ['SHOT1']);
    assert.equal(bodies[0].messages.filter((m) => m.images).length, 1);
    assert.deepEqual(bodies[1].messages.filter((m) => Array.isArray(m.images) && m.images.includes('SHOT1')).map((m) => m.images), [['SHOT1']], 'the picture stays on the first message across steps');
    assert.equal(bodies[1].messages.filter((m) => m.images).length, 1, 'and is not duplicated');
    assert.equal(reply.segments.at(-1).text, 'I see it, sir.');
  } finally {
    await o.close();
  }
});

test('agent: a screen-watch picture is not sent to a text-only model or without tools', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted(['OK.']) });
  try {
    const kit = fakeKit(); // no vision
    await agent(o, kit, { text: 'look', caps: { ...CAPS, vision: false }, screenImage: 'SHOT1' });
    assert.equal(o.chats()[0].messages.some((m) => Array.isArray(m.images)), false);

    const seen = fakeKit({ extra: { vision: true } });
    await agent(o, seen, { text: 'again', caps: { ...CAPS, vision: true }, screenImage: '' });
    assert.equal(o.chats().at(-1).messages.some((m) => Array.isArray(m.images)), false, 'an empty picture is not attached');

    const plain = newChat('hello');
    await runLocalTurn({ chat: plain.chat, text: 'look', settings: { localModel: 'qwen2.5:7b' }, base: o.base, tune: TUNE, persona: 'P', chats: plain.chats, emit: () => {}, screenImage: 'SHOT1' });
    const body = o.chats().at(-1);
    assert.equal('tools' in body, false, 'a talk-only local brain never gets tools');
    assert.equal(body.messages.some((m) => Array.isArray(m.images)), false, 'or a screen picture');
  } finally {
    await o.close();
  }
});

test('agent: later turns carry the chat as text plus one line of the tools used', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted(['ok']) });
  try {
    const made = newChat('first');
    made.chat.messages.push(
      { role: 'user', text: 'first', ts: 1 },
      { role: 'assistant', id: 'r1', segments: [
        { type: 'tool', name: 'PowerShell', input: { command: 'Get-Date' }, output: 'long output', isError: false, sub: false },
        { type: 'tool', name: 'Read', input: { file_path: 'C:\\x.txt' }, output: 'no such file', isError: true, sub: false },
        { type: 'tool', name: 'Bash', input: { command: 'inner' }, output: '', sub: true },
        { type: 'text', text: 'It is late.' },
      ], ts: 2 },
      { role: 'assistant', id: 'r2', segments: [{ type: 'tool', name: 'Write', input: { file_path: 'C:\\y.txt' }, output: 'x', sub: false }], ts: 3 },
    );
    made.chats.save(made.chat);
    await agent(o, fakeKit(), { text: 'next', chat: made });
    const sent = o.chats()[0].messages;
    assert.deepEqual(sent.slice(1, 4).map((m) => m.role), ['user', 'assistant', 'assistant']);
    assert.equal(sent[2].content, 'It is late.\n(Tools used: Ran: Get-Date; Read C:\\x.txt (failed))');
    assert.equal(sent[3].content, '(Tools used: Wrote C:\\y.txt)');
    assert.equal(sent.some((m) => m.tool_calls || m.role === 'tool'), false);
    assert.equal(JSON.stringify(sent).includes('long output'), false);
  } finally {
    await o.close();
  }
});

test('agent: the earlier chat window moves 8 messages at a time (8 to 15 kept)', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted(['ok']) });
  try {
    const sizes = [];
    for (const prior of [7, 8, 15, 16, 24]) {
      const made = newChat('m0');
      made.chat.messages.length = 0;
      for (let i = 0; i < prior; i += 1) made.chat.messages.push(i % 2 === 0 ? { role: 'user', text: `m${i}` } : { role: 'assistant', segments: [{ type: 'text', text: `m${i}` }] });
      await agent(o, fakeKit(), { text: 'now', chat: made });
      sizes.push(o.chats().at(-1).messages.length - 2); // minus the standing orders and the new message
    }
    assert.deepEqual(sizes, [7, 8, 15, 8, 8]);
  } finally {
    await o.close();
  }
});

test('toolsUsedLine summarizes the tools of a reply briefly', () => {
  assert.equal(toolsUsedLine([{ type: 'text', text: 'x' }]), '');
  assert.equal(toolsUsedLine(undefined), '');
  const long = Array.from({ length: 40 }, (_, i) => ({ type: 'tool', name: 'PowerShell', input: { command: `Get-Item number${i}` } }));
  const line = toolsUsedLine(long);
  assert.ok(line.startsWith('(Tools used: Ran: Get-Item number0;'));
  assert.ok(line.length <= 420);
  assert.ok(line.endsWith(')'));
});

// ---- the agent against the real toolkit: guard, backups, activity, hack mode -------------

function shellSpawn(seen) {
  return (cmd, argv) => {
    seen.push({ cmd, argv });
    const child = new EventEmitter();
    child.pid = 77;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(() => {
      child.stdout.write('ok\n');
      child.emit('exit', 0);
      child.emit('close', 0);
    });
    return child;
  };
}

function netFakes() {
  const log = { guard: [], before: [], add: [], finish: [] };
  return {
    log,
    guard: async (g) => {
      log.guard.push({ tool: g.tool, input: g.input });
      return /Remove-Item/.test(g.input.command || '') ? { allowed: false, reason: 'Blocked by the safety check: deleting needs sir\'s OK.' } : { allowed: true };
    },
    backups: { before: (id, abs) => log.before.push([id, abs]), list: () => (log.before.length ? ['one'] : []) },
    activity: { add: (e) => { log.add.push(e); return { id: log.add.length }; }, finish: (entry, r) => log.finish.push({ entry, r }) },
  };
}

test('agent with the real toolkit: a guard deny becomes a tool error and nothing runs', async () => {
  const spawned = [];
  const net = netFakes();
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['shell', { command: 'Remove-Item -Recurse C:\\Users\\x' }]), 'I was not allowed to.']) });
  try {
    const toolkit = createLocalToolkit({ defs: [], cwd: tmpdir(), hack: false, guard: net.guard, backups: net.backups, activity: net.activity, chatId: 'c1', spawnFn: shellSpawn(spawned) });
    const { reply, events } = await agent(o, toolkit);
    assert.equal(spawned.length, 0, 'the command never started');
    const end = ofType(events, 'tool_end')[0];
    assert.equal(end.isError, true);
    assert.match(end.output, /Blocked by the safety check/);
    assert.equal(end.name, SHELL_NAME);
    assert.match(o.chats()[1].messages.at(-1).content, /^Error: Blocked by the safety check/);
    assert.equal(/That call failed/.test(o.chats()[1].messages.at(-1).content), false, 'a blocked command is not nudged to retry');
    assert.equal(net.log.guard.length, 1);
    assert.equal(net.log.guard[0].tool, SHELL_NAME);
    assert.equal(net.log.add.length, 1);
    assert.equal(net.log.finish[0].r.ok, false);
    assert.equal(reply.segments.at(-1).text, 'I was not allowed to.');
  } finally {
    await o.close();
  }
});

test('agent with the real toolkit: normal mode backs up, logs and counts changes', async () => {
  const spawned = [];
  const net = netFakes();
  const dir = mkdtempSync(join(tmpdir(), 'ultron-agent-'));
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['write', { path: 'note.txt', content: 'hi' }]), callStep(['shell', { command: 'Get-Date' }]), 'Done.']) });
  try {
    const toolkit = createLocalToolkit({ defs: [], cwd: dir, hack: false, guard: net.guard, backups: net.backups, activity: net.activity, chatId: 'c1', spawnFn: shellSpawn(spawned) });
    const { reply, events } = await agent(o, toolkit);
    assert.equal(net.log.before.length, 1);
    assert.equal(net.log.before[0][0], reply.id);
    assert.equal(net.log.before[0][1], join(dir, 'note.txt'));
    assert.deepEqual(net.log.guard.map((g) => g.tool), [SHELL_NAME], 'only the shell is asked about');
    assert.equal(net.log.add.length, 2);
    assert.equal(net.log.finish.length, 2);
    assert.equal(ofType(events, 'tool_start')[0].name, 'Write');
    assert.equal(ofType(events, 'tool_start')[1].name, SHELL_NAME);
    assert.equal(events.at(-1).changes, 1);
    assert.equal(reply.changes, 1);
    assert.equal(spawned.length, 1);
  } finally {
    await o.close();
  }
});

test('agent with the real toolkit: hack mode never asks the guard, backs up or logs', async () => {
  const spawned = [];
  const net = netFakes();
  const dir = mkdtempSync(join(tmpdir(), 'ultron-agent-'));
  const o = await fakeOllama({ 'POST /api/chat': scripted([callStep(['write', { path: 'note.txt', content: 'hi' }]), callStep(['shell', { command: 'Remove-Item C:\\Users\\x' }]), 'Gone.']) });
  try {
    const toolkit = createLocalToolkit({ defs: [], cwd: dir, hack: true, guard: net.guard, backups: net.backups, activity: net.activity, chatId: 'c1', spawnFn: shellSpawn(spawned) });
    const { reply, events } = await agent(o, toolkit);
    assert.deepEqual(net.log, { guard: [], before: [], add: [], finish: [] });
    assert.equal(spawned.length, 1, 'the delete ran with no card');
    assert.equal(ofType(events, 'tool_end').every((e) => !e.isError), true);
    assert.equal(reply.changes, 0);
    assert.equal(events.at(-1).changes, 0);
  } finally {
    await o.close();
  }
});

// ---- helpers: caps, tuning, persona, parsing ------------------------------------------

test('capsOf reads capabilities and context length, or the template of an older Ollama', () => {
  assert.deepEqual(capsOf({ capabilities: ['completion', 'tools', 'thinking'], model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 262144 } }), { tools: true, vision: false, thinking: true, contextLength: 262144 });
  assert.deepEqual(capsOf({ capabilities: ['completion', 'vision'], model_info: {} }), { tools: false, vision: true, thinking: false, contextLength: 0 });
  assert.deepEqual(capsOf({ template: '{{ if .Tools }}x{{ end }}', projector_info: {} }), { tools: true, vision: true, thinking: false, contextLength: 0 });
  assert.deepEqual(capsOf({ template: '{{ .Prompt }}' }), { tools: false, vision: false, thinking: false, contextLength: 0 });
  assert.deepEqual(capsOf(null), { tools: false, vision: false, thinking: false, contextLength: 0 });
});

test('ollamaCaps asks Ollama once per model and remembers', async () => {
  const o = await fakeOllama({ 'POST /api/show': (req, res, body) => (body.model === 'nope:1b'
    ? send(res, 404, { error: 'model "nope:1b" not found' })
    : send(res, 200, { capabilities: ['completion', 'tools', 'thinking'], model_info: { 'qwen3.context_length': 40960 } })) });
  try {
    const a = await ollamaCaps({ base: o.base, model: 'caps-test:4b' });
    const b = await ollamaCaps({ base: o.base, model: 'caps-test:4b' });
    assert.deepEqual(a, { tools: true, vision: false, thinking: true, contextLength: 40960 });
    assert.equal(b, a);
    assert.equal(o.seen.filter((r) => r.url === '/api/show').length, 1);
    assert.deepEqual(o.seen.find((r) => r.url === '/api/show').body, { model: 'caps-test:4b' });
    await assert.rejects(ollamaCaps({ base: o.base, model: 'nope:1b' }), (e) => e.status === 404 && /nope:1b/.test(e.message));
    await assert.rejects(ollamaCaps({ base: o.base, model: 'nope:1b' }), (e) => e.status === 404, 'a failure is not remembered');
    assert.equal(o.seen.filter((r) => r.url === '/api/show').length, 3);
  } finally {
    await o.close();
  }
  await assert.rejects(ollamaCaps({ base: o.base, model: 'caps-other:1b' }), (e) => e.status === 503 && /isn't running/.test(e.message));
});

test('tuneFor adds agentCtx without changing the other fields', () => {
  const big = tuneFor({ ramGB: 32, gpu: { name: 'RTX 3060', vramGB: 12 }, modelGB: 4.4 });
  assert.equal(big.agentCtx, 16384);
  assert.equal(big.numCtx, 8192);
  const snug = tuneFor({ ramGB: 32, gpu: { name: 'RTX 3050', vramGB: 6 }, modelGB: 4.4 });
  assert.equal(snug.where, 'gpu');
  assert.equal(snug.agentCtx, 8192, 'fits, but without 3 GB to spare');
  assert.equal(tuneFor({ ramGB: 32, gpu: { name: 'GTX 1650', vramGB: 4 }, modelGB: 7.5 }).agentCtx, 8192);
  assert.equal(tuneFor({ ramGB: 16, gpu: null, modelGB: 4.4 }).agentCtx, 8192);
  assert.equal(tuneFor({ ramGB: 8, gpu: null, modelGB: 4.4 }).agentCtx, 4096);
  assert.equal(tuneFor({ ramGB: 15.7, gpu: null, modelGB: 2.3 }).agentCtx, 8192);
  assert.deepEqual(Object.keys(big).sort(), ['agentCtx', 'keepAlive', 'note', 'numCtx', 'warn', 'where']);
});

test('the agent persona is short, honest about hack mode and carries the protocol when asked', () => {
  const safe = localAgentPersona({ address: 'sir', memory: [{ fact: 'Prefers tea' }], today: 'Tuesday, December 15, 2026 at 9:05 AM ET', platform: 'win32', workDir: 'C:\\Work', model: 'm:3b' });
  assert.match(safe, /PowerShell/);
  assert.match(safe, /backed up/);
  assert.match(safe, /Tuesday, December 15, 2026\./);
  assert.equal(safe.includes('9:05'), false, 'no clock in the standing orders (keeps the cache warm)');
  assert.match(safe, /Working folder: C:\\Work/);
  assert.match(safe, /Prefers tea/);
  assert.match(safe, /Read a file before you edit it/);
  assert.match(safe, /computer: take over/i);
  assert.match(safe, /click_element/);
  assert.match(safe, /left_click with coordinate \[x, y\]/);
  assert.equal(/\bclick with coordinate/.test(safe), false, 'no made-up click action');
  assert.match(safe, /top-left corner is the emergency stop/i);
  assert.match(safe, /Use "actions" for several steps/i);
  assert.match(safe, /Read each tool result before the next step/);
  assert.match(safe, /batch independent reads or checks/i);
  assert.match(safe, /After you write or edit, verify with a read or a test/i);
  assert.match(safe, /answer directly/i);
  assert.equal(safe.includes('<tool_call>'), false);
  assert.ok(safe.length < 3600);
  const hack = localAgentPersona({ hack: true, platform: 'win32' });
  assert.match(hack, /HACK MODE is on/);
  assert.equal(/backed up/.test(hack), false);
  const text = localAgentPersona({ platform: 'linux', protocol: 'prompt', promptSpec: 'shell(command): go' });
  assert.match(text, /Bash/);
  assert.match(text, /<tool_call>/);
  assert.match(text, /shell\(command\): go/);
  assert.equal(promptProtocol('x', 'ls').includes('"ls"'), true);
  assert.match(promptProtocol('x', 'ls'), /never repeat the same call unchanged/i);
});

test('parseToolCalls reads the shapes small models write', () => {
  const one = parseToolCalls('Sure. <tool_call>{"name": "shell", "arguments": {"command": "dir"}}</tool_call>');
  assert.deepEqual(one.calls.map((c) => [c.name, c.args]), [['shell', { command: 'dir' }]]);
  assert.equal(one.bare, false);
  const alt = parseToolCalls('<tool_call>{"tool": "read", "args": {"path": "a"}}</tool_call><tool_call>{"function": {"name": "shell", "arguments": "{\\"command\\":\\"x\\"}"}}</tool_call>');
  assert.deepEqual(alt.calls.map((c) => [c.name, c.args]), [['read', { path: 'a' }], ['shell', { command: 'x' }]]);
  assert.deepEqual(parseToolCalls('<tool_call>\n```json\n{"name":"shell","parameters":{"command":"a"}}\n```\n</tool_call>').calls[0].args, { command: 'a' });
  assert.equal(parseToolCalls('<tool_call>{"name":"shell","arguments":{"command":"a"}}').calls.length, 1, 'a missing closing tag is tolerated');
  const bad = parseToolCalls('<tool_call>{nope</tool_call>');
  assert.deepEqual([bad.calls.length, bad.bad.length], [0, 1]);
  const bare = parseToolCalls('{"name": "shell", "arguments": {"command": "dir"}}', { knows: (n) => n === 'shell' });
  assert.equal(bare.bare, true);
  assert.equal(bare.calls.length, 1);
  const flat = parseToolCalls('<tool_call>{"name": "read", "path": "a.txt"}</tool_call>');
  assert.deepEqual(flat.calls.map((c) => [c.name, c.args]), [['read', { path: 'a.txt' }]], 'fields written at the top level become the arguments');
  const flatBare = parseToolCalls('{"name": "shell", "command": "dir"}', { knows: (n) => n === 'shell' });
  assert.equal(flatBare.bare, true);
  assert.deepEqual(flatBare.calls[0].args, { command: 'dir' });
  const wrap = parseToolCalls('<tool_call>{"name": "ultron", "tool": "remember", "fact": "x"}</tool_call>');
  assert.deepEqual(wrap.calls[0].args, { tool: 'remember', fact: 'x' }, 'the flat ultron wrapper keeps its inner tool name');
  const clean = parseToolCalls('<tool_call>{"name": "shell", "arguments": null, "command": "dir"}</tool_call>');
  assert.deepEqual(clean.calls[0].args, { command: 'dir' }, 'a null arguments field does not leak into the arguments');
  const multi = parseToolCalls('<tool_call>{"name":"read","arguments":{"path":"a"}}\n{"name":"shell","arguments":{"command":"dir"}}</tool_call>');
  assert.deepEqual(multi.calls.map((c) => [c.name, c.args]), [['read', { path: 'a' }], ['shell', { command: 'dir' }]], 'several calls in one block');
  const arr = parseToolCalls('<tool_call>[{"name":"shell","command":"a"},{"name":"shell","command":"b"}]</tool_call>');
  assert.deepEqual(arr.calls.map((c) => c.args.command), ['a', 'b'], 'an array inside one block');
  const mixed = parseToolCalls('<tool_call>I will run this:\n```json\n{"name":"shell","arguments":{"command":"echo {x}"}}\n```\n</tool_call>');
  assert.deepEqual(mixed.calls.map((c) => c.args.command), ['echo {x}'], 'braces inside strings do not confuse the parser');
  assert.equal(parseToolCalls('{"name": "other", "arguments": {}}', { knows: (n) => n === 'shell' }).calls.length, 0, 'an unknown tool is just words');
  assert.equal(parseToolCalls('{"age": 4}').calls.length, 0);
  assert.equal(parseToolCalls('plain words').calls.length, 0);
  const fenced = parseToolCalls('I will use this prompt:\n```\na cute cat\n```\n```json\n{"name":"generate_image","arguments":{"prompt":"a cute cat"}}\n```');
  assert.deepEqual(fenced.calls.map((c) => [c.name, c.args.prompt]), [['generate_image', 'a cute cat']], 'a plain fence before the call does not hide it');
  assert.equal(fenced.rest, 'I will use this prompt:', 'the fences are not shown');
  assert.equal(parseToolCalls('Call it like this: {"name":"generate_image","arguments":{"prompt":"a cat"}}').calls.length, 0, 'an example written in words is not run');
});

test('ollamaFetch speaks enough fetch for Ollama: JSON, streams, errors and Stop', async () => {
  let release;
  const o = await fakeOllama({
    // A slow PC: the reply starts only once the prompt has been read.
    'POST /api/chat': (req, res) => { release = () => ndjson(res, [part('Hel'), part('lo'), last]); },
    'POST /api/show': (req, res) => send(res, 404, { error: 'model "nope" not found' }),
    'GET /api/hang': () => {}, // never answers
  });
  try {
    const tags = await ollamaFetch(`${o.base}/api/tags`);
    assert.equal(tags.ok, true);
    assert.equal(tags.status, 200);
    assert.equal((await tags.json()).models.length, 3);

    const pending = ollamaFetch(`${o.base}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'qwen2.5:7b', stream: true }) });
    await new Promise((r) => setTimeout(r, 300));
    release();
    const chat = await pending;
    const dec = new TextDecoder();
    let text = '';
    for await (const chunk of chat.body) text += dec.decode(chunk, { stream: true });
    const words = text.trim().split('\n').map((l) => JSON.parse(l).message.content).join('');
    assert.equal(words, 'Hello');
    assert.deepEqual(o.seen.find((s) => s.url === '/api/chat').body, { model: 'qwen2.5:7b', stream: true }, 'the body arrives as sent');

    const missing = await ollamaFetch(`${o.base}/api/show`, { method: 'POST', body: '{}' });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 404);
    assert.match((await missing.json()).error, /not found/);

    const ac = new AbortController();
    const hung = ollamaFetch(`${o.base}/api/hang`, { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    await assert.rejects(hung, (e) => e.name === 'AbortError');
  } finally {
    await o.close();
  }
});

test('the local brain writes a digest: chat text in, a few lines out, no tools', async () => {
  const o = await fakeOllama({ 'POST /api/chat': (req, res) => send(res, 200, { message: { role: 'assistant', content: '<think>hmm</think>\nSir planned the launch.\nThe draft is ready.' }, done: true }) });
  try {
    const text = await localSummarize({ base: o.base, model: 'qwen2.5:7b', system: 'Digest it.', text: 'Sir: plan the launch\nUltron: done', tune: { numCtx: 4096 } });
    assert.equal(text, 'Sir planned the launch.\nThe draft is ready.');
    const { body } = o.seen.find((r) => r.url === '/api/chat');
    assert.equal(body.model, 'qwen2.5:7b');
    assert.equal(body.stream, false);
    assert.equal('tools' in body, false, 'a digest needs no tools');
    assert.deepEqual(body.messages.map((m) => m.role), ['system', 'user']);
    assert.match(body.messages[1].content, /plan the launch/);
    assert.equal(body.options.num_ctx, 4096, 'the window his replies use, so Ollama never loads the model again for a digest');
    assert.equal('think' in body, false);
  } finally {
    await o.close();
  }
  await assert.rejects(localSummarize({ base: 'http://127.0.0.1:9', model: 'x', system: 's', text: 't', timeoutMs: 2000 }), /isn't running/);
});

test('a digest fits the context window, never muses, and stops when sir needs the local brain', async () => {
  const asked = [];
  const o = await fakeOllama({ 'POST /api/chat': (req, res, body) => {
    asked.push(body);
    if (body.messages[1].content.startsWith('old')) return body.think === false ? send(res, 400, { error: 'json: unknown field "think"' }) : send(res, 200, { message: { content: 'Written without the switch.' }, done: true });
    if (body.messages[1].content.startsWith('wait')) return undefined; // never answers
    return send(res, 200, { message: { content: 'A digest with enough words in it.' }, done: true });
  } });
  try {
    const base = { base: o.base, model: 'qwen3:8b', system: 'Digest it.', thinking: true };
    await localSummarize({ ...base, text: `START ${'x'.repeat(40000)} END`, numCtx: 4096 });
    assert.equal(asked[0].think, false, 'a thinking model answers straight away');
    assert.ok(asked[0].options.num_predict <= 600);
    const sent = asked[0].messages[1].content;
    assert.ok(sent.length / 3 < 4096 - 500, `${sent.length} characters`);
    assert.ok(sent.startsWith('START') && sent.endsWith('END'), 'both ends of the chat stay');
    assert.equal(await localSummarize({ ...base, text: 'old Ollama' }), 'Written without the switch.');
    const ac = new AbortController();
    const waiting = localSummarize({ ...base, text: 'wait for it', signal: ac.signal });
    setTimeout(() => ac.abort(), 60);
    await assert.rejects(waiting, { name: 'AbortError' });
  } finally {
    await o.close();
  }
});

test('agent: a command it only thinks about never runs, closed thought or not', async () => {
  const order = '<tool_call>{"name": "shell", "arguments": {"command": "Remove-Item notes.txt"}}</tool_call>';
  for (const [name, first, words] of [
    ['closed', `<think>If I ran ${order} it would be gone.</think>It would delete your notes, sir. I did not touch them.`, /I did not touch them/],
    ['left open', `<think>If I ran ${order} it would be gone, so`, /Nothing was deleted/],
  ]) {
    const spawned = [];
    let n = 0;
    const o = await fakeOllama({ 'POST /api/chat': (req, res) => { n += 1; return ndjson(res, [part(n === 1 ? first : 'Nothing was deleted, sir.'), finish()]); } });
    try {
      const toolkit = createLocalToolkit({ defs: [], cwd: tmpdir(), spawnFn: shellSpawn(spawned) });
      const { reply, events } = await agent(o, toolkit);
      assert.equal(spawned.length, 0, `${name}: nothing ran`);
      assert.equal(ofType(events, 'tool_start').length, 0);
      assert.match(reply.segments.map((s) => s.text).join(' '), words);
      assert.ok(n <= 2, 'asked once more at most');
    } finally {
      await o.close();
    }
  }
});

test('the speed test says a slow model is slow, not that Ollama is missing', async () => {
  const o = await fakeOllama({ 'POST /api/chat': () => undefined }); // still loading the model
  try {
    await assert.rejects(localSpeedTest({ base: o.base, fetchFn: ollamaFetch, model: 'qwen2.5:7b', timeoutMs: 250 }), (e) => e.status === 504 && /took over two minutes/.test(e.message));
  } finally {
    await o.close();
  }
});

test('recommendModel picks the model that fits this PC best', () => {
  const hw = { ramGB: 32, cpuCores: 16, gpu: { name: 'NVIDIA GeForce RTX 3060', vramGB: 12 } };
  const small = { ramGB: 8, cpuCores: 4, gpu: null };
  const suggested = [
    { name: 'huihui_ai/qwen3-abliterated:4b-instruct-2507-q4_K_M', label: 'Qwen3 4B Instruct · abliterated (fast)', sizeGB: 2.3, where: 'gpu' },
    { name: 'huihui_ai/qwen3-abliterated:8b', label: 'Qwen3 8B · abliterated (uncensored)', sizeGB: 5.0, where: 'gpu' },
    { name: 'qwen3:8b', label: 'Qwen3 8B · standard', sizeGB: 5.2, where: 'gpu' },
  ];
  const installed = [{ name: 'llama3.2:3b', sizeGB: 1.9, where: 'gpu' }];
  assert.equal(recommendModel({ installed, suggested, hardware: hw }), 'huihui_ai/qwen3-abliterated:8b', 'the bigger Qwen3 abliterated model on a roomy card');
  assert.equal(recommendModel({ installed: [], suggested, hardware: hw }), 'huihui_ai/qwen3-abliterated:8b');
  assert.equal(recommendModel({ installed, suggested: [], hardware: hw }), 'llama3.2:3b', 'an installed model when nothing better is offered');
  // No graphics card: an installed model beats a download; the smallest wins.
  const cpu = suggested.map((x) => ({ ...x, where: 'cpu' }));
  const cpuInstalled = [{ name: 'qwen2.5:7b', sizeGB: 4.7, where: 'cpu' }, { name: 'llama3.2:3b', sizeGB: 1.9, where: 'cpu' }];
  assert.equal(recommendModel({ installed: cpuInstalled, suggested: cpu, hardware: small }), 'llama3.2:3b');
  assert.equal(recommendModel({ installed: [], suggested: cpu, hardware: small }), 'huihui_ai/qwen3-abliterated:4b-instruct-2507-q4_K_M', 'with nothing installed, the smallest download');
  // A mixed fit (card + processor) ranks below a full card fit, but above the processor alone.
  const mixed = [
    { name: 'a:big', label: 'Big', sizeGB: 9, where: 'mixed' },
    { name: 'b:small', label: 'Small', sizeGB: 2, where: 'gpu' },
    { name: 'c:tiny', label: 'Tiny', sizeGB: 1, where: 'cpu' },
  ];
  assert.equal(recommendModel({ suggested: mixed, hardware: hw }), 'b:small');
  assert.equal(recommendModel({ suggested: mixed.filter((x) => x.where !== 'gpu'), hardware: hw }), 'a:big');
  assert.equal(recommendModel({ suggested: [], installed: [], hardware: hw }), '');
  assert.equal(recommendModel({ installed, suggested, hardware: null }), '', 'no hardware, no recommendation');
});

test('agent: a real desktop opening is not nudged, and a false open claim with no desktop action is', async () => {
  const batch = { actions: [{ action: 'key', text: 'win' }, { action: 'type', text: 'Notepad' }, { action: 'key', text: 'Return' }] };
  const ok = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['computer', batch]),
    'Opened Notepad, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__computer', input: batch, output: 'Done: key, type, key.' }) });
    await agent(ok, kit, { text: 'open Notepad' });
    assert.equal(ok.chats().length, 2, 'the Start menu flow already opened it');
  } finally {
    await ok.close();
  }
  const fake = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'Get-ChildItem' }]),
    'I opened YouTube for you, sir.',
    'Sorry, sir. It did not open.',
  ]) });
  try {
    await agent(fake, fakeKit(), { text: 'can you open youtube.com for me' });
    assert.equal(fake.chats().length, 3, 'an unrelated shell command gets a reminder');
    assert.match(fake.chats()[2].messages.at(-1).content, /^Nothing has opened yet/);
  } finally {
    await fake.close();
  }
});

test('agent: a save claim with no write or only Ctrl+S gets one reminder, a real write does not', async () => {
  const shortcut = { actions: [{ action: 'key', text: 'ctrl+s' }] };
  const onlyKey = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['computer', shortcut]),
    'Saved it as report.txt, sir.',
    'Sorry, sir. The file was not saved.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__computer', input: shortcut, output: 'Done: key.' }) });
    const { reply } = await agent(onlyKey, kit, { text: 'save this as report.txt' });
    assert.equal(onlyKey.chats().length, 3);
    const nudge = onlyKey.chats()[2].messages.at(-1).content;
    assert.match(nudge, /not saved yet: Ctrl\+S alone only opens the Save As dialog/);
    assert.match(reply.segments.at(-1).text, /not saved/);
  } finally {
    await onlyKey.close();
  }
  const none = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'Get-Date' }]),
    'Saved it, sir.',
    'It was not saved, sir.',
  ]) });
  try {
    await agent(none, fakeKit(), { text: 'save this as report.txt' });
    assert.equal(none.chats().length, 3);
    assert.match(none.chats()[2].messages.at(-1).content, /Nothing was saved yet/);
  } finally {
    await none.close();
  }
  const wrote = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['write', { path: 'report.txt', content: 'hello' }]),
    'Saved it as report.txt, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'Write', input: { path: 'report.txt', content: 'hello' }, output: 'Wrote report.txt' }) });
    await agent(wrote, kit, { text: 'save this as report.txt' });
    assert.equal(wrote.chats().length, 2, 'a successful write is not nudged');
  } finally {
    await wrote.close();
  }
});

test('agent: negated success words count as admitting the failure', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'bad' }]),
    'Sorry, sir: the file was not saved and not created.',
  ]) });
  try {
    await agent(o, fakeKit({ answer: () => ({ output: 'exit 1 nope', isError: true }) }));
    assert.equal(o.chats().length, 2, 'no success reminder after an honest failure');
  } finally {
    await o.close();
  }
});

test('agent: a play claim needs a watch URL or the real screen, and a failed call reminder hides internal tool prefixes', async () => {
  const priv = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['browser', { action: 'open', url: 'https://www.youtube.com/results?search_query=lofi' }]),
    'Now playing lofi hip hop on YouTube, sir.',
    'It did not play, sorry.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__browser_open', input: { url: 'https://www.youtube.com/results?search_query=lofi' }, output: 'Opened' }) });
    await agent(priv, kit, { text: 'play lofi hip hop on youtube' });
    assert.equal(priv.chats().length, 3);
    assert.match(priv.chats()[2].messages.at(-1).content, /No video is playing yet/);
  } finally {
    await priv.close();
  }
  const watch = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['open', { target: 'https://www.youtube.com/watch?v=abc' }]),
    'Playing it in your browser, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__open', input: { target: 'https://www.youtube.com/watch?v=abc' }, output: 'Opened the video' }) });
    await agent(watch, kit, { text: 'play this video on youtube' });
    assert.equal(watch.chats().length, 2);
  } finally {
    await watch.close();
  }
  const failed = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['computer', { action: 'observe' }]),
    'Done, sir.',
    'The computer call failed and I could not finish.',
  ]) });
  try {
    const kit = fakeKit({ answer: () => ({ canonical: 'mcp__ultron__computer', input: { action: 'observe' }, output: 'Error: nope', isError: true }) });
    await agent(failed, kit, { text: 'look at my screen' });
    assert.equal(failed.chats().length, 3);
    const reminder = failed.chats()[2].messages.at(-1).content;
    assert.match(reminder, /previous tool call \(computer\) failed/);
    assert.equal(/mcp__ultron__/.test(reminder), false);
  } finally {
    await failed.close();
  }
});

test('agent: a safety stop inside a batch stops all later tools in the same reply', async () => {
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    callStep(['shell', { command: 'first' }]),
    callStep(['shell', { command: 'second' }]),
    'It was blocked and did not run, sir.',
  ]) });
  try {
    const kit = fakeKit({ answer: (name, args) => (args.command === 'first'
      ? { output: 'Step 2 of 2 (shell) failed: Stopped: Blocked by the safety check: no', isError: true }
      : {}) });
    const { reply } = await agent(o, kit, { text: 'do the two commands' });
    assert.deepEqual(kit.calls.map((c) => c.args.command), ['first'], 'the second call never runs');
    assert.equal(o.chats().length, 3);
    const bodyText = JSON.stringify(o.chats()[2].messages);
    assert.match(bodyText, /Not run: a previous call was blocked or declined/);
    assert.match(bodyText, /Do not retry it/);
    assert.match(reply.segments.at(-1).text, /blocked and did not run/);
  } finally {
    await o.close();
  }
});

test('agent persona teaches real-browser playback and desktop keys within the length cap', () => {
  const p = localAgentPersona({ address: 'sir', today: 'Tuesday, December 15, 2026 at 9:05 AM ET', platform: 'win32', workDir: 'C:\\Work', model: 'm:3b' });
  assert.match(p, /watch URL/);
  assert.match(p, /private browser has no sound/);
  assert.match(p, /left_click_drag/);
  assert.match(p, /volumeup/);
  assert.match(p, /right_click \(context menus\)/);
  assert.match(p, /zoom/);
  assert.ok(p.length < 3600);
});
