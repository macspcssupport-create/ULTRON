import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ultronToolDefs, imageToolDefs, lean, headTail, toolErrorText } from '../src/tools.js';
import { Memory } from '../src/memory.js';

function withTools(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-tools-'));
  const deps = {
    memory: new Memory(join(dir, 'memory.md')),
    paths: { screenshots: join(dir, 'shots') },
    now: () => new Date('2026-12-13T15:00:00Z'),
  };
  const defs = Object.fromEntries(ultronToolDefs(deps).map((t) => [t.name, t]));
  return Promise.resolve(fn(defs, deps)).finally(() => rmSync(dir, { recursive: true, force: true }));
}
const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

test('remember and forget change long-term memory', () => withTools(async (t, deps) => {
  await t.remember.handler({ fact: 'Sir exports videos to D:\\Edits' }, {});
  assert.equal(deps.memory.list().length, 1);
  const f = await t.forget.handler({ words: 'videos' }, {});
  assert.match(text(f), /1/);
  assert.equal(deps.memory.list().length, 0);
}));

// ---- browser tools, with a stand-in for the real browser (which is slow and covered in browser.test.js)
const PAGE = { open: true, url: 'https://example.com/', title: 'Example Domain' };
function fakeBrowser({ snapshotFails = false } = {}) {
  const calls = [];
  let console = [{ type: 'error', text: 'Uncaught TypeError: x is undefined' }, { type: 'log', text: 'app ready' }];
  return {
    calls,
    async open(url) { calls.push(['open', url]); return PAGE; },
    async read(opts = {}) {
      calls.push(['read', opts]);
      const text = 'Example Domain\nThis domain is for use in examples.';
      if (opts.mode === 'text') return { ...PAGE, text, cut: false };
      if (snapshotFails) return { ...PAGE, text, cut: false, failed: 'Timeout 10000ms exceeded.' };
      return { ...PAGE, snapshot: '- heading "Example Domain" [level=1] [ref=e2]\n- link "Learn more" [ref=e3]', cut: false };
    },
    async click(a) { calls.push(['click', a]); return { open: true, url: 'https://example.com/next', title: 'Next' }; },
    async type(a) { calls.push(['type', a]); return PAGE; },
    async select(a) { calls.push(['select', a]); return { ...PAGE, chosen: { index: 1, value: 'g', label: 'Green' } }; },
    async hover(a) { calls.push(['hover', a]); return PAGE; },
    async wait(a) { calls.push(['wait', a]); return { ...PAGE, waited: a.selector ? 'selector' : a.text ? 'text' : 'ms', elapsedMs: 250 }; },
    async press(k) { calls.push(['press', k]); return PAGE; },
    async scroll(a) { calls.push(['scroll', a]); return PAGE; },
    async screenshot() { calls.push(['screenshot']); return { data: 'iVBORw0KGgo=', width: 1280, height: 800 }; },
    async evaluate(e) { calls.push(['evaluate', e]); if (e === 'boom()') throw new Error('boom is not defined'); if (e === 'big') return 'x'.repeat(9000) + 'END'; return { ok: 1 }; },
    consoleNew({ all = false } = {}) {
      calls.push(['consoleNew', { all }]);
      const problems = console.filter((m) => m.type === 'error' || m.type === 'warning');
      const out = { messages: all ? console : problems, hidden: all ? 0 : console.length - problems.length };
      console = [];
      return out;
    },
    say(type, text) { console.push({ type, text }); },
    async back() { calls.push(['back']); return { open: true, url: 'u', title: 't' }; },
    async forward() { return { open: true, url: 'u', title: 't' }; },
    async reload() { return { open: true, url: 'u', title: 't' }; },
    async close() { calls.push(['close']); },
  };
}
const browserTools = (b) => Object.fromEntries(ultronToolDefs({ browser: b, paths: {}, memory: {} }).map((t) => [t.name, t]));

test('browser_open opens the page and shows its title and the start of its text', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  const r = await defs.browser_open.handler({ url: 'example.com' }, {});
  assert.deepEqual(b.calls[0], ['open', 'example.com']);
  assert.deepEqual(b.calls[1], ['read', { mode: 'text', max: 800 }], 'only the start of the text: no snapshot');
  assert.match(text(r), /Example Domain/);
  assert.match(text(r), /This domain is for use/);
});

test('browser_read gives the page as a snapshot with refs, or as text', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  const snap = await defs.browser_read.handler({}, {});
  assert.deepEqual(b.calls[0], ['read', { mode: 'ai' }]);
  assert.match(text(snap), /Example Domain - https:\/\/example\.com\//);
  assert.match(text(snap), /link "Learn more" \[ref=e3\]/);
  const plain = await defs.browser_read.handler({ mode: 'text' }, {});
  assert.deepEqual(b.calls[1], ['read', { mode: 'text' }]);
  assert.match(text(plain), /This domain is for use/);
  assert.doesNotMatch(text(plain), /ref=/);
  const busy = await browserTools(fakeBrowser({ snapshotFails: true })).browser_read.handler({}, {});
  assert.match(text(busy), /No snapshot: Timeout/);
  assert.match(text(busy), /This domain is for use/);
});

test('browser_click passes a ref, a selector or a screen position through', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  await defs.browser_click.handler({ selector: 'text=Login' }, {});
  await defs.browser_click.handler({ x: 640, y: 400, double: true }, {});
  await defs.browser_click.handler({ ref: 'e3', right: true }, {});
  assert.deepEqual(b.calls[0], ['click', { ref: undefined, selector: 'text=Login', x: undefined, y: undefined, button: 'left', clickCount: 1 }]);
  assert.deepEqual(b.calls[1], ['click', { ref: undefined, selector: undefined, x: 640, y: 400, button: 'left', clickCount: 2 }]);
  assert.deepEqual(b.calls[2], ['click', { ref: 'e3', selector: undefined, x: undefined, y: undefined, button: 'right', clickCount: 1 }]);
  await defs.browser_type.handler({ ref: 'e4', text: 'hello', submit: true }, {});
  assert.deepEqual(b.calls[3], ['type', { text: 'hello', ref: 'e4', selector: undefined, clear: undefined, submit: true }]);
});

test('browser_select chooses an option and reports what it chose; missing input fails cleanly', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  const r = await defs.browser_select.handler({ selector: '#color', label: 'Green' }, {});
  assert.deepEqual(b.calls[0], ['select', { ref: undefined, selector: '#color', value: undefined, label: 'Green', index: undefined }]);
  assert.match(text(r), /Selected "Green" \(value "g", index 1\) in the dropdown/);
  assert.match(text(r), /Example Domain - https:\/\/example\.com\//);
  const noTarget = await defs.browser_select.handler({ value: 'g' }, {});
  assert.equal(noTarget.isError, true);
  assert.match(text(noTarget), /Give ref .* or selector for the dropdown/);
  const noChoice = await defs.browser_select.handler({ selector: '#color' }, {});
  assert.equal(noChoice.isError, true);
  assert.match(text(noChoice), /value, label or index/);
  const broken = browserTools({ ...fakeBrowser(), async select() { throw new Error('No option with value "purple" in this dropdown. Options: 0: "Red" (value "r")'); } });
  const bad = await broken.browser_select.handler({ selector: '#color', value: 'purple' }, {});
  assert.equal(bad.isError, true);
  assert.match(text(bad), /^Browser: No option with value "purple".*Options: 0: "Red"/);
});

test('browser_hover moves the mouse to a target and browser_wait reports what it waited for', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  const hov = await defs.browser_hover.handler({ ref: 'e7' }, {});
  assert.deepEqual(b.calls[0], ['hover', { ref: 'e7', selector: undefined }]);
  assert.match(text(hov), /Hovered over e7\. Now: Example Domain/);
  const noTarget = await defs.browser_hover.handler({}, {});
  assert.equal(noTarget.isError, true);
  assert.match(text(noTarget), /Give ref .* or selector to hover over/);

  const bySel = await defs.browser_wait.handler({ selector: '#late', timeout: 3000 }, {});
  assert.deepEqual(b.calls[1], ['wait', { selector: '#late', text: undefined, ms: undefined, timeout: 3000 }]);
  assert.match(text(bySel), /Selector "#late" is visible \(after 0\.3s\)/);
  const byText = await defs.browser_wait.handler({ text: 'Loaded done' }, {});
  assert.match(text(byText), /Text "Loaded done" appeared on the page/);
  const byMs = await defs.browser_wait.handler({ ms: 400 }, {});
  assert.match(text(byMs), /^Waited 0\.3s\. Now: Example Domain/);
  const none = await defs.browser_wait.handler({}, {});
  assert.equal(none.isError, true);
  assert.match(text(none), /Say what to wait for: selector, text, or ms/);
  const blank = await defs.browser_wait.handler({ text: '   ', ms: 0 }, {});
  assert.equal(blank.isError, true);
  const broken = browserTools({ ...fakeBrowser(), async wait() { throw new Error('Timed out after 150ms waiting for selector "#never" to be visible'); } });
  const timedOut = await broken.browser_wait.handler({ selector: '#never', timeout: 150 }, {});
  assert.equal(timedOut.isError, true);
  assert.match(text(timedOut), /^Browser: Timed out after 150ms/);
});

test('browser_screenshot returns the picture; browser_eval errors come back as tool errors', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  const shot = await defs.browser_screenshot.handler({}, {});
  assert.equal(shot.content[0].type, 'image');
  assert.equal(shot.content[0].mimeType, 'image/png');
  const ok = await defs.browser_eval.handler({ expression: 'document.title' }, {});
  assert.match(text(ok), /"ok":\s*1/);
  const bad = await defs.browser_eval.handler({ expression: 'boom()' }, {});
  assert.equal(bad.isError, true);
  assert.match(text(bad), /boom is not defined/);
  const con = await defs.browser_console.handler({}, {});
  assert.match(text(con), /TypeError/);
});

test('browser_eval keeps the start and end of a long result', async () => {
  const r = await browserTools(fakeBrowser()).browser_eval.handler({ expression: 'big' }, {});
  const t = text(r);
  assert.ok(t.length <= 4000, `at most 4000 characters, got ${t.length}`);
  assert.match(t, /characters cut/);
  assert.match(t, /END"$/, 'the end survives');
});

test('browser_console hands over only new errors and warnings, briefly', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  const first = text(await defs.browser_console.handler({}, {}));
  assert.match(first, /\[error\] Uncaught TypeError/);
  assert.doesNotMatch(first, /app ready/);
  assert.match(first, /1 other message not shown: all:true/);
  assert.match(text(await defs.browser_console.handler({}, {})), /No new errors or warnings/);
  for (let i = 0; i < 40; i += 1) b.say('warning', `slow frame ${i} ${'x'.repeat(600)}`);
  const many = text(await defs.browser_console.handler({}, {}));
  assert.ok(many.length <= 3000, `capped, got ${many.length}`);
  assert.match(many, /slow frame 0/);
  assert.match(many, /slow frame 39/, 'the newest survive the cut');
  b.say('log', 'hello');
  assert.match(text(await defs.browser_console.handler({ all: true }, {})), /\[log\] hello/);
});

// ---- Ultron's cursor tool, with a stand-in for the Computer (whose logic is covered in computer.test.js)
const SHOT = fileURLToPath(new URL('../public/ultron.ico', import.meta.url)); // any small file stands in for a JPEG
const NOTEPAD = { title: 'Untitled - Notepad', process: 'notepad', pid: 7, rect: [0, 0, 800, 600] };

// Screens are told apart by their thumbnail; the stand-in's diff is exact (0 or 1).
class FakeComputer {
  static diff(a, b) {
    return a && b && a === b ? 0 : 1;
  }

  constructor({ failOn, thumbs = ['screen-1'] } = {}) {
    this.acts = [];
    this.failOn = failOn;
    this.thumbs = thumbs;
    this.shots = 0;
    this.lastShown = null;
  }

  names() {
    return this.acts.map(([a]) => a);
  }

  async act(action, p) {
    this.acts.push([action, p]);
    if (action === this.failOn) throw new Error('Stopped: sir moved the mouse into the top-left corner (the emergency stop).');
    switch (action) {
      case 'screenshot': {
        const thumb = this.thumbs[Math.min(this.shots, this.thumbs.length - 1)];
        this.shots += 1;
        return { path: SHOT, imageW: 1288, imageH: 725, mime: 'image/jpeg', thumb, changed: 1 };
      }
      case 'zoom':
        return { path: SHOT, imageW: 1456, imageH: 728, mime: 'image/jpeg', region: p.region };
      case 'observe':
        return {
          window: NOTEPAD,
          elements: [
            { id: 1, type: 'button', name: 'Save', rect: [10, 10, 60, 30] },
            { id: 2, type: 'edit', name: 'Search', value: 'foo', rect: [70, 10, 300, 30], focused: true },
            { id: 3, type: 'menuitem', name: 'Print', rect: [5, 40, 60, 60], enabled: false },
          ],
          total: 70,
          truncated: true,
        };
      case 'read_text':
        return { lines: [{ text: 'File  Edit   View', rect: [0, 0, 90, 12] }, { text: 'Hello sir', rect: [0, 20, 60, 32] }], ms: 120 };
      case 'windows':
        return { windows: [{ ...NOTEPAD, minimized: false, focused: true }, { title: 'Spotify', process: 'spotify', pid: 9, rect: [0, 0, 1, 1], minimized: true, focused: false }] };
      case 'click_element':
        return { clicked: { id: p.element, type: 'button', name: 'Save' } };
      case 'click_text':
        return { clicked: { text: p.text, rect: [1, 2, 30, 14] } };
      case 'focus_window':
        return { focused: { title: 'Spotify Premium', process: 'spotify' } };
      case 'cursor_position':
        return { x: 5, y: 6 };
      default:
        return { done: action };
    }
  }
}
const computerTool = (c, more = {}) => Object.fromEntries(ultronToolDefs({ computer: c, paths: {}, memory: {}, ...more }).map((t) => [t.name, t])).computer;

test('computer: an action is followed by one look, and a picture only when the screen changed', async () => {
  const c = new FakeComputer({ thumbs: ['screen-1', 'screen-1', 'screen-2'] });
  const tool = computerTool(c);
  const first = await tool.handler({ action: 'left_click', coordinate: [10, 20] }, {});
  assert.deepEqual(c.names(), ['left_click', 'screenshot']);
  assert.deepEqual(c.acts[0][1].coordinate, [10, 20]);
  assert.equal(first.content[0].type, 'image');
  assert.equal(first.content[0].mimeType, 'image/jpeg', 'the picture says what the capture made');
  assert.equal(text(first), 'Done: left_click. Screen 1288x725.');
  assert.equal(c.lastShown, 'screen-1', 'the Computer remembers what Ultron last saw');

  c.acts.length = 0;
  const same = await tool.handler({ action: 'left_click', coordinate: [10, 20] }, {});
  assert.equal(same.content.some((b) => b.type === 'image'), false, 'nothing changed: no picture');
  assert.equal(text(same), 'Done: left_click. No visible change. Focused: "Untitled - Notepad" (notepad).');
  assert.deepEqual(c.names(), ['left_click', 'screenshot', 'windows']);

  const changed = await tool.handler({ action: 'key', text: 'ctrl+s' }, {});
  assert.equal(changed.content[0].type, 'image');
  assert.match(text(changed), /^Done: key\. Screen 1288x725\.$/);
  assert.equal(c.lastShown, 'screen-2');
});

test('computer: look none, text and image choose what comes back after acting', async () => {
  const c = new FakeComputer();
  const tool = computerTool(c);
  assert.equal(text(await tool.handler({ action: 'type', text: 'hi', look: 'none' }, {})), 'Done: type.');
  assert.deepEqual(c.names(), ['type'], 'no look at all');
  c.acts.length = 0;
  assert.equal(text(await tool.handler({ action: 'key', text: 'Return', look: 'text' }, {})), 'Done: key. Focused: "Untitled - Notepad" (notepad).');
  assert.deepEqual(c.names(), ['key', 'windows']);
  await tool.handler({ action: 'left_click', coordinate: [1, 1] }, {});
  const again = await tool.handler({ action: 'left_click', coordinate: [1, 1], look: 'image' }, {});
  assert.equal(again.content[0].type, 'image', 'image: a picture even when nothing changed');
  c.acts.length = 0;
  assert.match(text(await tool.handler({ action: 'wait', duration: 1 }, {})), /^Done: wait\.$/, 'waiting alone needs no look');
  assert.deepEqual(c.names(), ['wait']);
});

test('computer: a batch runs its steps in order with one look at the end', async () => {
  const c = new FakeComputer();
  const tool = computerTool(c);
  const r = await tool.handler({ actions: [{ action: 'click_element', element: 4 }, { action: 'type', text: 'hello' }, { action: 'key', text: 'Return' }] }, {});
  assert.deepEqual(c.names(), ['click_element', 'type', 'key', 'screenshot']);
  assert.equal(c.acts[0][1].element, 4);
  assert.equal(r.content[0].type, 'image');
  assert.equal(text(r), 'Done: clicked 4 button "Save", type, key. Screen 1288x725.');

  c.acts.length = 0;
  const looked = await tool.handler({ actions: [{ action: 'click_text', text: 'Save' }, { action: 'observe' }] }, {});
  assert.deepEqual(c.names(), ['click_text', 'observe'], 'a batch ending with a look uses it');
  assert.match(text(looked), /^Done: clicked "Save"\.\nWindow "Untitled - Notepad" \(notepad\)\n1 button "Save"/);

  const tooMany = await tool.handler({ actions: Array.from({ length: 13 }, () => ({ action: 'wait' })) }, {});
  assert.equal(tooMany.isError, true);
  assert.match(text(tooMany), /12/);
  assert.equal((await tool.handler({}, {})).isError, true, 'no action at all is a clear error');
});

test('computer: a batch stops at the first error and says which step failed', async () => {
  const c = new FakeComputer({ failOn: 'type' });
  const r = await computerTool(c).handler({ actions: [{ action: 'click_element', element: 4 }, { action: 'type', text: 'hello' }, { action: 'key', text: 'Return' }] }, {});
  assert.equal(r.isError, true);
  assert.match(text(r), /Step 2 of 3 \(type\) failed: Stopped: .*emergency stop/);
  assert.match(text(r), /Done before it: clicked 4 button "Save"\./);
  assert.deepEqual(c.names(), ['click_element', 'type'], 'nothing after the failed step, and no look');
});

test('computer: stopping the reply stops a batch between steps', async () => {
  const c = new FakeComputer();
  const ac = new AbortController();
  const orig = c.act.bind(c);
  c.act = async (action, p) => {
    const r = await orig(action, p);
    if (action === 'click_element') ac.abort();
    return r;
  };
  const r = await computerTool(c).handler({ actions: [{ action: 'click_element', element: 4 }, { action: 'type', text: 'hello' }] }, { signal: ac.signal });
  assert.equal(r.isError, true);
  assert.match(text(r), /Stopped after: clicked 4/);
  assert.deepEqual(c.names(), ['click_element']);
});

test('computer: observe, read_text, windows and the cursor answer in compact text', async () => {
  const c = new FakeComputer();
  const tool = computerTool(c);
  assert.equal(text(await tool.handler({ action: 'observe' }, {})), [
    'Window "Untitled - Notepad" (notepad)',
    '1 button "Save"',
    '2 edit "Search" = "foo" (focused)',
    '3 menuitem "Print" (disabled)',
    '(+67 more: observe all:true)',
  ].join('\n'));
  assert.match(text(await tool.handler({ action: 'observe', all: true }, {})), /\(\+67 more not listed\)$/);
  assert.equal(c.acts[1][1].all, true);
  assert.equal(text(await tool.handler({ action: 'read_text' }, {})), 'File Edit View\nHello sir');
  assert.equal(text(await tool.handler({ action: 'windows' }, {})), '"Untitled - Notepad" (notepad) (focused)\n"Spotify" (spotify) (minimized)');
  assert.equal(text(await tool.handler({ action: 'cursor_position' }, {})), 'Cursor at [5, 6].');
  const focused = await tool.handler({ action: 'focus_window', window: 'spotify', look: 'text' }, {});
  assert.equal(text(focused), 'Done: focused "Spotify Premium" (spotify).');
});

test('computer: zoom shows a region; screenshots go to the chosen screen', async () => {
  const c = new FakeComputer();
  const tool = computerTool(c);
  const z = await tool.handler({ action: 'zoom', region: [10, 20, 110, 70] }, {});
  assert.equal(z.content[0].type, 'image');
  assert.equal(z.content[0].mimeType, 'image/jpeg');
  assert.match(text(z), /Zoom of \[10, 20, 110, 70\] at 1456x728/);
  await tool.handler({ action: 'screenshot', screen: 'all' }, {});
  assert.equal(c.acts.at(-1)[0], 'screenshot');
  assert.equal(c.acts.at(-1)[1].screen, 'all');

  const shotTool = Object.fromEntries(ultronToolDefs({ computer: c, paths: {}, memory: {} }).map((t) => [t.name, t])).screenshot;
  const s = await shotTool.handler({ screen: 'all' }, {});
  assert.deepEqual(c.acts.at(-1), ['screenshot', { screen: 'all' }], 'the screenshot tool forwards the screen too');
  assert.equal(s.content[0].mimeType, 'image/jpeg');
  assert.equal(text(s), 'Screen 1288x725.');
});

test('computer: a text-only brain gets the screen as text, never a picture', async () => {
  const c = new FakeComputer({ thumbs: ['a', 'b', 'c'] });
  const tool = computerTool(c, { vision: false });
  const look = await tool.handler({ action: 'screenshot' }, {});
  assert.equal(look.content.some((b) => b.type === 'image'), false);
  assert.match(text(look), /^Window "Untitled - Notepad" \(notepad\)\n1 button "Save"/);
  assert.match(text(look), /Text on screen:\nFile Edit View\nHello sir/);
  assert.equal(c.acts.find(([a]) => a === 'observe')[1].max, 40);

  const acted = await tool.handler({ action: 'left_click', element: 1 }, {});
  assert.equal(acted.content.some((b) => b.type === 'image'), false);
  assert.match(text(acted), /^Done: left_click\.\nWindow "Untitled - Notepad"/);

  c.acts.length = 0;
  const zoomed = await tool.handler({ action: 'zoom', region: [0, 0, 90, 12] }, {});
  assert.deepEqual(c.acts, [['read_text', { region: [0, 0, 90, 12] }]], 'zoom reads the words in the region instead');
  assert.equal(text(zoomed), 'File Edit View\nHello sir');
  assert.equal(zoomed.content.some((b) => b.type === 'image'), false);
});

test("computer: 'no visible change' only counts for what this chat's model last saw", async () => {
  const c = new FakeComputer({ thumbs: ['same'] });
  const chatA = computerTool(c, { chatId: 'a' });
  const chatB = computerTool(c, { chatId: 'b' });
  assert.equal((await chatA.handler({ action: 'left_click', coordinate: [1, 1] }, {})).content[0].type, 'image');
  assert.equal((await chatB.handler({ action: 'left_click', coordinate: [1, 1] }, {})).content[0].type, 'image', 'chat b never saw it');
  assert.equal((await chatB.handler({ action: 'left_click', coordinate: [1, 1] }, {})).content[0].type, 'text');
});

test('computer: steps from small local models are tidied (numbers and lists sent as text)', async () => {
  const c = new FakeComputer();
  await computerTool(c).handler({ actions: [{ action: 'left_click', coordinate: '[10, 20]' }, { action: 'click_element', element: '4' }, { action: 'scroll', coordinate: '30,40', scroll_amount: '2' }], look: 'none' }, {});
  assert.deepEqual(c.acts[0][1].coordinate, [10, 20]);
  assert.equal(c.acts[1][1].element, 4);
  assert.deepEqual(c.acts[2][1].coordinate, [30, 40]);
  assert.equal(c.acts[2][1].scroll_amount, 2);
});

test('computer: the emergency stop comes back as a tool error', async () => {
  const c = new FakeComputer({ failOn: 'type' });
  const defs = Object.fromEntries(ultronToolDefs({ computer: c, paths: {}, memory: {} }).map((t) => [t.name, t]));
  const r = await defs.computer.handler({ action: 'type', text: 'hello' }, {});
  assert.equal(r.isError, true);
  assert.match(text(r), /emergency stop/);
});

test('computer: without hands on this PC the tool says so', async () => {
  const defs = Object.fromEntries(ultronToolDefs({ computer: null, paths: {}, memory: {} }).map((t) => [t.name, t]));
  const r = await defs.computer.handler({ action: 'screenshot' }, {});
  assert.equal(r.isError, true);
  assert.match(text(r), /Windows/);
});

test('web_search returns a numbered list from Bing with title, link and snippet', async () => {
  const html = '<ol id="b_results"><li class="b_algo"><h2><a href="https://www.lamborghini.com/en-en/models/temerario">Lamborghini Temerario</a></h2><div class="b_caption"><p>The new V8 hybrid supercar from Sant\'Agata.</p></div></li><li class="b_algo"><h2><a href="https://en.wikipedia.org/wiki/Lamborghini_Temerario">Lamborghini Temerario - Wikipedia</a></h2><p>Overview, specs and history.</p></li></ol>';
  const seen = [];
  const deps = {
    memory: {}, paths: {},
    fetchFn: async (url, opts) => {
      seen.push({ url: String(url), opts });
      const body = String(url) === 'https://lite.duckduckgo.com/lite/' ? '<html>no results</html>' : html;
      return new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
    },
  };
  const defs = Object.fromEntries(ultronToolDefs(deps).map((t) => [t.name, t]));
  assert.ok(defs.web_search, 'the tool is listed');
  const r = await defs.web_search.handler({ query: 'Lamborghini Temerario', count: 3 }, {});
  assert.equal(r.isError, undefined);
  const out = text(r);
  assert.match(out, /^Web results for "Lamborghini Temerario" \(bing\):\n1\. Lamborghini Temerario\n   https:\/\/www\.lamborghini\.com\/en-en\/models\/temerario\n   The new V8 hybrid supercar/);
  assert.match(out, /\n2\. Lamborghini Temerario - Wikipedia\n   https:\/\/en\.wikipedia\.org\/wiki\/Lamborghini_Temerario\n   Overview, specs and history\./);
  assert.equal(seen.length, 3, 'DuckDuckGo Lite and Wikipedia gave nothing, Bing answered, so later fallbacks are not called');
  assert.equal(seen[0].url, 'https://lite.duckduckgo.com/lite/');
  assert.match(seen[1].url, /^https:\/\/www\.bing\.com\/search\?q=Lamborghini%20Temerario/);
  assert.match(seen[2].url, /^https:\/\/en\.wikipedia\.org\/w\/api\.php\?action=query&list=search/);
  const empty = await defs.web_search.handler({ query: '   ' }, {});
  assert.equal(empty.isError, true);
  assert.match(text(empty), /Say what to search for/);
});

test('web_search reports a clear error when every engine fails', async () => {
  const deps = {
    memory: {}, paths: {},
    fetchFn: async () => new Response('nope', { status: 503, headers: { 'content-type': 'text/plain' } }),
  };
  const defs = Object.fromEntries(ultronToolDefs(deps).map((t) => [t.name, t]));
  const r = await defs.web_search.handler({ query: 'unicorn tractor' }, {});
  assert.equal(r.isError, true);
  assert.match(text(r), /^Web search failed: Could not find web results for "unicorn tractor"/);
});

test('open opens a site or app with the tool and reports the result', async () => {
  const seen = [];
  const deps = {
    paths: {}, memory: {},
    openFn: async (a) => {
      seen.push(a);
      if (a.target === 'bad') throw new Error('no browser called "bad".');
      return { target: 'https://www.youtube.com/', where: 'Google Chrome' };
    },
  };
  const defs = Object.fromEntries(ultronToolDefs(deps).map((t) => [t.name, t]));
  assert.ok(defs.open, 'the tool is listed');
  assert.match(defs.open.description, /real PC/);
  const r = await defs.open.handler({ target: 'youtube.com', app: 'chrome' }, {});
  assert.equal(r.isError, undefined);
  assert.match(text(r), /^Opened https:\/\/www\.youtube\.com\/ in Google Chrome\.$/);
  assert.deepEqual(seen[0], { target: 'youtube.com', app: 'chrome' });
  const blank = await defs.open.handler({ target: '  ' }, {});
  assert.equal(blank.isError, true);
  assert.match(text(blank), /Give a website, app or file to open/);
  const bad = await defs.open.handler({ target: 'bad' }, {});
  assert.equal(bad.isError, true);
  assert.match(text(bad), /^Could not open bad: no browser called "bad"\.$/);
  assert.equal(seen.length, 2);
});

test('every tool description is short: they ride along with every request', () => {
  const deps = { paths: {}, memory: {}, chats: {}, costInfo: () => ({}), projects: {}, watchers: {}, skills: {}, scheduler: {}, browser: {}, computer: new FakeComputer(), sandboxInfo: { available: false } };
  const defs = ultronToolDefs(deps);
  for (const d of defs) assert.ok(d.description.length <= (d.name === 'computer' ? 700 : 460), `${d.name}: ${d.description.length} characters`);
  const total = defs.reduce((n, d) => n + d.description.length, 0);
  assert.ok(total <= 5500, `all descriptions together: ${total} characters`); // raised for v8.7's browser select/hover/wait and web_search
});

// ---- sandbox tools, with a stand-in for the Sandbox (its protocol is covered in sandbox.test.js)
function fakeSandbox() {
  const calls = [];
  let running = false;
  return {
    calls,
    dir: 'C:\\Users\\sam\\AppData\\Roaming\\Ultron\\sandbox',
    files: 'C:\\Users\\sam\\AppData\\Roaming\\Ultron\\sandbox\\files',
    isRunning: () => running,
    async start() { calls.push(['start']); running = true; return { started: true, seconds: 41 }; },
    async run(command) { calls.push(['run', command]); return { exitCode: 0, output: 'Python 3.13.1', seconds: 1.2 }; },
    async stop() { calls.push(['stop']); running = false; return { stopped: true }; },
  };
}

test('sandbox tools start it, run commands inside, and close it', async () => {
  const sb = fakeSandbox();
  const defs = Object.fromEntries(ultronToolDefs({ sandbox: sb, sandboxInfo: { available: true }, paths: {}, memory: {} }).map((t) => [t.name, t]));
  const started = await defs.sandbox_start.handler({}, {});
  assert.match(text(started), /C:\\Ultron/);
  assert.match(text(started), /files/);
  const ran = await defs.sandbox_run.handler({ command: 'python --version' }, {});
  assert.deepEqual(sb.calls[1], ['run', 'python --version']);
  assert.match(text(ran), /exit 0/);
  assert.match(text(ran), /Python 3\.13\.1/);
  const stopped = await defs.sandbox_stop.handler({}, {});
  assert.match(text(stopped), /closed|wiped/i);
});

test('sandbox_run keeps the start and the end of long output', async () => {
  const sb = { ...fakeSandbox(), async run() { return { exitCode: 1, output: `START${'x'.repeat(20000)}Error: it broke at the end`, seconds: 3 }; } };
  const defs = Object.fromEntries(ultronToolDefs({ sandbox: sb, sandboxInfo: { available: true }, paths: {}, memory: {} }).map((t) => [t.name, t]));
  const t = text(await defs.sandbox_run.handler({ command: 'build' }, {}));
  assert.ok(t.length <= 6100, `capped, got ${t.length}`);
  assert.match(t, /^exit 1 \(3s\)\nSTART/);
  assert.match(t, /characters cut/);
  assert.match(t, /Error: it broke at the end$/);
});

test('sandbox tools explain when Windows Sandbox is not available', async () => {
  const defs = Object.fromEntries(ultronToolDefs({ sandbox: null, sandboxInfo: { available: false, reason: 'Windows Sandbox is not turned on. It comes with Windows 10/11 Pro.' }, paths: {}, memory: {} }).map((t) => [t.name, t]));
  const r = await defs.sandbox_start.handler({}, {});
  assert.equal(r.isError, true);
  assert.match(text(r), /Pro/);
});

// ---- recall and self-taught skills
test('recall searches past chats and quotes what was said, with dates', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { ChatStore } = await import('../src/chats.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-recall-tool-'));
  try {
    const chats = new ChatStore(dir);
    const c = chats.create('backup plan');
    c.messages.push({ role: 'assistant', segments: [{ type: 'text', text: 'Copy the photos to the external drive on Friday.' }], ts: Date.parse('2026-12-12T16:00:00Z') });
    chats.save(c);
    const defs = Object.fromEntries(ultronToolDefs({ chats, paths: {}, memory: {} }).map((t) => [t.name, t]));
    const hit = await defs.recall.handler({ query: 'external drive' }, {});
    assert.match(text(hit), /backup plan/);
    assert.match(text(hit), /2026-12-12/);
    assert.match(text(hit), /external drive on Friday/);
    const none = await defs.recall.handler({ query: 'zebra' }, {});
    assert.match(text(none), /nothing/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('save_skill and forget_skill teach and unteach Ultron', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { SkillBook } = await import('../src/skills.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-skill-tool-'));
  try {
    const skills = new SkillBook(join(dir, 'my-skills'));
    const defs = Object.fromEntries(ultronToolDefs({ skills, paths: {}, memory: {} }).map((t) => [t.name, t]));
    const saved = await defs.save_skill.handler({ name: 'weekly-recap', description: 'How sir wants a weekly recap written.', instructions: 'Wins, misses, next week. One line each.' }, {});
    assert.match(text(saved), /weekly-recap/);
    assert.equal(skills.list().length, 1);
    const bad = await defs.save_skill.handler({ name: 'Bad Name', description: 'x', instructions: 'y' }, {});
    assert.equal(bad.isError, true);
    const gone = await defs.forget_skill.handler({ name: 'weekly-recap' }, {});
    assert.match(text(gone), /forgot/i);
    assert.equal(skills.list().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recall skips the chat the question is being asked in', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { ChatStore } = await import('../src/chats.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-recall-tool-'));
  try {
    const chats = new ChatStore(dir);
    const now = chats.create('today');
    now.messages.push({ role: 'user', text: 'what did we decide about the buffer?', ts: Date.now() });
    chats.save(now);
    const defs = Object.fromEntries(ultronToolDefs({ chats, chatId: now.id, paths: {}, memory: {} }).map((t) => [t.name, t]));
    assert.match(text(await defs.recall.handler({ query: 'buffer' }, {})), /nothing/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('schedule_task, list_tasks and cancel_task manage Ultron\'s own initiative', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { Scheduler } = await import('../src/scheduler.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sched-tool-'));
  try {
    const scheduler = new Scheduler({ file: join(dir, 'tasks.json'), now: () => Date.parse('2026-12-14T15:00:00Z'), run: async () => ({ text: 'ok' }) });
    const defs = Object.fromEntries(ultronToolDefs({ scheduler, paths: {}, memory: {} }).map((t) => [t.name, t]));
    const made = await defs.schedule_task.handler({ title: 'Morning brief', instructions: 'Brief sir on the day ahead.', time: '08:45', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }, {});
    assert.notEqual(made.isError, true);
    assert.match(text(made), /Weekdays at 8:45 AM ET/);
    assert.match(text(made), /Tue Dec 15, 8:45 AM ET/);
    const bad = await defs.schedule_task.handler({ title: 'Too often', instructions: 'x', every_minutes: 1 }, {});
    assert.equal(bad.isError, true);
    assert.match(text(bad), /15/);
    assert.match(text(await defs.list_tasks.handler({}, {})), /Morning brief · Weekdays at 8:45 AM ET · next Tue Dec 15, 8:45 AM ET/);
    assert.match(text(await defs.cancel_task.handler({ task: 'morning brief' }, {})), /Cancelled "Morning brief"/);
    const none = await defs.cancel_task.handler({ task: 'morning brief' }, {});
    assert.equal(none.isError, true);
    assert.match(text(await defs.list_tasks.handler({}, {})), /No scheduled tasks/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cost_guide gives per-brain estimates and today\'s spend', async () => {
  const { ChatStore } = await import('../src/chats.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-costtool-'));
  try {
    const defs = Object.fromEntries(ultronToolDefs({ chats: new ChatStore(dir), costInfo: () => ({ spentTodayUsd: 0.75, limits: { dailyBudgetUsd: 3, saverAfterUsd: 0 } }), paths: {}, memory: {} }).map((t) => [t.name, t]));
    const r = await defs.cost_guide.handler({}, {});
    assert.match(text(r), /Opus 5\.5/);
    assert.match(text(r), /\$0\.75/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('project tools save, list and open a notebook', async () => {
  const { ProjectStore } = await import('../src/projects.js');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-projtool-'));
  try {
    const defs = Object.fromEntries(ultronToolDefs({ projects: new ProjectStore(join(dir, 'projects.json')), paths: {}, memory: {} }).map((t) => [t.name, t]));
    let r = await defs.project_list.handler({}, {});
    assert.match(text(r), /No projects yet/);
    r = await defs.project_save.handler({ name: 'Recipe notebook', goal: 'Save family recipes', notes: 'Draft compiles.', next_steps: 'Add alerts', files: ['C:\\Users\\sir\\recipes.md'] }, {});
    assert.match(text(r), /Saved the Recipe notebook project/);
    r = await defs.project_list.handler({}, {});
    assert.match(text(r), /Recipe notebook/);
    assert.match(text(r), /Add alerts/);
    r = await defs.project_open.handler({ name: 'recipe notebook' }, {});
    for (const want of ['Save family recipes', 'Draft compiles.', 'Add alerts', 'recipes.md']) assert.ok(text(r).includes(want), want);
    r = await defs.project_open.handler({ name: 'nope' }, {});
    assert.match(text(r), /No project called "nope"/);
    assert.match(text(r), /Recipe notebook/);
    r = await defs.project_save.handler({ name: '' }, {});
    assert.equal(r.isError, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ask_sir is only there for unattended runs, and saves the question', async () => {
  const base = { paths: {}, memory: {} };
  assert.equal(ultronToolDefs(base).some((t) => t.name === 'ask_sir'), false);
  const asked = [];
  const defs = Object.fromEntries(ultronToolDefs({ ...base, askSir: (q) => { asked.push(q); return { id: 'i1', ...q }; } }).map((t) => [t.name, t]));
  const r = await defs.ask_sir.handler({ question: 'Which folder?', options: ['Work', 'Personal'] }, {});
  assert.deepEqual(asked, [{ question: 'Which folder?', options: ['Work', 'Personal'] }]);
  assert.match(text(r), /Saved in sir's inbox/);
  assert.match(text(r), /started again with the answer/);
  const bad = Object.fromEntries(ultronToolDefs({ ...base, askSir: () => { throw new Error('A question is needed.'); } }).map((t) => [t.name, t]));
  assert.equal((await bad.ask_sir.handler({ question: '' }, {})).isError, true);
});

test('watcher tools add, list and stop a folder watcher', async () => {
  const { Watchers } = await import('../src/watchers.js');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-watchtool-'));
  try {
    const folder = join(dir, 'Downloads');
    mkdirSync(folder);
    writeFileSync(join(folder, 'old.csv'), 'x');
    const watchers = new Watchers({ file: join(dir, 'watchers.json'), run: async () => ({}) });
    const defs = Object.fromEntries(ultronToolDefs({ watchers, paths: {}, memory: {} }).map((t) => [t.name, t]));
    let r = await defs.list_watchers.handler({}, {});
    assert.match(text(r), /No folder watchers/);
    r = await defs.watch_folder.handler({ title: 'Exports', folder, pattern: '*.csv', instructions: 'Add the rows to my notes.' }, {});
    assert.match(text(r), /Watching/);
    assert.ok(text(r).includes(folder));
    r = await defs.list_watchers.handler({}, {});
    assert.match(text(r), /Exports/);
    assert.match(text(r), /\*\.csv/);
    r = await defs.watch_folder.handler({ title: 'Bad', folder: join(dir, 'nope'), instructions: 'x' }, {});
    assert.equal(r.isError, true);
    r = await defs.stop_watcher.handler({ title: 'exports' }, {});
    assert.match(text(r), /Stopped/);
    r = await defs.stop_watcher.handler({ title: 'exports' }, {});
    assert.equal(r.isError, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the tool list reaches the engine without the $schema lines, and otherwise whole', async () => {
  const sent = [];
  const instance = { connect: async (t) => { t.send({ id: 1, result: { tools: [{ name: 'a', description: 'd', inputSchema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }] } }); t.send({ id: 2, result: { content: [{ type: 'text', text: 'hi' }] } }); } };
  await lean({ instance }).instance.connect({ send: (m) => sent.push(m) });
  assert.deepEqual(sent[0].result.tools, [{ name: 'a', description: 'd', inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] } }]);
  assert.deepEqual(sent[1].result.content, [{ type: 'text', text: 'hi' }]);
});

test('context_map and open_dot answer from the mind and light the dots they touch', async () => {
  const touches = [];
  const deps = {
    memory: { list: () => [] },
    mind: {
      map: (query) => ({ text: `map for ${query || 'all'}`, touched: ['c:a'] }),
      open: (id) => ({ text: `dot ${id}`, touched: [id] }),
      touch: (ids) => touches.push(ids),
    },
  };
  const defs = Object.fromEntries(ultronToolDefs(deps).map((t) => [t.name, t]));
  assert.equal(text(await defs.context_map.handler({}, {})), 'map for all');
  assert.equal(text(await defs.context_map.handler({ query: 'intro clip' }, {})), 'map for intro clip');
  assert.equal(text(await defs.open_dot.handler({ id: 'x:a:2' }, {})), 'dot x:a:2');
  assert.deepEqual(touches, [['c:a'], ['c:a'], ['x:a:2']]);
});

test('recall lights the chats it found', async () => {
  const { ChatStore } = await import('../src/chats.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-recall-touch-'));
  try {
    const chats = new ChatStore(dir);
    const c = chats.create('backup plan');
    c.messages.push({ role: 'assistant', segments: [{ type: 'text', text: 'Copy the photos to the external drive on Friday.' }], ts: 5 });
    chats.save(c);
    const touches = [];
    const defs = Object.fromEntries(ultronToolDefs({ chats, paths: {}, memory: {}, mind: { map: () => ({}), open: () => ({}), touch: (ids) => touches.push(ids) } }).map((t) => [t.name, t]));
    await defs.recall.handler({ query: 'external drive' }, {});
    assert.deepEqual(touches, [[`c:${c.id}`]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('headTail keeps both ends within the cap and gives a next-step hint', () => {
  const long = `START ${'x'.repeat(12000)} END`;
  for (const cap of [120, 500, 4000, 6000]) {
    const out = headTail(long, cap, 'use a shorter query');
    assert.ok(out.length <= cap, `cap ${cap}: got ${out.length}`);
    assert.match(out, /^START /);
    assert.match(out, / END$/);
    assert.match(out, /characters cut; use a shorter query/);
  }
  assert.equal(headTail('short', 400, 'hint'), 'short');
  const tiny = headTail(long, 40, '');
  assert.ok(tiny.length <= 40);
  assert.match(tiny, /END$/);
});

test('tool errors explain bad arguments and unexpected failures instead of throwing', async () => {
  assert.match(toolErrorText('x', { name: 'ZodError', issues: [{ path: ['query'], message: 'Required' }] }), /x got bad arguments \(query: Required\)/);
  const defs = Object.fromEntries(ultronToolDefs({ paths: {}, memory: { remember() { throw new Error('disk offline'); } } }).map((t) => [t.name, t]));
  const r = await defs.remember.handler({ fact: 'x' }, {});
  assert.equal(r.isError, true);
  assert.match(text(r), /remember failed: disk offline/);
});

test('bad tool arguments get clear hints before work starts', () => withTools(async () => {
  const recallDefs = Object.fromEntries(ultronToolDefs({ chats: { list: () => [] }, paths: {}, memory: {} }).map((x) => [x.name, x]));
  const blank = await recallDefs.recall.handler({ query: '   ' }, {});
  assert.equal(blank.isError, true);
  assert.match(text(blank), /telling words/);
}));

test('browser tools reject empty targets and cap huge pages with a hint', async () => {
  const b = fakeBrowser();
  const defs = browserTools(b);
  const open = await defs.browser_open.handler({ url: '  ' }, {});
  assert.equal(open.isError, true);
  assert.match(text(open), /Give a URL/);
  const click = await defs.browser_click.handler({}, {});
  assert.equal(click.isError, true);
  assert.match(text(click), /Give ref/);
  const evalBlank = await defs.browser_eval.handler({ expression: ' ' }, {});
  assert.equal(evalBlank.isError, true);
  assert.match(text(evalBlank), /expression/);
  assert.equal(b.calls.length, 0, 'bad calls never reach the browser');

  const big = fakeBrowser();
  big.read = async () => ({ ...PAGE, snapshot: `TOP ${'x'.repeat(20000)} BOTTOM`, cut: true });
  const r = await browserTools(big).browser_read.handler({}, {});
  const out = text(r);
  assert.ok(out.length <= 12100, `capped, got ${out.length}`);
  assert.match(out, /^Example Domain - https:\/\/example\.com\//);
  assert.match(out, /TOP /);
  assert.match(out, / BOTTOM$/);
  assert.match(out, /characters cut; use browser_scroll or browser_click/);
});

test('long screen text keeps the top and bottom with a zoom hint', async () => {
  const c = new FakeComputer();
  const orig = c.act.bind(c);
  c.act = async (action, p) => {
    if (action === 'read_text') return { lines: [{ text: `TOP ${'a'.repeat(5000)}` }, { text: `${'b'.repeat(5000)} BOTTOM` }] };
    return orig(action, p);
  };
  const out = text(await computerTool(c).handler({ action: 'read_text' }, {}));
  assert.ok(out.length <= 4000, `capped, got ${out.length}`);
  assert.match(out, /^TOP a/);
  assert.match(out, /BOTTOM$/);
  assert.match(out, /characters cut; zoom into a region for the rest/);
});

// ---- picture tools, with a fake image service (real network calls are never made in tests)
const FAKE_JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
  Buffer.alloc(2048, 0x41),
  Buffer.from([0xff, 0xd9]),
]);
const BING_HTML = '<html><body><a class="iusc" m="{&quot;murl&quot;:&quot;https://example.com/lambo-temerario.jpg&quot;,&quot;t&quot;:&quot;Lamborghini Temerario&quot;}"></a></body></html>';
const WIKI_JSON = { query: { pages: { 1: { title: 'File:Lamborghini Temerario.jpg', imageinfo: [{ thumburl: 'https://example.com/lambo-temerario.jpg', url: 'https://example.com/lambo-temerario.jpg' }] } } } };
function pictureFetch({ failAll = false, failGenerate = false } = {}) {
  const urls = [];
  const fetchFn = async (url) => {
    const u = String(url);
    urls.push(u);
    if (failAll) return new Response('offline', { status: 503, headers: { 'content-type': 'text/plain' } });
    if (u.includes('image.pollinations.ai')) {
      if (failGenerate) return new Response('busy', { status: 503, headers: { 'content-type': 'text/plain' } });
      return new Response(FAKE_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    if (u.includes('bing.com/images/search')) return new Response(BING_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
    if (u.includes('commons.wikimedia.org')) return new Response(JSON.stringify(WIKI_JSON), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.includes('example.com/lambo-temerario.jpg')) return new Response(FAKE_JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    return new Response('no', { status: 404 });
  };
  return { fetchFn, urls };
}
function pictureDeps(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-pictures-'));
  const opened = [];
  const deps = {
    paths: { data: dir, images: join(dir, 'images'), screenshots: join(dir, 'shots') },
    browser: { async open(p) { opened.push(p); } },
    ...extra,
  };
  const defs = Object.fromEntries(ultronToolDefs(deps).map((t) => [t.name, t]));
  return { dir, deps, defs, opened };
}

test('generate_image saves a real file, returns text and the picture, and opens it in the browser panel', async () => {
  const { fetchFn, urls } = pictureFetch();
  const { dir, defs, opened } = pictureDeps({ fetchFn });
  try {
    const r = await defs.generate_image.handler({ prompt: 'a red Lamborghini Temerario on a city street', size: 'landscape' }, {});
    assert.notEqual(r.isError, true);
    const t = text(r);
    assert.match(t, /Generated a picture of "a red Lamborghini Temerario on a city street"/);
    assert.match(t, /Saved at .*ultron/i);
    assert.match(t, /shown in the chat and opened in the browser panel/);
    const img = r.content.find((c) => c.type === 'image');
    assert.ok(img, 'returns a picture block for the chat');
    assert.equal(img.mimeType, 'image/jpeg');
    assert.ok(img.data.length > 100);
    assert.equal(opened.length, 1);
    assert.ok(opened[0].startsWith(join(dir, 'images')), 'saved under paths.images');
    assert.ok(existsSync(opened[0]));
    assert.deepEqual(readFileSync(opened[0]), FAKE_JPEG);
    assert.equal(readdirSync(join(dir, 'images')).filter((f) => /\.(jpe?g|png|webp|gif)$/i.test(f)).length, 1);
    assert.ok(urls[0].includes('image.pollinations.ai'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generate_image falls back to a matching photo when the generator is down', async () => {
  const { fetchFn } = pictureFetch({ failGenerate: true });
  const { dir, defs, opened } = pictureDeps({ fetchFn });
  try {
    const r = await defs.generate_image.handler({ prompt: 'Lamborghini Temerario' }, {});
    assert.notEqual(r.isError, true);
    assert.match(text(r), /found a matching photo instead/i);
    assert.equal(r.content.find((c) => c.type === 'image')?.mimeType, 'image/jpeg');
    assert.equal(opened.length, 1);
    assert.ok(existsSync(opened[0]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('find_image searches, downloads the top photo, returns it and opens it', async () => {
  const { fetchFn, urls } = pictureFetch();
  const { dir, defs, opened } = pictureDeps({ fetchFn });
  try {
    const r = await defs.find_image.handler({ query: 'Lamborghini Temerario' }, {});
    assert.notEqual(r.isError, true);
    const t = text(r);
    assert.match(t, /Found a photo of "Lamborghini Temerario"/);
    assert.match(t, /from https:\/\/example\.com\/lambo-temerario\.jpg/);
    assert.match(t, /shown in the chat and opened in the browser panel/);
    assert.equal(r.content.find((c) => c.type === 'image')?.mimeType, 'image/jpeg');
    assert.equal(opened.length, 1);
    assert.ok(existsSync(opened[0]));
    assert.ok(urls.some((u) => u.includes('bing.com/images/search')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('picture tools stay successful if the browser panel cannot open the file', async () => {
  const { fetchFn } = pictureFetch();
  const { dir, defs } = pictureDeps({ fetchFn, browser: { async open() { throw new Error('browser busy'); } } });
  try {
    const r = await defs.generate_image.handler({ prompt: 'a blue supercar' }, {});
    assert.notEqual(r.isError, true);
    const t = text(r);
    assert.match(t, /shown in the chat\./);
    assert.doesNotMatch(t, /opened in the browser panel/);
    assert.ok(r.content.some((c) => c.type === 'image'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an oversized picture stays a successful tool call and opens in the browser without a chat copy', async () => {
  const big = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
    Buffer.alloc(3 * 1024 * 1024 + 512, 0x41),
    Buffer.from([0xff, 0xd9]),
  ]);
  const fetchFn = async () => new Response(big, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  const { dir, defs, opened } = pictureDeps({ fetchFn });
  try {
    const r = await defs.generate_image.handler({ prompt: 'a huge detailed supercar poster' }, {});
    assert.notEqual(r.isError, true, 'saving the picture succeeded even without a preview');
    const t = text(r);
    assert.match(t, /Saved at .*ultron/i);
    assert.match(t, /too big to show in the chat/i);
    assert.match(t, /opened in the browser panel instead/i);
    assert.equal(r.content.some((c) => c.type === 'image'), false);
    assert.equal(opened.length, 1);
    assert.ok(existsSync(opened[0]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('picture tools reject blank prompts and return clean errors when the service fails', async () => {
  const { fetchFn, urls } = pictureFetch({ failAll: true });
  const { dir, defs, opened } = pictureDeps({ fetchFn });
  try {
    const blankGen = await defs.generate_image.handler({ prompt: '   ' }, {});
    assert.equal(blankGen.isError, true);
    assert.match(text(blankGen), /prompt/i);
    const blankFind = await defs.find_image.handler({ query: ' ' }, {});
    assert.equal(blankFind.isError, true);
    assert.match(text(blankFind), /picture should show/i);
    assert.equal(urls.length, 0, 'blank calls never reach the network');

    const gen = await defs.generate_image.handler({ prompt: 'a car' }, {});
    assert.equal(gen.isError, true);
    assert.match(text(gen), /^Could not make the picture:/);
    const find = await defs.find_image.handler({ query: 'a car' }, {});
    assert.equal(find.isError, true);
    assert.match(text(find), /^Could not find a picture:/);
    assert.equal(opened.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('imageToolDefs exposes generate_image and find_image with compact descriptions', () => {
  const names = imageToolDefs().map((d) => d.name);
  assert.deepEqual(names, ['generate_image', 'find_image']);
  for (const d of imageToolDefs()) assert.ok(d.description.length <= 460, `${d.name}: ${d.description.length}`);
});

test('an evening note belongs to that day, not to another time zone\'s tomorrow', () => withTools(async (t, deps) => {
  const evening = new Date(2026, 11, 15, 22, 30); // 10:30 PM on this PC's clock
  const defs = Object.fromEntries(ultronToolDefs({ ...deps, now: () => evening }).map((x) => [x.name, x]));
  await defs.remember.handler({ fact: 'Evening note' }, {});
  assert.equal(deps.memory.list().at(-1).date, '2026-12-15');
}));

test('computer: a batch that fails while the mouse button is held releases the button', async () => {
  const c = new FakeComputer({ failOn: 'type' });
  const r = await computerTool(c).handler({ actions: [{ action: 'left_mouse_down' }, { action: 'type', text: 'hello' }] }, {});
  assert.equal(r.isError, true);
  assert.match(text(r), /Step 2 of 2 \(type\) failed/);
  assert.deepEqual(c.names(), ['left_mouse_down', 'type', 'left_mouse_up'], 'the held button is let go');
});

test('computer: an abort while the button is held releases it, and a mid-batch look is refused', async () => {
  const c = new FakeComputer();
  const ac = new AbortController();
  const orig = c.act.bind(c);
  c.act = async (action, p) => {
    const r = await orig(action, p);
    if (action === 'left_mouse_down') ac.abort();
    return r;
  };
  const r = await computerTool(c).handler({ actions: [{ action: 'left_mouse_down' }, { action: 'type', text: 'hello' }] }, { signal: ac.signal });
  assert.equal(r.isError, true);
  assert.match(text(r), /Stopped/);
  assert.deepEqual(c.names(), ['left_mouse_down', 'left_mouse_up']);

  const c2 = new FakeComputer();
  const bad = await computerTool(c2).handler({ actions: [{ action: 'screenshot' }, { action: 'type', text: 'x' }] }, {});
  assert.equal(bad.isError, true);
  assert.match(text(bad), /Step 1 \(screenshot\) is a look action\. Make it the last step of actions, or its own call\./);
  assert.deepEqual(c2.names(), [], 'nothing runs when the batch has a look in the middle');
  const badObserve = await computerTool(c2).handler({ actions: [{ action: 'observe' }, { action: 'left_click', coordinate: [1, 1] }] }, {});
  assert.equal(badObserve.isError, true);
  assert.deepEqual(c2.names(), []);
});

test('browser_open new_tab, browser_type warning, and browser_nav tabs and no-move answers', async () => {
  const b = fakeBrowser();
  const opened = [];
  b.open = async (url, opts) => { opened.push([url, opts]); return PAGE; };
  b.type = async (a) => ({ ...PAGE, warning: `Selector "${a.selector}" was not found; typed into the page text field instead.` });
  b.back = async () => ({ ...PAGE, moved: false });
  b.forward = async () => ({ ...PAGE, moved: false });
  const tabs = [
    { index: 0, url: PAGE.url, title: PAGE.title, active: true },
    { index: 1, url: 'https://example.org/', title: 'Second page', active: false },
  ];
  b.tabs = async () => ({ ...PAGE, tabs });
  b.newTab = async () => ({ ...PAGE, title: 'New tab page', tabs: [...tabs, { index: 2, url: 'about:blank', title: 'New tab page', active: true }] });
  b.switchTab = async (i) => ({ ...PAGE, title: 'Second page', tabs: tabs.map((t, n) => ({ ...t, active: n === i })) });
  b.closeTab = async (i) => (i === 'last' ? { open: false, browserClosed: true } : { ...PAGE, tabs: [tabs[0]] });
  const defs = browserTools(b);
  const r1 = await defs.browser_open.handler({ url: 'example.com', new_tab: true }, {});
  assert.deepEqual(opened[0], ['example.com', { newTab: true }]);
  assert.match(text(r1), /^Opened in a new tab: Example Domain - https:\/\/example\.com\//);
  const typed = await defs.browser_type.handler({ selector: '#gone', text: 'hi' }, {});
  assert.match(text(typed), /^Typed\. Selector "#gone" was not found; typed into the page text field instead\. Now: Example Domain/);
  assert.match(text(await defs.browser_nav.handler({ action: 'back' }, {})), /^No earlier page\. Now: Example Domain/);
  assert.match(text(await defs.browser_nav.handler({ action: 'forward' }, {})), /^No later page\. Now: Example Domain/);
  const list = text(await defs.browser_nav.handler({ action: 'tabs' }, {}));
  assert.match(list, /^Open tabs \(2\):\n0: \* Example Domain - https:\/\/example\.com\/\n1: Second page - https:\/\/example\.org\//);
  assert.match(text(await defs.browser_nav.handler({ action: 'new_tab' }, {})), /^Opened a new tab\. Now: New tab page/);
  assert.match(text(await defs.browser_nav.handler({ action: 'switch_tab', index: 1 }, {})), /^Switched to tab\. Now: Second page/);
  assert.match(text(await defs.browser_nav.handler({ action: 'close_tab', index: 1 }, {})), /^Closed tab\. Now: Example Domain/);
  assert.match(text(await defs.browser_nav.handler({ action: 'close_tab', index: 'last' }, {})), /^Closed the last tab; browser closed\.$/);
});

test('browser_eval formats BigInt, circular objects, undefined, functions and strings safely', async () => {
  const b = fakeBrowser();
  const circle = { name: 'loop' };
  circle.self = circle;
  const values = { big: 5n, circ: circle, undef: undefined, fn: function named() {}, sym: Symbol('x'), str: 'hello', arr: [1n, { deep: 2n }] };
  b.evaluate = async (e) => values[e];
  const defs = browserTools(b);
  assert.equal(text(await defs.browser_eval.handler({ expression: 'big' }, {})), '5n');
  assert.equal(text(await defs.browser_eval.handler({ expression: 'circ' }, {})), '{"name":"loop","self":"[Circular]"}');
  assert.equal(text(await defs.browser_eval.handler({ expression: 'undef' }, {})), '(no return value)');
  assert.equal(text(await defs.browser_eval.handler({ expression: 'fn' }, {})), '[Function named]');
  assert.equal(text(await defs.browser_eval.handler({ expression: 'sym' }, {})), 'Symbol(x)');
  assert.equal(text(await defs.browser_eval.handler({ expression: 'str' }, {})), '"hello"');
  assert.equal(text(await defs.browser_eval.handler({ expression: 'arr' }, {})), '["1n",{"deep":"2n"}]');
});
