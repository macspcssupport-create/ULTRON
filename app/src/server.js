// Ultron's core: a small web server on 127.0.0.1 that the Ultron window talks to.
import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync, rmSync, existsSync, statSync, mkdirSync, accessSync, constants as fsConstants } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { join, resolve, extname, sep, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { isAllowedHost, checkApiRequest, SECURITY_HEADERS } from './security.js';
import { Settings, MODELS, EFFORTS } from './config.js';
import { ChatStore } from './chats.js';
import { Memory } from './memory.js';
import { Confirms, makeGuardHook } from './confirms.js';
import { runTurn, nowInNewYork, localRecap } from './agent.js';
import { buildPersona, upgradePersona, selfImproveRules } from './persona.js';
import { resolvePaths } from './paths.js';
import { createUltronMcpServer, ultronToolDefs } from './tools.js';
import { SkillBook } from './skills.js';
import { UsageStore, localDate } from './usage.js';
import { UltronBrowser, browserExecutable, probeBrowser } from './browser.js';
import { Computer, SCREEN_TIERS } from './computer.js';
import { HandsHelper } from './hands.js';
import { Sandbox } from './sandbox.js';
import { Backups } from './backups.js';
import { makeLogger, openFolder, launchConsoleLogin, engineAuthStatus } from './system.js';
import { Scheduler, taskPrompt, summarize } from './scheduler.js';
import { InboxStore, followUpPrompt } from './inbox.js';
import { Watchers, watcherPrompt } from './watchers.js';
import { ActivityLog } from './activity.js';
import { notifyDesktop } from './notify.js';
import { Autostart } from './autostart.js';
import { runChecks, formatReport } from './doctor.js';
import { makeProbes } from './probes.js';
import { chooseBrain, nextTier, tierOf } from './brain.js';
import { ollamaBase, ollamaFetch, ollamaStatus, ollamaCaps, detectHardware, tuneFor, recommendModel, localPersona, localAgentPersona, runLocalTurn, localSpeedTest, LOCAL_MODEL_NAME, SUGGESTED_MODELS, pullModel, localSummarize, agentContext } from './local.js';
import { createLocalToolkit, guardFromHook } from './localtools.js';
import { SelfImprove } from './improve.js';
import { typicalCosts, costGuideState } from './costs.js';
import { ProjectStore } from './projects.js';
import { enginePath, engineEnv } from './engine.js';
import { validateAttachments } from './attachments.js';
import { shouldWatchScreen } from './screenwatch.js';

// Top slip geometry, in CSS pixels. The window helper scales these by the display scale.
const MINI_WIDTH = 680;
const MINI_MIN_HEIGHT = 56;
const MINI_MAX_HEIGHT = 560;
const MINI_TOP = 0;
const MINI_RADIUS = 8;
import { buildMindGraph, contextMap, openDot } from './mind.js';
import { isLongChat, carryNote } from './fresh.js';
import { DigestStore, Digester, makeDigest, claudeAllowed, claudeSummarize, DIGEST_PROMPT } from './digests.js';
import { galleryPictures, findPicture, removePicture, setFavorite } from './pictures.js';
import { searchChats } from './search.js';

import { VERSION } from './version.js';

export { VERSION };
const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BODY = 30 * 1024 * 1024;
const FOLLOW_UP_WAIT_MS = 10 * 60 * 1000; // how long an answer waits for the run that asked to finish
const CAPS_TIMEOUT_MS = 8000; // how long Ollama gets to say what a model can do
const BOOT_WAIT_MS = 1800; // the boot facts answer within about 2 s: slow parts are left out
const GiB = 2 ** 30;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt']);
// Content types for the picture gallery (paths.images); anything else is never served.
const PICTURE_MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

// True when the browser accepts gzip (an explicit q=0 or a wildcard with q=0 refuses it).
function acceptsGzip(value) {
  const parts = String(value || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  let gzip = null;
  let star = null;
  for (const part of parts) {
    const [name, ...params] = part.split(';').map((s) => s.trim());
    let q = 1;
    for (const param of params) {
      const m = /^q\s*=\s*([0-9.]+)$/.exec(param);
      if (m) q = Number(m[1]);
    }
    if (name === 'gzip') gzip = q;
    else if (name === '*') star = q;
  }
  return (gzip ?? star ?? 0) > 0;
}

// Weak comparison for If-None-Match: a list of tags, "*", or W/"tag" all match our ETag.
function etagMatches(value, etag) {
  if (!value || !etag) return false;
  const bare = (s) => s.trim().replace(/^W\//, '');
  return String(value).split(',').some((part) => {
    const tag = part.trim();
    return tag === '*' || bare(tag) === bare(etag);
  });
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function platformName() {
  if (process.platform === 'win32') return `Windows (${os.release()})`;
  if (process.platform === 'darwin') return `macOS (${os.release()})`;
  return `${os.type()} (${os.release()})`;
}

function todayString(d = new Date()) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(d);
}

// Starter files in app/seed (if the app ships any) are copied in once; never over the user's own data.
const BROWSER_INPUTS = ['click', 'wheel', 'key', 'text', 'navigate', 'back', 'forward', 'reload'];
const r1 = (n) => Math.round(n * 10) / 10;

// A slow answer is not worth waiting for: after ms, take the fallback (errors too).
function within(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((r) => { setTimeout(() => r(fallback), ms).unref?.(); }),
  ]);
}

// The PC's drives and their space: every drive root that answers (Windows), else "/".
async function driveList({ platform = process.platform, statfsFn = statfs, waitMs = 800 } = {}) {
  const one = async (name, root) => {
    const st = await within(statfsFn(root), waitMs, null);
    if (!st || !(Number(st.blocks) > 0)) return null;
    return { name, totalGB: r1((st.blocks * st.bsize) / GiB), freeGB: r1((st.bavail * st.bsize) / GiB) };
  };
  if (platform !== 'win32') return [await one('/', '/')].filter(Boolean);
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split(''); // A: and B: are floppy drives: skipped
  return (await Promise.all(letters.map((l) => one(`${l}:`, `${l}:\\`)))).filter(Boolean);
}

// One line for sir about the last swap the updater reported.
function lastSwapNote(last, address = 'sir') {
  const why = last.reason ? ` ${String(last.reason).replace(/\s+/g, ' ').slice(0, 200)}` : '';
  if (last.kind === 'rollback' && last.status === 'applied') return `Rolled back to v${last.version}, ${address}.`;
  if (last.status === 'applied') return `Upgrade complete, ${address}: v${last.from} → v${last.version}${last.prompt ? ` (${String(last.prompt).slice(0, 120)})` : ''}.`;
  if (last.status === 'rolled-back') return `The upgrade to v${last.version} failed its start-up check, so I rolled back to v${last.from}, ${address}.${why}`;
  return `The update to v${last.version} failed, ${address}.${why}`;
}

export async function startServer({ dataDir, port = 7777, queryFn, home = os.homedir(), appDir = APP_DIR, makeTools, makeBrowser, makeComputer, makeSandbox, makeImprover, onShutdown, notifyDesktopFn = notifyDesktop, schedulerEveryMs = 30_000, watcherEveryMs = 10_000, probeBrowserFn = probeBrowser, doctorDeps = {}, ollama: ollamaOpts = {}, warmUp = false, digestEveryMs = 5 * 60_000, clock = () => Date.now(), freshLocalTimeoutMs = 60_000, demo = false, openFolderFn = openFolder }) {
  const paths = resolvePaths(dataDir, appDir);
  mkdirSync(paths.data, { recursive: true });
  const log = makeLogger(paths.logs);
  const settings = new Settings(paths.config, { home });
  try { mkdirSync(settings.get().workDir, { recursive: true }); } catch (e) { log(`work folder: ${e.message}`); }
  // A missing work folder must never break replies: make it again before each use.
  function ensureWorkDir(dir = settings.get().workDir) {
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch (e) {
      throw new HttpError(500, `Ultron can't use its work folder "${dir}": ${e.message}. Pick another folder in Settings.`);
    }
  }
  // HACK MODE and the safety check, read live: sir can flip them while a reply runs.
  const hackOn = () => settings.get().hackMode === true;
  const guardIsOn = () => {
    const c = settings.get();
    return c.guard !== false && c.hackMode !== true;
  };
  const chats = new ChatStore(paths.chats);
  const memory = new Memory(paths.memory);
  const usage = new UsageStore(join(paths.data, 'usage.json'));
  const projects = new ProjectStore(join(paths.data, 'projects.json'));
  const inbox = new InboxStore(join(paths.data, 'inbox.json'));
  const activity = new ActivityLog(join(paths.data, 'activity'));
  try { activity.prune(30); } catch (e) { log(`activity prune: ${e.message}`); }
  const projectList = () => projects.list().map(({ id, name, goal, nextSteps, updatedAt }) => ({ id, name, goal, nextSteps, updatedAt }));
  const backups = new Backups(join(paths.data, 'backups'));
  try { backups.prune(14); } catch (e) { log(`backup prune: ${e.message}`); }
  const skills = new SkillBook(paths.mySkills);
  try { skills.ensure(); } catch (e) { log(`my-skills: ${e.message}`); }
  const confirms = new Confirms();
  const active = new Map();
  const shutdownStops = new Set(); // chats whose reply shutdown stopped
  let closed = false;
  const token = randomBytes(24).toString('hex');

  // Live channel: browser frames and state, pushed to every open Ultron window.
  const live = new Set();
  let viewerOn = false; // the browser frame viewer is attached (one for all live windows)
  const broadcast = (ev) => {
    const line = `${JSON.stringify(ev)}\n`;
    for (const sub of live) {
      if (sub.res.destroyed || sub.res.writableEnded) continue;
      if (sub.busy && ev.type === 'frame') continue; // a slow window skips frames, never state
      if (!sub.res.write(line)) {
        sub.busy = true;
        sub.res.once('drain', () => { sub.busy = false; });
      }
    }
  };
  const browser = (makeBrowser || ((o) => new UltronBrowser(o)))({ profileDir: join(paths.data, 'browser-profile'), onState: (st) => broadcast({ type: 'browser', ...st }), log });
  const frameViewer = (f) => broadcast({ type: 'frame', ...f });
  // Ultron's cursor: Windows only (scripts/hands.ps1 drives the real mouse and keyboard).
  // Screenshots go out as JPEG at the detail sir picked (fewer tokens per look).
  const computer = makeComputer
    ? makeComputer()
    : process.platform === 'win32'
      ? new Computer({
          helper: new HandsHelper({ command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(appDir, 'scripts', 'hands.ps1')], log }),
          screenshotsDir: paths.screenshots,
          onActivity: (action) => broadcast({ type: 'computer', action }),
          tier: SCREEN_TIERS[settings.get().screenDetail] || SCREEN_TIERS.medium,
          format: 'jpeg',
        })
      : null;
  try { computer?.prune?.(); } catch (e) { log(`screenshots prune: ${e.message}`); }
  // Minimize strip: the app window shrinks to a slim always-on-top strip at the top of the
  // screen (scripts/hands.ps1 window_frame). The layout before the switch is kept in a
  // small file so the window can be put back exactly as it was, even after a restart.
  const miniFile = join(paths.data, 'mini-window.json');
  let miniOn = false;
  const readMiniFile = () => {
    try {
      const v = JSON.parse(readFileSync(miniFile, 'utf8'));
      return v && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  };
  const writeMiniFile = (value) => {
    try {
      writeFileSync(miniFile, JSON.stringify(value));
    } catch (e) {
      log(`mini window save: ${e.message}`);
    }
  };
  const clearMiniFile = () => {
    try {
      rmSync(miniFile, { force: true });
    } catch { /* already gone */ }
  };
  // The last browser chrome and display scale reported by the strip. A reply that drops the
  // sheet down only sends a new height, so the strip keeps these for every resize.
  let miniChrome = null;
  let miniDpr = 1;
  let miniHeight = MINI_MIN_HEIGHT;
  // When the window was maximized or minimized, the first shrink restores it and asks the page
  // to measure again. The pre-strip snapshot waits here (not on disk until the strip is really
  // on) and only for a few seconds, so an abandoned attempt cannot move a later window.
  let miniPending = null;
  const MINI_PENDING_MS = 8000;
  const pendingOriginal = () => (miniPending && Date.now() - miniPending.at < MINI_PENDING_MS ? miniPending.original : null);
  let miniQueue = Promise.resolve();

  // Puts the window into the strip (mini: true) or back where it was (mini: false).
  // Calls run one at a time, so a quick expand and tuck never race each other.
  function applyMini(on, opts = null) {
    const run = miniQueue.then(() => applyMiniNow(on, opts));
    miniQueue = run.then(() => {}, () => {});
    return run;
  }

  async function applyMiniNow(on, opts = null) {
    if (!computer?.helper?.call) return { mini: miniOn, applied: false, error: 'Shrinking to the top strip works on Windows only.' };
    const saved = readMiniFile();
    if (on) {
      try {
        // chrome = what the browser draws around the page (title bar, borders), in screen pixels.
        const rawChrome = opts && typeof opts === 'object' ? opts.chrome : null;
        if (rawChrome && typeof rawChrome === 'object' && Number.isFinite(Number(rawChrome.w)) && Number.isFinite(Number(rawChrome.h))) {
          miniChrome = { w: Math.max(0, Math.min(240, Math.round(Number(rawChrome.w)))), h: Math.max(0, Math.min(240, Math.round(Number(rawChrome.h)))) };
        }
        const rawDpr = Number(opts && typeof opts === 'object' ? opts.dpr : NaN);
        if (Number.isFinite(rawDpr) && rawDpr > 0) miniDpr = Math.max(0.5, Math.min(4, rawDpr));
        const rawHeight = Number(opts && typeof opts === 'object' ? opts.height : NaN);
        const height = Number.isFinite(rawHeight) ? Math.max(MINI_MIN_HEIGHT, Math.min(MINI_MAX_HEIGHT, Math.round(rawHeight))) : MINI_MIN_HEIGHT;
        const original = saved?.original ?? pendingOriginal() ?? null; // keeps the pre-strip snapshot across resizes and the remeasure step
        const cw = miniChrome ? miniChrome.w : 0;
        const ch = miniChrome ? miniChrome.h : 0;
        const r = await computer.helper.call('window_frame', {
          mode: 'mini', title: 'ULTRON', width: MINI_WIDTH, height, top: MINI_TOP,
          chromeW: cw, chromeH: ch, scale: miniDpr, radius: MINI_RADIUS,
          ...(original ? { original } : {}),
        });
        if (r && r.ok === false) throw new Error(r.error || 'Could not shrink the window to the top strip.');
        if (r && r.remeasure) {
          // The window was maximized or minimized: its browser frame there is not the restored
          // one. The helper restored it so the page can measure again and call back with the
          // right numbers; the snapshot of the original layout waits in memory for that call.
          miniPending = { original: r.original ?? original ?? null, at: Date.now() };
          return { mini: miniOn, applied: true, remeasure: true, height, bounds: null };
        }
        miniOn = true;
        miniHeight = height;
        miniPending = null;
        writeMiniFile({ original: original ?? r?.original ?? null, at: Date.now() });
        return { mini: true, applied: true, height, bounds: r?.bounds || null };
      } catch (e) {
        log(`mini strip on: ${e.message}`);
        // A first shrink that fails (for example, the second call after restoring a maximized
        // window) must not leave a snapshot or a stale maximized browser frame behind.
        if (!miniOn) {
          miniPending = null;
          miniChrome = null;
          miniDpr = 1;
          clearMiniFile();
        }
        return { mini: miniOn, applied: false, error: e.message };
      }
    }
    try {
      const original = saved?.original ?? pendingOriginal() ?? null;
      const r = await computer.helper.call('window_frame', { mode: 'restore', title: 'ULTRON', ...(original ? { original } : {}) });
      if (r && (r.ok === false || r.restored === false)) {
        log(`mini strip off: ${r.error || 'the window was not restored'}`);
        return { mini: miniOn, applied: false, error: r.error || 'Could not put the window back.' };
      }
      miniOn = false;
      miniPending = null;
      miniChrome = null;
      miniDpr = 1;
      miniHeight = MINI_MIN_HEIGHT;
      clearMiniFile();
      return { mini: false, applied: true, restored: true, bounds: r?.bounds || null };
    } catch (e) {
      // Keep the snapshot and strip state: the window may still be clipped, so the user can try again
      // (and closing the core will restore it).
      log(`mini strip off: ${e.message}`);
      return { mini: true, applied: false, error: e.message };
    }
  }
  // A strip left behind when the core stopped without restoring it: put the window back.
  if (computer?.helper?.call) {
    const leftover = readMiniFile();
    if (leftover) {
      // Through the same line as every other window move, and the snapshot is cleared
      // only when the restore really worked (a failure keeps it for the next try or close).
      const run = miniQueue.then(() => computer.helper.call('window_frame', { mode: 'restore', title: 'ULTRON', ...(leftover.original ? { original: leftover.original } : {}) }, 8000));
      miniQueue = run.then(() => {}, () => {});
      run.then((r) => {
        if (r && (r.ok === false || r.restored === false)) log(`mini strip restore at start: ${r.error || 'the window was not restored'}`);
        else clearMiniFile(); // keep the snapshot when the restore failed, for the next try or close
      }).catch((e) => log(`mini strip restore at start: ${e.message}`));
    }
  }
  // Ultron's sandbox: Windows Sandbox where it has absolute control (Pro/Enterprise/Education).
  const sb = makeSandbox
    ? { availability: { available: true }, sandbox: makeSandbox() }
    : Sandbox.forThisPC({ dir: join(paths.data, 'sandbox'), bridgeScript: join(appDir, 'scripts', 'sandbox-bridge.ps1') });
  const sandboxView = () => ({ available: sb.availability.available, reason: sb.availability.reason || '', running: Boolean(sb.sandbox?.isRunning()) });
  // Initiative: tasks Ultron runs on its own; anything worth sir's attention
  // reaches every open Ultron window and the desktop.
  const notifySir = (note) => {
    broadcast({ type: 'notify', ...note });
    notifyDesktopFn(note, { iconPath: join(appDir, 'public', 'ultron.ico'), log });
  };
  const scheduler = new Scheduler({
    file: join(paths.data, 'tasks.json'),
    run: (task, info) => runTask(task, info),
    notify: notifySir,
    log,
  });
  // Watchers: a new file in a watched folder starts an unattended run on it.
  const watchers = new Watchers({
    file: join(paths.data, 'watchers.json'),
    run: (w, files) => runUnattended({
      title: `Watcher · ${w.title}`,
      chatId: w.chatId,
      prompt: watcherPrompt(w, files, { hack: hackOn() }),
      shownText: `New file${files.length === 1 ? '' : 's'} · ${files.map((f) => basename(f)).join(', ')}`,
      brainText: w.instructions,
      source: { kind: 'watcher', id: w.id, title: w.title },
      onStart: (chatId) => broadcast({ type: 'watcher', phase: 'start', id: w.id, chatId }),
      onEnd: (chatId) => broadcast({ type: 'watcher', phase: 'end', id: w.id, chatId }),
    }),
    notify: notifySir,
    log,
  });
  const autostart = new Autostart({ root: dirname(appDir) });
  // What Ultron's tools work with, for Claude (MCP server) and the local agent alike.
  // ctx: { chat, askSir, hack, vision } (vision false: text observations, no images).
  const costInfo = () => ({ spentTodayUsd: usage.day(localDate()).costUsd || 0, limits: { dailyBudgetUsd: settings.get().dailyBudgetUsd, saverAfterUsd: settings.get().saverAfterUsd } });
  const toolDeps = (ctx = {}) => ({
    memory, paths, browser, computer, sandbox: sb.sandbox, sandboxInfo: sb.availability, chats, skills, scheduler, projects, watchers,
    workDir: ctx.workDir || settings.get().workDir,
    askSir: ctx.askSir,
    chatId: ctx.chat?.id,
    costInfo,
    hack: ctx.hack ?? hackOn(),
    ...(ctx.vision === undefined ? {} : { vision: ctx.vision }),
    mind: {
      map: (query) => contextMap({ graph: mindGraph(), query, exclude: ctx.chat?.id }),
      open: (id) => openDot({ id, graph: mindGraph(), chats, digests: digestStore.all(), memory: memory.list(), skills: skills.list(), projects: projectList(), tasks: scheduler.list(), watchers: watchers.list(), inbox: inbox.open() }),
      touch: (ids) => { if (ids?.length) broadcast({ type: 'mind', chatId: ctx.chat?.id, touch: ids.slice(0, 40) }); },
    },
  });
  const toolsFactory = makeTools || ((ctx = {}) => ({ ultron: createUltronMcpServer(toolDeps(ctx)) }));
  // Systems check: everything the checks need, from this core's own parts.
  const doctorBase = () => ({
    version: VERSION,
    enginePathFn: enginePath,
    authStatusFn: () => engineAuthStatus({ settings: settings.get(), paths }),
    fetchFn: fetch,
    browserExeFn: () => browserExecutable(),
    probeBrowserFn,
    hands: computer?.helper || null,
    sandboxInfo: sb.availability,
    notifyFn: (note) => notifyDesktopFn(note, { iconPath: join(appDir, 'public', 'ultron.ico'), log }),
    autostart,
    statfsFn: async (dir) => {
      const st = await statfs(dir);
      return { freeBytes: st.bavail * st.bsize };
    },
    writableFn: (dir) => {
      try {
        accessSync(dir, fsConstants.W_OK);
        return true;
      } catch {
        return false;
      }
    },
    existsFn: existsSync,
    paths,
    workDir: settings.get().workDir,
    scheduler,
    localStatusFn: () => localState({ hardwareWaitMs: 5000 }),
  });
  const personaFor = (s) => buildPersona({ address: s.address, memory: memory.list(), today: todayString(), platform: platformName(), dataDir: paths.data, workDir: s.workDir, hack: s.hackMode === true });

  // The local brain: Ollama on this PC only. The PC's hardware is read once.
  // ollamaFetch, not fetch: a slow PC can take more than fetch's 300 s to start answering.
  const ollama = { base: ollamaOpts.base || ollamaBase(process.env), fetchFn: ollamaOpts.fetchFn || ollamaFetch };
  const detectHw = ollamaOpts.detectHardwareFn || (() => detectHardware());
  const readHardware = () => Promise.resolve().then(detectHw).catch((e) => {
    log(`hardware check: ${e.message}`);
    return { ramGB: Math.round((os.totalmem() / 2 ** 30) * 10) / 10, cpuCores: os.cpus().length, gpu: null };
  });
  let hardwareP = null;
  const hardware = () => (hardwareP ||= readHardware());
  // A fresh look at the PC that runs Ultron (before a switch to the local brain).
  const rescanHardware = () => { hardwareP = readHardware(); return hardwareP; };
  if (warmUp) hardware(); // the boot screen asks for this PC's specs before the first lines type out
  async function localState({ hardwareWaitMs = 0 } = {}) {
    const hwP = hardware();
    const [st, hw] = await Promise.all([
      ollamaStatus({ base: ollama.base, fetchFn: ollama.fetchFn }),
      hardwareWaitMs ? Promise.race([hwP, new Promise((r) => { setTimeout(() => r(null), hardwareWaitMs).unref?.(); })]) : hwP,
    ]);
    const chosen = settings.get().localModel || '';
    const models = st.models.map((m) => ({ ...m, label: SUGGESTED_MODELS.find((s) => s.name === m.name)?.label || m.name, where: hw ? tuneFor({ ...hw, modelGB: m.sizeGB }).where : null }));
    const pick = models.find((m) => m.name === chosen);
    let fit = null;
    if (hw) {
      const onCard = hw.gpu ? hw.gpu.vramGB - 1.5 : 0;
      fit = onCard >= 2 ? { gb: r1(onCard), on: 'gpu' } : { gb: r1(Math.max(0, hw.ramGB - 3)), on: 'cpu' };
    }
    const suggested = SUGGESTED_MODELS.filter((s) => !models.some((m) => m.name === s.name))
      .map((s) => ({ ...s, where: hw ? tuneFor({ ...hw, modelGB: s.sizeGB }).where : null }));
    const recName = hw ? recommendModel({ installed: models, suggested, hardware: hw }) : '';
    const rec = recName ? [...models, ...suggested].find((x) => x.name === recName) : null;
    const recommended = rec && hw
      ? { name: rec.name, label: rec.label || SUGGESTED_MODELS.find((s) => s.name === rec.name)?.label || rec.name, sizeGB: rec.sizeGB, where: rec.where, installed: models.some((m) => m.name === rec.name) }
      : null;
    return { ...st, models, suggested, recommended, pulling: localPull, hardware: hw, chosen, tune: pick && hw ? tuneFor({ ...hw, modelGB: pick.sizeGB }) : null, fit };
  }
  // One model install at a time; the page polls /api/local/status for progress.
  let localPull = null;
  function startPull(model) {
    if (localPull && !localPull.error && !localPull.done) throw new HttpError(409, `Already installing ${localPull.model}.`);
    localPull = { model, pct: 0, status: 'starting', done: false, error: null };
    const job = localPull;
    pullModel({ base: ollama.base, fetchFn: ollama.fetchFn, model, onProgress: (pct, status) => { if (pct !== null) job.pct = pct; job.status = status; } })
      .then(() => { job.done = true; job.pct = 100; job.status = 'installed'; })
      .catch((e) => { job.error = e.message; log(`local pull ${model}: ${e.message}`); });
    return job;
  }
  const localPersonaFor = (s) => localPersona({ address: s.address, memory: memory.list(), today: nowInNewYork() });

  // The local brain as an agent: asks Ollama once per model what it can do, then builds
  // its toolkit and standing orders. null = it only talks (tools off in Settings, or
  // Ollama couldn't say). In HACK MODE nothing asks first, nothing is backed up or logged.
  // defs: the Ultron tools it gets (default: all of them).
  async function localAgentKit({ chat, s, emit = () => {}, interactive = true, askSir, cwd = s.workDir, defs, keepBackups = true }) {
    if (s.localTools === false || !s.localModel) return null;
    let caps;
    try {
      caps = await ollamaCaps({ base: ollama.base, fetchFn: ollama.fetchFn, model: s.localModel, timeoutMs: CAPS_TIMEOUT_MS });
    } catch (e) {
      log(`local caps ${s.localModel}: ${e.message}`);
      return null;
    }
    const hack = s.hackMode === true;
    const vision = caps.vision === true;
    const guardHook = makeGuardHook({ isOn: guardIsOn, emit, confirms, chatId: chat.id, interactive });
    const toolkit = createLocalToolkit({
      defs: defs || ultronToolDefs(toolDeps({ chat, askSir, hack, vision, workDir: cwd })),
      cwd,
      platform: process.platform,
      hack: hackOn, // live: switched off in the middle of a reply, the safety net is back for its next step
      guard: guardFromHook(guardHook, { cwd }),
      backups: keepBackups ? backups : null,
      activity,
      chatId: chat.id,
      vision,
    });
    const persona = localAgentPersona({
      address: s.address, memory: memory.list(), today: nowInNewYork(), hack,
      platform: process.platform, workDir: cwd, model: s.localModel, vision, protocol: caps.tools ? 'native' : 'prompt', promptSpec: toolkit.promptSpec,
    });
    return { caps, toolkit, persona };
  }

  // A fresh look at sir's screen for a strip request: one picture, or the words on it
  // for a text-only local model. Looking never moves the mouse or presses a key.
  async function watchShot(signal = undefined) {
    if (!computer) return null;
    try {
      const shot = await computer.act('screenshot', { screen: 'all' }, { signal });
      const bytes = readFileSync(shot.path);
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) return null;
      const png = shot.mime === 'image/png' || /\.png$/i.test(String(shot.path));
      return { name: png ? 'screen.png' : 'screen.jpg', type: png ? 'image/png' : 'image/jpeg', data: bytes.toString('base64') };
    } catch (e) {
      log(`screen watch: ${e.message}`);
      return null;
    }
  }
  async function watchWords(signal = undefined) {
    if (!computer) return '';
    try {
      // Every screen: in strip mode the window in front is the strip itself, so only
      // the other screens show what sir is working on. Lines that overlap the strip
      // band at the top of the screen are the strip's own words, not sir's work.
      const r = await computer.act('read_text', { screen: 'all' }, { signal });
      const band = miniOn ? Math.ceil(miniHeight * miniDpr) : 0;
      const bandW = Math.ceil(MINI_WIDTH * miniDpr);
      return (r.lines || []).filter((l) => {
        const rect = l?.rect;
        if (!band || !Array.isArray(rect) || rect.length < 4) return true;
        const x = Number(rect[0]);
        const y = Number(rect[1]);
        // Only the strip's own band on the primary monitor (origin 0,0): monitors above
        // or beside it have negative coordinates and are sir's work too.
        const inStrip = Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x < bandW && y >= 0 && y < band;
        return !inStrip;
      }).map((l) => String(l.text || '').trim()).filter(Boolean).join('\n').slice(0, 1600);
    } catch (e) {
      log(`screen watch text: ${e.message}`);
      return '';
    }
  }

  // One local reply: as an agent with kit (from localAgentKit), else talk only.
  async function localTurn({ chat, text, shownText, s, emit, signal, kit = null, extraPersona = '', screenImage = null }) {
    digester.giveWay(); // Ollama answers one request at a time: a background digest waits, not sir
    const ls = await localState();
    const persona = kit ? kit.persona : localPersonaFor(s);
    return runLocalTurn({
      chat,
      text,
      shownText,
      settings: s,
      base: ollama.base,
      fetchFn: ollama.fetchFn,
      tune: ls.tune || tuneFor({ ...(ls.hardware || {}), modelGB: 0 }), // the agent's context is tune.agentCtx
      persona: extraPersona ? `${persona}\n\n${extraPersona}` : persona,
      chats,
      emit,
      signal,
      toolkit: kit?.toolkit || null,
      caps: kit?.caps || null,
      screenImage: kit?.caps?.vision === true ? screenImage : null,
    });
  }
  let actualPort = port;

  // Self-improve: a brain edits a staging copy of this app; checks run; then it is
  // swapped in (or waits for sir's Apply). The brain works in the staging folder only,
  // in a fresh session, with the upgrade rules; Claude gets the heavy tier unless sir
  // pinned a model, and the local brain works as an agent with only its file tools.
  async function improveBrain({ cwd, prompt, request, chat, emit, signal }) {
    const s = settings.get();
    const say = emit || (() => {});
    const handle = active.get(chat.id);
    if (s.brain === 'local') {
      const kit = await localAgentKit({ chat, s, emit: say, cwd, defs: [], keepBackups: false });
      if (!kit) return { error: `The local brain can't use tools right now, so it can't edit code, ${s.address}. Turn on its tools in Settings > Local brain, or pick a Claude brain.` };
      return localTurn({ chat, text: prompt, shownText: request, s, emit: say, signal, kit, extraPersona: selfImproveRules({ appDir: cwd, liveDir: appDir, address: s.address }) });
    }
    let budgetLeftUsd;
    try {
      budgetLeftUsd = budgetLeft();
    } catch (e) {
      return { error: e.message };
    }
    const brain = s.brain === 'pinned'
      ? chooseBrain({ settings: { ...s, saverAfterUsd: 0 }, text: request })
      : chooseBrain({ settings: { ...s, brain: 'auto' }, text: request, force: 'heavy' });
    chat.sessionId = undefined; // a fresh engine session: only the upgrade's own words
    return runTurn({
      chat,
      text: prompt,
      shownText: request,
      brain,
      attachments: [],
      settings: s,
      paths,
      persona: upgradePersona({ address: s.address, appDir: cwd, liveDir: appDir, today: todayString(), platform: platformName(), version: VERSION }),
      tools: {},
      chats,
      confirms,
      emit: say,
      queryFn,
      log,
      usage,
      backups: null, // the staging copy is itself the safety net
      budgetLeftUsd,
      activity,
      guardOn: guardIsOn,
      hack: s.hackMode === true,
      cwd,
      registerTurn: (t) => {
        if (handle) handle.inner = t;
        if (signal?.aborted) Promise.resolve(t.query?.interrupt?.()).catch(() => {});
      },
    });
  }
  const improver = (makeImprover || ((o) => new SelfImprove(o)))({
    appDir,
    dataDir: paths.data,
    version: VERSION,
    port: () => actualPort,
    runBrain: improveBrain,
    log,
    broadcast,
    shutdown: () => close().then(() => onShutdown?.()),
    busy: (ignoreChatId) => [...active.keys()].some((id) => id !== ignoreChatId) || scheduler.busy,
    address: () => settings.get().address,
    rootDir: dirname(appDir),
  });

  const send = (res, status, text) => {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(text);
  };
  const json = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };

  function readBody(req) {
    return new Promise((ok, bad) => {
      const chunks = [];
      let size = 0;
      let tooBig = false;
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        bad(err);
      };
      req.on('data', (c) => {
        if (tooBig) return; // keep draining so the 413 answer can still be sent
        size += c.length;
        if (size > MAX_BODY) {
          tooBig = true;
          chunks.length = 0;
          fail(new HttpError(413, 'That message is too large (30 MB max).'));
        } else chunks.push(c);
      });
      req.on('end', () => {
        if (tooBig || settled) return;
        settled = true;
        if (!chunks.length) return ok({});
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          // Every endpoint expects a JSON object; null, arrays and plain values are bad input.
          if (!body || typeof body !== 'object' || Array.isArray(body)) { bad(new HttpError(400, 'Bad JSON')); return; }
          ok(body);
        } catch {
          bad(new HttpError(400, 'Bad JSON'));
        }
      });
      req.on('error', (e) => fail(e));
    });
  }

  // Digests: a few lines per quiet chat, so Ultron traces old chats instead of rereading them.
  // Local brain first (free), then Haiku when allowed (capped, under the spending limit).
  const digestStore = new DigestStore(join(paths.data, 'digests.json'));
  let haikuQuietUntil = 0; // after a failed Haiku digest (not logged in, offline), wait an hour
  // The demo shares the user's data folder, and its scripted answers must never pass for digests.
  // signal: the digester's own, for a digest in the background. Without it sir is waiting (Fresh start).
  const digestBrains = ({ localTimeoutMs, signal } = {}) => (demo ? {} : {
    local: {
      available: async () => {
        const s = settings.get();
        if (!s.localModel) return false;
        const st = await ollamaStatus({ base: ollama.base, fetchFn: ollama.fetchFn });
        return st.running && st.models.some((m) => m.name === s.localModel);
      },
      summarize: async (text) => {
        const s = settings.get();
        const ls = await localState();
        const tune = ls.tune || {};
        const caps = await ollamaCaps({ base: ollama.base, fetchFn: ollama.fetchFn, model: s.localModel, timeoutMs: CAPS_TIMEOUT_MS }).catch(() => null);
        const numCtx = s.localTools !== false && caps ? agentContext(tune, caps) : tune.numCtx; // what sir's own replies use
        if (!signal) digester.giveWay(); // Ollama answers one request at a time: a background digest waits, not sir
        return localSummarize({ base: ollama.base, fetchFn: ollama.fetchFn, model: s.localModel, system: DIGEST_PROMPT, text, tune, numCtx, thinking: caps?.thinking === true, signal, ...(localTimeoutMs ? { timeoutMs: localTimeoutMs } : {}) });
      },
    },
    claude: {
      allowed: () => {
        const s = settings.get();
        const day = localDate();
        return clock() >= haikuQuietUntil && claudeAllowed({ limitUsd: s.dailyBudgetUsd || 0, spentUsd: usage.day(day).costUsd || 0, usedToday: digestStore.claudeToday(day) });
      },
      summarize: async (text) => {
        const s = settings.get();
        try {
          try { ensureWorkDir(s.workDir); } catch { /* claudeSummarize reports it */ }
          const out = await claudeSummarize({ queryFn, text, cwd: s.workDir, env: engineEnv({ settings: s, paths }) });
          if (out.totals) usage.add(localDate(), out.totals);
          digestStore.countClaude(localDate());
          return out.text;
        } catch (e) {
          if (e.totals) usage.add(localDate(), e.totals);
          haikuQuietUntil = clock() + 60 * 60 * 1000;
          throw e;
        }
      },
    },
  });
  const digester = new Digester({
    chats,
    store: digestStore,
    now: clock,
    every: digestEveryMs || 5 * 60_000,
    busy: () => active.size > 0, // never while Ultron is working: the PC stays quick for sir
    log,
    make: (chat, { signal } = {}) => {
      const mode = settings.get().digests;
      if (mode === 'off') return null;
      return makeDigest({ chat, mode, ...digestBrains({ signal }), fallback: false, log });
    },
  });

  // Every chat, note, skill, project, task, watcher and question as a dot (the Mind view).
  const mindCache = new Map();
  function mindGraph() {
    return buildMindGraph({
      chats,
      memory: memory.list(),
      skills: skills.list(),
      projects: projectList(),
      tasks: scheduler.list(),
      watchers: watchers.list(),
      inbox: inbox.open(),
      digests: digestStore.all(),
      cache: mindCache,
    });
  }

  function state() {
    return {
      version: VERSION,
      platform: process.platform,
      dataDir: paths.data,
      settings: settings.publicView(),
      models: MODELS,
      efforts: EFFORTS,
      chats: chats.list(),
      busy: [...active.keys()],
      confirms: confirms.list(),
      memory: memory.list(),
      skills: skills.list(),
      tasks: scheduler.list(),
      costGuide: costGuideState(typicalCosts(chats)),
      projects: projectList(),
      inbox: inbox.open(),
      watchers: watchers.list(),
      usageToday: usage.day(localDate()),
      sandbox: sandboxView(),
      hands: Boolean(computer),
      mini: miniOn,
    };
  }

  // Saves a settings change and puts it to work: the screenshot detail at once, and a
  // HACK MODE switch reaches every open window.
  function applySettings(patch) {
    const before = settings.get();
    const view = settings.update(patch); // validates first: a bad value creates no folder
    const now = settings.get();
    if (now.workDir !== before.workDir) {
      try {
        mkdirSync(now.workDir, { recursive: true });
      } catch (e) {
        try { settings.update(before); } catch { /* keep the old settings in memory */ }
        throw new HttpError(400, `Can't use that work folder: ${e.message}`);
      }
    }
    if (now.screenDetail !== before.screenDetail) computer?.setDetail?.(now.screenDetail);
    if (now.hackMode !== before.hackMode) {
      log(`HACK MODE ${now.hackMode ? 'on' : 'off'}`);
      broadcast({ type: 'hack', on: now.hackMode === true });
    }
    return view;
  }

  // What the boot screen announces about this PC and this Ultron. Answers fast: the
  // graphics card, Ollama and the drives get about a second, then are left out.
  let toolCount = null;
  async function bootFacts() {
    const s = settings.get();
    const [hw, st, drives] = await Promise.all([
      within(hardware(), BOOT_WAIT_MS, null),
      within(ollamaStatus({ base: ollama.base, fetchFn: ollama.fetchFn, timeoutMs: BOOT_WAIT_MS }), BOOT_WAIT_MS + 100, { running: false, models: [] }),
      within(driveList(), BOOT_WAIT_MS, []),
    ]);
    if (toolCount === null) {
      try {
        toolCount = ultronToolDefs(toolDeps({})).length;
      } catch (e) {
        log(`boot tool count: ${e.message}`);
      }
    }
    let user = '';
    try {
      user = os.userInfo().username;
    } catch { /* no user name on this system */ }
    let browserFound = false;
    try {
      browserFound = Boolean(browserExecutable());
    } catch { /* no browser */ }
    const cpus = os.cpus();
    const last = improver.lastResult();
    return {
      version: VERSION,
      address: s.address,
      hackMode: s.hackMode === true,
      guard: s.guard !== false,
      platform: process.platform,
      osName: typeof os.version === 'function' ? os.version() : os.type(),
      host: os.hostname(),
      user,
      cpu: { model: String(cpus[0]?.model || '').replace(/\s+/g, ' ').trim(), threads: os.availableParallelism?.() || cpus.length },
      ramGB: r1(os.totalmem() / GiB),
      ...(hw ? { gpu: hw.gpu ? { name: hw.gpu.name, vramGB: hw.gpu.vramGB } : null } : {}), // unknown yet: left out
      drives,
      tools: toolCount || 0,
      hands: Boolean(computer),
      browser: browserFound,
      sandbox: { available: Boolean(sb.availability.available) },
      brains: {
        brain: s.brain,
        model: s.brain === 'local' ? s.localModel : s.model,
        local: { running: Boolean(st.running), models: (st.models || []).map((x) => x.name), chosen: s.localModel || '', tools: s.localTools !== false },
      },
      counts: { tasks: scheduler.list().length, watchers: watchers.list().length, memory: memory.list().length, skills: skills.list().length, chats: chats.list().length },
      improve: { last: last ? { status: last.status, version: last.version, from: last.from, at: last.at, prompt: last.prompt, reason: last.reason, kind: last.kind, seen: last.seen } : null },
    };
  }

  // Today's spending limit (0 = none). Throws once it is used up; else the dollars left.
  function budgetLeft() {
    const limit = settings.get().dailyBudgetUsd || 0;
    if (!limit) return 0;
    const spent = usage.day(localDate()).costUsd || 0;
    if (spent >= limit) throw new HttpError(402, `Today's spending limit ($${limit.toFixed(2)}) is used up ($${spent.toFixed(2)} spent). Raise it in Settings to keep going.`);
    // Never round a small remainder down to 0: 0 would mean "no limit" to the engine.
    return Math.max(Math.round((limit - spent) * 1e6) / 1e6, 1e-6);
  }

  function stop(chatId) {
    confirms.cancelChat(chatId);
    const t = active.get(chatId);
    if (!t) return false;
    if (!t.query) {
      // The turn is still starting (screen watch, toolkit build): abort it before it runs.
      if (!t.abortController) t.abortController = new AbortController();
      t.abortController.abort();
      t.stopped = true;
      return true;
    }
    Promise.resolve(t.query.interrupt?.()).catch(() => {});
    setTimeout(() => {
      if (active.get(chatId) === t) t.abortController?.abort();
    }, 4000);
    return true;
  }

  const modelLabel = (id) => MODELS.find((m) => m.id === id)?.label || id;
  const spentToday = () => usage.day(localDate()).costUsd || 0;

  async function chatTurn(req, res) {
    const body = await readBody(req);
    ensureWorkDir();
    if (body.improve === true) return improveTurn(body, res);
    let text = String(body.text || '');
    let shownText;
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    let force = null;
    if (body.thinkHarder) {
      // Redo the last request one brain up, in the same chat.
      const last = body.chatId ? chats.get(body.chatId)?.messages.filter((m) => m.role === 'assistant').at(-1) : null;
      const tier = last?.brain ? last.brain.tier || tierOf(last.brain.model) : null;
      if (!tier) throw new HttpError(400, 'There is nothing to redo here.');
      force = nextTier(tier);
      if (!force) throw new HttpError(400, 'That was already the strongest brain.');
      text = 'Think harder about my last request and redo it properly.';
    }
    if (!text.trim() && !attachments.length) throw new HttpError(400, 'Say something, sir.');
    const brain = chooseBrain({ settings: settings.get(), text, attachments, spentTodayUsd: spentToday(), force });
    // The minimize strip sends watch: 'auto'. Only requests that need the screen or the real
    // mouse and keyboard get a fresh look; watch: true always does.
    const autoWatch = body.watch === 'auto';
    const watch = body.watch === true || (autoWatch && shouldWatchScreen(text));
    if (brain.kind === 'local' && attachments.length) throw new HttpError(400, "The local brain can't read attachments. Switch the Brain to Claude to send files or images.");
    const budgetLeftUsd = brain.kind === 'local' ? 0 : budgetLeft(); // the local brain is free
    if (attachments.length) validateAttachments(attachments); // bad files fail cleanly before a chat exists
    let chat = null;
    if (body.chatId) {
      chat = chats.get(body.chatId);
      if (!chat) throw new HttpError(404, 'That chat no longer exists.');
    } else {
      chat = chats.create(text || attachments[0]?.name || 'New chat');
    }
    if (active.has(chat.id)) throw new HttpError(409, 'Ultron is still working on this chat.');
    if (force) shownText = `Think harder (${modelLabel(brain.model)})`;

    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const emit = (ev) => {
      // Confirmations also go to every open window, so a reloaded one can show the OK card.
      if (ev.type === 'confirm' || ev.type === 'confirm_result') broadcast({ ...ev, chatId: chat.id });
      if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(ev)}\n`);
    };
    emit({ type: 'chat', chatId: chat.id, title: chat.title });
    if (body.watch === true || autoWatch) emit({ type: 'watch', on: watch });
    const s = settings.get();
    const turnAc = new AbortController();
    active.set(chat.id, { abortController: turnAc });
    broadcast({ type: 'mind', chatId: chat.id, touch: [`c:${chat.id}`] });
    broadcast({ type: 'turn', phase: 'start', chatId: chat.id });
    try {
      if (brain.kind === 'local') {
        // Stop aborts the model request and the running tool (both take this signal).
        active.set(chat.id, { query: { interrupt: () => turnAc.abort() }, abortController: turnAc });
        const kit = await localAgentKit({ chat, s, emit });
        if (turnAc.signal.aborted) {
          emit({ type: 'error', code: 'stopped', message: 'Stopped, sir.' });
          return;
        }
        const canUseComputer = Boolean(kit?.toolkit);
        let localText = text;
        let localShown = shownText;
        let screenImage = null;
        if (watch) {
          const where = canUseComputer ? ' Use the computer tool to look at the screen.' : '';
          if (kit?.caps?.vision) {
            // A vision model sees the strip request's screen picture directly.
            const shot = await watchShot(turnAc.signal);
            localText = shot
              ? `${localText}\n\n(Screen watch from the top strip: look at my screen first. The picture shows it right now.)`
              : `${localText}\n\n(Screen watch from the top strip: the screen picture could not be taken.${where || ' Say plainly that the screen could not be seen.'})`;
            if (shot) screenImage = shot.data;
          } else {
            // A text-only model (or tools off) gets the words on screen in the prompt.
            const words = await watchWords(turnAc.signal);
            localText = words
              ? `${localText}\n\n(Screen watch from the top strip. Words on my screen right now:\n${words}${canUseComputer ? '\nLook at the screen with the computer tool to act on it.' : ''})`
              : `${localText}\n\n(Screen watch from the top strip: no words were found on the screen.${where || ' Say plainly that the screen could not be seen.'})`;
          }
          if (localShown === undefined) localShown = text; // the chat keeps sir's own words; the screen is context
        }
        if (turnAc.signal.aborted) {
          emit({ type: 'error', code: 'stopped', message: 'Stopped, sir.' });
          return;
        }
        // The local brain has no session: it rereads the chat each time, so a fresh start's note rides along each time.
        await localTurn({ chat, text: localText, shownText: localShown, s, emit, signal: turnAc.signal, kit, screenImage, extraPersona: chat.carry ? carryNote(chat.carry, s.address, { canOpen: Boolean(kit) }) : '' });
        return;
      }
      const recap = localRecap(chat.messages, s.address);
      const carry = chat.carry && !chat.carry.used ? carryNote(chat.carry, s.address) : '';
      let turnText = [carry, recap, text].filter(Boolean).join('\n\n');
      let turnShown = shownText;
      if (watch) {
        // Claude sees the screen as an image on this message (and can still use the computer tool).
        const shot = await watchShot(turnAc.signal);
        const canUseComputer = Boolean(computer?.helper?.call);
        if (shot) {
          turnText = `${turnText}\n\n(Look at my screen first. The picture shows it right now.)`;
          attachments.push(shot);
          if (turnShown === undefined) turnShown = text;
        } else {
          turnText = `${turnText}\n\n(Screen watch from the top strip: the screen picture could not be taken.${canUseComputer ? ' Use the computer tool to look at the screen.' : ' Say plainly that the screen could not be seen.'})`;
        }
      }
      if (turnAc.signal.aborted) {
        emit({ type: 'error', code: 'stopped', message: 'Stopped, sir.' });
        return;
      }
      await runTurn({
        chat,
        text: turnText,
        shownText: turnShown ?? text,
        brain,
        attachments,
        settings: s,
        paths,
        persona: personaFor(s),
        tools: toolsFactory({ chat, hack: s.hackMode === true }),
        chats,
        confirms,
        emit,
        queryFn,
        log,
        usage,
        backups,
        budgetLeftUsd,
        activity,
        guardOn: guardIsOn,
        hack: s.hackMode === true,
        registerTurn: (t) => {
          active.set(chat.id, t);
          if (turnAc.signal.aborted) {
            Promise.resolve(t.query?.interrupt?.()).catch(() => {});
            t.abortController?.abort?.();
          }
        },
      });
      // Once Claude's session holds the carry note, it never needs it again.
      if (carry && chat.sessionId) {
        chat.carry.used = true;
        chats.save(chat);
      }
    } catch (e) {
      log(`chat turn error: ${e.stack || e}`);
      emit({ type: 'error', message: e.message });
    } finally {
      active.delete(chat.id);
      res.end();
      broadcast({ type: 'turn', phase: 'end', chatId: chat.id });
    }
  }

  // "Upgrade yourself": the request runs the self-improve flow in a new chat, and its
  // progress (improve events, plus the brain's own text and tools) streams back.
  async function improveTurn(body, res) {
    const s = settings.get();
    const request = String(body.text || '').trim();
    if (!request) throw new HttpError(400, `Tell me what to change, ${s.address}.`);
    if (Array.isArray(body.attachments) && body.attachments.length) throw new HttpError(400, `Describe the upgrade in words, ${s.address}: attachments can't go along with it.`);
    if (improver.list().busy) throw new HttpError(409, `I'm already upgrading myself, ${s.address}. Let that finish first.`);
    if (s.brain !== 'local') budgetLeft();
    const chat = chats.create(`Upgrade: ${request}`, { system: true });
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const emit = (ev) => {
      // Confirmations also go to every open window, so a reloaded one can show the OK card.
      if (ev.type === 'confirm' || ev.type === 'confirm_result') broadcast({ ...ev, chatId: chat.id });
      if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(ev)}\n`);
    };
    emit({ type: 'chat', chatId: chat.id, title: chat.title });
    broadcast({ type: 'mind', chatId: chat.id, touch: [`c:${chat.id}`] });
    // Stop ends the whole upgrade: the flow's signal, and the brain's turn inside it.
    const ac = new AbortController();
    const handle = {
      inner: null,
      query: { interrupt: () => { ac.abort(); return handle.inner?.query?.interrupt?.(); } },
      abortController: { abort: () => { ac.abort(); handle.inner?.abortController?.abort(); } },
    };
    active.set(chat.id, handle);
    broadcast({ type: 'turn', phase: 'start', chatId: chat.id });
    try {
      await improver.run({ prompt: request, chat, emit, signal: ac.signal, review: s.improveReview === true });
    } catch (e) {
      log(`upgrade error: ${e.stack || e}`);
      emit({ type: 'error', message: e.message });
    } finally {
      active.delete(chat.id);
      res.end();
      broadcast({ type: 'turn', phase: 'end', chatId: chat.id });
    }
  }

  // One run with nobody watching (scheduled tasks, watchers, inbox follow-ups): its own
  // chat and a fresh session, can't-undo commands refused, sir's mouse off-limits, and
  // questions go to sir's inbox. Claude, since these runs need Ultron's hands. In HACK
  // MODE none of those limits apply, and a local brain with tools may do the run.
  async function runUnattended({ title, chatId, prompt, shownText, source, brainText, onStart, onEnd }) {
    if (closed) return { chatId: chatId || null, error: 'Ultron is shutting down.', interrupted: true };
    const s = settings.get();
    try {
      ensureWorkDir(s.workDir);
    } catch (e) {
      return { error: e.message };
    }
    const hack = s.hackMode === true;
    const maybeLocal = hack && s.brain === 'local' && s.localTools !== false && Boolean(s.localModel);
    let budgetLeftUsd = 0;
    if (!maybeLocal) {
      try {
        budgetLeftUsd = budgetLeft();
      } catch (e) {
        return { error: e.message, budget: true };
      }
    }
    let chat = chatId ? chats.get(chatId) : null;
    if (!chat) chat = chats.create(title, { system: true });
    if (active.has(chat.id)) return { chatId: chat.id, error: 'its chat was still busy with an earlier run' };
    chat.sessionId = undefined; // a fresh engine session per run keeps every run small
    if (chat.messages.length > 60) chat.messages = chat.messages.slice(-60);
    const ac = new AbortController();
    active.set(chat.id, { query: { interrupt: () => ac.abort() }, abortController: ac });
    broadcast({ type: 'mind', chatId: chat.id, touch: [`c:${chat.id}`] });
    onStart?.(chat.id);
    const askSir = ({ question, options }) => {
      const item = inbox.add({ source, chatId: chat.id, question, options });
      broadcast({ type: 'inbox', open: inbox.open().length });
      notifySir({ title: 'Ultron needs your answer', text: item.question, chatId: chat.id });
      return item;
    };
    try {
      const kit = maybeLocal ? await localAgentKit({ chat, s, interactive: false, askSir }) : null;
      if (!kit && maybeLocal) {
        try {
          budgetLeftUsd = budgetLeft(); // the local model can't use tools: Claude does the run
        } catch (e) {
          return { chatId: chat.id, error: e.message, budget: true };
        }
      }
      const reply = kit
        ? await localTurn({ chat, text: prompt, shownText, s, emit: () => {}, signal: ac.signal, kit })
        : await runTurn({
          chat,
          text: prompt,
          shownText,
          brain: chooseBrain({ settings: { ...s, brain: s.brain === 'local' ? 'auto' : s.brain }, text: brainText || prompt, spentTodayUsd: spentToday() }),
          attachments: [],
          settings: s,
          paths,
          persona: personaFor(s),
          tools: toolsFactory({ chat, askSir, hack }),
          chats,
          confirms,
          emit: () => {},
          queryFn,
          log,
          usage,
          backups,
          budgetLeftUsd,
          extraDisallowed: hack ? [] : ['mcp__ultron__computer'],
          interactive: false,
          activity,
          guardOn: guardIsOn,
          hack,
          registerTurn: (t) => active.set(chat.id, t),
        });
      const text = (reply.segments || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n').trim();
      // Only a run shutdown actually cut short is put back. One that finished with its
      // answer just as the core closed stays finished.
      const interrupted = shutdownStops.has(chat.id) && (ac.signal.aborted || Boolean(reply.error) || !text);
      return { chatId: chat.id, text, error: reply.error, ...(interrupted ? { interrupted: true } : {}) };
    } finally {
      active.delete(chat.id);
      shutdownStops.delete(chat.id);
      onEnd?.(chat.id);
    }
  }

  // One run of a scheduled task, in the task's own chat.
  function runTask(task, info) {
    return runUnattended({
      title: `Scheduled · ${task.title}`,
      chatId: task.chatId,
      prompt: taskPrompt(task, { ...info, hack: hackOn() }),
      shownText: `Scheduled run · ${task.title}`,
      brainText: task.instructions,
      source: { kind: 'task', id: task.id, title: task.title },
      onStart: (chatId) => broadcast({ type: 'task', phase: 'start', taskId: task.id, chatId }),
      onEnd: (chatId) => broadcast({ type: 'task', phase: 'end', taskId: task.id, chatId }),
    });
  }

  // Sir answered a question from the inbox: start that work again with the answer.
  // The run that asked may still be writing its last line, so wait for its chat first.
  async function followUp(item) {
    for (let waited = 0; item.chatId && active.has(item.chatId) && !closed && waited < FOLLOW_UP_WAIT_MS; waited += 250) {
      await new Promise((r) => setTimeout(r, 250));
    }
    if (closed) return;
    const src = item.source || {};
    const instructions = (src.kind === 'task' ? scheduler.get(src.id)?.instructions : src.kind === 'watcher' ? watchers.get(src.id)?.instructions : '') || '';
    const result = await runUnattended({
      title: src.title || 'Ultron',
      chatId: item.chatId,
      prompt: followUpPrompt(item, { instructions, hack: hackOn() }),
      shownText: `Answer · ${item.answer.length > 80 ? `${item.answer.slice(0, 77)}…` : item.answer}`,
      brainText: instructions || item.question,
      source: src,
      onStart: (chatId) => broadcast({ type: 'followup', phase: 'start', chatId }),
      onEnd: (chatId) => broadcast({ type: 'followup', phase: 'end', chatId }),
    });
    if (!result.error && /NOTHING_TO_REPORT/.test(result.text || '')) return;
    notifySir({ title: src.title || 'Ultron', text: result.error ? `Couldn't finish: ${result.error}` : summarize(result.text) || 'Done.', chatId: result.chatId });
  }
  async function api(req, res, url) {
    const p = url.pathname;
    const m = req.method;
    if (m === 'GET' && p === '/api/state') return json(res, 200, state());
    if (m === 'GET' && p === '/api/search') {
      return json(res, 200, searchChats(chats, url.searchParams.get('q') || '', { limit: url.searchParams.get('limit') }));
    }
    if (m === 'GET' && p === '/api/mind') {
      const g = mindGraph();
      return json(res, 200, url.searchParams.get('lite') ? { regions: g.regions, counts: g.counts } : g);
    }
    if (m === 'GET' && p === '/api/auth') return json(res, 200, await engineAuthStatus({ settings: settings.get(), paths }));
    if (m === 'POST' && p === '/api/settings') {
      const body = await readBody(req);
      let view;
      try {
        view = applySettings(body);
      } catch (e) {
        throw new HttpError(400, e.message);
      }
      return json(res, 200, view);
    }
    if (m === 'POST' && p === '/api/hack') {
      const { on } = await readBody(req);
      if (typeof on !== 'boolean') throw new HttpError(400, 'Say on: true or on: false.');
      applySettings({ hackMode: on });
      return json(res, 200, { hackMode: hackOn() });
    }
    if (m === 'POST' && p === '/api/mini') {
      const { on, chrome, height, dpr } = await readBody(req);
      if (typeof on !== 'boolean') throw new HttpError(400, 'Say on: true or on: false.');
      const box = chrome && typeof chrome === 'object' && Number.isFinite(Number(chrome.w)) && Number.isFinite(Number(chrome.h))
        ? { w: Number(chrome.w), h: Number(chrome.h) }
        : null;
      const h = Number(height);
      const d = Number(dpr);
      return json(res, 200, await applyMini(on, { chrome: box, height: Number.isFinite(h) ? h : undefined, dpr: Number.isFinite(d) ? d : undefined }));
    }
    if (m === 'POST' && p === '/api/chats/fresh') {
      const { chatId } = await readBody(req);
      const old = chats.get(String(chatId || ''));
      if (!old) throw new HttpError(404, 'That chat no longer exists.');
      if (active.has(old.id)) throw new HttpError(409, 'Wait until Ultron finishes in this chat.');
      const have = digestStore.get(old.id);
      const current = have && have.updatedAt === old.updatedAt && have.by !== 'extract';
      const mode = settings.get().digests;
      // sir is waiting: Haiku first when allowed (seconds), a local brain at most a minute, else the free digest
      const d = current ? have : await makeDigest({ chat: old, mode: mode === 'off' ? 'none' : mode, ...(mode === 'off' ? {} : digestBrains({ localTimeoutMs: freshLocalTimeoutMs })), prefer: 'claude', log });
      if (!chats.get(old.id)) throw new HttpError(404, 'That chat no longer exists.'); // deleted while its digest was written
      if (!current && d.by !== 'extract') digestStore.set(old.id, { text: d.text, by: d.by, at: clock(), messages: old.messages.length, updatedAt: old.updatedAt });
      const fresh = chats.create(old.title || 'Fresh start');
      fresh.title = `${(old.title || 'Chat').replace(/( · continued)+$/, '')} · continued`;
      fresh.carry = { fromChatId: old.id, title: old.title || '', digest: d.text, by: d.by, at: clock(), ...(old.carry?.fromChatId ? { before: old.carry.fromChatId } : {}) };
      chats.save(fresh);
      return json(res, 200, { chatId: fresh.id, title: fresh.title, digest: d.text, by: d.by });
    }
    if (m === 'GET' && p === '/api/boot') return json(res, 200, await bootFacts());
    if (m === 'GET' && p === '/api/improve') return json(res, 200, improver.list());
    if (m === 'GET' && p === '/api/improve/diff') return json(res, 200, await improver.diff(url.searchParams.get('id') || ''));
    if (m === 'POST' && p === '/api/improve/apply') {
      const { id } = await readBody(req);
      return json(res, 200, await improver.apply(String(id || '')));
    }
    if (m === 'POST' && p === '/api/improve/discard') {
      const { id } = await readBody(req);
      return json(res, 200, improver.discard(String(id || '')));
    }
    if (m === 'POST' && p === '/api/improve/rollback') {
      const { backup } = await readBody(req);
      return json(res, 200, await improver.rollback(String(backup || '')));
    }
    if (m === 'POST' && p === '/api/improve/seen') return json(res, 200, { last: improver.markSeen() });
    const chatPin = p.match(/^\/api\/chats\/([^/]+)\/pin$/);
    if (chatPin && m === 'POST') {
      const { pinned } = await readBody(req);
      if (typeof pinned !== 'boolean') throw new HttpError(400, 'Say pinned: true or false.');
      if (active.has(chatPin[1])) throw new HttpError(409, 'Wait until Ultron finishes in this chat.');
      const entry = chats.setPinned(chatPin[1], pinned);
      if (!entry) throw new HttpError(404, 'That chat was not found.');
      return json(res, 200, { chat: entry });
    }
    const chatRename = p.match(/^\/api\/chats\/([^/]+)\/rename$/);
    if (chatRename && m === 'POST') {
      const { title } = await readBody(req);
      if (active.has(chatRename[1])) throw new HttpError(409, 'Wait until Ultron finishes in this chat.');
      let entry;
      try {
        entry = chats.rename(chatRename[1], title);
      } catch (e) {
        throw new HttpError(400, e.message || 'That title is not valid.');
      }
      if (!entry) throw new HttpError(404, 'That chat was not found.');
      return json(res, 200, { chat: entry });
    }
    const chatPath = p.match(/^\/api\/chats\/([^/]+)$/);
    if (chatPath && m === 'GET') {
      const c = chats.get(chatPath[1]);
      return c ? json(res, 200, { ...c, long: isLongChat(c) }) : json(res, 404, { error: 'No such chat' });
    }
    if (chatPath && m === 'DELETE') {
      if (active.has(chatPath[1])) throw new HttpError(409, 'Stop this chat before deleting it.');
      const deleted = chats.delete(chatPath[1]);
      digestStore.remove(chatPath[1]); // no summary of a deleted chat stays behind
      mindCache.delete(chatPath[1]);
      return json(res, 200, { deleted });
    }
    if (m === 'POST' && p === '/api/chat') return chatTurn(req, res);
    if (m === 'POST' && p === '/api/undo') {
      const { chatId, replyId } = await readBody(req);
      const chat = chats.get(String(chatId));
      const msg = chat?.messages.find((x) => x.role === 'assistant' && x.id === replyId);
      if (!msg) throw new HttpError(404, 'That reply was not found.');
      if (/^Upgrade: /.test(chat.title || '')) throw new HttpError(400, "An upgrade can't be undone from its chat. The version before it is saved under Settings > Self-improve: use Roll back there.");
      if (active.has(chat.id)) throw new HttpError(409, 'Wait until Ultron finishes in this chat.');
      const r = backups.undo(msg.id);
      msg.undone = !r.partial; // a partly undone reply keeps its Undo button so sir can retry locked files
      chats.save(chat);
      return json(res, 200, r);
    }
    if (m === 'GET' && p === '/api/live') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      const sub = { res, busy: false };
      // The cleanup is attached before any await, so a quick close never leaves a dead
      // subscriber or a ping timer behind.
      let done = false;
      const cleanup = () => {
        if (done) return;
        done = true;
        clearInterval(ping);
        live.delete(sub);
        if (!live.size) {
          viewerOn = false;
          browser.removeViewer(frameViewer);
        }
      };
      const ping = setInterval(() => { if (!res.destroyed) res.write('{"type":"ping"}\n'); }, 25000);
      ping.unref?.();
      sub.cleanup = cleanup;
      res.on('close', cleanup);
      req.on('close', cleanup);
      live.add(sub);
      try {
        res.write(`${JSON.stringify({ type: 'hello', browser: await browser.state(), hack: hackOn() })}\n`);
        // Two windows can connect at the same moment: attach while any window is live
        // and no viewer is attached yet.
        if (live.size && !viewerOn) {
          viewerOn = true;
          await browser.addViewer(frameViewer).catch((e) => { viewerOn = false; log(`live view: ${e.message}`); });
        }
      } catch (e) {
        log(`live: ${e.message}`);
      }
      if (res.destroyed || res.writableEnded || !live.size) cleanup();
      return undefined;
    }
    if (m === 'GET' && p === '/api/browser/state') return json(res, 200, await browser.state());
    if (m === 'POST' && (p === '/api/sandbox/start' || p === '/api/sandbox/stop')) {
      if (!sb.sandbox) throw new HttpError(400, sb.availability.reason || 'Windows Sandbox is not available on this PC.');
      try {
        if (p.endsWith('start')) await sb.sandbox.start();
        else await sb.sandbox.stop();
      } catch (e) {
        throw new HttpError(500, e.message);
      }
      return json(res, 200, sandboxView());
    }
    if (m === 'POST' && p === '/api/browser/input') {
      const b = await readBody(req);
      if (!BROWSER_INPUTS.includes(b.kind)) throw new HttpError(400, 'Unknown browser input');
      const ev = { kind: b.kind };
      if (b.kind === 'click') Object.assign(ev, { x: Number(b.x) || 0, y: Number(b.y) || 0 }, b.button === 'right' ? { button: 'right' } : {});
      if (b.kind === 'wheel') Object.assign(ev, { dx: Number(b.dx) || 0, dy: Number(b.dy) || 0 });
      if (b.kind === 'key') ev.key = String(b.key || '').slice(0, 40);
      if (b.kind === 'text') ev.text = String(b.text || '').slice(0, 2000);
      if (b.kind === 'navigate') ev.url = String(b.url || '').slice(0, 2048);
      try {
        return json(res, 200, await browser.userInput(ev));
      } catch (e) {
        throw new HttpError(500, e.message.split('\n')[0]);
      }
    }
    // The picture gallery: list, serve one picture's bytes (token-protected, like every
    // API call), open one in Ultron's browser panel, or remove one.
    if (m === 'GET' && p === '/api/pictures') {
      const lim = url.searchParams.get('limit');
      const q = url.searchParams.get('q') || '';
      const favorite = ['1', 'true'].includes(String(url.searchParams.get('favorite') || '').toLowerCase());
      const opts = {
        ...(lim !== null && lim.trim() !== '' ? { limit: lim } : {}),
        ...(q.trim() ? { q } : {}),
        ...(favorite ? { favorite: true } : {}),
      };
      return json(res, 200, galleryPictures(paths.images, opts));
    }
    if (m === 'GET' && p.startsWith('/api/pictures/')) {
      let name = '';
      try {
        name = decodeURIComponent(p.slice('/api/pictures/'.length));
      } catch {
        name = '';
      }
      const file = name && !name.includes('/') && !name.includes('\\') ? findPicture(paths.images, name) : null;
      if (!file) throw new HttpError(404, 'That picture was not found.');
      const body = readFileSync(file);
      res.writeHead(200, {
        'Content-Type': PICTURE_MIME[extname(file).toLowerCase()] || 'application/octet-stream',
        'Content-Length': body.length,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(body);
    }
    if (m === 'POST' && p === '/api/pictures/favorite') {
      const { file, favorite } = await readBody(req);
      if (typeof favorite !== 'boolean') throw new HttpError(400, 'Say favorite: true or false.');
      if (!setFavorite(paths.images, String(file ?? ''), favorite)) throw new HttpError(404, 'That picture was not found.');
      return json(res, 200, { file: String(file), favorite });
    }
    if (m === 'POST' && p === '/api/pictures/open') {
      const { file } = await readBody(req);
      const full = findPicture(paths.images, String(file ?? ''));
      if (!full) throw new HttpError(404, 'That picture was not found.');
      await browser.open(full);
      return json(res, 200, { opened: true, file: basename(full) });
    }
    if (m === 'POST' && p === '/api/pictures/remove') {
      const { file } = await readBody(req);
      if (!removePicture(paths.images, String(file ?? ''))) throw new HttpError(404, 'That picture was not found.');
      return json(res, 200, { removed: true });
    }
    if (m === 'POST' && p === '/api/stop') return json(res, 200, { stopped: stop(String((await readBody(req)).chatId)) });
    if (m === 'POST' && p === '/api/confirm') {
      const { id, allow } = await readBody(req);
      return json(res, 200, { ok: confirms.answer(String(id), allow === true) });
    }
    if (m === 'POST' && p === '/api/memory/remember') {
      const { fact } = await readBody(req);
      memory.remember(String(fact || ''));
      return json(res, 200, memory.list());
    }
    if (m === 'POST' && p === '/api/memory/forget') {
      const { words } = await readBody(req);
      memory.forget(String(words || ''));
      return json(res, 200, memory.list());
    }
    if (m === 'POST' && p === '/api/skills/forget') {
      const { name } = await readBody(req);
      if (!skills.remove(String(name || ''))) throw new HttpError(404, 'Ultron has no learned skill by that name.');
      return json(res, 200, { skills: skills.list() });
    }
    if (m === 'GET' && p === '/api/activity') {
      const date = url.searchParams.get('date') || localDate();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Use a date like 2026-12-15.');
      const chatCache = new Map();
      const chatOf = (id) => {
        if (!chatCache.has(id)) chatCache.set(id, id ? chats.get(id) : null);
        return chatCache.get(id);
      };
      const changes = new Map();
      const entries = activity.day(date).slice(0, 200).map((e) => {
        const c = chatOf(e.chatId);
        const msg = c?.messages.find((x) => x.role === 'assistant' && x.id === e.replyId);
        const upgrade = /^Upgrade: /.test(c?.title || '');
        if (!changes.has(e.replyId)) changes.set(e.replyId, e.replyId ? backups.list(e.replyId).length : 0);
        return { ...e, chatTitle: c?.title || null, changes: upgrade ? 0 : changes.get(e.replyId), undone: Boolean(msg?.undone) };
      });
      return json(res, 200, { date, entries });
    }
    if (m === 'POST' && p === '/api/watchers/remove') {
      const b = await readBody(req);
      if (!watchers.remove(String(b.id || ''))) throw new HttpError(404, 'That watcher is already gone.');
      return json(res, 200, { watchers: watchers.list() });
    }
    if (m === 'POST' && p === '/api/inbox/answer') {
      const b = await readBody(req);
      let item;
      try {
        item = inbox.answer(String(b.id || ''), b.answer);
      } catch (e) {
        throw new HttpError(e.code === 'answered' ? 409 : e.code === 'missing' ? 404 : 400, e.message);
      }
      broadcast({ type: 'inbox', open: inbox.open().length });
      followUp(item).catch((e) => log(`inbox follow-up: ${e.stack || e}`));
      return json(res, 200, { inbox: inbox.open() });
    }
    if (m === 'POST' && p === '/api/projects/delete') {
      const b = await readBody(req);
      if (!projects.remove(String(b.id || ''))) throw new HttpError(404, 'That project no longer exists.');
      return json(res, 200, { projects: projectList() });
    }
    if (m === 'GET' && p === '/api/local/status') return json(res, 200, await localState());
    if (m === 'POST' && p === '/api/local/scan') {
      // Scan this PC again, then say what runs best on it: the window shows the
      // specs and the recommendation before anyone switches to the local brain.
      await rescanHardware();
      return json(res, 200, await localState());
    }
    if (m === 'POST' && p === '/api/local/pull') {
      const b = await readBody(req);
      const model = String(b.model || '');
      if (!LOCAL_MODEL_NAME.test(model)) throw new HttpError(400, 'That model name has characters Ollama does not use.');
      return json(res, 200, { pulling: startPull(model) });
    }
    if (m === 'POST' && p === '/api/local/test') {
      const b = await readBody(req);
      const model = String(b.model || settings.get().localModel || '');
      if (!LOCAL_MODEL_NAME.test(model)) throw new HttpError(400, 'Pick a local model first.');
      const ls = await localState();
      const size = ls.models.find((x) => x.name === model)?.sizeGB || 0;
      digester.giveWay(); // sir is waiting: a background digest goes after this
      try {
        return json(res, 200, await localSpeedTest({ base: ollama.base, fetchFn: ollama.fetchFn, model, tune: tuneFor({ ...(ls.hardware || {}), modelGB: size }) }));
      } catch (e) {
        throw new HttpError(e.status || 500, e.message);
      }
    }
    if (m === 'POST' && p === '/api/doctor') {
      const { full } = await readBody(req);
      const result = await runChecks(makeProbes({ ...doctorBase(), ...doctorDeps }), { full: Boolean(full) });
      return json(res, 200, { ...result, report: formatReport(result, { version: VERSION }) });
    }
    if (m === 'GET' && p === '/api/schedule') return json(res, 200, { tasks: scheduler.list() });
    if (m === 'POST' && p === '/api/schedule/cancel') {
      const { id } = await readBody(req);
      if (!scheduler.cancel(String(id || ''))) throw new HttpError(404, 'There is no scheduled task by that name.');
      return json(res, 200, { tasks: scheduler.list() });
    }
    if (m === 'POST' && p === '/api/schedule/run') {
      const { id } = await readBody(req);
      if (demo) throw new HttpError(400, 'Demo mode never runs scheduled tasks.');
      if (!scheduler.find(String(id || ''))) throw new HttpError(404, 'There is no scheduled task by that name.');
      if (scheduler.busy) throw new HttpError(409, 'Ultron is busy with another scheduled task. Try again in a minute.');
      scheduler.runNow(String(id)).catch((e) => log(`run now: ${e.message}`));
      return json(res, 202, { started: true });
    }
    if (m === 'GET' && p === '/api/autostart') return json(res, 200, { supported: autostart.supported, on: await autostart.isOn() });
    if (m === 'POST' && p === '/api/autostart') {
      if (!autostart.supported) throw new HttpError(400, 'Starting with the computer is only on Windows for now.');
      const { on } = await readBody(req);
      return json(res, 200, { supported: true, on: await autostart.set(Boolean(on)) });
    }
    if (m === 'POST' && p === '/api/feedback') {
      const { chatId, replyId, note } = await readBody(req);
      const text = String(note || '').replace(/\s+/g, ' ').trim();
      if (!text) throw new HttpError(400, 'Say what Ultron should do differently.');
      if (text.length > 500) throw new HttpError(400, 'Keep it under 500 characters.');
      const chat = chats.get(String(chatId));
      const msg = chat?.messages.find((x) => x.role === 'assistant' && x.id === replyId);
      if (!msg) throw new HttpError(404, 'That reply was not found.');
      if (active.has(chat.id)) throw new HttpError(409, 'Wait until Ultron finishes in this chat.');
      memory.remember(`Preference: ${text}`, localDate());
      msg.feedback = { down: true, note: text };
      chats.save(chat);
      return json(res, 200, { memory: memory.list() });
    }
    if (m === 'POST' && p === '/api/login') {
      try {
        launchConsoleLogin({ settings: settings.get(), paths });
      } catch (e) {
        throw new HttpError(500, e.message);
      }
      return json(res, 200, { started: true });
    }
    if (m === 'POST' && p === '/api/open-folder') {
      const { which } = await readBody(req);
      const map = { data: paths.data, screenshots: paths.screenshots, uploads: paths.uploads, logs: paths.logs, images: paths.images };
      if (typeof which !== 'string' || !Object.hasOwn(map, which)) throw new HttpError(400, 'Unknown folder');
      openFolderFn(map[which]);
      return json(res, 200, { opened: map[which] });
    }
    if (m === 'POST' && p === '/api/shutdown') {
      json(res, 200, { bye: true });
      setTimeout(() => close().then(() => onShutdown?.()), 150);
      return undefined;
    }
    return json(res, 404, { error: 'Not found' });
  }

  // Static assets are kept in memory per running core. The cache lives inside this
  // core because index.html carries this launch's token; mtime, ctime and size are
  // checked on every request so edits to a file show up at once without a restart.
  const staticCache = new Map();
  function loadStatic(file, stat) {
    const cached = staticCache.get(file);
    if (cached && cached.mtimeNs === stat.mtimeNs && cached.ctimeNs === stat.ctimeNs && cached.size === stat.size) return cached;
    const ext = extname(file).toLowerCase();
    const isIndex = file === join(paths.public, 'index.html');
    let body = readFileSync(file);
    if (isIndex) body = Buffer.from(body.toString('utf8').replace('__ULTRON_TOKEN__', token));
    const compressible = COMPRESSIBLE_EXT.has(ext);
    const entry = {
      mtimeNs: stat.mtimeNs,
      ctimeNs: stat.ctimeNs,
      size: stat.size,
      body,
      gzip: compressible ? gzipSync(body) : null,
      etag: `"${createHash('sha256').update(body).digest('base64url')}"`,
      contentType: MIME[ext] || 'application/octet-stream',
      compressible,
      isIndex,
    };
    staticCache.set(file, entry);
    return entry;
  }

  function serveStatic(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      return send(res, 400, 'Bad path');
    }
    const file = resolve(paths.public, `.${rel}`);
    if (!file.startsWith(paths.public + sep)) return send(res, 404, 'Not found');
    let stat;
    try {
      stat = statSync(file, { bigint: true });
    } catch {
      return send(res, 404, 'Not found');
    }
    if (stat.isDirectory()) return send(res, 404, 'Not found');
    const entry = loadStatic(file, stat);
    const headers = {
      'Content-Type': entry.contentType,
      'Cache-Control': entry.isIndex ? 'no-store' : 'no-cache',
      ETag: entry.etag,
    };
    if (entry.compressible) headers.Vary = 'Accept-Encoding';
    if (etagMatches(req.headers['if-none-match'], entry.etag)) {
      res.writeHead(304, headers);
      return res.end();
    }
    const useGzip = entry.compressible && acceptsGzip(req.headers['accept-encoding']);
    const body = useGzip ? entry.gzip : entry.body;
    if (useGzip) headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    return res.end(body);
  }

  async function handler(req, res) {
    try {
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
      if (!isAllowedHost(req.headers.host, actualPort)) return send(res, 403, 'Forbidden');
      const url = new URL(req.url, `http://127.0.0.1:${actualPort}`);
      if (url.pathname === '/api/ping') return json(res, 200, { app: 'ultron', version: VERSION });
      if (url.pathname.startsWith('/api/')) {
        const check = checkApiRequest(req, { port: actualPort, token });
        if (!check.ok) return json(res, check.status, { error: check.reason });
        return await api(req, res, url);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
      return serveStatic(req, res, url.pathname);
    } catch (e) {
      // Self-improve's errors carry their own status (409 busy, 404 unknown upgrade, ...).
      const status = e instanceof HttpError ? e.status : Number.isInteger(e?.status) && e.status >= 400 && e.status < 600 ? e.status : 500;
      if (status === 500) log(`request error: ${e.stack || e}`);
      if (!res.headersSent) return json(res, status, { error: e.message });
      return res.end();
    }
  }

  const server = createServer(handler);
  server.requestTimeout = 0; // chat turns can run for many minutes
  await new Promise((ok, bad) => {
    server.once('error', bad);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', bad);
      ok();
    });
  });
  actualPort = server.address().port;
  const url = `http://127.0.0.1:${actualPort}/`;
  log(`ULTRON ${VERSION} online at ${url} (data: ${paths.data})`);

  // Demo mode shares sir's data folder: its scripted engine never starts real work.
  if (schedulerEveryMs && !demo) scheduler.start(schedulerEveryMs);
  if (watcherEveryMs && !demo) watchers.start(watcherEveryMs);
  if (digestEveryMs && !demo) digester.start();

  // Back from a self-update (or a rollback): tell sir once how it went. The window
  // marks it seen (POST /api/improve/seen) once sir has seen it there.
  try {
    const last = improver.lastResult();
    if (last && !last.seen) notifySir({ title: 'ULTRON', text: lastSwapNote(last, settings.get().address), improve: last });
  } catch (e) {
    log(`improve result: ${e.message}`);
  }

  async function close() {
    closed = true;
    scheduler.stop();
    watchers.stop();
    digester.stop();
    // Replies still running are stopped, and saved: what was said so far, and the undo for files
    // they already changed. Three seconds at most.
    for (const id of active.keys()) {
      shutdownStops.add(id);
      stop(id);
    }
    for (const end = Date.now() + 3000; active.size && Date.now() < end;) {
      await new Promise((r) => { setTimeout(r, 50); });
      if (Date.now() > end - 2000) for (const t of active.values()) t.abortController?.abort();
    }
    for (const sub of live) {
      try { sub.cleanup?.(); } catch { /* already cleaned up */ }
      sub.res.end();
    }
    live.clear();
    await browser.close().catch(() => {});
    // A window left in the top strip goes back to its normal place before the helper stops.
    if (computer?.helper?.call && (miniOn || existsSync(miniFile))) {
      const saved = readMiniFile();
      try {
        const r = await computer.helper.call('window_frame', { mode: 'restore', title: 'ULTRON', ...(saved?.original ? { original: saved.original } : {}) }, 5000);
        if (r && (r.ok === false || r.restored === false)) {
          log(`mini strip restore on close: ${r.error || 'the window was not restored'}`); // keep the snapshot for the next start
        } else {
          miniOn = false;
          clearMiniFile();
        }
      } catch (e) {
        log(`mini strip restore on close: ${e.message}`); // keep the snapshot for the next start
      }
    }
    computer?.helper?.stop?.();
    await new Promise((r) => {
      server.close(() => r());
      server.closeAllConnections?.();
    });
  }

  return { server, port: actualPort, token, url, close, paths, scheduler, watchers, improver, digester, toolsFor: (ctx) => ultronToolDefs(toolDeps(ctx)) };
}
