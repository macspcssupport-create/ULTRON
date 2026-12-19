import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEventMapper, trimOutput, toolResultText, toolResultImages, MAX_OUTPUT } from '../src/events.js';

// Fixtures follow the Agent SDK message shapes (sdk.d.ts: SDKSystemMessage,
// SDKPartialAssistantMessage, SDKAssistantMessage, SDKUserMessage, SDKResult*).

test('init message gives the session id', () => {
  const map = createEventMapper();
  assert.deepEqual(
    map({ type: 'system', subtype: 'init', session_id: 's-1', model: 'claude-opus-5-5', tools: [], cwd: '/x' }),
    [{ type: 'session', sessionId: 's-1', model: 'claude-opus-5-5' }],
  );
});

test('streamed text arrives as deltas and is not repeated by the full message', () => {
  const map = createEventMapper();
  assert.deepEqual(map({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm1' } } }), []);
  assert.deepEqual(
    map({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Yes, sir.' } } }),
    [{ type: 'text', delta: 'Yes, sir.' }],
  );
  const full = map({
    type: 'assistant', parent_tool_use_id: null, session_id: 's-1',
    message: { id: 'm1', content: [{ type: 'text', text: 'Yes, sir.' }] },
  });
  assert.deepEqual(full, []);
});

test('text that never streamed is sent whole', () => {
  const map = createEventMapper();
  const out = map({
    type: 'assistant', parent_tool_use_id: null, session_id: 's-1',
    message: { id: 'm2', content: [{ type: 'text', text: 'Done, sir.' }] },
  });
  assert.deepEqual(out, [{ type: 'text', delta: 'Done, sir.' }]);
});

test('tool calls start from the assistant message and end from the tool result', () => {
  const map = createEventMapper();
  const start = map({
    type: 'assistant', parent_tool_use_id: null, session_id: 's-1',
    message: { id: 'm3', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ffmpeg -version' } }] },
  });
  assert.deepEqual(start, [{ type: 'tool_start', id: 'tu1', name: 'Bash', input: { command: 'ffmpeg -version' }, sub: false }]);
  const end = map({
    type: 'user', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'ffmpeg version 7.1' }], is_error: false }] },
  });
  assert.deepEqual(end, [{ type: 'tool_end', id: 'tu1', name: 'Bash', isError: false, output: 'ffmpeg version 7.1' }]);
});

test('subagent text is skipped but its tool calls are shown as sub-steps', () => {
  const map = createEventMapper();
  assert.deepEqual(
    map({ type: 'stream_event', parent_tool_use_id: 'tuX', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'inner' } } }),
    [],
  );
  const out = map({
    type: 'assistant', parent_tool_use_id: 'tuX', session_id: 's-1',
    message: { id: 'm4', content: [{ type: 'text', text: 'inner' }, { type: 'tool_use', id: 'tu2', name: 'WebSearch', input: { query: 'CPI date' } }] },
  });
  assert.deepEqual(out, [{ type: 'tool_start', id: 'tu2', name: 'WebSearch', input: { query: 'CPI date' }, sub: true }]);
});

test('long tool output is trimmed and images are named', () => {
  const map = createEventMapper();
  map({ type: 'assistant', parent_tool_use_id: null, session_id: 's', message: { id: 'm5', content: [{ type: 'tool_use', id: 'tu3', name: 'Read', input: {} }] } });
  const [ev] = map({
    type: 'user', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu3', content: [{ type: 'text', text: 'x'.repeat(5000) }, { type: 'image', source: {} }] }] },
  });
  assert.equal(ev.output.length <= 2001 + '\n[image]'.length, true);
  assert.equal(ev.output.endsWith('[image]'), true);
  assert.equal(ev.isError, false);
});

test('tool result pictures ride along as image blocks, and only safe base64 ones', () => {
  assert.deepEqual(toolResultImages([
    { type: 'image', data: 'QUJD', mimeType: 'image/png' },
    { type: 'text', text: 'Saved.' },
    { type: 'image', data: 'REVG', media_type: 'image/jpeg' },
    { type: 'image', data: 'aGk=' },
  ]), [
    { data: 'QUJD', mimeType: 'image/png' },
    { data: 'REVG', mimeType: 'image/jpeg' },
  ], 'at most two pictures, with a default type');
  assert.deepEqual(toolResultImages([
    { type: 'image', data: 'not base64!' },
    { type: 'image', data: 'QUJD', mimeType: 'image/svg+xml' },
    { type: 'image', source: {} },
    { type: 'image', data: `QUJD${'A'.repeat(4 * 1024 * 1024)}` },
  ]), [{ data: 'QUJD', mimeType: 'image/jpeg' }], 'bad data and unsafe types are dropped');
  assert.deepEqual(toolResultImages('plain text'), []);
  assert.deepEqual(toolResultImages([{ type: 'image', data: 'QUJD', mimeType: 'image/webp' }, { type: 'image', data: 'REVG' }, { type: 'image', data: 'R0hJ' }]), [
    { data: 'QUJD', mimeType: 'image/webp' },
    { data: 'REVG', mimeType: 'image/jpeg' },
  ]);

  const map = createEventMapper();
  map({ type: 'assistant', parent_tool_use_id: null, session_id: 's', message: { id: 'm-img', content: [{ type: 'tool_use', id: 'tu-img', name: 'mcp__ultron__generate_image', input: { prompt: 'a car' } }] } });
  const [ev] = map({
    type: 'user', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-img', content: [{ type: 'text', text: 'Saved picture.' }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }], is_error: false }] },
  });
  assert.equal(ev.output, 'Saved picture.\n[image]');
  assert.deepEqual(ev.images, [{ data: 'QUJD', mimeType: 'image/png' }]);

  const plain = map({
    type: 'user', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-img', content: 'No picture.', is_error: false }] },
  });
  assert.equal('images' in plain[0], false, 'no images key when there is no picture');
});

test('screenshots and other tools never save their pictures in chat', () => {
  const map = createEventMapper();
  for (const [id, name] of [['tu-shot', 'mcp__ultron__computer'], ['tu-browser', 'mcp__ultron__browser_screenshot'], ['tu-read', 'Read']]) {
    map({ type: 'assistant', parent_tool_use_id: null, session_id: 's', message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input: {} }] } });
    const [ev] = map({
      type: 'user', parent_tool_use_id: null,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: 'Screen 1288x725.' }, { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' }], is_error: false }] },
    });
    assert.equal(ev.output, 'Screen 1288x725.\n[image]');
    assert.equal('images' in ev, false, `${name} keeps only the [image] marker`);
  }
});

test('the window\'s copy of tool output is the same trim for both brains', () => {
  assert.equal(MAX_OUTPUT, 2000);
  assert.equal(toolResultText([{ type: 'image', data: 'x' }, { type: 'text', text: 'Screen 1288x725.' }]), '[image]\nScreen 1288x725.');
  assert.equal(toolResultText('plain'), 'plain');
  assert.equal(trimOutput('short'), 'short');
  assert.equal(trimOutput(undefined), '');
  const long = trimOutput(`${'x'.repeat(3000)}\n[image]`);
  assert.equal(long, `${'x'.repeat(2000)}…\n[image]`);
});

test('a successful result reports cost and time', () => {
  const map = createEventMapper();
  assert.deepEqual(
    map({ type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.0421, duration_ms: 5300, num_turns: 3, session_id: 's' }),
    [{ type: 'done', costUsd: 0.0421, durationMs: 5300, turns: 3 }],
  );
});

test('not signed in: one friendly error, not the raw "/login" text twice (real engine sequence)', () => {
  const map = createEventMapper();
  const events = [
    ...map({
      type: 'assistant', parent_tool_use_id: null, session_id: 's', error: 'authentication_failed', is_api_error_message: true, api_error: 'no_credential',
      message: { id: 'db33', model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] },
    }),
    ...map({ type: 'result', subtype: 'success', is_error: true, api_error: 'no_credential', result: 'Not logged in · Please run /login', total_cost_usd: 0, duration_ms: 28, num_turns: 1, session_id: 's' }),
  ];
  const errors = events.filter((e) => e.type === 'error');
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'authentication_failed');
  assert.doesNotMatch(errors[0].message, /\/login/);
  assert.equal(events.at(-1).type, 'done');
});

test('failures become readable errors with a hint', () => {
  const map = createEventMapper();
  const auth = map({
    type: 'assistant', parent_tool_use_id: null, session_id: 's', error: 'authentication_failed',
    message: { id: 'm6', content: [{ type: 'text', text: 'Invalid API key' }] },
  });
  assert.equal(auth.length, 1);
  assert.equal(auth[0].type, 'error');
  assert.equal(auth[0].code, 'authentication_failed');
  assert.match(auth[0].message, /sign in|api key/i);

  const res = map({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'], total_cost_usd: 0, duration_ms: 10, num_turns: 1, session_id: 's' });
  assert.equal(res[0].type, 'error');
  assert.match(res[0].message, /boom/);
  assert.equal(res[1].type, 'done');
});

// ---- live token usage (shapes from sdk.d.ts: BetaRawMessageStreamEvent usage, SDKThinkingTokensMessage, ModelUsage)
test('each model request reports its input tokens live, including cache', () => {
  const map = createEventMapper();
  const out = map({
    type: 'stream_event', parent_tool_use_id: null, session_id: 's',
    event: { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 812, cache_read_input_tokens: 21000, cache_creation_input_tokens: 1500, output_tokens: 1 } } },
  });
  assert.deepEqual(out, [{ type: 'usage', phase: 'request', input: 812, cacheRead: 21000, cacheWrite: 1500, sub: false }]);
});

test('output tokens arrive when a message finishes; subagent usage is marked', () => {
  const map = createEventMapper();
  assert.deepEqual(
    map({ type: 'stream_event', parent_tool_use_id: null, session_id: 's', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 642 } } }),
    [{ type: 'usage', phase: 'output', output: 642, sub: false }],
  );
  assert.deepEqual(
    map({ type: 'stream_event', parent_tool_use_id: 'tu1', session_id: 's', event: { type: 'message_delta', delta: {}, usage: { output_tokens: 90 } } }),
    [{ type: 'usage', phase: 'output', output: 90, sub: true }],
  );
});

test('thinking token estimates stream live', () => {
  const map = createEventMapper();
  assert.deepEqual(
    map({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 1200, estimated_tokens_delta: 300, session_id: 's', uuid: 'u' }),
    [{ type: 'usage', phase: 'thinking', estimate: 1200 }],
  );
});

test('the final result gives exact totals across models before done', () => {
  const map = createEventMapper();
  map({ type: 'stream_event', parent_tool_use_id: null, session_id: 's', event: { type: 'message_start', message: { id: 'm1', usage: { input_tokens: 10, cache_read_input_tokens: 30000, cache_creation_input_tokens: 200 } } } });
  const out = map({
    type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: 0.0731, duration_ms: 4000, num_turns: 2, session_id: 's',
    modelUsage: {
      'claude-opus-5-5': { inputTokens: 900, outputTokens: 700, thinkingTokens: 300, cacheReadInputTokens: 52000, cacheCreationInputTokens: 2400, webSearchRequests: 0, costUSD: 0.07, contextWindow: 1000000, maxOutputTokens: 128000 },
      'claude-haiku-5-5': { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: 0.0031, contextWindow: 1000000, maxOutputTokens: 64000 },
    },
  });
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], {
    type: 'usage', phase: 'final',
    totals: { input: 1000, output: 750, thinking: 300, cacheRead: 52000, cacheWrite: 2400, costUsd: 0.0731, contextWindow: 1000000, context: 30210 },
  });
  assert.equal(out[1].type, 'done');
});

test('reasoning summaries stream as thoughts, once, and a helper\'s stay inside it', () => {
  const map = createEventMapper();
  const ev = (event, parent = null) => map({ type: 'stream_event', parent_tool_use_id: parent, event });
  ev({ type: 'message_start', message: { id: 'm9' } });
  assert.deepEqual(ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }), [{ type: 'thinking' }]);
  assert.deepEqual(ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Checking the Asia high' } }), [{ type: 'thought', delta: 'Checking the Asia high' }]);
  assert.deepEqual(ev({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } }), []);
  const full = map({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm9', content: [{ type: 'thinking', thinking: 'Checking the Asia high', signature: 'abc' }, { type: 'tool_use', id: 'tu1', name: 'Bash', input: {} }] } });
  assert.deepEqual(full.filter((e) => e.type === 'thought'), [], 'not repeated by the full message');
  assert.deepEqual(ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'inner' } }, 'tuX').filter((e) => e.type === 'thought'), []);
  assert.deepEqual(map({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm10', content: [{ type: 'thinking', thinking: 'Whole thought' }] } }), [{ type: 'thought', delta: 'Whole thought' }], 'never streamed: sent whole');
  assert.deepEqual(map({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm11', content: [{ type: 'thinking', thinking: '' }] } }), [], 'an empty (omitted) summary says nothing');
});

test('tool result blocks tolerate malformed or single-block shapes', () => {
  assert.equal(toolResultText(null), '');
  assert.equal(toolResultText(undefined), '');
  assert.equal(toolResultText(42), '');
  assert.equal(toolResultText({ type: 'text', text: 'single' }), 'single');
  assert.equal(toolResultText({ type: 'image' }), '[image]');
  assert.equal(toolResultText({}), '');
  assert.equal(toolResultText([null, undefined, {}, { type: 'text', text: 5 }, { type: 'image' }, { type: 'text', text: 'ok' }]), '[image]\nok');
});

test('head-and-tail trim keeps both ends, counts the cut, and preserves images', () => {
  const long = `HEAD\n${'x'.repeat(5000)}\nTAIL`;
  const cut = trimOutput(long, { headTail: true });
  assert.ok(cut.length <= MAX_OUTPUT, `kept inside the cap: ${cut.length}`);
  assert.ok(cut.startsWith('HEAD'));
  assert.ok(cut.endsWith('TAIL'));
  assert.match(cut, /chars cut/);
  const withImage = trimOutput(`START ${'y'.repeat(4000)} END\n[image]`, { headTail: true });
  assert.ok(withImage.length <= MAX_OUTPUT);
  assert.ok(withImage.startsWith('START'));
  assert.ok(withImage.includes('END'));
  assert.ok(withImage.endsWith('\n[image]'));
  assert.equal(trimOutput('short', { headTail: true }), 'short');
});

test('the event mapper keeps errors at the end of long tool output and handles bad shapes', () => {
  const map = createEventMapper();
  assert.deepEqual(map({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm-bad', content: null } }), []);
  map({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm-tool', content: [{ type: 'tool_use', id: 'tu-long', name: 'Bash', input: {} }] } });
  const [end] = map({
    type: 'user', parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-long', content: `start ${'z'.repeat(5000)} THE ERROR AT END`, is_error: true }] },
  });
  assert.equal(end.isError, true);
  assert.ok(end.output.length <= MAX_OUTPUT);
  assert.ok(end.output.startsWith('start'));
  assert.ok(end.output.includes('THE ERROR AT END'));
  assert.match(end.output, /chars cut/);
  const [odd] = map({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [null, { type: 'tool_result', tool_use_id: 'unknown', content: null }] } });
  assert.deepEqual(odd, { type: 'tool_end', id: 'unknown', name: 'tool', isError: false, output: '' });
  const out = map({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: 'one plain error', total_cost_usd: 0, duration_ms: 5, num_turns: 1 });
  assert.equal(out[0].type, 'error');
  assert.equal(out[0].message, 'one plain error');
  assert.equal(out[1].type, 'done');
});
