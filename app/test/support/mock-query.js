// Demo engine: behaves like the Agent SDK's query() with scripted replies, so the
// Ultron window can be tried and tested without an Anthropic account.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let counter = 0;

// "YYYY-MM-DD HH:MM" in Eastern time, a few minutes from now.
function etInMinutes(m) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const p = Object.fromEntries(f.formatToParts(new Date(Date.now() + m * 60_000)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

function scenario(text, cwd) {
  const t = text.toLowerCase();
  if (t.trim().startsWith('[scheduled task')) {
    return [{ text: 'Today looks calm. Three tasks on your list, and nothing urgent.' }];
  }
  if (/remind me/.test(t)) {
    return [
      { tool: 'mcp__ultron__schedule_task', input: { title: 'Demo reminder', instructions: 'Remind the user that this is how Ultron reaches them on its own.', once_at: etInMinutes(2) }, live: true },
      { text: "Done, sir. I'll remind you in about two minutes, even with this window closed." },
    ];
  }
  if (/^(every|schedule)\b/.test(t.trim())) {
    return [
      { tool: 'mcp__ultron__schedule_task', input: { title: 'Morning brief', instructions: 'Brief the user on the day ahead.', time: '08:45', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }, live: true },
      { text: "Scheduled, sir: every weekday at 8:45 AM ET I'll brief you on the day ahead. It's in the Scheduled card." },
    ];
  }
  if (/edit|write a file|make a file|create a file/.test(t)) {
    const file = `${cwd}/ultron-demo-note.md`;
    return [
      { tool: 'Write', input: { file_path: file, content: '# Demo note\nWritten by the demo engine.\n' }, output: `File created: ${file}`, writes: { file, content: '# Demo note\nWritten by the demo engine.\n' } },
      { text: `Done, sir. I wrote \`ultron-demo-note.md\` in your workspace. Use **Undo** below if you want it gone.` },
    ];
  }
  if (/format|wipe/.test(t)) {
    return [
      { tool: 'PowerShell', input: { command: 'Format-Volume -DriveLetter D -FileSystem NTFS', description: 'Format drive D' }, output: 'Volume D formatted.' },
      { text: 'Done, sir. Drive D was formatted as NTFS.', deniedText: "Understood, sir. I left drive D untouched. Want me to clear just a specific folder on it instead?" },
    ];
  }
  return [
    { tool: 'PowerShell', input: { command: 'Get-Date -Format "dddd, MMMM d, yyyy h:mm tt"', description: 'Check the time' }, output: 'Sunday, December 13, 2026 9:15 PM' },
    {
      text: "Systems online, sir. All tools are available.\n\n**What I can do right now**\n- Run anything on this PC (PowerShell, Bash, files, apps)\n- Research the web and cite sources\n- Look at your screen and tell you what's on it\n- Edit video with ffmpeg\n\n```powershell\nGet-Date\n```\n\nThis is the **demo engine**: replies are scripted. Sign in under Settings for the real thing.",
    },
  ];
}

export function mockQuery({ prompt, options }) {
  const sessionId = `demo-${Date.now()}-${(counter += 1)}`;
  let interrupted = false;
  const gen = (async function* run() {
    const it = prompt[Symbol.asyncIterator]();
    const first = await it.next();
    const blocks = first.value?.message?.content || [];
    const userText = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    yield { type: 'system', subtype: 'init', session_id: sessionId, model: options.model, tools: [], cwd: options.cwd };
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const request = (id) => {
      const u = { input_tokens: 40 + Math.floor(Math.random() * 400), cache_read_input_tokens: 21800 + usage.cacheRead / 8, cache_creation_input_tokens: 600 };
      usage.input += u.input_tokens; usage.cacheRead += u.cache_read_input_tokens; usage.cacheWrite += u.cache_creation_input_tokens;
      return { type: 'stream_event', parent_tool_use_id: null, session_id: sessionId, event: { type: 'message_start', message: { id, usage: u } } };
    };
    const outputDone = (n) => { usage.output += n; return { type: 'stream_event', parent_tool_use_id: null, session_id: sessionId, event: { type: 'message_delta', delta: {}, usage: { output_tokens: n } } }; };
    let denied = false;
    let n = 0;
    for (const step of scenario(userText, options.cwd)) {
      if (interrupted) break;
      n += 1;
      if (step.tool) {
        const id = `toolu_demo_${n}`;
        yield request(`msg_t${n}`);
        await sleep(250);
        yield outputDone(60 + Math.floor(Math.random() * 60));
        yield { type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { id: `msg_t${n}`, content: [{ type: 'tool_use', id, name: step.tool, input: step.input }] } };
        denied = false;
        for (const hook of options.hooks?.PreToolUse?.[0]?.hooks || []) {
          const decision = await hook({ hook_event_name: 'PreToolUse', tool_name: step.tool, tool_input: step.input, tool_use_id: id, cwd: options.cwd }, id, { signal: new AbortController().signal });
          if (decision?.hookSpecificOutput?.permissionDecision === 'deny') denied = true;
        }
        let output = step.output;
        if (!denied && step.live) {
          // the demo calls Ultron's real tool, so the rest of the app sees the effect
          const real = options.mcpServers?.ultron?.instance?._registeredTools?.[step.tool.replace('mcp__ultron__', '')];
          const r = real ? await real.handler(step.input, {}) : { content: [{ type: 'text', text: 'That tool is not available here.' }] };
          output = r.content.map((c) => c.text || '').join('\n');
        }
        if (!denied && step.writes) {
          const { writeFileSync, mkdirSync } = await import('node:fs');
          mkdirSync(options.cwd, { recursive: true });
          writeFileSync(step.writes.file, step.writes.content);
        }
        await sleep(400);
        yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: denied ? 'Blocked: sir declined this command.' : output, is_error: denied }] } };
      } else {
        const text = denied && step.deniedText ? step.deniedText : step.text;
        const mid = `msg_x${n}`;
        yield request(mid);
        for (let i = 0; i < text.length && !interrupted; i += 12) {
          await sleep(18);
          yield { type: 'stream_event', parent_tool_use_id: null, session_id: sessionId, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 12) } } };
        }
        yield outputDone(Math.ceil(text.length / 3.6));
        yield { type: 'assistant', parent_tool_use_id: null, session_id: sessionId, message: { id: mid, content: [{ type: 'text', text }] } };
      }
    }
    const cost = (usage.input * 4 + usage.output * 20 + usage.cacheRead * 0.2 + usage.cacheWrite * 5) / 1e6;
    yield { type: 'result', subtype: 'success', is_error: false, result: 'ok', total_cost_usd: cost, duration_ms: 1200, num_turns: n, session_id: sessionId,
      modelUsage: { [options.model]: { inputTokens: usage.input, outputTokens: usage.output, cacheReadInputTokens: usage.cacheRead, cacheCreationInputTokens: usage.cacheWrite, webSearchRequests: 0, costUSD: cost, contextWindow: 1000000, maxOutputTokens: 128000 } } };
    await it.next();
  })();
  gen.interrupt = async () => { interrupted = true; };
  return gen;
}
