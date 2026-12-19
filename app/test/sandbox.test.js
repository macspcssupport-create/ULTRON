import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, mkdirSync, readFileSync, readdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { wsbConfig, sandboxAvailability, Sandbox } from '../src/sandbox.js';

const BRIDGE = fileURLToPath(new URL('../scripts/sandbox-bridge.ps1', import.meta.url));

test('the .wsb file maps Ultron\'s folder and starts the bridge at logon', () => {
  const xml = wsbConfig({ hostFolder: 'C:\\Users\\Sam & Co\\AppData\\Roaming\\Ultron\\sandbox' });
  assert.match(xml, /<HostFolder>C:\\Users\\Sam &amp; Co\\AppData\\Roaming\\Ultron\\sandbox<\/HostFolder>/);
  assert.match(xml, /<SandboxFolder>C:\\Ultron<\/SandboxFolder>/);
  assert.match(xml, /<ReadOnly>false<\/ReadOnly>/);
  assert.match(xml, /<Command>powershell\.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File C:\\Ultron\\bridge\.ps1<\/Command>/);
  assert.match(xml, /<Networking>Enable<\/Networking>/);
});

test('availability: needs Windows with the Sandbox feature', () => {
  assert.equal(sandboxAvailability('win32', { SystemRoot: 'C:\\Windows' }, () => true).available, true);
  const home = sandboxAvailability('win32', { SystemRoot: 'C:\\Windows' }, () => false);
  assert.equal(home.available, false);
  assert.match(home.reason, /Pro|Enterprise|Education/);
  const mac = sandboxAvailability('darwin', {}, () => true);
  assert.equal(mac.available, false);
  assert.match(mac.reason, /Windows/);
});

test('the .wsb config sanitizes memory and escapes the host folder', () => {
  const xml = wsbConfig({ hostFolder: 'C:\\A "B" & <x>', memoryMB: '4096</MemoryInMB><Networking>Disable' });
  assert.match(xml, /<MemoryInMB>4096<\/MemoryInMB>/);
  assert.match(xml, /<HostFolder>C:\\A &quot;B&quot; &amp; &lt;x&gt;<\/HostFolder>/);
  assert.match(wsbConfig({ hostFolder: 'C:\\Work', memoryMB: '2048' }), /<MemoryInMB>2048<\/MemoryInMB>/);
  assert.match(wsbConfig({ hostFolder: 'C:\\Work', memoryMB: -5 }), /<MemoryInMB>4096<\/MemoryInMB>/);
  assert.match(wsbConfig({ hostFolder: 'C:\\Work', memoryMB: Infinity }), /<MemoryInMB>4096<\/MemoryInMB>/);
  assert.throws(() => wsbConfig({ hostFolder: '   ' }), /host folder/i);
});

// A fake bridge for tests that need only the inbox/outbox protocol.
function fakeBridge(sb, reply) {
  let count = 0;
  const timer = setInterval(() => {
    if (!existsSync(sb.inbox)) return;
    for (const f of readdirSync(sb.inbox)) {
      if (!f.endsWith('.ps1') || f === 'shutdown.ps1') continue;
      const job = join(sb.inbox, f);
      const raw = readFileSync(job, 'utf8');
      rmSync(job, { force: true });
      const id = f.slice(0, -4);
      const finish = (result, text = `\ufeff${JSON.stringify(result)}`) => writeFileSync(join(sb.outbox, `${id}.json`), text);
      reply({ raw, id, index: count++, finish });
    }
  }, 5);
  return { stop: () => clearInterval(timer), total: () => count };
}

// ---- the real bridge script, run with PowerShell 7 standing in for the sandbox
const PWSH = '/tmp/claude-0/s/476023831397/scratchpad/pwsh/pwsh';
const havePwsh = existsSync(PWSH);

async function withSandbox(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sandbox-'));
  let child;
  const sb = new Sandbox({
    dir,
    bridgeScript: BRIDGE,
    // instead of WindowsSandbox.exe, start the bridge right here
    launch: () => { child = spawn(PWSH, ['-NoProfile', '-File', join(dir, 'bridge.ps1')], { stdio: 'ignore' }); },
    killAll: async () => { child?.kill(); },
  });
  try {
    await fn(sb, dir);
  } finally {
    child?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('commands run inside the sandbox and their output and exit code come back', { skip: !havePwsh && 'no PowerShell here', timeout: 60000 }, () => withSandbox(async (sb) => {
  await sb.start({ timeoutMs: 30000 });
  assert.equal(sb.isRunning(), true);
  const r = await sb.run("Write-Output ('sum=' + (2 + 3)); Write-Output 'Café ✓'; exit 7", { timeoutMs: 20000 });
  assert.equal(r.exitCode, 7);
  assert.match(r.output, /sum=5/);
  assert.match(r.output, /Café ✓/);
}));

test('a command that runs too long times out and does not block the next one', { skip: !havePwsh && 'no PowerShell here', timeout: 60000 }, () => withSandbox(async (sb) => {
  await sb.start({ timeoutMs: 30000 });
  await assert.rejects(sb.run('Start-Sleep -Seconds 4', { timeoutMs: 800 }), /timed out/i);
  const r = await sb.run("Write-Output 'next'", { timeoutMs: 20000 });
  assert.match(r.output, /next/);
}));

test('running before starting is a clear error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sandbox-'));
  try {
    const sb = new Sandbox({ dir, bridgeScript: BRIDGE, launch: () => {}, killAll: async () => {} });
    await assert.rejects(sb.run('   '), /command is empty/i);
    await assert.rejects(sb.run('dir'), /not running/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('start cleans old files, waits for ready, and reuses a running sandbox', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sandbox-'));
  const bridge = join(dir, 'bridge-src.ps1');
  writeFileSync(bridge, '# bridge');
  mkdirSync(join(dir, 'inbox'));
  mkdirSync(join(dir, 'outbox'));
  mkdirSync(join(dir, 'inbox', 'old-dir'));
  writeFileSync(join(dir, 'inbox', 'old.ps1'), 'old');
  writeFileSync(join(dir, 'outbox', 'old.json'), '{}');
  writeFileSync(join(dir, 'ready.txt'), 'stale');
  writeFileSync(join(dir, 'heartbeat.txt'), 'stale');
  utimesSync(join(dir, 'heartbeat.txt'), new Date(0), new Date(0));
  let launches = 0;
  const sb = new Sandbox({
    dir, bridgeScript: bridge, pollMs: 5, killAll: async () => {},
    launch: async (wsb) => {
      launches += 1;
      assert.equal(existsSync(wsb), true);
      assert.match(readFileSync(wsb, 'utf8'), /<HostFolder>/);
      assert.equal(existsSync(join(dir, 'inbox', 'old.ps1')), false);
      assert.equal(existsSync(join(dir, 'outbox', 'old.json')), false);
      assert.equal(existsSync(join(dir, 'inbox', 'old-dir')), false);
      assert.equal(existsSync(join(dir, 'ready.txt')), false);
      setTimeout(() => writeFileSync(join(dir, 'ready.txt'), 'ready'), 25);
    },
  });
  try {
    const r = await sb.start({ timeoutMs: 500 });
    assert.equal(r.started, true);
    assert.equal(launches, 1);
    writeFileSync(join(dir, 'heartbeat.txt'), 'now');
    assert.equal(sb.isRunning(), true);
    assert.deepEqual(await sb.start({ timeoutMs: 100 }), { already: true });
    assert.equal(launches, 1);
    utimesSync(join(dir, 'heartbeat.txt'), new Date(0), new Date(0));
    assert.equal(sb.isRunning(), false);
    rmSync(join(dir, 'heartbeat.txt'));
    assert.equal(sb.isRunning(), false, 'a missing heartbeat is not a crash');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed or timed-out launch gives a clear error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sandbox-'));
  const bridge = join(dir, 'bridge-src.ps1');
  writeFileSync(bridge, '# bridge');
  try {
    const failed = new Sandbox({ dir, bridgeScript: bridge, launch: async () => { throw new Error('nope'); }, killAll: async () => {} });
    await assert.rejects(failed.start({ timeoutMs: 100 }), /Couldn't start Windows Sandbox: nope/);
    const slow = new Sandbox({ dir, bridgeScript: bridge, pollMs: 5, launch: async () => {}, killAll: async () => {} });
    await assert.rejects(slow.start({ timeoutMs: 40 }), /did not come up in time/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run sends a UTF-8 script, returns the result, and handles bad or missing results', { timeout: 8000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sandbox-'));
  const bridge = join(dir, 'bridge-src.ps1');
  writeFileSync(bridge, '# bridge');
  const sb = new Sandbox({ dir, bridgeScript: bridge, pollMs: 5, launch: () => {}, killAll: async () => {} });
  mkdirSync(sb.inbox, { recursive: true });
  mkdirSync(sb.outbox, { recursive: true });
  writeFileSync(join(dir, 'heartbeat.txt'), 'now');
  let mode = 'ok';
  let rawSeen = '';
  const bridgeFake = fakeBridge(sb, ({ raw, id, finish }) => {
    rawSeen = raw;
    if (mode === 'ok') finish({ id, exitCode: 0, output: 'Café ✓\r\n', seconds: 0.1 });
    else if (mode === 'bad') finish(null, '\ufeff{oops');
  });
  try {
    const r = await sb.run("Write-Output 'Café ✓'", { timeoutMs: 500 });
    assert.equal(bridgeFake.total(), 1);
    assert.equal(r.exitCode, 0);
    assert.equal(r.output, 'Café ✓');
    assert.equal(rawSeen.charCodeAt(0), 0xfeff, 'PowerShell reads the script as UTF-8');
    assert.match(rawSeen, /Café ✓/);
    assert.equal(readdirSync(sb.outbox).length, 0, 'the result file is removed after it is read');
    mode = 'bad';
    await assert.rejects(sb.run('bad result'), /unreadable result/i);
    mode = 'none';
    await assert.rejects(sb.run('too slow', { timeoutMs: 30 }), /timed out after/i);
    rmSync(join(dir, 'heartbeat.txt'));
    await assert.rejects(sb.run('no sandbox'), /stopped before|not running/i);
  } finally {
    bridgeFake.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent runs wait their turn, so a short queued job is not timed out by a long one', { timeout: 8000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sandbox-'));
  const bridge = join(dir, 'bridge-src.ps1');
  writeFileSync(bridge, '# bridge');
  const sb = new Sandbox({ dir, bridgeScript: bridge, pollMs: 5, launch: () => {}, killAll: async () => {} });
  mkdirSync(sb.inbox, { recursive: true });
  mkdirSync(sb.outbox, { recursive: true });
  writeFileSync(join(dir, 'heartbeat.txt'), 'now');
  const bridgeFake = fakeBridge(sb, ({ raw, id, index, finish }) => {
    const result = { id, exitCode: 0, output: raw.includes('first') ? 'first done' : 'second done', seconds: 0.1 };
    if (index === 0) setTimeout(() => finish(result), 180);
    else finish(result);
  });
  try {
    const first = sb.run('first', { timeoutMs: 1000 });
    const second = sb.run('second', { timeoutMs: 120 });
    const [a, b] = await Promise.all([first, second]);
    assert.match(a.output, /first done/);
    assert.match(b.output, /second done/);
  } finally {
    bridgeFake.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stop asks the bridge to shut down, kills leftovers, and clears markers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-sandbox-'));
  const bridge = join(dir, 'bridge-src.ps1');
  writeFileSync(bridge, '# bridge');
  mkdirSync(join(dir, 'inbox'), { recursive: true });
  mkdirSync(join(dir, 'outbox'), { recursive: true });
  writeFileSync(join(dir, 'heartbeat.txt'), 'now');
  writeFileSync(join(dir, 'ready.txt'), 'ready');
  let killed = 0;
  let watcher;
  const sb = new Sandbox({ dir, bridgeScript: bridge, pollMs: 5, launch: () => {}, killAll: async () => { killed += 1; clearInterval(watcher); } });
  watcher = setInterval(() => {
    const p = join(dir, 'inbox', 'shutdown.ps1');
    if (existsSync(p)) rmSync(p, { force: true });
  }, 5);
  try {
    assert.deepEqual(await sb.stop(), { stopped: true });
    assert.equal(killed, 1);
    assert.equal(existsSync(join(dir, 'heartbeat.txt')), false);
    assert.equal(existsSync(join(dir, 'ready.txt')), false);
    assert.equal(existsSync(join(dir, 'inbox', 'shutdown.ps1')), false);
  } finally {
    clearInterval(watcher);
    rmSync(dir, { recursive: true, force: true });
  }
});
