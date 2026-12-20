#!/usr/bin/env node
// Starts ULTRON's core (or finds the one already running) and opens its window.
//   node server.js            normal start
//   node server.js --no-open  start without opening a window
//   node server.js --demo     scripted demo engine (no Anthropic account needed)
import { request } from 'node:http';
import { startServer, VERSION } from './src/server.js';
import { defaultDataDir } from './src/paths.js';
import { openWindow } from './src/system.js';

const args = new Set(process.argv.slice(2));
const openIt = !args.has('--no-open');
const demo = args.has('--demo') || process.env.ULTRON_MOCK === '1';
const basePort = Number(process.env.ULTRON_PORT || 7777);

function call(port, { method = 'GET', path, headers = {}, body } = {}) {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port, method, path, timeout: 1500, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end(body);
  });
}

// The Ultron core on this port, if one answers: { app, version }.
async function ping(port) {
  const r = await call(port, { path: '/api/ping' });
  try {
    const info = JSON.parse(r.body);
    return info.app === 'ultron' ? info : null;
  } catch {
    return null;
  }
}

function isNewer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

// An older core is still running (it keeps going after its window closes):
// ask it to shut down the way its own Settings button does, then take its place.
async function retire(port) {
  const page = await call(port, { path: '/' });
  const token = page?.body.match(/name="ultron-token" content="([0-9a-f]+)"/)?.[1];
  if (!token) return false;
  await call(port, { method: 'POST', path: '/api/shutdown', headers: { 'x-ultron-token': token, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: '{}' });
  for (let i = 0; i < 50; i += 1) {
    if (!(await ping(port))) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

const queryFn = demo
  ? (await import('./test/support/mock-query.js')).mockQuery
  : (await import('@anthropic-ai/claude-agent-sdk')).query;

let started = false;
for (let port = basePort; port < basePort + 20; port += 1) {
  const running = await ping(port);
  if (running && isNewer(VERSION, running.version)) {
    console.log(`ULTRON ${running.version || '(older)'} is running at http://127.0.0.1:${port}/; replacing it with ${VERSION}.`);
    if (!(await retire(port))) {
      console.log('The older core did not stop; starting on another port.');
      continue;
    }
  } else if (running) {
    console.log(`ULTRON is already running at http://127.0.0.1:${port}/`);
    if (openIt) openWindow(`http://127.0.0.1:${port}/`);
    process.exit(0);
  }
  try {
    const s = await startServer({ dataDir: defaultDataDir(), port, queryFn, onShutdown: () => process.exit(0), warmUp: true, demo });
    started = true;
    const stop = () => {
      setTimeout(() => process.exit(0), 6000).unref(); // replies in progress get up to three seconds to be saved
      s.close().finally(() => process.exit(0));
    };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, stop);
    console.log(`ULTRON online at ${s.url}${demo ? ' (demo engine)' : ''}`);
    console.log(`Data folder: ${s.paths.data}`);
    if (openIt) openWindow(s.url);
    break;
  } catch (e) {
    if (e.code !== 'EADDRINUSE') {
      console.error(e);
      process.exit(1);
    }
  }
}
if (!started) {
  console.error(`ULTRON could not start: ports ${basePort} to ${basePort + 19} are all in use. Close the program using them and try again.`);
  process.exit(1);
}
