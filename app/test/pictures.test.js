import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, symlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PICTURES_INDEX, notePicture, listPictures, countPictures, findPicture, removePicture, setFavorite } from '../src/pictures.js';
import { generateImage } from '../src/images.js';

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-pics-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
}

test('notePicture records metadata and listPictures lists every real image, newest first', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'a.jpg'), JPG);
  writeFileSync(join(dir, 'b.png'), JPG);
  writeFileSync(join(dir, 'c.webp'), JPG);
  writeFileSync(join(dir, 'loose.gif'), JPG);
  writeFileSync(join(dir, 'notes.txt'), 'not a picture');
  writeFileSync(join(dir, '.hidden.jpg'), JPG);
  mkdirSync(join(dir, 'folder.jpg'));

  assert.equal(notePicture(dir, { file: 'a.jpg', prompt: '  a red car  ', source: 'generated', width: 886, height: 665, bytes: 1234, createdAt: 1000 }), true);
  assert.equal(notePicture(dir, { file: 'b.png', prompt: 'a blue bike', source: 'search', width: 640, height: 480, createdAt: 2000 }), true);
  assert.equal(notePicture(dir, { file: 'c.webp', prompt: 'a green tree', source: 'generated', createdAt: 3000 }), true);
  assert.equal(notePicture(dir, { file: '../evil.jpg', prompt: 'no' }), false);
  assert.equal(notePicture(dir, { file: 'notes.txt', prompt: 'no' }), false);

  const index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  assert.equal(index.version, 1);
  assert.equal(index.items['a.jpg'].prompt, 'a red car');
  assert.equal(index.items['a.jpg'].bytes, 1234);
  assert.equal(index.items['a.jpg'].source, 'generated');
  assert.equal(index.items['b.png'].source, 'search');
  assert.equal('notes.txt' in index.items, false);

  const list = listPictures(dir);
  assert.equal(list.length, 4, 'three noted pictures and one unlisted image; folders, hidden files and text files are skipped');
  assert.deepEqual(list.map((p) => p.file).slice(1), ['c.webp', 'b.png', 'a.jpg']);
  assert.equal(list[0].file, 'loose.gif', 'a real image with no metadata uses its file time');
  assert.equal(list[0].prompt, '');
  assert.equal(list[0].source, 'file');
  assert.equal(list[0].bytes, JPG.length);
  assert.equal(typeof list[0].createdAt, 'number');
  assert.ok(list[0].createdAt > 3000);
  assert.equal(list[0].width, null);
  assert.equal(list[0].height, null);
  const c = list.find((p) => p.file === 'c.webp');
  assert.deepEqual(c, { file: 'c.webp', prompt: 'a green tree', source: 'generated', width: null, height: null, bytes: JPG.length, createdAt: 3000, favorite: false }, 'a missing size falls back to the real file size');
  const a = list.find((p) => p.file === 'a.jpg');
  assert.equal(a.width, 886);
  assert.equal(a.height, 665);
  assert.equal(a.bytes, 1234);
}));

test('listPictures applies a safe limit, clamps the max at 60 and tolerates an empty or missing folder', () => withDir(async (dir) => {
  for (let i = 0; i < 65; i += 1) writeFileSync(join(dir, `p${String(i).padStart(2, '0')}.jpg`), JPG);
  assert.equal(listPictures(dir, { limit: 2 }).length, 2);
  assert.equal(listPictures(dir, { limit: 0 }).length, 0);
  assert.equal(listPictures(dir, { limit: -5 }).length, 0);
  assert.equal(listPictures(dir, { limit: 999 }).length, 60, 'never more than 60 at once');
  assert.equal(listPictures(dir, { limit: 'nope' }).length, 24, 'bad limits fall back to the default');
  assert.equal(listPictures(dir, { limit: '' }).length, 24, 'an empty limit (?limit=) means the default, not zero');
  assert.equal(listPictures(dir, { limit: '  ' }).length, 24, 'a blank limit means the default too');
  assert.equal(listPictures(dir).length, 24);
  assert.deepEqual(listPictures(join(dir, 'missing')), []);
  assert.deepEqual(listPictures(null), []);
  assert.deepEqual(listPictures(''), []);
}));

test('a corrupt or oddly shaped pictures.json is tolerated and replaced on the next note', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'a.jpg'), JPG);
  writeFileSync(join(dir, PICTURES_INDEX), '{ not json');
  let list = listPictures(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].file, 'a.jpg');
  assert.equal(list[0].source, 'file');
  assert.equal(notePicture(dir, { file: 'a.jpg', prompt: 'fixed', source: 'generated' }), true);
  list = listPictures(dir);
  assert.equal(list[0].prompt, 'fixed');
  assert.equal(list[0].source, 'generated');

  writeFileSync(join(dir, PICTURES_INDEX), JSON.stringify({ version: 1, items: { 'a.jpg': 'nope', '../bad.jpg': { prompt: 'x' }, 'b.png': { prompt: 5, source: 'weird', width: 'wide', createdAt: -4 } } }));
  writeFileSync(join(dir, 'b.png'), JPG);
  list = listPictures(dir);
  assert.equal(list.length, 2, 'an unsafe index key is dropped, the real files stay');
  const a = list.find((p) => p.file === 'a.jpg');
  assert.equal(a.prompt, '');
  assert.equal(a.source, 'file');
  const b = list.find((p) => p.file === 'b.png');
  assert.equal(b.source, 'file');
  assert.equal(b.prompt, '');
  assert.equal(b.width, null);
  assert.ok(b.createdAt > 0, 'a bad createdAt falls back to the file time');
}));

test('pictures.json keeps at most the 200 newest entries', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'p1.jpg'), JPG);
  for (let i = 1; i <= 205; i += 1) notePicture(dir, { file: `p${i}.jpg`, prompt: `picture ${i}`, source: 'generated', createdAt: i });
  const index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  const keys = Object.keys(index.items);
  assert.equal(keys.length, 200);
  assert.equal('p1.jpg' in index.items, false);
  assert.equal('p5.jpg' in index.items, false);
  assert.equal('p6.jpg' in index.items, true);
  assert.equal('p205.jpg' in index.items, true);
  assert.equal(index.items['p205.jpg'].prompt, 'picture 205');
}));

test('findPicture returns safe existing images only and refuses path tricks, links and folders', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'ok.jpg'), JPG);
  mkdirSync(join(dir, 'folder.jpg'));
  assert.equal(findPicture(dir, 'ok.jpg'), join(dir, 'ok.jpg'));
  for (const bad of ['../ok.jpg', 'sub/ok.jpg', 'sub\\ok.jpg', 'ok.jpg\0', '..', '.', '', null, undefined, 42, 'pictures.json', 'notes.txt', 'missing.jpg', 'folder.jpg', 'C:\\Windows\\win.ini']) {
    assert.equal(findPicture(dir, bad), null, `refused: ${String(bad)}`);
  }
  // A link inside the folder that points to a file outside it must be refused.
  const outside = mkdtempSync(join(tmpdir(), 'ultron-out-'));
  try {
    writeFileSync(join(outside, 'secret.jpg'), JPG);
    let linked = false;
    try {
      symlinkSync(join(outside, 'secret.jpg'), join(dir, 'link.jpg'), 'file');
      linked = true;
    } catch {
      // Windows without link rights: the link test is skipped, the rest still runs.
    }
    if (linked) {
      assert.equal(findPicture(dir, 'link.jpg'), null, 'a link that leaves the folder is refused');
      assert.equal(removePicture(dir, 'link.jpg'), false);
      assert.equal(existsSync(join(outside, 'secret.jpg')), true);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}));

test('removePicture deletes the file and its metadata entry, and refuses unsafe names', () => withDir(async (dir) => {
  const parentFile = join(dir, '..', `outside-${process.pid}.jpg`);
  writeFileSync(join(dir, 'keep.jpg'), JPG);
  writeFileSync(join(dir, 'drop.png'), JPG);
  writeFileSync(parentFile, JPG);
  notePicture(dir, { file: 'keep.jpg', prompt: 'keep', source: 'generated', createdAt: 10 });
  notePicture(dir, { file: 'drop.png', prompt: 'drop', source: 'search', createdAt: 20 });

  assert.equal(removePicture(dir, '../outside.jpg'), false);
  assert.equal(removePicture(dir, `../outside-${process.pid}.jpg`), false);
  assert.equal(existsSync(parentFile), true, 'a file outside the folder is never touched');
  assert.equal(removePicture(dir, 'missing.jpg'), false);
  assert.equal(removePicture(dir, 'pictures.json'), false);

  assert.equal(removePicture(dir, 'drop.png'), true);
  assert.equal(existsSync(join(dir, 'drop.png')), false);
  assert.equal(removePicture(dir, 'drop.png'), false, 'a second remove finds nothing');
  const index = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
  assert.equal('drop.png' in index.items, false);
  assert.equal('keep.jpg' in index.items, true);
  assert.deepEqual(listPictures(dir).map((p) => p.file), ['keep.jpg']);
  rmSync(parentFile, { force: true });
}));

test('notePicture never throws on bad input or an unwritable folder', () => withDir(async (dir) => {
  assert.equal(notePicture(null, { file: 'a.jpg' }), false);
  assert.equal(notePicture(dir, null), false);
  assert.equal(notePicture(dir, 'a.jpg'), false);
  assert.equal(notePicture(dir, { file: 'a.jpg\0.jpg' }), false);
  assert.equal(notePicture(123, { file: 'a.jpg' }), false);
  const blocker = join(dir, 'not-a-folder');
  writeFileSync(blocker, 'x');
  assert.equal(notePicture(blocker, { file: 'a.jpg', prompt: 'p' }), false, 'a file where the folder should be does not throw');
  assert.deepEqual(listPictures(blocker), []);
  assert.equal(findPicture(blocker, 'a.jpg'), null);
  assert.equal(removePicture(blocker, 'a.jpg'), false);
}));

test('generateImage and findImage record their saved pictures in the gallery index', () => withDir(async (dir) => {
  const fetchFn = async (url) => {
    if (String(url).startsWith('https://image.pollinations.ai/')) {
      return {
        ok: true, status: 200, statusText: 'OK', url: '',
        headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
        arrayBuffer: async () => JPG,
      };
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const made = await generateImage({ prompt: 'a white Lamborghini', dir, fetchFn, fallbackSearch: false });
  const list = listPictures(dir);
  assert.equal(list.length, 1);
  assert.equal(list[0].file, made.fileName);
  assert.equal(list[0].prompt, 'a white Lamborghini');
  assert.equal(list[0].source, 'generated');
  assert.equal(list[0].bytes, JPG.length);

  const { findImage } = await import('../src/images.js');
  const html = '<a m="{&quot;murl&quot;:&quot;https://cdn.example.org/car.jpg&quot;}"></a>';
  const fetchPhoto = async (url) => {
    if (String(url).startsWith('https://www.bing.com/images/search')) {
      return { ok: true, status: 200, statusText: 'OK', url: '', headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'text/html' : null) }, text: async () => html };
    }
    if (String(url) === 'https://cdn.example.org/car.jpg') {
      return {
        ok: true, status: 200, statusText: 'OK', url: '',
        headers: { get: (n) => (String(n).toLowerCase() === 'content-type' ? 'image/jpeg' : null) },
        arrayBuffer: async () => JPG,
      };
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const found = await findImage({ query: 'lamborghini temerario', dir, fetchFn: fetchPhoto });
  const after = listPictures(dir);
  assert.equal(after.length, 2);
  const photo = after.find((p) => p.file === found.fileName);
  assert.equal(photo.source, 'search');
  assert.equal(photo.prompt, 'lamborghini temerario');
}));

test('an unlisted picture falls back to its file time for ordering', () => withDir(async (dir) => {
  writeFileSync(join(dir, 'old.jpg'), JPG);
  writeFileSync(join(dir, 'new.jpg'), JPG);
  utimesSync(join(dir, 'old.jpg'), new Date(2020, 0, 1), new Date(2020, 0, 1));
  utimesSync(join(dir, 'new.jpg'), new Date(2024, 0, 1), new Date(2024, 0, 1));
  const list = listPictures(dir);
  assert.deepEqual(list.map((p) => p.file), ['new.jpg', 'old.jpg']);
  assert.ok(list[0].createdAt > list[1].createdAt);
}));
