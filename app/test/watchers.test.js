import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { Watchers, globMatch, watcherPrompt } from '../src/watchers.js';

// The watcher joins paths the platform's way ("\dl\new.csv" on Windows), so the
// fake tree and the recorded runs use forward slashes whatever the platform.
const posix = (p) => String(p).replace(/\\/g, '/');

// An in-memory folder tree: folder -> (name -> size).
function fakeFs() {
  const dirs = new Map();
  return {
    put(folder, name, size) {
      const key = posix(folder);
      if (!dirs.has(key)) dirs.set(key, new Map());
      dirs.get(key).set(name, size);
    },
    drop(folder) { dirs.delete(posix(folder)); },
    listFn: (folder) => {
      const key = posix(folder);
      if (!dirs.has(key)) throw Object.assign(new Error(`ENOENT: no such file or directory, scandir '${folder}'`), { code: 'ENOENT' });
      return [...dirs.get(key).keys()];
    },
    statFn: (path) => {
      const p = posix(path);
      const size = dirs.get(posix(dirname(p)))?.get(basename(p));
      if (size === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { size };
    },
  };
}

function setup({ maxPerHour, run, fs = fakeFs(), file = join(mkdtempSync(join(tmpdir(), 'ultron-watch-')), 'watchers.json') } = {}) {
  let now = Date.parse('2026-12-14T15:00:00Z');
  const runs = [];
  const notes = [];
  const w = new Watchers({
    file,
    listFn: fs.listFn,
    statFn: fs.statFn,
    now: () => now,
    run: run || (async (watcher, files) => { runs.push({ title: watcher.title, files: files.map(posix) }); return { chatId: 'chat-1', text: `Logged ${files.length} file(s).` }; }),
    notify: (n) => notes.push(n),
    log: () => {},
    ...(maxPerHour ? { maxPerHour } : {}),
  });
  return { w, fs, runs, notes, file, later: (ms) => { now += ms; } };
}

test('files already there do not trigger', async () => {
  const { w, fs, runs } = setup({ fs: (() => { const f = fakeFs(); f.put('/dl', 'old.csv', 10); return f; })() });
  w.add({ title: 'Exports', folder: '/dl', instructions: 'Add each row to my notes.' });
  for (let i = 0; i < 3; i += 1) await w.tick();
  assert.deepEqual(runs, []);
});

test('a new file triggers once it stops growing, and only once', async () => {
  const { w, fs, runs, notes } = setup({ fs: (() => { const f = fakeFs(); f.put('/dl', 'old.csv', 10); return f; })() });
  w.add({ title: 'Exports', folder: '/dl', instructions: 'Add each row to my notes.' });
  fs.put('/dl', 'new.csv', 100);
  await w.tick();
  assert.equal(runs.length, 0, 'first sight: wait for it to finish arriving');
  fs.put('/dl', 'new.csv', 200);
  await w.tick();
  assert.equal(runs.length, 0, 'still growing');
  await w.tick();
  assert.deepEqual(runs, [{ title: 'Exports', files: ['/dl/new.csv'] }]);
  await w.tick();
  await w.tick();
  assert.equal(runs.length, 1);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Exports');
  assert.match(notes[0].text, /Logged 1 file/);
  const [view] = w.list();
  assert.equal(view.lastRun.ok, true);
  assert.deepEqual(view.lastRun.files, ['new.csv']);
  assert.equal(view.chatId, 'chat-1', 'the next run continues in the same chat');
});

test('the pattern filters names, and temporary download files never trigger', async () => {
  assert.equal(globMatch('*.csv', 'Sales.CSV'), true);
  assert.equal(globMatch('sales_??.xlsx', 'sales_01.xlsx'), true);
  assert.equal(globMatch('sales_??.xlsx', 'sales_001.xlsx'), false);
  assert.equal(globMatch('*.csv; *.xlsx', 'a.xlsx'), true);
  assert.equal(globMatch('*.csv', 'a.csv.bak'), false);
  assert.equal(globMatch('a+b(1).csv', 'a+b(1).csv'), true, 'other characters are literal');

  const { w, fs, runs } = setup({ fs: (() => { const f = fakeFs(); f.put('/dl', 'keep.txt', 1); f.put('/v', 'seed.txt', 1); return f; })() });
  w.add({ title: 'Sheets', folder: '/dl', pattern: '*.csv, sales_??.xlsx', instructions: 'Import.' });
  w.add({ title: 'Anything', folder: '/v', pattern: '*', instructions: 'Look.' });
  for (const [name, size] of [['a.txt', 1], ['b.CSV', 2], ['sales_01.xlsx', 3], ['sales_001.xlsx', 4]]) fs.put('/dl', name, size);
  for (const name of ['clip.mp4.crdownload', 'big.zip.part', 'x.tmp', '~$book.xlsx', '.hidden']) fs.put('/v', name, 5);
  await w.tick();
  await w.tick();
  await w.tick();
  assert.deepEqual(runs.map((r) => [r.title, r.files.slice().sort()]), [['Sheets', ['/dl/b.CSV', '/dl/sales_01.xlsx']]]);
});

test('files the run itself wrote do not trigger it again, but outside arrivals still do', async () => {
  const fs = fakeFs();
  fs.put('/dl', 'seed.txt', 1);
  const runs = [];
  const { w } = setup({
    fs,
    run: async (watcher, files) => {
      runs.push(files.map(posix));
      fs.put('/dl', 'summary.csv', 50); // Ultron writes its result next to the input
      return { chatId: 'c', text: 'NOTHING_TO_REPORT' };
    },
  });
  w.add({ title: 'Exports', folder: '/dl', instructions: 'Summarize.' });
  fs.put('/dl', 'in.csv', 10);
  await w.tick();
  fs.put('/dl', 'late.csv', 7); // arrives from outside just before the run
  await w.tick(); // in.csv is stable: runs; late.csv is still being watched
  assert.deepEqual(runs, [['/dl/in.csv']]);
  await w.tick(); // late.csv is now stable
  assert.deepEqual(runs, [['/dl/in.csv'], ['/dl/late.csv']]);
  for (let i = 0; i < 3; i += 1) await w.tick();
  assert.equal(runs.length, 2, 'summary.csv, written by a run, never triggers');
});

test('the hourly cap holds, sir is told once, and it lifts after the hour', async () => {
  const { w, fs, runs, notes, later } = setup({ maxPerHour: 2, fs: (() => { const f = fakeFs(); f.put('/dl', 'x', 0); return f; })() });
  w.add({ title: 'Exports', folder: '/dl', instructions: 'Add to notes.' });
  const arrive = async (name) => {
    fs.put('/dl', name, 9);
    await w.tick();
    await w.tick();
    later(60_000);
  };
  await arrive('1.csv');
  await arrive('2.csv');
  await arrive('3.csv');
  await arrive('4.csv');
  assert.deepEqual(runs.map((r) => r.files[0]), ['/dl/1.csv', '/dl/2.csv']);
  const capped = notes.filter((n) => /more than 2 new files this hour/.test(n.text));
  assert.equal(capped.length, 1, 'one note, not one per file');
  assert.match(capped[0].text, /3\.csv/);
  later(60 * 60_000);
  await arrive('5.csv');
  assert.equal(runs.at(-1).files[0], '/dl/5.csv');
});

test('a run cut short by shutdown leaves its files for the next start', async () => {
  const fs = fakeFs();
  fs.put('/dl', 'seed.txt', 1);
  let calls = 0;
  const { w, runs } = setup({
    fs,
    run: async (watcher, files) => {
      calls += 1;
      if (calls === 1) return { interrupted: true, chatId: 'c1' };
      runs.push({ title: watcher.title, files: files.map(posix) });
      return { chatId: 'c1', text: 'Logged.' };
    },
  });
  w.add({ title: 'Exports', folder: '/dl', instructions: 'Add to notes.' });
  fs.put('/dl', 'in.csv', 10);
  await w.tick(); // first sight: still arriving
  const cut = await w.tick(); // stable: run starts, then shutdown interrupts it
  assert.deepEqual(cut, { ran: false, interrupted: true });
  const kept = w.get('Exports');
  assert.equal(kept.lastRun, null, 'an interrupted run is not recorded as finished');
  assert.equal(kept.chatId, 'c1', 'the chat it started is kept');
  await w.tick(); // seen again for the first time
  await w.tick(); // stable again: retried
  assert.deepEqual(runs, [{ title: 'Exports', files: ['/dl/in.csv'] }]);
  await w.tick();
  assert.equal(runs.length, 1, 'and then only once');
});

test('a file chosen by a run that crashed is not run again after restart', async () => {
  const fs = fakeFs();
  fs.put('/dl', 'seed.txt', 1);
  const first = setup({ fs, run: () => new Promise(() => {}) });
  first.w.add({ title: 'Exports', folder: '/dl', instructions: 'Add to notes.' });
  fs.put('/dl', 'new.csv', 10);
  await first.w.tick();
  first.w.tick(); // stable: the run starts and never finishes (a crash)
  await new Promise((r) => setImmediate(r));
  const second = setup({ fs, file: first.file });
  await second.w.tick();
  await second.w.tick();
  assert.deepEqual(second.runs, [], 'the crashed run already claimed the file');
});

test('damaged saved watcher data is cleaned up instead of breaking polling', async () => {
  const fs = fakeFs();
  fs.put('/dl', 'old.txt', 1);
  const file = join(mkdtempSync(join(tmpdir(), 'ultron-watch-')), 'watchers.json');
  writeFileSync(file, JSON.stringify([
    { id: 'w1', title: 'Exports', folder: '/dl', instructions: 'x', seen: null, pending: null, runTimes: 'bad', pattern: '' },
    { id: 'bad', title: 'No folder' },
  ]));
  const { w, runs } = setup({ fs, file });
  const list = w.list();
  assert.deepEqual(list.map((v) => v.title), ['Exports']);
  assert.equal(list[0].pattern, '*');
  await w.tick();
  assert.equal(w.get('Exports').error, null);
  assert.deepEqual(runs, []);
});

test('watchers survive a restart, including a file that was still arriving', async () => {
  const fs = fakeFs();
  fs.put('/dl', 'old.csv', 1);
  const first = setup({ fs });
  first.w.add({ title: 'Exports', folder: '/dl', instructions: 'Add to notes.' });
  fs.put('/dl', 'new.csv', 30);
  await first.w.tick(); // seen once, waiting
  const second = setup({ fs, file: first.file });
  assert.deepEqual(second.w.list().map((v) => v.title), ['Exports']);
  await second.w.tick();
  assert.deepEqual(second.runs, [{ title: 'Exports', files: ['/dl/new.csv'] }]);
  await second.w.tick();
  assert.equal(second.runs.length, 1, 'old.csv stays seen');
});

test('one run at a time', async () => {
  let release;
  const fs = fakeFs();
  fs.put('/a', 'seed', 1);
  fs.put('/b', 'seed', 1);
  const runs = [];
  const { w } = setup({ fs, run: (watcher, files) => { runs.push(posix(files[0])); return new Promise((r) => { release = () => r({ text: 'done' }); }); } });
  w.add({ title: 'A', folder: '/a', instructions: 'x' });
  w.add({ title: 'B', folder: '/b', instructions: 'y' });
  fs.put('/a', '1.csv', 5);
  fs.put('/b', '2.csv', 5);
  await w.tick();
  const running = w.tick(); // starts A's run and waits for it
  await new Promise((r) => setImmediate(r));
  await w.tick(); // B must wait while A runs
  assert.deepEqual(runs, ['/a/1.csv']);
  release();
  await running;
  const second = w.tick();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(runs, ['/a/1.csv', '/b/2.csv']);
  release();
  await second;
});

test('adding checks its input, and a folder that goes away is reported, not fatal', async () => {
  const { w, fs } = setup();
  fs.put('/dl', 'a', 1);
  assert.throws(() => w.add({ title: 'X', folder: '/nope', instructions: 'y' }), /folder/i);
  assert.throws(() => w.add({ title: '', folder: '/dl', instructions: 'y' }), /name/i);
  assert.throws(() => w.add({ title: 'X', folder: '/dl', instructions: '  ' }), /instructions/i);
  w.add({ title: 'Exports', folder: '/dl', instructions: 'y' });
  assert.throws(() => w.add({ title: 'exports', folder: '/dl', instructions: 'y' }), /already/i);
  for (let i = 0; i < 9; i += 1) w.add({ title: `W${i}`, folder: '/dl', instructions: 'y' });
  assert.throws(() => w.add({ title: 'Eleventh', folder: '/dl', instructions: 'y' }), /10/);
  fs.drop('/dl');
  await w.tick();
  assert.match(w.list().find((v) => v.title === 'Exports').error, /Can't read the folder/);
  fs.put('/dl', 'a', 1);
  await w.tick();
  assert.equal(w.list().find((v) => v.title === 'Exports').error, null);
  assert.equal(w.remove('EXPORTS'), true);
  assert.equal(w.remove('Exports'), false);
  assert.equal(w.list().length, 9);
});

test('the watcher prompt names the file, repeats the rules and the task', () => {
  const p = watcherPrompt({ title: 'Exports', instructions: 'Add each row to my notes.', lastRun: null }, ['C:\\Users\\sir\\Downloads\\sales.csv']);
  assert.match(p, /^\[Watcher "Exports"\] A new file arrived: C:\\Users\\sir\\Downloads\\sales\.csv/);
  assert.match(p, /on your own/);
  assert.match(p, /ask_sir/);
  assert.match(p, /NOTHING_TO_REPORT/);
  assert.match(p, /Task: Add each row to my notes\.$/);
  const two = watcherPrompt({ title: 'Exports', instructions: 'x', lastRun: null }, ['a.csv', 'b.csv']);
  assert.match(two, /New files arrived:\n- a\.csv\n- b\.csv/);
});

test('in HACK MODE the watcher prompt carries the HACK MODE rules', () => {
  const w = { title: 'Exports', instructions: 'Add each row to my notes.', lastRun: null };
  const plain = watcherPrompt(w, ['a.csv']);
  assert.match(plain, /off-limits/);
  assert.doesNotMatch(plain, /HACK MODE/);
  const hack = watcherPrompt(w, ['a.csv'], { hack: true });
  assert.match(hack, /^\[Watcher "Exports"\] A new file arrived: a\.csv/);
  assert.match(hack, /HACK MODE is on/);
  assert.doesNotMatch(hack, /off-limits/);
  for (const re of [/on your own/, /ask_sir/, /NOTHING_TO_REPORT/, /Task: Add each row to my notes\.$/]) assert.match(hack, re);
  assert.match(watcherPrompt(w, ['a.csv'], { rules: ['Only this.'] }), /arrived: a\.csv\nOnly this\.\n/);
});

test('an idle watcher does not rewrite its file', async () => {
  const fs = fakeFs();
  for (let i = 0; i < 500; i += 1) fs.put('/dl', `old-${i}.csv`, i);
  const { w, file } = setup({ fs });
  w.add({ title: 'Exports', folder: '/dl', instructions: 'Add to notes.' });
  await w.tick();
  const before = statSync(file);
  const text = readFileSync(file, 'utf8');
  for (let i = 0; i < 5; i += 1) await w.tick();
  const after = statSync(file);
  assert.equal(after.mtimeMs, before.mtimeMs, 'nothing changed, nothing written');
  assert.equal(after.ino, before.ino);
  assert.equal(readFileSync(file, 'utf8'), text);
  fs.put('/dl', 'new.csv', 1);
  await w.tick();
  assert.notEqual(statSync(file).mtimeMs, before.mtimeMs, 'a new file is noted');
});
