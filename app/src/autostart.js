// "Start with Windows": a value in the current user's Run key starts Ultron's
// core quietly at sign-in (no window), so scheduled tasks run after a restart.
// It shows up in Task Manager's Startup apps, where sir can switch it off too.
import { execFile } from 'node:child_process';
import { win32 } from 'node:path';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const NAME = 'Ultron';

export class Autostart {
  constructor({ platform = process.platform, root, execFileFn = execFile }) {
    Object.assign(this, { platform, root, execFileFn });
  }

  get supported() {
    return this.platform === 'win32';
  }

  commandLine() {
    return `powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "${win32.join(this.root, 'scripts', 'start.ps1')}" -Background`;
  }

  #reg(args) {
    return new Promise((resolve) => {
      this.execFileFn('reg.exe', args, { windowsHide: true, timeout: 10000, maxBuffer: 64 * 1024 }, (err, stdout = '') => resolve({ ok: !err, stdout: String(stdout) }));
    });
  }

  // 'on': this copy starts with Windows; 'other': the entry starts another copy
  // (an older Ultron folder); 'off': nothing starts.
  async status() {
    if (!this.supported) return 'off';
    const r = await this.#reg(['query', RUN_KEY, '/v', NAME]);
    if (!r.ok || !/start\.ps1/i.test(r.stdout)) return 'off';
    // Registry output can add spacing or use forward slashes; compare normalized text.
    const norm = (s) => String(s || '').toLowerCase().replace(/\//g, '\\').replace(/\s+/g, ' ').trim();
    return norm(r.stdout).includes(norm(this.commandLine())) ? 'on' : 'other';
  }

  async isOn() {
    return (await this.status()) === 'on';
  }

  async set(on) {
    if (!this.supported) throw new Error('Starting with the computer is only on Windows for now.');
    if (on) await this.#reg(['add', RUN_KEY, '/v', NAME, '/t', 'REG_SZ', '/d', this.commandLine(), '/f']);
    else await this.#reg(['delete', RUN_KEY, '/v', NAME, '/f']);
    return this.isOn();
  }
}
