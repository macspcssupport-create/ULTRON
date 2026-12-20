// Make or find a picture without any API key.
//  - generateImage: asks Pollinations' free image service for a new picture.
//  - findImage: searches Bing Images (then Wikimedia Commons) for a real photo.
// Both save one validated image file on disk and return its path and details.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { notePicture } from './pictures.js';

export const IMAGE_SIZES = {
  landscape: { width: 1024, height: 768 },
  square: { width: 1024, height: 1024 },
  portrait: { width: 768, height: 1024 },
};

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PROMPT = 500;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const UA = { 'User-Agent': BROWSER_UA };

// Describe the picture in words, without empty space or wrapping quotes.
export function cleanImagePrompt(prompt) {
  let s = String(prompt ?? '').trim().replace(/\s+/g, ' ');
  s = s.replace(/^["'`“”‘’]+/, '').replace(/["'`“”‘’]+$/, '').trim();
  if (!s) throw new Error('Describe the picture you want in a few words.');
  const chars = Array.from(s); // code points, so an emoji is never cut in half
  return chars.length > MAX_PROMPT ? chars.slice(0, MAX_PROMPT).join('').trim() : s;
}

// The picture kind and file extension from the first bytes (never trust the file name).
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 6) return null;
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return { mime: 'image/png', ext: 'png' };
  const head6 = buf.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return { mime: 'image/gif', ext: 'gif' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

// Pixel size when the header carries it. Null when the image is too short or odd.
function imageSize(buf, mime) {
  try {
    if (mime === 'image/png' && buf.length >= 24) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mime === 'image/gif' && buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (mime === 'image/jpeg') {
      let i = 2;
      while (i + 3 < buf.length) {
        if (buf[i] !== 0xff) { i += 1; continue; }
        const marker = buf[i + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { i += 2; continue; }
        if (marker === 0xda || marker === 0xd9) break;
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
          || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
        if (isSof && i + 9 <= buf.length) {
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
    if (mime === 'image/webp' && buf.length >= 30) {
      const kind = buf.subarray(12, 16).toString('ascii');
      if (kind === 'VP8X') {
        return {
          width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
          height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16)),
        };
      }
      if (kind === 'VP8 ' && buf.length >= 30) {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (kind === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
  } catch {
    // a strange header only means no size; the bytes are still a valid picture
  }
  return null;
}

function decodeEntities(s) {
  // A bad numeric entity (out of range or a lone surrogate) is dropped, never thrown:
  // one odd link must not hide the other picture links on the page.
  const fromCode = (n) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '');
  return String(s)
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => fromCode(Number(n)));
}

function decodeEscapes(s) {
  return String(s)
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"');
}

// Image links inside Bing's image results page (both HTML-escaped JSON and plain JSON).
export function parseImageSearchHtml(html) {
  const text = String(html ?? '');
  const found = [];
  const seen = new Set();
  const add = (raw) => {
    let u = decodeEscapes(decodeEntities(String(raw ?? '').trim()));
    u = u.replace(/^["'\s]+|["'\s]+$/g, '');
    if (!u || !/^https?:\/\//i.test(u)) return;
    try {
      const parsed = new URL(u);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
    } catch {
      return;
    }
    if (!seen.has(u)) {
      seen.add(u);
      found.push(u);
    }
  };
  const patterns = [
    /murl(?:&quot;|\\?")\s*:\s*(?:&quot;|\\?")(.*?)(?:&quot;|\\?")/gi,
    /"murl"\s*:\s*"(.*?)"/gi,
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) add(m[1]);
  }
  return found;
}

// Only a public http(s) image link: no local files, loopback or private networks.
function safeHttpUrl(raw) {
  let u;
  try {
    u = new URL(String(raw ?? ''));
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return null;
  // Picture links never need a literal IP address: rejecting IPv6 literals (including
  // IPv4-mapped forms like ::ffff:127.0.0.1) and loopback/local names keeps downloads public.
  if (host.includes(':')) return null;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '0.0.0.0') return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && !isPublicAddress(host)) return null;
  return u;
}

// True only for a public IP address: not loopback, private, link-local, multicast or docs.
function isPublicAddress(raw) {
  const ip = String(raw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  if (!ip) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const p = ip.split('.').map(Number);
    if (p.some((n) => n > 255)) return false;
    const [a, b, c] = p;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (!ip.includes(':')) return false;
  if (ip === '::' || ip === '::1') return false;
  const dotted = ip.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted && ip.startsWith('::')) return isPublicAddress(dotted[1]);
  const hexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1], 16);
    const lo = parseInt(hexMapped[2], 16);
    return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (/^f[cd]/.test(ip)) return false;
  if (/^fe[89ab]/.test(ip)) return false;
  if (/^ff/.test(ip)) return false;
  if (ip.startsWith('2001:db8:') || ip === '2001:db8::') return false;
  if (ip.startsWith('64:ff9b:')) return false;
  return true;
}

// A public name can still point at this PC or the local network (for example
// 127.0.0.1.nip.io). Resolve each hop and refuse any non-public address.
async function assertPublicHost(u, lookupFn) {
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return;
  if (typeof lookupFn !== 'function') return;
  let found;
  try {
    found = await lookupFn(host, { all: true, verbatim: true });
  } catch {
    throw new Error('Could not find the picture host.');
  }
  const list = Array.isArray(found) ? found : [found];
  if (!list.length) throw new Error('Could not find the picture host.');
  for (const item of list) {
    const addr = typeof item === 'string' ? item : item?.address;
    if (!isPublicAddress(addr)) throw new Error('The picture link points to a private address.');
  }
}

function timedSignal(parent, ms) {
  const ctrl = new AbortController();
  const state = { timedOut: false, label: ms >= 1000 ? `${Math.round(ms / 1000)}s` : `${ms}ms` };
  const onAbort = () => ctrl.abort(parent?.reason ?? new Error('Stopped.'));
  if (parent?.aborted) onAbort();
  else parent?.addEventListener?.('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    state.timedOut = true;
    ctrl.abort(new Error(`Timed out after ${state.label}`));
  }, Math.max(1, ms));
  return {
    signal: ctrl.signal,
    state,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener?.('abort', onAbort);
    },
  };
}

function errorLine(e, t, parent) {
  if (parent?.aborted || t?.signal?.aborted && !t.state.timedOut && e?.name === 'AbortError' && String(e?.message || '').includes('Stopped')) return 'Stopped.';
  if (t?.state?.timedOut) return `Timed out after ${t.state.label}.`;
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return 'The request was stopped or timed out.';
  const msg = String(e?.message || e || '').split('\n')[0].trim();
  return msg || 'Network error.';
}

// Follow up to 4 redirects, checking every hop. Fetch's own redirect:"follow" would skip
// the safety check for the middle hops (an image link could bounce to localhost).
async function followPublic(fetchFn, rawUrl, { headers, signal, maxHops = 4, lookupFn } = {}) {
  let current = safeHttpUrl(rawUrl);
  if (!current) throw new Error('Unsafe or invalid picture link.');
  for (let hop = 0; ; hop += 1) {
    await assertPublicHost(current, lookupFn);
    const res = await fetchFn(current.href, { method: 'GET', redirect: 'manual', headers, signal });
    if (res?.status >= 300 && res.status < 400) {
      const loc = res.headers?.get?.('location');
      if (!loc) throw new Error('The picture link redirected without a target.');
      if (hop >= maxHops) throw new Error('The picture link redirected too many times.');
      let next;
      try {
        next = new URL(loc, current);
      } catch {
        throw new Error('The picture link redirected to an unsafe address.');
      }
      current = safeHttpUrl(next.href);
      if (!current) throw new Error('The picture link redirected to an unsafe address.');
      continue;
    }
    if (res?.url) {
      const finalUrl = safeHttpUrl(res.url);
      if (!finalUrl) throw new Error('The picture link redirected to an unsafe address.');
    }
    return res;
  }
}

// Read a picture body with a hard byte cap, even when the server streams it in chunks
// without a Content-Length header.
async function readBodyLimited(res, maxBytes) {
  const declared = Number(res?.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('The picture is too large (12 MB max).');
  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* already closed */ }
          throw new Error('The picture is too large (12 MB max).');
        }
        chunks.push(chunk);
      }
    } finally {
      try { reader.releaseLock?.(); } catch { /* nothing to release */ }
    }
    return Buffer.concat(chunks, total);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('The picture is too large (12 MB max).');
  return buf;
}

async function fetchText(fetchFn, url, { headers, timeoutMs, signal, label = 'Request' }) {
  const t = timedSignal(signal, timeoutMs);
  try {
    const res = await fetchFn(url, { method: 'GET', headers, redirect: 'follow', signal: t.signal });
    if (!res?.ok) throw new Error(`${label} failed: HTTP ${res?.status ?? '?'}${res?.statusText ? ` ${res.statusText}` : ''}`);
    return await res.text();
  } catch (e) {
    throw new Error(errorLine(e, t, signal));
  } finally {
    t.cleanup();
  }
}

async function downloadImage(fetchFn, rawUrl, { timeoutMs, signal, referer, headers = {}, lookupFn }) {
  const t = timedSignal(signal, timeoutMs);
  try {
    const res = await followPublic(fetchFn, rawUrl, {
      headers: {
        ...UA,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        ...(referer ? { Referer: referer } : {}),
        ...headers,
      },
      signal: t.signal,
      lookupFn,
    });
    if (!res?.ok) throw new Error(`Image download failed: HTTP ${res?.status ?? '?'}${res?.statusText ? ` ${res.statusText}` : ''}`);
    const buf = await readBodyLimited(res, MAX_BYTES);
    if (!buf.length) throw new Error('The picture link returned no data.');
    const kind = sniffImage(buf);
    if (!kind) {
      const type = res.headers?.get?.('content-type') || 'unknown type';
      throw new Error(`The link did not return a picture (got ${String(type).split(';')[0]}).`);
    }
    const dims = imageSize(buf, kind.mime);
    return { buf, mime: kind.mime, ext: kind.ext, width: dims?.width ?? null, height: dims?.height ?? null };
  } catch (e) {
    if (signal?.aborted) throw new Error('Stopped.');
    throw new Error(errorLine(e, t, signal));
  } finally {
    t.cleanup();
  }
}

function savePicture(dir, prefix, ext, buf, meta = null) {
  if (!dir || typeof dir !== 'string') throw new Error('No folder to save the picture in.');
  mkdirSync(dir, { recursive: true });
  const stamp = Date.now().toString(36);
  const rand = randomBytes(5).toString('hex');
  const fileName = `${prefix}-${stamp}-${rand}.${ext}`;
  const path = join(dir, fileName);
  writeFileSync(path, buf);
  // The gallery index is best effort: a problem there never loses the picture.
  if (meta) notePicture(dir, { file: fileName, ...meta, bytes: buf.length });
  return { path, fileName };
}

function cleanQuery(query) {
  try {
    return cleanImagePrompt(query);
  } catch {
    throw new Error('Say what the picture should show (a few words).');
  }
}

// Seconds the server asks us to wait before trying again (Retry-After header).
function retryAfterMs(res) {
  const raw = res?.headers?.get?.('retry-after');
  if (raw === null || raw === undefined || raw === '') return null;
  const secs = Number(raw);
  if (Number.isFinite(secs)) return Math.max(0, Math.round(secs * 1000));
  const at = Date.parse(raw);
  if (Number.isFinite(at)) return Math.max(0, at - Date.now());
  return null;
}

// A readable error line for a failed HTTP response. A 402 or 429 from Pollinations
// means the free queue is busy, so say how long the wait is when the server knows.
function httpLine(res) {
  const status = res?.status ?? '?';
  const text = res?.statusText ? ` ${res.statusText}` : '';
  if (status === 402 || status === 429) {
    const wait = retryAfterMs(res);
    if (wait !== null) return `HTTP ${status}${text}: free image limit reached; try again in ${Math.max(1, Math.ceil(wait / 1000))}s`;
    return `HTTP ${status}${text}: free image limit reached`;
  }
  return `HTTP ${status}${text}`;
}

// Wait before a retry. Stops at once when sir cancels the reply or time runs out.
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('Stopped.'));
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason || new Error('Stopped.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

// Ask the free Pollinations image service for a new picture. The free queue allows
// about one picture every 45 seconds per network. When it says the wait is short
// (Retry-After <= maxRetryWaitMs), wait once and try again. If it still does not
// answer, find a matching photo on the web instead (unless fallbackSearch is false).
export async function generateImage({ prompt, size = 'landscape', dir, fetchFn = fetch, signal, timeoutMs = 90000, fallbackSearch = true, maxRetryWaitMs = 25000, lookupFn } = {}) {
  let clean;
  try {
    clean = cleanImagePrompt(prompt);
  } catch {
    throw new Error('Describe the picture you want in a few words.');
  }
  if (!dir || typeof dir !== 'string') throw new Error('No folder to save the picture in.');
  const dims = IMAGE_SIZES[size] || IMAGE_SIZES.landscape;
  const seed = Math.floor(Math.random() * 2 ** 31);
  const query = `width=${dims.width}&height=${dims.height}&nologo=true&model=flux&seed=${seed}`;
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(clean)}?${query}`;
  const deadline = Date.now() + Math.max(1, Number(timeoutMs) || 90000);
  const maxWait = Math.max(0, Number(maxRetryWaitMs) || 0);
  // DNS checks run on the real network (and when a test passes its own lookupFn).
  const resolver = lookupFn !== undefined ? lookupFn : (fetchFn === fetch ? dnsLookup : null);
  const t = timedSignal(signal, timeoutMs);
  let reason = '';
  try {
    for (let attempt = 0; ; attempt += 1) {
      const res = await followPublic(fetchFn, url, {
        headers: { ...UA, Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
        signal: t.signal,
        lookupFn: resolver,
      });
      if (res?.ok) {
        const buf = await readBodyLimited(res, MAX_BYTES);
        if (!buf.length) throw new Error('The image service returned no data.');
        const kind = sniffImage(buf);
        if (!kind) {
          const type = res.headers?.get?.('content-type') || 'unknown type';
          throw new Error(`The image service did not return a picture (got ${String(type).split(';')[0]}).`);
        }
        const own = imageSize(buf, kind.mime);
        const width = own?.width || dims.width;
        const height = own?.height || dims.height;
        const saved = savePicture(dir, 'ultron-generated', kind.ext, buf, { prompt: clean, source: 'generated', width, height });
        return {
          path: saved.path,
          fileName: saved.fileName,
          mime: kind.mime,
          bytes: buf.length,
          width,
          height,
          source: 'generated',
          prompt: clean,
        };
      }
      // Busy free queue: wait once only when the wait is short and leaves time for a retry.
      if ((res?.status === 402 || res?.status === 429) && attempt === 0) {
        const wait = retryAfterMs(res);
        try { await res?.body?.cancel?.(); } catch { /* body already closed */ }
        if (wait !== null && wait <= maxWait && wait + 5000 <= deadline - Date.now()) {
          await pause(wait, t.signal);
          continue;
        }
      }
      throw new Error(httpLine(res));
    }
  } catch (e) {
    reason = signal?.aborted ? 'Stopped.' : errorLine(e, t, signal);
  } finally {
    t.cleanup();
  }
  if (signal?.aborted || reason === 'Stopped.') throw new Error('Stopped.');
  if (!fallbackSearch) throw new Error(`Could not generate a picture: ${reason}`);
  const remaining = deadline - Date.now();
  if (remaining < 500) throw new Error(`Could not generate a picture (${reason}) and had no time left to find a matching photo.`);
  let found;
  try {
    found = await findImage({ query: clean, dir, fetchFn, signal, timeoutMs: remaining, lookupFn: resolver });
  } catch (e2) {
    const second = String(e2?.message || e2 || 'no result').split('\n')[0];
    throw new Error(`Could not generate a picture (${reason}) and could not find a matching photo (${second}).`);
  }
  return {
    ...found,
    source: 'search',
    prompt: clean,
    note: 'The image generator did not answer, so I found a matching photo instead.',
  };
}

// A Wikimedia Commons fallback when Bing Images gives no usable picture.
async function wikimediaCandidates(fetchFn, query, { timeoutMs, signal }) {
  const api = 'https://commons.wikimedia.org/w/api.php'
    + `?action=query&generator=search&gsrsearch=${encodeURIComponent(`filetype:bitmap ${query}`)}`
    + '&gsrnamespace=6&gsrlimit=6&prop=imageinfo&iiprop=url%7Cmime&iiurlwidth=1024&format=json&origin=*';
  const text = await fetchText(fetchFn, api, {
    headers: { ...UA, Accept: 'application/json' },
    timeoutMs: Math.max(1, Math.min(timeoutMs, 20000)),
    signal,
    label: 'Wikimedia search',
  });
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const pages = data?.query?.pages && typeof data.query.pages === 'object' ? Object.values(data.query.pages) : [];
  const urls = [];
  for (const p of pages) {
    const info = Array.isArray(p?.imageinfo) ? p.imageinfo[0] : null;
    if (!info) continue;
    const mime = String(info.mime || '');
    if (mime && !/^image\/(jpeg|png|webp|gif)$/i.test(mime)) continue;
    const link = info.thumburl || info.url;
    if (link) urls.push(link);
  }
  return urls;
}

// Find a real photo online and save the best usable one. Bing Images first, then Wikimedia.
export async function findImage({ query, dir, fetchFn = fetch, signal, timeoutMs = 45000, lookupFn } = {}) {
  const clean = cleanQuery(query);
  if (!dir || typeof dir !== 'string') throw new Error('No folder to save the picture in.');
  const resolver = lookupFn !== undefined ? lookupFn : (fetchFn === fetch ? dnsLookup : null);
  const deadline = Date.now() + Math.max(1, Number(timeoutMs) || 45000);
  const left = () => deadline - Date.now();
  const errors = [];

  const trySources = async (urls, referer, note) => {
    let tried = 0;
    for (const raw of urls) {
      if (signal?.aborted) throw new Error('Stopped.');
      if (!safeHttpUrl(raw)) continue;
      if (tried >= 6) break;
      const remaining = left();
      if (remaining <= 0) {
        errors.push('Timed out while looking for a usable picture');
        break;
      }
      tried += 1;
      try {
        const got = await downloadImage(fetchFn, raw, {
          timeoutMs: Math.min(20000, remaining),
          signal,
          referer,
          lookupFn: resolver,
        });
        const saved = savePicture(dir, 'ultron-photo', got.ext, got.buf, { prompt: clean, source: 'search', width: got.width, height: got.height });
        return {
          path: saved.path,
          fileName: saved.fileName,
          mime: got.mime,
          bytes: got.buf.length,
          width: got.width,
          height: got.height,
          source: 'search',
          query: clean,
          imageUrl: raw,
          ...(note ? { note } : {}),
        };
      } catch (e) {
        if (signal?.aborted) throw new Error('Stopped.');
        const msg = String(e?.message || e || '').split('\n')[0];
        if (/too large|unsafe/i.test(msg)) errors.push(msg);
      }
    }
    return null;
  };

  // 1. Bing Images.
  if (left() > 0) {
    try {
      const searchUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(clean)}&form=HDRSC3`;
      const html = await fetchText(fetchFn, searchUrl, {
        headers: { ...UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
        timeoutMs: Math.min(20000, Math.max(1, left())),
        signal,
        label: 'Bing image search',
      });
      const bingUrls = parseImageSearchHtml(html).filter((u) => safeHttpUrl(u));
      const got = await trySources(bingUrls, 'https://www.bing.com/', '');
      if (got) return got;
      errors.push('Bing Images had no usable picture');
    } catch (e) {
      if (signal?.aborted) throw new Error('Stopped.');
      errors.push(String(e?.message || e || 'Bing Images failed').split('\n')[0]);
    }
  }

  // 2. Wikimedia Commons.
  if (left() > 0) {
    try {
      const urls = await wikimediaCandidates(fetchFn, clean, { timeoutMs: left(), signal });
      const got = await trySources(urls, 'https://commons.wikimedia.org/', 'Wikimedia Commons supplied this photo.');
      if (got) return got;
      errors.push('Wikimedia Commons had no usable picture');
    } catch (e) {
      if (signal?.aborted) throw new Error('Stopped.');
      errors.push(String(e?.message || e || 'Wikimedia Commons failed').split('\n')[0]);
    }
  }

  const why = errors.length ? ` (${errors.slice(0, 2).join('; ')})` : '';
  throw new Error(`Could not find a picture for "${clean}"${why}. Try simpler words or use generate_image.`);
}
