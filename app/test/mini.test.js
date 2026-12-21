// The minimize strip on the core side: shrinking the window to the top strip, putting it
// back, and the screen watch that rides on every request sent from the strip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../src/server.js';
import { fakeOllama, ndjson, part, last } from './fake-ollama.js';

const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00,
  0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
const HW = { ramGB: 32, cpuCores: 16, gpu: { name: 'NVIDIA GeForce RTX 3060', vramGB: 12 } };

function call(port, { method = 'GET', path, headers = {}, body } = {}) {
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

const eventsOf = (r) => r.body.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const waitFor = async (check, ms = 1500) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return check();
};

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

// A Computer stand-in: the window_frame helper, a screenshot file and the words on screen.
function fakeComputer({ failMini = false, lines = [{ text: 'Invoice total 42 dollars', rect: [10, 20, 300, 40] }] } = {}) {
  const calls = [];
  const state = { failRestore: false, failMini: false };
  const shotDir = mkdtempSync(join(tmpdir(), 'ultron-mini-shots-'));
  const screenshotPath = join(shotDir, 'screen-test.jpg');
  writeFileSync(screenshotPath, JPEG);
  const original = { left: 100, top: 100, right: 1500, bottom: 1000, style: 0x16cf0000, exStyle: 0x100, showCmd: 1, normalLeft: 100, normalTop: 100, normalRight: 1500, normalBottom: 1000 };
  let mini = false;
  const helper = {
    call: async (cmd, args = {}) => {
      calls.push({ cmd, args });
      if (cmd !== 'window_frame') return {};
      if ((failMini || state.failMini) && args.mode === 'mini') throw new Error('No ULTRON window found.');
      if (args.mode === 'mini') {
        mini = true;
        return { ok: true, mini: true, hwnd: 7, bounds: { left: 620, top: 0, width: 680, height: 56 }, original };
      }
      if (args.mode === 'restore') {
        if (state.failRestore) throw new Error('The ULTRON window has closed.');
        mini = false;
        return { ok: true, mini: false, restored: true, bounds: { left: 100, top: 100, width: 1400, height: 900 } };
      }
      return { ok: true, mini };
    },
  };
  const computer = {
    helper,
    prune() {},
    setDetail() {},
    async act(action, p = {}) {
      calls.push({ cmd: 'act', action, args: p });
      if (action === 'screenshot') return { path: screenshotPath, mime: 'image/jpeg', imageW: 1288, imageH: 724 };
      if (action === 'read_text') return { lines, ms: 5 };
      throw new Error(`Unexpected computer action in test: ${action}`);
    },
  };
  const cleanup = () => rmSync(shotDir, { recursive: true, force: true });
  return { computer, calls, cleanup, original, state, screenshotBase64: JPEG.toString('base64') };
}

async function miniServer({ dir = mkdtempSync(join(tmpdir(), 'ultron-mini-')), computer = undefined, queryFn = fakeQuery(), ollama = undefined, preFile = null } = {}) {
  if (preFile) writeFileSync(join(dir, 'mini-window.json'), JSON.stringify(preFile));
  const s = await startServer({
    dataDir: dir,
    port: 0,
    queryFn,
    home: dir,
    schedulerEveryMs: 0,
    watcherEveryMs: 0,
    digestEveryMs: 0,
    notifyDesktopFn: () => {},
    ...(computer === undefined ? {} : { makeComputer: () => computer }), // null = no computer at all
    ...(ollama ? { ollama: { base: ollama.base, detectHardwareFn: async () => HW } } : {}),
  });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  const post = (path, body) => call(s.port, { method: 'POST', path, headers: auth, body });
  const get = async (path) => {
    const r = await call(s.port, { path, headers: auth });
    return { status: r.status, body: JSON.parse(r.body) };
  };
  const done = async () => {
    await s.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { s, dir, auth, post, get, done };
}

// Captures what the engine is asked, including attached images.
function capturingQuery() {
  const prompts = [];
  const queryFn = (args) => {
    const it = args.prompt[Symbol.asyncIterator]();
    const first = it.next().then((r) => {
      prompts.push(r.value.message.content);
      return r;
    });
    const replay = (async function* () {
      const r = await first;
      yield r.value;
      for (;;) {
        const n = await it.next();
        if (n.done) return;
        yield n.value;
      }
    })();
    return fakeQuery()({ ...args, prompt: replay });
  };
  return { prompts, queryFn };
}

test('/api/mini shrinks the window to the top strip and puts it back where it was', async () => {
  const fake = fakeComputer();
  const t = await miniServer({ computer: fake.computer });
  try {
    assert.equal((await t.get('/api/state')).body.mini, false);
    const bad = await t.post('/api/mini', { on: 'yes' });
    assert.equal(bad.status, 400);

    const on = await t.post('/api/mini', { on: true, height: 56, dpr: 1.25, chrome: { w: 16, h: 39 } });
    assert.equal(on.status, 200);
    assert.deepEqual(JSON.parse(on.body), { mini: true, applied: true, height: 56, bounds: { left: 620, top: 0, width: 680, height: 56 } });
    const miniCall = fake.calls.find((c) => c.cmd === 'window_frame' && c.args.mode === 'mini');
    assert.ok(miniCall, 'the helper was asked for the strip');
    assert.equal(miniCall.args.title, 'ULTRON');
    assert.equal(miniCall.args.width, 680);
    assert.equal(miniCall.args.height, 56);
    assert.equal(miniCall.args.top, 0);
    assert.equal(miniCall.args.scale, 1.25, 'the display scale reaches the helper');
    assert.equal(miniCall.args.radius, 8, 'the bottom corner radius reaches the helper');
    assert.equal(miniCall.args.chromeW, 16, 'the browser frame width reaches the helper');
    assert.equal(miniCall.args.chromeH, 39, 'the browser frame height reaches the helper');
    assert.equal((await t.get('/api/state')).body.mini, true);
    const saved = JSON.parse(readFileSync(join(t.dir, 'mini-window.json'), 'utf8'));
    assert.deepEqual(saved.original, fake.original);

    // Without chrome numbers the helper still gets called (other callers and old pages).
    const off = await t.post('/api/mini', { on: false });
    assert.equal(off.status, 200);
    assert.equal(JSON.parse(off.body).applied, true);
    const restore = fake.calls.find((c) => c.cmd === 'window_frame' && c.args.mode === 'restore');
    assert.ok(restore, 'the helper was asked to restore');
    assert.deepEqual(restore.args.original, fake.original, 'the saved layout goes back to the helper');
    assert.equal((await t.get('/api/state')).body.mini, false);
    assert.equal(existsSync(join(t.dir, 'mini-window.json')), false, 'the snapshot is cleared after restore');
  } finally {
    await t.done();
    fake.cleanup();
  }
});

test('/api/mini resizes the dropped reply sheet without losing the saved layout or chrome', async () => {
  const fake = fakeComputer();
  const t = await miniServer({ computer: fake.computer });
  try {
    await t.post('/api/mini', { on: true, height: 56, dpr: 1.5, chrome: { w: 16, h: 39 } });
    const grew = await t.post('/api/mini', { on: true, height: 320 });
    const body = JSON.parse(grew.body);
    assert.equal(body.applied, true);
    assert.equal(body.height, 320);
    const calls = fake.calls.filter((c) => c.cmd === 'window_frame' && c.args.mode === 'mini');
    const second = calls.at(-1);
    assert.equal(second.args.width, 680);
    assert.equal(second.args.height, 320);
    assert.equal(second.args.top, 0);
    assert.equal(second.args.scale, 1.5, 'the stored display scale is reused');
    assert.equal(second.args.chromeW, 16, 'the stored browser frame width is reused');
    assert.equal(second.args.chromeH, 39, 'the stored browser frame height is reused');
    assert.deepEqual(second.args.original, fake.original, 'the original window snapshot is passed along');
    const saved = JSON.parse(readFileSync(join(t.dir, 'mini-window.json'), 'utf8'));
    assert.deepEqual(saved.original, fake.original, 'the snapshot stays the original, not the strip');

    assert.equal(JSON.parse((await t.post('/api/mini', { on: true, height: 5 })).body).height, 56, 'too small clamps up');
    assert.equal(JSON.parse((await t.post('/api/mini', { on: true, height: 9999 })).body).height, 560, 'too tall clamps down');

    // A failed resize keeps the strip state, so the page can still tuck it again.
    fake.state.failMini = true;
    const bad = JSON.parse((await t.post('/api/mini', { on: true, height: 260 })).body);
    assert.equal(bad.applied, false);
    assert.equal(bad.mini, true);
    assert.equal((await t.get('/api/state')).body.mini, true);
    fake.state.failMini = false;
    assert.equal(JSON.parse((await t.post('/api/mini', { on: true, height: 56 })).body).applied, true);
    assert.equal(JSON.parse((await t.post('/api/mini', { on: false })).body).applied, true);
    assert.equal((await t.get('/api/state')).body.mini, false);
  } finally {
    await t.done();
    fake.cleanup();
  }
});

test('/api/mini asks the page to measure again when the window was maximized', async () => {
  const fake = fakeComputer();
  let remeasure = true;
  const baseCall = fake.computer.helper.call;
  fake.computer.helper.call = async (cmd, args = {}) => {
    if (cmd === 'window_frame' && args.mode === 'mini' && remeasure) {
      remeasure = false;
      fake.calls.push({ cmd, args });
      return { ok: true, mini: false, remeasure: true, original: fake.original };
    }
    return baseCall(cmd, args);
  };
  const t = await miniServer({ computer: fake.computer });
  try {
    const first = JSON.parse((await t.post('/api/mini', { on: true, height: 56, dpr: 1, chrome: { w: 16, h: 23 } })).body);
    assert.equal(first.remeasure, true, 'the page is asked to measure its normal browser frame');
    assert.equal(first.applied, true);
    assert.equal((await t.get('/api/state')).body.mini, false, 'the strip is not on yet');
    assert.equal(existsSync(join(t.dir, 'mini-window.json')), false, 'no snapshot file is written before the strip is really on');
    const second = JSON.parse((await t.post('/api/mini', { on: true, height: 56, dpr: 1, chrome: { w: 16, h: 39 } })).body);
    assert.equal(second.remeasure, undefined);
    assert.equal(second.applied, true);
    assert.equal((await t.get('/api/state')).body.mini, true);
    const calls = fake.calls.filter((c) => c.cmd === 'window_frame' && c.args.mode === 'mini');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].args.chromeH, 23, 'the first call carries the maximized frame');
    assert.equal(calls[1].args.chromeH, 39, 'the second call carries the restored frame');
    assert.deepEqual(calls[1].args.original, fake.original, 'the second call hands the maximized snapshot back to the helper');
    const saved = JSON.parse(readFileSync(join(t.dir, 'mini-window.json'), 'utf8'));
    assert.deepEqual(saved.original, fake.original, 'the snapshot on disk stays the original layout');
    assert.equal(JSON.parse((await t.post('/api/mini', { on: false })).body).applied, true);
    assert.equal((await t.get('/api/state')).body.mini, false);
  } finally {
    await t.done();
    fake.cleanup();
  }
});

test('/api/mini forgets a half-done remeasure when the second call fails', async () => {
  const fake = fakeComputer();
  let step = 0;
  const baseCall = fake.computer.helper.call;
  fake.computer.helper.call = async (cmd, args = {}) => {
    if (cmd === 'window_frame' && args.mode === 'mini') {
      step += 1;
      if (step === 1) {
        fake.calls.push({ cmd, args });
        return { ok: true, mini: false, remeasure: true, original: fake.original };
      }
      if (step === 2) {
        fake.calls.push({ cmd, args });
        throw new Error('The ULTRON window did not return to its normal size. Try again.');
      }
    }
    return baseCall(cmd, args);
  };
  const t = await miniServer({ computer: fake.computer });
  try {
    const first = JSON.parse((await t.post('/api/mini', { on: true, height: 56, dpr: 1, chrome: { w: 16, h: 23 } })).body);
    assert.equal(first.remeasure, true);
    const failed = JSON.parse((await t.post('/api/mini', { on: true, height: 56, dpr: 1, chrome: { w: 16, h: 39 } })).body);
    assert.equal(failed.applied, false);
    assert.equal(failed.mini, false, 'the strip is not on after the failed second call');
    assert.equal((await t.get('/api/state')).body.mini, false);
    assert.equal(existsSync(join(t.dir, 'mini-window.json')), false, 'no snapshot is left behind');
    // A later plain shrink starts clean: no stale maximized frame, no stale maximized snapshot.
    const plain = JSON.parse((await t.post('/api/mini', { on: true })).body);
    assert.equal(plain.applied, true);
    const calls = fake.calls.filter((c) => c.cmd === 'window_frame' && c.args.mode === 'mini');
    assert.equal(calls.length, 3);
    assert.equal(calls[2].args.chromeH, 0, 'the maximized frame from the failed attempt is not reused');
    assert.equal(calls[2].args.original, undefined, 'the abandoned maximized snapshot is not reused');
    assert.equal((await t.get('/api/state')).body.mini, true);
  } finally {
    await t.done();
    fake.cleanup();
  }
});

test('/api/mini explains when no ULTRON window is found, and needs Windows', async () => {
  const fake = fakeComputer({ failMini: true });
  const t = await miniServer({ computer: fake.computer });
  try {
    const r = await t.post('/api/mini', { on: true });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.mini, false);
    assert.equal(body.applied, false);
    assert.match(body.error, /No ULTRON window found/);
    assert.equal((await t.get('/api/state')).body.mini, false);
    assert.equal(existsSync(join(t.dir, 'mini-window.json')), false);
  } finally {
    await t.done();
    fake.cleanup();
  }

  const none = await miniServer({ computer: null });
  try {
    const r = await none.post('/api/mini', { on: true });
    const body = JSON.parse(r.body);
    assert.equal(body.applied, false);
    assert.match(body.error, /Windows only/);
  } finally {
    await none.done();
  }
});

test('a failed restore keeps the strip state and the snapshot, so the user can try again', async () => {
  const fake = fakeComputer();
  const t = await miniServer({ computer: fake.computer });
  try {
    assert.equal((await t.post('/api/mini', { on: true })).status, 200);
    fake.state.failRestore = true;
    const bad = await t.post('/api/mini', { on: false });
    assert.equal(bad.status, 200);
    const b = JSON.parse(bad.body);
    assert.equal(b.applied, false);
    assert.equal(b.mini, true, 'the core still says the strip is on');
    assert.match(b.error, /window has closed/);
    assert.equal((await t.get('/api/state')).body.mini, true);
    assert.equal(existsSync(join(t.dir, 'mini-window.json')), true, 'the window snapshot is kept for the retry');
    fake.state.failRestore = false;
    const ok = await t.post('/api/mini', { on: false });
    assert.equal(JSON.parse(ok.body).applied, true);
    assert.equal((await t.get('/api/state')).body.mini, false);
    assert.equal(existsSync(join(t.dir, 'mini-window.json')), false, 'the snapshot is cleared after the retry works');
  } finally {
    await t.done();
    fake.cleanup();
  }
});

test('closing the core puts a window left in the strip back, and a leftover snapshot is restored at start', async () => {
  const fake = fakeComputer();
  const dir = mkdtempSync(join(tmpdir(), 'ultron-mini-'));
  const s = await startServer({
    dataDir: dir,
    port: 0,
    queryFn: fakeQuery(),
    home: dir,
    schedulerEveryMs: 0,
    watcherEveryMs: 0,
    digestEveryMs: 0,
    notifyDesktopFn: () => {},
    makeComputer: () => fake.computer,
  });
  const auth = { host: `127.0.0.1:${s.port}`, 'x-ultron-token': s.token, origin: `http://127.0.0.1:${s.port}` };
  assert.equal((await call(s.port, { method: 'POST', path: '/api/mini', headers: auth, body: { on: true } })).status, 200);
  await s.close();
  assert.ok(fake.calls.some((c) => c.cmd === 'window_frame' && c.args.mode === 'restore'), 'the window is restored before the helper stops');
  assert.equal(existsSync(join(dir, 'mini-window.json')), false);
  rmSync(dir, { recursive: true, force: true });
  fake.cleanup();

  // A strip snapshot left behind (the core stopped hard) is used to restore at the next start.
  const fake2 = fakeComputer();
  const t2 = await miniServer({ computer: fake2.computer, preFile: { original: fake2.original, at: 1 } });
  try {
    assert.ok(await waitFor(() => fake2.calls.some((c) => c.cmd === 'window_frame' && c.args.mode === 'restore')), 'restore ran at start');
    const restore = fake2.calls.find((c) => c.cmd === 'window_frame' && c.args.mode === 'restore');
    assert.deepEqual(restore.args.original, fake2.original);
    assert.ok(await waitFor(() => !existsSync(join(t2.dir, 'mini-window.json'))), 'the leftover snapshot is cleared');
  } finally {
    await t2.done();
    fake2.cleanup();
  }
});

test('a strip request gives Claude a fresh picture of the screen and keeps the chat clean', async () => {
  const fake = fakeComputer();
  const cap = capturingQuery();
  const t = await miniServer({ computer: fake.computer, queryFn: cap.queryFn });
  try {
    const r = await t.post('/api/chat', { text: 'what is on my screen?', watch: true });
    assert.equal(r.status, 200);
    assert.equal(eventsOf(r).find((e) => e.type === 'reply').changes, 0);
    assert.ok(fake.calls.some((c) => c.cmd === 'act' && c.action === 'screenshot'), 'a fresh screenshot was taken');
    const content = cap.prompts[0];
    const img = content.find((b) => b.type === 'image');
    assert.ok(img, 'the screen picture rides on the message');
    assert.equal(img.source.media_type, 'image/jpeg');
    assert.equal(img.source.data, fake.screenshotBase64);
    const text = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    assert.match(text, /\[Image attached: screen\.jpg/);
    assert.match(text, /Look at my screen first/);
    const chatId = eventsOf(r).find((e) => e.type === 'chat').chatId;
    const chat = (await t.get(`/api/chats/${chatId}`)).body;
    assert.equal(chat.messages[0].text, 'what is on my screen?', 'the chat shows what sir typed');
    assert.equal(chat.messages[0].attachments.length, 1, 'the saved screen picture is kept with the message');
  } finally {
    await t.done();
    fake.cleanup();
  }

  // Without watch, no screenshot is taken and nothing is attached.
  const fake2 = fakeComputer();
  const cap2 = capturingQuery();
  const t2 = await miniServer({ computer: fake2.computer, queryFn: cap2.queryFn });
  try {
    const r = await t2.post('/api/chat', { text: 'hello there' });
    assert.equal(r.status, 200);
    assert.equal(eventsOf(r).some((e) => e.type === 'watch'), false, 'plain chat has no watch event');
    assert.equal(fake2.calls.some((c) => c.cmd === 'act'), false);
    assert.equal(cap2.prompts[0].some((b) => b.type === 'image'), false);
  } finally {
    await t2.done();
    fake2.cleanup();
  }
});

test('auto watch looks only when the request needs the screen', async () => {
  const fake = fakeComputer();
  const cap = capturingQuery();
  const t = await miniServer({ computer: fake.computer, queryFn: cap.queryFn });
  try {
    // Writing: no screenshot, no OCR, no screen note, and the strip is told watch is off.
    const poem = await t.post('/api/chat', { text: 'write a short poem about rain', watch: 'auto' });
    assert.equal(poem.status, 200);
    const pe = eventsOf(poem);
    assert.deepEqual(pe.find((e) => e.type === 'watch'), { type: 'watch', on: false });
    assert.equal(fake.calls.some((c) => c.cmd === 'act'), false, 'no screen capture for a poem');
    const poemContent = cap.prompts.at(-1);
    assert.equal(poemContent.some((b) => b.type === 'image'), false);
    assert.doesNotMatch(poemContent.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), /Look at my screen first/);

    // A screen question: watch is on and the picture is attached.
    const ask = await t.post('/api/chat', { text: 'what is on my screen?', watch: 'auto' });
    assert.deepEqual(eventsOf(ask).find((e) => e.type === 'watch'), { type: 'watch', on: true });
    assert.equal(fake.calls.filter((c) => c.cmd === 'act' && c.action === 'screenshot').length, 1);
    const askContent = cap.prompts.at(-1);
    assert.ok(askContent.some((b) => b.type === 'image'), 'the screen picture rides on the message');
    assert.match(askContent.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), /Look at my screen first/);

    // A PC action: watch is on too.
    const click = await t.post('/api/chat', { text: 'click the blue button', watch: 'auto' });
    assert.deepEqual(eventsOf(click).find((e) => e.type === 'watch'), { type: 'watch', on: true });
    assert.equal(fake.calls.filter((c) => c.cmd === 'act' && c.action === 'screenshot').length, 2);

    // An explicit watch: true always looks, even for plain text.
    const forced = await t.post('/api/chat', { text: 'hello there', watch: true });
    assert.deepEqual(eventsOf(forced).find((e) => e.type === 'watch'), { type: 'watch', on: true });
    assert.equal(fake.calls.filter((c) => c.cmd === 'act' && c.action === 'screenshot').length, 3);
  } finally {
    await t.done();
    fake.cleanup();
  }
});

test('a strip request to the local brain: vision models get the picture, text-only models get the words on screen', async () => {
  // Vision model: the screenshot is attached to the first Ollama message.
  const o1 = await fakeOllama({
    'POST /api/show': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ capabilities: ['completion', 'tools', 'vision'], model_info: { 'qwen2.context_length': 32768 } }));
    },
    'POST /api/chat': (req, res) => ndjson(res, [part('That is an invoice, sir.'), last]),
  });
  const fake1 = fakeComputer();
  const t1 = await miniServer({ computer: fake1.computer, ollama: o1 });
  try {
    await t1.post('/api/settings', { brain: 'local', localModel: 'qwen2.5-vl:3b' });
    const r = await t1.post('/api/chat', { text: 'what is this?', watch: 'auto' });
    assert.equal(r.status, 200);
    assert.ok(fake1.calls.some((c) => c.cmd === 'act' && c.action === 'screenshot'), 'the screen was captured');
    const sent = o1.chats().at(-1);
    const first = sent.messages[1];
    assert.equal(first.role, 'user');
    assert.deepEqual(first.images, [fake1.screenshotBase64], 'the picture is on the local model first message');
    assert.match(first.content, /Screen watch from the top strip/);
    const chatId = eventsOf(r).find((e) => e.type === 'chat').chatId;
    assert.equal((await t1.get(`/api/chats/${chatId}`)).body.messages[0].text, 'what is this?');
  } finally {
    await t1.done();
    await o1.close();
    fake1.cleanup();
  }

  // Text-only model: the words on screen are put in the prompt, and the computer tool is offered.
  const o2 = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, [part('The screen says the invoice total is 42 dollars.'), last]) });
  const fake2 = fakeComputer();
  const t2 = await miniServer({ computer: fake2.computer, ollama: o2 });
  try {
    await t2.post('/api/settings', { brain: 'local', localModel: 'qwen2.5:7b' });
    const r = await t2.post('/api/chat', { text: 'read my screen', watch: 'auto' });
    assert.equal(r.status, 200);
    assert.ok(fake2.calls.some((c) => c.cmd === 'act' && c.action === 'read_text'), 'the words on screen were read');
    assert.equal(fake2.calls.some((c) => c.cmd === 'act' && c.action === 'screenshot'), false, 'a text-only model needs no picture');
    const sent = o2.chats().at(-1);
    assert.ok(sent.tools.some((x) => x.function.name === 'computer'), 'the local brain can take over the screen');
    const user = sent.messages.at(-1);
    assert.match(user.content, /Screen watch from the top strip/);
    assert.match(user.content, /Invoice total 42 dollars/);
    assert.equal('images' in user, false, 'no picture for a text-only model');
  } finally {
    await t2.done();
    await o2.close();
    fake2.cleanup();
  }
});

test('a strip watch screenshot asks for all screens, and strip-band words are left out of the text watch', async () => {
  const fake = fakeComputer();
  const cap = capturingQuery();
  const t = await miniServer({ computer: fake.computer, queryFn: cap.queryFn });
  try {
    await t.post('/api/chat', { text: 'what is on my screen?', watch: true });
    const shot = fake.calls.find((c) => c.cmd === 'act' && c.action === 'screenshot');
    assert.deepEqual(shot.args, { screen: 'all' }, 'every monitor is captured, not only the window in front');
  } finally {
    await t.done();
    fake.cleanup();
  }

  const o = await fakeOllama({ 'POST /api/chat': (req, res) => ndjson(res, [part('The invoice total is 42 dollars.'), last]) });
  const wordFake = fakeComputer({ lines: [
    { text: 'ULTRON strip words', rect: [10, 20, 300, 40] },
    { text: 'Invoice total 42 dollars', rect: [10, 200, 300, 240] },
    { text: 'Second monitor note', rect: [10, -300, 300, -260] },
  ] });
  const t2 = await miniServer({ computer: wordFake.computer, ollama: o });
  try {
    await t2.post('/api/settings', { brain: 'local', localModel: 'qwen2.5:7b' });
    await t2.post('/api/mini', { on: true, height: 56, dpr: 1.5, chrome: { w: 16, h: 39 } });
    const r = await t2.post('/api/chat', { text: 'read my screen', watch: 'auto' });
    assert.equal(r.status, 200);
    const readAct = wordFake.calls.find((c) => c.cmd === 'act' && c.action === 'read_text');
    assert.deepEqual(readAct.args, { screen: 'all' }, 'the text watch reads every monitor');
    const user = o.chats().at(-1).messages.at(-1);
    assert.match(user.content, /Invoice total 42 dollars/);
    assert.match(user.content, /Second monitor note/, 'a monitor above the primary keeps its words');
    assert.doesNotMatch(user.content, /ULTRON strip words/, 'the strip is not part of the work on screen');
  } finally {
    await t2.done();
    await o.close();
    wordFake.cleanup();
  }
});

test('a restore answer that says it failed keeps the strip on and the snapshot, and a failed start restore keeps the file', async () => {
  for (const answer of [{ ok: false, error: 'Could not put the window back.' }, { ok: true, restored: false }]) {
    const fake = fakeComputer();
    const base = fake.computer.helper.call;
    let mode = 'ok';
    fake.computer.helper.call = async (cmd, args = {}) => {
      if (cmd === 'window_frame' && args.mode === 'restore' && mode !== 'ok') {
        fake.calls.push({ cmd, args });
        return mode === 'bad' ? answer : await base(cmd, args);
      }
      return base(cmd, args);
    };
    const t = await miniServer({ computer: fake.computer });
    try {
      await t.post('/api/mini', { on: true });
      mode = 'bad';
      const bad = JSON.parse((await t.post('/api/mini', { on: false })).body);
      assert.equal(bad.applied, false, JSON.stringify(answer));
      assert.equal(bad.mini, true);
      assert.match(bad.error, /Could not put the window back|not restored/);
      assert.equal((await t.get('/api/state')).body.mini, true, 'the strip state stays on');
      assert.equal(existsSync(join(t.dir, 'mini-window.json')), true, 'the snapshot stays for a retry');
      mode = 'ok';
      const ok = JSON.parse((await t.post('/api/mini', { on: false })).body);
      assert.equal(ok.applied, true);
      assert.equal(existsSync(join(t.dir, 'mini-window.json')), false);
    } finally {
      await t.done();
      fake.cleanup();
    }
  }

  // A leftover snapshot whose restore fails at start stays on disk.
  const fake3 = fakeComputer();
  const base3 = fake3.computer.helper.call;
  fake3.computer.helper.call = async (cmd, args = {}) => {
    if (cmd === 'window_frame' && args.mode === 'restore') {
      fake3.calls.push({ cmd, args });
      return { ok: false, error: 'Could not put the window back.' };
    }
    return base3(cmd, args);
  };
  const dir3 = mkdtempSync(join(tmpdir(), 'ultron-mini-'));
  writeFileSync(join(dir3, 'mini-window.json'), JSON.stringify({ original: fake3.original, at: 1 }));
  const s3 = await startServer({
    dataDir: dir3, port: 0, queryFn: fakeQuery(), home: dir3,
    schedulerEveryMs: 0, watcherEveryMs: 0, digestEveryMs: 0, notifyDesktopFn: () => {},
    makeComputer: () => fake3.computer,
  });
  try {
    assert.ok(await waitFor(() => fake3.calls.some((c) => c.cmd === 'window_frame' && c.args.mode === 'restore')), 'restore ran at start');
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(existsSync(join(dir3, 'mini-window.json')), true, 'a failed start restore keeps the snapshot');
    await s3.close();
    assert.equal(existsSync(join(dir3, 'mini-window.json')), true, 'a failed restore on close keeps the snapshot too');
  } finally {
    await s3.close().catch(() => {});
    rmSync(dir3, { recursive: true, force: true });
    fake3.cleanup();
  }
});
