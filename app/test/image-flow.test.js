// End-to-end checks for the image path across the real registry tools, the local
// toolkit and the local agent loop. No network and no real browser are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ultronToolDefs } from '../src/tools.js';
import { Memory } from '../src/memory.js';
import { createLocalToolkit } from '../src/localtools.js';
import { runLocalTurn } from '../src/local.js';
import { ChatStore } from '../src/chats.js';
import { fakeOllama, callStep, scripted } from './fake-ollama.js';

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const JPEG_PROBE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
const BING_HTML = '<a m="{&quot;murl&quot;:&quot;https://cdn.example.org/temerario.png&quot;,&quot;t&quot;:&quot;Lamborghini Temerario&quot;}"></a>';

function bufferResponse(buf, { status = 200, type = 'image/jpeg', url = '' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    url,
    headers: {
      get(name) {
        const k = String(name).toLowerCase();
        if (k === 'content-type') return type;
        if (k === 'content-length') return String(buf.length);
        return null;
      },
    },
    arrayBuffer: async () => buf,
    text: async () => buf.toString('utf8'),
  };
}

function fakeImageFetch(calls) {
  return async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    if (String(url).startsWith('https://image.pollinations.ai/')) return bufferResponse(JPEG_PROBE, { type: 'image/jpeg' });
    if (String(url).startsWith('https://www.bing.com/images/search')) return bufferResponse(Buffer.from(BING_HTML), { type: 'text/html' });
    if (String(url) === 'https://cdn.example.org/temerario.png') return bufferResponse(PNG_1PX, { type: 'image/png', url: String(url) });
    return bufferResponse(Buffer.from('missing'), { status: 404, type: 'text/plain' });
  };
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-image-flow-'));
  const data = join(dir, 'data');
  const images = join(data, 'images');
  const calls = [];
  const opens = [];
  const deps = {
    memory: new Memory(join(data, 'memory.md')),
    paths: { data, images, screenshots: join(data, 'shots') },
    browser: { open: async (file) => { opens.push(file); return { open: true, url: `file:///${String(file).replace(/\\/g, '/')}` }; } },
    fetchFn: fakeImageFetch(calls),
    now: () => new Date('2026-12-17T15:00:00Z'),
  };
  return {
    dir, data, images, calls, opens, deps,
    cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }),
  };
}

test('image tools: local toolkit generates and finds pictures, saves them and opens the browser panel', async () => {
  const s = setup();
  try {
    const defs = ultronToolDefs(s.deps);
    const tk = createLocalToolkit({ defs, cwd: s.data, hack: true });
    assert.ok(tk.names.includes('generate_image'), 'generate_image is a top-level local tool');
    assert.ok(tk.names.includes('find_image'), 'find_image is a top-level local tool');
    const genSchema = tk.schemas.find((x) => x.function.name === 'generate_image');
    assert.deepEqual(genSchema.function.parameters.properties.size.enum, ['landscape', 'square', 'portrait']);

    const made = await tk.run('generate_image', { prompt: 'a red Lamborghini Temerario', size: 'square' }, {});
    assert.equal(made.canonical, 'mcp__ultron__generate_image');
    assert.equal(made.isError, false, made.output);
    assert.match(made.output, /Generated a picture of "a red Lamborghini Temerario"/);
    assert.match(made.output, /shown in the chat and opened in the browser panel/);
    const genPath = made.output.match(/Saved at (.+?)\. It is shown/)?.[1];
    assert.ok(genPath && existsSync(genPath), 'generated picture file exists');
    assert.equal(genPath.startsWith(s.images), true, 'picture saved under the temp images folder');
    assert.deepEqual(readFileSync(genPath), JPEG_PROBE);
    assert.deepEqual(made.pictures, [{ data: JPEG_PROBE.toString('base64'), mimeType: 'image/jpeg' }]);
    assert.equal('images' in made, false, 'a text-only local toolkit does not send images to the model');
    assert.deepEqual(s.opens, [genPath], 'the generated file was opened in the browser panel');
    assert.ok(s.calls.some((c) => c.url.startsWith('https://image.pollinations.ai/prompt/') && /width=1024&height=1024/.test(c.url) && c.opts.headers?.['User-Agent']), 'Pollinations was called with the square size');

    const found = await tk.run('find_image', { query: 'Lamborghini Temerario' }, {});
    assert.equal(found.canonical, 'mcp__ultron__find_image');
    assert.equal(found.isError, false, found.output);
    assert.match(found.output, /Found a photo of "Lamborghini Temerario"/);
    const findPath = found.output.match(/Saved at (.+?)\. It is shown/)?.[1];
    assert.ok(findPath && existsSync(findPath), 'found picture file exists');
    assert.deepEqual(readFileSync(findPath), PNG_1PX);
    assert.deepEqual(found.pictures, [{ data: PNG_1PX.toString('base64'), mimeType: 'image/png' }]);
    assert.deepEqual(s.opens, [genPath, findPath]);
    assert.ok(s.calls.some((c) => c.url.startsWith('https://www.bing.com/images/search') && /q=Lamborghini%20Temerario/.test(c.url)));
    assert.ok(s.calls.some((c) => c.url === 'https://cdn.example.org/temerario.png' && c.opts.headers?.Referer === 'https://www.bing.com/'));

    const nested = await tk.run('ultron', { tool: 'find_image', args: { query: 'Lamborghini Temerario' } }, {});
    assert.equal(nested.canonical, 'mcp__ultron__find_image');
    assert.equal(nested.isError, false, nested.output);
    assert.equal(nested.pictures.length, 1);
    assert.equal(nested.pictures[0].mimeType, 'image/png');

    const raw = await defs.find((d) => d.name === 'generate_image').handler({ prompt: 'a silver supercar', size: 'landscape' }, {});
    assert.ok(Array.isArray(raw.content));
    assert.equal(raw.content.some((b) => b.type === 'image' && b.mimeType === 'image/jpeg' && b.data.length > 0), true, 'registry handler returns an image block directly');
    const rawText = raw.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    assert.match(rawText, /Generated a picture of "a silver supercar"/);
  } finally {
    s.cleanup();
  }
});

test('image flow in the local agent: model call makes a picture, emits chat images, and does not send base64 back to a text-only model', async () => {
  const s = setup();
  const o = await fakeOllama({
    'POST /api/chat': scripted([
      callStep(['generate_image', { prompt: 'a red Lamborghini Temerario' }, 'c-pic']),
      'Here is your Lamborghini, sir.',
    ]),
  });
  try {
    const defs = ultronToolDefs(s.deps);
    const tk = createLocalToolkit({ defs, cwd: s.data, hack: true });
    const chats = new ChatStore(join(s.data, 'chats'));
    const chat = chats.create('yo bro generate me a pic of a lamborghini temarario');
    const events = [];
    const reply = await runLocalTurn({
      chat,
      text: 'yo bro generate me a pic of a lamborghini temarario',
      shownText: 'yo bro generate me a pic of a lamborghini temarario',
      settings: { localModel: 'qwen2.5:7b', address: 'sir' },
      base: o.base,
      tune: { where: 'gpu', numCtx: 4096, agentCtx: 8192, keepAlive: '30m' },
      persona: 'You are ULTRON.',
      chats,
      emit: (e) => events.push(e),
      toolkit: tk,
      caps: { tools: true, vision: false, thinking: false, contextLength: 32768 },
    });

    const bodies = o.chats();
    assert.equal(bodies.length, 2);
    const offered = bodies[0].tools.map((t) => t.function.name);
    assert.ok(offered.includes('generate_image'));
    assert.ok(offered.includes('find_image'));

    const end = events.find((e) => e.type === 'tool_end');
    assert.ok(end && !end.isError, 'tool_end succeeded');
    assert.equal(end.name, 'mcp__ultron__generate_image');
    assert.equal(end.images.length, 1);
    assert.equal(end.images[0].mimeType, 'image/jpeg');
    assert.equal(end.images[0].data, JPEG_PROBE.toString('base64'));

    const seg = reply.segments.find((x) => x.type === 'tool');
    assert.deepEqual(seg.images, end.images, 'the chat segment keeps the picture for the window');
    assert.equal(reply.segments.at(-1).text, 'Here is your Lamborghini, sir.');

    const saved = chats.get(chat.id);
    assert.deepEqual(saved.messages.at(-1).segments.find((x) => x.type === 'tool').images, end.images, 'the saved chat keeps the picture');
    assert.equal(s.opens.length, 1);
    assert.equal(existsSync(s.opens[0]), true);
    assert.equal(s.opens[0].startsWith(s.images), true);

    const second = JSON.stringify(bodies[1]);
    assert.equal(second.includes(JPEG_PROBE.toString('base64')), false, 'base64 picture is never sent back to a text-only model');
    assert.equal(bodies[1].messages.some((m) => m.role === 'user' && m.content === 'The picture from that step.'), false);
    assert.equal(bodies[1].messages.some((m) => m.role === 'user' && Array.isArray(m.images)), false);
    const toolMsg = bodies[1].messages.find((m) => m.role === 'tool');
    assert.ok(toolMsg && /Generated a picture of "a red Lamborghini Temerario"/.test(toolMsg.content), 'model sees the text result of its image call');
  } finally {
    await o.close();
    s.cleanup();
  }
});

test('image flow: a typed-out drawing is held back and a nudge gets the real picture', async () => {
  const s = setup();
  const art = 'Here is a cat:\n/\\_/\\\n( o.o )';
  const o = await fakeOllama({ 'POST /api/chat': scripted([
    art,
    callStep(['generate_image', { prompt: 'a cat' }, 'c-pic']),
    'Here is your cat, sir.',
  ]) });
  try {
    const defs = ultronToolDefs(s.deps);
    const tk = createLocalToolkit({ defs, cwd: s.data, hack: true });
    const chats = new ChatStore(join(s.data, 'chats'));
    const chat = chats.create('generate a image of a cat');
    const events = [];
    const reply = await runLocalTurn({
      chat,
      text: 'generate a image of a cat',
      shownText: 'generate a image of a cat',
      settings: { localModel: 'qwen2.5:7b', address: 'sir' },
      base: o.base,
      tune: { where: 'gpu', numCtx: 4096, agentCtx: 8192, keepAlive: '30m' },
      persona: 'You are ULTRON.',
      chats,
      emit: (e) => events.push(e),
      toolkit: tk,
      caps: { tools: true, vision: false, thinking: false, contextLength: 32768 },
    });
    assert.equal(o.chats().length, 3, 'the typed drawing got one reminder and then the real call');
    assert.match(o.chats()[1].messages.at(-1).content, /No picture has been made yet/);
    const end = events.find((e) => e.type === 'tool_end');
    assert.ok(end && end.name === 'mcp__ultron__generate_image' && end.images.length === 1);
    const text = reply.segments.filter((x) => x.type === 'text').map((x) => x.text).join('');
    assert.equal(text.includes('o.o'), false, 'the typed drawing never shows in the chat');
    assert.equal(text.includes('```'), false);
    assert.match(text, /Here is your cat, sir\./);
  } finally {
    await o.close();
    s.cleanup();
  }
});
