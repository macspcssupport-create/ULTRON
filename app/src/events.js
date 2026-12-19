// Turns Agent SDK messages into the small set of events Ultron's window draws.
// The window and the saved chat keep this much of a tool's output (the model got all of it).
export const MAX_OUTPUT = 2000;

const ERROR_HINTS = {
  authentication_failed: "Ultron couldn't sign in to Anthropic. Open Settings and sign in with your Anthropic Console account, or check the API key you pasted.",
  oauth_org_not_allowed: 'That sign-in is not allowed for this organization. Sign in again in Settings.',
  billing_error: 'Your Anthropic Console account is out of credits. Add credits at platform.claude.com under Billing.',
  rate_limit: 'Rate limit reached. Give it a minute and try again, sir.',
  overloaded: 'Claude is overloaded right now. Try again shortly, or pick another model in Settings.',
  model_not_found: 'That model is not available to your account. Pick another model in Settings.',
  account_on_hold: 'Your Anthropic account is on hold. Check platform.claude.com.',
  verification_required: 'Your Anthropic account needs verification. Check platform.claude.com.',
  max_output_tokens: 'The reply hit its length limit. Ask me to continue, sir.',
};

// A tool result's blocks as text; pictures become "[image]". Tolerates missing or odd shapes
// from older engines, so one empty block never hides the rest of a result.
export function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object' && !Array.isArray(content)) {
    if (content.type === 'text' && typeof content.text === 'string') return content.text;
    if (content.type === 'image') return '[image]';
    return '';
  }
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => {
      if (typeof b === 'string') return b;
      if (!b || typeof b !== 'object') return '';
      if (b.type === 'text') return typeof b.text === 'string' ? b.text : '';
      if (b.type === 'image') return '[image]';
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

const TOOL_IMAGE_MIME = /^image\/(?:png|jpe?g|webp|gif)$/i;
const MAX_TOOL_IMAGE_CHARS = 4 * 1024 * 1024; // about 3 MB of decoded image
// Only the picture tools save their pictures in the chat. Screen and browser screenshots
// stay a "[image]" line in the transcript so chats do not grow by megabytes per look.
const PICTURE_TOOLS = new Set(['mcp__ultron__generate_image', 'mcp__ultron__find_image', 'generate_image', 'find_image']);

// Pictures in a tool result, as the window draws them: [{ data, mimeType }]. Only
// inline base64 pictures of a safe image type are kept; anything else is ignored.
export function toolResultImages(content, max = 2) {
  const blocks = Array.isArray(content) ? content : content && typeof content === 'object' ? [content] : [];
  const out = [];
  for (const b of blocks) {
    if (out.length >= max) break;
    if (!b || typeof b !== 'object' || b.type !== 'image') continue;
    let data = b.data ?? b.source?.data;
    if (typeof data !== 'string') continue;
    data = data.trim();
    if (!data || data.length > MAX_TOOL_IMAGE_CHARS || !/^[A-Za-z0-9+/=\r\n]+$/.test(data)) continue;
    const given = b.mimeType ?? b.media_type ?? b.source?.media_type;
    const mimeType = typeof given === 'string' && TOOL_IMAGE_MIME.test(given) ? given.toLowerCase() : 'image/jpeg';
    out.push({ data, mimeType });
  }
  return out;
}

// The part of a tool's output the window shows and the chat keeps. Shared with the
// local brain, so both brains' tool cards look alike.
// The default keeps the old head-only contract; pass { headTail: true } to keep both
// ends of a long output (errors often sit at the end) with a clear count of what was cut.
export function trimOutput(text, { headTail = false } = {}) {
  const s = String(text ?? '');
  if (s.length <= MAX_OUTPUT) return s;
  const imageTail = s.endsWith('[image]') ? '\n[image]' : '';
  if (!headTail) return `${s.slice(0, MAX_OUTPUT)}…${imageTail}`;

  const imageCount = (s.match(/\[image\]/g) || []).length;
  const suffix = imageTail || (imageCount ? `\n[${imageCount} image${imageCount === 1 ? '' : 's'}]` : '');
  const body = imageTail ? s.slice(0, -imageTail.length) : s;
  const budget = Math.max(200, MAX_OUTPUT - suffix.length);
  const markerFor = (n) => `\n…[${n.toLocaleString('en-US')} chars cut]…\n`;
  // Size the head and tail around the marker, then tighten once in case the cut
  // count changed the marker's width. The final string never exceeds MAX_OUTPUT.
  let cut = body.length;
  let marker = markerFor(cut);
  let bodyBudget = Math.max(80, budget - marker.length);
  let headLen = Math.max(1, Math.floor(bodyBudget * 0.62));
  let tailLen = Math.max(0, bodyBudget - headLen);
  cut = Math.max(0, body.length - headLen - tailLen);
  marker = markerFor(cut);
  const overflow = headLen + marker.length + tailLen - budget;
  if (overflow > 0) tailLen = Math.max(0, tailLen - overflow);
  const head = body.slice(0, headLen).replace(/\s+$/, '');
  const tail = tailLen > 0 ? body.slice(body.length - tailLen).replace(/^\s+/, '') : '';
  const out = `${head}${marker}${tail}${suffix}`;
  return out.length <= MAX_OUTPUT ? out : out.slice(0, budget) + suffix;
}

// Tokens and dollars from an engine result message (null when it carries none).
export function resultTotals(msg, context = 0) {
  if (!msg?.modelUsage || !Object.keys(msg.modelUsage).length) return null;
  const t = { input: 0, output: 0, thinking: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, contextWindow: 0, context };
  let cost = 0;
  for (const m of Object.values(msg.modelUsage)) {
    t.input += m.inputTokens || 0;
    t.output += m.outputTokens || 0;
    t.thinking += m.thinkingTokens || 0;
    t.cacheRead += m.cacheReadInputTokens || 0;
    t.cacheWrite += m.cacheCreationInputTokens || 0;
    t.contextWindow = Math.max(t.contextWindow, m.contextWindow || 0);
    cost += m.costUSD || 0;
  }
  t.costUsd = typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : Math.round(cost * 1e6) / 1e6;
  return t;
}

export function createEventMapper() {
  const streamedMessages = new Set();
  let currentStreamId = null;
  const toolNames = new Map();
  const thoughtMessages = new Set(); // messages whose reasoning summary already streamed
  let shownErrorText = null;
  let lastContext = 0;

  return function map(msg) {
    const out = [];
    switch (msg.type) {
      case 'system': {
        if (msg.subtype === 'thinking_tokens') out.push({ type: 'usage', phase: 'thinking', estimate: msg.estimated_tokens ?? 0 });
        if (msg.subtype === 'init') out.push({ type: 'session', sessionId: msg.session_id, model: msg.model });
        else if (msg.subtype === 'api_retry') out.push({ type: 'status', text: 'Connection hiccup, retrying…' });
        else if (msg.subtype === 'compact_boundary') out.push({ type: 'status', text: 'Condensed older messages to keep going.' });
        break;
      }
      case 'stream_event': {
        const ev = msg.event || {};
        const sub = Boolean(msg.parent_tool_use_id);
        const startUsage = ev.type === 'message_start' ? ev.message?.usage : null;
        if (startUsage) {
          const u = { input: startUsage.input_tokens || 0, cacheRead: startUsage.cache_read_input_tokens || 0, cacheWrite: startUsage.cache_creation_input_tokens || 0 };
          if (!sub) lastContext = u.input + u.cacheRead + u.cacheWrite;
          out.push({ type: 'usage', phase: 'request', ...u, sub });
        }
        if (ev.type === 'message_delta' && ev.usage && typeof ev.usage.output_tokens === 'number') {
          out.push({ type: 'usage', phase: 'output', output: ev.usage.output_tokens, sub });
        }
        if (sub) break;
        if (ev.type === 'message_start') currentStreamId = ev.message?.id ?? null;
        if (ev.type === 'content_block_start' && ev.content_block?.type === 'thinking') out.push({ type: 'thinking' });
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'thinking_delta' && ev.delta.thinking) {
          if (currentStreamId) thoughtMessages.add(currentStreamId);
          out.push({ type: 'thought', delta: ev.delta.thinking });
        }
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
          if (currentStreamId) streamedMessages.add(currentStreamId);
          out.push({ type: 'text', delta: ev.delta.text });
        }
        break;
      }
      case 'assistant': {
        const sub = Boolean(msg.parent_tool_use_id);
        const content = Array.isArray(msg.message?.content) ? msg.message.content : [];
        if (msg.error) {
          const text = content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ').trim();
          shownErrorText = text;
          out.push({ type: 'error', code: msg.error, message: ERROR_HINTS[msg.error] || text || `Error: ${msg.error}` });
          break;
        }
        const alreadyStreamed = streamedMessages.has(msg.message?.id);
        const thoughtStreamed = thoughtMessages.has(msg.message?.id);
        for (const b of content) {
          if (!b || typeof b !== 'object') continue;
          if (b.type === 'thinking' && !sub && !thoughtStreamed && b.thinking) out.push({ type: 'thought', delta: b.thinking });
          if (b.type === 'text' && !sub && !alreadyStreamed && b.text) out.push({ type: 'text', delta: b.text });
          if (b.type === 'tool_use' && b.id) {
            toolNames.set(b.id, b.name || 'tool');
            out.push({ type: 'tool_start', id: b.id, name: b.name || 'tool', input: b.input || {}, sub });
          }
        }
        break;
      }
      case 'user': {
        const content = msg.message?.content;
        if (!Array.isArray(content)) break;
        for (const b of content) {
          if (!b || typeof b !== 'object' || b.type !== 'tool_result') continue;
          const name = toolNames.get(b.tool_use_id) || 'tool';
          const images = PICTURE_TOOLS.has(name) ? toolResultImages(b.content) : [];
          out.push({
            type: 'tool_end',
            id: b.tool_use_id,
            name,
            isError: Boolean(b.is_error),
            output: trimOutput(toolResultText(b.content), { headTail: true }),
            ...(images.length ? { images } : {}),
          });
        }
        break;
      }
      case 'result': {
        const t = resultTotals(msg, lastContext);
        if (t) out.push({ type: 'usage', phase: 'final', totals: t });
        if (msg.subtype !== 'success' || msg.is_error) {
          const raw = Array.isArray(msg.errors) ? msg.errors.join('\n') : typeof msg.errors === 'string' ? msg.errors : '';
          const detail = msg.subtype === 'error_max_budget_usd'
            ? "Stopped: this reply reached today's spending limit. Raise it in Settings to keep going."
            : raw || (typeof msg.result === 'string' ? msg.result : '') || msg.subtype || 'The engine stopped with an error.';
          // The engine repeats an assistant error in the result; show it once.
          if (String(detail).trim() !== String(shownErrorText || '').trim()) out.push({ type: 'error', code: msg.subtype, message: detail });
        }
        out.push({ type: 'done', costUsd: msg.total_cost_usd ?? 0, durationMs: msg.duration_ms ?? 0, turns: msg.num_turns ?? 0 });
        break;
      }
      default:
        break;
    }
    return out;
  };
}
