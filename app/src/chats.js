// Conversations: one JSON file per chat plus a small index for the sidebar.
// A chat can be pinned (it stays at the top of the list) and renamed; neither
// change touches updatedAt, so pinning or renaming never reorders recent chats.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { writeJson } from './store.js';

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_CHAT_CACHE = 32; // parsed chats kept in memory; enough for the open chat and recent ones
export const TITLE_MAX = 80; // longest chat name sir can set with rename()

// Older chats store their type (upgrade, scheduled task, watcher, continued reply)
// as a hidden prefix or suffix on the title. User text must never pass for one of
// those markers, so titleFrom() and cleanTitle() remove them from what the user writes.
function stripSystemMarkers(s) {
  return String(s)
    .replace(/^(?:(?:Upgrade:\s*)|(?:(?:Scheduled|Watcher)\s*·\s*))+/i, '')
    .replace(/(?:\s*·\s*continued)+$/i, '')
    .trim();
}

// system: true is for titles the app itself makes for upgrades, tasks and watchers;
// their hidden prefix must stay. User text (the default) can never create one.
export function titleFrom(text, { system = false } = {}) {
  const first = String(text || '').trim().split(/\r?\n/)[0].replace(/\s+/g, ' ').trim();
  const clean = system ? first : stripSystemMarkers(first);
  if (!clean) return 'New chat';
  return clean.length > 60 ? `${clean.slice(0, 59)}…` : clean;
}

// The sidebar entry for a chat. `pinned` is always a boolean, also for old chats.
function entryOf(chat) {
  return {
    id: chat.id,
    title: chat.title,
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    sessionId: chat.sessionId ?? null,
    pinned: chat.pinned === true,
  };
}

// Pinned chats first, then the most recently updated chat first. Array#sort is
// stable, so two chats with the same time keep their order.
function sortEntries(entries) {
  return entries.sort((a, b) => (Number(b.pinned === true) - Number(a.pinned === true)) || (b.updatedAt - a.updatedAt));
}

// A new title for rename(): one line, no double spaces, 1..80 characters, and no
// system markers that would make a normal chat look like an upgrade or a task.
// Throws an Error with a clear message when the title is not usable.
export function cleanTitle(title) {
  if (typeof title !== 'string') throw new Error('Chat title must be text.');
  const clean = stripSystemMarkers(title.replace(/\s+/g, ' ').trim());
  if (!clean) throw new Error('Chat title cannot be empty.');
  if (clean.length > TITLE_MAX) throw new Error(`Chat title must be ${TITLE_MAX} characters or fewer.`);
  return clean;
}

export class ChatStore {
  constructor(dir) {
    this.dir = dir;
    this.indexFile = join(dir, 'index.json');
    this._indexCache = null; // { sig, entries }
    this._chatCache = new Map(); // file -> { sig, chat }, least recently used first
  }

  #file(id) {
    return ID_RE.test(String(id)) ? join(this.dir, `${id}.json`) : null;
  }

  // A file's identity: a write or replace changes at least one of these. Nanosecond
  // timestamps keep two quick edits with the same size distinct.
  #sig(file) {
    try {
      const st = statSync(file, { bigint: true });
      return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    } catch {
      return null;
    }
  }

  #indexSig() {
    return `${this.#sig(this.dir) || ''}|${this.#sig(this.indexFile) || ''}`;
  }

  #cacheChat(file, sig, chat) {
    this._chatCache.delete(file);
    this._chatCache.set(file, { sig, chat });
    while (this._chatCache.size > MAX_CHAT_CACHE) {
      this._chatCache.delete(this._chatCache.keys().next().value);
    }
  }

  #loadChat(file) {
    const sig = this.#sig(file);
    if (!sig) {
      this._chatCache.delete(file);
      return null;
    }
    const hit = this._chatCache.get(file);
    if (hit && hit.sig === sig) {
      this._chatCache.delete(file); // mark it as newest again
      this._chatCache.set(file, hit);
      return hit;
    }
    try {
      const chat = JSON.parse(readFileSync(file, 'utf8'));
      const fileId = String(file).split(/[\\/]/).pop().replace(/\.json$/i, '');
      // A chat is a plain object with its own id, title, times and a list of messages;
      // anything else is a damaged file and is never listed or returned.
      if (!chat || typeof chat !== 'object' || Array.isArray(chat) || !Array.isArray(chat.messages)
        || chat.id !== fileId || !ID_RE.test(String(chat.id)) || typeof chat.title !== 'string'
        || !Number.isFinite(chat.createdAt) || !Number.isFinite(chat.updatedAt)) {
        this._chatCache.delete(file);
        return null;
      }
      const entry = { sig, chat };
      this.#cacheChat(file, sig, chat);
      return entry;
    } catch {
      this._chatCache.delete(file);
      return null;
    }
  }

  // The chat files are the truth. If the list is damaged or misses a chat that is on disk,
  // build the list again from the chat files instead of showing an empty sidebar.
  #index() {
    const before = this.#indexSig();
    if (this._indexCache && this._indexCache.sig === before) return this._indexCache.entries;
    let parsed = null;
    try {
      parsed = JSON.parse(readFileSync(this.indexFile, 'utf8'));
    } catch {
      parsed = null;
    }
    if (Array.isArray(parsed) && parsed.every((c) => c && ID_RE.test(String(c.id)) && typeof c.title === 'string' && typeof c.updatedAt === 'number' && Number.isFinite(c.updatedAt))) {
      // Older index files have no pinned field: that just means "not pinned". An entry
      // whose chat file is gone is a ghost: the index is rebuilt from the files below.
      const present = parsed.filter((c) => this.#sig(join(this.dir, `${c.id}.json`)) !== null);
      const ghost = present.length !== parsed.length;
      const entries = present.map((c) => ({ ...c, pinned: c.pinned === true }));
      let names = [];
      try {
        names = readdirSync(this.dir);
      } catch {
        this._indexCache = { sig: before, entries };
        return entries;
      }
      const known = new Set(entries.map((c) => c.id));
      let missing = false;
      for (const name of names) {
        if (!name.endsWith('.json') || name === 'index.json') continue;
        const id = name.slice(0, -5);
        if (ID_RE.test(id) && !known.has(id)) {
          missing = true;
          break;
        }
      }
      if (!missing && !ghost) {
        this._indexCache = { sig: before, entries };
        return entries;
      }
    }
    const rebuilt = sortEntries(this.#scan());
    writeJson(this.indexFile, rebuilt);
    this._indexCache = { sig: this.#indexSig(), entries: rebuilt };
    return rebuilt;
  }

  #scan() {
    let names = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const out = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name === 'index.json') continue;
      const id = name.slice(0, -5);
      if (!ID_RE.test(id)) continue;
      const chat = this.#loadChat(join(this.dir, name))?.chat;
      if (!chat || typeof chat !== 'object') continue;
      out.push(entryOf(chat));
    }
    return out;
  }

  list() {
    // Detached copies: a caller can sort or change an entry without touching the cache.
    // Pinned chats come first, then the most recently updated chat first.
    return sortEntries(this.#index().map((c) => ({ ...c, pinned: c.pinned === true })));
  }

  get(id) {
    const f = this.#file(id);
    if (!f) return null;
    const entry = this.#loadChat(f);
    // A detached copy, like a fresh read: unsaved changes in one caller never leak to another.
    return entry ? structuredClone(entry.chat) : null;
  }

  create(firstMessage, options = {}) {
    const now = Date.now();
    const chat = { id: randomUUID(), title: titleFrom(firstMessage, options), pinned: false, sessionId: null, createdAt: now, updatedAt: now, messages: [] };
    this.save(chat, now);
    return chat;
  }

  // Write one chat and its index entry. updatedAt is whatever the chat already has.
  #put(chat) {
    const index = this.#index().filter((c) => c.id !== chat.id); // read before writing, so the cached list stays warm
    const f = this.#file(chat.id);
    writeJson(f, chat);
    const sig = this.#sig(f);
    if (sig) this.#cacheChat(f, sig, structuredClone(chat));
    else this._chatCache.delete(f);
    const entry = entryOf(chat);
    index.push(entry);
    writeJson(this.indexFile, index);
    this._indexCache = { sig: this.#indexSig(), entries: index };
    return { ...entry };
  }

  save(chat, now = Date.now()) {
    chat.updatedAt = now;
    this.#put(chat);
  }

  // Pin or unpin a chat. Returns the updated sidebar entry, or null when the chat
  // does not exist. updatedAt does not change, so the chat keeps its place in the
  // recent list (pinned chats move to the top).
  setPinned(id, pinned) {
    const chat = this.get(id);
    if (!chat) return null;
    chat.pinned = Boolean(pinned);
    return this.#put(chat);
  }

  // Change a chat's name. Returns the updated sidebar entry, or null when the chat
  // does not exist. Throws an Error when the title is not text, is empty, or is
  // longer than TITLE_MAX (80) characters. updatedAt does not change.
  rename(id, title) {
    const clean = cleanTitle(title);
    const chat = this.get(id);
    if (!chat) return null;
    // System chats keep their hidden prefix (Upgrade, Scheduled, Watcher): the app
    // uses it for the upgrade panel, row badges and the undo guard.
    const prefix = /^(?:Upgrade: |(?:Scheduled|Watcher) · )/.exec(chat.title || '')?.[0] || '';
    chat.title = prefix + clean;
    return this.#put(chat);
  }

  delete(id) {
    const f = this.#file(id);
    if (!f) return false;
    const entries = this.#index();
    const existed = this.#sig(f) !== null;
    rmSync(f, { force: true });
    this._chatCache.delete(f);
    const index = entries.filter((c) => c.id !== id);
    writeJson(this.indexFile, index);
    this._indexCache = { sig: this.#indexSig(), entries: index };
    return existed;
  }
}
