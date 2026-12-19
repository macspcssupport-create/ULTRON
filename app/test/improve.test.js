import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SelfImprove, bumpVersion, nextVersion, parseTap, gateTests, unifiedDiff, upgradeBrief, removeTree, UPDATER_LAUNCHER, makeChecks,
} from '../src/improve.js';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

function put(root, rel, text) {
  const file = join(root, ...rel.split('/'));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function tempDir(t, name = 'ultron-improve-') {
  const dir = mkdtempSync(join(tmpdir(), name));
  t.after(() => { try { removeTree(dir); } catch { /* a stopped process may hold a file for a moment */ } });
  return dir;
}

// A small app folder shaped like Ultron's: every place the version is spelled out,
// a packages folder, a .git folder and a test.
function makeApp(root, version = '5.1.0', serverJs = "console.log('ultron');\n") {
  put(root, 'server.js', serverJs);
  put(root, 'src/version.js', `// Ultron's version, in one place.\nexport const VERSION = '${version}';\n`);
  put(root, 'src/a.js', 'export const a = 1;\n');
  put(root, 'public/app.js', '(function () { "use strict"; })();\n');
  put(root, 'test/a.test.js', "import { test } from 'node:test';\ntest('t1', () => {});\n");
  put(root, 'package.json', `${JSON.stringify({ name: 'ultron', version, type: 'module', dependencies: { zod: '^4.0.0' } }, null, 2)}\n`);
  put(root, 'package-lock.json', `${JSON.stringify({
    name: 'ultron', version, lockfileVersion: 3, requires: true,
    packages: { '': { name: 'ultron', version, dependencies: { zod: '^4.0.0' } }, 'node_modules/zod': { version: '4.0.0' } },
  }, null, 2)}\n`);
  put(root, 'plugin/.claude-plugin/plugin.json', `${JSON.stringify({ name: 'ultron', version }, null, 2)}\n`);
  put(root, 'node_modules/zod/index.js', 'export default 1;\n');
  put(root, '.git/HEAD', 'ref: refs/heads/main\n');
}

const result = (tests) => ({
  files: {
    'test/a.test.js': {
      tests,
      errors: Object.fromEntries(Object.entries(tests).filter(([, s]) => s === 'fail').map(([n]) => [n, 'AssertionError: boom'])),
      pass: Object.values(tests).filter((s) => s === 'pass').length,
      fail: Object.values(tests).filter((s) => s === 'fail').length,
    },
  },
});

const isBaseline = (dir) => dir.includes(join('improve', 'baseline'));

function defaultChecks(step, opts) {
  if (step === 'syntax') return { ok: true, errors: [] };
  if (step === 'tests') return result(isBaseline(opts.dir) ? { t1: 'pass', t2: 'pass' } : { t1: 'pass', t2: 'pass' });
  if (step === 'boot') return { ok: true, port: 1 };
  if (step === 'hands') return { ok: true };
  throw new Error(`unexpected check ${step}`);
}

// The editing brain: changes a file in its working folder (the staging copy).
const editBrain = async ({ cwd }) => {
  writeFileSync(join(cwd, 'src', 'a.js'), 'export const a = 2;\nexport const b = 3;\n');
  return { text: 'Changed a, added b.' };
};

function fakeSpawn(calls) {
  return (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = 99999;
    child.unref = () => { child.unrefd = true; };
    calls.push({ cmd, args, opts, child });
    process.nextTick(() => child.emit('spawn'));
    return child;
  };
}

function harness(t, o = {}) {
  const base = tempDir(t);
  const root = join(base, 'ULTRON');
  const appDir = join(root, 'app');
  makeApp(appDir);
  put(root, 'scripts/apply-update.ps1', '# stand-in updater\n');
  const dataDir = join(base, 'data');
  const h = { base, root, appDir, dataDir, events: [], broadcasts: [], spawned: [], checkCalls: [], brainCalls: [], shutdowns: 0 };
  const checks = o.checks || defaultChecks;
  const brain = o.runBrain || editBrain;
  h.make = () => new SelfImprove({
    appDir,
    dataDir,
    version: '5.1.0',
    port: () => 7941,
    runBrain: async (args) => { h.brainCalls.push(args); return brain(args); },
    broadcast: (ev) => h.broadcasts.push(ev),
    log: () => {},
    platform: o.platform || 'win32',
    spawnFn: fakeSpawn(h.spawned),
    runChecksFn: async (step, opts) => { h.checkCalls.push({ step, ...opts }); return checks(step, opts); },
    shutdown: () => { h.shutdowns += 1; },
    pid: 4242,
    startArgs: ['--demo'],
    nodePath: 'C:\\node\\node.exe',
    restartDelayMs: 0,
    idleWaitMs: 50,
    ...(o.now ? { now: o.now } : {}),
  });
  h.si = h.make();
  h.emit = (ev) => h.events.push(ev);
  h.phases = () => h.events.filter((e) => e.type === 'improve').map((e) => (e.step ? `${e.phase}:${e.step}` : e.phase));
  h.staging = (id) => join(dataDir, 'improve', 'jobs', id, 'app');
  return h;
}

// --- pure helpers ------------------------------------------------------------

test('nextVersion adds one to the patch number', () => {
  assert.equal(nextVersion('5.1.0'), '5.1.1');
  assert.equal(nextVersion('5.1.9'), '5.1.10');
  assert.equal(nextVersion(' 6.0.12 '), '6.0.13');
  assert.throws(() => nextVersion('five'), /not a version/);
});

test('bumpVersion sets the version in every place it is spelled out', (t) => {
  const dir = tempDir(t);
  makeApp(dir);
  // CRLF line endings survive the edit.
  writeFileSync(join(dir, 'package.json'), readFileSync(join(dir, 'package.json'), 'utf8').replace(/\n/g, '\r\n'));
  assert.equal(bumpVersion(dir, '5.1.1'), '5.1.1');
  assert.match(readFileSync(join(dir, 'src', 'version.js'), 'utf8'), /export const VERSION = '5\.1\.1';/);
  const pkg = readFileSync(join(dir, 'package.json'), 'utf8');
  assert.equal(JSON.parse(pkg).version, '5.1.1');
  assert.match(pkg, /\r\n/);
  assert.deepEqual(JSON.parse(pkg).dependencies, { zod: '^4.0.0' });
  const lock = json(join(dir, 'package-lock.json'));
  assert.equal(lock.version, '5.1.1');
  assert.equal(lock.packages[''].version, '5.1.1');
  assert.equal(lock.packages['node_modules/zod'].version, '4.0.0', 'package versions are left alone');
  assert.equal(json(join(dir, 'plugin', '.claude-plugin', 'plugin.json')).version, '5.1.1');
  assert.throws(() => bumpVersion(dir, 'latest'), /not a version/);
});

test('parseTap reads nested results, directives and the first error line', () => {
  const tap = [
    'TAP version 13',
    '# Subtest: suite',
    '    # Subtest: inner \\# one',
    '    ok 1 - inner \\# one',
    '    # Subtest: inner two',
    '    not ok 2 - inner two',
    '      ---',
    '      error: |-',
    '        Expected values to be strictly equal',
    '      ...',
    '    1..2',
    'not ok 1 - suite',
    '# Subtest: skipped one',
    'ok 2 - skipped one # SKIP not on this OS',
    '# tests 3',
    '# pass 1',
    '# fail 1',
  ].join('\n');
  const r = parseTap(tap);
  assert.equal(r.tests['suite > inner # one'], 'pass');
  assert.equal(r.tests['suite > inner two'], 'fail');
  assert.equal(r.tests.suite, 'fail');
  assert.equal(r.tests['skipped one'], 'skip');
  assert.equal(r.errors['suite > inner two'], 'Expected values to be strictly equal');
  assert.deepEqual(r.summary, { tests: 3, pass: 1, fail: 1 });
});

test('gateTests tolerates what already failed and catches what broke, went missing or newly fails', () => {
  const base = result({ t1: 'pass', t2: 'fail', t3: 'pass' });
  const ok = gateTests(base, result({ t1: 'pass', t2: 'fail', t3: 'pass', t4: 'pass' }));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.baselineFailures, ['test/a.test.js > t2']);
  const broke = gateTests(base, result({ t1: 'fail', t2: 'fail', t3: 'pass' }));
  assert.equal(broke.ok, false);
  assert.deepEqual(broke.broke, ['test/a.test.js > t1']);
  const missing = gateTests(base, result({ t1: 'pass', t2: 'fail' }));
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ['test/a.test.js > t3']);
  const fresh = gateTests(base, result({ t1: 'pass', t2: 'fail', t3: 'pass', t5: 'fail' }));
  assert.equal(fresh.ok, false);
  assert.deepEqual(fresh.newFails, ['test/a.test.js > t5']);
});

test('unifiedDiff counts added and removed lines', () => {
  const d = unifiedDiff('src/a.js', 'one\ntwo\nthree\n', 'one\n2\nthree\nfour\n');
  assert.equal(d.added, 2);
  assert.equal(d.removed, 1);
  assert.match(d.text, /^--- a\/src\/a\.js\n\+\+\+ b\/src\/a\.js\n@@ /);
  assert.match(d.text, /\n-two\n\+2\n/);
  assert.equal(unifiedDiff('x', 'same\n', 'same\n').text, '');
  assert.match(unifiedDiff('new.js', null, 'x\n').text, /^--- \/dev\/null/);
});

test('upgradeBrief carries the request, the versions and the rules', () => {
  const brief = upgradeBrief({ request: 'Add a clock', version: '5.1.0', next: '5.1.1', address: 'boss' });
  assert.match(brief, /Request: Add a clock/);
  assert.match(brief, /v5\.1\.0/);
  assert.match(brief, /Ultron sets v5\.1\.1/);
  assert.match(brief, /boss/);
  assert.match(brief, /no new or changed dependencies/i);
});

// --- the flow ----------------------------------------------------------------

test('review mode: staging copy, brain edits it, checks run, the upgrade waits at ready', async (t) => {
  const h = harness(t);
  let seenCwd = null;
  const job = await h.si.run({
    prompt: 'Make a equal 2',
    review: true,
    emit: h.emit,
    chat: { id: 'c1' },
  });
  assert.equal(job.status, 'ready', job.reason);
  assert.equal(job.version, '5.1.1');
  assert.equal(job.from, '5.1.0');
  assert.equal(job.chatId, 'c1');
  assert.deepEqual(h.phases(), ['staging', 'editing', 'checking:syntax', 'checking:tests', 'checking:boot', 'checked', 'ready']);
  assert.deepEqual(h.broadcasts.map((e) => e.phase), h.events.map((e) => e.phase), 'every window hears the same events');
  assert.ok(h.events.every((e) => e.id === job.id));

  // The brain worked in the staging copy, told what to do.
  const [call] = h.brainCalls;
  seenCwd = call.cwd;
  assert.equal(resolve(seenCwd), resolve(h.staging(job.id)));
  assert.match(call.prompt, /Make a equal 2/);
  assert.equal(call.emit, h.emit);
  assert.equal(call.chat.id, 'c1');

  // Staging: no .git, node_modules is a link to the live one, version bumped everywhere.
  const app = h.staging(job.id);
  assert.equal(existsSync(join(app, '.git')), false);
  assert.ok(lstatSync(join(app, 'node_modules')).isSymbolicLink(), 'node_modules is a link');
  assert.equal(realpathSync(join(app, 'node_modules')), realpathSync(join(h.appDir, 'node_modules')));
  assert.match(readFileSync(join(app, 'src', 'version.js'), 'utf8'), /'5\.1\.1'/);
  assert.equal(json(join(app, 'package.json')).version, '5.1.1');
  assert.equal(json(join(app, 'package-lock.json')).packages[''].version, '5.1.1');
  assert.equal(json(join(app, 'plugin', '.claude-plugin', 'plugin.json')).version, '5.1.1');
  // The live app is untouched.
  assert.equal(json(join(h.appDir, 'package.json')).version, '5.1.0');
  assert.equal(readFileSync(join(h.appDir, 'src', 'a.js'), 'utf8'), 'export const a = 1;\n');

  // The checks ran on the staging copy; the baseline on its own copy.
  const syntax = h.checkCalls.find((c) => c.step === 'syntax');
  assert.equal(resolve(syntax.dir), resolve(app));
  assert.ok(syntax.changed.includes('src/a.js'));
  assert.ok(syntax.changed.includes('package.json'));
  assert.equal(h.checkCalls.filter((c) => c.step === 'tests' && isBaseline(c.dir)).length, 1);
  assert.equal(h.checkCalls.find((c) => c.step === 'boot').version, '5.1.1');
  assert.ok(existsSync(join(h.dataDir, 'improve', 'baseline-5.1.0.json')));

  const checked = h.events.find((e) => e.phase === 'checked');
  assert.equal(checked.ok, true);
  assert.equal(checked.tests.pass, 2);
  const a = checked.files.find((f) => f.path === 'src/a.js');
  assert.deepEqual([a.added, a.removed], [2, 1]);
  assert.deepEqual(checked.testsChanged, []);

  // Nothing was swapped.
  assert.equal(h.spawned.length, 0);
  assert.equal(h.shutdowns, 0);
  const list = h.si.list();
  assert.equal(list.jobs[0].id, job.id);
  assert.equal(list.jobs[0].status, 'ready');
  const diff = await h.si.diff(job.id);
  assert.match(diff.text, /\+export const b = 3;/);
  assert.match(diff.text, /package\.json/);
});

test('the baseline is measured once per version', async (t) => {
  const h = harness(t);
  const first = await h.si.run({ prompt: 'one', review: true });
  assert.equal(first.status, 'ready');
  h.si.discard(first.id);
  const second = await h.si.run({ prompt: 'two', review: true });
  assert.equal(second.status, 'ready');
  assert.equal(h.checkCalls.filter((c) => c.step === 'tests' && isBaseline(c.dir)).length, 1);
  assert.equal(h.checkCalls.filter((c) => c.step === 'tests' && !isBaseline(c.dir)).length, 2);
});

test('baseline retries a flaky failure once and rebuilds a malformed cache', async (t) => {
  let baselineRuns = 0;
  const h = harness(t, {
    checks: (step, o) => {
      if (step !== 'tests') return defaultChecks(step, o);
      if (!isBaseline(o.dir)) return result({ t1: 'pass', t2: 'pass' });
      baselineRuns += 1;
      return result(baselineRuns === 1 ? { t1: 'pass', t2: 'fail' } : { t1: 'pass', t2: 'pass' });
    },
  });
  put(h.dataDir, 'improve/baseline-5.1.0.json', JSON.stringify({ version: '5.1.0', files: [] }));
  const job = await h.si.run({ prompt: 'x', review: true });
  assert.equal(job.status, 'ready', job.reason);
  assert.equal(baselineRuns, 2, 'the failing baseline file is retried');
  const base = json(join(h.dataDir, 'improve', 'baseline-5.1.0.json'));
  assert.equal(base.files['test/a.test.js'].tests.t2, 'pass');
  assert.equal(base.fail, 0);
});

test('a staged run that missed tests gets one retry and can still pass', async (t) => {
  let stagedRuns = 0;
  const h = harness(t, {
    checks: (step, o) => {
      if (step !== 'tests') return defaultChecks(step, o);
      if (isBaseline(o.dir)) return result({ t1: 'pass', t2: 'pass' });
      stagedRuns += 1;
      return result(stagedRuns === 1 ? { t1: 'pass' } : { t1: 'pass', t2: 'pass' });
    },
  });
  const job = await h.si.run({ prompt: 'x', review: true });
  assert.equal(job.status, 'ready', job.reason);
  assert.equal(stagedRuns, 2);
  const staged = h.checkCalls.filter((c) => c.step === 'tests' && !isBaseline(c.dir));
  assert.deepEqual(staged.map((c) => c.files), [undefined, ['test/a.test.js']]);
});

test('a Stop pressed after the checks never swaps the upgrade in', async (t) => {
  const h = harness(t);
  const ac = new AbortController();
  const job = await h.si.run({
    prompt: 'x',
    signal: ac.signal,
    emit: (ev) => { h.events.push(ev); if (ev.phase === 'checked') ac.abort(); },
  });
  assert.equal(job.status, 'failed');
  assert.match(job.reason, /Stopped/);
  assert.equal(h.spawned.length, 0);
  assert.equal(h.shutdowns, 0);
});

test('apply refuses a staging copy that changed after the checks', async (t) => {
  const h = harness(t);
  const job = await h.si.run({ prompt: 'x', review: true });
  assert.equal(job.status, 'ready');
  const pkgFile = join(h.staging(job.id), 'package.json');
  writeFileSync(pkgFile, `${JSON.stringify({ ...json(pkgFile), version: '9.9.9' }, null, 2)}\n`);
  await assert.rejects(h.si.apply(job.id), (e) => e.status === 409 && /changed after the check/.test(e.message));
  assert.equal(h.si.list().jobs[0].status, 'failed');
  assert.equal(h.spawned.length, 0);
});

test('an in-flight job with a bad timestamp is cleaned up, and duplicate ids load once', (t) => {
  const h = harness(t);
  const job = {
    id: 'job-bad', kind: 'upgrade', prompt: 'x', status: 'applying', from: '5.1.0', version: '5.1.1',
    updatedAt: 'not-a-date', createdAt: '2026-12-15T10:00:00.000Z', files: [], testsChanged: [], tests: null, reason: null, backup: null, review: false,
  };
  put(h.dataDir, 'improve/jobs.json', JSON.stringify({ jobs: [job, { ...job, status: 'ready' }] }));
  const fresh = h.make();
  const jobs = fresh.list().jobs;
  assert.equal(jobs.length, 1, 'duplicate job ids are kept once');
  assert.equal(jobs[0].status, 'failed');
  assert.match(jobs[0].reason, /never reported back/);
});

test('a failed check lists the errors of up to two failing tests', async (t) => {
  const h = harness(t, {
    checks: (step, o) => {
      if (step !== 'tests') return defaultChecks(step, o);
      return isBaseline(o.dir) ? result({ t1: 'pass', t2: 'pass', t3: 'pass' }) : result({ t1: 'fail', t2: 'fail', t3: 'pass' });
    },
  });
  const job = await h.si.run({ prompt: 'x' });
  assert.equal(job.status, 'failed');
  assert.match(job.reason, /test\/a\.test\.js > t1 \(AssertionError: boom\); test\/a\.test\.js > t2 \(AssertionError: boom\)\.$/);
});

test('syntax checks cache unchanged files but catch a later edit', async (t) => {
  const dir = tempDir(t);
  makeApp(dir);
  const checks = makeChecks({ nodePath: process.execPath, platform: 'linux' });
  assert.deepEqual(await checks('syntax', { dir, changed: [] }), { ok: true, errors: [] });
  writeFileSync(join(dir, 'src', 'a.js'), 'export const = ;\n');
  const bad = await checks('syntax', { dir, changed: ['src/a.js'] });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.some((e) => e.file === 'src/a.js'), true);
  writeFileSync(join(dir, 'src', 'a.js'), 'export const a = 1;\n');
  assert.deepEqual(await checks('syntax', { dir, changed: ['src/a.js'] }), { ok: true, errors: [] });
});

test('auto mode applies: backup, plan, updater spawned detached, then shutdown', async (t) => {
  const h = harness(t);
  const job = await h.si.run({ prompt: 'Make a equal 2', emit: h.emit });
  assert.equal(job.status, 'restarting', job.reason);
  assert.deepEqual(h.phases(), ['staging', 'editing', 'checking:syntax', 'checking:tests', 'checking:boot', 'checked', 'applying', 'restarting']);
  const restarting = h.events.at(-1);
  assert.deepEqual([restarting.version, restarting.port], ['5.1.1', 7941]);

  const plan = json(join(h.dataDir, 'improve', 'plan.json'));
  assert.equal(plan.id, job.id);
  assert.equal(plan.kind, 'upgrade');
  assert.equal(resolve(plan.source), resolve(h.staging(job.id)));
  assert.equal(resolve(plan.target), resolve(h.appDir));
  assert.equal(plan.node, 'C:\\node\\node.exe');
  assert.deepEqual(plan.startArgs, ['--demo']);
  assert.equal(plan.port, 7941);
  assert.equal(plan.corePid, 4242);
  assert.equal(plan.version, '5.1.1');
  assert.equal(plan.from, '5.1.0');
  assert.equal(plan.prompt, 'Make a equal 2');
  assert.equal(resolve(plan.dataDir), resolve(h.dataDir));
  assert.equal(resolve(plan.last), resolve(h.dataDir, 'improve', 'last.json'));
  assert.equal(resolve(plan.log), resolve(h.dataDir, 'improve', 'update.log'));
  assert.equal(resolve(plan.lock), resolve(h.dataDir, 'improve', 'update.lock'));
  assert.equal(typeof plan.atMs, 'number');
  assert.equal(new Date(plan.at).getTime(), plan.atMs);

  // The backup is the running version, without packages or .git.
  assert.ok(existsSync(join(plan.backup, 'server.js')));
  assert.equal(json(join(plan.backup, 'package.json')).version, '5.1.0');
  assert.equal(existsSync(join(plan.backup, 'node_modules')), false);
  assert.equal(existsSync(join(plan.backup, '.git')), false);
  assert.equal(readFileSync(join(plan.backup, 'src', 'a.js'), 'utf8'), 'export const a = 1;\n');
  const backups = h.si.backups();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].version, '5.1.0');
  assert.equal(backups[0].before, '5.1.1');
  assert.equal(job.backup, backups[0].name);

  // The updater, exactly as the contract says.
  assert.equal(h.spawned.length, 1);
  const [sp] = h.spawned;
  // Through the detached node launcher (powershell.exe started detached never runs).
  assert.equal(sp.cmd, 'C:\\node\\node.exe');
  assert.deepEqual(sp.args, ['-e', UPDATER_LAUNCHER, 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', join(h.root, 'scripts', 'apply-update.ps1'), '-Plan', join(h.dataDir, 'improve', 'plan.json')]);
  assert.equal(sp.opts.detached, true);
  assert.equal(sp.opts.stdio, 'ignore');
  assert.ok(sp.child.unrefd);

  await sleep(30);
  assert.equal(h.shutdowns, 1);

  // While it is going down, nothing else starts.
  await assert.rejects(h.si.run({ prompt: 'again' }), (e) => e.status === 409);

  // The updater's report is matched with the job.
  writeFileSync(join(h.dataDir, 'improve', 'last.json'), JSON.stringify({ id: job.id, kind: 'upgrade', status: 'applied', version: '5.1.1', from: '5.1.0', at: new Date().toISOString(), prompt: 'Make a equal 2', reason: null, seen: false }));
  const list = h.si.list();
  assert.equal(list.jobs[0].status, 'applied');
  assert.equal(list.last.status, 'applied');
});

test('a ready upgrade is applied with apply(id); a failed one cannot be', async (t) => {
  const h = harness(t);
  const job = await h.si.run({ prompt: 'x', review: true });
  await assert.rejects(h.si.apply('nope'), (e) => e.status === 404);
  const applied = await h.si.apply(job.id);
  assert.equal(applied.status, 'restarting');
  assert.equal(h.spawned.length, 1);

  const h2 = harness(t, { runBrain: async () => ({ text: 'no edits' }) });
  const failed = await h2.si.run({ prompt: 'x', review: true });
  assert.equal(failed.status, 'failed');
  await assert.rejects(h2.si.apply(failed.id), (e) => e.status === 409);
});

test('dependency changes are refused', async (t) => {
  const h = harness(t, {
    runBrain: async ({ cwd }) => {
      const pkg = json(join(cwd, 'package.json'));
      pkg.dependencies['left-pad'] = '^1.0.0';
      writeFileSync(join(cwd, 'package.json'), JSON.stringify(pkg, null, 2));
      return { text: 'added left-pad' };
    },
  });
  const job = await h.si.run({ prompt: 'use left-pad', emit: h.emit });
  assert.equal(job.status, 'failed');
  assert.match(job.reason, /packages/);
  assert.deepEqual(h.phases(), ['staging', 'editing', 'failed']);
  assert.equal(h.checkCalls.length, 0);
  assert.equal(h.spawned.length, 0);

  const h2 = harness(t, {
    runBrain: async ({ cwd }) => {
      const lock = json(join(cwd, 'package-lock.json'));
      lock.packages['node_modules/zod'].version = '4.1.0';
      writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify(lock, null, 2));
      return {};
    },
  });
  const job2 = await h2.si.run({ prompt: 'bump zod' });
  assert.equal(job2.status, 'failed');
  assert.match(job2.reason, /package-lock\.json/);
});

test('failures: brain error, nothing changed, stopped', async (t) => {
  const h = harness(t, { runBrain: async () => ({ error: 'rate limited' }) });
  const a = await h.si.run({ prompt: 'x', emit: h.emit });
  assert.equal(a.status, 'failed');
  assert.match(a.reason, /rate limited/);
  assert.deepEqual(h.events.at(-1), { type: 'improve', id: a.id, phase: 'failed', reason: a.reason });

  const h2 = harness(t, { runBrain: async () => { throw new Error('brain crashed'); } });
  const b = await h2.si.run({ prompt: 'x' });
  assert.equal(b.status, 'failed');
  assert.match(b.reason, /brain crashed/);

  const h3 = harness(t, { runBrain: async () => ({ text: 'looked around' }) });
  const c = await h3.si.run({ prompt: 'x' });
  assert.equal(c.status, 'failed');
  assert.match(c.reason, /Nothing in my files changed/);

  const ac = new AbortController();
  const h4 = harness(t, { runBrain: async (args) => { await editBrain(args); ac.abort(); return {}; } });
  const d = await h4.si.run({ prompt: 'x', signal: ac.signal });
  assert.equal(d.status, 'failed');
  assert.match(d.reason, /Stopped/);

  await assert.rejects(h.si.run({ prompt: '  ' }), (e) => e.status === 400);
});

test('failed checks stop the upgrade: syntax, tests against the baseline, boot', async (t) => {
  const syntax = harness(t, { checks: (step, o) => (step === 'syntax' ? { ok: false, errors: [{ file: 'src/a.js', message: 'SyntaxError: Unexpected token (line 2)' }] } : defaultChecks(step, o)) });
  const s = await syntax.si.run({ prompt: 'x', emit: syntax.emit });
  assert.equal(s.status, 'failed');
  assert.equal(s.reason, 'Syntax error in src/a.js: SyntaxError: Unexpected token (line 2)');
  assert.deepEqual(syntax.phases(), ['staging', 'editing', 'checking:syntax', 'checked', 'failed']);
  assert.equal(syntax.events.find((e) => e.phase === 'checked').ok, false);
  assert.equal(syntax.checkCalls.some((c) => c.step === 'tests'), false);

  // A test that passes on the running version fails in the new one (even on the retry).
  const broke = harness(t, { checks: (step, o) => (step === 'tests' ? result(isBaseline(o.dir) ? { t1: 'pass', t2: 'fail' } : { t1: 'fail', t2: 'fail' }) : defaultChecks(step, o)) });
  const b = await broke.si.run({ prompt: 'x', emit: broke.emit });
  assert.equal(b.status, 'failed');
  assert.match(b.reason, /1 test that passes on v5\.1\.0 fails now: test\/a\.test\.js > t1 \(AssertionError: boom\)/);
  const retry = broke.checkCalls.filter((c) => c.step === 'tests' && !isBaseline(c.dir));
  assert.equal(retry.length, 2, 'the failing file gets one more run');
  assert.deepEqual(retry[1].files, ['test/a.test.js']);
  const checked = broke.events.find((e) => e.phase === 'checked');
  assert.deepEqual(checked.tests.failures, ['test/a.test.js > t1']);
  assert.deepEqual(checked.tests.baselineFailures, ['test/a.test.js > t2']);
  assert.equal(broke.checkCalls.some((c) => c.step === 'boot'), false);
  assert.equal(broke.spawned.length, 0);

  // A flaky failure that passes on the retry is fine; a failure the baseline has is tolerated.
  let runs = 0;
  const flaky = harness(t, {
    checks: (step, o) => {
      if (step !== 'tests') return defaultChecks(step, o);
      if (isBaseline(o.dir)) return result({ t1: 'pass', t2: 'fail' });
      runs += 1;
      return result({ t1: runs === 1 ? 'fail' : 'pass', t2: 'fail' });
    },
  });
  const f = await flaky.si.run({ prompt: 'x', review: true });
  assert.equal(f.status, 'ready', f.reason);
  assert.deepEqual(f.tests.baselineFailures, ['test/a.test.js > t2']);

  const missing = harness(t, { checks: (step, o) => (step === 'tests' ? result(isBaseline(o.dir) ? { t1: 'pass', t2: 'pass' } : { t1: 'pass' }) : defaultChecks(step, o)) });
  const m = await missing.si.run({ prompt: 'x' });
  assert.equal(m.status, 'failed');
  assert.match(m.reason, /didn't run: test\/a\.test\.js > t2/);

  const boot = harness(t, { checks: (step, o) => (step === 'boot' ? { ok: false, reason: 'it stopped right away (exit code 1)' } : defaultChecks(step, o)) });
  const bt = await boot.si.run({ prompt: 'x', emit: boot.emit });
  assert.equal(bt.status, 'failed');
  assert.match(bt.reason, /didn't boot: it stopped right away/);
  assert.deepEqual(boot.phases(), ['staging', 'editing', 'checking:syntax', 'checking:tests', 'checking:boot', 'checked', 'failed']);
});

test('a changed hands helper gets its own check on Windows', async (t) => {
  const brain = async ({ cwd }) => { put(cwd, 'scripts/hands.ps1', '# new hands\n'); return {}; };
  const h = harness(t, { runBrain: brain });
  const job = await h.si.run({ prompt: 'x', review: true, emit: h.emit });
  assert.equal(job.status, 'ready');
  assert.ok(h.phases().includes('checking:hands'));

  const bad = harness(t, { runBrain: brain, checks: (step, o) => (step === 'hands' ? { ok: false, reason: 'no answer within 45 s' } : defaultChecks(step, o)) });
  const b = await bad.si.run({ prompt: 'x' });
  assert.equal(b.status, 'failed');
  assert.match(b.reason, /hands helper didn't work/);

  const linux = harness(t, { runBrain: brain, platform: 'linux' });
  const l = await linux.si.run({ prompt: 'x', review: true, emit: linux.emit });
  assert.equal(l.status, 'ready');
  assert.equal(linux.phases().includes('checking:hands'), false);
});

test('discard throws a ready upgrade and its files away', async (t) => {
  const h = harness(t);
  const job = await h.si.run({ prompt: 'x', review: true, emit: h.emit });
  assert.ok(existsSync(h.staging(job.id)));
  const out = h.si.discard(job.id);
  assert.equal(out.status, 'discarded');
  assert.equal(existsSync(join(h.dataDir, 'improve', 'jobs', job.id)), false);
  assert.ok(existsSync(join(h.appDir, 'node_modules', 'zod', 'index.js')), 'the live node_modules survives the staging cleanup');
  assert.equal(h.broadcasts.at(-1).phase, 'discarded');
  assert.equal(h.si.list().jobs[0].status, 'discarded');
  assert.throws(() => h.si.discard('nope'), (e) => e.status === 404);
  await assert.rejects(h.si.apply(job.id), (e) => e.status === 409);
});

test('apply needs Windows: elsewhere it fails with a clear error', async (t) => {
  const h = harness(t, { platform: 'linux' });
  const ready = await h.si.run({ prompt: 'x', review: true });
  assert.equal(ready.status, 'ready');
  await assert.rejects(h.si.apply(ready.id), (e) => e.status === 400 && /only works on Windows/.test(e.message));
  assert.equal(h.si.list().jobs[0].status, 'ready', 'still there to apply on Windows');

  const auto = await h.si.run({ prompt: 'y' });
  assert.equal(auto.status, 'failed');
  assert.match(auto.reason, /only works on Windows/);
  assert.equal(h.spawned.length, 0);
  assert.equal(h.shutdowns, 0);
});

test('apply refuses while an updater holds a fresh lock, or when the updater is missing', async (t) => {
  const h = harness(t);
  const job = await h.si.run({ prompt: 'x', review: true });
  put(h.dataDir, 'improve/update.lock', '{"pid":1}');
  await assert.rejects(h.si.apply(job.id), (e) => e.status === 409 && /still finishing/.test(e.message));
  removeTree(join(h.dataDir, 'improve', 'update.lock'));
  removeTree(join(h.root, 'scripts'));
  await assert.rejects(h.si.apply(job.id), (e) => e.status === 500 && /apply-update\.ps1/.test(e.message));
  assert.equal(h.spawned.length, 0);
});

test('lastResult reads the updater report (byte-order mark or not); markSeen marks it', (t) => {
  const h = harness(t);
  assert.equal(h.si.lastResult(), null);
  assert.equal(h.si.markSeen(), null);
  const report = { id: 'j1', kind: 'upgrade', status: 'rolled-back', version: '5.1.1', from: '5.1.0', at: '2026-12-15T10:00:00.000Z', prompt: 'make it \u00e9', reason: 'v5.1.1 did not answer within 60 s', seen: false };
  put(h.dataDir, 'improve/last.json', `\ufeff${JSON.stringify(report)}`);
  assert.deepEqual(h.si.lastResult(), report);
  const seen = h.si.markSeen();
  assert.equal(seen.seen, true);
  assert.equal(json(join(h.dataDir, 'improve', 'last.json')).seen, true);
  assert.equal(h.si.list().last.seen, true);
});

test('backups and rollback: a saved version is swapped back in the same way', async (t) => {
  let tick = Date.parse('2026-12-15T10:00:00Z');
  const h = harness(t, { now: () => new Date((tick += 1000)) });
  const saved = join(h.dataDir, 'improve', 'backups', '5.0.9-20261201-120000');
  makeApp(join(saved, 'app'), '5.0.9');
  removeTree(join(saved, 'app', 'node_modules'));
  writeFileSync(join(saved, 'meta.json'), JSON.stringify({ version: '5.0.9', at: '2026-12-01T12:00:00.000Z', before: '5.1.0' }));
  put(h.dataDir, 'improve/backups/not-a-backup/app/server.js', '');
  assert.deepEqual(h.si.backups(), [{ name: '5.0.9-20261201-120000', version: '5.0.9', at: '2026-12-01T12:00:00.000Z', before: '5.1.0' }]);

  await assert.rejects(h.si.rollback('../../etc'), (e) => e.status === 400);
  await assert.rejects(h.si.rollback('5.0.8-20261101-120000'), (e) => e.status === 404);

  const job = await h.si.rollback('5.0.9-20261201-120000');
  assert.equal(job.kind, 'rollback');
  assert.equal(job.status, 'restarting');
  const plan = json(join(h.dataDir, 'improve', 'plan.json'));
  assert.equal(plan.kind, 'rollback');
  assert.equal(resolve(plan.source), resolve(saved, 'app'));
  assert.equal(plan.version, '5.0.9');
  assert.equal(plan.from, '5.1.0');
  assert.equal(h.spawned.length, 1);
  // The running version was saved too, before the swap.
  const names = h.si.backups().map((b) => b.version);
  assert.deepEqual(names.sort(), ['5.0.9', '5.1.0']);
  await sleep(30);
  assert.equal(h.shutdowns, 1);
});

test('only five backups are kept (the one being rolled back to stays)', async (t) => {
  let tick = Date.parse('2026-12-15T10:00:00Z');
  const h = harness(t, { now: () => new Date((tick += 1000)) });
  for (let i = 1; i <= 6; i += 1) {
    const name = `5.0.${i}-2026110${i}-120000`;
    put(h.dataDir, `improve/backups/${name}/app/server.js`, '');
    put(h.dataDir, `improve/backups/${name}/app/package.json`, JSON.stringify({ version: `5.0.${i}` }));
  }
  await h.si.rollback('5.0.1-20261101-120000');
  const kept = readdirSync(join(h.dataDir, 'improve', 'backups')).sort();
  assert.equal(kept.length, 6, 'five newest plus the rollback target');
  assert.ok(kept.includes('5.0.1-20261101-120000'));
  assert.equal(kept.includes('5.0.2-20261102-120000'), false);
});

test('a restart cuts off a build: the job is failed at the next start', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const h = harness(t, { runBrain: async (args) => { await editBrain(args); await gate; return {}; } });
  const running = h.si.run({ prompt: 'x', review: true });
  await sleep(50);
  assert.equal(h.si.list().busy, true);
  assert.equal(h.si.list().jobs[0].status, 'editing');
  await assert.rejects(h.si.run({ prompt: 'y' }), (e) => e.status === 409);
  assert.throws(() => h.si.discard(h.si.list().jobs[0].id), (e) => e.status === 409);
  const fresh = h.make(); // what a restarted core sees
  assert.equal(fresh.list().jobs[0].status, 'failed');
  assert.match(fresh.list().jobs[0].reason, /restarted/);
  release();
  await running;
});

// --- the real updater script (Windows) -------------------------------------

const SCRIPT = fileURLToPath(new URL('../../scripts/apply-update.ps1', import.meta.url));
// The updater lives next to the app folder, not in it. A self-improve check runs the suite
// in a staging copy of the app alone, where these tests have nothing to run.
const UPDATER_SKIP = process.platform !== 'win32' ? 'Windows only' : !existsSync(SCRIPT) ? 'scripts/apply-update.ps1 is not beside this copy of the app' : false;

// A stand-in core: answers /api/ping with its package.json version on ULTRON_PORT and
// records its pid, arguments and data folder; GET /quit stops it.
const FAKE_SERVER = `import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
if (process.env.FAKE_PID_DIR) writeFileSync(join(process.env.FAKE_PID_DIR, 'pid-' + version + '-' + process.pid + '.json'), JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), dataDir: process.env.ULTRON_DATA_DIR, cwd: process.cwd() }));
createServer((req, res) => {
  if (req.url === '/api/ping') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ app: 'ultron', version })); return; }
  if (req.url === '/quit') { res.end('bye'); setTimeout(() => process.exit(0), 50); return; }
  res.statusCode = 404; res.end();
}).listen(Number(process.env.ULTRON_PORT), '127.0.0.1');
`;

function freePort() {
  return new Promise((ok, bad) => {
    const s = createServer();
    s.on('error', bad);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
  });
}

function get(port, path) {
  return new Promise((done) => {
    const req = request({ host: '127.0.0.1', port, path, agent: false, timeout: 2000 }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => done({ status: res.statusCode, body: b }));
    });
    req.on('error', () => done(null));
    req.on('timeout', () => { req.destroy(); done(null); });
    req.end();
  });
}

async function waitPing(port, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = await get(port, '/api/ping');
    if (r?.status === 200) return JSON.parse(r.body);
    await sleep(150);
  }
  return null;
}

function runUpdater(plan, env) {
  return new Promise((done) => {
    // Started the way the core starts it: a detached node launcher running powershell.exe.
    const args = ['-e', UPDATER_LAUNCHER, 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', SCRIPT, '-Plan', plan];
    const child = spawn(process.execPath, args, { env: { ...process.env, ...env }, detached: true, stdio: 'ignore', windowsHide: true });
    const timer = setTimeout(() => { child.kill(); done(-1); }, 120_000);
    child.on('exit', (code) => { clearTimeout(timer); done(code); });
  });
}

// target (v5.1.0, running as the "old core"), source (v5.1.1), backup (copy of target).
async function updaterFixture(t, { broken = false, exitWaitSec = 20 } = {}) {
  const base = tempDir(t, 'ultron-updater-');
  const pids = join(base, 'pids');
  mkdirSync(pids);
  const target = join(base, 'live', 'app');
  makeApp(target, '5.1.0', FAKE_SERVER);
  put(target, 'src/old-only.js', 'export {};\n');
  const source = join(base, 'staging', 'app');
  makeApp(source, '5.1.1', broken ? `${FAKE_SERVER}\nconst = ;\n` : FAKE_SERVER);
  removeTree(join(source, 'node_modules'));
  removeTree(join(source, '.git'));
  put(source, 'src/new.js', 'export {};\n');
  const backup = join(base, 'backups', '5.1.0-20261215-100000', 'app');
  cpSync(target, backup, { recursive: true, filter: (p) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(p) });
  const port = await freePort();
  const dataDir = join(base, 'data');
  const improve = join(dataDir, 'improve');
  mkdirSync(improve, { recursive: true });
  const env = { FAKE_PID_DIR: pids, ULTRON_PORT: String(port) };
  // The running core the updater waits for.
  const core = spawn(process.execPath, ['server.js'], { cwd: target, env: { ...process.env, ...env }, stdio: 'ignore', windowsHide: true });
  t.after(async () => {
    try { core.kill(); } catch { /* gone */ }
    await get(port, '/quit');
    for (const f of readdirSync(pids)) {
      try { process.kill(json(join(pids, f)).pid); } catch { /* already stopped */ }
    }
  });
  assert.equal((await waitPing(port))?.version, '5.1.0', 'the old core is up');
  const plan = join(improve, 'plan.json');
  const at = new Date();
  writeFileSync(plan, JSON.stringify({
    id: 'job-1', kind: 'upgrade', source, target, backup, node: process.execPath, startArgs: ['--demo'], port,
    corePid: core.pid, version: '5.1.1', from: '5.1.0', prompt: 'Make it faster \u00e9 \ud55c "quoted"', dataDir,
    last: join(improve, 'last.json'), log: join(improve, 'update.log'), lock: join(improve, 'update.lock'),
    at: at.toISOString(), atMs: at.getTime(), exitWaitSec, portWaitSec: 10, pingWaitSec: 30,
  }, null, 2));
  return { base, pids, target, source, backup, port, dataDir, improve, plan, env, core };
}

const lastJson = (f) => {
  const text = readFileSync(join(f.improve, 'last.json'), 'utf8');
  assert.notEqual(text.charCodeAt(0), 0xfeff, 'no byte-order mark');
  return JSON.parse(text);
};

test('apply-update.ps1 swaps the new version in and restarts it on the same port', { skip: UPDATER_SKIP, timeout: 150_000 }, async (t) => {
  const f = await updaterFixture(t);
  const updating = runUpdater(f.plan, f.env);
  // The old core shuts itself down right after starting the updater (here: once it waits).
  const logFile = join(f.improve, 'update.log');
  for (let i = 0; i < 200 && !(existsSync(logFile) && /waiting for the old core/.test(readFileSync(logFile, 'utf8'))); i += 1) await sleep(100);
  await get(f.port, '/quit');
  const code = await updating;
  assert.equal(code, 0, readFileSync(join(f.improve, 'update.log'), 'utf8'));
  const last = lastJson(f);
  assert.deepEqual(
    { ...last, at: typeof last.at },
    { id: 'job-1', kind: 'upgrade', status: 'applied', version: '5.1.1', from: '5.1.0', at: 'string', prompt: 'Make it faster \u00e9 \ud55c "quoted"', reason: null, seen: false },
  );
  assert.equal((await waitPing(f.port))?.version, '5.1.1');
  // Mirrored: new file in, removed file gone, packages left alone.
  assert.ok(existsSync(join(f.target, 'src', 'new.js')));
  assert.equal(existsSync(join(f.target, 'src', 'old-only.js')), false);
  assert.ok(existsSync(join(f.target, 'node_modules', 'zod', 'index.js')));
  assert.ok(existsSync(join(f.target, '.git', 'HEAD')));
  // Started with --no-open plus the plan's arguments, in the app folder, with the data folder.
  const started = readdirSync(f.pids).filter((n) => n.startsWith('pid-5.1.1-')).map((n) => json(join(f.pids, n)));
  assert.equal(started.length, 1);
  assert.deepEqual(started[0].argv, ['--no-open', '--demo']);
  assert.equal(resolve(started[0].dataDir), resolve(f.dataDir));
  assert.equal(resolve(started[0].cwd), resolve(f.target));
  const log = readFileSync(join(f.improve, 'update.log'), 'utf8');
  assert.match(log, /waiting for the old core/);
  assert.match(log, /robocopy exit code \d/);
  assert.match(log, /v5\.1\.1 answers on port/);
  assert.equal(existsSync(join(f.improve, 'update.lock')), false, 'the lock is released');
});

test('apply-update.ps1 puts the old version back when the new one does not come up', { skip: UPDATER_SKIP, timeout: 150_000 }, async (t) => {
  // This old core never exits on its own: the updater stops it after exitWaitSec.
  const f = await updaterFixture(t, { broken: true, exitWaitSec: 2 });
  const code = await runUpdater(f.plan, f.env);
  const log = readFileSync(join(f.improve, 'update.log'), 'utf8');
  assert.equal(code, 1, log);
  assert.match(log, /did not exit within 2 s; stopping it/);
  assert.notEqual(f.core.exitCode ?? f.core.signalCode, null, 'the old core was stopped');
  const last = lastJson(f);
  assert.equal(last.status, 'rolled-back');
  assert.equal(last.version, '5.1.1');
  assert.equal(last.from, '5.1.0');
  assert.match(last.reason, /v5\.1\.1 stopped right after it started|did not answer/);
  assert.equal(last.seen, false);
  assert.equal((await waitPing(f.port))?.version, '5.1.0');
  assert.equal(readFileSync(join(f.target, 'server.js'), 'utf8'), FAKE_SERVER);
  assert.ok(existsSync(join(f.target, 'src', 'old-only.js')));
  assert.equal(existsSync(join(f.target, 'src', 'new.js')), false);
  assert.ok(existsSync(join(f.target, 'node_modules', 'zod', 'index.js')));
});

test('apply-update.ps1 leaves the plan alone while another updater holds the lock', { skip: UPDATER_SKIP, timeout: 60_000 }, async (t) => {
  const f = await updaterFixture(t);
  const fd = openSync(join(f.improve, 'update.lock'), 'w');
  try {
    assert.equal(await runUpdater(f.plan, f.env), 3);
  } finally {
    closeSync(fd);
  }
  assert.equal(existsSync(join(f.improve, 'last.json')), false);
  assert.equal(existsSync(join(f.target, 'src', 'new.js')), false);
  assert.equal((await waitPing(f.port))?.version, '5.1.0', 'the old core was not touched');
  assert.match(readFileSync(join(f.improve, 'update.log'), 'utf8'), /another updater holds/);
});
