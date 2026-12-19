// Ultron's core listens on 127.0.0.1 and can run anything on this PC, so every
// API call must prove it came from Ultron's own window:
//  - Host header is a loopback name on our port (blocks DNS rebinding)
//  - Origin, when a browser sends one, is our own origin (blocks other websites)
//  - X-Ultron-Token matches the per-launch secret embedded in Ultron's page
import { timingSafeEqual } from 'node:crypto';

const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

export function isAllowedHost(host, port) {
  if (typeof host !== 'string' || !host) return false;
  return LOOPBACK_NAMES.some((name) => host.toLowerCase() === `${name}:${port}`);
}

export function isAllowedOrigin(origin, port) {
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  return LOOPBACK_NAMES.some((name) => origin.toLowerCase() === `http://${name}:${port}`);
}

export function tokenMatches(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  // Compare equal-length buffers in constant time even for a wrong-length guess.
  const len = Math.max(a.length, b.length);
  const pa = Buffer.alloc(len);
  const pb = Buffer.alloc(len);
  a.copy(pa);
  b.copy(pb);
  return a.length === b.length && timingSafeEqual(pa, pb);
}

export function checkApiRequest(req, { port, token }) {
  const h = req && typeof req === 'object' && req.headers && typeof req.headers === 'object' ? req.headers : {};
  if (!isAllowedHost(h.host, port)) return { ok: false, status: 403, reason: 'bad host' };
  if (!isAllowedOrigin(h.origin, port)) return { ok: false, status: 403, reason: 'bad origin' };
  if (!tokenMatches(h['x-ultron-token'], token)) return { ok: false, status: 401, reason: 'bad token' };
  return { ok: true };
}

export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
