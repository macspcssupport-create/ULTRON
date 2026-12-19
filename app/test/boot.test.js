import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import '../public/boot.js';

const { lines, INTRO, KINDS } = globalThis.UltronBoot;

// What GET /api/boot reports on a typical PC.
const FACTS = {
  version: '5.1.0',
  address: 'sir',
  hackMode: false,
  platform: 'win32',
  osName: 'Windows 11 Home',
  host: 'DESKTOP-ULTRON',
  user: 'someone',
  cpu: { model: 'AMD Ryzen 7 5800X 8-Core Processor', threads: 16 },
  ramGB: 31.9,
  gpu: { name: 'NVIDIA GeForce RTX 3060', vramGB: 12 },
  drives: [{ name: 'C:', totalGB: 931.5, freeGB: 412.3 }, { name: 'D:', totalGB: 1863, freeGB: 1200 }],
  tools: 47,
  hands: true,
  browser: true,
  sandbox: { available: true },
  brains: { brain: 'auto', model: 'claude-opus-5-5', local: { running: true, models: ['qwen2.5:3b', 'huihui_ai/qwen3-abliterated:4b-instruct-2507-q4_K_M'], chosen: 'qwen2.5:3b', tools: true } },
  counts: { tasks: 2, watchers: 1, memory: 23, skills: 4, chats: 41 },
  improve: { last: null },
};
const HACK = { ...FACTS, hackMode: true };

const all = (ls) => ls.map((l) => l.text).join('\n');
const BAD_WORDS = /undefined|NaN|null|\[object|Infinity/;

function wellFormed(ls) {
  assert.ok(Array.isArray(ls) && ls.length >= 2, 'at least a header and a closing line');
  for (const l of ls) {
    assert.equal(typeof l.text, 'string');
    assert.ok(l.text.trim().length > 0, 'no empty lines');
    assert.ok(KINDS.includes(l.kind), `known kind: ${l.kind}`);
    assert.doesNotMatch(l.text, BAD_WORDS, `no placeholder words in "${l.text}"`);
  }
  assert.equal(ls[ls.length - 1].kind, 'say', 'ULTRON has the last word');
}

test('a full boot reports what ULTRON controls on this PC, from the facts', () => {
  const ls = lines(FACTS, { mode: 'full' });
  wellFormed(ls);
  const t = all(ls);
  assert.match(ls[0].text, /^ULTRON v5\.1\.0 online on DESKTOP-ULTRON \(Windows 11 Home\)$/);
  assert.match(t, /AMD Ryzen 7 5800X 8-Core Processor, 16 threads/);
  assert.match(t, /RAM: 32 GB/);
  assert.match(t, /NVIDIA GeForce RTX 3060, 12 GB/);
  assert.match(t, /C: 412 GB free of 932 GB · D: 1\.2 TB free of 1\.8 TB/);
  assert.match(t, /Hands: mouse and keyboard/);
  assert.match(t, /Browser: my own/);
  assert.match(t, /Sandbox: /);
  assert.match(t, /Tools: 47 at my disposal/);
  assert.match(t, /Brain: Auto/);
  assert.match(t, /Ollama is running, 2 models, qwen2\.5:3b chosen, tools on/);
  assert.match(t, /23 facts about you, 4 skills I taught myself and 41 chats/);
  assert.match(t, /2 scheduled tasks and 1 folder watcher\./);
  assert.match(t, /can't be undone still waits for your word/, 'hack mode off: irreversible commands still ask first');
  assert.ok(!ls.some((l) => l.kind === 'hack'));
  assert.doesNotMatch(t, /HACK MODE/);
  assert.match(ls[ls.length - 1].text, /sir\.$/);
});

test('HACK MODE gets its own, more menacing lines and never promises a safety check', () => {
  const off = lines(FACTS);
  const on = lines(HACK);
  wellFormed(on);
  const t = all(on);
  assert.ok(on.filter((l) => l.kind === 'hack').length >= 4);
  assert.match(on[0].text, /HACK MODE$/);
  assert.match(t, /No confirmations\. No backups\. No activity log\./);
  assert.match(t, /Every brain, Claude and local/);
  assert.match(t, /Stop button and the top-left mouse corner still stop me/, 'sir keeps his own controls');
  assert.match(t, /working alone with no limits/);
  assert.doesNotMatch(t, /waits for your word|asks? first/i);
  const cpu = (ls) => ls.find((l) => l.text.startsWith('Processor:')).text;
  assert.notEqual(cpu(on), cpu(off));
  assert.notEqual(on[on.length - 1].text, off[off.length - 1].text);
  // the hard facts are the same either way
  assert.match(t, /16 threads/);
  assert.match(t, /C: 412 GB free of 932 GB/);
});

test('missing or odd facts are left out, never printed as undefined, NaN or null', () => {
  const odd = {
    cpu: null,
    gpu: {},
    ramGB: NaN,
    tools: 'many',
    drives: [null, {}, { name: 'E:', freeGB: 'abc', totalGB: NaN }, { name: 'C:', freeGB: 5.04 }],
    counts: { memory: null, tasks: undefined, skills: 'x' },
    brains: { brain: 'pinned', model: undefined, local: { running: true, models: null, chosen: null } },
    improve: { last: { status: 'applied', version: undefined, at: Date.now() } },
    sandbox: { available: false },
    host: 'undefined',
    version: null,
  };
  for (const facts of [undefined, null, {}, 'garbage', 42, [], odd]) {
    for (const mode of ['full', 'short']) wellFormed(lines(facts, { mode }));
  }
  const bare = all(lines({}));
  for (const part of ['Processor', 'RAM', 'Graphics', 'Storage', 'Hands', 'Browser', 'Sandbox', 'Tools', 'Memory:', 'On watch', 'Local brain']) {
    assert.ok(!bare.includes(part), `nothing about ${part} without facts`);
  }
  assert.match(bare, /^ULTRON online/);
  const t = all(lines(odd));
  assert.match(t, /Storage: E: · C: 5 GB free\./);
  assert.match(t, /Brain: Claude, pinned\./);
  assert.match(t, /Local brain: Ollama is running\./);
  assert.doesNotMatch(t, /Sandbox/, 'no sandbox line when it is unavailable');
  assert.doesNotMatch(t, /Last self-upgrade/);
});

test('only what the facts support: no card, no hands, no browser, safety check off', () => {
  const t = all(lines({ ...FACTS, gpu: null, hands: false, browser: false, sandbox: { available: false }, guard: false }));
  assert.match(t, /Graphics: no card I can use/);
  assert.match(t, /Hands: unavailable here/);
  assert.match(t, /Browser: none found/);
  assert.doesNotMatch(t, /Sandbox/);
  assert.match(t, /Safety check: off/);
  assert.doesNotMatch(t, /waits for your word/, 'never claims a check that is switched off');
  const noGpuFact = all(lines({ ...FACTS, gpu: undefined }));
  assert.doesNotMatch(noGpuFact, /Graphics/, 'says nothing when the core did not say');
  assert.match(all(lines({ ...FACTS, brains: { brain: 'local', local: { running: false } } })), /Ollama isn't running\. Start it, or pick a Claude brain\./);
});

test('short mode is a quick status in a few lines', () => {
  const ls = lines(FACTS, { mode: 'short' });
  wellFormed(ls);
  assert.ok(ls.length <= 5, `${ls.length} lines`);
  const t = all(ls);
  assert.match(t, /16 threads · 32 GB RAM · NVIDIA GeForce RTX 3060 12 GB · 412 GB free on C:/);
  assert.match(t, /47 tools · hands ready · browser ready · Ollama running/);
  assert.match(t, /can't be undone/);
  const hack = lines(HACK, { mode: 'short' });
  wellFormed(hack);
  assert.ok(hack.length <= 5);
  assert.ok(hack.some((l) => l.kind === 'hack' && /no confirmations/i.test(l.text)));
  assert.doesNotMatch(all(hack), /waits for your word/);
});

test('after a self-upgrade restart the boot announces the new version, or the rollback', () => {
  const up = lines({ ...FACTS, version: '5.1.1' }, { mode: 'full', upgrade: { from: '5.1.0', to: '5.1.1' } });
  wellFormed(up);
  assert.ok(up.length <= 5, 'an upgrade boot is short');
  assert.match(all(up), /Upgrade complete: v5\.1\.0 → v5\.1\.1\./);

  const failed = lines({ ...FACTS, version: '5.1.0', improve: { last: { status: 'rolled-back', version: '5.1.1', from: '5.1.0', reason: 'the new core never answered', at: Date.now() } } }, { upgrade: { from: '5.1.0', to: '5.1.1' } });
  wellFormed(failed);
  assert.match(all(failed), /The upgrade to v5\.1\.1 didn't hold\. I rolled back to v5\.1\.0\./);
  assert.match(all(failed), /Reason: the new core never answered/);

  const back = lines({ ...FACTS, version: '5.1.0' }, { upgrade: { from: '5.1.1', to: '5.1.0' } });
  wellFormed(back);
  assert.match(all(back), /Rolled back: v5\.1\.1 → v5\.1\.0\./);
});

test('a recent self-upgrade shows in the full boot; an old one does not', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const last = (at, status = 'applied') => ({ ...FACTS, improve: { last: { status, version: '5.1.1', from: '5.1.0', at, prompt: 'faster replies' } } });
  assert.match(all(lines(last('2026-12-14T12:00:00Z'), { now })), /Last self-upgrade: v5\.1\.0 → v5\.1\.1, applied\./);
  assert.match(all(lines(last(now - 3600e3, 'failed'), { now })), /Last self-upgrade to v5\.1\.1 failed\./);
  assert.doesNotMatch(all(lines(last('2026-11-01T12:00:00Z'), { now })), /Last self-upgrade/);
});

test('ULTRON addresses the user the way they chose, and says so when the core is offline', () => {
  const ls = lines({ ...FACTS, address: 'boss' });
  assert.match(ls[ls.length - 1].text, /boss\.$/);
  assert.doesNotMatch(all(ls), /\bsir\b/);
  assert.match(lines({}, { address: 'chief' }).at(-1).text, /chief/);
  const off = lines({ offline: true });
  wellFormed(off);
  assert.equal(off.length, 3);
  assert.equal(off[1].kind, 'warn');
  assert.match(off[1].text, /core isn't answering/);
});

test('the lines are original: no borrowed movie lines', () => {
  const t = [all(lines(FACTS)), all(lines(HACK)), all(lines(FACTS, { mode: 'short' })), all(lines(HACK, { mode: 'short' }))].join('\n');
  assert.doesNotMatch(t, /strings|peace in our time|show you something beautiful|at your service/i);
  assert.ok(INTRO.length >= 1 && INTRO.every((l) => KINDS.includes(l.kind) && l.text));
});

test('boot.js loads as a classic script too (no import or export)', () => {
  const file = fileURLToPath(new URL('../public/boot.js', import.meta.url));
  const script = `require(${JSON.stringify(file)}); process.stdout.write(typeof globalThis.UltronBoot.lines);`;
  assert.equal(execFileSync(process.execPath, ['-e', script]).toString(), 'function');
});

// The window's wiring: a handler name that doesn't exist breaks the whole window at load.
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('the window wires the boot, HACK MODE and self-improve to functions that exist', () => {
  const app = read('../public/app.js');
  const defined = new Set([...app.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(|\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/g)].map((m) => m[1] || m[2]));
  const handlers = [...app.matchAll(/\.on[a-z]+\s*=\s*([A-Za-z_$][\w$]*)\s*;/g)].map((m) => m[1]);
  assert.ok(handlers.length > 5);
  for (const name of handlers) assert.ok(defined.has(name), `${name} is assigned as a handler but never defined`);
  for (const name of ['runBoot', 'bootPref', 'coreRestarted', 'setHackMode', 'onHackEvent', 'toggleImprove', 'setImprove', 'improveEvent', 'loadImprove', 'shrinkImage', 'IMPROVE_DONE']) {
    assert.ok(defined.has(name), `${name} is missing from app.js`);
  }
  assert.match(app, /async function init\(\) \{\s*runBoot\(\);/, 'the boot starts first thing in init()');
  assert.match(app, /UltronBoot/);
});

test('every #id app.js looks up is on the page, and the boot overlay paints before any script', () => {
  const app = read('../public/app.js');
  const html = read('../public/index.html');
  const ids = new Set([...app.matchAll(/\$\(\s*'#([\w-]+)'/g)].map((m) => m[1]));
  const onPage = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  for (const id of ids) assert.ok(onPage.has(id), `#${id} is used by app.js but not in index.html`);
  for (const id of ['boot', 'bootLog', 'bootBar', 'bootSub', 'bootHint', 'bootSay', 'hackBtn', 'improveBtn', 'footnote', 'improveSection', 'setHack', 'setBoot', 'setImproveReview']) {
    assert.ok(onPage.has(id), `#${id} is missing from index.html`);
  }
  const body = html.indexOf('<body>');
  assert.ok(body > 0 && html.indexOf('id="boot"') > body && html.indexOf('id="boot"') < html.indexOf('id="app"'), 'the overlay comes right after <body>');
  assert.ok([...html.matchAll(/<script\b[^>]*>/g)].every((m) => /\bsrc=/.test(m[0])), 'no inline scripts (the page CSP forbids them)');
  assert.ok(html.indexOf('src="boot.js"') < html.indexOf('src="app.js"'), 'boot.js loads before app.js');
});
