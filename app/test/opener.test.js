import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { findBrowser, openTarget, toWebUrl } from '../src/opener.js';

// A stand-in process: records the command, says it started, and exits with code 0.
function fakeSpawn({ code = 0, error = null, hang = false, seen = [], out = '' } = {}) {
  const fn = (cmd, args, opts) => {
    seen.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.unref = () => {};
    child.stderr = new EventEmitter();
    child.stdout = new EventEmitter();
    setImmediate(() => {
      if (error) {
        child.emit('error', error);
        return;
      }
      if (out) child.stdout.emit('data', Buffer.from(out));
      child.emit('spawn');
      if (!hang) child.emit('exit', code);
    });
    return child;
  };
  fn.seen = seen;
  return fn;
}

const WIN_ENV = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\sam\\AppData\\Local' };
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

test('toWebUrl turns site names, domains and local addresses into safe web addresses', () => {
  assert.equal(toWebUrl('youtube'), 'https://www.youtube.com/');
  assert.equal(toWebUrl('YouTube'), 'https://www.youtube.com/');
  assert.equal(toWebUrl('youtube.com'), 'https://youtube.com/');
  assert.equal(toWebUrl('www.youtube.com/watch?v=abc&t=1'), 'https://www.youtube.com/watch?v=abc&t=1');
  assert.equal(toWebUrl('http://example.com/a b'), 'http://example.com/a%20b');
  assert.equal(toWebUrl('https://example.com/x?q=1'), 'https://example.com/x?q=1');
  assert.equal(toWebUrl('localhost:5173'), 'http://localhost:5173');
  assert.equal(toWebUrl('127.0.0.1:8080/app'), 'http://127.0.0.1:8080/app');
  assert.equal(toWebUrl('example.com:8443/app'), 'https://example.com:8443/app');
  assert.equal(toWebUrl('youtube.com/results?search_query=lofi hip hop'), 'https://youtube.com/results?search_query=lofi%20hip%20hop');
  assert.equal(toWebUrl('yt music'), 'https://music.youtube.com/');
  assert.equal(toWebUrl('youtube music'), 'https://music.youtube.com/');
});

test('toWebUrl leaves files, app links and unsafe schemes alone', () => {
  for (const raw of ['', '   ', 'notes.txt', 'report.pdf', 'C:\\Users\\sam\\a.txt', 'file:///C:/a.txt', 'javascript:alert(1)', 'ms-msdt:/id', 'data:text/html,hi', 'spotify:track:123', 'not a url', 'x'.repeat(2001)]) {
    assert.equal(toWebUrl(raw), null, raw.slice(0, 40));
  }
  assert.equal(toWebUrl('https://'), null);
});

test('findBrowser finds Chrome and Edge and returns null when they are missing', () => {
  assert.equal(findBrowser('chrome', { platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME }).exe, CHROME);
  assert.equal(findBrowser('Google Chrome', { platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME }).label, 'Google Chrome');
  assert.equal(findBrowser('msedge', { platform: 'win32', env: WIN_ENV, exists: (p) => p === EDGE }).exe, EDGE);
  assert.equal(findBrowser('default', { platform: 'win32', env: WIN_ENV, exists: () => false }).kind, 'default');
  assert.equal(findBrowser('chrome', { platform: 'win32', env: WIN_ENV, exists: () => false }), null);
  assert.equal(findBrowser('netscape', { platform: 'win32', env: WIN_ENV, exists: () => false }), null);
});

test('openTarget opens a site in the default browser', async () => {
  const spawnFn = fakeSpawn();
  const r = await openTarget({ target: 'youtube.com', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn, cwd: 'C:\\Work' });
  assert.deepEqual(r, { kind: 'url', target: 'https://youtube.com/', where: 'the default browser' });
  assert.equal(spawnFn.seen.length, 1);
  assert.equal(spawnFn.seen[0].cmd, 'explorer.exe');
  assert.deepEqual(spawnFn.seen[0].args, ['https://youtube.com/']);
});

test('openTarget opens a site in the chosen browser', async () => {
  const spawnFn = fakeSpawn();
  const r = await openTarget({ target: 'youtube', app: 'chrome', platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME, spawnFn });
  assert.deepEqual(r, { kind: 'url', target: 'https://www.youtube.com/', where: 'Google Chrome' });
  assert.equal(spawnFn.seen[0].cmd, CHROME);
  assert.deepEqual(spawnFn.seen[0].args, ['https://www.youtube.com/']);

  const local = fakeSpawn();
  const l = await openTarget({ target: 'localhost:5173', app: 'edge', platform: 'win32', env: WIN_ENV, exists: (p) => p === EDGE, spawnFn: local });
  assert.equal(l.target, 'http://localhost:5173');
  assert.equal(local.seen[0].cmd, EDGE);
  assert.deepEqual(local.seen[0].args, ['http://localhost:5173']);
});

test('openTarget opens apps and app links by name', async () => {
  const spawnFn = fakeSpawn();
  const r = await openTarget({ target: 'notepad', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn, cwd: 'C:\\Work' });
  assert.deepEqual(r, { kind: 'app', target: 'notepad', where: 'Windows' });
  const started = spawnFn.seen.find((s) => s.cmd === 'cmd.exe');
  assert.deepEqual(started.args, ['/c', 'start', '', 'notepad']);
  assert.ok(spawnFn.seen.some((s) => s.cmd === 'where.exe'), 'checks that the app exists first');

  const link = fakeSpawn();
  const s = await openTarget({ target: 'spotify:', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: link });
  assert.deepEqual(s, { kind: 'link', target: 'spotify:', where: 'Windows' });
  assert.deepEqual(link.seen[0].args, ['/c', 'start', '', 'spotify:']);

  const browser = fakeSpawn();
  const b = await openTarget({ target: 'chrome', platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME, spawnFn: browser });
  assert.deepEqual(b, { kind: 'app', target: 'chrome', where: 'Google Chrome' });
  assert.equal(browser.seen[0].cmd, CHROME);
});

test('openTarget opens an existing file with its default app and refuses program files', async () => {
  const spawnFn = fakeSpawn();
  const pdf = 'C:\\Work\\notes.pdf';
  const r = await openTarget({ target: 'notes.pdf', platform: 'win32', env: WIN_ENV, exists: (p) => p === pdf, spawnFn, cwd: 'C:\\Work' });
  assert.deepEqual(r, { kind: 'file', target: pdf, where: 'its default app' });
  assert.equal(spawnFn.seen[0].cmd, 'explorer.exe');
  assert.deepEqual(spawnFn.seen[0].args, [pdf]);

  const exe = 'C:\\Work\\setup.exe';
  const bad = fakeSpawn();
  await assert.rejects(openTarget({ target: exe, platform: 'win32', env: WIN_ENV, exists: () => true, spawnFn: bad }), /program or script file/);
  assert.equal(bad.seen.length, 0, 'a program file is never launched');
});

test('openTarget refuses unknown browsers and unsafe targets', async () => {
  const spawnFn = fakeSpawn();
  await assert.rejects(
    openTarget({ target: 'youtube.com', app: 'netscape', platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME, spawnFn }),
    /no browser called "netscape" on this PC\. Browsers found: Google Chrome\./,
  );
  await assert.rejects(openTarget({ target: 'javascript:alert(1)', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn }), /not safe to open/);
  await assert.rejects(openTarget({ target: 'file:///C:/Windows/System32/calc.exe', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn }), /not safe to open/);
  await assert.rejects(openTarget({ target: 'notepad & calc', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn, cwd: 'C:\\Work' }), /not a web address, an app name, or a file/);
  await assert.rejects(openTarget({ target: '   ', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn }), /Give a website, app or file to open/);
  await assert.rejects(openTarget({ target: 'mailto:a@b.com & calc', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn }), /not safe in a link/);
  assert.equal(spawnFn.seen.length, 0, 'nothing was started');
});

test('openTarget reports a failed system launch as an error', async () => {
  const base = fakeSpawn();
  const failing = (cmd, args, opts) => {
    if (cmd !== 'cmd.exe') return base(cmd, args, opts);
    base.seen.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.unref = () => {};
    child.stderr = new EventEmitter();
    setImmediate(() => child.emit('error', new Error('spawn cmd.exe ENOENT')));
    return child;
  };
  await assert.rejects(openTarget({ target: 'notepad', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: failing, cwd: 'C:\\Work' }), /Could not start cmd\.exe: spawn cmd\.exe ENOENT/);
});

test('openTarget says plainly when a file or app is missing, and when app does not match the target', async () => {
  const none = fakeSpawn();
  await assert.rejects(openTarget({ target: 'report.pdf', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: none, cwd: 'C:\\Work' }), /couldn't find a file at C:\\Work\\report\.pdf/);
  for (const missing of ['tool.jar', 'script.vbs', 'app.msc', 'deck.psd1']) {
    assert.equal(toWebUrl(missing), null, missing);
    await assert.rejects(openTarget({ target: missing, platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: none, cwd: 'C:\\Work' }), /couldn't find a file at/, missing);
  }
  assert.equal(none.seen.length, 0, 'missing program files never open as a website');
  await assert.rejects(openTarget({ target: 'C:\\Work\\missing\\notes.txt', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: none, cwd: 'C:\\Work' }), /couldn't find a file at/);
  await assert.rejects(openTarget({ target: '~/missing', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: none, home: 'C:\\Users\\sam' }), /couldn't find a file at/);
  assert.equal(none.seen.length, 0, 'nothing was started for missing files');

  const nope = fakeSpawn({ code: 1 }); // where.exe and reg.exe fail: no such app
  await assert.rejects(openTarget({ target: 'zznotanapp', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: nope, cwd: 'C:\\Work' }), /couldn't find an app called "zznotanapp" on this PC/);
  assert.equal(nope.seen.some((s) => s.cmd === 'cmd.exe'), false, 'nothing is started for an unknown app');

  const lnk = fakeSpawn();
  const shortcut = 'C:\\Work\\evil.lnk';
  await assert.rejects(openTarget({ target: shortcut, platform: 'win32', env: WIN_ENV, exists: (p) => p === shortcut, spawnFn: lnk }), /program or script file/);
  assert.equal(lnk.seen.length, 0, 'a shortcut file is never launched');

  const wrong = fakeSpawn();
  await assert.rejects(
    openTarget({ target: 'notepad', app: 'chrome', platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME, spawnFn: wrong, cwd: 'C:\\Work' }),
    /"notepad" is an app name, so app "chrome" was not used/,
  );
  assert.equal(wrong.seen.length, 0, 'the app name is not silently ignored');
});

test('openTarget uses the system commands on macOS and Linux', async () => {
  const mac = fakeSpawn();
  const m = await openTarget({ target: 'youtube.com', platform: 'darwin', env: {}, exists: () => false, spawnFn: mac });
  assert.equal(m.where, 'the default browser');
  assert.equal(mac.seen[0].cmd, 'open');
  assert.deepEqual(mac.seen[0].args, ['https://youtube.com/']);

  const linux = fakeSpawn();
  const l = await openTarget({ target: 'youtube.com', throwApp: undefined, platform: 'linux', env: {}, exists: () => false, spawnFn: linux });
  assert.equal(linux.seen[0].cmd, 'xdg-open');
  assert.deepEqual(linux.seen[0].args, ['https://youtube.com/']);
  assert.equal(l.kind, 'url');
});

test('openTarget handles host:port sites, known folders, folders with dots and program files', async () => {
  const hostPort = fakeSpawn();
  const h = await openTarget({ target: 'example.com:8443/app', app: 'chrome', platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME, spawnFn: hostPort });
  assert.deepEqual(h, { kind: 'url', target: 'https://example.com:8443/app', where: 'Google Chrome' });
  assert.equal(hostPort.seen[0].cmd, CHROME);

  const home = 'C:\\Users\\sam';
  const notes = `${home}\\Desktop\\notes.txt`;
  const folder = fakeSpawn();
  const f = await openTarget({ target: 'Desktop\\notes.txt', platform: 'win32', env: WIN_ENV, home, exists: (p) => p === notes, spawnFn: folder });
  assert.deepEqual(f, { kind: 'file', target: notes, where: 'its default app' });
  assert.deepEqual(folder.seen[0].args, [notes]);

  const downloads = `${home}\\Downloads`;
  const dir = fakeSpawn();
  const d = await openTarget({ target: 'downloads', platform: 'win32', env: WIN_ENV, home, exists: (p) => p === downloads, isDir: (p) => p === downloads, spawnFn: dir });
  assert.deepEqual(d, { kind: 'file', target: downloads, where: 'its default app' });
  assert.deepEqual(dir.seen[0].args, [downloads]);

  const lib = `${home}\\Documents\\tools.js`;
  const jsDir = fakeSpawn();
  const j = await openTarget({ target: lib, platform: 'win32', env: WIN_ENV, home, exists: (p) => p === lib, isDir: () => true, spawnFn: jsDir });
  assert.equal(j.kind, 'file', 'a folder named .js is a folder, not a blocked script');
  assert.deepEqual(jsDir.seen[0].args, [lib]);

  for (const script of ['C:\\Work\\run.py', 'C:\\Work\\tool.jar', 'C:\\Work\\setup.bat']) {
    const bad = fakeSpawn();
    await assert.rejects(openTarget({ target: script, platform: 'win32', env: WIN_ENV, exists: (p) => p === script, spawnFn: bad }), /program or script file/, script);
    assert.equal(bad.seen.length, 0, `nothing ran for ${script}`);
  }
});

test('openTarget starts everyday app names with their real program and uses app aliases for files', async () => {
  const calc = fakeSpawn();
  const c = await openTarget({ target: 'the calculator app', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: calc });
  assert.deepEqual(c, { kind: 'app', target: 'the calculator app', where: 'Windows' });
  assert.ok(calc.seen.some((s) => s.cmd === 'where.exe' && s.args[0] === 'calc.exe'), 'resolves the calculator alias first');
  assert.deepEqual(calc.seen.find((s) => s.cmd === 'cmd.exe').args, ['/c', 'start', '', 'calc.exe']);

  const explorer = fakeSpawn();
  await openTarget({ target: 'File Explorer window', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: explorer });
  assert.deepEqual(explorer.seen.find((s) => s.cmd === 'cmd.exe').args, ['/c', 'start', '', 'explorer.exe']);

  const doc = 'C:\\Work\\letter.docx';
  const word = fakeSpawn({ out: 'C:\\Program Files\\Microsoft Office\\WINWORD.EXE\r\n' });
  const w = await openTarget({ target: doc, app: 'word', platform: 'win32', env: WIN_ENV, exists: (p) => p === doc, spawnFn: word });
  assert.deepEqual(w, { kind: 'file', target: doc, where: 'word' });
  assert.ok(word.seen.some((s) => s.cmd === 'where.exe' && s.args[0] === 'winword.exe'));
  assert.deepEqual(word.seen.find((s) => s.cmd === 'C:\\Program Files\\Microsoft Office\\WINWORD.EXE').args, [doc]);
});

test('openTarget says plainly when a known browser is not installed or a missing file has a path hint', async () => {
  const none = fakeSpawn();
  await assert.rejects(
    openTarget({ target: 'example.com', app: 'chrome', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: none }),
    /no browser called "chrome" on this PC/,
  );
  await assert.rejects(
    openTarget({ target: 'youtube', app: 'edge', platform: 'win32', env: WIN_ENV, exists: (p) => p === CHROME, spawnFn: none }),
    /no browser called "edge" on this PC\. Browsers found: Google Chrome\./,
  );
  await assert.rejects(
    openTarget({ target: 'missing\\report.txt', platform: 'win32', env: WIN_ENV, exists: () => false, spawnFn: none, cwd: 'C:\\Work' }),
    /couldn't find a file at/,
  );
  assert.equal(none.seen.length, 0);
});
