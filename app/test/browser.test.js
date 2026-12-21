import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { normalizeUrl, normalizeKeyCombo, toFileUrl, browserLaunchOptions, browserExecutable, cutAtLine, UltronBrowser } from '../src/browser.js';

test('addresses: web, local servers and files all become URLs', () => {
  const cases = [
    ['example.com', 'https://example.com'],
    ['https://example.com/chart', 'https://example.com/chart'],
    ['localhost:5173', 'http://localhost:5173'],
    ['127.0.0.1:3000/app', 'http://127.0.0.1:3000/app'],
    ['file:///C:/x/index.html', 'file:///C:/x/index.html'],
    ['about:blank', 'about:blank'],
  ];
  for (const [input, want] of cases) assert.equal(normalizeUrl(input), want, input);
  assert.equal(normalizeUrl('best coffee beans'), 'https://www.bing.com/search?q=best%20coffee%20beans', 'free text searches the web');
  assert.equal(normalizeUrl('weather'), 'https://www.bing.com/search?q=weather', 'a bare word searches the web');
  assert.equal(normalizeUrl('example.com'), 'https://example.com', 'a bare dot name is a host');
  assert.throws(() => normalizeUrl('   '), /url|path/i);
});

test('key combos are normalized for the browser: aliases, letters and function keys', () => {
  assert.equal(normalizeKeyCombo('ctrl+shift+tab'), 'Control+Shift+Tab');
  assert.equal(normalizeKeyCombo('escape'), 'Escape');
  assert.equal(normalizeKeyCombo('esc'), 'Escape');
  assert.equal(normalizeKeyCombo('enter'), 'Enter');
  assert.equal(normalizeKeyCombo('f5'), 'F5');
  assert.equal(normalizeKeyCombo('cmd+s'), 'Meta+s');
  assert.equal(normalizeKeyCombo('win+d'), 'Meta+d');
  assert.equal(normalizeKeyCombo('space'), 'Space');
  assert.equal(normalizeKeyCombo(''), '');
});

test('Windows and Unix file paths become file URLs', () => {
  assert.equal(toFileUrl('C:\\Users\\sam\\Ultron Workspace\\app\\index.html'), 'file:///C:/Users/sam/Ultron%20Workspace/app/index.html');
  assert.equal(toFileUrl('/home/sam/site/index.html'), 'file:///home/sam/site/index.html');
  assert.equal(normalizeUrl('C:\\Users\\sam\\Desktop\\test.html'), 'file:///C:/Users/sam/Desktop/test.html');
});

test('the browser is Edge on Windows, Chrome elsewhere, unless a path is given', () => {
  assert.equal(browserLaunchOptions('win32', {}).channel, 'msedge');
  assert.equal(browserLaunchOptions('darwin', {}).channel, 'chrome');
  assert.deepEqual(browserLaunchOptions('linux', { ULTRON_BROWSER_PATH: '/opt/x/chrome' }).executablePath, '/opt/x/chrome');
});

test('a long read is cut on a whole line', () => {
  assert.equal(cutAtLine('short', 100), 'short');
  assert.equal(cutAtLine('- a [ref=e1]\n- b [ref=e2]\n- c [ref=e3]', 30), '- a [ref=e1]\n- b [ref=e2]');
  assert.equal(cutAtLine('x'.repeat(50), 10), 'x'.repeat(10), 'one long line is cut where it must be');
});

// ---- integration: drive a real browser: Chromium where the test image has one, Edge on
// Windows (headless, with throwaway profiles). Skipped where neither is installed.
const CHROMIUM = '/opt/pw-browsers/chromium';
const EXE = existsSync(CHROMIUM) ? CHROMIUM : process.platform === 'win32' ? browserExecutable() : null;
const noBrowser = !EXE && 'no Chromium or Edge here';

const PAGE = `<!doctype html><html><head><title>Ultron test page</title></head><body>
<h1>Photo lab</h1>
<button id="go" onclick="document.getElementById('out').textContent='clicked ' + (++window.n)">Run report</button>
<input id="sym" placeholder="Topic">
<p id="out">idle</p>
<div style="height:3000px"></div>
<script>window.n = 0; console.log('lab ready'); document.getElementById('sym').addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('out').textContent = 'topic ' + e.target.value; });</script>
</body></html>`;

async function withBrowser(fn, page = PAGE) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-browser-'));
  const html = join(dir, 'lab.html');
  writeFileSync(html, page);
  const b = new UltronBrowser({ profileDir: join(dir, 'profile'), launchOptions: { executablePath: EXE } });
  try {
    await fn(b, html);
  } finally {
    await b.close();
    // Windows may hold the profile a moment after the browser exits
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
const out = (b) => b.evaluate("document.getElementById('out').textContent");

test('opens a local file, reads it, and clicks by selector', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  const st = await b.open(html);
  assert.equal(st.title, 'Ultron test page');
  assert.match(st.url, /^file:\/\/.*lab\.html$/);
  const page = await b.read();
  assert.match(page.snapshot, /heading "Photo lab"/);
  assert.match(page.snapshot, /button "Run report" \[ref=e\d+\]/);
  assert.equal(page.cut, false);
  const plain = await b.read({ mode: 'text' });
  assert.match(plain.text, /Photo lab/);
  assert.equal(plain.snapshot, undefined, 'text mode builds no snapshot');
  await b.click({ selector: 'role=button[name="Run report"]' });
  assert.equal(await out(b), 'clicked 1');
}));

test('clicks and types by ref from the latest read; a stale ref fails at once', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const snap = (await b.read()).snapshot;
  const button = snap.match(/button "Run report" \[ref=(\w+)\]/)[1];
  const field = snap.match(/textbox "Topic" \[ref=(\w+)\]/)[1];
  await b.click({ ref: button });
  assert.equal(await out(b), 'clicked 1');
  await b.click({ ref: `[ref=${button}]` });
  assert.equal(await out(b), 'clicked 2', 'the ref as copied from the snapshot works too');
  await b.type({ ref: field, text: 'abc', submit: true });
  assert.equal(await out(b), 'topic abc');
  await b.reload();
  const t0 = Date.now();
  await assert.rejects(b.click({ ref: button }), /read the page again/);
  assert.ok(Date.now() - t0 < 5000, 'no waiting out a timeout for a ref that is gone');
}));

test('types into a field and presses Enter; console messages are kept', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.type({ selector: '#sym', text: 'abc', submit: true });
  assert.equal(await out(b), 'topic abc');
  assert.ok(b.consoleLog().some((m) => m.text === 'lab ready'));
}));

const SEARCH_PAGE = `<!doctype html><html><head><title>Search lab</title></head><body>
<form id="f"><input id="q" type="search" name="q" placeholder="Search"></form>
<p id="out">idle</p>
<script>
document.getElementById('f').addEventListener('submit', (e) => {
  e.preventDefault();
  document.getElementById('out').textContent = 'search ' + document.getElementById('q').value;
});
</script></body></html>`;

test('typing with a bad selector falls back to the page search field and submits', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.type({ selector: '#does-not-exist', text: 'lamborghini temerario', submit: true });
  assert.equal(await out(b), 'search lamborghini temerario');
  assert.equal(await b.evaluate("document.getElementById('q').value"), 'lamborghini temerario');
}, SEARCH_PAGE));

test('typing at a visible non-input selector falls back to the page search field', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.type({ selector: '#out', text: 'lamborghini temerario', submit: true });
  assert.equal(await out(b), 'search lamborghini temerario');
  assert.equal(await b.evaluate("document.getElementById('q').value"), 'lamborghini temerario');
}, SEARCH_PAGE));

test('typing at a visible non-input selector on a page with no field fails clearly', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await assert.rejects(b.type({ selector: 'p', text: 'hello', submit: true }), /not a text field.*no text field to type into/);
}, '<!doctype html><html><head><title>No fields</title></head><body><p>Just text</p></body></html>'));

test('typing with no target focuses an unfocused search field', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  assert.equal(await b.evaluate("document.activeElement === document.getElementById('q')"), false, 'field starts unfocused');
  await b.type({ text: 'lamborghini temerario', submit: true });
  assert.equal(await out(b), 'search lamborghini temerario');
}, SEARCH_PAGE));

test('typing on a page with no text field gives a clear error', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b) => {
  await assert.rejects(b.type({ text: 'hello' }), /No text field is focused\. Read the page and pass ref or selector\./);
  await assert.rejects(b.type({ selector: '#missing', text: 'hello', submit: true }), /no text field to type into/);
}, '<!doctype html><html><head><title>No fields</title></head><body><p>Just text</p></body></html>'));

test('clear replaces the field text while a plain type appends to it', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.evaluate("document.getElementById('sym').value = 'OLD'; 1");
  await b.type({ selector: '#sym', text: 'NEW', clear: true, submit: true });
  assert.equal(await out(b), 'topic NEW');
  await b.evaluate("document.getElementById('sym').value = 'OLD'; 1");
  await b.type({ selector: '#sym', text: '+MORE' });
  assert.equal(await b.evaluate("document.getElementById('sym').value"), 'OLD+MORE');
}));

test('a stale ref still fails at once for typing and does not fall back', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const snap = (await b.read()).snapshot;
  const field = snap.match(/textbox "Topic" \[ref=(\w+)\]/)[1];
  await b.reload();
  const t0 = Date.now();
  await assert.rejects(b.type({ ref: field, text: 'x' }), /read the page again/);
  assert.ok(Date.now() - t0 < 5000, 'no waiting out a timeout for a ref that is gone');
}));

test('console: new errors and warnings are handed over once; the rest on request', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.evaluate("console.warn('careful'); console.error('bad thing'); 1");
  const until = Date.now() + 3000;
  while (b.consoleLog().length < 3 && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  const first = b.consoleNew();
  assert.deepEqual(first.messages.map((m) => [m.type, m.text]), [['warning', 'careful'], ['error', 'bad thing']]);
  assert.equal(first.hidden, 1, "'lab ready' is left out but counted");
  const again = b.consoleNew();
  assert.deepEqual(again.messages, [], 'nothing new since the last read');
  assert.deepEqual(b.consoleNew({ all: true }).messages.map((m) => m.text), ['lab ready']);
  await b.evaluate("setTimeout(() => { throw new Error('kaboom'); }); 1");
  await new Promise((r) => setTimeout(r, 300));
  assert.match(b.consoleNew().messages.map((m) => m.text).join(' '), /kaboom/, 'uncaught page errors count as errors');
}));

test('a long page is read up to the cap', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const snap = await b.read();
  assert.equal(snap.cut, true);
  assert.ok(snap.snapshot.length <= 8000, `snapshot within the cap, got ${snap.snapshot.length}`);
  assert.match(snap.snapshot.split('\n').at(-1), /paragraph \[ref=e\d+\]: Line \d+$/, 'it ends on a whole line');
  const plain = await b.read({ mode: 'text', max: 50 });
  assert.equal(plain.text.length, 50);
  assert.equal(plain.cut, true);
}, `<!doctype html><title>Long</title><body>${Array.from({ length: 1500 }, (_, i) => `<p>Line ${i}</p>`).join('')}</body>`));

test('clicks by screen position and scrolls, like sir does in the panel', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const box = await b.evaluate("JSON.stringify(document.getElementById('go').getBoundingClientRect())");
  const r = JSON.parse(box);
  await b.userInput({ kind: 'click', x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
  assert.equal(await b.evaluate("document.getElementById('out').textContent"), 'clicked 1');
  await b.userInput({ kind: 'wheel', dx: 0, dy: 900 });
  // The scroll can land a moment late when the PC is busy: give it up to 2 s.
  let y = 0;
  const until = Date.now() + 2000;
  do {
    y = Number(await b.evaluate('window.scrollY'));
    if (y > 0) break;
    await new Promise((r2) => setTimeout(r2, 50));
  } while (Date.now() < until);
  assert.ok(y > 0);
}));

test('screenshots are 1280x800 PNGs and the live view streams frames', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const shot = await b.screenshot();
  assert.equal(shot.width, 1280);
  assert.equal(shot.height, 800);
  assert.equal(Buffer.from(shot.data, 'base64').subarray(1, 4).toString(), 'PNG');
  const frames = [];
  const viewer = (f) => frames.push(f);
  await b.addViewer(viewer);
  await b.click({ selector: '#go' });
  const until = Date.now() + 5000;
  while (!frames.length && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  b.removeViewer(viewer);
  assert.ok(frames.length > 0, 'got at least one live frame');
  assert.ok(frames[0].data.length > 1000);
  assert.equal(frames[0].w, 1280);
}));

test('a click and typing sent at the same moment land in order', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const r = JSON.parse(await b.evaluate("JSON.stringify(document.getElementById('sym').getBoundingClientRect())"));
  const click = b.userInput({ kind: 'click', x: Math.round(r.x + 20), y: Math.round(r.y + r.height / 2) });
  const typing = b.userInput({ kind: 'text', text: 'abc' });
  await Promise.all([click, typing]);
  assert.equal(await b.evaluate("document.getElementById('sym').value"), 'abc');
}));

test('navigating from the panel works and does not lock the browser', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open('about:blank');
  const st = await Promise.race([
    b.userInput({ kind: 'navigate', url: html }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('navigate hung')), 15000)),
  ]);
  assert.equal(st.title, 'Ultron test page');
}));

test('an unchanged page reuses its read, and actions or DOM changes clear the cache', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const realSnap = b.page.ariaSnapshot.bind(b.page);
  let snaps = 0;
  b.page.ariaSnapshot = async (...args) => { snaps += 1; return realSnap(...args); };
  const realEvaluate = b.page.evaluate.bind(b.page);
  let textReads = 0;
  b.page.evaluate = async (fn, ...args) => {
    if (typeof fn === 'function' && String(fn).includes('document.body')) textReads += 1;
    return realEvaluate(fn, ...args);
  };

  const first = await b.read();
  const again = await b.read();
  assert.equal(snaps, 1, 'the second snapshot read comes from the cache');
  assert.equal(again.snapshot, first.snapshot);
  assert.equal(again.title, 'Ultron test page');

  const before = await b.read({ mode: 'text', max: 60 });
  const beforeAgain = await b.read({ mode: 'text', max: 60 });
  assert.equal(textReads, 1, 'the second text read comes from the cache');
  assert.equal(beforeAgain.text, before.text);

  // Console messages still arrive live while the cached read is in use.
  await b.page.evaluate("console.warn('still live')");
  let until = Date.now() + 2000;
  while (!b.consoleLog().some((m) => m.text === 'still live') && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
  assert.match(b.consoleNew({ all: true }).messages.map((m) => m.text).join(' '), /still live/);

  // A click changes the page and invalidates the cached snapshot and text.
  await b.click({ selector: '#go' });
  const clicked = await b.read();
  assert.equal(snaps, 2, 'a click invalidates the snapshot');
  assert.match(clicked.snapshot, /clicked 1/);
  const afterClick = await b.read({ mode: 'text', max: 60 });
  assert.match(afterClick.text, /clicked 1/);
  assert.equal(textReads, 2, 'the text is read fresh after a click');

  // A DOM change from the page itself (no Ultron action) also invalidates.
  await b.page.evaluate("setTimeout(() => { document.getElementById('out').textContent = 'timer changed'; }, 25); 1");
  await new Promise((r) => setTimeout(r, 80));
  const changed = await b.read({ mode: 'text', max: 60 });
  assert.match(changed.text, /timer changed/);
  assert.equal(textReads, 3, 'a DOM change makes the next text read fresh');

  // Screenshots are reused until the page changes too.
  const realShot = b.page.screenshot.bind(b.page);
  let shots = 0;
  b.page.screenshot = async (...args) => { shots += 1; return realShot(...args); };
  const shot1 = await b.screenshot();
  const shot2 = await b.screenshot();
  assert.equal(shots, 1, 'an unchanged page reuses its screenshot');
  assert.equal(shot2.data, shot1.data);
  await b.click({ selector: '#go' });
  await b.screenshot();
  assert.equal(shots, 2, 'a click invalidates the screenshot cache');
}));

const SLOW_PAGE = `<!doctype html><html><head><title>Slow app</title></head><body><div id="root"></div>
<script>setTimeout(() => { document.getElementById('root').innerHTML = '<h1>Late video title</h1><button>Play</button>'; }, 600);</script></body></html>`;

test('open waits for a script-built page to draw its content', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  const st = await b.open(html);
  assert.equal(st.title, 'Slow app');
  const page = await b.read({ mode: 'text', max: 500 });
  assert.match(page.text, /Late video title/, 'the first read after open sees the words the script drew');
  const snap = await b.read();
  assert.match(snap.snapshot, /heading "Late video title"/);
}, SLOW_PAGE));

test('a page with no words still opens without waiting out the content limit', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b) => {
  await b.ensure();
  const t0 = Date.now();
  const st = await b.open('about:blank');
  assert.equal(st.open, true);
  assert.ok(Date.now() - t0 < 2500, `about:blank opened in ${Date.now() - t0}ms`);
}));

test('a missing selector fails at once with a clear message', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const t0 = Date.now();
  await assert.rejects(b.click({ selector: '#does-not-exist' }), /No element matches selector "#does-not-exist"/);
  assert.ok(Date.now() - t0 < 4000, 'no waiting out the selector timeout');
}));

test('text reads compact blank runs and keep a bad max safe', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const full = await b.read({ mode: 'text' });
  assert.match(full.text, /Alpha/);
  assert.match(full.text, /Beta/);
  assert.doesNotMatch(full.text, /\n{3,}/, 'extra blank lines are collapsed');
  const tiny = await b.read({ mode: 'text', max: -5 });
  assert.equal(tiny.text.length, 1);
  assert.equal(tiny.cut, true);
}, '<!doctype html><title>Blank runs</title><body><p>Alpha</p><br><br><br><br><p>Beta</p></body>'));

const FORM_PAGE = `<!doctype html><html><head><title>Form lab</title></head><body>
<select id="color" aria-label="Color"><option value="r">Red</option><option value="g" selected>Green</option><option value="b" disabled>Blue</option><option value="y">Yellow</option></select>
<select id="size" aria-label="Size"><option value="s">Small</option><option value="l">Large</option></select>
<p id="out">idle</p>
<div id="menu" style="width:140px;height:40px;background:#ccc">Menu</div>
<p id="tip" hidden>tip shown</p>
<button id="later">Show later</button>
<p id="late">start</p>
<div id="box"></div>
<script>
document.getElementById('color').addEventListener('change', (e) => { document.getElementById('out').textContent = 'color ' + e.target.value; });
document.getElementById('menu').addEventListener('mouseover', () => { document.getElementById('tip').hidden = false; });
document.getElementById('later').addEventListener('click', () => {
  setTimeout(() => {
    document.getElementById('late').textContent = 'Loaded done';
    const d = document.createElement('p'); d.id = 'late-node'; d.textContent = 'Appended node';
    document.getElementById('box').appendChild(d);
  }, 300);
});
</script></body></html>`;

test('select chooses options by value, label and index; errors are clear', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const byValue = await b.select({ selector: '#color', value: 'r' });
  assert.deepEqual(byValue.chosen, { index: 0, value: 'r', label: 'Red' });
  assert.equal(await out(b), 'color r');
  const byLabel = await b.select({ selector: '#color', label: 'yellow' });
  assert.deepEqual(byLabel.chosen, { index: 3, value: 'y', label: 'Yellow' });
  assert.equal(await out(b), 'color y');
  const byIndex = await b.select({ selector: '#color', index: 1 });
  assert.deepEqual(byIndex.chosen, { index: 1, value: 'g', label: 'Green' });
  // by ref from the latest read
  const snap = (await b.read()).snapshot;
  const ref = snap.match(/combobox "Size"[^\n]*\[ref=(\w+)\]/)[1];
  const byRef = await b.select({ ref, label: 'Large' });
  assert.equal(byRef.chosen.value, 'l');
  assert.equal(await b.evaluate("document.getElementById('size').value"), 'l');
  await assert.rejects(b.select({ selector: '#out', value: 'r' }), /not a dropdown \(<select>\); it is <p>/);
  await assert.rejects(b.select({ selector: '#color', value: 'purple' }), /No option with value "purple".*Options: 0: "Red".*3: "Yellow"/);
  await assert.rejects(b.select({ selector: '#color', label: 'Purple' }), /No option with label "Purple"/);
  await assert.rejects(b.select({ selector: '#color', index: 9 }), /No option with index 9/);
  await assert.rejects(b.select({ selector: '#color', value: 'b' }), /Option "Blue".*disabled/);
  await assert.rejects(b.select({ selector: '#color' }), /value, label or index/);
  await assert.rejects(b.select({ value: 'r' }), /ref .* or selector/);
  await assert.rejects(b.select({ selector: '#nope', value: 'r' }), /No element matches selector/);
}, FORM_PAGE));

test('hover opens a menu and wait handles ms, selector and text, with clear errors', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.hover({ selector: '#menu' });
  assert.equal(await b.evaluate("document.getElementById('tip').hidden"), false, 'hover fired mouseover');
  await assert.rejects(b.hover({}), /ref .* or selector to hover over/);
  await assert.rejects(b.hover({ selector: '#nope' }), /No element matches selector/);

  const plain = await b.wait({ ms: 120 });
  assert.equal(plain.waited, 'ms');
  assert.ok(plain.elapsedMs >= 100, `waited about 120ms, got ${plain.elapsedMs}`);

  // text and a new element that show up after the button is clicked
  await b.click({ selector: '#later' });
  const byText = await b.wait({ text: 'LOADED DONE', timeout: 3000 });
  assert.equal(byText.waited, 'text');
  const bySel = await b.wait({ selector: '#late-node', timeout: 3000 });
  assert.equal(bySel.waited, 'selector');

  // things that never show up time out quickly with a clear message
  const t0 = Date.now();
  await assert.rejects(b.wait({ selector: '#never-here', timeout: 150 }), /Timed out after 150ms waiting for selector "#never-here" to be visible/);
  assert.ok(Date.now() - t0 < 3000);
  await assert.rejects(b.wait({ text: 'never appears anywhere', timeout: 150 }), /Timed out after 150ms waiting for text "never appears anywhere" to appear on the page/);
  await assert.rejects(b.wait({}), /selector, text, or ms/);
  await assert.rejects(b.wait({ text: '   ' }), /selector, text, or ms/);
  await assert.rejects(b.wait({ ms: 0 }), /greater than 0/);
  await assert.rejects(b.wait({ ms: -5 }), /greater than 0/);
  await assert.rejects(b.wait({ selector: '#late-node', timeout: 0 }), /timeout must be a number/);
}, FORM_PAGE));

test('browserExecutable prefers ULTRON_BROWSER_PATH and finds Edge on Windows', async () => {
  assert.equal(browserExecutable({ env: { ULTRON_BROWSER_PATH: '/x/chrome' }, platform: 'linux', exists: () => true }), '/x/chrome');
  const edge = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
  const env = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\sir\\AppData\\Local' };
  assert.equal(browserExecutable({ env, platform: 'win32', exists: (p) => p === edge }), edge);
  assert.equal(browserExecutable({ env, platform: 'win32', exists: () => false }), null);
});

test('probeBrowser opens and closes a browser and reports its version', { skip: noBrowser, timeout: 60000 }, async () => {
  const { probeBrowser } = await import('../src/browser.js');
  const r = await probeBrowser({ env: { ULTRON_BROWSER_PATH: EXE }, platform: 'linux' });
  assert.equal(r.ok, true);
  assert.match(r.version, /\d+\./);
});

test('a selector with a hidden first match uses the visible one; a hidden-only target fails clearly', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.type({ selector: 'input', text: 'hello' });
  assert.equal(await b.evaluate("document.getElementById('v').value"), 'hello');
  await b.click({ selector: 'button' });
  assert.equal(await b.evaluate("document.getElementById('out').textContent"), 'visible clicked');
  await assert.rejects(b.type({ selector: '#h', text: 'x' }), /hidden element, not a visible text field/);
}, `<!doctype html><html><head><title>Visible first</title></head><body>
<input id="h" type="text" style="display:none">
<input id="v" placeholder="Visible">
<button id="hb" style="display:none" onclick="document.getElementById('out').textContent='hidden clicked'">Hidden</button>
<button id="vb" onclick="document.getElementById('out').textContent='visible clicked'">Visible</button>
<p id="out">idle</p></body></html>`));

test('a page dialog is accepted, does not hang the click, and is reported once in state', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const clicked = await b.click({ selector: '#dlg' });
  assert.deepEqual(clicked.dialog, { type: 'alert', message: 'Saved!', accepted: true });
  assert.equal((await b.state()).dialog, undefined, 'the dialog is reported once');
}, '<!doctype html><html><head><title>Dialog lab</title></head><body><button id="dlg" onclick="alert(\'Saved!\')">Alert</button></body></html>'));

test('tabs: open a new tab, list, switch, close, and clear errors for a bad tab number', { skip: noBrowser, timeout: 90000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const second = join(dirname(html), 'second.html');
  writeFileSync(second, '<!doctype html><html><head><title>Second lab</title></head><body><p>Second page words</p></body></html>');
  const opened = await b.newTab(second);
  assert.equal(opened.title, 'Second lab');
  assert.equal(opened.tabs.length, 2);
  assert.equal(opened.tabs.find((t) => t.active).index, 1);
  const listed = await b.tabs();
  assert.equal(listed.tabs.length, 2);
  assert.equal(listed.tabs[0].title, 'Ultron test page');
  const back = await b.switchTab(0);
  assert.equal(back.title, 'Ultron test page');
  assert.equal(back.tabs.find((t) => t.active).index, 0);
  await assert.rejects(b.switchTab(5), /No tab 5\. Open tabs: 2/);
  await assert.rejects(b.closeTab(3), /No tab 3\. Open tabs: 2/);
  const closed = await b.closeTab(1);
  assert.equal(closed.tabs.length, 1);
  assert.equal(closed.title, 'Ultron test page');
  const last = await b.closeTab();
  assert.equal(last.open, false);
  assert.equal(last.browserClosed, true, 'closing the last tab closes the browser');
}));

test('back and forward report moved:false when there is nowhere to go, and move when there is history', { skip: noBrowser, timeout: 90000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const freshBack = await b.back();
  assert.equal(freshBack.moved, false, 'no going back to the blank start page');
  assert.equal(freshBack.title, 'Ultron test page', 'the page stays where it was');
  const freshFwd = await b.forward();
  assert.equal(freshFwd.moved, false);
  const second = join(dirname(html), 'next.html');
  writeFileSync(second, '<!doctype html><html><head><title>Next lab</title></head><body><p>Next page</p></body></html>');
  await b.open(second);
  const wentBack = await b.back();
  assert.equal(wentBack.moved, true);
  assert.equal(wentBack.title, 'Ultron test page');
  const wentFwd = await b.forward();
  assert.equal(wentFwd.moved, true);
  assert.equal(wentFwd.title, 'Next lab');
}));

test('scroll says scrolled:false when the page cannot move, and true when it does', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b) => {
  await b.open('about:blank');
  await b.evaluate("document.body.innerHTML = '<p>Short page</p>'; 1");
  const still = await b.scroll({ dy: 600 });
  assert.equal(still.scrolled, false, 'nothing to scroll on a short page');
}, '<!doctype html><title>Short</title><body><p>Short page</p></body>'));

test('scroll reports movement on a long page', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  const down = await b.scroll({ dy: 600 });
  assert.equal(down.scrolled, true);
  assert.ok(Number(await b.evaluate('window.scrollY')) > 0);
}));

test('typing into a rich contenteditable field appends at the end, and with clear replaces all text', { skip: noBrowser, timeout: 60000 }, () => withBrowser(async (b, html) => {
  await b.open(html);
  await b.type({ selector: '#ed', text: ' world' });
  assert.equal(await b.evaluate("document.getElementById('ed').innerText.trim()"), 'Hello world');
  await b.type({ selector: '#ed', text: 'fresh', clear: true });
  assert.equal(await b.evaluate("document.getElementById('ed').innerText.trim()"), 'fresh');
  const keyed = await b.press('escape');
  assert.equal(keyed.open, true, 'an alias key presses without error');
}, '<!doctype html><html><head><title>Rich lab</title></head><body><div id="ed" contenteditable="true">Hello</div></body></html>'));
