// The picture gallery's small data layer: the saved pictures in the images folder
// (paths.images) plus a tiny index next to them (pictures.json) that remembers the
// prompt, source and size of each one. Every helper is safe to call with bad input
// and never throws into the picture tools.
import { readFileSync, readdirSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { writeJson } from './store.js';

export const PICTURES_INDEX = 'pictures.json';
const IMAGE_NAME = /\.(?:jpe?g|png|webp|gif)$/i;
const SOURCES = new Set(['generated', 'search', 'file']);
const MAX_ITEMS = 200; // newest UNSTARRED metadata entries kept; starred entries are never trimmed
const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 60;
const MAX_NAME = 200;

// A plain image file name inside the folder: no folders, no "..", no hidden files,
// no NUL, and an extension the browser shows as a picture.
function isPlainImageName(name) {
  if (typeof name !== 'string') return false;
  if (!name || name.length > MAX_NAME) return false;
  if (name !== basename(name)) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('\0') || name.includes('..')) return false;
  if (name.startsWith('.') || name === PICTURES_INDEX) return false;
  return IMAGE_NAME.test(name);
}

const toNumber = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
};

function cleanMeta(v) {
  const m = v && typeof v === 'object' ? v : {};
  return {
    prompt: typeof m.prompt === 'string' ? m.prompt.trim().slice(0, 500) : '',
    source: SOURCES.has(m.source) ? m.source : 'file',
    width: toNumber(m.width),
    height: toNumber(m.height),
    bytes: toNumber(m.bytes),
    createdAt: toNumber(m.createdAt) || 0,
    favorite: m.favorite === true,
  };
}

// Read the index; a missing, corrupt or oddly shaped file is treated as empty.
function readIndex(dir) {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, PICTURES_INDEX), 'utf8'));
    const items = parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object' ? parsed.items : null;
    if (!items) return {};
    const out = {};
    for (const [file, meta] of Object.entries(items)) {
      if (isPlainImageName(file)) out[file] = cleanMeta(meta);
    }
    return out;
  } catch {
    return {};
  }
}

function writeIndex(dir, items) {
  try {
    // Atomic write (temp file then rename), so a crash never leaves a half-written index.
    writeJson(join(dir, PICTURES_INDEX), { version: 1, items });
    return true;
  } catch {
    return false;
  }
}

// Keep every starred entry and only the newest MAX_ITEMS unstarred entries, then save.
// A star on an old picture is never lost to the trim.
function saveIndex(dir, items) {
  const loose = Object.keys(items).filter((k) => items[k]?.favorite !== true);
  if (loose.length > MAX_ITEMS) {
    loose.sort((a, b) => (items[b].createdAt - items[a].createdAt) || (a < b ? 1 : -1));
    for (const old of loose.slice(MAX_ITEMS)) delete items[old];
  }
  return writeIndex(dir, items);
}

// Remember what a saved picture is. Best effort: a failure here never breaks the
// tool that saved the picture, so the return value only says "recorded or not".
// A star (favorite) already set on the picture is kept unless entry says otherwise.
export function notePicture(dir, entry) {
  try {
    if (!dir || typeof dir !== 'string' || !entry || typeof entry !== 'object') return false;
    const file = String(entry.file ?? entry.fileName ?? '');
    if (!isPlainImageName(file)) return false;
    const items = readIndex(dir);
    const keepFavorite = typeof entry.favorite === 'boolean' ? entry.favorite : items[file]?.favorite === true;
    items[file] = cleanMeta({ ...entry, favorite: keepFavorite, createdAt: toNumber(entry.createdAt) || Date.now() });
    return saveIndex(dir, items);
  } catch {
    return false;
  }
}

// All gallery pictures, newest first. Real files win: every image in the folder is
// listed, with or without an index entry.
function allPictures(dir) {
  try {
    if (!dir || typeof dir !== 'string') return [];
    const meta = readIndex(dir);
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    const out = [];
    for (const file of names) {
      if (!isPlainImageName(file)) continue;
      let st;
      try {
        st = lstatSync(join(dir, file));
      } catch {
        continue;
      }
      if (!st.isFile()) continue; // folders and links are not gallery pictures
      const m = meta[file];
      out.push({
        file,
        prompt: m?.prompt || '',
        source: m?.source || 'file',
        width: m?.width ?? null,
        height: m?.height ?? null,
        bytes: m?.bytes ?? st.size,
        createdAt: m?.createdAt || Math.round(st.mtimeMs),
        favorite: m?.favorite === true,
      });
    }
    out.sort((a, b) => (b.createdAt - a.createdAt) || (a.file < b.file ? 1 : -1));
    return out;
  } catch {
    return [];
  }
}

// The words and filters shared by the gallery helpers: every word of q must be in
// the prompt, file name or source (the "Photo" label counts too), and favorite: true keeps stars.
function filterPictures(list, { q = '', favorite = false } = {}) {
  const text = typeof q === 'string' ? q.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 100) : '';
  const terms = text ? text.split(' ') : [];
  const starsOnly = favorite === true || favorite === '1' || favorite === 'true';
  if (!terms.length && !starsOnly) return list;
  return list.filter((p) => {
    if (starsOnly && p.favorite !== true) return false;
    if (!terms.length) return true;
    const hay = `${p.prompt}\n${p.file}\n${p.source}${p.source === 'search' ? '\nphoto' : ''}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

function limitOf(limit) {
  const blank = limit === '' || (typeof limit === 'string' && limit.trim() === '');
  const raw = limit === undefined || limit === null || blank ? DEFAULT_LIMIT : Number(limit);
  return Number.isFinite(raw) ? Math.min(MAX_LIMIT, Math.max(0, Math.floor(raw))) : DEFAULT_LIMIT;
}

// The saved pictures, newest first, at most `limit` of them (default 24, max 60).
// q: words to look for; favorite: true for starred pictures only.
export function listPictures(dir, { limit = DEFAULT_LIMIT, ...filters } = {}) {
  const cap = limitOf(limit);
  if (cap === 0) return [];
  return filterPictures(allPictures(dir), filters).slice(0, cap);
}

// How many gallery pictures match the same filters, so the window can say "24 of 57".
export function countPictures(dir, options = {}) {
  return filterPictures(allPictures(dir), options).length;
}

// Both numbers the gallery needs (the page and the full match count) from one read of the folder.
export function galleryPictures(dir, { limit = DEFAULT_LIMIT, ...filters } = {}) {
  const cap = limitOf(limit);
  const list = filterPictures(allPictures(dir), filters);
  return { pictures: cap === 0 ? [] : list.slice(0, cap), total: list.length };
}

// Put a star on a saved picture or take it off. Returns false for a missing or
// unsafe name. Keeps the picture's other details; an unlisted file gets an entry.
export function setFavorite(dir, name, favorite) {
  try {
    if (typeof favorite !== 'boolean') return false;
    const full = findPicture(dir, name);
    if (!full) return false;
    const st = lstatSync(full);
    const items = readIndex(dir);
    // Key the entry by the file's real name, whatever case was typed.
    const key = basename(realpathSync(full));
    for (const k of Object.keys(items)) if (k.toLowerCase() === key.toLowerCase() && k !== key) delete items[k];
    const old = items[key] || cleanMeta({ source: 'file', bytes: st.size, createdAt: Math.round(st.mtimeMs) });
    items[key] = cleanMeta({ ...old, favorite });
    return saveIndex(dir, items);
  } catch {
    return false;
  }
}

// The full path of one safe, existing picture inside the folder, or null. Links
// that point outside the folder and any path trick are refused.
export function findPicture(dir, name) {
  try {
    if (!dir || typeof dir !== 'string' || !isPlainImageName(name)) return null;
    const root = resolve(dir);
    const target = resolve(root, name);
    if (dirname(target) !== root) return null;
    let realRoot;
    let real;
    try {
      realRoot = realpathSync(root);
      real = realpathSync(target);
    } catch {
      return null;
    }
    if (dirname(real) !== realRoot) return null; // a link that leaves the folder
    const st = lstatSync(target);
    if (!st.isFile()) return null;
    return target;
  } catch {
    return null;
  }
}

// Delete one picture and its index entry. True when a file was removed.
export function removePicture(dir, name) {
  try {
    if (!isPlainImageName(name)) return false;
    const full = findPicture(dir, name);
    if (!full) return false;
    const key = basename(realpathSync(full));
    rmSync(full);
    const items = readIndex(dir);
    let changed = false;
    for (const k of Object.keys(items)) {
      if (k.toLowerCase() === key.toLowerCase()) {
        delete items[k];
        changed = true;
      }
    }
    if (changed) writeIndex(dir, items);
    return true;
  } catch {
    return false;
  }
}
