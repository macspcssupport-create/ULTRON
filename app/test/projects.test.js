import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '../src/projects.js';

const fileIn = () => join(mkdtempSync(join(tmpdir(), 'ultron-projects-')), 'projects.json');

test('a project notebook is created, updated by name and listed newest first', () => {
  const file = fileIn();
  let t = 1000;
  const s = new ProjectStore(file, { now: () => (t += 1000) });
  const a = s.save({ name: 'Recipe box', goal: 'Save family recipes in one app', notes: 'Draft layout compiles.', nextSteps: 'Add search', files: ['C:\\Users\\sir\\Documents\\recipes.md'] });
  assert.equal(a.name, 'Recipe box');
  assert.ok(a.id);
  assert.equal(a.createdAt, a.updatedAt);
  s.save({ name: 'Budget sheet' });
  assert.deepEqual(s.list().map((p) => p.name), ['Budget sheet', 'Recipe box']);

  const a2 = s.save({ name: 'recipe BOX', nextSteps: 'Add tags' });
  assert.equal(a2.id, a.id);
  assert.equal(a2.name, 'Recipe box', 'the original name is kept');
  assert.equal(a2.goal, 'Save family recipes in one app', 'fields not sent are kept');
  assert.equal(a2.notes, 'Draft layout compiles.');
  assert.deepEqual(a2.files, ['C:\\Users\\sir\\Documents\\recipes.md']);
  assert.equal(a2.nextSteps, 'Add tags');
  assert.ok(a2.updatedAt > a.updatedAt);
  assert.equal(a2.createdAt, a.createdAt);
  assert.deepEqual(s.list().map((p) => p.name), ['Recipe box', 'Budget sheet']);
  assert.equal(new ProjectStore(file).find('recipe box').nextSteps, 'Add tags', 'saved to disk');
});

test('project names and fields are checked', () => {
  const s = new ProjectStore(fileIn());
  assert.throws(() => s.save({ name: '   ' }), /name/i);
  assert.throws(() => s.save({ name: 'x'.repeat(61) }), /60/);
  assert.throws(() => s.save({ name: 'ok', files: 'not a list' }), /files/i);
  assert.throws(() => s.save({ name: 'ok', notes: 'n'.repeat(8001) }), /8,000/);
  assert.equal(s.save({ name: '  Spaced   name ' }).name, 'Spaced name');
  assert.equal(s.list().length, 1, 'nothing was saved by the refused calls');
  assert.throws(() => s.save({ name: 42 }), /name/i);
  assert.throws(() => s.save({ name: 'ok', files: ['a.txt', 7] }), /text/i);
  assert.throws(() => s.save({ name: 'ok', goal: { bad: true } }), /text/i);
});

test('find matches the id, the exact name, or a single partial match', () => {
  const s = new ProjectStore(fileIn());
  const a = s.save({ name: 'Recipe box' });
  s.save({ name: 'Recipe blog' });
  s.save({ name: 'Budget sheet' });
  assert.equal(s.find(a.id).name, 'Recipe box');
  assert.equal(s.find('recipe box').id, a.id);
  assert.equal(s.find('sheet').name, 'Budget sheet');
  assert.equal(s.find('recipe'), null, 'two partial matches is no match');
  assert.equal(s.find('nothing'), null);
  assert.equal(s.find(''), null);
});

test('remove deletes by name or id', () => {
  const s = new ProjectStore(fileIn());
  const a = s.save({ name: 'One' });
  s.save({ name: 'Two' });
  assert.equal(s.remove(a.id), true);
  assert.equal(s.remove('two'), true);
  assert.equal(s.remove('two'), false);
  assert.deepEqual(s.list(), []);
});

test('a damaged projects file reads as no projects', () => {
  const file = fileIn();
  writeFileSync(file, '{ not json');
  assert.deepEqual(new ProjectStore(file).list(), []);
  writeFileSync(file, JSON.stringify({ not: 'a list' }));
  assert.deepEqual(new ProjectStore(file).list(), []);
});

test('a hand-edited or damaged notebook is cleaned up, deduplicated and still readable', () => {
  const file = fileIn();
  writeFileSync(file, JSON.stringify([
    { id: 'a', name: '  Alpha   app ', goal: 42, notes: ['bad'], nextSteps: 'Step one', files: ['x.txt', 3, null, 'x.txt', ' y.txt '], createdAt: '100', updatedAt: '200' },
    { id: 'a', name: 'Alpha app', goal: 'newer copy', files: ['z.txt', 'z.txt', 9], updatedAt: 300 },
    { name: 'no id' },
    null,
    'bad entry',
    { id: 'c', name: '' },
    { id: ' d ', name: 'Delta', files: 'not a list', createdAt: -5 },
    { id: 'b', name: 'Beta', goal: 'g', updatedAt: 400 },
  ]));
  const s = new ProjectStore(file);
  const list = s.list();
  assert.deepEqual(list.map((p) => [p.id, p.updatedAt]), [['b', 400], ['a', 300], ['d', 0]]);
  const a = list.find((p) => p.id === 'a');
  assert.equal(a.goal, 'newer copy', 'the newest copy of a duplicated id wins');
  assert.equal(a.name, 'Alpha app');
  assert.deepEqual(a.files, ['z.txt'], 'file lists are cleaned and deduplicated');
  assert.equal(a.notes, '', 'non-text notes become empty instead of breaking the notebook');
  const d = s.find('delta');
  assert.deepEqual(d.files, [], 'a non-list files field becomes empty');
  assert.equal(d.createdAt, 0);

  const fresh = s.save({ name: 'Delta', nextSteps: 'Ship it' });
  assert.equal(fresh.id, 'd');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(saved.map((p) => p.name).sort(), ['Alpha app', 'Beta', 'Delta'], 'the save writes the cleaned notebook');

  // Two projects that differ only by case share one name: the newest one survives.
  writeFileSync(file, JSON.stringify([
    { id: 'old', name: 'Same', goal: 'old', updatedAt: 1 },
    { id: 'new', name: 'same', goal: 'new', updatedAt: 2 },
  ]));
  assert.deepEqual(new ProjectStore(file).list().map((p) => [p.id, p.goal]), [['new', 'new']]);
});

test('a project list is a detached copy and external edits are seen by the same store', () => {
  const file = fileIn();
  const s = new ProjectStore(file, { now: () => 10 });
  const saved = s.save({ name: 'One', files: ['a.txt'] });
  const listed = s.list();
  listed[0].files.push('hacked.txt');
  listed[0].name = 'Changed';
  assert.equal(s.find(saved.id).name, 'One');
  assert.deepEqual(s.find(saved.id).files, ['a.txt'], 'mutating a returned notebook does not change the store');

  // Another process updates the same-sized fact directly on disk.
  writeFileSync(file, JSON.stringify([{ id: saved.id, name: 'One', goal: 'from', notes: '', nextSteps: '', files: ['a.txt'], createdAt: 1, updatedAt: 20 }]));
  writeFileSync(file, JSON.stringify([{ id: saved.id, name: 'One', goal: 'disk', notes: '', nextSteps: '', files: ['a.txt'], createdAt: 1, updatedAt: 20 }]));
  assert.equal(s.find(saved.id).goal, 'disk', 'an external edit invalidates the cache');
});

test('removing with an empty value is refused and save accepts a long valid notebook', () => {
  const s = new ProjectStore(fileIn());
  s.save({ name: 'One' });
  assert.equal(s.remove('   '), false);
  assert.equal(s.remove(null), false);
  assert.equal(s.list().length, 1);
  const files = Array.from({ length: 50 }, (_, i) => `C:\\work\\f${i}.txt`);
  const p = s.save({ name: 'Many files', files, goal: 'g' });
  assert.equal(p.files.length, 50);
  assert.deepEqual(s.find('many files').files, files);
});
