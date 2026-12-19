import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Autostart } from '../src/autostart.js';

// A stand-in for reg.exe that keeps the Run key in memory.
function fakeReg() {
  const values = new Map();
  const calls = [];
  const execFileFn = (file, args, opts, cb) => {
    calls.push([file, ...args]);
    const [verb, key, , name] = args;
    const id = `${key}\\${name}`;
    if (verb === 'query') {
      if (!values.has(id)) return cb(Object.assign(new Error('not found'), { code: 1 }), '', 'ERROR: The system was unable to find the specified registry key or value.');
      return cb(null, `\r\n${key}\r\n    ${name}    REG_SZ    ${values.get(id)}\r\n`, '');
    }
    if (verb === 'add') {
      values.set(id, args[args.indexOf('/d') + 1]);
      return cb(null, 'The operation completed successfully.', '');
    }
    if (verb === 'delete') {
      if (!values.has(id)) return cb(Object.assign(new Error('not found'), { code: 1 }), '', 'ERROR: not found');
      values.delete(id);
      return cb(null, 'The operation completed successfully.', '');
    }
    return cb(new Error(`unexpected ${verb}`));
  };
  return { execFileFn, values, calls };
}

test('on Windows, Ultron\'s core can start with Windows (quietly, no window) and stop doing so', async () => {
  const reg = fakeReg();
  const a = new Autostart({ platform: 'win32', root: 'C:\\Users\\sir\\ULTRON', execFileFn: reg.execFileFn });
  assert.equal(a.supported, true);
  assert.equal(await a.isOn(), false);
  assert.equal(await a.set(true), true);
  const [[, value]] = [...reg.values];
  assert.equal(value, 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\\Users\\sir\\ULTRON\\scripts\\start.ps1" -Background');
  assert.ok(reg.calls.every(([file]) => file === 'reg.exe'));
  assert.ok(reg.calls.some((c) => c.includes('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run')));
  assert.equal(await a.isOn(), true);
  assert.equal(await a.set(false), false);
  assert.equal(reg.values.size, 0);
  assert.equal(await a.set(false), false, 'turning it off twice is fine');
});

test('elsewhere it is not offered', async () => {
  const a = new Autostart({ platform: 'darwin', root: '/Users/sir/ULTRON', execFileFn: () => { throw new Error('must not run'); } });
  assert.equal(a.supported, false);
  assert.equal(await a.isOn(), false);
  await assert.rejects(a.set(true), /only on Windows/i);
});

test('an entry that starts another copy of Ultron (an older folder) is not this copy starting', async () => {
  const reg = fakeReg();
  reg.values.set('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\Ultron', 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\\Users\\sir\\Downloads\\ULTRON-v3\\scripts\\start.ps1" -Background');
  const a = new Autostart({ platform: 'win32', root: 'C:\\Users\\sir\\Documents\\ULTRON', execFileFn: reg.execFileFn });
  assert.equal(await a.status(), 'other');
  assert.equal(await a.isOn(), false);
  assert.equal(await a.set(true), true);
  assert.equal(await a.status(), 'on');
  assert.equal(await new Autostart({ platform: 'win32', root: 'C:\\Users\\sir\\Documents\\ULTRON', execFileFn: fakeReg().execFileFn }).status(), 'off');
});

test('autostart status accepts registry spacing and forward slashes', async () => {
  const reg = fakeReg();
  const a = new Autostart({ platform: 'win32', root: 'C:\\Users\\sir\\ULTRON', execFileFn: reg.execFileFn });
  await a.set(true);
  const id = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\Ultron';
  reg.values.set(id, 'powershell.exe  -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:/Users/sir/ULTRON/scripts/start.ps1" -Background');
  assert.equal(await a.status(), 'on');
});
