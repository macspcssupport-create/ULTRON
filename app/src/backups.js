// Ultron's time machine: before its edit tools touch a file, the file is copied
// aside (once per reply). Undo puts every file back as it was before that reply
// and removes files the reply created.
import { existsSync, mkdirSync, copyFileSync, statSync, lstatSync, rmSync, readdirSync } from 'node:fs';
import { join, resolve, dirname, sep } from 'node:path';
import { readJson, writeJson } from './store.js';

const SAFE_ID = /^[\w-]{1,80}$/;
const EDIT_TOOLS = { write: 'file_path', edit: 'file_path', notebookedit: 'notebook_path', multiedit: 'file_path' };

function cleanEntry(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (typeof e.path !== 'string' || !e.path) return null;
  return {
    path: e.path,
    existed: Boolean(e.existed),
    ...(e.skipped ? { skipped: true } : {}),
    ...(e.done ? { done: true } : {}),
    ...(typeof e.backup === 'string' && e.backup ? { backup: e.backup } : {}),
  };
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

export class Backups {
  constructor(dir, { maxBytes = 100 * 1024 * 1024 } = {}) {
    this.dir = dir;
    this.maxBytes = maxBytes;
  }

  #manifestFile(replyId) {
    if (!SAFE_ID.test(String(replyId))) throw new Error('Bad reply id');
    return join(this.dir, replyId, 'manifest.json');
  }

  #manifest(replyId) {
    const raw = readJson(this.#manifestFile(replyId), null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { entries: [], undone: false };
    const entries = Array.isArray(raw.entries) ? raw.entries.map(cleanEntry).filter(Boolean) : [];
    return { entries, undone: Boolean(raw.undone) };
  }

  list(replyId) {
    if (!SAFE_ID.test(String(replyId))) return [];
    return this.#manifest(replyId).entries;
  }

  before(replyId, filePath) {
    if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('Bad file path');
    const file = resolve(filePath);
    const m = this.#manifest(replyId);
    if (m.entries.some((e) => samePath(e.path, file))) return; // keep the state from before the reply
    let exists = false;
    let info = null;
    try {
      info = statSync(file);
      exists = true;
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
    }
    const entry = { path: file, existed: exists };
    if (exists) {
      if (info.isDirectory() || info.size > this.maxBytes) entry.skipped = true;
      else {
        const dir = join(this.dir, replyId, 'files');
        mkdirSync(dir, { recursive: true });
        entry.backup = join(dir, `${m.entries.length}`);
        try {
          copyFileSync(file, entry.backup);
        } catch (e) {
          try {
            rmSync(entry.backup, { force: true });
          } catch {
            // The original copy error is the useful one.
          }
          throw e;
        }
      }
    }
    m.entries.push(entry);
    writeJson(this.#manifestFile(replyId), m);
  }

  undo(replyId) {
    const out = { restored: [], removed: [], skipped: [], alreadyUndone: false };
    if (!SAFE_ID.test(String(replyId)) || !existsSync(this.#manifestFile(replyId))) return out;
    const m = this.#manifest(replyId);
    if (m.undone) return { ...out, alreadyUndone: true };
    const filesRoot = resolve(this.dir, replyId, 'files');
    const usableBackup = (e) => {
      if (typeof e.backup !== 'string' || !e.backup) return false;
      const full = resolve(e.backup);
      return (full === filesRoot || full.startsWith(filesRoot + sep)) && existsSync(full);
    };
    let retry = false; // an entry failed for a passing reason: locked file, backup not readable yet
    for (const e of [...m.entries].reverse()) {
      if (e.done) continue; // restored or removed by an earlier partial undo
      if (e.skipped) {
        // No backup was kept (folder or too big): report it, but there is nothing to retry.
        out.skipped.push(e.path);
      } else if (e.existed) {
        if (!usableBackup(e)) {
          out.skipped.push(e.path); // the backup itself is gone: permanent, do not keep retrying
          continue;
        }
        try {
          mkdirSync(dirname(e.path), { recursive: true });
          copyFileSync(e.backup, e.path);
          out.restored.push(e.path);
          e.done = true;
        } catch {
          out.skipped.push(e.path);
          retry = true;
        }
      } else {
        try {
          if (!existsSync(e.path)) {
            e.done = true;
            continue;
          }
          if (lstatSync(e.path).isDirectory()) {
            out.skipped.push(e.path); // a folder sits where the new file was: permanent
            continue;
          }
          rmSync(e.path, { force: true });
          out.removed.push(e.path);
          e.done = true;
        } catch {
          out.skipped.push(e.path);
          retry = true;
        }
      }
    }
    out.restored.reverse();
    out.removed.reverse();
    // A partial undo keeps the door open: later undo calls retry only the entries that did
    // not finish, and never touch files that were already put back.
    m.undone = !retry;
    writeJson(this.#manifestFile(replyId), m);
    if (retry) out.partial = true;
    return out;
  }

  prune(days = 14) {
    if (!existsSync(this.dir)) return 0;
    const cutoff = Date.now() - Number(days) * 86400000;
    if (!Number.isFinite(cutoff)) return 0;
    let n = 0;
    let names = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      const p = join(this.dir, name);
      try {
        if (statSync(p).mtimeMs < cutoff) {
          rmSync(p, { recursive: true, force: true });
          n += 1;
        }
      } catch {
        // The entry vanished or cannot be read: leave it alone.
      }
    }
    return n;
  }
}

export function makeBackupHook({ backups, replyId }) {
  return async (input) => {
    const key = EDIT_TOOLS[String(input?.tool_name || '').toLowerCase()];
    const p = key && input?.tool_input && input.tool_input[key];
    if (typeof p === 'string' && p.trim()) backups.before(replyId, resolve(input.cwd || '', p));
    return {};
  };
}
