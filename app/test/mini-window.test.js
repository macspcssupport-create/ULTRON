// The minimize strip in a real browser against the demo engine: the window shrinks to a slim
// black top bar, each request from it watches the screen, an OK request shows Allow/Deny in
// the strip, and Restore (or Ctrl+M) puts the full window back. The window helper is faked,
// so no real window is ever resized by this test.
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

test('the minimize strip: a slim black top bar watches the screen on each request, asks for OK inside the strip, and restores', { skip, timeout: 150000 }, async () => {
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
          return { ok: true, mini: true, hwnd: 7, bounds: { left: 470, top: 6, width: 960, height: 64 }, original };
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
    page.on('request', (r) => {
      if (r.method() !== 'POST') return;
      const path = new URL(r.url()).pathname;
      if (/^\/api\/(mini|chat|confirm)$/.test(path)) posts.push({ path, body: r.postDataJSON() });
    });
    assert.equal(await page.locator('#miniBtn').isVisible(), true, 'the top bar has a strip button');

    // Shrink: the button asks the core, the page paints the strip, the helper makes the window 960x64.
    await page.click('#miniBtn');
    await page.waitForFunction(() => document.documentElement.classList.contains('mini') && !document.getElementById('miniStrip').hidden);
    await page.waitForFunction(() => /^Ready/.test(document.getElementById('miniStatus').textContent));
    const miniBody = posts.find((p) => p.path === '/api/mini')?.body;
    assert.equal(miniBody?.on, true);
    assert.ok(miniBody.chrome && typeof miniBody.chrome.w === 'number' && typeof miniBody.chrome.h === 'number', 'the browser chrome size rides with the request');
    const miniCall = calls.find((c) => c.cmd === 'window_frame' && c.args.mode === 'mini');
    assert.ok(miniCall, 'the window helper was asked to make the strip');
    assert.equal(miniCall.args.width, 960);
    assert.equal(miniCall.args.height, 64);

    // Mirror the real 960x64 window in the test browser.
    await page.setViewportSize({ width: 960, height: 64 });
    await page.waitForFunction(() => document.getElementById('miniInput').getBoundingClientRect().width > 150);
    const strip = await page.evaluate(() => {
      const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
      const others = [...document.body.children].filter((el) => el.id !== 'miniStrip').filter((el) => getComputedStyle(el).display !== 'none').map((el) => el.id || el.tagName);
      return {
        strip: r('miniStrip'), input: r('miniInput'), send: r('miniSend'), restore: r('miniRestore'),
        others, scrollH: document.documentElement.scrollHeight, bg: getComputedStyle(document.documentElement).backgroundColor,
        focus: document.activeElement?.id, sendDisabled: document.getElementById('miniSend').disabled,
      };
    });
    assert.equal(Math.round(strip.strip.width), 960, 'the strip fills the window width');
    assert.equal(Math.round(strip.strip.height), 64, 'the strip fills the 64px window');
    assert.ok(strip.input.height >= 18 && strip.input.width > 150, 'the input is usable');
    assert.ok(strip.send.right <= 960 && strip.restore.right <= 960 && strip.send.bottom <= 64, 'the controls stay inside the strip');
    assert.deepEqual(strip.others, [], 'nothing but the strip shows');
    assert.equal(strip.bg, 'rgb(0, 0, 0)', 'the strip is black');
    assert.ok(strip.scrollH <= 64, 'nothing scrolls');
    assert.equal(strip.focus, 'miniInput', 'typing goes straight into the strip input');
    assert.equal(strip.sendDisabled, true, 'Send waits for words');

    // Ask from the strip: watch:true rides along, the screen is captured, the reply shows in the strip.
    await page.fill('#miniInput', 'what is on my screen?');
    await page.press('#miniInput', 'Enter');
    await page.waitForFunction(() => {
      const st = document.getElementById('miniStatus');
      return /Systems online, sir/.test(st.textContent) && !document.getElementById('miniStrip').classList.contains('mini-busy');
    }, null, { timeout: 40000 });
    const chat1 = posts.filter((p) => p.path === '/api/chat')[0];
    assert.ok(chat1, 'the chat request was sent');
    assert.equal(chat1.body.watch, true, 'the strip asks the core to look at the screen');
    assert.equal(chat1.body.text, 'what is on my screen?');
    assert.ok(calls.some((c) => c.cmd === 'act' && c.action === 'screenshot'), 'the screen was captured for the request');
    assert.equal(await page.inputValue('#miniInput'), '', 'the input clears after sending');

    // A command that needs OK: the Allow/Deny buttons appear in the strip and work there.
    await page.fill('#miniInput', 'format drive D');
    await page.press('#miniInput', 'Enter');
    await page.waitForFunction(() => !document.getElementById('miniConfirm').hidden, null, { timeout: 30000 });
    const confirmBox = await page.evaluate(() => {
      const b = (id) => document.getElementById(id).getBoundingClientRect();
      return { allow: b('miniAllow'), deny: b('miniDeny'), status: document.getElementById('miniStatus').textContent };
    });
    assert.match(confirmBox.status, /Needs your OK/);
    assert.ok(confirmBox.allow.right <= 960 && confirmBox.deny.right <= 960 && confirmBox.allow.top >= 0, 'the OK buttons fit in the strip');

    // Bring the full window back while the OK is still waiting, then shrink again: the strip
    // shows the same Allow/Deny buttons again instead of losing them.
    await page.click('#miniRestore');
    await page.waitForFunction(() => !document.documentElement.classList.contains('mini') && document.getElementById('miniStrip').hidden);
    await page.setViewportSize({ width: 1400, height: 900 });
    assert.deepEqual(posts.filter((p) => p.path === '/api/mini').at(-1)?.body, { on: false });
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+m');
    await page.waitForFunction(() => document.documentElement.classList.contains('mini') && !document.getElementById('miniConfirm').hidden && /Needs your OK/.test(document.getElementById('miniStatus').textContent), null, { timeout: 10000 });
    await page.setViewportSize({ width: 960, height: 64 });
    await page.waitForFunction(() => document.getElementById('miniAllow').getBoundingClientRect().right <= 960);
    await page.click('#miniAllow');
    await page.waitForFunction(() => {
      const st = document.getElementById('miniStatus');
      return /Drive D was formatted as NTFS/.test(st.textContent) && !document.getElementById('miniStrip').classList.contains('mini-busy') && document.getElementById('miniConfirm').hidden;
    }, null, { timeout: 40000 });
    const confirmPost = posts.find((p) => p.path === '/api/confirm');
    assert.ok(confirmPost && confirmPost.body.allow === true, 'Allow was sent to the core');
    assert.deepEqual(errors, []);

    // Restore: the page leaves strip mode and the helper puts the window back.
    await page.click('#miniRestore');
    await page.waitForFunction(() => !document.documentElement.classList.contains('mini') && document.getElementById('miniStrip').hidden);
    await page.setViewportSize({ width: 1400, height: 900 });
    assert.deepEqual(posts.filter((p) => p.path === '/api/mini').at(-1)?.body, { on: false });
    const restore = calls.find((c) => c.cmd === 'window_frame' && c.args.mode === 'restore');
    assert.ok(restore, 'the window helper was asked to restore');
    assert.deepEqual(restore.args.original, original, 'the saved window layout goes back');
    assert.equal(await page.locator('#miniBtn').isVisible(), true, 'the full window is back');
    await page.waitForFunction(() => /what is on my screen\?/.test(document.getElementById('messages').innerText), null, { timeout: 5000 });
    assert.match(await page.locator('#messages').innerText(), /Drive D was formatted as NTFS/, 'the strip conversation is in the chat');

    // Ctrl+M toggles strip mode from the full window too.
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+m');
    await page.waitForFunction(() => document.documentElement.classList.contains('mini') && /^Ready/.test(document.getElementById('miniStatus').textContent));
    await page.keyboard.press('Control+m');
    await page.waitForFunction(() => !document.documentElement.classList.contains('mini') && document.getElementById('miniStrip').hidden);
    assert.equal(posts.filter((p) => p.path === '/api/mini').length, 6, 'three enters and three restores');
    assert.deepEqual(errors, [], 'no errors in the window');
  } finally {
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
    await s.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    rmSync(shotDir, { recursive: true, force: true });
  }
});
