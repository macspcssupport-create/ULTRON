// The activity log: every tool Ultron uses, kept per day, so sir can see what it did,
// above all on its own (scheduled tasks, watchers). One JSON line per event, so a busy
// reply only ever appends.
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { localDate } from './usage.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX = 160;

const firstLine = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
const fit = (s) => {
  const one = [...firstLine(s)]; // code points, so an emoji is never cut in half
  return one.length > MAX ? `${one.slice(0, MAX - 1).join('')}…` : one.join('');
};

// "mcp__ultron__schedule_task" -> "Schedule task"; "SomethingNew" -> "Something new".
function label(tool) {
  const words = String(tool || 'a tool').replace(/^mcp__.+?__/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : 'A tool';
}

const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const chars = (t) => {
  const n = Array.from(String(t ?? '')).length; // code points, so an emoji is one character
  return `${n} character${n === 1 ? '' : 's'}`;
};
const CLICK_WORDS = { left_click: 'clicked', right_click: 'right-clicked', middle_click: 'middle-clicked', double_click: 'double-clicked', triple_click: 'triple-clicked' };

// One computer step in plain words ("clicked element 12", "pressed ctrl+s"), or null for
// the plain mouse moves that read best as "Mouse/keyboard: <action>". Typed text is never
// written down, only its length: it can be private.
function computerStep(s = {}) {
  const o = s && typeof s === 'object' ? s : {};
  const a = String(o.action || '');
  switch (a) {
    case 'screenshot': return 'looked at the screen';
    case 'zoom': return 'zoomed in on the screen';
    case 'observe': return 'listed the controls on screen';
    case 'read_text': return 'read text on screen';
    case 'windows': return 'listed the open windows';
    case 'cursor_position': return 'checked where the cursor is';
    case 'click_element': return `clicked element ${o.element ?? '?'}`;
    case 'click_text': return `clicked "${firstLine(o.text)}"`;
    case 'focus_window': return `focused ${firstLine(o.window) || 'a window'}`;
    case 'type': return `typed ${chars(o.text)}`;
    case 'key': return `pressed ${firstLine(o.text) || 'a key'}`;
    case 'scroll': return `scrolled ${o.scroll_direction || 'down'}`;
    case 'wait': return `waited ${Number(o.duration) || 1}s`;
    default:
      return CLICK_WORDS[a] && o.element !== undefined && o.element !== null ? `${CLICK_WORDS[a]} element ${o.element}` : null;
  }
}

// A computer call: one action, or a batch of steps ("Clicked element 4, typed 5 characters, pressed Return").
function describeComputer(i = {}) {
  const o = i && typeof i === 'object' ? i : {};
  const steps = Array.isArray(o.actions) && o.actions.length ? o.actions : [o];
  const words = (s) => computerStep(s) || String(s?.action || 'action').replace(/_/g, ' ');
  if (steps.length === 1) {
    const one = computerStep(steps[0] || {});
    return one ? capital(one) : `Mouse/keyboard: ${words(steps[0] || {})}`;
  }
  return capital(steps.map((s) => words(s || {})).join(', '));
}

// What Ultron did in its own browser.
function describeBrowser(action, i) {
  const target = i.ref ? String(i.ref).replace(/^\[?(ref=)?|\]$/g, '') : i.selector || (Number.isFinite(i.x) ? `at ${i.x},${i.y}` : '');
  switch (action) {
    case 'browser_open': return `Opened ${i.url || 'a page'}`;
    case 'browser_read': return i.mode === 'text' ? 'Read the page text' : 'Read the page';
    case 'browser_screenshot': return 'Looked at the browser';
    case 'browser_click': return `Browser: clicked ${target || 'the page'}`;
    case 'browser_type': return `Browser: typed ${chars(i.text)}${target ? ` into ${target}` : ''}`;
    case 'browser_select': {
      const choice = i.label !== undefined && String(i.label) !== '' ? `"${firstLine(i.label)}"` : i.value !== undefined && String(i.value) !== '' ? `"${firstLine(i.value)}"` : Number.isFinite(Number(i.index)) && i.index !== undefined && i.index !== null ? `option ${i.index}` : 'an option';
      return `Browser: selected ${choice}${target ? ` in ${target}` : ''}`;
    }
    case 'browser_hover': return `Browser: hovered over ${target || 'an element'}`;
    case 'browser_wait': {
      if (i.selector) return `Browser: waited for ${firstLine(i.selector)}`;
      if (i.text) return `Browser: waited for "${firstLine(i.text)}"`;
      const ms = Number(i.ms);
      return `Browser: waited ${Number.isFinite(ms) && ms > 0 ? (ms >= 1000 ? `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)}s` : `${ms}ms`) : 'a moment'}`;
    }
    case 'browser_press': return `Browser: pressed ${i.keys || 'a key'}`;
    case 'browser_scroll': return 'Browser: scrolled';
    case 'browser_eval': return `Browser: ran ${firstLine(i.expression)}`;
    case 'browser_console': return 'Checked the browser console';
    case 'browser_nav': return i.action === 'close' ? 'Closed the browser' : `Browser: ${i.action || 'navigated'}`;
    default: return null;
  }
}

// One plain line for what a tool call did.
export function describeTool(tool, input = {}) {
  const name = String(tool || '');
  const i = input || {};
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return i.command ? fit(`Ran: ${firstLine(i.command)}`) : 'Ran a command';
    case 'Write':
      return fit(`Wrote ${i.file_path || 'a file'}`);
    case 'Edit':
    case 'MultiEdit':
      return fit(`Edited ${i.file_path || 'a file'}`);
    case 'NotebookEdit':
      return fit(`Edited ${i.notebook_path || 'a notebook'}`);
    case 'Read':
      return fit(`Read ${i.file_path || 'a file'}`);
    case 'Glob':
    case 'Grep':
      return fit(`Searched files: ${i.pattern || ''}`);
    case 'WebFetch':
      return fit(`Opened ${i.url || 'a web page'}`);
    case 'WebSearch':
      return fit(`Searched the web: ${i.query || ''}`);
    case 'Agent':
    case 'Task':
      return fit(`Asked ${i.subagent_type || 'a helper'}: ${i.description || ''}`);
    default:
      break;
  }
  if (name.startsWith('mcp__')) {
    const short = name.replace(/^mcp__.+?__/, '');
    if (short.startsWith('browser_')) {
      const said = describeBrowser(short, i);
      if (said) return fit(said);
    }
    switch (short) {
      case 'computer':
        return fit(describeComputer(i));
      case 'screenshot':
        return 'Looked at the screen';
      case 'schedule_task':
        return fit(`Scheduled: ${i.title || ''}`);
      case 'cancel_task':
        return fit(`Cancelled the task ${i.task || ''}`);
      case 'watch_folder':
        return fit(`Watching ${i.folder || 'a folder'}`);
      case 'stop_watcher':
        return fit(`Stopped watching: ${i.title || ''}`);
      case 'ask_sir':
        return fit(`Asked: ${i.question || ''}`);
      case 'sandbox_run':
        return fit(`Ran in the sandbox: ${firstLine(i.command)}`);
      case 'remember':
        return fit(`Remembered: ${i.fact || ''}`);
      case 'forget':
        return fit(`Forgot: ${i.words || ''}`);
      case 'recall':
        return fit(`Searched past chats: ${i.query || ''}`);
      case 'context_map':
        return fit(i.query ? `Searched its mind map: ${i.query}` : 'Read its mind map');
      case 'open_dot':
        return fit(`Opened a dot in its mind: ${i.id || ''}`);
      case 'save_skill':
        return fit(`Learned the ${i.name || ''} skill`);
      case 'forget_skill':
        return fit(`Forgot the ${i.name || ''} skill`);
      case 'project_open':
        return fit(`Opened the ${i.name || ''} project`);
      case 'project_save':
        return fit(`Updated the ${i.name || ''} project`);
      case 'generate_image':
        return fit(i.prompt ? `Generated a picture: ${i.prompt}` : 'Generated a picture');
      case 'find_image':
        return fit(i.query ? `Found a picture: ${i.query}` : 'Found a picture');
      case 'web_search':
        return fit(i.query ? `Searched the web: ${i.query}` : 'Searched the web');
      case 'open':
        return fit(`Opened ${i.target || 'an item'}${i.app ? ` in ${i.app}` : ''}`);
      default:
        break;
    }
  }
  return label(name);
}

export class ActivityLog {
  #where = new Map(); // entry id -> the day file it went into

  constructor(dir, { now = Date.now } = {}) {
    this.dir = dir;
    this.now = now;
  }

  #append(date, value) {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(join(this.dir, `${date}.jsonl`), `${JSON.stringify(value)}\n`);
  }

  add({ chatId, replyId, tool, summary, sub }) {
    const id = randomUUID();
    const at = this.now();
    const date = localDate(new Date(at));
    this.#append(date, { id, at, chatId: chatId || null, replyId: replyId || null, tool: String(tool || ''), summary: String(summary || ''), ...(sub ? { sub: true } : {}) });
    this.#where.set(id, date);
    return id;
  }

  finish(id, opts = {}) {
    if (typeof id !== 'string' || !id) return;
    const date = this.#where.get(id) || localDate(new Date(this.now()));
    this.#where.delete(id);
    this.#append(date, { id, ok: opts?.ok === true, endedAt: this.now() });
  }

  // A day's entries, newest first. ok: true, false, or null while still running.
  day(date) {
    if (!DAY.test(String(date))) return [];
    let text;
    try {
      text = readFileSync(join(this.dir, `${date}.jsonl`), 'utf8');
    } catch {
      return [];
    }
    const byId = new Map();
    let seq = 0; // file order breaks ties between entries made in the same millisecond
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (!ev || typeof ev !== 'object' || Array.isArray(ev) || typeof ev.id !== 'string' || !ev.id) continue;
      if (typeof ev.summary === 'string') {
        const at = Number.isFinite(ev.at) ? ev.at : 0;
        byId.set(ev.id, { ...ev, at, ok: null, seq: seq++ });
      } else if ('ok' in ev) {
        const e = byId.get(ev.id);
        if (e) {
          Object.assign(e, { ok: ev.ok === true });
          if (Number.isFinite(ev.endedAt)) e.endedAt = ev.endedAt;
        }
      }
    }
    return [...byId.values()].sort((a, b) => ((b.at || 0) - (a.at || 0)) || (b.seq - a.seq)).map(({ seq: _, ...e }) => e);
  }

  prune(days = 30) {
    // A bad value must never turn into an invalid date and delete the whole log.
    if (typeof days !== 'number' && typeof days !== 'string') return 0;
    const span = Number(days);
    if (!Number.isFinite(span) || span < 0) return 0;
    const cutoff = localDate(new Date(this.now() - span * 24 * 60 * 60 * 1000));
    let names = [];
    try {
      names = readdirSync(this.dir);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      const m = name.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/);
      if (m && m[1] < cutoff) {
        try {
          rmSync(join(this.dir, name), { force: true });
          removed += 1;
        } catch {
          // A file that cannot be removed stays; keep pruning the rest.
        }
      }
    }
    return removed;
  }
}
