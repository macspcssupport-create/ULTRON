// The individual checks behind the systems check. Each one answers
// { status: 'ok'|'warn'|'fail'|'info', detail, fix?, action? }.
// Everything they touch comes in through deps, so each is tested with fakes.
import { basename } from 'node:path';
import { formatEt } from './scheduler.js';

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const platformLabel = (p) => (p === 'win32' ? 'Windows' : p === 'darwin' ? 'macOS' : p);
const why = (e) => String(e?.message || e || 'unknown error').replace(/\s+/g, ' ').trim();
const list = (v) => (Array.isArray(v) ? v : []);

export function makeProbes(deps = {}) {
  const {
    version, platform = process.platform, nodeVersion = process.versions.node,
    enginePathFn, authStatusFn, fetchFn, browserExeFn, probeBrowserFn,
    hands = null, sandboxInfo = { available: false }, notifyFn, autostart,
    statfsFn, writableFn, existsFn, paths = {}, workDir, scheduler, localStatusFn,
    internetTimeoutMs = 6000,
  } = deps;

  return {
    async core() {
      const detail = `v${version}, Node ${nodeVersion}, ${platformLabel(platform)}`;
      const major = Number.parseInt(String(nodeVersion).split('.')[0], 10) || 0;
      if (major < 20) {
        return { status: 'warn', detail, fix: 'Node.js 20 or newer is needed: run INSTALL ULTRON again' };
      }
      return { status: 'ok', detail };
    },

    async engine() {
      let p;
      try {
        p = enginePathFn?.();
      } catch (e) {
        return { status: 'fail', detail: `Couldn't locate the engine (${why(e)})`, fix: 'Run INSTALL ULTRON again' };
      }
      let present = false;
      if (p) {
        try {
          present = Boolean(existsFn?.(p));
        } catch (e) {
          return { status: 'fail', detail: `Couldn't check the engine (${why(e)})`, fix: 'Run INSTALL ULTRON again' };
        }
      }
      if (present) return { status: 'ok', detail: `Installed (${basename(p)})` };
      return { status: 'fail', detail: 'Engine missing', fix: 'Run INSTALL ULTRON again' };
    },

    async signin() {
      let s;
      try {
        s = (await authStatusFn?.()) || {};
      } catch (e) {
        return { status: 'fail', detail: `Couldn't check sign-in (${why(e)})`, fix: 'Open Settings > Sign in and try again', action: 'signin' };
      }
      if (s.loggedIn) return { status: 'ok', detail: `Signed in (${s.method || 'Anthropic Console'})` };
      if (s.hasApiKey) return { status: 'ok', detail: 'Using your API key' };
      return { status: 'fail', detail: 'Not signed in', fix: 'Settings > Sign in', action: 'signin' };
    },

    async internet() {
      try {
        await fetchFn('https://api.anthropic.com/', { method: 'HEAD', signal: AbortSignal.timeout(internetTimeoutMs) });
        return { status: 'ok', detail: 'Anthropic is reachable' };
      } catch (e) {
        const reason = e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timed out' : why(e);
        return { status: 'fail', detail: `Can't reach Anthropic (${reason})`, fix: 'Check your internet connection, VPN or firewall' };
      }
    },

    async browser({ full }) {
      const name = platform === 'win32' ? 'Microsoft Edge' : 'Google Chrome';
      if (full) {
        try {
          const r = await probeBrowserFn();
          return { status: 'ok', detail: `Opened and closed (${r?.version || 'unknown version'})` };
        } catch (e) {
          // Playwright's own advice ("npx playwright install …") is for developers; give sir the real fix.
          return { status: 'fail', detail: String(e?.message || e).split('\n')[0].trim(), fix: `Install or update ${name}` };
        }
      }
      let exe;
      try {
        exe = browserExeFn?.();
      } catch (e) {
        return { status: 'fail', detail: `Couldn't check for ${name} (${why(e)})`, fix: `Install or update ${name}` };
      }
      if (exe) return { status: 'ok', detail: `${name} found` };
      return { status: 'fail', detail: `${name} not found`, fix: `Install or update ${name}` };
    },

    async cursor({ full }) {
      if (platform !== 'win32' || !hands) return { status: 'info', detail: 'Windows only' };
      // The helper is a PowerShell process that compiles on first use: the quick check doesn't start it.
      let running = false;
      try {
        running = Boolean(hands.isRunning?.());
      } catch { /* treat an unreadable state as not started */ }
      if (!full && !running) return { status: 'info', detail: 'Starts the first time Ultron uses the mouse; the full check tests it' };
      try {
        const s = await hands.call('screen', {}, 5000);
        if (!s?.primary || !Number.isFinite(s.primary.width) || !Number.isFinite(s.primary.height)) {
          return { status: 'fail', detail: 'The cursor helper sent no screen size', fix: 'Run the full check again; if it stays red, run INSTALL ULTRON again' };
        }
        return { status: 'ok', detail: `${s.primary.width}x${s.primary.height} screen` };
      } catch (e) {
        return { status: 'fail', detail: why(e), fix: 'Some security software blocks scripted mouse and keyboard input: allow PowerShell for Ultron' };
      }
    },

    async sandbox() {
      if (sandboxInfo?.available) return { status: 'ok', detail: 'Available' };
      return { status: 'warn', detail: sandboxInfo?.reason || 'Not available on this PC' };
    },

    async notifications({ full }) {
      if (!full) return { status: 'info', detail: 'Run the full check to send a test pop-up' };
      let sent = false;
      try {
        sent = Boolean(await notifyFn?.({ title: 'Systems check', text: 'If you can read this, notifications work.' }));
      } catch (e) {
        return { status: 'warn', detail: `Couldn't send a test pop-up (${why(e)})`, fix: 'Check Windows notifications for Ultron, then try the full check again' };
      }
      if (sent) return { status: 'ok', detail: 'Test pop-up sent: check that you saw it' };
      return { status: 'warn', detail: 'No way to show pop-ups on this PC' };
    },

    async autostart() {
      if (!autostart?.supported) return { status: 'info', detail: 'Windows only' };
      let st;
      try {
        st = await autostart.status();
      } catch (e) {
        return { status: 'fail', detail: `Couldn't read the start-up setting (${why(e)})`, fix: 'Open Settings > Systems check and run it again' };
      }
      if (st === 'on') return { status: 'ok', detail: 'On' };
      if (st === 'other') {
        return {
          status: 'warn',
          detail: 'Set to start another copy of Ultron (an older folder?)',
          fix: 'Click Turn on so Windows starts this copy instead',
          action: 'autostart',
        };
      }
      return {
        status: 'warn',
        detail: 'Off: scheduled tasks stop after a restart',
        fix: "Turn on Settings > Start Ultron's core when Windows starts",
        action: 'autostart',
      };
    },

    async disk() {
      let freeBytes;
      try {
        freeBytes = (await statfsFn(paths.data))?.freeBytes;
      } catch (e) {
        return { status: 'fail', detail: `Couldn't read free space (${why(e)})`, fix: 'Check that the drive is connected and accessible' };
      }
      if (!Number.isFinite(freeBytes)) return { status: 'fail', detail: "Couldn't read free space", fix: 'Check that the drive is connected and accessible' };
      if (freeBytes < 300 * MB) return { status: 'fail', detail: `Only ${Math.round(freeBytes / MB)} MB free`, fix: 'Free up disk space' };
      if (freeBytes < 2 * GB) return { status: 'warn', detail: `${(freeBytes / GB).toFixed(1)} GB free`, fix: 'Free up some disk space' };
      return { status: 'ok', detail: `${(freeBytes / GB).toFixed(1)} GB free` };
    },

    async folders() {
      let canWrite = false;
      let hasWork = false;
      try {
        canWrite = Boolean(writableFn?.(paths.data));
        if (canWrite) hasWork = Boolean(existsFn?.(workDir));
      } catch (e) {
        return { status: 'fail', detail: `Couldn't check folders (${why(e)})`, fix: 'Check the data and work folder permissions in Settings' };
      }
      if (!canWrite) return { status: 'fail', detail: `Can't write to the data folder (${paths.data})`, fix: 'Check that folder\'s permissions' };
      if (!hasWork) return { status: 'fail', detail: `The work folder is missing (${workDir})`, fix: 'Pick a work folder in Settings' };
      return { status: 'ok', detail: 'Data and work folders are fine' };
    },

    async scheduler() {
      let tasks;
      try {
        tasks = scheduler?.list?.();
      } catch (e) {
        return { status: 'fail', detail: `Couldn't read scheduled tasks (${why(e)})`, fix: 'Open Settings > Scheduled and check the task list' };
      }
      const active = list(tasks).filter((t) => t && !t.done);
      if (!active.length) return { status: 'info', detail: 'No scheduled tasks' };
      const times = active.map((t) => t.nextRun).filter((n) => typeof n === 'number' && Number.isFinite(n));
      let next = '';
      if (times.length) {
        try {
          next = `, next ${formatEt(Math.min(...times))}`;
        } catch { /* a bad saved time should not hide the task count */ }
      }
      return { status: 'ok', detail: `${active.length} active${next}` };
    },
    ...(localStatusFn ? {
      async local() {
        let st;
        try {
          st = (await localStatusFn()) || {};
        } catch (e) {
          return { status: 'fail', detail: `Couldn't ask Ollama (${why(e)})`, fix: "Start Ollama, or ignore this if you don't use the local brain" };
        }
        if (!st.running) return { status: 'info', detail: "Ollama isn't running (only needed for the local brain)" };
        const models = list(st.models);
        const loadedList = list(st.loaded);
        const n = models.length;
        if (!st.chosen) return { status: 'info', detail: `Ollama${st.version ? ` ${st.version}` : ''} is running with ${n} model${n === 1 ? '' : 's'}; none chosen yet (Settings > Local brain)` };
        const m = models.find((x) => x && x.name === st.chosen);
        if (!m) return { status: 'warn', detail: `${st.chosen} isn't installed in Ollama`, fix: `Run: ollama pull ${st.chosen}, or pick another model in Settings > Local brain` };
        const loaded = loadedList.find((x) => x && x.name === st.chosen);
        if (loaded) return { status: 'ok', detail: `${m.name} is loaded on ${RUNS_ON[loaded.where] || 'this PC'}` };
        return { status: 'ok', detail: `${m.name} is ready (runs on ${RUNS_ON[m.where] || 'this PC'})` };
      },
    } : {}),
  };
}

const RUNS_ON = { gpu: 'the graphics card', mixed: 'the graphics card and processor', cpu: 'the processor' };
