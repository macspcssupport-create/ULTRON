import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedHost, isAllowedOrigin, tokenMatches, checkApiRequest } from '../src/security.js';

const PORT = 7777;

test('host header: only loopback names on our port are accepted', () => {
  const cases = [
    ['127.0.0.1:7777', true],
    ['localhost:7777', true],
    ['[::1]:7777', true],
    ['evil.example:7777', false], // DNS rebinding: attacker domain pointed at 127.0.0.1
    ['127.0.0.1:8888', false],
    ['127.0.0.1', false],
    ['', false],
    [undefined, false],
  ];
  for (const [host, want] of cases) {
    assert.equal(isAllowedHost(host, PORT), want, `host=${host}`);
  }
});

test('origin header: missing is fine, foreign origins are refused', () => {
  const cases = [
    [undefined, true],
    ['http://127.0.0.1:7777', true],
    ['http://localhost:7777', true],
    ['https://evil.example', false],
    ['http://127.0.0.1:9999', false],
    ['null', false], // sandboxed iframes and file:// pages
  ];
  for (const [origin, want] of cases) {
    assert.equal(isAllowedOrigin(origin, PORT), want, `origin=${origin}`);
  }
});

test('token comparison needs an exact match and never throws on odd input', () => {
  assert.equal(tokenMatches('s3cret-token', 's3cret-token'), true);
  assert.equal(tokenMatches('s3cret-tokeN', 's3cret-token'), false);
  assert.equal(tokenMatches('s3cret', 's3cret-token'), false);
  assert.equal(tokenMatches(undefined, 's3cret-token'), false);
  assert.equal(tokenMatches('', ''), false);
});

test('API request check combines host, origin and token', () => {
  const opts = { port: PORT, token: 'tok-123' };
  const good = { host: '127.0.0.1:7777', origin: 'http://127.0.0.1:7777', 'x-ultron-token': 'tok-123' };
  assert.deepEqual(checkApiRequest({ headers: good }, opts), { ok: true });

  const badHost = checkApiRequest({ headers: { ...good, host: 'evil.example:7777' } }, opts);
  assert.equal(badHost.ok, false);
  assert.equal(badHost.status, 403);

  const badOrigin = checkApiRequest({ headers: { ...good, origin: 'https://evil.example' } }, opts);
  assert.equal(badOrigin.ok, false);
  assert.equal(badOrigin.status, 403);

  const noToken = checkApiRequest({ headers: { host: good.host, origin: good.origin } }, opts);
  assert.equal(noToken.ok, false);
  assert.equal(noToken.status, 401);
});

test('odd requests, uppercase loopback names and mismatched token lengths are handled strictly', () => {
  assert.equal(isAllowedHost('LOCALHOST:7777', PORT), true);
  assert.equal(isAllowedHost('127.0.0.1:7777, evil.example', PORT), false);
  assert.equal(isAllowedOrigin('HTTP://LOCALHOST:7777', PORT), true);
  assert.equal(isAllowedOrigin('http://localhost:7777/', PORT), false);
  for (const req of [undefined, null, {}, { headers: null }, { headers: 'nope' }, { headers: [] }]) {
    const r = checkApiRequest(req, { port: PORT, token: 'tok-123' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 403);
  }
  assert.equal(tokenMatches('short', 'a-much-longer-token'), false);
  assert.equal(tokenMatches('tok-123\u0000', 'tok-123'), false);
  assert.equal(tokenMatches(123, '123'), false);
});
