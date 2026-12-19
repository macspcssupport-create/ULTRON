import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SkillBook } from '../src/skills.js';

function withBook(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-skills-'));
  try { return fn(new SkillBook(join(dir, 'my-skills')), join(dir, 'my-skills')); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a saved skill becomes a plugin skill file Claude Code can load', () => withBook((book, dir) => {
  book.save({ name: 'morning-brief-style', description: 'How sir likes his morning brief: short, ET times, levels first.', instructions: '1. Levels first.\n2. News with ET times.\n3. Risk numbers.' });
  const manifest = JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'my-skills');
  const md = readFileSync(join(dir, 'skills', 'morning-brief-style', 'SKILL.md'), 'utf8');
  assert.match(md, /^---\nname: morning-brief-style\ndescription: "How sir likes his morning brief: short, ET times, levels first\."\n---\n/);
  assert.match(md, /1\. Levels first\./);
  assert.deepEqual(book.list(), [{ name: 'morning-brief-style', description: 'How sir likes his morning brief: short, ET times, levels first.' }]);
}));

test('saving again updates the skill; removing deletes it', () => withBook((book, dir) => {
  book.save({ name: 'pine-style', description: 'v1', instructions: 'old' });
  book.save({ name: 'pine-style', description: 'v2', instructions: 'new' });
  assert.equal(book.list()[0].description, 'v2');
  assert.equal(book.remove('pine-style'), true);
  assert.equal(existsSync(join(dir, 'skills', 'pine-style')), false);
  assert.equal(book.remove('pine-style'), false);
}));

test('bad names, descriptions or huge instructions are refused', () => withBook((book) => {
  assert.throws(() => book.save({ name: '../evil', description: 'x', instructions: 'x' }), /name/i);
  assert.throws(() => book.save({ name: 'Has Spaces', description: 'x', instructions: 'x' }), /name/i);
  assert.throws(() => book.save({ name: 'ok-name', description: '', instructions: 'x' }), /description/i);
  assert.throws(() => book.save({ name: 'ok-name', description: 'line\nbreak', instructions: 'x' }), /description/i);
  assert.throws(() => book.save({ name: 'ok-name', description: 'fine', instructions: 'x'.repeat(30001) }), /instructions/i);
  assert.throws(() => book.save({}), /name/i);
}));

test('listing tolerates CRLF, BOM, hand-edited descriptions, stray files and unreadable skills', () => withBook((book, dir) => {
  book.save({ name: 'crlf-skill', description: 'Line one: "quoted" and \\ slash', instructions: 'body' });
  const crlf = join(dir, 'skills', 'crlf-skill', 'SKILL.md');
  writeFileSync(crlf, `\uFEFF---\r\nname: crlf-skill\r\ndescription: "Line one: \\"quoted\\" and \\\\ slash"\r\n---\r\n\r\nbody\r\n`, 'utf8');
  mkdirSync(join(dir, 'skills', 'plain-skill'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'plain-skill', 'SKILL.md'), '---\nname: plain-skill\ndescription: Plain quoted text\n---\n\nbody\n', 'utf8');
  mkdirSync(join(dir, 'skills', 'broken-skill'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'broken-skill', 'SKILL.md'), 'no frontmatter here\n', 'utf8');
  mkdirSync(join(dir, 'skills', 'empty-skill'), { recursive: true }); // no SKILL.md: skipped
  writeFileSync(join(dir, 'skills', 'not-a-skill.txt'), 'stray', 'utf8');
  writeFileSync(join(dir, 'skills', 'Bad Name'), 'stray', 'utf8');
  const list = book.list();
  assert.deepEqual(list.map((s) => s.name), ['broken-skill', 'crlf-skill', 'plain-skill']);
  assert.equal(list.find((s) => s.name === 'crlf-skill').description, 'Line one: "quoted" and \\ slash');
  assert.equal(list.find((s) => s.name === 'plain-skill').description, 'Plain quoted text');
  assert.equal(list.find((s) => s.name === 'broken-skill').description, '');
}));

test('a damaged manifest is repaired, saves are atomic and identical saves do not rewrite', () => withBook((book, dir) => {
  book.save({ name: 'steady-skill', description: 'steady', instructions: 'v1' });
  const manifest = join(dir, '.claude-plugin', 'plugin.json');
  writeFileSync(manifest, '{ broken', 'utf8');
  book.save({ name: 'second-skill', description: 'second', instructions: 'v2' });
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).name, 'my-skills', 'the manifest is repaired');
  assert.equal(book.list().length, 2);
  const skillDir = join(dir, 'skills', 'steady-skill');
  const before = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
  const stamp = statSync(join(skillDir, 'SKILL.md')).mtimeMs;
  book.save({ name: 'steady-skill', description: 'steady', instructions: 'v1' });
  assert.equal(readFileSync(join(skillDir, 'SKILL.md'), 'utf8'), before);
  assert.equal(statSync(join(skillDir, 'SKILL.md')).mtimeMs, stamp, 'same text is not rewritten');
  assert.deepEqual(readdirSync(skillDir).filter((f) => f.endsWith('.tmp')), [], 'no temporary file is left behind');
  assert.deepEqual(readdirSync(join(dir, '.claude-plugin')).filter((f) => f.endsWith('.tmp')), []);
}));
