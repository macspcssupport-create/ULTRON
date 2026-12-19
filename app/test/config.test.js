import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Settings } from '../src/config.js';

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-config-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('fresh settings: Opus 5.5, high effort, guard on, nothing secret, projects in Ultron Workspace', () => withDir((dir) => {
  const s = new Settings(join(dir, 'config.json'), { home: '/home/sam' });
  const v = s.get();
  assert.equal(v.model, 'claude-opus-5-5');
  assert.equal(v.effort, 'high');
  assert.equal(v.guard, true);
  assert.equal(v.workDir, join('/home/sam', 'Documents', 'Ultron Workspace'));
  assert.equal(v.apiKey, '');
}));

test('public view never exposes the API key', () => withDir((dir) => {
  const s = new Settings(join(dir, 'config.json'), { home: '/h' });
  s.update({ apiKey: '  sk-ant-api03-secret  ' });
  const pub = s.publicView();
  assert.equal(pub.hasApiKey, true);
  assert.equal('apiKey' in pub, false);
  assert.equal(JSON.stringify(pub).includes('secret'), false);
  assert.equal(s.get().apiKey, 'sk-ant-api03-secret');
}));

test('updates persist to disk and survive a reload', () => withDir((dir) => {
  const file = join(dir, 'config.json');
  new Settings(file, { home: '/h' }).update({ model: 'claude-sonnet-5-5', guard: false, voiceReplies: true });
  const again = new Settings(file, { home: '/h' }).get();
  assert.equal(again.model, 'claude-sonnet-5-5');
  assert.equal(again.guard, false);
  assert.equal(again.voiceReplies, true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).model, 'claude-sonnet-5-5');
}));

test('unknown model, effort or wrong types are refused and nothing changes', () => withDir((dir) => {
  const s = new Settings(join(dir, 'config.json'), { home: '/h' });
  assert.throws(() => s.update({ model: 'gpt-5' }), /model/i);
  assert.throws(() => s.update({ effort: 'turbo' }), /effort/i);
  assert.throws(() => s.update({ guard: 'yes' }), /guard/i);
  assert.equal(s.get().model, 'claude-opus-5-5');
}));

test('unknown keys are ignored', () => withDir((dir) => {
  const s = new Settings(join(dir, 'config.json'), { home: '/h' });
  s.update({ evil: 'x', model: 'claude-haiku-5-5' });
  assert.equal('evil' in s.get(), false);
  assert.equal(s.get().model, 'claude-haiku-5-5');
}));

test('daily spending limit: 0 means none; must be a sane dollar amount', () => withDir((dir) => {
  const s = new Settings(join(dir, 'config.json'), { home: '/h' });
  assert.equal(s.get().dailyBudgetUsd, 0);
  s.update({ dailyBudgetUsd: 5 });
  assert.equal(s.get().dailyBudgetUsd, 5);
  assert.throws(() => s.update({ dailyBudgetUsd: -1 }), /limit/i);
  assert.throws(() => s.update({ dailyBudgetUsd: 'lots' }), /limit/i);
}));

test('brain, saver and local model settings are validated', () => withDir((dir) => {
  const s = new Settings(join(dir, 'config.json'), { home: '/home/sam' });
  const v = s.get();
  assert.equal(v.brain, 'auto');
  assert.equal(v.saverAfterUsd, 0);
  assert.equal(v.localModel, '');
  assert.throws(() => s.update({ brain: 'turbo' }), /brain/i);
  assert.throws(() => s.update({ saverAfterUsd: -1 }), /Haiku|saver|switch/i);
  assert.throws(() => s.update({ localModel: 'qwen 7b' }), /local model/i);
  s.update({ brain: 'local', saverAfterUsd: 2.5, localModel: 'library/qwen2.5:7b' });
  assert.equal(new Settings(join(dir, 'config.json'), { home: '/home/sam' }).get().brain, 'local');
}));

test('HACK MODE starts off; screen detail, local tools and upgrade review have defaults, are checked and are kept', () => withDir((dir) => {
  const file = join(dir, 'config.json');
  const s = new Settings(file, { home: '/h' });
  const v = s.get();
  assert.equal(v.hackMode, false);
  assert.equal(v.screenDetail, 'medium');
  assert.equal(v.localTools, true);
  assert.equal(v.improveReview, false);
  assert.throws(() => s.update({ hackMode: 'on' }), /hackMode/);
  assert.throws(() => s.update({ screenDetail: 'ultra' }), /screen detail/i);
  assert.throws(() => s.update({ localTools: 1 }), /localTools/);
  assert.throws(() => s.update({ improveReview: 'yes' }), /improveReview/);
  assert.throws(() => s.update({ hackMode: true, screenDetail: 'ultra' }), /screen detail/i);
  assert.equal(s.get().hackMode, false, 'a refused change changes nothing');
  for (const d of ['low', 'medium', 'standard', 'high']) assert.equal(s.update({ screenDetail: d }).screenDetail, d);
  const pub = s.update({ hackMode: true, localTools: false, improveReview: true, screenDetail: 'low' });
  assert.equal(pub.hackMode, true, 'the window sees it');
  const again = new Settings(file, { home: '/h' }).get();
  assert.deepEqual([again.hackMode, again.localTools, again.improveReview, again.screenDetail], [true, false, true, 'low']);
}));

test('a hand-edited settings file with bad values falls back to the safe defaults', () => withDir((dir) => {
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ hackMode: 'yes', screenDetail: 'ultra', localTools: 'no', improveReview: 1, model: 'claude-haiku-5-5' }));
  const v = new Settings(file, { home: '/h' }).get();
  assert.equal(v.hackMode, false);
  assert.equal(v.screenDetail, 'medium');
  assert.equal(v.localTools, true);
  assert.equal(v.improveReview, false);
  assert.equal(v.model, 'claude-haiku-5-5', 'good values are kept');
}));

test('a settings file with the wrong JSON shape never crashes startup', () => withDir((dir) => {
  const file = join(dir, 'config.json');
  for (const bad of ['null', '[]', '"text"', '42', 'true']) {
    writeFileSync(file, bad);
    const s = new Settings(file, { home: '/h' });
    assert.equal(s.get().model, 'claude-opus-5-5', `${bad} falls back to defaults`);
    assert.equal(s.get().hackMode, false);
  }
  writeFileSync(file, '{ not json');
  assert.equal(new Settings(file, { home: '/h' }).get().effort, 'high');
}));

test('saved text values are trimmed and unsafe text is rejected', () => withDir((dir) => {
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({
    apiKey: '  sk-ant-test  ',
    workDir: '  /work/area  ',
    address: '  boss  ',
    localModel: '  qwen3:8b  ',
  }));
  const v = new Settings(file, { home: '/h' }).get();
  assert.deepEqual([v.apiKey, v.workDir, v.address, v.localModel], ['sk-ant-test', '/work/area', 'boss', 'qwen3:8b']);
  writeFileSync(file, JSON.stringify({ apiKey: 'sk-\nline', workDir: '/x\u0000y', address: 'a\tb', localModel: 'x'.repeat(101), model: 'claude-haiku-5-5' }));
  const safe = new Settings(file, { home: '/h' }).get();
  assert.equal(safe.apiKey, '', 'control characters in a saved key are refused');
  assert.equal(safe.workDir, join('/h', 'Documents', 'Ultron Workspace'));
  assert.equal(safe.address, 'sir');
  assert.equal(safe.localModel, '');
  assert.equal(safe.model, 'claude-haiku-5-5', 'other good values are kept');
  const s = new Settings(join(dir, 'other.json'), { home: '/h' });
  assert.throws(() => s.update({ apiKey: 'sk-\nline' }), /apiKey/i);
  assert.throws(() => s.update({ address: 'a\u0000b' }), /address/i);
  assert.throws(() => s.update({ workDir: 'x'.repeat(1025) }), /workDir/i);
  assert.throws(() => s.update({ localModel: 'x'.repeat(101) }), /local model/i);
}));

test('update ignores non-object patches and prototype keys safely', () => withDir((dir) => {
  const file = join(dir, 'config.json');
  const s = new Settings(file, { home: '/h' });
  const before = s.get();
  for (const bad of [null, undefined, [], 'model', 12]) s.update(bad);
  assert.deepEqual(s.get(), before, 'non-object patches change nothing');
  s.update(JSON.parse('{"__proto__":{"hackMode":true},"toString":"x","constructor":"y","model":"claude-haiku-5-5"}'));
  assert.equal(s.get().hackMode, false, 'no prototype field turns HACK MODE on');
  assert.equal(Object.hasOwn(s.get(), 'toString'), false);
  assert.equal(Object.hasOwn(s.get(), 'constructor'), false);
  assert.equal(s.get().model, 'claude-haiku-5-5');
}));

test('a refused update leaves the saved file and memory untouched', () => withDir((dir) => {
  const file = join(dir, 'config.json');
  const s = new Settings(file, { home: '/h' });
  s.update({ model: 'claude-sonnet-5-5', dailyBudgetUsd: 3 });
  const disk = readFileSync(file, 'utf8');
  assert.throws(() => s.update({ guard: false, screenDetail: 'ultra' }), /screen detail/i);
  assert.equal(s.get().guard, true, 'the valid field before the bad one is not applied');
  assert.equal(s.get().model, 'claude-sonnet-5-5');
  assert.equal(readFileSync(file, 'utf8'), disk, 'the file is not rewritten by a refused update');
  s.update({ evil: 'ignored' });
  assert.equal(readFileSync(file, 'utf8'), disk, 'an unknown-key-only update does not rewrite the file');
}));
