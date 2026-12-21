import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readdirSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resizedSize, HIRES, STANDARD, MEDIUM, LOW, SCREEN_TIERS, toScreen, regionToScreen, findText, bestWindow, parseKeys, Computer,
} from '../src/computer.js';

test('image size Claude reads, matching the reference formula', () => {
  // expected values from the vision guide's Python resized_size()
  const cases = [
    [[1920, 1080, STANDARD], [1456, 819]],
    [[1075, 1520, STANDARD], [924, 1307]],
    [[1920, 1080, HIRES], [1920, 1080]],
    [[2560, 1440, HIRES], [2560, 1440]],
    [[3840, 2160, HIRES], [2576, 1449]],
    [[3440, 1440, HIRES], [2576, 1078]],
    [[1366, 768, HIRES], [1366, 768]],
    [[5120, 1440, HIRES], [2576, 724]],
    [[2736, 1824, HIRES], [2352, 1568]],
  ];
  for (const [[w, h, tier], want] of cases) assert.deepEqual(resizedSize(w, h, tier), want, `${w}x${h}`);
});

test('a point on the screenshot maps back to the real screen', () => {
  const geo = { left: 0, top: 0, screenW: 3840, screenH: 2160, imageW: 2576, imageH: 1449 };
  assert.deepEqual(toScreen([1288, 724], geo), { x: 1920, y: 1079 });
  assert.deepEqual(toScreen([0, 0], geo), { x: 0, y: 0 });
  // second monitor to the left of the primary
  const left = { left: -1920, top: 0, screenW: 1920, screenH: 1080, imageW: 1920, imageH: 1080 };
  assert.deepEqual(toScreen([100, 50], left), { x: -1820, y: 50 });
  // off-image points are clamped onto the screen
  assert.deepEqual(toScreen([99999, -5], geo), { x: 3839, y: 0 });
});

test('key combos become Windows virtual-key codes', () => {
  assert.deepEqual(parseKeys('ctrl+s'), [0x11, 0x53]);
  assert.deepEqual(parseKeys('Return'), [0x0d]);
  assert.deepEqual(parseKeys('cmd+space'), [0x5b, 0x20]);
  assert.deepEqual(parseKeys('alt+F4'), [0x12, 0x73]);
  assert.deepEqual(parseKeys('ctrl+shift+Escape'), [0x11, 0x10, 0x1b]);
  assert.deepEqual(parseKeys('Page_Down'), [0x22]);
  assert.deepEqual(parseKeys('ctrl+7'), [0x11, 0x37]);
  assert.throws(() => parseKeys('ctrl+banana'), /unknown key/i);
  // Inherited object keys are not key names.
  for (const bad of ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf']) {
    assert.throws(() => parseKeys(bad), /unknown key/i, bad);
  }
});

// A stand-in for the Windows helper process: records what Ultron asked it to do.
function fakeHelper({ cursor = { x: 500, y: 500 } } = {}) {
  const calls = [];
  return {
    calls,
    cursor,
    async call(cmd, args = {}) {
      calls.push([cmd, args]);
      if (cmd === 'screen') return { primary: { left: 0, top: 0, width: 3840, height: 2160 }, virtual: { left: 0, top: 0, width: 3840, height: 2160 } };
      if (cmd === 'cursor') return { ...this.cursor };
      if (cmd === 'capture') { writeFileSync(args.path, Buffer.from('89504e470d0a1a0a', 'hex')); return { ok: true }; }
      if (cmd === 'move') { this.cursor = { x: args.x, y: args.y }; return {}; }
      return {};
    },
  };
}

async function withComputer(helper, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-hands-'));
  try {
    await fn(new Computer({ helper, screenshotsDir: dir }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('screenshots are taken at the size Claude reads, and clicks use that scale', () => withComputer(fakeHelper(), async (c) => {
  const shot = await c.act('screenshot');
  assert.equal(shot.imageW, 2576);
  assert.equal(shot.imageH, 1449);
  const cap = c.helper.calls.find(([cmd]) => cmd === 'capture')[1];
  assert.deepEqual([cap.width, cap.height, cap.outW, cap.outH], [3840, 2160, 2576, 1449]);
  c.helper.calls.length = 0;
  await c.act('left_click', { coordinate: [1288, 724] });
  const cmds = c.helper.calls.map(([cmd]) => cmd);
  assert.deepEqual(cmds, ['cursor', 'move', 'click']);
  assert.deepEqual(c.helper.calls[1][1], { x: 1920, y: 1079, smooth: true });
  assert.deepEqual(c.helper.calls[2][1], { button: 'left', count: 1 });
}));

test('typing, keys, double clicks, drags and scrolling reach the helper', () => withComputer(fakeHelper(), async (c) => {
  await c.act('screenshot');
  c.helper.calls.length = 0;
  await c.act('type', { text: 'hello world' });
  await c.act('key', { text: 'ctrl+c' });
  await c.act('double_click', { coordinate: [10, 10] });
  await c.act('scroll', { coordinate: [100, 100], scroll_direction: 'down', scroll_amount: 3 });
  await c.act('left_click_drag', { start_coordinate: [0, 0], coordinate: [100, 0] });
  const by = (cmd) => c.helper.calls.filter(([x]) => x === cmd).map(([, a]) => a);
  assert.deepEqual(by('text'), [{ text: 'hello world' }]);
  assert.deepEqual(by('keys'), [{ vks: [0x11, 0x43] }]);
  assert.deepEqual(by('click'), [{ button: 'left', count: 2 }]);
  assert.deepEqual(by('wheel'), [{ dx: 0, dy: -3 }]);
  assert.deepEqual(by('down'), [{ button: 'left' }]);
  assert.deepEqual(by('up'), [{ button: 'left' }]);
}));

test('a click before any screenshot is refused: Ultron must look first', () => withComputer(fakeHelper(), async (c) => {
  await assert.rejects(c.act('left_click', { coordinate: [5, 5] }), /screenshot first/i);
}));

test('mouse in the top-left corner stops Ultron before it acts', () => withComputer(fakeHelper({ cursor: { x: 0, y: 0 } }), async (c) => {
  await c.act('screenshot');
  c.helper.calls.length = 0;
  await assert.rejects(c.act('left_click', { coordinate: [200, 200] }), /corner/i);
  assert.deepEqual(c.helper.calls.map(([cmd]) => cmd), ['cursor'], 'nothing was clicked or moved');
}));

test('the corner stop ignores a corner that Ultron itself moved to', () => withComputer(fakeHelper(), async (c) => {
  await c.act('screenshot');
  await c.act('mouse_move', { coordinate: [0, 0] });
  await c.act('left_click', { coordinate: [300, 300] });
  assert.ok(c.helper.calls.some(([cmd]) => cmd === 'click'));
}));

test('unknown actions and missing coordinates are clear errors', () => withComputer(fakeHelper(), async (c) => {
  await c.act('screenshot');
  await assert.rejects(c.act('teleport'), /unknown action/i);
  await assert.rejects(c.act('mouse_move', {}), /coordinate/i);
}));

// ---- v5.1: tiers, detail, diff, jpeg, zoom, observe, OCR, windows, queue, prune

// A fuller stand-in for the helper: a 1920x1080 screen, one window with controls, OCR lines
// and a list of windows. `over` replaces any command's answer.
function richHelper({ cursor = { x: 500, y: 500 }, screen = { width: 1920, height: 1080 }, over = {}, delay = 0 } = {}) {
  const calls = [];
  const state = { thumb: Buffer.alloc(32 * 18, 100).toString('base64'), front: 7 };
  const win = { hwnd: 7, title: 'Untitled - Notepad', process: 'notepad', pid: 42, rect: [0, 0, 1000, 800] };
  const h = {
    calls,
    state,
    cursor,
    async call(cmd, args = {}) {
      calls.push([cmd, args]);
      if (delay) await new Promise((r) => setTimeout(r, delay));
      if (over[cmd]) return over[cmd](args, h);
      switch (cmd) {
        case 'screen': {
          const b = { left: 0, top: 0, ...screen };
          return { primary: b, virtual: b };
        }
        case 'cursor': return { ...h.cursor };
        case 'capture': writeFileSync(args.path, Buffer.from(args.format === 'jpeg' ? 'ffd8ffe0' : '89504e470d0a1a0a', 'hex')); return { ok: true, thumb: state.thumb };
        case 'move': h.cursor = { x: args.x, y: args.y }; return {};
        case 'focus': return { ...win, hwnd: state.front };
        case 'uia': return {
          window: win,
          elements: [
            { id: 1, type: 'button', name: 'Save', rect: [100, 200, 300, 260] },
            { id: 2, type: 'edit', name: 'Search', value: 'foo', rect: [400, 100, 800, 140], focused: true },
            { id: 3, type: 'button', name: 'Delete', rect: [10, 10, 30, 30], enabled: false },
          ],
          total: 90,
          truncated: true,
        };
        case 'ocr': return { ms: 5, area: [0, 0, 1000, 800], lines: [{ text: 'Hello world', rect: [10, 10, 110, 30] }] };
        case 'windows': return { windows: [win, { hwnd: 9, title: 'Calculator', process: 'CalculatorApp', pid: 5, rect: [0, 0, 300, 400], minimized: true }] };
        case 'focus_window': state.front = args.hwnd; return { ok: true, window: { hwnd: args.hwnd, title: args.hwnd === 9 ? 'Calculator' : win.title, process: args.hwnd === 9 ? 'CalculatorApp' : 'notepad' } };
        default: return {};
      }
    },
  };
  return h;
}

async function withComputerOpts(helper, opts, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-hands-'));
  try {
    await fn(new Computer({ helper, screenshotsDir: dir, settleMs: 0, ...opts }), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const names = (c) => c.helper.calls.map(([cmd]) => cmd);

test('tiers: LOW and MEDIUM shrink a 1080p screen, HIRES and png stay the constructor defaults', () => {
  assert.deepEqual(Object.keys(SCREEN_TIERS), ['low', 'medium', 'standard', 'high']);
  assert.equal(SCREEN_TIERS.low, LOW);
  assert.equal(SCREEN_TIERS.medium, MEDIUM);
  assert.equal(SCREEN_TIERS.high, HIRES);
  const [lw, lh] = resizedSize(1920, 1080, LOW);
  const [mw, mh] = resizedSize(1920, 1080, MEDIUM);
  assert.ok(lw <= 1036 && Math.abs(lw - 1036) <= 28 && lh < lw);
  assert.ok(mw <= 1288 && mw > lw && mh < mw);
  assert.deepEqual(resizedSize(1920, 1080, HIRES), [1920, 1080]);
  const c = new Computer({ helper: {}, screenshotsDir: tmpdir() });
  assert.equal(c.tier, HIRES);
  assert.equal(c.format, 'png');
});

test('setDetail switches the screenshot tier by name; unknown names keep it', () => withComputerOpts(richHelper(), {}, async (c) => {
  assert.equal(c.setDetail('low'), LOW);
  assert.equal(c.tier, LOW);
  assert.equal(c.setDetail('MEDIUM'), MEDIUM);
  assert.equal(c.setDetail('nonsense'), MEDIUM);
  assert.equal(c.setDetail(undefined), MEDIUM);
  c.setDetail('medium');
  const shot = await c.act('screenshot');
  const [w, h] = resizedSize(1920, 1080, MEDIUM);
  assert.deepEqual([shot.imageW, shot.imageH], [w, h]);
  assert.ok(shot.imageW <= 1288);
  const cap = c.helper.calls.find(([cmd]) => cmd === 'capture')[1];
  assert.deepEqual([cap.outW, cap.outH], [w, h]);
}));

test('Computer.diff: the fraction of thumbnail cells that moved by more than 12 of 255', () => {
  const a = Buffer.alloc(32 * 18, 100);
  const same = Buffer.from(a);
  const near = Buffer.from(a);
  near[0] = 112; // 12 apart: not a change
  const far = Buffer.from(a);
  for (let i = 0; i < 144; i++) far[i] = 113; // 13 apart: a change; 144 of 576 cells
  assert.equal(Computer.diff(a, same), 0);
  assert.equal(Computer.diff(a, near), 0);
  assert.equal(Computer.diff(a, far), 144 / 576);
  assert.equal(Computer.diff(a.toString('base64'), far.toString('base64')), 0.25, 'base64 strings work too');
  assert.equal(Computer.diff(null, a), 1);
  assert.equal(Computer.diff(a, undefined), 1);
  assert.equal(Computer.diff(a, Buffer.alloc(10)), 1, 'different sizes count as changed');
});

test('screenshot: jpeg and thumb pass through, and changed compares with the previous screenshot', () => withComputerOpts(richHelper(), { format: 'jpeg', quality: 60 }, async (c) => {
  const first = await c.act('screenshot');
  assert.equal(first.mime, 'image/jpeg');
  assert.match(first.path, /\.jpg$/);
  assert.equal(first.thumb, c.helper.state.thumb);
  assert.equal(first.changed, 1, 'nothing to compare with yet');
  const cap = c.helper.calls.find(([cmd]) => cmd === 'capture')[1];
  assert.equal(cap.format, 'jpeg');
  assert.equal(cap.quality, 60);
  const second = await c.act('screenshot');
  assert.equal(second.changed, 0);
  c.helper.state.thumb = Buffer.alloc(32 * 18, 200).toString('base64');
  const third = await c.act('screenshot', { format: 'png' });
  assert.equal(third.changed, 1);
  assert.equal(third.mime, 'image/png');
  assert.match(third.path, /\.png$/);
  assert.equal(c.helper.calls.filter(([cmd]) => cmd === 'capture').at(-1)[1].format, 'png');
  const spread = await c.act('screenshot', { quality: 20 });
  assert.equal(c.helper.calls.filter(([cmd]) => cmd === 'capture').at(-1)[1].quality, 20);
  assert.equal(spread.changed, 0, 'the same picture again');
}));

test('screenshot of all screens versus the primary compares like with like', () => withComputerOpts(richHelper({
  over: { screen: () => ({ primary: { left: 0, top: 0, width: 1920, height: 1080 }, virtual: { left: -1920, top: 0, width: 3840, height: 1200 } }) },
}), {}, async (c) => {
  await c.act('screenshot');
  assert.equal((await c.act('screenshot')).changed, 0);
  const all = await c.act('screenshot', { screen: 'all' });
  assert.equal(all.changed, 1, 'a different area is always a change');
  assert.equal(c.geo.left, -1920);
  assert.equal(c.geo.screenW, 3840);
}));

test('the screenshot helper sees no thumb: changed is 1 and thumb is null', () => withComputerOpts(fakeHelper(), {}, async (c) => {
  const a = await c.act('screenshot');
  const b = await c.act('screenshot');
  assert.equal(a.thumb, null);
  assert.equal(b.changed, 1);
}));

test('regionToScreen maps a screenshot region to real pixels and rejects bad regions', () => {
  const geo = { left: 100, top: 50, screenW: 1920, screenH: 1080, imageW: 960, imageH: 540 };
  assert.deepEqual(regionToScreen([10, 20, 110, 70], geo), { left: 120, top: 90, width: 200, height: 100, region: [10, 20, 110, 70] });
  assert.deepEqual(regionToScreen([110, 70, 10, 20], geo).region, [10, 20, 110, 70], 'corners in any order');
  assert.equal(regionToScreen([-50, -50, 99999, 99999], geo).width, 1920, 'clamped to the screenshot');
  assert.throws(() => regionToScreen([1, 2, 3], geo), /region/i);
  assert.throws(() => regionToScreen([5, 5, 5, 50], geo), /empty/i);
});

test('zoom needs a screenshot first', () => withComputerOpts(richHelper(), {}, async (c) => {
  await assert.rejects(c.act('zoom', { region: [0, 0, 10, 10] }), /Take a screenshot first, so zoom knows where to look/);
  assert.deepEqual(names(c), []);
}));

test('zoom captures that part of the screen at its own detail and leaves geo alone', () => withComputerOpts(richHelper({ screen: { width: 3840, height: 2160 } }), { tier: LOW, format: 'jpeg' }, async (c) => {
  const shot = await c.act('screenshot');
  const geo = { ...c.geo };
  c.helper.calls.length = 0;
  const z = await c.act('zoom', { region: [100, 100, 500, 300] });
  const scale = geo.screenW / shot.imageW;
  const cap = c.helper.calls.find(([cmd]) => cmd === 'capture')[1];
  assert.equal(cap.left, Math.floor((100 * geo.screenW) / geo.imageW));
  assert.equal(cap.top, Math.floor((100 * geo.screenH) / geo.imageH));
  assert.ok(Math.abs(cap.width - 400 * scale) <= 2 && Math.abs(cap.height - 200 * scale) <= 2);
  assert.equal(cap.path, z.path);
  assert.match(z.path, /zoom-.*\.jpg$/);
  assert.ok(cap.outW > 400, 'zoom is sharper than the screenshot it was cut from');
  assert.deepEqual([z.imageW, z.imageH], [cap.outW, cap.outH]);
  assert.equal(z.mime, 'image/jpeg');
  assert.deepEqual(z.region, [100, 100, 500, 300]);
  assert.ok(cap.quality >= 85);
  assert.deepEqual(c.geo, geo, 'geo is unchanged, so clicks keep using the screenshot');
  assert.deepEqual(names(c), ['capture'], 'no screen query, no cursor check: zoom is only looking');
  // clicks still use the screenshot's coordinates
  await c.act('left_click', { coordinate: [shot.imageW / 2, shot.imageH / 2] });
  const mv = c.helper.calls.find(([cmd]) => cmd === 'move')[1];
  assert.ok(Math.abs(mv.x - 1920) <= 2 && Math.abs(mv.y - 1080) <= 2, JSON.stringify(mv));
}));

test('zoom rejects regions that are not four numbers', () => withComputerOpts(richHelper(), {}, async (c) => {
  await c.act('screenshot');
  await assert.rejects(c.act('zoom', { region: [1, 2] }), /region/i);
  await assert.rejects(c.act('zoom', {}), /region/i);
}));

test('observe returns the window and numbered controls; max 0 only names the window', () => withComputerOpts(richHelper(), {}, async (c) => {
  const o = await c.act('observe');
  assert.deepEqual(o.window, { title: 'Untitled - Notepad', process: 'notepad', pid: 42, rect: [0, 0, 1000, 800] });
  assert.deepEqual(o.elements.map((e) => e.id), [1, 2, 3]);
  assert.deepEqual(o.elements[1], { id: 2, type: 'edit', name: 'Search', value: 'foo', rect: [400, 100, 800, 140], focused: true });
  assert.equal(o.elements[2].enabled, false);
  assert.equal('enabled' in o.elements[0], false);
  assert.equal(o.total, 90);
  assert.equal(o.truncated, true);
  const uia = c.helper.calls.find(([cmd]) => cmd === 'uia')[1];
  assert.equal(uia.max, 60);
  assert.equal(uia.all, false);
  await c.act('observe', { all: true });
  assert.equal(c.helper.calls.filter(([cmd]) => cmd === 'uia').at(-1)[1].max, 300);
  await c.act('observe', { max: 9999 });
  assert.equal(c.helper.calls.filter(([cmd]) => cmd === 'uia').at(-1)[1].max, 300, 'capped');
  c.helper.calls.length = 0;
  const none = await c.act('observe', { max: 0 });
  assert.deepEqual(names(c), ['focus']);
  assert.deepEqual(none.elements, []);
  assert.equal(none.window.title, 'Untitled - Notepad');
}));

test('click_element clicks the stored center in real pixels, with no screenshot', () => withComputerOpts(richHelper(), {}, async (c) => {
  await c.act('observe');
  c.helper.calls.length = 0;
  const r = await c.act('click_element', { element: 1 });
  assert.deepEqual(r, { clicked: { id: 1, type: 'button', name: 'Save' } });
  assert.deepEqual(names(c), ['cursor', 'focus', 'move', 'click']);
  assert.deepEqual(c.helper.calls[2][1], { x: 200, y: 230, smooth: true });
  assert.deepEqual(c.helper.calls[3][1], { button: 'left', count: 1 });
  assert.ok(!names(c).includes('screen') && !names(c).includes('capture'));
  c.helper.calls.length = 0;
  await c.act('click_element', { element: '2', button: 'right', count: 2, text: 'ctrl' });
  assert.deepEqual(c.helper.calls.at(-1), ['click', { button: 'right', count: 2, hold: [0x11] }]);
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'move')[1], { x: 600, y: 120, smooth: true });
}));

test('click_element: unknown ids, a missing id and a changed window are clear errors', () => withComputerOpts(richHelper(), {}, async (c) => {
  await assert.rejects(c.act('click_element', { element: 1 }), /No element 1: run observe again \(the screen may have changed\)\./);
  await c.act('observe');
  await assert.rejects(c.act('click_element', { element: 99 }), /No element 99: run observe again \(the screen may have changed\)\./);
  await assert.rejects(c.act('click_element', {}), /element/i);
  c.helper.calls.length = 0;
  c.helper.state.front = 8; // sir switched windows
  await assert.rejects(c.act('click_element', { element: 1 }), /window in front changed.*observe again/i);
  assert.ok(!names(c).includes('click') && !names(c).includes('move'));
  await assert.rejects(c.act('click_element', { element: 1 }), /No element 1/, 'the old ids are gone');
}));

test('normal clicks accept an element id instead of a coordinate', () => withComputerOpts(richHelper(), {}, async (c) => {
  await c.act('observe');
  c.helper.calls.length = 0;
  await c.act('double_click', { element: 2 });
  assert.deepEqual(names(c), ['cursor', 'focus', 'move', 'click']);
  assert.deepEqual(c.helper.calls[2][1], { x: 600, y: 120, smooth: true });
  assert.deepEqual(c.helper.calls[3][1], { button: 'left', count: 2 });
  await c.act('mouse_move', { element: 1 });
  assert.deepEqual(c.helper.calls.filter(([cmd]) => cmd === 'move').at(-1)[1], { x: 200, y: 230, smooth: true });
  await c.act('scroll', { element: 1, scroll_direction: 'up', scroll_amount: 2 });
  assert.deepEqual(c.helper.calls.at(-1), ['wheel', { dx: 0, dy: 2 }]);
  await assert.rejects(c.act('left_click', { element: 55 }), /No element 55/);
}));

test('a screenshot does not drop observed element ids', () => withComputerOpts(richHelper(), {}, async (c) => {
  await c.act('observe');
  await c.act('screenshot');
  assert.deepEqual((await c.act('click_element', { element: 1 })).clicked.name, 'Save');
}));

test('read_text returns OCR lines in screen pixels and stores them', () => withComputerOpts(richHelper(), {}, async (c) => {
  const r = await c.act('read_text');
  assert.deepEqual(r.lines, [{ text: 'Hello world', rect: [10, 10, 110, 30] }]);
  assert.equal(r.ms, 5);
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'ocr')[1], {}, 'the window in front');
  assert.equal(c.lastText.length, 1);
  c.helper.calls.length = 0;
  await c.act('read_text', { all: true });
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'ocr')[1], { left: 0, top: 0, width: 1920, height: 1080 });
  await assert.rejects(c.act('read_text', { region: [0, 0, 10, 10] }), /screenshot first/i);
  await c.act('screenshot');
  await c.act('read_text', { region: [10, 20, 110, 70] });
  assert.deepEqual(c.helper.calls.filter(([cmd]) => cmd === 'ocr').at(-1)[1], { left: 10, top: 20, width: 100, height: 50 });
}));

test('read_text says so when Windows OCR is not available', () => withComputerOpts(richHelper({
  over: { ocr: () => { throw new Error("Windows OCR isn't available on this PC."); } },
}), {}, async (c) => {
  await assert.rejects(c.act('read_text'), /Windows OCR isn't available on this PC\./);
}));

const line = (text, rect, words) => ({ text, rect, ...(words ? { words } : {}) });

test('findText: the whole line or word beats a part of a line, then occurrence picks the nth', () => {
  const lines = [
    line('Save as draft', [0, 0, 130, 20], [{ text: 'Save', rect: [0, 0, 30, 20] }, { text: 'as', rect: [35, 0, 50, 20] }, { text: 'draft', rect: [55, 0, 100, 20] }]),
    line('Resave', [0, 40, 60, 60]),
    line('Save', [0, 80, 40, 100]),
    line('OK', [0, 120, 20, 140]),
    line('OK', [0, 160, 20, 180]),
  ];
  assert.deepEqual(findText(lines, 'Save').hit.rect, [0, 80, 40, 100], 'the exact line first');
  assert.deepEqual(findText(lines, 'save').hit.rect, [0, 80, 40, 100], 'ignoring case: the whole line still wins');
  assert.deepEqual(findText(lines, 'draft').hit.rect, [55, 0, 100, 20], 'a word inside a line: that word only');
  assert.deepEqual(findText(lines, 'as draft').hit.rect, [35, 0, 100, 20], 'several words: their union');
  assert.deepEqual(findText(lines, 'sav', 1).hit.rect, [0, 0, 30, 20], 'inside words, in reading order');
  assert.deepEqual(findText(lines, 'OK', 2).hit.rect, [0, 160, 20, 180]);
  assert.equal(findText(lines, 'OK', 2).count, 2);
  assert.equal(findText(lines, 'OK', 3).hit, null);
  assert.equal(findText(lines, 'nope').hit, null);
  assert.equal(findText(lines, '  ').count, 0);
  assert.ok(findText(lines, 'ave').hit, 'part of a word is the last resort');
});

test('click_text clicks the best OCR match: an exact line before a substring', () => withComputerOpts(richHelper({
  over: {
    ocr: () => ({
      ms: 3,
      area: [0, 0, 1000, 800],
      lines: [
        { text: 'Save as draft', rect: [100, 100, 400, 140] },
        { text: 'Save', rect: [100, 300, 200, 340] },
      ],
    }),
  },
}), {}, async (c) => {
  const r = await c.act('click_text', { text: 'Save' });
  assert.deepEqual(r, { clicked: { text: 'Save', rect: [100, 300, 200, 340] } });
  assert.deepEqual(names(c), ['cursor', 'ocr', 'cursor', 'move', 'click']);
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'move')[1], { x: 150, y: 320, smooth: true });
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'click')[1], { button: 'left', count: 1 });
  assert.deepEqual(c.lastText.map((l) => l.text), ['Save as draft', 'Save']);
}));

test('click_text: occurrence, button and count, and a substring match when nothing is exact', () => withComputerOpts(richHelper({
  over: {
    ocr: () => ({
      ms: 3,
      area: [0, 0, 1000, 800],
      lines: [
        { text: 'Open file', rect: [10, 10, 110, 30] },
        { text: 'Open', rect: [10, 50, 60, 70] },
        { text: 'Open', rect: [10, 90, 60, 110] },
        { text: 'Preferences panel', rect: [200, 200, 500, 240] },
      ],
    }),
  },
}), {}, async (c) => {
  const r = await c.act('click_text', { text: 'Open', occurrence: 3, button: 'right', count: 2 });
  assert.deepEqual(r.clicked.rect, [10, 90, 60, 110]);
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'click')[1], { button: 'right', count: 2 });
  await assert.rejects(c.act('click_text', { text: 'Open', occurrence: 9 }), /Found "Open" only 3 times on screen/);
  const sub = await c.act('click_text', { text: 'prefer' });
  assert.deepEqual(c.helper.calls.filter(([cmd]) => cmd === 'move').at(-1)[1], { x: 350, y: 220, smooth: true });
  assert.deepEqual(sub.clicked.rect, [200, 200, 500, 240]);
}));

test('click_text: not found is an error, after trying the whole screen too', () => withComputerOpts(richHelper({
  over: { ocr: () => ({ ms: 3, area: [0, 0, 1000, 800], lines: [{ text: 'Something else', rect: [1, 1, 50, 20] }] }) },
}), {}, async (c) => {
  await assert.rejects(c.act('click_text', { text: 'Nope' }), /Couldn't find "Nope" on screen\./);
  const ocrs = c.helper.calls.filter(([cmd]) => cmd === 'ocr');
  assert.equal(ocrs.length, 2, 'the window in front, then the whole screen');
  assert.deepEqual(ocrs[0][1], {});
  assert.deepEqual(ocrs[1][1], { left: 0, top: 0, width: 1920, height: 1080 });
  assert.ok(!names(c).includes('click') && !names(c).includes('move'));
  await assert.rejects(c.act('click_text', {}), /text/i);
}));

test('click_text falls back to the whole screen when the front window has no match', () => withComputerOpts(richHelper({
  over: {
    ocr: (args) => (args.width
      ? { ms: 3, area: [0, 0, 1920, 1080], lines: [{ text: 'Start', rect: [20, 1040, 80, 1070] }] }
      : { ms: 3, area: [0, 0, 1000, 800], lines: [] }),
  },
}), {}, async (c) => {
  const r = await c.act('click_text', { text: 'Start' });
  assert.deepEqual(r.clicked.rect, [20, 1040, 80, 1070]);
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'move')[1], { x: 50, y: 1055, smooth: true });
}));

test('windows lists the visible windows; focus_window brings the best match to the front', () => withComputerOpts(richHelper(), {}, async (c) => {
  const w = await c.act('windows');
  assert.equal(w.windows.length, 2);
  assert.deepEqual(w.windows[1], { title: 'Calculator', process: 'CalculatorApp', pid: 5, rect: [0, 0, 300, 400], minimized: true, focused: false });
  assert.equal('hwnd' in w.windows[0], false, 'handles stay inside');
  c.helper.calls.length = 0;
  const r = await c.act('focus_window', { window: 'calc' });
  assert.deepEqual(r, { focused: { title: 'Calculator', process: 'CalculatorApp' } });
  assert.deepEqual(names(c), ['cursor', 'windows', 'focus_window']);
  assert.deepEqual(c.helper.calls[2][1], { hwnd: 9 });
  await assert.rejects(c.act('focus_window', { window: 'photoshop' }), /No open window matches "photoshop".*Calculator/);
  await assert.rejects(c.act('focus_window', {}), /window/i);
}));

test('focus_window says so when Windows refuses', () => withComputerOpts(richHelper({ over: { focus_window: () => ({ ok: false }) } }), {}, async (c) => {
  await assert.rejects(c.act('focus_window', { window: 'notepad' }), /wouldn't bring "Untitled - Notepad" to the front/);
}));

test('window on an acting step brings that window to the front first', () => withComputerOpts(richHelper(), {}, async (c) => {
  c.helper.calls.length = 0;
  const r = await c.act('type', { text: 'hello', window: 'Calculator' });
  assert.deepEqual(names(c), ['cursor', 'windows', 'focus_window', 'cursor', 'text'], 'the emergency-stop corner is checked again after the window switch');
  assert.deepEqual(c.helper.calls[2][1], { hwnd: 9 });
  assert.equal(c.helper.calls[4][1].text, 'hello');
  assert.deepEqual(r, { done: 'type', focused: { title: 'Calculator', process: 'CalculatorApp' } });
}));

test('window on an acting step with no match fails before any typing', () => withComputerOpts(richHelper(), {}, async (c) => {
  c.helper.calls.length = 0;
  await assert.rejects(c.act('type', { text: 'youtube.com', window: 'Google Chrome' }), /No open window matches "Google Chrome"/);
  assert.deepEqual(names(c), ['cursor', 'windows'], 'nothing was typed');
}));

test('window with click_element asks for focus_window and observe first', () => withComputerOpts(richHelper(), {}, async (c) => {
  c.helper.calls.length = 0;
  await assert.rejects(c.act('click_element', { element: 1, window: 'Calculator' }), /focus_window first, then observe/);
  assert.equal(names(c).some((x) => x === 'focus_window' || x === 'click' || x === 'move'), false);
}));

test('bestWindow ranks title, app name and parts, and prefers the window in front among equals', () => {
  const list = [
    { title: 'Docs - Chrome', process: 'chrome', hwnd: 1 },
    { title: 'Inbox - Chrome', process: 'chrome', hwnd: 2 },
    { title: 'Notepad', process: 'notepad', hwnd: 3 },
    { title: 'Untitled', process: 'notepad.exe', hwnd: 4 },
  ];
  assert.equal(bestWindow(list, 'notepad').hwnd, 3, 'the title is exact');
  assert.equal(bestWindow(list, 'Chrome').hwnd, 1, 'front-most of equal matches');
  assert.equal(bestWindow(list, 'inbox').hwnd, 2);
  assert.equal(bestWindow(list, 'untitled').hwnd, 4);
  assert.equal(bestWindow(list, 'docs chrome').hwnd, 1);
  assert.equal(bestWindow(list, 'zzz'), null);
  assert.equal(bestWindow([], 'x'), null);
  assert.equal(bestWindow(list, ''), null);
});

const CORNER_CASES = [
  ['click_element', { element: 1 }, true],
  ['click_text', { text: 'Hello' }, false],
  ['focus_window', { window: 'notepad' }, false],
  ['type', { text: 'x' }, false],
  ['key', { text: 'ctrl+s' }, false],
  ['scroll', { coordinate: [5, 5] }, false],
  ['left_click_drag', { start_coordinate: [1, 1], coordinate: [9, 9] }, false],
  ['right_click', { coordinate: [5, 5] }, false],
  ['left_mouse_down', {}, false],
];

test('the emergency corner stop covers every acting action, including the new ones', async () => {
  for (const [action, params, needsObserve] of CORNER_CASES) {
    const helper = richHelper();
    await withComputerOpts(helper, {}, async (c) => {
      await c.act('screenshot');
      if (needsObserve) await c.act('observe');
      helper.cursor = { x: 0, y: 0 };
      helper.calls.length = 0;
      await assert.rejects(c.act(action, params), /corner/i, action);
      const acted = names(c).filter((n) => !['cursor', 'ocr', 'windows', 'screen'].includes(n));
      assert.deepEqual(acted, [], `${action} did nothing`);
    });
  }
});

test('the emergency corner stop is not applied to looking at the screen', () => withComputerOpts(richHelper({ cursor: { x: 0, y: 0 } }), {}, async (c) => {
  const shot = await c.act('screenshot');
  assert.ok(shot.path);
  await c.act('zoom', { region: [0, 0, 100, 100] });
  await c.act('observe');
  await c.act('read_text');
  await c.act('windows');
  const pos = await c.act('cursor_position');
  assert.deepEqual(pos, { x: 0, y: 0 });
  assert.equal(names(c).filter((n) => n === 'cursor').length, 1, 'only cursor_position asked where the mouse is');
}));

test('click_text checks the corner again after reading, and does not click if sir moved there', () => withComputerOpts(richHelper({
  over: {
    ocr: (args, h) => {
      h.cursor = { x: 0, y: 0 }; // sir flicks the mouse to the corner while Windows reads the screen
      return { ms: 3, area: [0, 0, 1000, 800], lines: [{ text: 'Hello', rect: [10, 10, 60, 30] }] };
    },
  },
}), {}, async (c) => {
  await c.act('screenshot');
  await assert.rejects(c.act('click_text', { text: 'Hello' }), /corner/i);
  assert.ok(!names(c).includes('click'));
}));

test('actions run one at a time: two chats never interleave their helper calls', () => withComputerOpts(richHelper({ delay: 15 }), {}, async (c) => {
  await c.act('screenshot');
  c.helper.calls.length = 0;
  const a = c.act('type', { text: 'one' });
  const b = c.act('key', { text: 'ctrl+a' });
  const d = c.act('double_click', { coordinate: [10, 10] });
  await Promise.all([a, b, d]);
  assert.deepEqual(names(c), ['cursor', 'text', 'cursor', 'keys', 'cursor', 'move', 'click']);
}));

test('a failed action does not block the actions queued behind it', () => withComputerOpts(richHelper({ delay: 5 }), {}, async (c) => {
  const bad = c.act('left_click', { coordinate: [1, 1] }); // no screenshot yet
  const good = c.act('screenshot');
  await assert.rejects(bad, /screenshot first/i);
  assert.ok((await good).path);
}));

test('wait runs outside the queue', () => withComputerOpts(richHelper({ delay: 40 }), {}, async (c) => {
  const slow = c.act('type', { text: 'x' });
  const t0 = Date.now();
  assert.deepEqual(await c.act('wait', { duration: 0.01 }), { done: 'wait' });
  assert.ok(Date.now() - t0 < 40, 'a wait did not stand behind the typing');
  await slow;
}));

function seedShots(dir, n) {
  for (let i = 0; i < n; i++) {
    const p = join(dir, `${i % 2 ? 'screen' : 'zoom'}-2026-01-01T00-00-${String(i).padStart(2, '0')}-000Z-00${i}.${i % 3 ? 'png' : 'jpg'}`);
    writeFileSync(p, 'x');
    const t = new Date(2026, 0, 1, 0, 0, i);
    utimesSync(p, t, t);
  }
}

test('prune keeps the newest keepShots pictures and leaves everything else alone', () => withComputerOpts(richHelper(), { keepShots: 4 }, async (c, dir) => {
  seedShots(dir, 10);
  writeFileSync(join(dir, 'notes.txt'), 'mine');
  writeFileSync(join(dir, 'screen-latest.bmp'), 'mine');
  assert.equal(c.prune(), 6);
  const left = readdirSync(dir).sort();
  assert.equal(left.filter((n) => /^(screen|zoom)-.*\.(png|jpg)$/.test(n)).length, 4);
  assert.ok(left.includes('notes.txt') && left.includes('screen-latest.bmp'));
  for (const i of [6, 7, 8, 9]) assert.ok(left.some((n) => n.includes(`T00-00-0${i}-`)), `the newest (${i}) is kept`);
  assert.equal(c.prune(), 0, 'nothing more to delete');
  assert.equal(new Computer({ helper: {}, screenshotsDir: join(dir, 'missing') }).prune(), 0, 'a missing folder is fine');
}));

test('screenshots prune themselves now and then, and always keep the one just taken', () => withComputerOpts(richHelper(), { keepShots: 3 }, async (c, dir) => {
  seedShots(dir, 10);
  let last;
  for (let i = 0; i < 20; i++) last = await c.act('screenshot');
  assert.ok(existsSync(last.path), 'the newest picture survives');
  assert.ok(readdirSync(dir).length <= 3, `kept ${readdirSync(dir).length}`);
}));

// ---- v7.6: short caches for expensive looks, fresh actions, and clearer OCR errors

test('observe, read_text and windows reuse cached looks briefly and return detached copies', () => withComputerOpts(richHelper(), { cacheMs: 5000 }, async (c) => {
  const first = await c.act('observe');
  const second = await c.act('observe');
  assert.deepEqual(second, first);
  first.window.title = 'mutated';
  first.elements[0].rect[0] = 999;
  const third = await c.act('observe');
  assert.equal(third.window.title, 'Untitled - Notepad', 'a caller cannot corrupt the cache');
  assert.equal(third.elements[0].rect[0], 100);
  assert.equal(names(c).filter((n) => n === 'uia').length, 1, 'UI Automation ran once');

  const text1 = await c.act('read_text');
  text1.lines[0].rect[0] = 999;
  const text2 = await c.act('read_text');
  assert.equal(text2.lines[0].rect[0], 10, 'read_text returns a copy too');
  assert.equal(names(c).filter((n) => n === 'ocr').length, 1, 'OCR ran once');
  await c.act('read_text', { all: true });
  await c.act('read_text', { all: true });
  assert.equal(names(c).filter((n) => n === 'ocr').length, 2, 'a different area asks OCR again');

  const w1 = await c.act('windows');
  w1.windows[0].rect[0] = 999;
  const w2 = await c.act('windows');
  assert.equal(w2.windows[0].rect[0], 0);
  assert.deepEqual(w2.windows, await c.act('windows').then((r) => r.windows));
  assert.equal(names(c).filter((n) => n === 'windows').length, 1, 'windows list ran once');

  // An acting action changes the screen, so every cached look must be fresh next time.
  await c.act('type', { text: 'x' });
  c.helper.calls.length = 0;
  await c.act('read_text');
  await c.act('observe');
  await c.act('windows');
  assert.equal(names(c).filter((n) => n === 'ocr').length, 1, 'OCR refreshed after typing');
  assert.equal(names(c).filter((n) => n === 'uia').length, 1, 'UI Automation refreshed after typing');
  assert.equal(names(c).filter((n) => n === 'windows').length, 1, 'window list refreshed after typing');
}));

test('look caches expire after their short window', () => withComputerOpts(richHelper(), { cacheMs: 15 }, async (c) => {
  await c.act('read_text');
  await new Promise((r) => setTimeout(r, 30));
  await c.act('read_text');
  assert.equal(names(c).filter((n) => n === 'ocr').length, 2, 'the short cache expired');
}));

test('click_text always reads fresh and focus_window asks fresh', () => withComputerOpts(richHelper(), { cacheMs: 5000 }, async (c) => {
  await c.act('read_text');
  await c.act('read_text');
  assert.equal(names(c).filter((n) => n === 'ocr').length, 1, 'read_text reused the cache');
  c.helper.calls.length = 0;
  const clicked = await c.act('click_text', { text: 'Hello' });
  assert.ok(clicked.clicked);
  assert.equal(names(c).filter((n) => n === 'ocr').length, 1, 'click_text still read the screen');

  c.helper.calls.length = 0;
  await c.act('focus_window', { window: 'calc' });
  await c.act('focus_window', { window: 'notepad' });
  assert.equal(names(c).filter((n) => n === 'windows').length, 2, 'focus_window never uses the window-list cache');
}));

test('click_text names an out-of-range occurrence clearly', () => withComputerOpts(richHelper({
  over: { ocr: () => ({ ms: 3, area: [0, 0, 1920, 1080], lines: [{ text: 'Open', rect: [10, 10, 60, 30] }] }) },
}), {}, async (c) => {
  await assert.rejects(c.act('click_text', { text: 'Open', occurrence: 4 }), /Found "Open" only 1 time on screen; occurrence 4 is out of range\./);
  assert.ok(!names(c).includes('click'));
}));

test('read_text drops blank OCR boxes and keeps trimmed text', () => withComputerOpts(richHelper({
  over: { ocr: () => ({ ms: 2, area: [0, 0, 1000, 800], lines: [
    { text: '   ', rect: [0, 0, 10, 10] },
    { text: '  Hello   world ', rect: [10, 10, 100, 30] },
    { text: '', rect: [0, 40, 10, 50] },
  ] }) },
}), {}, async (c) => {
  const r = await c.act('read_text');
  assert.deepEqual(r.lines, [{ text: 'Hello world', rect: [10, 10, 100, 30] }]);
  assert.deepEqual(c.lastText.map((l) => l.text), ['Hello world']);
}));

test('parseKeys handles volume and media keys and literal plus combinations', () => {
  assert.deepEqual(parseKeys('volumeup'), [0xaf]);
  assert.deepEqual(parseKeys('volumedown'), [0xae]);
  assert.deepEqual(parseKeys('mute'), [0xad]);
  assert.deepEqual(parseKeys('playpause'), [0xb3]);
  assert.deepEqual(parseKeys('nexttrack'), [0xb0]);
  assert.deepEqual(parseKeys('prevtrack'), [0xb1]);
  assert.deepEqual(parseKeys('ctrl++'), [0x11, 0x10, 0xbb]);
  assert.deepEqual(parseKeys('shift++'), [0x10, 0xbb], 'Shift is not pressed twice');
  assert.deepEqual(parseKeys('ctrl+plus'), [0x11, 0x10, 0xbb]);
  assert.deepEqual(parseKeys('+'), [0x10, 0xbb]);
});

test('bestWindow understands everyday app names and aliases', () => {
  const wins = [
    { hwnd: 1, title: 'Program Manager', process: 'explorer' },
    { hwnd: 2, title: 'File Explorer', process: 'explorer' },
    { hwnd: 3, title: 'main.py - Visual Studio Code', process: 'Code' },
    { hwnd: 4, title: 'New tab', process: 'msedge' },
    { hwnd: 5, title: 'Windows Terminal', process: 'WindowsTerminal' },
  ];
  assert.equal(bestWindow(wins, 'file explorer').hwnd, 2);
  assert.equal(bestWindow(wins, 'vscode').hwnd, 3);
  assert.equal(bestWindow(wins, 'edge').hwnd, 4);
  assert.equal(bestWindow(wins, 'windows terminal').hwnd, 5);
  assert.equal(bestWindow(wins, 'nothing here'), null);
});

test('click_element refuses a disabled control without moving or clicking', () => withComputerOpts(richHelper(), {}, async (c) => {
  await c.act('observe');
  c.helper.calls.length = 0;
  await assert.rejects(c.act('click_element', { element: 3 }), /is disabled, so it cannot be clicked/);
  const acted = c.helper.calls.filter(([cmd]) => ['move', 'click', 'down'].includes(cmd));
  assert.deepEqual(acted, [], 'no cursor move and no click for a disabled control');
}));

test('scroll checks direction and amount, and with no target aims at the focused window center', () => withComputerOpts(richHelper(), {}, async (c) => {
  await assert.rejects(c.act('scroll', { scroll_direction: 'sideways', scroll_amount: 2 }), /scroll_direction must be up, down, left or right/);
  await assert.rejects(c.act('scroll', { scroll_direction: 'down', scroll_amount: 0 }), /scroll_amount must be a whole number/);
  await assert.rejects(c.act('scroll', { scroll_direction: 'down', scroll_amount: 'many' }), /scroll_amount must be a whole number/);
  c.helper.calls.length = 0;
  await c.act('scroll', { scroll_direction: 'down', scroll_amount: 2 });
  assert.deepEqual(c.helper.calls.find(([cmd]) => cmd === 'move')[1], { x: 500, y: 400, smooth: true });
  assert.deepEqual(c.helper.calls.at(-1), ['wheel', { dx: 0, dy: -2 }]);
}));

test('wait stops at once when the turn is aborted', () => withComputerOpts(richHelper(), {}, async (c) => {
  const ac = new AbortController();
  const t0 = Date.now();
  const waiting = c.act('wait', { duration: 5 }, { signal: ac.signal });
  setTimeout(() => ac.abort(), 30);
  await assert.rejects(waiting, /Stopped\./);
  assert.ok(Date.now() - t0 < 1500, 'the wait did not run its full length');
}));

test('left_mouse_up still releases the button in the corner or after an abort', () => withComputerOpts(richHelper({ cursor: { x: 0, y: 0 } }), {}, async (c) => {
  await c.act('left_mouse_up');
  assert.deepEqual(c.helper.calls.at(-1), ['up', { button: 'left' }]);
  c.helper.calls.length = 0;
  const ac = new AbortController();
  ac.abort();
  await c.act('left_mouse_up', {}, { signal: ac.signal });
  assert.deepEqual(c.helper.calls.at(-1), ['up', { button: 'left' }]);
}));
