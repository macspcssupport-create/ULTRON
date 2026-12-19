// A stand-in for Ollama on a random loopback port, shared by the local-brain tests.
import http from 'node:http';

export function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

// What POST /api/show says about a model unless a test says otherwise: it calls tools
// natively and holds 32K tokens.
export const SHOW = { capabilities: ['completion', 'tools'], model_info: { 'general.architecture': 'qwen2', 'qwen2.context_length': 32768 } };

export function fakeOllama(handlers = {}) {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ method: req.method, url: req.url, body });
    const h = handlers[`${req.method} ${req.url}`];
    if (h) return h(req, res, body);
    if (req.url === '/api/version') return send(res, 200, { version: '0.12.6' });
    if (req.method === 'POST' && req.url === '/api/show') return send(res, 200, SHOW);
    if (req.url === '/api/tags') {
      return send(res, 200, { models: [
        { name: 'qwen2.5:7b', model: 'qwen2.5:7b', size: 4683087332, details: { parameter_size: '7.6B' } },
        { name: 'llama3.2:3b', model: 'llama3.2:3b', size: 2019393189, details: { parameter_size: '3.2B' } },
        { name: 'phi3:mini', model: 'phi3:mini', size: 2176178913, details: { parameter_size: '3.8B' } },
      ] });
    }
    if (req.url === '/api/ps') {
      return send(res, 200, { models: [
        { name: 'qwen2.5:7b', size: 6e9, size_vram: 6e9 },
        { name: 'llama3.2:3b', size: 3e9, size_vram: 1e9 },
        { name: 'phi3:mini', size: 3e9, size_vram: 0 },
      ] });
    }
    return send(res, 404, { error: 'not found' });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      base: `http://127.0.0.1:${server.address().port}`,
      seen,
      chats: () => seen.filter((r) => r.url === '/api/chat').map((r) => r.body),
      close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }),
    }));
  });
}

export const ndjson = (res, lines, { end = true } = {}) => {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
  for (const l of lines) res.write(`${JSON.stringify(l)}\n`);
  if (end) res.end();
};
export const part = (content) => ({ model: 'qwen2.5:7b', message: { role: 'assistant', content }, done: false });
export const last = { model: 'qwen2.5:7b', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 42, eval_count: 7 };

// The closing line of an answer, with its token counts.
export const finish = (prompt = 42, out = 7) => ({ ...last, prompt_eval_count: prompt, eval_count: out });

// A chunk with native tool calls, as Ollama streams them. Each call is [name, args]
// or [name, args, id].
export const callPart = (...calls) => ({
  model: 'qwen2.5:7b',
  message: {
    role: 'assistant',
    content: '',
    tool_calls: calls.map(([name, args, id], index) => ({ ...(id ? { id } : {}), function: { index, name, arguments: args } })),
  },
  done: false,
});

// A whole answer that calls tools natively (no words).
export const callStep = (...calls) => [callPart(...calls), finish()];

// A whole answer that calls a tool the prompt-protocol way, written in its text.
export const textCallStep = (name, args, before = '') => [part(`${before}<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`), finish()];

// Answers successive POST /api/chat requests from a script: each step is a list of
// stream lines, a string (a plain answer) or a handler (req, res, body). The last step
// repeats once the script runs out.
export function scripted(steps) {
  let n = 0;
  return (req, res, body) => {
    const step = steps[Math.min(n, steps.length - 1)];
    n += 1;
    if (typeof step === 'function') return step(req, res, body);
    if (typeof step === 'string') return ndjson(res, [part(step), last]);
    return ndjson(res, step);
  };
}
