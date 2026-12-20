// Files sir drops into the chat: images go to Claude inline (and to disk);
// everything else is saved to the uploads folder and its path is given to Ultron.
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, basename, extname } from 'node:path';
import { randomUUID } from 'node:crypto';

const INLINE_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const IMAGE_LABELS = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/gif': 'GIF', 'image/webp': 'WebP' };
const IMAGE_BY_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

// Input errors carry status 400 so the server answers with a clear client error.
function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function safeName(name) {
  const base = basename(String(name || 'file').replace(/\\/g, '/'));
  let clean = base.replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').replace(/[. ]+$/g, '');
  if (!clean) return 'file';
  if (clean.length > 80) {
    const ext = extname(clean);
    const keepExt = ext.length > 1 && ext.length <= 16 ? ext : '';
    const stem = keepExt ? clean.slice(0, -keepExt.length) : clean;
    clean = `${stem.slice(0, 80 - keepExt.length).replace(/[. ]+$/g, '')}${keepExt}`;
  }
  return clean.replace(/^\.+/, '').replace(/[. ]+$/g, '') || 'file';
}

// Base64 as browsers send it, also accepting a data: URL prefix, line breaks or missing padding.
function decodeBase64(a) {
  const name = safeName(a.name);
  if (typeof a.data !== 'string') throw badRequest(`Attachment "${name}" has no data.`);
  let data = a.data;
  if (/^data:/i.test(data)) {
    const comma = data.indexOf(',');
    if (comma < 0) throw badRequest(`Attachment "${name}" is not valid base64 data.`);
    data = data.slice(comma + 1);
  }
  data = data.replace(/\s+/g, '');
  if (!data) throw badRequest(`Attachment "${name}" has no data.`);
  const pad = (data.match(/=+$/) || [''])[0].length;
  if (pad > 2 || (pad && data.length % 4 !== 0) || data.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw badRequest(`Attachment "${name}" is not valid base64 data.`);
  }
  return { name, data, bytes: Buffer.from(data, 'base64') };
}

// Browser and Windows spellings of the same picture type.
const MIME_ALIASES = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'image/x-png': 'image/png' };

function imageTypeOf(rawType, name) {
  const raw = String(rawType || '').split(';')[0].trim().toLowerCase();
  const declared = MIME_ALIASES[raw] || raw;
  if (declared && declared !== 'application/octet-stream') return declared;
  return IMAGE_BY_EXT[extname(name).toLowerCase()] || declared || 'application/octet-stream';
}

function looksLikeImage(bytes, type) {
  if (type === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'image/gif') return bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('latin1'));
  if (type === 'image/webp') {
    return bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF'
      && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
  }
  return false;
}

// Create a new file without ever replacing an existing upload (even on an unlikely name clash).
function writeUpload(uploadsDir, name, bytes) {
  for (let i = 0; i < 8; i += 1) {
    const path = join(uploadsDir, `${randomUUID().slice(0, 8)}-${name}`);
    try {
      writeFileSync(path, bytes, { flag: 'wx' });
      return path;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  throw new Error('Could not save that attachment. Try again.');
}

function validAttachmentFiles(attachments) {
  if (attachments != null && !Array.isArray(attachments)) throw badRequest('Attachments must be a list.');
  const list = attachments || [];
  const files = [];
  let total = 0;
  for (const a of list) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw badRequest('That attachment is not valid.');
    const f = decodeBase64(a);
    total += f.bytes.length;
    if (total > MAX_TOTAL_BYTES) throw badRequest('Attachments are too large (limit 20 MB per message)');
    f.type = imageTypeOf(a.type, f.name);
    if (INLINE_IMAGES.includes(f.type) && !looksLikeImage(f.bytes, f.type)) {
      throw badRequest(`Attachment "${f.name}" is not a valid ${IMAGE_LABELS[f.type]} image.`);
    }
    files.push(f);
  }
  return files;
}

// Check every attachment before the server creates a chat or sends a 200 response.
export function validateAttachments(attachments) {
  validAttachmentFiles(attachments);
}

export function buildUserContent(text, attachments, uploadsDir) {
  const files = validAttachmentFiles(attachments);

  const content = [];
  const saved = [];
  const notes = [];
  try {
    if (files.length) mkdirSync(uploadsDir, { recursive: true });
    for (const f of files) {
      const path = writeUpload(uploadsDir, f.name, f.bytes);
      saved.push(path);
      if (INLINE_IMAGES.includes(f.type)) {
        content.push({ type: 'image', source: { type: 'base64', media_type: f.type, data: f.data } });
        notes.push(`[Image attached: ${f.name} (also saved at ${path})]`);
      } else {
        notes.push(`[File attached: ${f.name} saved at ${path}]`);
      }
    }
  } catch (e) {
    for (const path of saved) {
      try {
        rmSync(path, { force: true });
      } catch {
        // The original error is the useful one.
      }
    }
    throw e;
  }
  const body = [String(text || '').trim(), ...notes].filter(Boolean).join('\n\n');
  content.push({ type: 'text', text: body || '(no text)' });
  return { content, saved };
}
