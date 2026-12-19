import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, runChecks, formatReport } from '../src/doctor.js';

test('every check comes back in a fixed order with its label', async () => {
  const ok = async () => ({ status: 'ok', detail: 'fine' });
  const r = await runChecks({ signin: ok, core: ok, engine: ok });
  assert.deepEqual(r.checks.map((c) => c.id), ['core', 'engine', 'signin']);
  for (const c of r.checks) assert.equal(c.label, CHECKS.find((x) => x.id === c.id).label);
  assert.equal(typeof r.ranAt, 'number');
});

test('a check that throws fails and one that hangs is marked slow, without holding up the rest', async () => {
  const t0 = Date.now();
  const r = await runChecks({
    cursor: () => new Promise(() => {}),
    engine: async () => { throw new Error('spawn ENOENT'); },
    core: async () => ({ status: 'ok', detail: 'v4' }),
  }, { timeoutMs: 50 });
  const by = Object.fromEntries(r.checks.map((c) => [c.id, c]));
  assert.equal(by.cursor.status, 'warn', 'slow is amber, so slowness alone never raises the start-up banner');
  assert.match(by.cursor.detail, /No answer within/);
  assert.match(by.cursor.fix, /again/);
  assert.equal(by.engine.status, 'fail');
  assert.equal(by.engine.detail, 'spawn ENOENT');
  assert.match(by.engine.fix, /Copy report/, 'every red comes with a next step');
  assert.equal(by.core.status, 'ok');
  assert.ok(Date.now() - t0 < 1000);
});

test('a full run is passed to every probe', async () => {
  const seen = [];
  await runChecks({ core: async (arg) => { seen.push(arg); return { status: 'ok', detail: '' }; } }, { full: true });
  assert.deepEqual(seen, [{ full: true }]);
});

test('the report is plain text you can paste', () => {
  const text = formatReport({
    ranAt: Date.parse('2026-12-14T15:00:00Z'),
    checks: [
      { id: 'core', label: 'Ultron core', status: 'ok', detail: 'v4' },
      { id: 'signin', label: 'Sign-in', status: 'fail', detail: 'Not signed in.', fix: 'Settings > Sign in' },
      { id: 'sandbox', label: 'Sandbox', status: 'warn', detail: 'Needs Windows Pro' },
      { id: 'cursor', label: 'Cursor (mouse and keyboard)', status: 'info', detail: 'Windows only' },
    ],
  }, { version: '4.0.0' });
  assert.match(text, /^ULTRON 4\.0\.0 systems check, 2026-12-14T15:00:00\.000Z/);
  assert.match(text, /\[OK\] Ultron core: v4/);
  assert.match(text, /\[!!\] Sign-in: Not signed in\. Fix: Settings > Sign in/);
  assert.match(text, /\[ \?\] Sandbox: Needs Windows Pro/);
  assert.match(text, /\[--\] Cursor \(mouse and keyboard\): Windows only/);
  assert.match(text, /^[\x00-\x7f]*$/);
});

test('odd check results fail clearly and the report stays one clean ASCII line per check', async () => {
  const r = await runChecks({
    core: async () => null,
    engine: async () => ({ status: 'weird', detail: 'line one\nline two' }),
    signin: async () => ({ status: 'ok' }),
  });
  const by = Object.fromEntries(r.checks.map((c) => [c.id, c]));
  assert.equal(by.core.status, 'fail');
  assert.equal(by.core.detail, 'The check sent no result');
  assert.match(by.core.fix, /Copy report/);
  assert.equal(by.engine.status, 'fail');
  assert.equal(by.engine.detail, 'Unexpected check result: line one line two');
  assert.match(by.engine.fix, /Copy report/);
  assert.deepEqual(by.signin, { id: 'signin', label: 'Sign-in', status: 'ok', detail: '' });
  assert.deepEqual((await runChecks(null)).checks, [], 'no probes is not a crash');

  const text = formatReport({
    ranAt: 'not a date',
    checks: [
      null,
      { id: 'core', label: 'Ultron\ncore', status: 'fail', detail: 'bad\n“quote” — dash ×', fix: 'do\nthis' },
    ],
  }, { version: '8.7.0' });
  const lines = text.split('\n');
  assert.equal(lines.length, 2, 'a multiline detail or fix stays on one line');
  assert.equal(lines[0], 'ULTRON 8.7.0 systems check, unknown time');
  assert.equal(lines[1], '[!!] Ultron core: bad "quote" - dash x Fix: do this');
  assert.match(text, /^[\x00-\x7f]*$/);
  assert.doesNotThrow(() => formatReport({}, { version: '8.7.0' }));
});

test('quick checks wait up to 15 s, full checks up to 30 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () => new Promise((r) => setImmediate(r));
  for (const [full, limit] of [[false, 15000], [true, 30000]]) {
    let result = null;
    runChecks({ core: () => new Promise(() => {}) }, { full }).then((r) => { result = r; });
    await flush();
    t.mock.timers.tick(limit - 1);
    await flush();
    assert.equal(result, null, `still waiting just before ${limit} ms`);
    t.mock.timers.tick(1);
    await flush();
    await flush();
    assert.ok(result, `answered at ${limit} ms`);
    assert.match(result.checks[0].detail, new RegExp(`No answer within ${limit / 1000} s`));
  }
});
