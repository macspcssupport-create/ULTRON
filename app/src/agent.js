// One chat turn: hand sir's message to the Claude Code engine (Agent SDK),
// stream what it does back to the window, and save the result.
import { createEventMapper } from './events.js';
import { makeGuardHook } from './confirms.js';
import { buildUserContent } from './attachments.js';
import { engineEnv, engineHasNotes } from './engine.js';
import { addUsage, localDate } from './usage.js';
import { makeBackupHook } from './backups.js';
import { TEAM, teamFor, SESSION_ONLY_TOOLS, NOT_HERE, SKILLS_NOT_HERE } from './team.js';
import { randomUUID } from 'node:crypto';
import { describeTool } from './activity.js';

export function buildOptions({ settings, paths, persona, tools, guardHook, backupHook, abortController, resume, title, maxBudgetUsd, extraDisallowed = [], model, effort, cwd, agents }) {
  return {
    model: model || settings.model,
    effort: effort || settings.effort,
    thinking: { type: 'adaptive', display: 'summarized' }, // short summaries of the reasoning, shown as thoughts
    cwd: cwd || settings.workDir,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: persona },
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    settingSources: [],
    settings: {
      skillOverrides: Object.fromEntries(SKILLS_NOT_HERE.map((name) => [name, 'off'])),
      ...(engineHasNotes(paths.engine) ? {} : { autoMemoryEnabled: false }),
    },
    plugins: [{ type: 'local', path: paths.plugin }, ...(paths.mySkills ? [{ type: 'local', path: paths.mySkills }] : [])],
    skills: 'all',
    mcpServers: tools && Object.keys(tools).length ? tools : undefined,
    allowedTools: ['Grep', 'Glob'],
    disallowedTools: ['AskUserQuestion', ...SESSION_ONLY_TOOLS, ...NOT_HERE, ...extraDisallowed],
    agents: agents || TEAM,
    maxBudgetUsd: maxBudgetUsd > 0 ? maxBudgetUsd : undefined,
    hooks: { PreToolUse: [{ hooks: backupHook ? [guardHook, backupHook] : [guardHook], timeout: 900, onFailure: 'block' }] },
    includePartialMessages: true,
    abortController,
    resume: resume || undefined,
    title: resume ? undefined : title,
    env: engineEnv({ settings, paths }),
  };
}

export function nowInNewYork(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${f.format(date)} ET`;
}

const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const RECAP_ACTIONS = 8; // tool actions named per local reply; the rest are counted
const RECAP_TEXT = 1400; // characters per user or local text block in the handoff
const RECAP_DID = 600; // characters for the one-line action list
const RECAP_LIMIT = 8000; // total characters of handoff context

// A local reply's tool actions in one line ("did: Ran: npm test; Wrote C:\x.txt"),
// so Claude knows what changed without the cost of the tool output.
function localActions(segments = []) {
  const tools = segments.filter((x) => x && x.type === 'tool');
  if (!tools.length) return '';
  const shown = tools.slice(0, RECAP_ACTIONS);
  const named = shown.map((x) => `${describeTool(x.name, x.input)}${x.isError ? ' (failed)' : ''}`);
  const rest = tools.length - shown.length;
  const hiddenFailed = rest ? tools.slice(RECAP_ACTIONS).filter((x) => x.isError).length : 0;
  const more = rest ? `; ${rest} more${hiddenFailed ? ` (${hiddenFailed} failed)` : ''}` : '';
  return `did: ${named.join('; ')}${more}`;
}

// What sir and the local brain said and did in a chat since Claude last answered there.
// Claude resumes its own session, which never saw those turns, so they ride along as a note.
export function localRecap(messages, address = 'sir') {
  if (!Array.isArray(messages)) return '';
  let i = messages.length - 1;
  while (i >= 0 && !(messages[i]?.role === 'assistant' && messages[i].brain?.kind !== 'local')) i -= 1;
  const since = messages.slice(i + 1);
  if (!since.some((m) => m?.role === 'assistant' && m.brain?.kind === 'local')) return '';
  const lines = since.map((m) => {
    if (!m) return '';
    if (m.role === 'user') {
      const text = String(m.text ?? '').trim();
      return text ? `${address}: ${clip(text, RECAP_TEXT)}` : '';
    }
    if (m.role !== 'assistant') return '';
    const segs = Array.isArray(m.segments) ? m.segments : [];
    const t = segs.filter((x) => x?.type === 'text').map((x) => String(x.text ?? '')).join('\n').trim();
    const did = localActions(segs);
    const err = typeof m.error === 'string' && m.error.trim() ? `(error: ${clip(m.error.trim(), 300)})` : '';
    const body = [did && `(${clip(did, RECAP_DID)})`, t && clip(t, RECAP_TEXT), err].filter(Boolean).join(' ');
    return body ? `local brain: ${body}` : '';
  }).filter(Boolean);
  while (lines.length > 1 && lines.join('\n').length > RECAP_LIMIT) lines.shift();
  return `(While you were unavailable, ${address} talked with Ultron's local brain in this chat. You did not see it; here it is. Continue from this state, verify before redoing work, and do not repeat actions that already succeeded:\n${lines.join('\n')}\n)`;
}

// Extra switches:
// - guardOn: a live check for the safety check (sir can flip HACK MODE mid-reply);
//   without it, the settings as they were when the turn started decide (guard on and
//   HACK MODE off).
// - hack: HACK MODE for this turn: no file backups and nothing in the activity log.
//   It does not decide the safety check: guardOn (or the settings) does.
// - cwd: work in another folder than the workspace (self-improve's staging copy).
export async function runTurn({ chat, text, shownText, attachments, settings, paths, persona, tools, chats, confirms, emit, queryFn, registerTurn, log, usage, backups, budgetLeftUsd, extraDisallowed, interactive = true, now = new Date(), brain = null, activity = null, guardOn = null, hack = settings?.hackMode === true, cwd = null }) {
  const { content, saved } = buildUserContent(text, attachments, paths.uploads);
  const budgetNote = budgetLeftUsd > 0 ? ` · Spending limit: $${budgetLeftUsd < 0.01 ? budgetLeftUsd.toFixed(4) : budgetLeftUsd.toFixed(2)} left today` : '';
  const saverNote = brain?.saver ? ' · Saving credits: running on Haiku' : '';
  content.push({ type: 'text', text: `(Current time: ${nowInNewYork(now)}${budgetNote}${saverNote})` });
  chat.messages.push({ role: 'user', text: String(shownText ?? text ?? ''), attachments: saved, ts: Date.now() });
  chats.save(chat);

  const reply = { role: 'assistant', id: randomUUID(), segments: [], ts: Date.now() };
  if (brain) reply.brain = { kind: 'claude', model: brain.model, tier: brain.tier, auto: brain.auto, saver: brain.saver };
  const seg = (s) => reply.segments.push(s);
  const lastText = () => {
    const last = reply.segments.at(-1);
    return last && last.type === 'text' ? last : null;
  };
  const toolSeg = new Map();
  let newThought = true;
  const logged = new Map(); // tool use id -> activity entry id
  const record = (fn) => {
    if (!activity || hack) return; // HACK MODE keeps no activity log
    try {
      fn();
    } catch (e) {
      log?.(`activity log: ${e.message}`);
    }
  };

  // The engine keeps sessions per working folder, so only a session started in this
  // folder can be resumed; a turn in another folder starts a fresh one.
  const workDir = cwd || settings.workDir;
  const resume = chat.sessionId && (chat.sessionCwd || settings.workDir) === workDir ? chat.sessionId : undefined;
  let fresh = !resume;

  const send = (ev) => {
    switch (ev.type) {
      case 'session':
        if (fresh) {
          fresh = false;
          chat.sessionId = ev.sessionId;
          if (cwd) chat.sessionCwd = workDir;
          else delete chat.sessionCwd;
        }
        break;
      case 'text': {
        const t = lastText();
        if (t) t.text += ev.delta;
        else seg({ type: 'text', text: ev.delta });
        break;
      }
      case 'thinking':
        newThought = true; // a new reasoning block starts its own thought
        break;
      case 'thought': {
        const last = reply.segments.at(-1);
        if (last && last.type === 'thought' && !newThought) last.text += ev.delta;
        else seg({ type: 'thought', text: ev.delta });
        newThought = false;
        break;
      }
      case 'tool_start': {
        const s = { type: 'tool', id: ev.id, name: ev.name, input: ev.input, sub: ev.sub, output: null, isError: false };
        toolSeg.set(ev.id, s);
        seg(s);
        record(() => logged.set(ev.id, activity.add({ chatId: chat.id, replyId: reply.id, tool: ev.name, summary: describeTool(ev.name, ev.input), sub: Boolean(ev.sub) })));
        break;
      }
      case 'tool_end': {
        const s = toolSeg.get(ev.id);
        if (s) Object.assign(s, { output: ev.output, isError: ev.isError, ...(ev.images?.length ? { images: ev.images } : {}) });
        if (logged.has(ev.id)) record(() => activity.finish(logged.get(ev.id), { ok: !ev.isError }));
        break;
      }
      case 'done':
        Object.assign(reply, { costUsd: ev.costUsd, durationMs: ev.durationMs });
        break;
      case 'usage':
        if (ev.phase === 'final') {
          reply.usage = ev.totals;
          chat.usage = addUsage(chat.usage, ev.totals);
          usage?.add(localDate(now), ev.totals);
        }
        break;
      case 'error':
        reply.error = ev.message;
        break;
      default:
        break;
    }
    emit(ev);
  };

  const abortController = new AbortController();
  let finish;
  const finished = new Promise((r) => { finish = r; });
  async function* prompt() {
    yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
    await finished; // keep the engine's input open until this turn's result
  }

  // The guard stays hooks[0]: in HACK MODE it is simply off, so nothing asks first.
  const isOn = typeof guardOn === 'function' ? guardOn : () => settings.guard !== false && settings.hackMode !== true;
  const guardHook = makeGuardHook({ isOn, emit: send, confirms, chatId: chat.id, interactive });
  const backupHook = backups && !hack ? makeBackupHook({ backups, replyId: reply.id }) : null;
  const options = buildOptions({ settings, paths, persona, tools, guardHook, backupHook, abortController, resume, title: chat.title, maxBudgetUsd: budgetLeftUsd, extraDisallowed, model: brain?.model, effort: brain?.effort, cwd: workDir, agents: teamFor({ hack, address: settings.address }) });
  const map = createEventMapper();
  let q;
  let gotResult = false;
  try {
    q = queryFn({ prompt: prompt(), options });
    registerTurn?.({ query: q, abortController, finish });
    for await (const msg of q) {
      for (const ev of map(msg)) send(ev);
      if (msg.type === 'result') {
        gotResult = true;
        finish();
      }
    }
  } catch (err) {
    log?.(`turn failed: ${err?.stack || err}`);
    // After a result the engine re-throws the same failure; it has already been shown.
    if (!gotResult) send({ type: 'error', code: 'engine', message: friendlyEngineError(err) });
  } finally {
    finish();
    reply.changes = backups && !hack ? backups.list(reply.id).length : 0;
    chat.messages.push(reply);
    chats.save(chat);
    emit({ type: 'reply', id: reply.id, changes: reply.changes, ...(reply.brain ? { brain: reply.brain } : {}) });
  }
  return reply;
}

function friendlyEngineError(err) {
  const msg = String(err?.message || err || 'Unknown engine error');
  if (/aborted|abort/i.test(msg)) return 'Stopped, sir.';
  if (/not logged in|\/login|invalid api key|authentication/i.test(msg)) {
    return "Ultron couldn't sign in to Anthropic. Open Settings and sign in with your Anthropic Console account, or check the API key you pasted.";
  }
  if (/out of credits|credit balance|billing|payment required/i.test(msg)) {
    return 'Your Anthropic Console account is out of credits. Add credits at platform.claude.com under Billing, or switch the Brain to Local.';
  }
  if (/rate\s?limit|too many requests|\b429\b|overloaded|\b529\b/i.test(msg)) {
    return 'Claude is busy or rate-limited right now, sir. Wait a moment and try again.';
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(msg)) {
    return 'The engine timed out, sir. Check your connection and try again.';
  }
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|fetch failed|socket hang up/i.test(msg)) {
    return "Ultron couldn't reach Anthropic, sir. Check your internet connection and try again.";
  }
  if (/ENOENT|not found|spawn/i.test(msg)) {
    return `Ultron's engine could not start (${msg}). Run "INSTALL ULTRON" again to repair it.`;
  }
  return msg;
}
