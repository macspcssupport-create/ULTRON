// Self-improve: Ultron upgrades its own code. A brain edits a staging copy of the app
// folder; the syntax, the whole test suite and a boot of the new version are checked;
// then the external updater (ROOT/scripts/apply-update.ps1) swaps it in and restarts
// Ultron, putting the old version back on its own if the new one does not come up.
//
// Everything lives in <data>/improve/:
//   jobs.json                      every upgrade and rollback, newest first
//   jobs/<id>/app                  the staging copy (node_modules is a link to the live one)
//   jobs/<id>/diff.patch           what the upgrade changes, as a unified diff
//   baseline-<version>.json        test results of the running version (the gate's reference)
//   backups/<version>-<stamp>/app  the app as it was before each swap (5 kept)
//   plan.json, update.lock, update.log, last.json   shared with the updater script
import { spawn as nodeSpawn } from 'node:child_process';
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  rmSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { request } from 'node:http';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { createHash, randomBytes } from 'node:crypto';
import vm from 'node:vm';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const JOB_ID = /^[\w-]{1,80}$/;
const BACKUP_NAME = /^(\d+\.\d+\.\d+)-(\d{8}-\d{6})(?:-\d+)?$/;
const SKIP_DIRS = new Set(['node_modules', '.git']);
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies', 'overrides'];
const BUILDING = new Set(['new', 'staging', 'editing', 'checking', 'checked']);
const IN_FLIGHT = new Set(['applying', 'restarting']);
const PHASE_STATUS = {
  staging: 'staging', editing: 'editing', checking: 'checking', checked: 'checked', ready: 'ready',
  applying: 'applying', restarting: 'restarting', failed: 'failed', discarded: 'discarded',
};
const KEEP_BACKUPS = 5;
const KEEP_JOBS = 40;
const KEEP_FAILED_COPIES = 3;
const TESTS_TIMEOUT_MS = 10 * 60_000; // the whole suite
const FILE_TIMEOUT_MS = 5 * 60_000; // one test file
const BOOT_TIMEOUT_MS = 60_000;
const HANDS_TIMEOUT_MS = 45_000;
const LOCK_FRESH_MS = 5 * 60_000; // an updater that started this recently may still be running
const NO_REPORT_MS = 15 * 60_000; // an updater that never wrote last.json by now is gone
const MAX_DIFF_CHARS = 1_000_000;
const LIST_CAP = 50;
const DROP_ENV = new Set(['NODE_TEST_CONTEXT', 'ULTRON_PORT', 'ULTRON_MOCK', 'ULTRON_DATA_DIR']);
// node -e <this> <command> <args...>: runs the command windowless and exits with its code.
export const UPDATER_LAUNCHER = [
  "const { spawn } = require('node:child_process');",
  'const [cmd, ...args] = process.argv.slice(1);',
  "const c = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });",
  'c.on(\'error\', () => process.exit(1));',
  "c.on('exit', (code) => process.exit(code == null ? 1 : code));",
].join('\n');

// ---------------------------------------------------------------------------
// Small helpers

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function abortError() {
  return Object.assign(new Error('Stopped.'), { name: 'AbortError' });
}

function checkAbort(signal) {
  if (signal?.aborted) throw abortError();
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const firstLine = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
const tail = (text) => { const t = String(text || '').trim().split(/\r?\n/).slice(-2).join(' ').trim(); return t ? `: ${t.slice(-300)}` : ''; };

// JSON that may have been written by Windows PowerShell (a byte-order mark is fine).
function readJsonLoose(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return fallback;
  }
}

// Every non-ASCII character escaped, so Windows PowerShell 5.1 reads it right in any encoding.
function asciiJson(value) {
  return JSON.stringify(value, null, 2).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Write to a temp file, then rename over the target (retrying while Windows holds it).
function writeFileAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  for (let i = 0; ; i += 1) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      if (i >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
        try { unlinkSync(tmp); } catch { /* already gone */ }
        throw e;
      }
      pause(60);
    }
  }
}

const writeJsonFile = (file, value) => writeFileAtomic(file, `${asciiJson(value)}\n`);

// 2026-12-15T14:30:12Z -> 20261215-143012 (UTC, sorts in time order).
function stampOf(date) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`;
}

function stampToIso(stamp) {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(stamp);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : null;
}

// ---------------------------------------------------------------------------
// Versions

// 5.1.0 -> 5.1.1
export function nextVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '').trim());
  if (!m) throw new Error(`"${v}" is not a version like 5.1.0.`);
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

// Rewrites a JSON file in place, keeping its indent, line endings and final newline.
function editJson(file, change) {
  const text = readFileSync(file, 'utf8').replace(/^﻿/, '');
  const value = JSON.parse(text);
  change(value);
  const indent = /\n([ \t]+)"/.exec(text)?.[1] || 2;
  let out = JSON.stringify(value, null, indent);
  if (/\n$/.test(text)) out += '\n';
  writeFileAtomic(file, text.includes('\r\n') ? out.replace(/\n/g, '\r\n') : out);
}

// Sets the version everywhere it is spelled out: src/version.js, package.json,
// package-lock.json (top and root package) and the plugin manifest.
export function bumpVersion(dir, newVersion) {
  if (!SEMVER.test(String(newVersion))) throw new Error(`"${newVersion}" is not a version like 5.1.1.`);
  const file = join(dir, 'src', 'version.js');
  const src = readFileSync(file, 'utf8');
  const re = /(VERSION\s*=\s*)(['"])[^'"\r\n]*\2/;
  if (!re.test(src)) throw new Error('src/version.js has no VERSION to bump.');
  writeFileSync(file, src.replace(re, (_, pre, q) => `${pre}${q}${newVersion}${q}`));
  editJson(join(dir, 'package.json'), (j) => { j.version = newVersion; });
  const lock = join(dir, 'package-lock.json');
  if (existsSync(lock)) {
    editJson(lock, (j) => {
      j.version = newVersion;
      if (j.packages?.['']) j.packages[''].version = newVersion;
    });
  }
  const plugin = join(dir, 'plugin', '.claude-plugin', 'plugin.json');
  if (existsSync(plugin)) editJson(plugin, (j) => { j.version = newVersion; });
  return newVersion;
}

// ---------------------------------------------------------------------------
// Files

// Every file under root (relative, with / separators), skipping node_modules, .git and links.
function listFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (e.isFile()) out.push(r);
    }
  };
  walk(root, '');
  return out.sort();
}

// A copy of the app folder without node_modules and .git.
function copyApp(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, {
    recursive: true,
    force: true,
    filter: (src) => !relative(from, src).split(/[\\/]/).some((part) => SKIP_DIRS.has(part)),
  });
}

function unlinkLink(path) {
  try {
    unlinkSync(path);
  } catch {
    try { rmdirSync(path); } catch { /* rmSync below never follows links either */ }
  }
}

// Deletes a folder. Junctions and symlinks inside are unlinked first, so whatever
// they point at (the live node_modules) is never touched.
export function removeTree(dir) {
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) {
    unlinkLink(dir);
    return;
  }
  const unlinkLinks = (d) => {
    let names;
    try {
      names = readdirSync(d);
    } catch {
      return;
    }
    for (const name of names) {
      const p = join(d, name);
      let s;
      try {
        s = lstatSync(p);
      } catch {
        continue;
      }
      if (s.isSymbolicLink()) unlinkLink(p);
      else if (s.isDirectory()) unlinkLinks(p);
    }
  };
  unlinkLinks(dir);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

// The staging copy: the app without node_modules, plus a link to the live node_modules
// (a directory junction on Windows, which needs no special rights).
function stageCopy(appDir, to) {
  removeTree(to);
  copyApp(appDir, to);
  const modules = join(appDir, 'node_modules');
  if (existsSync(modules)) symlinkSync(resolve(modules), join(to, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
}

function sameFile(a, b) {
  try {
    if (statSync(a).size !== statSync(b).size) return false;
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

// What differs between two app folders: [{ path, kind: 'added'|'changed'|'removed' }].
function compareTrees(a, b) {
  const before = new Set(listFiles(a));
  const after = new Set(listFiles(b));
  const out = [];
  for (const f of after) {
    if (!before.has(f)) out.push({ path: f, kind: 'added' });
    else if (!sameFile(join(a, f), join(b, f))) out.push({ path: f, kind: 'changed' });
  }
  for (const f of before) if (!after.has(f)) out.push({ path: f, kind: 'removed' });
  return out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

const stable = (v) => JSON.stringify(sortKeys(v)) ?? 'none';

// package-lock.json without its version numbers, to compare the packages it pins.
function lockShape(lock) {
  if (!lock) return 'none';
  const { version: _v, packages = {}, ...rest } = lock;
  const pk = { ...packages };
  if (pk['']) {
    const { version: _rv, ...root } = pk[''];
    pk[''] = root;
  }
  return stable({ ...rest, packages: pk });
}

// Upgrades can't install packages: a reason when the packages changed, else null.
function dependencyChange(a, b, addr) {
  const before = readJsonLoose(join(a, 'package.json'), {}) || {};
  const after = readJsonLoose(join(b, 'package.json'), null);
  if (!after) return `package.json is missing or broken in the new version, ${addr}.`;
  for (const f of DEP_FIELDS) {
    if (stable(before[f]) !== stable(after[f])) return `It changed Ultron's packages ("${f}" in package.json), and an upgrade can't install packages, ${addr}.`;
  }
  if (lockShape(readJsonLoose(join(a, 'package-lock.json'))) !== lockShape(readJsonLoose(join(b, 'package-lock.json')))) {
    return `It changed package-lock.json, and an upgrade can't install packages, ${addr}.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Line diffs (Myers), for the change counts and the review diff

function splitLines(text) {
  if (!text) return [];
  const lines = String(text).split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

function backtrack(trace, a, b, depth) {
  const ops = [];
  let x = a.length;
  let y = b.length;
  for (let d = depth; d >= 0; d -= 1) {
    const v = trace[d];
    const at = (k) => v[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push([' ', a[x - 1]]);
      x -= 1;
      y -= 1;
    }
    if (d > 0) {
      if (x === prevX) ops.push(['+', b[y - 1]]);
      else ops.push(['-', a[x - 1]]);
    }
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}

// The shortest edit script, or null when it needs more than maxD edits.
function myers(a, b, maxD) {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  if (!max) return [];
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= Math.min(max, maxD); d += 1) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b, d);
    }
  }
  return null;
}

// [[' '|'-'|'+', line], ...] turning lines a into lines b.
export function diffLines(a, b, maxD = 2000) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;
  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);
  const mid = myers(midA, midB, maxD) || [...midA.map((l) => ['-', l]), ...midB.map((l) => ['+', l])];
  return [...a.slice(0, pre).map((l) => [' ', l]), ...mid, ...a.slice(a.length - suf).map((l) => [' ', l])];
}

// One file's unified diff (null text = the file does not exist on that side).
export function unifiedDiff(path, before, after, context = 3) {
  const ops = diffLines(splitLines(before), splitLines(after));
  let added = 0;
  let removed = 0;
  const aCount = [0];
  const bCount = [0];
  const changes = [];
  ops.forEach(([t], i) => {
    if (t === '+') added += 1;
    if (t === '-') removed += 1;
    if (t !== ' ') changes.push(i);
    aCount.push(aCount[i] + (t === '+' ? 0 : 1));
    bCount.push(bCount[i] + (t === '-' ? 0 : 1));
  });
  if (!changes.length) return { added, removed, text: '' };
  let text = `--- ${before == null ? '/dev/null' : `a/${path}`}\n+++ ${after == null ? '/dev/null' : `b/${path}`}\n`;
  for (let i = 0; i < changes.length;) {
    let j = i;
    while (j + 1 < changes.length && changes[j + 1] - changes[j] - 1 <= 2 * context) j += 1;
    const start = Math.max(0, changes[i] - context);
    const end = Math.min(ops.length, changes[j] + context + 1);
    const aLen = aCount[end] - aCount[start];
    const bLen = bCount[end] - bCount[start];
    text += `@@ -${aLen ? aCount[start] + 1 : aCount[start]},${aLen} +${bLen ? bCount[start] + 1 : bCount[start]},${bLen} @@\n`;
    for (let k = start; k < end; k += 1) text += `${ops[k][0]}${ops[k][1]}\n`;
    i = j + 1;
  }
  return { added, removed, text };
}

// Per-file line counts and the whole unified diff between two app folders.
function diffTrees(a, b, changes) {
  const files = [];
  let patch = '';
  for (const c of changes) {
    const before = c.kind === 'added' ? null : readFileSync(join(a, c.path));
    const after = c.kind === 'removed' ? null : readFileSync(join(b, c.path));
    if ((before && isBinary(before)) || (after && isBinary(after))) {
      files.push({ path: c.path, kind: c.kind, added: 0, removed: 0, binary: true });
      patch += `Binary file ${c.path} ${c.kind}\n`;
      continue;
    }
    const d = unifiedDiff(c.path, before?.toString('utf8') ?? null, after?.toString('utf8') ?? null);
    files.push({ path: c.path, kind: c.kind, added: d.added, removed: d.removed });
    patch += d.text;
  }
  return { files, patch };
}

// ---------------------------------------------------------------------------
// Test results

// A TAP name: \# is #, \\ is \, and an unescaped # starts a directive (SKIP or TODO).
function tapName(raw) {
  let name = '';
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (c === '\\' && i + 1 < raw.length) {
      name += raw[i + 1];
      i += 1;
    } else if (c === '#') {
      const m = /^\s*(SKIP|TODO)\b/i.exec(raw.slice(i + 1));
      return { name: name.trim(), directive: m ? m[1].toUpperCase() : '' };
    } else {
      name += c;
    }
  }
  return { name: name.trim(), directive: '' };
}

// Node's TAP output for one test file -> { tests: { 'parent > name': 'pass'|'fail'|'skip'|'todo' },
// errors: { name: first error line }, summary: { tests, pass, fail, ... } }.
export function parseTap(text) {
  const tests = {};
  const errors = {};
  const summary = {};
  const stack = [];
  let last = null; // the failing test whose YAML block follows
  let lastIndent = 0;
  let errorNext = false;
  for (const line of String(text || '').split(/\r?\n/)) {
    const sum = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (sum) {
      summary[sum[1]] = Number(sum[2]);
      last = null;
      continue;
    }
    const sub = /^( *)# Subtest: (.*)$/.exec(line);
    if (sub) {
      const depth = Math.floor(sub[1].length / 4);
      stack.length = depth;
      stack[depth] = tapName(sub[2]).name;
      last = null;
      continue;
    }
    const res = /^( *)(ok|not ok) \d+(?: - (.*))?$/.exec(line);
    if (res) {
      const depth = Math.floor(res[1].length / 4);
      const { name, directive } = tapName(res[3] || '');
      const id = [...stack.slice(0, depth), name].join(' > ');
      tests[id] = directive === 'SKIP' ? 'skip' : directive === 'TODO' ? 'todo' : res[2] === 'ok' ? 'pass' : 'fail';
      stack.length = depth;
      last = tests[id] === 'fail' ? id : null;
      lastIndent = res[1].length;
      errorNext = false;
      continue;
    }
    if (!last || line.length - line.trimStart().length <= lastIndent) continue;
    if (errorNext) {
      if (line.trim()) {
        errors[last] = line.trim().slice(0, 200);
        errorNext = false;
      }
      continue;
    }
    const er = /^\s+error: (.*)$/.exec(line);
    if (er && !(last in errors)) {
      const v = er[1].trim();
      if (/^[|>][-+]?$/.test(v)) errorNext = true;
      else errors[last] = v.replace(/^'([\s\S]*)'$/, '$1').replace(/''/g, "'").slice(0, 200);
    }
  }
  return { tests, errors, summary };
}

// Names that have subtests of their own ('a > b' makes 'a' a parent).
function parentNames(names) {
  const parents = new Set();
  for (const n of names) {
    const parts = n.split(' > ');
    for (let i = 1; i < parts.length; i += 1) parents.add(parts.slice(0, i).join(' > '));
  }
  return parents;
}

function countLeaves(tests) {
  const parents = parentNames(Object.keys(tests));
  let pass = 0;
  let fail = 0;
  for (const [name, st] of Object.entries(tests)) {
    if (parents.has(name)) continue;
    if (st === 'pass') pass += 1;
    if (st === 'fail') fail += 1;
  }
  return { pass, fail };
}

function flattenResults(files) {
  const map = new Map();
  for (const [file, r] of Object.entries(files || {})) {
    for (const [name, st] of Object.entries(r?.tests || {})) map.set(`${file} > ${name}`, st);
  }
  return map;
}

// Drops a failing parent when one of its own subtests is listed (that says what broke).
function leaves(ids) {
  const set = new Set(ids);
  return ids.filter((id) => ![...set].some((o) => o !== id && o.startsWith(`${id} > `)));
}

// The gate: no test that passes on the running version may fail or go missing in the new
// one, and nothing new may fail. Failures the running version already has are tolerated.
export function gateTests(baseline, staged) {
  const before = flattenResults(baseline?.files);
  const after = flattenResults(staged?.files);
  const broke = [];
  const newFails = [];
  const baselineFailures = [];
  const missing = [];
  for (const [id, st] of after) {
    if (st !== 'fail') continue;
    const was = before.get(id);
    if (was === 'fail') baselineFailures.push(id);
    else if (was === 'pass') broke.push(id);
    else newFails.push(id);
  }
  for (const [id, st] of before) {
    const now = after.get(id);
    if (st === 'pass' && now !== 'pass' && now !== 'fail') missing.push(id);
  }
  let pass = 0;
  let fail = 0;
  for (const r of Object.values(staged?.files || {})) {
    pass += r?.pass || 0;
    fail += r?.fail || 0;
  }
  return {
    ok: !broke.length && !newFails.length && !missing.length,
    pass,
    fail,
    failures: leaves([...broke, ...newFails]),
    broke: leaves(broke),
    newFails: leaves(newFails),
    baselineFailures: leaves(baselineFailures),
    missing,
  };
}

const testFileOf = (id) => id.slice(0, id.indexOf(' > '));

function testsSummary(gate) {
  return {
    pass: gate.pass,
    fail: gate.fail,
    failures: gate.failures.slice(0, LIST_CAP),
    baselineFailures: gate.baselineFailures.slice(0, LIST_CAP),
    missing: gate.missing.slice(0, LIST_CAP),
  };
}

function testsReason(gate, staged, from) {
  const errorOf = (id) => {
    const file = testFileOf(id);
    return staged?.files?.[file]?.errors?.[id.slice(file.length + 3)];
  };
  const show = (ids) => {
    const shown = ids.slice(0, 2).map((id) => {
      const e = errorOf(id);
      return `${id}${e ? ` (${e})` : ''}`;
    });
    const more = ids.length - shown.length;
    return `${shown.join('; ')}${more > 0 ? ` and ${more} more` : ''}`;
  };
  if (gate.broke.length) {
    const n = gate.broke.length;
    return `${plural(n, 'test')} that pass${n === 1 ? 'es' : ''} on v${from} fail${n === 1 ? 's' : ''} now: ${show(gate.broke)}.`;
  }
  if (gate.missing.length) {
    const n = gate.missing.length;
    return `${plural(n, 'test')} that pass${n === 1 ? 'es' : ''} on v${from} didn't run: ${show(gate.missing)}.`;
  }
  const n = gate.newFails.length;
  return `${plural(n, 'new test')} fail${n === 1 ? 's' : ''}: ${show(gate.newFails)}.`;
}

// ---------------------------------------------------------------------------
// Processes

function checkEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (DROP_ENV.has(k.toUpperCase())) delete env[k];
  return { ...env, ...extra };
}

// Stops a child and everything it started (taskkill /T first: it needs the parent alive).
async function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    await new Promise((done) => {
      const k = nodeSpawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('exit', done);
      k.on('error', done);
    });
  }
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

// Runs a command to the end (or its timeout / the abort signal): { code, stdout, stderr, timedOut, aborted }.
function runProcess(cmd, args, { cwd, env, timeoutMs = 60_000, signal, maxOutput = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolveRun) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let child;
    try {
      child = nodeSpawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolveRun({ code: -1, stdout, stderr: e.message, timedOut, aborted });
      return;
    }
    const onAbort = () => { aborted = true; killTree(child); };
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const done = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolveRun({ code, stdout, stderr, timedOut, aborted });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { if (stdout.length < maxOutput) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < maxOutput) stderr += d; });
    child.on('error', (e) => { stderr += e.message; done(-1); });
    child.on('close', (code) => done(code ?? -1));
    // A grandchild holding the pipes open must not keep us waiting forever.
    child.on('exit', (code) => { setTimeout(() => done(code ?? -1), 2000).unref?.(); });
  });
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

function freePort() {
  return new Promise((ok, bad) => {
    const s = createNetServer();
    s.unref();
    s.on('error', bad);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

function httpCall(port, { method = 'GET', path = '/', headers = {}, body, timeoutMs = 3000 } = {}) {
  return new Promise((done) => {
    const req = request({ host: '127.0.0.1', port, method, path, agent: false, timeout: timeoutMs, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { buf += c; });
      res.on('end', () => done({ status: res.statusCode, body: buf }));
      res.on('error', () => done(null));
    });
    req.on('error', () => done(null));
    req.on('timeout', () => { req.destroy(); done(null); });
    req.end(body);
  });
}

// ---------------------------------------------------------------------------
// The checks. makeChecks() returns runChecksFn(step, opts) for the real thing;
// tests inject their own so they never run the real suite recursively.

function syntaxTargets(dir) {
  const files = listFiles(dir);
  return {
    modules: files.filter((f) => f === 'server.js' || (/^(src|test)\//.test(f) && /\.m?js$/.test(f))),
    classic: files.filter((f) => f.startsWith('public/') && !f.startsWith('public/vendor/') && f.endsWith('.js')),
  };
}

function nodeCheckMessage(r) {
  if (r.timedOut) return 'node --check timed out';
  const err = /^(\w*Error\b.*)$/m.exec(r.stderr)?.[1] || firstLine(r.stderr) || `node --check failed (exit code ${r.code})`;
  const line = /^.*?:(\d+)\r?$/m.exec(r.stderr)?.[1];
  return line ? `${err} (line ${line})` : err;
}

// Windows PowerShell's own parser over the changed .ps1 files: [{ file, message }].
async function parsePowerShell(dir, files, signal) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'foreach ($f in $env:ULTRON_PS1.Split([char]124)) {',
    '  $tokens = $null; $errs = $null',
    '  [void][System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Get-Location) $f), [ref]$tokens, [ref]$errs)',
    '  foreach ($e in $errs) { [Console]::Out.WriteLine($f + [char]124 + $e.Extent.StartLineNumber + [char]124 + $e.Message) }',
    '}',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const r = await runProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { cwd: dir, env: checkEnv({ ULTRON_PS1: files.join('|') }), timeoutMs: 60_000, signal });
  return r.stdout.split(/\r?\n/).filter((l) => l.includes('|')).map((l) => {
    const [file, line, ...msg] = l.split('|');
    return { file, message: `${msg.join('|').trim()} (line ${line})` };
  });
}

// node --check on every module; public/*.js compiled as the classic scripts the page loads;
// changed JSON must parse; changed .ps1 must be ASCII and parse in Windows PowerShell 5.1.
async function checkSyntax({ dir, nodePath, platform = process.platform, changed = [], signal, cache = null }) {
  const { modules, classic } = syntaxTargets(dir);
  const errors = [];
  for (const f of classic) {
    try {
      new vm.Script(readFileSync(join(dir, f), 'utf8'), { filename: f });
    } catch (e) {
      const line = new RegExp(`${f.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}:(\\d+)`).exec(e.stack || '')?.[1];
      errors.push({ file: f, message: `${e.name}: ${e.message}${line ? ` (line ${line})` : ''}` });
    }
  }
  const checked = await pool(modules, 6, async (f) => {
    if (signal?.aborted) return null;
    // A module's syntax result depends only on its text: unchanged files are
    // checked once per SelfImprove instance instead of on every upgrade.
    const key = cache ? createHash('sha256').update(readFileSync(join(dir, f))).digest('hex') : null;
    if (key && cache.has(key)) {
      const cached = cache.get(key);
      return cached ? { file: f, message: cached } : null;
    }
    const r = await runProcess(nodePath, ['--check', f], { cwd: dir, env: checkEnv(), timeoutMs: 30_000, signal });
    if (signal?.aborted) return null;
    const message = r.code === 0 ? null : nodeCheckMessage(r);
    if (key) {
      if (cache.size > 600) cache.clear();
      cache.set(key, message);
    }
    return message ? { file: f, message } : null;
  });
  checkAbort(signal);
  errors.push(...checked.filter(Boolean));
  const ps1 = [];
  for (const f of changed) {
    const abs = join(dir, f);
    if (!existsSync(abs)) continue;
    if (f.endsWith('.json')) {
      try {
        JSON.parse(readFileSync(abs, 'utf8'));
      } catch (e) {
        errors.push({ file: f, message: firstLine(e.message) });
      }
    }
    if (f.endsWith('.ps1')) {
      const buf = readFileSync(abs);
      const at = buf.findIndex((b) => b > 0x7f);
      if (at >= 0) errors.push({ file: f, message: `non-ASCII character on line ${buf.subarray(0, at).toString('latin1').split('\n').length} (Windows PowerShell 5.1 needs ASCII)` });
      else ps1.push(f);
    }
  }
  if (ps1.length && platform === 'win32') errors.push(...(await parsePowerShell(dir, ps1, signal)));
  checkAbort(signal);
  return { ok: !errors.length, errors };
}

function testFiles(dir) {
  try {
    return readdirSync(join(dir, 'test')).filter((f) => /\.test\.m?js$/.test(f)).sort().map((f) => `test/${f}`);
  } catch {
    return [];
  }
}

function fileResult(r) {
  const { tests, errors, summary } = parseTap(r.stdout);
  if (r.timedOut) {
    tests['(timed out)'] = 'fail';
    errors['(timed out)'] = 'the file took too long and was stopped';
  } else if (r.code !== 0 && !Object.values(tests).includes('fail')) {
    tests['(did not run)'] = 'fail';
    errors['(did not run)'] = (firstLine(r.stderr) || `exit code ${r.code}`).slice(0, 200);
  }
  return { ...countLeaves(tests), tests, errors, summary, code: r.code, timedOut: r.timedOut };
}

const defaultConcurrency = () => Math.max(1, Math.min(4, availableParallelism() - 1));

// The suite, one `node --test --test-reporter=tap <file>` per file (so every result knows
// its file), a few files at a time, each with its own temp ULTRON_DATA_DIR.
async function runTests({ dir, files, nodePath, signal, timeoutMs = TESTS_TIMEOUT_MS, fileTimeoutMs = FILE_TIMEOUT_MS, concurrency = defaultConcurrency() }) {
  const list = files?.length ? files : testFiles(dir);
  const tmp = mkdtempSync(join(tmpdir(), 'ultron-improve-tests-'));
  const started = Date.now();
  const deadline = started + timeoutMs;
  const out = {};
  try {
    await pool(list, concurrency, async (file, i) => {
      if (signal?.aborted) return;
      const left = deadline - Date.now();
      if (left <= 0) {
        out[file] = fileResult({ stdout: '', stderr: '', code: -1, timedOut: true });
        return;
      }
      const data = join(tmp, String(i));
      mkdirSync(data, { recursive: true });
      const r = await runProcess(nodePath, ['--test', '--test-reporter=tap', file], { cwd: dir, env: checkEnv({ ULTRON_DATA_DIR: data }), timeoutMs: Math.min(fileTimeoutMs, left), signal });
      out[file] = fileResult(r);
    });
  } finally {
    try { removeTree(tmp); } catch { /* a test may still hold a file for a moment */ }
  }
  checkAbort(signal);
  let pass = 0;
  let fail = 0;
  let timedOut = false;
  for (const r of Object.values(out)) {
    pass += r.pass;
    fail += r.fail;
    timedOut ||= r.timedOut;
  }
  return { files: out, pass, fail, timedOut, ms: Date.now() - started };
}

// Starts the new version on a free port with a temp data folder: /api/ping must report the
// new version and GET / must serve the page; then it must stop when asked (as the updater asks).
async function bootSmoke({ dir, version, nodePath, signal, timeoutMs = BOOT_TIMEOUT_MS }) {
  const port = await freePort();
  const home = mkdtempSync(join(tmpdir(), 'ultron-improve-boot-'));
  let child = null;
  let out = '';
  let exited = null;
  try {
    child = nodeSpawn(nodePath, ['server.js', '--demo', '--no-open'], {
      cwd: dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: checkEnv({ ULTRON_PORT: String(port), ULTRON_DATA_DIR: join(home, 'data'), HOME: home, USERPROFILE: home }),
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out = (out + d).slice(-4000); });
    child.stderr.on('data', (d) => { out = (out + d).slice(-4000); });
    child.on('exit', (code) => { exited = code ?? -1; });
    child.on('error', (e) => { exited = -1; out += e.message; });
    const end = Date.now() + timeoutMs;
    let seen = null;
    while (Date.now() < end) {
      checkAbort(signal);
      if (exited !== null) return { ok: false, reason: `it stopped right away (exit code ${exited})${tail(out)}` };
      const r = await httpCall(port, { path: '/api/ping', timeoutMs: 1500 });
      try { seen = r ? JSON.parse(r.body) : null; } catch { seen = null; }
      if (seen?.app === 'ultron' && seen.version === version) break;
      await sleep(250);
    }
    if (seen?.app !== 'ultron' || seen.version !== version) {
      return { ok: false, reason: seen?.version ? `it answered as v${seen.version}, not v${version}` : `it didn't answer within ${Math.round(timeoutMs / 1000)} s${tail(out)}` };
    }
    const page = await httpCall(port, { path: '/' });
    const token = page?.body?.match(/name="ultron-token" content="([0-9a-f]+)"/)?.[1];
    if (page?.status !== 200 || !token) return { ok: false, reason: `its page didn't load (status ${page?.status ?? 'none'})` };
    await httpCall(port, { method: 'POST', path: '/api/shutdown', headers: { 'x-ultron-token': token, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, body: '{}' });
    const stopBy = Date.now() + 15_000;
    while (exited === null && Date.now() < stopBy) await sleep(200);
    if (exited === null) return { ok: false, reason: "it didn't stop when asked to shut down" };
    return { ok: true, port };
  } finally {
    if (child && exited === null) await killTree(child);
    try { removeTree(home); } catch { /* the stopped core may hold a file for a moment */ }
  }
}

// Starts the new hands helper: it must say {"ready":true} and answer "cursor" (which only
// reads the mouse position; nothing moves).
async function handsSmoke({ dir, signal, timeoutMs = HANDS_TIMEOUT_MS }) {
  const script = join(dir, 'scripts', 'hands.ps1');
  if (!existsSync(script)) return { ok: false, reason: 'scripts/hands.ps1 is missing' };
  const child = nodeSpawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  child.stdin.on('error', () => {});
  const lines = createInterface({ input: child.stdout });
  let onAbort = null;
  try {
    const result = await new Promise((done) => {
      const timer = setTimeout(() => done({ ok: false, reason: `no answer within ${Math.round(timeoutMs / 1000)} s${tail(err)}` }), timeoutMs);
      const finish = (v) => { clearTimeout(timer); done(v); };
      onAbort = () => finish({ ok: false, aborted: true });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
      child.on('error', (e) => finish({ ok: false, reason: e.message }));
      child.on('exit', (code) => finish({ ok: false, reason: `it exited (code ${code})${tail(err)}` }));
      let ready = false;
      lines.on('line', (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.ready && !ready) {
          ready = true;
          child.stdin.write('{"id":1,"cmd":"cursor","args":{}}\n');
        } else if (msg.id === 1) {
          finish(msg.ok ? { ok: true } : { ok: false, reason: `"cursor" failed: ${msg.error || 'no reason given'}` });
        }
      });
    });
    if (result.aborted) throw abortError();
    return result;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    lines.close();
    try { child.stdin.end(); } catch { /* gone */ }
    for (let i = 0; i < 10 && child.exitCode === null; i += 1) await sleep(100);
    if (child.exitCode === null) await killTree(child);
  }
}

export function makeChecks({ nodePath = process.execPath, platform = process.platform } = {}) {
  const syntaxCache = new Map(); // content hash -> null (ok) or error message
  return async (step, opts = {}) => {
    if (step === 'syntax') return checkSyntax({ nodePath, platform, cache: syntaxCache, ...opts });
    if (step === 'tests') return runTests({ nodePath, ...opts });
    if (step === 'boot') return bootSmoke({ nodePath, ...opts });
    if (step === 'hands') return handsSmoke(opts);
    throw new Error(`Unknown check "${step}".`);
  };
}

// ---------------------------------------------------------------------------
// What the editing brain is told (short: it rides along with every request it makes).

export function upgradeBrief({ request, version, next, review = false, address = 'sir' }) {
  const after = review
    ? `then ${address} reviews it before it goes live`
    : 'then it is swapped in and Ultron restarts (rolling back on its own if the new version fails)';
  return [
    `[Self-improve] ${address} asked you to upgrade ULTRON itself (now v${version}). Your working folder is a staging copy of Ultron's app folder; the live app and ${address}'s data folder are off-limits.`,
    '',
    `Request: ${request}`,
    '',
    'Rules:',
    '- Edit only files in this folder: src/ (core), public/ (window; gl.js, space.js, brain.js and mind.js draw the 3D core and the Mind), test/, scripts/hands.ps1 (mouse and keyboard helper), plugin/ (skills).',
    '- node_modules is a link to the live packages: never change, delete or reinstall it. No npm install and no new or changed dependencies (refused).',
    `- Don't change the version number; Ultron sets v${next}.`,
    "- Keep every existing test passing. Don't delete, rename or skip tests; change one only where the request changes what it pins, and add tests for what you add.",
    '- Check your work with node --check <file> and node --test test/<name>.test.js (set ULTRON_DATA_DIR to a temp folder). Never start Ultron on port 7777.',
    '- public/*.js are classic scripts (no import/export); the page CSP forbids inline script, inline style and style= attributes.',
    '- .ps1 files: ASCII only, Windows PowerShell 5.1; C# inside Add-Type is C# 5.',
    `- Finish with a short summary of what you changed. Ultron then checks the syntax, runs every test and boots the new version; ${after}.`,
  ].join('\n');
}

// ---------------------------------------------------------------------------

export class SelfImprove {
  #jobs = [];
  #current = null; // the upgrade being built
  #applying = false; // a swap was handed to the updater (this core is going down)
  #emitters = new Map(); // job id -> the chat stream's emit, while its run lasts

  constructor({
    appDir, dataDir, version, port, runBrain, log, broadcast,
    nodePath = process.execPath, platform = process.platform, spawnFn = nodeSpawn, runChecksFn, now = () => new Date(), shutdown,
    busy = () => false, // (chatIdToIgnore) => true while other replies or scheduled runs are going
    address = 'sir', // or a function returning the "address" setting
    rootDir, // the folder holding scripts/apply-update.ps1 (default: the app folder's parent)
    pid = process.pid, // the core the updater waits for
    startArgs, // extra arguments for the restarted core (default: --demo when this one has it)
    idleWaitMs = 120_000,
    restartDelayMs = 500,
  } = {}) {
    this.appDir = resolve(appDir);
    this.dataDir = resolve(dataDir);
    this.version = String(version);
    this.port = port;
    this.runBrain = runBrain;
    this.log = log || (() => {});
    this.broadcast = broadcast || (() => {});
    this.nodePath = nodePath;
    this.platform = platform;
    this.spawnFn = spawnFn;
    this.checks = runChecksFn || makeChecks({ nodePath, platform });
    this.now = now;
    this.shutdown = shutdown;
    this.busy = busy;
    this.address = address;
    this.rootDir = resolve(rootDir || dirname(this.appDir));
    this.pid = pid;
    this.startArgs = startArgs || process.argv.slice(2).filter((a) => a === '--demo');
    this.idleWaitMs = idleWaitMs;
    this.restartDelayMs = restartDelayMs;
    this.dir = join(this.dataDir, 'improve');
    this.paths = {
      jobs: join(this.dir, 'jobs.json'),
      jobsDir: join(this.dir, 'jobs'),
      backups: join(this.dir, 'backups'),
      baselineDir: join(this.dir, 'baseline'),
      plan: join(this.dir, 'plan.json'),
      last: join(this.dir, 'last.json'),
      log: join(this.dir, 'update.log'),
      lock: join(this.dir, 'update.lock'),
    };
    try {
      this.#load();
      this.#recover();
    } catch (e) {
      this.log(`improve: ${e.message}`);
    }
  }

  get updaterScript() {
    return join(this.rootDir, 'scripts', 'apply-update.ps1');
  }

  // The whole flow: stage, let the brain edit, check, then wait for review or apply.
  async run({ prompt, chat = null, emit, signal, review = false } = {}) {
    const addr = this.#addr();
    const request = String(prompt ?? '').trim();
    if (!request) throw httpError(400, `Tell me what to change, ${addr}.`);
    if (this.#current || this.#applying) throw httpError(409, `I'm already upgrading myself, ${addr}. Let that finish first.`);
    if (typeof this.runBrain !== 'function') throw httpError(500, 'Self-improve has no brain to edit with.');
    const job = this.#newJob({ kind: 'upgrade', prompt: request, chatId: chat?.id ?? null, review });
    this.#current = job;
    if (emit) this.#emitters.set(job.id, emit);
    try {
      await this.#build(job, { chat, signal, request });
      checkAbort(signal); // Stop pressed after the checks: never swap a stopped upgrade in
      if (review) this.#say(job, 'ready', { version: job.version });
      else await this.apply(job.id);
    } catch (e) {
      if (job.status !== 'failed') this.#fail(job, e);
    } finally {
      this.#current = null;
      this.#emitters.delete(job.id);
    }
    return { ...job };
  }

  // Backs up the running app, writes the plan, starts the updater and shuts this core down.
  async apply(id) {
    const addr = this.#addr();
    const job = this.#get(id);
    if (!job || job.kind !== 'upgrade') throw httpError(404, 'That upgrade was not found.');
    if (!['ready', 'checked'].includes(job.status)) throw httpError(409, `That upgrade is ${job.status}, so it can't be applied.`);
    this.#mustSwap();
    if (job.from !== this.version) {
      this.#fail(job, new Error(`It was made for v${job.from} and I'm v${this.version} now. Ask for it again, ${addr}.`));
      throw httpError(409, job.reason);
    }
    const source = this.#stagingApp(job.id);
    if (!existsSync(join(source, 'server.js'))) {
      this.#fail(job, new Error("Its files are gone, so it can't be applied."));
      throw httpError(410, job.reason);
    }
    // The files must still be the checked version: never swap in a changed staging copy.
    let declared = '';
    try {
      declared = /VERSION\s*=\s*['"]([^'"]+)['"]/.exec(readFileSync(join(source, 'src', 'version.js'), 'utf8'))?.[1] || '';
    } catch { /* caught below */ }
    const pkgVersion = String(readJsonLoose(join(source, 'package.json'), null)?.version || '');
    if (declared !== job.version || pkgVersion !== job.version) {
      this.#fail(job, new Error(`Its files changed after the check (expected v${job.version}), so it can't be applied, ${addr}.`));
      throw httpError(409, job.reason);
    }
    return this.#swap(job, { source, version: job.version, prompt: job.prompt, kind: 'upgrade' });
  }

  // Throws away a finished upgrade (waiting for review, or failed) and its files.
  discard(id) {
    const addr = this.#addr();
    const job = this.#get(id);
    if (!job || job.kind !== 'upgrade') throw httpError(404, 'That upgrade was not found.');
    if (job === this.#current || BUILDING.has(job.status)) throw httpError(409, `That upgrade is still being built, ${addr}. Stop its chat first.`);
    if (!['ready', 'failed', 'discarded'].includes(job.status)) throw httpError(409, `That upgrade is ${job.status}, so there's nothing to discard.`);
    removeTree(this.#jobDir(job.id));
    if (job.status !== 'discarded') this.#say(job, 'discarded');
    return { ...job };
  }

  // Swaps a kept backup back in, the same way an upgrade goes in (with its own safety net).
  async rollback(backupName) {
    const addr = this.#addr();
    const name = String(backupName ?? '');
    if (!BACKUP_NAME.test(name)) throw httpError(400, `Pick one of the saved versions to roll back to, ${addr}.`);
    const app = join(this.paths.backups, name, 'app');
    if (!existsSync(join(app, 'server.js'))) throw httpError(404, 'That saved version is gone.');
    const version = String(readJsonLoose(join(app, 'package.json'), {})?.version || '');
    if (!SEMVER.test(version)) throw httpError(400, 'That saved version has no version number.');
    if (this.#current) throw httpError(409, `I'm in the middle of an upgrade, ${addr}. Let it finish first.`);
    this.#mustSwap();
    const job = this.#newJob({ kind: 'rollback', prompt: `Roll back to v${version}`, version });
    return this.#swap(job, { source: app, version, prompt: job.prompt, kind: 'rollback', keep: name });
  }

  // History for Settings: upgrades and rollbacks, the saved versions, the last swap.
  list() {
    this.#sync();
    return {
      version: this.version,
      busy: Boolean(this.#current) || this.#applying,
      jobs: this.#jobs.map((j) => ({ ...j })),
      backups: this.backups(),
      last: this.lastResult(),
    };
  }

  // The saved versions (newest first): [{ name, version, at, before }].
  backups() {
    let names;
    try {
      names = readdirSync(this.paths.backups);
    } catch {
      return [];
    }
    return names
      .map((name) => {
        const m = BACKUP_NAME.exec(name);
        if (!m || !existsSync(join(this.paths.backups, name, 'app'))) return null;
        const meta = readJsonLoose(join(this.paths.backups, name, 'meta.json'), {}) || {};
        return { name, version: m[1], at: meta.at || stampToIso(m[2]), before: meta.before || null };
      })
      .filter(Boolean)
      .sort((a, b) => (a.at === b.at ? (a.name < b.name ? 1 : -1) : a.at < b.at ? 1 : -1));
  }

  // What an upgrade changes: { id, from, version, status, files, text (unified diff), truncated }.
  async diff(id) {
    const job = this.#get(id);
    if (!job) throw httpError(404, 'That upgrade was not found.');
    let text = null;
    try {
      text = readFileSync(join(this.#jobDir(job.id), 'diff.patch'), 'utf8');
    } catch {
      const app = this.#stagingApp(job.id);
      if (!existsSync(app)) throw httpError(404, "That upgrade's files are gone.");
      text = diffTrees(this.appDir, app, compareTrees(this.appDir, app)).patch;
    }
    const truncated = text.length > MAX_DIFF_CHARS;
    return { id: job.id, from: job.from, version: job.version, status: job.status, files: job.files, text: truncated ? text.slice(0, MAX_DIFF_CHARS) : text, truncated };
  }

  // The updater's report on the last swap: { id, kind, status, version, from, at, prompt, reason, seen } or null.
  lastResult() {
    const last = readJsonLoose(this.paths.last, null);
    if (!last || typeof last !== 'object' || !last.status) return null;
    return {
      id: last.id || null,
      kind: last.kind || 'upgrade',
      status: String(last.status),
      version: last.version || null,
      from: last.from || null,
      at: last.at || null,
      prompt: last.prompt || '',
      reason: last.reason || null,
      seen: Boolean(last.seen),
    };
  }

  // The window has told sir about the last swap.
  markSeen() {
    const last = readJsonLoose(this.paths.last, null);
    if (!last || typeof last !== 'object' || !last.status) return null;
    if (!last.seen) {
      last.seen = true;
      try {
        writeJsonFile(this.paths.last, last);
      } catch (e) {
        this.log(`improve: couldn't mark last.json seen: ${e.message}`);
      }
    }
    return this.lastResult();
  }

  // --- the build ------------------------------------------------------------

  async #build(job, { chat, signal, request }) {
    const addr = this.#addr();
    const app = this.#stagingApp(job.id);
    this.#say(job, 'staging', { from: this.version });
    stageCopy(this.appDir, app);
    checkAbort(signal);
    this.#say(job, 'editing');
    const next = nextVersion(this.version);
    const prompt = upgradeBrief({ request, version: this.version, next, review: job.review, address: addr });
    const reply = await this.runBrain({ cwd: app, prompt, request, chat, emit: this.#emitters.get(job.id), signal });
    checkAbort(signal);
    if (reply?.error) throw new Error(`The brain couldn't finish: ${reply.error}`);
    let changes = compareTrees(this.appDir, app);
    if (!changes.length) throw new Error(`Nothing in my files changed, so there's nothing to upgrade, ${addr}.`);
    this.#recordDiff(job, app, changes);
    const refusal = dependencyChange(this.appDir, app, addr);
    if (refusal) throw new Error(refusal);
    job.version = bumpVersion(app, next);
    changes = compareTrees(this.appDir, app);
    this.#recordDiff(job, app, changes);
    const result = await this.#check(job, app, changes.map((c) => c.path), signal);
    job.tests = result.tests;
    const ev = { ok: result.ok, tests: result.tests, files: job.files, testsChanged: job.testsChanged };
    if (!result.ok) ev.reason = result.reason;
    this.#say(job, 'checked', ev);
    if (!result.ok) throw new Error(result.reason);
  }

  #recordDiff(job, app, changes) {
    const { files, patch } = diffTrees(this.appDir, app, changes);
    job.files = files;
    job.testsChanged = files.filter((f) => f.path.startsWith('test/')).map((f) => f.path);
    try {
      writeFileSync(join(this.#jobDir(job.id), 'diff.patch'), patch);
    } catch (e) {
      this.log(`improve: couldn't save the diff: ${e.message}`);
    }
  }

  async #check(job, app, changed, signal) {
    const step = (name) => this.#say(job, 'checking', { step: name });
    step('syntax');
    const syntax = await this.checks('syntax', { dir: app, changed, signal });
    checkAbort(signal);
    if (!syntax?.ok) {
      const e = syntax?.errors?.[0];
      return { ok: false, tests: null, reason: e ? `Syntax error in ${e.file}: ${e.message}` : 'The syntax check failed.' };
    }
    step('tests');
    const baseline = await this.#baseline(signal);
    let staged = await this.checks('tests', { dir: app, signal });
    checkAbort(signal);
    let gate = gateTests(baseline, staged);
    // A test that fails only once is often just slow or flaky: its files get one more run.
    const retry = [...new Set([...gate.broke, ...gate.newFails, ...gate.missing].map(testFileOf))].filter((f) => existsSync(join(app, f)));
    if (!gate.ok && retry.length) {
      const again = await this.checks('tests', { dir: app, files: retry, signal });
      checkAbort(signal);
      staged = { ...staged, files: { ...staged.files, ...again.files } };
      gate = gateTests(baseline, staged);
    }
    const tests = testsSummary(gate);
    if (!gate.ok) return { ok: false, tests, reason: testsReason(gate, staged, this.version) };
    step('boot');
    const boot = await this.checks('boot', { dir: app, version: job.version, signal });
    checkAbort(signal);
    if (!boot?.ok) return { ok: false, tests, reason: `The new version didn't boot: ${boot?.reason || 'no reason given'}.` };
    if (this.platform === 'win32' && changed.includes('scripts/hands.ps1')) {
      step('hands');
      const hands = await this.checks('hands', { dir: app, signal });
      checkAbort(signal);
      if (!hands?.ok) return { ok: false, tests, reason: `The new hands helper didn't work: ${hands?.reason || 'no reason given'}.` };
    }
    return { ok: true, tests };
  }

  // The running version's test results, measured once per version on a pristine copy.
  async #baseline(signal) {
    const file = join(this.dir, `baseline-${this.version}.json`);
    const cached = readJsonLoose(file, null);
    if (cached && cached.version === this.version && cached.files && typeof cached.files === 'object' && !Array.isArray(cached.files)) return cached;
    const app = join(this.paths.baselineDir, 'app');
    try {
      stageCopy(this.appDir, app);
      let result = await this.checks('tests', { dir: app, signal });
      checkAbort(signal);
      // Re-run files that failed once on the running version: a flaky failure must not
      // become a baseline failure that permanently hides a real regression.
      const retry = Object.entries(result.files || {})
        .filter(([, f]) => Number(f?.fail) > 0)
        .map(([f]) => f)
        .filter((f) => existsSync(join(app, f)));
      if (retry.length) {
        const again = await this.checks('tests', { dir: app, files: retry, signal });
        checkAbort(signal);
        const files = { ...result.files, ...again.files };
        let pass = 0;
        let fail = 0;
        for (const f of Object.values(files)) {
          pass += Number(f?.pass) || 0;
          fail += Number(f?.fail) || 0;
        }
        result = { ...result, files, pass, fail };
      }
      const value = { version: this.version, at: this.#iso(), pass: result.pass, fail: result.fail, files: result.files };
      writeJsonFile(file, value);
      return value;
    } finally {
      try { removeTree(this.paths.baselineDir); } catch (e) { this.log(`improve: baseline cleanup: ${e.message}`); }
    }
  }

  // --- the swap -------------------------------------------------------------

  #mustSwap() {
    const addr = this.#addr();
    if (this.platform !== 'win32') throw httpError(400, `Swapping in a new version uses a Windows script, so it only works on Windows, ${addr}.`);
    if (this.#applying) throw httpError(409, `I'm already swapping in a new version, ${addr}.`);
    if (this.#lockFresh()) throw httpError(409, `An update is still finishing. Try again in a minute, ${addr}.`);
    if (!existsSync(this.updaterScript)) throw httpError(500, `The updater (scripts/apply-update.ps1) is missing, so I can't swap versions, ${addr}.`);
  }

  #lockFresh() {
    try {
      return Date.now() - statSync(this.paths.lock).mtimeMs < LOCK_FRESH_MS;
    } catch {
      return false;
    }
  }

  async #swap(job, { source, version, prompt, kind, keep = null }) {
    this.#applying = true;
    try {
      this.#say(job, 'applying', { version });
      await this.#waitIdle(job.chatId);
      const backup = this.#backupCurrent({ before: version, keep });
      job.backup = backup.name;
      const at = this.now();
      const plan = {
        id: job.id,
        kind,
        source,
        target: this.appDir,
        backup: backup.app,
        node: this.nodePath,
        startArgs: this.startArgs,
        port: this.#port(),
        corePid: this.pid,
        version,
        from: this.version,
        prompt,
        dataDir: this.dataDir,
        last: this.paths.last,
        log: this.paths.log,
        lock: this.paths.lock,
        at: at.toISOString(),
        atMs: at.getTime(),
      };
      writeJsonFile(this.paths.plan, plan);
      await this.#startUpdater();
      this.#say(job, 'restarting', { version, port: plan.port });
      this.log(`improve: ${kind} to v${version} handed to the updater; shutting down`);
      this.#scheduleShutdown();
      return { ...job };
    } catch (e) {
      this.#applying = false;
      this.#fail(job, e);
      throw httpError(e.status || 500, job.reason);
    }
  }

  // Other replies and scheduled runs get up to idleWaitMs to finish before the restart.
  async #waitIdle(chatId) {
    const end = Date.now() + this.idleWaitMs;
    for (;;) {
      let busy = false;
      try { busy = Boolean(this.busy(chatId)); } catch { busy = false; }
      if (!busy) return true;
      if (Date.now() >= end) {
        this.log('improve: other work is still running after the wait; restarting anyway');
        return false;
      }
      await sleep(Math.min(1000, Math.max(10, end - Date.now())));
    }
  }

  #backupCurrent({ before, keep }) {
    const at = this.now();
    const base = `${this.version}-${stampOf(at)}`;
    let name = base;
    for (let n = 2; existsSync(join(this.paths.backups, name)); n += 1) name = `${base}-${n}`;
    const app = join(this.paths.backups, name, 'app');
    copyApp(this.appDir, app);
    writeJsonFile(join(this.paths.backups, name, 'meta.json'), { version: this.version, at: at.toISOString(), before });
    this.#pruneBackups([name, keep]);
    return { name, app };
  }

  #pruneBackups(keep) {
    this.backups().slice(KEEP_BACKUPS).forEach((b) => {
      if (keep.includes(b.name)) return;
      try { removeTree(join(this.paths.backups, b.name)); } catch (e) { this.log(`improve: backup prune: ${e.message}`); }
    });
  }

  // powershell.exe started detached (no console) exits at once without running anything,
  // and a non-detached child dies with this core (libuv's kill-on-close job). So a detached
  // node launcher (no console needed) starts the updater as its own, windowless child and
  // waits for it; the core the updater starts breaks away from the launcher's job silently.
  async #startUpdater() {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', this.updaterScript, '-Plan', this.paths.plan];
    const child = this.spawnFn(this.nodePath, ['-e', UPDATER_LAUNCHER, 'powershell.exe', ...args], { cwd: this.dir, detached: true, stdio: 'ignore', windowsHide: true });
    await new Promise((ok, bad) => {
      if (typeof child?.once !== 'function') {
        ok();
        return;
      }
      const timer = setTimeout(ok, 5000);
      child.once('spawn', () => { clearTimeout(timer); ok(); });
      child.once('error', (e) => { clearTimeout(timer); bad(new Error(`Couldn't start the updater: ${e.message}`)); });
    });
    child?.unref?.();
  }

  #scheduleShutdown() {
    setTimeout(() => {
      Promise.resolve()
        .then(() => this.shutdown?.())
        .catch((e) => this.log(`improve: shutdown failed: ${e.message}`));
    }, this.restartDelayMs);
  }

  // --- jobs on disk ---------------------------------------------------------

  #addr() {
    const a = typeof this.address === 'function' ? this.address() : this.address;
    return String(a || 'sir');
  }

  #port() {
    return Number(typeof this.port === 'function' ? this.port() : this.port) || 0;
  }

  #iso() {
    return this.now().toISOString();
  }

  #jobDir(id) {
    return join(this.paths.jobsDir, id);
  }

  #stagingApp(id) {
    return join(this.#jobDir(id), 'app');
  }

  #get(id) {
    const key = String(id ?? '');
    return JOB_ID.test(key) ? this.#jobs.find((j) => j.id === key) || null : null;
  }

  #newJob({ kind, prompt, chatId = null, review = false, version = null }) {
    const at = this.now();
    let id;
    do { id = `${stampOf(at)}-${randomBytes(3).toString('hex')}`; } while (this.#jobs.some((j) => j.id === id) || existsSync(this.#jobDir(id)));
    const job = {
      id,
      kind,
      prompt,
      chatId,
      review: Boolean(review),
      status: 'new',
      from: this.version,
      version,
      createdAt: at.toISOString(),
      updatedAt: at.toISOString(),
      files: [],
      testsChanged: [],
      tests: null,
      reason: null,
      backup: null,
    };
    this.#jobs.unshift(job);
    this.#save();
    return job;
  }

  // Moves a job to the phase's status, saves, and tells the chat and every window.
  #say(job, phase, extra = {}) {
    job.status = PHASE_STATUS[phase] || job.status;
    job.updatedAt = this.#iso();
    this.#save();
    const ev = { type: 'improve', id: job.id, phase, ...extra };
    for (const send of [this.#emitters.get(job.id), this.broadcast]) {
      try {
        send?.(ev);
      } catch (e) {
        this.log(`improve event: ${e.message}`);
      }
    }
  }

  #fail(job, error) {
    const reason = error?.name === 'AbortError' ? `Stopped, ${this.#addr()}.` : String(error?.message || error || 'Something went wrong.');
    job.reason = reason;
    this.#say(job, 'failed', { reason });
    this.log(`improve ${job.id} failed: ${reason}`);
    this.#pruneDirs();
  }

  #load() {
    const saved = readJsonLoose(this.paths.jobs, null);
    const seen = new Set();
    this.#jobs = (Array.isArray(saved?.jobs) ? saved.jobs : [])
      .filter((j) => {
        if (!j || typeof j !== 'object' || !JOB_ID.test(String(j.id))) return false;
        const id = String(j.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .map((j) => ({
        ...j,
        id: String(j.id),
        kind: j.kind === 'rollback' ? 'rollback' : 'upgrade',
        status: typeof j.status === 'string' && j.status ? j.status : 'failed',
        review: Boolean(j.review),
        files: Array.isArray(j.files) ? j.files : [],
        testsChanged: Array.isArray(j.testsChanged) ? j.testsChanged : [],
      }));
  }

  #save() {
    try {
      const keep = this.#jobs.slice(0, KEEP_JOBS);
      if (this.#current && !keep.includes(this.#current)) keep.push(this.#current);
      this.#jobs = keep;
      writeJsonFile(this.paths.jobs, { jobs: keep });
    } catch (e) {
      this.log(`improve: couldn't save the job list: ${e.message}`);
    }
  }

  // At start: jobs cut off by a restart are failed, review jobs made for another version
  // are stale, swaps are matched with the updater's report, old files are cleared.
  #recover() {
    let dirty = false;
    for (const job of this.#jobs) {
      if (BUILDING.has(job.status)) {
        Object.assign(job, { status: 'failed', reason: 'Ultron restarted before this upgrade finished.' });
        dirty = true;
      } else if (job.status === 'ready' && job.from !== this.version) {
        Object.assign(job, { status: 'failed', reason: `It was made for v${job.from}; Ultron is v${this.version} now.` });
        dirty = true;
      }
    }
    if (dirty) this.#save();
    this.#sync();
    this.#pruneDirs();
    try {
      for (const name of readdirSync(this.dir)) {
        if (/^baseline-.+\.json$/.test(name) && name !== `baseline-${this.version}.json`) rmSync(join(this.dir, name), { force: true });
      }
      removeTree(this.paths.baselineDir); // left over from a run cut short
    } catch { /* no improve folder yet */ }
  }

  // Matches swaps handed to the updater with its report in last.json.
  #sync() {
    const last = this.lastResult();
    let dirty = false;
    for (const job of this.#jobs) {
      if (!IN_FLIGHT.has(job.status)) continue;
      if (last?.id === job.id && ['applied', 'rolled-back', 'failed'].includes(last.status)) {
        Object.assign(job, { status: last.status, reason: last.reason || null, updatedAt: last.at || this.#iso() });
        dirty = true;
      } else {
        const updated = Date.parse(job.updatedAt);
        if (!Number.isFinite(updated) || this.now().getTime() - updated > NO_REPORT_MS) {
          Object.assign(job, { status: 'failed', reason: 'The updater never reported back.' });
          dirty = true;
        }
      }
    }
    if (dirty) {
      this.#save();
      this.#pruneDirs();
    }
  }

  // Staging copies are kept while they may still be applied or looked at (the newest few
  // failed ones); the diff stays with the job.
  #pruneDirs() {
    let names;
    try {
      names = readdirSync(this.paths.jobsDir);
    } catch {
      return;
    }
    const failed = new Set(this.#jobs.filter((j) => j.status === 'failed').slice(0, KEEP_FAILED_COPIES).map((j) => j.id));
    for (const name of names) {
      const job = this.#get(name);
      const active = job && (job === this.#current || BUILDING.has(job.status) || IN_FLIGHT.has(job.status) || job.status === 'ready');
      try {
        if (!job) removeTree(join(this.paths.jobsDir, name));
        else if (!active && !failed.has(job.id)) removeTree(this.#stagingApp(job.id));
      } catch (e) {
        this.log(`improve: cleanup ${name}: ${e.message}`);
      }
    }
  }
}
