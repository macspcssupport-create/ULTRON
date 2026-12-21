import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSearchQuery,
  compactQuery,
  parseBingResults,
  parseDuckDuckGoResults,
  parseDuckDuckGoLite,
  parseDuckDuckGoInstant,
  rankResults,
  searchWeb,
} from '../src/websearch.js';

function textResponse(text, { status = 200, statusText, type = 'text/html', headers = {}, url = '' } = {}) {
  const buf = Buffer.from(String(text), 'utf8');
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
        if (k === 'content-length') return extra['content-length'] ?? null;
        return extra[k] ?? null;
      },
    },
    body: { cancel: async () => {} },
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf,
  };
}

function redirectResponse(location, status = 302) {
  return {
    ok: false,
    status,
    statusText: 'Found',
    url: '',
    headers: { get: (name) => (String(name).toLowerCase() === 'location' ? location : null) },
    body: { cancel: async () => {} },
  };
}

const BING_HTML = `<!DOCTYPE html><html><body><ol id="b_results">
<li class="b_algo" data-id="1"><div class="b_tpcn"><h2 class=""><a href="https://www.lamborghini.com/en-en/models/temerario" h="ID=SERP"><strong>Lamborghini</strong> Temerario &amp; specs</a></h2></div>
<div class="b_caption"><p class="b_lineclamp2">The Temerario is a <strong>V8</strong> twin-turbo super sports car &mdash; 10,000 rpm.</p></div></li>
<li class="b_algo b_vtl_deeplinks" data-id="2"><h2><a href="https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM6Ly9lbi53aWtpcGVkaWEub3JnL3dpa2kvTGFtYm9yZ2hpbmkuVGVtZXJhcmlv&ntb=1">Wikipedia: Lamborghini Temerario</a></h2>
<p>Naming tradition, design and history.</p></li>
<li class="b_algo"><h2><a href="/relative/link">Relative link</a></h2><p>Skip me.</p></li>
<li class="b_algo"><h2><a href="javascript:alert(1)">Bad link</a></h2><p>Skip me too.</p></li>
<li class="b_algo"><h2><a href="https://www.lamborghini.com/en-en/models/temerario">Duplicate</a></h2><p>Same URL as the first.</p></li>
<li class="b_algo"><h2><a href="https://bad.example/page&#x110000;ok">&#x110000; Bad entity &#39;title&#39;</a></h2><p>Still works &#xD800; after a bad entity.</p></li>
</ol></body></html>`;

const DDG_HTML = `<html><body>
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FLamborghini_Temerario&amp;rut=abc">Lamborghini Temerario - Wikipedia</a></h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FLamborghini_Temerario">The <b>Temerario</b> is the successor &amp; heir of the Hurac&aacute;n.</a>
  </div>
</div>
<div class="result results_links">
  <h2 class="result__title"><a class="result__a" href="https://www.lamborghini.com/en-en/models/temerario">Official page</a></h2>
  <div class="result__snippet">V8 twin-turbo &amp; 10,000 rpm &mdash; official specs.</div>
</div>
<div class="result results_links">
  <h2><a class="result__a" href="javascript:void(0)">Bad</a></h2>
  <div class="result__snippet">No link.</div>
</div>
<div class="result results_links">
  <h2><a class="result__a" href="/relative">Relative</a></h2>
  <div class="result__snippet">No host.</div>
</div>
<div class="result results_links">
  <h2><a class="result__a" href="https://en.wikipedia.org/wiki/Lamborghini_Temerario">Duplicate title</a></h2>
  <div class="result__snippet">Duplicate URL.</div>
</div>
</body></html>`;

const DDG_LITE_HTML = `<html><body><table>
<tr><td>1.&nbsp;</td><td><a rel="nofollow" href="https://www.lamborghini.com/en-en/models/temerario" class='result-link'>Lamborghini Temerario</a></td></tr>
<tr><td>&nbsp;</td><td class='result-snippet'>The new <b>V8</b> hybrid supercar &amp; 10,000 rpm.</td></tr>
<tr><td>2.&nbsp;</td><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fen.wikipedia.org%2Fwiki%2FLamborghini_Temerario&amp;rut=abc" class='result-link'>Lamborghini Temerario - Wikipedia</a></td></tr>
<tr><td>&nbsp;</td><td class='result-snippet'>Overview &mdash; naming, design and history.</td></tr>
<tr><td>3.&nbsp;</td><td><a rel="nofollow" href="javascript:alert(1)" class='result-link'>Bad link</a></td></tr>
<tr><td>4.&nbsp;</td><td><a href="/relative" class='result-link'>Relative</a></td></tr>
<tr><td>5.&nbsp;</td><td><a rel="nofollow" href="https://www.lamborghini.com/en-en/models/temerario" class='result-link'>Duplicate</a></td></tr>
</table></body></html>`;

test('parseDuckDuckGoLite reads result links and snippets, unwraps redirects and skips bad or duplicate links', () => {
  const out = parseDuckDuckGoLite(DDG_LITE_HTML);
  assert.equal(out.length, 2);
  assert.equal(out[0].title, 'Lamborghini Temerario');
  assert.equal(out[0].url, 'https://www.lamborghini.com/en-en/models/temerario');
  assert.equal(out[0].snippet, 'The new V8 hybrid supercar & 10,000 rpm.');
  assert.equal(out[1].title, 'Lamborghini Temerario - Wikipedia');
  assert.equal(out[1].url, 'https://en.wikipedia.org/wiki/Lamborghini_Temerario');
  assert.equal(out[1].snippet, 'Overview — naming, design and history.');
  assert.deepEqual(parseDuckDuckGoLite(''), []);
  assert.deepEqual(parseDuckDuckGoLite(null), []);
});

test('cleanSearchQuery trims, collapses spaces, caps length and rejects empty text', () => {
  assert.equal(cleanSearchQuery('  lamborghini   temerario \n specs '), 'lamborghini temerario specs');
  assert.equal(cleanSearchQuery('x'.repeat(300)).length, 200);
  assert.throws(() => cleanSearchQuery('   '), /Say what to search for/);
  assert.throws(() => cleanSearchQuery(null), /Say what to search for/);
});

test('parseBingResults reads organic results, decodes tracker links and entities, and skips bad links', () => {
  const out = parseBingResults(BING_HTML);
  assert.equal(out.length, 3);
  assert.equal(out[0].title, 'Lamborghini Temerario & specs');
  assert.equal(out[0].url, 'https://www.lamborghini.com/en-en/models/temerario');
  assert.equal(out[0].snippet, 'The Temerario is a V8 twin-turbo super sports car — 10,000 rpm.');
  assert.equal(out[1].title, 'Wikipedia: Lamborghini Temerario');
  assert.equal(out[1].url, 'https://en.wikipedia.org/wiki/Lamborghini.Temerario');
  assert.equal(out[1].snippet, 'Naming tradition, design and history.');
  assert.match(out[2].title, /^' Bad entity 'title'|^Bad entity 'title'/);
  assert.equal(out[2].snippet, 'Still works after a bad entity.');
  assert.equal(out.some((r) => /javascript:|relative|Duplicate/.test(r.title) || r.url.includes('/relative/')), false);
  assert.deepEqual(parseBingResults(''), []);
  assert.deepEqual(parseBingResults(null), []);
});

test('parseBingResults reads protocol-relative and root-relative Bing tracker links', () => {
  const enc = (u) => Buffer.from(u, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const target = 'https://example.com/real page';
  const html = `<ol>
  <li class="b_algo"><h2><a href="//www.bing.com/ck/a?!&&p=x&u=a1${enc(target)}">One</a></h2><p>First result.</p></li>
  <li class="b_algo"><h2><a href="/ck/a?!&&p=y&u=a1${enc('https://example.org/two')}">Two</a></h2><p>Second result.</p></li>
  <li class="b_algo"><h2><a href="/relative/link">Relative</a></h2><p>Skip.</p></li>
  </ol>`;
  const out = parseBingResults(html);
  assert.deepEqual(out.map((r) => r.url), ['https://example.com/real%20page', 'https://example.org/two']);
});

test('parseBingResults clips long titles and snippets without splitting an emoji', () => {
  const title = `${'😀'.repeat(80)} END`;
  const snippet = `${'🎬'.repeat(500)} END`;
  const html = `<ol><li class="b_algo"><h2><a href="https://example.com/x">${title}</a></h2><p>${snippet}</p></li></ol>`;
  const out = parseBingResults(html);
  assert.equal(out.length, 1);
  assert.equal(/[\uD800-\uDBFF]$/.test(out[0].title), false, 'title does not end on a lone high surrogate');
  assert.equal(/[\uD800-\uDFFF]/.test(out[0].snippet), true, 'astral emoji pairs are kept intact');
  assert.equal(/[\uD800-\uDBFF]$/.test(out[0].snippet), false, 'snippet does not end on a lone high surrogate');
});

test('parseDuckDuckGoResults unwraps redirect links, reads snippets and skips unsafe or duplicate links', () => {
  const out = parseDuckDuckGoResults(DDG_HTML);
  assert.equal(out.length, 2);
  assert.equal(out[0].title, 'Lamborghini Temerario - Wikipedia');
  assert.equal(out[0].url, 'https://en.wikipedia.org/wiki/Lamborghini_Temerario');
  assert.equal(out[0].snippet, 'The Temerario is the successor & heir of the Huracán.');
  assert.equal(out[1].title, 'Official page');
  assert.equal(out[1].url, 'https://www.lamborghini.com/en-en/models/temerario');
  assert.equal(out[1].snippet, 'V8 twin-turbo & 10,000 rpm — official specs.');
  assert.equal(out.some((r) => /^Bad$|^Relative$|Duplicate/.test(r.title)), false);
  assert.deepEqual(parseDuckDuckGoResults(''), []);
});

test('parseDuckDuckGoInstant reads the abstract and grouped related topics', () => {
  const json = {
    Heading: 'Quantum entanglement',
    AbstractText: 'Quantum entanglement is a physical phenomenon.',
    AbstractURL: 'https://en.wikipedia.org/wiki/Quantum_entanglement',
    RelatedTopics: [
      { FirstURL: 'https://duckduckgo.com/Concurrence_(quantum_computing)', Text: 'Concurrence - In quantum information science.' },
      { Name: 'Group', Topics: [
        { FirstURL: 'https://duckduckgo.com/Bell_test', Text: 'Bell test - A Bell test is a real experiment.' },
        { FirstURL: 'https://duckduckgo.com/Bell_test', Text: 'Bell test duplicate' },
        { FirstURL: 'javascript:alert(1)', Text: 'Bad link - skipped' },
      ] },
    ],
  };
  const out = parseDuckDuckGoInstant(json);
  assert.deepEqual(out.map((r) => r.url), [
    'https://en.wikipedia.org/wiki/Quantum_entanglement',
    'https://duckduckgo.com/Concurrence_(quantum_computing)',
    'https://duckduckgo.com/Bell_test',
  ]);
  assert.equal(out[0].title, 'Quantum entanglement');
  assert.equal(out[2].title, 'Bell test');
  assert.equal(out[2].snippet, 'Bell test - A Bell test is a real experiment.');
  // An abstract with no link still gives one readable answer.
  const solo = parseDuckDuckGoInstant({ AbstractText: 'Water is wet.', Heading: 'Water' });
  assert.equal(solo.length, 1);
  assert.match(solo[0].url, /^https:\/\/duckduckgo\.com\/\?q=Water$/);
  assert.deepEqual(parseDuckDuckGoInstant(null), []);
});

test('compactQuery turns natural questions into a few keywords', () => {
  assert.equal(compactQuery('price of the Lamborghini Temerario in the USA'), 'lamborghini temerario price');
  assert.equal(compactQuery('latest news on artificial intelligence'), 'artificial intelligence news');
  assert.equal(compactQuery('2025 Lamborghini Temerario horsepower top speed'), 'lamborghini temerario');
  assert.equal(compactQuery('Lamborghini Temerario MSRP'), 'lamborghini temerario');
  assert.equal(compactQuery('Lamborghini Temerario'), '');
  assert.equal(compactQuery('weather'), '');
});

test('compactQuery keeps versions, prices and search operators, and drops bare years', () => {
  assert.equal(compactQuery('python 3.13 release notes'), 'python 3.13 release');
  assert.equal(compactQuery('best laptop under $1000'), 'laptop under 1000');
  assert.equal(compactQuery('best laptop under $1,250'), 'laptop under 1250');
  assert.equal(compactQuery('best laptop under 1000'), 'laptop under 1000');
  assert.equal(compactQuery('site:youtube.com careers'), '', 'site: queries must not be rewritten');
  assert.equal(compactQuery('inurl:careers youtube'), '', 'inurl: queries must not be rewritten');
  assert.equal(compactQuery('"best laptop" under 1000'), '', 'quoted phrases must not be rewritten');
});

test('rankResults does not let filler words lift an off-topic page above the real topic', () => {
  const results = [
    { title: 'BEST Definition & Meaning - Merriam-Webster', url: 'https://www.merriam-webster.com/dictionary/best', snippet: 'best adjective, adverb (HIGHEST QUALITY).' },
    { title: 'Laptops & Notebook Computers - Best Buy', url: 'https://www.bestbuy.com/site/computers-pcs/laptop-computers/abcat0502000.c', snippet: 'Shop laptops, notebooks and 2-in-1 computers.' },
  ];
  const ranked = rankResults(results, 'best laptop under $1000');
  assert.match(ranked[0].url, /bestbuy\.com/, 'the laptop page ranks above the dictionary page for "best"');
  assert.match(ranked[1].title, /BEST Definition/);
});

test('searchWeb does not ask Bing again with a shortened query when sir used a site: operator', async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    if (String(url) === 'https://lite.duckduckgo.com/lite/') return textResponse('<html>no results</html>');
    if (String(url).startsWith('https://www.bing.com/')) {
      return textResponse('<ol><li class="b_algo"><h2><a href="https://www.youtube.com/about/careers/">YouTube Careers</a></h2><p>Jobs at YouTube.</p></li></ol>');
    }
    if (String(url).startsWith('https://en.wikipedia.org/')) return textResponse(JSON.stringify({ query: { search: [] } }), { type: 'application/json' });
    throw new Error(`unexpected ${url}`);
  };
  const r = await searchWeb({ query: 'site:youtube.com careers', fetchFn });
  assert.equal(r.engine, 'bing');
  assert.equal(r.results[0].url, 'https://www.youtube.com/about/careers/');
  const bingCalls = calls.filter((u) => u.startsWith('https://www.bing.com/'));
  assert.equal(bingCalls.length, 1, 'Bing gets the query once, unchanged');
  assert.match(bingCalls[0], /q=site%3Ayoutube\.com%20careers/);
});

test('searchWeb uses DuckDuckGo Lite first and does not call later engines when it has results', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return textResponse(DDG_LITE_HTML);
  };
  const r = await searchWeb({ query: '  Lamborghini   Temerario ', fetchFn });
  assert.equal(r.engine, 'duckduckgo-lite');
  assert.equal(r.query, 'Lamborghini Temerario');
  assert.equal(r.results.length, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://lite.duckduckgo.com/lite/');
  assert.equal(calls[0].opts.method, 'POST');
  assert.match(String(calls[0].opts.body), /^q=Lamborghini%20Temerario$/);
  assert.match(calls[0].opts.headers['User-Agent'], /Mozilla/);
  assert.equal(calls[0].opts.redirect, 'manual');
});

test('searchWeb falls back to Bing when DuckDuckGo Lite has no results', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (String(url) === 'https://lite.duckduckgo.com/lite/') return textResponse('<html>no results</html>');
    if (String(url).startsWith('https://www.bing.com/')) return textResponse(BING_HTML);
    if (String(url).startsWith('https://en.wikipedia.org/w/api.php')) return textResponse(JSON.stringify({ query: { search: [] } }), { type: 'application/json' });
    throw new Error(`unexpected ${url}`);
  };
  const r = await searchWeb({ query: 'Lamborghini Temerario', fetchFn, limit: 2 });
  assert.equal(r.engine, 'bing');
  assert.equal(r.results.length, 2);
  assert.equal(calls.length, 3);
  assert.match(calls[1].url, /^https:\/\/www\.bing\.com\/search\?q=Lamborghini%20Temerario/);
  assert.match(calls[2].url, /^https:\/\/en\.wikipedia\.org\/w\/api\.php\?action=query&list=search&srsearch=Lamborghini%20Temerario&format=json/);
});

test('searchWeb retries Bing with a short keyword query when the first results match only one word', async () => {
  const degraded = '<ol id="b_results"><li class="b_algo"><h2><a href="https://www.lamborghini.com/en-en">Lamborghini Models</a></h2><p>All models.</p></li><li class="b_algo"><h2><a href="https://www.lamborghini.com/dealers">Lamborghini Dealers</a></h2><p>Find a dealer.</p></li></ol>';
  const good = '<ol id="b_results"><li class="b_algo"><h2><a href="https://www.caranddriver.com/lamborghini/temerario">2027 Lamborghini Temerario Review, Pricing</a></h2><p>See the Temerario price and specs.</p></li></ol>';
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    if (String(url) === 'https://lite.duckduckgo.com/lite/') return textResponse('<html>nothing</html>');
    if (String(url).startsWith('https://www.bing.com/')) return textResponse(String(url).includes('q=lamborghini%20temerario%20price') ? good : degraded);
    if (String(url).startsWith('https://en.wikipedia.org/')) return textResponse(JSON.stringify({ query: { search: [] } }), { type: 'application/json' });
    throw new Error(`unexpected ${url}`);
  };
  const r = await searchWeb({ query: 'price of the Lamborghini Temerario in the USA', fetchFn });
  assert.equal(r.engine, 'bing');
  assert.equal(r.results[0].url, 'https://www.caranddriver.com/lamborghini/temerario');
  assert.ok(calls.some((u) => u.includes('q=lamborghini%20temerario%20price')), 'Bing was asked again with the short keyword form');
});

test('searchWeb merges Bing and Wikipedia results and ranks pages that match more query words first', async () => {
  const generic = '<ol id="b_results"><li class="b_algo"><h2><a href="https://www.lamborghini.com/en-en">Lamborghini Models</a></h2><p>All models from Lamborghini.</p></li><li class="b_algo"><h2><a href="https://www.lamborghini.com/dealers">Lamborghini Dealers</a></h2><p>Find a Lamborghini dealer.</p></li></ol>';
  const wikiSearch = { query: { search: [{ title: 'Lamborghini Temerario', snippet: '<span class="searchmatch">Lamborghini</span> <span class="searchmatch">Temerario</span> is a sports car.' }] } };
  const wikiPage = { query: { pages: { 1: { title: 'Lamborghini Temerario', extract: 'The Lamborghini Temerario is a sports car made by Lamborghini. Its V8 engine produces 789 hp and the top speed is 343 km/h. The car was first shown in 2024.' } } } };
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    if (String(url) === 'https://lite.duckduckgo.com/lite/') return textResponse('<html>nothing</html>');
    if (String(url).startsWith('https://www.bing.com/')) return textResponse(generic);
    if (String(url).includes('list=search')) return textResponse(JSON.stringify(wikiSearch), { type: 'application/json' });
    if (String(url).includes('prop=extracts')) return textResponse(JSON.stringify(wikiPage), { type: 'application/json' });
    throw new Error(`unexpected ${url}`);
  };
  const r = await searchWeb({ query: 'Lamborghini Temerario horsepower top speed', fetchFn, limit: 4 });
  assert.equal(r.engine, 'bing+wikipedia');
  assert.equal(r.results[0].url, 'https://en.wikipedia.org/wiki/Lamborghini_Temerario', 'the page that matches four query words ranks above the generic Bing pages');
  assert.match(r.results[0].snippet, /789 hp and the top speed is 343 km\/h/);
  assert.equal(r.results.length, 3);
  assert.ok(r.results.slice(1).every((x) => x.url.includes('lamborghini.com')));
  assert.equal(calls.filter((u) => u.includes('en.wikipedia.org')).length, 2, 'one Wikipedia search plus one extract for the top article');
});

test('searchWeb falls back to DuckDuckGo HTML when Lite and Bing give nothing', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url: String(url), method: opts.method });
    if (String(url) === 'https://lite.duckduckgo.com/lite/') return textResponse('<html></html>');
    if (String(url).startsWith('https://www.bing.com/')) return textResponse('<html><ol id="b_results"></ol></html>');
    if (String(url).startsWith('https://en.wikipedia.org/')) return textResponse(JSON.stringify({ query: { search: [] } }), { type: 'application/json' });
    if (String(url) === 'https://html.duckduckgo.com/html/') {
      assert.equal(opts.method, 'POST');
      assert.match(String(opts.body), /^q=Lamborghini%20Temerario&kl=us-en$/);
      return textResponse(DDG_HTML);
    }
    throw new Error(`unexpected ${url}`);
  };
  const r = await searchWeb({ query: 'Lamborghini Temerario', fetchFn, limit: 1 });
  assert.equal(r.engine, 'duckduckgo');
  assert.equal(r.results.length, 1);
  assert.equal(calls.length, 4);
});

test('searchWeb falls back to the DuckDuckGo Instant Answer API when the HTML pages give nothing', async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    if (String(url) === 'https://lite.duckduckgo.com/lite/') return textResponse('<html>no results</html>');
    if (String(url).startsWith('https://www.bing.com/')) return textResponse('<html>no results</html>');
    if (String(url).startsWith('https://en.wikipedia.org/')) return textResponse(JSON.stringify({ query: { search: [] } }), { type: 'application/json' });
    if (String(url) === 'https://html.duckduckgo.com/html/') return textResponse('<html>anomaly page</html>');
    if (String(url).startsWith('https://api.duckduckgo.com/')) {
      return textResponse(JSON.stringify({
        Heading: 'Quantum entanglement',
        AbstractText: 'Quantum entanglement is a physical phenomenon.',
        AbstractURL: 'https://en.wikipedia.org/wiki/Quantum_entanglement',
        RelatedTopics: [{ FirstURL: 'https://duckduckgo.com/Bell_test', Text: 'Bell test - An experiment.' }],
      }), { type: 'application/json' });
    }
    throw new Error(`unexpected ${url}`);
  };
  const r = await searchWeb({ query: 'quantum entanglement', fetchFn });
  assert.equal(r.engine, 'duckduckgo-instant');
  assert.equal(r.results.length, 2);
  assert.equal(calls.length, 5);
  assert.match(calls[4], /^https:\/\/api\.duckduckgo\.com\/\?q=quantum%20entanglement&format=json&no_html=1&skip_disambig=1$/);
});

test('searchWeb reports every engine reason when nothing is found, and caps the limit at 10', async () => {
  const fetchFn = async (url) => {
    if (String(url).startsWith('https://www.bing.com/')) return textResponse('busy', { status: 503, statusText: 'Service Unavailable' });
    return textResponse('<html>nothing here</html>');
  };
  await assert.rejects(
    searchWeb({ query: 'unicorn tractor', fetchFn }),
    (err) => /Could not find web results for "unicorn tractor"/.test(err.message)
      && /DuckDuckGo Lite: no results/.test(err.message)
      && /Bing: HTTP 503 Service Unavailable/.test(err.message)
      && /Wikipedia: /.test(err.message)
      && /DuckDuckGo: no results/.test(err.message),
  );
  // limit is clamped to 10 at most.
  const many = Array.from({ length: 20 }, (_, i) => `<li class="b_algo"><h2><a href="https://example.com/p${i}">Page ${i}</a></h2><p>Snippet ${i}</p></li>`).join('');
  const r = await searchWeb({ query: 'pages', limit: 50, fetchFn: async () => textResponse(`<ol>${many}</ol>`) });
  assert.equal(r.results.length, 10);
});

test('searchWeb refuses redirects away from the search hosts and follows same-host redirects', async () => {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(String(url));
    if (String(url).startsWith('https://www.bing.com/search')) return redirectResponse('https://evil.example/steal');
    return textResponse('<html>nothing</html>');
  };
  await assert.rejects(searchWeb({ query: 'car', fetchFn }), /Could not find web results/);
  assert.equal(calls.some((u) => u.includes('evil.example')), false, 'the off-host redirect target is never fetched');
  assert.ok(calls.some((u) => /bing\.com/.test(u)), 'Bing was tried and its bad redirect was refused');

  const seen = [];
  let bingCalls = 0;
  const okFetch = async (url) => {
    seen.push(String(url));
    if (String(url).startsWith('https://www.bing.com/search') && bingCalls++ === 0) return redirectResponse('https://www.bing.com/search?q=car&form=QBLH');
    if (String(url).startsWith('https://www.bing.com/search')) return textResponse(BING_HTML);
    return textResponse('<html>nothing</html>');
  };
  const r = await searchWeb({ query: 'car', fetchFn: okFetch });
  assert.equal(r.engine, 'bing');
  assert.equal(bingCalls, 2, 'the same-host redirect was followed once');
});

test('searchWeb caps the page size so a huge response cannot blow memory', async () => {
  const big = new Uint8Array(1024 * 1024);
  big.fill(65);
  let calls = 0;
  const fetchFn = async (url) => {
    calls += 1;
    if (String(url) === 'https://lite.duckduckgo.com/lite/') {
      let reads = 0;
      return {
        ok: true, status: 200, statusText: 'OK', url: '',
        headers: { get: () => null },
        body: { getReader: () => ({ async read() { return reads++ < 2 ? { done: false, value: big } : { done: true }; }, async cancel() {}, releaseLock() {} }) },
      };
    }
    if (String(url).startsWith('https://www.bing.com/')) return textResponse(BING_HTML);
    throw new Error('unexpected');
  };
  const r = await searchWeb({ query: 'car', fetchFn });
  assert.equal(r.engine, 'bing');
  assert.equal(calls, 3, 'the oversized DuckDuckGo Lite page is dropped and the next engines run');
  assert.match(r.results[0].url, /lamborghini/);
});

test('searchWeb stops at once when sir cancels and respects the overall deadline', async () => {
  const ac = new AbortController();
  let calls = 0;
  const hangingFetch = (url, { signal } = {}) => {
    calls += 1;
    return new Promise((_, reject) => {
      if (signal?.aborted) return reject(signal.reason || new Error('aborted'));
      signal?.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true });
    });
  };
  await assert.rejects(searchWeb({ query: 'slow car', fetchFn: hangingFetch, timeoutMs: 80 }), /timed out|Could not find web results/i);
  assert.equal(calls, 1, 'no later engine starts when no time is left');

  const ac2 = new AbortController();
  let calls2 = 0;
  const fetch2 = (url, opts = {}) => {
    calls2 += 1;
    setTimeout(() => ac2.abort(), 20);
    return new Promise((_, reject) => {
      if (opts.signal?.aborted) return reject(opts.signal.reason || new Error('aborted'));
      opts.signal?.addEventListener('abort', () => reject(opts.signal.reason || new Error('aborted')), { once: true });
    });
  };
  const started = Date.now();
  await assert.rejects(searchWeb({ query: 'cancel me', fetchFn: fetch2, signal: ac2.signal }), /Stopped/);
  assert.ok(Date.now() - started < 1000);
  assert.equal(calls2, 1, 'no fallback engine after a cancel');

  const ac3 = new AbortController();
  ac3.abort();
  await assert.rejects(searchWeb({ query: 'already stopped', fetchFn: hangingFetch, signal: ac3.signal }), /Stopped/);
  assert.equal(calls, 1, 'a stopped search makes no request at all');
});
