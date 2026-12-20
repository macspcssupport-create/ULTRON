// The liquid top strip in a real browser against the demo engine: it shrinks to a rounded
// obsidian sheet fused to the top, watches the screen only when the request needs it, drops
// the reply down as a readable sheet, folds it away and reopens it with the lip arrow, shows
// Allow/Deny in the strip, and Restore (or Ctrl+M) puts the full window back. The window
// helper is faked, so no real window is ever resized by this test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../src/server.js';
import { browserExecutable } from '../src/browser.js';
import { mockQuery } from './support/mock-query.js';

const EXE = existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : browserExecutable();
const skip = !EXE && 'no browser here';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);
const WIDTH = 880, COMPACT = 78, EXPAND_MIN = 232, EXPAND_MAX = 442;

// Everything the checks need, read in one pass inside the page.
function readStrip() {
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
  };
  const css = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const s = getComputedStyle(el);
    return {
      display: s.display, overflowY: s.overflowY, bg: s.backgroundColor, bgImage: s.backgroundImage,
      radiusTL: s.borderTopLeftRadius, radiusTR: s.borderTopRightRadius, radiusBL: s.borderBottomLeftRadius, radiusBR: s.borderBottomRightRadius,
      borderTop: s.borderTopWidth, borderBottom: s.borderBottomWidth, borderLeft: s.borderLeftWidth, borderRight: s.borderRightWidth,
      outline: s.outlineStyle,
    };
  };
  const strip = document.getElementById('miniStrip');
  const borders = [...document.querySelectorAll('#miniStrip, #miniStrip *')].map((el) => {
    const s = getComputedStyle(el);
    return { id: el.id || el.className || el.tagName, top: s.borderTopWidth, right: s.borderRightWidth, bottom: s.borderBottomWidth, left: s.borderLeftWidth };
  }).filter((b) => [b.top, b.right, b.bottom, b.left].some((w) => parseFloat(w) > 0));
  const focusRing = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const s = getComputedStyle(el);
    return { outline: s.outlineStyle, shadow: s.boxShadow };
  };
  const allow = rect('#miniAllow'), deny = rect('#miniDeny');
  return {
    allowRight: allow ? allow.right : -1, allowTop: allow ? allow.top : -1, allowBottom: allow ? allow.bottom : -1, denyRight: deny ? deny.right : -1,
    mini: document.documentElement.classList.contains('mini'),
    strip: rect('#miniStrip'), shell: rect('.mini-shell'), bar: rect('.mini-bar'), orb: rect('.mini-orb'),
    input: rect('#miniInput'), send: rect('#miniSend'), restore: rect('#miniRestore'), lip: rect('#miniTuck'), answer: rect('#miniAnswer'),
    cssStrip: css('#miniStrip'), cssShell: css('.mini-shell'), cssAnswer: css('#miniAnswer'), cssPre: css('#miniAnswer pre'),
    classes: strip ? strip.className : '',
    status: document.getElementById('miniStatus').textContent,
    focus: document.activeElement?.id,
    sendDisabled: document.getElementById('miniSend').disabled,
    lipDisabled: document.getElementById('miniTuck').disabled,
    lipLabel: document.getElementById('miniTuck').getAttribute('aria-label'),
    lipExpanded: document.getElementById('miniTuck').getAttribute('aria-expanded'),
    lipArrowOpacity: getComputedStyle(document.querySelector('#miniTuck svg')).opacity,
    lipArrowTransform: getComputedStyle(document.querySelector('#miniTuck svg')).transform,
    answerDisplay: document.querySelector('#miniAnswer') ? getComputedStyle(document.querySelector('#miniAnswer')).display : null,
    answerHtml: document.getElementById('miniAnswerBody').innerHTML,
    answerText: document.getElementById('miniAnswerBody').innerText,
    confirmHidden: document.getElementById('miniConfirm').hidden,
    others: [...document.body.children].filter((el) => el.id !== 'miniStrip').filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.id || el.tagName),
    oldNodes: document.querySelectorAll('.mini-top, .mini-dot, .mini-row').length,
    borders,
    scrollH: document.documentElement.scrollHeight,
    viewportW: window.innerWidth, viewportH: window.innerHeight,
    sendFloat: focusRing('#miniSend'),
    sendFocusable: (() => { const b = document.getElementById('miniSend'); return !!b && !b.disabled; })(),
  };
}

test('the liquid top strip: Obsidian Drop, adaptive screen watch, dropped reply sheet with lip tuck/reopen, and restore', { skip, timeout: 180000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-mini-window-'));
  const shotDir = mkdtempSync(join(tmpdir(), 'ultron-mini-ui-'));
  const shot = join(shotDir, 'screen.jpg');
  writeFileSync(shot, JPEG);
  const calls = [];
  const original = { left: 100, top: 100, right: 1500, bottom: 1000, style: 0x16cf0000, exStyle: 0x100, showCmd: 1, normalLeft: 100, normalTop: 100, normalRight: 1500, normalBottom: 1000 };
  let mini = false;
  const computer = {
    helper: {
      call: async (cmd, args = {}) => {
        calls.push({ cmd, args });
        if (cmd !== 'window_frame') return {};
        if (args.mode === 'mini') {
          mini = true;
          return { ok: true, mini: true, hwnd: 7, bounds: { left: 500, top: 0, width: 880, height: args.height || 78 }, original };
        }
        if (args.mode === 'restore') {
          mini = false;
          return { ok: true, mini: false, restored: true, bounds: { left: 100, top: 100, width: 1400, height: 900 } };
        }
        return { ok: true, mini };
      },
    },
    prune() {},
    setDetail() {},
    async act(action) {
      calls.push({ cmd: 'act', action });
      if (action === 'screenshot') return { path: shot, mime: 'image/jpeg' };
      throw new Error(`Unexpected computer action in the strip test: ${action}`);
    },
  };
  const s = await startServer({
    dataDir: dir,
    port: 0,
    queryFn: mockQuery,
    home: dir,
    schedulerEveryMs: 1e6,
    watcherEveryMs: 1e6,
    digestEveryMs: 1e6,
    notifyDesktopFn: () => {},
    makeComputer: () => computer,
    ollama: { base: 'http://127.0.0.1:9', detectHardwareFn: async () => ({ ramGB: 32, cpuCores: 8, gpu: null }) },
  });
  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-gpu'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: 'no-preference' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('ultron.boot', 'off');
    localStorage.setItem('ultron.effects', 'full');
  });
  try {
    await page.goto(s.url);
    await page.waitForFunction(() => document.getElementById('miniBtn') && document.documentElement.dataset.hack);
    const posts = [];
    let mirror = Promise.resolve();
    // Like the OS window, the test viewport follows every sheet resize the core is asked for.
    page.on('request', (r) => {
      if (r.method() !== 'POST') return;
      const path = new URL(r.url()).pathname;
      if (!/^\/api\/(mini|chat|confirm)$/.test(path)) return;
      const body = r.postDataJSON();
      posts.push({ path, body });
      if (path === '/api/mini') {
        if (body.on === true && body.height) mirror = mirror.then(() => page.setViewportSize({ width: WIDTH, height: body.height })).catch(() => {});
        if (body.on === false) mirror = mirror.then(() => page.setViewportSize({ width: 1400, height: 900 })).catch(() => {});
      }
    });
    const settle = async () => {
      await mirror.catch(() => {});
      // Let the drop animation finish so geometry is read in its resting place.
      await page.waitForFunction(() => {
        const st = document.getElementById('miniStrip');
        if (!st || !st.classList.contains('mini-open')) return true;
        return document.getAnimations().filter((a) => {
          const t = a.effect && a.effect.target;
          return t && t.closest && t.closest('#miniAnswer');
        }).every((a) => a.playState === 'finished');
      }, null, { timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(30);
    };
    const miniPosts = () => posts.filter((p) => p.path === '/api/mini').map((p) => p.body);
    const chats = () => posts.filter((p) => p.path === '/api/chat');
    const shots = () => calls.filter((c) => c.cmd === 'act' && c.action === 'screenshot');
    const waitOpen = (textRe = /Reply ready/) => page.waitForFunction((src) => {
      const st = document.getElementById('miniStrip');
      return st.classList.contains('mini-open') && !st.classList.contains('mini-busy') && new RegExp(src).test(document.getElementById('miniStatus').textContent);
    }, textRe.source, { timeout: 40000 });

    assert.equal(await page.locator('#miniBtn').isVisible(), true, 'the top bar has a strip button');

    // 1. Shrink: the page paints the strip, and the helper gets the exact liquid geometry.
    await page.click('#miniBtn');
    await page.waitForFunction(() => document.documentElement.classList.contains('mini') && !document.getElementById('miniStrip').hidden);
    await page.waitForFunction(() => /^Ready/.test(document.getElementById('miniStatus').textContent));
    await settle();
    const enter = miniPosts()[0];
    assert.equal(enter.on, true);
    assert.equal(enter.height, COMPACT);
    assert.ok(enter.chrome && typeof enter.chrome.w === 'number' && typeof enter.chrome.h === 'number', 'the browser chrome size rides with the request');
    assert.ok(Number.isFinite(enter.dpr) && enter.dpr > 0, 'the display scale rides with the request');
    const miniCall = calls.find((c) => c.cmd === 'window_frame' && c.args.mode === 'mini');
    assert.ok(miniCall, 'the window helper was asked to make the strip');
    assert.equal(miniCall.args.width, WIDTH);
    assert.equal(miniCall.args.height, COMPACT);
    assert.equal(miniCall.args.top, 0, 'the sheet sticks to the top edge');
    assert.equal(miniCall.args.radius, 30, 'the bottom corners are 30px');
    assert.equal(miniCall.args.scale, enter.dpr);
    assert.equal(miniCall.args.chromeW, enter.chrome.w);
    assert.equal(miniCall.args.chromeH, enter.chrome.h);

    const idle = await page.evaluate(readStrip);
    assert.equal(idle.others.length, 0, 'nothing but the strip shows');
    assert.equal(idle.oldNodes, 0, 'the old boxy strip nodes are gone');
    assert.deepEqual(idle.borders, [], 'no element in the strip draws a border or white outline');
    assert.equal(idle.strip.width, WIDTH, 'the strip fills the window width');
    assert.equal(idle.strip.height, COMPACT, 'compact window is 78px tall');
    assert.equal(Math.round(idle.shell.height), 64, 'the shell is 64px tall, with the 14px lip below it');
    assert.equal(idle.shell.width, WIDTH);
    assert.equal(idle.cssShell.radiusTL, '0px', 'no top radius: the sheet is fused to the top');
    assert.equal(idle.cssShell.radiusTR, '0px');
    assert.equal(idle.cssShell.radiusBL, '30px', 'rounded bottom corners');
    assert.equal(idle.cssShell.radiusBR, '30px');
    assert.equal(idle.cssShell.borderTop, '0px');
    assert.equal(idle.cssShell.borderBottom, '0px');
    assert.match(idle.cssShell.bgImage, /radial-gradient/, 'the sheet is painted with obsidian gradients');
    assert.match(idle.cssShell.bgImage, /linear-gradient/);
    assert.equal(idle.cssStrip.bg, 'rgb(4, 2, 4)', 'the strip base is obsidian, not white or pure black');
    assert.equal(Math.round(idle.bar.top), 0);
    assert.equal(Math.round(idle.bar.height), 64);
    assert.equal(Math.round(idle.orb.width), 30);
    assert.equal(Math.round(idle.orb.height), 30);
    assert.ok(idle.input.height >= 21 && idle.input.height <= 23, 'the input is a single clean line');
    assert.ok(idle.input.width > 300, 'the input is usable');
    assert.ok(idle.send.right <= WIDTH && idle.restore.right <= WIDTH, 'the controls stay inside the strip');
    assert.ok(idle.send.bottom <= 64 && idle.restore.bottom <= 64, 'the controls stay inside the 64px shell');
    assert.equal(Math.round(idle.lip.width), 176, 'the pendant lip is 176px wide');
    assert.equal(Math.round(idle.lip.height), 30, 'the lip hit target is 30px tall');
    assert.equal(Math.round(idle.lip.left), (WIDTH - 176) / 2, 'the lip is centred');
    assert.equal(Math.round(idle.lip.top), COMPACT - 30, 'the lip overlaps the shell by 16px and protrudes 14px');
    assert.equal(Math.round(idle.lip.bottom), COMPACT);
    assert.ok(idle.restore.bottom <= idle.lip.top, 'the lip never covers the bar controls');
    assert.equal(idle.lipDisabled, true, 'the lip waits for a reply');
    assert.equal(idle.lipLabel, 'No answer to open');
    assert.equal(idle.lipArrowOpacity, '0', 'no arrow is shown before there is an answer');
    assert.equal(idle.focus, 'miniInput', 'typing goes straight into the strip input');
    assert.equal(idle.sendDisabled, true, 'Send waits for words');
    assert.equal(idle.status, 'Ready · screen only when needed', 'the idle line never claims constant watching');
    assert.doesNotMatch(idle.status, /watch(es|ing)? your screen/i);
    assert.ok(!/mini-busy|mini-open|mini-has-answer|mini-watch/.test(idle.classes), 'idle strip has no busy or open state');
    assert.equal(idle.cssStrip.outline, 'none');
    assert.ok(idle.scrollH <= COMPACT, 'nothing scrolls in the compact strip');
    assert.equal(idle.viewportW, WIDTH);
    assert.equal(idle.viewportH, COMPACT);

    // Narrow window fallback: controls still fit, nothing overflows.
    await page.setViewportSize({ width: 480, height: COMPACT });
    await page.waitForTimeout(60);
    const narrow = await page.evaluate(readStrip);
    assert.ok(narrow.input.width > 120, 'the input still has room on a narrow sheet');
    assert.ok(narrow.send.right <= 480 && narrow.restore.right <= 480, 'controls stay inside a narrow sheet');
    assert.ok(narrow.lip.width >= 150 && narrow.lip.right <= 480, 'the lip stays on screen');
    assert.equal(Math.round(narrow.lip.left + narrow.lip.width / 2), 240, 'the lip stays centred');
    await page.setViewportSize({ width: WIDTH, height: COMPACT });
    await settle();

    // 2. A request that needs no screen: auto watch decides not to look, and the reply drops down.
    await page.fill('#miniInput', 'write a short poem about rain');
    await page.press('#miniInput', 'Enter');
    await waitOpen();
    await settle();
    assert.equal(chats().length, 1);
    assert.equal(chats()[0].body.watch, 'auto', 'the strip asks the core to decide adaptively');
    assert.equal(chats()[0].body.text, 'write a short poem about rain');
    assert.equal(shots().length, 0, 'no screenshot or screen look for a poem');
    assert.equal(await page.inputValue('#miniInput'), '', 'the input clears after sending');

    const poem = await page.evaluate(readStrip);
    const poemH = Math.round(poem.strip.height);
    assert.ok(poemH >= EXPAND_MIN && poemH <= EXPAND_MAX, `the sheet fits its content (${poemH}px)`);
    assert.equal(poem.viewportH, poemH, 'the test window follows the sheet height');
    assert.equal(Math.round(poem.shell.height), poemH - 14, 'the shell ends 14px above the lip tip');
    assert.equal(poem.cssShell.radiusBL, '30px');
    assert.equal(poem.cssShell.radiusBR, '30px');
    assert.equal(Math.round(poem.bar.height), 64);
    assert.equal(poem.answerDisplay, 'block', 'the answer sheet is dropped open');
    assert.equal(Math.round(poem.answer.top), 64, 'the reply sits directly under the bar');
    assert.equal(Math.round(poem.answer.bottom), poemH - 14, 'the reply ends at the shell bottom');
    assert.equal(Math.round(poem.answer.height), poemH - 78);
    assert.equal(poem.answer.width, WIDTH);
    assert.equal(poem.cssAnswer.overflowY, 'auto', 'long replies scroll inside the sheet');
    assert.match(poem.answerText, /Systems online, sir/);
    assert.match(poem.answerHtml, /<strong>What I can do right now<\/strong>/, 'markdown is rendered, not shown as raw stars');
    assert.match(poem.answerHtml, /<pre>/, 'code blocks are rendered');
    assert.match(poem.answerHtml, /<li>/, 'lists are rendered');
    assert.equal(poem.cssPre.borderTop, '0px', 'code blocks are borderless');
    assert.deepEqual(poem.borders, [], 'the dropped sheet has no borders or white outlines');
    assert.equal(poem.lipDisabled, false, 'the lip arrow is enabled when an answer exists');
    assert.equal(poem.lipLabel, 'Put answer away');
    assert.equal(poem.lipExpanded, 'true');
    assert.equal(poem.lipArrowOpacity, '1', 'the tuck arrow is visible');
    assert.equal(Math.round(poem.lip.bottom), poemH, 'the lip stays at the bottom of the dropped sheet');
    assert.equal(Math.round(poem.lip.top), poemH - 30);
    assert.equal(Math.round(poem.lip.left + poem.lip.width / 2), WIDTH / 2, 'the lip stays centred');
    assert.match(poem.status, /Reply ready · ↑ to tuck/i);
    assert.ok(/mini-open/.test(poem.classes) && /mini-has-answer/.test(poem.classes));
    assert.ok(!/mini-busy/.test(poem.classes));
    assert.ok(poem.scrollH <= poemH, 'the page itself never scrolls');
    const grow = miniPosts().at(-1);
    assert.equal(grow.on, true);
    assert.equal(grow.height, poemH, 'the core was asked for the measured height');
    assert.deepEqual(grow.chrome, enter.chrome, 'the replay resize carries the stored browser chrome');
    assert.equal(grow.dpr, enter.dpr, 'the replay resize carries the stored display scale');
    assert.deepEqual(errors, []);

    // 3. The arrow on the lip puts the answer away: folds, shrinks to 78px, keeps the reply for reopen.
    await page.click('#miniTuck');
    await page.waitForFunction(() => {
      const st = document.getElementById('miniStrip');
      return !st.classList.contains('mini-open') && st.classList.contains('mini-has-answer') && /↓ to reopen/i.test(document.getElementById('miniStatus').textContent);
    }, null, { timeout: 10000 });
    await settle();
    const tucked = await page.evaluate(readStrip);
    assert.equal(Math.round(tucked.strip.height), COMPACT, 'the sheet folds back to the compact bar');
    assert.equal(tucked.viewportH, COMPACT);
    assert.equal(Math.round(tucked.shell.height), 64);
    assert.equal(tucked.answerDisplay, 'none', 'the answer sheet is hidden');
    assert.equal(miniPosts().at(-1).height, COMPACT, 'the core was asked to tuck to 78px');
    assert.equal(await page.evaluate(() => document.getElementById('miniAnswerBody').textContent.includes('Systems online, sir')), true, 'the answer is kept for reopening');
    assert.equal(tucked.lipDisabled, false, 'the lip can reopen the answer');
    assert.equal(tucked.lipLabel, 'Open answer');
    assert.equal(tucked.lipExpanded, 'false');
    assert.equal(tucked.lipArrowOpacity, '1', 'the reopen arrow stays visible');
    assert.notEqual(tucked.lipArrowTransform, 'none', 'the tucked arrow points the other way');
    assert.match(tucked.status, /Ready · ↓ to reopen/i);
    assert.equal(chats().length, 1, 'tucking does not resend the request');
    assert.equal(Math.round(tucked.lip.bottom), COMPACT);
    assert.equal(Math.round(tucked.lip.left + tucked.lip.width / 2), WIDTH / 2);
    assert.deepEqual(tucked.borders, []);

    // 4. The arrow reopens the stored answer without sending anything again.
    await page.click('#miniTuck');
    await waitOpen(/↑ to tuck/);
    await settle();
    const reopened = await page.evaluate(readStrip);
    const reopenedH = Math.round(reopened.strip.height);
    assert.ok(reopenedH >= EXPAND_MIN && reopenedH <= EXPAND_MAX);
    assert.ok(Math.abs(reopenedH - poemH) <= 2, 'reopening restores the same fitted height');
    assert.equal(reopened.viewportH, reopenedH);
    assert.equal(reopened.answerDisplay, 'block');
    assert.match(reopened.answerText, /Systems online, sir/);
    assert.equal(reopened.lipLabel, 'Put answer away');
    assert.equal(reopened.lipExpanded, 'true');
    assert.match(reopened.status, /Reply ready · ↑ to tuck/i);
    assert.equal(chats().length, 1, 'reopening does not resend the request');
    assert.equal(miniPosts().at(-1).height, reopenedH);
    assert.equal(shots().length, 0, 'still no screen look');

    // 5. Restore puts the full window back with the original snapshot; re-entering starts compact.
    await page.click('#miniRestore');
    await page.waitForFunction(() => !document.documentElement.classList.contains('mini') && document.getElementById('miniStrip').hidden);
    await settle();
    assert.deepEqual(miniPosts().at(-1), { on: false });
    assert.equal(page.viewportSize().width, 1400);
    const restore = calls.find((c) => c.cmd === 'window_frame' && c.args.mode === 'restore');
    assert.ok(restore, 'the window helper was asked to restore');
    assert.deepEqual(restore.args.original, original, 'the saved window layout goes back');
    assert.equal(await page.locator('#miniBtn').isVisible(), true, 'the full window is back');
    await page.waitForFunction(() => /write a short poem about rain/.test(document.getElementById('messages').innerText), null, { timeout: 5000 });
    assert.match(await page.locator('#messages').innerText(), /Systems online, sir/, 'the strip conversation is in the chat');

    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+m');
    await page.waitForFunction(() => document.documentElement.classList.contains('mini') && !document.getElementById('miniStrip').hidden && /^Ready · screen only/.test(document.getElementById('miniStatus').textContent));
    await settle();
    const again = await page.evaluate(readStrip);
    assert.equal(Math.round(again.strip.height), COMPACT);
    assert.equal(again.lipDisabled, true, 'the old answer is cleared on a fresh strip');
    assert.equal(again.answerDisplay, 'none');
    assert.ok(!/mini-open|mini-has-answer/.test(again.classes));
    assert.equal(again.answerText.trim(), '');
    assert.equal(again.focus, 'miniInput');
    assert.equal(miniPosts().at(-1).height, COMPACT);
    assert.deepEqual(again.borders, []);

    // 6. A screen question: auto watch looks once, and the new reply drops down.
    await page.fill('#miniInput', 'what is on my screen?');
    await page.press('#miniInput', 'Enter');
    await waitOpen();
    await settle();
    assert.equal(chats().length, 2);
    assert.equal(chats()[1].body.watch, 'auto');
    assert.equal(chats()[1].body.text, 'what is on my screen?');
    assert.equal(shots().length, 1, 'the screen was captured for the screen question');
    const looked = await page.evaluate(readStrip);
    const screenH = Math.round(looked.strip.height);
    assert.ok(screenH >= EXPAND_MIN && screenH <= EXPAND_MAX);
    assert.equal(looked.viewportH, screenH);
    assert.match(looked.answerText, /Systems online, sir/);
    assert.equal(looked.lipExpanded, 'true');
    assert.match(looked.status, /Reply ready · ↑ to tuck/i);
    assert.deepEqual(errors, []);

    // 7. A request that needs OK while a reply is open: the old sheet folds away, the confirm
    //    fits in the compact strip, and it survives a restore + shrink again.
    await page.fill('#miniInput', 'format drive D');
    await page.press('#miniInput', 'Enter');
    await page.waitForFunction(() => !document.getElementById('miniConfirm').hidden, null, { timeout: 30000 });
    await settle();
    assert.equal(chats().length, 3);
    assert.equal(chats()[2].body.watch, 'auto');
    assert.equal(shots().length, 1, 'a format command needs no screen look');
    const duringConfirm = await page.evaluate(readStrip);
    assert.equal(Math.round(duringConfirm.strip.height), COMPACT, 'the old answer folded back before the confirm');
    assert.equal(duringConfirm.answerDisplay, 'none');
    assert.match(duringConfirm.status, /Needs your OK/i);
    assert.equal(duringConfirm.viewportW, WIDTH);
    assert.ok(duringConfirm.allowRight <= WIDTH && duringConfirm.denyRight <= WIDTH, 'Allow and Deny fit inside the strip');
    assert.ok(duringConfirm.allowTop >= 0 && duringConfirm.allowBottom <= 64, 'Allow and Deny sit on the status line');
    assert.deepEqual(duringConfirm.borders, []);

    await page.click('#miniRestore');
    await page.waitForFunction(() => !document.documentElement.classList.contains('mini') && document.getElementById('miniStrip').hidden);
    await settle();
    assert.deepEqual(miniPosts().at(-1), { on: false });
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+m');
    await page.waitForFunction(() => document.documentElement.classList.contains('mini') && !document.getElementById('miniConfirm').hidden && /Needs your OK/i.test(document.getElementById('miniStatus').textContent), null, { timeout: 10000 });
    await settle();
    const backConfirm = await page.evaluate(() => {
      const b = (id) => document.getElementById(id).getBoundingClientRect();
      return { allow: b('miniAllow'), deny: b('miniDeny'), vw: innerWidth, vh: innerHeight };
    });
    assert.equal(backConfirm.vw, WIDTH);
    assert.equal(backConfirm.vh, COMPACT);
    assert.ok(backConfirm.allow.right <= WIDTH && backConfirm.deny.right <= WIDTH, 'the confirm buttons come back after re-entering the strip');
    await page.click('#miniAllow');
    await page.waitForFunction(() => {
      const st = document.getElementById('miniStrip');
      return st.classList.contains('mini-open') && !st.classList.contains('mini-busy')
        && /Drive D was formatted as NTFS/.test(document.getElementById('miniAnswerBody').textContent)
        && /Reply ready/i.test(document.getElementById('miniStatus').textContent);
    }, null, { timeout: 40000 });
    await settle();
    const done = await page.evaluate(readStrip);
    const doneH = Math.round(done.strip.height);
    assert.ok(doneH >= EXPAND_MIN && doneH <= EXPAND_MAX);
    assert.equal(done.viewportH, doneH);
    assert.match(done.answerText, /Drive D was formatted as NTFS/);
    assert.equal(done.confirmHidden, true);
    assert.equal(done.lipExpanded, 'true');
    assert.equal(done.lipLabel, 'Put answer away');
    assert.match(done.status, /Reply ready · ↑ to tuck/i);
    assert.deepEqual(done.borders, []);
    assert.equal(shots().length, 1, 'nothing else looked at the screen');
    const confirmPost = posts.find((p) => p.path === '/api/confirm');
    assert.ok(confirmPost && confirmPost.body.allow === true, 'Allow was sent to the core');
    assert.deepEqual(errors, [], 'no errors in the window');

    // The strip resized the window many times, but the saved layout is still the original one.
    assert.ok(miniPosts().some((p) => p.on === true && p.height > EXPAND_MIN), 'the sheet dropped down at least once');
    assert.ok(miniPosts().some((p) => p.on === true && p.height === COMPACT), 'the sheet tucked back at least once');
    for (const p of miniPosts().filter((x) => x.on === true)) {
      assert.ok(p.chrome && Number.isFinite(p.chrome.w) && Number.isFinite(p.chrome.h), 'every resize carries the browser chrome');
      assert.ok(Number.isFinite(p.dpr) && p.dpr > 0, 'every resize carries the display scale');
    }
  } finally {
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
    await s.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    rmSync(shotDir, { recursive: true, force: true });
  }
});
