// Ultron's own tools, served to the engine as an in-process MCP server ("ultron").
// Every schema and description goes with every request, so both are kept short.
import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { captureScreen } from './screenshot.js';
import { searchChats } from './recall.js';
import { describeSchedule, formatEt } from './scheduler.js';
import { typicalCosts, costGuideText } from './costs.js';
import { Computer } from './computer.js';
import { VERSION } from './version.js';
import { localDate } from './usage.js';
import { generateImage, findImage } from './images.js';
import { searchWeb } from './websearch.js';
import { openTarget } from './opener.js';

// How much of each kind of output the model sees (characters).
const OPEN_PREVIEW = 800;
const EVAL_CAP = 4000;
const CONSOLE_CAP = 3000;
const CONSOLE_LINE = 500;
const SANDBOX_CAP = 6000;
const RECALL_CAP = 6000;
const LIST_CAP = 5000;
const BROWSER_CAP = 12000;
const MIND_CAP = 12000;

const ok = (text) => ({ content: [{ type: 'text', text }] });
const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Long output keeps its start and its end, where errors and results usually are,
// says how much was cut, and gives the model a hint for the next call. The result
// never exceeds cap.
export function headTail(text, cap, hint = '') {
  const s = String(text ?? '');
  const limit = Math.max(40, Math.floor(Number(cap) || 0));
  if (s.length <= limit) return s;
  const note = hint ? `; ${hint}` : '';
  let tailLen = Math.max(1, Math.floor((limit - 80 - note.length) / 2));
  let headLen = tailLen;
  let marker = '';
  for (let i = 0; i < 6; i += 1) {
    const cut = Math.max(0, s.length - headLen - tailLen);
    marker = `\n…(${cut} characters cut${note})…\n`;
    const room = limit - marker.length;
    if (room < 2) return s.slice(-limit); // the hint itself is almost as long as the cap
    const nextTail = Math.max(1, Math.floor(room / 2));
    const nextHead = Math.max(0, room - nextTail);
    if (nextTail === tailLen && nextHead === headLen) break;
    tailLen = nextTail;
    headLen = nextHead;
  }
  if (headLen < 1) return s.slice(-limit);
  const out = `${s.slice(0, headLen)}${marker}${s.slice(-tailLen)}`;
  return out.length <= limit ? out : s.slice(-limit);
}

// A readable error for a tool call that threw: bad field names/types get a fix hint
// instead of a raw stack or a silent crash in the engine.
export function toolErrorText(name, err) {
  if (err?.name === 'ZodError' || Array.isArray(err?.issues)) {
    const issues = (err.issues || []).slice(0, 4).map((i) => `${(i.path || []).join('.') || 'arguments'}: ${i.message}`);
    return `${name} got bad arguments (${issues.join('; ') || 'invalid input'}). Check the field names and types in the tool schema, then try again.`;
  }
  const msg = String(err?.message || err || 'Unknown error').trim() || 'Unknown error';
  if (/is not defined|Cannot read propert|undefined is not/i.test(msg)) return `${name} failed: ${msg}. Check the arguments before trying again.`;
  return `${name} failed: ${msg}`;
}

// Every tool handler returns a clean tool error instead of throwing into the engine.
function guarded(defs) {
  return defs.map((d) => ({
    ...d,
    handler: async (args, extra) => {
      try {
        return await d.handler(args, extra);
      } catch (e) {
        return fail(toolErrorText(d.name, e));
      }
    },
  }));
}

export function ultronToolDefs(deps) {
  const now = deps.now || (() => new Date());
  const capture = deps.capture || captureScreen;

  return guarded([
    tool(
      'screenshot',
      "Look at sir's screen as an image. screen: primary (default) or all monitors. To read or click, computer observe/read_text costs less.",
      { screen: z.enum(['primary', 'all']).optional() },
      async ({ screen }) => {
        try {
          if (deps.computer) return await showScreen(deps.computer, deps, await deps.computer.act('screenshot', screen ? { screen } : {}), '', screen);
          if (deps.vision === false) return ok('This model reads text only, so it cannot view a screenshot. Use computer observe or read_text for the screen in words.');
          const file = await capture(deps.paths.screenshots, screen || 'primary');
          return {
            content: [
              { type: 'image', data: readFileSync(file).toString('base64'), mimeType: 'image/png' },
              { type: 'text', text: `Screenshot saved at ${file}` },
            ],
          };
        } catch (e) {
          return fail(`Screenshot failed: ${e.message}`);
        }
      },
    ),

    tool(
      'remember',
      'Save a lasting fact or preference about sir (shown in every chat). Never passwords, keys or card numbers.',
      { fact: z.string() },
      async ({ fact }) => ok(deps.memory.remember(fact, localDate(now())) ? 'Noted, sir.' : 'Already noted (or empty).'),
    ),

    tool(
      'forget',
      'Remove memory facts containing these words.',
      { words: z.string() },
      async ({ words }) => {
        const n = deps.memory.forget(words);
        return ok(`Forgot ${n} item${n === 1 ? '' : 's'}.`);
      },
    ),
    ...(deps.chats ? recallToolDefs(deps) : []),
    ...(deps.mind ? mindToolDefs(deps) : []),
    ...(deps.chats && deps.costInfo ? costToolDefs(deps) : []),
    ...(deps.projects ? projectToolDefs(deps) : []),
    ...(deps.askSir ? askToolDefs(deps) : []),
    ...(deps.watchers ? watcherToolDefs(deps) : []),
    ...(deps.skills ? skillToolDefs(deps) : []),
    ...(deps.scheduler ? scheduleToolDefs(deps) : []),
    ...(deps.browser ? browserToolDefs(deps) : []),
    ...imageToolDefs(deps),
    ...webSearchToolDefs(deps),
    ...openToolDefs(deps),
    ...computerToolDefs(deps),
    ...sandboxToolDefs(deps),
  ]);
}

export function recallToolDefs(deps) {
  return [
    tool(
      'recall',
      "Search every past chat with sir for dated quotes ('remember when', 'what did we decide', 'last time'). A message matches when it has all the words: use 2-4 telling words.",
      { query: z.string(), limit: z.number().int().min(1).max(25).optional() },
      async ({ query, limit }) => {
        const q = String(query ?? '').trim();
        if (!q) return fail('Give 2-4 telling words to search for.');
        const hits = searchChats(deps.chats, q, { limit: limit || 10, exclude: deps.chatId });
        if (!hits.length) return ok(`Found nothing in past chats for "${q}". Try fewer or different words.`);
        deps.mind?.touch?.([...new Set(hits.map((h) => `c:${h.chatId}`))]);
        const lines = hits.map((h) => `- ${h.date} · "${h.title}" · ${h.role === 'user' ? 'sir' : 'Ultron'}: ${h.snippet}`);
        return ok(headTail(lines.join('\n'), RECALL_CAP, 'use fewer words or a smaller limit'));
      },
    ),
  ];
}

// The mind: a map of every past chat (with its digest) and sir's notes, projects and
// tasks, each with an id; open_dot reads one part instead of a whole chat.
export function mindToolDefs(deps) {
  const { mind } = deps;
  const answer = (r, hint = '') => {
    mind.touch?.(r.touched || []);
    return ok(headTail(r.text || 'The mind map is empty.', MIND_CAP, hint));
  };
  return [
    tool(
      'context_map',
      "Your mind map: every past chat with sir as a dot with its digest, plus sir's notes, skills, projects, tasks, watchers and open questions, each with an id. Call it before guessing about earlier work; query (2-4 telling words) lists only matching dots. Then open_dot the ids you need.",
      { query: z.string().optional() },
      async ({ query }) => {
        try {
          return answer(mind.map(query || ''), 'use query to list only matching dots');
        } catch (e) {
          return fail(`The mind map could not be read: ${e.message}`);
        }
      },
    ),
    tool(
      'open_dot',
      "Read one dot from context_map by id: a chat (c:...) gives its digest and exchanges, an exchange (x:...) sir's exact words and your answer, anything else its details.",
      { id: z.string() },
      async ({ id }) => {
        try {
          return answer(mind.open(id), 'open a single exchange x:... for exact words');
        } catch (e) {
          return fail(`That dot could not be read: ${e.message}`);
        }
      },
    ),
  ];
}

export function watcherToolDefs(deps) {
  const { watchers } = deps;
  return [
    tool(
      'watch_folder',
      'Watch a folder and run a task on your own when a new file lands (not for files already there). pattern: * and ?, comma-separated ("*.csv, *.xlsx"). Write the instructions for a fresh future you, as for schedule_task.',
      { title: z.string(), folder: z.string(), pattern: z.string().optional(), instructions: z.string() },
      async ({ title, folder, pattern, instructions }) => {
        try {
          const w = watchers.add({ title, folder, pattern, instructions });
          return ok(`Watching ${w.folder} for ${w.pattern} as "${w.title}". Files already there are ignored; a new file starts a run once it has finished arriving (10-20 seconds).`);
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
    tool(
      'list_watchers',
      'Folder watchers and how their last runs went.',
      {},
      async () => {
        const list = watchers.list();
        if (!list.length) return ok('No folder watchers yet.');
        const lines = list.map((w) => `- ${w.title}: ${w.folder} (${w.pattern})${w.error ? `. ${w.error}` : ''}${w.lastRun ? `. Last run ${formatEt(w.lastRun.at)}: ${w.lastRun.summary}` : '. No runs yet.'}`);
        return ok(headTail(lines.join('\n'), LIST_CAP, 'stop unused watchers with stop_watcher'));
      },
    ),
    tool(
      'stop_watcher',
      'Stop a folder watcher by name.',
      { title: z.string() },
      async ({ title }) => {
        const w = watchers.get(title);
        if (!w || !watchers.remove(w.id)) return fail(`No watcher called "${title}".`);
        return ok(`Stopped the "${w.title}" watcher.`);
      },
    ),
  ];
}

// Only in runs with nobody watching: a question goes to sir's inbox.
export function askToolDefs(deps) {
  return [
    tool(
      'ask_sir',
      "Running on your own and stuck on a decision: leave sir one short question in the inbox (options if it's a choice), then end the run with a one-line note. The answer starts you again in this chat.",
      { question: z.string(), options: z.array(z.string()).optional() },
      async ({ question, options }) => {
        try {
          deps.askSir({ question, options: options || [] });
          return ok("Saved in sir's inbox; end this run with a one-line note. You'll be started again with the answer.");
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
  ];
}

export function projectToolDefs(deps) {
  const { projects } = deps;
  const when = (t) => (Number.isFinite(Number(t)) && Number(t) > 0 ? new Date(Number(t)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' }) : 'unknown');
  const firstLine = (s) => String(s || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
  return [
    tool(
      'project_list',
      "Sir's projects, newest first, with their next steps.",
      {},
      async () => {
        const list = projects.list();
        if (!list.length) return ok('No projects yet. Start one with project_save when a job will span more than one session.');
        const lines = list.map((p) => `- ${p.name}${p.nextSteps ? ` (next: ${firstLine(p.nextSteps)})` : ''}, updated ${when(p.updatedAt)}`);
        return ok(headTail(lines.join('\n'), LIST_CAP, 'use project_open for one project\'s details'));
      },
    ),
    tool(
      'project_open',
      'A project notebook: goal, status, next steps, key files. Open it first when sir continues earlier work.',
      { name: z.string() },
      async ({ name }) => {
        const p = projects.find(name);
        if (!p) {
          const names = projects.list().map((x) => x.name);
          return ok(`No project called "${name}".${names.length ? ` Projects: ${names.join(', ')}.` : ' There are no projects yet.'}`);
        }
        return ok(headTail([
          `# ${p.name}`,
          `Goal: ${p.goal || '(not set)'}`,
          `Updated: ${when(p.updatedAt)}`,
          '',
          '## Where it stands',
          p.notes || '(no notes yet)',
          '',
          '## Next steps',
          p.nextSteps || '(none)',
          '',
          '## Key files',
          p.files.length ? p.files.map((f) => `- ${f}`).join('\n') : '(none)',
        ].join('\n'), MIND_CAP, 'keep project notes short with project_save'));
      },
    ),
    tool(
      'project_save',
      "Create or update a project notebook by name; send only what changed. notes replaces the whole status (what works, what's broken, decisions), so send it complete and short.",
      { name: z.string(), goal: z.string().optional(), notes: z.string().optional(), next_steps: z.string().optional(), files: z.array(z.string()).optional() },
      async ({ name, goal, notes, next_steps: nextSteps, files }) => {
        try {
          const p = projects.save({ name, goal, notes, nextSteps, files });
          return ok(`Saved the ${p.name} project.`);
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
  ];
}

export function costToolDefs(deps) {
  return [
    tool(
      'cost_guide',
      "Typical reply cost per brain from list prices and sir's recent replies, plus today's spend and limits. Use before a long job to give sir a one-line estimate.",
      {},
      async () => {
        const info = deps.costInfo();
        return ok(costGuideText({ typical: typicalCosts(deps.chats), spentTodayUsd: info.spentTodayUsd, limits: info.limits }));
      },
    ),
  ];
}

export function skillToolDefs(deps) {
  return [
    tool(
      'save_skill',
      "Teach yourself a lasting skill (loaded in every chat from sir's next message): a reusable procedure, or how sir likes something done. name: lowercase-with-dashes; description: one line on WHEN to use it; instructions: the full how-to in markdown. The same name replaces it.",
      { name: z.string(), description: z.string(), instructions: z.string() },
      async (args) => {
        try {
          const s = deps.skills.save(args);
          return ok(`Learned the "${s.name}" skill, sir. It loads in every chat from your next message on.`);
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
    tool(
      'forget_skill',
      'Remove a skill you taught yourself with save_skill.',
      { name: z.string() },
      async ({ name }) => {
        if (deps.skills.remove(name)) return ok(`Forgot the "${name}" skill.`);
        const names = deps.skills.list().map((s) => s.name);
        return fail(`No learned skill named "${name}". ${names.length ? `Learned skills: ${names.join(', ')}.` : 'No learned skills yet.'}`);
      },
    ),
  ];
}

export function scheduleToolDefs(deps) {
  const s = deps.scheduler;
  const line = (t) => {
    const last = t.lastRun ? ` · last ${formatEt(t.lastRun.at)}: ${t.lastRun.missed ? 'missed' : t.lastRun.ok ? 'ok' : 'failed'}, ${t.lastRun.summary}` : '';
    return `- [${t.id.slice(0, 8)}] ${t.title} · ${describeSchedule(t.schedule)} · ${t.done ? 'done' : t.nextRun ? `next ${formatEt(t.nextRun)}` : 'no more runs'}${last}`;
  };
  // In HACK MODE runs may use the mouse and keyboard too.
  const hands = deps.hack ? '' : " Runs can't use the mouse or keyboard.";
  return [
    tool(
      'schedule_task',
      `Work ON YOUR OWN later, even with the window closed. Each run is a fresh reply in the task's own chat with no memory of this one, so write complete instructions (what to check, levels, files, how to judge). Each run notifies sir with the start of its report; reply NOTHING_TO_REPORT to stay quiet.${hands} Times ET. One of: once_at 'YYYY-MM-DD HH:MM', time 'HH:MM' (optional days like ['mon','fri']), every_minutes (15+).`,
      {
        title: z.string(),
        instructions: z.string(),
        once_at: z.string().optional(),
        time: z.string().optional(),
        days: z.array(z.string()).optional(),
        every_minutes: z.number().optional(),
      },
      async (args) => {
        try {
          const t = s.add(args);
          return ok(`Scheduled "${t.title}": ${describeSchedule(t.schedule)}. First run ${t.nextRun ? formatEt(t.nextRun) : 'never'} (task ${t.id.slice(0, 8)}). It runs while Ultron's core is running; sir can see it in the Scheduled card.`);
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
    tool(
      'list_tasks',
      'Your scheduled tasks with their next and last runs.',
      {},
      async () => {
        const tasks = s.list();
        return ok(tasks.length ? headTail(tasks.map(line).join('\n'), LIST_CAP, 'cancel old tasks with cancel_task') : 'No scheduled tasks.');
      },
    ),
    tool(
      'cancel_task',
      'Cancel a scheduled task by id (8 characters, from list_tasks) or exact title.',
      { task: z.string() },
      async ({ task }) => {
        const t = s.cancel(task);
        if (t) return ok(`Cancelled "${t.title}".`);
        const names = s.list().map((x) => `${x.title} [${x.id.slice(0, 8)}]`);
        return fail(`No scheduled task "${task}". ${names.length ? `Scheduled: ${names.join(', ')}.` : 'Nothing is scheduled.'}`);
      },
    ),
  ];
}

const pageSummary = (st) => {
  if (!st || !st.open) return 'The browser is closed.';
  const base = `${st.title || '(untitled)'} - ${st.url}`;
  const dlg = st.dialog ? ` Page asked (${st.dialog.type}): "${st.dialog.message}" - ${st.dialog.accepted === false ? 'dismissed' : 'accepted'}.` : '';
  return `${base}${dlg}`;
};

// JavaScript values as short readable text; never throws on BigInt or circular objects.
function evalText(v) {
  if (v === undefined) return '(no return value)';
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'function') return `[Function ${v.name || 'anonymous'}]`;
  if (typeof v === 'symbol') return v.toString();
  if (typeof v === 'string') return JSON.stringify(v);
  try {
    const seen = new WeakSet();
    return JSON.stringify(v, (key, val) => {
      if (typeof val === 'bigint') return `${val}n`;
      if (typeof val === 'function') return `[Function ${val.name || 'anonymous'}]`;
      if (typeof val === 'symbol') return val.toString();
      if (val && typeof val === 'object') {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    }) ?? String(v);
  } catch {
    return String(v);
  }
}

function tabsText(r) {
  const tabs = Array.isArray(r?.tabs) ? r.tabs : [];
  if (!tabs.length) return 'No tabs are open.';
  return [`Open tabs (${tabs.length}):`, ...tabs.map((t) => `${t.index}: ${t.active ? '* ' : ''}${t.title || '(untitled)'} - ${t.url}`)].join('\n');
}

export function browserToolDefs(deps) {
  const b = deps.browser;
  const run = (fn) => async (args) => {
    try {
      return await fn(args || {});
    } catch (e) {
      return fail(`Browser: ${e.message.split('\n')[0]}`);
    }
  };
  return [
    tool(
      'browser_open',
      'Open a URL, a local server (localhost:5173), a file path or a search query in your own private headless browser; sir sees it only in the Browser panel. new_tab: true keeps the current page open in another tab. Returns the title and the start of the text.',
      { url: z.string(), new_tab: z.boolean().optional() },
      run(async ({ url, new_tab }) => {
        const target = String(url ?? '').trim();
        if (!target) return fail('Give a URL, localhost:PORT or a file path to open.');
        await b.open(target, { newTab: Boolean(new_tab) });
        const page = await b.read({ mode: 'text', max: OPEN_PREVIEW });
        return ok(`${new_tab ? 'Opened in a new tab' : 'Opened'}: ${pageSummary(page)}\n\n${page.text || ''}${page.cut ? '\n…(more: browser_read)' : ''}`);
      }),
    ),
    tool(
      'browser_read',
      "The current page as an accessibility snapshot with [ref=eN] marks for browser_click and browser_type. mode 'text': the plain text instead.",
      { mode: z.enum(['ai', 'text']).optional() },
      run(async ({ mode }) => {
        const p = await b.read({ mode: mode === 'text' ? 'text' : 'ai' });
        const raw = (p.snapshot ?? p.text) || '(empty page)';
        const body = headTail(raw, BROWSER_CAP, 'use browser_scroll or browser_click to reach other parts');
        const note = p.failed ? `\n(No snapshot: ${p.failed}. The page text instead; no refs.)` : '';
        const cut = p.cut && !body.includes('characters cut') ? '\n…(cut)' : '';
        return ok(`${pageSummary(p)}${note}\n\n${body}${cut}`);
      }),
    ),
    tool(
      'browser_screenshot',
      'Your browser as a 1280x800 image; its x/y work in browser_click.',
      {},
      run(async () => {
        const shot = await b.screenshot();
        return { content: [{ type: 'image', data: shot.data, mimeType: 'image/png' }, { type: 'text', text: `${shot.width}x${shot.height} screenshot of your browser.` }] };
      }),
    ),
    tool(
      'browser_click',
      'Click in your browser by ref (from browser_read), Playwright selector (text=Login, #id) or x/y from browser_screenshot. double / right: true for those clicks.',
      { ref: z.string().optional(), selector: z.string().optional(), x: z.number().optional(), y: z.number().optional(), double: z.boolean().optional(), right: z.boolean().optional() },
      run(async ({ ref, selector, x, y, double, right }) => {
        if (!ref && !selector && !(Number.isFinite(x) && Number.isFinite(y))) return fail('Give ref (from browser_read), selector, or both x and y.');
        return ok(`Clicked. Now: ${pageSummary(await b.click({ ref, selector, x, y, button: right ? 'right' : 'left', clickCount: double ? 2 : 1 }))}`);
      }),
    ),
    tool(
      'browser_type',
      'Type in your browser: into ref or selector (clicked first), else where the focus is. clear empties it first; submit presses Enter after.',
      { text: z.string(), ref: z.string().optional(), selector: z.string().optional(), clear: z.boolean().optional(), submit: z.boolean().optional() },
      run(async (a) => {
        const st = await b.type({ text: a.text, ref: a.ref, selector: a.selector, clear: a.clear, submit: a.submit });
        return ok(`Typed.${st.warning ? ` ${st.warning}` : ''} Now: ${pageSummary(st)}`);
      }),
    ),
    tool(
      'browser_select',
      'Pick a dropdown option: ref (from browser_read) or selector, plus value, label (visible text) or index (from 0).',
      { ref: z.string().optional(), selector: z.string().optional(), value: z.string().optional(), label: z.string().optional(), index: z.number().optional() },
      run(async ({ ref, selector, value, label, index }) => {
        if (!ref && !selector) return fail('Give ref (from browser_read) or selector for the dropdown.');
        if (value === undefined && label === undefined && index === undefined) return fail('Say which option to choose: value, label or index.');
        const r = await b.select({ ref, selector, value, label, index });
        return ok(`Selected "${r.chosen.label}" (value "${r.chosen.value}", index ${r.chosen.index}) in the dropdown. Now: ${pageSummary(r)}`);
      }),
    ),
    tool(
      'browser_hover',
      'Move the mouse over an element (ref or selector) for menus and tooltips.',
      { ref: z.string().optional(), selector: z.string().optional() },
      run(async ({ ref, selector }) => {
        if (!ref && !selector) return fail('Give ref (from browser_read) or selector to hover over.');
        return ok(`Hovered over ${ref || selector}. Now: ${pageSummary(await b.hover({ ref, selector }))}`);
      }),
    ),
    tool(
      'browser_wait',
      'Wait (15s max): for a selector to be visible, for text to appear, or ms alone. timeout: longest wait.',
      { selector: z.string().optional(), text: z.string().optional(), ms: z.number().optional(), timeout: z.number().optional() },
      run(async ({ selector, text, ms, timeout }) => {
        const hasSel = typeof selector === 'string' && selector.trim() !== '';
        const hasText = typeof text === 'string' && text.trim() !== '';
        const hasMs = Number.isFinite(ms) && ms > 0;
        if (!hasSel && !hasText && !hasMs) return fail('Say what to wait for: selector, text, or ms.');
        const r = await b.wait({ selector, text, ms, timeout });
        const secs = ((r.elapsedMs || 0) / 1000).toFixed(1);
        if (r.waited === 'ms') return ok(`Waited ${secs}s. Now: ${pageSummary(r)}`);
        const what = r.waited === 'selector' ? `Selector "${String(selector).trim()}" is visible`
          : r.waited === 'selector and text' ? `Selector "${String(selector).trim()}" is visible and text "${String(text).trim()}" appeared on the page`
            : `Text "${String(text).trim()}" appeared on the page`;
        return ok(`${what} (after ${secs}s). Now: ${pageSummary(r)}`);
      }),
    ),
    tool(
      'browser_press',
      'Press keys in your browser: Enter, Escape, Tab, ArrowDown, Control+A. Video: Space or k play/pause, j/l seek, f fullscreen, m mute.',
      { keys: z.string() },
      run(async ({ keys }) => ok(`Pressed ${keys}. Now: ${pageSummary(await b.press(keys))}`)),
    ),
    tool(
      'browser_scroll',
      'Scroll your browser: dy > 0 scrolls down (600 is about a screen), dx sideways; x/y scrolls a panel at that point.',
      { dy: z.number().optional(), dx: z.number().optional(), x: z.number().optional(), y: z.number().optional() },
      run(async (a) => {
        const r = await b.scroll({ dx: a.dx ?? 0, dy: a.dy ?? 600, x: a.x, y: a.y });
        if (r.scrolled === false) return ok(`No scroll happened (already at the end, or nothing to scroll there). Now: ${pageSummary(r)}`);
        return ok(`Scrolled. Now: ${pageSummary(r)}`);
      }),
    ),
    tool(
      'browser_eval',
      'Run a JavaScript expression in the page and get the result as JSON (read state, check values).',
      { expression: z.string() },
      run(async ({ expression }) => {
        const code = String(expression ?? '').trim();
        if (!code) return fail('Give a JavaScript expression to evaluate.');
        const v = await b.evaluate(code);
        return ok(headTail(evalText(v), EVAL_CAP, 'return a smaller value or pick the fields you need'));
      }),
    ),
    tool(
      'browser_console',
      'New console errors and warnings since you last checked; all: true adds the other messages.',
      { all: z.boolean().optional() },
      run(async ({ all }) => ok(consoleText(b.consoleNew({ all: Boolean(all) }), Boolean(all)))),
    ),
    tool(
      'browser_nav',
      'Back, forward, reload, close the browser, or tabs: new_tab, tabs, close_tab, switch_tab (index from tabs).',
      { action: z.enum(['back', 'forward', 'reload', 'close', 'new_tab', 'tabs', 'close_tab', 'switch_tab']), index: z.union([z.number(), z.string()]).optional() },
      run(async ({ action, index }) => {
        if (action === 'close') {
          await b.close();
          return ok('Browser closed.');
        }
        if (action === 'tabs') return ok(tabsText(await b.tabs()));
        if (action === 'new_tab') return ok(`Opened a new tab. Now: ${pageSummary(await b.newTab())}`);
        if (action === 'close_tab') {
          const r = await b.closeTab(index);
          return ok(r.browserClosed ? 'Closed the last tab; browser closed.' : `Closed tab. Now: ${pageSummary(r)}`);
        }
        if (action === 'switch_tab') {
          const r = await b.switchTab(index);
          return ok(`Switched to tab. Now: ${pageSummary(r)}`);
        }
        const r = await b[action]();
        if ((action === 'back' || action === 'forward') && r.moved === false) {
          return ok(`No ${action === 'back' ? 'earlier' : 'later'} page. Now: ${pageSummary(r)}`);
        }
        return ok(`${action}: ${pageSummary(r)}`);
      }),
    ),
  ];
}

// New console messages as short lines, newest last, within the total cap.
function consoleText({ messages = [], hidden = 0 }, all) {
  const more = hidden ? `\n(${hidden} other message${hidden === 1 ? '' : 's'} not shown: all:true)` : '';
  if (!messages.length) return `No new ${all ? 'console messages' : 'errors or warnings'}.${more}`;
  const lines = messages.map((m) => `[${m.type}] ${clip(oneLine(m.text), CONSOLE_LINE)}`);
  return `${headTail(lines.join('\n'), CONSOLE_CAP, all ? 'read fewer messages per call' : 'use all:true for every message type')}${more}`;
}

// ---- sir's screen, mouse and keyboard (Windows), through the Computer (computer.js)

export const COMPUTER_ACTIONS = [
  'screenshot', 'left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'mouse_move', 'left_click_drag', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key', 'wait', 'cursor_position',
  'observe', 'zoom', 'click_element', 'read_text', 'click_text', 'windows', 'focus_window',
];
const LOOKING = new Set(['screenshot', 'zoom', 'observe', 'read_text', 'windows', 'cursor_position']); // these only observe
const LOOKS = ['none', 'text', 'image', 'auto'];
const MAX_STEPS = 12;
const NO_CHANGE = 0.01; // thumbnails closer than this count as the same screen
const SCREEN_TEXT_CAP = 2500; // a text-only model's view of the screen
const READ_TEXT_CAP = 4000;
const NAME_CAP = 80;
const TEXT_VIEW_ELEMENTS = 40;

const COMPUTER_HELP = "Sir's real screen, mouse and keyboard. Text first: observe lists window controls (click_element); read_text reads words (click_text). screenshot when a picture helps; clicks use the last screenshot; zoom [x1,y1,x2,y2] reads small text. key: ctrl+s, alt+tab, win, win+arrows (snap/max/minimize), volumeup/volumedown/mute, space/k play, j/l seek, f fullscreen, m mute. windows lists apps; focus_window {window} switches; window {name} focuses first for type/key/click. actions: 12 steps max, one look after; look auto/none/text/image. Drag: left_click_drag start_coordinate to coordinate. right_click opens menus (read_text/click_text see items). Emergency stop at top-left: stop and ask sir.";

// computer.lastShown is the thumbnail of the screen the model last saw. It only counts
// for the same chat, the same kind of look (image or text) and the same image size,
// since coordinates refer to that image.
const shownFor = new WeakMap(); // Computer -> key of what lastShown was shown to
const shownKey = (deps, shot) => `${deps.chatId ?? ''}|${deps.vision === false ? 'text' : 'image'}|${shot.imageW}x${shot.imageH}`;

// How different two screen thumbnails are, 0 (same) to 1, by the Computer's own measure
// (Computer.diff); 1 when it has none.
function screenDiff(c, a, b) {
  const diff = typeof c?.constructor?.diff === 'function' ? c.constructor.diff : Computer.diff;
  return typeof diff === 'function' ? diff(a, b) : 1;
}

function markShown(c, deps, shot) {
  c.lastShown = shot.thumb || null;
  shownFor.set(c, shownKey(deps, shot));
}

function looksUnchanged(c, deps, shot) {
  if (!c.lastShown || !shot.thumb || shownFor.get(c) !== shownKey(deps, shot)) return false;
  return screenDiff(c, c.lastShown, shot.thumb) < NO_CHANGE;
}

const quote = (s) => `"${clip(oneLine(s), NAME_CAP)}"`;
const capText = (s, cap, hint = 'zoom into a region for small text') => headTail(s, cap, hint);
const mimeOf = (path) => (/\.jpe?g$/i.test(String(path)) ? 'image/jpeg' : 'image/png');

function imageResult(shot, text) {
  return {
    content: [
      { type: 'image', data: readFileSync(shot.path).toString('base64'), mimeType: shot.mime || mimeOf(shot.path) },
      { type: 'text', text },
    ],
  };
}

// One UI element per line: `12 button "Save"`, `13 edit "Search" = "foo"`.
function elementLine(e) {
  const parts = [String(e.id), e.type || 'element'];
  if (e.name) parts.push(quote(e.name));
  if (e.value !== undefined && e.value !== null && e.value !== '') parts.push(`= ${quote(e.value)}`);
  if (e.enabled === false) parts.push('(disabled)');
  if (e.focused) parts.push('(focused)');
  return parts.join(' ');
}

function observeText(o = {}, all = false) {
  const w = o.window;
  const els = o.elements || [];
  const lines = [w ? `Window ${quote(w.title)} (${w.process || '?'})` : 'No window in front.'];
  for (const e of els) lines.push(elementLine(e));
  if (!els.length) lines.push('(no controls found: try read_text or a screenshot)');
  const more = Math.max(0, (Number(o.total) || els.length) - els.length);
  const count = more ? `+${more} more` : 'more';
  if (more || o.truncated) lines.push(all ? `(${count} not listed)` : `(${count}: observe all:true)`);
  return lines.join('\n');
}

const textLines = (r = {}) => (r.lines || []).map((l) => oneLine(l.text)).filter(Boolean);

function readTextResult(r, cap = READ_TEXT_CAP) {
  const lines = textLines(r);
  return lines.length ? capText(lines.join('\n'), cap, 'zoom into a region for the rest') : 'No text found.';
}

function windowsText(r = {}) {
  const ws = r.windows || [];
  if (!ws.length) return 'No windows open.';
  const lines = ws.map((w) => `${quote(w.title)} (${w.process || '?'})${w.focused ? ' (focused)' : ''}${w.minimized ? ' (minimized)' : ''}`);
  return headTail(lines.join('\n'), LIST_CAP, 'use focus_window with part of a title');
}

// The front window, as " Focused: "<title>" (<process>)." (cheap: the window list).
async function focusNote(c) {
  try {
    const w = ((await c.act('windows', {})).windows || []).find((x) => x.focused);
    return w ? ` Focused: ${quote(w.title)} (${w.process || '?'}).` : '';
  } catch {
    return '';
  }
}

// What a text-only model gets instead of a picture: the front window, its controls and
// the words on the screen (the whole primary screen, or all monitors for screen 'all').
async function screenText(c, screen) {
  const parts = [];
  try {
    parts.push(observeText(await c.act('observe', { max: TEXT_VIEW_ELEMENTS })));
  } catch (e) {
    parts.push(`(Couldn't list the controls: ${e.message})`);
  }
  try {
    const lines = textLines(await c.act('read_text', screen === 'all' ? { screen: 'all' } : { all: true }));
    if (lines.length) parts.push(`Text on screen:\n${lines.join('\n')}`);
  } catch (e) {
    parts.push(`(Couldn't read the text: ${e.message})`);
  }
  return capText(parts.join('\n'), SCREEN_TEXT_CAP, 'use zoom or read_text on a region for detail');
}

// A screenshot handed to the model: the picture (or text for text-only models), noted as seen.
async function showScreen(c, deps, shot, note, screen, signal) {
  markShown(c, deps, shot);
  if (deps.vision === false) return ok([note, await screenText(c, screen)].filter(Boolean).join('\n'));
  return imageResult(shot, `${note ? `${note} ` : ''}Screen ${shot.imageW}x${shot.imageH}.`);
}

async function zoomIn(c, deps, s, signal) {
  if (deps.vision === false) return ok(readTextResult(await c.act('read_text', { region: s.region }, signal ? { signal } : undefined)));
  const shot = await c.act('zoom', s, signal ? { signal } : undefined);
  const region = Array.isArray(shot.region) ? shot.region : s.region || [];
  return imageResult(shot, `Zoom of [${region.join(', ')}] at ${shot.imageW}x${shot.imageH}; for reading only: clicks still use coordinates from your last full screenshot, not this zoomed picture.`);
}

// An action that only observes, answered in its own compact form.
async function lookWith(c, deps, s, signal) {
  const opt = signal ? { signal } : undefined;
  switch (s.action) {
    case 'screenshot':
      return showScreen(c, deps, await c.act('screenshot', s, opt), '', s.screen, signal);
    case 'zoom':
      return zoomIn(c, deps, s, signal);
    case 'observe':
      return ok(observeText(await c.act('observe', s, opt), Boolean(s.all)));
    case 'read_text':
      return ok(readTextResult(await c.act('read_text', s, opt)));
    case 'windows':
      return ok(windowsText(await c.act('windows', s, opt)));
    default: {
      const p = await c.act('cursor_position', s, opt);
      return ok(`Cursor at [${p.x}, ${p.y}].`);
    }
  }
}

// The look after acting: none, text (the front window), image, or auto (a picture only
// when the screen changed since the model last saw it). focused: the last step already
// said which window is in front.
async function lookAfter(c, deps, done, { look, screen, focused, signal }) {
  const front = async () => (focused ? '' : focusNote(c));
  if (look === 'none') return ok(done);
  if (look === 'text') return ok(`${done}${await front()}`);
  const opt = signal ? { signal } : undefined;
  const shot = await c.act('screenshot', screen ? { screen } : {}, opt);
  if (look === 'auto' && looksUnchanged(c, deps, shot)) return ok(`${done} No visible change.${await front()}`);
  return showScreen(c, deps, shot, done, screen, signal);
}

// The "Done:" note for a step; results that tell something new are kept.
function stepNote(s, r = {}) {
  const hit = r && r.clicked;
  if (s.action === 'click_element' && hit) return ['clicked', hit.id ?? s.element, hit.type, hit.name ? quote(hit.name) : ''].filter((x) => x !== '' && x !== undefined && x !== null).join(' ');
  if (s.action === 'click_text' && hit) return `clicked ${quote(hit.text ?? s.text)}`;
  if (s.action === 'focus_window' && r && r.focused) return `focused ${quote(r.focused.title)} (${r.focused.process || '?'})`;
  return String(s.action);
}

// Small local models send numbers as text and lists as text ("[10, 20]" or "10,20"):
// tidy a step first.
function numberList(v) {
  if (Array.isArray(v)) return v.map(Number);
  if (typeof v !== 'string') return v;
  try {
    const x = JSON.parse(v);
    if (Array.isArray(x)) return x.map(Number);
  } catch {
    // not JSON: maybe plain numbers with commas or spaces
  }
  const parts = v.trim().replace(/^[[(]|[\])]$/g, '').split(/[\s,]+/).filter(Boolean).map(Number);
  return parts.length && parts.every(Number.isFinite) ? parts : v;
}

const STEP_ALIASES = {
  click: 'left_click', leftclick: 'left_click', rightclick: 'right_click', middleclick: 'middle_click',
  doubleclick: 'double_click', tripleclick: 'triple_click', context_click: 'right_click',
  press_key: 'key', hotkey: 'key', type_text: 'type', write_text: 'type',
  focus: 'focus_window', switch_window: 'focus_window', activate_window: 'focus_window',
  drag: 'left_click_drag', drag_and_drop: 'left_click_drag', mouse_drag: 'left_click_drag',
  move: 'mouse_move', move_mouse: 'mouse_move', wait_for: 'wait',
};

function cleanStep(step) {
  const s = { ...(step && typeof step === 'object' ? step : {}) };
  if (typeof s.action === 'string') {
    const raw = s.action.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (raw === 'click' && s.text && s.coordinate === undefined && s.coordinates === undefined && s.x === undefined && s.element === undefined) s.action = 'click_text';
    else s.action = STEP_ALIASES[raw] || raw;
  }
  if (s.coordinate === undefined) {
    const alt = s.coordinates ?? s.point ?? s.position;
    if (alt !== undefined) s.coordinate = alt;
    if (s.coordinate === undefined && s.start_coordinate === undefined && s.x !== undefined && s.y !== undefined && s.x !== '' && s.y !== '' && Number.isFinite(Number(s.x)) && Number.isFinite(Number(s.y))) {
      s.coordinate = [Number(s.x), Number(s.y)];
    }
  }
  if (s.start_coordinate === undefined) {
    const alt = s.start ?? s.from;
    if (alt !== undefined) s.start_coordinate = alt;
  }
  if (s.action === 'left_click_drag' && s.coordinate === undefined) {
    const alt = s.end ?? s.to;
    if (alt !== undefined) s.coordinate = alt;
  }
  for (const k of ['coordinate', 'start_coordinate', 'region']) if (s[k] !== undefined) s[k] = numberList(s[k]);
  for (const k of ['element', 'scroll_amount', 'duration', 'seconds', 'count', 'occurrence', 'x', 'y']) {
    if (typeof s[k] === 'string' && s[k].trim() && Number.isFinite(Number(s[k]))) s[k] = Number(s[k]);
  }
  if (s.action === 'key' && (s.text === undefined || s.text === '')) {
    const alt = s.key ?? s.keys ?? s.combo ?? s.shortcut;
    if (alt !== undefined) s.text = Array.isArray(alt) ? alt.join('+') : String(alt);
  }
  if (s.action === 'type' && (s.text === undefined || s.text === '')) {
    const alt = s.value ?? s.content;
    if (alt !== undefined) s.text = String(alt);
  }
  if (s.action === 'wait' && s.duration === undefined && s.seconds !== undefined) s.duration = s.seconds;
  if (typeof s.scroll_direction === 'string') s.scroll_direction = s.scroll_direction.trim().toLowerCase();
  if (typeof s.button === 'string') s.button = s.button.trim().toLowerCase();
  if (s.all === 'true' || s.all === 'false') s.all = s.all === 'true';
  return s;
}

// A note in front of a result: on the same line after a picture, else on its own line.
function withNote(note, result) {
  const sep = result.content.some((b) => b.type === 'image') ? ' ' : '\n';
  return { ...result, content: result.content.map((b) => (b.type === 'text' ? { ...b, text: `${note}${sep}${b.text}` } : b)) };
}

// One action, or a batch of steps, then ONE look. A batch stops at the first error and
// says which step failed. A batch that ends with an observing step uses it as the look.
async function useComputer(c, deps, a, signal) {
  const batch = Array.isArray(a.actions) && a.actions.length > 0;
  if (batch && a.actions.length > MAX_STEPS) return fail(`Up to ${MAX_STEPS} steps per call.`);
  if (!batch && !a.action) return fail('Give an action, or actions: a list of steps.');
  const steps = (batch ? a.actions : [a]).map(cleanStep);
  // A look in the middle of a batch would be thrown away; ask for it as the last step or its own call.
  for (let i = 0; i < steps.length - 1; i += 1) {
    if (LOOKING.has(steps[i].action)) return fail(`Step ${i + 1} (${steps[i].action}) is a look action. Make it the last step of actions, or its own call.`);
  }
  // A window or screen given on the call itself applies where the steps leave it open:
  // window to the first acting step that names none, screen to the look at the end.
  if (typeof a.window === 'string' && a.window.trim()) {
    const first = steps.find((s) => !LOOKING.has(s.action) && s.action !== 'focus_window' && s.action !== 'wait');
    if (first && !(typeof first.window === 'string' && first.window.trim())) first.window = a.window;
  }
  const last = steps[steps.length - 1];
  const finalLook = LOOKING.has(last.action) ? { ...last } : null;
  if (finalLook && a.screen && !finalLook.screen) finalLook.screen = a.screen;
  const acts = finalLook ? steps.slice(0, -1) : steps;
  if (!acts.length) return lookWith(c, deps, finalLook, signal);
  const notes = [];
  let held = false;
  let stopped = false;
  const release = async () => {
    if (!held) return;
    held = false;
    try { await c.act('left_mouse_up', {}); } catch { /* best effort */ }
  };
  for (const [i, s] of acts.entries()) {
    if (signal?.aborted) {
      await release();
      return fail(`Stopped${notes.length ? ` after: ${notes.join(', ')}` : ''}.`);
    }
    try {
      const r = await c.act(s.action, s, signal ? { signal } : undefined);
      if (s.action === 'left_mouse_down') held = true;
      if (s.action === 'left_mouse_up') held = false;
      notes.push(stepNote(s, r));
    } catch (e) {
      const wasStopped = /^Stopped[.:]/i.test(String(e?.message || '')) || Boolean(signal?.aborted);
      await release();
      if (wasStopped) stopped = true;
      if (steps.length === 1) throw e;
      return fail(`Step ${i + 1} of ${steps.length} (${s.action}) failed: ${e.message}${notes.length ? ` Done before it: ${notes.join(', ')}.` : ''}${wasStopped ? ' Stopped; nothing else was done.' : ''}`);
    }
    if (signal?.aborted) {
      await release();
      return fail(`Stopped after: ${notes.join(', ')}.`);
    }
  }
  if (signal?.aborted || stopped) {
    await release();
    return fail(`Stopped${notes.length ? ` after: ${notes.join(', ')}` : ''}.`);
  }
  const done = `Done: ${notes.join(', ')}.`;
  // waiting changes nothing by itself, so a wait alone gets no look unless one is asked for
  const look = LOOKS.includes(a.look) ? a.look : acts.every((s) => s.action === 'wait') ? 'none' : 'auto';
  try {
    if (finalLook) return withNote(done, await lookWith(c, deps, finalLook, signal));
    return await lookAfter(c, deps, done, { look, screen: a.screen, focused: acts[acts.length - 1].action === 'focus_window', signal });
  } catch (e) {
    await release();
    if (signal?.aborted || /^Stopped[.:]/i.test(String(e?.message || ''))) return fail(`Stopped${notes.length ? ` after: ${notes.join(', ')}` : ''}.`);
    return fail(`${done} Looking afterwards failed: ${e.message}`);
  }
}

// Web search with no API key: top results as a short numbered list (title, link, snippet).
// Great for quick facts, news, docs and prices without opening the browser.
export function webSearchToolDefs(deps = {}) {
  const fetchFn = deps.fetchFn || fetch;
  return [
    tool(
      'web_search',
      'Search the web with no API key. Use for quick facts, news, docs, prices or anything current. Returns top results with title, link and snippet.',
      { query: z.string(), count: z.number().int().min(1).max(10).optional() },
      async (a, extra) => {
        const query = String(a?.query ?? '').trim();
        if (!query) return fail('Say what to search for.');
        try {
          const r = await searchWeb({ query, limit: a?.count || 5, fetchFn, signal: extra?.signal });
          const lines = r.results.map((x, i) => `${i + 1}. ${x.title || x.url}\n   ${x.url}${x.snippet ? `\n   ${x.snippet}` : ''}`);
          return ok(`Web results for "${r.query}" (${r.engine}):\n${lines.join('\n')}`);
        } catch (e) {
          return fail(`Web search failed: ${e?.message || e}`);
        }
      },
    ),
  ];
}

// Open a website, app or file on sir's real desktop (in front of them, not in
// Ultron's private browser).
export function openToolDefs(deps = {}) {
  const cwd = deps.workDir || deps.cwd;
  const open = deps.openFn || ((args) => openTarget({ ...args, ...(cwd ? { cwd } : {}) }));
  return [
    tool(
      'open',
      "Open a website, app or file for sir on their real PC: a URL or site name in the default browser or a chosen one (app: chrome, edge), an app name (notepad), or a file/folder path. Use for 'open YouTube', 'open Chrome', 'open Discord', 'open Notepad'. Not your private browser.",
      { target: z.string(), app: z.string().optional() },
      async (a) => {
        const target = String(a?.target ?? '').trim();
        if (!target) return fail('Give a website, app or file to open.');
        try {
          const r = await open({ target, ...(a?.app ? { app: String(a.app) } : {}) });
          return ok(`Opened ${r?.target || target}${r?.where ? ` in ${r.where}` : ''}.`);
        } catch (e) {
          return fail(`Could not open ${target}: ${e?.message || e}`);
        }
      },
    ),
  ];
}

// Pictures: generate a new image or find a real photo, save it on this PC, show it in
// the chat as an image block, and open the saved file in the browser panel.
export function imageToolDefs(deps = {}) {
  // One preview size everywhere: tools, events and the window all cap inline pictures
  // at 4M base64 characters (about 3 MB decoded). Larger files still open in the browser.
  const maxShownBytes = 3 * 1024 * 1024;
  const imageDir = () => deps.paths?.images || join(deps.paths?.data || os.tmpdir(), 'images');
  const fetchFn = deps.fetchFn || fetch;
  const openInBrowser = async (file) => {
    try {
      if (typeof deps.browser?.open !== 'function') return false;
      await deps.browser.open(file);
      return true;
    } catch {
      return false;
    }
  };
  const pictureResult = async (r, intro) => {
    const file = String(r?.path || '');
    if (!file) throw new Error('No picture file was saved.');
    const bytes = statSync(file).size;
    if (bytes > maxShownBytes) {
      const opened = await openInBrowser(file);
      return ok(`${intro}\nSaved at ${file}. The picture is too big to show in the chat (${(bytes / 1048576).toFixed(1)} MB)${opened ? '; it is opened in the browser panel instead' : ''}.`);
    }
    const data = readFileSync(file).toString('base64');
    const opened = await openInBrowser(file);
    const where = `It is shown in the chat${opened ? ' and opened in the browser panel' : ''}.`;
    return {
      content: [
        { type: 'text', text: `${intro}\nSaved at ${file}. ${where}` },
        { type: 'image', data, mimeType: r.mime || 'image/jpeg' },
      ],
    };
  };
  return [
    tool(
      'generate_image',
      'Generate a new picture from a text prompt and save it on this PC; it is shown in the chat and opened in the browser panel. Use when sir asks to generate, draw, make or create a pic, image, art or picture. Write a detailed English prompt.',
      { prompt: z.string(), size: z.enum(['landscape', 'square', 'portrait']).optional() },
      async (a, extra) => {
        const prompt = String(a?.prompt ?? '').trim();
        if (!prompt) return fail('Give a text prompt that describes the picture to make.');
        try {
          const r = await generateImage({ prompt, size: a.size || 'landscape', dir: imageDir(), fetchFn, signal: extra?.signal });
          const intro = r.source === 'search'
            ? (r.note || 'The image generator did not answer, so I found a matching photo instead.')
            : `Generated a picture of "${prompt}".`;
          return await pictureResult(r, intro);
        } catch (e) {
          return fail(`Could not make the picture: ${e?.message || e}`);
        }
      },
    ),
    tool(
      'find_image',
      'Find a real photo or picture on the web, save it on this PC and show it in the chat and browser panel. Use when sir wants to see or search for a photo or reference image of something, not to make new art.',
      { query: z.string() },
      async (a, extra) => {
        const query = String(a?.query ?? '').trim();
        if (!query) return fail('Give what the picture should show.');
        try {
          const r = await findImage({ query, dir: imageDir(), fetchFn, signal: extra?.signal });
          const intro = `Found a photo of "${query}"${r.imageUrl ? ` from ${r.imageUrl}` : ''}.`;
          return await pictureResult(r, intro);
        } catch (e) {
          return fail(`Could not find a picture: ${e?.message || e}`);
        }
      },
    ),
  ];
}

export function computerToolDefs(deps) {
  return [
    tool(
      'computer',
      deps.computer ? COMPUTER_HELP : "Sir's screen, mouse and keyboard: Windows only, not available on this computer.",
      {
        action: z.enum(COMPUTER_ACTIONS).optional(),
        actions: z.array(z.looseObject({ action: z.string() })).max(MAX_STEPS).optional(),
        coordinate: z.union([z.array(z.number()), z.string()]).optional(),
        start_coordinate: z.union([z.array(z.number()), z.string()]).optional(),
        x: z.union([z.number(), z.string()]).optional(),
        y: z.union([z.number(), z.string()]).optional(),
        text: z.string().optional(),
        key: z.string().optional(),
        keys: z.string().optional(),
        value: z.string().optional(),
        content: z.string().optional(),
        scroll_direction: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.enum(['up', 'down', 'left', 'right']).optional()),
        scroll_amount: z.union([z.number(), z.string()]).optional(),
        duration: z.union([z.number(), z.string()]).optional(),
        seconds: z.union([z.number(), z.string()]).optional(),
        screen: z.enum(['primary', 'all']).optional(),
        element: z.union([z.number(), z.string()]).optional(),
        button: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.enum(['left', 'right', 'middle']).optional()),
        count: z.union([z.number(), z.string()]).optional(),
        occurrence: z.union([z.number(), z.string()]).optional(),
        max: z.number().int().optional().describe('observe: most elements to list; windows: most windows to list'),
        region: z.union([z.array(z.number()).length(4), z.string()]).optional(),
        window: z.string().optional().describe('window to focus first on type, key, click_text or coordinate click; with focus_window: the window to switch to'),
        all: z.boolean().optional(),
        look: z.enum(LOOKS).optional(),
      },
      async (a, extra) => {
        const c = deps.computer;
        if (!c) return fail("Ultron's cursor works on Windows only, and this computer isn't running Windows.");
        try {
          return await useComputer(c, deps, a || {}, extra?.signal);
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
  ];
}

export function sandboxToolDefs(deps) {
  const unavailable = () => fail(`Ultron's sandbox isn't available on this PC. ${deps.sandboxInfo?.reason || ''}`.trim());
  // Without Windows Sandbox the tools only explain that, so their descriptions stay tiny.
  const say = (text) => (deps.sandbox ? text : 'Windows Sandbox: not available on this PC.');
  return [
    tool(
      'sandbox_start',
      say("Start your sandbox: a throwaway Windows (Windows Sandbox) where you have absolute control: install or run anything risky, test, break things. Nothing touches sir's PC and it is wiped on close. Boots in about a minute; its window can also be driven with computer."),
      {},
      async () => {
        const sb = deps.sandbox;
        if (!sb) return unavailable();
        try {
          const r = await sb.start();
          return ok(`${r.already ? 'The sandbox was already running.' : `Sandbox is up (${r.seconds}s).`} Inside it, C:\\Ultron is shared with ${sb.dir} on sir's PC: put files for it in ${sb.files} (C:\\Ultron\\files inside). Run commands with sandbox_run (PowerShell). Start GUI apps with Start-Process so the command returns.`);
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
    tool(
      'sandbox_run',
      say('Run PowerShell inside your sandbox; returns the exit code and output. Nothing there is real, so no confirmations. One job at a time: Start-Process for long or windowed apps.'),
      { command: z.string(), timeout_s: z.number().optional() },
      async ({ command, timeout_s }) => {
        const sb = deps.sandbox;
        if (!sb) return unavailable();
        const cmd = String(command ?? '').trim();
        if (!cmd) return fail('Give a PowerShell command to run in the sandbox.');
        try {
          const r = await sb.run(cmd, { timeoutMs: Math.min(Math.max(Number(timeout_s) || 120, 5), 1800) * 1000 });
          return ok(`exit ${r.exitCode} (${r.seconds}s)\n${headTail(r.output, SANDBOX_CAP, 'filter the output in the command (Select-Object -Last 40, head, tail)') || '(no output)'}`);
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
    tool(
      'sandbox_stop',
      say("Close your sandbox and wipe it (files in the shared folder on sir's PC stay)."),
      {},
      async () => {
        const sb = deps.sandbox;
        if (!sb) return unavailable();
        try {
          await sb.stop();
          return ok('Sandbox closed and wiped. Files in the shared folder on sir\'s PC were kept.');
        } catch (e) {
          return fail(e.message);
        }
      },
    ),
  ];
}

export function createUltronMcpServer(deps) {
  return lean(createSdkMcpServer({ name: 'ultron', version: VERSION, tools: ultronToolDefs(deps), alwaysLoad: true }));
}

// Claude reads every tool's definition again with every step. Each carries a "$schema" line that
// says nothing to it, so that line is taken out of the list on its way to the engine.
export function lean(server) {
  const { instance } = server;
  const connect = instance.connect.bind(instance);
  instance.connect = (transport) => {
    const send = transport.send.bind(transport);
    transport.send = (message, ...rest) => {
      for (const t of message?.result?.tools || []) delete t.inputSchema?.$schema;
      return send(message, ...rest);
    };
    return connect(transport);
  };
  return server;
}
