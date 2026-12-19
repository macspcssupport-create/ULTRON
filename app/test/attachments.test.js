import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { buildUserContent, validateAttachments } from '../src/attachments.js';

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-att-'));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('plain text becomes one text block', () => withDir((dir) => {
  const { content, saved } = buildUserContent('hello Ultron', [], dir);
  assert.deepEqual(content, [{ type: 'text', text: 'hello Ultron' }]);
  assert.deepEqual(saved, []);
}));

test('an image is sent inline and also saved to disk', () => withDir((dir) => {
  const { content, saved } = buildUserContent('look at this chart', [{ name: 'chart.png', type: 'image/png', data: PNG_1PX }], dir);
  assert.equal(content[0].type, 'image');
  assert.deepEqual(content[0].source, { type: 'base64', media_type: 'image/png', data: PNG_1PX });
  assert.equal(content.at(-1).type, 'text');
  assert.match(content.at(-1).text, /look at this chart/);
  assert.match(content.at(-1).text, /chart\.png/);
  assert.equal(saved.length, 1);
  assert.equal(existsSync(saved[0]), true);
  assert.deepEqual(readFileSync(saved[0]), Buffer.from(PNG_1PX, 'base64'));
}));

test('other files are saved and their path is given to Ultron', () => withDir((dir) => {
  const data = Buffer.from('date,count\n2026-12-14,300\n').toString('base64');
  const { content, saved } = buildUserContent('analyze my notes', [{ name: 'notes.csv', type: 'text/csv', data }], dir);
  assert.equal(content.length, 1);
  assert.equal(content[0].type, 'text');
  assert.ok(content[0].text.includes(saved[0]), 'the saved path is in the message');
}));

test('file names cannot escape the uploads folder', () => withDir((dir) => {
  const data = Buffer.from('x').toString('base64');
  const { saved } = buildUserContent('', [{ name: '..\\..\\evil.bat', type: 'text/plain', data }, { name: '../../x.sh', type: 'text/plain', data }], dir);
  for (const p of saved) assert.equal(dirname(p), dir);
}));

test('too many bytes are refused', () => withDir((dir) => {
  const big = Buffer.alloc(21 * 1024 * 1024).toString('base64');
  assert.throws(() => buildUserContent('x', [{ name: 'big.bin', type: 'application/octet-stream', data: big }], dir), /too large/i);
}));

test('a data URL prefix, loose spacing and an upper-case image type are accepted', () => withDir((dir) => {
  const wrapped = `data:image/png;base64,${PNG_1PX.slice(0, 8)}\n${PNG_1PX.slice(8)}`;
  const { content, saved } = buildUserContent('', [{ name: 'Chart.PNG', type: 'IMAGE/PNG; charset=binary', data: wrapped }], dir);
  assert.equal(content[0].type, 'image');
  assert.deepEqual(content[0].source, { type: 'base64', media_type: 'image/png', data: PNG_1PX });
  assert.deepEqual(readFileSync(saved[0]), Buffer.from(PNG_1PX, 'base64'));
}));

test('an image type is inferred from the file name when the browser leaves it blank', () => withDir((dir) => {
  const { content } = buildUserContent('', [{ name: 'chart.png', type: '', data: PNG_1PX }], dir);
  assert.equal(content[0].type, 'image');
  assert.equal(content[0].source.media_type, 'image/png');
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64');
  const { content: more } = buildUserContent('', [{ name: 'photo.jpg', type: 'application/octet-stream', data: jpeg }], dir);
  assert.equal(more[0].type, 'image');
  assert.equal(more[0].source.media_type, 'image/jpeg');
}));

test('bad base64 and invalid attachment entries are refused before anything is saved', () => withDir((dir) => {
  const uploads = join(dir, 'uploads');
  for (const data of ['not base64!!', 'A', 'abcde', '====', '']) {
    assert.throws(() => buildUserContent('x', [{ name: 'bad.txt', type: 'text/plain', data }], uploads),
      (e) => e.status === 400 && /valid base64|no data/i.test(e.message), data);
  }
  assert.throws(() => buildUserContent('x', [{ name: 'bad.txt', type: 'text/plain', data: null }], uploads), /no data/i);
  assert.throws(() => buildUserContent('x', 'not a list', uploads), /list/i);
  assert.throws(() => buildUserContent('x', [null], uploads), /not valid/i);
  assert.equal(existsSync(uploads), false, 'nothing is written for bad input');
}));

test('a file that only claims to be an image is refused', () => withDir((dir) => {
  const uploads = join(dir, 'uploads');
  const data = Buffer.from('this is not a png').toString('base64');
  assert.throws(() => buildUserContent('x', [{ name: 'fake.png', type: 'image/png', data }], uploads), /not a valid PNG image/i);
  assert.equal(existsSync(uploads), false);
  const badJpeg = Buffer.from([0xff, 0xd8, 0x00]).toString('base64');
  assert.throws(() => buildUserContent('x', [{ name: 'fake.jpg', type: 'image/jpeg', data: badJpeg }], uploads), /not a valid JPEG image/i);
}));

test('long file names keep their extension and lose unsafe or trailing characters', () => withDir((dir) => {
  const data = Buffer.from('a,b\n').toString('base64');
  const name = `${'bad?name '.repeat(12)}report.csv. `;
  const { saved } = buildUserContent('', [{ name, type: 'text/csv', data }], dir);
  const file = basename(saved[0]);
  assert.equal(dirname(saved[0]), dir);
  assert.match(file, /^[0-9a-f]{8}-bad_name.*\.csv$/);
  assert.ok(file.length <= 89, file);
  assert.equal(/[<>:"/\\|?*\x00-\x1f]/.test(file), false);
  assert.equal(endsWithSpaceOrDot(file), false);
  assert.equal(existsSync(saved[0]), true);
  assert.equal(readdirSync(dir).length, 1, 'no stray temp files');
}));

test('validateAttachments checks everything without writing a file', () => withDir((dir) => {
  const uploads = join(dir, 'uploads');
  validateAttachments([{ name: 'chart.png', type: 'image/png', data: PNG_1PX }, { name: 'note.txt', type: 'text/plain', data: Buffer.from('hi').toString('base64') }]);
  assert.equal(existsSync(uploads), false);
  assert.throws(() => validateAttachments([{ name: 'bad.png', type: 'image/png', data: 'not base64!!' }]), (e) => e.status === 400 && /valid base64/i.test(e.message));
  assert.throws(() => validateAttachments([{ name: 'fake.png', type: 'image/png', data: Buffer.from('not a png').toString('base64') }]), (e) => e.status === 400 && /not a valid PNG/i.test(e.message));
  validateAttachments([]);
}));

function endsWithSpaceOrDot(s) {
  return /[. ]$/.test(s);
}
