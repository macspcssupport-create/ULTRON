// Ultron's settings, saved as JSON in sir's data folder. The API key never
// leaves this module except into the engine's environment.
import { LOCAL_MODEL_NAME } from './local.js';
import { join } from 'node:path';
import { readJson, writeJson } from './store.js';

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5', note: 'Default. Smart and fast.' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', note: 'Most capable. Costs about 2x Opus.' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', note: 'Quicker and cheaper.' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', note: 'Fastest and cheapest.' },
];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// How much detail screenshots carry (the Computer's tiers): more detail costs more tokens.
export const SCREEN_DETAILS = ['low', 'medium', 'standard', 'high'];
const THEMES = ['dark', 'light'];
const yesNo = (key) => (v) => typeof v === 'boolean' || `${key} must be true or false`;
const CONTROL = /[\u0000-\u001f\u007f]/;
const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function defaults(home) {
  return {
    apiKey: '',
    model: 'claude-opus-5-5',
    effort: 'high',
    guard: true,
    voiceReplies: false,
    theme: 'dark',
    workDir: join(home, 'Documents', 'Ultron Workspace'),
    address: 'sir',
    dailyBudgetUsd: 0,
    brain: 'auto',
    saverAfterUsd: 0,
    localModel: '',
    hackMode: false, // HACK MODE: no confirmations, backups, activity log or unattended limits
    screenDetail: 'medium',
    localTools: true, // the local brain may use tools (shell, files, screen, browser)
    improveReview: false, // self-improve waits for sir's Apply instead of applying by itself
    digests: 'auto',
  };
}

const VALIDATORS = {
  apiKey: (v) => (typeof v === 'string' && v.length <= 512 && !CONTROL.test(v)) || 'apiKey must be text under 512 characters without control characters',
  model: (v) => MODELS.some((m) => m.id === v) || `Unknown model "${v}"`,
  effort: (v) => EFFORTS.includes(v) || `Unknown effort "${v}"`,
  guard: (v) => typeof v === 'boolean' || 'guard must be true or false',
  voiceReplies: (v) => typeof v === 'boolean' || 'voiceReplies must be true or false',
  theme: (v) => THEMES.includes(v) || `Unknown theme "${v}"`,
  workDir: (v) => (typeof v === 'string' && v.trim().length > 0 && v.length <= 1024 && !CONTROL.test(v)) || 'workDir must be a folder path',
  address: (v) => (typeof v === 'string' && v.trim().length > 0 && v.length <= 40 && !CONTROL.test(v)) || 'address must be short text',
  dailyBudgetUsd: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10000) || 'Daily spending limit must be a dollar amount of 0 or more (0 = no limit)',
  brain: (v) => ['auto', 'pinned', 'local'].includes(v) || `Unknown brain "${v}"`,
  saverAfterUsd: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10000) || 'Switch to Haiku after: a dollar amount of 0 or more (0 = off)',
  localModel: (v) => (typeof v === 'string' && (v === '' || (v.length <= 100 && LOCAL_MODEL_NAME.test(v)))) || 'That local model name has characters Ollama does not use',
  hackMode: yesNo('hackMode'),
  screenDetail: (v) => SCREEN_DETAILS.includes(v) || `Unknown screen detail "${v}" (low, medium, standard or high)`,
  localTools: yesNo('localTools'),
  improveReview: yesNo('improveReview'),
  digests: (v) => ['auto', 'local', 'off'].includes(v) || 'Chat digests: Local, then Haiku; Local only; or Off',
};

export class Settings {
  constructor(file, { home }) {
    this.file = file;
    this.home = home;
    const raw = readJson(file, {});
    const saved = isPlainObject(raw) ? raw : {}; // a damaged or wrong-shaped file never breaks startup
    this.value = { ...defaults(home) };
    for (const k of Object.keys(VALIDATORS)) {
      if (!hasOwn(saved, k)) continue;
      const v = typeof saved[k] === 'string' ? saved[k].trim() : saved[k];
      if (VALIDATORS[k](v) === true) this.value[k] = v;
    }
  }

  get() {
    return { ...this.value };
  }

  publicView() {
    const { apiKey, ...rest } = this.value;
    return { ...rest, hasApiKey: Boolean(apiKey) };
  }

  update(patch) {
    if (!isPlainObject(patch)) return this.publicView(); // arrays, null and primitives hold no settings
    const next = { ...this.value };
    let touched = false;
    for (const [k, raw] of Object.entries(patch)) {
      if (!hasOwn(VALIDATORS, k)) continue; // own keys only: never read toString or prototype fields
      const v = typeof raw === 'string' ? raw.trim() : raw;
      const ok = VALIDATORS[k](v);
      if (ok !== true) throw new Error(ok);
      next[k] = v;
      touched = true;
    }
    if (!touched) return this.publicView();
    writeJson(this.file, next); // write first: a failed save leaves the old settings in memory
    this.value = next;
    return this.publicView();
  }
}
