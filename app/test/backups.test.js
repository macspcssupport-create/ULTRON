import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Backups, makeBackupHook } from '../src/backups.js';

async function withDirs(fn) {
  const root = mkdtempSync(join(tmpdir(), 'ultron-tm-'));
  const work = join(root, 'work');
  mkdirSync(work);
  try {
    return await fn(new Backups(join(root, 'backups')), work, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('undo puts an edited file back exactly as it was before the reply', () => withDirs((b, work) => {
  const f = join(work, 'notes.md');
  writeFileSync(f, 'v1 original');
  b.before('reply-1', f);
  writeFileSync(f, 'v2 edit');
  b.before('reply-1', f); // a second edit in the same reply
  writeFileSync(f, 'v3 edit');
  const r = b.undo('reply-1');
  assert.equal(readFileSync(f, 'utf8'), 'v1 original');
  assert.deepEqual(r.restored, [f]);
}));

test('undo removes files the reply created', () => withDirs((b, work) => {
  const f = join(work, 'new-app', 'index.html');
  b.before('reply-2', f);
  mkdirSync(join(work, 'new-app'));
  writeFileSync(f, '<h1>hi</h1>');
  const r = b.undo('reply-2');
  assert.equal(existsSync(f), false);
  assert.deepEqual(r.removed, [f]);
}));

test('each reply is separate, and undoing twice does nothing the second time', () => withDirs((b, work) => {
  const f = join(work, 'notes.md');
  writeFileSync(f, 'A');
  b.before('r1', f);
  writeFileSync(f, 'B');
  b.before('r2', f);
  writeFileSync(f, 'C');
  assert.equal(b.list('r1').length, 1);
  assert.equal(b.list('r2').length, 1);
  b.undo('r2');
  assert.equal(readFileSync(f, 'utf8'), 'B');
  const again = b.undo('r2');
  assert.equal(again.alreadyUndone, true);
  assert.equal(readFileSync(f, 'utf8'), 'B');
  assert.deepEqual(b.undo('never-existed'), { restored: [], removed: [], skipped: [], alreadyUndone: false });
}));

test('files too big to copy are noted instead of silently lost', () => withDirs((b, work) => {
  const small = new Backups(b.dir, { maxBytes: 10 });
  const f = join(work, 'video.mp4');
  writeFileSync(f, 'more than ten bytes here');
  small.before('r', f);
  writeFileSync(f, 'changed');
  const r = small.undo('r');
  assert.deepEqual(r.skipped, [f]);
  assert.equal(readFileSync(f, 'utf8'), 'changed');
}));

test('old backups are pruned', () => withDirs((b, work) => {
  const f = join(work, 'x.txt');
  writeFileSync(f, 'x');
  b.before('old-reply', f);
  const old = Date.now() / 1000 - 20 * 86400;
  utimesSync(join(b.dir, 'old-reply'), old, old);
  b.before('new-reply', f);
  assert.equal(b.prune(14), 1);
  assert.equal(existsSync(join(b.dir, 'old-reply')), false);
  assert.equal(existsSync(join(b.dir, 'new-reply')), true);
}));

test('the hook backs up before Write, Edit and NotebookEdit, and nothing else', async () => withDirs(async (b, work) => {
  const hook = makeBackupHook({ backups: b, replyId: 'r9' });
  const f = join(work, 'a.js');
  writeFileSync(f, 'let a = 1;');
  const pre = (tool_name, tool_input) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: work });
  assert.deepEqual(await hook(pre('Edit', { file_path: f, old_string: '1', new_string: '2' }), 't'), {});
  await hook(pre('Write', { file_path: 'b.js', content: 'x' }), 't'); // relative to cwd
  await hook(pre('NotebookEdit', { notebook_path: join(work, 'n.ipynb') }), 't');
  await hook(pre('Bash', { command: 'echo hi > c.txt' }), 't');
  await hook(pre('Read', { file_path: f }), 't');
  assert.deepEqual(b.list('r9').map((e) => e.path), [f, join(work, 'b.js'), join(work, 'n.ipynb')]);
}));

test('the hook also accepts lower-case edit tool names and MultiEdit', async () => withDirs(async (b, work) => {
  const hook = makeBackupHook({ backups: b, replyId: 'r10' });
  const pre = (tool_name, tool_input) => ({ hook_event_name: 'PreToolUse', tool_name, tool_input, cwd: work });
  await hook(pre('edit', { file_path: 'lower.js' }), 't');
  await hook(pre('MultiEdit', { file_path: 'multi.js', edits: [] }), 't');
  await hook(pre('Write', { file_path: '   ' }), 't');
  assert.deepEqual(b.list('r10').map((e) => e.path), [join(work, 'lower.js'), join(work, 'multi.js')]);
}));

test('a corrupt manifest or missing backup never crashes undo', () => withDirs((b, work) => {
  const a = join(work, 'a.txt');
  const c = join(work, 'c.txt');
  writeFileSync(a, 'a1');
  writeFileSync(c, 'c1');
  b.before('bad', a);
  writeFileSync(join(b.dir, 'bad', 'manifest.json'), '{oops');
  assert.deepEqual(b.list('bad'), []);
  writeFileSync(join(b.dir, 'bad', 'manifest.json'), JSON.stringify({ entries: [null, 5, { path: '' }], undone: false }));
  assert.deepEqual(b.list('bad'), [], 'bad entries are ignored');

  b.before('r', a);
  b.before('r', c);
  const entryA = b.list('r').find((e) => e.path === a);
  rmSync(entryA.backup, { force: true });
  writeFileSync(a, 'a2');
  writeFileSync(c, 'c2');
  const out = b.undo('r');
  assert.deepEqual(out.restored, [c]);
  assert.deepEqual(out.skipped, [a]);
  assert.equal(readFileSync(a, 'utf8'), 'a2', 'a file without its backup is left alone');
  assert.equal(readFileSync(c, 'utf8'), 'c1');
}));

test('a file locked during undo is not lost: a later undo finishes the job', () => withDirs((b, work) => {
  const f = join(work, 'locked.txt');
  writeFileSync(f, 'v1 original');
  b.before('r-lock', f);
  writeFileSync(f, 'v2 edit');
  // Make the target unwritable for undo: a folder sits where the file was (copyFileSync fails).
  rmSync(f, { force: true });
  mkdirSync(f);
  const first = b.undo('r-lock');
  assert.deepEqual(first.restored, []);
  assert.deepEqual(first.skipped, [f]);
  assert.equal(first.partial, true, 'a skipped file marks the undo as partial');
  assert.equal(first.alreadyUndone, false);
  assert.equal(existsSync(join(b.dir, 'r-lock', 'files', '0')), true, 'the backup is kept for a retry');
  // The obstacle goes away: pressing Undo again restores the file from its backup.
  rmSync(f, { recursive: true, force: true });
  const second = b.undo('r-lock');
  assert.equal(second.alreadyUndone, false);
  assert.equal(second.partial, undefined);
  assert.deepEqual(second.restored, [f]);
  assert.deepEqual(second.skipped, []);
  assert.equal(readFileSync(f, 'utf8'), 'v1 original');
  // Now the reply is fully undone; a third undo does nothing.
  assert.equal(b.undo('r-lock').alreadyUndone, true);
}));

test('a partial undo finishes what it can, keeps the undo open, and retries the failed file', () => withDirs((b, work) => {
  const a = join(work, 'a.txt');
  const created = join(work, 'created.txt');
  writeFileSync(a, 'a1');
  b.before('r-mix', a);
  b.before('r-mix', created); // did not exist before the reply
  writeFileSync(a, 'a2');
  writeFileSync(created, 'new file');
  // Something else (a folder made by sir) now sits where the old file must go back:
  // restoring a fails for now, while removing the created file works.
  rmSync(a, { force: true });
  mkdirSync(a);
  const first = b.undo('r-mix');
  assert.deepEqual(first.restored, []);
  assert.deepEqual(first.removed, [created]);
  assert.deepEqual(first.skipped, [a]);
  assert.equal(first.partial, true);
  assert.equal(existsSync(created), false, 'the file it could remove is gone');
  // Sir moves the folder away, then presses Undo again: only the failed file is retried.
  rmSync(a, { recursive: true, force: true });
  writeFileSync(a, 'a3 new edit');
  const second = b.undo('r-mix');
  assert.equal(second.alreadyUndone, false);
  assert.deepEqual(second.restored, [a]);
  assert.deepEqual(second.removed, [], 'the already removed file is left alone');
  assert.deepEqual(second.skipped, []);
  assert.equal(second.partial, undefined);
  assert.equal(readFileSync(a, 'utf8'), 'a1');
  assert.equal(b.undo('r-mix').alreadyUndone, true);
}));

test('a folder in place of a new file is skipped for good instead of blocking undo forever', () => withDirs((b, work) => {
  const created = join(work, 'created.txt');
  b.before('r-folder', created); // did not exist before the reply
  writeFileSync(created, 'new file');
  rmSync(created, { force: true });
  mkdirSync(created); // sir replaced it with a folder: undo must not delete a folder
  const out = b.undo('r-folder');
  assert.deepEqual(out.skipped, [created]);
  assert.equal(out.partial, undefined);
  assert.equal(b.undo('r-folder').alreadyUndone, true, 'the undo is finished, not retried forever');
  assert.equal(existsSync(created), true, 'the folder is left alone');
}));

test('a missing backup is a permanent skip and does not keep undo partly done forever', () => withDirs((b, work) => {
  const a = join(work, 'gone.txt');
  writeFileSync(a, 'a1');
  b.before('r-gone', a);
  writeFileSync(a, 'a2');
  const manifest = JSON.parse(readFileSync(join(b.dir, 'r-gone', 'manifest.json'), 'utf8'));
  rmSync(manifest.entries[0].backup, { force: true }); // the backup copy is gone, the manifest stays
  const out = b.undo('r-gone');
  assert.equal(out.alreadyUndone, false);
  assert.equal(out.partial, undefined, 'a lost backup cannot be retried');
  assert.equal(b.undo('r-gone').alreadyUndone, true);
}));

test('undo never copies a backup from outside the reply folder', () => withDirs((b, work, root) => {
  const target = join(work, 'target.txt');
  const secret = join(root, 'secret.txt');
  writeFileSync(target, 'keep');
  writeFileSync(secret, 'secret');
  const dir = join(b.dir, 'evil');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ entries: [{ path: target, existed: true, backup: secret }], undone: false }));
  const out = b.undo('evil');
  assert.equal(readFileSync(target, 'utf8'), 'keep');
  assert.deepEqual(out.restored, []);
  assert.deepEqual(out.skipped, [target]);
}));

test('undo recreates missing parent folders and skips folders instead of crashing', () => withDirs((b, work) => {
  const nested = join(work, 'new', 'deep', 'file.txt');
  mkdirSync(join(work, 'new', 'deep'), { recursive: true });
  writeFileSync(nested, 'old');
  b.before('r', nested);
  rmSync(join(work, 'new'), { recursive: true, force: true });
  const out = b.undo('r');
  assert.deepEqual(out.restored, [nested]);
  assert.equal(readFileSync(nested, 'utf8'), 'old');

  const folder = join(work, 'folder');
  mkdirSync(folder);
  b.before('r2', folder);
  assert.deepEqual(b.list('r2').map((e) => [e.path, e.skipped]), [[folder, true]]);
  assert.deepEqual(b.undo('r2').skipped, [folder]);
  assert.equal(existsSync(folder), true);
}));

test('bad reply ids and bad paths are rejected or ignored', () => withDirs((b, work) => {
  const f = join(work, 'x.txt');
  writeFileSync(f, 'x');
  assert.throws(() => b.before('../evil', f), /Bad reply id/);
  assert.throws(() => b.before('r', ''), /Bad file path/);
  assert.throws(() => b.before('r', null), /Bad file path/);
  assert.deepEqual(b.list('../evil'), []);
  assert.deepEqual(b.undo('../evil'), { restored: [], removed: [], skipped: [], alreadyUndone: false });
}));

test('prune ignores a bad day count and keeps backups safe', () => withDirs((b, work) => {
  const f = join(work, 'x.txt');
  writeFileSync(f, 'x');
  b.before('r', f);
  assert.equal(b.prune('not-a-number'), 0);
  assert.equal(existsSync(join(b.dir, 'r')), true);
}));
