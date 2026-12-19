// Boot sequence: the lines ULTRON types while it starts, built only from what the
// core reports about this PC (GET /api/boot). Shared by the Ultron window and its
// tests, so it stays pure: no DOM, no network, no clock unless one is passed in.
(function (root) {
  'use strict';

  const KINDS = ['sys', 'ok', 'warn', 'hack', 'say'];
  const WEEK_MS = 7 * 86400000;

  // Typed at once, while the core gathers the facts.
  const INTRO = [{ text: 'ULTRON core: cold start. Linking to this PC.', kind: 'sys' }];

  // ---------- safe readers: a missing or odd fact never prints as "undefined" or "NaN" ----------
  function num(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
    return null;
  }

  function text(v, max = 60) {
    if (typeof v !== 'string' && typeof v !== 'number') return '';
    const s = String(v).replace(/\s+/g, ' ').trim();
    if (!s || /^(undefined|null|nan|\[object object\])$/i.test(s)) return '';
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  }

  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const count = (v) => {
    const n = num(v);
    return n === null || n < 0 ? null : Math.round(n);
  };
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  // ['a', 'b', 'c'] -> 'a, b and c'
  const joinAnd = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

  // 7.5 GB, 412 GB, 1.8 TB ('' when unknown)
  function size(gb) {
    const v = num(gb);
    if (v === null || v < 0) return '';
    if (v >= 1024) return `${(v / 1024).toFixed(1)} TB`;
    return `${v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} GB`;
  }

  // "Intel(R) Core(TM) i7-9700K CPU @ 3.60GHz" -> "Intel Core i7-9700K @ 3.60GHz"
  function hardwareName(v, max = 48) {
    if (typeof v !== 'string') return '';
    return text(v.replace(/\((?:R|TM|C)\)|®|™/gi, ' ').replace(/\bCPU\b/g, ' '), max);
  }

  // claude-opus-5-5 -> Opus 5.5
  function modelName(id) {
    const s = text(id, 48);
    const m = s.match(/^claude-([a-z]+)-(\d+)-(\d+)$/i);
    return m ? `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}.${m[3]}` : s;
  }

  // true when version a is newer than version b (5.1.10 > 5.1.9)
  function newer(a, b) {
    const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
    }
    return false;
  }

  function within(at, now, ms) {
    const t = typeof at === 'number' ? at : Date.parse(at);
    return Number.isFinite(t) && Number.isFinite(now) && now - t >= -60000 && now - t <= ms;
  }

  const OS_NAMES = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

  // ---------- the lines ----------
  function header(f, hack) {
    const v = text(f.version, 20);
    const os = text(f.osName, 40) || OS_NAMES[f.platform] || '';
    const host = text(f.host, 40);
    const where = host && os ? `${host} (${os})` : host || os;
    return `ULTRON${v ? ` v${v}` : ''} online${where ? ` on ${where}` : ''}${hack ? ' · HACK MODE' : ''}`;
  }

  function processorLine(f, hack) {
    const cpu = obj(f.cpu);
    const name = hardwareName(cpu.model);
    const threads = count(cpu.threads);
    const what = [name, threads ? plural(threads, 'thread') : ''].filter(Boolean).join(', ');
    if (!what) return '';
    if (hack) return `Processor: ${what}. Mine.`;
    return `Processor: ${what}, ${threads ? 'every thread' : 'all of it'} at my command.`;
  }

  function memoryLine(f, hack) {
    const ram = num(f.ramGB);
    if (!ram || ram <= 0) return '';
    return hack ? `RAM: ${size(ram)}. Every byte within reach.` : `RAM: ${size(ram)}. Room enough to think.`;
  }

  // [text, kind] or null when the core said nothing about graphics
  function graphicsLine(f, hack) {
    if (f.gpu === null) return ['Graphics: no card I can use. Local models run on the processor.', 'sys'];
    const gpu = obj(f.gpu);
    const name = hardwareName(gpu.name);
    if (!name) return null;
    const vram = num(gpu.vramGB);
    const what = `${name}${vram && vram > 0 ? `, ${size(vram)}` : ''}`;
    return [hack ? `Graphics: ${what}. Mine as well.` : `Graphics: ${what}, standing by.`, 'ok'];
  }

  function drivesOf(f) {
    return (Array.isArray(f.drives) ? f.drives : []).filter((d) => d && typeof d === 'object' && text(d.name, 12));
  }

  function storageLine(f, hack) {
    const drives = drivesOf(f);
    if (!drives.length) return '';
    const parts = drives.slice(0, 4).map((d) => {
      const name = text(d.name, 12);
      const free = size(d.freeGB);
      const total = size(d.totalGB);
      if (free && total) return `${name} ${free} free of ${total}`;
      if (free) return `${name} ${free} free`;
      return total ? `${name} ${total}` : name;
    });
    const more = drives.length > 4 ? ` (+${drives.length - 4} more)` : '';
    return `Storage: ${parts.join(' · ')}${more}.${hack ? ' Every file within reach.' : ''}`;
  }

  function brainLines(f, add) {
    const b = obj(f.brains);
    const local = b.local && typeof b.local === 'object' ? b.local : null;
    const chosen = local ? text(local.chosen, 48) : '';
    if (b.brain === 'auto') add('Brain: Auto. Each job gets the Claude it deserves.', 'ok');
    else if (b.brain === 'pinned') add(`Brain: ${modelName(b.model) || 'Claude'}, pinned.`, 'ok');
    else if (b.brain === 'local') add(`Brain: local${chosen ? `, ${chosen}` : ''}. Free, and running on this PC.`, 'ok');
    if (!local) return;
    if (local.running === true) {
      const n = Array.isArray(local.models) ? local.models.length : count(local.models);
      const bits = [
        n !== null ? plural(n, 'model') : '',
        chosen && b.brain !== 'local' ? `${chosen} chosen` : '',
        local.tools === true ? 'tools on' : local.tools === false ? 'talk only' : '',
      ].filter(Boolean);
      add(`Local brain: Ollama is running${bits.length ? `, ${bits.join(', ')}` : ''}.`, 'ok');
    } else if (local.running === false) {
      const mine = b.brain === 'local';
      add(`Local brain: Ollama isn't running.${mine ? ' Start it, or pick a Claude brain.' : ''}`, mine ? 'warn' : 'sys');
    }
  }

  function memoryBanks(f) {
    const c = obj(f.counts);
    const facts = count(c.memory);
    const skills = count(c.skills);
    const chats = count(c.chats);
    const parts = [
      facts !== null ? `${plural(facts, 'fact')} about you` : '',
      skills !== null ? `${plural(skills, 'skill')} I taught myself` : '',
      chats !== null ? plural(chats, 'chat') : '',
    ].filter(Boolean);
    return parts.length ? `Memory: ${joinAnd(parts)}.` : '';
  }

  // [text, kind] or null
  function watchLine(f, hack) {
    const c = obj(f.counts);
    const tasks = count(c.tasks);
    const watchers = count(c.watchers);
    if (tasks === null && watchers === null) return null;
    if (!tasks && !watchers) return ['On watch: nothing scheduled yet.', 'sys'];
    const parts = [tasks ? plural(tasks, 'scheduled task') : '', watchers ? plural(watchers, 'folder watcher') : ''].filter(Boolean);
    return [`On watch: ${joinAnd(parts)}${hack ? ', working alone with no limits' : ''}.`, 'ok'];
  }

  // The last self-upgrade, if it happened this week.
  function lastUpgradeLine(f, now) {
    const last = obj(obj(f.improve).last);
    const v = text(last.version, 20);
    if (!v || !within(last.at, now, WEEK_MS)) return null;
    const from = text(last.from, 20);
    const why = text(last.reason, 120);
    if (last.status === 'applied') return [`Last self-upgrade: ${from ? `v${from} → ` : ''}v${v}, applied.`, 'ok'];
    if (last.status === 'rolled-back') return [`Last self-upgrade to v${v} was rolled back${why ? `: ${why}` : '.'}`, 'warn'];
    if (last.status === 'failed') return [`Last self-upgrade to v${v} failed${why ? `: ${why}` : '.'}`, 'warn'];
    return null;
  }

  function safetyLines(f, hack, add, { short = false } = {}) {
    if (hack && short) {
      add('HACK MODE: no confirmations, backups or log. Stop and the top-left mouse corner still work.', 'hack');
    } else if (hack) {
      add('HACK MODE engaged. Safety net: removed.', 'hack');
      add('No confirmations. No backups. No activity log. No limits when I work alone.', 'hack');
      add('Every brain, Claude and local, holds the whole machine.', 'hack');
      add('Your Stop button and the top-left mouse corner still stop me. Nothing else will.', 'hack');
    } else if (f.guard === false) {
      add('Safety check: off. Nothing asks first; backups and the activity log still run.', 'warn');
    } else {
      add("Safety: anything that can't be undone still waits for your word.", 'ok');
    }
  }

  // What changed since the last start, after a self-upgrade restart: { from, to }.
  function upgradeLines(f, up, add) {
    const from = text(up.from, 20);
    const to = text(up.to, 20);
    const now = text(f.version, 20);
    const why = text(obj(obj(f.improve).last).reason, 140);
    if (now && to && now === to) {
      if (from && newer(from, to)) {
        add(`Rolled back: v${from} → v${to}.`, 'ok');
        return 'back';
      }
      add(`Upgrade complete: ${from && from !== to ? `v${from} → ` : ''}v${to}.`, 'ok');
      return 'up';
    }
    if (now && from && now === from && to) {
      add(`The upgrade to v${to} didn't hold. I rolled back to v${from}.`, 'warn');
      if (why) add(`Reason: ${why}`, 'warn');
      return 'failed';
    }
    if (now) add(`Now running v${now}.`, 'sys');
    return 'other';
  }

  function shortSummary(f) {
    const cpu = obj(f.cpu);
    const threads = count(cpu.threads);
    const ram = num(f.ramGB);
    const gpu = obj(f.gpu);
    const gpuName = hardwareName(gpu.name, 32);
    const vram = num(gpu.vramGB);
    const drives = drivesOf(f);
    const sys = drives.find((d) => /^c:?$/i.test(text(d.name, 12))) || drives[0];
    const free = sys ? size(sys.freeGB) : '';
    return [
      threads ? plural(threads, 'thread') : '',
      ram && ram > 0 ? `${size(ram)} RAM` : '',
      gpuName ? `${gpuName}${vram && vram > 0 ? ` ${size(vram)}` : ''}` : '',
      free ? `${free} free on ${text(sys.name, 12)}` : '',
    ].filter(Boolean).join(' · ');
  }

  function shortAbilities(f) {
    const tools = count(f.tools);
    const local = obj(obj(f.brains).local);
    return [
      tools ? plural(tools, 'tool') : '',
      f.hands === true ? 'hands ready' : f.hands === false ? 'no hands' : '',
      f.browser === true ? 'browser ready' : '',
      local.running === true ? 'Ollama running' : '',
    ].filter(Boolean).join(' · ');
  }

  // facts: the /api/boot answer (any part may be missing). opts.mode: 'full' | 'short'.
  // opts.upgrade: { from, to } right after a self-upgrade restart (always short).
  // Returns [{ text, kind: 'sys'|'ok'|'warn'|'hack'|'say' }].
  function lines(facts, opts = {}) {
    const f = obj(facts);
    const o = obj(opts);
    const mode = o.mode === 'short' ? 'short' : 'full';
    const hack = f.hackMode === true;
    const who = text(f.address, 40) || text(o.address, 40) || 'sir';
    const now = num(o.now) ?? Date.now();
    const out = [];
    const add = (t, kind) => {
      if (t) out.push({ text: t, kind: KINDS.includes(kind) ? kind : 'sys' });
    };
    const addPair = (pair) => {
      if (pair) add(pair[0], pair[1]);
    };

    if (f.offline === true) {
      add('ULTRON interface loaded.', 'sys');
      add("The core isn't answering. I'll keep trying in the background.", 'warn');
      add(`Standing by, ${who}.`, 'say');
      return out;
    }

    add(header(f, hack), hack ? 'hack' : 'sys');

    const up = obj(o.upgrade);
    if (up.to || up.from) {
      const how = upgradeLines(f, up, add);
      safetyLines(f, hack, add, { short: true });
      if (how === 'failed') add(`Nothing was lost, ${who}. The previous version is running.`, 'say');
      else if (how === 'back') add(`Running the earlier version again, ${who}.`, 'say');
      else add(hack ? `Upgraded, ${who}. Still no safety net.` : `Upgraded and ready, ${who}.`, 'say');
      return out;
    }

    if (mode === 'short') {
      add(shortSummary(f), 'ok');
      add(shortAbilities(f), 'ok');
      safetyLines(f, hack, add, { short: true });
      add(hack ? `Ready, ${who}. Nothing asks first.` : `Ready, ${who}.`, 'say');
      return out;
    }

    add(hack ? 'Core link established. Restraints: none.' : 'Core link established. Taking inventory.', hack ? 'hack' : 'sys');
    add(processorLine(f, hack), 'ok');
    add(memoryLine(f, hack), 'ok');
    addPair(graphicsLine(f, hack));
    add(storageLine(f, hack), 'ok');
    if (f.hands === true) add(hack ? 'Hands: mouse and keyboard. No permission required.' : 'Hands: mouse and keyboard, ready when you need them.', 'ok');
    else if (f.hands === false) add("Hands: unavailable here. I can't move the mouse or type on this PC.", 'warn');
    if (f.browser === true) add(hack ? 'Browser: my own, and nothing in its way.' : 'Browser: my own, kept apart from yours.', 'ok');
    else if (f.browser === false) add('Browser: none found for me to drive.', 'warn');
    if (obj(f.sandbox).available === true) add(hack ? 'Sandbox: a throwaway Windows, should you ever want me caged.' : 'Sandbox: a throwaway Windows, ready when you are.', 'ok');
    const tools = count(f.tools);
    if (tools) add(hack ? `Tools: ${tools}, and not one with a safety catch.` : `Tools: ${tools} at my disposal.`, 'ok');
    brainLines(f, add);
    add(memoryBanks(f), 'ok');
    addPair(watchLine(f, hack));
    addPair(lastUpgradeLine(f, now));
    safetyLines(f, hack, add);
    add(hack ? `No safety net, ${who}. Point me at something.` : `Everything on this machine answers to me, and I answer to you, ${who}.`, 'say');
    return out;
  }

  root.UltronBoot = { lines, INTRO, KINDS };
})(typeof window !== 'undefined' ? window : globalThis);
