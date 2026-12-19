import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { desktopNotifyCommand, notifyDesktop } from '../src/notify.js';

const decode = (args) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');

test('on Windows a notification is a hidden PowerShell balloon; the words travel in environment variables, not the command line', () => {
  const evil = '"; Remove-Item C:\\ -Recurse; "';
  const c = desktopNotifyCommand({ title: 'Build watch', text: `Build reached 21,000 ${evil}` }, 'win32', { iconPath: 'C:\\Ultron\\app\\public\\ultron.ico' });
  assert.equal(c.command, 'powershell.exe');
  assert.ok(c.args.includes('-NoProfile') && c.args.includes('-NonInteractive'));
  assert.ok(!c.args.join(' ').includes('Build reached'), 'no message text on the command line');
  const script = decode(c.args);
  assert.match(script, /System\.Windows\.Forms\.NotifyIcon/);
  assert.match(script, /\$env:ULTRON_NOTE_TEXT/);
  assert.equal(c.env.ULTRON_NOTE_TITLE, 'Ultron · Build watch');
  assert.ok(c.env.ULTRON_NOTE_TEXT.startsWith('Build reached 21,000'));
  assert.equal(c.env.ULTRON_NOTE_ICON, 'C:\\Ultron\\app\\public\\ultron.ico');
});

test('a long report is cut to fit a notification and an empty one still says something', () => {
  const long = desktopNotifyCommand({ title: 't', text: 'word '.repeat(200) }, 'win32', {});
  assert.ok(long.env.ULTRON_NOTE_TEXT.length <= 240);
  assert.ok(long.env.ULTRON_NOTE_TEXT.endsWith('…'));
  assert.equal(desktopNotifyCommand({ title: 't', text: '  ' }, 'win32', {}).env.ULTRON_NOTE_TEXT, 'Done.');
});

test('notification titles fit the Windows limit and control characters are cleaned', () => {
  const c = desktopNotifyCommand({ title: 'A'.repeat(100), text: 'line1\u0000\nline2' }, 'win32', {});
  assert.ok(c.env.ULTRON_NOTE_TITLE.length <= 63, 'BalloonTipTitle allows at most 63 characters');
  assert.ok(c.env.ULTRON_NOTE_TITLE.endsWith('…'));
  assert.equal(c.env.ULTRON_NOTE_TEXT, 'line1 line2');
  assert.equal(desktopNotifyCommand({ title: '', text: 'ok' }, 'win32', {}).env.ULTRON_NOTE_TITLE, 'Ultron · Update');
});

test('macOS and Linux get their own notifications; elsewhere there are none', () => {
  const mac = desktopNotifyCommand({ title: 'Brief', text: 'Ready' }, 'darwin', {});
  assert.equal(mac.command, 'osascript');
  assert.ok(!mac.args.join(' ').includes('Ready'));
  assert.match(mac.args.join(' '), /system attribute "ULTRON_NOTE_TEXT"/);
  const linux = desktopNotifyCommand({ title: 'Brief', text: 'Ready' }, 'linux', {});
  assert.equal(linux.command, 'notify-send');
  assert.deepEqual(linux.args.slice(-2), ['Ultron · Brief', 'Ready']);
  assert.equal(desktopNotifyCommand({ title: 'Brief', text: 'Ready' }, 'aix', {}), null);
});

test('showing a notification never throws, even when the tool is missing', () => {
  const calls = [];
  const spawnFn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const child = new EventEmitter();
    child.unref = () => {};
    setImmediate(() => child.emit('error', new Error('spawn ENOENT')));
    return child;
  };
  const logs = [];
  assert.equal(notifyDesktop({ title: 'Brief', text: 'Ready' }, { platform: 'linux', spawnFn, log: (m) => logs.push(m) }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.env.ULTRON_NOTE_TEXT, 'Ready');
  assert.equal(notifyDesktop({ title: 'Brief', text: 'Ready' }, { platform: 'aix', spawnFn }), false);
  return new Promise((r) => setImmediate(() => { assert.match(logs.join(' '), /ENOENT/); r(); }));
});

test('a spawn that returns no process is reported as failed', () => {
  const logs = [];
  assert.equal(notifyDesktop({ title: 'Brief', text: 'Ready' }, { platform: 'linux', spawnFn: () => null, log: (m) => logs.push(m) }), false);
  assert.match(logs.join(' '), /no process/);
});
