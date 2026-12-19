import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeProbes } from '../src/probes.js';

const GB = 1024 ** 3;
function probes(over = {}) {
  return makeProbes({
    version: '4.0.0',
    platform: 'win32',
    nodeVersion: '22.11.0',
    enginePathFn: () => 'C:\\Ultron\\engine\\claude.exe',
    authStatusFn: async () => ({ engine: true, loggedIn: true, method: 'console', hasApiKey: false }),
    fetchFn: async () => ({ status: 404 }),
    browserExeFn: () => 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    probeBrowserFn: async () => ({ ok: true, version: '131.0.2903.70' }),
    hands: { isRunning: () => true, call: async () => ({ primary: { left: 0, top: 0, width: 2560, height: 1440 } }) },
    sandboxInfo: { available: true },
    notifyFn: () => true,
    autostart: { supported: true, status: async () => 'on' },
    statfsFn: async () => ({ freeBytes: 50 * GB }),
    writableFn: () => true,
    existsFn: () => true,
    paths: { data: 'C:\\Users\\sir\\AppData\\Roaming\\Ultron' },
    workDir: 'C:\\Users\\sir\\Documents\\Ultron Workspace',
    scheduler: { list: () => [] },
    ...over,
  });
}

test('the core reports its version, Node and Windows, and warns on an old Node', async () => {
  assert.deepEqual(await probes().core({ full: false }), { status: 'ok', detail: 'v4.0.0, Node 22.11.0, Windows' });
  const old = await probes({ nodeVersion: '18.19.0' }).core({ full: false });
  assert.equal(old.status, 'warn');
  assert.match(old.fix, /INSTALL ULTRON/);
});

test('a missing engine fails with the reinstall fix', async () => {
  assert.equal((await probes().engine({})).status, 'ok');
  const missing = await probes({ enginePathFn: () => null }).engine({});
  assert.equal(missing.status, 'fail');
  assert.match(missing.fix, /Run INSTALL ULTRON again/);
});

test('sign-in: signed in, API key, or a fix to sign in', async () => {
  assert.deepEqual(await probes().signin({}), { status: 'ok', detail: 'Signed in (console)' });
  const key = await probes({ authStatusFn: async () => ({ loggedIn: false, hasApiKey: true }) }).signin({});
  assert.deepEqual(key, { status: 'ok', detail: 'Using your API key' });
  const none = await probes({ authStatusFn: async () => ({ loggedIn: false, hasApiKey: false }) }).signin({});
  assert.equal(none.status, 'fail');
  assert.equal(none.detail, 'Not signed in');
  assert.equal(none.fix, 'Settings > Sign in');
  assert.equal(none.action, 'signin');
});

test('internet: any answer from Anthropic is fine; no answer fails', async () => {
  let asked;
  const p = probes({ fetchFn: async (url, opts) => { asked = [url, opts.method]; return { status: 404 }; } });
  assert.equal((await p.internet({})).status, 'ok');
  assert.deepEqual(asked, ['https://api.anthropic.com/', 'HEAD']);
  const down = await probes({ fetchFn: async () => { throw new Error('getaddrinfo ENOTFOUND'); } }).internet({});
  assert.equal(down.status, 'fail');
  assert.match(down.detail, /Can't reach Anthropic/);
});

test('the browser: the quick check looks for Edge, the full check opens and closes it', async () => {
  let launched = 0;
  const p = probes({ probeBrowserFn: async () => { launched += 1; return { ok: true, version: '131.0' }; } });
  assert.equal((await p.browser({ full: false })).status, 'ok');
  assert.equal(launched, 0);
  assert.deepEqual(await p.browser({ full: true }), { status: 'ok', detail: 'Opened and closed (131.0)' });
  assert.equal(launched, 1);
  const none = await probes({ browserExeFn: () => null }).browser({ full: false });
  assert.equal(none.status, 'fail');
  assert.match(none.detail, /Microsoft Edge not found/);
});

test('cursor is Windows-only and reports the screen size', async () => {
  assert.deepEqual(await probes().cursor({}), { status: 'ok', detail: '2560x1440 screen' });
  assert.equal((await probes({ platform: 'linux', hands: null }).cursor({})).status, 'info');
  const blocked = await probes({ hands: { isRunning: () => true, call: async () => { throw new Error("Ultron's hands timed out"); } } }).cursor({});
  assert.equal(blocked.status, 'fail');
  assert.match(blocked.fix, /security software/i);
});

test('sandbox: available, or a warning with the reason', async () => {
  assert.equal((await probes().sandbox({})).status, 'ok');
  const no = await probes({ sandboxInfo: { available: false, reason: 'Needs Windows 10/11 Pro, Enterprise or Education.' } }).sandbox({});
  assert.deepEqual(no, { status: 'warn', detail: 'Needs Windows 10/11 Pro, Enterprise or Education.' });
});

test('notifications: only the full check sends a test pop-up', async () => {
  const sent = [];
  const p = probes({ notifyFn: (n) => { sent.push(n); return true; } });
  assert.equal((await p.notifications({ full: false })).status, 'info');
  assert.equal(sent.length, 0);
  assert.equal((await p.notifications({ full: true })).status, 'ok');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'Systems check');
  assert.equal((await probes({ notifyFn: () => false }).notifications({ full: true })).status, 'warn');
});

test('start with Windows: off is a warning with a fix', async () => {
  assert.equal((await probes().autostart({})).status, 'ok');
  const off = await probes({ autostart: { supported: true, status: async () => 'off' } }).autostart({});
  assert.equal(off.status, 'warn');
  assert.equal(off.action, 'autostart');
  assert.match(off.fix, /Start Ultron's core when Windows starts/);
  assert.equal((await probes({ autostart: { supported: false, status: async () => 'off' } }).autostart({})).status, 'info');
});

test('start with Windows set to another copy of Ultron is a warning with the fix', async () => {
  const other = await probes({ autostart: { supported: true, status: async () => 'other' } }).autostart({});
  assert.equal(other.status, 'warn');
  assert.match(other.detail, /another copy/);
  assert.equal(other.action, 'autostart');
});

test('disk space warns under 2 GB and fails under 300 MB', async () => {
  assert.deepEqual(await probes().disk({}), { status: 'ok', detail: '50.0 GB free' });
  assert.equal((await probes({ statfsFn: async () => ({ freeBytes: 1.5 * GB }) }).disk({})).status, 'warn');
  const full = await probes({ statfsFn: async () => ({ freeBytes: 200 * 1024 ** 2 }) }).disk({});
  assert.equal(full.status, 'fail');
  assert.match(full.detail, /200 MB free/);
});

test('folders: the data folder must be writable and the work folder must exist', async () => {
  assert.equal((await probes().folders({})).status, 'ok');
  const ro = await probes({ writableFn: () => false }).folders({});
  assert.equal(ro.status, 'fail');
  assert.match(ro.detail, /data folder/i);
  const gone = await probes({ existsFn: (p) => !p.endsWith('Ultron Workspace') }).folders({});
  assert.equal(gone.status, 'fail');
  assert.match(gone.detail, /work folder/i);
});

test('scheduled tasks: how many and when the next one runs', async () => {
  assert.deepEqual(await probes().scheduler({}), { status: 'info', detail: 'No scheduled tasks' });
  const tasks = [
    { done: false, nextRun: Date.parse('2026-12-15T13:45:00Z') },
    { done: false, nextRun: Date.parse('2026-12-14T21:00:00Z') },
    { done: true, nextRun: null },
  ];
  assert.deepEqual(await probes({ scheduler: { list: () => tasks } }).scheduler({}), { status: 'ok', detail: '2 active, next Mon Dec 14, 4:00 PM ET' });
});

test('the quick check leaves the cursor helper alone until the full check', async () => {
  let calls = 0;
  const hands = { isRunning: () => false, call: async () => { calls += 1; return { primary: { width: 1920, height: 1080 } }; } };
  const quick = await probes({ hands }).cursor({ full: false });
  assert.equal(quick.status, 'info');
  assert.match(quick.detail, /full check/);
  assert.equal(calls, 0, 'no PowerShell helper started at start-up');
  assert.deepEqual(await probes({ hands }).cursor({ full: true }), { status: 'ok', detail: '1920x1080 screen' });
  assert.equal(calls, 1);
});

test("a browser that won't start says so in one line, with the fix for sir", async () => {
  const err = new Error('browserType.launch: Chromium distribution \'msedge\' is not found at C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe\nRun "npx playwright install msedge"');
  const r = await probes({ probeBrowserFn: async () => { throw err; } }).browser({ full: true });
  assert.equal(r.status, 'fail');
  assert.doesNotMatch(r.detail, /npx|\n/);
  assert.match(r.detail, /msedge/);
  assert.equal(r.fix, 'Install or update Microsoft Edge');
});

test('a failing system dependency gives a clear failure and next step, never a crash', async () => {
  const p = probes({
    enginePathFn: () => { throw new Error('bad path'); },
    authStatusFn: async () => { throw new Error('auth store locked'); },
    fetchFn: async () => { throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }); },
    browserExeFn: () => { throw new Error('no ProgramFiles'); },
    notifyFn: () => { throw new Error('toast blocked'); },
    autostart: { supported: true, status: async () => { throw new Error('registry locked'); } },
    statfsFn: async () => { throw new Error('EACCES'); },
    writableFn: () => { throw new Error('EPERM'); },
    scheduler: { list: () => { throw new Error('bad file'); } },
    localStatusFn: async () => { throw new Error('Ollama timeout'); },
  });
  const cases = [
    ['engine', p.engine({}), /bad path/],
    ['signin', p.signin({}), /auth store locked/],
    ['internet', p.internet({}), /timed out/],
    ['browser', p.browser({ full: false }), /no ProgramFiles/],
    ['notifications', p.notifications({ full: true }), /toast blocked/],
    ['autostart', p.autostart({}), /registry locked/],
    ['disk', p.disk({}), /EACCES/],
    ['folders', p.folders({}), /EPERM/],
    ['scheduler', p.scheduler({}), /bad file/],
    ['local', p.local({}), /Ollama timeout/],
  ];
  for (const [name, promise, detail] of cases) {
    const r = await promise;
    const expected = name === 'notifications' ? 'warn' : 'fail';
    assert.equal(r.status, expected, name);
    assert.match(r.detail, detail, name);
    assert.ok(r.fix, `${name} has a next step`);
  }
});

test('probes tolerate missing data and malformed saved tasks', async () => {
  const p = probes({
    sandboxInfo: null,
    scheduler: { list: () => [null, { done: false, nextRun: NaN }, { done: false, nextRun: Infinity }, { done: false, nextRun: 'soon' }] },
    localStatusFn: async () => ({ running: true, models: null, loaded: null, chosen: '' }),
    hands: { isRunning: () => { throw new Error('helper unavailable'); }, call: async () => ({}) },
    probeBrowserFn: async () => ({}),
  });
  const sandbox = await p.sandbox({});
  assert.equal(sandbox.status, 'warn');
  assert.match(sandbox.detail, /Not available/);
  assert.deepEqual(await p.scheduler({}), { status: 'ok', detail: '3 active' }, 'bad next-run times are omitted, not printed as Invalid Date');
  const local = await p.local({});
  assert.equal(local.status, 'info');
  assert.match(local.detail, /0 models/);
  assert.equal((await p.cursor({ full: false })).status, 'info');
  assert.match((await p.cursor({ full: true })).detail, /sent no screen size/);
  assert.equal((await p.browser({ full: true })).detail, 'Opened and closed (unknown version)');
});

test('the local brain row says whether Ollama and the chosen model are ready', async () => {
  const st = (over = {}) => async () => ({ running: true, version: '0.12.6', models: [{ name: 'qwen2.5:7b', sizeGB: 4.4, where: 'gpu' }], loaded: [], chosen: 'qwen2.5:7b', ...over });

  let r = await probes({ localStatusFn: async () => ({ running: false, models: [], loaded: [], chosen: 'qwen2.5:7b' }) }).local({});
  assert.equal(r.status, 'info');
  assert.match(r.detail, /Ollama isn't running \(only needed for the local brain\)/);

  r = await probes({ localStatusFn: st({ chosen: '' }) }).local({});
  assert.equal(r.status, 'info');
  assert.match(r.detail, /1 model/);
  assert.match(r.detail, /Settings > Local brain/);

  r = await probes({ localStatusFn: st() }).local({});
  assert.equal(r.status, 'ok');
  assert.match(r.detail, /qwen2\.5:7b/);
  assert.match(r.detail, /graphics card/);

  r = await probes({ localStatusFn: st({ loaded: [{ name: 'qwen2.5:7b', where: 'cpu' }] }) }).local({});
  assert.equal(r.status, 'ok');
  assert.match(r.detail, /loaded.*processor/);

  r = await probes({ localStatusFn: st({ chosen: 'llama3.1:8b' }) }).local({});
  assert.equal(r.status, 'warn');
  assert.match(r.detail, /llama3\.1:8b isn't installed/);
  assert.match(r.fix, /ollama pull llama3\.1:8b/);

  assert.equal(probes().local, undefined, 'no row unless the local brain is wired in');
});
