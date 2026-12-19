import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PICTURES_INDEX, notePicture, listPictures, countPictures, galleryPictures, removePicture, setFavorite } from '../src/pictures.js';

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-pics-fav-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
}

test('setFavorite stars and un-stars a picture, keeping its other details', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'a.jpg'), JPG);
  notePicture(dir, { file: 'a.jpg', prompt: 'a red car', source: 'generated', width: 886, height: 665, createdAt: 1000 });
  assert.equal(listPictures(dir)[0].favorite, false);

  assert.equal(setFavorite(dir, 'a.jpg', true), true);
  let a = listPictures(dir)[0];
  assert.equal(a.favorite, true);
  assert.equal(a.prompt, 'a red car');
  assert.equal(a.source, 'generated');
  assert.equal(a.width, 886);
  assert.equal(a.createdAt, 1000);
  assert.equal(JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8')).items['a.jpg'].favorite, true);

  // A new picture note must not wipe the star.
  notePicture(dir, { file: 'a.jpg', prompt: 'a red car again', source: 'generated', createdAt: 1000 });
  a = listPictures(dir)[0];
  assert.equal(a.favorite, true, 'naming the picture again keeps its star');
  assert.equal(a.prompt, 'a red car again');

  // An explicit favorite in the note is respected.
  notePicture(dir, { file: 'a.jpg', prompt: 'a red car', source: 'generated', createdAt: 1000, favorite: false });
  assert.equal(listPictures(dir)[0].favorite, false);

  assert.equal(setFavorite(dir, 'a.jpg', true), true);
  assert.equal(setFavorite(dir, 'a.jpg', false), true);
  assert.equal(listPictures(dir)[0].favorite, false);
  notePicture(dir, { file: 'a.jpg', prompt: 'a red car', source: 'generated', createdAt: 1000 });
  assert.equal(listPictures(dir)[0].favorite, false, 'an un-starred picture stays un-starred');
  assert.equal(setFavorite(dir, 'a.jpg', false), true, 'un-starring twice is fine');
}));

test('a picture with no index entry can be starred and gets a safe entry', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'loose.png'), JPG);
  assert.equal(setFavorite(dir, 'loose.png', true), true);
  const p = listPictures(dir)[0];
  assert.equal(p.file, 'loose.png');
  assert.equal(p.favorite, true);
  assert.equal(p.source, 'file');
  assert.equal(p.prompt, '');
  assert.equal(p.bytes, JPG.length);
  assert.ok(p.createdAt > 0);
  const entry = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8')).items['loose.png'];
  assert.equal(entry.favorite, true);
  assert.equal(entry.width, null);
}));

test('setFavorite refuses bad input, missing files, folders and unsafe names', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'keep.jpg'), JPG);
  mkdirSync(join(dir, 'folder.jpg'));
  const outside = mkdtempSync(join(tmpdir(), 'ultron-pics-out-'));
  try {
    writeFileSync(join(outside, 'secret.jpg'), JPG);
    let linked = false;
    try {
      symlinkSync(join(outside, 'secret.jpg'), join(dir, 'link.jpg'), 'file');
      linked = true;
    } catch { /* no link rights here */ }
    assert.equal(setFavorite(dir, 'missing.jpg', true), false);
    assert.equal(setFavorite(dir, 'folder.jpg', true), false);
    assert.equal(setFavorite(dir, 'keep.jpg', 'yes'), false);
    assert.equal(setFavorite(dir, 'keep.jpg', 1), false);
    assert.equal(setFavorite(dir, null, true), false);
    assert.equal(setFavorite(null, 'keep.jpg', true), false);
    for (const bad of ['../keep.jpg', 'sub/keep.jpg', 'sub\\keep.jpg', '..', '', 'pictures.json', 'notes.txt', 'keep.jpg\0']) {
      assert.equal(setFavorite(dir, bad, true), false, `refused: ${JSON.stringify(bad)}`);
    }
    if (linked) {
      assert.equal(setFavorite(dir, 'link.jpg', true), false, 'a link outside the folder is refused');
      assert.equal(existsSync(join(outside, 'secret.jpg')), true);
      const index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
      assert.equal('link.jpg' in index.items, false);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}));

test('listPictures and countPictures filter by words and favorites', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'ultron-generated-car.jpg'), JPG);
  writeFileSync(join(dir, 'ultron-photo-bike.png'), JPG);
  writeFileSync(join(dir, 'misc.webp'), JPG);
  notePicture(dir, { file: 'ultron-generated-car.jpg', prompt: 'a red Lamborghini Temerario', source: 'generated', createdAt: 3000 });
  notePicture(dir, { file: 'ultron-photo-bike.png', prompt: 'a blue mountain bike', source: 'search', createdAt: 2000 });
  setFavorite(dir, 'ultron-photo-bike.png', true);

  // Words match the prompt, file name or source, ignoring case; all words must match.
  assert.deepEqual(listPictures(dir, { q: 'TEMERARIO' }).map((p) => p.file), ['ultron-generated-car.jpg']);
  assert.deepEqual(listPictures(dir, { q: 'red lamborghini' }).map((p) => p.file), ['ultron-generated-car.jpg']);
  assert.deepEqual(listPictures(dir, { q: 'red bike' }).map((p) => p.file), []);
  assert.deepEqual(listPictures(dir, { q: 'photo' }).map((p) => p.file), ['ultron-photo-bike.png'], 'the file name and source are searched too');
  assert.deepEqual(listPictures(dir, { q: 'generated' }).map((p) => p.file), ['ultron-generated-car.jpg']);
  assert.deepEqual(listPictures(dir, { q: 'misc' }).map((p) => p.file), ['misc.webp'], 'a loose picture can be found by its file name');
  assert.deepEqual(listPictures(dir, { q: 'nothing-here' }), []);
  assert.equal(listPictures(dir, { q: '   ' }).length, 3, 'blank words do not filter');

  // Favorites only, alone or with words.
  assert.deepEqual(listPictures(dir, { favorite: true }).map((p) => p.file), ['ultron-photo-bike.png']);
  assert.deepEqual(listPictures(dir, { favorite: '1' }).map((p) => p.file), ['ultron-photo-bike.png']);
  assert.deepEqual(listPictures(dir, { favorite: 'true' }).map((p) => p.file), ['ultron-photo-bike.png']);
  assert.equal(listPictures(dir, { favorite: false }).length, 3);
  assert.deepEqual(listPictures(dir, { favorite: true, q: 'bike' }).map((p) => p.file), ['ultron-photo-bike.png']);
  assert.deepEqual(listPictures(dir, { favorite: true, q: 'car' }), []);
  assert.deepEqual(listPictures(dir, { favorite: true, q: 'bike', limit: 0 }), []);

  // The limit comes after filtering, and countPictures counts what matches.
  assert.equal(countPictures(dir), 3);
  assert.equal(countPictures(dir, { q: 'lambo' }), 1);
  assert.equal(countPictures(dir, { favorite: true }), 1);
  assert.equal(countPictures(dir, { favorite: true, q: 'car' }), 0);
  assert.equal(listPictures(dir, { q: 'ultron', limit: 1 }).length, 1);
  assert.equal(countPictures(dir, { q: 'ultron' }), 2);
  assert.equal(countPictures(dir, { favorite: 'yes' }), 3, 'only true, 1 or "true" mean favorites only');
  assert.equal(countPictures(join(dir, 'missing')), 0);

  // The gallery gets its page and full match count together.
  const page = galleryPictures(dir, { q: 'ultron', limit: 1 });
  assert.equal(page.pictures.length, 1);
  assert.equal(page.total, 2);
  assert.deepEqual(galleryPictures(dir, { favorite: true, limit: 0 }), { pictures: [], total: 1 });
  assert.equal(galleryPictures(dir).total, 3);
}));

test('picture search finds photos by the "Photo" label shown in the window', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'saved-xyz.png'), JPG);
  notePicture(dir, { file: 'saved-xyz.png', prompt: 'a sunset over the sea', source: 'search', createdAt: 1000 });
  writeFileSync(join(dir, 'other.jpg'), JPG);
  notePicture(dir, { file: 'other.jpg', prompt: 'a cat', source: 'generated', createdAt: 2000 });
  assert.deepEqual(listPictures(dir, { q: 'Photo' }).map((p) => p.file), ['saved-xyz.png']);
  assert.deepEqual(listPictures(dir, { q: 'photo' }).map((p) => p.file), ['saved-xyz.png']);
}));

test('removing a favorite deletes its star with the picture', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'star.jpg'), JPG);
  setFavorite(dir, 'star.jpg', true);
  assert.equal(removePicture(dir, 'star.jpg'), true);
  const index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  assert.equal('star.jpg' in index.items, false);
  assert.equal(countPictures(dir, { favorite: true }), 0);
}));

test('the index keeps every star and trims only unstarred entries', () => withDir(async (dir) => {
  const base = 1_700_000_000_000;
  for (let i = 1; i <= 205; i += 1) {
    const f = `p${String(i).padStart(3, '0')}.jpg`;
    writeFileSync(join(dir, f), JPG);
    const t = new Date(2020, 0, 1, 0, 0, i);
    utimesSync(join(dir, f), t, t); // older than the index times, so it is the first to go
    notePicture(dir, { file: f, prompt: `picture ${i}`, source: 'generated', createdAt: base + i * 1000 });
  }
  let index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  assert.equal(Object.keys(index.items).length, 200, 'unstarred entries are capped at 200');
  assert.equal('p001.jpg' in index.items, false, 'the oldest unstarred entry is trimmed');
  assert.equal('p205.jpg' in index.items, true);

  // Starring an old picture that fell out of the index brings it back and keeps it.
  assert.equal(setFavorite(dir, 'p001.jpg', true), true);
  index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  assert.equal(index.items['p001.jpg']?.favorite, true);
  assert.equal(Object.keys(index.items).length, 201, 'the cap counts only unstarred entries now');

  // Starred pictures are never trimmed, even when there are more than 200 of them.
  for (let i = 1; i <= 205; i += 1) {
    const f = `q${String(i).padStart(3, '0')}.jpg`;
    writeFileSync(join(dir, f), JPG);
    assert.equal(setFavorite(dir, f, true), true);
  }
  index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  assert.equal(Object.keys(index.items).filter((k) => k.startsWith('q')).length, 205, 'every star is kept');
  assert.equal(index.items['p001.jpg']?.favorite, true, 'the first star stays too');

  // Unstarring p001 lets it fall out again, because the old unstarred entries are over the cap.
  assert.equal(setFavorite(dir, 'p001.jpg', false), true);
  index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  assert.equal('p001.jpg' in index.items, false, 'an unstarred old entry can be trimmed again');
  assert.equal(Object.values(index.items).filter((x) => x.favorite !== true).length, 200);
  assert.equal(index.items['p205.jpg']?.favorite, false, 'the newest unstarred picture stays');
  assert.equal(index.items['q205.jpg']?.favorite, true);
}));
