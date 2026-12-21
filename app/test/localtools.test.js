import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import { createLocalToolkit, guardFromHook, headTail, tidyPowerShell } from '../src/localtools.js';
import { computerToolDefs } from '../src/tools.js';

const WIN = process.platform === 'win32';
const SHELL = WIN ? 'PowerShell' : 'Bash';
const dirOf = () => mkdtempSync(join(tmpdir(), 'ultron-lt-'));

// Backups, activity and guard stand-ins that remember what they were asked.
function nets({ deny = null } = {}) {
  const log = { before: [], add: [], finish: [], guard: [] };
  return {
    log,
    backups: { before: (id, abs) => log.before.push([id, abs]), list: () => [] },
    activity: { add: (e) => { log.add.push(e); return { n: log.add.length }; }, finish: (entry, r) => log.finish.push({ entry, r }) },
    guard: async (g) => {
      log.guard.push(g);
      return deny && deny(g) ? { allowed: false, reason: 'Blocked by the safety check: not now.' } : { allowed: true };
    },
  };
}

// A fake process: says its output, then ends with a code (or never ends).
function fakeSpawn({ out = '', code = 0, hang = false, seen = [] } = {}) {
  return (cmd, argv, opts) => {
    seen.push({ cmd, argv, opts });
    const child = new EventEmitter();
    child.pid = 5150;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(() => {
      if (out) child.stdout.write(out);
      if (hang) return;
      child.emit('exit', code);
      child.emit('close', code);
    });
    return child;
  };
}

const text = (t) => ({ content: [{ type: 'text', text: t }] });

// A small registry like the real one: computer, browser_* and a couple of Ultron tools.
function fakeDefs(calls = []) {
  const def = (name, inputSchema, reply = 'ok') => ({ name, description: `${name} tool`, inputSchema, handler: async (args, extra) => { calls.push({ name, args, extra }); return typeof reply === 'function' ? reply(args) : text(reply); } });
  return [
    def('computer', { action: z.enum(['screenshot', 'observe', 'click', 'type']), coordinate: z.array(z.number()).optional(), text: z.string().optional() }, (a) => ({ content: [{ type: 'text', text: `did ${a.action}` }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }] })),
    def('browser_open', { url: z.string(), new_tab: z.boolean().optional() }, 'opened'),
    def('browser_read', {}, 'page text'),
    def('browser_click', { ref: z.string().optional(), selector: z.string().optional(), right: z.boolean().optional(), double: z.boolean().optional() }, 'clicked'),
    def('browser_select', { ref: z.string().optional(), selector: z.string().optional(), value: z.string().optional(), label: z.string().optional(), index: z.number().optional() }, 'selected'),
    def('browser_hover', { ref: z.string().optional(), selector: z.string().optional() }, 'hovered'),
    def('browser_wait', { selector: z.string().optional(), text: z.string().optional(), ms: z.number().optional(), timeout: z.number().optional() }, 'waited'),
    def('browser_screenshot', {}, 'shot'),
    def('browser_nav', { action: z.enum(['back', 'forward', 'reload', 'close', 'new_tab', 'tabs', 'close_tab', 'switch_tab']), index: z.number().optional() }, 'navigated'),
    def('remember', { fact: z.string(), importance: z.number().optional() }, 'remembered'),
    def('schedule_task', { when: z.string(), prompt: z.string(), repeat: z.boolean().optional() }, 'scheduled'),
  ];
}

// ---- shape ---------------------------------------------------------------------------

test('the toolkit offers shell, read, write and edit, plus what the registry has', () => {
  const bare = createLocalToolkit({ defs: [], cwd: tmpdir() });
  assert.deepEqual(bare.names, ['shell', 'read', 'write', 'edit']);
  assert.deepEqual(bare.schemas.map((s) => s.type), ['function', 'function', 'function', 'function']);
  assert.equal(bare.schemas[0].function.parameters.required[0], 'command');
  assert.match(bare.promptSpec, /^shell\(command, timeout_s\?\): /);
  assert.ok(JSON.stringify(bare.schemas).length < 1500, 'a few hundred tokens at most');

  const full = createLocalToolkit({ defs: fakeDefs(), cwd: tmpdir(), vision: false });
  assert.deepEqual(full.names, ['shell', 'read', 'write', 'edit', 'computer', 'browser', 'ultron']);
  const browser = full.schemas.find((s) => s.function.name === 'browser').function;
  assert.deepEqual(browser.parameters.properties.action.enum, ['open', 'read', 'click', 'select', 'hover', 'wait', 'back', 'forward', 'reload', 'close', 'new_tab', 'tabs', 'close_tab', 'switch_tab'], 'no screenshot action for a model that reads text');
  const ultron = full.schemas.find((s) => s.function.name === 'ultron').function;
  assert.match(ultron.description, /remember\(fact, importance\?\)/);
  assert.match(ultron.description, /schedule_task\(when, prompt, repeat\?\)/);
  assert.equal(ultron.description.includes('computer('), false);
  assert.equal(ultron.description.includes('browser_'), false);

  const comp = full.schemas.find((s) => s.function.name === 'computer').function;
  assert.match(comp.description, /take over this PC/i);
  assert.match(comp.description, /left_click with coordinate/);
  assert.equal(/\bclick with coordinate/.test(comp.description), false, 'no made-up click action: the real one is left_click');
  assert.match(comp.description, /actions: several steps/);
  assert.equal(/screenshot \(the picture\)/.test(comp.description), false, 'a text-only model is not told to take pictures');

  const seeing = createLocalToolkit({ defs: fakeDefs(), cwd: tmpdir(), vision: true });
  assert.ok(seeing.schemas.find((s) => s.function.name === 'browser').function.parameters.properties.action.enum.includes('screenshot'));
  assert.match(seeing.schemas.find((s) => s.function.name === 'computer').function.description, /screenshot \(the picture\)/);
  assert.equal(seeing.knows('shell'), true);
  assert.equal(seeing.knows('powershell'), true, 'an alias small models reach for');
  assert.equal(seeing.knows('ls'), true, 'list aliases reach the read tool');
  assert.equal(seeing.knows('list_files'), true);
  assert.equal(seeing.knows('update_file'), true, 'edit aliases are understood');
  assert.equal(seeing.knows('remember'), true);
  assert.equal(seeing.knows('fly_to_moon'), false);
});

// ---- shell ---------------------------------------------------------------------------

test('shell runs a real command and reports the exit code', async () => {
  const dir = dirOf();
  const tk = createLocalToolkit({ defs: [], cwd: dir, hack: true });
  const ok = await tk.run('shell', { command: WIN ? 'Write-Output "hello from ultron"' : 'echo "hello from ultron"' }, {});
  assert.equal(ok.canonical, SHELL);
  assert.deepEqual(ok.input, { command: WIN ? 'Write-Output "hello from ultron"' : 'echo "hello from ultron"' });
  assert.equal(ok.isError, false);
  assert.match(ok.output, /^exit 0 \(\d+\.\ds\)\nhello from ultron$/);

  const cwdOut = await tk.run('shell', { command: WIN ? '(Get-Location).Path' : 'pwd' }, {});
  assert.ok(cwdOut.output.toLowerCase().includes(dir.toLowerCase().replace(/^.*[\\/]/, '')), 'it runs in the working folder');

  const bad = await tk.run('shell', { command: WIN ? 'cmd /c "exit 7"' : 'exit 7' }, {});
  assert.equal(bad.isError, true);
  assert.match(bad.output, /^exit 7 /);
});

test('shell: a cmdlet error at the end of a script is exit 1, not a quiet exit 0', { skip: !WIN && 'PowerShell only' }, async () => {
  const tk = createLocalToolkit({ defs: [], cwd: dirOf(), hack: true });
  const failed = await tk.run('shell', { command: 'Get-Item C:\\ultron-no-such-folder-xyz' }, {});
  assert.equal(failed.isError, true);
  assert.match(failed.output, /^exit 1 /);
  assert.match(failed.output, /Cannot find path/);
  assert.equal(/CategoryInfo|FullyQualifiedErrorId/.test(failed.output), false);
  const recovered = await tk.run('shell', { command: 'Get-Item C:\\ultron-no-such-folder-xyz -ErrorAction SilentlyContinue; Write-Output fine' }, {});
  assert.equal(recovered.isError, false);
  assert.match(recovered.output, /^exit 0 .*\nfine$/);
});

test('shell keeps the start and the end of long output', async () => {
  const tk = createLocalToolkit({ defs: [], cwd: dirOf(), hack: true });
  const r = await tk.run('shell', { command: WIN ? '1..3000 | ForEach-Object { "line $_" }' : 'seq 1 3000 | sed "s/^/line /"' }, {});
  assert.ok(r.output.length < 3300, `output was ${r.output.length} characters`);
  assert.match(r.output, /line 1\r?\n/);
  assert.match(r.output, /characters cut/);
  assert.match(r.output, /line 3000$/);
  assert.equal(headTail('short'), 'short');
  const cut = headTail('a'.repeat(5000), 1000);
  assert.ok(cut.length <= 1010);
  assert.match(cut, /characters cut/);
});

test('shell: PowerShell errors lose their padding', () => {
  const raw = [
    'C:\\Users\\x\\AppData\\Local\\Temp\\ultron-shell\\u-1a2b3c4d5e6f.ps1 : Cannot find path \'C:\\nope\' because it does not exist.',
    'At C:\\Users\\x\\AppData\\Local\\Temp\\ultron-shell\\u-1a2b3c4d5e6f.ps1:4 char:1',
    '+ Get-Item C:\\nope',
    '+ ~~~~~~~~~~~~~~~~',
    '    + CategoryInfo          : ObjectNotFound: (C:\\nope:String) [Get-Item], ItemNotFoundException',
    '    + FullyQualifiedErrorId : PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand',
    '',
  ].join('\n');
  const tidy = tidyPowerShell(raw).trim();
  assert.equal(tidy, "Cannot find path 'C:\\nope' because it does not exist.");
});

test('shell: a time limit stops the command and says so', async () => {
  const killed = [];
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), hack: true, spawnFn: fakeSpawn({ out: 'half done\n', hang: true }), killTreeFn: (pid, child) => { killed.push(pid); child.emit('exit', 1); child.emit('close', 1); } });
  const t0 = Date.now();
  const r = await tk.run('shell', { command: 'Start-Sleep 99', timeout_s: 1 }, {});
  assert.ok(Date.now() - t0 < 4000);
  assert.deepEqual(killed, [5150]);
  assert.equal(r.isError, true);
  assert.match(r.output, /^Timed out after 1s, so it was stopped\.\nhalf done/);
});

test('shell: the real timeout kills the whole process tree', { skip: !WIN && 'uses PowerShell child processes' }, async () => {
  const dir = dirOf();
  const pidFile = join(dir, 'child.pid');
  const tk = createLocalToolkit({ defs: [], cwd: dir, hack: true });
  const cmd = `$p = Start-Process powershell.exe -ArgumentList '-NoProfile','-Command','Start-Sleep 90' -PassThru -WindowStyle Hidden; Set-Content -LiteralPath '${pidFile}' -Value $p.Id; Start-Sleep 90`;
  let childPid = 0;
  try {
    const r = await tk.run('shell', { command: cmd, timeout_s: 8 }, {});
    assert.match(r.output, /^Timed out after 8s/);
    assert.equal(r.isError, true);
    assert.ok(existsSync(pidFile), 'the command got as far as starting its child');
    childPid = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(childPid > 0);
    let alive = true;
    for (let i = 0; i < 30 && alive; i += 1) {
      try {
        process.kill(childPid, 0);
        await new Promise((r2) => setTimeout(r2, 100));
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, 'the grandchild is gone too');
  } finally {
    if (childPid) {
      try {
        process.kill(childPid);
      } catch {
        // already gone: good
      }
    }
  }
});

test('shell: stopping kills it at once', async () => {
  const ac = new AbortController();
  const killed = [];
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), hack: true, spawnFn: fakeSpawn({ hang: true }), killTreeFn: (pid, child) => { killed.push(pid); child.emit('close', 1); } });
  setTimeout(() => ac.abort(), 50);
  const r = await tk.run('shell', { command: 'Start-Sleep 99' }, { signal: ac.signal });
  assert.deepEqual(killed, [5150]);
  assert.match(r.output, /^Stopped\./);
  assert.equal(r.isError, true);
  const already = await tk.run('shell', { command: 'x' }, { signal: ac.signal });
  assert.equal(already.output, 'Stopped.');
  assert.deepEqual(killed, [5150], 'nothing was started once stopped');
});

test('shell: on Windows it runs a UTF-8 .ps1 through powershell.exe and removes it', async () => {
  const seen = [];
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), platform: 'win32', hack: true, spawnFn: fakeSpawn({ out: 'hi', seen }) });
  const r = await tk.run('shell', { command: 'Get-Date' }, {});
  assert.equal(r.canonical, 'PowerShell');
  assert.equal(seen[0].cmd, 'powershell.exe');
  assert.deepEqual(seen[0].argv.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']);
  assert.match(seen[0].argv[5], /u-[0-9a-f]{12}\.ps1$/);
  assert.equal(seen[0].opts.windowsHide, true);
  assert.equal(existsSync(seen[0].argv[5]), false, 'the temp script is removed');

  const unix = [];
  const tk2 = createLocalToolkit({ defs: [], cwd: tmpdir(), platform: 'linux', hack: true, spawnFn: fakeSpawn({ out: 'hi', seen: unix }) });
  const r2 = await tk2.run('shell', { command: 'ls' }, {});
  assert.equal(r2.canonical, 'Bash');
  assert.deepEqual([unix[0].cmd, unix[0].argv], ['bash', ['-c', 'ls']]);
});

test('shell: the temp script is UTF-8 with a BOM and forces UTF-8 output', async () => {
  let script = null;
  const spawnFn = (cmd, argv) => {
    const raw = readFileSync(argv[5]);
    script = { raw, text: raw.toString('utf8') };
    return fakeSpawn({ out: 'x' })(cmd, argv, {});
  };
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), platform: 'win32', hack: true, spawnFn });
  await tk.run('shell', { command: 'Write-Output "caf\u00e9"' }, {});
  assert.deepEqual([...script.raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(script.text, /OutputEncoding/);
  assert.match(script.text, /Write-Output "caf\u00e9"/);
  assert.match(script.text, /LASTEXITCODE/);
});

test('shell: an empty command and a start failure are plain errors', async () => {
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), hack: true, spawnFn: () => { throw new Error('spawn ENOENT'); } });
  const empty = await tk.run('shell', { command: '  ' }, {});
  assert.deepEqual([empty.isError, empty.output], [true, 'shell needs a command.']);
  const failed = await tk.run('shell', { command: 'dir' }, {});
  assert.equal(failed.isError, true);
  assert.match(failed.output, /Couldn't run the command: spawn ENOENT/);
});

// ---- guard, activity, backups ---------------------------------------------------------

test('guard: a deny becomes an error result and the command never starts', async () => {
  const n = nets({ deny: (g) => /Remove-Item/.test(g.input.command) });
  const seen = [];
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), guard: n.guard, backups: n.backups, activity: n.activity, chatId: 'c1', spawnFn: fakeSpawn({ out: 'ran', seen }) });
  const denied = await tk.run('shell', { command: 'Remove-Item -Recurse C:\\x' }, { replyId: 'r1' });
  assert.equal(denied.isError, true);
  assert.equal(denied.output, 'Blocked by the safety check: not now.');
  assert.equal(denied.canonical, SHELL);
  assert.equal(seen.length, 0);
  assert.deepEqual(n.log.guard.map((g) => [g.tool, g.input.command]), [[SHELL, 'Remove-Item -Recurse C:\\x']]);
  assert.equal(n.log.finish[0].r.ok, false);

  const fine = await tk.run('shell', { command: 'Get-Date' }, { replyId: 'r1' });
  assert.equal(fine.isError, false);
  assert.equal(seen.length, 1);
  assert.equal(n.log.finish[1].r.ok, true);

  const crashing = createLocalToolkit({ defs: [], cwd: tmpdir(), guard: async () => { throw new Error('boom'); }, spawnFn: fakeSpawn({ seen }) });
  const c = await crashing.run('shell', { command: 'x' }, {});
  assert.equal(c.isError, true);
  assert.match(c.output, /safety check failed, so the command did not run: boom/);
  assert.equal(seen.length, 1, 'a broken guard does not let the command through');
});

test('guard: only shell calls are asked about, and the signal and id travel with them', async () => {
  const n = nets();
  const dir = dirOf();
  const ac = new AbortController();
  const tk = createLocalToolkit({ defs: fakeDefs(), cwd: dir, guard: n.guard, spawnFn: fakeSpawn({}) });
  await tk.run('write', { path: 'a.txt', content: 'x' }, { replyId: 'r1' });
  await tk.run('read', { path: 'a.txt' }, {});
  await tk.run('remember', { fact: 'f' }, {});
  assert.equal(n.log.guard.length, 0);
  await tk.run('shell', { command: 'Get-Date' }, { signal: ac.signal, toolUseId: 'tu1' });
  assert.equal(n.log.guard.length, 1);
  assert.equal(n.log.guard[0].signal, ac.signal);
  assert.equal(n.log.guard[0].toolUseId, 'tu1');
});

test('hack mode: the guard is never asked, nothing is backed up or logged', async () => {
  const n = nets({ deny: () => true });
  const dir = dirOf();
  const seen = [];
  const tk = createLocalToolkit({ defs: [], cwd: dir, hack: true, guard: n.guard, backups: n.backups, activity: n.activity, chatId: 'c1', spawnFn: fakeSpawn({ out: 'done', seen }) });
  const sh = await tk.run('shell', { command: 'Remove-Item -Recurse C:\\x' }, { replyId: 'r1' });
  assert.equal(sh.isError, false);
  assert.equal(seen.length, 1);
  writeFileSync(join(dir, 'f.txt'), 'old');
  await tk.run('write', { path: 'f.txt', content: 'new' }, { replyId: 'r1' });
  await tk.run('edit', { path: 'f.txt', old: 'new', new: 'newer' }, { replyId: 'r1' });
  assert.equal(readFileSync(join(dir, 'f.txt'), 'utf8'), 'newer');
  assert.deepEqual(n.log, { before: [], add: [], finish: [], guard: [] });
  assert.equal(tk.hack, true);
  assert.equal(tk.changes('r1'), 0);
});

test('backups and activity: written once per file change and per tool, unless hack', async () => {
  const n = nets();
  const dir = dirOf();
  const tk = createLocalToolkit({ defs: [], cwd: dir, guard: n.guard, backups: n.backups, activity: n.activity, chatId: 'chat9', spawnFn: fakeSpawn({}) });
  await tk.run('write', { path: 'a.txt', content: 'one\ntwo\n' }, { replyId: 'r7' });
  await tk.run('edit', { path: 'a.txt', old: 'two', new: 'three' }, { replyId: 'r7' });
  await tk.run('read', { path: 'a.txt' }, { replyId: 'r7' });
  assert.deepEqual(n.log.before, [['r7', join(dir, 'a.txt')], ['r7', join(dir, 'a.txt')]]);
  assert.equal(n.log.add.length, 3);
  assert.deepEqual(n.log.add.map((e) => e.tool), ['Write', 'Edit', 'Read']);
  assert.equal(n.log.add[0].chatId, 'chat9');
  assert.equal(n.log.add[0].replyId, 'r7');
  assert.equal(n.log.add[0].sub, false);
  assert.match(n.log.add[0].summary, /^Wrote .*a\.txt/);
  assert.equal(n.log.finish.length, 3);
  assert.deepEqual(n.log.finish.map((f) => f.r.ok), [true, true, true]);
  assert.deepEqual(n.log.finish[0].entry, { n: 1 });

  const failing = await tk.run('read', { path: 'missing.txt' }, { replyId: 'r7' });
  assert.equal(failing.isError, true);
  assert.equal(n.log.finish.at(-1).r.ok, false);

  const counted = createLocalToolkit({ defs: [], cwd: dir, backups: { before() {}, list: (id) => (id === 'r7' ? ['a', 'b', 'c'] : []) } });
  assert.equal(counted.changes('r7'), 3);
  assert.equal(counted.changes('other'), 0);
  assert.equal(counted.changes(null), 0);
});

test('a backup that fails stops the change, so nothing is lost silently', async () => {
  const dir = dirOf();
  writeFileSync(join(dir, 'keep.txt'), 'precious');
  const tk = createLocalToolkit({ defs: [], cwd: dir, backups: { before() { throw new Error('disk full'); }, list: () => [] } });
  const w = await tk.run('write', { path: 'keep.txt', content: 'gone' }, { replyId: 'r1' });
  assert.equal(w.isError, true);
  assert.match(w.output, /Couldn't back up .*keep\.txt first, so it was left unchanged: disk full/);
  const e = await tk.run('edit', { path: 'keep.txt', old: 'precious', new: 'x' }, { replyId: 'r1' });
  assert.equal(e.isError, true);
  assert.equal(readFileSync(join(dir, 'keep.txt'), 'utf8'), 'precious');
});

test('guardFromHook turns the PreToolUse hook into a guard', async () => {
  const calls = [];
  const hook = async (input, id, ctx) => {
    calls.push({ input, id, ctx });
    return input.tool_input.command === 'bad' ? { hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Declined by sir.' } } : {};
  };
  const g = guardFromHook(hook, { cwd: 'C:\\Work' });
  const ac = new AbortController();
  assert.deepEqual(await g({ tool: 'PowerShell', input: { command: 'bad' }, signal: ac.signal, toolUseId: 't1' }), { allowed: false, reason: 'Declined by sir.' });
  assert.deepEqual(await g({ tool: 'PowerShell', input: { command: 'fine' }, signal: ac.signal, toolUseId: 't2' }), { allowed: true });
  assert.deepEqual(calls[0].input, { hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: 'bad' }, tool_use_id: 't1', cwd: 'C:\\Work' });
  assert.equal(calls[0].id, 't1');
  assert.equal(calls[0].ctx.signal, ac.signal);
  const noReason = guardFromHook(async () => ({ hookSpecificOutput: { permissionDecision: 'deny' } }));
  assert.equal((await noReason({ tool: 'x', input: {} })).reason, 'Blocked by the safety check.');
});

test('onStart hears the canonical name before anything runs', async () => {
  const order = [];
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), guard: async () => { order.push('guard'); return { allowed: true }; }, spawnFn: fakeSpawn({}) });
  await tk.run('shell', { command: 'Get-Date' }, { onStart: ({ canonical, input }) => order.push(`start ${canonical} ${input.command}`) });
  assert.deepEqual(order, [`start ${SHELL} Get-Date`, 'guard']);
});

// ---- files ---------------------------------------------------------------------------

test('read: line ranges, folders, missing and binary files', async () => {
  const dir = dirOf();
  const lines = Array.from({ length: 450 }, (_, i) => `line ${i + 1}`);
  writeFileSync(join(dir, 'big.txt'), lines.join('\n'));
  writeFileSync(join(dir, 'bin.dat'), Buffer.from([1, 2, 0, 3, 4]));
  writeFileSync(join(dir, 'empty.txt'), '');
  mkdirSync(join(dir, 'sub'));
  const tk = createLocalToolkit({ defs: [], cwd: dir });

  const first = await tk.run('read', { path: 'big.txt' }, {});
  assert.equal(first.canonical, 'Read');
  assert.equal(first.input.file_path, join(dir, 'big.txt'));
  assert.match(first.output, /^.*big\.txt · lines 1-200 of 450 \(next: offset 201\)\nline 1\nline 2\n/);
  assert.ok(first.output.endsWith('line 200'));

  const mid = await tk.run('read', { path: join(dir, 'big.txt'), offset: '440', limit: 50 }, {});
  assert.match(mid.output, /lines 440-450 of 450\nline 440\n/);
  assert.equal(mid.output.includes('(next:'), false);
  assert.ok(mid.output.endsWith('line 450'));

  const past = await tk.run('read', { path: 'big.txt', offset: 999 }, {});
  assert.equal(past.isError, true);
  assert.match(past.output, /has 450 lines; line 999 is past the end/);

  const folder = await tk.run('read', { path: '.' }, {});
  assert.match(folder.output, /^Folder .* \(4 items\):\nsub\\\nbig\.txt {2}\d/);
  assert.match(folder.output, /empty\.txt {2}0 B/);

  assert.match((await tk.run('read', { path: 'empty.txt' }, {})).output, /is empty\.$/);
  const bin = await tk.run('read', { path: 'bin.dat' }, {});
  assert.deepEqual([bin.isError, /binary file/.test(bin.output)], [true, true]);
  const missing = await tk.run('read', { path: 'nope.txt' }, {});
  assert.deepEqual([missing.isError, /^No such file or folder: /.test(missing.output)], [true, true]);
  assert.equal((await tk.run('read', {}, {})).output, 'read needs a path.');
  const alias = await tk.run('read_file', { file_path: 'big.txt', limit: 2 }, {});
  assert.match(alias.output, /lines 1-2 of 450 \(next: offset 3\)\nline 1\nline 2$/);
});

test('read: UTF-16 files are decoded and long lines are cut', async () => {
  const dir = dirOf();
  writeFileSync(join(dir, 'u16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('first\r\nsecond', 'utf16le')]));
  writeFileSync(join(dir, 'wide.txt'), 'y'.repeat(20000));
  const tk = createLocalToolkit({ defs: [], cwd: dir });
  assert.match((await tk.run('read', { path: 'u16.txt' }, {})).output, /lines 1-2 of 2\nfirst\nsecond$/);
  const wide = await tk.run('read', { path: 'wide.txt' }, {});
  assert.ok(wide.output.length < 6200);
  assert.match(wide.output, /…\(line cut\)$/);
});

test('write: creates folders, overwrites, refuses a folder', async () => {
  const dir = dirOf();
  const tk = createLocalToolkit({ defs: [], cwd: dir });
  const made = await tk.run('write', { path: 'deep\\er/new.txt', content: 'a\nb\n' }, {});
  assert.equal(made.canonical, 'Write');
  assert.match(made.output, /^Created .*new\.txt \(3 lines, 4 B\)\.$/);
  assert.equal(readFileSync(join(dir, 'deep', 'er', 'new.txt'), 'utf8'), 'a\nb\n');
  const again = await tk.run('write', { path: 'deep/er/new.txt', content: 'z' }, {});
  assert.match(again.output, /^Overwrote /);
  const folder = await tk.run('write', { path: 'deep', content: 'z' }, {});
  assert.deepEqual([folder.isError, /is a folder/.test(folder.output)], [true, true]);
  assert.equal((await tk.run('write', { path: 'x.txt' }, {})).output, 'write needs content.');
  assert.equal((await tk.run('write', { content: 'x' }, {})).output, 'write needs a path.');
  const obj = await tk.run('write', { path: 'data.json', content: { a: 1 } }, {});
  assert.equal(obj.isError, false);
  assert.equal(JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8')).a, 1, 'an object is written as JSON');
});

test('edit: exact text, unique unless all, line ends kept', async () => {
  const dir = dirOf();
  const file = join(dir, 'e.txt');
  writeFileSync(file, 'alpha\nbeta\nalpha\n');
  const tk = createLocalToolkit({ defs: [], cwd: dir });

  const dup = await tk.run('edit', { path: 'e.txt', old: 'alpha', new: 'ALPHA' }, {});
  assert.equal(dup.canonical, 'Edit');
  assert.deepEqual(dup.input, { file_path: file, old_string: 'alpha', new_string: 'ALPHA' });
  assert.equal(dup.isError, true);
  assert.match(dup.output, /appears 2 times.*all: true/);
  assert.equal(readFileSync(file, 'utf8'), 'alpha\nbeta\nalpha\n');

  const one = await tk.run('edit', { path: 'e.txt', old: 'beta', new: 'BETA' }, {});
  assert.match(one.output, /replaced 1 match\.$/);
  const all = await tk.run('edit', { path: 'e.txt', old: 'alpha', new: 'A', all: 'true' }, {});
  assert.equal(all.input.replace_all, true);
  assert.match(all.output, /replaced 2 matches\.$/);
  assert.equal(readFileSync(file, 'utf8'), 'A\nBETA\nA\n');

  const none = await tk.run('edit', { path: 'e.txt', old: 'zzz', new: 'y' }, {});
  assert.match(none.output, /old text not found/);
  assert.equal((await tk.run('edit', { path: 'e.txt', old: 'A', new: 'A' }, {})).isError, true);
  assert.equal((await tk.run('edit', { path: 'nope.txt', old: 'a', new: 'b' }, {})).isError, true);
  assert.match((await tk.run('edit', { path: 'e.txt', old: 'A' }, {})).output, /needs new/);
  const del = await tk.run('edit', { path: 'e.txt', old: 'BETA\n', new: '' }, {});
  assert.equal(del.isError, false);
  assert.equal(readFileSync(file, 'utf8'), 'A\nA\n');

  writeFileSync(file, 'one\r\ntwo\r\nthree\r\n');
  await tk.run('edit', { path: 'e.txt', old: 'one\ntwo', new: '1\n2' }, {});
  assert.equal(readFileSync(file, 'utf8'), '1\r\n2\r\nthree\r\n', 'plain line ends match a CRLF file and keep it CRLF');
  writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('bom text', 'utf8')]));
  await tk.run('edit', { path: 'e.txt', old: 'bom', new: 'BOM' }, {});
  assert.deepEqual([...readFileSync(file).subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a BOM stays');
  assert.equal(readFileSync(file, 'utf8').slice(1), 'BOM text');
  writeFileSync(file, 'cost: $5\n');
  await tk.run('edit', { path: 'e.txt', old: '$5', new: "$&$'" }, {});
  assert.equal(readFileSync(file, 'utf8'), "cost: $&$'\n", 'the replacement is literal');
});

test('paths: ~ and environment variables resolve, relative paths start in the working folder', async () => {
  const dir = dirOf();
  writeFileSync(join(dir, 'p.txt'), 'in cwd');
  const tk = createLocalToolkit({ defs: [], cwd: dir });
  assert.match((await tk.run('read', { path: '"p.txt"' }, {})).output, /in cwd$/);
  assert.match((await tk.run('read', { path: '~' }, {})).output, /^Folder /);
  process.env.ULTRON_LT_TEST = dir;
  try {
    assert.match((await tk.run('read', { path: '$env:ULTRON_LT_TEST\\p.txt' }, {})).output, /in cwd$/);
    assert.match((await tk.run('read', { path: '%ULTRON_LT_TEST%/p.txt' }, {})).output, /in cwd$/);
  } finally {
    delete process.env.ULTRON_LT_TEST;
  }
});

test('read: a picture comes back as an image for a vision model only', async () => {
  const dir = dirOf();
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'); // the start of a real PNG, zero bytes and all
  writeFileSync(join(dir, 'p.png'), png);
  const seeing = createLocalToolkit({ defs: [], cwd: dir, vision: true });
  const r = await seeing.run('read', { path: 'p.png' }, {});
  assert.deepEqual(r.images, [png.toString('base64')]);
  const blind = createLocalToolkit({ defs: [], cwd: dir, vision: false });
  const r2 = await blind.run('read', { path: 'p.png' }, {});
  assert.equal('images' in r2, false);
  assert.equal(r2.isError, true, 'raw picture bytes are not text');
});

// ---- computer, browser and ultron adapters ---------------------------------------------

test('computer: runs the registry tool, coerces arguments, drops pictures for a text model', async () => {
  const calls = [];
  const blind = createLocalToolkit({ defs: fakeDefs(calls), cwd: tmpdir(), vision: false });
  const ac = new AbortController();
  const r = await blind.run('computer', { action: 'click', coordinate: '[10, 20]', text: null }, { signal: ac.signal });
  assert.equal(r.canonical, 'mcp__ultron__computer');
  assert.deepEqual(r.input, { action: 'click', coordinate: [10, 20] });
  assert.equal(r.isError, false);
  assert.equal(r.output, 'did click\n(The picture is shown to the user in the chat; this model reads text only.)');
  assert.equal('images' in r, false);
  assert.deepEqual(r.pictures, [{ data: 'QUJD', mimeType: 'image/png' }], 'a text model\'s picture still reaches the window');
  assert.deepEqual(calls[0].args, { action: 'click', coordinate: [10, 20] });
  assert.equal(calls[0].extra.signal, ac.signal);

  const seeing = createLocalToolkit({ defs: fakeDefs(), cwd: tmpdir(), vision: true });
  const v = await seeing.run('computer', { action: 'screenshot' }, {});
  assert.equal(v.output, 'did screenshot');
  assert.deepEqual(v.images, ['QUJD']);
  assert.deepEqual(v.pictures, [{ data: 'QUJD', mimeType: 'image/png' }]);
});

test('computer: bad arguments come back as a compact parameter list', async () => {
  const calls = [];
  const tk = createLocalToolkit({ defs: fakeDefs(calls), cwd: tmpdir() });
  const r = await tk.run('computer', { action: 'dance' }, {});
  assert.equal(r.isError, true);
  assert.match(r.output, /^computer got bad arguments \(action: /);
  assert.match(r.output, /It takes: action: screenshot\|observe\|click\|type, coordinate\?, text\?\.$/);
  assert.equal(calls.length, 0);
  const missing = await tk.run('computer', {}, {});
  assert.match(missing.output, /action: /);
  const nope = createLocalToolkit({ defs: [], cwd: tmpdir() });
  const unknown = await nope.run('computer', { action: 'click' }, {});
  assert.match(unknown.output, /There is no tool "computer"\. Use one of: shell, read, write, edit\./);
});

test('computer: a batch of steps and JSON-text arguments reach the registry tool', async () => {
  const calls = [];
  const comp = {
    name: 'computer',
    description: 'computer tool',
    inputSchema: {
      action: z.enum(['screenshot', 'observe', 'click', 'type']).optional(),
      actions: z.array(z.looseObject({ action: z.string() })).optional(),
      coordinate: z.array(z.number()).optional(),
      text: z.string().optional(),
      look: z.enum(['none', 'text', 'image', 'auto']).optional(),
    },
    handler: async (args, extra) => {
      calls.push({ args, extra });
      return { content: [{ type: 'text', text: 'did a batch' }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }] };
    },
  };
  const seeing = createLocalToolkit({ defs: [comp], cwd: tmpdir(), vision: true });
  const r = await seeing.run('computer', { actions: '[{"action":"click"},{"action":"type","text":"hello"}]', look: 'text' }, {});
  assert.equal(r.canonical, 'mcp__ultron__computer');
  assert.equal(r.isError, false);
  assert.equal(r.output, 'did a batch');
  assert.deepEqual(r.images, ['QUJD']);
  assert.equal(r.input.actions.length, 2);
  assert.deepEqual(r.input.actions.map((s) => s.action), ['click', 'type']);
  assert.equal(r.input.actions[1].text, 'hello');
  assert.equal(r.input.look, 'text');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.actions.length, 2);

  const blind = createLocalToolkit({ defs: [comp], cwd: tmpdir(), vision: false });
  const r2 = await blind.run('mcp__ultron__computer', { action: 'click', coordinate: '[10, 20]' }, {});
  assert.equal(r2.canonical, 'mcp__ultron__computer');
  assert.deepEqual(r2.input, { action: 'click', coordinate: [10, 20] });
  assert.equal('images' in r2, false);
  assert.equal(r2.output, 'did a batch\n(The picture is shown to the user in the chat; this model reads text only.)');
});

test('the computer instructions name real actions that the real computer schema accepts', async () => {
  const calls = [];
  const realDefs = computerToolDefs({ computer: { act: async (action, args) => { calls.push({ action, args }); return {}; } }, vision: true });
  const tk = createLocalToolkit({ defs: realDefs, cwd: tmpdir(), vision: true });
  const comp = tk.schemas.find((s) => s.function.name === 'computer').function;
  assert.ok(comp.parameters.properties.action.enum.includes('left_click'), 'left_click is a real action');
  assert.equal(comp.parameters.properties.action.enum.includes('click'), false, 'plain click is not a real action');
  assert.match(comp.description, /left_click with coordinate/);
  assert.equal(/\bclick with coordinate/.test(comp.description), false, 'the description does not teach a made-up action');
  const r = await tk.run('computer', { action: 'left_click', coordinate: [10, 20], look: 'none' }, {});
  assert.equal(r.isError, false, r.output);
  assert.equal(calls.length, 1, 'the click reached the computer');
  assert.equal(calls[0].action, 'left_click');
  assert.deepEqual(calls[0].args.coordinate, [10, 20]);
  assert.match(r.output, /Done: left_click\./);
});

test('browser: actions map to browser_<action>, navigation to browser_nav', async () => {
  const calls = [];
  const tk = createLocalToolkit({ defs: fakeDefs(calls), cwd: tmpdir() });
  const open = await tk.run('browser', { action: 'open', url: 'https://example.com', text: 'ignored', ref: null }, {});
  assert.equal(open.canonical, 'mcp__ultron__browser_open');
  assert.deepEqual(open.input, { url: 'https://example.com' });
  assert.equal(open.output, 'opened');
  assert.equal((await tk.run('browser', { action: 'READ' }, {})).canonical, 'mcp__ultron__browser_read');
  const click = await tk.run('browser', { action: 'click', ref: 'e12' }, {});
  assert.deepEqual([click.canonical, click.input], ['mcp__ultron__browser_click', { ref: 'e12' }]);
  for (const a of ['back', 'forward', 'reload', 'close']) {
    const nav = await tk.run('browser', { action: a }, {});
    assert.equal(nav.canonical, 'mcp__ultron__browser_nav');
    assert.deepEqual(nav.input, { action: a });
  }
  assert.deepEqual(calls.filter((c) => c.name === 'browser_nav').map((c) => c.args.action), ['back', 'forward', 'reload', 'close']);

  const bad = await tk.run('browser', { action: 'open' }, {});
  assert.equal(bad.isError, true);
  assert.match(bad.output, /^browser_open got bad arguments \(url: .*It takes: url, new_tab\?\.$/);
  const noShot = await tk.run('browser', { action: 'screenshot' }, {});
  assert.equal(noShot.isError, true);
  assert.match(noShot.output, /browser needs action, one of: open, read, click, select, hover, wait, back, forward, reload, close, new_tab, tabs, close_tab, switch_tab\./);
  const none = await createLocalToolkit({ defs: [], cwd: tmpdir() }).run('browser', { action: 'open', url: 'x' }, {});
  assert.match(none.output, /There is no tool "browser"/);
});

test('browser type: clear is offered and common argument names are accepted', async () => {
  const calls = [];
  const bt = {
    name: 'browser_type',
    inputSchema: { text: z.string(), ref: z.string().optional(), selector: z.string().optional(), clear: z.boolean().optional(), submit: z.boolean().optional() },
    handler: async (args, extra) => { calls.push({ name: 'browser_type', args, extra }); return text('typed'); },
  };
  const tk = createLocalToolkit({ defs: [...fakeDefs(calls), bt], cwd: tmpdir() });
  const schema = tk.schemas.find((s) => s.function.name === 'browser').function;
  assert.equal(schema.parameters.properties.clear.type, 'boolean');
  assert.deepEqual(schema.parameters.properties.action.enum, ['open', 'read', 'click', 'type', 'select', 'hover', 'wait', 'back', 'forward', 'reload', 'close', 'new_tab', 'tabs', 'close_tab', 'switch_tab']);
  assert.equal(schema.parameters.properties.label.type, 'string');
  assert.equal(schema.parameters.properties.index.type, 'number');
  assert.equal(schema.parameters.properties.ms.type, 'number');
  assert.equal(schema.parameters.properties.timeout.type, 'number');

  const one = await tk.run('browser', { action: 'type', value: 'lamborghini temerario', enter: 'true', clear: 'true' }, {});
  assert.equal(one.canonical, 'mcp__ultron__browser_type');
  assert.deepEqual(one.input, { text: 'lamborghini temerario', clear: true, submit: true });
  assert.deepEqual(calls.at(-1).args, { text: 'lamborghini temerario', clear: true, submit: true });
  assert.equal(one.isError, false);

  const two = await tk.run('browser', { action: 'TYPE', query: 'red car', press_enter: 1, submit: false, clear: 0 }, {});
  assert.deepEqual(two.input, { text: 'red car', clear: false, submit: false }, 'explicit submit wins over press_enter');
  const three = await tk.run('browser', { action: 'type', input: 'blue boat', enter: true }, {});
  assert.deepEqual(three.input, { text: 'blue boat', submit: true });
});

test('browser select, hover and wait: options, targets and aliases map to the right tools', async () => {
  const calls = [];
  const tk = createLocalToolkit({ defs: fakeDefs(calls), cwd: tmpdir() });

  const one = await tk.run('browser', { action: 'select', ref: 'e5', label: 'Blue' }, {});
  assert.equal(one.canonical, 'mcp__ultron__browser_select');
  assert.deepEqual(one.input, { ref: 'e5', label: 'Blue' });
  assert.equal(one.isError, false);

  const two = await tk.run('browser', { action: 'SELECT', selector: '#color', value: 'b' }, {});
  assert.deepEqual(two.input, { selector: '#color', value: 'b' });
  const three = await tk.run('browser', { action: 'select', target: '#color', option_index: '2' }, {});
  assert.deepEqual(three.input, { selector: '#color', index: 2 }, 'option_index is an index and numeric text becomes a number');
  const four = await tk.run('browser', { action: 'select', ref: 'e5', option: 'Green' }, {});
  assert.deepEqual(four.input, { ref: 'e5', label: 'Green' });
  const five = await tk.run('browser', { action: 'select', ref: 'e5', text: 'Yellow' }, {});
  assert.deepEqual(five.input, { ref: 'e5', label: 'Yellow' }, 'text on select means the visible option');
  const six = await tk.run('browser', { action: 'select', element: 'e9', choice: 'Red' }, {});
  assert.deepEqual(six.input, { ref: 'e9', label: 'Red' });
  const noChoice = await tk.run('browser', { action: 'select', ref: 'e5' }, {});
  assert.equal(noChoice.canonical, 'mcp__ultron__browser_select');
  assert.deepEqual(noChoice.input, { ref: 'e5' }, 'the tool itself explains that value, label or index is missing');

  const hov = await tk.run('browser', { action: 'hover', ref: 'e7' }, {});
  assert.equal(hov.canonical, 'mcp__ultron__browser_hover');
  assert.deepEqual(hov.input, { ref: 'e7' });
  const hov2 = await tk.run('browser', { action: 'hover', selector: '#menu' }, {});
  assert.deepEqual(hov2.input, { selector: '#menu' });
  const hov3 = await tk.run('browser', { action: 'hover', target: '#menu' }, {});
  assert.deepEqual(hov3.input, { selector: '#menu' }, 'a CSS target becomes the selector');

  const wt = await tk.run('browser', { action: 'wait', text: 'Loaded done', timeout: '2000' }, {});
  assert.equal(wt.canonical, 'mcp__ultron__browser_wait');
  assert.deepEqual(wt.input, { text: 'Loaded done', timeout: 2000 });
  const wt2 = await tk.run('browser', { action: 'wait', selector: '#late', ms: 500 }, {});
  assert.deepEqual(wt2.input, { selector: '#late', ms: 500 });
  const wt3 = await tk.run('browser', { action: 'wait', duration: '1500' }, {});
  assert.deepEqual(wt3.input, { ms: 1500 }, 'duration becomes ms');
  const wt4 = await tk.run('browser', { action: 'wait', for_text: 'Ready', timeout_ms: 3000 }, {});
  assert.deepEqual(wt4.input, { text: 'Ready', timeout: 3000 });
  assert.equal(calls.filter((c) => c.name === 'browser_select').length, 7);
  assert.equal(calls.filter((c) => c.name === 'browser_hover').length, 3);
  assert.equal(calls.filter((c) => c.name === 'browser_wait').length, 4);
});

test('image tools: generate_image and find_image are top-level, aliasable and keep pictures for the chat', async () => {
  const calls = [];
  const make = (name, inputSchema, reply) => ({
    name,
    description: `${name} tool`,
    inputSchema,
    handler: async (args, extra) => { calls.push({ name, args, extra }); return { content: reply }; },
  });
  const defs = [
    ...fakeDefs(calls),
    make('generate_image', { prompt: z.string(), size: z.enum(['landscape', 'square', 'portrait']).optional() }, [{ type: 'text', text: 'Generated and saved.' }, { type: 'image', data: 'R0lG', mimeType: 'image/webp' }]),
    make('find_image', { query: z.string() }, [{ type: 'text', text: 'Found and saved.' }, { type: 'image', data: 'R0lG', mimeType: 'image/webp' }]),
  ];
  const tk = createLocalToolkit({ defs, cwd: tmpdir(), vision: false });
  assert.ok(tk.names.includes('generate_image'));
  assert.ok(tk.names.includes('find_image'));
  const gen = tk.schemas.find((s) => s.function.name === 'generate_image').function;
  assert.deepEqual(gen.parameters.properties.size.enum, ['landscape', 'square', 'portrait']);
  const find = tk.schemas.find((s) => s.function.name === 'find_image').function;
  assert.deepEqual(find.parameters.required, ['query']);
  const ultron = tk.schemas.find((s) => s.function.name === 'ultron').function;
  assert.equal(ultron.description.includes('generate_image('), false, 'image tools are not repeated inside the ultron wrapper');
  assert.equal(ultron.description.includes('find_image('), false);
  assert.equal(tk.knows('make_image'), true);
  assert.equal(tk.knows('image_search'), true);

  const made = await tk.run('generate_image', { prompt: 'a red supercar', size: 'square' }, {});
  assert.equal(made.canonical, 'mcp__ultron__generate_image');
  assert.deepEqual(made.input, { prompt: 'a red supercar', size: 'square' });
  assert.equal(made.isError, false);
  assert.match(made.output, /^Generated and saved\.\n\(The picture is shown to the user in the chat; this model reads text only\.\)$/);
  assert.equal('images' in made, false);
  assert.deepEqual(made.pictures, [{ data: 'R0lG', mimeType: 'image/webp' }]);
  assert.deepEqual(calls.at(-1).args, { prompt: 'a red supercar', size: 'square' });

  const draw = await tk.run('draw', { prompt: 'a dog' }, {});
  assert.equal(draw.canonical, 'mcp__ultron__generate_image');
  assert.deepEqual(calls.at(-1).args, { prompt: 'a dog' });

  const nested = await tk.run('ultron', { tool: 'make_image', args: { prompt: 'a cat' } }, {});
  assert.equal(nested.canonical, 'mcp__ultron__generate_image');
  assert.deepEqual(calls.at(-1).args, { prompt: 'a cat' });
  const nestedFind = await tk.run('ultron', { tool: 'find_image', args: { query: 'lamborghini temerario' } }, {});
  assert.equal(nestedFind.canonical, 'mcp__ultron__find_image');
  assert.deepEqual(nestedFind.pictures, [{ data: 'R0lG', mimeType: 'image/webp' }]);

  const found = await tk.run('image_search', { query: 'lamborghini temerario' }, {});
  assert.equal(found.canonical, 'mcp__ultron__find_image');
  assert.deepEqual(found.input, { query: 'lamborghini temerario' });
  assert.match(found.output, /^Found and saved\./);
  assert.deepEqual(found.pictures, [{ data: 'R0lG', mimeType: 'image/webp' }]);

  const seeing = createLocalToolkit({ defs, cwd: tmpdir(), vision: true });
  const shown = await seeing.run('generate_image', { prompt: 'x' }, {});
  assert.deepEqual(shown.images, ['R0lG'], 'a vision model gets the picture as before');
  assert.deepEqual(shown.pictures, [{ data: 'R0lG', mimeType: 'image/webp' }]);

  const noPrompt = await tk.run('generate_image', {}, {});
  assert.equal(noPrompt.isError, true);
  assert.match(noPrompt.output, /^generate_image got bad arguments \(prompt: .*It takes: prompt, size\?: landscape\|square\|portrait\.$/);
  const noQuery = await tk.run('find_image', {}, {});
  assert.equal(noQuery.isError, true);
  assert.match(noQuery.output, /^find_image got bad arguments \(query: .*It takes: query\.$/);

  const plain = createLocalToolkit({ defs: [{ name: 'generate_image', inputSchema: { prompt: z.string() }, handler: async () => ({ content: [{ type: 'text', text: 'no mime' }, { type: 'image', data: 'QUJD' }] }) }], cwd: tmpdir() });
  const noMime = await plain.run('generate_image', { prompt: 'x' }, {});
  assert.deepEqual(noMime.pictures, [{ data: 'QUJD', mimeType: 'image/jpeg' }]);
});

test('web_search is a top-level local tool with aliases and friendly argument names', async () => {
  const calls = [];
  const make = (name, inputSchema, reply) => ({
    name,
    description: `${name} tool`,
    inputSchema,
    handler: async (args, extra) => { calls.push({ name, args, extra }); return { content: [{ type: 'text', text: reply }] }; },
  });
  const defs = [...fakeDefs(calls), make('web_search', { query: z.string(), count: z.number().int().min(1).max(10).optional() }, 'Web results for "x" (bing): 1. Example')];
  const tk = createLocalToolkit({ defs, cwd: tmpdir() });
  assert.ok(tk.names.includes('web_search'), 'web_search is offered directly');
  const schema = tk.schemas.find((s) => s.function.name === 'web_search').function;
  assert.deepEqual(schema.parameters.required, ['query']);
  const ultron = tk.schemas.find((s) => s.function.name === 'ultron').function;
  assert.equal(ultron.description.includes('web_search('), false, 'web_search is not repeated inside the ultron wrapper');
  for (const a of ['search_web', 'websearch', 'web_search', 'google', 'lookup', 'internet_search', 'mcp__ultron__web_search']) assert.equal(tk.knows(a), true, a);
  assert.equal(tk.knows('shell'), true);

  const one = await tk.run('web_search', { query: 'Lamborghini Temerario', count: '3' }, {});
  assert.equal(one.canonical, 'mcp__ultron__web_search');
  assert.deepEqual(one.input, { query: 'Lamborghini Temerario', count: 3 });
  assert.equal(one.isError, false);
  assert.match(one.output, /^Web results/);

  const alias = await tk.run('google_search', { q: 'temerario specs', limit: 2 }, {});
  assert.equal(alias.canonical, 'mcp__ultron__web_search');
  assert.deepEqual(alias.input, { query: 'temerario specs', count: 2 });
  assert.deepEqual(calls.at(-1).args, { query: 'temerario specs', count: 2 });

  const fromText = await tk.run('search_web', { text: 'f1 schedule', num: 4 }, {});
  assert.deepEqual(calls.at(-1).args, { query: 'f1 schedule', count: 4 });
  const fromKeywords = await tk.run('lookup', { keywords: 'photo news' }, {});
  assert.deepEqual(calls.at(-1).args, { query: 'photo news' });

  const missing = await tk.run('web_search', {}, {});
  assert.equal(missing.isError, true);
  assert.match(missing.output, /^web_search got bad arguments \(query:/);
  assert.equal(calls.some((c) => c.args && c.args.query === undefined), false, 'no handler call without a query');

  const nested = await tk.run('ultron', { tool: 'web_search', args: { query: 'still works' } }, {});
  assert.equal(nested.canonical, 'mcp__ultron__web_search');
  assert.deepEqual(calls.at(-1).args, { query: 'still works' });
});

test('open is a top-level local tool with aliases and friendly argument names', async () => {
  const calls = [];
  const make = (name, inputSchema, reply) => ({
    name,
    description: `${name} tool`,
    inputSchema,
    handler: async (args, extra) => { calls.push({ name, args, extra }); return text(reply); },
  });
  const defs = [...fakeDefs(calls), make('open', { target: z.string(), app: z.string().optional() }, 'Opened https://www.youtube.com/ in Google Chrome.')];
  const tk = createLocalToolkit({ defs, cwd: tmpdir() });
  assert.ok(tk.names.includes('open'), 'open is offered directly');
  const schema = tk.schemas.find((s) => s.function.name === 'open').function;
  assert.deepEqual(schema.parameters.required, ['target']);
  const ultron = tk.schemas.find((s) => s.function.name === 'ultron').function;
  assert.equal(/\bopen\(/.test(ultron.description), false, 'open is not repeated inside the ultron wrapper');
  for (const a of ['open', 'open_url', 'open_website', 'open_site', 'open_link', 'open_page', 'open_app', 'launch_app', 'start_app', 'launch', 'visit', 'goto', 'open_file', 'OPEN', 'mcp__ultron__open']) assert.equal(tk.knows(a), true, a);

  const one = await tk.run('open', { target: 'youtube.com', app: 'chrome' }, {});
  assert.equal(one.canonical, 'mcp__ultron__open');
  assert.deepEqual(one.input, { target: 'youtube.com', app: 'chrome' });
  assert.match(one.output, /^Opened/);
  const alias = await tk.run('open_url', { url: 'youtube.com', browser: 'chrome' }, {});
  assert.equal(alias.canonical, 'mcp__ultron__open');
  assert.deepEqual(alias.input, { target: 'youtube.com', app: 'chrome' });
  const bareApp = await tk.run('open_app', { app: 'notepad' }, {});
  assert.deepEqual(bareApp.input, { target: 'notepad' });
  const named = await tk.run('launch', { name: 'spotify' }, {});
  assert.deepEqual(named.input, { target: 'spotify' });
  const upper = await tk.run('OPEN', { url: 'youtube.com' }, {});
  assert.deepEqual(upper.input, { target: 'youtube.com' });
  assert.deepEqual(calls.at(-1).args, { target: 'youtube.com' });

  const missing = await tk.run('open', {}, {});
  assert.equal(missing.isError, true);
  assert.match(missing.output, /^open got bad arguments \(target:/);

  const b = await tk.run('browser', { action: 'open', target: 'example.com' }, {});
  assert.equal(b.canonical, 'mcp__ultron__browser_open');
  assert.deepEqual(b.input, { url: 'example.com' });
});

test('ultron: calls any other registry tool by name and validates its arguments', async () => {
  const calls = [];
  const tk = createLocalToolkit({ defs: fakeDefs(calls), cwd: tmpdir() });
  const ok = await tk.run('ultron', { tool: 'remember', args: { fact: 'likes tea', importance: '3' } }, {});
  assert.equal(ok.canonical, 'mcp__ultron__remember');
  assert.deepEqual(ok.input, { fact: 'likes tea', importance: 3 });
  assert.equal(ok.output, 'remembered');

  const json = await tk.run('ultron', { tool: 'mcp__ultron__schedule_task', args: '{"when":"9am","prompt":"hi","repeat":"true"}' }, {});
  assert.equal(json.canonical, 'mcp__ultron__schedule_task');
  assert.deepEqual(json.input, { when: '9am', prompt: 'hi', repeat: true });

  const named = await tk.run('ultron', { name: 'remember', fact: 'flat args' }, {});
  assert.deepEqual(named.input, { fact: 'flat args' });
  const direct = await tk.run('remember', { fact: 'by its own name' }, {});
  assert.equal(direct.canonical, 'mcp__ultron__remember');

  const wrong = await tk.run('ultron', { tool: 'remember', args: { fact: 5, importance: 'high' } }, {});
  assert.equal(wrong.isError, true);
  assert.match(wrong.output, /^remember got bad arguments \(.*importance: .*It takes: fact, importance\?\.$/);
  const missing = await tk.run('ultron', { tool: 'schedule_task', args: { when: 'now' } }, {});
  assert.match(missing.output, /schedule_task got bad arguments \(prompt: .*It takes: when, prompt, repeat\?\.$/);
  const unknown = await tk.run('ultron', { tool: 'launch_missiles' }, {});
  assert.equal(unknown.isError, true);
  assert.equal(unknown.canonical, 'mcp__ultron__launch_missiles');
  assert.match(unknown.output, /There is no Ultron tool "launch_missiles"\. Tools: remember\(fact, importance\?\); schedule_task\(when, prompt, repeat\?\)\./);
  assert.equal(calls.filter((c) => c.name === 'remember').length, 3, 'bad calls never reach the handler');
});

test('a handler that throws or reports an error becomes an error result', async () => {
  const defs = [
    { name: 'remember', inputSchema: { fact: z.string() }, handler: async () => { throw new Error('store is locked'); } },
    { name: 'schedule_task', inputSchema: {}, handler: async () => ({ content: [{ type: 'text', text: 'no such time' }], isError: true }) },
  ];
  const tk = createLocalToolkit({ defs, cwd: tmpdir() });
  const a = await tk.run('ultron', { tool: 'remember', args: { fact: 'x' } }, {});
  assert.deepEqual([a.isError, a.output], [true, 'ultron failed: store is locked']);
  const b = await tk.run('ultron', { tool: 'schedule_task' }, {});
  assert.deepEqual([b.isError, b.output], [true, 'no such time']);
  const c = await tk.run('no_such_tool', {}, {});
  assert.deepEqual([c.isError, c.known], [true, undefined]);
  assert.match(c.output, /There is no tool "no_such_tool"\. Use one of: shell, read, write, edit, ultron\./);
});

test('names models mistake for ours are mapped', async () => {
  const seen = [];
  const tk = createLocalToolkit({ defs: [], cwd: tmpdir(), hack: true, spawnFn: fakeSpawn({ out: 'x', seen }) });
  for (const name of ['PowerShell', 'bash', 'functions.shell', 'run_command']) {
    const r = await tk.run(name, { cmd: 'Get-Date' }, {});
    assert.equal(r.canonical, SHELL, name);
  }
  assert.equal(seen.length, 4);
  const w = await tk.run('create_file', { filename: join(dirOf(), 'x.txt'), contents: 'x' }, {});
  assert.equal(w.canonical, 'Write');
  assert.equal(w.isError, false);
  const arg = await tk.run('shell', '{"command": "Get-Date"}', {});
  assert.equal(arg.input.command, 'Get-Date', 'arguments sent as JSON text are parsed');
  const ls = createLocalToolkit({ defs: [], cwd: dirOf(), hack: true, spawnFn: fakeSpawn({ out: 'x', seen: [] }) });
  for (const name of ['ls', 'list_files', 'dir', 'list_folder']) {
    const r = await ls.run(name, {}, {});
    assert.equal(r.isError, false, `${name} works without a path`);
    assert.match(r.output, /^Folder /);
  }
});

test('models can use canonical names in any case and namespaces in any order', async () => {
  const dir = dirOf();
  writeFileSync(join(dir, 'f.txt'), 'alpha\nbeta\ngamma\n');
  const seen = [];
  const tk = createLocalToolkit({ defs: fakeDefs(), cwd: dir, hack: true, spawnFn: fakeSpawn({ out: 'ok', seen }) });
  const sh = await tk.run('Shell', { command: 'Get-Date' }, {});
  assert.equal(sh.canonical, SHELL);
  assert.equal(sh.isError, false);
  const rd = await tk.run('Read', { file_path: 'f.txt' }, {});
  assert.equal(rd.canonical, 'Read');
  assert.equal(rd.isError, false);
  const wr = await tk.run('Write', { path: 'new.txt', content: 'x' }, {});
  assert.equal(wr.canonical, 'Write');
  assert.equal(wr.isError, false);
  const ed = await tk.run('Edit', { path: 'new.txt', old: 'x', new: 'y' }, {});
  assert.equal(ed.canonical, 'Edit');
  assert.equal(ed.isError, false);
  const rem = await tk.run('mcp__ultron__remember', { fact: 'prefixed' }, {});
  assert.equal(rem.canonical, 'mcp__ultron__remember');
  const rem2 = await tk.run('functions.Remember', { fact: 'functions prefix' }, {});
  assert.equal(rem2.canonical, 'mcp__ultron__remember');
  const comp = await tk.run('mcp__ultron__computer', { action: 'click', coordinate: [1, 2] }, {});
  assert.equal(comp.canonical, 'mcp__ultron__computer');
  assert.equal(tk.knows('mcp__ultron__remember'), true);
  assert.equal(tk.knows('Read'), true);
});

test('local tools accept common argument synonyms from weak models', async () => {
  const dir = dirOf();
  writeFileSync(join(dir, 'lines.txt'), 'l1\nl2\nl3\nl4\n');
  const calls = [];
  const tk = createLocalToolkit({ defs: fakeDefs(calls), cwd: dir, hack: true, spawnFn: fakeSpawn({ out: 'ok', seen: [] }) });

  const part = await tk.run('read', { filePath: 'lines.txt', startLine: '2', endLine: '3' }, {});
  assert.equal(part.isError, false);
  assert.match(part.output, /lines 2-3 of 4 \(next: offset 4\)\nl2\nl3$/);

  const wrote = await tk.run('write', { full_path: 'aliases.txt', body: 'hello\r\nworld\r\n' }, {});
  assert.equal(wrote.isError, false);
  assert.equal(readFileSync(join(dir, 'aliases.txt'), 'utf8'), 'hello\r\nworld\r\n');

  const edited = await tk.run('edit', { fullPath: 'aliases.txt', oldText: 'hello\r\nworld', newText: 'hi\r\nthere', replaceAll: 'True' }, {});
  assert.equal(edited.isError, false);
  assert.equal(readFileSync(join(dir, 'aliases.txt'), 'utf8'), 'hi\r\nthere\r\n', 'Windows line ends from the model do not stop an edit');

  // A model writes CRLF into a file with plain line ends: it still matches and stays LF.
  writeFileSync(join(dir, 'plain.txt'), 'one\ntwo\n');
  const rev = await tk.run('edit', { path: 'plain.txt', oldString: 'one\r\ntwo', newString: '1\r\n2' }, {});
  assert.equal(rev.isError, false);
  assert.equal(readFileSync(join(dir, 'plain.txt'), 'utf8'), '1\n2\n');

  const open = await tk.run('browser', { operation: 'open', href: 'https://example.com' }, {});
  assert.equal(open.canonical, 'mcp__ultron__browser_open');
  assert.deepEqual(open.input, { url: 'https://example.com' });
  const click = await tk.run('browser', { action: 'click', element: 'e3' }, {});
  assert.deepEqual(click.input, { ref: 'e3' });

  const merged = await tk.run('ultron', { tool: 'remember', args: { importance: '2' }, fact: 'flat plus args' }, {});
  assert.equal(merged.isError, false);
  assert.deepEqual(merged.input, { fact: 'flat plus args', importance: 2 });
  assert.deepEqual(calls.at(-1).args, { fact: 'flat plus args', importance: 2 });
});

test('nested tool arguments are coerced and missing tool names get a clear error', async () => {
  const got = [];
  const defs = [{
    name: 'batch',
    inputSchema: { steps: z.array(z.object({ x: z.number(), ok: z.boolean() })) },
    handler: async (args) => { got.push(args); return text('batched'); },
  }];
  const tk = createLocalToolkit({ defs, cwd: dirOf() });
  assert.equal(tk.knows('batch'), true);
  const r = await tk.run('ultron', { tool: 'batch', args: '{"steps":[{"x":"2","ok":"True"},{"x":3,"ok":"false"}]}' }, {});
  assert.equal(r.isError, false);
  assert.deepEqual(got[0], { steps: [{ x: 2, ok: true }, { x: 3, ok: false }] });
  const missing = await tk.run('ultron', {}, {});
  assert.equal(missing.isError, true);
  assert.match(missing.output, /^ultron needs tool: one of batch\(steps\)\.$/);
});

test('shell accepts a line-array command and a timeout written with a unit', async () => {
  const seen = [];
  const hanging = createLocalToolkit({ defs: [], cwd: dirOf(), hack: true, spawnFn: fakeSpawn({ out: 'half', hang: true, seen }), killTreeFn: (pid, child) => { child.emit('exit', 1); child.emit('close', 1); } });
  const r = await hanging.run('shell', { command_line: ['Write-Output one', 'Write-Output two'], timeout_s: '1s' }, {});
  assert.equal(r.isError, true);
  assert.match(r.output, /^Timed out after 1s/);
  assert.equal(seen.length, 1, 'the command started once');
  const tk = createLocalToolkit({ defs: [], cwd: dirOf(), hack: true, spawnFn: fakeSpawn({ out: 'ok', seen: [] }) });
  const ok = await tk.run('shell', { command_line: ['Write-Output one', 'Write-Output two'], timeout_s: '5 seconds' }, {});
  assert.equal(ok.isError, false);
  assert.match(ok.input.command, /Write-Output one\nWrite-Output two/);
});

test('computer: aliases for clicks, drags, keys, volume, scroll and window names reach the real action names', async () => {
  const calls = [];
  const comp = {
    name: 'computer',
    description: 'computer tool',
    inputSchema: {
      action: z.enum(['screenshot', 'observe', 'left_click', 'right_click', 'double_click', 'left_click_drag', 'key', 'type', 'scroll', 'focus_window', 'wait', 'mouse_move', 'click_text']).optional(),
      coordinate: z.array(z.number()).optional(),
      start_coordinate: z.array(z.number()).optional(),
      text: z.string().optional(),
      window: z.string().optional(),
      scroll_direction: z.string().optional(),
      scroll_amount: z.number().optional(),
      duration: z.number().optional(),
      region: z.array(z.number()).optional(),
    },
    handler: async (args) => { calls.push(args); return text('did it'); },
  };
  const tk = createLocalToolkit({ defs: [comp], cwd: tmpdir() });
  const click = await tk.run('computer', { action: 'click', x: '15', y: '25' }, {});
  assert.equal(click.isError, false, click.output);
  assert.equal(calls.at(-1).action, 'left_click');
  assert.deepEqual(calls.at(-1).coordinate, [15, 25]);

  const vol = await tk.run('computer', { action: 'volume_up' }, {});
  assert.equal(calls.at(-1).action, 'key');
  assert.equal(calls.at(-1).text, 'volumeup');
  assert.equal((await tk.run('computer', { action: 'mute' }, {})).isError, false);
  assert.equal(calls.at(-1).text, 'mute');

  const hot = await tk.run('computer', { action: 'hotkey', keys: ['ctrl', 's'], app: 'Notepad' }, {});
  assert.equal(calls.at(-1).action, 'key');
  assert.equal(calls.at(-1).text, 'ctrl+s');
  assert.equal(calls.at(-1).window, 'Notepad');

  await tk.run('computer', { action: 'drag', start_coordinate: '[1, 2]', end: '[30, 40]' }, {});
  assert.equal(calls.at(-1).action, 'left_click_drag');
  assert.deepEqual(calls.at(-1).start_coordinate, [1, 2]);
  assert.deepEqual(calls.at(-1).coordinate, [30, 40]);

  await tk.run('computer', { action: 'scroll_down', direction: 'down', amount: '3' }, {});
  assert.equal(calls.at(-1).action, 'scroll');
  assert.equal(calls.at(-1).scroll_direction, 'down');
  assert.equal(calls.at(-1).scroll_amount, 3);

  await tk.run('computer', { action: 'type', value: 'hello', window_title: 'Untitled - Notepad' }, {});
  assert.equal(calls.at(-1).action, 'type');
  assert.equal(calls.at(-1).text, 'hello');
  assert.equal(calls.at(-1).window, 'Untitled - Notepad');
});

test('browser: search, labels, eval, console, new tabs and tab index aliases map to the right calls', async () => {
  const calls = [];
  const def = (name, schema, reply = 'ok') => ({ name, description: name, inputSchema: schema, handler: async (args) => { calls.push({ name, args }); return text(reply); } });
  const defs = [
    def('browser_open', { url: z.string(), new_tab: z.boolean().optional() }),
    def('browser_click', { ref: z.string().optional(), selector: z.string().optional(), right: z.boolean().optional(), double: z.boolean().optional() }),
    def('browser_type', { text: z.string(), ref: z.string().optional(), selector: z.string().optional(), clear: z.boolean().optional(), submit: z.boolean().optional() }),
    def('browser_nav', { action: z.enum(['back', 'forward', 'reload', 'close', 'new_tab', 'tabs', 'close_tab', 'switch_tab']), index: z.number().optional() }),
    def('browser_eval', { expression: z.string() }),
    def('browser_console', { all: z.boolean().optional() }),
    def('browser_wait', { selector: z.string().optional(), text: z.string().optional(), ms: z.number().optional(), timeout: z.number().optional() }),
  ];
  const tk = createLocalToolkit({ defs, cwd: tmpdir() });

  const search = await tk.run('browser', { action: 'search', query: 'lofi hip hop' }, {});
  assert.equal(search.canonical, 'mcp__ultron__browser_open');
  assert.deepEqual(search.input, { url: 'lofi hip hop' });

  const openTab = await tk.run('browser', { action: 'open_tab', url: 'https://example.com' }, {});
  assert.equal(openTab.canonical, 'mcp__ultron__browser_open');
  assert.deepEqual(openTab.input, { url: 'https://example.com', new_tab: true });
  const blankTab = await tk.run('browser', { action: 'new_tab' }, {});
  assert.equal(blankTab.canonical, 'mcp__ultron__browser_nav');
  assert.deepEqual(blankTab.input, { action: 'new_tab' });
  for (const a of ['tabs', 'close_tab']) {
    const r = await tk.run('browser', { action: a }, {});
    assert.equal(r.canonical, 'mcp__ultron__browser_nav');
    assert.deepEqual(r.input, { action: a });
  }
  const sw = await tk.run('browser', { action: 'switch_tab', tab: '2' }, {});
  assert.deepEqual(sw.input, { action: 'switch_tab', index: 2 });

  const label = await tk.run('browser', { action: 'click', label: 'Sign in' }, {});
  assert.equal(label.canonical, 'mcp__ultron__browser_click');
  assert.deepEqual(label.input, { selector: 'text=Sign in' });
  const right = await tk.run('browser', { action: 'click', selector: '#row', button: 'right' }, {});
  assert.deepEqual(right.input, { selector: '#row', right: true });
  const dbl = await tk.run('browser', { action: 'double_click', selector: '#row' }, {});
  assert.deepEqual(dbl.input, { selector: '#row', double: true });

  const ev = await tk.run('browser', { action: 'eval', code: 'document.title' }, {});
  assert.equal(ev.canonical, 'mcp__ultron__browser_eval');
  assert.deepEqual(ev.input, { expression: 'document.title' });
  const con = await tk.run('browser', { action: 'console', include_all: 'true' }, {});
  assert.equal(con.canonical, 'mcp__ultron__browser_console');
  assert.deepEqual(con.input, { all: true });
  const wt = await tk.run('browser', { action: 'wait', for_selector: '#late', timeout_ms: '2500' }, {});
  assert.deepEqual(wt.input, { selector: '#late', timeout: 2500 });
});

test('ultron wrapper refuses browser_screenshot for a text-only model', async () => {
  const calls = [];
  const tk = createLocalToolkit({ defs: fakeDefs(calls), cwd: tmpdir(), vision: false });
  const r = await tk.run('ultron', { tool: 'browser_screenshot', args: {} }, {});
  assert.equal(r.isError, true);
  assert.match(r.output, /browser_screenshot is not available for this model/);
  assert.equal(calls.length, 0);
  const seeing = createLocalToolkit({ defs: fakeDefs(calls), cwd: tmpdir(), vision: true });
  const ok = await seeing.run('ultron', { tool: 'browser_screenshot', args: {} }, {});
  assert.equal(ok.isError, false);
  assert.equal(calls.at(-1).name, 'browser_screenshot');
});

test('headTail never splits an emoji at the cut and keeps both ends', () => {
  const src = `${'😀'.repeat(3000)}MIDDLE${'🎬'.repeat(3000)}END`;
  const out = headTail(src, 500);
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.equal(lone.test(out), false, 'no lone surrogates around the cut');
  assert.match(out, /^😀/);
  assert.match(out, /END$/);
  assert.match(out, /characters cut/);
});

test('shell in PowerShell stops on an error instead of returning exit 0 after later output', { skip: !WIN, timeout: 30000 }, async () => {
  const tk = createLocalToolkit({ defs: [], cwd: dirOf(), hack: true });
  const r = await tk.run('shell', { command: 'Write-Error "boom from test"; Write-Output "after error"' }, {});
  assert.equal(r.isError, true, 'a PowerShell error makes the call fail');
  assert.match(r.output, /boom from test/);
});
