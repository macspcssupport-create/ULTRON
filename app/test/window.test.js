// The Ultron window itself, opened in a real browser against the demo engine: the 3D core, the
// start-up screen and HACK MODE around it, the Mind you can turn and click, and the flat drawing
// that stands in without a graphics card.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../src/server.js';
import { browserExecutable } from '../src/browser.js';
import { ChatStore } from '../src/chats.js';
import { Memory } from '../src/memory.js';
import { mockQuery } from './support/mock-query.js';

const EXE = existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : browserExecutable();
const skip = !EXE && 'no browser here';

// One browser with a graphics card and one without, started when first needed.
const browsers = new Map();
function browserFor(gpu) {
  if (!browsers.has(gpu)) browsers.set(gpu, chromium.launch({ executablePath: EXE, headless: true, args: gpu ? ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-gpu'] : ['--disable-gpu', '--disable-3d-apis'] }));
  return browsers.get(gpu);
}
after(async () => { for (const b of browsers.values()) await b.then((x) => x.close(), () => {}); });

// saved: the window's own choices (localStorage). The start-up screen is off unless a test asks
// for it, so the hour it runs at never matters.
async function withWindow({ gpu = true, saved = {}, queryFn = mockQuery, ready = true }, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-window-'));
  const chats = new ChatStore(join(dir, 'chats'));
  for (const [title, said] of [['Launch plan', 'plan the launch'], ['Webcam research', 'research the best webcam'], ['Fix the python script', 'debug this python script']]) {
    const c = chats.create(title);
    for (let i = 0; i < 4; i += 1) c.messages.push({ role: 'user', text: `${said} ${i}`, ts: 1e12 + i * 2000 }, { role: 'assistant', segments: [{ type: 'text', text: 'Done, sir.' }], ts: 1e12 + i * 2000 + 1000 });
    chats.save(c);
  }
  new Memory(join(dir, 'memory.md')).remember('Sir likes short answers', '2026-12-10');
  const s = await startServer({ dataDir: dir, port: 0, queryFn, home: dir, schedulerEveryMs: 1e6, watcherEveryMs: 1e6, digestEveryMs: 1e6, notifyDesktopFn: () => {}, ollama: { base: 'http://127.0.0.1:9', detectHardwareFn: async () => ({ ramGB: 32, cpuCores: 8, gpu: null }) } });
  const ctx = await (await browserFor(gpu)).newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: 'no-preference', acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // reach the Mind from outside, for these tests only
  await page.addInitScript((choices) => {
    for (const [k, v] of Object.entries(choices)) localStorage.setItem(`ultron.${k}`, v);
    let api;
    Object.defineProperty(window, 'UltronMind', { configurable: true, get: () => api, set: (v) => { api = { ...v, create: (d) => (window.testMind = v.create(d)) }; } });
  }, { boot: 'off', effects: 'full', ...saved });
  try {
    await page.goto(s.url);
    if (ready) await page.waitForFunction(() => window.testMind && document.querySelector('#welcomeCore canvas')?.__brain?.layout && document.documentElement.dataset.hack);
    await fn(page, errors, s);
    assert.deepEqual(errors, [], 'no errors in the window');
  } finally {
    await ctx.close().catch(() => {});
    await s.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const openMind = async (page) => {
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('m');
  await page.waitForFunction(() => window.testMind.isOpen && window.testMind.L);
};
// A chat's dot that nothing covers, where it is on the screen now.
const freeDot = (page) => page.evaluate(() => {
  const m = window.testMind;
  for (const n of m.L.nodes.filter((x) => x.kind === 'chat')) {
    const s = m.spot(n);
    if (document.elementFromPoint(s.x, s.y) === m.canvas && m.nodeAt({ clientX: s.x, clientY: s.y }) === n) return { id: n.id, x: s.x, y: s.y, title: n.title };
  }
  return null;
});
// The view leans a little with the pointer: follow a dot until the pointer rests on it and all is still.
async function pointAt(page) {
  for (let i = 0; i < 8; i += 1) {
    await page.waitForFunction(() => !window.testMind.orbit.moving);
    let dot = await freeDot(page);
    for (let k = 0; !dot && k < 10; k += 1) { // all of them behind a tag or the core: turn it a little
      await page.evaluate(() => { const m = window.testMind; m.orbit.yaw += 0.6; m.draw(performance.now()); });
      dot = await freeDot(page);
    }
    assert.ok(dot, 'a chat can be reached');
    await page.mouse.move(dot.x - 4, dot.y - 4);
    await page.mouse.move(dot.x, dot.y, { steps: 2 });
    await page.waitForFunction(() => !window.testMind.orbit.moving);
    const on = await page.evaluate((id) => { const m = window.testMind; const s = m.spot(m.L.byId.get(id)); return { x: s.x, y: s.y, hover: m.hover?.id === id }; }, dot.id);
    if (on.hover && Math.hypot(on.x - dot.x, on.y - dot.y) < 3) return dot;
  }
  return null;
}

test('the core is drawn in 3D, turns by itself, and can be grabbed and spun', { skip, timeout: 90000 }, (t) => withWindow({ gpu: true }, async (page) => {
  const look = () => page.evaluate(() => { const h = document.querySelector('#welcomeCore canvas').__brain; return { deep: Boolean(h.layout.deep), yaw: h.orbit.yaw }; });
  const first = await look();
  if (!first.deep) { t.diagnostic('no usable graphics card here: the flat drawing was used'); return; }
  await page.waitForFunction(() => { const h = document.querySelector('#welcomeCore canvas').__brain; return h.born && performance.now() - h.born > 700; }); // it fades in
  const lit = await page.evaluate(() => {
    const c = document.querySelector('#welcomeCore canvas'); const h = c.__brain; h.repaint();
    const d = c.getContext('2d').getImageData(Math.round(h.layout.cx * h.dpr), Math.round(h.layout.cy * h.dpr), 1, 1).data;
    return [...d];
  });
  assert.ok(lit[0] > 90 && lit[3] > 200, `the middle of the core glows: ${lit}`);
  await page.waitForTimeout(700);
  const later = await look();
  assert.ok(later.yaw > first.yaw + 0.02, 'it turns by itself');
  const box = await page.locator('#welcomeCore').boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height * 0.4 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 160, at.y, { steps: 8 });
  await page.mouse.up();
  assert.ok((await look()).yaw > later.yaw + 0.5, 'a drag spins it');
  assert.equal(await page.evaluate(() => window.testMind.isOpen), false, 'letting go does not open the Mind');
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction(() => window.testMind.isOpen);
}));

for (const gpu of [true, false]) {
  test(`the Mind reads, finds, hides and opens real dots (${gpu ? 'in 3D' : 'flat, without a graphics card'})`, { skip, timeout: 90000 }, (t) => withWindow({ gpu }, async (page) => {
    await openMind(page);
    const deep = await page.evaluate(() => Boolean(window.testMind.deep));
    if (!gpu) assert.equal(deep, false);
    else if (!deep) t.diagnostic('no usable graphics card here: the flat drawing was used');
    const total = await page.evaluate(() => window.testMind.L.nodes.length);
    assert.equal(total, 3 + 12 + 1, 'three chats, their exchanges and a note');
    await page.fill('#mindSearch', 'webcam');
    assert.match(await page.textContent('#mindFound'), /^5 matches$/);
    await page.fill('#mindSearch', '');
    if (deep) {
      const was = await page.evaluate(() => window.testMind.orbit.yaw);
      await page.mouse.move(760, 200);
      await page.mouse.down();
      await page.mouse.move(900, 230, { steps: 8 });
      await page.mouse.up();
      assert.ok(await page.evaluate(() => window.testMind.orbit.yaw) > was + 0.3, 'a drag turns it');
      await page.mouse.wheel(0, -300);
      await page.waitForFunction(() => window.testMind.orbit.zoom > 1.2);
      await page.evaluate(() => document.activeElement?.blur());
      await page.keyboard.press('0');
      await page.waitForFunction(() => Math.abs(window.testMind.orbit.zoom - 1) < 0.02);
    }
    await page.evaluate(() => document.querySelector('.mind-tag.k-web').click());
    assert.ok(await page.evaluate(() => window.testMind.L.nodes.length) < total, 'a region hides');
    await page.evaluate(() => document.querySelector('.mind-tag.k-web').click());
    assert.equal(await page.evaluate(() => window.testMind.L.nodes.length), total, 'and comes back');
    await page.evaluate(() => { window.testMind.paused = true; }); // hold it, so the dot stays where the pointer goes
    const dot = await pointAt(page);
    assert.ok(dot, 'the pointer can rest on a chat');
    await page.waitForFunction(() => !document.getElementById('mindCard').hidden);
    assert.ok((await page.textContent('#mindCard')).includes(dot.title), 'hovering reads it');
    await page.mouse.click(dot.x, dot.y);
    await page.waitForFunction((title) => document.getElementById('chatTitle').textContent === title, dot.title);
    assert.equal(await page.evaluate(() => window.testMind.isOpen), false, 'clicking opens the chat');
  }));
}

test('Effects Off holds the core still, and the page keeps its dark background', { skip, timeout: 60000 }, () => withWindow({ gpu: true }, async (page) => {
  await page.evaluate(() => UltronBrain.setEffects('off'));
  const yaw = () => page.evaluate(() => document.querySelector('#welcomeCore canvas').__brain.orbit.yaw);
  const was = await yaw();
  await page.waitForTimeout(400);
  assert.equal(await yaw(), was);
  const bg = await page.evaluate(() => { const s = getComputedStyle(document.body); return [s.backgroundColor, s.backgroundImage]; });
  assert.equal(bg[0], 'rgb(7, 3, 10)');
  assert.match(bg[1], /radial-gradient/);
}));

test('the start-up screen has the 3D core, the window behind it rests, and lifting it hands over', { skip, timeout: 90000 }, (t) => withWindow({ saved: { boot: 'full' }, ready: false }, async (page) => {
  await page.waitForFunction(() => window.UltronBrain && window.testMind);
  const look = () => page.evaluate(() => {
    const of = (kind) => [...UltronBrain.handles].find((h) => h.kind === kind);
    return { boot: of('boot') ? Boolean(of('boot').layout?.deep) : null, welcome: of('welcome')?.orbit.yaw, up: !document.getElementById('boot').hidden, flat: getComputedStyle(document.querySelector('.boot-core svg')).display !== 'none' };
  });
  const first = await look();
  assert.ok(first.up, 'the start-up screen is in front');
  if (first.boot === null) t.diagnostic('no usable graphics card here: the flat drawing stays on the start-up screen');
  assert.equal(first.flat, first.boot === null, 'the flat drawing shows only without a graphics card');
  await page.keyboard.press('m');
  await page.waitForTimeout(400);
  const later = await look();
  if (later.up) {
    assert.equal(later.welcome, first.welcome, 'the core behind it rests');
    assert.equal(await page.evaluate(() => window.testMind.isOpen), false, 'M does not open the Mind behind it');
  }
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('boot').hidden);
  assert.equal((await look()).boot, null, 'the start-up core is put away');
  await page.waitForFunction((was) => document.querySelector('#welcomeCore canvas').__brain.orbit.yaw !== was, later.welcome);
}));

test('HACK MODE turns the core red, names itself in the Mind, and turns back', { skip, timeout: 90000 }, (t) => withWindow({}, async (page) => {
  // how much of the light in the core's picture is red
  const red = () => page.evaluate(() => {
    const c = document.querySelector('#welcomeCore canvas'); const h = c.__brain;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let r = 0; let all = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; all += d[i] + d[i + 1] + d[i + 2]; }
    return { deep: Boolean(h.layout.deep), share: r / all, rage: h.rage };
  });
  const asked = [];
  page.on('dialog', (d) => { asked.push(d.message()); d.accept(); });
  const calm = await red();
  await page.click('#hackBtn');
  await page.waitForFunction(() => document.documentElement.dataset.hack === 'on');
  assert.equal(asked.length, 1, 'switching it on asks once');
  if (calm.deep) {
    await page.waitForFunction(() => document.querySelector('#welcomeCore canvas').__brain.rage > 0.95);
    const hot = await red();
    assert.ok(hot.share > calm.share + 0.08, `redder: ${calm.share.toFixed(2)} to ${hot.share.toFixed(2)}`);
  } else t.diagnostic('no usable graphics card here: the flat core keeps its colors');
  await openMind(page);
  await page.waitForFunction(() => /^HACK MODE/.test(document.getElementById('mindStatus').textContent));
  await page.keyboard.press('Escape');
  await page.click('#hackBtn');
  await page.waitForFunction(() => document.documentElement.dataset.hack === 'off');
  assert.equal(asked.length, 1, 'switching it off does not ask');
  if (calm.deep) await page.waitForFunction(() => document.querySelector('#welcomeCore canvas').__brain.rage < 0.05);
}));

test('the Mind turns red with HACK MODE while it is held still too: paused, or with Effects Off', { skip, timeout: 90000 }, (t) => withWindow({}, async (page) => {
  // HACK MODE switched somewhere else: this window hears of it
  const hack = async (on) => {
    await page.evaluate((v) => fetch('/api/hack', { method: 'POST', headers: { 'X-Ultron-Token': document.querySelector('meta[name="ultron-token"]').content, 'Content-Type': 'application/json' }, body: JSON.stringify({ on: v }) }), on);
    await page.waitForFunction((v) => document.documentElement.dataset.hack === (v ? 'on' : 'off'), on);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  // how much of the light in the Mind's picture is red
  const red = () => page.evaluate(() => {
    const c = window.testMind.canvas;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let r = 0; let all = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; all += d[i] + d[i + 1] + d[i + 2]; }
    return r / all;
  });
  await openMind(page);
  if (!await page.evaluate(() => window.testMind.deep)) { t.diagnostic('no usable graphics card here: the flat Mind keeps its colors'); return; }
  const ways = [
    ['paused', () => page.click('#mindPause'), () => page.click('#mindPause')],
    ['with Effects Off', () => page.evaluate(() => UltronBrain.setEffects('off')), () => page.evaluate(() => UltronBrain.setEffects('full'))],
  ];
  for (const [how, hold, go] of ways) {
    await hold();
    const calm = await red();
    await hack(true);
    const hot = await red();
    assert.ok(hot > calm + 0.05, `${how}, it turns red: ${calm.toFixed(2)} to ${hot.toFixed(2)}`);
    await hack(false);
    const after = await red();
    assert.ok(Math.abs(after - calm) < 0.02, `${how}, it turns back: ${calm.toFixed(2)} and then ${after.toFixed(2)}`);
    await go();
  }
}));

test('while Ultron works, the Mind has a Stop button that stops it', { skip, timeout: 60000 }, () => {
  let stopped = false;
  const queryFn = ({ prompt }) => {
    let end;
    const halted = new Promise((r) => { end = r; });
    const gen = (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', tools: [] };
      await halted;
      yield { type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, duration_ms: 5, num_turns: 1, session_id: 's1' };
    }());
    gen.interrupt = async () => { stopped = true; end(); };
    return gen;
  };
  return withWindow({ queryFn }, async (page) => {
    await openMind(page);
    assert.equal(await page.isVisible('#mindStop'), false, 'nothing to stop yet');
    await page.fill('#mindInput', 'watch the tape');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#mindStop:not([hidden])');
    await page.click('#mindStop');
    await page.waitForFunction(() => document.getElementById('mindStop').hidden && document.getElementById('mind').dataset.state !== 'thinking');
    assert.equal(stopped, true);
  });
});

test('Settings never scrolls its own frame', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.click('#openSettings');
  await page.evaluate(() => document.getElementById('improveSection').scrollIntoView({ block: 'start' }));
  const frame = await page.evaluate(() => { const m = document.getElementById('settingsModal'); return { top: m.scrollTop, head: Math.round(m.querySelector('.modal-head').getBoundingClientRect().top - m.getBoundingClientRect().top) }; });
  assert.deepEqual(frame, { top: 0, head: 1 }, 'its title bar stays in place');
}));

test('a restart covers the whole window, an open Settings too, then reloads it', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.click('#openSettings');
  await page.route('**/api/doctor', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: '{}' }), { times: 1 }); // what a restarted core says to an old page
  const loaded = page.waitForEvent('load');
  loaded.catch(() => {}); // a failure below is the one to report
  await page.evaluate(() => document.getElementById('doctorRun').click());
  await page.waitForFunction(() => document.getElementById('boot').classList.contains('rebooting'));
  assert.equal(await page.evaluate(() => document.getElementById('settingsModal').open), false, 'Settings does not hide it');
  await page.waitForFunction(() => document.elementFromPoint(700, 450)?.closest('#boot')); // it is in front
  await loaded;
  await page.waitForFunction(() => document.getElementById('boot').hidden, null, { timeout: 20000 });
}));

// The core does not answer the requests that away() names, until the test lets it. When the live
// channel is not one of them it says nothing at all: no hello, so only the minute's look can help.
async function reloadWithoutCore(page, away) {
  const core = { away: true };
  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/api/live' && !away(path)) return;
    if (core.away && away(path)) return r.abort();
    if (path === '/api/auth') return r.fulfill({ contentType: 'application/json', body: '{"engine":true,"loggedIn":true}' });
    return r.continue();
  });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('statusText').textContent === 'Core offline');
  return core;
}
const caughtUp = async (page) => {
  await page.waitForFunction(() => /^Online/.test(document.getElementById('statusText').textContent) && document.querySelector('.chat-item'), null, { timeout: 8000 }).catch(() => {});
  return { says: await page.textContent('#statusText'), chats: await page.locator('.chat-item').count() };
};

test('a window that could not reach the core catches up as soon as the core answers', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const core = await reloadWithoutCore(page, () => true);
  core.away = false;
  assert.deepEqual(await caughtUp(page), { says: 'Online · Auto', chats: 3 });
}));

test('a sign-in check that failed at the start is made again at the next minute\'s look', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.clock.install();
  const core = await reloadWithoutCore(page, (path) => path === '/api/state' || path === '/api/auth');
  core.away = false;
  await page.clock.fastForward(61000);
  assert.deepEqual(await caughtUp(page), { says: 'Online · Auto', chats: 3 });
}));

// An engine whose replies wait until the test lets them finish.
function heldEngine() {
  const held = { go: () => {}, stopped: 0 };
  held.queryFn = ({ prompt, options }) => {
    if (options.maxTurns === 1) return mockQuery({ prompt, options });
    let end;
    const released = new Promise((r) => { end = r; });
    held.go = end;
    const gen = (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', tools: [] };
      await released;
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { id: 'm1', content: [{ type: 'text', text: 'The long job is done, sir.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.001, duration_ms: 5, num_turns: 1, session_id: 's1' };
    }());
    gen.interrupt = async () => { held.stopped += 1; end(); };
    return gen;
  };
  return held;
}

test('a reply that was running when the window was reloaded is followed to its end', { skip, timeout: 60000 }, () => {
  const held = heldEngine();
  return withWindow({ queryFn: held.queryFn }, async (page) => {
    await page.fill('#input', 'a long job please');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#composer').classList.contains('busy'));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('.chat-item'));
    await page.click('.chat-item:has-text("a long job please")');
    await page.waitForFunction(() => document.querySelector('#composer').classList.contains('busy'));
    held.go();
    await page.waitForFunction(() => /The long job is done/.test(document.querySelector('#messages').textContent) && !document.querySelector('#composer').classList.contains('busy'));
    assert.equal(await page.getAttribute('#sendBtn', 'title'), 'Send', 'and the next message can go');
  });
});

test('the Mind keeps words typed while Ultron works, finds messages of the open chat, and does not reload for a hidden region', { skip, timeout: 90000 }, () => {
  const held = heldEngine();
  return withWindow({ queryFn: held.queryFn }, async (page) => {
    let maps = 0;
    page.on('request', (r) => { if (/\/api\/mind$/.test(r.url())) maps += 1; });
    await openMind(page);
    await page.fill('#mindInput', 'trim the intro clip again');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#mindStop:not([hidden])');
    await page.fill('#mindInput', 'and the fade');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /Still working/.test(document.getElementById('toast').textContent));
    assert.equal(await page.inputValue('#mindInput'), 'and the fade', 'the words stay');
    assert.equal(held.stopped, 0, 'and nothing was stopped');
    held.go();
    await page.waitForFunction(() => document.getElementById('mindStop').hidden);
    await page.waitForFunction(() => window.testMind.graph.nodes.some((n) => n.kind === 'exchange' && n.title === 'trim the intro clip again'));
    // its region hidden, its dots touched: one look at the map at most, not one every moment
    await page.evaluate(() => document.querySelector('.mind-tag.k-video').click());
    maps = 0;
    await page.evaluate(() => { const m = window.testMind; m.touch(m.graph.nodes.filter((n) => n.region === 'video').slice(0, 3).map((n) => n.id)); m.touch(['c:long-gone']); });
    await page.waitForTimeout(2600);
    assert.ok(maps <= 1, `the map was loaded ${maps} times`);
    // the dot of a message sent since the chat was opened
    await page.evaluate(() => { const m = window.testMind; m.deps.openDot(m.graph.nodes.find((n) => n.kind === 'exchange' && n.title === 'trim the intro clip again')); });
    await page.waitForSelector('.msg.found');
  });
});

test('every button in the top bar can be reached beside Ultron\'s browser on a small laptop, HACK MODE or not', { skip, timeout: 60000 }, () => withWindow({ saved: { tab: 'browser' } }, async (page) => {
  page.on('dialog', (d) => d.accept());
  await page.click('.chat-item:has-text("Launch plan")');
  await page.waitForFunction(() => document.querySelector('#messages .msg') && !document.getElementById('downloadChatBtn').disabled);
  const missed = () => page.evaluate(() => ['#exportChatBtn', '#downloadChatBtn', '#hackBtn', '#usageChip', '#mindBtn', '#brainBtn', '#toggleVoice', '#toggleHud'].filter((id) => {
    const b = document.querySelector(id); const r = b.getBoundingClientRect();
    return !b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) || !b.contains(document.elementFromPoint(r.right - 3, r.top + r.height / 2));
  }));
  for (const hack of [false, true]) {
    if (hack) { await page.setViewportSize({ width: 1400, height: 900 }); await page.click('#hackBtn'); await page.waitForFunction(() => document.documentElement.dataset.hack === 'on'); await page.waitForFunction(() => document.getElementById('toast').hidden); }
    for (const width of [1280, 1366, 1440, 1600]) {
      await page.setViewportSize({ width, height: 760 });
      await page.waitForTimeout(350); // the panels slide to their new widths
      assert.deepEqual(await missed(), [], `${width} wide, HACK MODE ${hack ? 'on' : 'off'}`);
    }
  }
}));

test('an upgrade tried again with the local brain is still an upgrade', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const asked = [];
  await page.route('**/api/chat', (r) => { asked.push(r.request().postDataJSON()); return r.fulfill({ status: 402, contentType: 'application/json', body: JSON.stringify({ error: "Today's spending limit ($1.00) is used up." }) }); });
  await page.route('**/api/local/status', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ running: true, models: [{ name: 'qwen3:8b', sizeGB: 5, where: 'gpu' }], suggested: [], chosen: 'qwen3:8b' }) }));
  await page.click('#improveBtn');
  await page.fill('#input', 'Say good day instead');
  await page.keyboard.press('Enter');
  await page.click('.use-local');
  while (asked.length < 2) await page.waitForTimeout(50);
  assert.deepEqual(asked.map((b) => [b.text, b.improve]), [['Say good day instead', true], ['Say good day instead', true]]);
}));

test('choosing Local scans this PC first, shows the specs and the recommendation, and only then switches', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const posted = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/settings')) posted.push(r.postDataJSON()); });
  await page.click('#openSettings');
  await page.waitForSelector('#settingsModal[open]');
  await page.selectOption('#setModel', 'local');
  await page.waitForSelector('#localModal[open]');
  // The real scan of this PC: Ollama is down, so the switch stays off.
  await page.waitForFunction(() => /no graphics card Ollama can use/.test(document.getElementById('localScanPc').textContent || ''));
  assert.match(await page.textContent('#localScanPc'), /32 GB memory · 8 processor threads/);
  assert.match(await page.textContent('#localScanOllama'), /Ollama isn't running/);
  assert.equal(await page.isDisabled('#localScanGo'), true);
  assert.equal(await page.textContent('#brainLabel'), 'Auto', 'nothing switched before the scan and the choice');
  // Ollama is up now: the scan recommends a model, and the switch opens.
  await page.route('**/api/local/scan', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
    running: true, version: '0.12.6',
    hardware: { ramGB: 32, cpuCores: 8, gpu: { name: 'Test Card', vramGB: 12 } },
    models: [{ name: 'qwen3:8b', sizeGB: 5.2, where: 'gpu' }],
    suggested: [{ name: 'qwen3:4b', label: 'Qwen3 4B', sizeGB: 2.5, where: 'gpu' }],
    recommended: { name: 'qwen3:8b', label: 'Qwen3 8B · standard', sizeGB: 5.2, where: 'gpu', installed: true },
    chosen: '', fit: { gb: 10.5, on: 'gpu' }, pulling: null, tune: null,
  }) }));
  await page.click('#localScanRefresh');
  await page.waitForFunction(() => !document.getElementById('localScanGo').disabled);
  assert.match(await page.textContent('#localScanPc'), /Test Card \(12 GB\)/);
  assert.match(await page.textContent('#localScanRec'), /Recommended for this PC: Qwen3 8B · standard · 5\.2 GB · graphics card · installed/);
  assert.equal(await page.inputValue('#localScanModel'), 'qwen3:8b');
  await page.click('#localScanGo');
  await page.waitForFunction(() => document.getElementById('brainLabel').textContent.startsWith('Local'));
  assert.deepEqual(posted.at(-1), { brain: 'local', localModel: 'qwen3:8b' }, 'the switch carries the scanned, chosen model');
}));

test('picking Local in the top bar Brain menu opens the same scan dialog, and Cancel keeps the old brain', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.route('**/api/local/scan', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
    running: false, version: null, hardware: { ramGB: 16, cpuCores: 6, gpu: null }, models: [], suggested: [], recommended: null, chosen: '', fit: { gb: 5, on: 'cpu' }, pulling: null, tune: null,
  }) }));
  await page.click('#brainBtn');
  await page.waitForSelector('#brainPop:not([hidden])');
  await page.selectOption('#modelSelect', 'local');
  await page.waitForSelector('#localModal[open]');
  await page.waitForFunction(() => /no graphics card Ollama can use/.test(document.getElementById('localScanPc').textContent || ''));
  assert.equal(await page.evaluate(() => document.getElementById('modelSelect').value), 'auto', 'the menu goes back until the scan and switch are done');
  assert.equal(await page.evaluate(() => document.getElementById('brainPop').hidden), true, 'the popup closes behind the dialog');
  assert.equal(await page.isDisabled('#localScanGo'), true);
  assert.match(await page.textContent('#localScanOllama'), /Ollama isn't running/);
  await page.click('#localScanCancel');
  await page.waitForFunction(() => !document.getElementById('localModal').open);
  assert.equal(await page.textContent('#brainLabel'), 'Auto');
}));

test('reloading while Ultron waits for your OK brings the OK card back', { skip, timeout: 60000 }, () => {
  let decision = null;
  const queryFn = ({ prompt, options }) => {
    const gen = (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', tools: [] };
      decision = await options.hooks.PreToolUse[0].hooks[0](
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'shutdown /s /t 99999' } },
        't1',
        { signal: new AbortController().signal },
      );
      const allowed = decision.hookSpecificOutput.permissionDecision === 'allow';
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { id: 'm1', content: [{ type: 'text', text: allowed ? 'Allowed and done.' : 'Declined, sir.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.001, duration_ms: 10, num_turns: 1, session_id: 's1' };
    })();
    gen.interrupt = async () => {};
    return gen;
  };
  return withWindow({ queryFn }, async (page) => {
    await page.fill('#input', 'run the risky command');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#messages .confirm .btn.primary');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('.chat-item'));
    await page.click('.chat-item:has-text("run the risky command")');
    await page.waitForSelector('#messages .confirm .btn.primary');
    await page.click('#messages .confirm .btn.primary');
    await page.waitForFunction(() => /Allowed and done\./.test(document.querySelector('#messages').textContent) && !document.querySelector('#composer').classList.contains('busy'));
    assert.equal(decision?.hookSpecificOutput.permissionDecision, 'allow');
  });
});

test('an OK card already answered elsewhere settles instead of dead-ending', { skip, timeout: 60000 }, () => {
  const queryFn = ({ prompt, options }) => {
    const ac = new AbortController();
    const gen = (async function* () {
      await prompt[Symbol.asyncIterator]().next();
      yield { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-opus-5-5', tools: [] };
      const decision = await options.hooks.PreToolUse[0].hooks[0](
        { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'shutdown /s /t 99999' } },
        't1',
        { signal: ac.signal },
      );
      const allowed = decision.hookSpecificOutput.permissionDecision === 'allow';
      yield { type: 'assistant', parent_tool_use_id: null, session_id: 's1', message: { id: 'm1', content: [{ type: 'text', text: allowed ? 'Allowed and done.' : 'Declined, sir.' }] } };
      yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.001, duration_ms: 10, num_turns: 1, session_id: 's1' };
    })();
    gen.interrupt = async () => { ac.abort(); };
    return gen;
  };
  return withWindow({ queryFn }, async (page) => {
    let posted = 0;
    await page.route('**/api/confirm', (r) => {
      posted += 1;
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
    });
    await page.fill('#input', 'run the risky command');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#messages .confirm .btn.primary');
    await page.click('#messages .confirm .btn.primary');
    await page.waitForFunction(() => {
      const c = document.querySelector('#messages .confirm');
      return c && c.classList.contains('done') && /already answered/.test(c.textContent) && !c.querySelector('button');
    });
    assert.equal(posted, 1);
  });
});

test('an upgrade waiting for a yes says so in any chat, and its card is there when its chat is opened again', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const job = { id: 'job-1', kind: 'upgrade', prompt: 'Add a clock', chatId: 'up-1', status: 'ready', from: '8.7.0', version: '8.7.1', reason: null, files: [{ path: 'public/app.js', kind: 'changed', added: 3, removed: 1 }], testsChanged: [], tests: { pass: 9, fail: 0, failures: [], baselineFailures: [], missing: [] } };
  const ev = (phase, more = {}) => ({ type: 'improve', id: 'job-1', phase, ...more });
  let finish;
  const wait = new Promise((r) => { finish = r; });
  await page.route('**/api/improve', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: '8.7.0', busy: false, jobs: [job], backups: [], last: null }) }));
  await page.route('**/api/chats/up-1', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'up-1', title: 'Upgrade: Add a clock', messages: [{ role: 'user', text: 'Add a clock', ts: 1 }, { role: 'assistant', id: 'r1', segments: [{ type: 'text', text: 'Added.' }], ts: 2 }] }) }));
  // opened fresh (after a reload, say): the card comes from the core's history
  await page.evaluate(() => { window.testMind.deps.openDot({ kind: 'chat', chatId: 'up-1' }); });
  await page.waitForSelector('#messages .improve-card[data-phase="ready"]');
  assert.deepEqual(await page.$$eval('#messages .improve-card .btn', (b) => b.map((x) => x.textContent)), ['Apply & restart', 'Discard', 'See changes']);
  // the same card again after a look at another chat, not a second one
  await page.click('.chat-item');
  await page.evaluate(() => { window.testMind.deps.openDot({ kind: 'chat', chatId: 'up-1' }); });
  await page.waitForFunction(() => /^Upgrade/.test(document.getElementById('chatTitle').textContent));
  await page.waitForTimeout(250);
  assert.equal(await page.locator('#messages .improve-card').count(), 1);
  // while it runs sir reads another chat: the finished upgrade is announced there
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = (url, o) => (String(url) !== '/api/chat' ? real(url, o) : Promise.resolve(new Response(new ReadableStream({ start(c) { window.tell = (e) => c.enqueue(new TextEncoder().encode(`${JSON.stringify(e)}\n`)); window.endTell = () => c.close(); } }))));
  });
  await page.click('#improveBtn');
  await page.fill('#input', 'Add a second clock');
  await page.keyboard.press('Enter');
  const tell = (e) => page.evaluate((x) => window.tell(x), e);
  await tell({ type: 'chat', chatId: 'up-2', title: 'Upgrade: Add a second clock' });
  await tell({ ...ev('staging', { from: '8.7.0' }), id: 'job-2' });
  await page.waitForSelector('.improve-card[data-phase="staging"]');
  await page.click('.chat-item:has-text("Webcam research")');
  await page.waitForFunction(() => document.getElementById('chatTitle').textContent === 'Webcam research');
  await tell({ ...ev('checked', { ok: true }), id: 'job-2' });
  await tell({ ...ev('ready', { version: '8.7.1' }), id: 'job-2' });
  await page.waitForFunction(() => /ready for your review/.test(document.getElementById('toast').textContent));
  await page.evaluate(() => window.endTell());
  finish();
  await wait;
}));

test('the shortcuts help opens from the sidebar and with ?, lists the keys, and closes', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.click('#shortcutsBtn');
  await page.waitForFunction(() => document.getElementById('shortcutsModal').open);
  const text = await page.textContent('#shortcutsModal');
  for (const key of ['New chat', 'Search chats and messages', 'Jump to the latest message', 'Copy chat as Markdown', '?']) assert.ok(text.includes(key), key);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('shortcutsModal').open);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Shift+/');
  await page.waitForFunction(() => document.getElementById('shortcutsModal').open);
  await page.click('#shortcutsModal .modal-foot .btn');
  await page.waitForFunction(() => !document.getElementById('shortcutsModal').open);
}));

test('chat search shows a match count, a clear button and a useful empty state', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.fill('#chatSearch', 'webcam');
  assert.equal(await page.textContent('#chatSearchCount'), '1/3');
  assert.equal(await page.locator('.chat-item').count(), 1);
  assert.equal(await page.isVisible('#chatSearchClear'), true);
  await page.fill('#chatSearch', 'no-such-chat');
  await page.waitForSelector('.chat-empty');
  const empty = await page.textContent('.chat-empty');
  assert.match(empty, /No chats match/);
  assert.match(empty, /no-such-chat/);
  await page.click('#chatSearchClear');
  assert.equal(await page.inputValue('#chatSearch'), '');
  assert.equal(await page.locator('.chat-item').count(), 3);
  assert.equal(await page.isVisible('#chatSearchCount'), false);
  await page.fill('#chatSearch', 'no-such-chat');
  await page.focus('#chatSearch');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#chatSearch'), '');
  assert.equal(await page.locator('.chat-item').count(), 3);
}));

test('chats can be pinned to the top and renamed from the sidebar', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const posts = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/chats\/[^/]+\/(pin|rename)$/.test(r.url())) posts.push({ url: r.url(), body: r.postDataJSON() });
  });
  const firstId = await page.$eval('#chatList .chat-item', (el) => el.dataset.chatId);
  const target = await page.$$eval('#chatList .chat-item', (els, fid) => {
    const other = els.find((x) => x.dataset.chatId !== fid);
    return { id: other.dataset.chatId, title: other.querySelector('.t').textContent };
  }, firstId);
  // Pin a chat that is not first: it moves to the top under a Pinned heading.
  await page.click(`.chat-item[data-chat-id="${target.id}"] .pin`);
  await page.waitForFunction((id) => document.querySelector('#chatList .chat-item')?.dataset.chatId === id, target.id);
  const pinnedRow = await page.$eval(`.chat-item[data-chat-id="${target.id}"]`, (el) => ({
    pinned: el.classList.contains('pinned'),
    pressed: el.querySelector('.pin')?.getAttribute('aria-pressed'),
    pinTitle: el.querySelector('.pin')?.getAttribute('title'),
    title: el.querySelector('.t')?.textContent,
  }));
  assert.equal(pinnedRow.pinned, true);
  assert.equal(pinnedRow.pressed, 'true');
  assert.match(pinnedRow.pinTitle, /Unpin chat/);
  assert.equal(pinnedRow.title, target.title);
  assert.equal(await page.$eval('#chatList .chat-group', (el) => el.textContent), 'Pinned');
  assert.ok(posts.some((p) => p.url.endsWith(`/api/chats/${target.id}/pin`) && p.body.pinned === true), 'pin posts pinned: true');
  // Unpin again: the button flips and the request says pinned: false.
  await page.click(`.chat-item[data-chat-id="${target.id}"] .pin`);
  await page.waitForFunction((id) => document.querySelector(`.chat-item[data-chat-id="${id}"] .pin`)?.getAttribute('aria-pressed') === 'false', target.id);
  assert.ok(posts.some((p) => p.url.endsWith(`/api/chats/${target.id}/pin`) && p.body.pinned === false), 'unpin posts pinned: false');
  // Pin it again so the rename happens on a pinned row.
  await page.click(`.chat-item[data-chat-id="${target.id}"] .pin`);
  await page.waitForFunction((id) => document.querySelector(`.chat-item[data-chat-id="${id}"] .pin`)?.getAttribute('aria-pressed') === 'true', target.id);
  // Rename with the pencil button: Enter saves the trimmed, collapsed title.
  await page.click(`.chat-item[data-chat-id="${target.id}"] .ren`);
  await page.waitForSelector('.chat-rename');
  assert.equal(await page.inputValue('.chat-rename'), target.title);
  await page.fill('.chat-rename', '  My   renamed chat  ');
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => document.querySelector(`.chat-item[data-chat-id="${id}"] .t`)?.textContent === 'My renamed chat', target.id);
  const ren = posts.find((p) => p.url.endsWith(`/api/chats/${target.id}/rename`));
  assert.equal(ren?.body?.title, 'My renamed chat');
  assert.equal(await page.locator('.chat-rename').count(), 0, 'the editor closes after saving');
  assert.equal(await page.$eval(`.chat-item[data-chat-id="${target.id}"]`, (el) => el.title), 'My renamed chat');
  // Esc cancels without a request.
  const before = posts.length;
  await page.click(`.chat-item[data-chat-id="${target.id}"] .ren`);
  await page.waitForSelector('.chat-rename');
  await page.fill('.chat-rename', 'Should not save');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.chat-rename'));
  assert.equal(posts.length, before, 'Esc sends no rename request');
  assert.equal(await page.$eval(`.chat-item[data-chat-id="${target.id}"] .t`, (el) => el.textContent), 'My renamed chat');
  // An empty name shows a toast and keeps the editor open.
  await page.click(`.chat-item[data-chat-id="${target.id}"] .ren`);
  await page.waitForSelector('.chat-rename');
  await page.fill('.chat-rename', '   ');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.getElementById('toast').hidden && /cannot be empty/i.test(document.getElementById('toast').textContent));
  assert.equal(await page.locator('.chat-rename').count(), 1, 'still editing after an empty name');
  assert.equal(posts.length, before, 'no request for an empty name');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.chat-rename'));
  // Double-clicking the title also starts a rename; the saved name is on the core after a reload.
  await page.dblclick(`.chat-item[data-chat-id="${target.id}"] .t`);
  await page.waitForSelector('.chat-rename');
  await page.fill('.chat-rename', 'Double click name');
  await page.keyboard.press('Enter');
  await page.waitForFunction((id) => document.querySelector(`.chat-item[data-chat-id="${id}"] .t`)?.textContent === 'Double click name', target.id);
  const saved = await page.evaluate(async (id) => {
    const res = await fetch(`/api/chats/${id}`, { headers: { 'X-Ultron-Token': document.querySelector('meta[name="ultron-token"]').content } });
    const chat = await res.json();
    return { title: chat.title, pinned: chat.pinned };
  }, target.id);
  assert.deepEqual(saved, { title: 'Double click name', pinned: true });
}));

test('a Jump to latest button appears when scrolled up and returns to the newest message', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.evaluate(() => {
    document.getElementById('welcome').hidden = true;
    const box = document.getElementById('messages');
    for (let i = 0; i < 45; i += 1) {
      const d = document.createElement('div');
      d.className = 'msg user';
      const b = document.createElement('div');
      b.className = 'bubble';
      b.textContent = `Earlier message ${i}`;
      d.append(b);
      box.append(d);
    }
    const t = document.getElementById('thread');
    t.scrollTop = 0;
    t.dispatchEvent(new Event('scroll'));
  });
  await page.waitForFunction(() => !document.getElementById('jumpLatest').hidden);
  assert.equal(await page.textContent('#jumpLatestText'), 'Jump to latest');
  await page.click('#jumpLatest');
  await page.waitForFunction(() => {
    const t = document.getElementById('thread');
    return t.scrollHeight - t.scrollTop - t.clientHeight < 160 && document.getElementById('jumpLatest').hidden;
  });
  assert.ok(await page.evaluate(() => document.getElementById('thread').scrollTop > 0));
}));

test('copy chat as Markdown copies the visible conversation', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.click('.chat-item:has-text("Launch plan")');
  await page.waitForFunction(() => document.querySelectorAll('#messages .msg').length >= 8);
  await page.evaluate(() => {
    window.copiedText = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.copiedText = text; } } });
  });
  await page.click('#exportChatBtn');
  await page.waitForFunction(() => window.copiedText.length > 0);
  const md = await page.evaluate(() => window.copiedText);
  assert.match(md, /^# Launch plan/);
  assert.match(md, /plan the launch/);
  assert.match(md, /Done, sir\./);
  assert.match(await page.textContent('#toast'), /Chat copied as Markdown/);
}));

test('picture tools show their labels, Image tag and safe picture previews in saved chats', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
  await page.route('**/api/chats/pic-1', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'pic-1', title: 'Lamborghini picture', messages: [
    { role: 'user', text: 'generate a pic of a Lamborghini Temerario', ts: 1 },
    { role: 'assistant', id: 'r1', ts: 2, segments: [
      { type: 'tool', id: 't1', name: 'mcp__ultron__generate_image', input: { prompt: 'Lamborghini Temerario' }, output: 'Generated a picture.', isError: false, images: [{ data: png, mimeType: 'image/png' }, { data: 'bm90IGFuIGltYWdl', mimeType: 'image/svg+xml' }, { data: 'YWJj', mimeType: 'text/html' }] },
      { type: 'tool', id: 't2', name: 'mcp__ultron__find_image', input: { query: 'Lamborghini Temerario interior' }, output: 'Found a picture.', isError: false, images: [{ data: 'abc', mimeType: 'image/png' }] },
    ] },
  ] }) }));
  await page.evaluate(() => { window.testMind.deps.openDot({ kind: 'chat', chatId: 'pic-1' }); });
  await page.waitForSelector('#messages .tool .tool-pic');
  const cards = await page.$$eval('#messages .tool', (els) => els.map((el) => ({
    open: el.open,
    summary: el.querySelector('summary')?.textContent || '',
    tag: el.querySelector('.tag-k')?.textContent || '',
    tagClass: el.querySelector('.tag-k')?.className || '',
    src: el.querySelector('.tool-pic')?.getAttribute('src') || null,
    pics: el.querySelectorAll('.tool-pic').length,
  })));
  assert.equal(cards.length, 2);
  assert.equal(cards[0].open, true, 'a picture card opens itself');
  assert.match(cards[0].summary, /Generated a picture/);
  assert.match(cards[0].summary, /Lamborghini Temerario/);
  assert.equal(cards[0].tag, 'Image');
  assert.match(cards[0].tagClass, /k-web/);
  assert.equal(cards[0].pics, 1);
  assert.equal(cards[0].src, `data:image/png;base64,${png}`);
  assert.match(cards[1].summary, /Found a picture/);
  assert.match(cards[1].summary, /Lamborghini Temerario interior/);
  assert.equal(cards[1].tag, 'Image');
  assert.equal(cards[1].pics, 0, 'unsafe image types and bad base64 are ignored');
  assert.equal(cards[1].open, false);
  assert.equal(await page.locator('#messages .tool-pic').count(), 1);
  // A picture in the chat opens large, and Esc closes it again.
  await page.click('#messages .tool .tool-pic');
  await page.waitForFunction(() => document.querySelector('#lightboxModal')?.open === true);
  assert.equal(await page.getAttribute('#lightboxImg', 'src'), `data:image/png;base64,${png}`);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#lightboxModal')?.open === false && !document.querySelector('#lightboxImg').getAttribute('src'), null, { timeout: 5000 });
  assert.equal(await page.getAttribute('#lightboxImg', 'src'), null, 'the preview image is cleared on close');
}));

test('the Pictures tab lists saved pictures, opens, removes and opens the folder', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
  const pngBytes = Buffer.from(png, 'base64');
  const calls = [];
  let items = [
    { file: 'ultron-generated-abc.jpg', prompt: 'a red Lamborghini Temerario', source: 'generated', width: 1024, height: 768, bytes: 1234, createdAt: Date.now() - 60000 },
    { file: 'ultron-photo-def.jpg', prompt: '', source: 'search', width: 800, height: 600, bytes: 2222, createdAt: Date.now() - 120000 },
  ];
  const bodyOf = (req) => { try { return req.postDataJSON(); } catch { return null; } };
  await page.route(/\/api\/pictures(\/|\?|$)/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = bodyOf(req);
    calls.push({ method: req.method(), path: url.pathname, body, token: req.headers()['x-ultron-token'] || '' });
    if (url.pathname === '/api/pictures' && req.method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pictures: items }) });
    }
    if (url.pathname.startsWith('/api/pictures/') && req.method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'image/png', body: pngBytes });
    }
    if (url.pathname === '/api/pictures/open') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ opened: true }) });
    if (url.pathname === '/api/pictures/remove') {
      items = items.filter((p) => p.file !== body?.file);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ removed: true }) });
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) });
  });
  await page.route('**/api/open-folder', (route) => {
    const req = route.request();
    calls.push({ method: req.method(), path: '/api/open-folder', body: bodyOf(req), token: req.headers()['x-ultron-token'] || '' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ opened: 'images' }) });
  });
  const waitCall = async (pred) => {
    for (let i = 0; i < 100 && !calls.some(pred); i += 1) await new Promise((r) => setTimeout(r, 50));
    return calls.find(pred);
  };
  await page.click('#tabPictures');
  await page.waitForSelector('#pictureGrid .pic-card');
  await page.waitForFunction(() => {
    const imgs = [...document.querySelectorAll('#pictureGrid .pic-thumb img')];
    return imgs.length === 2 && imgs.every((i) => i.src.startsWith('blob:'));
  });
  const cards = await page.$$eval('#pictureGrid .pic-card', (els) => els.map((el) => ({
    prompt: el.querySelector('.pic-prompt')?.textContent || '',
    promptTitle: el.querySelector('.pic-prompt')?.getAttribute('title') || '',
    meta: el.querySelector('.pic-meta')?.textContent || '',
    ready: el.classList.contains('ready'),
  })));
  assert.equal(cards.length, 2);
  assert.equal(cards[0].prompt, 'a red Lamborghini Temerario');
  assert.match(cards[0].meta, /Generated/);
  assert.equal(cards[0].ready, true);
  assert.equal(cards[1].prompt, 'No prompt saved');
  assert.match(cards[1].meta, /Photo/);
  assert.equal(items.length, 2);
  assert.ok(calls.some((c) => c.method === 'GET' && c.path === '/api/pictures'), 'the gallery asks the core for the list');
  const thumbCalls = calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/pictures/'));
  assert.equal(thumbCalls.length, 2, 'each thumbnail is loaded through the API');
  assert.ok(thumbCalls.every((c) => c.token), 'thumbnail requests carry the launch token');
  // Open sends the file to the core and switches to the Browser panel.
  await page.locator('#pictureGrid .pic-card').first().locator('.pic-open').click();
  const opened = await waitCall((c) => c.path === '/api/pictures/open');
  assert.ok(opened, 'Open calls the core');
  assert.deepEqual(opened.body, { file: 'ultron-generated-abc.jpg' });
  await page.waitForFunction(() => document.querySelector('#tabBrowser').getAttribute('aria-selected') === 'true');
  // Remove asks first, then deletes and reloads the list.
  await page.click('#tabPictures');
  await page.waitForSelector('#pictureGrid .pic-card');
  page.once('dialog', (d) => d.accept());
  await page.locator('#pictureGrid .pic-card[data-file="ultron-photo-def.jpg"] .pic-remove').click();
  const removed = await waitCall((c) => c.path === '/api/pictures/remove');
  assert.ok(removed, 'Remove calls the core');
  assert.deepEqual(removed.body, { file: 'ultron-photo-def.jpg' });
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-card').length === 1);
  assert.match(await page.textContent('#picturesCount'), /1 picture\b/);
  // Removing the last one shows the empty state.
  page.once('dialog', (d) => d.accept());
  await page.locator('#pictureGrid .pic-card').first().locator('.pic-remove').click();
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-card').length === 0);
  await page.waitForFunction(() => !document.querySelector('#picturesEmpty').hidden);
  assert.match(await page.textContent('#picturesCount'), /No pictures yet/);
  await page.click('#picturesFolder');
  const folder = await waitCall((c) => c.path === '/api/open-folder');
  assert.ok(folder, 'Open folder calls the core');
  assert.deepEqual(folder.body, { which: 'images' });
}));

test('a live picture tool card shows its picture when tool_end carries images', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
  await page.evaluate(() => {
    const real = window.fetch;
    window.fetch = (url, o) => (String(url) !== '/api/chat' ? real(url, o) : Promise.resolve(new Response(new ReadableStream({ start(c) {
      window.tell = (e) => c.enqueue(new TextEncoder().encode(`${JSON.stringify(e)}\n`));
      window.endTell = () => c.close();
    } }))));
  });
  await page.fill('#input', 'draw a lambo');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => typeof window.tell === 'function');
  const tell = (e) => page.evaluate((x) => window.tell(x), e);
  await tell({ type: 'chat', chatId: 'live-pic', title: 'Car picture' });
  await tell({ type: 'tool_start', id: 'g1', name: 'mcp__ultron__generate_image', input: { prompt: 'Lamborghini Temerario' }, sub: false });
  await page.waitForSelector('#messages .tool');
  await tell({ type: 'tool_end', id: 'g1', name: 'mcp__ultron__generate_image', isError: false, output: 'Generated a picture.', images: [{ data: png, mimeType: 'image/jpg' }] });
  await page.waitForSelector('#messages .tool .tool-pic');
  const card = await page.$eval('#messages .tool', (el) => ({ open: el.open, ok: el.classList.contains('ok'), src: el.querySelector('.tool-pic')?.getAttribute('src'), pics: el.querySelectorAll('.tool-pic').length }));
  assert.equal(card.open, true);
  assert.equal(card.ok, true);
  assert.equal(card.pics, 1);
  assert.equal(card.src, `data:image/jpeg;base64,${png}`);
  // When the image service is busy, the card says a photo was found instead of generated.
  await tell({ type: 'tool_start', id: 'g2', name: 'mcp__ultron__generate_image', input: { prompt: 'Lamborghini Temerario' }, sub: false });
  await page.waitForFunction(() => document.querySelectorAll('#messages .tool').length >= 2);
  await tell({ type: 'tool_end', id: 'g2', name: 'mcp__ultron__generate_image', isError: false, output: 'The image generator did not answer, so I found a matching photo instead.\nSaved at C:/Users/x/photo.jpg. It is shown in the chat and opened in the browser panel.', images: [{ data: png, mimeType: 'image/jpeg' }] });
  await page.waitForFunction(() => (document.querySelectorAll('#messages .tool .label')[1]?.textContent || '').includes('Found a matching photo'));
  const fallbackLabel = await page.$$eval('#messages .tool .label', (els) => els[1]?.textContent || '');
  assert.match(fallbackLabel, /Found a matching photo/);
  assert.match(fallbackLabel, /Lamborghini Temerario/);
  await tell({ type: 'text', delta: 'Done, sir.' });
  await tell({ type: 'reply', id: 'r-live', changes: 0, brain: { kind: 'local', model: 'test' } });
  await tell({ type: 'done', costUsd: 0, durationMs: 120 });
  await page.evaluate(() => window.endTell());
  await page.waitForFunction(() => !document.querySelector('#composer').classList.contains('busy'));
}));

test('chat search finds words inside messages, marks them, and opens the exact message', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  // Ctrl+Shift+F reaches the search box from anywhere in the chat.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Control+Shift+F');
  await page.waitForFunction(() => document.activeElement?.id === 'chatSearch');
  await page.fill('#chatSearch', 'BEST');
  // Title matches stay instant; message hits arrive from the core after a short wait.
  assert.equal(await page.textContent('#chatSearchCount'), '0/3');
  await page.waitForSelector('#chatList .search-hit');
  const hits = await page.$$eval('#chatList .search-hit', (els) => els.map((el) => ({
    title: el.querySelector('.search-hit-title')?.textContent || '',
    snippet: el.querySelector('.search-hit-snippet')?.textContent || '',
    marks: [...el.querySelectorAll('.search-hit-snippet mark')].map((m) => m.textContent),
  })));
  assert.equal(hits.length, 3, 'the newest three matching messages show first');
  assert.equal(hits[0].title, 'Webcam research · You');
  assert.match(hits[0].snippet, /research the best webcam 3/);
  assert.deepEqual(hits[0].marks, ['best'], 'the matched word is marked');
  assert.equal(await page.textContent('#chatSearchCount'), '1/3', 'one chat matches across titles and messages');
  assert.match(await page.textContent('.search-status'), /first 3 of 4 message matches/);
  // Clicking a hit opens its chat at that exact message and highlights it.
  await page.click('#chatList .search-hit');
  await page.waitForFunction(() => document.getElementById('chatTitle').textContent === 'Webcam research' && document.querySelector('#messages .msg.found'));
  const found = await page.$eval('#messages .msg.found', (el) => ({ idx: el.dataset.idx, text: el.querySelector('.bubble')?.textContent || '' }));
  assert.equal(found.idx, '6');
  assert.match(found.text, /research the best webcam 3/);
  // Clearing the search clears the hits too; Enter reopens the first hit.
  await page.click('#chatSearchClear');
  assert.equal(await page.locator('#chatList .search-hit').count(), 0);
  assert.equal(await page.locator('#chatList .chat-item').count(), 3);
  await page.fill('#chatSearch', 'python');
  await page.waitForSelector('#chatList .search-hit');
  await page.press('#chatSearch', 'Enter');
  await page.waitForFunction(() => document.getElementById('chatTitle').textContent === 'Fix the python script');
  // A query with no match in titles or messages shows the friendly empty state, not a stuck spinner.
  await page.fill('#chatSearch', 'zzz-no-such-words');
  await page.waitForSelector('.chat-empty');
  const empty = await page.textContent('.chat-empty');
  assert.match(empty, /No chats match/);
  assert.equal(await page.textContent('#chatSearchCount'), '0/3');
}));

test('download chat saves the conversation as a Markdown file', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  await page.click('.chat-item:has-text("Launch plan")');
  await page.waitForFunction(() => document.querySelectorAll('#messages .msg').length >= 8);
  assert.equal(await page.isEnabled('#downloadChatBtn'), true);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#downloadChatBtn')]);
  assert.equal(download.suggestedFilename(), 'Launch plan.md');
  const file = await download.path();
  assert.ok(file, 'the Markdown file was saved');
  const md = readFileSync(file, 'utf8');
  assert.match(md, /^# Launch plan/);
  assert.match(md, /plan the launch 0/);
  assert.match(md, /Done, sir\./);
  await page.waitForFunction(() => /Saving Launch plan\.md/.test(document.getElementById('toast').textContent));
  // A new, empty chat cannot be saved until it has messages.
  await page.click('#newChat');
  assert.equal(await page.isDisabled('#downloadChatBtn'), true);
}));

test('pictures can be searched, starred and browsed in the preview with keys, save and open', { skip, timeout: 90000 }, () => withWindow({}, async (page) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64');
  const calls = [];
  const now = Date.now();
  const items = [
    { file: 'car.jpg', prompt: 'a red car', source: 'generated', width: 1024, height: 768, bytes: 1234, createdAt: now - 1000, favorite: true },
    { file: 'bike.png', prompt: 'a blue bike', source: 'search', width: 800, height: 600, bytes: 2222, createdAt: now - 2000, favorite: false },
    { file: 'tree.webp', prompt: 'a green tree', source: 'file', width: 640, height: 480, bytes: 3333, createdAt: now - 3000, favorite: false },
  ];
  const bodyOf = (req) => { try { return req.postDataJSON(); } catch { return null; } };
  const filtered = (url) => {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const terms = q ? q.split(/\s+/) : [];
    const fav = ['1', 'true'].includes((url.searchParams.get('favorite') || '').toLowerCase());
    return items.filter((p) => {
      if (fav && !p.favorite) return false;
      if (!terms.length) return true;
      const hay = `${p.prompt}\n${p.file}\n${p.source}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  };
  await page.route(/\/api\/pictures(\/|\?|$)/, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = bodyOf(req);
    calls.push({ method: req.method(), path: url.pathname, query: url.search, body });
    if (url.pathname === '/api/pictures' && req.method() === 'GET') {
      const list = filtered(url);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ pictures: list, total: list.length }) });
    }
    if (url.pathname === '/api/pictures/favorite' && req.method() === 'POST') {
      const p = items.find((x) => x.file === body?.file);
      if (!p) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'That picture was not found.' }) });
      p.favorite = body.favorite === true;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ file: p.file, favorite: p.favorite }) });
    }
    if (url.pathname === '/api/pictures/open' && req.method() === 'POST') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ opened: true }) });
    if (url.pathname.startsWith('/api/pictures/') && req.method() === 'GET') return route.fulfill({ status: 200, contentType: 'image/png', body: png });
    return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Not found' }) });
  });
  const waitCall = async (pred) => {
    for (let i = 0; i < 120 && !calls.some(pred); i += 1) await new Promise((r) => setTimeout(r, 50));
    return calls.find(pred);
  };
  const cardFiles = () => page.$$eval('#pictureGrid .pic-card', (els) => els.map((el) => el.dataset.file));
  await page.click('#tabPictures');
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-thumb img').length === 3);
  assert.deepEqual(await cardFiles(), ['car.jpg', 'bike.png', 'tree.webp']);
  assert.equal(await page.getAttribute('.pic-card[data-file="car.jpg"] .pic-fav', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('.pic-card[data-file="bike.png"] .pic-fav', 'aria-pressed'), 'false');

  // Favorites filter asks the core for starred pictures only.
  await page.click('#picturesFavFilter');
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-card').length === 1);
  assert.deepEqual(await cardFiles(), ['car.jpg']);
  assert.equal(await page.getAttribute('#picturesFavFilter', 'aria-pressed'), 'true');
  assert.ok(calls.some((c) => c.path === '/api/pictures' && /favorite=1/.test(c.query)));
  assert.equal(await page.textContent('#picturesCount'), '1 picture');
  await page.click('#picturesFavFilter');
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-card').length === 3);

  // Search words with a short wait; Esc clears the box and shows everything again.
  await page.fill('#picturesSearch', 'bike');
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-card').length === 1 && document.querySelector('#pictureGrid .pic-card')?.dataset.file === 'bike.png');
  assert.ok(calls.some((c) => c.path === '/api/pictures' && /q=bike/.test(c.query)));
  await page.fill('#picturesSearch', 'nothing-here');
  await page.waitForFunction(() => !document.querySelector('#picturesEmpty').hidden);
  assert.equal(await page.textContent('#picturesEmpty'), 'No pictures match your search.');
  assert.equal(await page.textContent('#picturesCount'), 'No matching pictures');
  await page.focus('#picturesSearch');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#picturesSearch'), '');
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-card').length === 3);
  await page.waitForFunction(() => document.querySelectorAll('#pictureGrid .pic-thumb img').length === 3);

  // A star on a card turns on at once after the core answers.
  await page.click('.pic-card[data-file="bike.png"] .pic-fav');
  await page.waitForFunction(() => document.querySelector('.pic-card[data-file="bike.png"] .pic-fav')?.getAttribute('aria-pressed') === 'true');
  const starCall = await waitCall((c) => c.path === '/api/pictures/favorite');
  assert.deepEqual(starCall.body, { file: 'bike.png', favorite: true });
  assert.ok(await page.$eval('.pic-card[data-file="bike.png"]', (el) => el.classList.contains('ready')), 'the thumbnail stays loaded after the star redraw');
  assert.match(await page.textContent('#toast'), /Added to favorites/);

  // Open the large preview on the first picture: footer, arrows and position.
  await page.click('.pic-card[data-file="car.jpg"] .pic-thumb');
  await page.waitForFunction(() => {
    const m = document.querySelector('#lightboxModal');
    return m?.open === true && m.classList.contains('gallery') && document.getElementById('lightboxPrompt')?.textContent === 'a red car';
  });
  assert.equal(await page.isVisible('#lightboxBar'), true);
  assert.match(await page.textContent('#lightboxMeta'), /Generated/);
  assert.match(await page.textContent('#lightboxMeta'), /1024×768/);
  assert.match(await page.textContent('#lightboxMeta'), /1 of 3/);
  assert.equal(await page.isVisible('#lightboxPrev'), false);
  assert.equal(await page.isVisible('#lightboxNext'), true);
  assert.equal(await page.getAttribute('#lightboxFav', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('#lightboxPrompt', 'title'), 'a red car', 'the full prompt is in the tooltip');

  // Arrow keys move through the gallery; the ends hide their arrow.
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.getElementById('lightboxPrompt').textContent === 'a blue bike');
  assert.match(await page.textContent('#lightboxMeta'), /Photo · .* · 800×600 · 2 of 3/);
  assert.equal(await page.isVisible('#lightboxPrev'), true);
  assert.equal(await page.isVisible('#lightboxNext'), true);
  await page.click('#lightboxNext');
  await page.waitForFunction(() => document.getElementById('lightboxPrompt').textContent === 'a green tree');
  assert.match(await page.textContent('#lightboxMeta'), /3 of 3/);
  assert.equal(await page.isVisible('#lightboxNext'), false);
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.getElementById('lightboxPrompt').textContent === 'a blue bike');
  assert.equal(await page.getAttribute('#lightboxFav', 'aria-pressed'), 'true', 'bike was starred on its card');

  // The star works from the preview too and the preview stays open.
  await page.click('#lightboxFav');
  await page.waitForFunction(() => document.getElementById('lightboxFav').getAttribute('aria-pressed') === 'false');
  const unstar = await waitCall((c) => c.path === '/api/pictures/favorite' && c.body?.favorite === false);
  assert.deepEqual(unstar.body, { file: 'bike.png', favorite: false });
  assert.equal(await page.evaluate(() => document.getElementById('lightboxModal').open), true);
  assert.equal(await page.getAttribute('.pic-card[data-file="bike.png"] .pic-fav', 'aria-pressed'), 'false');
  await page.click('#lightboxFav');
  await page.waitForFunction(() => document.getElementById('lightboxFav').getAttribute('aria-pressed') === 'true');

  // Save copy downloads the picture with its file name.
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#lightboxSave')]);
  assert.equal(download.suggestedFilename(), 'bike.png');
  assert.ok(await download.path(), 'the picture copy was saved');
  assert.match(await page.textContent('#toast'), /Saving bike\.png/);

  // Open hands it to the browser panel and closes the preview.
  await page.click('#lightboxOpen');
  await page.waitForFunction(() => !document.getElementById('lightboxModal').open && document.getElementById('tabBrowser').getAttribute('aria-selected') === 'true');
  const openCall = await waitCall((c) => c.path === '/api/pictures/open');
  assert.deepEqual(openCall.body, { file: 'bike.png' });
  assert.equal(await page.locator('#lightboxImg').getAttribute('src'), null);
}));

test('the picture preview keeps Esc and shortcuts to itself while a reply is running', { skip, timeout: 60000 }, () => withWindow({}, async (page) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=';
  await page.evaluate(() => {
    const real = window.fetch;
    window.stops = [];
    window.fetch = (url, o) => {
      if (String(url) === '/api/stop') {
        window.stops.push(String(o?.body || ''));
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      if (String(url) !== '/api/chat') return real(url, o);
      return Promise.resolve(new Response(new ReadableStream({ start(c) {
        window.tell = (e) => c.enqueue(new TextEncoder().encode(`${JSON.stringify(e)}\n`));
        window.endTell = () => c.close();
      } })));
    };
  });
  await page.fill('#input', 'draw a lambo');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => typeof window.tell === 'function');
  const tell = (e) => page.evaluate((x) => window.tell(x), e);
  await tell({ type: 'chat', chatId: 'live-pic-modal', title: 'Car picture' });
  await tell({ type: 'tool_start', id: 'g1', name: 'mcp__ultron__generate_image', input: { prompt: 'Lamborghini Temerario' }, sub: false });
  await page.waitForSelector('#messages .tool');
  await tell({ type: 'tool_end', id: 'g1', name: 'mcp__ultron__generate_image', isError: false, output: 'Generated a picture.', images: [{ data: png, mimeType: 'image/jpg' }] });
  await page.waitForSelector('#messages .tool .tool-pic');
  await page.waitForFunction(() => document.querySelector('#composer').classList.contains('busy'));
  await page.click('#messages .tool .tool-pic');
  await page.waitForFunction(() => document.getElementById('lightboxModal').open);
  // Shortcuts must not reach the window behind the preview.
  await page.keyboard.press('Shift+/');
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Control+,');
  assert.equal(await page.evaluate(() => document.getElementById('shortcutsModal').open), false, '? does not open shortcuts help behind the preview');
  assert.equal(await page.evaluate(() => document.getElementById('settingsModal').open), false, 'Ctrl+, does not open settings behind the preview');
  assert.equal(await page.textContent('#chatTitle'), 'Car picture', 'Ctrl+K does not start a new chat behind the preview');
  assert.equal(await page.evaluate(() => document.getElementById('lightboxModal').open), true, 'the preview is still there');
  // Esc closes the preview and lets the reply keep going.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('lightboxModal').open);
  assert.equal(await page.evaluate(() => window.stops.length), 0, 'Esc did not ask the core to stop');
  assert.equal(await page.evaluate(() => document.querySelector('#composer').classList.contains('busy')), true, 'the reply is still running');
  // Finish the reply cleanly.
  await tell({ type: 'text', delta: 'Done, sir.' });
  await tell({ type: 'reply', id: 'r-live-modal', changes: 0, brain: { kind: 'local', model: 'test' } });
  await tell({ type: 'done', costUsd: 0, durationMs: 120 });
  await page.evaluate(() => window.endTell());
  await page.waitForFunction(() => !document.querySelector('#composer').classList.contains('busy'));
}));
