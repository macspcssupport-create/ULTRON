import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMAGE_SIZES, cleanImagePrompt, parseImageSearchHtml, generateImage, findImage } from '../src/images.js';

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// Minimal JPEG start/end markers; enough for the magic-byte check.
const JPEG_PROBE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9]);

function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'ultron-img-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
}

function bufferResponse(buf, { status = 200, statusText, type = 'image/jpeg', url = '', contentLength, headers = {} } = {}) {
  const extra = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: statusText ?? (status === 200 ? 'OK' : 'Error'),
    url,
    headers: {
      get(name) {
        const k = String(name).toLowerCase();
        if (k === 'content-type') return type;
        if (k === 'content-length') return contentLength === undefined ? null : String(contentLength);
        return extra[k] ?? null;
      },
    },
    body: { cancel: async () => {} },
    arrayBuffer: async () => buf,
    text: async () => buf.toString('utf8'),
  };
}

function limitResponse(retryAfter, status = 402) {
  return bufferResponse(Buffer.from('{"status":402,"success":false,"error":{"code":"FREE_LIMIT"}}'), {
    status,
    statusText: status === 402 ? 'Payment Required' : 'Too Many Requests',
    type: 'application/json',
    headers: retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) },
  });
}

function textResponse(text, { status = 200, type = 'text/html' } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    url: '',
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? type : null) },
    text: async () => text,
    arrayBuffer: async () => Buffer.from(text),
  };
}

const BING_HTML = (urls) => urls.map((u) => `<a m="{&quot;murl&quot;:&quot;${u.replace(/&/g, '&amp;')}&quot;,&quot;t&quot;:&quot;x&quot;}"></a>`).join('\n');

test('cleanImagePrompt trims, unwraps quotes, caps length and rejects empty text', () => {
  assert.equal(cleanImagePrompt('  a   red\n  Lamborghini  '), 'a red Lamborghini');
  assert.equal(cleanImagePrompt('"a blue car"'), 'a blue car');
  assert.equal(cleanImagePrompt(`'${'x'.repeat(600)}'`).length, 500);
  assert.throws(() => cleanImagePrompt('   '), /Describe the picture/);
  assert.throws(() => cleanImagePrompt('""'), /Describe the picture/);
  assert.equal(IMAGE_SIZES.landscape.width, 1024);
  assert.equal(IMAGE_SIZES.portrait.height, 1024);
});

test('parseImageSearchHtml reads escaped and plain Bing murl links, dedupes and skips non-http URLs', () => {
  const html = [
    'x murl&quot;:&quot;https://example.com/car.webp?x=1&amp;y=2&quot; y',
    '"murl":"https:\\/\\/cdn.example.org\\/a.jpg"',
    '{"murl":"https://example.com/car.webp?x=1&y=2"}',
    'murl&quot;:&quot;/relative/path.jpg&quot;',
    'murl&quot;:&quot;ftp://example.com/file.jpg&quot;',
    'murl&quot;:&quot;javascript:alert(1)&quot;',
    '"murl":"https://cdn.example.org/b.png"',
  ].join('\n');
  assert.deepEqual(parseImageSearchHtml(html), [
    'https://example.com/car.webp?x=1&y=2',
    'https://cdn.example.org/a.jpg',
    'https://cdn.example.org/b.png',
  ]);
  assert.deepEqual(parseImageSearchHtml(''), []);
  assert.deepEqual(parseImageSearchHtml(null), []);
});

test('parseImageSearchHtml drops bad numeric entities and keeps the other links', () => {
  const html = [
    'murl&quot;:&quot;https://cdn.example.org/bad&#x110000;.jpg&quot;',
    'murl&quot;:&quot;https://cdn.example.org/sur&#xD800;.jpg&quot;',
    'murl&quot;:&quot;https://cdn.example.org/ok.jpg&quot;',
  ].join('\n');
  const out = parseImageSearchHtml(html);
  assert.deepEqual(out, [
    'https://cdn.example.org/bad.jpg',
    'https://cdn.example.org/sur.jpg',
    'https://cdn.example.org/ok.jpg',
  ]);
});

test('generateImage calls Pollinations, saves a valid JPEG and returns the picture details', () => withDir(async (dir) => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return bufferResponse(JPEG_PROBE, { type: 'image/jpeg' });
  };
  const r = await generateImage({ prompt: '  "red Lamborghini Temerario"  ', size: 'square', dir, fetchFn });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/image\.pollinations\.ai\/prompt\//);
  assert.match(calls[0].url, /red%20Lamborghini%20Temerario/);
  assert.match(calls[0].url, /[?&]width=1024&height=1024/);
  assert.match(calls[0].url, /[?&]nologo=true/);
  assert.match(calls[0].url, /[?&]model=flux/);
  assert.match(calls[0].url, /[?&]seed=\d+/);
  assert.match(calls[0].opts.headers['User-Agent'], /Mozilla/);
  assert.equal(r.source, 'generated');
  assert.equal(r.prompt, 'red Lamborghini Temerario');
  assert.equal(r.mime, 'image/jpeg');
  assert.equal(r.width, 1024);
  assert.equal(r.height, 1024);
  assert.equal(r.bytes, JPEG_PROBE.length);
  assert.match(r.fileName, /^ultron-generated-[a-z0-9]+-[a-f0-9]+\.jpg$/);
  assert.equal(existsSync(r.path), true);
  assert.deepEqual(readFileSync(r.path), JPEG_PROBE);
}));

test('generateImage waits briefly and retries once when the free image limit resets soon', () => withDir(async (dir) => {
  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    if (calls === 1) return limitResponse('0.05');
    return bufferResponse(JPEG_PROBE, { type: 'image/jpeg' });
  };
  const started = Date.now();
  const r = await generateImage({ prompt: 'a red car', dir, fetchFn, fallbackSearch: false });
  assert.equal(calls, 2, 'one retry after the short wait');
  assert.equal(r.source, 'generated');
  assert.ok(Date.now() - started >= 40, 'it waited for the time the service asked');
  assert.equal(existsSync(r.path), true);
  assert.deepEqual(readFileSync(r.path), JPEG_PROBE);
}));

test('generateImage retries once on 429 too, then falls back when the queue stays busy', () => withDir(async (dir) => {
  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    return limitResponse('0.01', 429);
  };
  await assert.rejects(
    generateImage({ prompt: 'a car', dir, fetchFn, fallbackSearch: false }),
    /HTTP 429 Too Many Requests: free image limit reached; try again in 1s/,
  );
  assert.equal(calls, 2, 'only one retry, never a loop');
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage does not wait long for the free image limit: it falls back to a photo quickly', () => withDir(async (dir) => {
  const called = [];
  const fetchFn = async (url) => {
    called.push(url);
    if (url.startsWith('https://image.pollinations.ai/')) return limitResponse('39');
    if (url.startsWith('https://www.bing.com/images/search')) return textResponse(BING_HTML(['https://cdn.example.org/temerario.png']));
    if (url === 'https://cdn.example.org/temerario.png') return bufferResponse(PNG_1PX, { type: 'image/png' });
    throw new Error(`unexpected URL ${url}`);
  };
  const started = Date.now();
  const r = await generateImage({ prompt: 'lamborghini temerario', dir, fetchFn, fallbackSearch: true });
  assert.ok(Date.now() - started < 1000, 'the 39s wait is skipped so sir gets a picture now');
  assert.equal(r.source, 'search');
  assert.equal(called.filter((u) => u.includes('pollinations.ai')).length, 1);
}));

test('generateImage reports the free image limit clearly when the service asks for no wait', () => withDir(async (dir) => {
  const fetchFn = async () => limitResponse(undefined);
  await assert.rejects(
    generateImage({ prompt: 'a car', dir, fetchFn, fallbackSearch: false }),
    /Could not generate a picture: HTTP 402 Payment Required: free image limit reached$/,
  );
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage stops at once during the retry wait when sir cancels', () => withDir(async (dir) => {
  const ac = new AbortController();
  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    setTimeout(() => ac.abort(), 30);
    return limitResponse('20');
  };
  const started = Date.now();
  await assert.rejects(generateImage({ prompt: 'a car', dir, fetchFn, signal: ac.signal, fallbackSearch: true }), /Stopped/);
  assert.ok(Date.now() - started < 1000, 'the wait stops when sir cancels');
  assert.equal(calls, 1, 'no retry or photo search after a cancel');
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage refuses a picture host that resolves to a private address', () => withDir(async (dir) => {
  let calls = 0;
  const fetchFn = async () => { calls += 1; return bufferResponse(JPEG_PROBE, { type: 'image/jpeg' }); };
  const lookupFn = async () => [{ address: '10.0.0.5', family: 4 }];
  await assert.rejects(
    generateImage({ prompt: 'a car', dir, fetchFn, lookupFn, fallbackSearch: false }),
    /private address/,
  );
  assert.equal(calls, 0, 'the private host is never contacted');
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage rejects an HTML error page and leaves no file behind', () => withDir(async (dir) => {
  const fetchFn = async () => bufferResponse(Buffer.from('<html>blocked</html>'), { type: 'text/html' });
  await assert.rejects(
    generateImage({ prompt: 'a car', dir, fetchFn, fallbackSearch: false }),
    /did not return a picture.*text\/html/i,
  );
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage reports HTTP errors and oversized files clearly', () => withDir(async (dir) => {
  await assert.rejects(
    generateImage({ prompt: 'a car', dir, fetchFn: async () => bufferResponse(Buffer.from('x'), { status: 503, type: 'text/plain' }), fallbackSearch: false }),
    /HTTP 503/,
  );
  await assert.rejects(
    generateImage({ prompt: 'a car', dir, fetchFn: async () => bufferResponse(Buffer.alloc(10), { type: 'image/jpeg', contentLength: 13 * 1024 * 1024 }), fallbackSearch: false }),
    /too large/i,
  );
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage stops with a timeout when the service hangs', () => withDir(async (dir) => {
  const fetchFn = (url, { signal }) => new Promise((_, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('aborted'));
    signal?.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true });
  });
  const started = Date.now();
  await assert.rejects(
    generateImage({ prompt: 'a slow car', dir, fetchFn, timeoutMs: 40, fallbackSearch: false }),
    /Timed out/i,
  );
  assert.ok(Date.now() - started < 2000, 'timeout stops the call quickly');
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage respects an aborted signal and does not fall back to search', () => withDir(async (dir) => {
  const ac = new AbortController();
  ac.abort();
  let calls = 0;
  const fetchFn = async (url, { signal }) => {
    calls += 1;
    if (signal?.aborted) throw signal.reason || new Error('aborted');
    throw new Error('should not run');
  };
  await assert.rejects(generateImage({ prompt: 'a car', dir, fetchFn, signal: ac.signal, fallbackSearch: true }), /Stopped/);
  assert.equal(calls, 1, 'search is not tried after sir stops the reply');
  assert.deepEqual(readdirSync(dir), []);
}));

test('generateImage falls back to a matching web photo when the image service fails', () => withDir(async (dir) => {
  const called = [];
  const fetchFn = async (url) => {
    called.push(url);
    if (url.startsWith('https://image.pollinations.ai/')) return bufferResponse(Buffer.from('down'), { status: 503, type: 'text/plain' });
    if (url.startsWith('https://www.bing.com/images/search')) {
      return textResponse(BING_HTML(['https://cdn.example.org/temerario.png']));
    }
    if (url === 'https://cdn.example.org/temerario.png') return bufferResponse(PNG_1PX, { type: 'image/png' });
    throw new Error(`unexpected URL ${url}`);
  };
  const r = await generateImage({ prompt: 'lamborghini temerario', dir, fetchFn, fallbackSearch: true });
  assert.equal(r.source, 'search');
  assert.match(r.note, /image generator did not answer.*matching photo/i);
  assert.equal(r.prompt, 'lamborghini temerario');
  assert.equal(r.query, 'lamborghini temerario');
  assert.equal(r.mime, 'image/png');
  assert.equal(r.width, 1);
  assert.equal(r.height, 1);
  assert.equal(r.imageUrl, 'https://cdn.example.org/temerario.png');
  assert.equal(existsSync(r.path), true);
  assert.deepEqual(readFileSync(r.path), PNG_1PX);
  assert.ok(called.some((u) => u.includes('bing.com/images/search')));
}));

test('generateImage includes both reasons when generation and fallback search fail', () => withDir(async (dir) => {
  const fetchFn = async (url) => {
    if (url.startsWith('https://image.pollinations.ai/')) return bufferResponse(Buffer.from('nope'), { status: 503, type: 'text/plain' });
    if (url.startsWith('https://www.bing.com/images/search')) return textResponse('<html>no results</html>');
    if (url.startsWith('https://commons.wikimedia.org/')) return textResponse('{"query":{"pages":{}}}', { type: 'application/json' });
    throw new Error('unexpected');
  };
  await assert.rejects(
    generateImage({ prompt: 'a car', dir, fetchFn, fallbackSearch: true }),
    (err) => /Could not generate a picture \(HTTP 503[^)]*\)/.test(err.message) && /could not find a matching photo/i.test(err.message),
  );
  assert.deepEqual(readdirSync(dir), []);
}));

test('findImage searches Bing Images, skips private links and non-images, and saves the first valid picture', () => withDir(async (dir) => {
  const fetched = [];
  const fetchFn = async (url) => {
    fetched.push(url);
    if (url.startsWith('https://www.bing.com/images/search')) {
      return textResponse(BING_HTML([
        'http://127.0.0.1/secret.png',
        'http://192.168.1.5/router.png',
        'https://bad.example/not-a-picture.jpg',
        'https://cdn.example/car.png',
      ]));
    }
    if (url === 'https://bad.example/not-a-picture.jpg') return bufferResponse(Buffer.from('<html>not image</html>'), { type: 'text/html' });
    if (url === 'https://cdn.example/car.png') return bufferResponse(PNG_1PX, { type: 'image/png' });
    throw new Error(`unexpected URL ${url}`);
  };
  const r = await findImage({ query: 'lamborghini temerario', dir, fetchFn });
  assert.equal(r.source, 'search');
  assert.equal(r.query, 'lamborghini temerario');
  assert.equal(r.imageUrl, 'https://cdn.example/car.png');
  assert.equal(r.mime, 'image/png');
  assert.equal(r.width, 1);
  assert.equal(r.height, 1);
  assert.match(r.fileName, /^ultron-photo-[a-z0-9]+-[a-f0-9]+\.png$/);
  assert.deepEqual(readFileSync(r.path), PNG_1PX);
  assert.equal(fetched.some((u) => /127\.0\.0\.1|192\.168/.test(u)), false, 'private addresses are never fetched');
  assert.ok(fetched.includes('https://bad.example/not-a-picture.jpg'));
  assert.ok(fetched.includes('https://cdn.example/car.png'));
}));

test('findImage tries Wikimedia Commons when Bing has no usable picture', () => withDir(async (dir) => {
  const fetchFn = async (url) => {
    if (url.startsWith('https://www.bing.com/images/search')) return textResponse('<html>nothing</html>');
    if (url.startsWith('https://commons.wikimedia.org/w/api.php')) {
      return textResponse(JSON.stringify({
        query: {
          pages: {
            1: { imageinfo: [{ thumburl: 'https://upload.wikimedia.org/commons/car.png', mime: 'image/png' }] },
            2: { imageinfo: [{ thumburl: 'https://upload.wikimedia.org/commons/car.svg', mime: 'image/svg+xml' }] },
          },
        },
      }), { type: 'application/json' });
    }
    if (url === 'https://upload.wikimedia.org/commons/car.png') return bufferResponse(PNG_1PX, { type: 'image/png' });
    throw new Error(`unexpected URL ${url}`);
  };
  const r = await findImage({ query: 'lamborghini temerario', dir, fetchFn });
  assert.equal(r.source, 'search');
  assert.equal(r.imageUrl, 'https://upload.wikimedia.org/commons/car.png');
  assert.match(r.note, /Wikimedia Commons/);
  assert.equal(existsSync(r.path), true);
}));

test('findImage checks every redirect and refuses one that points at a private address', () => withDir(async (dir) => {
  const fetched = [];
  const fetchFn = async (url) => {
    fetched.push(url);
    if (url.startsWith('https://www.bing.com/images/search')) {
      return textResponse(BING_HTML(['https://cdn.example.org/bounce.jpg']));
    }
    if (url === 'https://cdn.example.org/bounce.jpg') {
      return {
        ok: false, status: 302, statusText: 'Found', url: '',
        headers: { get: (name) => (String(name).toLowerCase() === 'location' ? 'http://127.0.0.1/secret.png' : null) },
      };
    }
    if (url.startsWith('https://commons.wikimedia.org/')) return textResponse('{"query":{}}', { type: 'application/json' });
    throw new Error(`unexpected URL ${url}`);
  };
  await assert.rejects(findImage({ query: 'car', dir, fetchFn }), /Could not find a picture/);
  assert.equal(fetched.some((u) => u.includes('127.0.0.1')), false, 'the private redirect target is never fetched');
  assert.deepEqual(readdirSync(dir), []);
}));

test('findImage skips IPv4-mapped IPv6 links and enforces the byte cap on streamed bodies', () => withDir(async (dir) => {
  const fetched = [];
  const fetchFn = async (url) => {
    fetched.push(url);
    if (url.startsWith('https://www.bing.com/images/search')) {
      return textResponse(BING_HTML([
        'http://[::ffff:127.0.0.1]/secret.png',
        'https://cdn.example.org/stream.jpg',
      ]));
    }
    if (url === 'https://cdn.example.org/stream.jpg') {
      const big = new Uint8Array(7 * 1024 * 1024);
      big[0] = 0xff; big[1] = 0xd8; big[2] = 0xff;
      let reads = 0;
      return {
        ok: true, status: 200, statusText: 'OK', url: '',
        headers: { get: () => null },
        body: { getReader: () => ({ async read() { return reads++ < 2 ? { done: false, value: big } : { done: true }; }, async cancel() {}, releaseLock() {} }) },
      };
    }
    if (url.startsWith('https://commons.wikimedia.org/')) return textResponse('{"query":{}}', { type: 'application/json' });
    throw new Error(`unexpected URL ${url}`);
  };
  await assert.rejects(findImage({ query: 'car', dir, fetchFn }), /Could not find a picture/);
  assert.equal(fetched.some((u) => u.includes('::ffff')), false, 'IPv4-mapped IPv6 literals are never fetched');
  assert.ok(fetched.includes('https://cdn.example.org/stream.jpg'));
  assert.deepEqual(readdirSync(dir), []);
}));

test('findImage keeps one overall deadline across slow search and download steps', () => withDir(async (dir) => {
  const fetchFn = (url, { signal } = {}) => {
    if (url.startsWith('https://www.bing.com/images/search')) {
      return Promise.resolve(textResponse(BING_HTML(['https://slow1.example/a.jpg', 'https://slow2.example/b.jpg'])));
    }
    return new Promise((_, reject) => {
      if (signal?.aborted) return reject(signal.reason || new Error('aborted'));
      signal?.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true });
    });
  };
  const started = Date.now();
  await assert.rejects(findImage({ query: 'slow car', dir, fetchFn, timeoutMs: 80 }), /Could not find a picture/);
  assert.ok(Date.now() - started < 1500, 'the whole search stops at its deadline');
  assert.deepEqual(readdirSync(dir), []);
}));

test('findImage refuses a public name that resolves to a private address', () => withDir(async (dir) => {
  const fetched = [];
  const lookupFn = async (host) => (host === '127.0.0.1.nip.io'
    ? [{ address: '127.0.0.1', family: 4 }]
    : [{ address: '93.184.216.34', family: 4 }]);
  const fetchFn = async (url) => {
    fetched.push(url);
    if (url.startsWith('https://www.bing.com/images/search')) {
      return textResponse(BING_HTML(['https://127.0.0.1.nip.io/secret.png', 'https://cdn.example.org/car.png']));
    }
    if (url === 'https://cdn.example.org/car.png') return bufferResponse(PNG_1PX, { type: 'image/png' });
    throw new Error(`unexpected URL ${url}`);
  };
  const r = await findImage({ query: 'car', dir, fetchFn, lookupFn });
  assert.equal(r.imageUrl, 'https://cdn.example.org/car.png');
  assert.equal(fetched.some((u) => u.includes('nip.io')), false, 'the private-resolving name is never fetched');
}));

test('findImage checks DNS on every redirect hop and refuses a private target', () => withDir(async (dir) => {
  const fetched = [];
  const lookupFn = async (host) => (host === '127.0.0.1.nip.io'
    ? [{ address: '127.0.0.1', family: 4 }]
    : [{ address: '93.184.216.34', family: 4 }]);
  const fetchFn = async (url) => {
    fetched.push(url);
    if (url.startsWith('https://www.bing.com/images/search')) {
      return textResponse(BING_HTML(['https://cdn.example.org/bounce.jpg']));
    }
    if (url === 'https://cdn.example.org/bounce.jpg') {
      return {
        ok: false, status: 302, statusText: 'Found', url: '',
        headers: { get: (name) => (String(name).toLowerCase() === 'location' ? 'https://127.0.0.1.nip.io/secret.png' : null) },
      };
    }
    if (url.startsWith('https://commons.wikimedia.org/')) return textResponse('{"query":{}}', { type: 'application/json' });
    throw new Error(`unexpected URL ${url}`);
  };
  await assert.rejects(findImage({ query: 'car', dir, fetchFn, lookupFn }), /Could not find a picture/);
  assert.equal(fetched.some((u) => u.includes('nip.io') || u.includes('secret.png')), false, 'the private redirect target is never fetched');
  assert.deepEqual(readdirSync(dir), []);
}));

test('findImage refuses a redirect hop that resolves to a private IPv6 or mapped address', () => withDir(async (dir) => {
  const lookupFn = async (host) => (host === 'evil.example'
    ? [{ address: '::ffff:127.0.0.1', family: 6 }, { address: 'fe80::1', family: 6 }]
    : [{ address: '93.184.216.34', family: 4 }]);
  const fetched = [];
  const fetchFn = async (url) => {
    fetched.push(url);
    if (url.startsWith('https://www.bing.com/images/search')) {
      return textResponse(BING_HTML(['https://evil.example/a.jpg']));
    }
    if (url.startsWith('https://commons.wikimedia.org/')) return textResponse('{"query":{}}', { type: 'application/json' });
    throw new Error(`unexpected URL ${url}`);
  };
  await assert.rejects(findImage({ query: 'car', dir, fetchFn, lookupFn }), /Could not find a picture/);
  assert.equal(fetched.includes('https://evil.example/a.jpg'), false);
  assert.deepEqual(readdirSync(dir), []);
}));

test('findImage throws a clear error when nothing usable is found, and rejects empty queries', () => withDir(async (dir) => {
  const fetchFn = async (url) => {
    if (url.startsWith('https://www.bing.com/images/search')) return textResponse('<html></html>');
    if (url.startsWith('https://commons.wikimedia.org/')) return textResponse('{"query":{}}', { type: 'application/json' });
    throw new Error('unexpected');
  };
  await assert.rejects(findImage({ query: 'unicorn tractor', dir, fetchFn }), /Could not find a picture for "unicorn tractor"/);
  await assert.rejects(findImage({ query: '   ', dir, fetchFn }), /Say what the picture|Describe the picture/);
}));
