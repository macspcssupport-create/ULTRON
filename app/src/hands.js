// Talks to Ultron's hands helper (scripts/hands.ps1 on Windows) over stdin/stdout,
// one JSON object per line. Restarts it if it dies or gets stuck.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

const READY_MS = 30_000; // PowerShell start plus the C# compile: 1-3 s, more with antivirus
const TYPE_MS_PER_CHAR = 50; // typing runs at about 16 ms a character
const MAX_TIMER_MS = 2_147_483_647; // Node's setTimeout limit

// A usable millisecond limit: invalid or non-positive values fall back, and huge
// values (or Infinity) are clamped so setTimeout never fires at once by mistake.
function timeLimit(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.round(n), MAX_TIMER_MS);
}

// How long one command may run before the helper counts as stuck. Typing grows with the
// text; reading the screen (OCR) and listing controls (UI Automation) take longer.
export function callTimeout(cmd, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  switch (cmd) {
    case 'text':
      return timeLimit(15_000 + TYPE_MS_PER_CHAR * String(a.text ?? '').length, 15_000);
    case 'ocr':
      return 45_000;
    case 'uia': {
      const own = timeLimit(a.timeoutMs, 12_000);
      return timeLimit(own + 10_000, 22_000);
    }
    case 'capture':
      return 30_000;
    case 'window_frame':
      return 20_000;
    default:
      return 15_000;
  }
}

const noop = () => {};
const span = (ms) => (ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`);

export class HandsHelper {
  constructor({ command, args, log, readyTimeoutMs = READY_MS } = {}) {
    this.command = command;
    this.args = args;
    this.log = log || noop;
    this.readyTimeoutMs = timeLimit(readyTimeoutMs, READY_MS);
    this.proc = null; // the running helper: { child, ready, pending, last, ... }
    this.nextId = 1;
  }

  // The helper process, or null when it isn't running.
  get child() {
    return this.proc?.child || null;
  }

  #start() {
    let child;
    try {
      child = spawn(this.command, this.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      throw new Error(`Ultron's hands couldn't start: ${e.message}`);
    }
    const proc = { child, pending: new Map(), last: Promise.resolve(), stderr: '', started: false, rl: null };
    proc.ready = new Promise((ok, bad) => { proc.markReady = ok; proc.failReady = bad; });
    proc.ready.catch(noop);
    proc.readyTimer = setTimeout(() => this.#end(proc, `no answer in ${span(this.readyTimeoutMs)}`, { kill: true }), this.readyTimeoutMs);
    this.proc = proc;
    // A write racing the helper's exit fails with EPIPE; the exit itself is reported below.
    child.stdin.on('error', (e) => this.log(`Ultron's hands: ${e.message}`));
    const rl = createInterface({ input: child.stdout });
    proc.rl = rl;
    rl.on('line', (line) => this.#reply(proc, line));
    child.stderr.on('data', (d) => { proc.stderr = (proc.stderr + d).slice(-2000); });
    child.on('exit', (code, signal) => this.#end(proc, code === null && signal ? `signal ${signal}` : `exit ${code}`));
    child.on('error', (e) => this.#end(proc, e.message));
  }

  #reply(proc, line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; } // not ours (e.g. a PowerShell warning)
    if (msg?.ready) {
      clearTimeout(proc.readyTimer);
      proc.started = true;
      proc.markReady();
      return;
    }
    const p = proc.pending.get(msg?.id);
    if (!p) return; // a late answer to a call that already timed out
    proc.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result ?? {});
    else p.reject(new Error(msg.error || 'Hands helper error'));
  }

  // The helper is gone, or is being put down: every call waiting on it fails with the reason.
  #end(proc, why, { kill = false } = {}) {
    clearTimeout(proc.readyTimer);
    if (this.proc !== proc) return;
    this.proc = null;
    const last = proc.stderr.trim() ? `: ${proc.stderr.trim().split('\n').pop().trim()}` : '';
    const err = new Error(`Ultron's hands ${proc.started ? 'stopped' : "didn't start"} (${why}${last})`);
    proc.failReady(err);
    for (const p of proc.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    proc.pending.clear();
    try { proc.rl?.close(); } catch { /* already closed */ }
    if (kill) {
      try { proc.child.kill(); } catch { /* already gone */ }
    }
    this.log(err.message);
  }

  async call(cmd, args = {}, timeoutMs) {
    if (typeof cmd !== 'string' || !cmd.trim()) throw new Error('Hands command is missing.');
    const limit = timeLimit(timeoutMs, callTimeout(cmd, args));
    if (!this.proc) this.#start();
    const proc = this.proc;
    await proc.ready;
    if (this.proc !== proc) throw new Error(`Ultron's hands stopped before "${cmd}"`);
    const id = this.nextId++;
    // The helper answers one command at a time, in order: this call's clock starts when the
    // call before it is done, so a short call never times out behind a long one.
    const before = proc.last;
    const answer = new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null };
      proc.pending.set(id, entry);
      before.then(() => {
        if (proc.pending.has(id)) entry.timer = setTimeout(() => this.#stuck(proc, id, cmd), limit);
      });
      try {
        proc.child.stdin.write(`${asciiJson({ id, cmd, args })}\n`, (e) => {
          if (e && this.proc === proc) this.#end(proc, `couldn't send "${cmd}": ${e.message}`, { kill: true });
        });
      } catch (e) {
        this.#end(proc, `couldn't send "${cmd}": ${e.message}`, { kill: true });
      }
    });
    proc.last = answer.then(noop, noop);
    return answer;
  }

  // A call ran past its time limit. The helper's loop is serial, so everything behind it
  // would wait forever: fail the call, put the helper down and start a fresh one.
  #stuck(proc, id, cmd) {
    const p = proc.pending.get(id);
    if (!p) return;
    proc.pending.delete(id);
    p.reject(new Error(`Ultron's hands timed out on "${cmd}"`));
    if (this.proc !== proc) return;
    this.#end(proc, `stuck on "${cmd}", restarting`, { kill: true });
    try {
      this.#start();
    } catch (e) {
      this.log(e.message); // the next call will try again
    }
  }

  isRunning() {
    return Boolean(this.proc);
  }

  stop() {
    if (this.proc) this.#end(this.proc, 'shut down', { kill: true });
  }
}
