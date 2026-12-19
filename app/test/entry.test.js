import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const ENTRY = fileURLToPath(new URL('../server.js', import.meta.url));
const CHROMIUM = '/opt/pw-browsers/chromium';

// A port nothing uses: picked by the system, so two test runs at once never meet.
function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the core stops cleanly when Windows or the system asks it to, even with its browser open', { skip: !existsSync(CHROMIUM) && 'no Chromium here', timeout: 90000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-entry-'));
  const port = await freePort();
  const child = spawn(process.execPath, [ENTRY, '--demo', '--no-open'], {
    env: { PATH: process.env.PATH, HOME: dir, ULTRON_DATA_DIR: join(dir, 'data'), ULTRON_PORT: String(port), ULTRON_BROWSER_PATH: CHROMIUM },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (d) => { if (String(d).includes('online')) resolve(); });
      child.on('exit', (c) => reject(new Error(`exited early ${c}`)));
    });
    const page = await get(port, '/');
    const token = page.body.match(/content="([0-9a-f]{48})"/)[1];
    const nav = await new Promise((resolve, reject) => {
      const body = JSON.stringify({ kind: 'navigate', url: 'about:blank' });
      const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/api/browser/input', headers: { host: `127.0.0.1:${port}`, 'x-ultron-token': token, 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
      req.end(body);
    });
    assert.equal(nav, 200, 'browser opened');
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
    child.kill('SIGTERM');
    const r = await Promise.race([exited, new Promise((res) => setTimeout(() => res('still running'), 8000))]);
    assert.notEqual(r, 'still running', 'the core must exit after SIGTERM');
  } finally {
    child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

// A stand-in for an older (or newer) Ultron core already running on the port.
async function fakeCore(port, version) {
  const { createServer } = await import('node:http');
  const token = 'ab'.repeat(24);
  const seen = { shutdown: 0, token: null };
  const server = createServer((req, res) => {
    if (req.url === '/api/ping') return res.end(JSON.stringify({ app: 'ultron', version }));
    if (req.url === '/' && req.method === 'GET') return res.end(`<!doctype html><meta name="ultron-token" content="${token}">`);
    if (req.url === '/api/shutdown' && req.method === 'POST') {
      seen.shutdown += 1;
      seen.token = req.headers['x-ultron-token'];
      res.end('{"ok":true}');
      setTimeout(() => { server.close(); server.closeAllConnections(); }, 50);
      return undefined;
    }
    res.statusCode = 404;
    return res.end();
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { server, seen, token };
}

// Polls until check() is true or the time is up; never leaves a timer behind.
async function waitFor(check, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function startEntry(port, dir) {
  const child = spawn(process.execPath, [ENTRY, '--demo', '--no-open'], {
    env: { PATH: process.env.PATH, HOME: dir, ULTRON_DATA_DIR: join(dir, 'data'), ULTRON_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, exited, output: () => out };
}

test('a newer Ultron replaces an older core that is still running, so sir gets the new version', { timeout: 60000 }, async () => {
  const { VERSION } = await import('../src/server.js');
  const dir = mkdtempSync(join(tmpdir(), 'ultron-entry-'));
  const port = await freePort();
  const old = await fakeCore(port, '3.0.0');
  const run = startEntry(port, dir);
  try {
    let exited = false;
    run.exited.then(() => { exited = true; });
    const online = await waitFor(() => run.output().includes('online') || exited, 30000).then(() => run.output().includes('online'));
    assert.equal(old.seen.shutdown, 1, 'the old core was asked to shut down');
    assert.equal(old.seen.token, old.token, 'with its own token');
    assert.equal(online, true, `the new core came online: ${run.output()}`);
    assert.equal(JSON.parse((await get(port, '/api/ping')).body).version, VERSION);
  } finally {
    run.child.kill('SIGKILL');
    old.server.close();
    old.server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a core of the same or a newer version is reused, never stopped', { timeout: 60000 }, async () => {
  const { VERSION } = await import('../src/server.js');
  for (const version of [VERSION, '99.0.0']) {
    const dir = mkdtempSync(join(tmpdir(), 'ultron-entry-'));
    const port = await freePort();
    const running = await fakeCore(port, version);
    const run = startEntry(port, dir);
    try {
      let code = 'still running';
    run.exited.then((c) => { code = c; });
    await waitFor(() => code !== 'still running', 20000);
      assert.equal(code, 0, `exits after finding ${version} running: ${run.output()}`);
      assert.match(run.output(), /already running/);
      assert.equal(running.seen.shutdown, 0);
    } finally {
      run.child.kill('SIGKILL');
      running.server.close();
      running.server.closeAllConnections();
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
