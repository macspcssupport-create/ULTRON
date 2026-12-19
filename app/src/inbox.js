// Sir's inbox: questions Ultron left while working on its own (scheduled runs,
// watchers). Sir's answer starts that work again, in the same chat.
import { randomUUID } from 'node:crypto';
import { readJson, writeJson } from './store.js';
import { rulesFor } from './scheduler.js';

const KEEP = 200;
const MAX_QUESTION = 1000;
const MAX_OPTIONS = 6;
const MAX_OPTION = 100;
const MAX_ANSWER = 2000;

const fail = (message, code) => Object.assign(new Error(message), { code });

export class InboxStore {
  constructor(file, { now = Date.now } = {}) {
    this.file = file;
    this.now = now;
  }

  #read() {
    const v = readJson(this.file, []);
    if (!Array.isArray(v)) return [];
    // Normalize older or damaged entries so the window always gets the shape it expects.
    return v.filter((i) => i && typeof i.id === 'string' && i.id && typeof i.question === 'string').map((i) => ({
      ...i,
      source: i.source && typeof i.source === 'object' ? { kind: String(i.source.kind || ''), id: String(i.source.id || ''), title: String(i.source.title || '') } : { kind: '', id: '', title: '' },
      chatId: typeof i.chatId === 'string' ? i.chatId : null,
      options: Array.isArray(i.options) ? i.options.filter((o) => typeof o === 'string') : [],
      askedAt: Number.isFinite(i.askedAt) ? i.askedAt : 0,
      answer: typeof i.answer === 'string' && i.answer.length ? i.answer : null,
      answeredAt: Number.isFinite(i.answeredAt) ? i.answeredAt : null,
    }));
  }

  // Newest first; every open question is kept, then the newest answered ones.
  #write(items) {
    const sorted = [...items].sort((a, b) => (b.askedAt || 0) - (a.askedAt || 0));
    const open = sorted.filter((i) => i.answer === null);
    const answered = new Set(sorted.filter((i) => i.answer !== null).slice(0, Math.max(0, KEEP - open.length)));
    writeJson(this.file, sorted.filter((i) => i.answer === null || answered.has(i)));
  }

  all() {
    return this.#read().sort((a, b) => (b.askedAt || 0) - (a.askedAt || 0));
  }

  open() {
    return this.all().filter((i) => i.answer === null);
  }

  get(id) {
    return this.#read().find((i) => i.id === id) || null;
  }

  add({ source, chatId, question, options = [] }) {
    const q = String(question ?? '').trim();
    if (!q) throw fail('A question is needed.', 'empty');
    if (q.length > MAX_QUESTION) throw fail(`A question can be at most ${MAX_QUESTION.toLocaleString('en-US')} characters.`, 'long');
    if (!Array.isArray(options)) throw fail('options must be a list of short answers.', 'options');
    const opts = [...new Set(options.map((o) => String(o ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_OPTION)).filter(Boolean))];
    if (opts.length > MAX_OPTIONS) throw fail(`Give at most ${MAX_OPTIONS} options.`, 'options');
    const item = {
      id: randomUUID(),
      source: { kind: String(source?.kind || ''), id: String(source?.id || ''), title: String(source?.title || '') },
      chatId: chatId || null,
      question: q,
      options: opts,
      askedAt: this.now(),
      answer: null,
      answeredAt: null,
    };
    const items = this.#read();
    items.push(item);
    this.#write(items);
    return item;
  }

  answer(id, text) {
    const items = this.#read();
    const item = items.find((i) => i.id === id);
    if (!item) throw fail('That question is no longer in the inbox.', 'missing');
    if (item.answer !== null) throw fail('Already answered.', 'answered');
    const a = String(text ?? '').trim();
    if (!a) throw fail('Type an answer first.', 'empty');
    if (a.length > MAX_ANSWER) throw fail(`An answer can be at most ${MAX_ANSWER.toLocaleString('en-US')} characters.`, 'long');
    item.answer = a;
    item.answeredAt = this.now();
    this.#write(items);
    return item;
  }
}

// The prompt that starts the work again once sir has answered. It is another run on
// its own, so it carries the unattended rules: `rules` (lines) or HACK MODE's (`hack`).
export function followUpPrompt(item, { instructions = '', rules, hack = false } = {}) {
  const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const lines = [
    `[Follow-up · ${oneLine(item.source?.title) || 'Ultron'}]`,
    `Earlier in this chat, working on your own, you asked: "${oneLine(item.question)}"`,
    `The answer: "${oneLine(item.answer)}"`,
    ...rulesFor({ rules, hack }),
    'Carry on from where you stopped, using the answer.',
  ];
  if (instructions) lines.push('', `Task: ${instructions}`);
  return lines.join('\n');
}
