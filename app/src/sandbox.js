// Ultron's sandbox: a throwaway Windows Sandbox where Ultron has absolute control.
// The host folder below is mapped to C:\Ultron inside; scripts/sandbox-bridge.ps1
// runs there and executes the jobs Ultron drops into C:\Ultron\inbox.
import { writeFileSync, readFileSync, renameSync, existsSync, mkdirSync, copyFileSync, statSync, rmSync, readdirSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_TIMER_MS = 2_147_483_647; // Node's setTimeout limit
const maxWait = (value, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.round(n), MAX_TIMER_MS);
};
const pollDelay = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 10_000) : 250;
};
const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function wsbConfig({ hostFolder, memoryMB = 4096 } = {}) {
  const host = String(hostFolder ?? '').trim();
  if (!host) throw new Error('The sandbox host folder is missing.');
  const mem = Number(memoryMB);
  const safeMem = Number.isFinite(mem) && mem > 0 ? Math.min(Math.floor(mem), 1_048_576) : 4096;
  return [
    '<Configuration>',
    '  <VGpu>Enable</VGpu>',
    '  <Networking>Enable</Networking>',
    `  <MemoryInMB>${safeMem}</MemoryInMB>`,
    '  <MappedFolders>',
    '    <MappedFolder>',
    `      <HostFolder>${xmlEscape(host)}</HostFolder>`,
    '      <SandboxFolder>C:\\Ultron</SandboxFolder>',
    '      <ReadOnly>false</ReadOnly>',
    '    </MappedFolder>',
    '  </MappedFolders>',
    '  <LogonCommand>',
    '    <Command>powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File C:\\Ultron\\bridge.ps1</Command>',
    '  </LogonCommand>',
    '</Configuration>',
    '',
  ].join('\r\n');
}

export function sandboxAvailability(platform = process.platform, env = process.env, exists = existsSync) {
  if (platform !== 'win32') return { available: false, reason: "Ultron's sandbox uses Windows Sandbox, which needs Windows." };
  const exe = win32.join((env && env.SystemRoot) || 'C:\\Windows', 'System32', 'WindowsSandbox.exe');
  if (!exists(exe)) {
    return {
      available: false,
      reason: 'Windows Sandbox is not turned on. It comes with Windows 10/11 Pro, Enterprise and Education (not Home). On those: Start > "Turn Windows features on or off" > tick Windows Sandbox > OK, then restart.',
    };
  }
  return { available: true, exe };
}

function defaultLaunch(exe) {
  return (wsbPath) => new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(exe, [wsbPath], { detached: true, stdio: 'ignore' });
    } catch (e) {
      reject(new Error(`Couldn't open Windows Sandbox: ${e.message}`));
      return;
    }
    let settled = false;
    child.once('error', (e) => {
      if (settled) return;
      settled = true;
      reject(new Error(`Couldn't open Windows Sandbox: ${e.message}`));
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}

async function defaultKillAll() {
  await Promise.all(['WindowsSandbox.exe', 'WindowsSandboxClient.exe', 'WindowsSandboxRemoteSession.exe'].map((name) => new Promise((r) => {
    execFile('taskkill', ['/IM', name, '/F'], { windowsHide: true }, () => r());
  })));
}

export class Sandbox {
  constructor({ dir, bridgeScript, launch, killAll, pollMs = 250 }) {
    if (!dir) throw new Error('The sandbox folder is missing.');
    this.dir = dir;
    this.bridgeScript = bridgeScript;
    this.launch = typeof launch === 'function' ? launch : () => {};
    this.killAll = killAll || defaultKillAll;
    this.pollMs = pollDelay(pollMs);
    this.inbox = join(dir, 'inbox');
    this.outbox = join(dir, 'outbox');
    this.files = join(dir, 'files');
    this.queue = Promise.resolve(); // run() jobs are serial inside the sandbox
  }

  static forThisPC({ dir, bridgeScript }) {
    const a = sandboxAvailability();
    return { availability: a, sandbox: a.available ? new Sandbox({ dir, bridgeScript, launch: defaultLaunch(a.exe) }) : null };
  }

  isRunning() {
    try {
      const st = statSync(join(this.dir, 'heartbeat.txt'));
      return Date.now() - st.mtimeMs < 15000;
    } catch {
      return false; // missing or swept away while we looked
    }
  }

  #prepare() {
    try {
      for (const d of [this.dir, this.inbox, this.outbox, this.files]) mkdirSync(d, { recursive: true });
      for (const f of ['ready.txt', 'heartbeat.txt']) rmSync(join(this.dir, f), { force: true });
      for (const d of [this.inbox, this.outbox]) {
        for (const f of readdirSync(d)) rmSync(join(d, f), { force: true, recursive: true });
      }
      copyFileSync(this.bridgeScript, join(this.dir, 'bridge.ps1'));
      writeFileSync(join(this.dir, 'ultron.wsb'), wsbConfig({ hostFolder: this.dir }));
    } catch (e) {
      throw new Error(`Couldn't prepare the sandbox: ${e.message}`);
    }
  }

  async start({ timeoutMs = 180000 } = {}) {
    if (this.isRunning()) return { already: true };
    this.#prepare();
    const limit = maxWait(timeoutMs, 180000);
    const since = Date.now();
    try {
      await this.launch(join(this.dir, 'ultron.wsb'));
    } catch (e) {
      const msg = String(e?.message || e || 'unknown error');
      throw new Error(/Windows Sandbox|sandbox/i.test(msg) ? msg : `Couldn't start Windows Sandbox: ${msg}`);
    }
    while (Date.now() - since < limit) {
      if (existsSync(join(this.dir, 'ready.txt'))) return { started: true, seconds: Math.round((Date.now() - since) / 1000) };
      await sleep(this.pollMs);
    }
    throw new Error('The sandbox did not come up in time. If a Windows Sandbox window opened, wait for it to finish starting and try again.');
  }

  async run(command, { timeoutMs = 120000 } = {}) {
    if (typeof command !== 'string' || !command.trim()) throw new Error('The sandbox command is empty.');
    if (!this.isRunning()) throw new Error('The sandbox is not running. Start it first (sandbox_start).');
    const limit = maxWait(timeoutMs, 120000);
    // The bridge runs jobs one at a time. A queued job's clock starts only when it
    // reaches the front, so a long job in front never makes a short one time out.
    const previous = this.queue;
    let release;
    this.queue = new Promise((resolve) => { release = resolve; });
    try {
      await previous;
      if (!this.isRunning()) throw new Error('The sandbox stopped before the command could run. Start it again (sandbox_start).');
      const id = randomUUID();
      const tmp = join(this.inbox, `${id}.tmp`);
      const script = join(this.inbox, `${id}.ps1`);
      try {
        writeFileSync(tmp, `\ufeff${command}`, 'utf8'); // BOM: Windows PowerShell then reads it as UTF-8
        renameSync(tmp, script);
      } catch (e) {
        rmSync(tmp, { force: true });
        throw new Error(`Couldn't send the command to the sandbox: ${e.message}`);
      }
      const out = join(this.outbox, `${id}.json`);
      const since = Date.now();
      while (Date.now() - since < limit) {
        if (existsSync(out)) {
          let raw;
          try {
            raw = readFileSync(out, 'utf8');
          } catch (e) {
            if (e?.code === 'ENOENT') { await sleep(this.pollMs); continue; }
            throw e;
          }
          rmSync(out, { force: true });
          let r;
          try {
            r = JSON.parse(raw.replace(/^\ufeff/, ''));
          } catch {
            throw new Error('The sandbox wrote an unreadable result. Run the command again.');
          }
          if (!r || typeof r !== 'object') throw new Error('The sandbox wrote an unreadable result. Run the command again.');
          return { exitCode: r.exitCode, output: String(r.output || '').trimEnd(), seconds: r.seconds };
        }
        if (!this.isRunning()) throw new Error('The sandbox stopped before the command finished. Start it again (sandbox_start).');
        await sleep(this.pollMs);
      }
      throw new Error(`Sandbox command timed out after ${Math.round(limit / 1000)}s (it may still be running inside).`);
    } finally {
      release();
    }
  }

  async stop() {
    if (this.isRunning()) {
      try {
        writeFileSync(join(this.inbox, 'shutdown.ps1'), '');
        const since = Date.now();
        while (Date.now() - since < 8000 && existsSync(join(this.inbox, 'shutdown.ps1'))) await sleep(this.pollMs);
      } catch {
        // Fall through to the forced stop below.
      }
    }
    try {
      await this.killAll();
    } finally {
      for (const f of ['heartbeat.txt', 'ready.txt']) rmSync(join(this.dir, f), { force: true });
      rmSync(join(this.inbox, 'shutdown.ps1'), { force: true });
    }
    return { stopped: true };
  }
}
