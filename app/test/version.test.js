import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const json = (rel) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));

// The expected version comes from package.json, so a self-upgrade (which bumps the
// version everywhere) keeps this test passing.
test('every version string matches, from one place', async () => {
  const pkg = json('../package.json');
  const expected = pkg.version;
  assert.match(expected, /^\d+\.\d+\.\d+$/);
  const { VERSION } = await import('../src/version.js');
  const { VERSION: served } = await import('../src/server.js');
  const lock = json('../package-lock.json');
  const plugin = json('../plugin/.claude-plugin/plugin.json');
  for (const v of [VERSION, served, pkg.version, lock.version, lock.packages[''].version, plugin.version]) assert.equal(v, expected);
  for (const file of ['../src/tools.js', '../src/engine.js']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\d+\.\d+\.\d+'/, `${file} reads VERSION instead of spelling a version out`);
    assert.match(src, /VERSION/);
  }
});
